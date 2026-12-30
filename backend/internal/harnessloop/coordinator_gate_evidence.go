package harnessloop

import (
	"context"
	"fmt"
	"os"
	"path"
	"strings"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/packs"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// IsTrustedLayer2EvidenceProducer reports whether producer is a server-verified
// Layer-2 trusted producer (harness_runner or independent_qa), never executor.
func IsTrustedLayer2EvidenceProducer(producer string) bool {
	switch strings.ToLower(strings.TrimSpace(producer)) {
	case store.HarnessEvidenceProducerHarnessRunner, store.HarnessEvidenceProducerIndependentQA:
		return true
	default:
		return false
	}
}

// TrustedProducerEvidenceKindsFromPack extracts the map of evidence kinds requiring a
// trusted Layer-2 producer from pack.
func TrustedProducerEvidenceKindsFromPack(pack *packs.DomainPack) map[string]bool {
	if pack == nil || len(pack.Verification.EvidenceKinds) == 0 {
		return nil
	}
	out := make(map[string]bool)
	for _, ev := range pack.Verification.EvidenceKinds {
		if ev.RequireTrustedProducerLayer2 {
			if id := strings.ToLower(strings.TrimSpace(ev.ID)); id != "" {
				out[id] = true
			}
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

// verifyLayer2TrustedEvidence enforces Hinge 3 at Layer 2 (QA_PASS -> Ready and Phase 4 Integrated UAT):
// any mandatory evidence kind with requireTrustedProducerLayer2 == true MUST have at least one
// on-disk SHA-256-verified artifact produced by harness_runner or independent_qa (never executor-only).
func verifyLayer2TrustedEvidence(
	contractScope ContractScope,
	wt string,
	currentRevision string,
	guildID string,
	acceptanceCriteria []QualityContractAC,
	requiredEvidenceKinds []string,
	evidenceArtifacts []EvidenceArtifactInput,
	trustedKinds map[string]bool,
) AntimockResult {
	violations := inspectMandatoryEvidenceArtifacts(wt, AntimockInput{
		ContractScope:              contractScope,
		CommandBackedEvidenceKinds: commandEvidenceKinds(contractScope.ActivePack),
		WorktreePath:               wt,
		CurrentRevision:            currentRevision,
		GuildID:                    guildID,
		AcceptanceCriteria:         acceptanceCriteria,
		RequiredEvidenceKinds:      requiredEvidenceKinds,
		EvidenceArtifacts:          evidenceArtifacts,
		// An integrated review can reuse non-command artifacts from earlier specialist revisions.
		// Command-backed reports always require the exact integrated revision.
		EnforceArtifactRevision:      guildID != "" || !contractScope.HasBatchScope,
		EnforceTrustedProducerLayer2: true,
		TrustedProducerEvidenceKinds: trustedKinds,
	})
	if len(violations) == 0 {
		return AntimockResult{
			Passed:  true,
			Summary: "layer-2 trusted evidence check passed",
		}
	}
	return buildAntimockFailureResult("Layer-2 evidence gate rejected revision", violations)
}

func buildAntimockFailureResult(prefix string, violations []AntimockViolation) AntimockResult {
	findings := make([]store.HarnessReviewFinding, 0, len(violations))
	summaryParts := make([]string, 0, len(violations))
	for i, v := range violations {
		id := v.Code
		if v.ACID != "" {
			id = v.ACID + ":" + v.Code
		} else if i > 0 {
			id = fmt.Sprintf("%s_%d", v.Code, i+1)
		}
		findings = append(findings, store.HarnessReviewFinding{
			ID:          id,
			Severity:    "HIGH",
			Tier:        "TIER_A",
			File:        v.File,
			Line:        v.Line,
			Title:       v.Title,
			Description: v.Description,
			Suggestion:  v.Suggestion,
		})
		loc := v.File
		if loc != "" && v.Line > 0 {
			loc = fmt.Sprintf("%s:%d", v.File, v.Line)
		}
		if loc != "" {
			summaryParts = append(summaryParts, fmt.Sprintf("[%s] %s (%s)", v.Code, v.Title, loc))
		} else {
			summaryParts = append(summaryParts, fmt.Sprintf("[%s] %s", v.Code, v.Title))
		}
	}
	return AntimockResult{
		Passed:     false,
		Summary:    fmt.Sprintf("%s (%d violation(s)): %s", prefix, len(violations), strings.Join(summaryParts, "; ")),
		Violations: violations,
		Findings:   findings,
	}
}

func (c *Coordinator) verifySubmitQALayer2Evidence(
	ctx context.Context,
	sid domain.SessionID,
	projectID string,
	runID string,
	worktreePath string,
	expectedRev string,
	studioCtx studioRuntimeContext,
	in SubmitQAInput,
) (AntimockResult, bool) {
	enforceLayer2 := in.EnforceTrustedProducerLayer2 || studioCtx.EnforceTrustedProducerLayer2
	if !enforceLayer2 && len(commandEvidenceKinds(studioCtx.ActivePack)) == 0 {
		return AntimockResult{Passed: true}, false
	}
	if len(studioCtx.ContractScope.ContractAcceptanceCriteria) == 0 && len(studioCtx.AcceptanceCriteria) == 0 && len(studioCtx.RequiredEvidenceKinds) == 0 {
		return AntimockResult{Passed: true}, false
	}
	trustedKinds := in.TrustedProducerEvidenceKinds
	if len(trustedKinds) == 0 {
		trustedKinds = studioCtx.TrustedProducerEvidenceKinds
	}
	evidenceInputs := c.collectSessionEvidenceInputs(ctx, sid, runID, expectedRev, studioCtx.EvidenceArtifacts)
	res := verifyLayer2TrustedEvidence(
		studioCtx.ContractScope,
		worktreePath,
		expectedRev,
		studioCtx.GuildID,
		studioCtx.AcceptanceCriteria,
		studioCtx.RequiredEvidenceKinds,
		evidenceInputs,
		trustedKinds,
	)
	batchID := firstNonEmptyStr(in.BatchID, studioCtx.BatchID)
	status := TraceStatusPass
	if !res.Passed {
		status = TraceStatusFail
	}
	recordBatchTrace(ctx, c.Store, store.AppendHarnessBatchTraceInput{
		ProjectID: domain.ProjectID(projectID),
		BatchID:   batchID,
		NodeID:    studioCtx.DAGNodeID,
		SessionID: sid,
		RunID:     runID,
		RoundID:   in.QARoundID,
		PhaseNo:   studioCtx.CurrentPhase,
		StepKind:  TraceStepEvidenceCheck,
		Status:    status,
		ActorRole: "QA_VERIFIER",
		Revision:  expectedRev,
		Payload: map[string]any{
			"layer":      2,
			"passed":     res.Passed,
			"summary":    res.Summary,
			"violations": res.Violations,
		},
	})
	return res, true
}

// collectSessionEvidenceInputsForWorktree gathers exact-revision and current-run evidence
// artifacts, and safely carries forward valid prior visual/3D/Audio evidence artifacts (M3)
// whose on-disk SHA-256 still matches and whose relevant source/asset files were NOT modified
// between the artifact's verified revision and curRev.
func (c *Coordinator) collectSessionEvidenceInputsForWorktree(
	ctx context.Context,
	sid domain.SessionID,
	runID string,
	worktreePath string,
	curRev string,
	curTreeSHA string,
	revTreeSHAs map[string]string,
	ignoreGlobs []string,
	explicit []EvidenceArtifactInput,
) []EvidenceArtifactInput {
	return c.collectSessionEvidenceInputsForWorktreeWithPack(
		ctx, sid, runID, worktreePath, curRev, curTreeSHA, revTreeSHAs, ignoreGlobs, nil, explicit,
	)
}

func (c *Coordinator) collectSessionEvidenceInputsForWorktreeWithPack(
	ctx context.Context,
	sid domain.SessionID,
	runID string,
	worktreePath string,
	curRev string,
	curTreeSHA string,
	revTreeSHAs map[string]string,
	ignoreGlobs []string,
	activePack *packs.DomainPack,
	explicit []EvidenceArtifactInput,
) []EvidenceArtifactInput {
	combined := c.collectSessionEvidenceInputs(ctx, sid, runID, curRev, explicit)
	studioSt, ok := c.Store.(StudioReviewStore)
	if !ok || strings.TrimSpace(worktreePath) == "" || strings.TrimSpace(curRev) == "" {
		return combined
	}

	allStored, err := studioSt.ListHarnessEvidenceArtifactsForSession(ctx, sid, "")
	if err != nil || len(allStored) == 0 {
		return combined
	}

	hasCurrent := make(map[string]struct{}, len(combined))
	for _, a := range combined {
		if strings.TrimSpace(a.VerifiedRevision) == "" || strings.TrimSpace(a.VerifiedRevision) == curRev {
			hasCurrent[evidenceKindACKey(a.Kind, a.ACID)] = struct{}{}
		}
	}

	diffCache := make(map[string][]string)
	diffKnown := make(map[string]bool)
	changedSince := func(artRev string) ([]string, bool) {
		if known, ok := diffKnown[artRev]; ok {
			return diffCache[artRev], known
		}
		var files []string
		var ok bool
		if prevTree, hasTree := revTreeSHAs[artRev]; hasTree && prevTree != "" && curTreeSHA != "" {
			if list, dErr := listTreeChangedFiles(ctx, worktreePath, prevTree, curTreeSHA, ignoreGlobs); dErr == nil {
				files, ok = list, true
			}
		} else if artRev != "" && !strings.HasPrefix(artRev, "snap:") {
			if curTreeSHA != "" {
				if list, dErr := listTreeChangedFiles(ctx, worktreePath, artRev, curTreeSHA, ignoreGlobs); dErr == nil {
					files, ok = list, true
				}
			} else if list, dErr := ListWorktreeChangedFilesWithOptions(ctx, worktreePath, artRev, ignoreGlobs); dErr == nil {
				files, ok = list, true
			}
		}
		diffCache[artRev] = files
		diffKnown[artRev] = ok
		return files, ok
	}

	canCarryForward := func(art EvidenceArtifactInput) bool {
		artRev := strings.TrimSpace(art.VerifiedRevision)
		if artRev == "" || artRev == curRev {
			return false
		}
		if !isCarryForwardEligibleEvidenceKindWithPack(art.Kind, activePack) {
			return false
		}
		changed, ok := changedSince(artRev)
		if !ok {
			return false
		}
		if evidenceKindTouchedByFilesWithPack(art.Kind, changed, activePack) {
			return false
		}
		return verifyEvidenceOnDisk(worktreePath, art)
	}

	for i := range combined {
		if canCarryForward(combined[i]) {
			combined[i].VerifiedRevision = curRev
			hasCurrent[evidenceKindACKey(combined[i].Kind, combined[i].ACID)] = struct{}{}
		}
	}

	var carried []EvidenceArtifactInput
	for i := len(allStored) - 1; i >= 0; i-- {
		raw := EvidenceArtifactInputsFromStore([]store.HarnessEvidenceArtifact{allStored[i]})[0]
		key := evidenceKindACKey(raw.Kind, raw.ACID)
		if _, exists := hasCurrent[key]; exists {
			continue
		}
		if !canCarryForward(raw) {
			continue
		}
		raw.VerifiedRevision = curRev
		hasCurrent[key] = struct{}{}
		carried = append(carried, raw)
	}
	return mergeEvidenceArtifactInputs(combined, carried)
}

func evidenceKindACKey(kind, acID string) string {
	return strings.ToLower(strings.TrimSpace(kind)) + "|" + strings.ToLower(strings.TrimSpace(acID))
}

func isCarryForwardEligibleEvidenceKind(kind string) bool {
	switch strings.ToLower(strings.TrimSpace(kind)) {
	case store.HarnessEvidenceContactSheet6View,
		store.HarnessEvidenceWireframe,
		store.HarnessEvidenceUVChecker,
		store.HarnessEvidenceBlenderViewport8View,
		store.HarnessEvidenceURPFilmstrip8Frame,
		store.HarnessEvidenceAudioSyncReport,
		store.HarnessEvidencePlaymodeScreenshot,
		store.HarnessEvidenceVRAMFPSProfile:
		return true
	default:
		return false
	}
}

func isCarryForwardEligibleEvidenceKindWithPack(kind string, activePack *packs.DomainPack) bool {
	// WARNING: A report command verifies exactly one revision. Never relabel an older report.
	if commandEvidenceKinds(activePack)[strings.ToLower(strings.TrimSpace(kind))] {
		return false
	}
	if isCarryForwardEligibleEvidenceKind(kind) {
		return true
	}
	if activePack == nil {
		return false
	}
	for _, ev := range activePack.Verification.EvidenceKinds {
		if strings.EqualFold(ev.ID, strings.TrimSpace(kind)) && len(ev.CarryForwardInvalidatedByExts) > 0 {
			return true
		}
	}
	return false
}

func evidenceKindTouchedByFilesWithPack(kind string, changedFiles []string, activePack *packs.DomainPack) bool {
	if activePack != nil {
		for _, ev := range activePack.Verification.EvidenceKinds {
			if strings.EqualFold(ev.ID, strings.TrimSpace(kind)) && len(ev.CarryForwardInvalidatedByExts) > 0 {
				return anyFileMatchesExts(changedFiles, ev.CarryForwardInvalidatedByExts)
			}
		}
	}
	return evidenceKindTouchedByFiles(kind, changedFiles)
}

func anyFileMatchesExts(changedFiles, exts []string) bool {
	extSet := make(map[string]struct{}, len(exts))
	for _, e := range exts {
		if norm := strings.ToLower(strings.TrimSpace(e)); norm != "" {
			extSet[norm] = struct{}{}
		}
	}
	for _, raw := range changedFiles {
		f := strings.ToLower(normalizeRepoPath(raw))
		if f == "" {
			continue
		}
		if _, hit := extSet[path.Ext(f)]; hit {
			return true
		}
	}
	return false
}

// evidenceKindTouchedByFiles reports whether any path in changedFiles can invalidate
// a prior verified evidence artifact of kind.
func evidenceKindTouchedByFiles(kind string, changedFiles []string) bool {
	if len(changedFiles) == 0 {
		return false
	}
	normKind := strings.ToLower(strings.TrimSpace(kind))
	for _, raw := range changedFiles {
		f := strings.ToLower(normalizeRepoPath(raw))
		if f == "" {
			continue
		}
		ext := path.Ext(f)
		switch normKind {
		case store.HarnessEvidenceContactSheet6View,
			store.HarnessEvidenceWireframe,
			store.HarnessEvidenceUVChecker,
			store.HarnessEvidenceBlenderViewport8View:
			switch ext {
			case ".fbx", ".glb", ".gltf", ".obj", ".blend", ".dae", ".stl",
				".png", ".jpg", ".jpeg", ".tga", ".exr", ".hdr", ".psd", ".dds",
				".mat", ".prefab", ".anim", ".controller", ".avatar":
				return true
			}
		case store.HarnessEvidenceURPFilmstrip8Frame:
			switch ext {
			case ".shader", ".hlsl", ".cginc", ".compute", ".shadergraph", ".shadersubgraph",
				".vfx", ".mat", ".unity", ".prefab", ".png", ".tga", ".exr", ".hdr":
				return true
			}
		case store.HarnessEvidenceAudioSyncReport:
			switch ext {
			case ".wav", ".ogg", ".mp3", ".flac", ".aiff", ".mixer", ".anim", ".controller":
				return true
			}
			if strings.Contains(f, "/audio/") || strings.HasPrefix(f, "audio/") ||
				strings.Contains(f, "/sfx/") || strings.HasPrefix(f, "sfx/") ||
				strings.Contains(f, "/sound/") {
				return true
			}
		case store.HarnessEvidencePlaymodeScreenshot, store.HarnessEvidenceVRAMFPSProfile:
			switch ext {
			case ".md", ".txt", ".rst", ".adoc":
				continue
			default:
				return true
			}
		default:
			return true
		}
	}
	return false
}

func verifyEvidenceOnDisk(wt string, art EvidenceArtifactInput) bool {
	resolved := resolveEvidenceFilePath(wt, art.FilePath)
	if resolved == "" {
		return false
	}
	info, err := os.Stat(resolved)
	if err != nil || info.IsDir() || info.Size() == 0 {
		return false
	}
	expected := strings.ToLower(strings.TrimSpace(art.SHA256))
	if expected == "" {
		return false
	}
	actual, err := computeFileSHA256Hex(resolved)
	return err == nil && actual == expected
}

func listTreeChangedFiles(ctx context.Context, worktreePath, baseRef, targetTreeSHA string, ignoreGlobs []string) ([]string, error) {
	diffOut, err := runGitCommand(ctx, worktreePath, "diff-tree", "-r", "-M", "--name-status", "-z", baseRef, targetTreeSHA)
	if err != nil {
		return nil, err
	}
	seen := make(map[string]struct{})
	var out []string
	for _, p := range parseNameStatusZ(diffOut) {
		norm := normalizeRepoPath(p)
		if norm == "" || MatchesAnyIgnoreGlob(norm, ignoreGlobs) {
			continue
		}
		if _, dup := seen[norm]; !dup {
			seen[norm] = struct{}{}
			out = append(out, norm)
		}
	}
	return out, nil
}

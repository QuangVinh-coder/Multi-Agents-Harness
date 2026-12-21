package harnessloop

import (
	"context"
	"os"
	"path"
	"strings"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// collectSessionEvidenceInputsForWorktree gathers exact-revision and current-run evidence
// artifacts, and safely carries forward valid prior 3D/Audio/visual evidence artifacts (M3)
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
	combined := c.collectSessionEvidenceInputs(ctx, sid, runID, curRev, explicit)
	studioSt, ok := c.Store.(StudioReviewStore)
	if !ok || strings.TrimSpace(worktreePath) == "" || strings.TrimSpace(curRev) == "" {
		return combined
	}

	allStored, err := studioSt.ListHarnessEvidenceArtifactsForSession(ctx, sid, "")
	if err != nil || len(allStored) == 0 {
		return combined
	}

	// Track (kind, acId) pairs already satisfied on curRev so newer artifacts always win.
	hasCurrent := make(map[string]struct{}, len(combined))
	for _, a := range combined {
		if strings.TrimSpace(a.VerifiedRevision) == "" || strings.TrimSpace(a.VerifiedRevision) == curRev {
			hasCurrent[evidenceKindACKey(a.Kind, a.ACID)] = struct{}{}
		}
	}

	// Also upgrade any run-scoped prior-revision artifact already in combined if it is eligible for M3 carry-forward.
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
		if !isCarryForwardEligibleEvidenceKind(art.Kind) {
			return false
		}
		changed, ok := changedSince(artRev)
		if !ok {
			return false
		}
		if evidenceKindTouchedByFiles(art.Kind, changed) {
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

	// Walk newest -> oldest so the latest valid prior artifact for each (kind, acId) is carried forward.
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
				strings.Contains(f, "/sfx/") || strings.Contains(f, "/sound/") {
				return true
			}
		case store.HarnessEvidencePlaymodeScreenshot, store.HarnessEvidenceVRAMFPSProfile:
			switch ext {
			case ".md", ".txt", ".rst", ".adoc":
				// Pure documentation edits do not alter runtime PlayMode visuals/perf.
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

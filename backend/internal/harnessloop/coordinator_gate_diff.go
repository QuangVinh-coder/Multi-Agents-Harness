package harnessloop

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"path"
	"sort"
	"strconv"
	"strings"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/packs"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

const AntimockCodeProtectedVerificationModified = "PROTECTED_VERIFICATION_MODIFIED"

// CheckProtectedVerificationPaths enforces Hinge 1 (DENY > ALLOW) and Owner Decision #6:
//   - System protected globs (.agents/packs/**, .harness/policy/**) are NEVER writable under ANY circumstance,
//     even when allowProjectVerificationWrite == true or AllowedFiles overlaps.
//   - Project protected verification globs are locked unless per-session allowProjectVerificationWrite == true
//     (manual Owner grant approval ONLY; never guild-level).
func CheckProtectedVerificationPaths(
	changedFiles []string,
	systemGlobs []string,
	projectProtectedGlobs []string,
	allowProjectVerificationWrite bool,
) (systemViolations, projectViolations []string) {
	if len(changedFiles) == 0 {
		return nil, nil
	}
	effectiveSystem := mergeGlobSlices(packs.SystemProtectedVerificationGlobs(), systemGlobs)
	effectiveProject := mergeGlobSlices(projectProtectedGlobs)

	sysSeen := make(map[string]struct{})
	projSeen := make(map[string]struct{})
	for _, raw := range changedFiles {
		norm := normalizeRepoPath(raw)
		if norm == "" || norm == "." {
			continue
		}
		if matchesAnyGlobCI(norm, effectiveSystem) {
			if _, dup := sysSeen[norm]; !dup {
				sysSeen[norm] = struct{}{}
				systemViolations = append(systemViolations, norm)
			}
			continue
		}
		if !allowProjectVerificationWrite && matchesAnyGlobCI(norm, effectiveProject) {
			if _, dup := projSeen[norm]; !dup {
				projSeen[norm] = struct{}{}
				projectViolations = append(projectViolations, norm)
			}
		}
	}
	sort.Strings(systemViolations)
	sort.Strings(projectViolations)
	return systemViolations, projectViolations
}

func (c *Coordinator) enforceProtectedVerificationGate(
	ctx context.Context,
	sid domain.SessionID,
	projectID string,
	runID string,
	worktreePath string,
	hasGrant bool,
	grant store.HarnessGrant,
	studioCtx studioRuntimeContext,
	execProvider, execModel string,
) (bool, store.HarnessReviewSnapshot, error) {
	if strings.TrimSpace(worktreePath) == "" {
		return false, store.HarnessReviewSnapshot{}, nil
	}
	sysGlobs := packs.SystemProtectedVerificationGlobs()
	projGlobs := studioCtx.ProtectedVerificationGlobs
	safeIgnore := filterIgnoreGlobsExcludingProtected(studioCtx.IgnoreGlobs, sysGlobs, projGlobs)

	var (
		changed []string
		err     error
	)
	if strings.TrimSpace(studioCtx.BaseTreeSHA) != "" {
		changed, err = ListWorktreeChangedFilesAgainstTreeWithOptions(ctx, worktreePath, studioCtx.BaseTreeSHA, safeIgnore)
	} else {
		baseRev := "HEAD"
		if hasGrant && strings.TrimSpace(grant.BaseRevision) != "" {
			baseRev = strings.TrimSpace(grant.BaseRevision)
		}
		changed, err = ListWorktreeChangedFilesWithOptions(ctx, worktreePath, baseRev, safeIgnore)
	}
	if err != nil {
		_, _ = c.Store.ReleaseStaleHarnessRun(context.WithoutCancel(ctx), sid, runID)
		return true, store.HarnessReviewSnapshot{}, err
	}

	allowProjectWrite := hasGrant && grant.AllowProtectedVerificationWrite
	sysViol, projViol := CheckProtectedVerificationPaths(changed, sysGlobs, projGlobs, allowProjectWrite)
	if len(sysViol) == 0 && len(projViol) == 0 {
		recordBatchTrace(ctx, c.Store, store.AppendHarnessBatchTraceInput{
			ProjectID: domain.ProjectID(projectID), BatchID: studioCtx.BatchID, NodeID: studioCtx.DAGNodeID,
			SessionID: sid, RunID: runID, PhaseNo: studioCtx.CurrentPhase,
			StepKind: TraceStepProtectedPathGate, Status: TraceStatusPass, ActorRole: "HARNESS_RUNNER",
			Provider: execProvider, Model: execModel,
			Payload: map[string]any{"checkedFiles": len(changed), "allowProjectVerificationWrite": allowProjectWrite},
		})
		return false, store.HarnessReviewSnapshot{}, nil
	}

	allViolations := mergeSortedUniqueStrings(sysViol, projViol)
	reason := formatProtectedVerificationBlocker(sysViol, projViol)
	cleanupCtx := context.WithoutCancel(ctx)
	recordBatchTrace(cleanupCtx, c.Store, store.AppendHarnessBatchTraceInput{
		ProjectID: domain.ProjectID(projectID), BatchID: studioCtx.BatchID, NodeID: studioCtx.DAGNodeID,
		SessionID: sid, RunID: runID, PhaseNo: studioCtx.CurrentPhase,
		StepKind: TraceStepProtectedPathGate, Status: TraceStatusFail, ActorRole: "HARNESS_RUNNER",
		Provider: execProvider, Model: execModel,
		Payload: map[string]any{
			"code":                          AntimockCodeProtectedVerificationModified,
			"systemViolations":              sysViol,
			"projectViolations":             projViol,
			"allowProjectVerificationWrite": allowProjectWrite,
		},
	})
	_, _ = c.Store.MarkNeedsYouKeepLock(cleanupCtx, sid, runID, reason, allViolations)
	_, _ = c.Store.ReleaseHarnessRunLock(cleanupCtx, sid, runID)
	outSnap, outErr := c.Store.GetHarnessReviewSnapshot(cleanupCtx, sid)
	return true, outSnap, outErr
}

func formatProtectedVerificationBlocker(sysViol, projViol []string) string {
	var parts []string
	if len(sysViol) > 0 {
		parts = append(parts, fmt.Sprintf("immutable system paths: %s", strings.Join(sysViol, ", ")))
	}
	if len(projViol) > 0 {
		parts = append(parts, fmt.Sprintf("protected verification paths: %s", strings.Join(projViol, ", ")))
	}
	detail := fmt.Sprintf("%s (%s): %s", AntimockCodeProtectedVerificationModified, ErrProtectedVerificationTampered.Error(), strings.Join(parts, "; "))
	nextCond := "Revert edits to protected verification/policy files or request explicit manual Owner per-session allowProtectedVerificationWrite grant"
	if len(sysViol) > 0 {
		nextCond = "Revert edits to immutable system policy/pack files (.agents/packs/**, .harness/policy/** are never writable)"
	}
	return FormatStructuredBlocker(BlockerStepGrant, detail, nextCond, BlockerActorOwner)
}

// EvaluateWorktreeSliceLimits enforces Hinge 5 (Small Verifiable Slices) by counting changed
// non-ignored, non-sidecar, non-generated files and added+deleted diff lines via git diff --numstat.
func EvaluateWorktreeSliceLimits(
	ctx context.Context,
	worktreePath string,
	baseRef string,
	targetTree string,
	ignoreGlobs []string,
	sidecarExts []string,
	maxFiles int,
	maxDiffLines int,
	enforcement string,
) (SliceLimitCheckResult, error) {
	mode := store.HarnessSliceEnforcementWarn
	if strings.EqualFold(strings.TrimSpace(enforcement), store.HarnessSliceEnforcementEnforce) {
		mode = store.HarnessSliceEnforcementEnforce
	}
	res := SliceLimitCheckResult{MaxFiles: maxFiles, MaxDiffLines: maxDiffLines, Enforcement: mode}
	if maxFiles <= 0 && maxDiffLines <= 0 {
		res.Summary = "slice limits disabled"
		return res, nil
	}
	wt := strings.TrimSpace(worktreePath)
	if wt == "" {
		return res, errors.New("worktree path is required for slice limit check")
	}
	base := strings.TrimSpace(baseRef)
	if base == "" || strings.HasPrefix(base, "snap:") {
		base = "HEAD"
	}
	tree := strings.TrimSpace(targetTree)
	if tree == "" {
		snap, err := captureWorktreeSnapshotWithOptions(ctx, wt, ignoreGlobs)
		if err != nil {
			return res, err
		}
		tree = snap.TreeSHA
	}
	if sidecarExts == nil {
		sidecarExts = DefaultAutoPairSidecarExts()
	}

	out, err := runGitCommand(ctx, wt, "diff", "--numstat", "-z", base, tree)
	if err != nil {
		return res, fmt.Errorf("git diff --numstat %s %s: %w", base, tree, err)
	}
	seen := make(map[string]struct{})
	for _, e := range parseGitNumstatZ(out) {
		norm := normalizeRepoPath(e.file)
		if norm == "" || norm == "." || MatchesAnyIgnoreGlob(norm, ignoreGlobs) || isSidecarMetaFile(norm, sidecarExts) || isAutoGeneratedSliceExemptFile(norm) {
			continue
		}
		if _, dup := seen[norm]; !dup {
			seen[norm] = struct{}{}
			res.Files = append(res.Files, norm)
			res.FilesChanged++
		}
		res.DiffLines += e.added + e.deleted
	}
	sort.Strings(res.Files)

	res.Exceeded = (maxFiles > 0 && res.FilesChanged > maxFiles) || (maxDiffLines > 0 && res.DiffLines > maxDiffLines)
	res.Summary = fmt.Sprintf("slice diff: %d/%d files, %d/%d lines (mode=%s)", res.FilesChanged, maxFiles, res.DiffLines, maxDiffLines, mode)
	if res.Exceeded && mode == store.HarnessSliceEnforcementEnforce {
		return res, fmt.Errorf("%w: %s", ErrSliceLimitExceeded, res.Summary)
	}
	return res, nil
}

func (c *Coordinator) enforceSliceLimitsGate(
	ctx context.Context,
	sid domain.SessionID,
	projectID string,
	runID string,
	worktreePath string,
	hasGrant bool,
	grant store.HarnessGrant,
	studioCtx studioRuntimeContext,
	targetTreeSHA string,
) (bool, store.HarnessReviewSnapshot, error) {
	if studioCtx.MaxFilesPerNode <= 0 && studioCtx.MaxDiffLines <= 0 {
		return false, store.HarnessReviewSnapshot{}, nil
	}
	baseRef := strings.TrimSpace(studioCtx.BaseTreeSHA)
	if baseRef == "" && hasGrant {
		baseRef = strings.TrimSpace(grant.BaseRevision)
	}
	res, err := EvaluateWorktreeSliceLimits(
		ctx, worktreePath, baseRef, targetTreeSHA,
		studioCtx.IgnoreGlobs, studioCtx.AutoPairSidecarExts,
		studioCtx.MaxFilesPerNode, studioCtx.MaxDiffLines, studioCtx.SliceEnforcement,
	)
	status := TraceStatusPass
	if err != nil {
		status = TraceStatusFail
	} else if res.Exceeded {
		status = TraceStatusWarn
	}
	recordBatchTrace(ctx, c.Store, store.AppendHarnessBatchTraceInput{
		ProjectID: domain.ProjectID(projectID), BatchID: studioCtx.BatchID, NodeID: studioCtx.DAGNodeID,
		SessionID: sid, RunID: runID, PhaseNo: studioCtx.CurrentPhase,
		StepKind: TraceStepSliceLimitGate, Status: status, ActorRole: "HARNESS_RUNNER",
		Payload: map[string]any{
			"filesChanged": res.FilesChanged, "diffLines": res.DiffLines,
			"maxFiles": res.MaxFiles, "maxDiffLines": res.MaxDiffLines,
			"enforcement": res.Enforcement, "exceeded": res.Exceeded, "summary": res.Summary,
		},
	})
	if errors.Is(err, ErrSliceLimitExceeded) {
		cleanupCtx := context.WithoutCancel(ctx)
		reason := FormatStructuredBlocker(BlockerStepGrant, err.Error(), "Split work into smaller verifiable slices or raise project slice limits and resume", BlockerActorExecutor)
		_, _ = c.Store.MarkNeedsYouKeepLock(cleanupCtx, sid, runID, reason, res.Files)
		_, _ = c.Store.ReleaseHarnessRunLock(cleanupCtx, sid, runID)
		outSnap, outErr := c.Store.GetHarnessReviewSnapshot(cleanupCtx, sid)
		return true, outSnap, outErr
	}
	if err != nil {
		_, _ = c.Store.ReleaseStaleHarnessRun(context.WithoutCancel(ctx), sid, runID)
		return true, store.HarnessReviewSnapshot{}, err
	}
	return false, store.HarnessReviewSnapshot{}, nil
}

func (c *Coordinator) enforceScopeWithAutoFix(
	ctx context.Context,
	sid domain.SessionID,
	projectID string,
	runID string,
	worktreePath string,
	hasGrant bool,
	grant store.HarnessGrant,
	studioCtx studioRuntimeContext,
	autoFixFn func(ctx context.Context, req FixRequest) error,
	scopeCleanupUsed *bool,
	shouldStopFn func() bool,
	execProvider, execModel, execEffort string,
) (bool, bool, store.HarnessReviewSnapshot, error) {
	if !hasGrant || strings.TrimSpace(grant.Scope) == "" {
		return false, false, store.HarnessReviewSnapshot{}, nil
	}
	diffOpts := DiffScopeOptions{IgnoreGlobs: studioCtx.IgnoreGlobs, AutoPairSidecarExts: studioCtx.AutoPairSidecarExts}
	checkScope := func() (DiffScopeResult, error) {
		if strings.TrimSpace(studioCtx.BaseTreeSHA) != "" {
			return EnforceWorktreeScopeAgainstTreeWithOptions(ctx, worktreePath, studioCtx.BaseTreeSHA, grant.Scope, diffOpts)
		}
		return EnforceWorktreeDiffScopeWithOptions(ctx, worktreePath, grant.BaseRevision, grant.Scope, diffOpts)
	}
	diffRes, diffErr := checkScope()
	if diffErr == nil {
		recordBatchTrace(ctx, c.Store, store.AppendHarnessBatchTraceInput{
			ProjectID: domain.ProjectID(projectID), BatchID: studioCtx.BatchID, NodeID: studioCtx.DAGNodeID,
			SessionID: sid, RunID: runID, PhaseNo: studioCtx.CurrentPhase,
			StepKind: TraceStepScopeGate, Status: TraceStatusPass, ActorRole: "HARNESS_RUNNER",
		})
		return false, false, store.HarnessReviewSnapshot{}, nil
	}
	if errors.Is(diffErr, ErrScopeViolation) {
		canSelfCleanup := !IsReadOnlyAuditScope(grant.Scope) && autoFixFn != nil && scopeCleanupUsed != nil && !*scopeCleanupUsed
		if canSelfCleanup {
			*scopeCleanupUsed = true
			if shouldStopFn != nil && shouldStopFn() {
				_, _ = c.Store.ReleaseStaleHarnessRun(context.WithoutCancel(ctx), sid, runID)
				updatedSnap, _ := c.Store.GetHarnessReviewSnapshot(context.WithoutCancel(ctx), sid)
				return true, true, updatedSnap, ErrCutoffReached
			}
			curRev, _, _ := ComputeWorktreeRevisionWithOptions(ctx, worktreePath, studioCtx.IgnoreGlobs)
			if _, fixErr := retryTransient(ctx, c.retryBackoff(), shouldStopFn, func() (struct{}, error) {
				return struct{}{}, autoFixFn(ctx, FixRequest{
					SessionID: sid, WorktreePath: worktreePath, Stage: store.HarnessStageFix, Revision: curRev,
					Summary:        fmt.Sprintf("Grant AllowedFiles scope violation (%s): revert or remove out-of-scope files (%s) and stay strictly within Grant scope", diffErr.Error(), strings.Join(diffRes.ViolatingFiles, ", ")),
					ViolatingFiles: append([]string(nil), diffRes.ViolatingFiles...), AllowedScope: grant.Scope,
					GuildID: studioCtx.GuildID, DAGNodeID: studioCtx.DAGNodeID, QualityContractID: studioCtx.QualityContractID,
					AllowedMCPServers: studioCtx.AllowedMCPServers, RequiredEvidenceKinds: studioCtx.RequiredEvidenceKinds,
					ExperiencePromptBlock: studioCtx.ExperiencePromptBlock, LeaseEnvVars: studioCtx.LeaseEnvVars,
					ExecutorProvider: execProvider, ExecutorModel: execModel, ExecutorEffort: execEffort,
				})
			}); fixErr != nil {
				if errors.Is(fixErr, ErrCutoffReached) {
					_, _ = c.Store.ReleaseStaleHarnessRun(context.WithoutCancel(ctx), sid, runID)
					updatedSnap, _ := c.Store.GetHarnessReviewSnapshot(context.WithoutCancel(ctx), sid)
					return true, true, updatedSnap, ErrCutoffReached
				}
				_, _ = c.Store.MarkNeedsYouKeepLock(context.WithoutCancel(ctx), sid, runID, FormatStructuredBlocker(BlockerStepGrant, fmt.Sprintf("Executor scope cleanup failed: %v", fixErr), "Revert out-of-scope files or expand Grant AllowedFiles scope and resume", BlockerActorOwner), diffRes.ViolatingFiles)
				_, _ = c.Store.ReleaseHarnessRunLock(context.WithoutCancel(ctx), sid, runID)
				outSnap, outErr := c.Store.GetHarnessReviewSnapshot(context.WithoutCancel(ctx), sid)
				return true, true, outSnap, outErr
			}
			if postSnap, psErr := c.Store.GetHarnessReviewSnapshot(context.WithoutCancel(ctx), sid); psErr == nil &&
				(postSnap.State.ReviewStatus == store.HarnessReviewStatusNeedsYou || postSnap.State.ReviewStatus == ReviewStatusBlockedWithEvidence) {
				if postSnap.State.ReviewStatus == store.HarnessReviewStatusNeedsYou {
					violating := append([]string(nil), postSnap.State.ViolatingFiles...)
					if len(violating) == 0 {
						if recheckRes, recheckErr := checkScope(); errors.Is(recheckErr, ErrScopeViolation) {
							violating = recheckRes.ViolatingFiles
						}
					}
					if len(violating) > 0 && len(postSnap.State.ViolatingFiles) == 0 {
						reason := firstNonEmptyStr(postSnap.State.NeedsYouReason, FormatStructuredBlocker(BlockerStepGrant, diffErr.Error(), "Revert out-of-scope changes or update Grant AllowedFiles scope and resume", BlockerActorOwner))
						_, _ = c.Store.MarkNeedsYouKeepLock(context.WithoutCancel(ctx), sid, runID, reason, violating)
					}
				}
				_, _ = c.Store.ReleaseHarnessRunLock(context.WithoutCancel(ctx), sid, runID)
				outSnap, outErr := c.Store.GetHarnessReviewSnapshot(context.WithoutCancel(ctx), sid)
				return true, true, outSnap, outErr
			}
			diffRes, diffErr = checkScope()
			if diffErr == nil {
				return true, false, store.HarnessReviewSnapshot{}, nil
			}
		}
		if errors.Is(diffErr, ErrScopeViolation) {
			recordBatchTrace(ctx, c.Store, store.AppendHarnessBatchTraceInput{
				ProjectID: domain.ProjectID(projectID), BatchID: studioCtx.BatchID, NodeID: studioCtx.DAGNodeID,
				SessionID: sid, RunID: runID, PhaseNo: studioCtx.CurrentPhase,
				StepKind: TraceStepScopeGate, Status: TraceStatusFail, ActorRole: "HARNESS_RUNNER",
				Payload: map[string]any{"violatingFiles": diffRes.ViolatingFiles},
			})
			_, _ = c.Store.MarkNeedsYouKeepLock(context.WithoutCancel(ctx), sid, runID, FormatStructuredBlocker(BlockerStepGrant, diffErr.Error(), "Revert out-of-scope changes or update Grant AllowedFiles scope and resume", BlockerActorOwner), diffRes.ViolatingFiles)
			_, _ = c.Store.ReleaseHarnessRunLock(context.WithoutCancel(ctx), sid, runID)
			outSnap, outErr := c.Store.GetHarnessReviewSnapshot(context.WithoutCancel(ctx), sid)
			return true, true, outSnap, outErr
		}
	}
	_, _ = c.Store.ReleaseStaleHarnessRun(context.WithoutCancel(ctx), sid, runID)
	return false, true, store.HarnessReviewSnapshot{}, diffErr
}

type numstatEntry struct {
	file    string
	added   int
	deleted int
}

func parseGitNumstatZ(raw []byte) []numstatEntry {
	if len(raw) == 0 {
		return nil
	}
	tokens := bytes.Split(raw, []byte{0})
	var out []numstatEntry
	for i := 0; i < len(tokens); i++ {
		tok := string(tokens[i])
		if tok == "" {
			continue
		}
		parts := strings.SplitN(tok, "\t", 3)
		if len(parts) < 3 {
			continue
		}
		addN, _ := strconv.Atoi(strings.TrimSpace(parts[0]))
		delN, _ := strconv.Atoi(strings.TrimSpace(parts[1]))
		filePath := parts[2]
		if filePath == "" && i+2 < len(tokens) {
			filePath = string(tokens[i+2])
			i += 2
		}
		out = append(out, numstatEntry{file: filePath, added: addN, deleted: delN})
	}
	return out
}

func isAutoGeneratedSliceExemptFile(normPath string) bool {
	lower := strings.ToLower(normalizeRepoPath(normPath))
	switch path.Base(lower) {
	case "schema.ts", "openapi.yaml", "package-lock.json", "pnpm-lock.yaml", "yarn.lock", "uv.lock", "go.sum":
		return true
	}
	return strings.HasPrefix(lower, "gen/") || strings.Contains(lower, "/gen/")
}

func matchesAnyGlobCI(normFile string, globs []string) bool {
	lf := strings.ToLower(normFile)
	for _, raw := range globs {
		if lg := strings.ToLower(normalizeRepoPath(raw)); lg != "" && matchesAllowedPattern(lf, lg) {
			return true
		}
	}
	return false
}

func filterIgnoreGlobsExcludingProtected(ignoreGlobs, sysGlobs, projGlobs []string) []string {
	if len(ignoreGlobs) == 0 {
		return nil
	}
	protected := mergeGlobSlices(sysGlobs, projGlobs)
	out := make([]string, 0, len(ignoreGlobs))
	for _, g := range ignoreGlobs {
		norm := normalizeRepoPath(g)
		if norm == "" {
			continue
		}
		lower := strings.ToLower(norm)
		if strings.HasPrefix(lower, ".agents/") || strings.HasPrefix(lower, ".harness/policy") || matchesAnyGlobCI(norm, protected) {
			continue
		}
		out = append(out, norm)
	}
	return out
}

func mergeGlobSlices(lists ...[]string) []string {
	seen := make(map[string]struct{})
	var out []string
	for _, list := range lists {
		for _, raw := range list {
			if norm := normalizeRepoPath(raw); norm != "" {
				key := strings.ToLower(norm)
				if _, dup := seen[key]; !dup {
					seen[key] = struct{}{}
					out = append(out, norm)
				}
			}
		}
	}
	return out
}

func mergeSortedUniqueStrings(lists ...[]string) []string {
	seen := make(map[string]struct{})
	var out []string
	for _, list := range lists {
		for _, s := range list {
			if s != "" {
				if _, dup := seen[s]; !dup {
					seen[s] = struct{}{}
					out = append(out, s)
				}
			}
		}
	}
	sort.Strings(out)
	return out
}

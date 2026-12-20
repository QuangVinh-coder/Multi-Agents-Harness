package harnessloop

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/google/uuid"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

const (
	// StudioDAGNodeStatusQuarantined marks a DAG node whose changes were safely rolled back
	// and isolated after exhausting CTO recovery or hitting an unrecoverable blocker during
	// automated batch execution, allowing independent sibling nodes to continue overnight.
	StudioDAGNodeStatusQuarantined = "QUARANTINED"
)

var (
	// ErrCTOFallbackExhausted is returned when all 4-polar-independent fallback Executor models
	// (and clean-session retries) have already been tried and failed in the active streak.
	ErrCTOFallbackExhausted = errors.New("cto fresh-session fallback executors exhausted")
)

// FreshSessionFixRequest describes a clean-context Executor recovery turn dispatched after
// CTO arbitration detects repeated errors or prior failed CTO retries, optionally switching
// to the next 4-polar-independent fallback Executor model.
type FreshSessionFixRequest struct {
	SessionID                 domain.SessionID
	ProjectID                 domain.ProjectID
	WorktreePath              string
	RunID                     string
	GuildID                   string
	DAGNodeID                 string
	QualityContractID         string
	AllowedScope              string
	AllowedMCPServers         []string
	ExperiencePromptBlock     string
	LeaseEnvVars              []string
	CurrentProvider           string
	CurrentModel              string
	CurrentEffort             string
	SelectedFallback          store.HarnessRoleEndpoint
	HasFallbackSwitch         bool
	FallbackCandidates        []store.HarnessRoleEndpoint
	ExcludedProvidersOrModels []store.HarnessRoleEndpoint
	TriedExecutors            []store.HarnessRoleEndpoint
	CTODirective              string
	RepeatedErrorSummary      string
	Findings                  []store.HarnessReviewFinding
	StagnationStats           store.CTOStagnationStats
	Attempt                   int
}

// NodeRollbackRequest configures a scoped Git rollback for a stuck DAG node or Full Auto task.
type NodeRollbackRequest struct {
	ProjectID           domain.ProjectID
	BatchID             string
	NodeID              string
	SessionID           domain.SessionID
	GuildID             string
	WorkspaceRoot       string
	AllowedFilesScope   string
	BaseRevision        string
	ProtectedBranches   []string
	IgnoreGlobs         []string
	AutoPairSidecarExts []string
	Reason              string
}

// SelectNextFallbackExecutor picks the first candidate (provider, model) pair that:
//  1. differs from current and every already-attempted pair in tried, and
//  2. preserves 4-polar role independence against every entry in excluded (QA, Red-Team, CTO,
//     as well as any provider-only or model-only exclusions).
func SelectNextFallbackExecutor(
	current store.HarnessRoleEndpoint,
	candidates []store.HarnessRoleEndpoint,
	excluded []store.HarnessRoleEndpoint,
	tried []store.HarnessRoleEndpoint,
) (store.HarnessRoleEndpoint, bool) {
	curNorm := normalizeRoleEndpoint(current, "")
	seen := make(map[string]struct{}, len(candidates))

	for _, rawCand := range candidates {
		cand := normalizeRoleEndpoint(rawCand, curNorm.Provider)
		if cand.Provider == "" || cand.Model == "" {
			continue
		}
		key := roleEndpointKey(cand)
		if _, dup := seen[key]; dup {
			continue
		}
		seen[key] = struct{}{}

		if sameRoleEndpoint(cand, curNorm) {
			continue
		}
		if containsRoleEndpoint(tried, cand, curNorm.Provider) {
			continue
		}
		if isExcludedRoleEndpoint(cand, excluded) {
			continue
		}
		return cand, true
	}
	return store.HarnessRoleEndpoint{}, false
}

// ParseFallbackRoleEndpoint parses a stored fallback spec ("[provider/]model[:effort]")
// into a HarnessRoleEndpoint and optional effort string.
func ParseFallbackRoleEndpoint(raw, defaultProvider string) (store.HarnessRoleEndpoint, string, bool) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return store.HarnessRoleEndpoint{}, "", false
	}
	parts := strings.SplitN(trimmed, ":", 2)
	effort := ""
	if len(parts) == 2 {
		effort = strings.TrimSpace(parts[1])
	}
	pm := strings.SplitN(strings.TrimSpace(parts[0]), "/", 2)
	var provider, model string
	if len(pm) == 2 {
		provider = strings.TrimSpace(pm[0])
		model = strings.TrimSpace(pm[1])
	} else {
		provider = strings.TrimSpace(defaultProvider)
		model = strings.TrimSpace(pm[0])
	}
	if provider == "" || model == "" {
		return store.HarnessRoleEndpoint{}, "", false
	}
	return store.HarnessRoleEndpoint{
		Provider: provider,
		Model:    model,
	}, effort, true
}

// ParseFallbackRoleEndpoints parses a list of fallback strings into deduplicated HarnessRoleEndpoints.
func ParseFallbackRoleEndpoints(rawFallbacks []string, defaultProvider string) []store.HarnessRoleEndpoint {
	if len(rawFallbacks) == 0 {
		return nil
	}
	seen := make(map[string]struct{}, len(rawFallbacks))
	out := make([]store.HarnessRoleEndpoint, 0, len(rawFallbacks))
	for _, raw := range rawFallbacks {
		ep, _, ok := ParseFallbackRoleEndpoint(raw, defaultProvider)
		if !ok {
			continue
		}
		key := roleEndpointKey(ep)
		if _, dup := seen[key]; dup {
			continue
		}
		seen[key] = struct{}{}
		out = append(out, ep)
	}
	return out
}

func normalizeRoleEndpoint(ep store.HarnessRoleEndpoint, defaultProvider string) store.HarnessRoleEndpoint {
	p := strings.TrimSpace(ep.Provider)
	if p == "" {
		p = strings.TrimSpace(defaultProvider)
	}
	m := strings.TrimSpace(ep.Model)
	return store.HarnessRoleEndpoint{
		Provider: p,
		Model:    m,
	}
}

func roleEndpointKey(ep store.HarnessRoleEndpoint) string {
	return strings.ToLower(strings.TrimSpace(ep.Provider)) + "\x00" + strings.ToLower(strings.TrimSpace(ep.Model))
}

func sameRoleEndpoint(a, b store.HarnessRoleEndpoint) bool {
	ap, am := strings.TrimSpace(a.Provider), strings.TrimSpace(a.Model)
	bp, bm := strings.TrimSpace(b.Provider), strings.TrimSpace(b.Model)
	if ap == "" || am == "" || bp == "" || bm == "" {
		return false
	}
	return strings.EqualFold(ap, bp) && strings.EqualFold(am, bm)
}

func containsRoleEndpoint(list []store.HarnessRoleEndpoint, target store.HarnessRoleEndpoint, defaultProvider string) bool {
	for _, item := range list {
		norm := normalizeRoleEndpoint(item, defaultProvider)
		if sameRoleEndpoint(norm, target) {
			return true
		}
	}
	return false
}

func isExcludedRoleEndpoint(cand store.HarnessRoleEndpoint, excluded []store.HarnessRoleEndpoint) bool {
	for _, ex := range excluded {
		ep := strings.TrimSpace(ex.Provider)
		em := strings.TrimSpace(ex.Model)
		switch {
		case ep != "" && em != "":
			if store.CheckRoleIndependence(cand.Provider, cand.Model, ep, em) != nil {
				return true
			}
		case ep != "" && em == "":
			if strings.EqualFold(cand.Provider, ep) {
				return true
			}
		case ep == "" && em != "":
			if strings.EqualFold(cand.Model, em) {
				return true
			}
		}
	}
	return false
}

func appendUniqueRoleEndpoint(dst []store.HarnessRoleEndpoint, ep store.HarnessRoleEndpoint) []store.HarnessRoleEndpoint {
	p := strings.TrimSpace(ep.Provider)
	m := strings.TrimSpace(ep.Model)
	if p == "" || m == "" {
		return dst
	}
	norm := store.HarnessRoleEndpoint{Provider: p, Model: m}
	for _, existing := range dst {
		if sameRoleEndpoint(existing, norm) {
			return dst
		}
	}
	return append(dst, norm)
}

func isUnboundedRollbackScope(patterns []string) bool {
	if len(patterns) == 0 {
		return true
	}
	for _, raw := range patterns {
		pat := normalizeRepoPath(raw)
		switch pat {
		case "*", "**", ".", "./", "/":
			return true
		}
	}
	return false
}

// RollbackScopedNodeChanges safely reverts tracked modifications and deletes newly created
// untracked files strictly matching req.AllowedFilesScope (plus configured companion sidecars
// such as ".meta") on a verified non-protected Git branch, leaving all sibling nodes' files untouched.
func RollbackScopedNodeChanges(ctx context.Context, req NodeRollbackRequest) ([]string, error) {
	wsRoot := strings.TrimSpace(req.WorkspaceRoot)
	if wsRoot == "" {
		return nil, ErrWorktreeMissing
	}
	absRoot, err := filepath.Abs(wsRoot)
	if err != nil {
		return nil, fmt.Errorf("resolve workspace root %q: %w", wsRoot, err)
	}
	absRoot = filepath.Clean(absRoot)

	branchName, err := ResolveCurrentGitBranch(ctx, absRoot)
	if err != nil {
		return nil, fmt.Errorf("scoped rollback requires named git branch: %w", err)
	}
	if IsProtectedBranch(branchName, req.ProtectedBranches) {
		return nil, fmt.Errorf("%w: scoped rollback refused on protected branch %q", store.ErrHarnessProtectedBranchLease, branchName)
	}

	scope := strings.TrimSpace(req.AllowedFilesScope)
	if scope == "" || IsReadOnlyAuditScope(scope) {
		return nil, nil
	}
	allowedPatterns := ParseAllowedFiles(scope)
	if isUnboundedRollbackScope(allowedPatterns) {
		return nil, fmt.Errorf("%w: scoped rollback refused on unbounded scope %q", store.ErrHarnessGrantScopeUnbounded, scope)
	}

	diffOpts := DiffScopeOptions{
		IgnoreGlobs:         req.IgnoreGlobs,
		AutoPairSidecarExts: req.AutoPairSidecarExts,
	}
	sidecarExts := diffOpts.effectiveSidecarExts()

	restoreSource := strings.TrimSpace(req.BaseRevision)
	if restoreSource == "" || strings.HasPrefix(restoreSource, "snap:") || !gitTreeIshExists(ctx, absRoot, restoreSource) {
		restoreSource = "HEAD"
	}

	changedSet := make(map[string]struct{})
	changedVsBase, err := ListWorktreeChangedFilesWithOptions(ctx, absRoot, restoreSource, req.IgnoreGlobs)
	if err != nil {
		return nil, fmt.Errorf("list changed files for scoped rollback (%s): %w", restoreSource, err)
	}
	for _, f := range changedVsBase {
		changedSet[f] = struct{}{}
	}
	if restoreSource != "HEAD" {
		if changedVsHead, hErr := ListWorktreeChangedFilesWithOptions(ctx, absRoot, "HEAD", req.IgnoreGlobs); hErr == nil {
			for _, f := range changedVsHead {
				changedSet[f] = struct{}{}
			}
		}
	}

	var targetFiles []string
	for f := range changedSet {
		norm := normalizeRepoPath(f)
		if norm == "" || norm == "." || MatchesAnyIgnoreGlob(norm, req.IgnoreGlobs) {
			continue
		}
		if matchesAnyAllowedPatternWithSidecars(norm, allowedPatterns, sidecarExts) {
			targetFiles = append(targetFiles, norm)
		}
	}
	if len(targetFiles) == 0 {
		return nil, nil
	}
	sort.Strings(targetFiles)

	var rolledBack []string
	for _, relPath := range targetFiles {
		diskPath, safe := resolveSafeScopedDiskPath(absRoot, relPath)
		if !safe {
			continue
		}

		inBase := gitObjectExists(ctx, absRoot, restoreSource+":"+relPath)
		inHead := gitObjectExists(ctx, absRoot, "HEAD:"+relPath)

		if inBase {
			if _, coErr := runGitCommand(ctx, absRoot, "checkout", restoreSource, "--", relPath); coErr != nil {
				return rolledBack, fmt.Errorf("scoped git checkout %s -- %s: %w", restoreSource, relPath, coErr)
			}
			if !inHead {
				// File existed in pre-node snapshot as an untracked file; unstage from index while keeping restored bytes.
				_, _ = runGitCommand(ctx, absRoot, "reset", "-q", "HEAD", "--", relPath)
			}
			rolledBack = append(rolledBack, relPath)
			continue
		}

		// File did not exist in restoreSource (created by the stuck node): unstage if added and delete from disk.
		_, _ = runGitCommand(ctx, absRoot, "rm", "-f", "--cached", "--ignore-unmatch", "--", relPath)
		if rmErr := os.Remove(diskPath); rmErr != nil && !errors.Is(rmErr, os.ErrNotExist) {
			return rolledBack, fmt.Errorf("remove untracked stuck-node file %s: %w", relPath, rmErr)
		}
		pruneEmptyParentDirs(absRoot, filepath.Dir(diskPath))
		rolledBack = append(rolledBack, relPath)
	}

	return rolledBack, nil
}

func gitTreeIshExists(ctx context.Context, wsRoot, rev string) bool {
	rev = strings.TrimSpace(rev)
	if rev == "" {
		return false
	}
	_, err := runGitCommand(ctx, wsRoot, "rev-parse", "--verify", "--quiet", rev+"^{tree}")
	return err == nil
}

func gitObjectExists(ctx context.Context, wsRoot, spec string) bool {
	_, err := runGitCommand(ctx, wsRoot, "cat-file", "-e", spec)
	return err == nil
}

func resolveSafeScopedDiskPath(absRoot, relRepoPath string) (string, bool) {
	joined := filepath.Clean(filepath.Join(absRoot, filepath.FromSlash(relRepoPath)))
	rel, err := filepath.Rel(absRoot, joined)
	if err != nil {
		return "", false
	}
	if rel == "." || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) || filepath.IsAbs(rel) {
		return "", false
	}
	return joined, true
}

func pruneEmptyParentDirs(absRoot, startDir string) {
	cur := filepath.Clean(startDir)
	root := filepath.Clean(absRoot)
	for cur != "" && cur != root && cur != "." {
		rel, err := filepath.Rel(root, cur)
		if err != nil || rel == "." || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
			return
		}
		entries, err := os.ReadDir(cur)
		if err != nil || len(entries) > 0 {
			return
		}
		if err := os.Remove(cur); err != nil {
			return
		}
		cur = filepath.Dir(cur)
	}
}

// PropagateQuarantineToDownstreamDAGNodes marks all direct and transitive downstream Phase 3
// Specialist DAG nodes that depend on quarantinedNodeID as BLOCKED ("upstream node <id> quarantined")
// while leaving independent sibling nodes and Phases 4-6 batch verification nodes intact.
func PropagateQuarantineToDownstreamDAGNodes(
	ctx context.Context,
	st StudioDAGStore,
	projectID domain.ProjectID,
	batchID string,
	quarantinedNodeID string,
) ([]store.HarnessProductionDAGNode, error) {
	if st == nil || strings.TrimSpace(quarantinedNodeID) == "" {
		return nil, nil
	}
	snap, err := st.GetHarnessProductionDAGSnapshot(ctx, projectID, batchID)
	if err != nil {
		return nil, err
	}

	dependentsOf := make(map[string][]store.HarnessProductionDAGNode, len(snap.Nodes))
	for _, n := range snap.Nodes {
		// Propagate only across Specialist execution nodes (<= Phase 3) so Phases 4-6
		// Integrated UAT / Red-Team / Release Distillation can still complete for healthy siblings.
		if n.PhaseNo > store.HarnessDAGPhaseNoSpecialistExec {
			continue
		}
		for _, depID := range n.DependsOnNodeIDs {
			dependentsOf[strings.TrimSpace(depID)] = append(dependentsOf[strings.TrimSpace(depID)], n)
		}
	}

	reason := fmt.Sprintf("upstream node %s quarantined", quarantinedNodeID)
	visited := map[string]bool{quarantinedNodeID: true}
	queue := []string{quarantinedNodeID}
	var blockedNodes []store.HarnessProductionDAGNode

	for len(queue) > 0 {
		curID := queue[0]
		queue = queue[1:]

		for _, child := range dependentsOf[curID] {
			if visited[child.ID] {
				continue
			}
			visited[child.ID] = true
			queue = append(queue, child.ID)

			stUpper := strings.ToUpper(strings.TrimSpace(child.Status))
			if stUpper == store.HarnessDAGNodeDone ||
				stUpper == store.HarnessDAGNodeSkipped ||
				stUpper == StudioDAGNodeStatusQuarantined {
				continue
			}
			updated, uErr := st.UpdateHarnessProductionDAGNodeState(ctx, store.UpdateHarnessProductionDAGNodeStateInput{
				NodeID:      child.ID,
				Status:      store.HarnessDAGNodeBlocked,
				BlockReason: &reason,
			})
			if uErr != nil {
				return blockedNodes, uErr
			}
			blockedNodes = append(blockedNodes, updated)
		}
	}
	return blockedNodes, nil
}

func isUpstreamQuarantineBlockReason(reason string) bool {
	lower := strings.ToLower(strings.TrimSpace(reason))
	return strings.HasPrefix(lower, "upstream node ") && strings.HasSuffix(lower, " quarantined")
}

func ensureInPlaceLeaseIgnoreGlobs(workspaceMode string, ignoreGlobs []string) []string {
	if !strings.EqualFold(strings.TrimSpace(workspaceMode), store.HarnessWorkspaceModeInPlaceBranchLease) {
		return ignoreGlobs
	}
	if MatchesAnyIgnoreGlob(HarnessLeaseRelPath, ignoreGlobs) {
		return ignoreGlobs
	}
	out := make([]string, 0, len(ignoreGlobs)+1)
	out = append(out, ignoreGlobs...)
	out = append(out, "Library/AntigravityBridgeV2/**")
	return out
}

// buildQuarantineBlockReason combines the failure root cause with any CTO diagnosis recorded in snap.Rounds.
func buildQuarantineBlockReason(snap store.HarnessReviewSnapshot, runErr error, fallbackReason string) string {
	var parts []string
	addPart := func(s string) {
		clean := strings.TrimSpace(s)
		if clean == "" {
			return
		}
		for _, existing := range parts {
			if strings.Contains(existing, clean) {
				return
			}
			if strings.Contains(clean, existing) {
				// Replace shorter substring with fuller message.
				for i := range parts {
					if parts[i] == existing {
						parts[i] = clean
						return
					}
				}
			}
		}
		parts = append(parts, clean)
	}

	if runErr != nil {
		addPart(runErr.Error())
	}
	addPart(snap.State.NeedsYouReason)
	addPart(snap.State.StaleReason)
	addPart(fallbackReason)

	// Append latest CTO diagnosis and latest QA failure summary if not already present.
	for i := len(snap.Rounds) - 1; i >= 0; i-- {
		rd := snap.Rounds[i]
		if strings.EqualFold(rd.Stage, store.HarnessStageCTO) && strings.TrimSpace(rd.Summary) != "" {
			addPart("CTO diagnosis: " + strings.TrimSpace(rd.Summary))
			break
		}
	}
	for i := len(snap.Rounds) - 1; i >= 0; i-- {
		rd := snap.Rounds[i]
		if (strings.EqualFold(rd.Stage, store.HarnessStageQA) || strings.EqualFold(rd.Stage, store.HarnessStageReview)) &&
			strings.TrimSpace(rd.Summary) != "" {
			addPart("QA root cause: " + strings.TrimSpace(rd.Summary))
			break
		}
	}

	if len(parts) == 0 {
		return "node quarantined after exhausting automated recovery"
	}
	return strings.Join(parts, " | ")
}

// markSessionReviewQuarantined transitions a rolled-back session's review_status to "QUARANTINED"
// with an idle run lock so shared-workspace sibling sessions are not blocked by CheckHarnessWorktreeAvailable.
func markSessionReviewQuarantined(
	ctx context.Context,
	st ReviewStore,
	sid domain.SessionID,
	worktreePath string,
	guildID string,
	reason string,
	ignoreGlobs []string,
) {
	if st == nil || strings.TrimSpace(string(sid)) == "" {
		return
	}
	cleanCtx := context.WithoutCancel(ctx)
	if snap, err := st.GetHarnessReviewSnapshot(cleanCtx, sid); err == nil && snap.State.ActiveRunID != "" {
		_, _ = st.ReleaseHarnessRunLock(cleanCtx, sid, snap.State.ActiveRunID)
	}
	rev := "HEAD"
	if strings.TrimSpace(worktreePath) != "" {
		if computed, _, err := ComputeWorktreeRevisionWithOptions(cleanCtx, worktreePath, ignoreGlobs); err == nil && computed != "" {
			rev = computed
		}
	}
	qRunID := "quarantine-" + uuid.NewString()
	if _, acqErr := st.AcquireHarnessRun(cleanCtx, store.AcquireHarnessRunInput{
		SessionID: sid,
		RunID:     qRunID,
		Stage:     StudioDAGNodeStatusQuarantined,
		Revision:  rev,
		GuildID:   guildID,
	}); acqErr != nil {
		return
	}
	_, _ = st.CompleteHarnessRun(cleanCtx, store.CompleteHarnessRunInput{
		SessionID:        sid,
		RunID:            qRunID,
		ExpectedRevision: rev,
		Status:           StudioDAGNodeStatusQuarantined,
		Summary:          reason,
	})
}

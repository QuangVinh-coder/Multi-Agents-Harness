package harnessloop

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"sort"
	"strings"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/packs"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

func (m *UnifiedFullAutoCompat) prepareQuickCompatNodes(
	ctx context.Context,
	projectID domain.ProjectID,
	batchID, workspaceRoot string,
	pol store.HarnessProjectPolicy,
	activePack *packs.DomainPack,
	sessionIDs []domain.SessionID,
	integrationID domain.SessionID,
	quarantine bool,
) ([]store.UpsertHarnessProductionDAGNodeInput, error) {
	intID := domain.SessionID(strings.TrimSpace(string(integrationID)))
	if sessionIDs != nil && len(sessionIDs) == 0 {
		return nil, fmt.Errorf("%w: select at least one source task", store.ErrFullAutoNoEligibleTasks)
	}
	selected := make(map[domain.SessionID]struct{}, len(sessionIDs))
	for _, raw := range sessionIDs {
		sid := domain.SessionID(strings.TrimSpace(string(raw)))
		if sid == "" || sid == intID {
			return nil, fmt.Errorf("%w: select valid source tasks distinct from integration session", store.ErrFullAutoNoEligibleTasks)
		}
		selected[sid] = struct{}{}
	}
	if err := m.Store.AutoApproveProjectGrantsForFullAuto(ctx, projectID, selected); err != nil {
		return nil, err
	}
	grants, err := m.Store.ListApprovedHarnessGrantsForProject(ctx, projectID)
	if err != nil {
		return nil, err
	}
	ignoreGlobs := ensureInPlaceLeaseIgnoreGlobs(pol.WorkspaceMode, pol.IgnoreGlobs)

	type planned struct {
		grant        store.HarnessGrant
		wt           string
		wtKey        string
		alreadyReady bool
		readyRev     string
	}
	var regular []planned
	var integration *planned
	queued := make(map[domain.SessionID]struct{}, len(selected))

	for _, g := range grants {
		if len(selected) > 0 {
			if _, ok := selected[g.SessionID]; !ok && g.SessionID != intID {
				continue
			}
		}
		if g.ValidateApprovedForRun() != nil {
			continue
		}
		sess, found, sErr := m.Store.GetSession(ctx, g.SessionID)
		if sErr != nil || !found || sess.ProjectID != projectID || sess.IsTerminated {
			continue
		}
		wt := filepath.Clean(strings.TrimSpace(sess.Metadata.WorkspacePath))
		if wt == "" || wt == "." {
			continue
		}
		revSnap, rErr := m.Store.GetHarnessReviewSnapshot(ctx, g.SessionID)
		if rErr != nil {
			return nil, rErr
		}
		if revSnap.State.EscalationLocked {
			if _, explicit := selected[g.SessionID]; explicit {
				return nil, fmt.Errorf("%w: session %s is locked awaiting CTO arbitration", store.ErrFullAutoNoEligibleTasks, g.SessionID)
			}
			continue
		}
		if revSnap.State.ReviewStatus == store.HarnessReviewStatusQAPass && g.SessionID != intID && intID == "" {
			continue
		}
		p := planned{grant: g, wt: wt, wtKey: worktreeQueueKey(wt)}
		if g.SessionID != intID && intID != "" && revSnap.State.ReviewStatus == store.HarnessReviewStatusQAPass {
			if rev := nonSnapRevision(revSnap.State.CurrentRevision); rev != "" {
				if curRev, dirty, cErr := ComputeWorktreeRevisionWithOptions(ctx, wt, ignoreGlobs); cErr == nil && !dirty && curRev == rev {
					p.alreadyReady = true
					p.readyRev = rev
				}
			}
		}
		if g.SessionID == intID {
			integration = &p
			continue
		}
		regular = append(regular, p)
		queued[g.SessionID] = struct{}{}
	}

	if len(selected) > 0 && len(queued) != len(selected) {
		var missing []string
		for sid := range selected {
			if _, ok := queued[sid]; !ok {
				missing = append(missing, string(sid))
			}
		}
		sort.Strings(missing)
		return nil, fmt.Errorf("%w: selected sessions unavailable: %s", store.ErrFullAutoNoEligibleTasks, strings.Join(missing, ", "))
	}
	if len(regular) == 0 {
		return nil, fmt.Errorf("%w: no eligible approved sessions found", store.ErrFullAutoNoEligibleTasks)
	}
	if intID != "" && integration == nil {
		return nil, fmt.Errorf("%w: integration session %s is not eligible", store.ErrFullAutoNoEligibleTasks, intID)
	}

	sort.Slice(regular, func(i, j int) bool {
		if regular[i].wtKey != regular[j].wtKey {
			return regular[i].wtKey < regular[j].wtKey
		}
		return regular[i].grant.SessionID < regular[j].grant.SessionID
	})

	defaultGuild := defaultQuickModeGuildID(activePack)
	lastByWT := make(map[string]string)
	var allRegularIDs []string
	nodes := make([]store.UpsertHarnessProductionDAGNodeInput, 0, len(regular)+1)
	for i, p := range regular {
		nodeID := fmt.Sprintf("%s-q3-%s", batchID, string(p.grant.SessionID))
		var deps []string
		// When quarantine is enabled, failed predecessors are rolled back cleanly so independent
		// siblings on the same worktree must NOT be cascade-blocked via DependsOnNodeIDs;
		// executeQuickModePhase3 still serializes them strictly by worktree via seenWTInWave + wtLocks.
		if !quarantine {
			if prev, ok := lastByWT[p.wtKey]; ok {
				deps = []string{prev}
			}
		}
		lastByWT[p.wtKey] = nodeID
		allRegularIDs = append(allRegularIDs, nodeID)
		gid := defaultGuild
		if resolved, _, ok := ResolveGuildIDForPack(activePack, p.grant.GuildID); ok {
			gid = resolved
		}
		status := store.HarnessDAGNodePending
		if p.alreadyReady {
			status = store.HarnessDAGNodeDone
		}
		nodes = append(nodes, store.UpsertHarnessProductionDAGNodeInput{
			ID: nodeID, BatchID: batchID, ProjectID: projectID, SessionID: p.grant.SessionID,
			PhaseNo: store.HarnessDAGPhaseNoSpecialistExec, PhaseKind: store.HarnessDAGPhaseSpecialistExec,
			GuildID: gid, Title: fmt.Sprintf("Quick Task %s", p.grant.SessionID),
			TaskPrompt: "Execute approved session task within Grant AllowedFiles scope",
			DependsOnNodeIDs: deps, AllowedFilesScope: firstNonEmptyStr(p.grant.Scope, "src/**"),
			Status: status, HandoffRevision: p.readyRev,
			HandoffPayload: map[string]any{"worktreePath": p.wt, "worktreeKey": p.wtKey, "quickMode": true, "isIntegration": false},
			SeqOrder:       i + 1,
		})
	}
	if integration != nil {
		intNodeID := fmt.Sprintf("%s-q3-int-%s", batchID, string(integration.grant.SessionID))
		gid := defaultGuild
		if resolved, _, ok := ResolveGuildIDForPack(activePack, integration.grant.GuildID); ok {
			gid = resolved
		}
		nodes = append(nodes, store.UpsertHarnessProductionDAGNodeInput{
			ID: intNodeID, BatchID: batchID, ProjectID: projectID, SessionID: integration.grant.SessionID,
			PhaseNo: store.HarnessDAGPhaseNoSpecialistExec, PhaseKind: store.HarnessDAGPhaseSpecialistExec,
			GuildID: gid, Title: fmt.Sprintf("Quick Integration %s", integration.grant.SessionID),
			TaskPrompt: "Merge verified source worktrees and run integration QA",
			DependsOnNodeIDs: allRegularIDs, AllowedFilesScope: firstNonEmptyStr(integration.grant.Scope, "src/**"),
			Status: store.HarnessDAGNodePending,
			HandoffPayload: map[string]any{"worktreePath": integration.wt, "worktreeKey": integration.wtKey, "quickMode": true, "isIntegration": true},
			SeqOrder: len(nodes) + 1,
		})
	}
	return nodes, nil
}

func (m *UnifiedFullAutoCompat) wrapMergeBranchesFn(
	batchID string,
	pol store.HarnessProjectPolicy,
) func(ctx context.Context, projectID domain.ProjectID, readyWorktrees []string, req InitialExecRequest) error {
	if m.MergeBranchesFn == nil {
		return nil
	}
	ignoreGlobs := ensureInPlaceLeaseIgnoreGlobs(pol.WorkspaceMode, pol.IgnoreGlobs)
	return func(ctx context.Context, projectID domain.ProjectID, readyWorktrees []string, req InitialExecRequest) error {
		snap, err := m.Store.GetHarnessProductionDAGSnapshot(ctx, projectID, batchID)
		if err == nil {
			// Track ONLY the latest DONE node per worktree: on shared worktrees, earlier DONE nodes
			// are legitimately advanced by their successor's verified handoff commit.
			latestByWT := make(map[string]store.HarnessProductionDAGNode)
			wtPathByKey := make(map[string]string)
			for _, n := range snap.Nodes {
				if isQuickIntegrationNode(n) || n.Status != store.HarnessDAGNodeDone || n.SessionID == "" {
					continue
				}
				wt := quickNodeWorktreePath(ctx, m.Store, n, "")
				expectedRev := strings.TrimSpace(n.HandoffRevision)
				if wt == "" || expectedRev == "" {
					continue
				}
				wtKey := worktreeQueueKey(wt)
				prev, exists := latestByWT[wtKey]
				if !exists || n.SeqOrder > prev.SeqOrder || (n.SeqOrder == prev.SeqOrder && n.UpdatedAt.After(prev.UpdatedAt)) {
					latestByWT[wtKey] = n
					wtPathByKey[wtKey] = wt
				}
			}
			for wtKey, n := range latestByWT {
				wt := wtPathByKey[wtKey]
				expectedRev := strings.TrimSpace(n.HandoffRevision)
				curRev, dirty, rErr := ComputeWorktreeRevisionWithOptions(ctx, wt, ignoreGlobs)
				if rErr != nil || dirty || curRev != expectedRev {
					reason := "worktree modified out-of-turn after QA_PASS before integration merge"
					_, _ = m.Store.MarkStale(ctx, n.SessionID, curRev, reason)
					_, _ = m.Store.UpdateHarnessProductionDAGNodeState(ctx, store.UpdateHarnessProductionDAGNodeStateInput{
						NodeID: n.ID, Status: store.HarnessDAGNodeBlocked, BlockReason: &reason,
					})
					return errors.New(reason)
				}
			}
		}
		return m.MergeBranchesFn(ctx, projectID, readyWorktrees, req)
	}
}

func (m *UnifiedFullAutoCompat) findLatestQuickBatchID(ctx context.Context, projectID domain.ProjectID) string {
	if runs, err := m.Store.ListHarnessUnifiedRuns(ctx, projectID, 20); err == nil {
		for _, r := range runs {
			if r.Preset == store.HarnessUnifiedPresetQuick {
				return r.BatchID
			}
		}
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.activeByProject[projectID]
}

func (m *UnifiedFullAutoCompat) resolveRoleSummary(ctx context.Context, projectID domain.ProjectID) map[string]store.HarnessRoleConfig {
	out := make(map[string]store.HarnessRoleConfig)
	for _, role := range []string{"EXECUTOR", "TESTER", "CTO"} {
		if cfg, err := m.Store.ResolveRoleConfig(ctx, string(projectID), "", role); err == nil {
			out[role] = cfg
		}
	}
	return out
}

func (m *UnifiedFullAutoCompat) projectBatch(ctx context.Context, projectID domain.ProjectID, batchID string) (store.HarnessFullAutoSnapshot, error) {
	run, err := m.Store.GetHarnessUnifiedRun(ctx, batchID)
	if err != nil {
		return store.HarnessFullAutoSnapshot{}, err
	}
	dagSnap, _ := m.Store.GetHarnessProductionDAGSnapshot(ctx, projectID, batchID)
	m.mu.Lock()
	meta := m.metaByBatch[batchID]
	m.mu.Unlock()
	return ProjectUnifiedRunToFullAutoSnapshot(run, dagSnap.Nodes, meta.mode, meta.durationHours, meta.roleSummary), nil
}

// ProjectUnifiedRunToFullAutoSnapshot converts a Unified Quick run + Phase 3 DAG nodes
// into the legacy HarnessFullAutoSnapshot shape for 1-release-cycle API compatibility.
func ProjectUnifiedRunToFullAutoSnapshot(
	run store.HarnessUnifiedRun,
	nodes []store.HarnessProductionDAGNode,
	mode string,
	durationHours float64,
	roleSummary map[string]store.HarnessRoleConfig,
) store.HarnessFullAutoSnapshot {
	if mode == "" {
		if run.DeadlineAt != nil {
			mode = store.FullAutoModeTimed
		} else {
			mode = store.FullAutoModeUntilDone
		}
	}
	sortedNodes := append([]store.HarnessProductionDAGNode(nil), nodes...)
	sort.Slice(sortedNodes, func(i, j int) bool {
		if sortedNodes[i].SeqOrder != sortedNodes[j].SeqOrder {
			return sortedNodes[i].SeqOrder < sortedNodes[j].SeqOrder
		}
		return sortedNodes[i].ID < sortedNodes[j].ID
	})

	items := make([]store.HarnessFullAutoItem, 0, len(sortedNodes))
	doneCount, blockedCount := 0, 0
	terminalRun := run.Status != store.HarnessUnifiedStatusRunning &&
		run.Status != store.HarnessUnifiedStatusStopping &&
		run.Status != store.HarnessUnifiedStatusAwaitingStepApproval
	hasBlockedRegular := false
	for _, n := range sortedNodes {
		if isQuickIntegrationNode(n) {
			continue
		}
		switch strings.ToUpper(strings.TrimSpace(n.Status)) {
		case store.HarnessDAGNodeBlocked, studioDAGNodeStatusFailed, StudioDAGNodeStatusQuarantined, ReviewStatusBlockedWithEvidence:
			hasBlockedRegular = true
		}
	}
	for _, n := range sortedNodes {
		wt := ""
		if n.HandoffPayload != nil {
			if p, ok := n.HandoffPayload["worktreePath"].(string); ok {
				wt = p
			}
		}
		itemStatus := store.FullAutoItemPending
		blockReason := n.BlockReason
		switch strings.ToUpper(strings.TrimSpace(n.Status)) {
		case store.HarnessDAGNodeDone, store.HarnessDAGNodeSkipped:
			itemStatus = store.FullAutoItemDone
			doneCount++
		case store.HarnessDAGNodeRunning:
			itemStatus = store.FullAutoItemRunning
		case StudioDAGNodeStatusQuarantined:
			itemStatus = store.FullAutoItemBlocked
			blockedCount++
			if !strings.Contains(strings.ToLower(blockReason), "quarantined") {
				blockReason = strings.TrimSpace("quarantined: " + blockReason)
			}
		case store.HarnessDAGNodeBlocked, studioDAGNodeStatusFailed, ReviewStatusBlockedWithEvidence:
			itemStatus = store.FullAutoItemBlocked
			blockedCount++
		default:
			if terminalRun && hasBlockedRegular && isQuickIntegrationNode(n) {
				itemStatus = store.FullAutoItemBlocked
				blockedCount++
				if strings.TrimSpace(blockReason) == "" {
					blockReason = "prerequisite source tasks blocked before integration"
				}
			}
		}
		items = append(items, store.HarnessFullAutoItem{
			BatchID:         run.BatchID,
			SessionID:       n.SessionID,
			WorktreePath:    wt,
			SeqOrder:        n.SeqOrder,
			IsIntegration:   isQuickIntegrationNode(n),
			Status:          itemStatus,
			BlockReason:     blockReason,
			HandoffRevision: n.HandoffRevision,
			UpdatedAt:       n.UpdatedAt,
		})
	}

	faStatus := store.FullAutoStatusRunning
	switch run.Status {
	case store.HarnessUnifiedStatusRunning:
		faStatus = store.FullAutoStatusRunning
	case store.HarnessUnifiedStatusStopping:
		faStatus = store.FullAutoStatusStopping
	case store.HarnessUnifiedStatusStopped, store.HarnessUnifiedStatusBudgetExceeded:
		faStatus = store.FullAutoStatusStopped
	case store.HarnessUnifiedStatusTimedOut:
		faStatus = store.FullAutoStatusTimedOut
	case store.HarnessUnifiedStatusCompleted, store.HarnessUnifiedStatusCompletedWithQuarantine:
		faStatus = store.FullAutoStatusCompleted
	case store.HarnessUnifiedStatusFailed:
		if len(items) > 0 && (doneCount > 0 || blockedCount > 0) {
			faStatus = store.FullAutoStatusCompleted
		} else {
			faStatus = store.FullAutoStatusStopped
		}
	}

	return store.HarnessFullAutoSnapshot{
		Run: &store.HarnessFullAutoRun{
			ID:                   run.BatchID,
			ProjectID:            run.ProjectID,
			Mode:                 mode,
			DurationHours:        durationHours,
			Status:               faStatus,
			StartedAt:            run.StartedAt,
			DeadlineAt:           run.DeadlineAt,
			StoppedAt:            run.StoppedAt,
			TotalCount:           len(items),
			DoneCount:            doneCount,
			BlockedCount:         blockedCount,
			IntegrationSessionID: run.IntegrationSessionID,
			RoleSummary:          roleSummary,
			UpdatedAt:            run.UpdatedAt,
		},
		Items: items,
	}
}

package harnessloop

import (
	"context"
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
	quarantine bool,
) ([]store.UpsertHarnessProductionDAGNodeInput, error) {
	if sessionIDs != nil && len(sessionIDs) == 0 {
		return nil, fmt.Errorf("%w: select at least one source task", store.ErrFullAutoNoEligibleTasks)
	}
	selected := make(map[domain.SessionID]struct{}, len(sessionIDs))
	for _, raw := range sessionIDs {
		sid := domain.SessionID(strings.TrimSpace(string(raw)))
		if sid == "" {
			return nil, fmt.Errorf("%w: a chosen task has no id", store.ErrFullAutoNoEligibleTasks)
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

	type planned struct {
		grant store.HarnessGrant
		name  string
		wt    string
		wtKey string
	}
	var regular []planned
	queued := make(map[domain.SessionID]struct{}, len(selected))

	for _, g := range grants {
		if len(selected) > 0 {
			if _, ok := selected[g.SessionID]; !ok {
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
		if revSnap.State.ReviewStatus == store.HarnessReviewStatusQAPass {
			continue
		}
		regular = append(regular, planned{grant: g, name: taskName(sess), wt: wt, wtKey: worktreeQueueKey(wt)})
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

	sort.Slice(regular, func(i, j int) bool {
		if regular[i].wtKey != regular[j].wtKey {
			return regular[i].wtKey < regular[j].wtKey
		}
		return regular[i].grant.SessionID < regular[j].grant.SessionID
	})

	defaultGuild := defaultQuickModeGuildID(activePack)
	lastByWT := make(map[string]string)
	nodes := make([]store.UpsertHarnessProductionDAGNodeInput, 0, len(regular))
	for i, p := range regular {
		nodeID := fmt.Sprintf("%s-q3-%s", batchID, string(p.grant.SessionID))
		var deps []string
		// When quarantine is enabled, failed predecessors are rolled back cleanly so independent
		// siblings on the same worktree must NOT be cascade-blocked via DependsOnNodeIDs;
		// the engine still runs them one after the other, because they share a folder.
		if !quarantine {
			if prev, ok := lastByWT[p.wtKey]; ok {
				deps = []string{prev}
			}
		}
		lastByWT[p.wtKey] = nodeID
		gid := defaultGuild
		if resolved, _, ok := ResolveGuildIDForPack(activePack, p.grant.GuildID); ok {
			gid = resolved
		}
		nodes = append(nodes, store.UpsertHarnessProductionDAGNodeInput{
			ID: nodeID, BatchID: batchID, ProjectID: projectID, SessionID: p.grant.SessionID,
			PhaseNo: store.HarnessDAGPhaseNoSpecialistExec, PhaseKind: store.HarnessDAGPhaseSpecialistExec,
			GuildID: gid, Title: p.name,
			TaskPrompt:       "Execute approved session task within Grant AllowedFiles scope",
			DependsOnNodeIDs: deps, AllowedFilesScope: firstNonEmptyStr(p.grant.Scope, "src/**"),
			Status:         store.HarnessDAGNodePending,
			HandoffPayload: map[string]any{"worktreePath": p.wt, "worktreeKey": p.wtKey, "quickMode": true, "isIntegration": false},
			SeqOrder:       i + 1,
		})
	}
	return nodes, nil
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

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

// QuickModeSessionStore is the optional SQLite store subset satisfied by *store.Store
// used by Unified Quick Mode (preset="quick") to auto-synthesize Phase 3 nodes from Grant-approved sessions.
type QuickModeSessionStore interface {
	HandoffStore
	GetHarnessGrant(ctx context.Context, sessionID domain.SessionID) (store.HarnessGrant, error)
	GetProject(ctx context.Context, id string) (domain.ProjectRecord, bool, error)
	GetSession(ctx context.Context, id domain.SessionID) (domain.SessionRecord, bool, error)
	ListApprovedHarnessGrantsForProject(ctx context.Context, projectID domain.ProjectID) ([]store.HarnessGrant, error)
	AutoApproveProjectGrantsForFullAuto(ctx context.Context, projectID domain.ProjectID, selected map[domain.SessionID]struct{}) error
	UpdateHarnessGrantBaseRevision(ctx context.Context, sessionID domain.SessionID, baseRevision string) error
}

// PlanQuickModeNodes ensures Phase 3 DAG nodes exist for a Unified Quick Mode batch.
// When no nodes exist yet, it auto-synthesizes Phase 3 nodes from selected/eligible Grant-approved
// sessions, chaining DependsOnNodeIDs sequentially for sessions sharing the same worktree so distinct
// worktrees run in parallel while shared worktrees strictly serialize.
func PlanQuickModeNodes(
	ctx context.Context,
	st StudioDAGStore,
	pack *packs.DomainPack,
	req UnifiedRunRequest,
) (store.HarnessProductionDAGSnapshot, error) {
	existing, err := st.GetHarnessProductionDAGSnapshot(ctx, req.ProjectID, req.BatchID)
	if err != nil {
		return store.HarnessProductionDAGSnapshot{}, err
	}
	if len(existing.Nodes) > 0 {
		return existing, nil
	}
	if len(req.InitialNodes) > 0 {
		normalized := make([]store.UpsertHarnessProductionDAGNodeInput, 0, len(req.InitialNodes))
		for i, n := range req.InitialNodes {
			gid, _, ok := ResolveGuildIDForPack(pack, n.GuildID)
			if !ok {
				gid = defaultQuickModeGuildID(pack)
			}
			n.GuildID = gid
			n.PhaseNo = store.HarnessDAGPhaseNoSpecialistExec
			n.PhaseKind = store.HarnessDAGPhaseSpecialistExec
			if n.SeqOrder == 0 {
				n.SeqOrder = i + 1
			}
			normalized = append(normalized, n)
		}
		return st.UpsertHarnessProductionDAGNodes(ctx, req.ProjectID, req.BatchID, normalized)
	}

	qStore, ok := st.(QuickModeSessionStore)
	if !ok {
		return store.HarnessProductionDAGSnapshot{}, fmt.Errorf("%w: store does not support quick-mode session discovery", store.ErrFullAutoNoEligibleTasks)
	}

	integrationID := domain.SessionID(strings.TrimSpace(string(req.IntegrationSessionID)))
	if req.SessionIDs != nil && len(req.SessionIDs) == 0 {
		return store.HarnessProductionDAGSnapshot{}, fmt.Errorf("%w: select at least one source task", store.ErrFullAutoNoEligibleTasks)
	}
	selected := make(map[domain.SessionID]struct{}, len(req.SessionIDs))
	for _, raw := range req.SessionIDs {
		sid := domain.SessionID(strings.TrimSpace(string(raw)))
		if sid == "" || sid == integrationID {
			return store.HarnessProductionDAGSnapshot{}, fmt.Errorf("%w: select valid source tasks distinct from integration session", store.ErrFullAutoNoEligibleTasks)
		}
		selected[sid] = struct{}{}
	}
	if err := qStore.AutoApproveProjectGrantsForFullAuto(ctx, req.ProjectID, selected); err != nil {
		return store.HarnessProductionDAGSnapshot{}, err
	}
	grants, err := qStore.ListApprovedHarnessGrantsForProject(ctx, req.ProjectID)
	if err != nil {
		return store.HarnessProductionDAGSnapshot{}, err
	}

	type plannedSession struct {
		grant        store.HarnessGrant
		worktreePath string
		wtKey        string
	}
	var regular []plannedSession
	var integration *plannedSession
	queued := make(map[domain.SessionID]struct{}, len(selected))

	for _, g := range grants {
		if len(selected) > 0 {
			if _, inc := selected[g.SessionID]; !inc && g.SessionID != integrationID {
				continue
			}
		}
		if err := g.ValidateApprovedForRun(); err != nil {
			continue
		}
		sess, found, sErr := qStore.GetSession(ctx, g.SessionID)
		if sErr != nil || !found || sess.ProjectID != req.ProjectID || sess.IsTerminated {
			continue
		}
		wt := filepath.Clean(strings.TrimSpace(sess.Metadata.WorkspacePath))
		if wt == "" || wt == "." {
			continue
		}
		revSnap, rErr := qStore.GetHarnessReviewSnapshot(ctx, g.SessionID)
		if rErr != nil {
			return store.HarnessProductionDAGSnapshot{}, rErr
		}
		if revSnap.State.ReviewStatus == store.HarnessReviewStatusQAPass && g.SessionID != integrationID && integrationID == "" {
			continue
		}
		ps := plannedSession{grant: g, worktreePath: wt, wtKey: worktreeQueueKey(wt)}
		if g.SessionID == integrationID {
			integration = &ps
			continue
		}
		regular = append(regular, ps)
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
		return store.HarnessProductionDAGSnapshot{}, fmt.Errorf("%w: selected sessions unavailable or missing approved grant: %s", store.ErrFullAutoNoEligibleTasks, strings.Join(missing, ", "))
	}
	if len(regular) == 0 {
		return store.HarnessProductionDAGSnapshot{}, fmt.Errorf("%w: no eligible approved sessions found for quick mode", store.ErrFullAutoNoEligibleTasks)
	}
	if integrationID != "" && integration == nil {
		return store.HarnessProductionDAGSnapshot{}, fmt.Errorf("%w: integration session %s is not eligible", store.ErrFullAutoNoEligibleTasks, integrationID)
	}

	sort.Slice(regular, func(i, j int) bool {
		if regular[i].wtKey != regular[j].wtKey {
			return regular[i].wtKey < regular[j].wtKey
		}
		return regular[i].grant.SessionID < regular[j].grant.SessionID
	})

	defaultGuild := defaultQuickModeGuildID(pack)
	lastNodeByWT := make(map[string]string)
	var allRegularNodeIDs []string
	nodes := make([]store.UpsertHarnessProductionDAGNodeInput, 0, len(regular)+1)

	for i, ps := range regular {
		nodeID := fmt.Sprintf("%s-q3-%s", req.BatchID, string(ps.grant.SessionID))
		var deps []string
		if prevID, exists := lastNodeByWT[ps.wtKey]; exists {
			deps = []string{prevID}
		}
		lastNodeByWT[ps.wtKey] = nodeID
		allRegularNodeIDs = append(allRegularNodeIDs, nodeID)

		gid := strings.TrimSpace(ps.grant.GuildID)
		if resolved, _, ok := ResolveGuildIDForPack(pack, gid); ok {
			gid = resolved
		} else {
			gid = defaultGuild
		}
		scope := strings.TrimSpace(ps.grant.Scope)
		if scope == "" {
			scope = "src/**"
		}
		nodes = append(nodes, store.UpsertHarnessProductionDAGNodeInput{
			ID:                nodeID,
			BatchID:           req.BatchID,
			ProjectID:         req.ProjectID,
			SessionID:         ps.grant.SessionID,
			PhaseNo:           store.HarnessDAGPhaseNoSpecialistExec,
			PhaseKind:         store.HarnessDAGPhaseSpecialistExec,
			GuildID:           gid,
			Title:             fmt.Sprintf("Quick Task %s", ps.grant.SessionID),
			TaskPrompt:        firstNonEmptyStr(req.Brief, "Execute approved session task within Grant AllowedFiles scope"),
			DependsOnNodeIDs:  deps,
			AllowedFilesScope: scope,
			Status:            store.HarnessDAGNodePending,
			HandoffPayload: map[string]any{
				"worktreePath":  ps.worktreePath,
				"worktreeKey":   ps.wtKey,
				"quickMode":     true,
				"isIntegration": false,
			},
			SeqOrder: i + 1,
		})
	}

	if integration != nil {
		intNodeID := fmt.Sprintf("%s-q3-int-%s", req.BatchID, string(integration.grant.SessionID))
		gid := strings.TrimSpace(integration.grant.GuildID)
		if resolved, _, ok := ResolveGuildIDForPack(pack, gid); ok {
			gid = resolved
		} else {
			gid = defaultGuild
		}
		scope := strings.TrimSpace(integration.grant.Scope)
		if scope == "" {
			scope = "src/**"
		}
		nodes = append(nodes, store.UpsertHarnessProductionDAGNodeInput{
			ID:                intNodeID,
			BatchID:           req.BatchID,
			ProjectID:         req.ProjectID,
			SessionID:         integration.grant.SessionID,
			PhaseNo:           store.HarnessDAGPhaseNoSpecialistExec,
			PhaseKind:         store.HarnessDAGPhaseSpecialistExec,
			GuildID:           gid,
			Title:             fmt.Sprintf("Quick Integration %s", integration.grant.SessionID),
			TaskPrompt:        "Merge verified source worktrees and run integration QA",
			DependsOnNodeIDs:  allRegularNodeIDs,
			AllowedFilesScope: scope,
			Status:            store.HarnessDAGNodePending,
			HandoffPayload: map[string]any{
				"worktreePath":  integration.worktreePath,
				"worktreeKey":   integration.wtKey,
				"quickMode":     true,
				"isIntegration": true,
			},
			SeqOrder: len(nodes) + 1,
		})
	}

	return st.UpsertHarnessProductionDAGNodes(ctx, req.ProjectID, req.BatchID, nodes)
}

func defaultQuickModeGuildID(pack *packs.DomainPack) string {
	if pack != nil {
		for _, g := range pack.Guilds {
			if !strings.EqualFold(g.DefaultRoleTier, "QA_VERIFIER") {
				return g.ID
			}
		}
		if len(pack.Guilds) > 0 {
			return pack.Guilds[0].ID
		}
	}
	return store.HarnessGuildGameplayUI
}

func isQuickIntegrationNode(n store.HarnessProductionDAGNode) bool {
	if n.HandoffPayload == nil {
		return false
	}
	v, ok := n.HandoffPayload["isIntegration"].(bool)
	return ok && v
}

func quickNodeWorktreePath(ctx context.Context, st StudioDAGStore, n store.HarnessProductionDAGNode, fallbackRoot string) string {
	if n.HandoffPayload != nil {
		if p, ok := n.HandoffPayload["worktreePath"].(string); ok && strings.TrimSpace(p) != "" {
			return strings.TrimSpace(p)
		}
	}
	if n.SessionID != "" {
		if qStore, ok := st.(QuickModeSessionStore); ok {
			if sess, found, err := qStore.GetSession(ctx, n.SessionID); err == nil && found && strings.TrimSpace(sess.Metadata.WorkspacePath) != "" {
				return strings.TrimSpace(sess.Metadata.WorkspacePath)
			}
		}
	}
	return strings.TrimSpace(fallbackRoot)
}

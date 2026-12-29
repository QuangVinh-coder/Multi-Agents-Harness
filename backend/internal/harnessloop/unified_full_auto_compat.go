package harnessloop

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/packs"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// StartFullAutoInput configures a project-wide Quick (Full Auto compatibility) batch run.
type StartFullAutoInput struct {
	ProjectID            domain.ProjectID
	Mode                 string // "until_done" or "timed"
	DurationHours        float64
	SessionIDs           []domain.SessionID
	IntegrationSessionID domain.SessionID
	QuarantineOnStuck    bool
}

type quickCompatMeta struct {
	mode          string
	durationHours float64
	roleSummary   map[string]store.HarnessRoleConfig
}

// UnifiedFullAutoCompat is the thin compatibility adapter replacing legacy FullAutoManager.
// It forwards 100% of execution to StudioDAGBatchRunner.StartUnifiedRun(preset="quick", runMode="unattended")
// and projects UnifiedRunState + Phase 3 DAG nodes into the legacy HarnessFullAutoSnapshot shape.
type UnifiedFullAutoCompat struct {
	Store                 *store.Store
	Coordinator           *Coordinator
	Runner                *StudioDAGBatchRunner
	RollbackNodeChangesFn func(ctx context.Context, req NodeRollbackRequest) error
	QuarantineOnStuck     bool
	NowFn                 func() time.Time

	mu              sync.Mutex
	cachedRunner    *StudioDAGBatchRunner
	activeByProject map[domain.ProjectID]string
	metaByBatch     map[string]quickCompatMeta
}

func (m *UnifiedFullAutoCompat) now() time.Time {
	if m != nil && m.NowFn != nil {
		return m.NowFn().UTC()
	}
	return time.Now().UTC()
}

func (m *UnifiedFullAutoCompat) getRunner() (*StudioDAGBatchRunner, error) {
	if m == nil || m.Store == nil || m.Coordinator == nil {
		return nil, errors.New("unified full-auto compat requires Store and Coordinator")
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.Runner != nil {
		if m.NowFn != nil && m.Runner.NowFn == nil {
			m.Runner.NowFn = m.NowFn
		}
		return m.Runner, nil
	}
	if m.cachedRunner == nil {
		orch, err := m.Coordinator.NewStudioDAGOrchestrator()
		if err != nil {
			return nil, err
		}
		r := NewStudioDAGBatchRunner(orch)
		r.NowFn = m.NowFn
		orch.BatchRunner = r
		m.cachedRunner = r
	}
	return m.cachedRunner, nil
}

// Wait blocks until all in-flight Unified Quick batches launched through this adapter finish.
func (m *UnifiedFullAutoCompat) Wait() {
	r, err := m.getRunner()
	if err == nil && r != nil {
		r.WaitAllBatches()
	}
}

// Start launches a Unified Quick unattended run and returns its projected HarnessFullAutoSnapshot.
func (m *UnifiedFullAutoCompat) Start(ctx context.Context, in StartFullAutoInput) (store.HarnessFullAutoSnapshot, error) {
	runner, err := m.getRunner()
	if err != nil {
		return store.HarnessFullAutoSnapshot{}, err
	}
	pid := domain.ProjectID(strings.TrimSpace(string(in.ProjectID)))
	if pid == "" {
		return store.HarnessFullAutoSnapshot{}, errors.New("projectId is required")
	}
	mode := strings.TrimSpace(in.Mode)
	if mode == "" {
		mode = store.FullAutoModeUntilDone
	}
	durationHours := 0.0
	if mode == store.FullAutoModeTimed {
		durationHours = in.DurationHours
		if durationHours <= 0 {
			durationHours = 8
		}
	}

	if active, aErr := m.Store.ListActiveHarnessUnifiedRuns(ctx, pid); aErr == nil {
		for _, r := range active {
			if r.Preset == store.HarnessUnifiedPresetQuick &&
				(r.Status == store.HarnessUnifiedStatusRunning || r.Status == store.HarnessUnifiedStatusStopping) {
				return store.HarnessFullAutoSnapshot{}, store.ErrFullAutoBusy
			}
		}
	}

	if err := m.preflightReadOnlyQA(ctx, pid); err != nil {
		return store.HarnessFullAutoSnapshot{}, err
	}

	batchID := "quick-compat-" + uuid.NewString()[:8]
	workspaceRoot := ""
	if proj, found, pErr := m.Store.GetProject(ctx, string(pid)); pErr == nil && found {
		workspaceRoot = strings.TrimSpace(proj.Path)
	}
	pol, _ := m.Store.GetHarnessProjectPolicy(ctx, pid)
	var activePack *packs.DomainPack
	if p, ok := ResolveActiveDomainPack(workspaceRoot, pol, pol.PackID); ok {
		pCopy := p
		activePack = &pCopy
	}

	// WARNING: this has to come before the tasks are planned, because planning approves waiting Grants.
	refusal := runner.refuseUnsuitableRun(ctx, pid, UnifiedRunRequest{
		ProjectID: pid, BatchID: batchID, Preset: store.HarnessUnifiedPresetQuick, SessionIDs: in.SessionIDs, IntegrationSessionID: in.IntegrationSessionID,
	})
	if refusal != nil {
		return store.HarnessFullAutoSnapshot{}, refusal
	}

	quarantine := m.QuarantineOnStuck || in.QuarantineOnStuck || strings.EqualFold(pol.AutonomyMode, store.HarnessAutonomyZeroTouchDevLease)
	nodes, err := m.prepareQuickCompatNodes(ctx, pid, batchID, workspaceRoot, pol, activePack, in.SessionIDs, quarantine)
	if err != nil {
		return store.HarnessFullAutoSnapshot{}, err
	}
	if _, err := m.Store.UpsertHarnessProductionDAGNodes(ctx, pid, batchID, nodes); err != nil {
		return store.HarnessFullAutoSnapshot{}, err
	}

	roleSummary := m.resolveRoleSummary(ctx, pid)
	m.mu.Lock()
	if m.activeByProject == nil {
		m.activeByProject = make(map[domain.ProjectID]string)
	}
	if m.metaByBatch == nil {
		m.metaByBatch = make(map[string]quickCompatMeta)
	}
	m.activeByProject[pid] = batchID
	m.metaByBatch[batchID] = quickCompatMeta{mode: mode, durationHours: durationHours, roleSummary: roleSummary}
	m.mu.Unlock()

	req := UnifiedRunRequest{
		ProjectID:             pid,
		BatchID:               batchID,
		PackID:                pol.PackID,
		Preset:                store.HarnessUnifiedPresetQuick,
		RunMode:               store.HarnessUnifiedRunModeUnattended,
		WorkspaceRoot:         workspaceRoot,
		SessionIDs:            in.SessionIDs,
		IntegrationSessionID:  in.IntegrationSessionID,
		DurationHours:         durationHours,
		QuarantineOnStuck:     quarantine,
		DisableQuarantine:     !quarantine,
		RollbackNodeChangesFn: m.RollbackNodeChangesFn,
	}
	if _, err := runner.StartUnifiedRun(ctx, req); err != nil {
		if errors.Is(err, ErrStudioDAGBatchBusy) {
			return store.HarnessFullAutoSnapshot{}, store.ErrFullAutoBusy
		}
		return store.HarnessFullAutoSnapshot{}, err
	}
	return m.projectBatch(ctx, pid, batchID)
}

// Stop requests a clean turn-boundary stop on the project's active Unified Quick run.
func (m *UnifiedFullAutoCompat) Stop(ctx context.Context, projectID domain.ProjectID) (store.HarnessFullAutoSnapshot, error) {
	runner, err := m.getRunner()
	if err != nil {
		return store.HarnessFullAutoSnapshot{}, err
	}
	pid := domain.ProjectID(strings.TrimSpace(string(projectID)))
	batchID := m.findLatestQuickBatchID(ctx, pid)
	if batchID == "" {
		return store.HarnessFullAutoSnapshot{}, store.ErrFullAutoNotFound
	}
	if _, err := runner.StopBatchRun(ctx, pid, batchID); err != nil {
		if errors.Is(err, store.ErrHarnessUnifiedRunNotFound) {
			return store.HarnessFullAutoSnapshot{}, store.ErrFullAutoNotFound
		}
		return store.HarnessFullAutoSnapshot{}, err
	}
	return m.projectBatch(ctx, pid, batchID)
}

// GetLatest projects the latest Unified Quick run (or legacy Full Auto run if newer) into HarnessFullAutoSnapshot.
func (m *UnifiedFullAutoCompat) GetLatest(ctx context.Context, projectID domain.ProjectID) (store.HarnessFullAutoSnapshot, error) {
	if m == nil || m.Store == nil {
		return store.HarnessFullAutoSnapshot{}, errors.New("store is required")
	}
	pid := domain.ProjectID(strings.TrimSpace(string(projectID)))
	batchID := m.findLatestQuickBatchID(ctx, pid)
	legacySnap, legacyErr := m.Store.GetLatestHarnessFullAutoSnapshot(ctx, pid)
	if batchID == "" {
		if legacyErr != nil {
			return store.HarnessFullAutoSnapshot{}, legacyErr
		}
		return legacySnap, nil
	}
	projSnap, err := m.projectBatch(ctx, pid, batchID)
	if err != nil {
		if legacyErr == nil {
			return legacySnap, nil
		}
		return store.HarnessFullAutoSnapshot{}, err
	}
	if legacyErr == nil && legacySnap.Run != nil && projSnap.Run != nil && legacySnap.Run.StartedAt.After(projSnap.Run.StartedAt) {
		return legacySnap, nil
	}
	return projSnap, nil
}

// RecoverOnStartup reconciles interrupted Unified Quick runs and migrates active legacy full-auto runs.
func (m *UnifiedFullAutoCompat) RecoverOnStartup(ctx context.Context) error {
	runner, err := m.getRunner()
	if err != nil {
		return err
	}
	_, _ = runner.RecoverOnStartup(ctx)

	legacyRuns, err := m.Store.ListActiveHarnessFullAutoSnapshots(ctx)
	if err != nil {
		return err
	}
	for _, snap := range legacyRuns {
		if snap.Run == nil {
			continue
		}
		if err := m.recoverLegacyFullAutoSnapshot(ctx, runner, snap); err != nil {
			return err
		}
	}
	return nil
}

// recoverLegacyFullAutoSnapshot migrates one interrupted legacy Full Auto run snapshot into V2 Unified Quick DAG nodes
// on daemon startup, marks the legacy row STOPPED so it is not re-migrated, verifies completed items against live
// worktree revisions (marking drifted items STALE and blocking dependent worktree tasks), and resumes the batch through
// StartUnifiedRun. Runs that violate current folder or branch rules are stopped and recorded without running tasks.
//
// WARNING: Recovery must compute and compare accepted revisions with the exact same workspace mode and ignore globs
// used by active tasks; otherwise healthy completed items look modified and get falsely marked STALE on restart.
func (m *UnifiedFullAutoCompat) recoverLegacyFullAutoSnapshot(
	ctx context.Context,
	runner *StudioDAGBatchRunner,
	snap store.HarnessFullAutoSnapshot,
) error {
	pid := snap.Run.ProjectID
	batchID := snap.Run.ID
	if refusal := m.refuseLegacyRun(ctx, runner, snap); refusal != nil {
		return m.showRefusedLegacyRun(ctx, snap, refusal)
	}
	pol, _ := m.Store.GetHarnessProjectPolicy(ctx, pid)
	diffOpts := DiffScopeOptions{
		AutoPairSidecarExts: pol.AutoPairSidecarExts,
	}
	workspaceRoot := ""
	if proj, found, pErr := m.Store.GetProject(ctx, string(pid)); pErr == nil && found {
		workspaceRoot = strings.TrimSpace(proj.Path)
	}
	var activePack *packs.DomainPack
	if p, ok := ResolveActiveDomainPack(workspaceRoot, pol, pol.PackID); ok {
		pCopy := p
		activePack = &pCopy
	}
	pol.WorkspaceMode = runner.Orchestrator.leaseModeInRun(ctx, pid, workspaceRoot, pol)
	diffOpts.IgnoreGlobs = effectivePackIgnoreGlobs(pol, activePack)
	defaultGuild := defaultQuickModeGuildID(activePack)

	// Mark legacy table row superseded so it will not be recovered twice.
	_, _ = m.Store.FinalizeHarnessFullAutoRun(ctx, snap.Run.ID, store.FullAutoStatusStopped)

	nodes := make([]store.UpsertHarnessProductionDAGNodeInput, 0, len(snap.Items))
	lastByWT := make(map[string]string)
	var regularIDs []string
	hasBlockedRegular := false
	blockedWT := make(map[string]bool)

	for i, it := range snap.Items {
		wt := filepath.Clean(strings.TrimSpace(it.WorktreePath))
		wtKey := worktreeQueueKey(wt)
		nodeID := fmt.Sprintf("%s-rec-%d-%s", batchID, i+1, string(it.SessionID))
		status := store.HarnessDAGNodePending
		handoffRev := strings.TrimSpace(it.HandoffRevision)
		blockReason := strings.TrimSpace(it.BlockReason)

		if it.IsIntegration {
			if len(regularIDs) == 0 || hasBlockedRegular {
				status = store.HarnessDAGNodeBlocked
				if blockReason == "" {
					blockReason = "prerequisite tasks missing or blocked before integration"
				}
				_, _ = m.Store.MarkNeedsYou(ctx, it.SessionID, blockReason, nil)
			}
		} else {
			switch it.Status {
			case store.FullAutoItemDone:
				status = store.HarnessDAGNodeDone
				if handoffRev != "" && wt != "" {
					if curRev, _, rErr := ComputeWorktreeRevisionWithOptions(ctx, wt, diffOpts.IgnoreGlobs); rErr != nil || curRev != handoffRev {
						reason := "worktree modified after QA_PASS before recovery"
						_, _ = m.Store.MarkStale(ctx, it.SessionID, curRev, reason)
						status = store.HarnessDAGNodeBlocked
						blockReason = reason
						handoffRev = ""
						hasBlockedRegular = true
						blockedWT[wtKey] = true
					}
				}
			case store.FullAutoItemBlocked:
				status = store.HarnessDAGNodeBlocked
				hasBlockedRegular = true
				blockedWT[wtKey] = true
			case store.FullAutoItemRunning:
				if revSnap, rErr := m.Store.GetHarnessReviewSnapshot(ctx, it.SessionID); rErr == nil &&
					revSnap.State.ReviewStatus == store.HarnessReviewStatusQAPass &&
					strings.HasPrefix(revSnap.State.CurrentRevision, "snap:") {
					if cpRev, cpErr := VerifyWorktreeHandoff(ctx, m.Store, wt, it.SessionID, diffOpts.IgnoreGlobs); cpErr == nil {
						status = store.HarnessDAGNodeDone
						handoffRev = cpRev
					} else {
						status = store.HarnessDAGNodeBlocked
						blockReason = cpErr.Error()
						hasBlockedRegular = true
						blockedWT[wtKey] = true
					}
				}
			}
			if blockedWT[wtKey] && status == store.HarnessDAGNodePending {
				status = store.HarnessDAGNodeBlocked
				blockReason = "predecessor on shared worktree blocked or stale"
			}
		}

		var deps []string
		if it.IsIntegration {
			deps = append([]string(nil), regularIDs...)
		} else {
			if prev, ok := lastByWT[wtKey]; ok {
				deps = []string{prev}
			}
			lastByWT[wtKey] = nodeID
			regularIDs = append(regularIDs, nodeID)
		}

		scope := "src/**"
		gid := defaultGuild
		if g, gErr := m.Store.GetHarnessGrant(ctx, it.SessionID); gErr == nil {
			if strings.TrimSpace(g.Scope) != "" {
				scope = strings.TrimSpace(g.Scope)
			}
			if resolved, _, ok := ResolveGuildIDForPack(activePack, g.GuildID); ok {
				gid = resolved
			}
		}
		nodes = append(nodes, store.UpsertHarnessProductionDAGNodeInput{
			ID: nodeID, BatchID: batchID, ProjectID: pid, SessionID: it.SessionID,
			PhaseNo: store.HarnessDAGPhaseNoSpecialistExec, PhaseKind: store.HarnessDAGPhaseSpecialistExec,
			GuildID: gid, Title: fmt.Sprintf("Recovered Quick Task %s", it.SessionID),
			TaskPrompt: "Resume approved session task", DependsOnNodeIDs: deps,
			AllowedFilesScope: scope, Status: status, HandoffRevision: handoffRev, BlockReason: blockReason,
			HandoffPayload: map[string]any{"worktreePath": wt, "worktreeKey": wtKey, "quickMode": true, "isIntegration": it.IsIntegration},
			SeqOrder:       i + 1,
		})
	}

	if _, err := m.Store.UpsertHarnessProductionDAGNodes(ctx, pid, batchID, nodes); err != nil {
		return err
	}
	m.mu.Lock()
	if m.activeByProject == nil {
		m.activeByProject = make(map[domain.ProjectID]string)
	}
	if m.metaByBatch == nil {
		m.metaByBatch = make(map[string]quickCompatMeta)
	}
	m.activeByProject[pid] = batchID
	m.metaByBatch[batchID] = quickCompatMeta{mode: snap.Run.Mode, durationHours: snap.Run.DurationHours, roleSummary: snap.Run.RoleSummary}
	m.mu.Unlock()

	quarantine := m.QuarantineOnStuck || strings.EqualFold(pol.AutonomyMode, store.HarnessAutonomyZeroTouchDevLease)
	_, err := runner.StartUnifiedRun(ctx, UnifiedRunRequest{
		ProjectID:             pid,
		BatchID:               batchID,
		PackID:                pol.PackID,
		Preset:                store.HarnessUnifiedPresetQuick,
		RunMode:               store.HarnessUnifiedRunModeUnattended,
		WorkspaceRoot:         workspaceRoot,
		IntegrationSessionID:  snap.Run.IntegrationSessionID,
		DurationHours:         snap.Run.DurationHours,
		QuarantineOnStuck:     quarantine,
		DisableQuarantine:     !quarantine,
		RollbackNodeChangesFn: m.RollbackNodeChangesFn,
	})
	return err
}

// refuseLegacyRun returns why an interrupted run of an older version cannot go on: it wanted to merge copies, one of its
// tasks lives in a copy, or the project folder is not on a work branch.
func (manager *UnifiedFullAutoCompat) refuseLegacyRun(requestContext context.Context, runner *StudioDAGBatchRunner, snapshot store.HarnessFullAutoSnapshot) error {
	request := UnifiedRunRequest{ProjectID: snapshot.Run.ProjectID, BatchID: snapshot.Run.ID, IntegrationSessionID: snapshot.Run.IntegrationSessionID}
	for _, item := range snapshot.Items {
		request.SessionIDs = append(request.SessionIDs, item.SessionID)
	}
	return runner.refuseUnsuitableRun(requestContext, snapshot.Run.ProjectID, request)
}

// showRefusedLegacyRun ends the run and leaves the reason where the Owner looks for runs. Its tasks and their copies stay as
// they are. The other interrupted runs go on.
func (manager *UnifiedFullAutoCompat) showRefusedLegacyRun(requestContext context.Context, snapshot store.HarnessFullAutoSnapshot, refusal error) error {
	_, finalizeError := manager.Store.FinalizeHarnessFullAutoRun(requestContext, snapshot.Run.ID, store.FullAutoStatusStopped)
	if finalizeError != nil {
		return finalizeError
	}
	_, saveError := manager.Store.UpsertHarnessUnifiedRun(requestContext, store.UpsertHarnessUnifiedRunInput{
		BatchID: snapshot.Run.ID, ProjectID: snapshot.Run.ProjectID,
		Preset: store.HarnessUnifiedPresetQuick, RunMode: store.HarnessUnifiedRunModeUnattended,
		Status: store.HarnessUnifiedStatusStopped, ErrorMessage: refusal.Error(),
	})
	return saveError
}

func (m *UnifiedFullAutoCompat) preflightReadOnlyQA(ctx context.Context, projectID domain.ProjectID) error {
	if m.Coordinator == nil || m.Coordinator.ReadOnlyChecker == nil {
		return nil
	}
	if cfg, err := m.Store.ResolveRoleConfig(ctx, string(projectID), "", "TESTER"); err == nil && strings.TrimSpace(cfg.Provider) != "" {
		if roErr := m.Coordinator.ReadOnlyChecker.CheckReadOnly(domain.ReviewerHarness(strings.TrimSpace(cfg.Provider))); roErr != nil {
			return fmt.Errorf("QA reviewer provider %q must support read-only mode: %w", cfg.Provider, roErr)
		}
	}
	return nil
}

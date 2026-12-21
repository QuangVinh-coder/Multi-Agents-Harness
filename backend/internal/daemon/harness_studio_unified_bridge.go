package daemon

import (
	"cmp"
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/google/uuid"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/controllers"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// Compile-time assertions confirming *harnessStudioDAGService satisfies both legacy DAG and V2 Unified services.
var (
	_ controllers.HarnessStudioDAGRunner   = (*harnessStudioDAGService)(nil)
	_ controllers.HarnessUnifiedRunService = (*harnessStudioDAGService)(nil)
)

// StartUnifiedRun validates, wires daemon callbacks, and launches a V2 Unified DAG Engine run.
func (s *harnessStudioDAGService) StartUnifiedRun(ctx context.Context, in controllers.StartUnifiedRunInput) (harnessloop.UnifiedRunState, error) {
	if s == nil || s.store == nil || s.defaults.batchRunner == nil {
		return harnessloop.UnifiedRunState{}, errors.New("unified runner is unavailable")
	}
	req, err := s.buildUnifiedRunRequest(ctx, in)
	if err != nil {
		return harnessloop.UnifiedRunState{}, err
	}
	return s.defaults.batchRunner.StartUnifiedRun(s.daemonCtx, req)
}

// ListUnifiedRuns returns durable V2 Unified Runs enriched with live node counts for projectID.
func (s *harnessStudioDAGService) ListUnifiedRuns(ctx context.Context, projectID domain.ProjectID, limit int) ([]harnessloop.UnifiedRunState, error) {
	if s == nil || s.store == nil {
		return nil, errors.New("unified runner store is unavailable")
	}
	runs, err := s.store.ListHarnessUnifiedRuns(ctx, projectID, limit)
	if err != nil {
		return nil, err
	}
	out := make([]harnessloop.UnifiedRunState, 0, len(runs))
	for _, r := range runs {
		if st, ok, gErr := s.GetUnifiedRun(ctx, projectID, r.BatchID); gErr == nil && ok {
			out = append(out, st)
			continue
		}
		out = append(out, harnessloop.UnifiedRunState{HarnessUnifiedRun: r})
	}
	return out, nil
}

// GetUnifiedRun returns the combined SQLite + in-memory state of one V2 Unified Run.
func (s *harnessStudioDAGService) GetUnifiedRun(ctx context.Context, projectID domain.ProjectID, batchID string) (harnessloop.UnifiedRunState, bool, error) {
	if s == nil || s.defaults.batchRunner == nil {
		return harnessloop.UnifiedRunState{}, false, nil
	}
	bid := strings.TrimSpace(batchID)
	if bid == "" || strings.EqualFold(bid, "latest") {
		if s.store != nil {
			if runs, err := s.store.ListHarnessUnifiedRuns(ctx, projectID, 1); err == nil && len(runs) > 0 {
				bid = runs[0].BatchID
			}
		}
	}
	if bid == "" || strings.EqualFold(bid, "latest") {
		return harnessloop.UnifiedRunState{}, false, nil
	}
	st, ok, err := s.defaults.batchRunner.GetUnifiedRunState(ctx, projectID, bid)
	if err != nil || !ok {
		return harnessloop.UnifiedRunState{}, ok, err
	}
	if projectID != "" && st.ProjectID != "" && st.ProjectID != projectID {
		return harnessloop.UnifiedRunState{}, false, nil
	}
	return st, true, nil
}

// WaitUnifiedRun blocks until batchID finishes or pauses in AWAITING_STEP_APPROVAL.
func (s *harnessStudioDAGService) WaitUnifiedRun(ctx context.Context, batchID string) (harnessloop.UnifiedRunState, error) {
	if s == nil || s.defaults.batchRunner == nil {
		return harnessloop.UnifiedRunState{}, sqlitestore.ErrHarnessUnifiedRunNotFound
	}
	return s.defaults.batchRunner.WaitUnifiedRun(ctx, batchID)
}

// ContinueUnifiedRun resumes a step-mode Unified Run paused in AWAITING_STEP_APPROVAL with refreshed daemon hooks.
func (s *harnessStudioDAGService) ContinueUnifiedRun(ctx context.Context, projectID domain.ProjectID, batchID string) (harnessloop.UnifiedRunState, error) {
	if s == nil || s.defaults.batchRunner == nil {
		return harnessloop.UnifiedRunState{}, errors.New("unified runner is unavailable")
	}
	cur, ok, err := s.GetUnifiedRun(ctx, projectID, batchID)
	if err != nil {
		return harnessloop.UnifiedRunState{}, err
	}
	if !ok {
		return harnessloop.UnifiedRunState{}, sqlitestore.ErrHarnessUnifiedRunNotFound
	}
	var override *harnessloop.UnifiedRunRequest
	if built, bErr := s.buildUnifiedRunRequest(ctx, controllers.StartUnifiedRunInput{
		ProjectID:            cur.ProjectID,
		BatchID:              cur.BatchID,
		PackID:               cur.PackID,
		Preset:               cur.Preset,
		RunMode:              cur.RunMode,
		SessionIDs:           cur.SelectedSessionIDs,
		IntegrationSessionID: cur.IntegrationSessionID,
		MaxRepairIterations:  cur.MaxRepairIterations,
		MaxTokenBudget:       cur.MaxTokenBudget,
	}); bErr == nil {
		override = &built
	}
	return s.defaults.batchRunner.ContinueBatchRunWithRequest(s.daemonCtx, cur.ProjectID, cur.BatchID, override)
}

// StopUnifiedRun requests a clean turn-boundary stop (STOPPING -> STOPPED).
func (s *harnessStudioDAGService) StopUnifiedRun(ctx context.Context, projectID domain.ProjectID, batchID string) (harnessloop.UnifiedRunState, error) {
	if s == nil || s.defaults.batchRunner == nil {
		return harnessloop.UnifiedRunState{}, errors.New("unified runner is unavailable")
	}
	return s.defaults.batchRunner.StopBatchRun(ctx, projectID, batchID)
}

// ReplayUnifiedRun resets fromNodeId or fromPhase (+ optional downstream) and re-launches with refreshed daemon hooks.
func (s *harnessStudioDAGService) ReplayUnifiedRun(ctx context.Context, in controllers.ReplayUnifiedRunInput) (harnessloop.UnifiedRunState, error) {
	if s == nil || s.defaults.batchRunner == nil {
		return harnessloop.UnifiedRunState{}, errors.New("unified runner is unavailable")
	}
	cur, ok, err := s.GetUnifiedRun(ctx, in.ProjectID, in.BatchID)
	if err != nil {
		return harnessloop.UnifiedRunState{}, err
	}
	if !ok {
		return harnessloop.UnifiedRunState{}, sqlitestore.ErrHarnessUnifiedRunNotFound
	}
	var baseReq *harnessloop.UnifiedRunRequest
	if built, bErr := s.buildUnifiedRunRequest(ctx, controllers.StartUnifiedRunInput{
		ProjectID:            cur.ProjectID,
		BatchID:              cur.BatchID,
		PackID:               cur.PackID,
		Preset:               cur.Preset,
		RunMode:              cmp.Or(in.RunMode, cur.RunMode),
		SessionIDs:           cur.SelectedSessionIDs,
		IntegrationSessionID: cur.IntegrationSessionID,
		MaxRepairIterations:  cur.MaxRepairIterations,
		MaxTokenBudget:       cur.MaxTokenBudget,
	}); bErr == nil {
		baseReq = &built
	}
	return s.defaults.batchRunner.ReplayBatchRun(s.daemonCtx, harnessloop.ReplayUnifiedRunRequest{
		ProjectID:       cur.ProjectID,
		BatchID:         cur.BatchID,
		FromNodeID:      in.FromNodeID,
		FromPhase:       in.FromPhase,
		ResetDownstream: in.ResetDownstream,
		RunMode:         in.RunMode,
		Note:            in.Note,
		BaseRequest:     baseReq,
	})
}

// ListBatchTraces returns filtered append-only trace rows for a batch.
func (s *harnessStudioDAGService) ListBatchTraces(ctx context.Context, filter sqlitestore.ListHarnessBatchTracesFilter) ([]sqlitestore.HarnessBatchTrace, error) {
	if s == nil || s.store == nil {
		return nil, errors.New("trace store is unavailable")
	}
	return s.store.ListHarnessBatchTraces(ctx, filter)
}

func (s *harnessStudioDAGService) startBatchViaUnifiedRun(ctx context.Context, in controllers.RunHarnessStudioDAGInput) (harnessloop.StudioDAGBatchRunState, error) {
	preset := strings.ToLower(strings.TrimSpace(in.Preset))
	if preset == "" {
		preset = sqlitestore.HarnessUnifiedPresetFullStudio
	}
	runMode := strings.ToLower(strings.TrimSpace(in.RunMode))
	if runMode == "" {
		runMode = sqlitestore.HarnessUnifiedRunModeUnattended
	}
	st, err := s.StartUnifiedRun(ctx, controllers.StartUnifiedRunInput{
		ProjectID:         in.ProjectID,
		BatchID:           in.BatchID,
		PackID:            in.PackID,
		Preset:            preset,
		RunMode:           runMode,
		Brief:             in.Brief,
		RootSessionID:     in.RootSessionID,
		QuarantineOnStuck: in.QuarantineOnStuck,
		MaxParallel:       in.MaxParallel,
		LintCmd:           in.LintCmd,
		TestCmd:           in.TestCmd,
	})
	if err != nil {
		return unifiedToLegacyBatchRunState(st), err
	}
	return unifiedToLegacyBatchRunState(st), nil
}

func (s *harnessStudioDAGService) buildUnifiedRunRequest(ctx context.Context, in controllers.StartUnifiedRunInput) (harnessloop.UnifiedRunRequest, error) {
	pid := domain.ProjectID(strings.TrimSpace(string(in.ProjectID)))
	if pid == "" {
		return harnessloop.UnifiedRunRequest{}, errors.New("projectId is required")
	}
	proj, found, err := s.store.GetProject(ctx, string(pid))
	if err != nil {
		return harnessloop.UnifiedRunRequest{}, err
	}
	if !found {
		return harnessloop.UnifiedRunRequest{}, sqlitestore.ErrFullAutoNotFound
	}
	workspaceRoot := strings.TrimSpace(proj.Path)
	policy := resolveProjectStudioPolicy(ctx, s.store, pid)
	policy.IgnoreGlobs = effectiveStudioIgnoreGlobs(policy)

	preset := strings.ToLower(strings.TrimSpace(in.Preset))
	if preset == "" {
		preset = sqlitestore.HarnessUnifiedPresetFullStudio
	}
	runMode := strings.ToLower(strings.TrimSpace(in.RunMode))
	if runMode == "" {
		runMode = sqlitestore.HarnessUnifiedRunModeStep
	}

	batchID := strings.TrimSpace(in.BatchID)
	if batchID == "" || strings.EqualFold(batchID, "latest") {
		if preset == sqlitestore.HarnessUnifiedPresetQuick {
			batchID = "unified-quick-" + uuid.NewString()[:8]
		} else if latestSnap, sErr := s.store.GetHarnessProductionDAGSnapshot(ctx, pid, ""); sErr == nil && strings.TrimSpace(latestSnap.BatchID) != "" {
			batchID = latestSnap.BatchID
		} else if strings.TrimSpace(in.Brief) != "" {
			batchID = "studio-batch-" + uuid.NewString()[:8]
		} else {
			return harnessloop.UnifiedRunRequest{}, harnessloop.ErrStudioDAGBatchNotFound
		}
	}

	existingSnap, snapErr := s.store.GetHarnessProductionDAGSnapshot(ctx, pid, batchID)
	if snapErr != nil {
		return harnessloop.UnifiedRunRequest{}, snapErr
	}
	if preset != sqlitestore.HarnessUnifiedPresetQuick && len(existingSnap.Nodes) == 0 && strings.TrimSpace(in.Brief) == "" {
		return harnessloop.UnifiedRunRequest{}, harnessloop.ErrStudioDAGBatchNotFound
	}

	if activeSt, ok, _ := s.defaults.batchRunner.GetUnifiedRunState(ctx, pid, batchID); ok &&
		(activeSt.Status == sqlitestore.HarnessUnifiedStatusRunning || activeSt.Status == sqlitestore.HarnessUnifiedStatusStopping) {
		return harnessloop.UnifiedRunRequest{}, harnessloop.ErrStudioDAGBatchBusy
	}

	rootSID := in.RootSessionID
	if rootSID == "" {
		if sessions, lErr := s.store.ListSessions(ctx, pid); lErr == nil {
			for _, sess := range sessions {
				if !sess.IsTerminated && sess.Kind == domain.KindOrchestrator {
					rootSID = sess.ID
					break
				}
			}
		}
		if rootSID == "" {
			for _, n := range existingSnap.Nodes {
				if n.SessionID != "" {
					rootSID = n.SessionID
					break
				}
			}
		}
	}

	if preset != sqlitestore.HarnessUnifiedPresetQuick || strings.EqualFold(policy.WorkspaceMode, sqlitestore.HarnessWorkspaceModeInPlaceBranchLease) {
		if err := verifyStudioDAGProtectedBranches(ctx, s.store, policy, workspaceRoot, rootSID, existingSnap.Nodes); err != nil {
			return harnessloop.UnifiedRunRequest{}, err
		}
	}

	var rolesPtr *sqlitestore.HarnessFourPolarRoles
	if preset != sqlitestore.HarnessUnifiedPresetQuick {
		roles, rErr := resolveStudioFourPolarRoles(ctx, s.store, s.coord.ReadOnlyChecker, s.agentCatalog, pid, rootSID)
		if rErr != nil {
			return harnessloop.UnifiedRunRequest{}, rErr
		}
		rolesPtr = &roles
	}

	var lockedContractPtr *sqlitestore.HarnessQualityContract
	if qc, qcErr := s.store.GetLatestHarnessQualityContractForBatch(ctx, pid, batchID); qcErr == nil && qc.ID != "" && !qc.LockedAt.IsZero() {
		qcCopy := qc
		lockedContractPtr = &qcCopy
	}

	brief := strings.TrimSpace(in.Brief)
	if brief == "" && lockedContractPtr != nil {
		brief = strings.TrimSpace(lockedContractPtr.NormalizedBrief)
	}
	if brief == "" && rootSID != "" {
		if rootSess, ok, _ := s.store.GetSession(ctx, rootSID); ok {
			brief = strings.TrimSpace(rootSess.Metadata.Prompt)
		}
	}
	if brief == "" {
		titles := make([]string, 0, len(existingSnap.Nodes))
		for _, n := range existingSnap.Nodes {
			if t := strings.TrimSpace(n.Title); t != "" {
				titles = append(titles, fmt.Sprintf("[%s] %s", n.GuildID, t))
			}
		}
		brief = cmp.Or(strings.Join(titles, "; "), "Unified Harness Batch "+batchID)
	}

	lintCmd, testCmd := strings.TrimSpace(in.LintCmd), strings.TrimSpace(in.TestCmd)
	if lintCmd == "" && testCmd == "" {
		resolvedCmds := resolveEffectiveProjectHarnessCommands(ctx, s.store, pid, workspaceRoot)
		lintCmd, testCmd = strings.TrimSpace(resolvedCmds.LintCmd), strings.TrimSpace(resolvedCmds.TestCmd)
	}

	var trustedKinds map[string]bool
	enforceLayer2 := false
	packID := strings.ToLower(strings.TrimSpace(in.PackID))
	if activePack, ok := harnessloop.ResolveActiveDomainPack(workspaceRoot, policy, packID); ok {
		packID = activePack.ID
		for _, ev := range activePack.Verification.EvidenceKinds {
			if ev.RequireTrustedProducerLayer2 {
				if trustedKinds == nil {
					trustedKinds = make(map[string]bool)
				}
				trustedKinds[strings.ToLower(strings.TrimSpace(ev.ID))] = true
				enforceLayer2 = true
			}
		}
	}

	persistPoCBase := filepath.Join(os.TempDir(), "ao-studio-redteam-pocs")
	if strings.TrimSpace(s.dataDir) != "" {
		persistPoCBase = filepath.Join(strings.TrimSpace(s.dataDir), "studio-redteam-pocs")
	}
	persistPoCDir := filepath.Join(persistPoCBase, sanitizeStudioPathSegment(string(pid)), sanitizeStudioPathSegment(batchID))

	quarantineOnStuck := strings.EqualFold(strings.TrimSpace(policy.AutonomyMode), sqlitestore.HarnessAutonomyZeroTouchDevLease)
	disableQuarantine := false
	if in.QuarantineOnStuck != nil {
		quarantineOnStuck = *in.QuarantineOnStuck
		disableQuarantine = !*in.QuarantineOnStuck
	}

	hasPhase5Node := false
	for _, n := range existingSnap.Nodes {
		if n.PhaseNo == sqlitestore.HarnessDAGPhaseNoBlackboxRedTeam {
			hasPhase5Node = true
			break
		}
	}
	var redTeamHackerFn func(ctx context.Context, inv harnessloop.RedTeamTurnInvocation) (harnessloop.RedTeamTurnOutput, error)
	if s.defaults.redTeamFn != nil && rolesPtr != nil && (strings.TrimSpace(rolesPtr.BlackBoxHacker.Provider) != "" || hasPhase5Node) {
		redTeamHackerFn = s.defaults.redTeamFn
	}

	var checkInteractive func(ctx context.Context) (bool, string)
	if rootSID != "" && s.coord.CheckInteractiveFn != nil {
		checkInteractive = func(cCtx context.Context) (bool, string) {
			return s.coord.CheckInteractiveFn(cCtx, rootSID)
		}
	}
	inPlaceMode := strings.EqualFold(strings.TrimSpace(policy.WorkspaceMode), sqlitestore.HarnessWorkspaceModeInPlaceBranchLease)

	return harnessloop.UnifiedRunRequest{
		ProjectID:                    pid,
		BatchID:                      batchID,
		PackID:                       packID,
		Preset:                       preset,
		RunMode:                      runMode,
		Brief:                        brief,
		RootSessionID:                rootSID,
		WorkspaceRoot:                workspaceRoot,
		SessionIDs:                   in.SessionIDs,
		IntegrationSessionID:         in.IntegrationSessionID,
		DurationHours:                in.DurationHours,
		MaxParallel:                  in.MaxParallel,
		MaxRepairIterations:          in.MaxRepairIterations,
		MaxTokenBudget:               in.MaxTokenBudget,
		QuarantineOnStuck:            quarantineOnStuck,
		DisableQuarantine:            disableQuarantine,
		LintCmd:                      lintCmd,
		TestCmd:                      testCmd,
		EnforceTrustedProducerLayer2: enforceLayer2,
		TrustedProducerEvidenceKinds: trustedKinds,
		RollbackNodeChangesFn:        buildHarnessScopedRollbackFn(s.store, s.log),
		FourPolarRoles:               rolesPtr,
		QualityContract:              lockedContractPtr,
		SpecQAFn:                     s.defaults.specQAFn,
		ResolveNodeWorkspaceFn: func(rCtx context.Context, node sqlitestore.HarnessProductionDAGNode) (string, error) {
			if inPlaceMode && workspaceRoot != "" {
				return workspaceRoot, nil
			}
			if node.SessionID != "" {
				if sess, ok, sErr := s.store.GetSession(rCtx, node.SessionID); sErr == nil && ok && strings.TrimSpace(sess.Metadata.WorkspacePath) != "" {
					return strings.TrimSpace(sess.Metadata.WorkspacePath), nil
				}
			}
			return workspaceRoot, nil
		},
		EnsureNodeSessionFn:   s.buildEnsureNodeSessionFn(policy, workspaceRoot, rootSID),
		InitialExecFn:         s.coord.DefaultInitialExecFn,
		AutoFixFn:             s.coord.DefaultAutoFixFn,
		AutoFixFreshSessionFn: s.coord.AutoFixFreshSessionFn,
		AutoQAFn:              s.coord.DefaultAutoQAFn,
		AutoCTOFn:             s.coord.DefaultAutoCTOFn,
		GuildQAFn:             s.defaults.guildQAFn,
		IntegratedUATFn:       s.defaults.integratedUATFn,
		BuildManifestFn:       s.buildSurfaceManifestFn(pid, batchID, workspaceRoot),
		RunRedTeamHackerFn:    redTeamHackerFn,
		RedTeamRepairFn:       s.buildRedTeamRepairFn(pid, batchID, workspaceRoot),
		PersistRedTeamPoCDir:  persistPoCDir,
		ReleaseMergeFn:        buildStudioReleaseMergeFn(s.store, s.dataDir, policy, workspaceRoot, s.log),
		MergeBranchesFn: func(mCtx context.Context, projID domain.ProjectID, readyWorktrees []string, execReq harnessloop.InitialExecRequest) error {
			return buildHarnessMergeBranchesFn(s.store, s.log, harnessMergeResolution{request: execReq, runExecutor: s.coord.DefaultInitialExecFn})(mCtx, projID, readyWorktrees)
		},
		CheckInteractiveFn: checkInteractive,
	}, nil
}

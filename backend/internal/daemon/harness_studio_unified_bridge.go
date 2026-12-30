package daemon

import (
	"cmp"
	"context"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/controllers"
	"github.com/aoagents/agent-orchestrator/backend/internal/packs"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// defaultUnifiedRunLeaseWaitTimeout bounds how long Phase 3 and Phase 4 of a daemon Unified Run wait for a workspace
// lease handoff before failing. Phase 3 releases its workspace lease immediately before Phase 4 acquires the same
// workspace key, so a zero wait timeout causes brief handoff races to fail the entire run.
const defaultUnifiedRunLeaseWaitTimeout = 30 * time.Second

// Compile-time assertions confirming *harnessStudioDAGService satisfies both legacy DAG and V2 Unified services.
var (
	_ controllers.HarnessStudioDAGRunner   = (*harnessStudioDAGService)(nil)
	_ controllers.HarnessUnifiedRunService = (*harnessStudioDAGService)(nil)
	_ controllers.HarnessTaskUndoService   = (*harnessStudioDAGService)(nil)
	_ controllers.HarnessTaskUndoReader    = (*harnessStudioDAGService)(nil)
	_ controllers.HarnessWorkplaceReader   = (*harnessStudioDAGService)(nil)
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
	override, err := s.rebuildUnifiedRunRequest(ctx, cur, cur.RunMode)
	if err != nil {
		return harnessloop.UnifiedRunState{}, err
	}
	return s.defaults.batchRunner.ContinueBatchRunWithRequest(s.daemonCtx, cur.ProjectID, cur.BatchID, &override)
}

// RestoreTask puts the rejected version of an undone task back into its folder.
func (s *harnessStudioDAGService) RestoreTask(ctx context.Context, projectID domain.ProjectID, batchID, nodeID string) (harnessloop.TaskRestoreReport, error) {
	if s == nil || s.defaults.batchRunner == nil {
		return harnessloop.TaskRestoreReport{}, errors.New("unified runner is unavailable")
	}
	return s.defaults.batchRunner.RestoreTask(ctx, projectID, batchID, nodeID)
}

// UndoTaskAgain goes on with an undo that a locked file had stopped.
func (s *harnessStudioDAGService) UndoTaskAgain(ctx context.Context, projectID domain.ProjectID, batchID, nodeID string) (*harnessloop.TaskUndoReport, error) {
	if s == nil || s.defaults.batchRunner == nil {
		return nil, errors.New("unified runner is unavailable")
	}
	return s.defaults.batchRunner.UndoTaskAgain(ctx, projectID, batchID, nodeID)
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
	baseReq, err := s.rebuildUnifiedRunRequest(ctx, cur, cmp.Or(in.RunMode, cur.RunMode))
	if err != nil {
		return harnessloop.UnifiedRunState{}, err
	}
	return s.defaults.batchRunner.ReplayBatchRun(s.daemonCtx, harnessloop.ReplayUnifiedRunRequest{
		ProjectID:       cur.ProjectID,
		BatchID:         cur.BatchID,
		FromNodeID:      in.FromNodeID,
		FromPhase:       in.FromPhase,
		ResetDownstream: in.ResetDownstream,
		RunMode:         in.RunMode,
		Note:            in.Note,
		BaseRequest:     &baseReq,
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

func (s *harnessStudioDAGService) rebuildUnifiedRunRequest(ctx context.Context, cur harnessloop.UnifiedRunState, runMode string) (harnessloop.UnifiedRunRequest, error) {
	in := controllers.StartUnifiedRunInput{
		ProjectID:            cur.ProjectID,
		BatchID:              cur.BatchID,
		PackID:               cur.PackID,
		Preset:               cur.Preset,
		RunMode:              runMode,
		Brief:                s.resolveExistingRunBrief(ctx, cur),
		SessionIDs:           cur.SelectedSessionIDs,
		IntegrationSessionID: cur.IntegrationSessionID,
		MaxRepairIterations:  cur.MaxRepairIterations,
		MaxTokenBudget:       cur.MaxTokenBudget,
		QuarantineOnStuck:    &cur.QuarantineOnStuck,
	}
	// A restart before SPEC_QA leaves no contract. Use this batch's latest start,
	// never an unrelated Orchestrator prompt or a generated batch title.
	filter := sqlitestore.ListHarnessBatchTracesFilter{
		ProjectID: cur.ProjectID, BatchID: cur.BatchID, StepKind: harnessloop.TraceStepBatchStart,
		Limit: 100,
	}
	var start sqlitestore.HarnessBatchTrace
	for {
		starts, err := s.ListBatchTraces(ctx, filter)
		if err != nil {
			return harnessloop.UnifiedRunRequest{}, err
		}
		if len(starts) > 0 {
			start = starts[len(starts)-1]
			filter.AfterSeq = start.Seq
		}
		if len(starts) < filter.Limit {
			break
		}
	}
	in.RootSessionID = start.SessionID
	if in.Brief == "" {
		in.Brief, _ = start.Payload["brief"].(string)
	}
	return s.prepareUnifiedRunRequest(ctx, in, true)
}

func (s *harnessStudioDAGService) resolveExistingRunBrief(ctx context.Context, cur harnessloop.UnifiedRunState) string {
	if cur.Result != nil {
		if b := strings.TrimSpace(cur.Result.QualityContract.NormalizedBrief); b != "" {
			return b
		}
	}
	if s != nil && s.store != nil {
		if qc, err := s.store.GetLatestHarnessQualityContractForBatch(ctx, cur.ProjectID, cur.BatchID); err == nil {
			if b := strings.TrimSpace(qc.NormalizedBrief); b != "" {
				return b
			}
		}
	}
	return ""
}

func (s *harnessStudioDAGService) resolveRootSessionAndPrompt(
	ctx context.Context,
	pid domain.ProjectID,
	explicitRoot domain.SessionID,
	nodes []sqlitestore.HarnessProductionDAGNode,
) (domain.SessionID, string, error) {
	rootSID := domain.SessionID(strings.TrimSpace(string(explicitRoot)))
	if rootSID == "" && s != nil && s.store != nil {
		if sessions, lErr := s.store.ListSessions(ctx, pid); lErr == nil {
			var best, bestWithPrompt domain.SessionRecord
			var foundBest, foundPrompt bool
			newer := func(a, b domain.SessionRecord) bool {
				if !a.CreatedAt.Equal(b.CreatedAt) {
					return a.CreatedAt.After(b.CreatedAt)
				}
				if !a.UpdatedAt.Equal(b.UpdatedAt) {
					return a.UpdatedAt.After(b.UpdatedAt)
				}
				return string(a.ID) > string(b.ID)
			}
			for _, sess := range sessions {
				if sess.IsTerminated || sess.IsTaskPreparation || sess.Kind != domain.KindOrchestrator {
					continue
				}
				if !foundBest || newer(sess, best) {
					best = sess
					foundBest = true
				}
				if strings.TrimSpace(sess.Metadata.Prompt) != "" && (!foundPrompt || newer(sess, bestWithPrompt)) {
					bestWithPrompt = sess
					foundPrompt = true
				}
			}
			if foundPrompt {
				rootSID = bestWithPrompt.ID
			} else if foundBest {
				rootSID = best.ID
			}
		}
	}
	if rootSID == "" {
		for _, n := range nodes {
			if n.SessionID != "" {
				rootSID = n.SessionID
				break
			}
		}
	}
	var rootPrompt string
	if rootSID != "" && s != nil && s.store != nil {
		rootSess, ok, err := s.store.GetSession(ctx, rootSID)
		if err != nil {
			return "", "", err
		}
		if !ok || rootSess.ProjectID != pid {
			if explicitRoot == "" {
				return "", "", nil
			}
			return "", "", errors.New("rootSessionId must identify an existing session in this project")
		}
		rootPrompt = strings.TrimSpace(rootSess.Metadata.Prompt)
	}
	return rootSID, rootPrompt, nil
}

func (s *harnessStudioDAGService) buildUnifiedRunRequest(ctx context.Context, in controllers.StartUnifiedRunInput) (harnessloop.UnifiedRunRequest, error) {
	return s.prepareUnifiedRunRequest(ctx, in, false)
}

// prepareUnifiedRunRequest binds the supplied batch or the latest plan to the run.
// WARNING: Refuse missing work before model discovery, even for saved runs.
// A launch description alone cannot create specialist tasks.
func (s *harnessStudioDAGService) prepareUnifiedRunRequest(ctx context.Context, in controllers.StartUnifiedRunInput, resuming bool) (harnessloop.UnifiedRunRequest, error) {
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
	// The legacy resolver falls back to builtins on errors. Reject invalid local
	// policy before resolving either project commands or the active pack.
	if _, err := packs.LoadEffectivePacks(workspaceRoot); err != nil {
		return harnessloop.UnifiedRunRequest{}, err
	}
	policy := resolveProjectStudioPolicy(ctx, s.store, pid)
	if strings.TrimSpace(in.PackID) != "" && !strings.EqualFold(in.PackID, policy.PackID) {
		savedPolicy, readError := s.store.GetHarnessProjectPolicy(ctx, pid)
		if readError != nil {
			return harnessloop.UnifiedRunRequest{}, readError
		}
		savedPolicy.WorkspaceMode = policy.WorkspaceMode
		policy.IgnoreGlobs = harnessloop.EffectiveIgnoreGlobs(workspaceRoot, savedPolicy, in.PackID)
	}

	preset := strings.ToLower(strings.TrimSpace(in.Preset))
	if preset == "" {
		preset = sqlitestore.HarnessUnifiedPresetFullStudio
	}
	runMode := strings.ToLower(strings.TrimSpace(in.RunMode))
	if runMode == "" {
		runMode = sqlitestore.HarnessUnifiedRunModeStep
	}

	// Resolve root Orchestrator session and prompt BEFORE validating fresh standard/full-studio runs.
	var rootSID domain.SessionID
	var rootPrompt string
	if !resuming || in.RootSessionID != "" {
		rootSID, rootPrompt, err = s.resolveRootSessionAndPrompt(ctx, pid, in.RootSessionID, nil)
		if err != nil {
			return harnessloop.UnifiedRunRequest{}, err
		}
	}

	batchID := strings.TrimSpace(in.BatchID)
	if strings.EqualFold(batchID, "latest") {
		batchID = ""
	}
	if batchID == "" && preset == sqlitestore.HarnessUnifiedPresetQuick {
		batchID = "unified-quick-" + uuid.NewString()[:8]
	}
	existingSnap, snapErr := s.store.GetHarnessProductionDAGSnapshot(ctx, pid, batchID)
	if snapErr != nil {
		return harnessloop.UnifiedRunRequest{}, snapErr
	}
	batchID = existingSnap.BatchID
	if (preset == sqlitestore.HarnessUnifiedPresetStandard || preset == sqlitestore.HarnessUnifiedPresetFullStudio) && !harnessloop.HasSpecialistTasks(existingSnap.Nodes) {
		// Branch protection remains the first actionable refusal on a shared project folder.
		if proj.TasksShareFolder() && s.defaults.batchRunner.RefuseBranchFn != nil {
			branchError := s.defaults.batchRunner.RefuseBranchFn(ctx, proj)
			if branchError != nil {
				return harnessloop.UnifiedRunRequest{}, branchError
			}
		}
		return harnessloop.UnifiedRunRequest{}, controllers.ErrHarnessDAGTasksRequired
	}

	if !resuming && rootSID == "" {
		rootSID, rootPrompt, err = s.resolveRootSessionAndPrompt(ctx, pid, rootSID, existingSnap.Nodes)
		if err != nil {
			return harnessloop.UnifiedRunRequest{}, err
		}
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
	if !resuming && brief == "" {
		brief = rootPrompt
	}

	if activeSt, ok, _ := s.defaults.batchRunner.GetUnifiedRunState(ctx, pid, batchID); ok &&
		(activeSt.Status == sqlitestore.HarnessUnifiedStatusRunning || activeSt.Status == sqlitestore.HarnessUnifiedStatusStopping) {
		return harnessloop.UnifiedRunRequest{}, harnessloop.ErrStudioDAGBatchBusy
	}

	// WARNING: Check all resolved commands before model discovery or creating
	// run state. A shell problem belongs to the owner, never a worker.
	commands := resolveEffectiveProjectHarnessCommands(ctx, s.store, pid, workspaceRoot, in.PackID)
	lintCommand, testCommand := strings.TrimSpace(in.LintCmd), strings.TrimSpace(in.TestCmd)
	if lintCommand == "" && testCommand == "" {
		lintCommand, testCommand = commands.LintCmd, commands.TestCmd
	}
	verificationPack, _ := harnessloop.ResolveActiveDomainPack(workspaceRoot, policy, in.PackID)
	shellError := harnessloop.ValidatePackCommandsForShell(&verificationPack, commands.Shell, runtime.GOOS, map[string]string{
		"lintCmd": lintCommand, "testCmd": testCommand, "realAppTestCmd": commands.RealAppTestCmd,
		"holdoutVerificationCmd": policy.HoldoutVerificationCmd,
	})
	if shellError != nil {
		return harnessloop.UnifiedRunRequest{}, shellError
	}

	var rolesPtr *sqlitestore.HarnessFourPolarRoles
	if preset != sqlitestore.HarnessUnifiedPresetQuick {
		roles, rErr := resolveStudioFourPolarRoles(ctx, s.store, s.coord.ReadOnlyChecker, s.agentCatalog, pid, rootSID)
		if rErr != nil {
			return harnessloop.UnifiedRunRequest{}, rErr
		}
		rolesPtr = &roles
	}

	if !resuming && brief == "" {
		titles := make([]string, 0, len(existingSnap.Nodes))
		for _, n := range existingSnap.Nodes {
			if t := strings.TrimSpace(n.Title); t != "" {
				titles = append(titles, fmt.Sprintf("[%s] %s", n.GuildID, t))
			}
		}
		brief = cmp.Or(strings.Join(titles, "; "), "Unified Harness Batch "+batchID)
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
	tasksHaveCopies := proj.Kind.WithDefault() == domain.ProjectKindWorkspace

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
		LeaseWaitTimeout:             defaultUnifiedRunLeaseWaitTimeout,
		LintCmd:                      lintCommand,
		TestCmd:                      testCommand,
		EnforceTrustedProducerLayer2: enforceLayer2,
		TrustedProducerEvidenceKinds: trustedKinds,
		RollbackNodeChangesFn:        buildHarnessScopedRollbackFn(s.store, s.log),
		FourPolarRoles:               rolesPtr,
		QualityContract:              lockedContractPtr,
		SpecQAFn:                     s.defaults.specQAFn,
		ResolveNodeWorkspaceFn: func(rCtx context.Context, node sqlitestore.HarnessProductionDAGNode) (string, error) {
			// All tasks of a run share the project folder. Only a project made of several repositories has a copy per task.
			if tasksHaveCopies && node.SessionID != "" {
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
		CheckInteractiveFn:    checkInteractive,
	}, nil
}

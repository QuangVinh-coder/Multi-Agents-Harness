package harnessloop

import (
	"context"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/packs"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/sqlitetest"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

type coalesceLeaseFixture struct {
	database      *store.Store
	projectID     domain.ProjectID
	workspaceRoot string
	sessionID     domain.SessionID
	baseRevision  string
}

func newCoalesceLeaseFixture(test *testing.T, projectName string) coalesceLeaseFixture {
	test.Helper()
	requestContext := context.Background()
	database := sqlitetest.MustOpen(test)
	workspaceRoot := initV2TestRepo(test, "dev", map[string]string{"src/app.txt": "baseline\n"})
	projectID := domain.ProjectID(projectName)
	now := time.Now().UTC().Truncate(time.Second)

	require.NoError(test, database.UpsertProject(requestContext, domain.ProjectRecord{
		ID:           string(projectID),
		Path:         workspaceRoot,
		RegisteredAt: now,
	}))
	require.NoError(test, database.SetProjectHarnessCommands(requestContext, projectID, "echo lint", "echo test"))
	_, policyError := database.UpsertHarnessProjectPolicy(requestContext, store.UpsertHarnessProjectPolicyInput{
		ProjectID:     projectID,
		PackID:        packs.PackIDGeneric,
		WorkspaceMode: store.HarnessWorkspaceModeInPlaceBranchLease,
		AutonomyMode:  store.HarnessAutonomyZeroTouchDevLease,
	})
	require.NoError(test, policyError)

	baseRevision, _, revisionError := ComputeWorktreeRevision(requestContext, workspaceRoot)
	require.NoError(test, revisionError)
	workerSession := createV2SessionWithGrant(test, database, projectID, "Worker", "dev", workspaceRoot, "src/**", baseRevision, false)

	return coalesceLeaseFixture{
		database:      database,
		projectID:     projectID,
		workspaceRoot: workspaceRoot,
		sessionID:     workerSession.ID,
		baseRevision:  baseRevision,
	}
}

func TestCoordinator_DuplicateReviewCoalescesWithoutStealingPhase4Lease(test *testing.T) {
	requestContext := context.Background()
	fixture := newCoalesceLeaseFixture(test, "proj-coalesce-lease")
	const batchID = "batch-coalesce-lease"

	_, upsertNodesError := fixture.database.UpsertHarnessProductionDAGNodes(requestContext, fixture.projectID, batchID, []store.UpsertHarnessProductionDAGNodeInput{
		{
			ID:                "node-phase3",
			BatchID:           batchID,
			ProjectID:         fixture.projectID,
			SessionID:         fixture.sessionID,
			PhaseNo:           store.HarnessDAGPhaseNoSpecialistExec,
			PhaseKind:         store.HarnessDAGPhaseSpecialistExec,
			GuildID:           store.HarnessGuildPipelineTooling,
			Title:             "Phase 3 Worker",
			TaskPrompt:        "Edit src/app.txt",
			AllowedFilesScope: "src/**",
			Status:            store.HarnessDAGNodeRunning,
			SeqOrder:          1,
		},
		{
			ID:                "node-phase4",
			BatchID:           batchID,
			ProjectID:         fixture.projectID,
			PhaseNo:           store.HarnessDAGPhaseNoIntegratedUAT,
			PhaseKind:         store.HarnessDAGPhaseIntegratedUAT,
			GuildID:           store.HarnessGuildQAPerfRedTeam,
			Title:             "Phase 4 Integrated UAT",
			TaskPrompt:        "Verify runtime",
			AllowedFilesScope: "src/**",
			Status:            store.HarnessDAGNodePending,
			SeqOrder:          2,
		},
	})
	require.NoError(test, upsertNodesError)

	now := time.Now().UTC().Truncate(time.Millisecond)
	_, upsertRunError := fixture.database.UpsertHarnessUnifiedRun(requestContext, store.UpsertHarnessUnifiedRunInput{
		BatchID:      batchID,
		ProjectID:    fixture.projectID,
		PackID:       packs.PackIDGeneric,
		Preset:       store.HarnessUnifiedPresetFullStudio,
		RunMode:      store.HarnessUnifiedRunModeUnattended,
		Status:       store.HarnessUnifiedStatusRunning,
		CurrentPhase: store.HarnessDAGPhaseNoSpecialistExec,
		StartedAt:    &now,
	})
	require.NoError(test, upsertRunError)

	leaseManager := &WorkspaceLeaseManager{Store: fixture.database}
	policy, policyError := fixture.database.GetHarnessProjectPolicy(requestContext, fixture.projectID)
	require.NoError(test, policyError)

	phase3Lease, leaseError := leaseManager.Acquire(requestContext, AcquireWorkspaceLeaseRequest{
		ProjectID:         fixture.projectID,
		SessionID:         fixture.sessionID,
		RunID:             "phase3-lease-run",
		BatchID:           batchID,
		WorkspaceRoot:     fixture.workspaceRoot,
		WorkspaceMode:     policy.WorkspaceMode,
		AutonomyMode:      policy.AutonomyMode,
		ProtectedBranches: policy.ProtectedBranches,
		IgnoreGlobs:       policy.IgnoreGlobs,
		WaitTimeout:       5 * time.Second,
	})
	require.NoError(test, leaseError)

	qaStarted := make(chan string, 1)
	releaseQA := make(chan struct{})
	var qaCallCount atomic.Int32
	coordinator := &Coordinator{
		Store:        fixture.database,
		LeaseManager: leaseManager,
		RunLintFn: func(_ context.Context, _, _, _ string, _ time.Duration, _ func(int)) (LintTestResult, error) {
			return LintTestResult{Passed: true}, nil
		},
		DefaultAutoQAFn: func(_ context.Context, request QARequest) (QAResult, error) {
			if qaCallCount.Add(1) == 1 {
				qaStarted <- request.RunID
				<-releaseQA
			}
			return QAResult{Status: store.HarnessRoundStatusPass, Summary: "phase 3 passed"}, nil
		},
	}

	phase3Done := make(chan error, 1)
	go func() {
		defer func() { _ = phase3Lease.Release(context.Background()) }()
		_, triggerError := coordinator.TriggerReview(requestContext, TriggerReviewInput{
			SessionID:        fixture.sessionID,
			BatchID:          batchID,
			DAGNodeID:        "node-phase3",
			WorktreePath:     fixture.workspaceRoot,
			LeaseEnvVars:     phase3Lease.EnvVars(),
			ExecutorProvider: "codex",
			ExecutorModel:    "gpt-5.4",
			ReviewerProvider: "agy",
			ReviewerModel:    "gemini-4-carbon-high",
		})
		phase3Done <- triggerError
	}()

	activeRunID := <-qaStarted

	type duplicateResult struct {
		snapshot store.HarnessReviewSnapshot
		runError error
	}
	duplicateDone := make(chan duplicateResult, 1)
	go func() {
		snapshot, duplicateError := coordinator.TriggerReview(requestContext, TriggerReviewInput{
			SessionID:         fixture.sessionID,
			WorktreePath:      fixture.workspaceRoot,
			Timeout:           3 * time.Second,
			CoalesceDuplicate: true,
			ExecutorProvider:  "codex",
			ExecutorModel:     "gpt-5.4",
			ReviewerProvider:  "agy",
			ReviewerModel:     "gemini-4-carbon-high",
		})
		duplicateDone <- duplicateResult{snapshot: snapshot, runError: duplicateError}
	}()

	duplicateBlockedDuringPhase3 := false
	var duplicateOutcome duplicateResult
	select {
	case duplicateOutcome = <-duplicateDone:
	case <-time.After(400 * time.Millisecond):
		duplicateBlockedDuringPhase3 = true
	}

	close(releaseQA)
	require.NoError(test, <-phase3Done)

	if duplicateBlockedDuringPhase3 {
		time.Sleep(350 * time.Millisecond)
	}

	orchestrator, orchestratorError := coordinator.NewStudioDAGOrchestrator()
	require.NoError(test, orchestratorError)
	uatOutput, _, _, uatError := orchestrator.RunPhase4IntegratedUAT(requestContext, StudioDAGRunRequest{
		ProjectID:        fixture.projectID,
		BatchID:          batchID,
		RootSessionID:    fixture.sessionID,
		WorkspaceRoot:    fixture.workspaceRoot,
		LeaseWaitTimeout: 0,
		IntegratedUATFn: func(_ context.Context, _ IntegratedUATInvocation) (IntegratedUATOutput, error) {
			return IntegratedUATOutput{Passed: true, Summary: "phase 4 passed"}, nil
		},
	}, policy, store.HarnessQualityContract{ID: "qc-coalesce"}, fixture.baseRevision)

	if duplicateBlockedDuringPhase3 {
		duplicateOutcome = <-duplicateDone
	}

	require.False(test, duplicateBlockedDuringPhase3, "duplicate CoalesceDuplicate trigger must return immediately instead of parking on the workspace lease")
	require.NoError(test, duplicateOutcome.runError)
	require.Equal(test, activeRunID, duplicateOutcome.snapshot.State.ActiveRunID)
	require.NoError(test, uatError, "Phase 4 Integrated UAT must acquire the workspace lease immediately after Phase 3 finishes")
	require.NotNil(test, uatOutput)
	require.True(test, uatOutput.Passed)
	require.Equal(test, int32(1), qaCallCount.Load(), "duplicate trigger must never start a second QA round")
}

func TestCoordinator_LateDuplicateReviewAfterPassSkipsRedundantQA(test *testing.T) {
	requestContext := context.Background()
	fixture := newCoalesceLeaseFixture(test, "proj-coalesce-late")
	var qaCallCount atomic.Int32
	coordinator := &Coordinator{
		Store:        fixture.database,
		LeaseManager: &WorkspaceLeaseManager{Store: fixture.database},
		RunLintFn: func(_ context.Context, _, _, _ string, _ time.Duration, _ func(int)) (LintTestResult, error) {
			return LintTestResult{Passed: true}, nil
		},
		DefaultAutoQAFn: func(_ context.Context, _ QARequest) (QAResult, error) {
			qaCallCount.Add(1)
			return QAResult{Status: store.HarnessRoundStatusPass, Summary: "already verified"}, nil
		},
	}

	firstSnapshot, firstError := coordinator.TriggerReview(requestContext, TriggerReviewInput{
		SessionID:        fixture.sessionID,
		WorktreePath:     fixture.workspaceRoot,
		ExecutorProvider: "codex",
		ExecutorModel:    "gpt-5.4",
		ReviewerProvider: "agy",
		ReviewerModel:    "gemini-4-carbon-high",
	})
	require.NoError(test, firstError)
	require.Equal(test, store.HarnessReviewStatusQAPass, firstSnapshot.State.ReviewStatus)
	require.Equal(test, int32(1), qaCallCount.Load())

	lateDuplicateSnapshot, lateDuplicateError := coordinator.TriggerReview(requestContext, TriggerReviewInput{
		SessionID:         fixture.sessionID,
		WorktreePath:      fixture.workspaceRoot,
		CoalesceDuplicate: true,
		ExecutorProvider:  "codex",
		ExecutorModel:     "gpt-5.4",
		ReviewerProvider:  "agy",
		ReviewerModel:     "gemini-4-carbon-high",
	})
	require.NoError(test, lateDuplicateError)
	require.Equal(test, store.HarnessReviewStatusQAPass, lateDuplicateSnapshot.State.ReviewStatus)
	require.Equal(test, int32(1), qaCallCount.Load(), "late CoalesceDuplicate call on an already-reviewed revision must not start another QA round")

	explicitRerunSnapshot, explicitRerunError := coordinator.TriggerReview(requestContext, TriggerReviewInput{
		SessionID:         fixture.sessionID,
		WorktreePath:      fixture.workspaceRoot,
		CoalesceDuplicate: false,
		ExecutorProvider:  "codex",
		ExecutorModel:     "gpt-5.4",
		ReviewerProvider:  "agy",
		ReviewerModel:     "gemini-4-carbon-high",
	})
	require.NoError(test, explicitRerunError)
	require.Equal(test, store.HarnessReviewStatusQAPass, explicitRerunSnapshot.State.ReviewStatus)
	require.Equal(test, int32(2), qaCallCount.Load(), "explicit Owner re-run (CoalesceDuplicate=false) must still execute normally")
}

func TestCoordinator_DuplicateReviewAfterUndoStillRunsNormally(test *testing.T) {
	requestContext := context.Background()
	workspaceRoot := newUndoShop(test, "false")
	rejectedRun := rejectedShopRun(test, store.HarnessUnifiedPresetQuick, workspaceRoot)

	// Record a prior post-approval QA pass on the current revision while the task remains UNDONE.
	currentRevision, _, revisionError := ComputeWorktreeRevision(requestContext, workspaceRoot)
	require.NoError(test, revisionError)
	_, acquireError := rejectedRun.st.AcquireHarnessRun(requestContext, store.AcquireHarnessRunInput{
		SessionID:        rejectedRun.sessionID,
		RunID:            "stale-pass-before-redo",
		Stage:            store.HarnessStageQA,
		Revision:         currentRevision,
		TestCmd:          "echo test",
		ExecutorProvider: "codex",
		ExecutorModel:    "gpt-6.2-sol",
		ReviewerProvider: "agy",
		ReviewerModel:    "gemini-4-carbon-high",
	})
	require.NoError(test, acquireError)
	_, completeError := rejectedRun.st.CompleteHarnessRun(requestContext, store.CompleteHarnessRunInput{
		SessionID:        rejectedRun.sessionID,
		RunID:            "stale-pass-before-redo",
		ExpectedRevision: currentRevision,
		Status:           store.HarnessRoundStatusPass,
		Summary:          "prior pass before undo check",
	})
	require.NoError(test, completeError)

	var qaCallCount atomic.Int32
	coordinator := &Coordinator{
		Store:        rejectedRun.st,
		LeaseManager: &WorkspaceLeaseManager{Store: rejectedRun.st},
		RunLintFn: func(_ context.Context, _, _, _ string, _ time.Duration, _ func(int)) (LintTestResult, error) {
			return LintTestResult{Passed: true}, nil
		},
		DefaultAutoQAFn: func(_ context.Context, _ QARequest) (QAResult, error) {
			qaCallCount.Add(1)
			return QAResult{Status: store.HarnessRoundStatusPass, Summary: "re-verified after undo"}, nil
		},
	}

	hasPriorRound, priorRoundError := rejectedRun.st.HasPostApprovalRoundOnRevision(requestContext, rejectedRun.sessionID, currentRevision)
	require.NoError(test, priorRoundError)
	require.True(test, hasPriorRound, "test precondition: current revision must have a prior post-approval round")

	concernedByUndo, undoError := rejectedRun.orch.runner().ConcernedByUndo(requestContext, rejectedRun.sessionID)
	require.NoError(test, undoError)
	require.True(test, concernedByUndo, "undone task must report ConcernedByUndo=true")

	reviewSnapshot, reviewError := coordinator.TriggerReview(requestContext, TriggerReviewInput{
		SessionID:         rejectedRun.sessionID,
		WorktreePath:      workspaceRoot,
		CoalesceDuplicate: true,
		ExecutorProvider:  "codex",
		ExecutorModel:     "gpt-6.2-sol",
		ReviewerProvider:  "agy",
		ReviewerModel:     "gemini-4-carbon-high",
	})
	require.NoError(test, reviewError)
	require.Equal(test, store.HarnessReviewStatusQAPass, reviewSnapshot.State.ReviewStatus)
	require.Equal(test, int32(1), qaCallCount.Load(), "undone session must never be falsely skipped by duplicate-review coalescing")
}

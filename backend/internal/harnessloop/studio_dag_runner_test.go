package harnessloop

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/sqlitetest"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

func TestStudioDAGBatchRunner_SingleFlightLockingStatusTrackingAndCancellation(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	st := sqlitetest.MustOpen(t)
	dir := t.TempDir()

	runGit(t, dir, "init", "-b", "dev")
	runGit(t, dir, "config", "user.email", "studio@example.com")
	runGit(t, dir, "config", "user.name", "Studio Test")
	require.NoError(t, os.WriteFile(filepath.Join(dir, "README.md"), []byte("Async Batch Runner\n"), 0o644))
	runGit(t, dir, "add", ".")
	runGit(t, dir, "commit", "-m", "init")

	pid := domain.ProjectID("proj-async-batch-runner")
	require.NoError(t, st.UpsertProject(ctx, domain.ProjectRecord{
		ID:           string(pid),
		Path:         dir,
		RegisteredAt: time.Now().UTC().Truncate(time.Second),
	}))
	_, err := st.UpsertHarnessProjectPolicy(ctx, store.UpsertHarnessProjectPolicyInput{
		ProjectID:           pid,
		AutonomyMode:        store.HarnessAutonomyZeroTouchDevLease,
		WorkspaceMode:       store.HarnessWorkspaceModeInPlaceBranchLease,
		VerificationProfile: store.HarnessVerificationProfileGeneric,
		MaxRepairIterations: 1,
	})
	require.NoError(t, err)

	roles := store.HarnessFourPolarRoles{
		Executor:       store.HarnessRoleEndpoint{Provider: "codex", Model: "gpt-6.2-sol"},
		QAVerifier:     store.HarnessRoleEndpoint{Provider: "agy", Model: "gemini-4-carbon-high"},
		BlackBoxHacker: store.HarnessRoleEndpoint{Provider: "claude-code", Model: "claude-sonnet-4-5"},
		CTO:            store.HarnessRoleEndpoint{Provider: "codex", Model: "gpt-6-luna"},
	}

	orch := &StudioDAGOrchestrator{Store: st}

	t.Run("single_flight_rejects_duplicate_and_tracks_completed_with_quarantine", func(t *testing.T) {
		enteredExec := make(chan struct{})
		releaseExec := make(chan struct{})

		req := StudioDAGRunRequest{
			ProjectID:         pid,
			BatchID:           "batch-single-flight-1",
			WorkspaceRoot:     dir,
			Brief:             "Async single-flight test with one healthy and one quarantined node",
			FourPolarRoles:    &roles,
			QuarantineOnStuck: true,
			InitialNodes: []store.UpsertHarnessProductionDAGNodeInput{
				{
					ID:                "sf-healthy",
					GuildID:           "01",
					Title:             "Design Economy Table",
					TaskPrompt:        "Write balance JSON",
					AllowedFilesScope: "docs/design/**",
					SeqOrder:          1,
				},
				{
					ID:                "sf-stuck",
					GuildID:           "06",
					Title:             "Stuck Audio Sync",
					TaskPrompt:        "Broken audio task",
					AllowedFilesScope: "Assets/Audio/**",
					SeqOrder:          2,
				},
				{
					ID:                "sf-dependent",
					GuildID:           "06",
					Title:             "Dependent Audio Mixer",
					TaskPrompt:        "Depends on sf-stuck",
					DependsOnNodeIDs:  []string{"sf-stuck"},
					AllowedFilesScope: "Assets/Data/Audio/**",
					SeqOrder:          3,
				},
			},
			SpecQAFn: func(ctx context.Context, inv SpecQAInvocation) (SpecQAOutput, error) {
				return SpecQAOutput{
					ContractID:         "qc-sf-1",
					NormalizedBrief:    inv.Brief,
					AcceptanceCriteria: []store.HarnessAcceptanceCriterion{{ID: "AC-1", Title: "Economy table"}},
				}, nil
			},
			SpecialistExecFn: func(ctx context.Context, inv SpecialistTurnInvocation) (SpecialistTurnOutput, error) {
				if inv.Context.Node.ID == "sf-healthy" {
					close(enteredExec)
					<-releaseExec
					outPath := filepath.Join(inv.WorkspaceRoot, "docs", "design", "economy.json")
					require.NoError(t, os.MkdirAll(filepath.Dir(outPath), 0o755))
					require.NoError(t, os.WriteFile(outPath, []byte(`{"goldCap":9999}`), 0o644))
					return SpecialistTurnOutput{}, nil
				}
				badAudio := filepath.Join(inv.WorkspaceRoot, "Assets", "Audio", "broken.txt")
				require.NoError(t, os.MkdirAll(filepath.Dir(badAudio), 0o755))
				require.NoError(t, os.WriteFile(badAudio, []byte("corrupt"), 0o644))
				return SpecialistTurnOutput{}, nil
			},
			GuildQAFn: func(ctx context.Context, inv GuildQAInvocation) (QAResult, error) {
				if inv.Node.ID == "sf-stuck" {
					return QAResult{Status: "QA_FAIL", Summary: "Audio silent amplitude failure"}, nil
				}
				return QAResult{Status: "QA_PASS", Summary: "Economy verified"}, nil
			},
		}

		initialState, err := orch.StartAsyncBatch(ctx, req)
		require.NoError(t, err)
		require.Equal(t, StudioDAGBatchStatusRunning, initialState.Status)

		<-enteredExec

		// Duplicate concurrent StartAsyncBatch on the same batchID MUST fail with ErrStudioDAGBatchBusy!
		_, dupErr := orch.StartAsyncBatch(ctx, req)
		require.ErrorIs(t, dupErr, ErrStudioDAGBatchBusy)

		liveState, found := orch.GetBatchRunState("batch-single-flight-1")
		require.True(t, found)
		require.Equal(t, StudioDAGBatchStatusRunning, liveState.Status)
		require.Equal(t, store.HarnessDAGPhaseNoSpecialistExec, liveState.CurrentPhase)

		activeList := orch.ListActiveBatchRuns()
		require.Len(t, activeList, 1)
		require.Equal(t, "batch-single-flight-1", activeList[0].BatchID)

		close(releaseExec)

		finalState, err := orch.WaitBatchRun(ctx, "batch-single-flight-1")
		require.NoError(t, err)
		require.Equal(t, StudioDAGBatchStatusCompletedWithQuarantine, finalState.Status)
		require.Equal(t, store.HarnessDAGPhaseNoReleaseDistill, finalState.CurrentPhase)
		require.Equal(t, []string{"sf-healthy"}, finalState.DoneNodes)
		require.Equal(t, []string{"sf-stuck"}, finalState.QuarantinedNodes)
		require.Equal(t, []string{"sf-dependent"}, finalState.BlockedNodes)
		require.Empty(t, orch.ListActiveBatchRuns())
	})

	t.Run("context_cancellation_marks_batch_failed_and_releases_lock", func(t *testing.T) {
		runCtx, cancelRun := context.WithCancel(ctx)
		defer cancelRun()

		startedCh := make(chan struct{})
		req := StudioDAGRunRequest{
			ProjectID:      pid,
			BatchID:        "batch-cancel-1",
			WorkspaceRoot:  dir,
			Brief:          "Cancelable batch",
			FourPolarRoles: &roles,
			InitialNodes: []store.UpsertHarnessProductionDAGNodeInput{
				{
					ID:                "cancel-node-1",
					GuildID:           "01",
					Title:             "Long Running Task",
					TaskPrompt:        "Wait for cancellation",
					AllowedFilesScope: "docs/design/**",
				},
			},
			SpecQAFn: func(ctx context.Context, inv SpecQAInvocation) (SpecQAOutput, error) {
				return SpecQAOutput{ContractID: "qc-cancel-1", NormalizedBrief: "Cancelable"}, nil
			},
			SpecialistExecFn: func(turnCtx context.Context, inv SpecialistTurnInvocation) (SpecialistTurnOutput, error) {
				close(startedCh)
				<-turnCtx.Done()
				return SpecialistTurnOutput{}, turnCtx.Err()
			},
		}

		_, err := orch.StartAsyncBatch(runCtx, req)
		require.NoError(t, err)
		<-startedCh

		cancelRun()

		waitCtx, waitCancel := context.WithTimeout(ctx, 10*time.Second)
		defer waitCancel()
		cancelledState, err := orch.WaitBatchRun(waitCtx, "batch-cancel-1")
		require.NoError(t, err)
		require.Equal(t, StudioDAGBatchStatusFailed, cancelledState.Status)
		require.NotEmpty(t, cancelledState.Error)
		require.Empty(t, orch.ListActiveBatchRuns())
	})

	t.Run("recover_on_startup_resets_stuck_running_nodes_and_fails_after_max_attempts", func(t *testing.T) {
		_, err := st.UpsertHarnessProductionDAGNodes(ctx, pid, "batch-recover-1", []store.UpsertHarnessProductionDAGNodeInput{
			{
				ID:                "rec-node-1",
				PhaseNo:           store.HarnessDAGPhaseNoSpecialistExec,
				GuildID:           "01",
				Title:             "Interrupted Node",
				TaskPrompt:        "Interrupted by daemon crash",
				AllowedFilesScope: "docs/design/**",
				Status:            store.HarnessDAGNodeRunning,
			},
		})
		require.NoError(t, err)

		// First recovery -> PENDING (attempts=1 <= MaxRepairIterations=1).
		n, recErr := orch.runner().RecoverOnStartup(ctx)
		require.NoError(t, recErr)
		require.Equal(t, 1, n)
		nodeAfter1, gErr := st.GetHarnessProductionDAGNode(ctx, "rec-node-1")
		require.NoError(t, gErr)
		require.Equal(t, store.HarnessDAGNodePending, nodeAfter1.Status)

		// Simulate second crash while RUNNING -> exceeds MaxRepairIterations=1 -> FAILED.
		_, err = st.UpdateHarnessProductionDAGNodeState(ctx, store.UpdateHarnessProductionDAGNodeStateInput{
			NodeID: "rec-node-1",
			Status: store.HarnessDAGNodeRunning,
		})
		require.NoError(t, err)
		n2, recErr2 := orch.runner().RecoverOnStartup(ctx)
		require.NoError(t, recErr2)
		require.Equal(t, 1, n2)
		nodeAfter2, gErr2 := st.GetHarnessProductionDAGNode(ctx, "rec-node-1")
		require.NoError(t, gErr2)
		require.Equal(t, "FAILED", nodeAfter2.Status)
		require.Contains(t, nodeAfter2.BlockReason, "startup recovery")
	})
}

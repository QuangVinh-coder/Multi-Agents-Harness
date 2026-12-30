package harnessloop

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// requireNoReviewAtTheNextStart: whatever the daemon would review by itself after a restart must not be this task.
func (r *undoShopRun) requireNoReviewAtTheNextStart(t *testing.T) {
	t.Helper()
	pending, err := r.st.ListPendingGrantQADispatches(context.Background())
	require.NoError(t, err)
	for _, g := range pending {
		require.NotEqual(t, r.sessionID, g.SessionID, "the daemon would open a review in the task's folder at its next start")
	}
}

// An approved Grant gets one automatic review. When a run takes the task, that review is spent. Otherwise a daemon that
// starts again would let an AI work on in the folder of a rejected task, and Restore would be refused.
func TestARun_SpendsTheAutomaticReviewOfTheGrant(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	for _, preset := range bothPresets {
		t.Run(preset+"/rejected", func(t *testing.T) {
			t.Parallel()
			run := rejectedShopRun(t, preset, newUndoShop(t, "false"))
			run.requireNoReviewAtTheNextStart(t)
			_, err := run.restore()
			require.NoError(t, err)
			run.requireNoReviewAtTheNextStart(t)
		})
		t.Run(preset+"/killed in the middle of the turn", func(t *testing.T) {
			t.Parallel()
			dir := newUndoShop(t, "false")
			atWork, goOn := make(chan struct{}), make(chan struct{})
			run := newUndoShopRun(t, dir, func() bool { return false }, func(InitialExecRequest) error {
				putFile(t, dir, "src/half.js", "half")
				close(atWork)
				<-goOn
				return nil
			})
			_, err := run.orch.StartUnifiedRun(ctx, run.request(preset, dir))
			require.NoError(t, err)
			<-atWork
			// What the next daemon does before it looks for reviews to start.
			next := &Coordinator{Store: run.st, ConfirmRunStoppedFn: func(context.Context, store.HarnessReviewState) (bool, string) { return true, "" }}
			captured, err := next.CaptureStartupRuns(ctx)
			require.NoError(t, err)
			require.NotEmpty(t, captured)
			_, err = next.ReconcileCapturedRuns(ctx, captured)
			require.NoError(t, err)
			orch, err := next.NewStudioDAGOrchestrator()
			require.NoError(t, err)
			recovered, err := (&StudioDAGBatchRunner{Orchestrator: orch}).RecoverOnStartup(ctx)
			require.NoError(t, err)
			require.Equal(t, 1, recovered)
			run.requireNoReviewAtTheNextStart(t)
			close(goOn)
			run.wait(t)
		})
	}
}

// E3: a review that somebody started outside the run may be at work in the folder. The task waits for it. A review that does
// not end in time blocks the task; it is no verdict on the task's work, so nothing is undone.
func TestTask_WaitsForAReviewAtWorkInItsFolder(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	for _, preset := range bothPresets {
		t.Run(preset, func(t *testing.T) {
			t.Parallel()
			dir := newUndoShop(t, "false")
			var atWork time.Time
			run := newUndoShopRun(t, dir, func() bool { return true }, func(InitialExecRequest) error {
				atWork = time.Now()
				putFile(t, dir, "src/new.js", "new")
				return nil
			})
			rev, _, err := ComputeWorktreeRevision(ctx, dir)
			require.NoError(t, err)
			review := func() {
				_, err := run.st.AcquireHarnessRun(ctx, store.AcquireHarnessRunInput{SessionID: run.sessionID, RunID: "board-run", Stage: store.HarnessStageLint, Revision: rev})
				require.NoError(t, err)
			}
			before := readFolderFacts(t, dir)

			review()
			req := run.request(preset, dir)
			req.LeaseWaitTimeout = time.Second
			_, err = run.orch.StartUnifiedRun(ctx, req)
			require.NoError(t, err)
			run.wait(t)
			require.Equal(t, store.HarnessDAGNodeBlocked, run.node(t).Status, "reason=%s", run.node(t).BlockReason)
			require.Contains(t, run.node(t).BlockReason, ErrTaskFolderBusy.Error())
			require.True(t, atWork.IsZero())
			require.Equal(t, before, readFolderFacts(t, dir))

			ended := make(chan time.Time, 1)
			go func() {
				time.Sleep(1500 * time.Millisecond)
				ended <- time.Now()
				_, _ = run.st.ReleaseHarnessRunLock(ctx, run.sessionID, "board-run")
			}()
			run.startAgain(t, preset, dir)
			require.Equal(t, store.HarnessDAGNodeDone, run.node(t).Status, "reason=%s", run.node(t).BlockReason)
			require.True(t, atWork.After(<-ended), "the worker began while the review was still at work")
		})
	}
}

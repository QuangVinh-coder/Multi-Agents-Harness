package harnessloop

import (
	"context"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/aoagents/agent-orchestrator/backend/internal/packs"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// nextDaemonStart does what the daemon does at its next start before it looks for reviews to open, and returns the engine
// of that daemon.
func (r *undoShopRun) nextDaemonStart(t *testing.T) *StudioDAGBatchRunner {
	t.Helper()
	ctx := context.Background()
	next := &Coordinator{Store: r.st, ConfirmRunStoppedFn: func(context.Context, store.HarnessReviewState) (bool, string) { return true, "" }}
	captured, err := next.CaptureStartupRuns(ctx)
	require.NoError(t, err)
	_, err = next.ReconcileCapturedRuns(ctx, captured)
	require.NoError(t, err)
	orch, err := next.NewStudioDAGOrchestrator()
	require.NoError(t, err)
	runner := &StudioDAGBatchRunner{Orchestrator: orch}
	_, err = runner.RecoverOnStartup(ctx)
	require.NoError(t, err)
	return runner
}

// opensAReviewItself reports whether the daemon would now start a review of the session with nobody asking for it.
func (r *undoShopRun) opensAReviewItself(t *testing.T) bool {
	t.Helper()
	pending, err := r.st.ListPendingGrantQADispatches(context.Background())
	require.NoError(t, err)
	for _, g := range pending {
		if g.SessionID == r.sessionID {
			return true
		}
	}
	return false
}

// leaveApprovalToTheRun takes the approval of the Grant back and lets the run approve it by itself: Zero-Touch does so for a
// Standard run, a Quick run always does.
func (r *undoShopRun) leaveApprovalToTheRun(t *testing.T) {
	t.Helper()
	ctx := context.Background()
	_, err := r.st.UpsertHarnessProjectPolicy(ctx, store.UpsertHarnessProjectPolicyInput{
		ProjectID: r.projectID, PackID: packs.PackIDGeneric,
		WorkspaceMode: store.HarnessWorkspaceModeInPlaceBranchLease, AutonomyMode: store.HarnessAutonomyZeroTouchDevLease,
	})
	require.NoError(t, err)
	r.saveGrant(t)
	require.Equal(t, store.HarnessGrantPending, r.grant(t).ApprovalStatus)
}

// saveGrant is the Owner saving the Grant's form in the inspector.
func (r *undoShopRun) saveGrant(t *testing.T) {
	t.Helper()
	_, err := r.st.UpsertHarnessGrant(context.Background(), store.UpsertHarnessGrantInput{
		SessionID: r.sessionID, Scope: undoShopScope, Role: "EXECUTOR", Model: "gpt-6.2-sol", OwnerOLID: "OL-V2-GATE", Phase: store.HarnessPhase2,
	})
	require.NoError(t, err)
}

// approveAnew is the Owner refusing the Grant, saving it, and approving it again.
func (r *undoShopRun) approveAnew(t *testing.T) {
	t.Helper()
	ctx := context.Background()
	_, err := r.st.RejectHarnessGrant(ctx, r.sessionID, "changed my mind")
	require.NoError(t, err)
	r.saveGrant(t)
	_, err = r.st.ApproveHarnessGrant(ctx, r.sessionID, "approved again")
	require.NoError(t, err)
}

func (r *undoShopRun) grant(t *testing.T) store.HarnessGrant {
	t.Helper()
	g, err := r.st.GetHarnessGrant(context.Background(), r.sessionID)
	require.NoError(t, err)
	return g
}

// breaksThePriceFile is the scripted turn of a worker whose task will be rejected.
func breaksThePriceFile(t *testing.T, dir string) {
	t.Helper()
	putFile(t, dir, "src/new.js", "new")
	putFile(t, dir, "src/price.js", "price by the AI")
}

// A run that approves the Grant of its own task has used the Grant's automatic review with that. If the review stayed open,
// the next start of the app would open it: the worker of an undone task would work with nobody asking, and the files that
// the Owner has just restored would be checked, rejected, and taken away again.
func TestARunThatApprovesTheGrantItself_LeavesNoReviewForTheNextStart(t *testing.T) {
	t.Parallel()
	for _, preset := range bothPresets {
		t.Run(preset+"/rejected", func(t *testing.T) {
			t.Parallel()
			dir := newUndoShop(t, "false")
			run := newUndoShopRun(t, dir, func() bool { return false }, func(InitialExecRequest) error {
				breaksThePriceFile(t, dir)
				return nil
			})
			run.leaveApprovalToTheRun(t)
			run.start(t, preset, dir)
			require.Equal(t, StudioDAGNodeStatusQuarantined, run.node(t).Status, "reason=%s", run.node(t).BlockReason)
			require.Equal(t, store.HarnessGrantRunning, run.grant(t).ApprovalStatus, "the run approved the Grant")
			run.requireAQuietNextStart(t, dir, TaskStateUndone)
			_, err := run.restore()
			require.NoError(t, err)
			run.requireAQuietNextStart(t, dir, TaskStateRestored)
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
			run.leaveApprovalToTheRun(t)
			_, err := run.orch.StartUnifiedRun(context.Background(), run.request(preset, dir))
			require.NoError(t, err)
			<-atWork
			require.False(t, run.opensAReviewItself(t), "the approval itself uses the review up: the daemon may die at any moment after it")
			files := readFolderFacts(t, dir)
			run.nextDaemonStart(t)
			require.False(t, run.opensAReviewItself(t), "the task still belongs to the run, which only the Owner continues")
			require.Equal(t, files, readFolderFacts(t, dir))
			close(goOn)
			run.wait(t)
		})
	}
}

// requireAQuietNextStart restarts the daemon and expects the same card, the same files, and nothing that begins by itself.
func (r *undoShopRun) requireAQuietNextStart(t *testing.T, dir, state string) {
	t.Helper()
	card, files := r.undos(t), readFolderFacts(t, dir)
	require.Len(t, card, 1)
	require.Equal(t, state, card[0].State)
	next := r.nextDaemonStart(t)
	require.False(t, r.opensAReviewItself(t), "the daemon would start on the task by itself")
	after, err := next.ListTaskUndos(context.Background(), r.projectID, r.batchID)
	require.NoError(t, err)
	require.Equal(t, card, after)
	require.Equal(t, files, readFolderFacts(t, dir))
}

// A Quick run approves all its tasks at once. One that it did not reach before the stop shares the folder with the task that
// was undone, so it must not begin by itself either.
func TestAQuickRunStoppedEarly_LeavesNoReviewOfTheTasksItApproved(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	dir := newUndoShop(t, "false")
	var run *undoShopRun
	run = newUndoShopRun(t, dir, func() bool { return false }, func(InitialExecRequest) error {
		breaksThePriceFile(t, dir)
		_, err := run.orch.StopBatchRun(ctx, run.projectID, run.batchID)
		return err
	})
	run.leaveApprovalToTheRun(t)
	second := *run
	second.sessionID = createV2SessionWithGrant(t, run.st, run.projectID, "Second task", "dev", dir, undoShopScope, "", false).ID
	second.saveGrant(t)
	require.Equal(t, store.HarnessGrantPending, second.grant(t).ApprovalStatus)

	req := run.request(store.HarnessUnifiedPresetQuick, dir)
	req.SessionIDs = append(req.SessionIDs, second.sessionID)
	_, err := run.orch.StartUnifiedRun(ctx, req)
	require.NoError(t, err)
	run.wait(t)
	require.NotEqual(t, store.HarnessDAGNodeDone, second.node(t).Status)
	require.Equal(t, store.HarnessGrantApproved, second.grant(t).ApprovalStatus, "the run approved the second task and never began it")

	files := readFolderFacts(t, dir)
	run.nextDaemonStart(t)
	require.False(t, run.opensAReviewItself(t))
	require.False(t, second.opensAReviewItself(t))
	require.Equal(t, files, readFolderFacts(t, dir))
}

// Whoever approves the Grant while the task is at work, the run does the review. Afterwards nothing is left over, with and
// without an undo at the end.
func TestAGrantApprovedWhileItsTaskIsAtWork_LeavesNoReview(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		preset string
		undo   bool
		want   string
	}{
		{store.HarnessUnifiedPresetStandard, true, StudioDAGNodeStatusQuarantined},
		{store.HarnessUnifiedPresetQuick, false, store.HarnessDAGNodeBlocked},
	} {
		t.Run(tc.preset+"/"+tc.want, func(t *testing.T) {
			t.Parallel()
			dir := newUndoShop(t, "false")
			var run *undoShopRun
			run = newUndoShopRun(t, dir, func() bool { return false }, func(InitialExecRequest) error {
				breaksThePriceFile(t, dir)
				run.approveAnew(t)
				return nil
			})
			run.quarantine = tc.undo
			run.start(t, tc.preset, dir)
			require.Equal(t, tc.want, run.node(t).Status, "reason=%s", run.node(t).BlockReason)
			run.nextDaemonStart(t)
			require.False(t, run.opensAReviewItself(t))
		})
	}
}

// An older version could leave the review of a run's own approval open. Its undone and restored tasks are still in the
// folder of the Owner, so the start after an update must not work on them.
func TestAReviewFromBeforeTheUndo_IsDroppedAtTheNextStart(t *testing.T) {
	t.Parallel()
	dir := newUndoShop(t, "false")
	run := rejectedShopRun(t, store.HarnessUnifiedPresetStandard, dir)
	run.openTheReviewAgain(t)
	run.requireAQuietNextStart(t, dir, TaskStateUndone)
	_, err := run.restore()
	require.NoError(t, err)
	run.openTheReviewAgain(t)
	run.requireAQuietNextStart(t, dir, TaskStateRestored)
}

// openTheReviewAgain brings the store into the state in which an older version left it: the review of the Grant is open
// although the run has done it. Checks that were cut off do the same.
func (r *undoShopRun) openTheReviewAgain(t *testing.T) {
	t.Helper()
	ctx := context.Background()
	_, err := r.st.AcquireHarnessRun(ctx, store.AcquireHarnessRunInput{SessionID: r.sessionID, RunID: uuid.NewString(), Stage: store.HarnessStageLint, Revision: "rev"})
	require.NoError(t, err)
	next := &Coordinator{Store: r.st, ConfirmRunStoppedFn: func(context.Context, store.HarnessReviewState) (bool, string) { return true, "" }}
	captured, err := next.CaptureStartupRuns(ctx)
	require.NoError(t, err)
	_, err = next.ReconcileCapturedRuns(ctx, captured)
	require.NoError(t, err)
	require.True(t, r.opensAReviewItself(t), "the sample must be the broken state")
}

// The counter-sample: an approval that belongs to no run keeps its one automatic review, also over a restart of the daemon,
// after checks that were cut off, and after an undo that came before the approval.
func TestAGrantApprovedOutsideARun_KeepsItsReviewOverARestart(t *testing.T) {
	t.Parallel()
	t.Run("never run", func(t *testing.T) {
		t.Parallel()
		run := newUndoShopRun(t, newUndoShop(t, "false"), func() bool { return true }, nil)
		run.nextDaemonStart(t)
		require.True(t, run.opensAReviewItself(t))
	})
	t.Run("its checks were cut off", func(t *testing.T) {
		t.Parallel()
		run := newUndoShopRun(t, newUndoShop(t, "false"), func() bool { return true }, nil)
		run.openTheReviewAgain(t)
		run.nextDaemonStart(t)
		require.True(t, run.opensAReviewItself(t))
	})
	t.Run("approved after the undo", func(t *testing.T) {
		t.Parallel()
		run := rejectedShopRun(t, store.HarnessUnifiedPresetStandard, newUndoShop(t, "false"))
		run.approveAnew(t)
		run.nextDaemonStart(t)
		require.True(t, run.opensAReviewItself(t))
	})
}

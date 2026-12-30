package harnessloop

import (
	"context"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

var everyPreset = []string{store.HarnessUnifiedPresetQuick, store.HarnessUnifiedPresetStandard, store.HarnessUnifiedPresetFullStudio}

// toldShopRun runs one rejected task and keeps what every message to the worker says about an earlier attempt.
func toldShopRun(t *testing.T, preset, dir string, passes func() bool) (undoShopRun, *[]*UndoneAttempt) {
	t.Helper()
	told := &[]*UndoneAttempt{}
	run := newUndoShopRun(t, dir, passes, func(req InitialExecRequest) error {
		*told = append(*told, toldToTheWorker(req))
		putFile(t, dir, "src/new.js", "new")
		putFile(t, dir, "src/price.js", "price by the AI")
		dropPath(t, dir, "src/coupon.js")
		return nil
	})
	run.start(t, preset, dir)
	require.Equal(t, StudioDAGNodeStatusQuarantined, run.node(t).Status, "reason=%s", run.node(t).BlockReason)
	return *run, told
}

var takenBackInTheShop = &UndoneAttempt{Removed: []string{"src/new.js"}, PutBack: []string{"src/coupon.js", "src/price.js"}}

// N1 to N3: the first start says nothing about an undo. The next one, by a run or by a review start, names the files that the
// undo removed and put back. After a Restore the worker is not called at all.
func TestNotice_TheWorkerIsToldWhatWasTakenBack(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	for _, preset := range everyPreset {
		for _, way := range []string{"started again", "review start"} {
			t.Run(preset+"/"+way, func(t *testing.T) {
				t.Parallel()
				dir := newUndoShop(t, "false")
				run, told := toldShopRun(t, preset, dir, func() bool { return false })
				require.Equal(t, []*UndoneAttempt{nil}, *told, "a first start has no earlier attempt")

				again := func() {
					if way == "started again" {
						run.startAgain(t, preset, dir)
						return
					}
					_, err := run.startReview(ctx, preset, dir, "sess-orchestrator")
					require.NoError(t, err)
				}
				again()
				require.Len(t, *told, 2)
				require.Equal(t, takenBackInTheShop, (*told)[1])

				_, err := run.restore()
				require.NoError(t, err)
				again()
				require.Len(t, *told, 2, "after a Restore the checks come at once")
			})
		}
	}
}

// N2: the daemon dies while the worker is at the task again. The next daemon finds the undo behind the half turn and tells
// the worker once more.
func TestNotice_SurvivesADaemonRestartInTheMiddleOfTheTurn(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	for _, preset := range everyPreset {
		t.Run(preset, func(t *testing.T) {
			t.Parallel()
			dir := newUndoShop(t, "false")
			run, told := toldShopRun(t, preset, dir, func() bool { return false })

			// The next start begins, and the daemon dies in the middle of the worker's turn: its record says "running" and
			// nobody holds the folder any more.
			snaps := run.snapshots(t)
			task, err := snaps.enterFolder(ctx, dir, nil, 0)
			require.NoError(t, err)
			require.NoError(t, task.begin(ctx, taskStart{
				projectID: run.projectID, sessionID: run.sessionID, batchID: run.batchID, nodeID: run.nodeID,
				spec: folderSpec{Scope: ParseAllowedFiles(undoShopScope)},
			}))
			putFile(t, dir, "src/half.js", "half a turn")
			afterRestart(snaps)
			require.Empty(t, run.undos(t))

			_, err = run.startReview(ctx, preset, dir, "sess-orchestrator")
			require.NoError(t, err)
			require.Len(t, *told, 2, "an unfinished turn is no turn: the worker comes first again")
			require.Equal(t, takenBackInTheShop, (*told)[1])
			require.NoFileExists(t, dir+"/src/half.js", "the undo goes back to the start of the interrupted turn")
		})
	}
}

// N3: a task that was blocked and never undone is started again without a word about an undo.
func TestNotice_NothingWithoutAnUndo(t *testing.T) {
	t.Parallel()
	for _, preset := range bothPresets {
		t.Run(preset, func(t *testing.T) {
			t.Parallel()
			dir := newUndoShop(t, "false")
			var told []*UndoneAttempt
			fail := true
			run := newUndoShopRun(t, dir, func() bool { return true }, func(req InitialExecRequest) error {
				told = append(told, toldToTheWorker(req))
				putFile(t, dir, "src/new.js", "new")
				if fail {
					return context.DeadlineExceeded
				}
				return nil
			})
			run.quarantine = false
			run.start(t, preset, dir)
			require.Equal(t, store.HarnessDAGNodeBlocked, run.node(t).Status)
			fail = false
			before := len(told)
			run.startAgain(t, preset, dir)
			require.Greater(t, len(told), before)
			for i, attempt := range told {
				require.Nil(t, attempt, "message %d", i)
			}
		})
	}
}

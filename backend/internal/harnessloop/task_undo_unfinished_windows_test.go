package harnessloop

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
	"golang.org/x/sys/windows"

	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// lockedShopRun rejects a task while another program holds src/price.js open, so that its undo stays unfinished.
func lockedShopRun(t *testing.T, preset, dir string, passes func() bool) (undoShopRun, *eventLog, func()) {
	t.Helper()
	log := &eventLog{}
	var release func()
	run := newUndoShopRun(t, dir, func() bool {
		log.add("check")
		if release == nil {
			release = holdOpen(t, filepath.Join(dir, "src", "price.js"), windows.FILE_SHARE_READ)
		}
		return passes()
	}, func(InitialExecRequest) error {
		log.add("worker")
		putFile(t, dir, "src/new.js", "new")
		putFile(t, dir, "src/price.js", "price by the AI")
		return nil
	})
	run.watchReviewers(log)
	run.snapshots(t).LockedFileWait = 300 * time.Millisecond
	run.start(t, preset, dir)
	require.Equal(t, store.HarnessDAGNodeBlocked, run.node(t).Status, "reason=%s", run.node(t).BlockReason)
	log.take()
	return *run, log, release
}

// W6, B6 and the locked file of B5: while the undo is unfinished a review start checks nothing and names the file. After the
// file is free, the next start finishes the undo first and gives the task to the worker.
func TestReviewStart_AnUnfinishedUndoIsFinishedFirst(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	for _, preset := range bothPresets {
		t.Run(preset, func(t *testing.T) {
			t.Parallel()
			dir := newUndoShop(t, "false")
			pass := false
			run, log, release := lockedShopRun(t, preset, dir, func() bool { return pass })

			list := run.undos(t)
			require.Len(t, list, 1)
			require.Equal(t, TaskStateUndoUnfinished, list[0].State)
			require.Equal(t, []string{"src/price.js"}, list[0].FilesUnfinished)
			require.Equal(t, []string{"src/new.js"}, list[0].FilesRemoved)
			require.False(t, list[0].CanRestore)

			pass = true
			for who, askedBy := range everyAsker {
				snap, err := run.startReview(ctx, preset, dir, askedBy)
				require.ErrorIs(t, err, ErrTaskUndoUnfinished, who)
				var locked *TaskFilesLockedError
				require.ErrorAs(t, err, &locked, who)
				require.Equal(t, []string{"src/price.js"}, locked.Files)
				require.ErrorContains(t, err, "src/price.js")
				require.Empty(t, log.take(), "%s: the half undone folder must not be checked", who)
				require.NotEqual(t, store.HarnessReviewStatusQAPass, snap.State.ReviewStatus)
			}
			_, err := run.startReview(ctx, preset, dir, run.sessionID)
			require.ErrorIs(t, err, ErrTaskUndoUnfinished, "the worker itself hears the same reason")
			require.Empty(t, log.take())

			release()
			_, err = run.startReview(ctx, preset, dir, "sess-orchestrator")
			require.NoError(t, err)
			require.Equal(t, "worker", log.take()[0])
			require.Equal(t, store.HarnessDAGNodeDone, run.node(t).Status, "reason=%s", run.node(t).BlockReason)
			require.Empty(t, run.undos(t))
		})
	}
}

// W6 for a Restore, and B7 for a Restore that needs a second try: one line in the trace, and only when it is done.
func TestReviewStart_AnUnfinishedRestoreIsFinishedFirst(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	for _, byStart := range []bool{true, false} {
		name := "finished by the next start"
		if !byStart {
			name = "finished by pressing again"
		}
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			preset := store.HarnessUnifiedPresetQuick
			dir := newUndoShop(t, "false")
			pass := false
			run, log := watchedShopRun(t, preset, dir, func() bool { return pass })
			run.snapshots(t).LockedFileWait = 300 * time.Millisecond
			release := holdOpen(t, filepath.Join(dir, "src", "price.js"), windows.FILE_SHARE_READ)
			_, err := run.restore()
			require.ErrorIs(t, err, ErrTaskRestoreUnfinished)
			var locked *TaskFilesLockedError
			require.ErrorAs(t, err, &locked)
			require.Equal(t, []string{"src/price.js"}, locked.Files)
			list := run.undos(t)
			require.Len(t, list, 1)
			require.Equal(t, TaskStateRestoreUnfinished, list[0].State)
			require.Equal(t, []string{"src/price.js"}, list[0].FilesUnfinished)
			require.True(t, list[0].CanRestore, "pressing again goes on")
			require.Empty(t, run.restoreTraces(t))

			log.take()
			_, err = run.startReview(ctx, preset, dir, "sess-orchestrator")
			require.ErrorIs(t, err, ErrTaskRestoreUnfinished)
			require.Empty(t, log.take())
			release()

			pass = true
			if byStart {
				_, err = run.startReview(ctx, preset, dir, "sess-orchestrator")
				require.NoError(t, err)
				events := log.take()
				require.Zero(t, log.count(events, "worker"))
				require.Positive(t, log.count(events, "check"))
				require.Equal(t, store.HarnessDAGNodeDone, run.node(t).Status)
			} else {
				_, err = run.restore()
				require.NoError(t, err)
				require.Equal(t, TaskStateRestored, run.undos(t)[0].State)
			}
			traces := run.restoreTraces(t)
			require.Len(t, traces, 1)
			require.Equal(t, []string{"src/new.js", "src/price.js"}, payloadNames(t, traces[0].Payload, "filesPutBack"))
		})
	}
}

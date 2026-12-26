package harnessloop

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

func (r *undoShopRun) restoreTraces(t *testing.T) []store.HarnessBatchTrace {
	t.Helper()
	traces, err := r.st.ListHarnessBatchTraces(context.Background(), store.ListHarnessBatchTracesFilter{ProjectID: r.projectID, BatchID: r.batchID, StepKind: "TASK_RESTORED"})
	require.NoError(t, err)
	return traces
}

// B1, B2 and O1: the lists are the difference on disk, a changed secret file among them, and they follow what happens next.
func TestTaskUndos_FollowTheTask(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	for _, preset := range bothPresets {
		t.Run(preset, func(t *testing.T) {
			t.Parallel()
			dir := newUndoShop(t, "false")
			before := readFolderFacts(t, dir)
			run := runUndoShopTask(t, preset, dir, func() bool { return false }, func(InitialExecRequest) error {
				putFile(t, dir, "src/new.js", "new")
				putFile(t, dir, "src/price.js", "price by the AI")
				dropPath(t, dir, "src/coupon.js")
				putFile(t, dir, ".env", "FAKE=changed by the AI")
				putFile(t, dir, "src/server.pem", "a new file with a secret's name")
				return nil
			})
			after := readFolderFacts(t, dir)
			gone, wrong, left := diffFiles(before.files, after.files)
			require.Empty(t, gone)

			list := run.undos(t)
			require.Len(t, list, 1)
			got := list[0]
			require.Equal(t, TaskStateUndone, got.State)
			require.Equal(t, []string{"src/new.js"}, got.FilesRemoved)
			require.Equal(t, []string{"src/coupon.js", "src/price.js"}, got.FilesPutBack)
			require.Equal(t, wrong, got.FilesNotPutBack, "what still differs on disk is named")
			require.Equal(t, left, got.FilesLeft)
			require.Empty(t, got.FilesUnfinished)
			require.True(t, got.CanRestore)
			require.False(t, got.CopiesExpired)
			require.Contains(t, got.Reason, "violate grant allowed files: .env", "why it was rejected")
			require.Equal(t, run.nodeID, got.NodeID)
			require.Equal(t, run.batchID, got.BatchID)
			require.Equal(t, run.sessionID, got.SessionID)
			require.Equal(t, run.node(t).Title, got.Title)

			// The same after a restart of the daemon, and for a reader who names no run.
			taskSnapshotsByDir.Delete(foldName(run.snapshots(t).Dir))
			require.Equal(t, list, run.undos(t))
			everywhere, err := run.orch.runner().ListTaskUndos(ctx, run.projectID, "")
			require.NoError(t, err)
			require.Equal(t, list, everywhere)
			other, err := run.orch.runner().ListTaskUndos(ctx, "another-project", "")
			require.NoError(t, err)
			require.Empty(t, other)
			other, err = run.orch.runner().ListTaskUndos(ctx, run.projectID, "another-batch")
			require.NoError(t, err)
			require.Empty(t, other)

			_, err = run.restore()
			require.NoError(t, err)
			list = run.undos(t)
			require.Len(t, list, 1)
			require.Equal(t, TaskStateRestored, list[0].State)
			require.False(t, list[0].CanRestore)
			require.Equal(t, []string{"src/new.js", "src/price.js"}, list[0].FilesPutBack, "the rejected version is back")
			require.Equal(t, []string{"src/coupon.js"}, list[0].FilesRemoved)
			require.Equal(t, wrong, list[0].FilesNotPutBack)
		})
	}
}

// B2: a new start of the same task settles the old undo, in the same run and in another one.
func TestTaskUndos_ANewStartReplacesThem(t *testing.T) {
	t.Parallel()
	for _, preset := range bothPresets {
		t.Run(preset, func(t *testing.T) {
			t.Parallel()
			dir := newUndoShop(t, "false")
			pass := false
			run := runUndoShopTask(t, preset, dir, func() bool { return pass }, func(InitialExecRequest) error {
				putFile(t, dir, "src/new.js", "new")
				return nil
			})
			first := run.batchID
			require.Len(t, run.undos(t), 1)
			pass = true
			run.startAgain(t, preset, dir)
			require.Equal(t, store.HarnessDAGNodeDone, run.node(t).Status)
			require.Empty(t, run.undos(t))
			run.batchID = first
			require.Empty(t, run.undos(t), "the older run must not offer to restore a task that has passed since")
		})
	}
}

// B1: a task that passed, one that was blocked and not undone, and a session that never ran are no news about an undo.
func TestTaskUndos_NothingWithoutAnUndo(t *testing.T) {
	t.Parallel()
	for name, passes := range map[string]bool{"passed": true, "blocked, not undone": false} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			dir := newUndoShop(t, "false")
			run := newUndoShopRun(t, dir, func() bool { return passes }, func(InitialExecRequest) error {
				putFile(t, dir, "src/new.js", "new")
				return nil
			})
			require.Empty(t, run.undos(t), "nothing has run yet")
			run.quarantine = false
			run.start(t, store.HarnessUnifiedPresetQuick, dir)
			require.NotEqual(t, StudioDAGNodeStatusQuarantined, run.node(t).Status)
			require.Empty(t, run.undos(t))
		})
	}
}

// B2 after 14 days: the clean-up has removed the copies. The lists come from the trace, and nothing can be restored.
func TestTaskUndos_AfterFourteenDaysTheTraceStillKnows(t *testing.T) {
	t.Parallel()
	for _, preset := range bothPresets {
		t.Run(preset, func(t *testing.T) {
			t.Parallel()
			ctx := context.Background()
			dir := newUndoShop(t, "false")
			run, log := watchedShopRun(t, preset, dir, func() bool { return false })
			before := run.undos(t)
			snaps := run.snapshots(t)
			snaps.Now = func() time.Time { return time.Now().UTC().Add(15 * 24 * time.Hour) }
			require.NoError(t, snaps.CleanUp())

			list := run.undos(t)
			require.Len(t, list, 1, "the card must not claim that nothing happened")
			require.Equal(t, TaskStateUndone, list[0].State)
			require.False(t, list[0].CanRestore)
			require.True(t, list[0].CopiesExpired)
			require.Equal(t, before[0].FilesRemoved, list[0].FilesRemoved)
			require.Equal(t, before[0].FilesPutBack, list[0].FilesPutBack)
			require.Equal(t, before[0].Title, list[0].Title)
			require.NotEmpty(t, list[0].Reason)
			_, err := run.restore()
			require.ErrorIs(t, err, ErrTaskSnapshotMissing)

			log.take()
			_, err = run.startReview(ctx, preset, dir, "sess-orchestrator")
			require.NoError(t, err)
			require.Equal(t, "worker", log.take()[0], "the task is still undone, so the base is not checked")
		})
	}
}

// Names and reasons leave the daemon masked, like the trace.
func TestTaskUndos_AreMaskedLikeTheTrace(t *testing.T) {
	t.Parallel()
	const fakeSecret = "ghp_1a2b3c4d5e"
	dir := newUndoShop(t, "false")
	run := newUndoShopRun(t, dir, func() bool { return false }, func(InitialExecRequest) error {
		putFile(t, dir, "src/new.js", "new")
		return nil
	})
	run.orch.Coordinator.RunLintFn = func(context.Context, string, string, string, time.Duration, func(int)) (LintTestResult, error) {
		return LintTestResult{Passed: false, Output: "failed with authorization: token " + fakeSecret, Digest: "scripted"}, nil
	}
	run.start(t, store.HarnessUnifiedPresetQuick, dir)
	list := run.undos(t)
	require.Len(t, list, 1)
	require.NotContains(t, list[0].Reason, fakeSecret)
	require.Contains(t, list[0].Reason, "failed with authorization", "only the secret is masked")
}

// B7: a Restore leaves one line with its files; a refused one leaves none.
func TestRestore_LeavesOneLineInTheTrace(t *testing.T) {
	t.Parallel()
	for _, preset := range bothPresets {
		t.Run(preset, func(t *testing.T) {
			t.Parallel()
			dir := newUndoShop(t, "false")
			run := rejectedShopRun(t, preset, dir)
			putFile(t, dir, "src/price.js", "edited by the Owner")
			_, err := run.restore()
			require.Error(t, err)
			require.Empty(t, run.restoreTraces(t))

			putFile(t, dir, "src/price.js", "price v2, not committed\n")
			_, err = run.restore()
			require.NoError(t, err)
			_, err = run.restore()
			require.ErrorIs(t, err, ErrTaskNotUndone)
			traces := run.restoreTraces(t)
			require.Len(t, traces, 1)
			require.Equal(t, run.nodeID, traces[0].NodeID)
			require.Equal(t, run.sessionID, traces[0].SessionID)
			require.Equal(t, []string{"src/new.js", "src/price.js"}, payloadNames(t, traces[0].Payload, "filesPutBack"))
			require.Equal(t, []string{"src/coupon.js"}, payloadNames(t, traces[0].Payload, "filesRemoved"))
			require.False(t, strings.Contains(traces[0].PayloadJSON, "price by the AI"), "names only")
		})
	}
}

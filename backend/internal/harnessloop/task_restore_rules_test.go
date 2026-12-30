package harnessloop

import (
	"context"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

func (r *undoShopRun) restore() (TaskRestoreReport, error) {
	return r.orch.runner().RestoreTask(context.Background(), r.projectID, r.batchID, r.nodeID)
}

func (r *undoShopRun) snapshots(t *testing.T) *TaskSnapshots {
	t.Helper()
	snaps, err := TaskSnapshotsForStore(context.Background(), r.st)
	require.NoError(t, err)
	return snaps
}

// afterRestart opens the same stored snapshots the way a new daemon does.
func afterRestart(snaps *TaskSnapshots) *TaskSnapshots {
	taskSnapshotsByDir.Delete(foldName(snaps.Dir))
	return OpenTaskSnapshots(snaps.Dir)
}

func rejectedShopRun(t *testing.T, preset, dir string) undoShopRun {
	t.Helper()
	run := runUndoShopTask(t, preset, dir, func() bool { return false }, func(InitialExecRequest) error {
		putFile(t, dir, "src/new.js", "new")
		putFile(t, dir, "src/price.js", "price by the AI")
		dropPath(t, dir, "src/coupon.js")
		return nil
	})
	require.Equal(t, StudioDAGNodeStatusQuarantined, run.node(t).Status)
	return run
}

// U5: a file that changed after the undo stops the whole restore and is named.
func TestRestore_RefusesAndNamesAChangedFile(t *testing.T) {
	t.Parallel()
	dir := newUndoShop(t, "false")
	run := rejectedShopRun(t, store.HarnessUnifiedPresetQuick, dir)
	for _, change := range []struct {
		what, name string
		do, back   func()
	}{
		{"edited", "src/price.js", func() { putFile(t, dir, "src/price.js", "edited by the Owner") }, func() { putFile(t, dir, "src/price.js", "price v2, not committed\n") }},
		{"deleted", "src/coupon.js", func() { dropPath(t, dir, "src/coupon.js") }, func() { putFile(t, dir, "src/coupon.js", "coupon, not committed\n") }},
		{"created", "src/new.js", func() { putFile(t, dir, "src/new.js", "made by the Owner") }, func() { dropPath(t, dir, "src/new.js") }},
	} {
		change.do()
		before := readFolderFacts(t, dir)
		_, err := run.restore()
		var conflict *RestoreConflictError
		require.ErrorAs(t, err, &conflict, change.what)
		require.Equal(t, []string{change.name}, conflict.Files, change.what)
		require.Equal(t, before, readFolderFacts(t, dir), "a refused restore must not write anything")
		change.back()
	}
	putFile(t, dir, "src/lf.txt", "the task never touched this one")
	report, err := run.restore()
	require.NoError(t, err)
	require.Equal(t, TaskRestoreReport{PutBack: []string{"src/new.js", "src/price.js"}, Removed: []string{"src/coupon.js"}}, sortedReport(report))
	files := readFolderFacts(t, dir).files
	require.Equal(t, "price by the AI", files["src/price.js"])
	require.Equal(t, "the task never touched this one", files["src/lf.txt"])

	_, err = run.restore()
	require.ErrorIs(t, err, ErrTaskNotUndone, "it stands already")
}

func sortedReport(r TaskRestoreReport) TaskRestoreReport {
	u := TaskUndoReport{Removed: r.PutBack}
	return TaskRestoreReport{PutBack: u.touched(), Removed: r.Removed}
}

// U5: nothing is restored while a run is active in the folder.
func TestRestore_RefusesWhileARunIsActiveInTheFolder(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	dir := newUndoShop(t, "false")
	run := rejectedShopRun(t, store.HarnessUnifiedPresetQuick, dir)
	before := readFolderFacts(t, dir)
	refused := func(why string) {
		t.Helper()
		_, err := run.restore()
		require.ErrorIs(t, err, ErrTaskFolderBusy, why)
		require.Equal(t, before, readFolderFacts(t, dir), why)
	}

	for _, status := range []string{store.HarnessUnifiedStatusRunning, store.HarnessUnifiedStatusAwaitingStepApproval} {
		_, err := run.st.UpsertHarnessUnifiedRun(ctx, store.UpsertHarnessUnifiedRunInput{
			BatchID: "other-" + strings.ToLower(status), ProjectID: run.projectID, Preset: store.HarnessUnifiedPresetStandard, RunMode: store.HarnessUnifiedRunModeStep, Status: status,
		})
		require.NoError(t, err)
		refused(status)
		done := store.HarnessUnifiedStatusCompleted
		_, err = run.st.UpdateHarnessUnifiedRunState(ctx, store.UpdateHarnessUnifiedRunStateInput{BatchID: "other-" + strings.ToLower(status), Status: &done})
		require.NoError(t, err)
	}

	rev, _, err := ComputeWorktreeRevision(ctx, dir)
	require.NoError(t, err)
	_, err = run.st.AcquireHarnessRun(ctx, store.AcquireHarnessRunInput{SessionID: run.sessionID, RunID: "board-run", Stage: store.HarnessStageLint, Revision: rev})
	require.NoError(t, err)
	refused("a review of the session")
	_, err = run.st.ReleaseHarnessRunLock(ctx, run.sessionID, "board-run")
	require.NoError(t, err)

	folder, err := canonicalFolder(dir)
	require.NoError(t, err)
	unlock, ok := run.snapshots(t).tryLockFolder(folder)
	require.True(t, ok)
	refused("a task at work")
	unlock()

	_, err = run.restore()
	require.NoError(t, err)
}

// C2: a restored task goes straight to the checks. U8: its first snapshot counts again.
func TestRestoredTask_GoesStraightToTheChecks(t *testing.T) {
	t.Parallel()
	for _, preset := range bothPresets {
		for _, accepted := range []bool{true, false} {
			name := preset + "/accepted"
			if !accepted {
				name = preset + "/rejected again"
			}
			t.Run(name, func(t *testing.T) {
				t.Parallel()
				dir := newUndoShop(t, "false")
				before := readFolderFacts(t, dir)
				var accept atomic.Bool
				var turns, checks atomic.Int32
				run := runUndoShopTask(t, preset, dir, func() bool { checks.Add(1); return accept.Load() }, func(InitialExecRequest) error {
					turns.Add(1)
					putFile(t, dir, "src/new.js", "new")
					putFile(t, dir, "src/price.js", "price by the AI")
					return nil
				})
				_, err := run.restore()
				require.NoError(t, err)
				accept.Store(accepted)
				checks.Store(0)
				run.startAgain(t, preset, dir)
				require.EqualValues(t, 1, turns.Load(), "the worker must not be asked again")
				require.Positive(t, checks.Load())
				after := readFolderFacts(t, dir)
				if accepted {
					require.Equal(t, store.HarnessDAGNodeDone, run.node(t).Status, "reason=%s", run.node(t).BlockReason)
					require.Equal(t, "price by the AI", after.files["src/price.js"])
					require.Equal(t, "new", after.files["src/new.js"])
					require.Equal(t, before.head+before.refs+before.index, after.head+after.refs+after.index)
					return
				}
				require.Equal(t, StudioDAGNodeStatusQuarantined, run.node(t).Status, "reason=%s", run.node(t).BlockReason)
				require.Equal(t, before, after, "undone a second time")
			})
		}
	}
}

// E3 with U4: the undo of the second task goes back to what the accepted first one left, not further.
func TestUndoOfTheSecondTask_KeepsTheAcceptedFirstOne(t *testing.T) {
	t.Parallel()
	for _, preset := range bothPresets {
		t.Run(preset, func(t *testing.T) {
			t.Parallel()
			dir := newUndoShop(t, "false")
			before := readFolderFacts(t, dir)
			var turns atomic.Int32
			run := runUndoShopTask(t, preset, dir, func() bool { return turns.Load() == 1 }, func(InitialExecRequest) error {
				if turns.Add(1) == 1 {
					putFile(t, dir, "src/first.js", "first")
					putFile(t, dir, "src/price.js", "price by the first task")
					return nil
				}
				putFile(t, dir, "src/first.js", "broken by the second task")
				putFile(t, dir, "src/second.js", "second")
				return nil
			})
			require.Equal(t, store.HarnessDAGNodeDone, run.node(t).Status, "reason=%s", run.node(t).BlockReason)
			accepted := readFolderFacts(t, dir)

			// The same session gets its next task.
			run.batchID = "batch-undo-2"
			require.NoError(t, run.st.SetHarnessWorkerTurnDone(context.Background(), run.sessionID, false))
			_, err := run.st.MarkStale(context.Background(), run.sessionID, "", "next task")
			require.NoError(t, err)
			run.start(t, preset, dir)
			require.EqualValues(t, 2, turns.Load())
			require.Equal(t, StudioDAGNodeStatusQuarantined, run.node(t).Status, "reason=%s", run.node(t).BlockReason)
			after := readFolderFacts(t, dir)
			require.Equal(t, accepted.files, after.files)
			require.Equal(t, before.head+before.refs+before.index, after.head+after.refs+after.index)
		})
	}
}

// U3: a file that is too large to keep stops the task before it begins, and is named.
func TestSnapshotLimits_StopTheTaskAndNameTheFile(t *testing.T) {
	t.Parallel()
	for _, preset := range bothPresets {
		for _, tc := range []struct {
			name, big        string
			perFile, inTotal int64
			starts           bool
		}{
			{name: "one file over the limit", big: "assets/big.bin", perFile: 1000, inTotal: 1 << 30},
			{name: "ignored file inside the scope", big: "ArtSource/big.blend", perFile: 1000, inTotal: 1 << 30},
			{name: "all files together", big: "assets/big.bin", perFile: 1 << 20, inTotal: 1000},
			{name: "file of a build folder", big: "node_modules/big.bin", perFile: 1000, inTotal: 2000, starts: true},
			{name: "ignored file outside the scope", big: "data/big.db", perFile: 1000, inTotal: 2000, starts: true},
		} {
			t.Run(preset+"/"+tc.name, func(t *testing.T) {
				t.Parallel()
				dir := newUndoShop(t, "false")
				putFile(t, dir, tc.big, strings.Repeat("x", 5000))
				before := readFolderFacts(t, dir)
				turns := 0
				run := newUndoShopRun(t, dir, func() bool { return false }, func(InitialExecRequest) error { turns++; return nil })
				snaps := run.snapshots(t)
				snaps.MaxFileBytes, snaps.MaxTotalBytes = tc.perFile, tc.inTotal
				run.start(t, preset, dir)
				node := run.node(t)
				if tc.starts {
					require.Equal(t, 1, turns, "reason=%s", node.BlockReason)
					return
				}
				require.Zero(t, turns, "the task must not begin")
				require.Equal(t, store.HarnessDAGNodeBlocked, node.Status)
				require.Contains(t, node.BlockReason, tc.big)
				require.Equal(t, before, readFolderFacts(t, dir))
			})
		}
	}
	require.Equal(t, int64(500)<<20, defaultSnapshotMaxFileBytes)
	require.Equal(t, int64(5)<<30, defaultSnapshotMaxTotalBytes)
}

// U2: secret files are listed by name and never copied, neither as they were nor as the AI left them; and no
// snapshot lies in the project.
func TestSnapshots_NeverHoldASecretAndNeverLieInTheProject(t *testing.T) {
	t.Parallel()
	const secret = "FAKE-SECRET-VALUE"
	names := []string{".env.local", "src/.dev.vars", "src/server.pem", "src/id.key", "src/cert.pfx", "src/mcp_config.json", "docs/.env.production"}
	for _, preset := range bothPresets {
		t.Run(preset, func(t *testing.T) {
			t.Parallel()
			dir := newUndoShop(t, "false")
			for _, name := range names[:4] {
				putFile(t, dir, name, secret+" older "+name)
			}
			runGit(t, dir, "add", "-f", "src/server.pem") // also when Git tracks it
			runGit(t, dir, "commit", "-m", "a secret by mistake")
			byAI := map[string]string{}
			run := runUndoShopTask(t, preset, dir, func() bool { return false }, func(InitialExecRequest) error {
				for _, name := range names {
					byAI[name] = secret + " by the AI " + name
					putFile(t, dir, name, byAI[name])
				}
				putFile(t, dir, "src/new.js", "new")
				return nil
			})
			after := readFolderFacts(t, dir)
			for name, body := range byAI {
				require.Equal(t, body, after.files[name], "without a copy nothing may be taken away")
			}
			require.NotContains(t, after.files, "src/new.js")
			traces := run.undoTraces(t)
			require.Len(t, traces, 1)
			require.ElementsMatch(t, names[:4], payloadNames(t, traces[0].Payload, "filesNotPutBack"))
			require.ElementsMatch(t, names[4:], payloadNames(t, traces[0].Payload, "filesLeft"))
			require.Contains(t, run.node(t).BlockReason, "src/server.pem", "the Owner is told")

			snaps := run.snapshots(t)
			project, err := canonicalFolder(dir)
			require.NoError(t, err)
			require.NotContains(t, foldName(snaps.Dir)+string(filepath.Separator), foldName(project)+string(filepath.Separator))
			files, listed := 0, 0
			require.NoError(t, filepath.WalkDir(snaps.Dir, func(path string, d fs.DirEntry, err error) error {
				if err != nil || d.IsDir() {
					return err
				}
				files++
				body, err := os.ReadFile(path)
				require.NotContains(t, string(body), secret, path)
				if strings.Contains(string(body), "src/server.pem") {
					listed++
				}
				return err
			}))
			require.Greater(t, files, 10)
			require.Positive(t, listed, "listed by name")
		})
	}
}

// U5: nothing is removed before the rejected version is safe.
func TestUndo_RemovesNothingItCouldNotStore(t *testing.T) {
	t.Parallel()
	dir := newUndoShop(t, "false")
	run := newUndoShopRun(t, dir, func() bool { return false }, func(InitialExecRequest) error { return nil })
	snaps := run.snapshots(t)
	snaps.LockedFileWait = 300 * time.Millisecond
	ctx := context.Background()
	task, err := snaps.enterFolder(ctx, dir, nil, 0)
	require.NoError(t, err)
	defer task.leave()
	require.NoError(t, task.begin(ctx, taskStart{batchID: "b", nodeID: "n"}))
	putFile(t, dir, "src/new.js", "new")
	putFile(t, dir, "src/price.js", "price by the AI")
	byAI := readFolderFacts(t, dir)

	objects := filepath.Join(snaps.Dir, "objects")
	require.NoError(t, os.Rename(objects, objects+"-away"))
	require.NoError(t, os.WriteFile(objects, []byte("the disk does not take any more"), 0o644))
	_, err = UndoNodeChanges(ctx, run.st, NodeRollbackRequest{WorkspaceRoot: dir, task: task})
	require.Error(t, err)
	require.Equal(t, byAI, readFolderFacts(t, dir), "nothing may go that was not stored")

	require.NoError(t, os.Remove(objects))
	require.NoError(t, os.Rename(objects+"-away", objects))
	report, err := UndoNodeChanges(ctx, run.st, NodeRollbackRequest{WorkspaceRoot: dir, task: task})
	require.NoError(t, err)
	require.Equal(t, []string{"src/new.js", "src/price.js"}, report.touched())
}

// Place 3 of the contract: on a protected branch nothing is touched and the task ends blocked.
func TestUndo_OnAProtectedBranchTouchesNothing(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	dir := newUndoShop(t, "false")
	runGit(t, dir, "branch", "-m", "dev", "main")
	run := newUndoShopRun(t, dir, func() bool { return false }, func(InitialExecRequest) error {
		putFile(t, dir, "src/new.js", "new")
		return nil
	})
	_, err := run.st.UpsertHarnessProjectPolicy(ctx, store.UpsertHarnessProjectPolicyInput{ProjectID: run.projectID, WorkspaceMode: store.HarnessWorkspaceModeWorktree})
	require.NoError(t, err)
	run.start(t, store.HarnessUnifiedPresetQuick, dir)
	node := run.node(t)
	require.Equal(t, store.HarnessDAGNodeBlocked, node.Status)
	require.Contains(t, node.BlockReason, "main")
	require.Equal(t, "new", readFolderFacts(t, dir).files["src/new.js"])
	_, err = run.restore()
	require.ErrorIs(t, err, store.ErrHarnessProtectedBranchLease)
}

func TestUndo_WithoutASnapshotRefuses(t *testing.T) {
	t.Parallel()
	dir := newUndoShop(t, "false")
	run := newUndoShopRun(t, dir, func() bool { return false }, func(InitialExecRequest) error { return nil })
	before := readFolderFacts(t, dir)
	_, err := UndoNodeChanges(context.Background(), run.st, NodeRollbackRequest{WorkspaceRoot: dir, BatchID: "b", NodeID: "n", BaseRevision: "HEAD", AllowedFilesScope: "src/**"})
	require.True(t, errors.Is(err, ErrTaskSnapshotMissing), "%v", err)
	require.Equal(t, before, readFolderFacts(t, dir), "never guessed from HEAD")
}

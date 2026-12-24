package harnessloop

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

// undoFolder is a sample shop with its own snapshot store, for tests of one undo without a run around it.
type undoFolder struct {
	t     *testing.T
	dir   string
	snaps *TaskSnapshots
}

func newUndoFolder(t *testing.T) *undoFolder {
	t.Helper()
	return &undoFolder{t: t, dir: newUndoShop(t, "false"), snaps: OpenTaskSnapshots(filepath.Join(t.TempDir(), taskSnapshotDirName))}
}

// begin starts a task in the folder; the caller lets it leave.
func (f *undoFolder) begin(node string) *folderTask {
	f.t.Helper()
	ctx := context.Background()
	task, err := f.snaps.enterFolder(ctx, f.dir, nil, 0)
	require.NoError(f.t, err)
	require.NoError(f.t, task.begin(ctx, taskStart{
		batchID: "batch", nodeID: node, spec: folderSpec{Scope: ParseAllowedFiles(undoShopScope), BuildGlobs: []string{"node_modules/**"}},
	}))
	return task
}

// work is a whole task that ends without being accepted.
func (f *undoFolder) work(node string, do func()) {
	f.t.Helper()
	task := f.begin(node)
	do()
	task.end(context.Background())
	task.leave()
}

func (f *undoFolder) undo(node string) (*TaskUndoReport, error) {
	return UndoNodeChanges(context.Background(), storeOf{f.snaps}, NodeRollbackRequest{WorkspaceRoot: f.dir, BatchID: "batch", NodeID: node})
}

// storeOf leads UndoNodeChanges to the snapshots of the test.
type storeOf struct{ snaps *TaskSnapshots }

func (s storeOf) HarnessDataDir(context.Context) (string, error) {
	return filepath.Dir(s.snaps.Dir), nil
}

func (f *undoFolder) latest(node string) *taskRecord {
	f.t.Helper()
	rec, _, err := f.snaps.findTask("", "batch", node)
	require.NoError(f.t, err)
	return rec
}

func (f *undoFolder) facts() folderFacts { return readFolderFacts(f.t, f.dir) }

func (f *undoFolder) restore(node string) error {
	_, _, err := f.snaps.restoreRecord(context.Background(), f.latest(node), nil)
	return err
}

// U7: the newest task is undone first; an older one underneath it stays until then.
func TestUndo_NewestFirst(t *testing.T) {
	t.Parallel()
	f := newUndoFolder(t)
	start := f.facts()
	f.work("a", func() { putFile(t, f.dir, "src/a.js", "a"); putFile(t, f.dir, "src/price.js", "price a") })
	afterA := f.facts()
	f.work("b", func() { putFile(t, f.dir, "src/b.js", "b"); putFile(t, f.dir, "src/price.js", "price b") })
	afterB := f.facts()

	_, err := f.undo("a")
	require.ErrorIs(t, err, ErrNewerTaskStands)
	require.ErrorContains(t, err, "b")
	require.Equal(t, afterB, f.facts(), "a refused undo must not touch anything")

	_, err = f.undo("b")
	require.NoError(t, err)
	require.Equal(t, afterA, f.facts())
	_, err = f.undo("a")
	require.NoError(t, err)
	require.Equal(t, start, f.facts())

	require.NoError(t, f.restore("a"))
	require.Equal(t, afterA, f.facts())
	require.NoError(t, f.restore("b"), "b touched only what a had left")
	require.Equal(t, afterB, f.facts())
}

// U8: a daemon that died in the middle of a turn goes on with the first snapshot, whatever the half turn had done.
func TestTaskAfterADaemonRestart_KeepsItsFirstSnapshot(t *testing.T) {
	t.Parallel()
	f := newUndoFolder(t)
	start := f.facts()
	task := f.begin("a")
	first := task.rec.Seq
	putFile(t, f.dir, "src/price.js", "half a turn")
	// The daemon dies: no end, no leave.
	f.snaps = afterRestart(f.snaps)
	again := f.begin("a")
	require.Equal(t, first, again.rec.Seq)
	putFile(t, f.dir, "src/more.js", "the rest")
	again.end(context.Background())
	again.leave()

	// Going on without a change in between keeps it as well, a change by somebody else does not.
	third := f.begin("a")
	require.Equal(t, first, third.rec.Seq)
	third.end(context.Background())
	third.leave()
	require.Len(t, mustRecords(f), 1)

	putFile(t, f.dir, "README.md", "by the Owner")
	byOwner := f.facts()
	fourth := f.begin("a")
	require.Greater(t, fourth.rec.Seq, first)
	putFile(t, f.dir, "README.md", "by the task")
	fourth.end(context.Background())
	fourth.leave()
	_, err := f.undo("a")
	require.NoError(t, err)
	require.Equal(t, byOwner, f.facts())
	require.NotEqual(t, start, byOwner)
}

func mustRecords(f *undoFolder) []*taskRecord {
	f.t.Helper()
	folder, err := canonicalFolder(f.dir)
	require.NoError(f.t, err)
	recs, err := f.snaps.records(folder)
	require.NoError(f.t, err)
	return recs
}

// U9: snapshot and rejected version survive a restart and are kept for 14 days, not longer.
func TestSnapshots_SurviveARestartAndAreKeptFourteenDays(t *testing.T) {
	t.Parallel()
	require.Equal(t, 14*24*time.Hour, defaultSnapshotKeep)
	f := newUndoFolder(t)
	start := f.facts()
	f.work("a", func() { putFile(t, f.dir, "src/price.js", "price a"); putFile(t, f.dir, "src/a.js", "a") })
	afterA := f.facts()

	f.snaps = afterRestart(f.snaps)
	_, err := f.undo("a")
	require.NoError(t, err, "the starting snapshot survives")
	require.Equal(t, start, f.facts())

	day := 24 * time.Hour
	f.snaps = afterRestart(f.snaps)
	now := time.Now().UTC()
	f.snaps.Now = func() time.Time { return now.Add(13 * day) }
	require.NoError(t, f.snaps.CleanUp())
	require.NoError(t, f.restore("a"), "the rejected version survives")
	require.Equal(t, afterA, f.facts())
	_, err = f.undo("a")
	require.NoError(t, err)

	f.snaps.Now = func() time.Time { return now.Add(13*day + 13*day) }
	require.NoError(t, f.snaps.CleanUp())
	require.Len(t, mustRecords(f), 1, "13 days after its last use the later start is still there")
	f.snaps.Now = func() time.Time { return now.Add(13*day + 15*day) }
	require.NoError(t, f.snaps.CleanUp())
	require.Empty(t, mustRecords(f))
	_, _, err = f.snaps.findTask("", "batch", "a")
	require.ErrorIs(t, err, ErrTaskSnapshotMissing)
	stored, err := filepath.Glob(filepath.Join(f.snaps.Dir, "objects", "*", "*"))
	require.NoError(t, err)
	require.Empty(t, stored, "no bytes stay behind")
	require.Equal(t, start, f.facts(), "the clean-up must not touch the project")
}

// bigTurn changes a folder in every way the undo has a step for.
func bigTurn(t *testing.T, dir string) {
	putFile(t, dir, "src/price.js", "price by the AI")
	putFile(t, dir, "src/new.js", "new")
	putFile(t, dir, "src/deep/x/y.js", "new")
	dropPath(t, dir, "src/cart.js")
	dropPath(t, dir, "docs/ghi chú kho hàng.md")
	dropPath(t, dir, "src/[id]")
	putFile(t, dir, "src/[id]", "a file where a folder was")
	dropPath(t, dir, "src/coupon.js")
	putFile(t, dir, "src/coupon.js/index.js", "a folder where a file was")
	require.NoError(t, os.Rename(filepath.Join(dir, "src", "lf.txt"), filepath.Join(dir, "src", "LF.txt")))
}

// "Killed in the middle": after any number of steps the daemon dies. The next one finishes the undo, and later the restore.
func TestUndoAndRestore_KilledAfterAnyStep(t *testing.T) {
	t.Parallel()
	for _, steps := range []int{0, 1, 3, 5, 8, 9} {
		t.Run(fmt.Sprintf("%d steps", steps), func(t *testing.T) {
			t.Parallel()
			undoAndRestoreKilledAfter(t, steps)
		})
	}
}

func undoAndRestoreKilledAfter(t *testing.T, steps int) {
	ctx := context.Background()
	f := newUndoFolder(t)
	start := f.facts()
	f.work("a", func() { bigTurn(t, f.dir) })
	byAI := f.facts()

	rec := f.latest("a")
	from, err := rec.start()
	require.NoError(t, err)
	plan, problems := f.snaps.planUndo(ctx, rec, from)
	require.Empty(t, problems)
	require.NoError(t, f.snaps.saveRejected(rec, plan.changes))
	require.GreaterOrEqual(t, len(plan.changes), steps, "the plan has no such step to be killed at")
	_ = f.snaps.applyChanges(rec.Folder, plan.changes[:steps]) // half of it cannot work yet, which is the point
	putFile(t, f.dir, "src/"+undoTempPrefix+"0123456789abcdef", "half a file")

	f.snaps = afterRestart(f.snaps)
	if steps%2 == 0 {
		_, err = f.undo("a")
		require.NoError(t, err, "steps=%d", steps)
	} else { // or the next start finds the half undo
		f.work("a", func() { require.Equal(t, start.files, f.facts().files, "steps=%d", steps) })
		_, err = f.undo("a")
		require.NoError(t, err)
		rec = f.latest("a")
		for _, older := range mustRecords(f) {
			if older.Seq < rec.Seq {
				rec = older
			}
		}
	}
	require.Equal(t, start, f.facts(), "steps=%d", steps)

	version, err := rec.rejected()
	require.NoError(t, err)
	back, conflicts, err := f.snaps.planRestore(rec.Folder, version, false)
	require.NoError(t, err)
	require.Empty(t, conflicts, "steps=%d", steps)
	old, err := rec.start()
	require.NoError(t, err)
	half, err := f.snaps.newRecord(ctx, rec.Folder, old.Spec, rec.IgnoreGlobs, func(r *taskRecord) {
		r.Status, r.RestoredFrom, r.Nodes = taskRestoring, rec.Seq, rec.Nodes
	})
	require.NoError(t, err)
	_ = f.snaps.applyChanges(rec.Folder, back[:min(steps, len(back))])
	f.snaps = afterRestart(f.snaps)
	_, _, err = f.snaps.restoreRecord(ctx, rec, half)
	require.NoError(t, err, "steps=%d", steps)
	require.Equal(t, byAI.files, f.facts().files, "steps=%d", steps)
}

const undoChildEnv = "HARNESS_TEST_UNDO_CHILD"

// TestUndoChild is the process that TestUndo_KilledForReal kills. On its own it has nothing to do.
func TestUndoChild(t *testing.T) {
	dirs := strings.Split(os.Getenv(undoChildEnv), "|")
	if len(dirs) != 2 {
		return
	}
	_, err := UndoNodeChanges(context.Background(), storeOf{OpenTaskSnapshots(dirs[1])}, NodeRollbackRequest{WorkspaceRoot: dirs[0], BatchID: "batch", NodeID: "a"})
	require.NoError(t, err)
}

// A real process is killed in the middle of its undo, once early and once late. The next one finishes the work.
func TestUndo_KilledForReal(t *testing.T) {
	t.Parallel()
	const files = 400
	for _, atLeast := range []int{1, files / 2} {
		t.Run(fmt.Sprintf("after %d files", atLeast), func(t *testing.T) {
			t.Parallel()
			f := newUndoFolder(t)
			for i := range files {
				putFile(t, f.dir, fmt.Sprintf("assets/many/%03d.bin", i), fmt.Sprintf("older %d", i))
			}
			start := f.facts()
			f.work("a", func() {
				bigTurn(t, f.dir)
				for i := range files {
					putFile(t, f.dir, fmt.Sprintf("assets/many/%03d.bin", i), fmt.Sprintf("by the AI %d", i))
				}
			})
			byAI := f.facts()

			child := exec.Command(os.Args[0], "-test.run=^TestUndoChild$")
			child.Env = append(os.Environ(), undoChildEnv+"="+f.dir+"|"+f.snaps.Dir)
			require.NoError(t, child.Start())
			back := func() (n int) { // by size, which one listing of the folder tells, so that the kill comes in time
				entries, err := os.ReadDir(filepath.Join(f.dir, "assets", "many"))
				require.NoError(t, err)
				for _, e := range entries {
					if info, err := e.Info(); err == nil && info.Size() <= int64(len("older 399")) && strings.HasSuffix(e.Name(), ".bin") {
						n++
					}
				}
				return n
			}
			for end := time.Now().Add(time.Minute); back() < atLeast; {
				require.True(t, time.Now().Before(end), "the undo never got that far")
			}
			require.NoError(t, child.Process.Kill())
			_ = child.Wait()
			require.Less(t, back(), files, "it was killed in the middle")
			require.Equal(t, taskUndoing, f.latest("a").Status)

			f.snaps = afterRestart(f.snaps)
			_, err := f.undo("a")
			require.NoError(t, err)
			require.Equal(t, start, f.facts())
			require.NoError(t, f.restore("a"))
			require.Equal(t, byAI.files, f.facts().files)
		})
	}
}

// U6: one file that resists does not stop the others.
func TestUndo_OneProblemDoesNotStopTheOthers(t *testing.T) {
	t.Parallel()
	f := newUndoFolder(t)
	f.snaps.LockedFileWait = 300 * time.Millisecond
	f.work("a", func() {
		for i := range 5 {
			putFile(t, f.dir, fmt.Sprintf("src/new%d.js", i), "new")
		}
		putFile(t, f.dir, "src/price.js", "price by the AI")
	})
	// The only copy of the older price.js is damaged: it cannot be put back, so the AI's version stays where it is.
	rec := f.latest("a")
	from, err := rec.start()
	require.NoError(t, err)
	stored := f.snaps.objectPath(from.byName()[foldName("src/price.js")].Hash)
	require.NoError(t, os.Chmod(stored, 0o644))
	require.NoError(t, os.WriteFile(stored, []byte("damaged"), 0o644))
	report, err := f.undo("a")
	require.NoError(t, err)
	require.Len(t, report.Removed, 5)
	require.Equal(t, []string{"src/price.js"}, report.NotPutBack)
	require.Equal(t, "price by the AI", f.facts().files["src/price.js"])
}

package harnessloop

import (
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
	"golang.org/x/sys/windows"

	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

func makeFolderLink(t *testing.T, target, link string) {
	t.Helper()
	out, err := exec.Command("cmd", "/c", "mklink", "/J", link, target).CombinedOutput()
	require.NoError(t, err, string(out))
}

// holdOpen opens a file the way an editor or a game engine does: nobody may delete or replace it.
func holdOpen(t *testing.T, path string, share uint32) (release func()) {
	t.Helper()
	name, err := windows.UTF16PtrFromString(path)
	require.NoError(t, err)
	h, err := windows.CreateFile(name, windows.GENERIC_READ, share, nil, windows.OPEN_EXISTING, 0, 0)
	require.NoError(t, err)
	return func() { require.NoError(t, windows.CloseHandle(h)) }
}

// U6: a file held open by another program is tried for 5 seconds. Then the task ends blocked with the file's name, and
// can be undone again.
func TestUndo_LockedFileEndsBlockedAndCanBeUndoneAgain(t *testing.T) {
	t.Parallel()
	for _, preset := range bothPresets {
		for _, tc := range []struct {
			name, file string
			share      uint32
		}{
			{"older file that may be read", "src/price.js", windows.FILE_SHARE_READ},
			{"older file that may not be read", "src/price.js", 0},
			{"new file", "src/new.js", windows.FILE_SHARE_READ},
		} {
			t.Run(preset+"/"+tc.name, func(t *testing.T) {
				t.Parallel()
				dir := newUndoShop(t, "false")
				before := readFolderFacts(t, dir)
				var release func()
				var byAI folderFacts
				var held time.Time
				run := runUndoShopTask(t, preset, dir, func() bool {
					if release == nil {
						release, held = holdOpen(t, filepath.Join(dir, filepath.FromSlash(tc.file)), tc.share), time.Now()
					}
					return false
				}, func(InitialExecRequest) error {
					putFile(t, dir, "src/price.js", "price by the AI")
					putFile(t, dir, "src/new.js", "new")
					putFile(t, dir, "src/more.js", "new")
					dropPath(t, dir, "src/coupon.js")
					byAI = readFolderFacts(t, dir)
					return nil
				})
				require.GreaterOrEqual(t, time.Since(held), 5*time.Second)
				node := run.node(t)
				require.Equal(t, store.HarnessDAGNodeBlocked, node.Status, "reason=%s", node.BlockReason)
				require.Contains(t, node.BlockReason, tc.file)
				traces := run.undoTraces(t)
				require.Equal(t, []string{tc.file}, payloadNames(t, traces[len(traces)-1].Payload, "filesUnfinished"))
				require.NoFileExists(t, filepath.Join(dir, "src", "more.js"), "the other files are undone")
				require.FileExists(t, filepath.Join(dir, "src", "coupon.js"))

				run.snapshots(t).LockedFileWait = 300 * time.Millisecond
				again := func() (*TaskUndoReport, error) {
					return run.orch.runner().UndoTaskAgain(t.Context(), run.projectID, run.batchID, run.nodeID)
				}
				_, err := again()
				require.ErrorIs(t, err, ErrTaskUndoUnfinished)
				require.ErrorContains(t, err, tc.file)
				_, err = run.restore()
				require.ErrorIs(t, err, ErrTaskNotUndone, "half an undo is no undone task")

				release()
				report, err := again()
				require.NoError(t, err)
				require.Equal(t, []string{"src/more.js", "src/new.js"}, report.Removed)
				require.Equal(t, []string{"src/coupon.js", "src/price.js"}, report.PutBack)
				require.Equal(t, before, readFolderFacts(t, dir))
				require.Equal(t, StudioDAGNodeStatusQuarantined, run.node(t).Status)
				_, err = again()
				require.ErrorIs(t, err, ErrTaskUndoFinished)

				_, err = run.restore()
				require.NoError(t, err)
				delete(byAI.files, HarnessLeaseRelPath)
				require.Equal(t, byAI.files, readFolderFacts(t, dir).files)
			})
		}
	}
}

// A file that is let go in time does not block anything.
func TestUndo_LockedFileLetGoInTime(t *testing.T) {
	t.Parallel()
	f := newUndoFolder(t)
	before := f.facts()
	f.work("a", func() { putFile(t, f.dir, "src/price.js", "price by the AI") })
	release := holdOpen(t, filepath.Join(f.dir, "src", "price.js"), 0)
	time.AfterFunc(1500*time.Millisecond, release)
	_, err := f.undo("a")
	require.NoError(t, err)
	require.Equal(t, before, f.facts())
}

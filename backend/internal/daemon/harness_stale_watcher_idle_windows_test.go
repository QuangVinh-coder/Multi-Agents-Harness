package daemon

import (
	"context"
	"io/fs"
	"path/filepath"
	"sync"
	"testing"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/controllers"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// jobUsage is what Windows counts for a group of processes, also for those that have ended.
type jobUsage struct {
	TotalUserTime, TotalKernelTime, PeriodUserTime, PeriodKernelTime int64
	TotalPageFaults, TotalProcesses, ActiveProcesses, Terminated     uint32
	ReadOperations, WriteOperations, OtherOperations                 uint64
	ReadBytes, WriteBytes, OtherBytes                                uint64
}

const jobObjectBasicAndIOAccounting = 8

// ownJob puts this test program into a group of its own. Every program that it starts from then on belongs to the group too.
var ownJob = sync.OnceValues(func() (windows.Handle, error) {
	job, createError := windows.CreateJobObject(nil, nil)
	if createError != nil {
		return 0, createError
	}
	return job, windows.AssignProcessToJobObject(job, windows.CurrentProcess())
})

func usageOfThisProgram(test *testing.T) jobUsage {
	test.Helper()
	job, jobError := ownJob()
	if jobError != nil {
		test.Fatalf("this test cannot count on this computer: %v", jobError)
	}
	var usage jobUsage
	queryError := windows.QueryInformationJobObject(job, jobObjectBasicAndIOAccounting,
		uintptr(unsafe.Pointer(&usage)), uint32(unsafe.Sizeof(usage)), nil)
	if queryError != nil {
		test.Fatal(queryError)
	}
	return usage
}

// timesOfObjects lists the files in which Git keeps content, with their write times. Git renews the time of a file whenever it
// is given the same content again.
func timesOfObjects(test *testing.T, folder string) map[string]time.Time {
	test.Helper()
	times := map[string]time.Time{}
	walkError := filepath.WalkDir(filepath.Join(folder, ".git", "objects"), func(path string, entry fs.DirEntry, entryError error) error {
		if entryError != nil || entry.IsDir() {
			return entryError
		}
		information, statError := entry.Info()
		if statError == nil {
			times[path] = information.ModTime()
		}
		return statError
	})
	if walkError != nil {
		test.Fatal(walkError)
	}
	return times
}

type idleCost struct {
	bytesRead, processes uint64
	touchedObjects       int
}

// costOfRounds measures five rounds of the watcher.
func costOfRounds(test *testing.T, approvals *watchedApprovals) idleCost {
	test.Helper()
	const rounds = 5
	objectsBefore, before := timesOfObjects(test, approvals.folder), usageOfThisProgram(test)
	for range rounds {
		approvals.tick()
	}
	after, objectsAfter := usageOfThisProgram(test), timesOfObjects(test, approvals.folder)
	cost := idleCost{bytesRead: after.ReadBytes - before.ReadBytes, processes: uint64(after.TotalProcesses - before.TotalProcesses)}
	for path, written := range objectsAfter {
		if !objectsBefore[path].Equal(written) {
			cost.touchedObjects++
		}
	}
	return cost
}

// While nothing happens in a folder, its accepted tasks cost nothing: no file is read, no Git process starts, and no file in
// .git/objects is written again. The numbers count everything that this program and its children do.
func TestStaleWatcher_AnIdleFolderCostsNothing(test *testing.T) {
	const numberOfTasks = 5
	opened := openWatchedStore(test)
	cases := map[string]func(test *testing.T) *watchedApprovals{
		"accepted as the folder is": func(test *testing.T) *watchedApprovals {
			return newWatchedApprovals(test, opened, numberOfTasks)
		},
		"accepted one after another in a run": func(test *testing.T) *watchedApprovals {
			runs := newShopRuns(test)
			var tasks []domain.SessionID
			for _, name := range []string{"Cart", "Invoice", "Prices", "Gift list", "Search"} {
				tasks = append(tasks, runs.approvedTask(test, name, runs.folder).ID)
			}
			runs.startAndWait(test, controllers.StartUnifiedRunInput{Preset: sqlitestore.HarnessUnifiedPresetQuick, SessionIDs: tasks})
			return &watchedApprovals{store: runs.store, folder: runs.folder, tasks: tasks, pending: map[domain.SessionID]string{}}
		},
		"the last one has checked the folder of all": func(test *testing.T) *watchedApprovals {
			approvals := newWatchedApprovals(test, opened, numberOfTasks-1)
			approvals.write(test, "last.txt", "work of the last task\n")
			last := seedDaemonHarnessSession(test, approvals.store, approvals.folder, approvals.git(test, "rev-parse", "HEAD"))
			approvals.accept(test, last)
			approvals.tasks = append(approvals.tasks, last)
			return approvals
		},
		"a Unity project": func(test *testing.T) *watchedApprovals {
			approvals := newWatchedApprovals(test, openWatchedStore(test), 0) // its settings must not reach the other cases
			approvals.git(test, "checkout", "-q", "-b", "work")
			for range numberOfTasks {
				approvals.tasks = append(approvals.tasks, seedDaemonHarnessSession(test, approvals.store, approvals.folder, approvals.git(test, "rev-parse", "HEAD")))
			}
			_, policyError := approvals.store.UpsertHarnessProjectPolicy(context.Background(), sqlitestore.UpsertHarnessProjectPolicyInput{
				ProjectID: "proj-restart", VerificationProfile: sqlitestore.HarnessVerificationProfileUnity3DStudio,
				WorkspaceMode: sqlitestore.HarnessWorkspaceModeWorktree, IgnoreGlobs: []string{"*.csproj"},
			})
			if policyError != nil {
				test.Fatal(policyError)
			}
			for _, task := range approvals.tasks {
				approvals.accept(test, task)
			}
			return approvals
		},
	}
	for name, prepare := range cases {
		test.Run(name, func(test *testing.T) {
			approvals := prepare(test)
			approvals.tick()
			// A test that ran before may still be cleaning up in the background. Work of the watcher shows up every time.
			const attempts = 3
			var cheapest idleCost
			for attempt := range attempts {
				cost := costOfRounds(test, approvals)
				test.Logf("five rounds: %d bytes read, %d processes, %d object files touched", cost.bytesRead, cost.processes, cost.touchedObjects)
				if attempt == 0 || cost.bytesRead+cost.processes < cheapest.bytesRead+cheapest.processes {
					cheapest = cost
				}
				if cheapest == (idleCost{}) {
					break
				}
			}
			if cheapest != (idleCost{}) {
				test.Errorf("five rounds in an idle folder read %d bytes, start %d processes, and touch %d object files, want 0 of each",
					cheapest.bytesRead, cheapest.processes, cheapest.touchedObjects)
			}
			for _, task := range approvals.tasks {
				approvals.requireStatus(test, task, sqlitestore.HarnessReviewStatusQAPass, "in an idle folder")
			}
		})
	}
}

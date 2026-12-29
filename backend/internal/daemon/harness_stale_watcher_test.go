package daemon

import (
	"context"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/config"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/controllers"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// watchedApprovals is one project folder with accepted tasks, and the watcher that may take their approval back.
type watchedApprovals struct {
	store   *sqlite.Store
	folder  string
	tasks   []domain.SessionID
	pending map[domain.SessionID]string
}

// openWatchedStore opens an empty database. The cases of one test share it: with the race detector on, opening one takes about a
// minute. The folder of a case is gone when the next one begins, so the watcher skips its tasks.
func openWatchedStore(test *testing.T) *sqlite.Store {
	test.Helper()
	opened, openError := openStore(config.Config{DataDir: test.TempDir()}, slog.New(slog.DiscardHandler))
	if openError != nil {
		test.Fatal(openError)
	}
	test.Cleanup(func() { _ = opened.Close() })
	return opened
}

// newWatchedApprovals makes a project with one committed file and this many tasks that were accepted as the folder is now.
func newWatchedApprovals(test *testing.T, opened *sqlite.Store, numberOfTasks int) *watchedApprovals {
	test.Helper()
	folder, commit := initTestGitWorktree(test)
	approvals := &watchedApprovals{store: opened, folder: folder, pending: map[domain.SessionID]string{}}
	for range numberOfTasks {
		sessionID := seedDaemonHarnessSession(test, opened, folder, commit)
		approvals.tasks = append(approvals.tasks, sessionID)
		approvals.accept(test, sessionID)
	}
	return approvals
}

func (approvals *watchedApprovals) git(test *testing.T, arguments ...string) string {
	test.Helper()
	command := exec.Command("git", append([]string{"-C", approvals.folder}, arguments...)...)
	output, runError := command.CombinedOutput()
	if runError != nil {
		test.Fatalf("git %v: %v\n%s", arguments, runError, output)
	}
	return strings.TrimSpace(string(output))
}

func (approvals *watchedApprovals) write(test *testing.T, name, content string) {
	test.Helper()
	file := filepath.Join(approvals.folder, filepath.FromSlash(name))
	if createError := os.MkdirAll(filepath.Dir(file), 0o755); createError != nil {
		test.Fatal(createError)
	}
	if writeError := os.WriteFile(file, []byte(content), 0o644); writeError != nil {
		test.Fatal(writeError)
	}
}

// accept gives the task a passed review for the folder as it is now.
func (approvals *watchedApprovals) accept(test *testing.T, sessionID domain.SessionID) {
	test.Helper()
	background := context.Background()
	policy := resolveProjectStudioPolicy(background, approvals.store, "proj-restart")
	revision, _, revisionError := harnessloop.ComputeWorktreeRevisionWithOptions(background, approvals.folder, effectiveStudioIgnoreGlobs(policy))
	if revisionError != nil {
		test.Fatal(revisionError)
	}
	runID := "review of " + string(sessionID)
	round, acquireError := approvals.store.AcquireHarnessRun(background, sqlitestore.AcquireHarnessRunInput{
		SessionID: sessionID, RunID: runID, Stage: sqlitestore.HarnessStageQA, Revision: revision, LintCmd: "echo ok", TestCmd: "echo ok",
	})
	if acquireError != nil {
		test.Fatal(acquireError)
	}
	_, completeError := approvals.store.CompleteHarnessRun(background, sqlitestore.CompleteHarnessRunInput{
		SessionID: sessionID, RunID: runID, QARoundID: round.ID, ExpectedRevision: revision,
		Status: sqlitestore.HarnessRoundStatusPass, Summary: "accepted",
	})
	if completeError != nil {
		test.Fatal(completeError)
	}
}

func (approvals *watchedApprovals) tick() {
	runHarnessStaleWatcherTick(context.Background(), approvals.store, slog.New(slog.DiscardHandler), approvals.pending)
}

func (approvals *watchedApprovals) statusOf(test *testing.T, sessionID domain.SessionID) string {
	test.Helper()
	review, readError := approvals.store.GetHarnessReviewSnapshot(context.Background(), sessionID)
	if readError != nil {
		test.Fatal(readError)
	}
	return review.State.ReviewStatus
}

func (approvals *watchedApprovals) requireStatus(test *testing.T, sessionID domain.SessionID, wanted, when string) {
	test.Helper()
	if status := approvals.statusOf(test, sessionID); status != wanted {
		test.Errorf("%s the task stands at %s, want %s", when, status, wanted)
	}
}

// moveClock lets the watcher believe that time has passed. It returns a function that moves the clock on.
func (approvals *watchedApprovals) moveClock(test *testing.T) func(pause time.Duration) {
	test.Helper()
	snapshots, openError := harnessloop.TaskSnapshotsForStore(context.Background(), approvals.store)
	if openError != nil {
		test.Fatal(openError)
	}
	clock := time.Now().UTC()
	snapshots.Now = func() time.Time { return clock }
	return func(pause time.Duration) { clock = clock.Add(pause) }
}

func keepSizeAndTime(test *testing.T, approvals *watchedApprovals, name, content string) {
	test.Helper()
	file := filepath.Join(approvals.folder, name)
	before, statError := os.Stat(file)
	if statError != nil || before.Size() != int64(len(content)) {
		test.Fatalf("this sample proves nothing: %v, %d bytes instead of %d", statError, before.Size(), len(content))
	}
	approvals.write(test, name, content)
	if timeError := os.Chtimes(file, before.ModTime(), before.ModTime()); timeError != nil {
		test.Fatal(timeError)
	}
}

// A change after the approval takes it back in the second round that sees it, not in the first one and not later. What does not
// change the content never takes it back.
func TestStaleWatcher_TakesAnApprovalBackInTheSecondRound(test *testing.T) {
	const stale, accepted = sqlitestore.HarnessReviewStatusStale, sqlitestore.HarnessReviewStatusQAPass
	cases := map[string]struct {
		change func(test *testing.T, approvals *watchedApprovals)
		status string
	}{
		"a file of the commit": {status: stale, change: func(test *testing.T, approvals *watchedApprovals) {
			approvals.write(test, "README.md", "changed by hand\n")
		}},
		"a new file": {status: stale, change: func(test *testing.T, approvals *watchedApprovals) {
			approvals.write(test, "src/new.js", "x\n")
		}},
		"a deleted file": {status: stale, change: func(test *testing.T, approvals *watchedApprovals) {
			if removeError := os.Remove(filepath.Join(approvals.folder, "README.md")); removeError != nil {
				test.Fatal(removeError)
			}
		}},
		"a commit": {status: stale, change: func(test *testing.T, approvals *watchedApprovals) {
			approvals.git(test, "commit", "--allow-empty", "-m", "by hand")
		}},
		"a file of the commit with its old size and time": {status: stale, change: func(test *testing.T, approvals *watchedApprovals) {
			keepSizeAndTime(test, approvals, "README.md", "tini\n")
		}},
		"an uncommitted file with its old size and time": {status: stale, change: func(test *testing.T, approvals *watchedApprovals) {
			keepSizeAndTime(test, approvals, "older.txt", "redlo\n")
		}},
		"only a new time": {status: accepted, change: func(test *testing.T, approvals *watchedApprovals) {
			if timeError := os.Chtimes(filepath.Join(approvals.folder, "README.md"), time.Now(), time.Now()); timeError != nil {
				test.Fatal(timeError)
			}
		}},
		"the same content written again": {status: accepted, change: func(test *testing.T, approvals *watchedApprovals) {
			approvals.write(test, "README.md", "init\n")
		}},
		"a file on the ignore list of the project": {status: accepted, change: func(test *testing.T, approvals *watchedApprovals) {
			approvals.write(test, "QA_Artifacts/picture.png", "x")
		}},
	}
	opened := openWatchedStore(test)
	for name, watchCase := range cases {
		test.Run(name, func(test *testing.T) {
			approvals := newWatchedApprovals(test, opened, 0)
			approvals.write(test, "older.txt", "older\n")
			task := seedDaemonHarnessSession(test, approvals.store, approvals.folder, approvals.git(test, "rev-parse", "HEAD"))
			_, policyError := approvals.store.UpsertHarnessProjectPolicy(context.Background(), sqlitestore.UpsertHarnessProjectPolicyInput{
				ProjectID: "proj-restart", IgnoreGlobs: []string{"QA_Artifacts/**"},
			})
			if policyError != nil {
				test.Fatal(policyError)
			}
			approvals.accept(test, task)
			approvals.tick()
			approvals.requireStatus(test, task, accepted, "before the change")
			watchCase.change(test, approvals)
			approvals.tick()
			approvals.requireStatus(test, task, accepted, "after one round")
			approvals.tick()
			approvals.requireStatus(test, task, watchCase.status, "after two rounds")
			approvals.tick()
			approvals.requireStatus(test, task, watchCase.status, "after three rounds")
		})
	}
}

// A commit inside a submodule changes no name, size, or time that the quick comparison looks at. The complete look, every ten
// minutes, finds it, and the approval falls one round later.
func TestStaleWatcher_FindsACommitInASubmoduleLater(test *testing.T) {
	part, _ := initTestGitWorktree(test)
	approvals := newWatchedApprovals(test, openWatchedStore(test), 0)
	approvals.git(test, "-c", "protocol.file.allow=always", "submodule", "add", "-q", part, "part")
	approvals.git(test, "commit", "-q", "-m", "with a part")
	task := seedDaemonHarnessSession(test, approvals.store, approvals.folder, approvals.git(test, "rev-parse", "HEAD"))
	approvals.accept(test, task)
	waitFor := approvals.moveClock(test)
	approvals.tick()
	approvals.git(test, "-C", "part", "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-q", "--allow-empty", "-m", "change")
	waitFor(10 * time.Minute)
	approvals.tick()
	approvals.requireStatus(test, task, sqlitestore.HarnessReviewStatusQAPass, "after one round")
	approvals.tick()
	approvals.requireStatus(test, task, sqlitestore.HarnessReviewStatusStale, "after two rounds")
}

// gitCommandsIn runs something and counts the Git commands with this name that it started for the folder.
func gitCommandsIn(test *testing.T, folder, commandName string, run func()) int {
	test.Helper()
	records := test.TempDir()
	test.Setenv("GIT_TRACE2_EVENT", records) // Git writes one file for each of its processes
	run()
	test.Setenv("GIT_TRACE2_EVENT", "")
	files, listError := os.ReadDir(records)
	if listError != nil {
		test.Fatal(listError)
	}
	count := 0
	for _, file := range files {
		content, readError := os.ReadFile(filepath.Join(records, file.Name()))
		if readError != nil {
			test.Fatal(readError)
		}
		record := strings.ToLower(strings.ReplaceAll(string(content), `\\`, "/"))
		isCommand := strings.Contains(record, `"event":"cmd_name"`) && strings.Contains(record, `"name":"`+commandName+`"`)
		if isCommand && strings.Contains(record, strings.ToLower(filepath.ToSlash(folder))) {
			count++
		}
	}
	return count
}

// Five accepted tasks of one folder pay for one look, also in the round in which something changed.
func TestStaleWatcher_LooksOnceForAllTasksOfAFolder(test *testing.T) {
	approvals := newWatchedApprovals(test, openWatchedStore(test), 5)
	approvals.tick()
	approvals.write(test, "README.md", "changed by hand\n")
	if looks := gitCommandsIn(test, approvals.folder, "add", approvals.tick); looks != 1 {
		test.Errorf("Git read the folder %d times in one round, want once", looks)
	}
	if looks := gitCommandsIn(test, approvals.folder, "add", approvals.tick); looks != 0 {
		test.Errorf("Git read the folder %d times although nothing changed, want never", looks)
	}
	for _, task := range approvals.tasks {
		approvals.requireStatus(test, task, sqlitestore.HarnessReviewStatusStale, "after two rounds")
	}
}

// acceptedBesideAWriter has one accepted task of a run, and a task of the board that is writing in the folder now.
func acceptedBesideAWriter(test *testing.T) (*shopRuns, *watchedApprovals, domain.SessionID, domain.SessionID) {
	test.Helper()
	runs := newShopRuns(test)
	runs.work = func(request harnessloop.InitialExecRequest) { _ = writeInSource(request.WorktreePath, "gift-list.js") }
	accepted := runs.approvedTask(test, "Gift list", runs.folder)
	runs.startAndWait(test, controllers.StartUnifiedRunInput{
		Preset: sqlitestore.HarnessUnifiedPresetQuick, SessionIDs: []domain.SessionID{accepted.ID},
	})
	approvals := &watchedApprovals{store: runs.store, folder: runs.folder, pending: map[domain.SessionID]string{}}
	writer := runs.boardTaskInTurn(test, "Invoice")
	return runs, approvals, accepted.ID, writer.ID
}

// While another task writes, the folder is read once in thirty seconds. A round without a look neither confirms a change nor
// forgets it.
func TestStaleWatcher_RestsWhileAnotherTaskWrites(test *testing.T) {
	_, approvals, task, _ := acceptedBesideAWriter(test)
	waitFor := approvals.moveClock(test)
	const ownFile, almost = "src/gift-list.js", 29 * time.Second
	const accepted, stale = sqlitestore.HarnessReviewStatusQAPass, sqlitestore.HarnessReviewStatusStale
	looksIn := func(rounds int, change func(round int)) int {
		return gitCommandsIn(test, approvals.folder, "add", func() {
			for round := range rounds {
				change(round)
				approvals.tick()
			}
		})
	}
	writeAsWorker := func(round int) { approvals.write(test, "src/invoice.js", "part "+strconv.Itoa(round)+"\n") }

	if looks := looksIn(1, writeAsWorker); looks != 1 {
		test.Fatalf("the first round beside a writer took %d looks, want 1", looks)
	}
	waitFor(almost)
	if looks := looksIn(3, writeAsWorker); looks != 0 {
		test.Errorf("less than thirty seconds after a look there were %d more", looks)
	}
	waitFor(time.Second)
	approvals.write(test, ownFile, "changed by hand\n")
	if looks := looksIn(3, writeAsWorker); looks != 1 {
		test.Errorf("after thirty seconds there were %d looks in three rounds, want 1", looks)
	}
	approvals.requireStatus(test, task, accepted, "after one look and two rounds without one")
	// The user puts the file back before anybody looks again. What the first look saw must not count any more.
	approvals.write(test, ownFile, madeByATask)
	approvals.tick()
	waitFor(almost + time.Second)
	approvals.tick()
	approvals.tick()
	approvals.requireStatus(test, task, accepted, "after the file was put back")

	waitFor(almost + time.Second)
	approvals.write(test, ownFile, "changed by hand again\n")
	approvals.tick()
	approvals.requireStatus(test, task, accepted, "after the look that finds the second change")
	writeAsWorker(3)
	approvals.tick()
	approvals.requireStatus(test, task, accepted, "after a round without a look")
	writeAsWorker(2) // the worker takes its last step back, so the next look finds the same as the one before
	waitFor(almost + time.Second)
	approvals.tick()
	approvals.requireStatus(test, task, stale, "after the second look that finds the same change")
}

// The rest ends at once when the other task is done.
func TestStaleWatcher_LooksAtOnceWhenTheWriterIsDone(test *testing.T) {
	runs, approvals, task, writer := acceptedBesideAWriter(test)
	approvals.moveClock(test) // the clock stands still from here on
	approvals.write(test, "src/invoice.js", "x\n")
	approvals.tick()
	approvals.write(test, "src/gift-list.js", "changed by hand\n")
	approvals.tick()
	approvals.tick()
	approvals.requireStatus(test, task, sqlitestore.HarnessReviewStatusQAPass, "while the other task writes")
	runs.workers.finish(writer)
	waitUntil(test, "the folder is free", func() bool {
		snapshots, openError := harnessloop.TaskSnapshotsForStore(context.Background(), runs.store)
		if openError != nil {
			test.Fatal(openError)
		}
		working, _ := snapshots.FolderWriters(runs.folder)
		return working == nil
	})
	approvals.tick()
	approvals.tick()
	approvals.requireStatus(test, task, sqlitestore.HarnessReviewStatusStale, "two rounds after the other task was done")
}

// The watcher works out the ignore list of a project in its own, cheaper way. It has to be the list with which a review reads the
// folder: with another one the same files get another revision, and accepted tasks lose their approval.
func TestStaleWatcher_LeavesOutTheSameFilesAsAReview(test *testing.T) {
	background, opened := context.Background(), openWatchedStore(test)
	folder, commit := initTestGitWorktree(test)
	approvals := &watchedApprovals{store: opened, folder: folder}
	approvals.git(test, "checkout", "-q", "-B", "main")
	seedDaemonHarnessSession(test, opened, folder, commit)
	snapshots, openError := harnessloop.TaskSnapshotsForStore(background, opened)
	if openError != nil {
		test.Fatal(openError)
	}
	savePolicy := func(profile, mode string) {
		test.Helper()
		_, saveError := opened.UpsertHarnessProjectPolicy(background, sqlitestore.UpsertHarnessProjectPolicyInput{
			ProjectID: "proj-restart", VerificationProfile: profile, WorkspaceMode: mode,
			ProtectedBranches: []string{"main"}, IgnoreGlobs: []string{"QA_Artifacts/**"},
		})
		if saveError != nil {
			test.Fatal(saveError)
		}
	}
	const unity, normal = sqlitestore.HarnessVerificationProfileUnity3DStudio, sqlitestore.HarnessVerificationProfileGeneric
	const ownCopy, inPlace = sqlitestore.HarnessWorkspaceModeWorktree, sqlitestore.HarnessWorkspaceModeInPlaceBranchLease
	steps := []struct {
		name          string
		prepare       func()
		leavesOutFile bool // the file that lets the Unity bridge obey a task
	}{
		{"no stored settings", func() {}, false},
		{"a normal project", func() { savePolicy(normal, ownCopy) }, false},
		{"a Unity project on a protected branch", func() { savePolicy(unity, ownCopy) }, false},
		{"after a switch to a work branch", func() { approvals.git(test, "checkout", "-q", "-b", "work") }, true},
		{"after a switch back to the protected branch", func() { approvals.git(test, "checkout", "-q", "main") }, false},
		{"without any branch", func() { approvals.git(test, "checkout", "-q", "--detach") }, false},
		{"tasks in the project folder", func() { savePolicy(normal, inPlace) }, true},
		{"a Unity project with tasks in the project folder", func() { savePolicy(unity, inPlace) }, true},
	}
	for _, step := range steps {
		step.prepare()
		ofReview := effectiveStudioIgnoreGlobs(resolveProjectStudioPolicy(background, opened, "proj-restart"))
		for _, round := range []string{"first", "second"} { // the second answer comes from memory
			ofWatcher := watcherIgnoreGlobs(background, opened, snapshots, "proj-restart")
			if !slices.Equal(ofWatcher, ofReview) {
				test.Errorf("%s, %s round: the watcher leaves out %q, a review %q", step.name, round, ofWatcher, ofReview)
			}
		}
		if leavesOutFile := harnessloop.MatchesAnyIgnoreGlob(harnessloop.HarnessLeaseRelPath, ofReview); leavesOutFile != step.leavesOutFile {
			test.Errorf("%s: this sample proves nothing, the review leaves the lease file out: %v, want %v", step.name, leavesOutFile, step.leavesOutFile)
		}
	}
}

func TestStaleWatcher_IgnoresQAArtifactsWithoutExplicitPolicyIgnore(test *testing.T) {
	opened := openWatchedStore(test)
	approvals := newWatchedApprovals(test, opened, 0)
	task := seedDaemonHarnessSession(test, approvals.store, approvals.folder, approvals.git(test, "rev-parse", "HEAD"))
	_, policyError := approvals.store.UpsertHarnessProjectPolicy(context.Background(), sqlitestore.UpsertHarnessProjectPolicyInput{
		ProjectID:   "proj-restart",
		IgnoreGlobs: nil,
	})
	if policyError != nil {
		test.Fatal(policyError)
	}
	approvals.accept(test, task)
	approvals.tick()
	approvals.requireStatus(test, task, sqlitestore.HarnessReviewStatusQAPass, "before writing QA_Artifacts")

	approvals.write(test, "QA_Artifacts/uat-screenshot.png", "png-bytes")
	approvals.tick()
	approvals.tick()
	approvals.tick()
	approvals.requireStatus(test, task, sqlitestore.HarnessReviewStatusQAPass, "after writing QA_Artifacts with default policy")

	// Control: writing a real source file still demotes the accepted task to STALE on the second round.
	approvals.write(test, "README.md", "real source edit\n")
	approvals.tick()
	approvals.requireStatus(test, task, sqlitestore.HarnessReviewStatusQAPass, "after first round on source edit")
	approvals.tick()
	approvals.requireStatus(test, task, sqlitestore.HarnessReviewStatusStale, "after second round on source edit")
}

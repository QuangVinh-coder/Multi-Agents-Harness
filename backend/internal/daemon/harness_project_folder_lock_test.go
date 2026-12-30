package daemon

import (
	"context"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/caller"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/controllers"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// startQuick starts a Quick run with one task and does not wait for it.
func (runs *shopRuns) startQuick(test *testing.T, task domain.SessionID) harnessloop.UnifiedRunState {
	test.Helper()
	started, startError := runs.harness.StartUnifiedRun(context.Background(), controllers.StartUnifiedRunInput{
		ProjectID: shopProjectID, Preset: sqlitestore.HarnessUnifiedPresetQuick, RunMode: sqlitestore.HarnessUnifiedRunModeUnattended,
		SessionIDs: []domain.SessionID{task},
	})
	if startError != nil {
		test.Fatal(startError)
	}
	return started
}

func (runs *shopRuns) runNow(test *testing.T, batchID string) harnessloop.UnifiedRunState {
	test.Helper()
	state, found, readError := runs.harness.GetUnifiedRun(context.Background(), shopProjectID, batchID)
	if readError != nil || !found {
		test.Fatalf("read the run: found=%v, %v", found, readError)
	}
	return state
}

func TestProjectFolder_ARunWaitsForATaskOfTheBoard(test *testing.T) {
	runs := newShopRuns(test)
	taskOfTheRun := runs.approvedTask(test, "Invoice", runs.folder)
	first := runs.boardTaskInTurn(test, "Price list")
	run := runs.startQuick(test, taskOfTheRun.ID)
	time.Sleep(shopQuiet)
	if parts := runs.parts(); parts != "" {
		test.Fatalf("the run worked beside the task of the board: %s", parts)
	}
	if waitsFor := waitedForBy(runs.runNow(test, run.BatchID)); waitsFor != "Price list" {
		test.Errorf("the run says that it waits for %q, want %q", waitsFor, "Price list")
	}
	runs.workers.finish(first.ID)
	ended, waitError := runs.harness.WaitUnifiedRun(context.Background(), run.BatchID)
	if waitError != nil || ended.Status != sqlitestore.HarnessUnifiedStatusCompleted {
		test.Fatalf("the run did not go on by itself: %s %s, %v", ended.Status, ended.ErrorMessage, waitError)
	}
	if waitsFor := waitedForBy(ended); waitsFor != "" {
		test.Errorf("a finished run still says that it waits for %q", waitsFor)
	}
}

func TestProjectFolder_AWaitingRunCanBeStopped(test *testing.T) {
	runs := newShopRuns(test)
	taskOfTheRun := runs.approvedTask(test, "Invoice", runs.folder)
	first := runs.boardTaskInTurn(test, "Price list")
	run := runs.startQuick(test, taskOfTheRun.ID)
	if _, stopError := runs.harness.StopUnifiedRun(context.Background(), shopProjectID, run.BatchID); stopError != nil {
		test.Fatal(stopError)
	}
	waitUntil(test, "the run has stopped although the task still works", func() bool {
		return runs.runNow(test, run.BatchID).Status == sqlitestore.HarnessUnifiedStatusStopped
	})
	runs.workers.finish(first.ID)
	next := runs.mustFile(test, "next", nil) // the stopped run holds nobody back
	runs.waitUntilBegun(test, next.ID)
	if parts := runs.parts(); parts != "" {
		test.Errorf("the stopped run worked: %s", parts)
	}
}

func TestProjectFolder_ATaskOfTheBoardWaitsForARun(test *testing.T) {
	runs := newShopRuns(test)
	taskOfTheRun := runs.approvedTask(test, "Invoice", runs.folder)
	mayFinish := make(chan struct{})
	begun := make(chan struct{})
	runs.work = func(request harnessloop.InitialExecRequest) {
		close(begun)
		<-mayFinish
		_ = writeInSource(request.WorktreePath, "invoice.js")
	}
	seen := make(chan bool, 1)
	runs.workers.work = func(_ domain.SessionID, folder string) {
		_, statError := os.Stat(filepath.Join(folder, "src", "invoice.js"))
		seen <- statError == nil
	}
	run := runs.startQuick(test, taskOfTheRun.ID)
	<-begun
	boardTask := runs.mustFile(test, "Price list", nil)
	time.Sleep(shopQuiet)
	if runs.workers.hasBegun(boardTask.ID) {
		close(mayFinish)
		runs.harness.WaitAll()
		test.Fatal("the task of the board started in the middle of the run")
	}
	if waitsFor := waitingNameOf(runs.stored(test, boardTask.ID)); waitsFor != "Invoice" {
		test.Errorf("the card says that it waits for %q, want the task of the run %q", waitsFor, "Invoice")
	}
	close(mayFinish)
	runs.waitUntilBegun(test, boardTask.ID)
	if state := runs.runNow(test, run.BatchID); state.Status != sqlitestore.HarnessUnifiedStatusCompleted {
		test.Errorf("the task started while the run was %s", state.Status)
	}
	if !<-seen {
		test.Error("the task does not find the code of the run")
	}
}

func TestProjectFolder_AReviewWaitsForTheWriterAndHoldsTheFolder(test *testing.T) {
	runs := newShopRuns(test)
	finished := runs.boardTaskInTurn(test, "Invoice")
	runs.workers.finish(finished.ID)
	runs.approve(test, finished.ID, shopGit(test, runs.folder, "rev-parse", "HEAD"))
	first := runs.boardTaskInTurn(test, "Price list")
	reviewed := make(chan error, 1)
	go func() {
		_, reviewError := runs.reviews.TriggerReview(context.Background(), harnessloop.TriggerReviewInput{SessionID: finished.ID})
		reviewed <- reviewError
	}()
	time.Sleep(shopQuiet)
	if parts := runs.parts(); parts != "" {
		runs.workers.finish(first.ID)
		<-reviewed
		test.Fatalf("the review began while the other task writes: %s", parts)
	}
	runs.workers.finish(first.ID)
	select {
	case reviewError := <-reviewed:
		if reviewError != nil {
			test.Fatal(reviewError)
		}
	case <-time.After(shopWait):
		test.Fatal("the review never began")
	}
	if parts := runs.parts(); !strings.Contains(parts, "check") {
		test.Errorf("nothing was checked: %q", parts)
	}
	next := runs.mustFile(test, "next", nil) // the review has given the folder back
	runs.waitUntilBegun(test, next.ID)
}

// All tasks and the user share one folder. A review looks at the work of the one task it checks: older files of the user and
// files of other tasks do not count against it, and its own file outside its scope still does.
func TestProjectFolder_AReviewLooksOnlyAtTheWorkOfItsTask(test *testing.T) {
	cases := map[string]struct {
		prompt         string
		leavesItsScope bool
		status         string
		violating      string
	}{
		"inside its scope":           {prompt: "do it", status: sqlitestore.HarnessReviewStatusQAPass},
		"also outside its scope":     {prompt: "do it", leavesItsScope: true, status: sqlitestore.HarnessReviewStatusNeedsYou, violating: "elsewhere.js"},
		"a worker that the user led": {status: sqlitestore.HarnessReviewStatusQAPass},
	}
	for name, reviewCase := range cases {
		test.Run(name, func(test *testing.T) {
			runs := newShopRuns(test)
			other := runs.boardTaskInTurn(test, "Invoice")
			writeShopFile(test, runs.folder, "invoice-of-another-task.js", "x\n")
			runs.workers.finish(other.ID)
			ownWork := func(_ domain.SessionID, folder string) {
				_ = writeInSource(folder, "prices.js")
				if reviewCase.leavesItsScope {
					_ = os.WriteFile(filepath.Join(folder, "elsewhere.js"), []byte("x\n"), 0o644)
				}
			}
			runs.workers.work = ownWork
			task := runs.mustFile(test, "Price list", func(config *ports.SpawnConfig) { config.Prompt = reviewCase.prompt })
			if reviewCase.prompt == "" {
				waitUntil(test, "the worker has opened", func() bool { return runs.workers.HasLiveChatController(task.ID) })
				ownWork(task.ID, runs.folder) // the user has told it what to do
			} else {
				runs.waitUntilBegun(test, task.ID)
				runs.workers.finish(task.ID)
			}
			runs.approve(test, task.ID, shopGit(test, runs.folder, "rev-parse", "HEAD"))
			answer, reviewError := runs.reviews.TriggerReview(context.Background(), harnessloop.TriggerReviewInput{SessionID: task.ID})
			if reviewError != nil {
				test.Fatal(reviewError)
			}
			violating := strings.Join(answer.State.ViolatingFiles, " ")
			if answer.State.ReviewStatus != reviewCase.status || violating != reviewCase.violating {
				test.Errorf("the review ended with %s, files outside the scope %q (%s); want %s, %q",
					answer.State.ReviewStatus, violating, answer.State.NeedsYouReason, reviewCase.status, reviewCase.violating)
			}
		})
	}
}

// A worker may ask for the review of its own work before its turn is over, and it waits for the answer. The review must not
// wait for the end of that same turn.
func TestProjectFolder_AWorkerThatAsksForItsOwnReviewIsNotHeldBack(test *testing.T) {
	runs := newShopRuns(test)
	worker := runs.boardTaskInTurn(test, "Price list")
	if writeError := writeInSource(runs.folder, "prices.js"); writeError != nil {
		test.Fatal(writeError)
	}
	runs.approve(test, worker.ID, shopGit(test, runs.folder, "rev-parse", "HEAD"))
	asked, cancel := context.WithTimeout(caller.With(context.Background(), string(worker.ID)), shopWait)
	defer cancel()
	_, reviewError := runs.reviews.TriggerReview(asked, harnessloop.TriggerReviewInput{SessionID: worker.ID, CoalesceDuplicate: true})
	if asked.Err() != nil {
		test.Fatal("the review waits for the turn of the worker that waits for the review")
	}
	if reviewError != nil {
		test.Fatal(reviewError)
	}
	if parts := runs.parts(); !strings.Contains(parts, "check") {
		test.Errorf("nothing was checked: %q", parts)
	}
	// The turn of the worker is still open, so the folder is still taken.
	next := runs.mustFile(test, "next", nil)
	time.Sleep(shopQuiet)
	if runs.workers.hasBegun(next.ID) {
		test.Error("the review gave the folder away in the middle of the worker's turn")
	}
	runs.workers.finish(worker.ID)
	runs.waitUntilBegun(test, next.ID)
}

func TestProjectFolder_TheScreenHearsWhoWritesAndWhoWaits(test *testing.T) {
	runs := newShopRuns(test)
	address := runs.overHTTP(test) + "/harness-workplace"
	first := runs.boardTaskInTurn(test, "Price list")
	second := runs.mustFile(test, "Invoice", nil)
	waitUntil(test, "the second task waits", func() bool { return waitingNameOf(runs.stored(test, second.ID)) != "" })

	status, answer := call(test, http.MethodGet, address, nil)
	for _, part := range []string{
		`"working":{"sessionId":"` + string(first.ID) + `","name":"Price list"}`,
		`"waiting":[{"sessionId":"` + string(second.ID) + `","name":"Invoice"}]`,
		`"branch":"work"`, `"branchState":"named"`, `"uncommittedFiles":2`, `"tasksShareFolder":true`,
	} {
		if status != http.StatusOK || !strings.Contains(answer, part) {
			test.Errorf("answer %d does not hold %s: %s", status, part, answer)
		}
	}
	// The user checks out another branch and saves a file in a terminal; the next answer knows both.
	shopGit(test, runs.folder, "checkout", "-b", "main")
	writeShopFile(test, runs.folder, "one-more.js", "x\n")
	_, answer = call(test, http.MethodGet, address, nil)
	for _, part := range []string{`"branch":"main"`, `"uncommittedFiles":3`, "Check out a work branch"} {
		if !strings.Contains(answer, part) {
			test.Errorf("the answer after the change does not hold %s: %s", part, answer)
		}
	}
}

// All tasks share one folder, so every new task changes it. That must not take back the approval of the tasks before it. A
// change that no task made does: nobody has checked the folder with it.
func TestProjectFolder_ALaterTaskDoesNotTakeBackAnApproval(test *testing.T) {
	const ownFile = "src/gift-list.js"
	for name, changedByHand := range map[string]string{"its own file": ownFile, "a file of nobody": "src/unknown.js"} {
		test.Run(name, func(test *testing.T) { checkApprovalInSharedFolder(test, ownFile, changedByHand) })
	}
}

func checkApprovalInSharedFolder(test *testing.T, ownFile, changedByHand string) {
	test.Helper()
	runs := newShopRuns(test)
	runs.work = func(request harnessloop.InitialExecRequest) {
		_ = writeInSource(request.WorktreePath, filepath.Base(ownFile))
	}
	approved := runs.approvedTask(test, "Gift list", runs.folder)
	runs.startAndWait(test, controllers.StartUnifiedRunInput{
		Preset: sqlitestore.HarnessUnifiedPresetQuick, SessionIDs: []domain.SessionID{approved.ID},
	})
	pending := map[domain.SessionID]string{}
	// The watcher acts when it has seen the same change twice.
	statusAfterWatching := func() string {
		for range 3 {
			runHarnessStaleWatcherTick(context.Background(), runs.store, slog.New(slog.DiscardHandler), pending)
		}
		review, readError := runs.store.GetHarnessReviewSnapshot(context.Background(), approved.ID)
		if readError != nil {
			test.Fatal(readError)
		}
		return review.State.ReviewStatus
	}
	if status := statusAfterWatching(); status != sqlitestore.HarnessReviewStatusQAPass {
		test.Fatalf("the task of the run ended with %s, want an approval to watch", status)
	}

	later := runs.boardTaskInTurn(test, "Invoice")
	writeShopFile(test, runs.folder, "src/invoice.js", "x\n")
	if status := statusAfterWatching(); status != sqlitestore.HarnessReviewStatusQAPass {
		test.Errorf("while the next task works, the approved one stands at %s, want %s", status, sqlitestore.HarnessReviewStatusQAPass)
	}
	runs.workers.finish(later.ID)
	waitUntil(test, "the app has noted the end of the next task", func() bool {
		snapshots, openError := harnessloop.TaskSnapshotsForStore(context.Background(), runs.store)
		if openError != nil {
			test.Fatal(openError)
		}
		working, _ := snapshots.FolderWriters(runs.folder)
		return working == nil
	})
	if status := statusAfterWatching(); status != sqlitestore.HarnessReviewStatusQAPass {
		test.Errorf("after the next task the approved one stands at %s, want %s", status, sqlitestore.HarnessReviewStatusQAPass)
	}

	writeShopFile(test, runs.folder, changedByHand, "changed by hand\n")
	if status := statusAfterWatching(); status != sqlitestore.HarnessReviewStatusStale {
		test.Errorf("%s was changed by hand and the task stands at %s, want %s", changedByHand, status, sqlitestore.HarnessReviewStatusStale)
	}
}

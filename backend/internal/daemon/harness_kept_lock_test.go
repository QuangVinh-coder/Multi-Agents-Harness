package daemon

import (
	"context"
	"errors"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/caller"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/controllers"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// rejectedTask is a task of a Quick run that the reviewer never accepts and whose worker cannot be stopped.
type rejectedTask struct {
	sessionID domain.SessionID
	batchID   string
	process   *workerProcess
	// workedOver holds, for every start of the worker, whether the file of the start before was still there.
	workedOver []bool
	// next is another task of the same run that comes after this one.
	next domain.SessionID
}

func (task *rejectedTask) file() string { return "src/" + string(task.sessionID) + ".js" }

// rejectATask lets a run end with such a task.
func (shop *leaveEarlyShop) rejectATask(test *testing.T) *rejectedTask {
	test.Helper()
	task := &rejectedTask{sessionID: shop.chatTask(test, "Price list"), process: startWorkerProcess(test)}
	task.next = shop.chatTask(test, "Invoice")
	shop.rejected = task.sessionID
	shop.work = func(request harnessloop.InitialExecRequest) {
		if request.SessionID == task.sessionID {
			_, isThere := filesIn(test, shop.folder)[task.file()]
			task.workedOver = append(task.workedOver, isThere)
			if len(task.workedOver) == 1 {
				shop.runsWhereNobodyAnswers(test, task.sessionID, task.process)
			}
		}
		if writeError := writeInSource(request.WorktreePath, string(request.SessionID)+".js"); writeError != nil {
			test.Error(writeError)
		}
	}
	ended := shop.startAndWait(test, controllers.StartUnifiedRunInput{
		Preset: sqlitestore.HarnessUnifiedPresetQuick, SessionIDs: []domain.SessionID{task.sessionID, task.next},
	})
	task.batchID = ended.BatchID
	return task
}

func (shop *leaveEarlyShop) nodeOf(test *testing.T, batchID string, sessionID domain.SessionID) sqlitestore.HarnessProductionDAGNode {
	test.Helper()
	plan, readError := shop.store.GetHarnessProductionDAGSnapshot(context.Background(), shopProjectID, batchID)
	if readError != nil {
		test.Fatal(readError)
	}
	for _, node := range plan.Nodes {
		if node.SessionID == sessionID {
			return node
		}
	}
	test.Fatalf("the run %s has no task for %s", batchID, sessionID)
	return sqlitestore.HarnessProductionDAGNode{}
}

// tryAgain is the button "Làm lại" at a task of a run.
func (shop *leaveEarlyShop) tryAgain(test *testing.T, task *rejectedTask) error {
	test.Helper()
	_, replayError := shop.harness.ReplayUnifiedRun(context.Background(), controllers.ReplayUnifiedRunInput{
		ProjectID: shopProjectID, BatchID: task.batchID, FromNodeID: shop.nodeOf(test, task.batchID, task.sessionID).ID,
	})
	return replayError
}

func (shop *leaveEarlyShop) undoOf(test *testing.T, task *rejectedTask) harnessloop.TaskUndoStatus {
	test.Helper()
	undos, listError := shop.harness.ListTaskUndos(context.Background(), shopProjectID, task.batchID)
	if listError != nil {
		test.Fatal(listError)
	}
	for _, undo := range undos {
		if undo.SessionID == task.sessionID {
			return undo
		}
	}
	return harnessloop.TaskUndoStatus{}
}

// wantUndoOwed checks what the Owner finds after a rejected task whose worker goes on.
func (shop *leaveEarlyShop) wantUndoOwed(test *testing.T, task *rejectedTask) {
	test.Helper()
	if content := filesIn(test, shop.folder)[task.file()]; content != madeByATask {
		test.Errorf("the undo changed %s while the worker could still write: %q", task.file(), content)
	}
	undo := shop.undoOf(test, task)
	if undo.State != harnessloop.TaskStateUndoUnfinished || !strings.Contains(undo.Reason, "could not be stopped") {
		test.Errorf("the card of the undo shows %q, %q; want an unfinished undo with the reason", undo.State, undo.Reason)
	}
	if strings.Count(undo.Reason, "is still alive") != 1 {
		test.Errorf("the card of the undo says why the worker goes on more than once, or not at all: %q", undo.Reason)
	}
	if _, hasWorked := filesIn(test, shop.folder)["src/"+string(task.next)+".js"]; hasWorked {
		test.Error("the next task of the run worked beside the worker that goes on")
	}
	node := shop.nodeOf(test, task.batchID, task.sessionID)
	if node.Status != sqlitestore.HarnessDAGNodeBlocked || !strings.Contains(node.BlockReason, "could not be stopped") {
		test.Errorf("the task of the run is %s, %q; want it blocked with the reason", node.Status, node.BlockReason)
	}
	if state := shop.review(test, task.sessionID); state.ActiveRunID == "" || !state.StopNotConfirmed {
		test.Errorf("the folder was given free: run %q, marked %v", state.ActiveRunID, state.StopNotConfirmed)
	}
	lines, readError := shop.harness.ListBatchTraces(context.Background(), sqlitestore.ListHarnessBatchTracesFilter{
		ProjectID: shopProjectID, BatchID: task.batchID, Limit: 200,
	})
	if readError != nil {
		test.Fatal(readError)
	}
	isInTrace := slices.ContainsFunc(lines, func(line sqlitestore.HarnessBatchTrace) bool {
		reason, _ := line.Payload["reason"].(string)
		return line.Status == harnessloop.TraceStatusBlocked && strings.Contains(reason, "could not be stopped")
	})
	if !isInTrace {
		test.Error("the trace of the run has no BLOCKED line about the worker")
	}
}

// wantRefusedWithoutAChange presses "Làm lại" and the start of a review while the worker goes on. Both have to say why, and
// nothing else may be different afterwards.
func (shop *leaveEarlyShop) wantRefusedWithoutAChange(test *testing.T, task *rejectedTask, mayChange func(column string) bool) {
	test.Helper()
	starts := map[string]func() error{
		"the replay": func() error { return shop.tryAgain(test, task) },
		"the review": func() error {
			_, reviewError := shop.reviews.TriggerReview(context.Background(), harnessloop.TriggerReviewInput{SessionID: task.sessionID})
			return reviewError
		},
	}
	for name, start := range starts {
		storedBefore, filesBefore, gitBefore := shop.harnessTables(test), filesIn(test, shop.folder), gitState(test, shop.folder)
		refusal := start()
		var notStopped *harnessloop.WorkerNotStoppedError
		if !errors.As(refusal, &notStopped) || notStopped.TaskName != "Price list" || !strings.Contains(notStopped.Reason, "is still alive") {
			test.Errorf("%s answers %v, want the reason", name, refusal)
		}
		for _, column := range changedColumns(storedBefore, shop.harnessTables(test)) {
			if !mayChange(column) {
				test.Errorf("%s was refused and still changed %s", name, column)
			}
		}
		filesAfter := filesIn(test, shop.folder)
		for file, content := range filesBefore {
			if filesAfter[file] != content {
				test.Errorf("%s was refused and still changed the file %s", name, file)
			}
		}
		if len(filesAfter) != len(filesBefore) || gitState(test, shop.folder) != gitBefore {
			test.Errorf("%s was refused and still changed the folder", name)
		}
	}
	if !task.process.isAlive() {
		test.Error("a process was killed that nobody has proven to belong to the task")
	}
}

// wantOtherRunsStayOut starts another run in the folder. Its task waits for a while and is then blocked with the reason.
func (shop *leaveEarlyShop) wantOtherRunsStayOut(test *testing.T) {
	test.Helper()
	newcomer := shop.chatTask(test, "Delivery note")
	ended := shop.startAndWait(test, controllers.StartUnifiedRunInput{
		Preset: sqlitestore.HarnessUnifiedPresetQuick, SessionIDs: []domain.SessionID{newcomer},
	})
	node := shop.nodeOf(test, ended.BatchID, newcomer)
	if node.Status != sqlitestore.HarnessDAGNodeBlocked || !strings.Contains(node.BlockReason, "Price list") {
		test.Errorf("a task of another run is %s, %q; want it blocked by the worker that goes on", node.Status, node.BlockReason)
	}
	if _, hasWorked := filesIn(test, shop.folder)["src/"+string(newcomer)+".js"]; hasWorked {
		test.Error("a task of another run worked beside the worker that goes on")
	}
}

func nothingMayChange(string) bool { return false }

func TestKeptLock_NothingIsUndoneAndNobodyComesInUntilTheWorkerHasEnded(test *testing.T) {
	for name, restarts := range map[string]bool{"the app goes on": false, "the app is started again": true} {
		test.Run(name, func(test *testing.T) {
			shop := newLeaveEarlyShop(test)
			task := shop.rejectATask(test)
			shop.wantUndoOwed(test, task)
			if !restarts {
				shop.wantOtherRunsStayOut(test) // this one waits for its whole limit, which is long
			}
			boardTask := shop.mustFile(test, "On the board", nil)
			waitUntil(test, "the card of the waiting task says why it waits", func() bool {
				waitsFor := waitingNameOf(shop.stored(test, boardTask.ID))
				return strings.Contains(waitsFor, "Price list") && strings.Contains(waitsFor, "could not be stopped")
			})
			if restarts {
				shop.restartHarness(test)
				interrupted, captureError := shop.coordinator.CaptureStartupRuns(context.Background())
				if captureError != nil || len(interrupted) != 1 {
					test.Fatalf("%d locks of the last start, %v", len(interrupted), captureError)
				}
				if checkError := shop.checkRunsOfLastStart(interrupted); checkError != nil {
					test.Fatal(checkError)
				}
				shop.wantUndoOwed(test, task)
			}
			shop.wantRefusedWithoutAChange(test, task, nothingMayChange)

			// Another program with another number stands for a worker that has started a new process: the reason is a new one.
			firstProcess := task.process
			task.process = startWorkerProcess(test)
			shop.runsWhereNobodyAnswers(test, task.sessionID, task.process)
			firstProcess.end()
			shop.wantRefusedWithoutAChange(test, task, func(column string) bool {
				isReason := strings.HasSuffix(column, ".needs_you_reason") || strings.HasSuffix(column, ".updated_at")
				return strings.HasPrefix(column, "harness_review_states[") && isReason
			})
			time.Sleep(shopQuiet)
			if shop.workers.hasBegun(boardTask.ID) {
				test.Fatal("the task of the board started beside the worker that goes on")
			}

			task.process.end()
			// The task was rejected so often that the CTO has to send it back before the reviewer looks at it again.
			shop.rejected = ""
			shop.coordinator.DefaultAutoCTOFn = func(context.Context, harnessloop.CTORequest) (harnessloop.CTOResult, error) {
				return harnessloop.CTOResult{Decision: harnessloop.CTODecisionRetryFix, Reason: "once more", Provider: "codex", Model: "gpt-6-luna"}, nil
			}
			var foundByBoardTask map[string]string
			shop.workers.work = func(_ domain.SessionID, folder string) {
				foundByBoardTask = filesIn(test, folder)
				if writeError := writeInSource(folder, "board.js"); writeError != nil {
					test.Error(writeError)
				}
			}
			if replayError := shop.tryAgain(test, task); replayError != nil {
				test.Fatalf("the worker has ended, and \"Làm lại\" is refused: %v", replayError)
			}
			shop.waitUntilBegun(test, boardTask.ID)
			shop.workers.finish(boardTask.ID)
			ended, waitError := shop.harness.WaitUnifiedRun(context.Background(), task.batchID)
			if waitError != nil {
				test.Fatal(waitError)
			}
			if next := shop.nodeOf(test, task.batchID, task.next); next.Status != sqlitestore.HarnessDAGNodeDone {
				test.Errorf("the run did not go on with its next task, which is %s: %s, %s", next.Status, ended.Status, ended.ErrorMessage)
			}
			if node := shop.nodeOf(test, task.batchID, task.sessionID); node.Status != sqlitestore.HarnessDAGNodeDone {
				test.Errorf("the task that was tried again is %s (%q), and the run %s: %s", node.Status, node.BlockReason, ended.Status, ended.ErrorMessage)
			}
			if !slices.Equal(task.workedOver, []bool{false, false}) {
				test.Errorf("the worker found its rejected file: %v, want two starts without it", task.workedOver)
			}
			files := filesIn(test, shop.folder)
			if files["src/board.js"] != madeByATask || files[task.file()] != madeByATask {
				test.Errorf("the undo took work away that came after it: %s", namesOf(files))
			}
			if files["index.js"] != "changed by the user\n" || files["older-idea.js"] != "new file of the user\n" {
				test.Errorf("the undo changed a file of the user: %v", files)
			}
			if foundByBoardTask == nil {
				test.Error("the task of the board did no work")
			}
			if state := shop.review(test, task.sessionID); state.ActiveRunID != "" || state.StopNotConfirmed {
				test.Errorf("the lock stays after everything went well: %+v", state)
			}
		})
	}
}

// TestKeptLock_TheOwedUndoComesBeforeAnybodyElse: an undo takes away everything that was not in the folder before the undone
// task. Somebody who may enter before it is done loses his files.
func TestKeptLock_TheOwedUndoComesBeforeAnybodyElse(test *testing.T) {
	// In the second case the review itself finds out that the worker goes on, so its reason speaks of the worker as well.
	for name, whyRejected := range map[string]string{"the reviewer rejects the task": "", "a repair fails": errWorkerGaveUp.Error()} {
		test.Run(name, func(test *testing.T) {
			shop := newLeaveEarlyShop(test)
			if whyRejected != "" {
				shop.coordinator.DefaultAutoFixFn = func(context.Context, harnessloop.FixRequest) error { return errWorkerGaveUp }
			}
			task := shop.rejectATask(test)
			shop.wantUndoOwed(test, task)
			task.process.end()
			// Somebody starts another task of the same folder. That is enough to free it.
			if freeError := shop.harness.defaults.batchRunner.FreeKeptFolder(context.Background(), task.next, ""); freeError != nil {
				test.Fatal(freeError)
			}
			if _, isThere := filesIn(test, shop.folder)[task.file()]; isThere {
				test.Error("the folder is free, and the rejected work is still in it")
			}
			undo := shop.undoOf(test, task)
			if undo.State != harnessloop.TaskStateUndone {
				test.Errorf("the undo counts as %q, %q; want it done", undo.State, undo.Reason)
			}
			speaksOfTheWorker := strings.Contains(undo.Reason, "could not be stopped") || strings.Contains(undo.Reason, "is still alive")
			if undo.Reason == "" || speaksOfTheWorker || !strings.Contains(undo.Reason, whyRejected) {
				test.Errorf("the worker has ended, and the card of the undo says %q; want only why the task was rejected", undo.Reason)
			}
			shop.wantFolderFree(test, task.sessionID, task.process)
		})
	}
}

// TestKeptLock_ASecondPressChangesNothing presses "Làm lại" again while the first press is still trying to stop the worker.
func TestKeptLock_ASecondPressChangesNothing(test *testing.T) {
	shop := newLeaveEarlyShop(test)
	task := shop.rejectATask(test)
	task.process.end()
	shop.rejected = ""
	realStop, isStopping, mayStop := shop.coordinator.ConfirmRunStoppedFn, make(chan struct{}), make(chan struct{})
	var once sync.Once
	shop.coordinator.ConfirmRunStoppedFn = func(requestContext context.Context, state sqlitestore.HarnessReviewState) (bool, string) {
		once.Do(func() { close(isStopping) })
		<-mayStop
		return realStop(requestContext, state)
	}
	firstPress := make(chan error, 1)
	go func() { firstPress <- shop.tryAgain(test, task) }()
	<-isStopping
	storedBefore := shop.harnessTables(test)
	if secondPress := shop.tryAgain(test, task); !errors.Is(secondPress, harnessloop.ErrStudioDAGBatchBusy) {
		test.Errorf("the second press answers %v, want busy", secondPress)
	}
	if changed := changedColumns(storedBefore, shop.harnessTables(test)); len(changed) > 0 {
		test.Errorf("the second press changed %v", changed)
	}
	close(mayStop)
	if firstError := <-firstPress; firstError != nil {
		test.Errorf("the first press answers %v", firstError)
	}
	if _, waitError := shop.harness.WaitUnifiedRun(context.Background(), task.batchID); waitError != nil {
		test.Error(waitError)
	}
	if len(task.workedOver) != 2 {
		test.Errorf("the worker was started %d times, want twice", len(task.workedOver))
	}
}

// TestKeptLock_AfterARestartEverybodyWaitsForTheCheck is about a run that was at work when the app ended. Its lock has no reason
// yet: nobody has tried to stop the worker.
func TestKeptLock_AfterARestartEverybodyWaitsForTheCheck(test *testing.T) {
	for name, isStubborn := range map[string]bool{"the worker lives": true, "the worker is gone": false} {
		test.Run(name, func(test *testing.T) {
			shop := newLeaveEarlyShop(test)
			sessionID, process := shop.chatTask(test, "Price list"), startWorkerProcess(test)
			shop.runsWhereNobodyAnswers(test, sessionID, process)
			_, lockError := shop.store.AcquireHarnessRun(context.Background(), sqlitestore.AcquireHarnessRunInput{
				SessionID: sessionID, RunID: "run-of-the-last-start", Stage: sqlitestore.HarnessStageLint,
				Revision: "revision-1",
			})
			if lockError != nil {
				test.Fatal(lockError)
			}
			shop.restartHarness(test)
			interrupted, captureError := shop.coordinator.CaptureStartupRuns(context.Background())
			if captureError != nil || len(interrupted) != 1 || interrupted[0].ActiveStage != sqlitestore.HarnessStageLint {
				test.Fatalf("locks of the last start: %+v, %v", interrupted, captureError)
			}
			boardTask := shop.mustFile(test, "On the board", nil)
			waitUntil(test, "the card of the waiting task speaks of the check", func() bool {
				return strings.Contains(waitingNameOf(shop.stored(test, boardTask.ID)), "is being checked")
			})
			if !isStubborn {
				process.end()
			}
			if checkError := shop.checkRunsOfLastStart(interrupted); checkError != nil {
				test.Fatal(checkError)
			}
			state := shop.review(test, sessionID)
			if !isStubborn {
				if state.ActiveRunID != "" {
					test.Errorf("the worker has ended, and the folder is still closed by run %q", state.ActiveRunID)
				}
				shop.waitUntilBegun(test, boardTask.ID)
				return
			}
			waitUntil(test, "the card of the waiting task says that the worker goes on", func() bool {
				return strings.Contains(waitingNameOf(shop.stored(test, boardTask.ID)), "could not be stopped")
			})
			if state.ActiveRunID == "" || !state.StopNotConfirmed || !strings.Contains(state.NeedsYouReason, "is still alive") {
				test.Errorf("locked by %q, marked %v, %q", state.ActiveRunID, state.StopNotConfirmed, state.NeedsYouReason)
			}
			if shop.workers.hasBegun(boardTask.ID) || !process.isAlive() {
				test.Errorf("the task of the board began: %v; the worker lives: %v", shop.workers.hasBegun(boardTask.ID), process.isAlive())
			}
		})
	}
}

// TestKeptLock_AWaitingTaskOfTheBoardHoldsNothing checks how a task waits: without the turn of the folder, only as long as
// somebody needs it, and not for a worker that may only read.
func TestKeptLock_AWaitingTaskOfTheBoardHoldsNothing(test *testing.T) {
	shop := newLeaveEarlyShop(test)
	keeper := shop.chatTask(test, "Price list")
	_, keepError := shop.store.KeepHarnessRunLock(context.Background(), keeper, "run-1", "it does not listen")
	if keepError != nil {
		test.Fatal(keepError)
	}
	turns := harnessFirstTurns{store: shop.store}
	waiting := domain.SessionRecord{ID: "waiting", DisplayName: "On the board"}
	project := domain.ProjectRecord{ID: string(shopProjectID), Path: shop.folder}
	waitContext, endWait := context.WithCancel(context.Background())
	told, left := make(chan string, 4), make(chan error, 1)
	go func() {
		_, enterError := turns.Enter(waitContext, waiting, project, func(writerName string) { told <- writerName })
		left <- enterError
	}()
	if waitsFor := <-told; !strings.Contains(waitsFor, "Price list") || !strings.Contains(waitsFor, "it does not listen") {
		test.Errorf("the task says that it waits for %q", waitsFor)
	}
	snapshots, openError := harnessloop.TaskSnapshotsForStore(context.Background(), shop.store)
	if openError != nil {
		test.Fatal(openError)
	}
	folderTurn, isFree, enterError := snapshots.TryFolder(shop.folder, harnessloop.FolderWriter{Name: "the undo"})
	if enterError != nil || !isFree {
		test.Fatalf("the waiting task has the turn of the folder: free=%v, %v", isFree, enterError)
	}
	folderTurn.Release()
	endWait()
	select {
	case leftError := <-left:
		if !errors.Is(leftError, context.Canceled) {
			test.Errorf("the wait ended with %v", leftError)
		}
	case <-time.After(shopWait):
		test.Fatal("the wait goes on after its context has ended")
	}

	_, grantError := shop.store.UpsertHarnessGrant(context.Background(), sqlitestore.UpsertHarnessGrantInput{
		SessionID: keeper, Scope: "READ_ONLY", Role: "EXECUTOR", Model: "gpt-6.2-sol", OwnerOLID: "OL-SHOP", Phase: sqlitestore.HarnessPhase2,
	})
	if grantError != nil {
		test.Fatal(grantError)
	}
	turn, enterError := turns.TryEnter(context.Background(), waiting, project)
	if enterError != nil || turn == nil {
		test.Fatalf("a worker that may only read holds the task back: %v, %v", turn, enterError)
	}
	turn.End(context.Background())
}

// TestKeptLock_AWorkerCannotFreeTheFolderFromItself covers a worker that asks for a review of its own work while its lock is kept.
func TestKeptLock_AWorkerCannotFreeTheFolderFromItself(test *testing.T) {
	shop := newLeaveEarlyShop(test)
	sessionID, process := shop.chatTask(test, "Price list"), startWorkerProcess(test)
	shop.runsWhereNobodyAnswers(test, sessionID, process)
	if _, keepError := shop.store.KeepHarnessRunLock(context.Background(), sessionID, "run-1", "it does not listen"); keepError != nil {
		test.Fatal(keepError)
	}
	storedBefore := shop.harnessTables(test)
	_, reviewError := shop.reviews.TriggerReview(caller.With(context.Background(), string(sessionID)), harnessloop.TriggerReviewInput{SessionID: sessionID})
	if !errors.Is(reviewError, harnessloop.ErrWorkerTurnFirst) {
		test.Errorf("the worker hears %v, want that its turn has to end first", reviewError)
	}
	if changed := changedColumns(storedBefore, shop.harnessTables(test)); len(changed) > 0 {
		test.Errorf("the refused start changed %v", changed)
	}
}

package daemon

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

var errWorkerGaveUp = errors.New("the worker gave up")

// earlyEnd is one way in which a review ends without a verdict while its worker is there.
type earlyEnd struct {
	name string
	// prepare makes the review end that way. Atwork has to be called in the turn that ends it.
	prepare func(shop *leaveEarlyShop, input *harnessloop.TriggerReviewInput, atWork func() error)
	// answers is the error of the review; nil when the card says everything.
	answers error
	// reason is a part of what the Owner reads on the card; empty for a stop that the Owner asked for.
	reason string
}

func failedChecks(context.Context, string, string, string, time.Duration, func(int)) (harnessloop.LintTestResult, error) {
	return harnessloop.LintTestResult{Passed: false, Output: "a check is red", Digest: "red"}, nil
}

func earlyEnds() []earlyEnd {
	return []earlyEnd{
		{name: "the first turn fails", reason: "Initial Executor turn failed", prepare: func(_ *leaveEarlyShop, input *harnessloop.TriggerReviewInput, atWork func() error) {
			input.InitialExecFn = func(context.Context, harnessloop.InitialExecRequest) error {
				return errors.Join(atWork(), errWorkerGaveUp)
			}
		}},
		{name: "a repair fails", reason: "Executor auto-fix failed", prepare: func(shop *leaveEarlyShop, input *harnessloop.TriggerReviewInput, atWork func() error) {
			shop.coordinator.RunLintFn = failedChecks
			input.AutoFixFn = func(context.Context, harnessloop.FixRequest) error { return errors.Join(atWork(), errWorkerGaveUp) }
		}},
		{name: "files outside the Grant stay", reason: "Executor scope cleanup failed", prepare: func(shop *leaveEarlyShop, input *harnessloop.TriggerReviewInput, atWork func() error) {
			input.InitialExecFn = func(context.Context, harnessloop.InitialExecRequest) error {
				return os.WriteFile(filepath.Join(shop.folder, "outside.txt"), []byte(madeByATask), 0o644)
			}
			input.AutoFixFn = func(context.Context, harnessloop.FixRequest) error { return errors.Join(atWork(), errWorkerGaveUp) }
		}},
		{name: "a repair for the CTO fails", reason: "Executor retry after CTO arbitration failed", prepare: func(shop *leaveEarlyShop, input *harnessloop.TriggerReviewInput, atWork func() error) {
			sendToTheCTO(shop, input)
			repairs := 0
			input.AutoFixFn = func(context.Context, harnessloop.FixRequest) error {
				repairs++
				if repairs < sqlitestore.HarnessEscalationCap {
					return nil
				}
				return errors.Join(atWork(), errWorkerGaveUp)
			}
		}},
		{name: "a fresh repair for the CTO fails", reason: "Fresh-session Executor retry after CTO arbitration failed", prepare: func(shop *leaveEarlyShop, input *harnessloop.TriggerReviewInput, atWork func() error) {
			sendToTheCTO(shop, input) // the same finding twice: the CTO wants a worker with an empty memory
			input.AutoFixFreshSessionFn = func(context.Context, harnessloop.FreshSessionFixRequest) error {
				return errors.Join(atWork(), errWorkerGaveUp)
			}
		}},
		{name: "the Owner stops it after the first turn", answers: harnessloop.ErrCutoffReached, prepare: func(_ *leaveEarlyShop, input *harnessloop.TriggerReviewInput, atWork func() error) {
			hasWorked := false
			input.InitialExecFn = func(context.Context, harnessloop.InitialExecRequest) error {
				hasWorked = true
				return atWork()
			}
			input.ShouldStopFn = func() bool { return hasWorked }
		}},
		{name: "the Owner stops it before a repair", answers: harnessloop.ErrCutoffReached, prepare: func(shop *leaveEarlyShop, input *harnessloop.TriggerReviewInput, atWork func() error) {
			hasChecked := false
			input.InitialExecFn = func(context.Context, harnessloop.InitialExecRequest) error { return nil }
			shop.coordinator.RunLintFn = func(requestContext context.Context, folder, lintCommand, testCommand string, limit time.Duration, began func(int)) (harnessloop.LintTestResult, error) {
				hasChecked = true
				if workError := atWork(); workError != nil {
					return harnessloop.LintTestResult{}, workError
				}
				return failedChecks(requestContext, folder, lintCommand, testCommand, limit, began)
			}
			input.ShouldStopFn = func() bool { return hasChecked }
		}},
	}
}

// sendToTheCTO lets the reviewer reject everything until the CTO decides, who sends the work back once more.
func sendToTheCTO(shop *leaveEarlyShop, input *harnessloop.TriggerReviewInput) {
	shop.rejected = input.SessionID
	input.AutoCTOFn = func(context.Context, harnessloop.CTORequest) (harnessloop.CTOResult, error) {
		return harnessloop.CTOResult{Decision: harnessloop.CTODecisionRetryFix, Reason: "once more", Provider: "codex", Model: "gpt-6-luna"}, nil
	}
}

func (shop *leaveEarlyShop) endEarly(test *testing.T, end earlyEnd, sessionID domain.SessionID, atWork func() error) {
	test.Helper()
	input := harnessloop.TriggerReviewInput{SessionID: sessionID, RequireInitialExec: true}
	end.prepare(shop, &input, atWork)
	_, reviewError := shop.coordinator.TriggerReview(context.Background(), input)
	if !errors.Is(reviewError, end.answers) || (end.answers == nil && reviewError != nil) {
		test.Fatalf("the review answers %v, want %v", reviewError, end.answers)
	}
}

func TestLeaveEarly_AWorkerThatCannotBeStoppedKeepsTheFolder(test *testing.T) {
	shop := newLeaveEarlyShop(test)
	usualCheck, usualRepair := shop.coordinator.RunLintFn, shop.coordinator.DefaultAutoFixFn
	for _, end := range earlyEnds() {
		test.Run(end.name, func(test *testing.T) {
			shop.coordinator.RunLintFn, shop.coordinator.DefaultAutoFixFn = usualCheck, usualRepair
			sessionID, process := shop.chatTask(test, end.name), startWorkerProcess(test)
			var filesBefore map[string]string
			shop.endEarly(test, end, sessionID, func() error {
				shop.runsWhereNobodyAnswers(test, sessionID, process)
				workError := writeInSource(shop.folder, "half-done.js")
				filesBefore = filesIn(test, shop.folder)
				return workError
			})
			shop.wantFolderClosed(test, sessionID, process, filesBefore)
			if reason := shop.review(test, sessionID).NeedsYouReason; !strings.Contains(reason, end.reason) {
				test.Errorf("the card does not say why the review ended: %q, want %q", reason, end.reason)
			}

			process.end()
			freeError := shop.harness.defaults.batchRunner.FreeKeptFolder(context.Background(), sessionID, "")
			if freeError != nil {
				test.Fatalf("the worker has ended, and the folder stays closed: %v", freeError)
			}
			shop.wantFolderFree(test, sessionID, process)
			_ = os.Remove(filepath.Join(shop.folder, "outside.txt"))
		})
	}
}

func TestLeaveEarly_TheQuestionIsReadThenTheWorkerStopsThenTheFolderIsFree(test *testing.T) {
	const question = "Which currency shall the price list use?"
	shop := newLeaveEarlyShop(test)
	usualCheck, usualRepair, realStop := shop.coordinator.RunLintFn, shop.coordinator.DefaultAutoFixFn, shop.coordinator.ConfirmRunStoppedFn
	for _, end := range earlyEnds() {
		test.Run(end.name, func(test *testing.T) {
			shop.coordinator.RunLintFn, shop.coordinator.DefaultAutoFixFn = usualCheck, usualRepair
			sessionID, process := shop.chatTask(test, end.name), startWorkerProcess(test)
			stops := 0
			shop.coordinator.ConfirmRunStoppedFn = func(requestContext context.Context, state sqlitestore.HarnessReviewState) (bool, string) {
				stops++
				stored := shop.review(test, sessionID)
				if !strings.Contains(stored.NeedsYouReason, question) {
					test.Errorf("the worker is stopped before its question is on the card: %q", stored.NeedsYouReason)
				}
				if stored.ActiveRunID == "" {
					test.Error("the folder is free before the worker is stopped")
				}
				// What the daemon does when a chat ends: the question can never be answered any more.
				if closeError := shop.store.FailPendingInputs(context.Background(), conversationOf(sessionID), time.Now().UTC()); closeError != nil {
					test.Error(closeError)
				}
				return realStop(requestContext, state)
			}
			shop.endEarly(test, end, sessionID, func() error {
				return errors.Join(shop.noteProcess(sessionID, process), shop.ask(sessionID, question))
			})
			if stops != 1 {
				test.Errorf("the worker was stopped %d times, want once", stops)
			}
			shop.wantFolderFree(test, sessionID, process)
			state := shop.review(test, sessionID)
			if state.ReviewStatus != sqlitestore.HarnessReviewStatusNeedsYou || !strings.Contains(state.NeedsYouReason, question) {
				test.Errorf("the card shows %s %q, want the question", state.ReviewStatus, state.NeedsYouReason)
			}
			session, _, readError := shop.store.GetSession(context.Background(), sessionID)
			if readError != nil || session.Activity.State != domain.ActivityExited {
				test.Errorf("the session of the stopped worker is noted as %q, so the next message would not wake it: %v", session.Activity.State, readError)
			}
			_ = os.Remove(filepath.Join(shop.folder, "outside.txt"))
		})
	}
}

// TestKeptLock_AfterARestartTheOwedUndoComesFirst: the app ends while a rejected task waits for its worker, the worker ends too,
// and the app is started again. Nobody presses anything. A task of the board that waited must not start in the rejected work:
// the undo, when it comes later, takes away everything that was not in the folder before the rejected task.
func TestKeptLock_AfterARestartTheOwedUndoComesFirst(test *testing.T) {
	shop := newLeaveEarlyShop(test)
	task := shop.rejectATask(test)
	shop.wantUndoOwed(test, task)
	shop.restartHarness(test)
	interrupted, captureError := shop.coordinator.CaptureStartupRuns(context.Background())
	if captureError != nil {
		test.Fatal(captureError)
	}
	boardTask := shop.mustFile(test, "On the board", nil)
	waitUntil(test, "the task of the board waits", func() bool { return waitingNameOf(shop.stored(test, boardTask.ID)) != "" })
	var foundByBoardTask map[string]string
	shop.workers.work = func(_ domain.SessionID, folder string) {
		foundByBoardTask = filesIn(test, folder)
		if writeError := writeInSource(folder, "board.js"); writeError != nil {
			test.Error(writeError)
		}
	}
	task.process.end()
	if checkError := shop.checkRunsOfLastStart(interrupted); checkError != nil {
		test.Fatal(checkError)
	}
	shop.waitUntilBegun(test, boardTask.ID)
	shop.workers.finish(boardTask.ID)
	if _, isThere := foundByBoardTask[task.file()]; foundByBoardTask == nil || isThere {
		test.Errorf("the task of the board started in the rejected work: %s", namesOf(foundByBoardTask))
	}
	if undo := shop.undoOf(test, task); undo.State != harnessloop.TaskStateUndone {
		test.Errorf("after the start of the app the undo counts as %q, %q; want it done", undo.State, undo.Reason)
	}

	shop.rejected = ""
	shop.coordinator.DefaultAutoCTOFn = func(context.Context, harnessloop.CTORequest) (harnessloop.CTOResult, error) {
		return harnessloop.CTOResult{Decision: harnessloop.CTODecisionRetryFix, Reason: "once more", Provider: "codex", Model: "gpt-6-luna"}, nil
	}
	if replayError := shop.tryAgain(test, task); replayError != nil {
		test.Fatal(replayError)
	}
	if _, waitError := shop.harness.WaitUnifiedRun(context.Background(), task.batchID); waitError != nil {
		test.Fatal(waitError)
	}
	if files := filesIn(test, shop.folder); files["src/board.js"] != madeByATask || files[task.file()] != madeByATask {
		test.Errorf("\"Làm lại\" took the work of the board task away, or did none: %s", namesOf(files))
	}
}

// TestKeptLock_AfterARestartTheUndoWaitsForAQuietFolder: the worker of the rejected task has ended, but somebody else may write in
// the folder. Undoing beside him would mix both works, and a folder that is given free now would let the next task in.
func TestKeptLock_AfterARestartTheUndoWaitsForAQuietFolder(test *testing.T) {
	for name, isWorker := range map[string]bool{"another worker there cannot be stopped": true, "another task is at work there": false} {
		test.Run(name, func(test *testing.T) {
			shop := newLeaveEarlyShop(test)
			task := shop.rejectATask(test)
			shop.wantUndoOwed(test, task)
			background := context.Background()
			var leaveFolder func()
			if isWorker {
				other, otherProcess := shop.chatTask(test, "Stock list"), startWorkerProcess(test)
				shop.runsWhereNobodyAnswers(test, other, otherProcess)
				if _, keepError := shop.store.KeepHarnessRunLock(background, other, "run-of-the-other", "it does not listen"); keepError != nil {
					test.Fatal(keepError)
				}
				leaveFolder = otherProcess.end
			}
			shop.restartHarness(test)
			interrupted, captureError := shop.coordinator.CaptureStartupRuns(background)
			if captureError != nil {
				test.Fatal(captureError)
			}
			if !isWorker {
				snapshots, openError := harnessloop.TaskSnapshotsForStore(background, shop.store)
				if openError != nil {
					test.Fatal(openError)
				}
				folderTurn, isFree, enterError := snapshots.TryFolder(shop.folder, harnessloop.FolderWriter{Name: "On the board"})
				if enterError != nil || !isFree {
					test.Fatalf("the folder is taken: %v", enterError)
				}
				leaveFolder = folderTurn.Release
			}
			task.process.end()
			checkError := shop.checkRunsOfLastStart(interrupted)
			if (checkError != nil) == isWorker {
				test.Errorf("the check at the start answers %v", checkError)
			}
			if _, isThere := filesIn(test, shop.folder)[task.file()]; !isThere {
				test.Error("the undo changed the folder beside somebody who is at work there")
			}
			kept, listError := shop.store.KeptHarnessLocks(background)
			if listError != nil || len(kept) != 1 {
				test.Fatalf("%d locks keep the folder closed, want one: %v", len(kept), listError)
			}
			if !isWorker && !strings.Contains(kept[0].WhyNotStopped, "another task is at work there") {
				test.Errorf("the folder stays closed because %q", kept[0].WhyNotStopped)
			}

			leaveFolder()
			if freeError := shop.harness.defaults.batchRunner.FreeKeptFolder(background, task.next, ""); freeError != nil {
				test.Fatal(freeError)
			}
			if undo := shop.undoOf(test, task); undo.State != harnessloop.TaskStateUndone {
				test.Errorf("the folder is quiet, and the undo counts as %q, %q; want it done", undo.State, undo.Reason)
			}
			shop.wantFolderFree(test, task.sessionID, task.process)
		})
	}
}

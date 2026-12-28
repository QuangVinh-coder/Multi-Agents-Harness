package daemon

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/caller"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/controllers"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// countStops counts how often the Harness tries to stop a worker from now on.
func (shop *leaveEarlyShop) countStops() *atomic.Int32 {
	stops, realStop := &atomic.Int32{}, shop.coordinator.ConfirmRunStoppedFn
	shop.coordinator.ConfirmRunStoppedFn = func(requestContext context.Context, state sqlitestore.HarnessReviewState) (bool, string) {
		stops.Add(1)
		return realStop(requestContext, state)
	}
	return stops
}

// openTurn begins a turn of the worker the way a message in its chat does.
func (shop *leaveEarlyShop) openTurn(sessionID domain.SessionID, turnID string) error {
	background, now := context.Background(), time.Now().UTC()
	_, appendError := shop.store.AppendUserMessage(background, conversationOf(sessionID), sessionID, "generation-1", domain.ConversationMessage{
		ID: "message-" + turnID, Origin: domain.MessageOriginAutomation, Text: "go", ClientMessageID: "client-" + turnID,
	}, turnID, now)
	return errors.Join(appendError, shop.store.BindTurnToProvider(background, turnID, "provider-"+turnID, now))
}

// commitTheUsersFiles leaves nothing in the folder that a review could take for the work of a task.
func (shop *leaveEarlyShop) commitTheUsersFiles(test *testing.T) {
	test.Helper()
	shopGit(test, shop.folder, "add", "-A")
	shopGit(test, shop.folder, "commit", "-m", "what the user had in work")
}

func (shop *leaveEarlyShop) endTurn(turnID string) error {
	return shop.store.SettleTurnByID(context.Background(), turnID, domain.TurnStateCompleted, "", time.Now().UTC())
}

// TestKeptLock_ADoubleClickDuringAReviewStopsNobody presses every button that can free a kept folder while a normal review is at work.
func TestKeptLock_ADoubleClickDuringAReviewStopsNobody(test *testing.T) {
	shop := newLeaveEarlyShop(test)
	stops := shop.countStops()
	sessionID, process := shop.chatTask(test, "Price list"), startWorkerProcess(test)
	begun, mayFinish := make(chan struct{}), make(chan struct{})
	shop.work = func(harnessloop.InitialExecRequest) {
		if noteError := shop.noteProcess(sessionID, process); noteError != nil {
			test.Error(noteError)
		}
		close(begun)
		<-mayFinish
	}
	run := shop.startQuick(test, sessionID)
	<-begun
	storedBefore := shop.harnessTables(test)
	_, reviewError := shop.reviews.TriggerReview(context.Background(), harnessloop.TriggerReviewInput{SessionID: sessionID})
	if !errors.Is(reviewError, sqlitestore.ErrHarnessRunBusy) {
		test.Errorf("the second start of a review answers %v, want busy", reviewError)
	}
	_, replayError := shop.harness.ReplayUnifiedRun(context.Background(), controllers.ReplayUnifiedRunInput{
		ProjectID: shopProjectID, BatchID: run.BatchID, FromPhase: sqlitestore.HarnessDAGPhaseNoSpecialistExec,
	})
	if !errors.Is(replayError, harnessloop.ErrStudioDAGBatchBusy) {
		test.Errorf("\"Làm lại\" at a run that works answers %v, want busy", replayError)
	}
	if freeError := shop.harness.defaults.batchRunner.FreeKeptFolder(context.Background(), sessionID, ""); freeError != nil {
		test.Errorf("a folder with a normal lock is taken for a closed one: %v", freeError)
	}
	if stops.Load() != 0 || !process.isAlive() {
		test.Errorf("the worker was told to stop %d times, and it lives: %v", stops.Load(), process.isAlive())
	}
	if changed := changedColumns(storedBefore, shop.harnessTables(test)); len(changed) > 0 {
		test.Errorf("the refused buttons changed %v", changed)
	}
	close(mayFinish)
	ended, waitError := shop.harness.WaitUnifiedRun(context.Background(), run.BatchID)
	if waitError != nil || ended.Status != sqlitestore.HarnessUnifiedStatusCompleted {
		test.Errorf("the review did not go on to its end: %s %s, %v", ended.Status, ended.ErrorMessage, waitError)
	}
}

// TestKeptLock_ARefusedReviewForgetsNoFailedChecks is about another task in a closed folder. A start by the Owner lets the check
// commands run again; a start that is refused must not.
func TestKeptLock_ARefusedReviewForgetsNoFailedChecks(test *testing.T) {
	shop := newLeaveEarlyShop(test)
	shop.commitTheUsersFiles(test)
	usualCheck := shop.coordinator.RunLintFn
	shop.coordinator.RunLintFn = failedChecks
	sessionID := shop.chatTask(test, "Invoice")
	if _, reviewError := shop.reviews.TriggerReview(context.Background(), harnessloop.TriggerReviewInput{SessionID: sessionID}); reviewError != nil {
		test.Fatal(reviewError)
	}
	if attempts := shop.review(test, sessionID).LintAttempts; attempts != sqlitestore.HarnessMaxLintAttempts {
		test.Fatalf("the checks failed %d times, want %d", attempts, sqlitestore.HarnessMaxLintAttempts)
	}
	keeper, process := shop.chatTask(test, "Price list"), startWorkerProcess(test)
	shop.runsWhereNobodyAnswers(test, keeper, process)
	if _, keepError := shop.store.KeepHarnessRunLock(context.Background(), keeper, "run-1", "it does not listen"); keepError != nil {
		test.Fatal(keepError)
	}
	_, refusal := shop.reviews.TriggerReview(context.Background(), harnessloop.TriggerReviewInput{SessionID: sessionID})
	var notStopped *harnessloop.WorkerNotStoppedError
	if !errors.As(refusal, &notStopped) || notStopped.TaskName != "Price list" {
		test.Errorf("the start answers %v, want the name of the task whose worker goes on", refusal)
	}
	if attempts := shop.review(test, sessionID).LintAttempts; attempts != sqlitestore.HarnessMaxLintAttempts {
		test.Errorf("the refused start forgot the failed checks: %d", attempts)
	}

	process.end()
	shop.coordinator.RunLintFn = usualCheck
	reviewed, reviewError := shop.reviews.TriggerReview(context.Background(), harnessloop.TriggerReviewInput{SessionID: sessionID})
	if reviewError != nil || reviewed.State.ReviewStatus != sqlitestore.HarnessReviewStatusQAPass {
		test.Errorf("after the worker has ended the review says %s (%q), %v", reviewed.State.ReviewStatus, reviewed.State.NeedsYouReason, reviewError)
	}
}

// TestLeaveEarly_AWorkerThatAskedForTheReviewHearsTheAnswer covers the one worker that is not stopped: it called the review from
// its own turn and waits for the answer. In a later turn it is a worker like every other one.
func TestLeaveEarly_AWorkerThatAskedForTheReviewHearsTheAnswer(test *testing.T) {
	cases := []struct {
		name string
		// asks says whether the worker or the Owner starts the review.
		workerAsks bool
		// nextTurn: the repair of the review is a new turn, as it is with every real worker.
		nextTurn  bool
		wantStops int32
	}{
		{name: "in the turn in which it asked", workerAsks: true},
		{name: "in a later turn", workerAsks: true, nextTurn: true, wantStops: 1},
		{name: "the Owner asked", wantStops: 1},
	}
	for _, one := range cases {
		test.Run(one.name, func(test *testing.T) {
			shop := newLeaveEarlyShop(test)
			shop.commitTheUsersFiles(test)
			stops := shop.countStops()
			shop.coordinator.RunLintFn = failedChecks
			sessionID, process := shop.chatTask(test, "Price list"), startWorkerProcess(test)
			if turnError := shop.openTurn(sessionID, "turn-1"); turnError != nil {
				test.Fatal(turnError)
			}
			shop.coordinator.DefaultAutoFixFn = func(context.Context, harnessloop.FixRequest) error {
				workError := shop.noteProcess(sessionID, process)
				if one.nextTurn {
					workError = errors.Join(workError, shop.endTurn("turn-1"), shop.openTurn(sessionID, "turn-2"))
				}
				return errors.Join(workError, errWorkerGaveUp)
			}
			requestContext := context.Background()
			if one.workerAsks {
				requestContext = caller.With(requestContext, string(sessionID))
			}
			reviewed, reviewError := shop.reviews.TriggerReview(requestContext, harnessloop.TriggerReviewInput{SessionID: sessionID})
			if reviewError != nil || !strings.Contains(reviewed.State.NeedsYouReason, "Executor auto-fix failed") {
				test.Errorf("the answer is %s (%q), %v", reviewed.State.ReviewStatus, reviewed.State.NeedsYouReason, reviewError)
			}
			if stops.Load() != one.wantStops || process.isAlive() != (one.wantStops == 0) {
				test.Errorf("the worker was stopped %d times, want %d; it lives: %v", stops.Load(), one.wantStops, process.isAlive())
			}
			shop.wantFolderFree(test, sessionID, nil)
		})
	}
}

// TestLeaveEarly_WhatTheWorkerReportedStaysOnTheCard: nothing that the Harness finds out by itself says as much as the worker's
// own words.
func TestLeaveEarly_WhatTheWorkerReportedStaysOnTheCard(test *testing.T) {
	const reported, asked = "The price of the second table is missing", "May I run the tests?"
	shop := newLeaveEarlyShop(test)
	sessionID, process := shop.chatTask(test, "Price list"), startWorkerProcess(test)
	_, reviewError := shop.coordinator.TriggerReview(context.Background(), harnessloop.TriggerReviewInput{
		SessionID: sessionID, RequireInitialExec: true,
		InitialExecFn: func(context.Context, harnessloop.InitialExecRequest) error {
			runID := shop.review(test, sessionID).ActiveRunID
			_, reportError := shop.store.MarkNeedsYouKeepLock(context.Background(), sessionID, runID, reported, nil)
			return errors.Join(reportError, shop.noteProcess(sessionID, process), shop.ask(sessionID, asked), errWorkerGaveUp)
		},
	})
	if reviewError != nil {
		test.Fatal(reviewError)
	}
	if reason := shop.review(test, sessionID).NeedsYouReason; reason != reported {
		test.Errorf("the card says %q, want the words of the worker", reason)
	}
	shop.wantFolderFree(test, sessionID, process)
}

// TestLeaveEarly_AWorkerThatReportsThatItIsBlockedIsStoppedToo: its report frees the lock in the middle of its own turn, so the
// review has to look after the worker without a lock.
func TestLeaveEarly_AWorkerThatReportsThatItIsBlockedIsStoppedToo(test *testing.T) {
	const missing = "the test database is not installed"
	for name, isStubborn := range map[string]bool{"it listens": false, "it does not listen": true} {
		test.Run(name, func(test *testing.T) {
			shop := newLeaveEarlyShop(test)
			sessionID := shop.chatTask(test, "Price list")
			var process *workerProcess
			if isStubborn {
				process = startWorkerProcess(test)
				shop.runsWhereNobodyAnswers(test, sessionID, process)
			} else {
				process = startChatHost(test, shop.dataDir, sessionID)
			}
			_, reviewError := shop.coordinator.TriggerReview(context.Background(), harnessloop.TriggerReviewInput{
				SessionID: sessionID, RequireInitialExec: true,
				InitialExecFn: func(requestContext context.Context, _ harnessloop.InitialExecRequest) error {
					_, reportError := shop.coordinator.ReportBlockedWithEvidence(requestContext, harnessloop.ReportBlockedWithEvidenceInput{
						SessionID: sessionID, Report: harnessloop.EscapeHatchReport{Code: "ENV_BLOCKED", Summary: missing},
					})
					return reportError
				},
			})
			if reviewError != nil {
				test.Errorf("the review answers %v, want that the card says everything", reviewError)
			}
			state := shop.review(test, sessionID)
			if state.ReviewStatus != harnessloop.ReviewStatusBlockedWithEvidence {
				test.Errorf("the task counts as %s, want blocked by its worker", state.ReviewStatus)
			}
			if !isStubborn {
				if state.NeedsYouReason != "" {
					test.Errorf("%q hides the report of the worker", state.NeedsYouReason)
				}
				shop.wantFolderFree(test, sessionID, process)
				return
			}
			if !strings.Contains(state.NeedsYouReason, missing) {
				test.Errorf("the card lost the report of the worker: %q", state.NeedsYouReason)
			}
			if state.ActiveRunID == "" || !state.StopNotConfirmed || !strings.Contains(state.NeedsYouReason, "is still alive") {
				test.Errorf("the folder stays open for the next task: run %q, marked %v, %q", state.ActiveRunID, state.StopNotConfirmed, state.NeedsYouReason)
			}
		})
	}
}

// TestLeaveEarly_AReviewWithoutAVerdictLeavesNoWorkerBehind covers the two ends that also store how the review ended: the reviewer
// says "I cannot check this", and the check commands cannot run at all.
func TestLeaveEarly_AReviewWithoutAVerdictLeavesNoWorkerBehind(test *testing.T) {
	errCannotCheck := errors.New("the app does not start here")
	ends := map[string]func(shop *leaveEarlyShop, atWork func()){
		"the reviewer cannot check": func(shop *leaveEarlyShop, atWork func()) {
			shop.coordinator.DefaultAutoQAFn = func(context.Context, harnessloop.QARequest) (harnessloop.QAResult, error) {
				atWork()
				return harnessloop.QAResult{Status: sqlitestore.HarnessRoundStatusQABlocked, Summary: errCannotCheck.Error()}, nil
			}
		},
		"the check commands cannot run": func(shop *leaveEarlyShop, atWork func()) {
			shop.coordinator.RunLintFn = func(context.Context, string, string, string, time.Duration, func(int)) (harnessloop.LintTestResult, error) {
				atWork()
				return harnessloop.LintTestResult{}, errCannotCheck
			}
		},
	}
	for name, prepare := range ends {
		for _, isStubborn := range []bool{false, true} {
			test.Run(fmt.Sprintf("%s, stubborn worker %v", name, isStubborn), func(test *testing.T) {
				shop := newLeaveEarlyShop(test)
				sessionID, process := shop.chatTask(test, "Price list"), startWorkerProcess(test)
				var filesBefore map[string]string
				prepare(shop, func() {
					filesBefore = filesIn(test, shop.folder)
					if isStubborn {
						shop.runsWhereNobodyAnswers(test, sessionID, process)
					} else if noteError := shop.noteProcess(sessionID, process); noteError != nil {
						test.Error(noteError)
					}
				})
				_, reviewError := shop.coordinator.TriggerReview(context.Background(), harnessloop.TriggerReviewInput{SessionID: sessionID, RequireInitialExec: true})
				if reviewError != nil && !errors.Is(reviewError, errCannotCheck) {
					test.Errorf("the review answers %v", reviewError)
				}
				if !isStubborn {
					shop.wantFolderFree(test, sessionID, process)
					return
				}
				shop.wantFolderClosed(test, sessionID, process, filesBefore)
				if reason := shop.review(test, sessionID).NeedsYouReason; !strings.Contains(reason, errCannotCheck.Error()) {
					test.Errorf("the card does not say why the review ended: %q", reason)
				}
			})
		}
	}
}

// TestLeaveEarly_ARejectedTaskIsUndoneAfterItsWorkerHasStopped is the usual case of a rejection: the worker ends when it is told to.
func TestLeaveEarly_ARejectedTaskIsUndoneAfterItsWorkerHasStopped(test *testing.T) {
	shop := newLeaveEarlyShop(test)
	sessionID := shop.chatTask(test, "Price list")
	shop.rejected = sessionID
	host := startChatHost(test, shop.dataDir, sessionID)
	madeFile := "src/" + string(sessionID) + ".js"
	realStop, stops := shop.coordinator.ConfirmRunStoppedFn, 0
	shop.coordinator.ConfirmRunStoppedFn = func(requestContext context.Context, state sqlitestore.HarnessReviewState) (bool, string) {
		stops++
		if _, isThere := filesIn(test, shop.folder)[madeFile]; !isThere && stops == 1 {
			test.Error("the files were taken back before the worker was stopped")
		}
		return realStop(requestContext, state)
	}
	ended := shop.startAndWait(test, controllers.StartUnifiedRunInput{
		Preset: sqlitestore.HarnessUnifiedPresetQuick, SessionIDs: []domain.SessionID{sessionID},
	})
	if stops == 0 || host.livesOn() {
		test.Errorf("the worker was stopped %d times, and it lives: %v", stops, host.isAlive())
	}
	if _, isThere := filesIn(test, shop.folder)[madeFile]; isThere {
		test.Error("the rejected work is still in the folder")
	}
	if node := shop.nodeOf(test, ended.BatchID, sessionID); node.Status != harnessloop.StudioDAGNodeStatusQuarantined {
		test.Errorf("the rejected task ended as %s, %q", node.Status, node.BlockReason)
	}
	shop.wantFolderFree(test, sessionID, host)
}

// TestRedTeamRepair_NeedsTheFolderForItself covers the repair that a worker gets after the red-team test of a run.
func TestRedTeamRepair_NeedsTheFolderForItself(test *testing.T) {
	const batchID = "attacked"
	prepare := func(test *testing.T) (*leaveEarlyShop, domain.SessionID, *workerProcess, func() (string, error)) {
		test.Helper()
		shop := newLeaveEarlyShop(test)
		sessionID, process := shop.chatTask(test, "Price list"), startWorkerProcess(test)
		_, saveError := shop.store.UpsertHarnessProductionDAGNode(context.Background(), sqlitestore.UpsertHarnessProductionDAGNodeInput{
			ID: "node-1", ProjectID: shopProjectID, BatchID: batchID, PhaseNo: sqlitestore.HarnessDAGPhaseNoSpecialistExec,
			GuildID: "guild.pipeline_tooling", Title: "Price list", TaskPrompt: "do it", AllowedFilesScope: shopScope, SessionID: sessionID,
		})
		if saveError != nil {
			test.Fatal(saveError)
		}
		repair := func() (string, error) {
			return shop.harness.buildRedTeamRepairFn(shopProjectID, batchID, shop.folder)(context.Background(), harnessloop.GuildRedTeamRepairOrder{
				GuildID: "guild.pipeline_tooling", RepairPrompt: "close the hole",
			})
		}
		return shop, sessionID, process, repair
	}
	test.Run("without the lock nobody repairs", func(test *testing.T) {
		shop, _, _, repair := prepare(test)
		keeper := shop.chatTask(test, "Invoice")
		if _, keepError := shop.store.KeepHarnessRunLock(context.Background(), keeper, "run-1", "it does not listen"); keepError != nil {
			test.Fatal(keepError)
		}
		repairs := 0
		shop.coordinator.DefaultAutoFixFn = func(context.Context, harnessloop.FixRequest) error {
			repairs++
			return nil
		}
		_, repairError := repair()
		if repairs != 0 || repairError == nil || !strings.Contains(repairError.Error(), "is not free") {
			test.Errorf("%d repairs beside a worker that goes on, the answer is %v", repairs, repairError)
		}
	})
	for name, isStubborn := range map[string]bool{"a failed repair stops its worker": false, "a failed repair whose worker goes on": true} {
		test.Run(name, func(test *testing.T) {
			shop, sessionID, process, repair := prepare(test)
			filesBefore := filesIn(test, shop.folder)
			shop.coordinator.DefaultAutoFixFn = func(context.Context, harnessloop.FixRequest) error {
				if isStubborn {
					shop.runsWhereNobodyAnswers(test, sessionID, process)
					return errWorkerGaveUp
				}
				return errors.Join(shop.noteProcess(sessionID, process), errWorkerGaveUp)
			}
			if _, repairError := repair(); !errors.Is(repairError, errWorkerGaveUp) {
				test.Errorf("the answer is %v, want why the repair failed", repairError)
			}
			if isStubborn {
				shop.wantFolderClosed(test, sessionID, process, filesBefore)
				return
			}
			shop.wantFolderFree(test, sessionID, process)
			if reason := shop.review(test, sessionID).NeedsYouReason; !strings.Contains(reason, "Repair after the red-team test failed") {
				test.Errorf("the card does not say what failed: %q", reason)
			}
		})
	}
	test.Run("in a free folder it goes on to the review", func(test *testing.T) {
		shop, sessionID, _, repair := prepare(test)
		shop.coordinator.DefaultAutoFixFn = func(context.Context, harnessloop.FixRequest) error { return writeInSource(shop.folder, "repaired.js") }
		revision, repairError := repair()
		if repairError != nil || revision == "" {
			test.Errorf("revision %q, %v", revision, repairError)
		}
		shop.wantFolderFree(test, sessionID, nil)
	})
}

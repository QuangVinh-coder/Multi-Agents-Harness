package store_test

import (
	"context"
	"database/sql"
	"errors"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

const notListening = "it does not listen"

// beginRun takes the lock of a session the way a review does.
func beginRun(test *testing.T, store *sqlite.Store, sessionID domain.SessionID, runID, stage string) {
	test.Helper()
	_, lockError := store.AcquireHarnessRun(context.Background(), sqlitestore.AcquireHarnessRunInput{
		SessionID: sessionID, RunID: runID, Stage: stage, Revision: "revision-1",
	})
	if lockError != nil {
		test.Fatal(lockError)
	}
}

func keepRun(test *testing.T, store *sqlite.Store, sessionID domain.SessionID, runID string) sqlitestore.HarnessReviewState {
	test.Helper()
	kept, keepError := store.KeepHarnessRunLock(context.Background(), sessionID, runID, notListening)
	if keepError != nil {
		test.Fatal(keepError)
	}
	return kept
}

func reviewOf(test *testing.T, store *sqlite.Store, sessionID domain.SessionID) sqlitestore.HarnessReviewState {
	test.Helper()
	snapshot, readError := store.GetHarnessReviewSnapshot(context.Background(), sessionID)
	if readError != nil {
		test.Fatal(readError)
	}
	return snapshot.State
}

func TestKeptLock_SurvivesARestartAndNoReaderSeesTheMark(test *testing.T) {
	background, folder := context.Background(), test.TempDir()
	store, openError := sqlite.Open(folder)
	if openError != nil {
		test.Fatal(openError)
	}
	sessionID := seedHarnessReviewSession(test, store, "shop")
	beginRun(test, store, sessionID, "run-1", sqlitestore.HarnessStageFix)
	kept := keepRun(test, store, sessionID, "run-1")
	if kept.ReviewStatus != sqlitestore.HarnessReviewStatusNeedsYou || kept.NeedsYouReason != notListening {
		test.Errorf("the card shows %s %q, want the reason", kept.ReviewStatus, kept.NeedsYouReason)
	}
	events, eventError := store.EventsAfter(background, 0, 1000)
	if eventError != nil || len(events) == 0 {
		test.Fatalf("%d events, %v", len(events), eventError)
	}
	for _, event := range events {
		if strings.Contains(string(event.Payload), "STOP_UNCONFIRMED") {
			test.Errorf("the app is told the mark: %s", event.Payload)
		}
	}
	if latest := string(events[len(events)-1].Payload); !strings.Contains(latest, `"runId":""`) {
		test.Errorf("the app is told that a run is at work: %s", latest)
	}
	if closeError := store.Close(); closeError != nil {
		test.Fatal(closeError)
	}

	raw, openError := sql.Open("sqlite", "file:"+filepath.Join(folder, "ao.db"))
	if openError != nil {
		test.Fatal(openError)
	}
	var storedStage string
	readError := raw.QueryRow(`SELECT active_stage FROM harness_review_states`).Scan(&storedStage)
	_ = raw.Close()
	if readError != nil || storedStage != "STOP_UNCONFIRMED:FIX" {
		test.Errorf("the stored stage is %q, %v", storedStage, readError)
	}

	reopened, openError := sqlite.Open(folder)
	if openError != nil {
		test.Fatal(openError)
	}
	test.Cleanup(func() { _ = reopened.Close() })
	if markError := reopened.MarkUncheckedHarnessRuns(background); markError != nil {
		test.Fatal(markError)
	}
	state := reviewOf(test, reopened, sessionID)
	if state.ActiveStage != sqlitestore.HarnessStageFix || !state.StopNotConfirmed || state.WhyWorkerNotStopped() != notListening {
		test.Errorf("after the restart: stage %q, marked %v, %q", state.ActiveStage, state.StopNotConfirmed, state.WhyWorkerNotStopped())
	}
	locks, listError := reopened.KeptHarnessLocks(background)
	if listError != nil || len(locks) != 1 || locks[0].State.SessionID != sessionID || locks[0].Folder == "" {
		test.Errorf("the kept locks are %+v, %v", locks, listError)
	}
}

// TestKeptLock_OnlyAConfirmedStopEndsIt goes through every other way in which a run gives its lock back.
func TestKeptLock_OnlyAConfirmedStopEndsIt(test *testing.T) {
	background, store := context.Background(), newTestStore(test)
	sessionID := seedHarnessReviewSession(test, store, "shop")
	beginRun(test, store, sessionID, "run-1", sqlitestore.HarnessStageQA)
	keepRun(test, store, sessionID, "run-1")
	ways := map[string]func() error{
		"a release": func() error {
			_, wayError := store.ReleaseHarnessRunLock(background, sessionID, "run-1")
			return wayError
		},
		"a late verdict": func() error {
			_, wayError := store.CompleteHarnessRun(background, sqlitestore.CompleteHarnessRunInput{
				SessionID: sessionID, RunID: "run-1", ExpectedRevision: "revision-1", Status: sqlitestore.HarnessRoundStatusPass,
			})
			return wayError
		},
		"the next stage": func() error {
			_, wayError := store.TransitionHarnessStage(background, sqlitestore.TransitionHarnessStageInput{
				SessionID: sessionID, RunID: "run-1", NextStage: sqlitestore.HarnessStageFix, ExpectedRevision: "revision-1", NewRevision: "revision-1",
			})
			return wayError
		},
		"another run": func() error {
			_, wayError := store.AcquireHarnessRun(background, sqlitestore.AcquireHarnessRunInput{
				SessionID: sessionID, RunID: "run-2", Stage: sqlitestore.HarnessStageLint, Revision: "revision-1",
			})
			return wayError
		},
		"another run whose worker is stubborn too": func() error {
			_, wayError := store.KeepHarnessRunLock(background, sessionID, "run-2", notListening)
			return wayError
		},
	}
	for name, way := range ways {
		if wayError := way(); wayError == nil {
			test.Errorf("%s was accepted", name)
		}
	}
	// A question for the Owner may still be written. It must not free the lock, as it does for a task without a kept lock.
	if _, writeError := store.MarkNeedsYou(background, sessionID, "Which currency?", nil); writeError != nil {
		test.Fatal(writeError)
	}
	state := reviewOf(test, store, sessionID)
	if state.ActiveRunID != "run-1" || !state.StopNotConfirmed {
		test.Fatalf("the lock is gone: run %q, marked %v", state.ActiveRunID, state.StopNotConfirmed)
	}
	if !strings.Contains(state.NeedsYouReason, "Which currency?") || !strings.Contains(state.NeedsYouReason, notListening) {
		test.Errorf("the card shows %q, want the question and why the folder is closed", state.NeedsYouReason)
	}
	released, releaseError := store.ReleaseStoppedHarnessRun(background, sessionID, "run-1")
	if releaseError != nil || released.ActiveRunID != "" || released.StopNotConfirmed || released.NeedsYouReason != "Which currency?" {
		test.Errorf("after the worker has ended: run %q, marked %v, %q, %v", released.ActiveRunID, released.StopNotConfirmed, released.NeedsYouReason, releaseError)
	}
	beginRun(test, store, sessionID, "run-3", sqlitestore.HarnessStageLint)
}

func TestKeptLock_TheSameReasonAgainWritesNothing(test *testing.T) {
	store := newTestStore(test)
	sessionID := seedHarnessReviewSession(test, store, "shop")
	first := keepRun(test, store, sessionID, "undo-1") // the lock was free: an undo takes it again
	if first.ActiveRunID != "undo-1" || !first.StopNotConfirmed {
		test.Fatalf("a free lock was not taken: %+v", first)
	}
	eventsBefore, _ := store.EventsAfter(context.Background(), 0, 1000)
	time.Sleep(5 * time.Millisecond) // a second write would carry a later time
	second := keepRun(test, store, sessionID, "undo-1")
	eventsAfter, _ := store.EventsAfter(context.Background(), 0, 1000)
	if !second.UpdatedAt.Equal(first.UpdatedAt) || len(eventsAfter) != len(eventsBefore) {
		test.Errorf("the same reason was written again: %s and %s, %d and %d events", first.UpdatedAt, second.UpdatedAt, len(eventsBefore), len(eventsAfter))
	}
}

// TestKeptLock_TheCardAfterTheWorkerHasEnded checks what is left of the reason when the lock goes.
func TestKeptLock_TheCardAfterTheWorkerHasEnded(test *testing.T) {
	background := context.Background()
	cases := []struct {
		name string
		// prepare brings the session into the state in which its worker could not be stopped.
		prepare func(test *testing.T, store *sqlite.Store, sessionID domain.SessionID)
		// fromTheWorker is what the worker has said and what must stay on the card all the time.
		fromTheWorker string
		whileKept     string
		wantStatus    string
		wantReason    string
	}{
		{name: "the run was at work and had nothing to say", prepare: func(test *testing.T, store *sqlite.Store, sessionID domain.SessionID) {
			beginRun(test, store, sessionID, "run-1", sqlitestore.HarnessStageLint)
		}, whileKept: sqlitestore.HarnessReviewStatusNeedsYou, wantStatus: sqlitestore.HarnessReviewStatusLintTest},
		{name: "the worker had asked", prepare: func(test *testing.T, store *sqlite.Store, sessionID domain.SessionID) {
			beginRun(test, store, sessionID, "run-1", sqlitestore.HarnessStageFix)
			if _, writeError := store.MarkNeedsYouKeepLock(background, sessionID, "run-1", "Which currency?", nil); writeError != nil {
				test.Fatal(writeError)
			}
		}, fromTheWorker: "Which currency?", whileKept: sqlitestore.HarnessReviewStatusNeedsYou, wantStatus: sqlitestore.HarnessReviewStatusNeedsYou, wantReason: "Which currency?"},
		{name: "the worker had reported that it is blocked", prepare: func(test *testing.T, store *sqlite.Store, sessionID domain.SessionID) {
			beginRun(test, store, sessionID, "report-1", "BLOCKED_WITH_EVIDENCE")
			_, completeError := store.CompleteHarnessRun(background, sqlitestore.CompleteHarnessRunInput{
				SessionID: sessionID, RunID: "report-1", ExpectedRevision: "revision-1", Status: "BLOCKED_WITH_EVIDENCE", Summary: "[ENV_BLOCKED] no database",
			})
			if completeError != nil {
				test.Fatal(completeError)
			}
		}, fromTheWorker: "[ENV_BLOCKED] no database", whileKept: "BLOCKED_WITH_EVIDENCE", wantStatus: "BLOCKED_WITH_EVIDENCE", wantReason: "[ENV_BLOCKED] no database"},
		{name: "no run had ever been there", prepare: func(*testing.T, *sqlite.Store, domain.SessionID) {},
			whileKept: sqlitestore.HarnessReviewStatusNeedsYou, wantStatus: sqlitestore.HarnessReviewStatusNeedsYou,
			wantReason: "The last worker of this task has ended now. Start the task again"},
	}
	for _, one := range cases {
		test.Run(one.name, func(test *testing.T) {
			store := newTestStore(test)
			sessionID := seedHarnessReviewSession(test, store, "shop")
			one.prepare(test, store, sessionID)
			kept := keepRun(test, store, sessionID, "run-1")
			if kept.ReviewStatus != one.whileKept || !strings.HasPrefix(kept.NeedsYouReason, one.fromTheWorker) || !strings.HasSuffix(kept.NeedsYouReason, notListening) {
				test.Errorf("while the worker goes on the card shows %s %q, want %s, %q, and why the folder is closed", kept.ReviewStatus, kept.NeedsYouReason, one.whileKept, one.fromTheWorker)
			}
			released, releaseError := store.ReleaseStoppedHarnessRun(background, sessionID, "run-1")
			if releaseError != nil || released.ReviewStatus != one.wantStatus || released.NeedsYouReason != one.wantReason {
				test.Errorf("after its end the card shows %s %q, %v; want %s %q", released.ReviewStatus, released.NeedsYouReason, releaseError, one.wantStatus, one.wantReason)
			}
		})
	}
}

// TestKeptLock_AfterARestartEveryOldLockIsMarked covers the time between the start of the app and its check of the old runs.
func TestKeptLock_AfterARestartEveryOldLockIsMarked(test *testing.T) {
	background, store := context.Background(), newTestStore(test)
	atWork := seedHarnessReviewSession(test, store, "shop")
	idle := seedHarnessReviewSession(test, store, "other")
	beginRun(test, store, atWork, "run-1", sqlitestore.HarnessStageLint)
	beginRun(test, store, idle, "run-2", sqlitestore.HarnessStageLint)
	if _, releaseError := store.ReleaseHarnessRunLock(background, idle, "run-2"); releaseError != nil {
		test.Fatal(releaseError)
	}
	for range 2 { // two starts of the app in a row must not put two marks on one lock
		if markError := store.MarkUncheckedHarnessRuns(background); markError != nil {
			test.Fatal(markError)
		}
	}
	state := reviewOf(test, store, atWork)
	if !state.StopNotConfirmed || state.ActiveStage != sqlitestore.HarnessStageLint || state.WhyWorkerNotStopped() != "" {
		test.Errorf("the old lock: marked %v, stage %q, %q", state.StopNotConfirmed, state.ActiveStage, state.WhyWorkerNotStopped())
	}
	if reviewOf(test, store, idle).StopNotConfirmed {
		test.Error("a session without a lock counts as closed")
	}
	if _, releaseError := store.ReleaseHarnessRunLock(background, atWork, "run-1"); !errors.Is(releaseError, sqlitestore.ErrHarnessStopNotConfirmed) {
		test.Errorf("a lock that nobody has checked was given free: %v", releaseError)
	}
	// A reviewer can outlive the app as well, and hand in its verdict before anybody has looked at the worker.
	_, verdictError := store.CompleteHarnessRun(background, sqlitestore.CompleteHarnessRunInput{
		SessionID: atWork, RunID: "run-1", ExpectedRevision: "revision-1", Status: sqlitestore.HarnessRoundStatusLintFail,
	})
	if !errors.Is(verdictError, sqlitestore.ErrHarnessStaleRun) || reviewOf(test, store, atWork).ActiveRunID != "run-1" {
		test.Errorf("a verdict freed a lock that nobody has checked: %v", verdictError)
	}
}

func TestOpenQuestion_ReadsTheWholeForm(test *testing.T) {
	background, store := context.Background(), newTestStore(test)
	sessionID := seedHarnessReviewSession(test, store, "shop")
	if question, readError := store.OpenQuestion(background, sessionID); question != "" || readError != nil {
		test.Errorf("a session without a chat asks %q, %v", question, readError)
	}
	now := time.Now().UTC()
	if _, createError := store.CreateConversation(background, "conversation", domain.ConversationScopeSession, "shop", sessionID, now); createError != nil {
		test.Fatal(createError)
	}
	ask := func(activity domain.ConversationActivity) {
		test.Helper()
		activity.Status, activity.RequestID = domain.ActivityStatusPending, "request-"+activity.ID
		if writeError := store.UpsertActivity(background, "conversation", "", activity, now); writeError != nil {
			test.Fatal(writeError)
		}
	}
	ask(domain.ConversationActivity{ID: "permission", Kind: domain.ActivityKindApproval, Summary: "Run the tests?"})
	if question, readError := store.OpenQuestion(background, sessionID); question != "Run the tests?" || readError != nil {
		test.Errorf("the permission reads %q, %v", question, readError)
	}
	ask(domain.ConversationActivity{
		ID: "form", Kind: domain.ActivityKindUserInput, Summary: "Which currency?",
		Detail: []byte(`{"schema": {"properties": {"a": {"description": "Which currency?"}, "b": {"description": "With tax?"}}}}`),
	})
	if question, readError := store.OpenQuestion(background, sessionID); question != "Which currency? With tax?" || readError != nil {
		test.Errorf("the form reads %q, %v", question, readError)
	}
	if closeError := store.FailPendingInputs(background, "conversation", now); closeError != nil {
		test.Fatal(closeError)
	}
	if question, readError := store.OpenQuestion(background, sessionID); question != "Run the tests?" || readError != nil {
		test.Errorf("after the form was closed the open question reads %q, %v; want the permission that is still open", question, readError)
	}
}

package daemon

import (
	"context"
	"errors"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/controllers"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
	"github.com/aoagents/agent-orchestrator/backend/internal/processalive"
	"github.com/aoagents/agent-orchestrator/backend/internal/secretredact"
	sessionsvc "github.com/aoagents/agent-orchestrator/backend/internal/service/session"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

const (
	// shortStopLimit takes the place of the 30 seconds of the daemon in tests that wait for the end of the limit.
	shortStopLimit = 1500 * time.Millisecond
	hostedSession  = domain.SessionID("worker-1")
)

// workerTerminal is the terminal of a worker that does not run as a chat.
type workerTerminal struct {
	*selectableRuntime
	mutex   sync.Mutex
	isAlive bool
	// listens says whether the program in it ends when it is told to.
	listens bool
	stops   int
}

func (terminal *workerTerminal) IsChildAlive(_ context.Context, handle ports.RuntimeHandle) (bool, error) {
	terminal.mutex.Lock()
	defer terminal.mutex.Unlock()
	return terminal.isAlive && handle.ID == string(hostedSession), nil
}

func (terminal *workerTerminal) Destroy(context.Context, ports.RuntimeHandle) error {
	terminal.mutex.Lock()
	defer terminal.mutex.Unlock()
	terminal.stops++
	terminal.isAlive = terminal.isAlive && !terminal.listens
	return nil
}

// allStages are the stages in which a run can be when its worker has to be stopped, the ones of a reviewer left out.
var allStages = []string{
	"", sqlitestore.HarnessStageIdle, sqlitestore.HarnessStageLint, sqlitestore.HarnessStageFix, sqlitestore.HarnessStageInit,
}

func runIn(stage string) sqlitestore.HarnessReviewState {
	return sqlitestore.HarnessReviewState{SessionID: hostedSession, ActiveRunID: "run-1", ActiveStage: stage}
}

func TestConfirmStopped_NoStageMakesALivingWorkerCountAsStopped(test *testing.T) {
	dataDirectory := test.TempDir()
	shop := &leaveEarlyShop{shopRuns: &shopRuns{shopFixture: &shopFixture{dataDir: dataDirectory}}}
	process := startWorkerProcess(test)
	shop.runsWhereNobodyAnswers(test, hostedSession, process)
	terminal := &workerTerminal{isAlive: true}
	withChat := buildHarnessConfirmRunStoppedFn(dataDirectory, nil, nil, nil, nil)
	withTerminal := buildHarnessConfirmRunStoppedFn("", nil, terminal, nil, nil)
	for _, stage := range allStages {
		limitedContext, endLimit := context.WithTimeout(context.Background(), shortStopLimit)
		hasStopped, reason := withChat(limitedContext, runIn(stage))
		if hasStopped || !strings.Contains(reason, "is still alive") {
			test.Errorf("stage %q: a worker with a living chat host is reported as stopped=%v, %q", stage, hasStopped, reason)
		}
		hasStopped, reason = withTerminal(limitedContext, runIn(stage))
		if hasStopped || !strings.Contains(reason, "its terminal") {
			test.Errorf("stage %q: a worker with a living terminal is reported as stopped=%v, %q", stage, hasStopped, reason)
		}
		endLimit()
	}
	if !process.isAlive() {
		test.Error("a process was killed that did not prove to belong to the worker")
	}
	if terminal.stops < len(allStages) {
		test.Errorf("the terminal was told to stop %d times in %d runs", terminal.stops, len(allStages))
	}
}

func TestConfirmStopped_WithNobodyToAskAWorkerIsNotStopped(test *testing.T) {
	confirm := buildHarnessConfirmRunStoppedFn("", nil, nil, nil, nil)
	hasStopped, reason := confirm(context.Background(), runIn(sqlitestore.HarnessStageFix))
	if hasStopped || reason == "" {
		test.Errorf("stopped=%v, %q although nobody has looked", hasStopped, reason)
	}
}

func TestConfirmStopped_EndsAWorkerThatListens(test *testing.T) {
	test.Run("a chat host to which this daemon was never connected", func(test *testing.T) {
		dataDirectory := test.TempDir()
		host := startChatHost(test, dataDirectory, hostedSession)
		confirm := buildHarnessConfirmRunStoppedFn(dataDirectory, nil, nil, nil, nil)
		hasStopped, reason := confirm(context.Background(), runIn(sqlitestore.HarnessStageIdle))
		if !hasStopped || host.livesOn() {
			test.Errorf("stopped=%v, %q; the host is alive: %v", hasStopped, reason, host.isAlive())
		}
	})
	test.Run("a terminal", func(test *testing.T) {
		terminal := &workerTerminal{isAlive: true, listens: true}
		confirm := buildHarnessConfirmRunStoppedFn("", nil, terminal, nil, nil)
		hasStopped, reason := confirm(context.Background(), runIn(sqlitestore.HarnessStageLint))
		if !hasStopped || terminal.isAlive {
			test.Errorf("stopped=%v, %q; the terminal is alive: %v", hasStopped, reason, terminal.isAlive)
		}
	})
	test.Run("a terminal that needs a moment", func(test *testing.T) {
		terminal := &workerTerminal{isAlive: true}
		confirm := buildHarnessConfirmRunStoppedFn("", nil, terminal, nil, nil)
		time.AfterFunc(2*stopConfirmPause, func() {
			terminal.mutex.Lock()
			defer terminal.mutex.Unlock()
			terminal.isAlive = false
		})
		hasStopped, reason := confirm(context.Background(), runIn(sqlitestore.HarnessStageLint))
		if !hasStopped {
			test.Errorf("the answer came before the terminal had its moment: %q", reason)
		}
	})
}

// TestConfirmStopped_AConnectedChatHasToEnd uses the chat service and the session service of the daemon. Only the program of the
// AI is a stand-in: it hears the request to stop, and at first it goes on all the same.
func TestConfirmStopped_AConnectedChatHasToEnd(test *testing.T) {
	shop := newChatShop(test, false)
	worker := shop.startWorker(test, domain.HarnessCodex)
	shop.stage.mutex.Lock()
	program := shop.stage.conversations[len(shop.stage.conversations)-1]
	shop.stage.mutex.Unlock()
	program.mutex.Lock()
	program.isClosed = true // from now on a request to stop changes nothing, and its events stay open
	program.mutex.Unlock()
	confirm := buildHarnessConfirmRunStoppedFn(shop.dataDir, nil, &workerTerminal{}, shop.chat, shop.service)
	run := sqlitestore.HarnessReviewState{SessionID: worker.ID, ActiveRunID: "run-1", ActiveStage: sqlitestore.HarnessStageLint}

	limitedContext, endLimit := context.WithTimeout(context.Background(), shortStopLimit)
	hasStopped, reason := confirm(limitedContext, run)
	endLimit()
	if hasStopped || !strings.Contains(reason, "its chat is still connected") {
		test.Errorf("a worker whose chat goes on is reported as stopped=%v, %q", hasStopped, reason)
	}
	if label := shop.activityOf(test, worker.ID); label == domain.ActivityExited {
		test.Error("the worker goes on, and its session is noted as exited")
	}

	close(program.events) // now the program has ended
	hasStopped, reason = confirm(context.Background(), run)
	if !hasStopped {
		test.Errorf("the program has ended, and the worker still counts as alive: %q", reason)
	}
	if label := shop.activityOf(test, worker.ID); label != domain.ActivityExited {
		test.Errorf("the session of the stopped worker is noted as %q, so the app waits for a turn that never ends", label)
	}
}

func (shop *chatShop) activityOf(test *testing.T, sessionID domain.SessionID) domain.ActivityState {
	test.Helper()
	session, isThere, readError := shop.store.GetSession(context.Background(), sessionID)
	if readError != nil || !isThere {
		test.Fatalf("read the session of the worker: %v, found %v", readError, isThere)
	}
	return session.Activity.State
}

// TestConfirmStopped_KillsOnlyTheProcessThatWasNoted is about process numbers. The operating system gives them out again, so a
// number alone can mean another program of the user by now.
func TestConfirmStopped_KillsOnlyTheProcessThatWasNoted(test *testing.T) {
	cases := []struct {
		name string
		// noted returns the start time that stands at the run, given the real one.
		noted        func(began time.Time) *time.Time
		hasStopped   bool
		mustSurvive  bool
		reasonHas    string
		alreadyEnded bool
	}{
		{name: "the same process", noted: func(began time.Time) *time.Time { return &began }, hasStopped: true},
		{name: "nobody noted when it began", noted: func(time.Time) *time.Time { return nil }, mustSurvive: true, reasonHas: "is left alone"},
		{name: "another program has its number now", noted: func(began time.Time) *time.Time {
			earlier := began.Add(-time.Hour)
			return &earlier
		}, hasStopped: true, mustSurvive: true},
		{name: "it is gone", noted: func(time.Time) *time.Time { return nil }, hasStopped: true, alreadyEnded: true},
	}
	for _, one := range cases {
		test.Run(one.name, func(test *testing.T) {
			process := startWorkerProcess(test)
			began, isReadable := processalive.StartTime(process.processID())
			if !isReadable {
				test.Fatal("the start time of the process cannot be read")
			}
			if one.alreadyEnded {
				process.end()
			}
			state := runIn(sqlitestore.HarnessStageLint)
			state.ActivePID, state.ActivePIDStartedAt = process.processID(), one.noted(began)
			limitedContext, endLimit := context.WithTimeout(context.Background(), shortStopLimit)
			defer endLimit()
			hasStopped, reason := buildHarnessConfirmRunStoppedFn(test.TempDir(), nil, nil, nil, nil)(limitedContext, state)
			if hasStopped != one.hasStopped || !strings.Contains(reason, one.reasonHas) {
				test.Errorf("stopped=%v, %q; want %v, %q", hasStopped, reason, one.hasStopped, one.reasonHas)
			}
			if one.mustSurvive && !process.isAlive() {
				test.Error("another program was killed")
			}
			if !one.mustSurvive && process.isAlive() {
				test.Error("the worker goes on")
			}
		})
	}
}

// TestReviewerCleanUp_LeavesAnUnknownProcessAlone: ending the reviewer of a review also ends the process that was noted for it, under
// the same condition.
func TestReviewerCleanUp_LeavesAnUnknownProcessAlone(test *testing.T) {
	for name, isStartKnown := range map[string]bool{"the start is noted": true, "nobody noted when it began": false} {
		test.Run(name, func(test *testing.T) {
			shop := newLeaveEarlyShop(test)
			sessionID, process := shop.chatTask(test, "Price list"), startWorkerProcess(test)
			_, lockError := shop.store.AcquireHarnessRun(context.Background(), sqlitestore.AcquireHarnessRunInput{
				SessionID: sessionID, RunID: "run-1", Stage: sqlitestore.HarnessStageQA, Revision: "revision-1",
			})
			if lockError != nil {
				test.Fatal(lockError)
			}
			if noteError := shop.noteProcess(sessionID, process); noteError != nil {
				test.Fatal(noteError)
			}
			if !isStartKnown {
				shop.changeStored(test, `UPDATE harness_review_states SET active_pid_started_at = NULL`)
			}
			cleanUp := buildHarnessCleanupReviewerFn(shop.store, shop.dataDir, shop.launcher)
			if cleanError := cleanUp(context.Background(), harnessloop.QARequest{SessionID: sessionID, RunID: "run-1"}); cleanError != nil {
				test.Error(cleanError)
			}
			if process.isAlive() == isStartKnown {
				test.Errorf("the process lives: %v", process.isAlive())
			}
			limitedContext, endLimit := context.WithTimeout(context.Background(), shortStopLimit)
			defer endLimit()
			hasStopped, reason := shop.coordinator.ConfirmRunStoppedFn(limitedContext, shop.review(test, sessionID))
			if hasStopped != isStartKnown {
				test.Errorf("afterwards the worker counts as stopped=%v, %q", hasStopped, reason)
			}
		})
	}
}

// sessionsThatHang do not come back when a worker is told to end, until the test lets them.
type sessionsThatHang struct {
	controllers.SessionService
	letGo    chan struct{}
	terminal *workerTerminal
	// stopsBefore holds, for every call, how often the terminal had been told to stop before it.
	stopsBefore []int
}

func (sessions *sessionsThatHang) ExitAgent(context.Context, domain.SessionID) (sessionsvc.ExitAgentOutcome, error) {
	sessions.terminal.mutex.Lock()
	sessions.stopsBefore = append(sessions.stopsBefore, sessions.terminal.stops)
	sessions.terminal.mutex.Unlock()
	<-sessions.letGo
	return sessionsvc.ExitAgentOutcome{}, nil
}

func (sessions *sessionsThatHang) Get(context.Context, domain.SessionID) (domain.Session, error) {
	return domain.Session{}, errors.New("no such session")
}

// TestConfirmStopped_ATryThatHangsKeepsEveryLaterTryOut protects the worker of the next run: a try that comes back after its
// limit must not find a folder that somebody has given away meanwhile.
func TestConfirmStopped_ATryThatHangsKeepsEveryLaterTryOut(test *testing.T) {
	terminal := &workerTerminal{isAlive: true, listens: true}
	sessions := &sessionsThatHang{letGo: make(chan struct{}), terminal: terminal}
	confirm := buildHarnessConfirmRunStoppedFn("", nil, terminal, nil, sessions)
	for _, wantedReason := range []string{"did not answer the request to stop", "has not ended yet"} {
		limitedContext, endLimit := context.WithTimeout(context.Background(), shortStopLimit)
		hasStopped, reason := confirm(limitedContext, runIn(sqlitestore.HarnessStageFix))
		endLimit()
		if hasStopped || !strings.Contains(reason, wantedReason) {
			test.Errorf("stopped=%v, %q; want false, %q", hasStopped, reason, wantedReason)
		}
	}
	close(sessions.letGo)
	hasStopped, reason := confirm(context.Background(), runIn(sqlitestore.HarnessStageFix))
	if !hasStopped {
		test.Errorf("nothing hangs any more, and the worker still counts as alive: %q", reason)
	}
	// Two calls: the try that hung and the last one. The one between them never began, and the one that hung did nothing more.
	if !slices.Equal(sessions.stopsBefore, []int{0, 0}) || terminal.stops != 1 {
		test.Errorf("the terminal had been stopped %v times before each try, and %d times at the end; want [0 0] and 1", sessions.stopsBefore, terminal.stops)
	}
}

// TestConfirmStopped_GivesUpAfterThirtySeconds is the only test that waits for the real limit.
func TestConfirmStopped_GivesUpAfterThirtySeconds(test *testing.T) {
	test.Parallel()
	terminal := &workerTerminal{isAlive: true}
	confirm := buildHarnessConfirmRunStoppedFn("", nil, terminal, nil, nil)
	began := time.Now()
	hasStopped, reason := confirm(context.Background(), runIn(sqlitestore.HarnessStageFix))
	took := time.Since(began)
	if hasStopped || !strings.Contains(reason, "still active") {
		test.Errorf("stopped=%v, %q", hasStopped, reason)
	}
	if took < 30*time.Second || took > 33*time.Second {
		test.Errorf("the answer took %s, want 30 seconds", took)
	}
}

// TestWorkerQuestion_IsShortAndKeepsNoSecret checks what the Owner reads on the card.
func TestWorkerQuestion_IsShortAndKeepsNoSecret(test *testing.T) {
	shop := newLeaveEarlyShop(test)
	sessionID := shop.chatTask(test, "asks")
	readQuestion := buildHarnessPendingQuestionFn(shop.store)
	if nothing := readQuestion(context.Background(), sessionID); nothing != "" {
		test.Errorf("a worker that asks nothing has the question %q", nothing)
	}
	// One secret is known by the word before it, the other one because the app has handed it to the worker. The second one lies
	// where the question is cut.
	writtenDown, handedOut := "aP4"+strings.Repeat("x7Q", 6), "sk-"+strings.Repeat("a1B2c3D4", 5)
	defer secretredact.Register(handedOut)()
	beginning := "May I use\nthe password=" + writtenDown + "?\n"
	filling := strings.Repeat("Đúng ", (workerQuestionLimit-len(beginning))/len("Đúng ")-1)
	if askError := shop.ask(sessionID, beginning+filling+handedOut+strings.Repeat(" Đúng", 100)); askError != nil {
		test.Fatal(askError)
	}
	question := readQuestion(context.Background(), sessionID)
	if !strings.HasPrefix(question, "May I use the password=") || !strings.HasSuffix(question, "...") {
		test.Errorf("the question is not readable: %q", question)
	}
	if strings.Contains(question, writtenDown[:6]) || strings.Contains(question, handedOut[:6]) {
		test.Errorf("the question shows a secret: %q", question)
	}
	if len(question) > workerQuestionLimit+len("...") || strings.ContainsAny(question, "\n\uFFFD") {
		test.Errorf("the question has %d bytes, a line break, or half a letter", len(question))
	}
	if closeError := shop.store.FailPendingInputs(context.Background(), conversationOf(sessionID), time.Now().UTC()); closeError != nil {
		test.Fatal(closeError)
	}
	if closed := readQuestion(context.Background(), sessionID); closed != "" {
		test.Errorf("a question that nobody can answer any more still counts as open: %q", closed)
	}
}

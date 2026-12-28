package daemon

import (
	"context"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/adapters/chatdriver/persistenthost"
	"github.com/aoagents/agent-orchestrator/backend/internal/adapters/runtime/runtimeselect"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/controllers"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
	reviewcore "github.com/aoagents/agent-orchestrator/backend/internal/review"
	chatsvc "github.com/aoagents/agent-orchestrator/backend/internal/service/chat"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

const (
	// stopConfirmLimit is how long one try to stop a worker may take. Callers wait for the answer, some of them behind a button
	// of the Owner, and the app answers every request within a minute.
	stopConfirmLimit = 30 * time.Second
	// stopConfirmPause lies between two looks at a worker that was told to stop and has not ended yet.
	stopConfirmPause = 250 * time.Millisecond
)

// harnessRunStopper stops the AI processes of a run and checks that they have ended.
type harnessRunStopper struct {
	dataDir  string
	launcher reviewcore.Launcher
	runtime  runtimeselect.Runtime
	chats    *chatsvc.Service
	sessions controllers.SessionService

	mutex sync.Mutex
	// attempts holds one channel for every session that somebody is stopping now. It is closed when that try has ended.
	attempts map[domain.SessionID]chan struct{}
}

// buildHarnessConfirmRunStoppedFn returns the function that ends the worker and the reviewer of a run and says whether both are
// really gone. The answer decides whether the next task may write in the folder and whether an undo may change files, so
// "true" always means that somebody looked: the stage of the run and the activity label of the session prove nothing.
//
// Everything that can carry the worker is stopped and checked: its chat, the chat host process (also one that this app is not
// connected to, for example after a restart), its terminal, and the process that was noted for the run. When something is still
// alive after stopConfirmLimit, the answer is false, together with a reason for the Owner. A service that is nil is not
// asked; when nobody can be asked about the worker at all, the answer is false too.
//
// WARNING: a process is only ended when it is proven to belong to this session. Process numbers are given out again by the
// operating system, so killing by number alone can hit another program of the user.
func buildHarnessConfirmRunStoppedFn(dataDir string, launcher reviewcore.Launcher, runtimeAdapter runtimeselect.Runtime, chatSvc *chatsvc.Service, sessionSvc controllers.SessionService) func(ctx context.Context, state sqlitestore.HarnessReviewState) (bool, string) {
	stopper := &harnessRunStopper{
		dataDir: dataDir, launcher: launcher, runtime: runtimeAdapter, chats: chatSvc, sessions: sessionSvc,
		attempts: map[domain.SessionID]chan struct{}{},
	}
	return stopper.stopAndConfirm
}

// stopLook is what one look at the processes of a run has found. An empty reason means that nothing is alive any more.
type stopLook struct {
	reason string
	// mayStillEnd is true when the process was told to stop, so that another look can bring a better answer.
	mayStillEnd bool
}

// stopAndConfirm tries until everything has ended, until nothing better can be expected, or until the limit is over. It has a
// limit of its own because its callers go on after their own context has ended.
//
// WARNING: a try that outlives the limit goes on in the background until the step it is stuck in returns. As long as it does,
// every later try for the same session is refused, so nobody gets the folder. Otherwise the late step could hit the worker of
// the next run.
func (stopper *harnessRunStopper) stopAndConfirm(requestContext context.Context, state sqlitestore.HarnessReviewState) (bool, string) {
	tryContext, endTry := context.WithTimeout(requestContext, stopConfirmLimit)
	ended, isMine := stopper.beginTry(tryContext, state.SessionID)
	if !isMine {
		endTry()
		return false, "an earlier try to stop this worker has not ended yet"
	}
	looks := make(chan stopLook, 1)
	go func() {
		defer ended()
		defer endTry()
		looks <- stopper.stopUntilEnded(tryContext, state)
	}()
	select {
	case look := <-looks:
		return look.reason == "", look.reason
	case <-tryContext.Done():
	}
	// The try gets a moment to say what is still alive. It says nothing when it is stuck in the step itself.
	select {
	case look := <-looks:
		return look.reason == "", look.reason
	case <-time.After(stopConfirmPause):
		return false, fmt.Sprintf("it did not answer the request to stop within %s", stopConfirmLimit)
	}
}

// beginTry waits until no other try for the session is running. The returned function ends the new try.
func (stopper *harnessRunStopper) beginTry(tryContext context.Context, sessionID domain.SessionID) (ended func(), isMine bool) {
	for {
		stopper.mutex.Lock()
		running := stopper.attempts[sessionID]
		if running == nil {
			mine := make(chan struct{})
			stopper.attempts[sessionID] = mine
			stopper.mutex.Unlock()
			return func() {
				stopper.mutex.Lock()
				defer stopper.mutex.Unlock()
				delete(stopper.attempts, sessionID)
				close(mine)
			}, true
		}
		stopper.mutex.Unlock()
		select {
		case <-running:
		case <-tryContext.Done():
			return nil, false
		}
	}
}

func (stopper *harnessRunStopper) stopUntilEnded(tryContext context.Context, state sqlitestore.HarnessReviewState) stopLook {
	for {
		look := stopper.stopOnce(tryContext, state)
		if look.reason == "" || !look.mayStillEnd {
			return look
		}
		select {
		case <-tryContext.Done():
			return look
		case <-time.After(stopConfirmPause):
		}
	}
}

// stopOnce tells everybody to stop and looks once. The worker comes first, because it is the one that writes in the folder. The
// others are stopped as well when the worker lives on, so that the next try has less to do.
func (stopper *harnessRunStopper) stopOnce(tryContext context.Context, state sqlitestore.HarnessReviewState) stopLook {
	steps := []func(context.Context, sqlitestore.HarnessReviewState) stopLook{
		stopper.stopWorkerChat, stopper.stopWorkerTerminal, stopper.stopNotedProcess, stopper.stopReviewer,
	}
	first := stopLook{}
	for _, step := range steps {
		if tryContext.Err() != nil {
			// WARNING: no step may begin after the limit. The folder may have a new worker by then.
			if first.reason == "" {
				first = stopLook{reason: fmt.Sprintf("the check was not finished within %s", stopConfirmLimit)}
			}
			return first
		}
		look := step(tryContext, state)
		if first.reason == "" {
			first = look
		}
	}
	return first
}

// stopWorkerChat ends the chat of the worker and the process behind it.
//
// The session is asked first, because that also notes it as "exited", so the next message wakes it again. A chat that this app is
// connected to notes its own end, but for every other worker only this step does it. Without the note the app would wait for a
// turn that never ends.
func (stopper *harnessRunStopper) stopWorkerChat(tryContext context.Context, state sqlitestore.HarnessReviewState) stopLook {
	nobodyToAsk := stopper.sessions == nil && stopper.chats == nil && stopper.runtime == nil && stopper.dataDir == ""
	if nobodyToAsk && !isReviewerStage(state.ActiveStage) {
		return stopLook{reason: "nobody can be asked whether the worker still runs"}
	}
	if stopper.sessions != nil {
		_, _ = stopper.sessions.ExitAgent(tryContext, state.SessionID) // the checks below decide, whatever this says
	}
	owner := domain.SessionConversationOwner(state.SessionID)
	if stopper.chats != nil {
		stopError := stopper.chats.StopForOwner(tryContext, owner)
		if stopper.chats.HasLiveControllerForOwner(owner) {
			return stopLook{reason: fmt.Sprintf("its chat is still connected (%v)", stopError), mayStillEnd: true}
		}
	}
	if stopper.dataDir == "" {
		return stopLook{}
	}
	// Shutdown asks the host with the host's own secret, so it never ends a foreign process. It is content when there is no host.
	shutdownError := persistenthost.Shutdown(tryContext, stopper.dataDir, string(state.SessionID))
	if shutdownError == nil {
		return stopLook{}
	}
	hostProcess, isAlive := persistenthost.HostPID(stopper.dataDir, string(state.SessionID))
	if !isAlive {
		return stopLook{reason: fmt.Sprintf("the note about its chat host cannot be read (%v)", shutdownError)}
	}
	return stopLook{reason: fmt.Sprintf("its chat host (process %d) is still alive (%v)", hostProcess, shutdownError), mayStillEnd: stopper.chats != nil}
}

// stopWorkerTerminal ends the terminal of a worker that does not run as a chat.
func (stopper *harnessRunStopper) stopWorkerTerminal(tryContext context.Context, state sqlitestore.HarnessReviewState) stopLook {
	if stopper.runtime == nil {
		return stopLook{}
	}
	terminals := []string{string(state.SessionID)}
	if stopper.sessions != nil {
		session, readError := stopper.sessions.Get(tryContext, state.SessionID)
		notedTerminal := strings.TrimSpace(session.Metadata.RuntimeHandleID)
		if readError == nil && notedTerminal != "" && notedTerminal != terminals[0] {
			terminals = append(terminals, notedTerminal)
		}
	}
	for _, terminal := range terminals {
		look := stopper.stopTerminal(tryContext, terminal, "its terminal")
		if look.reason != "" {
			return look
		}
	}
	return stopLook{}
}

func (stopper *harnessRunStopper) stopTerminal(tryContext context.Context, terminal, name string) stopLook {
	handle := ports.RuntimeHandle{ID: terminal}
	isAlive, checkError := stopper.runtime.IsChildAlive(tryContext, handle)
	if checkError == nil && !isAlive {
		return stopLook{}
	}
	if checkError == nil {
		_ = stopper.runtime.Destroy(tryContext, handle)
		isAlive, checkError = stopper.runtime.IsChildAlive(tryContext, handle)
	}
	if checkError != nil {
		return stopLook{reason: fmt.Sprintf("%s %s cannot be checked: %v", name, terminal, checkError), mayStillEnd: true}
	}
	if isAlive {
		return stopLook{reason: fmt.Sprintf("%s %s is still active", name, terminal), mayStillEnd: true}
	}
	return stopLook{}
}

// stopNotedProcess ends the process that was noted for the run: the host of the worker's chat or a check command.
func (stopper *harnessRunStopper) stopNotedProcess(_ context.Context, state sqlitestore.HarnessReviewState) stopLook {
	hasEnded, reason := harnessloop.StopNotedProcess(state)
	return stopLook{reason: reason, mayStillEnd: !hasEnded}
}

// isReviewerStage reports whether a reviewer was at work in the stage and not the worker.
func isReviewerStage(stage string) bool {
	switch strings.ToUpper(strings.TrimSpace(stage)) {
	case sqlitestore.HarnessStageQA, "QA_REVIEW", sqlitestore.HarnessStageReview, sqlitestore.HarnessStageSpecQA,
		sqlitestore.HarnessStageRedTeam, "BLACKBOX_REDTEAM", sqlitestore.HarnessStageCTO, "CTO_RUNNING":
		return true
	}
	return false
}

// stopReviewer ends the reviewer that was noted for the run. In a stage in which a reviewer was at work, it looks for one also
// without a note.
func (stopper *harnessRunStopper) stopReviewer(tryContext context.Context, state sqlitestore.HarnessReviewState) stopLook {
	noted, launchID := strings.TrimSpace(state.ActiveReviewerHandle), strings.TrimSpace(state.ActiveLaunchID)
	if noted != "" {
		look := stopper.stopReviewerHandle(tryContext, noted, launchID, "QA reviewer handle")
		if look.reason != "" {
			return look
		}
	}
	reviewSession := strings.TrimSpace(state.ActiveReviewSessionID)
	if reviewSession != "" && reviewChatHandlePrefix+reviewSession != noted {
		look := stopper.stopReviewerHandle(tryContext, reviewChatHandlePrefix+reviewSession, launchID, "QA review chat handle")
		if look.reason != "" {
			return look
		}
	}
	if !isReviewerStage(state.ActiveStage) {
		return stopLook{}
	}
	if stopper.launcher == nil {
		return stopLook{reason: "QA reviewer launcher unavailable to confirm QA handle stopped"}
	}
	if noted == "" && reviewSession == "" {
		usualHandle := reviewChatHandlePrefix + "harness-qa-" + string(state.SessionID)
		look := stopper.stopReviewerHandle(tryContext, usualHandle, launchID, "QA review chat handle")
		if look.reason != "" {
			return look
		}
	}
	if stopper.runtime != nil {
		return stopper.stopTerminal(tryContext, "review-"+string(state.SessionID), "QA terminal handle")
	}
	return stopLook{}
}

// reviewChatHandlePrefix stands before the ID of a reviewer that runs as a chat.
const reviewChatHandlePrefix = "review-chat:"

func (stopper *harnessRunStopper) stopReviewerHandle(tryContext context.Context, handleID, launchID, label string) stopLook {
	if stopper.launcher == nil {
		return stopLook{reason: fmt.Sprintf("QA reviewer launcher unavailable to confirm %s %s stopped", label, handleID)}
	}
	isAlive, checkError := stopper.launcher.Alive(tryContext, handleID, launchID)
	if checkError == nil && isAlive {
		_ = stopper.launcher.Destroy(tryContext, handleID)
		isAlive, checkError = stopper.launcher.Alive(tryContext, handleID, launchID)
	}
	if checkError != nil {
		return stopLook{reason: fmt.Sprintf("unable to verify %s %s (launch %s): %v", label, handleID, launchID, checkError)}
	}
	if isAlive {
		return stopLook{reason: fmt.Sprintf("%s %s (launch %s) is still active", label, handleID, launchID)}
	}
	reviewID, isChat := strings.CutPrefix(handleID, reviewChatHandlePrefix)
	if !isChat || reviewID == "" {
		return stopLook{}
	}
	if stopper.dataDir != "" {
		hostProcess, hostIsAlive := persistenthost.HostPID(stopper.dataDir, "review-"+reviewID)
		if hostIsAlive {
			return stopLook{reason: fmt.Sprintf("%s %s (persistent host pid %d) is still alive", label, handleID, hostProcess)}
		}
		return stopLook{}
	}
	_, isRealLauncher := stopper.launcher.(reviewcore.ReadOnlyChecker)
	if stopper.chats == nil && isRealLauncher {
		return stopLook{reason: fmt.Sprintf("chat controller and dataDir unavailable to confirm %s %s stopped", label, handleID)}
	}
	return stopLook{}
}

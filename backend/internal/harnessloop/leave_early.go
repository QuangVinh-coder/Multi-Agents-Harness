package harnessloop

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/processalive"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// earlyExit describes a review that ends without a verdict: the worker's turn or a repair failed, the worker waits with a
// question, a file outside the Grant was changed, the Owner pressed Stop, or something could not be read.
type earlyExit struct {
	sessionID domain.SessionID
	runID     string
	// qaRoundID, when it is set, ends the review only while the reviewer is still in this round.
	qaRoundID string
	place     tracePlace
	// step is where the review was, one of the BlockerStep names. It stands in front of the worker's question.
	step string
	// reason is what the Owner reads on the task's card. It is empty when the card says it already, and for a stop by the Owner.
	reason         string
	violatingFiles []string
	// stopReviewer ends the reviewer of this review; nil when there is none.
	stopReviewer func(cleanupContext context.Context) error
	// complete records how the review ended and frees the folder with that. It takes the place of the plain release. Nil: nothing
	// has to be recorded.
	complete func(cleanupContext context.Context) error
	// alsoWithoutLock stops the worker even when the lock of the run is free already. A worker that reports "I am blocked"
	// frees it in the middle of its own turn.
	alsoWithoutLock bool
}

// tracePlace is where a line about a review belongs in the trace of a run. Without a batch no line is written.
type tracePlace struct {
	projectID string
	batchID   string
	nodeID    string
	phase     int
}

// placeOfSession finds the task of the session's last run, for a lock that no review holds in its hands any more.
func (c *Coordinator) placeOfSession(requestContext context.Context, state store.HarnessReviewState) tracePlace {
	place := tracePlace{phase: state.CurrentPhase}
	nodes, hasNodes := c.Store.(StudioReviewStore)
	if !hasNodes {
		return place
	}
	node, readError := nodes.GetHarnessProductionDAGNodeBySession(requestContext, state.SessionID)
	if readError != nil {
		return place // the session never was a task of a run
	}
	place.projectID, place.batchID, place.nodeID = string(node.ProjectID), node.BatchID, node.ID
	return place
}

func placeOf(projectID string, studio studioRuntimeContext) tracePlace {
	return tracePlace{projectID: projectID, batchID: studio.BatchID, nodeID: studio.DAGNodeID, phase: studio.CurrentPhase}
}

// keptLockStore keeps the run lock of a session whose worker could not be stopped. A store without it keeps the lock as it is.
type keptLockStore interface {
	KeepHarnessRunLock(requestContext context.Context, sessionID domain.SessionID, runID, whyNotStopped string) (store.HarnessReviewState, error)
	ReleaseStoppedHarnessRun(requestContext context.Context, sessionID domain.SessionID, runID string) (store.HarnessReviewState, error)
	MarkUncheckedHarnessRuns(requestContext context.Context) error
	KeptHarnessLocks(requestContext context.Context) ([]store.KeptHarnessLock, error)
}

// sessionClaims lets one caller at a time end the run of a session: a review that ends early, a verdict that arrives, the check
// at startup, and a new try to stop the worker. The zero value is ready for use.
type sessionClaims struct {
	mutex sync.Mutex
	// held has a channel for every claimed session. It is closed when the claim ends.
	held map[domain.SessionID]chan struct{}
}

// claim waits until nobody else ends the run of the session. The returned function gives the claim back.
//
// WARNING: read the review state again after the claim. While this caller waited, the run may have ended and a new worker may
// be at work in the session. Stopping it on the word of an old state would kill innocent work.
func (claims *sessionClaims) claim(requestContext context.Context, sessionID domain.SessionID) (giveBack func(), waitError error) {
	for {
		claims.mutex.Lock()
		other := claims.held[sessionID]
		if other == nil {
			if claims.held == nil {
				claims.held = map[domain.SessionID]chan struct{}{}
			}
			mine := make(chan struct{})
			claims.held[sessionID] = mine
			claims.mutex.Unlock()
			return func() {
				claims.mutex.Lock()
				defer claims.mutex.Unlock()
				delete(claims.held, sessionID)
				close(mine)
			}, nil
		}
		claims.mutex.Unlock()
		select {
		case <-other:
		case <-requestContext.Done():
			return nil, requestContext.Err()
		}
	}
}

// leaveEarly is the only way out of a review that ends without a verdict. It copies the worker's open question, or the reason,
// to the task's card, stops the reviewer and the worker, makes sure that both have ended, and only then frees the folder for the
// next task. When the worker cannot be stopped, the lock stays and says so on the card and in the trace of the run.
//
// WARNING: keep this order. Stopping the worker closes its question, so it has to be read before. A lock that is free before
// the worker has ended lets the next task write in the folder at the same time.
func (c *Coordinator) leaveEarly(requestContext context.Context, exit earlyExit) error {
	// The run was often stopped by the end of this very context. Cleaning up must go on after that.
	cleanupContext := context.WithoutCancel(requestContext)
	giveBack, claimError := c.endingRuns.claim(cleanupContext, exit.sessionID)
	if claimError != nil {
		return claimError
	}
	defer giveBack()

	snapshot, readError := c.Store.GetHarnessReviewSnapshot(cleanupContext, exit.sessionID)
	if readError != nil {
		return readError
	}
	state := snapshot.State
	lockIsFree := state.ActiveRunID == ""
	isAnotherReview := (!lockIsFree && state.ActiveRunID != exit.runID) || (exit.qaRoundID != "" && state.ActiveQARoundID != exit.qaRoundID)
	if isAnotherReview || (lockIsFree && !exit.alsoWithoutLock) {
		return nil
	}
	if state.StopNotConfirmed {
		return nil // somebody has tried just now, and the reason is on the card
	}

	var noteError error
	if exit.complete == nil {
		noteError = c.copyReasonToCard(cleanupContext, exit, state)
	}
	var reviewerError error
	if exit.stopReviewer != nil {
		reviewerError = exit.stopReviewer(cleanupContext)
	}
	if reviewerError == nil && c.workerWaitsForThisReview(cleanupContext, exit.sessionID, exit.runID) {
		// The worker asked for this review in the middle of its turn. Stopped, it would never hear the answer. Its own open
		// turn keeps every other task out of the folder.
		return errors.Join(noteError, c.releaseLock(cleanupContext, exit))
	}
	hasStopped, whyNot := c.stopAndConfirm(cleanupContext, state)
	if reviewerError != nil {
		hasStopped, whyNot = false, reviewerError.Error()
	}
	if !hasStopped {
		if exit.complete != nil {
			noteError = c.copyReasonToCard(cleanupContext, exit, state)
		}
		return errors.Join(noteError, reviewerError, c.keepLock(cleanupContext, exit.sessionID, exit.runID, exit.place, whyNot))
	}
	return errors.Join(noteError, c.releaseLock(cleanupContext, exit))
}

// FailedRepair is a repair that somebody outside this package gave to a worker and that ended with an error.
type FailedRepair struct {
	ProjectID domain.ProjectID
	BatchID   string
	NodeID    string
	Phase     int
	SessionID domain.SessionID
	RunID     string
	Cause     error
}

// LeaveFailedRepair ends the run of a failed repair the way every other early end goes; see leaveEarly.
func (c *Coordinator) LeaveFailedRepair(requestContext context.Context, repair FailedRepair) error {
	exit := earlyExit{
		sessionID: repair.SessionID, runID: repair.RunID, step: BlockerStepQA,
		place: tracePlace{projectID: string(repair.ProjectID), batchID: repair.BatchID, nodeID: repair.NodeID, phase: repair.Phase},
	}
	if !errors.Is(repair.Cause, ErrCutoffReached) {
		exit.reason = FormatStructuredBlocker(BlockerStepQA, fmt.Sprintf("Repair after the red-team test failed: %v", repair.Cause), "Address the red-team findings within Grant scope and re-run", BlockerActorExecutor)
	}
	return c.leaveEarly(requestContext, exit)
}

// leaveEarlyWithSnapshot is leaveEarly for callers that answer with the state of the session afterwards.
func (c *Coordinator) leaveEarlyWithSnapshot(requestContext context.Context, exit earlyExit) (store.HarnessReviewSnapshot, error) {
	leaveError := c.leaveEarly(requestContext, exit)
	snapshot, readError := c.Store.GetHarnessReviewSnapshot(context.WithoutCancel(requestContext), exit.sessionID)
	return snapshot, errors.Join(leaveError, readError)
}

func (c *Coordinator) releaseLock(cleanupContext context.Context, exit earlyExit) error {
	if exit.complete != nil {
		return exit.complete(cleanupContext)
	}
	var releaseError error
	if exit.qaRoundID != "" {
		_, releaseError = c.Store.ReleaseHarnessRunLockForRound(cleanupContext, exit.sessionID, exit.runID, exit.qaRoundID)
	} else {
		_, releaseError = c.Store.ReleaseHarnessRunLock(cleanupContext, exit.sessionID, exit.runID)
	}
	return releaseError
}

// keepLock leaves the folder closed, or closes it again when the lock was free already, and tells the Owner why.
func (c *Coordinator) keepLock(cleanupContext context.Context, sessionID domain.SessionID, runID string, place tracePlace, whyNot string) error {
	locks, canKeep := c.Store.(keptLockStore)
	if !canKeep {
		return nil
	}
	_, keepError := locks.KeepHarnessRunLock(cleanupContext, sessionID, runID, whyNot)
	if keepError != nil {
		return keepError
	}
	c.traceKeptLock(cleanupContext, sessionID, runID, place, whyNot)
	return nil
}

func (c *Coordinator) traceKeptLock(cleanupContext context.Context, sessionID domain.SessionID, runID string, place tracePlace, whyNot string) {
	recordBatchTrace(cleanupContext, c.Store, store.AppendHarnessBatchTraceInput{
		ProjectID: domain.ProjectID(place.projectID), BatchID: place.batchID, NodeID: place.nodeID, SessionID: sessionID, RunID: runID,
		PhaseNo: place.phase, StepKind: TraceStepExecutorTurn, Status: TraceStatusBlocked, ActorRole: "HARNESS_RUNNER",
		Payload: map[string]any{"reason": "The worker could not be stopped, so the folder stays closed: " + whyNot},
	})
}

// copyReasonToCard writes on the task's card why the review ended. An open question of the worker comes before the reason of the
// Harness: the Owner can answer the question, and it is gone when the worker has stopped.
func (c *Coordinator) copyReasonToCard(cleanupContext context.Context, exit earlyExit, state store.HarnessReviewState) error {
	workerHasReported := state.ReviewStatus == store.HarnessReviewStatusNeedsYou || state.ReviewStatus == ReviewStatusBlockedWithEvidence
	if workerHasReported || state.ActiveRunID == "" {
		return nil // what the worker, or the check before this exit, has written says more than anything found out here
	}
	reason := exit.reason
	if c.PendingQuestionFn != nil {
		question := strings.TrimSpace(c.PendingQuestionFn(cleanupContext, exit.sessionID))
		if question != "" {
			reason = FormatStructuredBlocker(exit.step, "The worker asks: "+question, "Answer in the chat of the task, then start the task again", BlockerActorOwner)
		}
	}
	if reason == "" {
		return nil
	}
	_, writeError := c.Store.MarkNeedsYouKeepLock(cleanupContext, exit.sessionID, exit.runID, reason, exit.violatingFiles)
	return writeError
}

// stopAndConfirm ends the worker and the reviewer of a run and says whether they are really gone. Without a check of its own
// the coordinator knows only the process that was noted for the run.
func (c *Coordinator) stopAndConfirm(cleanupContext context.Context, state store.HarnessReviewState) (hasStopped bool, whyNot string) {
	if c.ConfirmRunStoppedFn == nil {
		return StopNotedProcess(state)
	}
	hasStopped, whyNot = c.ConfirmRunStoppedFn(cleanupContext, state)
	if hasStopped {
		return true, ""
	}
	if strings.TrimSpace(whyNot) == "" {
		whyNot = "nothing proves that it has ended"
	}
	return false, whyNot
}

// StopNotedProcess ends the process that was noted for a run, the host of the worker's chat or a check command, together with
// everything it started. It reports true when that process is gone, also when it was gone before.
//
// WARNING: the operating system gives process numbers out again. A process is killed only when it began at the noted time.
// When that cannot be told, it may be another program of the user: it is left alone, and the answer is false.
func StopNotedProcess(state store.HarnessReviewState) (hasEnded bool, whyNot string) {
	processID := state.ActivePID
	if processID <= 0 || !IsProcessAlive(processID) {
		return true, ""
	}
	if state.ActivePIDStartedAt == nil || state.ActivePIDStartedAt.IsZero() {
		return false, fmt.Sprintf("active %s process %d is alive, and it is not known when it began, so it is left alone", state.ActiveStage, processID)
	}
	_, isReadable := processalive.StartTime(processID)
	if !isReadable && IsProcessAlive(processID) {
		return false, fmt.Sprintf("active %s process %d is alive, and its start time cannot be read, so it is left alone", state.ActiveStage, processID)
	}
	if !processalive.MatchesIdentity(processID, *state.ActivePIDStartedAt) {
		return true, "" // the noted process is gone, and its number belongs to another program now
	}
	_ = KillProcessTree(processID)
	if IsProcessAlive(processID) {
		return false, fmt.Sprintf("active %s process %d is still running", state.ActiveStage, processID)
	}
	return true, ""
}

// noteAskingTurn remembers the turn in which a worker asked for the review itself. The turn is still open then, because the
// worker waits for the answer. The returned function forgets it when the review is over.
func (c *Coordinator) noteAskingTurn(runID, turnID string) (forget func()) {
	if turnID == "" {
		return func() {}
	}
	c.askingTurnsMutex.Lock()
	defer c.askingTurnsMutex.Unlock()
	if c.askingTurns == nil {
		c.askingTurns = map[string]string{}
	}
	c.askingTurns[runID] = turnID
	return func() {
		c.askingTurnsMutex.Lock()
		defer c.askingTurnsMutex.Unlock()
		delete(c.askingTurns, runID)
	}
}

// openTurnOf names the turn that the worker of the session has open now, empty when it has none.
func (c *Coordinator) openTurnOf(requestContext context.Context, sessionID domain.SessionID) string {
	if c.OpenTurnFn == nil {
		return ""
	}
	return c.OpenTurnFn(requestContext, sessionID)
}

// workerWaitsForThisReview reports whether the worker asked for the review itself and is still in that same turn. A later turn
// of the same worker, for example a repair, does not count.
func (c *Coordinator) workerWaitsForThisReview(requestContext context.Context, sessionID domain.SessionID, runID string) bool {
	c.askingTurnsMutex.Lock()
	askingTurn := c.askingTurns[runID]
	c.askingTurnsMutex.Unlock()
	return askingTurn != "" && c.openTurnOf(requestContext, sessionID) == askingTurn
}

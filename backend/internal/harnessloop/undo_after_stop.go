package harnessloop

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/google/uuid"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// stopBeforeUndo ends the worker of a rejected task before its files are taken back. When the worker cannot be stopped, the
// folder is closed for every other task, also when its lock was free already, and the answer is false with the reason.
//
// WARNING: a worker that goes on writes its files once more after the undo, or in the middle of it. The undo would then count as
// finished, and the rejected work would lie in the folder without a task that owns it.
func (c *Coordinator) stopBeforeUndo(cleanupContext context.Context, sessionID domain.SessionID, place tracePlace) (hasStopped bool, whyNot string) {
	if c == nil || c.Store == nil || sessionID == "" {
		return true, "" // no session, so no worker of its own
	}
	giveBack, claimError := c.endingRuns.claim(cleanupContext, sessionID)
	if claimError != nil {
		return false, claimError.Error()
	}
	defer giveBack()
	snapshot, readError := c.Store.GetHarnessReviewSnapshot(cleanupContext, sessionID)
	if readError != nil {
		return false, fmt.Sprintf("its state cannot be read: %v", readError)
	}
	if snapshot.State.StopNotConfirmed {
		return false, snapshot.State.WhyWorkerNotStopped() // the review has just tried, and its lock is still there
	}
	hasStopped, whyNot = c.stopAndConfirm(cleanupContext, snapshot.State)
	if hasStopped {
		return true, ""
	}
	runID := snapshot.State.ActiveRunID
	if runID == "" {
		runID = "undo-" + uuid.NewString()
	}
	keepError := c.keepLock(cleanupContext, sessionID, runID, place, whyNot)
	if keepError != nil {
		whyNot = fmt.Sprintf("%s; its folder could not be closed: %v", whyNot, keepError)
	}
	return false, whyNot
}

// oweUndo leaves every file of a rejected task as it is, because its worker could not be stopped, and notes that the undo has
// still to be done. The Owner sees the task as "Hoàn tác chưa xong" with the button "Làm lại", which finishes the undo first.
func (o *StudioDAGOrchestrator) oweUndo(cleanupContext context.Context, request StudioDAGRunRequest, node store.HarnessProductionDAGNode, task *folderTask, report StudioNodeExecutionReport, reason, whyNotStopped string, cause error) (StudioNodeExecutionReport, error) {
	record := task.rec
	record.Reason = whyRejected(reason, whyNotStopped)
	// An empty report says that the undo is owed and has not taken away anything yet. Without a report the undo would look as if
	// it were running at this moment.
	record.Status, record.Undo = taskUndoing, &TaskUndoReport{}
	saveError := task.snapshots.saveRecord(record)
	blockReason := fmt.Sprintf("the rejected task was not undone, because its worker could not be stopped (%s): %s", whyNotStopped, reason)
	o.traceUndo(cleanupContext, request, node, record, blockReason, TraceStatusBlocked)
	return o.markNodeBlocked(cleanupContext, node.ID, report, blockReason), errors.Join(store.ErrHarnessStopNotConfirmed, saveError, cause)
}

// whyRejected is the reason of a rejected task without the part about its worker that could not be stopped. The reason joins what
// the review, the worker, and the checker had to say.
//
// WARNING: the undo keeps this text for good. With that part in it, the card would go on saying that the worker is alive after
// the worker has ended and the folder is free. As long as it is true, addStopReasons puts it on the card.
func whyRejected(reason, whyNotStopped string) string {
	const betweenParts = " | "
	text := betweenParts + reason // so the first part is found like every other one
	text = strings.Replace(text, store.StopReasonSeparator+whyNotStopped, "", 1)
	text = strings.Replace(text, betweenParts+whyNotStopped, "", 1)
	text = strings.TrimPrefix(text, betweenParts)
	if text == "" {
		return "the review ended without a verdict"
	}
	return text
}

// addStopReasons says at an undo that is not finished when it waits for a worker that could not be stopped. The reason is read
// from the kept lock every time, so it is gone as soon as the worker has ended.
func (r *StudioDAGBatchRunner) addStopReasons(requestContext context.Context, undos []TaskUndoStatus) error {
	locks, canKeep := r.Orchestrator.Store.(keptLockStore)
	hasUnfinished := false
	for _, undo := range undos {
		hasUnfinished = hasUnfinished || undo.State == TaskStateUndoUnfinished
	}
	if !canKeep || !hasUnfinished {
		return nil
	}
	kept, listError := locks.KeptHarnessLocks(requestContext)
	if listError != nil {
		return listError
	}
	for index := range undos {
		for _, lock := range kept {
			isItsWorker := undos[index].SessionID == lock.State.SessionID && undos[index].State == TaskStateUndoUnfinished
			if isItsWorker && lock.WhyNotStopped != "" {
				undos[index].Reason = fmt.Sprintf("The undo waits, because the worker of this task could not be stopped: %s | %s", lock.WhyNotStopped, undos[index].Reason)
			}
		}
	}
	return nil
}

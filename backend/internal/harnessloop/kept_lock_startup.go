package harnessloop

import (
	"context"
	"errors"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// folderNotSettled stays on the card of a task whose worker has ended while its folder cannot be given free.
const folderNotSettled = "the undo in its folder is not finished, because another task is at work there"

// CheckRunsOfLastStart is ReconcileCapturedRuns of the coordinator for the start of the app, and finishes every undo that had to
// wait for one of those workers.
//
// WARNING: the undo comes before anybody else. A task of the board may wait for exactly the moment in which the lock goes. It
// would start in the rejected work, and the undo would later take its files away: an undo removes everything that was not in
// the folder before the rejected task.
func (r *StudioDAGBatchRunner) CheckRunsOfLastStart(startContext context.Context, interrupted []store.HarnessReviewState) error {
	problems := make([]error, 0, len(interrupted))
	for _, run := range interrupted {
		problems = append(problems, r.checkRunOfLastStart(startContext, run))
	}
	return errors.Join(problems...)
}

func (r *StudioDAGBatchRunner) checkRunOfLastStart(startContext context.Context, run store.HarnessReviewState) error {
	coordinator := r.Orchestrator.Coordinator
	giveBack, claimError := coordinator.endingRuns.claim(startContext, run.SessionID)
	if claimError != nil {
		return claimError
	}
	defer giveBack()
	owed, whyFolderStays, enterError := r.enterFolderThatOwesAnUndo(startContext, run.SessionID)
	if owed != nil {
		defer owed.leave()
	}
	released, checkError := coordinator.reconcileClaimedRun(startContext, run, whyFolderStays)
	if owed == nil || len(released) == 0 {
		return errors.Join(enterError, checkError)
	}
	// Another worker of the same folder may not have been checked yet. The undo waits for the last one.
	closedByAnother := folderClosedByWorker(startContext, coordinator.Store, owed.folder)
	if errors.Is(closedByAnother, ErrTaskFolderBusy) {
		return checkError
	}
	if closedByAnother != nil {
		return errors.Join(checkError, closedByAnother)
	}
	finishError := r.finishOwedWork(context.WithoutCancel(startContext), &keptFolders{tasks: []*folderTask{owed}, owes: true})
	return errors.Join(checkError, finishError)
}

// enterFolderThatOwesAnUndo keeps everybody else out of the session's folder when an undo there is not finished. It returns nil
// when no undo is owed. When somebody does not leave that folder in time, whyFolderStays is the reason to keep it closed.
func (r *StudioDAGBatchRunner) enterFolderThatOwesAnUndo(startContext context.Context, sessionID domain.SessionID) (owed *folderTask, whyFolderStays string, enterError error) {
	session, readError := r.sessionOf(startContext, sessionID)
	if readError != nil {
		return nil, "", readError
	}
	folder, folderError := canonicalFolder(session.Metadata.WorkspacePath)
	if errors.Is(folderError, ErrWorktreeMissing) {
		return nil, "", nil // without the folder there is nothing left to undo
	}
	if folderError != nil {
		return nil, "", folderError
	}
	snapshots, openError := TaskSnapshotsForStore(startContext, r.Orchestrator.Store)
	if openError != nil {
		return nil, "", openError
	}
	owes, recordError := snapshots.owesWork(folder)
	if recordError != nil || !owes {
		return nil, "", recordError
	}
	waitContext, endWait := context.WithTimeout(startContext, keptLockWait)
	defer endWait()
	entered, waitError := snapshots.enterFolder(waitContext, folder, nil, 0)
	if waitError != nil {
		return nil, folderNotSettled, waitError
	}
	return entered, "", nil
}

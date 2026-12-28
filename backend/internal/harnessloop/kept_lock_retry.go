package harnessloop

import (
	"context"
	"errors"
	"fmt"
	"sort"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// keptLockRetryLimit is how long the Owner waits after pressing "Làm lại" while the Harness tries once more to stop the last
// worker. The app gives up on an answer after a minute, and then nobody would read the reason.
const keptLockRetryLimit = 45 * time.Second

// keptLockWait is how long a task of a run waits for a worker that could not be stopped. Then the task is blocked with the
// reason, and the run goes on with the rest of its plan.
const keptLockWait = 30 * time.Second

// WorkerNotStoppedError answers "Làm lại" and a review start while the last worker of the folder still cannot be stopped.
type WorkerNotStoppedError struct {
	// TaskName is the task whose worker goes on.
	TaskName string
	Reason   string
}

// Error tells the Owner why nothing starts and what to do about it.
func (refusal *WorkerNotStoppedError) Error() string {
	return fmt.Sprintf("nothing was started: the last worker in this folder (task %q) could still not be stopped: %s. End that program, then try again",
		refusal.TaskName, refusal.Reason)
}

// Is makes the refusal count as a busy folder, which every caller knows how to show.
func (refusal *WorkerNotStoppedError) Is(target error) bool {
	return target == store.ErrWorktreeBlockedOrBusy
}

// freeKeptFolder tries once more to stop the workers that could not be stopped before in the given folders. When all of them
// have ended, it gives the folders free and finishes an undo that had to wait for that. Otherwise it returns the reason, and
// nothing but that reason has changed. Without such a worker it does nothing.
//
// askedBy is the session that asks, empty for the Owner. A worker cannot free the folder from itself: stopping it would end the
// very turn that waits for the answer.
//
// WARNING: only a lock that is marked as "the worker could not be stopped" is touched. During a normal review nobody is
// stopped here, however often a button is pressed.
func (r *StudioDAGBatchRunner) freeKeptFolder(requestContext context.Context, roots []string, askedBy domain.SessionID) error {
	coordinator := r.Orchestrator.Coordinator
	if coordinator == nil {
		return nil
	}
	locks, canKeep := coordinator.Store.(keptLockStore)
	if !canKeep {
		return nil
	}
	kept, listError := keptLocksIn(requestContext, locks, roots)
	if listError != nil || len(kept) == 0 {
		return listError
	}
	// The Owner may close the window. A worker that was stopped half-way needs its lock settled all the same.
	retryContext, endRetry := context.WithTimeout(context.WithoutCancel(requestContext), keptLockRetryLimit)
	defer endRetry()
	var claimsToGiveBack []func()
	defer func() {
		for _, giveBack := range claimsToGiveBack {
			giveBack()
		}
	}()
	for _, lock := range kept {
		giveBack, claimError := coordinator.endingRuns.claim(retryContext, lock.State.SessionID)
		if claimError != nil {
			return &WorkerNotStoppedError{TaskName: lock.TaskName, Reason: "somebody else is trying to stop it at this moment"}
		}
		claimsToGiveBack = append(claimsToGiveBack, giveBack)
	}
	// While this caller waited for the claims, another one may have stopped the workers, and new ones may be at work.
	stillKept, listError := keptLocksIn(requestContext, locks, roots)
	if listError != nil {
		return listError
	}
	kept = onlyClaimed(stillKept, kept)
	if len(kept) == 0 {
		return nil
	}
	for _, lock := range kept {
		if askedBy != "" && lock.State.SessionID == askedBy {
			return ErrWorkerTurnFirst
		}
	}
	return r.stopKeptWorkers(requestContext, retryContext, locks, kept)
}

// FreeKeptFolder is freeKeptFolder for the folder of one session. A review start calls it before anything else is written, so
// that a refused start leaves everything as it was.
func (r *StudioDAGBatchRunner) FreeKeptFolder(requestContext context.Context, sessionID, askedBy domain.SessionID) error {
	if r == nil || r.Orchestrator == nil || sessionID == "" {
		return nil
	}
	session, readError := r.sessionOf(requestContext, sessionID)
	if readError != nil {
		return readError
	}
	return r.freeKeptFolder(requestContext, []string{session.Metadata.WorkspacePath}, askedBy)
}

// claimReplay lets one replay of a run through and refuses a second one until the returned function is called. Trying to stop a
// worker takes a while, and a second press of "Làm lại" in that time would reset the tasks of the run that the first one starts.
func (r *StudioDAGBatchRunner) claimReplay(batchID string) (giveBack func(), isMine bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.replays[batchID] {
		return nil, false
	}
	if r.replays == nil {
		r.replays = map[string]bool{}
	}
	r.replays[batchID] = true
	return func() {
		r.mu.Lock()
		defer r.mu.Unlock()
		delete(r.replays, batchID)
	}, true
}

// folderClosedByWorker says whose worker keeps the folder closed because it could not be stopped. It returns nil when there is no
// such worker.
func folderClosedByWorker(requestContext context.Context, anyStore any, folder string) error {
	locks, canKeep := anyStore.(keptLockStore)
	if !canKeep {
		return nil
	}
	kept, listError := keptLocksIn(requestContext, locks, []string{folder})
	if listError != nil || len(kept) == 0 {
		return listError
	}
	whyNot := firstNonEmptyStr(kept[0].WhyNotStopped, "it is from before the restart of the app and is still being checked")
	return fmt.Errorf("%w: the last worker in it (task %q) could not be stopped: %s", ErrTaskFolderBusy, kept[0].TaskName, whyNot)
}

// keptLocksIn lists the kept locks of the given folders. The order is always the same, so that two callers who claim several
// sessions never wait for each other.
func keptLocksIn(requestContext context.Context, locks keptLockStore, roots []string) ([]store.KeptHarnessLock, error) {
	everywhere, listError := locks.KeptHarnessLocks(requestContext)
	if listError != nil {
		return nil, listError
	}
	var here []store.KeptHarnessLock
	for _, lock := range everywhere {
		for _, root := range roots {
			if sameKeptFolder(lock.Folder, root) {
				here = append(here, lock)
				break
			}
		}
	}
	sort.Slice(here, func(first, second int) bool { return here[first].State.SessionID < here[second].State.SessionID })
	return here, nil
}

func sameKeptFolder(lockedFolder, root string) bool {
	folder, folderError := canonicalFolder(root)
	return folderError == nil && isSameFolder(lockedFolder, folder)
}

func onlyClaimed(kept, claimed []store.KeptHarnessLock) []store.KeptHarnessLock {
	isClaimed := map[domain.SessionID]bool{}
	for _, lock := range claimed {
		isClaimed[lock.State.SessionID] = true
	}
	var both []store.KeptHarnessLock
	for _, lock := range kept {
		if isClaimed[lock.State.SessionID] {
			both = append(both, lock)
		}
	}
	return both
}

// stopKeptWorkers stops the workers of the kept locks, then settles their folders. The caller has claimed their sessions.
//
// WARNING: all workers are stopped before the first lock goes. An undo that had to wait is finished before anybody else can
// enter the folder: it takes away whatever is there now and was not there before the undone task, so the files of a new task
// would be lost with it.
func (r *StudioDAGBatchRunner) stopKeptWorkers(requestContext, retryContext context.Context, locks keptLockStore, kept []store.KeptHarnessLock) error {
	coordinator := r.Orchestrator.Coordinator
	turns, turnError := r.enterKeptFolders(retryContext, kept)
	if turnError != nil {
		return turnError
	}
	defer turns.leave()
	cleanupContext := context.WithoutCancel(requestContext)
	for _, lock := range kept {
		hasStopped, whyNot := coordinator.stopAndConfirm(retryContext, lock.State)
		if hasStopped {
			continue
		}
		_, keepError := locks.KeepHarnessRunLock(cleanupContext, lock.State.SessionID, lock.State.ActiveRunID, whyNot)
		return errors.Join(&WorkerNotStoppedError{TaskName: lock.TaskName, Reason: whyNot}, keepError)
	}
	for _, lock := range kept {
		_, releaseError := locks.ReleaseStoppedHarnessRun(cleanupContext, lock.State.SessionID, lock.State.ActiveRunID)
		if releaseError != nil {
			return releaseError
		}
	}
	return r.finishOwedWork(cleanupContext, turns)
}

// keptFolders are the folders of kept locks while their workers are being stopped.
type keptFolders struct {
	tasks []*folderTask
	// owes says that an undo or a Restore of one of these folders is not finished.
	owes bool
}

func (folders *keptFolders) leave() {
	for _, task := range folders.tasks {
		task.leave()
	}
}

// enterKeptFolders keeps everybody out of the folders of the kept locks. Tasks that wait for such a folder start as soon as its
// lock is gone. A folder in which somebody has the word already, for example a run that goes on with its other tasks, is left
// as it is, unless an undo has to be finished there.
func (r *StudioDAGBatchRunner) enterKeptFolders(requestContext context.Context, kept []store.KeptHarnessLock) (*keptFolders, error) {
	entered := &keptFolders{}
	snapshots, openError := TaskSnapshotsForStore(requestContext, r.Orchestrator.Store)
	if openError != nil {
		return nil, openError // nobody can say whether an undo is owed here
	}
	seen := map[string]bool{}
	for _, lock := range kept {
		folder, folderError := canonicalFolder(lock.Folder)
		if folderError != nil || seen[foldName(folder)] {
			continue
		}
		seen[foldName(folder)] = true
		unlock, isFree := snapshots.tryLockFolder(folder)
		owes, readError := snapshots.owesWork(folder)
		if isFree {
			entered.tasks = append(entered.tasks, &folderTask{snapshots: snapshots, folder: folder, unlock: unlock})
		} else if owes {
			readError = errors.Join(readError, ErrTaskFolderBusy)
		}
		if readError != nil {
			entered.leave()
			return nil, readError
		}
		entered.owes = entered.owes || owes
	}
	return entered, nil
}

// owesWork reports whether an undo or a Restore in the folder has files left to change.
func (snapshots *TaskSnapshots) owesWork(folder string) (bool, error) {
	records, readError := snapshots.records(folder)
	if readError != nil {
		return false, readError
	}
	for _, record := range records {
		if record.Status == taskUndoing || record.Status == taskRestoring {
			return true, nil
		}
	}
	return false, nil
}

// finishOwedWork finishes the undos and Restores that had to wait for a worker.
func (r *StudioDAGBatchRunner) finishOwedWork(cleanupContext context.Context, folders *keptFolders) error {
	if !folders.owes {
		return nil
	}
	for _, task := range folders.tasks {
		records, readError := task.snapshots.records(task.folder)
		if readError != nil {
			return readError
		}
		if len(records) == 0 {
			continue
		}
		policy, policyError := r.Orchestrator.Store.GetHarnessProjectPolicy(cleanupContext, records[len(records)-1].ProjectID)
		if policyError != nil {
			return policyError
		}
		_, finishError := task.finishInterrupted(cleanupContext, policy.ProtectedBranches)
		r.Orchestrator.settleFinished(cleanupContext, task)
		if finishError != nil {
			return finishError
		}
	}
	return nil
}

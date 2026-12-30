package harnessloop

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// ErrWorkerTurnFirst answers a review start that would have to wait for the very worker who asks, or whose turn is open.
var ErrWorkerTurnFirst = errors.New("the Harness took the earlier attempt at this task back, so nothing is checked before its worker has done the work again. " +
	"The worker's own turn is still open: end it. The next review start by the Owner or the orchestrator gives the task to the worker first")

// ReviewStart is one request to check the work of a session outside a run: by the Owner, by the orchestrator's tool, by the
// "ao" command, or by the daemon after a Grant was approved.
type ReviewStart struct {
	Review TriggerReviewInput
	// AskedBy is the session that asks. Empty means the Owner, the daemon, or a caller that did not give its name.
	AskedBy domain.SessionID
	// BuildRun returns the request a replay of the task's run would use, with the settings of today.
	BuildRun func(ctx context.Context, run UnifiedRunState) (UnifiedRunRequest, error)
}

// sessionUndo says what an undo or a Restore still demands before a session's work can be checked.
type sessionUndo struct {
	projectID domain.ProjectID
	// at is the task's place in its last run.
	at taskNodeRef
	// workerFirst: the task was undone and its worker has not finished a turn since.
	workerFirst bool
	// restored: the rejected version is back in the folder and waits for the checks.
	restored bool
	// unfinished are undos and Restores in the session's folder that still have files to change.
	unfinished []*taskRecord
	workerBusy bool
}

// nothingToDo reports whether the session's work can be reviewed as always, because no undo or Restore is waiting for anything.
func (u sessionUndo) nothingToDo() bool {
	return !u.workerFirst && !u.restored && len(u.unfinished) == 0
}

// StartReview is the one place where a review start outside a run decides who comes first. A task that was undone goes to its
// worker before anybody checks the folder, and a restored one goes to the checks. Both run like a task of a run: with a
// starting snapshot, under the folder's lock, and with an undo after a rejection. While an undo or a Restore has files left
// to change, nothing is checked. The second result is false when no undo concerns the session: the caller then starts the
// review as always.
//
// When the last worker of the folder could not be stopped, it is tried once more before anything else. When that fails again,
// the answer is the reason, and nothing has changed.
//
// WARNING: every way to start a review outside a run has to pass here. One that does not would let a reviewer accept the
// untouched base of a task that nobody has done.
func (r *StudioDAGBatchRunner) StartReview(ctx context.Context, in ReviewStart) (store.HarnessReviewSnapshot, bool, error) {
	none := store.HarnessReviewSnapshot{}
	sid := domain.SessionID(strings.TrimSpace(string(in.Review.SessionID)))
	freeError := r.FreeKeptFolder(ctx, sid, in.AskedBy)
	if freeError != nil {
		return none, true, freeError
	}
	undo, err := r.undoOfSession(ctx, sid)
	if err != nil {
		return none, true, err
	}
	if undo.nothingToDo() {
		return none, false, nil
	}
	st := r.Orchestrator.Store
	snap, err := st.GetHarnessReviewSnapshot(ctx, sid)
	if err != nil {
		return none, true, err
	}
	// WARNING: these answers come before any lock or wait. The worker's own turn is open while it asks, and the start waits
	// for that turn to end.
	// A caller without a name may be that worker too: a plain command from its shell looks like the Owner.
	workersTurnIsOpen := in.AskedBy == sid || (in.AskedBy == "" && undo.workerBusy)
	if workersTurnIsOpen && len(undo.unfinished) > 0 {
		return snap, true, unfinishedReason(undo.unfinished[0])
	}
	if workersTurnIsOpen && undo.workerFirst {
		return snap, true, ErrWorkerTurnFirst
	}
	if snap.State.ActiveRunID != "" || !r.claimReviewStart(sid) {
		if in.Review.CoalesceDuplicate {
			return snap, true, nil // an AI that asks twice hears how the first start stands
		}
		return snap, true, store.ErrHarnessRunBusy
	}
	defer r.releaseReviewStart(sid)

	if len(undo.unfinished) > 0 {
		for _, rec := range undo.unfinished {
			if err := r.finishInterruptedIn(ctx, undo.projectID, rec); err != nil {
				return snap, true, err
			}
		}
		if undo, err = r.undoOfSession(ctx, sid); err != nil {
			return snap, true, err
		}
		if undo.nothingToDo() {
			return none, false, nil
		}
	}
	runErr := r.runTaskOutsideARun(ctx, in, undo, workersTurnIsOpen)
	if after, sErr := st.GetHarnessReviewSnapshot(context.WithoutCancel(ctx), sid); sErr == nil {
		snap = after
	}
	if errors.Is(runErr, ErrTaskUndoUnfinished) || !errors.Is(runErr, ErrStudioDAGBlocked) {
		return snap, true, runErr
	}
	return snap, true, nil // rejected or blocked: the snapshot says so, as after any other review
}

// ConcernedByUndo reports whether an undo or a Restore stands between a session's earlier check results and a new review.
// Those results are about files that are not in the folder any more, or were not when they were written.
func (r *StudioDAGBatchRunner) ConcernedByUndo(ctx context.Context, sessionID domain.SessionID) (bool, error) {
	undo, err := r.undoOfSession(ctx, sessionID)
	return !undo.nothingToDo(), err
}

// dropReviewsFromBeforeAnUndo uses up, when the app starts, every automatic review whose Grant was approved before the last
// undo or Restore of the session's task. The run that did that review is over; an older version could leave it open, and so
// can checks that were cut off. An approval after the undo is a new wish and keeps its review.
//
// WARNING: this has to run before the daemon opens the reviews that are still waiting. Otherwise opening the app lets a
// worker loose on a task nobody asked for again, or takes the files away that the Owner has just restored.
func (r *StudioDAGBatchRunner) dropReviewsFromBeforeAnUndo(ctx context.Context) error {
	st := r.Orchestrator.Store
	grants, ok := st.(interface {
		ListPendingGrantQADispatches(ctx context.Context) ([]store.HarnessGrant, error)
	})
	if !ok {
		return nil
	}
	waiting, err := grants.ListPendingGrantQADispatches(ctx)
	if err != nil || len(waiting) == 0 {
		return err
	}
	t, err := TaskSnapshotsForStore(ctx, st)
	if err != nil {
		return err
	}
	all, err := t.allRecords()
	if err != nil {
		return err
	}
	for _, grant := range waiting {
		for _, rec := range all {
			undoneOrRestored := rec.Status == taskUndone || rec.Status == taskUndoing || rec.Status == taskRestored || rec.Status == taskRestoring
			if rec.SessionID != grant.SessionID || !undoneOrRestored || grant.DecidedAt == nil || grant.DecidedAt.After(rec.UpdatedAt) {
				continue
			}
			if err := r.Orchestrator.spendGrantReview(ctx, grant.SessionID); err != nil {
				return err
			}
			break
		}
	}
	return nil
}

// claimReviewStart lets one review start of a session through and refuses a second one until releaseReviewStart. The stored
// review state shows a start only later, so two quick clicks would otherwise both give the task to its worker.
func (r *StudioDAGBatchRunner) claimReviewStart(sessionID domain.SessionID) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.reviewStarts[sessionID] {
		return false
	}
	if r.reviewStarts == nil {
		r.reviewStarts = map[domain.SessionID]bool{}
	}
	r.reviewStarts[sessionID] = true
	return true
}

// releaseReviewStart ends the claim: the review is over or was refused, and the next one may start.
func (r *StudioDAGBatchRunner) releaseReviewStart(sessionID domain.SessionID) {
	r.mu.Lock()
	defer r.mu.Unlock()
	delete(r.reviewStarts, sessionID)
}

// undoOfSession reads from the stored records what the last undo or Restore of a session's task demands. A session that was
// never undone has nothing.
func (r *StudioDAGBatchRunner) undoOfSession(ctx context.Context, sessionID domain.SessionID) (sessionUndo, error) {
	var undo sessionUndo
	if r == nil || r.Orchestrator == nil || sessionID == "" {
		return undo, nil
	}
	st := r.Orchestrator.Store
	if _, ok := st.(interface {
		HarnessDataDir(ctx context.Context) (string, error)
	}); !ok {
		return undo, nil // a store without a data folder has never kept a snapshot
	}
	t, err := TaskSnapshotsForStore(ctx, st)
	if err != nil {
		return undo, err
	}
	all, err := t.allRecords()
	if err != nil {
		return undo, err
	}
	var latest *taskRecord
	for _, rec := range all {
		if rec.SessionID == sessionID && len(rec.Nodes) > 0 && (latest == nil || beganLater(rec, latest)) {
			latest = rec
		}
	}
	sess, err := r.sessionOf(ctx, sessionID)
	if err != nil {
		return undo, err
	}
	undo.projectID, undo.workerBusy = sess.ProjectID, sess.Activity.State == domain.ActivityActive
	workFolder, _ := canonicalFolder(sess.Metadata.WorkspacePath)
	for _, rec := range all {
		half := rec.Status == taskUndoing || rec.Status == taskRestoring
		here := foldName(rec.Folder) == foldName(workFolder) || (latest != nil && foldName(rec.Folder) == foldName(latest.Folder))
		if half && here {
			undo.unfinished = append(undo.unfinished, rec)
		}
	}
	if latest == nil {
		line, found := r.Orchestrator.expiredUndoOf(ctx, sess.ProjectID, sessionID)
		undo.workerFirst, undo.at = found, taskNodeRef{line.BatchID, line.NodeID}
		return undo, nil
	}
	undo.at = latest.Nodes[len(latest.Nodes)-1]
	folder := inFolder(all, latest.Folder)
	switch state, _ := t.undoStateOf(latest, folder); state {
	case TaskStateUndone:
		undo.workerFirst = true
	case TaskStateRestored:
		undo.restored = true
	case "":
		if latest.Status == taskAccepted || attemptTakenBack(folder, sessionID, undo.at) == nil {
			return undo, nil
		}
		done, err := workerTurnDone(ctx, st, sessionID)
		undo.workerFirst = !done
		return undo, err
	}
	return undo, nil
}

// sessionOf reads the worker's session. An unknown session, or a store that keeps none, gives an empty record.
func (r *StudioDAGBatchRunner) sessionOf(ctx context.Context, sessionID domain.SessionID) (domain.SessionRecord, error) {
	sessions, ok := r.Orchestrator.Store.(interface {
		GetSession(ctx context.Context, id domain.SessionID) (domain.SessionRecord, bool, error)
	})
	if !ok {
		return domain.SessionRecord{}, nil
	}
	sess, _, err := sessions.GetSession(ctx, sessionID)
	return sess, err
}

// unfinishedReason says why nothing can be checked in the folder, with the names of the files.
func unfinishedReason(rec *taskRecord) error {
	var open []string
	step := ErrTaskUndoUnfinished
	if rec.Status == taskRestoring {
		step = ErrTaskRestoreUnfinished
		if rec.Restore != nil {
			open = rec.Restore.Unfinished
		}
	} else if rec.Undo != nil {
		open = rec.Undo.Unfinished
	}
	detail := "it was cut off"
	if len(open) > 0 {
		detail = "still to be changed: " + strings.Join(open, ", ")
	}
	return &TaskFilesLockedError{Files: names(open), unfinished: step, detail: detail}
}

// finishInterruptedIn completes the undo or the Restore of rec, and any other one in its folder, before somebody works or
// checks there. It takes the folder's lock like a task and refuses while a run or a review is active in the folder.
func (r *StudioDAGBatchRunner) finishInterruptedIn(ctx context.Context, projectID domain.ProjectID, rec *taskRecord) error {
	st := r.Orchestrator.Store
	if err := r.refuseActiveFolder(ctx, projectID, rec.Folder); err != nil {
		return err
	}
	policy, err := st.GetHarnessProjectPolicy(ctx, projectID)
	if err != nil {
		return err
	}
	t, err := TaskSnapshotsForStore(ctx, st)
	if err != nil {
		return err
	}
	unlock, ok := t.tryLockFolder(rec.Folder)
	if !ok {
		return ErrTaskFolderBusy
	}
	task := &folderTask{snapshots: t, folder: rec.Folder, unlock: unlock}
	defer task.leave()
	_, err = task.finishInterrupted(ctx, policy.ProtectedBranches)
	r.Orchestrator.settleFinished(ctx, task)
	return err
}

// runTaskOutsideARun gives one undone or restored task back to the engine of the runs: the worker first when it was undone,
// the checks at once when it was restored. The same code as in a run accepts it, or undoes it.
func (r *StudioDAGBatchRunner) runTaskOutsideARun(ctx context.Context, in ReviewStart, undo sessionUndo, workersTurnIsOpen bool) error {
	orch, st := r.Orchestrator, r.Orchestrator.Store
	node, err := st.GetHarnessProductionDAGNode(ctx, undo.at.NodeID)
	if err != nil {
		return err
	}
	run, found, err := r.GetUnifiedRunState(ctx, node.ProjectID, node.BatchID)
	if err != nil {
		return err
	}
	if !found || in.BuildRun == nil {
		return fmt.Errorf("%w: %s", store.ErrHarnessUnifiedRunNotFound, node.BatchID)
	}
	req, err := in.BuildRun(ctx, run)
	if err != nil {
		return err
	}
	req = r.resolveUnifiedRequest(run.HarnessUnifiedRun, &req)
	folder, err := canonicalFolder(r.folderOf(ctx, req, node))
	if err != nil {
		return err
	}
	if err := r.refuseActiveFolder(ctx, node.ProjectID, folder); err != nil {
		return err
	}
	branchRefusal := r.refuseFolderBranch(ctx, node.ProjectID, folder)
	if branchRefusal != nil {
		return branchRefusal
	}
	policy, _, err := r.policyForRun(ctx, node.ProjectID, req)
	if err != nil {
		return err
	}
	dagReq := req.toStudioDAGRequest(nil)
	dagReq.reviewStart, dagReq.joinOwnTurn = &in.Review, workersTurnIsOpen
	dagReq.QuarantineOnStuck, dagReq.DisableQuarantine = true, false
	if workersTurnIsOpen {
		// WARNING: the worker's own turn is open. A repair turn would wait for that turn to end, and an undo would take files
		// away under its hands. So a rejected check ends here with a plain answer.
		dagReq.QuarantineOnStuck, dagReq.DisableQuarantine = false, true
		dagReq.AutoFixFn = func(context.Context, FixRequest) error { return errOwnTurnOpen }
		dagReq.AutoFixFreshSessionFn = func(context.Context, FreshSessionFixRequest) error { return errOwnTurnOpen }
	}
	var roles store.HarnessFourPolarRoles
	var contract store.HarnessQualityContract
	if !dagReq.quick {
		if roles, err = orch.resolveAndValidateFourPolarRoles(ctx, dagReq); err != nil {
			return err
		}
		if contract, err = st.GetLatestHarnessQualityContractForBatch(ctx, node.ProjectID, node.BatchID); err != nil || contract.LockedAt.IsZero() {
			return errors.Join(ErrQualityContractRequired, err)
		}
	}
	empty := ""
	if node, err = st.UpdateHarnessProductionDAGNodeState(ctx, store.UpdateHarnessProductionDAGNodeStateInput{
		NodeID: node.ID, Status: store.HarnessDAGNodePending, HandoffRevision: &empty, BlockReason: &empty,
	}); err != nil {
		return err
	}
	_, err = orch.executeSingleSpecialistNode(ctx, dagReq, policy, roles, contract, node)
	return err
}

// errOwnTurnOpen ends a rejected review that the worker had asked for in the middle of its own turn: the repair would wait for
// that turn to end, and the turn for the review.
var errOwnTurnOpen = errors.New("the worker's own turn was open when this review started, so it was not called for a repair")

// folderOf is where the engine lets a node work.
func (r *StudioDAGBatchRunner) folderOf(ctx context.Context, req UnifiedRunRequest, node store.HarnessProductionDAGNode) string {
	if !strings.EqualFold(req.Preset, store.HarnessUnifiedPresetQuick) && req.ResolveNodeWorkspaceFn != nil {
		if folder, err := req.ResolveNodeWorkspaceFn(ctx, node); err == nil && strings.TrimSpace(folder) != "" {
			return folder
		}
	}
	return quickNodeWorktreePath(ctx, r.Orchestrator.Store, node, req.WorkspaceRoot)
}

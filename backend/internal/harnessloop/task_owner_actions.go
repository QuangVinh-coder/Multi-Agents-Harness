package harnessloop

import (
	"context"
	"errors"
	"fmt"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// ErrTaskUndoFinished refuses a second undo of a task whose undo has nothing left to do.
var ErrTaskUndoFinished = errors.New("this task has no unfinished undo")

// TaskRestoreReport says what a restore changed: PutBack are files of the rejected version that are there again,
// Removed are files the task had deleted, which are gone again. Unfinished are files that were locked; pressing Restore
// again goes on with them.
type TaskRestoreReport struct {
	PutBack    []string `json:"filesPutBack"`
	Removed    []string `json:"filesRemoved"`
	Unfinished []string `json:"filesUnfinished,omitempty"`
}

// RestoreTask puts the rejected version of a node's task back into its folder and leaves one line in the trace. Nothing
// starts by itself; the next start sends the task straight to the checks.
func (r *StudioDAGBatchRunner) RestoreTask(ctx context.Context, projectID domain.ProjectID, batchID, nodeID string) (TaskRestoreReport, error) {
	report := TaskRestoreReport{PutBack: []string{}, Removed: []string{}}
	err := r.withRejectedTask(ctx, projectID, batchID, nodeID, func(t *TaskSnapshots, rec *taskRecord, recs []*taskRecord) error {
		var half *taskRecord
		if rec.Status == taskRestoring { // go on with a restore that did not finish
			for _, from := range recs {
				if from.Seq == rec.RestoredFrom {
					half, rec = rec, from
					break
				}
			}
		}
		if rec.Status != taskUndone {
			return ErrTaskNotUndone
		}
		restored, _, err := t.restoreRecord(ctx, rec, half)
		if err != nil {
			return err
		}
		report.PutBack, report.Removed = restored.Restore.PutBack, restored.Restore.Removed
		r.Orchestrator.traceRestore(ctx, restored)
		if review, ok := r.Orchestrator.Store.(taskReviewStore); ok {
			return review.SetHarnessWorkerTurnDone(ctx, restored.SessionID, true)
		}
		return nil
	})
	return report, err
}

// UndoTaskAgain goes on with an undo that a locked file had stopped.
func (r *StudioDAGBatchRunner) UndoTaskAgain(ctx context.Context, projectID domain.ProjectID, batchID, nodeID string) (*TaskUndoReport, error) {
	var report *TaskUndoReport
	err := r.withRejectedTask(ctx, projectID, batchID, nodeID, func(t *TaskSnapshots, rec *taskRecord, recs []*taskRecord) error {
		if rec.Status != taskUndoing {
			return ErrTaskUndoFinished
		}
		if later := laterTask(rec, recs); later != nil {
			return fmt.Errorf("%w: %s", ErrNewerTaskStands, later.label())
		}
		undoErr := t.undoRecord(ctx, rec)
		report = rec.Undo
		status, reason := TraceStatusQuarantined, "undo asked for again"
		if undoErr != nil {
			status = TraceStatusBlocked
		}
		node := store.HarnessProductionDAGNode{ID: nodeID, PhaseNo: store.HarnessDAGPhaseNoSpecialistExec}
		r.Orchestrator.traceUndo(ctx, StudioDAGRunRequest{ProjectID: projectID, BatchID: batchID}, node, rec, reason, status)
		if undoErr != nil {
			return undoErr
		}
		return r.Orchestrator.markNodeUndone(ctx, nodeID, rec.SessionID, "", rec.Folder, reason+report.note(), rec.IgnoreGlobs)
	})
	return report, err
}

// withRejectedTask hands over the latest start of a node's task with its folder locked. It refuses while a run is
// active in the folder and on a protected branch.
func (r *StudioDAGBatchRunner) withRejectedTask(
	ctx context.Context,
	projectID domain.ProjectID,
	batchID, nodeID string,
	do func(t *TaskSnapshots, rec *taskRecord, recs []*taskRecord) error,
) error {
	st := r.Orchestrator.Store
	node, err := st.GetHarnessProductionDAGNode(ctx, nodeID)
	if err != nil {
		return err
	}
	if node.ProjectID != projectID || node.BatchID != batchID {
		return store.ErrHarnessDAGNodeNotFound
	}
	t, err := TaskSnapshotsForStore(ctx, st)
	if err != nil {
		return err
	}
	rec, _, err := t.findTask("", batchID, nodeID)
	if err != nil {
		return err
	}
	unlock, ok := t.tryLockFolder(rec.Folder)
	if !ok {
		return ErrTaskFolderBusy
	}
	defer unlock()
	rec, recs, err := t.findTask(rec.Folder, batchID, nodeID)
	if err != nil {
		return err
	}
	if err := r.refuseActiveFolder(ctx, projectID, rec.Folder); err != nil {
		return err
	}
	policy, err := st.GetHarnessProjectPolicy(ctx, projectID)
	if err != nil {
		return err
	}
	if err := refuseProtectedBranch(ctx, rec.Folder, policy.ProtectedBranches); err != nil {
		return err
	}
	return do(t, rec, recs)
}

// refuseActiveFolder looks for a run that works in the folder, or may still do so before it ends.
func (r *StudioDAGBatchRunner) refuseActiveFolder(ctx context.Context, projectID domain.ProjectID, folder string) error {
	st := r.Orchestrator.Store
	if busy, err := reviewAtWork(ctx, st, folder); err != nil {
		return err
	} else if busy {
		if closedError := folderClosedByWorker(ctx, st, folder); closedError != nil {
			return closedError
		}
		return fmt.Errorf("%w: a review is at work", ErrTaskFolderBusy)
	}
	projectRoot := ""
	if projects, ok := st.(interface {
		GetProject(ctx context.Context, id string) (domain.ProjectRecord, bool, error)
	}); ok {
		if project, found, err := projects.GetProject(ctx, string(projectID)); err == nil && found {
			projectRoot = project.Path
		}
	}
	var batches []string
	if runs, ok := st.(UnifiedRunStore); ok {
		active, err := runs.ListActiveHarnessUnifiedRuns(ctx, projectID)
		if err != nil {
			return err
		}
		for _, run := range active {
			batches = append(batches, run.BatchID)
		}
	}
	for _, run := range r.ListActiveBatchRuns() {
		if run.ProjectID == projectID {
			batches = append(batches, run.BatchID)
		}
	}
	for _, batch := range batches {
		busy := isSameFolder(projectRoot, folder)
		snap, err := st.GetHarnessProductionDAGSnapshot(ctx, projectID, batch)
		if err != nil {
			return err
		}
		for _, n := range snap.Nodes {
			busy = busy || isSameFolder(quickNodeWorktreePath(ctx, st, n, projectRoot), folder)
		}
		if busy {
			return fmt.Errorf("%w: %s", ErrTaskFolderBusy, batch)
		}
	}
	return nil
}

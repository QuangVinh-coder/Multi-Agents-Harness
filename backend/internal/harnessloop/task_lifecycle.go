package harnessloop

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// taskStart names the task that is about to begin and what it may touch.
type taskStart struct {
	projectID   domain.ProjectID
	sessionID   domain.SessionID
	batchID     string
	nodeID      string
	grantKey    string
	spec        folderSpec
	ignoreGlobs []string
	protected   []string
}

// folderTask is one task at work in one folder. It holds the folder's lock from enterFolder to leave.
type folderTask struct {
	snapshots *TaskSnapshots
	folder    string
	unlock    func()
	rec       *taskRecord
	// again says that the task was undone before this start, restored that its rejected version was put back.
	again, restored bool
	// before is the undone attempt when again is set.
	before *taskRecord
	// takenBack is the undone attempt that no finished start has replaced since, also behind a turn that a dead daemon left
	// half-way. The worker has to hear about it.
	takenBack *taskRecord
	// finished are older tasks whose interrupted undo or Restore this start had to finish first.
	finished []*taskRecord
}

// enterFolder waits until no other task works in the folder: tasks in one folder never run at the same time. A stop ends
// the waiting after stopWait more.
func (t *TaskSnapshots) enterFolder(ctx context.Context, root string, shouldStop func() bool, stopWait time.Duration) (*folderTask, error) {
	folder, err := canonicalFolder(root)
	if err != nil {
		return nil, err
	}
	unlock, err := t.lockFolder(ctx, folder, shouldStop, stopWait)
	if err != nil {
		return nil, err
	}
	return &folderTask{snapshots: t, folder: folder, unlock: unlock}, nil
}

func (f *folderTask) leave() { f.unlock() }

// begin gives the task its starting snapshot before its first write. A task that goes on, or is repeated in a folder
// nothing else has changed since, keeps its first one.
func (f *folderTask) begin(ctx context.Context, in taskStart) error {
	t := f.snapshots
	t.cleanUpWhenDue()
	recs, err := f.finishInterrupted(ctx, in.protected)
	if err != nil {
		return err
	}
	in.spec.SkipDir = filepath.Dir(t.Dir)
	f.takenBack = attemptTakenBack(recs, in.sessionID, taskNodeRef{in.batchID, in.nodeID})
	last := lastStartOf(recs, in)
	if last != nil && last.Status != taskUndone && laterTask(last, recs) == nil {
		keep := last.Status == taskRunning && last.EndState == "" // the daemon died in the middle of the turn
		if !keep && last.EndState != "" {
			state, err := t.stateNow(ctx, last)
			if err != nil {
				return err
			}
			keep = state == last.EndState
		}
		if keep {
			f.rec, f.restored = last, last.Status == taskRestored
			last.Status, last.EndState = taskRunning, ""
			last.ProjectID, last.GrantKey = in.projectID, in.grantKey
			if !last.hasNode(in.batchID, in.nodeID) {
				last.Nodes = append(last.Nodes, taskNodeRef{in.batchID, in.nodeID})
			}
			return t.saveRecord(last)
		}
	}
	t.inUse.RLock()
	defer t.inUse.RUnlock()
	f.rec, err = t.newRecord(ctx, f.folder, in.spec, in.ignoreGlobs, func(r *taskRecord) {
		r.Status = taskRunning
		r.ProjectID, r.SessionID, r.GrantKey, r.Nodes = in.projectID, in.sessionID, in.grantKey, []taskNodeRef{{in.batchID, in.nodeID}}
	})
	if err != nil {
		return err
	}
	if last == nil {
		return nil
	}
	f.again, f.restored, f.before = last.Status == taskUndone, last.Status == taskRestored, last
	if last.Status != taskUndone && last.Status != taskAccepted {
		last.Status = taskSuperseded
		return t.saveRecord(last)
	}
	return nil
}

// lastStartOf finds the latest start of the same task: the same node, or the same session with the same Grant as
// long as its work was neither accepted nor undone. A restored version always belongs to its session.
func lastStartOf(recs []*taskRecord, in taskStart) *taskRecord {
	for i := len(recs) - 1; i >= 0; i-- {
		rec := recs[i]
		if rec.hasNode(in.batchID, in.nodeID) {
			return rec
		}
		if in.sessionID == "" || rec.SessionID != in.sessionID {
			continue
		}
		if rec.Status == taskAccepted || (rec.Status != taskUndone && rec.Status != taskRestored && rec.GrantKey != in.grantKey) {
			return nil
		}
		return rec
	}
	return nil
}

// finishInterrupted completes an undo or a restore that a locked file or a kill cut short, so that no task begins in
// a folder that is half one thing and half another.
func (f *folderTask) finishInterrupted(ctx context.Context, protected []string) ([]*taskRecord, error) {
	t := f.snapshots
	recs, err := t.records(f.folder)
	if err != nil {
		return nil, err
	}
	for i := len(recs) - 1; i >= 0; i-- {
		if s := recs[i].Status; s == taskUndoing || s == taskRestoring {
			if err := refuseProtectedBranch(ctx, f.folder, protected); err != nil {
				return nil, err
			}
		}
		switch rec := recs[i]; rec.Status {
		case taskUndoing:
			if err := t.undoRecord(ctx, rec); err != nil {
				return nil, fmt.Errorf("task %s was rejected before: %w", rec.label(), err)
			}
			f.finished = append(f.finished, rec)
		case taskRestoring:
			for _, from := range recs[:i] {
				if from.Seq == rec.RestoredFrom {
					if _, _, err := t.restoreRecord(ctx, from, rec); err != nil {
						return nil, fmt.Errorf("task %s was being restored: %w", rec.label(), err)
					}
					f.finished = append(f.finished, rec)
				}
			}
		}
	}
	return recs, nil
}

// newRecord stores the folder as it is now under the folder's next number. The record is written last: until then
// the snapshot does not count.
func (t *TaskSnapshots) newRecord(ctx context.Context, folder string, spec folderSpec, ignoreGlobs []string, fill func(*taskRecord)) (*taskRecord, error) {
	tree, err := captureWorktreeSnapshotWithOptions(ctx, folder, ignoreGlobs)
	if err != nil {
		return nil, err
	}
	start, err := t.takeState(ctx, folder, spec, true)
	if err != nil {
		return nil, err
	}
	seq, dir, err := t.newTaskDir(folder)
	if err != nil {
		return nil, err
	}
	rec := &taskRecord{
		Seq: seq, Folder: folder, BaseRevision: tree.Revision, BaseTreeSHA: tree.TreeSHA, IgnoreGlobs: ignoreGlobs, CreatedAt: t.Now(), dir: dir,
	}
	fill(rec)
	if err := writeJSONFile(filepath.Join(dir, "start.json"), start); err != nil {
		return nil, err
	}
	return rec, t.saveRecord(rec)
}

// noteMerge remembers where the merge left HEAD.
func (f *folderTask) noteMerge(ctx context.Context) error {
	head, err := snapshotGit(ctx, f.folder, nil, "rev-parse", "HEAD")
	if err != nil {
		return err
	}
	f.rec.MergeHead = strings.TrimSpace(string(head))
	return f.snapshots.saveRecord(f.rec)
}

// takeOldMergeBack readies the integration copy for a new merge after a rejected attempt was undone. The undo put the files
// and the staging area back but never moves HEAD, so the copy looks changed against the old merge. Its branch goes
// back to where it was, unless anything else happened in the copy, such as a commit of the AI.
func (f *folderTask) takeOldMergeBack(ctx context.Context) error {
	if !f.again || f.before.MergeHead == "" {
		return nil
	}
	was, err := f.before.start()
	if err != nil {
		return err
	}
	now, err := f.rec.start()
	if err != nil {
		return err
	}
	if now.Git.Head != f.before.MergeHead || now.Git.Branch != was.Git.Branch {
		return nil
	}
	same := *now
	same.Git.Head = was.Git.Head
	if same.state() != was.state() {
		return nil
	}
	_, err = snapshotGit(ctx, f.folder, nil, "update-ref", "-m", "harness: the merge of a rejected attempt is taken back", "HEAD", was.Git.Head, now.Git.Head)
	return err
}

// stateNow reads the folder the way the task's own snapshot was read.
func (t *TaskSnapshots) stateNow(ctx context.Context, rec *taskRecord) (string, error) {
	start, err := rec.start()
	if err != nil {
		return "", err
	}
	now, err := t.takeState(ctx, rec.Folder, start.Spec, false)
	if err != nil {
		return "", err
	}
	return now.state(), nil
}

// accept notes that the checks passed. The files stay as they are, uncommitted.
func (f *folderTask) accept(ctx context.Context) { f.endTurn(ctx, taskAccepted) }

// end is called when the task leaves the folder for whatever reason; accepted and undone tasks are settled already.
func (f *folderTask) end(ctx context.Context) {
	if f.rec != nil && f.rec.Status == taskRunning {
		f.endTurn(ctx, taskOpen)
	}
}

func (f *folderTask) endTurn(ctx context.Context, status string) {
	// Without a readable state the next start takes a new snapshot, which never costs an older file.
	f.rec.EndState, _ = f.snapshots.stateNow(ctx, f.rec)
	f.rec.Status = status
	_ = f.snapshots.saveRecord(f.rec)
}

// findTask returns the latest start of a node together with all records of its folder. Folder narrows the search
// when the caller knows it.
func (t *TaskSnapshots) findTask(folder, batchID, nodeID string) (*taskRecord, []*taskRecord, error) {
	var recs []*taskRecord
	var err error
	if folder != "" {
		recs, err = t.records(folder)
	} else {
		recs, err = t.allRecords()
	}
	if err != nil {
		return nil, nil, err
	}
	var found *taskRecord
	for _, rec := range recs {
		if rec.hasNode(batchID, nodeID) && (found == nil || rec.CreatedAt.After(found.CreatedAt) || rec.Folder == found.Folder && rec.Seq > found.Seq) {
			found = rec
		}
	}
	if found == nil {
		return nil, nil, ErrTaskSnapshotMissing
	}
	if folder == "" {
		recs, err = t.records(found.Folder)
	}
	return found, recs, err
}

// laterTask returns a task that began in the folder after rec and was not undone.
func laterTask(rec *taskRecord, recs []*taskRecord) *taskRecord {
	for _, other := range recs {
		if other.Seq > rec.Seq && other.Status != taskUndone {
			return other
		}
	}
	return nil
}

func refuseProtectedBranch(ctx context.Context, folder string, protected []string) error {
	branch, err := ResolveCurrentGitBranch(ctx, folder)
	if errors.Is(err, ErrDetachedHeadLease) {
		return nil // on no branch at all, so on no protected one
	}
	if err != nil {
		return fmt.Errorf("undo needs to know the Git branch: %w", err)
	}
	if IsProtectedBranch(branch, protected) {
		return fmt.Errorf("%w: branch %q is protected, its folder is left alone", store.ErrHarnessProtectedBranchLease, branch)
	}
	return nil
}

// UndoNodeChanges puts the folder of a rejected task back to the task's start, byte for byte. It is the only undo of the
// Harness. It refuses, and touches nothing, on a protected branch, without a starting snapshot, and underneath a
// later task that still stands.
func UndoNodeChanges(ctx context.Context, st any, req NodeRollbackRequest) (*TaskUndoReport, error) {
	if strings.TrimSpace(req.WorkspaceRoot) == "" {
		return nil, ErrWorktreeMissing
	}
	folder, err := canonicalFolder(req.WorkspaceRoot)
	if err != nil {
		return nil, err
	}
	if err := refuseProtectedBranch(ctx, folder, req.ProtectedBranches); err != nil {
		return nil, err
	}
	rec, recs := (*taskRecord)(nil), []*taskRecord(nil)
	var t *TaskSnapshots
	if req.task != nil {
		t, rec = req.task.snapshots, req.task.rec
		recs, err = t.records(folder)
	} else if t, err = TaskSnapshotsForStore(ctx, st); err == nil {
		unlock, ok := t.tryLockFolder(folder)
		if !ok {
			return nil, ErrTaskFolderBusy
		}
		defer unlock()
		rec, recs, err = t.findTask(folder, req.BatchID, req.NodeID)
	}
	if err != nil {
		return nil, err
	}
	if rec == nil {
		return nil, ErrTaskSnapshotMissing
	}
	if later := laterTask(rec, recs); later != nil {
		return nil, fmt.Errorf("%w: %s", ErrNewerTaskStands, later.label())
	}
	if rec.Status == taskUndone {
		return rec.Undo, nil
	}
	if reason := strings.TrimSpace(req.Reason); reason != "" {
		rec.Reason = reason
	}
	err = t.undoRecord(ctx, rec)
	return rec.Undo, err
}

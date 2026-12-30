package harnessloop

import (
	"context"
	"encoding/json"
	"errors"
	"sort"
	"strings"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/secretredact"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// How a task stands after the Harness took its work back. A task that passed the checks since, or that a new start has in
// its hands, has none of these states.
const (
	// TaskStateUndone: the files are as they were before the task. The next start calls the worker.
	TaskStateUndone = "UNDONE"
	// TaskStateUndoUnfinished: some files could not be put back yet. The next start finishes the undo first.
	TaskStateUndoUnfinished = "UNDO_UNFINISHED"
	// TaskStateRestored: the rejected version is back in the folder and has not passed the checks.
	TaskStateRestored = "RESTORED"
	// TaskStateRestoreUnfinished: some files of the rejected version are not back yet. Restore can be pressed again.
	TaskStateRestoreUnfinished = "RESTORE_UNFINISHED"
)

// TaskUndoStatus is what the Owner's card, the read-only route and the orchestrator's tool say about one undone or restored
// task. It holds names of files, never what is in them.
type TaskUndoStatus struct {
	ProjectID domain.ProjectID `json:"projectId"`
	BatchID   string           `json:"batchId"`
	NodeID    string           `json:"nodeId"`
	SessionID domain.SessionID `json:"sessionId,omitempty"`
	Title     string           `json:"title"`
	State     string           `json:"state" enum:"UNDONE,UNDO_UNFINISHED,RESTORED,RESTORE_UNFINISHED"`
	// Reason is why the checks rejected the attempt.
	Reason    string    `json:"reason,omitempty"`
	ChangedAt time.Time `json:"changedAt"`
	// After an undo these two are what the undo removed and put back; after a Restore, what the Restore did.
	FilesRemoved []string `json:"filesRemoved"`
	FilesPutBack []string `json:"filesPutBack"`
	// FilesNotPutBack are older files that the task changed and the Harness has no copy of (secret or ignored files).
	FilesNotPutBack []string `json:"filesNotPutBack"`
	// FilesLeft are new files of the task that stayed because their name says they hold a secret.
	FilesLeft []string `json:"filesLeft"`
	// FilesUnfinished are locked files that the undo or the Restore still has to change.
	FilesUnfinished   []string `json:"filesUnfinished"`
	CommitsLeftBehind []string `json:"commitsLeftBehind"`
	CanRestore        bool     `json:"canRestore"`
	// CopiesExpired: the keeping time is over and the rejected version is gone for good.
	CopiesExpired bool `json:"copiesExpired"`
}

// sameTask reports whether a record belongs to a task: the same task of the same run, or the same worker in any run.
func sameTask(rec *taskRecord, sessionID domain.SessionID, node taskNodeRef) bool {
	return rec.hasNode(node.BatchID, node.NodeID) || (sessionID != "" && rec.SessionID == sessionID)
}

// attemptTakenBack looks for the attempt at a task that was undone and that no finished start has replaced. A start that
// was blocked or cut off is passed over; an accepted one or a Restore settles everything before it.
func attemptTakenBack(recs []*taskRecord, sessionID domain.SessionID, node taskNodeRef) *taskRecord {
	for i := len(recs) - 1; i >= 0; i-- {
		rec := recs[i]
		switch {
		case !sameTask(rec, sessionID, node):
		case rec.Status == taskUndone:
			return rec
		case rec.RestoredFrom > 0, rec.Status == taskAccepted, rec.Status == taskUndoing:
			return nil
		}
	}
	return nil
}

// restoredVersion finds the Restore whose files are still in the folder although a later start ended without a result.
func restoredVersion(recs []*taskRecord, latest *taskRecord) *taskRecord {
	node := latest.Nodes[len(latest.Nodes)-1]
	for i := len(recs) - 1; i >= 0; i-- {
		rec := recs[i]
		if rec.Seq > latest.Seq || !sameTask(rec, latest.SessionID, node) {
			continue
		}
		if rec.RestoredFrom > 0 {
			return rec
		}
		if rec.Status != taskOpen && rec.Status != taskSuperseded && rec.Status != taskRunning {
			return nil
		}
	}
	return nil
}

// atWork reports whether somebody holds the folder right now: a task, an undo or a Restore.
func (snapshots *TaskSnapshots) atWork(folder string) bool { return snapshots.writerIn(folder) != nil }

// undoStateOf says how the latest start of a task stands; "" means that there is nothing to say about an undo. The second
// result is the record that holds the lists: the undone attempt or the Restore. Recs are the records of the same folder.
func (t *TaskSnapshots) undoStateOf(latest *taskRecord, recs []*taskRecord) (string, *taskRecord) {
	switch latest.Status {
	case taskUndone:
		return TaskStateUndone, latest
	case taskUndoing:
		if latest.Undo == nil && t.atWork(latest.Folder) {
			return "", nil // the undo is running this very moment
		}
		return TaskStateUndoUnfinished, latest
	case taskRestoring:
		return TaskStateRestoreUnfinished, latest
	case taskRestored:
		return TaskStateRestored, latest
	case taskRunning:
		if t.atWork(latest.Folder) {
			return "", nil
		}
	case taskOpen:
	default:
		return "", nil
	}
	if rec := restoredVersion(recs, latest); rec != nil {
		return TaskStateRestored, rec
	}
	return "", nil
}

// inFolder picks the records of one folder, oldest first.
func inFolder(all []*taskRecord, folder string) []*taskRecord {
	var out []*taskRecord
	for _, rec := range all {
		if foldName(rec.Folder) == foldName(folder) {
			out = append(out, rec)
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].Seq < out[j].Seq })
	return out
}

// beganLater reports whether task a began after task b. In one folder the number decides, between two folders the time.
func beganLater(a, b *taskRecord) bool {
	if foldName(a.Folder) == foldName(b.Folder) {
		return a.Seq > b.Seq
	}
	return a.CreatedAt.After(b.CreatedAt)
}

// latestStarts keeps the latest start of every task. The same session at work again, for the same task or in another run,
// replaces its earlier starts; two tasks that one session has in the same run stay two tasks.
func latestStarts(all []*taskRecord) []*taskRecord {
	last := func(rec *taskRecord) taskNodeRef { return rec.Nodes[len(rec.Nodes)-1] }
	var out []*taskRecord
	for _, rec := range all {
		if len(rec.Nodes) == 0 {
			continue
		}
		replaced := false
		for _, other := range all {
			if other == rec || len(other.Nodes) == 0 || !beganLater(other, rec) {
				continue
			}
			sameNode := other.hasNode(last(rec).BatchID, last(rec).NodeID)
			sameSession := rec.SessionID != "" && other.SessionID == rec.SessionID && last(other).BatchID != last(rec).BatchID
			replaced = replaced || sameNode || sameSession
		}
		if !replaced {
			out = append(out, rec)
		}
	}
	return out
}

// ListTaskUndos lists the undone, restored and half-finished tasks of a project, or of one run when batchID is given, newest
// first. The stored task records decide. When their keeping time is over, the trace still knows what the undo did.
func (r *StudioDAGBatchRunner) ListTaskUndos(ctx context.Context, projectID domain.ProjectID, batchID string) ([]TaskUndoStatus, error) {
	st := r.Orchestrator.Store
	t, err := TaskSnapshotsForStore(ctx, st)
	if err != nil {
		return nil, err
	}
	everybody, err := t.allRecords()
	if err != nil {
		return nil, err
	}
	var all []*taskRecord
	knownNodes, knownSessions := map[taskNodeRef]bool{}, map[domain.SessionID]bool{}
	for _, rec := range everybody {
		if rec.ProjectID != projectID {
			continue
		}
		all = append(all, rec)
		knownSessions[rec.SessionID] = true
		for _, node := range rec.Nodes {
			knownNodes[node] = true
		}
	}
	lines, err := readUndoLines(ctx, st, projectID, batchID)
	if err != nil {
		return nil, err
	}
	out := []TaskUndoStatus{}
	for _, latest := range latestStarts(all) {
		at := latest.Nodes[len(latest.Nodes)-1]
		if batchID != "" && at.BatchID != batchID {
			continue
		}
		folder := inFolder(all, latest.Folder)
		state, rec := t.undoStateOf(latest, folder)
		if state == "" {
			continue
		}
		status := statusFromRecord(state, rec, folder)
		status.BatchID, status.NodeID = at.BatchID, at.NodeID
		if status.Reason == "" { // stored by a version that kept the reason in the trace only
			status.Reason, _ = lines.undo[at].Payload["reason"].(string)
		}
		out = append(out, status)
	}
	for at, line := range lines.newest {
		if knownNodes[at] || (line.SessionID != "" && knownSessions[line.SessionID]) {
			continue
		}
		status, ok, err := statusFromTrace(ctx, st, line, lines.undo[at])
		if err != nil {
			return nil, err
		}
		if ok {
			out = append(out, status)
		}
	}
	if err := r.addStopReasons(ctx, out); err != nil {
		return nil, err
	}
	for i := range out {
		out[i].Title = out[i].NodeID
		if node, err := st.GetHarnessProductionDAGNode(ctx, out[i].NodeID); err == nil && strings.TrimSpace(node.Title) != "" {
			out[i].Title = strings.TrimSpace(node.Title)
		}
	}
	sort.SliceStable(out, func(i, j int) bool {
		if !out[i].ChangedAt.Equal(out[j].ChangedAt) {
			return out[i].ChangedAt.After(out[j].ChangedAt)
		}
		return out[i].NodeID < out[j].NodeID
	})
	return maskTaskUndos(out)
}

// maskTaskUndos hides secrets the way the trace does it.
// WARNING: this list leaves the daemon towards AI models. Whatever is added to it must pass here.
func maskTaskUndos(list []TaskUndoStatus) ([]TaskUndoStatus, error) {
	raw, err := json.Marshal(list)
	if err != nil {
		return nil, err
	}
	masked := []TaskUndoStatus{}
	return masked, json.Unmarshal([]byte(secretredact.JSON(string(raw))), &masked)
}

// names copies a list and never returns nil, so that readers of the JSON always find a list and not null.
func names(list []string) []string { return append([]string{}, list...) }

// statusFromRecord builds what the Owner's card and the orchestrator's tool say about one task from its stored records. For a
// restored task the reason and the files that nobody could put back come from the undone attempt that was restored. Restore
// is offered only for an undone task that has files to bring back, and for a Restore that is not finished.
func statusFromRecord(state string, rec *taskRecord, folder []*taskRecord) TaskUndoStatus {
	attempt := rec // the undone attempt; behind a Restore it is an earlier record
	if rec.RestoredFrom > 0 && state != TaskStateUndone && state != TaskStateUndoUnfinished {
		attempt = nil
		for _, from := range folder {
			if from.Seq == rec.RestoredFrom {
				attempt = from
			}
		}
	}
	undo, reason := &TaskUndoReport{}, ""
	if attempt != nil {
		reason = attempt.Reason
		if attempt.Undo != nil {
			undo = attempt.Undo
		}
	}
	status := TaskUndoStatus{
		ProjectID: rec.ProjectID, SessionID: rec.SessionID, State: state, Reason: reason, ChangedAt: rec.UpdatedAt,
		FilesRemoved: names(undo.Removed), FilesPutBack: names(undo.PutBack), FilesNotPutBack: names(undo.NotPutBack),
		FilesLeft: names(undo.Left), FilesUnfinished: names(undo.Unfinished), CommitsLeftBehind: names(undo.Commits),
	}
	switch state {
	case TaskStateUndone:
		status.CanRestore = len(undo.Removed)+len(undo.PutBack) > 0
	case TaskStateRestored, TaskStateRestoreUnfinished:
		restore := rec.Restore
		if restore == nil && attempt != nil { // the daemon died in it, or an older version did not store it
			if version, err := attempt.rejected(); err == nil {
				restore = restoreReport(version.Items, nil)
			}
		}
		if restore == nil {
			restore = &TaskRestoreReport{}
		}
		status.FilesPutBack, status.FilesRemoved, status.FilesUnfinished = names(restore.PutBack), names(restore.Removed), names(restore.Unfinished)
		status.CanRestore = state == TaskStateRestoreUnfinished
	}
	return status
}

// undoLines are the newest trace lines about undos and Restores, by task.
type undoLines struct {
	newest map[taskNodeRef]store.HarnessBatchTrace // an undo or a Restore, whichever came last
	undo   map[taskNodeRef]store.HarnessBatchTrace
}

// undoLinesPerPage is how many trace lines one query reads. A full page means that there may be more.
const undoLinesPerPage = 1000

// readUndoLines reads the lines of a project or of one run. Lines from before the undo kept lists are left out.
func readUndoLines(ctx context.Context, st any, projectID domain.ProjectID, batchID string) (undoLines, error) {
	lines := undoLines{newest: map[taskNodeRef]store.HarnessBatchTrace{}, undo: map[taskNodeRef]store.HarnessBatchTrace{}}
	traces, ok := st.(BatchTraceStore)
	if !ok {
		return lines, nil
	}
	for _, kind := range []string{TraceStepNodeQuarantined, TraceStepTaskRestored} {
		filter := store.ListHarnessBatchTracesFilter{ProjectID: projectID, BatchID: batchID, StepKind: kind, Limit: undoLinesPerPage}
		for {
			page, err := traces.ListHarnessBatchTraces(ctx, filter)
			if err != nil {
				return lines, err
			}
			for _, line := range page {
				filter.AfterSeq = line.Seq
				if _, hasLists := line.Payload["filesRemoved"]; !hasLists || line.NodeID == "" {
					continue
				}
				at := taskNodeRef{line.BatchID, line.NodeID}
				if kind == TraceStepNodeQuarantined {
					lines.undo[at] = line
				}
				if line.Seq > lines.newest[at].Seq {
					lines.newest[at] = line
				}
			}
			if len(page) < undoLinesPerPage {
				break
			}
		}
	}
	return lines, nil
}

// namesIn reads a list of file names from a trace line; a line without that list gives an empty one.
func namesIn(line store.HarnessBatchTrace, key string) []string {
	out := []string{}
	list, _ := line.Payload[key].([]any)
	for _, name := range list {
		if text, ok := name.(string); ok {
			out = append(out, text)
		}
	}
	return out
}

// statusFromTrace answers for a task whose record is gone. The last line about it counts only while nothing has happened to
// the task since: a new start changes the status of its node, and a finished turn is noted for its session.
func statusFromTrace(ctx context.Context, st StudioDAGStore, line, undo store.HarnessBatchTrace) (TaskUndoStatus, bool, error) {
	node, err := st.GetHarnessProductionDAGNode(ctx, line.NodeID)
	if errors.Is(err, store.ErrHarnessDAGNodeNotFound) {
		return TaskUndoStatus{}, false, nil
	}
	if err != nil {
		return TaskUndoStatus{}, false, err
	}
	state, wantNode := "", StudioDAGNodeStatusQuarantined
	switch {
	case line.StepKind == TraceStepTaskRestored:
		state = TaskStateRestored
	case line.Status == TraceStatusBlocked:
		state, wantNode = TaskStateUndoUnfinished, store.HarnessDAGNodeBlocked
	default:
		done, err := workerTurnDone(ctx, st, line.SessionID)
		if err != nil || done {
			return TaskUndoStatus{}, false, err
		}
		state = TaskStateUndone
	}
	if !strings.EqualFold(strings.TrimSpace(node.Status), wantNode) {
		return TaskUndoStatus{}, false, nil
	}
	status := TaskUndoStatus{
		ProjectID: line.ProjectID, BatchID: line.BatchID, NodeID: line.NodeID, SessionID: line.SessionID, State: state, ChangedAt: line.CreatedAt,
		FilesRemoved: namesIn(line, "filesRemoved"), FilesPutBack: namesIn(line, "filesPutBack"), FilesNotPutBack: namesIn(undo, "filesNotPutBack"),
		FilesLeft: namesIn(undo, "filesLeft"), FilesUnfinished: namesIn(line, "filesUnfinished"), CommitsLeftBehind: namesIn(undo, "commitsLeftBehind"),
		CopiesExpired: true,
	}
	status.Reason, _ = undo.Payload["reason"].(string)
	return status, true, nil
}

// workerTurnDone says whether a worker's turn has ended since the last undo of the session's task.
func workerTurnDone(ctx context.Context, st StudioDAGStore, sessionID domain.SessionID) (bool, error) {
	if sessionID == "" {
		return false, nil
	}
	snap, err := st.GetHarnessReviewSnapshot(ctx, sessionID)
	return snap.State.InitialExecDone, err
}

// undoneAttemptOf is what the worker has to hear about an earlier attempt when its turn begins; nil means nothing.
func (o *StudioDAGOrchestrator) undoneAttemptOf(ctx context.Context, task *folderTask) *UndoneAttempt {
	if undone := task.takenBack; undone != nil {
		if undone.Undo == nil {
			return &UndoneAttempt{}
		}
		return &UndoneAttempt{Removed: names(undone.Undo.Removed), PutBack: names(undone.Undo.PutBack)}
	}
	if task.rec == nil || task.rec.SessionID == "" {
		return nil
	}
	line, found := o.expiredUndoOf(ctx, task.rec.ProjectID, task.rec.SessionID)
	if !found {
		return nil
	}
	return &UndoneAttempt{Removed: namesIn(line, "filesRemoved"), PutBack: namesIn(line, "filesPutBack")}
}

// expiredUndoOf finds the undo of a session's task in the trace when no record of the session is left. Without it a task that
// waited longer than the keeping time would look as if it had never been undone.
func (o *StudioDAGOrchestrator) expiredUndoOf(ctx context.Context, projectID domain.ProjectID, sessionID domain.SessionID) (store.HarnessBatchTrace, bool) {
	lines, err := readUndoLines(ctx, o.Store, projectID, "")
	if err != nil {
		return store.HarnessBatchTrace{}, false
	}
	var last store.HarnessBatchTrace
	for _, line := range lines.newest {
		if line.SessionID == sessionID && line.Seq > last.Seq {
			last = line
		}
	}
	if last.StepKind != TraceStepNodeQuarantined || last.Status != TraceStatusQuarantined {
		return store.HarnessBatchTrace{}, false
	}
	if done, err := workerTurnDone(ctx, o.Store, sessionID); err != nil || done {
		return store.HarnessBatchTrace{}, false
	}
	return last, true
}

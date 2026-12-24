package harnessloop

import (
	"context"
	"errors"
	"fmt"
	"path"
	"sort"
	"strings"
	"sync/atomic"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/packs"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// taskReviewStore says who works next on a task: the worker or the checks.
type taskReviewStore interface {
	ForgetHarnessCheckFailures(ctx context.Context, sessionID domain.SessionID) error
	SetHarnessWorkerTurnDone(ctx context.Context, sessionID domain.SessionID, done bool) error
	SpendHarnessGrantReview(ctx context.Context, sessionID domain.SessionID) error
	ActiveHarnessReviewFolders(ctx context.Context) ([]string, error)
}

// waitForReviews lets a review that was started outside this run, on the board or by the daemon, finish in the folder first.
func (o *StudioDAGOrchestrator) waitForReviews(ctx context.Context, folder string, shouldStop func() bool, most time.Duration) error {
	for end := time.Now().Add(most); ; {
		busy, err := reviewAtWork(ctx, o.Store, folder)
		if err != nil || !busy {
			return err
		}
		if shouldStop != nil && shouldStop() {
			return ErrCutoffReached
		}
		if time.Now().After(end) {
			return fmt.Errorf("%w: a review is at work", ErrTaskFolderBusy)
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(200 * time.Millisecond):
		}
	}
}

func reviewAtWork(ctx context.Context, st StudioDAGStore, folder string) (bool, error) {
	reviews, ok := st.(taskReviewStore)
	if !ok {
		return false, nil
	}
	active, err := reviews.ActiveHarnessReviewFolders(ctx)
	for _, path := range active {
		if isSameFolder(path, folder) {
			return true, err
		}
	}
	return false, err
}

// isSameFolder compares any way to write a path with a canonical folder.
func isSameFolder(path, folder string) bool {
	same, err := canonicalFolder(path)
	return err == nil && foldName(same) == foldName(folder)
}

// forgetCheckFailures lets every task of a start or replay run its check commands again. It runs once per start, so
// the limits inside one run stay.
func (o *StudioDAGOrchestrator) forgetCheckFailures(ctx context.Context, req StudioDAGRunRequest) error {
	review, ok := o.Store.(taskReviewStore)
	if !ok {
		return nil
	}
	snap, err := o.Store.GetHarnessProductionDAGSnapshot(ctx, req.ProjectID, req.BatchID)
	if err != nil {
		return err
	}
	for _, n := range snap.Nodes {
		if n.PhaseNo == store.HarnessDAGPhaseNoSpecialistExec && n.SessionID != "" {
			if err := review.ForgetHarnessCheckFailures(ctx, n.SessionID); err != nil {
				return err
			}
		}
	}
	return nil
}

// beginNodeTask is the one place where a task begins, in every preset. It returns the tree the gates compare with;
// empty means the base revision of the Grant.
func (o *StudioDAGOrchestrator) beginNodeTask(
	ctx context.Context,
	task *folderTask,
	req StudioDAGRunRequest,
	policy store.HarnessProjectPolicy,
	activePack *packs.DomainPack,
	node store.HarnessProductionDAGNode,
	sessionID domain.SessionID,
) (string, error) {
	start := taskStart{
		projectID: req.ProjectID, sessionID: sessionID, batchID: req.BatchID, nodeID: node.ID,
		ignoreGlobs: policy.IgnoreGlobs, protected: policy.ProtectedBranches,
	}
	var grant store.HarnessGrant
	if sessionID != "" {
		if g, err := o.Store.GetHarnessGrant(ctx, sessionID); err == nil {
			grant = g
			start.grantKey = strings.TrimSpace(g.OwnerOLID) + "|" + strings.TrimSpace(g.Scope)
		}
	}
	packGlobs := policy.IgnoreGlobs
	if activePack != nil {
		packGlobs = activePack.Workspace.IgnoreGlobs
	}
	diffOpts := DiffScopeOptions{IgnoreGlobs: policy.IgnoreGlobs, AutoPairSidecarExts: policy.AutoPairSidecarExts}
	start.spec = folderSpec{
		BuildGlobs:  append(wholeFolderGlobs(packGlobs), path.Dir(HarnessLeaseRelPath)+"/**"),
		Scope:       append(ParseAllowedFiles(node.AllowedFilesScope), ParseAllowedFiles(grant.Scope)...),
		SidecarExts: diffOpts.effectiveSidecarExts(),
	}
	err := task.begin(ctx, start)
	o.settleFinished(ctx, task)
	if err != nil {
		return "", err
	}
	if err := o.spendGrantReview(ctx, sessionID); err != nil {
		return "", err
	}
	review, _ := o.Store.(taskReviewStore)
	if review != nil && (task.again || task.restored) {
		if err := review.SetHarnessWorkerTurnDone(ctx, sessionID, task.restored); err != nil {
			return "", err
		}
	}
	if req.quick && isQuickIntegrationNode(node) {
		return "", nil // the accepted work is merged in first; the Grant's base decides, as before
	}
	tree := task.rec.BaseTreeSHA
	if grant.SessionID == "" {
		return tree, nil
	}
	if strings.TrimSpace(grant.BaseRevision) != "" && o.startCountsAsTasksOwn(ctx, task, grant, diffOpts) {
		// As before: the session's own changes since its Grant belong to the task, also those of earlier turns.
		if req.quick && !strings.EqualFold(policy.WorkspaceMode, store.HarnessWorkspaceModeInPlaceBranchLease) {
			return "", nil
		}
		return tree, nil
	}
	if gs, ok := o.Store.(interface {
		UpdateHarnessGrantBaseRevision(ctx context.Context, sessionID domain.SessionID, baseRevision string) error
	}); ok {
		if err := gs.UpdateHarnessGrantBaseRevision(ctx, sessionID, tree); err != nil {
			return "", err
		}
	}
	return tree, nil
}

// spendGrantReview uses up the one automatic review that an approved Grant brings, because the run checks the task itself.
func (o *StudioDAGOrchestrator) spendGrantReview(ctx context.Context, sessionID domain.SessionID) error {
	review, ok := o.Store.(taskReviewStore)
	if !ok || sessionID == "" {
		return nil
	}
	return review.SpendHarnessGrantReview(ctx, sessionID)
}

// startCountsAsTasksOwn reports whether everything that changed since the Grant's base lies in the Grant's scope and no
// other task works on top of the folder. Otherwise older files would be taken for the task's work.
func (o *StudioDAGOrchestrator) startCountsAsTasksOwn(ctx context.Context, task *folderTask, grant store.HarnessGrant, opts DiffScopeOptions) bool {
	recs, err := task.snapshots.records(task.folder)
	if err != nil {
		return false
	}
	for _, rec := range recs {
		if rec.Status != taskUndone && rec.SessionID != task.rec.SessionID {
			return false
		}
	}
	base := strings.TrimSpace(grant.BaseRevision)
	if strings.HasPrefix(base, "snap:") {
		base = "HEAD"
	}
	_, err = EnforceTreeDiffScopeWithOptions(ctx, task.folder, base, task.rec.BaseTreeSHA, grant.Scope, opts)
	return err == nil
}

// isTree reports whether a base revision is the start tree of a task and not a commit. Git compares a tree with the
// staging area and not with the folder, so older files that were never added would look deleted.
func isTree(ctx context.Context, folder, revision string) bool {
	revision = strings.TrimSpace(revision)
	if len(revision) != 40 && len(revision) != 64 {
		return false
	}
	kind, err := snapshotGit(ctx, folder, nil, "cat-file", "-t", revision)
	return err == nil && strings.TrimSpace(string(kind)) == "tree"
}

// ChangesForReview lists what changed since a Grant's base and returns the base in the form "git diff" needs to show it.
func ChangesForReview(ctx context.Context, folder, base string, ignoreGlobs []string) (string, []string, error) {
	if !isTree(ctx, folder, base) {
		changed, err := ListWorktreeChangedFilesWithOptions(ctx, folder, base, ignoreGlobs)
		return base, changed, err
	}
	base = strings.TrimSpace(base)
	now, err := captureWorktreeSnapshotWithOptions(ctx, folder, ignoreGlobs)
	if err != nil {
		return base, nil, err
	}
	res, err := EnforceTreeDiffScopeWithOptions(ctx, folder, base, now.TreeSHA, "", DiffScopeOptions{IgnoreGlobs: ignoreGlobs})
	return base + ".." + now.TreeSHA, res.ChangedFiles, err
}

// undoTracePayload is what the Owner finds in the trace about an undo. rolledBackFiles is the older name for both lists together.
func undoTracePayload(reason string, undo *TaskUndoReport) map[string]any {
	if undo == nil {
		undo = &TaskUndoReport{}
	}
	all := func(names []string) []string { return append([]string{}, names...) }
	return map[string]any{
		"reason": reason, "rolledBackFiles": undo.touched(), "filesRemoved": all(undo.Removed), "filesPutBack": all(undo.PutBack),
		"filesNotPutBack": all(undo.NotPutBack), "filesLeft": all(undo.Left), "filesUnfinished": all(undo.Unfinished), "commitsLeftBehind": all(undo.Commits),
	}
}

func (r *TaskUndoReport) touched() []string {
	names := append(append([]string{}, r.Removed...), r.PutBack...)
	sort.Strings(names)
	return names
}

// note tells the Owner in the block reason what the undo could not do.
func (r *TaskUndoReport) note() string {
	if r == nil {
		return ""
	}
	var parts []string
	add := func(what string, names []string) {
		if len(names) > 5 {
			names = append(append([]string{}, names[:5]...), fmt.Sprintf("and %d more", len(names)-5))
		}
		if len(names) > 0 {
			parts = append(parts, what+strings.Join(names, ", "))
		}
	}
	add("not put back, there is no copy of them: ", r.NotPutBack)
	add("new files with a secret's name were left: ", r.Left)
	add("commits of the task stay: ", r.Commits)
	if len(parts) == 0 {
		return ""
	}
	return " | Undo: " + strings.Join(parts, "; ")
}

func (o *StudioDAGOrchestrator) traceUndo(ctx context.Context, req StudioDAGRunRequest, node store.HarnessProductionDAGNode, rec *taskRecord, reason, status string) {
	batchID, nodeID := req.BatchID, node.ID
	if n := len(rec.Nodes); n > 0 {
		batchID, nodeID = rec.Nodes[n-1].BatchID, rec.Nodes[n-1].NodeID
	}
	recordBatchTrace(ctx, o.Store, store.AppendHarnessBatchTraceInput{
		ProjectID: rec.ProjectID, BatchID: batchID, NodeID: nodeID, SessionID: rec.SessionID,
		PhaseNo: node.PhaseNo, StepKind: TraceStepNodeQuarantined, Status: status,
		ActorRole: "HARNESS_RUNNER", Payload: undoTracePayload(reason, rec.Undo),
	})
}

// settleFinished tells the trace and the review state about undos and Restores of older tasks that this start had to finish
// first: an undone task goes to its worker next, a restored one to the checks.
func (o *StudioDAGOrchestrator) settleFinished(ctx context.Context, task *folderTask) {
	review, _ := o.Store.(taskReviewStore)
	for _, rec := range task.finished {
		restored := rec.Status == taskRestored
		if restored {
			o.traceRestore(ctx, rec)
		} else {
			node := store.HarnessProductionDAGNode{PhaseNo: store.HarnessDAGPhaseNoSpecialistExec}
			o.traceUndo(ctx, StudioDAGRunRequest{}, node, rec, "undo of an earlier task finished", TraceStatusQuarantined)
		}
		if review != nil {
			_ = review.SetHarnessWorkerTurnDone(ctx, rec.SessionID, restored)
		}
	}
	task.finished = nil
}

// traceRestore leaves the one line of a finished Restore: names only, never what is in the files.
func (o *StudioDAGOrchestrator) traceRestore(ctx context.Context, rec *taskRecord) {
	if len(rec.Nodes) == 0 || rec.Restore == nil {
		return
	}
	at := rec.Nodes[len(rec.Nodes)-1]
	recordBatchTrace(ctx, o.Store, store.AppendHarnessBatchTraceInput{
		ProjectID: rec.ProjectID, BatchID: at.BatchID, NodeID: at.NodeID, SessionID: rec.SessionID,
		PhaseNo: store.HarnessDAGPhaseNoSpecialistExec, StepKind: TraceStepTaskRestored, Status: TraceStatusCompleted, ActorRole: "OWNER",
		Payload: map[string]any{"filesPutBack": rec.Restore.PutBack, "filesRemoved": rec.Restore.Removed},
	})
}

// markNodePending gives a node back that a stop reached before its result: the next start goes on with it.
func (o *StudioDAGOrchestrator) markNodePending(ctx context.Context, nodeID string, rep StudioNodeExecutionReport) StudioNodeExecutionReport {
	rep.Status = store.HarnessDAGNodePending
	_, _ = o.Store.UpdateHarnessProductionDAGNodeState(context.WithoutCancel(ctx), store.UpdateHarnessProductionDAGNodeStateInput{
		NodeID: nodeID, Status: store.HarnessDAGNodePending,
	})
	return rep
}

// stopAfterNextTurn is for a stop that came while a task waited for its folder. As before, the task that gets its folder
// has its turn first; from then on the stop counts.
func stopAfterNextTurn(shouldStop func() bool) func() bool {
	var asked atomic.Bool
	return func() bool { return asked.Swap(true) && shouldStop() }
}

// nodeFolderKey names the folder a node will work in, as far as that is known before it starts.
func nodeFolderKey(ctx context.Context, st StudioDAGStore, req StudioDAGRunRequest, policy store.HarnessProjectPolicy, n store.HarnessProductionDAGNode) string {
	inPlace := strings.EqualFold(policy.WorkspaceMode, store.HarnessWorkspaceModeInPlaceBranchLease)
	if !inPlace && n.SessionID == "" && (req.EnsureNodeSessionFn != nil || req.ResolveNodeWorkspaceFn != nil) {
		return "node:" + n.ID // it gets a copy of its own
	}
	return worktreeQueueKey(quickNodeWorktreePath(ctx, st, n, req.WorkspaceRoot))
}

// oneTaskPerFolder picks the next tasks to run side by side: never two in the same folder.
func oneTaskPerFolder(ctx context.Context, st StudioDAGStore, req StudioDAGRunRequest, policy store.HarnessProjectPolicy, ready []store.HarnessProductionDAGNode, most int) []store.HarnessProductionDAGNode {
	taken := map[string]bool{}
	var wave []store.HarnessProductionDAGNode
	for _, n := range ready {
		if key := nodeFolderKey(ctx, st, req, policy, n); !taken[key] && len(wave) < most {
			taken[key] = true
			wave = append(wave, n)
		}
	}
	return wave
}

// quickIntegration prepares the last node of a Quick run, which merges the accepted folders into the copy of the integration
// session. Without that choice nothing is ever merged.
func quickIntegration(ctx context.Context, st StudioDAGStore, req StudioDAGRunRequest, node store.HarnessProductionDAGNode, task *folderTask) (func(context.Context, InitialExecRequest) error, error) {
	if !req.quick || !isQuickIntegrationNode(node) {
		return nil, nil
	}
	snap, err := st.GetHarnessProductionDAGSnapshot(ctx, req.ProjectID, req.BatchID)
	if err != nil {
		return nil, err
	}
	folders := map[string]string{}
	for _, n := range snap.Nodes {
		if n.PhaseNo != store.HarnessDAGPhaseNoSpecialistExec || isQuickIntegrationNode(n) {
			continue
		}
		switch strings.ToUpper(strings.TrimSpace(n.Status)) {
		case store.HarnessDAGNodeDone, store.HarnessDAGNodeSkipped:
			if wt := quickNodeWorktreePath(ctx, st, n, req.WorkspaceRoot); wt != "" && n.HandoffRevision != "" {
				folders[worktreeQueueKey(wt)] = wt
			}
		case store.HarnessDAGNodeBlocked:
			return nil, errors.New(FormatStructuredBlocker(BlockerStepMerge, "prerequisite quick-mode tasks blocked; skipping integration", "Resolve blocked tasks and replay integration", BlockerActorOwner))
		}
	}
	if req.mergeBranchesFn == nil {
		return nil, nil
	}
	ready := make([]string, 0, len(folders))
	for _, wt := range folders {
		ready = append(ready, wt)
	}
	sort.Strings(ready)
	return func(ctx context.Context, exec InitialExecRequest) error {
		if err := task.takeOldMergeBack(ctx); err != nil {
			return err
		}
		return errors.Join(req.mergeBranchesFn(ctx, req.ProjectID, ready, exec), task.noteMerge(ctx))
	}, nil
}

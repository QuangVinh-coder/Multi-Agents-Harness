package harnessloop

import (
	"context"
	"errors"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// =========================================================================
// StudioDAGBatchRunner — Async Batch Run Control Surface (Enhancement #1)
// =========================================================================

type studioDAGChangeLogEmitter interface {
	InsertProjectHarnessChangeLog(ctx context.Context, projectID, eventType string, payload any) (int64, error)
}

type studioDAGRunningNodeLister interface {
	ListRunningHarnessProductionDAGNodes(ctx context.Context) ([]store.HarnessProductionDAGNode, error)
}

const studioDAGNodeStatusFailed = "FAILED"

type studioDAGProgressCDCPayload struct {
	ProjectID        domain.ProjectID                 `json:"projectId"`
	BatchID          string                           `json:"batchId"`
	Status           string                           `json:"status"`
	CurrentPhase     int                              `json:"currentPhase"`
	CompletedPhase   int                              `json:"completedPhase"`
	DoneNodes        []string                         `json:"doneNodes"`
	QuarantinedNodes []string                         `json:"quarantinedNodes"`
	BlockedNodes     []string                         `json:"blockedNodes"`
	Nodes            []store.HarnessProductionDAGNode `json:"nodes"`
}

// StudioDAGBatchRunState captures live progress, node status breakdown, and final result for an async Studio DAG batch run.
type StudioDAGBatchRunState struct {
	ProjectID        domain.ProjectID    `json:"projectId"`
	BatchID          string              `json:"batchId"`
	Status           string              `json:"status"`
	CurrentPhase     int                 `json:"currentPhase"`
	CompletedPhase   int                 `json:"completedPhase"`
	TotalNodes       int                 `json:"totalNodes"`
	DoneNodes        []string            `json:"doneNodes"`
	QuarantinedNodes []string            `json:"quarantinedNodes"`
	BlockedNodes     []string            `json:"blockedNodes"`
	RunningNodes     []string            `json:"runningNodes,omitempty"`
	PendingNodes     []string            `json:"pendingNodes,omitempty"`
	DoneCount        int                 `json:"doneCount"`
	QuarantinedCount int                 `json:"quarantinedCount"`
	BlockedCount     int                 `json:"blockedCount"`
	FinalRevision    string              `json:"finalRevision,omitempty"`
	Error            string              `json:"error,omitempty"`
	StartedAt        time.Time           `json:"startedAt"`
	UpdatedAt        time.Time           `json:"updatedAt"`
	FinishedAt       *time.Time          `json:"finishedAt,omitempty"`
	Result           *StudioDAGRunResult `json:"result,omitempty"`
}

type activeStudioBatchRun struct {
	state  StudioDAGBatchRunState
	cancel context.CancelFunc
	doneCh chan struct{}
}

// StudioDAGBatchRunner coordinates single-flight asynchronous 6-Phase Studio DAG runs per batchId
// with context cancellation, live phase progress updates (harness_dag_updated CDC), and node summaries.
type StudioDAGBatchRunner struct {
	// ListSpecQAAlternatives consults installed models only after the primary
	// reviewer has exhausted its attempts and no configured fallback qualifies.
	ListSpecQAAlternatives func(requestContext context.Context, projectID domain.ProjectID) []store.HarnessRoleEndpoint
	Orchestrator           *StudioDAGOrchestrator
	NowFn                  func() time.Time
	// RefuseBranchFn returns why no run may write in the project folder now, for example because "main" is checked out there.
	// WARNING: the daemon has to set it. Without it a run writes on whatever branch is checked out.
	RefuseBranchFn func(requestContext context.Context, project domain.ProjectRecord) error

	mu          sync.Mutex
	runs        map[string]*activeStudioBatchRun
	unifiedRuns map[string]*activeUnifiedBatchRun
	// reviewStarts are the sessions whose undone or restored task a review start has in its hands, so that a second start at
	// the same time does not call the worker twice.
	reviewStarts map[domain.SessionID]bool
	wg           sync.WaitGroup

	// replays are the runs that a "Làm lại" has in its hands at this moment; see claimReplay.
	replays map[string]bool
}

// NewStudioDAGBatchRunner constructs a thread-safe StudioDAGBatchRunner backed by orch.
func NewStudioDAGBatchRunner(orch *StudioDAGOrchestrator) *StudioDAGBatchRunner {
	return &StudioDAGBatchRunner{
		Orchestrator: orch,
		runs:         make(map[string]*activeStudioBatchRun),
		unifiedRuns:  make(map[string]*activeUnifiedBatchRun),
	}
}

func (r *StudioDAGBatchRunner) now() time.Time {
	if r != nil && r.NowFn != nil {
		return r.NowFn().UTC()
	}
	return time.Now().UTC()
}

func (o *StudioDAGOrchestrator) runner() *StudioDAGBatchRunner {
	if o == nil {
		return nil
	}
	if o.BatchRunner != nil {
		return o.BatchRunner
	}
	o.batchMu.Lock()
	defer o.batchMu.Unlock()
	if o.defaultBatchRunner == nil {
		o.defaultBatchRunner = NewStudioDAGBatchRunner(o)
	}
	return o.defaultBatchRunner
}

// StartAsyncBatch launches an asynchronous 6-Phase Studio DAG batch run under single-flight locking on req.BatchID.
// Duplicate concurrent runs on the same batchId return ErrStudioDAGBatchBusy.
func (o *StudioDAGOrchestrator) StartAsyncBatch(ctx context.Context, req StudioDAGRunRequest) (StudioDAGBatchRunState, error) {
	if o == nil {
		return StudioDAGBatchRunState{}, errors.New("studio DAG orchestrator is required")
	}
	return o.runner().StartAsyncBatch(ctx, req)
}

// GetBatchRunState returns the latest tracked state for batchID and true if known.
func (o *StudioDAGOrchestrator) GetBatchRunState(batchID string) (StudioDAGBatchRunState, bool) {
	if o == nil {
		return StudioDAGBatchRunState{}, false
	}
	return o.runner().GetBatchRunState(batchID)
}

// ListActiveBatchRuns returns a snapshot of all currently RUNNING Studio DAG batch runs.
func (o *StudioDAGOrchestrator) ListActiveBatchRuns() []StudioDAGBatchRunState {
	if o == nil {
		return nil
	}
	return o.runner().ListActiveBatchRuns()
}

// ListProjectBatchRuns returns all tracked batch runs (active and completed) for projectID.
func (o *StudioDAGOrchestrator) ListProjectBatchRuns(projectID domain.ProjectID) []StudioDAGBatchRunState {
	if o == nil {
		return nil
	}
	return o.runner().ListProjectBatchRuns(projectID)
}

// CancelBatchRun cancels an active RUNNING Studio DAG batch run by batchID.
func (o *StudioDAGOrchestrator) CancelBatchRun(batchID string) (StudioDAGBatchRunState, error) {
	if o == nil {
		return StudioDAGBatchRunState{}, ErrStudioDAGBatchNotFound
	}
	return o.runner().CancelBatchRun(batchID)
}

// WaitBatchRun blocks until the tracked batchID finishes or ctx is cancelled.
func (o *StudioDAGOrchestrator) WaitBatchRun(ctx context.Context, batchID string) (StudioDAGBatchRunState, error) {
	if o == nil {
		return StudioDAGBatchRunState{}, ErrStudioDAGBatchNotFound
	}
	return o.runner().WaitBatchRun(ctx, batchID)
}

// WaitAllBatches waits for all background async Studio DAG batches to finish.
func (o *StudioDAGOrchestrator) WaitAllBatches() {
	if o != nil {
		o.runner().WaitAllBatches()
	}
}

// StartAsyncBatch launches an asynchronous 6-Phase Studio DAG batch run under single-flight locking on req.BatchID.
func (r *StudioDAGBatchRunner) StartAsyncBatch(ctx context.Context, req StudioDAGRunRequest) (StudioDAGBatchRunState, error) {
	if r == nil || r.Orchestrator == nil || r.Orchestrator.Store == nil {
		return StudioDAGBatchRunState{}, errors.New("studio DAG batch runner orchestrator and store are required")
	}
	if ctx == nil {
		ctx = context.Background()
	}
	pid := domain.ProjectID(strings.TrimSpace(string(req.ProjectID)))
	if pid == "" {
		return StudioDAGBatchRunState{}, errors.New("projectId is required for Studio DAG batch run")
	}
	batchID := strings.TrimSpace(req.BatchID)
	if batchID == "" {
		batchID = "studio-batch-" + uuid.NewString()
	}
	req.ProjectID = pid
	req.BatchID = batchID

	// Pre-read any existing DAG snapshot outside runner lock so we never hold r.mu during SQLite I/O.
	existingSnap, _ := r.Orchestrator.Store.GetHarnessProductionDAGSnapshot(ctx, pid, batchID)
	hasContract := req.QualityContract != nil && !req.QualityContract.LockedAt.IsZero()
	if !hasContract {
		if qc, qcErr := r.Orchestrator.Store.GetLatestHarnessQualityContractForBatch(ctx, pid, batchID); qcErr == nil && qc.ID != "" && !qc.LockedAt.IsZero() {
			hasContract = true
		}
	}

	now := r.now().Truncate(time.Millisecond)
	doneIDs, quarantinedIDs, blockedIDs, runningIDs, pendingIDs := summarizeDAGNodeIDs(existingSnap.Nodes)
	initialTotal := len(existingSnap.Nodes)
	if initialTotal == 0 {
		initialTotal = len(req.InitialNodes)
	}
	initialPhase := store.HarnessDAGPhaseNoIntakeDAG
	if len(existingSnap.Nodes) > 0 {
		initialPhase = DeriveStudioDAGCurrentPhase(existingSnap.Nodes, hasContract)
	}

	runCtx, cancelRun := context.WithCancel(ctx)
	initialState := StudioDAGBatchRunState{
		ProjectID:        pid,
		BatchID:          batchID,
		Status:           StudioDAGBatchStatusRunning,
		CurrentPhase:     initialPhase,
		CompletedPhase:   0,
		TotalNodes:       initialTotal,
		DoneNodes:        doneIDs,
		QuarantinedNodes: quarantinedIDs,
		BlockedNodes:     blockedIDs,
		RunningNodes:     runningIDs,
		PendingNodes:     pendingIDs,
		DoneCount:        len(doneIDs),
		QuarantinedCount: len(quarantinedIDs),
		BlockedCount:     len(blockedIDs),
		StartedAt:        now,
		UpdatedAt:        now,
	}

	r.mu.Lock()
	if r.runs == nil {
		r.runs = make(map[string]*activeStudioBatchRun)
	}
	if existing, ok := r.runs[batchID]; ok && existing.state.Status == StudioDAGBatchStatusRunning {
		busyCopy := cloneBatchRunState(existing.state)
		r.mu.Unlock()
		cancelRun()
		return busyCopy, ErrStudioDAGBatchBusy
	}
	entry := &activeStudioBatchRun{
		state:  initialState,
		cancel: cancelRun,
		doneCh: make(chan struct{}),
	}
	r.runs[batchID] = entry
	retCopy := cloneBatchRunState(entry.state)
	r.wg.Add(1)
	r.mu.Unlock()

	r.emitProgressCDC(context.WithoutCancel(runCtx), retCopy, existingSnap.Nodes)

	go func() {
		defer r.wg.Done()
		defer cancelRun()
		defer close(entry.doneCh)

		userHook := req.onPhaseProgress
		req.onPhaseProgress = func(currentPhase, completedPhase int, snap store.HarnessProductionDAGSnapshot) {
			if userHook != nil {
				userHook(currentPhase, completedPhase, snap)
			}
			dIDs, qIDs, bIDs, runIDs, pIDs := summarizeDAGNodeIDs(snap.Nodes)
			ts := r.now().Truncate(time.Millisecond)

			r.mu.Lock()
			if cur, ok := r.runs[batchID]; ok && cur == entry {
				cur.state.CurrentPhase = currentPhase
				cur.state.CompletedPhase = completedPhase
				if len(snap.Nodes) > 0 {
					cur.state.TotalNodes = len(snap.Nodes)
				}
				cur.state.DoneNodes = dIDs
				cur.state.QuarantinedNodes = qIDs
				cur.state.BlockedNodes = bIDs
				cur.state.RunningNodes = runIDs
				cur.state.PendingNodes = pIDs
				cur.state.DoneCount = len(dIDs)
				cur.state.QuarantinedCount = len(qIDs)
				cur.state.BlockedCount = len(bIDs)
				cur.state.UpdatedAt = ts
				progressCopy := cloneBatchRunState(cur.state)
				r.mu.Unlock()
				r.emitProgressCDC(context.WithoutCancel(runCtx), progressCopy, snap.Nodes)
				return
			}
			r.mu.Unlock()
		}

		res, execErr := r.Orchestrator.Execute(runCtx, req)

		finalSnap := res.DAGSnapshot
		if loadedSnap, sErr := r.Orchestrator.Store.GetHarnessProductionDAGSnapshot(context.WithoutCancel(runCtx), pid, batchID); sErr == nil && len(loadedSnap.Nodes) > 0 {
			finalSnap = loadedSnap
			res.DAGSnapshot = loadedSnap
		}
		dIDs, qIDs, bIDs, runIDs, pIDs := summarizeDAGNodeIDs(finalSnap.Nodes)
		finishedAt := r.now().Truncate(time.Millisecond)

		finalStatus := StudioDAGBatchStatusCompleted
		errText := ""
		if execErr != nil {
			finalStatus = StudioDAGBatchStatusFailed
			errText = execErr.Error()
		} else if len(qIDs) > 0 {
			finalStatus = StudioDAGBatchStatusCompletedWithQuarantine
		}
		res.Status = finalStatus
		res.QuarantinedNodes = qIDs
		res.BlockedNodes = bIDs

		finalPhase := res.CompletedPhase
		if finalPhase <= 0 {
			finalPhase = DeriveStudioDAGCurrentPhase(finalSnap.Nodes, res.QualityContract.ID != "" && !res.QualityContract.LockedAt.IsZero())
		}

		r.mu.Lock()
		var finalCopy StudioDAGBatchRunState
		if cur, ok := r.runs[batchID]; ok && cur == entry {
			cur.state.Status = finalStatus
			cur.state.CurrentPhase = finalPhase
			cur.state.CompletedPhase = res.CompletedPhase
			if len(finalSnap.Nodes) > 0 {
				cur.state.TotalNodes = len(finalSnap.Nodes)
			}
			cur.state.DoneNodes = dIDs
			cur.state.QuarantinedNodes = qIDs
			cur.state.BlockedNodes = bIDs
			cur.state.RunningNodes = runIDs
			cur.state.PendingNodes = pIDs
			cur.state.DoneCount = len(dIDs)
			cur.state.QuarantinedCount = len(qIDs)
			cur.state.BlockedCount = len(bIDs)
			cur.state.FinalRevision = res.FinalRevision
			cur.state.Error = errText
			cur.state.UpdatedAt = finishedAt
			cur.state.FinishedAt = &finishedAt
			resCopy := res
			cur.state.Result = &resCopy
			finalCopy = cloneBatchRunState(cur.state)
		}
		r.mu.Unlock()

		if finalCopy.BatchID != "" {
			r.emitProgressCDC(context.WithoutCancel(runCtx), finalCopy, finalSnap.Nodes)
		}
	}()

	return retCopy, nil
}

// GetBatchRunState returns a thread-safe snapshot of the batch run state for batchID.
func (r *StudioDAGBatchRunner) GetBatchRunState(batchID string) (StudioDAGBatchRunState, bool) {
	if r == nil {
		return StudioDAGBatchRunState{}, false
	}
	bid := strings.TrimSpace(batchID)
	if bid == "" {
		return StudioDAGBatchRunState{}, false
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	entry, ok := r.runs[bid]
	if !ok || entry == nil {
		return StudioDAGBatchRunState{}, false
	}
	return cloneBatchRunState(entry.state), true
}

// ListActiveBatchRuns returns a deterministic snapshot of all currently RUNNING Studio DAG batch runs.
func (r *StudioDAGBatchRunner) ListActiveBatchRuns() []StudioDAGBatchRunState {
	if r == nil {
		return []StudioDAGBatchRunState{}
	}
	r.mu.Lock()
	out := make([]StudioDAGBatchRunState, 0, len(r.runs))
	for _, entry := range r.runs {
		if entry != nil && entry.state.Status == StudioDAGBatchStatusRunning {
			out = append(out, cloneBatchRunState(entry.state))
		}
	}
	r.mu.Unlock()

	sort.Slice(out, func(i, j int) bool {
		if !out[i].StartedAt.Equal(out[j].StartedAt) {
			return out[i].StartedAt.Before(out[j].StartedAt)
		}
		return out[i].BatchID < out[j].BatchID
	})
	return out
}

// ListProjectBatchRuns returns all tracked batch runs (active and completed) for projectID.
func (r *StudioDAGBatchRunner) ListProjectBatchRuns(projectID domain.ProjectID) []StudioDAGBatchRunState {
	if r == nil {
		return []StudioDAGBatchRunState{}
	}
	pid := domain.ProjectID(strings.TrimSpace(string(projectID)))
	r.mu.Lock()
	out := make([]StudioDAGBatchRunState, 0, len(r.runs))
	for _, entry := range r.runs {
		if entry == nil {
			continue
		}
		if pid != "" && entry.state.ProjectID != pid {
			continue
		}
		out = append(out, cloneBatchRunState(entry.state))
	}
	r.mu.Unlock()

	sort.Slice(out, func(i, j int) bool {
		if !out[i].StartedAt.Equal(out[j].StartedAt) {
			return out[i].StartedAt.Before(out[j].StartedAt)
		}
		return out[i].BatchID < out[j].BatchID
	})
	return out
}

// CancelBatchRun triggers context cancellation for an active batch run.
func (r *StudioDAGBatchRunner) CancelBatchRun(batchID string) (StudioDAGBatchRunState, error) {
	if r == nil {
		return StudioDAGBatchRunState{}, ErrStudioDAGBatchNotFound
	}
	bid := strings.TrimSpace(batchID)
	r.mu.Lock()
	entry, ok := r.runs[bid]
	if !ok || entry == nil {
		r.mu.Unlock()
		return StudioDAGBatchRunState{}, ErrStudioDAGBatchNotFound
	}
	cancel := entry.cancel
	snap := cloneBatchRunState(entry.state)
	r.mu.Unlock()

	if cancel != nil {
		cancel()
	}
	return snap, nil
}

// WaitBatchRun waits until batchID finishes executing or ctx is cancelled.
func (r *StudioDAGBatchRunner) WaitBatchRun(ctx context.Context, batchID string) (StudioDAGBatchRunState, error) {
	if r == nil {
		return StudioDAGBatchRunState{}, ErrStudioDAGBatchNotFound
	}
	bid := strings.TrimSpace(batchID)
	r.mu.Lock()
	entry, ok := r.runs[bid]
	if !ok || entry == nil {
		r.mu.Unlock()
		return StudioDAGBatchRunState{}, ErrStudioDAGBatchNotFound
	}
	doneCh := entry.doneCh
	r.mu.Unlock()

	select {
	case <-doneCh:
		st, _ := r.GetBatchRunState(bid)
		return st, nil
	case <-ctx.Done():
		st, _ := r.GetBatchRunState(bid)
		return st, ctx.Err()
	}
}

// WaitAllBatches blocks until all in-flight async Studio DAG batch runs have exited.
func (r *StudioDAGBatchRunner) WaitAllBatches() {
	if r != nil {
		r.wg.Wait()
	}
}

// RecoverOnStartup finds any Studio Production DAG nodes left stuck in RUNNING after a
// daemon crash/restart, reaps expired/orphaned resource leases, and transitions each stuck
// node back to PENDING (or FAILED when startupRecoveryAttempts exceeds max repair iterations)
// so interrupted batches can resume safely without manual SQLite cleanup.
func (r *StudioDAGBatchRunner) RecoverOnStartup(ctx context.Context) (int, error) {
	if r == nil || r.Orchestrator == nil || r.Orchestrator.Store == nil {
		return 0, nil
	}
	if ctx == nil {
		ctx = context.Background()
	}
	now := r.now().Truncate(time.Millisecond)
	_, _ = r.Orchestrator.Store.ReapExpiredHarnessResourceLeases(ctx, now)
	_ = r.dropReviewsFromBeforeAnUndo(ctx) // when the task records cannot be read, no review can start on them either

	lister, ok := r.Orchestrator.Store.(studioDAGRunningNodeLister)
	if !ok {
		return 0, nil
	}
	runningNodes, err := lister.ListRunningHarnessProductionDAGNodes(ctx)
	if err != nil {
		return 0, err
	}
	if len(runningNodes) == 0 {
		return 0, nil
	}

	activeLeases, _ := r.Orchestrator.Store.ListAllActiveHarnessResourceLeases(ctx)
	recovered := 0
	for _, node := range runningNodes {
		// Never disturb a batch that is actively tracked in-memory by this daemon process.
		if st, exists := r.GetBatchRunState(node.BatchID); exists && st.Status == StudioDAGBatchStatusRunning {
			continue
		}
		// The task still belongs to its run, which the Owner continues; the daemon opens no review of its own.
		_ = r.Orchestrator.spendGrantReview(ctx, node.SessionID)

		// Release orphaned leases held by dead OS processes for this node's session or synthetic lease id.
		syntheticSID := domain.SessionID("dag-node-" + node.ID)
		for _, lease := range activeLeases {
			if lease.HolderSessionID != node.SessionID && lease.HolderSessionID != syntheticSID {
				continue
			}
			if lease.HolderPID <= 0 || !IsProcessAlive(lease.HolderPID) {
				_, _ = r.Orchestrator.Store.ReleaseHarnessResourceLease(ctx, lease.ResourceKey, lease.HolderSessionID, lease.HolderRunID)
			}
		}

		maxAttempts := store.HarnessDefaultMaxRepairIterations
		if pol, pErr := r.Orchestrator.Store.GetHarnessProjectPolicy(ctx, node.ProjectID); pErr == nil && pol.MaxRepairIterations > 0 {
			maxAttempts = pol.MaxRepairIterations
		}

		payload := make(map[string]any, len(node.HandoffPayload)+2)
		for k, v := range node.HandoffPayload {
			payload[k] = v
		}
		prevAttempts := 0
		if raw, ok := payload["startupRecoveryAttempts"]; ok {
			if n, convOK := jsonNumberToInt(raw); convOK && n > 0 {
				prevAttempts = n
			}
		}
		attempts := prevAttempts + 1
		payload["startupRecoveryAttempts"] = attempts
		payload["lastRecoveredAt"] = now.UTC().Format(time.RFC3339)

		nextStatus := store.HarnessDAGNodePending
		reason := ""
		if attempts > maxAttempts {
			nextStatus = studioDAGNodeStatusFailed
			reason = "exceeded max startup recovery attempts after repeated daemon restarts while RUNNING"
		}
		if _, uErr := r.Orchestrator.Store.UpdateHarnessProductionDAGNodeState(ctx, store.UpdateHarnessProductionDAGNodeStateInput{
			NodeID:         node.ID,
			Status:         nextStatus,
			HandoffPayload: payload,
			BlockReason:    &reason,
		}); uErr != nil {
			return recovered, uErr
		}
		recovered++
	}
	return recovered, nil
}

func (r *StudioDAGBatchRunner) emitProgressCDC(ctx context.Context, state StudioDAGBatchRunState, nodes []store.HarnessProductionDAGNode) {
	if r == nil || r.Orchestrator == nil || r.Orchestrator.Store == nil {
		return
	}
	emitter, ok := r.Orchestrator.Store.(studioDAGChangeLogEmitter)
	if !ok {
		return
	}
	if nodes == nil {
		nodes = []store.HarnessProductionDAGNode{}
	}
	_, _ = emitter.InsertProjectHarnessChangeLog(ctx, string(state.ProjectID), store.ChangeLogEventHarnessDAGUpdated, studioDAGProgressCDCPayload{
		ProjectID:        state.ProjectID,
		BatchID:          state.BatchID,
		Status:           state.Status,
		CurrentPhase:     state.CurrentPhase,
		CompletedPhase:   state.CompletedPhase,
		DoneNodes:        state.DoneNodes,
		QuarantinedNodes: state.QuarantinedNodes,
		BlockedNodes:     state.BlockedNodes,
		Nodes:            nodes,
	})
}

func summarizeDAGNodeIDs(nodes []store.HarnessProductionDAGNode) (done, quarantined, blocked, running, pending []string) {
	done = []string{}
	quarantined = []string{}
	blocked = []string{}
	for _, n := range nodes {
		switch strings.ToUpper(strings.TrimSpace(n.Status)) {
		case store.HarnessDAGNodeDone, store.HarnessDAGNodeSkipped:
			done = append(done, n.ID)
		case StudioDAGNodeStatusQuarantined:
			quarantined = append(quarantined, n.ID)
		case store.HarnessDAGNodeBlocked, studioDAGNodeStatusFailed:
			blocked = append(blocked, n.ID)
		case store.HarnessDAGNodeRunning:
			running = append(running, n.ID)
		default:
			pending = append(pending, n.ID)
		}
	}
	return done, quarantined, blocked, running, pending
}

func cloneBatchRunState(in StudioDAGBatchRunState) StudioDAGBatchRunState {
	out := in
	out.DoneNodes = append([]string{}, in.DoneNodes...)
	out.QuarantinedNodes = append([]string{}, in.QuarantinedNodes...)
	out.BlockedNodes = append([]string{}, in.BlockedNodes...)
	if in.RunningNodes != nil {
		out.RunningNodes = append([]string(nil), in.RunningNodes...)
	}
	if in.PendingNodes != nil {
		out.PendingNodes = append([]string(nil), in.PendingNodes...)
	}
	if in.FinishedAt != nil {
		ts := *in.FinishedAt
		out.FinishedAt = &ts
	}
	if in.Result != nil {
		resCopy := *in.Result
		out.Result = &resCopy
	}
	return out
}

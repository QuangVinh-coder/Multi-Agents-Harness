package harnessloop

import (
	"context"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// ContinueBatchRun resumes a step-mode Unified Run paused in AWAITING_STEP_APPROVAL at the next phase.
func (r *StudioDAGBatchRunner) ContinueBatchRun(ctx context.Context, projectID domain.ProjectID, batchID string) (UnifiedRunState, error) {
	return r.ContinueBatchRunWithRequest(ctx, projectID, batchID, nil)
}

// ContinueBatchRunWithRequest resumes a step-mode Unified Run, optionally supplying refreshed hooks after restart.
// WARNING: Check for specialist tasks before changing the run or its saved phase status.
func (r *StudioDAGBatchRunner) ContinueBatchRunWithRequest(ctx context.Context, projectID domain.ProjectID, batchID string, overrideReq *UnifiedRunRequest) (UnifiedRunState, error) {
	if r == nil || r.Orchestrator == nil || r.Orchestrator.Store == nil {
		return UnifiedRunState{}, errors.New("unified batch runner store is required")
	}
	if ctx == nil {
		ctx = context.Background()
	}
	bid := strings.TrimSpace(batchID)
	curState, found, err := r.GetUnifiedRunState(ctx, projectID, bid)
	if err != nil {
		return UnifiedRunState{}, err
	}
	if !found {
		return UnifiedRunState{}, store.ErrHarnessUnifiedRunNotFound
	}
	if curState.Status != store.HarnessUnifiedStatusAwaitingStepApproval {
		return curState, fmt.Errorf("%w: current status is %s", ErrUnifiedRunNotPaused, curState.Status)
	}

	phases, err := unifiedPresetPhases(curState.Preset)
	if err != nil {
		return curState, err
	}
	nextPhase := 0
	for _, p := range phases {
		if p > curState.CompletedPhase {
			nextPhase = p
			break
		}
	}
	if nextPhase == 0 {
		return curState, ErrUnifiedRunNotPaused
	}

	req := r.resolveUnifiedRequest(curState.HarnessUnifiedRun, overrideReq)
	refusal := r.refuseUnsuitableRun(ctx, curState.ProjectID, req)
	if refusal == nil {
		refusal = r.requirePlannedTasks(ctx, req, false)
	}
	if refusal != nil {
		return curState, refusal
	}
	statusRunning, zeroPause := store.HarnessUnifiedStatusRunning, 0
	runRec := curState.HarnessUnifiedRun
	runRec.Status, runRec.CurrentPhase, runRec.PausedAtPhase = statusRunning, nextPhase, 0
	if uStore, ok := r.Orchestrator.Store.(UnifiedRunStore); ok {
		if updated, uErr := uStore.UpdateHarnessUnifiedRunState(ctx, store.UpdateHarnessUnifiedRunStateInput{
			BatchID: bid, Status: &statusRunning, CurrentPhase: &nextPhase, PausedAtPhase: &zeroPause,
		}); uErr == nil {
			runRec = updated
		}
	}
	return r.launchUnifiedFromPhase(ctx, req, runRec, nextPhase)
}

// StopBatchRun requests a clean turn-boundary stop (STOPPING -> STOPPED) for a Unified Run.
func (r *StudioDAGBatchRunner) StopBatchRun(ctx context.Context, projectID domain.ProjectID, batchID string) (UnifiedRunState, error) {
	if r == nil || r.Orchestrator == nil || r.Orchestrator.Store == nil {
		return UnifiedRunState{}, errors.New("unified batch runner store is required")
	}
	if ctx == nil {
		ctx = context.Background()
	}
	bid := strings.TrimSpace(batchID)
	curState, found, err := r.GetUnifiedRunState(ctx, projectID, bid)
	if err != nil {
		return UnifiedRunState{}, err
	}
	if !found {
		return UnifiedRunState{}, store.ErrHarnessUnifiedRunNotFound
	}

	now := r.now().Truncate(time.Millisecond)
	r.mu.Lock()
	entry := r.unifiedRuns[bid]
	r.mu.Unlock()

	if curState.Status == store.HarnessUnifiedStatusAwaitingStepApproval {
		stoppedStatus, zeroPause := store.HarnessUnifiedStatusStopped, 0
		if uStore, ok := r.Orchestrator.Store.(UnifiedRunStore); ok {
			if updated, uErr := uStore.UpdateHarnessUnifiedRunState(ctx, store.UpdateHarnessUnifiedRunStateInput{
				BatchID: bid, Status: &stoppedStatus, PausedAtPhase: &zeroPause, StoppedAt: &now, FinishedAt: &now,
			}); uErr == nil {
				curState.HarnessUnifiedRun = updated
			}
		} else {
			curState.Status, curState.PausedAtPhase, curState.StoppedAt, curState.FinishedAt = stoppedStatus, 0, &now, &now
		}
		if entry != nil {
			entry.mu.Lock()
			entry.state.HarnessUnifiedRun = curState.HarnessUnifiedRun
			entry.mu.Unlock()
		}
		recordBatchTrace(ctx, r.Orchestrator.Store, store.AppendHarnessBatchTraceInput{
			ProjectID: curState.ProjectID, BatchID: bid, PhaseNo: curState.CurrentPhase,
			StepKind: TraceStepBatchEnd, Status: TraceStatusStopped, ActorRole: "OWNER",
		})
		return curState, nil
	}

	stoppingStatus := store.HarnessUnifiedStatusStopping
	if uStore, ok := r.Orchestrator.Store.(UnifiedRunStore); ok {
		if updated, uErr := uStore.UpdateHarnessUnifiedRunState(ctx, store.UpdateHarnessUnifiedRunStateInput{
			BatchID: bid, Status: &stoppingStatus,
		}); uErr == nil {
			curState.HarnessUnifiedRun = updated
		}
	} else {
		curState.Status = stoppingStatus
	}
	if entry != nil {
		entry.mu.Lock()
		if !entry.stopped && entry.stopCh != nil {
			entry.stopped = true
			close(entry.stopCh)
		}
		entry.state.Status = stoppingStatus
		entry.mu.Unlock()
	}
	// The AI turn may go on for minutes. Its token tools stop here.
	var over <-chan struct{}
	if entry != nil {
		over = entry.doneCh
	}
	workspaceLeases.stopBatch(curState.ProjectID, bid, over)
	return curState, nil
}

// ReplayBatchRun resets fromNodeId or fromPhase (+ optional downstream dependents) to PENDING while
// preserving upstream DONE nodes and the locked QualityContract, appends TraceStepNodeReplay, and re-launches.
//
// When the last worker of a folder could not be stopped, it is tried once more here, before anything is reset. When that fails
// again, the caller gets the reason, and the run and its tasks stay as they are.
// WARNING: Check for specialist tasks before changing the run or its saved phase status.
func (r *StudioDAGBatchRunner) ReplayBatchRun(ctx context.Context, req ReplayUnifiedRunRequest) (UnifiedRunState, error) {
	if r == nil || r.Orchestrator == nil || r.Orchestrator.Store == nil {
		return UnifiedRunState{}, errors.New("unified batch runner store is required")
	}
	if ctx == nil {
		ctx = context.Background()
	}
	bid := strings.TrimSpace(req.BatchID)
	giveBack, isMine := r.claimReplay(bid)
	if !isMine {
		return UnifiedRunState{}, ErrStudioDAGBatchBusy
	}
	defer giveBack()
	curState, found, err := r.GetUnifiedRunState(ctx, req.ProjectID, bid)
	if err != nil {
		return UnifiedRunState{}, err
	}
	if !found {
		return UnifiedRunState{}, store.ErrHarnessUnifiedRunNotFound
	}
	if curState.Status == store.HarnessUnifiedStatusRunning || curState.Status == store.HarnessUnifiedStatusStopping {
		return curState, ErrStudioDAGBatchBusy
	}
	runRec := curState.HarnessUnifiedRun
	storedReq := r.resolveUnifiedRequest(runRec, req.BaseRequest)
	refusal := r.refuseUnsuitableRun(ctx, curState.ProjectID, storedReq)
	if refusal == nil {
		refusal = r.requirePlannedTasks(ctx, storedReq, false)
	}
	if refusal != nil {
		return curState, refusal
	}
	runMode := runRec.RunMode
	if wantedMode := strings.ToLower(strings.TrimSpace(req.RunMode)); wantedMode != "" {
		if !store.IsValidHarnessUnifiedRunMode(wantedMode) {
			return UnifiedRunState{}, fmt.Errorf("invalid replay runMode %q", req.RunMode)
		}
		runMode = wantedMode
	}

	dagSnap, err := r.Orchestrator.Store.GetHarnessProductionDAGSnapshot(ctx, curState.ProjectID, bid)
	if err != nil {
		return UnifiedRunState{}, err
	}

	resetSet := make(map[string]bool)
	startPhase := req.FromPhase
	fromNodeID := strings.TrimSpace(req.FromNodeID)

	if fromNodeID != "" {
		var targetNode *store.HarnessProductionDAGNode
		for i := range dagSnap.Nodes {
			if dagSnap.Nodes[i].ID == fromNodeID {
				targetNode = &dagSnap.Nodes[i]
				break
			}
		}
		if targetNode == nil {
			return UnifiedRunState{}, fmt.Errorf("%w: node %q", ErrUnifiedReplayTargetNotFound, fromNodeID)
		}
		startPhase = targetNode.PhaseNo
		resetSet[targetNode.ID] = true
		if req.ResetDownstream {
			dependents := make(map[string][]string)
			for _, n := range dagSnap.Nodes {
				for _, dep := range n.DependsOnNodeIDs {
					dependents[dep] = append(dependents[dep], n.ID)
				}
				if n.PhaseNo > targetNode.PhaseNo {
					resetSet[n.ID] = true
				}
			}
			queue := []string{targetNode.ID}
			for len(queue) > 0 {
				cur := queue[0]
				queue = queue[1:]
				for _, child := range dependents[cur] {
					if !resetSet[child] {
						resetSet[child] = true
						queue = append(queue, child)
					}
				}
			}
		}
	} else if startPhase > 0 {
		for _, n := range dagSnap.Nodes {
			if n.PhaseNo >= startPhase {
				resetSet[n.ID] = true
			}
		}
	} else {
		return UnifiedRunState{}, fmt.Errorf("%w: specify fromNodeId or fromPhase", ErrUnifiedReplayTargetNotFound)
	}

	// WARNING: this is the last check before the first change. Everything below resets tasks, and a run whose folder stays closed
	// must not lose what its tasks say.
	folders := []string{storedReq.WorkspaceRoot}
	for _, node := range dagSnap.Nodes {
		if resetSet[node.ID] {
			folders = append(folders, quickNodeWorktreePath(ctx, r.Orchestrator.Store, node, storedReq.WorkspaceRoot))
		}
	}
	freeError := r.freeKeptFolder(ctx, folders, "")
	if freeError != nil {
		return curState, freeError
	}

	var resetNodeIDs, preservedDoneIDs []string
	empty := ""
	for _, n := range dagSnap.Nodes {
		if resetSet[n.ID] {
			if _, uErr := r.Orchestrator.Store.UpdateHarnessProductionDAGNodeState(ctx, store.UpdateHarnessProductionDAGNodeStateInput{
				NodeID: n.ID, Status: store.HarnessDAGNodePending, HandoffRevision: &empty, BlockReason: &empty,
			}); uErr != nil {
				return UnifiedRunState{}, uErr
			}
			resetNodeIDs = append(resetNodeIDs, n.ID)
		} else if strings.EqualFold(n.Status, store.HarnessDAGNodeDone) {
			preservedDoneIDs = append(preservedDoneIDs, n.ID)
		}
	}
	sort.Strings(resetNodeIDs)
	sort.Strings(preservedDoneIDs)

	recordBatchTrace(ctx, r.Orchestrator.Store, store.AppendHarnessBatchTraceInput{
		ProjectID: curState.ProjectID, BatchID: bid, NodeID: fromNodeID, PhaseNo: startPhase,
		StepKind: TraceStepNodeReplay, Status: TraceStatusStarted, ActorRole: "OWNER",
		Payload: map[string]any{
			"fromNodeId": fromNodeID, "fromPhase": startPhase, "resetDownstream": req.ResetDownstream,
			"resetNodeIds": resetNodeIDs, "preservedDoneNodeIds": preservedDoneIDs, "note": strings.TrimSpace(req.Note),
		},
	})

	completedPhase := max(startPhase-1, 0)
	if runRec.Preset == store.HarnessUnifiedPresetQuick {
		startPhase, completedPhase = store.HarnessDAGPhaseNoSpecialistExec, 0
	}
	statusRunning, zeroPause, emptyErr := store.HarnessUnifiedStatusRunning, 0, ""
	runRec.RunMode, runRec.Status, runRec.CurrentPhase, runRec.CompletedPhase, runRec.PausedAtPhase, runRec.ErrorMessage = runMode, statusRunning, startPhase, completedPhase, 0, ""
	if uStore, ok := r.Orchestrator.Store.(UnifiedRunStore); ok {
		if updated, uErr := uStore.UpdateHarnessUnifiedRunState(ctx, store.UpdateHarnessUnifiedRunStateInput{
			BatchID: bid, RunMode: &runMode, Status: &statusRunning, CurrentPhase: &startPhase,
			CompletedPhase: &completedPhase, PausedAtPhase: &zeroPause, ErrorMessage: &emptyErr,
		}); uErr == nil {
			runRec = updated
		}
	}
	launchReq := r.resolveUnifiedRequest(runRec, req.BaseRequest)
	launchReq.RunMode = runMode
	return r.launchUnifiedFromPhase(ctx, launchReq, runRec, startPhase)
}

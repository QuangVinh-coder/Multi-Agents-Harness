package harnessloop

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/packs"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// executeUnifiedPhases works through the phases of a run from startPhase on and stores after each one how far the run is. It
// ends early when the Owner stops the run, when its time or token budget is used up, or when a phase fails. In step mode it
// pauses after every phase until the Owner continues. A finished run in which a task was undone says so in its status.
func (r *StudioDAGBatchRunner) executeUnifiedPhases(
	ctx context.Context,
	entry *activeUnifiedBatchRun,
	req UnifiedRunRequest,
	runRec store.HarnessUnifiedRun,
	startPhase int,
) {
	orch := r.Orchestrator
	pid, bid := runRec.ProjectID, runRec.BatchID
	phases, err := unifiedPresetPhases(runRec.Preset)
	if err != nil {
		r.finishUnifiedRun(ctx, entry, runRec, store.HarnessUnifiedStatusFailed, "", err.Error(), nil)
		return
	}
	shouldStop := func() bool {
		entry.mu.Lock()
		st := entry.stopped
		entry.mu.Unlock()
		if st {
			return true
		}
		if runRec.DeadlineAt != nil && !r.now().Before(*runRec.DeadlineAt) {
			return true
		}
		if runRec.MaxTokenBudget > 0 && req.TokenUsageFn != nil {
			if used := req.TokenUsageFn(ctx, bid); used >= runRec.MaxTokenBudget {
				return true
			}
		}
		return false
	}
	checkBoundary := func() (string, bool) {
		entry.mu.Lock()
		isStopped := entry.stopped
		entry.mu.Unlock()
		if isStopped {
			return store.HarnessUnifiedStatusStopped, true
		}
		if runRec.DeadlineAt != nil && !r.now().Before(*runRec.DeadlineAt) {
			return store.HarnessUnifiedStatusTimedOut, true
		}
		if runRec.MaxTokenBudget > 0 {
			if req.TokenUsageFn != nil {
				used := req.TokenUsageFn(ctx, bid)
				if used > runRec.TokensUsed {
					runRec.TokensUsed = used
					if uStore, ok := orch.Store.(UnifiedRunStore); ok {
						_, _ = uStore.UpdateHarnessUnifiedRunState(ctx, store.UpdateHarnessUnifiedRunStateInput{BatchID: bid, TokensUsed: &used})
					}
				}
			}
			if runRec.TokensUsed >= runRec.MaxTokenBudget {
				return store.HarnessUnifiedStatusBudgetExceeded, true
			}
		}
		return "", false
	}

	_ = orch.Store.SeedDefaultHarnessStudioGuilds(ctx)
	policy, activePack, polErr := r.policyForRun(ctx, pid, req)
	if polErr != nil {
		r.finishUnifiedRun(ctx, entry, runRec, store.HarnessUnifiedStatusFailed, "", polErr.Error(), nil)
		return
	}

	var roles store.HarnessFourPolarRoles
	if runRec.Preset != store.HarnessUnifiedPresetQuick {
		var rErr error
		roles, rErr = orch.resolveAndValidateFourPolarRoles(ctx, req.toStudioDAGRequest(shouldStop))
		if rErr != nil {
			r.finishUnifiedRun(ctx, entry, runRec, store.HarnessUnifiedStatusFailed, "", rErr.Error(), nil)
			return
		}
	}

	folderTurn, folderErr := r.takeUnifiedRunFolder(ctx, entry, req, runRec, shouldStop)
	if errors.Is(folderErr, ErrCutoffReached) {
		stoppedStatus, atBoundary := checkBoundary()
		if !atBoundary {
			stoppedStatus = store.HarnessUnifiedStatusStopped
		}
		r.finishUnifiedRun(ctx, entry, runRec, stoppedStatus, runRec.FinalRevision, "", nil)
		return
	}
	if folderErr != nil {
		r.finishUnifiedRun(ctx, entry, runRec, store.HarnessUnifiedStatusFailed, runRec.FinalRevision, folderErr.Error(), nil)
		return
	}
	defer folderTurn.Release()

	res := StudioDAGRunResult{ProjectID: pid, BatchID: bid, Policy: policy, FourPolarRoles: roles, FinalRevision: runRec.FinalRevision}
	var baselineRev string
	if strings.TrimSpace(req.WorkspaceRoot) != "" {
		if rev, _, revErr := ComputeWorktreeRevisionWithOptions(ctx, req.WorkspaceRoot, policy.IgnoreGlobs); revErr == nil {
			baselineRev = rev
			if res.FinalRevision == "" {
				res.FinalRevision = rev
			}
		}
	}
	var contract store.HarnessQualityContract
	var resolvedDefects []ResolvedDefectInput

	for idx, phaseNo := range phases {
		if phaseNo < startPhase {
			continue
		}
		if termStatus, hit := checkBoundary(); hit {
			r.finishUnifiedRun(ctx, entry, runRec, termStatus, res.FinalRevision, "", &res)
			return
		}
		runRec.CurrentPhase = phaseNo
		if uStore, ok := orch.Store.(UnifiedRunStore); ok {
			_, _ = uStore.UpdateHarnessUnifiedRunState(ctx, store.UpdateHarnessUnifiedRunStateInput{BatchID: bid, CurrentPhase: &phaseNo})
		}
		recordBatchTrace(ctx, orch.Store, store.AppendHarnessBatchTraceInput{
			ProjectID: pid, BatchID: bid, PhaseNo: phaseNo,
			StepKind: TraceStepPhaseStart, Status: TraceStatusStarted, ActorRole: "ORCHESTRATOR", Revision: res.FinalRevision,
		})
		phaseStart := time.Now()
		dagReq := req.toStudioDAGRequest(shouldStop)
		dagReq.folderTurn, dagReq.runName = folderTurn, runName(runRec.Preset, req.Brief)
		var phaseErr error

		switch phaseNo {
		case store.HarnessDAGPhaseNoIntakeDAG:
			snap, e := orch.RunPhase1IntakeDAG(ctx, dagReq)
			res.DAGSnapshot, phaseErr = snap, e
		case store.HarnessDAGPhaseNoQualityContract:
			if baselineRev != "" && strings.TrimSpace(req.WorkspaceRoot) != "" && startPhase <= store.HarnessDAGPhaseNoIntakeDAG {
				if curRev, _, rErr := ComputeWorktreeRevisionWithOptions(ctx, req.WorkspaceRoot, policy.IgnoreGlobs); rErr == nil && curRev != baselineRev {
					phaseErr = fmt.Errorf("%w: baseline=%s current=%s", ErrPreContractWorkspaceMutated, baselineRev, curRev)
				}
			}
			if phaseErr == nil {
				dagSnap, _ := orch.Store.GetHarnessProductionDAGSnapshot(ctx, pid, bid)
				c, e := orch.RunPhase2QualityContract(ctx, dagReq, policy, roles, dagSnap.Nodes)
				contract, res.QualityContract, phaseErr = c, c, e
				spStatus := TraceStatusPass
				if e != nil {
					spStatus = TraceStatusFail
				}
				recordBatchTrace(ctx, orch.Store, store.AppendHarnessBatchTraceInput{
					ProjectID: pid, BatchID: bid, PhaseNo: phaseNo, StepKind: TraceStepSpecQA,
					Status: spStatus, ActorRole: "SPEC_QA", Payload: map[string]any{"contractId": c.ID},
				})
			}
		case store.HarnessDAGPhaseNoSpecialistExec:
			if runRec.Preset == store.HarnessUnifiedPresetQuick {
				if _, phaseErr = PlanQuickModeNodes(ctx, orch.Store, activePack, req); phaseErr != nil {
					break
				}
			} else if contract.ID == "" {
				contract, _ = orch.Store.GetLatestHarnessQualityContractForBatch(ctx, pid, bid)
				res.QualityContract = contract
			}
			reps, defs, rev, e := orch.RunPhase3SpecialistExec(ctx, dagReq, policy, roles, contract)
			res.NodeReports, phaseErr = reps, e
			resolvedDefects = append(resolvedDefects, defs...)
			if rev != "" {
				res.FinalRevision = rev
			}
		case store.HarnessDAGPhaseNoIntegratedUAT:
			if contract.ID == "" {
				contract, _ = orch.Store.GetLatestHarnessQualityContractForBatch(ctx, pid, bid)
				res.QualityContract = contract
			}
			uatOut, defs, rev, e := orch.RunPhase4IntegratedUAT(ctx, dagReq, policy, contract, res.FinalRevision)
			res.IntegratedUAT, phaseErr = uatOut, e
			resolvedDefects = append(resolvedDefects, defs...)
			if rev != "" {
				res.FinalRevision = rev
			}
		case store.HarnessDAGPhaseNoBlackboxRedTeam:
			if contract.ID == "" {
				contract, _ = orch.Store.GetLatestHarnessQualityContractForBatch(ctx, pid, bid)
				res.QualityContract = contract
			}
			rtOut, defs, rev, e := orch.RunPhase5BlackBoxRedTeam(ctx, dagReq, policy, roles, contract, res.FinalRevision)
			res.RedTeam, phaseErr = rtOut, e
			resolvedDefects = append(resolvedDefects, defs...)
			if rev != "" {
				res.FinalRevision = rev
			}
			rtStatus := TraceStatusPass
			if e != nil || (rtOut != nil && !rtOut.Passed) {
				rtStatus = TraceStatusFail
			}
			recordBatchTrace(ctx, orch.Store, store.AppendHarnessBatchTraceInput{
				ProjectID: pid, BatchID: bid, PhaseNo: phaseNo, StepKind: TraceStepRedTeamRound,
				Status: rtStatus, ActorRole: "RED_TEAM", Revision: res.FinalRevision,
			})
		case store.HarnessDAGPhaseNoReleaseDistill:
			distill, rev, e := orch.RunPhase6ReleaseDistill(ctx, dagReq, res.FinalRevision, resolvedDefects)
			res.Distillation, phaseErr = distill, e
			if rev != "" {
				res.FinalRevision = rev
			}
			dStatus := TraceStatusPass
			if e != nil {
				dStatus = TraceStatusFail
			}
			recordBatchTrace(ctx, orch.Store, store.AppendHarnessBatchTraceInput{
				ProjectID: pid, BatchID: bid, PhaseNo: phaseNo, StepKind: TraceStepReleaseDistill,
				Status: dStatus, ActorRole: "HARNESS_RUNNER", Revision: res.FinalRevision,
			})
		}

		if errors.Is(phaseErr, ErrCutoffReached) {
			termStatus := store.HarnessUnifiedStatusStopped
			if ts, hit := checkBoundary(); hit {
				termStatus = ts
			}
			r.finishUnifiedRun(ctx, entry, runRec, termStatus, res.FinalRevision, "", &res)
			return
		}
		if phaseErr != nil {
			recordBatchTrace(ctx, orch.Store, store.AppendHarnessBatchTraceInput{
				ProjectID: pid, BatchID: bid, PhaseNo: phaseNo, StepKind: TraceStepPhaseComplete,
				Status: TraceStatusFail, ActorRole: "ORCHESTRATOR", Revision: res.FinalRevision,
				DurationMs: time.Since(phaseStart).Milliseconds(), Payload: map[string]any{"error": phaseErr.Error()},
			})
			r.finishUnifiedRun(ctx, entry, runRec, store.HarnessUnifiedStatusFailed, res.FinalRevision, phaseErr.Error(), &res)
			return
		}

		res.CompletedPhase = phaseNo
		runRec.CompletedPhase = phaseNo
		recordBatchTrace(ctx, orch.Store, store.AppendHarnessBatchTraceInput{
			ProjectID: pid, BatchID: bid, PhaseNo: phaseNo, StepKind: TraceStepPhaseComplete,
			Status: TraceStatusCompleted, ActorRole: "ORCHESTRATOR", Revision: res.FinalRevision,
			DurationMs: time.Since(phaseStart).Milliseconds(),
		})
		if uStore, ok := orch.Store.(UnifiedRunStore); ok {
			_, _ = uStore.UpdateHarnessUnifiedRunState(ctx, store.UpdateHarnessUnifiedRunStateInput{
				BatchID: bid, CompletedPhase: &phaseNo, FinalRevision: &res.FinalRevision,
			})
		}

		if termStatus, hit := checkBoundary(); hit {
			r.finishUnifiedRun(ctx, entry, runRec, termStatus, res.FinalRevision, "", &res)
			return
		}

		if runRec.RunMode == store.HarnessUnifiedRunModeStep && idx+1 < len(phases) {
			nextPhase := phases[idx+1]
			pauseStatus := store.HarnessUnifiedStatusAwaitingStepApproval
			runRec.Status, runRec.CurrentPhase, runRec.PausedAtPhase = pauseStatus, nextPhase, phaseNo
			if uStore, ok := orch.Store.(UnifiedRunStore); ok {
				if updated, uErr := uStore.UpdateHarnessUnifiedRunState(ctx, store.UpdateHarnessUnifiedRunStateInput{
					BatchID: bid, Status: &pauseStatus, CurrentPhase: &nextPhase, CompletedPhase: &phaseNo, PausedAtPhase: &phaseNo, FinalRevision: &res.FinalRevision,
				}); uErr == nil {
					runRec = updated
				}
			}
			recordBatchTrace(ctx, orch.Store, store.AppendHarnessBatchTraceInput{
				ProjectID: pid, BatchID: bid, PhaseNo: phaseNo, StepKind: TraceStepPhasePausedStep,
				Status: TraceStatusPaused, ActorRole: "ORCHESTRATOR", Revision: res.FinalRevision,
				Payload: map[string]any{"pausedAtPhase": phaseNo, "nextPhase": nextPhase},
			})
			entry.mu.Lock()
			entry.state.HarnessUnifiedRun = runRec
			resCopy := res
			entry.state.Result = &resCopy
			entry.mu.Unlock()
			return
		}
	}

	finalStatus := store.HarnessUnifiedStatusCompleted
	if snap, sErr := orch.Store.GetHarnessProductionDAGSnapshot(ctx, pid, bid); sErr == nil {
		res.DAGSnapshot = snap
		_, res.QuarantinedNodes, res.BlockedNodes, _, _ = summarizeDAGNodeIDs(snap.Nodes)
		if len(res.QuarantinedNodes) > 0 {
			finalStatus = store.HarnessUnifiedStatusCompletedWithQuarantine
		}
	}
	res.Status = finalStatus
	r.finishUnifiedRun(ctx, entry, runRec, finalStatus, res.FinalRevision, "", &res)
}

// policyForRun is the project's policy as a run applies it: what the Owner left open comes from the run's pack.
func (r *StudioDAGBatchRunner) policyForRun(ctx context.Context, projectID domain.ProjectID, req UnifiedRunRequest) (store.HarnessProjectPolicy, *packs.DomainPack, error) {
	policy, err := r.Orchestrator.Store.GetHarnessProjectPolicy(ctx, projectID)
	if err != nil {
		return policy, nil, err
	}
	if req.MaxRepairIterations > 0 {
		policy.MaxRepairIterations = req.MaxRepairIterations
	}
	var activePack *packs.DomainPack
	if p, ok := ResolveActiveDomainPack(req.WorkspaceRoot, policy, req.PackID); ok {
		pCopy := p
		activePack = &pCopy
		if len(policy.IgnoreGlobs) == 0 && len(p.Workspace.IgnoreGlobs) > 0 {
			policy.IgnoreGlobs = append([]string(nil), p.Workspace.IgnoreGlobs...)
		}
		if len(policy.AutoPairSidecarExts) == 0 && len(p.Workspace.AutoPairSidecarExts) > 0 {
			policy.AutoPairSidecarExts = append([]string(nil), p.Workspace.AutoPairSidecarExts...)
		}
		if len(policy.ActiveProcessNames) == 0 && len(p.Workspace.ActiveProcessNames) > 0 {
			policy.ActiveProcessNames = append([]string(nil), p.Workspace.ActiveProcessNames...)
		}
		if policy.SliceEnforcement == "" {
			policy.SliceEnforcement = p.Verification.SliceLimits.Enforcement
		}
	}
	policy.WorkspaceMode = r.Orchestrator.leaseModeInRun(ctx, projectID, req.WorkspaceRoot, policy)
	policy.IgnoreGlobs = ensureInPlaceLeaseIgnoreGlobs(policy.WorkspaceMode, policy.IgnoreGlobs)
	return policy, activePack, nil
}

func (r *StudioDAGBatchRunner) finishUnifiedRun(
	ctx context.Context,
	entry *activeUnifiedBatchRun,
	runRec store.HarnessUnifiedRun,
	finalStatus string,
	finalRev string,
	errMsg string,
	res *StudioDAGRunResult,
) {
	now := r.now().Truncate(time.Millisecond)
	zeroPause := 0
	upd := store.UpdateHarnessUnifiedRunStateInput{
		BatchID: runRec.BatchID, Status: &finalStatus, PausedAtPhase: &zeroPause,
		FinalRevision: &finalRev, ErrorMessage: &errMsg, FinishedAt: &now,
	}
	if finalStatus == store.HarnessUnifiedStatusStopped {
		upd.StoppedAt = &now
	}
	runRec.Status, runRec.PausedAtPhase, runRec.FinalRevision, runRec.ErrorMessage, runRec.FinishedAt = finalStatus, 0, finalRev, errMsg, &now
	if finalStatus == store.HarnessUnifiedStatusStopped {
		runRec.StoppedAt = &now
	}
	if uStore, ok := r.Orchestrator.Store.(UnifiedRunStore); ok {
		if updated, uErr := uStore.UpdateHarnessUnifiedRunState(ctx, upd); uErr == nil {
			runRec = updated
		}
	}
	recordBatchTrace(ctx, r.Orchestrator.Store, store.AppendHarnessBatchTraceInput{
		ProjectID: runRec.ProjectID, BatchID: runRec.BatchID, PhaseNo: runRec.CurrentPhase,
		StepKind: TraceStepBatchEnd, Status: finalStatus, ActorRole: "ORCHESTRATOR", Revision: finalRev,
		Payload: map[string]any{"status": finalStatus, "error": errMsg, "tokensUsed": runRec.TokensUsed},
	})
	entry.mu.Lock()
	entry.state.HarnessUnifiedRun = runRec
	if res != nil {
		resCopy := *res
		entry.state.Result = &resCopy
	}
	entry.mu.Unlock()
}

package harnessloop

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/packs"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// Execute runs the full 6-Phase Studio DAG pipeline from Phase 1 INTAKE_DAG through Phase 6 RELEASE_DISTILL.
// WARNING: Use the same exclusions before intake and after the contract review to detect real edits.
func (o *StudioDAGOrchestrator) Execute(ctx context.Context, req StudioDAGRunRequest) (StudioDAGRunResult, error) {
	if o == nil || o.Store == nil {
		return StudioDAGRunResult{}, errors.New("studio DAG orchestrator store is required")
	}
	pid := domain.ProjectID(strings.TrimSpace(string(req.ProjectID)))
	if pid == "" {
		return StudioDAGRunResult{}, errors.New("projectId is required for Studio DAG execution")
	}
	batchID := strings.TrimSpace(req.BatchID)
	if batchID == "" {
		batchID = "studio-batch-" + uuid.NewString()
	}
	req.ProjectID = pid
	req.BatchID = batchID

	var out StudioDAGRunResult
	out.ProjectID = pid
	out.BatchID = batchID

	if err := o.Store.SeedDefaultHarnessStudioGuilds(ctx); err != nil {
		return out, err
	}
	policy, err := o.Store.GetHarnessProjectPolicy(ctx, pid)
	if err != nil {
		return out, err
	}
	policy.WorkspaceMode = o.leaseModeInRun(ctx, pid, req.WorkspaceRoot, policy)
	policy.IgnoreGlobs = EffectiveIgnoreGlobs(req.WorkspaceRoot, policy, req.PackID)
	out.Policy = policy

	roles, err := o.resolveAndValidateFourPolarRoles(ctx, req)
	if err != nil {
		return out, err
	}
	out.FourPolarRoles = roles

	folderTurn, folderError := o.takeRunFolder(ctx, req, runName("studio", req.Brief), nil)
	if folderError != nil {
		return out, folderError
	}
	defer folderTurn.Release()
	req.folderTurn, req.runName = folderTurn, runName("studio", req.Brief)

	var baselineRev string
	if strings.TrimSpace(req.WorkspaceRoot) != "" {
		if rev, _, revErr := ComputeWorktreeRevisionWithOptions(ctx, req.WorkspaceRoot, policy.IgnoreGlobs); revErr == nil {
			baselineRev = rev
			out.FinalRevision = rev
		}
	}

	// =========================================================================
	// Phase 1: INTAKE_DAG
	// =========================================================================
	dagSnap, err := o.RunPhase1IntakeDAG(ctx, req)
	if err != nil {
		return out, err
	}
	out.DAGSnapshot = dagSnap
	out.CompletedPhase = store.HarnessDAGPhaseNoIntakeDAG
	if req.onPhaseProgress != nil {
		req.onPhaseProgress(store.HarnessDAGPhaseNoQualityContract, out.CompletedPhase, out.DAGSnapshot)
	}

	// =========================================================================
	// Phase 2: QUALITY_CONTRACT (Shift-Left SPEC_QA locks contract BEFORE any file write)
	// =========================================================================
	if baselineRev != "" && strings.TrimSpace(req.WorkspaceRoot) != "" {
		curRev, _, revErr := ComputeWorktreeRevisionWithOptions(ctx, req.WorkspaceRoot, policy.IgnoreGlobs)
		if revErr != nil {
			return out, revErr
		}
		if curRev != baselineRev {
			return out, fmt.Errorf("%w: baseline=%s current=%s", ErrPreContractWorkspaceMutated, baselineRev, curRev)
		}
	}
	contract, err := o.RunPhase2QualityContract(ctx, req, policy, roles, dagSnap.Nodes)
	if err != nil {
		return out, err
	}
	out.QualityContract = contract
	out.CompletedPhase = store.HarnessDAGPhaseNoQualityContract
	if snapAfterP2, sErr := o.Store.GetHarnessProductionDAGSnapshot(ctx, pid, batchID); sErr == nil {
		out.DAGSnapshot = snapAfterP2
	}
	if req.onPhaseProgress != nil {
		req.onPhaseProgress(store.HarnessDAGPhaseNoSpecialistExec, out.CompletedPhase, out.DAGSnapshot)
	}

	// =========================================================================
	// Phase 3: SPECIALIST_EXEC (Topological execution across 12 Guilds)
	// =========================================================================
	reports, resolvedDefects, latestRev, err := o.RunPhase3SpecialistExec(ctx, req, policy, roles, contract)
	out.NodeReports = reports
	if latestRev != "" {
		out.FinalRevision = latestRev
	}
	if snapAfterP3, sErr := o.Store.GetHarnessProductionDAGSnapshot(ctx, pid, batchID); sErr == nil {
		out.DAGSnapshot = snapAfterP3
		_, out.QuarantinedNodes, out.BlockedNodes, _, _ = summarizeDAGNodeIDs(snapAfterP3.Nodes)
	}
	if err != nil {
		return out, err
	}
	out.CompletedPhase = store.HarnessDAGPhaseNoSpecialistExec
	if req.onPhaseProgress != nil {
		req.onPhaseProgress(store.HarnessDAGPhaseNoIntegratedUAT, out.CompletedPhase, out.DAGSnapshot)
	}

	// =========================================================================
	// Phase 4: INTEGRATED_UAT
	// =========================================================================
	uatOut, uatDefects, uatRev, err := o.RunPhase4IntegratedUAT(ctx, req, policy, contract, out.FinalRevision)
	if uatOut != nil {
		out.IntegratedUAT = uatOut
	}
	resolvedDefects = append(resolvedDefects, uatDefects...)
	if uatRev != "" {
		out.FinalRevision = uatRev
	}
	if err != nil {
		if snapAfterP4, sErr := o.Store.GetHarnessProductionDAGSnapshot(ctx, pid, batchID); sErr == nil {
			out.DAGSnapshot = snapAfterP4
		}
		return out, err
	}
	out.CompletedPhase = store.HarnessDAGPhaseNoIntegratedUAT
	if snapAfterP4, sErr := o.Store.GetHarnessProductionDAGSnapshot(ctx, pid, batchID); sErr == nil {
		out.DAGSnapshot = snapAfterP4
	}
	if req.onPhaseProgress != nil {
		req.onPhaseProgress(store.HarnessDAGPhaseNoBlackboxRedTeam, out.CompletedPhase, out.DAGSnapshot)
	}

	// =========================================================================
	// Phase 5: BLACKBOX_REDTEAM (Isolated temp-dir SurfaceManifest.json-only Hacker)
	// =========================================================================
	rtOut, rtDefects, rtRev, err := o.RunPhase5BlackBoxRedTeam(ctx, req, policy, roles, contract, out.FinalRevision)
	if rtOut != nil {
		out.RedTeam = rtOut
	}
	resolvedDefects = append(resolvedDefects, rtDefects...)
	if rtRev != "" {
		out.FinalRevision = rtRev
	}
	if err != nil {
		if snapAfterP5, sErr := o.Store.GetHarnessProductionDAGSnapshot(ctx, pid, batchID); sErr == nil {
			out.DAGSnapshot = snapAfterP5
		}
		return out, err
	}
	out.CompletedPhase = store.HarnessDAGPhaseNoBlackboxRedTeam
	if snapAfterP5, sErr := o.Store.GetHarnessProductionDAGSnapshot(ctx, pid, batchID); sErr == nil {
		out.DAGSnapshot = snapAfterP5
	}
	if req.onPhaseProgress != nil {
		req.onPhaseProgress(store.HarnessDAGPhaseNoReleaseDistill, out.CompletedPhase, out.DAGSnapshot)
	}

	// =========================================================================
	// Phase 6: RELEASE_DISTILL (Distill defects -> ExperienceMemory + .md mirror + hit_count >= 2 promotion to 09)
	// =========================================================================
	distillRes, mergedRev, err := o.RunPhase6ReleaseDistill(ctx, req, out.FinalRevision, resolvedDefects)
	if distillRes != nil {
		out.Distillation = distillRes
	}
	if mergedRev != "" {
		out.FinalRevision = mergedRev
	}
	if snapAfterP6, sErr := o.Store.GetHarnessProductionDAGSnapshot(ctx, pid, batchID); sErr == nil {
		out.DAGSnapshot = snapAfterP6
		_, out.QuarantinedNodes, out.BlockedNodes, _, _ = summarizeDAGNodeIDs(snapAfterP6.Nodes)
	}
	if err != nil {
		return out, err
	}
	out.CompletedPhase = store.HarnessDAGPhaseNoReleaseDistill
	if len(out.QuarantinedNodes) > 0 {
		out.Status = StudioDAGBatchStatusCompletedWithQuarantine
	} else {
		out.Status = StudioDAGBatchStatusCompleted
	}
	return out, nil
}

func (o *StudioDAGOrchestrator) resolveAndValidateFourPolarRoles(ctx context.Context, req StudioDAGRunRequest) (store.HarnessFourPolarRoles, error) {
	if req.FourPolarRoles != nil {
		if err := store.CheckFourPolarRoleIndependence(*req.FourPolarRoles); err != nil {
			return store.HarnessFourPolarRoles{}, err
		}
		return *req.FourPolarRoles, nil
	}
	return o.Store.ValidateProjectFourPolarRoleIndependence(ctx, string(req.ProjectID), string(req.RootSessionID))
}

// RunPhase1IntakeDAG validates canonical guild bindings (01..12), non-wildcard AllowedFiles scopes,
// and dependency acyclicity before persisting the 6-Phase Production DAG.
func (o *StudioDAGOrchestrator) RunPhase1IntakeDAG(ctx context.Context, req StudioDAGRunRequest) (store.HarnessProductionDAGSnapshot, error) {
	rawNodes := append([]store.UpsertHarnessProductionDAGNodeInput(nil), req.InitialNodes...)
	if len(rawNodes) == 0 && req.IntakePlannerFn != nil {
		planned, err := req.IntakePlannerFn(ctx, req.ProjectID, req.BatchID, req.Brief)
		if err != nil {
			return store.HarnessProductionDAGSnapshot{}, fmt.Errorf("phase 1 INTAKE_DAG planner failed: %w", err)
		}
		rawNodes = planned
	}
	var snap store.HarnessProductionDAGSnapshot
	if len(rawNodes) == 0 {
		existing, err := o.Store.GetHarnessProductionDAGSnapshot(ctx, req.ProjectID, req.BatchID)
		if err != nil {
			return store.HarnessProductionDAGSnapshot{}, err
		}
		snap = existing
	} else {
		var pol store.HarnessProjectPolicy
		if loadedPol, pErr := o.Store.GetHarnessProjectPolicy(ctx, req.ProjectID); pErr == nil {
			pol = loadedPol
		}
		guildPack := ResolveGuildPackForBinding(req.WorkspaceRoot, pol, req.PackID)
		normalized := make([]store.UpsertHarnessProductionDAGNodeInput, 0, len(rawNodes))
		for i, n := range rawNodes {
			canonicalGuild, _, ok := ResolveGuildIDForPack(guildPack, n.GuildID)
			if !ok {
				return store.HarnessProductionDAGSnapshot{}, fmt.Errorf("%w: %q", ErrUnknownStudioGuild, n.GuildID)
			}
			n.GuildID = canonicalGuild
			if strings.TrimSpace(n.AllowedFilesScope) == "" && guildPack != nil {
				if spec, found := packs.ResolveGuildInPack(*guildPack, canonicalGuild); found && len(spec.AllowedWriteGlobs) > 0 {
					n.AllowedFilesScope = strings.Join(spec.AllowedWriteGlobs, ", ")
				}
			}
			if n.PhaseNo == 0 && strings.TrimSpace(n.PhaseKind) == "" {
				n.PhaseNo = store.HarnessDAGPhaseNoSpecialistExec
				n.PhaseKind = store.HarnessDAGPhaseSpecialistExec
			}
			if n.SeqOrder == 0 {
				n.SeqOrder = i + 1
			}
			normalized = append(normalized, n)
		}

		var err error
		snap, err = o.Store.UpsertHarnessProductionDAGNodes(ctx, req.ProjectID, req.BatchID, normalized)
		if err != nil {
			return store.HarnessProductionDAGSnapshot{}, err
		}
	}

	// WARNING: An empty plan cannot finish intake or consume a contract review.
	if !req.quick && !HasSpecialistTasks(snap.Nodes) {
		return snap, ErrHarnessNoSpecialistTasks
	}

	// Mark any explicit Phase 1 INTAKE_DAG nodes as DONE now that the DAG is validated & committed
	// (including batches whose nodes were pre-upserted before triggering the run).
	markedPhase1 := false
	for _, n := range snap.Nodes {
		if n.PhaseNo == store.HarnessDAGPhaseNoIntakeDAG && n.Status != store.HarnessDAGNodeDone {
			if _, uErr := o.Store.UpdateHarnessProductionDAGNodeState(ctx, store.UpdateHarnessProductionDAGNodeStateInput{
				NodeID: n.ID,
				Status: store.HarnessDAGNodeDone,
			}); uErr != nil {
				return snap, uErr
			}
			markedPhase1 = true
		}
	}
	if markedPhase1 {
		return o.Store.GetHarnessProductionDAGSnapshot(ctx, req.ProjectID, req.BatchID)
	}
	return snap, nil
}

// RunPhase2QualityContract runs SPEC_QA under profile-aware watchdog protection and locks
// harness_quality_contracts in SQLite before any Phase 3 Specialist writes files.
// WARNING: Only the attempt loop may retry a reviewer. Persistence errors stop the phase.
func (o *StudioDAGOrchestrator) RunPhase2QualityContract(
	ctx context.Context,
	req StudioDAGRunRequest,
	policy store.HarnessProjectPolicy,
	roles store.HarnessFourPolarRoles,
	nodes []store.HarnessProductionDAGNode,
) (store.HarnessQualityContract, error) {
	var locked store.HarnessQualityContract
	var found bool

	contractScope := ResolveContractScope(req.WorkspaceRoot, policy, req.PackID, nodes, true)
	if req.QualityContract != nil {
		// WARNING: Validate before the upsert. Once locked, the contract can start workers.
		criteria, validationError := contractScope.ValidateAcceptanceCriteria(req.QualityContract.AcceptanceCriteria)
		if validationError != nil {
			return store.HarnessQualityContract{}, validationError
		}
		archProv := firstNonEmptyStr(req.QualityContract.ArchitectProvider, roles.QAVerifier.Provider, "spec-qa")
		archModel := firstNonEmptyStr(req.QualityContract.ArchitectModel, roles.QAVerifier.Model, "spec-qa-model")
		if err := store.CheckRoleIndependence(roles.Executor.Provider, roles.Executor.Model, archProv, archModel); err != nil {
			return store.HarnessQualityContract{}, err
		}
		var lockedAtPtr *time.Time
		if !req.QualityContract.LockedAt.IsZero() {
			ts := req.QualityContract.LockedAt
			lockedAtPtr = &ts
		}
		c, err := o.Store.UpsertHarnessQualityContract(ctx, store.UpsertHarnessQualityContractInput{
			ID:                 req.QualityContract.ID,
			ProjectID:          req.ProjectID,
			BatchID:            req.BatchID,
			RootSessionID:      firstNonEmptySessionID(req.QualityContract.RootSessionID, req.RootSessionID),
			NormalizedBrief:    firstNonEmptyStr(req.QualityContract.NormalizedBrief, req.Brief, "Studio Quality Contract"),
			AcceptanceCriteria: criteria,
			Rubric:             req.QualityContract.Rubric,
			InterfaceContracts: req.QualityContract.InterfaceContracts,
			ArchitectProvider:  archProv,
			ArchitectModel:     archModel,
			LockedAt:           lockedAtPtr,
		})
		if err != nil {
			return store.HarnessQualityContract{}, err
		}
		locked = c
		found = true
	} else if req.SpecQAFn != nil {
		archProv := firstNonEmptyStr(roles.QAVerifier.Provider, "spec-qa")
		archModel := firstNonEmptyStr(roles.QAVerifier.Model, "spec-qa-model")
		if err := store.CheckRoleIndependence(roles.Executor.Provider, roles.Executor.Model, archProv, archModel); err != nil {
			return store.HarnessQualityContract{}, err
		}

		specOut, err := o.requestQualityContract(ctx, req, policy, roles, SpecQAInvocation{
			ProjectID: req.ProjectID, BatchID: req.BatchID, RootSessionID: req.RootSessionID,
			PackID: req.PackID, WorkspaceRoot: req.WorkspaceRoot,
			Brief: req.Brief, DAGNodes: nodes, ArchitectProvider: archProv, ArchitectModel: archModel,
		})
		if err != nil {
			return store.HarnessQualityContract{}, fmt.Errorf("phase 2 SPEC_QA failed: %w", err)
		}
		outProv := firstNonEmptyStr(specOut.ArchitectProvider, archProv)
		outModel := firstNonEmptyStr(specOut.ArchitectModel, archModel)
		if err := store.CheckRoleIndependence(roles.Executor.Provider, roles.Executor.Model, outProv, outModel); err != nil {
			return store.HarnessQualityContract{}, err
		}

		now := time.Now().UTC().Truncate(time.Millisecond)
		c, err := o.Store.UpsertHarnessQualityContract(ctx, store.UpsertHarnessQualityContractInput{
			ID:                 specOut.ContractID,
			ProjectID:          req.ProjectID,
			BatchID:            req.BatchID,
			RootSessionID:      req.RootSessionID,
			NormalizedBrief:    firstNonEmptyStr(specOut.NormalizedBrief, req.Brief, "Studio Quality Contract"),
			AcceptanceCriteria: specOut.AcceptanceCriteria,
			Rubric:             specOut.Rubric,
			InterfaceContracts: specOut.InterfaceContracts,
			ArchitectProvider:  outProv,
			ArchitectModel:     outModel,
			LockedAt:           &now,
		})
		if err != nil {
			return store.HarnessQualityContract{}, err
		}
		locked = c
		found = true
	} else {
		existing, err := o.Store.GetLatestHarnessQualityContractForBatch(ctx, req.ProjectID, req.BatchID)
		if err == nil && existing.ID != "" && !existing.LockedAt.IsZero() {
			criteria, validationError := contractScope.ValidateAcceptanceCriteria(existing.AcceptanceCriteria)
			if validationError != nil {
				return store.HarnessQualityContract{}, validationError
			}
			locked = existing
			locked.AcceptanceCriteria = criteria
			found = true
		}
	}

	if !found || strings.TrimSpace(locked.ID) == "" || locked.LockedAt.IsZero() {
		return store.HarnessQualityContract{}, ErrQualityContractRequired
	}

	for _, n := range nodes {
		if n.PhaseNo == store.HarnessDAGPhaseNoQualityContract && n.Status != store.HarnessDAGNodeDone {
			if _, uErr := o.Store.UpdateHarnessProductionDAGNodeState(ctx, store.UpdateHarnessProductionDAGNodeStateInput{
				NodeID: n.ID,
				Status: store.HarnessDAGNodeDone,
				HandoffPayload: map[string]any{
					"qualityContractId": locked.ID,
				},
			}); uErr != nil {
				return locked, uErr
			}
		}
	}
	return locked, nil
}

// RunPhase3SpecialistExec executes all Phase 3 SPECIALIST_EXEC DAG nodes in topological dependency order,
// enforcing locked QualityContract presence, guild MCP filtering, top-6 ExperienceMemory injection,
// InPlaceBranchLease + sequential HardwareResourceMutex locking, LINT_TEST, AntimockGate, and GuildQA.
func (o *StudioDAGOrchestrator) RunPhase3SpecialistExec(
	ctx context.Context,
	req StudioDAGRunRequest,
	policy store.HarnessProjectPolicy,
	roles store.HarnessFourPolarRoles,
	contract store.HarnessQualityContract,
) ([]StudioNodeExecutionReport, []ResolvedDefectInput, string, error) {
	if !req.quick { // Quick takes chosen sessions with their Grants; there is no contract.
		if strings.TrimSpace(contract.ID) == "" || contract.LockedAt.IsZero() {
			return nil, nil, "", ErrQualityContractRequired
		}
		// Confirm contract is durably locked in SQLite before any Phase 3 node can run.
		persistedContract, err := o.Store.GetHarnessQualityContract(ctx, contract.ID)
		if err != nil || persistedContract.ID == "" || persistedContract.LockedAt.IsZero() {
			return nil, nil, "", ErrQualityContractRequired
		}
		contract = persistedContract
	}
	if err := o.forgetCheckFailures(ctx, req); err != nil {
		return nil, nil, "", err
	}

	maxParallel := req.MaxParallelNodes
	if maxParallel <= 0 {
		maxParallel = 1
	}

	var (
		reportsMu       sync.Mutex
		reports         []StudioNodeExecutionReport
		resolvedDefects []ResolvedDefectInput
		latestRev       string
	)

	for {
		if ctx.Err() != nil {
			return reports, resolvedDefects, latestRev, ctx.Err()
		}
		if req.ShouldStopFn != nil && req.ShouldStopFn() {
			return reports, resolvedDefects, latestRev, ErrCutoffReached
		}
		snap, err := o.Store.GetHarnessProductionDAGSnapshot(ctx, req.ProjectID, req.BatchID)
		if err != nil {
			return reports, resolvedDefects, latestRev, err
		}
		// WARNING: Recheck the persisted plan before each wave. Removing or skipping
		// the last task for an owner must stop execution before another worker writes.
		if !req.quick {
			req.contractScope = ResolveContractScope(req.WorkspaceRoot, policy, req.PackID, snap.Nodes, true)
			criteria, validationError := req.contractScope.ValidateAcceptanceCriteria(contract.AcceptanceCriteria)
			if validationError != nil {
				return reports, resolvedDefects, latestRev, validationError
			}
			contract.AcceptanceCriteria = criteria
			req.contractScope.ContractAcceptanceCriteria = criteria
		}
		// A saved plan may have changed since intake. Completing a phase with
		// no specialist would let an empty batch reach release.
		if !req.quick && !HasSpecialistTasks(snap.Nodes) {
			return reports, resolvedDefects, latestRev, ErrHarnessNoSpecialistTasks
		}
		var (
			pendingPhase3           []store.HarnessProductionDAGNode
			hardBlockedPhase3       []string
			quarantinedPhase3       []string
			quarantineBlockedPhase3 []string
			donePhase3Count         int
		)
		for _, n := range snap.Nodes {
			if n.PhaseNo != store.HarnessDAGPhaseNoSpecialistExec {
				continue
			}
			st := strings.ToUpper(strings.TrimSpace(n.Status))
			switch st {
			case store.HarnessDAGNodeDone, store.HarnessDAGNodeSkipped:
				donePhase3Count++
				if strings.TrimSpace(n.HandoffRevision) != "" {
					latestRev = strings.TrimSpace(n.HandoffRevision)
				}
			case StudioDAGNodeStatusQuarantined, ReviewStatusBlockedWithEvidence:
				quarantinedPhase3 = append(quarantinedPhase3, fmt.Sprintf("%s (%s)", n.ID, firstNonEmptyStr(n.BlockReason, strings.ToLower(st))))
			case store.HarnessDAGNodeBlocked:
				if isUpstreamQuarantineBlockReason(n.BlockReason) {
					quarantineBlockedPhase3 = append(quarantineBlockedPhase3, fmt.Sprintf("%s (%s)", n.ID, n.BlockReason))
				} else {
					hardBlockedPhase3 = append(hardBlockedPhase3, fmt.Sprintf("%s (%s)", n.ID, firstNonEmptyStr(n.BlockReason, "blocked")))
				}
			default:
				pendingPhase3 = append(pendingPhase3, n)
			}
		}
		if len(pendingPhase3) == 0 {
			if len(hardBlockedPhase3) > 0 {
				return reports, resolvedDefects, latestRev, fmt.Errorf("%w: %s", ErrStudioDAGBlocked, strings.Join(hardBlockedPhase3, "; "))
			}
			if req.quick { // rejected and undone tasks are a result, not a failure of the run
				return reports, resolvedDefects, latestRev, nil
			}
			if len(quarantinedPhase3) > 0 && donePhase3Count == 0 {
				return reports, resolvedDefects, latestRev, fmt.Errorf("%w: all Phase 3 nodes quarantined (%s)", ErrStudioDAGBlocked, strings.Join(quarantinedPhase3, "; "))
			}
			if len(quarantineBlockedPhase3) > 0 && donePhase3Count == 0 {
				return reports, resolvedDefects, latestRev, fmt.Errorf("%w: %s", ErrStudioDAGBlocked, strings.Join(quarantineBlockedPhase3, "; "))
			}
			return reports, resolvedDefects, latestRev, nil
		}

		readyAll, err := o.Store.ListReadyHarnessProductionDAGNodes(ctx, req.ProjectID, req.BatchID)
		if err != nil {
			return reports, resolvedDefects, latestRev, err
		}
		var readyPhase3 []store.HarnessProductionDAGNode
		for _, n := range readyAll {
			if n.PhaseNo == store.HarnessDAGPhaseNoSpecialistExec {
				readyPhase3 = append(readyPhase3, n)
			}
		}
		if len(readyPhase3) == 0 {
			// Ensure any newly unreachable dependents of already-quarantined nodes are marked BLOCKED
			// so the loop settles cleanly when no independent ready nodes remain.
			propagatedAny := false
			for _, n := range snap.Nodes {
				if n.PhaseNo == store.HarnessDAGPhaseNoSpecialistExec &&
					(strings.EqualFold(strings.TrimSpace(n.Status), StudioDAGNodeStatusQuarantined) ||
						strings.EqualFold(strings.TrimSpace(n.Status), ReviewStatusBlockedWithEvidence)) {
					blockedDeps, pErr := PropagateQuarantineToDownstreamDAGNodes(ctx, o.Store, req.ProjectID, req.BatchID, n.ID)
					if pErr == nil && len(blockedDeps) > 0 {
						propagatedAny = true
						for _, dep := range blockedDeps {
							reports = append(reports, StudioNodeExecutionReport{
								NodeID:      dep.ID,
								GuildID:     dep.GuildID,
								SessionID:   dep.SessionID,
								Status:      store.HarnessDAGNodeBlocked,
								BlockReason: dep.BlockReason,
							})
						}
					}
				}
			}
			if propagatedAny {
				continue
			}
			if len(hardBlockedPhase3) > 0 {
				return reports, resolvedDefects, latestRev, fmt.Errorf("%w: downstream nodes waiting on blocked upstream (%s)", ErrStudioDAGBlocked, strings.Join(hardBlockedPhase3, "; "))
			}
			return reports, resolvedDefects, latestRev, fmt.Errorf("%w: no ready Phase 3 nodes (unresolved upstream dependencies)", ErrStudioDAGBlocked)
		}

		wave := oneTaskPerFolder(ctx, o.Store, req, readyPhase3, maxParallel)

		handlePostNode := func(rep StudioNodeExecutionReport) {
			reports = append(reports, rep)
			resolvedDefects = append(resolvedDefects, rep.ResolvedDefects...)
			if rep.HandoffRevision != "" {
				latestRev = rep.HandoffRevision
			}
			if strings.EqualFold(rep.Status, StudioDAGNodeStatusQuarantined) || strings.EqualFold(rep.Status, ReviewStatusBlockedWithEvidence) {
				blockedDeps, pErr := PropagateQuarantineToDownstreamDAGNodes(ctx, o.Store, req.ProjectID, req.BatchID, rep.NodeID)
				if pErr == nil {
					for _, dep := range blockedDeps {
						reports = append(reports, StudioNodeExecutionReport{
							NodeID:      dep.ID,
							GuildID:     dep.GuildID,
							SessionID:   dep.SessionID,
							Status:      store.HarnessDAGNodeBlocked,
							BlockReason: dep.BlockReason,
						})
					}
				}
			}
			if req.onPhaseProgress != nil {
				if curSnap, sErr := o.Store.GetHarnessProductionDAGSnapshot(ctx, req.ProjectID, req.BatchID); sErr == nil {
					req.onPhaseProgress(store.HarnessDAGPhaseNoSpecialistExec, store.HarnessDAGPhaseNoQualityContract, curSnap)
				}
			}
		}

		if len(wave) == 1 {
			rep, nodeErr := o.executeSingleSpecialistNode(ctx, req, policy, roles, contract, wave[0])
			handlePostNode(rep)
			if nodeErr != nil {
				return reports, resolvedDefects, latestRev, nodeErr
			}
			continue
		}

		var wg sync.WaitGroup
		var firstErr error
		for _, node := range wave {
			node := node
			wg.Add(1)
			go func() {
				defer wg.Done()
				rep, nodeErr := o.executeSingleSpecialistNode(ctx, req, policy, roles, contract, node)
				reportsMu.Lock()
				defer reportsMu.Unlock()
				handlePostNode(rep)
				if nodeErr != nil && firstErr == nil {
					firstErr = nodeErr
				}
			}()
		}
		wg.Wait()
		if firstErr != nil {
			return reports, resolvedDefects, latestRev, firstErr
		}
	}
}

package harnessloop

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/packs"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// RunPhase4IntegratedUAT executes real-runtime multimodal Integrated UAT under profile-aware watchdog timeouts
// (20m for unity-3d-studio) and verifies SHA-256 on-disk evidence artifacts.
func (o *StudioDAGOrchestrator) RunPhase4IntegratedUAT(
	ctx context.Context,
	req StudioDAGRunRequest,
	policy store.HarnessProjectPolicy,
	contract store.HarnessQualityContract,
	currentRevision string,
) (*IntegratedUATOutput, []ResolvedDefectInput, string, error) {
	snap, _ := o.Store.GetHarnessProductionDAGSnapshot(ctx, req.ProjectID, req.BatchID)
	var phase4Nodes []store.HarnessProductionDAGNode
	for _, n := range snap.Nodes {
		if n.PhaseNo == store.HarnessDAGPhaseNoIntegratedUAT {
			phase4Nodes = append(phase4Nodes, n)
		}
	}
	if req.IntegratedUATFn == nil {
		for _, n := range phase4Nodes {
			if n.Status != store.HarnessDAGNodeDone {
				_, _ = o.Store.UpdateHarnessProductionDAGNodeState(ctx, store.UpdateHarnessProductionDAGNodeStateInput{
					NodeID: n.ID,
					Status: store.HarnessDAGNodeDone,
				})
			}
		}
		return nil, nil, currentRevision, nil
	}

	for _, n := range phase4Nodes {
		_, _ = o.Store.UpdateHarnessProductionDAGNodeState(ctx, store.UpdateHarnessProductionDAGNodeStateInput{
			NodeID: n.ID,
			Status: store.HarnessDAGNodeRunning,
		})
	}

	runID := "uat-" + uuid.NewString()
	var leaseEnv []string
	if strings.TrimSpace(req.WorkspaceRoot) != "" && strings.EqualFold(policy.WorkspaceMode, store.HarnessWorkspaceModeInPlaceBranchLease) {
		uatSID := firstNonEmptySessionID(req.RootSessionID, "studio-uat-"+domain.SessionID(req.BatchID))
		lease, err := o.leaseManager().Acquire(ctx, AcquireWorkspaceLeaseRequest{
			ProjectID:         req.ProjectID,
			SessionID:         uatSID,
			RunID:             runID,
			BatchID:           req.BatchID,
			GuildID:           store.HarnessGuildQAPerfRedTeam,
			WorkspaceRoot:     req.WorkspaceRoot,
			WorkspaceMode:     policy.WorkspaceMode,
			AutonomyMode:      policy.AutonomyMode,
			ProtectedBranches: policy.ProtectedBranches,
			IgnoreGlobs:       policy.IgnoreGlobs,
			TTL:               req.LeaseTTL,
			WaitTimeout:       req.LeaseWaitTimeout,
		})
		if err != nil {
			o.markPhaseNodesBlocked(ctx, phase4Nodes, err.Error())
			return nil, nil, currentRevision, err
		}
		defer func() {
			_ = lease.Release(context.WithoutCancel(ctx))
		}()
		leaseEnv = lease.EnvVars()
	}

	// Collect only for guilds that own work in this batch. A later red-team phase
	// cannot supply evidence to the integrated reviewer.
	contractScope := ResolveContractScope(req.WorkspaceRoot, policy, req.PackID, snap.Nodes, true)
	commandKinds := commandEvidenceKinds(contractScope.ActivePack)
	collectionSession := firstNonEmptySessionID(req.RootSessionID, "studio-uat-"+domain.SessionID(req.BatchID))
	for _, node := range snap.Nodes {
		if node.PhaseNo == store.HarnessDAGPhaseNoSpecialistExec && node.Status != store.HarnessDAGNodeSkipped && node.SessionID != "" {
			collectionSession = node.SessionID
			break
		}
	}
	var batchKinds []string
	guildByKind := make(map[string]string)
	if contractScope.ActivePack != nil {
		for _, task := range contractScope.PlannedTasks() {
			guild, found := packs.ResolveGuildInPack(*contractScope.ActivePack, task.GuildID)
			if found {
				batchKinds = mergeGlobSlices(batchKinds, guild.RequiredEvidenceKinds)
				for _, requiredKind := range guild.RequiredEvidenceKinds {
					if guildByKind[requiredKind] == "" {
						guildByKind[requiredKind] = task.GuildID
					}
				}
			}
		}
	}
	collection := EvidenceCommandRequest{
		ProjectID: req.ProjectID, SessionID: collectionSession, RunID: runID, RoundID: runID, WorktreePath: req.WorkspaceRoot, GuildByKind: guildByKind,
		Revision: currentRevision, IgnoreGlobs: effectivePackIgnoreGlobs(policy, contractScope.ActivePack), LeaseEnvVars: leaseEnv,
		Timeout: ProfileStageTimeout(policy.VerificationProfile, WatchdogRoleRealAppUAT),
	}
	collectMissing := func(requestContext context.Context, missingKinds []string) (bool, error) {
		return o.Coordinator.collectRequiredEvidence(requestContext, collection, contractScope.ActivePack, mergeGlobSlices(batchKinds, missingKinds), contract.AcceptanceCriteria)
	}
	_, collectionError := collectMissing(ctx, nil)
	if collectionError != nil {
		reason := collectionError.Error()
		if !errors.Is(collectionError, ErrEvidenceCommandFailed) {
			reason = evidenceBlocker(reason, batchKinds)
		}
		o.markPhaseNodesBlocked(ctx, phase4Nodes, reason)
		return nil, nil, currentRevision, fmt.Errorf("%w: %s", ErrStudioDAGBlocked, reason)
	}

	uatWatch := ProfileWatchdogConfig(policy.VerificationProfile, WatchdogRoleRealAppUAT)
	uatWatch.ActiveProcessNames = NormalizeActiveProcessNames(policy.ActiveProcessNames)
	uatWatch.CheckInteractive = req.CheckInteractiveFn

	uatOut, err := RunWithRoleWatchdog(ctx, uatWatch, func(turnCtx context.Context) (IntegratedUATOutput, error) {
		return req.IntegratedUATFn(turnCtx, IntegratedUATInvocation{
			CollectMissing:      collectMissing,
			PackID:              req.PackID,
			ProjectID:           req.ProjectID,
			BatchID:             req.BatchID,
			RunID:               runID,
			WorkspaceRoot:       req.WorkspaceRoot,
			Revision:            currentRevision,
			VerificationProfile: policy.VerificationProfile,
			Contract:            contract,
			LeaseEnvVars:        leaseEnv,
		})
	}, nil, nil)
	if err != nil {
		o.markPhaseNodesBlocked(ctx, phase4Nodes, err.Error())
		return nil, nil, currentRevision, fmt.Errorf("phase 4 INTEGRATED_UAT failed: %w", err)
	}

	uatSID := firstNonEmptySessionID(req.RootSessionID, "studio-uat-"+domain.SessionID(req.BatchID))
	for _, art := range uatOut.EvidenceArtifacts {
		if _, regErr := o.registerNodeEvidenceArtifact(
			ctx, req.ProjectID, uatSID, runID,
			firstNonEmptyStr(art.GuildID, store.HarnessGuildQAPerfRedTeam),
			firstNonEmptyStr(currentRevision, "HEAD"),
			req.WorkspaceRoot, art,
		); regErr != nil {
			o.markPhaseNodesBlocked(ctx, phase4Nodes, regErr.Error())
			return &uatOut, nil, currentRevision, regErr
		}
	}

	if !uatOut.Passed {
		reason := firstNonEmptyStr(uatOut.Summary, "Integrated UAT failed")
		recordBatchTrace(ctx, o.Store, store.AppendHarnessBatchTraceInput{
			ProjectID: req.ProjectID, BatchID: req.BatchID, SessionID: uatSID, RunID: runID,
			PhaseNo: store.HarnessDAGPhaseNoIntegratedUAT, StepKind: TraceStepRealAppUAT, Status: TraceStatusFail,
			ActorRole: "HARNESS_RUNNER", Revision: currentRevision, Payload: map[string]any{"summary": reason},
		})
		o.markPhaseNodesBlocked(ctx, phase4Nodes, reason)
		return &uatOut, nil, currentRevision, fmt.Errorf("%w: phase 4 INTEGRATED_UAT failed: %s", ErrStudioDAGBlocked, reason)
	}

	// Hinge 3: Enforce Layer-2 trusted evidence producer (harness_runner / independent_qa) on Phase 4 Integrated UAT when active.
	enforceLayer2 := len(commandKinds) != 0 || req.EnforceTrustedProducerLayer2 || strings.TrimSpace(req.PackID) != "" || strings.TrimSpace(policy.PackID) != ""
	if enforceLayer2 {
		trustedKinds := req.TrustedProducerEvidenceKinds
		if len(trustedKinds) == 0 {
			if activePack, ok := ResolveActiveDomainPack(req.WorkspaceRoot, policy, req.PackID); ok {
				pCopy := activePack
				trustedKinds = TrustedProducerEvidenceKindsFromPack(&pCopy)
			}
		}
		var uatRequiredKinds []string
		for _, kind := range batchKinds {
			if commandKinds[strings.ToLower(kind)] {
				uatRequiredKinds = append(uatRequiredKinds, kind)
			}
		}
		for _, a := range uatOut.EvidenceArtifacts {
			if k := strings.ToLower(strings.TrimSpace(a.Kind)); k != "" && requiresTrustedProducerLayer2(k, trustedKinds) {
				uatRequiredKinds = append(uatRequiredKinds, k)
			}
		}
		if len(contract.AcceptanceCriteria) > 0 || len(uatRequiredKinds) > 0 {
			var allArts []EvidenceArtifactInput
			if collectionSession != uatSID {
				sessionArtifacts, readError := o.Store.ListHarnessEvidenceArtifactsForSession(ctx, collectionSession, currentRevision)
				if readError != nil {
					return &uatOut, nil, currentRevision, readError
				}
				allArts = EvidenceArtifactInputsFromStore(sessionArtifacts)
			}
			if storedUAT, sErr := o.Store.ListHarnessEvidenceArtifactsForSession(ctx, uatSID, currentRevision); sErr == nil {
				allArts = mergeEvidenceArtifactInputs(allArts, EvidenceArtifactInputsFromStore(storedUAT))
			}
			for _, n := range snap.Nodes {
				if n.SessionID != "" {
					if nArts, nErr := o.Store.ListHarnessEvidenceArtifactsForSession(ctx, n.SessionID, ""); nErr == nil {
						allArts = mergeEvidenceArtifactInputs(allArts, EvidenceArtifactInputsFromStore(nArts))
					}
				}
			}
			allArts = mergeEvidenceArtifactInputs(allArts, uatOut.EvidenceArtifacts)
			// Integrated review checks every owner and every required artifact across the batch.
			l2Res := verifyLayer2TrustedEvidence(
				contractScope,
				req.WorkspaceRoot, currentRevision, "", QualityContractACsFromStore(contract.AcceptanceCriteria), uatRequiredKinds, allArts, trustedKinds,
			)
			evStatus := TraceStatusPass
			if !l2Res.Passed {
				evStatus = TraceStatusFail
			}
			recordBatchTrace(ctx, o.Store, store.AppendHarnessBatchTraceInput{
				ProjectID: req.ProjectID, BatchID: req.BatchID, SessionID: uatSID, RunID: runID,
				PhaseNo: store.HarnessDAGPhaseNoIntegratedUAT, StepKind: TraceStepEvidenceCheck, Status: evStatus,
				ActorRole: "HARNESS_RUNNER", Revision: currentRevision,
				Payload: map[string]any{"layer": 2, "passed": l2Res.Passed, "summary": l2Res.Summary},
			})
			if !l2Res.Passed {
				o.markPhaseNodesBlocked(ctx, phase4Nodes, l2Res.Summary)
				return &uatOut, nil, currentRevision, fmt.Errorf("%w: %s", ErrAntimockRejected, l2Res.Summary)
			}
		}
	}

	recordBatchTrace(ctx, o.Store, store.AppendHarnessBatchTraceInput{
		ProjectID: req.ProjectID, BatchID: req.BatchID, SessionID: uatSID, RunID: runID,
		PhaseNo: store.HarnessDAGPhaseNoIntegratedUAT, StepKind: TraceStepRealAppUAT, Status: TraceStatusPass,
		ActorRole: "HARNESS_RUNNER", Revision: currentRevision, Payload: map[string]any{"summary": uatOut.Summary},
	})

	emptyReason := ""
	revCopy := currentRevision
	for _, n := range phase4Nodes {
		_, _ = o.Store.UpdateHarnessProductionDAGNodeState(ctx, store.UpdateHarnessProductionDAGNodeStateInput{
			NodeID:          n.ID,
			Status:          store.HarnessDAGNodeDone,
			HandoffRevision: &revCopy,
			BlockReason:     &emptyReason,
		})
	}
	return &uatOut, nil, currentRevision, nil
}

// RunPhase5BlackBoxRedTeam runs isolated temp-dir SurfaceManifest.json-only adversarial hacking
// up to policy.MaxRedteamRounds (default 2), routing reproducible PoCs back to owning guilds for 3-layer repair.
func (o *StudioDAGOrchestrator) RunPhase5BlackBoxRedTeam(
	ctx context.Context,
	req StudioDAGRunRequest,
	policy store.HarnessProjectPolicy,
	roles store.HarnessFourPolarRoles,
	contract store.HarnessQualityContract,
	currentRevision string,
) (*BlackBoxRedTeamResult, []ResolvedDefectInput, string, error) {
	snap, _ := o.Store.GetHarnessProductionDAGSnapshot(ctx, req.ProjectID, req.BatchID)
	var phase5Nodes []store.HarnessProductionDAGNode
	for _, n := range snap.Nodes {
		if n.PhaseNo == store.HarnessDAGPhaseNoBlackboxRedTeam {
			phase5Nodes = append(phase5Nodes, n)
		}
	}
	if req.RunRedTeamHackerFn == nil {
		for _, n := range phase5Nodes {
			if n.Status != store.HarnessDAGNodeDone {
				_, _ = o.Store.UpdateHarnessProductionDAGNodeState(ctx, store.UpdateHarnessProductionDAGNodeStateInput{
					NodeID: n.ID,
					Status: store.HarnessDAGNodeDone,
				})
			}
		}
		return nil, nil, currentRevision, nil
	}

	for _, n := range phase5Nodes {
		_, _ = o.Store.UpdateHarnessProductionDAGNodeState(ctx, store.UpdateHarnessProductionDAGNodeStateInput{
			NodeID: n.ID,
			Status: store.HarnessDAGNodeRunning,
		})
	}

	rtSID := firstNonEmptySessionID(req.RootSessionID, "studio-redteam-"+domain.SessionID(req.BatchID))
	rtRunID := "redteam-" + uuid.NewString()

	reVerifyFn := func(vCtx context.Context, newRev string) error {
		if strings.TrimSpace(req.WorkspaceRoot) != "" && (strings.TrimSpace(req.LintCmd) != "" || strings.TrimSpace(req.TestCmd) != "" || req.RunLintFn != nil) {
			verifyEnv, releaseEnv, envErr := ProjectVerificationEnv(vCtx, o.Store, req.ProjectID, nil)
			defer releaseEnv()
			if envErr != nil {
				return envErr
			}
			var lintRes LintTestResult
			var lErr error
			if req.RunLintFn != nil {
				lintRes, lErr = req.RunLintFn(vCtx, req.WorkspaceRoot, req.LintCmd, req.TestCmd, verifyEnv, 5*time.Minute)
			} else {
				activePack, _ := ResolveActiveDomainPack(req.WorkspaceRoot, policy, req.PackID)
				lintRes, lErr = RunLintTestWithShell(vCtx, req.WorkspaceRoot, packs.EffectiveCommandShell(&activePack), req.LintCmd, req.TestCmd, verifyEnv, 5*time.Minute, nil)
			}
			if lErr != nil {
				return lErr
			}
			if !lintRes.Passed {
				return fmt.Errorf("post-redteam repair LINT_TEST failed: %s", truncateLine(lintRes.Output, 240))
			}
		}
		if req.IntegratedUATFn != nil {
			uatOut, uErr := req.IntegratedUATFn(vCtx, IntegratedUATInvocation{
				PackID:              req.PackID,
				ProjectID:           req.ProjectID,
				BatchID:             req.BatchID,
				RunID:               rtRunID + "-reverify",
				WorkspaceRoot:       req.WorkspaceRoot,
				Revision:            newRev,
				VerificationProfile: policy.VerificationProfile,
				Contract:            contract,
			})
			if uErr != nil {
				return uErr
			}
			if !uatOut.Passed {
				return fmt.Errorf("post-redteam repair Integrated UAT failed: %s", uatOut.Summary)
			}
		}
		return nil
	}

	rtRes, err := RunBlackBoxRedTeam(ctx, BlackBoxRedTeamRequest{
		ProjectID:            req.ProjectID,
		BatchID:              req.BatchID,
		SessionID:            rtSID,
		RunID:                rtRunID,
		ProjectWorkspaceRoot: req.WorkspaceRoot,
		TargetRevision:       currentRevision,
		VerificationProfile:  policy.VerificationProfile,
		MaxRounds:            policy.MaxRedteamRounds,
		FourPolarRoles:       roles,
		BuildManifestFn:      req.BuildManifestFn,
		Manifest:             req.SurfaceManifest,
		RunHackerFn:          req.RunRedTeamHackerFn,
		RepairGuildFn:        req.RedTeamRepairFn,
		ReVerifyAfterFixFn:   reVerifyFn,
		CheckInteractiveFn:   req.CheckInteractiveFn,
		EvidenceStore:        o.Store,
		PersistPoCDir:        req.PersistRedTeamPoCDir,
	})
	finalRev := firstNonEmptyStr(rtRes.FinalRevision, currentRevision)

	var resolved []ResolvedDefectInput
	for i, f := range rtRes.ResolvedFindings {
		resolved = append(resolved, ResolvedDefectInput{
			GuildID:         firstNonEmptyStr(f.GuildID, store.HarnessGuildGameplayUI),
			SourceSessionID: rtSID,
			SourceRoundID:   fmt.Sprintf("%s:RED_TEAM:%d", req.BatchID, i+1),
			Finding:         f,
		})
	}

	if err != nil {
		o.markPhaseNodesBlocked(ctx, phase5Nodes, err.Error())
		return &rtRes, resolved, finalRev, err
	}
	if !rtRes.Passed {
		reason := firstNonEmptyStr(rtRes.Summary, rtRes.Status)
		o.markPhaseNodesBlocked(ctx, phase5Nodes, reason)
		return &rtRes, resolved, finalRev, fmt.Errorf("%w: %s (%s)", ErrStudioDAGBlocked, rtRes.Status, reason)
	}

	emptyReason := ""
	for _, n := range phase5Nodes {
		_, _ = o.Store.UpdateHarnessProductionDAGNodeState(ctx, store.UpdateHarnessProductionDAGNodeStateInput{
			NodeID:          n.ID,
			Status:          store.HarnessDAGNodeDone,
			HandoffRevision: &finalRev,
			BlockReason:     &emptyReason,
		})
	}
	return &rtRes, resolved, finalRev, nil
}

// RunPhase6ReleaseDistill distills all resolved QA/Red-Team
// defects into harness_experience_memories, mirrors .harness/experience/<guild_id>.md cards, and auto-enqueues
// guild.pipeline_tooling (09) gate-promotion DAG tasks when hit_count >= 2.
func (o *StudioDAGOrchestrator) RunPhase6ReleaseDistill(
	ctx context.Context,
	req StudioDAGRunRequest,
	currentRevision string,
	resolvedDefects []ResolvedDefectInput,
) (*DistillBatchDefectsResult, string, error) {
	snap, err := o.Store.GetHarnessProductionDAGSnapshot(ctx, req.ProjectID, req.BatchID)
	if err != nil {
		return nil, currentRevision, err
	}
	var phase6Nodes []store.HarnessProductionDAGNode
	for _, n := range snap.Nodes {
		if n.PhaseNo == store.HarnessDAGPhaseNoReleaseDistill {
			phase6Nodes = append(phase6Nodes, n)
			_, _ = o.Store.UpdateHarnessProductionDAGNodeState(ctx, store.UpdateHarnessProductionDAGNodeStateInput{
				NodeID: n.ID,
				Status: store.HarnessDAGNodeRunning,
			})
		}
	}

	finalRev := currentRevision
	// WARNING: the daemon never sets ReleaseMergeFn, so nothing is merged here. Do not set it to commit or to
	// merge: the tasks already work together in the user's folder, and only the user commits there.
	if req.ReleaseMergeFn != nil {
		mergedRev, mergeErr := req.ReleaseMergeFn(ctx, req.ProjectID, req.BatchID, currentRevision, snap.Nodes)
		if mergeErr != nil {
			o.markPhaseNodesBlocked(ctx, phase6Nodes, mergeErr.Error())
			return nil, finalRev, mergeErr
		}
		if strings.TrimSpace(mergedRev) != "" {
			finalRev = strings.TrimSpace(mergedRev)
		}
	}

	allDefects := append([]ResolvedDefectInput(nil), resolvedDefects...)
	allDefects = append(allDefects, req.AdditionalDefects...)

	// Also harvest resolved QA/Red-Team findings from any session-bound DAG nodes that passed via Coordinator.
	for _, n := range snap.Nodes {
		if n.SessionID == "" {
			continue
		}
		if revSnap, rErr := o.Store.GetHarnessReviewSnapshot(ctx, n.SessionID); rErr == nil {
			allDefects = append(allDefects, ExtractResolvedDefectsFromSnapshot(n.SessionID, n.GuildID, revSnap)...)
		}
	}

	distillRes, err := o.experienceEngine().DistillBatchDefects(ctx, DistillBatchDefectsRequest{
		ProjectID:     req.ProjectID,
		BatchID:       req.BatchID,
		WorkspaceRoot: req.WorkspaceRoot,
		Defects:       allDefects,
	})
	if err != nil {
		o.markPhaseNodesBlocked(ctx, phase6Nodes, err.Error())
		return nil, finalRev, err
	}

	emptyReason := ""
	for _, n := range phase6Nodes {
		_, _ = o.Store.UpdateHarnessProductionDAGNodeState(ctx, store.UpdateHarnessProductionDAGNodeStateInput{
			NodeID:          n.ID,
			Status:          store.HarnessDAGNodeDone,
			HandoffRevision: &finalRev,
			BlockReason:     &emptyReason,
			HandoffPayload: map[string]any{
				"distilledMemories": len(distillRes.Memories),
				"mirroredCards":     distillRes.MirroredCardFiles,
				"promotedTasks":     len(distillRes.PromotedDAGNodes),
			},
		})
	}
	return &distillRes, finalRev, nil
}

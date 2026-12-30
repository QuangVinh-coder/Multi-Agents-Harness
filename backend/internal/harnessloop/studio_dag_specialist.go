package harnessloop

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessguidance"
	"github.com/aoagents/agent-orchestrator/backend/internal/packs"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// executeSingleSpecialistNode does one task of a run from beginning to end: it finds or starts the worker, waits until the
// folder is free and keeps everybody else out of it, stores how the folder looks before the task, lets the worker work, has
// the result checked, and notes on the task whether it is done, undone, blocked, or waiting for the next start. A review of
// an undone or restored task that somebody starts outside a run comes through here as well.
func (o *StudioDAGOrchestrator) executeSingleSpecialistNode(
	ctx context.Context,
	req StudioDAGRunRequest,
	policy store.HarnessProjectPolicy,
	roles store.HarnessFourPolarRoles,
	contract store.HarnessQualityContract,
	node store.HarnessProductionDAGNode,
) (StudioNodeExecutionReport, error) {
	var activePack *packs.DomainPack
	if p, ok := ResolveActiveDomainPack(req.WorkspaceRoot, policy, req.PackID); ok {
		pCopy := p
		activePack = &pCopy
	}
	guildPack := ResolveGuildPackForBinding(req.WorkspaceRoot, policy, req.PackID)
	specCtx, err := BuildSpecialistExecutionContextWithPack(
		ctx, o.Store, o.experienceEngine(), guildPack, node, &contract, req.RequestedMCPServers, req.ExperienceTopK,
	)
	if err != nil && req.quick {
		// A chosen session needs its Grant only, not a guild the project knows.
		specCtx, err = StudioSpecialistContext{ProjectID: node.ProjectID, BatchID: node.BatchID, Node: node, Guild: store.HarnessStudioGuild{GuildID: node.GuildID}}, nil
	}
	if err != nil {
		return StudioNodeExecutionReport{NodeID: node.ID, GuildID: node.GuildID, Status: store.HarnessDAGNodeBlocked}, err
	}

	report := StudioNodeExecutionReport{
		NodeID: node.ID, GuildID: specCtx.Guild.GuildID, SessionID: node.SessionID,
		Status: store.HarnessDAGNodeRunning, AllowedMCPServers: specCtx.AllowedMCPServers,
		BlockedMCPServers: specCtx.BlockedMCPServers, InjectedMemories: len(specCtx.TopExperienceMemories),
	}

	sessionID := specCtx.Node.SessionID
	if sessionID == "" && req.EnsureNodeSessionFn != nil {
		ensuredSID, sErr := req.EnsureNodeSessionFn(ctx, specCtx.Node, specCtx.Guild)
		if sErr != nil {
			return o.markNodeBlocked(ctx, specCtx.Node.ID, report, sErr.Error()), sErr
		}
		sessionID = ensuredSID
		specCtx.Node.SessionID = sessionID
		report.SessionID = sessionID
	}

	wsRoot := strings.TrimSpace(req.WorkspaceRoot)
	if req.quick {
		wsRoot = quickNodeWorktreePath(ctx, o.Store, specCtx.Node, req.WorkspaceRoot)
	} else if req.ResolveNodeWorkspaceFn != nil {
		resolvedWS, wsErr := req.ResolveNodeWorkspaceFn(ctx, specCtx.Node)
		if wsErr != nil {
			return o.markNodeBlocked(ctx, specCtx.Node.ID, report, wsErr.Error()), wsErr
		}
		wsRoot = strings.TrimSpace(resolvedWS)
	}
	if wsRoot == "" {
		return o.markNodeBlocked(ctx, specCtx.Node.ID, report, ErrWorktreeMissing.Error()), ErrWorktreeMissing
	}

	runID := uuid.NewString()
	recordBatchTrace(ctx, o.Store, store.AppendHarnessBatchTraceInput{
		ProjectID: req.ProjectID, BatchID: req.BatchID, NodeID: specCtx.Node.ID,
		SessionID: sessionID, RunID: runID, PhaseNo: specCtx.Node.PhaseNo,
		StepKind: TraceStepNodeStart, Status: TraceStatusStarted, ActorRole: "EXECUTOR",
		Payload: map[string]any{"guildId": specCtx.Guild.GuildID, "title": specCtx.Node.Title, "worktreePath": wsRoot},
	})

	waitTimeout := req.LeaseWaitTimeout
	if waitTimeout <= 0 {
		waitTimeout = 30 * time.Second
		if req.quick {
			waitTimeout = 5 * time.Minute
		}
	}
	stopWait := time.Duration(0)
	if req.quick {
		stopWait = waitTimeout
	}
	snapshots, err := TaskSnapshotsForStore(ctx, o.Store)
	if err != nil {
		return o.markNodeBlocked(ctx, specCtx.Node.ID, report, err.Error()), err
	}
	writer := FolderWriter{SessionID: sessionID, BatchID: req.BatchID, Name: firstNonEmptyStr(specCtx.Node.Title, specCtx.Node.ID)}
	task, err := o.enterNodeFolder(ctx, snapshots, req, writer, wsRoot, stopWait)
	if err == nil {
		if err = o.waitForReviews(ctx, task.folder, req.ShouldStopFn, waitTimeout); err != nil {
			task.leave()
		}
	}
	if errors.Is(err, ErrCutoffReached) {
		return o.markNodePending(ctx, specCtx.Node.ID, report), err
	}
	if err != nil {
		return o.markNodeBlocked(ctx, specCtx.Node.ID, report, err.Error()), err
	}
	defer task.leave()
	if req.ShouldStopFn != nil && req.ShouldStopFn() {
		req.ShouldStopFn = stopAfterNextTurn(req.ShouldStopFn)
	}

	mutexKeys := specCtx.Node.RequiredMutexKeys
	if len(mutexKeys) == 0 {
		mutexKeys = specCtx.Guild.DefaultMutexKeys
	}
	leaseSessionID := firstNonEmptySessionID(sessionID, domain.SessionID("dag-node-"+specCtx.Node.ID))
	lease, err := o.leaseManager().Acquire(ctx, AcquireWorkspaceLeaseRequest{
		ProjectID: req.ProjectID, SessionID: leaseSessionID, RunID: runID, BatchID: req.BatchID, GuildID: specCtx.Guild.GuildID,
		WorkspaceRoot: wsRoot, WorkspaceMode: policy.WorkspaceMode, AutonomyMode: policy.AutonomyMode,
		ProtectedBranches: policy.ProtectedBranches, IgnoreGlobs: policy.IgnoreGlobs,
		RequiredMutexKeys: mutexKeys, TTL: req.LeaseTTL, WaitTimeout: waitTimeout,
	})
	if err != nil {
		return o.markNodeBlocked(ctx, specCtx.Node.ID, report, err.Error()), err
	}
	defer func() { _ = lease.Release(context.WithoutCancel(ctx)) }()

	baseTreeSHA, err := o.beginNodeTask(ctx, task, req, policy, activePack, specCtx.Node, sessionID)
	if err != nil {
		return o.markNodeBlocked(ctx, specCtx.Node.ID, report, err.Error()), err
	}
	defer task.end(context.WithoutCancel(ctx))
	// WARNING: again at the end, and not only when the task begins. A Grant approved while the task is at work brings a new
	// automatic review with it. Left open, the daemon would start on the undone or restored task at the next start of the app.
	defer func() { _ = o.spendGrantReview(context.WithoutCancel(ctx), sessionID) }()
	baseRev := task.rec.BaseRevision

	var savedRealAppCmd string
	if cmdReader, ok := o.Store.(interface {
		GetProjectRealAppTestCommand(ctx context.Context, projectID domain.ProjectID) (string, error)
	}); ok {
		if rc, rcErr := cmdReader.GetProjectRealAppTestCommand(ctx, req.ProjectID); rcErr == nil {
			savedRealAppCmd = rc
		}
	}
	resolvedCmds := ResolveProjectHarnessCommandsWithPack(wsRoot, activePack, req.LintCmd, req.TestCmd, savedRealAppCmd)
	specCtx.commandShell = resolvedCmds.Shell
	if uatSection := FormatExecutorUATPromptSection(resolvedCmds, policy.VerificationProfile, specCtx.RequiredEvidenceKinds, specCtx.AllowedMCPServers, lease.EnvVars()); uatSection != "" {
		specCtx.InjectedPrompt = strings.TrimSpace(specCtx.InjectedPrompt + "\n\n" + uatSection)
	}
	if guidanceSection := harnessguidance.FormatPromptSection(wsRoot, harnessguidance.RoleExecutor, harnessguidance.ReadModeStandard); guidanceSection != "" {
		specCtx.InjectedPrompt = strings.TrimSpace(specCtx.InjectedPrompt + "\n\n" + guidanceSection)
	}

	var sidPtr *domain.SessionID
	if sessionID != "" {
		sidPtr = &sessionID
	}
	if _, err := o.Store.UpdateHarnessProductionDAGNodeState(ctx, store.UpdateHarnessProductionDAGNodeStateInput{
		NodeID: specCtx.Node.ID, SessionID: sidPtr, Status: store.HarnessDAGNodeRunning, CheckpointRevision: &baseRev,
	}); err != nil {
		return report, err
	}

	if sessionID != "" && !req.quick {
		phaseNo := store.HarnessDAGPhaseNoSpecialistExec
		activeMutexLabel := strings.Join(lease.ResourceKeys, ",")
		contractID := contract.ID
		_, _ = o.Store.UpdateHarnessReviewStudioMetadata(ctx, sessionID, &phaseNo, &activeMutexLabel, &contractID)
		if strings.EqualFold(policy.AutonomyMode, store.HarnessAutonomyZeroTouchDevLease) {
			if _, _, gErr := o.Store.AutoApproveGrantForZeroTouchLease(ctx, sessionID, specCtx.Node.ID, specCtx.Guild.GuildID, contract.ID, policy.WorkspaceMode, lease.LeaseID); gErr != nil {
				if errors.Is(gErr, store.ErrHarnessGrantScopeUnbounded) {
					return o.markNodeBlocked(ctx, specCtx.Node.ID, report, gErr.Error()), gErr
				}
			}
		}
	}

	// Path A: Delegate to Coordinator.TriggerReview when wired and no custom SpecialistExecFn override is set.
	if o.Coordinator != nil && req.SpecialistExecFn == nil && sessionID != "" {
		return o.executeSpecialistNodePathA(ctx, req, policy, activePack, contract, specCtx, sessionID, wsRoot, baseTreeSHA, lease, task, report)
	}

	// Path B: Direct SpecialistExecFn -> Hinge 1 (Protected Paths) -> AllowedFiles -> Hinge 5 (Slice Limits) -> LINT_TEST -> Holdout -> AntimockGate -> GuildQA.
	maxAttempts := policy.MaxRepairIterations
	if maxAttempts <= 0 {
		maxAttempts = store.HarnessDefaultMaxRepairIterations
	}
	diffOpts := DiffScopeOptions{IgnoreGlobs: policy.IgnoreGlobs, AutoPairSidecarExts: policy.AutoPairSidecarExts}
	runAntimock := req.RunAntimockFn
	if runAntimock == nil {
		runAntimock = RunAntimockGate
	}
	autoCTOFn := req.AutoCTOFn
	if autoCTOFn == nil && o.Coordinator != nil {
		autoCTOFn = o.Coordinator.DefaultAutoCTOFn
	}
	autoFixFreshFn := req.AutoFixFreshSessionFn
	if autoFixFreshFn == nil && o.Coordinator != nil {
		autoFixFreshFn = o.Coordinator.AutoFixFreshSessionFn
	}

	curExec := roles.Executor
	if strings.TrimSpace(specCtx.Guild.Provider) != "" && strings.TrimSpace(specCtx.Guild.Model) != "" {
		guildEP := store.HarnessRoleEndpoint{Provider: specCtx.Guild.Provider, Model: specCtx.Guild.Model}
		if !isExcludedRoleEndpoint(guildEP, []store.HarnessRoleEndpoint{roles.QAVerifier, roles.BlackBoxHacker, roles.CTO}) {
			curExec = guildEP
		}
	}
	ctoRec := &pathBCTORecovery{
		orch: o, req: req, policy: policy, roles: roles, contract: contract, specCtx: specCtx,
		wsRoot: wsRoot, runID: runID, leaseSessionID: leaseSessionID, lease: lease,
		autoCTOFn: autoCTOFn, autoFixFreshFn: autoFixFreshFn,
		curExec: curExec, triedExecutors: appendUniqueRoleEndpoint(nil, curExec),
	}

	var effectiveProtectedGlobs []string
	if activePack != nil {
		effectiveProtectedGlobs = packs.EffectiveProtectedVerificationGlobs(*activePack, mergeGlobSlices(policy.ProtectedVerificationGlobs, req.ProtectedVerificationGlobs))
	} else {
		effectiveProtectedGlobs = mergeGlobSlices(packs.SystemProtectedVerificationGlobs(), policy.ProtectedVerificationGlobs, req.ProtectedVerificationGlobs)
	}
	// Owner Decision #6: ONLY per-session grant.AllowProtectedVerificationWrite unlocks project verification globs (NEVER guild-level).
	allowProjectVerificationWrite := false
	if sessionID != "" {
		if g, gErr := o.Store.GetHarnessGrant(ctx, sessionID); gErr == nil {
			allowProjectVerificationWrite = g.AllowProtectedVerificationWrite
		}
	}

	failOrQuarantine := func(reason string, cause error) (StudioNodeExecutionReport, error) {
		if shouldQuarantineStuckNode(req, policy) && isQuarantinableNodeFailure(ctx, cause) {
			return o.quarantineOrBlockNode(ctx, req, policy, specCtx.Node, specCtx.Guild.GuildID, wsRoot, sessionID, task, report, reason, cause)
		}
		return o.markNodeBlocked(ctx, specCtx.Node.ID, report, reason), cause
	}

	var priorSummary string
	var priorFindings []store.HarnessReviewFinding
	var handoffData map[string]any

	commandKinds := commandEvidenceKinds(activePack)
	verifiedApplicationRevision := ""
	recollected := make(map[string]bool)
	for attempt := 1; attempt <= maxAttempts; attempt++ {
		if req.ShouldStopFn != nil && req.ShouldStopFn() {
			return o.markNodePending(ctx, specCtx.Node.ID, report), ErrCutoffReached
		}
		report.Attempts = attempt
		curRev, _, revErr := ComputeWorktreeRevisionWithOptions(ctx, wsRoot, policy.IgnoreGlobs)
		if revErr != nil {
			return o.markNodeBlocked(ctx, specCtx.Node.ID, report, revErr.Error()), revErr
		}

		var turnArtifacts []EvidenceArtifactInput
		runExecThisTurn := req.SpecialistExecFn != nil && !ctoRec.skipNextExec
		ctoRec.skipNextExec = false
		if runExecThisTurn {
			execWatch := ProfileWatchdogConfig(policy.VerificationProfile, WatchdogRoleExecutor)
			execWatch.ActiveProcessNames = NormalizeActiveProcessNames(policy.ActiveProcessNames)
			execWatch.CheckInteractive = req.CheckInteractiveFn
			execStart := time.Now()
			turnOut, execErr := RunWithRoleWatchdog(ctx, execWatch, func(turnCtx context.Context) (SpecialistTurnOutput, error) {
				return req.SpecialistExecFn(turnCtx, SpecialistTurnInvocation{
					Attempt: attempt, IsRepair: attempt > 1, RunID: runID, WorkspaceRoot: wsRoot,
					BaseRevision: baseRev, CurrentRevision: curRev, Context: specCtx, Lease: lease,
					LeaseEnvVars: lease.EnvVars(), ExecutorProvider: ctoRec.curExec.Provider, ExecutorModel: ctoRec.curExec.Model,
					PriorSummary: priorSummary, PriorFindings: priorFindings,
				})
			}, nil, nil)
			if execErr != nil {
				if escRep, ok := ParseEscapeHatchReport(execErr.Error()); ok {
					escReason := FormatEscapeHatchReason(*escRep)
					recordBatchTrace(ctx, o.Store, store.AppendHarnessBatchTraceInput{
						ProjectID: req.ProjectID, BatchID: req.BatchID, NodeID: specCtx.Node.ID,
						SessionID: sessionID, RunID: runID, PhaseNo: specCtx.Node.PhaseNo,
						StepKind: TraceStepEscapeHatch, Status: TraceStatusBlocked, ActorRole: "EXECUTOR",
						Revision: curRev, Payload: map[string]any{"code": escRep.Code, "summary": escRep.Summary},
					})
					if escRep.Code == EscapeCodeSpecAmbiguous && strings.EqualFold(req.RunMode, store.HarnessUnifiedRunModeUnattended) {
						if recovered, _, diag := ctoRec.tryRecover(ctx, attempt, curRev, escReason, nil); recovered {
							maxAttempts++
							priorSummary = diag
							continue
						}
					}
					return o.markNodeBlockedWithEvidence(ctx, specCtx.Node.ID, report, escReason), nil
				}
				if recovered, _, diag := ctoRec.tryRecover(ctx, attempt, curRev, execErr.Error(), priorFindings); recovered {
					maxAttempts++
					priorSummary = diag
					continue
				} else {
					return failOrQuarantine(diag, execErr)
				}
			}
			recordBatchTrace(ctx, o.Store, store.AppendHarnessBatchTraceInput{
				ProjectID: req.ProjectID, BatchID: req.BatchID, NodeID: specCtx.Node.ID,
				SessionID: sessionID, RunID: runID, PhaseNo: specCtx.Node.PhaseNo,
				StepKind: TraceStepExecutorTurn, Status: TraceStatusPass, ActorRole: "EXECUTOR",
				Provider: ctoRec.curExec.Provider, Model: ctoRec.curExec.Model, Revision: curRev,
				DurationMs: time.Since(execStart).Milliseconds(),
			})
			turnArtifacts = turnOut.EvidenceArtifacts
			if len(turnOut.HandoffPayload) > 0 {
				handoffData = turnOut.HandoffPayload
			}
		}

		postSnap, revErr := captureWorktreeSnapshotWithOptions(ctx, wsRoot, policy.IgnoreGlobs)
		if revErr != nil {
			return o.markNodeBlocked(ctx, specCtx.Node.ID, report, revErr.Error()), revErr
		}
		verifiedRev, postTreeSHA := postSnap.Revision, postSnap.TreeSHA

		// 0. Hinge 1: ProtectedVerificationGlobs Gate (DENY > ALLOW) BEFORE AllowedFiles, Lint, Antimock, and QA!
		if protReason, protErr := o.checkSpecialistProtectedPaths(ctx, req, policy, specCtx, sessionID, runID, wsRoot, baseTreeSHA, postTreeSHA, verifiedRev, effectiveProtectedGlobs, allowProjectVerificationWrite); protErr != nil {
			return o.markNodeBlocked(ctx, specCtx.Node.ID, report, protReason), protErr
		}

		// 1. AllowedFilesScope Gate.
		if _, scopeErr := EnforceTreeDiffScopeWithOptions(ctx, wsRoot, baseTreeSHA, postTreeSHA, specCtx.Node.AllowedFilesScope, diffOpts); scopeErr != nil {
			scopeFinding := []store.HarnessReviewFinding{{
				ID: "SCOPE_VIOLATION", GuildID: specCtx.Guild.GuildID, Severity: "HIGH",
				Title: "Worktree changes outside guild AllowedFilesScope", Description: scopeErr.Error(),
				Suggestion: "Revert out-of-scope edits and keep all writes within " + specCtx.Node.AllowedFilesScope,
			}}
			if attempt >= maxAttempts {
				if recovered, _, diag := ctoRec.tryRecover(ctx, attempt, verifiedRev, scopeErr.Error(), scopeFinding); recovered {
					maxAttempts++
					priorSummary, priorFindings = diag, scopeFinding
					continue
				} else {
					return failOrQuarantine(diag, scopeErr)
				}
			}
			priorSummary, priorFindings = scopeErr.Error(), scopeFinding
			continue
		}

		// 1b. Hinge 5: Slice Limits Gate.
		if sliceErr := o.checkSpecialistSliceLimits(ctx, req, policy, specCtx, sessionID, runID, wsRoot, baseTreeSHA, postTreeSHA, verifiedRev); sliceErr != nil {
			return failOrQuarantine(sliceErr.Error(), sliceErr)
		}

		// WARNING: Only durable runner rows can attest to commands. Never trust a producer label supplied by the worker.
		workerArtifacts := make([]EvidenceArtifactInput, 0, len(turnArtifacts))
		for _, rawArt := range turnArtifacts {
			if commandKinds[strings.ToLower(strings.TrimSpace(rawArt.Kind))] {
				continue
			}
			workerArtifacts = append(workerArtifacts, rawArt)
			if regArt, regErr := o.registerNodeEvidenceArtifact(ctx, req.ProjectID, leaseSessionID, runID, specCtx.Guild.GuildID, verifiedRev, wsRoot, rawArt); regErr == nil {
				report.RegisteredArts = append(report.RegisteredArts, regArt)
			}
		}

		// 2. LINT_TEST + optional Holdout Suite.
		lintRes, hardHoldoutErr, lintErr := o.runSpecialistLintAndHoldout(ctx, req, policy, specCtx, leaseSessionID, runID, wsRoot, verifiedRev, lease, &report)
		if lintErr != nil {
			if hardHoldoutErr {
				return o.markNodeBlocked(ctx, specCtx.Node.ID, report, lintErr.Error()), lintErr
			}
			return failOrQuarantine(lintErr.Error(), lintErr)
		}
		collection := EvidenceCommandRequest{
			ProjectID: req.ProjectID, SessionID: leaseSessionID, RunID: runID, RoundID: fmt.Sprintf("%s:VERIFY:%d", specCtx.Node.ID, attempt),
			GuildID: specCtx.Guild.GuildID, Revision: verifiedRev, WorktreePath: wsRoot, IgnoreGlobs: policy.IgnoreGlobs,
			LeaseEnvVars: lease.EnvVars(), Timeout: req.LintTimeout,
		}
		if lintRes.Passed {
			_, collectionError := o.Coordinator.collectRequiredEvidence(ctx, collection, activePack, specCtx.RequiredEvidenceKinds, specCtx.AcceptanceCriteria)
			if collectionError != nil {
				if !errors.Is(collectionError, ErrEvidenceCommandFailed) {
					reason := evidenceBlocker(collectionError.Error(), specCtx.RequiredEvidenceKinds)
					return o.markNodeBlocked(ctx, specCtx.Node.ID, report, reason), fmt.Errorf("%w: %s", ErrStudioDAGBlocked, reason)
				}
				lintRes.Passed = false
				lintRes.Output = collectionError.Error()
			}
		}
		if lintRes.Passed && o.Coordinator != nil && o.Coordinator.DefaultVerifyQARealAppFn != nil && verifiedApplicationRevision != verifiedRev {
			verificationError := o.Coordinator.DefaultVerifyQARealAppFn(ctx, QARequest{
				SessionID: leaseSessionID, RunID: runID, QARoundID: collection.RoundID, Revision: verifiedRev,
				BaseTreeSHA: baseTreeSHA, WorktreePath: wsRoot, GuildID: collection.GuildID, DAGNodeID: specCtx.Node.ID,
				QualityContractID: contract.ID, VerificationProfile: policy.VerificationProfile, PackID: req.PackID, GuildReview: true,
			}, QAResult{})
			if verificationError == nil {
				verifiedApplicationRevision = verifiedRev
			} else if isRealAppConfigError(verificationError) {
				reason := FormatStructuredBlocker(BlockerStepQA, verificationError.Error(), "Check the real-app command and worktree", BlockerActorOwner)
				return o.markNodeBlocked(ctx, specCtx.Node.ID, report, reason), verificationError
			} else {
				lintRes.Passed = false
				lintRes.Output = verificationError.Error()
			}
		}
		if !lintRes.Passed {
			summary := firstNonEmptyStr(strings.TrimSpace(lintRes.Output), "LINT_TEST failed")
			lintFinding := []store.HarnessReviewFinding{{ID: "LINT_TEST_FAIL", GuildID: specCtx.Guild.GuildID, Severity: "HIGH", Title: "LINT_TEST failed", Description: truncateLine(summary, 280), Suggestion: "Fix compiler/linter/test errors cleanly without skipping or deleting tests."}}
			if attempt >= maxAttempts {
				if recovered, _, diag := ctoRec.tryRecover(ctx, attempt, verifiedRev, summary, lintFinding); recovered {
					maxAttempts++
					priorSummary, priorFindings = diag, lintFinding
					continue
				} else {
					return failOrQuarantine(diag, fmt.Errorf("%w: LINT_TEST failed on node %s: %s", ErrStudioDAGBlocked, specCtx.Node.ID, diag))
				}
			}
			priorSummary, priorFindings = summary, lintFinding
			continue
		}

		// 3. AntimockGate (Layer 1 before GuildQA).
		storedArts, _ := o.Store.ListHarnessEvidenceArtifactsForSession(ctx, leaseSessionID, verifiedRev)
		mergedEvidence := mergeEvidenceArtifactInputs(EvidenceArtifactInputsFromStore(storedArts), workerArtifacts)
		var antiPriorLinters []packs.AntiPriorLinterSpec
		if activePack != nil {
			antiPriorLinters = activePack.Verification.AntiPriorLinters
		}
		antimockRes, amErr := runAntimock(ctx, AntimockInput{
			ContractScope: req.contractScope, CommandBackedEvidenceKinds: commandKinds,
			WorktreePath: wsRoot, BaseRevision: baseTreeSHA, TargetTreeSHA: postTreeSHA, CurrentRevision: verifiedRev,
			AllowedScope: specCtx.Node.AllowedFilesScope, IgnoreGlobs: policy.IgnoreGlobs, AutoPairSidecarExts: policy.AutoPairSidecarExts,
			GuildID: specCtx.Guild.GuildID, AcceptanceCriteria: QualityContractACsFromStore(specCtx.AcceptanceCriteria),
			RequiredEvidenceKinds: specCtx.RequiredEvidenceKinds, EvidenceArtifacts: mergedEvidence,
			AntiPriorLinters: antiPriorLinters, EnforceArtifactRevision: true,
		})
		if amErr != nil {
			return failOrQuarantine(amErr.Error(), amErr)
		}
		if !antimockRes.Passed {
			for i := range antimockRes.Findings {
				antimockRes.Findings[i].GuildID = specCtx.Guild.GuildID
			}
			if attempt >= maxAttempts {
				if recovered, _, diag := ctoRec.tryRecover(ctx, attempt, verifiedRev, antimockRes.Summary, antimockRes.Findings); recovered {
					maxAttempts++
					priorSummary, priorFindings = diag, antimockRes.Findings
					continue
				} else {
					return failOrQuarantine(diag, fmt.Errorf("%w: %s", ErrAntimockRejected, diag))
				}
			}
			for _, f := range antimockRes.Findings {
				report.ResolvedDefects = append(report.ResolvedDefects, ResolvedDefectInput{
					GuildID: specCtx.Guild.GuildID, SourceSessionID: leaseSessionID,
					SourceRoundID: fmt.Sprintf("%s:ANTIMOCK:%d", specCtx.Node.ID, attempt), Finding: f,
				})
			}
			priorSummary, priorFindings = antimockRes.Summary, antimockRes.Findings
			continue
		}
		report.AntimockPassed = true

		// 4. GuildQA (read-only QA_VERIFIER).
		if req.GuildQAFn != nil {
			qaWatch := ProfileWatchdogConfig(policy.VerificationProfile, WatchdogRoleQA)
			qaWatch.ActiveProcessNames = NormalizeActiveProcessNames(policy.ActiveProcessNames)
			qaWatch.CheckInteractive = req.CheckInteractiveFn
			// WARNING: An empty filtered slice must never expose the raw batch JSON.
			guildContract := contract
			guildContract.AcceptanceCriteria = specCtx.AcceptanceCriteria
			guildContract.AcceptanceCriteriaJSON = ""
			reviewGuild := func(turnContext context.Context) (QAResult, error) {
				return req.GuildQAFn(turnContext, GuildQAInvocation{
					PackID:    req.PackID,
					ProjectID: req.ProjectID, BatchID: req.BatchID, Node: specCtx.Node, Guild: specCtx.Guild,
					RunID: runID, RoundNo: attempt, WorkspaceRoot: wsRoot, Revision: verifiedRev,
					Contract: guildContract, EvidenceArtifacts: storedArts,
					ReviewerProvider: roles.QAVerifier.Provider, ReviewerModel: roles.QAVerifier.Model,
				})
			}
			reviewResult, reviewError := RunWithRoleWatchdog(ctx, qaWatch, reviewGuild, nil, nil)
			if reviewError == nil && normalizeQAStatus(reviewResult.Status) == store.HarnessRoundStatusQAEvidenceMissing && !recollected[verifiedRev] {
				recollected[verifiedRev] = true
				kinds := mergeGlobSlices(specCtx.RequiredEvidenceKinds, reviewResult.MissingEvidenceKinds)
				created, collectionError := o.Coordinator.collectRequiredEvidence(ctx, collection, activePack, kinds, specCtx.AcceptanceCriteria)
				if collectionError != nil {
					reviewResult.Summary = collectionError.Error()
				} else if created {
					storedArts, reviewError = o.Store.ListHarnessEvidenceArtifactsForSession(ctx, leaseSessionID, verifiedRev)
					if reviewError == nil {
						reviewResult, reviewError = RunWithRoleWatchdog(ctx, qaWatch, reviewGuild, nil, nil)
					}
				}
			}
			if normalizeQAStatus(reviewResult.Status) == store.HarnessRoundStatusQAEvidenceMissing {
				reason := evidenceBlocker(reviewResult.Summary, reviewResult.MissingEvidenceKinds)
				return o.markNodeBlocked(ctx, specCtx.Node.ID, report, reason), fmt.Errorf("%w: %s", ErrStudioDAGBlocked, reason)
			}
			if reviewError != nil {
				return failOrQuarantine(reviewError.Error(), reviewError)
			}
			if normalizeQAStatus(reviewResult.Status) != store.HarnessRoundStatusPass {
				for findingIndex := range reviewResult.Findings {
					if reviewResult.Findings[findingIndex].GuildID == "" {
						reviewResult.Findings[findingIndex].GuildID = specCtx.Guild.GuildID
					}
				}
				if attempt >= maxAttempts {
					reason := firstNonEmptyStr(reviewResult.Summary, "GuildQA rejected node")
					recovered, approved, diag := ctoRec.tryRecover(ctx, attempt, verifiedRev, reason, reviewResult.Findings)
					if approved {
						goto markNodeDonePathB
					}
					if recovered {
						for _, finding := range reviewResult.Findings {
							report.ResolvedDefects = append(report.ResolvedDefects, ResolvedDefectInput{
								GuildID: specCtx.Guild.GuildID, SourceSessionID: leaseSessionID,
								SourceRoundID: fmt.Sprintf("%s:QA:%d", specCtx.Node.ID, attempt), Finding: finding,
							})
						}
						maxAttempts++
						priorSummary, priorFindings = diag, reviewResult.Findings
						continue
					}
					return failOrQuarantine(diag, fmt.Errorf("%w: GuildQA failed on node %s: %s", ErrStudioDAGBlocked, specCtx.Node.ID, diag))
				}
				for _, finding := range reviewResult.Findings {
					report.ResolvedDefects = append(report.ResolvedDefects, ResolvedDefectInput{
						GuildID: specCtx.Guild.GuildID, SourceSessionID: leaseSessionID,
						SourceRoundID: fmt.Sprintf("%s:QA:%d", specCtx.Node.ID, attempt), Finding: finding,
					})
				}
				priorSummary, priorFindings = reviewResult.Summary, reviewResult.Findings
				continue
			}
		}

	markNodeDonePathB:
		// WARNING: Both a guild pass and CTO approval must match the reviewed files and trusted proof.
		if req.GuildQAFn != nil {
			_, drifted, revisionError := VerifyWorktreeRevisionWithOptions(ctx, wsRoot, verifiedRev, policy.IgnoreGlobs)
			if revisionError != nil || drifted {
				return o.markNodeBlocked(ctx, specCtx.Node.ID, report, "Workspace changed during GuildQA"), store.ErrHarnessStaleRun
			}
			if req.EnforceTrustedProducerLayer2 || len(commandKinds) != 0 || req.PackID != "" || policy.PackID != "" {
				currentArtifacts, readError := o.Store.ListHarnessEvidenceArtifactsForSession(ctx, leaseSessionID, verifiedRev)
				if readError != nil {
					return o.markNodeBlocked(ctx, specCtx.Node.ID, report, readError.Error()), readError
				}
				trustedKinds := req.TrustedProducerEvidenceKinds
				if len(trustedKinds) == 0 {
					trustedKinds = TrustedProducerEvidenceKindsFromPack(activePack)
				}
				scope := req.contractScope
				scope.ActivePack = activePack
				checked := verifyLayer2TrustedEvidence(scope, wsRoot, verifiedRev, specCtx.Guild.GuildID, QualityContractACsFromStore(specCtx.AcceptanceCriteria), specCtx.RequiredEvidenceKinds, EvidenceArtifactInputsFromStore(currentArtifacts), trustedKinds)
				if !checked.Passed {
					reason := evidenceBlocker(checked.Summary, specCtx.RequiredEvidenceKinds)
					return o.markNodeBlocked(ctx, specCtx.Node.ID, report, reason), fmt.Errorf("%w: %s", ErrAntimockRejected, reason)
				}
			}
		}
		report.GuildQAPassed, report.Status, report.HandoffRevision = true, store.HarnessDAGNodeDone, verifiedRev
		emptyReason := ""
		task.accept(ctx)
		if _, err := o.Store.UpdateHarnessProductionDAGNodeState(ctx, store.UpdateHarnessProductionDAGNodeStateInput{
			NodeID: specCtx.Node.ID, SessionID: sidPtr, Status: store.HarnessDAGNodeDone,
			HandoffRevision: &verifiedRev, HandoffPayload: handoffData, BlockReason: &emptyReason,
		}); err != nil {
			return report, err
		}
		return report, nil
	}

	return failOrQuarantine("max repair iterations exceeded", ErrStudioDAGBlocked)
}

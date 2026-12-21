package harnessloop

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

func (o *StudioDAGOrchestrator) executeSingleSpecialistNode(
	ctx context.Context,
	req StudioDAGRunRequest,
	policy store.HarnessProjectPolicy,
	roles store.HarnessFourPolarRoles,
	contract store.HarnessQualityContract,
	node store.HarnessProductionDAGNode,
) (StudioNodeExecutionReport, error) {
	specCtx, err := BuildSpecialistExecutionContext(
		ctx,
		o.Store,
		o.experienceEngine(),
		node,
		&contract,
		req.RequestedMCPServers,
		req.ExperienceTopK,
	)
	if err != nil {
		return StudioNodeExecutionReport{NodeID: node.ID, GuildID: node.GuildID, Status: store.HarnessDAGNodeBlocked}, err
	}

	report := StudioNodeExecutionReport{
		NodeID:            node.ID,
		GuildID:           specCtx.Guild.GuildID,
		SessionID:         node.SessionID,
		Status:            store.HarnessDAGNodeRunning,
		AllowedMCPServers: specCtx.AllowedMCPServers,
		BlockedMCPServers: specCtx.BlockedMCPServers,
		InjectedMemories:  len(specCtx.TopExperienceMemories),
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
	if req.ResolveNodeWorkspaceFn != nil {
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
	mutexKeys := specCtx.Node.RequiredMutexKeys
	if len(mutexKeys) == 0 {
		mutexKeys = specCtx.Guild.DefaultMutexKeys
	}
	waitTimeout := req.LeaseWaitTimeout
	if waitTimeout <= 0 {
		waitTimeout = 30 * time.Second
	}

	leaseSessionID := sessionID
	if leaseSessionID == "" {
		leaseSessionID = domain.SessionID("dag-node-" + specCtx.Node.ID)
	}

	lease, err := o.leaseManager().Acquire(ctx, AcquireWorkspaceLeaseRequest{
		ProjectID:         req.ProjectID,
		SessionID:         leaseSessionID,
		RunID:             runID,
		GuildID:           specCtx.Guild.GuildID,
		WorkspaceRoot:     wsRoot,
		WorkspaceMode:     policy.WorkspaceMode,
		AutonomyMode:      policy.AutonomyMode,
		ProtectedBranches: policy.ProtectedBranches,
		IgnoreGlobs:       policy.IgnoreGlobs,
		RequiredMutexKeys: mutexKeys,
		TTL:               req.LeaseTTL,
		WaitTimeout:       waitTimeout,
	})
	if err != nil {
		return o.markNodeBlocked(ctx, specCtx.Node.ID, report, err.Error()), err
	}
	defer func() {
		_ = lease.Release(context.WithoutCancel(ctx))
	}()

	preSnap, err := captureWorktreeSnapshotWithOptions(ctx, wsRoot, policy.IgnoreGlobs)
	if err != nil {
		return o.markNodeBlocked(ctx, specCtx.Node.ID, report, err.Error()), err
	}
	baseRev := preSnap.Revision
	baseTreeSHA := preSnap.TreeSHA

	var savedRealAppCmd string
	if cmdReader, ok := o.Store.(interface {
		GetProjectRealAppTestCommand(ctx context.Context, projectID domain.ProjectID) (string, error)
	}); ok {
		if rc, rcErr := cmdReader.GetProjectRealAppTestCommand(ctx, req.ProjectID); rcErr == nil {
			savedRealAppCmd = rc
		}
	}
	resolvedCmds := ResolveProjectHarnessCommands(wsRoot, policy.VerificationProfile, req.LintCmd, req.TestCmd, savedRealAppCmd)
	if uatSection := FormatExecutorUATPromptSection(
		resolvedCmds,
		policy.VerificationProfile,
		specCtx.RequiredEvidenceKinds,
		specCtx.AllowedMCPServers,
		lease.EnvVars(),
	); uatSection != "" {
		specCtx.InjectedPrompt = strings.TrimSpace(specCtx.InjectedPrompt + "\n\n" + uatSection)
	}

	var sidPtr *domain.SessionID
	if sessionID != "" {
		sidPtr = &sessionID
	}
	if _, err := o.Store.UpdateHarnessProductionDAGNodeState(ctx, store.UpdateHarnessProductionDAGNodeStateInput{
		NodeID:             specCtx.Node.ID,
		SessionID:          sidPtr,
		Status:             store.HarnessDAGNodeRunning,
		CheckpointRevision: &baseRev,
	}); err != nil {
		return report, err
	}

	if sessionID != "" {
		phaseNo := store.HarnessDAGPhaseNoSpecialistExec
		activeMutexLabel := strings.Join(lease.ResourceKeys, ",")
		contractID := contract.ID
		_, _ = o.Store.UpdateHarnessReviewStudioMetadata(ctx, sessionID, &phaseNo, &activeMutexLabel, &contractID)
		if strings.EqualFold(policy.AutonomyMode, store.HarnessAutonomyZeroTouchDevLease) {
			if _, _, gErr := o.Store.AutoApproveGrantForZeroTouchLease(
				ctx,
				sessionID,
				specCtx.Node.ID,
				specCtx.Guild.GuildID,
				contract.ID,
				policy.WorkspaceMode,
				lease.LeaseID,
			); gErr != nil {
				// Enforce unbounded-scope rejections fail-closed; ignore missing session rows in sessionless DAG tests.
				if errors.Is(gErr, store.ErrHarnessGrantScopeUnbounded) {
					return o.markNodeBlocked(ctx, specCtx.Node.ID, report, gErr.Error()), gErr
				}
			}
		}
	}

	// Path A: Delegate to Coordinator.TriggerReview when Coordinator is wired and no custom SpecialistExecFn override is set.
	if o.Coordinator != nil && req.SpecialistExecFn == nil && sessionID != "" {
		snap, trigErr := o.Coordinator.TriggerReview(ctx, TriggerReviewInput{
			SessionID:                 sessionID,
			WorktreePath:              wsRoot,
			RequireInitialExec:        true,
			BaseTreeSHA:               baseTreeSHA,
			StudioInjectedPrompt:      specCtx.InjectedPrompt,
			GuildID:                   specCtx.Guild.GuildID,
			DAGNodeID:                 specCtx.Node.ID,
			QualityContractID:         contract.ID,
			VerificationProfile:       policy.VerificationProfile,
			IgnoreGlobs:               policy.IgnoreGlobs,
			AutoPairSidecarExts:       policy.AutoPairSidecarExts,
			ActiveProcessNames:        policy.ActiveProcessNames,
			AcceptanceCriteria:        QualityContractACsFromStore(specCtx.AcceptanceCriteria),
			RequiredEvidenceKinds:     specCtx.RequiredEvidenceKinds,
			LeaseEnvVars:              lease.EnvVars(),
			AllowedMCPServers:         specCtx.AllowedMCPServers,
			ExperiencePromptBlock:     specCtx.ExperiencePromptBlock,
			FallbackCandidates:        req.FallbackCandidates,
			ExcludedProvidersOrModels: req.ExcludedProvidersOrModels,
			InitialExecFn:             req.InitialExecFn,
			AutoFixFn:                 req.AutoFixFn,
			AutoFixFreshSessionFn:     req.AutoFixFreshSessionFn,
			AutoQAFn:                  req.AutoQAFn,
			AutoCTOFn:                 req.AutoCTOFn,
			CheckInteractiveFn:        req.CheckInteractiveFn,
		})
		if trigErr != nil {
			if shouldQuarantineStuckNode(req, policy) && isQuarantinableNodeFailure(ctx, trigErr) {
				latestSnap, _ := o.Store.GetHarnessReviewSnapshot(context.WithoutCancel(ctx), sessionID)
				if latestSnap.State.SessionID == "" {
					latestSnap = snap
				}
				reason := buildQuarantineBlockReason(latestSnap, trigErr, latestSnap.State.ReviewStatus)
				return o.quarantineOrBlockNode(ctx, req, policy, specCtx.Node, specCtx.Guild.GuildID, wsRoot, baseTreeSHA, sessionID, lease, report, reason, trigErr)
			}
			return o.markNodeBlocked(ctx, specCtx.Node.ID, report, trigErr.Error()), trigErr
		}
		if snap.State.ReviewStatus != store.HarnessReviewStatusQAPass {
			reason := buildQuarantineBlockReason(snap, nil, firstNonEmptyStr(snap.State.NeedsYouReason, snap.State.StaleReason, snap.State.ReviewStatus))
			failErr := fmt.Errorf("%w: node %s ended in %s (%s)", ErrStudioDAGBlocked, specCtx.Node.ID, snap.State.ReviewStatus, reason)
			if shouldQuarantineStuckNode(req, policy) && isQuarantinableNodeFailure(ctx, failErr) {
				return o.quarantineOrBlockNode(ctx, req, policy, specCtx.Node, specCtx.Guild.GuildID, wsRoot, baseTreeSHA, sessionID, lease, report, reason, failErr)
			}
			return o.markNodeBlocked(ctx, specCtx.Node.ID, report, reason), failErr
		}
		report.Status = store.HarnessDAGNodeDone
		report.AntimockPassed = true
		report.GuildQAPassed = true
		report.HandoffRevision = snap.State.CurrentRevision
		report.ResolvedDefects = ExtractResolvedDefectsFromSnapshot(sessionID, specCtx.Guild.GuildID, snap)
		handoff := report.HandoffRevision
		emptyReason := ""
		_, _ = o.Store.UpdateHarnessProductionDAGNodeState(ctx, store.UpdateHarnessProductionDAGNodeStateInput{
			NodeID:          specCtx.Node.ID,
			Status:          store.HarnessDAGNodeDone,
			HandoffRevision: &handoff,
			BlockReason:     &emptyReason,
		})
		return report, nil
	}

	// Path B: Direct SpecialistExecFn -> DiffScope (.meta + ignore_globs) -> LINT_TEST -> AntimockGate -> GuildQA loop
	// (with optional CTO Fresh-Session + Auto Fallback Model Switch and Stuck-Node Quarantine).
	maxAttempts := policy.MaxRepairIterations
	if maxAttempts <= 0 {
		maxAttempts = store.HarnessDefaultMaxRepairIterations
	}
	diffOpts := DiffScopeOptions{
		IgnoreGlobs:         policy.IgnoreGlobs,
		AutoPairSidecarExts: policy.AutoPairSidecarExts,
	}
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
	triedExecutors := appendUniqueRoleEndpoint(nil, curExec)
	ctoRetriesUsed := 0
	cleanSessionUsed := false
	skipNextSpecialistExec := false

	failOrQuarantinePathB := func(reason string, cause error) (StudioNodeExecutionReport, error) {
		if shouldQuarantineStuckNode(req, policy) && isQuarantinableNodeFailure(ctx, cause) {
			return o.quarantineOrBlockNode(ctx, req, policy, specCtx.Node, specCtx.Guild.GuildID, wsRoot, baseTreeSHA, sessionID, lease, report, reason, cause)
		}
		return o.markNodeBlocked(ctx, specCtx.Node.ID, report, reason), cause
	}

	tryPathBCTORecovery := func(curRev, failSummary string, failFindings []store.HarnessReviewFinding) (recovered bool, approved bool, diagnosis string) {
		if autoCTOFn == nil || ctoRetriesUsed >= store.HarnessMaxTotalCTORetries {
			return false, false, failSummary
		}
		ctoWatch := ProfileWatchdogConfig(policy.VerificationProfile, WatchdogRoleCTO)
		ctoWatch.ActiveProcessNames = NormalizeActiveProcessNames(policy.ActiveProcessNames)
		ctoWatch.CheckInteractive = req.CheckInteractiveFn

		ctoRes, ctoErr := RunWithRoleWatchdog(ctx, ctoWatch, func(turnCtx context.Context) (CTOResult, error) {
			return autoCTOFn(turnCtx, CTORequest{
				SessionID:            leaseSessionID,
				RunID:                runID,
				Revision:             curRev,
				WorktreePath:         wsRoot,
				QAFailCount:          report.Attempts,
				LastSummary:          failSummary,
				LastFindings:         failFindings,
				RepeatedSameError:    true,
				ConsecutiveSameError: ctoRetriesUsed + 1,
				ExecutorProvider:     curExec.Provider,
				ExecutorModel:        curExec.Model,
				ReviewerProvider:     roles.QAVerifier.Provider,
				ReviewerModel:        roles.QAVerifier.Model,
			})
		}, nil, nil)
		if ctoErr != nil {
			return false, false, fmt.Sprintf("%s | CTO arbitration failed: %v", failSummary, ctoErr)
		}
		switch strings.ToUpper(strings.TrimSpace(ctoRes.Decision)) {
		case CTODecisionApprove:
			return false, true, firstNonEmptyStr(ctoRes.Reason, "CTO approved node")
		case CTODecisionRetryFix:
			directive := firstNonEmptyStr(ctoRes.Reason, "CTO instructed targeted retry")
			if g := strings.TrimSpace(ctoRes.Guidance); g != "" {
				directive += "\n\nCTO Guidance:\n" + g
			}
			if autoFixFreshFn != nil {
				candidates := o.resolveNodeFallbackCandidates(ctx, req, specCtx.Guild, curExec.Provider)
				excluded := o.resolveNodeExcludedEndpoints(req, roles, ctoRes.Provider, ctoRes.Model)
				nextExec, hasFallback := SelectNextFallbackExecutor(curExec, candidates, excluded, triedExecutors)
				canCleanCurrent := !hasFallback && len(candidates) == 0 && !cleanSessionUsed && ctoRetriesUsed == 0 && !isExcludedRoleEndpoint(curExec, excluded)
				if !hasFallback && !canCleanCurrent {
					return false, false, fmt.Sprintf("%s | CTO diagnosis: %s (%s)", failSummary, ErrCTOFallbackExhausted.Error(), firstNonEmptyStr(ctoRes.Reason, "no remaining eligible 4-polar fallback models"))
				}
				targetExec := curExec
				if hasFallback {
					targetExec = nextExec
				} else {
					cleanSessionUsed = true
				}
				ctoRetriesUsed++
				freshErr := autoFixFreshFn(ctx, FreshSessionFixRequest{
					SessionID:                 leaseSessionID,
					ProjectID:                 req.ProjectID,
					WorktreePath:              wsRoot,
					RunID:                     runID,
					GuildID:                   specCtx.Guild.GuildID,
					DAGNodeID:                 specCtx.Node.ID,
					QualityContractID:         contract.ID,
					AllowedScope:              specCtx.Node.AllowedFilesScope,
					AllowedMCPServers:         specCtx.AllowedMCPServers,
					ExperiencePromptBlock:     specCtx.ExperiencePromptBlock,
					LeaseEnvVars:              lease.EnvVars(),
					CurrentProvider:           curExec.Provider,
					CurrentModel:              curExec.Model,
					SelectedFallback:          targetExec,
					HasFallbackSwitch:         hasFallback,
					FallbackCandidates:        candidates,
					ExcludedProvidersOrModels: excluded,
					TriedExecutors:            triedExecutors,
					CTODirective:              directive,
					RepeatedErrorSummary:      failSummary,
					Findings:                  failFindings,
					StagnationStats: store.CTOStagnationStats{
						ConsecutiveSameError: ctoRetriesUsed,
						TotalCTORetries:      ctoRetriesUsed - 1,
						RepeatedSameError:    true,
					},
					Attempt: ctoRetriesUsed,
				})
				triedExecutors = appendUniqueRoleEndpoint(triedExecutors, targetExec)
				if freshErr != nil {
					return false, false, fmt.Sprintf("%s | CTO fresh-session fallback (%s/%s) failed: %v", failSummary, targetExec.Provider, targetExec.Model, freshErr)
				}
				if hasFallback {
					curExec = targetExec
				}
				skipNextSpecialistExec = true
				return true, false, directive
			}
			if ctoRetriesUsed >= store.HarnessMaxCTORetries {
				return false, false, fmt.Sprintf("%s | CTO diagnosis: max CTO retries reached (%s)", failSummary, firstNonEmptyStr(ctoRes.Reason, "exhausted"))
			}
			ctoRetriesUsed++
			return true, false, directive
		default:
			return false, false, fmt.Sprintf("%s | CTO diagnosis: %s", failSummary, firstNonEmptyStr(ctoRes.Reason, "ESCALATE_OWNER"))
		}
	}

	var (
		priorSummary  string
		priorFindings []store.HarnessReviewFinding
		handoffData   map[string]any
	)

	for attempt := 1; attempt <= maxAttempts; attempt++ {
		report.Attempts = attempt
		curRev, _, revErr := ComputeWorktreeRevisionWithOptions(ctx, wsRoot, policy.IgnoreGlobs)
		if revErr != nil {
			return o.markNodeBlocked(ctx, specCtx.Node.ID, report, revErr.Error()), revErr
		}

		var turnArtifacts []EvidenceArtifactInput
		runExecThisTurn := req.SpecialistExecFn != nil && !skipNextSpecialistExec
		skipNextSpecialistExec = false
		if runExecThisTurn {
			execWatch := ProfileWatchdogConfig(policy.VerificationProfile, WatchdogRoleExecutor)
			execWatch.ActiveProcessNames = NormalizeActiveProcessNames(policy.ActiveProcessNames)
			execWatch.CheckInteractive = req.CheckInteractiveFn

			turnOut, execErr := RunWithRoleWatchdog(ctx, execWatch, func(turnCtx context.Context) (SpecialistTurnOutput, error) {
				return req.SpecialistExecFn(turnCtx, SpecialistTurnInvocation{
					Attempt:          attempt,
					IsRepair:         attempt > 1,
					RunID:            runID,
					WorkspaceRoot:    wsRoot,
					BaseRevision:     baseRev,
					CurrentRevision:  curRev,
					Context:          specCtx,
					Lease:            lease,
					LeaseEnvVars:     lease.EnvVars(),
					ExecutorProvider: curExec.Provider,
					ExecutorModel:    curExec.Model,
					PriorSummary:     priorSummary,
					PriorFindings:    priorFindings,
				})
			}, nil, nil)
			if execErr != nil {
				if lease.HasJournalBackup() {
					_ = lease.RestoreJournalBackup()
				}
				recovered, _, diag := tryPathBCTORecovery(curRev, execErr.Error(), priorFindings)
				if recovered {
					maxAttempts++
					priorSummary = diag
					continue
				}
				return failOrQuarantinePathB(diag, execErr)
			}
			turnArtifacts = turnOut.EvidenceArtifacts
			if len(turnOut.HandoffPayload) > 0 {
				handoffData = turnOut.HandoffPayload
			}
		}

		postSnap, revErr := captureWorktreeSnapshotWithOptions(ctx, wsRoot, policy.IgnoreGlobs)
		if revErr != nil {
			return o.markNodeBlocked(ctx, specCtx.Node.ID, report, revErr.Error()), revErr
		}
		verifiedRev := postSnap.Revision
		postTreeSHA := postSnap.TreeSHA

		// 1. Enforce AllowedFilesScope against pre-node tree snapshot (isolating this node's edits even on dirty in-place dev branches).
		if _, scopeErr := EnforceTreeDiffScopeWithOptions(ctx, wsRoot, baseTreeSHA, postTreeSHA, specCtx.Node.AllowedFilesScope, diffOpts); scopeErr != nil {
			scopeFinding := []store.HarnessReviewFinding{{
				ID:          "SCOPE_VIOLATION",
				GuildID:     specCtx.Guild.GuildID,
				Severity:    "HIGH",
				Title:       "Worktree changes outside guild AllowedFilesScope",
				Description: scopeErr.Error(),
				Suggestion:  "Revert out-of-scope edits and keep all writes within " + specCtx.Node.AllowedFilesScope,
			}}
			if attempt >= maxAttempts {
				recovered, _, diag := tryPathBCTORecovery(verifiedRev, scopeErr.Error(), scopeFinding)
				if recovered {
					maxAttempts++
					priorSummary = diag
					priorFindings = scopeFinding
					continue
				}
				return failOrQuarantinePathB(diag, scopeErr)
			}
			priorSummary = scopeErr.Error()
			priorFindings = scopeFinding
			continue
		}

		// Register any multimodal evidence artifacts returned by the Specialist turn on verifiedRev.
		for _, rawArt := range turnArtifacts {
			regArt, regErr := o.registerNodeEvidenceArtifact(ctx, req.ProjectID, leaseSessionID, runID, specCtx.Guild.GuildID, verifiedRev, wsRoot, rawArt)
			if regErr == nil {
				report.RegisteredArts = append(report.RegisteredArts, regArt)
			}
		}

		// 2. Run LINT_TEST (producing any XML/JSON test reports inspected by AntimockGate).
		if strings.TrimSpace(req.LintCmd) != "" || strings.TrimSpace(req.TestCmd) != "" || req.RunLintFn != nil {
			var lintRes LintTestResult
			var lintErr error
			lintTimeout := req.LintTimeout
			if lintTimeout <= 0 {
				lintTimeout = 5 * time.Minute
			}
			if req.RunLintFn != nil {
				lintRes, lintErr = req.RunLintFn(ctx, wsRoot, req.LintCmd, req.TestCmd, lease.EnvVars(), lintTimeout)
			} else {
				lintRes, lintErr = RunLintTestWithEnv(ctx, wsRoot, req.LintCmd, req.TestCmd, lease.EnvVars(), lintTimeout, nil)
			}
			if lintErr != nil {
				return failOrQuarantinePathB(lintErr.Error(), lintErr)
			}
			if !lintRes.Passed {
				summary := firstNonEmptyStr(strings.TrimSpace(lintRes.Output), "LINT_TEST failed")
				lintFinding := []store.HarnessReviewFinding{{
					ID:          "LINT_TEST_FAIL",
					GuildID:     specCtx.Guild.GuildID,
					Severity:    "HIGH",
					Title:       "LINT_TEST failed",
					Description: truncateLine(summary, 280),
					Suggestion:  "Fix compiler/linter/test errors cleanly without skipping or deleting tests.",
				}}
				if attempt >= maxAttempts {
					recovered, _, diag := tryPathBCTORecovery(verifiedRev, summary, lintFinding)
					if recovered {
						maxAttempts++
						priorSummary = diag
						priorFindings = lintFinding
						continue
					}
					return failOrQuarantinePathB(diag, fmt.Errorf("%w: LINT_TEST failed on node %s: %s", ErrStudioDAGBlocked, specCtx.Node.ID, diag))
				}
				priorSummary = summary
				priorFindings = lintFinding
				continue
			}
		}

		// 3. Run AntimockGate (deterministic machine gate after LINT_TEST and BEFORE GuildQA!).
		storedArts, _ := o.Store.ListHarnessEvidenceArtifactsForSession(ctx, leaseSessionID, verifiedRev)
		mergedEvidence := mergeEvidenceArtifactInputs(EvidenceArtifactInputsFromStore(storedArts), turnArtifacts)
		antimockRes, amErr := runAntimock(ctx, AntimockInput{
			WorktreePath:            wsRoot,
			BaseRevision:            baseTreeSHA,
			TargetTreeSHA:           postTreeSHA,
			CurrentRevision:         verifiedRev,
			AllowedScope:            specCtx.Node.AllowedFilesScope,
			IgnoreGlobs:             policy.IgnoreGlobs,
			AutoPairSidecarExts:     policy.AutoPairSidecarExts,
			GuildID:                 specCtx.Guild.GuildID,
			AcceptanceCriteria:      QualityContractACsFromStore(specCtx.AcceptanceCriteria),
			RequiredEvidenceKinds:   specCtx.RequiredEvidenceKinds,
			EvidenceArtifacts:       mergedEvidence,
			EnforceArtifactRevision: true,
		})
		if amErr != nil {
			return failOrQuarantinePathB(amErr.Error(), amErr)
		}
		if !antimockRes.Passed {
			for i := range antimockRes.Findings {
				antimockRes.Findings[i].GuildID = specCtx.Guild.GuildID
			}
			if attempt >= maxAttempts {
				recovered, _, diag := tryPathBCTORecovery(verifiedRev, antimockRes.Summary, antimockRes.Findings)
				if recovered {
					maxAttempts++
					priorSummary = diag
					priorFindings = antimockRes.Findings
					continue
				}
				return failOrQuarantinePathB(diag, fmt.Errorf("%w: %s", ErrAntimockRejected, diag))
			}
			for _, f := range antimockRes.Findings {
				report.ResolvedDefects = append(report.ResolvedDefects, ResolvedDefectInput{
					GuildID:         specCtx.Guild.GuildID,
					SourceSessionID: leaseSessionID,
					SourceRoundID:   fmt.Sprintf("%s:ANTIMOCK:%d", specCtx.Node.ID, attempt),
					Finding:         f,
				})
			}
			priorSummary = antimockRes.Summary
			priorFindings = antimockRes.Findings
			continue
		}
		report.AntimockPassed = true

		// 4. Run GuildQA (read-only QA_VERIFIER wrapped in profile-aware watchdog).
		if req.GuildQAFn != nil {
			qaWatch := ProfileWatchdogConfig(policy.VerificationProfile, WatchdogRoleQA)
			qaWatch.ActiveProcessNames = NormalizeActiveProcessNames(policy.ActiveProcessNames)
			qaWatch.CheckInteractive = req.CheckInteractiveFn

			qaRes, qaErr := RunWithRoleWatchdog(ctx, qaWatch, func(turnCtx context.Context) (QAResult, error) {
				return req.GuildQAFn(turnCtx, GuildQAInvocation{
					ProjectID:         req.ProjectID,
					BatchID:           req.BatchID,
					Node:              specCtx.Node,
					Guild:             specCtx.Guild,
					RunID:             runID,
					RoundNo:           attempt,
					WorkspaceRoot:     wsRoot,
					Revision:          verifiedRev,
					Contract:          contract,
					EvidenceArtifacts: storedArts,
					ReviewerProvider:  roles.QAVerifier.Provider,
					ReviewerModel:     roles.QAVerifier.Model,
				})
			}, nil, nil)
			if qaErr != nil {
				return failOrQuarantinePathB(qaErr.Error(), qaErr)
			}
			if normalizeQAStatus(qaRes.Status) != store.HarnessRoundStatusPass {
				for i := range qaRes.Findings {
					if qaRes.Findings[i].GuildID == "" {
						qaRes.Findings[i].GuildID = specCtx.Guild.GuildID
					}
				}
				if attempt >= maxAttempts {
					reason := firstNonEmptyStr(qaRes.Summary, "GuildQA rejected node")
					recovered, approved, diag := tryPathBCTORecovery(verifiedRev, reason, qaRes.Findings)
					if approved {
						// CTO approved TIER_A advisory after reviewing findings.
						goto markNodeDonePathB
					}
					if recovered {
						for _, f := range qaRes.Findings {
							report.ResolvedDefects = append(report.ResolvedDefects, ResolvedDefectInput{
								GuildID:         specCtx.Guild.GuildID,
								SourceSessionID: leaseSessionID,
								SourceRoundID:   fmt.Sprintf("%s:QA:%d", specCtx.Node.ID, attempt),
								Finding:         f,
							})
						}
						maxAttempts++
						priorSummary = diag
						priorFindings = qaRes.Findings
						continue
					}
					return failOrQuarantinePathB(diag, fmt.Errorf("%w: GuildQA failed on node %s: %s", ErrStudioDAGBlocked, specCtx.Node.ID, diag))
				}
				for _, f := range qaRes.Findings {
					report.ResolvedDefects = append(report.ResolvedDefects, ResolvedDefectInput{
						GuildID:         specCtx.Guild.GuildID,
						SourceSessionID: leaseSessionID,
						SourceRoundID:   fmt.Sprintf("%s:QA:%d", specCtx.Node.ID, attempt),
						Finding:         f,
					})
				}
				priorSummary = qaRes.Summary
				priorFindings = qaRes.Findings
				continue
			}
		}

	markNodeDonePathB:
		report.GuildQAPassed = true
		report.Status = store.HarnessDAGNodeDone
		report.HandoffRevision = verifiedRev
		emptyReason := ""
		if _, err := o.Store.UpdateHarnessProductionDAGNodeState(ctx, store.UpdateHarnessProductionDAGNodeStateInput{
			NodeID:          specCtx.Node.ID,
			SessionID:       sidPtr,
			Status:          store.HarnessDAGNodeDone,
			HandoffRevision: &verifiedRev,
			HandoffPayload:  handoffData,
			BlockReason:     &emptyReason,
		}); err != nil {
			return report, err
		}
		return report, nil
	}

	return failOrQuarantinePathB("max repair iterations exceeded", ErrStudioDAGBlocked)
}

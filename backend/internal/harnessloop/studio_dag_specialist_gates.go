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

// executeSpecialistNodePathA is the usual way to do a task that has a worker session: the Coordinator lets the worker work,
// checks and repairs, and asks the independent reviewer. Its answer decides what becomes of the work in the folder:
//   - accepted: the work stays and the task is done;
//   - stopped before a verdict: the task waits for the next start;
//   - rejected: when the run undoes rejected tasks, the task's files are taken back;
//   - anything else: the files stay and the task is blocked. That is so in a run without undo, while another review is at
//     work, when the worker reports that it cannot go on, and when protected test files were changed.
//
// A task that was undone before goes to its worker with the names of the files that were taken back.
func (o *StudioDAGOrchestrator) executeSpecialistNodePathA(
	ctx context.Context,
	req StudioDAGRunRequest,
	policy store.HarnessProjectPolicy,
	activePack *packs.DomainPack,
	contract store.HarnessQualityContract,
	specCtx StudioSpecialistContext,
	sessionID domain.SessionID,
	wsRoot string,
	baseTreeSHA string,
	lease *ActiveWorkspaceLease,
	task *folderTask,
	report StudioNodeExecutionReport,
) (StudioNodeExecutionReport, error) {
	packID := req.PackID
	if packID == "" && activePack != nil {
		packID = activePack.ID
	}
	trigger := TriggerReviewInput{
		SessionID: sessionID, BatchID: req.BatchID, PackID: packID, WorktreePath: wsRoot,
		RequireInitialExec: true, BaseTreeSHA: baseTreeSHA, StudioInjectedPrompt: specCtx.InjectedPrompt,
		GuildID: specCtx.Guild.GuildID, DAGNodeID: specCtx.Node.ID, QualityContractID: contract.ID,
		VerificationProfile: policy.VerificationProfile, IgnoreGlobs: policy.IgnoreGlobs,
		AutoPairSidecarExts: policy.AutoPairSidecarExts, ActiveProcessNames: policy.ActiveProcessNames,
		ProtectedVerificationGlobs:   req.ProtectedVerificationGlobs,
		HoldoutVerificationDir:       firstNonEmptyStr(req.HoldoutVerificationDir, policy.HoldoutVerificationDir),
		HoldoutVerificationCmd:       firstNonEmptyStr(req.HoldoutVerificationCmd, policy.HoldoutVerificationCmd),
		MaxFilesPerNode:              firstNonZeroInt(req.MaxFilesPerNode, policy.MaxFilesPerNode),
		MaxDiffLines:                 firstNonZeroInt(req.MaxDiffLines, policy.MaxDiffLines),
		SliceEnforcement:             firstNonEmptyStr(req.SliceEnforcement, policy.SliceEnforcement),
		EnforceTrustedProducerLayer2: req.EnforceTrustedProducerLayer2,
		TrustedProducerEvidenceKinds: req.TrustedProducerEvidenceKinds,
		AcceptanceCriteria:           QualityContractACsFromStore(specCtx.AcceptanceCriteria),
		RequiredEvidenceKinds:        specCtx.RequiredEvidenceKinds,
		LeaseEnvVars:                 lease.EnvVars(), AllowedMCPServers: specCtx.AllowedMCPServers,
		ExperiencePromptBlock: specCtx.ExperiencePromptBlock, FallbackCandidates: req.FallbackCandidates,
		ExcludedProvidersOrModels: req.ExcludedProvidersOrModels, ShouldStopFn: req.ShouldStopFn,
		InitialExecFn: req.InitialExecFn, AutoFixFn: req.AutoFixFn, AutoFixFreshSessionFn: req.AutoFixFreshSessionFn,
		AutoQAFn: req.AutoQAFn, AutoCTOFn: req.AutoCTOFn, CheckInteractiveFn: req.CheckInteractiveFn,
		UndoneAttempt: o.undoneAttemptOf(ctx, task), WorkerWaits: req.joinOwnTurn,
	}
	if req.LintCmd != "" || req.TestCmd != "" {
		trigger.batchCommands = &ResolvedProjectHarnessCommands{LintCmd: req.LintCmd, TestCmd: req.TestCmd}
	}
	if asked := req.reviewStart; asked != nil {
		trigger.ExecutorProvider, trigger.ExecutorModel = asked.ExecutorProvider, asked.ExecutorModel
		trigger.ReviewerProvider, trigger.ReviewerModel = asked.ReviewerProvider, asked.ReviewerModel
	}
	if req.quick {
		// The gates are the same ones. A chosen session brings its own prompt and Grant, and shows no more evidence than they ask for.
		trigger.StudioInjectedPrompt, trigger.ExperiencePromptBlock, trigger.AllowedMCPServers = "", "", nil
		trigger.AcceptanceCriteria, trigger.RequiredEvidenceKinds = nil, nil
	}
	snap, trigErr := o.Coordinator.TriggerReview(ctx, trigger)
	if errors.Is(trigErr, ErrCutoffReached) {
		return o.markNodePending(ctx, specCtx.Node.ID, report), trigErr
	}
	if trigErr != nil {
		if shouldQuarantineStuckNode(req, policy) && isQuarantinableNodeFailure(ctx, trigErr) {
			latestSnap, _ := o.Store.GetHarnessReviewSnapshot(context.WithoutCancel(ctx), sessionID)
			if latestSnap.State.SessionID == "" {
				latestSnap = snap
			}
			reason := buildQuarantineBlockReason(latestSnap, trigErr, latestSnap.State.ReviewStatus)
			return o.quarantineOrBlockNode(ctx, req, policy, specCtx.Node, specCtx.Guild.GuildID, wsRoot, sessionID, task, report, reason, trigErr)
		}
		return o.markNodeBlocked(ctx, specCtx.Node.ID, report, trigErr.Error()), trigErr
	}
	if snap.State.ReviewStatus == ReviewStatusBlockedWithEvidence {
		reason := firstNonEmptyStr(snap.State.NeedsYouReason, ReviewStatusBlockedWithEvidence)
		if len(snap.Rounds) > 0 && strings.TrimSpace(snap.Rounds[len(snap.Rounds)-1].Summary) != "" {
			reason = strings.TrimSpace(snap.Rounds[len(snap.Rounds)-1].Summary)
		}
		return o.markNodeBlockedWithEvidence(ctx, specCtx.Node.ID, report, reason), nil
	}
	if snap.State.ReviewStatus != store.HarnessReviewStatusQAPass {
		reason := buildQuarantineBlockReason(snap, nil, firstNonEmptyStr(snap.State.NeedsYouReason, snap.State.StaleReason, snap.State.ReviewStatus))
		failErr := fmt.Errorf("%w: node %s ended in %s (%s)", ErrStudioDAGBlocked, specCtx.Node.ID, snap.State.ReviewStatus, reason)
		// WARNING: The review card stores text, so the original setup error no
		// longer wraps its Go sentinel. An owner refusal must keep worker files.
		ownerReason := snap.State.NeedsYouReason
		if strings.HasSuffix(ownerReason, "· Xử lý: "+BlockerActorOwner) &&
			(strings.Contains(ownerReason, ErrCommandShellMismatch.Error()) || strings.Contains(ownerReason, ErrCommandShellUnavailable.Error()) || isEvidenceSetupError(errors.New(ownerReason))) {
			return o.markNodeBlocked(ctx, specCtx.Node.ID, report, reason), failErr
		}
		if strings.Contains(snap.State.NeedsYouReason, AntimockCodeProtectedVerificationModified) {
			return o.markNodeBlocked(ctx, specCtx.Node.ID, report, reason), fmt.Errorf("%w: %s", ErrProtectedVerificationTampered, reason)
		}
		if shouldQuarantineStuckNode(req, policy) && isQuarantinableNodeFailure(ctx, failErr) {
			return o.quarantineOrBlockNode(ctx, req, policy, specCtx.Node, specCtx.Guild.GuildID, wsRoot, sessionID, task, report, reason, failErr)
		}
		return o.markNodeBlocked(ctx, specCtx.Node.ID, report, reason), failErr
	}
	report.HandoffRevision = snap.State.CurrentRevision
	if checker, ok := o.Store.(HandoffStore); ok {
		checked, hErr := VerifyWorktreeHandoff(ctx, checker, wsRoot, sessionID, policy.IgnoreGlobs)
		if hErr != nil {
			return o.markNodeBlocked(ctx, specCtx.Node.ID, report, hErr.Error()), hErr
		}
		report.HandoffRevision = checked
	}
	task.accept(ctx)
	report.Status, report.AntimockPassed, report.GuildQAPassed = store.HarnessDAGNodeDone, true, true
	report.ResolvedDefects = ExtractResolvedDefectsFromSnapshot(sessionID, specCtx.Guild.GuildID, snap)
	handoff, emptyReason := report.HandoffRevision, ""
	_, _ = o.Store.UpdateHarnessProductionDAGNodeState(ctx, store.UpdateHarnessProductionDAGNodeStateInput{
		NodeID: specCtx.Node.ID, Status: store.HarnessDAGNodeDone, HandoffRevision: &handoff, BlockReason: &emptyReason,
	})
	return report, nil
}

func (o *StudioDAGOrchestrator) checkSpecialistProtectedPaths(
	ctx context.Context,
	req StudioDAGRunRequest,
	policy store.HarnessProjectPolicy,
	specCtx StudioSpecialistContext,
	sessionID domain.SessionID,
	runID, wsRoot, baseTreeSHA, postTreeSHA, verifiedRev string,
	effectiveProtectedGlobs []string,
	allowProjectVerificationWrite bool,
) (string, error) {
	safeIgnore := filterIgnoreGlobsExcludingProtected(policy.IgnoreGlobs, packs.SystemProtectedVerificationGlobs(), effectiveProtectedGlobs)
	changedFiles, _ := listTreeChangedFiles(ctx, wsRoot, baseTreeSHA, postTreeSHA, safeIgnore)
	sysViol, projViol := CheckProtectedVerificationPaths(changedFiles, packs.SystemProtectedVerificationGlobs(), effectiveProtectedGlobs, allowProjectVerificationWrite)
	if len(sysViol) > 0 || len(projViol) > 0 {
		allViol := mergeSortedUniqueStrings(sysViol, projViol)
		reason := formatProtectedVerificationBlocker(sysViol, projViol)
		recordBatchTrace(ctx, o.Store, store.AppendHarnessBatchTraceInput{
			ProjectID: req.ProjectID, BatchID: req.BatchID, NodeID: specCtx.Node.ID,
			SessionID: sessionID, RunID: runID, PhaseNo: specCtx.Node.PhaseNo,
			StepKind: TraceStepProtectedPathGate, Status: TraceStatusFail, ActorRole: "HARNESS_RUNNER",
			Revision: verifiedRev, Payload: map[string]any{
				"code": AntimockCodeProtectedVerificationModified, "systemViolations": sysViol, "projectViolations": projViol,
			},
		})
		if sessionID != "" {
			if revSt, ok := o.Store.(ReviewStore); ok {
				_, _ = revSt.MarkNeedsYou(context.WithoutCancel(ctx), sessionID, reason, allViol)
			}
		}
		return reason, fmt.Errorf("%w: %s (%s)", ErrProtectedVerificationTampered, AntimockCodeProtectedVerificationModified, strings.Join(allViol, ", "))
	}
	recordBatchTrace(ctx, o.Store, store.AppendHarnessBatchTraceInput{
		ProjectID: req.ProjectID, BatchID: req.BatchID, NodeID: specCtx.Node.ID,
		SessionID: sessionID, RunID: runID, PhaseNo: specCtx.Node.PhaseNo,
		StepKind: TraceStepProtectedPathGate, Status: TraceStatusPass, ActorRole: "HARNESS_RUNNER", Revision: verifiedRev,
	})
	return "", nil
}

func (o *StudioDAGOrchestrator) checkSpecialistSliceLimits(
	ctx context.Context,
	req StudioDAGRunRequest,
	policy store.HarnessProjectPolicy,
	specCtx StudioSpecialistContext,
	sessionID domain.SessionID,
	runID, wsRoot, baseTreeSHA, postTreeSHA, verifiedRev string,
) error {
	maxFiles := firstNonZeroInt(req.MaxFilesPerNode, policy.MaxFilesPerNode)
	maxLines := firstNonZeroInt(req.MaxDiffLines, policy.MaxDiffLines)
	if maxFiles <= 0 && maxLines <= 0 {
		return nil
	}
	sliceMode := firstNonEmptyStr(req.SliceEnforcement, policy.SliceEnforcement)
	sliceRes, sliceErr := EvaluateWorktreeSliceLimits(ctx, wsRoot, baseTreeSHA, postTreeSHA, policy.IgnoreGlobs, policy.AutoPairSidecarExts, maxFiles, maxLines, sliceMode)
	sStatus := TraceStatusPass
	if sliceErr != nil {
		sStatus = TraceStatusFail
	} else if sliceRes.Exceeded {
		sStatus = TraceStatusWarn
	}
	recordBatchTrace(ctx, o.Store, store.AppendHarnessBatchTraceInput{
		ProjectID: req.ProjectID, BatchID: req.BatchID, NodeID: specCtx.Node.ID,
		SessionID: sessionID, RunID: runID, PhaseNo: specCtx.Node.PhaseNo,
		StepKind: TraceStepSliceLimitGate, Status: sStatus, ActorRole: "HARNESS_RUNNER", Revision: verifiedRev,
		Payload: map[string]any{"filesChanged": sliceRes.FilesChanged, "diffLines": sliceRes.DiffLines, "exceeded": sliceRes.Exceeded, "enforcement": sliceRes.Enforcement},
	})
	return sliceErr
}

// runSpecialistLintAndHoldout checks the specialist's files and then the
// separate owner suite with the same interpreter as the review loop.
func (o *StudioDAGOrchestrator) runSpecialistLintAndHoldout(
	ctx context.Context,
	req StudioDAGRunRequest,
	policy store.HarnessProjectPolicy,
	specCtx StudioSpecialistContext,
	leaseSessionID domain.SessionID,
	runID, wsRoot, verifiedRev string,
	lease *ActiveWorkspaceLease,
	report *StudioNodeExecutionReport,
) (LintTestResult, bool, error) {
	if strings.TrimSpace(req.LintCmd) == "" && strings.TrimSpace(req.TestCmd) == "" && req.RunLintFn == nil {
		return LintTestResult{Passed: true}, false, nil
	}
	lintTimeout := req.LintTimeout
	if lintTimeout <= 0 {
		lintTimeout = 5 * time.Minute
	}
	verifyEnv, releaseEnv, envErr := ProjectVerificationEnv(ctx, o.Store, req.ProjectID, lease.EnvVars())
	defer releaseEnv()
	if envErr != nil {
		return LintTestResult{}, false, envErr
	}
	var lintRes LintTestResult
	var lintErr error
	if req.RunLintFn != nil {
		lintRes, lintErr = req.RunLintFn(ctx, wsRoot, req.LintCmd, req.TestCmd, verifyEnv, lintTimeout)
	} else {
		lintRes, lintErr = RunLintTestWithShell(ctx, wsRoot, specCtx.commandShell, req.LintCmd, req.TestCmd, verifyEnv, lintTimeout, nil)
	}
	if lintErr != nil {
		return lintRes, false, lintErr
	}
	holdoutDir := firstNonEmptyStr(req.HoldoutVerificationDir, policy.HoldoutVerificationDir)
	holdoutCmd := firstNonEmptyStr(req.HoldoutVerificationCmd, policy.HoldoutVerificationCmd)
	if lintRes.Passed && holdoutDir != "" && holdoutCmd != "" {
		hRes, hErr := RunHoldoutVerificationWithShell(ctx, holdoutDir, specCtx.commandShell, holdoutCmd, req.WorkspaceRoot, wsRoot, verifiedRev, verifyEnv, lintTimeout)
		if hErr != nil {
			return lintRes, true, hErr
		}
		for _, hArt := range hRes.EvidenceArtifacts {
			if regArt, regErr := o.registerNodeEvidenceArtifact(ctx, req.ProjectID, leaseSessionID, runID, specCtx.Guild.GuildID, verifiedRev, wsRoot, hArt); regErr == nil {
				report.RegisteredArts = append(report.RegisteredArts, regArt)
			}
		}
		if !hRes.Passed {
			lintRes.Passed, lintRes.Output = false, hRes.Summary
		}
	}
	return lintRes, false, nil
}

func firstNonZeroInt(vals ...int) int {
	for _, v := range vals {
		if v > 0 {
			return v
		}
	}
	return 0
}

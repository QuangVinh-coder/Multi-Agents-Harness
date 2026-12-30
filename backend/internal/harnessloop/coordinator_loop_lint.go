package harnessloop

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/packs"
	"github.com/aoagents/agent-orchestrator/backend/internal/processalive"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// runInitialExecPhase gives the worker its turn before anything is checked. willRunInitialExec says whether a turn is due; an
// integration task has the accepted work of the others merged in first, also when no turn is due.
//
// True means that the review ends here with the returned snapshot and error: the merge or the turn failed, the run was
// stopped, or the worker reported that it is blocked. False means: go on to the checks.
//
// The worker is told about an undone earlier attempt only when it really gets a turn. A restored task goes to the checks
// without one, because its files are in the folder again and the notice would be false.
func (c *Coordinator) runInitialExecPhase(ctx context.Context, st *triggerLoopState, willRunInitialExec bool) (bool, store.HarnessReviewSnapshot, error) {
	// The batch that asked for this review, not studioCtx.BatchID: that may be the finished one of the session's node.
	workspaceLeases.tie(leaseHolder{domain.ProjectID(st.projectID), st.sid}, st.runID, strings.TrimSpace(st.in.BatchID))
	execReq := InitialExecRequest{
		SessionID: st.sid, ProjectID: domain.ProjectID(st.projectID), RunID: st.runID,
		WorktreePath: st.worktreePath, Scope: st.grant.Scope, BaseRevision: st.grant.BaseRevision,
		GuildID: st.studioCtx.GuildID, DAGNodeID: st.studioCtx.DAGNodeID, QualityContractID: st.studioCtx.QualityContractID,
		AllowedMCPServers: st.studioCtx.AllowedMCPServers, RequiredEvidenceKinds: st.studioCtx.RequiredEvidenceKinds,
		ExperiencePromptBlock: st.studioCtx.ExperiencePromptBlock, StudioInjectedPrompt: st.studioCtx.StudioInjectedPrompt,
		LeaseEnvVars: st.studioCtx.LeaseEnvVars, ExecutorProvider: st.execProvider, ExecutorModel: st.execModel, ExecutorEffort: st.execEffort,
		ShouldStop: st.in.ShouldStopFn,
	}
	if willRunInitialExec {
		execReq.UndoneAttempt = st.in.UndoneAttempt
	}
	if !willRunInitialExec {
		return false, store.HarnessReviewSnapshot{}, nil
	}
	initialExecFn := st.in.InitialExecFn
	if initialExecFn == nil {
		initialExecFn = c.DefaultInitialExecFn
	}
	if initialExecFn == nil {
		_ = c.leaveEarly(ctx, st.exitAt(BlockerStepInit, ""))
		return true, store.HarnessReviewSnapshot{}, errors.New("initial executor function is not configured")
	}
	execStart := time.Now()
	if _, initErr := retryTransient(ctx, c.retryBackoff(), st.in.ShouldStopFn, func() (struct{}, error) {
		return struct{}{}, initialExecFn(ctx, execReq)
	}); initErr != nil {
		if errors.Is(initErr, ErrCutoffReached) {
			updatedSnap, _ := c.leaveEarlyWithSnapshot(ctx, st.exitAt(BlockerStepInit, ""))
			return true, updatedSnap, ErrCutoffReached
		}
		actor, nextCond := BlockerActorExecutor, "Check Executor session/runtime and resume"
		if isOwnerConfigOrPermissionError(initErr) {
			actor, nextCond = BlockerActorOwner, "Fix missing project config, Grant, or adapter permission and resume"
		}
		reason := FormatStructuredBlocker(BlockerStepInit, fmt.Sprintf("Initial Executor turn failed: %v", initErr), nextCond, actor)
		outSnap, outErr := c.leaveEarlyWithSnapshot(ctx, st.exitAt(BlockerStepInit, reason))
		return true, outSnap, outErr
	}
	if postSnap, psErr := c.Store.GetHarnessReviewSnapshot(context.WithoutCancel(ctx), st.sid); psErr == nil &&
		(postSnap.State.ReviewStatus == store.HarnessReviewStatusNeedsYou || postSnap.State.ReviewStatus == ReviewStatusBlockedWithEvidence) {
		outSnap, outErr := c.leaveEarlyWithSnapshot(ctx, st.exitAfterWorkersReport(BlockerStepInit))
		return true, outSnap, outErr
	}
	postInitSnap, postRevErr := captureWorktreeSnapshotWithOptions(ctx, st.worktreePath, st.studioCtx.IgnoreGlobs)
	if postRevErr != nil {
		_ = c.leaveEarly(ctx, st.exitAt(BlockerStepInit, ""))
		return true, store.HarnessReviewSnapshot{}, postRevErr
	}
	st.revTreeSHAs[postInitSnap.Revision] = postInitSnap.TreeSHA
	recordBatchTrace(ctx, c.Store, store.AppendHarnessBatchTraceInput{
		ProjectID: domain.ProjectID(st.projectID), BatchID: st.studioCtx.BatchID, NodeID: st.studioCtx.DAGNodeID,
		SessionID: st.sid, RunID: st.runID, PhaseNo: st.studioCtx.CurrentPhase,
		StepKind: TraceStepExecutorTurn, Status: TraceStatusPass, ActorRole: "EXECUTOR",
		Provider: st.execProvider, Model: st.execModel, Revision: postInitSnap.Revision,
		DurationMs: time.Since(execStart).Milliseconds(),
	})
	if markErr := c.Store.MarkHarnessInitialExecDone(ctx, st.sid, postInitSnap.Revision); markErr != nil {
		_ = c.leaveEarly(ctx, st.exitAt(BlockerStepInit, ""))
		return true, store.HarnessReviewSnapshot{}, markErr
	}
	if st.in.ShouldStopFn != nil && st.in.ShouldStopFn() {
		updatedSnap, _ := c.leaveEarlyWithSnapshot(ctx, st.exitAt(BlockerStepInit, ""))
		return true, updatedSnap, ErrCutoffReached
	}
	return false, store.HarnessReviewSnapshot{}, nil
}

// runLintPhase runs the project and holdout checks in the active pack's shell.
// A configuration error needs the owner, while a failed check may need a repair.
func (c *Coordinator) runLintPhase(ctx context.Context, st *triggerLoopState) (done bool, rev string, lintRes LintTestResult, outSnap store.HarnessReviewSnapshot, err error) {
	// Verification commands get the project's own variables as well. They stay out of
	// LeaseEnvVars, which is printed into agent prompts.
	verifyEnv, releaseEnv, envErr := ProjectVerificationEnv(ctx, c.Store, domain.ProjectID(st.projectID), st.studioCtx.LeaseEnvVars)
	defer releaseEnv()
	for {
		snap, sErr := c.Store.GetHarnessReviewSnapshot(ctx, st.sid)
		if sErr != nil {
			_ = c.leaveEarly(ctx, st.exitAt(BlockerStepLint, ""))
			return true, "", LintTestResult{}, store.HarnessReviewSnapshot{}, sErr
		}
		if snap.State.LintAttempts >= store.HarnessMaxLintAttempts && (st.lintCmd != "" || st.testCmd != "") {
			_, _ = c.Store.ReleaseStaleHarnessRun(context.WithoutCancel(ctx), st.sid, st.runID)
			oSnap, oErr := c.Store.GetHarnessReviewSnapshot(ctx, st.sid)
			return true, "", LintTestResult{}, oSnap, oErr
		}

		lintSnap, revErr := captureWorktreeSnapshotWithOptions(ctx, st.worktreePath, st.studioCtx.IgnoreGlobs)
		if revErr != nil {
			_ = c.leaveEarly(ctx, st.exitAt(BlockerStepLint, ""))
			return true, "", LintTestResult{}, store.HarnessReviewSnapshot{}, revErr
		}
		rev = lintSnap.Revision
		st.revTreeSHAs[rev] = lintSnap.TreeSHA

		if !st.stageAcquired {
			if st.in.ShouldStopFn != nil && st.in.ShouldStopFn() {
				uSnap, _ := c.leaveEarlyWithSnapshot(ctx, st.exitAt(BlockerStepLint, ""))
				return true, "", LintTestResult{}, uSnap, ErrCutoffReached
			}
			if blocked, bSnap, bErr := c.enforceProtectedVerificationGate(ctx, st.sid, st.projectID, st.runID, st.worktreePath, st.hasGrant, st.grant, st.studioCtx, st.execProvider, st.execModel); blocked {
				return true, "", LintTestResult{}, bSnap, bErr
			}
			if _, handled, bSnap, bErr := c.enforceScopeWithAutoFix(ctx, st.sid, st.projectID, st.runID, st.worktreePath, st.hasGrant, st.grant, st.studioCtx, st.autoFixFn, &st.scopeCleanupUsed, st.in.ShouldStopFn, st.execProvider, st.execModel, st.execEffort); handled {
				return true, "", LintTestResult{}, bSnap, bErr
			}
			lintSnap, revErr = captureWorktreeSnapshotWithOptions(ctx, st.worktreePath, st.studioCtx.IgnoreGlobs)
			if revErr != nil {
				_ = c.leaveEarly(ctx, st.exitAt(BlockerStepLint, ""))
				return true, "", LintTestResult{}, store.HarnessReviewSnapshot{}, revErr
			}
			rev = lintSnap.Revision
			st.revTreeSHAs[rev] = lintSnap.TreeSHA
			if blocked, bSnap, bErr := c.enforceSliceLimitsGate(ctx, st.sid, st.projectID, st.runID, st.worktreePath, st.hasGrant, st.grant, st.studioCtx, lintSnap.TreeSHA); blocked {
				return true, "", LintTestResult{}, bSnap, bErr
			}
			trInput := store.TransitionHarnessStageInput{
				SessionID: st.sid, RunID: st.runID, NextStage: store.HarnessStageLint,
				NextGuildID: st.studioCtx.GuildID, NewRevision: rev,
			}
			if st.fromInit {
				trInput.PreviousRoundStatus = store.HarnessRoundStatusPass
				trInput.PreviousRoundSummary = "initial executor turn completed"
				st.fromInit = false
			}
			if _, trErr := c.Store.TransitionHarnessStage(ctx, trInput); trErr != nil {
				_ = c.leaveEarly(ctx, st.exitAt(BlockerStepLint, ""))
				return true, "", LintTestResult{}, store.HarnessReviewSnapshot{}, trErr
			}
		}
		st.stageAcquired = false

		var runErr error
		lintStart := time.Now()
		onLintPID := func(pid int) {
			startedAt, ok := processalive.StartTime(pid)
			if !ok {
				startedAt = time.Now().UTC()
			}
			_ = c.Store.UpdateActiveHarnessPID(ctx, st.sid, st.runID, pid, startedAt)
		}
		if envErr != nil {
			runErr = envErr
		} else if st.runLint != nil {
			lintRes, runErr = st.runLint(ctx, st.worktreePath, st.lintCmd, st.testCmd, st.timeout, onLintPID)
		} else {
			lintRes, runErr = RunLintTestWithShell(ctx, st.worktreePath, st.studioCtx.CommandShell, st.lintCmd, st.testCmd, verifyEnv, st.timeout, onLintPID)
		}
		if isCommandShellError(runErr) {
			reason := FormatStructuredBlocker(BlockerStepLint, runErr.Error(), "Correct the pack shell and retry", BlockerActorOwner)
			blocked, leaveError := c.leaveEarlyWithSnapshot(ctx, st.exitAt(BlockerStepLint, reason))
			return true, "", LintTestResult{}, blocked, leaveError
		}
		if runErr != nil {
			reason := FormatStructuredBlocker(BlockerStepLint, fmt.Sprintf("The check commands could not run: %v", runErr), "Start the task again when its worker has ended", BlockerActorOwner)
			exit := st.exitAt(BlockerStepLint, reason)
			exit.complete = func(cleanupContext context.Context) error {
				_, completeError := c.Store.CompleteHarnessRun(cleanupContext, store.CompleteHarnessRunInput{
					SessionID: st.sid, RunID: st.runID, ExpectedRevision: rev,
					Status: store.HarnessRoundStatusLintFail, Summary: runErr.Error(),
				})
				return completeError
			}
			_ = c.leaveEarly(ctx, exit)
			return true, "", LintTestResult{}, store.HarnessReviewSnapshot{}, runErr
		}

		if lintRes.Passed && strings.TrimSpace(st.studioCtx.HoldoutVerificationDir) != "" && strings.TrimSpace(st.studioCtx.HoldoutVerificationCmd) != "" {
			holdoutRes, hErr := RunHoldoutVerificationWithShell(ctx, st.studioCtx.HoldoutVerificationDir, st.studioCtx.CommandShell, st.studioCtx.HoldoutVerificationCmd, st.studioCtx.ProjectRoot, st.worktreePath, rev, verifyEnv, st.timeout)
			if hErr != nil {
				nextAction := "Move holdout verification outside project workspace and re-run"
				if isCommandShellError(hErr) {
					nextAction = "Correct the pack shell and retry"
				}
				reason := FormatStructuredBlocker(BlockerStepLint, hErr.Error(), nextAction, BlockerActorOwner)
				oSnap, oErr := c.leaveEarlyWithSnapshot(ctx, st.exitAt(BlockerStepLint, reason))
				return true, "", LintTestResult{}, oSnap, oErr
			}
			if reg, ok := c.Store.(RedTeamEvidenceRegistrar); ok {
				for _, art := range holdoutRes.EvidenceArtifacts {
					_, _ = reg.RegisterHarnessEvidenceArtifact(ctx, store.RegisterHarnessEvidenceArtifactInput{
						ProjectID: domain.ProjectID(st.projectID), SessionID: st.sid, RunID: st.runID,
						GuildID: st.studioCtx.GuildID, Kind: art.Kind, Producer: store.HarnessEvidenceProducerHarnessRunner,
						FilePath: art.FilePath, SHA256: art.SHA256, VerifiedRevision: rev,
					})
				}
			}
			if !holdoutRes.Passed {
				lintRes.Passed = false
				lintRes.TimedOut = holdoutRes.TimedOut
				lintRes.Output = holdoutRes.Summary
				lintRes.Digest = sha256Hex(holdoutRes.Summary)
			}
		}

		// WARNING: Collect before the anti-mock gate. Otherwise a valid worker
		// would be asked to repair a report the daemon has not produced yet.
		if lintRes.Passed {
			collectionError := c.collectLintEvidence(ctx, st, rev, &lintRes)
			if collectionError != nil {
				if errors.Is(collectionError, store.ErrHarnessStaleRun) {
					actualRevision, _, revisionError := ComputeWorktreeRevisionWithOptions(ctx, st.worktreePath, st.studioCtx.IgnoreGlobs)
					if revisionError == nil {
						_, markError := c.Store.MarkStaleKeepLock(ctx, st.sid, st.runID, actualRevision, collectionError.Error())
						stale, leaveError := c.leaveEarlyWithSnapshot(ctx, st.exitAt(BlockerStepLint, ""))
						return true, "", lintRes, stale, errors.Join(markError, leaveError)
					}
				}
				reason := evidenceBlocker(collectionError.Error(), nil)
				blocked, leaveError := c.leaveEarlyWithSnapshot(ctx, st.exitAt(BlockerStepLint, reason))
				return true, "", LintTestResult{}, blocked, leaveError
			}
		}
		lintStatus := TraceStatusPass
		if !lintRes.Passed {
			lintStatus = TraceStatusFail
		}
		recordBatchTrace(ctx, c.Store, store.AppendHarnessBatchTraceInput{
			ProjectID: domain.ProjectID(st.projectID), BatchID: st.studioCtx.BatchID, NodeID: st.studioCtx.DAGNodeID,
			SessionID: st.sid, RunID: st.runID, PhaseNo: st.studioCtx.CurrentPhase,
			StepKind: TraceStepLintTest, Status: lintStatus, ActorRole: "HARNESS_RUNNER",
			Revision: rev, DurationMs: time.Since(lintStart).Milliseconds(),
		})
		if lintRes.Passed {
			return false, rev, lintRes, store.HarnessReviewSnapshot{}, nil
		}

		unchangedDigest := lintRes.Digest != "" && snap.State.LastLintDigest == lintRes.Digest
		summary := "lint/test failed"
		if lintRes.TimedOut {
			summary = "lint/test timed out and process tree was killed"
		} else if unchangedDigest {
			summary = "lint/test failed with unchanged digest (early stop)"
		}
		if unchangedDigest || (snap.State.LintAttempts+1 >= store.HarnessMaxLintAttempts) || st.autoFixFn == nil {
			if _, compErr := c.Store.CompleteHarnessRun(ctx, store.CompleteHarnessRunInput{
				SessionID: st.sid, RunID: st.runID, ExpectedRevision: rev,
				Status: store.HarnessRoundStatusLintFail, Summary: summary,
				LintOutput: lintRes.Output, LintDigest: lintRes.Digest,
			}); compErr != nil {
				return true, "", LintTestResult{}, store.HarnessReviewSnapshot{}, compErr
			}
			oSnap, oErr := c.Store.GetHarnessReviewSnapshot(ctx, st.sid)
			return true, "", LintTestResult{}, oSnap, oErr
		}
		if st.in.ShouldStopFn != nil && st.in.ShouldStopFn() {
			uSnap, _ := c.leaveEarlyWithSnapshot(ctx, st.exitAt(BlockerStepLint, ""))
			return true, "", LintTestResult{}, uSnap, ErrCutoffReached
		}
		if _, trErr := c.Store.TransitionHarnessStage(ctx, store.TransitionHarnessStageInput{
			SessionID: st.sid, RunID: st.runID, NextStage: store.HarnessStageFix, ExpectedRevision: rev,
			PreviousRoundStatus: store.HarnessRoundStatusLintFail, PreviousRoundSummary: summary,
			PreviousLintOutput: lintRes.Output, PreviousLintDigest: lintRes.Digest,
		}); trErr != nil {
			_ = c.leaveEarly(ctx, st.exitAt(BlockerStepLint, ""))
			return true, "", LintTestResult{}, store.HarnessReviewSnapshot{}, trErr
		}
		if stopSnap, stopErr, stopped := c.runCoordinatorAutoFix(ctx, st, BlockerStepLint, store.HarnessStageLint, rev, lintRes.Output, lintRes.Digest, summary, nil, "Fix remaining lint/test failures within Grant scope and re-run"); stopped {
			return true, "", LintTestResult{}, stopSnap, stopErr
		}
	}
}

func (c *Coordinator) runAntimockPhase(ctx context.Context, st *triggerLoopState, expectedRev string) (done bool, retryLoop bool, qaSnap worktreeSnapshot, outSnap store.HarnessReviewSnapshot, err error) {
	if st.in.ShouldStopFn != nil && st.in.ShouldStopFn() {
		uSnap, _ := c.leaveEarlyWithSnapshot(ctx, st.exitAt(BlockerStepLint, ""))
		return true, false, worktreeSnapshot{}, uSnap, ErrCutoffReached
	}
	qaSnap, revErr := captureWorktreeSnapshotWithOptions(ctx, st.worktreePath, st.studioCtx.IgnoreGlobs)
	if revErr != nil {
		_ = c.leaveEarly(ctx, st.exitAt(BlockerStepLint, ""))
		return true, false, worktreeSnapshot{}, store.HarnessReviewSnapshot{}, revErr
	}
	qaRev := qaSnap.Revision
	st.revTreeSHAs[qaRev] = qaSnap.TreeSHA
	if qaRev != expectedRev {
		_, _ = c.Store.MarkStaleKeepLock(context.WithoutCancel(ctx), st.sid, st.runID, qaRev, "worktree modified between lint and QA")
		oSnap, oErr := c.leaveEarlyWithSnapshot(ctx, st.exitAt(BlockerStepLint, ""))
		return true, false, qaSnap, oSnap, oErr
	}
	if IsReadOnlyAuditScope(st.grant.Scope) {
		return false, false, qaSnap, store.HarnessReviewSnapshot{}, nil
	}

	snap, _ := c.Store.GetHarnessReviewSnapshot(ctx, st.sid)
	antimockBase, targetTreeSHA := "HEAD", ""
	if strings.TrimSpace(st.studioCtx.BaseTreeSHA) != "" {
		antimockBase, targetTreeSHA = strings.TrimSpace(st.studioCtx.BaseTreeSHA), qaSnap.TreeSHA
	} else if st.hasGrant && strings.TrimSpace(st.grant.BaseRevision) != "" {
		antimockBase = strings.TrimSpace(st.grant.BaseRevision)
	}
	evidenceInputs := c.collectSessionEvidenceInputsForWorktreeWithPack(ctx, st.sid, st.runID, st.worktreePath, qaRev, qaSnap.TreeSHA, st.revTreeSHAs, st.studioCtx.IgnoreGlobs, st.studioCtx.ActivePack, st.studioCtx.EvidenceArtifacts)
	var antiPriorLinters []packs.AntiPriorLinterSpec
	if st.studioCtx.ActivePack != nil {
		antiPriorLinters = st.studioCtx.ActivePack.Verification.AntiPriorLinters
	}
	antimockRes, amErr := st.runAntimock(ctx, AntimockInput{
		ContractScope:              st.studioCtx.ContractScope,
		CommandBackedEvidenceKinds: commandEvidenceKinds(st.studioCtx.ActivePack),
		WorktreePath:               st.worktreePath, BaseRevision: antimockBase, TargetTreeSHA: targetTreeSHA,
		CurrentRevision: qaRev, AllowedScope: st.grant.Scope, IgnoreGlobs: st.studioCtx.IgnoreGlobs,
		AutoPairSidecarExts: st.studioCtx.AutoPairSidecarExts, GuildID: st.studioCtx.GuildID,
		AcceptanceCriteria: st.studioCtx.AcceptanceCriteria, RequiredEvidenceKinds: st.studioCtx.RequiredEvidenceKinds,
		EvidenceArtifacts: evidenceInputs, AntiPriorLinters: antiPriorLinters, EnforceArtifactRevision: true,
	})
	if amErr != nil {
		_ = c.leaveEarly(ctx, st.exitAt(BlockerStepLint, ""))
		return true, false, qaSnap, store.HarnessReviewSnapshot{}, amErr
	}
	amStatus := TraceStatusPass
	if !antimockRes.Passed {
		amStatus = TraceStatusFail
	}
	recordBatchTrace(ctx, c.Store, store.AppendHarnessBatchTraceInput{
		ProjectID: domain.ProjectID(st.projectID), BatchID: st.studioCtx.BatchID, NodeID: st.studioCtx.DAGNodeID,
		SessionID: st.sid, RunID: st.runID, PhaseNo: st.studioCtx.CurrentPhase,
		StepKind: TraceStepAntimockGate, Status: amStatus, ActorRole: "HARNESS_RUNNER",
		Revision: qaRev, Payload: map[string]any{"passed": antimockRes.Passed, "summary": antimockRes.Summary},
	})
	if antimockRes.Passed {
		return false, false, qaSnap, store.HarnessReviewSnapshot{}, nil
	}

	antiMockFalse := false
	amDigest := sha256Hex(antimockRes.Summary)
	unchangedAM := amDigest != "" && snap.State.LastLintDigest == amDigest
	if unchangedAM || (snap.State.LintAttempts+1 >= store.HarnessMaxLintAttempts) || st.autoFixFn == nil {
		if _, compErr := c.Store.CompleteHarnessRun(ctx, store.CompleteHarnessRunInput{
			SessionID: st.sid, RunID: st.runID, ExpectedRevision: qaRev,
			Status: store.HarnessRoundStatusLintFail, Summary: antimockRes.Summary,
			Findings: antimockRes.Findings, LintOutput: antimockRes.Summary, LintDigest: amDigest, AntiMockPassed: &antiMockFalse,
		}); compErr != nil {
			return true, false, qaSnap, store.HarnessReviewSnapshot{}, compErr
		}
		oSnap, oErr := c.Store.GetHarnessReviewSnapshot(ctx, st.sid)
		return true, false, qaSnap, oSnap, oErr
	}
	if _, trErr := c.Store.TransitionHarnessStage(ctx, store.TransitionHarnessStageInput{
		SessionID: st.sid, RunID: st.runID, NextStage: store.HarnessStageFix, NextGuildID: st.studioCtx.GuildID,
		ExpectedRevision: qaRev, PreviousRoundStatus: store.HarnessRoundStatusLintFail,
		PreviousRoundSummary: antimockRes.Summary, PreviousFindings: antimockRes.Findings,
		PreviousLintOutput: antimockRes.Summary, PreviousLintDigest: amDigest, PreviousAntiMockPassed: &antiMockFalse,
	}); trErr != nil {
		_ = c.leaveEarly(ctx, st.exitAt(BlockerStepLint, ""))
		return true, false, qaSnap, store.HarnessReviewSnapshot{}, trErr
	}
	if stopSnap, stopErr, stopped := c.runCoordinatorAutoFix(ctx, st, BlockerStepLint, store.HarnessStageLint, qaRev, antimockRes.Summary, amDigest, antimockRes.Summary, antimockRes.Findings, "Fix AntimockGate violations and re-run"); stopped {
		return true, false, qaSnap, stopSnap, stopErr
	}
	return false, true, qaSnap, store.HarnessReviewSnapshot{}, nil
}

func (c *Coordinator) runCoordinatorAutoFix(
	ctx context.Context,
	st *triggerLoopState,
	blockerStep string,
	stage string,
	rev string,
	output string,
	digest string,
	summary string,
	findings []store.HarnessReviewFinding,
	nextCond string,
) (store.HarnessReviewSnapshot, error, bool) {
	if st.in.ShouldStopFn != nil && st.in.ShouldStopFn() {
		uSnap, _ := c.leaveEarlyWithSnapshot(ctx, st.exitAt(blockerStep, ""))
		return uSnap, ErrCutoffReached, true
	}
	if _, fixErr := retryTransient(ctx, c.retryBackoff(), st.in.ShouldStopFn, func() (struct{}, error) {
		return struct{}{}, st.autoFixFn(ctx, FixRequest{
			SessionID: st.sid, WorktreePath: st.worktreePath, Stage: stage, Revision: rev,
			Output: output, Digest: digest, Summary: summary, Findings: findings,
			GuildID: st.studioCtx.GuildID, DAGNodeID: st.studioCtx.DAGNodeID, QualityContractID: st.studioCtx.QualityContractID,
			AllowedMCPServers: st.studioCtx.AllowedMCPServers, RequiredEvidenceKinds: st.studioCtx.RequiredEvidenceKinds,
			ExperiencePromptBlock: st.studioCtx.ExperiencePromptBlock, LeaseEnvVars: st.studioCtx.LeaseEnvVars,
			ExecutorProvider: st.execProvider, ExecutorModel: st.execModel, ExecutorEffort: st.execEffort,
		})
	}); fixErr != nil {
		if errors.Is(fixErr, ErrCutoffReached) {
			uSnap, _ := c.leaveEarlyWithSnapshot(ctx, st.exitAt(blockerStep, ""))
			return uSnap, ErrCutoffReached, true
		}
		actor := BlockerActorExecutor
		if isOwnerConfigOrPermissionError(fixErr) {
			actor = BlockerActorOwner
			nextCond = "Fix missing Grant or adapter permission and resume"
		}
		reason := FormatStructuredBlocker(blockerStep, fmt.Sprintf("Executor auto-fix failed: %v", fixErr), nextCond, actor)
		oSnap, oErr := c.leaveEarlyWithSnapshot(ctx, st.exitAt(blockerStep, reason))
		return oSnap, oErr, true
	}
	if postSnap, psErr := c.Store.GetHarnessReviewSnapshot(context.WithoutCancel(ctx), st.sid); psErr == nil &&
		(postSnap.State.ReviewStatus == store.HarnessReviewStatusNeedsYou || postSnap.State.ReviewStatus == ReviewStatusBlockedWithEvidence) {
		oSnap, oErr := c.leaveEarlyWithSnapshot(ctx, st.exitAfterWorkersReport(blockerStep))
		return oSnap, oErr, true
	}
	return store.HarnessReviewSnapshot{}, nil, false
}

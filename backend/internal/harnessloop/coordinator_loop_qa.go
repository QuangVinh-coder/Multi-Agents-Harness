package harnessloop

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/access"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

func (c *Coordinator) runQAPhase(
	ctx context.Context,
	st *triggerLoopState,
	lintRev string,
	qaSnap worktreeSnapshot,
	lintRes LintTestResult,
) (done bool, outSnap store.HarnessReviewSnapshot, retryNext *TriggerReviewInput, err error) {
	qaRev := qaSnap.Revision
	antiMockTrue := true
	qaState, trErr := c.Store.TransitionHarnessStage(ctx, store.TransitionHarnessStageInput{
		SessionID: st.sid, RunID: st.runID, NextStage: store.HarnessStageQA, NextGuildID: st.studioCtx.GuildID,
		NextReviewerRole: store.HarnessReviewerRoleQAVerifier, ExpectedRevision: lintRev, NewRevision: qaRev,
		PreviousRoundStatus: store.HarnessRoundStatusPass, PreviousRoundSummary: "lint, test, and antimock gate passed",
		PreviousLintOutput: lintRes.Output, PreviousAntiMockPassed: &antiMockTrue,
	})
	if trErr != nil {
		_, _ = c.Store.ReleaseStaleHarnessRun(context.WithoutCancel(ctx), st.sid, st.runID)
		return true, store.HarnessReviewSnapshot{}, nil, trErr
	}
	qaRoundID := qaState.ActiveQARoundID
	if st.autoQAFn == nil {
		oSnap, oErr := c.Store.GetHarnessReviewSnapshot(ctx, st.sid)
		return true, oSnap, nil, oErr
	}

	qaAccessToken, qaTokenID := c.issueQAToken(st.projectID, st.sid, st.runID, qaRev)
	qaReq := QARequest{
		SessionID: st.sid, RunID: st.runID, QARoundID: qaRoundID, Revision: qaRev,
		BaseTreeSHA: st.studioCtx.BaseTreeSHA, WorktreePath: st.worktreePath, AccessToken: qaAccessToken,
		GuildID: st.studioCtx.GuildID, DAGNodeID: st.studioCtx.DAGNodeID, QualityContractID: st.studioCtx.QualityContractID,
		VerificationProfile: st.studioCtx.VerificationProfile,
		ExecutorProvider: st.execProvider, ExecutorModel: st.execModel, ReviewerProvider: st.revProvider, ReviewerModel: st.revModel,
	}

	qaCtx, cancelQA := context.WithCancel(ctx)
	watchDone := make(chan struct{})
	go func() {
		defer close(watchDone)
		WatchSessionWorktreeWithOptions(qaCtx, st.worktreePath, qaRev, c.watchDebounce(), st.studioCtx.IgnoreGlobs, func(newRev string) {
			_, _ = c.Store.MarkStaleKeepLockForRound(context.WithoutCancel(ctx), st.sid, st.runID, qaRoundID, qaRev, newRev, "worktree modified during QA")
			cancelQA()
		})
	}()

	qaWatchCfg := c.buildRoleWatchdogConfig(st.sid, st.studioCtx, WatchdogRoleQA, st.in.CheckInteractiveFn)
	qaRes, qaErr := retryTransient(qaCtx, c.retryBackoff(), st.in.ShouldStopFn, func() (QAResult, error) {
		return RunWithRoleWatchdog(qaCtx, qaWatchCfg, func(turnCtx context.Context) (QAResult, error) {
			return st.autoQAFn(turnCtx, qaReq)
		}, nil, nil)
	})
	cancelQA()
	<-watchDone
	if qaTokenID != "" && c.Access != nil {
		_, _, _ = c.Access.Revoke(qaTokenID)
	}

	curSnap, snapErr := c.Store.GetHarnessReviewSnapshot(context.WithoutCancel(ctx), st.sid)
	if snapErr == nil && (curSnap.State.ReviewStatus == store.HarnessReviewStatusStale || curSnap.State.ReviewStatus == store.HarnessReviewStatusNeedsYou) {
		if curSnap.State.ActiveRunID == st.runID {
			if cleanupErr := cleanupAndRelease(context.WithoutCancel(ctx), c.Store, st.cleanupReviewerFn, st.sid, st.runID, qaReq); cleanupErr != nil {
				return true, curSnap, nil, cleanupErr
			}
		}
		oSnap, oErr := c.Store.GetHarnessReviewSnapshot(context.WithoutCancel(ctx), st.sid)
		return true, oSnap, nil, oErr
	}
	if qaErr != nil || normalizeQAStatus(qaRes.Status) == store.HarnessRoundStatusQABlocked {
		cleanupCtx := context.WithoutCancel(ctx)
		if st.cleanupReviewerFn != nil {
			if cleanupErr := st.cleanupReviewerFn(cleanupCtx, qaReq); cleanupErr != nil {
				return true, store.HarnessReviewSnapshot{}, nil, errors.Join(qaErr, fmt.Errorf("reviewer cleanup failed: %w", cleanupErr))
			}
		}
		reason := strings.TrimSpace(qaRes.Summary)
		if qaErr != nil {
			reason = fmt.Sprintf("QA reviewer could not complete: %v", qaErr)
		}
		if _, completeErr := c.Store.CompleteHarnessRun(cleanupCtx, store.CompleteHarnessRunInput{
			SessionID: st.sid, RunID: st.runID, QARoundID: qaRoundID, ExpectedRevision: qaRev,
			Status: store.HarnessRoundStatusQABlocked, Summary: reason,
		}); completeErr != nil {
			return true, store.HarnessReviewSnapshot{}, nil, errors.Join(qaErr, completeErr)
		}
		oSnap, oErr := c.Store.GetHarnessReviewSnapshot(cleanupCtx, st.sid)
		return true, oSnap, nil, oErr
	}

	fixSummary, fixFindings := qaRes.Summary, qaRes.Findings
	if snapErr == nil && curSnap.State.ActiveRunID == st.runID && curSnap.State.ActiveStage == store.HarnessStageFix {
		if st.autoFixFn == nil {
			return true, curSnap, nil, nil
		}
		for i := len(curSnap.Rounds) - 1; i >= 0; i-- {
			r := curSnap.Rounds[i]
			if r.RunID == st.runID && r.Stage == store.HarnessStageQA {
				if strings.TrimSpace(fixSummary) == "" {
					fixSummary = r.Summary
				}
				if len(fixFindings) == 0 && len(r.Findings) > 0 {
					fixFindings = r.Findings
				}
				break
			}
		}
	} else if snapErr == nil && curSnap.State.ActiveRunID != st.runID {
		if curSnap.State.ReviewStatus == store.HarnessReviewStatusQAPass {
			return true, c.verifyPostQAPassWorktreeWithOptions(context.WithoutCancel(ctx), st.sid, st.worktreePath, st.runID, qaRoundID, qaRev, st.studioCtx.IgnoreGlobs, curSnap), nil, nil
		}
		if curSnap.State.ReviewStatus == store.HarnessReviewStatusCTOArbitration && curSnap.State.EscalationLocked && st.autoCTOFn != nil {
			if handled, cSnap, cRetry, cErr := c.tryLoopCTOArbitration(ctx, st, curSnap, qaRoundID, qaRev); handled {
				return true, cSnap, cRetry, cErr
			}
		}
		normStatus := normalizeQAStatus(qaRes.Status)
		if normStatus == store.HarnessRoundStatusPass || curSnap.State.EscalationLocked || st.autoFixFn == nil {
			return true, curSnap, nil, nil
		}
		if _, reAcqErr := c.Store.AcquireHarnessRun(ctx, store.AcquireHarnessRunInput{
			SessionID: st.sid, RunID: st.runID, Stage: store.HarnessStageFix, Revision: qaRev,
			LintCmd: st.lintCmd, TestCmd: st.testCmd, GuildID: st.studioCtx.GuildID,
			ExecutorProvider: st.execProvider, ExecutorModel: st.execModel,
			ReviewerProvider: st.revProvider, ReviewerModel: st.revModel,
		}); reAcqErr != nil {
			return true, store.HarnessReviewSnapshot{}, nil, reAcqErr
		}
	} else {
		normStatus := normalizeQAStatus(qaRes.Status)
		if normStatus == store.HarnessRoundStatusPass && st.verifyQAFn != nil && !c.isRealAppVerified(qaRoundID, qaRev) {
			uatWatchCfg := c.buildRoleWatchdogConfig(st.sid, st.studioCtx, WatchdogRoleRealAppUAT, st.in.CheckInteractiveFn)
			_, vErr := RunWithRoleWatchdog(ctx, uatWatchCfg, func(turnCtx context.Context) (struct{}, error) {
				return struct{}{}, st.verifyQAFn(turnCtx, qaReq, qaRes)
			}, nil, nil)
			if vErr != nil {
				readOnlyAudit := st.hasGrant && IsReadOnlyAuditScope(st.grant.Scope)
				if !isRealAppConfigError(vErr) && !readOnlyAudit && st.autoFixFn != nil && (curSnap.State.QAFailCount+1 < store.HarnessEscalationCap) {
					normStatus = store.HarnessRoundStatusQAFail
					qaRes.Status = store.HarnessRoundStatusQAFail
					realAppSummary := fmt.Sprintf("Real-app verification failed: %v", vErr)
					qaRes.Summary = firstNonEmptyStr(strings.TrimSpace(qaRes.Summary)+"; "+realAppSummary, realAppSummary)
					if strings.HasPrefix(qaRes.Summary, "; ") {
						qaRes.Summary = realAppSummary
					}
					qaRes.Findings = append(qaRes.Findings, store.HarnessReviewFinding{
						ID: "REAL_APP_TEST_FAILED", Severity: "HIGH", Tier: "TIER_B",
						Title: "Real-app test verification failed", Description: vErr.Error(),
						Suggestion: "Fix the failing real-app test / runtime behavior within your Grant scope.",
					})
					fixSummary, fixFindings = qaRes.Summary, qaRes.Findings
				} else {
					actor, nextCond := BlockerActorExecutor, "Fix failing real-app verification within Grant scope and re-run QA"
					if isRealAppConfigError(vErr) {
						actor, nextCond = BlockerActorOwner, "Configure project real_app_test_cmd or restore worktree state and re-run QA"
					}
					_, _ = c.Store.MarkNeedsYouKeepLock(context.WithoutCancel(ctx), st.sid, st.runID, FormatStructuredBlocker(BlockerStepQA, fmt.Sprintf("QA real-app verification required before Ready: %v", vErr), nextCond, actor), nil)
					if cleanupErr := cleanupAndRelease(context.WithoutCancel(ctx), c.Store, st.cleanupReviewerFn, st.sid, st.runID, qaReq); cleanupErr != nil {
						return true, store.HarnessReviewSnapshot{}, nil, cleanupErr
					}
					oSnap, oErr := c.Store.GetHarnessReviewSnapshot(context.WithoutCancel(ctx), st.sid)
					return true, oSnap, nil, oErr
				}
			} else {
				c.markRealAppVerified(qaRoundID, qaRev)
			}
		}

		willAutoFix := normStatus != store.HarnessRoundStatusPass && (curSnap.State.QAFailCount+1 < store.HarnessEscalationCap) && st.autoFixFn != nil
		if !willAutoFix {
			postSnap, subErr := c.SubmitQA(ctx, SubmitQAInput{
				SessionID: st.sid, BatchID: st.studioCtx.BatchID, RunID: st.runID, QARoundID: qaRoundID,
				ExpectedRevision: qaRev, Status: qaRes.Status, Summary: qaRes.Summary, Findings: qaRes.Findings,
				AcceptanceCriteria:           st.studioCtx.AcceptanceCriteria,
				RequiredEvidenceKinds:        st.studioCtx.RequiredEvidenceKinds,
				EnforceTrustedProducerLayer2: st.studioCtx.EnforceTrustedProducerLayer2,
				TrustedProducerEvidenceKinds: st.studioCtx.TrustedProducerEvidenceKinds,
			})
			if subErr != nil {
				if st.cleanupReviewerFn != nil {
					if snapAfter, sErr := c.Store.GetHarnessReviewSnapshot(context.WithoutCancel(ctx), st.sid); sErr == nil && snapAfter.State.ActiveRunID == st.runID &&
						(snapAfter.State.ReviewStatus == store.HarnessReviewStatusStale || snapAfter.State.ReviewStatus == store.HarnessReviewStatusNeedsYou) {
						_ = cleanupAndRelease(context.WithoutCancel(ctx), c.Store, st.cleanupReviewerFn, st.sid, st.runID, qaReq)
					}
				}
				snapAfter, _ := c.Store.GetHarnessReviewSnapshot(context.WithoutCancel(ctx), st.sid)
				return true, snapAfter, nil, subErr
			}
			if postSnap.State.ReviewStatus == store.HarnessReviewStatusQAPass {
				return true, c.verifyPostQAPassWorktreeWithOptions(context.WithoutCancel(ctx), st.sid, st.worktreePath, st.runID, qaRoundID, qaRev, st.studioCtx.IgnoreGlobs, postSnap), nil, nil
			}
			if postSnap.State.ReviewStatus == store.HarnessReviewStatusCTOArbitration && postSnap.State.EscalationLocked && st.autoCTOFn != nil {
				if handled, cSnap, cRetry, cErr := c.tryLoopCTOArbitration(ctx, st, postSnap, qaRoundID, qaRev); handled {
					return true, cSnap, cRetry, cErr
				}
			}
			return true, postSnap, nil, nil
		}
		if st.in.ShouldStopFn != nil && st.in.ShouldStopFn() {
			_, _ = c.Store.ReleaseStaleHarnessRun(context.WithoutCancel(ctx), st.sid, st.runID)
			uSnap, _ := c.Store.GetHarnessReviewSnapshot(context.WithoutCancel(ctx), st.sid)
			return true, uSnap, nil, ErrCutoffReached
		}
		if _, trErr := c.Store.TransitionHarnessStage(ctx, store.TransitionHarnessStageInput{
			SessionID: st.sid, RunID: st.runID, QARoundID: qaRoundID, NextStage: store.HarnessStageFix,
			NextGuildID: st.studioCtx.GuildID, ExpectedRevision: qaRev,
			PreviousRoundStatus: normStatus, PreviousRoundSummary: qaRes.Summary, PreviousFindings: qaRes.Findings,
		}); trErr != nil {
			_, _ = c.Store.ReleaseStaleHarnessRun(context.WithoutCancel(ctx), st.sid, st.runID)
			return true, store.HarnessReviewSnapshot{}, nil, trErr
		}
	}

	if stopSnap, stopErr, stopped := c.runCoordinatorAutoFix(ctx, st, BlockerStepQA, store.HarnessStageQA, qaRev, "", "", fixSummary, fixFindings, "Address QA findings within Grant scope and re-run"); stopped {
		return true, stopSnap, nil, stopErr
	}
	return false, store.HarnessReviewSnapshot{}, nil, nil
}

func (c *Coordinator) tryLoopCTOArbitration(
	ctx context.Context,
	st *triggerLoopState,
	snap store.HarnessReviewSnapshot,
	qaRoundID string,
	qaRev string,
) (bool, store.HarnessReviewSnapshot, *TriggerReviewInput, error) {
	if st.in.ShouldStopFn != nil && st.in.ShouldStopFn() {
		return false, store.HarnessReviewSnapshot{}, nil, nil
	}
	if !c.canAttemptCTOArbitration(ctx, st.sid, st.projectID, st.hasGrant, st.grant, st.studioCtx, snap, st.execProvider, st.execModel, st.revProvider, st.revModel, st.autoFixFreshFn != nil, st.in) {
		return false, store.HarnessReviewSnapshot{}, nil, nil
	}
	ctoSnap, ctoDecision, ctoOutcome, ctoErr := c.tryCTOArbitration(ctx, ctoArbitrationParams{
		SessionID: st.sid, ProjectID: st.projectID, WorktreePath: st.worktreePath,
		HasGrant: st.hasGrant, Grant: st.grant, Snap: snap, RunID: st.runID, QARoundID: qaRoundID, Revision: qaRev,
		ExecProvider: st.execProvider, ExecModel: st.execModel, ExecEffort: st.execEffort,
		RevProvider: st.revProvider, RevModel: st.revModel, StudioCtx: st.studioCtx,
		FallbackCandidates: st.in.FallbackCandidates, ExcludedProvidersOrModels: st.in.ExcludedProvidersOrModels,
		TriedExecutors: st.in.ctoTriedExecutors, CleanSessionUsed: st.in.ctoCleanSessionUsed,
		AutoCTOFn: st.autoCTOFn, AutoFixFn: st.autoFixFn, AutoFixFreshSessionFn: st.autoFixFreshFn,
		VerifyQAFn: st.verifyQAFn, ShouldStopFn: st.in.ShouldStopFn,
	})
	recordBatchTrace(ctx, c.Store, store.AppendHarnessBatchTraceInput{
		ProjectID: domain.ProjectID(st.projectID), BatchID: st.studioCtx.BatchID, NodeID: st.studioCtx.DAGNodeID,
		SessionID: st.sid, RunID: st.runID, RoundID: qaRoundID, PhaseNo: st.studioCtx.CurrentPhase,
		StepKind: TraceStepCTOArbitration, Status: ctoDecision, ActorRole: "CTO", Revision: qaRev,
	})
	if ctoErr != nil {
		return true, ctoSnap, nil, ctoErr
	}
	if ctoDecision == CTODecisionRetryFix {
		nextIn := st.in
		nextIn.BaseTreeSHA = st.studioCtx.BaseTreeSHA
		nextIn.ctoTriedExecutors = ctoOutcome.TriedExecutors
		nextIn.ctoCleanSessionUsed = ctoOutcome.CleanSessionUsed
		if ctoOutcome.SwitchedEndpoint != nil {
			nextIn.ctoFallbackOverride = ctoOutcome.SwitchedEndpoint
		}
		return true, ctoSnap, &nextIn, nil
	}
	return true, ctoSnap, nil, nil
}

func (c *Coordinator) issueQAToken(projectID string, sid domain.SessionID, runID, qaRev string) (secret, tokenID string) {
	if c.Access == nil {
		return "", ""
	}
	qaGrant, grantErr := access.NewGrant(access.LevelOperate, []string{projectID}, time.Now().Add(30*time.Minute))
	if grantErr != nil {
		return "", ""
	}
	qaGrant.Harness = &access.HarnessScope{SessionID: string(sid), RunID: runID, Revision: qaRev}
	if tok, sec, tokErr := c.Access.Create("qa-"+runID, qaGrant, time.Now()); tokErr == nil {
		return sec, tok.ID
	}
	return "", ""
}

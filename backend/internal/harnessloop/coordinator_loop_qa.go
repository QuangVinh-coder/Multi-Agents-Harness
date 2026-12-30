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

// runQAPhase asks for an independent verdict and checks the same revision
// in the batch's shell before accepting it or requesting a repair.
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
		_ = c.leaveEarly(ctx, st.exitAt(BlockerStepQA, ""))
		return true, store.HarnessReviewSnapshot{}, nil, trErr
	}
	return c.runActiveQARound(ctx, st, qaState.ActiveQARoundID, qaRev)
}

// runActiveQARound runs the real application before starting a reviewer, including
// when the verdict will arrive separately through SubmitQA.
// WARNING: Only a newly stamped artifact can authorize a second independent round.
func (coordinator *Coordinator) runActiveQARound(requestContext context.Context, state *triggerLoopState, qaRoundID, revision string) (bool, store.HarnessReviewSnapshot, *TriggerReviewInput, error) {
	reviewRequest := QARequest{
		PackID:    state.studioCtx.PackID,
		SessionID: state.sid, RunID: state.runID, QARoundID: qaRoundID, Revision: revision,
		BaseTreeSHA: state.studioCtx.BaseTreeSHA, WorktreePath: state.worktreePath,
		GuildID: state.studioCtx.GuildID, DAGNodeID: state.studioCtx.DAGNodeID, QualityContractID: state.studioCtx.QualityContractID,
		VerificationProfile: state.studioCtx.VerificationProfile,
		ExecutorProvider:    state.execProvider, ExecutorModel: state.execModel, ReviewerProvider: state.revProvider, ReviewerModel: state.revModel,
	}

	exit := state.exitAt(BlockerStepQA, "")
	exit.stopReviewer = stopReviewerOf(state.cleanupReviewerFn, reviewRequest)

	var reviewResult QAResult
	var reviewError error
	verificationError := coordinator.verifyBeforeReview(requestContext, state, reviewRequest)
	if verificationError != nil {
		if errors.Is(verificationError, store.ErrHarnessStaleRun) {
			currentRevision, _, revisionError := ComputeWorktreeRevisionWithOptions(requestContext, state.worktreePath, state.studioCtx.IgnoreGlobs)
			if revisionError == nil {
				_, markError := coordinator.Store.MarkStaleKeepLockForRound(context.WithoutCancel(requestContext), state.sid, state.runID, qaRoundID, revision, currentRevision, verificationError.Error())
				stale, leaveError := coordinator.leaveEarlyWithSnapshot(requestContext, exit)
				return true, stale, nil, errors.Join(markError, leaveError)
			}
		}
		if isRealAppConfigError(verificationError) || (state.hasGrant && IsReadOnlyAuditScope(state.grant.Scope)) {
			exit.reason = FormatStructuredBlocker(BlockerStepQA, store.HarnessRoundStatusQAEvidenceMissing+": "+verificationError.Error(), "Check the real-app command and restore the reviewed workspace", BlockerActorOwner)
			updated, leaveError := coordinator.leaveEarlyWithSnapshot(requestContext, exit)
			return true, updated, nil, leaveError
		}
		reviewResult = QAResult{
			Status: store.HarnessRoundStatusQAFail, Summary: fmt.Sprintf("Real-app verification failed: %v", verificationError),
			Findings: []store.HarnessReviewFinding{{
				ID: "REAL_APP_TEST_FAILED", Severity: "HIGH", Tier: "TIER_B", Title: "Real-app test verification failed",
				Description: verificationError.Error(), Suggestion: "Fix the failing real-app test within the approved scope.",
			}},
		}
	} else if state.autoQAFn == nil {
		snapshot, readError := coordinator.Store.GetHarnessReviewSnapshot(requestContext, state.sid)
		return true, snapshot, nil, readError
	} else {
		reviewAccessToken, reviewTokenID := coordinator.issueQAToken(state.projectID, state.sid, state.runID, revision)
		reviewRequest.AccessToken = reviewAccessToken
		reviewContext, cancelQA := context.WithCancel(requestContext)
		watchDone := make(chan struct{})
		go func() {
			defer close(watchDone)
			coordinator.watchFolderDuringQA(reviewContext, state.worktreePath, revision, state.studioCtx.IgnoreGlobs, func(newRevision string) {
				_, _ = coordinator.Store.MarkStaleKeepLockForRound(context.WithoutCancel(requestContext), state.sid, state.runID, qaRoundID, revision, newRevision, "worktree modified during QA")
				cancelQA()
			})
		}()

		reviewWatchdog := coordinator.buildRoleWatchdogConfig(state.sid, state.studioCtx, WatchdogRoleQA, state.in.CheckInteractiveFn)
		reviewResult, reviewError = retryTransient(reviewContext, coordinator.retryBackoff(), state.in.ShouldStopFn, func() (QAResult, error) {
			return RunWithRoleWatchdog(reviewContext, reviewWatchdog, func(turnContext context.Context) (QAResult, error) {
				return state.autoQAFn(turnContext, reviewRequest)
			}, nil, nil)
		})
		cancelQA()
		<-watchDone
		if reviewTokenID != "" && coordinator.Access != nil {
			_, _, _ = coordinator.Access.Revoke(reviewTokenID)
		}

	}
	snapshot, readError := coordinator.Store.GetHarnessReviewSnapshot(context.WithoutCancel(requestContext), state.sid)
	if readError == nil && (snapshot.State.ReviewStatus == store.HarnessReviewStatusStale || snapshot.State.ReviewStatus == store.HarnessReviewStatusNeedsYou) {
		if snapshot.State.ActiveRunID == state.runID {
			leaveError := coordinator.leaveEarly(requestContext, exit)
			if leaveError != nil {
				return true, snapshot, nil, leaveError
			}
		}
		updatedSnapshot, snapshotError := coordinator.Store.GetHarnessReviewSnapshot(context.WithoutCancel(requestContext), state.sid)
		return true, updatedSnapshot, nil, snapshotError
	}
	if reviewError != nil || normalizeQAStatus(reviewResult.Status) == store.HarnessRoundStatusQABlocked {
		reason := strings.TrimSpace(reviewResult.Summary)
		if reviewError != nil {
			reason = fmt.Sprintf("QA reviewer could not complete: %v", reviewError)
		}
		exit.reason = FormatStructuredBlocker(BlockerStepQA, reason, "Start the task again when its worker has ended", BlockerActorOwner)
		exit.complete = func(cleanupContext context.Context) error {
			_, completeError := coordinator.Store.CompleteHarnessRun(cleanupContext, store.CompleteHarnessRunInput{
				SessionID: state.sid, RunID: state.runID, QARoundID: qaRoundID, ExpectedRevision: revision,
				Status: store.HarnessRoundStatusQABlocked, Summary: reason,
			})
			return completeError
		}
		leaveError := coordinator.leaveEarly(requestContext, exit)
		if leaveError != nil {
			return true, store.HarnessReviewSnapshot{}, nil, errors.Join(reviewError, leaveError)
		}
		updatedSnapshot, snapshotError := coordinator.Store.GetHarnessReviewSnapshot(context.WithoutCancel(requestContext), state.sid)
		return true, updatedSnapshot, nil, snapshotError
	}

	if normalizeQAStatus(reviewResult.Status) == store.HarnessRoundStatusQAEvidenceMissing {
		if readError != nil {
			return true, snapshot, nil, readError
		}
		if snapshot.State.ActiveRunID != state.runID || snapshot.State.ActiveStage != store.HarnessStageQA {
			return true, snapshot, nil, nil
		}
		if snapshot.State.ActiveQARoundID == qaRoundID {
			snapshot, readError = coordinator.SubmitQA(requestContext, SubmitQAInput{
				SessionID: state.sid, BatchID: state.studioCtx.BatchID, RunID: state.runID, QARoundID: qaRoundID,
				ExpectedRevision: revision, Status: reviewResult.Status, Summary: reviewResult.Summary, Findings: reviewResult.Findings,
				MissingEvidenceKinds: reviewResult.MissingEvidenceKinds, AcceptanceCriteria: state.studioCtx.AcceptanceCriteria,
				RequiredEvidenceKinds: state.studioCtx.RequiredEvidenceKinds,
			})
		}
		if readError == nil && snapshot.State.ActiveRunID == state.runID && snapshot.State.ActiveQARoundID != "" && snapshot.State.ActiveQARoundID != qaRoundID {
			return coordinator.runActiveQARound(requestContext, state, snapshot.State.ActiveQARoundID, revision)
		}
		return true, snapshot, nil, readError
	}

	fixSummary, fixFindings := reviewResult.Summary, reviewResult.Findings
	if readError == nil && snapshot.State.ActiveRunID == state.runID && snapshot.State.ActiveStage == store.HarnessStageFix {
		if state.autoFixFn == nil {
			return true, snapshot, nil, nil
		}
		for roundIndex := len(snapshot.Rounds) - 1; roundIndex >= 0; roundIndex-- {
			round := snapshot.Rounds[roundIndex]
			if round.RunID == state.runID && round.Stage == store.HarnessStageQA {
				if strings.TrimSpace(fixSummary) == "" {
					fixSummary = round.Summary
				}
				if len(fixFindings) == 0 && len(round.Findings) > 0 {
					fixFindings = round.Findings
				}
				break
			}
		}
	} else if readError == nil && snapshot.State.ActiveRunID != state.runID {
		if snapshot.State.ReviewStatus == store.HarnessReviewStatusQAPass {
			return true, coordinator.verifyPostQAPassWorktreeWithOptions(context.WithoutCancel(requestContext), state.sid, state.worktreePath, state.runID, qaRoundID, revision, state.studioCtx.IgnoreGlobs, snapshot), nil, nil
		}
		if snapshot.State.ReviewStatus == store.HarnessReviewStatusCTOArbitration && snapshot.State.EscalationLocked && state.autoCTOFn != nil {
			handled, arbitrationSnapshot, retryInput, arbitrationError := coordinator.tryLoopCTOArbitration(requestContext, state, snapshot, qaRoundID, revision)
			if handled {
				return true, arbitrationSnapshot, retryInput, arbitrationError
			}
		}
		normalizedStatus := normalizeQAStatus(reviewResult.Status)
		if normalizedStatus == store.HarnessRoundStatusPass || snapshot.State.EscalationLocked || state.autoFixFn == nil {
			return true, snapshot, nil, nil
		}
		_, acquireError := coordinator.Store.AcquireHarnessRun(requestContext, store.AcquireHarnessRunInput{
			SessionID: state.sid, RunID: state.runID, Stage: store.HarnessStageFix, Revision: revision,
			LintCmd: state.lintCmd, TestCmd: state.testCmd, GuildID: state.studioCtx.GuildID,
			ExecutorProvider: state.execProvider, ExecutorModel: state.execModel,
			ReviewerProvider: state.revProvider, ReviewerModel: state.revModel,
		})
		if acquireError != nil {
			return true, store.HarnessReviewSnapshot{}, nil, acquireError
		}
	} else {
		normalizedStatus := normalizeQAStatus(reviewResult.Status)
		willAutoFix := normalizedStatus != store.HarnessRoundStatusPass && (snapshot.State.QAFailCount+1 < store.HarnessEscalationCap) && state.autoFixFn != nil
		if !willAutoFix {
			submittedSnapshot, submissionError := coordinator.SubmitQA(requestContext, SubmitQAInput{
				SessionID: state.sid, BatchID: state.studioCtx.BatchID, RunID: state.runID, QARoundID: qaRoundID,
				ExpectedRevision: revision, Status: reviewResult.Status, Summary: reviewResult.Summary, Findings: reviewResult.Findings,
				AcceptanceCriteria:           state.studioCtx.AcceptanceCriteria,
				RequiredEvidenceKinds:        state.studioCtx.RequiredEvidenceKinds,
				EnforceTrustedProducerLayer2: state.studioCtx.EnforceTrustedProducerLayer2,
				TrustedProducerEvidenceKinds: state.studioCtx.TrustedProducerEvidenceKinds,
			})
			if submissionError != nil {
				if state.cleanupReviewerFn != nil {
					afterSubmission, snapshotError := coordinator.Store.GetHarnessReviewSnapshot(context.WithoutCancel(requestContext), state.sid)
					if snapshotError == nil && afterSubmission.State.ActiveRunID == state.runID &&
						(afterSubmission.State.ReviewStatus == store.HarnessReviewStatusStale || afterSubmission.State.ReviewStatus == store.HarnessReviewStatusNeedsYou) {
						_ = coordinator.leaveEarly(requestContext, exit)
					}
				}
				afterSubmission, _ := coordinator.Store.GetHarnessReviewSnapshot(context.WithoutCancel(requestContext), state.sid)
				return true, afterSubmission, nil, submissionError
			}
			if submittedSnapshot.State.ReviewStatus == store.HarnessReviewStatusQAPass {
				return true, coordinator.verifyPostQAPassWorktreeWithOptions(context.WithoutCancel(requestContext), state.sid, state.worktreePath, state.runID, qaRoundID, revision, state.studioCtx.IgnoreGlobs, submittedSnapshot), nil, nil
			}
			if submittedSnapshot.State.ReviewStatus == store.HarnessReviewStatusCTOArbitration && submittedSnapshot.State.EscalationLocked && state.autoCTOFn != nil {
				handled, arbitrationSnapshot, retryInput, arbitrationError := coordinator.tryLoopCTOArbitration(requestContext, state, submittedSnapshot, qaRoundID, revision)
				if handled {
					return true, arbitrationSnapshot, retryInput, arbitrationError
				}
			}
			return true, submittedSnapshot, nil, nil
		}
		if state.in.ShouldStopFn != nil && state.in.ShouldStopFn() {
			stoppedSnapshot, _ := coordinator.leaveEarlyWithSnapshot(requestContext, exit)
			return true, stoppedSnapshot, nil, ErrCutoffReached
		}
		_, transitionError := coordinator.Store.TransitionHarnessStage(requestContext, store.TransitionHarnessStageInput{
			SessionID: state.sid, RunID: state.runID, QARoundID: qaRoundID, NextStage: store.HarnessStageFix,
			NextGuildID: state.studioCtx.GuildID, ExpectedRevision: revision,
			PreviousRoundStatus: normalizedStatus, PreviousRoundSummary: reviewResult.Summary, PreviousFindings: reviewResult.Findings,
		})
		if transitionError != nil {
			_ = coordinator.leaveEarly(requestContext, exit)
			return true, store.HarnessReviewSnapshot{}, nil, transitionError
		}
	}

	stopSnapshot, stopError, stopped := coordinator.runCoordinatorAutoFix(requestContext, state, BlockerStepQA, store.HarnessStageQA, revision, "", "", fixSummary, fixFindings, "Address QA findings within Grant scope and re-run")
	if stopped {
		return true, stopSnapshot, nil, stopError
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
		TriedExecutors: st.in.ctoTriedExecutors, CleanSessionUsed: st.in.ctoCleanSessionUsed, askingTurn: st.in.askingTurn,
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

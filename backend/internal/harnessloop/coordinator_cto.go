package harnessloop

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/google/uuid"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

type ctoArbitrationParams struct {
	SessionID                 domain.SessionID
	ProjectID                 string
	WorktreePath              string
	HasGrant                  bool
	Grant                     store.HarnessGrant
	Snap                      store.HarnessReviewSnapshot
	RunID                     string
	QARoundID                 string
	Revision                  string
	ExecProvider              string
	ExecModel                 string
	ExecEffort                string
	RevProvider               string
	RevModel                  string
	StudioCtx                 studioRuntimeContext
	FallbackCandidates        []store.HarnessRoleEndpoint
	ExcludedProvidersOrModels []store.HarnessRoleEndpoint
	TriedExecutors            []store.HarnessRoleEndpoint
	CleanSessionUsed          bool
	AutoCTOFn                 func(ctx context.Context, req CTORequest) (CTOResult, error)
	AutoFixFn                 func(ctx context.Context, req FixRequest) error
	AutoFixFreshSessionFn     func(ctx context.Context, req FreshSessionFixRequest) error
	VerifyQAFn                func(ctx context.Context, req QARequest, res QAResult) error
	ShouldStopFn              func() bool
	askingTurn                string // see TriggerReviewInput.WorkerWaits
}

// exitOfRepair is the end of a repair that the CTO had asked for and that failed.
func (params ctoArbitrationParams) exitOfRepair(repairRunID, reason string) earlyExit {
	return earlyExit{
		sessionID: params.SessionID, runID: repairRunID, place: placeOf(params.ProjectID, params.StudioCtx), step: BlockerStepQA, reason: reason,
	}
}

type ctoRetryOutcome struct {
	SwitchedEndpoint *store.HarnessRoleEndpoint
	TriedExecutors   []store.HarnessRoleEndpoint
	CleanSessionUsed bool
}

func (c *Coordinator) canAttemptCTOArbitration(
	ctx context.Context,
	sid domain.SessionID,
	projectID string,
	hasGrant bool,
	grant store.HarnessGrant,
	studioCtx studioRuntimeContext,
	snap store.HarnessReviewSnapshot,
	execProvider, execModel, revProvider, revModel string,
	hasFreshHook bool,
	in TriggerReviewInput,
) bool {
	retriesUsed, cntErr := c.Store.CountCTORetriesSinceLastPass(ctx, sid)
	if cntErr != nil {
		return false
	}
	if retriesUsed < store.HarnessMaxCTORetries {
		return true
	}
	if !hasFreshHook {
		return false
	}
	stats, statsErr := c.Store.CTOStagnationStats(ctx, sid)
	if statsErr != nil || stats.TotalCTORetries >= store.HarnessMaxTotalCTORetries {
		return false
	}
	currentExec := store.HarnessRoleEndpoint{Provider: execProvider, Model: execModel}
	candidates := c.resolveExecutorFallbackCandidates(ctx, projectID, sid, hasGrant, grant, studioCtx, execProvider, in.FallbackCandidates)
	excluded := c.resolveFourPolarExcludedEndpoints(ctx, projectID, sid, hasGrant, grant, revProvider, revModel, "", "", in.ExcludedProvidersOrModels)
	tried := collectTriedExecutorsSinceLastPass(snap, currentExec, in.ctoTriedExecutors)
	_, hasNext := SelectNextFallbackExecutor(currentExec, candidates, excluded, tried)
	return hasNext
}

func (c *Coordinator) tryCTOArbitration(
	ctx context.Context,
	params ctoArbitrationParams,
) (store.HarnessReviewSnapshot, string, ctoRetryOutcome, error) {
	sid := params.SessionID
	worktreePath := params.WorktreePath
	snap := params.Snap
	runID := params.RunID
	qaRoundID := params.QARoundID
	rev := params.Revision
	execProvider := params.ExecProvider
	execModel := params.ExecModel
	execEffort := params.ExecEffort
	revProvider := params.RevProvider
	revModel := params.RevModel
	studioCtx := params.StudioCtx
	autoCTOFn := params.AutoCTOFn
	autoFixFn := params.AutoFixFn
	autoFixFreshFn := params.AutoFixFreshSessionFn
	verifyQAFn := params.VerifyQAFn
	shouldStopFn := params.ShouldStopFn

	outcome := ctoRetryOutcome{
		TriedExecutors:   append([]store.HarnessRoleEndpoint(nil), params.TriedExecutors...),
		CleanSessionUsed: params.CleanSessionUsed,
	}

	if strings.TrimSpace(runID) == "" {
		runID = uuid.NewString()
	}
	if rev == "" {
		rev = snap.State.CurrentRevision
	}
	var lastSummary string
	var lastFindings []store.HarnessReviewFinding
	for i := len(snap.Rounds) - 1; i >= 0; i-- {
		rd := snap.Rounds[i]
		if strings.EqualFold(rd.Stage, store.HarnessStageQA) || strings.EqualFold(rd.Stage, store.HarnessStageReview) {
			if lastSummary == "" {
				lastSummary = rd.Summary
			}
			if len(lastFindings) == 0 && len(rd.Findings) > 0 {
				lastFindings = rd.Findings
			}
			break
		}
	}
	if strings.TrimSpace(lastSummary) == "" {
		lastSummary = snap.State.NeedsYouReason
	}

	stagnation, _ := c.Store.CTOStagnationStats(ctx, sid)
	ctoRetryCount := stagnation.TotalCTORetries
	_, _ = c.Store.StartCTOArbitration(context.WithoutCancel(ctx), sid)

	ctoWatchCfg := c.buildRoleWatchdogConfig(sid, studioCtx, WatchdogRoleCTO, nil)
	ctoRes, err := retryTransient(ctx, c.retryBackoff(), shouldStopFn, func() (CTOResult, error) {
		return RunWithRoleWatchdog(ctx, ctoWatchCfg, func(turnCtx context.Context) (CTOResult, error) {
			return autoCTOFn(turnCtx, CTORequest{
				SessionID:            sid,
				RunID:                runID,
				QARoundID:            qaRoundID,
				Revision:             rev,
				WorktreePath:         worktreePath,
				QAFailCount:          snap.State.QAFailCount,
				LastSummary:          lastSummary,
				LastFindings:         lastFindings,
				RepeatedSameError:    stagnation.RepeatedSameError,
				ConsecutiveSameError: stagnation.ConsecutiveSameError,
				PriorQASummaries:     stagnation.RecentQASummaries,
				ExecutorProvider:     execProvider,
				ExecutorModel:        execModel,
				ReviewerProvider:     revProvider,
				ReviewerModel:        revModel,
			})
		}, nil, nil)
	})
	if err != nil {
		if errors.Is(err, ErrCutoffReached) {
			return snap, CTODecisionEscalateOwner, outcome, ErrCutoffReached
		}
		reason := FormatStructuredBlocker(BlockerStepQA, fmt.Sprintf("CTO arbitration could not complete: %v", err), "Review QA findings and resolve manually", BlockerActorOwner)
		_, _ = c.Store.ApplyCTOArbitrationDecision(context.WithoutCancel(ctx), store.ApplyCTOArbitrationInput{
			SessionID:   sid,
			RunID:       runID,
			Revision:    rev,
			Status:      store.HarnessRoundStatusCTOEscalate,
			Summary:     reason,
			CTOProvider: ctoRes.Provider,
			CTOModel:    ctoRes.Model,
		})
		updated, _ := c.Store.GetHarnessReviewSnapshot(context.WithoutCancel(ctx), sid)
		return updated, CTODecisionEscalateOwner, outcome, nil
	}

	decision := strings.ToUpper(strings.TrimSpace(ctoRes.Decision))
	if decision == CTODecisionApprove && verifyQAFn != nil && !c.realAppChecked(snap, runID, qaRoundID, rev) {
		uatWatchCfg := c.buildRoleWatchdogConfig(sid, studioCtx, WatchdogRoleRealAppUAT, nil)
		_, vErr := RunWithRoleWatchdog(ctx, uatWatchCfg, func(turnCtx context.Context) (struct{}, error) {
			return struct{}{}, verifyQAFn(turnCtx, QARequest{
				PackID:              studioCtx.PackID,
				SessionID:           sid,
				RunID:               runID,
				QARoundID:           qaRoundID,
				Revision:            rev,
				WorktreePath:        worktreePath,
				GuildID:             studioCtx.GuildID,
				DAGNodeID:           studioCtx.DAGNodeID,
				QualityContractID:   studioCtx.QualityContractID,
				VerificationProfile: studioCtx.VerificationProfile,
				ExecutorProvider:    execProvider,
				ExecutorModel:       execModel,
				ReviewerProvider:    revProvider,
				ReviewerModel:       revModel,
			}, QAResult{Status: store.HarnessRoundStatusPass, Summary: ctoRes.Reason})
		}, nil, nil)
		if vErr != nil {
			if !isRealAppConfigError(vErr) && (autoFixFn != nil || autoFixFreshFn != nil) {
				decision = CTODecisionRetryFix
				ctoRes.Guidance = strings.TrimSpace(ctoRes.Guidance + "\nReal-app verification failed: " + vErr.Error())
			} else {
				decision = CTODecisionEscalateOwner
				ctoRes.Reason = FormatStructuredBlocker(BlockerStepQA, fmt.Sprintf("CTO approve blocked by real-app check: %v", vErr), "Resolve real-app verification and re-run", BlockerActorOwner)
			}
		} else {
			c.markRealAppVerified(qaRoundID, rev)
		}
	}

	// WARNING: Arbitration cannot waive a changed worktree or accept worker-authored proof.
	if decision == CTODecisionApprove {
		_, drifted, revisionError := VerifyWorktreeRevisionWithOptions(ctx, worktreePath, rev, studioCtx.IgnoreGlobs)
		if revisionError != nil || drifted {
			decision = CTODecisionEscalateOwner
			ctoRes.Reason = FormatStructuredBlocker(BlockerStepQA, "Cannot verify the reviewed revision", "Restore the worktree and retry", BlockerActorOwner)
		} else {
			evidence, checked := c.verifySubmitQALayer2Evidence(ctx, sid, params.ProjectID, runID, worktreePath, rev, studioCtx, SubmitQAInput{QARoundID: qaRoundID})
			if checked && !evidence.Passed {
				decision = CTODecisionEscalateOwner
				ctoRes.Reason = evidenceBlocker(evidence.Summary, studioCtx.RequiredEvidenceKinds)
			}
		}
	}

	var fallbackExhaustedReason string

	switch decision {
	case CTODecisionApprove:
		if _, appErr := c.Store.ApplyCTOArbitrationDecision(context.WithoutCancel(ctx), store.ApplyCTOArbitrationInput{
			SessionID:   sid,
			RunID:       runID,
			Revision:    rev,
			Status:      store.HarnessRoundStatusCTOApprove,
			Summary:     firstNonEmpty(ctoRes.Reason, "CTO approved after reviewing QA findings"),
			CTOProvider: ctoRes.Provider,
			CTOModel:    ctoRes.Model,
		}); appErr != nil {
			return snap, CTODecisionEscalateOwner, outcome, appErr
		}
		postSnap, _ := c.Store.GetHarnessReviewSnapshot(context.WithoutCancel(ctx), sid)
		return c.verifyPostQAPassWorktreeWithOptions(context.WithoutCancel(ctx), sid, worktreePath, runID, qaRoundID, rev, studioCtx.IgnoreGlobs, postSnap), CTODecisionApprove, outcome, nil

	case CTODecisionRetryFix:
		if autoFixFn == nil && autoFixFreshFn == nil {
			break
		}
		ctoSummary := firstNonEmpty(ctoRes.Reason, "CTO instructed targeted Executor retry")
		if g := strings.TrimSpace(ctoRes.Guidance); g != "" {
			ctoSummary += "\n\nCTO Guidance:\n" + g
		}

		preferFreshSession := autoFixFreshFn != nil && (stagnation.RepeatedSameError || ctoRetryCount >= 1 || autoFixFn == nil)
		if preferFreshSession {
			currentExec := store.HarnessRoleEndpoint{Provider: execProvider, Model: execModel}
			candidates := c.resolveExecutorFallbackCandidates(ctx, params.ProjectID, sid, params.HasGrant, params.Grant, studioCtx, execProvider, params.FallbackCandidates)
			excluded := c.resolveFourPolarExcludedEndpoints(ctx, params.ProjectID, sid, params.HasGrant, params.Grant, revProvider, revModel, ctoRes.Provider, ctoRes.Model, params.ExcludedProvidersOrModels)
			tried := collectTriedExecutorsSinceLastPass(snap, currentExec, outcome.TriedExecutors)

			selectedFallback, hasFallback := SelectNextFallbackExecutor(currentExec, candidates, excluded, tried)
			canCleanSessionCurrent := !hasFallback &&
				len(candidates) == 0 &&
				!outcome.CleanSessionUsed &&
				ctoRetryCount == 0 &&
				!isExcludedRoleEndpoint(currentExec, excluded)

			if !hasFallback && !canCleanSessionCurrent {
				fallbackExhaustedReason = fmt.Sprintf(
					"%s after %d CTO retries (tried=%d, candidates=%d): %s",
					ErrCTOFallbackExhausted.Error(),
					ctoRetryCount,
					len(tried),
					len(candidates),
					firstNonEmpty(ctoRes.Reason, lastSummary, "repeated failure unresolved"),
				)
				if g := strings.TrimSpace(ctoRes.Guidance); g != "" {
					fallbackExhaustedReason += " | CTO Guidance: " + g
				}
				break
			}

			targetExec := currentExec
			if hasFallback {
				targetExec = selectedFallback
			} else {
				outcome.CleanSessionUsed = true
			}

			if _, appErr := c.Store.ApplyCTOArbitrationDecision(context.WithoutCancel(ctx), store.ApplyCTOArbitrationInput{
				SessionID:   sid,
				RunID:       runID,
				Revision:    rev,
				Status:      store.HarnessRoundStatusCTORetry,
				Summary:     ctoSummary,
				CTOProvider: ctoRes.Provider,
				CTOModel:    ctoRes.Model,
			}); appErr != nil {
				return snap, CTODecisionEscalateOwner, outcome, appErr
			}

			fixRunID := uuid.NewString()
			if _, acqErr := c.Store.AcquireHarnessRun(ctx, store.AcquireHarnessRunInput{
				SessionID:        sid,
				RunID:            fixRunID,
				Stage:            store.HarnessStageFix,
				Revision:         rev,
				GuildID:          studioCtx.GuildID,
				ExecutorProvider: targetExec.Provider,
				ExecutorModel:    targetExec.Model,
				ReviewerProvider: revProvider,
				ReviewerModel:    revModel,
			}); acqErr != nil {
				return snap, CTODecisionEscalateOwner, outcome, acqErr
			}
			defer c.noteAskingTurn(fixRunID, params.askingTurn)()

			repeatedSummary := strings.TrimSpace(lastSummary)
			if repeatedSummary == "" && len(stagnation.RecentQASummaries) > 0 {
				repeatedSummary = stagnation.RecentQASummaries[len(stagnation.RecentQASummaries)-1]
			}

			freshReq := FreshSessionFixRequest{
				SessionID:                 sid,
				ProjectID:                 domain.ProjectID(params.ProjectID),
				WorktreePath:              worktreePath,
				RunID:                     fixRunID,
				GuildID:                   studioCtx.GuildID,
				DAGNodeID:                 studioCtx.DAGNodeID,
				QualityContractID:         studioCtx.QualityContractID,
				AllowedScope:              params.Grant.Scope,
				AllowedMCPServers:         studioCtx.AllowedMCPServers,
				ExperiencePromptBlock:     studioCtx.ExperiencePromptBlock,
				LeaseEnvVars:              studioCtx.LeaseEnvVars,
				CurrentProvider:           execProvider,
				CurrentModel:              execModel,
				CurrentEffort:             execEffort,
				SelectedFallback:          targetExec,
				HasFallbackSwitch:         hasFallback,
				FallbackCandidates:        candidates,
				ExcludedProvidersOrModels: excluded,
				TriedExecutors:            tried,
				CTODirective:              ctoSummary,
				RepeatedErrorSummary:      repeatedSummary,
				Findings:                  lastFindings,
				StagnationStats:           stagnation,
				Attempt:                   ctoRetryCount + 1,
			}

			if _, fixErr := retryTransient(ctx, c.retryBackoff(), shouldStopFn, func() (struct{}, error) {
				return struct{}{}, autoFixFreshFn(ctx, freshReq)
			}); fixErr != nil {
				reason := FormatStructuredBlocker(BlockerStepQA, fmt.Sprintf("Fresh-session Executor retry after CTO arbitration failed: %v", fixErr), "Address QA findings within Grant scope and re-run", BlockerActorExecutor)
				updated, _ := c.leaveEarlyWithSnapshot(ctx, params.exitOfRepair(fixRunID, reason))
				return updated, CTODecisionEscalateOwner, outcome, nil
			}
			_, _ = c.Store.ReleaseHarnessRunLock(context.WithoutCancel(ctx), sid, fixRunID)
			outcome.TriedExecutors = appendUniqueRoleEndpoint(tried, targetExec)
			if hasFallback {
				epCopy := targetExec
				outcome.SwitchedEndpoint = &epCopy
			}
			updated, _ := c.Store.GetHarnessReviewSnapshot(context.WithoutCancel(ctx), sid)
			return updated, CTODecisionRetryFix, outcome, nil
		}

		if autoFixFn == nil {
			break
		}
		if _, appErr := c.Store.ApplyCTOArbitrationDecision(context.WithoutCancel(ctx), store.ApplyCTOArbitrationInput{
			SessionID:   sid,
			RunID:       runID,
			Revision:    rev,
			Status:      store.HarnessRoundStatusCTORetry,
			Summary:     ctoSummary,
			CTOProvider: ctoRes.Provider,
			CTOModel:    ctoRes.Model,
		}); appErr != nil {
			return snap, CTODecisionEscalateOwner, outcome, appErr
		}
		fixRunID := uuid.NewString()
		if _, acqErr := c.Store.AcquireHarnessRun(ctx, store.AcquireHarnessRunInput{
			SessionID:        sid,
			RunID:            fixRunID,
			Stage:            store.HarnessStageFix,
			Revision:         rev,
			GuildID:          studioCtx.GuildID,
			ExecutorProvider: execProvider,
			ExecutorModel:    execModel,
			ReviewerProvider: revProvider,
			ReviewerModel:    revModel,
		}); acqErr != nil {
			return snap, CTODecisionEscalateOwner, outcome, acqErr
		}
		defer c.noteAskingTurn(fixRunID, params.askingTurn)()
		if _, fixErr := retryTransient(ctx, c.retryBackoff(), shouldStopFn, func() (struct{}, error) {
			return struct{}{}, autoFixFn(ctx, FixRequest{
				SessionID:             sid,
				WorktreePath:          worktreePath,
				Stage:                 store.HarnessStageQA,
				Revision:              rev,
				Summary:               ctoSummary,
				Findings:              lastFindings,
				GuildID:               studioCtx.GuildID,
				DAGNodeID:             studioCtx.DAGNodeID,
				QualityContractID:     studioCtx.QualityContractID,
				AllowedMCPServers:     studioCtx.AllowedMCPServers,
				RequiredEvidenceKinds: studioCtx.RequiredEvidenceKinds,
				ExperiencePromptBlock: studioCtx.ExperiencePromptBlock,
				LeaseEnvVars:          studioCtx.LeaseEnvVars,
				ExecutorProvider:      execProvider,
				ExecutorModel:         execModel,
				ExecutorEffort:        execEffort,
			})
		}); fixErr != nil {
			reason := FormatStructuredBlocker(BlockerStepQA, fmt.Sprintf("Executor retry after CTO arbitration failed: %v", fixErr), "Address QA findings within Grant scope and re-run", BlockerActorExecutor)
			updated, _ := c.leaveEarlyWithSnapshot(ctx, params.exitOfRepair(fixRunID, reason))
			return updated, CTODecisionEscalateOwner, outcome, nil
		}
		_, _ = c.Store.ReleaseHarnessRunLock(context.WithoutCancel(ctx), sid, fixRunID)
		updated, _ := c.Store.GetHarnessReviewSnapshot(context.WithoutCancel(ctx), sid)
		return updated, CTODecisionRetryFix, outcome, nil
	}

	escReason := firstNonEmpty(fallbackExhaustedReason, ctoRes.Reason, snap.State.NeedsYouReason, "CTO escalated QA findings to Owner")
	_, _ = c.Store.ApplyCTOArbitrationDecision(context.WithoutCancel(ctx), store.ApplyCTOArbitrationInput{
		SessionID:   sid,
		RunID:       runID,
		Revision:    rev,
		Status:      store.HarnessRoundStatusCTOEscalate,
		Summary:     escReason,
		CTOProvider: ctoRes.Provider,
		CTOModel:    ctoRes.Model,
	})
	updated, _ := c.Store.GetHarnessReviewSnapshot(context.WithoutCancel(ctx), sid)
	return updated, CTODecisionEscalateOwner, outcome, nil
}

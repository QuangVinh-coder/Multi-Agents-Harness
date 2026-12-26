package harnessloop

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// SubmitQA records a QA verdict fenced by runID, qaRoundID, and expectedRevision,
// enforcing worktree revision integrity, real-app verification, and Hinge 3 Layer-2 trusted evidence producers.
func (c *Coordinator) SubmitQA(ctx context.Context, in SubmitQAInput) (store.HarnessReviewSnapshot, error) {
	if c == nil || c.Store == nil {
		return store.HarnessReviewSnapshot{}, errors.New("review store is required")
	}
	sid := domain.SessionID(strings.TrimSpace(string(in.SessionID)))
	if sid == "" {
		return store.HarnessReviewSnapshot{}, errors.New("sessionId is required")
	}

	snapBefore, err := c.Store.GetHarnessReviewSnapshot(ctx, sid)
	if err != nil {
		return store.HarnessReviewSnapshot{}, err
	}

	runID := strings.TrimSpace(in.RunID)
	if runID == "" {
		runID = snapBefore.State.ActiveRunID
	}
	expectedRev := strings.TrimSpace(in.ExpectedRevision)
	if expectedRev == "" {
		expectedRev = snapBefore.State.CurrentRevision
	}

	qaRoundID := strings.TrimSpace(in.QARoundID)
	if runID == "" {
		return store.HarnessReviewSnapshot{}, store.ErrHarnessStaleRun
	}
	if snapBefore.State.ReviewStatus == store.HarnessReviewStatusStale || snapBefore.State.ReviewStatus == store.HarnessReviewStatusNeedsYou {
		return store.HarnessReviewSnapshot{}, store.ErrHarnessStaleRun
	}
	if snapBefore.State.ActiveRunID != "" && snapBefore.State.ActiveRunID != runID {
		return store.HarnessReviewSnapshot{}, store.ErrHarnessStaleRun
	}
	if expectedRev != "" && snapBefore.State.CurrentRevision != "" && expectedRev != snapBefore.State.CurrentRevision {
		return store.HarnessReviewSnapshot{}, store.ErrHarnessStaleRun
	}
	if qaRoundID != "" && snapBefore.State.ActiveQARoundID != "" && qaRoundID != snapBefore.State.ActiveQARoundID {
		return store.HarnessReviewSnapshot{}, store.ErrHarnessStaleRun
	}

	isActiveQARound := snapBefore.State.ActiveRunID == runID &&
		(strings.EqualFold(snapBefore.State.ActiveStage, store.HarnessStageQA) ||
			strings.EqualFold(snapBefore.State.ActiveStage, store.HarnessStageReview))
	if !isActiveQARound && qaRoundID == "" {
		return store.HarnessReviewSnapshot{}, store.ErrHarnessStaleRun
	}

	status := normalizeQAStatus(in.Status)
	summary := in.Summary
	findings := append([]store.HarnessReviewFinding(nil), in.Findings...)
	if status == store.HarnessRoundStatusQABlocked {
		return store.HarnessReviewSnapshot{}, errors.New("QA_BLOCKED must be recorded by the coordinator after reviewer cleanup")
	}
	readOnlyAudit := false
	var submitGrant store.HarnessGrant
	if grant, gErr := c.Store.GetHarnessGrant(ctx, sid); gErr == nil {
		submitGrant = grant
		if IsReadOnlyAuditScope(grant.Scope) {
			readOnlyAudit = true
		}
	}
	sess, found, sessErr := c.Store.GetSession(ctx, sid)
	var submitProjectID string
	var submitWT string
	if found {
		submitProjectID = string(sess.ProjectID)
		submitWT = sess.Metadata.WorkspacePath
	}
	submitStudioCtx := c.resolveStudioRuntimeContext(ctx, submitProjectID, sid, submitWT, submitGrant, snapBefore.State, TriggerReviewInput{
		SessionID:                    sid,
		BatchID:                      in.BatchID,
		AcceptanceCriteria:           in.AcceptanceCriteria,
		RequiredEvidenceKinds:        in.RequiredEvidenceKinds,
		EnforceTrustedProducerLayer2: in.EnforceTrustedProducerLayer2,
		TrustedProducerEvidenceKinds: in.TrustedProducerEvidenceKinds,
	})
	cleanupReq := QARequest{
		SessionID:           sid,
		RunID:               runID,
		QARoundID:           qaRoundID,
		Revision:            expectedRev,
		WorktreePath:        submitWT,
		GuildID:             submitStudioCtx.GuildID,
		DAGNodeID:           submitStudioCtx.DAGNodeID,
		QualityContractID:   submitStudioCtx.QualityContractID,
		VerificationProfile: submitStudioCtx.VerificationProfile,
	}

	if isActiveQARound {
		if status == store.HarnessRoundStatusPass {
			if sessErr != nil {
				if _, markErr := c.Store.MarkNeedsYouKeepLockForRound(context.WithoutCancel(ctx), sid, runID, qaRoundID, expectedRev, FormatStructuredBlocker(BlockerStepQA, fmt.Sprintf("Cannot verify worktree before QA_PASS: %v", sessErr), "Restore session metadata/worktree and re-run QA", BlockerActorOwner), nil); markErr != nil {
					return store.HarnessReviewSnapshot{}, markErr
				}
				_ = cleanupAndReleaseForRound(context.WithoutCancel(ctx), c.Store, c.CleanupReviewerFn, sid, runID, qaRoundID, cleanupReq)
				return store.HarnessReviewSnapshot{}, sessErr
			}
			if !found {
				if _, markErr := c.Store.MarkNeedsYouKeepLockForRound(context.WithoutCancel(ctx), sid, runID, qaRoundID, expectedRev, FormatStructuredBlocker(BlockerStepQA, "Session not found when verifying worktree before QA_PASS", "Restore session worktree and re-run QA", BlockerActorOwner), nil); markErr != nil {
					return store.HarnessReviewSnapshot{}, markErr
				}
				_ = cleanupAndReleaseForRound(context.WithoutCancel(ctx), c.Store, c.CleanupReviewerFn, sid, runID, qaRoundID, cleanupReq)
				return store.HarnessReviewSnapshot{}, ErrSessionNotFound
			}
			actualRev, drifted, revErr := VerifyWorktreeRevisionWithOptions(ctx, sess.Metadata.WorkspacePath, expectedRev, submitStudioCtx.IgnoreGlobs)
			if revErr != nil {
				if _, markErr := c.Store.MarkNeedsYouKeepLockForRound(context.WithoutCancel(ctx), sid, runID, qaRoundID, expectedRev, FormatStructuredBlocker(BlockerStepQA, fmt.Sprintf("Cannot verify worktree revision before QA_PASS: %v", revErr), "Restore valid git worktree and re-run QA", BlockerActorOwner), nil); markErr != nil {
					return store.HarnessReviewSnapshot{}, markErr
				}
				_ = cleanupAndReleaseForRound(context.WithoutCancel(ctx), c.Store, c.CleanupReviewerFn, sid, runID, qaRoundID, cleanupReq)
				return store.HarnessReviewSnapshot{}, revErr
			}
			if drifted {
				if _, markErr := c.Store.MarkStaleKeepLockForRound(context.WithoutCancel(ctx), sid, runID, qaRoundID, expectedRev, actualRev, "worktree modified before QA verdict"); markErr != nil {
					return store.HarnessReviewSnapshot{}, markErr
				}
				_ = cleanupAndReleaseForRound(context.WithoutCancel(ctx), c.Store, c.CleanupReviewerFn, sid, runID, qaRoundID, cleanupReq)
				return store.HarnessReviewSnapshot{}, store.ErrHarnessStaleRun
			}
			if c.DefaultVerifyQARealAppFn != nil && !c.isRealAppVerified(cleanupReq.QARoundID, cleanupReq.Revision) {
				uatWatchCfg := c.buildRoleWatchdogConfig(sid, submitStudioCtx, WatchdogRoleRealAppUAT, nil)
				_, vErr := RunWithRoleWatchdog(ctx, uatWatchCfg, func(turnCtx context.Context) (struct{}, error) {
					return struct{}{}, c.DefaultVerifyQARealAppFn(turnCtx, cleanupReq, QAResult{
						Status:   status,
						Summary:  summary,
						Findings: findings,
					})
				}, nil, nil)
				if vErr != nil {
					canRouteToFix := !isRealAppConfigError(vErr) &&
						!readOnlyAudit &&
						c.hasAutoFix(sid, runID) &&
						(snapBefore.State.QAFailCount+1 < store.HarnessEscalationCap)
					if canRouteToFix {
						status = store.HarnessRoundStatusQAFail
						realAppSummary := fmt.Sprintf("Real-app verification failed: %v", vErr)
						if strings.TrimSpace(summary) != "" {
							summary = summary + "; " + realAppSummary
						} else {
							summary = realAppSummary
						}
						findings = append(findings, store.HarnessReviewFinding{
							ID:          "REAL_APP_TEST_FAILED",
							Severity:    "HIGH",
							Tier:        "TIER_B",
							Title:       "Real-app test verification failed",
							Description: vErr.Error(),
							Suggestion:  "Fix the failing real-app test / runtime behavior within your Grant scope.",
						})
					} else {
						actor := BlockerActorExecutor
						nextCond := "Fix failing real-app verification within Grant scope and re-run QA"
						if isRealAppConfigError(vErr) {
							actor = BlockerActorOwner
							nextCond = "Configure project real_app_test_cmd or restore worktree state and re-run QA"
						}
						if _, markErr := c.Store.MarkNeedsYouKeepLockForRound(context.WithoutCancel(ctx), sid, runID, qaRoundID, expectedRev, FormatStructuredBlocker(BlockerStepQA, fmt.Sprintf("QA real-app verification required before Ready: %v", vErr), nextCond, actor), nil); markErr != nil {
							return store.HarnessReviewSnapshot{}, markErr
						}
						_ = cleanupAndReleaseForRound(context.WithoutCancel(ctx), c.Store, c.CleanupReviewerFn, sid, runID, qaRoundID, cleanupReq)
						return store.HarnessReviewSnapshot{}, vErr
					}
				} else {
					c.markRealAppVerified(cleanupReq.QARoundID, cleanupReq.Revision)
					postVerifyRev, postDrifted, postRevErr := VerifyWorktreeRevisionWithOptions(ctx, sess.Metadata.WorkspacePath, expectedRev, submitStudioCtx.IgnoreGlobs)
					if postRevErr != nil {
						if _, markErr := c.Store.MarkNeedsYouKeepLockForRound(context.WithoutCancel(ctx), sid, runID, qaRoundID, expectedRev, FormatStructuredBlocker(BlockerStepQA, fmt.Sprintf("Cannot verify worktree revision after QA real-app check: %v", postRevErr), "Restore valid git worktree and re-run QA", BlockerActorOwner), nil); markErr != nil {
							return store.HarnessReviewSnapshot{}, markErr
						}
						_ = cleanupAndReleaseForRound(context.WithoutCancel(ctx), c.Store, c.CleanupReviewerFn, sid, runID, qaRoundID, cleanupReq)
						return store.HarnessReviewSnapshot{}, postRevErr
					}
					if postDrifted {
						if _, markErr := c.Store.MarkStaleKeepLockForRound(context.WithoutCancel(ctx), sid, runID, qaRoundID, expectedRev, postVerifyRev, "worktree modified during QA real-app verification"); markErr != nil {
							return store.HarnessReviewSnapshot{}, markErr
						}
						_ = cleanupAndReleaseForRound(context.WithoutCancel(ctx), c.Store, c.CleanupReviewerFn, sid, runID, qaRoundID, cleanupReq)
						return store.HarnessReviewSnapshot{}, store.ErrHarnessStaleRun
					}
				}
			}

			// Hinge 3: Enforce Layer-2 trusted evidence producer (harness_runner / independent_qa) before accepting QA_PASS!
			if status == store.HarnessRoundStatusPass {
				if l2Res, checked := c.verifySubmitQALayer2Evidence(ctx, sid, submitProjectID, runID, sess.Metadata.WorkspacePath, expectedRev, submitStudioCtx, in); checked && !l2Res.Passed {
					reason := FormatStructuredBlocker(BlockerStepQA, l2Res.Summary, "Capture required Layer-2 evidence via harness_runner or independent_qa and re-run QA", BlockerActorExecutor)
					if _, markErr := c.Store.MarkNeedsYouKeepLockForRound(context.WithoutCancel(ctx), sid, runID, qaRoundID, expectedRev, reason, nil); markErr != nil {
						return store.HarnessReviewSnapshot{}, markErr
					}
					_ = cleanupAndReleaseForRound(context.WithoutCancel(ctx), c.Store, c.CleanupReviewerFn, sid, runID, qaRoundID, cleanupReq)
					return store.HarnessReviewSnapshot{}, fmt.Errorf("%w: %s", ErrAntimockRejected, l2Res.Summary)
				}
			}
		} else if sessErr == nil && found && strings.TrimSpace(sess.Metadata.WorkspacePath) != "" {
			actualRev, drifted, revErr := VerifyWorktreeRevisionWithOptions(ctx, sess.Metadata.WorkspacePath, expectedRev, submitStudioCtx.IgnoreGlobs)
			if revErr != nil {
				if _, markErr := c.Store.MarkNeedsYouKeepLockForRound(context.WithoutCancel(ctx), sid, runID, qaRoundID, expectedRev, FormatStructuredBlocker(BlockerStepQA, fmt.Sprintf("Cannot verify worktree revision before QA verdict: %v", revErr), "Restore valid git worktree and re-run QA", BlockerActorOwner), nil); markErr != nil {
					return store.HarnessReviewSnapshot{}, markErr
				}
				_ = cleanupAndReleaseForRound(context.WithoutCancel(ctx), c.Store, c.CleanupReviewerFn, sid, runID, qaRoundID, cleanupReq)
				return store.HarnessReviewSnapshot{}, revErr
			}
			if drifted {
				if _, markErr := c.Store.MarkStaleKeepLockForRound(context.WithoutCancel(ctx), sid, runID, qaRoundID, expectedRev, actualRev, "worktree modified before QA verdict"); markErr != nil {
					return store.HarnessReviewSnapshot{}, markErr
				}
				_ = cleanupAndReleaseForRound(context.WithoutCancel(ctx), c.Store, c.CleanupReviewerFn, sid, runID, qaRoundID, cleanupReq)
				return store.HarnessReviewSnapshot{}, store.ErrHarnessStaleRun
			}
		}
	}

	if status == store.HarnessRoundStatusQAFail && !readOnlyAudit && c.hasAutoFix(sid, runID) && snapBefore.State.QAFailCount+1 < store.HarnessEscalationCap {
		_, err = c.Store.TransitionHarnessStage(ctx, store.TransitionHarnessStageInput{
			SessionID:            sid,
			RunID:                runID,
			QARoundID:            qaRoundID,
			NextStage:            store.HarnessStageFix,
			NextGuildID:          submitStudioCtx.GuildID,
			ExpectedRevision:     expectedRev,
			PreviousRoundStatus:  status,
			PreviousRoundSummary: summary,
			PreviousFindings:     findings,
		})
	} else {
		_, err = c.Store.CompleteHarnessRun(ctx, store.CompleteHarnessRunInput{
			SessionID:        sid,
			RunID:            runID,
			QARoundID:        qaRoundID,
			ExpectedRevision: expectedRev,
			Status:           status,
			Summary:          summary,
			Findings:         findings,
		})
	}
	if err != nil {
		return store.HarnessReviewSnapshot{}, err
	}

	traceStatus := TraceStatusPass
	if status != store.HarnessRoundStatusPass {
		traceStatus = TraceStatusFail
	}
	recordBatchTrace(ctx, c.Store, store.AppendHarnessBatchTraceInput{
		ProjectID: domain.ProjectID(submitProjectID),
		BatchID:   firstNonEmptyStr(in.BatchID, submitStudioCtx.BatchID),
		NodeID:    submitStudioCtx.DAGNodeID,
		SessionID: sid,
		RunID:     runID,
		RoundID:   qaRoundID,
		PhaseNo:   submitStudioCtx.CurrentPhase,
		StepKind:  TraceStepQAVerdict,
		Status:    traceStatus,
		ActorRole: "QA_VERIFIER",
		Revision:  expectedRev,
		Payload:   map[string]any{"status": status, "summary": summary, "findingsCount": len(findings)},
	})

	finalSnap, finalErr := c.Store.GetHarnessReviewSnapshot(ctx, sid)
	if finalErr == nil {
		c.syncStudioDAGNodeStatus(context.WithoutCancel(ctx), submitStudioCtx.DAGNodeID, finalSnap)
	}
	return finalSnap, finalErr
}

func (c *Coordinator) verifyPostQAPassWorktree(
	ctx context.Context,
	sid domain.SessionID,
	worktreePath string,
	expectedRunID string,
	expectedQARoundID string,
	expectedRev string,
	snap store.HarnessReviewSnapshot,
) store.HarnessReviewSnapshot {
	return c.verifyPostQAPassWorktreeWithOptions(ctx, sid, worktreePath, expectedRunID, expectedQARoundID, expectedRev, nil, snap)
}

func (c *Coordinator) verifyPostQAPassWorktreeWithOptions(
	ctx context.Context,
	sid domain.SessionID,
	worktreePath string,
	expectedRunID string,
	expectedQARoundID string,
	expectedRev string,
	ignoreGlobs []string,
	snap store.HarnessReviewSnapshot,
) store.HarnessReviewSnapshot {
	expectedRunID = strings.TrimSpace(expectedRunID)
	expectedQARoundID = strings.TrimSpace(expectedQARoundID)
	expectedRev = strings.TrimSpace(expectedRev)
	if expectedRev == "" {
		_, _ = c.Store.MarkNeedsYouIfMatches(ctx, store.MarkNeedsYouIfMatchesInput{
			SessionID:         sid,
			ExpectedRunID:     expectedRunID,
			ExpectedQARoundID: expectedQARoundID,
			ExpectedRevision:  expectedRev,
			Reason:            FormatStructuredBlocker(BlockerStepQA, "QA_PASS missing verified currentRevision", "Re-run QA on a valid worktree revision", BlockerActorOwner),
		})
		if updated, err := c.Store.GetHarnessReviewSnapshot(ctx, sid); err == nil {
			return updated
		}
		return snap
	}
	actualRev, drifted, revErr := VerifyWorktreeRevisionWithOptions(ctx, worktreePath, expectedRev, ignoreGlobs)
	if revErr != nil {
		_, _ = c.Store.MarkNeedsYouIfMatches(ctx, store.MarkNeedsYouIfMatchesInput{
			SessionID:         sid,
			ExpectedRunID:     expectedRunID,
			ExpectedQARoundID: expectedQARoundID,
			ExpectedRevision:  expectedRev,
			Reason:            FormatStructuredBlocker(BlockerStepQA, fmt.Sprintf("Cannot verify worktree after QA_PASS: %v", revErr), "Restore valid git worktree and re-run QA", BlockerActorOwner),
		})
		if updated, err := c.Store.GetHarnessReviewSnapshot(ctx, sid); err == nil {
			return updated
		}
		return snap
	}
	if drifted {
		_, _ = c.Store.MarkStaleIfMatches(ctx, store.MarkStaleIfMatchesInput{
			SessionID:         sid,
			ExpectedRunID:     expectedRunID,
			ExpectedQARoundID: expectedQARoundID,
			ExpectedRevision:  expectedRev,
			CurrentRevision:   actualRev,
			Reason:            "worktree modified after QA_PASS",
		})
		if updated, err := c.Store.GetHarnessReviewSnapshot(ctx, sid); err == nil {
			return updated
		}
		return snap
	}
	if updated, err := c.Store.GetHarnessReviewSnapshot(ctx, sid); err == nil {
		return updated
	}
	return snap
}

func cleanupAndRelease(ctx context.Context, st ReviewStore, cleanupFn func(context.Context, QARequest) error, sid domain.SessionID, runID string, req QARequest) error {
	if cleanupFn != nil {
		if err := cleanupFn(ctx, req); err != nil {
			return err
		}
	}
	if runID != "" {
		if _, err := st.ReleaseHarnessRunLock(ctx, sid, runID); err != nil {
			return err
		}
	}
	return nil
}

func cleanupAndReleaseForRound(ctx context.Context, st ReviewStore, cleanupFn func(context.Context, QARequest) error, sid domain.SessionID, runID, qaRoundID string, req QARequest) error {
	if cleanupFn != nil {
		if err := cleanupFn(ctx, req); err != nil {
			return err
		}
	}
	if runID != "" {
		if _, err := st.ReleaseHarnessRunLockForRound(ctx, sid, runID, qaRoundID); err != nil {
			return err
		}
	}
	return nil
}

func isRealAppConfigError(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, ErrMissingRealAppTestCmd) {
		return true
	}
	msg := strings.ToLower(err.Error())
	if strings.Contains(msg, "real_app_test_cmd") && strings.Contains(msg, "missing") {
		return true
	}
	return strings.Contains(msg, "worktree revision drifted") ||
		strings.Contains(msg, "missing qarounid") ||
		strings.Contains(msg, "store unavailable") ||
		strings.Contains(msg, "session not found")
}

func realAppVerificationKey(qaRoundID, revision string) string {
	r := strings.TrimSpace(qaRoundID)
	rev := strings.TrimSpace(revision)
	if r == "" || rev == "" {
		return ""
	}
	return r + "\x00" + rev
}

func (c *Coordinator) isRealAppVerified(qaRoundID, revision string) bool {
	key := realAppVerificationKey(qaRoundID, revision)
	if key == "" {
		return false
	}
	c.verifyMu.Lock()
	defer c.verifyMu.Unlock()
	_, ok := c.verifiedRealApp[key]
	return ok
}

func (c *Coordinator) markRealAppVerified(qaRoundID, revision string) {
	key := realAppVerificationKey(qaRoundID, revision)
	if key == "" {
		return
	}
	c.verifyMu.Lock()
	defer c.verifyMu.Unlock()
	if c.verifiedRealApp == nil {
		c.verifiedRealApp = make(map[string]struct{})
	}
	c.verifiedRealApp[key] = struct{}{}
}

func normalizeQAStatus(raw string) string {
	switch strings.ToUpper(strings.TrimSpace(raw)) {
	case "QA_PASS", "PASS":
		return store.HarnessRoundStatusPass
	case "QA_FAIL", "FAIL", "CTO_ARBITRATION":
		return store.HarnessRoundStatusQAFail
	default:
		return strings.ToUpper(strings.TrimSpace(raw))
	}
}

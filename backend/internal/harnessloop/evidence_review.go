package harnessloop

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/packs"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// isEvidenceSetupError also recognizes the reason saved on a task card after
// the original error has crossed a store boundary.
func isEvidenceSetupError(failure error) bool {
	if failure == nil {
		return false
	}
	return errors.Is(failure, ErrEvidenceCommandNoFreshOutput) ||
		strings.Contains(failure.Error(), ErrEvidenceCommandNoFreshOutput.Error()) ||
		strings.Contains(failure.Error(), store.HarnessRoundStatusQAEvidenceMissing)
}

// evidenceBlocker names what the owner can configure without asking a worker to change code.
func evidenceBlocker(reason string, kinds []string) string {
	detail := store.HarnessRoundStatusQAEvidenceMissing
	if len(kinds) != 0 {
		detail += " (" + strings.Join(kinds, ", ") + ")"
	}
	return FormatStructuredBlocker(BlockerStepQA, detail+": "+reason, "Configure verification.evidenceKinds[].command and outputGlobs in the active pack, then retry", BlockerActorOwner)
}

// commandEvidenceKinds identifies kinds that must come from the daemon before QA.
func commandEvidenceKinds(activePack *packs.DomainPack) map[string]bool {
	if activePack == nil {
		return nil
	}
	required := make(map[string]bool)
	for _, evidenceKind := range activePack.Verification.EvidenceKinds {
		if strings.TrimSpace(evidenceKind.Command) != "" {
			required[strings.ToLower(evidenceKind.ID)] = true
		}
	}
	return required
}

// evidenceRequest binds collection to the session and source observed by the lint round.
func (state *triggerLoopState) evidenceRequest(revision, roundID string) EvidenceCommandRequest {
	return EvidenceCommandRequest{
		ProjectID: domain.ProjectID(state.projectID), SessionID: state.sid, RunID: state.runID,
		RoundID: roundID, GuildID: state.studioCtx.GuildID, WorktreePath: state.worktreePath,
		Revision: revision, IgnoreGlobs: state.studioCtx.IgnoreGlobs, LeaseEnvVars: state.studioCtx.LeaseEnvVars,
		Timeout: state.timeout,
	}
}

// collectLintEvidence feeds a failed check to ordinary lint repair. Missing output
// after success is a configuration problem and must preserve the worker's source.
func (coordinator *Coordinator) collectLintEvidence(requestContext context.Context, state *triggerLoopState, revision string, result *LintTestResult) error {
	studio := state.studioCtx
	if len(commandEvidenceKinds(studio.ActivePack)) == 0 {
		return nil
	}
	snapshot, readError := coordinator.Store.GetHarnessReviewSnapshot(requestContext, state.sid)
	if readError != nil {
		return readError
	}
	roundID := ""
	for _, round := range snapshot.Rounds {
		if round.RunID == state.runID && round.Status == store.HarnessRoundStatusRunning && round.Revision == revision {
			roundID = round.ID
		}
	}
	if roundID == "" {
		return store.ErrHarnessStaleRun
	}
	_, collectionError := coordinator.collectRequiredEvidence(requestContext, state.evidenceRequest(revision, roundID), studio.ActivePack, studio.RequiredEvidenceKinds, criteriaFromGate(studio.AcceptanceCriteria))
	if errors.Is(collectionError, ErrEvidenceCommandFailed) {
		result.Passed = false
		result.Output = collectionError.Error()
		result.Digest = sha256Hex(result.Output)
		return nil
	}
	return collectionError
}

// realAppChecked reuses a successful check for this run only, even if new evidence
// prompted a second independent round. The worktree still needs a fresh drift check.
func (coordinator *Coordinator) realAppChecked(snapshot store.HarnessReviewSnapshot, runID, roundID, revision string) bool {
	if coordinator.isRealAppVerified(roundID, revision) {
		return true
	}
	for _, round := range snapshot.Rounds {
		if round.RunID == runID && round.Revision == revision && round.RealAppVerifiedRevision == revision && revision != "" {
			return true
		}
	}
	return false
}

// verifyBeforeReview makes the runtime report visible to QA. A failed runtime
// assertion follows the same repair budget as an independent defect.
func (coordinator *Coordinator) verifyBeforeReview(requestContext context.Context, state *triggerLoopState, request QARequest) error {
	if state.verifyQAFn == nil {
		return nil
	}
	snapshot, readError := coordinator.Store.GetHarnessReviewSnapshot(requestContext, state.sid)
	if readError != nil {
		return readError
	}
	if !coordinator.realAppChecked(snapshot, request.RunID, request.QARoundID, request.Revision) {
		watchdog := coordinator.buildRoleWatchdogConfig(state.sid, state.studioCtx, WatchdogRoleRealAppUAT, state.in.CheckInteractiveFn)
		_, verificationError := RunWithRoleWatchdog(requestContext, watchdog, func(turnContext context.Context) (struct{}, error) {
			return struct{}{}, state.verifyQAFn(turnContext, request, QAResult{})
		}, nil, nil)
		if verificationError != nil {
			return verificationError
		}
	}
	// WARNING: Check the source again before giving the reviewer the verified revision.
	_, drifted, revisionError := VerifyWorktreeRevisionWithOptions(requestContext, request.WorktreePath, request.Revision, state.studioCtx.IgnoreGlobs)
	if revisionError != nil {
		return fmt.Errorf("worktree revision drifted or became unreadable: %w", revisionError)
	}
	if drifted {
		return fmt.Errorf("%w: worktree revision drifted during real-app verification", store.ErrHarnessStaleRun)
	}
	// A retry has a new round ID. Preserve the earlier successful check on
	// that round too, but never invent a durable check for an unconfigured application.
	for _, round := range snapshot.Rounds {
		if round.RunID == request.RunID && round.ID != request.QARoundID && round.RealAppVerifiedRevision == request.Revision {
			recorder, available := coordinator.Store.(interface {
				RecordHarnessRealAppVerification(context.Context, domain.SessionID, string, string) error
			})
			if available {
				recordError := recorder.RecordHarnessRealAppVerification(requestContext, request.SessionID, request.QARoundID, request.Revision)
				if recordError != nil {
					return recordError
				}
			}
			break
		}
	}
	coordinator.markRealAppVerified(request.QARoundID, request.Revision)
	return nil
}

// missingEvidenceVerdict tries only commands that lack current runner stamps.
// WARNING: Check the durable history before spending another review. An external
// submission and a reviewer reply must share the same single retry budget.
func (coordinator *Coordinator) missingEvidenceVerdict(requestContext context.Context, snapshot store.HarnessReviewSnapshot, projectID string, request QARequest, studio studioRuntimeContext, submission SubmitQAInput, exit earlyExit) (store.HarnessReviewSnapshot, error) {
	if request.QARoundID == "" || snapshot.State.ActiveQARoundID != request.QARoundID {
		return store.HarnessReviewSnapshot{}, store.ErrHarnessStaleRun
	}
	if len(submission.Findings) != 0 {
		return store.HarnessReviewSnapshot{}, errors.New("QA_EVIDENCE_MISSING cannot include code findings")
	}
	reason := firstNonEmptyStr(submission.Summary, "Evidence missing, no change needed")
	attempted := false
	for _, round := range snapshot.Rounds {
		if round.RunID == request.RunID && round.Revision == request.Revision && round.Status == store.HarnessRoundStatusQAEvidenceMissing {
			attempted = true
		}
	}
	if !attempted && request.WorktreePath != "" {
		collection := EvidenceCommandRequest{
			ProjectID: domain.ProjectID(projectID), SessionID: request.SessionID, RunID: request.RunID,
			RoundID: request.QARoundID, GuildID: request.GuildID, Revision: request.Revision,
			WorktreePath: request.WorktreePath, IgnoreGlobs: studio.IgnoreGlobs, LeaseEnvVars: studio.LeaseEnvVars,
			Timeout: ProfileStageTimeout(studio.VerificationProfile, WatchdogRoleRealAppUAT),
		}
		kinds := append([]string{}, studio.RequiredEvidenceKinds...)
		kinds = append(kinds, submission.MissingEvidenceKinds...)
		created, collectionError := coordinator.collectRequiredEvidence(requestContext, collection, studio.ActivePack, kinds, criteriaFromGate(studio.AcceptanceCriteria))
		if collectionError == nil && coordinator.DefaultVerifyQARealAppFn != nil && !coordinator.realAppChecked(snapshot, request.RunID, request.QARoundID, request.Revision) {
			before := coordinator.runnerArtifactCount(requestContext, request)
			collectionError = coordinator.DefaultVerifyQARealAppFn(requestContext, request, QAResult{})
			created = created || coordinator.runnerArtifactCount(requestContext, request) > before
		}
		if collectionError != nil {
			reason += ": " + collectionError.Error()
		} else if created {
			_, drifted, revisionError := VerifyWorktreeRevisionWithOptions(requestContext, request.WorktreePath, request.Revision, studio.IgnoreGlobs)
			if revisionError == nil && !drifted {
				_, transitionError := coordinator.Store.TransitionHarnessStage(requestContext, store.TransitionHarnessStageInput{
					SessionID: request.SessionID, RunID: request.RunID, QARoundID: request.QARoundID,
					ExpectedRevision: request.Revision, NextStage: store.HarnessStageQA, NextGuildID: studio.GuildID,
					NextReviewerRole: store.HarnessReviewerRoleQAVerifier, PreviousRoundStatus: store.HarnessRoundStatusQAEvidenceMissing,
					PreviousRoundSummary: reason,
				})
				if transitionError != nil {
					return store.HarnessReviewSnapshot{}, transitionError
				}
				return coordinator.Store.GetHarnessReviewSnapshot(requestContext, request.SessionID)
			}
			reason += ": worktree changed during evidence collection"
		}
	}
	exit.reason = evidenceBlocker(reason, submission.MissingEvidenceKinds)
	// WARNING: Finish only the submitting round and only after reviewer and worker cleanup.
	exit.complete = func(cleanupContext context.Context) error {
		_, completionError := coordinator.Store.CompleteHarnessRun(cleanupContext, store.CompleteHarnessRunInput{
			SessionID: request.SessionID, RunID: request.RunID, QARoundID: request.QARoundID, ExpectedRevision: request.Revision,
			Status: store.HarnessRoundStatusQAEvidenceMissing, Summary: exit.reason,
		})
		return completionError
	}
	updated, leaveError := coordinator.leaveEarlyWithSnapshot(requestContext, exit)
	if leaveError == nil {
		coordinator.syncStudioDAGNodeStatus(context.WithoutCancel(requestContext), studio.DAGNodeID, updated)
	}
	return updated, leaveError
}

// runnerArtifactCount prevents a successful no-op runtime check from buying another review.
func (coordinator *Coordinator) runnerArtifactCount(requestContext context.Context, request QARequest) int {
	artifacts := coordinator.collectSessionEvidenceInputs(requestContext, request.SessionID, request.RunID, request.Revision, nil)
	count := 0
	for _, artifact := range artifacts {
		if artifact.VerifiedRevision == request.Revision && artifact.Producer == store.HarnessEvidenceProducerHarnessRunner {
			count++
		}
	}
	return count
}

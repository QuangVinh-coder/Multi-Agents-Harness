package harnessloop

import (
	"context"
	"errors"
	"fmt"
	"runtime"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

type triggerLoopState struct {
	sid               domain.SessionID
	projectID         string
	worktreePath      string
	runID             string
	lintCmd           string
	testCmd           string
	timeout           time.Duration
	hasGrant          bool
	grant             store.HarnessGrant
	execProvider      string
	execModel         string
	execEffort        string
	revProvider       string
	revModel          string
	studioCtx         studioRuntimeContext
	in                TriggerReviewInput
	revTreeSHAs       map[string]string
	scopeCleanupUsed  bool
	stageAcquired     bool
	fromInit          bool
	runLint           func(ctx context.Context, worktreePath, lintCmd, testCmd string, timeout time.Duration, onStart func(pid int)) (LintTestResult, error)
	runAntimock       func(ctx context.Context, in AntimockInput) (AntimockResult, error)
	autoFixFn         func(ctx context.Context, req FixRequest) error
	autoFixFreshFn    func(ctx context.Context, req FreshSessionFixRequest) error
	autoQAFn          func(ctx context.Context, req QARequest) (QAResult, error)
	autoCTOFn         func(ctx context.Context, req CTORequest) (CTOResult, error)
	verifyQAFn        func(ctx context.Context, req QARequest, res QAResult) error
	cleanupReviewerFn func(ctx context.Context, req QARequest) error
}

// exitAt describes the end of this review without a verdict; see earlyExit for the two values.
func (st *triggerLoopState) exitAt(step, reason string) earlyExit {
	return earlyExit{sessionID: st.sid, runID: st.runID, place: placeOf(st.projectID, st.studioCtx), step: step, reason: reason}
}

// exitAfterWorkersReport is the end of a review whose worker has reported that it needs the Owner. What the worker wrote is on
// the card already. A report "blocked with evidence" has freed the lock during the worker's own turn, so the worker is
// stopped without a lock as well.
func (st *triggerLoopState) exitAfterWorkersReport(step string) earlyExit {
	exit := st.exitAt(step, "")
	exit.alsoWithoutLock = true
	return exit
}

// refuseBeforeStart tells the Owner on the task's card why a review cannot begin.
//
// WARNING: another review of the session may be at work, for example after a double click. Writing on its card would also free
// its lock, and the next task would come into the folder while the worker writes. The caller hears that the session is busy.
func (c *Coordinator) refuseBeforeStart(ctx context.Context, in TriggerReviewInput, current store.HarnessReviewSnapshot, reason string) (store.HarnessReviewSnapshot, error) {
	if current.State.ActiveRunID != "" {
		if in.CoalesceDuplicate {
			return current, nil // an AI that asks twice hears how the first review stands
		}
		return store.HarnessReviewSnapshot{}, store.ErrHarnessRunBusy
	}
	_, _ = c.Store.MarkNeedsYou(ctx, current.State.SessionID, reason, nil)
	return c.Store.GetHarnessReviewSnapshot(ctx, current.State.SessionID)
}

// TriggerReview runs the fenced Protected-Path -> Scope -> Slice -> Lint/Test -> Holdout -> AntimockGate -> QA review loop
// on the session's worktree. Uses an iterative loop around triggerReviewAttempt so any WorkspaceLease acquired for an
// attempt is cleanly released BEFORE a CTO RETRY_FIX attempt begins (preventing self-deadlock).
func (c *Coordinator) TriggerReview(ctx context.Context, in TriggerReviewInput) (store.HarnessReviewSnapshot, error) {
	if c == nil || c.Store == nil {
		return store.HarnessReviewSnapshot{}, errors.New("review store is required")
	}
	sid := domain.SessionID(strings.TrimSpace(string(in.SessionID)))
	if sid == "" {
		return store.HarnessReviewSnapshot{}, errors.New("sessionId is required")
	}
	maxOuterAttempts := store.HarnessMaxTotalCTORetries + 4
	if in.WorkerWaits {
		in.askingTurn = c.openTurnOf(ctx, sid)
	}
	curIn := in
	var lastDAGNodeID string
	defer func() {
		if lastDAGNodeID == "" {
			return
		}
		if latestSnap, sErr := c.Store.GetHarnessReviewSnapshot(context.WithoutCancel(ctx), sid); sErr == nil {
			c.syncStudioDAGNodeStatus(context.WithoutCancel(ctx), lastDAGNodeID, latestSnap)
		}
	}()
	for attempt := 0; attempt < maxOuterAttempts; attempt++ {
		snap, dagNodeID, retryNext, err := c.triggerReviewAttempt(ctx, curIn)
		if dagNodeID != "" {
			lastDAGNodeID = dagNodeID
		}
		if err != nil || retryNext == nil {
			return snap, err
		}
		curIn = *retryNext
	}
	finalSnap, _ := c.Store.GetHarnessReviewSnapshot(context.WithoutCancel(ctx), sid)
	return finalSnap, ErrEscalationLocked
}

// triggerReviewAttempt goes through a review once: the worker's turn when one is due, then the gates, the check commands,
// repairs, and the reviewer. The string is the run's task (DAG node) whose status has to follow the result.
//
// The returned input decides what the caller does next. Nil means that this result is final. Otherwise the attempt ended
// without a verdict, and the caller starts another one with exactly this input, after the attempt has let go of the folder:
//   - the CTO sent the work back and it was repaired once more, perhaps by another model: the next attempt checks it;
//   - the task had been undone while it was locked for the CTO. This attempt gave it to its worker and stopped there: the
//     next one asks the CTO, who then judges finished work and not the folder without it.
//
// WARNING: Duplicate agent triggers (CoalesceDuplicate=true) must coalesce BEFORE acquireTriggerWorkspaceLease and again
// AFTER acquiring the lease (before AcquireHarnessRun). Waiting on the workspace lease first lets a duplicate orchestrator
// trigger park behind Phase 3, wake up as soon as Phase 3 releases the lease, steal the lease, and crash Phase 4 UAT.
func (c *Coordinator) triggerReviewAttempt(ctx context.Context, in TriggerReviewInput) (store.HarnessReviewSnapshot, string, *TriggerReviewInput, error) {
	sid := domain.SessionID(strings.TrimSpace(string(in.SessionID)))

	var projectID string
	worktreePath := strings.TrimSpace(in.WorktreePath)
	sess, found, err := c.Store.GetSession(ctx, sid)
	if err != nil {
		return store.HarnessReviewSnapshot{}, "", nil, fmt.Errorf("get session %s: %w", sid, err)
	}
	if found {
		projectID = string(sess.ProjectID)
		if worktreePath == "" {
			worktreePath = strings.TrimSpace(sess.Metadata.WorkspacePath)
		}
	} else if worktreePath == "" {
		return store.HarnessReviewSnapshot{}, "", nil, ErrSessionNotFound
	}
	if worktreePath == "" {
		return store.HarnessReviewSnapshot{}, "", nil, ErrWorktreeMissing
	}
	if wtErr := c.Store.CheckHarnessWorktreeAvailable(ctx, worktreePath, sid); wtErr != nil {
		return store.HarnessReviewSnapshot{}, "", nil, wtErr
	}

	var grant store.HarnessGrant
	hasGrant := false
	if g, gErr := c.Store.GetHarnessGrant(ctx, sid); gErr == nil {
		if valErr := g.ValidateApprovedForRun(); valErr != nil {
			return store.HarnessReviewSnapshot{}, "", nil, valErr
		}
		grant = g
		hasGrant = true
	} else if !errors.Is(gErr, store.ErrHarnessGrantNotFound) {
		return store.HarnessReviewSnapshot{}, "", nil, gErr
	}

	execProvider, execModel, execEffort, revProvider, revModel := c.resolveTriggerRoleEndpoints(ctx, projectID, sid, hasGrant, grant, in)
	if err := store.CheckRoleIndependence(execProvider, execModel, revProvider, revModel); err != nil {
		return store.HarnessReviewSnapshot{}, "", nil, err
	}

	autoCTOFn := in.AutoCTOFn
	if autoCTOFn == nil {
		autoCTOFn = c.DefaultAutoCTOFn
	}
	autoFixFreshFn := in.AutoFixFreshSessionFn
	if autoFixFreshFn == nil {
		autoFixFreshFn = c.AutoFixFreshSessionFn
	}
	autoFixFn := in.AutoFixFn
	if autoFixFn == nil {
		autoFixFn = c.DefaultAutoFixFn
	}
	if hasGrant && IsReadOnlyAuditScope(grant.Scope) {
		autoFixFn = nil
		autoFixFreshFn = nil
	}
	verifyQAFn := in.VerifyQARealAppFn
	if verifyQAFn == nil {
		verifyQAFn = c.DefaultVerifyQARealAppFn
	}

	snap, err := c.Store.GetHarnessReviewSnapshot(ctx, sid)
	if err != nil {
		return store.HarnessReviewSnapshot{}, "", nil, err
	}
	studioCtx := c.resolveStudioRuntimeContext(ctx, projectID, sid, worktreePath, grant, snap.State, in)
	dagNodeID := studioCtx.DAGNodeID
	if in.CoalesceDuplicate && strings.TrimSpace(snap.State.ActiveRunID) != "" && !snap.State.StopNotConfirmed {
		return snap, "", nil, nil
	}

	// WARNING: Only the admitted batch may replace the owner's commands. A
	// direct caller cannot supply checks for its own work.
	lintCommand, testCommand, commandReadError := c.Store.GetProjectHarnessCommands(ctx, domain.ProjectID(projectID))
	if in.batchCommands != nil {
		lintCommand = in.batchCommands.LintCmd
		testCommand = in.batchCommands.TestCmd
	}
	realAppCommand := ""
	commandReader, supportsRealApp := c.Store.(interface {
		GetProjectRealAppTestCommand(context.Context, domain.ProjectID) (string, error)
	})
	if supportsRealApp {
		realAppCommand, _ = commandReader.GetProjectRealAppTestCommand(ctx, domain.ProjectID(projectID))
	}
	resolvedCommands := ResolveProjectHarnessCommandsWithPack(worktreePath, studioCtx.ActivePack, lintCommand, testCommand, realAppCommand)
	if strings.TrimSpace(lintCommand) == "" && strings.TrimSpace(testCommand) == "" {
		lintCommand = resolvedCommands.LintCmd
		testCommand = resolvedCommands.TestCmd
	}
	commands := map[string]string{"lintCmd": lintCommand, "testCmd": testCommand, "realAppTestCmd": resolvedCommands.RealAppTestCmd}
	if studioCtx.HoldoutVerificationDir != "" {
		commands["holdoutVerificationCmd"] = studioCtx.HoldoutVerificationCmd
	}
	// WARNING: Refuse before arbitration, a workspace lease or any worker turn.
	shellError := ValidatePackCommandsForShell(studioCtx.ActivePack, studioCtx.CommandShell, runtime.GOOS, commands)
	if shellError != nil {
		reason := FormatStructuredBlocker(BlockerStepInit, shellError.Error(), "Correct the pack shell or project commands and retry", BlockerActorOwner)
		blocked, refusalError := c.refuseBeforeStart(ctx, in, snap, reason)
		return blocked, dagNodeID, nil, refusalError
	}

	// WARNING: a task that was undone goes to its worker first. The lock for the CTO stays and counts right after that turn;
	// if it came first, the CTO could approve a folder in which the task has not been done.
	workerBeforeCTO := snap.State.EscalationLocked && in.UndoneAttempt != nil && in.RequireInitialExec && !snap.State.InitialExecDone
	if snap.State.EscalationLocked && !workerBeforeCTO {
		if autoCTOFn == nil || !c.canAttemptCTOArbitration(ctx, sid, projectID, hasGrant, grant, studioCtx, snap, execProvider, execModel, revProvider, revModel, autoFixFreshFn != nil, in) {
			return snap, dagNodeID, nil, ErrEscalationLocked
		}
		ctoSnap, ctoDecision, ctoOutcome, ctoErr := c.tryCTOArbitration(ctx, ctoArbitrationParams{
			SessionID: sid, ProjectID: projectID, WorktreePath: worktreePath,
			HasGrant: hasGrant, Grant: grant, Snap: snap, Revision: snap.State.CurrentRevision,
			ExecProvider: execProvider, ExecModel: execModel, ExecEffort: execEffort,
			RevProvider: revProvider, RevModel: revModel, StudioCtx: studioCtx,
			FallbackCandidates: in.FallbackCandidates, ExcludedProvidersOrModels: in.ExcludedProvidersOrModels,
			TriedExecutors: in.ctoTriedExecutors, CleanSessionUsed: in.ctoCleanSessionUsed, askingTurn: in.askingTurn,
			AutoCTOFn: autoCTOFn, AutoFixFn: autoFixFn, AutoFixFreshSessionFn: autoFixFreshFn,
			VerifyQAFn: verifyQAFn, ShouldStopFn: in.ShouldStopFn,
		})
		if ctoErr != nil {
			return ctoSnap, dagNodeID, nil, ctoErr
		}
		if ctoDecision == CTODecisionApprove {
			return ctoSnap, dagNodeID, nil, nil
		}
		if ctoDecision != CTODecisionRetryFix {
			return ctoSnap, dagNodeID, nil, ErrEscalationLocked
		}
		in.ctoTriedExecutors = ctoOutcome.TriedExecutors
		in.ctoCleanSessionUsed = ctoOutcome.CleanSessionUsed
		if ctoOutcome.SwitchedEndpoint != nil {
			in.ctoFallbackOverride = ctoOutcome.SwitchedEndpoint
			execProvider = ctoOutcome.SwitchedEndpoint.Provider
			execModel = ctoOutcome.SwitchedEndpoint.Model
		}
		snap = ctoSnap
	}

	if commandReadError != nil || (strings.TrimSpace(lintCommand) == "" && strings.TrimSpace(testCommand) == "") {
		outSnap, outErr := c.refuseBeforeStart(ctx, in, snap, FormatStructuredBlocker(BlockerStepInit, "Missing Owner-configured lintCmd/testCmd on project", "Configure project lintCmd/testCmd in Settings and resume", BlockerActorOwner))
		return outSnap, dagNodeID, nil, outErr
	}
	if c.ReadOnlyChecker != nil && revProvider != "" {
		if roErr := c.ReadOnlyChecker.CheckReadOnly(domain.ReviewerHarness(revProvider)); roErr != nil {
			outSnap, outErr := c.refuseBeforeStart(ctx, in, snap, FormatStructuredBlocker(BlockerStepQA, fmt.Sprintf("Reviewer adapter %q cannot guarantee read-only mode: %v", revProvider, roErr), "Select a read-only QA adapter in Settings and resume", BlockerActorOwner))
			return outSnap, dagNodeID, nil, outErr
		}
	}
	if in.ShouldStopFn != nil && in.ShouldStopFn() {
		return snap, dagNodeID, nil, ErrCutoffReached
	}
	if snap.State.LintAttempts >= store.HarnessMaxLintAttempts && (lintCommand != "" || testCommand != "") {
		return snap, dagNodeID, nil, nil
	}

	initSnap, revErr := captureWorktreeSnapshotWithOptions(ctx, worktreePath, studioCtx.IgnoreGlobs)
	if revErr != nil {
		return store.HarnessReviewSnapshot{}, dagNodeID, nil, revErr
	}
	initRev := initSnap.Revision
	willRunInitialExec := in.RequireInitialExec && !snap.State.InitialExecDone
	if willRunInitialExec && hasGrant && IsReadOnlyAuditScope(grant.Scope) && c.ExecutorReadOnlyChecker != nil {
		if roErr := c.ExecutorReadOnlyChecker.CheckExecutorReadOnly(ctx, sid, execProvider); roErr != nil {
			roLabel := firstNonEmptyStr(execProvider, string(sess.Harness))
			outSnap, outErr := c.refuseBeforeStart(ctx, in, snap, FormatStructuredBlocker(BlockerStepGrant, fmt.Sprintf("Adapter %q không hỗ trợ ép chế độ chỉ đọc (READ_ONLY) cho Executor: %v", roLabel, roErr), "Chọn adapter hỗ trợ READ_ONLY hoặc cấp Grant ghi và chạy lại", BlockerActorOwner))
			return outSnap, dagNodeID, nil, outErr
		}
	}

	if in.CoalesceDuplicate {
		coalescedSnapshot, shouldCoalesce := c.coalesceDuplicateReview(ctx, sid, initRev, studioCtx, in)
		if shouldCoalesce {
			return coalescedSnapshot, "", nil, nil
		}
	}

	usesInitStage := willRunInitialExec
	acquireStage := store.HarnessStageLint
	if usesInitStage {
		acquireStage = store.HarnessStageInit
	}
	runID := uuid.NewString()
	activeLease, leaseErr := c.acquireTriggerWorkspaceLease(ctx, projectID, sid, runID, worktreePath, in.Timeout, &studioCtx)
	if leaseErr != nil {
		return store.HarnessReviewSnapshot{}, dagNodeID, nil, leaseErr
	}
	if activeLease != nil {
		defer func() { _ = activeLease.Release(context.WithoutCancel(ctx)) }()
	}
	if in.CoalesceDuplicate && activeLease != nil {
		postLeaseWorktreeSnapshot, postLeaseRevisionError := captureWorktreeSnapshotWithOptions(ctx, worktreePath, studioCtx.IgnoreGlobs)
		if postLeaseRevisionError != nil {
			return store.HarnessReviewSnapshot{}, dagNodeID, nil, postLeaseRevisionError
		}
		initSnap = postLeaseWorktreeSnapshot
		initRev = postLeaseWorktreeSnapshot.Revision
		coalescedSnapshot, shouldCoalesce := c.coalesceDuplicateReview(ctx, sid, initRev, studioCtx, in)
		if shouldCoalesce {
			return coalescedSnapshot, "", nil, nil
		}
	}
	comparesWithStart := studioCtx.InProjectFolder || strings.HasPrefix(strings.TrimSpace(grant.BaseRevision), "snap:") || strings.EqualFold(studioCtx.WorkspaceMode, store.HarnessWorkspaceModeInPlaceBranchLease)
	if studioCtx.BaseTreeSHA == "" && willRunInitialExec && comparesWithStart {
		studioCtx.BaseTreeSHA = initSnap.TreeSHA
	}
	if studioCtx.BaseTreeSHA == "" && isTree(ctx, worktreePath, grant.BaseRevision) {
		studioCtx.BaseTreeSHA = strings.TrimSpace(grant.BaseRevision) // the start of the session's last task
	}

	acqRound, acqErr := c.Store.AcquireHarnessRun(ctx, store.AcquireHarnessRunInput{
		SessionID: sid, RunID: runID, Stage: acquireStage, Revision: initRev,
		CoalesceDuplicate: in.CoalesceDuplicate, LintCmd: lintCommand, TestCmd: testCommand,
		GuildID: studioCtx.GuildID, CurrentPhase: studioCtx.CurrentPhase,
		ActiveMutexKey: studioCtx.ActiveMutexKey, QualityContractID: studioCtx.QualityContractID,
		ExecutorProvider: execProvider, ExecutorModel: execModel,
		ReviewerProvider: revProvider, ReviewerModel: revModel,
	})
	if acqErr != nil {
		return store.HarnessReviewSnapshot{}, dagNodeID, nil, acqErr
	}
	if in.CoalesceDuplicate && acqRound.RunID != runID {
		outSnap, outErr := c.Store.GetHarnessReviewSnapshot(ctx, sid)
		return outSnap, "", nil, outErr
	}

	st := &triggerLoopState{
		sid: sid, projectID: projectID, worktreePath: worktreePath, runID: runID,
		lintCmd: lintCommand, testCmd: testCommand, timeout: in.Timeout,
		hasGrant: hasGrant, grant: grant,
		execProvider: execProvider, execModel: execModel, execEffort: execEffort,
		revProvider: revProvider, revModel: revModel, studioCtx: studioCtx, in: in,
		revTreeSHAs:   map[string]string{initRev: initSnap.TreeSHA},
		stageAcquired: !usesInitStage, fromInit: usesInitStage,
		runLint: c.RunLintFn, runAntimock: in.RunAntimockFn,
		autoFixFn: autoFixFn, autoFixFreshFn: autoFixFreshFn,
		autoQAFn: in.AutoQAFn, autoCTOFn: autoCTOFn,
		verifyQAFn: verifyQAFn, cleanupReviewerFn: in.CleanupReviewerFn,
	}
	defer c.noteAskingTurn(runID, in.askingTurn)()
	if st.timeout <= 0 {
		st.timeout = 5 * time.Minute
	}
	if st.runAntimock == nil {
		st.runAntimock = c.RunAntimockFn
	}
	if st.runAntimock == nil {
		st.runAntimock = RunAntimockGate
	}
	if st.autoQAFn == nil {
		st.autoQAFn = c.DefaultAutoQAFn
	}
	if st.cleanupReviewerFn == nil {
		st.cleanupReviewerFn = c.CleanupReviewerFn
	}
	if st.autoFixFn != nil || st.autoFixFreshFn != nil {
		c.setAutoFixRun(sid, runID, true)
		defer c.setAutoFixRun(sid, runID, false)
	}

	if done, outSnap, initErr := c.runInitialExecPhase(ctx, st, willRunInitialExec); done {
		return outSnap, dagNodeID, nil, initErr
	}
	if workerBeforeCTO {
		if _, relErr := c.Store.ReleaseStaleHarnessRun(context.WithoutCancel(ctx), sid, runID); relErr != nil {
			return snap, dagNodeID, nil, relErr
		}
		next := in
		next.UndoneAttempt = nil
		return snap, dagNodeID, &next, nil
	}

	// Hinge 1 (ProtectedVerificationGlobs) -> AllowedFiles Scope -> Hinge 5 (Slice Limits) BEFORE Lint/Antimock/QA!
	if blocked, outSnap, gateErr := c.enforceProtectedVerificationGate(ctx, sid, projectID, runID, worktreePath, hasGrant, grant, studioCtx, execProvider, execModel); blocked {
		return outSnap, dagNodeID, nil, gateErr
	}
	if cleaned, handled, outSnap, scopeErr := c.enforceScopeWithAutoFix(ctx, sid, projectID, runID, worktreePath, hasGrant, grant, studioCtx, autoFixFn, &st.scopeCleanupUsed, in.ShouldStopFn, execProvider, execModel, execEffort); handled {
		return outSnap, dagNodeID, nil, scopeErr
	} else if cleaned {
		if blocked, pSnap, pErr := c.enforceProtectedVerificationGate(ctx, sid, projectID, runID, worktreePath, hasGrant, grant, studioCtx, execProvider, execModel); blocked {
			return pSnap, dagNodeID, nil, pErr
		}
		st.stageAcquired = false
	}
	if blocked, outSnap, sliceErr := c.enforceSliceLimitsGate(ctx, sid, projectID, runID, worktreePath, hasGrant, grant, studioCtx, ""); blocked {
		return outSnap, dagNodeID, nil, sliceErr
	}

	for {
		curSnap, err := c.Store.GetHarnessReviewSnapshot(ctx, sid)
		if err != nil {
			_ = c.leaveEarly(ctx, st.exitAt(BlockerStepLint, ""))
			return store.HarnessReviewSnapshot{}, dagNodeID, nil, err
		}
		if curSnap.State.EscalationLocked {
			_ = c.leaveEarly(ctx, st.exitAt(BlockerStepQA, ""))
			return curSnap, dagNodeID, nil, ErrEscalationLocked
		}

		done, rev, lintRes, outSnap, lintErr := c.runLintPhase(ctx, st)
		if done {
			return outSnap, dagNodeID, nil, lintErr
		}
		if blocked, pSnap, pErr := c.enforceProtectedVerificationGate(ctx, sid, projectID, runID, worktreePath, hasGrant, grant, studioCtx, execProvider, execModel); blocked {
			return pSnap, dagNodeID, nil, pErr
		}
		if cleaned, handled, sSnap, sErr := c.enforceScopeWithAutoFix(ctx, sid, projectID, runID, worktreePath, hasGrant, grant, studioCtx, autoFixFn, &st.scopeCleanupUsed, in.ShouldStopFn, execProvider, execModel, execEffort); handled {
			return sSnap, dagNodeID, nil, sErr
		} else if cleaned {
			st.stageAcquired = false
			continue
		}

		amDone, amContinue, qaSnap, amOutSnap, amErr := c.runAntimockPhase(ctx, st, rev)
		if amDone {
			return amOutSnap, dagNodeID, nil, amErr
		}
		if amContinue {
			st.stageAcquired = false
			continue
		}

		qaDone, qaOutSnap, retryNext, qaErr := c.runQAPhase(ctx, st, rev, qaSnap, lintRes)
		if qaDone {
			return qaOutSnap, dagNodeID, retryNext, qaErr
		}
	}
}

type postApprovalRevisionChecker interface {
	HasPostApprovalRoundOnRevision(requestContext context.Context, sessionID domain.SessionID, revision string) (bool, error)
}

// coalesceDuplicateReview reports whether a duplicate agent-triggered review should return the current review snapshot
// without acquiring a workspace lease or starting another QA round. It returns true when another live review is already
// active, when the session's DAG node belongs to a currently RUNNING or STOPPING Unified Run, or when the live revision
// already has a post-approval QA round that has not been invalidated by an undo or Restore.
//
// WARNING: Never coalesce a kept lock (StopNotConfirmed) or a task invalidated by an undo/Restore, and always invoke this
// check both before acquireTriggerWorkspaceLease and again after acquiring the lease (before AcquireHarnessRun) to close
// the workspace-lease steal race between Phase 3 and Phase 4.
func (coordinator *Coordinator) coalesceDuplicateReview(
	requestContext context.Context,
	sessionID domain.SessionID,
	liveRevision string,
	studioContext studioRuntimeContext,
	input TriggerReviewInput,
) (store.HarnessReviewSnapshot, bool) {
	if !input.CoalesceDuplicate {
		return store.HarnessReviewSnapshot{}, false
	}
	currentSnapshot, snapshotError := coordinator.Store.GetHarnessReviewSnapshot(requestContext, sessionID)
	if snapshotError != nil {
		return store.HarnessReviewSnapshot{}, false
	}
	if strings.TrimSpace(currentSnapshot.State.ActiveRunID) != "" && !currentSnapshot.State.StopNotConfirmed {
		return currentSnapshot, true
	}
	if strings.TrimSpace(studioContext.BatchID) != "" {
		unifiedStore, hasUnifiedStore := coordinator.Store.(UnifiedRunStore)
		if hasUnifiedStore {
			unifiedRun, runError := unifiedStore.GetHarnessUnifiedRun(requestContext, studioContext.BatchID)
			if runError == nil && (unifiedRun.Status == store.HarnessUnifiedStatusRunning || unifiedRun.Status == store.HarnessUnifiedStatusStopping) {
				return currentSnapshot, true
			}
		}
	}
	if input.UndoneAttempt != nil {
		return store.HarnessReviewSnapshot{}, false
	}
	checkRevision := strings.TrimSpace(liveRevision)
	if checkRevision == "" {
		checkRevision = strings.TrimSpace(currentSnapshot.State.CurrentRevision)
	}
	if checkRevision == "" {
		return store.HarnessReviewSnapshot{}, false
	}
	checker, hasChecker := coordinator.Store.(postApprovalRevisionChecker)
	if !hasChecker {
		return store.HarnessReviewSnapshot{}, false
	}
	concernedByUndo, undoCheckError := coordinator.isConcernedByUndo(requestContext, sessionID)
	if undoCheckError != nil || concernedByUndo {
		return store.HarnessReviewSnapshot{}, false
	}
	alreadyReviewed, checkError := checker.HasPostApprovalRoundOnRevision(requestContext, sessionID, checkRevision)
	if checkError == nil && alreadyReviewed {
		return currentSnapshot, true
	}
	return store.HarnessReviewSnapshot{}, false
}

// isConcernedByUndo reports whether an undo or Restore invalidates earlier review results for sessionID so duplicate-
// review coalescing never skips a task that must be re-run or re-checked.
//
// WARNING: If the snapshot store cannot be read, return the error so callers fail safe and allow the review to proceed.
func (coordinator *Coordinator) isConcernedByUndo(requestContext context.Context, sessionID domain.SessionID) (bool, error) {
	dagStore, hasDAGStore := coordinator.Store.(StudioDAGStore)
	if !hasDAGStore {
		return false, nil
	}
	batchRunner := &StudioDAGBatchRunner{
		Orchestrator: &StudioDAGOrchestrator{Store: dagStore},
	}
	return batchRunner.ConcernedByUndo(requestContext, sessionID)
}

// acquireTriggerWorkspaceLease acquires the workspace and hardware mutex lease required for an in-place review run
// when the caller did not already pass an active lease's environment variables. It records the lease env vars, mutex
// keys, and pre-lease base tree SHA onto studioCtx.
//
// WARNING: Callers must coalesce duplicate triggers before calling this function; waiting on a held workspace lease for a
// duplicate request can steal the lease right as an active Phase 3 run hands off to Phase 4.
func (c *Coordinator) acquireTriggerWorkspaceLease(
	ctx context.Context,
	projectID string,
	sid domain.SessionID,
	runID string,
	worktreePath string,
	timeout time.Duration,
	studioCtx *studioRuntimeContext,
) (*ActiveWorkspaceLease, error) {
	if len(studioCtx.LeaseEnvVars) > 0 || projectID == "" {
		return nil, nil
	}
	if !strings.EqualFold(studioCtx.WorkspaceMode, store.HarnessWorkspaceModeInPlaceBranchLease) && len(studioCtx.RequiredMutexKeys) == 0 {
		return nil, nil
	}
	leaseMgr := c.effectiveLeaseManager()
	if leaseMgr == nil {
		return nil, nil
	}
	leaseWait := timeout
	if leaseWait <= 0 {
		leaseWait = 5 * time.Minute
	}
	acquired, leaseErr := leaseMgr.Acquire(ctx, AcquireWorkspaceLeaseRequest{
		ProjectID: domain.ProjectID(projectID), SessionID: sid, RunID: runID,
		GuildID: studioCtx.GuildID, WorkspaceRoot: worktreePath, WorkspaceMode: studioCtx.WorkspaceMode,
		AutonomyMode: studioCtx.AutonomyMode, ProtectedBranches: studioCtx.ProtectedBranches,
		IgnoreGlobs: studioCtx.IgnoreGlobs, RequiredMutexKeys: studioCtx.RequiredMutexKeys, WaitTimeout: leaseWait,
	})
	if leaseErr != nil {
		return nil, leaseErr
	}
	studioCtx.LeaseEnvVars = acquired.EnvVars()
	studioCtx.ActiveMutexKey = strings.Join(acquired.ResourceKeys, ",")
	if studioCtx.BaseTreeSHA == "" && strings.TrimSpace(acquired.PreLeaseTreeSHA) != "" {
		studioCtx.BaseTreeSHA = strings.TrimSpace(acquired.PreLeaseTreeSHA)
	}
	return acquired, nil
}

package harnessloop

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

const (
	BlockerStepInit  = "INIT"
	BlockerStepLint  = "LINT"
	BlockerStepQA    = "QA"
	BlockerStepMerge = "MERGE"
	BlockerStepGrant = "GRANT"

	BlockerActorOwner    = "Owner"
	BlockerActorExecutor = "Executor"

	maxTransientHarnessRetries = 2
	defaultRetryBackoff        = 2 * time.Second

	// defaultWatchPause is the rest between two looks at a folder that must not change during a review.
	defaultWatchPause = 250 * time.Millisecond
)

// CaptureStartupRuns snapshots active review runs before the HTTP API opens so startup reconcile only touches pre-boot runs.
//
// WARNING: it marks these runs as not checked yet, and it has to do so before the app accepts its first request. A worker may
// have outlived the last app. Without the mark, a new task that arrives before the check would start beside that worker.
func (c *Coordinator) CaptureStartupRuns(ctx context.Context) ([]store.HarnessReviewState, error) {
	if c == nil || c.Store == nil {
		return nil, errors.New("review store is required")
	}
	locks, canKeep := c.Store.(keptLockStore)
	if canKeep {
		markError := locks.MarkUncheckedHarnessRuns(ctx)
		if markError != nil {
			return nil, markError
		}
	}
	return c.Store.SnapshotActiveHarnessRuns(ctx)
}

// ReconcileOnStartup inspects interrupted review runs, verifies process identity and runtime handles,
// kills the entire process tree if still alive, and clears locks only when confirmed stopped.
func (c *Coordinator) ReconcileOnStartup(ctx context.Context) ([]domain.SessionID, error) {
	if c == nil || c.Store == nil {
		return nil, errors.New("review store is required")
	}
	candidates, err := c.Store.SnapshotActiveHarnessRuns(ctx)
	if err != nil {
		return nil, err
	}
	return c.ReconcileCapturedRuns(ctx, candidates)
}

// ReconcileCapturedRuns reconciles only pre-API runs captured by CaptureStartupRuns, waiting outside SQLite tx
// and verifying run_id + qa_round_id in a short transaction before releasing each lock. A run whose worker or reviewer cannot be
// stopped keeps its lock, and the Owner reads why on the task's card and in the trace of the run.
func (c *Coordinator) ReconcileCapturedRuns(ctx context.Context, candidates []store.HarnessReviewState) ([]domain.SessionID, error) {
	if c == nil || c.Store == nil {
		return nil, errors.New("review store is required")
	}
	var released []domain.SessionID
	var reconcileErrors []error
	for _, candidate := range candidates {
		sessionIDs, reconcileError := c.reconcileCapturedRun(ctx, candidate)
		released = append(released, sessionIDs...)
		reconcileErrors = append(reconcileErrors, reconcileError)
	}
	return released, errors.Join(reconcileErrors...)
}

// reconcileCapturedRun checks one run of the last start of the app. Its session is claimed meanwhile, because the Owner can
// press "Làm lại" at the same time: both would stop the worker, and the second one could hit the worker of the new run.
func (c *Coordinator) reconcileCapturedRun(ctx context.Context, candidate store.HarnessReviewState) ([]domain.SessionID, error) {
	giveBack, claimError := c.endingRuns.claim(ctx, candidate.SessionID)
	if claimError != nil {
		return nil, claimError
	}
	defer giveBack()
	return c.reconcileClaimedRun(ctx, candidate, "")
}

// reconcileClaimedRun is reconcileCapturedRun for a caller that has claimed the session. A reason in whyFolderStays keeps the lock
// also when the worker has ended: the folder is not ready for the next task yet.
func (c *Coordinator) reconcileClaimedRun(ctx context.Context, candidate store.HarnessReviewState, whyFolderStays string) ([]domain.SessionID, error) {
	now, readError := c.Store.GetHarnessReviewSnapshot(ctx, candidate.SessionID)
	if readError != nil {
		return nil, readError
	}
	if now.State.ActiveRunID != candidate.ActiveRunID {
		return nil, nil
	}
	return c.Store.ReconcileHarnessRunsSnapshot(ctx, []store.HarnessReviewState{candidate}, func(state store.HarnessReviewState) (bool, string) {
		hasStopped, whyNot := c.stopCapturedRun(ctx, state)
		if hasStopped && whyFolderStays != "" {
			hasStopped, whyNot = false, whyFolderStays
		}
		if !hasStopped {
			c.traceKeptLock(ctx, state.SessionID, state.ActiveRunID, c.placeOfSession(ctx, state), whyNot)
		}
		return hasStopped, whyNot
	})
}

func (c *Coordinator) stopCapturedRun(ctx context.Context, state store.HarnessReviewState) (hasStopped bool, whyNot string) {
	if c.ConfirmRunStoppedFn == nil && state.ActivePID <= 0 {
		return false, fmt.Sprintf("active %s run has no PID and no runtime stop-checker", state.ActiveStage)
	}
	processEnded, _ := StopNotedProcess(state)
	hasStopped, whyNot = c.stopAndConfirm(ctx, state)
	if hasStopped && !processEnded {
		return StopNotedProcess(state) // the process may have ended together with the chat that was stopped just now
	}
	return hasStopped, whyNot
}

// WaitForWorkerTurn leaves a task queued during another turn or interactive prompt.
// Under ZERO_TOUCH_DEV_LEASE, ActivityBlocked, or CheckInteractiveFn prompts, it aborts within <1s
// with ErrTurnNeedsInput instead of spinning infinitely; under MANUAL_GRANTS it waits for Owner prompt resolution.
func (c *Coordinator) WaitForWorkerTurn(ctx context.Context, sid domain.SessionID, stop <-chan struct{}, shouldStop func() bool) (store.HarnessReviewSnapshot, error) {
	if c == nil || c.Store == nil {
		return store.HarnessReviewSnapshot{}, errors.New("review store is required")
	}
	ticker := time.NewTicker(250 * time.Millisecond)
	defer ticker.Stop()
	for {
		snap, err := c.Store.GetHarnessReviewSnapshot(ctx, sid)
		if err != nil {
			return snap, err
		}
		if shouldStop != nil && shouldStop() {
			return snap, ErrCutoffReached
		}
		if c.CheckInteractiveFn != nil {
			if needsInput, detail := c.CheckInteractiveFn(ctx, sid); needsInput {
				return snap, formatNeedsInputErr("worker", detail)
			}
		}
		session, found, err := c.Store.GetSession(ctx, sid)
		if err != nil {
			return snap, err
		}
		if !found || session.IsTerminated {
			return snap, ErrSessionNotFound
		}
		if session.ProvisionState == domain.SessionProvisionFailed {
			return snap, errors.New(firstNonEmpty(session.ProvisionError, "Không thể khởi tạo Executor"))
		}
		if session.Activity.State == domain.ActivityBlocked {
			return snap, formatNeedsInputErr("worker", fmt.Sprintf("session %s is blocked requiring input", sid))
		}
		if session.Activity.State.NeedsInput() {
			if studioSt, ok := c.Store.(StudioReviewStore); ok && session.ProjectID != "" {
				if pol, polErr := studioSt.GetHarnessProjectPolicy(ctx, session.ProjectID); polErr == nil &&
					strings.EqualFold(pol.AutonomyMode, store.HarnessAutonomyZeroTouchDevLease) {
					return snap, formatNeedsInputErr("worker", fmt.Sprintf("session %s entered %s under ZERO_TOUCH_DEV_LEASE", sid, session.Activity.State))
				}
			}
		}
		if !session.ProvisionState.IsProvisioning() && snap.State.ActiveRunID == "" && session.Activity.State != domain.ActivityActive && !session.Activity.State.NeedsInput() {
			if err := c.Store.CheckHarnessWorktreeAvailable(ctx, session.Metadata.WorkspacePath, sid); !errors.Is(err, store.ErrWorktreeBusy) {
				return snap, err
			}
		}
		select {
		case <-stop:
			return snap, ErrCutoffReached
		case <-ctx.Done():
			return snap, ctx.Err()
		case <-ticker.C:
		}
	}
}

func (c *Coordinator) resolveTriggerRoleEndpoints(
	ctx context.Context,
	projectID string,
	sid domain.SessionID,
	hasGrant bool,
	grant store.HarnessGrant,
	in TriggerReviewInput,
) (execProvider, execModel, execEffort, revProvider, revModel string) {
	execProvider, execModel = strings.TrimSpace(in.ExecutorProvider), strings.TrimSpace(in.ExecutorModel)
	lockedExec := false
	if hasGrant {
		if locked, ok := grant.LockedRoleConfig("EXECUTOR"); ok {
			lockedExec = true
			if locked.Provider != "" {
				execProvider = locked.Provider
			}
			if locked.Model != "" {
				execModel = locked.Model
			}
			if locked.Effort != "" {
				execEffort = locked.Effort
			}
		}
	}
	if !lockedExec && (execProvider == "" || execModel == "" || execEffort == "") {
		if cfg, cfgErr := c.Store.ResolveRoleConfig(ctx, projectID, string(sid), "EXECUTOR"); cfgErr == nil {
			if execProvider == "" {
				execProvider = cfg.Provider
			}
			if execProvider == "" || strings.EqualFold(strings.TrimSpace(cfg.Provider), execProvider) {
				if execModel == "" {
					execModel = cfg.Model
				}
				if execEffort == "" {
					execEffort = cfg.Effort
				}
			}
		}
	}
	if in.ctoFallbackOverride != nil &&
		strings.TrimSpace(in.ctoFallbackOverride.Provider) != "" &&
		strings.TrimSpace(in.ctoFallbackOverride.Model) != "" {
		execProvider = strings.TrimSpace(in.ctoFallbackOverride.Provider)
		execModel = strings.TrimSpace(in.ctoFallbackOverride.Model)
	}

	revProvider, revModel = strings.TrimSpace(in.ReviewerProvider), strings.TrimSpace(in.ReviewerModel)
	lockedTester := false
	if hasGrant {
		if locked, ok := grant.LockedRoleConfig("TESTER"); ok {
			lockedTester = true
			if locked.Provider != "" {
				revProvider = locked.Provider
			}
			if locked.Model != "" {
				revModel = locked.Model
			}
		}
	}
	if !lockedTester && (revProvider == "" || revModel == "") {
		if cfg, cfgErr := c.Store.ResolveRoleConfig(ctx, projectID, string(sid), "TESTER"); cfgErr == nil {
			if revProvider == "" {
				revProvider = cfg.Provider
			}
			if revProvider == "" || strings.EqualFold(strings.TrimSpace(cfg.Provider), revProvider) {
				if revModel == "" {
					revModel = cfg.Model
				}
			}
		}
	}
	return execProvider, execModel, execEffort, revProvider, revModel
}

func (c *Coordinator) setAutoFixRun(sid domain.SessionID, runID string, active bool) {
	if c == nil || sid == "" || runID == "" {
		return
	}
	c.autoFixMu.Lock()
	defer c.autoFixMu.Unlock()
	if active {
		if c.activeAutoFixRuns == nil {
			c.activeAutoFixRuns = make(map[domain.SessionID]string)
		}
		c.activeAutoFixRuns[sid] = runID
		return
	}
	if cur, ok := c.activeAutoFixRuns[sid]; ok && cur == runID {
		delete(c.activeAutoFixRuns, sid)
	}
}

func (c *Coordinator) hasAutoFix(sid domain.SessionID, runID string) bool {
	if c == nil {
		return false
	}
	if c.DefaultAutoFixFn != nil || c.AutoFixFreshSessionFn != nil {
		return true
	}
	c.autoFixMu.Lock()
	defer c.autoFixMu.Unlock()
	cur, ok := c.activeAutoFixRuns[sid]
	return ok && cur != "" && (runID == "" || cur == runID)
}

func (c *Coordinator) watchDebounce() time.Duration {
	if c != nil && c.WatchDebounce > 0 {
		return c.WatchDebounce
	}
	return defaultWatchPause
}

func (c *Coordinator) retryBackoff() time.Duration {
	if c != nil && c.RetryBackoff > 0 {
		return c.RetryBackoff
	}
	return defaultRetryBackoff
}

// WatchSessionWorktree polls worktreePath with debounce and invokes onStale if the
// computed worktree revision diverges from expectedRevision.
func WatchSessionWorktree(ctx context.Context, worktreePath, expectedRevision string, debounce time.Duration, onStale func(newRev string)) {
	WatchSessionWorktreeWithOptions(ctx, worktreePath, expectedRevision, debounce, nil, onStale)
}

// WatchSessionWorktreeWithOptions polls worktreePath with debounce while ignoring ignoreGlobs
// so engine/QA artifacts never trigger false STALE. It keeps its staging area in a temporary folder of its own, which is gone
// when it returns.
func WatchSessionWorktreeWithOptions(ctx context.Context, worktreePath, expectedRevision string, debounce time.Duration, ignoreGlobs []string, onStale func(newRev string)) {
	looks := newFolderLooks(filepath.Join(os.TempDir(), "harness-folder-looks-"+uuid.NewString()), time.Now)
	defer looks.removeDirectory()
	looks.watchFolder(ctx, worktreePath, expectedRevision, debounce, ignoreGlobs, onStale)
}

// watchFolderDuringQA watches the folder while a reviewer reads it. It shares its looks with the watcher of accepted tasks, so
// that a folder of which the app already knows everything is not read from the beginning again.
func (c *Coordinator) watchFolderDuringQA(requestContext context.Context, folder, expectedRevision string, ignoreGlobs []string, onStale func(newRevision string)) {
	snapshots, openError := TaskSnapshotsForStore(requestContext, c.Store)
	if openError != nil {
		WatchSessionWorktreeWithOptions(requestContext, folder, expectedRevision, c.watchDebounce(), ignoreGlobs, onStale)
		return
	}
	snapshots.folderLooks().watchFolder(requestContext, folder, expectedRevision, c.watchDebounce(), ignoreGlobs, onStale)
}

// watchFolder looks at the folder again and again until its context ends. When two looks in a row find the same revision and it
// is not the expected one, it calls onStale once and ends. The pause begins when a look has ended, so a large folder does not
// keep the disk busy all the time.
func (looks *folderLooks) watchFolder(requestContext context.Context, root, expectedRevision string, pause time.Duration, ignoreGlobs []string, onStale func(newRevision string)) {
	if strings.TrimSpace(root) == "" || strings.TrimSpace(expectedRevision) == "" || onStale == nil {
		return
	}
	if pause <= 0 {
		pause = defaultWatchPause
	}
	var held *watchedFolder
	var release func()
	defer func() {
		if release != nil {
			release()
		}
	}()
	pendingRevision := ""
	for {
		select {
		case <-requestContext.Done():
			return
		case <-time.After(pause):
		}
		if held == nil {
			folder, folderError := canonicalFolder(root)
			if folderError != nil {
				continue
			}
			held, release = looks.holdFolder(folder, ignoreGlobs)
		}
		seen, lookError := held.lookFreely(requestContext)
		if lookError != nil {
			continue
		}
		if seen.Revision == expectedRevision {
			pendingRevision = ""
			continue
		}
		if seen.Revision != pendingRevision {
			pendingRevision = seen.Revision
			continue
		}
		onStale(seen.Revision)
		return
	}
}

// FormatStructuredBlocker formats blocker reasons consistently with step, reason,
// resume condition, and responsible actor ([Bước] Lý do · Xử lý: <Owner/Executor>).
func FormatStructuredBlocker(step, reason, nextCondition, actor string) string {
	trimmedReason := strings.TrimSpace(reason)
	if trimmedReason == "" {
		trimmedReason = "blocked"
	}
	if hasStructuredBlockerPrefix(trimmedReason) && strings.Contains(trimmedReason, "· Xử lý:") {
		return trimmedReason
	}
	step = strings.ToUpper(strings.TrimSpace(step))
	if step == "" {
		step = BlockerStepInit
	}
	actor = strings.TrimSpace(actor)
	if actor == "" {
		actor = BlockerActorOwner
	}
	trimmedNext := strings.TrimSpace(nextCondition)
	if trimmedNext != "" {
		return fmt.Sprintf("[%s] %s; %s · Xử lý: %s", step, trimmedReason, trimmedNext, actor)
	}
	return fmt.Sprintf("[%s] %s · Xử lý: %s", step, trimmedReason, actor)
}

func hasStructuredBlockerPrefix(reason string) bool {
	for _, prefix := range []string{"[INIT] ", "[LINT] ", "[QA] ", "[MERGE] ", "[GRANT] "} {
		if strings.HasPrefix(reason, prefix) {
			return true
		}
	}
	return false
}

// IsTransientHarnessError reports whether an error is a temporary transport,
// readiness, rate-limit, or CLI disconnect failure eligible for bounded retry.
func IsTransientHarnessError(err error) bool {
	if isCommandShellError(err) || isEvidenceSetupError(err) {
		return false
	}
	if err == nil {
		return false
	}
	if errors.Is(err, context.Canceled) || errors.Is(err, ErrCutoffReached) || errors.Is(err, ErrEscalationLocked) ||
		errors.Is(err, ErrSessionNotFound) || errors.Is(err, ErrWorktreeMissing) || errors.Is(err, ErrMissingVerificationConfig) ||
		errors.Is(err, ErrMissingRealAppTestCmd) || errors.Is(err, ErrScopeViolation) || errors.Is(err, ErrProtectedVerificationTampered) ||
		errors.Is(err, ErrSliceLimitExceeded) || errors.Is(err, ErrExecutorStalled) || errors.Is(err, ErrTurnNeedsInput) || errors.Is(err, ErrAntimockRejected) {
		return false
	}
	msg := strings.ToLower(strings.TrimSpace(err.Error()))
	for _, nonTransient := range []string{
		"missing owner", "missing grant", "grant is not approved", "grant expired", "grant revoked",
		"permission", "forbidden", "unauthorized", "401", "403",
		"read-only", "read_only", "cannot guarantee read-only", "không hỗ trợ ép chế độ chỉ đọc",
		"not support", "unsupported", "scope violation", "outside grant", "outside integration grant",
		"escalation", "executor turn still running", "cutoff", "context canceled", "cancelled",
		"not configured", "invalid grant", "invalid config", "invalid model", "role independence",
		"protected verification", "slice limit",
	} {
		if strings.Contains(msg, nonTransient) {
			return false
		}
	}
	if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) || errors.Is(err, context.DeadlineExceeded) {
		return true
	}
	var netErr net.Error
	if errors.As(err, &netErr) && netErr.Timeout() {
		return true
	}
	for _, transient := range []string{
		"eof", "unexpected eof", "broken pipe", "connection reset", "connection refused",
		"connection closed", "disconnect", "disconnected", "controller not running",
		"controller is not running", "not ready", "daemon not ready", "starting up",
		"temporary", "temporarily unavailable", "try again", "timeout", "timed out",
		"deadline exceeded", "too many requests", "returned empty response", "rate limit",
		"429", "500", "502", "503", "504", "bad gateway", "service unavailable",
		"gateway timeout", "internal server error", "overloaded",
	} {
		if strings.Contains(msg, transient) {
			return true
		}
	}
	return false
}

// isOwnerConfigOrPermissionError routes settings and access problems back to the owner.
func isOwnerConfigOrPermissionError(err error) bool {
	if isCommandShellError(err) || isEvidenceSetupError(err) {
		return true
	}
	if err == nil {
		return false
	}
	if errors.Is(err, ErrMissingVerificationConfig) || errors.Is(err, ErrMissingRealAppTestCmd) || errors.Is(err, ErrProtectedVerificationTampered) {
		return true
	}
	msg := strings.ToLower(err.Error())
	for _, marker := range []string{
		"grant", "permission", "unauthorized", "forbidden",
		"read-only", "read_only", "missing owner", "not configured",
	} {
		if strings.Contains(msg, marker) {
			return true
		}
	}
	return false
}

func retryTransient[T any](ctx context.Context, backoff time.Duration, shouldStopFn func() bool, fn func() (T, error)) (T, error) {
	if backoff <= 0 {
		backoff = defaultRetryBackoff
	}
	var zero T
	for attempt := 0; ; attempt++ {
		res, err := fn()
		if err == nil {
			return res, nil
		}
		if attempt >= maxTransientHarnessRetries || !IsTransientHarnessError(err) {
			return res, err
		}
		if shouldStopFn != nil && shouldStopFn() {
			return zero, ErrCutoffReached
		}
		if ctx.Err() != nil {
			return zero, ctx.Err()
		}
		wait := backoff * time.Duration(attempt+1)
		timer := time.NewTimer(wait)
		select {
		case <-ctx.Done():
			timer.Stop()
			return zero, ctx.Err()
		case <-timer.C:
		}
		if shouldStopFn != nil && shouldStopFn() {
			return zero, ErrCutoffReached
		}
	}
}

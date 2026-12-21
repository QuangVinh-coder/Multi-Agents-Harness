package harnessloop

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"strings"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/processalive"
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
)

// CaptureStartupRuns snapshots active review runs before the HTTP API opens so startup reconcile only touches pre-boot runs.
func (c *Coordinator) CaptureStartupRuns(ctx context.Context) ([]store.HarnessReviewState, error) {
	if c == nil || c.Store == nil {
		return nil, errors.New("review store is required")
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
// and verifying run_id + qa_round_id in a short transaction before releasing each lock.
func (c *Coordinator) ReconcileCapturedRuns(ctx context.Context, candidates []store.HarnessReviewState) ([]domain.SessionID, error) {
	if c == nil || c.Store == nil {
		return nil, errors.New("review store is required")
	}
	return c.Store.ReconcileHarnessRunsSnapshot(ctx, candidates, func(state store.HarnessReviewState) (bool, string) {
		if state.ActivePID > 0 && IsProcessAlive(state.ActivePID) {
			if state.ActivePIDStartedAt != nil && !state.ActivePIDStartedAt.IsZero() && !processalive.MatchesIdentity(state.ActivePID, *state.ActivePIDStartedAt) {
				// PID was recycled by the OS for an unrelated process; do not kill it.
			} else {
				_ = KillProcessTree(state.ActivePID)
				if IsProcessAlive(state.ActivePID) {
					return false, fmt.Sprintf("active %s process %d is still running", state.ActiveStage, state.ActivePID)
				}
			}
		}
		if c.ConfirmRunStoppedFn != nil {
			stopped, reason := c.ConfirmRunStoppedFn(ctx, state)
			if !stopped {
				if strings.TrimSpace(reason) == "" {
					reason = fmt.Sprintf("active %s runtime handle could not be confirmed stopped", state.ActiveStage)
				}
				return false, reason
			}
			return true, ""
		}
		if state.ActivePID <= 0 {
			return false, fmt.Sprintf("active %s run has no PID and no runtime stop-checker", state.ActiveStage)
		}
		return true, ""
	})
}

func (c *Coordinator) confirmExecutorStopped(ctx context.Context, state store.HarnessReviewState) bool {
	if state.ActivePID > 0 && IsProcessAlive(state.ActivePID) {
		if state.ActivePIDStartedAt == nil || state.ActivePIDStartedAt.IsZero() || processalive.MatchesIdentity(state.ActivePID, *state.ActivePIDStartedAt) {
			_ = KillProcessTree(state.ActivePID)
			if IsProcessAlive(state.ActivePID) {
				return false
			}
		}
	}
	if c.ConfirmRunStoppedFn != nil {
		stopped, _ := c.ConfirmRunStoppedFn(ctx, state)
		return stopped
	}
	return true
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
	return 250 * time.Millisecond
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
// so engine/QA artifacts never trigger false STALE.
func WatchSessionWorktreeWithOptions(ctx context.Context, worktreePath, expectedRevision string, debounce time.Duration, ignoreGlobs []string, onStale func(newRev string)) {
	if strings.TrimSpace(worktreePath) == "" || strings.TrimSpace(expectedRevision) == "" || onStale == nil {
		return
	}
	if debounce <= 0 {
		debounce = 250 * time.Millisecond
	}
	ticker := time.NewTicker(debounce)
	defer ticker.Stop()

	var pendingRev string
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			rev, _, err := ComputeWorktreeRevisionWithOptions(ctx, worktreePath, ignoreGlobs)
			if err != nil {
				continue
			}
			if rev == expectedRevision {
				pendingRev = ""
				continue
			}
			if pendingRev == "" {
				pendingRev = rev
				continue
			}
			if rev != pendingRev {
				pendingRev = rev
				continue
			}
			onStale(rev)
			return
		}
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

func isOwnerConfigOrPermissionError(err error) bool {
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

package harnessloop

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"

	"github.com/aoagents/agent-orchestrator/backend/internal/access"
	"github.com/aoagents/agent-orchestrator/backend/internal/cdc"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/processalive"
	"github.com/aoagents/agent-orchestrator/backend/internal/review"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

var (
	// ErrEscalationLocked is returned when a session has hit the QA escalation cap and requires CTO arbitration.
	ErrEscalationLocked = errors.New("harness review is locked for CTO arbitration")
	// ErrSessionNotFound is returned when the target session does not exist.
	ErrSessionNotFound = errors.New("session not found")
	// ErrWorktreeMissing is returned when the session has no recorded workspace path.
	ErrWorktreeMissing = errors.New("session workspace path is empty")
	// ErrMissingVerificationConfig is returned when Owner project lintCmd/testCmd is not configured.
	ErrMissingVerificationConfig = errors.New("project lintCmd/testCmd verification config is missing")
	// ErrMissingRealAppTestCmd is returned when Owner project real_app_test_cmd is not configured.
	ErrMissingRealAppTestCmd = errors.New("missing Owner project real_app_test_cmd")
	// ErrCutoffReached is returned when Full Auto hits deadline or Stop at a clean turn boundary.
	ErrCutoffReached = errors.New("harness full auto cutoff reached at turn boundary")
)

// ReviewStore is the subset of sqlite store.Store methods required by Coordinator.
type ReviewStore interface {
	GetSession(ctx context.Context, id domain.SessionID) (domain.SessionRecord, bool, error)
	GetHarnessGrant(ctx context.Context, sessionID domain.SessionID) (store.HarnessGrant, error)
	ListHarnessGrants(ctx context.Context) ([]store.HarnessGrant, error)
	UpsertRoleConfig(ctx context.Context, in store.UpsertRoleConfigInput) (store.HarnessRoleConfig, error)
	ListRoleConfigs(ctx context.Context, scopeType, scopeID string) ([]store.HarnessRoleConfig, error)
	ResolveRoleConfig(ctx context.Context, projectID, sessionID, role string) (store.HarnessRoleConfig, error)
	AcquireHarnessRun(ctx context.Context, in store.AcquireHarnessRunInput) (store.HarnessReviewRound, error)
	UpdateActiveHarnessPID(ctx context.Context, sessionID domain.SessionID, runID string, pid int, startedAt time.Time) error
	UpdateActiveHarnessRuntime(ctx context.Context, sessionID domain.SessionID, runID, handle, launchID, reviewSessionID string) error
	TransitionHarnessStage(ctx context.Context, in store.TransitionHarnessStageInput) (store.HarnessReviewState, error)
	CompleteHarnessRun(ctx context.Context, in store.CompleteHarnessRunInput) (store.HarnessReviewState, error)
	MarkStale(ctx context.Context, sessionID domain.SessionID, currentRevision, reason string) (store.HarnessReviewState, error)
	MarkStaleIfMatches(ctx context.Context, in store.MarkStaleIfMatchesInput) (store.HarnessReviewState, error)
	MarkStaleKeepLock(ctx context.Context, sessionID domain.SessionID, runID, currentRevision, reason string) (store.HarnessReviewState, error)
	MarkStaleKeepLockForRound(ctx context.Context, sessionID domain.SessionID, runID, expectedQARoundID, expectedRevision, currentRevision, reason string) (store.HarnessReviewState, error)
	ReleaseStaleHarnessRun(ctx context.Context, sessionID domain.SessionID, runID string) (store.HarnessReviewState, error)
	ReleaseHarnessRunLock(ctx context.Context, sessionID domain.SessionID, runID string) (store.HarnessReviewState, error)
	ReleaseHarnessRunLockForRound(ctx context.Context, sessionID domain.SessionID, runID, expectedQARoundID string) (store.HarnessReviewState, error)
	MarkNeedsYou(ctx context.Context, sessionID domain.SessionID, reason string, violatingFiles []string) (store.HarnessReviewState, error)
	MarkNeedsYouIfMatches(ctx context.Context, in store.MarkNeedsYouIfMatchesInput) (store.HarnessReviewState, error)
	MarkNeedsYouKeepLock(ctx context.Context, sessionID domain.SessionID, runID, reason string, violatingFiles []string) (store.HarnessReviewState, error)
	MarkNeedsYouKeepLockForRound(ctx context.Context, sessionID domain.SessionID, runID, expectedQARoundID, expectedRevision, reason string, violatingFiles []string) (store.HarnessReviewState, error)
	ReconcileInterruptedHarnessRuns(ctx context.Context, confirmStopped func(pid int) bool) ([]domain.SessionID, error)
	SnapshotActiveHarnessRuns(ctx context.Context) ([]store.HarnessReviewState, error)
	ReconcileHarnessRunsSnapshot(ctx context.Context, candidates []store.HarnessReviewState, confirmStopped func(state store.HarnessReviewState) (bool, string)) ([]domain.SessionID, error)
	ReconcileInterruptedHarnessRunsWithStartTime(ctx context.Context, confirmStopped func(state store.HarnessReviewState) (bool, string)) ([]domain.SessionID, error)
	GetProjectHarnessCommands(ctx context.Context, projectID domain.ProjectID) (string, string, error)
	GetHarnessReviewSnapshot(ctx context.Context, sessionID domain.SessionID) (store.HarnessReviewSnapshot, error)
	MarkHarnessInitialExecDone(ctx context.Context, sessionID domain.SessionID, revision string) error
	CheckHarnessWorktreeAvailable(ctx context.Context, worktreePath string, excludeSessionID domain.SessionID) error
	UpdateHarnessGrantBaseRevision(ctx context.Context, sessionID domain.SessionID, baseRevision string) error
	CountCTORetriesSinceLastPass(ctx context.Context, sessionID domain.SessionID) (int, error)
	CTOStagnationStats(ctx context.Context, sessionID domain.SessionID) (store.CTOStagnationStats, error)
	StartCTOArbitration(ctx context.Context, sessionID domain.SessionID) (store.HarnessReviewState, error)
	ApplyCTOArbitrationDecision(ctx context.Context, in store.ApplyCTOArbitrationInput) (store.HarnessReviewState, error)
}

// EventPublisher publishes live CDC events (satisfied by *cdc.Broadcaster).
type EventPublisher interface {
	Publish(e cdc.Event)
}

// InitialExecRequest describes the initial task implementation turn dispatched to Executor.
type InitialExecRequest struct {
	SessionID          domain.SessionID
	ProjectID          domain.ProjectID
	RunID              string
	WorktreePath       string
	Scope              string
	BaseRevision       string
	ExecutorProvider   string
	ExecutorModel      string
	ExecutorEffort     string
	MergeConflictFiles []string
	ShouldStop         func() bool
}

// FixRequest describes a lint or QA failure passed to an automated Executor fix hook.
type FixRequest struct {
	SessionID        domain.SessionID
	WorktreePath     string
	Stage            string
	Revision         string
	Output           string
	Digest           string
	Summary          string
	Findings         []store.HarnessReviewFinding
	ViolatingFiles   []string
	AllowedScope     string
	ExecutorProvider string
	ExecutorModel    string
	ExecutorEffort   string
}

// QARequest describes a clean, lint-verified worktree revision ready for independent QA review.
type QARequest struct {
	SessionID        domain.SessionID
	RunID            string
	QARoundID        string
	Revision         string
	WorktreePath     string
	AccessToken      string
	ExecutorProvider string
	ExecutorModel    string
	ReviewerProvider string
	ReviewerModel    string
}

// QAResult is the verdict returned by an automated QA hook.
type QAResult struct {
	Status   string
	Summary  string
	Findings []store.HarnessReviewFinding
}

const (
	CTODecisionRetryFix      = "RETRY_FIX"
	CTODecisionApprove       = "CTO_APPROVE"
	CTODecisionEscalateOwner = "ESCALATE_OWNER"
)

// CTORequest describes an escalated session at Escalation Cap = 2 for read-only CTO arbitration.
type CTORequest struct {
	SessionID            domain.SessionID
	RunID                string
	QARoundID            string
	Revision             string
	WorktreePath         string
	QAFailCount          int
	LastSummary          string
	LastFindings         []store.HarnessReviewFinding
	RepeatedSameError    bool
	ConsecutiveSameError int
	PriorQASummaries     []string
	ExecutorProvider     string
	ExecutorModel        string
	ReviewerProvider     string
	ReviewerModel        string
}

// CTOResult is the structured decision returned by the read-only CTO arbitrator.
type CTOResult struct {
	Decision string
	Reason   string
	Guidance string
	Provider string
	Model    string
}

// TriggerReviewInput configures a single TriggerReview invocation.
type TriggerReviewInput struct {
	SessionID            domain.SessionID
	WorktreePath         string
	LintCmd              string
	TestCmd              string
	Timeout              time.Duration
	CoalesceDuplicate    bool
	ExecutorProvider     string
	ExecutorModel        string
	ReviewerProvider     string
	ReviewerModel        string
	RequireInitialExec   bool
	ShouldStopFn         func() bool
	InitialExecFn        func(ctx context.Context, req InitialExecRequest) error
	PrepareIntegrationFn func(ctx context.Context, req InitialExecRequest) error
	AutoFixFn            func(ctx context.Context, req FixRequest) error
	AutoQAFn             func(ctx context.Context, req QARequest) (QAResult, error)
	AutoCTOFn            func(ctx context.Context, req CTORequest) (CTOResult, error)
	VerifyQARealAppFn    func(ctx context.Context, req QARequest, res QAResult) error
	CleanupReviewerFn    func(ctx context.Context, req QARequest) error
}

// SubmitQAInput records an independent QA verdict against an active QA run.
type SubmitQAInput struct {
	SessionID        domain.SessionID
	RunID            string
	QARoundID        string
	ExpectedRevision string
	Status           string
	Summary          string
	Findings         []store.HarnessReviewFinding
}

// ExecutorReadOnlyChecker verifies whether an Executor session + provider can
// guarantee adapter-enforced read-only confinement before running an audit turn.
type ExecutorReadOnlyChecker interface {
	CheckExecutorReadOnly(ctx context.Context, sessionID domain.SessionID, provider string) error
}

// Coordinator orchestrates M2 review loops, role independence, worktree revision fencing,
// process-tree lint/test execution, startup reconciliation, and CDC SSE emission.
type Coordinator struct {
	Store                    ReviewStore
	Broadcaster              EventPublisher
	CDCSource                cdc.Source
	Access                   *access.Registry
	ReadOnlyChecker          review.ReadOnlyChecker
	ExecutorReadOnlyChecker  ExecutorReadOnlyChecker
	RunLintFn                func(ctx context.Context, worktreePath, lintCmd, testCmd string, timeout time.Duration, onStart func(pid int)) (LintTestResult, error)
	ConfirmRunStoppedFn      func(ctx context.Context, state store.HarnessReviewState) (stopped bool, reason string)
	CleanupReviewerFn        func(ctx context.Context, req QARequest) error
	DefaultInitialExecFn     func(ctx context.Context, req InitialExecRequest) error
	DefaultAutoFixFn         func(ctx context.Context, req FixRequest) error
	DefaultAutoQAFn          func(ctx context.Context, req QARequest) (QAResult, error)
	DefaultAutoCTOFn         func(ctx context.Context, req CTORequest) (CTOResult, error)
	DefaultVerifyQARealAppFn func(ctx context.Context, req QARequest, res QAResult) error
	WatchDebounce            time.Duration
	RetryBackoff             time.Duration
	autoFixMu                sync.Mutex
	activeAutoFixRuns        map[domain.SessionID]string
	verifyMu                 sync.Mutex
	verifiedRealApp          map[string]struct{}
}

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
// It returns a real blocker immediately and never answers the prompt itself.
func (c *Coordinator) WaitForWorkerTurn(ctx context.Context, sid domain.SessionID, stop <-chan struct{}, shouldStop func() bool) (store.HarnessReviewSnapshot, error) {
	if c == nil || c.Store == nil {
		return store.HarnessReviewSnapshot{}, errors.New("review store is required")
	}
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	for {
		snap, err := c.Store.GetHarnessReviewSnapshot(ctx, sid)
		if err != nil {
			return snap, err
		}
		if shouldStop != nil && shouldStop() {
			return snap, ErrCutoffReached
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

// TriggerReview runs the fenced lint/test -> QA review loop on the session's worktree.
func (c *Coordinator) TriggerReview(ctx context.Context, in TriggerReviewInput) (store.HarnessReviewSnapshot, error) {
	if c == nil || c.Store == nil {
		return store.HarnessReviewSnapshot{}, errors.New("review store is required")
	}
	sid := domain.SessionID(strings.TrimSpace(string(in.SessionID)))
	if sid == "" {
		return store.HarnessReviewSnapshot{}, errors.New("sessionId is required")
	}

	var projectID string
	worktreePath := strings.TrimSpace(in.WorktreePath)
	sess, found, err := c.Store.GetSession(ctx, sid)
	if err != nil {
		return store.HarnessReviewSnapshot{}, fmt.Errorf("get session %s: %w", sid, err)
	}
	if found {
		projectID = string(sess.ProjectID)
		if worktreePath == "" {
			worktreePath = strings.TrimSpace(sess.Metadata.WorkspacePath)
		}
	} else if worktreePath == "" {
		return store.HarnessReviewSnapshot{}, ErrSessionNotFound
	}
	if worktreePath == "" {
		return store.HarnessReviewSnapshot{}, ErrWorktreeMissing
	}
	if wtErr := c.Store.CheckHarnessWorktreeAvailable(ctx, worktreePath, sid); wtErr != nil {
		return store.HarnessReviewSnapshot{}, wtErr
	}

	var grant store.HarnessGrant
	hasGrant := false
	if g, gErr := c.Store.GetHarnessGrant(ctx, sid); gErr == nil {
		if valErr := g.ValidateApprovedForRun(); valErr != nil {
			return store.HarnessReviewSnapshot{}, valErr
		}
		grant = g
		hasGrant = true
	} else if !errors.Is(gErr, store.ErrHarnessGrantNotFound) {
		return store.HarnessReviewSnapshot{}, gErr
	}

	execProvider, execModel := strings.TrimSpace(in.ExecutorProvider), strings.TrimSpace(in.ExecutorModel)
	execEffort := ""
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

	revProvider, revModel := strings.TrimSpace(in.ReviewerProvider), strings.TrimSpace(in.ReviewerModel)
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

	if err := store.CheckRoleIndependence(execProvider, execModel, revProvider, revModel); err != nil {
		return store.HarnessReviewSnapshot{}, err
	}

	autoCTOFn := in.AutoCTOFn
	if autoCTOFn == nil {
		autoCTOFn = c.DefaultAutoCTOFn
	}
	snap, err := c.Store.GetHarnessReviewSnapshot(ctx, sid)
	if err != nil {
		return store.HarnessReviewSnapshot{}, err
	}
	if snap.State.EscalationLocked {
		if autoCTOFn == nil {
			return snap, ErrEscalationLocked
		}
		retriesUsed, cntErr := c.Store.CountCTORetriesSinceLastPass(ctx, sid)
		if cntErr != nil || retriesUsed >= store.HarnessMaxCTORetries {
			return snap, ErrEscalationLocked
		}
		earlyAutoFixFn := in.AutoFixFn
		if earlyAutoFixFn == nil {
			earlyAutoFixFn = c.DefaultAutoFixFn
		}
		earlyVerifyQAFn := in.VerifyQARealAppFn
		if earlyVerifyQAFn == nil {
			earlyVerifyQAFn = c.DefaultVerifyQARealAppFn
		}
		ctoSnap, ctoDecision, ctoErr := c.tryCTOArbitration(ctx, sid, worktreePath, snap, "", "", snap.State.CurrentRevision, execProvider, execModel, execEffort, revProvider, revModel, autoCTOFn, earlyAutoFixFn, earlyVerifyQAFn, in.ShouldStopFn)
		if ctoErr != nil {
			return ctoSnap, ctoErr
		}
		if ctoDecision == CTODecisionApprove {
			return ctoSnap, nil
		}
		if ctoDecision != CTODecisionRetryFix {
			return ctoSnap, ErrEscalationLocked
		}
		snap = ctoSnap
	}

	// Strictly read lintCmd/testCmd from Owner-controlled project config; never trust request overrides.
	lintCmd, testCmd, cmdErr := c.Store.GetProjectHarnessCommands(ctx, domain.ProjectID(projectID))
	if cmdErr != nil || (strings.TrimSpace(lintCmd) == "" && strings.TrimSpace(testCmd) == "") {
		_, _ = c.Store.MarkNeedsYou(ctx, sid, FormatStructuredBlocker(BlockerStepInit, "Missing Owner-configured lintCmd/testCmd on project", "Configure project lintCmd/testCmd in Settings and resume", BlockerActorOwner), nil)
		return c.Store.GetHarnessReviewSnapshot(ctx, sid)
	}

	// Fail-closed to Needs you if the reviewer adapter cannot guarantee read-only mode.
	if c.ReadOnlyChecker != nil && revProvider != "" {
		if roErr := c.ReadOnlyChecker.CheckReadOnly(domain.ReviewerHarness(revProvider)); roErr != nil {
			_, _ = c.Store.MarkNeedsYou(ctx, sid, FormatStructuredBlocker(BlockerStepQA, fmt.Sprintf("Reviewer adapter %q cannot guarantee read-only mode: %v", revProvider, roErr), "Select a read-only QA adapter in Settings and resume", BlockerActorOwner), nil)
			return c.Store.GetHarnessReviewSnapshot(ctx, sid)
		}
	}

	if in.ShouldStopFn != nil && in.ShouldStopFn() {
		return snap, ErrCutoffReached
	}

	if snap.State.LintAttempts >= store.HarnessMaxLintAttempts && (lintCmd != "" || testCmd != "") {
		return snap, nil
	}

	initRev, _, revErr := ComputeWorktreeRevision(ctx, worktreePath)
	if revErr != nil {
		return store.HarnessReviewSnapshot{}, revErr
	}

	willRunInitialExec := in.RequireInitialExec && !snap.State.InitialExecDone
	if willRunInitialExec && hasGrant && IsReadOnlyAuditScope(grant.Scope) && c.ExecutorReadOnlyChecker != nil {
		if roErr := c.ExecutorReadOnlyChecker.CheckExecutorReadOnly(ctx, sid, execProvider); roErr != nil {
			roLabel := strings.TrimSpace(execProvider)
			if roLabel == "" {
				roLabel = string(sess.Harness)
			}
			_, _ = c.Store.MarkNeedsYou(ctx, sid, FormatStructuredBlocker(BlockerStepGrant, fmt.Sprintf("Adapter %q không hỗ trợ ép chế độ chỉ đọc (READ_ONLY) cho Executor: %v", roLabel, roErr), "Chọn adapter hỗ trợ READ_ONLY hoặc cấp Grant ghi và chạy lại", BlockerActorOwner), nil)
			return c.Store.GetHarnessReviewSnapshot(ctx, sid)
		}
	}
	acquireStage := store.HarnessStageLint
	usesInitStage := willRunInitialExec || in.PrepareIntegrationFn != nil
	if usesInitStage {
		acquireStage = store.HarnessStageInit
	}

	runID := uuid.NewString()
	acqRound, acqErr := c.Store.AcquireHarnessRun(ctx, store.AcquireHarnessRunInput{
		SessionID:         sid,
		RunID:             runID,
		Stage:             acquireStage,
		Revision:          initRev,
		CoalesceDuplicate: in.CoalesceDuplicate,
		LintCmd:           lintCmd,
		TestCmd:           testCmd,
		ExecutorProvider:  execProvider,
		ExecutorModel:     execModel,
		ReviewerProvider:  revProvider,
		ReviewerModel:     revModel,
	})
	if acqErr != nil {
		return store.HarnessReviewSnapshot{}, acqErr
	}
	if in.CoalesceDuplicate && acqRound.RunID != runID {
		return c.Store.GetHarnessReviewSnapshot(ctx, sid)
	}
	execReq := InitialExecRequest{
		SessionID: sid, ProjectID: domain.ProjectID(projectID), RunID: runID,
		WorktreePath: worktreePath, Scope: grant.Scope, BaseRevision: grant.BaseRevision,
		ExecutorProvider: execProvider, ExecutorModel: execModel, ExecutorEffort: execEffort,
		ShouldStop: in.ShouldStopFn,
	}
	markExecutorBlocked := func(reason string) (store.HarnessReviewSnapshot, error) {
		cleanupCtx := context.WithoutCancel(ctx)
		state, err := c.Store.MarkNeedsYouKeepLock(cleanupCtx, sid, runID, reason, nil)
		if err != nil {
			return store.HarnessReviewSnapshot{}, err
		}
		if c.confirmExecutorStopped(cleanupCtx, state) {
			_, _ = c.Store.ReleaseHarnessRunLock(cleanupCtx, sid, runID)
		}
		return c.Store.GetHarnessReviewSnapshot(cleanupCtx, sid)
	}
	if in.PrepareIntegrationFn != nil {
		if err := in.PrepareIntegrationFn(ctx, execReq); err != nil && !errors.Is(err, ErrCutoffReached) {
			return markExecutorBlocked(FormatStructuredBlocker(BlockerStepMerge, fmt.Sprintf("Auto-merge before integration test failed: %v", err), "Resolve integration merge blocker or clean target worktree and resume", BlockerActorOwner))
		} else if errors.Is(err, ErrCutoffReached) || (in.ShouldStopFn != nil && in.ShouldStopFn()) {
			_, _ = c.Store.ReleaseStaleHarnessRun(context.WithoutCancel(ctx), sid, runID)
			updatedSnap, _ := c.Store.GetHarnessReviewSnapshot(context.WithoutCancel(ctx), sid)
			return updatedSnap, ErrCutoffReached
		}
	}

	initialExecFn := in.InitialExecFn
	if initialExecFn == nil {
		initialExecFn = c.DefaultInitialExecFn
	}
	if willRunInitialExec {
		if initialExecFn == nil {
			_, _ = c.Store.ReleaseStaleHarnessRun(context.WithoutCancel(ctx), sid, runID)
			return store.HarnessReviewSnapshot{}, errors.New("initial executor function is not configured")
		}
		if _, initErr := retryTransient(ctx, c.retryBackoff(), in.ShouldStopFn, func() (struct{}, error) {
			return struct{}{}, initialExecFn(ctx, execReq)
		}); initErr != nil {
			if errors.Is(initErr, ErrCutoffReached) {
				_, _ = c.Store.ReleaseStaleHarnessRun(context.WithoutCancel(ctx), sid, runID)
				updatedSnap, _ := c.Store.GetHarnessReviewSnapshot(context.WithoutCancel(ctx), sid)
				return updatedSnap, ErrCutoffReached
			}
			actor := BlockerActorExecutor
			nextCond := "Check Executor session/runtime and resume"
			if isOwnerConfigOrPermissionError(initErr) {
				actor = BlockerActorOwner
				nextCond = "Fix missing project config, Grant, or adapter permission and resume"
			}
			return markExecutorBlocked(FormatStructuredBlocker(BlockerStepInit, fmt.Sprintf("Initial Executor turn failed: %v", initErr), nextCond, actor))
		}
		if postSnap, psErr := c.Store.GetHarnessReviewSnapshot(context.WithoutCancel(ctx), sid); psErr == nil && postSnap.State.ReviewStatus == store.HarnessReviewStatusNeedsYou {
			_, _ = c.Store.ReleaseHarnessRunLock(context.WithoutCancel(ctx), sid, runID)
			return c.Store.GetHarnessReviewSnapshot(context.WithoutCancel(ctx), sid)
		}
		postInitRev, _, postRevErr := ComputeWorktreeRevision(ctx, worktreePath)
		if postRevErr != nil {
			_, _ = c.Store.ReleaseStaleHarnessRun(context.WithoutCancel(ctx), sid, runID)
			return store.HarnessReviewSnapshot{}, postRevErr
		}
		if markErr := c.Store.MarkHarnessInitialExecDone(ctx, sid, postInitRev); markErr != nil {
			_, _ = c.Store.ReleaseStaleHarnessRun(context.WithoutCancel(ctx), sid, runID)
			return store.HarnessReviewSnapshot{}, markErr
		}
		if in.ShouldStopFn != nil && in.ShouldStopFn() {
			_, _ = c.Store.ReleaseStaleHarnessRun(context.WithoutCancel(ctx), sid, runID)
			updatedSnap, _ := c.Store.GetHarnessReviewSnapshot(context.WithoutCancel(ctx), sid)
			return updatedSnap, ErrCutoffReached
		}
	}

	autoFixFn := in.AutoFixFn
	if autoFixFn == nil {
		autoFixFn = c.DefaultAutoFixFn
	}
	if hasGrant && IsReadOnlyAuditScope(grant.Scope) {
		// Read-only audits must never trigger code-edit auto-fix loops.
		autoFixFn = nil
	}
	if autoFixFn != nil {
		c.setAutoFixRun(sid, runID, true)
		defer c.setAutoFixRun(sid, runID, false)
	}
	scopeCleanupUsed := false
	stageAlreadyAcquired := !usesInitStage
	transitioningFromInit := usesInitStage

	// Enforce Grant AllowedFiles diff scope before lint/test (bounded self-cleanup once per run).
	if cleaned, handled, outSnap, scopeErr := c.enforceScopeWithAutoFix(
		ctx, sid, runID, worktreePath, hasGrant, grant,
		autoFixFn, &scopeCleanupUsed, in.ShouldStopFn,
		execProvider, execModel, execEffort,
	); handled {
		return outSnap, scopeErr
	} else if cleaned {
		stageAlreadyAcquired = false
	}

	timeout := in.Timeout
	if timeout <= 0 {
		timeout = 5 * time.Minute
	}

	runLint := c.RunLintFn
	if runLint == nil {
		runLint = RunLintTest
	}
	autoQAFn := in.AutoQAFn
	if autoQAFn == nil {
		autoQAFn = c.DefaultAutoQAFn
	}
	verifyQAFn := in.VerifyQARealAppFn
	if verifyQAFn == nil {
		verifyQAFn = c.DefaultVerifyQARealAppFn
	}
	cleanupReviewerFn := in.CleanupReviewerFn
	if cleanupReviewerFn == nil {
		cleanupReviewerFn = c.CleanupReviewerFn
	}

	for {
		snap, err = c.Store.GetHarnessReviewSnapshot(ctx, sid)
		if err != nil {
			_, _ = c.Store.ReleaseStaleHarnessRun(context.WithoutCancel(ctx), sid, runID)
			return store.HarnessReviewSnapshot{}, err
		}
		if snap.State.EscalationLocked {
			_, _ = c.Store.ReleaseStaleHarnessRun(context.WithoutCancel(ctx), sid, runID)
			return snap, ErrEscalationLocked
		}

		// Phase 1: Lint & Test (bounded to HarnessMaxLintAttempts across commits/restarts).
		var (
			rev     string
			lintRes LintTestResult
		)
		for {
			snap, err = c.Store.GetHarnessReviewSnapshot(ctx, sid)
			if err != nil {
				_, _ = c.Store.ReleaseStaleHarnessRun(context.WithoutCancel(ctx), sid, runID)
				return store.HarnessReviewSnapshot{}, err
			}
			if snap.State.LintAttempts >= store.HarnessMaxLintAttempts && (lintCmd != "" || testCmd != "") {
				_, _ = c.Store.ReleaseStaleHarnessRun(context.WithoutCancel(ctx), sid, runID)
				return c.Store.GetHarnessReviewSnapshot(ctx, sid)
			}

			rev, _, revErr = ComputeWorktreeRevision(ctx, worktreePath)
			if revErr != nil {
				_, _ = c.Store.ReleaseStaleHarnessRun(context.WithoutCancel(ctx), sid, runID)
				return store.HarnessReviewSnapshot{}, revErr
			}

			if !stageAlreadyAcquired {
				if in.ShouldStopFn != nil && in.ShouldStopFn() {
					_, _ = c.Store.ReleaseStaleHarnessRun(context.WithoutCancel(ctx), sid, runID)
					updatedSnap, _ := c.Store.GetHarnessReviewSnapshot(context.WithoutCancel(ctx), sid)
					return updatedSnap, ErrCutoffReached
				}
				if _, handled, outSnap, scopeErr := c.enforceScopeWithAutoFix(
					ctx, sid, runID, worktreePath, hasGrant, grant,
					autoFixFn, &scopeCleanupUsed, in.ShouldStopFn,
					execProvider, execModel, execEffort,
				); handled {
					return outSnap, scopeErr
				}
				rev, _, revErr = ComputeWorktreeRevision(ctx, worktreePath)
				if revErr != nil {
					_, _ = c.Store.ReleaseStaleHarnessRun(context.WithoutCancel(ctx), sid, runID)
					return store.HarnessReviewSnapshot{}, revErr
				}

				trInput := store.TransitionHarnessStageInput{
					SessionID:   sid,
					RunID:       runID,
					NextStage:   store.HarnessStageLint,
					NewRevision: rev,
				}
				if transitioningFromInit {
					trInput.PreviousRoundStatus = store.HarnessRoundStatusPass
					trInput.PreviousRoundSummary = "initial executor turn completed"
					transitioningFromInit = false
				}
				if _, trErr := c.Store.TransitionHarnessStage(ctx, trInput); trErr != nil {
					_, _ = c.Store.ReleaseStaleHarnessRun(context.WithoutCancel(ctx), sid, runID)
					return store.HarnessReviewSnapshot{}, trErr
				}
			}
			stageAlreadyAcquired = false

			var runErr error
			lintRes, runErr = runLint(ctx, worktreePath, lintCmd, testCmd, timeout, func(pid int) {
				startedAt, ok := processalive.StartTime(pid)
				if !ok {
					startedAt = time.Now().UTC()
				}
				_ = c.Store.UpdateActiveHarnessPID(ctx, sid, runID, pid, startedAt)
			})
			if runErr != nil {
				_, _ = c.Store.CompleteHarnessRun(context.WithoutCancel(ctx), store.CompleteHarnessRunInput{
					SessionID:        sid,
					RunID:            runID,
					ExpectedRevision: rev,
					Status:           store.HarnessRoundStatusLintFail,
					Summary:          runErr.Error(),
				})
				return store.HarnessReviewSnapshot{}, runErr
			}

			if lintRes.Passed {
				break
			}

			unchangedDigest := lintRes.Digest != "" && snap.State.LastLintDigest == lintRes.Digest
			summary := "lint/test failed"
			if lintRes.TimedOut {
				summary = "lint/test timed out and process tree was killed"
			} else if unchangedDigest {
				summary = "lint/test failed with unchanged digest (early stop)"
			}

			willStop := unchangedDigest || (snap.State.LintAttempts+1 >= store.HarnessMaxLintAttempts) || autoFixFn == nil
			if willStop {
				if _, compErr := c.Store.CompleteHarnessRun(ctx, store.CompleteHarnessRunInput{
					SessionID:        sid,
					RunID:            runID,
					ExpectedRevision: rev,
					Status:           store.HarnessRoundStatusLintFail,
					Summary:          summary,
					LintOutput:       lintRes.Output,
					LintDigest:       lintRes.Digest,
				}); compErr != nil {
					return store.HarnessReviewSnapshot{}, compErr
				}
				return c.Store.GetHarnessReviewSnapshot(ctx, sid)
			}

			if in.ShouldStopFn != nil && in.ShouldStopFn() {
				_, _ = c.Store.ReleaseStaleHarnessRun(context.WithoutCancel(ctx), sid, runID)
				updatedSnap, _ := c.Store.GetHarnessReviewSnapshot(context.WithoutCancel(ctx), sid)
				return updatedSnap, ErrCutoffReached
			}

			if _, trErr := c.Store.TransitionHarnessStage(ctx, store.TransitionHarnessStageInput{
				SessionID:            sid,
				RunID:                runID,
				NextStage:            store.HarnessStageFix,
				ExpectedRevision:     rev,
				PreviousRoundStatus:  store.HarnessRoundStatusLintFail,
				PreviousRoundSummary: summary,
				PreviousLintOutput:   lintRes.Output,
				PreviousLintDigest:   lintRes.Digest,
			}); trErr != nil {
				_, _ = c.Store.ReleaseStaleHarnessRun(context.WithoutCancel(ctx), sid, runID)
				return store.HarnessReviewSnapshot{}, trErr
			}

			if in.ShouldStopFn != nil && in.ShouldStopFn() {
				_, _ = c.Store.ReleaseStaleHarnessRun(context.WithoutCancel(ctx), sid, runID)
				updatedSnap, _ := c.Store.GetHarnessReviewSnapshot(context.WithoutCancel(ctx), sid)
				return updatedSnap, ErrCutoffReached
			}

			if _, fixErr := retryTransient(ctx, c.retryBackoff(), in.ShouldStopFn, func() (struct{}, error) {
				return struct{}{}, autoFixFn(ctx, FixRequest{
					SessionID:        sid,
					WorktreePath:     worktreePath,
					Stage:            store.HarnessStageLint,
					Revision:         rev,
					Output:           lintRes.Output,
					Digest:           lintRes.Digest,
					Summary:          summary,
					ExecutorProvider: execProvider,
					ExecutorModel:    execModel,
					ExecutorEffort:   execEffort,
				})
			}); fixErr != nil {
				if errors.Is(fixErr, ErrCutoffReached) {
					_, _ = c.Store.ReleaseStaleHarnessRun(context.WithoutCancel(ctx), sid, runID)
					updatedSnap, _ := c.Store.GetHarnessReviewSnapshot(context.WithoutCancel(ctx), sid)
					return updatedSnap, ErrCutoffReached
				}
				actor := BlockerActorExecutor
				nextCond := "Fix remaining lint/test failures within Grant scope and re-run"
				if isOwnerConfigOrPermissionError(fixErr) {
					actor = BlockerActorOwner
					nextCond = "Fix missing Grant or adapter permission and resume"
				}
				_, _ = c.Store.MarkNeedsYouKeepLock(context.WithoutCancel(ctx), sid, runID, FormatStructuredBlocker(BlockerStepLint, fmt.Sprintf("Executor auto-fix failed: %v", fixErr), nextCond, actor), nil)
				_, _ = c.Store.ReleaseHarnessRunLock(context.WithoutCancel(ctx), sid, runID)
				return c.Store.GetHarnessReviewSnapshot(context.WithoutCancel(ctx), sid)
			}
			if postSnap, psErr := c.Store.GetHarnessReviewSnapshot(context.WithoutCancel(ctx), sid); psErr == nil && postSnap.State.ReviewStatus == store.HarnessReviewStatusNeedsYou {
				_, _ = c.Store.ReleaseHarnessRunLock(context.WithoutCancel(ctx), sid, runID)
				return c.Store.GetHarnessReviewSnapshot(context.WithoutCancel(ctx), sid)
			}
		}

		// Enforce Grant AllowedFiles diff scope again before QA (in case lint/fix touched files outside scope).
		if cleaned, handled, outSnap, scopeErr := c.enforceScopeWithAutoFix(
			ctx, sid, runID, worktreePath, hasGrant, grant,
			autoFixFn, &scopeCleanupUsed, in.ShouldStopFn,
			execProvider, execModel, execEffort,
		); handled {
			return outSnap, scopeErr
		} else if cleaned {
			stageAlreadyAcquired = false
			continue
		}

		// Phase 2: Independent QA review on verified revision under the same active_run_id lock.
		if in.ShouldStopFn != nil && in.ShouldStopFn() {
			_, _ = c.Store.ReleaseStaleHarnessRun(context.WithoutCancel(ctx), sid, runID)
			updatedSnap, _ := c.Store.GetHarnessReviewSnapshot(context.WithoutCancel(ctx), sid)
			return updatedSnap, ErrCutoffReached
		}
		qaRev, _, revErr := ComputeWorktreeRevision(ctx, worktreePath)
		if revErr != nil {
			_, _ = c.Store.ReleaseStaleHarnessRun(context.WithoutCancel(ctx), sid, runID)
			return store.HarnessReviewSnapshot{}, revErr
		}
		if qaRev != rev {
			_, _ = c.Store.MarkStaleKeepLock(context.WithoutCancel(ctx), sid, runID, qaRev, "worktree modified between lint and QA")
			_, _ = c.Store.ReleaseStaleHarnessRun(context.WithoutCancel(ctx), sid, runID)
			return c.Store.GetHarnessReviewSnapshot(context.WithoutCancel(ctx), sid)
		}

		qaState, trErr := c.Store.TransitionHarnessStage(ctx, store.TransitionHarnessStageInput{
			SessionID:            sid,
			RunID:                runID,
			NextStage:            store.HarnessStageQA,
			ExpectedRevision:     rev,
			NewRevision:          qaRev,
			PreviousRoundStatus:  store.HarnessRoundStatusPass,
			PreviousRoundSummary: "lint and test passed",
			PreviousLintOutput:   lintRes.Output,
		})
		if trErr != nil {
			_, _ = c.Store.ReleaseStaleHarnessRun(context.WithoutCancel(ctx), sid, runID)
			return store.HarnessReviewSnapshot{}, trErr
		}
		qaRoundID := qaState.ActiveQARoundID

		if autoQAFn == nil {
			return c.Store.GetHarnessReviewSnapshot(ctx, sid)
		}

		var qaAccessToken string
		var qaTokenID string
		if c.Access != nil {
			qaGrant, grantErr := access.NewGrant(access.LevelOperate, []string{projectID}, time.Now().Add(30*time.Minute))
			if grantErr == nil {
				qaGrant.Harness = &access.HarnessScope{
					SessionID: string(sid),
					RunID:     runID,
					Revision:  qaRev,
				}
				if tok, secret, tokErr := c.Access.Create("qa-"+runID, qaGrant, time.Now()); tokErr == nil {
					qaTokenID = tok.ID
					qaAccessToken = secret
				}
			}
		}

		qaReq := QARequest{
			SessionID:        sid,
			RunID:            runID,
			QARoundID:        qaRoundID,
			Revision:         qaRev,
			WorktreePath:     worktreePath,
			AccessToken:      qaAccessToken,
			ExecutorProvider: execProvider,
			ExecutorModel:    execModel,
			ReviewerProvider: revProvider,
			ReviewerModel:    revModel,
		}

		qaCtx, cancelQA := context.WithCancel(ctx)
		watchDone := make(chan struct{})
		go func() {
			defer close(watchDone)
			WatchSessionWorktree(qaCtx, worktreePath, qaRev, c.watchDebounce(), func(newRev string) {
				_, _ = c.Store.MarkStaleKeepLockForRound(context.WithoutCancel(ctx), sid, runID, qaRoundID, qaRev, newRev, "worktree modified during QA")
				cancelQA()
			})
		}()

		qaRes, qaErr := retryTransient(qaCtx, c.retryBackoff(), in.ShouldStopFn, func() (QAResult, error) {
			return autoQAFn(qaCtx, qaReq)
		})
		cancelQA()
		<-watchDone
		if qaTokenID != "" && c.Access != nil {
			_, _, _ = c.Access.Revoke(qaTokenID)
		}

		curSnap, snapErr := c.Store.GetHarnessReviewSnapshot(context.WithoutCancel(ctx), sid)
		if snapErr == nil && (curSnap.State.ReviewStatus == store.HarnessReviewStatusStale || curSnap.State.ReviewStatus == store.HarnessReviewStatusNeedsYou) {
			if curSnap.State.ActiveRunID == runID {
				if cleanupErr := cleanupAndRelease(context.WithoutCancel(ctx), c.Store, cleanupReviewerFn, sid, runID, qaReq); cleanupErr != nil {
					return curSnap, cleanupErr
				}
			}
			return c.Store.GetHarnessReviewSnapshot(context.WithoutCancel(ctx), sid)
		}

		if qaErr != nil || normalizeQAStatus(qaRes.Status) == store.HarnessRoundStatusQABlocked {
			cleanupCtx := context.WithoutCancel(ctx)
			if cleanupReviewerFn != nil {
				if cleanupErr := cleanupReviewerFn(cleanupCtx, qaReq); cleanupErr != nil {
					return store.HarnessReviewSnapshot{}, errors.Join(qaErr, fmt.Errorf("reviewer cleanup failed: %w", cleanupErr))
				}
			}
			reason := strings.TrimSpace(qaRes.Summary)
			if qaErr != nil {
				reason = fmt.Sprintf("QA reviewer could not complete: %v", qaErr)
			}
			if _, completeErr := c.Store.CompleteHarnessRun(cleanupCtx, store.CompleteHarnessRunInput{
				SessionID:        sid,
				RunID:            runID,
				QARoundID:        qaRoundID,
				ExpectedRevision: qaRev,
				Status:           store.HarnessRoundStatusQABlocked,
				Summary:          reason,
			}); completeErr != nil {
				return store.HarnessReviewSnapshot{}, errors.Join(qaErr, completeErr)
			}
			return c.Store.GetHarnessReviewSnapshot(cleanupCtx, sid)
		}

		fixSummary := qaRes.Summary
		fixFindings := qaRes.Findings
		if snapErr == nil && curSnap.State.ActiveRunID == runID && curSnap.State.ActiveStage == store.HarnessStageFix {
			// qa-submit already recorded QA_FAIL and transitioned active_stage=FIX keeping active_run_id locked.
			if autoFixFn == nil {
				return curSnap, nil
			}
			for i := len(curSnap.Rounds) - 1; i >= 0; i-- {
				r := curSnap.Rounds[i]
				if r.RunID == runID && r.Stage == store.HarnessStageQA {
					if strings.TrimSpace(fixSummary) == "" {
						fixSummary = r.Summary
					}
					if len(fixFindings) == 0 && len(r.Findings) > 0 {
						fixFindings = r.Findings
					}
					break
				}
			}
		} else if snapErr == nil && curSnap.State.ActiveRunID != runID {
			// External QA session already completed the run (e.g. QA_PASS or CTO_ARBITRATION).
			if curSnap.State.ReviewStatus == store.HarnessReviewStatusQAPass {
				return c.verifyPostQAPassWorktree(context.WithoutCancel(ctx), sid, worktreePath, runID, qaRoundID, qaRev, curSnap), nil
			}
			if curSnap.State.ReviewStatus == store.HarnessReviewStatusCTOArbitration && curSnap.State.EscalationLocked && autoCTOFn != nil {
				if in.ShouldStopFn == nil || !in.ShouldStopFn() {
					retriesUsed, cntErr := c.Store.CountCTORetriesSinceLastPass(ctx, sid)
					if cntErr == nil && retriesUsed < store.HarnessMaxCTORetries {
						ctoSnap, ctoDecision, ctoErr := c.tryCTOArbitration(ctx, sid, worktreePath, curSnap, runID, qaRoundID, qaRev, execProvider, execModel, execEffort, revProvider, revModel, autoCTOFn, autoFixFn, verifyQAFn, in.ShouldStopFn)
						if ctoErr != nil {
							return ctoSnap, ctoErr
						}
						if ctoDecision == CTODecisionRetryFix {
							return c.TriggerReview(ctx, in)
						}
						return ctoSnap, nil
					}
				}
			}
			normStatus := normalizeQAStatus(qaRes.Status)
			if normStatus == store.HarnessRoundStatusPass || curSnap.State.EscalationLocked || autoFixFn == nil {
				return curSnap, nil
			}
			if _, reAcqErr := c.Store.AcquireHarnessRun(ctx, store.AcquireHarnessRunInput{
				SessionID:        sid,
				RunID:            runID,
				Stage:            store.HarnessStageFix,
				Revision:         qaRev,
				LintCmd:          lintCmd,
				TestCmd:          testCmd,
				ExecutorProvider: execProvider,
				ExecutorModel:    execModel,
				ReviewerProvider: revProvider,
				ReviewerModel:    revModel,
			}); reAcqErr != nil {
				return store.HarnessReviewSnapshot{}, reAcqErr
			}
		} else {
			normStatus := normalizeQAStatus(qaRes.Status)
			if normStatus == store.HarnessRoundStatusPass && verifyQAFn != nil && !c.isRealAppVerified(qaRoundID, qaRev) {
				if vErr := verifyQAFn(ctx, qaReq, qaRes); vErr != nil {
					readOnlyAudit := hasGrant && IsReadOnlyAuditScope(grant.Scope)
					canRouteToFix := !isRealAppConfigError(vErr) &&
						!readOnlyAudit &&
						autoFixFn != nil &&
						(curSnap.State.QAFailCount+1 < store.HarnessEscalationCap)
					if canRouteToFix {
						normStatus = store.HarnessRoundStatusQAFail
						qaRes.Status = store.HarnessRoundStatusQAFail
						realAppSummary := fmt.Sprintf("Real-app verification failed: %v", vErr)
						if strings.TrimSpace(qaRes.Summary) != "" {
							qaRes.Summary = qaRes.Summary + "; " + realAppSummary
						} else {
							qaRes.Summary = realAppSummary
						}
						qaRes.Findings = append(qaRes.Findings, store.HarnessReviewFinding{
							ID:          "REAL_APP_TEST_FAILED",
							Severity:    "HIGH",
							Tier:        "TIER_B",
							Title:       "Real-app test verification failed",
							Description: vErr.Error(),
							Suggestion:  "Fix the failing real-app test / runtime behavior within your Grant scope.",
						})
						fixSummary = qaRes.Summary
						fixFindings = qaRes.Findings
					} else {
						actor := BlockerActorExecutor
						nextCond := "Fix failing real-app verification within Grant scope and re-run QA"
						if isRealAppConfigError(vErr) {
							actor = BlockerActorOwner
							nextCond = "Configure project real_app_test_cmd or restore worktree state and re-run QA"
						}
						_, _ = c.Store.MarkNeedsYouKeepLock(context.WithoutCancel(ctx), sid, runID, FormatStructuredBlocker(BlockerStepQA, fmt.Sprintf("QA real-app verification required before Ready: %v", vErr), nextCond, actor), nil)
						if cleanupErr := cleanupAndRelease(context.WithoutCancel(ctx), c.Store, cleanupReviewerFn, sid, runID, qaReq); cleanupErr != nil {
							return store.HarnessReviewSnapshot{}, cleanupErr
						}
						return c.Store.GetHarnessReviewSnapshot(context.WithoutCancel(ctx), sid)
					}
				} else {
					c.markRealAppVerified(qaRoundID, qaRev)
				}
			}
			willAutoFix := normStatus != store.HarnessRoundStatusPass &&
				(curSnap.State.QAFailCount+1 < store.HarnessEscalationCap) &&
				autoFixFn != nil
			if !willAutoFix {
				postSnap, subErr := c.SubmitQA(ctx, SubmitQAInput{
					SessionID:        sid,
					RunID:            runID,
					QARoundID:        qaRoundID,
					ExpectedRevision: qaRev,
					Status:           qaRes.Status,
					Summary:          qaRes.Summary,
					Findings:         qaRes.Findings,
				})
				if subErr != nil {
					if cleanupReviewerFn != nil {
						snapAfter, snapAfterErr := c.Store.GetHarnessReviewSnapshot(context.WithoutCancel(ctx), sid)
						if snapAfterErr == nil && snapAfter.State.ActiveRunID == runID &&
							(snapAfter.State.ReviewStatus == store.HarnessReviewStatusStale || snapAfter.State.ReviewStatus == store.HarnessReviewStatusNeedsYou) {
							_ = cleanupAndRelease(context.WithoutCancel(ctx), c.Store, cleanupReviewerFn, sid, runID, qaReq)
						}
					}
					snapAfter, _ := c.Store.GetHarnessReviewSnapshot(context.WithoutCancel(ctx), sid)
					return snapAfter, subErr
				}
				if postSnap.State.ReviewStatus == store.HarnessReviewStatusQAPass {
					return c.verifyPostQAPassWorktree(context.WithoutCancel(ctx), sid, worktreePath, runID, qaRoundID, qaRev, postSnap), nil
				}
				if postSnap.State.ReviewStatus == store.HarnessReviewStatusCTOArbitration && postSnap.State.EscalationLocked && autoCTOFn != nil {
					if in.ShouldStopFn == nil || !in.ShouldStopFn() {
						retriesUsed, cntErr := c.Store.CountCTORetriesSinceLastPass(ctx, sid)
						if cntErr == nil && retriesUsed < store.HarnessMaxCTORetries {
							ctoSnap, ctoDecision, ctoErr := c.tryCTOArbitration(ctx, sid, worktreePath, postSnap, runID, qaRoundID, qaRev, execProvider, execModel, execEffort, revProvider, revModel, autoCTOFn, autoFixFn, verifyQAFn, in.ShouldStopFn)
							if ctoErr != nil {
								return ctoSnap, ctoErr
							}
							if ctoDecision == CTODecisionRetryFix {
								return c.TriggerReview(ctx, in)
							}
							return ctoSnap, nil
						}
					}
				}
				return postSnap, nil
			}
			if in.ShouldStopFn != nil && in.ShouldStopFn() {
				_, _ = c.Store.ReleaseStaleHarnessRun(context.WithoutCancel(ctx), sid, runID)
				updatedSnap, _ := c.Store.GetHarnessReviewSnapshot(context.WithoutCancel(ctx), sid)
				return updatedSnap, ErrCutoffReached
			}

			if _, trErr := c.Store.TransitionHarnessStage(ctx, store.TransitionHarnessStageInput{
				SessionID:            sid,
				RunID:                runID,
				QARoundID:            qaRoundID,
				NextStage:            store.HarnessStageFix,
				ExpectedRevision:     qaRev,
				PreviousRoundStatus:  normStatus,
				PreviousRoundSummary: qaRes.Summary,
				PreviousFindings:     qaRes.Findings,
			}); trErr != nil {
				_, _ = c.Store.ReleaseStaleHarnessRun(context.WithoutCancel(ctx), sid, runID)
				return store.HarnessReviewSnapshot{}, trErr
			}
		}

		if in.ShouldStopFn != nil && in.ShouldStopFn() {
			_, _ = c.Store.ReleaseStaleHarnessRun(context.WithoutCancel(ctx), sid, runID)
			updatedSnap, _ := c.Store.GetHarnessReviewSnapshot(context.WithoutCancel(ctx), sid)
			return updatedSnap, ErrCutoffReached
		}

		if _, fixErr := retryTransient(ctx, c.retryBackoff(), in.ShouldStopFn, func() (struct{}, error) {
			return struct{}{}, autoFixFn(ctx, FixRequest{
				SessionID:        sid,
				WorktreePath:     worktreePath,
				Stage:            store.HarnessStageQA,
				Revision:         qaRev,
				Summary:          fixSummary,
				Findings:         fixFindings,
				ExecutorProvider: execProvider,
				ExecutorModel:    execModel,
				ExecutorEffort:   execEffort,
			})
		}); fixErr != nil {
			if errors.Is(fixErr, ErrCutoffReached) {
				_, _ = c.Store.ReleaseStaleHarnessRun(context.WithoutCancel(ctx), sid, runID)
				updatedSnap, _ := c.Store.GetHarnessReviewSnapshot(context.WithoutCancel(ctx), sid)
				return updatedSnap, ErrCutoffReached
			}
			slog.Warn("harness auto-fix failed after QA_FAIL", "sessionId", sid, "runId", runID, "err", fixErr)
			actor := BlockerActorExecutor
			nextCond := "Address QA findings within Grant scope and re-run"
			if isOwnerConfigOrPermissionError(fixErr) {
				actor = BlockerActorOwner
				nextCond = "Fix missing Grant or adapter permission and resume"
			}
			_, _ = c.Store.MarkNeedsYouKeepLock(context.WithoutCancel(ctx), sid, runID, FormatStructuredBlocker(BlockerStepQA, fmt.Sprintf("Executor auto-fix failed: %v", fixErr), nextCond, actor), nil)
			_, _ = c.Store.ReleaseHarnessRunLock(context.WithoutCancel(ctx), sid, runID)
			return c.Store.GetHarnessReviewSnapshot(context.WithoutCancel(ctx), sid)
		}
		if postSnap, psErr := c.Store.GetHarnessReviewSnapshot(context.WithoutCancel(ctx), sid); psErr == nil && postSnap.State.ReviewStatus == store.HarnessReviewStatusNeedsYou {
			_, _ = c.Store.ReleaseHarnessRunLock(context.WithoutCancel(ctx), sid, runID)
			return c.Store.GetHarnessReviewSnapshot(context.WithoutCancel(ctx), sid)
		}
	}
}

// SubmitQA records a QA verdict fenced by runID and expectedRevision.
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
	if grant, gErr := c.Store.GetHarnessGrant(ctx, sid); gErr == nil && IsReadOnlyAuditScope(grant.Scope) {
		readOnlyAudit = true
	}
	sess, found, sessErr := c.Store.GetSession(ctx, sid)
	cleanupReq := QARequest{
		SessionID: sid,
		RunID:     runID,
		QARoundID: qaRoundID,
		Revision:  expectedRev,
	}
	if found {
		cleanupReq.WorktreePath = sess.Metadata.WorkspacePath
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
			actualRev, drifted, revErr := VerifyWorktreeRevision(ctx, sess.Metadata.WorkspacePath, expectedRev)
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
				if vErr := c.DefaultVerifyQARealAppFn(ctx, cleanupReq, QAResult{
					Status:   status,
					Summary:  summary,
					Findings: findings,
				}); vErr != nil {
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
					// Re-verify worktree after real-app check so edits made during verification never slip into Ready.
					postVerifyRev, postDrifted, postRevErr := VerifyWorktreeRevision(ctx, sess.Metadata.WorkspacePath, expectedRev)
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
		} else if sessErr == nil && found && strings.TrimSpace(sess.Metadata.WorkspacePath) != "" {
			actualRev, drifted, revErr := VerifyWorktreeRevision(ctx, sess.Metadata.WorkspacePath, expectedRev)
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

	return c.Store.GetHarnessReviewSnapshot(ctx, sid)
}

func (c *Coordinator) enforceScopeWithAutoFix(
	ctx context.Context,
	sid domain.SessionID,
	runID string,
	worktreePath string,
	hasGrant bool,
	grant store.HarnessGrant,
	autoFixFn func(ctx context.Context, req FixRequest) error,
	scopeCleanupUsed *bool,
	shouldStopFn func() bool,
	execProvider, execModel, execEffort string,
) (bool, bool, store.HarnessReviewSnapshot, error) {
	if !hasGrant || strings.TrimSpace(grant.Scope) == "" {
		return false, false, store.HarnessReviewSnapshot{}, nil
	}
	diffRes, diffErr := EnforceWorktreeDiffScope(ctx, worktreePath, grant.BaseRevision, grant.Scope)
	if diffErr == nil {
		return false, false, store.HarnessReviewSnapshot{}, nil
	}
	if errors.Is(diffErr, ErrScopeViolation) {
		canSelfCleanup := !IsReadOnlyAuditScope(grant.Scope) &&
			autoFixFn != nil &&
			scopeCleanupUsed != nil &&
			!*scopeCleanupUsed
		if canSelfCleanup {
			*scopeCleanupUsed = true
			if shouldStopFn != nil && shouldStopFn() {
				_, _ = c.Store.ReleaseStaleHarnessRun(context.WithoutCancel(ctx), sid, runID)
				updatedSnap, _ := c.Store.GetHarnessReviewSnapshot(context.WithoutCancel(ctx), sid)
				return true, true, updatedSnap, ErrCutoffReached
			}
			curRev, _, _ := ComputeWorktreeRevision(ctx, worktreePath)
			if _, fixErr := retryTransient(ctx, c.retryBackoff(), shouldStopFn, func() (struct{}, error) {
				return struct{}{}, autoFixFn(ctx, FixRequest{
					SessionID:        sid,
					WorktreePath:     worktreePath,
					Stage:            store.HarnessStageFix,
					Revision:         curRev,
					Summary:          fmt.Sprintf("Grant AllowedFiles scope violation (%s): revert or remove out-of-scope files (%s) and stay strictly within Grant scope", diffErr.Error(), strings.Join(diffRes.ViolatingFiles, ", ")),
					ViolatingFiles:   append([]string(nil), diffRes.ViolatingFiles...),
					AllowedScope:     grant.Scope,
					ExecutorProvider: execProvider,
					ExecutorModel:    execModel,
					ExecutorEffort:   execEffort,
				})
			}); fixErr != nil {
				if errors.Is(fixErr, ErrCutoffReached) {
					_, _ = c.Store.ReleaseStaleHarnessRun(context.WithoutCancel(ctx), sid, runID)
					updatedSnap, _ := c.Store.GetHarnessReviewSnapshot(context.WithoutCancel(ctx), sid)
					return true, true, updatedSnap, ErrCutoffReached
				}
				_, _ = c.Store.MarkNeedsYouKeepLock(context.WithoutCancel(ctx), sid, runID, FormatStructuredBlocker(BlockerStepGrant, fmt.Sprintf("Executor scope cleanup failed: %v", fixErr), "Revert out-of-scope files or expand Grant AllowedFiles scope and resume", BlockerActorOwner), diffRes.ViolatingFiles)
				_, _ = c.Store.ReleaseHarnessRunLock(context.WithoutCancel(ctx), sid, runID)
				outSnap, outErr := c.Store.GetHarnessReviewSnapshot(context.WithoutCancel(ctx), sid)
				return true, true, outSnap, outErr
			}
			if postSnap, psErr := c.Store.GetHarnessReviewSnapshot(context.WithoutCancel(ctx), sid); psErr == nil && postSnap.State.ReviewStatus == store.HarnessReviewStatusNeedsYou {
				violating := append([]string(nil), postSnap.State.ViolatingFiles...)
				if len(violating) == 0 {
					recheckRes, recheckErr := EnforceWorktreeDiffScope(ctx, worktreePath, grant.BaseRevision, grant.Scope)
					if errors.Is(recheckErr, ErrScopeViolation) && len(recheckRes.ViolatingFiles) > 0 {
						violating = recheckRes.ViolatingFiles
					}
				}
				if len(violating) > 0 && len(postSnap.State.ViolatingFiles) == 0 {
					reason := strings.TrimSpace(postSnap.State.NeedsYouReason)
					if reason == "" {
						reason = FormatStructuredBlocker(BlockerStepGrant, diffErr.Error(), "Revert out-of-scope changes or update Grant AllowedFiles scope and resume", BlockerActorOwner)
					}
					_, _ = c.Store.MarkNeedsYouKeepLock(context.WithoutCancel(ctx), sid, runID, reason, violating)
				}
				_, _ = c.Store.ReleaseHarnessRunLock(context.WithoutCancel(ctx), sid, runID)
				outSnap, outErr := c.Store.GetHarnessReviewSnapshot(context.WithoutCancel(ctx), sid)
				return true, true, outSnap, outErr
			}
			diffRes, diffErr = EnforceWorktreeDiffScope(ctx, worktreePath, grant.BaseRevision, grant.Scope)
			if diffErr == nil {
				return true, false, store.HarnessReviewSnapshot{}, nil
			}
		}
		if errors.Is(diffErr, ErrScopeViolation) {
			_, _ = c.Store.MarkNeedsYouKeepLock(context.WithoutCancel(ctx), sid, runID, FormatStructuredBlocker(BlockerStepGrant, diffErr.Error(), "Revert out-of-scope changes or update Grant AllowedFiles scope and resume", BlockerActorOwner), diffRes.ViolatingFiles)
			_, _ = c.Store.ReleaseHarnessRunLock(context.WithoutCancel(ctx), sid, runID)
			outSnap, outErr := c.Store.GetHarnessReviewSnapshot(context.WithoutCancel(ctx), sid)
			return true, true, outSnap, outErr
		}
	}
	_, _ = c.Store.ReleaseStaleHarnessRun(context.WithoutCancel(ctx), sid, runID)
	return false, true, store.HarnessReviewSnapshot{}, diffErr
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

func (c *Coordinator) verifyPostQAPassWorktree(
	ctx context.Context,
	sid domain.SessionID,
	worktreePath string,
	expectedRunID string,
	expectedQARoundID string,
	expectedRev string,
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
	actualRev, drifted, revErr := VerifyWorktreeRevision(ctx, worktreePath, expectedRev)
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
	if c.DefaultAutoFixFn != nil {
		return true
	}
	c.autoFixMu.Lock()
	defer c.autoFixMu.Unlock()
	cur, ok := c.activeAutoFixRuns[sid]
	return ok && cur != "" && (runID == "" || cur == runID)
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

func (c *Coordinator) watchDebounce() time.Duration {
	if c != nil && c.WatchDebounce > 0 {
		return c.WatchDebounce
	}
	return 250 * time.Millisecond
}

// WatchSessionWorktree polls worktreePath with debounce and invokes onStale if the
// computed worktree revision diverges from expectedRevision.
func WatchSessionWorktree(ctx context.Context, worktreePath, expectedRevision string, debounce time.Duration, onStale func(newRev string)) {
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
			rev, _, err := ComputeWorktreeRevision(ctx, worktreePath)
			if err != nil {
				continue
			}
			if rev == expectedRevision {
				pendingRev = ""
				continue
			}
			if pendingRev == "" {
				// First observation of change: wait one debounce interval to coalesce rapid edits.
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

func (c *Coordinator) retryBackoff() time.Duration {
	if c != nil && c.RetryBackoff > 0 {
		return c.RetryBackoff
	}
	return defaultRetryBackoff
}

// IsTransientHarnessError reports whether an error is a temporary transport,
// readiness, rate-limit, or CLI disconnect failure eligible for bounded retry.
func IsTransientHarnessError(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, context.Canceled) ||
		errors.Is(err, ErrCutoffReached) ||
		errors.Is(err, ErrEscalationLocked) ||
		errors.Is(err, ErrSessionNotFound) ||
		errors.Is(err, ErrWorktreeMissing) ||
		errors.Is(err, ErrMissingVerificationConfig) ||
		errors.Is(err, ErrMissingRealAppTestCmd) ||
		errors.Is(err, ErrScopeViolation) {
		return false
	}
	msg := strings.ToLower(strings.TrimSpace(err.Error()))
	for _, nonTransient := range []string{
		"missing owner",
		"missing grant",
		"grant is not approved",
		"grant expired",
		"grant revoked",
		"permission",
		"forbidden",
		"unauthorized",
		"401",
		"403",
		"read-only",
		"read_only",
		"cannot guarantee read-only",
		"không hỗ trợ ép chế độ chỉ đọc",
		"not support",
		"unsupported",
		"scope violation",
		"outside grant",
		"outside integration grant",
		"escalation",
		"executor turn still running",
		"cutoff",
		"context canceled",
		"cancelled",
		"not configured",
		"invalid grant",
		"invalid config",
		"invalid model",
		"role independence",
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
		"eof",
		"unexpected eof",
		"broken pipe",
		"connection reset",
		"connection refused",
		"connection closed",
		"disconnect",
		"disconnected",
		"controller not running",
		"controller is not running",
		"not ready",
		"daemon not ready",
		"starting up",
		"temporary",
		"temporarily unavailable",
		"try again",
		"timeout",
		"timed out",
		"deadline exceeded",
		"too many requests",
		"returned empty response",
		"rate limit",
		"429",
		"500",
		"502",
		"503",
		"504",
		"bad gateway",
		"service unavailable",
		"gateway timeout",
		"internal server error",
		"overloaded",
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
	if errors.Is(err, ErrMissingVerificationConfig) || errors.Is(err, ErrMissingRealAppTestCmd) {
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

func (c *Coordinator) tryCTOArbitration(
	ctx context.Context,
	sid domain.SessionID,
	worktreePath string,
	snap store.HarnessReviewSnapshot,
	runID, qaRoundID, rev string,
	execProvider, execModel, execEffort, revProvider, revModel string,
	autoCTOFn func(ctx context.Context, req CTORequest) (CTOResult, error),
	autoFixFn func(ctx context.Context, req FixRequest) error,
	verifyQAFn func(ctx context.Context, req QARequest, res QAResult) error,
	shouldStopFn func() bool,
) (store.HarnessReviewSnapshot, string, error) {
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
	_, _ = c.Store.StartCTOArbitration(context.WithoutCancel(ctx), sid)

	ctoRes, err := retryTransient(ctx, c.retryBackoff(), shouldStopFn, func() (CTOResult, error) {
		return autoCTOFn(ctx, CTORequest{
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
	})
	if err != nil {
		if errors.Is(err, ErrCutoffReached) {
			return snap, CTODecisionEscalateOwner, ErrCutoffReached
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
		return updated, CTODecisionEscalateOwner, nil
	}

	decision := strings.ToUpper(strings.TrimSpace(ctoRes.Decision))
	if decision == CTODecisionApprove && verifyQAFn != nil && !c.isRealAppVerified(qaRoundID, rev) {
		if vErr := verifyQAFn(ctx, QARequest{
			SessionID:        sid,
			RunID:            runID,
			QARoundID:        qaRoundID,
			Revision:         rev,
			WorktreePath:     worktreePath,
			ExecutorProvider: execProvider,
			ExecutorModel:    execModel,
			ReviewerProvider: revProvider,
			ReviewerModel:    revModel,
		}, QAResult{Status: store.HarnessRoundStatusPass, Summary: ctoRes.Reason}); vErr != nil {
			if !isRealAppConfigError(vErr) && autoFixFn != nil {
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
			return snap, CTODecisionEscalateOwner, appErr
		}
		postSnap, _ := c.Store.GetHarnessReviewSnapshot(context.WithoutCancel(ctx), sid)
		return c.verifyPostQAPassWorktree(context.WithoutCancel(ctx), sid, worktreePath, runID, qaRoundID, rev, postSnap), CTODecisionApprove, nil

	case CTODecisionRetryFix:
		if autoFixFn == nil {
			break
		}
		ctoSummary := firstNonEmpty(ctoRes.Reason, "CTO instructed targeted Executor retry")
		if g := strings.TrimSpace(ctoRes.Guidance); g != "" {
			ctoSummary += "\n\nCTO Guidance:\n" + g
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
			return snap, CTODecisionEscalateOwner, appErr
		}
		fixRunID := uuid.NewString()
		if _, acqErr := c.Store.AcquireHarnessRun(ctx, store.AcquireHarnessRunInput{
			SessionID:        sid,
			RunID:            fixRunID,
			Stage:            store.HarnessStageFix,
			Revision:         rev,
			ExecutorProvider: execProvider,
			ExecutorModel:    execModel,
			ReviewerProvider: revProvider,
			ReviewerModel:    revModel,
		}); acqErr != nil {
			return snap, CTODecisionEscalateOwner, acqErr
		}
		if _, fixErr := retryTransient(ctx, c.retryBackoff(), shouldStopFn, func() (struct{}, error) {
			return struct{}{}, autoFixFn(ctx, FixRequest{
				SessionID:        sid,
				WorktreePath:     worktreePath,
				Stage:            store.HarnessStageQA,
				Revision:         rev,
				Summary:          ctoSummary,
				Findings:         lastFindings,
				ExecutorProvider: execProvider,
				ExecutorModel:    execModel,
				ExecutorEffort:   execEffort,
			})
		}); fixErr != nil {
			_, _ = c.Store.MarkNeedsYouKeepLock(context.WithoutCancel(ctx), sid, fixRunID, FormatStructuredBlocker(BlockerStepQA, fmt.Sprintf("Executor retry after CTO arbitration failed: %v", fixErr), "Address QA findings within Grant scope and re-run", BlockerActorExecutor), nil)
			_, _ = c.Store.ReleaseHarnessRunLock(context.WithoutCancel(ctx), sid, fixRunID)
			updated, _ := c.Store.GetHarnessReviewSnapshot(context.WithoutCancel(ctx), sid)
			return updated, CTODecisionEscalateOwner, nil
		}
		_, _ = c.Store.ReleaseHarnessRunLock(context.WithoutCancel(ctx), sid, fixRunID)
		updated, _ := c.Store.GetHarnessReviewSnapshot(context.WithoutCancel(ctx), sid)
		return updated, CTODecisionRetryFix, nil
	}

	escReason := firstNonEmpty(ctoRes.Reason, snap.State.NeedsYouReason, "CTO escalated QA findings to Owner")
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
	return updated, CTODecisionEscalateOwner, nil
}

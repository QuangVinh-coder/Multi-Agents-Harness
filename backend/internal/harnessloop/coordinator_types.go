package harnessloop

import (
	"context"
	"errors"
	"sync"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/access"
	"github.com/aoagents/agent-orchestrator/backend/internal/cdc"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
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
	// ErrCutoffReached is returned when Full Auto or Unified Run hits deadline or Stop at a clean turn boundary.
	ErrCutoffReached = errors.New("harness full auto cutoff reached at turn boundary")
	// ErrProtectedVerificationTampered is returned when Executor modifies a protected verification/policy path
	// or when a holdout verification directory overlaps the project/worktree workspace.
	ErrProtectedVerificationTampered = errors.New("protected verification path modified or tampered")
	// ErrSliceLimitExceeded is returned when worktree diff exceeds configured maxFilesPerNode or maxDiffLines
	// under enforcement="enforce".
	ErrSliceLimitExceeded = errors.New("worktree diff exceeds slice limits")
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
	SessionID             domain.SessionID
	ProjectID             domain.ProjectID
	RunID                 string
	WorktreePath          string
	Scope                 string
	BaseRevision          string
	GuildID               string
	DAGNodeID             string
	QualityContractID     string
	AllowedMCPServers     []string
	RequiredEvidenceKinds []string
	ExperiencePromptBlock string
	StudioInjectedPrompt  string
	LeaseEnvVars          []string
	ExecutorProvider      string
	ExecutorModel         string
	ExecutorEffort        string
	ShouldStop            func() bool
	// UndoneAttempt is set when the Harness has taken an earlier attempt at this task back. The message to the worker says
	// so before anything else, or the worker believes its work is still in the folder and does nothing.
	UndoneAttempt *UndoneAttempt
}

// UndoneAttempt names the files that an undo changed, never what is in them.
type UndoneAttempt struct {
	Removed []string // the worker had made them
	PutBack []string // the worker had changed or deleted them
}

// FixRequest describes a lint, antimock, or QA failure passed to an automated Executor fix hook.
type FixRequest struct {
	SessionID             domain.SessionID
	WorktreePath          string
	Stage                 string
	Revision              string
	Output                string
	Digest                string
	Summary               string
	Findings              []store.HarnessReviewFinding
	ViolatingFiles        []string
	AllowedScope          string
	GuildID               string
	DAGNodeID             string
	QualityContractID     string
	AllowedMCPServers     []string
	RequiredEvidenceKinds []string
	ExperiencePromptBlock string
	LeaseEnvVars          []string
	ExecutorProvider      string
	ExecutorModel         string
	ExecutorEffort        string
}

// QARequest describes a clean, lint-verified worktree revision ready for independent QA review.
type QARequest struct {
	// GuildReview runs without a persisted Coordinator QA round.
	GuildReview bool
	// PackID keeps real-app verification on the batch's shell even when project settings differ.
	PackID              string
	SessionID           domain.SessionID
	RunID               string
	QARoundID           string
	Revision            string
	BaseTreeSHA         string
	WorktreePath        string
	AccessToken         string
	GuildID             string
	DAGNodeID           string
	QualityContractID   string
	VerificationProfile string
	ExecutorProvider    string
	ExecutorModel       string
	ReviewerProvider    string
	ReviewerModel       string
}

// QAResult is the verdict returned by an automated QA hook.
type QAResult struct {
	MissingEvidenceKinds []string `json:"missingEvidenceKinds,omitempty"`
	Status               string
	Summary              string
	Findings             []store.HarnessReviewFinding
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

// SliceLimitCheckResult captures Hinge 5 small verifiable diff metrics for a worktree/node.
type SliceLimitCheckResult struct {
	FilesChanged int      `json:"filesChanged"`
	DiffLines    int      `json:"diffLines"`
	MaxFiles     int      `json:"maxFiles"`
	MaxDiffLines int      `json:"maxDiffLines"`
	Enforcement  string   `json:"enforcement"`
	Exceeded     bool     `json:"exceeded"`
	Files        []string `json:"files,omitempty"`
	Summary      string   `json:"summary"`
}

// HoldoutVerificationResult captures the sanitized pass/fail outcome and harness_runner
// evidence artifacts produced by an out-of-repo Holdout Verification Suite.
type HoldoutVerificationResult struct {
	Passed            bool                    `json:"passed"`
	Summary           string                  `json:"summary"`
	EvidenceDir       string                  `json:"evidenceDir,omitempty"`
	EvidenceArtifacts []EvidenceArtifactInput `json:"evidenceArtifacts,omitempty"`
	TimedOut          bool                    `json:"timedOut,omitempty"`
}

// TriggerReviewInput configures a single TriggerReview invocation.
type TriggerReviewInput struct {
	// WARNING: Only the batch runner may supply admitted verification commands.
	// A direct review request must never replace the owner's checks.
	batchCommands                *ResolvedProjectHarnessCommands
	SessionID                    domain.SessionID
	BatchID                      string
	PackID                       string
	WorktreePath                 string
	LintCmd                      string
	TestCmd                      string
	Timeout                      time.Duration
	CoalesceDuplicate            bool
	ExecutorProvider             string
	ExecutorModel                string
	ReviewerProvider             string
	ReviewerModel                string
	RequireInitialExec           bool
	GuildID                      string
	DAGNodeID                    string
	QualityContractID            string
	VerificationProfile          string
	IgnoreGlobs                  []string
	AutoPairSidecarExts          []string
	ActiveProcessNames           []string
	ProtectedVerificationGlobs   []string
	HoldoutVerificationDir       string
	HoldoutVerificationCmd       string
	MaxFilesPerNode              int
	MaxDiffLines                 int
	SliceEnforcement             string
	EnforceTrustedProducerLayer2 bool
	TrustedProducerEvidenceKinds map[string]bool
	RequiredMutexKeys            []string
	AcceptanceCriteria           []QualityContractAC
	RequiredEvidenceKinds        []string
	EvidenceArtifacts            []EvidenceArtifactInput
	AllowedMCPServers            []string
	ExperiencePromptBlock        string
	StudioInjectedPrompt         string
	BaseTreeSHA                  string
	LeaseEnvVars                 []string
	FallbackCandidates           []store.HarnessRoleEndpoint
	ExcludedProvidersOrModels    []store.HarnessRoleEndpoint
	ShouldStopFn                 func() bool
	InitialExecFn                func(ctx context.Context, req InitialExecRequest) error
	AutoFixFn                    func(ctx context.Context, req FixRequest) error
	AutoFixFreshSessionFn        func(ctx context.Context, req FreshSessionFixRequest) error
	AutoQAFn                     func(ctx context.Context, req QARequest) (QAResult, error)
	AutoCTOFn                    func(ctx context.Context, req CTORequest) (CTOResult, error)
	VerifyQARealAppFn            func(ctx context.Context, req QARequest, res QAResult) error
	CleanupReviewerFn            func(ctx context.Context, req QARequest) error
	RunAntimockFn                func(ctx context.Context, in AntimockInput) (AntimockResult, error)
	CheckInteractiveFn           func(ctx context.Context) (needsInput bool, detail string)

	// WorkerWaits says that the worker of the session asked for this review itself, in a turn that is still open, and waits for
	// the answer. When the review ends early, that worker is not stopped, or it would never hear why.
	WorkerWaits bool

	// UndoneAttempt says that the task was undone and its worker has not finished a turn since. The worker's turn then
	// comes before the CTO as well, who would otherwise judge the untouched base.
	UndoneAttempt *UndoneAttempt

	ctoFallbackOverride *store.HarnessRoleEndpoint
	ctoTriedExecutors   []store.HarnessRoleEndpoint
	ctoCleanSessionUsed bool
	askingTurn          string // the open turn of the worker that waits, empty when nobody waits
}

// SubmitQAInput records an independent QA verdict against an active QA run.
type SubmitQAInput struct {
	MissingEvidenceKinds         []string `json:"missingEvidenceKinds,omitempty"`
	SessionID                    domain.SessionID
	BatchID                      string
	RunID                        string
	QARoundID                    string
	ExpectedRevision             string
	Status                       string
	Summary                      string
	Findings                     []store.HarnessReviewFinding
	AcceptanceCriteria           []QualityContractAC
	RequiredEvidenceKinds        []string
	EnforceTrustedProducerLayer2 bool
	TrustedProducerEvidenceKinds map[string]bool
}

// ExecutorReadOnlyChecker verifies whether an Executor session + provider can
// guarantee adapter-enforced read-only confinement before running an audit turn.
type ExecutorReadOnlyChecker interface {
	CheckExecutorReadOnly(ctx context.Context, sessionID domain.SessionID, provider string) error
}

// Coordinator orchestrates M2, Studio, and V2 review loops, role independence, worktree revision fencing,
// 5 physical anti-bypass gates, profile-aware watchdog, Studio DAG hooks, startup reconciliation, and CDC SSE emission.
type Coordinator struct {
	// CollectEvidence runs pack commands under the same project lock as runtime checks.
	CollectEvidence              EvidenceCollector
	Store                        ReviewStore
	Broadcaster                  EventPublisher
	CDCSource                    cdc.Source
	Access                       *access.Registry
	ReadOnlyChecker              review.ReadOnlyChecker
	ExecutorReadOnlyChecker      ExecutorReadOnlyChecker
	LeaseManager                 *WorkspaceLeaseManager
	Experience                   *ExperienceEngine
	EnforceTrustedProducerLayer2 bool
	RunLintFn                    func(ctx context.Context, worktreePath, lintCmd, testCmd string, timeout time.Duration, onStart func(pid int)) (LintTestResult, error)
	RunAntimockFn                func(ctx context.Context, in AntimockInput) (AntimockResult, error)
	CheckInteractiveFn           func(ctx context.Context, sessionID domain.SessionID) (needsInput bool, detail string)
	ConfirmRunStoppedFn          func(ctx context.Context, state store.HarnessReviewState) (stopped bool, reason string)
	CleanupReviewerFn            func(ctx context.Context, req QARequest) error
	DefaultInitialExecFn         func(ctx context.Context, req InitialExecRequest) error
	DefaultAutoFixFn             func(ctx context.Context, req FixRequest) error
	AutoFixFreshSessionFn        func(ctx context.Context, req FreshSessionFixRequest) error
	DefaultAutoQAFn              func(ctx context.Context, req QARequest) (QAResult, error)
	DefaultAutoCTOFn             func(ctx context.Context, req CTORequest) (CTOResult, error)
	DefaultVerifyQARealAppFn     func(ctx context.Context, req QARequest, res QAResult) error
	WatchDebounce                time.Duration
	RetryBackoff                 time.Duration
	autoFixMu                    sync.Mutex
	activeAutoFixRuns            map[domain.SessionID]string
	verifyMu                     sync.Mutex
	verifiedRealApp              map[string]struct{}

	// PendingQuestionFn reads the question on which the worker of a session waits, without secrets; empty when it asks nothing.
	PendingQuestionFn func(ctx context.Context, sessionID domain.SessionID) string
	// OpenTurnFn names the turn that the worker of a session has open now; empty when it has none.
	OpenTurnFn func(ctx context.Context, sessionID domain.SessionID) string

	endingRuns       sessionClaims
	askingTurnsMutex sync.Mutex
	askingTurns      map[string]string // the open turn of a worker that waits for its review, by run
}

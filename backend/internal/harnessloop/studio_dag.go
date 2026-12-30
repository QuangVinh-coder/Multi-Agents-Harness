package harnessloop

import (
	"context"
	"errors"
	"sync"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

var (
	// ErrQualityContractRequired is returned when Phase 3 Specialist execution is attempted
	// before Phase 2 SPEC_QA has locked a HarnessQualityContract in SQLite.
	ErrQualityContractRequired = errors.New("phase 2 QualityContract must be locked by SPEC_QA before Specialist execution")
	// ErrPreContractWorkspaceMutated is returned when workspace files were modified prior to locking Phase 2 QualityContract.
	ErrPreContractWorkspaceMutated = errors.New("workspace mutated before Phase 2 QualityContract was locked")
	// ErrStudioDAGBlocked is returned when one or more DAG nodes fail verification or remain blocked by failed dependencies.
	ErrStudioDAGBlocked = errors.New("studio production DAG blocked before completion")
	// ErrUnknownStudioGuild means a task or criterion names a guild unavailable in this project.
	ErrUnknownStudioGuild = errors.New("unknown studio guild id")
	// ErrStudioDAGBatchBusy is returned when StartAsyncBatch is invoked for a batchId that already has an active RUNNING batch.
	ErrStudioDAGBatchBusy = errors.New("studio production DAG batch is already running")
	// ErrStudioDAGBatchNotFound is returned when querying or cancelling an unknown Studio DAG batch run.
	ErrStudioDAGBatchNotFound = errors.New("studio production DAG batch run not found")
)

const (
	StudioDAGBatchStatusRunning                 = "RUNNING"
	StudioDAGBatchStatusCompleted               = "COMPLETED"
	StudioDAGBatchStatusCompletedWithQuarantine = "COMPLETED_WITH_QUARANTINE"
	StudioDAGBatchStatusFailed                  = "FAILED"
)

// StudioDAGStore is the SQLite store contract required by StudioDAGOrchestrator.
// Satisfied directly by *store.Store.
type StudioDAGStore interface {
	WorkspaceLeaseStore
	ExperienceEngineStore
	RedTeamEvidenceRegistrar

	SeedDefaultHarnessStudioGuilds(ctx context.Context) error
	ListEffectiveHarnessStudioGuilds(ctx context.Context, projectID, sessionID string) ([]store.HarnessStudioGuild, error)

	UpsertHarnessQualityContract(ctx context.Context, in store.UpsertHarnessQualityContractInput) (store.HarnessQualityContract, error)
	UpdateHarnessQualityContractCriteria(ctx context.Context, contractID string, criteria []store.HarnessAcceptanceCriterion) (store.HarnessQualityContract, error)
	GetHarnessQualityContract(ctx context.Context, id string) (store.HarnessQualityContract, error)
	GetLatestHarnessQualityContractForBatch(ctx context.Context, projectID domain.ProjectID, batchID string) (store.HarnessQualityContract, error)

	UpsertHarnessProductionDAGNodes(ctx context.Context, projectID domain.ProjectID, batchID string, nodes []store.UpsertHarnessProductionDAGNodeInput) (store.HarnessProductionDAGSnapshot, error)
	UpdateHarnessProductionDAGNodeState(ctx context.Context, in store.UpdateHarnessProductionDAGNodeStateInput) (store.HarnessProductionDAGNode, error)
	GetHarnessProductionDAGNode(ctx context.Context, id string) (store.HarnessProductionDAGNode, error)
	GetHarnessProductionDAGNodeBySession(ctx context.Context, sessionID domain.SessionID) (store.HarnessProductionDAGNode, error)
	GetHarnessProductionDAGSnapshot(ctx context.Context, projectID domain.ProjectID, batchID string) (store.HarnessProductionDAGSnapshot, error)
	ListReadyHarnessProductionDAGNodes(ctx context.Context, projectID domain.ProjectID, batchID string) ([]store.HarnessProductionDAGNode, error)

	ListHarnessEvidenceArtifactsForSession(ctx context.Context, sessionID domain.SessionID, verifiedRevision string) ([]store.HarnessEvidenceArtifact, error)
	ListHarnessEvidenceArtifactsForRun(ctx context.Context, sessionID domain.SessionID, runID string) ([]store.HarnessEvidenceArtifact, error)

	UpsertHarnessGrant(ctx context.Context, in store.UpsertHarnessGrantInput) (store.HarnessGrant, error)
	GetHarnessGrant(ctx context.Context, sessionID domain.SessionID) (store.HarnessGrant, error)
	AutoApproveGrantForZeroTouchLease(ctx context.Context, sessionID domain.SessionID, dagNodeID, guildID, qualityContractID, workspaceMode, autonomyLeaseID string) (store.HarnessGrant, bool, error)
	AutoApproveGrantForFullAuto(ctx context.Context, sessionID domain.SessionID) (store.HarnessGrant, bool, error)

	ValidateProjectFourPolarRoleIndependence(ctx context.Context, projectID, sessionID string) (store.HarnessFourPolarRoles, error)
	UpdateHarnessReviewStudioMetadata(ctx context.Context, sessionID domain.SessionID, currentPhase *int, activeMutexKey, qualityContractID *string) (store.HarnessReviewState, error)
	GetHarnessReviewSnapshot(ctx context.Context, sessionID domain.SessionID) (store.HarnessReviewSnapshot, error)
}

// SpecQAInvocation is passed to Phase 2 SPEC_QA to lock the Shift-Left QualityContract before any file write.
type SpecQAInvocation struct {
	PackID            string
	WorkspaceRoot     string
	ProjectID         domain.ProjectID
	BatchID           string
	RootSessionID     domain.SessionID
	Brief             string
	DAGNodes          []store.HarnessProductionDAGNode
	ArchitectProvider string
	ArchitectModel    string
}

// SpecQAOutput is returned by Phase 2 SPEC_QA to lock harness_quality_contracts.
type SpecQAOutput struct {
	ContractID         string
	NormalizedBrief    string
	AcceptanceCriteria []store.HarnessAcceptanceCriterion
	Rubric             map[string]any
	InterfaceContracts map[string]any
	ArchitectProvider  string
	ArchitectModel     string
}

// SpecialistTurnInvocation describes a single Phase 3 Specialist execution or repair turn.
type SpecialistTurnInvocation struct {
	Attempt          int
	IsRepair         bool
	RunID            string
	WorkspaceRoot    string
	BaseRevision     string
	CurrentRevision  string
	Context          StudioSpecialistContext
	Lease            *ActiveWorkspaceLease
	LeaseEnvVars     []string
	ExecutorProvider string
	ExecutorModel    string
	PriorSummary     string
	PriorFindings    []store.HarnessReviewFinding
}

// SpecialistTurnOutput captures artifacts or handoff metadata produced by a Phase 3 Specialist turn.
type SpecialistTurnOutput struct {
	EvidenceArtifacts []EvidenceArtifactInput
	HandoffPayload    map[string]any
}

// GuildQAInvocation describes a Phase 3 read-only GuildQA verification turn on a verified revision.
type GuildQAInvocation struct {
	PackID            string
	ProjectID         domain.ProjectID
	BatchID           string
	Node              store.HarnessProductionDAGNode
	Guild             store.HarnessStudioGuild
	RunID             string
	RoundNo           int
	WorkspaceRoot     string
	Revision          string
	Contract          store.HarnessQualityContract
	EvidenceArtifacts []store.HarnessEvidenceArtifact
	ReviewerProvider  string
	ReviewerModel     string
}

// IntegratedUATInvocation selects the same pack for the integrated build and
// for checks repeated after a repair.
type IntegratedUATInvocation struct {
	// CollectMissing runs previously unstamped commands requested by the reviewer on the same batch revision.
	CollectMissing      func(requestContext context.Context, missingKinds []string) (bool, error)
	PackID              string
	ProjectID           domain.ProjectID
	BatchID             string
	RunID               string
	WorkspaceRoot       string
	Revision            string
	VerificationProfile string
	Contract            store.HarnessQualityContract
	LeaseEnvVars        []string
}

// IntegratedUATOutput captures the verdict and any multimodal telemetry/screenshot evidence from Phase 4 UAT.
type IntegratedUATOutput struct {
	Passed            bool
	Summary           string
	OwningGuildID     string
	Findings          []store.HarnessReviewFinding
	EvidenceArtifacts []EvidenceArtifactInput
}

// StudioNodeExecutionReport records the Phase 3 verification outcome for one DAG node.
type StudioNodeExecutionReport struct {
	NodeID            string                          `json:"nodeId"`
	GuildID           string                          `json:"guildId"`
	SessionID         domain.SessionID                `json:"sessionId,omitempty"`
	Status            string                          `json:"status"`
	Attempts          int                             `json:"attempts"`
	HandoffRevision   string                          `json:"handoffRevision,omitempty"`
	BlockReason       string                          `json:"blockReason,omitempty"`
	RolledBackFiles   []string                        `json:"rolledBackFiles,omitempty"`
	AllowedMCPServers []string                        `json:"allowedMcpServers"`
	BlockedMCPServers []string                        `json:"blockedMcpServers,omitempty"`
	InjectedMemories  int                             `json:"injectedMemories"`
	AntimockPassed    bool                            `json:"antimockPassed"`
	GuildQAPassed     bool                            `json:"guildQaPassed"`
	ResolvedDefects   []ResolvedDefectInput           `json:"resolvedDefects,omitempty"`
	RegisteredArts    []store.HarnessEvidenceArtifact `json:"registeredArtifacts,omitempty"`
}

// StudioDAGRunRequest configures a full 6-Phase Studio Production DAG run across the 12 Guilds (01..12)
// or any V2 Declarative Domain Pack.
type StudioDAGRunRequest struct {
	ProjectID                    domain.ProjectID
	BatchID                      string
	PackID                       string
	RunMode                      string
	RootSessionID                domain.SessionID
	WorkspaceRoot                string
	Brief                        string
	RequestedMCPServers          []string
	MaxParallelNodes             int
	LeaseWaitTimeout             time.Duration
	LeaseTTL                     time.Duration
	LintCmd                      string
	TestCmd                      string
	LintTimeout                  time.Duration
	ProtectedVerificationGlobs   []string
	HoldoutVerificationDir       string
	HoldoutVerificationCmd       string
	MaxFilesPerNode              int
	MaxDiffLines                 int
	SliceEnforcement             string
	EnforceTrustedProducerLayer2 bool
	TrustedProducerEvidenceKinds map[string]bool
	ShouldStopFn                 func() bool

	// Overnight Self-Healing CTO & Quarantine policy
	QuarantineOnStuck         bool
	DisableQuarantine         bool
	RollbackNodeChangesFn     func(ctx context.Context, req NodeRollbackRequest) error
	FallbackCandidates        []store.HarnessRoleEndpoint
	ExcludedProvidersOrModels []store.HarnessRoleEndpoint

	// Phase 1: INTAKE_DAG
	InitialNodes    []store.UpsertHarnessProductionDAGNodeInput
	IntakePlannerFn func(ctx context.Context, projectID domain.ProjectID, batchID, brief string) ([]store.UpsertHarnessProductionDAGNodeInput, error)

	// Phase 2: QUALITY_CONTRACT (Shift-Left SPEC_QA)
	QualityContract *store.HarnessQualityContract
	SpecQAFn        func(ctx context.Context, inv SpecQAInvocation) (SpecQAOutput, error)

	// Phase 3: SPECIALIST_EXEC
	ResolveNodeWorkspaceFn func(ctx context.Context, node store.HarnessProductionDAGNode) (string, error)
	EnsureNodeSessionFn    func(ctx context.Context, node store.HarnessProductionDAGNode, guild store.HarnessStudioGuild) (domain.SessionID, error)
	SpecialistExecFn       func(ctx context.Context, inv SpecialistTurnInvocation) (SpecialistTurnOutput, error)
	InitialExecFn          func(ctx context.Context, req InitialExecRequest) error
	AutoFixFn              func(ctx context.Context, req FixRequest) error
	AutoFixFreshSessionFn  func(ctx context.Context, req FreshSessionFixRequest) error
	AutoQAFn               func(ctx context.Context, req QARequest) (QAResult, error)
	AutoCTOFn              func(ctx context.Context, req CTORequest) (CTOResult, error)
	RunLintFn              func(ctx context.Context, worktreePath, lintCmd, testCmd string, env []string, timeout time.Duration) (LintTestResult, error)
	RunAntimockFn          func(ctx context.Context, in AntimockInput) (AntimockResult, error)
	GuildQAFn              func(ctx context.Context, inv GuildQAInvocation) (QAResult, error)

	// Phase 4: INTEGRATED_UAT
	IntegratedUATFn func(ctx context.Context, inv IntegratedUATInvocation) (IntegratedUATOutput, error)

	// Phase 5: BLACKBOX_REDTEAM
	FourPolarRoles       *store.HarnessFourPolarRoles
	SurfaceManifest      SurfaceManifest
	BuildManifestFn      func(ctx context.Context, targetRevision string) (SurfaceManifest, error)
	RunRedTeamHackerFn   func(ctx context.Context, inv RedTeamTurnInvocation) (RedTeamTurnOutput, error)
	RedTeamRepairFn      func(ctx context.Context, order GuildRedTeamRepairOrder) (newRevision string, err error)
	PersistRedTeamPoCDir string

	// Phase 6: RELEASE_DISTILL
	ReleaseMergeFn     func(ctx context.Context, projectID domain.ProjectID, batchID, finalRevision string, nodes []store.HarnessProductionDAGNode) (mergedRevision string, err error)
	AdditionalDefects  []ResolvedDefectInput
	ExperienceTopK     int
	CheckInteractiveFn func(ctx context.Context) (needsInput bool, detail string)

	onPhaseProgress func(currentPhase, completedPhase int, snap store.HarnessProductionDAGSnapshot)

	// contractScope carries the exact plan checked before this wave into the evidence gate.
	contractScope ContractScope
	// quick marks the Quick preset: chosen sessions with their Grants and no QualityContract.
	quick bool
	// folderTurn is the run's hold on its folder, from its first phase to its pause or end. Nil when every task takes the
	// lock of its folder by itself.
	folderTurn *FolderTurn
	// runName is what the cards of waiting tasks call this run.
	runName string
	// reviewStart is set when a review start outside a run gives the task to its worker or to the checks: the models that
	// the caller asked for count as they do in any other review.
	reviewStart *TriggerReviewInput
	// joinOwnTurn is set when the worker of the task may be the one who asks for the review, in the middle of its own turn.
	joinOwnTurn bool
}

// StudioDAGRunResult summarizes the end-to-end 6-Phase Studio Production DAG execution.
type StudioDAGRunResult struct {
	ProjectID        domain.ProjectID                   `json:"projectId"`
	BatchID          string                             `json:"batchId"`
	Status           string                             `json:"status,omitempty"`
	CompletedPhase   int                                `json:"completedPhase"`
	FinalRevision    string                             `json:"finalRevision,omitempty"`
	QuarantinedNodes []string                           `json:"quarantinedNodes,omitempty"`
	BlockedNodes     []string                           `json:"blockedNodes,omitempty"`
	Policy           store.HarnessProjectPolicy         `json:"policy"`
	FourPolarRoles   store.HarnessFourPolarRoles        `json:"fourPolarRoles"`
	QualityContract  store.HarnessQualityContract       `json:"qualityContract"`
	DAGSnapshot      store.HarnessProductionDAGSnapshot `json:"dagSnapshot"`
	NodeReports      []StudioNodeExecutionReport        `json:"nodeReports,omitempty"`
	IntegratedUAT    *IntegratedUATOutput               `json:"integratedUat,omitempty"`
	RedTeam          *BlackBoxRedTeamResult             `json:"redTeam,omitempty"`
	Distillation     *DistillBatchDefectsResult         `json:"distillation,omitempty"`
}

// StudioDAGOrchestrator drives the 6-Phase Studio Production DAG across the 12 Studio Guilds (01..12):
// 1. INTAKE_DAG -> 2. QUALITY_CONTRACT -> 3. SPECIALIST_EXEC -> 4. INTEGRATED_UAT -> 5. BLACKBOX_REDTEAM -> 6. RELEASE_DISTILL.
type StudioDAGOrchestrator struct {
	Store        StudioDAGStore
	Coordinator  *Coordinator
	LeaseManager *WorkspaceLeaseManager
	Experience   *ExperienceEngine
	BatchRunner  *StudioDAGBatchRunner

	batchMu            sync.Mutex
	defaultBatchRunner *StudioDAGBatchRunner
}

func (o *StudioDAGOrchestrator) leaseManager() *WorkspaceLeaseManager {
	if o.LeaseManager != nil {
		return o.LeaseManager
	}
	return &WorkspaceLeaseManager{Store: o.Store}
}

func (o *StudioDAGOrchestrator) experienceEngine() *ExperienceEngine {
	if o.Experience != nil {
		return o.Experience
	}
	return &ExperienceEngine{Store: o.Store}
}

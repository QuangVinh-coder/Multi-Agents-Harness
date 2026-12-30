package controllers

import (
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/packs"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// HarnessPackSummaryDTO exposes a declarative V2 Domain Pack definition to the UI and CLI.
// Verification uses the pack schema directly so command and outputGlobs appear
// in the generated read-only catalog without adding project settings fields.
type HarnessPackSummaryDTO struct {
	APIVersion                string                  `json:"apiVersion"`
	ID                        string                  `json:"id"`
	DisplayName               string                  `json:"displayName"`
	Description               string                  `json:"description,omitempty"`
	LegacyVerificationProfile string                  `json:"legacyVerificationProfile"`
	Source                    string                  `json:"source,omitempty"`
	GuildCount                int                     `json:"guildCount"`
	Detect                    packs.DetectSpec        `json:"detect"`
	Workspace                 packs.WorkspaceSpec     `json:"workspace"`
	Verification              packs.VerificationSpec  `json:"verification"`
	RedTeamPolicy             packs.RedTeamPolicySpec `json:"redTeamPolicy"`
	Guilds                    []packs.GuildSpec       `json:"guilds"`
}

// ListHarnessPacksResponse is returned by GET /api/v1/harness/packs.
type ListHarnessPacksResponse struct {
	Packs []HarnessPackSummaryDTO `json:"packs"`
}

// ResolvedHarnessPackCommandsDTO describes the effective commands resolved for a project and its active pack.
type ResolvedHarnessPackCommandsDTO struct {
	Shell                   string `json:"shell,omitempty"`
	LintCmd                 string `json:"lintCmd"`
	TestCmd                 string `json:"testCmd"`
	RealAppTestCmd          string `json:"realAppTestCmd"`
	HoldoutVerificationCmd  string `json:"holdoutVerificationCmd,omitempty"`
	SavedLintCmd            string `json:"savedLintCmd,omitempty"`
	SavedTestCmd            string `json:"savedTestCmd,omitempty"`
	SavedRealAppTestCmd     string `json:"savedRealAppTestCmd,omitempty"`
	SuggestedLintCmd        string `json:"suggestedLintCmd,omitempty"`
	SuggestedTestCmd        string `json:"suggestedTestCmd,omitempty"`
	SuggestedRealAppTestCmd string `json:"suggestedRealAppTestCmd,omitempty"`
	DetectedProfile         string `json:"detectedProfile,omitempty"`
	DetectedSource          string `json:"detectedSource,omitempty"`
}

// ProjectHarnessPacksResponse is returned by GET /api/v1/projects/{projectId}/harness-packs.
type ProjectHarnessPacksResponse struct {
	ProjectID        domain.ProjectID               `json:"projectId"`
	ActivePackID     string                         `json:"activePackId"`
	DetectedPackID   string                         `json:"detectedPackId"`
	Packs            []HarnessPackSummaryDTO        `json:"packs"`
	ResolvedCommands ResolvedHarnessPackCommandsDTO `json:"resolvedCommands"`
}

// StartHarnessUnifiedRunRequest is the body of POST /api/v1/projects/{projectId}/harness-runs.
type StartHarnessUnifiedRunRequest struct {
	BatchID              string             `json:"batchId,omitempty"`
	PackID               string             `json:"packId,omitempty"`
	Preset               string             `json:"preset,omitempty" description:"Execution preset: quick, standard, or full-studio."`
	RunMode              string             `json:"runMode,omitempty" description:"Run cadence: step or unattended."`
	Brief                string             `json:"brief,omitempty"`
	RootSessionID        domain.SessionID   `json:"rootSessionId,omitempty"`
	SessionIDs           []domain.SessionID `json:"sessionIds,omitempty"`
	IntegrationSessionID domain.SessionID   `json:"integrationSessionId,omitempty" description:"Not used any more. A start that names one is refused, because all tasks work in the project folder and there is nothing to merge."`
	DurationHours        float64            `json:"durationHours,omitempty"`
	MaxParallel          int                `json:"maxParallel,omitempty"`
	MaxRepairIterations  int                `json:"maxRepairIterations,omitempty"`
	MaxTokenBudget       int                `json:"maxTokenBudget,omitempty"`
	QuarantineOnStuck    *bool              `json:"quarantineOnStuck,omitempty"`
	LintCmd              string             `json:"lintCmd,omitempty"`
	TestCmd              string             `json:"testCmd,omitempty"`
	Wait                 bool               `json:"wait,omitempty"`
}

// HarnessUnifiedRunDTO reports durable and live state for one V2 Unified DAG Engine run.
type HarnessUnifiedRunDTO struct {
	BatchID              string             `json:"batchId"`
	ProjectID            domain.ProjectID   `json:"projectId"`
	PackID               string             `json:"packId"`
	Preset               string             `json:"preset"`
	RunMode              string             `json:"runMode"`
	Status               string             `json:"status"`
	CurrentPhase         int                `json:"currentPhase"`
	CompletedPhase       int                `json:"completedPhase"`
	PausedAtPhase        int                `json:"pausedAtPhase,omitempty"`
	SelectedSessionIDs   []domain.SessionID `json:"selectedSessionIds,omitempty"`
	IntegrationSessionID domain.SessionID   `json:"integrationSessionId,omitempty"`
	DeadlineAt           *time.Time         `json:"deadlineAt,omitempty"`
	MaxRepairIterations  int                `json:"maxRepairIterations"`
	MaxTokenBudget       int                `json:"maxTokenBudget,omitempty"`
	TokensUsed           int                `json:"tokensUsed,omitempty"`
	QuarantineOnStuck    bool               `json:"quarantineOnStuck,omitempty"`
	FinalRevision        string             `json:"finalRevision,omitempty"`
	ErrorMessage         string             `json:"errorMessage,omitempty"`
	TotalNodes           int                `json:"totalNodes"`
	DoneNodes            []string           `json:"doneNodes"`
	QuarantinedNodes     []string           `json:"quarantinedNodes"`
	BlockedNodes         []string           `json:"blockedNodes"`
	RunningNodes         []string           `json:"runningNodes,omitempty"`
	PendingNodes         []string           `json:"pendingNodes,omitempty"`
	WaitingFor           string             `json:"waitingFor,omitempty" description:"Name of the task or run that writes in the project folder while this run waits for it. Empty when this run does not wait."`
	StartedAt            time.Time          `json:"startedAt"`
	StoppedAt            *time.Time         `json:"stoppedAt,omitempty"`
	FinishedAt           *time.Time         `json:"finishedAt,omitempty"`
	UpdatedAt            time.Time          `json:"updatedAt"`
}

// ListHarnessUnifiedRunsQuery filters GET /api/v1/projects/{projectId}/harness-runs.
type ListHarnessUnifiedRunsQuery struct {
	Limit int `query:"limit,omitempty" description:"Maximum number of runs to return (default 50)."`
}

// ListHarnessUnifiedRunsResponse is returned by GET /api/v1/projects/{projectId}/harness-runs.
type ListHarnessUnifiedRunsResponse struct {
	ProjectID domain.ProjectID       `json:"projectId"`
	Runs      []HarnessUnifiedRunDTO `json:"runs"`
}

// ReplayHarnessUnifiedRunRequest is the body of POST /api/v1/projects/{projectId}/harness-runs/{batchId}/replay.
type ReplayHarnessUnifiedRunRequest struct {
	FromNodeID      string `json:"fromNodeId,omitempty"`
	FromPhase       int    `json:"fromPhase,omitempty"`
	ResetDownstream bool   `json:"resetDownstream,omitempty"`
	RunMode         string `json:"runMode,omitempty"`
	Note            string `json:"note,omitempty"`
	Wait            bool   `json:"wait,omitempty"`
}

// ListHarnessBatchTraceQuery filters GET /api/v1/projects/{projectId}/harness-runs/{batchId}/trace.
type ListHarnessBatchTraceQuery struct {
	NodeID   string `query:"nodeId,omitempty" description:"Optional DAG node id filter."`
	PhaseNo  int    `query:"phaseNo,omitempty" description:"Optional phase number filter (1..6)."`
	StepKind string `query:"stepKind,omitempty" description:"Optional trace stepKind filter."`
	AfterSeq int64  `query:"afterSeq,omitempty" description:"Return entries strictly after this sequence number."`
	Limit    int    `query:"limit,omitempty" description:"Maximum trace entries to return (default 200)."`
}

// ListHarnessBatchTraceResponse is returned by GET /api/v1/projects/{projectId}/harness-runs/{batchId}/trace.
type ListHarnessBatchTraceResponse struct {
	ProjectID domain.ProjectID          `json:"projectId"`
	BatchID   string                    `json:"batchId"`
	Traces    []store.HarnessBatchTrace `json:"traces"`
}

// EvidenceIDParam binds the {evidenceId} path parameter for raw evidence artifact routes.
type EvidenceIDParam struct {
	EvidenceID string `path:"evidenceId" description:"Evidence artifact identifier."`
}

// ReportHarnessBlockedRequest is the body of POST /api/v1/sessions/{sessionId}/harness-review/report-blocked (Hinge 4).
type ReportHarnessBlockedRequest struct {
	RunID               string   `json:"runId,omitempty"`
	BatchID             string   `json:"batchId,omitempty"`
	NodeID              string   `json:"nodeId,omitempty"`
	PhaseNo             int      `json:"phaseNo,omitempty"`
	Code                string   `json:"code" description:"Escape hatch code: ENV_BLOCKED, SPEC_AMBIGUOUS, or NEEDS_CLARIFICATION."`
	Summary             string   `json:"summary"`
	AttemptedSteps      []string `json:"attemptedSteps,omitempty"`
	MissingPrerequisite string   `json:"missingPrerequisite,omitempty"`
	EvidencePaths       []string `json:"evidencePaths,omitempty"`
}

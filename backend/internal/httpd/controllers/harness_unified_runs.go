package controllers

import (
	"context"
	stderrors "errors"
	"io"
	"net/http"
	"strconv"
	"strings"

	"github.com/go-chi/chi/v5"

	"github.com/aoagents/agent-orchestrator/backend/internal/access"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/apispec"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/envelope"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/requestscope"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// StartUnifiedRunInput carries validated REST parameters to start a V2 Unified Run.
type StartUnifiedRunInput struct {
	ProjectID            domain.ProjectID
	BatchID              string
	PackID               string
	Preset               string
	RunMode              string
	Brief                string
	RootSessionID        domain.SessionID
	SessionIDs           []domain.SessionID
	IntegrationSessionID domain.SessionID
	DurationHours        float64
	MaxParallel          int
	MaxRepairIterations  int
	MaxTokenBudget       int
	QuarantineOnStuck    *bool
	LintCmd              string
	TestCmd              string
}

// ReplayUnifiedRunInput carries validated REST parameters to replay a V2 Unified Run.
type ReplayUnifiedRunInput struct {
	ProjectID       domain.ProjectID
	BatchID         string
	FromNodeID      string
	FromPhase       int
	ResetDownstream bool
	RunMode         string
	Note            string
}

// HarnessUnifiedRunService defines the V2 Unified DAG Engine control surface wired from the daemon.
type HarnessUnifiedRunService interface {
	StartUnifiedRun(ctx context.Context, in StartUnifiedRunInput) (harnessloop.UnifiedRunState, error)
	ListUnifiedRuns(ctx context.Context, projectID domain.ProjectID, limit int) ([]harnessloop.UnifiedRunState, error)
	GetUnifiedRun(ctx context.Context, projectID domain.ProjectID, batchID string) (harnessloop.UnifiedRunState, bool, error)
	WaitUnifiedRun(ctx context.Context, batchID string) (harnessloop.UnifiedRunState, error)
	ContinueUnifiedRun(ctx context.Context, projectID domain.ProjectID, batchID string) (harnessloop.UnifiedRunState, error)
	StopUnifiedRun(ctx context.Context, projectID domain.ProjectID, batchID string) (harnessloop.UnifiedRunState, error)
	ReplayUnifiedRun(ctx context.Context, in ReplayUnifiedRunInput) (harnessloop.UnifiedRunState, error)
	ListBatchTraces(ctx context.Context, filter store.ListHarnessBatchTracesFilter) ([]store.HarnessBatchTrace, error)
}

// HarnessUnifiedRunsController exposes the V2 Unified Run REST endpoints.
type HarnessUnifiedRunsController struct {
	Service HarnessUnifiedRunService
	Store   HarnessStudioStore
}

// Register mounts V2 Unified Run routes under /api/v1.
func (c *HarnessUnifiedRunsController) Register(r chi.Router) {
	r.Post("/projects/{projectId}/harness-runs", c.startRun)
	r.Get("/projects/{projectId}/harness-runs", c.listRuns)
	r.Get("/projects/{projectId}/harness-runs/{batchId}", c.getRun)
	r.Post("/projects/{projectId}/harness-runs/{batchId}/continue", c.continueRun)
	r.Post("/projects/{projectId}/harness-runs/{batchId}/stop", c.stopRun)
	r.Post("/projects/{projectId}/harness-runs/{batchId}/replay", c.replayRun)
	r.Get("/projects/{projectId}/harness-runs/{batchId}/trace", c.getTrace)
	r.Post("/projects/{projectId}/harness-runs/{batchId}/nodes/{nodeId}/restore", c.restoreTask)
	r.Post("/projects/{projectId}/harness-runs/{batchId}/nodes/{nodeId}/undo", c.undoTaskAgain)
	r.Get("/projects/{projectId}/harness-task-undos", c.listTaskUndos)
	r.Get("/projects/{projectId}/harness-workplace", c.getWorkplace)
}

func requireOwnerLoopbackOnly(w http.ResponseWriter, r *http.Request, actionDesc string) bool {
	if requestscope.IsLAN(r.Context()) {
		envelope.WriteAPIError(w, r, http.StatusForbidden, "forbidden", "LAN_CONTROL_FORBIDDEN", actionDesc+" is loopback-only", nil)
		return false
	}
	if fromAgent(r) || access.CallerFrom(r.Context()).Kind != access.CallerUser {
		writeFromAgent(w, r)
		return false
	}
	return true
}

func (c *HarnessUnifiedRunsController) startRun(w http.ResponseWriter, r *http.Request) {
	if c == nil || c.Service == nil {
		apispec.NotImplemented(w, r, http.MethodPost, "/api/v1/projects/{projectId}/harness-runs")
		return
	}
	pid := studioProjectID(r)
	if pid == "" {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "INVALID_PROJECT_ID", "projectId is required", nil)
		return
	}
	if requestscope.IsLAN(r.Context()) {
		envelope.WriteAPIError(w, r, http.StatusForbidden, "forbidden", "LAN_CONTROL_FORBIDDEN", "Unified Harness runs are loopback-only", nil)
		return
	}
	if who := access.CallerFrom(r.Context()); who.Kind == access.CallerToken {
		writeFromAgent(w, r)
		return
	}
	if fromAgent(r) && !isZeroTouchProjectOrchestrator(r.Context(), r, c.Store, pid) {
		writeFromAgent(w, r)
		return
	}

	var in StartHarnessUnifiedRunRequest
	if r.Body != nil {
		if err := decodeJSON(r, &in); err != nil && !stderrors.Is(err, io.EOF) {
			envelope.WriteAPIError(w, r, http.StatusBadRequest, "bad_request", "INVALID_JSON", "Invalid JSON body", nil)
			return
		}
	}
	preset := strings.ToLower(strings.TrimSpace(in.Preset))
	if preset == "" {
		preset = store.HarnessUnifiedPresetFullStudio
	}
	if !store.IsValidHarnessUnifiedPreset(preset) {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "HARNESS_INVALID_PRESET",
			"preset must be 'quick', 'standard', or 'full-studio'", nil)
		return
	}
	runMode := strings.ToLower(strings.TrimSpace(in.RunMode))
	if runMode == "" {
		runMode = store.HarnessUnifiedRunModeStep
	}
	if !store.IsValidHarnessUnifiedRunMode(runMode) {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "HARNESS_INVALID_RUN_MODE",
			"runMode must be 'step' or 'unattended'", nil)
		return
	}
	if in.MaxParallel < 0 || in.MaxRepairIterations < 0 || in.MaxTokenBudget < 0 || in.DurationHours < 0 {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "HARNESS_UNIFIED_RUN_INVALID",
			"maxParallel, maxRepairIterations, maxTokenBudget, and durationHours must be non-negative", nil)
		return
	}

	state, err := c.Service.StartUnifiedRun(context.WithoutCancel(r.Context()), StartUnifiedRunInput{
		ProjectID:            pid,
		BatchID:              strings.TrimSpace(in.BatchID),
		PackID:               strings.TrimSpace(in.PackID),
		Preset:               preset,
		RunMode:              runMode,
		Brief:                strings.TrimSpace(in.Brief),
		RootSessionID:        in.RootSessionID,
		SessionIDs:           in.SessionIDs,
		IntegrationSessionID: in.IntegrationSessionID,
		DurationHours:        in.DurationHours,
		MaxParallel:          in.MaxParallel,
		MaxRepairIterations:  in.MaxRepairIterations,
		MaxTokenBudget:       in.MaxTokenBudget,
		QuarantineOnStuck:    in.QuarantineOnStuck,
		LintCmd:              strings.TrimSpace(in.LintCmd),
		TestCmd:              strings.TrimSpace(in.TestCmd),
	})
	if err != nil {
		writeUnifiedRunError(w, r, err)
		return
	}
	if in.Wait {
		waited, waitErr := c.Service.WaitUnifiedRun(r.Context(), state.BatchID)
		if waitErr != nil {
			writeUnifiedRunError(w, r, waitErr)
			return
		}
		envelope.WriteJSON(w, http.StatusOK, toHarnessUnifiedRunDTO(waited))
		return
	}
	envelope.WriteJSON(w, http.StatusAccepted, toHarnessUnifiedRunDTO(state))
}

func (c *HarnessUnifiedRunsController) listRuns(w http.ResponseWriter, r *http.Request) {
	if c == nil || c.Service == nil {
		apispec.NotImplemented(w, r, http.MethodGet, "/api/v1/projects/{projectId}/harness-runs")
		return
	}
	pid := studioProjectID(r)
	if pid == "" {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "INVALID_PROJECT_ID", "projectId is required", nil)
		return
	}
	limit := 50
	if raw := strings.TrimSpace(r.URL.Query().Get("limit")); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n > 0 {
			limit = min(n, 200)
		}
	}
	runs, err := c.Service.ListUnifiedRuns(r.Context(), pid, limit)
	if err != nil {
		writeUnifiedRunError(w, r, err)
		return
	}
	dtos := make([]HarnessUnifiedRunDTO, 0, len(runs))
	for _, run := range runs {
		dtos = append(dtos, toHarnessUnifiedRunDTO(run))
	}
	envelope.WriteJSON(w, http.StatusOK, ListHarnessUnifiedRunsResponse{
		ProjectID: pid,
		Runs:      dtos,
	})
}

func (c *HarnessUnifiedRunsController) getRun(w http.ResponseWriter, r *http.Request) {
	if c == nil || c.Service == nil {
		apispec.NotImplemented(w, r, http.MethodGet, "/api/v1/projects/{projectId}/harness-runs/{batchId}")
		return
	}
	pid := studioProjectID(r)
	batchID := strings.TrimSpace(chi.URLParam(r, "batchId"))
	if pid == "" || batchID == "" {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "INVALID_PARAMS", "projectId and batchId are required", nil)
		return
	}
	st, found, err := c.Service.GetUnifiedRun(r.Context(), pid, batchID)
	if err != nil {
		writeUnifiedRunError(w, r, err)
		return
	}
	if !found {
		writeUnifiedRunError(w, r, store.ErrHarnessUnifiedRunNotFound)
		return
	}
	envelope.WriteJSON(w, http.StatusOK, toHarnessUnifiedRunDTO(st))
}

func (c *HarnessUnifiedRunsController) continueRun(w http.ResponseWriter, r *http.Request) {
	if c == nil || c.Service == nil {
		apispec.NotImplemented(w, r, http.MethodPost, "/api/v1/projects/{projectId}/harness-runs/{batchId}/continue")
		return
	}
	if !requireOwnerLoopbackOnly(w, r, "Continuing a Unified Harness run") {
		return
	}
	pid := studioProjectID(r)
	batchID := strings.TrimSpace(chi.URLParam(r, "batchId"))
	if pid == "" || batchID == "" {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "INVALID_PARAMS", "projectId and batchId are required", nil)
		return
	}
	st, err := c.Service.ContinueUnifiedRun(context.WithoutCancel(r.Context()), pid, batchID)
	if err != nil {
		writeUnifiedRunError(w, r, err)
		return
	}
	envelope.WriteJSON(w, http.StatusOK, toHarnessUnifiedRunDTO(st))
}

func (c *HarnessUnifiedRunsController) stopRun(w http.ResponseWriter, r *http.Request) {
	if c == nil || c.Service == nil {
		apispec.NotImplemented(w, r, http.MethodPost, "/api/v1/projects/{projectId}/harness-runs/{batchId}/stop")
		return
	}
	if !requireOwnerLoopbackOnly(w, r, "Stopping a Unified Harness run") {
		return
	}
	pid := studioProjectID(r)
	batchID := strings.TrimSpace(chi.URLParam(r, "batchId"))
	if pid == "" || batchID == "" {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "INVALID_PARAMS", "projectId and batchId are required", nil)
		return
	}
	st, err := c.Service.StopUnifiedRun(r.Context(), pid, batchID)
	if err != nil {
		writeUnifiedRunError(w, r, err)
		return
	}
	envelope.WriteJSON(w, http.StatusOK, toHarnessUnifiedRunDTO(st))
}

func (c *HarnessUnifiedRunsController) replayRun(w http.ResponseWriter, r *http.Request) {
	if c == nil || c.Service == nil {
		apispec.NotImplemented(w, r, http.MethodPost, "/api/v1/projects/{projectId}/harness-runs/{batchId}/replay")
		return
	}
	if !requireOwnerLoopbackOnly(w, r, "Replaying a Unified Harness run") {
		return
	}
	pid := studioProjectID(r)
	batchID := strings.TrimSpace(chi.URLParam(r, "batchId"))
	if pid == "" || batchID == "" {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "INVALID_PARAMS", "projectId and batchId are required", nil)
		return
	}
	var in ReplayHarnessUnifiedRunRequest
	if err := decodeJSON(r, &in); err != nil {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "bad_request", "INVALID_JSON", "Invalid JSON body", nil)
		return
	}
	if strings.TrimSpace(in.FromNodeID) == "" && in.FromPhase <= 0 {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "HARNESS_REPLAY_TARGET_REQUIRED",
			"fromNodeId or fromPhase (> 0) is required", nil)
		return
	}
	if rm := strings.ToLower(strings.TrimSpace(in.RunMode)); rm != "" && !store.IsValidHarnessUnifiedRunMode(rm) {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "HARNESS_INVALID_RUN_MODE",
			"runMode must be 'step' or 'unattended'", nil)
		return
	}
	st, err := c.Service.ReplayUnifiedRun(context.WithoutCancel(r.Context()), ReplayUnifiedRunInput{
		ProjectID:       pid,
		BatchID:         batchID,
		FromNodeID:      strings.TrimSpace(in.FromNodeID),
		FromPhase:       in.FromPhase,
		ResetDownstream: in.ResetDownstream,
		RunMode:         strings.ToLower(strings.TrimSpace(in.RunMode)),
		Note:            strings.TrimSpace(in.Note),
	})
	if err != nil {
		writeUnifiedRunError(w, r, err)
		return
	}
	if in.Wait {
		waited, waitErr := c.Service.WaitUnifiedRun(r.Context(), st.BatchID)
		if waitErr != nil {
			writeUnifiedRunError(w, r, waitErr)
			return
		}
		envelope.WriteJSON(w, http.StatusOK, toHarnessUnifiedRunDTO(waited))
		return
	}
	envelope.WriteJSON(w, http.StatusAccepted, toHarnessUnifiedRunDTO(st))
}

func (c *HarnessUnifiedRunsController) getTrace(w http.ResponseWriter, r *http.Request) {
	if c == nil || c.Service == nil {
		apispec.NotImplemented(w, r, http.MethodGet, "/api/v1/projects/{projectId}/harness-runs/{batchId}/trace")
		return
	}
	pid := studioProjectID(r)
	batchID := strings.TrimSpace(chi.URLParam(r, "batchId"))
	if pid == "" || batchID == "" {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "INVALID_PARAMS", "projectId and batchId are required", nil)
		return
	}
	q := r.URL.Query()
	filter := store.ListHarnessBatchTracesFilter{
		ProjectID: pid,
		BatchID:   batchID,
		NodeID:    strings.TrimSpace(q.Get("nodeId")),
		StepKind:  strings.TrimSpace(q.Get("stepKind")),
		Limit:     200,
	}
	if raw := strings.TrimSpace(q.Get("phaseNo")); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n > 0 {
			filter.PhaseNo = n
		}
	}
	if raw := strings.TrimSpace(q.Get("afterSeq")); raw != "" {
		if n, err := strconv.ParseInt(raw, 10, 64); err == nil && n >= 0 {
			filter.AfterSeq = n
		}
	}
	if raw := strings.TrimSpace(q.Get("limit")); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n > 0 {
			filter.Limit = min(n, 1000)
		}
	}
	traces, err := c.Service.ListBatchTraces(r.Context(), filter)
	if err != nil {
		writeUnifiedRunError(w, r, err)
		return
	}
	if traces == nil {
		traces = []store.HarnessBatchTrace{}
	}
	envelope.WriteJSON(w, http.StatusOK, ListHarnessBatchTraceResponse{
		ProjectID: pid,
		BatchID:   batchID,
		Traces:    traces,
	})
}

func toHarnessUnifiedRunDTO(st harnessloop.UnifiedRunState) HarnessUnifiedRunDTO {
	done := st.DoneNodes
	if done == nil {
		done = []string{}
	}
	quar := st.QuarantinedNodes
	if quar == nil {
		quar = []string{}
	}
	blocked := st.BlockedNodes
	if blocked == nil {
		blocked = []string{}
	}
	return HarnessUnifiedRunDTO{
		BatchID:              st.BatchID,
		ProjectID:            st.ProjectID,
		PackID:               st.PackID,
		Preset:               st.Preset,
		RunMode:              st.RunMode,
		Status:               st.Status,
		CurrentPhase:         st.CurrentPhase,
		CompletedPhase:       st.CompletedPhase,
		PausedAtPhase:        st.PausedAtPhase,
		SelectedSessionIDs:   st.SelectedSessionIDs,
		IntegrationSessionID: st.IntegrationSessionID,
		DeadlineAt:           st.DeadlineAt,
		MaxRepairIterations:  st.MaxRepairIterations,
		MaxTokenBudget:       st.MaxTokenBudget,
		TokensUsed:           st.TokensUsed,
		QuarantineOnStuck:    st.QuarantineOnStuck,
		FinalRevision:        st.FinalRevision,
		ErrorMessage:         st.ErrorMessage,
		TotalNodes:           st.TotalNodes,
		DoneNodes:            done,
		QuarantinedNodes:     quar,
		BlockedNodes:         blocked,
		RunningNodes:         st.RunningNodes,
		PendingNodes:         st.PendingNodes,
		WaitingFor:           st.WaitingFor,
		StartedAt:            st.StartedAt,
		StoppedAt:            st.StoppedAt,
		FinishedAt:           st.FinishedAt,
		UpdatedAt:            st.UpdatedAt,
	}
}

func writeUnifiedRunError(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case stderrors.Is(err, store.ErrHarnessUnifiedRunNotFound):
		envelope.WriteAPIError(w, r, http.StatusNotFound, "not_found", "HARNESS_UNIFIED_RUN_NOT_FOUND", err.Error(), nil)
	case stderrors.Is(err, harnessloop.ErrUnifiedRunNotPaused):
		envelope.WriteAPIError(w, r, http.StatusConflict, "conflict", "HARNESS_UNIFIED_RUN_NOT_PAUSED", err.Error(), nil)
	case stderrors.Is(err, harnessloop.ErrUnifiedReplayTargetNotFound):
		envelope.WriteAPIError(w, r, http.StatusNotFound, "not_found", "HARNESS_REPLAY_TARGET_NOT_FOUND", err.Error(), nil)
	case stderrors.Is(err, store.ErrFullAutoNoEligibleTasks):
		envelope.WriteAPIError(w, r, http.StatusPreconditionFailed, "validation", "HARNESS_UNIFIED_NO_ELIGIBLE_TASKS", err.Error(), nil)
	default:
		writeHarnessStudioError(w, r, err)
	}
}

package controllers

import (
	"context"
	stderrors "errors"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/apispec"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/envelope"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/requestscope"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// HarnessFullAutoService defines the Full Auto batch orchestration contract used by HarnessFullAutoController.
type HarnessFullAutoService interface {
	Start(ctx context.Context, in harnessloop.StartFullAutoInput) (store.HarnessFullAutoSnapshot, error)
	Stop(ctx context.Context, projectID domain.ProjectID) (store.HarnessFullAutoSnapshot, error)
	GetLatest(ctx context.Context, projectID domain.ProjectID) (store.HarnessFullAutoSnapshot, error)
}

// HarnessFullAutoController exposes project-level Full Auto batch endpoints.
type HarnessFullAutoController struct {
	Service HarnessFullAutoService
}

// Register mounts the Full Auto routes under /api/v1.
func (c *HarnessFullAutoController) Register(r chi.Router) {
	r.Get("/projects/{projectId}/harness-full-auto", c.getFullAuto)
	r.Post("/projects/{projectId}/harness-full-auto/start", func(w http.ResponseWriter, r *http.Request) { c.startFullAuto(w, r, false) })
	r.Post("/projects/{projectId}/harness-full-auto/start-selected", func(w http.ResponseWriter, r *http.Request) { c.startFullAuto(w, r, true) })
	r.Post("/projects/{projectId}/harness-full-auto/stop", c.stopFullAuto)
}

// ProjectPathParam binds the {projectId} URL path parameter for Full Auto routes.
type ProjectPathParam struct {
	ProjectID string `path:"projectId"`
}

// StartFullAutoRequest configures a new project-wide Full Auto batch.
type StartFullAutoRequest struct {
	Mode                 string             `json:"mode"`
	DurationHours        float64            `json:"durationHours,omitempty"`
	SessionIDs           []domain.SessionID `json:"sessionIds,omitempty" description:"Limit this batch to these approved source sessions. Omit to use all eligible sessions in the project."`
	IntegrationSessionID domain.SessionID   `json:"integrationSessionId,omitempty" description:"Not used any more. A start that names one is refused, because all tasks work in the project folder and there is nothing to merge."`
}

// FullAutoRunDTO represents the project-level Full Auto batch state.
type FullAutoRunDTO struct {
	ID                   string                             `json:"id"`
	ProjectID            domain.ProjectID                   `json:"projectId"`
	Mode                 string                             `json:"mode"`
	DurationHours        float64                            `json:"durationHours"`
	Status               string                             `json:"status"`
	StartedAt            time.Time                          `json:"startedAt"`
	DeadlineAt           *time.Time                         `json:"deadlineAt,omitempty"`
	StoppedAt            *time.Time                         `json:"stoppedAt,omitempty"`
	TotalCount           int                                `json:"totalCount"`
	DoneCount            int                                `json:"doneCount"`
	BlockedCount         int                                `json:"blockedCount"`
	IntegrationSessionID domain.SessionID                   `json:"integrationSessionId,omitempty"`
	RoleSummary          map[string]store.HarnessRoleConfig `json:"roleSummary,omitempty"`
	UpdatedAt            time.Time                          `json:"updatedAt"`
}

// FullAutoItemDTO represents one task queued inside a Full Auto batch.
type FullAutoItemDTO struct {
	BatchID       string           `json:"batchId"`
	SessionID     domain.SessionID `json:"sessionId"`
	WorktreePath  string           `json:"worktreePath"`
	SeqOrder      int              `json:"seqOrder"`
	IsIntegration bool             `json:"isIntegration"`
	Status        string           `json:"status"`
	BlockReason   string           `json:"blockReason,omitempty"`
	UpdatedAt     time.Time        `json:"updatedAt"`
}

// FullAutoSnapshotDTO bundles the latest Full Auto batch run and its items.
type FullAutoSnapshotDTO struct {
	Run   *FullAutoRunDTO   `json:"run"`
	Items []FullAutoItemDTO `json:"items"`
}

func (c *HarnessFullAutoController) getFullAuto(w http.ResponseWriter, r *http.Request) {
	if c == nil || c.Service == nil {
		apispec.NotImplemented(w, r, http.MethodGet, "/api/v1/projects/{projectId}/harness-full-auto")
		return
	}
	pid := domain.ProjectID(strings.TrimSpace(chi.URLParam(r, "projectId")))
	if pid == "" {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "INVALID_PROJECT_ID", "projectId is required", nil)
		return
	}
	snap, err := c.Service.GetLatest(r.Context(), pid)
	if err != nil {
		writeFullAutoError(w, r, err)
		return
	}
	envelope.WriteJSON(w, http.StatusOK, toFullAutoSnapshotDTO(snap))
}

func (c *HarnessFullAutoController) startFullAuto(w http.ResponseWriter, r *http.Request, selected bool) {
	if c == nil || c.Service == nil {
		path := "/api/v1/projects/{projectId}/harness-full-auto/start"
		if selected {
			path += "-selected"
		}
		apispec.NotImplemented(w, r, http.MethodPost, path)
		return
	}
	if requestscope.IsLAN(r.Context()) {
		envelope.WriteAPIError(w, r, http.StatusForbidden, "forbidden", "LAN_CONTROL_FORBIDDEN", "Full Auto control routes are loopback-only", nil)
		return
	}
	if fromAgent(r) {
		writeFromAgent(w, r)
		return
	}
	pid := domain.ProjectID(strings.TrimSpace(chi.URLParam(r, "projectId")))
	if pid == "" {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "INVALID_PROJECT_ID", "projectId is required", nil)
		return
	}
	var req StartFullAutoRequest
	if r.ContentLength > 0 {
		if err := decodeJSON(r, &req); err != nil {
			envelope.WriteAPIError(w, r, http.StatusBadRequest, "bad_request", "INVALID_JSON", "Invalid JSON body", nil)
			return
		}
	}
	if (selected && len(req.SessionIDs) == 0) || (!selected && req.SessionIDs != nil) {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "INVALID_FULL_AUTO_SELECTION", "Use start-selected with at least one task ID for a scoped Full Auto run", nil)
		return
	}
	mode := strings.TrimSpace(req.Mode)
	if mode == "" {
		mode = store.FullAutoModeUntilDone
	}
	if mode != store.FullAutoModeUntilDone && mode != store.FullAutoModeTimed {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "INVALID_FULL_AUTO_MODE", "mode must be 'until_done' or 'timed'", nil)
		return
	}
	if mode == store.FullAutoModeTimed && req.DurationHours < 0 {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "INVALID_DURATION_HOURS", "durationHours must be positive", nil)
		return
	}
	snap, err := c.Service.Start(r.Context(), harnessloop.StartFullAutoInput{
		ProjectID:            pid,
		Mode:                 mode,
		DurationHours:        req.DurationHours,
		SessionIDs:           req.SessionIDs,
		IntegrationSessionID: req.IntegrationSessionID,
	})
	if err != nil {
		writeFullAutoError(w, r, err)
		return
	}
	envelope.WriteJSON(w, http.StatusOK, toFullAutoSnapshotDTO(snap))
}

func (c *HarnessFullAutoController) stopFullAuto(w http.ResponseWriter, r *http.Request) {
	if c == nil || c.Service == nil {
		apispec.NotImplemented(w, r, http.MethodPost, "/api/v1/projects/{projectId}/harness-full-auto/stop")
		return
	}
	if requestscope.IsLAN(r.Context()) {
		envelope.WriteAPIError(w, r, http.StatusForbidden, "forbidden", "LAN_CONTROL_FORBIDDEN", "Full Auto control routes are loopback-only", nil)
		return
	}
	if fromAgent(r) {
		writeFromAgent(w, r)
		return
	}
	pid := domain.ProjectID(strings.TrimSpace(chi.URLParam(r, "projectId")))
	if pid == "" {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "INVALID_PROJECT_ID", "projectId is required", nil)
		return
	}
	snap, err := c.Service.Stop(r.Context(), pid)
	if err != nil {
		writeFullAutoError(w, r, err)
		return
	}
	envelope.WriteJSON(w, http.StatusOK, toFullAutoSnapshotDTO(snap))
}

// writeFullAutoError answers a Full Auto request that was refused or has failed. Each reason that the caller can do something
// about has its own code. A start that is refused because of the place where its tasks would work gets the same code as every
// other kind of run.
func writeFullAutoError(w http.ResponseWriter, r *http.Request, err error) {
	if writeWorkplaceRefusal(w, r, err) {
		return
	}
	switch {
	case stderrors.Is(err, store.ErrFullAutoBusy):
		envelope.WriteAPIError(w, r, http.StatusConflict, "conflict", "HARNESS_FULL_AUTO_BUSY", err.Error(), nil)
	case stderrors.Is(err, store.ErrFullAutoNotFound):
		envelope.WriteAPIError(w, r, http.StatusNotFound, "not_found", "HARNESS_FULL_AUTO_NOT_FOUND", err.Error(), nil)
	case stderrors.Is(err, store.ErrFullAutoNoEligibleTasks):
		envelope.WriteAPIError(w, r, http.StatusPreconditionFailed, "validation", "HARNESS_FULL_AUTO_NO_ELIGIBLE_TASKS", err.Error(), nil)
	default:
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "HARNESS_FULL_AUTO_FAILED", err.Error(), nil)
	}
}

func toFullAutoSnapshotDTO(snap store.HarnessFullAutoSnapshot) FullAutoSnapshotDTO {
	items := make([]FullAutoItemDTO, 0, len(snap.Items))
	for _, it := range snap.Items {
		items = append(items, FullAutoItemDTO{
			BatchID:       it.BatchID,
			SessionID:     it.SessionID,
			WorktreePath:  it.WorktreePath,
			SeqOrder:      it.SeqOrder,
			IsIntegration: it.IsIntegration,
			Status:        it.Status,
			BlockReason:   it.BlockReason,
			UpdatedAt:     it.UpdatedAt,
		})
	}
	var runDTO *FullAutoRunDTO
	if snap.Run != nil {
		runDTO = &FullAutoRunDTO{
			ID:                   snap.Run.ID,
			ProjectID:            snap.Run.ProjectID,
			Mode:                 snap.Run.Mode,
			DurationHours:        snap.Run.DurationHours,
			Status:               snap.Run.Status,
			StartedAt:            snap.Run.StartedAt,
			DeadlineAt:           snap.Run.DeadlineAt,
			StoppedAt:            snap.Run.StoppedAt,
			TotalCount:           snap.Run.TotalCount,
			DoneCount:            snap.Run.DoneCount,
			BlockedCount:         snap.Run.BlockedCount,
			IntegrationSessionID: snap.Run.IntegrationSessionID,
			RoleSummary:          snap.Run.RoleSummary,
			UpdatedAt:            snap.Run.UpdatedAt,
		}
	}
	return FullAutoSnapshotDTO{
		Run:   runDTO,
		Items: items,
	}
}

package controllers

import (
	"context"
	stderrors "errors"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"

	"github.com/aoagents/agent-orchestrator/backend/internal/access"
	"github.com/aoagents/agent-orchestrator/backend/internal/cdc"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/apispec"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/envelope"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/requestscope"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// HarnessEventPublisher publishes live Harness CDC events over SSE.
type HarnessEventPublisher interface {
	Publish(e cdc.Event)
}

// HarnessGrantService persists and validates Harness Assignment Grants per session.
type HarnessGrantService interface {
	GetHarnessGrant(ctx context.Context, sessionID domain.SessionID) (store.HarnessGrant, error)
	ListHarnessGrants(ctx context.Context) ([]store.HarnessGrant, error)
	UpsertHarnessGrant(ctx context.Context, in store.UpsertHarnessGrantInput) (store.HarnessGrant, error)
	ApproveHarnessGrant(ctx context.Context, sessionID domain.SessionID, note string) (store.HarnessGrant, error)
	RejectHarnessGrant(ctx context.Context, sessionID domain.SessionID, note string) (store.HarnessGrant, error)
	MarkHarnessGrantRunning(ctx context.Context, sessionID domain.SessionID) (store.HarnessGrant, error)
	MarkHarnessGrantRunningIfWaiting(ctx context.Context, sessionID domain.SessionID) (bool, error)
}

// HarnessGrantsController exposes Milestone 1 Role Routing & Assignment Grant endpoints.
type HarnessGrantsController struct {
	Svc        HarnessGrantService
	Events     HarnessEventPublisher
	CDCSource  cdc.Source
	OnApproved func(ctx context.Context, sessionID string)
}

// Register mounts the Harness grant routes on /api/v1.
func (c *HarnessGrantsController) Register(r chi.Router) {
	r.Get("/harness/grants", c.list)
	r.Get("/sessions/{sessionId}/harness-grant", c.get)
	r.Put("/sessions/{sessionId}/harness-grant", c.upsert)
	r.Post("/sessions/{sessionId}/harness-grant/approve", c.approve)
	r.Post("/sessions/{sessionId}/harness-grant/reject", c.reject)
	r.Post("/sessions/{sessionId}/harness-grant/mark-running", c.markRunning)
}

func (c *HarnessGrantsController) list(w http.ResponseWriter, r *http.Request) {
	if c.Svc == nil {
		apispec.NotImplemented(w, r, http.MethodGet, "/api/v1/harness/grants")
		return
	}
	grants, err := c.Svc.ListHarnessGrants(r.Context())
	if err != nil {
		envelope.WriteAPIError(w, r, http.StatusInternalServerError, "internal", "HARNESS_GRANTS_UNREADABLE", err.Error(), nil)
		return
	}
	if grants == nil {
		grants = []store.HarnessGrant{}
	}
	envelope.WriteJSON(w, http.StatusOK, ListHarnessGrantsResponse{Grants: grants})
}

func (c *HarnessGrantsController) get(w http.ResponseWriter, r *http.Request) {
	if c.Svc == nil {
		apispec.NotImplemented(w, r, http.MethodGet, "/api/v1/sessions/{sessionId}/harness-grant")
		return
	}
	g, err := c.Svc.GetHarnessGrant(r.Context(), sessionID(r))
	if err != nil {
		writeHarnessGrantError(w, r, err)
		return
	}
	envelope.WriteJSON(w, http.StatusOK, g)
}

type harnessGrantUpsertWire struct {
	Scope                           string  `json:"scope"`
	Role                            string  `json:"role"`
	Model                           string  `json:"model"`
	OwnerOLID                       string  `json:"ownerOlId"`
	Phase                           string  `json:"phase"`
	GuildID                         *string `json:"guildId"`
	ClearGuildID                    bool    `json:"clearGuildId"`
	DAGNodeID                       string  `json:"dagNodeId"`
	QualityContractID               string  `json:"qualityContractId"`
	WorkspaceMode                   string  `json:"workspaceMode"`
	AutonomyLeaseID                 string  `json:"autonomyLeaseId"`
	AllowProtectedVerificationWrite *bool   `json:"allowProtectedVerificationWrite"`
}

func (c *HarnessGrantsController) upsert(w http.ResponseWriter, r *http.Request) {
	if c.Svc == nil {
		apispec.NotImplemented(w, r, http.MethodPut, "/api/v1/sessions/{sessionId}/harness-grant")
		return
	}
	if fromAgent(r) {
		writeFromAgent(w, r)
		return
	}
	var in harnessGrantUpsertWire
	if err := decodeJSON(r, &in); err != nil {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "bad_request", "INVALID_JSON", "Invalid JSON body", nil)
		return
	}
	allowProtectedWrite := false
	if in.AllowProtectedVerificationWrite != nil {
		// Locked Owner Security Decision #6: unlocking protected verification writes on a session
		// grant is strictly Owner loopback-only (403 on LAN or any agent/token caller).
		if *in.AllowProtectedVerificationWrite {
			if requestscope.IsLAN(r.Context()) || access.CallerFrom(r.Context()).Kind != access.CallerUser {
				envelope.WriteAPIError(w, r, http.StatusForbidden, "forbidden", "HARNESS_PROTECTED_WRITE_OWNER_LOOPBACK_ONLY",
					"allowProtectedVerificationWrite can only be enabled by the Owner over loopback", nil)
				return
			}
			allowProtectedWrite = true
		}
	}
	guildID := ""
	clearGuildID := in.ClearGuildID
	if in.GuildID != nil {
		guildID = strings.TrimSpace(*in.GuildID)
		if guildID == "" {
			clearGuildID = true
		}
	}
	g, err := c.Svc.UpsertHarnessGrant(r.Context(), store.UpsertHarnessGrantInput{
		SessionID:                       sessionID(r),
		Scope:                           in.Scope,
		Role:                            in.Role,
		Model:                           in.Model,
		OwnerOLID:                       in.OwnerOLID,
		Phase:                           in.Phase,
		GuildID:                         guildID,
		ClearGuildID:                    clearGuildID,
		DAGNodeID:                       in.DAGNodeID,
		QualityContractID:               in.QualityContractID,
		WorkspaceMode:                   in.WorkspaceMode,
		AutonomyLeaseID:                 in.AutonomyLeaseID,
		AllowProtectedVerificationWrite: allowProtectedWrite,
	})
	if err != nil {
		writeHarnessGrantError(w, r, err)
		return
	}
	envelope.WriteJSON(w, http.StatusOK, g)
}

func (c *HarnessGrantsController) approve(w http.ResponseWriter, r *http.Request) {
	if c.Svc == nil {
		apispec.NotImplemented(w, r, http.MethodPost, "/api/v1/sessions/{sessionId}/harness-grant/approve")
		return
	}
	if fromAgent(r) {
		writeFromAgent(w, r)
		return
	}
	var in HarnessGrantDecisionRequest
	if r.ContentLength > 0 {
		if err := decodeJSON(r, &in); err != nil {
			envelope.WriteAPIError(w, r, http.StatusBadRequest, "bad_request", "INVALID_JSON", "Invalid JSON body", nil)
			return
		}
	}
	g, err := c.Svc.ApproveHarnessGrant(r.Context(), sessionID(r), in.Note)
	if err != nil {
		writeHarnessGrantError(w, r, err)
		return
	}
	if c.OnApproved != nil {
		go c.OnApproved(context.WithoutCancel(r.Context()), string(g.SessionID))
	}
	envelope.WriteJSON(w, http.StatusOK, g)
}

func (c *HarnessGrantsController) reject(w http.ResponseWriter, r *http.Request) {
	if c.Svc == nil {
		apispec.NotImplemented(w, r, http.MethodPost, "/api/v1/sessions/{sessionId}/harness-grant/reject")
		return
	}
	if fromAgent(r) {
		writeFromAgent(w, r)
		return
	}
	var in HarnessGrantDecisionRequest
	if r.ContentLength > 0 {
		if err := decodeJSON(r, &in); err != nil {
			envelope.WriteAPIError(w, r, http.StatusBadRequest, "bad_request", "INVALID_JSON", "Invalid JSON body", nil)
			return
		}
	}
	g, err := c.Svc.RejectHarnessGrant(r.Context(), sessionID(r), in.Note)
	if err != nil {
		writeHarnessGrantError(w, r, err)
		return
	}
	envelope.WriteJSON(w, http.StatusOK, g)
}

func (c *HarnessGrantsController) markRunning(w http.ResponseWriter, r *http.Request) {
	if c.Svc == nil {
		apispec.NotImplemented(w, r, http.MethodPost, "/api/v1/sessions/{sessionId}/harness-grant/mark-running")
		return
	}
	g, err := c.Svc.MarkHarnessGrantRunning(r.Context(), sessionID(r))
	if err != nil {
		writeHarnessGrantError(w, r, err)
		return
	}
	envelope.WriteJSON(w, http.StatusOK, g)
}

func writeHarnessGrantError(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case stderrors.Is(err, store.ErrHarnessGrantNotFound):
		envelope.WriteAPIError(w, r, http.StatusNotFound, "not_found", "HARNESS_GRANT_NOT_FOUND", err.Error(), nil)
	case stderrors.Is(err, store.ErrHarnessGrantIncomplete):
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "HARNESS_GRANT_INCOMPLETE", err.Error(), nil)
	case stderrors.Is(err, store.ErrHarnessGrantScopeUnbounded):
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "HARNESS_GRANT_SCOPE_UNBOUNDED", err.Error(), nil)
	case stderrors.Is(err, store.ErrHarnessGrantInvalidTransition):
		envelope.WriteAPIError(w, r, http.StatusConflict, "conflict", "HARNESS_GRANT_INVALID_TRANSITION", err.Error(), nil)
	default:
		envelope.WriteAPIError(w, r, http.StatusInternalServerError, "internal", "HARNESS_GRANT_FAILED", err.Error(), nil)
	}
}

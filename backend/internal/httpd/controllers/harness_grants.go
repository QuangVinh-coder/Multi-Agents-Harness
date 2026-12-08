package controllers

import (
	"context"
	"encoding/json"
	stderrors "errors"
	"net/http"
	"sync/atomic"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/aoagents/agent-orchestrator/backend/internal/cdc"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/apispec"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/envelope"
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
	Svc       HarnessGrantService
	Events    HarnessEventPublisher
	CDCSource cdc.Source
	seq       atomic.Int64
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

type harnessGrantUpsertRequest struct {
	Scope     string `json:"scope"`
	Role      string `json:"role"`
	Model     string `json:"model"`
	OwnerOLID string `json:"ownerOlId"`
	Phase     string `json:"phase"`
}

type harnessGrantDecisionRequest struct {
	Note string `json:"note"`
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
	envelope.WriteJSON(w, http.StatusOK, map[string]any{"grants": grants})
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

func (c *HarnessGrantsController) upsert(w http.ResponseWriter, r *http.Request) {
	if c.Svc == nil {
		apispec.NotImplemented(w, r, http.MethodPut, "/api/v1/sessions/{sessionId}/harness-grant")
		return
	}
	if fromAgent(r) {
		writeFromAgent(w, r)
		return
	}
	var in harnessGrantUpsertRequest
	if err := decodeJSON(r, &in); err != nil {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "bad_request", "INVALID_JSON", "Invalid JSON body", nil)
		return
	}
	g, err := c.Svc.UpsertHarnessGrant(r.Context(), store.UpsertHarnessGrantInput{
		SessionID: sessionID(r),
		Scope:     in.Scope,
		Role:      in.Role,
		Model:     in.Model,
		OwnerOLID: in.OwnerOLID,
		Phase:     in.Phase,
	})
	if err != nil {
		writeHarnessGrantError(w, r, err)
		return
	}
	c.publishGrantEvent(r.Context(), "harness.grant_updated", g)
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
	var in harnessGrantDecisionRequest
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
	c.publishGrantEvent(r.Context(), "harness.grant_approved", g)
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
	var in harnessGrantDecisionRequest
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
	c.publishGrantEvent(r.Context(), "harness.grant_rejected", g)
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
	c.publishGrantEvent(r.Context(), "harness.grant_updated", g)
	envelope.WriteJSON(w, http.StatusOK, g)
}

func (c *HarnessGrantsController) publishGrantEvent(ctx context.Context, eventType string, g store.HarnessGrant) {
	if c.Events == nil {
		return
	}
	raw, err := json.Marshal(g)
	if err != nil {
		raw = []byte("{}")
	}
	var seq int64
	if c.CDCSource != nil {
		if latest, err := c.CDCSource.LatestSeq(ctx); err == nil && latest > 0 {
			seq = latest
		}
	}
	for {
		cur := c.seq.Load()
		next := cur + 1
		if seq >= next {
			next = seq + 1
		}
		if c.seq.CompareAndSwap(cur, next) {
			seq = next
			break
		}
	}
	c.Events.Publish(cdc.Event{
		Seq:       seq,
		SessionID: string(g.SessionID),
		Type:      cdc.EventType(eventType),
		Payload:   raw,
		CreatedAt: time.Now().UTC(),
	})
}

func writeHarnessGrantError(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case stderrors.Is(err, store.ErrHarnessGrantNotFound):
		envelope.WriteAPIError(w, r, http.StatusNotFound, "not_found", "HARNESS_GRANT_NOT_FOUND", err.Error(), nil)
	case stderrors.Is(err, store.ErrHarnessGrantIncomplete):
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "HARNESS_GRANT_INCOMPLETE", err.Error(), nil)
	case stderrors.Is(err, store.ErrHarnessGrantInvalidTransition):
		envelope.WriteAPIError(w, r, http.StatusConflict, "conflict", "HARNESS_GRANT_INVALID_TRANSITION", err.Error(), nil)
	default:
		envelope.WriteAPIError(w, r, http.StatusInternalServerError, "internal", "HARNESS_GRANT_FAILED", err.Error(), nil)
	}
}

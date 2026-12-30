package controllers

import (
	"context"
	stderrors "errors"
	"net/http"
	"strings"

	"github.com/aoagents/agent-orchestrator/backend/internal/access"
	"github.com/aoagents/agent-orchestrator/backend/internal/caller"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/apispec"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/envelope"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/requestscope"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

type harnessEscapeHatchCoordinator interface {
	ReportBlockedWithEvidence(ctx context.Context, in harnessloop.ReportBlockedWithEvidenceInput) (store.HarnessReviewSnapshot, error)
}

func (c *HarnessReviewController) reportBlocked(w http.ResponseWriter, r *http.Request) {
	if c.Coordinator == nil {
		apispec.NotImplemented(w, r, http.MethodPost, "/api/v1/sessions/{sessionId}/harness-review/report-blocked")
		return
	}
	ehCoord, ok := c.Coordinator.(harnessEscapeHatchCoordinator)
	if !ok {
		apispec.NotImplemented(w, r, http.MethodPost, "/api/v1/sessions/{sessionId}/harness-review/report-blocked")
		return
	}
	if requestscope.IsLAN(r.Context()) {
		envelope.WriteAPIError(w, r, http.StatusForbidden, "forbidden", "LAN_CONTROL_FORBIDDEN", "Harness escape-hatch reporting is loopback-only", nil)
		return
	}
	who := access.CallerFrom(r.Context())
	if who.Kind == access.CallerToken {
		envelope.WriteAPIError(w, r, http.StatusForbidden, "forbidden", "HARNESS_ESCAPE_HATCH_FORBIDDEN", "Agent bearer tokens cannot invoke escape-hatch reporting", nil)
		return
	}
	sid := sessionID(r)
	if c.Store != nil {
		sess, found, sErr := c.Store.GetSession(r.Context(), sid)
		if sErr != nil {
			writeHarnessReviewError(w, r, sErr)
			return
		}
		if !found {
			envelope.WriteAPIError(w, r, http.StatusNotFound, "not_found", "SESSION_NOT_FOUND", "session not found", nil)
			return
		}
		if callerSID := strings.TrimSpace(caller.From(r.Context())); callerSID != "" && callerSID != string(sid) {
			callerSess, callerOK, _ := c.Store.GetSession(r.Context(), domain.SessionID(callerSID))
			if !callerOK || callerSess.Kind != domain.KindOrchestrator || callerSess.ProjectID != sess.ProjectID {
				envelope.WriteAPIError(w, r, http.StatusForbidden, "forbidden", "HARNESS_ESCAPE_HATCH_FORBIDDEN",
					"Worker sessions may only report blocked status for their own session", nil)
				return
			}
		}
	}

	var in ReportHarnessBlockedRequest
	if err := decodeJSON(r, &in); err != nil {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "bad_request", "INVALID_JSON", "Invalid JSON body", nil)
		return
	}
	if !harnessloop.IsValidEscapeHatchCode(in.Code) {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "HARNESS_ESCAPE_HATCH_INVALID",
			"code must be ENV_BLOCKED, SPEC_AMBIGUOUS, or NEEDS_CLARIFICATION", nil)
		return
	}
	if strings.TrimSpace(in.Summary) == "" {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "HARNESS_ESCAPE_HATCH_INVALID", "summary is required", nil)
		return
	}
	actorRole := "OWNER"
	if fromAgent(r) {
		actorRole = "EXECUTOR"
	}
	snap, err := ehCoord.ReportBlockedWithEvidence(r.Context(), harnessloop.ReportBlockedWithEvidenceInput{
		SessionID: sid,
		RunID:     strings.TrimSpace(in.RunID),
		BatchID:   strings.TrimSpace(in.BatchID),
		NodeID:    strings.TrimSpace(in.NodeID),
		PhaseNo:   in.PhaseNo,
		ActorRole: actorRole,
		Report: harnessloop.EscapeHatchReport{
			Code:                strings.TrimSpace(in.Code),
			Summary:             strings.TrimSpace(in.Summary),
			AttemptedSteps:      in.AttemptedSteps,
			MissingPrerequisite: strings.TrimSpace(in.MissingPrerequisite),
			EvidencePaths:       in.EvidencePaths,
		},
	})
	if err != nil {
		if stderrors.Is(err, store.ErrHarnessStaleRun) {
			writeHarnessReviewError(w, r, err)
			return
		}
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "HARNESS_ESCAPE_HATCH_INVALID", err.Error(), nil)
		return
	}
	envelope.WriteJSON(w, http.StatusOK, c.snapshotDTOWithEvidence(r.Context(), snap))
}

func firstNonEmptyTrimmed(values ...string) string {
	for _, v := range values {
		if trimmed := strings.TrimSpace(v); trimmed != "" {
			return trimmed
		}
	}
	return ""
}

func isZeroTouchProjectOrchestrator(
	ctx context.Context,
	r *http.Request,
	sessionLookup interface {
		GetSession(ctx context.Context, id domain.SessionID) (domain.SessionRecord, bool, error)
	},
	projectID domain.ProjectID,
) bool {
	if r == nil || sessionLookup == nil || strings.TrimSpace(string(projectID)) == "" {
		return false
	}
	if requestscope.IsLAN(r.Context()) {
		return false
	}
	callerSessionID := strings.TrimSpace(caller.From(r.Context()))
	if callerSessionID == "" {
		callerSessionID = strings.TrimSpace(r.Header.Get(caller.Header))
	}
	if callerSessionID == "" {
		return false
	}
	callerSess, found, err := sessionLookup.GetSession(ctx, domain.SessionID(callerSessionID))
	if err != nil || !found || callerSess.IsTerminated {
		return false
	}
	if callerSess.Kind != domain.KindOrchestrator || callerSess.ProjectID != projectID {
		return false
	}
	policyReader, ok := sessionLookup.(interface {
		GetHarnessProjectPolicy(ctx context.Context, projectID domain.ProjectID) (store.HarnessProjectPolicy, error)
	})
	if !ok {
		return false
	}
	pol, err := policyReader.GetHarnessProjectPolicy(ctx, projectID)
	if err != nil {
		return false
	}
	return strings.EqualFold(pol.AutonomyMode, store.HarnessAutonomyZeroTouchDevLease)
}

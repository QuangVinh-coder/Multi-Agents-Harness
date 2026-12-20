package controllers

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/apispec"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/envelope"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/requestscope"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

func (c *HarnessStudioController) listProjectEvidence(w http.ResponseWriter, r *http.Request) {
	if c == nil || c.Store == nil {
		apispec.NotImplemented(w, r, http.MethodGet, "/api/v1/projects/{projectId}/harness-evidence")
		return
	}
	pid := studioProjectID(r)
	if pid == "" {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "INVALID_PROJECT_ID", "projectId is required", nil)
		return
	}
	sid := domain.SessionID(strings.TrimSpace(r.URL.Query().Get("sessionId")))
	verRev := strings.TrimSpace(r.URL.Query().Get("verifiedRevision"))
	limit, _ := strconv.Atoi(strings.TrimSpace(r.URL.Query().Get("limit")))
	if limit <= 0 {
		limit = 200
	}

	var (
		arts []store.HarnessEvidenceArtifact
		err  error
	)
	if sid != "" {
		arts, err = c.Store.ListHarnessEvidenceArtifactsForSession(r.Context(), sid, verRev)
	} else {
		arts, err = c.Store.ListHarnessEvidenceArtifactsForProject(r.Context(), pid, limit)
		if err == nil && verRev != "" {
			filtered := make([]store.HarnessEvidenceArtifact, 0, len(arts))
			for _, a := range arts {
				if a.VerifiedRevision == verRev {
					filtered = append(filtered, a)
				}
			}
			arts = filtered
		}
	}
	if err != nil {
		writeHarnessStudioError(w, r, err)
		return
	}
	if arts == nil {
		arts = []store.HarnessEvidenceArtifact{}
	}
	envelope.WriteJSON(w, http.StatusOK, ListHarnessEvidenceResponse{
		ProjectID: pid,
		SessionID: sid,
		Artifacts: arts,
	})
}

func (c *HarnessStudioController) listSessionEvidence(w http.ResponseWriter, r *http.Request) {
	if c == nil || c.Store == nil {
		apispec.NotImplemented(w, r, http.MethodGet, "/api/v1/sessions/{sessionId}/harness-evidence")
		return
	}
	sid := sessionID(r)
	verRev := strings.TrimSpace(r.URL.Query().Get("verifiedRevision"))
	runID := strings.TrimSpace(r.URL.Query().Get("runId"))

	var pid domain.ProjectID
	if sess, found, sErr := c.Store.GetSession(r.Context(), sid); sErr == nil && found {
		pid = sess.ProjectID
	}

	var (
		arts []store.HarnessEvidenceArtifact
		err  error
	)
	if runID != "" {
		arts, err = c.Store.ListHarnessEvidenceArtifactsForRun(r.Context(), sid, runID)
	} else {
		arts, err = c.Store.ListHarnessEvidenceArtifactsForSession(r.Context(), sid, verRev)
	}
	if err != nil {
		writeHarnessStudioError(w, r, err)
		return
	}
	if arts == nil {
		arts = []store.HarnessEvidenceArtifact{}
	}
	envelope.WriteJSON(w, http.StatusOK, ListHarnessEvidenceResponse{
		ProjectID: pid,
		SessionID: sid,
		Artifacts: arts,
	})
}

func (c *HarnessStudioController) registerSessionEvidence(w http.ResponseWriter, r *http.Request) {
	if c == nil || c.Store == nil {
		apispec.NotImplemented(w, r, http.MethodPost, "/api/v1/sessions/{sessionId}/harness-evidence")
		return
	}
	if requestscope.IsLAN(r.Context()) {
		envelope.WriteAPIError(w, r, http.StatusForbidden, "forbidden", "LAN_CONTROL_FORBIDDEN", "Evidence registration is loopback-only", nil)
		return
	}
	sid := sessionID(r)
	var in RegisterHarnessEvidenceRequest
	if err := decodeJSON(r, &in); err != nil {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "bad_request", "INVALID_JSON", "Invalid JSON body", nil)
		return
	}
	sess, found, sErr := c.Store.GetSession(r.Context(), sid)
	if sErr != nil {
		writeHarnessStudioError(w, r, sErr)
		return
	}
	if !found {
		envelope.WriteAPIError(w, r, http.StatusNotFound, "not_found", "SESSION_NOT_FOUND", "session not found", nil)
		return
	}

	filePath := strings.TrimSpace(in.FilePath)
	if filePath == "" {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "HARNESS_EVIDENCE_INVALID", "filePath is required", nil)
		return
	}
	resolvedPath := filePath
	if !filepath.IsAbs(resolvedPath) && strings.TrimSpace(sess.Metadata.WorkspacePath) != "" {
		resolvedPath = filepath.Join(sess.Metadata.WorkspacePath, filepath.FromSlash(filePath))
	}
	shaHex := strings.ToLower(strings.TrimSpace(in.SHA256))
	if data, readErr := os.ReadFile(resolvedPath); readErr == nil {
		if len(data) == 0 {
			envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "HARNESS_EVIDENCE_CORRUPT", "evidence artifact file is 0 bytes", nil)
			return
		}
		sum := sha256.Sum256(data)
		actualHex := hex.EncodeToString(sum[:])
		if shaHex != "" && !strings.EqualFold(shaHex, actualHex) {
			envelope.WriteAPIError(w, r, http.StatusConflict, "conflict", "HARNESS_EVIDENCE_SHA256_MISMATCH",
				fmt.Sprintf("provided sha256 %s does not match on-disk sha256 %s for %s", shaHex, actualHex, filePath), nil)
			return
		}
		shaHex = actualHex
	}

	runID := strings.TrimSpace(in.RunID)
	verifiedRev := strings.TrimSpace(in.VerifiedRevision)
	guildID := strings.TrimSpace(in.GuildID)
	if grant, gErr := c.Store.GetHarnessGrant(r.Context(), sid); gErr == nil && guildID == "" {
		guildID = strings.TrimSpace(grant.GuildID)
	}
	if snap, snapErr := c.Store.GetHarnessReviewSnapshot(r.Context(), sid); snapErr == nil {
		if runID == "" {
			runID = strings.TrimSpace(snap.State.ActiveRunID)
		}
		if runID == "" && len(snap.Rounds) > 0 {
			runID = strings.TrimSpace(snap.Rounds[len(snap.Rounds)-1].RunID)
		}
		if verifiedRev == "" {
			verifiedRev = strings.TrimSpace(snap.State.CurrentRevision)
		}
	}
	if verifiedRev == "" && strings.TrimSpace(sess.Metadata.WorkspacePath) != "" {
		pol, _ := c.Store.GetHarnessProjectPolicy(r.Context(), sess.ProjectID)
		if rev, _, revErr := harnessloop.ComputeWorktreeRevisionWithOptions(r.Context(), sess.Metadata.WorkspacePath, pol.IgnoreGlobs); revErr == nil {
			verifiedRev = rev
		}
	}
	if runID == "" {
		runID = "pre-review-" + string(sid)
	}

	art, err := c.Store.RegisterHarnessEvidenceArtifact(r.Context(), store.RegisterHarnessEvidenceArtifactInput{
		ID:               strings.TrimSpace(in.ID),
		ProjectID:        sess.ProjectID,
		SessionID:        sid,
		RunID:            runID,
		RoundID:          strings.TrimSpace(in.RoundID),
		ACID:             strings.TrimSpace(in.ACID),
		GuildID:          guildID,
		Kind:             strings.TrimSpace(in.Kind),
		FilePath:         filePath,
		SHA256:           shaHex,
		MimeType:         strings.TrimSpace(in.MimeType),
		Metrics:          in.Metrics,
		VerifiedRevision: verifiedRev,
	})
	if err != nil {
		writeHarnessStudioError(w, r, err)
		return
	}
	envelope.WriteJSON(w, http.StatusOK, RegisterHarnessEvidenceResponse{Artifact: art})
}

func (c *HarnessStudioController) listProjectLeases(w http.ResponseWriter, r *http.Request) {
	if c == nil || c.Store == nil {
		apispec.NotImplemented(w, r, http.MethodGet, "/api/v1/projects/{projectId}/harness-leases")
		return
	}
	pid := studioProjectID(r)
	if pid == "" {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "INVALID_PROJECT_ID", "projectId is required", nil)
		return
	}
	_, _ = c.Store.ReapExpiredHarnessResourceLeases(r.Context(), time.Now().UTC())
	leases, err := c.Store.ListHarnessResourceLeases(r.Context(), pid)
	if err != nil {
		writeHarnessStudioError(w, r, err)
		return
	}
	if leases == nil {
		leases = []store.HarnessResourceLease{}
	}
	envelope.WriteJSON(w, http.StatusOK, ListHarnessResourceLeasesResponse{
		ProjectID: pid,
		Leases:    leases,
	})
}

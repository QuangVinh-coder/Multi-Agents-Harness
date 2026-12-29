package controllers

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/access"
	"github.com/aoagents/agent-orchestrator/backend/internal/caller"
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

// registerSessionEvidence validates an on-disk verification artifact, derives its trusted
// producer from the caller identity, and stamps it against the live code revision.
// WARNING: Stamp the code revision independently of the evidence file being registered.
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

	// Hinge 3: Server-derived evidence producer enforcement.
	// - ANY HTTP caller supplying producer="harness_runner" is rejected with 403.
	// - ONLY authenticated QA_VERIFIER or RED_TEAM scoped tokens bound to this session
	//   may register producer="independent_qa".
	// - SPEC_QA and all other reviewer tokens remain strictly forbidden.
	// - All other valid loopback callers (worker, orchestrator, Owner) are stamped "executor".
	who := access.CallerFrom(r.Context())
	serverProducer := store.HarnessEvidenceProducerExecutor
	isIndependentQA := false
	if who.Grant != nil && who.Grant.Harness != nil {
		role := who.Grant.Harness.EffectiveRole()
		if role != access.HarnessRoleQAVerifier && role != access.HarnessRoleRedTeam {
			envelope.WriteAPIError(w, r, http.StatusForbidden, "forbidden", "HARNESS_EVIDENCE_REVIEWER_FORBIDDEN",
				"This read-only Harness reviewer token cannot register evidence artifacts", nil)
			return
		}
		if who.Grant.Harness.SessionID == "" || who.Grant.Harness.SessionID != string(sid) ||
			who.Grant.Harness.RunID == "" || who.Grant.Harness.Revision == "" {
			envelope.WriteAPIError(w, r, http.StatusForbidden, "forbidden", "HARNESS_EVIDENCE_REVIEWER_FORBIDDEN",
				"QA/Red-Team token scope does not match target session", nil)
			return
		}
		if reqRun := strings.TrimSpace(in.RunID); reqRun != "" && reqRun != who.Grant.Harness.RunID {
			envelope.WriteAPIError(w, r, http.StatusForbidden, "forbidden", "HARNESS_EVIDENCE_REVIEWER_FORBIDDEN",
				"QA/Red-Team token runId does not match request runId", nil)
			return
		}
		if reqRev := strings.TrimSpace(in.VerifiedRevision); reqRev != "" && reqRev != who.Grant.Harness.Revision {
			envelope.WriteAPIError(w, r, http.StatusForbidden, "forbidden", "HARNESS_EVIDENCE_REVIEWER_FORBIDDEN",
				"QA/Red-Team token revision does not match verifiedRevision", nil)
			return
		}
		serverProducer = store.HarnessEvidenceProducerIndependentQA
		isIndependentQA = true
	} else if who.Kind == access.CallerToken {
		envelope.WriteAPIError(w, r, http.StatusForbidden, "forbidden", "HARNESS_EVIDENCE_REVIEWER_FORBIDDEN",
			"General agent bearer tokens cannot register evidence artifacts", nil)
		return
	}

	if reqProducer := strings.ToLower(strings.TrimSpace(in.Producer)); reqProducer != "" {
		if reqProducer == store.HarnessEvidenceProducerHarnessRunner || reqProducer != serverProducer {
			envelope.WriteAPIError(w, r, http.StatusForbidden, "forbidden", "EVIDENCE_PRODUCER_SPOOF_FORBIDDEN",
				fmt.Sprintf("client-supplied evidence producer %q is forbidden for caller (server derives %q)", reqProducer, serverProducer), nil)
			return
		}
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
	if !isIndependentQA {
		if callerSID := strings.TrimSpace(caller.From(r.Context())); callerSID != "" && callerSID != string(sid) {
			callerSess, callerOK, _ := c.Store.GetSession(r.Context(), domain.SessionID(callerSID))
			if !callerOK || callerSess.Kind != domain.KindOrchestrator || callerSess.ProjectID != sess.ProjectID {
				envelope.WriteAPIError(w, r, http.StatusForbidden, "forbidden", "HARNESS_EVIDENCE_SESSION_MISMATCH",
					"Agent callers may only register evidence artifacts for their own session (or project orchestrator)", nil)
				return
			}
		}
	}

	filePath := strings.TrimSpace(in.FilePath)
	if filePath == "" {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "HARNESS_EVIDENCE_INVALID", "filePath is required", nil)
		return
	}
	allowedRoots := c.resolveEvidenceAllowedRoots(r, sess)
	if isIndependentQA {
		allowedRoots = c.appendIndependentQAEvidenceRoots(allowedRoots, sid)
	}
	if len(allowedRoots) == 0 {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "HARNESS_EVIDENCE_WORKSPACE_UNKNOWN", "session workspace path is required to verify evidence artifacts on disk", nil)
		return
	}
	resolvedPath, pathErr := resolveConfinedEvidencePath(filePath, allowedRoots)
	if pathErr != nil {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "HARNESS_EVIDENCE_PATH_OUTSIDE_WORKSPACE", pathErr.Error(), nil)
		return
	}
	shaHex := strings.ToLower(strings.TrimSpace(in.SHA256))
	info, statErr := os.Stat(resolvedPath)
	if statErr != nil || info.IsDir() {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "HARNESS_EVIDENCE_FILE_NOT_FOUND",
			fmt.Sprintf("evidence artifact file %q does not exist on disk", filePath), nil)
		return
	}
	data, readErr := os.ReadFile(resolvedPath)
	if readErr != nil {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "HARNESS_EVIDENCE_UNREADABLE",
			fmt.Sprintf("evidence artifact file %q cannot be read: %v", filePath, readErr), nil)
		return
	}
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

	runID := strings.TrimSpace(in.RunID)
	verifiedRev := strings.TrimSpace(in.VerifiedRevision)
	guildID := strings.TrimSpace(in.GuildID)
	if grant, gErr := c.Store.GetHarnessGrant(r.Context(), sid); gErr == nil {
		if guildID == "" {
			guildID = strings.TrimSpace(grant.GuildID)
		}
	}
	var snapRevision string
	if snap, snapErr := c.Store.GetHarnessReviewSnapshot(r.Context(), sid); snapErr == nil {
		if runID == "" {
			runID = strings.TrimSpace(snap.State.ActiveRunID)
		}
		if runID == "" && len(snap.Rounds) > 0 {
			runID = strings.TrimSpace(snap.Rounds[len(snap.Rounds)-1].RunID)
		}
		snapRevision = strings.TrimSpace(snap.State.CurrentRevision)
	}
	if verifiedRev == "" {
		pol, _ := c.Store.GetHarnessProjectPolicy(r.Context(), sess.ProjectID)
		revWorktree, isProjectFolder := c.folderOfEvidence(r.Context(), sess, resolvedPath)
		if revWorktree != "" {
			ignoreGlobs := effectiveEvidenceIgnoreGlobs(revWorktree, pol, isProjectFolder)
			if rev, _, revErr := harnessloop.ComputeWorktreeRevisionWithOptions(r.Context(), revWorktree, ignoreGlobs); revErr == nil && strings.TrimSpace(rev) != "" {
				verifiedRev = strings.TrimSpace(rev)
			}
		}
		if verifiedRev == "" {
			verifiedRev = snapRevision
		}
	}
	if isIndependentQA && who.Grant != nil && who.Grant.Harness != nil {
		if runID == "" {
			runID = strings.TrimSpace(who.Grant.Harness.RunID)
		}
		if verifiedRev == "" {
			verifiedRev = strings.TrimSpace(who.Grant.Harness.Revision)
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
		Producer:         serverProducer,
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

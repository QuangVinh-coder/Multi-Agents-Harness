package controllers

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"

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

func (c *HarnessStudioController) registerSessionEvidence(w http.ResponseWriter, r *http.Request) {
	if c == nil || c.Store == nil {
		apispec.NotImplemented(w, r, http.MethodPost, "/api/v1/sessions/{sessionId}/harness-evidence")
		return
	}
	if requestscope.IsLAN(r.Context()) {
		envelope.WriteAPIError(w, r, http.StatusForbidden, "forbidden", "LAN_CONTROL_FORBIDDEN", "Evidence registration is loopback-only", nil)
		return
	}
	if who := access.CallerFrom(r.Context()); who.Grant != nil && who.Grant.Harness != nil {
		envelope.WriteAPIError(w, r, http.StatusForbidden, "forbidden", "HARNESS_EVIDENCE_REVIEWER_FORBIDDEN", "Read-only Harness reviewer tokens cannot register evidence artifacts", nil)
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
	if callerSID := strings.TrimSpace(caller.From(r.Context())); callerSID != "" && callerSID != string(sid) {
		callerSess, callerOK, _ := c.Store.GetSession(r.Context(), domain.SessionID(callerSID))
		if !callerOK || callerSess.Kind != domain.KindOrchestrator || callerSess.ProjectID != sess.ProjectID {
			envelope.WriteAPIError(w, r, http.StatusForbidden, "forbidden", "HARNESS_EVIDENCE_SESSION_MISMATCH",
				"Agent callers may only register evidence artifacts for their own session (or project orchestrator)", nil)
			return
		}
	}

	filePath := strings.TrimSpace(in.FilePath)
	if filePath == "" {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "HARNESS_EVIDENCE_INVALID", "filePath is required", nil)
		return
	}
	allowedRoots := c.resolveEvidenceAllowedRoots(r, sess)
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
	var grantWorkspaceMode string
	if grant, gErr := c.Store.GetHarnessGrant(r.Context(), sid); gErr == nil {
		if guildID == "" {
			guildID = strings.TrimSpace(grant.GuildID)
		}
		grantWorkspaceMode = strings.TrimSpace(grant.WorkspaceMode)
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
		workspaceMode := firstNonEmptyTrimmed(grantWorkspaceMode, pol.WorkspaceMode, store.HarnessWorkspaceModeWorktree)
		revWorktree := c.resolveEvidenceRevisionWorkspace(r.Context(), sess, workspaceMode)
		if revWorktree != "" {
			ignoreGlobs := effectiveEvidenceIgnoreGlobs(pol, workspaceMode)
			if rev, _, revErr := harnessloop.ComputeWorktreeRevisionWithOptions(r.Context(), revWorktree, ignoreGlobs); revErr == nil && strings.TrimSpace(rev) != "" {
				verifiedRev = strings.TrimSpace(rev)
			}
		}
		if verifiedRev == "" {
			verifiedRev = snapRevision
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

func (c *HarnessStudioController) getProjectEvidenceRaw(w http.ResponseWriter, r *http.Request) {
	if c == nil || c.Store == nil {
		apispec.NotImplemented(w, r, http.MethodGet, "/api/v1/projects/{projectId}/harness-evidence/{evidenceId}/raw")
		return
	}
	pid := studioProjectID(r)
	if pid == "" {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "INVALID_PROJECT_ID", "projectId is required", nil)
		return
	}
	evidenceID := strings.TrimSpace(chi.URLParam(r, "evidenceId"))
	c.serveRawEvidenceArtifact(w, r, pid, "", evidenceID)
}

func (c *HarnessStudioController) getSessionEvidenceRaw(w http.ResponseWriter, r *http.Request) {
	if c == nil || c.Store == nil {
		apispec.NotImplemented(w, r, http.MethodGet, "/api/v1/sessions/{sessionId}/harness-evidence/{evidenceId}/raw")
		return
	}
	sid := sessionID(r)
	if sid == "" {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "INVALID_SESSION_ID", "sessionId is required", nil)
		return
	}
	evidenceID := strings.TrimSpace(chi.URLParam(r, "evidenceId"))
	c.serveRawEvidenceArtifact(w, r, "", sid, evidenceID)
}

func (c *HarnessStudioController) serveRawEvidenceArtifact(
	w http.ResponseWriter,
	r *http.Request,
	expectedProjectID domain.ProjectID,
	expectedSessionID domain.SessionID,
	evidenceID string,
) {
	if requestscope.IsLAN(r.Context()) {
		envelope.WriteAPIError(w, r, http.StatusForbidden, "forbidden", "LAN_CONTROL_FORBIDDEN", "Raw evidence file access is loopback-only", nil)
		return
	}
	if evidenceID == "" {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "INVALID_EVIDENCE_ID", "evidenceId is required", nil)
		return
	}
	art, err := c.Store.GetHarnessEvidenceArtifact(r.Context(), evidenceID)
	if err != nil {
		writeHarnessStudioError(w, r, err)
		return
	}
	if expectedProjectID != "" && art.ProjectID != expectedProjectID {
		writeHarnessStudioError(w, r, store.ErrHarnessEvidenceNotFound)
		return
	}
	if expectedSessionID != "" && art.SessionID != expectedSessionID {
		writeHarnessStudioError(w, r, store.ErrHarnessEvidenceNotFound)
		return
	}

	var sess domain.SessionRecord
	sess.ProjectID = art.ProjectID
	if art.SessionID != "" {
		if loaded, found, sErr := c.Store.GetSession(r.Context(), art.SessionID); sErr == nil && found {
			sess = loaded
			if sess.ProjectID == "" {
				sess.ProjectID = art.ProjectID
			}
		}
	}
	allowedRoots := c.resolveEvidenceRawAllowedRoots(r, sess)
	if len(allowedRoots) == 0 {
		envelope.WriteAPIError(w, r, http.StatusNotFound, "not_found", "HARNESS_EVIDENCE_FILE_NOT_FOUND", "no allowed root available for evidence artifact", nil)
		return
	}
	resolvedPath, pathErr := resolveConfinedEvidencePath(art.FilePath, allowedRoots)
	if pathErr != nil {
		envelope.WriteAPIError(w, r, http.StatusForbidden, "forbidden", "HARNESS_EVIDENCE_PATH_OUTSIDE_WORKSPACE", pathErr.Error(), nil)
		return
	}
	realPath, symErr := verifyConfinedEvidenceRealPath(resolvedPath, allowedRoots)
	if symErr != nil {
		if os.IsNotExist(symErr) {
			envelope.WriteAPIError(w, r, http.StatusNotFound, "not_found", "HARNESS_EVIDENCE_FILE_NOT_FOUND", "evidence artifact file does not exist on disk", nil)
			return
		}
		envelope.WriteAPIError(w, r, http.StatusForbidden, "forbidden", "HARNESS_EVIDENCE_PATH_OUTSIDE_WORKSPACE", symErr.Error(), nil)
		return
	}
	info, statErr := os.Stat(realPath)
	if statErr != nil || info.IsDir() {
		envelope.WriteAPIError(w, r, http.StatusNotFound, "not_found", "HARNESS_EVIDENCE_FILE_NOT_FOUND", "evidence artifact file does not exist on disk", nil)
		return
	}
	file, openErr := os.Open(realPath)
	if openErr != nil {
		envelope.WriteAPIError(w, r, http.StatusNotFound, "not_found", "HARNESS_EVIDENCE_FILE_NOT_FOUND", "evidence artifact file cannot be opened", nil)
		return
	}
	defer func() { _ = file.Close() }()

	contentType := detectEvidenceContentType(realPath, art.MimeType, file)
	if _, seekErr := file.Seek(0, io.SeekStart); seekErr != nil {
		envelope.WriteAPIError(w, r, http.StatusInternalServerError, "internal", "HARNESS_EVIDENCE_UNREADABLE", "failed to read evidence artifact", nil)
		return
	}

	w.Header().Set("Content-Type", contentType)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "private, no-cache")
	if strings.HasPrefix(strings.ToLower(contentType), "image/svg+xml") {
		w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
	}
	http.ServeContent(w, r, filepath.Base(realPath), info.ModTime(), file)
}

func (c *HarnessStudioController) resolveEvidenceRawAllowedRoots(r *http.Request, sess domain.SessionRecord) []string {
	roots := c.resolveEvidenceAllowedRoots(r, sess)
	addUniqueRoot := func(raw string) {
		trimmed := strings.TrimSpace(raw)
		if trimmed == "" {
			return
		}
		abs, err := filepath.Abs(trimmed)
		if err != nil {
			return
		}
		clean := filepath.Clean(abs)
		for _, existing := range roots {
			if strings.EqualFold(existing, clean) {
				return
			}
		}
		roots = append(roots, clean)
	}
	if strings.TrimSpace(c.DataDir) != "" {
		addUniqueRoot(filepath.Join(c.DataDir, "studio-redteam-pocs"))
	}
	if envDataDir := strings.TrimSpace(os.Getenv("AO_DATA_DIR")); envDataDir != "" {
		addUniqueRoot(filepath.Join(envDataDir, "studio-redteam-pocs"))
	}
	if wd, err := os.Getwd(); err == nil && strings.TrimSpace(wd) != "" {
		pocCandidate := filepath.Join(wd, "studio-redteam-pocs")
		if st, stErr := os.Stat(pocCandidate); stErr == nil && st.IsDir() {
			addUniqueRoot(pocCandidate)
		}
	}
	if home, err := os.UserHomeDir(); err == nil && strings.TrimSpace(home) != "" {
		addUniqueRoot(filepath.Join(home, ".ao", "studio-redteam-pocs"))
	}
	return roots
}

func verifyConfinedEvidenceRealPath(candidate string, allowedRoots []string) (string, error) {
	realTarget, err := filepath.EvalSymlinks(candidate)
	if err != nil {
		return "", err
	}
	realTarget = filepath.Clean(realTarget)
	isWithin := func(target, root string) bool {
		rel, relErr := filepath.Rel(root, target)
		if relErr != nil {
			return false
		}
		slash := filepath.ToSlash(filepath.Clean(rel))
		return slash != "." && slash != ".." && !strings.HasPrefix(slash, "../")
	}
	for _, root := range allowedRoots {
		realRoot := filepath.Clean(root)
		if evalRoot, rErr := filepath.EvalSymlinks(root); rErr == nil {
			realRoot = filepath.Clean(evalRoot)
		}
		if isWithin(realTarget, realRoot) {
			return realTarget, nil
		}
	}
	return "", fmt.Errorf("evidence artifact path %q escapes allowed workspace roots", candidate)
}

func detectEvidenceContentType(filePath, storedMime string, file io.Reader) string {
	switch strings.ToLower(filepath.Ext(filePath)) {
	case ".png":
		return "image/png"
	case ".jpg", ".jpeg":
		return "image/jpeg"
	case ".webp":
		return "image/webp"
	case ".gif":
		return "image/gif"
	case ".bmp":
		return "image/bmp"
	case ".svg":
		return "image/svg+xml"
	case ".mp4":
		return "video/mp4"
	case ".webm":
		return "video/webm"
	case ".wav":
		return "audio/wav"
	case ".mp3":
		return "audio/mpeg"
	case ".ogg":
		return "audio/ogg"
	case ".json":
		return "application/json; charset=utf-8"
	case ".txt", ".log", ".md", ".csv":
		return "text/plain; charset=utf-8"
	}
	if trimmed := strings.TrimSpace(storedMime); trimmed != "" {
		return trimmed
	}
	var head [512]byte
	n, _ := io.ReadFull(file, head[:])
	if n > 0 {
		return http.DetectContentType(head[:n])
	}
	return "application/octet-stream"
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

func effectiveEvidenceIgnoreGlobs(pol store.HarnessProjectPolicy, workspaceMode string) []string {
	globs := append([]string(nil), pol.IgnoreGlobs...)
	if strings.EqualFold(strings.TrimSpace(pol.VerificationProfile), store.HarnessVerificationProfileUnity3DStudio) && len(globs) == 0 {
		defIgnore, _, _ := store.Unity3DStudioProfileDefaults()
		globs = append(globs, defIgnore...)
	}
	if strings.EqualFold(strings.TrimSpace(workspaceMode), store.HarnessWorkspaceModeInPlaceBranchLease) {
		if !harnessloop.MatchesAnyIgnoreGlob(harnessloop.HarnessLeaseRelPath, globs) {
			globs = append(globs, "Library/AntigravityBridgeV2/**")
		}
	}
	return globs
}

func (c *HarnessStudioController) resolveEvidenceProjectPath(ctx context.Context, projectID domain.ProjectID) string {
	if projectID == "" {
		return ""
	}
	if c.Projects != nil {
		if proj, err := c.Projects.Get(ctx, projectID); err == nil && proj.Project != nil {
			if trimmed := strings.TrimSpace(proj.Project.Path); trimmed != "" {
				return trimmed
			}
		}
	}
	if projReader, ok := c.Store.(interface {
		GetProject(ctx context.Context, id string) (domain.ProjectRecord, bool, error)
	}); ok {
		if proj, found, err := projReader.GetProject(ctx, string(projectID)); err == nil && found {
			if trimmed := strings.TrimSpace(proj.Path); trimmed != "" {
				return trimmed
			}
		}
	}
	return ""
}

func (c *HarnessStudioController) resolveEvidenceRevisionWorkspace(ctx context.Context, sess domain.SessionRecord, workspaceMode string) string {
	projPath := c.resolveEvidenceProjectPath(ctx, sess.ProjectID)
	sessPath := strings.TrimSpace(sess.Metadata.WorkspacePath)
	if strings.EqualFold(strings.TrimSpace(workspaceMode), store.HarnessWorkspaceModeInPlaceBranchLease) && projPath != "" {
		return projPath
	}
	if sessPath != "" {
		return sessPath
	}
	return projPath
}

func (c *HarnessStudioController) resolveEvidenceAllowedRoots(r *http.Request, sess domain.SessionRecord) []string {
	var roots []string
	addRoot := func(raw string) {
		trimmed := strings.TrimSpace(raw)
		if trimmed == "" {
			return
		}
		abs, err := filepath.Abs(trimmed)
		if err != nil {
			return
		}
		clean := filepath.Clean(abs)
		for _, existing := range roots {
			if strings.EqualFold(existing, clean) {
				return
			}
		}
		roots = append(roots, clean)
	}
	addRoot(sess.Metadata.WorkspacePath)
	if c.Projects != nil && sess.ProjectID != "" {
		if proj, err := c.Projects.Get(r.Context(), sess.ProjectID); err == nil && proj.Project != nil {
			addRoot(proj.Project.Path)
		}
	}
	if projReader, ok := c.Store.(interface {
		GetProject(ctx context.Context, id string) (domain.ProjectRecord, bool, error)
	}); ok && sess.ProjectID != "" {
		if proj, found, err := projReader.GetProject(r.Context(), string(sess.ProjectID)); err == nil && found {
			addRoot(proj.Path)
		}
	}
	return roots
}

func resolveConfinedEvidencePath(rawPath string, allowedRoots []string) (string, error) {
	cleaned := strings.TrimSpace(rawPath)
	if cleaned == "" {
		return "", fmt.Errorf("filePath is required")
	}
	isWithin := func(candidate, root string) bool {
		rel, err := filepath.Rel(root, candidate)
		if err != nil {
			return false
		}
		slash := filepath.ToSlash(filepath.Clean(rel))
		return slash != "." && slash != ".." && !strings.HasPrefix(slash, "../")
	}
	if filepath.IsAbs(cleaned) {
		absTarget, err := filepath.Abs(cleaned)
		if err != nil {
			return "", fmt.Errorf("invalid evidence path %q", rawPath)
		}
		absTarget = filepath.Clean(absTarget)
		for _, root := range allowedRoots {
			if isWithin(absTarget, root) {
				return absTarget, nil
			}
		}
		return "", fmt.Errorf("evidence artifact path %q escapes the session workspace", rawPath)
	}
	for _, root := range allowedRoots {
		candidate := filepath.Clean(filepath.Join(root, filepath.FromSlash(cleaned)))
		if !isWithin(candidate, root) {
			continue
		}
		if _, err := os.Stat(candidate); err == nil {
			return candidate, nil
		}
	}
	firstCandidate := filepath.Clean(filepath.Join(allowedRoots[0], filepath.FromSlash(cleaned)))
	if !isWithin(firstCandidate, allowedRoots[0]) {
		return "", fmt.Errorf("evidence artifact path %q escapes the session workspace", rawPath)
	}
	return firstCandidate, nil
}

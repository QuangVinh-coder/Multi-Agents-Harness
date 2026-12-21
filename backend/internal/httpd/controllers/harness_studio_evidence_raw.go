package controllers

import (
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"github.com/go-chi/chi/v5"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/apispec"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/envelope"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/requestscope"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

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
		addUniqueRoot(filepath.Join(c.DataDir, "harness-runner-evidence"))
		addUniqueRoot(filepath.Join(c.DataDir, "qa-evidence"))
	}
	if envDataDir := strings.TrimSpace(os.Getenv("AO_DATA_DIR")); envDataDir != "" {
		addUniqueRoot(filepath.Join(envDataDir, "studio-redteam-pocs"))
		addUniqueRoot(filepath.Join(envDataDir, "harness-runner-evidence"))
		addUniqueRoot(filepath.Join(envDataDir, "qa-evidence"))
	}
	if wd, err := os.Getwd(); err == nil && strings.TrimSpace(wd) != "" {
		pocCandidate := filepath.Join(wd, "studio-redteam-pocs")
		if st, stErr := os.Stat(pocCandidate); stErr == nil && st.IsDir() {
			addUniqueRoot(pocCandidate)
		}
	}
	if home, err := os.UserHomeDir(); err == nil && strings.TrimSpace(home) != "" {
		addUniqueRoot(filepath.Join(home, ".ao", "studio-redteam-pocs"))
		addUniqueRoot(filepath.Join(home, ".ao", "harness-runner-evidence"))
		addUniqueRoot(filepath.Join(home, ".ao", "qa-evidence"))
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

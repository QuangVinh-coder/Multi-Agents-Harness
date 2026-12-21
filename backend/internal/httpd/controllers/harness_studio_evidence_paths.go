package controllers

import (
	"context"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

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

func (c *HarnessStudioController) appendIndependentQAEvidenceRoots(roots []string, sid domain.SessionID) []string {
	add := func(raw string) {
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
	for _, base := range []string{strings.TrimSpace(c.DataDir), strings.TrimSpace(os.Getenv("AO_DATA_DIR"))} {
		if base == "" {
			continue
		}
		add(filepath.Join(base, "qa-evidence", string(sid)))
		add(filepath.Join(base, "qa-evidence"))
		add(filepath.Join(base, "studio-redteam-pocs"))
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

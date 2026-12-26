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
	"github.com/aoagents/agent-orchestrator/backend/internal/workplace"
)

// effectiveEvidenceIgnoreGlobs returns the files that do not count for the revision of a folder. The app itself writes the
// lease file into the project folder, so there it is one of them.
func effectiveEvidenceIgnoreGlobs(policy store.HarnessProjectPolicy, isProjectFolder bool) []string {
	globs := append([]string(nil), policy.IgnoreGlobs...)
	if strings.EqualFold(strings.TrimSpace(policy.VerificationProfile), store.HarnessVerificationProfileUnity3DStudio) && len(globs) == 0 {
		defIgnore, _, _ := store.Unity3DStudioProfileDefaults()
		globs = append(globs, defIgnore...)
	}
	if isProjectFolder {
		if !harnessloop.MatchesAnyIgnoreGlob(harnessloop.HarnessLeaseRelPath, globs) {
			globs = append(globs, "Library/AntigravityBridgeV2/**")
		}
	}
	return globs
}

func (controller *HarnessStudioController) resolveEvidenceProjectPath(ctx context.Context, projectID domain.ProjectID) string {
	if projectID == "" {
		return ""
	}
	if controller.Projects != nil {
		if proj, err := controller.Projects.Get(ctx, projectID); err == nil && proj.Project != nil {
			if trimmed := strings.TrimSpace(proj.Project.Path); trimmed != "" {
				return trimmed
			}
		}
	}
	if projReader, ok := controller.Store.(interface {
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

// folderOfEvidence returns the folder whose state a piece of evidence proves, and whether that is the project folder: the one
// in which the file lies. A file outside both, in the evidence folder of the session, speaks for the folder of the session.
func (controller *HarnessStudioController) folderOfEvidence(
	requestContext context.Context, session domain.SessionRecord, evidenceFile string,
) (folder string, isProjectFolder bool) {
	projectFolder := controller.resolveEvidenceProjectPath(requestContext, session.ProjectID)
	folder = strings.TrimSpace(session.Metadata.WorkspacePath)
	if projectFolder == "" {
		return folder, false
	}
	liesOnlyInProject := !isFileBelow(evidenceFile, folder) && isFileBelow(evidenceFile, projectFolder)
	if folder == "" || liesOnlyInProject {
		return projectFolder, true
	}
	return folder, workplace.SameFolder(folder, projectFolder)
}

func isFileBelow(file, folder string) bool {
	if folder == "" {
		return false
	}
	relative, relativeError := filepath.Rel(folder, file)
	return relativeError == nil && filepath.IsLocal(relative)
}

func (controller *HarnessStudioController) resolveEvidenceAllowedRoots(r *http.Request, sess domain.SessionRecord) []string {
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
	if controller.Projects != nil && sess.ProjectID != "" {
		if proj, err := controller.Projects.Get(r.Context(), sess.ProjectID); err == nil && proj.Project != nil {
			addRoot(proj.Project.Path)
		}
	}
	if projReader, ok := controller.Store.(interface {
		GetProject(ctx context.Context, id string) (domain.ProjectRecord, bool, error)
	}); ok && sess.ProjectID != "" {
		if proj, found, err := projReader.GetProject(r.Context(), string(sess.ProjectID)); err == nil && found {
			addRoot(proj.Path)
		}
	}
	return roots
}

func (controller *HarnessStudioController) appendIndependentQAEvidenceRoots(roots []string, sid domain.SessionID) []string {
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
	for _, base := range []string{strings.TrimSpace(controller.DataDir), strings.TrimSpace(os.Getenv("AO_DATA_DIR"))} {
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

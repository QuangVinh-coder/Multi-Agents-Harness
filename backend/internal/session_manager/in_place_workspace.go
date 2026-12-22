package sessionmanager

import (
	"context"
	"os"
	"path/filepath"
	"strings"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
	aoprocess "github.com/aoagents/agent-orchestrator/backend/internal/process"
)

// SetInPlacePolicyChecker late-binds a lookup reporting whether projectID uses
// IN_PLACE_BRANCH_LEASE so retried Orchestrator starts preserve in-place mode.
func (m *Manager) SetInPlacePolicyChecker(check func(ctx context.Context, projectID domain.ProjectID) bool) {
	m.inPlacePolicyChecker = check
}

func sameCanonicalPath(a, b string) bool {
	ta, tb := strings.TrimSpace(a), strings.TrimSpace(b)
	if ta == "" || tb == "" {
		return false
	}
	return strings.EqualFold(canonicalComparePath(ta), canonicalComparePath(tb))
}

func canonicalComparePath(raw string) string {
	cleaned := filepath.Clean(raw)
	if abs, err := filepath.Abs(cleaned); err == nil {
		cleaned = filepath.Clean(abs)
	}
	if resolved, err := filepath.EvalSymlinks(cleaned); err == nil && strings.TrimSpace(resolved) != "" {
		return filepath.Clean(resolved)
	}
	return cleaned
}

func (m *Manager) isPrimaryProjectWorkspace(ctx context.Context, projectID domain.ProjectID, wsPath string) bool {
	trimmedWS := strings.TrimSpace(wsPath)
	if m == nil || m.store == nil || projectID == "" || trimmedWS == "" {
		return false
	}
	proj, found, err := m.store.GetProject(ctx, string(projectID))
	if err != nil || !found || strings.TrimSpace(proj.Path) == "" {
		return false
	}
	return sameCanonicalPath(trimmedWS, proj.Path)
}

func (m *Manager) shouldRetryInPlace(ctx context.Context, project domain.ProjectRecord, rec domain.SessionRecord) bool {
	if m.isPrimaryProjectWorkspace(ctx, rec.ProjectID, rec.Metadata.WorkspacePath) {
		return true
	}
	return rec.Kind == domain.KindOrchestrator &&
		project.Kind.WithDefault() == domain.ProjectKindSingleRepo &&
		strings.TrimSpace(project.Path) != "" &&
		m.inPlacePolicyChecker != nil &&
		m.inPlacePolicyChecker(ctx, rec.ProjectID)
}

// resolvePrimaryWorkspaceBranch reads the live checked-out Git branch in an
// in-place workspace, keeping "HEAD" on detached HEAD instead of synthetic names.
func (m *Manager) resolvePrimaryWorkspaceBranch(ctx context.Context, workspacePath, fallback string) string {
	cleanPath := filepath.Clean(strings.TrimSpace(workspacePath))
	if cleanPath == "" {
		return fallback
	}
	out, err := aoprocess.CommandContext(ctx, "git", "-C", cleanPath, "rev-parse", "--abbrev-ref", "HEAD").Output()
	if err != nil {
		return fallback
	}
	if resolved := strings.TrimSpace(string(out)); resolved != "" {
		return resolved
	}
	return fallback
}

func (m *Manager) restorePrimaryProjectWorkspace(ctx context.Context, rec domain.SessionRecord) (ports.WorkspaceInfo, error) {
	cleanPath := filepath.Clean(strings.TrimSpace(rec.Metadata.WorkspacePath))
	if cleanPath == "" {
		return ports.WorkspaceInfo{}, errors.New("restore primary workspace: empty path")
	}
	if _, err := os.Stat(cleanPath); err != nil {
		return ports.WorkspaceInfo{}, errors.Errorf("restore primary workspace %s: %w", cleanPath, err)
	}
	return ports.WorkspaceInfo{
		ProjectID: rec.ProjectID,
		SessionID: rec.ID,
		Path:      cleanPath,
		RepoPath:  cleanPath,
		Branch:    m.resolvePrimaryWorkspaceBranch(ctx, cleanPath, rec.Metadata.Branch),
	}, nil
}

// addWorkspaceExclude writes ignore patterns to git info/exclude without hitting
// gitworktree's managed-root guard when the session runs directly in project.Path.
func (m *Manager) addWorkspaceExclude(ctx context.Context, projectID domain.ProjectID, ws ports.WorkspaceInfo, patterns ...string) error {
	if len(patterns) == 0 {
		return nil
	}
	if !m.isPrimaryProjectWorkspace(ctx, projectID, ws.Path) {
		return m.workspace.AddExclude(ctx, ws, patterns...)
	}
	cleanPath := filepath.Clean(strings.TrimSpace(ws.Path))
	if cleanPath == "" {
		return nil
	}
	out, err := aoprocess.CommandContext(ctx, "git", "-C", cleanPath, "rev-parse", "--git-common-dir").Output()
	if err != nil {
		return nil
	}
	gitDir := strings.TrimSpace(string(out))
	if gitDir == "" {
		return nil
	}
	if !filepath.IsAbs(gitDir) {
		gitDir = filepath.Join(cleanPath, gitDir)
	}
	infoDir := filepath.Join(gitDir, "info")
	if err := os.MkdirAll(infoDir, 0o750); err != nil {
		return errors.Errorf("primary workspace exclude create info dir: %w", err)
	}
	excludePath := filepath.Join(infoDir, "exclude")
	existing, _ := os.ReadFile(excludePath)
	var toAdd []string
	for _, p := range patterns {
		if strings.TrimSpace(p) != "" && !strings.Contains(string(existing), p) {
			toAdd = append(toAdd, p)
		}
	}
	if len(toAdd) == 0 {
		return nil
	}
	f, err := os.OpenFile(excludePath, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil {
		return errors.Errorf("primary workspace exclude open: %w", err)
	}
	defer func() { _ = f.Close() }()
	prefix := ""
	if len(existing) > 0 && !strings.HasSuffix(string(existing), "\n") {
		prefix = "\n"
	}
	if _, err := f.WriteString(prefix + strings.Join(toAdd, "\n") + "\n"); err != nil {
		return errors.Errorf("primary workspace exclude write: %w", err)
	}
	return nil
}

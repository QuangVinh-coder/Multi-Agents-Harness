package sessionmanager

import (
	"context"
	"os"
	"path/filepath"
	"strings"

	"github.com/aoagents/agent-orchestrator/backend/internal/appfiles"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
	aoprocess "github.com/aoagents/agent-orchestrator/backend/internal/process"
)

// SetInPlacePolicyChecker late-binds a lookup that reports whether the tasks of a project share the project folder, so that
// an Orchestrator whose start is tried again gets that folder once more.
func (m *Manager) SetInPlacePolicyChecker(check func(ctx context.Context, projectID domain.ProjectID) bool) {
	m.inPlacePolicyChecker = check
}

// existingTaskFolder returns the folder of a task that works in the project folder. That folder is there before the task
// starts, so its row names it from the beginning: the user can look at the files while the task waits, and a start that is
// tried again knows where the task belongs. It is empty for a copy, which does not exist yet.
func existingTaskFolder(config ports.SpawnConfig, project domain.ProjectRecord) string {
	if config.Kind != domain.KindWorker || !config.InPlaceWorkspace || !project.TasksShareFolder() {
		return ""
	}
	return filepath.Clean(strings.TrimSpace(project.Path))
}

// forgetExistingTaskFolder takes the project folder off the row of a task that failed before its agent existed. The store
// deletes only rows without a folder, because a row with one usually has files that somebody may still need.
func (manager *Manager) forgetExistingTaskFolder(requestContext context.Context, sessionID domain.SessionID) {
	session, found, readError := manager.store.GetSession(requestContext, sessionID)
	if readError != nil || !found || session.Metadata.RuntimeHandleID != "" || session.Metadata.ProviderConversationID != "" {
		return
	}
	if !manager.isPrimaryProjectWorkspace(requestContext, session.ProjectID, session.Metadata.WorkspacePath) {
		return
	}
	session.Metadata.WorkspacePath, session.Metadata.WorkspaceRepoPath, session.Metadata.Branch = "", "", ""
	if updateError := manager.store.UpdateSession(requestContext, session); updateError != nil {
		manager.logger.Warn("spawn rollback: could not take the project folder off the row", "sessionID", sessionID, "error", updateError)
	}
}

// attachmentsForFolder names the files of a task after its session when it shares the folder with other tasks. All of them
// lie in one directory there, and the second "attachment-1.png" would replace the first.
func attachmentsForFolder(config ports.SpawnConfig, sessionID domain.SessionID) []ports.SpawnAttachment {
	if !config.InPlaceWorkspace {
		return config.Attachments
	}
	named := make([]ports.SpawnAttachment, 0, len(config.Attachments))
	for _, attachment := range config.Attachments {
		attachment.Owner = string(sessionID)
		named = append(named, attachment)
	}
	return named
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
	return appfiles.Hide(ctx, ws.Path, patterns...)
}

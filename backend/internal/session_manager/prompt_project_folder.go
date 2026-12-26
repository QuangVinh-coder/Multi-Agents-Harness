package sessionmanager

import (
	"context"
	"strings"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
	"github.com/aoagents/agent-orchestrator/backend/internal/workplace"
)

// projectFolderGitRules are the standing Git rules of a worker that shares the project folder with the user. A worker in a
// copy gets other ones: there it has a branch of its own, commits on it, and may open pull requests from it.
const projectFolderGitRules = `## Git Rules in the Project Folder

- You work directly in the folder in which the user works, on the branch that is checked out there. The message with your task names both. Other tasks of the project work in the same folder before and after you.
- Do not commit, push, stage, or create or switch branches, and do not change the Git configuration or its remotes, unless the user asks for exactly that in this session. Leave your changes as uncommitted files: the user looks at them and commits them.
- Uncommitted files that you find belong to the project. Never discard, stash, or overwrite them to get a clean folder.
- A PR/MR whose branch is not checked out here cannot be continued in this folder. Say so and name the branch; a task that names its own branch gets a copy for it.
- Clearly report what changed, what was verified, and any remaining risks.`

// followUpRules are the lines of a worker's prompt that say what follows when something fails after the work: a check, or a
// reader of the change.
type followUpRules struct {
	// lifecycle is about the worker's own task.
	lifecycle string
	// comments is about the comments on a PR/MR.
	comments string
	// failedCheck ends the sentence about a finished task whose checks fail.
	failedCheck string
}

var copyFollowUpRules = followUpRules{
	lifecycle: `- For implementation work, if CI fails, fix the failures and push again.
- For implementation work, if review comments arrive, address each one, push fixes, and report progress. A review-only task does not enter the fix-work lifecycle.`,
	comments:    `- When you address PR/MR review comments, address each relevant thread, push the fix, and mark every thread you fixed as resolved when the platform supports it.`,
	failedCheck: `If CI fails, fix it and push again instead.`,
}

var projectFolderFollowUpRules = followUpRules{
	lifecycle:   `- If a check, a reviewer, or the user finds a problem in your work, fix it in this folder and report what you changed. A review-only task does not enter the fix-work lifecycle.`,
	comments:    `- When you address review comments, address each relevant one, and report what you changed for it.`,
	failedCheck: `If a check fails, fix it in this folder and report that instead.`,
}

// worksInProjectFolder reports whether the standing rules of a worker have to be those of the project folder. The row of a
// worker names that folder from the beginning; a copy is named when it has been made.
func (manager *Manager) worksInProjectFolder(
	requestContext context.Context, project domain.ProjectRecord, sessionID domain.SessionID,
) (bool, error) {
	folder, readError := manager.recordedFolder(requestContext, sessionID)
	if readError != nil || folder == "" {
		return false, readError
	}
	return workplace.SameFolder(folder, project.Path), nil
}

func (manager *Manager) recordedFolder(requestContext context.Context, sessionID domain.SessionID) (string, error) {
	session, found, readError := manager.store.GetSession(requestContext, sessionID)
	if readError != nil {
		return "", errors.Errorf("read the folder of session %s: %w", sessionID, readError)
	}
	if !found {
		return "", nil
	}
	return strings.TrimSpace(session.Metadata.WorkspacePath), nil
}

// orchestratorWorkplacePrompt tells the orchestrator where it works, read from Git at its start. It is empty while the folder
// does not exist yet, which only happens for the copy of a project with several repositories; launchSpawn adds it then.
func (manager *Manager) orchestratorWorkplacePrompt(
	requestContext context.Context, project domain.ProjectRecord, sessionID domain.SessionID,
) (string, error) {
	folder, readError := manager.recordedFolder(requestContext, sessionID)
	if readError != nil {
		return "", readError
	}
	if folder == "" && project.TasksShareFolder() {
		folder = project.Path
	}
	return workplaceSection(requestContext, project, folder), nil
}

func workplaceSection(requestContext context.Context, project domain.ProjectRecord, folder string) string {
	if folder == "" {
		return ""
	}
	return "## Your Workplace\n\n" + workplace.ForProject(requestContext, project, folder).Sentence(workplace.Leader)
}

// addCopyToSystemPrompt tells an orchestrator about the copy that was made for it after its standing instructions had been
// written, and writes them to their file again.
func (manager *Manager) addCopyToSystemPrompt(
	requestContext context.Context, project domain.ProjectRecord, session domain.SessionRecord, folder, systemPrompt string,
) (completePrompt, promptFile string, addError error) {
	completePrompt = systemPrompt + "\n\n" + workplaceSection(requestContext, project, folder)
	promptFile, addError = manager.prepareSystemPromptFile(session.ID, session.Harness, completePrompt)
	return completePrompt, promptFile, addError
}

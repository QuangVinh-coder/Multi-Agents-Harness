package sessionmanager

import (
	"context"
	"os"
	"path/filepath"

	"github.com/aoagents/agent-orchestrator/backend/internal/agentlaunch"
	"github.com/aoagents/agent-orchestrator/backend/internal/appfiles"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
	"github.com/aoagents/agent-orchestrator/backend/internal/writefolders"
)

// evidenceFolderName is the folder below the app's data folder in which each session keeps the evidence it registers.
const evidenceFolderName = "qa-evidence"

// confineWrites pins into the environment of a worker's agent where the agent may create and change files, see pinWriteFolders,
// and makes sure that the check of its writes can run. The Orchestrator and bots are not confined.
//
// It returns an error when the agent would not find this daemon's own "ao". Claude Code and Antigravity ask that program before
// each of their file tools, and they go on without an answer when it is missing. The worker must not start then.
//
// This is one half of the write check. The other half is the settings file that makes the agent ask, see renewWriteCheck.
//
// WARNING: every process of a worker's agent has to start with both halves, or it can change every file of the user. For chats
// CheckChatLaunch does both, and no driver starts a process without it. The two places that start an agent in a terminal,
// launchSpawn and relaunchSessionWithPolicyAndGeneration, do both themselves: they call this after everything else has written
// to the environment, and then prepareWorkspace, which writes the settings file.
func (manager *Manager) confineWrites(environment map[string]string, record domain.SessionRecord, workplace string) error {
	if record.Kind != domain.KindWorker {
		return nil
	}
	if manager.requireWriteCheck {
		checkError := agentlaunch.CheckProgramOnPATH(environment["PATH"], manager.executable, manager.dataDir)
		if checkError != nil {
			return errors.Errorf(
				"the agent was not started, because the app could not check where it writes. Restart the app and try again: %w", checkError)
		}
	}
	manager.pinWriteFolders(environment, record, workplace)
	return nil
}

// pinWriteFolders names the folders of a worker in the environment: its workplace, its own artifact and evidence folders, and
// the system folder for temporary files. The guards of the agents read them from there.
//
// It alone starts nothing safely. It serves the resume of a chat, which may join an agent that is still running and must not
// fail then; if a new process is needed, CheckChatLaunch checks it.
func (manager *Manager) pinWriteFolders(environment map[string]string, record domain.SessionRecord, workplace string) {
	if record.Kind != domain.KindWorker {
		return
	}
	folders := manager.writeFoldersOf(record.ID, workplace)
	for _, folder := range folders.Besides {
		// The sandbox of Codex can only open folders that exist.
		if createError := os.MkdirAll(folder, 0o700); createError != nil {
			manager.logger.Warn("a folder of the session cannot be created", "sessionID", record.ID, "folder", folder, "error", createError)
		}
	}
	setProtectedEnv(environment, writefolders.EnvironmentVariable, folders.EnvironmentValue(), envKeysCaseInsensitive)
}

// nameWriteFolders puts the same value into every other environment that the app builds for the session, so that a question to
// the agent's own command line sees what the running agent sees. A worker whose copy does not exist yet has no folder to name;
// its start calls confineWrites.
func (manager *Manager) nameWriteFolders(environment map[string]string, sessionID domain.SessionID) {
	// The configuration of a project must not choose where its workers write.
	deleteProtectedEnv(environment, writefolders.EnvironmentVariable, envKeysCaseInsensitive)
	if sessionID == "" || manager.store == nil {
		return
	}
	record, found, readError := manager.store.GetSession(context.Background(), sessionID)
	if readError != nil || !found || record.Kind != domain.KindWorker || record.Metadata.WorkspacePath == "" {
		return
	}
	folders := manager.writeFoldersOf(sessionID, record.Metadata.WorkspacePath)
	setProtectedEnv(environment, writefolders.EnvironmentVariable, folders.EnvironmentValue(), envKeysCaseInsensitive)
}

func (manager *Manager) writeFoldersOf(sessionID domain.SessionID, workplace string) writefolders.Folders {
	besides := []string{os.TempDir()}
	if manager.dataDir != "" {
		besides = append(besides, manager.artifactDir(sessionID), filepath.Join(manager.dataDir, evidenceFolderName, string(sessionID)))
	}
	return writefolders.Folders{Folder: workplace, Besides: besides}
}

// renewWriteCheck writes the settings that make the agent of a worker ask before each write. Each vendor has a file of its own
// for them in the workplace. The file of a vendor that has not worked there yet does not exist, and the undo of a run, another
// session, or the user may have removed one that did.
func (manager *Manager) renewWriteCheck(
	requestContext context.Context, agent ports.Agent, record domain.SessionRecord, workplace string, environment map[string]string,
) error {
	if record.Kind != domain.KindWorker {
		return nil
	}
	installError := agent.GetAgentHooks(requestContext, ports.WorkspaceHookConfig{
		SessionID: string(record.ID), WorkspacePath: workplace, DataDir: manager.dataDir, Env: environment,
	})
	if installError != nil {
		return errors.Errorf("install the write check: %w", installError)
	}
	return appfiles.HideHookSettings(requestContext, workplace)
}

// RenewWriteCheck is renewWriteCheck for an agent that may be running already and gets its next message without a start. A
// session without a workplace has not started yet; its start writes the settings.
func (manager *Manager) RenewWriteCheck(requestContext context.Context, sessionID domain.SessionID) error {
	record, found, readError := manager.store.GetSession(requestContext, sessionID)
	if readError != nil {
		return errors.Errorf("read session %s: %w", sessionID, readError)
	}
	if !found || record.Metadata.WorkspacePath == "" {
		return nil
	}
	agent, isKnown := manager.agents.Agent(record.Harness)
	if !isKnown {
		return nil
	}
	return manager.renewWriteCheck(requestContext, agent, record, record.Metadata.WorkspacePath, nil)
}

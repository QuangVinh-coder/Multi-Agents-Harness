package sessionmanager

import (
	"context"
	"maps"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
	"github.com/aoagents/agent-orchestrator/backend/internal/writefolders"
)

// CheckChatLaunch is the write check of every chat. The driver of a vendor calls it immediately before it starts a process, and
// gives the process the environment that comes back. A worker's process then can write only in its workplace, whatever the reason
// for the start is: a new task, a changed vendor, an edited message, a side chat, a restart of the app.
//
// It does both halves of the check for the vendor that really starts: the environment names the folders, and the settings file
// of this vendor makes the agent ask before each write.
//
// WARNING: do not take the vendor from the stored session. While a chat changes its vendor, the session still names the old one.
func (manager *Manager) CheckChatLaunch(requestContext context.Context, launch ports.ChatLaunch) (map[string]string, error) {
	record, found, readError := manager.store.GetSession(requestContext, launch.SessionID)
	if readError != nil {
		return nil, errors.Errorf("write check: the agent was not started, because the app could not read session %s: %w", launch.SessionID, readError)
	}
	if !found && launch.ReadOnly {
		// A reviewer or a short background task. It works for no session, and it was asked to change nothing.
		return launch.Environment, nil
	}
	if !found {
		return nil, errors.Errorf(
			"write check: the agent was not started, because the app knows no session %q and cannot say where the agent may write", launch.SessionID)
	}
	if record.Kind != domain.KindWorker {
		return launch.Environment, nil
	}
	agent, isKnown := manager.agents.Agent(launch.Harness)
	if !isKnown {
		return nil, errors.Errorf("write check: the agent was not started, because the app cannot check where %s writes", launch.Harness)
	}
	environment := maps.Clone(launch.Environment)
	if environment == nil {
		environment = map[string]string{}
	}
	workplace := workplaceOf(environment, launch.WorkspacePath)
	if confineError := manager.confineWrites(environment, record, workplace); confineError != nil {
		return nil, errors.Errorf("write check: %w", confineError)
	}
	installSettings := func() error {
		return manager.renewWriteCheck(requestContext, agent, record, launch.WorkspacePath, environment)
	}
	var installError error
	if manager.isBotSession(record) {
		// The folder of a bot's worker is deleted with the worker, but only when every file in it that the app wrote is on record.
		installError = manager.botWorkspace().Track(launch.WorkspacePath, installSettings)
	} else {
		installError = installSettings()
	}
	if installError != nil {
		return nil, errors.Errorf("the agent was not started: %w", installError)
	}
	return environment, nil
}

// workplaceOf returns the folder that a worker may write in. The start of its session has already named it in the environment,
// and it can be wider than the folder that the process runs in: an imported chat runs in a subfolder. The first start of a
// bot's worker names none; there it is the folder that the process runs in.
func workplaceOf(environment map[string]string, runsIn string) string {
	folders, isNamed, readError := writefolders.FromEnvironment(environment[writefolders.EnvironmentVariable])
	if isNamed && readError == nil && pathWithin(folders.Folder, runsIn) {
		return folders.Folder
	}
	return runsIn
}

// chatStartRefused words a failed write check of a chat for the API, which shows the reason of this kind of error to the user.
func chatStartRefused(checkError error) error {
	return errors.Errorf("%w: write check: %w", ports.ErrChatDriverUnavailable, checkError)
}

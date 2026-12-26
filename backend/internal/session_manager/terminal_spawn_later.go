package sessionmanager

import (
	"context"
	"sync"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
)

// startTerminalLater answers the caller at once and starts a terminal worker when the project folder is free. Until then its
// row says for whom it waits. Prompt and attachments are saved first, so that a daemon that stops meanwhile loses no task.
func (manager *Manager) startTerminalLater(requestContext context.Context, launch *spawnLaunch, releaseHarness func()) (domain.SessionRecord, error) {
	sessionID := launch.record.ID
	savedRecord, saveError := manager.saveWaitingTerminal(requestContext, launch)
	if saveError != nil {
		manager.rollbackSpawnSeedRowAfterFailure(requestContext, sessionID)
		manager.cleanupArtifactDir(sessionID)
		return domain.SessionRecord{}, saveError
	}
	launch.record = savedRecord
	manager.startTerminalInBackground(requestContext, launch, func() {
		if releaseHarness != nil {
			releaseHarness()
		}
	})
	return savedRecord, nil
}

func (manager *Manager) saveWaitingTerminal(requestContext context.Context, launch *spawnLaunch) (domain.SessionRecord, error) {
	sessionID := launch.record.ID
	for index, attachment := range launch.cfg.Attachments {
		name := spawnAttachmentName(index, attachment)
		if storeError := manager.attachments.PutCanonicalSource(requestContext, sessionID, name, attachmentSource(attachment)); storeError != nil {
			return domain.SessionRecord{}, storeError
		}
	}
	launch.prompt = appendAttachmentReferences(launch.prompt, spawnAttachmentRefs(launch.cfg.Attachments))
	launch.cfg.Attachments = nil
	record := launch.record
	record.Metadata.Prompt = launch.prompt
	if updateError := manager.store.UpdateSession(requestContext, record); updateError != nil {
		return domain.SessionRecord{}, updateError
	}
	return manager.setProvisionState(requestContext, sessionID, domain.SessionProvisionProvisioning, "")
}

// startTerminalInBackground waits for the project folder and then starts the terminal. finished is called when the start is
// over, whatever came of it.
func (manager *Manager) startTerminalInBackground(requestContext context.Context, launch *spawnLaunch, finished func()) {
	sessionID := launch.record.ID
	launch.isVisible = true
	waitContext, cancel := context.WithCancel(manager.backgroundContext)
	waitContext = carrySpawnTrace(requestContext, waitContext)
	run := &asyncChatSpawnRun{cancel: cancel, done: make(chan struct{})}
	manager.asyncChatSpawnsMu.Lock()
	manager.asyncChatSpawns[sessionID] = run
	manager.asyncChatSpawnsMu.Unlock()
	manager.runInBackground(func() {
		defer func() {
			finished()
			cancel()
			manager.asyncChatSpawnsMu.Lock()
			if manager.asyncChatSpawns[sessionID] == run {
				delete(manager.asyncChatSpawns, sessionID)
			}
			close(run.done)
			manager.asyncChatSpawnsMu.Unlock()
		}()
		onWait := manager.showFolderWait(waitContext, sessionID, []domain.SessionProvisionStepID{domain.SessionProvisionStepAgent})
		turn, enterError := manager.folderTurns.Enter(waitContext, launch.record, launch.project, onWait)
		if enterError != nil {
			if manager.backgroundContext.Err() == nil {
				manager.failTerminalStart(waitContext, sessionID, enterError)
			}
			return
		}
		startContext, cancelBudget := context.WithTimeout(waitContext, asyncChatSpawnBudget)
		defer cancelBudget()
		if launchError := manager.launchWaitingTerminal(startContext, launch); launchError != nil {
			manager.failTerminalStart(waitContext, sessionID, launchError)
			manager.endFolderTurn(turn)
			return
		}
		manager.holdFolderForFirstTurn(turn, sessionID, "")
	})
}

func (manager *Manager) launchWaitingTerminal(startContext context.Context, launch *spawnLaunch) error {
	sessionID := launch.record.ID
	progress := manager.startProvisionProgress(startContext, sessionID, []domain.SessionProvisionStepID{domain.SessionProvisionStepAgent})
	releaseWorkspaceGate := sync.OnceFunc(manager.acquireWorkspaceGate(launch.cfg.ProjectID))
	startContext = context.WithValue(startContext, spawnWorkspaceGateKey{}, releaseWorkspaceGate)
	defer releaseWorkspaceGate()
	folder := ports.WorkspaceInfo{ProjectID: launch.cfg.ProjectID, SessionID: sessionID, Path: launch.project.Path}
	if restoreError := manager.restoreAttachments(startContext, sessionID, folder); restoreError != nil {
		return wrapSpawnStage(sessionID, ErrSpawnAttachments, restoreError)
	}
	if _, _, _, launchError := manager.launchSpawn(startContext, launch); launchError != nil {
		return launchError
	}
	if _, stateError := manager.setProvisionState(startContext, sessionID, domain.SessionProvisionReady, ""); stateError != nil {
		return stateError
	}
	progress.complete(startContext, domain.SessionProvisionStepAgent)
	return nil
}

// failTerminalStart leaves the row on the screen, with the reason and with the prompt for another try.
func (manager *Manager) failTerminalStart(waitContext context.Context, sessionID domain.SessionID, cause error) {
	manager.logger.Error("spawn: a waiting terminal task did not start", "sessionID", sessionID, "error", cause)
	recordContext, cancel := spawnRollbackContext(waitContext)
	defer cancel()
	if _, stateError := manager.setProvisionStateCause(recordContext, sessionID, domain.SessionProvisionFailed, cause.Error(), cause); stateError != nil {
		manager.logger.Error("spawn: record failed start", "sessionID", sessionID, "error", stateError)
	}
}

// canStartTerminalAgain reports whether a failed session is a terminal task that waited for the project folder. Every other
// terminal start happens while the caller waits, and a failure there leaves no row behind.
func (manager *Manager) canStartTerminalAgain(record domain.SessionRecord) bool {
	return manager.folderTurns != nil && record.Kind == domain.KindWorker && record.Metadata.Prompt != "" &&
		domain.NormalizeSessionMode(record.Mode) == domain.SessionModeTUI
}

// startTerminalAgain lets such a task wait for the folder once more, from its saved prompt.
func (manager *Manager) startTerminalAgain(requestContext context.Context, record domain.SessionRecord, releaseHarness func()) (domain.SessionRecord, error) {
	project, projectError := manager.loadProject(requestContext, record.ProjectID)
	if projectError != nil {
		return domain.SessionRecord{}, projectError
	}
	systemPrompt, promptError := manager.buildSystemPrompt(requestContext, record.Kind, record.ProjectID, record.ID, record.RequestedOutput, true)
	if promptError != nil {
		return domain.SessionRecord{}, promptError
	}
	systemPromptFile, fileError := manager.prepareSystemPromptFile(record.ID, record.Harness, systemPrompt)
	if fileError != nil {
		return domain.SessionRecord{}, wrapSpawnStage(record.ID, ErrSpawnSystemPrompt, fileError)
	}
	config := restoredAgentConfig(record, project.Config)
	launch := &spawnLaunch{
		cfg: ports.SpawnConfig{
			ProjectID: record.ProjectID, Kind: record.Kind, Harness: record.Harness, RequestedMode: domain.SessionModeTUI,
			AgentConfig: config, AgentConfigResolved: true, InPlaceWorkspace: true, Prompt: record.Metadata.Prompt,
		},
		project: project, projectKind: projectKindForSession(project, record.ProjectID), prompt: record.Metadata.Prompt,
		systemPrompt: systemPrompt, systemPromptFile: systemPromptFile, mode: domain.SessionModeTUI,
		agentConfig: config, adapterConfig: normalizeAgentConfigForHarness(record.Harness, config),
		cancelNaming: func() {},
	}
	waiting, stateError := manager.setProvisionState(requestContext, record.ID, domain.SessionProvisionProvisioning, "")
	if stateError != nil {
		return domain.SessionRecord{}, stateError
	}
	launch.record = waiting
	manager.startTerminalInBackground(requestContext, launch, func() {
		manager.endAgentResume(record.ID)
		if releaseHarness != nil {
			releaseHarness()
		}
	})
	return waiting, nil
}

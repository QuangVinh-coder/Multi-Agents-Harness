package sessionmanager

import (
	"context"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
)

// retryFailedChatSpawn reuses the published session and durable turn queue.
// Queueing the opening brief again would send the user's task twice.
func (m *Manager) retryFailedChatSpawn(ctx context.Context, rec domain.SessionRecord, releaseHarness func()) (RestoreResult, bool, error) {
	if (rec.Kind != domain.KindWorker && rec.Kind != domain.KindOrchestrator) || domain.NormalizeSessionMode(rec.Mode) != domain.SessionModeChat || m.chat == nil {
		return RestoreResult{}, false, errors.Errorf("retry start %s: %w", rec.ID, ports.ErrChatUnsupported)
	}
	if m.chat.HasLiveChatController(rec.ID) || rec.Metadata.ProviderConversationID != "" {
		result, retryError := m.retryInFolder(ctx, rec, func() (RestoreResult, error) { return m.retryStartedChat(ctx, rec) })
		return result, false, retryError
	}
	project, err := m.loadProject(ctx, rec.ProjectID)
	if err != nil {
		return RestoreResult{}, false, err
	}
	// A retry decides attribution again, before its prompt is written, and
	// carries the decision to its workspace setup.
	attribution := spawnAttribution{coAuthor: m.recordSpawnAttributionFor(ctx, project, rec.ID), decided: true}
	systemPrompt, err := m.buildSystemPrompt(ctx, rec.Kind, rec.ProjectID, rec.ID, rec.RequestedOutput, true)
	if err != nil {
		return RestoreResult{}, false, err
	}
	// The retry reuses the original session id, so this rewrites the same
	// prompt file the SessionStart hook reads; without it a retried chat
	// session would start with hooks but no standing instructions.
	systemPromptFile, err := m.prepareSystemPromptFile(rec.ID, rec.Harness, systemPrompt)
	if err != nil {
		return RestoreResult{}, false, wrapSpawnStage(rec.ID, ErrSpawnSystemPrompt, err)
	}
	config := restoredAgentConfig(rec, project.Config)
	cfg := ports.SpawnConfig{
		ProjectID: rec.ProjectID, IssueID: rec.IssueID, Kind: rec.Kind,
		Harness: rec.Harness, RequestedMode: domain.SessionModeChat,
		AgentConfig: config, AgentConfigResolved: true, Async: true,
		InPlaceWorkspace: m.shouldRetryInPlace(ctx, project, rec),
	}
	if m.forkRetry != nil && m.isSessionFork(ctx, rec.ID) {
		// A fork that failed to start is copied again from its original;
		// a plain restart would leave an empty chat in a blank worktree.
		fork, err := m.forkRetry(ctx, rec)
		if err != nil {
			return RestoreResult{}, false, errors.Errorf("retry fork %s: %w", rec.ID, err)
		}
		cfg.Fork = fork
	}
	if rec.Harness == domain.HarnessCodex {
		// ChatUI can change the saved model independently of effort, and provider
		// capabilities can change between attempts. Validate the actual pair
		// without merging today's project defaults back into the saved choices.
		cfg.EffortOverride = true
		resolved, err := m.resolveAgentConfig(ctx, cfg, domain.ProjectConfig{})
		if errors.Is(err, ports.ErrUnsupportedEffort) {
			cfg.AgentConfig.Effort = "" // use this model's provider default
			resolved, err = m.resolveAgentConfig(ctx, cfg, domain.ProjectConfig{})
		}
		if err != nil {
			return RestoreResult{}, false, err
		}
		cfg.AgentConfig = resolved
	}
	projectKind := projectKindForSession(project, rec.ProjectID)
	branch := rec.Metadata.Branch
	if branch == "" {
		branch = DefaultSpawnBranch(rec.ID, rec.Kind, sessionPrefix(project), projectKind, m.dataDir)
	}
	retried, _, _, err := m.beginAsyncChatSpawn(ctx, asyncChatSpawn{
		cfg: cfg, project: project, projectKind: projectKind,
		record: rec, branch: branch, systemPrompt: systemPrompt, systemPromptFile: systemPromptFile,
		retry: true, releaseHarness: releaseHarness,
		attribution: attribution,
	})
	if err != nil {
		return RestoreResult{}, false, err
	}
	return RestoreResult{Session: retried, Mode: RestoreModeSavedPrompt}, true, nil
}

// retryStartedChat goes on with a chat whose agent, or at least its conversation, exists already: only the queue is left to
// send.
func (m *Manager) retryStartedChat(ctx context.Context, rec domain.SessionRecord) (RestoreResult, error) {
	if m.chat.HasLiveChatController(rec.ID) {
		if _, err := m.setProvisionState(ctx, rec.ID, domain.SessionProvisionProvisioning, ""); err != nil {
			return RestoreResult{}, err
		}
		progress := m.startProvisionProgress(ctx, rec.ID, []domain.SessionProvisionStepID{domain.SessionProvisionStepAgent})
		if err := m.chat.DrainChatQueue(ctx, rec.ID); err != nil {
			cleanupCtx, cancel := spawnRollbackContext(ctx)
			defer cancel()
			if _, writeErr := m.setProvisionStateCause(cleanupCtx, rec.ID, domain.SessionProvisionFailed, err.Error(), err); writeErr != nil {
				return RestoreResult{}, errors.Join(err, writeErr)
			}
			return RestoreResult{}, err
		}
		if _, err := m.setProvisionState(ctx, rec.ID, domain.SessionProvisionReady, ""); err != nil {
			cleanupCtx, cancel := spawnRollbackContext(ctx)
			defer cancel()
			if _, writeErr := m.setProvisionStateCause(cleanupCtx, rec.ID, domain.SessionProvisionFailed, err.Error(), err); writeErr != nil {
				return RestoreResult{}, errors.Join(err, writeErr)
			}
			return RestoreResult{}, err
		}
		progress.complete(ctx, domain.SessionProvisionStepAgent)
		ready, err := m.getRecord(ctx, rec.ID)
		return RestoreResult{Session: ready, Mode: RestoreModeNative}, err
	}
	var err error
	rec, err = m.setProvisionState(ctx, rec.ID, domain.SessionProvisionProvisioning, "")
	if err != nil {
		return RestoreResult{}, err
	}
	progress := m.startProvisionProgress(ctx, rec.ID, []domain.SessionProvisionStepID{domain.SessionProvisionStepAgent})
	fail := func(cause error) (RestoreResult, error) {
		cleanupCtx, cancel := spawnRollbackContext(ctx)
		defer cancel()
		if _, err := m.setProvisionStateCause(cleanupCtx, rec.ID, domain.SessionProvisionFailed, cause.Error(), cause); err != nil {
			return RestoreResult{}, errors.Join(cause, err)
		}
		return RestoreResult{}, cause
	}
	resumed, err := m.resumeAgentRecordWithPolicy(ctx, "retry start", rec, false)
	if err != nil {
		return fail(err)
	}
	if err := m.chat.DrainChatQueue(ctx, rec.ID); err != nil {
		return fail(err)
	}
	resumed.Session, err = m.setProvisionState(ctx, rec.ID, domain.SessionProvisionReady, "")
	if err != nil {
		return fail(err)
	}
	progress.complete(ctx, domain.SessionProvisionStepAgent)
	resumed.Session, err = m.getRecord(ctx, rec.ID)
	if err != nil {
		return RestoreResult{}, err
	}
	return resumed, nil
}

// retryInFolder runs such a retry. When the first message of the worker has not gone out yet, the worker needs the project
// folder for it; the caller waits for the answer, so a folder that somebody else uses refuses the retry instead of holding
// it.
func (manager *Manager) retryInFolder(requestContext context.Context, record domain.SessionRecord, retry func() (RestoreResult, error)) (RestoreResult, error) {
	isWorkerInFolder := record.Kind == domain.KindWorker && !record.Metadata.ReadOnly &&
		manager.isPrimaryProjectWorkspace(requestContext, record.ProjectID, record.Metadata.WorkspacePath)
	if manager.folderTurns == nil || !isWorkerInFolder {
		return retry()
	}
	openingTurnID, turnError := manager.openChatTurn(requestContext, record.ID)
	if turnError != nil {
		return RestoreResult{}, turnError
	}
	if openingTurnID == "" {
		return retry()
	}
	project, projectError := manager.loadProject(requestContext, record.ProjectID)
	if projectError != nil {
		return RestoreResult{}, projectError
	}
	turn, enterError := manager.folderTurns.TryEnter(requestContext, record, project)
	if enterError != nil {
		return RestoreResult{}, enterError
	}
	if turn == nil {
		return RestoreResult{}, errors.Errorf("retry start %s: %w", record.ID, ErrProjectFolderBusy)
	}
	result, retryError := retry()
	if retryError != nil {
		manager.endFolderTurn(turn)
		return result, retryError
	}
	manager.holdFolderForFirstTurn(turn, record.ID, openingTurnID)
	return result, nil
}

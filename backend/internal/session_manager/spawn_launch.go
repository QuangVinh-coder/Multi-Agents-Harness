package sessionmanager

import (
	"context"
	"strings"

	"github.com/aoagents/agent-orchestrator/backend/internal/agentlaunch"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
)

// spawnLaunch is a new session between its first row and its running agent: everything Spawn has decided before it touches
// a workspace.
type spawnLaunch struct {
	cfg               ports.SpawnConfig
	project           domain.ProjectRecord
	projectKind       domain.ProjectKind
	record            domain.SessionRecord
	branch            string
	prompt            string
	systemPrompt      string
	systemPromptFile  string
	promptBytes       int
	systemPromptBytes int
	preparation       *taskPreparation
	attribution       spawnAttribution
	mode              domain.SessionMode
	agentConfig       ports.AgentConfig
	adapterConfig     ports.AgentConfig
	taskName          func() generatedTaskName
	cancelNaming      context.CancelFunc
	// folderTurn is the worker's right to write in the project folder, nil when it needs none.
	folderTurn ProjectFolderTurn
	// openingTurnID is the first turn of a chat, set when the prompt has gone out.
	openingTurnID string
	// isVisible is true for a session that the user has seen waiting already. Its row stays when the start fails, with the
	// reason on it; the row of a session that nobody has seen yet is deleted.
	isVisible bool
	// namingHandedOff is set once the naming call belongs to the running session; until then the caller cancels it.
	namingHandedOff bool
}

// launchSpawn builds the workspace, starts the agent, and hands it the opening prompt. It is the second half of Spawn.
func (m *Manager) launchSpawn(ctx context.Context, in *spawnLaunch) (domain.SessionRecord, int, int, error) {
	cfg, project, projectKind, rec, id := in.cfg, in.project, in.projectKind, in.record, in.record.ID
	branch, prompt, systemPrompt, systemPromptFile := in.branch, in.prompt, in.systemPrompt, in.systemPromptFile
	promptBytes, systemPromptBytes := in.promptBytes, in.systemPromptBytes
	prep, spawnAttr, mode, agentConfig, adapterConfig := in.preparation, in.attribution, in.mode, in.agentConfig, in.adapterConfig
	var err error
	var ws ports.WorkspaceInfo
	var workspaceProject *ports.WorkspaceProjectInfo
	if prep != nil {
		prepared := BeginSpawnStep(ctx, SpawnStepWorktree)
		ws, workspaceProject, err = m.awaitTaskPreparation(ctx, prep)
		if err != nil && ctx.Err() != nil {
			prepared(err)
			cleanupCtx, cancel := spawnRollbackContext(ctx)
			m.discardClaimedTaskPreparation(cleanupCtx, prep)
			cancel()
			m.cleanupArtifactDir(id)
			return domain.SessionRecord{}, 0, 0, wrapSpawnStage(id, ErrWorkspaceCreate, err)
		}
		// A preparation that failed on its own is not the spawn's failure: the
		// worktree is created afresh below, which records its own outcome.
		prepared(nil)
	}
	if ws.Path == "" {
		var baseRefs map[string]string
		if !cfg.InPlaceWorkspace {
			fetched := BeginSpawnStep(ctx, SpawnStepBranchFetch)
			baseRefs = m.refreshDefaultBranchesBestEffort(ctx, project)
			fetched(nil)
		}
		created := BeginSpawnStep(ctx, SpawnStepWorktree)
		ws, workspaceProject, err = m.createSessionWorkspace(ctx, project, cfg, id, branch, baseRefs)
		created(err)
	}
	if err != nil {
		if ws.Path != "" {
			m.rollbackSeedSpawnWorkspace(ctx, rec, ws, workspaceProject, prep != nil, in.isVisible)
		} else if !in.isVisible {
			// No worktree exists, so the seed row can be discarded.
			m.rollbackSpawnSeedRowAfterFailure(ctx, id)
			m.cleanupArtifactDir(id)
		}
		return domain.SessionRecord{}, 0, 0, wrapSpawnStage(id, ErrWorkspaceCreate, err)
	}
	// Per-project workspace provisioning: symlink shared files, copy the files
	// .worktreeinclude names, then run any post-create commands (e.g.
	// `pnpm install`) before the agent launches. Skipped for InPlaceWorkspace
	// because the primary project directory already holds the live workspace.
	if !cfg.InPlaceWorkspace {
		provisioned := BeginSpawnStep(ctx, SpawnStepSetup)
		err = m.provisionSpawnWorkspace(ctx, project, id, ws.Path, spawnAttr)
		provisioned(err)
		if err != nil {
			m.rollbackSeedSpawnWorkspace(ctx, rec, ws, workspaceProject, false, in.isVisible)
			return domain.SessionRecord{}, 0, 0, wrapSpawnStage(id, ErrWorkspaceProvision, err)
		}
	}

	if cfg.Kind == domain.KindOrchestrator && !cfg.InPlaceWorkspace && project.Path != "" {
		systemPrompt, systemPromptFile, err = m.addCopyToSystemPrompt(ctx, project, rec, ws.Path, systemPrompt)
		if err != nil {
			m.rollbackSeedSpawnWorkspace(ctx, rec, ws, workspaceProject, false, in.isVisible)
			return domain.SessionRecord{}, 0, 0, wrapSpawnStage(id, ErrSpawnPrompt, err)
		}
	}

	// CLI agents receive the prompt as text and cannot consume inline binary
	// data, so any pasted/dropped images are written into the worktree and
	// referenced by path in the prompt. Done after provisioning (so the worktree
	// exists) and before the launch command is built (so the references reach
	// the agent).
	if len(cfg.Attachments) > 0 {
		if err := m.addWorkspaceExclude(ctx, cfg.ProjectID, ws, "/"+attachmentsDir+"/"); err != nil {
			m.rollbackSeedSpawnWorkspace(ctx, rec, ws, workspaceProject, false, in.isVisible)
			return domain.SessionRecord{}, 0, 0, wrapSpawnStage(id, ErrSpawnAttachments, err)
		}
		refs, err := m.writeSpawnAttachments(ctx, id, ws.Path, cfg.Attachments)
		if err != nil {
			m.rollbackSeedSpawnWorkspace(ctx, rec, ws, workspaceProject, false, in.isVisible)
			return domain.SessionRecord{}, 0, 0, wrapSpawnStage(id, ErrSpawnAttachments, err)
		}
		prompt = appendAttachmentReferences(prompt, refs)
	}

	if cfg.ReadOnly || rec.Metadata.ReadOnly {
		var diffBaseSHA string
		if projectKind == domain.ProjectKindSingleRepo {
			diffBaseSHA, _ = resolveSpawnDiffBase(ctx, ws.Path, ws.BaseRef)
		}
		scope := strings.TrimSpace(cfg.GrantScope)
		if scope == "" {
			scope = "READ_ONLY"
		}
		m.attachReadOnlyAuditGrant(ctx, id, scope, agentConfig.Model, diffBaseSHA)
		if roErr := m.checkExecutorReadOnly(ctx, cfg.Harness, mode); roErr != nil {
			if _, wsErr := m.store.SetSessionProvisionedWorkspace(ctx, id, ws.Branch, ws.Path, ws.RepoPath, m.clock()); wsErr != nil {
				m.logger.Warn("publish workspace for unsupported read-only spawn failed", "sessionId", id, "err", wsErr)
			}
			_, _ = m.setProvisionState(ctx, id, domain.SessionProvisionReady, "")
			m.markReadOnlyUnsupportedNeedsYou(ctx, id, cfg.Harness, roErr)
			updated, gErr := m.getRecord(ctx, id)
			if gErr == nil {
				rec = updated
			}
			return rec, promptBytes, systemPromptBytes, nil
		}
	}

	// Everything above is shared: project, harness, prompts, seed row, worktree,
	// provisioning, attachments. From here the two modes launch different
	// controllers, and exactly one of them runs.
	if mode == domain.SessionModeChat {
		chatPrompt := prompt
		if cfg.DeferInitialTurn {
			chatPrompt = ""
		}
		started := BeginSpawnStep(ctx, SpawnStepAgentStart)
		rec, err = m.launchChatController(ctx, chatSpawn{
			cfg:              cfg,
			project:          project,
			projectKind:      projectKind,
			record:           rec,
			workspace:        ws,
			workspaceProject: workspaceProject,
			prompt:           chatPrompt,
			systemPrompt:     systemPrompt,
			systemPromptFile: systemPromptFile,
			openingTurnID:    &in.openingTurnID,
		})
		started(err)
		if err != nil {
			return domain.SessionRecord{}, 0, 0, err
		}
		if cfg.AutomationRunID != nil {
			if err := m.markAutomationLaunchCompleted(ctx, id); err != nil {
				return domain.SessionRecord{}, 0, 0, wrapSpawnStage(id, ErrSpawnCommit, err)
			}
			rec, err = m.getRecord(ctx, id)
			if err != nil {
				return domain.SessionRecord{}, 0, 0, err
			}
		}
		if cfg.ClientRequestID != "" {
			if err := m.store.CommitClientRequestSession(ctx, id); err != nil {
				return domain.SessionRecord{}, 0, 0, wrapSpawnStage(id, ErrSpawnCommit, err)
			}
		}
		in.namingHandedOff = true
		m.nameTaskBranchLater(ctx, rec, ws, workspaceProject, in.taskName, in.cancelNaming)
		return rec, promptBytes, systemPromptBytes, nil
	}

	agent, ok := m.agents.Agent(cfg.Harness)
	if !ok {
		m.rollbackSeedSpawnWorkspace(ctx, rec, ws, workspaceProject, false, in.isVisible)
		return domain.SessionRecord{}, 0, 0, errors.Errorf("spawn %s: %w: no agent adapter for harness %q", id, ErrUnknownHarness, cfg.Harness)
	}
	var env map[string]string
	rec, env, err = m.prepareWorkerLaunchEnv(ctx, rec, project.Config.Env)
	if err != nil {
		m.rollbackSeedSpawnWorkspace(ctx, rec, ws, workspaceProject, true, in.isVisible)
		return domain.SessionRecord{}, 0, 0, wrapSpawnStage(id, ErrSpawnBrowser, err)
	}
	m.augmentAgentRuntimeEnv(agent, env)
	pinRuntimePermissionEnv(env, adapterConfig.Permissions)
	if checkError := m.confineWrites(env, rec, ws.Path); checkError != nil {
		m.rollbackSeedSpawnWorkspace(ctx, rec, ws, workspaceProject, true, in.isVisible)
		return domain.SessionRecord{}, 0, 0, wrapSpawnStage(id, ErrSpawnPrepare, checkError)
	}
	if validator, ok := agent.(ports.AgentLaunchAuthValidator); ok {
		status, authErr := validator.ValidateLaunchAuth(ctx, ws.Path, env)
		if authErr != nil {
			m.logger.Debug("spawn: launch authentication probe inconclusive; continuing",
				"sessionID", id, "harness", cfg.Harness, "error", agentlaunch.RedactValues(authErr.Error(), project.Config.Env))
		} else if status == ports.AgentAuthStatusUnauthorized {
			m.rollbackSeedSpawnWorkspace(ctx, rec, ws, workspaceProject, true, in.isVisible)
			return domain.SessionRecord{}, 0, 0, errors.Errorf("spawn %s: %w", id, ports.ErrAgentAuthRequired)
		}
	}
	if err := m.prepareWorkspace(ctx, agent, id, ws.Path, systemPrompt, systemPromptFile, adapterConfig, env, workspaceRestoreContext{}); err != nil {
		m.rollbackSeedSpawnWorkspace(ctx, rec, ws, workspaceProject, false, in.isVisible)
		return domain.SessionRecord{}, 0, 0, wrapSpawnStage(id, ErrSpawnPrepare, err)
	}
	// A text-handoff fork's agent starts with the original's conversation as
	// its first message. It is not the session's task, so it isn't saved as one.
	launchPrompt := prompt
	if cfg.DeferInitialTurn {
		launchPrompt = ""
	}
	if fork := cfg.Fork; fork != nil && fork.Handoff != nil && fork.PrepareTerminal == nil {
		note, noteErr := fork.Handoff(ctx, ports.ForkTarget{SessionID: id, DataDir: m.dataDir, WorkspacePath: ws.Path, Env: env})
		if noteErr != nil {
			m.rollbackSeedSpawnWorkspace(ctx, rec, ws, workspaceProject, true, in.isVisible)
			return domain.SessionRecord{}, 0, 0, wrapSpawnStage(id, ErrSpawnPromptDelivery, errors.Errorf("fork: copy conversation: %w", noteErr))
		}
		launchPrompt = note
	}
	launchPrompt = m.withOpeningNote(ctx, rec, ws.Path, launchPrompt)
	launchCfg := ports.LaunchConfig{
		DataDir:          m.dataDir,
		SessionID:        string(id),
		WorkspacePath:    ws.Path,
		Kind:             cfg.Kind,
		Prompt:           launchPrompt,
		SystemPrompt:     systemPrompt,
		SystemPromptFile: systemPromptFile,
		IssueID:          string(cfg.IssueID),
		Config:           adapterConfig,
		Permissions:      adapterConfig.Permissions,
		Env:              env,
	}
	delivery, err := agent.GetPromptDeliveryStrategy(ctx, launchCfg)
	if err != nil {
		m.rollbackSeedSpawnWorkspace(ctx, rec, ws, workspaceProject, true, in.isVisible)
		return domain.SessionRecord{}, 0, 0, wrapSpawnStage(id, ErrSpawnPromptDelivery, err)
	}
	afterStartPrompt := launchPrompt
	if delivery == ports.PromptDeliveryAfterStart {
		afterStartPrompt, err = buildAfterStartPrompt(ctx, agent, launchCfg)
		if err != nil {
			m.rollbackSeedSpawnWorkspace(ctx, rec, ws, workspaceProject, true, in.isVisible)
			return domain.SessionRecord{}, 0, 0, wrapSpawnStage(id, ErrSpawnPromptDelivery, err)
		}
		launchCfg.Prompt = ""
	}
	argv, err := agent.GetLaunchCommand(ctx, launchCfg)
	if err != nil {
		m.rollbackSeedSpawnWorkspace(ctx, rec, ws, workspaceProject, true, in.isVisible)
		return domain.SessionRecord{}, 0, 0, wrapSpawnStage(id, ErrSpawnLaunchCommand, err)
	}
	forkAgentSessionID := ""
	if fork := cfg.Fork; fork != nil && fork.PrepareTerminal != nil {
		launch, forkErr := fork.PrepareTerminal(ctx, ports.ForkTarget{
			SessionID: id, DataDir: m.dataDir, WorkspacePath: ws.Path, Env: env,
			SystemPrompt: systemPrompt, SystemPromptFile: systemPromptFile,
		})
		if forkErr == nil && len(launch.Argv) == 0 {
			forkErr = errors.New("no fork command")
		}
		if forkErr != nil {
			m.rollbackSeedSpawnWorkspace(ctx, rec, ws, workspaceProject, true, in.isVisible)
			return domain.SessionRecord{}, 0, 0, wrapSpawnStage(id, ErrSpawnLaunchCommand, errors.Errorf("fork: %w", forkErr))
		}
		argv, forkAgentSessionID = launch.Argv, launch.AgentSessionID
	}
	// Pre-flight: confirm argv[0] actually exists on PATH (or as an absolute
	// path the adapter returned) BEFORE handing the launch to the runtime.
	// tmux happily creates a session+pane around a missing command, so an
	// unresolved binary would leak through as a "live" session that never ran.
	argv = m.terminalConnectors(ctx, agent, cfg.Harness, id, cfg.ProjectID, ws.Path, argv, env)
	if err := m.validateAgentBinary(argv); err != nil {
		m.rollbackSeedSpawnWorkspace(ctx, rec, ws, workspaceProject, true, in.isVisible)
		return domain.SessionRecord{}, 0, 0, errors.Errorf("spawn %s: %w", id, err)
	}
	m.augmentRuntimePATHForLaunchBinary(ctx, env, argv)
	argv, launchID, err := m.superviseAgentProcess(agent, id, env, argv)
	if err != nil {
		m.rollbackSeedSpawnWorkspace(ctx, rec, ws, workspaceProject, true, in.isVisible)
		return domain.SessionRecord{}, 0, 0, wrapSpawnStage(id, ErrSpawnSupervisor, err)
	}
	if err := m.prepareRuntimeLaunch(ctx, agent, id, ws.Path, systemPrompt, systemPromptFile, adapterConfig, env, workspaceRestoreContext{}); err != nil {
		m.rollbackSeedSpawnWorkspace(ctx, rec, ws, workspaceProject, true, in.isVisible)
		return domain.SessionRecord{}, 0, 0, wrapSpawnStage(id, ErrSpawnPrepare, err)
	}
	if err := m.lcm.PrepareLaunch(id, launchID); err != nil {
		m.rollbackSeedSpawnWorkspace(ctx, rec, ws, workspaceProject, true, in.isVisible)
		return domain.SessionRecord{}, 0, 0, wrapSpawnStage(id, ErrSpawnPrepareLaunch, err)
	}
	defer m.lcm.CancelLaunch(id, launchID)
	releaseCodexAdmission, err := m.acquireCodexControllerAdmission(ctx, cfg.Harness)
	if err != nil {
		m.rollbackSeedSpawnWorkspace(ctx, rec, ws, workspaceProject, true, in.isVisible)
		return domain.SessionRecord{}, 0, 0, errors.Errorf("spawn %s: %w", id, err)
	}
	defer releaseCodexAdmission()
	started := BeginSpawnStep(ctx, SpawnStepAgentStart)
	handle, err := m.runtime.Create(ctx, ports.RuntimeConfig{
		SessionID:     id,
		WorkspacePath: ws.Path,
		Argv:          argv,
		Env:           env,
	})
	started(err)
	if err != nil {
		m.rollbackSeedSpawnWorkspace(ctx, rec, ws, workspaceProject, true, in.isVisible)
		return domain.SessionRecord{}, 0, 0, wrapSpawnStage(id, ErrRuntimeCreate, agentlaunch.RedactError(err, project.Config.Env))
	}

	metadata := domain.SessionMetadata{
		Permissions:               rec.Metadata.Permissions,
		Branch:                    ws.Branch,
		WorkspacePath:             ws.Path,
		WorkspaceRepoPath:         ws.RepoPath,
		RuntimeHandleID:           handle.ID,
		RuntimeLaunchID:           launchID,
		Prompt:                    prompt,
		LatestUserPrompt:          prompt,
		BrowserCapabilityVerifier: rec.Metadata.BrowserCapabilityVerifier,
		ArtifactDir:               rec.Metadata.ArtifactDir,
		AgentSessionID:            forkAgentSessionID,
		// The user-visible resolved selection is Model for regular harnesses and
		// Mode for adapters whose catalog is a mode list (e.g. Amp). If an explicit
		// Model override exists it wins; otherwise fall back to the resolved Mode.
		Model:  resolvedModelForMetadata(cfg.Harness, agentConfig, adapterConfig),
		Effort: agentConfig.Effort,
	}
	if prompt != "" {
		metadata.LatestUserPromptAt = m.clock()
	}
	if projectKind == domain.ProjectKindSingleRepo {
		metadata.DiffBaseSHA, metadata.DiffBaseRef = resolveSpawnDiffBase(ctx, ws.Path, ws.BaseRef)
	}
	if cfg.AutomationRunID != nil {
		rec.Metadata = metadata
		rec.UpdatedAt = m.clock()
		if err := m.store.UpdateSession(ctx, rec); err != nil {
			runtimeDestroyed := m.destroySpawnRuntimeAfterFailure(ctx, handle)
			workspaceDestroyed := m.rollbackPreparedSpawnWorkspaceAfterFailure(ctx, rec, ws, workspaceProject, runtimeDestroyed)
			m.markSpawnFailedTerminatedAfterFailure(ctx, id, runtimeDestroyed && workspaceDestroyed)
			return domain.SessionRecord{}, 0, 0, wrapSpawnStage(id, ErrSpawnCommit, err)
		}
	}
	if err := m.lcm.MarkSpawned(ctx, id, metadata); err != nil {
		runtimeDestroyed := m.destroySpawnRuntimeAfterFailure(ctx, handle)
		m.rollbackPreparedSpawnWorkspaceAfterFailure(ctx, rec, ws, workspaceProject, runtimeDestroyed)
		m.markSpawnFailedTerminatedAfterFailure(ctx, id, false)
		return domain.SessionRecord{}, 0, 0, wrapSpawnStage(id, ErrSpawnCommit, err)
	}
	if delivery == ports.PromptDeliveryAfterStart {
		if err := m.deliverAfterStartPrompt(ctx, agent, launchCfg, handle, id, afterStartPrompt); err != nil {
			runtimeDestroyed := m.destroySpawnRuntimeAfterFailure(ctx, handle)
			workspaceDestroyed := m.rollbackPreparedSpawnWorkspaceAfterFailure(ctx, rec, ws, workspaceProject, runtimeDestroyed)
			m.markSpawnFailedTerminatedAfterFailure(ctx, id, runtimeDestroyed && workspaceDestroyed)
			return domain.SessionRecord{}, 0, 0, wrapSpawnStage(id, ErrSpawnDeliverPrompt, err)
		}
	}
	if cfg.AutomationRunID != nil {
		if err := m.markAutomationLaunchCompleted(ctx, id); err != nil {
			return domain.SessionRecord{}, 0, 0, wrapSpawnStage(id, ErrSpawnCommit, err)
		}
	}
	if cfg.ClientRequestID != "" {
		if err := m.store.CommitClientRequestSession(ctx, id); err != nil {
			return domain.SessionRecord{}, 0, 0, wrapSpawnStage(id, ErrSpawnCommit, err)
		}
	}
	rec, err = m.getRecord(ctx, id)
	if err != nil {
		return domain.SessionRecord{}, 0, 0, err
	}
	in.namingHandedOff = true
	m.nameTaskBranchLater(ctx, rec, ws, workspaceProject, in.taskName, in.cancelNaming)
	return rec, promptBytes, systemPromptBytes, nil
}

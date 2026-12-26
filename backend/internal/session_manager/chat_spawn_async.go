package sessionmanager

import (
	"context"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
)

type asyncChatSpawn struct {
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
	releaseHarness    func()
	retry             bool
	// attribution is the trailer decision made before the first prompt,
	// applied by the workspace setup in the background.
	attribution spawnAttribution
	// openingTurnID is the queued turn whose end frees the project folder.
	openingTurnID string
}

type asyncChatSpawnRun struct {
	cancel context.CancelFunc
	done   chan struct{}
}

// beginAsyncChatSpawn publishes the session, records the opening prompt in the
// durable queue, and hands the rest to the background.
func (m *Manager) beginAsyncChatSpawn(ctx context.Context, in asyncChatSpawn) (domain.SessionRecord, int, int, error) {
	id := in.record.ID
	rollback := func() {
		if in.retry {
			return // the session and its existing queue already belong to the user
		}
		if in.preparation == nil {
			m.rollbackSpawnSeedRowAfterFailure(ctx, id)
			return
		}
		cleanupCtx, cancel := spawnRollbackContext(ctx)
		m.discardClaimedTaskPreparation(cleanupCtx, in.preparation)
		cancel()
	}
	rec, err := m.setProvisionState(ctx, id, domain.SessionProvisionProvisioning, "")
	if err != nil {
		rollback()
		return domain.SessionRecord{}, 0, 0, wrapSpawnStage(id, ErrSpawnCreate, err)
	}
	if !in.retry && len(in.cfg.Attachments) > 0 {
		stageStarted := time.Now()
		for i, attachment := range in.cfg.Attachments {
			if err := m.attachments.PutCanonicalSource(ctx, id, spawnAttachmentName(i, attachment), attachmentSource(attachment)); err != nil {
				rollback()
				return domain.SessionRecord{}, 0, 0, wrapSpawnStage(id, ErrSpawnAttachments, err)
			}
		}
		m.logAsyncChatSpawnStage(id, "spawn_attachments", stageStarted)
	}
	if in.prompt != "" {
		in.openingTurnID, err = m.chat.QueueChatPrompt(ctx, id, in.prompt)
		if err != nil {
			rollback()
			return domain.SessionRecord{}, 0, 0, wrapSpawnStage(id, ErrSpawnDeliverPrompt, err)
		}
		rec, err = m.getRecord(ctx, id)
		if err != nil {
			rollback()
			return domain.SessionRecord{}, 0, 0, err
		}
	}
	in.record = rec
	waitContext, cancel := context.WithCancel(m.backgroundContext)
	// The outcome event reads this start's steps from the request's trace.
	waitContext = carrySpawnTrace(ctx, waitContext)
	NoteSpawnLaunch(ctx, domain.SessionModeChat, true)
	run := &asyncChatSpawnRun{cancel: cancel, done: make(chan struct{})}
	m.asyncChatSpawnsMu.Lock()
	m.asyncChatSpawns[id] = run
	m.asyncChatSpawnsMu.Unlock()
	m.runInBackground(func() {
		if in.retry {
			defer m.endAgentResume(id)
		}
		defer func() {
			if in.releaseHarness != nil {
				in.releaseHarness()
			}
			cancel()
			m.asyncChatSpawnsMu.Lock()
			if m.asyncChatSpawns[id] == run {
				delete(m.asyncChatSpawns, id)
			}
			close(run.done)
			m.asyncChatSpawnsMu.Unlock()
		}()
		folderTurn, entered := m.waitForFolderBeforeChat(waitContext, &in)
		if !entered {
			return
		}
		// Each Setup step has its own limit; the start budget leaves room for all of them. It begins after the waiting: another
		// task may need hours in the folder, and that is no reason to give this start up.
		startContext, cancelBudget := context.WithTimeout(waitContext, postCreateBudget(asyncChatSpawnBudget, in.project.Config.PostCreate))
		defer cancelBudget()
		m.completeAsyncChatSpawn(startContext, in)
		m.holdFolderForFirstTurn(folderTurn, id, in.openingTurnID)
	})
	return rec, in.promptBytes, in.systemPromptBytes, nil
}

// asyncChatSpawnBudget bounds a background start so a hung provider leaves a
// failed session the user can act on rather than a permanent "starting". The
// project's Setup steps get their own time on top (postCreateBudget: each
// step's time limit, domain.DefaultScriptStepTimeoutMinutes unless it sets
// one), so a long Setup step is never cut short.
const asyncChatSpawnBudget = 10 * time.Minute

// completeAsyncChatSpawn keeps the visible session and queue on failure.
func (m *Manager) completeAsyncChatSpawn(ctx context.Context, in asyncChatSpawn) {
	id := in.record.ID
	totalStarted := time.Now()
	// The naming call is its own provider process. It starts once this
	// session's provider is up and has its prompt, so it does not compete with
	// that start for CPU; the branch is kept private from here until it settles.
	var taskName func() generatedTaskName
	cancelNaming := context.CancelFunc(func() {})
	if taskNamingApplies(in.cfg) {
		m.setBranchNaming(id, true)
		// Until naming starts, a failed start settles the flag itself.
		cancelNaming = func() { m.setBranchNaming(id, false) }
	}
	namingHandedOff := false
	defer func() {
		if !namingHandedOff {
			cancelNaming()
		}
	}()
	stageStarted := totalStarted
	var ws ports.WorkspaceInfo
	var workspaceProject *ports.WorkspaceProjectInfo
	var err error
	reusePublishedWorkspace := in.retry && in.record.Metadata.WorkspacePath != ""
	if reusePublishedWorkspace {
		if missing, _ := workspacePathMissing(in.record.Metadata.WorkspacePath); missing {
			// A saved worktree that no longer exists (removed by hand, or left
			// mid-move by an older build) is created again, with every step shown.
			reusePublishedWorkspace, in.record.ProvisionSteps = false, nil
		}
	}
	plan := provisionPlan(in, reusePublishedWorkspace)
	progress := m.startProvisionProgress(ctx, id, plan)
	if reusePublishedWorkspace {
		ws = workspaceInfo(in.record)
		if in.projectKind == domain.ProjectKindWorkspace {
			var rows []ports.WorkspaceRepoInfo
			rows, _, err = m.workspaceProjectRows(ctx, in.record)
			if err == nil {
				workspaceProject = &ports.WorkspaceProjectInfo{Root: ws, Worktrees: rows}
			}
		}
	}
	if in.preparation != nil {
		prepared := BeginSpawnStep(ctx, SpawnStepWorktree)
		ws, workspaceProject, err = m.awaitTaskPreparation(ctx, in.preparation)
		if err != nil && ctx.Err() != nil {
			prepared(err)
			in.preparation.cancel()
			m.failAsyncChatSpawn(ctx, id, wrapSpawnStage(id, ErrWorkspaceCreate, err))
			// The claimed preparation has no timer or cache entry. Keep owning its
			// cleanup after the visible session fails, even if Create returns late.
			<-in.preparation.done
			if in.preparation.workspace.Path != "" {
				m.cleanupAsyncChatWorkspace(ctx, id, in.preparation.workspace, in.preparation.workspaceProject)
			}
			return
		}
		// A preparation that failed on its own falls back to a fresh worktree
		// below; only that attempt's outcome is the spawn's.
		prepared(nil)
	}
	// The foreground response must not wait behind Git, but the background
	// workspace lifecycle still serializes with spawn, restore and cleanup.
	releaseWorkspaceGate := sync.OnceFunc(m.acquireWorkspaceGate(in.cfg.ProjectID))
	ctx = context.WithValue(ctx, spawnWorkspaceGateKey{}, releaseWorkspaceGate)
	defer releaseWorkspaceGate()
	if ws.Path == "" {
		var baseRefs map[string]string
		if !in.cfg.InPlaceWorkspace {
			fetched := BeginSpawnStep(ctx, SpawnStepBranchFetch)
			baseRefs = m.refreshDefaultBranchesBestEffort(ctx, in.project)
			fetched(nil)
			m.logAsyncChatSpawnStage(id, "default_branch_refresh", stageStarted)
			progress.complete(ctx, domain.SessionProvisionStepFetch)
			stageStarted = time.Now()
		}
		created := BeginSpawnStep(ctx, SpawnStepWorktree)
		ws, workspaceProject, err = m.createSessionWorkspace(ctx, in.project, in.cfg, id, in.branch, baseRefs)
		created(err)
	} else {
		m.logAsyncChatSpawnStage(id, "prepared_workspace_wait", stageStarted)
		stageStarted = time.Now()
	}
	if err != nil {
		if ws.Path != "" {
			m.cleanupAsyncChatWorkspace(ctx, id, ws, workspaceProject)
		}
		m.failAsyncChatSpawn(ctx, id, wrapSpawnStage(id, ErrWorkspaceCreate, err))
		return
	}
	if err := ctx.Err(); err != nil {
		m.cleanupAsyncChatWorkspace(ctx, id, ws, workspaceProject)
		m.failAsyncChatSpawn(ctx, id, err)
		return
	}
	m.logAsyncChatSpawnStage(id, "workspace_create", stageStarted)
	progress.complete(ctx, domain.SessionProvisionStepWorktree)
	stageStarted = time.Now()
	if !in.cfg.InPlaceWorkspace {
		if !reusePublishedWorkspace || slices.Contains(plan, domain.SessionProvisionStepSetup) {
			provisioned := BeginSpawnStep(ctx, SpawnStepSetup)
			err := m.provisionSpawnWorkspace(ctx, in.project, id, ws.Path, in.attribution)
			provisioned(err)
			if err != nil {
				m.cleanupAsyncChatWorkspace(ctx, id, ws, workspaceProject)
				m.failAsyncChatSpawn(ctx, id, wrapSpawnStage(id, ErrWorkspaceProvision, err))
				return
			}
		} else {
			// A reused workspace skips Setup but still credits Orchestrator.
			if in.attribution.decided {
				m.configureAttribution(ctx, in.project, ws.Path, in.attribution.coAuthor)
			} else {
				m.applyCommitAttribution(ctx, in.project, id, ws.Path, attributionFromSettings)
			}
		}
		if err := ctx.Err(); err != nil {
			m.cleanupAsyncChatWorkspace(ctx, id, ws, workspaceProject)
			m.failAsyncChatSpawn(ctx, id, err)
			return
		}
		m.logAsyncChatSpawnStage(id, "workspace_provision", stageStarted)
		progress.complete(ctx, domain.SessionProvisionStepSetup)
	}
	// Publish the worktree now rather than at the controller commit. Until the
	// row carries it, every workspace-scoped read answers
	// SESSION_WORKSPACE_NOT_FOUND, and the provider start that follows is long
	// enough for the desktop's bounded readiness poll to give up on a session
	// that is perfectly fine. It also means an interrupted start leaves a row
	// that knows which worktree to clean up.
	stageStarted = time.Now()
	updated, err := m.store.SetSessionProvisionedWorkspace(
		ctx, id, ws.Branch, ws.Path, ws.RepoPath, m.clock())
	if err != nil {
		m.cleanupAsyncChatWorkspace(ctx, id, ws, workspaceProject)
		m.failAsyncChatSpawn(ctx, id, err)
		return
	}
	if !updated || ctx.Err() != nil {
		m.cleanupAsyncChatWorkspace(ctx, id, ws, workspaceProject)
		if err := ctx.Err(); err != nil {
			m.failAsyncChatSpawn(ctx, id, err)
		}
		return
	}
	m.logAsyncChatSpawnStage(id, "workspace_publish", stageStarted)
	// A concurrent StageAttachments call must either see this workspace path and
	// write directly into it, or land in canonical storage before this replay.
	// This also projects opening attachments saved before the early response.
	stageStarted = time.Now()
	if err := m.restoreAttachments(ctx, id, ws); err != nil {
		m.failAsyncChatSpawn(ctx, id, wrapSpawnStage(id, ErrSpawnAttachments, err))
		return
	}
	m.logAsyncChatSpawnStage(id, "attachment_restore", stageStarted)

	record, err := m.getRecord(ctx, id)
	if err != nil {
		m.cleanupAsyncChatWorkspace(ctx, id, ws, workspaceProject)
		m.failAsyncChatSpawn(ctx, id, err)
		return
	}
	if err := ctx.Err(); err != nil {
		m.cleanupAsyncChatWorkspace(ctx, id, ws, workspaceProject)
		m.failAsyncChatSpawn(ctx, id, err)
		return
	}
	stageStarted = time.Now()
	if in.cfg.ReadOnly || record.Metadata.ReadOnly {
		var diffBaseSHA string
		if in.projectKind == domain.ProjectKindSingleRepo {
			diffBaseSHA, _ = resolveSpawnDiffBase(ctx, ws.Path, ws.BaseRef)
		}
		scope := strings.TrimSpace(in.cfg.GrantScope)
		if scope == "" {
			scope = "READ_ONLY"
		}
		m.attachReadOnlyAuditGrant(ctx, id, scope, record.Metadata.Model, diffBaseSHA)
		if roErr := m.checkExecutorReadOnly(ctx, in.cfg.Harness, domain.SessionModeChat); roErr != nil {
			if _, stErr := m.setProvisionState(ctx, id, domain.SessionProvisionReady, ""); stErr != nil {
				m.logger.Warn("set provision ready for unsupported read-only async spawn failed", "sessionId", id, "err", stErr)
			}
			m.markReadOnlyUnsupportedNeedsYou(ctx, id, in.cfg.Harness, roErr)
			return
		}
	}
	started := BeginSpawnStep(ctx, SpawnStepAgentStart)
	if _, err := m.launchChatController(ctx, chatSpawn{
		cfg:              in.cfg,
		project:          in.project,
		projectKind:      in.projectKind,
		record:           record,
		workspace:        ws,
		workspaceProject: workspaceProject,
		prompt:           in.prompt,
		systemPrompt:     in.systemPrompt,
		systemPromptFile: in.systemPromptFile,
		// The opening prompt is already a queued turn; the drain below delivers
		// it together with anything typed while this was starting.
		promptQueued: true,
	}); err != nil {
		started(err)
		m.failAsyncChatSpawn(ctx, id, err)
		return
	}
	started(nil)
	// The agent owns the checkout now; nothing below touches the workspace.
	releaseWorkspaceGate()
	m.logAsyncChatSpawnStage(id, "controller_start", stageStarted)
	stageStarted = time.Now()
	if err := m.chat.DrainChatQueue(ctx, id); err != nil {
		m.failAsyncChatSpawn(ctx, id, wrapSpawnStage(id, ErrSpawnDeliverPrompt, err))
		return
	}
	m.logAsyncChatSpawnStage(id, "queue_drain", stageStarted)
	taskName, cancelNaming = m.startTaskNaming(in.cfg, in.record, in.project.Config)
	stageStarted = time.Now()
	if _, err := m.setProvisionState(ctx, id, domain.SessionProvisionReady, ""); err != nil {
		m.failAsyncChatSpawn(ctx, id, err)
		return
	}
	m.logAsyncChatSpawnStage(id, "mark_ready", stageStarted)
	progress.complete(ctx, domain.SessionProvisionStepAgent)
	// Only a start that succeeded gets a generated branch name.
	namingHandedOff = true
	m.nameTaskBranchLater(ctx, record, ws, workspaceProject, taskName, cancelNaming)
	m.logAsyncChatSpawnStage(id, "total", totalStarted)
}

func (m *Manager) logAsyncChatSpawnStage(id domain.SessionID, stage string, started time.Time) {
	m.logger.Info("spawn: asynchronous chat stage",
		"sessionID", id,
		"stage", stage,
		"duration", time.Since(started),
	)
}

// failAsyncChatSpawn preserves the visible row and queue for retry.
func (m *Manager) failAsyncChatSpawn(ctx context.Context, id domain.SessionID, cause error) {
	// ctx is the start's own budget: a stage it killed is a timeout.
	cause = classifySpawnError(ctx, RelabelSpawnTimeout(cause, ctx))
	m.logger.Error("spawn: asynchronous chat start failed", "sessionID", id, "error", cause)
	// The 201 has already gone out, so the request logger never sees this.
	// The harness id is only a diagnostic tag. Its read gets its own short
	// deadline, taken from the caller rather than the rollback context, so a
	// blocked store cannot spend the budget that the
	// stop and failure-state writes below need.
	var agent domain.AgentHarness
	lookupCtx, cancelLookup := context.WithTimeout(context.WithoutCancel(ctx), 2*time.Second)
	if rec, ok, err := m.store.GetSession(lookupCtx, id); err == nil && ok {
		agent = rec.Harness
	}
	cancelLookup()
	// Started after the lookup so recovery keeps its full rollback budget.
	cleanupCtx, cancel := spawnRollbackContext(ctx)
	defer cancel()
	captureBackgroundFaultFor(cleanupCtx, cause, "chat_spawn", "", agent)
	m.stopChatBestEffort(cleanupCtx, id)
	// A failed Setup step already explains itself; the spawn stage prefix is noise.
	message := cause.Error()
	var setupErr *SetupStepError
	if errors.As(cause, &setupErr) {
		message = setupErr.Error()
	} else if guidance, _, _, ok := ProjectNotARepoGuidance(cause); ok {
		// A project folder that lost its .git: show how to recover, not
		// git's raw exit 128 (#8905).
		message = guidance
	}
	if _, err := m.setProvisionStateCause(cleanupCtx, id, domain.SessionProvisionFailed, message, cause); err != nil {
		m.logger.Error("spawn: record failed start", "sessionID", id, "error", err)
		captureBackgroundFault(cleanupCtx, err, "chat_spawn", "record_failure")
	}
}

func (m *Manager) cleanupAsyncChatWorkspace(ctx context.Context, id domain.SessionID, ws ports.WorkspaceInfo, workspaceProject *ports.WorkspaceProjectInfo) {
	cleanupCtx, cancel := spawnRollbackContext(ctx)
	defer cancel()
	destroyed := m.destroySpawnWorkspace(cleanupCtx, ws, workspaceProject)
	// The untimed cleanup script may have outlived the original write budget.
	cancel()
	cleanupCtx, cancel = spawnRollbackContext(ctx)
	defer cancel()
	if destroyed {
		m.clearProvisionedWorkspace(cleanupCtx, id, ws.Path)
	} else {
		updated, err := m.store.SetSessionProvisionedWorkspace(
			cleanupCtx, id, ws.Branch, ws.Path, ws.RepoPath, m.clock())
		if err != nil || !updated {
			m.logger.Warn("spawn: preserve failed workspace", "sessionID", id, "workspacePath", ws.Path, "updated", updated, "error", err)
		}
	}
}

func (m *Manager) setProvisionState(
	ctx context.Context,
	id domain.SessionID,
	state domain.SessionProvisionState,
	message string,
) (domain.SessionRecord, error) {
	return m.setProvisionStateCause(ctx, id, state, message, nil)
}

// ProvisionObserver hears every durable provision-state write of an
// asynchronous start: provisioning opens an attempt, ready or failed settles
// it. cause is the failure when the writer had one. It runs on the writer's
// goroutine, so it must not block.
type ProvisionObserver func(ctx context.Context, rec domain.SessionRecord, state domain.SessionProvisionState, cause error)

// SetProvisionObserver installs the observer. Call it during wiring, before
// any spawn runs.
func (m *Manager) SetProvisionObserver(fn ProvisionObserver) { m.provisionObserver = fn }

func (m *Manager) setProvisionStateCause(
	ctx context.Context,
	id domain.SessionID,
	state domain.SessionProvisionState,
	message string,
	cause error,
) (domain.SessionRecord, error) {
	if _, err := m.store.SetSessionProvisionState(ctx, id, state, message, m.clock()); err != nil {
		return domain.SessionRecord{}, err
	}
	rec, err := m.getRecord(ctx, id)
	if err == nil && m.provisionObserver != nil {
		if cause == nil && state == domain.SessionProvisionFailed {
			cause = errors.New("asynchronous start failed")
		}
		m.provisionObserver(ctx, rec, state, cause)
	}
	return rec, err
}

// FailInterruptedProvisioning marks sessions whose background start did not
// survive a daemon restart. Without this a row left mid-start reads as
// "starting" forever: nothing is running that could ever finish it.
func (m *Manager) FailInterruptedProvisioning(ctx context.Context) error {
	recs, err := m.store.ListAllSessions(ctx)
	if err != nil {
		return errors.Errorf("list sessions for interrupted starts: %w", err)
	}
	_, err = m.failInterruptedProvisioningRecords(ctx, recs)
	return err
}

func (m *Manager) failInterruptedProvisioningRecords(ctx context.Context, recs []domain.SessionRecord) ([]domain.SessionRecord, error) {
	var failures []error
	var retries []domain.SessionRecord
	for _, rec := range recs {
		if rec.IsTerminated || rec.IsTaskPreparation || !rec.ProvisionState.IsProvisioning() {
			continue
		}
		if waitsForFolder(rec) {
			// Nothing of this task has begun, so nothing is lost: it goes back into the queue, see ResumeFolderWaits.
			m.startupFolderWaits = append(m.startupFolderWaits, rec)
		}
		if _, err := m.setProvisionState(ctx, rec.ID, domain.SessionProvisionFailed,
			"Orchestrator restarted before this session finished starting"); err != nil {
			failures = append(failures, errors.Errorf("session %s: %w", rec.ID, err))
			retries = append(retries, rec)
		}
	}
	return retries, errors.Join(failures...)
}

// runInBackground runs work outside the caller's request. The seam exists so
// tests can observe a completed spawn without sleeping.
func (m *Manager) runInBackground(work func()) {
	m.backgroundWorkers.Add(1)
	tracked := func() {
		defer m.backgroundWorkers.Done()
		work()
	}
	if m.runBackground != nil {
		m.runBackground(tracked)
		return
	}
	go tracked()
}

// WaitBackgroundWorkers waits for daemon-owned spawn and task-preparation work
// after the daemon context has been cancelled.
func (m *Manager) WaitBackgroundWorkers(ctx context.Context) error {
	return waitForWorkers(ctx, &m.backgroundWorkers)
}

func waitForWorkers(ctx context.Context, workers *sync.WaitGroup) error {
	done := make(chan struct{})
	go func() {
		workers.Wait()
		close(done)
	}()
	select {
	case <-done:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (m *Manager) cancelAsyncChatSpawn(ctx context.Context, id domain.SessionID) error {
	m.asyncChatSpawnsMu.Lock()
	run := m.asyncChatSpawns[id]
	m.asyncChatSpawnsMu.Unlock()
	if run != nil {
		run.cancel()
		select {
		case <-run.done:
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	rec, ok, err := m.store.GetSession(ctx, id)
	if err != nil || !ok || !rec.ProvisionState.IsProvisioning() {
		return err
	}
	_, err = m.setProvisionStateCause(ctx, id, domain.SessionProvisionFailed, "Session start was cancelled", context.Canceled)
	return err
}

func (m *Manager) clearProvisionedWorkspace(ctx context.Context, id domain.SessionID, workspacePath string) {
	cleanupCtx, cancel := spawnRollbackContext(ctx)
	defer cancel()
	rec, ok, err := m.store.GetSession(cleanupCtx, id)
	if err != nil || !ok || rec.Metadata.WorkspacePath != workspacePath {
		return
	}
	rec.Metadata.Branch = ""
	rec.Metadata.WorkspacePath = ""
	rec.Metadata.WorkspaceRepoPath = ""
	if err := m.store.UpdateSession(cleanupCtx, rec); err != nil {
		m.logger.Warn("spawn: clear removed workspace", "sessionID", id, "error", err)
	}
}

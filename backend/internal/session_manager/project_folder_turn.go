package sessionmanager

import (
	"context"
	"sort"
	"strings"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
)

const (
	// firstTurnPoll is how often the daemon looks whether the first turn of a worker has ended.
	firstTurnPoll = 500 * time.Millisecond
	// terminalFirstTurnLimit is how long a terminal worker may show no work before the next task gets the folder. Such a
	// terminal usually stands at a question for the user, for example a login, and no work has begun.
	terminalFirstTurnLimit = 5 * time.Minute
	// lostWorkerLimit is how long a chat worker may be without its agent process while its first turn still counts as open.
	// Reconnecting to a living process takes less time; after it the process is gone and will not write any more.
	lostWorkerLimit = 30 * time.Second
)

// ErrProjectFolderBusy answers a retry that cannot wait while another task writes in the project folder.
var ErrProjectFolderBusy = errors.New("another task works in the project folder now; try again when it has finished")

// ProjectFolderTurn is the right of one worker to write in the project folder.
type ProjectFolderTurn interface {
	// End gives the folder to the next task that waits for it. Calling it again does nothing.
	End(requestContext context.Context)
}

// ProjectFolderTurns hands out the right to write in a project folder, one worker at a time. The daemon connects it to the
// lock that the runs, the reviews, and the undo use.
//
// WARNING: it has to stay that same lock. An undo removes every file that appeared while its task worked, so a worker that
// wrote beside a run without the lock would lose its files.
type ProjectFolderTurns interface {
	// TryEnter takes the folder when nobody writes there now. It returns nil when somebody does.
	TryEnter(requestContext context.Context, session domain.SessionRecord, project domain.ProjectRecord) (ProjectFolderTurn, error)
	// Enter waits until everybody who came earlier has finished. onWait hears the name of the one who writes now, and again
	// when that changes. An error means that the task must not start, for example because "main" is checked out now.
	Enter(requestContext context.Context, session domain.SessionRecord, project domain.ProjectRecord, onWait func(writerName string)) (ProjectFolderTurn, error)
	// NoteStart remembers what the folder looks like now for a worker that opens without a task. It takes no turn.
	NoteStart(requestContext context.Context, session domain.SessionRecord, project domain.ProjectRecord) error
	// Unfinished lists the workers whose turn had not ended when the daemon stopped.
	Unfinished(requestContext context.Context) ([]domain.SessionID, error)
	// Reenter gives such a worker its folder back. Its turn goes on as if the daemon had never stopped.
	Reenter(requestContext context.Context, session domain.SessionRecord, project domain.ProjectRecord) (ProjectFolderTurn, error)
}

// SetProjectFolderTurns installs the lock of the project folders. Call it during wiring, before any session starts.
func (manager *Manager) SetProjectFolderTurns(turns ProjectFolderTurns) { manager.folderTurns = turns }

// ChatTurnReader answers how far the turns of a chat worker are.
type ChatTurnReader interface {
	// OpenChatTurn returns the turn that the agent works on, or else the message that it gets next. It is empty when there
	// is neither.
	OpenChatTurn(requestContext context.Context, sessionID domain.SessionID) (string, error)
	// ChatTurnEnded reports whether nothing more happens in the turn: it is done, failed, stopped, or taken back.
	ChatTurnEnded(requestContext context.Context, turnID string) (bool, error)
}

// needsFolderTurn reports whether a new session has to have the project folder for itself during its first turn. A task that
// only reads, and a worker that opens without a task, start at once. A task of a run does not ask either: the run has the
// folder already, and it sends the first message itself.
func (manager *Manager) needsFolderTurn(config ports.SpawnConfig) bool {
	return manager.startsToWriteInFolder(config) && hasFirstTurn(config)
}

func (manager *Manager) startsToWriteInFolder(config ports.SpawnConfig) bool {
	return manager.folderTurns != nil && config.Kind == domain.KindWorker && config.InPlaceWorkspace &&
		!config.ReadOnly && !config.DeferInitialTurn
}

func hasFirstTurn(config ports.SpawnConfig) bool {
	return strings.TrimSpace(config.Prompt) != "" || len(config.Attachments) > 0
}

// noteFolderOfEmptyStart remembers what the project folder looks like when a worker opens without a task. The user tells such
// a worker later what to do. Without this note a review of its work would take every older uncommitted file of the user for
// the work of this worker, and refuse it.
func (manager *Manager) noteFolderOfEmptyStart(requestContext context.Context, launch *spawnLaunch) {
	if !manager.startsToWriteInFolder(launch.cfg) || hasFirstTurn(launch.cfg) {
		return
	}
	if noteError := manager.folderTurns.NoteStart(requestContext, launch.record, launch.project); noteError != nil {
		manager.logger.Warn("spawn: could not note what the project folder looks like", "sessionID", launch.record.ID, "error", noteError)
	}
}

// enterFolderNow takes the project folder for a session that is about to start in the foreground. When somebody else writes
// there, it reports true: the session has to start later, in the background, and the caller answers at once.
func (manager *Manager) enterFolderNow(requestContext context.Context, launch *spawnLaunch) (startsLater bool, refusal error) {
	if !manager.needsFolderTurn(launch.cfg) {
		return false, nil
	}
	turn, enterError := manager.folderTurns.TryEnter(requestContext, launch.record, launch.project)
	if enterError != nil {
		return false, enterError
	}
	launch.folderTurn = turn
	return turn == nil, nil
}

// launchInFolder starts a session in the foreground. The folder stays with the worker until its first turn has ended, long
// after this function has returned.
func (manager *Manager) launchInFolder(requestContext context.Context, launch *spawnLaunch) (domain.SessionRecord, int, int, error) {
	record, promptSize, systemPromptSize, launchError := manager.launchSpawn(requestContext, launch)
	if launch.folderTurn == nil {
		return record, promptSize, systemPromptSize, launchError
	}
	if launchError != nil {
		manager.endFolderTurn(launch.folderTurn)
		return record, promptSize, systemPromptSize, launchError
	}
	manager.holdFolderForFirstTurn(launch.folderTurn, launch.record.ID, launch.openingTurnID)
	return record, promptSize, systemPromptSize, nil
}

// showFolderWait returns the function that writes on the card of a waiting task who works in the folder now. The stages that
// follow are listed behind the waiting, so that the user sees what comes next.
func (manager *Manager) showFolderWait(requestContext context.Context, sessionID domain.SessionID, laterStages []domain.SessionProvisionStepID) func(writerName string) {
	waitingSince := manager.clock()
	stages := []domain.SessionProvisionStep{{
		ID: domain.SessionProvisionStepFolder, Status: domain.SessionProvisionStepRunning, StartedAt: &waitingSince,
	}}
	for _, stage := range laterStages {
		if stage != domain.SessionProvisionStepFolder {
			stages = append(stages, domain.SessionProvisionStep{ID: stage, Status: domain.SessionProvisionStepPending})
		}
	}
	return func(writerName string) {
		stages[0].Detail = writerName
		if saveError := manager.store.SetSessionProvisionSteps(requestContext, sessionID, stages, manager.clock()); saveError != nil {
			manager.logger.Warn("spawn: could not show for whom the task waits", "sessionID", sessionID, "error", saveError)
		}
	}
}

// waitForFolderBeforeChat lets a chat that starts in the background into the project folder. It reports false when the start is
// over: the session was closed while it waited, no work branch is checked out any more, or the daemon stops. In the last case
// the row keeps saying that it waits, and the next start of the daemon goes on with it.
func (manager *Manager) waitForFolderBeforeChat(waitContext context.Context, start *asyncChatSpawn) (ProjectFolderTurn, bool) {
	sessionID := start.record.ID
	readsOnly := start.cfg.ReadOnly || start.record.Metadata.ReadOnly
	writesInFolder := start.cfg.Kind == domain.KindWorker && start.cfg.InPlaceWorkspace && !readsOnly
	if manager.folderTurns == nil || !writesInFolder || start.cfg.DeferInitialTurn {
		return nil, true
	}
	if start.retry {
		openingTurnID, readError := manager.openChatTurn(waitContext, sessionID)
		if readError != nil {
			manager.failAsyncChatSpawn(waitContext, sessionID, readError)
			return nil, false
		}
		start.openingTurnID = openingTurnID
	}
	if start.openingTurnID == "" {
		return nil, true // the worker opens without a task, so it writes nothing now
	}
	onWait := manager.showFolderWait(waitContext, sessionID, provisionPlan(*start, start.retry && start.record.Metadata.WorkspacePath != ""))
	turn, enterError := manager.folderTurns.Enter(waitContext, start.record, start.project, onWait)
	if enterError == nil {
		return turn, true
	}
	if manager.backgroundContext.Err() == nil {
		manager.failAsyncChatSpawn(waitContext, sessionID, enterError)
	}
	return nil, false
}

// waitsForFolder reports whether a session stood in the queue of the project folder when its row was written last.
func waitsForFolder(session domain.SessionRecord) bool {
	for _, stage := range session.ProvisionSteps {
		if stage.ID == domain.SessionProvisionStepFolder && stage.Status == domain.SessionProvisionStepRunning {
			return true
		}
	}
	return false
}

// holdFolderForFirstTurn keeps the folder for a worker until its first turn has ended. A nil turn holds nothing.
//
// When the daemon stops, the turn is left open on purpose: the agent of a chat may outlive the daemon and go on writing. The
// next start of the daemon finds the open turn and gives the folder back to that worker, see ResumeFolderTurns.
func (manager *Manager) holdFolderForFirstTurn(turn ProjectFolderTurn, sessionID domain.SessionID, openingTurnID string) {
	if turn == nil {
		return
	}
	manager.runInBackground(func() {
		manager.waitForFirstTurn(manager.backgroundContext, sessionID, openingTurnID)
		if manager.backgroundContext.Err() == nil {
			manager.endFolderTurn(turn)
		}
	})
}

func (manager *Manager) endFolderTurn(turn ProjectFolderTurn) {
	if turn == nil {
		return
	}
	endContext, cancel := spawnRollbackContext(manager.backgroundContext)
	defer cancel()
	turn.End(endContext)
}

// waitForFirstTurn returns when the first turn of a worker has ended, however it ended: done, failed, stopped by the user,
// or because the session was closed or its agent died.
func (manager *Manager) waitForFirstTurn(waitContext context.Context, sessionID domain.SessionID, openingTurnID string) {
	watchedSince := time.Now()
	lastSeenAlive := watchedSince
	terminalHasWorked := false
	ticker := time.NewTicker(firstTurnPoll)
	defer ticker.Stop()
	for {
		session, found, readError := manager.store.GetSession(waitContext, sessionID)
		if readError == nil {
			if !found || session.IsTerminated || session.ProvisionState == domain.SessionProvisionFailed {
				return
			}
			if domain.NormalizeSessionMode(session.Mode) == domain.SessionModeChat {
				if manager.chatIsAlive(sessionID) {
					lastSeenAlive = time.Now()
				}
				if manager.openingTurnEnded(waitContext, openingTurnID) || time.Since(lastSeenAlive) > lostWorkerLimit {
					return
				}
			} else {
				state := session.Activity.State
				if state == domain.ActivityExited {
					return
				}
				if state == domain.ActivityActive || state.NeedsInput() {
					terminalHasWorked = true
				} else if terminalHasWorked || time.Since(watchedSince) > terminalFirstTurnLimit {
					return
				}
			}
		}
		select {
		case <-waitContext.Done():
			return
		case <-ticker.C:
		}
	}
}

// chatIsAlive reports whether the daemon is connected to the agent of a chat. While the daemon starts and still looks for the
// agents that outlived its last run, every one of them counts as alive.
func (manager *Manager) chatIsAlive(sessionID domain.SessionID) bool {
	if manager.persistentHostReconcileDone != nil {
		select {
		case <-manager.persistentHostReconcileDone:
		default:
			return true
		}
	}
	return manager.chat != nil && manager.chat.HasLiveChatController(sessionID)
}

func (manager *Manager) openingTurnEnded(requestContext context.Context, openingTurnID string) bool {
	turns, readable := manager.chat.(ChatTurnReader)
	if !readable || openingTurnID == "" {
		return true
	}
	ended, readError := turns.ChatTurnEnded(requestContext, openingTurnID)
	return readError == nil && ended
}

// openChatTurn returns the turn of a chat whose end frees the folder: the one the agent works on, or the next in its queue.
func (manager *Manager) openChatTurn(requestContext context.Context, sessionID domain.SessionID) (string, error) {
	turns, readable := manager.chat.(ChatTurnReader)
	if !readable {
		return "", nil
	}
	return turns.OpenChatTurn(requestContext, sessionID)
}

// ResumeFolderTurns gives a worker that was in its first turn when the daemon stopped its folder back. The daemon calls it
// once at its start, before anybody can file a new task: the agent of a chat may have gone on writing all the time.
func (manager *Manager) ResumeFolderTurns(requestContext context.Context) error {
	if manager.folderTurns == nil {
		return nil
	}
	unfinished, listError := manager.folderTurns.Unfinished(requestContext)
	failures := []error{listError}
	for _, sessionID := range unfinished {
		if resumeError := manager.resumeFolderTurn(requestContext, sessionID); resumeError != nil {
			failures = append(failures, errors.Errorf("give %s its folder back: %w", sessionID, resumeError))
		}
	}
	return errors.Join(failures...)
}

// ResumeFolderWaits lets the tasks that waited when the daemon stopped wait again, in the order in which they were filed. The
// daemon calls it once, when it knows which agents have outlived its last run and before it goes on with any run.
func (manager *Manager) ResumeFolderWaits(requestContext context.Context) error {
	var failures []error
	waiting := manager.startupFolderWaits
	manager.startupFolderWaits = nil
	sort.SliceStable(waiting, func(first, second int) bool { return waiting[first].CreatedAt.Before(waiting[second].CreatedAt) })
	for _, session := range waiting {
		if _, resumeError := manager.ResumeAgentWithMode(requestContext, session.ID); resumeError != nil {
			failures = append(failures, errors.Errorf("let %s wait for the folder again: %w", session.ID, resumeError))
		}
	}
	return errors.Join(failures...)
}

func (manager *Manager) resumeFolderTurn(requestContext context.Context, sessionID domain.SessionID) error {
	session, found, readError := manager.store.GetSession(requestContext, sessionID)
	if readError != nil || !found {
		return readError
	}
	project, projectError := manager.loadProject(requestContext, session.ProjectID)
	if projectError != nil {
		return projectError
	}
	openingTurnID, turnError := manager.openChatTurn(requestContext, sessionID)
	if turnError != nil {
		return turnError
	}
	turn, enterError := manager.folderTurns.Reenter(requestContext, session, project)
	if enterError != nil {
		return enterError
	}
	manager.holdFolderForFirstTurn(turn, sessionID, openingTurnID)
	return nil
}

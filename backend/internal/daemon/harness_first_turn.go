package daemon

import (
	"cmp"
	"context"
	"errors"
	"log/slog"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
	chatsvc "github.com/aoagents/agent-orchestrator/backend/internal/service/chat"
	sessionsvc "github.com/aoagents/agent-orchestrator/backend/internal/service/session"
	sessionmanager "github.com/aoagents/agent-orchestrator/backend/internal/session_manager"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
	"github.com/aoagents/agent-orchestrator/backend/internal/workplace"
)

// harnessFirstTurns gives a task that no run started the same lock of the project folder that the runs, the reviews, and the
// undo take.
type harnessFirstTurns struct {
	store  *sqlite.Store
	logger *slog.Logger
}

var _ sessionmanager.ProjectFolderTurns = harnessFirstTurns{}

type harnessFirstTurn struct {
	turn      *harnessloop.FirstTurn
	sessionID domain.SessionID
	logger    *slog.Logger
}

func (turn harnessFirstTurn) End(requestContext context.Context) {
	if endError := turn.turn.End(requestContext); endError != nil {
		turn.logger.Warn("harness: could not note what the first turn of the task has changed", "sessionID", turn.sessionID, "error", endError)
	}
}

func folderWriterOf(session domain.SessionRecord) harnessloop.FolderWriter {
	return harnessloop.FolderWriter{SessionID: session.ID, Name: cmp.Or(session.DisplayName, string(session.ID))}
}

// TryEnter takes the project folder for the first turn of the session, or returns nil when somebody writes there, or may still
// do so because it could not be stopped.
func (turns harnessFirstTurns) TryEnter(requestContext context.Context, session domain.SessionRecord, project domain.ProjectRecord) (sessionmanager.ProjectFolderTurn, error) {
	snapshots, openError := harnessloop.TaskSnapshotsForStore(requestContext, turns.store)
	if openError != nil {
		return nil, openError
	}
	folderTurn, isFree, enterError := snapshots.TryFolder(project.Path, folderWriterOf(session))
	if enterError != nil || !isFree {
		return nil, enterError
	}
	kept, readError := turns.keptLockIn(requestContext, project.Path)
	if readError != nil || kept != nil {
		folderTurn.Release()
		return nil, readError
	}
	return turns.begin(requestContext, folderTurn, session, project)
}

// Enter waits for the project folder: first until no worker is left there that could not be stopped, then until everybody who
// came earlier has finished. The user may have checked out another branch meanwhile, so the branch is looked at when the
// waiting is over, right before the worker starts.
//
// WARNING: a task that waits for such a worker must not have the folder's turn. "Làm lại" needs that turn to finish an undo
// before anybody else writes, and the undo would otherwise wait for this task and this task for the undo.
func (turns harnessFirstTurns) Enter(requestContext context.Context, session domain.SessionRecord, project domain.ProjectRecord, onWait func(writerName string)) (sessionmanager.ProjectFolderTurn, error) {
	snapshots, openError := harnessloop.TaskSnapshotsForStore(requestContext, turns.store)
	if openError != nil {
		return nil, openError
	}
	for {
		waitError := turns.waitForStoppedWorkers(requestContext, project.Path, onWait)
		if waitError != nil {
			return nil, waitError
		}
		folderTurn, enterError := snapshots.EnterFolder(requestContext, project.Path, folderWriterOf(session), func(writer harnessloop.FolderWriter) {
			onWait(cmp.Or(writer.Name, string(writer.SessionID), writer.BatchID))
		})
		if enterError != nil {
			return nil, enterError
		}
		// The task before this one may have ended just now with a worker that could not be stopped.
		kept, readError := turns.keptLockIn(requestContext, project.Path)
		if readError == nil && kept == nil {
			return turns.begin(requestContext, folderTurn, session, project)
		}
		folderTurn.Release()
		if readError != nil {
			return nil, readError
		}
	}
}

func (turns harnessFirstTurns) begin(requestContext context.Context, folderTurn *harnessloop.FolderTurn, session domain.SessionRecord, project domain.ProjectRecord) (sessionmanager.ProjectFolderTurn, error) {
	if !workplace.HasRepository(project.Path) {
		folderTurn.Release()
		return nil, &ports.WorkspaceNotARepoError{Path: project.Path, Err: errors.New("it holds no .git")}
	}
	if refusal := refuseProjectBranch(turns.store)(requestContext, project); refusal != nil {
		folderTurn.Release()
		return nil, refusal
	}
	ignoreGlobs, policyError := turns.ignoreGlobs(requestContext, project)
	if policyError != nil {
		folderTurn.Release()
		return nil, policyError
	}
	firstTurn, beginError := harnessloop.BeginFirstTurn(requestContext, folderTurn, session.ID, ignoreGlobs)
	if beginError != nil {
		return nil, beginError
	}
	return harnessFirstTurn{turn: firstTurn, sessionID: session.ID, logger: turns.logger}, nil
}

// NoteStart remembers the project folder as it is for a worker that opens without a task.
func (turns harnessFirstTurns) NoteStart(requestContext context.Context, session domain.SessionRecord, project domain.ProjectRecord) error {
	snapshots, openError := harnessloop.TaskSnapshotsForStore(requestContext, turns.store)
	if openError != nil {
		return openError
	}
	ignoreGlobs, policyError := turns.ignoreGlobs(requestContext, project)
	if policyError != nil {
		return policyError
	}
	return snapshots.NoteStart(requestContext, project.Path, session.ID, ignoreGlobs)
}

// First turns write in the project folder. Their saved baseline must match subsequent reviews.
func (turns harnessFirstTurns) ignoreGlobs(requestContext context.Context, project domain.ProjectRecord) ([]string, error) {
	policy, readError := turns.store.GetHarnessProjectPolicy(requestContext, domain.ProjectID(project.ID))
	if readError != nil {
		return nil, readError
	}
	policy.WorkspaceMode = sqlitestore.HarnessWorkspaceModeInPlaceBranchLease
	return harnessloop.EffectiveIgnoreGlobs(project.Path, policy, ""), nil
}

// Unfinished lists the workers whose first turn, or whose review, had not ended when the daemon stopped.
func (turns harnessFirstTurns) Unfinished(requestContext context.Context) ([]domain.SessionID, error) {
	snapshots, openError := harnessloop.TaskSnapshotsForStore(requestContext, turns.store)
	if openError != nil {
		return nil, openError
	}
	unfinished, listError := snapshots.UnfinishedTurns()
	var sessionIDs []domain.SessionID
	for _, turn := range unfinished {
		sessionIDs = append(sessionIDs, turn.SessionID)
	}
	return sessionIDs, listError
}

// Reenter gives a worker its folder back after a restart of the daemon. Nobody else can have it yet at that time, except a
// second worker with an unfinished turn; then the first one keeps it, and the second one goes on without a turn of its own.
func (turns harnessFirstTurns) Reenter(requestContext context.Context, session domain.SessionRecord, project domain.ProjectRecord) (sessionmanager.ProjectFolderTurn, error) {
	snapshots, openError := harnessloop.TaskSnapshotsForStore(requestContext, turns.store)
	if openError != nil {
		return nil, openError
	}
	folderTurn, isFree, enterError := snapshots.TryFolder(cmp.Or(session.Metadata.WorkspacePath, project.Path), folderWriterOf(session))
	if enterError != nil || !isFree {
		return nil, enterError
	}
	ignoreGlobs, policyError := turns.ignoreGlobs(requestContext, project)
	if policyError != nil {
		folderTurn.Release()
		return nil, policyError
	}
	continued := harnessloop.ContinueFirstTurn(folderTurn, session.ID, ignoreGlobs)
	return harnessFirstTurn{turn: continued, sessionID: session.ID, logger: turns.logger}, nil
}

// projectFolderSessions is the part of the session manager that keeps the first turn of a task inside the folder lock.
type projectFolderSessions interface {
	SetProjectFolderTurns(turns sessionmanager.ProjectFolderTurns)
	SetOpeningNote(note sessionmanager.OpeningNote)
	SetInPlacePolicyChecker(check func(requestContext context.Context, projectID domain.ProjectID) bool)
	ResumeFolderTurns(requestContext context.Context) error
	ResumeFolderWaits(requestContext context.Context) error
}

// wireProjectFolder connects sessions and chats to the project folder: who may write there, on which branch, and what a worker
// is told about it.
func wireProjectFolder(sessions projectFolderSessions, sessionService *sessionsvc.Service, chatService *chatsvc.Service, store *sqlite.Store, logger *slog.Logger) {
	sessions.SetProjectFolderTurns(harnessFirstTurns{store: store, logger: logger})
	sessions.SetOpeningNote(workerOpeningNote(store))
	chatService.SetOpeningNote(chatOpeningNote(store))
	sessionService.SetWorkBranchCheck(refuseProjectBranch(store))
	sessions.SetInPlacePolicyChecker(func(requestContext context.Context, projectID domain.ProjectID) bool {
		project, found, readError := store.GetProject(requestContext, string(projectID))
		return readError == nil && found && project.TasksShareFolder()
	})
}

// OpenChatTurn returns the turn a chat works on, or the next one in its queue.
func (launcher chatLauncher) OpenChatTurn(requestContext context.Context, sessionID domain.SessionID) (string, error) {
	if launcher.turns == nil {
		return "", nil
	}
	return launcher.turns.OpenMainTurn(requestContext, sessionID)
}

// ChatTurnEnded reports whether nothing more happens in a turn. A turn that is not stored any more has ended too: its session
// was deleted.
func (launcher chatLauncher) ChatTurnEnded(requestContext context.Context, turnID string) (bool, error) {
	if launcher.turns == nil {
		return true, nil
	}
	turn, readError := launcher.turns.TurnByID(requestContext, turnID)
	if errors.Is(readError, sqlitestore.ErrConversationTurnNotFound) {
		return true, nil
	}
	if readError != nil {
		return false, readError
	}
	return turn.State.Terminal(), nil
}

var _ sessionmanager.ChatTurnReader = chatLauncher{}

// workerOpeningNote says in the first message of a worker where it works. Tasks of a run hear it from the run. An orchestrator
// finds it in its standing instructions, and a project without a repository has no branch to speak of.
func workerOpeningNote(store *sqlite.Store) sessionmanager.OpeningNote {
	return func(requestContext context.Context, session domain.SessionRecord, folder string) string {
		if session.Kind != domain.KindWorker || session.ProjectID == "" {
			return ""
		}
		project, found, readError := store.GetProject(requestContext, string(session.ProjectID))
		if readError != nil || !found || project.Kind.WithDefault() == domain.ProjectKindScratch {
			return ""
		}
		audience := workplace.NewWorker
		if session.Metadata.ReadOnly {
			audience = workplace.Reader
		}
		return workplace.ForProject(requestContext, project, folder).Sentence(audience)
	}
}

// chatOpeningNote is workerOpeningNote for the chat service, which knows only the id of the session.
func chatOpeningNote(store *sqlite.Store) func(requestContext context.Context, sessionID domain.SessionID) string {
	note := workerOpeningNote(store)
	return func(requestContext context.Context, sessionID domain.SessionID) string {
		session, found, readError := store.GetSession(requestContext, sessionID)
		if readError != nil || !found {
			return ""
		}
		return note(requestContext, session, session.Metadata.WorkspacePath)
	}
}

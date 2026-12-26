package harnessloop

import (
	"context"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
)

// FirstTurn is the first turn of a task that no run started: from the board, from "ao spawn", or from the "session_spawn"
// tool. While it lasts, nobody else writes in the project folder.
type FirstTurn struct {
	folderTurn  *FolderTurn
	sessionID   domain.SessionID
	ignoreGlobs []string
}

// BeginFirstTurn notes what the folder looks like before the worker writes, so that a later review sees the work of this
// task only. When that fails, the folder goes to the next one and the task must not start.
func BeginFirstTurn(requestContext context.Context, folderTurn *FolderTurn, sessionID domain.SessionID, ignoreGlobs []string) (*FirstTurn, error) {
	if beginError := folderTurn.BeginWork(requestContext, sessionID, ignoreGlobs); beginError != nil {
		folderTurn.Release()
		return nil, beginError
	}
	return ContinueFirstTurn(folderTurn, sessionID, ignoreGlobs), nil
}

// ContinueFirstTurn is for a worker whose turn began before the daemon stopped. What the folder looked like then is known.
func ContinueFirstTurn(folderTurn *FolderTurn, sessionID domain.SessionID, ignoreGlobs []string) *FirstTurn {
	return &FirstTurn{folderTurn: folderTurn, sessionID: sessionID, ignoreGlobs: ignoreGlobs}
}

// End notes what the worker has left and gives the folder to the next one. The folder becomes free also when the note cannot
// be written; a review then takes the folder as it is at that time for the end of the task.
func (turn *FirstTurn) End(requestContext context.Context) error {
	endError := turn.folderTurn.EndWork(requestContext, turn.sessionID, turn.ignoreGlobs)
	turn.folderTurn.Release()
	return endError
}

// UnfinishedTurn is a turn that had not ended when the daemon stopped.
type UnfinishedTurn struct {
	SessionID domain.SessionID
	Folder    string
}

// UnfinishedTurns lists the sessions that had a folder for themselves when the daemon stopped.
func (snapshots *TaskSnapshots) UnfinishedTurns() ([]UnfinishedTurn, error) {
	all, readError := snapshots.everyTurns()
	if readError != nil {
		return nil, readError
	}
	var unfinished []UnfinishedTurn
	for _, turns := range all {
		last := len(turns.Turns) - 1
		if last >= 0 && turns.Turns[last].EndTree == "" {
			unfinished = append(unfinished, UnfinishedTurn{SessionID: turns.SessionID, Folder: turns.Folder})
		}
	}
	return unfinished, nil
}

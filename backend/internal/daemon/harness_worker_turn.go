package daemon

import (
	"context"
	"strings"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/secretredact"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite"
)

// workerQuestionLimit is how many bytes of a worker's question go on the task's card. The card shows a few lines; the whole
// question stays in the chat of the task.
const workerQuestionLimit = 600

// buildHarnessPendingQuestionFn returns the function that reads the question on which a worker waits. The answer is one line
// without secrets, short enough for a card. It is empty when the worker asks nothing, or when the question cannot be read: the
// card then shows why the review ended.
func buildHarnessPendingQuestionFn(store *sqlite.Store) func(requestContext context.Context, sessionID domain.SessionID) string {
	return func(requestContext context.Context, sessionID domain.SessionID) string {
		question, readError := store.OpenQuestion(requestContext, sessionID)
		if readError != nil {
			return ""
		}
		// WARNING: mask first, and change the text only after that. A secret that is cut in two, or whose lines were joined, is not
		// recognized as one.
		oneLine := strings.Join(strings.Fields(secretredact.String(question)), " ")
		shortened, wasCut := secretredact.Prefix(oneLine, workerQuestionLimit)
		shortened = strings.ToValidUTF8(shortened, "") // the cut may go through a letter with an accent
		if wasCut {
			return shortened + "..."
		}
		return shortened
	}
}

// buildHarnessOpenTurnFn returns the function that names the turn a worker has open now, empty when it has none. The name of a
// chat turn is its ID. A worker with a terminal has no such ID: its turn is named by the time it began.
func buildHarnessOpenTurnFn(store *sqlite.Store) func(requestContext context.Context, sessionID domain.SessionID) string {
	return func(requestContext context.Context, sessionID domain.SessionID) string {
		session, found, readError := store.GetSession(requestContext, sessionID)
		if readError != nil || !found {
			return ""
		}
		if domain.NormalizeSessionMode(session.Mode) == domain.SessionModeChat {
			turnID, turnError := store.OpenMainTurn(requestContext, sessionID)
			if turnError != nil {
				return ""
			}
			return turnID
		}
		began, hasTurn, startError := store.LatestMainTurnStart(requestContext, sessionID)
		if startError != nil || !hasTurn || session.Activity.State != domain.ActivityActive {
			return ""
		}
		return "terminal turn of " + began.UTC().Format(turnTimeFormat)
	}
}

// turnTimeFormat is exact enough to tell two turns of one worker apart.
const turnTimeFormat = "2006-01-02T15:04:05.000000000"

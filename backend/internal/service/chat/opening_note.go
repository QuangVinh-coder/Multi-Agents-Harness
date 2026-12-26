package chat

import (
	"context"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
	"github.com/aoagents/agent-orchestrator/backend/internal/workplace"
)

// OpeningNote returns what the agent of a session is told behind its first message: the folder and the branch it works on. It
// is empty when there is nothing to tell.
type OpeningNote func(requestContext context.Context, sessionID domain.SessionID) string

// SetOpeningNote installs the note. Call it during wiring, before any chat starts. Chats of reviewers never get it: they hear
// their folder with every task, and the RED_TEAM must not hear it at all.
func (service *Service) SetOpeningNote(note OpeningNote) { service.openingNote = note }

// startedTurnReader tells whether a session has begun a turn before the given ones.
type startedTurnReader interface {
	HasOtherMainTurn(requestContext context.Context, sessionID domain.SessionID, turnIDs []string) (bool, error)
}

// withOpeningNote puts the workplace behind the first message of a session, at the moment when the message goes to the agent.
// The user's own words stay as they are on the screen; what the agent got is stored as the provider input of the turn.
//
// The note comes behind the words, because a message that begins with "/name" calls a skill of the agent.
func (controller *Controller) withOpeningNote(requestContext context.Context, message ports.ChatUserMessage, turnIDs []string) ports.ChatUserMessage {
	if controller.openingNote == nil || workplace.IsToldIn(message.Text) {
		return message
	}
	reader, readable := controller.store.(startedTurnReader)
	if !readable {
		return message
	}
	hasOtherTurn, readError := reader.HasOtherMainTurn(requestContext, controller.sessionID, turnIDs)
	if readError != nil {
		controller.log.Warn("chat: could not tell whether this is the first message of the session", "session", controller.sessionID, "error", readError)
		return message
	}
	if hasOtherTurn {
		return message
	}
	note := controller.openingNote(requestContext, controller.sessionID)
	if note == "" {
		return message
	}
	message.Text += "\n\n" + note
	return message
}

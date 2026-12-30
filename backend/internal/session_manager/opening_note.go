package sessionmanager

import (
	"context"
	"strings"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/workplace"
)

// OpeningNote returns what a worker is told about the folder it works in, read from Git at this moment. It is empty for a
// session that is told nothing, such as an orchestrator, whose standing instructions say it already.
type OpeningNote func(requestContext context.Context, session domain.SessionRecord, folder string) string

// SetOpeningNote installs the note for terminal workers. Chat workers get the same text from the chat service, when their
// first message goes out.
func (manager *Manager) SetOpeningNote(note OpeningNote) { manager.openingNote = note }

// withOpeningNote puts the note behind the prompt that a terminal starts with. The session keeps the user's own words as its
// prompt: a later start reads the folder again, and an old note would then say something that is no longer true.
func (manager *Manager) withOpeningNote(requestContext context.Context, session domain.SessionRecord, folder, prompt string) string {
	if manager.openingNote == nil || strings.TrimSpace(prompt) == "" || workplace.IsToldIn(prompt) {
		return prompt
	}
	note := manager.openingNote(requestContext, session, folder)
	if note == "" {
		return prompt
	}
	return prompt + "\n\n" + note
}

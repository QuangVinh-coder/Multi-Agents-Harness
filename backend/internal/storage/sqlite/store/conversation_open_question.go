package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"sort"
	"strings"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
)

// OpenQuestion returns the words of the question on which the agent of a session waits: a permission it asks for, or a form with
// one or more questions. It is empty when the agent waits for nothing. When there are several, the latest one counts.
//
// WARNING: the text is what the agent wrote, with everything in it. Mask secrets before it goes anywhere but the chat itself.
func (store *Store) OpenQuestion(requestContext context.Context, sessionID domain.SessionID) (string, error) {
	conversation, readError := store.ConversationForSession(requestContext, sessionID)
	if errors.Is(readError, ErrConversationNotFound) {
		return "", nil // a session with a terminal has no chat
	}
	if readError != nil {
		return "", readError
	}
	var summary, detail string
	scanError := store.readDB.QueryRowContext(requestContext, `
		SELECT summary, detail_json
		FROM conversation_activities
		WHERE conversation_id = ? AND kind IN (?, ?) AND status = ?
		ORDER BY sequence DESC LIMIT 1`,
		conversation.ID, string(domain.ActivityKindApproval), string(domain.ActivityKindUserInput), string(domain.ActivityStatusPending),
	).Scan(&summary, &detail)
	if errors.Is(scanError, sql.ErrNoRows) {
		return "", nil
	}
	if scanError != nil {
		return "", errors.Errorf("read the open question of %s: %w", sessionID, scanError)
	}
	return questionText(summary, detail), nil
}

// questionText puts the one-line label of a question together with the questions of its form. Some agents ask several things in
// one form and use only the first one as the label.
func questionText(summary, detail string) string {
	parts := []string{strings.TrimSpace(summary)}
	var form struct {
		Schema struct {
			Properties map[string]struct {
				Description string `json:"description"`
			} `json:"properties"`
		} `json:"schema"`
	}
	parseError := json.Unmarshal([]byte(detail), &form)
	if parseError != nil {
		return parts[0] // a permission carries details of another shape; its label says what it is about
	}
	fieldNames := make([]string, 0, len(form.Schema.Properties))
	for fieldName := range form.Schema.Properties {
		fieldNames = append(fieldNames, fieldName)
	}
	sort.Strings(fieldNames)
	for _, fieldName := range fieldNames {
		question := strings.TrimSpace(form.Schema.Properties[fieldName].Description)
		if question != "" && !strings.Contains(strings.Join(parts, " "), question) {
			parts = append(parts, question)
		}
	}
	return strings.TrimSpace(strings.Join(parts, " "))
}

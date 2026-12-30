package store

import (
	"context"
	"database/sql"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
)

// LatestMainConversationTurn returns the latest prompt dispatched by the app on
// the active worker or review branch. Provider subagents share the conversation.
// WARNING: The newest provider turn may have a different lifetime and verdict.
func (store *Store) LatestMainConversationTurn(requestContext context.Context, conversationID string) (domain.ConversationTurn, error) {
	row, readError := store.qr.SelectLatestMainConversationTurn(requestContext, conversationID)
	if errors.Is(readError, sql.ErrNoRows) {
		return domain.ConversationTurn{}, domain.ErrNoConversationTurn
	}
	if readError != nil {
		return domain.ConversationTurn{}, errors.Errorf("select latest main conversation turn: %w", readError)
	}
	return turnToDomain(row), nil
}

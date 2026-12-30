package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
)

// LatestMainTurnStart returns when the session's newest main turn began,
// whatever state the turn has now. A main turn is one this app sent: its user
// message carries no provider item. Turns the provider reports by itself (the
// helpers of Codex, a compaction, replayed history), prompts that never began
// or joined a running turn, and turns of a reviewer do not count. A Terminal UI
// session records its turns in a table of their own.
func (s *Store) LatestMainTurnStart(ctx context.Context, session domain.SessionID) (time.Time, bool, error) {
	var latest time.Time
	for _, query := range []string{`
		SELECT turn.started_at, turn.requested_at
		FROM conversation_turns AS turn
		WHERE turn.handled_by_session_id = ?
		  AND turn.handled_by_review_id IS NULL
		  AND turn.promoted_to_turn_id IS NULL
		  AND (turn.started_at IS NOT NULL OR turn.state NOT IN ('queued', 'cancelled'))
		  AND EXISTS (
			SELECT 1 FROM conversation_messages AS message
			WHERE message.turn_id = turn.id AND message.role = 'user' AND message.provider_item_id = ''
		  )
		ORDER BY COALESCE(turn.started_at, turn.requested_at) DESC LIMIT 1`, `
		SELECT NULL, requested_at FROM session_terminal_turns WHERE session_id = ? ORDER BY id DESC LIMIT 1`} {
		var began, requested sql.NullTime
		err := s.readDB.QueryRowContext(ctx, query, string(session)).Scan(&began, &requested)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return time.Time{}, false, errors.Errorf("read the start of the latest turn of %s: %w", session, err)
		}
		if !began.Valid {
			began = requested
		}
		if began.Valid && began.Time.After(latest) {
			latest = began.Time
		}
	}
	return latest, !latest.IsZero(), nil
}

// HasOtherMainTurn reports whether a main turn of the session has begun, besides the turns that are being sent right now. When
// it is false, those turns carry the first message that the agent of the session ever gets. What counts as a main turn is
// written at LatestMainTurnStart.
func (store *Store) HasOtherMainTurn(requestContext context.Context, sessionID domain.SessionID, turnIDs []string) (bool, error) {
	// WARNING: a list that is nil would become "null", and SQLite then answers "no" whatever turns there are.
	excluded, encodeError := json.Marshal(append([]string{}, turnIDs...))
	if encodeError != nil {
		return false, errors.Errorf("name the turns that are being sent: %w", encodeError)
	}
	var hasOther bool
	readError := store.readDB.QueryRowContext(requestContext, `
		SELECT EXISTS (
			SELECT 1 FROM conversation_turns AS turn
			WHERE turn.handled_by_session_id = ?
			  AND turn.handled_by_review_id IS NULL
			  AND turn.promoted_to_turn_id IS NULL
			  AND (turn.started_at IS NOT NULL OR turn.state NOT IN ('queued', 'cancelled'))
			  AND turn.id NOT IN (SELECT value FROM json_each(?))
			  AND EXISTS (
				SELECT 1 FROM conversation_messages AS message
				WHERE message.turn_id = turn.id AND message.role = 'user' AND message.provider_item_id = ''
			  )
		)`, string(sessionID), string(excluded)).Scan(&hasOther)
	if readError != nil {
		return false, errors.Errorf("look for earlier turns of %s: %w", sessionID, readError)
	}
	return hasOther, nil
}

// OpenMainTurn returns the main turn that the agent of the session works on, or else the next one in its queue. It is empty
// when the agent has nothing to do.
func (store *Store) OpenMainTurn(requestContext context.Context, sessionID domain.SessionID) (string, error) {
	var turnID string
	readError := store.readDB.QueryRowContext(requestContext, `
		SELECT turn.id
		FROM conversation_turns AS turn
		WHERE turn.handled_by_session_id = ?
		  AND turn.handled_by_review_id IS NULL
		  AND turn.promoted_to_turn_id IS NULL
		  AND turn.state NOT IN ('completed', 'recovered', 'interrupted', 'failed', 'cancelled')
		  AND EXISTS (
			SELECT 1 FROM conversation_messages AS message
			WHERE message.turn_id = turn.id AND message.role = 'user' AND message.provider_item_id = ''
		  )
		ORDER BY turn.state = 'queued', turn.requested_at LIMIT 1`, string(sessionID)).Scan(&turnID)
	if errors.Is(readError, sql.ErrNoRows) {
		return "", nil
	}
	if readError != nil {
		return "", errors.Errorf("read the open turn of %s: %w", sessionID, readError)
	}
	return turnID, nil
}

package store

import (
	"context"
	"path/filepath"
	"strings"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
)

// HarnessDataDir returns the folder ao.db was opened in. Task snapshots live next to the database, so whoever
// holds the store finds the same ones.
func (s *Store) HarnessDataDir(ctx context.Context) (string, error) {
	var file string
	if err := s.readDB.QueryRowContext(ctx, `SELECT file FROM pragma_database_list WHERE name = 'main'`).Scan(&file); err != nil {
		return "", errors.Errorf("find the data folder of the database: %w", err)
	}
	if strings.TrimSpace(file) == "" {
		return "", errors.New("the database has no file, so it has no data folder")
	}
	return filepath.Dir(filepath.Clean(file)), nil
}

// ForgetHarnessCheckFailures lets the check commands run again at a start by the Owner: failures of earlier starts do
// not count. A session with a review at work is left alone, and so is the CTO lock.
func (s *Store) ForgetHarnessCheckFailures(ctx context.Context, sessionID domain.SessionID) error {
	return s.updateIdleHarnessReview(ctx, sessionID, `lint_attempts = 0, last_lint_digest = ''`)
}

// SetHarnessWorkerTurnDone says who comes next at the next start: the worker (false, after an undo) or, with its
// restored work in the folder, the checks (true).
func (s *Store) SetHarnessWorkerTurnDone(ctx context.Context, sessionID domain.SessionID, done bool) error {
	if done {
		return s.updateIdleHarnessReview(ctx, sessionID, `initial_exec_done = 1, lint_attempts = 0, last_lint_digest = ''`)
	}
	return s.updateIdleHarnessReview(ctx, sessionID, `initial_exec_done = 0, lint_attempts = 0, last_lint_digest = ''`)
}

// SpendHarnessGrantReview uses up the one automatic review an approved Grant gets, because a run has taken the task over.
// A new approval by the Owner gives a new one.
func (s *Store) SpendHarnessGrantReview(ctx context.Context, sessionID domain.SessionID) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	_, err := s.writeDB.ExecContext(ctx, `UPDATE harness_session_grants SET qa_dispatch_status = ?, qa_dispatch_owner = '', updated_at = ?
		WHERE session_id = ? AND qa_dispatch_status IN (?, ?)`, string(HarnessQADispatchReviewStarted), time.Now().UTC().Truncate(time.Millisecond),
		strings.TrimSpace(string(sessionID)), string(HarnessQADispatchPending), string(HarnessQADispatchWaking))
	if err != nil {
		return errors.Errorf("spend the automatic review of %s: %w", sessionID, err)
	}
	return nil
}

func (s *Store) updateIdleHarnessReview(ctx context.Context, sessionID domain.SessionID, assignments string) error {
	sid := strings.TrimSpace(string(sessionID))
	if sid == "" {
		return nil
	}
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	_, err := s.writeDB.ExecContext(ctx, `UPDATE harness_review_states SET `+assignments+`, updated_at = ?
		WHERE session_id = ? AND COALESCE(active_run_id, '') = ''`, time.Now().UTC().Truncate(time.Millisecond), sid)
	if err != nil {
		return errors.Errorf("update check state of %s: %w", sid, err)
	}
	return nil
}

// ActiveHarnessReviewFolders lists the folders in which a worker turn, a check or a review is at work.
func (s *Store) ActiveHarnessReviewFolders(ctx context.Context) ([]string, error) {
	rows, err := s.readDB.QueryContext(ctx, `SELECT DISTINCT s.workspace_path FROM sessions s
		JOIN harness_review_states r ON r.session_id = s.id
		WHERE COALESCE(r.active_run_id, '') != '' AND COALESCE(s.workspace_path, '') != ''`)
	if err != nil {
		return nil, errors.Errorf("list folders with an active review: %w", err)
	}
	defer rows.Close() //nolint:errcheck // read-only
	var out []string
	for rows.Next() {
		var folder string
		if err := rows.Scan(&folder); err != nil {
			return nil, errors.Errorf("list folders with an active review: %w", err)
		}
		out = append(out, folder)
	}
	return out, rows.Err()
}

// ActiveHarnessRunFolders maps every session whose worker turn, check, or review is at work to the folder it works in. The
// folder watcher asks for it, because such a session may be writing there at this moment.
func (s *Store) ActiveHarnessRunFolders(requestContext context.Context) (map[domain.SessionID]string, error) {
	rows, queryError := s.readDB.QueryContext(requestContext, `SELECT s.id, s.workspace_path FROM sessions s
		JOIN harness_review_states r ON r.session_id = s.id
		WHERE COALESCE(r.active_run_id, '') != '' AND COALESCE(s.workspace_path, '') != ''`)
	if queryError != nil {
		return nil, errors.Errorf("list sessions with an active run: %w", queryError)
	}
	defer rows.Close() //nolint:errcheck // read-only
	folders := map[domain.SessionID]string{}
	for rows.Next() {
		var sessionID domain.SessionID
		var folder string
		if scanError := rows.Scan(&sessionID, &folder); scanError != nil {
			return nil, errors.Errorf("list sessions with an active run: %w", scanError)
		}
		folders[sessionID] = folder
	}
	return folders, rows.Err()
}

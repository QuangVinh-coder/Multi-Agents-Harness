package store

import (
	"context"
	"database/sql"
	"encoding/json"
	stderrors "errors"
	"strings"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/cdc"
	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/gen"
)

const (
	ChangeLogEventHarnessGrantUpdated      = "harness_grant_updated"
	ChangeLogEventHarnessReviewUpdated     = "harness_review_updated"
	ChangeLogEventHarnessDAGUpdated        = "harness_dag_updated"
	ChangeLogEventHarnessContractUpdated   = "harness_contract_updated"
	ChangeLogEventHarnessEvidenceUpdated   = "harness_evidence_updated"
	ChangeLogEventHarnessLeaseUpdated      = "harness_lease_updated"
	ChangeLogEventHarnessMemoryUpdated     = "harness_memory_updated"
	ChangeLogEventHarnessUnifiedRunUpdated = "harness_unified_run_updated"
	ChangeLogEventHarnessTraceAppended     = "harness_trace_appended"
)

// EventsAfter implements cdc.Source over the SQLite change_log table.
func (s *Store) EventsAfter(ctx context.Context, after int64, limit int) ([]cdc.Event, error) {
	rows, err := s.qr.ReadChangeLogAfter(ctx, gen.ReadChangeLogAfterParams{Seq: after, Limit: int64(limit)})
	if err != nil {
		return nil, errors.Errorf("read change_log after %d: %w", after, err)
	}
	events := make([]cdc.Event, 0, len(rows))
	for _, r := range rows {
		events = append(events, changeLogEventFromGen(r))
	}
	return events, nil
}

// LatestSeq implements cdc.Source by returning the current change_log head.
func (s *Store) LatestSeq(ctx context.Context) (int64, error) {
	seq, err := s.qr.MaxChangeLogSeq(ctx)
	if err != nil {
		return 0, errors.Errorf("max change_log seq: %w", err)
	}
	return seq, nil
}

// PruneChangeLogBefore removes at most limit events older than before. CDC
// consumers own their cursors, so retention is deliberately best-effort and
// bounded; a slow reader may miss events older than the replay window but live
// subscribers continue to receive new events from the broadcaster.
func (s *Store) PruneChangeLogBefore(ctx context.Context, before time.Time, limit int64) (int64, error) {
	n, err := s.qw.PruneChangeLogBefore(ctx, gen.PruneChangeLogBeforeParams{
		CreatedAt: before.UTC(),
		Limit:     limit,
	})
	if err != nil {
		return 0, errors.Errorf("prune change_log before %s: %w", before.UTC().Format(time.RFC3339), err)
	}
	return n, nil
}

// PruneChangeLogToMaxRows removes the oldest events necessary to bring the
// change_log down to maxRows, deleting at most limit rows in one transaction.
// The row cap complements age retention for high-volume installations where a
// large burst can fill the database before the age window expires.
func (s *Store) PruneChangeLogToMaxRows(ctx context.Context, maxRows, limit int64) (int64, error) {
	n, err := s.qw.PruneChangeLogToMaxRows(ctx, gen.PruneChangeLogToMaxRowsParams{
		BatchLimit: limit,
		MaxRows:    maxRows,
	})
	if err != nil {
		return 0, errors.Errorf("prune change_log to %d rows: %w", maxRows, err)
	}
	return n, nil
}

func changeLogEventFromGen(r gen.ChangeLog) cdc.Event {
	e := cdc.Event{
		Seq:       r.Seq,
		ProjectID: string(projectIDValue(r.ProjectID)),
		Type:      r.EventType,
		Payload:   json.RawMessage(r.Payload),
		CreatedAt: r.CreatedAt,
	}
	if r.SessionID != nil {
		e.SessionID = string(*r.SessionID)
	}
	return e
}

// InsertHarnessChangeLog inserts a harness CDC event into change_log inside a transaction.
func (s *Store) InsertHarnessChangeLog(ctx context.Context, sessionID, eventType string, payload any) (int64, error) {
	now := time.Now().UTC().Truncate(time.Millisecond)
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return 0, errors.Errorf("begin insert harness change_log tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	seq, err := insertHarnessChangeLogTx(ctx, tx, sessionID, eventType, payload, now)
	if err != nil {
		return 0, err
	}
	if err := tx.Commit(); err != nil {
		return 0, errors.Errorf("commit insert harness change_log: %w", err)
	}
	return seq, nil
}

// InsertProjectHarnessChangeLog inserts a project/batch/mutex-scoped harness CDC event (session_id = NULL) into change_log.
func (s *Store) InsertProjectHarnessChangeLog(ctx context.Context, projectID, eventType string, payload any) (int64, error) {
	now := time.Now().UTC().Truncate(time.Millisecond)
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return 0, errors.Errorf("begin insert project harness change_log tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	seq, err := insertProjectHarnessChangeLogTx(ctx, tx, projectID, eventType, payload, now)
	if err != nil {
		return 0, err
	}
	if err := tx.Commit(); err != nil {
		return 0, errors.Errorf("commit insert project harness change_log: %w", err)
	}
	return seq, nil
}

func insertHarnessChangeLogTx(ctx context.Context, tx *sql.Tx, sessionID, eventType string, payload any, createdAt time.Time) (int64, error) {
	sid := strings.TrimSpace(sessionID)
	if sid == "" {
		return 0, nil
	}
	var projectID sql.NullString
	if err := tx.QueryRowContext(ctx, `SELECT project_id FROM sessions WHERE id = ?`, sid).Scan(&projectID); err != nil {
		if stderrors.Is(err, sql.ErrNoRows) {
			return 0, nil
		}
		return 0, errors.Errorf("resolve project_id for session %s change_log: %w", sid, err)
	}
	payloadBytes, err := json.Marshal(payload)
	if err != nil {
		return 0, errors.Errorf("marshal %s payload: %w", eventType, err)
	}
	var projArg any
	if projectID.Valid && strings.TrimSpace(projectID.String) != "" {
		projArg = strings.TrimSpace(projectID.String)
	}
	res, err := tx.ExecContext(ctx, `
		INSERT INTO change_log (project_id, session_id, event_type, payload, created_at)
		VALUES (?, ?, ?, ?, ?)
	`, projArg, sid, eventType, string(payloadBytes), createdAt.UTC())
	if err != nil {
		return 0, errors.Errorf("insert change_log %s: %w", eventType, err)
	}
	seq, _ := res.LastInsertId()
	return seq, nil
}

func insertProjectHarnessChangeLogTx(ctx context.Context, tx *sql.Tx, projectID, eventType string, payload any, createdAt time.Time) (int64, error) {
	pid := strings.TrimSpace(projectID)
	if pid == "" {
		return 0, nil
	}
	var projArg any
	var exists int
	if err := tx.QueryRowContext(ctx, `SELECT 1 FROM projects WHERE id = ?`, pid).Scan(&exists); err == nil {
		projArg = pid
	} else if !stderrors.Is(err, sql.ErrNoRows) {
		return 0, errors.Errorf("check project_id %s for change_log: %w", pid, err)
	}
	payloadBytes, err := json.Marshal(payload)
	if err != nil {
		return 0, errors.Errorf("marshal %s payload: %w", eventType, err)
	}
	res, err := tx.ExecContext(ctx, `
		INSERT INTO change_log (project_id, session_id, event_type, payload, created_at)
		VALUES (?, NULL, ?, ?, ?)
	`, projArg, eventType, string(payloadBytes), createdAt.UTC())
	if err != nil {
		return 0, errors.Errorf("insert change_log %s: %w", eventType, err)
	}
	seq, _ := res.LastInsertId()
	return seq, nil
}

func insertSessionOrProjectHarnessChangeLogTx(ctx context.Context, tx *sql.Tx, projectID, sessionID, eventType string, payload any, createdAt time.Time) (int64, error) {
	if sid := strings.TrimSpace(sessionID); sid != "" {
		seq, err := insertHarnessChangeLogTx(ctx, tx, sid, eventType, payload, createdAt)
		if err != nil || seq > 0 {
			return seq, err
		}
	}
	return insertProjectHarnessChangeLogTx(ctx, tx, projectID, eventType, payload, createdAt)
}

package store

import (
	"context"
	"database/sql"
	"encoding/json"
	stderrors "errors"
	"fmt"
	"strings"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
)

const (
	ChangeLogEventHarnessFullAutoUpdated = "harness_full_auto_updated"

	FullAutoModeUntilDone        = "until_done"
	FullAutoModeTimed            = "timed"
	FullAutoDefaultDurationHours = 8.0

	FullAutoStatusRunning   = "RUNNING"
	FullAutoStatusStopping  = "STOPPING"
	FullAutoStatusCompleted = "COMPLETED"
	FullAutoStatusStopped   = "STOPPED"
	FullAutoStatusTimedOut  = "TIMED_OUT"

	FullAutoItemPending = "PENDING"
	FullAutoItemRunning = "RUNNING"
	FullAutoItemDone    = "DONE"
	FullAutoItemBlocked = "BLOCKED"
	FullAutoItemSkipped = "SKIPPED"
)

var (
	ErrFullAutoBusy            = stderrors.New("harness full auto batch is already running for project")
	ErrFullAutoNotFound        = stderrors.New("harness full auto batch not found")
	ErrFullAutoNoEligibleTasks = stderrors.New("no eligible grant-approved tasks for full auto")
	ErrWorktreeBlockedOrBusy   = stderrors.New("shared worktree has an active or blocked task")
	ErrWorktreeBusy            = fmt.Errorf("%w: a sibling is still running", ErrWorktreeBlockedOrBusy)
)

// HarnessFullAutoRun stores project-level Full Auto batch execution metadata and counters.
type HarnessFullAutoRun struct {
	ID                   string                       `json:"id"`
	ProjectID            domain.ProjectID             `json:"projectId"`
	Mode                 string                       `json:"mode"`
	DurationHours        float64                      `json:"durationHours"`
	Status               string                       `json:"status"`
	StartedAt            time.Time                    `json:"startedAt"`
	DeadlineAt           *time.Time                   `json:"deadlineAt,omitempty"`
	StoppedAt            *time.Time                   `json:"stoppedAt,omitempty"`
	TotalCount           int                          `json:"totalCount"`
	DoneCount            int                          `json:"doneCount"`
	BlockedCount         int                          `json:"blockedCount"`
	IntegrationSessionID domain.SessionID             `json:"integrationSessionId,omitempty"`
	RoleSummary          map[string]HarnessRoleConfig `json:"roleSummary,omitempty"`
	UpdatedAt            time.Time                    `json:"updatedAt"`
}

// HarnessFullAutoItem stores one session queued inside a Full Auto batch.
type HarnessFullAutoItem struct {
	BatchID         string           `json:"batchId"`
	SessionID       domain.SessionID `json:"sessionId"`
	WorktreePath    string           `json:"worktreePath"`
	SeqOrder        int              `json:"seqOrder"`
	IsIntegration   bool             `json:"isIntegration"`
	Status          string           `json:"status"`
	BlockReason     string           `json:"blockReason,omitempty"`
	HandoffRevision string           `json:"handoffRevision,omitempty"`
	UpdatedAt       time.Time        `json:"updatedAt"`
}

// HarnessFullAutoSnapshot bundles a Full Auto batch and its ordered items.
type HarnessFullAutoSnapshot struct {
	Run   *HarnessFullAutoRun   `json:"run"`
	Items []HarnessFullAutoItem `json:"items"`
}

// CreateHarnessFullAutoItemInput defines one task item to enqueue in a new Full Auto batch.
type CreateHarnessFullAutoItemInput struct {
	SessionID       domain.SessionID
	WorktreePath    string
	SeqOrder        int
	IsIntegration   bool
	HandoffRevision string // A verified source carried forward from a previous batch.
}

// CreateHarnessFullAutoRunInput supplies parameters to atomically create a Full Auto batch.
type CreateHarnessFullAutoRunInput struct {
	ID                   string
	ProjectID            domain.ProjectID
	Mode                 string
	DurationHours        float64
	DeadlineAt           *time.Time
	IntegrationSessionID domain.SessionID
	RoleSummary          map[string]HarnessRoleConfig
	Items                []CreateHarnessFullAutoItemInput
}

// CreateHarnessFullAutoRun creates a new active Full Auto batch for a project if none is active.
func (s *Store) CreateHarnessFullAutoRun(ctx context.Context, in CreateHarnessFullAutoRunInput) (HarnessFullAutoSnapshot, error) {
	pid := strings.TrimSpace(string(in.ProjectID))
	if pid == "" {
		return HarnessFullAutoSnapshot{}, errors.New("project_id is required")
	}
	if len(in.Items) == 0 && in.IntegrationSessionID != "" {
		return HarnessFullAutoSnapshot{}, ErrFullAutoNoEligibleTasks
	}
	mode := strings.TrimSpace(in.Mode)
	if mode != FullAutoModeTimed {
		mode = FullAutoModeUntilDone
	}
	dur := in.DurationHours
	if mode == FullAutoModeTimed && dur <= 0 {
		dur = FullAutoDefaultDurationHours
	}
	roleSummaryJSON := "{}"
	if len(in.RoleSummary) > 0 {
		if b, err := json.Marshal(in.RoleSummary); err == nil {
			roleSummaryJSON = string(b)
		}
	}

	now := time.Now().UTC().Truncate(time.Millisecond)
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return HarnessFullAutoSnapshot{}, errors.Errorf("begin create full auto run tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	var existingID string
	err = tx.QueryRowContext(ctx, `
		SELECT id FROM harness_full_auto_runs
		WHERE project_id = ? AND status IN (?, ?)
		LIMIT 1
	`, pid, FullAutoStatusRunning, FullAutoStatusStopping).Scan(&existingID)
	if err == nil && existingID != "" {
		return HarnessFullAutoSnapshot{}, ErrFullAutoBusy
	}
	if err != nil && !stderrors.Is(err, sql.ErrNoRows) {
		return HarnessFullAutoSnapshot{}, errors.Errorf("check active full auto run: %w", err)
	}

	var deadline any
	if in.DeadlineAt != nil {
		deadline = in.DeadlineAt.UTC()
	}

	doneCount := 0
	for _, item := range in.Items {
		if item.HandoffRevision != "" && !item.IsIntegration {
			doneCount++
		}
	}
	_, err = tx.ExecContext(ctx, `
		INSERT INTO harness_full_auto_runs (
			id, project_id, mode, duration_hours, status, started_at, deadline_at,
			total_count, done_count, blocked_count, integration_session_id, role_summary_json, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)
	`, in.ID, pid, mode, dur, FullAutoStatusRunning, now, deadline,
		len(in.Items), doneCount, strings.TrimSpace(string(in.IntegrationSessionID)), roleSummaryJSON, now)
	if err != nil {
		return HarnessFullAutoSnapshot{}, errors.Errorf("insert full auto run: %w", err)
	}

	if err := insertFullAutoItems(ctx, tx, in.ID, in.Items, now); err != nil {
		return HarnessFullAutoSnapshot{}, err
	}

	snap, err := loadFullAutoSnapshotByIDTx(ctx, tx, in.ID)
	if err != nil {
		return HarnessFullAutoSnapshot{}, err
	}
	if _, err := insertProjectHarnessChangeLogTx(ctx, tx, pid, ChangeLogEventHarnessFullAutoUpdated, snap, now); err != nil {
		return HarnessFullAutoSnapshot{}, err
	}
	if err := tx.Commit(); err != nil {
		return HarnessFullAutoSnapshot{}, errors.Errorf("commit create full auto run: %w", err)
	}
	return snap, nil
}

func insertFullAutoItems(ctx context.Context, tx *sql.Tx, batchID string, items []CreateHarnessFullAutoItemInput, now time.Time) error {
	for _, item := range items {
		status := FullAutoItemPending
		if !item.IsIntegration && item.HandoffRevision != "" {
			status = FullAutoItemDone
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO harness_full_auto_items (
				batch_id, session_id, worktree_path, seq_order, is_integration, status, block_reason, handoff_revision, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, '', ?, ?)
		`, batchID, strings.TrimSpace(string(item.SessionID)), strings.TrimSpace(item.WorktreePath),
			item.SeqOrder, item.IsIntegration, status, item.HandoffRevision, now); err != nil {
			return errors.Errorf("insert full auto item %s: %w", item.SessionID, err)
		}
	}
	return nil
}

// PopulateWaitingHarnessFullAutoRun takes the first approved queue without replacing
// the waiting batch or its deadline. Stop and startup recovery use the same batch.
func (s *Store) PopulateWaitingHarnessFullAutoRun(ctx context.Context, batchID string, items []CreateHarnessFullAutoItemInput) (HarnessFullAutoSnapshot, error) {
	now := time.Now().UTC().Truncate(time.Millisecond)
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return HarnessFullAutoSnapshot{}, err
	}
	defer func() { _ = tx.Rollback() }()
	res, err := tx.ExecContext(ctx, `
		UPDATE harness_full_auto_runs SET total_count = ?, updated_at = ?
		WHERE id = ? AND status = ? AND total_count = 0
	`, len(items), now, batchID, FullAutoStatusRunning)
	if err != nil {
		return HarnessFullAutoSnapshot{}, err
	}
	if affected, err := res.RowsAffected(); err != nil {
		return HarnessFullAutoSnapshot{}, err
	} else if affected == 0 {
		return loadFullAutoSnapshotByIDTx(ctx, tx, batchID)
	}
	if err := insertFullAutoItems(ctx, tx, batchID, items, now); err != nil {
		return HarnessFullAutoSnapshot{}, err
	}
	snap, err := loadFullAutoSnapshotByIDTx(ctx, tx, batchID)
	if err != nil {
		return HarnessFullAutoSnapshot{}, err
	}
	if _, err := insertProjectHarnessChangeLogTx(ctx, tx, string(snap.Run.ProjectID), ChangeLogEventHarnessFullAutoUpdated, snap, now); err != nil {
		return HarnessFullAutoSnapshot{}, err
	}
	return snap, tx.Commit()
}

// EnqueueHarnessFullAutoItems appends newly approved tasks into an already-RUNNING Full Auto batch
// without duplicating existing items or disturbing in-flight work.
func (s *Store) EnqueueHarnessFullAutoItems(ctx context.Context, batchID string, items []CreateHarnessFullAutoItemInput) (HarnessFullAutoSnapshot, int, error) {
	bid := strings.TrimSpace(batchID)
	if bid == "" || len(items) == 0 {
		return HarnessFullAutoSnapshot{}, 0, nil
	}
	now := time.Now().UTC().Truncate(time.Millisecond)
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return HarnessFullAutoSnapshot{}, 0, errors.Errorf("begin enqueue full auto items tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	var status string
	if err := tx.QueryRowContext(ctx, `SELECT status FROM harness_full_auto_runs WHERE id = ?`, bid).Scan(&status); err != nil {
		if stderrors.Is(err, sql.ErrNoRows) {
			return HarnessFullAutoSnapshot{}, 0, ErrFullAutoNotFound
		}
		return HarnessFullAutoSnapshot{}, 0, errors.Errorf("lookup full auto run %s: %w", bid, err)
	}
	if status != FullAutoStatusRunning {
		snap, loadErr := loadFullAutoSnapshotByIDTx(ctx, tx, bid)
		return snap, 0, loadErr
	}

	existing := make(map[domain.SessionID]struct{})
	rows, err := tx.QueryContext(ctx, `SELECT session_id FROM harness_full_auto_items WHERE batch_id = ?`, bid)
	if err != nil {
		return HarnessFullAutoSnapshot{}, 0, errors.Errorf("list existing full auto items %s: %w", bid, err)
	}
	for rows.Next() {
		var rawSID string
		if scanErr := rows.Scan(&rawSID); scanErr != nil {
			_ = rows.Close()
			return HarnessFullAutoSnapshot{}, 0, errors.Errorf("scan existing full auto item: %w", scanErr)
		}
		existing[domain.SessionID(strings.TrimSpace(rawSID))] = struct{}{}
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return HarnessFullAutoSnapshot{}, 0, err
	}
	_ = rows.Close()

	var maxSeq int
	if err := tx.QueryRowContext(ctx, `
		SELECT COALESCE(MAX(seq_order), 0)
		FROM harness_full_auto_items
		WHERE batch_id = ? AND is_integration = 0
	`, bid).Scan(&maxSeq); err != nil {
		return HarnessFullAutoSnapshot{}, 0, errors.Errorf("read max seq_order %s: %w", bid, err)
	}

	var toInsert []CreateHarnessFullAutoItemInput
	for _, it := range items {
		if it.IsIntegration {
			continue
		}
		sid := domain.SessionID(strings.TrimSpace(string(it.SessionID)))
		if sid == "" {
			continue
		}
		if _, exists := existing[sid]; exists {
			continue
		}
		existing[sid] = struct{}{}
		maxSeq++
		it.SessionID = sid
		it.SeqOrder = maxSeq
		toInsert = append(toInsert, it)
	}
	if len(toInsert) == 0 {
		snap, loadErr := loadFullAutoSnapshotByIDTx(ctx, tx, bid)
		return snap, 0, loadErr
	}

	if err := insertFullAutoItems(ctx, tx, bid, toInsert, now); err != nil {
		return HarnessFullAutoSnapshot{}, 0, err
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE harness_full_auto_runs
		SET total_count = (SELECT COUNT(*) FROM harness_full_auto_items WHERE batch_id = ?),
		    updated_at = ?
		WHERE id = ?
	`, bid, now, bid); err != nil {
		return HarnessFullAutoSnapshot{}, 0, errors.Errorf("update full auto total_count %s: %w", bid, err)
	}

	snap, err := loadFullAutoSnapshotByIDTx(ctx, tx, bid)
	if err != nil {
		return HarnessFullAutoSnapshot{}, 0, err
	}
	if snap.Run != nil {
		if _, err := insertProjectHarnessChangeLogTx(ctx, tx, string(snap.Run.ProjectID), ChangeLogEventHarnessFullAutoUpdated, snap, now); err != nil {
			return HarnessFullAutoSnapshot{}, 0, err
		}
	}
	if err := tx.Commit(); err != nil {
		return HarnessFullAutoSnapshot{}, 0, errors.Errorf("commit enqueue full auto items: %w", err)
	}
	return snap, len(toInsert), nil
}

// GetLatestHarnessFullAutoSnapshot returns the most recent Full Auto batch snapshot for a project.
func (s *Store) GetLatestHarnessFullAutoSnapshot(ctx context.Context, projectID domain.ProjectID) (HarnessFullAutoSnapshot, error) {
	return s.GetLatestFullAutoSnapshotForIntegration(ctx, projectID, "")
}

// GetLatestFullAutoSnapshotForIntegration finds the previous batch for this integration task.
// An empty integration ID selects the latest project batch without filtering by task.
func (s *Store) GetLatestFullAutoSnapshotForIntegration(ctx context.Context, projectID domain.ProjectID, integrationID domain.SessionID) (HarnessFullAutoSnapshot, error) {
	args := []any{strings.TrimSpace(string(projectID))}
	query := `SELECT id FROM harness_full_auto_runs WHERE project_id = ?`
	if integrationID != "" {
		query += ` AND integration_session_id = ?`
		args = append(args, string(integrationID))
	}
	var batchID string
	err := s.readDB.QueryRowContext(ctx, query+` ORDER BY started_at DESC, rowid DESC LIMIT 1`, args...).Scan(&batchID)
	if err != nil {
		if stderrors.Is(err, sql.ErrNoRows) {
			return HarnessFullAutoSnapshot{Items: []HarnessFullAutoItem{}}, nil
		}
		return HarnessFullAutoSnapshot{}, errors.Errorf("get latest full auto run for %s: %w", projectID, err)
	}
	return loadFullAutoSnapshotByID(ctx, s.readDB, batchID)
}

// ListActiveHarnessFullAutoSnapshots returns all RUNNING or STOPPING Full Auto batches for startup recovery.
func (s *Store) ListActiveHarnessFullAutoSnapshots(ctx context.Context) ([]HarnessFullAutoSnapshot, error) {
	rows, err := s.readDB.QueryContext(ctx, `
		SELECT id FROM harness_full_auto_runs
		WHERE status IN (?, ?)
		ORDER BY started_at ASC, rowid ASC
	`, FullAutoStatusRunning, FullAutoStatusStopping)
	if err != nil {
		return nil, errors.Errorf("list active full auto runs: %w", err)
	}
	defer rows.Close()

	var ids []string
	for rows.Next() {
		var id string
		if scanErr := rows.Scan(&id); scanErr != nil {
			return nil, errors.Errorf("scan active full auto run id: %w", scanErr)
		}
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	out := make([]HarnessFullAutoSnapshot, 0, len(ids))
	for _, id := range ids {
		snap, loadErr := loadFullAutoSnapshotByID(ctx, s.readDB, id)
		if loadErr != nil {
			return nil, loadErr
		}
		out = append(out, snap)
	}
	return out, nil
}

// RequestStopHarnessFullAutoRun transitions an active RUNNING batch to STOPPING so no new turns start.
func (s *Store) RequestStopHarnessFullAutoRun(ctx context.Context, projectID domain.ProjectID) (HarnessFullAutoSnapshot, error) {
	pid := strings.TrimSpace(string(projectID))
	now := time.Now().UTC().Truncate(time.Millisecond)
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return HarnessFullAutoSnapshot{}, errors.Errorf("begin stop full auto tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	var batchID, status string
	err = tx.QueryRowContext(ctx, `
		SELECT id, status FROM harness_full_auto_runs
		WHERE project_id = ? AND status IN (?, ?)
		ORDER BY started_at DESC, rowid DESC
		LIMIT 1
	`, pid, FullAutoStatusRunning, FullAutoStatusStopping).Scan(&batchID, &status)
	if err != nil {
		if stderrors.Is(err, sql.ErrNoRows) {
			return HarnessFullAutoSnapshot{}, ErrFullAutoNotFound
		}
		return HarnessFullAutoSnapshot{}, errors.Errorf("lookup active full auto run: %w", err)
	}

	if status == FullAutoStatusRunning {
		if _, err := tx.ExecContext(ctx, `
			UPDATE harness_full_auto_runs
			SET status = ?, updated_at = ?
			WHERE id = ?
		`, FullAutoStatusStopping, now, batchID); err != nil {
			return HarnessFullAutoSnapshot{}, errors.Errorf("mark full auto stopping: %w", err)
		}
	}

	snap, err := loadFullAutoSnapshotByIDTx(ctx, tx, batchID)
	if err != nil {
		return HarnessFullAutoSnapshot{}, err
	}
	if _, err := insertProjectHarnessChangeLogTx(ctx, tx, pid, ChangeLogEventHarnessFullAutoUpdated, snap, now); err != nil {
		return HarnessFullAutoSnapshot{}, err
	}
	if err := tx.Commit(); err != nil {
		return HarnessFullAutoSnapshot{}, errors.Errorf("commit stop full auto: %w", err)
	}
	return snap, nil
}

// MarkFullAutoItemRunning marks a queued item as RUNNING inside its batch.
func (s *Store) MarkFullAutoItemRunning(ctx context.Context, batchID string, sessionID domain.SessionID) (HarnessFullAutoSnapshot, error) {
	now := time.Now().UTC().Truncate(time.Millisecond)
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return HarnessFullAutoSnapshot{}, errors.Errorf("begin mark full auto item running tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	if _, err := tx.ExecContext(ctx, `
		UPDATE harness_full_auto_items
		SET status = ?, block_reason = '', updated_at = ?
		WHERE batch_id = ? AND session_id = ? AND status != ?
	`, FullAutoItemRunning, now, batchID, strings.TrimSpace(string(sessionID)), FullAutoItemDone); err != nil {
		return HarnessFullAutoSnapshot{}, errors.Errorf("mark full auto item running: %w", err)
	}

	snap, err := loadFullAutoSnapshotByIDTx(ctx, tx, batchID)
	if err != nil {
		return HarnessFullAutoSnapshot{}, err
	}
	if snap.Run != nil {
		if _, err := insertProjectHarnessChangeLogTx(ctx, tx, string(snap.Run.ProjectID), ChangeLogEventHarnessFullAutoUpdated, snap, now); err != nil {
			return HarnessFullAutoSnapshot{}, err
		}
	}
	if err := tx.Commit(); err != nil {
		return HarnessFullAutoSnapshot{}, errors.Errorf("commit mark full auto item running: %w", err)
	}
	return snap, nil
}

// CompleteFullAutoItem updates an item's status and recalculates batch done/blocked counters atomically.
func (s *Store) CompleteFullAutoItem(ctx context.Context, batchID string, sessionID domain.SessionID, itemStatus, blockReason string) (HarnessFullAutoSnapshot, error) {
	now := time.Now().UTC().Truncate(time.Millisecond)
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return HarnessFullAutoSnapshot{}, errors.Errorf("begin complete full auto item tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	if _, err := tx.ExecContext(ctx, `
		UPDATE harness_full_auto_items
		SET status = ?, block_reason = ?, updated_at = ?
		WHERE batch_id = ? AND session_id = ?
	`, itemStatus, strings.TrimSpace(blockReason), now, batchID, strings.TrimSpace(string(sessionID))); err != nil {
		return HarnessFullAutoSnapshot{}, errors.Errorf("update full auto item: %w", err)
	}

	if _, err := tx.ExecContext(ctx, `
		UPDATE harness_full_auto_runs
		SET done_count = (SELECT COUNT(*) FROM harness_full_auto_items WHERE batch_id = ? AND status = ?),
		    blocked_count = (SELECT COUNT(*) FROM harness_full_auto_items WHERE batch_id = ? AND status = ?),
		    updated_at = ?
		WHERE id = ?
	`, batchID, FullAutoItemDone, batchID, FullAutoItemBlocked, now, batchID); err != nil {
		return HarnessFullAutoSnapshot{}, errors.Errorf("recompute full auto counts: %w", err)
	}

	snap, err := loadFullAutoSnapshotByIDTx(ctx, tx, batchID)
	if err != nil {
		return HarnessFullAutoSnapshot{}, err
	}
	if snap.Run != nil {
		if _, err := insertProjectHarnessChangeLogTx(ctx, tx, string(snap.Run.ProjectID), ChangeLogEventHarnessFullAutoUpdated, snap, now); err != nil {
			return HarnessFullAutoSnapshot{}, err
		}
	}
	if err := tx.Commit(); err != nil {
		return HarnessFullAutoSnapshot{}, errors.Errorf("commit complete full auto item: %w", err)
	}
	return snap, nil
}

// FinalizeHarnessFullAutoRun closes a batch (COMPLETED, STOPPED, or TIMED_OUT) and marks leftover PENDING items SKIPPED.
func (s *Store) FinalizeHarnessFullAutoRun(ctx context.Context, batchID, finalStatus string) (HarnessFullAutoSnapshot, error) {
	now := time.Now().UTC().Truncate(time.Millisecond)
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return HarnessFullAutoSnapshot{}, errors.Errorf("begin finalize full auto run tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	if _, err := tx.ExecContext(ctx, `
		UPDATE harness_full_auto_items
		SET status = ?, updated_at = ?
		WHERE batch_id = ? AND status IN (?, ?)
	`, FullAutoItemSkipped, now, batchID, FullAutoItemPending, FullAutoItemRunning); err != nil {
		return HarnessFullAutoSnapshot{}, errors.Errorf("skip pending full auto items: %w", err)
	}

	if _, err := tx.ExecContext(ctx, `
		UPDATE harness_full_auto_runs
		SET status = CASE WHEN status = ? THEN ? ELSE ? END, stopped_at = ?,
		    done_count = (SELECT COUNT(*) FROM harness_full_auto_items WHERE batch_id = ? AND status = ?),
		    blocked_count = (SELECT COUNT(*) FROM harness_full_auto_items WHERE batch_id = ? AND status = ?),
		    updated_at = ?
		WHERE id = ? AND status IN (?, ?)
	`, FullAutoStatusStopping, FullAutoStatusStopped, finalStatus, now, batchID, FullAutoItemDone, batchID, FullAutoItemBlocked, now,
		batchID, FullAutoStatusRunning, FullAutoStatusStopping); err != nil {
		return HarnessFullAutoSnapshot{}, errors.Errorf("finalize full auto run: %w", err)
	}

	snap, err := loadFullAutoSnapshotByIDTx(ctx, tx, batchID)
	if err != nil {
		return HarnessFullAutoSnapshot{}, err
	}
	if snap.Run != nil {
		if _, err := insertProjectHarnessChangeLogTx(ctx, tx, string(snap.Run.ProjectID), ChangeLogEventHarnessFullAutoUpdated, snap, now); err != nil {
			return HarnessFullAutoSnapshot{}, err
		}
	}
	if err := tx.Commit(); err != nil {
		return HarnessFullAutoSnapshot{}, errors.Errorf("commit finalize full auto run: %w", err)
	}
	return snap, nil
}

// MarkHarnessInitialExecDone records that the initial Executor implementation turn finished for a session.
func (s *Store) MarkHarnessInitialExecDone(ctx context.Context, sessionID domain.SessionID, revision string) error {
	sid := strings.TrimSpace(string(sessionID))
	now := time.Now().UTC().Truncate(time.Millisecond)
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return errors.Errorf("begin mark initial exec done tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	if _, err := tx.ExecContext(ctx, `
		INSERT INTO harness_review_states (session_id, initial_exec_done, current_revision, updated_at)
		VALUES (?, 1, ?, ?)
		ON CONFLICT(session_id) DO UPDATE SET
			initial_exec_done = 1,
			current_revision = CASE WHEN excluded.current_revision != '' THEN excluded.current_revision ELSE harness_review_states.current_revision END,
			updated_at = excluded.updated_at
	`, sid, strings.TrimSpace(revision), now); err != nil {
		return errors.Errorf("mark initial_exec_done for %s: %w", sid, err)
	}
	if err := tx.Commit(); err != nil {
		return errors.Errorf("commit mark initial_exec_done: %w", err)
	}
	return nil
}

// UpdateHarnessGrantBaseRevision updates a Grant's base_revision when a prior task on the same worktree handed off.
func (s *Store) UpdateHarnessGrantBaseRevision(ctx context.Context, sessionID domain.SessionID, baseRevision string) error {
	sid := strings.TrimSpace(string(sessionID))
	now := time.Now().UTC().Truncate(time.Millisecond)
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return errors.Errorf("begin update grant base revision tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	if _, err := tx.ExecContext(ctx, `
		UPDATE harness_session_grants
		SET base_revision = ?, updated_at = ?
		WHERE session_id = ?
	`, strings.TrimSpace(baseRevision), now, sid); err != nil {
		return errors.Errorf("update base_revision for %s: %w", sid, err)
	}
	if err := tx.Commit(); err != nil {
		return errors.Errorf("commit update grant base revision: %w", err)
	}
	return nil
}

// CheckHarnessWorktreeAvailable distinguishes live ownership from a prerequisite failure.
func (s *Store) CheckHarnessWorktreeAvailable(ctx context.Context, worktreePath string, excludeSessionID domain.SessionID) error {
	return checkHarnessWorktreeAvailable(ctx, s.readDB, worktreePath, excludeSessionID)
}

func checkHarnessWorktreeAvailable(ctx context.Context, qr fullAutoQueryer, worktreePath string, excludeSessionID domain.SessionID) error {
	wt := strings.TrimSpace(worktreePath)
	if wt == "" {
		return nil
	}
	ex := strings.TrimSpace(string(excludeSessionID))
	var blockingSessionID, activeRunID, reviewStatus string
	// Full Auto orders siblings by session ID. An inactive failure only blocks
	// successors; an active run always owns the worktree regardless of order.
	err := qr.QueryRowContext(ctx, `
		SELECT s.id, COALESCE(r.active_run_id, ''), COALESCE(r.review_status, '')
		FROM sessions s
		JOIN harness_review_states r ON r.session_id = s.id
		WHERE s.workspace_path = ? AND s.id != ?
		  AND (r.active_run_id != '' OR (s.is_terminated = 0 AND s.id < ? AND r.review_status IN (?, ?, ?, ?, ?)))
		ORDER BY (r.active_run_id != '') DESC, s.id
		LIMIT 1
	`, wt, ex, ex, HarnessReviewStatusNeedsYou, HarnessReviewStatusCTOArbitration, HarnessReviewStatusStale, HarnessReviewStatusQAFail, HarnessRoundStatusLintFail).Scan(&blockingSessionID, &activeRunID, &reviewStatus)
	if err != nil {
		if stderrors.Is(err, sql.ErrNoRows) {
			return nil
		}
		return errors.Errorf("check shared worktree state: %w", err)
	}
	if activeRunID != "" {
		return fmt.Errorf("%w: session %s", ErrWorktreeBusy, blockingSessionID)
	}
	return fmt.Errorf("%w: session %s (%s)", ErrWorktreeBlockedOrBusy, blockingSessionID, reviewStatus)
}

type fullAutoQueryer interface {
	QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
}

func loadFullAutoSnapshotByIDTx(ctx context.Context, tx *sql.Tx, batchID string) (HarnessFullAutoSnapshot, error) {
	return loadFullAutoSnapshotByID(ctx, tx, batchID)
}

func loadFullAutoSnapshotByID(ctx context.Context, qr fullAutoQueryer, batchID string) (HarnessFullAutoSnapshot, error) {
	var (
		run             HarnessFullAutoRun
		pid             string
		integrationSID  string
		roleSummaryJSON string
		deadlineAt      sql.NullTime
		stoppedAt       sql.NullTime
	)
	err := qr.QueryRowContext(ctx, `
		SELECT id, project_id, mode, duration_hours, status, started_at, deadline_at, stopped_at,
		       total_count, done_count, blocked_count, integration_session_id, role_summary_json, updated_at
		FROM harness_full_auto_runs
		WHERE id = ?
	`, batchID).Scan(
		&run.ID, &pid, &run.Mode, &run.DurationHours, &run.Status, &run.StartedAt,
		&deadlineAt, &stoppedAt, &run.TotalCount, &run.DoneCount, &run.BlockedCount,
		&integrationSID, &roleSummaryJSON, &run.UpdatedAt,
	)
	if err != nil {
		if stderrors.Is(err, sql.ErrNoRows) {
			return HarnessFullAutoSnapshot{}, ErrFullAutoNotFound
		}
		return HarnessFullAutoSnapshot{}, errors.Errorf("load full auto run %s: %w", batchID, err)
	}
	run.ProjectID = domain.ProjectID(pid)
	run.IntegrationSessionID = domain.SessionID(integrationSID)
	if deadlineAt.Valid {
		t := deadlineAt.Time
		run.DeadlineAt = &t
	}
	if stoppedAt.Valid {
		t := stoppedAt.Time
		run.StoppedAt = &t
	}
	if strings.TrimSpace(roleSummaryJSON) != "" && strings.TrimSpace(roleSummaryJSON) != "{}" {
		_ = json.Unmarshal([]byte(roleSummaryJSON), &run.RoleSummary)
	}

	rows, err := qr.QueryContext(ctx, `
		SELECT batch_id, session_id, worktree_path, seq_order, is_integration, status, block_reason, handoff_revision, updated_at
		FROM harness_full_auto_items
		WHERE batch_id = ?
		ORDER BY is_integration ASC, seq_order ASC, session_id ASC
	`, batchID)
	if err != nil {
		return HarnessFullAutoSnapshot{}, errors.Errorf("list full auto items %s: %w", batchID, err)
	}
	defer rows.Close()

	items := []HarnessFullAutoItem{}
	for rows.Next() {
		var (
			item    HarnessFullAutoItem
			sid     string
			intFlag int
		)
		if scanErr := rows.Scan(&item.BatchID, &sid, &item.WorktreePath, &item.SeqOrder, &intFlag, &item.Status, &item.BlockReason, &item.HandoffRevision, &item.UpdatedAt); scanErr != nil {
			return HarnessFullAutoSnapshot{}, errors.Errorf("scan full auto item: %w", scanErr)
		}
		item.SessionID = domain.SessionID(sid)
		item.IsIntegration = intFlag != 0
		items = append(items, item)
	}
	if err := rows.Err(); err != nil {
		return HarnessFullAutoSnapshot{}, err
	}
	return HarnessFullAutoSnapshot{Run: &run, Items: items}, nil
}

func insertProjectHarnessChangeLogTx(ctx context.Context, tx *sql.Tx, projectID, eventType string, payload any, createdAt time.Time) (int64, error) {
	pid := strings.TrimSpace(projectID)
	if pid == "" {
		return 0, nil
	}
	payloadBytes, err := json.Marshal(payload)
	if err != nil {
		return 0, errors.Errorf("marshal %s payload: %w", eventType, err)
	}
	res, err := tx.ExecContext(ctx, `
		INSERT INTO change_log (project_id, session_id, event_type, payload, created_at)
		VALUES (?, NULL, ?, ?, ?)
	`, pid, eventType, string(payloadBytes), createdAt.UTC())
	if err != nil {
		return 0, errors.Errorf("insert change_log %s: %w", eventType, err)
	}
	seq, _ := res.LastInsertId()
	return seq, nil
}

// PauseFullAutoItem returns a RUNNING item back to PENDING when Full Auto hits deadline or Stop cleanly,
// recording the stage/step where it paused so the next run resumes without leaving it stuck RUNNING.
func (s *Store) PauseFullAutoItem(ctx context.Context, batchID string, sessionID domain.SessionID, pausedStage string) (HarnessFullAutoSnapshot, error) {
	now := time.Now().UTC().Truncate(time.Millisecond)
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return HarnessFullAutoSnapshot{}, errors.Errorf("begin pause full auto item tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	note := "paused at boundary"
	if st := strings.TrimSpace(pausedStage); st != "" {
		note = "paused at " + st
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE harness_full_auto_items
		SET status = ?, block_reason = ?, updated_at = ?
		WHERE batch_id = ? AND session_id = ? AND status = ?
	`, FullAutoItemPending, note, now, batchID, strings.TrimSpace(string(sessionID)), FullAutoItemRunning); err != nil {
		return HarnessFullAutoSnapshot{}, errors.Errorf("pause full auto item: %w", err)
	}

	snap, err := loadFullAutoSnapshotByIDTx(ctx, tx, batchID)
	if err != nil {
		return HarnessFullAutoSnapshot{}, err
	}
	if snap.Run != nil {
		if _, err := insertProjectHarnessChangeLogTx(ctx, tx, string(snap.Run.ProjectID), ChangeLogEventHarnessFullAutoUpdated, snap, now); err != nil {
			return HarnessFullAutoSnapshot{}, err
		}
	}
	if err := tx.Commit(); err != nil {
		return HarnessFullAutoSnapshot{}, errors.Errorf("commit pause full auto item: %w", err)
	}
	return snap, nil
}

// MarkHarnessCheckpointRevision updates current_revision on a QA_PASS session after a Full Auto
// handoff commit so the stale watcher does not mark the completed task STALE.
func (s *Store) MarkHarnessCheckpointRevision(ctx context.Context, sessionID domain.SessionID, revision string) error {
	sid := strings.TrimSpace(string(sessionID))
	rev := strings.TrimSpace(revision)
	if sid == "" || rev == "" {
		return nil
	}
	now := time.Now().UTC().Truncate(time.Millisecond)
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return errors.Errorf("begin mark checkpoint revision tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	if _, err := tx.ExecContext(ctx, `
		UPDATE harness_review_states
		SET current_revision = ?, updated_at = ?
		WHERE session_id = ? AND review_status = ?
	`, rev, now, sid, HarnessReviewStatusQAPass); err != nil {
		return errors.Errorf("update checkpoint revision for %s: %w", sid, err)
	}
	if err := tx.Commit(); err != nil {
		return errors.Errorf("commit mark checkpoint revision: %w", err)
	}
	return nil
}

// SetFullAutoItemHandoffRevision persists the handoff commit SHA for a Full Auto item so
// startup recovery can restore base_revision for downstream tasks on the same worktree.
func (s *Store) SetFullAutoItemHandoffRevision(ctx context.Context, batchID string, sessionID domain.SessionID, handoffRevision string) error {
	bid := strings.TrimSpace(batchID)
	sid := strings.TrimSpace(string(sessionID))
	rev := strings.TrimSpace(handoffRevision)
	if bid == "" || sid == "" || rev == "" {
		return nil
	}
	now := time.Now().UTC().Truncate(time.Millisecond)
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return errors.Errorf("begin set full auto handoff revision tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	if _, err := tx.ExecContext(ctx, `
		UPDATE harness_full_auto_items
		SET handoff_revision = ?, updated_at = ?
		WHERE batch_id = ? AND session_id = ?
	`, rev, now, bid, sid); err != nil {
		return errors.Errorf("set full auto handoff revision for %s: %w", sid, err)
	}
	if err := tx.Commit(); err != nil {
		return errors.Errorf("commit set full auto handoff revision: %w", err)
	}
	return nil
}

// IsWorktreeOwnedBySibling reports whether a sibling session on the same worktree is
// actively running (harness active_run_id or active Full Auto item) or already owns
// currentWorktreeRev via a QA_PASS checkpoint.
func (s *Store) IsWorktreeOwnedBySibling(ctx context.Context, worktreePath string, excludeSessionID domain.SessionID, currentWorktreeRev string) (bool, error) {
	wt := strings.TrimSpace(worktreePath)
	if wt == "" {
		return false, nil
	}
	ex := strings.TrimSpace(string(excludeSessionID))
	rev := strings.TrimSpace(currentWorktreeRev)

	var hit int
	err := s.readDB.QueryRowContext(ctx, `
		SELECT 1
		FROM sessions s
		JOIN harness_review_states r ON r.session_id = s.id
		WHERE s.workspace_path = ? AND s.id != ?
		  AND (
			COALESCE(r.active_run_id, '') != ''
			OR (? != '' AND r.review_status = ? AND r.current_revision = ?)
		  )
		LIMIT 1
	`, wt, ex, rev, HarnessReviewStatusQAPass, rev).Scan(&hit)
	if err == nil {
		return true, nil
	}
	if !stderrors.Is(err, sql.ErrNoRows) {
		return false, errors.Errorf("check sibling session on worktree: %w", err)
	}

	err = s.readDB.QueryRowContext(ctx, `
		SELECT 1
		FROM harness_full_auto_items i
		JOIN harness_full_auto_runs r ON r.id = i.batch_id
		WHERE r.status IN (?, ?)
		  AND i.worktree_path = ?
		  AND i.session_id != ?
		  AND i.status = ?
		LIMIT 1
	`, FullAutoStatusRunning, FullAutoStatusStopping, wt, ex, FullAutoItemRunning).Scan(&hit)
	if err == nil {
		return true, nil
	}
	if !stderrors.Is(err, sql.ErrNoRows) {
		return false, errors.Errorf("check sibling full auto item on worktree: %w", err)
	}
	return false, nil
}

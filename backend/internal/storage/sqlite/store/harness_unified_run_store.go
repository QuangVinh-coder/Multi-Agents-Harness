package store

import (
	"context"
	"database/sql"
	"encoding/json"
	stderrors "errors"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
)

const (
	HarnessUnifiedPresetQuick      = "quick"
	HarnessUnifiedPresetStandard   = "standard"
	HarnessUnifiedPresetFullStudio = "full-studio"

	HarnessUnifiedRunModeStep       = "step"
	HarnessUnifiedRunModeUnattended = "unattended"

	HarnessUnifiedStatusRunning                 = "RUNNING"
	HarnessUnifiedStatusAwaitingStepApproval    = "AWAITING_STEP_APPROVAL"
	HarnessUnifiedStatusStopping                = "STOPPING"
	HarnessUnifiedStatusStopped                 = "STOPPED"
	HarnessUnifiedStatusCompleted               = "COMPLETED"
	HarnessUnifiedStatusCompletedWithQuarantine = "COMPLETED_WITH_QUARANTINE"
	HarnessUnifiedStatusFailed                  = "FAILED"
	HarnessUnifiedStatusTimedOut                = "TIMED_OUT"
	HarnessUnifiedStatusBudgetExceeded          = "BUDGET_EXCEEDED"
)

var ErrHarnessUnifiedRunNotFound = stderrors.New("harness unified run not found")

// IsValidHarnessUnifiedPreset reports whether preset is a supported V2 Unified Run preset.
func IsValidHarnessUnifiedPreset(preset string) bool {
	switch strings.ToLower(strings.TrimSpace(preset)) {
	case HarnessUnifiedPresetQuick, HarnessUnifiedPresetStandard, HarnessUnifiedPresetFullStudio:
		return true
	}
	return false
}

// IsValidHarnessUnifiedRunMode reports whether runMode is a supported V2 Unified Run mode.
func IsValidHarnessUnifiedRunMode(runMode string) bool {
	switch strings.ToLower(strings.TrimSpace(runMode)) {
	case HarnessUnifiedRunModeStep, HarnessUnifiedRunModeUnattended:
		return true
	}
	return false
}

// IsValidHarnessUnifiedStatus reports whether status is a valid V2 Unified Run lifecycle state.
func IsValidHarnessUnifiedStatus(status string) bool {
	switch strings.ToUpper(strings.TrimSpace(status)) {
	case HarnessUnifiedStatusRunning, HarnessUnifiedStatusAwaitingStepApproval,
		HarnessUnifiedStatusStopping, HarnessUnifiedStatusStopped,
		HarnessUnifiedStatusCompleted, HarnessUnifiedStatusCompletedWithQuarantine,
		HarnessUnifiedStatusFailed, HarnessUnifiedStatusTimedOut, HarnessUnifiedStatusBudgetExceeded:
		return true
	}
	return false
}

// IsActiveHarnessUnifiedStatus reports whether a Unified Run is still active or awaiting step approval.
func IsActiveHarnessUnifiedStatus(status string) bool {
	switch strings.ToUpper(strings.TrimSpace(status)) {
	case HarnessUnifiedStatusRunning, HarnessUnifiedStatusAwaitingStepApproval, HarnessUnifiedStatusStopping:
		return true
	}
	return false
}

// HarnessUnifiedRun stores durable V2 Unified DAG Engine run state across presets, modes, and restarts.
type HarnessUnifiedRun struct {
	BatchID              string                       `json:"batchId"`
	ProjectID            domain.ProjectID             `json:"projectId"`
	PackID               string                       `json:"packId,omitempty"`
	Preset               string                       `json:"preset"`
	RunMode              string                       `json:"runMode"`
	Status               string                       `json:"status"`
	CurrentPhase         int                          `json:"currentPhase"`
	CompletedPhase       int                          `json:"completedPhase"`
	PausedAtPhase        int                          `json:"pausedAtPhase"`
	SelectedSessionIDs   []domain.SessionID           `json:"selectedSessionIds"`
	IntegrationSessionID domain.SessionID             `json:"integrationSessionId,omitempty"`
	DeadlineAt           *time.Time                   `json:"deadlineAt,omitempty"`
	MaxRepairIterations  int                          `json:"maxRepairIterations"`
	MaxTokenBudget       int                          `json:"maxTokenBudget"`
	TokensUsed           int                          `json:"tokensUsed"`
	QuarantineOnStuck    bool                         `json:"quarantineOnStuck"`
	RoleSummary          map[string]HarnessRoleConfig `json:"roleSummary,omitempty"`
	FinalRevision        string                       `json:"finalRevision,omitempty"`
	ErrorMessage         string                       `json:"errorMessage,omitempty"`
	StartedAt            time.Time                    `json:"startedAt"`
	StoppedAt            *time.Time                   `json:"stoppedAt,omitempty"`
	FinishedAt           *time.Time                   `json:"finishedAt,omitempty"`
	UpdatedAt            time.Time                    `json:"updatedAt"`
}

// UpsertHarnessUnifiedRunInput supplies parameters to create or replace a Unified Run record.
type UpsertHarnessUnifiedRunInput struct {
	BatchID              string
	ProjectID            domain.ProjectID
	PackID               string
	Preset               string
	RunMode              string
	Status               string
	CurrentPhase         int
	CompletedPhase       int
	PausedAtPhase        int
	SelectedSessionIDs   []domain.SessionID
	IntegrationSessionID domain.SessionID
	DeadlineAt           *time.Time
	MaxRepairIterations  int
	MaxTokenBudget       int
	TokensUsed           int
	QuarantineOnStuck    bool
	RoleSummary          map[string]HarnessRoleConfig
	FinalRevision        string
	ErrorMessage         string
	StartedAt            *time.Time
	StoppedAt            *time.Time
	FinishedAt           *time.Time
}

// UpdateHarnessUnifiedRunStateInput supplies partial mutable runtime updates for an existing Unified Run.
type UpdateHarnessUnifiedRunStateInput struct {
	BatchID        string
	RunMode        *string
	Status         *string
	CurrentPhase   *int
	CompletedPhase *int
	PausedAtPhase  *int
	TokensUsed     *int
	AddTokensUsed  int
	FinalRevision  *string
	ErrorMessage   *string
	DeadlineAt     *time.Time
	StoppedAt      *time.Time
	FinishedAt     *time.Time
}

const harnessUnifiedRunColumns = `batch_id, project_id, pack_id, preset, run_mode, status,
	current_phase, completed_phase, paused_at_phase, selected_session_ids_json, integration_session_id,
	deadline_at, max_repair_iterations, max_token_budget, tokens_used, quarantine_on_stuck,
	role_summary_json, final_revision, error_message, started_at, stopped_at, finished_at, updated_at`

// UpsertHarnessUnifiedRun persists a Unified Run record and emits harness_unified_run_updated atomically.
func (s *Store) UpsertHarnessUnifiedRun(ctx context.Context, in UpsertHarnessUnifiedRunInput) (HarnessUnifiedRun, error) {
	pid := strings.TrimSpace(string(in.ProjectID))
	if pid == "" {
		return HarnessUnifiedRun{}, errors.New("projectId is required")
	}
	bid := strings.TrimSpace(in.BatchID)
	if bid == "" {
		bid = uuid.NewString()
	}
	preset := strings.ToLower(strings.TrimSpace(in.Preset))
	if preset == "" {
		preset = HarnessUnifiedPresetFullStudio
	}
	if !IsValidHarnessUnifiedPreset(preset) {
		return HarnessUnifiedRun{}, errors.Errorf("invalid unified run preset %q", in.Preset)
	}
	runMode := strings.ToLower(strings.TrimSpace(in.RunMode))
	if runMode == "" {
		runMode = HarnessUnifiedRunModeStep
	}
	if !IsValidHarnessUnifiedRunMode(runMode) {
		return HarnessUnifiedRun{}, errors.Errorf("invalid unified run mode %q", in.RunMode)
	}
	status := strings.ToUpper(strings.TrimSpace(in.Status))
	if status == "" {
		status = HarnessUnifiedStatusRunning
	}
	if !IsValidHarnessUnifiedStatus(status) {
		return HarnessUnifiedRun{}, errors.Errorf("invalid unified run status %q", in.Status)
	}
	if in.MaxTokenBudget < 0 {
		return HarnessUnifiedRun{}, errors.New("maxTokenBudget must be >= 0")
	}
	currentPhase := in.CurrentPhase
	if currentPhase <= 0 {
		if preset == HarnessUnifiedPresetQuick {
			currentPhase = HarnessDAGPhaseNoSpecialistExec
		} else {
			currentPhase = HarnessDAGPhaseNoIntakeDAG
		}
	}
	maxRepair := in.MaxRepairIterations
	if maxRepair <= 0 {
		maxRepair = HarnessDefaultMaxRepairIterations
	}
	tokensUsed := max(in.TokensUsed, 0)
	selectedBytes, _ := json.Marshal(normalizeSessionIDSlice(in.SelectedSessionIDs))
	roleSummaryJSON := "{}"
	if len(in.RoleSummary) > 0 {
		if b, err := json.Marshal(in.RoleSummary); err == nil {
			roleSummaryJSON = string(b)
		}
	}
	quarantineInt := boolToInt(in.QuarantineOnStuck)
	now := time.Now().UTC().Truncate(time.Millisecond)
	startedAt := now
	if in.StartedAt != nil && !in.StartedAt.IsZero() {
		startedAt = in.StartedAt.UTC().Truncate(time.Millisecond)
	}

	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return HarnessUnifiedRun{}, errors.Errorf("begin upsert unified run tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	_, err = tx.ExecContext(ctx, `
		INSERT INTO harness_unified_runs (
			batch_id, project_id, pack_id, preset, run_mode, status,
			current_phase, completed_phase, paused_at_phase, selected_session_ids_json, integration_session_id,
			deadline_at, max_repair_iterations, max_token_budget, tokens_used, quarantine_on_stuck,
			role_summary_json, final_revision, error_message, started_at, stopped_at, finished_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(batch_id) DO UPDATE SET
			pack_id = excluded.pack_id, preset = excluded.preset, run_mode = excluded.run_mode,
			status = excluded.status, current_phase = excluded.current_phase,
			completed_phase = excluded.completed_phase, paused_at_phase = excluded.paused_at_phase,
			selected_session_ids_json = excluded.selected_session_ids_json,
			integration_session_id = excluded.integration_session_id,
			deadline_at = excluded.deadline_at, max_repair_iterations = excluded.max_repair_iterations,
			max_token_budget = excluded.max_token_budget, tokens_used = excluded.tokens_used,
			quarantine_on_stuck = excluded.quarantine_on_stuck, role_summary_json = excluded.role_summary_json,
			final_revision = excluded.final_revision, error_message = excluded.error_message,
			stopped_at = excluded.stopped_at, finished_at = excluded.finished_at, updated_at = excluded.updated_at
	`, bid, pid, strings.ToLower(strings.TrimSpace(in.PackID)), preset, runMode, status,
		currentPhase, in.CompletedPhase, in.PausedAtPhase, string(selectedBytes), strings.TrimSpace(string(in.IntegrationSessionID)),
		nullableUTCTime(in.DeadlineAt), maxRepair, in.MaxTokenBudget, tokensUsed, quarantineInt,
		roleSummaryJSON, strings.TrimSpace(in.FinalRevision), strings.TrimSpace(in.ErrorMessage),
		startedAt, nullableUTCTime(in.StoppedAt), nullableUTCTime(in.FinishedAt), now)
	if err != nil {
		return HarnessUnifiedRun{}, errors.Errorf("upsert unified run %s: %w", bid, err)
	}
	loaded, err := loadUnifiedRunQuery(ctx, tx, bid)
	if err != nil {
		return HarnessUnifiedRun{}, err
	}
	if _, err := insertProjectHarnessChangeLogTx(ctx, tx, pid, ChangeLogEventHarnessUnifiedRunUpdated, loaded, now); err != nil {
		return HarnessUnifiedRun{}, err
	}
	if err := tx.Commit(); err != nil {
		return HarnessUnifiedRun{}, errors.Errorf("commit upsert unified run %s: %w", bid, err)
	}
	return loaded, nil
}

// GetHarnessUnifiedRun loads one Unified Run by batchID.
func (s *Store) GetHarnessUnifiedRun(ctx context.Context, batchID string) (HarnessUnifiedRun, error) {
	bid := strings.TrimSpace(batchID)
	if bid == "" {
		return HarnessUnifiedRun{}, ErrHarnessUnifiedRunNotFound
	}
	return loadUnifiedRunQuery(ctx, s.readDB, bid)
}

// ListHarnessUnifiedRuns lists Unified Runs for projectID (or all projects when empty), newest updated first.
func (s *Store) ListHarnessUnifiedRuns(ctx context.Context, projectID domain.ProjectID, limit int) ([]HarnessUnifiedRun, error) {
	pid := strings.TrimSpace(string(projectID))
	if limit <= 0 {
		limit = 50
	}
	if pid != "" {
		return s.queryUnifiedRuns(ctx, `SELECT `+harnessUnifiedRunColumns+` FROM harness_unified_runs WHERE project_id = ? ORDER BY updated_at DESC, started_at DESC, batch_id ASC LIMIT ?`, pid, limit)
	}
	return s.queryUnifiedRuns(ctx, `SELECT `+harnessUnifiedRunColumns+` FROM harness_unified_runs ORDER BY updated_at DESC, started_at DESC, batch_id ASC LIMIT ?`, limit)
}

// ListActiveHarnessUnifiedRuns lists RUNNING, AWAITING_STEP_APPROVAL, and STOPPING Unified Runs.
func (s *Store) ListActiveHarnessUnifiedRuns(ctx context.Context, projectID domain.ProjectID) ([]HarnessUnifiedRun, error) {
	pid := strings.TrimSpace(string(projectID))
	if pid != "" {
		return s.queryUnifiedRuns(ctx, `SELECT `+harnessUnifiedRunColumns+` FROM harness_unified_runs WHERE project_id = ? AND status IN (?, ?, ?) ORDER BY started_at ASC, batch_id ASC`,
			pid, HarnessUnifiedStatusRunning, HarnessUnifiedStatusAwaitingStepApproval, HarnessUnifiedStatusStopping)
	}
	return s.queryUnifiedRuns(ctx, `SELECT `+harnessUnifiedRunColumns+` FROM harness_unified_runs WHERE status IN (?, ?, ?) ORDER BY started_at ASC, batch_id ASC`,
		HarnessUnifiedStatusRunning, HarnessUnifiedStatusAwaitingStepApproval, HarnessUnifiedStatusStopping)
}

// UpdateHarnessUnifiedRunState applies a partial atomic state transition to an existing Unified Run
// and emits harness_unified_run_updated inside the same transaction.
func (s *Store) UpdateHarnessUnifiedRunState(ctx context.Context, in UpdateHarnessUnifiedRunStateInput) (HarnessUnifiedRun, error) {
	bid := strings.TrimSpace(in.BatchID)
	if bid == "" {
		return HarnessUnifiedRun{}, errors.New("batchId is required")
	}
	now := time.Now().UTC().Truncate(time.Millisecond)
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return HarnessUnifiedRun{}, errors.Errorf("begin update unified run state tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	cur, err := loadUnifiedRunQuery(ctx, tx, bid)
	if err != nil {
		return HarnessUnifiedRun{}, err
	}
	if err := applyUnifiedRunStatePatch(&cur, in); err != nil {
		return HarnessUnifiedRun{}, err
	}

	_, err = tx.ExecContext(ctx, `
		UPDATE harness_unified_runs
		SET run_mode = ?, status = ?, current_phase = ?, completed_phase = ?, paused_at_phase = ?,
		    tokens_used = ?, final_revision = ?, error_message = ?,
		    deadline_at = ?, stopped_at = ?, finished_at = ?, updated_at = ?
		WHERE batch_id = ?
	`, cur.RunMode, cur.Status, cur.CurrentPhase, cur.CompletedPhase, cur.PausedAtPhase,
		cur.TokensUsed, cur.FinalRevision, cur.ErrorMessage,
		nullableUTCTime(cur.DeadlineAt), nullableUTCTime(cur.StoppedAt), nullableUTCTime(cur.FinishedAt), now, bid)
	if err != nil {
		return HarnessUnifiedRun{}, errors.Errorf("update unified run state %s: %w", bid, err)
	}
	updated, err := loadUnifiedRunQuery(ctx, tx, bid)
	if err != nil {
		return HarnessUnifiedRun{}, err
	}
	if _, err := insertProjectHarnessChangeLogTx(ctx, tx, string(updated.ProjectID), ChangeLogEventHarnessUnifiedRunUpdated, updated, now); err != nil {
		return HarnessUnifiedRun{}, err
	}
	if err := tx.Commit(); err != nil {
		return HarnessUnifiedRun{}, errors.Errorf("commit update unified run %s: %w", bid, err)
	}
	return updated, nil
}

func applyUnifiedRunStatePatch(cur *HarnessUnifiedRun, in UpdateHarnessUnifiedRunStateInput) error {
	if in.RunMode != nil {
		mode := strings.ToLower(strings.TrimSpace(*in.RunMode))
		if !IsValidHarnessUnifiedRunMode(mode) {
			return errors.Errorf("invalid unified run mode %q", *in.RunMode)
		}
		cur.RunMode = mode
	}
	if in.Status != nil {
		st := strings.ToUpper(strings.TrimSpace(*in.Status))
		if !IsValidHarnessUnifiedStatus(st) {
			return errors.Errorf("invalid unified run status %q", *in.Status)
		}
		cur.Status = st
	}
	if in.CurrentPhase != nil {
		cur.CurrentPhase = *in.CurrentPhase
	}
	if in.CompletedPhase != nil {
		cur.CompletedPhase = *in.CompletedPhase
	}
	if in.PausedAtPhase != nil {
		cur.PausedAtPhase = *in.PausedAtPhase
	}
	if in.TokensUsed != nil {
		cur.TokensUsed = max(*in.TokensUsed, 0)
	}
	if in.AddTokensUsed != 0 {
		cur.TokensUsed = max(cur.TokensUsed+in.AddTokensUsed, 0)
	}
	if in.FinalRevision != nil {
		cur.FinalRevision = strings.TrimSpace(*in.FinalRevision)
	}
	if in.ErrorMessage != nil {
		cur.ErrorMessage = strings.TrimSpace(*in.ErrorMessage)
	}
	if in.DeadlineAt != nil {
		cur.DeadlineAt = utcTimePtr(in.DeadlineAt)
	}
	if in.StoppedAt != nil {
		cur.StoppedAt = utcTimePtr(in.StoppedAt)
	}
	if in.FinishedAt != nil {
		cur.FinishedAt = utcTimePtr(in.FinishedAt)
	}
	return nil
}

func (s *Store) queryUnifiedRuns(ctx context.Context, query string, args ...any) ([]HarnessUnifiedRun, error) {
	rows, err := s.readDB.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, errors.Errorf("query unified runs: %w", err)
	}
	defer rows.Close()
	out := []HarnessUnifiedRun{}
	for rows.Next() {
		r, scanErr := scanUnifiedRun(rows)
		if scanErr != nil {
			return nil, errors.Errorf("scan unified run: %w", scanErr)
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

func loadUnifiedRunQuery(ctx context.Context, qr reviewQueryRower, bid string) (HarnessUnifiedRun, error) {
	r, err := scanUnifiedRun(qr.QueryRowContext(ctx, `SELECT `+harnessUnifiedRunColumns+` FROM harness_unified_runs WHERE batch_id = ?`, bid))
	if err != nil {
		if stderrors.Is(err, sql.ErrNoRows) {
			return HarnessUnifiedRun{}, ErrHarnessUnifiedRunNotFound
		}
		return HarnessUnifiedRun{}, errors.Errorf("load unified run %s: %w", bid, err)
	}
	return r, nil
}

func scanUnifiedRun(scanner reviewScanner) (HarnessUnifiedRun, error) {
	var (
		r                                      HarnessUnifiedRun
		rawPID, rawIntSID, selJSON, rolesJSON  string
		quarantineInt                          int
		deadlineAt, stoppedAt, finishedAt      sql.NullTime
	)
	if err := scanner.Scan(
		&r.BatchID, &rawPID, &r.PackID, &r.Preset, &r.RunMode, &r.Status,
		&r.CurrentPhase, &r.CompletedPhase, &r.PausedAtPhase, &selJSON, &rawIntSID,
		&deadlineAt, &r.MaxRepairIterations, &r.MaxTokenBudget, &r.TokensUsed, &quarantineInt,
		&rolesJSON, &r.FinalRevision, &r.ErrorMessage, &r.StartedAt, &stoppedAt, &finishedAt, &r.UpdatedAt,
	); err != nil {
		return HarnessUnifiedRun{}, err
	}
	r.ProjectID = domain.ProjectID(rawPID)
	r.IntegrationSessionID = domain.SessionID(rawIntSID)
	r.QuarantineOnStuck = quarantineInt != 0
	rawSelected := unmarshalStringSliceOrDefault(selJSON, []string{})
	r.SelectedSessionIDs = make([]domain.SessionID, 0, len(rawSelected))
	for _, sid := range rawSelected {
		if trimmed := strings.TrimSpace(sid); trimmed != "" {
			r.SelectedSessionIDs = append(r.SelectedSessionIDs, domain.SessionID(trimmed))
		}
	}
	r.DeadlineAt = nullTimeToPtr(deadlineAt)
	r.StoppedAt = nullTimeToPtr(stoppedAt)
	r.FinishedAt = nullTimeToPtr(finishedAt)
	if trimmed := strings.TrimSpace(rolesJSON); trimmed != "" && trimmed != "{}" {
		_ = json.Unmarshal([]byte(trimmed), &r.RoleSummary)
	}
	return r, nil
}

func normalizeSessionIDSlice(in []domain.SessionID) []string {
	out := make([]string, 0, len(in))
	seen := make(map[string]struct{}, len(in))
	for _, sid := range in {
		clean := strings.TrimSpace(string(sid))
		if clean == "" {
			continue
		}
		if _, dup := seen[clean]; dup {
			continue
		}
		seen[clean] = struct{}{}
		out = append(out, clean)
	}
	return out
}

func boolToInt(v bool) int {
	if v {
		return 1
	}
	return 0
}

func utcTimePtr(t *time.Time) *time.Time {
	if t == nil || t.IsZero() {
		return nil
	}
	v := t.UTC().Truncate(time.Millisecond)
	return &v
}

func nullableUTCTime(t *time.Time) any {
	if t == nil || t.IsZero() {
		return nil
	}
	return t.UTC().Truncate(time.Millisecond)
}

func nullTimeToPtr(nt sql.NullTime) *time.Time {
	if !nt.Valid {
		return nil
	}
	t := nt.Time
	return &t
}

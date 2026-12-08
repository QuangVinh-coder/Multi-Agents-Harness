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
	HarnessRoleScopeApp     = "APP"
	HarnessRoleScopeProject = "PROJECT"
	HarnessRoleScopeSession = "SESSION"

	HarnessAppScopeDefaultID = "default"

	HarnessStageIdle   = "IDLE"
	HarnessStageLint   = "LINT"
	HarnessStageReview = "REVIEW"
	HarnessStageQA     = "QA"

	HarnessRoundStatusRunning     = "RUNNING"
	HarnessRoundStatusPass        = "PASS"
	HarnessRoundStatusFail        = "FAIL"
	HarnessRoundStatusLintFail    = "LINT_FAIL"
	HarnessRoundStatusQAFail      = "QA_FAIL"
	HarnessRoundStatusInterrupted = "INTERRUPTED"

	HarnessMaxLintAttempts = 2
	HarnessEscalationCap   = 2
)

var (
	ErrHarnessRoleConfigNotFound = stderrors.New("harness role config not found")
	ErrHarnessRoleSameModel      = stderrors.New("reviewer must not share the same provider and model as author")
	ErrHarnessRunBusy            = stderrors.New("harness review run already active for session")
	ErrHarnessStaleRun           = stderrors.New("harness review run is stale or revision changed")
)

// HarnessRoleConfig stores role routing and fallback settings at APP, PROJECT, or SESSION scope.
type HarnessRoleConfig struct {
	ScopeType string    `json:"scopeType"`
	ScopeID   string    `json:"scopeId"`
	Role      string    `json:"role"`
	Provider  string    `json:"provider"`
	Model     string    `json:"model"`
	Effort    string    `json:"effort"`
	Fallbacks []string  `json:"fallbacks"`
	UpdatedAt time.Time `json:"updatedAt"`
}

// UpsertRoleConfigInput supplies fields to create or update a scoped role configuration.
type UpsertRoleConfigInput struct {
	ScopeType string
	ScopeID   string
	Role      string
	Provider  string
	Model     string
	Effort    string
	Fallbacks []string
}

// HarnessReviewFinding represents a single structured finding produced during a review or QA round.
type HarnessReviewFinding struct {
	ID          string `json:"id,omitempty"`
	Severity    string `json:"severity,omitempty"`
	Tier        string `json:"tier,omitempty"`
	File        string `json:"file,omitempty"`
	Line        int    `json:"line,omitempty"`
	Title       string `json:"title,omitempty"`
	Description string `json:"description,omitempty"`
	Suggestion  string `json:"suggestion,omitempty"`
}

// HarnessReviewState holds the persistent M2 review loop lock and counters for one session.
type HarnessReviewState struct {
	SessionID        domain.SessionID `json:"sessionId"`
	ActiveRunID      string           `json:"activeRunId"`
	ActivePID        int              `json:"activePid"`
	ActiveStage      string           `json:"activeStage"`
	LintAttempts     int              `json:"lintAttempts"`
	QAFailCount      int              `json:"qaFailCount"`
	CurrentRevision  string           `json:"currentRevision"`
	LastLintDigest   string           `json:"lastLintDigest"`
	LintCmd          string           `json:"lintCmd"`
	TestCmd          string           `json:"testCmd"`
	EscalationLocked bool             `json:"escalationLocked"`
	UpdatedAt        time.Time        `json:"updatedAt"`
}

// HarnessReviewRound records one execution/review/QA round for a session and revision.
type HarnessReviewRound struct {
	ID               string                 `json:"id"`
	SessionID        domain.SessionID       `json:"sessionId"`
	RunID            string                 `json:"runId"`
	Stage            string                 `json:"stage"`
	RoundNo          int                    `json:"roundNo"`
	Revision         string                 `json:"revision"`
	Status           string                 `json:"status"`
	ExecutorProvider string                 `json:"executorProvider"`
	ExecutorModel    string                 `json:"executorModel"`
	ReviewerProvider string                 `json:"reviewerProvider"`
	ReviewerModel    string                 `json:"reviewerModel"`
	Summary          string                 `json:"summary"`
	Findings         []HarnessReviewFinding `json:"findings"`
	LintOutput       string                 `json:"lintOutput"`
	StartedAt        time.Time              `json:"startedAt"`
	FinishedAt       *time.Time             `json:"finishedAt,omitempty"`
}

// HarnessReviewSnapshot bundles the current review state and round history for a session.
type HarnessReviewSnapshot struct {
	State  HarnessReviewState   `json:"state"`
	Rounds []HarnessReviewRound `json:"rounds"`
}

// AcquireHarnessRunInput specifies parameters to lock a session and start a new review round.
type AcquireHarnessRunInput struct {
	SessionID        domain.SessionID
	RunID            string
	Stage            string
	Revision         string
	PID              int
	LintCmd          string
	TestCmd          string
	ExecutorProvider string
	ExecutorModel    string
	ReviewerProvider string
	ReviewerModel    string
}

// CompleteHarnessRunInput specifies parameters to finalize an active review round.
type CompleteHarnessRunInput struct {
	SessionID        domain.SessionID
	RunID            string
	ExpectedRevision string
	Status           string
	Summary          string
	Findings         []HarnessReviewFinding
	LintOutput       string
	LintDigest       string
}

// CheckRoleIndependence enforces TW-02/TW-11 role independence by rejecting identical provider and model pairs.
func CheckRoleIndependence(authorProvider, authorModel, reviewerProvider, reviewerModel string) error {
	ap := strings.ToLower(strings.TrimSpace(authorProvider))
	am := strings.ToLower(strings.TrimSpace(authorModel))
	rp := strings.ToLower(strings.TrimSpace(reviewerProvider))
	rm := strings.ToLower(strings.TrimSpace(reviewerModel))
	if am == "" || rm == "" {
		return nil
	}
	if ap == rp && am == rm {
		return fmt.Errorf("%w: %s/%s", ErrHarnessRoleSameModel, reviewerProvider, reviewerModel)
	}
	return nil
}

// UpsertRoleConfig creates or updates a role configuration at APP, PROJECT, or SESSION scope.
func (s *Store) UpsertRoleConfig(ctx context.Context, in UpsertRoleConfigInput) (HarnessRoleConfig, error) {
	scopeType := normalizeRoleScopeType(in.ScopeType)
	scopeID := normalizeRoleScopeID(scopeType, in.ScopeID)
	role := strings.ToUpper(strings.TrimSpace(in.Role))
	if scopeType == "" || role == "" {
		return HarnessRoleConfig{}, errors.New("scopeType and role are required")
	}
	if scopeType != HarnessRoleScopeApp && scopeID == "" {
		return HarnessRoleConfig{}, errors.Errorf("scopeId is required for scopeType %s", scopeType)
	}

	fallbacks := normalizeStringSlice(in.Fallbacks)
	fallbacksBytes, err := json.Marshal(fallbacks)
	if err != nil {
		return HarnessRoleConfig{}, errors.Errorf("marshal fallbacks: %w", err)
	}
	now := time.Now().UTC().Truncate(time.Millisecond)

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	_, err = s.writeDB.ExecContext(ctx, `
		INSERT INTO harness_role_configs (
			scope_type, scope_id, role, provider, model, effort, fallbacks_json, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(scope_type, scope_id, role) DO UPDATE SET
			provider = excluded.provider,
			model = excluded.model,
			effort = excluded.effort,
			fallbacks_json = excluded.fallbacks_json,
			updated_at = excluded.updated_at
	`,
		scopeType,
		scopeID,
		role,
		strings.TrimSpace(in.Provider),
		strings.TrimSpace(in.Model),
		strings.TrimSpace(in.Effort),
		string(fallbacksBytes),
		now,
	)
	if err != nil {
		return HarnessRoleConfig{}, errors.Errorf("upsert role config %s/%s/%s: %w", scopeType, scopeID, role, err)
	}

	return HarnessRoleConfig{
		ScopeType: scopeType,
		ScopeID:   scopeID,
		Role:      role,
		Provider:  strings.TrimSpace(in.Provider),
		Model:     strings.TrimSpace(in.Model),
		Effort:    strings.TrimSpace(in.Effort),
		Fallbacks: fallbacks,
		UpdatedAt: now,
	}, nil
}

// ListRoleConfigs lists stored role configurations optionally filtered by scopeType and scopeID.
func (s *Store) ListRoleConfigs(ctx context.Context, scopeType, scopeID string) ([]HarnessRoleConfig, error) {
	normType := normalizeRoleScopeType(scopeType)
	normID := strings.TrimSpace(scopeID)

	var (
		query strings.Builder
		args  []any
	)
	query.WriteString(`
		SELECT scope_type, scope_id, role, provider, model, effort, fallbacks_json, updated_at
		FROM harness_role_configs
		WHERE 1=1
	`)
	if normType != "" {
		query.WriteString(" AND scope_type = ?")
		args = append(args, normType)
	}
	if normID != "" {
		query.WriteString(" AND scope_id = ?")
		args = append(args, normID)
	}
	query.WriteString(" ORDER BY scope_type ASC, scope_id ASC, role ASC")

	rows, err := s.readDB.QueryContext(ctx, query.String(), args...)
	if err != nil {
		return nil, errors.Errorf("list role configs: %w", err)
	}
	defer rows.Close()

	var out []HarnessRoleConfig
	for rows.Next() {
		cfg, scanErr := scanRoleConfig(rows)
		if scanErr != nil {
			return nil, errors.Errorf("scan role config: %w", scanErr)
		}
		out = append(out, cfg)
	}
	if err := rows.Err(); err != nil {
		return nil, errors.Errorf("iterate role configs: %w", err)
	}
	return out, nil
}

// ResolveRoleConfig resolves the effective role configuration using APP -> PROJECT -> SESSION inheritance.
func (s *Store) ResolveRoleConfig(ctx context.Context, projectID, sessionID, role string) (HarnessRoleConfig, error) {
	normRole := strings.ToUpper(strings.TrimSpace(role))
	if normRole == "" {
		return HarnessRoleConfig{}, errors.New("role is required")
	}

	type scopeTarget struct {
		scopeType string
		scopeID   string
	}
	targets := []scopeTarget{
		{scopeType: HarnessRoleScopeApp, scopeID: HarnessAppScopeDefaultID},
	}
	if pid := strings.TrimSpace(projectID); pid != "" {
		targets = append(targets, scopeTarget{scopeType: HarnessRoleScopeProject, scopeID: pid})
	}
	if sid := strings.TrimSpace(sessionID); sid != "" {
		targets = append(targets, scopeTarget{scopeType: HarnessRoleScopeSession, scopeID: sid})
	}

	var (
		resolved HarnessRoleConfig
		found    bool
	)
	for _, target := range targets {
		row := s.readDB.QueryRowContext(ctx, `
			SELECT scope_type, scope_id, role, provider, model, effort, fallbacks_json, updated_at
			FROM harness_role_configs
			WHERE scope_type = ? AND scope_id = ? AND role = ?
		`, target.scopeType, target.scopeID, normRole)

		cfg, err := scanRoleConfig(row)
		if err != nil {
			if stderrors.Is(err, sql.ErrNoRows) {
				continue
			}
			return HarnessRoleConfig{}, errors.Errorf("resolve role config %s/%s/%s: %w", target.scopeType, target.scopeID, normRole, err)
		}

		if !found {
			resolved = cfg
			found = true
			continue
		}
		resolved.ScopeType = cfg.ScopeType
		resolved.ScopeID = cfg.ScopeID
		resolved.UpdatedAt = cfg.UpdatedAt
		if cfg.Provider != "" {
			resolved.Provider = cfg.Provider
		}
		if cfg.Model != "" {
			resolved.Model = cfg.Model
		}
		if cfg.Effort != "" {
			resolved.Effort = cfg.Effort
		}
		if len(cfg.Fallbacks) > 0 {
			resolved.Fallbacks = cfg.Fallbacks
		}
	}

	if !found {
		return HarnessRoleConfig{}, ErrHarnessRoleConfigNotFound
	}
	return resolved, nil
}

// AcquireHarnessRun acquires the per-session review lock inside a write transaction and inserts a RUNNING round.
func (s *Store) AcquireHarnessRun(ctx context.Context, in AcquireHarnessRunInput) (HarnessReviewRound, error) {
	sessionID := strings.TrimSpace(string(in.SessionID))
	runID := strings.TrimSpace(in.RunID)
	stage := strings.ToUpper(strings.TrimSpace(in.Stage))
	revision := strings.TrimSpace(in.Revision)
	if sessionID == "" || runID == "" || stage == "" || revision == "" {
		return HarnessReviewRound{}, errors.New("sessionId, runId, stage, and revision are required")
	}
	now := time.Now().UTC().Truncate(time.Millisecond)

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return HarnessReviewRound{}, errors.Errorf("begin acquire harness run tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	state, found, err := loadReviewStateTx(ctx, tx, sessionID)
	if err != nil {
		return HarnessReviewRound{}, errors.Errorf("load harness review state %s: %w", sessionID, err)
	}
	if found && state.ActiveRunID != "" {
		return HarnessReviewRound{}, ErrHarnessRunBusy
	}

	lintCmd := strings.TrimSpace(in.LintCmd)
	if lintCmd == "" && found {
		lintCmd = state.LintCmd
	}
	testCmd := strings.TrimSpace(in.TestCmd)
	if testCmd == "" && found {
		testCmd = state.TestCmd
	}

	var nextRoundNo int
	if err := tx.QueryRowContext(ctx, `
		SELECT COALESCE(MAX(round_no), 0) + 1
		FROM harness_review_rounds
		WHERE session_id = ? AND stage = ? AND revision = ?
	`, sessionID, stage, revision).Scan(&nextRoundNo); err != nil {
		return HarnessReviewRound{}, errors.Errorf("compute next round_no: %w", err)
	}

	if _, err := tx.ExecContext(ctx, `
		INSERT INTO harness_review_states (
			session_id, active_run_id, active_pid, active_stage,
			lint_attempts, qa_fail_count, current_revision, last_lint_digest,
			lint_cmd, test_cmd, escalation_locked, updated_at
		) VALUES (?, ?, ?, ?, 0, 0, ?, '', ?, ?, 0, ?)
		ON CONFLICT(session_id) DO UPDATE SET
			active_run_id = excluded.active_run_id,
			active_pid = excluded.active_pid,
			active_stage = excluded.active_stage,
			current_revision = excluded.current_revision,
			lint_cmd = excluded.lint_cmd,
			test_cmd = excluded.test_cmd,
			updated_at = excluded.updated_at
	`, sessionID, runID, in.PID, stage, revision, lintCmd, testCmd, now); err != nil {
		return HarnessReviewRound{}, errors.Errorf("upsert harness review state %s: %w", sessionID, err)
	}

	roundID := fmt.Sprintf("%s:%s:%s:%d", sessionID, stage, revision, nextRoundNo)
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO harness_review_rounds (
			id, session_id, run_id, stage, round_no, revision, status,
			executor_provider, executor_model, reviewer_provider, reviewer_model,
			summary, findings_json, lint_output, started_at, finished_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', '[]', '', ?, NULL)
	`,
		roundID,
		sessionID,
		runID,
		stage,
		nextRoundNo,
		revision,
		HarnessRoundStatusRunning,
		strings.TrimSpace(in.ExecutorProvider),
		strings.TrimSpace(in.ExecutorModel),
		strings.TrimSpace(in.ReviewerProvider),
		strings.TrimSpace(in.ReviewerModel),
		now,
	); err != nil {
		return HarnessReviewRound{}, errors.Errorf("insert harness review round %s: %w", roundID, err)
	}

	if err := tx.Commit(); err != nil {
		return HarnessReviewRound{}, errors.Errorf("commit acquire harness run %s: %w", runID, err)
	}

	return HarnessReviewRound{
		ID:               roundID,
		SessionID:        domain.SessionID(sessionID),
		RunID:            runID,
		Stage:            stage,
		RoundNo:          nextRoundNo,
		Revision:         revision,
		Status:           HarnessRoundStatusRunning,
		ExecutorProvider: strings.TrimSpace(in.ExecutorProvider),
		ExecutorModel:    strings.TrimSpace(in.ExecutorModel),
		ReviewerProvider: strings.TrimSpace(in.ReviewerProvider),
		ReviewerModel:    strings.TrimSpace(in.ReviewerModel),
		Findings:         []HarnessReviewFinding{},
		StartedAt:        now,
	}, nil
}

// CompleteHarnessRun validates run identity and revision, clears the active lock, and updates lint/QA counters.
func (s *Store) CompleteHarnessRun(ctx context.Context, in CompleteHarnessRunInput) (HarnessReviewState, error) {
	sessionID := strings.TrimSpace(string(in.SessionID))
	runID := strings.TrimSpace(in.RunID)
	expectedRev := strings.TrimSpace(in.ExpectedRevision)
	status := strings.ToUpper(strings.TrimSpace(in.Status))
	if sessionID == "" || runID == "" || expectedRev == "" || status == "" {
		return HarnessReviewState{}, errors.New("sessionId, runId, expectedRevision, and status are required")
	}

	findings := in.Findings
	if findings == nil {
		findings = []HarnessReviewFinding{}
	}
	findingsBytes, err := json.Marshal(findings)
	if err != nil {
		return HarnessReviewState{}, errors.Errorf("marshal findings: %w", err)
	}
	now := time.Now().UTC().Truncate(time.Millisecond)

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return HarnessReviewState{}, errors.Errorf("begin complete harness run tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	state, found, err := loadReviewStateTx(ctx, tx, sessionID)
	if err != nil {
		return HarnessReviewState{}, errors.Errorf("load harness review state %s: %w", sessionID, err)
	}
	if !found || state.ActiveRunID == "" || state.ActiveRunID != runID || state.CurrentRevision != expectedRev {
		return HarnessReviewState{}, ErrHarnessStaleRun
	}

	activeStage := state.ActiveStage
	state.ActiveRunID = ""
	state.ActivePID = 0
	state.ActiveStage = HarnessStageIdle
	state.UpdatedAt = now

	if digest := strings.TrimSpace(in.LintDigest); digest != "" {
		state.LastLintDigest = digest
	}

	switch {
	case strings.EqualFold(activeStage, HarnessStageLint) || status == HarnessRoundStatusLintFail:
		if isHarnessFailureStatus(status) && state.LintAttempts < HarnessMaxLintAttempts {
			state.LintAttempts++
		}
	case strings.EqualFold(activeStage, HarnessStageQA) || status == HarnessRoundStatusQAFail:
		if isHarnessFailureStatus(status) {
			state.QAFailCount++
			if state.QAFailCount >= HarnessEscalationCap {
				state.EscalationLocked = true
			}
		} else if isHarnessPassStatus(status) {
			state.QAFailCount = 0
		}
	}

	lockedInt := 0
	if state.EscalationLocked {
		lockedInt = 1
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE harness_review_states
		SET active_run_id = '',
			active_pid = 0,
			active_stage = ?,
			lint_attempts = ?,
			qa_fail_count = ?,
			last_lint_digest = ?,
			escalation_locked = ?,
			updated_at = ?
		WHERE session_id = ?
	`, HarnessStageIdle, state.LintAttempts, state.QAFailCount, state.LastLintDigest, lockedInt, now, sessionID); err != nil {
		return HarnessReviewState{}, errors.Errorf("update harness review state %s: %w", sessionID, err)
	}

	if _, err := tx.ExecContext(ctx, `
		UPDATE harness_review_rounds
		SET status = ?,
			summary = ?,
			findings_json = ?,
			lint_output = ?,
			finished_at = ?
		WHERE session_id = ? AND run_id = ?
	`, status, strings.TrimSpace(in.Summary), string(findingsBytes), in.LintOutput, now, sessionID, runID); err != nil {
		return HarnessReviewState{}, errors.Errorf("update harness review round %s: %w", runID, err)
	}

	if err := tx.Commit(); err != nil {
		return HarnessReviewState{}, errors.Errorf("commit complete harness run %s: %w", runID, err)
	}

	return state, nil
}

// ReconcileInterruptedHarnessRuns checks active review runs and clears only those whose PID is confirmed stopped (or <= 0).
func (s *Store) ReconcileInterruptedHarnessRuns(ctx context.Context, confirmStopped func(pid int) bool) ([]domain.SessionID, error) {
	now := time.Now().UTC().Truncate(time.Millisecond)

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return nil, errors.Errorf("begin reconcile harness runs tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	rows, err := tx.QueryContext(ctx, `
		SELECT session_id, active_run_id, active_pid
		FROM harness_review_states
		WHERE active_run_id != ''
	`)
	if err != nil {
		return nil, errors.Errorf("query active harness runs: %w", err)
	}

	type activeRow struct {
		sessionID string
		runID     string
		pid       int
	}
	var candidates []activeRow
	for rows.Next() {
		var r activeRow
		if scanErr := rows.Scan(&r.sessionID, &r.runID, &r.pid); scanErr != nil {
			_ = rows.Close()
			return nil, errors.Errorf("scan active harness run: %w", scanErr)
		}
		candidates = append(candidates, r)
	}
	if err := rows.Close(); err != nil {
		return nil, errors.Errorf("close active harness run rows: %w", err)
	}
	if err := rows.Err(); err != nil {
		return nil, errors.Errorf("iterate active harness runs: %w", err)
	}

	var reconciled []domain.SessionID
	for _, c := range candidates {
		stopped := c.pid <= 0 || (confirmStopped != nil && confirmStopped(c.pid))
		if !stopped {
			continue
		}

		if _, err := tx.ExecContext(ctx, `
			UPDATE harness_review_states
			SET active_run_id = '',
				active_pid = 0,
				active_stage = ?,
				updated_at = ?
			WHERE session_id = ? AND active_run_id = ?
		`, HarnessStageIdle, now, c.sessionID, c.runID); err != nil {
			return nil, errors.Errorf("clear interrupted harness state %s: %w", c.sessionID, err)
		}

		if _, err := tx.ExecContext(ctx, `
			UPDATE harness_review_rounds
			SET status = ?,
				summary = CASE WHEN summary = '' THEN 'interrupted before completion' ELSE summary END,
				finished_at = ?
			WHERE session_id = ? AND run_id = ? AND status = ?
		`, HarnessRoundStatusInterrupted, now, c.sessionID, c.runID, HarnessRoundStatusRunning); err != nil {
			return nil, errors.Errorf("mark interrupted harness round %s: %w", c.runID, err)
		}

		reconciled = append(reconciled, domain.SessionID(c.sessionID))
	}

	if err := tx.Commit(); err != nil {
		return nil, errors.Errorf("commit reconcile harness runs: %w", err)
	}
	return reconciled, nil
}

// GetHarnessReviewSnapshot returns the current review loop state and round history for one session.
func (s *Store) GetHarnessReviewSnapshot(ctx context.Context, sessionID domain.SessionID) (HarnessReviewSnapshot, error) {
	sid := strings.TrimSpace(string(sessionID))
	row := s.readDB.QueryRowContext(ctx, `
		SELECT session_id, active_run_id, active_pid, active_stage,
			lint_attempts, qa_fail_count, current_revision, last_lint_digest,
			lint_cmd, test_cmd, escalation_locked, updated_at
		FROM harness_review_states
		WHERE session_id = ?
	`, sid)

	state, err := scanReviewState(row)
	if err != nil {
		if !stderrors.Is(err, sql.ErrNoRows) {
			return HarnessReviewSnapshot{}, errors.Errorf("get harness review state %s: %w", sid, err)
		}
		state = HarnessReviewState{
			SessionID:   domain.SessionID(sid),
			ActiveStage: HarnessStageIdle,
		}
	}

	rows, err := s.readDB.QueryContext(ctx, `
		SELECT id, session_id, run_id, stage, round_no, revision, status,
			executor_provider, executor_model, reviewer_provider, reviewer_model,
			summary, findings_json, lint_output, started_at, finished_at
		FROM harness_review_rounds
		WHERE session_id = ?
		ORDER BY started_at ASC, round_no ASC, rowid ASC
	`, sid)
	if err != nil {
		return HarnessReviewSnapshot{}, errors.Errorf("list harness review rounds %s: %w", sid, err)
	}
	defer rows.Close()

	rounds := []HarnessReviewRound{}
	for rows.Next() {
		r, scanErr := scanReviewRound(rows)
		if scanErr != nil {
			return HarnessReviewSnapshot{}, errors.Errorf("scan harness review round: %w", scanErr)
		}
		rounds = append(rounds, r)
	}
	if err := rows.Err(); err != nil {
		return HarnessReviewSnapshot{}, errors.Errorf("iterate harness review rounds: %w", err)
	}

	return HarnessReviewSnapshot{
		State:  state,
		Rounds: rounds,
	}, nil
}

func loadReviewStateTx(ctx context.Context, tx *sql.Tx, sessionID string) (HarnessReviewState, bool, error) {
	row := tx.QueryRowContext(ctx, `
		SELECT session_id, active_run_id, active_pid, active_stage,
			lint_attempts, qa_fail_count, current_revision, last_lint_digest,
			lint_cmd, test_cmd, escalation_locked, updated_at
		FROM harness_review_states
		WHERE session_id = ?
	`, sessionID)
	state, err := scanReviewState(row)
	if err != nil {
		if stderrors.Is(err, sql.ErrNoRows) {
			return HarnessReviewState{}, false, nil
		}
		return HarnessReviewState{}, false, err
	}
	return state, true, nil
}

type reviewScanner interface {
	Scan(dest ...any) error
}

func scanRoleConfig(scanner reviewScanner) (HarnessRoleConfig, error) {
	var (
		cfg           HarnessRoleConfig
		fallbacksJSON string
	)
	if err := scanner.Scan(
		&cfg.ScopeType,
		&cfg.ScopeID,
		&cfg.Role,
		&cfg.Provider,
		&cfg.Model,
		&cfg.Effort,
		&fallbacksJSON,
		&cfg.UpdatedAt,
	); err != nil {
		return HarnessRoleConfig{}, err
	}
	if strings.TrimSpace(fallbacksJSON) != "" {
		if err := json.Unmarshal([]byte(fallbacksJSON), &cfg.Fallbacks); err != nil {
			return HarnessRoleConfig{}, fmt.Errorf("unmarshal fallbacks_json: %w", err)
		}
	}
	if cfg.Fallbacks == nil {
		cfg.Fallbacks = []string{}
	}
	return cfg, nil
}

func scanReviewState(scanner reviewScanner) (HarnessReviewState, error) {
	var (
		sessionID string
		lockedInt int
		state     HarnessReviewState
	)
	if err := scanner.Scan(
		&sessionID,
		&state.ActiveRunID,
		&state.ActivePID,
		&state.ActiveStage,
		&state.LintAttempts,
		&state.QAFailCount,
		&state.CurrentRevision,
		&state.LastLintDigest,
		&state.LintCmd,
		&state.TestCmd,
		&lockedInt,
		&state.UpdatedAt,
	); err != nil {
		return HarnessReviewState{}, err
	}
	state.SessionID = domain.SessionID(sessionID)
	state.EscalationLocked = lockedInt != 0
	return state, nil
}

func scanReviewRound(scanner reviewScanner) (HarnessReviewRound, error) {
	var (
		sessionID    string
		findingsJSON string
		finishedAt   sql.NullTime
		round        HarnessReviewRound
	)
	if err := scanner.Scan(
		&round.ID,
		&sessionID,
		&round.RunID,
		&round.Stage,
		&round.RoundNo,
		&round.Revision,
		&round.Status,
		&round.ExecutorProvider,
		&round.ExecutorModel,
		&round.ReviewerProvider,
		&round.ReviewerModel,
		&round.Summary,
		&findingsJSON,
		&round.LintOutput,
		&round.StartedAt,
		&finishedAt,
	); err != nil {
		return HarnessReviewRound{}, err
	}
	round.SessionID = domain.SessionID(sessionID)
	if strings.TrimSpace(findingsJSON) != "" {
		if err := json.Unmarshal([]byte(findingsJSON), &round.Findings); err != nil {
			return HarnessReviewRound{}, fmt.Errorf("unmarshal findings_json: %w", err)
		}
	}
	if round.Findings == nil {
		round.Findings = []HarnessReviewFinding{}
	}
	if finishedAt.Valid {
		t := finishedAt.Time
		round.FinishedAt = &t
	}
	return round, nil
}

func normalizeRoleScopeType(scopeType string) string {
	return strings.ToUpper(strings.TrimSpace(scopeType))
}

func normalizeRoleScopeID(scopeType, scopeID string) string {
	trimmed := strings.TrimSpace(scopeID)
	if scopeType == HarnessRoleScopeApp && trimmed == "" {
		return HarnessAppScopeDefaultID
	}
	return trimmed
}

func normalizeStringSlice(items []string) []string {
	out := make([]string, 0, len(items))
	for _, item := range items {
		if trimmed := strings.TrimSpace(item); trimmed != "" {
			out = append(out, trimmed)
		}
	}
	return out
}

func isHarnessFailureStatus(status string) bool {
	switch strings.ToUpper(strings.TrimSpace(status)) {
	case HarnessRoundStatusFail, HarnessRoundStatusLintFail, HarnessRoundStatusQAFail, "FAILED", "REJECTED", "ERROR":
		return true
	default:
		return false
	}
}

func isHarnessPassStatus(status string) bool {
	switch strings.ToUpper(strings.TrimSpace(status)) {
	case HarnessRoundStatusPass, "PASSED", "APPROVED":
		return true
	default:
		return false
	}
}

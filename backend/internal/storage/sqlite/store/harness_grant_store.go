package store

import (
	"context"
	"database/sql"
	"encoding/json"
	stderrors "errors"
	"fmt"
	"regexp"
	"strings"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
	"github.com/google/uuid"
)

// HarnessApprovalStatus represents the Milestone 1 Assignment Grant lifecycle state.
type HarnessApprovalStatus string

const (
	HarnessGrantPending  HarnessApprovalStatus = "PENDING_APPROVAL"
	HarnessGrantApproved HarnessApprovalStatus = "APPROVED_WAITING_RUN"
	HarnessGrantRunning  HarnessApprovalStatus = "RUNNING"
	HarnessGrantRejected HarnessApprovalStatus = "REJECTED"
)

// HarnessQADispatchStatus tracks durable single-run QA dispatch across approvals, restarts, and retries.
type HarnessQADispatchStatus string

const (
	HarnessQADispatchNone    HarnessQADispatchStatus = ""
	HarnessQADispatchPending HarnessQADispatchStatus = "PENDING"
	HarnessQADispatchWaking  HarnessQADispatchStatus = "WAKING"
	// HarnessQADispatchReviewStarted: the one automatic review of the Grant is used up, by that review or by a run that took
	// the task over. The daemon starts no other one by itself.
	HarnessQADispatchReviewStarted HarnessQADispatchStatus = "REVIEW_STARTED"
	HarnessQADispatchFailed        HarnessQADispatchStatus = "FAILED"
)

const HarnessPhase2 = "PHASE_2"

var (
	ErrHarnessGrantNotFound          = stderrors.New("harness session grant not found")
	ErrHarnessGrantIncomplete        = stderrors.New("harness grant missing required phase 2 fields")
	ErrHarnessGrantInvalidTransition = stderrors.New("harness grant cannot transition to running before approval")
	ErrHarnessGrantNotApproved       = stderrors.New("harness grant must be approved for phase 2 before running")
	ErrHarnessGrantScopeUnbounded    = stderrors.New("harness grant scope cannot be empty or wildcard root '.' under automatic approval")
)

var harnessOLPattern = regexp.MustCompile(`^OL-[A-Za-z0-9][A-Za-z0-9._-]*$`)

// LockedHarnessRoleConfig captures a role's resolved routing snapshot locked at Grant approval.
type LockedHarnessRoleConfig struct {
	Provider  string   `json:"provider"`
	Model     string   `json:"model"`
	Effort    string   `json:"effort"`
	Fallbacks []string `json:"fallbacks"`
}

// HarnessGrant stores Harness role routing and Assignment Grant approval state for one session.
type HarnessGrant struct {
	SessionID                       domain.SessionID                   `json:"sessionId"`
	Scope                           string                             `json:"scope"`
	Role                            string                             `json:"role"`
	Model                           string                             `json:"model"`
	OwnerOLID                       string                             `json:"ownerOlId"`
	Phase                           string                             `json:"phase"`
	ApprovalStatus                  HarnessApprovalStatus              `json:"approvalStatus"`
	DecisionNote                    string                             `json:"decisionNote"`
	BaseRevision                    string                             `json:"baseRevision"`
	GuildID                         string                             `json:"guildId,omitempty"`
	DAGNodeID                       string                             `json:"dagNodeId,omitempty"`
	QualityContractID               string                             `json:"qualityContractId,omitempty"`
	WorkspaceMode                   string                             `json:"workspaceMode,omitempty"`
	AutonomyLeaseID                 string                             `json:"autonomyLeaseId,omitempty"`
	AllowProtectedVerificationWrite bool                               `json:"allowProtectedVerificationWrite,omitempty"`
	LockedRoleConfigs               map[string]LockedHarnessRoleConfig `json:"lockedRoleConfigs,omitempty"`
	QADispatchStatus                HarnessQADispatchStatus            `json:"qaDispatchStatus,omitempty"`
	QADispatchToken                 string                             `json:"qaDispatchToken,omitempty"`
	QADispatchOwner                 string                             `json:"qaDispatchOwner,omitempty"`
	DecidedAt                       *time.Time                         `json:"decidedAt,omitempty"`
	UpdatedAt                       time.Time                          `json:"updatedAt"`
}

// UpsertHarnessGrantInput supplies editable Assignment Grant metadata for a session.
type UpsertHarnessGrantInput struct {
	SessionID                       domain.SessionID
	Scope                           string
	Role                            string
	Model                           string
	OwnerOLID                       string
	Phase                           string
	BaseRevision                    string
	GuildID                         string
	ClearGuildID                    bool
	DAGNodeID                       string
	QualityContractID               string
	WorkspaceMode                   string
	AutonomyLeaseID                 string
	AllowProtectedVerificationWrite bool
}

// ValidatePhase2 checks whether grant contains all mandatory Assignment Grant fields for Phase 2 execution.
func (g HarnessGrant) ValidatePhase2() error {
	phase := strings.ToUpper(strings.TrimSpace(g.Phase))
	if phase != "" && phase != HarnessPhase2 {
		return nil
	}
	var missing []string
	if strings.TrimSpace(g.Scope) == "" {
		missing = append(missing, "scope")
	}
	if strings.TrimSpace(g.Role) == "" {
		missing = append(missing, "role")
	}
	if strings.TrimSpace(g.Model) == "" {
		missing = append(missing, "model")
	}
	ol := strings.TrimSpace(g.OwnerOLID)
	if ol == "" || !harnessOLPattern.MatchString(ol) {
		missing = append(missing, "ownerOlId (OL-...)")
	}
	if len(missing) > 0 {
		return fmt.Errorf("%w: %s", ErrHarnessGrantIncomplete, strings.Join(missing, ", "))
	}
	return nil
}

// ValidateApprovedForRun verifies that the Grant is a valid PHASE_2 Grant in APPROVED_WAITING_RUN or RUNNING state.
func (g HarnessGrant) ValidateApprovedForRun() error {
	phase := strings.ToUpper(strings.TrimSpace(g.Phase))
	if phase != HarnessPhase2 {
		return fmt.Errorf("%w: phase is %q (want %s)", ErrHarnessGrantNotApproved, g.Phase, HarnessPhase2)
	}
	if err := g.ValidatePhase2(); err != nil {
		return err
	}
	if g.ApprovalStatus != HarnessGrantApproved && g.ApprovalStatus != HarnessGrantRunning {
		return fmt.Errorf("%w: approvalStatus is %q", ErrHarnessGrantNotApproved, g.ApprovalStatus)
	}
	return nil
}

// LockedRoleConfig returns the locked role configuration snapshot for role (supporting QA/Reviewer and Red-Team aliases).
func (g HarnessGrant) LockedRoleConfig(role string) (LockedHarnessRoleConfig, bool) {
	if len(g.LockedRoleConfigs) == 0 {
		return LockedHarnessRoleConfig{}, false
	}
	norm := strings.ToUpper(strings.TrimSpace(role))
	if cfg, ok := g.LockedRoleConfigs[norm]; ok {
		return cfg, true
	}
	switch norm {
	case "QA_VERIFIER", "TESTER", "REVIEWER", "QA":
		for _, alias := range []string{"QA_VERIFIER", "TESTER", "REVIEWER"} {
			if cfg, ok := g.LockedRoleConfigs[alias]; ok {
				return cfg, true
			}
		}
	case "RED_TEAM", "BLACKBOX_HACKER", "REDTEAM":
		for _, alias := range []string{"RED_TEAM", "BLACKBOX_HACKER"} {
			if cfg, ok := g.LockedRoleConfigs[alias]; ok {
				return cfg, true
			}
		}
	}
	return LockedHarnessRoleConfig{}, false
}

const harnessGrantColumns = `session_id, scope, role, model, owner_ol_id, phase, approval_status, decision_note, base_revision, guild_id, dag_node_id, quality_contract_id, workspace_mode, autonomy_lease_id, allow_protected_verification_write, locked_role_configs_json, qa_dispatch_status, qa_dispatch_token, qa_dispatch_owner, decided_at, updated_at`

// GetHarnessGrant loads a single session's Harness Assignment Grant.
func (s *Store) GetHarnessGrant(ctx context.Context, sessionID domain.SessionID) (HarnessGrant, error) {
	row := s.readDB.QueryRowContext(ctx, `
		SELECT `+harnessGrantColumns+`
		FROM harness_session_grants
		WHERE session_id = ?
	`, string(sessionID))
	g, err := scanHarnessGrant(row)
	if err != nil {
		if stderrors.Is(err, sql.ErrNoRows) {
			return HarnessGrant{}, ErrHarnessGrantNotFound
		}
		return HarnessGrant{}, errors.Errorf("get harness grant %s: %w", sessionID, err)
	}
	return syncPendingGrantRoleModelQuery(ctx, s.readDB, g), nil
}

// ListHarnessGrants returns all stored Harness Assignment Grants keyed by session ID.
func (s *Store) ListHarnessGrants(ctx context.Context) ([]HarnessGrant, error) {
	return s.listHarnessGrants(ctx, `
		SELECT `+harnessGrantColumns+`
		FROM harness_session_grants
		ORDER BY updated_at DESC
	`)
}

// ListApprovedHarnessGrantsForProject is used by Full Auto while waiting for work.
func (s *Store) ListApprovedHarnessGrantsForProject(ctx context.Context, projectID domain.ProjectID) ([]HarnessGrant, error) {
	return s.listHarnessGrants(ctx, `
		SELECT `+harnessGrantColumns+`
		FROM harness_session_grants
		WHERE approval_status IN (?, ?) AND session_id IN (SELECT id FROM sessions WHERE project_id = ? AND is_terminated = 0)
		ORDER BY updated_at DESC
	`, string(HarnessGrantApproved), string(HarnessGrantRunning), projectID)
}

func (s *Store) listHarnessGrants(ctx context.Context, query string, args ...any) ([]HarnessGrant, error) {
	rows, err := s.readDB.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, errors.Errorf("list harness grants: %w", err)
	}
	defer rows.Close()

	var out []HarnessGrant
	for rows.Next() {
		g, scanErr := scanHarnessGrant(rows)
		if scanErr != nil {
			return nil, errors.Errorf("scan harness grant: %w", scanErr)
		}
		out = append(out, g)
	}
	if err := rows.Err(); err != nil {
		return nil, errors.Errorf("iterate harness grants: %w", err)
	}
	_ = rows.Close()
	for i := range out {
		out[i] = syncPendingGrantRoleModelQuery(ctx, s.readDB, out[i])
	}
	return out, nil
}

// UpsertHarnessGrant creates or updates a session's Assignment Grant metadata, keeping approval pending until explicitly approved.
func (s *Store) UpsertHarnessGrant(ctx context.Context, in UpsertHarnessGrantInput) (HarnessGrant, error) {
	now := time.Now().UTC().Truncate(time.Millisecond)
	phase := strings.ToUpper(strings.TrimSpace(in.Phase))
	if phase == "" {
		phase = HarnessPhase2
	}
	scope := strings.TrimSpace(in.Scope)
	role := strings.TrimSpace(in.Role)
	model := strings.TrimSpace(in.Model)
	olID := strings.TrimSpace(in.OwnerOLID)
	baseRev := strings.TrimSpace(in.BaseRevision)
	guildID := strings.ToLower(strings.TrimSpace(in.GuildID))
	clearGuildFlag := 0
	if in.ClearGuildID {
		guildID = ""
		clearGuildFlag = 1
	}
	dagNodeID := strings.TrimSpace(in.DAGNodeID)
	contractID := strings.TrimSpace(in.QualityContractID)
	wsMode := strings.ToUpper(strings.TrimSpace(in.WorkspaceMode))
	leaseID := strings.TrimSpace(in.AutonomyLeaseID)
	allowProtectedInt := boolToInt(in.AllowProtectedVerificationWrite)

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return HarnessGrant{}, errors.Errorf("begin upsert harness grant tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	if _, err := tx.ExecContext(ctx, `
		INSERT INTO harness_session_grants (
			session_id, scope, role, model, owner_ol_id, phase, approval_status, decision_note, base_revision,
			guild_id, dag_node_id, quality_contract_id, workspace_mode, autonomy_lease_id, allow_protected_verification_write,
			locked_role_configs_json, qa_dispatch_status, qa_dispatch_token, qa_dispatch_owner, decided_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?, '{}', '', '', '', NULL, ?)
		ON CONFLICT(session_id) DO UPDATE SET
			scope = excluded.scope,
			role = excluded.role,
			model = excluded.model,
			owner_ol_id = excluded.owner_ol_id,
			phase = excluded.phase,
			base_revision = CASE
				WHEN excluded.base_revision != '' THEN excluded.base_revision
				ELSE harness_session_grants.base_revision
			END,
			guild_id = CASE
				WHEN ? = 1 THEN ''
				WHEN excluded.guild_id != '' THEN excluded.guild_id
				ELSE harness_session_grants.guild_id
			END,
			dag_node_id = CASE
				WHEN excluded.dag_node_id != '' THEN excluded.dag_node_id
				ELSE harness_session_grants.dag_node_id
			END,
			quality_contract_id = CASE
				WHEN excluded.quality_contract_id != '' THEN excluded.quality_contract_id
				ELSE harness_session_grants.quality_contract_id
			END,
			workspace_mode = CASE
				WHEN excluded.workspace_mode != '' THEN excluded.workspace_mode
				ELSE harness_session_grants.workspace_mode
			END,
			autonomy_lease_id = CASE
				WHEN excluded.autonomy_lease_id != '' THEN excluded.autonomy_lease_id
				ELSE harness_session_grants.autonomy_lease_id
			END,
			allow_protected_verification_write = excluded.allow_protected_verification_write,
			approval_status = CASE
				WHEN harness_session_grants.approval_status = 'REJECTED' THEN 'PENDING_APPROVAL'
				WHEN harness_session_grants.approval_status = 'APPROVED_WAITING_RUN' THEN 'PENDING_APPROVAL'
				ELSE harness_session_grants.approval_status
			END,
			locked_role_configs_json = CASE
				WHEN harness_session_grants.approval_status IN ('REJECTED', 'APPROVED_WAITING_RUN') THEN '{}'
				ELSE harness_session_grants.locked_role_configs_json
			END,
			qa_dispatch_status = CASE
				WHEN harness_session_grants.approval_status IN ('REJECTED', 'APPROVED_WAITING_RUN') THEN ''
				ELSE harness_session_grants.qa_dispatch_status
			END,
			qa_dispatch_token = CASE
				WHEN harness_session_grants.approval_status IN ('REJECTED', 'APPROVED_WAITING_RUN') THEN ''
				ELSE harness_session_grants.qa_dispatch_token
			END,
			qa_dispatch_owner = CASE
				WHEN harness_session_grants.approval_status IN ('REJECTED', 'APPROVED_WAITING_RUN') THEN ''
				ELSE harness_session_grants.qa_dispatch_owner
			END,
			decided_at = CASE
				WHEN harness_session_grants.approval_status IN ('REJECTED', 'APPROVED_WAITING_RUN') THEN NULL
				ELSE harness_session_grants.decided_at
			END,
			updated_at = excluded.updated_at
	`, string(in.SessionID), scope, role, model, olID, phase, string(HarnessGrantPending), baseRev,
		guildID, dagNodeID, contractID, wsMode, leaseID, allowProtectedInt, now, clearGuildFlag); err != nil {
		return HarnessGrant{}, errors.Errorf("upsert harness grant %s: %w", in.SessionID, err)
	}

	g, err := loadHarnessGrantTx(ctx, tx, string(in.SessionID))
	if err != nil {
		return HarnessGrant{}, errors.Errorf("reload harness grant %s: %w", in.SessionID, err)
	}
	if _, err := insertHarnessChangeLogTx(ctx, tx, string(in.SessionID), ChangeLogEventHarnessGrantUpdated, grantChangeLogPayload(g), now); err != nil {
		return HarnessGrant{}, err
	}
	if err := tx.Commit(); err != nil {
		return HarnessGrant{}, errors.Errorf("commit upsert harness grant %s: %w", in.SessionID, err)
	}
	return g, nil
}

// ApproveHarnessGrant validates mandatory Phase 2 fields, locks role configs & base revision, and transitions the grant to APPROVED_WAITING_RUN.
func (s *Store) ApproveHarnessGrant(ctx context.Context, sessionID domain.SessionID, note string) (HarnessGrant, error) {
	return s.ApproveHarnessGrantWithBaseRevision(ctx, sessionID, note, "")
}

// ApproveHarnessGrantWithBaseRevision validates mandatory Phase 2 fields, locks resolved role configs and baseRevision, and transitions the grant to APPROVED_WAITING_RUN.
func (s *Store) ApproveHarnessGrantWithBaseRevision(ctx context.Context, sessionID domain.SessionID, note, baseRevision string) (HarnessGrant, error) {
	now := time.Now().UTC().Truncate(time.Millisecond)
	cleanNote := strings.TrimSpace(note)
	cleanBaseRev := strings.TrimSpace(baseRevision)

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return HarnessGrant{}, errors.Errorf("begin approve harness grant tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	g, err := loadHarnessGrantTx(ctx, tx, string(sessionID))
	if err != nil {
		if stderrors.Is(err, sql.ErrNoRows) {
			return HarnessGrant{}, ErrHarnessGrantNotFound
		}
		return HarnessGrant{}, errors.Errorf("load harness grant %s for approval: %w", sessionID, err)
	}
	if g.ApprovalStatus == HarnessGrantPending {
		g = syncPendingGrantRoleModelQuery(ctx, tx, g)
		phase := strings.ToUpper(strings.TrimSpace(g.Phase))
		if (phase == "" || phase == HarnessPhase2) && strings.TrimSpace(g.OwnerOLID) == "" {
			g.OwnerOLID = autoGenerateOLID(now, string(sessionID), "OL")
		}
	}
	if err := g.ValidatePhase2(); err != nil {
		return HarnessGrant{}, err
	}

	lockedConfigs, err := resolveAndLockGrantRoleConfigsTx(ctx, tx, g)
	if err != nil {
		return HarnessGrant{}, errors.Errorf("lock role configs for grant %s: %w", sessionID, err)
	}
	lockedBytes, err := json.Marshal(lockedConfigs)
	if err != nil {
		return HarnessGrant{}, errors.Errorf("marshal locked role configs: %w", err)
	}

	effectiveBaseRev := cleanBaseRev
	if effectiveBaseRev == "" {
		effectiveBaseRev = strings.TrimSpace(g.BaseRevision)
	}
	if effectiveBaseRev == "" {
		_ = tx.QueryRowContext(ctx, `SELECT current_revision FROM harness_review_states WHERE session_id = ?`, string(sessionID)).Scan(&effectiveBaseRev)
		effectiveBaseRev = strings.TrimSpace(effectiveBaseRev)
	}

	if g.ApprovalStatus == HarnessGrantApproved || g.ApprovalStatus == HarnessGrantRunning {
		hasActiveOrRound, checkErr := hasActiveOrPostGrantRoundTx(ctx, tx, string(sessionID), g)
		if checkErr != nil {
			return HarnessGrant{}, checkErr
		}
		if hasActiveOrRound || (g.QADispatchToken != "" && g.QADispatchStatus != HarnessQADispatchFailed) {
			return g, nil
		}
		token := g.QADispatchToken
		if token == "" {
			token = uuid.NewString()
		}
		if _, err := tx.ExecContext(ctx, `
			UPDATE harness_session_grants
			SET qa_dispatch_status = ?, qa_dispatch_token = ?, qa_dispatch_owner = '', updated_at = ?
			WHERE session_id = ?
		`, string(HarnessQADispatchPending), token, now, string(sessionID)); err != nil {
			return HarnessGrant{}, errors.Errorf("rearm pending qa dispatch for %s: %w", sessionID, err)
		}
		updated, err := loadHarnessGrantTx(ctx, tx, string(sessionID))
		if err != nil {
			return HarnessGrant{}, errors.Errorf("reload approved harness grant %s: %w", sessionID, err)
		}
		if err := tx.Commit(); err != nil {
			return HarnessGrant{}, errors.Errorf("commit rearm harness grant %s: %w", sessionID, err)
		}
		return updated, nil
	}

	nextStatus := HarnessGrantApproved
	dispatchToken := uuid.NewString()
	if _, err := tx.ExecContext(ctx, `
		UPDATE harness_session_grants
		SET role = ?, model = ?, owner_ol_id = ?, approval_status = ?, decision_note = ?, base_revision = ?, locked_role_configs_json = ?,
		    qa_dispatch_status = ?, qa_dispatch_token = ?, qa_dispatch_owner = '', decided_at = ?, updated_at = ?
		WHERE session_id = ?
	`, g.Role, g.Model, g.OwnerOLID, string(nextStatus), cleanNote, effectiveBaseRev, string(lockedBytes),
		string(HarnessQADispatchPending), dispatchToken, now, now, string(sessionID)); err != nil {
		return HarnessGrant{}, errors.Errorf("approve harness grant %s: %w", sessionID, err)
	}

	updated, err := loadHarnessGrantTx(ctx, tx, string(sessionID))
	if err != nil {
		return HarnessGrant{}, errors.Errorf("reload approved harness grant %s: %w", sessionID, err)
	}
	if _, err := insertHarnessChangeLogTx(ctx, tx, string(sessionID), ChangeLogEventHarnessGrantUpdated, grantChangeLogPayload(updated), now); err != nil {
		return HarnessGrant{}, err
	}
	if err := tx.Commit(); err != nil {
		return HarnessGrant{}, errors.Errorf("commit approve harness grant %s: %w", sessionID, err)
	}
	return updated, nil
}

// RejectHarnessGrant records Owner rejection for a session's Assignment Grant.
func (s *Store) RejectHarnessGrant(ctx context.Context, sessionID domain.SessionID, note string) (HarnessGrant, error) {
	now := time.Now().UTC().Truncate(time.Millisecond)
	cleanNote := strings.TrimSpace(note)

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return HarnessGrant{}, errors.Errorf("begin reject harness grant tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	if res, err := tx.ExecContext(ctx, `
		UPDATE harness_session_grants
		SET approval_status = ?, decision_note = ?, qa_dispatch_status = '', qa_dispatch_token = '', qa_dispatch_owner = '', decided_at = ?, updated_at = ?
		WHERE session_id = ?
	`, string(HarnessGrantRejected), cleanNote, now, now, string(sessionID)); err != nil {
		return HarnessGrant{}, errors.Errorf("reject harness grant %s: %w", sessionID, err)
	} else {
		affected, _ := res.RowsAffected()
		if affected == 0 {
			return HarnessGrant{}, ErrHarnessGrantNotFound
		}
	}
	updated, err := loadHarnessGrantTx(ctx, tx, string(sessionID))
	if err != nil {
		return HarnessGrant{}, errors.Errorf("reload rejected harness grant %s: %w", sessionID, err)
	}
	if _, err := insertHarnessChangeLogTx(ctx, tx, string(sessionID), ChangeLogEventHarnessGrantUpdated, grantChangeLogPayload(updated), now); err != nil {
		return HarnessGrant{}, err
	}
	if err := tx.Commit(); err != nil {
		return HarnessGrant{}, errors.Errorf("commit reject harness grant %s: %w", sessionID, err)
	}
	return updated, nil
}

// MarkHarnessGrantRunning transitions an APPROVED_WAITING_RUN grant to RUNNING when execution begins.
func (s *Store) MarkHarnessGrantRunning(ctx context.Context, sessionID domain.SessionID) (HarnessGrant, error) {
	now := time.Now().UTC().Truncate(time.Millisecond)

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return HarnessGrant{}, errors.Errorf("begin mark harness grant running tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	g, err := loadHarnessGrantTx(ctx, tx, string(sessionID))
	if err != nil {
		if stderrors.Is(err, sql.ErrNoRows) {
			return HarnessGrant{}, ErrHarnessGrantNotFound
		}
		return HarnessGrant{}, errors.Errorf("load harness grant %s for run: %w", sessionID, err)
	}
	if g.ApprovalStatus == HarnessGrantRunning {
		return g, nil
	}
	if g.ApprovalStatus != HarnessGrantApproved {
		return HarnessGrant{}, ErrHarnessGrantInvalidTransition
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE harness_session_grants
		SET approval_status = ?, updated_at = ?
		WHERE session_id = ?
	`, string(HarnessGrantRunning), now, string(sessionID)); err != nil {
		return HarnessGrant{}, errors.Errorf("mark harness grant running %s: %w", sessionID, err)
	}
	updated, err := loadHarnessGrantTx(ctx, tx, string(sessionID))
	if err != nil {
		return HarnessGrant{}, errors.Errorf("reload running harness grant %s: %w", sessionID, err)
	}
	if _, err := insertHarnessChangeLogTx(ctx, tx, string(sessionID), ChangeLogEventHarnessGrantUpdated, grantChangeLogPayload(updated), now); err != nil {
		return HarnessGrant{}, err
	}
	if err := tx.Commit(); err != nil {
		return HarnessGrant{}, errors.Errorf("commit mark harness grant running %s: %w", sessionID, err)
	}
	return updated, nil
}

// MarkHarnessGrantRunningIfWaiting transitions a grant from APPROVED_WAITING_RUN to RUNNING if one exists.
func (s *Store) MarkHarnessGrantRunningIfWaiting(ctx context.Context, sessionID domain.SessionID) (bool, error) {
	now := time.Now().UTC().Truncate(time.Millisecond)

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return false, errors.Errorf("begin mark harness grant running if waiting tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	res, err := tx.ExecContext(ctx, `
		UPDATE harness_session_grants
		SET approval_status = ?, updated_at = ?
		WHERE session_id = ? AND approval_status = ?
	`, string(HarnessGrantRunning), now, string(sessionID), string(HarnessGrantApproved))
	if err != nil {
		return false, errors.Errorf("mark harness grant running if waiting %s: %w", sessionID, err)
	}
	affected, _ := res.RowsAffected()
	if affected > 0 {
		updated, err := loadHarnessGrantTx(ctx, tx, string(sessionID))
		if err != nil {
			return false, errors.Errorf("reload harness grant %s: %w", sessionID, err)
		}
		if _, err := insertHarnessChangeLogTx(ctx, tx, string(sessionID), ChangeLogEventHarnessGrantUpdated, grantChangeLogPayload(updated), now); err != nil {
			return false, err
		}
	}
	if err := tx.Commit(); err != nil {
		return false, errors.Errorf("commit mark harness grant running if waiting %s: %w", sessionID, err)
	}
	return affected > 0, nil
}

func loadHarnessGrantTx(ctx context.Context, tx *sql.Tx, sessionID string) (HarnessGrant, error) {
	row := tx.QueryRowContext(ctx, `
		SELECT `+harnessGrantColumns+`
		FROM harness_session_grants
		WHERE session_id = ?
	`, sessionID)
	return scanHarnessGrant(row)
}

func resolveAndLockGrantRoleConfigsTx(ctx context.Context, tx *sql.Tx, g HarnessGrant) (map[string]LockedHarnessRoleConfig, error) {
	var projectID string
	_ = tx.QueryRowContext(ctx, `SELECT project_id FROM sessions WHERE id = ?`, string(g.SessionID)).Scan(&projectID)

	rolesSet := map[string]struct{}{
		"EXECUTOR":        {},
		"REVIEWER":        {},
		"TESTER":          {},
		"QA_VERIFIER":     {},
		"SPEC_QA":         {},
		"RED_TEAM":        {},
		"BLACKBOX_HACKER": {},
		"CTO":             {},
	}
	if r := strings.ToUpper(strings.TrimSpace(g.Role)); r != "" {
		rolesSet[r] = struct{}{}
	}
	rows, err := tx.QueryContext(ctx, `SELECT DISTINCT role FROM harness_role_configs`)
	if err == nil {
		defer rows.Close()
		for rows.Next() {
			var r string
			if scanErr := rows.Scan(&r); scanErr == nil {
				if norm := strings.ToUpper(strings.TrimSpace(r)); norm != "" {
					rolesSet[norm] = struct{}{}
				}
			}
		}
	}

	locked := make(map[string]LockedHarnessRoleConfig)
	for role := range rolesSet {
		cfg, resolveErr := resolveRoleConfigTx(ctx, tx, projectID, string(g.SessionID), role)
		if resolveErr != nil {
			if stderrors.Is(resolveErr, ErrHarnessRoleConfigNotFound) {
				if role == strings.ToUpper(strings.TrimSpace(g.Role)) && strings.TrimSpace(g.Model) != "" {
					locked[role] = LockedHarnessRoleConfig{
						Model:     strings.TrimSpace(g.Model),
						Fallbacks: []string{},
					}
				}
				continue
			}
			return nil, resolveErr
		}
		fallbacks := cfg.Fallbacks
		if fallbacks == nil {
			fallbacks = []string{}
		}
		if role == strings.ToUpper(strings.TrimSpace(g.Role)) && cfg.Model == "" && strings.TrimSpace(g.Model) != "" {
			cfg.Model = strings.TrimSpace(g.Model)
		}
		locked[role] = LockedHarnessRoleConfig{
			Provider:  cfg.Provider,
			Model:     cfg.Model,
			Effort:    cfg.Effort,
			Fallbacks: fallbacks,
		}
	}
	if guildID := strings.TrimSpace(g.GuildID); guildID != "" {
		if guild, gErr := resolveStudioGuildQuery(ctx, tx, projectID, string(g.SessionID), guildID); gErr == nil {
			if strings.TrimSpace(guild.Provider) != "" || strings.TrimSpace(guild.Model) != "" || len(guild.Fallbacks) > 0 {
				execCfg := locked["EXECUTOR"]
				if strings.TrimSpace(guild.Provider) != "" {
					if !strings.EqualFold(strings.TrimSpace(guild.Provider), strings.TrimSpace(execCfg.Provider)) {
						execCfg.Model = ""
						execCfg.Effort = ""
					}
					execCfg.Provider = strings.TrimSpace(guild.Provider)
				}
				if strings.TrimSpace(guild.Model) != "" {
					execCfg.Model = strings.TrimSpace(guild.Model)
				}
				if strings.TrimSpace(guild.Effort) != "" {
					execCfg.Effort = strings.TrimSpace(guild.Effort)
				}
				if len(guild.Fallbacks) > 0 {
					merged := append([]string(nil), guild.Fallbacks...)
					merged = append(merged, execCfg.Fallbacks...)
					execCfg.Fallbacks = normalizeStringSlice(merged)
				}
				if execCfg.Fallbacks == nil {
					execCfg.Fallbacks = []string{}
				}
				locked["EXECUTOR"] = execCfg
			}
		}
	}
	return locked, nil
}

func grantChangeLogPayload(g HarnessGrant) map[string]any {
	return map[string]any{
		"sessionId":                       string(g.SessionID),
		"approvalStatus":                  string(g.ApprovalStatus),
		"phase":                           g.Phase,
		"baseRevision":                    g.BaseRevision,
		"guildId":                         g.GuildID,
		"dagNodeId":                       g.DAGNodeID,
		"qualityContractId":               g.QualityContractID,
		"workspaceMode":                   g.WorkspaceMode,
		"autonomyLeaseId":                 g.AutonomyLeaseID,
		"allowProtectedVerificationWrite": g.AllowProtectedVerificationWrite,
		"updatedAt":                       g.UpdatedAt.UTC().Format(time.RFC3339Nano),
	}
}

type harnessGrantScanner interface {
	Scan(dest ...any) error
}

type postGrantReviewState struct {
	hasActiveRun      bool
	hasQAStartedOrRan bool
}

func inspectPostGrantReviewStateTx(ctx context.Context, tx *sql.Tx, sessionID string, g HarnessGrant) (postGrantReviewState, error) {
	var (
		activeRunID string
		activeStage string
	)
	err := tx.QueryRowContext(ctx, `
		SELECT COALESCE(active_run_id, ''), COALESCE(active_stage, '')
		FROM harness_review_states
		WHERE session_id = ?
	`, sessionID).Scan(&activeRunID, &activeStage)
	if err != nil && !stderrors.Is(err, sql.ErrNoRows) {
		return postGrantReviewState{}, errors.Errorf("check active review state for %s: %w", sessionID, err)
	}
	activeStage, _, _ = splitStoredStage(activeStage)
	var res postGrantReviewState
	if strings.TrimSpace(activeRunID) != "" {
		res.hasActiveRun = true
		if isQAReviewStage(activeStage) {
			res.hasQAStartedOrRan = true
			return res, nil
		}
	}
	since := g.UpdatedAt
	if g.DecidedAt != nil && !g.DecidedAt.IsZero() {
		since = *g.DecidedAt
	}
	var count int
	if err := tx.QueryRowContext(ctx, `
		SELECT COUNT(*)
		FROM harness_review_rounds
		WHERE session_id = ? AND UPPER(stage) IN (?, ?, ?, ?) AND started_at >= ?
	`, sessionID, HarnessStageQA, HarnessStageReview, HarnessStageRedTeam, HarnessStageSpecQA, since.UTC()).Scan(&count); err != nil {
		return postGrantReviewState{}, errors.Errorf("count post-grant qa rounds for %s: %w", sessionID, err)
	}
	if count > 0 {
		res.hasQAStartedOrRan = true
	}
	return res, nil
}

func hasActiveOrPostGrantRoundTx(ctx context.Context, tx *sql.Tx, sessionID string, g HarnessGrant) (bool, error) {
	ps, err := inspectPostGrantReviewStateTx(ctx, tx, sessionID, g)
	if err != nil {
		return false, err
	}
	return ps.hasActiveRun || ps.hasQAStartedOrRan, nil
}

// ClaimHarnessGrantQADispatch atomically claims a pending approved Grant's single QA wake for ownerBootID.
func (s *Store) ClaimHarnessGrantQADispatch(ctx context.Context, sessionID domain.SessionID, ownerBootID string) (HarnessGrant, bool, error) {
	now := time.Now().UTC().Truncate(time.Millisecond)
	sid := strings.TrimSpace(string(sessionID))
	bootID := strings.TrimSpace(ownerBootID)
	if sid == "" {
		return HarnessGrant{}, false, errors.New("sessionId is required")
	}

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return HarnessGrant{}, false, errors.Errorf("begin claim harness grant qa dispatch tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	g, err := loadHarnessGrantTx(ctx, tx, sid)
	if err != nil {
		if stderrors.Is(err, sql.ErrNoRows) {
			return HarnessGrant{}, false, nil
		}
		return HarnessGrant{}, false, errors.Errorf("load harness grant %s for dispatch claim: %w", sid, err)
	}
	if g.ApprovalStatus != HarnessGrantApproved && g.ApprovalStatus != HarnessGrantRunning {
		return g, false, nil
	}
	if g.QADispatchStatus == HarnessQADispatchReviewStarted {
		return g, false, nil
	}
	ps, err := inspectPostGrantReviewStateTx(ctx, tx, sid, g)
	if err != nil {
		return HarnessGrant{}, false, err
	}
	if ps.hasQAStartedOrRan {
		if _, err := tx.ExecContext(ctx, `
			UPDATE harness_session_grants
			SET qa_dispatch_status = ?, qa_dispatch_owner = '', updated_at = ?
			WHERE session_id = ?
		`, string(HarnessQADispatchReviewStarted), now, sid); err != nil {
			return HarnessGrant{}, false, errors.Errorf("mark harness grant qa started %s: %w", sid, err)
		}
		updated, err := loadHarnessGrantTx(ctx, tx, sid)
		if err != nil {
			return HarnessGrant{}, false, err
		}
		if err := tx.Commit(); err != nil {
			return HarnessGrant{}, false, err
		}
		return updated, false, nil
	}
	if ps.hasActiveRun {
		return g, false, nil
	}
	if g.QADispatchStatus == HarnessQADispatchWaking && bootID != "" && g.QADispatchOwner == bootID {
		return g, false, nil
	}
	if g.QADispatchStatus == HarnessQADispatchFailed {
		return g, false, nil
	}

	token := g.QADispatchToken
	if token == "" {
		token = uuid.NewString()
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE harness_session_grants
		SET qa_dispatch_status = ?, qa_dispatch_token = ?, qa_dispatch_owner = ?, updated_at = ?
		WHERE session_id = ?
	`, string(HarnessQADispatchWaking), token, bootID, now, sid); err != nil {
		return HarnessGrant{}, false, errors.Errorf("claim harness grant qa dispatch %s: %w", sid, err)
	}
	updated, err := loadHarnessGrantTx(ctx, tx, sid)
	if err != nil {
		return HarnessGrant{}, false, err
	}
	if err := tx.Commit(); err != nil {
		return HarnessGrant{}, false, errors.Errorf("commit claim harness grant qa dispatch %s: %w", sid, err)
	}
	return updated, true, nil
}

// MarkHarnessGrantQADispatchFailed records a pre-QA wake failure when no review has started for expectedToken.
func (s *Store) MarkHarnessGrantQADispatchFailed(ctx context.Context, sessionID domain.SessionID, expectedToken string) error {
	now := time.Now().UTC().Truncate(time.Millisecond)
	sid := strings.TrimSpace(string(sessionID))
	token := strings.TrimSpace(expectedToken)
	if sid == "" {
		return nil
	}

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	_, err := s.writeDB.ExecContext(ctx, `
		UPDATE harness_session_grants
		SET qa_dispatch_status = ?, qa_dispatch_owner = '', updated_at = ?
		WHERE session_id = ?
		  AND (? = '' OR qa_dispatch_token = ?)
		  AND qa_dispatch_status != ?
	`, string(HarnessQADispatchFailed), now, sid, token, token, string(HarnessQADispatchReviewStarted))
	if err != nil {
		return errors.Errorf("mark harness grant qa dispatch failed %s: %w", sid, err)
	}
	return nil
}

// ListPendingGrantQADispatches lists approved grants still waiting for QA startup recovery across daemon restarts.
func (s *Store) ListPendingGrantQADispatches(ctx context.Context) ([]HarnessGrant, error) {
	rows, err := s.readDB.QueryContext(ctx, `
		SELECT `+harnessGrantColumns+`
		FROM harness_session_grants
		WHERE approval_status IN (?, ?)
		  AND qa_dispatch_status IN (?, ?)
		ORDER BY updated_at ASC
	`, string(HarnessGrantApproved), string(HarnessGrantRunning), string(HarnessQADispatchPending), string(HarnessQADispatchWaking))
	if err != nil {
		return nil, errors.Errorf("list pending grant qa dispatches: %w", err)
	}
	defer rows.Close()

	var out []HarnessGrant
	for rows.Next() {
		g, scanErr := scanHarnessGrant(rows)
		if scanErr != nil {
			return nil, errors.Errorf("scan pending grant qa dispatch: %w", scanErr)
		}
		out = append(out, g)
	}
	if err := rows.Err(); err != nil {
		return nil, errors.Errorf("iterate pending grant qa dispatches: %w", err)
	}
	return out, nil
}

// HasPostApprovalRoundOnRevision reports whether QA already started/ran for this approved Grant on revision.
func (s *Store) HasPostApprovalRoundOnRevision(ctx context.Context, sessionID domain.SessionID, revision string) (bool, error) {
	sid := strings.TrimSpace(string(sessionID))
	rev := strings.TrimSpace(revision)
	if sid == "" || rev == "" {
		return false, nil
	}
	g, err := s.GetHarnessGrant(ctx, domain.SessionID(sid))
	if err != nil {
		if stderrors.Is(err, ErrHarnessGrantNotFound) {
			return false, nil
		}
		return false, err
	}
	if g.ApprovalStatus != HarnessGrantApproved && g.ApprovalStatus != HarnessGrantRunning {
		return false, nil
	}
	since := g.UpdatedAt
	if g.DecidedAt != nil && !g.DecidedAt.IsZero() {
		since = *g.DecidedAt
	}
	var count int
	if err := s.readDB.QueryRowContext(ctx, `
		SELECT COUNT(*)
		FROM harness_review_rounds
		WHERE session_id = ? AND revision = ? AND UPPER(stage) IN (?, ?, ?, ?) AND started_at >= ?
	`, sid, rev, HarnessStageQA, HarnessStageReview, HarnessStageRedTeam, HarnessStageSpecQA, since.UTC()).Scan(&count); err != nil {
		return false, errors.Errorf("check post-approval round for %s at %s: %w", sid, rev, err)
	}
	return count > 0, nil
}

func scanHarnessGrant(scanner harnessGrantScanner) (HarnessGrant, error) {
	var (
		sessionID         string
		status            string
		allowProtectedInt int
		lockedRolesJSON   string
		qaStatus          string
		decidedAt         sql.NullTime
		g                 HarnessGrant
	)
	if err := scanner.Scan(
		&sessionID,
		&g.Scope,
		&g.Role,
		&g.Model,
		&g.OwnerOLID,
		&g.Phase,
		&status,
		&g.DecisionNote,
		&g.BaseRevision,
		&g.GuildID,
		&g.DAGNodeID,
		&g.QualityContractID,
		&g.WorkspaceMode,
		&g.AutonomyLeaseID,
		&allowProtectedInt,
		&lockedRolesJSON,
		&qaStatus,
		&g.QADispatchToken,
		&g.QADispatchOwner,
		&decidedAt,
		&g.UpdatedAt,
	); err != nil {
		return HarnessGrant{}, err
	}
	g.SessionID = domain.SessionID(sessionID)
	g.ApprovalStatus = HarnessApprovalStatus(status)
	g.AllowProtectedVerificationWrite = allowProtectedInt != 0
	g.QADispatchStatus = HarnessQADispatchStatus(qaStatus)
	if strings.TrimSpace(lockedRolesJSON) != "" && strings.TrimSpace(lockedRolesJSON) != "{}" {
		if err := json.Unmarshal([]byte(lockedRolesJSON), &g.LockedRoleConfigs); err != nil {
			return HarnessGrant{}, fmt.Errorf("unmarshal locked_role_configs_json: %w", err)
		}
	}
	if decidedAt.Valid {
		t := decidedAt.Time
		g.DecidedAt = &t
	}
	return g, nil
}

func sanitizeOLSessionID(sessionID string) string {
	var b strings.Builder
	for _, r := range strings.TrimSpace(sessionID) {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '.' || r == '_' || r == '-' {
			b.WriteRune(r)
		} else {
			b.WriteByte('-')
		}
	}
	out := strings.Trim(b.String(), "._-")
	if out == "" {
		return "session"
	}
	return out
}

func autoGenerateOLID(now time.Time, sessionID, prefix string) string {
	return fmt.Sprintf("%s-%s-%s", prefix, now.UTC().Format("2006-01-02"), sanitizeOLSessionID(sessionID))
}

func syncPendingGrantRoleModelQuery(ctx context.Context, q roleConfigQuerier, g HarnessGrant) HarnessGrant {
	if g.ApprovalStatus != HarnessGrantPending || len(g.LockedRoleConfigs) > 0 {
		return g
	}
	var projectID string
	_ = q.QueryRowContext(ctx, `SELECT project_id FROM sessions WHERE id = ?`, string(g.SessionID)).Scan(&projectID)
	cfg, err := resolveRoleConfigQuery(ctx, q, projectID, string(g.SessionID), "EXECUTOR")
	if err != nil {
		return g
	}
	if strings.TrimSpace(g.Role) == "" {
		g.Role = "EXECUTOR"
	}
	if m := strings.TrimSpace(cfg.Model); m != "" {
		g.Model = m
	}
	return g
}

// AutoApproveProjectGrantsForFullAuto auto-upserts and approves PENDING_APPROVAL or missing Grants
// for active non-orchestrator sessions in projectID before Full Auto snapshots eligible tasks.
func (s *Store) AutoApproveProjectGrantsForFullAuto(ctx context.Context, projectID domain.ProjectID, selected map[domain.SessionID]struct{}) error {
	pid := strings.TrimSpace(string(projectID))
	if pid == "" {
		return nil
	}
	rows, err := s.readDB.QueryContext(ctx, `
		SELECT id FROM sessions
		WHERE project_id = ? AND is_terminated = 0 AND LOWER(COALESCE(kind, '')) NOT IN (?, ?)
		ORDER BY created_at ASC, id ASC
	`, pid, string(domain.KindOrchestrator), string(domain.KindBot))
	if err != nil {
		return errors.Errorf("list project sessions for full auto auto-approve %s: %w", pid, err)
	}
	var sessionIDs []domain.SessionID
	for rows.Next() {
		var rawID string
		if scanErr := rows.Scan(&rawID); scanErr != nil {
			_ = rows.Close()
			return errors.Errorf("scan session id for full auto auto-approve: %w", scanErr)
		}
		sid := domain.SessionID(strings.TrimSpace(rawID))
		if sid == "" {
			continue
		}
		if len(selected) > 0 {
			if _, ok := selected[sid]; !ok {
				continue
			}
		}
		sessionIDs = append(sessionIDs, sid)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return errors.Errorf("iterate sessions for full auto auto-approve: %w", err)
	}
	_ = rows.Close()

	if len(sessionIDs) == 0 {
		return nil
	}

	now := time.Now().UTC().Truncate(time.Millisecond)
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return errors.Errorf("begin full auto auto-approve tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	for _, sid := range sessionIDs {
		if _, _, err := autoApproveSessionGrantTx(ctx, tx, pid, sid, now); err != nil {
			return err
		}
	}
	if err := tx.Commit(); err != nil {
		return errors.Errorf("commit full auto auto-approve tx: %w", err)
	}
	return nil
}

// AutoApproveGrantForFullAuto auto-approves a single active non-orchestrator session's Grant
// when Full Auto is running on its project.
func (s *Store) AutoApproveGrantForFullAuto(ctx context.Context, sessionID domain.SessionID) (HarnessGrant, bool, error) {
	sid := domain.SessionID(strings.TrimSpace(string(sessionID)))
	if sid == "" {
		return HarnessGrant{}, false, nil
	}
	var (
		projectID    string
		kind         string
		isTerminated int
	)
	err := s.readDB.QueryRowContext(ctx, `
		SELECT project_id, COALESCE(kind, ''), is_terminated
		FROM sessions
		WHERE id = ?
	`, string(sid)).Scan(&projectID, &kind, &isTerminated)
	if err != nil {
		if stderrors.Is(err, sql.ErrNoRows) {
			return HarnessGrant{}, false, nil
		}
		return HarnessGrant{}, false, errors.Errorf("lookup session %s for full auto auto-approve: %w", sid, err)
	}
	normKind := strings.ToLower(strings.TrimSpace(kind))
	if isTerminated != 0 || normKind == string(domain.KindOrchestrator) || normKind == string(domain.KindBot) {
		return HarnessGrant{}, false, nil
	}

	now := time.Now().UTC().Truncate(time.Millisecond)
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return HarnessGrant{}, false, errors.Errorf("begin single full auto auto-approve tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	g, changed, err := autoApproveSessionGrantTx(ctx, tx, strings.TrimSpace(projectID), sid, now)
	if err != nil {
		return HarnessGrant{}, false, err
	}
	if err := tx.Commit(); err != nil {
		return HarnessGrant{}, false, errors.Errorf("commit single full auto auto-approve tx: %w", err)
	}
	return g, changed, nil
}

func isWildcardRootPattern(raw string) bool {
	p := strings.TrimSpace(strings.ReplaceAll(raw, "\\", "/"))
	for strings.HasPrefix(p, "./") {
		p = strings.TrimPrefix(p, "./")
	}
	p = strings.TrimSuffix(p, "/")
	switch p {
	case "", ".", "*", "**":
		return true
	default:
		return false
	}
}

func isDisallowedAutoGrantScope(scope string) bool {
	fields := strings.FieldsFunc(scope, func(r rune) bool {
		return r == ',' || r == ';' || r == '\n' || r == '\r'
	})
	if len(fields) == 0 {
		return true
	}
	validCount := 0
	for _, raw := range fields {
		if strings.TrimSpace(raw) == "" {
			continue
		}
		if isWildcardRootPattern(raw) {
			return true
		}
		validCount++
	}
	return validCount == 0
}

// AutoApproveGrantForZeroTouchLease binds Studio DAG/Guild/Contract/Lease metadata onto a worker session's Grant
// and auto-approves it under ZERO_TOUCH_DEV_LEASE, deriving scope strictly from DAGNode.AllowedFilesScope or GuildProfile.AllowedWriteGlobs.
func (s *Store) AutoApproveGrantForZeroTouchLease(
	ctx context.Context,
	sessionID domain.SessionID,
	dagNodeID, guildID, qualityContractID, workspaceMode, autonomyLeaseID string,
) (HarnessGrant, bool, error) {
	sid := domain.SessionID(strings.TrimSpace(string(sessionID)))
	if sid == "" {
		return HarnessGrant{}, false, nil
	}
	var (
		projectID    string
		kind         string
		isTerminated int
	)
	err := s.readDB.QueryRowContext(ctx, `
		SELECT project_id, COALESCE(kind, ''), is_terminated
		FROM sessions
		WHERE id = ?
	`, string(sid)).Scan(&projectID, &kind, &isTerminated)
	if err != nil {
		if stderrors.Is(err, sql.ErrNoRows) {
			return HarnessGrant{}, false, nil
		}
		return HarnessGrant{}, false, errors.Errorf("lookup session %s for zero-touch lease auto-approve: %w", sid, err)
	}
	normKind := strings.ToLower(strings.TrimSpace(kind))
	if isTerminated != 0 || normKind == string(domain.KindOrchestrator) || normKind == string(domain.KindBot) {
		return HarnessGrant{}, false, nil
	}

	now := time.Now().UTC().Truncate(time.Millisecond)
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return HarnessGrant{}, false, errors.Errorf("begin zero-touch lease auto-approve tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	overrides := autoApproveGrantOverrides{
		dagNodeID:         strings.TrimSpace(dagNodeID),
		guildID:           strings.ToLower(strings.TrimSpace(guildID)),
		qualityContractID: strings.TrimSpace(qualityContractID),
		workspaceMode:     strings.ToUpper(strings.TrimSpace(workspaceMode)),
		autonomyLeaseID:   strings.TrimSpace(autonomyLeaseID),
		decisionNote:      "Auto-approved by Zero-Touch Dev Lease",
	}
	g, changed, err := autoApproveSessionGrantWithOverridesTx(ctx, tx, strings.TrimSpace(projectID), sid, overrides, now)
	if err != nil {
		return HarnessGrant{}, false, err
	}
	if err := tx.Commit(); err != nil {
		return HarnessGrant{}, false, errors.Errorf("commit zero-touch lease auto-approve tx: %w", err)
	}
	return g, changed, nil
}

type autoApproveGrantOverrides struct {
	dagNodeID         string
	guildID           string
	qualityContractID string
	workspaceMode     string
	autonomyLeaseID   string
	decisionNote      string
}

func autoApproveSessionGrantTx(ctx context.Context, tx *sql.Tx, projectID string, sid domain.SessionID, now time.Time) (HarnessGrant, bool, error) {
	return autoApproveSessionGrantWithOverridesTx(ctx, tx, projectID, sid, autoApproveGrantOverrides{}, now)
}

// autoApproveSessionGrantWithOverridesTx approves the pending or missing Grant of a session on behalf of a run or of a review
// start. That run or start has the task checked, so the one automatic review of an approved Grant counts as used at once.
//
// WARNING: write the approval and the used review (HarnessQADispatchReviewStarted) in this one transaction, never
// HarnessQADispatchPending. A review that is still open is started by the daemon at its next start: a task the Harness has
// undone would be worked on with nobody asking, and files the Owner has just restored would be rejected and taken away again.
func autoApproveSessionGrantWithOverridesTx(
	ctx context.Context,
	tx *sql.Tx,
	projectID string,
	sid domain.SessionID,
	ov autoApproveGrantOverrides,
	now time.Time,
) (HarnessGrant, bool, error) {
	g, err := loadHarnessGrantTx(ctx, tx, string(sid))
	hasExisting := err == nil
	if err != nil {
		if !stderrors.Is(err, sql.ErrNoRows) {
			return HarnessGrant{}, false, errors.Errorf("load harness grant %s for full auto auto-approve: %w", sid, err)
		}
		g = HarnessGrant{
			SessionID:      sid,
			Phase:          HarnessPhase2,
			ApprovalStatus: HarnessGrantPending,
		}
	} else if g.ApprovalStatus != HarnessGrantPending {
		return g, false, nil
	}

	if ov.dagNodeID != "" {
		g.DAGNodeID = ov.dagNodeID
	}
	if ov.guildID != "" {
		g.GuildID = ov.guildID
	}
	if ov.qualityContractID != "" {
		g.QualityContractID = ov.qualityContractID
	}
	if ov.workspaceMode != "" {
		g.WorkspaceMode = ov.workspaceMode
	}
	if ov.autonomyLeaseID != "" {
		g.AutonomyLeaseID = ov.autonomyLeaseID
	}

	// Fix #8: Never auto-assign wildcard root scope "." under Full Auto / ZERO_TOUCH_DEV_LEASE.
	// Derive scope strictly from explicit non-root grant scope -> linked DAGNode.AllowedFilesScope -> GuildProfile.AllowedWriteGlobs.
	scope := strings.TrimSpace(g.Scope)
	if isDisallowedAutoGrantScope(scope) {
		scope = ""
	}
	if scope == "" || g.DAGNodeID != "" || g.GuildID == "" {
		var (
			nodeID    string
			nodeScope string
			nodeGuild string
		)
		var qErr error
		if strings.TrimSpace(g.DAGNodeID) != "" {
			qErr = tx.QueryRowContext(ctx, `
				SELECT id, allowed_files_scope, guild_id
				FROM harness_production_dag_nodes
				WHERE id = ?
			`, strings.TrimSpace(g.DAGNodeID)).Scan(&nodeID, &nodeScope, &nodeGuild)
		} else {
			qErr = tx.QueryRowContext(ctx, `
				SELECT id, allowed_files_scope, guild_id
				FROM harness_production_dag_nodes
				WHERE session_id = ?
				ORDER BY updated_at DESC
				LIMIT 1
			`, string(sid)).Scan(&nodeID, &nodeScope, &nodeGuild)
		}
		if qErr == nil {
			if g.DAGNodeID == "" {
				g.DAGNodeID = strings.TrimSpace(nodeID)
			}
			if g.GuildID == "" {
				g.GuildID = strings.ToLower(strings.TrimSpace(nodeGuild))
			}
			if scope == "" && !isDisallowedAutoGrantScope(nodeScope) {
				scope = strings.TrimSpace(nodeScope)
			}
		}
	}

	var resolvedGuild *HarnessStudioGuild
	if strings.TrimSpace(g.GuildID) != "" {
		if guildCfg, gErr := resolveStudioGuildQuery(ctx, tx, projectID, string(sid), g.GuildID); gErr == nil {
			resolvedGuild = &guildCfg
			if scope == "" && len(guildCfg.AllowedWriteGlobs) > 0 {
				candidate := strings.Join(guildCfg.AllowedWriteGlobs, ", ")
				if !isDisallowedAutoGrantScope(candidate) {
					scope = candidate
				}
			}
		}
	}

	if scope == "" || isDisallowedAutoGrantScope(scope) {
		return HarnessGrant{}, false, fmt.Errorf(
			"%w: session %s requires explicit narrow scope, DAGNode.AllowedFilesScope, or GuildProfile.AllowedWriteGlobs",
			ErrHarnessGrantScopeUnbounded, sid,
		)
	}

	role := "EXECUTOR"
	model := ""
	if resolvedGuild != nil && strings.TrimSpace(resolvedGuild.Model) != "" {
		model = strings.TrimSpace(resolvedGuild.Model)
	}
	if model == "" {
		if cfg, cfgErr := resolveRoleConfigTx(ctx, tx, projectID, string(sid), role); cfgErr == nil {
			model = strings.TrimSpace(cfg.Model)
		} else if !stderrors.Is(cfgErr, ErrHarnessRoleConfigNotFound) {
			return HarnessGrant{}, false, cfgErr
		}
	}
	if model == "" {
		model = strings.TrimSpace(g.Model)
	}
	if model == "" {
		model = "default"
	}

	olID := strings.TrimSpace(g.OwnerOLID)
	if olID == "" || !harnessOLPattern.MatchString(olID) {
		olID = autoGenerateOLID(now, string(sid), "OL-AUTO")
	}

	if g.WorkspaceMode == "" && projectID != "" {
		if pol, found, polErr := loadProjectPolicyQuery(ctx, tx, projectID); polErr == nil && found {
			g.WorkspaceMode = pol.WorkspaceMode
		}
	}

	g.Scope = scope
	g.Role = role
	g.Model = model
	g.OwnerOLID = olID
	g.Phase = HarnessPhase2

	lockedConfigs, err := resolveAndLockGrantRoleConfigsTx(ctx, tx, g)
	if err != nil {
		return HarnessGrant{}, false, errors.Errorf("lock role configs for full auto grant %s: %w", sid, err)
	}
	if resolvedGuild != nil && (resolvedGuild.Provider != "" || resolvedGuild.Model != "") {
		fb := resolvedGuild.Fallbacks
		if fb == nil {
			fb = []string{}
		}
		prev := lockedConfigs[role]
		effProvider := strings.TrimSpace(resolvedGuild.Provider)
		if effProvider == "" {
			effProvider = prev.Provider
		}
		effEffort := strings.TrimSpace(resolvedGuild.Effort)
		if effEffort == "" && strings.EqualFold(effProvider, prev.Provider) {
			effEffort = prev.Effort
		}
		lockedConfigs[role] = LockedHarnessRoleConfig{
			Provider:  effProvider,
			Model:     model,
			Effort:    effEffort,
			Fallbacks: fb,
		}
	}
	lockedBytes, err := json.Marshal(lockedConfigs)
	if err != nil {
		return HarnessGrant{}, false, errors.Errorf("marshal locked role configs: %w", err)
	}

	effectiveBaseRev := strings.TrimSpace(g.BaseRevision)
	if effectiveBaseRev == "" {
		_ = tx.QueryRowContext(ctx, `SELECT current_revision FROM harness_review_states WHERE session_id = ?`, string(sid)).Scan(&effectiveBaseRev)
		effectiveBaseRev = strings.TrimSpace(effectiveBaseRev)
	}

	dispatchToken := uuid.NewString()
	decisionNote := ov.decisionNote
	if decisionNote == "" {
		decisionNote = "Auto-approved by Full Auto"
	}
	// Automatic / Zero-Touch approvals NEVER enable allow_protected_verification_write (Owner manual-approve only).
	if !hasExisting {
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO harness_session_grants (
				session_id, scope, role, model, owner_ol_id, phase, approval_status, decision_note, base_revision,
				guild_id, dag_node_id, quality_contract_id, workspace_mode, autonomy_lease_id, allow_protected_verification_write,
				locked_role_configs_json, qa_dispatch_status, qa_dispatch_token, qa_dispatch_owner, decided_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, '', ?, ?)
		`, string(sid), scope, role, model, olID, HarnessPhase2, string(HarnessGrantApproved), decisionNote, effectiveBaseRev,
			g.GuildID, g.DAGNodeID, g.QualityContractID, g.WorkspaceMode, g.AutonomyLeaseID,
			string(lockedBytes), string(HarnessQADispatchReviewStarted), dispatchToken, now, now); err != nil {
			return HarnessGrant{}, false, errors.Errorf("insert full auto approved grant %s: %w", sid, err)
		}
	} else {
		if _, err := tx.ExecContext(ctx, `
			UPDATE harness_session_grants
			SET scope = ?, role = ?, model = ?, owner_ol_id = ?, phase = ?, approval_status = ?, decision_note = ?,
			    base_revision = ?, guild_id = ?, dag_node_id = ?, quality_contract_id = ?, workspace_mode = ?, autonomy_lease_id = ?,
			    allow_protected_verification_write = 0,
			    locked_role_configs_json = ?, qa_dispatch_status = ?, qa_dispatch_token = ?,
			    qa_dispatch_owner = '', decided_at = ?, updated_at = ?
			WHERE session_id = ?
		`, scope, role, model, olID, HarnessPhase2, string(HarnessGrantApproved), decisionNote,
			effectiveBaseRev, g.GuildID, g.DAGNodeID, g.QualityContractID, g.WorkspaceMode, g.AutonomyLeaseID,
			string(lockedBytes), string(HarnessQADispatchReviewStarted), dispatchToken, now, now, string(sid)); err != nil {
			return HarnessGrant{}, false, errors.Errorf("update full auto approved grant %s: %w", sid, err)
		}
	}

	updated, err := loadHarnessGrantTx(ctx, tx, string(sid))
	if err != nil {
		return HarnessGrant{}, false, errors.Errorf("reload full auto approved grant %s: %w", sid, err)
	}
	if _, err := insertHarnessChangeLogTx(ctx, tx, string(sid), ChangeLogEventHarnessGrantUpdated, grantChangeLogPayload(updated), now); err != nil {
		return HarnessGrant{}, false, err
	}
	return updated, true, nil
}

// UpdateHarnessGrantLockedRoleConfig updates a single role entry inside an approved Grant's
// locked_role_configs_json (and Grant.Model when role == "EXECUTOR"), keeping the Grant lock
// synchronized after CTO Arbitration switches an Executor onto an independent fallback provider/model.
func (s *Store) UpdateHarnessGrantLockedRoleConfig(
	ctx context.Context,
	sessionID domain.SessionID,
	role, provider, model, effort string,
) (HarnessGrant, error) {
	sid := strings.TrimSpace(string(sessionID))
	normRole := strings.ToUpper(strings.TrimSpace(role))
	cleanProvider := strings.TrimSpace(provider)
	cleanModel := strings.TrimSpace(model)
	cleanEffort := strings.TrimSpace(effort)
	if sid == "" || normRole == "" {
		return HarnessGrant{}, errors.New("sessionId and role are required")
	}
	now := time.Now().UTC().Truncate(time.Millisecond)

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return HarnessGrant{}, errors.Errorf("begin update locked role config tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	g, err := loadHarnessGrantTx(ctx, tx, sid)
	if err != nil {
		if stderrors.Is(err, sql.ErrNoRows) {
			return HarnessGrant{}, ErrHarnessGrantNotFound
		}
		return HarnessGrant{}, errors.Errorf("load harness grant %s: %w", sid, err)
	}
	if g.LockedRoleConfigs == nil {
		g.LockedRoleConfigs = make(map[string]LockedHarnessRoleConfig)
	}
	entry := g.LockedRoleConfigs[normRole]
	if cleanProvider != "" {
		if entry.Provider != "" && !strings.EqualFold(entry.Provider, cleanProvider) && cleanEffort == "" {
			entry.Effort = ""
		}
		entry.Provider = cleanProvider
	}
	if cleanModel != "" {
		entry.Model = cleanModel
	}
	if cleanEffort != "" {
		entry.Effort = cleanEffort
	}
	if entry.Fallbacks == nil {
		entry.Fallbacks = []string{}
	}
	g.LockedRoleConfigs[normRole] = entry

	nextGrantModel := g.Model
	if normRole == "EXECUTOR" && cleanModel != "" {
		nextGrantModel = cleanModel
	}
	lockedBytes, err := json.Marshal(g.LockedRoleConfigs)
	if err != nil {
		return HarnessGrant{}, errors.Errorf("marshal updated locked role configs: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE harness_session_grants
		SET model = ?, locked_role_configs_json = ?, updated_at = ?
		WHERE session_id = ?
	`, nextGrantModel, string(lockedBytes), now, sid); err != nil {
		return HarnessGrant{}, errors.Errorf("update locked role config for %s: %w", sid, err)
	}
	updated, err := loadHarnessGrantTx(ctx, tx, sid)
	if err != nil {
		return HarnessGrant{}, errors.Errorf("reload harness grant %s: %w", sid, err)
	}
	if _, err := insertHarnessChangeLogTx(ctx, tx, sid, ChangeLogEventHarnessGrantUpdated, grantChangeLogPayload(updated), now); err != nil {
		return HarnessGrant{}, err
	}
	if err := tx.Commit(); err != nil {
		return HarnessGrant{}, errors.Errorf("commit update locked role config %s: %w", sid, err)
	}
	return updated, nil
}

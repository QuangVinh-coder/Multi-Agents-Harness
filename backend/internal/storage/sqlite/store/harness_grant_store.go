package store

import (
	"context"
	"database/sql"
	stderrors "errors"
	"fmt"
	"regexp"
	"strings"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
)

// HarnessApprovalStatus represents the Milestone 1 Assignment Grant lifecycle state.
type HarnessApprovalStatus string

const (
	HarnessGrantPending  HarnessApprovalStatus = "PENDING_APPROVAL"
	HarnessGrantApproved HarnessApprovalStatus = "APPROVED_WAITING_RUN"
	HarnessGrantRunning  HarnessApprovalStatus = "RUNNING"
	HarnessGrantRejected HarnessApprovalStatus = "REJECTED"
)

const HarnessPhase2 = "PHASE_2"

var (
	ErrHarnessGrantNotFound          = stderrors.New("harness session grant not found")
	ErrHarnessGrantIncomplete        = stderrors.New("harness grant missing required phase 2 fields")
	ErrHarnessGrantInvalidTransition = stderrors.New("harness grant cannot transition to running before approval")
)

var harnessOLPattern = regexp.MustCompile(`^OL-[A-Za-z0-9][A-Za-z0-9._-]*$`)

// HarnessGrant stores Harness role routing and Assignment Grant approval state for one session.
type HarnessGrant struct {
	SessionID      domain.SessionID      `json:"sessionId"`
	Scope          string                `json:"scope"`
	Role           string                `json:"role"`
	Model          string                `json:"model"`
	OwnerOLID      string                `json:"ownerOlId"`
	Phase          string                `json:"phase"`
	ApprovalStatus HarnessApprovalStatus `json:"approvalStatus"`
	DecisionNote   string                `json:"decisionNote"`
	DecidedAt      *time.Time            `json:"decidedAt,omitempty"`
	UpdatedAt      time.Time             `json:"updatedAt"`
}

// UpsertHarnessGrantInput supplies editable Assignment Grant metadata for a session.
type UpsertHarnessGrantInput struct {
	SessionID domain.SessionID
	Scope     string
	Role      string
	Model     string
	OwnerOLID string
	Phase     string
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

// GetHarnessGrant loads a single session's Harness Assignment Grant.
func (s *Store) GetHarnessGrant(ctx context.Context, sessionID domain.SessionID) (HarnessGrant, error) {
	row := s.readDB.QueryRowContext(ctx, `
		SELECT session_id, scope, role, model, owner_ol_id, phase, approval_status, decision_note, decided_at, updated_at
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
	return g, nil
}

// ListHarnessGrants returns all stored Harness Assignment Grants keyed by session ID.
func (s *Store) ListHarnessGrants(ctx context.Context) ([]HarnessGrant, error) {
	rows, err := s.readDB.QueryContext(ctx, `
		SELECT session_id, scope, role, model, owner_ol_id, phase, approval_status, decision_note, decided_at, updated_at
		FROM harness_session_grants
		ORDER BY updated_at DESC
	`)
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

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	_, err := s.writeDB.ExecContext(ctx, `
		INSERT INTO harness_session_grants (
			session_id, scope, role, model, owner_ol_id, phase, approval_status, decision_note, decided_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, '', NULL, ?)
		ON CONFLICT(session_id) DO UPDATE SET
			scope = excluded.scope,
			role = excluded.role,
			model = excluded.model,
			owner_ol_id = excluded.owner_ol_id,
			phase = excluded.phase,
			approval_status = CASE
				WHEN harness_session_grants.approval_status = 'REJECTED' THEN 'PENDING_APPROVAL'
				WHEN harness_session_grants.approval_status = 'APPROVED_WAITING_RUN' THEN 'PENDING_APPROVAL'
				ELSE harness_session_grants.approval_status
			END,
			decided_at = CASE
				WHEN harness_session_grants.approval_status IN ('REJECTED', 'APPROVED_WAITING_RUN') THEN NULL
				ELSE harness_session_grants.decided_at
			END,
			updated_at = excluded.updated_at
	`, string(in.SessionID), scope, role, model, olID, phase, string(HarnessGrantPending), now)
	if err != nil {
		return HarnessGrant{}, errors.Errorf("upsert harness grant %s: %w", in.SessionID, err)
	}
	return s.GetHarnessGrant(ctx, in.SessionID)
}

// ApproveHarnessGrant validates mandatory Phase 2 fields and transitions the grant to APPROVED_WAITING_RUN (never RUNNING).
func (s *Store) ApproveHarnessGrant(ctx context.Context, sessionID domain.SessionID, note string) (HarnessGrant, error) {
	now := time.Now().UTC().Truncate(time.Millisecond)
	cleanNote := strings.TrimSpace(note)

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	row := s.writeDB.QueryRowContext(ctx, `
		SELECT session_id, scope, role, model, owner_ol_id, phase, approval_status, decision_note, decided_at, updated_at
		FROM harness_session_grants
		WHERE session_id = ?
	`, string(sessionID))
	g, err := scanHarnessGrant(row)
	if err != nil {
		if stderrors.Is(err, sql.ErrNoRows) {
			return HarnessGrant{}, ErrHarnessGrantNotFound
		}
		return HarnessGrant{}, errors.Errorf("load harness grant %s for approval: %w", sessionID, err)
	}
	if err := g.ValidatePhase2(); err != nil {
		return HarnessGrant{}, err
	}

	nextStatus := HarnessGrantApproved
	if g.ApprovalStatus == HarnessGrantRunning {
		nextStatus = HarnessGrantRunning
	}
	if _, err := s.writeDB.ExecContext(ctx, `
		UPDATE harness_session_grants
		SET approval_status = ?, decision_note = ?, decided_at = ?, updated_at = ?
		WHERE session_id = ?
	`, string(nextStatus), cleanNote, now, now, string(sessionID)); err != nil {
		return HarnessGrant{}, errors.Errorf("approve harness grant %s: %w", sessionID, err)
	}
	return s.GetHarnessGrant(ctx, sessionID)
}

// RejectHarnessGrant records Owner rejection for a session's Assignment Grant.
func (s *Store) RejectHarnessGrant(ctx context.Context, sessionID domain.SessionID, note string) (HarnessGrant, error) {
	now := time.Now().UTC().Truncate(time.Millisecond)
	cleanNote := strings.TrimSpace(note)

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	res, err := s.writeDB.ExecContext(ctx, `
		UPDATE harness_session_grants
		SET approval_status = ?, decision_note = ?, decided_at = ?, updated_at = ?
		WHERE session_id = ?
	`, string(HarnessGrantRejected), cleanNote, now, now, string(sessionID))
	if err != nil {
		return HarnessGrant{}, errors.Errorf("reject harness grant %s: %w", sessionID, err)
	}
	affected, _ := res.RowsAffected()
	if affected == 0 {
		return HarnessGrant{}, ErrHarnessGrantNotFound
	}
	return s.GetHarnessGrant(ctx, sessionID)
}

// MarkHarnessGrantRunning transitions an APPROVED_WAITING_RUN grant to RUNNING when execution begins.
func (s *Store) MarkHarnessGrantRunning(ctx context.Context, sessionID domain.SessionID) (HarnessGrant, error) {
	now := time.Now().UTC().Truncate(time.Millisecond)

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	row := s.writeDB.QueryRowContext(ctx, `
		SELECT session_id, scope, role, model, owner_ol_id, phase, approval_status, decision_note, decided_at, updated_at
		FROM harness_session_grants
		WHERE session_id = ?
	`, string(sessionID))
	g, err := scanHarnessGrant(row)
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
	if _, err := s.writeDB.ExecContext(ctx, `
		UPDATE harness_session_grants
		SET approval_status = ?, updated_at = ?
		WHERE session_id = ?
	`, string(HarnessGrantRunning), now, string(sessionID)); err != nil {
		return HarnessGrant{}, errors.Errorf("mark harness grant running %s: %w", sessionID, err)
	}
	return s.GetHarnessGrant(ctx, sessionID)
}

// MarkHarnessGrantRunningIfWaiting transitions a grant from APPROVED_WAITING_RUN to RUNNING if one exists.
func (s *Store) MarkHarnessGrantRunningIfWaiting(ctx context.Context, sessionID domain.SessionID) (bool, error) {
	now := time.Now().UTC().Truncate(time.Millisecond)

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	res, err := s.writeDB.ExecContext(ctx, `
		UPDATE harness_session_grants
		SET approval_status = ?, updated_at = ?
		WHERE session_id = ? AND approval_status = ?
	`, string(HarnessGrantRunning), now, string(sessionID), string(HarnessGrantApproved))
	if err != nil {
		return false, errors.Errorf("mark harness grant running if waiting %s: %w", sessionID, err)
	}
	affected, _ := res.RowsAffected()
	return affected > 0, nil
}

type harnessGrantScanner interface {
	Scan(dest ...any) error
}

func scanHarnessGrant(scanner harnessGrantScanner) (HarnessGrant, error) {
	var (
		sessionID string
		status    string
		decidedAt sql.NullTime
		g         HarnessGrant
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
		&decidedAt,
		&g.UpdatedAt,
	); err != nil {
		return HarnessGrant{}, err
	}
	g.SessionID = domain.SessionID(sessionID)
	g.ApprovalStatus = HarnessApprovalStatus(status)
	if decidedAt.Valid {
		t := decidedAt.Time
		g.DecidedAt = &t
	}
	return g, nil
}

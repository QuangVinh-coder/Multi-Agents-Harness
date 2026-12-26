package store

import (
	"context"
	"database/sql"
	stderrors "errors"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
)

// HarnessExperienceMemory stores a distilled defect lesson keyed by (project_id, guild_id, defect_fingerprint).
type HarnessExperienceMemory struct {
	ID                string           `json:"id"`
	ProjectID         domain.ProjectID `json:"projectId"`
	GuildID           string           `json:"guildId"`
	SourceSessionID   domain.SessionID `json:"sourceSessionId,omitempty"`
	SourceRoundID     string           `json:"sourceRoundId,omitempty"`
	DefectFingerprint string           `json:"defectFingerprint"`
	Severity          string           `json:"severity"`
	Symptom           string           `json:"symptom"`
	RootCause         string           `json:"rootCause"`
	GuardrailRule     string           `json:"guardrailRule"`
	ReproCheck        string           `json:"reproCheck,omitempty"`
	PromotedGateCmd   string           `json:"promotedGateCmd,omitempty"`
	HitCount          int              `json:"hitCount"`
	Status            string           `json:"status"`
	CreatedAt         time.Time        `json:"createdAt"`
	UpdatedAt         time.Time        `json:"updatedAt"`
}

// UpsertHarnessExperienceMemoryInput supplies fields to record or increment a guild Experience Memory by defectFingerprint.
type UpsertHarnessExperienceMemoryInput struct {
	ID                string
	ProjectID         domain.ProjectID
	GuildID           string
	SourceSessionID   domain.SessionID
	SourceRoundID     string
	DefectFingerprint string
	Severity          string
	Symptom           string
	RootCause         string
	GuardrailRule     string
	ReproCheck        string
	PromotedGateCmd   string
	Status            string
}

// SeedHarnessExperienceMemoryInput matches the canonical JSON schema of .harness/seed/operational_pitfalls_9.json.
type SeedHarnessExperienceMemoryInput struct {
	ID                string `json:"id"`
	GuildID           string `json:"guildId"`
	DefectFingerprint string `json:"defectFingerprint"`
	Severity          string `json:"severity"`
	Symptom           string `json:"symptom"`
	RootCause         string `json:"rootCause"`
	GuardrailRule     string `json:"guardrailRule"`
	ReproCheck        string `json:"reproCheck"`
	PromotedGateCmd   string `json:"promotedGateCmd"`
	HitCount          int    `json:"hitCount,omitempty"`
	Status            string `json:"status"`
}

const harnessExperienceMemoryColumns = `id, project_id, guild_id, source_session_id, source_round_id,
	defect_fingerprint, severity, symptom, root_cause, guardrail_rule, repro_check, promoted_gate_cmd,
	hit_count, status, created_at, updated_at`

func normalizeExperienceStatus(raw string) (string, error) {
	st := strings.ToUpper(strings.TrimSpace(raw))
	if st == "" {
		return HarnessExperienceStatusActive, nil
	}
	switch st {
	case HarnessExperienceStatusActive, HarnessExperienceStatusPromoted, HarnessExperienceStatusArchived:
		return st, nil
	default:
		return "", errors.Errorf("invalid experience memory status %q", raw)
	}
}

// UpsertHarnessExperienceMemory inserts a new Experience Memory or atomically increments hit_count on matching
// (project_id, guild_id, defect_fingerprint), emitting harness_memory_updated.
func (s *Store) UpsertHarnessExperienceMemory(ctx context.Context, in UpsertHarnessExperienceMemoryInput) (HarnessExperienceMemory, error) {
	pid := strings.TrimSpace(string(in.ProjectID))
	gid := strings.ToLower(strings.TrimSpace(in.GuildID))
	fp := strings.TrimSpace(in.DefectFingerprint)
	symptom := strings.TrimSpace(in.Symptom)
	rootCause := strings.TrimSpace(in.RootCause)
	guardrail := strings.TrimSpace(in.GuardrailRule)
	if pid == "" || gid == "" || fp == "" || symptom == "" || rootCause == "" || guardrail == "" {
		return HarnessExperienceMemory{}, errors.New("projectId, guildId, defectFingerprint, symptom, rootCause, and guardrailRule are required")
	}
	status, err := normalizeExperienceStatus(in.Status)
	if err != nil {
		return HarnessExperienceMemory{}, err
	}
	sev := strings.ToUpper(strings.TrimSpace(in.Severity))
	if sev == "" {
		sev = "MAJOR"
	}
	id := strings.TrimSpace(in.ID)
	if id == "" {
		id = uuid.NewString()
	}
	now := time.Now().UTC().Truncate(time.Millisecond)

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return HarnessExperienceMemory{}, errors.Errorf("begin upsert experience memory tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	var otherPID string
	if qErr := tx.QueryRowContext(ctx, `SELECT project_id FROM harness_experience_memories WHERE id = ?`, id).Scan(&otherPID); qErr == nil && otherPID != pid {
		id = pid + ":" + id
	}

	_, err = tx.ExecContext(ctx, `
		INSERT INTO harness_experience_memories (
			id, project_id, guild_id, source_session_id, source_round_id,
			defect_fingerprint, severity, symptom, root_cause, guardrail_rule,
			repro_check, promoted_gate_cmd, hit_count, status, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
		ON CONFLICT(project_id, guild_id, defect_fingerprint) DO UPDATE SET
			source_session_id = CASE WHEN excluded.source_session_id != '' THEN excluded.source_session_id ELSE harness_experience_memories.source_session_id END,
			source_round_id = CASE WHEN excluded.source_round_id != '' THEN excluded.source_round_id ELSE harness_experience_memories.source_round_id END,
			severity = excluded.severity,
			symptom = excluded.symptom,
			root_cause = excluded.root_cause,
			guardrail_rule = excluded.guardrail_rule,
			repro_check = CASE WHEN excluded.repro_check != '' THEN excluded.repro_check ELSE harness_experience_memories.repro_check END,
			promoted_gate_cmd = CASE WHEN excluded.promoted_gate_cmd != '' THEN excluded.promoted_gate_cmd ELSE harness_experience_memories.promoted_gate_cmd END,
			hit_count = harness_experience_memories.hit_count + 1,
			status = CASE
				WHEN excluded.status = 'ARCHIVED' THEN 'ARCHIVED'
				WHEN harness_experience_memories.status = 'PROMOTED' OR excluded.status = 'PROMOTED' THEN 'PROMOTED'
				ELSE excluded.status
			END,
			updated_at = excluded.updated_at
	`, id, pid, gid, strings.TrimSpace(string(in.SourceSessionID)), strings.TrimSpace(in.SourceRoundID),
		fp, sev, symptom, rootCause, guardrail,
		strings.TrimSpace(in.ReproCheck), strings.TrimSpace(in.PromotedGateCmd), status, now, now)
	if err != nil {
		return HarnessExperienceMemory{}, errors.Errorf("upsert experience memory %s/%s/%s: %w", pid, gid, fp, err)
	}

	loaded, err := scanExperienceMemory(tx.QueryRowContext(ctx, `
		SELECT `+harnessExperienceMemoryColumns+`
		FROM harness_experience_memories
		WHERE project_id = ? AND guild_id = ? AND defect_fingerprint = ?
	`, pid, gid, fp))
	if err != nil {
		return HarnessExperienceMemory{}, err
	}
	if _, err := insertProjectHarnessChangeLogTx(ctx, tx, pid, ChangeLogEventHarnessMemoryUpdated, loaded, now); err != nil {
		return HarnessExperienceMemory{}, err
	}
	if err := tx.Commit(); err != nil {
		return HarnessExperienceMemory{}, errors.Errorf("commit upsert experience memory: %w", err)
	}
	return loaded, nil
}

// PromoteHarnessExperienceMemory marks an Experience Memory as PROMOTED with an executable gate command and emits harness_memory_updated.
func (s *Store) PromoteHarnessExperienceMemory(ctx context.Context, id, promotedGateCmd string) (HarnessExperienceMemory, error) {
	mid := strings.TrimSpace(id)
	if mid == "" {
		return HarnessExperienceMemory{}, errors.New("id is required")
	}
	now := time.Now().UTC().Truncate(time.Millisecond)

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return HarnessExperienceMemory{}, errors.Errorf("begin promote experience memory tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	res, err := tx.ExecContext(ctx, `
		UPDATE harness_experience_memories
		SET status = ?, promoted_gate_cmd = CASE WHEN ? != '' THEN ? ELSE promoted_gate_cmd END, updated_at = ?
		WHERE id = ?
	`, HarnessExperienceStatusPromoted, strings.TrimSpace(promotedGateCmd), strings.TrimSpace(promotedGateCmd), now, mid)
	if err != nil {
		return HarnessExperienceMemory{}, errors.Errorf("promote experience memory %s: %w", mid, err)
	}
	if affected, _ := res.RowsAffected(); affected == 0 {
		return HarnessExperienceMemory{}, ErrHarnessExperienceMemoryNotFound
	}
	loaded, err := scanExperienceMemory(tx.QueryRowContext(ctx, `
		SELECT `+harnessExperienceMemoryColumns+`
		FROM harness_experience_memories
		WHERE id = ?
	`, mid))
	if err != nil {
		return HarnessExperienceMemory{}, err
	}
	if _, err := insertProjectHarnessChangeLogTx(ctx, tx, string(loaded.ProjectID), ChangeLogEventHarnessMemoryUpdated, loaded, now); err != nil {
		return HarnessExperienceMemory{}, err
	}
	if err := tx.Commit(); err != nil {
		return HarnessExperienceMemory{}, errors.Errorf("commit promote experience memory %s: %w", mid, err)
	}
	return loaded, nil
}

// BulkSeedHarnessExperienceMemories idempotently seeds canonical Experience Memories for projectID without inflating
// hit_count on repeated runs, returning all seeded entries and the number of newly inserted rows.
func (s *Store) BulkSeedHarnessExperienceMemories(
	ctx context.Context,
	projectID domain.ProjectID,
	seeds []SeedHarnessExperienceMemoryInput,
) ([]HarnessExperienceMemory, int, error) {
	pid := strings.TrimSpace(string(projectID))
	if pid == "" {
		return nil, 0, errors.New("projectId is required")
	}
	if len(seeds) == 0 {
		return []HarnessExperienceMemory{}, 0, nil
	}
	now := time.Now().UTC().Truncate(time.Millisecond)

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return nil, 0, errors.Errorf("begin bulk seed experience memories tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	insertedCount := 0
	out := make([]HarnessExperienceMemory, 0, len(seeds))
	for _, seed := range seeds {
		gid := strings.ToLower(strings.TrimSpace(seed.GuildID))
		fp := strings.TrimSpace(seed.DefectFingerprint)
		symptom := strings.TrimSpace(seed.Symptom)
		rootCause := strings.TrimSpace(seed.RootCause)
		guardrail := strings.TrimSpace(seed.GuardrailRule)
		if gid == "" || fp == "" || symptom == "" || rootCause == "" || guardrail == "" {
			return nil, 0, errors.Errorf("seed memory %q missing required fields", seed.ID)
		}
		status, err := normalizeExperienceStatus(seed.Status)
		if err != nil {
			return nil, 0, err
		}
		sev := strings.ToUpper(strings.TrimSpace(seed.Severity))
		if sev == "" {
			sev = "MAJOR"
		}
		hitCount := seed.HitCount
		if hitCount <= 0 {
			hitCount = 1
		}
		id := strings.TrimSpace(seed.ID)
		if id == "" {
			id = uuid.NewString()
		}
		var existingID string
		qErr := tx.QueryRowContext(ctx, `
			SELECT id FROM harness_experience_memories
			WHERE project_id = ? AND guild_id = ? AND defect_fingerprint = ?
		`, pid, gid, fp).Scan(&existingID)
		isNew := stderrors.Is(qErr, sql.ErrNoRows)
		if qErr != nil && !isNew {
			return nil, 0, errors.Errorf("check existing seed memory %s: %w", fp, qErr)
		}
		if isNew {
			var otherPID string
			if idErr := tx.QueryRowContext(ctx, `SELECT project_id FROM harness_experience_memories WHERE id = ?`, id).Scan(&otherPID); idErr == nil && otherPID != pid {
				id = pid + ":" + id
			}
			if _, err := tx.ExecContext(ctx, `
				INSERT INTO harness_experience_memories (
					id, project_id, guild_id, source_session_id, source_round_id,
					defect_fingerprint, severity, symptom, root_cause, guardrail_rule,
					repro_check, promoted_gate_cmd, hit_count, status, created_at, updated_at
				) VALUES (?, ?, ?, '', '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			`, id, pid, gid, fp, sev, symptom, rootCause, guardrail,
				strings.TrimSpace(seed.ReproCheck), strings.TrimSpace(seed.PromotedGateCmd), hitCount, status, now, now); err != nil {
				return nil, 0, errors.Errorf("insert seed experience memory %s: %w", id, err)
			}
			insertedCount++
		} else {
			if _, err := tx.ExecContext(ctx, `
				UPDATE harness_experience_memories
				SET severity = ?, symptom = ?, root_cause = ?, guardrail_rule = ?,
				    repro_check = CASE WHEN ? != '' THEN ? ELSE repro_check END,
				    promoted_gate_cmd = CASE WHEN ? != '' THEN ? ELSE promoted_gate_cmd END,
				    status = CASE
				        WHEN status = 'PROMOTED' OR ? = 'PROMOTED' THEN 'PROMOTED'
				        ELSE status
				    END,
				    updated_at = ?
				WHERE id = ?
			`, sev, symptom, rootCause, guardrail,
				strings.TrimSpace(seed.ReproCheck), strings.TrimSpace(seed.ReproCheck),
				strings.TrimSpace(seed.PromotedGateCmd), strings.TrimSpace(seed.PromotedGateCmd),
				status, now, existingID); err != nil {
				return nil, 0, errors.Errorf("update seed experience memory %s: %w", existingID, err)
			}
		}
		loaded, err := scanExperienceMemory(tx.QueryRowContext(ctx, `
			SELECT `+harnessExperienceMemoryColumns+`
			FROM harness_experience_memories
			WHERE project_id = ? AND guild_id = ? AND defect_fingerprint = ?
		`, pid, gid, fp))
		if err != nil {
			return nil, 0, err
		}
		out = append(out, loaded)
	}

	if insertedCount > 0 {
		if _, err := insertProjectHarnessChangeLogTx(ctx, tx, pid, ChangeLogEventHarnessMemoryUpdated, map[string]any{
			"projectId":     pid,
			"insertedCount": insertedCount,
			"totalSeeded":   len(out),
		}, now); err != nil {
			return nil, 0, err
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, 0, errors.Errorf("commit bulk seed experience memories: %w", err)
	}
	return out, insertedCount, nil
}

// GetHarnessExperienceMemory loads one Experience Memory by ID.
func (s *Store) GetHarnessExperienceMemory(ctx context.Context, id string) (HarnessExperienceMemory, error) {
	m, err := scanExperienceMemory(s.readDB.QueryRowContext(ctx, `
		SELECT `+harnessExperienceMemoryColumns+`
		FROM harness_experience_memories
		WHERE id = ?
	`, strings.TrimSpace(id)))
	if err != nil {
		if stderrors.Is(err, sql.ErrNoRows) {
			return HarnessExperienceMemory{}, ErrHarnessExperienceMemoryNotFound
		}
		return HarnessExperienceMemory{}, errors.Errorf("get experience memory %s: %w", id, err)
	}
	return m, nil
}

// ListTopHarnessExperienceMemories retrieves the top-K non-archived Experience Memories for (projectID, guildID)
// ordered by PROMOTED first, then hit_count DESC, then updated_at DESC.
func (s *Store) ListTopHarnessExperienceMemories(ctx context.Context, projectID domain.ProjectID, guildID string, topK int) ([]HarnessExperienceMemory, error) {
	pid := strings.TrimSpace(string(projectID))
	gid := strings.ToLower(strings.TrimSpace(guildID))
	if topK <= 0 {
		topK = 6
	}
	rows, err := s.readDB.QueryContext(ctx, `
		SELECT `+harnessExperienceMemoryColumns+`
		FROM harness_experience_memories
		WHERE project_id IN (?, 'global', 'default')
		  AND guild_id = ?
		  AND status IN (?, ?)
		ORDER BY CASE WHEN status = 'PROMOTED' THEN 0 ELSE 1 END ASC,
		         hit_count DESC,
		         updated_at DESC,
		         id ASC
		LIMIT ?
	`, pid, gid, HarnessExperienceStatusActive, HarnessExperienceStatusPromoted, topK)
	if err != nil {
		return nil, errors.Errorf("list top experience memories %s/%s: %w", pid, gid, err)
	}
	defer rows.Close()
	return scanExperienceMemoryRows(rows)
}

// ListHarnessExperienceMemories lists Experience Memories for projectID (optionally filtered by guildID).
func (s *Store) ListHarnessExperienceMemories(ctx context.Context, projectID domain.ProjectID, guildID string) ([]HarnessExperienceMemory, error) {
	pid := strings.TrimSpace(string(projectID))
	gid := strings.ToLower(strings.TrimSpace(guildID))
	var (
		rows *sql.Rows
		err  error
	)
	if gid != "" {
		rows, err = s.readDB.QueryContext(ctx, `
			SELECT `+harnessExperienceMemoryColumns+`
			FROM harness_experience_memories
			WHERE project_id = ? AND guild_id = ?
			ORDER BY hit_count DESC, updated_at DESC, id ASC
		`, pid, gid)
	} else {
		rows, err = s.readDB.QueryContext(ctx, `
			SELECT `+harnessExperienceMemoryColumns+`
			FROM harness_experience_memories
			WHERE project_id = ?
			ORDER BY guild_id ASC, hit_count DESC, updated_at DESC, id ASC
		`, pid)
	}
	if err != nil {
		return nil, errors.Errorf("list experience memories %s/%s: %w", pid, gid, err)
	}
	defer rows.Close()
	return scanExperienceMemoryRows(rows)
}

func scanExperienceMemoryRows(rows *sql.Rows) ([]HarnessExperienceMemory, error) {
	out := []HarnessExperienceMemory{}
	for rows.Next() {
		m, err := scanExperienceMemory(rows)
		if err != nil {
			return nil, errors.Errorf("scan experience memory: %w", err)
		}
		out = append(out, m)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

func scanExperienceMemory(scanner reviewScanner) (HarnessExperienceMemory, error) {
	var (
		m      HarnessExperienceMemory
		rawPID string
		rawSID string
	)
	if err := scanner.Scan(
		&m.ID,
		&rawPID,
		&m.GuildID,
		&rawSID,
		&m.SourceRoundID,
		&m.DefectFingerprint,
		&m.Severity,
		&m.Symptom,
		&m.RootCause,
		&m.GuardrailRule,
		&m.ReproCheck,
		&m.PromotedGateCmd,
		&m.HitCount,
		&m.Status,
		&m.CreatedAt,
		&m.UpdatedAt,
	); err != nil {
		return HarnessExperienceMemory{}, err
	}
	m.ProjectID = domain.ProjectID(rawPID)
	m.SourceSessionID = domain.SessionID(rawSID)
	return m, nil
}

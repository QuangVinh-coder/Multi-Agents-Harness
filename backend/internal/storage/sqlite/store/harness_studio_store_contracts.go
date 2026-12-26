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

// HarnessAcceptanceCriterion defines one shift-left acceptance criterion (AC-1..N) inside a Quality Contract.
type HarnessAcceptanceCriterion struct {
	ID                   string `json:"id"`
	GuildID              string `json:"guildId,omitempty"`
	Title                string `json:"title"`
	Description          string `json:"description,omitempty"`
	VerificationMethod   string `json:"verificationMethod,omitempty"`
	AntiMockRule         string `json:"antiMockRule,omitempty"`
	RequiredEvidenceKind string `json:"requiredEvidenceKind,omitempty"`
	Mandatory            bool   `json:"mandatory"`
	Status               string `json:"status,omitempty"`
}

// HarnessQualityContract stores the Phase 2 shift-left Quality Contract locked before Specialist execution.
type HarnessQualityContract struct {
	ID                     string                       `json:"id"`
	ProjectID              domain.ProjectID             `json:"projectId"`
	BatchID                string                       `json:"batchId,omitempty"`
	RootSessionID          domain.SessionID             `json:"rootSessionId,omitempty"`
	NormalizedBrief        string                       `json:"normalizedBrief"`
	AcceptanceCriteria     []HarnessAcceptanceCriterion `json:"acceptanceCriteria"`
	AcceptanceCriteriaJSON string                       `json:"acceptanceCriteriaJson,omitempty"`
	Rubric                 map[string]any               `json:"rubric"`
	RubricJSON             string                       `json:"rubricJson,omitempty"`
	InterfaceContracts     map[string]any               `json:"interfaceContracts,omitempty"`
	InterfaceContractsJSON string                       `json:"interfaceContractsJson,omitempty"`
	ArchitectProvider      string                       `json:"architectProvider"`
	ArchitectModel         string                       `json:"architectModel"`
	LockedAt               time.Time                    `json:"lockedAt"`
	UpdatedAt              time.Time                    `json:"updatedAt"`
}

// UpsertHarnessQualityContractInput supplies parameters to lock or update a Quality Contract.
type UpsertHarnessQualityContractInput struct {
	ID                     string
	ProjectID              domain.ProjectID
	BatchID                string
	RootSessionID          domain.SessionID
	NormalizedBrief        string
	AcceptanceCriteria     []HarnessAcceptanceCriterion
	AcceptanceCriteriaJSON string
	Rubric                 map[string]any
	RubricJSON             string
	InterfaceContracts     map[string]any
	InterfaceContractsJSON string
	ArchitectProvider      string
	ArchitectModel         string
	LockedAt               *time.Time
}

const harnessQualityContractColumns = `id, project_id, batch_id, root_session_id, normalized_brief,
	acceptance_criteria_json, rubric_json, interface_contracts_json,
	architect_provider, architect_model, locked_at, updated_at`

// UpsertHarnessQualityContract persists a Phase 2 Quality Contract and emits harness_contract_updated atomically.
func (s *Store) UpsertHarnessQualityContract(ctx context.Context, in UpsertHarnessQualityContractInput) (HarnessQualityContract, error) {
	pid := strings.TrimSpace(string(in.ProjectID))
	brief := strings.TrimSpace(in.NormalizedBrief)
	archProv := strings.TrimSpace(in.ArchitectProvider)
	archModel := strings.TrimSpace(in.ArchitectModel)
	if pid == "" || brief == "" || archProv == "" || archModel == "" {
		return HarnessQualityContract{}, errors.New("projectId, normalizedBrief, architectProvider, and architectModel are required")
	}
	id := strings.TrimSpace(in.ID)
	if id == "" {
		id = uuid.NewString()
	}

	acJSON := strings.TrimSpace(in.AcceptanceCriteriaJSON)
	if acJSON == "" {
		criteria := in.AcceptanceCriteria
		if criteria == nil {
			criteria = []HarnessAcceptanceCriterion{}
		}
		b, err := json.Marshal(criteria)
		if err != nil {
			return HarnessQualityContract{}, errors.Errorf("marshal acceptanceCriteria: %w", err)
		}
		acJSON = string(b)
	}
	rubricJSON := strings.TrimSpace(in.RubricJSON)
	if rubricJSON == "" {
		rubric := in.Rubric
		if rubric == nil {
			rubric = map[string]any{}
		}
		b, err := json.Marshal(rubric)
		if err != nil {
			return HarnessQualityContract{}, errors.Errorf("marshal rubric: %w", err)
		}
		rubricJSON = string(b)
	}
	ifaceJSON := strings.TrimSpace(in.InterfaceContractsJSON)
	if ifaceJSON == "" {
		iface := in.InterfaceContracts
		if iface == nil {
			iface = map[string]any{}
		}
		b, err := json.Marshal(iface)
		if err != nil {
			return HarnessQualityContract{}, errors.Errorf("marshal interfaceContracts: %w", err)
		}
		ifaceJSON = string(b)
	}

	now := time.Now().UTC().Truncate(time.Millisecond)
	lockedAt := now
	if in.LockedAt != nil && !in.LockedAt.IsZero() {
		lockedAt = in.LockedAt.UTC().Truncate(time.Millisecond)
	}

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return HarnessQualityContract{}, errors.Errorf("begin upsert quality contract tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	_, err = tx.ExecContext(ctx, `
		INSERT INTO harness_quality_contracts (
			id, project_id, batch_id, root_session_id, normalized_brief,
			acceptance_criteria_json, rubric_json, interface_contracts_json,
			architect_provider, architect_model, locked_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			batch_id = CASE WHEN excluded.batch_id != '' THEN excluded.batch_id ELSE harness_quality_contracts.batch_id END,
			root_session_id = CASE WHEN excluded.root_session_id != '' THEN excluded.root_session_id ELSE harness_quality_contracts.root_session_id END,
			normalized_brief = excluded.normalized_brief,
			acceptance_criteria_json = excluded.acceptance_criteria_json,
			rubric_json = excluded.rubric_json,
			interface_contracts_json = excluded.interface_contracts_json,
			architect_provider = excluded.architect_provider,
			architect_model = excluded.architect_model,
			updated_at = excluded.updated_at
	`, id, pid, strings.TrimSpace(in.BatchID), strings.TrimSpace(string(in.RootSessionID)), brief,
		acJSON, rubricJSON, ifaceJSON, archProv, archModel, lockedAt, now)
	if err != nil {
		return HarnessQualityContract{}, errors.Errorf("upsert quality contract %s: %w", id, err)
	}

	loaded, err := scanQualityContract(tx.QueryRowContext(ctx, `
		SELECT `+harnessQualityContractColumns+`
		FROM harness_quality_contracts
		WHERE id = ?
	`, id))
	if err != nil {
		return HarnessQualityContract{}, errors.Errorf("reload quality contract %s: %w", id, err)
	}

	if _, err := insertProjectHarnessChangeLogTx(ctx, tx, pid, ChangeLogEventHarnessContractUpdated, loaded, now); err != nil {
		return HarnessQualityContract{}, err
	}
	if err := tx.Commit(); err != nil {
		return HarnessQualityContract{}, errors.Errorf("commit upsert quality contract %s: %w", id, err)
	}
	return loaded, nil
}

// UpdateHarnessQualityContractCriteria updates acceptance criteria statuses on an existing contract and emits harness_contract_updated.
func (s *Store) UpdateHarnessQualityContractCriteria(ctx context.Context, contractID string, criteria []HarnessAcceptanceCriterion) (HarnessQualityContract, error) {
	cid := strings.TrimSpace(contractID)
	if cid == "" {
		return HarnessQualityContract{}, errors.New("contractId is required")
	}
	if criteria == nil {
		criteria = []HarnessAcceptanceCriterion{}
	}
	acBytes, err := json.Marshal(criteria)
	if err != nil {
		return HarnessQualityContract{}, errors.Errorf("marshal acceptanceCriteria: %w", err)
	}
	now := time.Now().UTC().Truncate(time.Millisecond)

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return HarnessQualityContract{}, errors.Errorf("begin update quality contract criteria tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	res, err := tx.ExecContext(ctx, `
		UPDATE harness_quality_contracts
		SET acceptance_criteria_json = ?, updated_at = ?
		WHERE id = ?
	`, string(acBytes), now, cid)
	if err != nil {
		return HarnessQualityContract{}, errors.Errorf("update quality contract %s: %w", cid, err)
	}
	if affected, _ := res.RowsAffected(); affected == 0 {
		return HarnessQualityContract{}, ErrHarnessQualityContractNotFound
	}
	loaded, err := scanQualityContract(tx.QueryRowContext(ctx, `
		SELECT `+harnessQualityContractColumns+`
		FROM harness_quality_contracts
		WHERE id = ?
	`, cid))
	if err != nil {
		return HarnessQualityContract{}, err
	}
	if _, err := insertProjectHarnessChangeLogTx(ctx, tx, string(loaded.ProjectID), ChangeLogEventHarnessContractUpdated, loaded, now); err != nil {
		return HarnessQualityContract{}, err
	}
	if err := tx.Commit(); err != nil {
		return HarnessQualityContract{}, errors.Errorf("commit update quality contract %s: %w", cid, err)
	}
	return loaded, nil
}

// GetHarnessQualityContract loads a Quality Contract by ID.
func (s *Store) GetHarnessQualityContract(ctx context.Context, id string) (HarnessQualityContract, error) {
	cid := strings.TrimSpace(id)
	c, err := scanQualityContract(s.readDB.QueryRowContext(ctx, `
		SELECT `+harnessQualityContractColumns+`
		FROM harness_quality_contracts
		WHERE id = ?
	`, cid))
	if err != nil {
		if stderrors.Is(err, sql.ErrNoRows) {
			return HarnessQualityContract{}, ErrHarnessQualityContractNotFound
		}
		return HarnessQualityContract{}, errors.Errorf("get quality contract %s: %w", cid, err)
	}
	return c, nil
}

// GetLatestHarnessQualityContractForBatch returns the latest Quality Contract for projectID (filtered by batchID when non-empty).
func (s *Store) GetLatestHarnessQualityContractForBatch(ctx context.Context, projectID domain.ProjectID, batchID string) (HarnessQualityContract, error) {
	pid := strings.TrimSpace(string(projectID))
	bid := strings.TrimSpace(batchID)
	var row *sql.Row
	if bid != "" {
		row = s.readDB.QueryRowContext(ctx, `
			SELECT `+harnessQualityContractColumns+`
			FROM harness_quality_contracts
			WHERE project_id = ? AND batch_id = ?
			ORDER BY updated_at DESC, locked_at DESC
			LIMIT 1
		`, pid, bid)
	} else {
		row = s.readDB.QueryRowContext(ctx, `
			SELECT `+harnessQualityContractColumns+`
			FROM harness_quality_contracts
			WHERE project_id = ?
			ORDER BY updated_at DESC, locked_at DESC
			LIMIT 1
		`, pid)
	}
	c, err := scanQualityContract(row)
	if err != nil {
		if stderrors.Is(err, sql.ErrNoRows) {
			return HarnessQualityContract{}, ErrHarnessQualityContractNotFound
		}
		return HarnessQualityContract{}, errors.Errorf("get latest quality contract %s/%s: %w", pid, bid, err)
	}
	return c, nil
}

// GetLatestHarnessQualityContractForProject returns the latest Quality Contract for projectID.
func (s *Store) GetLatestHarnessQualityContractForProject(ctx context.Context, projectID domain.ProjectID) (HarnessQualityContract, error) {
	return s.GetLatestHarnessQualityContractForBatch(ctx, projectID, "")
}

// ListHarnessQualityContracts lists all Quality Contracts for a project ordered newest first.
func (s *Store) ListHarnessQualityContracts(ctx context.Context, projectID domain.ProjectID) ([]HarnessQualityContract, error) {
	pid := strings.TrimSpace(string(projectID))
	rows, err := s.readDB.QueryContext(ctx, `
		SELECT `+harnessQualityContractColumns+`
		FROM harness_quality_contracts
		WHERE project_id = ?
		ORDER BY updated_at DESC, locked_at DESC
	`, pid)
	if err != nil {
		return nil, errors.Errorf("list quality contracts %s: %w", pid, err)
	}
	defer rows.Close()

	var out []HarnessQualityContract
	for rows.Next() {
		c, scanErr := scanQualityContract(rows)
		if scanErr != nil {
			return nil, errors.Errorf("scan quality contract: %w", scanErr)
		}
		out = append(out, c)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

func scanQualityContract(scanner reviewScanner) (HarnessQualityContract, error) {
	var (
		c          HarnessQualityContract
		rawPID     string
		rawRootSID string
	)
	if err := scanner.Scan(
		&c.ID,
		&rawPID,
		&c.BatchID,
		&rawRootSID,
		&c.NormalizedBrief,
		&c.AcceptanceCriteriaJSON,
		&c.RubricJSON,
		&c.InterfaceContractsJSON,
		&c.ArchitectProvider,
		&c.ArchitectModel,
		&c.LockedAt,
		&c.UpdatedAt,
	); err != nil {
		return HarnessQualityContract{}, err
	}
	c.ProjectID = domain.ProjectID(rawPID)
	c.RootSessionID = domain.SessionID(rawRootSID)
	if strings.TrimSpace(c.AcceptanceCriteriaJSON) != "" {
		_ = json.Unmarshal([]byte(c.AcceptanceCriteriaJSON), &c.AcceptanceCriteria)
	}
	if c.AcceptanceCriteria == nil {
		c.AcceptanceCriteria = []HarnessAcceptanceCriterion{}
	}
	if strings.TrimSpace(c.RubricJSON) != "" {
		_ = json.Unmarshal([]byte(c.RubricJSON), &c.Rubric)
	}
	if c.Rubric == nil {
		c.Rubric = map[string]any{}
	}
	if strings.TrimSpace(c.InterfaceContractsJSON) != "" {
		_ = json.Unmarshal([]byte(c.InterfaceContractsJSON), &c.InterfaceContracts)
	}
	if c.InterfaceContracts == nil {
		c.InterfaceContracts = map[string]any{}
	}
	return c, nil
}

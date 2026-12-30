package store

import (
	"context"
	"database/sql"
	"encoding/json"
	stderrors "errors"
	"regexp"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
)

const (
	HarnessEvidenceProducerExecutor      = "executor"
	HarnessEvidenceProducerHarnessRunner = "harness_runner"
	HarnessEvidenceProducerIndependentQA = "independent_qa"
)

var harnessEvidenceKindSlugPattern = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{1,63}$`)

// IsValidHarnessEvidenceProducer reports whether producer is a valid server-assigned evidence producer.
func IsValidHarnessEvidenceProducer(producer string) bool {
	switch strings.ToLower(strings.TrimSpace(producer)) {
	case HarnessEvidenceProducerExecutor,
		HarnessEvidenceProducerHarnessRunner,
		HarnessEvidenceProducerIndependentQA:
		return true
	default:
		return false
	}
}

// IsValidHarnessEvidenceKind reports whether kind is one of the 10 legacy Studio multimodal evidence kinds
// or a valid normalized Domain Pack evidence slug (^[a-z0-9][a-z0-9_-]{1,63}$).
func IsValidHarnessEvidenceKind(kind string) bool {
	norm := strings.ToLower(strings.TrimSpace(kind))
	switch norm {
	case HarnessEvidenceContactSheet6View,
		HarnessEvidenceWireframe,
		HarnessEvidenceUVChecker,
		HarnessEvidenceBlenderViewport8View,
		HarnessEvidenceURPFilmstrip8Frame,
		HarnessEvidencePlaymodeScreenshot,
		HarnessEvidenceAudioSyncReport,
		HarnessEvidenceACIDRaceReport,
		HarnessEvidenceVRAMFPSProfile,
		HarnessEvidenceRedteamPoC:
		return true
	default:
		return harnessEvidenceKindSlugPattern.MatchString(norm)
	}
}

// HarnessEvidenceArtifact stores a sha256- and revision-fenced multimodal verification artifact.
type HarnessEvidenceArtifact struct {
	ID               string           `json:"id"`
	ProjectID        domain.ProjectID `json:"projectId"`
	SessionID        domain.SessionID `json:"sessionId"`
	RunID            string           `json:"runId"`
	RoundID          string           `json:"roundId,omitempty"`
	ACID             string           `json:"acId,omitempty"`
	GuildID          string           `json:"guildId,omitempty"`
	Kind             string           `json:"kind"`
	Producer         string           `json:"producer"`
	FilePath         string           `json:"filePath"`
	SHA256           string           `json:"sha256"`
	MimeType         string           `json:"mimeType,omitempty"`
	Metrics          map[string]any   `json:"metrics,omitempty"`
	MetricsJSON      string           `json:"metricsJson,omitempty"`
	VerifiedRevision string           `json:"verifiedRevision"`
	CreatedAt        time.Time        `json:"createdAt"`
}

// RegisterHarnessEvidenceArtifactInput supplies fields to register a multimodal evidence artifact.
type RegisterHarnessEvidenceArtifactInput struct {
	ID               string
	ProjectID        domain.ProjectID
	SessionID        domain.SessionID
	RunID            string
	RoundID          string
	ACID             string
	GuildID          string
	Kind             string
	Producer         string
	FilePath         string
	SHA256           string
	MimeType         string
	Metrics          map[string]any
	MetricsJSON      string
	VerifiedRevision string
}

const harnessEvidenceArtifactColumns = `id, project_id, session_id, run_id, round_id, ac_id, guild_id,
	kind, producer, file_path, sha256, mime_type, metrics_json, verified_revision, created_at`

// RegisterHarnessEvidenceArtifact persists a revision-fenced evidence artifact and emits harness_evidence_updated atomically.
func (s *Store) RegisterHarnessEvidenceArtifact(ctx context.Context, in RegisterHarnessEvidenceArtifactInput) (HarnessEvidenceArtifact, error) {
	pid := strings.TrimSpace(string(in.ProjectID))
	sid := strings.TrimSpace(string(in.SessionID))
	runID := strings.TrimSpace(in.RunID)
	kind := strings.ToLower(strings.TrimSpace(in.Kind))
	filePath := strings.TrimSpace(in.FilePath)
	sha := strings.ToLower(strings.TrimSpace(in.SHA256))
	rev := strings.TrimSpace(in.VerifiedRevision)
	if pid == "" || sid == "" || runID == "" || filePath == "" || sha == "" || rev == "" {
		return HarnessEvidenceArtifact{}, errors.New("projectId, sessionId, runId, filePath, sha256, and verifiedRevision are required")
	}
	if !IsValidHarnessEvidenceKind(kind) {
		return HarnessEvidenceArtifact{}, errors.Errorf("invalid evidence kind %q", in.Kind)
	}
	producer := strings.ToLower(strings.TrimSpace(in.Producer))
	if producer == "" {
		producer = HarnessEvidenceProducerExecutor
	}
	if !IsValidHarnessEvidenceProducer(producer) {
		return HarnessEvidenceArtifact{}, errors.Errorf("invalid evidence producer %q", in.Producer)
	}
	id := strings.TrimSpace(in.ID)
	if id == "" {
		id = uuid.NewString()
	}
	metricsJSON := strings.TrimSpace(in.MetricsJSON)
	if metricsJSON == "" {
		if len(in.Metrics) > 0 {
			b, err := json.Marshal(in.Metrics)
			if err != nil {
				return HarnessEvidenceArtifact{}, errors.Errorf("marshal evidence metrics: %w", err)
			}
			metricsJSON = string(b)
		} else {
			metricsJSON = "{}"
		}
	}
	now := time.Now().UTC().Truncate(time.Millisecond)

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return HarnessEvidenceArtifact{}, errors.Errorf("begin register evidence artifact tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	_, err = tx.ExecContext(ctx, `
		INSERT INTO harness_evidence_artifacts (
			id, project_id, session_id, run_id, round_id, ac_id, guild_id,
			kind, producer, file_path, sha256, mime_type, metrics_json, verified_revision, created_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			round_id = CASE WHEN excluded.round_id != '' THEN excluded.round_id ELSE harness_evidence_artifacts.round_id END,
			ac_id = CASE WHEN excluded.ac_id != '' THEN excluded.ac_id ELSE harness_evidence_artifacts.ac_id END,
			guild_id = CASE WHEN excluded.guild_id != '' THEN excluded.guild_id ELSE harness_evidence_artifacts.guild_id END,
			kind = excluded.kind,
			producer = excluded.producer,
			file_path = excluded.file_path,
			sha256 = excluded.sha256,
			mime_type = excluded.mime_type,
			metrics_json = excluded.metrics_json,
			verified_revision = excluded.verified_revision
	`, id, pid, sid, runID, strings.TrimSpace(in.RoundID), strings.TrimSpace(in.ACID),
		strings.ToLower(strings.TrimSpace(in.GuildID)), kind, producer, filePath, sha,
		strings.TrimSpace(in.MimeType), metricsJSON, rev, now)
	if err != nil {
		return HarnessEvidenceArtifact{}, errors.Errorf("register evidence artifact %s: %w", id, err)
	}

	loaded, err := scanEvidenceArtifact(tx.QueryRowContext(ctx, `
		SELECT `+harnessEvidenceArtifactColumns+`
		FROM harness_evidence_artifacts
		WHERE id = ?
	`, id))
	if err != nil {
		return HarnessEvidenceArtifact{}, err
	}
	if _, err := insertSessionOrProjectHarnessChangeLogTx(ctx, tx, pid, sid, ChangeLogEventHarnessEvidenceUpdated, loaded, now); err != nil {
		return HarnessEvidenceArtifact{}, err
	}
	if err := tx.Commit(); err != nil {
		return HarnessEvidenceArtifact{}, errors.Errorf("commit register evidence artifact %s: %w", id, err)
	}
	return loaded, nil
}

// GetHarnessEvidenceArtifact loads one evidence artifact by ID.
func (s *Store) GetHarnessEvidenceArtifact(ctx context.Context, id string) (HarnessEvidenceArtifact, error) {
	a, err := scanEvidenceArtifact(s.readDB.QueryRowContext(ctx, `
		SELECT `+harnessEvidenceArtifactColumns+`
		FROM harness_evidence_artifacts
		WHERE id = ?
	`, strings.TrimSpace(id)))
	if err != nil {
		if stderrors.Is(err, sql.ErrNoRows) {
			return HarnessEvidenceArtifact{}, ErrHarnessEvidenceNotFound
		}
		return HarnessEvidenceArtifact{}, errors.Errorf("get evidence artifact %s: %w", id, err)
	}
	return a, nil
}

// ListHarnessEvidenceArtifactsForSession lists evidence artifacts for sessionID (filtered by verifiedRevision when non-empty).
func (s *Store) ListHarnessEvidenceArtifactsForSession(ctx context.Context, sessionID domain.SessionID, verifiedRevision string) ([]HarnessEvidenceArtifact, error) {
	sid := strings.TrimSpace(string(sessionID))
	rev := strings.TrimSpace(verifiedRevision)
	var (
		rows *sql.Rows
		err  error
	)
	if rev != "" {
		rows, err = s.readDB.QueryContext(ctx, `
			SELECT `+harnessEvidenceArtifactColumns+`
			FROM harness_evidence_artifacts
			WHERE session_id = ? AND verified_revision = ?
			ORDER BY created_at ASC, id ASC
		`, sid, rev)
	} else {
		rows, err = s.readDB.QueryContext(ctx, `
			SELECT `+harnessEvidenceArtifactColumns+`
			FROM harness_evidence_artifacts
			WHERE session_id = ?
			ORDER BY created_at ASC, id ASC
		`, sid)
	}
	if err != nil {
		return nil, errors.Errorf("list session evidence artifacts %s: %w", sid, err)
	}
	defer rows.Close()
	return scanEvidenceArtifactRows(rows)
}

// ListHarnessEvidenceArtifactsForRun lists evidence artifacts recorded during runID on sessionID.
func (s *Store) ListHarnessEvidenceArtifactsForRun(ctx context.Context, sessionID domain.SessionID, runID string) ([]HarnessEvidenceArtifact, error) {
	sid := strings.TrimSpace(string(sessionID))
	rid := strings.TrimSpace(runID)
	rows, err := s.readDB.QueryContext(ctx, `
		SELECT `+harnessEvidenceArtifactColumns+`
		FROM harness_evidence_artifacts
		WHERE session_id = ? AND run_id = ?
		ORDER BY created_at ASC, id ASC
	`, sid, rid)
	if err != nil {
		return nil, errors.Errorf("list run evidence artifacts %s/%s: %w", sid, rid, err)
	}
	defer rows.Close()
	return scanEvidenceArtifactRows(rows)
}

// ListHarnessEvidenceArtifactsForProject lists recent evidence artifacts for projectID.
func (s *Store) ListHarnessEvidenceArtifactsForProject(ctx context.Context, projectID domain.ProjectID, limit int) ([]HarnessEvidenceArtifact, error) {
	pid := strings.TrimSpace(string(projectID))
	if limit <= 0 {
		limit = 200
	}
	rows, err := s.readDB.QueryContext(ctx, `
		SELECT `+harnessEvidenceArtifactColumns+`
		FROM harness_evidence_artifacts
		WHERE project_id = ?
		ORDER BY created_at DESC, id ASC
		LIMIT ?
	`, pid, limit)
	if err != nil {
		return nil, errors.Errorf("list project evidence artifacts %s: %w", pid, err)
	}
	defer rows.Close()
	return scanEvidenceArtifactRows(rows)
}

func scanEvidenceArtifactRows(rows *sql.Rows) ([]HarnessEvidenceArtifact, error) {
	out := []HarnessEvidenceArtifact{}
	for rows.Next() {
		a, err := scanEvidenceArtifact(rows)
		if err != nil {
			return nil, errors.Errorf("scan evidence artifact: %w", err)
		}
		out = append(out, a)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

func scanEvidenceArtifact(scanner reviewScanner) (HarnessEvidenceArtifact, error) {
	var (
		a      HarnessEvidenceArtifact
		rawPID string
		rawSID string
	)
	if err := scanner.Scan(
		&a.ID,
		&rawPID,
		&rawSID,
		&a.RunID,
		&a.RoundID,
		&a.ACID,
		&a.GuildID,
		&a.Kind,
		&a.Producer,
		&a.FilePath,
		&a.SHA256,
		&a.MimeType,
		&a.MetricsJSON,
		&a.VerifiedRevision,
		&a.CreatedAt,
	); err != nil {
		return HarnessEvidenceArtifact{}, err
	}
	a.ProjectID = domain.ProjectID(rawPID)
	a.SessionID = domain.SessionID(rawSID)
	if strings.TrimSpace(a.MetricsJSON) != "" && strings.TrimSpace(a.MetricsJSON) != "{}" {
		_ = json.Unmarshal([]byte(a.MetricsJSON), &a.Metrics)
	}
	return a, nil
}

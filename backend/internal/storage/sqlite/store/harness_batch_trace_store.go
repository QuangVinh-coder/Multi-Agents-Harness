package store

import (
	"context"
	"encoding/json"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
	"github.com/aoagents/agent-orchestrator/backend/internal/secretredact"
)

// HarnessBatchTrace stores one immutable append-only observability event in harness_batch_traces.
type HarnessBatchTrace struct {
	Seq         int64            `json:"seq"`
	ID          string           `json:"id"`
	ProjectID   domain.ProjectID `json:"projectId"`
	BatchID     string           `json:"batchId"`
	NodeID      string           `json:"nodeId,omitempty"`
	SessionID   domain.SessionID `json:"sessionId,omitempty"`
	RunID       string           `json:"runId,omitempty"`
	RoundID     string           `json:"roundId,omitempty"`
	PhaseNo     int              `json:"phaseNo"`
	StepKind    string           `json:"stepKind"`
	Status      string           `json:"status"`
	ActorRole   string           `json:"actorRole,omitempty"`
	Provider    string           `json:"provider,omitempty"`
	Model       string           `json:"model,omitempty"`
	Revision    string           `json:"revision,omitempty"`
	DurationMs  int64            `json:"durationMs"`
	Payload     map[string]any   `json:"payload,omitempty"`
	PayloadJSON string           `json:"payloadJson,omitempty"`
	CreatedAt   time.Time        `json:"createdAt"`
}

// AppendHarnessBatchTraceInput supplies fields to append one immutable batch trace entry.
type AppendHarnessBatchTraceInput struct {
	ID          string
	ProjectID   domain.ProjectID
	BatchID     string
	NodeID      string
	SessionID   domain.SessionID
	RunID       string
	RoundID     string
	PhaseNo     int
	StepKind    string
	Status      string
	ActorRole   string
	Provider    string
	Model       string
	Revision    string
	DurationMs  int64
	Payload     map[string]any
	PayloadJSON string
}

// ListHarnessBatchTracesFilter filters append-only batch trace rows ordered by seq ASC.
type ListHarnessBatchTracesFilter struct {
	ProjectID domain.ProjectID
	BatchID   string
	NodeID    string
	PhaseNo   int
	StepKind  string
	AfterSeq  int64
	Limit     int
}

const harnessBatchTraceColumns = `seq, id, project_id, batch_id, node_id, session_id, run_id, round_id,
	phase_no, step_kind, status, actor_role, provider, model, revision, duration_ms, payload_json, created_at`

// AppendHarnessBatchTrace inserts an immutable trace event into harness_batch_traces (strictly INSERT-only)
// and emits harness_trace_appended atomically inside the same SQLite write transaction. Secrets in the
// payload are masked first, so neither the row nor the event ever holds them.
func (s *Store) AppendHarnessBatchTrace(ctx context.Context, in AppendHarnessBatchTraceInput) (HarnessBatchTrace, error) {
	pid := strings.TrimSpace(string(in.ProjectID))
	bid := strings.TrimSpace(in.BatchID)
	stepKind := strings.ToUpper(strings.TrimSpace(in.StepKind))
	status := strings.ToUpper(strings.TrimSpace(in.Status))
	if pid == "" || bid == "" || stepKind == "" || status == "" {
		return HarnessBatchTrace{}, errors.New("projectId, batchId, stepKind, and status are required")
	}
	id := strings.TrimSpace(in.ID)
	if id == "" {
		id = uuid.NewString()
	}
	payloadJSON := strings.TrimSpace(in.PayloadJSON)
	if payloadJSON == "" {
		if len(in.Payload) > 0 {
			b, err := json.Marshal(in.Payload)
			if err != nil {
				return HarnessBatchTrace{}, errors.Errorf("marshal batch trace payload: %w", err)
			}
			payloadJSON = string(b)
		} else {
			payloadJSON = "{}"
		}
	}
	payloadJSON = secretredact.JSON(payloadJSON)
	durationMs := in.DurationMs
	if durationMs < 0 {
		durationMs = 0
	}
	phaseNo := in.PhaseNo
	if phaseNo < 0 {
		phaseNo = 0
	}
	now := time.Now().UTC().Truncate(time.Millisecond)

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return HarnessBatchTrace{}, errors.Errorf("begin append batch trace tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	res, err := tx.ExecContext(ctx, `
		INSERT INTO harness_batch_traces (
			id, project_id, batch_id, node_id, session_id, run_id, round_id,
			phase_no, step_kind, status, actor_role, provider, model, revision,
			duration_ms, payload_json, created_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`, id, pid, bid,
		strings.TrimSpace(in.NodeID),
		strings.TrimSpace(string(in.SessionID)),
		strings.TrimSpace(in.RunID),
		strings.TrimSpace(in.RoundID),
		phaseNo,
		stepKind,
		status,
		strings.ToUpper(strings.TrimSpace(in.ActorRole)),
		strings.TrimSpace(in.Provider),
		strings.TrimSpace(in.Model),
		strings.TrimSpace(in.Revision),
		durationMs,
		payloadJSON,
		now)
	if err != nil {
		return HarnessBatchTrace{}, errors.Errorf("append batch trace %s: %w", id, err)
	}
	seq, err := res.LastInsertId()
	if err != nil {
		return HarnessBatchTrace{}, errors.Errorf("read batch trace seq %s: %w", id, err)
	}

	loaded, err := scanBatchTrace(tx.QueryRowContext(ctx, `
		SELECT `+harnessBatchTraceColumns+`
		FROM harness_batch_traces
		WHERE seq = ?
	`, seq))
	if err != nil {
		return HarnessBatchTrace{}, errors.Errorf("reload batch trace seq=%d: %w", seq, err)
	}

	if _, err := insertProjectHarnessChangeLogTx(ctx, tx, pid, ChangeLogEventHarnessTraceAppended, loaded, now); err != nil {
		return HarnessBatchTrace{}, err
	}
	if err := tx.Commit(); err != nil {
		return HarnessBatchTrace{}, errors.Errorf("commit append batch trace %s: %w", id, err)
	}
	return loaded, nil
}

// ListHarnessBatchTraces returns append-only batch traces matching filter ordered strictly by seq ASC.
func (s *Store) ListHarnessBatchTraces(ctx context.Context, filter ListHarnessBatchTracesFilter) ([]HarnessBatchTrace, error) {
	pid := strings.TrimSpace(string(filter.ProjectID))
	bid := strings.TrimSpace(filter.BatchID)
	if bid == "" && pid == "" {
		return nil, errors.New("batchId or projectId is required")
	}
	limit := filter.Limit
	if limit <= 0 {
		limit = 500
	}
	if limit > 5000 {
		limit = 5000
	}

	var (
		q    strings.Builder
		args []any
	)
	q.WriteString(`SELECT ` + harnessBatchTraceColumns + ` FROM harness_batch_traces WHERE 1=1`)
	if pid != "" {
		q.WriteString(` AND project_id = ?`)
		args = append(args, pid)
	}
	if bid != "" {
		q.WriteString(` AND batch_id = ?`)
		args = append(args, bid)
	}
	if nid := strings.TrimSpace(filter.NodeID); nid != "" {
		q.WriteString(` AND node_id = ?`)
		args = append(args, nid)
	}
	if filter.PhaseNo > 0 {
		q.WriteString(` AND phase_no = ?`)
		args = append(args, filter.PhaseNo)
	}
	if sk := strings.ToUpper(strings.TrimSpace(filter.StepKind)); sk != "" {
		q.WriteString(` AND step_kind = ?`)
		args = append(args, sk)
	}
	if filter.AfterSeq > 0 {
		q.WriteString(` AND seq > ?`)
		args = append(args, filter.AfterSeq)
	}
	q.WriteString(` ORDER BY seq ASC LIMIT ?`)
	args = append(args, limit)

	rows, err := s.readDB.QueryContext(ctx, q.String(), args...)
	if err != nil {
		return nil, errors.Errorf("list batch traces: %w", err)
	}
	defer rows.Close()

	out := []HarnessBatchTrace{}
	for rows.Next() {
		tr, scanErr := scanBatchTrace(rows)
		if scanErr != nil {
			return nil, errors.Errorf("scan batch trace: %w", scanErr)
		}
		out = append(out, tr)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

func scanBatchTrace(scanner reviewScanner) (HarnessBatchTrace, error) {
	var (
		t      HarnessBatchTrace
		rawPID string
		rawSID string
	)
	if err := scanner.Scan(
		&t.Seq,
		&t.ID,
		&rawPID,
		&t.BatchID,
		&t.NodeID,
		&rawSID,
		&t.RunID,
		&t.RoundID,
		&t.PhaseNo,
		&t.StepKind,
		&t.Status,
		&t.ActorRole,
		&t.Provider,
		&t.Model,
		&t.Revision,
		&t.DurationMs,
		&t.PayloadJSON,
		&t.CreatedAt,
	); err != nil {
		return HarnessBatchTrace{}, err
	}
	t.ProjectID = domain.ProjectID(rawPID)
	t.SessionID = domain.SessionID(rawSID)
	if strings.TrimSpace(t.PayloadJSON) != "" && strings.TrimSpace(t.PayloadJSON) != "{}" {
		_ = json.Unmarshal([]byte(t.PayloadJSON), &t.Payload)
	}
	return t, nil
}

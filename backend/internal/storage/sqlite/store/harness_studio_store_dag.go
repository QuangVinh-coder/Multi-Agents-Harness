package store

import (
	"context"
	"database/sql"
	"encoding/json"
	stderrors "errors"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
)

// HarnessProductionDAGNode stores one node inside a 6-Phase Studio Production DAG.
type HarnessProductionDAGNode struct {
	ID                 string           `json:"id"`
	BatchID            string           `json:"batchId"`
	ProjectID          domain.ProjectID `json:"projectId"`
	SessionID          domain.SessionID `json:"sessionId,omitempty"`
	PhaseNo            int              `json:"phaseNo"`
	PhaseKind          string           `json:"phaseKind"`
	GuildID            string           `json:"guildId"`
	Title              string           `json:"title"`
	TaskPrompt         string           `json:"taskPrompt"`
	DependsOnNodeIDs   []string         `json:"dependsOnNodeIds"`
	AllowedFilesScope  string           `json:"allowedFilesScope"`
	RequiredMutexKeys  []string         `json:"requiredMutexKeys"`
	Status             string           `json:"status"`
	CheckpointRevision string           `json:"checkpointRevision,omitempty"`
	HandoffRevision    string           `json:"handoffRevision,omitempty"`
	HandoffPayload     map[string]any   `json:"handoffPayload,omitempty"`
	HandoffPayloadJSON string           `json:"handoffPayloadJson,omitempty"`
	BlockReason        string           `json:"blockReason,omitempty"`
	SeqOrder           int              `json:"seqOrder"`
	UpdatedAt          time.Time        `json:"updatedAt"`
}

// HarnessProductionDAGSnapshot bundles a Studio DAG batch ID, project ID, and ordered DAG nodes.
type HarnessProductionDAGSnapshot struct {
	ProjectID domain.ProjectID           `json:"projectId"`
	BatchID   string                     `json:"batchId"`
	Nodes     []HarnessProductionDAGNode `json:"nodes"`
}

// UpsertHarnessProductionDAGNodeInput defines one node to create or update inside a Studio Production DAG.
type UpsertHarnessProductionDAGNodeInput struct {
	ID                 string
	BatchID            string
	ProjectID          domain.ProjectID
	SessionID          domain.SessionID
	PhaseNo            int
	PhaseKind          string
	GuildID            string
	Title              string
	TaskPrompt         string
	DependsOnNodeIDs   []string
	AllowedFilesScope  string
	RequiredMutexKeys  []string
	Status             string
	CheckpointRevision string
	HandoffRevision    string
	HandoffPayload     map[string]any
	HandoffPayloadJSON string
	BlockReason        string
	SeqOrder           int
}

// UpdateHarnessProductionDAGNodeStateInput supplies mutable runtime fields for an existing DAG node.
type UpdateHarnessProductionDAGNodeStateInput struct {
	NodeID             string
	SessionID          *domain.SessionID
	Status             string
	CheckpointRevision *string
	HandoffRevision    *string
	HandoffPayload     map[string]any
	HandoffPayloadJSON *string
	BlockReason        *string
}

const harnessProductionDAGNodeColumns = `id, batch_id, project_id, session_id, phase_no, phase_kind,
	guild_id, title, task_prompt, depends_on_node_ids_json, allowed_files_scope, required_mutex_keys_json,
	status, checkpoint_revision, handoff_revision, handoff_payload_json, block_reason, seq_order, updated_at`

func canonicalDAGPhaseKind(phaseNo int, phaseKind string) (int, string, error) {
	kind := strings.ToUpper(strings.TrimSpace(phaseKind))
	if phaseNo == 0 && kind != "" {
		switch kind {
		case HarnessDAGPhaseIntakeDAG:
			phaseNo = HarnessDAGPhaseNoIntakeDAG
		case HarnessDAGPhaseQualityContract:
			phaseNo = HarnessDAGPhaseNoQualityContract
		case HarnessDAGPhaseSpecialistExec:
			phaseNo = HarnessDAGPhaseNoSpecialistExec
		case HarnessDAGPhaseIntegratedUAT:
			phaseNo = HarnessDAGPhaseNoIntegratedUAT
		case HarnessDAGPhaseBlackboxRedTeam:
			phaseNo = HarnessDAGPhaseNoBlackboxRedTeam
		case HarnessDAGPhaseReleaseDistill:
			phaseNo = HarnessDAGPhaseNoReleaseDistill
		}
	}
	if kind == "" && phaseNo >= 1 && phaseNo <= 6 {
		switch phaseNo {
		case 1:
			kind = HarnessDAGPhaseIntakeDAG
		case 2:
			kind = HarnessDAGPhaseQualityContract
		case 3:
			kind = HarnessDAGPhaseSpecialistExec
		case 4:
			kind = HarnessDAGPhaseIntegratedUAT
		case 5:
			kind = HarnessDAGPhaseBlackboxRedTeam
		case 6:
			kind = HarnessDAGPhaseReleaseDistill
		}
	}
	if phaseNo < 1 || phaseNo > 6 {
		return 0, "", errors.Errorf("phaseNo must be between 1 and 6 (got %d)", phaseNo)
	}
	switch kind {
	case HarnessDAGPhaseIntakeDAG,
		HarnessDAGPhaseQualityContract,
		HarnessDAGPhaseSpecialistExec,
		HarnessDAGPhaseIntegratedUAT,
		HarnessDAGPhaseBlackboxRedTeam,
		HarnessDAGPhaseReleaseDistill:
		return phaseNo, kind, nil
	default:
		return 0, "", errors.Errorf("invalid phaseKind %q", phaseKind)
	}
}

// UpsertHarnessProductionDAGNodes upserts a batch of Studio DAG nodes atomically, validates acyclicity,
// and emits harness_dag_updated.
func (s *Store) UpsertHarnessProductionDAGNodes(
	ctx context.Context,
	projectID domain.ProjectID,
	batchID string,
	nodes []UpsertHarnessProductionDAGNodeInput,
) (HarnessProductionDAGSnapshot, error) {
	pid := strings.TrimSpace(string(projectID))
	bid := strings.TrimSpace(batchID)
	if pid == "" || bid == "" {
		return HarnessProductionDAGSnapshot{}, errors.New("projectId and batchId are required")
	}
	if len(nodes) == 0 {
		return HarnessProductionDAGSnapshot{ProjectID: projectID, BatchID: bid, Nodes: []HarnessProductionDAGNode{}}, nil
	}

	now := time.Now().UTC().Truncate(time.Millisecond)
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return HarnessProductionDAGSnapshot{}, errors.Errorf("begin upsert dag nodes tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	for idx, raw := range nodes {
		raw.ProjectID = domain.ProjectID(pid)
		raw.BatchID = bid
		if raw.SeqOrder == 0 && idx > 0 {
			raw.SeqOrder = idx
		}
		if err := upsertDAGNodeTx(ctx, tx, raw, now); err != nil {
			return HarnessProductionDAGSnapshot{}, err
		}
	}

	loaded, err := listDAGNodesByBatchQuery(ctx, tx, pid, bid)
	if err != nil {
		return HarnessProductionDAGSnapshot{}, err
	}
	if err := validateDAGAcyclic(loaded); err != nil {
		return HarnessProductionDAGSnapshot{}, err
	}
	snap := HarnessProductionDAGSnapshot{
		ProjectID: domain.ProjectID(pid),
		BatchID:   bid,
		Nodes:     loaded,
	}
	if _, err := insertProjectHarnessChangeLogTx(ctx, tx, pid, ChangeLogEventHarnessDAGUpdated, snap, now); err != nil {
		return HarnessProductionDAGSnapshot{}, err
	}
	if err := tx.Commit(); err != nil {
		return HarnessProductionDAGSnapshot{}, errors.Errorf("commit upsert dag nodes %s: %w", bid, err)
	}
	return snap, nil
}

// UpsertHarnessProductionDAGNode creates or updates a single DAG node and emits harness_dag_updated.
func (s *Store) UpsertHarnessProductionDAGNode(ctx context.Context, in UpsertHarnessProductionDAGNodeInput) (HarnessProductionDAGNode, error) {
	pid := strings.TrimSpace(string(in.ProjectID))
	bid := strings.TrimSpace(in.BatchID)
	if pid == "" || bid == "" {
		return HarnessProductionDAGNode{}, errors.New("projectId and batchId are required")
	}
	if strings.TrimSpace(in.ID) == "" {
		in.ID = uuid.NewString()
	}
	snap, err := s.UpsertHarnessProductionDAGNodes(ctx, domain.ProjectID(pid), bid, []UpsertHarnessProductionDAGNodeInput{in})
	if err != nil {
		return HarnessProductionDAGNode{}, err
	}
	for _, n := range snap.Nodes {
		if n.ID == strings.TrimSpace(in.ID) {
			return n, nil
		}
	}
	return HarnessProductionDAGNode{}, ErrHarnessDAGNodeNotFound
}

func upsertDAGNodeTx(ctx context.Context, tx *sql.Tx, in UpsertHarnessProductionDAGNodeInput, now time.Time) error {
	id := strings.TrimSpace(in.ID)
	if id == "" {
		id = uuid.NewString()
	}
	pid := strings.TrimSpace(string(in.ProjectID))
	bid := strings.TrimSpace(in.BatchID)
	guildID := strings.ToLower(strings.TrimSpace(in.GuildID))
	title := strings.TrimSpace(in.Title)
	prompt := strings.TrimSpace(in.TaskPrompt)
	if guildID == "" || title == "" || prompt == "" {
		return errors.New("dag node guildId, title, and taskPrompt are required")
	}
	phaseNo, phaseKind, err := canonicalDAGPhaseKind(in.PhaseNo, in.PhaseKind)
	if err != nil {
		return err
	}

	scope := strings.TrimSpace(in.AllowedFilesScope)
	if scope == "" {
		if guildCfg, gErr := resolveStudioGuildQuery(ctx, tx, pid, strings.TrimSpace(string(in.SessionID)), guildID); gErr == nil && len(guildCfg.AllowedWriteGlobs) > 0 {
			scope = strings.Join(guildCfg.AllowedWriteGlobs, ", ")
		}
	}
	if scope == "" || isDisallowedAutoGrantScope(scope) {
		return fmt.Errorf("%w: dag node %s requires explicit non-root allowedFilesScope (got %q)", ErrHarnessGrantScopeUnbounded, id, in.AllowedFilesScope)
	}

	deps := normalizeStringSlice(in.DependsOnNodeIDs)
	mutexKeys := normalizeStringSlice(in.RequiredMutexKeys)
	if len(mutexKeys) == 0 && in.RequiredMutexKeys == nil {
		if guildCfg, gErr := resolveStudioGuildQuery(ctx, tx, pid, strings.TrimSpace(string(in.SessionID)), guildID); gErr == nil {
			mutexKeys = guildCfg.DefaultMutexKeys
		}
	}
	if mutexKeys == nil {
		mutexKeys = []string{}
	}

	status := strings.ToUpper(strings.TrimSpace(in.Status))
	if status == "" {
		status = HarnessDAGNodePending
	}

	payloadJSON := strings.TrimSpace(in.HandoffPayloadJSON)
	if payloadJSON == "" {
		if len(in.HandoffPayload) > 0 {
			b, mErr := json.Marshal(in.HandoffPayload)
			if mErr != nil {
				return errors.Errorf("marshal dag handoffPayload: %w", mErr)
			}
			payloadJSON = string(b)
		} else {
			payloadJSON = "{}"
		}
	}

	depsBytes, _ := json.Marshal(deps)
	mutexBytes, _ := json.Marshal(mutexKeys)

	_, err = tx.ExecContext(ctx, `
		INSERT INTO harness_production_dag_nodes (
			id, batch_id, project_id, session_id, phase_no, phase_kind,
			guild_id, title, task_prompt, depends_on_node_ids_json, allowed_files_scope, required_mutex_keys_json,
			status, checkpoint_revision, handoff_revision, handoff_payload_json, block_reason, seq_order, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			batch_id = excluded.batch_id,
			project_id = excluded.project_id,
			session_id = CASE WHEN excluded.session_id != '' THEN excluded.session_id ELSE harness_production_dag_nodes.session_id END,
			phase_no = excluded.phase_no,
			phase_kind = excluded.phase_kind,
			guild_id = excluded.guild_id,
			title = excluded.title,
			task_prompt = excluded.task_prompt,
			depends_on_node_ids_json = excluded.depends_on_node_ids_json,
			allowed_files_scope = excluded.allowed_files_scope,
			required_mutex_keys_json = excluded.required_mutex_keys_json,
			status = excluded.status,
			checkpoint_revision = CASE WHEN excluded.checkpoint_revision != '' THEN excluded.checkpoint_revision ELSE harness_production_dag_nodes.checkpoint_revision END,
			handoff_revision = CASE WHEN excluded.handoff_revision != '' THEN excluded.handoff_revision ELSE harness_production_dag_nodes.handoff_revision END,
			handoff_payload_json = CASE WHEN excluded.handoff_payload_json != '{}' THEN excluded.handoff_payload_json ELSE harness_production_dag_nodes.handoff_payload_json END,
			block_reason = excluded.block_reason,
			seq_order = excluded.seq_order,
			updated_at = excluded.updated_at
	`, id, bid, pid, strings.TrimSpace(string(in.SessionID)), phaseNo, phaseKind,
		guildID, title, prompt, string(depsBytes), scope, string(mutexBytes),
		status, strings.TrimSpace(in.CheckpointRevision), strings.TrimSpace(in.HandoffRevision), payloadJSON,
		strings.TrimSpace(in.BlockReason), in.SeqOrder, now)
	if err != nil {
		return errors.Errorf("upsert production dag node %s: %w", id, err)
	}
	return nil
}

func validateDAGAcyclic(nodes []HarnessProductionDAGNode) error {
	depsByID := make(map[string][]string, len(nodes))
	for _, n := range nodes {
		depsByID[n.ID] = n.DependsOnNodeIDs
	}
	const (
		unvisited = 0
		visiting  = 1
		visited   = 2
	)
	color := make(map[string]int, len(nodes))
	var visit func(id string) error
	visit = func(id string) error {
		color[id] = visiting
		for _, dep := range depsByID[id] {
			if dep == id {
				return fmt.Errorf("%w: node %s depends on itself", ErrHarnessDAGCycle, id)
			}
			if _, known := depsByID[dep]; !known {
				continue
			}
			switch color[dep] {
			case visiting:
				return fmt.Errorf("%w: cycle involving %s -> %s", ErrHarnessDAGCycle, id, dep)
			case unvisited:
				if err := visit(dep); err != nil {
					return err
				}
			}
		}
		color[id] = visited
		return nil
	}
	for _, n := range nodes {
		if color[n.ID] == unvisited {
			if err := visit(n.ID); err != nil {
				return err
			}
		}
	}
	return nil
}

// UpdateHarnessProductionDAGNodeState updates runtime status, session binding, or handoff metadata on a DAG node and emits harness_dag_updated.
func (s *Store) UpdateHarnessProductionDAGNodeState(ctx context.Context, in UpdateHarnessProductionDAGNodeStateInput) (HarnessProductionDAGNode, error) {
	nid := strings.TrimSpace(in.NodeID)
	if nid == "" {
		return HarnessProductionDAGNode{}, errors.New("nodeId is required")
	}
	now := time.Now().UTC().Truncate(time.Millisecond)

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return HarnessProductionDAGNode{}, errors.Errorf("begin update dag node state tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	cur, err := scanDAGNode(tx.QueryRowContext(ctx, `
		SELECT `+harnessProductionDAGNodeColumns+`
		FROM harness_production_dag_nodes
		WHERE id = ?
	`, nid))
	if err != nil {
		if stderrors.Is(err, sql.ErrNoRows) {
			return HarnessProductionDAGNode{}, ErrHarnessDAGNodeNotFound
		}
		return HarnessProductionDAGNode{}, errors.Errorf("load dag node %s: %w", nid, err)
	}

	if in.SessionID != nil {
		cur.SessionID = domain.SessionID(strings.TrimSpace(string(*in.SessionID)))
	}
	if st := strings.ToUpper(strings.TrimSpace(in.Status)); st != "" {
		cur.Status = st
	}
	if in.CheckpointRevision != nil {
		cur.CheckpointRevision = strings.TrimSpace(*in.CheckpointRevision)
	}
	if in.HandoffRevision != nil {
		cur.HandoffRevision = strings.TrimSpace(*in.HandoffRevision)
	}
	if in.HandoffPayloadJSON != nil {
		cur.HandoffPayloadJSON = strings.TrimSpace(*in.HandoffPayloadJSON)
		if cur.HandoffPayloadJSON == "" {
			cur.HandoffPayloadJSON = "{}"
		}
	} else if in.HandoffPayload != nil {
		b, mErr := json.Marshal(in.HandoffPayload)
		if mErr != nil {
			return HarnessProductionDAGNode{}, errors.Errorf("marshal handoffPayload: %w", mErr)
		}
		cur.HandoffPayloadJSON = string(b)
	}
	if in.BlockReason != nil {
		cur.BlockReason = strings.TrimSpace(*in.BlockReason)
	}

	if _, err := tx.ExecContext(ctx, `
		UPDATE harness_production_dag_nodes
		SET session_id = ?, status = ?, checkpoint_revision = ?, handoff_revision = ?,
		    handoff_payload_json = ?, block_reason = ?, updated_at = ?
		WHERE id = ?
	`, string(cur.SessionID), cur.Status, cur.CheckpointRevision, cur.HandoffRevision,
		cur.HandoffPayloadJSON, cur.BlockReason, now, nid); err != nil {
		return HarnessProductionDAGNode{}, errors.Errorf("update dag node %s: %w", nid, err)
	}

	updated, err := scanDAGNode(tx.QueryRowContext(ctx, `
		SELECT `+harnessProductionDAGNodeColumns+`
		FROM harness_production_dag_nodes
		WHERE id = ?
	`, nid))
	if err != nil {
		return HarnessProductionDAGNode{}, err
	}
	allNodes, err := listDAGNodesByBatchQuery(ctx, tx, string(updated.ProjectID), updated.BatchID)
	if err != nil {
		return HarnessProductionDAGNode{}, err
	}
	snap := HarnessProductionDAGSnapshot{
		ProjectID: updated.ProjectID,
		BatchID:   updated.BatchID,
		Nodes:     allNodes,
	}
	if _, err := insertProjectHarnessChangeLogTx(ctx, tx, string(updated.ProjectID), ChangeLogEventHarnessDAGUpdated, snap, now); err != nil {
		return HarnessProductionDAGNode{}, err
	}
	if err := tx.Commit(); err != nil {
		return HarnessProductionDAGNode{}, errors.Errorf("commit update dag node %s: %w", nid, err)
	}
	return updated, nil
}

// GetHarnessProductionDAGNode loads one DAG node by ID.
func (s *Store) GetHarnessProductionDAGNode(ctx context.Context, id string) (HarnessProductionDAGNode, error) {
	n, err := scanDAGNode(s.readDB.QueryRowContext(ctx, `
		SELECT `+harnessProductionDAGNodeColumns+`
		FROM harness_production_dag_nodes
		WHERE id = ?
	`, strings.TrimSpace(id)))
	if err != nil {
		if stderrors.Is(err, sql.ErrNoRows) {
			return HarnessProductionDAGNode{}, ErrHarnessDAGNodeNotFound
		}
		return HarnessProductionDAGNode{}, errors.Errorf("get dag node %s: %w", id, err)
	}
	return n, nil
}

// GetHarnessProductionDAGNodeBySession finds the latest DAG node bound to sessionID.
func (s *Store) GetHarnessProductionDAGNodeBySession(ctx context.Context, sessionID domain.SessionID) (HarnessProductionDAGNode, error) {
	sid := strings.TrimSpace(string(sessionID))
	if sid == "" {
		return HarnessProductionDAGNode{}, ErrHarnessDAGNodeNotFound
	}
	n, err := scanDAGNode(s.readDB.QueryRowContext(ctx, `
		SELECT `+harnessProductionDAGNodeColumns+`
		FROM harness_production_dag_nodes
		WHERE session_id = ?
		ORDER BY updated_at DESC
		LIMIT 1
	`, sid))
	if err != nil {
		if stderrors.Is(err, sql.ErrNoRows) {
			return HarnessProductionDAGNode{}, ErrHarnessDAGNodeNotFound
		}
		return HarnessProductionDAGNode{}, errors.Errorf("get dag node for session %s: %w", sid, err)
	}
	return n, nil
}

// GetHarnessProductionDAGSnapshot returns the ordered DAG snapshot for batchID (or the project's latest batch when batchID is empty).
func (s *Store) GetHarnessProductionDAGSnapshot(ctx context.Context, projectID domain.ProjectID, batchID string) (HarnessProductionDAGSnapshot, error) {
	pid := strings.TrimSpace(string(projectID))
	bid := strings.TrimSpace(batchID)
	if bid == "" && pid != "" {
		_ = s.readDB.QueryRowContext(ctx, `
			SELECT batch_id
			FROM harness_production_dag_nodes
			WHERE project_id = ?
			ORDER BY updated_at DESC
			LIMIT 1
		`, pid).Scan(&bid)
	}
	if bid == "" {
		return HarnessProductionDAGSnapshot{
			ProjectID: projectID,
			Nodes:     []HarnessProductionDAGNode{},
		}, nil
	}
	nodes, err := listDAGNodesByBatchQuery(ctx, s.readDB, pid, bid)
	if err != nil {
		return HarnessProductionDAGSnapshot{}, err
	}
	resolvedPID := projectID
	if resolvedPID == "" && len(nodes) > 0 {
		resolvedPID = nodes[0].ProjectID
	}
	return HarnessProductionDAGSnapshot{
		ProjectID: resolvedPID,
		BatchID:   bid,
		Nodes:     nodes,
	}, nil
}

// ListHarnessProductionDAGNodes lists ordered DAG nodes for projectID and batchID (defaulting to the latest batch if batchID is empty).
func (s *Store) ListHarnessProductionDAGNodes(ctx context.Context, projectID domain.ProjectID, batchID string) ([]HarnessProductionDAGNode, error) {
	snap, err := s.GetHarnessProductionDAGSnapshot(ctx, projectID, batchID)
	if err != nil {
		return nil, err
	}
	return snap.Nodes, nil
}

// ListReadyHarnessProductionDAGNodes returns PENDING/READY nodes whose upstream dependencies are all DONE.
func (s *Store) ListReadyHarnessProductionDAGNodes(ctx context.Context, projectID domain.ProjectID, batchID string) ([]HarnessProductionDAGNode, error) {
	nodes, err := s.ListHarnessProductionDAGNodes(ctx, projectID, batchID)
	if err != nil {
		return nil, err
	}
	statusByID := make(map[string]string, len(nodes))
	for _, n := range nodes {
		statusByID[n.ID] = strings.ToUpper(strings.TrimSpace(n.Status))
	}
	var ready []HarnessProductionDAGNode
	for _, n := range nodes {
		st := strings.ToUpper(strings.TrimSpace(n.Status))
		if st != HarnessDAGNodePending && st != HarnessDAGNodeReady {
			continue
		}
		allDepsDone := true
		for _, depID := range n.DependsOnNodeIDs {
			if statusByID[depID] != HarnessDAGNodeDone {
				allDepsDone = false
				break
			}
		}
		if allDepsDone {
			ready = append(ready, n)
		}
	}
	return ready, nil
}

// ListRunningHarnessProductionDAGNodes returns all DAG nodes currently recorded in RUNNING state
// across all projects/batches so startup recovery can safely reconcile interrupted nodes.
func (s *Store) ListRunningHarnessProductionDAGNodes(ctx context.Context) ([]HarnessProductionDAGNode, error) {
	rows, err := s.readDB.QueryContext(ctx, `
		SELECT `+harnessProductionDAGNodeColumns+`
		FROM harness_production_dag_nodes
		WHERE UPPER(status) = ?
		ORDER BY updated_at ASC, phase_no ASC, seq_order ASC, id ASC
	`, HarnessDAGNodeRunning)
	if err != nil {
		return nil, errors.Errorf("list running dag nodes: %w", err)
	}
	defer rows.Close()

	out := []HarnessProductionDAGNode{}
	for rows.Next() {
		n, scanErr := scanDAGNode(rows)
		if scanErr != nil {
			return nil, errors.Errorf("scan running dag node: %w", scanErr)
		}
		out = append(out, n)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

func listDAGNodesByBatchQuery(ctx context.Context, qr fullAutoQueryer, pid, bid string) ([]HarnessProductionDAGNode, error) {
	var (
		rows *sql.Rows
		err  error
	)
	if pid != "" {
		rows, err = qr.QueryContext(ctx, `
			SELECT `+harnessProductionDAGNodeColumns+`
			FROM harness_production_dag_nodes
			WHERE project_id = ? AND batch_id = ?
			ORDER BY phase_no ASC, seq_order ASC, id ASC
		`, pid, bid)
	} else {
		rows, err = qr.QueryContext(ctx, `
			SELECT `+harnessProductionDAGNodeColumns+`
			FROM harness_production_dag_nodes
			WHERE batch_id = ?
			ORDER BY phase_no ASC, seq_order ASC, id ASC
		`, bid)
	}
	if err != nil {
		return nil, errors.Errorf("list dag nodes %s: %w", bid, err)
	}
	defer rows.Close()

	out := []HarnessProductionDAGNode{}
	for rows.Next() {
		n, scanErr := scanDAGNode(rows)
		if scanErr != nil {
			return nil, errors.Errorf("scan dag node: %w", scanErr)
		}
		out = append(out, n)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

func scanDAGNode(scanner reviewScanner) (HarnessProductionDAGNode, error) {
	var (
		n         HarnessProductionDAGNode
		rawPID    string
		rawSID    string
		depsJSON  string
		mutexJSON string
	)
	if err := scanner.Scan(
		&n.ID,
		&n.BatchID,
		&rawPID,
		&rawSID,
		&n.PhaseNo,
		&n.PhaseKind,
		&n.GuildID,
		&n.Title,
		&n.TaskPrompt,
		&depsJSON,
		&n.AllowedFilesScope,
		&mutexJSON,
		&n.Status,
		&n.CheckpointRevision,
		&n.HandoffRevision,
		&n.HandoffPayloadJSON,
		&n.BlockReason,
		&n.SeqOrder,
		&n.UpdatedAt,
	); err != nil {
		return HarnessProductionDAGNode{}, err
	}
	n.ProjectID = domain.ProjectID(rawPID)
	n.SessionID = domain.SessionID(rawSID)
	n.DependsOnNodeIDs = unmarshalStringSliceOrDefault(depsJSON, []string{})
	n.RequiredMutexKeys = unmarshalStringSliceOrDefault(mutexJSON, []string{})
	if strings.TrimSpace(n.HandoffPayloadJSON) != "" && strings.TrimSpace(n.HandoffPayloadJSON) != "{}" {
		_ = json.Unmarshal([]byte(n.HandoffPayloadJSON), &n.HandoffPayload)
	}
	return n, nil
}

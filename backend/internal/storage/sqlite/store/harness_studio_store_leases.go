package store

import (
	"context"
	"database/sql"
	stderrors "errors"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
)

// HarnessResourceLease stores a hardware mutex or in-place branch lease in SQLite.
type HarnessResourceLease struct {
	ResourceKey     string           `json:"resourceKey"`
	ProjectID       domain.ProjectID `json:"projectId"`
	HolderSessionID domain.SessionID `json:"holderSessionId"`
	HolderRunID     string           `json:"holderRunId"`
	HolderPID       int              `json:"holderPid"`
	BranchName      string           `json:"branchName,omitempty"`
	PreLeaseHeadSHA string           `json:"preLeaseHeadSha,omitempty"`
	PreLeaseTreeSHA string           `json:"preLeaseTreeSha,omitempty"`
	LeaseTokenHash  string           `json:"leaseTokenHash,omitempty"`
	AcquiredAt      time.Time        `json:"acquiredAt"`
	ExpiresAt       time.Time        `json:"expiresAt"`
	UpdatedAt       time.Time        `json:"updatedAt"`
}

// AcquireHarnessResourceLeaseInput supplies parameters to atomically acquire or re-enter a resource lease.
type AcquireHarnessResourceLeaseInput struct {
	ResourceKey     string
	ProjectID       domain.ProjectID
	HolderSessionID domain.SessionID
	HolderRunID     string
	HolderPID       int
	BranchName      string
	PreLeaseHeadSHA string
	PreLeaseTreeSHA string
	LeaseTokenHash  string
	TTL             time.Duration
	Now             time.Time
}

const harnessResourceLeaseColumns = `resource_key, project_id, holder_session_id, holder_run_id, holder_pid,
	branch_name, pre_lease_head_sha, pre_lease_tree_sha, lease_token_hash, acquired_at, expires_at, updated_at`

// AcquireHarnessResourceLease atomically acquires a single resource lease (reaping an expired prior holder if needed)
// and emits harness_lease_updated. Protected branches (main/master or project protected_branches) are rejected fail-closed.
func (s *Store) AcquireHarnessResourceLease(ctx context.Context, in AcquireHarnessResourceLeaseInput) (HarnessResourceLease, error) {
	leases, err := s.AcquireHarnessResourceLeases(ctx, []AcquireHarnessResourceLeaseInput{in})
	if err != nil {
		return HarnessResourceLease{}, err
	}
	return leases[0], nil
}

// AcquireHarnessResourceLeases atomically acquires multiple resource keys in deterministic sorted order inside one transaction,
// preventing deadlocks across gpu:host, blender:host, unity:<root>, and workspace:<root>.
func (s *Store) AcquireHarnessResourceLeases(ctx context.Context, inputs []AcquireHarnessResourceLeaseInput) ([]HarnessResourceLease, error) {
	if len(inputs) == 0 {
		return nil, nil
	}
	ordered := make([]AcquireHarnessResourceLeaseInput, len(inputs))
	copy(ordered, inputs)
	sort.Slice(ordered, func(i, j int) bool {
		return strings.TrimSpace(ordered[i].ResourceKey) < strings.TrimSpace(ordered[j].ResourceKey)
	})

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return nil, errors.Errorf("begin acquire resource leases tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	acquiredByKey := make(map[string]HarnessResourceLease, len(ordered))
	for _, in := range ordered {
		key := strings.TrimSpace(in.ResourceKey)
		pid := strings.TrimSpace(string(in.ProjectID))
		sid := strings.TrimSpace(string(in.HolderSessionID))
		rid := strings.TrimSpace(in.HolderRunID)
		if key == "" || pid == "" || sid == "" || rid == "" {
			return nil, errors.New("resourceKey, projectId, holderSessionId, and holderRunId are required")
		}
		if _, dup := acquiredByKey[key]; dup {
			continue
		}
		now := in.Now
		if now.IsZero() {
			now = time.Now().UTC()
		}
		now = now.UTC().Truncate(time.Millisecond)
		ttl := in.TTL
		if ttl <= 0 {
			ttl = HarnessDefaultResourceLeaseTTL
		}
		expiresAt := now.Add(ttl).Truncate(time.Millisecond)

		branch := strings.TrimSpace(in.BranchName)
		if branch != "" {
			protected := []string{"main", "master"}
			if pol, found, polErr := loadProjectPolicyQuery(ctx, tx, pid); polErr == nil && found {
				protected = pol.ProtectedBranches
			}
			for _, pb := range ensureMandatoryProtectedBranches(protected) {
				if strings.EqualFold(branch, pb) {
					return nil, fmt.Errorf("%w: branch %q is protected on project %s", ErrHarnessProtectedBranchLease, branch, pid)
				}
			}
		}

		existing, found, err := loadResourceLeaseTx(ctx, tx, key)
		if err != nil {
			return nil, err
		}
		acquiredAt := now
		if found && existing.ExpiresAt.After(now) {
			if string(existing.HolderSessionID) != sid || existing.HolderRunID != rid {
				return nil, fmt.Errorf("%w: %s held by session=%s run=%s until %s",
					ErrHarnessResourceLeaseBusy, key, existing.HolderSessionID, existing.HolderRunID, existing.ExpiresAt.UTC().Format(time.RFC3339))
			}
			acquiredAt = existing.AcquiredAt
		}

		_, err = tx.ExecContext(ctx, `
			INSERT INTO harness_resource_leases (
				resource_key, project_id, holder_session_id, holder_run_id, holder_pid,
				branch_name, pre_lease_head_sha, pre_lease_tree_sha, lease_token_hash,
				acquired_at, expires_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(resource_key) DO UPDATE SET
				project_id = excluded.project_id,
				holder_session_id = excluded.holder_session_id,
				holder_run_id = excluded.holder_run_id,
				holder_pid = excluded.holder_pid,
				branch_name = excluded.branch_name,
				pre_lease_head_sha = excluded.pre_lease_head_sha,
				pre_lease_tree_sha = excluded.pre_lease_tree_sha,
				lease_token_hash = excluded.lease_token_hash,
				acquired_at = excluded.acquired_at,
				expires_at = excluded.expires_at,
				updated_at = excluded.updated_at
		`, key, pid, sid, rid, in.HolderPID, branch,
			strings.TrimSpace(in.PreLeaseHeadSHA), strings.TrimSpace(in.PreLeaseTreeSHA), strings.TrimSpace(in.LeaseTokenHash),
			acquiredAt, expiresAt, now)
		if err != nil {
			return nil, errors.Errorf("acquire resource lease %s: %w", key, err)
		}

		lease, _, err := loadResourceLeaseTx(ctx, tx, key)
		if err != nil {
			return nil, err
		}
		acquiredByKey[key] = lease
		if _, err := insertProjectHarnessChangeLogTx(ctx, tx, pid, ChangeLogEventHarnessLeaseUpdated, map[string]any{
			"action": "acquired",
			"lease":  lease,
		}, now); err != nil {
			return nil, err
		}
	}

	if err := tx.Commit(); err != nil {
		return nil, errors.Errorf("commit acquire resource leases: %w", err)
	}

	out := make([]HarnessResourceLease, 0, len(inputs))
	for _, in := range inputs {
		if l, ok := acquiredByKey[strings.TrimSpace(in.ResourceKey)]; ok {
			out = append(out, l)
		}
	}
	return out, nil
}

// RenewHarnessResourceLease extends expires_at on an active lease held by (holderSessionID, holderRunID) and emits harness_lease_updated.
func (s *Store) RenewHarnessResourceLease(
	ctx context.Context,
	resourceKey string,
	holderSessionID domain.SessionID,
	holderRunID string,
	ttl time.Duration,
) (HarnessResourceLease, error) {
	key := strings.TrimSpace(resourceKey)
	sid := strings.TrimSpace(string(holderSessionID))
	rid := strings.TrimSpace(holderRunID)
	if key == "" || sid == "" || rid == "" {
		return HarnessResourceLease{}, errors.New("resourceKey, holderSessionId, and holderRunId are required")
	}
	if ttl <= 0 {
		ttl = HarnessDefaultResourceLeaseTTL
	}
	now := time.Now().UTC().Truncate(time.Millisecond)
	expiresAt := now.Add(ttl).Truncate(time.Millisecond)

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return HarnessResourceLease{}, errors.Errorf("begin renew resource lease tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	res, err := tx.ExecContext(ctx, `
		UPDATE harness_resource_leases
		SET expires_at = ?, updated_at = ?
		WHERE resource_key = ? AND holder_session_id = ? AND holder_run_id = ?
	`, expiresAt, now, key, sid, rid)
	if err != nil {
		return HarnessResourceLease{}, errors.Errorf("renew resource lease %s: %w", key, err)
	}
	if affected, _ := res.RowsAffected(); affected == 0 {
		return HarnessResourceLease{}, ErrHarnessResourceLeaseNotFound
	}
	lease, _, err := loadResourceLeaseTx(ctx, tx, key)
	if err != nil {
		return HarnessResourceLease{}, err
	}
	if _, err := insertProjectHarnessChangeLogTx(ctx, tx, string(lease.ProjectID), ChangeLogEventHarnessLeaseUpdated, map[string]any{
		"action": "renewed",
		"lease":  lease,
	}, now); err != nil {
		return HarnessResourceLease{}, err
	}
	if err := tx.Commit(); err != nil {
		return HarnessResourceLease{}, errors.Errorf("commit renew resource lease %s: %w", key, err)
	}
	return lease, nil
}

// ReleaseHarnessResourceLease releases resourceKey if held by (holderSessionID, holderRunID) and emits harness_lease_updated.
func (s *Store) ReleaseHarnessResourceLease(
	ctx context.Context,
	resourceKey string,
	holderSessionID domain.SessionID,
	holderRunID string,
) (bool, error) {
	key := strings.TrimSpace(resourceKey)
	sid := strings.TrimSpace(string(holderSessionID))
	rid := strings.TrimSpace(holderRunID)
	if key == "" {
		return false, nil
	}
	now := time.Now().UTC().Truncate(time.Millisecond)

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return false, errors.Errorf("begin release resource lease tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	lease, found, err := loadResourceLeaseTx(ctx, tx, key)
	if err != nil || !found {
		return false, err
	}
	if (sid != "" && string(lease.HolderSessionID) != sid) || (rid != "" && lease.HolderRunID != rid) {
		return false, nil
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM harness_resource_leases WHERE resource_key = ?`, key); err != nil {
		return false, errors.Errorf("delete resource lease %s: %w", key, err)
	}
	if _, err := insertProjectHarnessChangeLogTx(ctx, tx, string(lease.ProjectID), ChangeLogEventHarnessLeaseUpdated, map[string]any{
		"action": "released",
		"lease":  lease,
	}, now); err != nil {
		return false, err
	}
	if err := tx.Commit(); err != nil {
		return false, errors.Errorf("commit release resource lease %s: %w", key, err)
	}
	return true, nil
}

// ReleaseHarnessResourceLeasesForRun releases all resource leases held by (holderSessionID, holderRunID) atomically.
func (s *Store) ReleaseHarnessResourceLeasesForRun(ctx context.Context, holderSessionID domain.SessionID, holderRunID string) (int, error) {
	sid := strings.TrimSpace(string(holderSessionID))
	rid := strings.TrimSpace(holderRunID)
	if sid == "" && rid == "" {
		return 0, nil
	}
	now := time.Now().UTC().Truncate(time.Millisecond)

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return 0, errors.Errorf("begin release run resource leases tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	var rows *sql.Rows
	switch {
	case sid != "" && rid != "":
		rows, err = tx.QueryContext(ctx, `
			SELECT `+harnessResourceLeaseColumns+`
			FROM harness_resource_leases
			WHERE holder_session_id = ? AND holder_run_id = ?
			ORDER BY resource_key ASC
		`, sid, rid)
	case sid != "":
		rows, err = tx.QueryContext(ctx, `
			SELECT `+harnessResourceLeaseColumns+`
			FROM harness_resource_leases
			WHERE holder_session_id = ?
			ORDER BY resource_key ASC
		`, sid)
	default:
		rows, err = tx.QueryContext(ctx, `
			SELECT `+harnessResourceLeaseColumns+`
			FROM harness_resource_leases
			WHERE holder_run_id = ?
			ORDER BY resource_key ASC
		`, rid)
	}
	if err != nil {
		return 0, errors.Errorf("list run resource leases: %w", err)
	}
	leases, err := scanResourceLeaseRows(rows)
	_ = rows.Close()
	if err != nil || len(leases) == 0 {
		return 0, err
	}

	for _, lease := range leases {
		if _, err := tx.ExecContext(ctx, `DELETE FROM harness_resource_leases WHERE resource_key = ?`, lease.ResourceKey); err != nil {
			return 0, errors.Errorf("delete run resource lease %s: %w", lease.ResourceKey, err)
		}
		if _, err := insertProjectHarnessChangeLogTx(ctx, tx, string(lease.ProjectID), ChangeLogEventHarnessLeaseUpdated, map[string]any{
			"action": "released",
			"lease":  lease,
		}, now); err != nil {
			return 0, err
		}
	}
	if err := tx.Commit(); err != nil {
		return 0, errors.Errorf("commit release run resource leases: %w", err)
	}
	return len(leases), nil
}

// ReapExpiredHarnessResourceLeases deletes all leases whose expires_at <= now and emits harness_lease_updated atomically.
func (s *Store) ReapExpiredHarnessResourceLeases(ctx context.Context, now time.Time) ([]HarnessResourceLease, error) {
	if now.IsZero() {
		now = time.Now().UTC()
	}
	cutoff := now.UTC().Truncate(time.Millisecond)

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return nil, errors.Errorf("begin reap expired resource leases tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	rows, err := tx.QueryContext(ctx, `
		SELECT `+harnessResourceLeaseColumns+`
		FROM harness_resource_leases
		WHERE expires_at <= ?
		ORDER BY resource_key ASC
	`, cutoff)
	if err != nil {
		return nil, errors.Errorf("query expired resource leases: %w", err)
	}
	expired, err := scanResourceLeaseRows(rows)
	_ = rows.Close()
	if err != nil || len(expired) == 0 {
		return nil, err
	}

	for _, lease := range expired {
		if _, err := tx.ExecContext(ctx, `DELETE FROM harness_resource_leases WHERE resource_key = ?`, lease.ResourceKey); err != nil {
			return nil, errors.Errorf("delete expired resource lease %s: %w", lease.ResourceKey, err)
		}
		if _, err := insertProjectHarnessChangeLogTx(ctx, tx, string(lease.ProjectID), ChangeLogEventHarnessLeaseUpdated, map[string]any{
			"action": "reaped",
			"lease":  lease,
		}, cutoff); err != nil {
			return nil, err
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, errors.Errorf("commit reap expired resource leases: %w", err)
	}
	return expired, nil
}

// GetHarnessResourceLease loads one resource lease by key.
func (s *Store) GetHarnessResourceLease(ctx context.Context, resourceKey string) (HarnessResourceLease, error) {
	lease, found, err := loadResourceLeaseQuery(ctx, s.readDB, strings.TrimSpace(resourceKey))
	if err != nil {
		return HarnessResourceLease{}, err
	}
	if !found {
		return HarnessResourceLease{}, ErrHarnessResourceLeaseNotFound
	}
	return lease, nil
}

// ListHarnessResourceLeases lists resource leases for projectID (plus shared host hardware mutexes gpu:host/blender:host),
// or all leases when projectID is empty.
func (s *Store) ListHarnessResourceLeases(ctx context.Context, projectID domain.ProjectID) ([]HarnessResourceLease, error) {
	pid := strings.TrimSpace(string(projectID))
	var (
		rows *sql.Rows
		err  error
	)
	if pid != "" {
		rows, err = s.readDB.QueryContext(ctx, `
			SELECT `+harnessResourceLeaseColumns+`
			FROM harness_resource_leases
			WHERE project_id = ? OR resource_key IN (?, ?)
			ORDER BY resource_key ASC
		`, pid, HarnessResourceKeyGPUHost, HarnessResourceKeyBlenderHost)
	} else {
		rows, err = s.readDB.QueryContext(ctx, `
			SELECT `+harnessResourceLeaseColumns+`
			FROM harness_resource_leases
			ORDER BY resource_key ASC
		`)
	}
	if err != nil {
		return nil, errors.Errorf("list resource leases %s: %w", pid, err)
	}
	defer rows.Close()
	return scanResourceLeaseRows(rows)
}

// ListAllActiveHarnessResourceLeases lists all non-expired resource leases across the host.
func (s *Store) ListAllActiveHarnessResourceLeases(ctx context.Context) ([]HarnessResourceLease, error) {
	now := time.Now().UTC().Truncate(time.Millisecond)
	rows, err := s.readDB.QueryContext(ctx, `
		SELECT `+harnessResourceLeaseColumns+`
		FROM harness_resource_leases
		WHERE expires_at > ?
		ORDER BY resource_key ASC
	`, now)
	if err != nil {
		return nil, errors.Errorf("list active resource leases: %w", err)
	}
	defer rows.Close()
	return scanResourceLeaseRows(rows)
}

func loadResourceLeaseTx(ctx context.Context, tx *sql.Tx, key string) (HarnessResourceLease, bool, error) {
	return loadResourceLeaseQuery(ctx, tx, key)
}

func loadResourceLeaseQuery(ctx context.Context, qr reviewQueryRower, key string) (HarnessResourceLease, bool, error) {
	lease, err := scanResourceLease(qr.QueryRowContext(ctx, `
		SELECT `+harnessResourceLeaseColumns+`
		FROM harness_resource_leases
		WHERE resource_key = ?
	`, key))
	if err != nil {
		if stderrors.Is(err, sql.ErrNoRows) {
			return HarnessResourceLease{}, false, nil
		}
		return HarnessResourceLease{}, false, errors.Errorf("load resource lease %s: %w", key, err)
	}
	return lease, true, nil
}

func scanResourceLeaseRows(rows *sql.Rows) ([]HarnessResourceLease, error) {
	out := []HarnessResourceLease{}
	for rows.Next() {
		l, err := scanResourceLease(rows)
		if err != nil {
			return nil, errors.Errorf("scan resource lease: %w", err)
		}
		out = append(out, l)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

func scanResourceLease(scanner reviewScanner) (HarnessResourceLease, error) {
	var (
		l      HarnessResourceLease
		rawPID string
		rawSID string
	)
	if err := scanner.Scan(
		&l.ResourceKey,
		&rawPID,
		&rawSID,
		&l.HolderRunID,
		&l.HolderPID,
		&l.BranchName,
		&l.PreLeaseHeadSHA,
		&l.PreLeaseTreeSHA,
		&l.LeaseTokenHash,
		&l.AcquiredAt,
		&l.ExpiresAt,
		&l.UpdatedAt,
	); err != nil {
		return HarnessResourceLease{}, err
	}
	l.ProjectID = domain.ProjectID(rawPID)
	l.HolderSessionID = domain.SessionID(rawSID)
	return l, nil
}

package harnessloop

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/secretredact"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// Acquire validates branch protection, acquires required hardware/workspace mutexes sequentially,
// snapshots Git HEAD/tree + backs up operation_journal.jsonl, and writes signed harness_lease.json.
func (m *WorkspaceLeaseManager) Acquire(ctx context.Context, req AcquireWorkspaceLeaseRequest) (*ActiveWorkspaceLease, error) {
	if m == nil || m.Store == nil {
		return nil, errors.New("workspace lease store is required")
	}
	pid := domain.ProjectID(strings.TrimSpace(string(req.ProjectID)))
	sid := domain.SessionID(strings.TrimSpace(string(req.SessionID)))
	rid := strings.TrimSpace(req.RunID)
	if pid == "" || sid == "" || rid == "" {
		return nil, errors.New("projectId, sessionId, and runId are required to acquire workspace lease")
	}
	rawRoot := strings.TrimSpace(req.WorkspaceRoot)
	if rawRoot == "" {
		return nil, ErrWorktreeMissing
	}
	absRoot, err := filepath.Abs(rawRoot)
	if err != nil {
		return nil, fmt.Errorf("resolve workspace root %q: %w", rawRoot, err)
	}
	absRoot = filepath.Clean(absRoot)

	pol, polErr := m.Store.GetHarnessProjectPolicy(ctx, pid)
	if polErr != nil {
		pol = store.DefaultHarnessProjectPolicy(pid)
	}

	wsMode := strings.ToUpper(strings.TrimSpace(req.WorkspaceMode))
	if wsMode == "" {
		wsMode = pol.WorkspaceMode
	}
	if wsMode == "" {
		wsMode = store.HarnessWorkspaceModeWorktree
	}

	autonomyMode := strings.ToUpper(strings.TrimSpace(req.AutonomyMode))
	if autonomyMode == "" {
		autonomyMode = strings.ToUpper(strings.TrimSpace(pol.AutonomyMode))
	}
	if autonomyMode != store.HarnessAutonomyZeroTouchDevLease {
		// Fail closed: only an explicit choice skips the Owner's manual grants.
		autonomyMode = store.HarnessAutonomyManualGrants
	}

	protected := req.ProtectedBranches
	if len(protected) == 0 {
		protected = pol.ProtectedBranches
	}
	protected = EnsureProtectedBranches(protected)

	ignoreGlobs := req.IgnoreGlobs
	if len(ignoreGlobs) == 0 {
		ignoreGlobs = pol.IgnoreGlobs
	}

	needsUnity := req.NeedsUnityMutex ||
		(wsMode == store.HarnessWorkspaceModeInPlaceBranchLease &&
			strings.EqualFold(pol.VerificationProfile, store.HarnessVerificationProfileUnity3DStudio))

	inPlace := wsMode == store.HarnessWorkspaceModeInPlaceBranchLease
	var (
		branchName string
		preHeadSHA string
		preTreeSHA string
	)
	if inPlace {
		branchName, err = ResolveCurrentGitBranch(ctx, absRoot)
		if err != nil {
			return nil, err
		}
		if IsProtectedBranch(branchName, protected) {
			return nil, fmt.Errorf("%w: branch %q is protected (protected=%v)", store.ErrHarnessProtectedBranchLease, branchName, protected)
		}
		snap, snapErr := captureWorktreeSnapshotWithOptions(ctx, absRoot, ignoreGlobs)
		if snapErr != nil {
			return nil, fmt.Errorf("snapshot pre-lease git state: %w", snapErr)
		}
		preHeadSHA = snap.HeadSHA
		preTreeSHA = snap.TreeSHA
	}

	keys := CanonicalizeMutexKeys(absRoot, wsMode, req.RequiredMutexKeys, needsUnity)
	ttl := req.TTL
	if ttl <= 0 {
		ttl = store.HarnessDefaultResourceLeaseTTL
	}
	pollInterval := req.PollInterval
	if pollInterval <= 0 {
		pollInterval = 200 * time.Millisecond
	}
	holderPID := req.HolderPID
	if holderPID <= 0 {
		holderPID = os.Getpid()
	}

	leaseID := uuid.NewString()
	rawToken, tokenSHA, err := generateLeaseToken()
	if err != nil {
		return nil, err
	}

	var waitDeadline time.Time
	if req.WaitTimeout > 0 {
		waitDeadline = m.now().Add(req.WaitTimeout)
	}

	var acquiredAt, expiresAt time.Time
	if len(keys) > 0 {
		for {
			now := m.now().Truncate(time.Millisecond)
			_, _ = m.Store.ReapExpiredHarnessResourceLeases(ctx, now)

			// Re-verify protected branch right before lock acquisition in case branch switched while waiting.
			if inPlace {
				curBranch, bErr := ResolveCurrentGitBranch(ctx, absRoot)
				if bErr != nil {
					return nil, bErr
				}
				if IsProtectedBranch(curBranch, protected) {
					return nil, fmt.Errorf("%w: branch %q is protected", store.ErrHarnessProtectedBranchLease, curBranch)
				}
				branchName = curBranch
			}

			var heldKeys []string
			var acqErr error
			for _, key := range keys {
				leaseRow, err := m.Store.AcquireHarnessResourceLease(ctx, store.AcquireHarnessResourceLeaseInput{
					ResourceKey:     key,
					ProjectID:       pid,
					HolderSessionID: sid,
					HolderRunID:     rid,
					HolderPID:       holderPID,
					BranchName:      branchName,
					PreLeaseHeadSHA: preHeadSHA,
					PreLeaseTreeSHA: preTreeSHA,
					LeaseTokenHash:  tokenSHA,
					TTL:             ttl,
					Now:             now,
				})
				if err != nil {
					acqErr = err
					break
				}
				heldKeys = append(heldKeys, key)
				acquiredAt = leaseRow.AcquiredAt
				expiresAt = leaseRow.ExpiresAt
			}
			if acqErr == nil {
				break
			}

			// Immediately rollback any earlier keys acquired in this attempt so we never hold partial locks while waiting.
			rollbackCtx := context.WithoutCancel(ctx)
			for i := len(heldKeys) - 1; i >= 0; i-- {
				_, _ = m.Store.ReleaseHarnessResourceLease(rollbackCtx, heldKeys[i], sid, rid)
			}

			if !errors.Is(acqErr, store.ErrHarnessResourceLeaseBusy) {
				return nil, acqErr
			}
			if req.WaitTimeout <= 0 || !m.now().Before(waitDeadline) {
				return nil, acqErr
			}

			timer := time.NewTimer(pollInterval)
			select {
			case <-ctx.Done():
				timer.Stop()
				return nil, ctx.Err()
			case <-timer.C:
			}
		}
	} else {
		acquiredAt = m.now().UTC().Truncate(time.Millisecond)
		expiresAt = acquiredAt.Add(ttl)
	}

	active := &ActiveWorkspaceLease{
		LeaseID:         leaseID,
		ProjectID:       pid,
		SessionID:       sid,
		RunID:           rid,
		GuildID:         strings.TrimSpace(req.GuildID),
		WorkspaceRoot:   absRoot,
		WorkspaceMode:   wsMode,
		AutonomyMode:    autonomyMode,
		BranchName:      branchName,
		PreLeaseHeadSHA: preHeadSHA,
		PreLeaseTreeSHA: preTreeSHA,
		RawToken:        rawToken,
		TokenSHA256:     tokenSHA,
		ResourceKeys:    keys,
		AcquiredAt:      acquiredAt.UTC(),
		ExpiresAt:       expiresAt.UTC(),
		mgr:             m,
		unmaskToken:     secretredact.Register(rawToken),
	}

	setupSucceeded := false
	defer func() {
		if !setupSucceeded {
			_ = active.Release(context.WithoutCancel(ctx))
		}
	}()

	if inPlace {
		// Re-capture HEAD/tree snapshot while holding the workspace mutex for exact pre-turn baseline.
		if snap, snapErr := captureWorktreeSnapshotWithOptions(ctx, absRoot, ignoreGlobs); snapErr == nil {
			active.PreLeaseHeadSHA = snap.HeadSHA
			active.PreLeaseTreeSHA = snap.TreeSHA
		}

		journalDir, backups, bErr := backupOperationJournals(absRoot)
		if bErr != nil {
			return nil, bErr
		}
		active.journalDir = journalDir
		active.journalBackups = backups

		payload := HarnessLeasePayload{
			Version:           HarnessLeaseSchemaVersion,
			LeaseID:           leaseID,
			ProjectID:         string(pid),
			SessionID:         string(sid),
			RunID:             rid,
			GuildID:           active.GuildID,
			WorkspaceRoot:     filepath.ToSlash(absRoot),
			BranchName:        branchName,
			ProtectedBranches: protected,
			AutonomyMode:      autonomyMode,
			TokenSHA256:       tokenSHA,
			AcquiredAt:        active.AcquiredAt.UTC().Format(time.RFC3339),
			ExpiresAt:         active.ExpiresAt.UTC().Format(time.RFC3339),
		}
		leaseFilePath := filepath.Join(absRoot, filepath.FromSlash(HarnessLeaseRelPath))
		if err := writeSignedHarnessLeaseFile(leaseFilePath, payload); err != nil {
			return nil, err
		}
		active.LeaseFilePath = leaseFilePath
		active.Payload = payload
	}

	renewEvery := req.RenewInterval
	if renewEvery <= 0 && len(keys) > 0 && ttl >= 3*time.Second {
		renewEvery = ttl / 3
	}
	if renewEvery > 0 && len(keys) > 0 {
		renewCtx, cancelRenew := context.WithCancel(context.Background())
		active.stopRenew = cancelRenew
		active.renewWG.Add(1)
		go active.runRenewalLoop(renewCtx, renewEvery, ttl)
	}

	setupSucceeded = true
	workspaceLeases.add(active, strings.TrimSpace(req.BatchID))
	return active, nil
}

func (l *ActiveWorkspaceLease) runRenewalLoop(ctx context.Context, interval, ttl time.Duration) {
	defer l.renewWG.Done()
	ticker := time.NewTicker(interval)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			l.mu.Lock()
			if l.released || l.mgr == nil || l.mgr.Store == nil {
				l.mu.Unlock()
				return
			}
			keys := append([]string(nil), l.ResourceKeys...)
			sid := l.SessionID
			rid := l.RunID
			leaseFile := l.LeaseFilePath
			payload := l.Payload
			l.mu.Unlock()

			var latestExpiry time.Time
			for _, k := range keys {
				row, err := l.mgr.Store.RenewHarnessResourceLease(ctx, k, sid, rid, ttl)
				if err == nil {
					latestExpiry = row.ExpiresAt.UTC()
				}
			}
			if !latestExpiry.IsZero() {
				l.mu.Lock()
				if !l.released {
					l.ExpiresAt = latestExpiry
					if leaseFile != "" {
						payload.ExpiresAt = latestExpiry.Format(time.RFC3339)
						l.Payload = payload
						_ = writeSignedHarnessLeaseFile(leaseFile, payload)
					}
				}
				l.mu.Unlock()
			}
		}
	}
}

// WithWorkspaceLease acquires an InPlaceBranchLease + HardwareResourceMutex set, runs fn,
// and guarantees revocation/deletion of harness_lease.json and SQLite mutex release via defer.
func WithWorkspaceLease(
	ctx context.Context,
	mgr *WorkspaceLeaseManager,
	req AcquireWorkspaceLeaseRequest,
	fn func(ctx context.Context, lease *ActiveWorkspaceLease) error,
) (err error) {
	lease, err := mgr.Acquire(ctx, req)
	if err != nil {
		return err
	}
	defer func() {
		relErr := lease.Release(context.WithoutCancel(ctx))
		if err == nil && relErr != nil {
			err = relErr
		}
	}()
	return fn(ctx, lease)
}

// RecoverStartupLeases reaps expired SQLite resource leases, releases orphaned leases held by dead OS PIDs,
// and deletes any stale Library/AntigravityBridgeV2/harness_lease.json files across workspaceRoots.
func (m *WorkspaceLeaseManager) RecoverStartupLeases(ctx context.Context, workspaceRoots []string) (int, error) {
	if m == nil || m.Store == nil {
		return 0, errors.New("workspace lease store is required")
	}
	now := m.now()
	reaped, err := m.Store.ReapExpiredHarnessResourceLeases(ctx, now)
	if err != nil {
		return 0, err
	}
	cleaned := len(reaped)

	active, err := m.Store.ListAllActiveHarnessResourceLeases(ctx)
	if err != nil {
		return cleaned, err
	}
	liveTokenHashes := make(map[string]struct{}, len(active))
	for _, l := range active {
		if l.HolderPID > 0 && !IsProcessAlive(l.HolderPID) {
			if ok, relErr := m.Store.ReleaseHarnessResourceLease(ctx, l.ResourceKey, l.HolderSessionID, l.HolderRunID); relErr == nil && ok {
				cleaned++
			}
			continue
		}
		if h := strings.ToLower(strings.TrimSpace(l.LeaseTokenHash)); h != "" {
			liveTokenHashes[h] = struct{}{}
		}
	}

	for _, rawRoot := range workspaceRoots {
		trimmed := strings.TrimSpace(rawRoot)
		if trimmed == "" {
			continue
		}
		leaseFile := filepath.Join(filepath.Clean(trimmed), filepath.FromSlash(HarnessLeaseRelPath))
		data, readErr := os.ReadFile(leaseFile)
		if readErr != nil {
			continue
		}
		var payload HarnessLeasePayload
		shouldDelete := false
		if jsonErr := json.Unmarshal(data, &payload); jsonErr != nil {
			shouldDelete = true
		} else {
			exp, expErr := time.Parse(time.RFC3339, strings.TrimSpace(payload.ExpiresAt))
			if expErr != nil || !now.Before(exp) {
				shouldDelete = true
			} else if _, live := liveTokenHashes[strings.ToLower(strings.TrimSpace(payload.TokenSHA256))]; !live {
				shouldDelete = true
			}
		}
		if shouldDelete {
			if rmErr := os.Remove(leaseFile); rmErr == nil {
				cleaned++
			}
		}
	}

	return cleaned, nil
}

// VerifyHarnessLeaseFile validates a signed Library/AntigravityBridgeV2/harness_lease.json file
// against rawToken, schema version, autonomyMode, branch safety (!= main/master), and UTC expiry.
func VerifyHarnessLeaseFile(leaseFilePath, rawToken string, now time.Time) (HarnessLeasePayload, error) {
	if strings.TrimSpace(leaseFilePath) == "" || strings.TrimSpace(rawToken) == "" {
		return HarnessLeasePayload{}, fmt.Errorf("%w: lease file path and raw token are required", ErrInvalidHarnessLease)
	}
	data, err := os.ReadFile(leaseFilePath)
	if err != nil {
		return HarnessLeasePayload{}, fmt.Errorf("%w: read lease file: %v", ErrInvalidHarnessLease, err)
	}
	var payload HarnessLeasePayload
	if err := json.Unmarshal(data, &payload); err != nil {
		return HarnessLeasePayload{}, fmt.Errorf("%w: malformed JSON: %v", ErrInvalidHarnessLease, err)
	}
	if payload.Version != HarnessLeaseSchemaVersion {
		return HarnessLeasePayload{}, fmt.Errorf("%w: unsupported version %d", ErrInvalidHarnessLease, payload.Version)
	}
	if payload.AutonomyMode != store.HarnessAutonomyZeroTouchDevLease {
		return HarnessLeasePayload{}, fmt.Errorf("%w: autonomyMode %q != ZERO_TOUCH_DEV_LEASE", ErrInvalidHarnessLease, payload.AutonomyMode)
	}
	if IsProtectedBranch(payload.BranchName, payload.ProtectedBranches) {
		return HarnessLeasePayload{}, fmt.Errorf("%w: %w (%s)", ErrInvalidHarnessLease, store.ErrHarnessProtectedBranchLease, payload.BranchName)
	}
	if now.IsZero() {
		now = time.Now().UTC()
	}
	expiresAt, err := time.Parse(time.RFC3339, strings.TrimSpace(payload.ExpiresAt))
	if err != nil {
		return HarnessLeasePayload{}, fmt.Errorf("%w: invalid expiresAt %q: %v", ErrInvalidHarnessLease, payload.ExpiresAt, err)
	}
	if !now.UTC().Before(expiresAt.UTC()) {
		return HarnessLeasePayload{}, fmt.Errorf("%w: lease expired at %s", ErrInvalidHarnessLease, payload.ExpiresAt)
	}

	expectedHash := strings.ToLower(strings.TrimSpace(payload.TokenSHA256))
	actualHash := sha256Hex(rawToken)
	if len(expectedHash) != len(actualHash) || subtle.ConstantTimeCompare([]byte(expectedHash), []byte(actualHash)) != 1 {
		return HarnessLeasePayload{}, fmt.Errorf("%w: token sha256 mismatch", ErrInvalidHarnessLease)
	}

	if wsRoot := filepath.FromSlash(strings.TrimSpace(payload.WorkspaceRoot)); wsRoot != "" {
		if info, statErr := os.Stat(filepath.Join(wsRoot, ".git")); statErr == nil && (info.IsDir() || info.Mode().IsRegular()) {
			liveBranch, bErr := ResolveCurrentGitBranch(context.Background(), wsRoot)
			if bErr != nil || IsProtectedBranch(liveBranch, payload.ProtectedBranches) || liveBranch != payload.BranchName {
				return HarnessLeasePayload{}, fmt.Errorf("%w: live git branch %q no longer matches leased branch %q", ErrInvalidHarnessLease, liveBranch, payload.BranchName)
			}
		}
	}

	return payload, nil
}

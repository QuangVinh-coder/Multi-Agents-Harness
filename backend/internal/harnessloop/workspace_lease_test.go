package harnessloop

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/sqlitetest"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

func TestWorkspaceLease_RejectsMainMasterAndDetachedHead(t *testing.T) {
	ctx := context.Background()
	st := sqlitetest.MustOpen(t)
	dir := t.TempDir()

	runGit(t, dir, "init", "-b", "main")
	runGit(t, dir, "config", "user.email", "lease@example.com")
	runGit(t, dir, "config", "user.name", "Lease Test")
	require.NoError(t, os.WriteFile(filepath.Join(dir, "README.md"), []byte("studio\n"), 0o644))
	runGit(t, dir, "add", ".")
	runGit(t, dir, "commit", "-m", "init")

	pid := domain.ProjectID("proj-studio-lease")
	require.NoError(t, st.UpsertProject(ctx, domain.ProjectRecord{
		ID:           string(pid),
		Path:         dir,
		RegisteredAt: time.Now().UTC().Truncate(time.Second),
	}))

	mgr := &WorkspaceLeaseManager{Store: st}

	// 1. Rejects main branch BEFORE creating harness_lease.json or holding any mutex.
	_, err := mgr.Acquire(ctx, AcquireWorkspaceLeaseRequest{
		ProjectID:     pid,
		SessionID:     "sess-1",
		RunID:         "run-1",
		GuildID:       store.HarnessGuild3DTechArt,
		WorkspaceRoot: dir,
		WorkspaceMode: store.HarnessWorkspaceModeInPlaceBranchLease,
		AutonomyMode:  store.HarnessAutonomyZeroTouchDevLease,
	})
	require.ErrorIs(t, err, store.ErrHarnessProtectedBranchLease)
	_, statErr := os.Stat(filepath.Join(dir, filepath.FromSlash(HarnessLeaseRelPath)))
	require.ErrorIs(t, statErr, os.ErrNotExist)

	// 2. Rejects master branch as well even if ProtectedBranches wasn't explicitly set.
	runGit(t, dir, "checkout", "-b", "master")
	_, err = mgr.Acquire(ctx, AcquireWorkspaceLeaseRequest{
		ProjectID:     pid,
		SessionID:     "sess-1",
		RunID:         "run-1",
		GuildID:       store.HarnessGuild3DTechArt,
		WorkspaceRoot: dir,
		WorkspaceMode: store.HarnessWorkspaceModeInPlaceBranchLease,
	})
	require.ErrorIs(t, err, store.ErrHarnessProtectedBranchLease)

	// 3. Rejects detached HEAD.
	runGit(t, dir, "checkout", "--detach", "HEAD")
	_, err = mgr.Acquire(ctx, AcquireWorkspaceLeaseRequest{
		ProjectID:     pid,
		SessionID:     "sess-1",
		RunID:         "run-1",
		GuildID:       store.HarnessGuild3DTechArt,
		WorkspaceRoot: dir,
		WorkspaceMode: store.HarnessWorkspaceModeInPlaceBranchLease,
	})
	require.ErrorIs(t, err, ErrDetachedHeadLease)
}

func TestWorkspaceLease_DevBranchSequentialMutexJournalBackupAndRevocation(t *testing.T) {
	ctx := context.Background()
	st := sqlitetest.MustOpen(t)
	dir := t.TempDir()

	runGit(t, dir, "init", "-b", "dev")
	runGit(t, dir, "config", "user.email", "lease@example.com")
	runGit(t, dir, "config", "user.name", "Lease Test")
	require.NoError(t, os.WriteFile(filepath.Join(dir, "README.md"), []byte("studio\n"), 0o644))
	runGit(t, dir, "add", ".")
	runGit(t, dir, "commit", "-m", "init on dev")

	// Seed an existing operation_journal.jsonl to verify automatic backup & restore.
	journalPath := filepath.Join(dir, filepath.FromSlash(OperationJournalRelPath))
	require.NoError(t, os.MkdirAll(filepath.Dir(journalPath), 0o755))
	origJournal := "{\"op\":\"checkpoint_1\"}\n"
	require.NoError(t, os.WriteFile(journalPath, []byte(origJournal), 0o644))

	pid := domain.ProjectID("proj-studio-dev")
	require.NoError(t, st.UpsertProject(ctx, domain.ProjectRecord{
		ID:           string(pid),
		Path:         dir,
		RegisteredAt: time.Now().UTC().Truncate(time.Second),
	}))
	_, err := st.UpsertHarnessProjectPolicy(ctx, store.UpsertHarnessProjectPolicyInput{
		ProjectID:           pid,
		AutonomyMode:        store.HarnessAutonomyZeroTouchDevLease,
		WorkspaceMode:       store.HarnessWorkspaceModeInPlaceBranchLease,
		VerificationProfile: store.HarnessVerificationProfileUnity3DStudio,
	})
	require.NoError(t, err)

	mgr := &WorkspaceLeaseManager{Store: st}

	// Pass unordered mutex keys to verify canonical ordering: gpu:host -> blender:host -> unity:<root> -> workspace:<root>.
	lease, err := mgr.Acquire(ctx, AcquireWorkspaceLeaseRequest{
		ProjectID:         pid,
		SessionID:         "sess-3d",
		RunID:             "run-3d-1",
		GuildID:           store.HarnessGuild3DTechArt,
		WorkspaceRoot:     dir,
		RequiredMutexKeys: []string{"workspace:<root>", "blender:host", "unity:<root>", "gpu:host"},
		TTL:               10 * time.Minute,
	})
	require.NoError(t, err)
	defer func() { _ = lease.Release(ctx) }()

	require.Len(t, lease.ResourceKeys, 4)
	require.Equal(t, store.HarnessResourceKeyGPUHost, lease.ResourceKeys[0])
	require.Equal(t, store.HarnessResourceKeyBlenderHost, lease.ResourceKeys[1])
	require.Contains(t, lease.ResourceKeys[2], "unity:")
	require.Contains(t, lease.ResourceKeys[3], "workspace:")
	require.Equal(t, "dev", lease.BranchName)
	require.NotEmpty(t, lease.PreLeaseHeadSHA)
	require.NotEmpty(t, lease.PreLeaseTreeSHA)
	require.True(t, lease.HasJournalBackup())

	// Verify signed Library/AntigravityBridgeV2/harness_lease.json matches shared Wave 2 contract!
	rawBytes, err := os.ReadFile(lease.LeaseFilePath)
	require.NoError(t, err)
	var rawMap map[string]any
	require.NoError(t, json.Unmarshal(rawBytes, &rawMap))
	for _, field := range []string{
		"version", "leaseId", "projectId", "sessionId", "runId", "guildId",
		"workspaceRoot", "branchName", "protectedBranches", "autonomyMode",
		"tokenSha256", "acquiredAt", "expiresAt",
	} {
		require.Contains(t, rawMap, field, "missing shared contract JSON field %q", field)
	}

	verified, err := VerifyHarnessLeaseFile(lease.LeaseFilePath, lease.RawToken, time.Now().UTC())
	require.NoError(t, err)
	require.Equal(t, lease.LeaseID, verified.LeaseID)
	require.Equal(t, "ZERO_TOUCH_DEV_LEASE", verified.AutonomyMode)

	// Wrong token or expired timestamp MUST fail verification.
	_, err = VerifyHarnessLeaseFile(lease.LeaseFilePath, "hlt_wrong_token", time.Now().UTC())
	require.ErrorIs(t, err, ErrInvalidHarnessLease)
	_, err = VerifyHarnessLeaseFile(lease.LeaseFilePath, lease.RawToken, time.Now().UTC().Add(2*time.Hour))
	require.ErrorIs(t, err, ErrInvalidHarnessLease)

	// Competing session needing gpu:host MUST be blocked (and release any partial locks cleanly).
	_, busyErr := mgr.Acquire(ctx, AcquireWorkspaceLeaseRequest{
		ProjectID:         pid,
		SessionID:         "sess-vfx",
		RunID:             "run-vfx-1",
		GuildID:           store.HarnessGuildVFXRendering,
		WorkspaceRoot:     t.TempDir(),
		WorkspaceMode:     store.HarnessWorkspaceModeWorktree,
		RequiredMutexKeys: []string{store.HarnessResourceKeyGPUHost},
	})
	require.ErrorIs(t, busyErr, store.ErrHarnessResourceLeaseBusy)

	// Corrupt journal and restore from pre-lease backup.
	require.NoError(t, os.WriteFile(journalPath, []byte("corrupted"), 0o644))
	require.NoError(t, lease.RestoreJournalBackup())
	restoredBytes, err := os.ReadFile(journalPath)
	require.NoError(t, err)
	require.Equal(t, origJournal, string(restoredBytes))

	// Release revokes & deletes harness_lease.json immediately and frees all 4 SQLite mutex rows.
	require.NoError(t, lease.Release(ctx))
	_, statErr := os.Stat(lease.LeaseFilePath)
	require.ErrorIs(t, statErr, os.ErrNotExist)
	activeRows, err := st.ListAllActiveHarnessResourceLeases(ctx)
	require.NoError(t, err)
	require.Empty(t, activeRows)

	// Startup recovery deletes orphaned/expired harness_lease.json left behind after a crash.
	require.NoError(t, writeSignedHarnessLeaseFile(lease.LeaseFilePath, verified))
	cleaned, err := mgr.RecoverStartupLeases(ctx, []string{dir})
	require.NoError(t, err)
	require.GreaterOrEqual(t, cleaned, 1)
	_, statErr = os.Stat(lease.LeaseFilePath)
	require.ErrorIs(t, statErr, os.ErrNotExist)
}

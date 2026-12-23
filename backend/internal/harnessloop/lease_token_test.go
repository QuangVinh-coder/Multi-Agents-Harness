package harnessloop

import (
	"context"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

const leaseSentence = "Call the project's tools normally: the Harness adds its authorization to them while this task is active."

func TestLeasePromptSection_SaysWhatTheWorkerNeedsAndNoMore(t *testing.T) {
	ctx := context.Background()
	for _, mode := range []string{store.HarnessAutonomyZeroTouchDevLease, store.HarnessAutonomyManualGrants} {
		f := newVerificationFixture(t, mode, nil)
		lease, err := (&WorkspaceLeaseManager{Store: f.store}).Acquire(ctx, AcquireWorkspaceLeaseRequest{
			ProjectID: f.project, SessionID: f.session, RunID: "run-" + mode, WorkspaceRoot: f.dir,
		})
		require.NoError(t, err)
		defer func() { _ = lease.Release(ctx) }()
		section := FormatExecutorUATPromptSection(ResolvedProjectHarnessCommands{}, "", nil, nil, lease.EnvVars())
		require.Contains(t, section, "HARNESS_LEASE_ID="+lease.LeaseID, mode)
		require.Contains(t, section, "HARNESS_LEASE_FILE="+lease.LeaseFilePath, mode)
		require.NotContains(t, section, "hlt_", mode)
		require.NotContains(t, strings.ToLower(section), "token", mode)
		require.Equal(t, mode == store.HarnessAutonomyZeroTouchDevLease, strings.Contains(section, leaseSentence), "%s:\n%s", mode, section)
	}
	require.Empty(t, FormatExecutorUATPromptSection(ResolvedProjectHarnessCommands{}, "", nil, nil, nil))
}

func TestLeaseToken_ProjectCommandsKeepIDAndFileOnly(t *testing.T) {
	ctx := context.Background()
	harnessEnv := []string{"HARNESS_LEASE_TOKEN=hlt_secret", "HARNESS_LEASE_ID=lease-1", "HARNESS_LEASE_FILE=C:/w/lease.json", "AO_TARGET_REVISION=r1"}
	want := harnessEnv[1:]
	plain := newVerificationFixture(t, store.HarnessAutonomyZeroTouchDevLease, nil)
	declared := newVerificationFixture(t, store.HarnessAutonomyZeroTouchDevLease, map[string]string{
		"PROJECT_FLAG": "yes", "HARNESS_LEASE_TOKEN": "forged", "harness_lease_token": "forged too",
	})
	for name, tc := range map[string]struct {
		store   any
		project domain.ProjectID
		want    []string
	}{
		"store without projects": {struct{}{}, plain.project, want},
		"no project":             {plain.store, "", want},
		"unknown project":        {plain.store, "proj-elsewhere", want},
		"project without values": {plain.store, plain.project, want},
		"project with values":    {declared.store, declared.project, append([]string{"PROJECT_FLAG=yes"}, want...)},
	} {
		env, release, err := ProjectVerificationEnv(ctx, tc.store, tc.project, harnessEnv)
		require.NoError(t, err, name)
		release()
		require.Equal(t, tc.want, env, name)
	}
	require.Equal(t, "HARNESS_LEASE_TOKEN=hlt_secret", harnessEnv[0], "the caller's own list must stay as it is")
}

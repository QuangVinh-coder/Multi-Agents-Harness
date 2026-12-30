package harnessloop

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/secretredact"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

func readLeasePayload(t *testing.T, lease *ActiveWorkspaceLease) HarnessLeasePayload {
	t.Helper()
	data, err := os.ReadFile(lease.LeaseFilePath)
	require.NoError(t, err)
	var payload HarnessLeasePayload
	require.NoError(t, json.Unmarshal(data, &payload))
	return payload
}

// policyStore overrides the stored autonomy mode, which SQLite itself only
// accepts when it is known.
type policyStore struct {
	*store.Store
	autonomy string
}

func (s policyStore) GetHarnessProjectPolicy(ctx context.Context, id domain.ProjectID) (store.HarnessProjectPolicy, error) {
	pol, err := s.Store.GetHarnessProjectPolicy(ctx, id)
	pol.AutonomyMode = s.autonomy
	return pol, err
}

func TestWorkspaceLease_ManualGrantsStaysManual(t *testing.T) {
	ctx := context.Background()
	f := newVerificationFixture(t, store.HarnessAutonomyManualGrants, nil)
	for _, tc := range []struct{ name, policy, request string }{
		{"chosen in policy", store.HarnessAutonomyManualGrants, ""},
		{"chosen in request", store.HarnessAutonomyZeroTouchDevLease, " manual_grants "},
		{"empty", "", ""},
		{"unknown policy", "FULL_SEND", ""},
		{"unknown request", store.HarnessAutonomyZeroTouchDevLease, "FULL_SEND"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			mgr := &WorkspaceLeaseManager{Store: policyStore{f.store, tc.policy}}
			lease, err := mgr.Acquire(ctx, AcquireWorkspaceLeaseRequest{
				ProjectID: f.project, SessionID: f.session, RunID: "run-manual", WorkspaceRoot: f.dir,
				WorkspaceMode: store.HarnessWorkspaceModeInPlaceBranchLease, AutonomyMode: tc.request,
				RenewInterval: 20 * time.Millisecond,
			})
			require.NoError(t, err)
			defer func() { _ = lease.Release(ctx) }()

			require.Equal(t, store.HarnessAutonomyManualGrants, lease.AutonomyMode)
			require.Equal(t, store.HarnessAutonomyManualGrants, readLeasePayload(t, lease).AutonomyMode)
			require.Equal(t, []string{HarnessLeaseEnvID + "=" + lease.LeaseID, HarnessLeaseEnvFile + "=" + lease.LeaseFilePath}, lease.EnvVars())
			_, err = VerifyHarnessLeaseFile(lease.LeaseFilePath, lease.RawToken, time.Now().UTC())
			require.ErrorIs(t, err, ErrInvalidHarnessLease)

			// Renewal rewrites the signed file and must keep the mode.
			time.Sleep(120 * time.Millisecond)
			require.Equal(t, store.HarnessAutonomyManualGrants, readLeasePayload(t, lease).AutonomyMode)
		})
	}
}

func TestWorkspaceLease_ZeroTouchStillVerifiesAndMasksToken(t *testing.T) {
	ctx := context.Background()
	f := newVerificationFixture(t, store.HarnessAutonomyZeroTouchDevLease, nil)
	mgr := &WorkspaceLeaseManager{Store: f.store}
	lease, err := mgr.Acquire(ctx, AcquireWorkspaceLeaseRequest{
		ProjectID: f.project, SessionID: f.session, RunID: "run-zero", WorkspaceRoot: f.dir,
	})
	require.NoError(t, err)
	defer func() { _ = lease.Release(ctx) }()

	require.Contains(t, lease.EnvVars(), HarnessLeaseEnvToken+"="+lease.RawToken)
	verified, err := VerifyHarnessLeaseFile(lease.LeaseFilePath, lease.RawToken, time.Now().UTC())
	require.NoError(t, err)
	require.Equal(t, store.HarnessAutonomyZeroTouchDevLease, verified.AutonomyMode)

	encoded := base64.StdEncoding.EncodeToString([]byte("lease:" + lease.RawToken))
	require.NotContains(t, secretredact.String(encoded), encoded[12:])
	require.NoError(t, lease.Release(ctx))
	require.NotContains(t, secretredact.String(encoded), encoded[12:], "output that arrives after release must stay masked")
}

func TestCoordinator_ManualLeaseHeldByCallerIsNotAcquiredAgain(t *testing.T) {
	ctx := context.Background()
	f := newVerificationFixture(t, store.HarnessAutonomyManualGrants, nil)
	mgr := &WorkspaceLeaseManager{Store: f.store}
	lease, err := mgr.Acquire(ctx, AcquireWorkspaceLeaseRequest{
		ProjectID: f.project, SessionID: f.session, RunID: "run-parent", WorkspaceRoot: f.dir,
	})
	require.NoError(t, err)
	defer func() { _ = lease.Release(ctx) }()

	coord := &Coordinator{
		Store: f.store, LeaseManager: mgr,
		RunLintFn: func(context.Context, string, string, string, time.Duration, func(int)) (LintTestResult, error) {
			return LintTestResult{Passed: true}, nil
		},
		DefaultAutoQAFn: func(context.Context, QARequest) (QAResult, error) {
			return QAResult{Status: store.HarnessRoundStatusPass, Summary: "ok"}, nil
		},
	}
	// The short timeout turns waiting for the caller's own lock into a failure.
	snap, err := f.trigger(coord, TriggerReviewInput{LeaseEnvVars: lease.EnvVars(), Timeout: 2 * time.Second})
	require.NoError(t, err)
	require.Equal(t, store.HarnessReviewStatusQAPass, snap.State.ReviewStatus)
	require.False(t, strings.Contains(strings.Join(lease.EnvVars(), "\n"), "hlt_"))
	require.FileExists(t, lease.LeaseFilePath, "the nested run must leave the caller's lease in place")
}

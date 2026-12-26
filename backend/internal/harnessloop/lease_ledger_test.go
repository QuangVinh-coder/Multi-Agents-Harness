package harnessloop

import (
	"context"
	"errors"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/packs"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/sqlitetest"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

func leaseIn(t *testing.T, st WorkspaceLeaseStore, project domain.ProjectID, session domain.SessionID, dir, run string) *ActiveWorkspaceLease {
	t.Helper()
	lease, err := (&WorkspaceLeaseManager{Store: st}).Acquire(context.Background(), AcquireWorkspaceLeaseRequest{
		ProjectID: project, SessionID: session, RunID: run, WorkspaceRoot: dir,
		WorkspaceMode: store.HarnessWorkspaceModeInPlaceBranchLease, AutonomyMode: store.HarnessAutonomyZeroTouchDevLease, WaitTimeout: 10 * time.Second,
	})
	require.NoError(t, err)
	return lease
}

func TestLeaseLedger_FindsTheLeaseATurnBeganUnder(t *testing.T) {
	f := newVerificationFixture(t, store.HarnessAutonomyZeroTouchDevLease, nil)
	tick := func() time.Time {
		time.Sleep(3 * time.Millisecond)
		now := time.Now()
		time.Sleep(3 * time.Millisecond)
		return now
	}
	before := tick()
	first := leaseIn(t, f.store, f.project, f.session, f.dir, "run-1")
	underFirst := tick()
	at := LeaseForTurn(f.project, f.session, underFirst)
	require.Equal(t, LeaseForTurnLive, at.State)
	require.Equal(t, first.RawToken, at.Token)

	require.NoError(t, first.Release(context.Background()))
	between := tick()
	second := leaseIn(t, f.store, f.project, f.session, f.dir, "run-2")
	defer func() { _ = second.Release(context.Background()) }()
	underSecond := tick()
	for name, tc := range map[string]struct {
		at    time.Time
		state LeaseForTurnState
		token string
	}{
		"before every lease":     {before, LeaseForTurnNone, ""},
		"under the ended lease":  {underFirst, LeaseForTurnEnded, ""},
		"between the two leases": {between, LeaseForTurnNone, ""},
		"under the live lease":   {underSecond, LeaseForTurnLive, second.RawToken},
	} {
		got := LeaseForTurn(f.project, f.session, tc.at)
		require.Equal(t, tc.state, got.State, name)
		require.Equal(t, tc.token, got.Token, name)
	}
	require.Equal(t, LeaseForTurnNone, LeaseForTurn("proj-elsewhere", f.session, underSecond).State, "another project")
	require.Equal(t, LeaseForTurnNone, LeaseForTurn(f.project, "someone-else", underSecond).State, "another session")
}

func TestLeaseLedger_AFailedAcquireLeavesNothing(t *testing.T) {
	f := newVerificationFixture(t, store.HarnessAutonomyZeroTouchDevLease, nil)
	runGit(t, f.dir, "checkout", "-b", "main")
	_, err := (&WorkspaceLeaseManager{Store: f.store}).Acquire(context.Background(), AcquireWorkspaceLeaseRequest{
		ProjectID: f.project, SessionID: "never-leased", RunID: "run-x", WorkspaceRoot: f.dir,
	})
	require.Error(t, err)
	require.Equal(t, LeaseForTurnNone, LeaseForTurn(f.project, "never-leased", time.Now()).State)
}

// TestStopBatchRun_EndsTheLeaseForToolsAtOnce stops a run whose AI turn goes on.
func TestStopBatchRun_EndsTheLeaseForToolsAtOnce(t *testing.T) {
	ctx := context.Background()
	st := sqlitetest.MustOpen(t)
	dir := initV2TestRepo(t, "dev", map[string]string{"README.md": "stop\n"})
	project := domain.ProjectID("proj-stop-lease")
	now := time.Now().UTC().Truncate(time.Second)
	require.NoError(t, st.UpsertProject(ctx, domain.ProjectRecord{ID: string(project), Path: dir, RegisteredAt: now}))
	session, err := st.CreateSession(ctx, domain.SessionRecord{
		ProjectID: project, Kind: domain.KindWorker, Harness: domain.HarnessCodex, CreatedAt: now, UpdatedAt: now,
		Activity: domain.Activity{State: domain.ActivityIdle, LastActivityAt: now}, Metadata: domain.SessionMetadata{Branch: "dev", WorkspacePath: dir},
	})
	require.NoError(t, err)
	_, err = st.UpsertHarnessProjectPolicy(ctx, store.UpsertHarnessProjectPolicyInput{
		ProjectID: project, PackID: packs.PackIDGeneric, WorkspaceMode: store.HarnessWorkspaceModeInPlaceBranchLease, AutonomyMode: store.HarnessAutonomyZeroTouchDevLease,
	})
	require.NoError(t, err)

	entered, release := make(chan *ActiveWorkspaceLease, 1), make(chan struct{})
	orch := &StudioDAGOrchestrator{Store: st}
	var turnsAfterStop atomic.Int32
	_, err = orch.StartUnifiedRun(ctx, UnifiedRunRequest{
		ProjectID: project, BatchID: "batch-stop-lease", PackID: packs.PackIDGeneric,
		Preset: store.HarnessUnifiedPresetStandard, RunMode: store.HarnessUnifiedRunModeUnattended, WorkspaceRoot: dir,
		FourPolarRoles: &store.HarnessFourPolarRoles{
			Executor:       store.HarnessRoleEndpoint{Provider: "codex", Model: "gpt-6.2-sol"},
			QAVerifier:     store.HarnessRoleEndpoint{Provider: "agy", Model: "gemini-4-carbon-high"},
			BlackBoxHacker: store.HarnessRoleEndpoint{Provider: "claude-code", Model: "claude-opus-5-6"},
			CTO:            store.HarnessRoleEndpoint{Provider: "claude-code", Model: "claude-opus-4-6"},
		},
		InitialNodes: []store.UpsertHarnessProductionDAGNodeInput{{
			ID: "stop-lease-n1", PhaseNo: 3, GuildID: "07", Title: "In flight", TaskPrompt: "Work", AllowedFilesScope: "src/**", SessionID: session.ID,
		}},
		SpecQAFn: func(_ context.Context, inv SpecQAInvocation) (SpecQAOutput, error) {
			return SpecQAOutput{ContractID: "qc-stop-lease", NormalizedBrief: inv.Brief}, nil
		},
		SpecialistExecFn: func(_ context.Context, inv SpecialistTurnInvocation) (SpecialistTurnOutput, error) {
			if turnsAfterStop.Add(1) > 1 {
				return SpecialistTurnOutput{}, errors.New("a second turn after the stop")
			}
			entered <- inv.Lease
			<-release
			return SpecialistTurnOutput{}, errors.New("the stopped turn ended")
		},
	})
	require.NoError(t, err)
	lease := <-entered
	time.Sleep(3 * time.Millisecond)
	began := time.Now()
	require.Equal(t, session.ID, lease.SessionID)
	require.Equal(t, LeaseForTurnLive, LeaseForTurn(project, session.ID, began).State, "before the stop")

	state, err := orch.StopBatchRun(ctx, project, "batch-stop-lease")
	require.NoError(t, err)
	require.Equal(t, store.HarnessUnifiedStatusStopping, state.Status)
	got := LeaseForTurn(project, session.ID, began)
	require.Equal(t, LeaseForTurnEnded, got.State, "the turn still runs, but its run is over")
	require.Empty(t, got.Token)
	time.Sleep(3 * time.Millisecond)
	require.Equal(t, LeaseForTurnNone, LeaseForTurn(project, session.ID, time.Now()).State, "a turn that begins after the stop")
	require.FileExists(t, filepath.FromSlash(lease.LeaseFilePath), "the workspace stays locked until the turn is really over")
	held, err := st.ListAllActiveHarnessResourceLeases(ctx)
	require.NoError(t, err)
	require.NotEmpty(t, held, "the workspace stays locked until the turn is really over")

	close(release)
	final, err := orch.WaitUnifiedRun(ctx, "batch-stop-lease")
	require.NoError(t, err)
	require.Contains(t, []string{store.HarnessUnifiedStatusStopped, store.HarnessUnifiedStatusFailed}, final.Status)
	require.Equal(t, LeaseForTurnEnded, LeaseForTurn(project, session.ID, began).State, "and after the release")
}

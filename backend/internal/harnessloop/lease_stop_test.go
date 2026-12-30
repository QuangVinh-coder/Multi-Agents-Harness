package harnessloop

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/packs"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/sqlitetest"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// sharedSession is one worker session that several quick runs want at the same
// time. Its AI is a function: a turn reports its batch and waits for release.
// The project is new each time, because the ledger is one for the whole process.
type sharedSession struct {
	t       *testing.T
	st      *store.Store
	orch    *StudioDAGOrchestrator
	project domain.ProjectID
	session domain.SessionID
	turns   chan string
	release chan struct{}
}

func newSharedSession(t *testing.T) *sharedSession {
	t.Helper()
	ctx := context.Background()
	s := &sharedSession{t: t, st: sqlitetest.MustOpen(t), project: domain.ProjectID("proj-" + uuid.NewString()[:8]), turns: make(chan string, 8), release: make(chan struct{})}
	dir := initV2TestRepo(t, "dev", map[string]string{"src/a.txt": "a\n"})
	require.NoError(t, s.st.UpsertProject(ctx, domain.ProjectRecord{ID: string(s.project), Path: dir, RegisteredAt: time.Now().UTC()}))
	require.NoError(t, s.st.SetProjectHarnessCommands(ctx, s.project, "echo lint", "echo test"))
	_, err := s.st.UpsertHarnessProjectPolicy(ctx, store.UpsertHarnessProjectPolicyInput{
		ProjectID: s.project, PackID: packs.PackIDGeneric, WorkspaceMode: store.HarnessWorkspaceModeInPlaceBranchLease, AutonomyMode: store.HarnessAutonomyZeroTouchDevLease,
	})
	require.NoError(t, err)
	base, _, err := ComputeWorktreeRevision(ctx, dir)
	require.NoError(t, err)
	s.session = createV2SessionWithGrant(t, s.st, s.project, "Shared", "dev", dir, "src/**", base, false).ID
	coord := &Coordinator{
		Store: s.st,
		RunLintFn: func(context.Context, string, string, string, time.Duration, func(int)) (LintTestResult, error) {
			return LintTestResult{Passed: true}, nil
		},
		DefaultAutoQAFn: func(context.Context, QARequest) (QAResult, error) {
			return QAResult{Status: store.HarnessRoundStatusPass, Summary: "pass"}, nil
		},
	}
	s.orch, err = coord.NewStudioDAGOrchestrator()
	require.NoError(t, err)
	return s
}

func (s *sharedSession) start(batch string, turn func() error) {
	s.t.Helper()
	_, err := s.orch.StartUnifiedRun(context.Background(), UnifiedRunRequest{
		ProjectID: s.project, BatchID: batch, PackID: packs.PackIDGeneric, Preset: store.HarnessUnifiedPresetQuick,
		RunMode: store.HarnessUnifiedRunModeUnattended, SessionIDs: []domain.SessionID{s.session},
		InitialExecFn: func(context.Context, InitialExecRequest) error { return turn() },
	})
	require.NoError(s.t, err)
}

// liveTurn starts batch, whose turn goes on until release, and returns when the turn began.
func (s *sharedSession) liveTurn(batch string) time.Time {
	s.t.Helper()
	s.start(batch, func() error {
		s.turns <- batch
		<-s.release
		return errors.New("the turn ended")
	})
	select {
	case got := <-s.turns:
		require.Equal(s.t, batch, got)
	case <-time.After(30 * time.Second):
		s.t.Fatalf("no turn of %s", batch)
	}
	time.Sleep(3 * time.Millisecond)
	began := time.Now()
	require.Equal(s.t, LeaseForTurnLive, LeaseForTurn(s.project, s.session, began).State, "before any stop")
	return began
}

func (s *sharedSession) stop(batch string) {
	s.t.Helper()
	_, err := s.orch.StopBatchRun(context.Background(), s.project, batch)
	require.NoError(s.t, err)
}

func (s *sharedSession) wait(batch string) {
	s.t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	_, err := s.orch.WaitUnifiedRun(ctx, batch)
	require.NoError(s.t, err)
}

func (s *sharedSession) requireLive(began time.Time, why string) {
	s.t.Helper()
	got := LeaseForTurn(s.project, s.session, began)
	require.Equal(s.t, LeaseForTurnLive, got.State, why)
	require.NotEmpty(s.t, got.Token, why)
}

// TestStopBatchRun_EndsTheLeaseOfItsOwnQuickRun: a quick run gets its lease in TriggerReview.
func TestStopBatchRun_EndsTheLeaseOfItsOwnQuickRun(t *testing.T) {
	s := newSharedSession(t)
	began := s.liveTurn("run-a")
	s.stop("run-a")
	got := LeaseForTurn(s.project, s.session, began)
	require.Equal(t, LeaseForTurnEnded, got.State)
	require.Empty(t, got.Token)
	close(s.release)
	s.wait("run-a")
}

func TestStopBatchRun_LeavesTheLeaseOfTheRunItWaitsFor(t *testing.T) {
	s := newSharedSession(t)
	ctx := context.Background()
	began := s.liveTurn("run-a")
	late := make(chan TurnLease, 8)
	s.start("run-b", func() error {
		time.Sleep(3 * time.Millisecond)
		late <- LeaseForTurn(s.project, s.session, time.Now())
		return errors.New("run-b had a turn")
	})
	require.Eventually(t, func() bool {
		traces, err := s.st.ListHarnessBatchTraces(ctx, store.ListHarnessBatchTracesFilter{ProjectID: s.project, BatchID: "run-b"})
		for _, trace := range traces {
			if trace.StepKind == TraceStepNodeStart {
				return err == nil
			}
		}
		return false
	}, 30*time.Second, 20*time.Millisecond, "run-b reaches the session")
	time.Sleep(500 * time.Millisecond) // more than one try for the workspace
	waiting, found, err := s.orch.runner().GetUnifiedRunState(ctx, s.project, "run-b")
	require.NoError(t, err)
	require.True(t, found)
	require.Equal(t, store.HarnessUnifiedStatusRunning, waiting.Status, "run-b waits for the workspace")

	s.stop("run-b")
	s.requireLive(began, "run-a still runs; only run-b was stopped")
	s.stop("run-a")
	require.Equal(t, LeaseForTurnEnded, LeaseForTurn(s.project, s.session, began).State, "its own stop still counts")
	require.Empty(t, late, "run-b waited all the time")
	close(s.release)
	s.wait("run-a")
	s.wait("run-b")
	require.NotEmpty(t, late, "the stopped run still gets the workspace and starts a turn")
	require.Empty(t, (<-late).Token, "but no token")
}

func TestStopBatchRun_OfAFinishedRunLeavesTheLiveOne(t *testing.T) {
	s := newSharedSession(t)
	s.start("run-old", func() error { return errors.New("run-old could not do it") })
	s.wait("run-old")
	began := s.liveTurn("run-a")
	s.stop("run-old")
	s.requireLive(began, "run-a runs; run-old was over long ago")
	close(s.release)
	s.wait("run-a")
	require.Equal(t, LeaseForTurnEnded, LeaseForTurn(s.project, s.session, began).State, "after its own release")
}

// TestLeaseLedger_ALeaseThatComesAfterTheStop: a stopped run was waiting for the
// workspace. A later run under the same batch id is a new one.
func TestLeaseLedger_ALeaseThatComesAfterTheStop(t *testing.T) {
	f := newVerificationFixture(t, store.HarnessAutonomyZeroTouchDevLease, nil)
	acquire := func(run string) (state LeaseForTurnState, token string) {
		lease, err := (&WorkspaceLeaseManager{Store: f.store}).Acquire(context.Background(), AcquireWorkspaceLeaseRequest{
			ProjectID: f.project, SessionID: f.session, RunID: run, BatchID: "batch-late", WorkspaceRoot: f.dir,
			WorkspaceMode: store.HarnessWorkspaceModeInPlaceBranchLease, AutonomyMode: store.HarnessAutonomyZeroTouchDevLease,
		})
		require.NoError(t, err)
		defer func() { require.NoError(t, lease.Release(context.Background())) }()
		time.Sleep(3 * time.Millisecond)
		got := LeaseForTurn(f.project, f.session, time.Now())
		return got.State, got.Token
	}
	over := make(chan struct{})
	workspaceLeases.stopBatch(f.project, "batch-late", over)
	state, token := acquire("run-late")
	require.NotEqual(t, LeaseForTurnLive, state)
	require.Empty(t, token)
	close(over)
	state, token = acquire("run-again")
	require.Equal(t, LeaseForTurnLive, state)
	require.NotEmpty(t, token)
}

// TestStopBatchRun_EndsTheLeaseOfPhase4UAT: the lease of the real-app check has no DAG node.
func TestStopBatchRun_EndsTheLeaseOfPhase4UAT(t *testing.T) {
	s := newSharedSession(t)
	ctx := context.Background()
	policy, err := s.st.GetHarnessProjectPolicy(ctx, s.project)
	require.NoError(t, err)
	project, found, err := s.st.GetProject(ctx, string(s.project))
	require.NoError(t, err)
	require.True(t, found)
	var before, after LeaseForTurnState
	_, _, _, err = s.orch.RunPhase4IntegratedUAT(ctx, StudioDAGRunRequest{
		ProjectID: s.project, BatchID: "run-uat", RootSessionID: s.session, WorkspaceRoot: project.Path,
		IntegratedUATFn: func(context.Context, IntegratedUATInvocation) (IntegratedUATOutput, error) {
			time.Sleep(3 * time.Millisecond)
			began := time.Now()
			before = LeaseForTurn(s.project, s.session, began).State
			workspaceLeases.stopBatch(s.project, "run-uat", nil)
			after = LeaseForTurn(s.project, s.session, began).State
			return IntegratedUATOutput{}, errors.New("stopped")
		},
	}, policy, store.HarnessQualityContract{}, "")
	require.ErrorContains(t, err, "stopped")
	require.Equal(t, LeaseForTurnLive, before)
	require.Equal(t, LeaseForTurnEnded, after)
}

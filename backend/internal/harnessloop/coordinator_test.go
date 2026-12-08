package harnessloop

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/aoagents/agent-orchestrator/backend/internal/cdc"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/sqlitetest"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

func seedCoordinatorSession(t *testing.T, s *store.Store, worktreeDir string) domain.SessionID {
	t.Helper()
	ctx := context.Background()
	projectID := domain.ProjectID("proj-harness")
	require.NoError(t, s.UpsertProject(ctx, domain.ProjectRecord{
		ID:           string(projectID),
		Path:         worktreeDir,
		RegisteredAt: time.Now().UTC().Truncate(time.Second),
	}))
	sessID := domain.SessionID("sess-" + time.Now().UTC().Format("150405.000000000"))
	created, err := s.CreateSession(ctx, domain.SessionRecord{
		ID:        sessID,
		ProjectID: projectID,
		Kind:      domain.KindWorker,
		Harness:   domain.HarnessCodex,
		CreatedAt: time.Now().UTC().Truncate(time.Second),
		UpdatedAt: time.Now().UTC().Truncate(time.Second),
		Metadata: domain.SessionMetadata{
			WorkspacePath: worktreeDir,
		},
	})
	require.NoError(t, err)
	return created.ID
}

func initTestWorktree(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	runGit(t, dir, "init")
	runGit(t, dir, "config", "user.email", "harness@example.com")
	runGit(t, dir, "config", "user.name", "Harness Test")
	require.NoError(t, os.WriteFile(filepath.Join(dir, "app.txt"), []byte("v1\n"), 0o644))
	runGit(t, dir, "add", "app.txt")
	runGit(t, dir, "commit", "-m", "initial")
	return dir
}

func TestCoordinator_FullWorktreeLoop_QAFindingFixAndPassOnNewSHA(t *testing.T) {
	s := sqlitetest.MustOpen(t)
	ctx := context.Background()
	worktree := initTestWorktree(t)
	sid := seedCoordinatorSession(t, s, worktree)

	bc := cdc.NewBroadcaster()
	var events []cdc.Event
	var mu sync.Mutex
	unsub := bc.Subscribe(func(e cdc.Event) {
		mu.Lock()
		events = append(events, e)
		mu.Unlock()
	})
	defer unsub()

	coord := &Coordinator{
		Store:       s,
		Broadcaster: bc,
		CDCSource:   s,
	}

	// Same provider+model must be rejected by CheckRoleIndependence.
	_, err := coord.TriggerReview(ctx, TriggerReviewInput{
		SessionID:        sid,
		ExecutorProvider: "openai",
		ExecutorModel:    "gpt-5.4",
		ReviewerProvider: "openai",
		ReviewerModel:    "gpt-5.4",
	})
	require.ErrorIs(t, err, store.ErrHarnessRoleSameModel)

	qaCalls := 0
	fixCalls := 0
	var seenRevs []string

	snap, err := coord.TriggerReview(ctx, TriggerReviewInput{
		SessionID:        sid,
		LintCmd:          "echo lint-ok",
		TestCmd:          "echo test-ok",
		Timeout:          5 * time.Second,
		ExecutorProvider: "openai",
		ExecutorModel:    "gpt-5.4",
		ReviewerProvider: "anthropic",
		ReviewerModel:    "claude-sonnet-4-5",
		AutoQAFn: func(ctx context.Context, req QARequest) (QAResult, error) {
			qaCalls++
			seenRevs = append(seenRevs, req.Revision)
			if qaCalls == 1 {
				return QAResult{
					Status:  "QA_FAIL",
					Summary: "Missing edge-case guard",
					Findings: []store.HarnessReviewFinding{
						{
							ID:          "AC-1",
							Severity:    "major",
							Tier:        "TIER_B",
							File:        "app.txt",
							Title:       "Guard missing",
							Description: "app.txt still contains v1",
						},
					},
				}, nil
			}
			return QAResult{
				Status:  "QA_PASS",
				Summary: "Verified on new commit SHA",
			}, nil
		},
		AutoFixFn: func(ctx context.Context, req FixRequest) error {
			fixCalls++
			require.Equal(t, store.HarnessStageQA, req.Stage)
			require.NoError(t, os.WriteFile(filepath.Join(req.WorktreePath, "app.txt"), []byte("v2 fixed\n"), 0o644))
			runGit(t, req.WorktreePath, "add", "app.txt")
			runGit(t, req.WorktreePath, "commit", "-m", "fix QA finding")
			return nil
		},
	})
	require.NoError(t, err)
	require.Equal(t, 2, qaCalls)
	require.Equal(t, 1, fixCalls)
	require.Len(t, seenRevs, 2)
	require.NotEqual(t, seenRevs[0], seenRevs[1], "QA pass must run on the new commit SHA")
	require.Equal(t, seenRevs[1], snap.State.CurrentRevision)
	require.Equal(t, 0, snap.State.QAFailCount)
	require.False(t, snap.State.EscalationLocked)
	require.Len(t, snap.Rounds, 4) // LINT(PASS) -> QA(QA_FAIL) -> LINT(PASS) -> QA(PASS)
	require.Equal(t, store.HarnessRoundStatusPass, snap.Rounds[len(snap.Rounds)-1].Status)

	mu.Lock()
	defer mu.Unlock()
	require.NotEmpty(t, events)
}

func TestCoordinator_ConcurrentTrigger_ErrHarnessRunBusy(t *testing.T) {
	s := sqlitetest.MustOpen(t)
	ctx := context.Background()
	worktree := initTestWorktree(t)
	sid := seedCoordinatorSession(t, s, worktree)

	started := make(chan struct{})
	release := make(chan struct{})

	coord := &Coordinator{
		Store: s,
		RunLintFn: func(ctx context.Context, worktreePath, lintCmd, testCmd string, timeout time.Duration, onStart func(pid int)) (LintTestResult, error) {
			close(started)
			<-release
			return LintTestResult{Passed: true}, nil
		},
	}

	errCh := make(chan error, 1)
	go func() {
		_, err := coord.TriggerReview(ctx, TriggerReviewInput{
			SessionID:        sid,
			LintCmd:          "echo ok",
			ExecutorProvider: "openai",
			ExecutorModel:    "gpt-5.4",
			ReviewerProvider: "anthropic",
			ReviewerModel:    "claude-sonnet-4-5",
			AutoQAFn: func(ctx context.Context, req QARequest) (QAResult, error) {
				return QAResult{Status: "QA_PASS", Summary: "ok"}, nil
			},
		})
		errCh <- err
	}()

	<-started
	_, busyErr := coord.TriggerReview(ctx, TriggerReviewInput{
		SessionID:        sid,
		LintCmd:          "echo ok",
		ExecutorProvider: "openai",
		ExecutorModel:    "gpt-5.4",
		ReviewerProvider: "anthropic",
		ReviewerModel:    "claude-sonnet-4-5",
	})
	require.ErrorIs(t, busyErr, store.ErrHarnessRunBusy)

	close(release)
	require.NoError(t, <-errCh)
}

func TestCoordinator_ReconcileOnStartup_LiveVsStoppedPID(t *testing.T) {
	s := sqlitetest.MustOpen(t)
	ctx := context.Background()
	worktree := initTestWorktree(t)
	sidLive := seedCoordinatorSession(t, s, worktree)
	sidDead := seedCoordinatorSession(t, s, worktree)

	var cmd *exec.Cmd
	if runtime.GOOS == "windows" {
		cmd = exec.Command("powershell", "-NoProfile", "-Command", "Start-Sleep -Seconds 30")
	} else {
		cmd = exec.Command("sleep", "30")
	}
	require.NoError(t, cmd.Start())
	livePID := cmd.Process.Pid
	t.Cleanup(func() {
		_ = KillProcessTree(livePID)
		_ = cmd.Wait()
	})

	_, err := s.AcquireHarnessRun(ctx, store.AcquireHarnessRunInput{
		SessionID: sidLive,
		RunID:     "run-live",
		Stage:     store.HarnessStageLint,
		Revision:  "rev-live",
		PID:       livePID,
	})
	require.NoError(t, err)

	_, err = s.AcquireHarnessRun(ctx, store.AcquireHarnessRunInput{
		SessionID: sidDead,
		RunID:     "run-dead",
		Stage:     store.HarnessStageLint,
		Revision:  "rev-dead",
		PID:       999999,
	})
	require.NoError(t, err)

	coord := &Coordinator{Store: s}
	reconciled, err := coord.ReconcileOnStartup(ctx)
	require.NoError(t, err)
	require.Equal(t, []domain.SessionID{sidDead}, reconciled)

	liveSnap, err := s.GetHarnessReviewSnapshot(ctx, sidLive)
	require.NoError(t, err)
	require.Equal(t, "run-live", liveSnap.State.ActiveRunID)

	deadSnap, err := s.GetHarnessReviewSnapshot(ctx, sidDead)
	require.NoError(t, err)
	require.Empty(t, deadSnap.State.ActiveRunID)
	require.Equal(t, store.HarnessRoundStatusInterrupted, deadSnap.Rounds[0].Status)
}

func TestCoordinator_HangingTestTimeoutKillsProcessTree(t *testing.T) {
	s := sqlitetest.MustOpen(t)
	ctx := context.Background()
	worktree := initTestWorktree(t)
	sid := seedCoordinatorSession(t, s, worktree)

	exe, err := os.Executable()
	require.NoError(t, err)
	childPIDFile := filepath.Join(t.TempDir(), "coord-child.pid")
	t.Setenv("HARNESSLOOP_HELPER_MODE", "parent")
	t.Setenv("HARNESSLOOP_CHILD_PID_FILE", childPIDFile)

	coord := &Coordinator{Store: s}
	timeout := 500 * time.Millisecond
	start := time.Now()
	snap, err := coord.TriggerReview(ctx, TriggerReviewInput{
		SessionID:        sid,
		TestCmd:          exe + " -test.run=TestHelperHangProcess",
		Timeout:          timeout,
		ExecutorProvider: "openai",
		ExecutorModel:    "gpt-5.4",
		ReviewerProvider: "anthropic",
		ReviewerModel:    "claude-sonnet-4-5",
	})
	elapsed := time.Since(start)

	require.NoError(t, err)
	require.Less(t, elapsed, timeout+2*time.Second)
	require.Len(t, snap.Rounds, 1)
	require.Equal(t, store.HarnessRoundStatusLintFail, snap.Rounds[0].Status)
	require.Contains(t, snap.Rounds[0].Summary, "timed out")
}

func TestCoordinator_StaleResultAfterRevisionChange(t *testing.T) {
	s := sqlitetest.MustOpen(t)
	ctx := context.Background()
	worktree := initTestWorktree(t)
	sid := seedCoordinatorSession(t, s, worktree)

	coord := &Coordinator{Store: s}
	snap, err := coord.TriggerReview(ctx, TriggerReviewInput{
		SessionID:        sid,
		LintCmd:          "echo ok",
		ExecutorProvider: "openai",
		ExecutorModel:    "gpt-5.4",
		ReviewerProvider: "anthropic",
		ReviewerModel:    "claude-sonnet-4-5",
	})
	require.NoError(t, err)
	require.NotEmpty(t, snap.State.ActiveRunID)

	_, err = coord.SubmitQA(ctx, SubmitQAInput{
		SessionID:        sid,
		RunID:            snap.State.ActiveRunID,
		ExpectedRevision: "wrong-stale-rev",
		Status:           "QA_PASS",
		Summary:          "stale pass",
	})
	require.ErrorIs(t, err, store.ErrHarnessStaleRun)
}

package harnessloop

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/aoagents/agent-orchestrator/backend/internal/access"
	"github.com/aoagents/agent-orchestrator/backend/internal/adapters/reviewer"
	"github.com/aoagents/agent-orchestrator/backend/internal/cdc"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/processalive"
	"github.com/aoagents/agent-orchestrator/backend/internal/review"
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
	require.NoError(t, s.SetProjectHarnessCommands(ctx, projectID, "echo lint-ok", "echo test-ok"))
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

	seqBefore, err := s.LatestSeq(ctx)
	require.NoError(t, err)

	coord := &Coordinator{
		Store:       s,
		Broadcaster: bc,
		CDCSource:   s,
	}

	// Same provider+model must be rejected by CheckRoleIndependence.
	_, err = coord.TriggerReview(ctx, TriggerReviewInput{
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
	for i := 1; i < len(snap.Rounds); i++ {
		require.Equal(t, snap.Rounds[0].RunID, snap.Rounds[i].RunID, "all stages must share one locked run_id")
	}

	// Coordinator must NOT publish direct synthesized events; committed SQLite change_log is the sole CDC source.
	mu.Lock()
	require.Empty(t, events)
	mu.Unlock()

	clEvents, err := s.EventsAfter(ctx, seqBefore, 50)
	require.NoError(t, err)
	var reviewCDCEvents int
	for _, ev := range clEvents {
		if string(ev.Type) == store.ChangeLogEventHarnessReviewUpdated && ev.SessionID == string(sid) {
			reviewCDCEvents++
		}
	}
	require.GreaterOrEqual(t, reviewCDCEvents, 4)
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

func TestCoordinator_ReconcileOnStartup_VerifiesIdentityAndKillsTree(t *testing.T) {
	s := sqlitetest.MustOpen(t)
	ctx := context.Background()
	sidLive := seedCoordinatorSession(t, s, initTestWorktree(t))
	sidRecycled := seedCoordinatorSession(t, s, initTestWorktree(t))
	sidDead := seedCoordinatorSession(t, s, initTestWorktree(t))

	startSleep := func() (*exec.Cmd, int) {
		var cmd *exec.Cmd
		if runtime.GOOS == "windows" {
			cmd = exec.Command("powershell", "-NoProfile", "-Command", "Start-Sleep -Seconds 30")
		} else {
			cmd = exec.Command("sleep", "30")
		}
		require.NoError(t, cmd.Start())
		return cmd, cmd.Process.Pid
	}

	cmdLive, livePID := startSleep()
	t.Cleanup(func() {
		_ = KillProcessTree(livePID)
		_ = cmdLive.Wait()
	})
	liveStart, ok := processalive.StartTime(livePID)
	require.True(t, ok)

	cmdUnrelated, unrelatedPID := startSleep()
	t.Cleanup(func() {
		_ = KillProcessTree(unrelatedPID)
		_ = cmdUnrelated.Wait()
	})
	staleStart := time.Now().UTC().Add(-2 * time.Hour)

	_, err := s.AcquireHarnessRun(ctx, store.AcquireHarnessRunInput{
		SessionID:    sidLive,
		RunID:        "run-live",
		Stage:        store.HarnessStageLint,
		Revision:     "rev-live",
		PID:          livePID,
		PIDStartedAt: &liveStart,
	})
	require.NoError(t, err)

	_, err = s.AcquireHarnessRun(ctx, store.AcquireHarnessRunInput{
		SessionID:    sidRecycled,
		RunID:        "run-recycled",
		Stage:        store.HarnessStageLint,
		Revision:     "rev-recycled",
		PID:          unrelatedPID,
		PIDStartedAt: &staleStart,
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
	require.ElementsMatch(t, []domain.SessionID{sidLive, sidRecycled, sidDead}, reconciled)

	require.False(t, IsProcessAlive(livePID), "matching orphaned process tree must be killed before unlock")
	require.True(t, IsProcessAlive(unrelatedPID), "recycled PID with mismatched start time must NOT be killed")

	for _, sid := range []domain.SessionID{sidLive, sidRecycled, sidDead} {
		snap, snapErr := s.GetHarnessReviewSnapshot(ctx, sid)
		require.NoError(t, snapErr)
		require.Empty(t, snap.State.ActiveRunID)
		require.Equal(t, store.HarnessRoundStatusInterrupted, snap.Rounds[0].Status)
	}
}

func TestCoordinator_HangingTestTimeoutKillsProcessTree(t *testing.T) {
	s := sqlitetest.MustOpen(t)
	ctx := context.Background()
	worktree := initTestWorktree(t)
	sid := seedCoordinatorSession(t, s, worktree)

	exe, err := os.Executable()
	require.NoError(t, err)
	require.NoError(t, s.SetProjectHarnessCommands(ctx, "proj-harness", "", exe+" -test.run=TestHelperHangProcess"))
	childPIDFile := filepath.Join(t.TempDir(), "coord-child.pid")
	t.Setenv("HARNESSLOOP_HELPER_MODE", "parent")
	t.Setenv("HARNESSLOOP_CHILD_PID_FILE", childPIDFile)

	coord := &Coordinator{Store: s}
	timeout := 500 * time.Millisecond
	start := time.Now()
	snap, err := coord.TriggerReview(ctx, TriggerReviewInput{
		SessionID:        sid,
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

func TestCoordinator_MissingProjectCommandsBlocksWithNeedsYou(t *testing.T) {
	s := sqlitetest.MustOpen(t)
	ctx := context.Background()
	worktree := initTestWorktree(t)
	sid := seedCoordinatorSession(t, s, worktree)
	require.NoError(t, s.SetProjectHarnessCommands(ctx, "proj-harness", "", ""))

	lintRan := false
	coord := &Coordinator{
		Store: s,
		RunLintFn: func(ctx context.Context, worktreePath, lintCmd, testCmd string, timeout time.Duration, onStart func(pid int)) (LintTestResult, error) {
			lintRan = true
			return LintTestResult{Passed: true}, nil
		},
	}
	snap, err := coord.TriggerReview(ctx, TriggerReviewInput{
		SessionID:        sid,
		LintCmd:          "echo spoofed-lint",
		TestCmd:          "echo spoofed-test",
		ExecutorProvider: "openai",
		ExecutorModel:    "gpt-5.4",
		ReviewerProvider: "anthropic",
		ReviewerModel:    "claude-sonnet-4-5",
	})
	require.NoError(t, err)
	require.False(t, lintRan, "arbitrary request LintCmd/TestCmd overrides must never execute")
	require.Equal(t, store.HarnessReviewStatusNeedsYou, snap.State.ReviewStatus)
	require.Contains(t, snap.State.NeedsYouReason, "lintCmd/testCmd")
	require.Equal(t, 0, snap.State.QAFailCount)
}

func TestCoordinator_ReadOnlyAdapterFailClosedToNeedsYou(t *testing.T) {
	s := sqlitetest.MustOpen(t)
	ctx := context.Background()
	worktree := initTestWorktree(t)
	sid := seedCoordinatorSession(t, s, worktree)

	resolver, err := reviewer.NewResolver()
	require.NoError(t, err)
	launcher := review.NewLauncher(resolver, nil, t.TempDir())
	roChecker := launcher.(review.ReadOnlyChecker)

	coord := &Coordinator{
		Store:           s,
		ReadOnlyChecker: roChecker,
	}
	snap, err := coord.TriggerReview(ctx, TriggerReviewInput{
		SessionID:        sid,
		ExecutorProvider: "openai",
		ExecutorModel:    "gpt-5.4",
		ReviewerProvider: "grok",
		ReviewerModel:    "grok-code-fast",
	})
	require.NoError(t, err)
	require.Equal(t, store.HarnessReviewStatusNeedsYou, snap.State.ReviewStatus)
	require.Contains(t, snap.State.NeedsYouReason, "read-only")
	require.Equal(t, 0, snap.State.QAFailCount)
}

func TestCoordinator_AllowedFilesViolation_KeepsDiffAndSetsNeedsYou(t *testing.T) {
	s := sqlitetest.MustOpen(t)
	ctx := context.Background()
	worktree := initTestWorktree(t)
	sid := seedCoordinatorSession(t, s, worktree)

	baseRev := runGit(t, worktree, "rev-parse", "HEAD")
	baseRev = string(filepath.Clean(baseRev))
	_ = baseRev
	headOut, err := runGitCommand(ctx, worktree, "rev-parse", "HEAD")
	require.NoError(t, err)
	baseSHA := string(headOut[:40])

	_, err = s.UpsertHarnessGrant(ctx, store.UpsertHarnessGrantInput{
		SessionID:    sid,
		Scope:        "app.txt",
		Role:         "EXECUTOR",
		Model:        "gpt-5.4",
		OwnerOLID:    "OL-2026-12-08-001",
		Phase:        store.HarnessPhase2,
		BaseRevision: baseSHA,
	})
	require.NoError(t, err)
	_, err = s.ApproveHarnessGrantWithBaseRevision(ctx, sid, "approved", baseSHA)
	require.NoError(t, err)

	// Touch an out-of-scope file (untracked) and an in-scope file.
	require.NoError(t, os.WriteFile(filepath.Join(worktree, "app.txt"), []byte("v2\n"), 0o644))
	outOfScope := filepath.Join(worktree, "secret.txt")
	require.NoError(t, os.WriteFile(outOfScope, []byte("outside scope\n"), 0o644))

	coord := &Coordinator{Store: s}
	snap, err := coord.TriggerReview(ctx, TriggerReviewInput{
		SessionID:        sid,
		ExecutorProvider: "openai",
		ExecutorModel:    "gpt-5.4",
		ReviewerProvider: "anthropic",
		ReviewerModel:    "claude-sonnet-4-5",
	})
	require.NoError(t, err)
	require.Equal(t, store.HarnessReviewStatusNeedsYou, snap.State.ReviewStatus)
	require.Equal(t, []string{"secret.txt"}, snap.State.ViolatingFiles)
	require.Equal(t, 0, snap.State.QAFailCount)
	_, statErr := os.Stat(outOfScope)
	require.NoError(t, statErr, "diff must be kept intact on AllowedFiles violation")
}

func TestCoordinator_ScopedQATokenAndWorktreeStaleWatcher(t *testing.T) {
	s := sqlitetest.MustOpen(t)
	ctx := context.Background()
	worktree := initTestWorktree(t)
	sid := seedCoordinatorSession(t, s, worktree)

	reg, err := access.LoadRegistry(access.TokensPath(t.TempDir()))
	require.NoError(t, err)

	coord := &Coordinator{
		Store:         s,
		Access:        reg,
		WatchDebounce: 30 * time.Millisecond,
	}

	var seenToken string
	snap, err := coord.TriggerReview(ctx, TriggerReviewInput{
		SessionID:        sid,
		ExecutorProvider: "openai",
		ExecutorModel:    "gpt-5.4",
		ReviewerProvider: "anthropic",
		ReviewerModel:    "claude-sonnet-4-5",
		AutoQAFn: func(qaCtx context.Context, req QARequest) (QAResult, error) {
			seenToken = req.AccessToken
			tok, ok := reg.Match(req.AccessToken, time.Now())
			require.True(t, ok, "scoped QA token must be active during QA")
			require.NotNil(t, tok.Grant.Harness)
			require.Equal(t, string(sid), tok.Grant.Harness.SessionID)
			require.Equal(t, req.RunID, tok.Grant.Harness.RunID)
			require.Equal(t, req.Revision, tok.Grant.Harness.Revision)

			// Modify worktree during QA -> watcher must mark STALE and cancel qaCtx.
			require.NoError(t, os.WriteFile(filepath.Join(worktree, "app.txt"), []byte("dirty during qa\n"), 0o644))
			<-qaCtx.Done()
			return QAResult{}, qaCtx.Err()
		},
	})
	require.NoError(t, err)
	require.NotEmpty(t, seenToken)
	_, stillActive := reg.Match(seenToken, time.Now())
	require.False(t, stillActive, "scoped QA token must be revoked after QA completes")
	require.Equal(t, store.HarnessReviewStatusStale, snap.State.ReviewStatus)
	require.Equal(t, 0, snap.State.QAFailCount)
	require.Empty(t, snap.State.ActiveRunID, "STALE during QA_REVIEW must release active_run_id once QA exits")
	require.Equal(t, store.HarnessStageIdle, snap.State.ActiveStage)

	// Re-running after STALE must succeed cleanly without ErrHarnessRunBusy.
	rerunSnap, rerunErr := coord.TriggerReview(ctx, TriggerReviewInput{
		SessionID:        sid,
		ExecutorProvider: "openai",
		ExecutorModel:    "gpt-5.4",
		ReviewerProvider: "anthropic",
		ReviewerModel:    "claude-sonnet-4-5",
		AutoQAFn: func(qaCtx context.Context, req QARequest) (QAResult, error) {
			return QAResult{Status: "QA_PASS", Summary: "clean rerun"}, nil
		},
	})
	require.NoError(t, rerunErr)
	require.Equal(t, store.HarnessReviewStatusQAPass, rerunSnap.State.ReviewStatus)
	require.Empty(t, rerunSnap.State.ActiveRunID)
}

func TestCoordinator_DuplicateTriggerDuringFixCoalescesWithoutNewRunID(t *testing.T) {
	s := sqlitetest.MustOpen(t)
	ctx := context.Background()
	worktree := initTestWorktree(t)
	sid := seedCoordinatorSession(t, s, worktree)

	inFix := make(chan struct{})
	releaseFix := make(chan struct{})

	coord := &Coordinator{Store: s}
	errCh := make(chan error, 1)
	go func() {
		qaAttempt := 0
		_, err := coord.TriggerReview(ctx, TriggerReviewInput{
			SessionID:        sid,
			ExecutorProvider: "openai",
			ExecutorModel:    "gpt-5.4",
			ReviewerProvider: "anthropic",
			ReviewerModel:    "claude-sonnet-4-5",
			AutoQAFn: func(ctx context.Context, req QARequest) (QAResult, error) {
				qaAttempt++
				if qaAttempt == 1 {
					return QAResult{
						Status:  "QA_FAIL",
						Summary: "needs fix",
						Findings: []store.HarnessReviewFinding{
							{ID: "F-1", Severity: "major", Title: "Fix me"},
						},
					}, nil
				}
				return QAResult{Status: "QA_PASS", Summary: "ok"}, nil
			},
			AutoFixFn: func(ctx context.Context, req FixRequest) error {
				close(inFix)
				<-releaseFix
				return nil
			},
		})
		errCh <- err
	}()

	<-inFix
	snapDuringFix, err := s.GetHarnessReviewSnapshot(ctx, sid)
	require.NoError(t, err)
	require.NotEmpty(t, snapDuringFix.State.ActiveRunID)
	require.Equal(t, store.HarnessStageFix, snapDuringFix.State.ActiveStage)

	// Non-coalesced duplicate trigger during EXECUTOR_FIX must be rejected with ErrHarnessRunBusy.
	_, busyErr := coord.TriggerReview(ctx, TriggerReviewInput{
		SessionID:        sid,
		ExecutorProvider: "openai",
		ExecutorModel:    "gpt-5.4",
		ReviewerProvider: "anthropic",
		ReviewerModel:    "claude-sonnet-4-5",
	})
	require.ErrorIs(t, busyErr, store.ErrHarnessRunBusy)

	// Coalesced duplicate trigger during EXECUTOR_FIX must return existing run without opening a new run_id.
	coalescedSnap, coalErr := coord.TriggerReview(ctx, TriggerReviewInput{
		SessionID:         sid,
		CoalesceDuplicate: true,
		ExecutorProvider:  "openai",
		ExecutorModel:     "gpt-5.4",
		ReviewerProvider:  "anthropic",
		ReviewerModel:     "claude-sonnet-4-5",
	})
	require.NoError(t, coalErr)
	require.Equal(t, snapDuringFix.State.ActiveRunID, coalescedSnap.State.ActiveRunID)

	close(releaseFix)
	require.NoError(t, <-errCh)
}

func TestCoordinator_ReconcileOnStartup_KeepsLockWhenPIDZeroNotConfirmedStopped(t *testing.T) {
	s := sqlitetest.MustOpen(t)
	ctx := context.Background()
	worktree := initTestWorktree(t)
	sid := seedCoordinatorSession(t, s, worktree)

	_, err := s.AcquireHarnessRun(ctx, store.AcquireHarnessRunInput{
		SessionID: sid,
		RunID:     "run-qa-handle",
		Stage:     store.HarnessStageQA,
		Revision:  "rev-1",
		PID:       0,
	})
	require.NoError(t, err)

	coord := &Coordinator{
		Store: s,
		ConfirmRunStoppedFn: func(ctx context.Context, state store.HarnessReviewState) (bool, string) {
			require.Equal(t, store.HarnessStageQA, state.ActiveStage)
			require.Equal(t, "run-qa-handle", state.ActiveRunID)
			return false, "QA reviewer handle still running"
		},
	}
	reconciled, err := coord.ReconcileOnStartup(ctx)
	require.NoError(t, err)
	require.Empty(t, reconciled)

	snap, err := s.GetHarnessReviewSnapshot(ctx, sid)
	require.NoError(t, err)
	require.Equal(t, "run-qa-handle", snap.State.ActiveRunID)
	require.Equal(t, store.HarnessStageQA, snap.State.ActiveStage)
	require.Equal(t, "QA reviewer handle still running", snap.State.NeedsYouReason)
}

func TestCoordinator_QAFailToExecutorFix_NoLockGapAndCDCSeq(t *testing.T) {
	s := sqlitetest.MustOpen(t)
	ctx := context.Background()
	worktree := initTestWorktree(t)
	sid := seedCoordinatorSession(t, s, worktree)

	seqBefore, err := s.LatestSeq(ctx)
	require.NoError(t, err)

	coord := &Coordinator{Store: s}

	qaSubmitted := make(chan string, 1)
	releaseQA := make(chan struct{})
	var qaExited atomic.Bool
	var fixCount atomic.Int32
	var qaAttempts atomic.Int32

	doneCh := make(chan error, 1)
	go func() {
		_, runErr := coord.TriggerReview(ctx, TriggerReviewInput{
			SessionID:        sid,
			ExecutorProvider: "openai",
			ExecutorModel:    "gpt-5.4",
			ReviewerProvider: "anthropic",
			ReviewerModel:    "claude-sonnet-4-5",
			AutoQAFn: func(ctx context.Context, req QARequest) (QAResult, error) {
				attempt := qaAttempts.Add(1)
				if attempt == 1 {
					_, subErr := coord.SubmitQA(ctx, SubmitQAInput{
						SessionID:        sid,
						RunID:            req.RunID,
						ExpectedRevision: req.Revision,
						Status:           "QA_FAIL",
						Summary:          "found race gap",
						Findings: []store.HarnessReviewFinding{
							{ID: "F-LOCK-1", Severity: "major", Tier: "TIER_B", Title: "Lock gap"},
						},
					})
					require.NoError(t, subErr)
					qaSubmitted <- req.RunID
					<-releaseQA
					qaExited.Store(true)
					return QAResult{Status: "QA_FAIL", Summary: "found race gap"}, nil
				}
				return QAResult{Status: "QA_PASS", Summary: "fixed"}, nil
			},
			AutoFixFn: func(ctx context.Context, req FixRequest) error {
				require.True(t, qaExited.Load(), "autoFixFn must not start before autoQAFn exits")
				require.Len(t, req.Findings, 1)
				require.Equal(t, "F-LOCK-1", req.Findings[0].ID)
				fixCount.Add(1)
				require.NoError(t, os.WriteFile(filepath.Join(req.WorktreePath, "app.txt"), []byte("v2-locked\n"), 0o644))
				runGit(t, req.WorktreePath, "add", "app.txt")
				runGit(t, req.WorktreePath, "commit", "-m", "fix F-LOCK-1")
				return nil
			},
		})
		doneCh <- runErr
	}()

	lockedRunID := <-qaSubmitted

	// Right after QA_FAIL is submitted and before Reviewer exits:
	// 1. Lock must still be held with active_run_id = lockedRunID and review_status = EXECUTOR_FIX.
	snapAtBoundary, err := s.GetHarnessReviewSnapshot(ctx, sid)
	require.NoError(t, err)
	require.Equal(t, lockedRunID, snapAtBoundary.State.ActiveRunID)
	require.Equal(t, store.HarnessStageFix, snapAtBoundary.State.ActiveStage)
	require.Equal(t, store.HarnessReviewStatusExecutorFix, snapAtBoundary.State.ReviewStatus)
	require.Equal(t, int32(0), fixCount.Load(), "autoFixFn must wait until Reviewer exits")

	// 2. Concurrent second TriggerReview at the QA_FAIL -> EXECUTOR_FIX boundary must fail with ErrHarnessRunBusy.
	_, busyErr := coord.TriggerReview(ctx, TriggerReviewInput{
		SessionID:        sid,
		ExecutorProvider: "openai",
		ExecutorModel:    "gpt-5.4",
		ReviewerProvider: "anthropic",
		ReviewerModel:    "claude-sonnet-4-5",
	})
	require.ErrorIs(t, busyErr, store.ErrHarnessRunBusy)

	close(releaseQA)
	require.NoError(t, <-doneCh)
	require.Equal(t, int32(1), fixCount.Load(), "exactly 1 fix must run")

	// 3. Verify CDC seq events never emit an empty runId at QA_FAIL / EXECUTOR_FIX.
	clEvents, err := s.EventsAfter(ctx, seqBefore, 100)
	require.NoError(t, err)
	sawExecutorFixCDC := false
	for _, ev := range clEvents {
		if string(ev.Type) != store.ChangeLogEventHarnessReviewUpdated || ev.SessionID != string(sid) {
			continue
		}
		var payload map[string]any
		require.NoError(t, json.Unmarshal(ev.Payload, &payload))
		status, _ := payload["reviewStatus"].(string)
		runID, _ := payload["runId"].(string)
		if status == store.HarnessReviewStatusQAFail || status == store.HarnessReviewStatusExecutorFix {
			require.Greater(t, ev.Seq, seqBefore)
			require.Equal(t, lockedRunID, runID, "CDC event at %s must have non-empty runId", status)
			if status == store.HarnessReviewStatusExecutorFix {
				sawExecutorFixCDC = true
			}
		}
	}
	require.True(t, sawExecutorFixCDC, "expected CDC event for EXECUTOR_FIX transition")
}

func TestCoordinator_SubmitQA_PassVerifiesWorktreeRevision(t *testing.T) {
	t.Run("missing worktree blocks QA_PASS and marks NEEDS_YOU", func(t *testing.T) {
		s := sqlitetest.MustOpen(t)
		ctx := context.Background()
		worktree := initTestWorktree(t)
		sid := seedCoordinatorSession(t, s, worktree)

		coord := &Coordinator{Store: s}
		snap, err := coord.TriggerReview(ctx, TriggerReviewInput{
			SessionID:        sid,
			ExecutorProvider: "openai",
			ExecutorModel:    "gpt-5.4",
			ReviewerProvider: "anthropic",
			ReviewerModel:    "claude-sonnet-4-5",
		})
		require.NoError(t, err)
		require.NoError(t, os.RemoveAll(worktree))

		_, err = coord.SubmitQA(ctx, SubmitQAInput{
			SessionID:        sid,
			RunID:            snap.State.ActiveRunID,
			ExpectedRevision: snap.State.CurrentRevision,
			Status:           "QA_PASS",
			Summary:          "should be blocked",
		})
		require.Error(t, err)

		after, snapErr := s.GetHarnessReviewSnapshot(ctx, sid)
		require.NoError(t, snapErr)
		require.Equal(t, store.HarnessReviewStatusNeedsYou, after.State.ReviewStatus)
		require.NotEqual(t, store.HarnessReviewStatusQAPass, after.State.ReviewStatus)
	})

	t.Run("drifted worktree blocks QA_PASS and marks STALE", func(t *testing.T) {
		s := sqlitetest.MustOpen(t)
		ctx := context.Background()
		worktree := initTestWorktree(t)
		sid := seedCoordinatorSession(t, s, worktree)

		coord := &Coordinator{Store: s}
		snap, err := coord.TriggerReview(ctx, TriggerReviewInput{
			SessionID:        sid,
			ExecutorProvider: "openai",
			ExecutorModel:    "gpt-5.4",
			ReviewerProvider: "anthropic",
			ReviewerModel:    "claude-sonnet-4-5",
		})
		require.NoError(t, err)

		require.NoError(t, os.WriteFile(filepath.Join(worktree, "app.txt"), []byte("drifted\n"), 0o644))
		_, err = coord.SubmitQA(ctx, SubmitQAInput{
			SessionID:        sid,
			RunID:            snap.State.ActiveRunID,
			ExpectedRevision: snap.State.CurrentRevision,
			Status:           "QA_PASS",
			Summary:          "should be stale",
		})
		require.ErrorIs(t, err, store.ErrHarnessStaleRun)

		after, snapErr := s.GetHarnessReviewSnapshot(ctx, sid)
		require.NoError(t, snapErr)
		require.Equal(t, store.HarnessReviewStatusStale, after.State.ReviewStatus)
		require.Empty(t, after.State.ActiveRunID)
	})
}

func TestCoordinator_RapidConcurrentQASubmit_FailBoundaryIdempotentAndFixesOnce(t *testing.T) {
	s := sqlitetest.MustOpen(t)
	ctx := context.Background()
	worktree := initTestWorktree(t)
	sid := seedCoordinatorSession(t, s, worktree)

	coord := &Coordinator{Store: s}
	var fixCount atomic.Int32
	var qaAttempts atomic.Int32

	snap, err := coord.TriggerReview(ctx, TriggerReviewInput{
		SessionID:        sid,
		ExecutorProvider: "openai",
		ExecutorModel:    "gpt-5.4",
		ReviewerProvider: "anthropic",
		ReviewerModel:    "claude-sonnet-4-5",
		AutoQAFn: func(ctx context.Context, req QARequest) (QAResult, error) {
			attempt := qaAttempts.Add(1)
			if attempt == 1 {
				require.NotEmpty(t, req.QARoundID)
				findings := []store.HarnessReviewFinding{
					{ID: "F-RACE-1", Severity: "major", Tier: "TIER_B", Title: "Missing guard"},
				}
				start := make(chan struct{})
				var wg sync.WaitGroup
				errs := make([]error, 2)
				for i := 0; i < 2; i++ {
					wg.Add(1)
					go func(idx int) {
						defer wg.Done()
						<-start
						_, errs[idx] = coord.SubmitQA(ctx, SubmitQAInput{
							SessionID:        sid,
							RunID:            req.RunID,
							QARoundID:        req.QARoundID,
							ExpectedRevision: req.Revision,
							Status:           "QA_FAIL",
							Summary:          "missing guard",
							Findings:         findings,
						})
					}(i)
				}
				close(start)
				wg.Wait()
				require.NoError(t, errs[0])
				require.NoError(t, errs[1])

				midSnap, snapErr := s.GetHarnessReviewSnapshot(ctx, sid)
				require.NoError(t, snapErr)
				require.Equal(t, 1, midSnap.State.QAFailCount, "two rapid identical QA_FAIL submits must keep qa_fail_count == 1")
				require.False(t, midSnap.State.EscalationLocked)
				require.Equal(t, store.HarnessStageFix, midSnap.State.ActiveStage)

				return QAResult{Status: "QA_FAIL", Summary: "missing guard", Findings: findings}, nil
			}
			return QAResult{Status: "QA_PASS", Summary: "fixed"}, nil
		},
		AutoFixFn: func(ctx context.Context, req FixRequest) error {
			fixCount.Add(1)
			require.NoError(t, os.WriteFile(filepath.Join(req.WorktreePath, "app.txt"), []byte("v2-raced\n"), 0o644))
			runGit(t, req.WorktreePath, "add", "app.txt")
			runGit(t, req.WorktreePath, "commit", "-m", "fix F-RACE-1")
			return nil
		},
	})
	require.NoError(t, err)
	require.Equal(t, store.HarnessReviewStatusQAPass, snap.State.ReviewStatus)
	require.Equal(t, int32(1), fixCount.Load(), "Executor auto-fix must run only once")
}

func TestCoordinator_DelayedReviewerCleanup_KeepsLockBusyUntilCleanupFinishes(t *testing.T) {
	s := sqlitetest.MustOpen(t)
	ctx := context.Background()
	worktree := initTestWorktree(t)
	sid := seedCoordinatorSession(t, s, worktree)

	cleanupStarted := make(chan struct{})
	releaseCleanup := make(chan struct{})
	var cleanupOnce sync.Once
	var cleanupCalls atomic.Int32

	coord := &Coordinator{
		Store:         s,
		WatchDebounce: 50 * time.Millisecond,
	}

	doneCh := make(chan error, 1)
	go func() {
		_, err := coord.TriggerReview(ctx, TriggerReviewInput{
			SessionID:        sid,
			ExecutorProvider: "openai",
			ExecutorModel:    "gpt-5.4",
			ReviewerProvider: "anthropic",
			ReviewerModel:    "claude-sonnet-4-5",
			AutoQAFn: func(qaCtx context.Context, req QARequest) (QAResult, error) {
				require.NotEmpty(t, req.QARoundID)
				require.NoError(t, os.WriteFile(filepath.Join(worktree, "app.txt"), []byte("dirty during delayed cleanup\n"), 0o644))
				<-qaCtx.Done()
				return QAResult{}, qaCtx.Err()
			},
			CleanupReviewerFn: func(ctx context.Context, req QARequest) error {
				cleanupCalls.Add(1)
				require.NotEmpty(t, req.RunID)
				cleanupOnce.Do(func() { close(cleanupStarted) })
				<-releaseCleanup
				return nil
			},
		})
		doneCh <- err
	}()

	<-cleanupStarted

	snapDuringCleanup, err := s.GetHarnessReviewSnapshot(ctx, sid)
	require.NoError(t, err)
	require.Equal(t, store.HarnessReviewStatusStale, snapDuringCleanup.State.ReviewStatus)
	require.NotEmpty(t, snapDuringCleanup.State.ActiveRunID, "lock must stay held while Reviewer cleanup is in progress")

	_, busyErr := coord.TriggerReview(ctx, TriggerReviewInput{
		SessionID:        sid,
		ExecutorProvider: "openai",
		ExecutorModel:    "gpt-5.4",
		ReviewerProvider: "anthropic",
		ReviewerModel:    "claude-sonnet-4-5",
	})
	require.ErrorIs(t, busyErr, store.ErrHarnessRunBusy)

	close(releaseCleanup)
	require.NoError(t, <-doneCh)
	require.Equal(t, int32(1), cleanupCalls.Load())

	snapAfterCleanup, err := s.GetHarnessReviewSnapshot(ctx, sid)
	require.NoError(t, err)
	require.Empty(t, snapAfterCleanup.State.ActiveRunID, "lock must be released after Reviewer cleanup completes")

	rerunSnap, rerunErr := coord.TriggerReview(ctx, TriggerReviewInput{
		SessionID:        sid,
		ExecutorProvider: "openai",
		ExecutorModel:    "gpt-5.4",
		ReviewerProvider: "anthropic",
		ReviewerModel:    "claude-sonnet-4-5",
		AutoQAFn: func(ctx context.Context, req QARequest) (QAResult, error) {
			return QAResult{Status: "QA_PASS", Summary: "clean after cleanup"}, nil
		},
	})
	require.NoError(t, rerunErr)
	require.Equal(t, store.HarnessReviewStatusQAPass, rerunSnap.State.ReviewStatus)
}

func TestCoordinator_LateQARound1VerdictDuringQARound2_DoesNotStaleOrUnlock(t *testing.T) {
	ctx := context.Background()
	s := sqlitetest.MustOpen(t)
	worktree := initTestWorktree(t)
	sid := seedCoordinatorSession(t, s, worktree)

	var qa1Req, qa2Req QARequest
	var qaCalls atomic.Int32
	var cleanupCalls atomic.Int32
	qa2Started := make(chan struct{})
	releaseQA2 := make(chan struct{})

	coord := &Coordinator{
		Store: s,
		CleanupReviewerFn: func(ctx context.Context, req QARequest) error {
			cleanupCalls.Add(1)
			return nil
		},
	}

	doneCh := make(chan struct {
		snap store.HarnessReviewSnapshot
		err  error
	}, 1)
	go func() {
		snap, trigErr := coord.TriggerReview(ctx, TriggerReviewInput{
			SessionID:        sid,
			ExecutorProvider: "openai",
			ExecutorModel:    "gpt-5.4",
			ReviewerProvider: "anthropic",
			ReviewerModel:    "claude-sonnet-4-5",
			AutoQAFn: func(qaCtx context.Context, req QARequest) (QAResult, error) {
				n := qaCalls.Add(1)
				if n == 1 {
					qa1Req = req
					return QAResult{
						Status:  store.HarnessRoundStatusQAFail,
						Summary: "qa1 found bug",
						Findings: []store.HarnessReviewFinding{
							{ID: "AC-1", Severity: "HIGH", File: "app.txt", Title: "bug"},
						},
					}, nil
				}
				qa2Req = req
				close(qa2Started)
				<-releaseQA2
				return QAResult{
					Status:  store.HarnessRoundStatusPass,
					Summary: "qa2 pass",
				}, nil
			},
			AutoFixFn: func(fixCtx context.Context, req FixRequest) error {
				return os.WriteFile(filepath.Join(worktree, "app.txt"), []byte("fixed by executor for qa2\n"), 0o644)
			},
		})
		doneCh <- struct {
			snap store.HarnessReviewSnapshot
			err  error
		}{snap: snap, err: trigErr}
	}()

	<-qa2Started
	require.NotEmpty(t, qa1Req.QARoundID)
	require.NotEmpty(t, qa2Req.QARoundID)
	require.Equal(t, qa1Req.RunID, qa2Req.RunID)
	require.NotEqual(t, qa1Req.QARoundID, qa2Req.QARoundID)
	require.NotEqual(t, qa1Req.Revision, qa2Req.Revision)

	// Capture QA 2 state before late QA 1 verdicts arrive.
	snapBeforeLate, err := s.GetHarnessReviewSnapshot(ctx, sid)
	require.NoError(t, err)
	require.Equal(t, qa2Req.RunID, snapBeforeLate.State.ActiveRunID)
	require.Equal(t, qa2Req.QARoundID, snapBeforeLate.State.ActiveQARoundID)
	require.Equal(t, qa2Req.Revision, snapBeforeLate.State.CurrentRevision)
	require.Equal(t, store.HarnessReviewStatusQAReview, snapBeforeLate.State.ReviewStatus)
	qaFailBefore := snapBeforeLate.State.QAFailCount

	// Send late QA 1 verdicts while QA 2 is running.
	_, lateFailErr := coord.SubmitQA(ctx, SubmitQAInput{
		SessionID:        sid,
		RunID:            qa1Req.RunID,
		QARoundID:        qa1Req.QARoundID,
		ExpectedRevision: qa1Req.Revision,
		Status:           store.HarnessRoundStatusQAFail,
		Summary:          "late qa1 fail",
		Findings: []store.HarnessReviewFinding{
			{ID: "AC-1", Severity: "HIGH", File: "app.txt", Title: "bug"},
		},
	})
	require.ErrorIs(t, lateFailErr, store.ErrHarnessStaleRun)

	_, latePassErr := coord.SubmitQA(ctx, SubmitQAInput{
		SessionID:        sid,
		RunID:            qa1Req.RunID,
		QARoundID:        qa1Req.QARoundID,
		ExpectedRevision: qa1Req.Revision,
		Status:           store.HarnessRoundStatusPass,
		Summary:          "late qa1 pass",
	})
	require.ErrorIs(t, latePassErr, store.ErrHarnessStaleRun)

	// Old verdict must NOT clean up Reviewer, release lock, mutate counters, or mark QA 2 STALE.
	require.Equal(t, int32(0), cleanupCalls.Load())
	snapDuringQA2, err := s.GetHarnessReviewSnapshot(ctx, sid)
	require.NoError(t, err)
	require.Equal(t, qa2Req.RunID, snapDuringQA2.State.ActiveRunID)
	require.Equal(t, qa2Req.QARoundID, snapDuringQA2.State.ActiveQARoundID)
	require.Equal(t, qa2Req.Revision, snapDuringQA2.State.CurrentRevision)
	require.Equal(t, store.HarnessReviewStatusQAReview, snapDuringQA2.State.ReviewStatus)
	require.Equal(t, qaFailBefore, snapDuringQA2.State.QAFailCount)

	// QA 2 must still hold its lock and reach QA_PASS.
	close(releaseQA2)
	res := <-doneCh
	require.NoError(t, res.err)
	require.Equal(t, store.HarnessReviewStatusQAPass, res.snap.State.ReviewStatus)
	require.Empty(t, res.snap.State.ActiveRunID)
	require.Equal(t, qa2Req.Revision, res.snap.State.CurrentRevision)
	require.Equal(t, 0, res.snap.State.QAFailCount)
}

func TestCoordinator_DelayedNeedsYouCleanup_RejectsSameRoundQAPassAndKeepsLock(t *testing.T) {
	s := sqlitetest.MustOpen(t)
	ctx := context.Background()
	worktree := initTestWorktree(t)
	sid := seedCoordinatorSession(t, s, worktree)

	cleanupStarted := make(chan struct{})
	releaseCleanup := make(chan struct{})
	var cleanupOnce sync.Once
	var cleanupCalls atomic.Int32
	var qaReqMu sync.Mutex
	var qaReq QARequest

	coord := &Coordinator{
		Store: s,
		CleanupReviewerFn: func(ctx context.Context, req QARequest) error {
			cleanupCalls.Add(1)
			cleanupOnce.Do(func() { close(cleanupStarted) })
			<-releaseCleanup
			return nil
		},
	}

	doneCh := make(chan error, 1)
	go func() {
		_, err := coord.TriggerReview(ctx, TriggerReviewInput{
			SessionID:        sid,
			ExecutorProvider: "openai",
			ExecutorModel:    "gpt-5.4",
			ReviewerProvider: "anthropic",
			ReviewerModel:    "claude-sonnet-4-5",
			AutoQAFn: func(qaCtx context.Context, req QARequest) (QAResult, error) {
				qaReqMu.Lock()
				qaReq = req
				qaReqMu.Unlock()
				_, markErr := s.MarkNeedsYouKeepLockForRound(qaCtx, sid, req.RunID, req.QARoundID, req.Revision, "needs you before verdict", nil)
				require.NoError(t, markErr)
				return QAResult{}, context.Canceled
			},
		})
		doneCh <- err
	}()

	<-cleanupStarted

	qaReqMu.Lock()
	capturedReq := qaReq
	qaReqMu.Unlock()

	snapDuringCleanup, err := s.GetHarnessReviewSnapshot(ctx, sid)
	require.NoError(t, err)
	require.Equal(t, store.HarnessReviewStatusNeedsYou, snapDuringCleanup.State.ReviewStatus)
	require.NotEmpty(t, snapDuringCleanup.State.ActiveRunID, "lock must stay held while Reviewer cleanup is in progress")

	// Re-submit QA_PASS for the same (runID, qaRoundID, revision) while cleanup is waiting.
	_, resubmitErr := coord.SubmitQA(ctx, SubmitQAInput{
		SessionID:        sid,
		RunID:            capturedReq.RunID,
		QARoundID:        capturedReq.QARoundID,
		ExpectedRevision: capturedReq.Revision,
		Status:           store.HarnessRoundStatusPass,
		Summary:          "resubmitted qa pass during needs_you cleanup",
	})
	require.ErrorIs(t, resubmitErr, store.ErrHarnessStaleRun)

	snapAfterResubmit, err := s.GetHarnessReviewSnapshot(ctx, sid)
	require.NoError(t, err)
	require.Equal(t, store.HarnessReviewStatusNeedsYou, snapAfterResubmit.State.ReviewStatus)
	require.NotEmpty(t, snapAfterResubmit.State.ActiveRunID)
	require.NotEqual(t, store.HarnessReviewStatusQAPass, snapAfterResubmit.State.ReviewStatus)

	_, busyErr := coord.TriggerReview(ctx, TriggerReviewInput{
		SessionID:        sid,
		ExecutorProvider: "openai",
		ExecutorModel:    "gpt-5.4",
		ReviewerProvider: "anthropic",
		ReviewerModel:    "claude-sonnet-4-5",
	})
	require.ErrorIs(t, busyErr, store.ErrHarnessRunBusy)

	close(releaseCleanup)
	require.NoError(t, <-doneCh)
	require.Equal(t, int32(1), cleanupCalls.Load())

	snapAfterCleanup, err := s.GetHarnessReviewSnapshot(ctx, sid)
	require.NoError(t, err)
	require.Empty(t, snapAfterCleanup.State.ActiveRunID, "lock must be released after cleanup completes")

	rerunSnap, rerunErr := coord.TriggerReview(ctx, TriggerReviewInput{
		SessionID:        sid,
		ExecutorProvider: "openai",
		ExecutorModel:    "gpt-5.4",
		ReviewerProvider: "anthropic",
		ReviewerModel:    "claude-sonnet-4-5",
		AutoQAFn: func(ctx context.Context, req QARequest) (QAResult, error) {
			return QAResult{Status: store.HarnessRoundStatusPass, Summary: "clean after cleanup"}, nil
		},
	})
	require.NoError(t, rerunErr)
	require.Equal(t, store.HarnessReviewStatusQAPass, rerunSnap.State.ReviewStatus)
}

func TestCoordinator_ReconcileOnStartup_AllowsOtherWorktreeWhileOneWaitsCleanup(t *testing.T) {
	s := sqlitetest.MustOpen(t)
	ctx := context.Background()
	worktreeA := initTestWorktree(t)
	sidA := seedCoordinatorSession(t, s, worktreeA)

	worktreeB := initTestWorktree(t)
	sessB, err := s.CreateSession(ctx, domain.SessionRecord{
		ID:        domain.SessionID("sess-b-reconcile"),
		ProjectID: domain.ProjectID("proj-harness"),
		Kind:      domain.KindWorker,
		Harness:   domain.HarnessCodex,
		CreatedAt: time.Now().UTC().Truncate(time.Second),
		UpdatedAt: time.Now().UTC().Truncate(time.Second),
		Metadata: domain.SessionMetadata{
			WorkspacePath: worktreeB,
		},
	})
	require.NoError(t, err)
	sidB := sessB.ID

	_, err = s.AcquireHarnessRun(ctx, store.AcquireHarnessRunInput{
		SessionID: sidA,
		RunID:     "run-a-interrupted",
		Stage:     store.HarnessStageQA,
		Revision:  "rev-a",
		PID:       0,
	})
	require.NoError(t, err)

	confirmStarted := make(chan struct{})
	releaseConfirm := make(chan struct{})
	var confirmOnce sync.Once
	coordA := &Coordinator{
		Store: s,
		ConfirmRunStoppedFn: func(ctx context.Context, state store.HarnessReviewState) (bool, string) {
			require.Equal(t, sidA, state.SessionID)
			confirmOnce.Do(func() { close(confirmStarted) })
			<-releaseConfirm
			return true, ""
		},
	}

	reconcileDone := make(chan error, 1)
	go func() {
		_, recErr := coordA.ReconcileOnStartup(ctx)
		reconcileDone <- recErr
	}()

	<-confirmStarted

	coordB := &Coordinator{Store: s}
	snapB, err := coordB.TriggerReview(ctx, TriggerReviewInput{
		SessionID:        sidB,
		ExecutorProvider: "openai",
		ExecutorModel:    "gpt-5.4",
		ReviewerProvider: "anthropic",
		ReviewerModel:    "claude-sonnet-4-5",
		AutoQAFn: func(ctx context.Context, req QARequest) (QAResult, error) {
			return QAResult{Status: store.HarnessRoundStatusPass, Summary: "task B ready"}, nil
		},
	})
	require.NoError(t, err)
	require.Equal(t, store.HarnessReviewStatusQAPass, snapB.State.ReviewStatus)
	require.Empty(t, snapB.State.ActiveRunID)

	close(releaseConfirm)
	require.NoError(t, <-reconcileDone)
}

func TestCoordinator_ReconcileCapturedRuns_OnlyRecoversPreAPISnapshotAndKeepsNewTaskB(t *testing.T) {
	s := sqlitetest.MustOpen(t)
	ctx := context.Background()
	worktreeA := initTestWorktree(t)
	sidA := seedCoordinatorSession(t, s, worktreeA)

	worktreeB := initTestWorktree(t)
	sessB, err := s.CreateSession(ctx, domain.SessionRecord{
		ID:        domain.SessionID("sess-b-post-api"),
		ProjectID: domain.ProjectID("proj-harness"),
		Kind:      domain.KindWorker,
		Harness:   domain.HarnessCodex,
		CreatedAt: time.Now().UTC().Truncate(time.Second),
		UpdatedAt: time.Now().UTC().Truncate(time.Second),
		Metadata: domain.SessionMetadata{
			WorkspacePath: worktreeB,
		},
	})
	require.NoError(t, err)
	sidB := sessB.ID
	_, err = s.UpsertHarnessGrant(ctx, store.UpsertHarnessGrantInput{
		SessionID: sidB,
		Scope:     "app.txt",
		Role:      "EXECUTOR",
		Model:     "gpt-5.4",
		OwnerOLID: "OL-2026-12-08-001",
		Phase:     store.HarnessPhase2,
	})
	require.NoError(t, err)
	_, err = s.ApproveHarnessGrant(ctx, sidB, "approved")
	require.NoError(t, err)

	// Task A exists before restart / before API opens.
	_, err = s.AcquireHarnessRun(ctx, store.AcquireHarnessRunInput{
		SessionID: sidA,
		RunID:     "run-a-pre-api",
		Stage:     store.HarnessStageQA,
		Revision:  "rev-a",
		PID:       0,
	})
	require.NoError(t, err)

	var checkedSessions []domain.SessionID
	coord := &Coordinator{
		Store: s,
		ConfirmRunStoppedFn: func(ctx context.Context, state store.HarnessReviewState) (bool, string) {
			checkedSessions = append(checkedSessions, state.SessionID)
			return true, ""
		},
	}

	preBootRuns, err := coord.CaptureStartupRuns(ctx)
	require.NoError(t, err)
	require.Len(t, preBootRuns, 1)
	require.Equal(t, sidA, preBootRuns[0].SessionID)

	// Task B is accepted AFTER API opens and BEFORE reconcile begins.
	taskBInQA := make(chan string, 1)
	releaseTaskB := make(chan struct{})
	taskBDone := make(chan struct {
		snap store.HarnessReviewSnapshot
		err  error
	}, 1)
	go func() {
		snapB, errB := coord.TriggerReview(ctx, TriggerReviewInput{
			SessionID:        sidB,
			ExecutorProvider: "openai",
			ExecutorModel:    "gpt-5.4",
			ReviewerProvider: "anthropic",
			ReviewerModel:    "claude-sonnet-4-5",
			AutoQAFn: func(ctx context.Context, req QARequest) (QAResult, error) {
				taskBInQA <- req.RunID
				<-releaseTaskB
				return QAResult{Status: store.HarnessRoundStatusPass, Summary: "task B clean"}, nil
			},
		})
		taskBDone <- struct {
			snap store.HarnessReviewSnapshot
			err  error
		}{snap: snapB, err: errB}
	}()

	taskBRunID := <-taskBInQA

	// Reconcile only pre-API runs while Task B is actively running.
	reconciled, err := coord.ReconcileCapturedRuns(ctx, preBootRuns)
	require.NoError(t, err)
	require.Equal(t, []domain.SessionID{sidA}, reconciled)
	require.Equal(t, []domain.SessionID{sidA}, checkedSessions)

	snapA, err := s.GetHarnessReviewSnapshot(ctx, sidA)
	require.NoError(t, err)
	require.Empty(t, snapA.State.ActiveRunID)

	snapBDuring, err := s.GetHarnessReviewSnapshot(ctx, sidB)
	require.NoError(t, err)
	require.Equal(t, taskBRunID, snapBDuring.State.ActiveRunID, "Task B accepted after API open must keep its lock")

	close(releaseTaskB)
	resB := <-taskBDone
	require.NoError(t, resB.err)
	require.Equal(t, store.HarnessReviewStatusQAPass, resB.snap.State.ReviewStatus)
	require.Empty(t, resB.snap.State.ActiveRunID)
}

func TestCoordinator_VerifyQARealApp_RecordsRoundAndRevisionAndSkipsQAFail(t *testing.T) {
	s := sqlitetest.MustOpen(t)
	ctx := context.Background()
	worktree := initTestWorktree(t)
	sid := seedCoordinatorSession(t, s, worktree)

	var verifyCalls atomic.Int32
	var shouldFail atomic.Bool
	coord := &Coordinator{
		Store: s,
		RunLintFn: func(ctx context.Context, worktreePath, lintCmd, testCmd string, timeout time.Duration, onStart func(pid int)) (LintTestResult, error) {
			return LintTestResult{Passed: true}, nil
		},
		DefaultVerifyQARealAppFn: func(ctx context.Context, req QARequest, res QAResult) error {
			verifyCalls.Add(1)
			if shouldFail.Load() {
				return errors.New("real-app check failed")
			}
			return nil
		},
	}

	// 1. TriggerReview records (qaRoundID, revision) once; SubmitQA inside TriggerReview must not run it twice.
	snap, err := coord.TriggerReview(ctx, TriggerReviewInput{
		SessionID:        sid,
		ExecutorProvider: "openai",
		ExecutorModel:    "gpt-5.4",
		ReviewerProvider: "anthropic",
		ReviewerModel:    "claude-sonnet-4-5",
		AutoQAFn: func(ctx context.Context, req QARequest) (QAResult, error) {
			return QAResult{Status: store.HarnessRoundStatusPass, Summary: "qa ok"}, nil
		},
	})
	require.NoError(t, err)
	require.Equal(t, store.HarnessReviewStatusQAPass, snap.State.ReviewStatus)
	require.Equal(t, int32(1), verifyCalls.Load(), "VerifyQARealAppFn must run once per (qaRoundID, revision)")

	// 2. QA_FAIL via SubmitQA must NOT be blocked by DefaultVerifyQARealAppFn.
	shouldFail.Store(true)
	rev, _, err := ComputeWorktreeRevision(ctx, worktree)
	require.NoError(t, err)
	roundFail, err := s.AcquireHarnessRun(ctx, store.AcquireHarnessRunInput{
		SessionID: sid, RunID: "run-qa-fail-1", Stage: store.HarnessStageQA, Revision: rev,
		LintCmd: "echo lint", TestCmd: "echo test",
		ExecutorProvider: "openai", ExecutorModel: "gpt-5.4",
		ReviewerProvider: "anthropic", ReviewerModel: "claude-sonnet-4-5",
	})
	require.NoError(t, err)
	snapFail, err := coord.SubmitQA(ctx, SubmitQAInput{
		SessionID: sid, RunID: "run-qa-fail-1", QARoundID: roundFail.ID, ExpectedRevision: rev,
		Status: store.HarnessRoundStatusQAFail, Summary: "found bug",
	})
	require.NoError(t, err)
	require.Equal(t, store.HarnessReviewStatusQAFail, snapFail.State.ReviewStatus)
	require.Equal(t, int32(1), verifyCalls.Load(), "QA_FAIL must not invoke DefaultVerifyQARealAppFn")

	// 3. QA_PASS via SubmitQA on a new round MUST run DefaultVerifyQARealAppFn and block QA_PASS on failure.
	roundPassFail, err := s.AcquireHarnessRun(ctx, store.AcquireHarnessRunInput{
		SessionID: sid, RunID: "run-qa-pass-fail-1", Stage: store.HarnessStageQA, Revision: rev,
		LintCmd: "echo lint", TestCmd: "echo test",
		ExecutorProvider: "openai", ExecutorModel: "gpt-5.4",
		ReviewerProvider: "anthropic", ReviewerModel: "claude-sonnet-4-5",
	})
	require.NoError(t, err)
	_, err = coord.SubmitQA(ctx, SubmitQAInput{
		SessionID: sid, RunID: "run-qa-pass-fail-1", QARoundID: roundPassFail.ID, ExpectedRevision: rev,
		Status: store.HarnessRoundStatusPass, Summary: "model claims pass",
	})
	require.ErrorContains(t, err, "real-app check failed")
	require.Equal(t, int32(2), verifyCalls.Load())
	snapBlocked, err := s.GetHarnessReviewSnapshot(ctx, sid)
	require.NoError(t, err)
	require.Equal(t, store.HarnessReviewStatusNeedsYou, snapBlocked.State.ReviewStatus)
}

func TestCoordinator_InitialExecFailure_KeepsLockWhileExecutorAliveAndResumesOnceAfterStopped(t *testing.T) {
	s := sqlitetest.MustOpen(t)
	ctx := context.Background()
	dir := initTestWorktree(t)
	sid := seedCoordinatorSession(t, s, dir)
	baseRev, _, revErr := ComputeWorktreeRevision(ctx, dir)
	require.NoError(t, revErr)

	var (
		execAlive atomic.Bool
		initCalls atomic.Int32
	)
	execAlive.Store(true)

	coord := &Coordinator{
		Store: s,
		ConfirmRunStoppedFn: func(ctx context.Context, state store.HarnessReviewState) (bool, string) {
			if execAlive.Load() {
				return false, "initial executor turn is still active"
			}
			return true, ""
		},
		RunLintFn: func(ctx context.Context, worktreePath, lintCmd, testCmd string, timeout time.Duration, onStart func(pid int)) (LintTestResult, error) {
			return LintTestResult{Passed: true, Output: "ok"}, nil
		},
		DefaultAutoQAFn: func(ctx context.Context, req QARequest) (QAResult, error) {
			return QAResult{Status: store.HarnessRoundStatusPass, Summary: "clean"}, nil
		},
	}

	// 1. InitialExec fails while the underlying Executor process/turn is still alive.
	failSnap, err := coord.TriggerReview(ctx, TriggerReviewInput{
		SessionID:          sid,
		ExecutorProvider:   "openai",
		ExecutorModel:      "gpt-5.4",
		ReviewerProvider:   "anthropic",
		ReviewerModel:      "claude-sonnet-4-5",
		RequireInitialExec: true,
		InitialExecFn: func(ctx context.Context, req InitialExecRequest) error {
			require.NotEmpty(t, req.RunID)
			snapDuring, gErr := s.GetHarnessReviewSnapshot(ctx, sid)
			require.NoError(t, gErr)
			require.Equal(t, store.HarnessStageInit, snapDuring.State.ActiveStage)
			require.Equal(t, store.HarnessReviewStatusInitialExec, snapDuring.State.ReviewStatus)
			return errors.New("initial exec timed out while turn still running")
		},
	})
	require.NoError(t, err)
	require.NotEmpty(t, failSnap.State.ActiveRunID, "lock must stay held while old InitialExec is alive")
	require.Equal(t, store.HarnessStageInit, failSnap.State.ActiveStage)
	require.Equal(t, store.HarnessReviewStatusNeedsYou, failSnap.State.ReviewStatus)
	require.False(t, failSnap.State.InitialExecDone)

	// 2. New turn and startup reconcile must both refuse to unlock while Executor is alive.
	_, busyErr := coord.TriggerReview(ctx, TriggerReviewInput{
		SessionID:          sid,
		ExecutorProvider:   "openai",
		ExecutorModel:      "gpt-5.4",
		ReviewerProvider:   "anthropic",
		ReviewerModel:      "claude-sonnet-4-5",
		RequireInitialExec: true,
		InitialExecFn: func(ctx context.Context, req InitialExecRequest) error {
			initCalls.Add(1)
			return nil
		},
	})
	require.ErrorIs(t, busyErr, store.ErrHarnessRunBusy)
	require.Equal(t, int32(0), initCalls.Load())

	reconciledWhileAlive, recErr := coord.ReconcileOnStartup(ctx)
	require.NoError(t, recErr)
	require.Empty(t, reconciledWhileAlive)

	// 3. Once Executor stops, reconcile releases the lock and resume runs InitialExec ONCE.
	execAlive.Store(false)
	reconciledAfterStop, recErr := coord.ReconcileOnStartup(ctx)
	require.NoError(t, recErr)
	require.Equal(t, []domain.SessionID{sid}, reconciledAfterStop)

	resumedSnap, err := coord.TriggerReview(ctx, TriggerReviewInput{
		SessionID:          sid,
		ExecutorProvider:   "openai",
		ExecutorModel:      "gpt-5.4",
		ReviewerProvider:   "anthropic",
		ReviewerModel:      "claude-sonnet-4-5",
		RequireInitialExec: true,
		InitialExecFn: func(ctx context.Context, req InitialExecRequest) error {
			initCalls.Add(1)
			return nil
		},
	})
	require.NoError(t, err)
	require.Equal(t, int32(1), initCalls.Load())
	require.True(t, resumedSnap.State.InitialExecDone)
	require.Equal(t, store.HarnessReviewStatusQAPass, resumedSnap.State.ReviewStatus)
	require.Empty(t, resumedSnap.State.ActiveRunID)

	// 4. Subsequent TriggerReview after InitialExecDone=1 must not re-run InitialExecFn.
	_, err = s.MarkStale(ctx, sid, baseRev, "re-verify without re-running initial exec")
	require.NoError(t, err)
	rerunSnap, err := coord.TriggerReview(ctx, TriggerReviewInput{
		SessionID:          sid,
		ExecutorProvider:   "openai",
		ExecutorModel:      "gpt-5.4",
		ReviewerProvider:   "anthropic",
		ReviewerModel:      "claude-sonnet-4-5",
		RequireInitialExec: true,
		InitialExecFn: func(ctx context.Context, req InitialExecRequest) error {
			initCalls.Add(1)
			return nil
		},
	})
	require.NoError(t, err)
	require.Equal(t, int32(1), initCalls.Load(), "InitialExecFn must not re-run when InitialExecDone=1")
	require.Equal(t, store.HarnessReviewStatusQAPass, rerunSnap.State.ReviewStatus)
}

func TestTriggerReview_PassesLockedExecutorConfigToInitialAndFix(t *testing.T) {
	ctx := context.Background()
	s := sqlitetest.MustOpen(t)
	wt := initTestWorktree(t)
	sid := seedCoordinatorSession(t, s, wt)
	baseRev, _, err := ComputeWorktreeRevision(ctx, wt)
	require.NoError(t, err)

	_, err = s.UpsertRoleConfig(ctx, store.UpsertRoleConfigInput{
		ScopeType: store.HarnessRoleScopeApp,
		Role:      "EXECUTOR",
		Provider:  "codex",
		Model:     "gpt-5.4",
		Effort:    "high",
	})
	require.NoError(t, err)
	_, err = s.UpsertRoleConfig(ctx, store.UpsertRoleConfigInput{
		ScopeType: store.HarnessRoleScopeApp,
		Role:      "TESTER",
		Provider:  "claude-code",
		Model:     "claude-sonnet-4-5",
		Effort:    "medium",
	})
	require.NoError(t, err)
	_, err = s.UpsertHarnessGrant(ctx, store.UpsertHarnessGrantInput{
		SessionID: sid,
		Scope:     "a.txt",
		Role:      "EXECUTOR",
		Model:     "gpt-5.4",
		OwnerOLID: "OL-LOCKED-CFG",
		Phase:     store.HarnessPhase2,
	})
	require.NoError(t, err)
	_, err = s.ApproveHarnessGrantWithBaseRevision(ctx, sid, "approved", baseRev)
	require.NoError(t, err)

	var initReqs []InitialExecRequest
	var fixReqs []FixRequest
	var lintRuns, qaRuns int

	coord := &Coordinator{
		Store: s,
		RunLintFn: func(ctx context.Context, worktreePath, lintCmd, testCmd string, timeout time.Duration, onStart func(pid int)) (LintTestResult, error) {
			lintRuns++
			if lintRuns == 1 {
				return LintTestResult{Passed: false, Output: "lint fail", Digest: "d1"}, nil
			}
			return LintTestResult{Passed: true, Output: "ok"}, nil
		},
	}

	snap, err := coord.TriggerReview(ctx, TriggerReviewInput{
		SessionID:          sid,
		WorktreePath:       wt,
		RequireInitialExec: true,
		InitialExecFn: func(ctx context.Context, req InitialExecRequest) error {
			initReqs = append(initReqs, req)
			require.NoError(t, os.WriteFile(filepath.Join(wt, "a.txt"), []byte("init\n"), 0o644))
			return nil
		},
		AutoFixFn: func(ctx context.Context, req FixRequest) error {
			fixReqs = append(fixReqs, req)
			return nil
		},
		AutoQAFn: func(ctx context.Context, req QARequest) (QAResult, error) {
			qaRuns++
			if qaRuns == 1 {
				return QAResult{
					Status:  store.HarnessRoundStatusQAFail,
					Summary: "needs fix",
					Findings: []store.HarnessReviewFinding{{
						ID:          "F-1",
						Tier:        "TIER_B",
						Title:       "fix bug",
						File:        "a.txt",
						Description: "fix it",
					}},
				}, nil
			}
			return QAResult{Status: store.HarnessRoundStatusPass, Summary: "ok"}, nil
		},
	})
	require.NoError(t, err)
	require.Equal(t, store.HarnessReviewStatusQAPass, snap.State.ReviewStatus)

	require.Len(t, initReqs, 1)
	require.Equal(t, "codex", initReqs[0].ExecutorProvider)
	require.Equal(t, "gpt-5.4", initReqs[0].ExecutorModel)
	require.Equal(t, "high", initReqs[0].ExecutorEffort)

	require.Len(t, fixReqs, 2)
	for i, req := range fixReqs {
		require.Equal(t, "codex", req.ExecutorProvider, "fix request %d provider", i)
		require.Equal(t, "gpt-5.4", req.ExecutorModel, "fix request %d model", i)
		require.Equal(t, "high", req.ExecutorEffort, "fix request %d effort", i)
	}
}

type fakeExecROChecker struct {
	err error
}

func (f fakeExecROChecker) CheckExecutorReadOnly(_ context.Context, _ domain.SessionID, _ string) error {
	return f.err
}

func TestCoordinator_ReadOnlyGrant_UnsupportedExecutorMarksNeedsYouBeforeInitialExec(t *testing.T) {
	s := sqlitetest.MustOpen(t)
	ctx := context.Background()
	wt := initTestWorktree(t)
	sid := seedCoordinatorSession(t, s, wt)
	baseRev, _, err := ComputeWorktreeRevision(ctx, wt)
	require.NoError(t, err)

	_, err = s.UpsertRoleConfig(ctx, store.UpsertRoleConfigInput{
		ScopeType: store.HarnessRoleScopeApp,
		Role:      "EXECUTOR",
		Provider:  "agy",
		Model:     "gemini-4-neon-medium",
	})
	require.NoError(t, err)
	_, err = s.UpsertRoleConfig(ctx, store.UpsertRoleConfigInput{
		ScopeType: store.HarnessRoleScopeApp,
		Role:      "TESTER",
		Provider:  "codex",
		Model:     "gpt-6-luna",
	})
	require.NoError(t, err)
	_, err = s.UpsertHarnessGrant(ctx, store.UpsertHarnessGrantInput{
		SessionID: sid,
		Scope:     "READ_ONLY",
		Role:      "EXECUTOR",
		Model:     "gemini-4-neon-medium",
		OwnerOLID: "OL-2026-12-10-RO1",
		Phase:     store.HarnessPhase2,
	})
	require.NoError(t, err)
	_, err = s.ApproveHarnessGrantWithBaseRevision(ctx, sid, "approved", baseRev)
	require.NoError(t, err)

	initCalled := false
	coord := &Coordinator{
		Store:                   s,
		ExecutorReadOnlyChecker: fakeExecROChecker{err: errors.New(`adapter "agy" cannot enforce read-only mode`)},
		DefaultInitialExecFn: func(ctx context.Context, req InitialExecRequest) error {
			initCalled = true
			return nil
		},
	}

	snap, err := coord.TriggerReview(ctx, TriggerReviewInput{
		SessionID:          sid,
		WorktreePath:       wt,
		RequireInitialExec: true,
	})
	require.NoError(t, err)
	require.False(t, initCalled, "InitialExecFn must NOT run when Executor adapter cannot enforce read-only")
	require.Equal(t, store.HarnessReviewStatusNeedsYou, snap.State.ReviewStatus)
	require.Contains(t, snap.State.NeedsYouReason, "agy")
	require.Empty(t, snap.State.ActiveRunID)
}

func TestCoordinator_ReadOnlyGrant_SubmitQAFailDoesNotEnterExecutorFix(t *testing.T) {
	s := sqlitetest.MustOpen(t)
	ctx := context.Background()
	wt := initTestWorktree(t)
	sid := seedCoordinatorSession(t, s, wt)
	baseRev, _, err := ComputeWorktreeRevision(ctx, wt)
	require.NoError(t, err)

	_, err = s.UpsertRoleConfig(ctx, store.UpsertRoleConfigInput{
		ScopeType: store.HarnessRoleScopeApp,
		Role:      "EXECUTOR",
		Provider:  "codex",
		Model:     "gpt-6.2-sol",
		Effort:    "low",
	})
	require.NoError(t, err)
	_, err = s.UpsertRoleConfig(ctx, store.UpsertRoleConfigInput{
		ScopeType: store.HarnessRoleScopeApp,
		Role:      "TESTER",
		Provider:  "codex",
		Model:     "gpt-6-luna",
		Effort:    "medium",
	})
	require.NoError(t, err)
	_, err = s.UpsertHarnessGrant(ctx, store.UpsertHarnessGrantInput{
		SessionID: sid,
		Scope:     "READ_ONLY",
		Role:      "EXECUTOR",
		Model:     "gpt-6.2-sol",
		OwnerOLID: "OL-2026-12-10-RO2",
		Phase:     store.HarnessPhase2,
	})
	require.NoError(t, err)
	_, err = s.ApproveHarnessGrantWithBaseRevision(ctx, sid, "approved", baseRev)
	require.NoError(t, err)

	autoFixCalled := false
	coord := &Coordinator{
		Store:                   s,
		ExecutorReadOnlyChecker: fakeExecROChecker{err: nil},
		RunLintFn: func(ctx context.Context, worktreePath, lintCmd, testCmd string, timeout time.Duration, onStart func(int)) (LintTestResult, error) {
			return LintTestResult{Passed: true, Output: "ok"}, nil
		},
		DefaultAutoFixFn: func(ctx context.Context, req FixRequest) error {
			autoFixCalled = true
			return nil
		},
	}

	var submitErr error
	snap, err := coord.TriggerReview(ctx, TriggerReviewInput{
		SessionID:    sid,
		WorktreePath: wt,
		AutoQAFn: func(qaCtx context.Context, req QARequest) (QAResult, error) {
			_, submitErr = coord.SubmitQA(qaCtx, SubmitQAInput{
				SessionID:        sid,
				RunID:            req.RunID,
				QARoundID:        req.QARoundID,
				ExpectedRevision: req.Revision,
				Status:           store.HarnessRoundStatusQAFail,
				Summary:          "Reproduced defect on clean worktree",
				Findings: []store.HarnessReviewFinding{{
					ID:          "AC-1",
					Tier:        "TIER_B",
					Title:       "Bad error UI",
					Description: "Shows done on invalid input",
				}},
			})
			return QAResult{
				Status:  store.HarnessRoundStatusQAFail,
				Summary: "Reproduced defect on clean worktree",
			}, nil
		},
	})
	require.NoError(t, err)
	require.NoError(t, submitErr)
	require.False(t, autoFixCalled, "AutoFixFn must remain disabled for READ_ONLY audit")
	require.Equal(t, store.HarnessReviewStatusQAFail, snap.State.ReviewStatus)
	require.Empty(t, snap.State.ActiveRunID)
}

func TestCoordinator_BlockedQAAndReviewerErrorPreserveRetryBudget(t *testing.T) {
	s := sqlitetest.MustOpen(t)
	ctx := context.Background()
	wt := initTestWorktree(t)
	sid := seedCoordinatorSession(t, s, wt)
	coord := &Coordinator{
		Store: s,
		RunLintFn: func(context.Context, string, string, string, time.Duration, func(int)) (LintTestResult, error) {
			return LintTestResult{Passed: true}, nil
		},
	}
	input := TriggerReviewInput{
		SessionID: sid, WorktreePath: wt,
		ExecutorProvider: "codex", ExecutorModel: "executor",
		ReviewerProvider: "codex", ReviewerModel: "reviewer",
		AutoFixFn: func(context.Context, FixRequest) error {
			t.Error("blocked QA must not open an Executor fix turn")
			return nil
		},
		CleanupReviewerFn: func(ctx context.Context, req QARequest) error {
			snap, err := s.GetHarnessReviewSnapshot(ctx, sid)
			require.NoError(t, err)
			require.Equal(t, req.RunID, snap.State.ActiveRunID)
			return nil
		},
	}
	for _, tc := range []struct {
		result QAResult
		err    error
		reason string
	}{
		{result: QAResult{Status: "QA_BLOCKED", Summary: "Owner must supply a staging test account"}, reason: "Owner must supply a staging test account"},
		{err: errors.New("reviewer process exited"), reason: "QA reviewer could not complete: reviewer process exited"},
	} {
		input.AutoQAFn = func(context.Context, QARequest) (QAResult, error) {
			return tc.result, tc.err
		}
		snap, err := coord.TriggerReview(ctx, input)
		require.NoError(t, err)
		require.Equal(t, store.HarnessReviewStatusNeedsYou, snap.State.ReviewStatus)
		require.Equal(t, tc.reason, snap.State.NeedsYouReason)
		require.Zero(t, snap.State.QAFailCount)
		require.False(t, snap.State.EscalationLocked)
		require.Empty(t, snap.State.ActiveRunID)
		require.Equal(t, store.HarnessRoundStatusQABlocked, snap.Rounds[len(snap.Rounds)-1].Status)
	}
	input.AutoQAFn = func(context.Context, QARequest) (QAResult, error) {
		return QAResult{Status: "QA_PASS", Summary: "Verified after the prerequisite was supplied"}, nil
	}
	snap, err := coord.TriggerReview(ctx, input)
	require.NoError(t, err)
	require.Equal(t, store.HarnessReviewStatusQAPass, snap.State.ReviewStatus)
	require.Empty(t, snap.State.NeedsYouReason)
}

func TestCoordinator_OutOfTurnEditDuringLintToQAGap_MarksStaleAndSkipsQA(t *testing.T) {
	s := sqlitetest.MustOpen(t)
	ctx := context.Background()
	wt := initTestWorktree(t)
	sid := seedCoordinatorSession(t, s, wt)

	var qaCalls atomic.Int32
	coord := &Coordinator{
		Store: s,
		RunLintFn: func(ctx context.Context, worktreePath, lintCmd, testCmd string, timeout time.Duration, onStart func(pid int)) (LintTestResult, error) {
			// Simulate an out-of-turn edit during lint before QA acquires its round.
			if err := os.WriteFile(filepath.Join(worktreePath, "app.txt"), []byte("edited-during-lint-gap\n"), 0o644); err != nil {
				return LintTestResult{}, err
			}
			return LintTestResult{Passed: true, Output: "ok"}, nil
		},
	}

	snap, err := coord.TriggerReview(ctx, TriggerReviewInput{
		SessionID:        sid,
		WorktreePath:     wt,
		ExecutorProvider: "openai",
		ExecutorModel:    "gpt-5.4",
		ReviewerProvider: "anthropic",
		ReviewerModel:    "claude-sonnet-4-5",
		AutoQAFn: func(ctx context.Context, req QARequest) (QAResult, error) {
			qaCalls.Add(1)
			return QAResult{Status: store.HarnessRoundStatusPass, Summary: "should not run"}, nil
		},
	})
	require.NoError(t, err)
	require.Equal(t, int32(0), qaCalls.Load(), "QA must NOT run when worktree drifts during lint->QA gap")
	require.Equal(t, store.HarnessReviewStatusStale, snap.State.ReviewStatus)
	require.Contains(t, snap.State.StaleReason, "between lint and QA")
	require.Empty(t, snap.State.ActiveRunID)
	require.Equal(t, 0, snap.State.QAFailCount)
}

func TestCoordinator_OutOfTurnEditAfterExternalSubmitQAPass_MarksStaleBeforeReturning(t *testing.T) {
	s := sqlitetest.MustOpen(t)
	ctx := context.Background()
	wt := initTestWorktree(t)
	sid := seedCoordinatorSession(t, s, wt)

	coord := &Coordinator{
		Store:         s,
		WatchDebounce: 5 * time.Second, // Ensure post-QA_PASS guard catches fast drift even before watcher ticks.
		RunLintFn: func(ctx context.Context, worktreePath, lintCmd, testCmd string, timeout time.Duration, onStart func(pid int)) (LintTestResult, error) {
			return LintTestResult{Passed: true, Output: "ok"}, nil
		},
	}

	snap, err := coord.TriggerReview(ctx, TriggerReviewInput{
		SessionID:        sid,
		WorktreePath:     wt,
		ExecutorProvider: "openai",
		ExecutorModel:    "gpt-5.4",
		ReviewerProvider: "anthropic",
		ReviewerModel:    "claude-sonnet-4-5",
		AutoQAFn: func(ctx context.Context, req QARequest) (QAResult, error) {
			_, subErr := coord.SubmitQA(ctx, SubmitQAInput{
				SessionID:        sid,
				RunID:            req.RunID,
				QARoundID:        req.QARoundID,
				ExpectedRevision: req.Revision,
				Status:           store.HarnessRoundStatusPass,
				Summary:          "qa pass before out-of-turn edit",
			})
			require.NoError(t, subErr)
			// Out-of-turn edit right after external SubmitQA(QA_PASS) before AutoQAFn returns.
			require.NoError(t, os.WriteFile(filepath.Join(wt, "app.txt"), []byte("post-submit-qa-pass-drift\n"), 0o644))
			return QAResult{Status: store.HarnessRoundStatusPass, Summary: "qa pass"}, nil
		},
	})
	require.NoError(t, err)
	require.Equal(t, store.HarnessReviewStatusStale, snap.State.ReviewStatus)
	require.Contains(t, snap.State.StaleReason, "after QA_PASS")
	require.Empty(t, snap.State.ActiveRunID)
}

func TestCoordinator_OutOfTurnEditDuringVerifyQARealApp_MarksStaleAndRejectsReady(t *testing.T) {
	s := sqlitetest.MustOpen(t)
	ctx := context.Background()
	wt := initTestWorktree(t)
	sid := seedCoordinatorSession(t, s, wt)

	rev, _, err := ComputeWorktreeRevision(ctx, wt)
	require.NoError(t, err)
	acq, err := s.AcquireHarnessRun(ctx, store.AcquireHarnessRunInput{
		SessionID: sid, RunID: "run-verify-drift", Stage: store.HarnessStageQA, Revision: rev,
		LintCmd: "echo ok", TestCmd: "echo ok",
		ExecutorProvider: "openai", ExecutorModel: "gpt-5.4",
		ReviewerProvider: "anthropic", ReviewerModel: "claude-sonnet-4-5",
	})
	require.NoError(t, err)

	coord := &Coordinator{
		Store: s,
		DefaultVerifyQARealAppFn: func(ctx context.Context, req QARequest, res QAResult) error {
			return os.WriteFile(filepath.Join(wt, "app.txt"), []byte("edited-during-real-app-verify\n"), 0o644)
		},
	}

	_, subErr := coord.SubmitQA(ctx, SubmitQAInput{
		SessionID: sid, RunID: "run-verify-drift", QARoundID: acq.ID, ExpectedRevision: rev,
		Status: store.HarnessRoundStatusPass, Summary: "qa pass",
	})
	require.ErrorIs(t, subErr, store.ErrHarnessStaleRun)

	snap, err := s.GetHarnessReviewSnapshot(ctx, sid)
	require.NoError(t, err)
	require.Equal(t, store.HarnessReviewStatusStale, snap.State.ReviewStatus)
	require.Empty(t, snap.State.ActiveRunID)
}

func TestVerifyPostQAPassWorktree_RejectsStaleRoundEvenOnSameRevision(t *testing.T) {
	s := sqlitetest.MustOpen(t)
	ctx := context.Background()
	wt := initTestWorktree(t)
	sid := seedCoordinatorSession(t, s, wt)

	rev1, _, err := ComputeWorktreeRevision(ctx, wt)
	require.NoError(t, err)

	// Round 1 reaches QA_PASS on rev1.
	round1, err := s.AcquireHarnessRun(ctx, store.AcquireHarnessRunInput{
		SessionID: sid, RunID: "run-postqa-1", Stage: store.HarnessStageQA, Revision: rev1,
		LintCmd: "echo ok", TestCmd: "echo ok",
	})
	require.NoError(t, err)
	_, err = s.CompleteHarnessRun(ctx, store.CompleteHarnessRunInput{
		SessionID: sid, RunID: "run-postqa-1", QARoundID: round1.ID, ExpectedRevision: rev1,
		Status: store.HarnessRoundStatusPass, Summary: "round 1 pass",
	})
	require.NoError(t, err)
	snap1, err := s.GetHarnessReviewSnapshot(ctx, sid)
	require.NoError(t, err)

	// Round 2 later runs and reaches QA_PASS on the exact same revision rev1.
	round2, err := s.AcquireHarnessRun(ctx, store.AcquireHarnessRunInput{
		SessionID: sid, RunID: "run-postqa-2", Stage: store.HarnessStageQA, Revision: rev1,
		LintCmd: "echo ok", TestCmd: "echo ok",
	})
	require.NoError(t, err)
	_, err = s.CompleteHarnessRun(ctx, store.CompleteHarnessRunInput{
		SessionID: sid, RunID: "run-postqa-2", QARoundID: round2.ID, ExpectedRevision: rev1,
		Status: store.HarnessRoundStatusPass, Summary: "round 2 pass",
	})
	require.NoError(t, err)

	seqBefore, err := s.LatestSeq(ctx)
	require.NoError(t, err)

	// Modify worktree so VerifyWorktreeRevision sees drift relative to rev1.
	require.NoError(t, os.WriteFile(filepath.Join(wt, "app.txt"), []byte("late-drift\n"), 0o644))

	coord := &Coordinator{Store: s}
	got := coord.verifyPostQAPassWorktree(ctx, sid, wt, "run-postqa-1", round1.ID, rev1, snap1)
	require.Equal(t, store.HarnessReviewStatusQAPass, got.State.ReviewStatus)
	require.Equal(t, rev1, got.State.CurrentRevision)
	require.Empty(t, got.State.StaleReason)
	require.Empty(t, got.State.NeedsYouReason)

	// Also simulate unreadable/missing worktree -> MarkNeedsYouIfMatches must return ErrHarnessStaleRun and keep Round 2 QA_PASS intact.
	require.NoError(t, os.RemoveAll(wt))
	gotAfterMissing := coord.verifyPostQAPassWorktree(ctx, sid, wt, "run-postqa-1", round1.ID, rev1, snap1)
	require.Equal(t, store.HarnessReviewStatusQAPass, gotAfterMissing.State.ReviewStatus)
	require.Equal(t, rev1, gotAfterMissing.State.CurrentRevision)
	require.Empty(t, gotAfterMissing.State.NeedsYouReason)

	persisted, err := s.GetHarnessReviewSnapshot(ctx, sid)
	require.NoError(t, err)
	require.Equal(t, store.HarnessReviewStatusQAPass, persisted.State.ReviewStatus)
	require.Equal(t, rev1, persisted.State.CurrentRevision)

	events, err := s.EventsAfter(ctx, seqBefore, 20)
	require.NoError(t, err)
	require.Empty(t, events, "stale post-QA checks from Round 1 must not emit CDC")
}

func TestVerifyPostQAPassWorktree_RejectsLateCheckWhileRound2Active(t *testing.T) {
	s := sqlitetest.MustOpen(t)
	ctx := context.Background()
	wt := initTestWorktree(t)
	sid := seedCoordinatorSession(t, s, wt)

	rev1, _, err := ComputeWorktreeRevision(ctx, wt)
	require.NoError(t, err)

	round1, err := s.AcquireHarnessRun(ctx, store.AcquireHarnessRunInput{
		SessionID: sid, RunID: "run-active-post-1", Stage: store.HarnessStageQA, Revision: rev1,
		LintCmd: "echo ok", TestCmd: "echo ok",
	})
	require.NoError(t, err)
	_, err = s.CompleteHarnessRun(ctx, store.CompleteHarnessRunInput{
		SessionID: sid, RunID: "run-active-post-1", QARoundID: round1.ID, ExpectedRevision: rev1,
		Status: store.HarnessRoundStatusPass, Summary: "round 1 pass",
	})
	require.NoError(t, err)
	snap1, err := s.GetHarnessReviewSnapshot(ctx, sid)
	require.NoError(t, err)

	// Round 2 is actively running on rev1.
	_, err = s.AcquireHarnessRun(ctx, store.AcquireHarnessRunInput{
		SessionID: sid, RunID: "run-active-post-2", Stage: store.HarnessStageQA, Revision: rev1,
		LintCmd: "echo ok", TestCmd: "echo ok",
	})
	require.NoError(t, err)

	seqBefore, err := s.LatestSeq(ctx)
	require.NoError(t, err)

	require.NoError(t, os.WriteFile(filepath.Join(wt, "app.txt"), []byte("drift-during-active-r2\n"), 0o644))

	coord := &Coordinator{Store: s}
	got := coord.verifyPostQAPassWorktree(ctx, sid, wt, "run-active-post-1", round1.ID, rev1, snap1)
	require.Equal(t, "run-active-post-2", got.State.ActiveRunID)
	require.Equal(t, store.HarnessReviewStatusQAReview, got.State.ReviewStatus)
	require.Empty(t, got.State.StaleReason)

	events, err := s.EventsAfter(ctx, seqBefore, 20)
	require.NoError(t, err)
	require.Empty(t, events, "late Round 1 check while Round 2 is active must not emit CDC")
}

func TestCoordinator_AllowedFilesSelfCleanupBeforeNeedsYou(t *testing.T) {
	ctx := context.Background()

	t.Run("recovers_on_single_bounded_cleanup", func(t *testing.T) {
		s := sqlitetest.MustOpen(t)
		wt := initTestWorktree(t)
		sid := seedCoordinatorSession(t, s, wt)
		baseRev, _, err := ComputeWorktreeRevision(ctx, wt)
		require.NoError(t, err)

		_, err = s.UpsertHarnessGrant(ctx, store.UpsertHarnessGrantInput{
			SessionID:    sid,
			Scope:        "app.txt",
			Role:         "EXECUTOR",
			Model:        "gpt-5.4",
			OwnerOLID:    "OL-2026-12-16-001",
			Phase:        store.HarnessPhase2,
			BaseRevision: baseRev,
		})
		require.NoError(t, err)
		_, err = s.ApproveHarnessGrantWithBaseRevision(ctx, sid, "approved", baseRev)
		require.NoError(t, err)

		require.NoError(t, os.WriteFile(filepath.Join(wt, "app.txt"), []byte("valid-change\n"), 0o644))
		require.NoError(t, os.WriteFile(filepath.Join(wt, "outside.txt"), []byte("oops\n"), 0o644))

		var cleanupCalls int
		var gotViolating []string
		coord := &Coordinator{
			Store: s,
			RunLintFn: func(ctx context.Context, worktreePath, lintCmd, testCmd string, timeout time.Duration, onStart func(pid int)) (LintTestResult, error) {
				return LintTestResult{Passed: true}, nil
			},
		}
		snap, err := coord.TriggerReview(ctx, TriggerReviewInput{
			SessionID:        sid,
			ExecutorProvider: "openai",
			ExecutorModel:    "gpt-5.4",
			ReviewerProvider: "anthropic",
			ReviewerModel:    "claude-sonnet-4-5",
			AutoFixFn: func(ctx context.Context, req FixRequest) error {
				cleanupCalls++
				gotViolating = append([]string(nil), req.ViolatingFiles...)
				return os.Remove(filepath.Join(wt, "outside.txt"))
			},
			AutoQAFn: func(ctx context.Context, req QARequest) (QAResult, error) {
				return QAResult{Status: store.HarnessRoundStatusPass, Summary: "qa ok"}, nil
			},
		})
		require.NoError(t, err)
		require.Equal(t, 1, cleanupCalls)
		require.Equal(t, []string{"outside.txt"}, gotViolating)
		require.Equal(t, store.HarnessReviewStatusQAPass, snap.State.ReviewStatus)
	})

	t.Run("escalates_to_needs_you_if_still_violating", func(t *testing.T) {
		s := sqlitetest.MustOpen(t)
		wt := initTestWorktree(t)
		sid := seedCoordinatorSession(t, s, wt)
		baseRev, _, err := ComputeWorktreeRevision(ctx, wt)
		require.NoError(t, err)

		_, err = s.UpsertHarnessGrant(ctx, store.UpsertHarnessGrantInput{
			SessionID:    sid,
			Scope:        "app.txt",
			Role:         "EXECUTOR",
			Model:        "gpt-5.4",
			OwnerOLID:    "OL-2026-12-16-002",
			Phase:        store.HarnessPhase2,
			BaseRevision: baseRev,
		})
		require.NoError(t, err)
		_, err = s.ApproveHarnessGrantWithBaseRevision(ctx, sid, "approved", baseRev)
		require.NoError(t, err)
		require.NoError(t, os.WriteFile(filepath.Join(wt, "outside.txt"), []byte("still-here\n"), 0o644))

		var cleanupCalls int
		coord := &Coordinator{Store: s}
		snap, err := coord.TriggerReview(ctx, TriggerReviewInput{
			SessionID:        sid,
			ExecutorProvider: "openai",
			ExecutorModel:    "gpt-5.4",
			ReviewerProvider: "anthropic",
			ReviewerModel:    "claude-sonnet-4-5",
			AutoFixFn: func(ctx context.Context, req FixRequest) error {
				cleanupCalls++
				return nil // fails to remove outside.txt
			},
		})
		require.NoError(t, err)
		require.Equal(t, 1, cleanupCalls)
		require.Equal(t, store.HarnessReviewStatusNeedsYou, snap.State.ReviewStatus)
		require.Equal(t, []string{"outside.txt"}, snap.State.ViolatingFiles)
	})

	t.Run("preserves_violating_files_when_cleanup_reports_blocked", func(t *testing.T) {
		s := sqlitetest.MustOpen(t)
		wt := initTestWorktree(t)
		sid := seedCoordinatorSession(t, s, wt)
		baseRev, _, err := ComputeWorktreeRevision(ctx, wt)
		require.NoError(t, err)

		_, err = s.UpsertHarnessGrant(ctx, store.UpsertHarnessGrantInput{
			SessionID:    sid,
			Scope:        "app.txt",
			Role:         "EXECUTOR",
			Model:        "gpt-5.4",
			OwnerOLID:    "OL-2026-12-16-002b",
			Phase:        store.HarnessPhase2,
			BaseRevision: baseRev,
		})
		require.NoError(t, err)
		_, err = s.ApproveHarnessGrantWithBaseRevision(ctx, sid, "approved", baseRev)
		require.NoError(t, err)
		require.NoError(t, os.WriteFile(filepath.Join(wt, "outside.txt"), []byte("locked-file\n"), 0o644))

		coord := &Coordinator{Store: s}
		snap, err := coord.TriggerReview(ctx, TriggerReviewInput{
			SessionID:        sid,
			ExecutorProvider: "openai",
			ExecutorModel:    "gpt-5.4",
			ReviewerProvider: "anthropic",
			ReviewerModel:    "claude-sonnet-4-5",
			AutoFixFn: func(ctx context.Context, req FixRequest) error {
				curSnap, snapErr := s.GetHarnessReviewSnapshot(ctx, sid)
				require.NoError(t, snapErr)
				_, markErr := s.MarkNeedsYouKeepLock(ctx, sid, curSnap.State.ActiveRunID, "Cannot revert outside.txt: file locked", nil)
				require.NoError(t, markErr)
				return nil
			},
		})
		require.NoError(t, err)
		require.Equal(t, store.HarnessReviewStatusNeedsYou, snap.State.ReviewStatus)
		require.Equal(t, "Cannot revert outside.txt: file locked", snap.State.NeedsYouReason)
		require.Equal(t, []string{"outside.txt"}, snap.State.ViolatingFiles)
		require.Empty(t, snap.State.ActiveRunID)
	})

	t.Run("read_only_grant_never_runs_cleanup", func(t *testing.T) {
		s := sqlitetest.MustOpen(t)
		wt := initTestWorktree(t)
		sid := seedCoordinatorSession(t, s, wt)
		baseRev, _, err := ComputeWorktreeRevision(ctx, wt)
		require.NoError(t, err)

		_, err = s.UpsertHarnessGrant(ctx, store.UpsertHarnessGrantInput{
			SessionID:    sid,
			Scope:        "READ_ONLY",
			Role:         "EXECUTOR",
			Model:        "gpt-5.4",
			OwnerOLID:    "OL-2026-12-16-003",
			Phase:        store.HarnessPhase2,
			BaseRevision: baseRev,
		})
		require.NoError(t, err)
		_, err = s.ApproveHarnessGrantWithBaseRevision(ctx, sid, "approved", baseRev)
		require.NoError(t, err)
		require.NoError(t, os.WriteFile(filepath.Join(wt, "outside.txt"), []byte("ro-violation\n"), 0o644))

		var cleanupCalls int
		coord := &Coordinator{Store: s}
		snap, err := coord.TriggerReview(ctx, TriggerReviewInput{
			SessionID:        sid,
			ExecutorProvider: "openai",
			ExecutorModel:    "gpt-5.4",
			ReviewerProvider: "anthropic",
			ReviewerModel:    "claude-sonnet-4-5",
			AutoFixFn: func(ctx context.Context, req FixRequest) error {
				cleanupCalls++
				return nil
			},
		})
		require.NoError(t, err)
		require.Equal(t, 0, cleanupCalls)
		require.Equal(t, store.HarnessReviewStatusNeedsYou, snap.State.ReviewStatus)
	})
}

func TestCoordinator_RealAppTestRuntimeFailureRoutesToExecutorFix(t *testing.T) {
	ctx := context.Background()

	t.Run("runtime_failure_routes_to_executor_fix_and_passes_on_retry", func(t *testing.T) {
		s := sqlitetest.MustOpen(t)
		wt := initTestWorktree(t)
		sid := seedCoordinatorSession(t, s, wt)

		var verifyCalls int
		var fixCalls int
		var fixFindings []store.HarnessReviewFinding
		coord := &Coordinator{
			Store: s,
			RunLintFn: func(ctx context.Context, worktreePath, lintCmd, testCmd string, timeout time.Duration, onStart func(pid int)) (LintTestResult, error) {
				return LintTestResult{Passed: true}, nil
			},
			DefaultVerifyQARealAppFn: func(ctx context.Context, req QARequest, res QAResult) error {
				verifyCalls++
				if verifyCalls == 1 {
					return errors.New("daemon real-app test failed: button click timed out")
				}
				return nil
			},
		}
		snap, err := coord.TriggerReview(ctx, TriggerReviewInput{
			SessionID:        sid,
			ExecutorProvider: "openai",
			ExecutorModel:    "gpt-5.4",
			ReviewerProvider: "anthropic",
			ReviewerModel:    "claude-sonnet-4-5",
			AutoFixFn: func(ctx context.Context, req FixRequest) error {
				fixCalls++
				fixFindings = append([]store.HarnessReviewFinding(nil), req.Findings...)
				return os.WriteFile(filepath.Join(wt, "app.txt"), []byte("fixed-real-app\n"), 0o644)
			},
			AutoQAFn: func(ctx context.Context, req QARequest) (QAResult, error) {
				return QAResult{Status: store.HarnessRoundStatusPass, Summary: "qa ok"}, nil
			},
		})
		require.NoError(t, err)
		require.Equal(t, 1, fixCalls)
		require.Equal(t, 2, verifyCalls)
		require.NotEmpty(t, fixFindings)
		require.Equal(t, "REAL_APP_TEST_FAILED", fixFindings[0].ID)
		require.Equal(t, store.HarnessReviewStatusQAPass, snap.State.ReviewStatus)
	})

	t.Run("missing_real_app_test_cmd_stays_needs_you", func(t *testing.T) {
		s := sqlitetest.MustOpen(t)
		wt := initTestWorktree(t)
		sid := seedCoordinatorSession(t, s, wt)

		var fixCalls int
		coord := &Coordinator{
			Store: s,
			RunLintFn: func(ctx context.Context, worktreePath, lintCmd, testCmd string, timeout time.Duration, onStart func(pid int)) (LintTestResult, error) {
				return LintTestResult{Passed: true}, nil
			},
			DefaultVerifyQARealAppFn: func(ctx context.Context, req QARequest, res QAResult) error {
				return fmt.Errorf("%w for daemon real-app verification", ErrMissingRealAppTestCmd)
			},
		}
		snap, err := coord.TriggerReview(ctx, TriggerReviewInput{
			SessionID:        sid,
			ExecutorProvider: "openai",
			ExecutorModel:    "gpt-5.4",
			ReviewerProvider: "anthropic",
			ReviewerModel:    "claude-sonnet-4-5",
			AutoFixFn: func(ctx context.Context, req FixRequest) error {
				fixCalls++
				return nil
			},
			AutoQAFn: func(ctx context.Context, req QARequest) (QAResult, error) {
				return QAResult{Status: store.HarnessRoundStatusPass, Summary: "qa ok"}, nil
			},
		})
		require.NoError(t, err)
		require.Equal(t, 0, fixCalls)
		require.Equal(t, store.HarnessReviewStatusNeedsYou, snap.State.ReviewStatus)
	})
}

func TestSubmitQA_RealAppTestRuntimeFailureRoutesToExecutorFix(t *testing.T) {
	s := sqlitetest.MustOpen(t)
	ctx := context.Background()
	wt := initTestWorktree(t)
	sid := seedCoordinatorSession(t, s, wt)

	var verifyCalls int
	var fixCalls int
	var coord *Coordinator
	coord = &Coordinator{
		Store: s,
		RunLintFn: func(ctx context.Context, worktreePath, lintCmd, testCmd string, timeout time.Duration, onStart func(pid int)) (LintTestResult, error) {
			return LintTestResult{Passed: true}, nil
		},
		DefaultVerifyQARealAppFn: func(ctx context.Context, req QARequest, res QAResult) error {
			verifyCalls++
			if verifyCalls == 1 {
				return errors.New("daemon real-app test failed: exit status 1")
			}
			return nil
		},
	}

	snap, err := coord.TriggerReview(ctx, TriggerReviewInput{
		SessionID:        sid,
		ExecutorProvider: "openai",
		ExecutorModel:    "gpt-5.4",
		ReviewerProvider: "anthropic",
		ReviewerModel:    "claude-sonnet-4-5",
		AutoFixFn: func(ctx context.Context, req FixRequest) error {
			fixCalls++
			return os.WriteFile(filepath.Join(wt, "app.txt"), []byte("fixed-via-submitqa\n"), 0o644)
		},
		AutoQAFn: func(ctx context.Context, req QARequest) (QAResult, error) {
			subSnap, subErr := coord.SubmitQA(ctx, SubmitQAInput{
				SessionID:        req.SessionID,
				RunID:            req.RunID,
				QARoundID:        req.QARoundID,
				ExpectedRevision: req.Revision,
				Status:           store.HarnessRoundStatusPass,
				Summary:          "qa pass",
			})
			require.NoError(t, subErr)
			return QAResult{Status: subSnap.State.ReviewStatus, Summary: "submitted"}, nil
		},
	})
	require.NoError(t, err)
	require.Equal(t, 1, fixCalls)
	require.Equal(t, 2, verifyCalls)
	require.Equal(t, store.HarnessReviewStatusQAPass, snap.State.ReviewStatus)
}

func TestIsTransientHarnessError(t *testing.T) {
	transientCases := []struct {
		name string
		err  error
	}{
		{"io_eof", io.EOF},
		{"unexpected_eof", io.ErrUnexpectedEOF},
		{"deadline_exceeded", context.DeadlineExceeded},
		{"controller_not_running", errors.New("controller not running")},
		{"daemon_not_ready", errors.New("session controller not ready")},
		{"connection_reset", errors.New("read tcp 127.0.0.1:1234: connection reset by peer")},
		{"http_429", errors.New("upstream returned status 429 too many requests")},
		{"http_503", errors.New("HTTP 503 service unavailable")},
		{"cli_disconnect", errors.New("CLI process disconnected unexpectedly")},
	}
	for _, tc := range transientCases {
		t.Run("transient/"+tc.name, func(t *testing.T) {
			require.True(t, IsTransientHarnessError(tc.err))
		})
	}

	nonTransientCases := []struct {
		name string
		err  error
	}{
		{"nil", nil},
		{"context_canceled", context.Canceled},
		{"cutoff_reached", ErrCutoffReached},
		{"escalation_locked", ErrEscalationLocked},
		{"missing_real_app_cmd", ErrMissingRealAppTestCmd},
		{"scope_violation", ErrScopeViolation},
		{"missing_grant", errors.New("missing grant for session")},
		{"permission_denied", errors.New("permission denied: 403 forbidden")},
		{"readonly_unsupported", errors.New("reviewer adapter cannot guarantee read-only mode")},
		{"missing_config", errors.New("missing Owner project config")},
	}
	for _, tc := range nonTransientCases {
		t.Run("non_transient/"+tc.name, func(t *testing.T) {
			require.False(t, IsTransientHarnessError(tc.err))
		})
	}
}

func TestCoordinator_BoundedTransientRetry_InitialExecAutoFixAutoQA(t *testing.T) {
	ctx := context.Background()

	t.Run("retries_transient_errors_up_to_2_times_and_succeeds", func(t *testing.T) {
		s := sqlitetest.MustOpen(t)
		wt := initTestWorktree(t)
		sid := seedCoordinatorSession(t, s, wt)

		var initCalls, lintCalls, fixCalls, qaCalls int
		coord := &Coordinator{
			Store:        s,
			RetryBackoff: time.Millisecond,
			RunLintFn: func(ctx context.Context, worktreePath, lintCmd, testCmd string, timeout time.Duration, onStart func(pid int)) (LintTestResult, error) {
				lintCalls++
				if lintCalls == 1 {
					return LintTestResult{Passed: false, Output: "lint fail", Digest: "d1"}, nil
				}
				return LintTestResult{Passed: true, Digest: "ok"}, nil
			},
		}
		snap, err := coord.TriggerReview(ctx, TriggerReviewInput{
			SessionID:          sid,
			WorktreePath:       wt,
			RequireInitialExec: true,
			ExecutorProvider:   "openai",
			ExecutorModel:      "gpt-5.4",
			ReviewerProvider:   "anthropic",
			ReviewerModel:      "claude-sonnet-4-5",
			InitialExecFn: func(ctx context.Context, req InitialExecRequest) error {
				initCalls++
				if initCalls <= 2 {
					return errors.New("controller not running: temporary disconnect")
				}
				return os.WriteFile(filepath.Join(wt, "init.txt"), []byte("ok\n"), 0o644)
			},
			AutoFixFn: func(ctx context.Context, req FixRequest) error {
				fixCalls++
				if fixCalls <= 2 {
					return errors.New("HTTP 503 service unavailable")
				}
				return os.WriteFile(filepath.Join(wt, "fix.txt"), []byte("fixed\n"), 0o644)
			},
			AutoQAFn: func(ctx context.Context, req QARequest) (QAResult, error) {
				qaCalls++
				if qaCalls <= 2 {
					return QAResult{}, io.ErrUnexpectedEOF
				}
				return QAResult{Status: store.HarnessRoundStatusPass, Summary: "qa ok"}, nil
			},
		})
		require.NoError(t, err)
		require.Equal(t, 3, initCalls)
		require.Equal(t, 3, fixCalls)
		require.Equal(t, 3, qaCalls)
		require.Equal(t, store.HarnessReviewStatusQAPass, snap.State.ReviewStatus)
	})

	t.Run("exhausted_transient_retries_escalate_with_structured_blocker", func(t *testing.T) {
		s := sqlitetest.MustOpen(t)
		wt := initTestWorktree(t)
		sid := seedCoordinatorSession(t, s, wt)

		var initCalls int
		coord := &Coordinator{
			Store:        s,
			RetryBackoff: time.Millisecond,
			RunLintFn: func(ctx context.Context, worktreePath, lintCmd, testCmd string, timeout time.Duration, onStart func(pid int)) (LintTestResult, error) {
				return LintTestResult{Passed: true}, nil
			},
		}
		snap, err := coord.TriggerReview(ctx, TriggerReviewInput{
			SessionID:          sid,
			WorktreePath:       wt,
			RequireInitialExec: true,
			ExecutorProvider:   "openai",
			ExecutorModel:      "gpt-5.4",
			ReviewerProvider:   "anthropic",
			ReviewerModel:      "claude-sonnet-4-5",
			InitialExecFn: func(ctx context.Context, req InitialExecRequest) error {
				initCalls++
				return errors.New("HTTP 429 rate limit")
			},
		})
		require.NoError(t, err)
		require.Equal(t, 3, initCalls)
		require.Equal(t, store.HarnessReviewStatusNeedsYou, snap.State.ReviewStatus)
		require.Contains(t, snap.State.NeedsYouReason, "[INIT]")
		require.Contains(t, snap.State.NeedsYouReason, "· Xử lý: Executor")
	})

	t.Run("non_transient_error_does_not_retry_and_formats_owner_blocker", func(t *testing.T) {
		s := sqlitetest.MustOpen(t)
		wt := initTestWorktree(t)
		sid := seedCoordinatorSession(t, s, wt)

		var initCalls int
		coord := &Coordinator{
			Store:        s,
			RetryBackoff: time.Millisecond,
			RunLintFn: func(ctx context.Context, worktreePath, lintCmd, testCmd string, timeout time.Duration, onStart func(pid int)) (LintTestResult, error) {
				return LintTestResult{Passed: true}, nil
			},
		}
		snap, err := coord.TriggerReview(ctx, TriggerReviewInput{
			SessionID:          sid,
			WorktreePath:       wt,
			RequireInitialExec: true,
			ExecutorProvider:   "openai",
			ExecutorModel:      "gpt-5.4",
			ReviewerProvider:   "anthropic",
			ReviewerModel:      "claude-sonnet-4-5",
			InitialExecFn: func(ctx context.Context, req InitialExecRequest) error {
				initCalls++
				return errors.New("missing grant permission for session")
			},
		})
		require.NoError(t, err)
		require.Equal(t, 1, initCalls)
		require.Equal(t, store.HarnessReviewStatusNeedsYou, snap.State.ReviewStatus)
		require.Contains(t, snap.State.NeedsYouReason, "[INIT]")
		require.Contains(t, snap.State.NeedsYouReason, "· Xử lý: Owner")
	})
}

func TestCoordinator_CTOArbitration_RetryFixAndApprove(t *testing.T) {
	ctx := context.Background()

	t.Run("cto_retry_fix_unblocks_escalation_cap_and_reaches_qa_pass", func(t *testing.T) {
		s := sqlitetest.MustOpen(t)
		wt := initTestWorktree(t)
		sid := seedCoordinatorSession(t, s, wt)

		var qaCalls, fixCalls, ctoCalls int
		coord := &Coordinator{
			Store:        s,
			RetryBackoff: time.Millisecond,
			RunLintFn: func(ctx context.Context, worktreePath, lintCmd, testCmd string, timeout time.Duration, onStart func(pid int)) (LintTestResult, error) {
				return LintTestResult{Passed: true, Digest: "ok"}, nil
			},
		}
		snap, err := coord.TriggerReview(ctx, TriggerReviewInput{
			SessionID:        sid,
			WorktreePath:     wt,
			ExecutorProvider: "openai",
			ExecutorModel:    "gpt-5.4",
			ReviewerProvider: "anthropic",
			ReviewerModel:    "claude-sonnet-4-5",
			AutoFixFn: func(ctx context.Context, req FixRequest) error {
				fixCalls++
				return os.WriteFile(filepath.Join(wt, "fix.txt"), []byte(fmt.Sprintf("fix-%d\n", fixCalls)), 0o644)
			},
			AutoQAFn: func(ctx context.Context, req QARequest) (QAResult, error) {
				qaCalls++
				if qaCalls <= 2 {
					return QAResult{
						Status:  store.HarnessRoundStatusQAFail,
						Summary: fmt.Sprintf("qa fail %d", qaCalls),
						Findings: []store.HarnessReviewFinding{{
							ID:          "AC-1",
							Severity:    "major",
							Tier:        "TIER_B",
							Title:       "Missing header",
							Description: "Add security header",
						}},
					}, nil
				}
				return QAResult{Status: store.HarnessRoundStatusPass, Summary: "qa ok after CTO retry"}, nil
			},
			AutoCTOFn: func(ctx context.Context, req CTORequest) (CTOResult, error) {
				ctoCalls++
				return CTOResult{
					Decision: CTODecisionRetryFix,
					Reason:   "Fixable header bug within scope",
					Guidance: "Add Cache-Control: no-store to jsonResp",
					Provider: "agy",
					Model:    "gemini-4-neon-medium",
				}, nil
			},
		})
		require.NoError(t, err)
		require.Equal(t, 1, ctoCalls)
		require.Equal(t, 2, fixCalls)
		require.Equal(t, 3, qaCalls)
		require.Equal(t, store.HarnessReviewStatusQAPass, snap.State.ReviewStatus)
		require.False(t, snap.State.EscalationLocked)
	})

	t.Run("cto_approve_unlocks_and_transitions_to_qa_pass", func(t *testing.T) {
		s := sqlitetest.MustOpen(t)
		wt := initTestWorktree(t)
		sid := seedCoordinatorSession(t, s, wt)

		var ctoCalls int
		coord := &Coordinator{
			Store:        s,
			RetryBackoff: time.Millisecond,
			RunLintFn: func(ctx context.Context, worktreePath, lintCmd, testCmd string, timeout time.Duration, onStart func(pid int)) (LintTestResult, error) {
				return LintTestResult{Passed: true, Digest: "ok"}, nil
			},
		}
		snap, err := coord.TriggerReview(ctx, TriggerReviewInput{
			SessionID:        sid,
			WorktreePath:     wt,
			ExecutorProvider: "openai",
			ExecutorModel:    "gpt-5.4",
			ReviewerProvider: "anthropic",
			ReviewerModel:    "claude-sonnet-4-5",
			AutoFixFn: func(ctx context.Context, req FixRequest) error {
				return os.WriteFile(filepath.Join(wt, "fix.txt"), []byte("fix\n"), 0o644)
			},
			AutoQAFn: func(ctx context.Context, req QARequest) (QAResult, error) {
				return QAResult{Status: store.HarnessRoundStatusQAFail, Summary: "minor TIER_A advisory"}, nil
			},
			AutoCTOFn: func(ctx context.Context, req CTORequest) (CTOResult, error) {
				ctoCalls++
				return CTOResult{
					Decision: CTODecisionApprove,
					Reason:   "Only minor TIER_A advisory remains; main flow passes",
					Provider: "agy",
					Model:    "gemini-4-neon-medium",
				}, nil
			},
		})
		require.NoError(t, err)
		require.Equal(t, 1, ctoCalls)
		require.Equal(t, store.HarnessReviewStatusQAPass, snap.State.ReviewStatus)
		require.False(t, snap.State.EscalationLocked)
	})

	t.Run("progress_across_distinct_defects_resets_cap_while_repeated_same_error_flags_and_caps", func(t *testing.T) {
		s := sqlitetest.MustOpen(t)
		wt := initTestWorktree(t)
		sid := seedCoordinatorSession(t, s, wt)

		var qaCalls, fixCalls, ctoCalls int
		var seenRepeated []bool
		coord := &Coordinator{
			Store:        s,
			RetryBackoff: time.Millisecond,
			RunLintFn: func(ctx context.Context, worktreePath, lintCmd, testCmd string, timeout time.Duration, onStart func(pid int)) (LintTestResult, error) {
				return LintTestResult{Passed: true, Digest: "ok"}, nil
			},
		}
		snap, err := coord.TriggerReview(ctx, TriggerReviewInput{
			SessionID:        sid,
			WorktreePath:     wt,
			ExecutorProvider: "openai",
			ExecutorModel:    "gpt-5.4",
			ReviewerProvider: "anthropic",
			ReviewerModel:    "claude-sonnet-4-5",
			AutoFixFn: func(ctx context.Context, req FixRequest) error {
				fixCalls++
				return os.WriteFile(filepath.Join(wt, "fix.txt"), []byte(fmt.Sprintf("fix-%d\n", fixCalls)), 0o644)
			},
			AutoQAFn: func(ctx context.Context, req QARequest) (QAResult, error) {
				qaCalls++
				switch qaCalls {
				case 1:
					return QAResult{
						Status:   store.HarnessRoundStatusQAFail,
						Summary:  "AC-1 missing header",
						Findings: []store.HarnessReviewFinding{{ID: "AC-1", File: "a.ts", Title: "Missing header"}},
					}, nil
				case 2:
					return QAResult{
						Status:   store.HarnessRoundStatusQAFail,
						Summary:  "AC-2 D1 lock",
						Findings: []store.HarnessReviewFinding{{ID: "AC-2", File: "b.mjs", Title: "D1 lock"}},
					}, nil
				case 3, 4:
					return QAResult{
						Status:   store.HarnessRoundStatusQAFail,
						Summary:  "AC-2 D1 lock still fails",
						Findings: []store.HarnessReviewFinding{{ID: "AC-2", File: "b.mjs", Title: "D1 lock"}},
					}, nil
				default:
					return QAResult{Status: store.HarnessRoundStatusPass, Summary: "all green"}, nil
				}
			},
			AutoCTOFn: func(ctx context.Context, req CTORequest) (CTOResult, error) {
				ctoCalls++
				seenRepeated = append(seenRepeated, req.RepeatedSameError)
				return CTOResult{
					Decision: CTODecisionRetryFix,
					Reason:   "Retry fix",
					Guidance: "Fix defect",
					Provider: "agy",
					Model:    "gemini-4-neon-medium",
				}, nil
			},
		})
		require.NoError(t, err)
		require.Equal(t, 3, ctoCalls)
		require.Equal(t, []bool{false, true, true}, seenRepeated)
		require.Equal(t, store.HarnessReviewStatusQAPass, snap.State.ReviewStatus)
	})

	t.Run("external_submit_qa_triggers_cto_arbitration_at_escalation_cap", func(t *testing.T) {
		s := sqlitetest.MustOpen(t)
		wt := initTestWorktree(t)
		sid := seedCoordinatorSession(t, s, wt)

		var qaCalls, fixCalls, ctoCalls int
		coord := &Coordinator{
			Store:        s,
			RetryBackoff: time.Millisecond,
			RunLintFn: func(ctx context.Context, worktreePath, lintCmd, testCmd string, timeout time.Duration, onStart func(pid int)) (LintTestResult, error) {
				return LintTestResult{Passed: true, Digest: "ok"}, nil
			},
		}
		snap, err := coord.TriggerReview(ctx, TriggerReviewInput{
			SessionID:        sid,
			WorktreePath:     wt,
			ExecutorProvider: "codex",
			ExecutorModel:    "gpt-6.2-sol",
			ReviewerProvider: "codex",
			ReviewerModel:    "gpt-6-luna",
			AutoFixFn: func(ctx context.Context, req FixRequest) error {
				fixCalls++
				return os.WriteFile(filepath.Join(wt, "fix.txt"), []byte(fmt.Sprintf("fix-%d\n", fixCalls)), 0o644)
			},
			AutoQAFn: func(ctx context.Context, req QARequest) (QAResult, error) {
				qaCalls++
				res := QAResult{
					Status:   store.HarnessRoundStatusQAFail,
					Summary:  fmt.Sprintf("External HTTP QA fail #%d", qaCalls),
					Findings: []store.HarnessReviewFinding{{ID: "AC-1", File: "restricted.js", Title: "Missing policyVersion=2"}},
				}
				// Mirror daemon runHarnessQACandidate posting to /harness-review/qa-submit,
				// which invokes coord.SubmitQA and clears ActiveRunID on QA_FAIL #2.
				_, subErr := coord.SubmitQA(ctx, SubmitQAInput{
					SessionID:        req.SessionID,
					RunID:            req.RunID,
					QARoundID:        req.QARoundID,
					ExpectedRevision: req.Revision,
					Status:           res.Status,
					Summary:          res.Summary,
					Findings:         res.Findings,
				})
				require.NoError(t, subErr)
				return res, nil
			},
			AutoCTOFn: func(ctx context.Context, req CTORequest) (CTOResult, error) {
				ctoCalls++
				return CTOResult{
					Decision: CTODecisionEscalateOwner,
					Reason:   "Unresolvable requirement conflict; escalating to Owner",
					Provider: "agy",
					Model:    "gemini-4-carbon-medium",
				}, nil
			},
		})
		require.NoError(t, err)
		require.Equal(t, 2, qaCalls)
		require.Equal(t, 1, fixCalls)
		require.Equal(t, 1, ctoCalls, "external SubmitQA hitting Escalation Cap = 2 must invoke AutoCTOFn")
		require.Equal(t, store.HarnessReviewStatusCTOArbitration, snap.State.ReviewStatus)
		require.True(t, snap.State.EscalationLocked)
		require.Contains(t, snap.State.NeedsYouReason, "Unresolvable requirement conflict")
		var sawCTORound bool
		for _, rd := range snap.Rounds {
			if rd.Stage == store.HarnessStageCTO && rd.Status == store.HarnessRoundStatusCTOEscalate {
				sawCTORound = true
			}
		}
		require.True(t, sawCTORound, "expected persisted CTO_ESCALATE round in snap.Rounds")
	})
}

func TestCoordinator_StudioAntimockIgnoreGlobsMetaSidecarsAndZeroTouchNeedsInput(t *testing.T) {
	ctx := context.Background()
	s := sqlitetest.MustOpen(t)
	wt := initTestWorktree(t)

	pid := domain.ProjectID("proj-coord-studio")
	require.NoError(t, s.UpsertProject(ctx, domain.ProjectRecord{
		ID:           string(pid),
		Path:         wt,
		RegisteredAt: time.Now().UTC().Truncate(time.Second),
	}))
	require.NoError(t, s.SetProjectHarnessCommands(ctx, pid, "echo lint-ok", "echo test-ok"))
	_, err := s.UpsertHarnessProjectPolicy(ctx, store.UpsertHarnessProjectPolicyInput{
		ProjectID:           pid,
		AutonomyMode:        store.HarnessAutonomyZeroTouchDevLease,
		WorkspaceMode:       store.HarnessWorkspaceModeWorktree,
		VerificationProfile: store.HarnessVerificationProfileUnity3DStudio,
	})
	require.NoError(t, err)

	qc, err := s.UpsertHarnessQualityContract(ctx, store.UpsertHarnessQualityContractInput{
		ID:              "qc-coord-1",
		ProjectID:       pid,
		NormalizedBrief: "Verify PlayMode combat UI",
		AcceptanceCriteria: []store.HarnessAcceptanceCriterion{
			{
				ID:                   "AC-PM-1",
				GuildID:              store.HarnessGuildGameplayUI,
				Title:                "Real PlayMode screenshot required",
				RequiredEvidenceKind: store.HarnessEvidencePlaymodeScreenshot,
				Mandatory:            true,
			},
		},
		ArchitectProvider: "agy",
		ArchitectModel:    "gemini-4-carbon-high",
	})
	require.NoError(t, err)

	baseRev, _, err := ComputeWorktreeRevision(ctx, wt)
	require.NoError(t, err)

	createdSess, err := s.CreateSession(ctx, domain.SessionRecord{
		ProjectID: pid,
		Kind:      domain.KindWorker,
		Harness:   domain.HarnessCodex,
		Activity:  domain.Activity{State: domain.ActivityWaitingInput},
		CreatedAt: time.Now().UTC().Truncate(time.Second),
		UpdatedAt: time.Now().UTC().Truncate(time.Second),
		Metadata:  domain.SessionMetadata{WorkspacePath: wt},
	})
	require.NoError(t, err)
	sid := createdSess.ID

	coord := &Coordinator{Store: s}

	// 1. Under ZERO_TOUCH_DEV_LEASE, WaitForWorkerTurn MUST abort within <1s when session enters NeedsInput()!
	start := time.Now()
	_, waitErr := coord.WaitForWorkerTurn(ctx, sid, nil, nil)
	require.ErrorIs(t, waitErr, ErrTurnNeedsInput)
	require.Less(t, time.Since(start), time.Second)

	// Clear waiting_input and approve Grant scoped to Assets/Scripts/UI/*.cs with QualityContractID.
	sess, _, err := s.GetSession(ctx, sid)
	require.NoError(t, err)
	sess.Activity.State = domain.ActivityIdle
	require.NoError(t, s.UpdateSession(ctx, sess))

	_, err = s.UpsertHarnessGrant(ctx, store.UpsertHarnessGrantInput{
		SessionID:         sid,
		Scope:             "Assets/Scripts/UI/*.cs, Assets/Tests/PlayMode/*.cs",
		Role:              "EXECUTOR",
		Model:             "gpt-5.4",
		OwnerOLID:         "OL-STUDIO-COORD-1",
		Phase:             store.HarnessPhase2,
		BaseRevision:      baseRev,
		GuildID:           store.HarnessGuildGameplayUI,
		QualityContractID: qc.ID,
	})
	require.NoError(t, err)
	_, err = s.ApproveHarnessGrantWithBaseRevision(ctx, sid, "approved", baseRev)
	require.NoError(t, err)

	// Write allowed C# file + Unity .meta sidecar + ignored Library/** & *.csproj & *.blend1 noise,
	// PLUS a forbidden [Ignore] flag and missing mandatory PlayMode screenshot evidence!
	require.NoError(t, os.MkdirAll(filepath.Join(wt, "Assets", "Scripts", "UI"), 0o755))
	require.NoError(t, os.MkdirAll(filepath.Join(wt, "Assets", "Tests", "PlayMode"), 0o755))
	require.NoError(t, os.MkdirAll(filepath.Join(wt, "Library", "TempArtifacts"), 0o755))
	require.NoError(t, os.MkdirAll(filepath.Join(wt, "QA_Artifacts"), 0o755))

	require.NoError(t, os.WriteFile(filepath.Join(wt, "Assets", "Scripts", "UI", "Hud.cs"), []byte("class Hud {}\n"), 0o644))
	require.NoError(t, os.WriteFile(filepath.Join(wt, "Assets", "Scripts", "UI", "Hud.cs.meta"), []byte("guid: hud-1\n"), 0o644))
	require.NoError(t, os.WriteFile(filepath.Join(wt, "Assembly-CSharp.csproj"), []byte("<Project/>\n"), 0o644))
	require.NoError(t, os.WriteFile(filepath.Join(wt, "scene.blend1"), []byte("blend-backup"), 0o644))
	require.NoError(t, os.WriteFile(filepath.Join(wt, "Library", "TempArtifacts", "cache.db"), []byte("cache"), 0o644))
	require.NoError(t, os.WriteFile(
		filepath.Join(wt, "Assets", "Tests", "PlayMode", "HudTests.cs"),
		[]byte("class HudTests {\n    [Test]\n    [Ignore(\"skip\")]\n    public void Renders() {}\n}\n"),
		0o644,
	))

	qaCalls := 0
	fixCalls := 0

	snap, err := coord.TriggerReview(ctx, TriggerReviewInput{
		SessionID:        sid,
		WorktreePath:     wt,
		ExecutorProvider: "openai",
		ExecutorModel:    "gpt-5.4",
		ReviewerProvider: "anthropic",
		ReviewerModel:    "claude-sonnet-4-5",
		AutoFixFn: func(ctx context.Context, req FixRequest) error {
			fixCalls++
			// AntimockGate rejected attempt 1 before QA ever ran! Remove [Ignore] and register SHA-256 evidence.
			require.Equal(t, 0, qaCalls, "AntimockGate must reject before AutoQAFn is ever invoked")
			require.NoError(t, os.WriteFile(
				filepath.Join(wt, "Assets", "Tests", "PlayMode", "HudTests.cs"),
				[]byte("class HudTests {\n    [Test]\n    public void Renders() {}\n}\n"),
				0o644,
			))
			shotRel := "QA_Artifacts/hud_playmode.png"
			shotBytes := []byte("PNG-HUD-PLAYMODE-VERIFIED")
			require.NoError(t, os.WriteFile(filepath.Join(wt, filepath.FromSlash(shotRel)), shotBytes, 0o644))

			newRev, _, rErr := ComputeWorktreeRevisionWithOptions(ctx, wt, DefaultUnity3DStudioIgnoreGlobs())
			require.NoError(t, rErr)
			curSnap, sErr := s.GetHarnessReviewSnapshot(ctx, sid)
			require.NoError(t, sErr)
			_, regErr := s.RegisterHarnessEvidenceArtifact(ctx, store.RegisterHarnessEvidenceArtifactInput{
				ProjectID:        pid,
				SessionID:        sid,
				RunID:            curSnap.State.ActiveRunID,
				ACID:             "AC-PM-1",
				GuildID:          store.HarnessGuildGameplayUI,
				Kind:             store.HarnessEvidencePlaymodeScreenshot,
				FilePath:         shotRel,
				SHA256:           sha256Hex(string(shotBytes)),
				VerifiedRevision: newRev,
			})
			require.NoError(t, regErr)
			return nil
		},
		AutoQAFn: func(ctx context.Context, req QARequest) (QAResult, error) {
			qaCalls++
			// Touching ignored Library/** and QA_Artifacts/** during active QA must NOT mark the run STALE!
			require.NoError(t, os.WriteFile(filepath.Join(wt, "Library", "TempArtifacts", "during_qa.bin"), []byte("noise"), 0o644))
			require.NoError(t, os.WriteFile(filepath.Join(wt, "QA_Artifacts", "inspector_note.json"), []byte("{}"), 0o644))
			return QAResult{Status: "QA_PASS", Summary: "Hud PlayMode screenshot and code verified"}, nil
		},
	})
	require.NoError(t, err)
	require.Equal(t, 1, fixCalls, "Executor should fix AntimockGate violation once")
	require.Equal(t, 1, qaCalls, "QA should run once only after AntimockGate passes")
	require.Equal(t, store.HarnessReviewStatusQAPass, snap.State.ReviewStatus)
}

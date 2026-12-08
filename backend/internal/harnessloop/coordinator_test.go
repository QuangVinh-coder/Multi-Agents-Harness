package harnessloop

import (
	"context"
	"encoding/json"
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
	worktree := initTestWorktree(t)
	sidLive := seedCoordinatorSession(t, s, worktree)
	sidRecycled := seedCoordinatorSession(t, s, worktree)
	sidDead := seedCoordinatorSession(t, s, worktree)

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
		ReviewerProvider: string(domain.ReviewerAgy),
		ReviewerModel:    "gemini-3-pro",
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

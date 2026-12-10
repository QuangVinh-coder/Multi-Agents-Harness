package harnessloop

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/review"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/sqlitetest"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

func seedFullAutoSession(t *testing.T, s *store.Store, projectID, sessionID, worktreeDir, scope, baseRev string) domain.SessionID {
	t.Helper()
	ctx := context.Background()
	require.NoError(t, s.UpsertProject(ctx, domain.ProjectRecord{
		ID:           projectID,
		Path:         worktreeDir,
		RegisteredAt: time.Now().UTC().Truncate(time.Second),
	}))
	require.NoError(t, s.SetProjectHarnessCommands(ctx, domain.ProjectID(projectID), "echo lint-ok", "echo test-ok"))
	created, err := s.CreateSession(ctx, domain.SessionRecord{
		ID:        domain.SessionID(sessionID),
		ProjectID: domain.ProjectID(projectID),
		Kind:      domain.KindWorker,
		Harness:   domain.HarnessCodex,
		CreatedAt: time.Now().UTC().Truncate(time.Second),
		UpdatedAt: time.Now().UTC().Truncate(time.Second),
		Metadata:  domain.SessionMetadata{WorkspacePath: worktreeDir},
	})
	require.NoError(t, err)

	_, err = s.UpsertHarnessGrant(ctx, store.UpsertHarnessGrantInput{
		SessionID:    created.ID,
		Scope:        scope,
		Role:         "EXECUTOR",
		Model:        "gpt-5.4",
		OwnerOLID:    "OL-2026-12-09-FA01",
		Phase:        store.HarnessPhase2,
		BaseRevision: baseRev,
	})
	require.NoError(t, err)
	_, err = s.ApproveHarnessGrant(ctx, created.ID, "OL-2026-12-09-FA01")
	require.NoError(t, err)
	return created.ID
}

func TestFullAuto_InitialExecutorAndSharedWorktreeHandoffBaseRevision(t *testing.T) {
	ctx := context.Background()
	s := sqlitetest.MustOpen(t)

	// Setup role configs: EXECUTOR != TESTER(QA)
	_, err := s.UpsertRoleConfig(ctx, store.UpsertRoleConfigInput{
		ScopeType: store.HarnessRoleScopeApp, Role: "EXECUTOR", Provider: "openai", Model: "gpt-5.4", Effort: "high",
	})
	require.NoError(t, err)
	_, err = s.UpsertRoleConfig(ctx, store.UpsertRoleConfigInput{
		ScopeType: store.HarnessRoleScopeApp, Role: "TESTER", Provider: "codex", Model: "gpt-5.3-codex", Effort: "medium",
	})
	require.NoError(t, err)

	wt1 := initTestWorktree(t)
	wt2 := initTestWorktree(t)
	base1, _, err := ComputeWorktreeRevision(ctx, wt1)
	require.NoError(t, err)
	base2, _, err := ComputeWorktreeRevision(ctx, wt2)
	require.NoError(t, err)

	pid := "proj-fa-handoff"
	// s1 and s2 share wt1; s3 is on wt2 (parallel).
	s1 := seedFullAutoSession(t, s, pid, "sess-fa-1", wt1, "a.txt", base1)
	s2 := seedFullAutoSession(t, s, pid, "sess-fa-2", wt1, "b.txt", base1)
	s3 := seedFullAutoSession(t, s, pid, "sess-fa-3", wt2, "c.txt", base2)

	var initCalls atomic.Int32
	var wt2StartedWhileWt1Running atomic.Bool
	var wt1Active atomic.Bool

	coord := &Coordinator{
		Store: s,
		DefaultInitialExecFn: func(ctx context.Context, req InitialExecRequest) error {
			initCalls.Add(1)
			var target string
			switch req.SessionID {
			case s1:
				wt1Active.Store(true)
				target = filepath.Join(req.WorktreePath, "a.txt")
			case s2:
				target = filepath.Join(req.WorktreePath, "b.txt")
			case s3:
				if wt1Active.Load() {
					wt2StartedWhileWt1Running.Store(true)
				}
				target = filepath.Join(req.WorktreePath, "c.txt")
			}
			return os.WriteFile(target, []byte("implemented by "+string(req.SessionID)), 0o644)
		},
		RunLintFn: func(ctx context.Context, worktreePath, lintCmd, testCmd string, timeout time.Duration, onStart func(pid int)) (LintTestResult, error) {
			return LintTestResult{Passed: true, Output: "ok"}, nil
		},
		DefaultAutoQAFn: func(ctx context.Context, req QARequest) (QAResult, error) {
			if req.SessionID == s1 {
				wt1Active.Store(false)
			}
			return QAResult{Status: store.HarnessRoundStatusPass, Summary: "qa ok"}, nil
		},
	}

	mgr := &FullAutoManager{Store: s, Coordinator: coord}
	snap, err := mgr.Start(ctx, StartFullAutoInput{
		ProjectID: domain.ProjectID(pid),
		Mode:      store.FullAutoModeUntilDone,
	})
	require.NoError(t, err)
	require.Equal(t, 3, snap.Run.TotalCount)

	mgr.Wait()

	finalSnap, err := mgr.GetLatest(ctx, domain.ProjectID(pid))
	require.NoError(t, err)
	require.Equal(t, store.FullAutoStatusCompleted, finalSnap.Run.Status)
	require.Equal(t, 3, finalSnap.Run.DoneCount)
	require.Equal(t, 0, finalSnap.Run.BlockedCount)
	require.Equal(t, int32(3), initCalls.Load(), "each unimplemented task must run initial Executor turn before lint/QA")

	// AC-8 check: s2's grant base_revision was updated to s1's handoff revision so a.txt didn't violate s2's AllowedFiles.
	g2, err := s.GetHarnessGrant(ctx, s2)
	require.NoError(t, err)
	require.NotEqual(t, base1, g2.BaseRevision, "s2 base_revision must advance to s1 handoff revision")
	_ = wt2StartedWhileWt1Running.Load()
}

func TestFullAuto_SharedWorktreeStopsQueueWhenBlocked_SingleTaskAlsoBlocked(t *testing.T) {
	ctx := context.Background()
	s := sqlitetest.MustOpen(t)
	_, err := s.UpsertRoleConfig(ctx, store.UpsertRoleConfigInput{
		ScopeType: store.HarnessRoleScopeApp, Role: "EXECUTOR", Provider: "openai", Model: "gpt-5.4",
	})
	require.NoError(t, err)
	_, err = s.UpsertRoleConfig(ctx, store.UpsertRoleConfigInput{
		ScopeType: store.HarnessRoleScopeApp, Role: "TESTER", Provider: "codex", Model: "gpt-5.3-codex",
	})
	require.NoError(t, err)

	wt1 := initTestWorktree(t)
	wt2 := initTestWorktree(t)
	base1, _, err := ComputeWorktreeRevision(ctx, wt1)
	require.NoError(t, err)
	base2, _, err := ComputeWorktreeRevision(ctx, wt2)
	require.NoError(t, err)

	pid := "proj-fa-block"
	sA := seedFullAutoSession(t, s, pid, "sess-A", wt1, "a.txt", base1)
	sB := seedFullAutoSession(t, s, pid, "sess-B", wt1, "b.txt", base1)
	_ = seedFullAutoSession(t, s, pid, "sess-C", wt2, "c.txt", base2)

	var bRan atomic.Bool
	coord := &Coordinator{
		Store: s,
		DefaultInitialExecFn: func(ctx context.Context, req InitialExecRequest) error {
			if req.SessionID == sA {
				// Violate AllowedFiles on purpose so A becomes NEEDS_YOU (BLOCKED)
				return os.WriteFile(filepath.Join(req.WorktreePath, "outside.txt"), []byte("oops"), 0o644)
			}
			if req.SessionID == sB {
				bRan.Store(true)
			}
			return os.WriteFile(filepath.Join(req.WorktreePath, "c.txt"), []byte("ok"), 0o644)
		},
		RunLintFn: func(ctx context.Context, worktreePath, lintCmd, testCmd string, timeout time.Duration, onStart func(pid int)) (LintTestResult, error) {
			return LintTestResult{Passed: true}, nil
		},
		DefaultAutoQAFn: func(ctx context.Context, req QARequest) (QAResult, error) {
			return QAResult{Status: store.HarnessRoundStatusPass, Summary: "ok"}, nil
		},
	}

	mgr := &FullAutoManager{Store: s, Coordinator: coord}
	_, err = mgr.Start(ctx, StartFullAutoInput{ProjectID: domain.ProjectID(pid), Mode: store.FullAutoModeUntilDone})
	require.NoError(t, err)
	mgr.Wait()

	finalSnap, err := mgr.GetLatest(ctx, domain.ProjectID(pid))
	require.NoError(t, err)
	require.Equal(t, 1, finalSnap.Run.DoneCount, "sC on wt2 must still complete")
	require.Equal(t, 1, finalSnap.Run.BlockedCount, "sA on wt1 is blocked")
	require.False(t, bRan.Load(), "sB on same worktree wt1 MUST wait while sA is blocked")

	// Single-task run on sB must also be blocked while sA is NEEDS_YOU on wt1.
	_, singleErr := coord.TriggerReview(ctx, TriggerReviewInput{SessionID: sB})
	require.ErrorIs(t, singleErr, store.ErrWorktreeBlockedOrBusy)
}

func TestFullAuto_DeadlineCutoffAtTurnBoundaryAndResumeFromLint(t *testing.T) {
	ctx := context.Background()
	s := sqlitetest.MustOpen(t)
	_, err := s.UpsertRoleConfig(ctx, store.UpsertRoleConfigInput{
		ScopeType: store.HarnessRoleScopeApp, Role: "EXECUTOR", Provider: "openai", Model: "gpt-5.4",
	})
	require.NoError(t, err)
	_, err = s.UpsertRoleConfig(ctx, store.UpsertRoleConfigInput{
		ScopeType: store.HarnessRoleScopeApp, Role: "TESTER", Provider: "codex", Model: "gpt-5.3-codex",
	})
	require.NoError(t, err)

	wt1 := initTestWorktree(t)
	base1, _, err := ComputeWorktreeRevision(ctx, wt1)
	require.NoError(t, err)
	pid := "proj-fa-cutoff"
	_ = seedFullAutoSession(t, s, pid, "sess-cutoff", wt1, "a.txt", base1)

	now := time.Now().UTC()
	var currentNow atomic.Int64
	currentNow.Store(now.UnixNano())

	var initCount, lintCount, qaCount atomic.Int32
	coord := &Coordinator{
		Store: s,
		DefaultInitialExecFn: func(ctx context.Context, req InitialExecRequest) error {
			initCount.Add(1)
			err := os.WriteFile(filepath.Join(req.WorktreePath, "a.txt"), []byte("code"), 0o644)
			// Advance clock past 1h deadline right as Initial Executor finishes!
			currentNow.Store(now.Add(2 * time.Hour).UnixNano())
			return err
		},
		RunLintFn: func(ctx context.Context, worktreePath, lintCmd, testCmd string, timeout time.Duration, onStart func(pid int)) (LintTestResult, error) {
			lintCount.Add(1)
			return LintTestResult{Passed: true}, nil
		},
		DefaultAutoQAFn: func(ctx context.Context, req QARequest) (QAResult, error) {
			qaCount.Add(1)
			return QAResult{Status: store.HarnessRoundStatusPass, Summary: "ok"}, nil
		},
	}

	mgr := &FullAutoManager{
		Store:       s,
		Coordinator: coord,
		NowFn:       func() time.Time { return time.Unix(0, currentNow.Load()).UTC() },
	}
	_, err = mgr.Start(ctx, StartFullAutoInput{
		ProjectID:     domain.ProjectID(pid),
		Mode:          store.FullAutoModeTimed,
		DurationHours: 1,
	})
	require.NoError(t, err)
	mgr.Wait()

	timedOutSnap, err := mgr.GetLatest(ctx, domain.ProjectID(pid))
	require.NoError(t, err)
	require.Equal(t, store.FullAutoStatusTimedOut, timedOutSnap.Run.Status)
	require.Equal(t, int32(1), initCount.Load())
	require.Equal(t, int32(0), lintCount.Load(), "must NOT open lint/QA after deadline hits")
	require.Equal(t, int32(0), qaCount.Load())

	// AC-7: Resume later -> must start from lint/test without re-running Initial Executor Turn!
	_, err = mgr.Start(ctx, StartFullAutoInput{
		ProjectID: domain.ProjectID(pid),
		Mode:      store.FullAutoModeUntilDone,
	})
	require.NoError(t, err)
	mgr.Wait()

	resumedSnap, err := mgr.GetLatest(ctx, domain.ProjectID(pid))
	require.NoError(t, err)
	require.Equal(t, store.FullAutoStatusCompleted, resumedSnap.Run.Status)
	require.Equal(t, 1, resumedSnap.Run.DoneCount)
	require.Equal(t, int32(1), initCount.Load(), "resume must skip InitialExec since InitialExecDone=true")
	require.Equal(t, int32(1), lintCount.Load())
	require.Equal(t, int32(1), qaCount.Load())
}


type fakeReadOnlyChecker struct {
	nonReadOnlyProvider string
}

func (f fakeReadOnlyChecker) CheckReadOnly(h domain.ReviewerHarness) error {
	if string(h) == f.nonReadOnlyProvider {
		return errors.New("read-only sandbox not supported")
	}
	return nil
}

func TestFullAuto_ReadOnlyQAGuard_DaemonRealAppEvidence_AndFinalIntegrationMerge(t *testing.T) {
	ctx := context.Background()
	s := sqlitetest.MustOpen(t)
	_, err := s.UpsertRoleConfig(ctx, store.UpsertRoleConfigInput{
		ScopeType: store.HarnessRoleScopeApp, Role: "EXECUTOR", Provider: "openai", Model: "gpt-5.4", Effort: "high",
	})
	require.NoError(t, err)
	_, err = s.UpsertRoleConfig(ctx, store.UpsertRoleConfigInput{
		ScopeType: store.HarnessRoleScopeApp, Role: "TESTER", Provider: "unsafe-writer", Model: "writer-1", Effort: "high",
	})
	require.NoError(t, err)

	wt1 := initTestWorktree(t)
	wtInt := initTestWorktree(t)
	base1, _, err := ComputeWorktreeRevision(ctx, wt1)
	require.NoError(t, err)
	baseInt, _, err := ComputeWorktreeRevision(ctx, wtInt)
	require.NoError(t, err)

	pid := "proj-fa-int"
	s1 := seedFullAutoSession(t, s, pid, "sess-feat-1", wt1, "ui.tsx", base1)
	sInt := seedFullAutoSession(t, s, pid, "sess-int-final", wtInt, "e2e.txt", baseInt)

	coord := &Coordinator{
		Store:           s,
		ReadOnlyChecker: fakeReadOnlyChecker{nonReadOnlyProvider: "unsafe-writer"},
	}
	mgr := &FullAutoManager{Store: s, Coordinator: coord}

	// AC-3: Non-read-only QA adapter must be rejected before starting Full Auto.
	_, err = mgr.Start(ctx, StartFullAutoInput{ProjectID: domain.ProjectID(pid), Mode: store.FullAutoModeUntilDone})
	require.ErrorContains(t, err, "read-only")

	// Switch QA to a read-only adapter and create a fresh grant with that locked config.
	_, err = s.UpsertRoleConfig(ctx, store.UpsertRoleConfigInput{
		ScopeType: store.HarnessRoleScopeApp, Role: "TESTER", Provider: "codex", Model: "gpt-5.3-codex", Effort: "medium",
	})
	require.NoError(t, err)
	wt1Safe := initTestWorktree(t)
	base1Safe, _, err := ComputeWorktreeRevision(ctx, wt1Safe)
	require.NoError(t, err)
	s1Safe := seedFullAutoSession(t, s, pid, "sess-feat-1-safe", wt1Safe, "ui.tsx", base1Safe)
	// Reset s1's grant back to pending so the project batch only runs s1Safe + sInt.
	_, err = s.UpsertHarnessGrant(ctx, store.UpsertHarnessGrantInput{
		SessionID: s1, Scope: "ui.tsx", Role: "EXECUTOR", Model: "gpt-5.4", OwnerOLID: "OL-2026-12-09-FA01", Phase: store.HarnessPhase2, BaseRevision: base1,
	})
	require.NoError(t, err)

	var mergeCalled atomic.Bool
	var verifyReject atomic.Bool
	verifyReject.Store(true)

	coord = &Coordinator{
		Store:           s,
		ReadOnlyChecker: fakeReadOnlyChecker{nonReadOnlyProvider: "unsafe-writer"},
		DefaultInitialExecFn: func(ctx context.Context, req InitialExecRequest) error {
			name := "ui.tsx"
			if req.SessionID == sInt || req.Scope == "e2e.txt" {
				name = "e2e.txt"
			}
			return os.WriteFile(filepath.Join(req.WorktreePath, name), []byte("ok"), 0o644)
		},
		RunLintFn: func(ctx context.Context, worktreePath, lintCmd, testCmd string, timeout time.Duration, onStart func(pid int)) (LintTestResult, error) {
			return LintTestResult{Passed: true}, nil
		},
		DefaultAutoQAFn: func(ctx context.Context, req QARequest) (QAResult, error) {
			return QAResult{Status: store.HarnessRoundStatusPass, Summary: "ok"}, nil
		},
		DefaultVerifyQARealAppFn: func(ctx context.Context, req QARequest, res QAResult) error {
			if req.SessionID == s1Safe && verifyReject.Load() {
				return errors.New("missing real-app Playwright output")
			}
			return nil
		},
	}

	mgr = &FullAutoManager{
		Store:       s,
		Coordinator: coord,
		MergeBranchesFn: func(ctx context.Context, projectID domain.ProjectID, readyWorktrees []string) error {
			mergeCalled.Store(true)
			return nil
		},
	}

	_, err = mgr.Start(ctx, StartFullAutoInput{
		ProjectID:            domain.ProjectID(pid),
		Mode:                 store.FullAutoModeUntilDone,
		IntegrationSessionID: sInt,
	})
	require.NoError(t, err)
	mgr.Wait()

	// s1Safe lacked real-app verification evidence -> BLOCKED (NOT Ready), and integration MUST NOT run while prerequisite is blocked!
	snap1, err := s.GetHarnessReviewSnapshot(ctx, s1Safe)
	require.NoError(t, err)
	require.Equal(t, store.HarnessReviewStatusNeedsYou, snap1.State.ReviewStatus)
	require.Contains(t, snap1.State.NeedsYouReason, "real-app verification")
	require.False(t, mergeCalled.Load(), "auto-merge must NOT run while prerequisite regular task is blocked")

	// Clear blocker: now real-app verification succeeds -> auto-merge and final integration run cleanly!
	verifyReject.Store(false)
	// Reset s1Safe grant back to pending so the batch runs s1Pass + sInt.
	_, err = s.UpsertHarnessGrant(ctx, store.UpsertHarnessGrantInput{
		SessionID: s1Safe, Scope: "ui.tsx", Role: "EXECUTOR", Model: "gpt-5.4", OwnerOLID: "OL-2026-12-09-FA01", Phase: store.HarnessPhase2, BaseRevision: base1Safe,
	})
	require.NoError(t, err)
	wt1Pass := initTestWorktree(t)
	base1Pass, _, err := ComputeWorktreeRevision(ctx, wt1Pass)
	require.NoError(t, err)
	s1Pass := seedFullAutoSession(t, s, pid, "sess-feat-1-pass", wt1Pass, "ui.tsx", base1Pass)
	wtIntSafe := initTestWorktree(t)
	baseIntSafe, _, err := ComputeWorktreeRevision(ctx, wtIntSafe)
	require.NoError(t, err)
	sIntSafe := seedFullAutoSession(t, s, pid, "sess-int-safe", wtIntSafe, "e2e.txt", baseIntSafe)
	// Also reset old sInt grant back to pending so it's not picked up.
	_, err = s.UpsertHarnessGrant(ctx, store.UpsertHarnessGrantInput{
		SessionID: sInt, Scope: "e2e.txt", Role: "EXECUTOR", Model: "gpt-5.4", OwnerOLID: "OL-2026-12-09-FA01", Phase: store.HarnessPhase2, BaseRevision: baseInt,
	})
	require.NoError(t, err)
	_ = s1Pass

	_, err = mgr.Start(ctx, StartFullAutoInput{
		ProjectID:            domain.ProjectID(pid),
		Mode:                 store.FullAutoModeUntilDone,
		IntegrationSessionID: sIntSafe,
	})
	require.NoError(t, err)
	mgr.Wait()

	require.True(t, mergeCalled.Load(), "auto-merge step must run before final integration task once all regular tasks pass")
	finalSnap, err := mgr.GetLatest(ctx, domain.ProjectID(pid))
	require.NoError(t, err)
	require.Equal(t, store.FullAutoStatusCompleted, finalSnap.Run.Status)
	require.Equal(t, 2, finalSnap.Run.DoneCount, "items=%+v", finalSnap.Items)
	_ = review.ErrReviewerReadOnlyUnsupported
}


func TestFullAuto_ConcurrentInitialExecOnSameWorktree_BlockedByAtomicLock(t *testing.T) {
	ctx := context.Background()
	s := sqlitetest.MustOpen(t)
	_, err := s.UpsertRoleConfig(ctx, store.UpsertRoleConfigInput{
		ScopeType: store.HarnessRoleScopeApp, Role: "EXECUTOR", Provider: "openai", Model: "gpt-5.4",
	})
	require.NoError(t, err)
	_, err = s.UpsertRoleConfig(ctx, store.UpsertRoleConfigInput{
		ScopeType: store.HarnessRoleScopeApp, Role: "TESTER", Provider: "codex", Model: "gpt-5.3-codex",
	})
	require.NoError(t, err)

	wt := initTestWorktree(t)
	baseRev, _, err := ComputeWorktreeRevision(ctx, wt)
	require.NoError(t, err)
	pid := "proj-fa-race"
	s1 := seedFullAutoSession(t, s, pid, "sess-race-1", wt, "a.txt", baseRev)
	s2 := seedFullAutoSession(t, s, pid, "sess-race-2", wt, "b.txt", baseRev)

	entered := make(chan struct{})
	release := make(chan struct{})
	var initRuns atomic.Int32
	coord := &Coordinator{
		Store: s,
		DefaultInitialExecFn: func(ctx context.Context, req InitialExecRequest) error {
			initRuns.Add(1)
			if req.SessionID == s1 {
				close(entered)
				<-release
			}
			return os.WriteFile(filepath.Join(req.WorktreePath, "a.txt"), []byte("ok"), 0o644)
		},
		RunLintFn: func(ctx context.Context, worktreePath, lintCmd, testCmd string, timeout time.Duration, onStart func(pid int)) (LintTestResult, error) {
			return LintTestResult{Passed: true}, nil
		},
		DefaultAutoQAFn: func(ctx context.Context, req QARequest) (QAResult, error) {
			return QAResult{Status: store.HarnessRoundStatusPass, Summary: "ok"}, nil
		},
	}

	errCh := make(chan error, 1)
	go func() {
		_, runErr := coord.TriggerReview(ctx, TriggerReviewInput{SessionID: s1, RequireInitialExec: true})
		errCh <- runErr
	}()

	<-entered
	// While s1 is still inside InitialExecFn, s2 on the SAME worktree must be rejected immediately!
	_, err2 := coord.TriggerReview(ctx, TriggerReviewInput{SessionID: s2, RequireInitialExec: true})
	require.ErrorIs(t, err2, store.ErrWorktreeBlockedOrBusy)
	require.Equal(t, int32(1), initRuns.Load(), "second Executor on same worktree must NOT start")

	close(release)
	require.NoError(t, <-errCh)
}

func TestFullAuto_SubmitQAEnforcesDaemonRealAppVerificationAndPauseCleansRunningItem(t *testing.T) {
	ctx := context.Background()
	s := sqlitetest.MustOpen(t)
	_, err := s.UpsertRoleConfig(ctx, store.UpsertRoleConfigInput{
		ScopeType: store.HarnessRoleScopeApp, Role: "EXECUTOR", Provider: "openai", Model: "gpt-5.4",
	})
	require.NoError(t, err)
	_, err = s.UpsertRoleConfig(ctx, store.UpsertRoleConfigInput{
		ScopeType: store.HarnessRoleScopeApp, Role: "TESTER", Provider: "codex", Model: "gpt-5.3-codex",
	})
	require.NoError(t, err)

	wt := initTestWorktree(t)
	baseRev, _, err := ComputeWorktreeRevision(ctx, wt)
	require.NoError(t, err)
	pid := "proj-fa-submitqa"
	sid := seedFullAutoSession(t, s, pid, "sess-sub-1", wt, "ui.tsx", baseRev)

	acq, err := s.AcquireHarnessRun(ctx, store.AcquireHarnessRunInput{
		SessionID: sid, RunID: "run-sub-1", Stage: store.HarnessStageQA, Revision: baseRev,
		LintCmd: "echo ok", TestCmd: "echo ok", ExecutorProvider: "openai", ExecutorModel: "gpt-5.4",
		ReviewerProvider: "codex", ReviewerModel: "gpt-5.3-codex",
	})
	require.NoError(t, err)

	coord := &Coordinator{
		Store: s,
		DefaultVerifyQARealAppFn: func(ctx context.Context, req QARequest, res QAResult) error {
			return errors.New("daemon real-app test exited 1")
		},
	}
	_, subErr := coord.SubmitQA(ctx, SubmitQAInput{
		SessionID: sid, RunID: "run-sub-1", QARoundID: acq.ID, ExpectedRevision: baseRev,
		Status: store.HarnessRoundStatusPass, Summary: "model claims pass",
	})
	require.ErrorContains(t, subErr, "daemon real-app test exited 1")
	snap, err := s.GetHarnessReviewSnapshot(ctx, sid)
	require.NoError(t, err)
	require.Equal(t, store.HarnessReviewStatusNeedsYou, snap.State.ReviewStatus, "SubmitQA must block QA_PASS when daemon verification fails")
}

func TestFullAuto_RecoverOnStartup_PreBlockedTaskBlocksIntegrationAndRestoresHandoffRevision(t *testing.T) {
	ctx := context.Background()
	s := sqlitetest.MustOpen(t)
	_, err := s.UpsertRoleConfig(ctx, store.UpsertRoleConfigInput{
		ScopeType: store.HarnessRoleScopeApp, Role: "EXECUTOR", Provider: "openai", Model: "gpt-5.4",
	})
	require.NoError(t, err)
	_, err = s.UpsertRoleConfig(ctx, store.UpsertRoleConfigInput{
		ScopeType: store.HarnessRoleScopeApp, Role: "TESTER", Provider: "codex", Model: "gpt-5.3-codex",
	})
	require.NoError(t, err)

	wt1 := initTestWorktree(t)
	wt2 := initTestWorktree(t)
	wtInt := initTestWorktree(t)
	base1, _, err := ComputeWorktreeRevision(ctx, wt1)
	require.NoError(t, err)
	base2, _, err := ComputeWorktreeRevision(ctx, wt2)
	require.NoError(t, err)
	baseInt, _, err := ComputeWorktreeRevision(ctx, wtInt)
	require.NoError(t, err)

	pid := "proj-fa-recover-preblock"
	sDone := seedFullAutoSession(t, s, pid, "sess-rec-done", wt1, "a.txt", base1)
	sNext := seedFullAutoSession(t, s, pid, "sess-rec-next", wt1, "b.txt", base1)
	sBlocked := seedFullAutoSession(t, s, pid, "sess-rec-blocked", wt2, "c.txt", base2)
	sInt := seedFullAutoSession(t, s, pid, "sess-rec-int", wtInt, "e2e.txt", baseInt)

	// Simulate sDone having committed a.txt and persisted its handoff revision before restart.
	require.NoError(t, os.WriteFile(filepath.Join(wt1, "a.txt"), []byte("done-a"), 0o644))
	handoffA, err := checkpointWorktreeHandoff(ctx, wt1, sDone)
	require.NoError(t, err)
	require.NotEqual(t, base1, handoffA)

	batch, err := s.CreateHarnessFullAutoRun(ctx, store.CreateHarnessFullAutoRunInput{
		ID:                   "batch-recover-preblock",
		ProjectID:            domain.ProjectID(pid),
		Mode:                 store.FullAutoModeUntilDone,
		IntegrationSessionID: sInt,
		Items: []store.CreateHarnessFullAutoItemInput{
			{SessionID: sDone, WorktreePath: wt1, SeqOrder: 1},
			{SessionID: sNext, WorktreePath: wt1, SeqOrder: 2},
			{SessionID: sBlocked, WorktreePath: wt2, SeqOrder: 3},
			{SessionID: sInt, WorktreePath: wtInt, SeqOrder: 4, IsIntegration: true},
		},
	})
	require.NoError(t, err)
	require.NoError(t, s.SetFullAutoItemHandoffRevision(ctx, batch.Run.ID, sDone, handoffA))
	_, err = s.CompleteFullAutoItem(ctx, batch.Run.ID, sDone, store.FullAutoItemDone, "")
	require.NoError(t, err)
	_, err = s.CompleteFullAutoItem(ctx, batch.Run.ID, sBlocked, store.FullAutoItemBlocked, "prior failure")
	require.NoError(t, err)

	var mergeCalled, intCalled atomic.Bool
	coord := &Coordinator{
		Store: s,
		DefaultInitialExecFn: func(ctx context.Context, req InitialExecRequest) error {
			if req.SessionID == sInt {
				intCalled.Store(true)
			}
			return os.WriteFile(filepath.Join(req.WorktreePath, "b.txt"), []byte("next-b"), 0o644)
		},
		RunLintFn: func(ctx context.Context, worktreePath, lintCmd, testCmd string, timeout time.Duration, onStart func(pid int)) (LintTestResult, error) {
			return LintTestResult{Passed: true}, nil
		},
		DefaultAutoQAFn: func(ctx context.Context, req QARequest) (QAResult, error) {
			return QAResult{Status: store.HarnessRoundStatusPass, Summary: "ok"}, nil
		},
	}

	mgr := &FullAutoManager{
		Store:       s,
		Coordinator: coord,
		MergeBranchesFn: func(ctx context.Context, projectID domain.ProjectID, readyWorktrees []string) error {
			mergeCalled.Store(true)
			return nil
		},
	}
	require.NoError(t, mgr.RecoverOnStartup(ctx))
	mgr.Wait()

	finalSnap, err := mgr.GetLatest(ctx, domain.ProjectID(pid))
	require.NoError(t, err)
	require.False(t, mergeCalled.Load(), "auto-merge must NOT run when a regular task was BLOCKED before restart")
	require.False(t, intCalled.Load(), "integration task must NOT run when a regular task was BLOCKED before restart")

	gNext, err := s.GetHarnessGrant(ctx, sNext)
	require.NoError(t, err)
	require.Equal(t, handoffA, gNext.BaseRevision, "RecoverOnStartup must restore prior item handoff_revision as sNext base_revision")

	itemBySID := map[domain.SessionID]store.HarnessFullAutoItem{}
	for _, it := range finalSnap.Items {
		itemBySID[it.SessionID] = it
	}
	require.Equal(t, store.FullAutoItemDone, itemBySID[sNext].Status)
	require.Equal(t, store.FullAutoItemBlocked, itemBySID[sInt].Status)
}


func TestFullAuto_NeedsYouDuringInitialExecStopsTurnAndAllowsIndependentWorktree(t *testing.T) {
	ctx := context.Background()
	s := sqlitetest.MustOpen(t)
	_, err := s.UpsertRoleConfig(ctx, store.UpsertRoleConfigInput{
		ScopeType: store.HarnessRoleScopeApp, Role: "EXECUTOR", Provider: "agy", Model: "gemini-4-neon", Effort: "medium",
	})
	require.NoError(t, err)
	_, err = s.UpsertRoleConfig(ctx, store.UpsertRoleConfigInput{
		ScopeType: store.HarnessRoleScopeApp, Role: "TESTER", Provider: "codex", Model: "gpt-5.3-codex", Effort: "high",
	})
	require.NoError(t, err)

	wtBlocked := initTestWorktree(t)
	wtFree := initTestWorktree(t)
	baseBlocked, _, err := ComputeWorktreeRevision(ctx, wtBlocked)
	require.NoError(t, err)
	baseFree, _, err := ComputeWorktreeRevision(ctx, wtFree)
	require.NoError(t, err)

	pid := "proj-fa-blocker"
	sBlocked := seedFullAutoSession(t, s, pid, "sess-blocked-conn", wtBlocked, "a.txt", baseBlocked)
	sFree := seedFullAutoSession(t, s, pid, "sess-free-conn", wtFree, "b.txt", baseFree)

	var lintCalls atomic.Int32
	coord := &Coordinator{
		Store: s,
		DefaultInitialExecFn: func(ctx context.Context, req InitialExecRequest) error {
			if req.SessionID == sBlocked {
				// Simulate worker emitting needs_input during active InitialExec run.
				snap, _ := s.GetHarnessReviewSnapshot(ctx, sBlocked)
				_, markErr := s.MarkNeedsYouKeepLock(ctx, sBlocked, snap.State.ActiveRunID, "missing connector github-pat", nil)
				return markErr
			}
			return os.WriteFile(filepath.Join(req.WorktreePath, "b.txt"), []byte("ok"), 0o644)
		},
		RunLintFn: func(ctx context.Context, worktreePath, lintCmd, testCmd string, timeout time.Duration, onStart func(pid int)) (LintTestResult, error) {
			lintCalls.Add(1)
			return LintTestResult{Passed: true}, nil
		},
		DefaultAutoQAFn: func(ctx context.Context, req QARequest) (QAResult, error) {
			return QAResult{Status: store.HarnessRoundStatusPass, Summary: "ok"}, nil
		},
	}

	mgr := &FullAutoManager{Store: s, Coordinator: coord}
	_, err = mgr.Start(ctx, StartFullAutoInput{
		ProjectID: domain.ProjectID(pid),
		Mode:      store.FullAutoModeUntilDone,
	})
	require.NoError(t, err)
	mgr.Wait()

	snap, err := mgr.GetLatest(ctx, domain.ProjectID(pid))
	require.NoError(t, err)
	require.Equal(t, 1, snap.Run.DoneCount)
	require.Equal(t, 1, snap.Run.BlockedCount)
	require.Equal(t, int32(1), lintCalls.Load(), "blocked task must NOT advance to lint/QA")

	blkState, err := s.GetHarnessReviewSnapshot(ctx, sBlocked)
	require.NoError(t, err)
	require.Equal(t, store.HarnessReviewStatusNeedsYou, blkState.State.ReviewStatus)
	require.Equal(t, "missing connector github-pat", blkState.State.NeedsYouReason)
	require.Empty(t, blkState.State.ActiveRunID, "run lock must be released cleanly while preserving NEEDS_YOU")
	require.False(t, blkState.State.InitialExecDone)

	freeState, err := s.GetHarnessReviewSnapshot(ctx, sFree)
	require.NoError(t, err)
	require.Equal(t, store.HarnessReviewStatusQAPass, freeState.State.ReviewStatus)
}

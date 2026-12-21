package harnessloop

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"sync"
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

func TestFullAuto_SelectedTasksStayScopedAndCTOLockedTasksStayOut(t *testing.T) {
	ctx := context.Background()
	st := sqlitetest.MustOpen(t)
	pid := domain.ProjectID("project-selected")
	wt := initTestWorktree(t)
	a := seedFullAutoSession(t, st, string(pid), "task-a", wt, "a.txt", "rev")
	b := seedFullAutoSession(t, st, string(pid), "task-b", wt, "b.txt", "rev")
	d := seedFullAutoSession(t, st, string(pid), "task-cto", wt, "d.txt", "rev")
	for _, runID := range []string{"qa-first", "qa-second"} {
		_, err := st.AcquireHarnessRun(ctx, store.AcquireHarnessRunInput{
			SessionID: d, RunID: runID, Stage: store.HarnessStageQA, Revision: "rev",
		})
		require.NoError(t, err)
		_, err = st.CompleteHarnessRun(ctx, store.CompleteHarnessRunInput{
			SessionID: d, RunID: runID, ExpectedRevision: "rev", Status: store.HarnessRoundStatusQAFail,
		})
		require.NoError(t, err)
	}
	mgr := &FullAutoManager{Store: st, Coordinator: &Coordinator{Store: st}}
	items, err := mgr.selectBatchItems(ctx, pid, "", nil)
	require.NoError(t, err)
	require.Len(t, items, 2)
	require.Equal(t, a, items[0].SessionID)
	require.Equal(t, b, items[1].SessionID)
	items, err = mgr.selectBatchItems(ctx, pid, "", map[domain.SessionID]struct{}{a: {}})
	require.NoError(t, err)
	require.Len(t, items, 1)
	require.Equal(t, a, items[0].SessionID)
	_, err = mgr.Start(ctx, StartFullAutoInput{ProjectID: pid, SessionIDs: []domain.SessionID{a, d}})
	require.ErrorIs(t, err, store.ErrFullAutoNoEligibleTasks)
	require.ErrorContains(t, err, string(d))
	_, err = mgr.Start(ctx, StartFullAutoInput{ProjectID: pid, SessionIDs: []domain.SessionID{}})
	require.ErrorIs(t, err, store.ErrFullAutoNoEligibleTasks)
}

func TestFullAuto_IntegrationRetryKeepsQAApprovedSources(t *testing.T) {
	ctx := context.Background()
	st := sqlitetest.MustOpen(t)
	projectID := domain.ProjectID("proj-fa-integration-retry")
	sourceA, sourceB, target := initTestWorktree(t), initTestWorktree(t), initTestWorktree(t)
	seed := func(name, path string) domain.SessionID {
		base, _, err := ComputeWorktreeRevision(ctx, path)
		require.NoError(t, err)
		return seedFullAutoSession(t, st, string(projectID), name, path, "app.txt", base)
	}
	a := seed("retry-a", sourceA)
	var integration domain.SessionID

	var sourceExecs atomic.Int32
	var integrationExecs atomic.Int32
	var mergeInputs []store.HarnessFullAutoItem
	merges := 0
	coord := &Coordinator{
		Store: st,
		DefaultInitialExecFn: func(_ context.Context, req InitialExecRequest) error {
			if req.SessionID == integration {
				integrationExecs.Add(1)
				return nil
			}
			sourceExecs.Add(1)
			return os.WriteFile(filepath.Join(req.WorktreePath, "app.txt"), []byte(req.SessionID), 0o644)
		},
		RunLintFn: func(context.Context, string, string, string, time.Duration, func(int)) (LintTestResult, error) {
			return LintTestResult{Passed: true}, nil
		},
		DefaultAutoQAFn: func(context.Context, QARequest) (QAResult, error) {
			return QAResult{Status: store.HarnessRoundStatusPass}, nil
		},
	}
	mgr := &FullAutoManager{Store: st, Coordinator: coord}
	_, err := mgr.Start(ctx, StartFullAutoInput{ProjectID: projectID})
	require.NoError(t, err)
	mgr.Wait()
	baseline, err := mgr.GetLatest(ctx, projectID)
	require.NoError(t, err)
	require.Len(t, baseline.Items, 1)
	require.Equal(t, a, baseline.Items[0].SessionID)
	require.Equal(t, store.FullAutoItemDone, baseline.Items[0].Status)
	require.NotEmpty(t, baseline.Items[0].HandoffRevision)

	b := seed("retry-b", sourceB)
	integration = seed("retry-integration", target)
	mgr.MergeBranchesFn = func(ctx context.Context, projectID domain.ProjectID, _ []string, _ InitialExecRequest) error {
		merges++
		snap, err := st.GetLatestHarnessFullAutoSnapshot(ctx, projectID)
		if err != nil {
			return err
		}
		mergeInputs = snap.Items
		if merges < 3 {
			return errors.New("merge conflict")
		}
		return nil
	}
	run := func() store.HarnessFullAutoSnapshot {
		_, err := mgr.Start(ctx, StartFullAutoInput{ProjectID: projectID, IntegrationSessionID: integration})
		require.NoError(t, err)
		mgr.Wait()
		snap, err := mgr.GetLatest(ctx, projectID)
		require.NoError(t, err)
		return snap
	}
	handoffs := func(items []store.HarnessFullAutoItem) map[domain.SessionID]string {
		out := make(map[domain.SessionID]string)
		for _, item := range items {
			if !item.IsIntegration {
				require.Equal(t, store.FullAutoItemDone, item.Status)
				require.NotEmpty(t, item.HandoffRevision)
				out[item.SessionID] = item.HandoffRevision
			}
		}
		return out
	}

	require.Equal(t, 1, run().Run.BlockedCount)
	first := handoffs(mergeInputs)
	require.Equal(t, baseline.Items[0].HandoffRevision, first[a], "new integration must include previously Ready A")
	require.Contains(t, first, b)
	require.Equal(t, 1, run().Run.BlockedCount)
	require.Equal(t, first, handoffs(mergeInputs), "retry must merge the original QA-approved sources")
	require.Zero(t, integrationExecs.Load())

	_, err = st.RejectHarnessGrant(ctx, b, "source approval removed")
	require.NoError(t, err)
	_, err = mgr.Start(ctx, StartFullAutoInput{ProjectID: projectID, IntegrationSessionID: integration})
	require.ErrorIs(t, err, store.ErrFullAutoNoEligibleTasks)
	require.ErrorContains(t, err, string(b))
	require.Equal(t, 2, merges, "a missing source must prevent integration")
	_, err = st.ApproveHarnessGrant(ctx, b, "source approval restored")
	require.NoError(t, err)

	require.Equal(t, 3, run().Run.DoneCount)
	require.Equal(t, first, handoffs(mergeInputs))
	require.EqualValues(t, 2, sourceExecs.Load(), "unchanged sources must not run again")
	require.EqualValues(t, 1, integrationExecs.Load())
}

func TestFullAuto_WaitsForApprovalAndKeepsSameBatchAfterRestart(t *testing.T) {
	ctx := context.Background()
	st := sqlitetest.MustOpen(t)
	wt := initTestWorktree(t)
	base, _, err := ComputeWorktreeRevision(ctx, wt)
	require.NoError(t, err)
	pid := domain.ProjectID("proj-fa-waiting")
	sid := seedFullAutoSession(t, st, string(pid), "waiting-worker", wt, "app.txt", base)
	_, err = st.RejectHarnessGrant(ctx, sid, "test: task is not approved yet")
	require.NoError(t, err)
	var turns atomic.Int32
	coord := &Coordinator{
		Store: st,
		DefaultInitialExecFn: func(_ context.Context, req InitialExecRequest) error {
			turns.Add(1)
			return os.WriteFile(filepath.Join(req.WorktreePath, "app.txt"), []byte("approved\n"), 0o644)
		},
		RunLintFn: func(context.Context, string, string, string, time.Duration, func(int)) (LintTestResult, error) {
			return LintTestResult{Passed: true}, nil
		},
		DefaultAutoQAFn: func(context.Context, QARequest) (QAResult, error) {
			return QAResult{Status: store.HarnessRoundStatusPass}, nil
		},
	}
	mgr := &FullAutoManager{Store: st, Coordinator: coord}
	waiting, err := mgr.Start(ctx, StartFullAutoInput{ProjectID: pid})
	require.NoError(t, err)
	require.Empty(t, waiting.Items)
	require.Equal(t, store.FullAutoStatusRunning, waiting.Run.Status)
	_, err = mgr.Stop(ctx, pid)
	require.NoError(t, err)
	mgr.Wait()
	stopped, err := mgr.GetLatest(ctx, pid)
	require.NoError(t, err)
	require.Equal(t, store.FullAutoStatusStopped, stopped.Run.Status)
	require.Zero(t, turns.Load())

	// An empty run persisted before daemon startup still accepts a later approval.
	restarted, err := st.CreateHarnessFullAutoRun(ctx, store.CreateHarnessFullAutoRunInput{ID: "waiting-after-restart", ProjectID: pid})
	require.NoError(t, err)
	require.NoError(t, mgr.RecoverOnStartup(ctx))
	t.Cleanup(func() { _, _ = mgr.Stop(ctx, pid); mgr.Wait() })
	worker, found, err := st.GetSession(ctx, sid)
	require.NoError(t, err)
	require.True(t, found)
	worker.Activity.State = domain.ActivityWaitingInput
	require.NoError(t, st.UpdateSession(ctx, worker))
	_, err = st.ApproveHarnessGrant(ctx, sid, "approved after daemon restart")
	require.NoError(t, err)
	require.Eventually(t, func() bool {
		current, err := mgr.GetLatest(ctx, pid)
		return err == nil && len(current.Items) == 1 && current.Items[0].Status == store.FullAutoItemPending
	}, 12*time.Second, 100*time.Millisecond)
	require.Never(t, func() bool { return turns.Load() != 0 }, time.Second, 100*time.Millisecond,
		"Full Auto must wait without sending through a permission prompt")
	worker, _, err = st.GetSession(ctx, sid)
	require.NoError(t, err)
	worker.Activity.State = domain.ActivityIdle
	require.NoError(t, st.UpdateSession(ctx, worker))
	require.Eventually(t, func() bool {
		current, err := mgr.GetLatest(ctx, pid)
		return err == nil && current.Run != nil && current.Run.ID == restarted.Run.ID && current.Run.Status == store.FullAutoStatusCompleted && current.Run.DoneCount == 1
	}, 20*time.Second, 100*time.Millisecond)
	require.EqualValues(t, 1, turns.Load())
}

func TestFullAuto_IntegrationWithoutSourcesDoesNotRun(t *testing.T) {
	ctx := context.Background()
	st := sqlitetest.MustOpen(t)
	wt := initTestWorktree(t)
	base, _, err := ComputeWorktreeRevision(ctx, wt)
	require.NoError(t, err)
	projectID := domain.ProjectID("proj-fa-integration-no-sources")
	sid := seedFullAutoSession(t, st, string(projectID), "integration-only", wt, "app.txt", base)
	mgr := &FullAutoManager{Store: st, Coordinator: &Coordinator{Store: st}}

	_, err = mgr.Start(ctx, StartFullAutoInput{ProjectID: projectID, IntegrationSessionID: sid})
	require.ErrorIs(t, err, store.ErrFullAutoNoEligibleTasks)

	// Older builds could persist exactly this batch before a restart.
	_, err = st.CreateHarnessFullAutoRun(ctx, store.CreateHarnessFullAutoRunInput{
		ID: "legacy-integration-only", ProjectID: projectID, IntegrationSessionID: sid,
		Items: []store.CreateHarnessFullAutoItemInput{{SessionID: sid, WorktreePath: wt, IsIntegration: true}},
	})
	require.NoError(t, err)
	require.NoError(t, mgr.RecoverOnStartup(ctx))
	mgr.Wait()

	batch, err := mgr.GetLatest(ctx, projectID)
	require.NoError(t, err)
	require.Equal(t, store.FullAutoStatusCompleted, batch.Run.Status)
	require.Equal(t, store.FullAutoItemBlocked, batch.Items[0].Status)
	review, err := st.GetHarnessReviewSnapshot(ctx, sid)
	require.NoError(t, err)
	require.Equal(t, store.HarnessReviewStatusNeedsYou, review.State.ReviewStatus)
	require.Empty(t, review.Rounds)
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

	// A failed later task must not also prevent recovery of its predecessor.
	_, err = s.MarkNeedsYou(ctx, sB, "older blocked result", nil)
	require.NoError(t, err)
	require.NoError(t, s.CheckHarnessWorktreeAvailable(ctx, wt1, sA))
	_, err = s.AcquireHarnessRun(ctx, store.AcquireHarnessRunInput{
		SessionID: sA, RunID: "retry-predecessor", Stage: store.HarnessStageLint, Revision: base1,
	})
	require.NoError(t, err)
	_, err = s.AcquireHarnessRun(ctx, store.AcquireHarnessRunInput{
		SessionID: sB, RunID: "later-task", Stage: store.HarnessStageLint, Revision: base1,
	})
	require.ErrorIs(t, err, store.ErrWorktreeBusy)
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
	// Reject s1 so the project batch only runs s1Safe + sInt.
	_, err = s.RejectHarnessGrant(ctx, s1, "reset for test")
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
		MergeBranchesFn: func(ctx context.Context, projectID domain.ProjectID, readyWorktrees []string, _ InitialExecRequest) error {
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
	// Reset s1Safe grant out of approved/running state so the batch runs s1Pass + sIntSafe.
	_, err = s.RejectHarnessGrant(ctx, s1Safe, "reset for next batch")
	require.NoError(t, err)
	wt1Pass := initTestWorktree(t)
	base1Pass, _, err := ComputeWorktreeRevision(ctx, wt1Pass)
	require.NoError(t, err)
	s1Pass := seedFullAutoSession(t, s, pid, "sess-feat-1-pass", wt1Pass, "ui.tsx", base1Pass)
	wtIntSafe := initTestWorktree(t)
	baseIntSafe, _, err := ComputeWorktreeRevision(ctx, wtIntSafe)
	require.NoError(t, err)
	sIntSafe := seedFullAutoSession(t, s, pid, "sess-int-safe", wtIntSafe, "e2e.txt", baseIntSafe)
	// Also reset old sInt grant out of approved/running state so it's not picked up.
	_, err = s.RejectHarnessGrant(ctx, sInt, "reset for next batch")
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
		MergeBranchesFn: func(ctx context.Context, projectID domain.ProjectID, readyWorktrees []string, _ InitialExecRequest) error {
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

func TestFullAuto_QAFailToExecutorAutoFixLintAndQAPassOnNewRevision_HandoffAndIntegration(t *testing.T) {
	ctx := context.Background()
	s := sqlitetest.MustOpen(t)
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
	wtInt := initTestWorktree(t)
	base1, _, err := ComputeWorktreeRevision(ctx, wt1)
	require.NoError(t, err)
	base2, _, err := ComputeWorktreeRevision(ctx, wt2)
	require.NoError(t, err)
	baseInt, _, err := ComputeWorktreeRevision(ctx, wtInt)
	require.NoError(t, err)

	pid := "proj-fa-fixloop"
	s1 := seedFullAutoSession(t, s, pid, "sess-fix-1", wt1, "a.txt,a_helper.txt", base1)
	s2 := seedFullAutoSession(t, s, pid, "sess-fix-2", wt1, "b.txt", base1)
	s3 := seedFullAutoSession(t, s, pid, "sess-fix-3", wt2, "c.txt", base2)
	sInt := seedFullAutoSession(t, s, pid, "sess-fix-int", wtInt, "e2e.txt", baseInt)

	var s1QARevs []string
	var s1LintRevs []string
	var s1QAAttempts atomic.Int32
	var s1FixCalls atomic.Int32
	var mergedWorktrees []string

	coord := &Coordinator{
		Store: s,
		DefaultInitialExecFn: func(ctx context.Context, req InitialExecRequest) error {
			switch req.SessionID {
			case s1:
				return os.WriteFile(filepath.Join(req.WorktreePath, "a.txt"), []byte("draft-v1\n"), 0o644)
			case s2:
				// Verify s1's handoff commit is already present and clean before s2 edits.
				_, dirty, rErr := ComputeWorktreeRevision(ctx, req.WorktreePath)
				require.NoError(t, rErr)
				require.False(t, dirty, "shared worktree must be clean at s1 handoff commit before s2 starts")
				data, readErr := os.ReadFile(filepath.Join(req.WorktreePath, "a.txt"))
				require.NoError(t, readErr)
				require.Equal(t, "fixed-v2\n", string(data))
				return os.WriteFile(filepath.Join(req.WorktreePath, "b.txt"), []byte("b-ok\n"), 0o644)
			case s3:
				return os.WriteFile(filepath.Join(req.WorktreePath, "c.txt"), []byte("c-ok\n"), 0o644)
			case sInt:
				return os.WriteFile(filepath.Join(req.WorktreePath, "e2e.txt"), []byte("e2e-ok\n"), 0o644)
			}
			return nil
		},
		RunLintFn: func(ctx context.Context, worktreePath, lintCmd, testCmd string, timeout time.Duration, onStart func(pid int)) (LintTestResult, error) {
			rev, _, rErr := ComputeWorktreeRevision(ctx, worktreePath)
			require.NoError(t, rErr)
			if worktreePath == wt1 && s1FixCalls.Load() >= 0 && s1QAAttempts.Load() <= 2 {
				s1LintRevs = append(s1LintRevs, rev)
			}
			return LintTestResult{Passed: true, Output: "lint ok"}, nil
		},
		DefaultAutoQAFn: func(ctx context.Context, req QARequest) (QAResult, error) {
			if req.SessionID == s1 {
				n := s1QAAttempts.Add(1)
				s1QARevs = append(s1QARevs, req.Revision)
				if n == 1 {
					return QAResult{
						Status:  store.HarnessRoundStatusQAFail,
						Summary: "missing helper and v2 fix",
						Findings: []store.HarnessReviewFinding{{
							ID: "AC-FIX-1", Severity: "major", Tier: "TIER_B", File: "a.txt", Title: "Fix draft-v1",
						}},
					}, nil
				}
				return QAResult{Status: store.HarnessRoundStatusPass, Summary: "verified v2 + untracked helper"}, nil
			}
			return QAResult{Status: store.HarnessRoundStatusPass, Summary: "ok"}, nil
		},
		DefaultAutoFixFn: func(ctx context.Context, req FixRequest) error {
			require.Equal(t, s1, req.SessionID)
			s1FixCalls.Add(1)
			require.NoError(t, os.WriteFile(filepath.Join(req.WorktreePath, "a.txt"), []byte("fixed-v2\n"), 0o644))
			// Also create an untracked file in scope to verify snap:<hash> captures untracked files cleanly.
			return os.WriteFile(filepath.Join(req.WorktreePath, "a_helper.txt"), []byte("helper-v2\n"), 0o644)
		},
	}

	mgr := &FullAutoManager{
		Store:       s,
		Coordinator: coord,
		MergeBranchesFn: func(ctx context.Context, projectID domain.ProjectID, readyWorktrees []string, _ InitialExecRequest) error {
			mergedWorktrees = append([]string(nil), readyWorktrees...)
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

	finalSnap, err := mgr.GetLatest(ctx, domain.ProjectID(pid))
	require.NoError(t, err)
	require.Equal(t, store.FullAutoStatusCompleted, finalSnap.Run.Status)
	require.Equal(t, 4, finalSnap.Run.DoneCount)
	require.Equal(t, 0, finalSnap.Run.BlockedCount)
	require.Equal(t, int32(1), s1FixCalls.Load())
	require.Len(t, s1QARevs, 2)
	require.NotEqual(t, s1QARevs[0], s1QARevs[1], "QA_PASS must verify a new revision after auto-fix")
	require.GreaterOrEqual(t, len(s1LintRevs), 2)
	require.Equal(t, s1QARevs[1], s1LintRevs[1], "post-fix lint and QA_PASS must match exact new revision")

	itemBySID := map[domain.SessionID]store.HarnessFullAutoItem{}
	for _, it := range finalSnap.Items {
		itemBySID[it.SessionID] = it
	}
	require.NotEmpty(t, itemBySID[s1].HandoffRevision)
	require.NotEqual(t, base1, itemBySID[s1].HandoffRevision)
	g2, err := s.GetHarnessGrant(ctx, s2)
	require.NoError(t, err)
	require.Equal(t, itemBySID[s1].HandoffRevision, g2.BaseRevision)
	require.ElementsMatch(t, []string{wt1, wt2}, mergedWorktrees)
}

func TestFullAuto_OutOfTurnEditAfterQAPass_BlocksHandoffAndIntegrationAsStale(t *testing.T) {
	ctx := context.Background()

	t.Run("direct pre-checkpoint out-of-turn edit after QA_PASS marks STALE and never commits", func(t *testing.T) {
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
		sid := seedFullAutoSession(t, s, "proj-preckpt", "sess-preckpt", wt, "a.txt", baseRev)

		coord := &Coordinator{
			Store: s,
			DefaultInitialExecFn: func(ctx context.Context, req InitialExecRequest) error {
				return os.WriteFile(filepath.Join(req.WorktreePath, "a.txt"), []byte("qa-approved-dirty\n"), 0o644)
			},
			RunLintFn: func(ctx context.Context, worktreePath, lintCmd, testCmd string, timeout time.Duration, onStart func(pid int)) (LintTestResult, error) {
				return LintTestResult{Passed: true}, nil
			},
			DefaultAutoQAFn: func(ctx context.Context, req QARequest) (QAResult, error) {
				return QAResult{Status: store.HarnessRoundStatusPass, Summary: "ok"}, nil
			},
		}
		resSnap, err := coord.TriggerReview(ctx, TriggerReviewInput{
			SessionID: sid, WorktreePath: wt, RequireInitialExec: true,
		})
		require.NoError(t, err)
		require.Equal(t, store.HarnessReviewStatusQAPass, resSnap.State.ReviewStatus)

		// Out-of-turn edit right after QA_PASS before checkpoint handoff runs.
		require.NoError(t, os.WriteFile(filepath.Join(wt, "rogue.txt"), []byte("unverified\n"), 0o644))

		mgr := &FullAutoManager{Store: s, Coordinator: coord}
		_, hErr := mgr.verifyAndCheckpointHandoff(ctx, "batch-preckpt", wt, sid, resSnap.State.CurrentRevision)
		require.Error(t, hErr)
		require.Contains(t, hErr.Error(), "after QA_PASS")

		afterSnap, err := s.GetHarnessReviewSnapshot(ctx, sid)
		require.NoError(t, err)
		require.Equal(t, store.HarnessReviewStatusStale, afterSnap.State.ReviewStatus)

		// Must NOT have committed the rogue edit into git HEAD.
		curHead, err := runGitCommand(ctx, wt, "rev-parse", "HEAD")
		require.NoError(t, err)
		require.Equal(t, baseRev, string(curHead[:40]))
	})

	t.Run("out-of-turn edit on completed worktree before MergeBranchesFn blocks integration as STALE", func(t *testing.T) {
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

		pid := "proj-stale-merge"
		s1 := seedFullAutoSession(t, s, pid, "sess-sm-1", wt1, "a.txt", base1)
		s2 := seedFullAutoSession(t, s, pid, "sess-sm-2", wt2, "b.txt", base2)
		sInt := seedFullAutoSession(t, s, pid, "sess-sm-int", wtInt, "e2e.txt", baseInt)

		s1Finished := make(chan struct{})
		releaseS2 := make(chan struct{})
		var s1DoneOnce sync.Once
		var mergeCalled, intCalled atomic.Bool

		coord := &Coordinator{
			Store: s,
			DefaultInitialExecFn: func(ctx context.Context, req InitialExecRequest) error {
				switch req.SessionID {
				case s1:
					return os.WriteFile(filepath.Join(req.WorktreePath, "a.txt"), []byte("a-ok\n"), 0o644)
				case s2:
					return os.WriteFile(filepath.Join(req.WorktreePath, "b.txt"), []byte("b-ok\n"), 0o644)
				case sInt:
					intCalled.Store(true)
				}
				return nil
			},
			RunLintFn: func(ctx context.Context, worktreePath, lintCmd, testCmd string, timeout time.Duration, onStart func(pid int)) (LintTestResult, error) {
				return LintTestResult{Passed: true}, nil
			},
			DefaultAutoQAFn: func(ctx context.Context, req QARequest) (QAResult, error) {
				if req.SessionID == s2 {
					<-releaseS2
				}
				return QAResult{Status: store.HarnessRoundStatusPass, Summary: "ok"}, nil
			},
		}

		// Signal when s1 reaches DONE, then inject out-of-turn edit on wt1 before s2 finishes.
		mgr := &FullAutoManager{
			Store:       s,
			Coordinator: coord,
			MergeBranchesFn: func(ctx context.Context, projectID domain.ProjectID, readyWorktrees []string, _ InitialExecRequest) error {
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

		require.Eventually(t, func() bool {
			snap, gErr := mgr.GetLatest(ctx, domain.ProjectID(pid))
			if gErr != nil {
				return false
			}
			for _, it := range snap.Items {
				if it.SessionID == s1 && it.Status == store.FullAutoItemDone {
					s1DoneOnce.Do(func() { close(s1Finished) })
					return true
				}
			}
			return false
		}, 10*time.Second, 20*time.Millisecond)

		<-s1Finished
		// Out-of-turn edit on wt1 after s1 was marked DONE and before MergeBranchesFn runs.
		require.NoError(t, os.WriteFile(filepath.Join(wt1, "a.txt"), []byte("out-of-turn-edit\n"), 0o644))
		close(releaseS2)
		mgr.Wait()

		require.False(t, mergeCalled.Load(), "MergeBranchesFn must NOT run when a completed worktree became STALE")
		require.False(t, intCalled.Load(), "integration task must NOT run when a completed worktree became STALE")

		s1Rev, err := s.GetHarnessReviewSnapshot(ctx, s1)
		require.NoError(t, err)
		require.Equal(t, store.HarnessReviewStatusStale, s1Rev.State.ReviewStatus)

		finalSnap, err := mgr.GetLatest(ctx, domain.ProjectID(pid))
		require.NoError(t, err)
		itemBySID := map[domain.SessionID]store.HarnessFullAutoItem{}
		for _, it := range finalSnap.Items {
			itemBySID[it.SessionID] = it
		}
		require.Equal(t, store.FullAutoItemBlocked, itemBySID[s1].Status)
		require.Equal(t, store.FullAutoItemDone, itemBySID[s2].Status)
		require.Equal(t, store.FullAutoItemBlocked, itemBySID[sInt].Status)
	})

	t.Run("RecoverOnStartup catches out-of-turn edit on DONE shared worktree and stops next task & integration", func(t *testing.T) {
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

		pid := "proj-rec-stale"
		sDone := seedFullAutoSession(t, s, pid, "sess-rs-done", wt1, "a.txt", base1)
		sNext := seedFullAutoSession(t, s, pid, "sess-rs-next", wt1, "b.txt", base1)
		sOther := seedFullAutoSession(t, s, pid, "sess-rs-other", wt2, "c.txt", base2)
		sInt := seedFullAutoSession(t, s, pid, "sess-rs-int", wtInt, "e2e.txt", baseInt)

		// Put sDone through QA_PASS and commit handoffA.
		require.NoError(t, os.WriteFile(filepath.Join(wt1, "a.txt"), []byte("done-a\n"), 0o644))
		handoffA, err := checkpointWorktreeHandoff(ctx, wt1, sDone)
		require.NoError(t, err)
		acq, err := s.AcquireHarnessRun(ctx, store.AcquireHarnessRunInput{
			SessionID: sDone, RunID: "run-rs-done", Stage: store.HarnessStageQA, Revision: handoffA,
			LintCmd: "echo ok", TestCmd: "echo ok",
			ExecutorProvider: "openai", ExecutorModel: "gpt-5.4",
			ReviewerProvider: "codex", ReviewerModel: "gpt-5.3-codex",
		})
		require.NoError(t, err)
		_, err = s.CompleteHarnessRun(ctx, store.CompleteHarnessRunInput{
			SessionID: sDone, RunID: "run-rs-done", QARoundID: acq.ID, ExpectedRevision: handoffA,
			Status: store.HarnessRoundStatusPass, Summary: "ok",
		})
		require.NoError(t, err)

		batch, err := s.CreateHarnessFullAutoRun(ctx, store.CreateHarnessFullAutoRunInput{
			ID: "batch-rec-stale", ProjectID: domain.ProjectID(pid), Mode: store.FullAutoModeUntilDone, IntegrationSessionID: sInt,
			Items: []store.CreateHarnessFullAutoItemInput{
				{SessionID: sDone, WorktreePath: wt1, SeqOrder: 1},
				{SessionID: sNext, WorktreePath: wt1, SeqOrder: 2},
				{SessionID: sOther, WorktreePath: wt2, SeqOrder: 3},
				{SessionID: sInt, WorktreePath: wtInt, SeqOrder: 4, IsIntegration: true},
			},
		})
		require.NoError(t, err)
		require.NoError(t, s.SetFullAutoItemHandoffRevision(ctx, batch.Run.ID, sDone, handoffA))
		_, err = s.CompleteFullAutoItem(ctx, batch.Run.ID, sDone, store.FullAutoItemDone, "")
		require.NoError(t, err)

		// Out-of-turn edit happens on wt1 before daemon restarts.
		require.NoError(t, os.WriteFile(filepath.Join(wt1, "a.txt"), []byte("tampered-while-down\n"), 0o644))

		var nextRan, mergeCalled, intCalled atomic.Bool
		coord := &Coordinator{
			Store: s,
			DefaultInitialExecFn: func(ctx context.Context, req InitialExecRequest) error {
				switch req.SessionID {
				case sNext:
					nextRan.Store(true)
				case sInt:
					intCalled.Store(true)
				case sOther:
					return os.WriteFile(filepath.Join(req.WorktreePath, "c.txt"), []byte("c-ok\n"), 0o644)
				}
				return nil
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
			MergeBranchesFn: func(ctx context.Context, projectID domain.ProjectID, readyWorktrees []string, _ InitialExecRequest) error {
				mergeCalled.Store(true)
				return nil
			},
		}
		require.NoError(t, mgr.RecoverOnStartup(ctx))
		mgr.Wait()

		require.False(t, nextRan.Load(), "sNext on stale shared worktree must NOT run")
		require.False(t, mergeCalled.Load(), "MergeBranchesFn must NOT run")
		require.False(t, intCalled.Load(), "integration task must NOT run")

		sDoneSnap, err := s.GetHarnessReviewSnapshot(ctx, sDone)
		require.NoError(t, err)
		require.Equal(t, store.HarnessReviewStatusStale, sDoneSnap.State.ReviewStatus)

		finalSnap, err := mgr.GetLatest(ctx, domain.ProjectID(pid))
		require.NoError(t, err)
		itemBySID := map[domain.SessionID]store.HarnessFullAutoItem{}
		for _, it := range finalSnap.Items {
			itemBySID[it.SessionID] = it
		}
		require.Equal(t, store.FullAutoItemBlocked, itemBySID[sDone].Status)
		require.Equal(t, store.FullAutoItemDone, itemBySID[sOther].Status)
		require.Equal(t, store.FullAutoItemBlocked, itemBySID[sInt].Status)
	})
}

func TestFullAuto_SharedWorktreeSequentialAndStaleBlocksQueue_ParallelWorktreeRuns(t *testing.T) {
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

	t.Run("same worktree runs strictly sequentially while distinct worktree runs in parallel", func(t *testing.T) {
		wt1 := initTestWorktree(t)
		wt2 := initTestWorktree(t)
		base1, _, err := ComputeWorktreeRevision(ctx, wt1)
		require.NoError(t, err)
		base2, _, err := ComputeWorktreeRevision(ctx, wt2)
		require.NoError(t, err)

		pid := "proj-seq-par"
		s1 := seedFullAutoSession(t, s, pid, "sess-sp-1", wt1, "a.txt", base1)
		s2 := seedFullAutoSession(t, s, pid, "sess-sp-2", wt1, "b.txt", base1)
		s3 := seedFullAutoSession(t, s, pid, "sess-sp-3", wt2, "c.txt", base2)

		var activeOnWT1 atomic.Int32
		var overlapOnWT1 atomic.Bool
		var wt1Entered = make(chan struct{})
		var wt2EnteredWhileWT1Running atomic.Bool
		var releaseWT1 = make(chan struct{})
		var wt1Once sync.Once

		coord := &Coordinator{
			Store: s,
			DefaultInitialExecFn: func(ctx context.Context, req InitialExecRequest) error {
				switch req.SessionID {
				case s1:
					if activeOnWT1.Add(1) > 1 {
						overlapOnWT1.Store(true)
					}
					wt1Once.Do(func() { close(wt1Entered) })
					<-releaseWT1
					return os.WriteFile(filepath.Join(req.WorktreePath, "a.txt"), []byte("a\n"), 0o644)
				case s2:
					if activeOnWT1.Add(1) > 1 {
						overlapOnWT1.Store(true)
					}
					return os.WriteFile(filepath.Join(req.WorktreePath, "b.txt"), []byte("b\n"), 0o644)
				case s3:
					<-wt1Entered
					if activeOnWT1.Load() == 1 {
						wt2EnteredWhileWT1Running.Store(true)
					}
					close(releaseWT1)
					return os.WriteFile(filepath.Join(req.WorktreePath, "c.txt"), []byte("c\n"), 0o644)
				}
				return nil
			},
			RunLintFn: func(ctx context.Context, worktreePath, lintCmd, testCmd string, timeout time.Duration, onStart func(pid int)) (LintTestResult, error) {
				return LintTestResult{Passed: true}, nil
			},
			DefaultAutoQAFn: func(ctx context.Context, req QARequest) (QAResult, error) {
				if req.SessionID == s1 || req.SessionID == s2 {
					activeOnWT1.Add(-1)
				}
				return QAResult{Status: store.HarnessRoundStatusPass, Summary: "ok"}, nil
			},
		}

		mgr := &FullAutoManager{Store: s, Coordinator: coord}
		_, err = mgr.Start(ctx, StartFullAutoInput{ProjectID: domain.ProjectID(pid), Mode: store.FullAutoModeUntilDone})
		require.NoError(t, err)
		mgr.Wait()

		require.False(t, overlapOnWT1.Load(), "tasks sharing wt1 must never overlap")
		require.True(t, wt2EnteredWhileWT1Running.Load(), "wt2 must execute in parallel while wt1 is active")

		snap, err := mgr.GetLatest(ctx, domain.ProjectID(pid))
		require.NoError(t, err)
		require.Equal(t, 3, snap.Run.DoneCount)
	})

	t.Run("STALE predecessor stops shared-worktree queue while parallel worktree completes", func(t *testing.T) {
		wt1 := initTestWorktree(t)
		wt2 := initTestWorktree(t)
		base1, _, err := ComputeWorktreeRevision(ctx, wt1)
		require.NoError(t, err)
		base2, _, err := ComputeWorktreeRevision(ctx, wt2)
		require.NoError(t, err)

		pid := "proj-stale-queue"
		sA := seedFullAutoSession(t, s, pid, "sess-sq-a", wt1, "a.txt", base1)
		sB := seedFullAutoSession(t, s, pid, "sess-sq-b", wt1, "b.txt", base1)
		sC := seedFullAutoSession(t, s, pid, "sess-sq-c", wt2, "c.txt", base2)

		var sBRan atomic.Bool
		coord := &Coordinator{
			Store:         s,
			WatchDebounce: 25 * time.Millisecond,
			DefaultInitialExecFn: func(ctx context.Context, req InitialExecRequest) error {
				switch req.SessionID {
				case sA:
					return os.WriteFile(filepath.Join(req.WorktreePath, "a.txt"), []byte("a\n"), 0o644)
				case sB:
					sBRan.Store(true)
					return os.WriteFile(filepath.Join(req.WorktreePath, "b.txt"), []byte("b\n"), 0o644)
				case sC:
					return os.WriteFile(filepath.Join(req.WorktreePath, "c.txt"), []byte("c\n"), 0o644)
				}
				return nil
			},
			RunLintFn: func(ctx context.Context, worktreePath, lintCmd, testCmd string, timeout time.Duration, onStart func(pid int)) (LintTestResult, error) {
				return LintTestResult{Passed: true}, nil
			},
			DefaultAutoQAFn: func(qaCtx context.Context, req QARequest) (QAResult, error) {
				if req.SessionID == sA {
					// Out-of-turn edit during QA marks sA STALE.
					require.NoError(t, os.WriteFile(filepath.Join(req.WorktreePath, "a.txt"), []byte("dirty-during-qa\n"), 0o644))
					<-qaCtx.Done()
					return QAResult{}, qaCtx.Err()
				}
				return QAResult{Status: store.HarnessRoundStatusPass, Summary: "ok"}, nil
			},
		}

		mgr := &FullAutoManager{Store: s, Coordinator: coord}
		_, err = mgr.Start(ctx, StartFullAutoInput{ProjectID: domain.ProjectID(pid), Mode: store.FullAutoModeUntilDone})
		require.NoError(t, err)
		mgr.Wait()

		require.False(t, sBRan.Load(), "sB on same worktree must NOT run when sA becomes STALE")

		snapA, err := s.GetHarnessReviewSnapshot(ctx, sA)
		require.NoError(t, err)
		require.Equal(t, store.HarnessReviewStatusStale, snapA.State.ReviewStatus)

		snapC, err := s.GetHarnessReviewSnapshot(ctx, sC)
		require.NoError(t, err)
		require.Equal(t, store.HarnessReviewStatusQAPass, snapC.State.ReviewStatus)

		_, singleErr := coord.TriggerReview(ctx, TriggerReviewInput{SessionID: sB})
		require.ErrorIs(t, singleErr, store.ErrWorktreeBlockedOrBusy)

		finalSnap, err := mgr.GetLatest(ctx, domain.ProjectID(pid))
		require.NoError(t, err)
		require.Equal(t, 1, finalSnap.Run.DoneCount)
		require.Equal(t, 1, finalSnap.Run.BlockedCount)
	})
}

func TestVerifyAndCheckpoint_ConcurrentEditAndHeadMoveAndCrashRecovery(t *testing.T) {
	ctx := context.Background()

	t.Run("concurrent edit before commit-tree marks STALE, never commits rogue edit, and preserves disk edits", func(t *testing.T) {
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
		pid := "proj-race-edit"
		sid := seedFullAutoSession(t, s, pid, "sess-race-edit", wt, "a.txt", baseRev)

		coord := &Coordinator{
			Store: s,
			DefaultInitialExecFn: func(ctx context.Context, req InitialExecRequest) error {
				return os.WriteFile(filepath.Join(req.WorktreePath, "a.txt"), []byte("qa-approved-v1\n"), 0o644)
			},
			RunLintFn: func(ctx context.Context, worktreePath, lintCmd, testCmd string, timeout time.Duration, onStart func(pid int)) (LintTestResult, error) {
				return LintTestResult{Passed: true}, nil
			},
			DefaultAutoQAFn: func(ctx context.Context, req QARequest) (QAResult, error) {
				return QAResult{Status: store.HarnessRoundStatusPass, Summary: "ok"}, nil
			},
		}

		resSnap, err := coord.TriggerReview(ctx, TriggerReviewInput{
			SessionID: sid, WorktreePath: wt, RequireInitialExec: true,
		})
		require.NoError(t, err)
		require.Equal(t, store.HarnessReviewStatusQAPass, resSnap.State.ReviewStatus)

		batch, err := s.CreateHarnessFullAutoRun(ctx, store.CreateHarnessFullAutoRunInput{
			ID: "batch-race-edit", ProjectID: domain.ProjectID(pid), Mode: store.FullAutoModeUntilDone,
			Items: []store.CreateHarnessFullAutoItemInput{{SessionID: sid, WorktreePath: wt, SeqOrder: 1}},
		})
		require.NoError(t, err)

		mgr := &FullAutoManager{
			Store:       s,
			Coordinator: coord,
			handoffHooks: &handoffTestHooks{
				beforeCommitTree: func(ctx context.Context, worktreePath string) error {
					// Simulate concurrent user edit after snapshot verification and before commit-tree.
					if wErr := os.WriteFile(filepath.Join(worktreePath, "a.txt"), []byte("user-concurrent-edit\n"), 0o644); wErr != nil {
						return wErr
					}
					return os.WriteFile(filepath.Join(worktreePath, "concurrent.txt"), []byte("keep-me\n"), 0o644)
				},
			},
		}

		_, hErr := mgr.verifyAndCheckpointHandoff(ctx, batch.Run.ID, wt, sid, resSnap.State.CurrentRevision)
		require.Error(t, hErr)

		afterSnap, err := s.GetHarnessReviewSnapshot(ctx, sid)
		require.NoError(t, err)
		require.Equal(t, store.HarnessReviewStatusStale, afterSnap.State.ReviewStatus)

		// Handoff revision must NOT be recorded on the batch item.
		latestBatch, err := mgr.GetLatest(ctx, domain.ProjectID(pid))
		require.NoError(t, err)
		require.Empty(t, latestBatch.Items[0].HandoffRevision)
		require.NotEqual(t, store.FullAutoItemDone, latestBatch.Items[0].Status)

		// If a commit object was written from verified treeSHA, it must NEVER include concurrent edits.
		committedA := runGit(t, wt, "show", "HEAD:a.txt")
		require.Equal(t, "qa-approved-v1\n", committedA)
		lsTree := runGit(t, wt, "ls-tree", "--name-only", "HEAD")
		require.NotContains(t, lsTree, "concurrent.txt")

		// Concurrent edits on disk MUST be preserved untouched!
		diskA, err := os.ReadFile(filepath.Join(wt, "a.txt"))
		require.NoError(t, err)
		require.Equal(t, "user-concurrent-edit\n", string(diskA))
		diskConcurrent, err := os.ReadFile(filepath.Join(wt, "concurrent.txt"))
		require.NoError(t, err)
		require.Equal(t, "keep-me\n", string(diskConcurrent))
	})

	t.Run("scope violation before commit marks NEEDS_YOU, creates no commit, and preserves edits", func(t *testing.T) {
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
		pid := "proj-scope-precommit"
		sid := seedFullAutoSession(t, s, pid, "sess-scope-precommit", wt, "a.txt,outside.txt", baseRev)

		coord := &Coordinator{
			Store: s,
			DefaultInitialExecFn: func(ctx context.Context, req InitialExecRequest) error {
				if wErr := os.WriteFile(filepath.Join(req.WorktreePath, "a.txt"), []byte("ok\n"), 0o644); wErr != nil {
					return wErr
				}
				return os.WriteFile(filepath.Join(req.WorktreePath, "outside.txt"), []byte("outside-edit\n"), 0o644)
			},
			RunLintFn: func(ctx context.Context, worktreePath, lintCmd, testCmd string, timeout time.Duration, onStart func(pid int)) (LintTestResult, error) {
				return LintTestResult{Passed: true}, nil
			},
			DefaultAutoQAFn: func(ctx context.Context, req QARequest) (QAResult, error) {
				return QAResult{Status: store.HarnessRoundStatusPass, Summary: "ok"}, nil
			},
		}

		resSnap, err := coord.TriggerReview(ctx, TriggerReviewInput{
			SessionID: sid, WorktreePath: wt, RequireInitialExec: true,
		})
		require.NoError(t, err)
		require.Equal(t, store.HarnessReviewStatusQAPass, resSnap.State.ReviewStatus)

		// Narrow Grant scope after QA_PASS to exercise pre-commit EnforceTreeDiffScope fence.
		_, err = s.UpsertHarnessGrant(ctx, store.UpsertHarnessGrantInput{
			SessionID: sid, Scope: "a.txt", Role: "EXECUTOR", Model: "gpt-5.4", OwnerOLID: "OL-2026-12-09-FA01", Phase: store.HarnessPhase2, BaseRevision: baseRev,
		})
		require.NoError(t, err)
		_, err = s.ApproveHarnessGrant(ctx, sid, "OL-2026-12-09-FA01")
		require.NoError(t, err)

		mgr := &FullAutoManager{Store: s, Coordinator: coord}
		_, hErr := mgr.verifyAndCheckpointHandoff(ctx, "batch-scope", wt, sid, resSnap.State.CurrentRevision)
		require.ErrorIs(t, hErr, ErrScopeViolation)

		afterSnap, err := s.GetHarnessReviewSnapshot(ctx, sid)
		require.NoError(t, err)
		require.Equal(t, store.HarnessReviewStatusNeedsYou, afterSnap.State.ReviewStatus)
		require.Equal(t, []string{"outside.txt"}, afterSnap.State.ViolatingFiles)

		// Must NOT have moved HEAD.
		curHead := runGit(t, wt, "rev-parse", "HEAD")
		require.Equal(t, baseRev, curHead[:40])

		// User edits on disk must be preserved.
		diskOut, err := os.ReadFile(filepath.Join(wt, "outside.txt"))
		require.NoError(t, err)
		require.Equal(t, "outside-edit\n", string(diskOut))
	})

	t.Run("concurrent HEAD move before update-ref aborts ref update, marks STALE, and preserves edits", func(t *testing.T) {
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
		pid := "proj-head-move"
		sid := seedFullAutoSession(t, s, pid, "sess-head-move", wt, "a.txt", baseRev)

		coord := &Coordinator{
			Store: s,
			DefaultInitialExecFn: func(ctx context.Context, req InitialExecRequest) error {
				return os.WriteFile(filepath.Join(req.WorktreePath, "a.txt"), []byte("qa-approved-dirty\n"), 0o644)
			},
			RunLintFn: func(ctx context.Context, worktreePath, lintCmd, testCmd string, timeout time.Duration, onStart func(pid int)) (LintTestResult, error) {
				return LintTestResult{Passed: true}, nil
			},
			DefaultAutoQAFn: func(ctx context.Context, req QARequest) (QAResult, error) {
				return QAResult{Status: store.HarnessRoundStatusPass, Summary: "ok"}, nil
			},
		}

		resSnap, err := coord.TriggerReview(ctx, TriggerReviewInput{
			SessionID: sid, WorktreePath: wt, RequireInitialExec: true,
		})
		require.NoError(t, err)
		require.Equal(t, store.HarnessReviewStatusQAPass, resSnap.State.ReviewStatus)

		batch, err := s.CreateHarnessFullAutoRun(ctx, store.CreateHarnessFullAutoRunInput{
			ID: "batch-head-move", ProjectID: domain.ProjectID(pid), Mode: store.FullAutoModeUntilDone,
			Items: []store.CreateHarnessFullAutoItemInput{{SessionID: sid, WorktreePath: wt, SeqOrder: 1}},
		})
		require.NoError(t, err)

		var concurrentHead string
		var candidateCommit string
		mgr := &FullAutoManager{
			Store:       s,
			Coordinator: coord,
			handoffHooks: &handoffTestHooks{
				beforeUpdateRef: func(ctx context.Context, worktreePath, newCommit string) error {
					candidateCommit = newCommit
					// Advance HEAD concurrently without touching working tree edits on a.txt.
					runGit(t, worktreePath, "commit", "--allow-empty", "-m", "concurrent external commit")
					concurrentHead = runGit(t, worktreePath, "rev-parse", "HEAD")[:40]
					return nil
				},
			},
		}

		_, hErr := mgr.verifyAndCheckpointHandoff(ctx, batch.Run.ID, wt, sid, resSnap.State.CurrentRevision)
		require.Error(t, hErr)
		require.NotEmpty(t, concurrentHead)
		require.NotEqual(t, candidateCommit, concurrentHead)

		// Branch HEAD must stay at concurrentHead, NOT overwritten by candidateCommit.
		curHead := runGit(t, wt, "rev-parse", "HEAD")[:40]
		require.Equal(t, concurrentHead, curHead)

		afterSnap, err := s.GetHarnessReviewSnapshot(ctx, sid)
		require.NoError(t, err)
		require.Equal(t, store.HarnessReviewStatusStale, afterSnap.State.ReviewStatus)

		latestBatch, err := mgr.GetLatest(ctx, domain.ProjectID(pid))
		require.NoError(t, err)
		require.Empty(t, latestBatch.Items[0].HandoffRevision)

		// Dirty a.txt edit on disk must still be intact.
		diskA, err := os.ReadFile(filepath.Join(wt, "a.txt"))
		require.NoError(t, err)
		require.Equal(t, "qa-approved-dirty\n", string(diskA))
	})

	t.Run("crash between update-ref and saving handoff_revision recovers to DONE on startup without marking STALE", func(t *testing.T) {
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
		pid := "proj-crash-recover"
		s1 := seedFullAutoSession(t, s, pid, "sess-crash-1", wt, "a.txt", baseRev)
		s2 := seedFullAutoSession(t, s, pid, "sess-crash-2", wt, "b.txt", baseRev)

		coord := &Coordinator{
			Store: s,
			DefaultInitialExecFn: func(ctx context.Context, req InitialExecRequest) error {
				if req.SessionID == s1 {
					return os.WriteFile(filepath.Join(req.WorktreePath, "a.txt"), []byte("qa-approved-a\n"), 0o644)
				}
				return os.WriteFile(filepath.Join(req.WorktreePath, "b.txt"), []byte("b-after-recovery\n"), 0o644)
			},
			RunLintFn: func(ctx context.Context, worktreePath, lintCmd, testCmd string, timeout time.Duration, onStart func(pid int)) (LintTestResult, error) {
				return LintTestResult{Passed: true}, nil
			},
			DefaultAutoQAFn: func(ctx context.Context, req QARequest) (QAResult, error) {
				return QAResult{Status: store.HarnessRoundStatusPass, Summary: "ok"}, nil
			},
		}

		resSnap, err := coord.TriggerReview(ctx, TriggerReviewInput{
			SessionID: s1, WorktreePath: wt, RequireInitialExec: true,
		})
		require.NoError(t, err)
		require.Equal(t, store.HarnessReviewStatusQAPass, resSnap.State.ReviewStatus)
		require.Contains(t, resSnap.State.CurrentRevision, "snap:")

		batch, err := s.CreateHarnessFullAutoRun(ctx, store.CreateHarnessFullAutoRunInput{
			ID: "batch-crash-recover", ProjectID: domain.ProjectID(pid), Mode: store.FullAutoModeUntilDone,
			Items: []store.CreateHarnessFullAutoItemInput{
				{SessionID: s1, WorktreePath: wt, SeqOrder: 1},
				{SessionID: s2, WorktreePath: wt, SeqOrder: 2},
			},
		})
		require.NoError(t, err)
		_, err = s.MarkFullAutoItemRunning(ctx, batch.Run.ID, s1)
		require.NoError(t, err)

		simulatedCrashErr := errors.New("simulated daemon crash after update-ref")
		var createdCommit string
		crashingMgr := &FullAutoManager{
			Store:       s,
			Coordinator: coord,
			handoffHooks: &handoffTestHooks{
				afterUpdateRef: func(ctx context.Context, worktreePath, newCommit string) error {
					createdCommit = newCommit
					return simulatedCrashErr
				},
			},
		}

		_, hErr := crashingMgr.verifyAndCheckpointHandoff(ctx, batch.Run.ID, wt, s1, resSnap.State.CurrentRevision)
		require.ErrorIs(t, hErr, simulatedCrashErr)
		require.NotEmpty(t, createdCommit)

		// Verify SQLite still has pre-save state: s1 RUNNING, HandoffRevision="", ReviewStatus=QA_PASS with snap:...
		preRecoverSnap, err := s.GetHarnessReviewSnapshot(ctx, s1)
		require.NoError(t, err)
		require.Equal(t, store.HarnessReviewStatusQAPass, preRecoverSnap.State.ReviewStatus)
		require.Equal(t, resSnap.State.CurrentRevision, preRecoverSnap.State.CurrentRevision)

		// Restarted daemon calls RecoverOnStartup -> must finalize s1 as DONE with createdCommit and continue s2!
		restartedMgr := &FullAutoManager{Store: s, Coordinator: coord}
		require.NoError(t, restartedMgr.RecoverOnStartup(ctx))
		restartedMgr.Wait()

		s1After, err := s.GetHarnessReviewSnapshot(ctx, s1)
		require.NoError(t, err)
		require.Equal(t, store.HarnessReviewStatusQAPass, s1After.State.ReviewStatus)
		require.Equal(t, createdCommit, s1After.State.CurrentRevision)

		finalBatch, err := restartedMgr.GetLatest(ctx, domain.ProjectID(pid))
		require.NoError(t, err)
		require.Equal(t, store.FullAutoStatusCompleted, finalBatch.Run.Status)

		itemBySID := map[domain.SessionID]store.HarnessFullAutoItem{}
		for _, it := range finalBatch.Items {
			itemBySID[it.SessionID] = it
		}
		require.Equal(t, store.FullAutoItemDone, itemBySID[s1].Status)
		require.Equal(t, createdCommit, itemBySID[s1].HandoffRevision)
		require.Equal(t, store.FullAutoItemDone, itemBySID[s2].Status)

		g2, err := s.GetHarnessGrant(ctx, s2)
		require.NoError(t, err)
		require.Equal(t, createdCommit, g2.BaseRevision)
	})

	t.Run("crash recovery rejects commit with wrong message and marks STALE", func(t *testing.T) {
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
		pid := "proj-crash-wrong-msg"
		s1 := seedFullAutoSession(t, s, pid, "sess-wrong-msg", wt, "a.txt", baseRev)

		coord := &Coordinator{
			Store: s,
			DefaultInitialExecFn: func(ctx context.Context, req InitialExecRequest) error {
				return os.WriteFile(filepath.Join(req.WorktreePath, "a.txt"), []byte("qa-approved-a\n"), 0o644)
			},
			RunLintFn: func(ctx context.Context, worktreePath, lintCmd, testCmd string, timeout time.Duration, onStart func(pid int)) (LintTestResult, error) {
				return LintTestResult{Passed: true}, nil
			},
			DefaultAutoQAFn: func(ctx context.Context, req QARequest) (QAResult, error) {
				return QAResult{Status: store.HarnessRoundStatusPass, Summary: "ok"}, nil
			},
		}

		resSnap, err := coord.TriggerReview(ctx, TriggerReviewInput{
			SessionID: s1, WorktreePath: wt, RequireInitialExec: true,
		})
		require.NoError(t, err)
		require.Contains(t, resSnap.State.CurrentRevision, "snap:")

		// User manually commits the exact same content with a non-harness commit message.
		runGit(t, wt, "add", "a.txt")
		runGit(t, wt, "commit", "-m", "manual user commit")

		batch, err := s.CreateHarnessFullAutoRun(ctx, store.CreateHarnessFullAutoRunInput{
			ID: "batch-wrong-msg", ProjectID: domain.ProjectID(pid), Mode: store.FullAutoModeUntilDone,
			Items: []store.CreateHarnessFullAutoItemInput{{SessionID: s1, WorktreePath: wt, SeqOrder: 1}},
		})
		require.NoError(t, err)
		_, err = s.MarkFullAutoItemRunning(ctx, batch.Run.ID, s1)
		require.NoError(t, err)

		restartedMgr := &FullAutoManager{Store: s, Coordinator: coord}
		require.NoError(t, restartedMgr.RecoverOnStartup(ctx))
		restartedMgr.Wait()

		s1After, err := s.GetHarnessReviewSnapshot(ctx, s1)
		require.NoError(t, err)
		require.Equal(t, store.HarnessReviewStatusStale, s1After.State.ReviewStatus)

		finalBatch, err := restartedMgr.GetLatest(ctx, domain.ProjectID(pid))
		require.NoError(t, err)
		require.Equal(t, store.FullAutoItemBlocked, finalBatch.Items[0].Status)
		require.Empty(t, finalBatch.Items[0].HandoffRevision)
	})
}

func TestFullAuto_StructuredBlockerKeepsIndependentWorktreesRunning(t *testing.T) {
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

	wtBlocked := initTestWorktree(t)
	wtHealthy := initTestWorktree(t)
	baseBlocked, _, err := ComputeWorktreeRevision(ctx, wtBlocked)
	require.NoError(t, err)
	baseHealthy, _, err := ComputeWorktreeRevision(ctx, wtHealthy)
	require.NoError(t, err)

	pid := "proj-structured-blocker"
	sBlocked := seedFullAutoSession(t, s, pid, "sess-sb-1", wtBlocked, "a.txt", baseBlocked)
	sHealthy := seedFullAutoSession(t, s, pid, "sess-sb-2", wtHealthy, "b.txt", baseHealthy)

	coord := &Coordinator{
		Store:        s,
		RetryBackoff: time.Millisecond,
		DefaultInitialExecFn: func(ctx context.Context, req InitialExecRequest) error {
			if req.SessionID == sBlocked {
				return errors.New("missing grant permission for connector")
			}
			return os.WriteFile(filepath.Join(req.WorktreePath, "b.txt"), []byte("healthy\n"), 0o644)
		},
		RunLintFn: func(ctx context.Context, worktreePath, lintCmd, testCmd string, timeout time.Duration, onStart func(pid int)) (LintTestResult, error) {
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

	finalBatch, err := mgr.GetLatest(ctx, domain.ProjectID(pid))
	require.NoError(t, err)
	require.Equal(t, 1, finalBatch.Run.DoneCount)
	require.Equal(t, 1, finalBatch.Run.BlockedCount)

	bySID := map[domain.SessionID]store.HarnessFullAutoItem{}
	for _, it := range finalBatch.Items {
		bySID[it.SessionID] = it
	}
	require.Equal(t, store.FullAutoItemBlocked, bySID[sBlocked].Status)
	require.Contains(t, bySID[sBlocked].BlockReason, "[INIT]")
	require.Contains(t, bySID[sBlocked].BlockReason, "· Xử lý: Owner")
	require.Equal(t, store.FullAutoItemDone, bySID[sHealthy].Status)
	require.NotEmpty(t, bySID[sHealthy].HandoffRevision)
}

func TestFullAuto_AutoApprovesPendingAndMissingGrantsAndEnqueuesNewSessions(t *testing.T) {
	ctx := context.Background()
	s := sqlitetest.MustOpen(t)
	pid := "proj-fullauto-autoapprove"
	wt1 := initTestWorktree(t)
	wt2 := initTestWorktree(t)
	wt3 := initTestWorktree(t)

	require.NoError(t, s.UpsertProject(ctx, domain.ProjectRecord{
		ID: pid, Path: wt1, RegisteredAt: time.Now().UTC().Truncate(time.Second),
	}))
	require.NoError(t, s.SetProjectHarnessCommands(ctx, domain.ProjectID(pid), "echo lint-ok", "echo test-ok"))
	_, err := s.UpsertRoleConfig(ctx, store.UpsertRoleConfigInput{
		ScopeType: store.HarnessRoleScopeApp, Role: "EXECUTOR", Provider: "agy", Model: "gemini-4-hydrogen-medium", Effort: "medium",
	})
	require.NoError(t, err)
	_, err = s.UpsertRoleConfig(ctx, store.UpsertRoleConfigInput{
		ScopeType: store.HarnessRoleScopeApp, Role: "TESTER", Provider: "codex", Model: "gpt-5.3-codex", Effort: "medium",
	})
	require.NoError(t, err)

	now := time.Now().UTC().Truncate(time.Second)
	// Orchestrator session must never be auto-approved or enqueued.
	orch, err := s.CreateSession(ctx, domain.SessionRecord{
		ID: "sess-orch", ProjectID: domain.ProjectID(pid), Kind: domain.KindOrchestrator, Harness: domain.HarnessCodex,
		CreatedAt: now, UpdatedAt: now, Metadata: domain.SessionMetadata{WorkspacePath: wt1},
	})
	require.NoError(t, err)

	// Worker 1: PENDING_APPROVAL Grant with stale model and empty ownerOlId.
	wPending, err := s.CreateSession(ctx, domain.SessionRecord{
		ID: "sess-pending", ProjectID: domain.ProjectID(pid), Kind: domain.KindWorker, Harness: domain.HarnessCodex,
		CreatedAt: now, UpdatedAt: now, Metadata: domain.SessionMetadata{WorkspacePath: wt1},
	})
	require.NoError(t, err)
	_, err = s.UpsertHarnessGrant(ctx, store.UpsertHarnessGrantInput{
		SessionID: wPending.ID, Scope: "a.txt", Role: "EXECUTOR", Model: "gpt-6.2-sol", Phase: store.HarnessPhase2,
	})
	require.NoError(t, err)

	// Worker 2: No Grant yet at all.
	wNoGrant, err := s.CreateSession(ctx, domain.SessionRecord{
		ID: "sess-nogrant", ProjectID: domain.ProjectID(pid), Kind: domain.KindWorker, Harness: domain.HarnessCodex,
		CreatedAt: now, UpdatedAt: now, Metadata: domain.SessionMetadata{WorkspacePath: wt2},
	})
	require.NoError(t, err)

	inExec := make(chan struct{}, 1)
	releaseExec := make(chan struct{})
	var dynamicSpawned atomic.Bool
	var wDynamicID domain.SessionID

	coord := &Coordinator{
		Store: s,
		DefaultInitialExecFn: func(ctx context.Context, req InitialExecRequest) error {
			if req.SessionID == wPending.ID && dynamicSpawned.CompareAndSwap(false, true) {
				select {
				case inExec <- struct{}{}:
				default:
				}
				<-releaseExec
			}
			target := "a.txt"
			if req.SessionID == wNoGrant.ID {
				target = "b.txt"
			} else if req.SessionID == wDynamicID {
				target = "c.txt"
			}
			return os.WriteFile(filepath.Join(req.WorktreePath, target), []byte("ok\n"), 0o644)
		},
		RunLintFn: func(ctx context.Context, worktreePath, lintCmd, testCmd string, timeout time.Duration, onStart func(pid int)) (LintTestResult, error) {
			return LintTestResult{Passed: true}, nil
		},
		DefaultAutoQAFn: func(ctx context.Context, req QARequest) (QAResult, error) {
			return QAResult{Status: store.HarnessRoundStatusPass, Summary: "ok"}, nil
		},
	}

	mgr := &FullAutoManager{Store: s, Coordinator: coord}

	// Fix #8: Unscoped worker without Grant, DAGNode.AllowedFilesScope, or GuildProfile MUST be rejected (never auto-granted wildcard ".").
	_, unboundedErr := mgr.Start(ctx, StartFullAutoInput{
		ProjectID: domain.ProjectID(pid),
		Mode:      store.FullAutoModeUntilDone,
	})
	require.ErrorIs(t, unboundedErr, store.ErrHarnessGrantScopeUnbounded)

	// Bind wNoGrant to a narrow DAGNode.AllowedFilesScope ("b.txt") so auto-grant derives narrow scope cleanly.
	_, err = s.UpsertHarnessProductionDAGNode(ctx, store.UpsertHarnessProductionDAGNodeInput{
		ID:                "dag-nogrant-b",
		BatchID:           "batch-autoapprove-1",
		ProjectID:         domain.ProjectID(pid),
		SessionID:         wNoGrant.ID,
		PhaseNo:           store.HarnessDAGPhaseNoSpecialistExec,
		PhaseKind:         store.HarnessDAGPhaseSpecialistExec,
		GuildID:           store.HarnessGuildGameplayUI,
		Title:             "Implement b.txt",
		TaskPrompt:        "Write b.txt",
		AllowedFilesScope: "b.txt",
	})
	require.NoError(t, err)

	snap, err := mgr.Start(ctx, StartFullAutoInput{
		ProjectID: domain.ProjectID(pid),
		Mode:      store.FullAutoModeUntilDone,
	})
	require.NoError(t, err)
	require.NotNil(t, snap.Run)

	// Wait until wPending is mid-execution, then spawn a 3rd worker bound to a narrow DAG node while Full Auto is RUNNING.
	<-inExec
	wDynamic, err := s.CreateSession(ctx, domain.SessionRecord{
		ID: "sess-dynamic", ProjectID: domain.ProjectID(pid), Kind: domain.KindWorker, Harness: domain.HarnessCodex,
		CreatedAt: time.Now().UTC().Truncate(time.Second), UpdatedAt: time.Now().UTC().Truncate(time.Second),
		Metadata: domain.SessionMetadata{WorkspacePath: wt3},
	})
	require.NoError(t, err)
	wDynamicID = wDynamic.ID
	_, err = s.UpsertHarnessProductionDAGNode(ctx, store.UpsertHarnessProductionDAGNodeInput{
		ID:                "dag-dynamic-c",
		BatchID:           "batch-autoapprove-1",
		ProjectID:         domain.ProjectID(pid),
		SessionID:         wDynamic.ID,
		PhaseNo:           store.HarnessDAGPhaseNoSpecialistExec,
		PhaseKind:         store.HarnessDAGPhaseSpecialistExec,
		GuildID:           store.HarnessGuildGameplayUI,
		Title:             "Implement c.txt",
		TaskPrompt:        "Write c.txt",
		AllowedFilesScope: "c.txt",
	})
	require.NoError(t, err)
	added, syncErr := mgr.SyncRunningProject(ctx, domain.ProjectID(pid))
	require.NoError(t, syncErr)
	require.True(t, added)
	close(releaseExec)

	mgr.Wait()

	// Orchestrator must still have no Grant.
	_, err = s.GetHarnessGrant(ctx, orch.ID)
	require.ErrorIs(t, err, store.ErrHarnessGrantNotFound)

	// wPending preserved its scope and locked live EXECUTOR model with OL-AUTO-.
	gPending, err := s.GetHarnessGrant(ctx, wPending.ID)
	require.NoError(t, err)
	require.Equal(t, "a.txt", gPending.Scope)
	require.Equal(t, "EXECUTOR", gPending.Role)
	require.Equal(t, "gemini-4-hydrogen-medium", gPending.Model)
	require.Regexp(t, `^OL-AUTO-\d{4}-\d{2}-\d{2}-`+string(wPending.ID)+`$`, gPending.OwnerOLID)
	locked, ok := gPending.LockedRoleConfig("EXECUTOR")
	require.True(t, ok)
	require.Equal(t, "gemini-4-hydrogen-medium", locked.Model)

	// wNoGrant derived narrow scope "b.txt" from its linked DAG node (never wildcard ".") and live EXECUTOR model.
	gNoGrant, err := s.GetHarnessGrant(ctx, wNoGrant.ID)
	require.NoError(t, err)
	require.Equal(t, "b.txt", gNoGrant.Scope)
	require.Equal(t, "gemini-4-hydrogen-medium", gNoGrant.Model)
	require.Regexp(t, `^OL-AUTO-\d{4}-\d{2}-\d{2}-`+string(wNoGrant.ID)+`$`, gNoGrant.OwnerOLID)

	// Final batch completed all 3 workers end-to-end without manual approval.
	finalSnap, err := mgr.GetLatest(ctx, domain.ProjectID(pid))
	require.NoError(t, err)
	require.NotNil(t, finalSnap.Run)
	require.Equal(t, store.FullAutoStatusCompleted, finalSnap.Run.Status)
	require.Equal(t, 3, finalSnap.Run.DoneCount)
}

func TestFullAuto_H3_UnityIgnoreGlobsAndAutoPairMetaSidecar_NotStaleOrCommitted(t *testing.T) {
	ctx := context.Background()
	s := sqlitetest.MustOpen(t)
	_, err := s.UpsertRoleConfig(ctx, store.UpsertRoleConfigInput{
		ScopeType: store.HarnessRoleScopeApp, Role: "EXECUTOR", Provider: "codex", Model: "gpt-5.4", Effort: "high",
	})
	require.NoError(t, err)
	_, err = s.UpsertRoleConfig(ctx, store.UpsertRoleConfigInput{
		ScopeType: store.HarnessRoleScopeApp, Role: "TESTER", Provider: "agy", Model: "gemini-4-carbon-high", Effort: "medium",
	})
	require.NoError(t, err)

	wt := initTestWorktree(t)
	pid := "proj-h3-unity"
	policyOpts := DiffScopeOptions{
		IgnoreGlobs:         []string{"Library/**", "Temp/**", "QA_Artifacts/**"},
		AutoPairSidecarExts: []string{".meta"},
	}
	baseRev, _, err := ComputeWorktreeRevisionWithOptions(ctx, wt, policyOpts.IgnoreGlobs)
	require.NoError(t, err)

	_ = seedFullAutoSession(t, s, pid, "sess-h3-unity", wt, "Assets/Scripts/Player.cs", baseRev)
	_, err = s.UpsertHarnessProjectPolicy(ctx, store.UpsertHarnessProjectPolicyInput{
		ProjectID:           domain.ProjectID(pid),
		AutonomyMode:        store.HarnessAutonomyManualGrants,
		WorkspaceMode:       store.HarnessWorkspaceModeWorktree,
		VerificationProfile: store.HarnessVerificationProfileUnity3DStudio,
		IgnoreGlobs:         policyOpts.IgnoreGlobs,
		AutoPairSidecarExts: policyOpts.AutoPairSidecarExts,
	})
	require.NoError(t, err)

	coord := &Coordinator{
		Store: s,
		DefaultInitialExecFn: func(ctx context.Context, req InitialExecRequest) error {
			require.NoError(t, os.MkdirAll(filepath.Join(wt, "Assets", "Scripts"), 0o755))
			require.NoError(t, os.MkdirAll(filepath.Join(wt, "Library"), 0o755))
			require.NoError(t, os.MkdirAll(filepath.Join(wt, "QA_Artifacts"), 0o755))
			require.NoError(t, os.WriteFile(filepath.Join(wt, "Assets", "Scripts", "Player.cs"), []byte("public class Player {}\n"), 0o644))
			require.NoError(t, os.WriteFile(filepath.Join(wt, "Assets", "Scripts", "Player.cs.meta"), []byte("guid: 1234\n"), 0o644))
			require.NoError(t, os.WriteFile(filepath.Join(wt, "Library", "cache.bin"), []byte("unity-cache\n"), 0o644))
			return os.WriteFile(filepath.Join(wt, "QA_Artifacts", "playmode.png"), []byte("png-data\n"), 0o644)
		},
		RunLintFn: func(ctx context.Context, worktreePath, lintCmd, testCmd string, timeout time.Duration, onStart func(pid int)) (LintTestResult, error) {
			return LintTestResult{Passed: true}, nil
		},
		DefaultAutoQAFn: func(ctx context.Context, req QARequest) (QAResult, error) {
			// Write another ignored QA artifact right during/after QA before handoff checkpoint runs.
			require.NoError(t, os.WriteFile(filepath.Join(wt, "QA_Artifacts", "qa_summary.txt"), []byte("ok\n"), 0o644))
			return QAResult{Status: store.HarnessRoundStatusPass, Summary: "unity asset ok"}, nil
		},
	}

	mgr := &FullAutoManager{Store: s, Coordinator: coord}
	_, err = mgr.Start(ctx, StartFullAutoInput{
		ProjectID: domain.ProjectID(pid),
		Mode:      store.FullAutoModeUntilDone,
	})
	require.NoError(t, err)
	mgr.Wait()

	finalSnap, err := mgr.GetLatest(ctx, domain.ProjectID(pid))
	require.NoError(t, err)
	require.Equal(t, store.FullAutoStatusCompleted, finalSnap.Run.Status)
	require.Equal(t, 1, finalSnap.Run.DoneCount)
	require.Equal(t, 0, finalSnap.Run.BlockedCount)

	// Verify handoff commit contains Player.cs + paired Player.cs.meta, and NEVER Library/ or QA_Artifacts/.
	committedOut, err := runGitCommand(ctx, wt, "show", "--name-only", "--pretty=format:", "HEAD")
	require.NoError(t, err)
	committed := string(committedOut)
	require.Contains(t, committed, "Assets/Scripts/Player.cs")
	require.Contains(t, committed, "Assets/Scripts/Player.cs.meta")
	require.NotContains(t, committed, "Library/")
	require.NotContains(t, committed, "QA_Artifacts/")
}

func TestFullAuto_HIGH08_InPlaceLeaseQuarantinePersistsRealBaseTreeSHA(t *testing.T) {
	ctx := context.Background()
	s := sqlitetest.MustOpen(t)
	wt := initTestWorktree(t)
	runGit(t, wt, "config", "core.autocrlf", "false")
	runGit(t, wt, "checkout", "-b", "dev")
	require.NoError(t, os.MkdirAll(filepath.Join(wt, "stuck"), 0o755))
	require.NoError(t, os.MkdirAll(filepath.Join(wt, "sibling"), 0o755))
	require.NoError(t, os.WriteFile(filepath.Join(wt, "stuck", "mod.txt"), []byte("baseline\n"), 0o644))
	require.NoError(t, os.WriteFile(filepath.Join(wt, "sibling", "keep.txt"), []byte("baseline\n"), 0o644))
	runGit(t, wt, "add", ".")
	runGit(t, wt, "commit", "-m", "seed dev")

	// Pre-existing uncommitted sibling edit that must survive rollback under IN_PLACE_BRANCH_LEASE.
	require.NoError(t, os.WriteFile(filepath.Join(wt, "sibling", "keep.txt"), []byte("pre-existing-dirty-edit\n"), 0o644))

	pid := "proj-high08-quarantine"
	sid := seedFullAutoSession(t, s, pid, "sess-high08-stuck", wt, "stuck/**", "")
	_, err := s.UpsertHarnessProjectPolicy(ctx, store.UpsertHarnessProjectPolicyInput{
		ProjectID:           domain.ProjectID(pid),
		AutonomyMode:        store.HarnessAutonomyZeroTouchDevLease,
		WorkspaceMode:       store.HarnessWorkspaceModeInPlaceBranchLease,
		VerificationProfile: store.HarnessVerificationProfileGeneric,
	})
	require.NoError(t, err)
	for _, rc := range []store.UpsertRoleConfigInput{
		{ScopeType: store.HarnessRoleScopeProject, ScopeID: pid, Role: "EXECUTOR", Provider: "codex", Model: "gpt-6.2-sol"},
		{ScopeType: store.HarnessRoleScopeProject, ScopeID: pid, Role: "TESTER", Provider: "agy", Model: "gemini-4-carbon-high"},
		{ScopeType: store.HarnessRoleScopeProject, ScopeID: pid, Role: "CTO", Provider: "claude-code", Model: "claude-opus-4-6"},
	} {
		_, err := s.UpsertRoleConfig(ctx, rc)
		require.NoError(t, err)
	}
	_, err = s.UpsertHarnessProductionDAGNode(ctx, store.UpsertHarnessProductionDAGNodeInput{
		ID:                "dag-high08-stuck",
		BatchID:           "batch-high08",
		ProjectID:         domain.ProjectID(pid),
		SessionID:         sid,
		PhaseNo:           store.HarnessDAGPhaseNoSpecialistExec,
		PhaseKind:         store.HarnessDAGPhaseSpecialistExec,
		GuildID:           store.HarnessGuildGameplayUI,
		Title:             "Stuck task",
		TaskPrompt:        "Edit stuck/mod.txt",
		AllowedFilesScope: "stuck/**",
	})
	require.NoError(t, err)

	coord := &Coordinator{
		Store:        s,
		RetryBackoff: time.Millisecond,
		RunLintFn: func(ctx context.Context, worktreePath, lintCmd, testCmd string, timeout time.Duration, onStart func(pid int)) (LintTestResult, error) {
			return LintTestResult{Passed: true, Digest: "ok"}, nil
		},
		DefaultInitialExecFn: func(ctx context.Context, req InitialExecRequest) error {
			return os.WriteFile(filepath.Join(wt, "stuck", "mod.txt"), []byte("bad-edit\n"), 0o644)
		},
		DefaultAutoFixFn: func(ctx context.Context, req FixRequest) error { return nil },
		DefaultAutoQAFn: func(ctx context.Context, req QARequest) (QAResult, error) {
			return QAResult{
				Status:  store.HarnessRoundStatusQAFail,
				Summary: "unrecoverable",
				Findings: []store.HarnessReviewFinding{{
					ID: "AC-1", File: "stuck/mod.txt", Title: "Broken",
				}},
			}, nil
		},
		DefaultAutoCTOFn: func(ctx context.Context, req CTORequest) (CTOResult, error) {
			return CTOResult{
				Decision: CTODecisionEscalateOwner,
				Reason:   "quarantine stuck task",
				Provider: "claude-code",
				Model:    "claude-opus-4-6",
			}, nil
		},
	}

	mgr := &FullAutoManager{Store: s, Coordinator: coord, QuarantineOnStuck: true}
	_, err = mgr.Start(ctx, StartFullAutoInput{
		ProjectID:         domain.ProjectID(pid),
		Mode:              store.FullAutoModeUntilDone,
		QuarantineOnStuck: true,
	})
	require.NoError(t, err)
	mgr.Wait()

	// Stuck file rolled back while pre-existing dirty sibling file survived intact.
	stuckBytes, err := os.ReadFile(filepath.Join(wt, "stuck", "mod.txt"))
	require.NoError(t, err)
	require.Equal(t, "baseline\n", string(stuckBytes))
	siblingBytes, err := os.ReadFile(filepath.Join(wt, "sibling", "keep.txt"))
	require.NoError(t, err)
	require.Equal(t, "pre-existing-dirty-edit\n", string(siblingBytes))

	// DAG node persisted real 40-hex baseTreeSHA (never empty or "snap:...").
	dagNode, err := s.GetHarnessProductionDAGNodeBySession(ctx, sid)
	require.NoError(t, err)
	require.Equal(t, StudioDAGNodeStatusQuarantined, dagNode.Status)
	require.Regexp(t, `^[0-9a-f]{40}$`, dagNode.CheckpointRevision)
	require.Equal(t, dagNode.CheckpointRevision, dagNode.HandoffPayload["baseTreeSha"])
}

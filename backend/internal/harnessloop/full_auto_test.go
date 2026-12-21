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
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/sqlitetest"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

func seedFullAutoSession(t *testing.T, s *store.Store, projectID, sessionID, worktreeDir, scope, baseRev string) domain.SessionID {
	t.Helper()
	ctx := context.Background()
	now := time.Now().UTC().Truncate(time.Second)
	require.NoError(t, s.UpsertProject(ctx, domain.ProjectRecord{ID: projectID, Path: worktreeDir, RegisteredAt: now}))
	require.NoError(t, s.SetProjectHarnessCommands(ctx, domain.ProjectID(projectID), "echo lint-ok", "echo test-ok"))
	created, err := s.CreateSession(ctx, domain.SessionRecord{
		ID: domain.SessionID(sessionID), ProjectID: domain.ProjectID(projectID), Kind: domain.KindWorker,
		Harness: domain.HarnessCodex, CreatedAt: now, UpdatedAt: now,
		Metadata: domain.SessionMetadata{WorkspacePath: worktreeDir},
	})
	require.NoError(t, err)
	_, err = s.UpsertHarnessGrant(ctx, store.UpsertHarnessGrantInput{
		SessionID: created.ID, Scope: scope, Role: "EXECUTOR", Model: "gpt-5.4",
		OwnerOLID: "OL-2026-12-09-FA01", Phase: store.HarnessPhase2, BaseRevision: baseRev,
	})
	require.NoError(t, err)
	_, err = s.ApproveHarnessGrant(ctx, created.ID, "OL-2026-12-09-FA01")
	require.NoError(t, err)
	return created.ID
}

type fakeReadOnlyChecker struct{ nonReadOnlyProvider string }

func (f fakeReadOnlyChecker) CheckReadOnly(h domain.ReviewerHarness) error {
	if string(h) == f.nonReadOnlyProvider {
		return errors.New("read-only sandbox not supported")
	}
	return nil
}

func TestUnifiedQuickCompat_SelectedTasksAndCTOLockedExclusion(t *testing.T) {
	ctx := context.Background()
	st := sqlitetest.MustOpen(t)
	pid := domain.ProjectID("project-selected")
	wt := initTestWorktree(t)
	base, _, err := ComputeWorktreeRevision(ctx, wt)
	require.NoError(t, err)
	a := seedFullAutoSession(t, st, string(pid), "task-a", wt, "a.txt", base)
	_ = seedFullAutoSession(t, st, string(pid), "task-b", wt, "b.txt", base)
	d := seedFullAutoSession(t, st, string(pid), "task-cto", wt, "d.txt", base)
	for _, runID := range []string{"qa-first", "qa-second"} {
		_, err := st.AcquireHarnessRun(ctx, store.AcquireHarnessRunInput{
			SessionID: d, RunID: runID, Stage: store.HarnessStageQA, Revision: base,
		})
		require.NoError(t, err)
		_, err = st.CompleteHarnessRun(ctx, store.CompleteHarnessRunInput{
			SessionID: d, RunID: runID, ExpectedRevision: base, Status: store.HarnessRoundStatusQAFail,
		})
		require.NoError(t, err)
	}
	compat := &UnifiedFullAutoCompat{Store: st, Coordinator: &Coordinator{Store: st}}
	_, err = compat.Start(ctx, StartFullAutoInput{ProjectID: pid, SessionIDs: []domain.SessionID{a, d}})
	require.ErrorIs(t, err, store.ErrFullAutoNoEligibleTasks)
	require.ErrorContains(t, err, string(d))
	_, err = compat.Start(ctx, StartFullAutoInput{ProjectID: pid, SessionIDs: []domain.SessionID{}})
	require.ErrorIs(t, err, store.ErrFullAutoNoEligibleTasks)
	_, err = compat.Start(ctx, StartFullAutoInput{ProjectID: pid, IntegrationSessionID: a, SessionIDs: []domain.SessionID{a}})
	require.ErrorIs(t, err, store.ErrFullAutoNoEligibleTasks)
}

func TestUnifiedQuickCompat_SharedWorktreeHandoff_ParallelWorktrees_AndAutoFix(t *testing.T) {
	ctx := context.Background()
	s := sqlitetest.MustOpen(t)
	_, err := s.UpsertRoleConfig(ctx, store.UpsertRoleConfigInput{ScopeType: store.HarnessRoleScopeApp, Role: "EXECUTOR", Provider: "openai", Model: "gpt-5.4", Effort: "high"})
	require.NoError(t, err)
	_, err = s.UpsertRoleConfig(ctx, store.UpsertRoleConfigInput{ScopeType: store.HarnessRoleScopeApp, Role: "TESTER", Provider: "codex", Model: "gpt-5.3-codex", Effort: "medium"})
	require.NoError(t, err)

	wt1, wt2, wtInt := initTestWorktree(t), initTestWorktree(t), initTestWorktree(t)
	base1, _, err := ComputeWorktreeRevision(ctx, wt1)
	require.NoError(t, err)
	base2, _, err := ComputeWorktreeRevision(ctx, wt2)
	require.NoError(t, err)
	baseInt, _, err := ComputeWorktreeRevision(ctx, wtInt)
	require.NoError(t, err)

	pid := "proj-quick-compat-handoff"
	s1 := seedFullAutoSession(t, s, pid, "sess-fa-1", wt1, "a.txt,a_helper.txt", base1)
	s2 := seedFullAutoSession(t, s, pid, "sess-fa-2", wt1, "b.txt", base1)
	s3 := seedFullAutoSession(t, s, pid, "sess-fa-3", wt2, "c.txt", base2)
	sInt := seedFullAutoSession(t, s, pid, "sess-fa-int", wtInt, "e2e.txt", baseInt)

	var s1QACount, s1FixCount atomic.Int32
	var mergedWTs []string
	coord := &Coordinator{
		Store: s,
		DefaultInitialExecFn: func(ctx context.Context, req InitialExecRequest) error {
			switch req.SessionID {
			case s1:
				return os.WriteFile(filepath.Join(req.WorktreePath, "a.txt"), []byte("draft-v1\n"), 0o644)
			case s2:
				_, dirty, rErr := ComputeWorktreeRevision(ctx, req.WorktreePath)
				require.NoError(t, rErr)
				require.False(t, dirty, "shared worktree must be clean at s1 handoff commit")
				return os.WriteFile(filepath.Join(req.WorktreePath, "b.txt"), []byte("b-ok\n"), 0o644)
			case s3:
				return os.WriteFile(filepath.Join(req.WorktreePath, "c.txt"), []byte("c-ok\n"), 0o644)
			case sInt:
				return os.WriteFile(filepath.Join(req.WorktreePath, "e2e.txt"), []byte("e2e-ok\n"), 0o644)
			}
			return nil
		},
		RunLintFn: func(context.Context, string, string, string, time.Duration, func(int)) (LintTestResult, error) {
			return LintTestResult{Passed: true, Output: "ok"}, nil
		},
		DefaultAutoQAFn: func(_ context.Context, req QARequest) (QAResult, error) {
			if req.SessionID == s1 && s1QACount.Add(1) == 1 {
				return QAResult{
					Status: store.HarnessRoundStatusQAFail, Summary: "needs v2",
					Findings: []store.HarnessReviewFinding{{ID: "AC-1", File: "a.txt", Title: "Fix draft"}},
				}, nil
			}
			return QAResult{Status: store.HarnessRoundStatusPass, Summary: "ok"}, nil
		},
		DefaultAutoFixFn: func(_ context.Context, req FixRequest) error {
			s1FixCount.Add(1)
			require.NoError(t, os.WriteFile(filepath.Join(req.WorktreePath, "a.txt"), []byte("fixed-v2\n"), 0o644))
			return os.WriteFile(filepath.Join(req.WorktreePath, "a_helper.txt"), []byte("helper\n"), 0o644)
		},
	}

	compat := &UnifiedFullAutoCompat{
		Store: s, Coordinator: coord,
		MergeBranchesFn: func(_ context.Context, _ domain.ProjectID, ready []string, _ InitialExecRequest) error {
			mergedWTs = append([]string(nil), ready...)
			return nil
		},
	}
	snap, err := compat.Start(ctx, StartFullAutoInput{
		ProjectID: domain.ProjectID(pid), Mode: store.FullAutoModeUntilDone, IntegrationSessionID: sInt,
	})
	require.NoError(t, err)
	require.Equal(t, 4, snap.Run.TotalCount)
	compat.Wait()

	finalSnap, err := compat.GetLatest(ctx, domain.ProjectID(pid))
	require.NoError(t, err)
	require.Equal(t, store.FullAutoStatusCompleted, finalSnap.Run.Status, "items=%+v", finalSnap.Items)
	require.Equal(t, 4, finalSnap.Run.DoneCount, "items=%+v", finalSnap.Items)
	require.Equal(t, 0, finalSnap.Run.BlockedCount)
	require.EqualValues(t, 1, s1FixCount.Load())
	require.ElementsMatch(t, []string{wt1, wt2}, mergedWTs)

	g2, err := s.GetHarnessGrant(ctx, s2)
	require.NoError(t, err)
	require.NotEqual(t, base1, g2.BaseRevision, "s2 base_revision must advance to s1 handoff commit")
}

func TestUnifiedQuickCompat_ReadOnlyGuard_DeadlineCutoff_AndResumeFromLint(t *testing.T) {
	ctx := context.Background()
	s := sqlitetest.MustOpen(t)
	_, err := s.UpsertRoleConfig(ctx, store.UpsertRoleConfigInput{ScopeType: store.HarnessRoleScopeApp, Role: "EXECUTOR", Provider: "openai", Model: "gpt-5.4"})
	require.NoError(t, err)
	_, err = s.UpsertRoleConfig(ctx, store.UpsertRoleConfigInput{ScopeType: store.HarnessRoleScopeApp, Role: "TESTER", Provider: "unsafe-writer", Model: "w1"})
	require.NoError(t, err)

	wt := initTestWorktree(t)
	base, _, err := ComputeWorktreeRevision(ctx, wt)
	require.NoError(t, err)
	pid := domain.ProjectID("proj-quick-cutoff")
	sidCutoff := seedFullAutoSession(t, s, string(pid), "sess-cutoff", wt, "a.txt", base)

	compat := &UnifiedFullAutoCompat{
		Store:       s,
		Coordinator: &Coordinator{Store: s, ReadOnlyChecker: fakeReadOnlyChecker{nonReadOnlyProvider: "unsafe-writer"}},
	}
	_, err = compat.Start(ctx, StartFullAutoInput{ProjectID: pid})
	require.ErrorContains(t, err, "read-only")

	_, err = s.UpsertRoleConfig(ctx, store.UpsertRoleConfigInput{ScopeType: store.HarnessRoleScopeApp, Role: "TESTER", Provider: "codex", Model: "gpt-5.3-codex"})
	require.NoError(t, err)
	// Re-upsert and re-approve grant so LockedRoles snapshots the fixed read-only TESTER provider.
	_, err = s.UpsertHarnessGrant(ctx, store.UpsertHarnessGrantInput{
		SessionID: sidCutoff, Scope: "a.txt", Role: "EXECUTOR", Model: "gpt-5.4",
		OwnerOLID: "OL-2026-12-09-FA02", Phase: store.HarnessPhase2, BaseRevision: base,
	})
	require.NoError(t, err)
	_, err = s.ApproveHarnessGrant(ctx, sidCutoff, "OL-2026-12-09-FA02")
	require.NoError(t, err)

	now := time.Now().UTC()
	var currentNow atomic.Int64
	currentNow.Store(now.UnixNano())
	var initCount, lintCount, qaCount atomic.Int32

	coord := &Coordinator{
		Store:           s,
		ReadOnlyChecker: fakeReadOnlyChecker{nonReadOnlyProvider: "unsafe-writer"},
		DefaultInitialExecFn: func(_ context.Context, req InitialExecRequest) error {
			initCount.Add(1)
			wErr := os.WriteFile(filepath.Join(req.WorktreePath, "a.txt"), []byte("code\n"), 0o644)
			currentNow.Store(now.Add(2 * time.Hour).UnixNano())
			return wErr
		},
		RunLintFn: func(context.Context, string, string, string, time.Duration, func(int)) (LintTestResult, error) {
			lintCount.Add(1)
			return LintTestResult{Passed: true}, nil
		},
		DefaultAutoQAFn: func(context.Context, QARequest) (QAResult, error) {
			qaCount.Add(1)
			return QAResult{Status: store.HarnessRoundStatusPass, Summary: "ok"}, nil
		},
	}
	compat = &UnifiedFullAutoCompat{
		Store: s, Coordinator: coord,
		NowFn: func() time.Time { return time.Unix(0, currentNow.Load()).UTC() },
	}
	_, err = compat.Start(ctx, StartFullAutoInput{ProjectID: pid, Mode: store.FullAutoModeTimed, DurationHours: 1})
	require.NoError(t, err)
	compat.Wait()

	timedOut, err := compat.GetLatest(ctx, pid)
	require.NoError(t, err)
	require.Equal(t, store.FullAutoStatusTimedOut, timedOut.Run.Status, "run=%+v items=%+v init=%d lint=%d qa=%d", timedOut.Run, timedOut.Items, initCount.Load(), lintCount.Load(), qaCount.Load())
	require.EqualValues(t, 1, initCount.Load())
	require.EqualValues(t, 0, lintCount.Load())

	_, err = compat.Start(ctx, StartFullAutoInput{ProjectID: pid, Mode: store.FullAutoModeUntilDone})
	require.NoError(t, err)
	compat.Wait()

	resumed, err := compat.GetLatest(ctx, pid)
	require.NoError(t, err)
	require.Equal(t, store.FullAutoStatusCompleted, resumed.Run.Status)
	require.Equal(t, 1, resumed.Run.DoneCount)
	require.EqualValues(t, 1, initCount.Load(), "resume must skip InitialExec since InitialExecDone=true")
	require.EqualValues(t, 1, lintCount.Load())
	require.EqualValues(t, 1, qaCount.Load())
}

func TestUnifiedQuickCompat_OutOfTurnEditBlocksIntegration_AndHandoffRaces(t *testing.T) {
	ctx := context.Background()

	t.Run("concurrent edit before commit-tree marks STALE and preserves user disk edits", func(t *testing.T) {
		s := sqlitetest.MustOpen(t)
		_, _ = s.UpsertRoleConfig(ctx, store.UpsertRoleConfigInput{ScopeType: store.HarnessRoleScopeApp, Role: "EXECUTOR", Provider: "openai", Model: "gpt-5.4"})
		_, _ = s.UpsertRoleConfig(ctx, store.UpsertRoleConfigInput{ScopeType: store.HarnessRoleScopeApp, Role: "TESTER", Provider: "codex", Model: "gpt-5.3-codex"})
		wt := initTestWorktree(t)
		baseRev, _, err := ComputeWorktreeRevision(ctx, wt)
		require.NoError(t, err)
		sid := seedFullAutoSession(t, s, "proj-race-edit", "sess-race-edit", wt, "a.txt", baseRev)

		coord := &Coordinator{
			Store: s,
			DefaultInitialExecFn: func(_ context.Context, req InitialExecRequest) error {
				return os.WriteFile(filepath.Join(req.WorktreePath, "a.txt"), []byte("qa-approved-v1\n"), 0o644)
			},
			RunLintFn:       func(context.Context, string, string, string, time.Duration, func(int)) (LintTestResult, error) { return LintTestResult{Passed: true}, nil },
			RunAntimockFn:   func(context.Context, AntimockInput) (AntimockResult, error) { return AntimockResult{Passed: true}, nil },
			DefaultAutoQAFn: func(context.Context, QARequest) (QAResult, error) { return QAResult{Status: store.HarnessRoundStatusPass}, nil },
		}
		resSnap, err := coord.TriggerReview(ctx, TriggerReviewInput{SessionID: sid, WorktreePath: wt, RequireInitialExec: true})
		require.NoError(t, err)
		require.Equal(t, store.HarnessReviewStatusQAPass, resSnap.State.ReviewStatus)

		_, hErr := VerifyAndCheckpointWorktreeHandoff(ctx, s, wt, sid, resSnap.State.CurrentRevision, DiffScopeOptions{}, false, &handoffTestHooks{
			beforeCommitTree: func(_ context.Context, wp string) error {
				if wErr := os.WriteFile(filepath.Join(wp, "a.txt"), []byte("user-concurrent-edit\n"), 0o644); wErr != nil {
					return wErr
				}
				return os.WriteFile(filepath.Join(wp, "concurrent.txt"), []byte("keep-me\n"), 0o644)
			},
		})
		require.Error(t, hErr)
		afterSnap, err := s.GetHarnessReviewSnapshot(ctx, sid)
		require.NoError(t, err)
		require.Equal(t, store.HarnessReviewStatusStale, afterSnap.State.ReviewStatus)
		diskA, err := os.ReadFile(filepath.Join(wt, "a.txt"))
		require.NoError(t, err)
		require.Equal(t, "user-concurrent-edit\n", string(diskA))
	})

	t.Run("out-of-turn edit on completed source worktree blocks integration merge", func(t *testing.T) {
		s := sqlitetest.MustOpen(t)
		_, _ = s.UpsertRoleConfig(ctx, store.UpsertRoleConfigInput{ScopeType: store.HarnessRoleScopeApp, Role: "EXECUTOR", Provider: "openai", Model: "gpt-5.4"})
		_, _ = s.UpsertRoleConfig(ctx, store.UpsertRoleConfigInput{ScopeType: store.HarnessRoleScopeApp, Role: "TESTER", Provider: "codex", Model: "gpt-5.3-codex"})
		wt1, wt2, wtInt := initTestWorktree(t), initTestWorktree(t), initTestWorktree(t)
		b1, _, _ := ComputeWorktreeRevision(ctx, wt1)
		b2, _, _ := ComputeWorktreeRevision(ctx, wt2)
		bInt, _, _ := ComputeWorktreeRevision(ctx, wtInt)
		pid := domain.ProjectID("proj-stale-merge")
		s1 := seedFullAutoSession(t, s, string(pid), "sess-sm-1", wt1, "a.txt", b1)
		s2 := seedFullAutoSession(t, s, string(pid), "sess-sm-2", wt2, "b.txt", b2)
		sInt := seedFullAutoSession(t, s, string(pid), "sess-sm-int", wtInt, "e2e.txt", bInt)

		s1Done := make(chan struct{})
		releaseS2 := make(chan struct{})
		var once sync.Once
		var mergeCalled atomic.Bool
		coord := &Coordinator{
			Store: s,
			DefaultInitialExecFn: func(_ context.Context, req InitialExecRequest) error {
				switch req.SessionID {
				case s1:
					return os.WriteFile(filepath.Join(req.WorktreePath, "a.txt"), []byte("a-ok\n"), 0o644)
				case s2:
					return os.WriteFile(filepath.Join(req.WorktreePath, "b.txt"), []byte("b-ok\n"), 0o644)
				}
				return nil
			},
			RunLintFn: func(context.Context, string, string, string, time.Duration, func(int)) (LintTestResult, error) { return LintTestResult{Passed: true}, nil },
			DefaultAutoQAFn: func(_ context.Context, req QARequest) (QAResult, error) {
				if req.SessionID == s2 {
					<-releaseS2
				}
				return QAResult{Status: store.HarnessRoundStatusPass}, nil
			},
		}
		compat := &UnifiedFullAutoCompat{
			Store: s, Coordinator: coord,
			MergeBranchesFn: func(context.Context, domain.ProjectID, []string, InitialExecRequest) error {
				mergeCalled.Store(true)
				return nil
			},
		}
		_, err := compat.Start(ctx, StartFullAutoInput{ProjectID: pid, IntegrationSessionID: sInt})
		require.NoError(t, err)
		require.Eventually(t, func() bool {
			snap, gErr := compat.GetLatest(ctx, pid)
			if gErr != nil {
				return false
			}
			for _, it := range snap.Items {
				if it.SessionID == s1 && it.Status == store.FullAutoItemDone {
					once.Do(func() { close(s1Done) })
					return true
				}
			}
			return false
		}, 10*time.Second, 20*time.Millisecond)
		<-s1Done
		require.NoError(t, os.WriteFile(filepath.Join(wt1, "a.txt"), []byte("tampered\n"), 0o644))
		close(releaseS2)
		compat.Wait()

		require.False(t, mergeCalled.Load(), "MergeBranchesFn must NOT run when completed worktree drifted")
		s1Rev, err := s.GetHarnessReviewSnapshot(ctx, s1)
		require.NoError(t, err)
		require.Equal(t, store.HarnessReviewStatusStale, s1Rev.State.ReviewStatus)
	})
}

func TestUnifiedQuickCompat_UnboundedAutoApproveRejected_AndUnityIgnoreGlobs(t *testing.T) {
	ctx := context.Background()
	s := sqlitetest.MustOpen(t)
	wt := initTestWorktree(t)
	now := time.Now().UTC().Truncate(time.Second)
	pid := domain.ProjectID("proj-unbounded-unity")
	require.NoError(t, s.UpsertProject(ctx, domain.ProjectRecord{ID: string(pid), Path: wt, RegisteredAt: now}))
	require.NoError(t, s.SetProjectHarnessCommands(ctx, pid, "echo lint", "echo test"))
	_, _ = s.UpsertRoleConfig(ctx, store.UpsertRoleConfigInput{ScopeType: store.HarnessRoleScopeApp, Role: "EXECUTOR", Provider: "codex", Model: "gpt-5.4"})
	_, _ = s.UpsertRoleConfig(ctx, store.UpsertRoleConfigInput{ScopeType: store.HarnessRoleScopeApp, Role: "TESTER", Provider: "agy", Model: "gemini-4-carbon-high"})

	wUnscoped, err := s.CreateSession(ctx, domain.SessionRecord{
		ID: "sess-unscoped", ProjectID: pid, Kind: domain.KindWorker, Harness: domain.HarnessCodex,
		CreatedAt: now, UpdatedAt: now, Metadata: domain.SessionMetadata{WorkspacePath: wt},
	})
	require.NoError(t, err)
	compat := &UnifiedFullAutoCompat{Store: s, Coordinator: &Coordinator{Store: s}}
	_, unboundedErr := compat.Start(ctx, StartFullAutoInput{ProjectID: pid})
	require.ErrorIs(t, unboundedErr, store.ErrHarnessGrantScopeUnbounded)

	// Bind narrow scope + Unity ignore globs + .meta sidecar auto-pair.
	_, err = s.UpsertHarnessProductionDAGNode(ctx, store.UpsertHarnessProductionDAGNodeInput{
		ID: "dag-unity-1", BatchID: "seed-b", ProjectID: pid, SessionID: wUnscoped.ID,
		PhaseNo: store.HarnessDAGPhaseNoSpecialistExec, GuildID: store.HarnessGuildGameplayUI,
		Title: "Player.cs", TaskPrompt: "Write Player.cs", AllowedFilesScope: "Assets/Scripts/Player.cs",
	})
	require.NoError(t, err)
	_, err = s.UpsertHarnessProjectPolicy(ctx, store.UpsertHarnessProjectPolicyInput{
		ProjectID: pid, WorkspaceMode: store.HarnessWorkspaceModeWorktree,
		VerificationProfile: store.HarnessVerificationProfileUnity3DStudio,
		IgnoreGlobs:         []string{"Library/**", "QA_Artifacts/**"},
		AutoPairSidecarExts: []string{".meta"},
	})
	require.NoError(t, err)

	compat = &UnifiedFullAutoCompat{
		Store: s,
		Coordinator: &Coordinator{
			Store: s,
			DefaultInitialExecFn: func(execCtx context.Context, req InitialExecRequest) error {
				require.NoError(t, os.MkdirAll(filepath.Join(wt, "Assets", "Scripts"), 0o755))
				require.NoError(t, os.MkdirAll(filepath.Join(wt, "Library"), 0o755))
				require.NoError(t, os.MkdirAll(filepath.Join(wt, "QA_Artifacts"), 0o755))
				require.NoError(t, os.WriteFile(filepath.Join(wt, "Assets", "Scripts", "Player.cs"), []byte("class Player {}\n"), 0o644))
				require.NoError(t, os.WriteFile(filepath.Join(wt, "Assets", "Scripts", "Player.cs.meta"), []byte("guid: 123\n"), 0o644))
				require.NoError(t, os.WriteFile(filepath.Join(wt, "Library", "cache.bin"), []byte("cache\n"), 0o644))
				shotBytes := []byte("\x89PNG\r\n\x1a\nplaymode-ok")
				require.NoError(t, os.WriteFile(filepath.Join(wt, "QA_Artifacts", "playmode.png"), shotBytes, 0o644))
				curRev, _, revErr := ComputeWorktreeRevisionWithOptions(execCtx, wt, []string{"Library/**", "QA_Artifacts/**"})
				require.NoError(t, revErr)
				_, regErr := s.RegisterHarnessEvidenceArtifact(execCtx, store.RegisterHarnessEvidenceArtifactInput{
					ProjectID: pid, SessionID: req.SessionID, RunID: req.RunID, GuildID: store.HarnessGuildGameplayUI,
					Kind: store.HarnessEvidencePlaymodeScreenshot, Producer: store.HarnessEvidenceProducerHarnessRunner,
					FilePath: "QA_Artifacts/playmode.png", SHA256: sha256Hex(string(shotBytes)), VerifiedRevision: curRev,
				})
				return regErr
			},
			RunLintFn:       func(context.Context, string, string, string, time.Duration, func(int)) (LintTestResult, error) { return LintTestResult{Passed: true}, nil },
			DefaultAutoQAFn: func(context.Context, QARequest) (QAResult, error) { return QAResult{Status: store.HarnessRoundStatusPass}, nil },
		},
	}
	_, err = compat.Start(ctx, StartFullAutoInput{ProjectID: pid})
	require.NoError(t, err)
	compat.Wait()

	uSnap, _ := compat.GetLatest(ctx, pid)
	committedOut, err := runGitCommand(ctx, wt, "show", "--name-only", "--pretty=format:", "HEAD")
	require.NoError(t, err)
	require.Contains(t, string(committedOut), "Assets/Scripts/Player.cs", "snap=%+v items=%+v", uSnap.Run, uSnap.Items)
	require.Contains(t, string(committedOut), "Assets/Scripts/Player.cs.meta")
	require.NotContains(t, string(committedOut), "Library/")
}

func TestUnifiedQuickCompat_ConcurrentWorktreeAtomicLockAndSubmitQARealAppGuard(t *testing.T) {
	ctx := context.Background()
	s := sqlitetest.MustOpen(t)
	wt := initTestWorktree(t)
	baseRev, _, err := ComputeWorktreeRevision(ctx, wt)
	require.NoError(t, err)
	s1 := seedFullAutoSession(t, s, "proj-atomic", "sess-at-1", wt, "a.txt", baseRev)
	s2 := seedFullAutoSession(t, s, "proj-atomic", "sess-at-2", wt, "b.txt", baseRev)

	entered, release := make(chan struct{}), make(chan struct{})
	coord := &Coordinator{
		Store: s,
		DefaultInitialExecFn: func(_ context.Context, req InitialExecRequest) error {
			if req.SessionID == s1 {
				close(entered)
				<-release
			}
			return os.WriteFile(filepath.Join(req.WorktreePath, "a.txt"), []byte("ok\n"), 0o644)
		},
		RunLintFn:       func(context.Context, string, string, string, time.Duration, func(int)) (LintTestResult, error) { return LintTestResult{Passed: true}, nil },
		DefaultAutoQAFn: func(context.Context, QARequest) (QAResult, error) { return QAResult{Status: store.HarnessRoundStatusPass}, nil },
	}
	errCh := make(chan error, 1)
	go func() {
		_, rErr := coord.TriggerReview(ctx, TriggerReviewInput{SessionID: s1, RequireInitialExec: true})
		errCh <- rErr
	}()
	<-entered
	_, err2 := coord.TriggerReview(ctx, TriggerReviewInput{SessionID: s2, RequireInitialExec: true})
	require.ErrorIs(t, err2, store.ErrWorktreeBlockedOrBusy)
	close(release)
	require.NoError(t, <-errCh)

	curRev, _, err := ComputeWorktreeRevision(ctx, wt)
	require.NoError(t, err)
	acq, err := s.AcquireHarnessRun(ctx, store.AcquireHarnessRunInput{
		SessionID: s2, RunID: "run-ra-1", Stage: store.HarnessStageQA, Revision: curRev,
		LintCmd: "echo ok", TestCmd: "echo ok", ExecutorProvider: "openai", ExecutorModel: "gpt-5.4",
		ReviewerProvider: "codex", ReviewerModel: "gpt-5.3-codex",
	})
	require.NoError(t, err)
	coord.DefaultVerifyQARealAppFn = func(context.Context, QARequest, QAResult) error {
		return errors.New("daemon real-app test exited 1")
	}
	_, subErr := coord.SubmitQA(ctx, SubmitQAInput{
		SessionID: s2, RunID: "run-ra-1", QARoundID: acq.ID, ExpectedRevision: curRev,
		Status: store.HarnessRoundStatusPass, Summary: "claims pass",
	})
	require.ErrorContains(t, subErr, "daemon real-app test exited 1")
}

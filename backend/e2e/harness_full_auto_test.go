package e2e_test

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/require"

	"github.com/aoagents/agent-orchestrator/backend/internal/cdc"
	"github.com/aoagents/agent-orchestrator/backend/internal/config"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/controllers"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/sqlitetest"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

func initE2EWorktree(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	runGit := func(args ...string) {
		cmd := exec.Command("git", append([]string{"-C", dir}, args...)...)
		out, err := cmd.CombinedOutput()
		require.NoError(t, err, "git %v failed: %s", args, string(out))
	}
	runGit("init")
	runGit("config", "user.name", "Test")
	runGit("config", "user.email", "test@example.com")
	require.NoError(t, os.WriteFile(filepath.Join(dir, "README.md"), []byte("init\n"), 0o644))
	runGit("add", "README.md")
	runGit("commit", "-m", "init")
	return dir
}

func TestE2E_FullAuto_HTTPAPI_ThroughCoordinatorAndStore(t *testing.T) {
	ctx := context.Background()
	st := sqlitetest.MustOpen(t)
	broadcaster := cdc.NewBroadcaster()

	_, err := st.UpsertRoleConfig(ctx, store.UpsertRoleConfigInput{
		ScopeType: store.HarnessRoleScopeApp, Role: "EXECUTOR", Provider: "openai", Model: "gpt-5.4", Effort: "high",
	})
	require.NoError(t, err)
	_, err = st.UpsertRoleConfig(ctx, store.UpsertRoleConfigInput{
		ScopeType: store.HarnessRoleScopeApp, Role: "TESTER", Provider: "codex", Model: "gpt-5.3-codex", Effort: "medium",
	})
	require.NoError(t, err)

	wt1 := initE2EWorktree(t)
	wt2 := initE2EWorktree(t)
	base1, _, err := harnessloop.ComputeWorktreeRevision(ctx, wt1)
	require.NoError(t, err)
	base2, _, err := harnessloop.ComputeWorktreeRevision(ctx, wt2)
	require.NoError(t, err)

	pid := "proj-e2e-fa"
	require.NoError(t, st.UpsertProject(ctx, domain.ProjectRecord{
		ID:           pid,
		Path:         wt1,
		RegisteredAt: time.Now().UTC().Truncate(time.Second),
	}))
	require.NoError(t, st.SetProjectHarnessCommands(ctx, domain.ProjectID(pid), "echo lint-ok", "echo test-ok"))

	seedSess := func(id, wt, scope, base string) domain.SessionID {
		s, sErr := st.CreateSession(ctx, domain.SessionRecord{
			ID:        domain.SessionID(id),
			ProjectID: domain.ProjectID(pid),
			Kind:      domain.KindWorker,
			Harness:   domain.HarnessCodex,
			CreatedAt: time.Now().UTC().Truncate(time.Second),
			UpdatedAt: time.Now().UTC().Truncate(time.Second),
			Metadata:  domain.SessionMetadata{WorkspacePath: wt},
		})
		require.NoError(t, sErr)
		_, gErr := st.UpsertHarnessGrant(ctx, store.UpsertHarnessGrantInput{
			SessionID: s.ID, Scope: scope, Role: "EXECUTOR", Model: "gpt-5.4", OwnerOLID: "OL-E2E-FA", Phase: store.HarnessPhase2, BaseRevision: base,
		})
		require.NoError(t, gErr)
		_, aErr := st.ApproveHarnessGrant(ctx, s.ID, "OL-E2E-FA")
		require.NoError(t, aErr)
		return s.ID
	}

	s1 := seedSess("e2e-fa-1", wt1, "feat1.txt", base1)
	s2 := seedSess("e2e-fa-2", wt2, "feat2.txt", base2)

	coord := &harnessloop.Coordinator{
		Store:       st,
		Broadcaster: broadcaster,
		CDCSource:   st,
		DefaultInitialExecFn: func(ctx context.Context, req harnessloop.InitialExecRequest) error {
			name := "feat1.txt"
			if req.SessionID == s2 {
				name = "feat2.txt"
			}
			return os.WriteFile(filepath.Join(req.WorktreePath, name), []byte("implemented\n"), 0o644)
		},
		RunLintFn: func(ctx context.Context, worktreePath, lintCmd, testCmd string, timeout time.Duration, onStart func(pid int)) (harnessloop.LintTestResult, error) {
			return harnessloop.LintTestResult{Passed: true, Output: "lint+test passed"}, nil
		},
		DefaultAutoQAFn: func(ctx context.Context, req harnessloop.QARequest) (harnessloop.QAResult, error) {
			return harnessloop.QAResult{Status: store.HarnessRoundStatusPass, Summary: "verified on real app"}, nil
		},
	}
	mgr := &harnessloop.UnifiedFullAutoCompat{
		Store:       st,
		Coordinator: coord,
	}

	api := httpd.NewAPI(config.Config{}, httpd.APIDeps{
		CDC:                st,
		Events:             broadcaster,
		HarnessGrants:      st,
		HarnessReviewStore: st,
		HarnessReview:      coord,
		HarnessFullAuto:    mgr,
		HarnessEvents:      broadcaster,
	})
	_ = slog.Default()
	router := chi.NewRouter()
	api.Register(router)
	srv := httptest.NewServer(router)
	defer srv.Close()

	// POST /api/v1/projects/{projectId}/harness-full-auto/start
	resp, err := http.Post(srv.URL+"/api/v1/projects/"+pid+"/harness-full-auto/start", "application/json", bytes.NewBufferString(`{"mode":"until_done"}`))
	require.NoError(t, err)
	defer resp.Body.Close()
	require.Equal(t, http.StatusOK, resp.StatusCode)

	mgr.Wait()

	// GET /api/v1/projects/{projectId}/harness-full-auto
	getResp, err := http.Get(srv.URL + "/api/v1/projects/" + pid + "/harness-full-auto")
	require.NoError(t, err)
	defer getResp.Body.Close()
	require.Equal(t, http.StatusOK, getResp.StatusCode)

	var snap controllers.FullAutoSnapshotDTO
	require.NoError(t, json.NewDecoder(getResp.Body).Decode(&snap))
	require.NotNil(t, snap.Run)
	require.Equal(t, store.FullAutoStatusCompleted, snap.Run.Status)
	require.Equal(t, 2, snap.Run.DoneCount)
	require.Equal(t, 0, snap.Run.BlockedCount)

	// Verify both sessions stayed QA_PASS (NOT STALE after checkpoint!)
	r1, err := st.GetHarnessReviewSnapshot(ctx, s1)
	require.NoError(t, err)
	require.Equal(t, store.HarnessReviewStatusQAPass, r1.State.ReviewStatus)
	r2, err := st.GetHarnessReviewSnapshot(ctx, s2)
	require.NoError(t, err)
	require.Equal(t, store.HarnessReviewStatusQAPass, r2.State.ReviewStatus)
}

func TestE2E_FullAuto_QAFailAutoFixPassAndOutOfTurnEditBlocksIntegration(t *testing.T) {
	ctx := context.Background()
	st := sqlitetest.MustOpen(t)
	broadcaster := cdc.NewBroadcaster()

	_, err := st.UpsertRoleConfig(ctx, store.UpsertRoleConfigInput{
		ScopeType: store.HarnessRoleScopeApp, Role: "EXECUTOR", Provider: "openai", Model: "gpt-5.4", Effort: "high",
	})
	require.NoError(t, err)
	_, err = st.UpsertRoleConfig(ctx, store.UpsertRoleConfigInput{
		ScopeType: store.HarnessRoleScopeApp, Role: "TESTER", Provider: "codex", Model: "gpt-5.3-codex", Effort: "medium",
	})
	require.NoError(t, err)

	seedSess := func(pid, id, wt, scope, base string) domain.SessionID {
		s, sErr := st.CreateSession(ctx, domain.SessionRecord{
			ID:        domain.SessionID(id),
			ProjectID: domain.ProjectID(pid),
			Kind:      domain.KindWorker,
			Harness:   domain.HarnessCodex,
			CreatedAt: time.Now().UTC().Truncate(time.Second),
			UpdatedAt: time.Now().UTC().Truncate(time.Second),
			Metadata:  domain.SessionMetadata{WorkspacePath: wt},
		})
		require.NoError(t, sErr)
		_, gErr := st.UpsertHarnessGrant(ctx, store.UpsertHarnessGrantInput{
			SessionID: s.ID, Scope: scope, Role: "EXECUTOR", Model: "gpt-5.4", OwnerOLID: "OL-E2E-FA2", Phase: store.HarnessPhase2, BaseRevision: base,
		})
		require.NoError(t, gErr)
		_, aErr := st.ApproveHarnessGrant(ctx, s.ID, "OL-E2E-FA2")
		require.NoError(t, aErr)
		return s.ID
	}

	wt1 := initE2EWorktree(t)
	wt2 := initE2EWorktree(t)
	wtInt := initE2EWorktree(t)
	base1, _, err := harnessloop.ComputeWorktreeRevision(ctx, wt1)
	require.NoError(t, err)
	base2, _, err := harnessloop.ComputeWorktreeRevision(ctx, wt2)
	require.NoError(t, err)
	baseInt, _, err := harnessloop.ComputeWorktreeRevision(ctx, wtInt)
	require.NoError(t, err)

	pid1 := "proj-e2e-fixloop"
	require.NoError(t, st.UpsertProject(ctx, domain.ProjectRecord{ID: pid1, Path: wt1, RegisteredAt: time.Now().UTC().Truncate(time.Second)}))
	require.NoError(t, st.SetProjectHarnessCommands(ctx, domain.ProjectID(pid1), "echo lint-ok", "echo test-ok"))

	s1 := seedSess(pid1, "e2e-fl-1", wt1, "feat1.txt", base1)
	s2 := seedSess(pid1, "e2e-fl-2", wt1, "feat2.txt", base1)
	s3 := seedSess(pid1, "e2e-fl-3", wt2, "feat3.txt", base2)
	sInt := seedSess(pid1, "e2e-fl-int", wtInt, "e2e.txt", baseInt)

	// Project 2 seeds an out-of-turn edit after QA_PASS blocking MergeBranchesFn + integration.
	wtA := initE2EWorktree(t)
	wtB := initE2EWorktree(t)
	wtInt2 := initE2EWorktree(t)
	baseA, _, err := harnessloop.ComputeWorktreeRevision(ctx, wtA)
	require.NoError(t, err)
	baseB, _, err := harnessloop.ComputeWorktreeRevision(ctx, wtB)
	require.NoError(t, err)
	baseInt2, _, err := harnessloop.ComputeWorktreeRevision(ctx, wtInt2)
	require.NoError(t, err)

	pid2 := "proj-e2e-stale-gate"
	require.NoError(t, st.UpsertProject(ctx, domain.ProjectRecord{ID: pid2, Path: wtA, RegisteredAt: time.Now().UTC().Truncate(time.Second)}))
	require.NoError(t, st.SetProjectHarnessCommands(ctx, domain.ProjectID(pid2), "echo lint-ok", "echo test-ok"))

	b1 := seedSess(pid2, "e2e-sg-1", wtA, "a.txt", baseA)
	b2 := seedSess(pid2, "e2e-sg-2", wtB, "b.txt", baseB)
	bInt := seedSess(pid2, "e2e-sg-int", wtInt2, "e2e.txt", baseInt2)

	var s1QAAttempts atomic.Int32
	var mergeCount1, mergeCount2 atomic.Int32
	var b1DoneOnce sync.Once
	b1DoneCh := make(chan struct{})
	releaseB2 := make(chan struct{})

	coord := &harnessloop.Coordinator{
		Store:       st,
		Broadcaster: broadcaster,
		CDCSource:   st,
		DefaultInitialExecFn: func(ctx context.Context, req harnessloop.InitialExecRequest) error {
			switch req.SessionID {
			case s1:
				return os.WriteFile(filepath.Join(req.WorktreePath, "feat1.txt"), []byte("v1-buggy\n"), 0o644)
			case s2:
				return os.WriteFile(filepath.Join(req.WorktreePath, "feat2.txt"), []byte("feat2-ok\n"), 0o644)
			case s3:
				return os.WriteFile(filepath.Join(req.WorktreePath, "feat3.txt"), []byte("feat3-ok\n"), 0o644)
			case sInt, bInt:
				return os.WriteFile(filepath.Join(req.WorktreePath, "e2e.txt"), []byte("e2e-ok\n"), 0o644)
			case b1:
				return os.WriteFile(filepath.Join(req.WorktreePath, "a.txt"), []byte("a-ok\n"), 0o644)
			case b2:
				return os.WriteFile(filepath.Join(req.WorktreePath, "b.txt"), []byte("b-ok\n"), 0o644)
			}
			return nil
		},
		RunLintFn: func(ctx context.Context, worktreePath, lintCmd, testCmd string, timeout time.Duration, onStart func(pid int)) (harnessloop.LintTestResult, error) {
			return harnessloop.LintTestResult{Passed: true, Output: "ok"}, nil
		},
		DefaultAutoQAFn: func(ctx context.Context, req harnessloop.QARequest) (harnessloop.QAResult, error) {
			if req.SessionID == s1 && s1QAAttempts.Add(1) == 1 {
				return harnessloop.QAResult{
					Status:   store.HarnessRoundStatusQAFail,
					Summary:  "fix feat1.txt",
					Findings: []store.HarnessReviewFinding{{ID: "E2E-1", Tier: "TIER_B", File: "feat1.txt", Title: "Fix v1"}},
				}, nil
			}
			if req.SessionID == b2 {
				<-releaseB2
			}
			return harnessloop.QAResult{Status: store.HarnessRoundStatusPass, Summary: "ok"}, nil
		},
		DefaultAutoFixFn: func(ctx context.Context, req harnessloop.FixRequest) error {
			return os.WriteFile(filepath.Join(req.WorktreePath, "feat1.txt"), []byte("v2-fixed\n"), 0o644)
		},
	}

	mgr := &harnessloop.UnifiedFullAutoCompat{
		Store:       st,
		Coordinator: coord,
		MergeBranchesFn: func(ctx context.Context, projectID domain.ProjectID, readyWorktrees []string, _ harnessloop.InitialExecRequest) error {
			if projectID == domain.ProjectID(pid1) {
				mergeCount1.Add(1)
				require.ElementsMatch(t, []string{wt1, wt2}, readyWorktrees)
			} else if projectID == domain.ProjectID(pid2) {
				mergeCount2.Add(1)
			}
			return nil
		},
	}

	api := httpd.NewAPI(config.Config{}, httpd.APIDeps{
		CDC: st, Events: broadcaster, HarnessGrants: st, HarnessReviewStore: st,
		HarnessReview: coord, HarnessFullAuto: mgr, HarnessEvents: broadcaster,
	})
	router := chi.NewRouter()
	api.Register(router)
	srv := httptest.NewServer(router)
	defer srv.Close()

	// 1. Run pid1: QA_FAIL -> AutoFix -> lint -> QA_PASS -> shared-worktree handoff -> MergeBranchesFn -> integration DONE.
	body1, _ := json.Marshal(controllers.StartFullAutoRequest{Mode: store.FullAutoModeUntilDone, IntegrationSessionID: sInt})
	resp1, err := http.Post(srv.URL+"/api/v1/projects/"+pid1+"/harness-full-auto/start", "application/json", bytes.NewReader(body1))
	require.NoError(t, err)
	defer resp1.Body.Close()
	require.Equal(t, http.StatusOK, resp1.StatusCode)
	mgr.Wait()

	get1, err := http.Get(srv.URL + "/api/v1/projects/" + pid1 + "/harness-full-auto")
	require.NoError(t, err)
	defer get1.Body.Close()
	var snap1 controllers.FullAutoSnapshotDTO
	require.NoError(t, json.NewDecoder(get1.Body).Decode(&snap1))
	require.Equal(t, store.FullAutoStatusCompleted, snap1.Run.Status)
	require.Equal(t, 4, snap1.Run.DoneCount)
	require.Equal(t, 0, snap1.Run.BlockedCount)
	require.Equal(t, int32(1), mergeCount1.Load())

	// 2. Run pid2: inject out-of-turn edit on wtA after b1 finishes DONE while b2 is still running -> blocks merge + integration!
	body2, _ := json.Marshal(controllers.StartFullAutoRequest{Mode: store.FullAutoModeUntilDone, IntegrationSessionID: bInt})
	resp2, err := http.Post(srv.URL+"/api/v1/projects/"+pid2+"/harness-full-auto/start", "application/json", bytes.NewReader(body2))
	require.NoError(t, err)
	defer resp2.Body.Close()
	require.Equal(t, http.StatusOK, resp2.StatusCode)

	require.Eventually(t, func() bool {
		cur, gErr := mgr.GetLatest(ctx, domain.ProjectID(pid2))
		if gErr != nil {
			return false
		}
		for _, it := range cur.Items {
			if it.SessionID == b1 && it.Status == store.FullAutoItemDone {
				b1DoneOnce.Do(func() { close(b1DoneCh) })
				return true
			}
		}
		return false
	}, 10*time.Second, 20*time.Millisecond)

	<-b1DoneCh
	require.NoError(t, os.WriteFile(filepath.Join(wtA, "a.txt"), []byte("out-of-turn-after-qa-pass\n"), 0o644))
	close(releaseB2)
	mgr.Wait()

	require.Equal(t, int32(0), mergeCount2.Load(), "MergeBranchesFn must NOT run when completed worktree was edited out-of-turn")
	b1Rev, err := st.GetHarnessReviewSnapshot(ctx, b1)
	require.NoError(t, err)
	require.Equal(t, store.HarnessReviewStatusStale, b1Rev.State.ReviewStatus)

	get2, err := http.Get(srv.URL + "/api/v1/projects/" + pid2 + "/harness-full-auto")
	require.NoError(t, err)
	defer get2.Body.Close()
	var snap2 controllers.FullAutoSnapshotDTO
	require.NoError(t, json.NewDecoder(get2.Body).Decode(&snap2))
	require.Equal(t, 1, snap2.Run.DoneCount, "items=%+v", snap2.Items)
	require.Equal(t, 2, snap2.Run.BlockedCount, "items=%+v", snap2.Items)
}

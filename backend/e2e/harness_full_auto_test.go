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
	mgr := &harnessloop.FullAutoManager{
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

package controllers_test

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/require"

	"github.com/aoagents/agent-orchestrator/backend/internal/cdc"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/controllers"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/sqlitetest"
)

func initReviewControllerRepo(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	for _, args := range [][]string{
		{"init"},
		{"config", "user.email", "test@example.com"},
		{"config", "user.name", "Test User"},
	} {
		cmd := exec.Command("git", append([]string{"-C", dir}, args...)...)
		out, err := cmd.CombinedOutput()
		require.NoError(t, err, "git %v: %s", args, string(out))
	}
	require.NoError(t, os.WriteFile(filepath.Join(dir, "README.md"), []byte("hello\n"), 0o644))
	for _, args := range [][]string{
		{"add", "README.md"},
		{"commit", "-m", "init"},
	} {
		cmd := exec.Command("git", append([]string{"-C", dir}, args...)...)
		out, err := cmd.CombinedOutput()
		require.NoError(t, err, "git %v: %s", args, string(out))
	}
	return dir
}

func TestHarnessReviewController_RoleConfigsAndReviewLoop(t *testing.T) {
	st := sqlitetest.MustOpen(t)
	ctx := context.Background()
	now := time.Now().UTC().Truncate(time.Second)
	worktree := initReviewControllerRepo(t)

	require.NoError(t, st.UpsertProject(ctx, domain.ProjectRecord{
		ID: "p-rev", Path: worktree, RegisteredAt: now,
	}))
	created, err := st.CreateSession(ctx, domain.SessionRecord{
		ProjectID: "p-rev",
		Kind:      domain.KindWorker,
		Harness:   domain.HarnessFake,
		Activity:  domain.Activity{State: domain.ActivityIdle, LastActivityAt: now},
		Metadata:  domain.SessionMetadata{Branch: "main", WorkspacePath: worktree},
		CreatedAt: now,
		UpdatedAt: now,
	})
	require.NoError(t, err)
	sid := string(created.ID)

	bc := cdc.NewBroadcaster()
	var events []cdc.Event
	var mu sync.Mutex
	unsub := bc.Subscribe(func(e cdc.Event) {
		mu.Lock()
		events = append(events, e)
		mu.Unlock()
	})
	defer unsub()

	coord := &harnessloop.Coordinator{
		Store:       st,
		Broadcaster: bc,
		CDCSource:   st,
	}

	r := chi.NewRouter()
	(&controllers.HarnessReviewController{
		Store:       st,
		Coordinator: coord,
		Events:      bc,
		CDCSource:   st,
	}).Register(r)

	// 1. PUT /harness/role-configs with object fallbacks (frontend DTO shape)
	putRoleBody, _ := json.Marshal(map[string]any{
		"scopeType": "APP",
		"scopeId":   "default",
		"role":      "EXECUTOR",
		"provider":  "openai",
		"model":     "gpt-5.4",
		"effort":    "high",
		"fallbacks": []map[string]string{
			{"provider": "anthropic", "model": "claude-sonnet-4-5", "effort": "medium"},
		},
	})
	req := httptest.NewRequest(http.MethodPut, "/harness/role-configs", bytes.NewReader(putRoleBody))
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())

	// 2. GET /harness/role-configs
	req = httptest.NewRequest(http.MethodGet, "/harness/role-configs?scopeType=APP", nil)
	rec = httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	require.Equal(t, http.StatusOK, rec.Code)
	var roleListResp struct {
		Configs []struct {
			Role     string `json:"role"`
			Provider string `json:"provider"`
			Model    string `json:"model"`
		} `json:"configs"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &roleListResp))
	require.Len(t, roleListResp.Configs, 1)
	require.Equal(t, "EXECUTOR", roleListResp.Configs[0].Role)

	// 3. POST /sessions/{id}/harness-review/run -> moves to QA_REVIEW awaiting qa-submit
	runBody, _ := json.Marshal(map[string]any{
		"lintCmd":          "echo lint-ok",
		"testCmd":          "echo test-ok",
		"reviewerProvider": "anthropic",
		"reviewerModel":    "claude-sonnet-4-5",
	})
	req = httptest.NewRequest(http.MethodPost, "/sessions/"+sid+"/harness-review/run", bytes.NewReader(runBody))
	rec = httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())

	var snapResp struct {
		State struct {
			ActiveRunID     string `json:"activeRunId"`
			ActiveStage     string `json:"activeStage"`
			CurrentRevision string `json:"currentRevision"`
		} `json:"state"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &snapResp))
	require.Equal(t, "QA_REVIEW", snapResp.State.ActiveStage)
	require.NotEmpty(t, snapResp.State.ActiveRunID)
	require.NotEmpty(t, snapResp.State.CurrentRevision)

	// 4. Stale revision on qa-submit -> 409 Conflict
	staleBody, _ := json.Marshal(map[string]any{
		"runId":            snapResp.State.ActiveRunID,
		"expectedRevision": "stale-rev",
		"status":           "QA_PASS",
		"summary":          "stale",
		"findings":         []any{},
	})
	req = httptest.NewRequest(http.MethodPost, "/sessions/"+sid+"/harness-review/qa-submit", bytes.NewReader(staleBody))
	rec = httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	require.Equal(t, http.StatusConflict, rec.Code)

	// 5. Valid qa-submit -> QA_PASS
	passBody, _ := json.Marshal(map[string]any{
		"runId":            snapResp.State.ActiveRunID,
		"expectedRevision": snapResp.State.CurrentRevision,
		"status":           "QA_PASS",
		"summary":          "All checks passed",
		"findings": []map[string]string{
			{"acId": "AC-1", "evidence": "verified", "scope": "README.md"},
		},
	})
	req = httptest.NewRequest(http.MethodPost, "/sessions/"+sid+"/harness-review/qa-submit", bytes.NewReader(passBody))
	rec = httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &snapResp))
	require.Equal(t, "QA_PASS", snapResp.State.ActiveStage)
	require.Empty(t, snapResp.State.ActiveRunID)

	// 6. GET /sessions/{id}/harness-review
	req = httptest.NewRequest(http.MethodGet, "/sessions/"+sid+"/harness-review", nil)
	rec = httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	require.Equal(t, http.StatusOK, rec.Code)

	mu.Lock()
	defer mu.Unlock()
	require.NotEmpty(t, events)
}

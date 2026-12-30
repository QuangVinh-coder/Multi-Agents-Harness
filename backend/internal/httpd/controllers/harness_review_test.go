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

	"github.com/aoagents/agent-orchestrator/backend/internal/access"
	"github.com/aoagents/agent-orchestrator/backend/internal/caller"
	"github.com/aoagents/agent-orchestrator/backend/internal/cdc"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/controllers"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/sqlitetest"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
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
	require.NoError(t, st.SetProjectHarnessCommands(ctx, "p-rev", "echo lint-ok", "echo test-ok"))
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

	// 2b. POST /sessions/{id}/harness-review/run without Grant -> 409 Conflict
	req = httptest.NewRequest(http.MethodPost, "/sessions/"+sid+"/harness-review/run", bytes.NewReader([]byte(`{}`)))
	rec = httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	require.Equal(t, http.StatusConflict, rec.Code, rec.Body.String())

	// Seed and approve PHASE_2 Grant with locked EXECUTOR & TESTER roles.
	_, err = st.UpsertRoleConfig(ctx, store.UpsertRoleConfigInput{
		ScopeType: "APP",
		ScopeID:   "default",
		Role:      "TESTER",
		Provider:  "anthropic",
		Model:     "claude-sonnet-4-5",
		Effort:    "medium",
	})
	require.NoError(t, err)
	_, err = st.UpsertHarnessGrant(ctx, store.UpsertHarnessGrantInput{
		SessionID: domain.SessionID(sid),
		Scope:     "README.md",
		Role:      "EXECUTOR",
		Model:     "gpt-5.4",
		OwnerOLID: "OL-2026-12-08-P1",
		Phase:     store.HarnessPhase2,
	})
	require.NoError(t, err)

	// Unapproved (PENDING_APPROVAL) Grant must be rejected -> 409 Conflict
	req = httptest.NewRequest(http.MethodPost, "/sessions/"+sid+"/harness-review/run", bytes.NewReader([]byte(`{}`)))
	rec = httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	require.Equal(t, http.StatusConflict, rec.Code, rec.Body.String())

	_, err = st.ApproveHarnessGrant(ctx, domain.SessionID(sid), "approved")
	require.NoError(t, err)

	// 3. POST /sessions/{id}/harness-review/run -> moves to QA_REVIEW awaiting qa-submit;
	// locked role/model from Grant overrides request payload.
	runBody, _ := json.Marshal(map[string]any{
		"lintCmd":          "echo lint-ok",
		"testCmd":          "echo test-ok",
		"reviewerProvider": "other-provider",
		"reviewerModel":    "other-model",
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

	// 4. Scoped QA token enforcement: mismatched runId -> 403 Forbidden; matching -> 200 OK
	passBody, _ := json.Marshal(map[string]any{
		"runId":            snapResp.State.ActiveRunID,
		"expectedRevision": snapResp.State.CurrentRevision,
		"status":           "QA_PASS",
		"summary":          "All checks passed",
		"findings": []map[string]string{
			{"acId": "AC-1", "evidence": "verified", "scope": "README.md"},
		},
	})

	wrongGrant, err := access.NewGrant(access.LevelOperate, []string{"p-rev"}, time.Now().Add(time.Hour))
	require.NoError(t, err)
	wrongGrant.Harness = &access.HarnessScope{
		SessionID: sid,
		RunID:     "other-run",
		Revision:  snapResp.State.CurrentRevision,
	}
	req = httptest.NewRequest(http.MethodPost, "/sessions/"+sid+"/harness-review/qa-submit", bytes.NewReader(passBody))
	req = req.WithContext(access.WithCaller(req.Context(), access.Caller{Kind: access.CallerToken, ID: "tok_wrong", Grant: &wrongGrant}))
	rec = httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	require.Equal(t, http.StatusForbidden, rec.Code, rec.Body.String())

	rightGrant, err := access.NewGrant(access.LevelOperate, []string{"p-rev"}, time.Now().Add(time.Hour))
	require.NoError(t, err)
	rightGrant.Harness = &access.HarnessScope{
		SessionID: sid,
		RunID:     snapResp.State.ActiveRunID,
		Revision:  snapResp.State.CurrentRevision,
	}
	req = httptest.NewRequest(http.MethodPost, "/sessions/"+sid+"/harness-review/qa-submit", bytes.NewReader(passBody))
	req = req.WithContext(access.WithCaller(req.Context(), access.Caller{Kind: access.CallerToken, ID: "tok_right", Grant: &rightGrant}))
	rec = httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &snapResp))
	require.Equal(t, "QA_PASS", snapResp.State.ActiveStage)
	require.Empty(t, snapResp.State.ActiveRunID)

	// 5. Late/stale revision on qa-submit after run completed -> 409 Conflict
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

	// 6. GET /sessions/{id}/harness-review
	req = httptest.NewRequest(http.MethodGet, "/sessions/"+sid+"/harness-review", nil)
	rec = httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	require.Equal(t, http.StatusOK, rec.Code)

	mu.Lock()
	defer mu.Unlock()
	require.Empty(t, events, "controllers must not emit direct publishEvent; SQLite CDC poller is sole emitter")

	// Verify committed change_log rows exist in SQLite for the Grant and Review updates.
	cdcEvents, err := st.EventsAfter(ctx, 0, 50)
	require.NoError(t, err)
	require.NotEmpty(t, cdcEvents)
}

func TestHarnessReviewController_QAScopeAndWorktreeDriftBeforeAccept(t *testing.T) {
	st := sqlitetest.MustOpen(t)
	ctx := context.Background()
	now := time.Now().UTC().Truncate(time.Second)
	worktree := initReviewControllerRepo(t)

	require.NoError(t, st.UpsertProject(ctx, domain.ProjectRecord{
		ID: "p-drift", Path: worktree, RegisteredAt: now,
	}))
	require.NoError(t, st.SetProjectHarnessCommands(ctx, "p-drift", "echo lint-ok", "echo test-ok"))
	created, err := st.CreateSession(ctx, domain.SessionRecord{
		ProjectID: "p-drift",
		Kind:      domain.KindWorker,
		Harness:   domain.HarnessFake,
		Activity:  domain.Activity{State: domain.ActivityIdle, LastActivityAt: now},
		Metadata:  domain.SessionMetadata{Branch: "main", WorkspacePath: worktree},
		CreatedAt: now,
		UpdatedAt: now,
	})
	require.NoError(t, err)
	sid := string(created.ID)

	_, err = st.UpsertHarnessGrant(ctx, store.UpsertHarnessGrantInput{
		SessionID: domain.SessionID(sid),
		Scope:     "README.md",
		Role:      "EXECUTOR",
		Model:     "gpt-5.4",
		OwnerOLID: "OL-2026-12-08-P1",
		Phase:     store.HarnessPhase2,
	})
	require.NoError(t, err)
	_, err = st.ApproveHarnessGrant(ctx, domain.SessionID(sid), "approved")
	require.NoError(t, err)

	coord := &harnessloop.Coordinator{Store: st}
	r := chi.NewRouter()
	(&controllers.HarnessReviewController{Store: st, Coordinator: coord}).Register(r)

	runBody, _ := json.Marshal(map[string]any{
		"executorProvider": "openai",
		"executorModel":    "gpt-5.4",
		"reviewerProvider": "anthropic",
		"reviewerModel":    "claude-sonnet-4-5",
	})
	req := httptest.NewRequest(http.MethodPost, "/sessions/"+sid+"/harness-review/run", bytes.NewReader(runBody))
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())

	var snapResp struct {
		State struct {
			ActiveRunID     string `json:"activeRunId"`
			CurrentRevision string `json:"currentRevision"`
		} `json:"state"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &snapResp))

	// QA HarnessScope grant must reject any other action ID.
	qaGrant, err := access.NewGrant(access.LevelOperate, []string{"p-drift"}, time.Now().Add(time.Hour))
	require.NoError(t, err)
	qaGrant.Harness = &access.HarnessScope{
		SessionID: sid,
		RunID:     snapResp.State.ActiveRunID,
		Revision:  snapResp.State.CurrentRevision,
	}
	refusal := qaGrant.Check(access.Action{ID: "sessions.send", Level: access.LevelOperate, Project: access.ProjectSession}, "p-drift", true)
	require.NotNil(t, refusal)
	require.Nil(t, qaGrant.Check(access.Action{ID: "harness-review.qa-submit", Level: access.LevelOperate, Project: access.ProjectSession}, "p-drift", true))

	// Edit worktree after QA started; qa-submit must re-read worktree revision, mark STALE, and reject with 409.
	require.NoError(t, os.WriteFile(filepath.Join(worktree, "README.md"), []byte("drifted\n"), 0o644))
	passBody, _ := json.Marshal(map[string]any{
		"runId":            snapResp.State.ActiveRunID,
		"expectedRevision": snapResp.State.CurrentRevision,
		"status":           "QA_PASS",
		"summary":          "should fail due to drift",
	})
	req = httptest.NewRequest(http.MethodPost, "/sessions/"+sid+"/harness-review/qa-submit", bytes.NewReader(passBody))
	req = req.WithContext(access.WithCaller(req.Context(), access.Caller{Kind: access.CallerToken, ID: "tok_qa", Grant: &qaGrant}))
	rec = httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	require.Equal(t, http.StatusConflict, rec.Code, rec.Body.String())

	afterSnap, err := st.GetHarnessReviewSnapshot(ctx, domain.SessionID(sid))
	require.NoError(t, err)
	require.Equal(t, store.HarnessReviewStatusStale, afterSnap.State.ReviewStatus)
}

type qaSubmitFixture struct {
	store    *store.Store
	router   chi.Router
	sid      string
	worktree string
	runID    string
	rev      string
	qaGrant  access.Grant
}

func setupQASubmitFixture(t *testing.T, projectID string) qaSubmitFixture {
	t.Helper()
	st := sqlitetest.MustOpen(t)
	ctx := context.Background()
	now := time.Now().UTC().Truncate(time.Second)
	worktree := initReviewControllerRepo(t)

	require.NoError(t, st.UpsertProject(ctx, domain.ProjectRecord{
		ID: projectID, Path: worktree, RegisteredAt: now,
	}))
	require.NoError(t, st.SetProjectHarnessCommands(ctx, domain.ProjectID(projectID), "echo lint-ok", "echo test-ok"))
	created, err := st.CreateSession(ctx, domain.SessionRecord{
		ProjectID: domain.ProjectID(projectID),
		Kind:      domain.KindWorker,
		Harness:   domain.HarnessFake,
		Activity:  domain.Activity{State: domain.ActivityIdle, LastActivityAt: now},
		Metadata:  domain.SessionMetadata{Branch: "main", WorkspacePath: worktree},
		CreatedAt: now,
		UpdatedAt: now,
	})
	require.NoError(t, err)
	sid := string(created.ID)

	_, err = st.UpsertHarnessGrant(ctx, store.UpsertHarnessGrantInput{
		SessionID: domain.SessionID(sid),
		Scope:     "README.md",
		Role:      "EXECUTOR",
		Model:     "gpt-5.4",
		OwnerOLID: "OL-2026-12-08-P1",
		Phase:     store.HarnessPhase2,
	})
	require.NoError(t, err)
	_, err = st.ApproveHarnessGrant(ctx, domain.SessionID(sid), "approved")
	require.NoError(t, err)

	coord := &harnessloop.Coordinator{Store: st}
	r := chi.NewRouter()
	(&controllers.HarnessReviewController{Store: st, Coordinator: coord}).Register(r)

	runBody, _ := json.Marshal(map[string]any{
		"executorProvider": "openai",
		"executorModel":    "gpt-5.4",
		"reviewerProvider": "anthropic",
		"reviewerModel":    "claude-sonnet-4-5",
	})
	req := httptest.NewRequest(http.MethodPost, "/sessions/"+sid+"/harness-review/run", bytes.NewReader(runBody))
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())

	var snapResp struct {
		State struct {
			ActiveRunID     string `json:"activeRunId"`
			CurrentRevision string `json:"currentRevision"`
		} `json:"state"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &snapResp))
	require.NotEmpty(t, snapResp.State.ActiveRunID)
	require.NotEmpty(t, snapResp.State.CurrentRevision)

	qaGrant, err := access.NewGrant(access.LevelOperate, []string{projectID}, time.Now().Add(time.Hour))
	require.NoError(t, err)
	qaGrant.Harness = &access.HarnessScope{
		SessionID: sid,
		RunID:     snapResp.State.ActiveRunID,
		Revision:  snapResp.State.CurrentRevision,
	}

	return qaSubmitFixture{
		store:    st,
		router:   r,
		sid:      sid,
		worktree: worktree,
		runID:    snapResp.State.ActiveRunID,
		rev:      snapResp.State.CurrentRevision,
		qaGrant:  qaGrant,
	}
}

func postQAPass(t *testing.T, f qaSubmitFixture, summary string) *httptest.ResponseRecorder {
	t.Helper()
	passBody, err := json.Marshal(map[string]any{
		"runId":            f.runID,
		"expectedRevision": f.rev,
		"status":           "QA_PASS",
		"summary":          summary,
	})
	require.NoError(t, err)
	req := httptest.NewRequest(http.MethodPost, "/sessions/"+f.sid+"/harness-review/qa-submit", bytes.NewReader(passBody))
	req = req.WithContext(access.WithCaller(req.Context(), access.Caller{Kind: access.CallerToken, ID: "tok_qa", Grant: &f.qaGrant}))
	rec := httptest.NewRecorder()
	f.router.ServeHTTP(rec, req)
	return rec
}

func TestHarnessReviewController_QASubmit_MissingWorktreeBlocksReady(t *testing.T) {
	f := setupQASubmitFixture(t, "p-missing-wt")
	require.NoError(t, os.RemoveAll(f.worktree))

	rec := postQAPass(t, f, "should fail when worktree missing")
	require.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())

	afterSnap, err := f.store.GetHarnessReviewSnapshot(context.Background(), domain.SessionID(f.sid))
	require.NoError(t, err)
	require.Equal(t, store.HarnessReviewStatusNeedsYou, afterSnap.State.ReviewStatus)
	require.NotEqual(t, store.HarnessReviewStatusQAPass, afterSnap.State.ReviewStatus)
	require.NotEqual(t, store.HarnessReviewStatusQAPass, afterSnap.State.ActiveStage)
	require.NotEmpty(t, afterSnap.State.NeedsYouReason)
}

func TestHarnessReviewController_QASubmit_GitErrorBlocksReady(t *testing.T) {
	f := setupQASubmitFixture(t, "p-git-err")
	require.NoError(t, os.RemoveAll(filepath.Join(f.worktree, ".git")))

	rec := postQAPass(t, f, "should fail when git errors")
	require.Equal(t, http.StatusInternalServerError, rec.Code, rec.Body.String())

	afterSnap, err := f.store.GetHarnessReviewSnapshot(context.Background(), domain.SessionID(f.sid))
	require.NoError(t, err)
	require.Equal(t, store.HarnessReviewStatusNeedsYou, afterSnap.State.ReviewStatus)
	require.NotEqual(t, store.HarnessReviewStatusQAPass, afterSnap.State.ReviewStatus)
	require.NotEqual(t, store.HarnessReviewStatusQAPass, afterSnap.State.ActiveStage)
	require.NotEmpty(t, afterSnap.State.NeedsYouReason)
}

func TestHarnessReviewController_QASubmit_RevisionChangedBlocksReady(t *testing.T) {
	f := setupQASubmitFixture(t, "p-rev-changed")
	require.NoError(t, os.WriteFile(filepath.Join(f.worktree, "README.md"), []byte("changed-before-verdict\n"), 0o644))

	rec := postQAPass(t, f, "should fail when revision changed")
	require.Equal(t, http.StatusConflict, rec.Code, rec.Body.String())

	afterSnap, err := f.store.GetHarnessReviewSnapshot(context.Background(), domain.SessionID(f.sid))
	require.NoError(t, err)
	require.Equal(t, store.HarnessReviewStatusStale, afterSnap.State.ReviewStatus)
	require.NotEqual(t, store.HarnessReviewStatusQAPass, afterSnap.State.ReviewStatus)
	require.NotEqual(t, store.HarnessReviewStatusQAPass, afterSnap.State.ActiveStage)
}

func TestHarnessReviewController_QASubmit_DelayedCleanupReturnsRunBusyThenSucceeds(t *testing.T) {
	st := sqlitetest.MustOpen(t)
	ctx := context.Background()
	now := time.Now().UTC().Truncate(time.Second)
	worktree := initReviewControllerRepo(t)

	require.NoError(t, st.UpsertProject(ctx, domain.ProjectRecord{
		ID: "p-delayed-cleanup", Path: worktree, RegisteredAt: now,
	}))
	require.NoError(t, st.SetProjectHarnessCommands(ctx, "p-delayed-cleanup", "echo lint-ok", "echo test-ok"))
	created, err := st.CreateSession(ctx, domain.SessionRecord{
		ProjectID: "p-delayed-cleanup",
		Kind:      domain.KindWorker,
		Harness:   domain.HarnessFake,
		Activity:  domain.Activity{State: domain.ActivityIdle, LastActivityAt: now},
		Metadata:  domain.SessionMetadata{Branch: "main", WorkspacePath: worktree},
		CreatedAt: now,
		UpdatedAt: now,
	})
	require.NoError(t, err)
	sid := string(created.ID)

	_, err = st.UpsertHarnessGrant(ctx, store.UpsertHarnessGrantInput{
		SessionID: domain.SessionID(sid),
		Scope:     "README.md",
		Role:      "EXECUTOR",
		Model:     "gpt-5.4",
		OwnerOLID: "OL-2026-12-08-P1",
		Phase:     store.HarnessPhase2,
	})
	require.NoError(t, err)
	_, err = st.ApproveHarnessGrant(ctx, domain.SessionID(sid), "approved")
	require.NoError(t, err)

	cleanupStarted := make(chan struct{})
	releaseCleanup := make(chan struct{})
	var cleanupOnce sync.Once

	coord := &harnessloop.Coordinator{
		Store: st,
		CleanupReviewerFn: func(ctx context.Context, req harnessloop.QARequest) error {
			cleanupOnce.Do(func() { close(cleanupStarted) })
			<-releaseCleanup
			return nil
		},
	}
	r := chi.NewRouter()
	(&controllers.HarnessReviewController{Store: st, Coordinator: coord}).Register(r)

	runBody, _ := json.Marshal(map[string]any{
		"executorProvider": "openai",
		"executorModel":    "gpt-5.4",
		"reviewerProvider": "anthropic",
		"reviewerModel":    "claude-sonnet-4-5",
	})
	req := httptest.NewRequest(http.MethodPost, "/sessions/"+sid+"/harness-review/run", bytes.NewReader(runBody))
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())

	var snapResp struct {
		State struct {
			ActiveRunID     string `json:"activeRunId"`
			CurrentRevision string `json:"currentRevision"`
		} `json:"state"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &snapResp))

	qaGrant, err := access.NewGrant(access.LevelOperate, []string{"p-delayed-cleanup"}, time.Now().Add(time.Hour))
	require.NoError(t, err)
	qaGrant.Harness = &access.HarnessScope{
		SessionID: sid,
		RunID:     snapResp.State.ActiveRunID,
		Revision:  snapResp.State.CurrentRevision,
	}

	require.NoError(t, os.WriteFile(filepath.Join(worktree, "README.md"), []byte("drifted-during-http-cleanup\n"), 0o644))

	qaDone := make(chan int, 1)
	go func() {
		passBody, _ := json.Marshal(map[string]any{
			"runId":            snapResp.State.ActiveRunID,
			"expectedRevision": snapResp.State.CurrentRevision,
			"status":           "QA_PASS",
			"summary":          "should be stale",
		})
		qaReq := httptest.NewRequest(http.MethodPost, "/sessions/"+sid+"/harness-review/qa-submit", bytes.NewReader(passBody))
		qaReq = qaReq.WithContext(access.WithCaller(qaReq.Context(), access.Caller{Kind: access.CallerToken, ID: "tok_qa", Grant: &qaGrant}))
		qaRec := httptest.NewRecorder()
		r.ServeHTTP(qaRec, qaReq)
		qaDone <- qaRec.Code
	}()

	<-cleanupStarted

	// Re-run while Reviewer cleanup is still running must fail with 409 HARNESS_RUN_BUSY for Owner callers,
	// while an agent caller (fromAgent=true) coalesces immediately with 200 OK and the active run ID.
	busyReq := httptest.NewRequest(http.MethodPost, "/sessions/"+sid+"/harness-review/run", bytes.NewReader(runBody))
	busyRec := httptest.NewRecorder()
	r.ServeHTTP(busyRec, busyReq)
	require.Equal(t, http.StatusConflict, busyRec.Code, busyRec.Body.String())
	require.Contains(t, busyRec.Body.String(), "HARNESS_RUN_BUSY")

	agentCoalesceReq := httptest.NewRequest(http.MethodPost, "/sessions/"+sid+"/harness-review/run", bytes.NewReader(runBody))
	agentCoalesceReq.Header.Set(caller.Header, "orch-parent")
	agentCoalesceRec := httptest.NewRecorder()
	r.ServeHTTP(agentCoalesceRec, agentCoalesceReq)
	require.Equal(t, http.StatusOK, agentCoalesceRec.Code, agentCoalesceRec.Body.String())
	require.Contains(t, agentCoalesceRec.Body.String(), snapResp.State.ActiveRunID)

	close(releaseCleanup)
	require.Equal(t, http.StatusConflict, <-qaDone)

	// Once cleanup completes and lock is released, re-run must succeed.
	rerunReq := httptest.NewRequest(http.MethodPost, "/sessions/"+sid+"/harness-review/run", bytes.NewReader(runBody))
	rerunRec := httptest.NewRecorder()
	r.ServeHTTP(rerunRec, rerunReq)
	require.Equal(t, http.StatusOK, rerunRec.Code, rerunRec.Body.String())
}

func TestHarnessReviewController_RoleConfigFallbacksRoundTrip(t *testing.T) {
	st := sqlitetest.MustOpen(t)
	r := chi.NewRouter()
	(&controllers.HarnessReviewController{Store: st}).Register(r)

	// 1. Provider-only fallback {provider: "agy", model: ""} and provider+effort must round-trip without misclassifying "agy" as model.
	putBody, err := json.Marshal(map[string]any{
		"scopeType": "APP",
		"scopeId":   "default",
		"role":      "EXECUTOR",
		"provider":  "codex",
		"model":     "gpt-5.4",
		"effort":    "high",
		"fallbacks": []map[string]any{
			{"provider": "agy", "model": ""},
			{"provider": "agy", "model": "", "effort": "high"},
			{"provider": "claude-code", "model": "claude-sonnet-4-5", "effort": "medium"},
		},
	})
	require.NoError(t, err)
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, httptest.NewRequest(http.MethodPut, "/harness/role-configs", bytes.NewReader(putBody)))
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())

	var putDTO controllers.HarnessRoleConfigDTO
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &putDTO))
	require.Equal(t, []controllers.HarnessRoleFallbackDTO{
		{Provider: "agy", Model: ""},
		{Provider: "agy", Model: "", Effort: "high"},
		{Provider: "claude-code", Model: "claude-sonnet-4-5", Effort: "medium"},
	}, putDTO.Fallbacks)

	// Confirm GET /harness/role-configs returns identical structured fallbacks.
	getRec := httptest.NewRecorder()
	r.ServeHTTP(getRec, httptest.NewRequest(http.MethodGet, "/harness/role-configs?scopeType=APP&scopeId=default", nil))
	require.Equal(t, http.StatusOK, getRec.Code, getRec.Body.String())
	var listResp controllers.ListHarnessRoleConfigsResponse
	require.NoError(t, json.Unmarshal(getRec.Body.Bytes(), &listResp))
	require.Len(t, listResp.Configs, 1)
	require.Equal(t, putDTO.Fallbacks, listResp.Configs[0].Fallbacks)

	// 2. Legacy string fallback formats ("agy", "codex:gpt-5.4", "claude-code:high", bare "gpt-5.3-codex") preserve backward compatibility.
	legacyBody, err := json.Marshal(map[string]any{
		"scopeType": "APP",
		"scopeId":   "default",
		"role":      "CTO",
		"provider":  "claude-code",
		"model":     "claude-opus-4-6",
		"fallbacks": []string{"agy", "codex:gpt-5.4", "claude-code:high", "gpt-5.3-codex"},
	})
	require.NoError(t, err)
	rec = httptest.NewRecorder()
	r.ServeHTTP(rec, httptest.NewRequest(http.MethodPut, "/harness/role-configs", bytes.NewReader(legacyBody)))
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var legacyDTO controllers.HarnessRoleConfigDTO
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &legacyDTO))
	require.Equal(t, []controllers.HarnessRoleFallbackDTO{
		{Provider: "agy", Model: ""},
		{Provider: "codex", Model: "gpt-5.4"},
		{Provider: "claude-code", Model: "", Effort: "high"},
		{Provider: "", Model: "gpt-5.3-codex"},
	}, legacyDTO.Fallbacks)
}

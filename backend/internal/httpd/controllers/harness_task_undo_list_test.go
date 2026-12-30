package controllers_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/require"

	"github.com/aoagents/agent-orchestrator/backend/internal/access"
	"github.com/aoagents/agent-orchestrator/backend/internal/caller"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/controllers"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/requestscope"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/sqlitetest"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

type taskUndoListSvc struct {
	taskUndoSvc
	asked []string
	list  []harnessloop.TaskUndoStatus
}

func (s *taskUndoListSvc) ListTaskUndos(_ context.Context, projectID domain.ProjectID, batchID string) ([]harnessloop.TaskUndoStatus, error) {
	s.asked = append(s.asked, string(projectID)+"/"+batchID)
	return s.list, s.err
}

func addSession(t *testing.T, st *store.Store, project domain.ProjectID, kind domain.SessionKind, terminated bool) string {
	t.Helper()
	ctx, now := context.Background(), time.Now().UTC().Truncate(time.Second)
	require.NoError(t, st.UpsertProject(ctx, domain.ProjectRecord{ID: string(project), Path: t.TempDir(), RegisteredAt: now}))
	sess, err := st.CreateSession(ctx, domain.SessionRecord{ProjectID: project, Kind: kind, Harness: domain.HarnessCodex, CreatedAt: now, UpdatedAt: now})
	require.NoError(t, err)
	if terminated {
		sess.IsTerminated = true
		require.NoError(t, st.UpdateSession(ctx, sess))
	}
	return string(sess.ID)
}

// The Owner's screen and the sessions of the same project read which tasks were undone. Everybody else is refused.
func TestHarnessTaskUndoList_OwnerAndTheProjectsOwnSessionsOnly(t *testing.T) {
	st := sqlitetest.MustOpen(t)
	orchestrator := addSession(t, st, "p", domain.KindOrchestrator, false)
	ended := addSession(t, st, "p", domain.KindOrchestrator, true)
	stranger := addSession(t, st, "other", domain.KindOrchestrator, false)
	svc := &taskUndoListSvc{list: []harnessloop.TaskUndoStatus{{
		ProjectID: "p", BatchID: "b", NodeID: "n", Title: "Shop", State: harnessloop.TaskStateUndone, CanRestore: true,
		FilesRemoved: []string{"src/new.js"}, FilesPutBack: []string{"src/price.js"}, FilesNotPutBack: []string{".env.local"},
	}}}
	r := chi.NewRouter()
	r.Use(caller.Middleware)
	(&controllers.HarnessUnifiedRunsController{Service: svc, Store: st}).Register(r)
	const path = "/projects/p/harness-task-undos"
	header := func(session string) func(*http.Request) {
		return func(req *http.Request) { req.Header.Set(caller.Header, session) }
	}
	as := func(who access.Caller) func(*http.Request) {
		return func(req *http.Request) { *req = *req.WithContext(access.WithCaller(req.Context(), who)) }
	}

	for name, who := range map[string]func(*http.Request){
		"the Owner":                    func(*http.Request) {},
		"the orchestrator's shell":     header(orchestrator),
		"the orchestrator's MCP tools": as(access.Caller{Kind: access.CallerSession, ID: orchestrator}),
		"a token for this project":     as(access.Caller{Kind: access.CallerToken, ID: "tok", Grant: &access.Grant{Level: access.LevelRead, Projects: []string{"p"}}}),
	} {
		rec := doV2JSON(t, r, http.MethodGet, path+"?batchId=b", nil, who)
		require.Equal(t, http.StatusOK, rec.Code, "%s: %s", name, rec.Body.String())
		var got controllers.ListHarnessTaskUndosResponse
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &got))
		require.Equal(t, svc.list, got.Tasks, name)
	}
	require.Equal(t, []string{"p/b", "p/b", "p/b", "p/b"}, svc.asked)

	svc.asked = nil
	for name, who := range map[string]func(*http.Request){
		"another project's orchestrator": header(stranger),
		"another project's MCP tools":    as(access.Caller{Kind: access.CallerSession, ID: stranger}),
		"an ended session":               header(ended),
		"a session nobody knows":         header("nobody-1"),
		"a token without a grant":        as(access.Caller{Kind: access.CallerToken, ID: "tok"}),
		"a token for another project":    as(access.Caller{Kind: access.CallerToken, ID: "tok", Grant: &access.Grant{Level: access.LevelManage, Projects: []string{"other"}}}),
		"a token for all projects":       as(access.Caller{Kind: access.CallerToken, ID: "tok", Grant: &access.Grant{Level: access.LevelManage}}),
		"a reviewer's token": as(access.Caller{Kind: access.CallerToken, ID: "tok",
			Grant: &access.Grant{Level: access.LevelOperate, Projects: []string{"p"}, Harness: &access.HarnessScope{Role: access.HarnessRoleQAVerifier}}}),
		"another device": as(access.Caller{Kind: access.CallerDevice, ID: "phone"}),
		"a token that names the session": func(req *http.Request) {
			header(orchestrator)(req)
			as(access.Caller{Kind: access.CallerToken, ID: "tok"})(req)
		},
		"the MCP tools that name another id": func(req *http.Request) {
			header(orchestrator)(req)
			as(access.Caller{Kind: access.CallerSession, ID: stranger})(req)
		},
	} {
		rec := doV2JSON(t, r, http.MethodGet, path, nil, who)
		require.Equal(t, http.StatusForbidden, rec.Code, "%s: %s", name, rec.Body.String())
		require.NotContains(t, rec.Body.String(), "src/", name)
	}
	rec := doV2JSON(t, r, http.MethodGet, path, nil, func(req *http.Request) { *req = *req.WithContext(requestscope.WithLAN(req.Context())) })
	require.Equal(t, http.StatusNotFound, rec.Code, "the LAN does not even learn that the route exists")
	require.Empty(t, svc.asked, "a refused caller must not reach the list")

	svc.list = nil
	rec = doV2JSON(t, r, http.MethodGet, path, nil)
	require.JSONEq(t, `{"projectId":"p","tasks":[]}`, rec.Body.String())
}

// undoneReviews is a review loop that says whether an undo concerns the session, and answers every start with err.
type undoneReviews struct {
	concerned bool
	started   int
	err       error
}

func (c *undoneReviews) ConcernedByUndo(context.Context, domain.SessionID) (bool, error) {
	return c.concerned, nil
}

func (c *undoneReviews) TriggerReview(context.Context, harnessloop.TriggerReviewInput) (store.HarnessReviewSnapshot, error) {
	c.started++
	return store.HarnessReviewSnapshot{}, c.err
}

func (c *undoneReviews) SubmitQA(context.Context, harnessloop.SubmitQAInput) (store.HarnessReviewSnapshot, error) {
	return store.HarnessReviewSnapshot{}, nil
}

// An AI that asks again hears the results it already has. After an undo or a Restore those are about other files, so the
// review starts.
func TestHarnessReviewRun_OldResultsDoNotAnswerAfterAnUndo(t *testing.T) {
	st, ctx := sqlitetest.MustOpen(t), context.Background()
	worker := domain.SessionID(addSession(t, st, "p", domain.KindWorker, false))
	_, err := st.UpsertHarnessGrant(ctx, store.UpsertHarnessGrantInput{
		SessionID: worker, Scope: "src/**", Role: "EXECUTOR", Model: "gpt-6.2-sol", OwnerOLID: "OL-1", Phase: store.HarnessPhase2,
	})
	require.NoError(t, err)
	_, err = st.ApproveHarnessGrantWithBaseRevision(ctx, worker, "ok", "base")
	require.NoError(t, err)
	_, err = st.AcquireHarnessRun(ctx, store.AcquireHarnessRunInput{
		SessionID: worker, RunID: "run-1", Stage: store.HarnessStageQA, Revision: "rev-1", TestCmd: "echo",
		ExecutorProvider: "codex", ExecutorModel: "gpt-6.2-sol", ReviewerProvider: "codex", ReviewerModel: "gpt-6-luna",
	})
	require.NoError(t, err)
	_, err = st.CompleteHarnessRun(ctx, store.CompleteHarnessRunInput{
		SessionID: worker, RunID: "run-1", ExpectedRevision: "rev-1", Status: store.HarnessRoundStatusPass, Summary: "ok",
	})
	require.NoError(t, err)

	for _, concerned := range []bool{false, true} {
		reviews := &undoneReviews{concerned: concerned}
		r := chi.NewRouter()
		r.Use(caller.Middleware)
		(&controllers.HarnessReviewController{Store: st, Coordinator: reviews}).Register(r)
		rec := doV2JSON(t, r, http.MethodPost, "/sessions/"+string(worker)+"/harness-review/run", nil,
			func(req *http.Request) { req.Header.Set(caller.Header, "orchestrator-1") })
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		require.Equal(t, concerned, reviews.started == 1, "undone or restored: %v, started %d times", concerned, reviews.started)
	}
}

// Under Zero-Touch a review start approves the Grant itself. When the start is then refused, the caller has its answer and
// may ask again; the daemon must not open the refused review by itself at its next start.
func TestHarnessReviewRun_ARefusedStartLeavesNoReviewForTheNextRestart(t *testing.T) {
	st, ctx := sqlitetest.MustOpen(t), context.Background()
	for _, hasGrant := range []bool{true, false} {
		worker := domain.SessionID(addSession(t, st, "p", domain.KindWorker, false))
		_, err := st.UpsertHarnessProjectPolicy(ctx, store.UpsertHarnessProjectPolicyInput{ProjectID: "p", PackID: "generic", AutonomyMode: store.HarnessAutonomyZeroTouchDevLease})
		require.NoError(t, err)
		if hasGrant {
			_, err := st.UpsertHarnessGrant(ctx, store.UpsertHarnessGrantInput{
				SessionID: worker, Scope: "src/**", Role: "EXECUTOR", Model: "gpt-6.2-sol", OwnerOLID: "OL-1", Phase: store.HarnessPhase2,
			})
			require.NoError(t, err)
		}
		reviews := &undoneReviews{err: harnessloop.ErrTaskFolderBusy}
		r := chi.NewRouter()
		(&controllers.HarnessReviewController{Store: st, Coordinator: reviews}).Register(r)
		rec := doV2JSON(t, r, http.MethodPost, "/sessions/"+string(worker)+"/harness-review/run", map[string]any{"scope": "src/**"})
		require.Equal(t, http.StatusConflict, rec.Code, rec.Body.String())
		require.Equal(t, 1, reviews.started)
		grant, err := st.GetHarnessGrant(ctx, worker)
		require.NoError(t, err)
		require.Equal(t, store.HarnessGrantApproved, grant.ApprovalStatus)
		waiting, err := st.ListPendingGrantQADispatches(ctx)
		require.NoError(t, err)
		require.Empty(t, waiting, "the session had a Grant before: %v", hasGrant)
	}
}

// A review start that an undo stops answers with a code of its own, a reason in words, and the names of locked files.
func TestHarnessReviewRun_NamesWhyAnUndoStopsIt(t *testing.T) {
	st, ctx := sqlitetest.MustOpen(t), context.Background()
	worker := domain.SessionID(addSession(t, st, "p", domain.KindWorker, false))
	_, err := st.UpsertHarnessGrant(ctx, store.UpsertHarnessGrantInput{
		SessionID: worker, Scope: "src/**", Role: "EXECUTOR", Model: "gpt-6.2-sol", OwnerOLID: "OL-1", Phase: store.HarnessPhase2,
	})
	require.NoError(t, err)
	_, err = st.ApproveHarnessGrantWithBaseRevision(ctx, worker, "ok", "base")
	require.NoError(t, err)
	for _, tc := range []struct {
		err    error
		status int
		code   string
	}{
		{harnessloop.ErrWorkerTurnFirst, http.StatusConflict, "HARNESS_WORKER_TURN_FIRST"},
		{fmt.Errorf("start: %w", harnessloop.ErrTaskFolderBusy), http.StatusConflict, "HARNESS_TASK_FOLDER_BUSY"},
		{fmt.Errorf("start: %w", &harnessloop.TaskFilesLockedError{Files: []string{"src/open.js"}}), http.StatusConflict, "HARNESS_TASK_FILES_LOCKED"},
		{store.ErrHarnessUnifiedRunNotFound, http.StatusNotFound, "HARNESS_UNIFIED_RUN_NOT_FOUND"},
		{store.ErrHarnessRunBusy, http.StatusConflict, "HARNESS_RUN_BUSY"}, // as before
		{harnessloop.ErrScopeViolation, http.StatusConflict, "HARNESS_SCOPE_VIOLATION"},
	} {
		r := chi.NewRouter()
		(&controllers.HarnessReviewController{Store: st, Coordinator: &undoneReviews{err: tc.err}}).Register(r)
		rec := doV2JSON(t, r, http.MethodPost, "/sessions/"+string(worker)+"/harness-review/run", nil)
		require.Equal(t, tc.status, rec.Code, rec.Body.String())
		var body struct {
			Code    string         `json:"code"`
			Message string         `json:"message"`
			Details map[string]any `json:"details"`
		}
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
		require.Equal(t, tc.code, body.Code)
		require.NotEmpty(t, body.Message)
		if tc.code == "HARNESS_TASK_FILES_LOCKED" {
			require.Equal(t, []any{"src/open.js"}, body.Details["files"])
		}
	}
}

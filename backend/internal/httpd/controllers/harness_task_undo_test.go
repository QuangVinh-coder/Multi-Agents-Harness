package controllers_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"testing"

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

type taskUndoSvc struct {
	controllers.HarnessUnifiedRunService
	calls int
	err   error
}

func (s *taskUndoSvc) RestoreTask(_ context.Context, projectID domain.ProjectID, batchID, nodeID string) (harnessloop.TaskRestoreReport, error) {
	s.calls++
	if projectID != "p" || batchID != "b" || nodeID != "n" {
		return harnessloop.TaskRestoreReport{}, fmt.Errorf("asked for %s %s %s", projectID, batchID, nodeID)
	}
	return harnessloop.TaskRestoreReport{PutBack: []string{"src/new.js"}, Removed: []string{}}, s.err
}

func (s *taskUndoSvc) UndoTaskAgain(context.Context, domain.ProjectID, string, string) (*harnessloop.TaskUndoReport, error) {
	s.calls++
	return &harnessloop.TaskUndoReport{Removed: []string{"src/new.js"}, PutBack: []string{"src/price.js"}}, s.err
}

func TestHarnessTaskUndoRoutes_OwnerOnThisComputerOnly(t *testing.T) {
	svc := &taskUndoSvc{}
	r := chi.NewRouter()
	r.Use(caller.Middleware)
	(&controllers.HarnessUnifiedRunsController{Service: svc, Store: sqlitetest.MustOpen(t)}).Register(r)
	const restore, undo = "/projects/p/harness-runs/b/nodes/n/restore", "/projects/p/harness-runs/b/nodes/n/undo"

	for _, path := range []string{restore, undo} {
		for who, as := range map[string]func(*http.Request){
			"LAN": func(req *http.Request) { *req = *req.WithContext(requestscope.WithLAN(req.Context())) },
			"agent token": func(req *http.Request) {
				*req = *req.WithContext(access.WithCaller(req.Context(), access.Caller{Kind: access.CallerToken, ID: "tok"}))
			},
			"session": func(req *http.Request) { req.Header.Set(caller.Header, "sess-1") },
		} {
			rec := doV2JSON(t, r, http.MethodPost, path, nil, as)
			require.Equal(t, http.StatusForbidden, rec.Code, "%s %s: %s", who, path, rec.Body.String())
		}
	}
	require.Zero(t, svc.calls, "a refused caller must not reach the undo")

	rec := doV2JSON(t, r, http.MethodPost, restore, nil)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.JSONEq(t, `{"batchId":"b","nodeId":"n","filesPutBack":["src/new.js"],"filesRemoved":[]}`, rec.Body.String())
	rec = doV2JSON(t, r, http.MethodPost, undo, nil)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.Contains(t, rec.Body.String(), `"filesPutBack":["src/price.js"]`)
	require.Equal(t, 2, svc.calls)

	for _, tc := range []struct {
		err    error
		status int
		code   string
	}{
		{&harnessloop.RestoreConflictError{Files: []string{"src/price.js"}}, http.StatusConflict, "HARNESS_TASK_RESTORE_CONFLICT"},
		{fmt.Errorf("%w: b-2", harnessloop.ErrTaskFolderBusy), http.StatusConflict, "HARNESS_TASK_FOLDER_BUSY"},
		{harnessloop.ErrTaskNotUndone, http.StatusConflict, "HARNESS_TASK_NOT_UNDONE"},
		{harnessloop.ErrTaskUndoFinished, http.StatusConflict, "HARNESS_TASK_UNDO_FINISHED"},
		{fmt.Errorf("%w: src/x", harnessloop.ErrTaskUndoUnfinished), http.StatusConflict, "HARNESS_TASK_FILES_LOCKED"},
		{harnessloop.ErrTaskSnapshotMissing, http.StatusNotFound, "HARNESS_TASK_NOT_FOUND"},
		{store.ErrHarnessDAGNodeNotFound, http.StatusNotFound, "HARNESS_TASK_NOT_FOUND"},
		{store.ErrHarnessProtectedBranchLease, http.StatusConflict, "HARNESS_PROTECTED_BRANCH_LEASE"},
	} {
		svc.err = tc.err
		rec := doV2JSON(t, r, http.MethodPost, restore, nil)
		require.Equal(t, tc.status, rec.Code, rec.Body.String())
		var body struct {
			Code    string         `json:"code"`
			Details map[string]any `json:"details"`
		}
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
		require.Equal(t, tc.code, body.Code)
		if tc.code == "HARNESS_TASK_RESTORE_CONFLICT" {
			require.Equal(t, []any{"src/price.js"}, body.Details["files"], "the files are named")
		}
	}
}

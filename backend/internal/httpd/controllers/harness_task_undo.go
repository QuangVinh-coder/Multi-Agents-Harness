package controllers

import (
	"context"
	stderrors "errors"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/apispec"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/envelope"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// HarnessTaskUndoService brings the rejected version of an undone task back, or goes on with an undo that a
// locked file had stopped.
type HarnessTaskUndoService interface {
	RestoreTask(ctx context.Context, projectID domain.ProjectID, batchID, nodeID string) (harnessloop.TaskRestoreReport, error)
	UndoTaskAgain(ctx context.Context, projectID domain.ProjectID, batchID, nodeID string) (*harnessloop.TaskUndoReport, error)
}

// ProjectBatchNodePathParam binds {projectId}, {batchId} and {nodeId} URL path parameters.
type ProjectBatchNodePathParam struct {
	ProjectID string `path:"projectId"`
	BatchID   string `path:"batchId"`
	NodeID    string `path:"nodeId"`
}

// RestoreHarnessTaskResponse is returned by POST .../harness-runs/{batchId}/nodes/{nodeId}/restore.
type RestoreHarnessTaskResponse struct {
	BatchID      string   `json:"batchId"`
	NodeID       string   `json:"nodeId"`
	FilesPutBack []string `json:"filesPutBack"`
	FilesRemoved []string `json:"filesRemoved"`
}

// UndoHarnessTaskResponse is returned by POST .../harness-runs/{batchId}/nodes/{nodeId}/undo.
type UndoHarnessTaskResponse struct {
	BatchID           string   `json:"batchId"`
	NodeID            string   `json:"nodeId"`
	FilesRemoved      []string `json:"filesRemoved"`
	FilesPutBack      []string `json:"filesPutBack"`
	FilesNotPutBack   []string `json:"filesNotPutBack"`
	FilesLeft         []string `json:"filesLeft"`
	CommitsLeftBehind []string `json:"commitsLeftBehind"`
}

// taskUndoTarget admits only the Owner on this computer and reads whose task is meant.
func (c *HarnessUnifiedRunsController) taskUndoTarget(w http.ResponseWriter, r *http.Request, action, what string) (svc HarnessTaskUndoService, pid domain.ProjectID, batchID, nodeID string, ok bool) {
	if c != nil {
		svc, ok = c.Service.(HarnessTaskUndoService)
	}
	if !ok {
		apispec.NotImplemented(w, r, http.MethodPost, "/api/v1/projects/{projectId}/harness-runs/{batchId}/nodes/{nodeId}/"+action)
		return nil, "", "", "", false
	}
	if !requireOwnerLoopbackOnly(w, r, what) {
		return nil, "", "", "", false
	}
	pid = studioProjectID(r)
	batchID, nodeID = strings.TrimSpace(chi.URLParam(r, "batchId")), strings.TrimSpace(chi.URLParam(r, "nodeId"))
	if pid == "" || batchID == "" || nodeID == "" {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "INVALID_PARAMS", "projectId, batchId and nodeId are required", nil)
		return nil, "", "", "", false
	}
	return svc, pid, batchID, nodeID, true
}

func (c *HarnessUnifiedRunsController) restoreTask(w http.ResponseWriter, r *http.Request) {
	svc, pid, batchID, nodeID, ok := c.taskUndoTarget(w, r, "restore", "Restoring a rejected task")
	if !ok {
		return
	}
	rep, err := svc.RestoreTask(context.WithoutCancel(r.Context()), pid, batchID, nodeID)
	if err != nil {
		writeTaskUndoError(w, r, err)
		return
	}
	envelope.WriteJSON(w, http.StatusOK, RestoreHarnessTaskResponse{BatchID: batchID, NodeID: nodeID, FilesPutBack: rep.PutBack, FilesRemoved: rep.Removed})
}

func (c *HarnessUnifiedRunsController) undoTaskAgain(w http.ResponseWriter, r *http.Request) {
	svc, pid, batchID, nodeID, ok := c.taskUndoTarget(w, r, "undo", "Undoing a rejected task")
	if !ok {
		return
	}
	rep, err := svc.UndoTaskAgain(context.WithoutCancel(r.Context()), pid, batchID, nodeID)
	if err != nil {
		writeTaskUndoError(w, r, err)
		return
	}
	envelope.WriteJSON(w, http.StatusOK, UndoHarnessTaskResponse{
		BatchID: batchID, NodeID: nodeID, FilesRemoved: rep.Removed, FilesPutBack: rep.PutBack,
		FilesNotPutBack: rep.NotPutBack, FilesLeft: rep.Left, CommitsLeftBehind: rep.Commits,
	})
}

// writeTaskUndoError answers when a Restore, an undo, or a start after one is refused. The Owner's card chooses its
// words by the code and shows the files that are named. Errors that are not about an undo get the answers of a run.
func writeTaskUndoError(w http.ResponseWriter, r *http.Request, err error) {
	conflict := func(code string, details map[string]any) {
		envelope.WriteAPIError(w, r, http.StatusConflict, "conflict", code, err.Error(), details)
	}
	var changed *harnessloop.RestoreConflictError
	var locked *harnessloop.TaskFilesLockedError
	switch {
	case stderrors.As(err, &changed):
		conflict("HARNESS_TASK_RESTORE_CONFLICT", map[string]any{"files": changed.Files})
	case stderrors.Is(err, harnessloop.ErrTaskFolderBusy):
		conflict("HARNESS_TASK_FOLDER_BUSY", nil)
	case stderrors.Is(err, harnessloop.ErrTaskNotUndone):
		conflict("HARNESS_TASK_NOT_UNDONE", nil)
	case stderrors.Is(err, harnessloop.ErrTaskUndoFinished):
		conflict("HARNESS_TASK_UNDO_FINISHED", nil)
	case stderrors.Is(err, harnessloop.ErrNewerTaskStands):
		conflict("HARNESS_TASK_NEWER_STANDS", nil)
	case stderrors.As(err, &locked):
		conflict("HARNESS_TASK_FILES_LOCKED", map[string]any{"files": locked.Files})
	case stderrors.Is(err, harnessloop.ErrTaskUndoUnfinished), stderrors.Is(err, harnessloop.ErrTaskRestoreUnfinished):
		conflict("HARNESS_TASK_FILES_LOCKED", nil)
	case stderrors.Is(err, harnessloop.ErrTaskSnapshotMissing), stderrors.Is(err, store.ErrHarnessDAGNodeNotFound):
		envelope.WriteAPIError(w, r, http.StatusNotFound, "not_found", "HARNESS_TASK_NOT_FOUND", err.Error(), nil)
	default:
		writeUnifiedRunError(w, r, err)
	}
}

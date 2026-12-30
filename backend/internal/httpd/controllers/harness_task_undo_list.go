package controllers

import (
	"context"
	stderrors "errors"
	"net/http"
	"slices"
	"strings"

	"github.com/aoagents/agent-orchestrator/backend/internal/access"
	"github.com/aoagents/agent-orchestrator/backend/internal/caller"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/apispec"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/envelope"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/requestscope"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// HarnessTaskUndoReader says which tasks of a project are undone, restored, or half-way in between.
type HarnessTaskUndoReader interface {
	ListTaskUndos(ctx context.Context, projectID domain.ProjectID, batchID string) ([]harnessloop.TaskUndoStatus, error)
}

// ListHarnessTaskUndosQuery narrows the list to one run.
type ListHarnessTaskUndosQuery struct {
	BatchID string `query:"batchId,omitempty"`
}

// ListHarnessTaskUndosResponse is returned by GET .../harness-task-undos.
type ListHarnessTaskUndosResponse struct {
	ProjectID domain.ProjectID             `json:"projectId"`
	Tasks     []harnessloop.TaskUndoStatus `json:"tasks"`
}

// listTaskUndos tells the Owner's screen, and the orchestrator of the same project, what the Harness took back, what it
// could not, and why. It changes nothing.
func (c *HarnessUnifiedRunsController) listTaskUndos(w http.ResponseWriter, r *http.Request) {
	var reader HarnessTaskUndoReader
	if c != nil {
		reader, _ = c.Service.(HarnessTaskUndoReader)
	}
	if reader == nil {
		apispec.NotImplemented(w, r, http.MethodGet, "/api/v1/projects/{projectId}/harness-task-undos")
		return
	}
	if requestscope.IsLAN(r.Context()) { // the LAN listener stops it before; this holds if that list is ever changed
		envelope.WriteAPIError(w, r, http.StatusNotFound, "not_found", "ROUTE_NOT_FOUND", "Not found", nil)
		return
	}
	projectID := studioProjectID(r)
	if projectID == "" {
		envelope.WriteAPIError(w, r, http.StatusBadRequest, "validation", "INVALID_PROJECT_ID", "projectId is required", nil)
		return
	}
	if !c.mayReadTaskUndos(r, projectID) {
		envelope.WriteAPIError(w, r, http.StatusForbidden, "forbidden", "HARNESS_OTHER_PROJECT",
			"An AI may read the undone tasks of its own project only", nil)
		return
	}
	tasks, err := reader.ListTaskUndos(r.Context(), projectID, strings.TrimSpace(r.URL.Query().Get("batchId")))
	if err != nil {
		writeTaskUndoError(w, r, err)
		return
	}
	if tasks == nil {
		tasks = []harnessloop.TaskUndoStatus{}
	}
	envelope.WriteJSON(w, http.StatusOK, ListHarnessTaskUndosResponse{ProjectID: projectID, Tasks: tasks})
}

// mayReadTaskUndos admits the Owner on this computer, living sessions of the same project, and a token that the Owner made
// for this very project.
// WARNING: the names of files in a project are nobody else's business. A session or a token of another project, a token for
// all projects, a reviewer's token, and an AI that gives no session get no answer.
func (c *HarnessUnifiedRunsController) mayReadTaskUndos(r *http.Request, projectID domain.ProjectID) bool {
	who := access.CallerFrom(r.Context())
	if !fromAgent(r) && who.Kind == access.CallerUser {
		return true
	}
	if who.Kind == access.CallerToken {
		return who.Grant != nil && who.Grant.Harness == nil && slices.Contains(who.Grant.Projects, string(projectID))
	}
	if who.Kind != access.CallerUser && who.Kind != access.CallerSession {
		return false
	}
	asking := firstNonEmptyTrimmed(caller.From(r.Context()), r.Header.Get(caller.Header))
	if who.Kind == access.CallerSession {
		asking = firstNonEmptyTrimmed(who.ID, asking)
	}
	if asking == "" || c.Store == nil {
		return false
	}
	sess, found, err := c.Store.GetSession(r.Context(), domain.SessionID(asking))
	return err == nil && found && !sess.IsTerminated && sess.ProjectID == projectID
}

// isTaskUndoError reports whether a review could not start because of an undo or a Restore, or of a run in the same folder.
func isTaskUndoError(err error) bool {
	var changed *harnessloop.RestoreConflictError
	if stderrors.As(err, &changed) {
		return true
	}
	for _, reason := range []error{
		harnessloop.ErrTaskUndoUnfinished, harnessloop.ErrTaskRestoreUnfinished, harnessloop.ErrTaskFolderBusy, harnessloop.ErrNewerTaskStands,
		harnessloop.ErrTaskSnapshotMissing, harnessloop.ErrStudioDAGBatchBusy, store.ErrHarnessUnifiedRunNotFound, store.ErrHarnessDAGNodeNotFound,
	} {
		if stderrors.Is(err, reason) {
			return true
		}
	}
	return false
}

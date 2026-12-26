package controllers

import (
	"context"
	"net/http"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/apispec"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/envelope"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/requestscope"
)

// HarnessWorkplaceReader says where the tasks of a project work at this moment. It reports false for a project that does not
// exist.
type HarnessWorkplaceReader interface {
	ReadWorkplace(requestContext context.Context, projectID domain.ProjectID) (HarnessWorkplaceResponse, bool, error)
}

// HarnessWorkplaceResponse is returned by GET .../harness-workplace. The badge, the status strip, the cards of the board, and
// the Trace all show these values, and the AI messages are made from the same reading, so that the user and every AI hear
// the same thing.
type HarnessWorkplaceResponse struct {
	ProjectID domain.ProjectID `json:"projectId"`
	// Folder is the folder that the user added to the app.
	Folder           string `json:"folder"`
	TasksShareFolder bool   `json:"tasksShareFolder" description:"True when tasks work directly in the folder, one after another. False for a project made of several repositories, where every task gets a copy."`
	// Branch is empty unless branchState is "named". It is never filled with a guess such as the default branch.
	Branch      string `json:"branch,omitempty"`
	BranchState string `json:"branchState" enum:"named,detached,unreadable"`
	Commit      string `json:"commit,omitempty" description:"Short name of the checked-out commit when no branch is checked out."`
	// UncommittedFiles is the number of lines of "git status --porcelain -uall" in the folder.
	UncommittedFiles int  `json:"uncommittedFiles"`
	FilesCounted     bool `json:"filesCounted" description:"False when Git could not count the files; uncommittedFiles says nothing then."`
	// Refusal is the reason why no task that writes can start now. It is empty when one can.
	Refusal string `json:"refusal,omitempty"`
	// Sentence is, word for word, what a worker that starts now is told about its workplace.
	Sentence string                   `json:"sentence,omitempty"`
	Working  *HarnessFolderWriterDTO  `json:"working,omitempty"`
	Waiting  []HarnessFolderWriterDTO `json:"waiting"`
	Copies   []HarnessTaskCopyDTO     `json:"copies"`
}

// HarnessFolderWriterDTO names a task or a run that writes in the project folder or waits to write there.
type HarnessFolderWriterDTO struct {
	SessionID domain.SessionID `json:"sessionId,omitempty"`
	BatchID   string           `json:"batchId,omitempty"`
	Name      string           `json:"name"`
}

// HarnessTaskCopyDTO says where a living task works that has its own copy of the project.
type HarnessTaskCopyDTO struct {
	SessionID   domain.SessionID `json:"sessionId"`
	Folder      string           `json:"folder"`
	Branch      string           `json:"branch,omitempty"`
	BranchState string           `json:"branchState" enum:"named,detached,unreadable"`
	Commit      string           `json:"commit,omitempty"`
}

// getWorkplace tells the screen where the tasks of a project work now, and who writes there. It changes nothing.
func (controller *HarnessUnifiedRunsController) getWorkplace(responseWriter http.ResponseWriter, request *http.Request) {
	var reader HarnessWorkplaceReader
	if controller != nil {
		reader, _ = controller.Service.(HarnessWorkplaceReader)
	}
	if reader == nil {
		apispec.NotImplemented(responseWriter, request, http.MethodGet, "/api/v1/projects/{projectId}/harness-workplace")
		return
	}
	if requestscope.IsLAN(request.Context()) { // the LAN listener stops it before; this holds if that list is ever changed
		envelope.WriteAPIError(responseWriter, request, http.StatusNotFound, "not_found", "ROUTE_NOT_FOUND", "Not found", nil)
		return
	}
	projectID := studioProjectID(request)
	if projectID == "" {
		envelope.WriteAPIError(responseWriter, request, http.StatusBadRequest, "validation", "INVALID_PROJECT_ID", "projectId is required", nil)
		return
	}
	// WARNING: the answer names folders of this computer and the names of tasks. The same callers may read it as the list of
	// undone tasks, and nobody else.
	if !controller.mayReadTaskUndos(request, projectID) {
		envelope.WriteAPIError(responseWriter, request, http.StatusForbidden, "forbidden", "HARNESS_OTHER_PROJECT",
			"An AI may read the workplace of its own project only", nil)
		return
	}
	answer, found, readError := reader.ReadWorkplace(request.Context(), projectID)
	if readError != nil {
		writeUnifiedRunError(responseWriter, request, readError)
		return
	}
	if !found {
		envelope.WriteAPIError(responseWriter, request, http.StatusNotFound, "not_found", "PROJECT_NOT_FOUND", "Unknown project", nil)
		return
	}
	envelope.WriteJSON(responseWriter, http.StatusOK, answer)
}

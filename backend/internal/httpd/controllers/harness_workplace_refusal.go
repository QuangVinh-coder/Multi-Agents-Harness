package controllers

import (
	"errors"
	"net/http"

	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/envelope"
	"github.com/aoagents/agent-orchestrator/backend/internal/workplace"
)

// writeWorkplaceRefusal answers a run or a review that may not start because of the place where it would work: no work
// branch is checked out in the project folder, a task of the run lives in a copy, or the request names an integration
// session. Each reason has its own code and says in "details" what it is about, so that the screen can tell the user in the
// user's language. It reports false for every other error and has written nothing then.
func writeWorkplaceRefusal(responseWriter http.ResponseWriter, request *http.Request, refusal error) bool {
	var noWorkBranch *workplace.NoWorkBranchError
	if errors.As(refusal, &noWorkBranch) {
		details := map[string]any{
			"folder":      noWorkBranch.Place.Folder,
			"branch":      noWorkBranch.Place.Branch,
			"branchState": string(noWorkBranch.Place.BranchState),
		}
		envelope.WriteAPIError(responseWriter, request, http.StatusConflict, "conflict", "HARNESS_PROTECTED_BRANCH_LEASE", refusal.Error(), details)
		return true
	}
	var tasksInCopies *harnessloop.TasksInCopiesError
	if errors.As(refusal, &tasksInCopies) {
		details := map[string]any{"tasks": tasksInCopies.Tasks}
		envelope.WriteAPIError(responseWriter, request, http.StatusConflict, "conflict", "HARNESS_TASK_IN_COPY", refusal.Error(), details)
		return true
	}
	if errors.Is(refusal, harnessloop.ErrIntegrationSessionGone) {
		envelope.WriteAPIError(responseWriter, request, http.StatusConflict, "conflict", "HARNESS_INTEGRATION_SESSION_GONE", refusal.Error(), nil)
		return true
	}
	return false
}

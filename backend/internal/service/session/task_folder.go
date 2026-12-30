package session

import (
	"context"
	"strings"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/apierr"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
	"github.com/aoagents/agent-orchestrator/backend/internal/workplace"
)

// WorkBranchCheck returns the reason why no task may write in the project folder now, for example because "main" is checked
// out there, or nil when one may.
type WorkBranchCheck func(requestContext context.Context, project domain.ProjectRecord) error

// SetWorkBranchCheck installs the check that every new writing task has to pass. Without it no task is refused.
func (service *Service) SetWorkBranchCheck(check WorkBranchCheck) { service.workBranchCheck = check }

// needsOwnCopy reports whether a task gets a separate Git worktree although the tasks of its project share one folder. That
// is a task that names its own branch or the branch it starts from, and work that nobody sits in front of: automations and
// tracker issues. A fork gets a copy as well, because it goes on from a conversation about other files.
func needsOwnCopy(config ports.SpawnConfig) bool {
	return strings.TrimSpace(config.Branch) != "" ||
		strings.TrimSpace(config.BaseBranch) != "" ||
		config.AutomationRunID != nil ||
		strings.TrimSpace(string(config.IssueID)) != "" ||
		config.Fork != nil
}

// placeInFolder decides whether a new session works in the project folder or in a copy. The old setting of the project that
// once chose between the two is not read. A writing task for the project folder is refused here, before anything of it
// exists, while no work branch is checked out there.
//
// The orchestrator always works in the project folder, so that it sees the files that its tasks write. It is not refused on
// "main": it plans and reads, and it is the one who can tell the user what to do.
func (service *Service) placeInFolder(requestContext context.Context, config *ports.SpawnConfig, project domain.ProjectRecord) error {
	if !project.TasksShareFolder() {
		return nil
	}
	if config.Kind == domain.KindOrchestrator {
		config.InPlaceWorkspace = true
		return nil
	}
	if config.Kind != domain.KindWorker || needsOwnCopy(*config) {
		return nil
	}
	config.InPlaceWorkspace = true
	if config.ReadOnly || service.workBranchCheck == nil {
		return nil
	}
	return toWorkBranchError(service.workBranchCheck(requestContext, project))
}

// toWorkBranchError gives the refusal the code under which the screen shows it in the user's language, together with the
// folder and the branch that the text names.
func toWorkBranchError(refusal error) error {
	var noWorkBranch *workplace.NoWorkBranchError
	if !errors.As(refusal, &noWorkBranch) {
		return refusal
	}
	return apierr.Conflict("HARNESS_PROTECTED_BRANCH_LEASE", noWorkBranch.Error(), map[string]any{
		"folder":      noWorkBranch.Place.Folder,
		"branch":      noWorkBranch.Place.Branch,
		"branchState": string(noWorkBranch.Place.BranchState),
	})
}

// writeCheckRenewer is the part of the session manager that keeps the write check of a running worker in place.
type writeCheckRenewer interface {
	RenewWriteCheck(requestContext context.Context, sessionID domain.SessionID) error
}

// RenewWriteCheck makes sure that the agent of a running worker still asks before it writes a file. The Harness calls it before
// each message, because the undo of an earlier task takes the settings of that check out of the project folder with the rest.
func (service *Service) RenewWriteCheck(requestContext context.Context, sessionID domain.SessionID) error {
	renewer, isSupported := service.manager.(writeCheckRenewer)
	if !isSupported {
		return nil
	}
	return renewer.RenewWriteCheck(requestContext, sessionID)
}

package daemon

import (
	"context"
	"fmt"
	"strings"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	reviewcore "github.com/aoagents/agent-orchestrator/backend/internal/review"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite"
	"github.com/aoagents/agent-orchestrator/backend/internal/workplace"
)

// projectWorkplaceSentence says where a task of the project works at this moment, in the words that every AI message and the
// screen use. It is empty when the project is unknown, because then nobody knows whether the folder is a copy.
func projectWorkplaceSentence(requestContext context.Context, store *sqlite.Store, projectID domain.ProjectID, folder string, audience workplace.Audience) string {
	if store == nil {
		return ""
	}
	project, found, readError := store.GetProject(requestContext, string(projectID))
	if readError != nil || !found {
		return ""
	}
	return workplace.ForProject(requestContext, project, folder).Sentence(audience)
}

// writeWorkerWorkplace tells a worker where it works. It is read when the message is sent: the branch may have changed since
// the worker heard it last, and other tasks may have left new files.
func writeWorkerWorkplace(requestContext context.Context, builder *strings.Builder, store *sqlite.Store, sessionID domain.SessionID, folder string, audience workplace.Audience) {
	if store == nil {
		return
	}
	session, found, readError := store.GetSession(requestContext, sessionID)
	if readError != nil || !found {
		return
	}
	if strings.TrimSpace(folder) == "" {
		folder = session.Metadata.WorkspacePath
	}
	sentence := projectWorkplaceSentence(requestContext, store, session.ProjectID, folder, audience)
	if sentence != "" {
		builder.WriteString(sentence + "\n")
	}
}

// reviewerWorkplaceSentence gives contract writer, QA, tester, and CTO the workplace as readers.
func reviewerWorkplaceSentence(store *sqlite.Store) reviewcore.WorkplaceSentence {
	return func(requestContext context.Context, projectID domain.ProjectID, folder string) string {
		return projectWorkplaceSentence(requestContext, store, projectID, folder, workplace.Reader)
	}
}

// refuseProjectBranch refuses a run while the project folder is on "main", "master", a branch that the project protects, or
// no branch at all. The project's default branch is no reason by itself: it may well be the work branch.
func refuseProjectBranch(store *sqlite.Store) func(requestContext context.Context, project domain.ProjectRecord) error {
	return func(requestContext context.Context, project domain.ProjectRecord) error {
		policy, readError := store.GetHarnessProjectPolicy(requestContext, domain.ProjectID(project.ID))
		if readError != nil {
			return fmt.Errorf("read the protected branches of the project: %w", readError)
		}
		return harnessloop.RefuseWithoutWorkBranch(requestContext, project.Path, policy.ProtectedBranches)
	}
}

// writeCheckRenewer is the part of the session service that keeps the write check of a running worker in place.
type writeCheckRenewer interface {
	RenewWriteCheck(requestContext context.Context, sessionID domain.SessionID) error
}

// renewWriteCheck runs before the Harness sends a message to a worker. The agent of the worker may be running already. It then
// gets the message without a new start, and the undo of an earlier task may have removed the settings that make it ask before
// each write. No message goes out when they cannot be put back, because the worker could then write outside the project folder.
//
// A process that starts because of the message needs nothing from here: it is checked when it starts, for the vendor that
// really starts (see CheckChatLaunch in package sessionmanager).
func renewWriteCheck(requestContext context.Context, sessionService any, sessionID domain.SessionID) error {
	renewer, isSupported := sessionService.(writeCheckRenewer)
	if !isSupported {
		return nil
	}
	renewError := renewer.RenewWriteCheck(requestContext, sessionID)
	if renewError != nil {
		return fmt.Errorf("keep the writes of the worker inside its folder: %w", renewError)
	}
	return nil
}

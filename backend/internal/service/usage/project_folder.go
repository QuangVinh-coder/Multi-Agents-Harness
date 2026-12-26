package usage

import (
	"context"
	"fmt"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/workplace"
)

// projectReader is the part of the store that says where a project is.
type projectReader interface {
	GetProject(requestContext context.Context, projectID string) (domain.ProjectRecord, bool, error)
}

// worksInProjectFolder reports whether a session works in the folder that the user added to the app, together with the other
// tasks of the project, and not in a copy of its own.
func (collector *Collector) worksInProjectFolder(requestContext context.Context, session domain.SessionRecord) (bool, error) {
	projects, readable := collector.store.(projectReader)
	if !readable || session.ProjectID == "" {
		return false, nil
	}
	project, found, readError := projects.GetProject(requestContext, string(session.ProjectID))
	if readError != nil {
		return false, fmt.Errorf("read the project of session %s: %w", session.ID, readError)
	}
	return found && workplace.SameFolder(session.Metadata.WorkspacePath, project.Path), nil
}

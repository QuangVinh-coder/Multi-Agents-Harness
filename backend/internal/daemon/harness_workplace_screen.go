package daemon

import (
	"context"
	"errors"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	"github.com/aoagents/agent-orchestrator/backend/internal/httpd/controllers"
	"github.com/aoagents/agent-orchestrator/backend/internal/workplace"
)

// ReadWorkplace tells the screen where the tasks of the project work now and who writes there. It is the same reading that
// the messages to the AI are made from, taken anew for every request, so a branch that the user checks out in a terminal
// shows up with the next request.
func (service *harnessStudioDAGService) ReadWorkplace(requestContext context.Context, projectID domain.ProjectID) (controllers.HarnessWorkplaceResponse, bool, error) {
	if service == nil || service.store == nil {
		return controllers.HarnessWorkplaceResponse{}, false, errors.New("the project store is unavailable")
	}
	project, found, projectError := service.store.GetProject(requestContext, string(projectID))
	if projectError != nil || !found {
		return controllers.HarnessWorkplaceResponse{}, false, projectError
	}
	place := workplace.ForProject(requestContext, project, "")
	answer := controllers.HarnessWorkplaceResponse{
		ProjectID:        projectID,
		Folder:           place.Folder,
		TasksShareFolder: project.TasksShareFolder(),
		Branch:           place.Branch,
		BranchState:      string(place.BranchState),
		Commit:           place.Commit,
		UncommittedFiles: place.UncommittedFiles,
		FilesCounted:     place.FilesCounted,
		Waiting:          []controllers.HarnessFolderWriterDTO{},
	}
	if answer.TasksShareFolder {
		answer.Sentence = place.Sentence(workplace.NewWorker)
		refusal, refusalError := service.refusalFor(requestContext, project)
		if refusalError != nil {
			return controllers.HarnessWorkplaceResponse{}, false, refusalError
		}
		answer.Refusal = refusal
	}
	writersError := service.addFolderWriters(requestContext, project.Path, &answer)
	if writersError != nil {
		return controllers.HarnessWorkplaceResponse{}, false, writersError
	}
	copies, copiesError := service.copiesOfTasks(requestContext, project)
	if copiesError != nil {
		return controllers.HarnessWorkplaceResponse{}, false, copiesError
	}
	answer.Copies = copies
	return answer, true, nil
}

// refusalFor returns the words with which a task that writes would be refused now, or nothing when it may start.
func (service *harnessStudioDAGService) refusalFor(requestContext context.Context, project domain.ProjectRecord) (string, error) {
	refusal := refuseProjectBranch(service.store)(requestContext, project)
	if refusal == nil {
		return "", nil
	}
	if !errors.Is(refusal, workplace.ErrNoWorkBranch) {
		return "", refusal
	}
	return refusal.Error(), nil
}

// addFolderWriters names who writes in the project folder and who waits, as the one lock of the folder knows it.
func (service *harnessStudioDAGService) addFolderWriters(requestContext context.Context, folder string, answer *controllers.HarnessWorkplaceResponse) error {
	snapshots, openError := harnessloop.TaskSnapshotsForStore(requestContext, service.store)
	if openError != nil {
		return openError
	}
	working, waiting := snapshots.FolderWriters(folder)
	if working != nil {
		writer := toFolderWriterDTO(*working)
		answer.Working = &writer
	}
	for _, writer := range waiting {
		answer.Waiting = append(answer.Waiting, toFolderWriterDTO(writer))
	}
	return nil
}

func toFolderWriterDTO(writer harnessloop.FolderWriter) controllers.HarnessFolderWriterDTO {
	return controllers.HarnessFolderWriterDTO{SessionID: writer.SessionID, BatchID: writer.BatchID, Name: writer.Name}
}

// copiesOfTasks lists the living tasks that do not work in the project folder, each with the branch of its own copy. Their
// uncommitted files are not counted, because the screen asks often and every count makes Git read a whole folder.
func (service *harnessStudioDAGService) copiesOfTasks(requestContext context.Context, project domain.ProjectRecord) ([]controllers.HarnessTaskCopyDTO, error) {
	copies := []controllers.HarnessTaskCopyDTO{}
	sessions, listError := service.store.ListSessions(requestContext, domain.ProjectID(project.ID))
	if listError != nil {
		return nil, listError
	}
	for _, session := range sessions {
		folder := session.Metadata.WorkspacePath
		if session.IsTerminated || session.IsTaskPreparation || folder == "" || workplace.SameFolder(folder, project.Path) {
			continue
		}
		place := workplace.ReadBranch(requestContext, folder, project.Path)
		copies = append(copies, controllers.HarnessTaskCopyDTO{
			SessionID:   session.ID,
			Folder:      place.Folder,
			Branch:      place.Branch,
			BranchState: string(place.BranchState),
			Commit:      place.Commit,
		})
	}
	return copies, nil
}

package daemon

import (
	"context"
	"os"
	"path/filepath"
	"regexp"
	"testing"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
)

// The New Task dialog used to prepare a copy as soon as it was opened, and a prepared copy won over every other folder.
func TestProjectFolder_TheOpenDialogPreparesNoCopy(test *testing.T) {
	fixture := newShopFixture(test)
	filesBefore, gitBefore := filesIn(test, fixture.folder), gitState(test, fixture.folder)
	checkNothingChanged := func(when string) {
		test.Helper()
		time.Sleep(shopQuiet) // a copy is made in the background
		if copies := worktreesOf(test, fixture.folder); len(copies) != 1 {
			test.Errorf("%s: a copy was made: %v", when, copies)
		}
		if gitAfter := gitState(test, fixture.folder); gitAfter != gitBefore {
			test.Errorf("%s: Git changed from\n%s\nto\n%s", when, gitBefore, gitAfter)
		}
		for file, content := range filesBefore {
			if now := filesIn(test, fixture.folder)[file]; now != content {
				test.Errorf("%s: %s changed from %q to %q", when, file, content, now)
			}
		}
	}

	closedDialog, prepareError := fixture.service.PrepareTask(context.Background(), shopProjectID)
	if prepareError != nil || closedDialog == "" {
		test.Fatalf("the dialog got no place for its attachments: %q, %v", closedDialog, prepareError)
	}
	checkNothingChanged("with the dialog open")
	if cancelError := fixture.service.CancelTaskPreparation(context.Background(), closedDialog); cancelError != nil {
		test.Fatal(cancelError)
	}
	checkNothingChanged("after the dialog was closed")

	usedDialog, prepareError := fixture.service.PrepareTask(context.Background(), shopProjectID)
	if prepareError != nil {
		test.Fatal(prepareError)
	}
	task := fixture.mustFile(test, "price list", func(config *ports.SpawnConfig) { config.TaskPreparation = domain.TaskPreparationToken(usedDialog) })
	fixture.waitUntilBegun(test, task.ID)
	if workplace := fixture.stored(test, task.ID).Metadata.WorkspacePath; !sameFolder(workplace, fixture.folder) {
		test.Errorf("the task of the dialog works in %q", workplace)
	}
	checkNothingChanged("after the task started")
}

// Attachments lie in the folder in which the agent reads them. Two tasks share that folder now, so the file of one must not
// replace the file of the other, and none of them may show up as a change of the project.
func TestProjectFolder_AttachmentsOfTwoTasksDoNotMeet(test *testing.T) {
	fixture := newShopFixture(test)
	statusBefore := shopGit(test, fixture.folder, "status", "--porcelain", "-uall")
	withAttachment := func(content string) func(config *ports.SpawnConfig) {
		return func(config *ports.SpawnConfig) {
			config.Attachments = []ports.SpawnAttachment{{Ext: ".txt", Data: []byte(content)}}
		}
	}
	reference := regexp.MustCompile(`\.ao/attachments/\S+\.txt`)
	attached := map[domain.SessionID]string{}
	var tasks []domain.SessionID
	for _, content := range []string{"list of the first task", "list of the second task"} {
		task := fixture.mustFile(test, content, withAttachment(content))
		fixture.waitUntilBegun(test, task.ID)
		file := reference.FindString(fixture.stored(test, task.ID).Metadata.Prompt)
		if file == "" {
			test.Fatalf("the message of %s names no attachment: %q", task.ID, fixture.stored(test, task.ID).Metadata.Prompt)
		}
		attached[task.ID] = file
		tasks = append(tasks, task.ID)
		fixture.workers.finish(task.ID)
	}
	checkContent := func(task domain.SessionID, want string) {
		test.Helper()
		content, readError := os.ReadFile(filepath.Join(fixture.folder, filepath.FromSlash(attached[task])))
		if readError != nil || string(content) != want {
			test.Errorf("the attachment of %s holds %q, %v; want %q", task, content, readError, want)
		}
	}
	checkContent(tasks[0], "list of the first task")
	checkContent(tasks[1], "list of the second task")
	if status := shopGit(test, fixture.folder, "status", "--porcelain", "-uall"); status != statusBefore {
		test.Errorf("git status shows the attachments:\n%s", status)
	}

	if _, killError := fixture.sessions.Kill(context.Background(), tasks[0]); killError != nil {
		test.Fatal(killError)
	}
	checkContent(tasks[1], "list of the second task")
}

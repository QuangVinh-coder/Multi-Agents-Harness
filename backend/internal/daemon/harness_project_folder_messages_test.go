package daemon

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"path/filepath"
	"strings"
	"testing"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
	sqlitestore "github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// shopMessages sends the messages of a run to one worker through the daemon's own functions and keeps what the worker got.
type shopMessages struct {
	*shopRuns
	task     domain.SessionRecord
	sessions *checkedSessions
	logger   *slog.Logger
}

// checkedSessions is a scripted session service that can also say that the write check of a worker is not in place.
type checkedSessions struct {
	*fakeGrantConfigSessionService
	checkError error
	checked    int
}

func (sessions *checkedSessions) RenewWriteCheck(context.Context, domain.SessionID) error {
	sessions.checked++
	return sessions.checkError
}

func newShopMessages(test *testing.T, folder string) *shopMessages {
	test.Helper()
	runs := newShopRuns(test)
	if folder == "" {
		folder = runs.folder
	} else {
		shopGit(test, runs.folder, "worktree", "add", "-b", "task-branch", folder)
	}
	task := runs.approvedTask(test, "Invoice", folder)
	sessions := &checkedSessions{fakeGrantConfigSessionService: &fakeGrantConfigSessionService{sess: domain.Session{SessionRecord: task}}}
	return &shopMessages{shopRuns: runs, task: task, sessions: sessions, logger: slog.New(slog.NewTextHandler(io.Discard, nil))}
}

func (messages *shopMessages) sendFirst() error { return messages.sendFirstWithScope(shopScope) }

func (messages *shopMessages) sendFirstWithScope(scope string) error {
	return buildHarnessInitialExecFn("", messages.store, messages.sessions, nil, messages.logger)(context.Background(), harnessloop.InitialExecRequest{
		SessionID: messages.task.ID, ProjectID: shopProjectID, WorktreePath: messages.task.Metadata.WorkspacePath, Scope: scope,
		ExecutorProvider: "codex", ExecutorModel: "gpt-6.2-sol",
	})
}

func (messages *shopMessages) sendRepair() error {
	return buildHarnessAutoFixFn(messages.store, messages.sessions, messages.logger)(context.Background(), harnessloop.FixRequest{
		SessionID: messages.task.ID, WorktreePath: messages.task.Metadata.WorkspacePath, Stage: sqlitestore.HarnessStageQA, Revision: "revision-1",
		ExecutorProvider: "codex", ExecutorModel: "gpt-6.2-sol",
	})
}

func (messages *shopMessages) sendToFreshWorker() error {
	return buildHarnessAutoFixFreshSessionFn("", messages.store, messages.sessions, nil, nil, messages.logger)(context.Background(), harnessloop.FreshSessionFixRequest{
		SessionID: messages.task.ID, ProjectID: shopProjectID, WorktreePath: messages.task.Metadata.WorkspacePath, AllowedScope: shopScope,
		CurrentProvider: "codex", CurrentModel: "gpt-6.2-sol", CTODirective: "read the price from the list",
	})
}

func (messages *shopMessages) lastMessage(test *testing.T) string {
	test.Helper()
	if len(messages.sessions.sentMessages) == 0 {
		test.Fatal("the worker got no message")
	}
	return messages.sessions.sentMessages[len(messages.sessions.sentMessages)-1]
}

// Every message of a run to a worker says where it works, and says what is true when that message goes out.
func TestProjectFolder_EveryMessageToAWorkerNamesItsWorkplace(test *testing.T) {
	messages := newShopMessages(test, "")
	directly := "You work directly in the project folder `" + messages.folder + "` on the checked-out branch `"
	const rules = "Create and change files only inside this folder. Do not commit, push, stage, or switch branches."

	if sendError := messages.sendFirst(); sendError != nil {
		test.Fatal(sendError)
	}
	first := messages.lastMessage(test)
	for _, words := range []string{directly + "work`.", "It holds 2 older uncommitted files", rules} {
		if !strings.Contains(first, words) {
			test.Errorf("the first message does not say %q; it begins with %.300q", words, first)
		}
	}

	for name, send := range map[string]func() error{"repair": messages.sendRepair, "repair by a fresh worker": messages.sendToFreshWorker} {
		test.Run(name, func(test *testing.T) {
			branch := "branch-" + strings.ReplaceAll(name, " ", "-")
			shopGit(test, messages.folder, "switch", "-c", branch)
			before := gitState(test, messages.folder)
			if sendError := send(); sendError != nil {
				test.Fatal(sendError)
			}
			message := messages.lastMessage(test)
			for _, words := range []string{directly + branch + "`.", "It holds 2 uncommitted files, new work and older files together", rules} {
				if !strings.Contains(message, words) {
					test.Errorf("the message does not say %q; it begins with %.300q", words, message)
				}
			}
			if strings.Count(message, "You work directly in the project folder") > 1 {
				test.Error("the message says it twice")
			}
			if after := gitState(test, messages.folder); after != before {
				test.Errorf("telling the worker changed Git:\n%s\nbefore\n%s", after, before)
			}
		})
	}
}

func TestProjectFolder_AWorkerInACopyHearsThatItIsOne(test *testing.T) {
	messages := newShopMessages(test, filepath.Join(test.TempDir(), "copy"))
	if sendError := messages.sendFirst(); sendError != nil {
		test.Fatal(sendError)
	}
	first := messages.lastMessage(test)
	for _, words := range []string{
		"You work in a copy of the project (a separate Git worktree) at `" + messages.task.Metadata.WorkspacePath + "`",
		"on the checked-out branch `task-branch`",
		"Uncommitted files of the project folder `" + messages.folder + "` are not visible here.",
	} {
		if !strings.Contains(first, words) {
			test.Errorf("the message does not say %q; it begins with %.300q", words, first)
		}
	}
	if strings.Contains(first, "Do not commit") {
		test.Error("a worker in a copy is told not to commit; there it has a branch of its own")
	}
}

func TestProjectFolder_ATaskThatOnlyReadsHearsThatItMayNotWrite(test *testing.T) {
	messages := newShopMessages(test, "")
	if sendError := messages.sendFirstWithScope("READ_ONLY"); sendError != nil {
		test.Fatal(sendError)
	}
	first := messages.lastMessage(test)
	if !strings.Contains(first, "This folder is read only for you: never create, change, or delete a file in it.") {
		test.Errorf("nothing says that the folder is read only; the message begins with %.300q", first)
	}
	if strings.Contains(first, "Create and change files only inside this folder.") {
		test.Error("a task that only reads is invited to write")
	}
}

// A message is what makes a worker write. It may not go out while nothing would stop a write outside the folder.
func TestProjectFolder_NoMessageGoesOutWithoutTheWriteCheck(test *testing.T) {
	messages := newShopMessages(test, "")
	sends := map[string]func() error{"first": messages.sendFirst, "repair": messages.sendRepair, "fresh worker": messages.sendToFreshWorker}
	checkBroken := errors.New("the settings file is locked")
	for name, send := range sends {
		test.Run(name, func(test *testing.T) {
			messages.sessions.checkError = checkBroken
			before := len(messages.sessions.sentMessages)
			sendError := send()
			if !errors.Is(sendError, checkBroken) {
				test.Errorf("got %v, want the reason %v", sendError, checkBroken)
			}
			if len(messages.sessions.sentMessages) != before {
				test.Error("the worker got its message although nothing checks its writes")
			}
			messages.sessions.checkError, messages.sessions.checked = nil, 0
			if sendError := send(); sendError != nil {
				test.Fatalf("with the check in place: %v", sendError)
			}
			if len(messages.sessions.sentMessages) != before+1 || messages.sessions.checked == 0 {
				test.Errorf("with the check in place %d messages went out after %d checks", len(messages.sessions.sentMessages)-before, messages.sessions.checked)
			}
		})
	}
}

package daemon

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
)

func TestProjectFolder_ATaskOfTheBoardWorksThereAndSeesUncommittedFiles(test *testing.T) {
	waysToFile := map[string]func(config *ports.SpawnConfig){
		"new task dialog":              nil,
		"ao spawn, chat":               func(config *ports.SpawnConfig) { config.Async = false },
		"ao spawn, chat, Claude":       func(config *ports.SpawnConfig) { config.Async, config.Harness = false, domain.HarnessClaudeCode },
		"new task dialog, Antigravity": func(config *ports.SpawnConfig) { config.Harness = domain.HarnessAgy },
	}
	for name, change := range waysToFile {
		test.Run(name, func(test *testing.T) {
			fixture := newShopFixture(test)
			filesBefore, gitBefore := filesIn(test, fixture.folder), gitState(test, fixture.folder)
			seen := make(chan string, 1)
			fixture.workers.work = func(_ domain.SessionID, folder string) {
				content, readError := os.ReadFile(filepath.Join(folder, "older-idea.js"))
				if readError != nil {
					seen <- readError.Error()
					return
				}
				seen <- string(content)
			}

			session := fixture.mustFile(test, "price list", change)
			fixture.waitUntilBegun(test, session.ID)

			if content := <-seen; content != "new file of the user\n" {
				test.Errorf("the worker reads of the user's uncommitted file: %q", content)
			}
			waitUntil(test, "the task is ready", func() bool {
				return fixture.stored(test, session.ID).ProvisionState == domain.SessionProvisionReady
			})
			stored := fixture.stored(test, session.ID)
			if !sameFolder(stored.Metadata.WorkspacePath, fixture.folder) {
				test.Errorf("the task works in %q, want the project folder %q", stored.Metadata.WorkspacePath, fixture.folder)
			}
			if copies := worktreesOf(test, fixture.folder); len(copies) != 1 {
				test.Errorf("a copy was made: %v", copies)
			}
			fixture.workers.finish(session.ID)
			if _, killError := fixture.sessions.Kill(context.Background(), session.ID); killError != nil {
				test.Fatal(killError)
			}
			if gitAfter := gitState(test, fixture.folder); gitAfter != gitBefore {
				test.Errorf("the task changed the Git state of the project.\nbefore:\n%s\nafter:\n%s", gitBefore, gitAfter)
			}
			filesAfter := filesIn(test, fixture.folder)
			for file, content := range filesBefore {
				if filesAfter[file] != content {
					test.Errorf("%s changed from %q to %q", file, content, filesAfter[file])
				}
			}
			for _, command := range []string{"setup-was-here.txt", "removal-was-here.txt"} {
				if _, ran := filesAfter[command]; ran {
					test.Errorf("a command that is meant for copies ran in the project folder: %s", command)
				}
			}
			status := shopGit(test, fixture.folder, "status", "--porcelain", "-uall")
			if status != "M index.js\n?? older-idea.js" {
				test.Errorf("git status shows files of the app:\n%s", status)
			}
		})
	}
}

func sameFolder(first, second string) bool {
	firstInfo, firstError := os.Stat(first)
	secondInfo, secondError := os.Stat(second)
	return firstError == nil && secondError == nil && os.SameFile(firstInfo, secondInfo)
}

func TestProjectFolder_OnlySomeTasksGetACopy(test *testing.T) {
	needsCopy := map[string]func(config *ports.SpawnConfig){
		"a branch of its own": func(config *ports.SpawnConfig) { config.Branch = "feature/own" },
		"a tracker issue":     func(config *ports.SpawnConfig) { config.IssueID = "shop#7" },
	}
	for name, change := range needsCopy {
		test.Run(name, func(test *testing.T) {
			fixture := newShopFixture(test)
			// An automation and an issue start from the shared branch, so the project needs a remote as in real life.
			shopGit(test, fixture.folder, "remote", "add", "origin", fixture.folder)
			shopGit(test, fixture.folder, "fetch", "origin")
			shopGit(test, fixture.folder, "remote", "set-head", "origin", "work")
			session, fileError := fixture.file(test, "copy", change)
			if fileError != nil {
				test.Fatalf("file: %v", fileError)
			}
			waitUntil(test, "the task has a folder", func() bool {
				return fixture.stored(test, session.ID).Metadata.WorkspacePath != ""
			})
			folder := fixture.stored(test, session.ID).Metadata.WorkspacePath
			if sameFolder(folder, fixture.folder) {
				test.Fatalf("the task works in the project folder, want a copy")
			}
			if !strings.HasPrefix(filepath.Clean(folder), filepath.Clean(fixture.dataDir)) {
				test.Errorf("the copy lies at %q, outside the data folder of the app", folder)
			}
		})
	}
}

func TestProjectFolder_TheSecondTaskWaitsAndGoesOnWithTheCodeOfTheFirst(test *testing.T) {
	waysToFile := map[string]func(config *ports.SpawnConfig){
		"new task dialog": nil,
		"ao spawn, chat":  func(config *ports.SpawnConfig) { config.Async = false },
	}
	for name, change := range waysToFile {
		test.Run(name, func(test *testing.T) {
			fixture := newShopFixture(test)
			seenBySecond := make(chan string, 1)
			var first domain.SessionRecord
			fixture.workers.work = func(sessionID domain.SessionID, folder string) {
				prices := filepath.Join(folder, "prices.js")
				if sessionID == first.ID {
					_ = os.WriteFile(prices, []byte("prices of the first task\n"), 0o644)
					return
				}
				content, _ := os.ReadFile(prices)
				seenBySecond <- string(content)
			}
			fixture.workers.mutex.Lock() // the first worker writes only when the test knows its id
			filed := make(chan domain.SessionRecord, 1)
			go func() { session, _ := fixture.file(test, "first", change); filed <- session }()
			waitUntil(test, "the first task has a row", func() bool {
				sessions, listError := fixture.store.ListAllSessions(context.Background())
				if listError == nil && len(sessions) == 1 {
					first.ID = sessions[0].ID
				}
				return first.ID != ""
			})
			fixture.workers.mutex.Unlock()
			<-filed
			fixture.waitUntilBegun(test, first.ID)

			answered := time.Now()
			second := fixture.mustFile(test, "second", change)
			if waited := time.Since(answered); waited > shopWait/2 {
				test.Errorf("filing the second task took %s: the caller has to be answered at once", waited)
			}
			time.Sleep(shopQuiet)
			if fixture.workers.hasBegun(second.ID) {
				test.Fatalf("two workers write at the same time: %s", fixture.workers.allEvents())
			}
			if waitsFor := waitingNameOf(fixture.stored(test, second.ID)); waitsFor != "first" {
				test.Errorf("the card of the second task says that it waits for %q, want %q", waitsFor, "first")
			}

			fixture.workers.finish(first.ID)
			fixture.waitUntilBegun(test, second.ID)
			if content := <-seenBySecond; content != "prices of the first task\n" {
				test.Errorf("the second task finds %q in the file of the first one", content)
			}
		})
	}
}

func TestProjectFolder_WhoGetsTheFolderNext(test *testing.T) {
	endings := map[string]func(test *testing.T, fixture *shopFixture, first domain.SessionID){
		"the first task finished": func(_ *testing.T, fixture *shopFixture, first domain.SessionID) { fixture.workers.finish(first) },
		"the first task was closed": func(test *testing.T, fixture *shopFixture, first domain.SessionID) {
			if _, killError := fixture.sessions.Kill(context.Background(), first); killError != nil {
				test.Fatal(killError)
			}
		},
	}
	for name, end := range endings {
		test.Run(name, func(test *testing.T) {
			fixture := newShopFixture(test)
			first := fixture.mustFile(test, "first", nil)
			fixture.waitUntilBegun(test, first.ID)
			second := fixture.mustFile(test, "second", nil)
			waitUntil(test, "the second task waits", func() bool { return waitingNameOf(fixture.stored(test, second.ID)) == "first" })
			third := fixture.mustFile(test, "third", nil)
			waitUntil(test, "the third task waits", func() bool { return waitingNameOf(fixture.stored(test, third.ID)) != "" })

			// A waiting task that is closed leaves the queue and never starts.
			if _, killError := fixture.sessions.Kill(context.Background(), second.ID); killError != nil {
				test.Fatal(killError)
			}
			end(test, fixture, first.ID)
			fixture.waitUntilBegun(test, third.ID)
			if fixture.workers.hasBegun(second.ID) {
				test.Error("a closed task was started all the same")
			}
		})
	}
}

func TestProjectFolder_AReadingTaskDoesNotWait(test *testing.T) {
	fixture := newShopFixture(test)
	first := fixture.mustFile(test, "first", nil)
	fixture.waitUntilBegun(test, first.ID)
	reader := fixture.mustFile(test, "look around", func(config *ports.SpawnConfig) {
		config.ReadOnly, config.GrantScope = true, "READ_ONLY"
	})
	waitUntil(test, "the reading task is not held back", func() bool {
		return fixture.stored(test, reader.ID).ProvisionState != domain.SessionProvisionProvisioning
	})
	if waitsFor := waitingNameOf(fixture.stored(test, reader.ID)); waitsFor != "" {
		test.Errorf("a reading task waits for %q", waitsFor)
	}
}

func TestProjectFolder_AFailedStartGivesTheFolderBack(test *testing.T) {
	fixture := newShopFixture(test)
	// Codex is gone for the first task only.
	first, fileError := fixture.file(test, "first", func(config *ports.SpawnConfig) {
		config.Harness, config.Async = "no-such-program", false
	})
	if fileError == nil {
		test.Fatalf("a task without a program started: %+v", first)
	}
	second := fixture.mustFile(test, "second", nil)
	fixture.waitUntilBegun(test, second.ID)
}

func TestProjectFolder_WaitingAndWorkingOutliveTheDaemon(test *testing.T) {
	fixture := newShopFixture(test)
	first := fixture.mustFile(test, "first", nil)
	fixture.waitUntilBegun(test, first.ID)
	second := fixture.mustFile(test, "second", nil)
	waitUntil(test, "the second task waits", func() bool { return waitingNameOf(fixture.stored(test, second.ID)) == "first" })

	fixture.restart(test) // the agent of the first task goes on without the daemon
	waitUntil(test, "the second task waits again", func() bool { return waitingNameOf(fixture.stored(test, second.ID)) == "first" })
	time.Sleep(shopQuiet)
	if fixture.workers.hasBegun(second.ID) {
		test.Fatal("the second task started while the worker of the first one still writes")
	}
	third := fixture.mustFile(test, "third", nil)
	fixture.workers.finish(first.ID)
	fixture.waitUntilBegun(test, second.ID)
	if fixture.workers.hasBegun(third.ID) {
		test.Errorf("a new task overtook the one that waited before the restart: %s", fixture.workers.allEvents())
	}
	fixture.workers.finish(second.ID)
	fixture.waitUntilBegun(test, third.ID)
}

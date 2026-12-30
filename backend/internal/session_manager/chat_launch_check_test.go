package sessionmanager

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/aoagents/agent-orchestrator/backend/internal/adapters/agent/agy"
	"github.com/aoagents/agent-orchestrator/backend/internal/adapters/agent/claudecode"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
	"github.com/aoagents/agent-orchestrator/backend/internal/writefolders"
)

// shippedAgents are the adapters that write a settings file into the workplace, as the app ships them.
type shippedAgents struct{}

func (shippedAgents) Agent(vendor domain.AgentHarness) (ports.Agent, bool) {
	switch vendor {
	case domain.HarnessClaudeCode:
		return claudecode.New(), true
	case domain.HarnessAgy:
		return agy.New(), true
	default:
		return nil, false
	}
}

// settingsOfAgy is the file that makes Antigravity ask before each write.
var settingsOfAgy = filepath.Join(".agents", "hooks.json")

func newCheckedBots(test *testing.T) *botFixture {
	test.Helper()
	fixture := newBotFixture(test)
	fixture.m.agents = shippedAgents{}
	return fixture
}

func namedFolders(test *testing.T, environment map[string]string) writefolders.Folders {
	test.Helper()
	folders, _, readError := writefolders.FromEnvironment(environment[writefolders.EnvironmentVariable])
	if readError != nil {
		test.Fatal(readError)
	}
	return folders
}

// A bot is not a worker: its launch must not change. The workers that it starts are confined like all others, and the settings
// file of their check must not keep their folder from being deleted.
func TestABotKeepsItsLaunchAndItsWorkerIsChecked(test *testing.T) {
	fixture := newCheckedBots(test)
	home := fixture.spawnHome(test)
	launch := ports.ChatLaunch{
		Harness: domain.HarnessAgy, SessionID: home.ID, WorkspacePath: fixture.folder(home.ID), Environment: map[string]string{"SHOP": "1"},
	}
	environment, checkError := fixture.m.CheckChatLaunch(context.Background(), launch)
	if checkError != nil || len(environment) != 1 || environment["SHOP"] != "1" {
		test.Errorf("the bot gets %v (%v), want the environment that it had", environment, checkError)
	}
	if _, statError := os.Stat(filepath.Join(launch.WorkspacePath, settingsOfAgy)); !os.IsNotExist(statError) {
		test.Errorf("the bot has the settings of a worker: %v", statError)
	}

	worker := fixture.spawnWorker(test, home)
	launch.SessionID, launch.WorkspacePath = worker.ID, fixture.folder(worker.ID)
	environment, checkError = fixture.m.CheckChatLaunch(context.Background(), launch)
	if checkError != nil {
		test.Fatal(checkError)
	}
	if folder := namedFolders(test, environment).Folder; folder != launch.WorkspacePath {
		test.Errorf("the worker of a bot may write in %q, want %q", folder, launch.WorkspacePath)
	}
	if _, statError := os.Stat(filepath.Join(launch.WorkspacePath, settingsOfAgy)); statError != nil {
		test.Errorf("the worker of a bot starts without the settings of its check: %v", statError)
	}
	if _, wasNamed := launch.Environment[writefolders.EnvironmentVariable]; wasNamed {
		test.Error("the check changed the environment of its caller")
	}
	isFreed, killError := fixture.m.Kill(context.Background(), worker.ID)
	if killError != nil || !isFreed {
		test.Errorf("the folder of the worker stays: freed %v, %v", isFreed, killError)
	}
}

// Nobody can say where an agent of an unknown session may write, so it does not start. Reviewers and short background tasks
// belong to no session either, but they are read-only.
func TestAnAgentOfAnUnknownSessionStartsOnlyWhenItIsReadOnly(test *testing.T) {
	fixture := newCheckedBots(test)
	launch := ports.ChatLaunch{
		Harness: domain.HarnessAgy, SessionID: "nobody-1", WorkspacePath: test.TempDir(), Environment: map[string]string{"SHOP": "1"},
	}
	environment, checkError := fixture.m.CheckChatLaunch(context.Background(), launch)
	if checkError == nil || environment != nil || !strings.Contains(checkError.Error(), "nobody-1") {
		test.Errorf("the answer is %v (%v), want a refusal that names the session", environment, checkError)
	}
	launch.ReadOnly = true
	environment, checkError = fixture.m.CheckChatLaunch(context.Background(), launch)
	if checkError != nil || len(environment) != 1 || environment["SHOP"] != "1" {
		test.Errorf("a read-only agent gets %v (%v), want the environment that it had", environment, checkError)
	}
	if entries, readError := os.ReadDir(launch.WorkspacePath); readError != nil || len(entries) != 0 {
		test.Errorf("the check left %v in a folder that is no workplace (%v)", entries, readError)
	}
}

func TestAVendorWhoseWritesCannotBeCheckedDoesNotStart(test *testing.T) {
	fixture := newCheckedBots(test)
	worker := fixture.spawnWorker(test, fixture.spawnHome(test))
	environment, checkError := fixture.m.CheckChatLaunch(context.Background(), ports.ChatLaunch{
		Harness: domain.HarnessCodex, SessionID: worker.ID, WorkspacePath: fixture.folder(worker.ID),
	})
	if checkError == nil || environment != nil || !strings.Contains(checkError.Error(), "write check") {
		test.Errorf("the answer is %v (%v), want a refusal that names the write check", environment, checkError)
	}
}

// An imported chat runs in a subfolder of its workplace. It may write in the whole workplace, and its vendor looks for the
// settings file where the chat runs. A named folder that has nothing to do with the chat counts for nothing.
func TestAChatInASubfolderKeepsItsWholeWorkplace(test *testing.T) {
	fixture := newCheckedBots(test)
	worker := fixture.spawnWorker(test, fixture.spawnHome(test))
	workplace := fixture.folder(worker.ID)
	subfolder := filepath.Join(workplace, "pages")
	if createError := os.MkdirAll(subfolder, 0o700); createError != nil {
		test.Fatal(createError)
	}
	for name, example := range map[string]struct{ named, want string }{
		"the workplace is named":  {workplace, workplace},
		"another place is named":  {test.TempDir(), subfolder},
		"no place has been named": {"", subfolder},
	} {
		environment := map[string]string{}
		if example.named != "" {
			environment[writefolders.EnvironmentVariable] = writefolders.Folders{Folder: example.named}.EnvironmentValue()
		}
		checked, checkError := fixture.m.CheckChatLaunch(context.Background(), ports.ChatLaunch{
			Harness: domain.HarnessAgy, SessionID: worker.ID, WorkspacePath: subfolder, Environment: environment,
		})
		if checkError != nil {
			test.Fatal(checkError)
		}
		if folder := namedFolders(test, checked).Folder; folder != example.want {
			test.Errorf("%s: the chat may write in %q, want %q", name, folder, example.want)
		}
	}
	if _, statError := os.Stat(filepath.Join(subfolder, settingsOfAgy)); statError != nil {
		test.Errorf("the settings are not where the chat runs: %v", statError)
	}
}

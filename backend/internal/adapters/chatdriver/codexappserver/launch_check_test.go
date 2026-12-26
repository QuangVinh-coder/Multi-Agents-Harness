package codexappserver

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"

	"github.com/aoagents/agent-orchestrator/backend/internal/adapters/chatdriver/persistenthost"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
)

// checkedCodex is Codex whose program starts the way the app starts it: through the persistent host, after its launch was
// prepared.
type checkedCodex struct {
	driver *Driver
	server *scriptedServer
	// launched are the command lines with which the program was started.
	launched []string
	// isRunning lets the driver join a program that is running already.
	isRunning bool
}

func newCheckedCodex(test *testing.T, folder string, check ports.ChatLaunchCheck) *checkedCodex {
	test.Helper()
	codex := &checkedCodex{}
	codex.driver, codex.server = newHookedDriver(test)
	codex.server.reply("thread/fork", `{"thread":{"id":"thread-2"},"model":"gpt-test"}`)
	pipes, spawnError := codex.driver.spawn(context.Background(), "codex", folder, nil)
	if spawnError != nil {
		test.Fatal(spawnError)
	}
	codex.driver.persistent = true
	codex.driver.connectHost = func(hostContext context.Context, host persistenthost.Config) (*persistenthost.Transport, error) {
		if !codex.isRunning {
			ready, prepareError := host.Prepare(hostContext)
			if prepareError != nil {
				return nil, prepareError
			}
			if !slices.Contains(ready.Env, "SHOP=checked") {
				test.Error("the program got another environment than the one of the check")
			}
			codex.launched = append(codex.launched, strings.Join(ready.Argv, " "))
		}
		return &persistenthost.Transport{Stdin: pipes.stdin, Stdout: pipes.stdout, Reconnected: codex.isRunning, NextRequestID: 41}, nil
	}
	codex.driver.SetLaunchCheck(check)
	return codex
}

// waysToStart are all functions of the driver that can start the program. The host has a name of its own, as for a side chat;
// the session that it works for is "shop-1".
var waysToStart = map[string]func(driver *Driver, folder, dataFolder string) (ports.ChatConversation, error){
	"Start": func(driver *Driver, folder, dataFolder string) (ports.ChatConversation, error) {
		return driver.Start(context.Background(), sideChatOf(folder, dataFolder))
	},
	"ForkIntoHost": func(driver *Driver, folder, dataFolder string) (ports.ChatConversation, error) {
		return driver.ForkIntoHost(context.Background(), "parent", "turn", sideChatOf(folder, dataFolder))
	},
	"Resume": func(driver *Driver, folder, dataFolder string) (ports.ChatConversation, error) {
		start := sideChatOf(folder, dataFolder)
		return driver.Resume(context.Background(), ports.ChatResumeConfig{
			SessionID: start.SessionID, SkillSessionID: start.SkillSessionID, DataDir: dataFolder, WorkspacePath: folder,
			PrepareEnv: start.PrepareEnv, Permissions: start.Permissions, ProviderConversationID: "thread-1",
		})
	},
}

func sideChatOf(folder, dataFolder string) ports.ChatStartConfig {
	return ports.ChatStartConfig{
		SessionID: "side-1", SkillSessionID: "shop-1", DataDir: dataFolder, WorkspacePath: folder,
		Permissions: ports.PermissionModeBypassPermissions,
		PrepareEnv:  func(context.Context) (map[string]string, error) { return map[string]string{"SHOP": "fresh"}, nil },
	}
}

func TestEveryNewProcessOfCodexIsCheckedFirst(test *testing.T) {
	for name, start := range waysToStart {
		test.Run(name, func(test *testing.T) {
			worker := newConfinedWorker(test)
			var asked []ports.ChatLaunch
			codex := newCheckedCodex(test, worker.folder, func(_ context.Context, launch ports.ChatLaunch) (map[string]string, error) {
				asked = append(asked, launch)
				return map[string]string{"SHOP": "checked", "AO_WRITE_FOLDERS": worker.environment["AO_WRITE_FOLDERS"]}, nil
			})
			chat, startError := start(codex.driver, worker.folder, test.TempDir())
			if startError != nil {
				test.Fatal(startError)
			}
			defer func() { _ = chat.Close() }()
			if len(asked) != 1 || asked[0].Harness != domain.HarnessCodex || asked[0].SessionID != "shop-1" ||
				asked[0].WorkspacePath != worker.folder || asked[0].Environment["SHOP"] != "fresh" {
				test.Fatalf("the check was asked about %+v", asked)
			}
			if len(codex.launched) != 1 || !strings.Contains(codex.launched[0], "sandbox_workspace_write.writable_roots=[") {
				test.Errorf("the program was started with %q, without the sandbox of the folders that the check named", codex.launched)
			}
			// Every turn repeats the sandbox. Only the check has named the folders.
			if _, sendError := chat.SendTurn(context.Background(), ports.ChatUserMessage{Text: "go"}); sendError != nil {
				test.Fatal(sendError)
			}
			policy, _ := requestParameters(test, codex.server, "turn/start")["sandboxPolicy"].(map[string]any)
			if policy["type"] != "workspaceWrite" {
				test.Errorf("a turn runs with the sandbox %v", policy)
			}
		})
	}
}

func TestNoProcessOfCodexStartsWhenItsCheckFails(test *testing.T) {
	for name, start := range waysToStart {
		test.Run(name, func(test *testing.T) {
			folder := test.TempDir()
			codex := newCheckedCodex(test, folder, func(context.Context, ports.ChatLaunch) (map[string]string, error) {
				return nil, errors.New("the check cannot run")
			})
			chat, startError := start(codex.driver, folder, test.TempDir())
			if startError == nil {
				_ = chat.Close()
				test.Fatal("the chat was opened")
			}
			if len(codex.launched) != 0 {
				test.Error("the program was started")
			}
			if !errors.Is(startError, ports.ErrChatDriverUnavailable) || !strings.Contains(startError.Error(), "the check cannot run") {
				test.Errorf("the reason is not readable: %v", startError)
			}
		})
	}
}

// After a restart of the app Codex may still be running. Joining it must not depend on the check.
func TestACodexThatIsRunningIsJoinedWithoutTheCheck(test *testing.T) {
	folder := test.TempDir()
	codex := newCheckedCodex(test, folder, func(context.Context, ports.ChatLaunch) (map[string]string, error) {
		return nil, errors.New("the check ran")
	})
	codex.isRunning = true
	codex.server.replyError("initialize", -32600, "Already initialized")
	chat, joinError := waysToStart["Resume"](codex.driver, folder, test.TempDir())
	if joinError != nil {
		test.Fatal(joinError)
	}
	_ = chat.Close()
}

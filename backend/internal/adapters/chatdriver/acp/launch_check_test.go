package acp

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"path/filepath"
	"strings"
	"testing"

	acpsdk "github.com/coder/acp-go-sdk"

	"github.com/aoagents/agent-orchestrator/backend/internal/adapters/chatdriver/persistenthost"
	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
)

// checkedAgent is an ACP agent whose program starts the way the app starts it: through the persistent host, after its launch
// was prepared.
type checkedAgent struct {
	driver *Driver
	// launched are the environments in which the program was started.
	launched []map[string]string
}

func newCheckedAgent(check ports.ChatLaunchCheck) *checkedAgent {
	agent := &checkedAgent{}
	agent.driver = New(Config{
		Harness: domain.HarnessAgy,
		Capabilities: ports.ChatCapabilities{
			ports.ChatCapabilityApprovals: true, ports.ChatCapabilityResume: true, ports.ChatCapabilityFork: true,
		},
		Launch: func(_ context.Context, launch LaunchConfig) (Launch, error) {
			agent.launched = append(agent.launched, launch.Env)
			return Launch{Command: "fake"}, nil
		},
		PermissionPolicy: func(_ ports.PermissionMode, request acpsdk.RequestPermissionRequest) (acpsdk.PermissionOptionId, bool) {
			return request.Options[0].OptionId, true
		},
	}, slog.New(slog.DiscardHandler))
	agent.driver.connectHost = func(hostContext context.Context, host persistenthost.Config) (*persistenthost.Transport, error) {
		if _, prepareError := host.Prepare(hostContext); prepareError != nil {
			return nil, prepareError
		}
		program, spawnError := fakeSpawn(&fakeAgent{forkID: "copy", promptNoPermission: true, capabilities: &acpsdk.AgentCapabilities{
			SessionCapabilities: acpsdk.SessionCapabilities{Fork: &acpsdk.SessionForkCapabilities{}, Resume: &acpsdk.SessionResumeCapabilities{}},
		}})(Launch{}, "")
		if spawnError != nil {
			return nil, spawnError
		}
		return &persistenthost.Transport{Stdin: program.stdin, Stdout: program.stdout}, nil
	}
	agent.driver.SetLaunchCheck(check)
	return agent
}

// waysToStart are all functions of the driver that can start a program. The host has a name of its own, as for a side chat; the
// session that it works for is "shop-1".
var waysToStart = map[string]func(driver *Driver, folder, dataFolder string) (ports.ChatConversation, error){
	"Start": func(driver *Driver, folder, dataFolder string) (ports.ChatConversation, error) {
		return driver.Start(context.Background(), sideChatOf(folder, dataFolder))
	},
	"ForkIntoHost": func(driver *Driver, folder, dataFolder string) (ports.ChatConversation, error) {
		return driver.ForkIntoHost(context.Background(), "conversation", "", sideChatOf(folder, dataFolder))
	},
	"Resume": func(driver *Driver, folder, dataFolder string) (ports.ChatConversation, error) {
		start := sideChatOf(folder, dataFolder)
		return driver.Resume(context.Background(), ports.ChatResumeConfig{
			SessionID: start.SessionID, SkillSessionID: start.SkillSessionID, DataDir: dataFolder, WorkspacePath: folder,
			Env: start.Env, PrepareEnv: start.PrepareEnv, Permissions: start.Permissions, ProviderConversationID: "conversation",
		})
	},
}

func sideChatOf(folder, dataFolder string) ports.ChatStartConfig {
	return ports.ChatStartConfig{
		SessionID: "side-1", SkillSessionID: "shop-1", DataDir: dataFolder, WorkspacePath: folder,
		Permissions: ports.PermissionModeBypassPermissions, Env: map[string]string{"SHOP": "old"},
		PrepareEnv: func(context.Context) (map[string]string, error) { return map[string]string{"SHOP": "fresh"}, nil },
	}
}

func TestEveryNewProcessOfAnACPAgentIsCheckedFirst(test *testing.T) {
	for name, start := range waysToStart {
		test.Run(name, func(test *testing.T) {
			folder := test.TempDir()
			var asked []ports.ChatLaunch
			agent := newCheckedAgent(func(_ context.Context, launch ports.ChatLaunch) (map[string]string, error) {
				asked = append(asked, launch)
				pinned, encodeError := json.Marshal(map[string]any{"folder": folder})
				return map[string]string{"SHOP": "checked", "AO_WRITE_FOLDERS": string(pinned)}, encodeError
			})
			chat, startError := start(agent.driver, folder, test.TempDir())
			if startError != nil {
				test.Fatal(startError)
			}
			defer func() { _ = chat.Close() }()
			if len(asked) != 1 || asked[0].Harness != domain.HarnessAgy || asked[0].SessionID != "shop-1" ||
				asked[0].WorkspacePath != folder || asked[0].Environment["SHOP"] != "fresh" {
				test.Fatalf("the check was asked about %+v", asked)
			}
			if len(agent.launched) != 1 || agent.launched[0]["SHOP"] != "checked" {
				test.Fatalf("the program got %v, want the environment of the check", agent.launched)
			}
			// The app itself refuses, too, and only the check has named the folder.
			outside := acpsdk.ToolCallUpdate{
				Kind: acpsdk.Ptr(acpsdk.ToolKindEdit), Locations: []acpsdk.ToolCallLocation{{Path: filepath.Join(test.TempDir(), "cart.js")}},
			}
			if answer := answerTo(test, chat.(*conversation), outside); answer != "reject" {
				test.Errorf("a write outside the folder got the answer %q", answer)
			}
		})
	}
}

func TestNoProcessOfAnACPAgentStartsWhenItsCheckFails(test *testing.T) {
	for name, start := range waysToStart {
		test.Run(name, func(test *testing.T) {
			agent := newCheckedAgent(func(context.Context, ports.ChatLaunch) (map[string]string, error) {
				return nil, errors.New("the settings file cannot be written")
			})
			chat, startError := start(agent.driver, test.TempDir(), test.TempDir())
			if startError == nil {
				_ = chat.Close()
				test.Fatal("the chat was opened")
			}
			if len(agent.launched) != 0 {
				test.Error("the program was started")
			}
			if !errors.Is(startError, ports.ErrChatDriverUnavailable) || !strings.Contains(startError.Error(), "the settings file cannot be written") {
				test.Errorf("the reason is not readable: %v", startError)
			}
		})
	}
}

// joinHost gives the driver a host whose program is running already, with a finished handshake.
func joinHost(test *testing.T, driver *Driver) {
	test.Helper()
	initialize, encodeError := json.Marshal(acpsdk.InitializeResponse{ProtocolVersion: acpsdk.ProtocolVersionNumber})
	if encodeError != nil {
		test.Fatal(encodeError)
	}
	session, encodeError := json.Marshal(acpsdk.NewSessionResponse{SessionId: "conversation"})
	if encodeError != nil {
		test.Fatal(encodeError)
	}
	program, spawnError := fakeSpawn(&fakeAgent{})(Launch{}, "")
	if spawnError != nil {
		test.Fatal(spawnError)
	}
	driver.connectHost = func(context.Context, persistenthost.Config) (*persistenthost.Transport, error) {
		return &persistenthost.Transport{
			Stdin: program.stdin, Stdout: program.stdout, Reconnected: true,
			ACPState: &persistenthost.ACPState{InitializeResult: initialize, SessionResult: session, SessionID: "conversation"},
		}, nil
	}
}

// After a restart of the app the agent may still be running. Joining it must not depend on the check, and the app goes on
// refusing by the folders that the session names.
func TestAnACPAgentThatIsRunningIsJoinedWithoutTheCheck(test *testing.T) {
	folder := test.TempDir()
	agent := newCheckedAgent(func(context.Context, ports.ChatLaunch) (map[string]string, error) {
		return nil, errors.New("the check ran")
	})
	joinHost(test, agent.driver)
	pinned, encodeError := json.Marshal(map[string]any{"folder": folder})
	if encodeError != nil {
		test.Fatal(encodeError)
	}
	chat, resumeError := agent.driver.Resume(context.Background(), ports.ChatResumeConfig{
		SessionID: "shop-1", DataDir: test.TempDir(), WorkspacePath: folder, ProviderConversationID: "conversation",
		Permissions: ports.PermissionModeBypassPermissions, Env: map[string]string{"AO_WRITE_FOLDERS": string(pinned)},
	})
	if resumeError != nil {
		test.Fatal(resumeError)
	}
	defer func() { _ = chat.Close() }()
	outside := acpsdk.ToolCallUpdate{
		Kind: acpsdk.Ptr(acpsdk.ToolKindEdit), Locations: []acpsdk.ToolCallLocation{{Path: filepath.Join(test.TempDir(), "cart.js")}},
	}
	if answer := answerTo(test, chat.(*conversation), outside); answer != "reject" {
		test.Errorf("a write outside the folder got the answer %q", answer)
	}
}

package codexappserver

import (
	"context"
	"encoding/json"
	"path/filepath"
	"reflect"
	"runtime"
	"slices"
	"strings"
	"testing"

	"github.com/aoagents/agent-orchestrator/backend/internal/adapters/chatdriver/persistenthost"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
)

// confinedWorker is a worker with Full Access whose folders the daemon has pinned into its launch environment.
type confinedWorker struct {
	folder      string
	artifacts   string
	environment map[string]string
}

func newConfinedWorker(test *testing.T) confinedWorker {
	test.Helper()
	worker := confinedWorker{folder: filepath.Join(test.TempDir(), "Shop"), artifacts: filepath.Join(test.TempDir(), "artifacts")}
	folders, encodeError := json.Marshal(map[string]any{"folder": worker.folder, "besides": []string{worker.artifacts}})
	if encodeError != nil {
		test.Fatal(encodeError)
	}
	worker.environment = map[string]string{"AO_WRITE_FOLDERS": string(folders)}
	return worker
}

// newHookedDriver is the driver of the other tests, talking to a Codex that knows its hooks. Without that answer every start of a
// confined worker would wait for it.
func newHookedDriver(test *testing.T) (*Driver, *scriptedServer) {
	test.Helper()
	driver, server := newTestDriver(test)
	server.reply("hooks/list", `{"data":[]}`)
	return driver, server
}

func requestParameters(test *testing.T, server *scriptedServer, method string) map[string]any {
	test.Helper()
	request := server.awaitFrame(func(candidate frame) bool { return candidate.Method == method })
	var parameters map[string]any
	if decodeError := json.Unmarshal(request.Params, &parameters); decodeError != nil {
		test.Fatal(decodeError)
	}
	return parameters
}

// openings are the three ways in which a conversation with Codex begins.
var openings = map[string]func(driver *Driver, worker confinedWorker) (ports.ChatConversation, error){
	"thread/start": func(driver *Driver, worker confinedWorker) (ports.ChatConversation, error) {
		return driver.Start(context.Background(), ports.ChatStartConfig{
			WorkspacePath: worker.folder, Env: worker.environment, Permissions: ports.PermissionModeBypassPermissions,
		})
	},
	"thread/resume": func(driver *Driver, worker confinedWorker) (ports.ChatConversation, error) {
		return driver.Resume(context.Background(), ports.ChatResumeConfig{
			WorkspacePath: worker.folder, Env: worker.environment, Permissions: ports.PermissionModeBypassPermissions, ProviderConversationID: "thread-1",
		})
	},
	"thread/fork": func(driver *Driver, worker confinedWorker) (ports.ChatConversation, error) {
		return driver.ForkIntoHost(context.Background(), "parent", "turn", ports.ChatStartConfig{
			WorkspacePath: worker.folder, Env: worker.environment, Permissions: ports.PermissionModeBypassPermissions,
		})
	},
}

func TestAConfinedWorkerNeverGetsFullAccess(test *testing.T) {
	for method, open := range openings {
		test.Run(method, func(test *testing.T) {
			worker := newConfinedWorker(test)
			driver, server := newHookedDriver(test)
			server.reply("thread/fork", `{"thread":{"id":"thread-2"},"model":"gpt-test"}`)
			chat, openError := open(driver, worker)
			if openError != nil {
				test.Fatal(openError)
			}
			defer func() { _ = chat.Close() }()
			opened := requestParameters(test, server, method)
			if opened["sandbox"] != "workspace-write" || opened["approvalPolicy"] != "never" {
				test.Errorf("the conversation opens with sandbox %v and approval %v", opened["sandbox"], opened["approvalPolicy"])
			}
			for _, mode := range []ports.PermissionMode{ports.PermissionModeBypassPermissions, ports.PermissionModeAuto, ""} {
				message := ports.ChatUserMessage{Text: "go " + string(mode), Settings: ports.ChatTurnSettings{Approval: mode}}
				if _, sendError := chat.SendTurn(context.Background(), message); sendError != nil {
					test.Fatal(sendError)
				}
				turn := server.awaitFrame(func(candidate frame) bool {
					return candidate.Method == "turn/start" && strings.Contains(string(candidate.Params), `"`+message.Text+`"`)
				})
				var parameters map[string]any
				if decodeError := json.Unmarshal(turn.Params, &parameters); decodeError != nil {
					test.Fatal(decodeError)
				}
				wanted := map[string]any{"type": "workspaceWrite", "networkAccess": true, "writableRoots": []any{worker.artifacts}}
				if !reflect.DeepEqual(parameters["sandboxPolicy"], wanted) || parameters["approvalPolicy"] != "never" {
					test.Errorf("a turn with mode %q has sandbox %v and approval %v", mode, parameters["sandboxPolicy"], parameters["approvalPolicy"])
				}
			}
			if !chat.(ports.ChatSandboxNetwork).SandboxAllowsNetwork(ports.PermissionModeAuto) {
				test.Error("the app believes that the worker has no network")
			}
		})
	}
}

// Codex asks to repeat a refused command without the sandbox. Nobody may allow that, so nobody is asked and the turn goes on.
func TestARequestToLeaveTheSandboxIsDeclinedWithoutAPerson(test *testing.T) {
	worker := newConfinedWorker(test)
	driver, server := newHookedDriver(test)
	chat, openError := openings["thread/start"](driver, worker)
	if openError != nil {
		test.Fatal(openError)
	}
	defer func() { _ = chat.Close() }()
	server.push(`{"id":77,"method":"item/commandExecution/requestApproval","params":{"threadId":"thread-1","turnId":"turn-1","command":"echo x > ..\\out.txt","availableDecisions":["accept","cancel"]}}`)
	answer := server.awaitFrame(func(candidate frame) bool {
		return candidate.Method == "" && candidate.ID != nil && string(*candidate.ID) == "77"
	})
	if !strings.Contains(string(answer.Result), "cancel") {
		test.Fatalf("the answer is %s", answer.Result)
	}
}

// launchedWith returns the arguments with which the driver starts the Codex process of a session.
func launchedWith(test *testing.T, worker confinedWorker, prepared map[string]string) ([]string, error) {
	test.Helper()
	driver, _ := newHookedDriver(test)
	pipes, spawnError := driver.spawn(context.Background(), "codex", worker.folder, nil)
	if spawnError != nil {
		test.Fatal(spawnError)
	}
	driver.persistent = true
	var arguments []string
	driver.connectHost = func(hostContext context.Context, host persistenthost.Config) (*persistenthost.Transport, error) {
		arguments = host.Argv
		if host.Prepare != nil {
			ready, prepareError := host.Prepare(hostContext)
			if prepareError != nil {
				return nil, prepareError
			}
			arguments = ready.Argv
		}
		return &persistenthost.Transport{Stdin: pipes.stdin, Stdout: pipes.stdout}, nil
	}
	config := ports.ChatStartConfig{SessionID: "shop-1", DataDir: test.TempDir(), WorkspacePath: worker.folder, Env: worker.environment, Permissions: ports.PermissionModeBypassPermissions}
	if prepared != nil {
		config.PrepareEnv = func(context.Context) (map[string]string, error) { return prepared, nil }
	}
	chat, startError := driver.Start(context.Background(), config)
	if startError == nil {
		_ = chat.Close()
	}
	return arguments, startError
}

func TestTheProcessOfAConfinedWorkerStartsWithItsSandbox(test *testing.T) {
	worker := newConfinedWorker(test)
	for name, prepared := range map[string]map[string]string{"plain": nil, "environment prepared at the last moment": worker.environment} {
		test.Run(name, func(test *testing.T) {
			arguments, startError := launchedWith(test, worker, prepared)
			if startError != nil {
				test.Fatal(startError)
			}
			line := strings.Join(arguments, " ")
			if !slices.Contains(arguments, "sandbox_workspace_write.network_access=true") {
				test.Errorf("no network in the sandbox: %s", line)
			}
			if !strings.Contains(line, "sandbox_workspace_write.writable_roots=[") {
				test.Errorf("the artifact folder is not opened: %s", line)
			}
			if runtime.GOOS == "windows" && !slices.Contains(arguments, `windows.sandbox="mxc"`) {
				test.Errorf("Windows uses a sandbox in which Node programs cannot start: %s", line)
			}
			if arguments[len(arguments)-1] != "app-server" {
				test.Errorf("the settings stand behind the command: %s", line)
			}
		})
	}
}

func TestAWorkerWithUnreadableFoldersDoesNotStart(test *testing.T) {
	worker := newConfinedWorker(test)
	worker.environment["AO_WRITE_FOLDERS"] = "damaged"
	if arguments, startError := launchedWith(test, worker, nil); startError == nil {
		test.Fatalf("Codex was started although nobody knows where it may write: %v", arguments)
	}
}

// The Orchestrator is not confined and keeps the access that the user chose; a reviewer stays read-only.
func TestOtherSessionsKeepTheirAccess(test *testing.T) {
	worker := newConfinedWorker(test)
	free := confinedWorker{folder: worker.folder}
	driver, server := newHookedDriver(test)
	chat, openError := openings["thread/start"](driver, free)
	if openError != nil {
		test.Fatal(openError)
	}
	defer func() { _ = chat.Close() }()
	if opened := requestParameters(test, server, "thread/start"); opened["sandbox"] != "danger-full-access" {
		test.Errorf("a session without pinned folders opens with sandbox %v", opened["sandbox"])
	}
	arguments, startError := launchedWith(test, free, nil)
	if startError != nil || strings.Contains(strings.Join(arguments, " "), "sandbox") {
		test.Errorf("a session without pinned folders starts with %v (%v)", arguments, startError)
	}

	readerDriver, readerServer := newHookedDriver(test)
	reader, openError := readerDriver.Start(context.Background(), ports.ChatStartConfig{
		WorkspacePath: worker.folder, Env: worker.environment, Permissions: ports.PermissionModeAuto, ReadOnly: true,
	})
	if openError != nil {
		test.Fatal(openError)
	}
	defer func() { _ = reader.Close() }()
	if opened := requestParameters(test, readerServer, "thread/start"); opened["sandbox"] != "read-only" {
		test.Errorf("a reader opens with sandbox %v", opened["sandbox"])
	}
}

package codexappserver

import (
	"context"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
)

// hooksOfCodex is what Codex lists, in one line, when the launch, the user, and the project each bring a hook.
const hooksOfCodex = `{"data":[{"cwd":"","hooks":[` +
	`{"key":"launch:pre_tool_use:0:0","source":"sessionFlags","currentHash":"sha256:launch","trustStatus":"untrusted"},` +
	`{"key":"user:pre_tool_use:0:0","source":"user","currentHash":"sha256:user","trustStatus":"untrusted"},` +
	`{"key":"project:pre_tool_use:0:0","source":"project","currentHash":"sha256:project","trustStatus":"untrusted"}` +
	`],"warnings":[],"errors":[]}]}`

func openedConfig(test *testing.T, server *scriptedServer, method string) map[string]any {
	test.Helper()
	config, _ := requestParameters(test, server, method)["config"].(map[string]any)
	return config
}

// Codex runs a hook only when somebody has confirmed it. The conversation confirms the hooks that AO itself passed, and no
// other: a project can bring hooks too, and those run outside the sandbox.
func TestAConfinedChatConfirmsOnlyTheHooksOfItsLaunch(test *testing.T) {
	for method, open := range openings {
		test.Run(method, func(test *testing.T) {
			worker := newConfinedWorker(test)
			driver, server := newTestDriver(test)
			server.reply("thread/fork", `{"thread":{"id":"thread-2"},"model":"gpt-test"}`)
			server.reply("hooks/list", hooksOfCodex)
			chat, openError := open(driver, worker)
			if openError != nil {
				test.Fatal(openError)
			}
			defer func() { _ = chat.Close() }()
			wanted := map[string]any{"launch:pre_tool_use:0:0": map[string]any{"trusted_hash": "sha256:launch"}}
			if confirmed := openedConfig(test, server, method)["hooks.state"]; !reflect.DeepEqual(confirmed, wanted) {
				test.Errorf("the conversation confirms %v, want %v", confirmed, wanted)
			}
		})
	}
}

// The first Codex after a pause loads the plugins of the user before it answers. On a real computer that took 6 seconds.
func TestASlowCodexStillConfirmsItsHooks(test *testing.T) {
	const slowAnswer = 6 * time.Second
	worker := newConfinedWorker(test)
	driver, server := newTestDriver(test)
	go func() {
		question := server.awaitFrame(func(candidate frame) bool { return candidate.Method == "hooks/list" })
		time.Sleep(slowAnswer)
		server.push(`{"id":` + string(*question.ID) + `,"result":` + hooksOfCodex + `}`)
	}()
	chat, openError := openings["thread/start"](driver, worker)
	if openError != nil {
		test.Fatal(openError)
	}
	defer func() { _ = chat.Close() }()
	if _, isThere := openedConfig(test, server, "thread/start")["hooks.state"]; !isThere {
		test.Error("the conversation opens without the hooks that name the folder of a refused write")
	}
}

// The hooks only improve the words of a refusal. A Codex that cannot list them still has to start, and stays in its sandbox.
func TestAConfinedChatStartsWithoutItsHooks(test *testing.T) {
	worker := newConfinedWorker(test)
	driver, server := newTestDriver(test)
	server.replyError("hooks/list", -32601, "method not found")
	chat, openError := openings["thread/start"](driver, worker)
	if openError != nil {
		test.Fatal(openError)
	}
	defer func() { _ = chat.Close() }()
	if opened := requestParameters(test, server, "thread/start"); opened["sandbox"] != "workspace-write" {
		test.Errorf("the conversation opens with sandbox %v", opened["sandbox"])
	}
	if confirmed, isThere := openedConfig(test, server, "thread/start")["hooks.state"]; isThere {
		test.Errorf("the conversation confirms %v", confirmed)
	}
}

func TestOtherChatsConfirmNoHooks(test *testing.T) {
	worker := newConfinedWorker(test)
	for name, config := range map[string]ports.ChatStartConfig{
		"Orchestrator": {WorkspacePath: worker.folder, Permissions: ports.PermissionModeBypassPermissions},
		"reviewer":     {WorkspacePath: worker.folder, Env: worker.environment, ReadOnly: true},
	} {
		test.Run(name, func(test *testing.T) {
			driver, server := newTestDriver(test)
			server.reply("hooks/list", hooksOfCodex)
			chat, openError := driver.Start(context.Background(), config)
			if openError != nil {
				test.Fatal(openError)
			}
			defer func() { _ = chat.Close() }()
			if confirmed, isThere := openedConfig(test, server, "thread/start")["hooks.state"]; isThere {
				test.Errorf("the conversation confirms %v", confirmed)
			}
		})
	}
}

func TestTheProcessOfAConfinedWorkerStartsWithItsHooks(test *testing.T) {
	worker := newConfinedWorker(test)
	arguments, startError := launchedWith(test, worker, nil)
	if startError != nil {
		test.Fatal(startError)
	}
	line := strings.Join(arguments, " ")
	for _, wanted := range []string{
		`hooks.PreToolUse=[{matcher="^apply_patch$",`, "hooks codex pre-tool-use", `hooks.PostToolUse=[{matcher="^Bash$",`, "hooks codex command-finished",
	} {
		if !strings.Contains(line, wanted) {
			test.Errorf("the launch does not say %s: %s", wanted, line)
		}
	}
	arguments, startError = launchedWith(test, confinedWorker{folder: worker.folder}, nil)
	if startError != nil || strings.Contains(strings.Join(arguments, " "), "hooks.") {
		test.Errorf("a session without pinned folders starts with %v (%v)", arguments, startError)
	}
}

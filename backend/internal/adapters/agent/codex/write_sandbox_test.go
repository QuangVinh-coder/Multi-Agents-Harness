package codex

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"

	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
)

func pinnedFolders(test *testing.T, folder string, besides ...string) map[string]string {
	test.Helper()
	encoded, encodeError := json.Marshal(map[string]any{"folder": folder, "besides": besides})
	if encodeError != nil {
		test.Fatal(encodeError)
	}
	return map[string]string{"AO_WRITE_FOLDERS": string(encoded)}
}

// terminalStarts are the two ways in which a terminal worker with Full Access begins.
var terminalStarts = map[string]func(folder string, environment map[string]string) ([]string, error){
	"start": func(folder string, environment map[string]string) ([]string, error) {
		return (&Plugin{resolvedBinary: "codex"}).GetLaunchCommand(context.Background(), ports.LaunchConfig{
			Permissions: ports.PermissionModeBypassPermissions, WorkspacePath: folder, Env: environment,
		})
	},
	"resume": func(folder string, environment map[string]string) ([]string, error) {
		command, _, commandError := (&Plugin{resolvedBinary: "codex"}).GetRestoreCommand(context.Background(), ports.RestoreConfig{
			Permissions: ports.PermissionModeBypassPermissions, Env: environment,
			Session: ports.SessionRef{ID: "shop-1", WorkspacePath: folder, Metadata: map[string]string{ports.MetadataKeyAgentSessionID: "thread-1"}},
		})
		return command, commandError
	},
}

func TestATerminalWorkerStartsInsideItsSandbox(test *testing.T) {
	for name, start := range terminalStarts {
		test.Run(name, func(test *testing.T) {
			folder, artifacts := canonicalTempDir(test), test.TempDir()
			command, startError := start(folder, pinnedFolders(test, folder, artifacts))
			if startError != nil {
				test.Fatal(startError)
			}
			if !containsSubsequence(command, []string{"--sandbox", "workspace-write", "--ask-for-approval", "never"}) {
				test.Errorf("the worker is not confined: %q", command)
			}
			if slices.Contains(command, "--dangerously-bypass-approvals-and-sandbox") {
				test.Errorf("the worker has full access: %q", command)
			}
			for _, setting := range []string{
				"sandbox_workspace_write.network_access=true",
				"sandbox_workspace_write.writable_roots=[" + codexTOMLConfigString(artifacts) + "]",
			} {
				if !containsSubsequence(command, []string{"-c", setting}) {
					test.Errorf("the command does not say %s: %q", setting, command)
				}
			}
			if runtime.GOOS == "windows" && !containsSubsequence(command, []string{"-c", `windows.sandbox="mxc"`}) {
				test.Errorf("Windows uses a sandbox in which Node programs cannot start: %q", command)
			}
		})
	}
}

// Codex keeps one setting for each event. The hook that names the folder after a refused command must therefore stand beside the
// one that reports helper agents, not in its place.
func TestATerminalWorkerGetsTheHooksThatNameItsFolder(test *testing.T) {
	for name, start := range terminalStarts {
		test.Run(name, func(test *testing.T) {
			folder := canonicalTempDir(test)
			command, startError := start(folder, pinnedFolders(test, folder))
			if startError != nil {
				test.Fatal(startError)
			}
			for event, wantedParts := range map[string][]string{
				"hooks.PreToolUse=":  {"^apply_patch$", "hooks codex pre-tool-use"},
				"hooks.PostToolUse=": {"spawn_agent", "hooks codex post-tool-use", "^Bash$", "hooks codex command-finished"},
				"hooks.Stop=":        {"hooks codex stop"},
			} {
				var settings []string
				for _, argument := range command {
					if strings.HasPrefix(argument, event) {
						settings = append(settings, argument)
					}
				}
				if len(settings) != 1 {
					test.Fatalf("%s is set %d times: %q", event, len(settings), command)
				}
				for _, wanted := range wantedParts {
					if !strings.Contains(settings[0], wanted) {
						test.Errorf("%q does not say %q", settings[0], wanted)
					}
				}
			}
			free, startError := start(folder, nil)
			if startError != nil {
				test.Fatal(startError)
			}
			if line := strings.Join(free, " "); strings.Contains(line, "PreToolUse") || strings.Contains(line, "command-finished") {
				test.Errorf("a session that is not confined gets the hooks too: %s", line)
			}
		})
	}
}

func TestATerminalWithoutPinnedFoldersKeepsItsAccess(test *testing.T) {
	for name, start := range terminalStarts {
		test.Run(name, func(test *testing.T) {
			command, startError := start(canonicalTempDir(test), nil)
			if startError != nil {
				test.Fatal(startError)
			}
			if !slices.Contains(command, "--dangerously-bypass-approvals-and-sandbox") || strings.Contains(strings.Join(command, " "), "workspace-write") {
				test.Errorf("the command is %q", command)
			}
		})
	}
}

func TestATerminalWorkerWithUnreadableFoldersDoesNotStart(test *testing.T) {
	for name, start := range terminalStarts {
		test.Run(name, func(test *testing.T) {
			if command, startError := start(canonicalTempDir(test), map[string]string{"AO_WRITE_FOLDERS": "damaged"}); startError == nil {
				test.Errorf("it starts with %q although nobody knows where it may write", command)
			}
		})
	}
}

// The caches of these tools lie in the user's home folder, where a confined worker may not write. A place that the user or the
// project chose is kept.
func TestToolCachesMoveToATemporaryFolder(test *testing.T) {
	folder := canonicalTempDir(test)
	environment := pinnedFolders(test, folder)
	environment["GOMODCACHE"] = filepath.Join(folder, "modules")
	command, startError := terminalStarts["start"](folder, environment)
	if startError != nil {
		test.Fatal(startError)
	}
	line := strings.Join(command, " ")
	if strings.Contains(line, "set.GOMODCACHE=") {
		test.Error("the chosen cache of the project was replaced")
	}
	moved := "shell_environment_policy.set.NUGET_PACKAGES=" + codexTOMLConfigString(filepath.Join(os.TempDir(), "ao-codex-tool-cache", "nuget"))
	if !containsSubsequence(command, []string{"-c", moved}) {
		test.Errorf("the NuGet cache still lies in the home folder: %q", command)
	}
}

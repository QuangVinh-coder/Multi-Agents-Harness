package codex

import (
	"slices"

	"github.com/aoagents/agent-orchestrator/backend/internal/writefolders"
)

// writeRefusalHooks make a refused write name the folder in which the worker may write. Codex asks before it applies a patch
// and reports each finished shell command; the answers come from `ao hooks codex`.
//
// WARNING: they only improve the words of the refusal. What keeps the worker in its folder is the sandbox of WriteSandboxArgs.
var writeRefusalHooks = []codexHookSpec{
	{Event: "PreToolUse", Command: codexHookCommandPrefix + "pre-tool-use", Matcher: "^apply_patch$"},
	{Event: "PostToolUse", Command: codexHookCommandPrefix + "command-finished", Matcher: "^Bash$"},
}

// WriteRefusalHookArgs are the settings that switch the hooks of a confined worker on in a chat. They return nothing for a
// session that is not confined. A terminal gets them together with its other hooks, see appendLaunchHookFlags.
func WriteRefusalHookArgs(launchEnvironment map[string]string) ([]string, error) {
	if launchEnvironment[writefolders.EnvironmentVariable] == "" {
		return nil, nil
	}
	executable, executableError := hookExecutable()
	if executableError != nil {
		return nil, executableError
	}
	return hookFlags(executable, writeRefusalHooks), nil
}

// appendLaunchHookFlags adds the hooks of a terminal session: those that report its activity, and for a confined worker also
// those that name its folder when a write is refused.
func appendLaunchHookFlags(command *[]string, launchEnvironment map[string]string) error {
	if launchEnvironment[writefolders.EnvironmentVariable] == "" {
		return appendSessionHookFlags(command)
	}
	executable, executableError := hookExecutable()
	if executableError != nil {
		return executableError
	}
	*command = append(*command, hookFlags(executable, slices.Concat(codexManagedHooks, writeRefusalHooks))...)
	return nil
}

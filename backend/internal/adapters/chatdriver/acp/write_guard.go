package acp

import (
	acpsdk "github.com/coder/acp-go-sdk"

	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
	"github.com/aoagents/agent-orchestrator/backend/internal/writefolders"
)

// confineWrites puts a check in front of the permission policy of a worker: when the agent asks for the permission to change a
// file outside the worker's folders, the answer is no, in every permission mode and without asking the user.
//
// The hook that Claude Code and Antigravity ask before each of their file tools comes first. Its refusal explains the reason to
// the agent, which then goes on with its work, and nothing is asked here. An agent that cannot run its hook goes on without an
// answer. Antigravity then asks here for the permission to write outside the folder, and it ends its turn when it is refused.
//
// WARNING: this check does not replace the hook. With full access Claude Code writes without asking for a permission, so there
// the hook is the only guard.
func confineWrites(launch LaunchConfig, policy PermissionPolicy) PermissionPolicy {
	folders, isConfined, readError := writefolders.FromEnvironment(launch.Env[writefolders.EnvironmentVariable])
	if !isConfined {
		return policy
	}
	return func(mode ports.PermissionMode, request acpsdk.RequestPermissionRequest) (acpsdk.PermissionOptionId, bool) {
		if changesFiles(request.ToolCall) {
			targets := changedFiles(request.ToolCall)
			// Without a readable folder or a file name nobody can tell that the write stays inside.
			if readError != nil || len(targets) == 0 || folders.RefuseAny(targets, launch.WorkspacePath) != nil {
				return refusingOption(request.Options), true
			}
		}
		if policy == nil {
			return CancelPermission, false
		}
		return policy(mode, request)
	}
}

func changesFiles(call acpsdk.ToolCallUpdate) bool {
	if call.Kind == nil {
		return false
	}
	return *call.Kind == acpsdk.ToolKindEdit || *call.Kind == acpsdk.ToolKindDelete || *call.Kind == acpsdk.ToolKindMove
}

// changedFiles collects every file that the request names, wherever the agent put it.
func changedFiles(call acpsdk.ToolCallUpdate) []string {
	var files []string
	for _, location := range call.Locations {
		files = append(files, location.Path)
	}
	for _, content := range call.Content {
		if content.Diff != nil {
			files = append(files, content.Diff.Path)
		}
	}
	arguments, isObject := call.RawInput.(map[string]any)
	if isObject {
		files = append(files, writefolders.PathsIn(arguments)...)
	}
	return files
}

func refusingOption(options []acpsdk.PermissionOption) acpsdk.PermissionOptionId {
	for _, option := range options {
		if option.Kind == acpsdk.PermissionOptionKindRejectOnce {
			return option.OptionId
		}
	}
	return CancelPermission
}

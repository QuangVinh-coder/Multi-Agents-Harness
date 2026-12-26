package codexappserver

import (
	codexagent "github.com/aoagents/agent-orchestrator/backend/internal/adapters/agent/codex"
	"github.com/aoagents/agent-orchestrator/backend/internal/ports"
	"github.com/aoagents/agent-orchestrator/backend/pkg/agentruntime"
)

// workspaceWriteSandbox is Codex's name, at the start of a thread, for the sandbox in which the agent can change files only in
// its folder.
const workspaceWriteSandbox = "workspace-write"

// confinedAppServerArgs start `codex app-server` for a launch environment, with the settings of the write sandbox for a worker.
//
// It fails when the folders of the worker cannot be read. WARNING: never start it without them instead; the worker could then
// change every file of the user.
func confinedAppServerArgs(launchEnvironment map[string]string) ([]string, error) {
	folders, isConfined, readError := codexagent.ConfinedWriteFolders(launchEnvironment)
	if readError != nil {
		return nil, readError
	}
	arguments := appServerArgs(launchEnvironment)
	if !isConfined {
		return arguments, nil
	}
	sandboxArguments, sandboxError := codexagent.WriteSandboxArgs(launchEnvironment)
	if sandboxError != nil {
		return nil, sandboxError
	}
	hookArguments, hookError := codexagent.WriteRefusalHookArgs(launchEnvironment)
	if hookError != nil {
		return nil, hookError
	}
	sandboxArguments = append(sandboxArguments, hookArguments...)
	// Codex writes every folder it is started in into the user's own config.toml, unless the launch already says that the
	// folder is trusted.
	sandboxArguments = append(sandboxArguments, agentruntime.CodexWorkspaceTrustArgs(folders.Folder)...)
	return append(sandboxArguments, arguments...), nil
}

// withWriteFolders remembers the folders of a worker, so that every turn of the conversation repeats its sandbox.
func (init conversationInit) withWriteFolders(launchEnvironment map[string]string) conversationInit {
	folders, isConfined, readError := codexagent.ConfinedWriteFolders(launchEnvironment)
	init.isConfined = isConfined
	if readError == nil {
		init.writeFolders = folders
	}
	return init
}

// launchApproval returns the approval policy, sandbox, and approval reviewer with which the thread starts or resumes.
//
// A confined worker gets the same answer for every permission mode, also for Full Access: change files only in its folders, and
// never ask. WARNING: with another policy than "never" Codex offers to repeat a refused command without the sandbox.
func (thread *conversation) launchApproval(mode ports.PermissionMode) (policy, sandbox, reviewer string) {
	if thread.isConfined && !thread.readOnly {
		return "never", workspaceWriteSandbox, "user"
	}
	return launchApprovalSettings(mode, thread.readOnly)
}

// confineTurn puts the worker's sandbox into the parameters of a turn. The settings of a turn replace those of the thread, and
// a turn that chooses a permission mode would otherwise take the sandbox away.
func (thread *conversation) confineTurn(parameters map[string]any) {
	if !thread.isConfined || thread.readOnly {
		return
	}
	writableRoots := append([]string{}, thread.writeFolders.Besides...)
	parameters["approvalPolicy"] = "never"
	parameters["approvalsReviewer"] = "user"
	parameters["sandboxPolicy"] = map[string]any{
		"type": "workspaceWrite", "networkAccess": true, "writableRoots": writableRoots,
	}
}

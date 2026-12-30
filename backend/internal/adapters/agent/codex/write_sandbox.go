package codex

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"

	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
	"github.com/aoagents/agent-orchestrator/backend/internal/writefolders"
)

// toolCacheFolderName is the folder below the system folder for temporary files that holds the caches of toolCaches.
const toolCacheFolderName = "ao-codex-tool-cache"

// toolCaches are the caches that build tools keep in the user's home folder, where a confined worker may not write. Without a
// new place for them "go build" and "dotnet restore" fail as soon as they need a package. The npm and pip caches and the build
// cache of Go do not need this: on Windows they were measured to work where they are.
var toolCaches = []struct {
	variable string
	folder   string
}{
	{variable: "GOPATH", folder: "go"},
	{variable: "GOMODCACHE", folder: filepath.Join("go", "pkg", "mod")},
	{variable: "NUGET_PACKAGES", folder: "nuget"},
	{variable: "NUGET_HTTP_CACHE_PATH", folder: "nuget-http"},
	{variable: "NUGET_SCRATCH", folder: "nuget-scratch"},
	{variable: "NUGET_PLUGINS_CACHE_PATH", folder: "nuget-plugins"},
	{variable: "CARGO_HOME", folder: "cargo"},
}

// ConfinedWriteFolders returns the folders that the daemon pinned for the worker of this launch environment.
func ConfinedWriteFolders(launchEnvironment map[string]string) (folders writefolders.Folders, isConfined bool, readError error) {
	return writefolders.FromEnvironment(launchEnvironment[writefolders.EnvironmentVariable])
}

// WriteSandboxArgs are the settings that keep the file changes and shell commands of a worker inside its folders, while the
// network stays open. They cover the whole process, so also a helper agent that Codex starts by itself. They return nothing for
// a session that is not confined.
//
// WARNING: these are settings of the sandbox, they do not switch it on. The launch must also choose the "workspace-write"
// sandbox and the approval policy "never"; with any other policy Codex can offer to repeat a refused command without the sandbox.
func WriteSandboxArgs(launchEnvironment map[string]string) ([]string, error) {
	folders, isConfined, readError := ConfinedWriteFolders(launchEnvironment)
	if readError != nil {
		return nil, errors.Errorf("codex: %w", readError)
	}
	if !isConfined {
		return nil, nil
	}
	quotedRoots := make([]string, 0, len(folders.Besides))
	for _, place := range folders.Besides {
		quotedRoots = append(quotedRoots, codexTOMLConfigString(place))
	}
	arguments := []string{
		"-c", "sandbox_workspace_write.network_access=true",
		"-c", "sandbox_workspace_write.writable_roots=[" + strings.Join(quotedRoots, ",") + "]",
	}
	if runtime.GOOS == "windows" {
		// Of the three sandboxes that Codex has on Windows this is the only usable one: under "unelevated" no Node program can
		// start another one ("spawn EPERM"), so test runners fail, and "elevated" asks for an administrator.
		arguments = append(arguments, "-c", `windows.sandbox="mxc"`)
	}
	setForCommands := func(variable, value string) {
		arguments = append(arguments, "-c", "shell_environment_policy.set."+variable+"="+codexTOMLConfigString(value))
	}
	cacheRoot := filepath.Join(os.TempDir(), toolCacheFolderName)
	for _, cache := range toolCaches {
		if launchEnvironment[cache.variable] == "" {
			setForCommands(cache.variable, filepath.Join(cacheRoot, cache.folder))
		}
	}
	if policy := userScriptPolicy(); policy != "" {
		// The sandbox cannot read the user's part of the registry. Without the user's own setting PowerShell refuses every
		// script there, "npm" among them.
		setForCommands("PSExecutionPolicyPreference", policy)
	}
	return arguments, nil
}

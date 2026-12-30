//go:build windows

package codex

import "golang.org/x/sys/windows/registry"

// userScriptPolicy returns which PowerShell scripts the user allows on this computer, for example "RemoteSigned", or "" when
// the user has not chosen anything.
func userScriptPolicy() string {
	key, openError := registry.OpenKey(registry.CURRENT_USER, `Software\Microsoft\PowerShell\1\ShellIds\Microsoft.PowerShell`, registry.QUERY_VALUE)
	if openError != nil {
		return ""
	}
	defer func() { _ = key.Close() }()
	policy, _, valueError := key.GetStringValue("ExecutionPolicy")
	if valueError != nil {
		return ""
	}
	return policy
}

//go:build !windows

package codex

// userScriptPolicy has no meaning outside Windows.
func userScriptPolicy() string { return "" }

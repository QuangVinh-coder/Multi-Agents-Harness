package packs

import (
	"fmt"
	"regexp"
	"strings"
)

// A pack selects one interpreter for all its checks. Auto keeps the host's
// existing command dispatch and is omitted from serialized pack settings.
const (
	CommandShellAuto       = "auto"
	CommandShellPowerShell = "powershell"
	CommandShellPwsh       = "pwsh"
	CommandShellCmd        = "cmd"
	CommandShellSh         = "sh"
	CommandShellBash       = "bash"
)

// NormalizeCommandShell trims and lowercases a pack shell name, turning "auto"
// into "" so unset packs and explicit auto share the host-default representation.
func NormalizeCommandShell(rawShell string) string {
	shell := strings.ToLower(strings.TrimSpace(rawShell))
	if shell == CommandShellAuto {
		return ""
	}
	return shell
}

// EffectiveCommandShell keeps legacy projects without a pack on the host default.
func EffectiveCommandShell(pack *DomainPack) string {
	if pack == nil {
		return ""
	}
	return NormalizeCommandShell(pack.Verification.DefaultCommands.Shell)
}

// IsValidCommandShell recognizes the supported interpreters independently of
// which ones are installed on the machine reading the pack.
func IsValidCommandShell(rawShell string) bool {
	switch NormalizeCommandShell(rawShell) {
	case "", CommandShellPowerShell, CommandShellPwsh, CommandShellCmd, CommandShellSh, CommandShellBash:
		return true
	default:
		return false
	}
}

// ValidateCommandShell refuses unknown names instead of treating them as executable paths.
func ValidateCommandShell(packID, rawShell string) error {
	if !IsValidCommandShell(rawShell) {
		return fmt.Errorf("%w: pack %s requires verification.defaultCommands.shell to be auto, powershell, pwsh, cmd, sh or bash", ErrPackInvalid, packID)
	}
	return nil
}

// validateDefaultCommands rejects an unknown shell or any default command whose
// syntax conflicts with the pack shell, including fallbacks script discovery may pick later.
func validateDefaultCommands(packID string, defaults DefaultCommandsSpec) error {
	shellError := ValidateCommandShell(packID, defaults.Shell)
	if shellError != nil {
		return shellError
	}
	for _, setting := range []struct{ label, command string }{
		{"lintCmd", defaults.LintCmd},
		{"testCmd", defaults.TestCmd},
		{"realAppCmd", defaults.RealAppCmd},
		{"fallbackRealAppCmd", defaults.FallbackRealAppCmd},
	} {
		// A portable pack has no host yet. For auto, only reject syntax that
		// fails on both hosts. Windows-specific checks follow at run admission.
		syntaxError := ValidateCommandSyntaxForShell(defaults.Shell, "", setting.label, setting.command)
		if syntaxError != nil {
			return fmt.Errorf("%w: pack %s: %w", ErrPackInvalid, packID, syntaxError)
		}
	}
	return nil
}

// MSBuild property lists also use semicolons. Match a PowerShell statement
// after the separator so a property such as /p:A=1;B=2 stays valid.
var powerShellControlChain = regexp.MustCompile(`(?i);\s*(?:(?:if|foreach|for|while|switch)\s*\(|(?:try|do)\s*\{|(?:exit|throw)(?:\s|;|$)|(?:write|set|get|new|remove|test)-|\$)`)
var powerShellVariable = regexp.MustCompile(`(?i)\$(?:(?:global:)?LASTEXITCODE\b|ErrorActionPreference\b|env:)`)

// ValidateCommandSyntaxForShell identifies incompatible operators outside quoted
// arguments. The diagnostic names the setting without exposing its command text.
func ValidateCommandSyntaxForShell(commandShell, hostOperatingSystem, commandLabel, commandText string) error {
	shell := NormalizeCommandShell(commandShell)
	if shell == "" {
		shell = CommandShellSh
		if hostOperatingSystem == "windows" {
			shell = CommandShellCmd
		}
	}
	unquoted := unquotedCommandText(commandText)
	switch shell {
	case CommandShellPowerShell:
		if strings.Contains(unquoted, "&&") || strings.Contains(unquoted, "||") {
			return fmt.Errorf("%s uses && or || which Windows PowerShell 5.1 cannot run. Use separate statements or set verification.defaultCommands.shell: pwsh", commandLabel)
		}
	case CommandShellPwsh:
		return nil
	case CommandShellCmd, CommandShellSh, CommandShellBash:
		incompatible := powerShellVariable.MatchString(unquoted)
		if shell == CommandShellCmd {
			incompatible = incompatible || strings.Contains(unquoted, "$?") || powerShellControlChain.MatchString(unquoted)
		}
		if incompatible {
			return fmt.Errorf("%s uses PowerShell syntax. Set verification.defaultCommands.shell: powershell or pwsh in the active pack", commandLabel)
		}
	default:
		return fmt.Errorf("%s requires a supported verification.defaultCommands.shell", commandLabel)
	}
	return nil
}

// unquotedCommandText hides arguments passed to other programs, including
// nested shell scripts.
// WARNING: Replace quoted spans with a space instead of deleting them so
// adjacent tokens cannot merge across quotes into a false operator like &&.
func unquotedCommandText(command string) string {
	var unquoted strings.Builder
	var quote byte
	for index := 0; index < len(command); index++ {
		character := command[index]
		if quote == 0 {
			if character == '\'' || character == '"' {
				quote = character
				unquoted.WriteByte(' ')
			} else {
				unquoted.WriteByte(character)
			}
			continue
		}
		if quote == '"' && index+1 < len(command) {
			next := command[index+1]
			if (character == '\\' || character == '`') && (next == '"' || next == character) {
				index++
				continue
			}
		}
		if character == quote {
			quote = 0
		}
	}
	return unquoted.String()
}

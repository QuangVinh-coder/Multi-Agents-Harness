package packs

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/require"
	"gopkg.in/yaml.v3"
)

func TestPackCommandShellMergeAndWireFormat(test *testing.T) {
	builtins, loadError := LoadBuiltinPacks()
	require.NoError(test, loadError)
	const builtinCount = 3
	require.Len(test, builtins, builtinCount)
	for _, builtin := range builtins {
		require.Empty(test, builtin.Verification.DefaultCommands.Shell)
	}
	base := builtins[0]
	base.Verification.DefaultCommands.Shell = " PowerShell "
	for _, sample := range []struct{ override, expected string }{
		{"", "powershell"}, {"  ", "powershell"}, {" AUTO ", ""},
		{" PWsh ", "pwsh"}, {"CMD", "cmd"}, {"sh", "sh"}, {" Bash ", "bash"},
	} {
		override := DomainPack{}
		override.Verification.DefaultCommands.Shell = sample.override
		merged, mergeError := MergePackOverride(base, override)
		require.NoError(test, mergeError)
		commands := merged.Verification.DefaultCommands
		require.Equal(test, sample.expected, commands.Shell)
		encoded, encodeError := json.Marshal(commands)
		require.NoError(test, encodeError)
		serialized, serializeError := yaml.Marshal(commands)
		require.NoError(test, serializeError)
		if sample.expected == "" {
			require.NotContains(test, string(encoded), `"shell"`)
			require.NotContains(test, string(serialized), "shell:")
		} else {
			require.Contains(test, string(encoded), `"shell":"`+sample.expected+`"`)
			require.Contains(test, string(serialized), "shell: "+sample.expected)
		}
	}
}

func TestPackCommandShellValidatesEveryDefault(test *testing.T) {
	root := test.TempDir()
	directory := filepath.Join(root, ".agents", "packs")
	require.NoError(test, os.MkdirAll(directory, 0o755))
	for _, sample := range []struct{ shell, command string }{
		{"fish", "echo hello"}, {"powershell", "first && last"}, {"PowerShell", "first || last"},
		{"cmd", "echo start; if ($?) { exit 1 }"}, {"auto", "echo $env:PATH"},
		{"sh", "echo $global:LASTEXITCODE"}, {"bash", "echo $ErrorActionPreference"},
	} {
		for _, field := range []string{"lintCmd", "testCmd", "realAppCmd", "fallbackRealAppCmd"} {
			definition := "id: generic\nverification:\n  defaultCommands:\n    shell: " + sample.shell + "\n    " + field + ": '" + sample.command + "'\n"
			require.NoError(test, os.WriteFile(filepath.Join(directory, "generic.yaml"), []byte(definition), 0o600))
			_, loadError := LoadEffectivePacks(root)
			require.ErrorIs(test, loadError, ErrPackInvalid, definition)
		}
	}
}

func TestCommandShellSyntaxIgnoresQuotedArgumentsAndPropertyLists(test *testing.T) {
	for _, sample := range []struct{ shell, host, command string }{
		{"", "windows", `powershell -Command "a; if ($LASTEXITCODE) { exit 1 }"`},
		{"cmd", "windows", `echo "escaped \" $env:NAME \"" /p:A=1;B=2`},
		{"cmd", "windows", `echo '$?' /p:Configuration=Release;Platform=AnyCPU`},
		{"powershell", "windows", `Write-Output 'a && b' "c || d"`},
		{"pwsh", "linux", "one && two || three"},
		{"sh", "linux", "echo $?; exit 0"},
		{"auto", "darwin", "echo '$LASTEXITCODE'"},
		{"bash", "linux", "echo $LASTEXITCODE_SUFFIX"},
	} {
		require.NoError(test, ValidateCommandSyntaxForShell(sample.shell, sample.host, "testCmd", sample.command))
	}
	for _, marker := range []string{"$lastExitCode", "$GLOBAL:LASTEXITCODE", "$erroractionpreference", "$env:Path", "$?", "; if (", "; ForEach (", ";for (", "; try {", "; exit 3", "; throw 'bad'", "; Write-Output done"} {
		for _, shell := range []string{"", "auto", "cmd"} {
			syntaxError := ValidateCommandSyntaxForShell(shell, "windows", "testCmd", "echo first "+marker)
			require.ErrorContains(test, syntaxError, "verification.defaultCommands.shell: powershell", marker)
		}
	}
}

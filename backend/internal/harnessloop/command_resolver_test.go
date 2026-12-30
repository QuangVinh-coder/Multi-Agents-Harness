package harnessloop

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/aoagents/agent-orchestrator/backend/internal/packs"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

func TestCommandShellSurvivesSavedCommandsAndMissingWorkspace(test *testing.T) {
	pack := packs.DomainPack{}
	pack.Verification.DefaultCommands.Shell = " PowerShell "
	for _, root := range []string{"", test.TempDir()} {
		commands := ResolveProjectHarnessCommandsWithPack(root, &pack, "saved lint", "saved test", "saved real")
		require.Equal(test, "powershell", commands.Shell)
		require.Equal(test, "saved test", commands.TestCmd)
		prompt := FormatExecutorUATPromptSection(commands, "", nil, nil, nil)
		require.Contains(test, prompt, "- Command Shell: `powershell`")
	}
	defaults := ResolveProjectHarnessCommandsWithPack("", nil, "", "saved test", "")
	require.NotContains(test, FormatExecutorUATPromptSection(defaults, "", nil, nil, nil), "Command Shell")
}

func TestResolveProjectHarnessCommands(t *testing.T) {
	t.Parallel()

	t.Run("nonexistent_path_never_invents_commands", func(t *testing.T) {
		res := ResolveProjectHarnessCommands(filepath.Join(t.TempDir(), "does-not-exist"), "web", "saved-lint", "", "")
		require.Equal(t, "saved-lint", res.LintCmd)
		require.Empty(t, res.TestCmd)
		require.Empty(t, res.RealAppTestCmd)
		require.Empty(t, res.SuggestedLintCmd)
		require.Empty(t, res.SuggestedTestCmd)
		require.Empty(t, res.SuggestedRealAppTestCmd)
		require.Equal(t, HarnessCommandsAutoFilled{}, res.AutoFilled)
		require.Equal(t, "web", res.DetectedProfile)
	})

	t.Run("go_project_with_uat_script_autofills_and_respects_saved_override", func(t *testing.T) {
		dir := t.TempDir()
		require.NoError(t, os.WriteFile(filepath.Join(dir, "go.mod"), []byte("module example.com/demo\n\ngo 1.24\n"), 0o644))
		require.NoError(t, os.MkdirAll(filepath.Join(dir, "scripts"), 0o755))
		require.NoError(t, os.WriteFile(filepath.Join(dir, "scripts", "run_uat.ps1"), []byte("Write-Output ok\n"), 0o644))

		res := ResolveProjectHarnessCommands(dir, "", "", "", "")
		require.Equal(t, store.HarnessVerificationProfileGoDaemon, res.DetectedProfile)
		require.Equal(t, "go vet ./...", res.LintCmd)
		require.Equal(t, "go test -count=1 ./...", res.TestCmd)
		require.Contains(t, res.RealAppTestCmd, "scripts/run_uat.ps1")
		require.True(t, res.AutoFilled.LintCmd)
		require.True(t, res.AutoFilled.TestCmd)
		require.True(t, res.AutoFilled.RealAppTestCmd)
		require.Contains(t, res.DetectedSource, "go:go.mod")

		// Saved override wins and sets autoFilled=false for overridden field only.
		overridden := ResolveProjectHarnessCommands(dir, "", "custom-lint", "", "custom-uat")
		require.Equal(t, "custom-lint", overridden.LintCmd)
		require.Equal(t, "go test -count=1 ./...", overridden.TestCmd)
		require.Equal(t, "custom-uat", overridden.RealAppTestCmd)
		require.False(t, overridden.AutoFilled.LintCmd)
		require.True(t, overridden.AutoFilled.TestCmd)
		require.False(t, overridden.AutoFilled.RealAppTestCmd)
	})

	t.Run("web_project_detects_package_scripts_and_playwright", func(t *testing.T) {
		dir := t.TempDir()
		pkg := `{"scripts":{"lint":"eslint .","test":"vitest run"},"devDependencies":{"vite":"^6.0.0","@playwright/test":"^1.50.0"}}`
		require.NoError(t, os.WriteFile(filepath.Join(dir, "package.json"), []byte(pkg), 0o644))
		require.NoError(t, os.WriteFile(filepath.Join(dir, "playwright.config.ts"), []byte("export default {};\n"), 0o644))

		res := ResolveProjectHarnessCommands(dir, "", "", "", "")
		require.Equal(t, store.HarnessVerificationProfileWeb, res.DetectedProfile)
		require.Equal(t, "npm run lint", res.LintCmd)
		require.Equal(t, "npm run test", res.TestCmd)
		require.Equal(t, "npx playwright test", res.RealAppTestCmd)
		require.True(t, res.AutoFilled.RealAppTestCmd)
	})

	t.Run("unity_project_detects_profile_and_scripts_without_bogus_paths", func(t *testing.T) {
		dir := t.TempDir()
		require.NoError(t, os.MkdirAll(filepath.Join(dir, "Assets"), 0o755))
		require.NoError(t, os.MkdirAll(filepath.Join(dir, "ProjectSettings"), 0o755))
		require.NoError(t, os.WriteFile(filepath.Join(dir, "ProjectSettings", "ProjectVersion.txt"), []byte("m_EditorVersion: 6000.0.1f1\n"), 0o644))

		// Without any scripts on disk, Unity must NOT invent bogus command paths.
		bare := ResolveProjectHarnessCommands(dir, "", "", "", "")
		require.Equal(t, store.HarnessVerificationProfileUnity3DStudio, bare.DetectedProfile)
		require.Empty(t, bare.RealAppTestCmd)
		require.Contains(t, bare.DetectedSource, "unity:ProjectSettings/ProjectVersion.txt")

		// With an actual PlayMode UAT script, Unity auto-detects it.
		require.NoError(t, os.MkdirAll(filepath.Join(dir, "scripts"), 0o755))
		require.NoError(t, os.WriteFile(filepath.Join(dir, "scripts", "unity_playmode_uat.ps1"), []byte("exit 0\n"), 0o644))
		withScript := ResolveProjectHarnessCommands(dir, "", "", "", "")
		require.Contains(t, withScript.RealAppTestCmd, "scripts/unity_playmode_uat.ps1")
		require.True(t, withScript.AutoFilled.RealAppTestCmd)
	})

	t.Run("format_executor_uat_prompt_section_includes_layer1_mcp_and_lease_env", func(t *testing.T) {
		cmds := ResolvedProjectHarnessCommands{
			LintCmd:        "go vet ./...",
			TestCmd:        "go test ./...",
			RealAppTestCmd: "sh scripts/uat.sh",
		}
		sec := FormatExecutorUATPromptSection(
			cmds,
			store.HarnessVerificationProfileGoDaemon,
			[]string{store.HarnessEvidencePlaymodeScreenshot},
			[]string{"unity-antigravity-v2", "ao"},
			[]string{"HARNESS_LEASE_FILE=/tmp/lease.json", "HARNESS_LEASE_ID=lease-1", "HARNESS_LEASE_TOKEN=hlt_abc"},
		)
		for _, want := range []string{
			"Layer 1 Mandatory Real Verification & UAT",
			"go vet ./...",
			"go test ./...",
			"sh scripts/uat.sh",
			"playmode_screenshot",
			"unity-antigravity-v2, ao",
			"HARNESS_LEASE_FILE=/tmp/lease.json",
			"HARNESS_LEASE_ID=lease-1",
		} {
			require.True(t, strings.Contains(sec, want), "prompt section missing %q:\n%s", want, sec)
		}
		for _, never := range []string{"HARNESS_LEASE_TOKEN", "hlt_abc"} {
			require.NotContains(t, sec, never, "the token must not appear")
		}
	})
}

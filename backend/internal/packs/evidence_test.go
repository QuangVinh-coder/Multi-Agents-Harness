package packs

import (
	"encoding/json"
	"testing"

	"github.com/stretchr/testify/require"
)

// TestEvidencePackRequirements keeps ordinary reviews independent of Phase 5.
func TestEvidencePackRequirements(test *testing.T) {
	builtins, loadError := LoadBuiltinPacks()
	require.NoError(test, loadError)
	require.NotEmpty(test, builtins)
	for _, pack := range builtins {
		for _, guild := range pack.Guilds {
			require.NotContains(test, guild.RequiredEvidenceKinds, RedTeamPoCEvidenceKindID, pack.ID)
		}
		qualityGuild, found := ResolveGuildInPack(pack, "guild.qa_perf_redteam")
		require.True(test, found)
		switch pack.ID {
		case PackIDGeneric:
			applicationGuild, declared := ResolveGuildInPack(pack, "guild.app_code")
			require.True(test, declared)
			require.Empty(test, applicationGuild.RequiredEvidenceKinds)
			require.Empty(test, qualityGuild.RequiredEvidenceKinds)
		case PackIDGoDaemon:
			require.Equal(test, []string{"test_report"}, qualityGuild.RequiredEvidenceKinds)
		case PackIDUnity3DStudio:
			require.Equal(test, []string{"playmode_screenshot", "vram_fps_profile"}, qualityGuild.RequiredEvidenceKinds)
			_, catalogued := pack.EvidenceKindByID(RedTeamPoCEvidenceKindID)
			require.True(test, catalogued)
		}
	}
}

// TestEvidencePackValidation tests both valid reports and any glob that could hide verification files.
func TestEvidencePackValidation(test *testing.T) {
	pack, loadError := ResolvePack(test.TempDir(), PackIDGeneric)
	require.NoError(test, loadError)
	pack.Verification.ProtectedVerificationGlobs = append(pack.Verification.ProtectedVerificationGlobs, "protected/**", "**/*_acceptance_test.go")
	pack.Verification.DefaultCommands.Shell = "sh"
	report := &pack.Verification.EvidenceKinds[0]
	report.Command = "node verify.cjs"
	report.OutputGlobs = []string{"reports/*.json", "reports/test.json"}
	require.NoError(test, ValidatePack(pack))
	for _, invalid := range []string{"", " ", ".", "*", "**", "../escape.json", "reports/../escape.json", "/root.json", "C:/folder", "C:relative", "\\\\share\\folder", ".git", ".git/**", "**/.git/**", ".agents", "protected/ci.txt", "reports/foo_acceptance_test.go", "*/ci.txt", "broken/["} {
		report.OutputGlobs = []string{invalid}
		require.ErrorIs(test, ValidatePack(pack), ErrPackInvalid, invalid)
	}
	report.OutputGlobs = nil
	report.Command = "Write-Output $env:AO_HARNESS_REVISION"
	require.ErrorIs(test, ValidatePack(pack), ErrPackInvalid)
	report.Command = "node verify.cjs"
	for _, invalid := range []string{RedTeamPoCEvidenceKindID, "undeclared_report"} {
		pack.Guilds[0].RequiredEvidenceKinds = []string{invalid}
		require.ErrorIs(test, ValidatePack(pack), ErrPackInvalid)
	}
}

// TestEvidencePackOverride checks project overrides and the read-only HTTP representation.
func TestEvidencePackOverride(test *testing.T) {
	base, loadError := ResolvePack(test.TempDir(), PackIDGoDaemon)
	require.NoError(test, loadError)
	override := DomainPack{ID: base.ID, Guilds: []GuildSpec{{ID: "guild.qa_perf_redteam", RequiredEvidenceKinds: []string{}}}}
	override.Verification.EvidenceKinds = []EvidenceKindSpec{{
		ID: "test_report", Command: "node verify.cjs", OutputGlobs: []string{"reports\\test.json", "reports/test.json"},
	}}
	merged, mergeError := MergePackOverride(base, override)
	require.NoError(test, mergeError)
	guild, found := ResolveGuildInPack(merged, "guild.qa_perf_redteam")
	require.True(test, found)
	require.Empty(test, guild.RequiredEvidenceKinds)
	report, declared := merged.EvidenceKindByID("test_report")
	require.True(test, declared)
	require.Equal(test, "node verify.cjs", report.Command)
	require.Equal(test, []string{"reports/test.json"}, merged.EvidenceOutputGlobs())
	encoded, encodingError := json.Marshal(report)
	require.NoError(test, encodingError)
	require.Contains(test, string(encoded), "\"command\":\"node verify.cjs\"")
	require.Contains(test, string(encoded), "\"outputGlobs\":[\"reports/test.json\"")
	override.Verification.EvidenceKinds[0].OutputGlobs = []string{}
	override.Verification.EvidenceKinds[0].Command = ""
	updated, updateError := MergePackOverride(merged, override)
	require.NoError(test, updateError)
	require.Empty(test, updated.EvidenceOutputGlobs())
	inherited, _ := updated.EvidenceKindByID("test_report")
	require.Equal(test, report.Command, inherited.Command)
}

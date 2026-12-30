package harnessloop

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/aoagents/agent-orchestrator/backend/internal/packs"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

// TestEvidenceCommandFreshness exercises the actual shell, including deterministic
// overwrites that leave the old bytes intact and commands that edit source.
func TestEvidenceCommandFreshness(test *testing.T) {
	workspace := initTestWorktree(test)
	requestContext := test.Context()
	reports := filepath.Join(workspace, "reports")
	require.NoError(test, os.MkdirAll(reports, 0o755))
	require.NoError(test, os.WriteFile(filepath.Join(reports, "report.json"), []byte("same"), 0o644))
	require.NoError(test, os.WriteFile(filepath.Join(reports, "worker.json"), []byte("worker"), 0o644))
	const checkScript = `const filesystem = require('node:fs')
const path = require('node:path')
const environment = process.env
const directory = environment.AO_HARNESS_EVIDENCE_DIR
if (environment.AO_HARNESS_EVIDENCE_KIND !== "test_report" || !environment.AO_HARNESS_REVISION) throw Error("missing evidence binding")
if (directory.startsWith(process.cwd()) || environment.AO_DATA_DIR.startsWith(process.cwd()) || filesystem.readdirSync(directory).length) throw Error("missing isolation")
if (environment.HARNESS_ENABLE_AGY_ACCOUNTS !== "0") throw Error("unexpected account access")
switch (process.argv[2]) {
case "rewrite":
    filesystem.writeFileSync("reports/report.json","same")
    break
case "private":
    filesystem.mkdirSync(path.join(directory,"nested"))
    filesystem.writeFileSync(path.join(directory,"nested","result.JSON"),environment.AO_HARNESS_REVISION)
    filesystem.writeFileSync(path.join(directory,"empty.json"),"")
    filesystem.writeFileSync(path.join(directory,"different.txt"),"wrong extension")
    break
case "drift":
    filesystem.writeFileSync("source.txt","changed")
    break
case "failure":
    process.exit(7)
}`
	require.NoError(test, os.WriteFile(filepath.Join(workspace, "report.cjs"), []byte(checkScript), 0o644))
	globs := []string{"reports/**"}
	revision, _, revisionError := ComputeWorktreeRevisionWithOptions(requestContext, workspace, globs)
	require.NoError(test, revisionError)
	request := EvidenceCommandRequest{
		ProjectID: "project", WorktreePath: workspace, Revision: revision, IgnoreGlobs: globs, Timeout: time.Minute,
		Kind: packs.EvidenceKindSpec{ID: "test_report", OutputGlobs: globs, Extensions: []string{".json"}},
	}
	if runtime.GOOS == "windows" {
		request.Shell = "powershell"
	}
	for _, example := range []struct {
		name, contents string
		failure        error
	}{
		{"stale", "", ErrEvidenceCommandNoFreshOutput},
		{"rewrite", "same", nil},
		{"private", revision, nil},
		{"failure", "", ErrEvidenceCommandFailed},
		{"drift", "", store.ErrHarnessStaleRun},
	} {
		test.Run(example.name, func(test *testing.T) {
			request.Kind.Command = "node report.cjs " + example.name
			destination := test.TempDir()
			files, commandError := RunEvidenceCommand(requestContext, nil, request, destination)
			if example.failure != nil {
				require.ErrorIs(test, commandError, example.failure)
				require.Empty(test, files)
				return
			}
			require.NoError(test, commandError)
			require.Len(test, files, 1)
			data, readError := os.ReadFile(files[0])
			require.NoError(test, readError)
			require.Equal(test, example.contents, string(data))
		})
	}
}

// TestEvidenceRequirements binds every mandatory criterion without running the same command twice.
func TestEvidenceRequirements(test *testing.T) {
	activePack := &packs.DomainPack{}
	activePack.Verification.EvidenceKinds = []packs.EvidenceKindSpec{
		{ID: "test_report", Command: "node report.cjs"}, {ID: "http_transcript", Command: "node transcript.cjs"},
		{ID: "optional", Command: "node optional.cjs"}, {ID: "redteam_poc", Command: "node redteam.cjs"},
	}
	var collected []EvidenceCommandRequest
	coordinator := Coordinator{CollectEvidence: func(requestContext context.Context, request EvidenceCommandRequest) (bool, error) {
		collected = append(collected, request)
		return true, nil
	}}
	criteria := []store.HarnessAcceptanceCriterion{
		{ID: "first", GuildID: "core", Mandatory: true, RequiredEvidenceKind: "test_report"},
		{ID: "second", GuildID: "server", Mandatory: true, RequiredEvidenceKind: "test_report"},
		{ID: "advisory", RequiredEvidenceKind: "optional"},
	}
	created, collectionError := coordinator.collectRequiredEvidence(test.Context(), EvidenceCommandRequest{}, activePack, []string{"test_report", "http_transcript", "redteam_poc"}, criteria)
	require.NoError(test, collectionError)
	require.True(test, created)
	require.Len(test, collected, 2)
	require.Equal(test, []string{"first", "second"}, collected[0].CriterionIDs)
	require.Equal(test, "server", collected[0].CriterionGuilds["second"])
	require.Equal(test, []string{""}, collected[1].CriterionIDs)
	require.Equal(test, "http_transcript", collected[1].Kind.ID)

	criteria[0].RequiredEvidenceKind = "redteam_poc"
	_, validationError := (ContractScope{}).ValidateAcceptanceCriteria(criteria)
	require.ErrorContains(test, validationError, "redteam_poc")
}

// TestEvidencePreflightAndRevision proves shell admission rejects a mismatched
// evidence command even when ordinary project checks are valid, across both
// cross-OS auto-shell rules and explicit host-available shells, while keeping
// protected verification paths out of effectivePackIgnoreGlobs.
func TestEvidencePreflightAndRevision(test *testing.T) {
	activePack := &packs.DomainPack{}
	activePack.Verification.EvidenceKinds = []packs.EvidenceKindSpec{{ID: "report", Command: "Write-Output $env:AO_HARNESS_REVISION", OutputGlobs: []string{"reports/*.json", "protected/**"}}}
	require.ErrorIs(test, ValidatePackCommandsForShell(activePack, "", "linux", map[string]string{}), ErrCommandShellMismatch)
	require.ErrorIs(test, ValidatePackCommandsForShell(activePack, "", "windows", map[string]string{}), ErrCommandShellMismatch)
	_, shellLookupError := ResolveShellBinary(packs.CommandShellSh, runtime.GOOS)
	if shellLookupError == nil {
		require.ErrorIs(test, ValidatePackCommandsForShell(activePack, packs.CommandShellSh, runtime.GOOS, map[string]string{}), ErrCommandShellMismatch)
	}
	if runtime.GOOS == "windows" {
		powerShellPack := &packs.DomainPack{}
		powerShellPack.Verification.EvidenceKinds = []packs.EvidenceKindSpec{{ID: "report", Command: "echo a && echo b"}}
		require.ErrorIs(test, ValidatePackCommandsForShell(powerShellPack, packs.CommandShellPowerShell, runtime.GOOS, map[string]string{}), ErrCommandShellMismatch)
	}
	activePack.Verification.EvidenceKinds[0].Command = "node check.cjs"
	require.NoError(test, ValidatePackCommandsForShell(activePack, "", "", map[string]string{}))
	policy := store.HarnessProjectPolicy{ProtectedVerificationGlobs: []string{"protected/**"}}
	ignored := effectivePackIgnoreGlobs(policy, activePack)
	require.Contains(test, ignored, "reports/*.json")
	require.NotContains(test, ignored, "protected/**")
}

// TestEvidenceCommandProducer rejects even a correct file hash unless the daemon
// stamped that criterion on the revision being reviewed.
func TestEvidenceCommandProducer(test *testing.T) {
	workspace := test.TempDir()
	report := filepath.Join(workspace, "report.json")
	require.NoError(test, os.WriteFile(report, []byte("result"), 0o644))
	digest, hashError := computeFileSHA256Hex(report)
	require.NoError(test, hashError)
	input := AntimockInput{
		CurrentRevision: "current", CommandBackedEvidenceKinds: map[string]bool{"test_report": true},
		AcceptanceCriteria: []QualityContractAC{{ID: "criterion", GuildID: "guild.app_code", Mandatory: true, RequiredEvidenceKind: "test_report"}},
		GuildID:            "guild.app_code",
		EvidenceArtifacts:  []EvidenceArtifactInput{{Kind: "test_report", ACID: "criterion", FilePath: report, SHA256: digest, VerifiedRevision: "current"}},
	}
	for _, producer := range []string{store.HarnessEvidenceProducerExecutor, store.HarnessEvidenceProducerIndependentQA} {
		input.EvidenceArtifacts[0].Producer = producer
		violations := inspectMandatoryEvidenceArtifacts(workspace, input)
		require.Len(test, violations, 1)
		require.Equal(test, AntimockCodeUntrustedProducer, violations[0].Code)
	}
	input.EvidenceArtifacts[0].Producer = store.HarnessEvidenceProducerHarnessRunner
	require.Empty(test, inspectMandatoryEvidenceArtifacts(workspace, input))
	input.EvidenceArtifacts[0].ACID = ""
	require.NotEmpty(test, inspectMandatoryEvidenceArtifacts(workspace, input))
	input.EvidenceArtifacts[0].ACID = "criterion"
	input.EvidenceArtifacts[0].VerifiedRevision = "earlier"
	require.NotEmpty(test, inspectMandatoryEvidenceArtifacts(workspace, input))
	prompt := FormatExecutorUATPromptSection(ResolvedProjectHarnessCommands{}, "generic", []string{"test_report"}, nil, nil)
	require.Contains(test, prompt, "Do NOT call harness_evidence_register")
	require.Contains(test, prompt, "harness_runner")
}

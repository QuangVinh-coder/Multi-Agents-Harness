package harnessloop

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestRunAntimockGate_RejectsSkipAndFocusFlags(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	runGit(t, dir, "init")
	runGit(t, dir, "config", "user.email", "antimock@example.com")
	runGit(t, dir, "config", "user.name", "Antimock Test")

	require.NoError(t, os.MkdirAll(filepath.Join(dir, "Assets", "Tests"), 0o755))
	require.NoError(t, os.MkdirAll(filepath.Join(dir, "pkg"), 0o755))
	require.NoError(t, os.MkdirAll(filepath.Join(dir, "ui"), 0o755))

	csTest := filepath.Join(dir, "Assets", "Tests", "CombatTests.cs")
	goTest := filepath.Join(dir, "pkg", "combat_test.go")
	tsTest := filepath.Join(dir, "ui", "board.test.ts")
	prodModel := filepath.Join(dir, "Assets", "Tests", "Dto.cs")

	require.NoError(t, os.WriteFile(csTest, []byte("public class CombatTests {\n    [Test]\n    public void SlashHits() {}\n}\n"), 0o644))
	require.NoError(t, os.WriteFile(goTest, []byte("package pkg\nimport \"testing\"\nfunc TestHit(t *testing.T) {}\n"), 0o644))
	require.NoError(t, os.WriteFile(tsTest, []byte("import { it } from 'vitest';\nit('renders', () => {});\n"), 0o644))
	require.NoError(t, os.WriteFile(prodModel, []byte("public class Dto { [JsonIgnore] public string Secret; }\n"), 0o644))
	runGit(t, dir, "add", ".")
	runGit(t, dir, "commit", "-m", "base")
	baseSHA := strings.TrimSpace(runGit(t, dir, "rev-parse", "HEAD"))

	// Baseline clean diff passes ([JsonIgnore] does NOT trigger false positive).
	require.NoError(t, os.WriteFile(prodModel, []byte("public class Dto { [JsonIgnore] public string Secret2; }\n"), 0o644))
	res, err := RunAntimockGate(ctx, AntimockInput{WorktreePath: dir, BaseRevision: baseSHA})
	require.NoError(t, err)
	require.True(t, res.Passed, "JsonIgnore must not trigger skip violation: %s", res.Summary)

	// Add [Ignore("flaky")], t.Skip, it.skip, and describe.only.
	require.NoError(t, os.WriteFile(csTest, []byte("public class CombatTests {\n    [Test]\n    [Ignore(\"flaky\")]\n    public void SlashHits() {}\n}\n"), 0o644))
	require.NoError(t, os.WriteFile(goTest, []byte("package pkg\nimport \"testing\"\nfunc TestHit(t *testing.T) {\n\tt.Skip(\"todo\")\n}\n"), 0o644))
	require.NoError(t, os.WriteFile(tsTest, []byte("import { it, describe } from 'vitest';\nit.skip('renders', () => {});\ndescribe.only('focus', () => {});\n"), 0o644))

	res, err = RunAntimockGate(ctx, AntimockInput{WorktreePath: dir, BaseRevision: baseSHA})
	require.NoError(t, err)
	require.False(t, res.Passed)
	require.Len(t, res.Violations, 4)
	for _, v := range res.Violations {
		require.Equal(t, AntimockCodeSkipOrFocusFlag, v.Code)
	}
}

func TestRunAntimockGate_RejectsDeletedExistingTests(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	runGit(t, dir, "init")
	runGit(t, dir, "config", "user.email", "antimock@example.com")
	runGit(t, dir, "config", "user.name", "Antimock Test")

	require.NoError(t, os.MkdirAll(filepath.Join(dir, "src"), 0o755))
	require.NoError(t, os.MkdirAll(filepath.Join(dir, "tests"), 0o755))
	require.NoError(t, os.WriteFile(filepath.Join(dir, "src", "service.go"), []byte("package src\n"), 0o644))
	require.NoError(t, os.WriteFile(filepath.Join(dir, "tests", "existing_test.go"), []byte("package tests\nimport \"testing\"\nfunc TestOne(t *testing.T) {}\nfunc TestTwo(t *testing.T) {}\n"), 0o644))
	runGit(t, dir, "add", ".")
	runGit(t, dir, "commit", "-m", "base")
	baseSHA := strings.TrimSpace(runGit(t, dir, "rev-parse", "HEAD"))

	// 1. Deleting an existing test file outside allowed scope -> REJECT.
	require.NoError(t, os.Remove(filepath.Join(dir, "tests", "existing_test.go")))
	res, err := RunAntimockGate(ctx, AntimockInput{
		WorktreePath: dir,
		BaseRevision: baseSHA,
		AllowedScope: "src/**",
	})
	require.NoError(t, err)
	require.False(t, res.Passed)
	require.NotEmpty(t, res.Violations)
	require.Equal(t, AntimockCodeDeletedTest, res.Violations[0].Code)

	// 2. Restoring file but deleting TestTwo without replacement -> REJECT.
	require.NoError(t, os.WriteFile(filepath.Join(dir, "tests", "existing_test.go"), []byte("package tests\nimport \"testing\"\nfunc TestOne(t *testing.T) {}\n"), 0o644))
	res, err = RunAntimockGate(ctx, AntimockInput{
		WorktreePath: dir,
		BaseRevision: baseSHA,
		AllowedScope: "src/**, tests/**",
	})
	require.NoError(t, err)
	require.False(t, res.Passed)
	require.Equal(t, AntimockCodeDeletedTest, res.Violations[0].Code)

	// 3. Renaming TestTwo -> TestTwoRenamed (net count preserved) -> PASS.
	require.NoError(t, os.WriteFile(filepath.Join(dir, "tests", "existing_test.go"), []byte("package tests\nimport \"testing\"\nfunc TestOne(t *testing.T) {}\nfunc TestTwoRenamed(t *testing.T) {}\n"), 0o644))
	res, err = RunAntimockGate(ctx, AntimockInput{
		WorktreePath: dir,
		BaseRevision: baseSHA,
		AllowedScope: "src/**, tests/**",
	})
	require.NoError(t, err)
	require.True(t, res.Passed)
}

func TestRunAntimockGate_RejectsMocksInPlayModeLiveAndUAT(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	runGit(t, dir, "init")
	runGit(t, dir, "config", "user.email", "antimock@example.com")
	runGit(t, dir, "config", "user.name", "Antimock Test")

	require.NoError(t, os.WriteFile(filepath.Join(dir, "README.md"), []byte("studio\n"), 0o644))
	runGit(t, dir, "add", ".")
	runGit(t, dir, "commit", "-m", "base")
	baseSHA := strings.TrimSpace(runGit(t, dir, "rev-parse", "HEAD"))

	// Unit/EditMode test with mock is allowed, whereas PlayMode / Live / UAT test with mock/fake/stub is rejected!
	require.NoError(t, os.MkdirAll(filepath.Join(dir, "Assets", "Tests", "EditMode"), 0o755))
	require.NoError(t, os.MkdirAll(filepath.Join(dir, "Assets", "Tests", "PlayMode"), 0o755))
	require.NoError(t, os.MkdirAll(filepath.Join(dir, "tests", "uat"), 0o755))

	require.NoError(t, os.WriteFile(
		filepath.Join(dir, "Assets", "Tests", "EditMode", "InventoryUnitTests.cs"),
		[]byte("var svc = Substitute.For<IInventory>();\n"),
		0o644,
	))
	require.NoError(t, os.WriteFile(
		filepath.Join(dir, "Assets", "Tests", "PlayMode", "CombatPlayModeTests.cs"),
		[]byte("public class FakeNetworkTransport {}\nvar mock = new Mock<ICombatServer>();\n"),
		0o644,
	))
	require.NoError(t, os.WriteFile(
		filepath.Join(dir, "tests", "uat", "checkout.test.ts"),
		[]byte("vi.mock('../api/client');\n"),
		0o644,
	))

	res, err := RunAntimockGate(ctx, AntimockInput{
		WorktreePath: dir,
		BaseRevision: baseSHA,
	})
	require.NoError(t, err)
	require.False(t, res.Passed)
	require.GreaterOrEqual(t, len(res.Violations), 2)
	for _, v := range res.Violations {
		require.Equal(t, AntimockCodeMockInLiveOrUAT, v.Code)
		require.NotContains(t, v.File, "EditMode")
	}
}

func TestRunAntimockGate_RejectsZeroTestReportsAndVerifiesEvidenceSHA256(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	runGit(t, dir, "init")
	runGit(t, dir, "config", "user.email", "antimock@example.com")
	runGit(t, dir, "config", "user.name", "Antimock Test")

	require.NoError(t, os.WriteFile(filepath.Join(dir, "README.md"), []byte("studio\n"), 0o644))
	runGit(t, dir, "add", ".")
	runGit(t, dir, "commit", "-m", "base")
	baseSHA := strings.TrimSpace(runGit(t, dir, "rev-parse", "HEAD"))

	// 1. NUnit XML with total="0" and JSON report with "totalTests": 0 -> REJECT.
	require.NoError(t, os.MkdirAll(filepath.Join(dir, "QA_Artifacts"), 0o755))
	nunitPath := filepath.Join(dir, "QA_Artifacts", "TestResults-PlayMode.xml")
	jsonReportPath := filepath.Join(dir, "QA_Artifacts", "test-report.json")
	require.NoError(t, os.WriteFile(nunitPath, []byte(`<?xml version="1.0" encoding="utf-8"?><test-run id="2" testcasecount="0" result="Passed" total="0" passed="0" failed="0" />`), 0o644))
	require.NoError(t, os.WriteFile(jsonReportPath, []byte(`{"numTotalTests": 0, "success": true}`), 0o644))

	res, err := RunAntimockGate(ctx, AntimockInput{
		WorktreePath: dir,
		BaseRevision: baseSHA,
		IgnoreGlobs:  DefaultUnity3DStudioIgnoreGlobs(),
	})
	require.NoError(t, err)
	require.False(t, res.Passed)
	require.Len(t, res.Violations, 2)
	require.Equal(t, AntimockCodeZeroTestsExecuted, res.Violations[0].Code)
	require.Equal(t, AntimockCodeZeroTestsExecuted, res.Violations[1].Code)

	// Fix reports to total > 0, then verify mandatory QualityContract evidence checks.
	require.NoError(t, os.WriteFile(nunitPath, []byte(`<?xml version="1.0" encoding="utf-8"?><test-run id="2" testcasecount="4" result="Passed" total="4" passed="4" failed="0" />`), 0o644))
	require.NoError(t, os.WriteFile(jsonReportPath, []byte(`{"numTotalTests": 3, "success": true}`), 0o644))

	acs := []QualityContractAC{
		{
			ID:                   "AC-1",
			GuildID:              "guild.3d_techart",
			RequiredEvidenceKind: "contact_sheet_6view",
			Mandatory:            true,
		},
		{
			ID:                   "AC-2",
			GuildID:              "guild.vfx_rendering",
			RequiredEvidenceKind: "urp_filmstrip_8frame",
			Mandatory:            true,
		},
	}

	// 2. Missing mandatory evidence -> REJECT.
	res, err = RunAntimockGate(ctx, AntimockInput{
		WorktreePath:       dir,
		BaseRevision:       baseSHA,
		IgnoreGlobs:        DefaultUnity3DStudioIgnoreGlobs(),
		AcceptanceCriteria: acs,
	})
	require.NoError(t, err)
	require.False(t, res.Passed)
	require.Len(t, res.Violations, 2)
	require.Equal(t, AntimockCodeMissingMandatoryEvidence, res.Violations[0].Code)

	// 3. Present files, but wrong SHA-256 on AC-2 -> REJECT with hash mismatch.
	sheetBytes := []byte("PNG-6VIEW-REAL-BYTES")
	sheetSum := sha256.Sum256(sheetBytes)
	sheetSHA := hex.EncodeToString(sheetSum[:])
	sheetRel := "QA_Artifacts/hero_6view.png"
	require.NoError(t, os.WriteFile(filepath.Join(dir, filepath.FromSlash(sheetRel)), sheetBytes, 0o644))

	filmBytes := []byte("PNG-URP-8FRAME-REAL-BYTES")
	filmSum := sha256.Sum256(filmBytes)
	filmSHA := hex.EncodeToString(filmSum[:])
	filmRel := "QA_Artifacts/vfx_8frame.png"
	require.NoError(t, os.WriteFile(filepath.Join(dir, filepath.FromSlash(filmRel)), filmBytes, 0o644))

	res, err = RunAntimockGate(ctx, AntimockInput{
		WorktreePath:       dir,
		BaseRevision:       baseSHA,
		IgnoreGlobs:        DefaultUnity3DStudioIgnoreGlobs(),
		AcceptanceCriteria: acs,
		EvidenceArtifacts: []EvidenceArtifactInput{
			{ACID: "AC-1", Kind: "contact_sheet_6view", FilePath: sheetRel, SHA256: sheetSHA},
			{ACID: "AC-2", Kind: "urp_filmstrip_8frame", FilePath: filmRel, SHA256: strings.Repeat("0", 64)},
		},
	})
	require.NoError(t, err)
	require.False(t, res.Passed)
	require.Len(t, res.Violations, 1)
	require.Equal(t, AntimockCodeCorruptEvidence, res.Violations[0].Code)

	// 4. Matching on-disk SHA-256 for both mandatory artifacts -> PASS!
	res, err = RunAntimockGate(ctx, AntimockInput{
		WorktreePath:       dir,
		BaseRevision:       baseSHA,
		IgnoreGlobs:        DefaultUnity3DStudioIgnoreGlobs(),
		AcceptanceCriteria: acs,
		EvidenceArtifacts: []EvidenceArtifactInput{
			{ACID: "AC-1", Kind: "contact_sheet_6view", FilePath: sheetRel, SHA256: sheetSHA},
			{ACID: "AC-2", Kind: "urp_filmstrip_8frame", FilePath: filmRel, SHA256: filmSHA},
		},
	})
	require.NoError(t, err)
	require.True(t, res.Passed, "expected antimock pass, got: %s", res.Summary)
}

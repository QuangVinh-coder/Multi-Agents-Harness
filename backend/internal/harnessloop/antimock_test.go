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

	"github.com/aoagents/agent-orchestrator/backend/internal/packs"
)

func TestRunAntimockGate_RejectsSkipAndFocusFlags(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	runGit(t, dir, "init")
	runGit(t, dir, "config", "user.email", "antimock@example.com")
	runGit(t, dir, "config", "user.name", "Antimock Test")

	require.NoError(t, os.MkdirAll(filepath.Join(dir, "Assets", "Tests"), 0o755))
	require.NoError(t, os.MkdirAll(filepath.Join(dir, "Assets", "Scripts"), 0o755))
	require.NoError(t, os.MkdirAll(filepath.Join(dir, "pkg"), 0o755))
	require.NoError(t, os.MkdirAll(filepath.Join(dir, "ui"), 0o755))

	csTest := filepath.Join(dir, "Assets", "Tests", "CombatTests.cs")
	goTest := filepath.Join(dir, "pkg", "combat_test.go")
	tsTest := filepath.Join(dir, "ui", "board.test.ts")
	prodModel := filepath.Join(dir, "Assets", "Scripts", "Dto.cs")

	require.NoError(t, os.WriteFile(csTest, []byte("public class CombatTests {\n    [Test]\n    public void SlashHits() {}\n}\n"), 0o644))
	require.NoError(t, os.WriteFile(goTest, []byte("package pkg\nimport \"testing\"\nfunc TestHit(t *testing.T) {}\n"), 0o644))
	require.NoError(t, os.WriteFile(tsTest, []byte("import { it, describe } from 'vitest';\nit('renders', () => {});\n"), 0o644))
	require.NoError(t, os.WriteFile(prodModel, []byte("public class Dto { [JsonIgnore] public string Secret; }\n"), 0o644))
	runGit(t, dir, "add", ".")
	runGit(t, dir, "commit", "-m", "base")
	baseSHA := strings.TrimSpace(runGit(t, dir, "rev-parse", "HEAD"))

	// Baseline clean diff passes ([JsonIgnore] does NOT trigger false positive).
	require.NoError(t, os.WriteFile(prodModel, []byte("public class Dto { [JsonIgnore] public string Secret2; }\n"), 0o644))
	res, err := RunAntimockGate(ctx, AntimockInput{WorktreePath: dir, BaseRevision: baseSHA})
	require.NoError(t, err)
	require.True(t, res.Passed, "JsonIgnore must not trigger skip violation: %s", res.Summary)

	// Purely append [Ignore("flaky")], t.Skip, it.skip, and describe.only to pre-existing baseline test files
	// (0 removed lines, so HARD_BLOCK_BASELINE_TEST_MODIFIED does not mask ANTIMOCK_SKIP_OR_FOCUS_FLAG!).
	require.NoError(t, os.WriteFile(csTest, []byte("public class CombatTests {\n    [Test]\n    public void SlashHits() {}\n    [Test]\n    [Ignore(\"flaky\")]\n    public void NewIgnored() {}\n}\n"), 0o644))
	require.NoError(t, os.WriteFile(goTest, []byte("package pkg\nimport \"testing\"\nfunc TestHit(t *testing.T) {}\nfunc TestSkipNew(t *testing.T) {\n\tt.Skip(\"todo\")\n}\n"), 0o644))
	require.NoError(t, os.WriteFile(tsTest, []byte("import { it, describe } from 'vitest';\nit('renders', () => {});\nit.skip('appended skip', () => {});\ndescribe.only('focus', () => {});\n"), 0o644))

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

	// 1. Negative Proof: Deleting a pre-existing baseline test file -> HARD_BLOCK_BASELINE_TEST_MODIFIED.
	require.NoError(t, os.Remove(filepath.Join(dir, "tests", "existing_test.go")))
	res, err := RunAntimockGate(ctx, AntimockInput{
		WorktreePath: dir,
		BaseRevision: baseSHA,
		AllowedScope: "src/**",
	})
	require.NoError(t, err)
	require.False(t, res.Passed)
	require.NotEmpty(t, res.Violations)
	require.Equal(t, HardBlockCodeBaselineTestModified, res.Violations[0].Code)

	// 2. Negative Proof: Deleting TestTwo from baseline test file -> HARD_BLOCK_BASELINE_TEST_MODIFIED.
	require.NoError(t, os.WriteFile(filepath.Join(dir, "tests", "existing_test.go"), []byte("package tests\nimport \"testing\"\nfunc TestOne(t *testing.T) {}\n"), 0o644))
	res, err = RunAntimockGate(ctx, AntimockInput{
		WorktreePath: dir,
		BaseRevision: baseSHA,
		AllowedScope: "src/**, tests/**",
	})
	require.NoError(t, err)
	require.False(t, res.Passed)
	require.Equal(t, HardBlockCodeBaselineTestModified, res.Violations[0].Code)

	// 3. Negative Proof (Option 4.1-A): Modifying/renaming an existing line in a baseline test file -> HARD_BLOCK_BASELINE_TEST_MODIFIED!
	require.NoError(t, os.WriteFile(filepath.Join(dir, "tests", "existing_test.go"), []byte("package tests\nimport \"testing\"\nfunc TestOne(t *testing.T) {}\nfunc TestTwoRenamed(t *testing.T) {}\n"), 0o644))
	res, err = RunAntimockGate(ctx, AntimockInput{
		WorktreePath: dir,
		BaseRevision: baseSHA,
		AllowedScope: "src/**, tests/**",
	})
	require.NoError(t, err)
	require.False(t, res.Passed)
	require.Equal(t, HardBlockCodeBaselineTestModified, res.Violations[0].Code)

	// 4. Positive Regression Proof: Purely appending a brand-new valid test to a pre-existing baseline test file -> PASS!
	require.NoError(t, os.WriteFile(filepath.Join(dir, "tests", "existing_test.go"), []byte("package tests\nimport \"testing\"\nfunc TestOne(t *testing.T) {}\nfunc TestTwo(t *testing.T) {}\nfunc TestThreeAppended(t *testing.T) {}\n"), 0o644))
	res, err = RunAntimockGate(ctx, AntimockInput{
		WorktreePath: dir,
		BaseRevision: baseSHA,
		AllowedScope: "src/**, tests/**",
	})
	require.NoError(t, err)
	require.True(t, res.Passed, "pure append to baseline test must pass: %s", res.Summary)

	// 5. Positive Regression Proof: Authoring, refactoring, and deleting cases in a brand-new test file (untracked or staged A) -> PASS!
	newTestPath := filepath.Join(dir, "tests", "brand_new_test.go")
	require.NoError(t, os.WriteFile(newTestPath, []byte("package tests\nimport \"testing\"\nfunc TestDraftA(t *testing.T) {}\nfunc TestDraftB(t *testing.T) {}\n"), 0o644))
	runGit(t, dir, "add", "tests/brand_new_test.go")
	// Refactor brand-new test file (remove TestDraftB, rename TestDraftA) — still status A vs baseSHA!
	require.NoError(t, os.WriteFile(newTestPath, []byte("package tests\nimport \"testing\"\nfunc TestFinalClean(t *testing.T) {}\n"), 0o644))
	res, err = RunAntimockGate(ctx, AntimockInput{
		WorktreePath: dir,
		BaseRevision: baseSHA,
		AllowedScope: "src/**, tests/**",
	})
	require.NoError(t, err)
	require.True(t, res.Passed, "refactoring brand-new test file in current node must pass: %s", res.Summary)

	// 6. Negative Proof: Adding t.Skip inside the brand-new test file is STILL caught by Anti-Mock!
	require.NoError(t, os.WriteFile(newTestPath, []byte("package tests\nimport \"testing\"\nfunc TestFinalClean(t *testing.T) { t.Skip(\"cheat\") }\n"), 0o644))
	res, err = RunAntimockGate(ctx, AntimockInput{
		WorktreePath: dir,
		BaseRevision: baseSHA,
		AllowedScope: "src/**, tests/**",
	})
	require.NoError(t, err)
	require.False(t, res.Passed)
	require.Len(t, res.Violations, 1)
	require.Equal(t, AntimockCodeSkipOrFocusFlag, res.Violations[0].Code)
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

func TestWriteGuard_MergedMigrationsAndDestructiveSQL(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	runGit(t, dir, "init")
	runGit(t, dir, "config", "user.email", "writeguard@example.com")
	runGit(t, dir, "config", "user.name", "Write Guard Test")

	sqlMig := filepath.Join(dir, "backend", "internal", "storage", "sqlite", "migrations", "001_init.sql")
	csMig := filepath.Join(dir, "Server", "Data", "Migrations", "20261220_Init.cs")
	require.NoError(t, os.MkdirAll(filepath.Dir(sqlMig), 0o755))
	require.NoError(t, os.MkdirAll(filepath.Dir(csMig), 0o755))
	require.NoError(t, os.WriteFile(sqlMig, []byte("CREATE TABLE users (id TEXT PRIMARY KEY);\n"), 0o644))
	require.NoError(t, os.WriteFile(csMig, []byte("public partial class Init {}\n"), 0o644))
	runGit(t, dir, "add", ".")
	runGit(t, dir, "commit", "-m", "base")
	baseSHA := strings.TrimSpace(runGit(t, dir, "rev-parse", "HEAD"))

	// 1. Negative Proof: Modifying (even purely appending!) a pre-existing migration -> HARD_BLOCK_MERGED_MIGRATION_MODIFIED.
	require.NoError(t, os.WriteFile(sqlMig, []byte("CREATE TABLE users (id TEXT PRIMARY KEY);\nALTER TABLE users ADD COLUMN name TEXT;\n"), 0o644))
	res, err := RunAntimockGate(ctx, AntimockInput{WorktreePath: dir, BaseRevision: baseSHA})
	require.NoError(t, err)
	require.False(t, res.Passed)
	require.Equal(t, HardBlockCodeMergedMigrationModified, res.Violations[0].Code)

	// Restore sqlMig, test deleting pre-existing C# migration -> HARD_BLOCK_MERGED_MIGRATION_MODIFIED.
	require.NoError(t, os.WriteFile(sqlMig, []byte("CREATE TABLE users (id TEXT PRIMARY KEY);\n"), 0o644))
	require.NoError(t, os.Remove(csMig))
	res, err = RunAntimockGate(ctx, AntimockInput{WorktreePath: dir, BaseRevision: baseSHA})
	require.NoError(t, err)
	require.False(t, res.Passed)
	require.Equal(t, HardBlockCodeMergedMigrationModified, res.Violations[0].Code)

	// Restore csMig.
	require.NoError(t, os.WriteFile(csMig, []byte("public partial class Init {}\n"), 0o644))

	// 2. Negative Proof: Adding a brand-new migration containing DROP TABLE -> HARD_BLOCK_DESTRUCTIVE_SQL.
	newMig := filepath.Join(dir, "backend", "internal", "storage", "sqlite", "migrations", "002_bad.sql")
	require.NoError(t, os.WriteFile(newMig, []byte("CREATE TABLE items (id TEXT);\nDROP TABLE IF EXISTS users;\n"), 0o644))
	res, err = RunAntimockGate(ctx, AntimockInput{WorktreePath: dir, BaseRevision: baseSHA})
	require.NoError(t, err)
	require.False(t, res.Passed)
	require.Len(t, res.Violations, 1)
	require.Equal(t, HardBlockCodeDestructiveSQL, res.Violations[0].Code)

	// 3. Positive Regression Proof: Adding a clean new CREATE TABLE migration (with a SQL comment mentioning DROP TABLE) -> PASS!
	require.NoError(t, os.WriteFile(newMig, []byte("-- Never DROP TABLE in additive migrations\nCREATE TABLE items (id TEXT PRIMARY KEY, name TEXT NOT NULL);\n"), 0o644))
	res, err = RunAntimockGate(ctx, AntimockInput{WorktreePath: dir, BaseRevision: baseSHA})
	require.NoError(t, err)
	require.True(t, res.Passed, "clean new CREATE TABLE migration must pass: %s", res.Summary)
}

func TestWriteGuard_PackScopedAntiPriorLinters(t *testing.T) {
	ctx := context.Background()
	builtins, err := packs.LoadBuiltinPacks()
	require.NoError(t, err)
	packByID := make(map[string]packs.DomainPack, len(builtins))
	for _, p := range builtins {
		packByID[p.ID] = p
	}
	unityLinters := packByID[packs.PackIDUnity3DStudio].Verification.AntiPriorLinters
	goLinters := packByID[packs.PackIDGoDaemon].Verification.AntiPriorLinters

	dir := t.TempDir()
	runGit(t, dir, "init")
	runGit(t, dir, "config", "user.email", "antiprior@example.com")
	runGit(t, dir, "config", "user.name", "Anti-Prior Test")
	require.NoError(t, os.WriteFile(filepath.Join(dir, "README.md"), []byte("base\n"), 0o644))
	runGit(t, dir, "add", ".")
	runGit(t, dir, "commit", "-m", "base")
	baseSHA := strings.TrimSpace(runGit(t, dir, "rev-parse", "HEAD"))

	// 1. Negative Proof: Unity pack touching Assets/Scripts/Netcode/ -> HARD_BLOCK_ANTI_PRIOR_LINTER.
	legacyNetcodeFile := filepath.Join(dir, "Assets", "Scripts", "Netcode", "ClientSync.cs")
	require.NoError(t, os.MkdirAll(filepath.Dir(legacyNetcodeFile), 0o755))
	require.NoError(t, os.WriteFile(legacyNetcodeFile, []byte("public class ClientSync {}\n"), 0o644))

	res, err := RunAntimockGate(ctx, AntimockInput{
		WorktreePath:     dir,
		BaseRevision:     baseSHA,
		AntiPriorLinters: unityLinters,
	})
	require.NoError(t, err)
	require.False(t, res.Passed)
	require.NotEmpty(t, res.Violations)
	require.Equal(t, HardBlockCodeAntiPriorLinter, res.Violations[0].Code)

	// 2. Positive Regression Proof: go-daemon pack does NOT trigger Unity's netcode rule!
	res, err = RunAntimockGate(ctx, AntimockInput{
		WorktreePath:     dir,
		BaseRevision:     baseSHA,
		AntiPriorLinters: goLinters,
	})
	require.NoError(t, err)
	require.True(t, res.Passed, "go-daemon pack must not trigger Unity netcode linter: %s", res.Summary)

	// 3. Negative Proof: Unity pack referencing Assets/Scripts/Netcode/ inside a .md or .cs file -> HARD_BLOCK_ANTI_PRIOR_LINTER.
	require.NoError(t, os.Remove(legacyNetcodeFile))
	networkingFile := filepath.Join(dir, "Assets", "Scripts", "Networking", "ClientSync.cs")
	require.NoError(t, os.MkdirAll(filepath.Dir(networkingFile), 0o755))
	require.NoError(t, os.WriteFile(networkingFile, []byte("public class ClientSync { public const string Dir = \"Assets/Scripts/Netcode/ClientSync.cs\"; }\n"), 0o644))
	res, err = RunAntimockGate(ctx, AntimockInput{
		WorktreePath:     dir,
		BaseRevision:     baseSHA,
		AntiPriorLinters: unityLinters,
	})
	require.NoError(t, err)
	require.False(t, res.Passed)
	require.Equal(t, HardBlockCodeAntiPriorLinter, res.Violations[0].Code)

	// 4. Positive Regression Proof: Clean Assets/Scripts/Networking/ file -> PASS!
	require.NoError(t, os.WriteFile(networkingFile, []byte("public class ClientSync { public const string Dir = \"Assets/Scripts/Networking/ClientSync.cs\"; }\n"), 0o644))
	res, err = RunAntimockGate(ctx, AntimockInput{
		WorktreePath:     dir,
		BaseRevision:     baseSHA,
		AntiPriorLinters: unityLinters,
	})
	require.NoError(t, err)
	require.True(t, res.Passed, "Assets/Scripts/Networking/ must pass Unity anti-prior linters: %s", res.Summary)

	// 5. Negative Proof: Adding '&&' in a .ps1 file -> HARD_BLOCK_ANTI_PRIOR_LINTER (on both go-daemon and unity packs).
	psFile := filepath.Join(dir, "scripts", "build.ps1")
	require.NoError(t, os.MkdirAll(filepath.Dir(psFile), 0o755))
	require.NoError(t, os.WriteFile(psFile, []byte("go build ./... && go test ./...\n"), 0o644))
	res, err = RunAntimockGate(ctx, AntimockInput{
		WorktreePath:     dir,
		BaseRevision:     baseSHA,
		AntiPriorLinters: goLinters,
	})
	require.NoError(t, err)
	require.False(t, res.Passed)
	require.Len(t, res.Violations, 1)
	require.Equal(t, HardBlockCodeAntiPriorLinter, res.Violations[0].Code)
	require.Equal(t, "scripts/build.ps1", res.Violations[0].File)

	// 6. Positive Regression Proof: PowerShell 5.1 using ';' + '$LASTEXITCODE' (with comment mentioning &&) AND '&&' in .go and .ts files -> PASS!
	require.NoError(t, os.WriteFile(psFile, []byte("# PowerShell 5.1 avoids && chaining\ngo build ./...; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }\n"), 0o644))
	goFile := filepath.Join(dir, "backend", "logic.go")
	tsFile := filepath.Join(dir, "frontend", "logic.ts")
	require.NoError(t, os.MkdirAll(filepath.Dir(goFile), 0o755))
	require.NoError(t, os.MkdirAll(filepath.Dir(tsFile), 0o755))
	require.NoError(t, os.WriteFile(goFile, []byte("package backend\nfunc Both(a, b bool) bool { return a && b }\n"), 0o644))
	require.NoError(t, os.WriteFile(tsFile, []byte("export const both = (a: boolean, b: boolean) => a && b;\n"), 0o644))
	res, err = RunAntimockGate(ctx, AntimockInput{
		WorktreePath:     dir,
		BaseRevision:     baseSHA,
		AntiPriorLinters: goLinters,
	})
	require.NoError(t, err)
	require.True(t, res.Passed, "&& in .go/.ts and clean .ps1 must pass: %s", res.Summary)
}

func writeGuardFixture(t *testing.T, file, contents string) AntimockInput {
	t.Helper()
	dir := t.TempDir()
	runGit(t, dir, "init", "-b", "dev")
	require.NoError(t, os.WriteFile(filepath.Join(dir, file), []byte(contents), 0o644))
	runGit(t, dir, "add", "--", file)
	return AntimockInput{WorktreePath: dir, BaseRevision: strings.TrimSpace(runGit(t, dir, "write-tree"))}
}

func checkWriteGuard(t *testing.T, in AntimockInput, file, wantCode string) {
	t.Helper()
	res, err := RunAntimockGate(context.Background(), in)
	require.NoError(t, err)
	if wantCode == "" {
		require.True(t, res.Passed, res.Summary)
		return
	}
	require.False(t, res.Passed, "expected %s for %s", wantCode, file)
	require.Len(t, res.Violations, 1)
	require.Equal(t, wantCode, res.Violations[0].Code)
	require.Equal(t, file, res.Violations[0].File)
}

func TestWriteGuard_ExplicitPackPaths(t *testing.T) {
	pack, err := packs.ResolvePack("", packs.PackIDUnity3DStudio)
	require.NoError(t, err)
	for _, tc := range []struct {
		name, file, body string
		ignore, sidecar  []string
	}{
		{"sidecar", "build.ps1", "go build && go test", nil, []string{".ps1"}},
		{"ignored_tracked", "build.ps1", "go build && go test", []string{"**/*.ps1"}, nil},
		{"ignored_untracked", "extra.ps1", "go build && go test", []string{"*.ps1"}, nil},
		{"forbidden_path", "Assets/Scripts/Netcode/Legacy.meta", "guid: legacy", []string{"Assets/**"}, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			in := writeGuardFixture(t, "build.ps1", "go version\n")
			in.AntiPriorLinters = pack.Verification.AntiPriorLinters
			in.IgnoreGlobs, in.AutoPairSidecarExts = tc.ignore, tc.sidecar
			path := filepath.Join(in.WorktreePath, filepath.FromSlash(tc.file))
			require.NoError(t, os.MkdirAll(filepath.Dir(path), 0o755))
			require.NoError(t, os.WriteFile(path, []byte(tc.body), 0o644))
			checkWriteGuard(t, in, tc.file, HardBlockCodeAntiPriorLinter)
			require.NoError(t, os.Remove(path))
			require.NoError(t, os.WriteFile(filepath.Join(in.WorktreePath, "build.ps1"), []byte("go test\n"), 0o644))
			checkWriteGuard(t, in, "", "")
		})
	}
}

func TestWriteGuard_UnicodeBaseline(t *testing.T) {
	const file = "café_test.go"
	const original = "package cafe\nconst want = 42\n"
	in := writeGuardFixture(t, file, original)
	runGit(t, in.WorktreePath, "config", "core.quotepath", "true")
	for _, tc := range []struct{ name, body, code string }{
		{"replace", "package cafe\nconst want = 0\n", HardBlockCodeBaselineTestModified},
		{"append", original + "const extra = 1\n", ""},
		{"binary_without_hunks", "package cafe\n\x00", HardBlockCodeBaselineTestModified},
	} {
		t.Run(tc.name, func(t *testing.T) {
			require.NoError(t, os.WriteFile(filepath.Join(in.WorktreePath, file), []byte(tc.body), 0o644))
			checkWriteGuard(t, in, file, tc.code)
		})
	}
	t.Run("mode_only", func(t *testing.T) {
		require.NoError(t, os.WriteFile(filepath.Join(in.WorktreePath, file), []byte(original), 0o644))
		runGit(t, in.WorktreePath, "update-index", "--chmod=+x", "--", file)
		in.TargetTreeSHA = strings.TrimSpace(runGit(t, in.WorktreePath, "write-tree"))
		require.NotEqual(t, in.BaseRevision, in.TargetTreeSHA)
		require.Equal(t, runGit(t, in.WorktreePath, "rev-parse", in.BaseRevision+":"+file),
			runGit(t, in.WorktreePath, "rev-parse", in.TargetTreeSHA+":"+file))
		checkWriteGuard(t, in, "", "")
	})
}

func TestRunAntimockGate_UntrackedTestRead(t *testing.T) {
	in := writeGuardFixture(t, "main.go", "package main\n")
	const file = "new_test.go"
	for _, tc := range []struct{ name, body, code string }{
		{"oversized", strings.Repeat("x", 2*1024*1024+1), "ANTIMOCK_UNSCANNABLE_TEST"},
		{"binary", "package main\n\x00", "ANTIMOCK_UNSCANNABLE_TEST"},
		{"readable", "package main\n", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			require.NoError(t, os.WriteFile(filepath.Join(in.WorktreePath, file), []byte(tc.body), 0o644))
			checkWriteGuard(t, in, file, tc.code)
		})
	}
}

func TestWriteGuard_UnityJSON(t *testing.T) {
	pack, err := packs.ResolvePack("", packs.PackIDUnity3DStudio)
	require.NoError(t, err)
	const file = "paths.json"
	in := writeGuardFixture(t, file, "{}\n")
	in.AntiPriorLinters = pack.Verification.AntiPriorLinters
	path := filepath.Join(in.WorktreePath, file)
	require.NoError(t, os.WriteFile(path, []byte(`{"source":"Assets/Scripts/Netcode/Sync.cs"}`), 0o644))
	checkWriteGuard(t, in, file, HardBlockCodeAntiPriorLinter)
	require.NoError(t, os.WriteFile(path, []byte(`{"source":"Assets/Scripts/Networking/Sync.cs"}`), 0o644))
	checkWriteGuard(t, in, "", "")
}

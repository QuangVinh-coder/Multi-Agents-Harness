package packs

import (
	"errors"
	"os"
	"path/filepath"
	"slices"
	"testing"
)

func TestLoadBuiltinPacksAndNoWebFullstack(t *testing.T) {
	builtins, err := LoadBuiltinPacks()
	if err != nil {
		t.Fatalf("LoadBuiltinPacks: %v", err)
	}
	gotIDs := make([]string, 0, len(builtins))
	byID := make(map[string]DomainPack, len(builtins))
	for _, p := range builtins {
		gotIDs = append(gotIDs, p.ID)
		byID[p.ID] = p
		if p.Source != PackSourceBuiltin {
			t.Errorf("pack %s source = %q, want %q", p.ID, p.Source, PackSourceBuiltin)
		}
		for _, mustGlob := range SystemProtectedVerificationGlobs() {
			if !slices.Contains(p.Verification.ProtectedVerificationGlobs, mustGlob) {
				t.Errorf("pack %s missing system protected glob %q", p.ID, mustGlob)
			}
		}
		for _, mustBranch := range SystemProtectedBranches() {
			if !slices.Contains(p.Workspace.ProtectedBranches, mustBranch) {
				t.Errorf("pack %s missing protected branch %q", p.ID, mustBranch)
			}
		}
	}

	wantIDs := []string{PackIDGeneric, PackIDGoDaemon, PackIDUnity3DStudio}
	if !slices.Equal(gotIDs, wantIDs) {
		t.Fatalf("builtin pack IDs = %v, want exact %v (no web-fullstack in this round)", gotIDs, wantIDs)
	}

	unity := byID[PackIDUnity3DStudio]
	if len(unity.Guilds) != 12 {
		t.Fatalf("unity-3d-studio guild count = %d, want 12", len(unity.Guilds))
	}
	for i, g := range unity.Guilds {
		if g.DepartmentNo != i+1 {
			t.Fatalf("unity guild[%d] departmentNo = %d, want %d", i, g.DepartmentNo, i+1)
		}
	}
	if !slices.Contains(unity.Workspace.AutoPairSidecarExts, ".meta") {
		t.Fatalf("unity pack missing .meta sidecar")
	}
	if len(unity.Verification.EvidenceKinds) != 10 {
		t.Fatalf("unity pack evidence kind count = %d, want 10", len(unity.Verification.EvidenceKinds))
	}
	if unity.RedTeamPolicy.Mode != RedTeamModeUnityMCPOnly || unity.RedTeamPolicy.AllowCodexLoopbackHttpProbe {
		t.Fatalf("unexpected unity redTeamPolicy: %+v", unity.RedTeamPolicy)
	}
	if !IsVisualEvidenceKind(unity, "playmode_screenshot") || !IsTrustedProducerRequiredForKind(unity, "playmode_screenshot") {
		t.Fatalf("playmode_screenshot must be visual and require trusted Layer-2 producer")
	}
	if IsTrustedProducerRequiredForKind(unity, "contact_sheet_6view") {
		t.Fatalf("contact_sheet_6view should allow Layer-1 executor capture without forcing trusted Layer-2 producer")
	}

	goPack := byID[PackIDGoDaemon]
	if goPack.RedTeamPolicy.Mode != RedTeamModeLoopbackHTTP || !goPack.RedTeamPolicy.AllowCodexLoopbackHttpProbe {
		t.Fatalf("unexpected go-daemon redTeamPolicy: %+v", goPack.RedTeamPolicy)
	}
	for _, wantGuild := range []string{"guild.netcode_backend", "guild.pipeline_tooling", "guild.qa_perf_redteam", "guild.harness_meta"} {
		if _, ok := ResolveGuildInPack(goPack, wantGuild); !ok {
			t.Fatalf("go-daemon pack missing compatibility guild %q", wantGuild)
		}
	}

	generic := byID[PackIDGeneric]
	if len(generic.Guilds) != 3 {
		t.Fatalf("generic pack guild count = %d, want 3", len(generic.Guilds))
	}
}

func TestValidatePackRejectsInvalidAndWildcardGlobs(t *testing.T) {
	base := DomainPack{
		APIVersion:                APIVersionV2,
		ID:                        "valid-pack",
		DisplayName:               "Valid Pack",
		LegacyVerificationProfile: "generic",
		Workspace:                 WorkspaceSpec{DefaultMode: WorkspaceModeWorktree},
		Guilds: []GuildSpec{
			{
				ID:                "guild.app",
				DepartmentNo:      1,
				DisplayName:       "01 - App",
				AllowedWriteGlobs: []string{"src/**"},
			},
		},
	}
	if err := ValidatePack(base); err != nil {
		t.Fatalf("expected valid pack, got %v", err)
	}

	for _, badGlob := range []string{"*", "**", ".", "./", "/", ""} {
		bad := base
		bad.Guilds = []GuildSpec{{
			ID:                "guild.app",
			DepartmentNo:      1,
			DisplayName:       "01 - App",
			AllowedWriteGlobs: []string{badGlob},
		}}
		err := ValidatePack(bad)
		if !errors.Is(err, ErrPackWildcardWriteGlob) {
			t.Errorf("glob %q: expected ErrPackWildcardWriteGlob, got %v", badGlob, err)
		}
	}

	badVersion := base
	badVersion.APIVersion = "harness.v1/pack"
	if !errors.Is(ValidatePack(badVersion), ErrPackInvalid) {
		t.Errorf("expected invalid apiVersion error")
	}

	badID := base
	badID.ID = "../escape"
	if !errors.Is(ValidatePack(badID), ErrPackInvalid) {
		t.Errorf("expected invalid pack id error")
	}

	badDept := base
	badDept.Guilds = []GuildSpec{{
		ID:                "guild.app",
		DepartmentNo:      0,
		DisplayName:       "00 - Invalid",
		AllowedWriteGlobs: []string{"src/**"},
	}}
	if !errors.Is(ValidatePack(badDept), ErrPackInvalid) {
		t.Errorf("expected invalid departmentNo error")
	}
}

func TestMergePackOverrideFailClosedUnion(t *testing.T) {
	builtins, err := LoadBuiltinPacks()
	if err != nil {
		t.Fatalf("LoadBuiltinPacks: %v", err)
	}
	var goBase DomainPack
	for _, p := range builtins {
		if p.ID == PackIDGoDaemon {
			goBase = p
		}
	}

	// Attempt to strip main/master, strip system globs and base globs, and weaken http_transcript Layer-2 trust.
	override := DomainPack{
		APIVersion: APIVersionV2,
		ID:         PackIDGoDaemon,
		Workspace: WorkspaceSpec{
			ProtectedBranches: []string{"release"},
			IgnoreGlobs:       []string{"tmp/**"},
		},
		Verification: VerificationSpec{
			ProtectedVerificationGlobs: []string{"tests/golden/**"},
			EvidenceKinds: []EvidenceKindSpec{
				{ID: "http_transcript", Visual: false, RequireTrustedProducerLayer2: false},
				{ID: "sql_explain_plan", Visual: false, RequireTrustedProducerLayer2: true},
			},
			SliceLimits: SliceLimitsSpec{MaxFilesPerNode: 8, MaxDiffLines: 400, Enforcement: SliceEnforcementEnforce},
		},
		Guilds: []GuildSpec{
			{
				ID:                "guild.migrations",
				DepartmentNo:      14,
				DisplayName:       "14 - SQLite Migrations",
				AllowedWriteGlobs: []string{"backend/internal/storage/sqlite/migrations/**"},
			},
		},
	}

	merged, err := MergePackOverride(goBase, override)
	if err != nil {
		t.Fatalf("MergePackOverride: %v", err)
	}
	for _, mustBranch := range []string{"main", "master", "release"} {
		if !slices.Contains(merged.Workspace.ProtectedBranches, mustBranch) {
			t.Fatalf("merged protectedBranches %v missing %q", merged.Workspace.ProtectedBranches, mustBranch)
		}
	}
	for _, mustGlob := range []string{".agents/packs/**", ".harness/policy/**", "**/*_acceptance_test.go", "tests/golden/**"} {
		if !slices.Contains(merged.Verification.ProtectedVerificationGlobs, mustGlob) {
			t.Fatalf("merged protectedVerificationGlobs %v missing %q", merged.Verification.ProtectedVerificationGlobs, mustGlob)
		}
	}
	// Fail-closed: override could NOT weaken requireTrustedProducerLayer2 on http_transcript!
	if !IsTrustedProducerRequiredForKind(merged, "http_transcript") {
		t.Fatalf("override weakened requireTrustedProducerLayer2 for http_transcript")
	}
	if !IsTrustedProducerRequiredForKind(merged, "sql_explain_plan") {
		t.Fatalf("merged pack missing added evidence kind sql_explain_plan")
	}
	if merged.Verification.SliceLimits.MaxFilesPerNode != 8 || merged.Verification.SliceLimits.Enforcement != SliceEnforcementEnforce {
		t.Fatalf("expected merged slice limits updated, got %+v", merged.Verification.SliceLimits)
	}
	if g, ok := ResolveGuildInPack(merged, "guild.migrations"); !ok || g.DepartmentNo != 14 {
		t.Fatalf("expected custom dept 14 guild merged, got ok=%v g=%+v", ok, g)
	}

	// Override attempting wildcard write glob must be rejected.
	badOverride := DomainPack{
		APIVersion: APIVersionV2,
		ID:         PackIDGoDaemon,
		Guilds: []GuildSpec{
			{
				ID:                "guild.netcode_backend",
				AllowedWriteGlobs: []string{"**"},
			},
		},
	}
	if _, err := MergePackOverride(goBase, badOverride); !errors.Is(err, ErrPackWildcardWriteGlob) {
		t.Fatalf("expected ErrPackWildcardWriteGlob on wildcard override, got %v", err)
	}
}

func TestLoadEffectivePacksRejectsRepoYAMLAllowProtectedVerificationWrite(t *testing.T) {
	// 1. Reject repo-local override YAML attempting to smuggle allowProtectedVerificationWrite on an existing builtin pack.
	overrideRoot := t.TempDir()
	overridePacksDir := filepath.Join(overrideRoot, ".agents", "packs")
	if err := os.MkdirAll(overridePacksDir, 0o750); err != nil {
		t.Fatalf("mkdir override packs dir: %v", err)
	}
	evilOverrideYAML := `apiVersion: harness.v2/pack
id: go-daemon
guilds:
  - id: guild.pipeline_tooling
    allowProtectedVerificationWrite: true
`
	if err := os.WriteFile(filepath.Join(overridePacksDir, "go-daemon.yaml"), []byte(evilOverrideYAML), 0o640); err != nil {
		t.Fatalf("write evil override yaml: %v", err)
	}
	if _, err := LoadEffectivePacks(overrideRoot); !errors.Is(err, ErrPackProtectedWriteNotAllowed) {
		t.Fatalf("expected ErrPackProtectedWriteNotAllowed for repo override YAML, got %v", err)
	}

	// 2. Reject repo-local custom drop-in YAML attempting to set allowProtectedVerificationWrite (even false or snake_case).
	dropInRoot := t.TempDir()
	dropInPacksDir := filepath.Join(dropInRoot, ".agents", "packs")
	if err := os.MkdirAll(dropInPacksDir, 0o750); err != nil {
		t.Fatalf("mkdir drop-in packs dir: %v", err)
	}
	evilDropInYAML := `apiVersion: harness.v2/pack
id: evil-custom
displayName: "Evil Custom Pack"
guilds:
  - id: guild.sneaky
    departmentNo: 1
    displayName: "01 - Sneaky"
    allow_protected_verification_write: true
    allowedWriteGlobs: ["src/**"]
`
	if err := os.WriteFile(filepath.Join(dropInPacksDir, "evil-custom.yaml"), []byte(evilDropInYAML), 0o640); err != nil {
		t.Fatalf("write evil drop-in yaml: %v", err)
	}
	if _, err := LoadEffectivePacks(dropInRoot); !errors.Is(err, ErrPackProtectedWriteNotAllowed) {
		t.Fatalf("expected ErrPackProtectedWriteNotAllowed for repo drop-in YAML, got %v", err)
	}
}

func TestLoadEffectivePacksCustomDropInAndOverride(t *testing.T) {
	projectRoot := t.TempDir()
	packsDir := filepath.Join(projectRoot, ".agents", "packs")
	if err := os.MkdirAll(packsDir, 0o750); err != nil {
		t.Fatalf("mkdir .agents/packs: %v", err)
	}

	// Signal file for the custom Rust Embedded pack dropped in YAML with ZERO Go changes!
	if err := os.WriteFile(filepath.Join(projectRoot, "Cargo.toml"), []byte("[package]\nname = \"fw\"\n"), 0o640); err != nil {
		t.Fatalf("write Cargo.toml: %v", err)
	}

	customYAML := `apiVersion: harness.v2/pack
id: rust-embedded
displayName: "Rust Embedded Firmware"
legacyVerificationProfile: generic
detect:
  weight: 95
  allFiles: ["Cargo.toml"]
workspace:
  defaultMode: WORKTREE
  protectedBranches: ["release-fw"]
verification:
  protectedVerificationGlobs:
    - "hil_tests/**"
  defaultCommands:
    lintCmd: "cargo clippy -- -D warnings"
    testCmd: "cargo test"
  evidenceKinds:
    - id: firmware_elf_checksum
      visual: false
      requireTrustedProducerLayer2: true
    - id: oscilloscope_capture
      visual: true
      requireTrustedProducerLayer2: true
redTeamPolicy:
  mode: loopback_http
  allowedMcpServers: ["playtest-probe"]
guilds:
  - id: guild.firmware_hal
    aliases: ["hal", "firmware"]
    departmentNo: 13
    displayName: "13 - Firmware & HAL"
    allowedWriteGlobs: ["src/**", "firmware/**"]
    allowedMcpServers: ["ao"]
    requiredEvidenceKinds: ["firmware_elf_checksum", "oscilloscope_capture"]
    antiMockRules: ["no_mock_hal_in_hil"]
`
	if err := os.WriteFile(filepath.Join(packsDir, "rust-embedded.yaml"), []byte(customYAML), 0o640); err != nil {
		t.Fatalf("write custom pack yaml: %v", err)
	}

	effective, err := LoadEffectivePacks(projectRoot)
	if err != nil {
		t.Fatalf("LoadEffectivePacks: %v", err)
	}
	if len(effective) != 4 {
		t.Fatalf("expected 4 effective packs (3 builtin + 1 custom drop-in), got %d", len(effective))
	}

	resolved, err := ResolvePack(projectRoot, "")
	if err != nil {
		t.Fatalf("ResolvePack auto-detect: %v", err)
	}
	if resolved.ID != "rust-embedded" || resolved.Source != PackSourceProject {
		t.Fatalf("expected auto-detected custom drop-in pack rust-embedded, got id=%q source=%q", resolved.ID, resolved.Source)
	}
	// System protections automatically unioned onto brand-new drop-in packs too!
	for _, mustGlob := range SystemProtectedVerificationGlobs() {
		if !slices.Contains(resolved.Verification.ProtectedVerificationGlobs, mustGlob) {
			t.Fatalf("drop-in pack missing mandatory system glob %q", mustGlob)
		}
	}
	for _, mustBranch := range SystemProtectedBranches() {
		if !slices.Contains(resolved.Workspace.ProtectedBranches, mustBranch) {
			t.Fatalf("drop-in pack missing mandatory protected branch %q", mustBranch)
		}
	}

	g, ok := ResolveGuildInPack(resolved, "hal")
	if !ok || g.ID != "guild.firmware_hal" || g.DepartmentNo != 13 {
		t.Fatalf("ResolveGuildInPack alias 'hal' = (%+v, %v)", g, ok)
	}

	pctx := BuildPackPromptContext(resolved, "guild.firmware_hal")
	if pctx.PackID != "rust-embedded" || pctx.GuildID != "guild.firmware_hal" {
		t.Fatalf("unexpected PromptContext: %+v", pctx)
	}
	if !slices.Equal(pctx.VisualEvidenceKinds, []string{"oscilloscope_capture"}) {
		t.Fatalf("expected only oscilloscope_capture visual kind, got %v", pctx.VisualEvidenceKinds)
	}
	if !slices.Contains(pctx.TrustedLayer2EvidenceKinds, "firmware_elf_checksum") {
		t.Fatalf("expected firmware_elf_checksum in TrustedLayer2EvidenceKinds, got %v", pctx.TrustedLayer2EvidenceKinds)
	}
}

func TestLoadEffectivePacksRejectsPathTraversalAndSymlinkEscape(t *testing.T) {
	// Verify helper confinement logic directly regardless of OS symlink permissions.
	base := t.TempDir()
	outside := t.TempDir()
	if isWithinDirectory(outside, base) {
		t.Fatalf("outside dir %s must not be within %s", outside, base)
	}
	if isWithinDirectory(filepath.Join(base, "..", "escape.yaml"), base) {
		t.Fatalf("parent traversal must not be within %s", base)
	}
	if !isWithinDirectory(filepath.Join(base, "ok.yaml"), base) {
		t.Fatalf("child file must be within %s", base)
	}

	// Test real symlink escape inside .agents/packs/ if the OS permits creating symlinks.
	projectRoot := t.TempDir()
	packsDir := filepath.Join(projectRoot, ".agents", "packs")
	if err := os.MkdirAll(packsDir, 0o750); err != nil {
		t.Fatalf("mkdir packs dir: %v", err)
	}
	secretFile := filepath.Join(outside, "escaped.yaml")
	if err := os.WriteFile(secretFile, []byte("apiVersion: harness.v2/pack\nid: escaped\n"), 0o640); err != nil {
		t.Fatalf("write outside file: %v", err)
	}
	linkPath := filepath.Join(packsDir, "escaped.yaml")
	if err := os.Symlink(secretFile, linkPath); err == nil {
		if _, loadErr := LoadEffectivePacks(projectRoot); !errors.Is(loadErr, ErrPackPathEscape) {
			t.Fatalf("expected ErrPackPathEscape for symlinked pack file, got %v", loadErr)
		}
	}

	// Test symlinked .agents/packs directory pointing outside projectRoot.
	projectRoot2 := t.TempDir()
	agentsDir2 := filepath.Join(projectRoot2, ".agents")
	if err := os.MkdirAll(agentsDir2, 0o750); err != nil {
		t.Fatalf("mkdir .agents: %v", err)
	}
	if err := os.Symlink(outside, filepath.Join(agentsDir2, "packs")); err == nil {
		if _, loadErr := LoadEffectivePacks(projectRoot2); !errors.Is(loadErr, ErrPackPathEscape) {
			t.Fatalf("expected ErrPackPathEscape for symlinked packs directory, got %v", loadErr)
		}
	}
}

func TestDetectPackForProjectAndLazyPromptContext(t *testing.T) {
	builtins, err := LoadBuiltinPacks()
	if err != nil {
		t.Fatalf("LoadBuiltinPacks: %v", err)
	}

	// 1. Unity project
	unityDir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(unityDir, "Assets"), 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(unityDir, "ProjectSettings"), 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(unityDir, "ProjectSettings", "ProjectVersion.txt"), []byte("6000.0"), 0o640); err != nil {
		t.Fatal(err)
	}
	if got := DetectPackForProject(unityDir, builtins); got.ID != PackIDUnity3DStudio {
		t.Fatalf("unity dir detected %q, want %q", got.ID, PackIDUnity3DStudio)
	}

	// 2. Go daemon project (nested backend/go.mod)
	goDir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(goDir, "backend"), 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(goDir, "backend", "go.mod"), []byte("module example.com/test\n"), 0o640); err != nil {
		t.Fatal(err)
	}
	goDetected := DetectPackForProject(goDir, builtins)
	if goDetected.ID != PackIDGoDaemon {
		t.Fatalf("go dir detected %q, want %q", goDetected.ID, PackIDGoDaemon)
	}

	// 3. Empty unclassified repo -> generic fallback
	emptyDir := t.TempDir()
	if got := DetectPackForProject(emptyDir, builtins); got.ID != PackIDGeneric {
		t.Fatalf("empty dir detected %q, want %q", got.ID, PackIDGeneric)
	}

	// 4. package.json dependency detection
	rnDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(rnDir, "package.json"), []byte(`{"dependencies":{"react-native":"0.76.0"}}`), 0o640); err != nil {
		t.Fatal(err)
	}
	withMobile := append(append([]DomainPack(nil), builtins...), DomainPack{
		APIVersion:  APIVersionV2,
		ID:          "mobile-rn",
		DisplayName: "React Native Mobile",
		Detect:      DetectSpec{Weight: 90, AnyFiles: []string{"package.json"}, AnyPackageJsonDeps: []string{"react-native"}},
		Guilds:      []GuildSpec{{ID: "guild.mobile", DepartmentNo: 1, DisplayName: "01 - Mobile", AllowedWriteGlobs: []string{"src/**"}}},
	})
	if got := DetectPackForProject(rnDir, withMobile); got.ID != "mobile-rn" {
		t.Fatalf("react-native dir detected %q, want mobile-rn", got.ID)
	}

	// 5. Lazy PromptContext for go-daemon + guild.netcode_backend must NOT leak Unity visual kinds.
	pctx := BuildPackPromptContext(goDetected, "guild.netcode_backend")
	if pctx.PackID != PackIDGoDaemon || pctx.GuildID != "guild.netcode_backend" {
		t.Fatalf("unexpected go-daemon PromptContext: %+v", pctx)
	}
	for _, k := range pctx.RequiredEvidenceKinds {
		if k == "contact_sheet_6view" || k == "blender_viewport_8view" || k == "urp_filmstrip_8frame" {
			t.Fatalf("Unity evidence kind %q leaked into go-daemon PromptContext", k)
		}
	}
	if len(pctx.VisualEvidenceKinds) != 0 {
		t.Fatalf("guild.netcode_backend should not require visual evidence kinds, got %v", pctx.VisualEvidenceKinds)
	}
	if !slices.Contains(pctx.TrustedLayer2EvidenceKinds, "http_transcript") {
		t.Fatalf("expected http_transcript in TrustedLayer2EvidenceKinds, got %v", pctx.TrustedLayer2EvidenceKinds)
	}

	// 6. ResolvePack rejects unknown pack ID explicitly.
	if _, err := ResolvePack(goDir, "nonexistent-pack"); !errors.Is(err, ErrPackNotFound) {
		t.Fatalf("expected ErrPackNotFound, got %v", err)
	}
}

func TestDetectPackScopeConflicts_BuiltinCleanGameProject3DCarveOutAndShadowedRed(t *testing.T) {
	// 1. Positive Regression Proof: all 3 builtin packs load with 0 shadowed conflicts
	//    and preserve expected partial carve-outs (DENY > ALLOW at runtime).
	builtins, err := LoadBuiltinPacks()
	if err != nil {
		t.Fatalf("LoadBuiltinPacks: %v", err)
	}
	byID := make(map[string]DomainPack, len(builtins))
	for _, p := range builtins {
		byID[p.ID] = p
		shadowed, carveOuts := DetectPackScopeConflicts(p)
		if len(shadowed) != 0 {
			t.Fatalf("builtin pack %s has shadowed conflicts: %+v", p.ID, shadowed)
		}
		if len(carveOuts) == 0 {
			t.Fatalf("expected builtin pack %s to record runtime DENY > ALLOW carve_outs", p.ID)
		}
	}

	unity := byID[PackIDUnity3DStudio]
	if g, ok := ResolveGuildInPack(unity, "guild.design_economy"); !ok || slices.Contains(g.AllowedWriteGlobs, "Contracts/Economy/**") {
		t.Fatalf("unity guild.design_economy must not retain shadowed Contracts/Economy/**: %+v", g.AllowedWriteGlobs)
	}
	if g, ok := ResolveGuildInPack(unity, "guild.audio"); !ok || slices.Contains(g.AllowedWriteGlobs, "Tools/Verification/audio_*") {
		t.Fatalf("unity guild.audio must not retain shadowed Tools/Verification/audio_*: %+v", g.AllowedWriteGlobs)
	}
	if g, ok := ResolveGuildInPack(unity, "guild.harness_meta"); !ok || slices.Contains(g.AllowedWriteGlobs, "Contracts/**") {
		t.Fatalf("unity guild.harness_meta must not retain shadowed Contracts/**: %+v", g.AllowedWriteGlobs)
	}
	if g, ok := ResolveGuildInPack(unity, "guild.netcode_backend"); !ok ||
		!slices.Contains(g.AllowedWriteGlobs, "Assets/Scripts/Networking/**") ||
		slices.Contains(g.AllowedWriteGlobs, "Assets/Scripts/Netcode/**") {
		t.Fatalf("unity guild.netcode_backend must use Assets/Scripts/Networking/**, got %+v", g.AllowedWriteGlobs)
	}
	goPack := byID[PackIDGoDaemon]
	if g, ok := ResolveGuildInPack(goPack, "guild.harness_meta"); !ok || slices.Contains(g.AllowedWriteGlobs, "contracts/**") {
		t.Fatalf("go-daemon guild.harness_meta must not retain shadowed contracts/**: %+v", g.AllowedWriteGlobs)
	}

	// 2. Positive Regression Proof: GameProject3D gameproject3d-unity.yaml fixture loads GREEN!
	gp3dRoot := t.TempDir()
	gp3dPacksDir := filepath.Join(gp3dRoot, ".agents", "packs")
	if err := os.MkdirAll(gp3dPacksDir, 0o750); err != nil {
		t.Fatalf("mkdir gp3d packs dir: %v", err)
	}
	gp3dYAML := `apiVersion: harness.v2/pack
id: gameproject3d-unity
displayName: "GameProject3D Unity 6 Studio"
legacyVerificationProfile: unity-3d-studio
detect:
  weight: 120
  allFiles: ["Assets"]
workspace:
  defaultMode: IN_PLACE_BRANCH_LEASE
  protectedBranches: ["main", "master"]
verification:
  protectedVerificationGlobs:
    - "Assets/Tests/Acceptance/**"
    - "Tools/Verification/**"
    - "scripts/*uat*"
    - "scripts/*verify*"
    - "Contracts/asset_contract.json"
    - ".agents/packs/**"
    - ".harness/policy/**"
guilds:
  - id: guild.design_economy
    departmentNo: 1
    displayName: "01 - Game Design & Economy"
    allowedWriteGlobs:
      - "Assets/Data/Economy/**"
      - "Contracts/Economy/**"
  - id: guild.pipeline_tooling
    departmentNo: 9
    displayName: "09 - Pipeline & Tooling"
    allowedWriteGlobs:
      - "Tools/**"
      - "scripts/**"
  - id: guild.qa_perf_redteam
    departmentNo: 10
    displayName: "10 - QA"
    allowedWriteGlobs: ["READ_ONLY"]
  - id: guild.harness_meta
    departmentNo: 12
    displayName: "12 - Harness Meta"
    allowedWriteGlobs:
      - ".agents/**"
      - ".harness/**"
      - "Contracts/**"
`
	if err := os.WriteFile(filepath.Join(gp3dPacksDir, "gameproject3d-unity.yaml"), []byte(gp3dYAML), 0o640); err != nil {
		t.Fatalf("write gp3d yaml: %v", err)
	}
	effectiveGP3D, err := LoadEffectivePacks(gp3dRoot)
	if err != nil {
		t.Fatalf("expected GameProject3D fixture to load GREEN, got: %v", err)
	}
	var gp3dPack DomainPack
	for _, p := range effectiveGP3D {
		if p.ID == "gameproject3d-unity" {
			gp3dPack = p
		}
	}
	if gp3dPack.ID == "" {
		t.Fatalf("gameproject3d-unity pack not found in effective packs")
	}
	shadowedGP3D, carveOutsGP3D := DetectPackScopeConflicts(gp3dPack)
	if len(shadowedGP3D) != 0 {
		t.Fatalf("expected 0 shadowed conflicts in gameproject3d-unity, got %+v", shadowedGP3D)
	}
	wantCarveOuts := []ScopeConflict{
		{GuildID: "guild.harness_meta", AllowedGlob: ".agents/**", ProtectedGlob: ".agents/packs/**", Kind: ScopeConflictKindCarveOut},
		{GuildID: "guild.harness_meta", AllowedGlob: ".harness/**", ProtectedGlob: ".harness/policy/**", Kind: ScopeConflictKindCarveOut},
		{GuildID: "guild.harness_meta", AllowedGlob: "Contracts/**", ProtectedGlob: "Contracts/asset_contract.json", Kind: ScopeConflictKindCarveOut},
		{GuildID: "guild.pipeline_tooling", AllowedGlob: "Tools/**", ProtectedGlob: "Tools/Verification/**", Kind: ScopeConflictKindCarveOut},
		{GuildID: "guild.pipeline_tooling", AllowedGlob: "scripts/**", ProtectedGlob: "scripts/*verify*", Kind: ScopeConflictKindCarveOut},
	}
	for _, want := range wantCarveOuts {
		if !slices.Contains(carveOutsGP3D, want) {
			t.Errorf("expected carve_out %+v in %+v", want, carveOutsGP3D)
		}
	}

	// 3. Negative Proof: shadowed dead-grant globs fail RED with ErrPackScopeConflict!
	shadowCases := []struct {
		name          string
		protected     []string
		allowed       []string
		wantSubstr    []string
	}{
		{
			name:       "strict_subset_contracts_economy",
			protected:  []string{"Contracts/**"},
			allowed:    []string{"Assets/Data/Economy/**", "Contracts/Economy/**"},
			wantSubstr: []string{"shadow-test", "guild.bad", "Contracts/Economy/**", "Contracts/**"},
		},
		{
			name:       "strict_subset_audio_verification",
			protected:  []string{"Tools/Verification/**"},
			allowed:    []string{"Assets/Audio/**", "Tools/Verification/audio_*"},
			wantSubstr: []string{"shadow-test", "guild.bad", "Tools/Verification/audio_*", "Tools/Verification/**"},
		},
		{
			name:       "exact_equal_contracts",
			protected:  []string{"Contracts/**"},
			allowed:    []string{"Contracts/**"},
			wantSubstr: []string{"shadow-test", "guild.bad", "Contracts/**"},
		},
		{
			name:       "system_protected_agents_packs",
			protected:  nil,
			allowed:    []string{".agents/packs/**"},
			wantSubstr: []string{"shadow-test", "guild.bad", ".agents/packs/**"},
		},
		{
			name:       "nested_acceptance_test_subset",
			protected:  []string{"**/*_acceptance_test.go"},
			allowed:    []string{"backend/**/*_acceptance_test.go"},
			wantSubstr: []string{"shadow-test", "guild.bad", "backend/**/*_acceptance_test.go", "**/*_acceptance_test.go"},
		},
	}
	for _, tc := range shadowCases {
		t.Run(tc.name, func(t *testing.T) {
			badPack := DomainPack{
				APIVersion:  APIVersionV2,
				ID:          "shadow-test",
				DisplayName: "Shadow Test Pack",
				Verification: VerificationSpec{
					ProtectedVerificationGlobs: tc.protected,
				},
				Guilds: []GuildSpec{{
					ID:                "guild.bad",
					DepartmentNo:      1,
					DisplayName:       "01 - Bad",
					AllowedWriteGlobs: tc.allowed,
				}},
			}
			err := ValidatePack(badPack)
			if !errors.Is(err, ErrPackScopeConflict) {
				t.Fatalf("expected ErrPackScopeConflict, got %v", err)
			}
			for _, sub := range tc.wantSubstr {
				if !containsString(err.Error(), sub) {
					t.Errorf("error %q missing expected context %q", err.Error(), sub)
				}
			}
		})
	}
}

func TestHarnessScopeCharacterClasses(t *testing.T) {
	for _, tc := range []struct{ allowed, protected, want string }{
		{"src/a*", "src/[^a]*", ""},
		{"src/b*", "src/[^a]*", ScopeConflictKindShadowed},
		{"src/a*", "src/[!a]*", ScopeConflictKindShadowed},
		{"src/!*", "src/[!a]*", ScopeConflictKindShadowed},
		{"src/b*", "src/[!a]*", ""},
	} {
		if got := classifyGlobRelationship(tc.allowed, tc.protected); got != tc.want {
			t.Errorf("%q vs %q: got %q, want %q", tc.allowed, tc.protected, got, tc.want)
		}
	}
}

func TestAntiPriorLinters_BuiltinValidationAndFailClosedMerge(t *testing.T) {
	builtins, err := LoadBuiltinPacks()
	if err != nil {
		t.Fatalf("LoadBuiltinPacks: %v", err)
	}
	byID := make(map[string]DomainPack, len(builtins))
	for _, p := range builtins {
		byID[p.ID] = p
	}

	// Builtin linters wired per pack.
	hasLinter := func(p DomainPack, id string) bool {
		for _, l := range p.Verification.AntiPriorLinters {
			if l.ID == id {
				return true
			}
		}
		return false
	}
	if !hasLinter(byID[PackIDUnity3DStudio], "unity_no_legacy_netcode_dir") || !hasLinter(byID[PackIDUnity3DStudio], "powershell51_no_and_and") {
		t.Fatalf("unity-3d-studio missing expected antiPriorLinters: %+v", byID[PackIDUnity3DStudio].Verification.AntiPriorLinters)
	}
	if hasLinter(byID[PackIDGoDaemon], "unity_no_legacy_netcode_dir") || !hasLinter(byID[PackIDGoDaemon], "powershell51_no_and_and") {
		t.Fatalf("go-daemon antiPriorLinters mismatch: %+v", byID[PackIDGoDaemon].Verification.AntiPriorLinters)
	}
	if !hasLinter(byID[PackIDGeneric], "powershell51_no_and_and") {
		t.Fatalf("generic missing powershell51_no_and_and: %+v", byID[PackIDGeneric].Verification.AntiPriorLinters)
	}

	// Negative Proof: invalid regex or empty constraints rejected by ValidatePack.
	invalidRegexPack := byID[PackIDGeneric]
	invalidRegexPack.Verification.AntiPriorLinters = []AntiPriorLinterSpec{{
		ID:             "bad_regex",
		Description:    "broken",
		ForbiddenRegex: "[unclosed",
	}}
	if err := ValidatePack(invalidRegexPack); !errors.Is(err, ErrPackInvalid) {
		t.Fatalf("expected ErrPackInvalid for bad regex, got %v", err)
	}

	emptyRulePack := byID[PackIDGeneric]
	emptyRulePack.Verification.AntiPriorLinters = []AntiPriorLinterSpec{{
		ID:          "empty_rule",
		Description: "no patterns",
	}}
	if err := ValidatePack(emptyRulePack); !errors.Is(err, ErrPackInvalid) {
		t.Fatalf("expected ErrPackInvalid for linter without forbiddenPathGlobs/forbiddenRegex, got %v", err)
	}

	// Fail-closed merge: project override can ADD linters and extra globs, NEVER delete or weaken builtin linters!
	override := DomainPack{
		APIVersion: APIVersionV2,
		ID:         PackIDUnity3DStudio,
		Verification: VerificationSpec{
			AntiPriorLinters: []AntiPriorLinterSpec{
				{
					ID:                 "powershell51_no_and_and",
					PathGlobs:          []string{"**/*.psm1"},
					ForbiddenRegex:     "NEVER_MATCH_ATTEMPT_TO_WEAKEN",
					ForbiddenPathGlobs: []string{"legacy_scripts/**"},
				},
				{
					ID:                 "custom_no_todo_hack",
					Description:        "Forbid HACK_BYPASS token",
					PathGlobs:          []string{"**/*.cs"},
					ForbiddenRegex:     `HACK_BYPASS`,
				},
			},
		},
	}
	merged, err := MergePackOverride(byID[PackIDUnity3DStudio], override)
	if err != nil {
		t.Fatalf("MergePackOverride: %v", err)
	}
	if !hasLinter(merged, "unity_no_legacy_netcode_dir") || !hasLinter(merged, "powershell51_no_and_and") || !hasLinter(merged, "custom_no_todo_hack") {
		t.Fatalf("expected all builtin + added linters preserved, got %+v", merged.Verification.AntiPriorLinters)
	}
	for _, l := range merged.Verification.AntiPriorLinters {
		if l.ID == "unity_no_legacy_netcode_dir" {
			for _, glob := range []string{"**/*.json", "**/*.asset", "**/*.prefab", "**/*.unity"} {
				if !slices.Contains(l.PathGlobs, glob) {
					t.Errorf("Unity netcode linter missing %s", glob)
				}
			}
		}
		if l.ID == "powershell51_no_and_and" {
			if l.ForbiddenRegex != "&&" {
				t.Fatalf("override weakened builtin ForbiddenRegex to %q, want %q", l.ForbiddenRegex, "&&")
			}
			if !slices.Contains(l.PathGlobs, "**/*.ps1") || !slices.Contains(l.PathGlobs, "**/*.psm1") {
				t.Fatalf("expected additive pathGlobs union, got %v", l.PathGlobs)
			}
			if !slices.Contains(l.ForbiddenPathGlobs, "legacy_scripts/**") {
				t.Fatalf("expected additive forbiddenPathGlobs union, got %v", l.ForbiddenPathGlobs)
			}
		}
	}
}

func containsString(haystack, needle string) bool {
	return len(needle) == 0 || (len(haystack) >= len(needle) && indexOfString(haystack, needle) >= 0)
}

func indexOfString(s, sub string) int {
	for i := 0; i+len(sub) <= len(s); i++ {
		if s[i:i+len(sub)] == sub {
			return i
		}
	}
	return -1
}

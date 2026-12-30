// Package packs implements declarative V2 Domain Packs (YAML) loaded from
// embedded builtin definitions and project-local .agents/packs/*.yaml overrides.
package packs

const (
	APIVersionV2 = "harness.v2/pack"

	PackIDUnity3DStudio = "unity-3d-studio"
	PackIDGoDaemon      = "go-daemon"
	PackIDGeneric       = "generic"

	WorkspaceModeWorktree           = "WORKTREE"
	WorkspaceModeInPlaceBranchLease = "IN_PLACE_BRANCH_LEASE"

	SliceEnforcementWarn    = "warn"
	SliceEnforcementEnforce = "enforce"

	RedTeamModeUnityMCPOnly           = "unity_mcp_only"
	RedTeamModeLoopbackHTTP           = "loopback_http"
	RedTeamModeLoopbackHTTPAndBrowser = "loopback_http_and_browser"
	RedTeamModeMobileProbe            = "mobile_probe"

	PackSourceBuiltin         = "builtin"
	PackSourceProject         = "project"
	PackSourceProjectOverride = "project_override"
)

// SystemProtectedVerificationGlobs returns the mandatory immutable system verification globs
// that no project YAML override is ever permitted to strip, and that remain 100% immutable
// even when an Owner enables per-grant allowProtectedVerificationWrite on a session grant.
func SystemProtectedVerificationGlobs() []string {
	return []string{".agents/packs/**", ".harness/policy/**"}
}

// SystemProtectedBranches returns the mandatory immutable protected git branches
// that no project YAML override is ever permitted to strip.
func SystemProtectedBranches() []string {
	return []string{"main", "master"}
}

// DomainPack defines a declarative domain verification, workspace, red-team, and guild pack.
type DomainPack struct {
	APIVersion                string            `yaml:"apiVersion" json:"apiVersion"`
	ID                        string            `yaml:"id" json:"id"`
	DisplayName               string            `yaml:"displayName" json:"displayName"`
	Description               string            `yaml:"description,omitempty" json:"description,omitempty"`
	LegacyVerificationProfile string            `yaml:"legacyVerificationProfile" json:"legacyVerificationProfile"`
	Source                    string            `yaml:"-" json:"source,omitempty"`
	Detect                    DetectSpec        `yaml:"detect" json:"detect"`
	Workspace                 WorkspaceSpec     `yaml:"workspace" json:"workspace"`
	Verification              VerificationSpec  `yaml:"verification" json:"verification"`
	RedTeamPolicy             RedTeamPolicySpec `yaml:"redTeamPolicy" json:"redTeamPolicy"`
	Guilds                    []GuildSpec       `yaml:"guilds" json:"guilds"`
}

// DetectSpec holds weighted filesystem and package.json signals for auto-detecting a DomainPack.
type DetectSpec struct {
	Weight             int      `yaml:"weight" json:"weight"`
	AllFiles           []string `yaml:"allFiles,omitempty" json:"allFiles,omitempty"`
	AnyFiles           []string `yaml:"anyFiles,omitempty" json:"anyFiles,omitempty"`
	AnyPackageJsonDeps []string `yaml:"anyPackageJsonDeps,omitempty" json:"anyPackageJsonDeps,omitempty"`
}

// WorkspaceSpec declares workspace mode, protected branches, diff ignores, sidecars, and active processes.
type WorkspaceSpec struct {
	DefaultMode         string   `yaml:"defaultMode" json:"defaultMode"`
	ProtectedBranches   []string `yaml:"protectedBranches" json:"protectedBranches"`
	IgnoreGlobs         []string `yaml:"ignoreGlobs" json:"ignoreGlobs"`
	AutoPairSidecarExts []string `yaml:"autoPairSidecarExts" json:"autoPairSidecarExts"`
	ActiveProcessNames  []string `yaml:"activeProcessNames" json:"activeProcessNames"`
}

// VerificationSpec declares protected verification paths, default commands, evidence kinds, slice limits, and anti-prior linters.
type VerificationSpec struct {
	ProtectedVerificationGlobs []string              `yaml:"protectedVerificationGlobs" json:"protectedVerificationGlobs"`
	DefaultCommands            DefaultCommandsSpec   `yaml:"defaultCommands" json:"defaultCommands"`
	EvidenceKinds              []EvidenceKindSpec    `yaml:"evidenceKinds" json:"evidenceKinds"`
	SliceLimits                SliceLimitsSpec       `yaml:"sliceLimits" json:"sliceLimits"`
	AntiPriorLinters           []AntiPriorLinterSpec `yaml:"antiPriorLinters,omitempty" json:"antiPriorLinters,omitempty"`
}

// AntiPriorLinterSpec declares a pack-scoped deterministic lint rule catching known LLM priors
// (e.g., legacy hallucinated paths or shell-incompatible operators) before QA.
type AntiPriorLinterSpec struct {
	ID                 string   `yaml:"id" json:"id"`
	Description        string   `yaml:"description" json:"description"`
	Suggestion         string   `yaml:"suggestion,omitempty" json:"suggestion,omitempty"`
	PathGlobs          []string `yaml:"pathGlobs,omitempty" json:"pathGlobs,omitempty"`
	ForbiddenPathGlobs []string `yaml:"forbiddenPathGlobs,omitempty" json:"forbiddenPathGlobs,omitempty"`
	ForbiddenRegex     string   `yaml:"forbiddenRegex,omitempty" json:"forbiddenRegex,omitempty"`
}

// DefaultCommandsSpec supplies verification defaults. Shell also applies to checks
// supplied by the project, the run, or a separate holdout suite.
type DefaultCommandsSpec struct {
	Shell              string   `yaml:"shell,omitempty" json:"shell,omitempty"`
	LintCmd            string   `yaml:"lintCmd,omitempty" json:"lintCmd,omitempty"`
	TestCmd            string   `yaml:"testCmd,omitempty" json:"testCmd,omitempty"`
	RealAppCmd         string   `yaml:"realAppCmd,omitempty" json:"realAppCmd,omitempty"`
	LintScripts        []string `yaml:"lintScripts,omitempty" json:"lintScripts,omitempty"`
	TestScripts        []string `yaml:"testScripts,omitempty" json:"testScripts,omitempty"`
	RealAppScripts     []string `yaml:"realAppScripts,omitempty" json:"realAppScripts,omitempty"`
	FallbackRealAppCmd string   `yaml:"fallbackRealAppCmd,omitempty" json:"fallbackRealAppCmd,omitempty"`
}

// EvidenceKindSpec declares how the daemon produces a review artifact and how reviewers check it.
type EvidenceKindSpec struct {
	// Command is executed by the daemon before QA in the pack's effective shell to produce fresh runner evidence.
	Command string `yaml:"command,omitempty" json:"command,omitempty"`
	// OutputGlobs lists relative workspace paths where Command writes fresh reports; excluded from code revision drift.
	OutputGlobs []string `yaml:"outputGlobs,omitempty" json:"outputGlobs,omitempty"`
	// Extensions optionally restricts the files collected by this command.
	Extensions                    []string `yaml:"extensions,omitempty" json:"-"`
	ID                            string   `yaml:"id" json:"id"`
	Visual                        bool     `yaml:"visual" json:"visual"`
	RequireTrustedProducerLayer2  bool     `yaml:"requireTrustedProducerLayer2" json:"requireTrustedProducerLayer2"`
	CarryForwardInvalidatedByExts []string `yaml:"carryForwardInvalidatedByExts,omitempty" json:"carryForwardInvalidatedByExts,omitempty"`
}

// SliceLimitsSpec defines small verifiable diff bounds per DAG node.
type SliceLimitsSpec struct {
	MaxFilesPerNode int    `yaml:"maxFilesPerNode" json:"maxFilesPerNode"`
	MaxDiffLines    int    `yaml:"maxDiffLines" json:"maxDiffLines"`
	Enforcement     string `yaml:"enforcement" json:"enforcement"`
}

// RedTeamPolicySpec defines Phase 5 Black-Box Red-Team sandbox, MCP, and prompt constraints.
type RedTeamPolicySpec struct {
	Mode                        string   `yaml:"mode" json:"mode"`
	AllowedMCPServers           []string `yaml:"allowedMcpServers" json:"allowedMcpServers"`
	AllowCodexLoopbackHttpProbe bool     `yaml:"allowCodexLoopbackHttpProbe" json:"allowCodexLoopbackHttpProbe"`
	PromptRules                 []string `yaml:"promptRules" json:"promptRules"`
}

// GuildSpec defines one specialized department/guild within a DomainPack.
// All guilds are unconditionally locked against ProtectedVerificationGlobs in automatic/unattended runs.
type GuildSpec struct {
	ID                    string   `yaml:"id" json:"id"`
	Aliases               []string `yaml:"aliases,omitempty" json:"aliases,omitempty"`
	DepartmentNo          int      `yaml:"departmentNo" json:"departmentNo"`
	DisplayName           string   `yaml:"displayName" json:"displayName"`
	DefaultRoleTier       string   `yaml:"defaultRoleTier,omitempty" json:"defaultRoleTier,omitempty"`
	AllowedWriteGlobs     []string `yaml:"allowedWriteGlobs" json:"allowedWriteGlobs"`
	AllowedMCPServers     []string `yaml:"allowedMcpServers" json:"allowedMcpServers"`
	RequiredEvidenceKinds []string `yaml:"requiredEvidenceKinds" json:"requiredEvidenceKinds"`
	DefaultMutexKeys      []string `yaml:"defaultMutexKeys" json:"defaultMutexKeys"`
	AntiMockRules         []string `yaml:"antiMockRules" json:"antiMockRules"`
}

// PromptContext supplies a single guild to task reviewers or the active pack's
// catalog to the architect assigning criteria across a batch.
type PromptContext struct {
	Guilds                     []PackGuildPromptSpec `json:"guilds,omitempty"`
	PackID                     string                `json:"packId"`
	PackDisplayName            string                `json:"packDisplayName"`
	LegacyVerificationProfile  string                `json:"legacyVerificationProfile"`
	GuildID                    string                `json:"guildId,omitempty"`
	GuildDisplayName           string                `json:"guildDisplayName,omitempty"`
	RequiredEvidenceKinds      []string              `json:"requiredEvidenceKinds,omitempty"`
	VisualEvidenceKinds        []string              `json:"visualEvidenceKinds,omitempty"`
	TrustedLayer2EvidenceKinds []string              `json:"trustedLayer2EvidenceKinds,omitempty"`
	AllowedMCPServers          []string              `json:"allowedMcpServers,omitempty"`
	AntiMockRules              []string              `json:"antiMockRules,omitempty"`
	ProtectedVerificationGlobs []string              `json:"protectedVerificationGlobs,omitempty"`
	RedTeamPolicy              RedTeamPolicySpec     `json:"redTeamPolicy"`
}

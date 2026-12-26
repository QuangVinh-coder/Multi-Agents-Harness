package harnessloop

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/storage/sqlite/store"
)

const (
	SurfaceManifestFileName = "SurfaceManifest.json"
	SurfaceManifestVersion  = 1

	RedTeamStatusPass      = "REDTEAM_PASS"
	RedTeamStatusFail      = "REDTEAM_FAIL"
	RedTeamStatusEscalated = "REDTEAM_ESCALATED"
)

// ErrRedTeamIsolationViolation is returned whenever a Black-Box Red-Team launch or manifest
// attempts to expose repository source/docs/contracts/.agents, QualityContract, or Executor/QA chat history.
var ErrRedTeamIsolationViolation = errors.New("black-box red-team isolation violation")

// SurfaceInputControl describes one player-facing input binding or UI entrypoint in SurfaceManifest.json.
type SurfaceInputControl struct {
	Name        string `json:"name"`
	Binding     string `json:"binding,omitempty"`
	ControlType string `json:"controlType,omitempty"`
	Description string `json:"description,omitempty"`
}

// SurfaceManifest is the ONLY document placed inside the Black-Box Red-Team Hacker's isolated temp working directory.
type SurfaceManifest struct {
	Version           int                   `json:"version"`
	ProjectID         string                `json:"projectId"`
	TargetRevision    string                `json:"targetRevision,omitempty"`
	BuildOrServerPath string                `json:"buildOrServerPath,omitempty"`
	ServerEndpoints   []string              `json:"serverEndpoints,omitempty"`
	Ports             []int                 `json:"ports,omitempty"`
	PlaytestRPCAddr   string                `json:"playtestRpcAddr,omitempty"`
	InputControls     []SurfaceInputControl `json:"inputControls,omitempty"`
	PoCOutputDir      string                `json:"pocOutputDir"`
}

// RedTeamSandbox holds the isolated working directory (containing ONLY SurfaceManifest.json)
// and a separate sibling temp directory for PoC outputs.
type RedTeamSandbox struct {
	SandboxDir           string
	ManifestPath         string
	PoCOutputDir         string
	ProjectWorkspaceRoot string
	Manifest             SurfaceManifest
}

// Cleanup removes both the isolated Red-Team working directory and temporary PoC directory.
func (s *RedTeamSandbox) Cleanup() error {
	if s == nil {
		return nil
	}
	var errs []error
	if strings.TrimSpace(s.SandboxDir) != "" {
		if err := os.RemoveAll(s.SandboxDir); err != nil {
			errs = append(errs, err)
		}
	}
	if strings.TrimSpace(s.PoCOutputDir) != "" {
		if err := os.RemoveAll(s.PoCOutputDir); err != nil {
			errs = append(errs, err)
		}
	}
	return errors.Join(errs...)
}

// RedTeamIsolationCheckInput captures launch parameters inspected before starting a Black-Box Hacker turn.
type RedTeamIsolationCheckInput struct {
	WorkingDir           string
	ProjectWorkspaceRoot string
	Prompt               string
	AttachedPaths        []string
	HasQualityContract   bool
	HasExecutorHistory   bool
	HasQAHistory         bool
}

var forbiddenRedTeamPathMarkers = []string{
	"docs/",
	"docs\\",
	"contracts/",
	"contracts\\",
	".agents/",
	".agents\\",
	".harness/",
	".harness\\",
	"qualitycontract",
	"quality_contract",
	"harness_quality_contracts",
}

// PrepareIsolatedRedTeamSandbox creates a code-enforced isolated temp directory outside projectWorkspaceRoot
// containing ONLY SurfaceManifest.json (with PoCOutputDir pointing to a separate sibling temp directory).
func PrepareIsolatedRedTeamSandbox(projectWorkspaceRoot string, manifest SurfaceManifest) (*RedTeamSandbox, error) {
	var cleanRepoRoot string
	if strings.TrimSpace(projectWorkspaceRoot) != "" {
		absRepo, err := filepath.Abs(strings.TrimSpace(projectWorkspaceRoot))
		if err != nil {
			return nil, fmt.Errorf("resolve project workspace root: %w", err)
		}
		cleanRepoRoot = filepath.Clean(absRepo)
	}

	if err := validateManifestNoSpecLeak(manifest, cleanRepoRoot); err != nil {
		return nil, err
	}

	sandboxDir, err := os.MkdirTemp("", "harness-redteam-sandbox-*")
	if err != nil {
		return nil, fmt.Errorf("create isolated redteam sandbox dir: %w", err)
	}
	pocDir, err := os.MkdirTemp("", "harness-redteam-poc-*")
	if err != nil {
		_ = os.RemoveAll(sandboxDir)
		return nil, fmt.Errorf("create isolated redteam poc dir: %w", err)
	}

	manifest.Version = SurfaceManifestVersion
	manifest.PoCOutputDir = filepath.ToSlash(filepath.Clean(pocDir))

	encoded, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		_ = os.RemoveAll(sandboxDir)
		_ = os.RemoveAll(pocDir)
		return nil, fmt.Errorf("marshal SurfaceManifest.json: %w", err)
	}
	encoded = append(encoded, '\n')

	manifestPath := filepath.Join(sandboxDir, SurfaceManifestFileName)
	if err := os.WriteFile(manifestPath, encoded, 0o444); err != nil {
		_ = os.RemoveAll(sandboxDir)
		_ = os.RemoveAll(pocDir)
		return nil, fmt.Errorf("write SurfaceManifest.json: %w", err)
	}

	if err := VerifyRedTeamSandboxIsolation(sandboxDir, cleanRepoRoot); err != nil {
		_ = os.RemoveAll(sandboxDir)
		_ = os.RemoveAll(pocDir)
		return nil, err
	}

	return &RedTeamSandbox{
		SandboxDir:           sandboxDir,
		ManifestPath:         manifestPath,
		PoCOutputDir:         pocDir,
		ProjectWorkspaceRoot: cleanRepoRoot,
		Manifest:             manifest,
	}, nil
}

func validateManifestNoSpecLeak(m SurfaceManifest, cleanRepoRoot string) error {
	checkField := func(fieldName, val string) error {
		lower := strings.ToLower(filepath.ToSlash(strings.TrimSpace(val)))
		if lower == "" {
			return nil
		}
		for _, marker := range []string{"/docs/", "/contracts/", "/.agents/", "/.harness/", "docs/", "contracts/", ".agents/"} {
			if strings.HasPrefix(lower, marker) || strings.Contains(lower, marker) {
				return fmt.Errorf("%w: SurfaceManifest.%s leaks forbidden internal path %q", ErrRedTeamIsolationViolation, fieldName, val)
			}
		}
		return nil
	}
	if err := checkField("buildOrServerPath", m.BuildOrServerPath); err != nil {
		return err
	}
	if cleanRepoRoot != "" && strings.TrimSpace(m.BuildOrServerPath) != "" {
		absBuild, err := filepath.Abs(strings.TrimSpace(m.BuildOrServerPath))
		if err == nil && filepath.Clean(absBuild) == cleanRepoRoot {
			return fmt.Errorf("%w: SurfaceManifest.buildOrServerPath must point to a compiled build/server artifact, never the raw source workspace root %q", ErrRedTeamIsolationViolation, cleanRepoRoot)
		}
	}
	for _, ep := range m.ServerEndpoints {
		if err := checkField("serverEndpoints", ep); err != nil {
			return err
		}
	}
	return nil
}

// VerifyRedTeamSandboxIsolation verifies on disk that sandboxDir is strictly outside projectWorkspaceRoot
// and contains ONLY SurfaceManifest.json (zero leaked source, docs, Contracts, .agents, or extra files).
func VerifyRedTeamSandboxIsolation(sandboxDir, projectWorkspaceRoot string) error {
	trimmedSandbox := strings.TrimSpace(sandboxDir)
	if trimmedSandbox == "" {
		return fmt.Errorf("%w: sandbox directory is empty", ErrRedTeamIsolationViolation)
	}
	absSandbox, err := filepath.Abs(trimmedSandbox)
	if err != nil {
		return fmt.Errorf("%w: resolve sandbox dir: %v", ErrRedTeamIsolationViolation, err)
	}
	absSandbox = filepath.Clean(absSandbox)

	if strings.TrimSpace(projectWorkspaceRoot) != "" {
		absRepo, err := filepath.Abs(strings.TrimSpace(projectWorkspaceRoot))
		if err == nil {
			absRepo = filepath.Clean(absRepo)
			if pathsOverlap(absSandbox, absRepo) {
				return fmt.Errorf("%w: sandbox %q overlaps project workspace %q", ErrRedTeamIsolationViolation, absSandbox, absRepo)
			}
		}
	}

	entries, err := os.ReadDir(absSandbox)
	if err != nil {
		return fmt.Errorf("%w: read sandbox dir: %v", ErrRedTeamIsolationViolation, err)
	}
	if len(entries) != 1 || entries[0].IsDir() || entries[0].Name() != SurfaceManifestFileName {
		names := make([]string, 0, len(entries))
		for _, e := range entries {
			names = append(names, e.Name())
		}
		return fmt.Errorf("%w: sandbox must contain ONLY %s (found %v)", ErrRedTeamIsolationViolation, SurfaceManifestFileName, names)
	}
	return nil
}

// ValidateRedTeamLaunchIsolation enforces code-level blocking of docs/**, Contracts/**, .agents/**,
// QualityContract, and Executor/QA chat history before dispatching any Black-Box Hacker turn.
func ValidateRedTeamLaunchIsolation(in RedTeamIsolationCheckInput) error {
	if in.HasQualityContract {
		return fmt.Errorf("%w: QualityContract injection into Black-Box Hacker is forbidden", ErrRedTeamIsolationViolation)
	}
	if in.HasExecutorHistory || in.HasQAHistory {
		return fmt.Errorf("%w: Executor/QA chat history injection into Black-Box Hacker is forbidden", ErrRedTeamIsolationViolation)
	}
	if err := VerifyRedTeamSandboxIsolation(in.WorkingDir, in.ProjectWorkspaceRoot); err != nil {
		return err
	}
	for _, p := range in.AttachedPaths {
		norm := strings.ToLower(filepath.ToSlash(strings.TrimSpace(p)))
		if norm == "" {
			continue
		}
		if filepath.Base(norm) == strings.ToLower(SurfaceManifestFileName) && filepath.Clean(filepath.Dir(p)) == filepath.Clean(in.WorkingDir) {
			continue
		}
		for _, marker := range forbiddenRedTeamPathMarkers {
			if strings.Contains(norm, strings.ReplaceAll(marker, "\\", "/")) {
				return fmt.Errorf("%w: attached path %q leaks forbidden internal context", ErrRedTeamIsolationViolation, p)
			}
		}
		if strings.TrimSpace(in.ProjectWorkspaceRoot) != "" {
			if absP, err := filepath.Abs(p); err == nil {
				if absRepo, rErr := filepath.Abs(in.ProjectWorkspaceRoot); rErr == nil && isSubpathOrEqual(absP, absRepo) {
					return fmt.Errorf("%w: attached path %q resides inside source workspace %q", ErrRedTeamIsolationViolation, p, absRepo)
				}
			}
		}
	}

	lowerPrompt := strings.ToLower(in.Prompt)
	for _, forbiddenToken := range []string{
		"acceptance_criteria_json",
		"harness_quality_contracts",
		"executor chat update",
		"qa_verifier history",
		"docs/",
		"contracts/",
		".agents/",
	} {
		if strings.Contains(lowerPrompt, forbiddenToken) {
			return fmt.Errorf("%w: prompt leaks forbidden spec/history token %q", ErrRedTeamIsolationViolation, forbiddenToken)
		}
	}
	return nil
}

func pathsOverlap(a, b string) bool {
	return isSubpathOrEqual(a, b) || isSubpathOrEqual(b, a)
}

func isSubpathOrEqual(candidate, parent string) bool {
	rel, err := filepath.Rel(parent, candidate)
	if err != nil {
		return false
	}
	rel = filepath.ToSlash(filepath.Clean(rel))
	return rel == "." || (!strings.HasPrefix(rel, "../") && rel != "..")
}

// RedTeamRawFinding describes one vulnerability/exploit candidate submitted by the Black-Box Hacker.
type RedTeamRawFinding struct {
	ID              string   `json:"id,omitempty"`
	GuildID         string   `json:"guildId,omitempty"`
	Severity        string   `json:"severity,omitempty"`
	Surface         string   `json:"surface,omitempty"`
	Title           string   `json:"title"`
	Description     string   `json:"description"`
	Suggestion      string   `json:"suggestion,omitempty"`
	AttackVector    string   `json:"attackVector"`
	PoCSteps        []string `json:"pocSteps"`
	PoCArtifactPath string   `json:"pocArtifactPath,omitempty"`
	PoCSHA256       string   `json:"pocSha256,omitempty"`
	Reproducible    *bool    `json:"reproducible,omitempty"`
}

// ThreeLayerRepairMandate codifies the 3-layer remediation required when an owning guild receives a REDTEAM_FAIL PoC.
type ThreeLayerRepairMandate struct {
	Layer1RootCauseFix        string `json:"layer1RootCauseFix"`
	Layer2StructuralGuardrail string `json:"layer2StructuralGuardrail"`
	Layer3RegressionReproGate string `json:"layer3RegressionReproGate"`
}

// GuildRedTeamRepairOrder routes reproducible Red-Team PoC findings back to a single owning guild_id.
type GuildRedTeamRepairOrder struct {
	RoundNo        int                          `json:"roundNo"`
	GuildID        string                       `json:"guildId"`
	TargetRevision string                       `json:"targetRevision"`
	Findings       []store.HarnessReviewFinding `json:"findings"`
	Mandate        ThreeLayerRepairMandate      `json:"mandate"`
	RepairPrompt   string                       `json:"repairPrompt"`
}

// RedTeamTurnInvocation is the strictly isolated context passed to the Black-Box Hacker adapter/launcher.
type RedTeamTurnInvocation struct {
	ProjectID      domain.ProjectID
	BatchID        string
	SessionID      domain.SessionID
	RunID          string
	RoundNo        int
	TargetRevision string
	SandboxDir     string
	ManifestPath   string
	PoCOutputDir   string
	Manifest       SurfaceManifest
	HackerProvider string
	HackerModel    string
}

// RedTeamTurnOutput is the structured verdict returned by one Black-Box Hacker round.
type RedTeamTurnOutput struct {
	Status   string              `json:"status"`
	Summary  string              `json:"summary"`
	Findings []RedTeamRawFinding `json:"findings,omitempty"`
}

// RedTeamEvidenceRegistrar optionally persists verified redteam_poc artifacts in SQLite.
type RedTeamEvidenceRegistrar interface {
	RegisterHarnessEvidenceArtifact(ctx context.Context, in store.RegisterHarnessEvidenceArtifactInput) (store.HarnessEvidenceArtifact, error)
}

// BlackBoxRedTeamRequest configures Phase 5 isolated adversarial testing across up to MaxRounds (default 2).
type BlackBoxRedTeamRequest struct {
	ProjectID            domain.ProjectID
	BatchID              string
	SessionID            domain.SessionID
	RunID                string
	ProjectWorkspaceRoot string
	TargetRevision       string
	VerificationProfile  string
	MaxRounds            int
	FourPolarRoles       store.HarnessFourPolarRoles
	BuildManifestFn      func(ctx context.Context, targetRevision string) (SurfaceManifest, error)
	Manifest             SurfaceManifest
	RunHackerFn          func(ctx context.Context, inv RedTeamTurnInvocation) (RedTeamTurnOutput, error)
	RepairGuildFn        func(ctx context.Context, order GuildRedTeamRepairOrder) (newRevision string, err error)
	ReVerifyAfterFixFn   func(ctx context.Context, newRevision string) error
	CheckInteractiveFn   func(ctx context.Context) (bool, string)
	EvidenceStore        RedTeamEvidenceRegistrar
	PersistPoCDir        string
}

// BlackBoxRedTeamResult summarizes Phase 5 Red-Team rounds, reproducible PoCs, discarded noise, and repairs.
type BlackBoxRedTeamResult struct {
	Status               string                         `json:"status"`
	Passed               bool                           `json:"passed"`
	RoundsExecuted       int                            `json:"roundsExecuted"`
	FinalRevision        string                         `json:"finalRevision"`
	Summary              string                         `json:"summary"`
	ReproducibleFindings []store.HarnessReviewFinding   `json:"reproducibleFindings,omitempty"`
	ResolvedFindings     []store.HarnessReviewFinding   `json:"resolvedFindings,omitempty"`
	DiscardedFindings    []RedTeamRawFinding            `json:"discardedFindings,omitempty"`
	RepairOrders         []GuildRedTeamRepairOrder      `json:"repairOrders,omitempty"`
	RegisteredArtifacts  []store.HarnessEvidenceArtifact `json:"registeredArtifacts,omitempty"`
}

// FilterReproducibleRedTeamPoCs enforces that only findings with a concrete AttackVector,
// step-by-step PoCSteps, Reproducible != false, and (when PoCArtifactPath is given) verified on-disk
// non-empty SHA-256 bytes qualify as actionable REDTEAM_FAIL findings.
func FilterReproducibleRedTeamPoCs(raw []RedTeamRawFinding, pocDir string) (reproducible []store.HarnessReviewFinding, discarded []RedTeamRawFinding) {
	for idx, f := range raw {
		if f.Reproducible != nil && !*f.Reproducible {
			discarded = append(discarded, f)
			continue
		}
		vector := strings.TrimSpace(f.AttackVector)
		steps := cleanNonEmptyStrings(f.PoCSteps)
		if vector == "" || len(steps) == 0 {
			discarded = append(discarded, f)
			continue
		}

		var evidencePaths []string
		if artPath := strings.TrimSpace(f.PoCArtifactPath); artPath != "" {
			resolved := artPath
			if !filepath.IsAbs(resolved) && strings.TrimSpace(pocDir) != "" {
				resolved = filepath.Join(pocDir, filepath.FromSlash(artPath))
			}
			info, err := os.Stat(resolved)
			if err != nil || info.IsDir() || info.Size() == 0 {
				discarded = append(discarded, f)
				continue
			}
			if expectedSHA := strings.ToLower(strings.TrimSpace(f.PoCSHA256)); expectedSHA != "" {
				actualSHA, hashErr := computeFileSHA256Hex(resolved)
				if hashErr != nil || actualSHA != expectedSHA {
					discarded = append(discarded, f)
					continue
				}
			}
			evidencePaths = append(evidencePaths, filepath.ToSlash(resolved))
		}

		id := strings.TrimSpace(f.ID)
		if id == "" {
			id = fmt.Sprintf("RT-POC-%d", idx+1)
		}
		sev := strings.ToUpper(strings.TrimSpace(f.Severity))
		if sev == "" {
			sev = "HIGH"
		}
		guildID := InferOwningGuildForRedTeamFinding(f)
		suggestion := strings.TrimSpace(f.Suggestion)
		if suggestion == "" {
			suggestion = "Apply 3-layer repair: (1) fix root-cause exploit, (2) enforce structural input/state invariant, (3) add automated non-mock PoC regression test."
		}

		reproducible = append(reproducible, store.HarnessReviewFinding{
			ID:                id,
			Severity:          sev,
			Tier:              "RED_TEAM_POC",
			GuildID:           guildID,
			Title:             firstNonEmptyStr(f.Title, "Reproducible Black-Box Red-Team PoC"),
			Description:       strings.TrimSpace(f.Description),
			Suggestion:        suggestion,
			AttackVector:      vector,
			PoCSteps:          steps,
			EvidenceArtifacts: evidencePaths,
		})
	}
	return reproducible, discarded
}

// InferOwningGuildForRedTeamFinding maps a Black-Box Hacker PoC finding to its canonical owning guild (01..12).
func InferOwningGuildForRedTeamFinding(f RedTeamRawFinding) string {
	explicit := strings.ToLower(strings.TrimSpace(f.GuildID))
	if _, ok := store.CanonicalHarnessStudioGuildByID(explicit); ok && explicit != store.HarnessGuildQAPerfRedTeam {
		return explicit
	}
	text := strings.ToLower(strings.Join([]string{f.Surface, f.Title, f.Description, f.AttackVector}, " "))
	switch {
	case containsAnyKeyword(text, "race", "acid", "sql", "postgres", "sqlite", "dupe", "duplicate", "packet", "rpc", "netcode", "fishnet", "desync", "replay", "transaction"):
		return store.HarnessGuildNetcodeBackend
	case containsAnyKeyword(strings.ToLower(f.Surface+" "+f.AttackVector), "ui", "inputfield", "hud", "canvas", "menu", "dialog", "gameplay"):
		return store.HarnessGuildGameplayUI
	case containsAnyKeyword(text, "economy", "price", "gold", "currency", "balance", "loot table"):
		return store.HarnessGuildDesignEconomy
	case containsAnyKeyword(text, "shader", "urp", "vfx", "vram", "render", "material", "pink"):
		return store.HarnessGuildVFXRendering
	case containsAnyKeyword(text, "anim", "hitbox", "combat window", "rig", "bone", "root motion"):
		return store.HarnessGuildRigAnim
	case containsAnyKeyword(text, "mesh", "collider", "navmesh", "uv", "fbx", "glb", "normal"):
		return store.HarnessGuild3DTechArt
	case containsAnyKeyword(text, "audio", "sfx", "sound", "volume", "clip"):
		return store.HarnessGuildAudio
	case containsAnyKeyword(text, "locale", "utf-8", "unicode", "l10n", "translation"):
		return store.HarnessGuildL10nLiveOps
	default:
		return store.HarnessGuildGameplayUI
	}
}

// RouteRedTeamFindingsByGuild groups reproducible PoC findings by owning guild_id and builds 3-layer repair orders.
func RouteRedTeamFindingsByGuild(roundNo int, targetRevision string, findings []store.HarnessReviewFinding) []GuildRedTeamRepairOrder {
	if len(findings) == 0 {
		return nil
	}
	byGuild := make(map[string][]store.HarnessReviewFinding)
	var guilds []string
	for _, f := range findings {
		gid := strings.ToLower(strings.TrimSpace(f.GuildID))
		if gid == "" {
			gid = store.HarnessGuildGameplayUI
		}
		if _, seen := byGuild[gid]; !seen {
			guilds = append(guilds, gid)
		}
		f.GuildID = gid
		byGuild[gid] = append(byGuild[gid], f)
	}
	sort.Strings(guilds)

	orders := make([]GuildRedTeamRepairOrder, 0, len(guilds))
	for _, gid := range guilds {
		gFindings := byGuild[gid]
		mandate := ThreeLayerRepairMandate{
			Layer1RootCauseFix:        fmt.Sprintf("Eliminate all %d reproducible exploit(s) owned by %s within your guild's AllowedFiles scope.", len(gFindings), gid),
			Layer2StructuralGuardrail: "Harden boundary validation, clamping, and atomic state invariants across the entire affected surface (never patch only the exact literal payload).",
			Layer3RegressionReproGate: "Add an automated non-mock regression test reproducing every AttackVector and PoCSteps sequence and re-pass LINT_TEST + AntimockGate + GuildQA.",
		}
		var sb strings.Builder
		fmt.Fprintf(&sb, "[BLACK-BOX RED-TEAM ROUND %d -> %s 3-LAYER REPAIR]\n", roundNo, gid)
		for i, gf := range gFindings {
			fmt.Fprintf(&sb, "%d. [%s] %s (Vector: %s)\n   Steps: %s\n",
				i+1, gf.Severity, gf.Title, gf.AttackVector, strings.Join(gf.PoCSteps, " -> "))
		}
		fmt.Fprintf(&sb, "Layer 1: %s\nLayer 2: %s\nLayer 3: %s",
			mandate.Layer1RootCauseFix, mandate.Layer2StructuralGuardrail, mandate.Layer3RegressionReproGate)

		orders = append(orders, GuildRedTeamRepairOrder{
			RoundNo:        roundNo,
			GuildID:        gid,
			TargetRevision: targetRevision,
			Findings:       gFindings,
			Mandate:        mandate,
			RepairPrompt:   sb.String(),
		})
	}
	return orders
}

// RunBlackBoxRedTeam executes Phase 5 isolated adversarial testing up to MaxRounds (default 2),
// enforcing strict SurfaceManifest.json-only sandbox isolation, profile-aware watchdog timeouts,
// reproducible PoC filtering, and owning-guild 3-layer repair loops.
func RunBlackBoxRedTeam(ctx context.Context, req BlackBoxRedTeamRequest) (BlackBoxRedTeamResult, error) {
	if req.RunHackerFn == nil {
		return BlackBoxRedTeamResult{}, errors.New("RunHackerFn is required for Black-Box Red-Team execution")
	}
	if err := store.CheckFourPolarRoleIndependence(req.FourPolarRoles); err != nil {
		return BlackBoxRedTeamResult{}, err
	}

	maxRounds := req.MaxRounds
	if maxRounds <= 0 {
		maxRounds = store.HarnessDefaultMaxRedteamRounds
	}

	curRev := strings.TrimSpace(req.TargetRevision)
	var out BlackBoxRedTeamResult

	for round := 1; round <= maxRounds; round++ {
		out.RoundsExecuted = round
		out.FinalRevision = curRev

		manifest := req.Manifest
		if req.BuildManifestFn != nil {
			built, err := req.BuildManifestFn(ctx, curRev)
			if err != nil {
				return out, fmt.Errorf("build red-team SurfaceManifest for round %d: %w", round, err)
			}
			manifest = built
		}
		if manifest.ProjectID == "" {
			manifest.ProjectID = string(req.ProjectID)
		}
		if manifest.TargetRevision == "" {
			manifest.TargetRevision = curRev
		}

		sandbox, err := PrepareIsolatedRedTeamSandbox(req.ProjectWorkspaceRoot, manifest)
		if err != nil {
			return out, err
		}

		if err := ValidateRedTeamLaunchIsolation(RedTeamIsolationCheckInput{
			WorkingDir:           sandbox.SandboxDir,
			ProjectWorkspaceRoot: req.ProjectWorkspaceRoot,
			AttachedPaths:        []string{sandbox.ManifestPath},
		}); err != nil {
			_ = sandbox.Cleanup()
			return out, err
		}

		watchCfg := ProfileWatchdogConfig(req.VerificationProfile, WatchdogRoleRedTeam)
		watchCfg.CheckInteractive = req.CheckInteractiveFn

		inv := RedTeamTurnInvocation{
			ProjectID:      req.ProjectID,
			BatchID:        req.BatchID,
			SessionID:      req.SessionID,
			RunID:          req.RunID,
			RoundNo:        round,
			TargetRevision: curRev,
			SandboxDir:     sandbox.SandboxDir,
			ManifestPath:   sandbox.ManifestPath,
			PoCOutputDir:   sandbox.PoCOutputDir,
			Manifest:       sandbox.Manifest,
			HackerProvider: req.FourPolarRoles.BlackBoxHacker.Provider,
			HackerModel:    req.FourPolarRoles.BlackBoxHacker.Model,
		}

		turnOut, turnErr := RunWithRoleWatchdog(ctx, watchCfg, func(turnCtx context.Context) (RedTeamTurnOutput, error) {
			// Re-verify sandbox cleanliness right before execution.
			if isoErr := VerifyRedTeamSandboxIsolation(sandbox.SandboxDir, req.ProjectWorkspaceRoot); isoErr != nil {
				return RedTeamTurnOutput{}, isoErr
			}
			return req.RunHackerFn(turnCtx, inv)
		}, nil, nil)

		if turnErr != nil {
			_ = sandbox.Cleanup()
			return out, turnErr
		}

		repro, discarded := FilterReproducibleRedTeamPoCs(turnOut.Findings, sandbox.PoCOutputDir)
		out.DiscardedFindings = append(out.DiscardedFindings, discarded...)

		// Persist any verified PoC evidence files before destroying the temp sandbox.
		repro, persistedArts := persistRedTeamPoCArtifacts(ctx, req, round, curRev, repro)
		out.RegisteredArtifacts = append(out.RegisteredArtifacts, persistedArts...)
		_ = sandbox.Cleanup()

		normStatus := strings.ToUpper(strings.TrimSpace(turnOut.Status))
		if len(repro) == 0 && (normStatus == "" || normStatus == "PASS" || normStatus == RedTeamStatusPass || normStatus == RedTeamStatusFail) {
			out.Status = RedTeamStatusPass
			out.Passed = true
			out.ReproducibleFindings = nil
			out.Summary = firstNonEmptyStr(turnOut.Summary, fmt.Sprintf("Black-Box Red-Team passed on round %d (0 reproducible PoCs)", round))
			return out, nil
		}

		out.ReproducibleFindings = repro
		orders := RouteRedTeamFindingsByGuild(round, curRev, repro)
		out.RepairOrders = append(out.RepairOrders, orders...)

		// If final round reached or no guild repair hook is wired, stop and report REDTEAM_FAIL / REDTEAM_ESCALATED.
		if round >= maxRounds || req.RepairGuildFn == nil {
			if round >= maxRounds && req.RepairGuildFn != nil {
				out.Status = RedTeamStatusEscalated
			} else {
				out.Status = RedTeamStatusFail
			}
			out.Passed = false
			out.Summary = fmt.Sprintf("Black-Box Red-Team found %d reproducible PoC(s) across %d guild(s) on round %d/%d",
				len(repro), len(orders), round, maxRounds)
			return out, nil
		}

		// Dispatch 3-layer repairs to each owning guild, then re-verify before the next Red-Team round.
		for _, order := range orders {
			nextRev, fixErr := req.RepairGuildFn(ctx, order)
			if fixErr != nil {
				out.Status = RedTeamStatusFail
				out.Passed = false
				out.Summary = fmt.Sprintf("Guild %s 3-layer repair failed after Red-Team round %d: %v", order.GuildID, round, fixErr)
				return out, fixErr
			}
			if strings.TrimSpace(nextRev) != "" {
				curRev = strings.TrimSpace(nextRev)
			}
		}
		if req.ReVerifyAfterFixFn != nil {
			if vErr := req.ReVerifyAfterFixFn(ctx, curRev); vErr != nil {
				out.Status = RedTeamStatusFail
				out.Passed = false
				out.Summary = fmt.Sprintf("Post-repair integrated verification failed on revision %s: %v", curRev, vErr)
				return out, vErr
			}
		}
		out.ResolvedFindings = append(out.ResolvedFindings, repro...)
	}

	return out, nil
}

func persistRedTeamPoCArtifacts(
	ctx context.Context,
	req BlackBoxRedTeamRequest,
	round int,
	curRev string,
	findings []store.HarnessReviewFinding,
) ([]store.HarnessReviewFinding, []store.HarnessEvidenceArtifact) {
	if len(findings) == 0 {
		return findings, nil
	}
	var registered []store.HarnessEvidenceArtifact
	persistDir := strings.TrimSpace(req.PersistPoCDir)

	for i := range findings {
		if len(findings[i].EvidenceArtifacts) == 0 {
			continue
		}
		updatedPaths := make([]string, 0, len(findings[i].EvidenceArtifacts))
		for j, srcPath := range findings[i].EvidenceArtifacts {
			localSrc := filepath.FromSlash(srcPath)
			dstPath := localSrc
			if persistDir != "" {
				dstFile := filepath.Join(persistDir, fmt.Sprintf("redteam_r%d_%s_%d_%s", round, findings[i].ID, j, filepath.Base(localSrc)))
				if copyErr := copyFileAtomic(localSrc, dstFile, 0o644); copyErr == nil {
					dstPath = dstFile
				}
			}
			updatedPaths = append(updatedPaths, filepath.ToSlash(dstPath))

			if req.EvidenceStore != nil && req.ProjectID != "" && req.SessionID != "" && strings.TrimSpace(req.RunID) != "" && curRev != "" {
				if sha, hashErr := computeFileSHA256Hex(dstPath); hashErr == nil {
					art, regErr := req.EvidenceStore.RegisterHarnessEvidenceArtifact(ctx, store.RegisterHarnessEvidenceArtifactInput{
						ProjectID:        req.ProjectID,
						SessionID:        req.SessionID,
						RunID:            req.RunID,
						GuildID:          findings[i].GuildID,
						Kind:             store.HarnessEvidenceRedteamPoC,
						Producer:         store.HarnessEvidenceProducerHarnessRunner,
						FilePath:         filepath.ToSlash(dstPath),
						SHA256:           sha,
						VerifiedRevision: curRev,
						Metrics: map[string]any{
							"round":        round,
							"findingId":    findings[i].ID,
							"attackVector": findings[i].AttackVector,
						},
					})
					if regErr == nil {
						registered = append(registered, art)
					}
				}
			}
		}
		findings[i].EvidenceArtifacts = updatedPaths
	}
	return findings, registered
}

func cleanNonEmptyStrings(items []string) []string {
	out := make([]string, 0, len(items))
	for _, s := range items {
		if t := strings.TrimSpace(s); t != "" {
			out = append(out, t)
		}
	}
	return out
}

func containsAnyKeyword(haystack string, keywords ...string) bool {
	for _, kw := range keywords {
		if strings.Contains(haystack, kw) {
			return true
		}
	}
	return false
}

func firstNonEmptyStr(vals ...string) string {
	for _, v := range vals {
		if t := strings.TrimSpace(v); t != "" {
			return t
		}
	}
	return ""
}

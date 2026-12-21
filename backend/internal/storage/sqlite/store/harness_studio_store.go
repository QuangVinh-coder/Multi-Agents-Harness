package store

import (
	"context"
	"database/sql"
	"encoding/json"
	stderrors "errors"
	"strings"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/domain"
	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
)

const (
	HarnessAutonomyManualGrants      = "MANUAL_GRANTS"
	HarnessAutonomyZeroTouchDevLease = "ZERO_TOUCH_DEV_LEASE"

	HarnessWorkspaceModeWorktree           = "WORKTREE"
	HarnessWorkspaceModeInPlaceBranchLease = "IN_PLACE_BRANCH_LEASE"

	HarnessVerificationProfileGeneric       = "generic"
	HarnessVerificationProfileWeb           = "web"
	HarnessVerificationProfileGoDaemon      = "go-daemon"
	HarnessVerificationProfileUnity3DStudio = "unity-3d-studio"

	HarnessDefaultMaxRedteamRounds    = 2
	HarnessDefaultMaxRepairIterations = 3

	HarnessGuildDesignEconomy   = "guild.design_economy"
	HarnessGuildConceptArt      = "guild.concept_art"
	HarnessGuild3DTechArt       = "guild.3d_techart"
	HarnessGuildRigAnim         = "guild.rig_anim"
	HarnessGuildVFXRendering    = "guild.vfx_rendering"
	HarnessGuildAudio           = "guild.audio"
	HarnessGuildGameplayUI      = "guild.gameplay_ui"
	HarnessGuildNetcodeBackend  = "guild.netcode_backend"
	HarnessGuildPipelineTooling = "guild.pipeline_tooling"
	HarnessGuildQAPerfRedTeam   = "guild.qa_perf_redteam"
	HarnessGuildL10nLiveOps     = "guild.l10n_liveops"
	HarnessGuildHarnessMeta     = "guild.harness_meta"

	HarnessDAGPhaseNoIntakeDAG       = 1
	HarnessDAGPhaseNoQualityContract = 2
	HarnessDAGPhaseNoSpecialistExec  = 3
	HarnessDAGPhaseNoIntegratedUAT   = 4
	HarnessDAGPhaseNoBlackboxRedTeam = 5
	HarnessDAGPhaseNoReleaseDistill  = 6

	HarnessDAGPhaseIntakeDAG       = "INTAKE_DAG"
	HarnessDAGPhaseQualityContract = "QUALITY_CONTRACT"
	HarnessDAGPhaseSpecialistExec  = "SPECIALIST_EXEC"
	HarnessDAGPhaseIntegratedUAT   = "INTEGRATED_UAT"
	HarnessDAGPhaseBlackboxRedTeam = "BLACKBOX_REDTEAM"
	HarnessDAGPhaseReleaseDistill  = "RELEASE_DISTILL"

	HarnessDAGNodePending = "PENDING"
	HarnessDAGNodeReady   = "READY"
	HarnessDAGNodeRunning = "RUNNING"
	HarnessDAGNodeDone    = "DONE"
	HarnessDAGNodeBlocked = "BLOCKED"
	HarnessDAGNodeSkipped = "SKIPPED"

	HarnessEvidenceContactSheet6View    = "contact_sheet_6view"
	HarnessEvidenceWireframe            = "wireframe"
	HarnessEvidenceUVChecker            = "uv_checker"
	HarnessEvidenceBlenderViewport8View = "blender_viewport_8view"
	HarnessEvidenceURPFilmstrip8Frame   = "urp_filmstrip_8frame"
	HarnessEvidencePlaymodeScreenshot   = "playmode_screenshot"
	HarnessEvidenceAudioSyncReport      = "audio_sync_report"
	HarnessEvidenceACIDRaceReport       = "acid_race_report"
	HarnessEvidenceVRAMFPSProfile       = "vram_fps_profile"
	HarnessEvidenceRedteamPoC           = "redteam_poc"

	HarnessResourceKeyGPUHost     = "gpu:host"
	HarnessResourceKeyBlenderHost = "blender:host"

	HarnessDefaultResourceLeaseTTL = 30 * time.Minute

	HarnessExperienceStatusActive   = "ACTIVE"
	HarnessExperienceStatusPromoted = "PROMOTED"
	HarnessExperienceStatusArchived = "ARCHIVED"
)

var (
	ErrHarnessStudioGuildNotFound      = stderrors.New("harness studio guild not found")
	ErrHarnessQualityContractNotFound  = stderrors.New("harness quality contract not found")
	ErrHarnessDAGNodeNotFound          = stderrors.New("harness production dag node not found")
	ErrHarnessDAGCycle                 = stderrors.New("harness production dag contains a dependency cycle")
	ErrHarnessEvidenceNotFound         = stderrors.New("harness evidence artifact not found")
	ErrHarnessResourceLeaseBusy        = stderrors.New("harness resource lease is held by another active run")
	ErrHarnessResourceLeaseNotFound    = stderrors.New("harness resource lease not found")
	ErrHarnessProtectedBranchLease     = stderrors.New("cannot acquire in-place lease on protected branch")
	ErrHarnessExperienceMemoryNotFound = stderrors.New("harness experience memory not found")
)

// HarnessResourceKeyUnityWorkspace returns the canonical mutex key for a Unity project root.
func HarnessResourceKeyUnityWorkspace(root string) string {
	return "unity:" + strings.TrimSpace(root)
}

// HarnessResourceKeyWorkspace returns the canonical mutex key for an in-place workspace root.
func HarnessResourceKeyWorkspace(root string) string {
	return "workspace:" + strings.TrimSpace(root)
}

// Unity3DStudioProfileDefaults returns the canonical ignore globs, sidecar extensions, and active process names
// for Unity 6 / Blender 5.2 / 3D Studio projects.
func Unity3DStudioProfileDefaults() (ignoreGlobs, sidecarExts, activeProcessNames []string) {
	return []string{
			"Library/**",
			"Temp/**",
			"Logs/**",
			"Obj/**",
			"UserSettings/**",
			"*.csproj",
			"*.sln",
			"*.blend1",
			"QA_Artifacts/**",
		},
		[]string{".meta"},
		[]string{
			"Unity.exe",
			"blender.exe",
			"dotnet.exe",
			"msbuild.exe",
			"uv.exe",
			"psql.exe",
		}
}

// HarnessProjectPolicy stores project-level autonomy, branch-lease, and verification profile configuration.
type HarnessProjectPolicy struct {
	ProjectID           domain.ProjectID `json:"projectId"`
	AutonomyMode        string           `json:"autonomyMode"`
	WorkspaceMode       string           `json:"workspaceMode"`
	ProtectedBranches   []string         `json:"protectedBranches"`
	VerificationProfile string           `json:"verificationProfile"`
	IgnoreGlobs         []string         `json:"ignoreGlobs"`
	AutoPairSidecarExts []string         `json:"autoPairSidecarExts"`
	ActiveProcessNames  []string         `json:"activeProcessNames"`
	MaxRedteamRounds    int              `json:"maxRedteamRounds"`
	MaxRepairIterations int              `json:"maxRepairIterations"`
	UpdatedAt           time.Time        `json:"updatedAt"`
}

// UpsertHarnessProjectPolicyInput supplies fields to create or update a project's Studio policy.
type UpsertHarnessProjectPolicyInput struct {
	ProjectID           domain.ProjectID
	AutonomyMode        string
	WorkspaceMode       string
	ProtectedBranches   []string
	VerificationProfile string
	IgnoreGlobs         []string
	AutoPairSidecarExts []string
	ActiveProcessNames  []string
	MaxRedteamRounds    int
	MaxRepairIterations int
}

// DefaultHarnessProjectPolicy returns conservative Manual Grants / Worktree defaults for a project.
func DefaultHarnessProjectPolicy(projectID domain.ProjectID) HarnessProjectPolicy {
	return HarnessProjectPolicy{
		ProjectID:           projectID,
		AutonomyMode:        HarnessAutonomyManualGrants,
		WorkspaceMode:       HarnessWorkspaceModeWorktree,
		ProtectedBranches:   []string{"main", "master"},
		VerificationProfile: HarnessVerificationProfileGeneric,
		IgnoreGlobs:         []string{},
		AutoPairSidecarExts: []string{".meta"},
		ActiveProcessNames:  []string{},
		MaxRedteamRounds:    HarnessDefaultMaxRedteamRounds,
		MaxRepairIterations: HarnessDefaultMaxRepairIterations,
	}
}

// DefaultUnity3DStudioProjectPolicy returns sensible defaults for a Unity 6 + Blender 5.2 3D game studio project.
func DefaultUnity3DStudioProjectPolicy(projectID domain.ProjectID) HarnessProjectPolicy {
	ignoreGlobs, sidecars, procs := Unity3DStudioProfileDefaults()
	return HarnessProjectPolicy{
		ProjectID:           projectID,
		AutonomyMode:        HarnessAutonomyManualGrants,
		WorkspaceMode:       HarnessWorkspaceModeInPlaceBranchLease,
		ProtectedBranches:   []string{"main", "master"},
		VerificationProfile: HarnessVerificationProfileUnity3DStudio,
		IgnoreGlobs:         ignoreGlobs,
		AutoPairSidecarExts: sidecars,
		ActiveProcessNames:  procs,
		MaxRedteamRounds:    HarnessDefaultMaxRedteamRounds,
		MaxRepairIterations: HarnessDefaultMaxRepairIterations,
	}
}

// ApplyVerificationProfileDefaults fills profile-specific empty lists (such as unity-3d-studio globs/processes)
// while always preserving main and master inside ProtectedBranches.
func ApplyVerificationProfileDefaults(p HarnessProjectPolicy) HarnessProjectPolicy {
	p.ProtectedBranches = ensureMandatoryProtectedBranches(p.ProtectedBranches)
	if len(p.AutoPairSidecarExts) == 0 {
		p.AutoPairSidecarExts = []string{".meta"}
	}
	if p.MaxRedteamRounds <= 0 {
		p.MaxRedteamRounds = HarnessDefaultMaxRedteamRounds
	}
	if p.MaxRepairIterations <= 0 {
		p.MaxRepairIterations = HarnessDefaultMaxRepairIterations
	}
	if p.VerificationProfile == HarnessVerificationProfileUnity3DStudio {
		ig, sc, procs := Unity3DStudioProfileDefaults()
		if len(p.IgnoreGlobs) == 0 {
			p.IgnoreGlobs = ig
		}
		if len(p.AutoPairSidecarExts) == 0 {
			p.AutoPairSidecarExts = sc
		}
		if len(p.ActiveProcessNames) == 0 {
			p.ActiveProcessNames = procs
		}
	}
	if p.IgnoreGlobs == nil {
		p.IgnoreGlobs = []string{}
	}
	if p.ActiveProcessNames == nil {
		p.ActiveProcessNames = []string{}
	}
	return p
}

func ensureMandatoryProtectedBranches(branches []string) []string {
	seen := make(map[string]struct{}, len(branches)+2)
	out := make([]string, 0, len(branches)+2)
	add := func(raw string) {
		trimmed := strings.TrimSpace(raw)
		if trimmed == "" {
			return
		}
		key := strings.ToLower(trimmed)
		if _, ok := seen[key]; ok {
			return
		}
		seen[key] = struct{}{}
		out = append(out, trimmed)
	}
	add("main")
	add("master")
	for _, b := range branches {
		add(b)
	}
	return out
}

// GetStoredHarnessProjectPolicy loads a stored policy row for projectID, returning found=false when unset.
func (s *Store) GetStoredHarnessProjectPolicy(ctx context.Context, projectID domain.ProjectID) (HarnessProjectPolicy, bool, error) {
	pid := strings.TrimSpace(string(projectID))
	if pid == "" {
		return HarnessProjectPolicy{}, false, errors.New("projectId is required")
	}
	return loadProjectPolicyQuery(ctx, s.readDB, pid)
}

// GetHarnessProjectPolicy loads a project's Studio policy or returns safe defaults if not yet persisted.
func (s *Store) GetHarnessProjectPolicy(ctx context.Context, projectID domain.ProjectID) (HarnessProjectPolicy, error) {
	pol, found, err := s.GetStoredHarnessProjectPolicy(ctx, projectID)
	if err != nil {
		return HarnessProjectPolicy{}, err
	}
	if !found {
		return DefaultHarnessProjectPolicy(projectID), nil
	}
	return pol, nil
}

func loadProjectPolicyQuery(ctx context.Context, qr reviewQueryRower, pid string) (HarnessProjectPolicy, bool, error) {
	var (
		p                     HarnessProjectPolicy
		rawPID                string
		protectedBranchesJSON string
		ignoreGlobsJSON       string
		sidecarsJSON          string
		activeProcsJSON       string
	)
	err := qr.QueryRowContext(ctx, `
		SELECT project_id, autonomy_mode, workspace_mode, protected_branches_json, verification_profile,
		       ignore_globs_json, auto_pair_sidecar_exts_json, active_process_names_json,
		       max_redteam_rounds, max_repair_iterations, updated_at
		FROM harness_project_policies
		WHERE project_id = ?
	`, pid).Scan(
		&rawPID,
		&p.AutonomyMode,
		&p.WorkspaceMode,
		&protectedBranchesJSON,
		&p.VerificationProfile,
		&ignoreGlobsJSON,
		&sidecarsJSON,
		&activeProcsJSON,
		&p.MaxRedteamRounds,
		&p.MaxRepairIterations,
		&p.UpdatedAt,
	)
	if err != nil {
		if stderrors.Is(err, sql.ErrNoRows) {
			return HarnessProjectPolicy{}, false, nil
		}
		return HarnessProjectPolicy{}, false, errors.Errorf("get harness project policy %s: %w", pid, err)
	}
	p.ProjectID = domain.ProjectID(rawPID)
	p.ProtectedBranches = unmarshalStringSliceOrDefault(protectedBranchesJSON, []string{"main", "master"})
	p.ProtectedBranches = ensureMandatoryProtectedBranches(p.ProtectedBranches)
	p.IgnoreGlobs = unmarshalStringSliceOrDefault(ignoreGlobsJSON, []string{})
	p.AutoPairSidecarExts = unmarshalStringSliceOrDefault(sidecarsJSON, []string{".meta"})
	p.ActiveProcessNames = unmarshalStringSliceOrDefault(activeProcsJSON, []string{})
	return p, true, nil
}

// UpsertHarnessProjectPolicy creates or updates a project's Studio policy.
func (s *Store) UpsertHarnessProjectPolicy(ctx context.Context, in UpsertHarnessProjectPolicyInput) (HarnessProjectPolicy, error) {
	pid := strings.TrimSpace(string(in.ProjectID))
	if pid == "" {
		return HarnessProjectPolicy{}, errors.New("projectId is required")
	}
	autonomy := strings.ToUpper(strings.TrimSpace(in.AutonomyMode))
	if autonomy == "" {
		autonomy = HarnessAutonomyManualGrants
	}
	if autonomy != HarnessAutonomyManualGrants && autonomy != HarnessAutonomyZeroTouchDevLease {
		return HarnessProjectPolicy{}, errors.Errorf("invalid autonomyMode %q", in.AutonomyMode)
	}
	wsMode := strings.ToUpper(strings.TrimSpace(in.WorkspaceMode))
	if wsMode == "" {
		wsMode = HarnessWorkspaceModeWorktree
	}
	if wsMode != HarnessWorkspaceModeWorktree && wsMode != HarnessWorkspaceModeInPlaceBranchLease {
		return HarnessProjectPolicy{}, errors.Errorf("invalid workspaceMode %q", in.WorkspaceMode)
	}
	profile := strings.ToLower(strings.TrimSpace(in.VerificationProfile))
	if profile == "" {
		profile = HarnessVerificationProfileGeneric
	}
	switch profile {
	case HarnessVerificationProfileGeneric, HarnessVerificationProfileWeb, HarnessVerificationProfileGoDaemon, HarnessVerificationProfileUnity3DStudio:
	default:
		return HarnessProjectPolicy{}, errors.Errorf("invalid verificationProfile %q", in.VerificationProfile)
	}

	now := time.Now().UTC().Truncate(time.Millisecond)
	pol := ApplyVerificationProfileDefaults(HarnessProjectPolicy{
		ProjectID:           domain.ProjectID(pid),
		AutonomyMode:        autonomy,
		WorkspaceMode:       wsMode,
		ProtectedBranches:   normalizeStringSlice(in.ProtectedBranches),
		VerificationProfile: profile,
		IgnoreGlobs:         normalizeStringSlice(in.IgnoreGlobs),
		AutoPairSidecarExts: normalizeStringSlice(in.AutoPairSidecarExts),
		ActiveProcessNames:  normalizeStringSlice(in.ActiveProcessNames),
		MaxRedteamRounds:    in.MaxRedteamRounds,
		MaxRepairIterations: in.MaxRepairIterations,
		UpdatedAt:           now,
	})

	protBytes, _ := json.Marshal(pol.ProtectedBranches)
	ignoreBytes, _ := json.Marshal(pol.IgnoreGlobs)
	sidecarBytes, _ := json.Marshal(pol.AutoPairSidecarExts)
	procBytes, _ := json.Marshal(pol.ActiveProcessNames)

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return HarnessProjectPolicy{}, errors.Errorf("begin upsert harness project policy tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	_, err = tx.ExecContext(ctx, `
		INSERT INTO harness_project_policies (
			project_id, autonomy_mode, workspace_mode, protected_branches_json, verification_profile,
			ignore_globs_json, auto_pair_sidecar_exts_json, active_process_names_json,
			max_redteam_rounds, max_repair_iterations, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(project_id) DO UPDATE SET
			autonomy_mode = excluded.autonomy_mode,
			workspace_mode = excluded.workspace_mode,
			protected_branches_json = excluded.protected_branches_json,
			verification_profile = excluded.verification_profile,
			ignore_globs_json = excluded.ignore_globs_json,
			auto_pair_sidecar_exts_json = excluded.auto_pair_sidecar_exts_json,
			active_process_names_json = excluded.active_process_names_json,
			max_redteam_rounds = excluded.max_redteam_rounds,
			max_repair_iterations = excluded.max_repair_iterations,
			updated_at = excluded.updated_at
	`, pid, pol.AutonomyMode, pol.WorkspaceMode, string(protBytes), pol.VerificationProfile,
		string(ignoreBytes), string(sidecarBytes), string(procBytes),
		pol.MaxRedteamRounds, pol.MaxRepairIterations, now)
	if err != nil {
		return HarnessProjectPolicy{}, errors.Errorf("upsert harness project policy %s: %w", pid, err)
	}
	cdcPayload := map[string]any{
		"kind":      "harness_studio_policy_updated",
		"projectId": pid,
		"policy":    pol,
	}
	if _, err := insertProjectHarnessChangeLogTx(ctx, tx, pid, ChangeLogEventHarnessDAGUpdated, cdcPayload, now); err != nil {
		return HarnessProjectPolicy{}, err
	}
	if err := tx.Commit(); err != nil {
		return HarnessProjectPolicy{}, errors.Errorf("commit upsert harness project policy %s: %w", pid, err)
	}
	return pol, nil
}

func unmarshalStringSliceOrDefault(raw string, def []string) []string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return def
	}
	var out []string
	if err := json.Unmarshal([]byte(trimmed), &out); err != nil || out == nil {
		return def
	}
	return out
}

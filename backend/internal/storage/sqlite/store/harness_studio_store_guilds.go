package store

import (
	"context"
	"database/sql"
	"encoding/json"
	stderrors "errors"
	"fmt"
	"strings"
	"time"

	"github.com/aoagents/agent-orchestrator/backend/internal/errors"
)

// HarnessStudioGuild stores scoped write globs, MCP allowlist, required evidence, mutex defaults,
// anti-mock rules, and model routing for a Studio Guild (or declarative Domain Pack guild).
type HarnessStudioGuild struct {
	ScopeType             string    `json:"scopeType"`
	ScopeID               string    `json:"scopeId"`
	GuildID               string    `json:"guildId"`
	PackID                string    `json:"packId,omitempty"`
	DepartmentNo          int       `json:"departmentNo"`
	DisplayName           string    `json:"displayName"`
	AllowedWriteGlobs     []string  `json:"allowedWriteGlobs"`
	AllowedMCPServers     []string  `json:"allowedMcpServers"`
	RequiredEvidenceKinds []string  `json:"requiredEvidenceKinds"`
	DefaultMutexKeys      []string  `json:"defaultMutexKeys"`
	AntiMockRules         []string  `json:"antiMockRules"`
	Provider              string    `json:"provider"`
	Model                 string    `json:"model"`
	Effort                string    `json:"effort"`
	Fallbacks             []string  `json:"fallbacks"`
	UpdatedAt             time.Time `json:"updatedAt"`
}

// UpsertHarnessStudioGuildInput supplies fields to create or override a Studio Guild profile at APP, PROJECT, or SESSION scope.
type UpsertHarnessStudioGuildInput struct {
	ScopeType             string
	ScopeID               string
	GuildID               string
	PackID                string
	DepartmentNo          int
	DisplayName           string
	AllowedWriteGlobs     []string
	AllowedMCPServers     []string
	RequiredEvidenceKinds []string
	DefaultMutexKeys      []string
	AntiMockRules         []string
	Provider              string
	Model                 string
	Effort                string
	Fallbacks             []string
}

// CanonicalHarnessStudioGuilds returns the 12 canonical Studio Guild definitions (departments 01..12).
func CanonicalHarnessStudioGuilds() []HarnessStudioGuild {
	base := time.Date(2026, 12, 18, 0, 0, 0, 0, time.UTC)
	return []HarnessStudioGuild{
		{
			ScopeType:             HarnessRoleScopeApp,
			ScopeID:               HarnessAppScopeDefaultID,
			GuildID:               HarnessGuildDesignEconomy,
			DepartmentNo:          1,
			DisplayName:           "01 - Game Design & Economy",
			AllowedWriteGlobs:     []string{"Assets/Data/Design/**", "Assets/Data/Economy/**", "Assets/ScriptableObjects/Design/**", "docs/design/**"},
			AllowedMCPServers:     []string{"ao"},
			RequiredEvidenceKinds: []string{},
			DefaultMutexKeys:      []string{},
			AntiMockRules:         []string{"no_hardcoded_magic_economy_constants", "deterministic_economy_balance_tables"},
			Fallbacks:             []string{},
			UpdatedAt:             base,
		},
		{
			ScopeType:             HarnessRoleScopeApp,
			ScopeID:               HarnessAppScopeDefaultID,
			GuildID:               HarnessGuildConceptArt,
			DepartmentNo:          2,
			DisplayName:           "02 - Concept Art & Art Direction",
			AllowedWriteGlobs:     []string{"Assets/Art/Concept/**", "Assets/Textures/Concept/**", "docs/art/**"},
			AllowedMCPServers:     []string{"ao", "genai-3d", "3d-qa-inspector"},
			RequiredEvidenceKinds: []string{HarnessEvidenceContactSheet6View},
			DefaultMutexKeys:      []string{HarnessResourceKeyGPUHost},
			AntiMockRules:         []string{"no_placeholder_solid_color_textures", "require_reference_turnaround_sheet"},
			Fallbacks:             []string{},
			UpdatedAt:             base,
		},
		{
			ScopeType:             HarnessRoleScopeApp,
			ScopeID:               HarnessAppScopeDefaultID,
			GuildID:               HarnessGuild3DTechArt,
			DepartmentNo:          3,
			DisplayName:           "03 - 3D Modeling & Tech-Art",
			AllowedWriteGlobs:     []string{"Assets/Art/Models/**", "Assets/Art/Meshes/**", "Assets/Art/Materials/**", "Assets/Art/Textures/**", "Assets/Prefabs/Environment/**", "Assets/Prefabs/Props/**", "SourceArt/Blender/**"},
			AllowedMCPServers:     []string{"ao", "blender-antigravity", "blender-lab-live", "genai-3d", "3d-qa-inspector", "unity-antigravity-v2"},
			RequiredEvidenceKinds: []string{HarnessEvidenceContactSheet6View, HarnessEvidenceWireframe, HarnessEvidenceUVChecker, HarnessEvidenceBlenderViewport8View},
			DefaultMutexKeys:      []string{HarnessResourceKeyGPUHost, HarnessResourceKeyBlenderHost},
			AntiMockRules:         []string{"no_primitive_placeholder_meshes", "manifold_uv_non_overlapping_verified", "quarantine_glb_provenance_required"},
			Fallbacks:             []string{},
			UpdatedAt:             base,
		},
		{
			ScopeType:             HarnessRoleScopeApp,
			ScopeID:               HarnessAppScopeDefaultID,
			GuildID:               HarnessGuildRigAnim,
			DepartmentNo:          4,
			DisplayName:           "04 - Rigging & Combat Animation",
			AllowedWriteGlobs:     []string{"Assets/Art/Animations/**", "Assets/Art/Rigs/**", "Assets/Animators/**", "Assets/Data/Combat/**", "SourceArt/Rigs/**"},
			AllowedMCPServers:     []string{"ao", "blender-antigravity", "blender-lab-live", "3d-qa-inspector", "unity-antigravity-v2"},
			RequiredEvidenceKinds: []string{HarnessEvidenceBlenderViewport8View, HarnessEvidenceURPFilmstrip8Frame},
			DefaultMutexKeys:      []string{HarnessResourceKeyGPUHost, HarnessResourceKeyBlenderHost},
			AntiMockRules:         []string{"combat_windows_exact_provenance_match", "no_static_zero_keyframe_clips"},
			Fallbacks:             []string{},
			UpdatedAt:             base,
		},
		{
			ScopeType:             HarnessRoleScopeApp,
			ScopeID:               HarnessAppScopeDefaultID,
			GuildID:               HarnessGuildVFXRendering,
			DepartmentNo:          5,
			DisplayName:           "05 - VFX, Shaders & URP Rendering",
			AllowedWriteGlobs:     []string{"Assets/Shaders/**", "Assets/Art/VFX/**", "Assets/Art/Shaders/**", "Assets/Settings/URP/**", "Assets/Materials/VFX/**"},
			AllowedMCPServers:     []string{"ao", "unity-antigravity-v2", "3d-qa-inspector"},
			RequiredEvidenceKinds: []string{HarnessEvidenceURPFilmstrip8Frame, HarnessEvidenceVRAMFPSProfile},
			DefaultMutexKeys:      []string{HarnessResourceKeyGPUHost},
			AntiMockRules:         []string{"offscreen_urp_camera_compile_verified", "no_pink_error_shader_fallback"},
			Fallbacks:             []string{},
			UpdatedAt:             base,
		},
		{
			ScopeType:             HarnessRoleScopeApp,
			ScopeID:               HarnessAppScopeDefaultID,
			GuildID:               HarnessGuildAudio,
			DepartmentNo:          6,
			DisplayName:           "06 - Audio, SFX & Combat Sync",
			AllowedWriteGlobs:     []string{"Assets/Audio/**", "Assets/Data/Audio/**", "Assets/Scripts/Audio/**"},
			AllowedMCPServers:     []string{"ao", "unity-antigravity-v2"},
			RequiredEvidenceKinds: []string{HarnessEvidenceAudioSyncReport},
			DefaultMutexKeys:      []string{},
			AntiMockRules:         []string{"no_silent_zero_amplitude_wav", "combat_hit_sfx_offset_within_tolerance_ms"},
			Fallbacks:             []string{},
			UpdatedAt:             base,
		},
		{
			ScopeType:             HarnessRoleScopeApp,
			ScopeID:               HarnessAppScopeDefaultID,
			GuildID:               HarnessGuildGameplayUI,
			DepartmentNo:          7,
			DisplayName:           "07 - Gameplay Systems & UI",
			AllowedWriteGlobs:     []string{"Assets/Scripts/Gameplay/**", "Assets/Scripts/UI/**", "Assets/UI/**", "Assets/Scenes/**", "Assets/Prefabs/UI/**", "Assets/Prefabs/Gameplay/**", "Assets/Tests/EditMode/**", "Assets/Tests/PlayMode/**"},
			AllowedMCPServers:     []string{"ao", "unity-antigravity-v2", "cua"},
			RequiredEvidenceKinds: []string{HarnessEvidencePlaymodeScreenshot},
			DefaultMutexKeys:      []string{HarnessResourceKeyGPUHost},
			AntiMockRules:         []string{"no_mock_in_playmode_tests", "no_skipped_or_ignored_tests", "real_input_system_interaction_required"},
			Fallbacks:             []string{},
			UpdatedAt:             base,
		},
		{
			ScopeType:             HarnessRoleScopeApp,
			ScopeID:               HarnessAppScopeDefaultID,
			GuildID:               HarnessGuildNetcodeBackend,
			DepartmentNo:          8,
			DisplayName:           "08 - Netcode, Persistence & Backend",
			AllowedWriteGlobs:     []string{"Assets/Scripts/Networking/**", "Assets/Scripts/Persistence/**", "Backend/**", "Server/**", "backend/**", "Assets/Tests/Netcode/**"},
			AllowedMCPServers:     []string{"ao", "unity-antigravity-v2"},
			RequiredEvidenceKinds: []string{HarnessEvidenceACIDRaceReport},
			DefaultMutexKeys:      []string{},
			AntiMockRules:         []string{"no_in_memory_fake_db_in_live_uat", "serializable_16thread_acid_race_required"},
			Fallbacks:             []string{},
			UpdatedAt:             base,
		},
		{
			ScopeType:             HarnessRoleScopeApp,
			ScopeID:               HarnessAppScopeDefaultID,
			GuildID:               HarnessGuildPipelineTooling,
			DepartmentNo:          9,
			DisplayName:           "09 - Pipeline, Build & Verification Tooling",
			AllowedWriteGlobs:     []string{"Assets/Editor/**", "Tools/**", "scripts/**", ".harness/gates/**", "Packages/**"},
			AllowedMCPServers:     []string{"ao", "unity-antigravity-v2", "blender-antigravity", "3d-qa-inspector"},
			RequiredEvidenceKinds: []string{},
			DefaultMutexKeys:      []string{},
			AntiMockRules:         []string{"warnings_as_errors_clean_build", "no_disabled_ci_gates"},
			Fallbacks:             []string{},
			UpdatedAt:             base,
		},
		{
			ScopeType:             HarnessRoleScopeApp,
			ScopeID:               HarnessAppScopeDefaultID,
			GuildID:               HarnessGuildQAPerfRedTeam,
			DepartmentNo:          10,
			DisplayName:           "10 - Multimodal QA, Perf & Black-Box Red-Team",
			AllowedWriteGlobs:     []string{"READ_ONLY"},
			AllowedMCPServers:     []string{"ao", "3d-qa-inspector", "unity-antigravity-v2", "cua"},
			RequiredEvidenceKinds: []string{"test_report"},
			DefaultMutexKeys:      []string{HarnessResourceKeyGPUHost},
			AntiMockRules:         []string{"strict_read_only_verifier", "reproducible_poc_required_for_redteam_fail", "independent_sha256_evidence_check"},
			Fallbacks:             []string{},
			UpdatedAt:             base,
		},
		{
			ScopeType:             HarnessRoleScopeApp,
			ScopeID:               HarnessAppScopeDefaultID,
			GuildID:               HarnessGuildL10nLiveOps,
			DepartmentNo:          11,
			DisplayName:           "11 - Localization, Telemetry & LiveOps",
			AllowedWriteGlobs:     []string{"Assets/Localization/**", "Assets/StreamingAssets/Localization/**", "Assets/Data/LiveOps/**", "Localization/**"},
			AllowedMCPServers:     []string{"ao", "unity-antigravity-v2"},
			RequiredEvidenceKinds: []string{HarnessEvidencePlaymodeScreenshot},
			DefaultMutexKeys:      []string{},
			AntiMockRules:         []string{"no_missing_locale_keys", "valid_utf8_no_placeholder_lorem"},
			Fallbacks:             []string{},
			UpdatedAt:             base,
		},
		{
			ScopeType:             HarnessRoleScopeApp,
			ScopeID:               HarnessAppScopeDefaultID,
			GuildID:               HarnessGuildHarnessMeta,
			DepartmentNo:          12,
			DisplayName:           "12 - Harness Architecture & Experience Distillation",
			AllowedWriteGlobs:     []string{".harness/**", ".agents/**", "docs/owner_review/**"},
			AllowedMCPServers:     []string{"ao"},
			RequiredEvidenceKinds: []string{},
			DefaultMutexKeys:      []string{},
			AntiMockRules:         []string{"preserve_pol02_and_protected_branches", "evidence_backed_experience_distillation"},
			Fallbacks:             []string{},
			UpdatedAt:             base,
		},
	}
}

// CanonicalHarnessStudioGuildByID looks up one of the 12 canonical Studio Guild templates by guildID.
func CanonicalHarnessStudioGuildByID(guildID string) (HarnessStudioGuild, bool) {
	norm := strings.ToLower(strings.TrimSpace(guildID))
	for _, g := range CanonicalHarnessStudioGuilds() {
		if g.GuildID == norm {
			return g, true
		}
	}
	return HarnessStudioGuild{}, false
}

// SeedDefaultHarnessStudioGuilds ensures all 12 canonical APP-scope guilds exist in harness_studio_guilds without overwriting user overrides.
func (s *Store) SeedDefaultHarnessStudioGuilds(ctx context.Context) error {
	// Match the exact JSON seeded by migration 20261218140217516, including order and case.
	legacyGlobs := map[string]string{
		HarnessGuildDesignEconomy:  `["Assets/Data/Design/**","Assets/Data/Economy/**","Assets/ScriptableObjects/Design/**","docs/design/**","Contracts/Economy/**"]`,
		HarnessGuildAudio:          `["Assets/Audio/**","Assets/Data/Audio/**","Assets/Scripts/Audio/**","Tools/Verification/audio_*"]`,
		HarnessGuildNetcodeBackend: `["Assets/Scripts/Netcode/**","Assets/Scripts/Persistence/**","Backend/**","Server/**","backend/**","Assets/Tests/Netcode/**"]`,
		HarnessGuildHarnessMeta:    `[".harness/**",".agents/**","docs/owner_review/**","Contracts/**"]`,
	}
	now := time.Now().UTC().Truncate(time.Millisecond)
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return errors.Errorf("begin seed default studio guilds tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	// WARNING: Only the exact APP defaults can be upgraded. Project, session
	// and customized evidence lists must survive a restart unchanged.
	updatedEvidence, evidenceError := scanStudioGuild(tx.QueryRowContext(ctx, `
		UPDATE harness_studio_guilds SET required_evidence_kinds_json = '["test_report"]'
		WHERE scope_type = 'APP' AND scope_id = ? AND guild_id = ?
		AND required_evidence_kinds_json IN ('["playmode_screenshot","vram_fps_profile","redteam_poc"]','["test_report","redteam_poc"]')
		RETURNING `+harnessStudioGuildColumns, HarnessAppScopeDefaultID, HarnessGuildQAPerfRedTeam))
	if evidenceError != nil && !stderrors.Is(evidenceError, sql.ErrNoRows) {
		return errors.Errorf("upgrade QA evidence requirements: %w", evidenceError)
	}
	publishEvidence := evidenceError == nil
	for _, g := range CanonicalHarnessStudioGuilds() {
		wBytes, _ := json.Marshal(g.AllowedWriteGlobs)
		mBytes, _ := json.Marshal(g.AllowedMCPServers)
		eBytes, _ := json.Marshal(g.RequiredEvidenceKinds)
		kBytes, _ := json.Marshal(g.DefaultMutexKeys)
		aBytes, _ := json.Marshal(g.AntiMockRules)
		fBytes, _ := json.Marshal(g.Fallbacks)
		if _, err := tx.ExecContext(ctx, `
			INSERT OR IGNORE INTO harness_studio_guilds (
				scope_type, scope_id, guild_id, department_no, display_name,
				allowed_write_globs_json, allowed_mcp_servers_json, required_evidence_kinds_json,
				default_mutex_keys_json, anti_mock_rules_json,
				provider, model, effort, fallbacks_json, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		`, g.ScopeType, g.ScopeID, g.GuildID, g.DepartmentNo, g.DisplayName,
			string(wBytes), string(mBytes), string(eBytes), string(kBytes), string(aBytes),
			g.Provider, g.Model, g.Effort, string(fBytes), now); err != nil {
			return errors.Errorf("seed studio guild %s: %w", g.GuildID, err)
		}
		legacy, ok := legacyGlobs[g.GuildID]
		if !ok {
			continue
		}
		updated, err := scanStudioGuild(tx.QueryRowContext(ctx, `
			UPDATE harness_studio_guilds SET allowed_write_globs_json = ?
			WHERE scope_type = 'APP' AND scope_id = ? AND guild_id = ? AND allowed_write_globs_json = ?
			RETURNING `+harnessStudioGuildColumns, string(wBytes), HarnessAppScopeDefaultID, g.GuildID, legacy))
		if stderrors.Is(err, sql.ErrNoRows) {
			continue
		}
		if err != nil {
			return errors.Errorf("upgrade legacy studio guild %s: %w", g.GuildID, err)
		}
		payload := map[string]any{
			"kind": "harness_studio_guild_updated", "scopeType": updated.ScopeType,
			"scopeId": updated.ScopeID, "guildId": updated.GuildID, "guild": updated,
		}
		// Coalesce simultaneous default changes into one guild-list refresh.
		if publishEvidence {
			payload["updatedEvidenceGuild"] = updatedEvidence
			publishEvidence = false
		}
		if _, err := insertProjectHarnessChangeLogTx(ctx, tx, updated.ScopeID, ChangeLogEventHarnessDAGUpdated, payload, now); err != nil {
			return err
		}
	}
	if publishEvidence {
		payload := map[string]any{
			"kind": "harness_studio_guild_updated", "scopeType": updatedEvidence.ScopeType,
			"scopeId": updatedEvidence.ScopeID, "guildId": updatedEvidence.GuildID, "guild": updatedEvidence,
		}
		_, publishError := insertProjectHarnessChangeLogTx(ctx, tx, updatedEvidence.ScopeID, ChangeLogEventHarnessDAGUpdated, payload, now)
		if publishError != nil {
			return publishError
		}
	}
	return tx.Commit()
}

const harnessStudioGuildColumns = `scope_type, scope_id, guild_id, pack_id, department_no, display_name,
	allowed_write_globs_json, allowed_mcp_servers_json, required_evidence_kinds_json,
	default_mutex_keys_json, anti_mock_rules_json, provider, model, effort, fallbacks_json, updated_at`

// UpsertHarnessStudioGuild creates or updates a Studio Guild configuration at APP, PROJECT, or SESSION scope.
func (s *Store) UpsertHarnessStudioGuild(ctx context.Context, in UpsertHarnessStudioGuildInput) (HarnessStudioGuild, error) {
	scopeType := normalizeRoleScopeType(in.ScopeType)
	scopeID := normalizeRoleScopeID(scopeType, in.ScopeID)
	guildID := strings.ToLower(strings.TrimSpace(in.GuildID))
	packID := strings.ToLower(strings.TrimSpace(in.PackID))
	if scopeType == "" || guildID == "" {
		return HarnessStudioGuild{}, errors.New("scopeType and guildId are required")
	}
	if scopeType != HarnessRoleScopeApp && scopeID == "" {
		return HarnessStudioGuild{}, errors.Errorf("scopeId is required for scopeType %s", scopeType)
	}

	canonical, hasCanonical := CanonicalHarnessStudioGuildByID(guildID)
	deptNo := in.DepartmentNo
	if deptNo <= 0 && hasCanonical {
		deptNo = canonical.DepartmentNo
	}
	if deptNo < 1 {
		return HarnessStudioGuild{}, errors.Errorf("departmentNo must be >= 1 (got %d)", deptNo)
	}
	displayName := strings.TrimSpace(in.DisplayName)
	if displayName == "" && hasCanonical {
		displayName = canonical.DisplayName
	}
	if displayName == "" {
		displayName = guildID
	}

	writeGlobs := normalizeStringSlice(in.AllowedWriteGlobs)
	if len(writeGlobs) == 0 && in.AllowedWriteGlobs == nil && hasCanonical {
		writeGlobs = canonical.AllowedWriteGlobs
	}
	for _, glob := range writeGlobs {
		if isWildcardRootPattern(glob) {
			return HarnessStudioGuild{}, fmt.Errorf("%w: guild %s cannot allow wildcard root %q", ErrHarnessGrantScopeUnbounded, guildID, glob)
		}
	}
	mcpServers := normalizeStringSlice(in.AllowedMCPServers)
	if len(mcpServers) == 0 && in.AllowedMCPServers == nil && hasCanonical {
		mcpServers = canonical.AllowedMCPServers
	}
	evKinds := normalizeStringSlice(in.RequiredEvidenceKinds)
	if len(evKinds) == 0 && in.RequiredEvidenceKinds == nil && hasCanonical {
		evKinds = canonical.RequiredEvidenceKinds
	}
	mutexKeys := normalizeStringSlice(in.DefaultMutexKeys)
	if len(mutexKeys) == 0 && in.DefaultMutexKeys == nil && hasCanonical {
		mutexKeys = canonical.DefaultMutexKeys
	}
	antiMock := normalizeStringSlice(in.AntiMockRules)
	if len(antiMock) == 0 && in.AntiMockRules == nil && hasCanonical {
		antiMock = canonical.AntiMockRules
	}
	fallbacks := normalizeStringSlice(in.Fallbacks)

	wBytes, _ := json.Marshal(writeGlobs)
	mBytes, _ := json.Marshal(mcpServers)
	eBytes, _ := json.Marshal(evKinds)
	kBytes, _ := json.Marshal(mutexKeys)
	aBytes, _ := json.Marshal(antiMock)
	fBytes, _ := json.Marshal(fallbacks)
	now := time.Now().UTC().Truncate(time.Millisecond)

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.BeginTx(ctx, nil)
	if err != nil {
		return HarnessStudioGuild{}, errors.Errorf("begin upsert harness studio guild tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	_, err = tx.ExecContext(ctx, `
		INSERT INTO harness_studio_guilds (
			scope_type, scope_id, guild_id, pack_id, department_no, display_name,
			allowed_write_globs_json, allowed_mcp_servers_json, required_evidence_kinds_json,
			default_mutex_keys_json, anti_mock_rules_json,
			provider, model, effort, fallbacks_json, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(scope_type, scope_id, guild_id) DO UPDATE SET
			pack_id = excluded.pack_id,
			department_no = excluded.department_no,
			display_name = excluded.display_name,
			allowed_write_globs_json = excluded.allowed_write_globs_json,
			allowed_mcp_servers_json = excluded.allowed_mcp_servers_json,
			required_evidence_kinds_json = excluded.required_evidence_kinds_json,
			default_mutex_keys_json = excluded.default_mutex_keys_json,
			anti_mock_rules_json = excluded.anti_mock_rules_json,
			provider = excluded.provider,
			model = excluded.model,
			effort = excluded.effort,
			fallbacks_json = excluded.fallbacks_json,
			updated_at = excluded.updated_at
	`, scopeType, scopeID, guildID, packID, deptNo, displayName,
		string(wBytes), string(mBytes), string(eBytes), string(kBytes), string(aBytes),
		strings.TrimSpace(in.Provider), strings.TrimSpace(in.Model), strings.TrimSpace(in.Effort), string(fBytes), now)
	if err != nil {
		return HarnessStudioGuild{}, errors.Errorf("upsert harness studio guild %s/%s/%s: %w", scopeType, scopeID, guildID, err)
	}

	result := HarnessStudioGuild{
		ScopeType:             scopeType,
		ScopeID:               scopeID,
		GuildID:               guildID,
		PackID:                packID,
		DepartmentNo:          deptNo,
		DisplayName:           displayName,
		AllowedWriteGlobs:     writeGlobs,
		AllowedMCPServers:     mcpServers,
		RequiredEvidenceKinds: evKinds,
		DefaultMutexKeys:      mutexKeys,
		AntiMockRules:         antiMock,
		Provider:              strings.TrimSpace(in.Provider),
		Model:                 strings.TrimSpace(in.Model),
		Effort:                strings.TrimSpace(in.Effort),
		Fallbacks:             fallbacks,
		UpdatedAt:             now,
	}

	cdcPayload := map[string]any{
		"kind":      "harness_studio_guild_updated",
		"scopeType": result.ScopeType,
		"scopeId":   result.ScopeID,
		"guildId":   result.GuildID,
		"guild":     result,
	}
	if scopeType == HarnessRoleScopeSession {
		if _, err := insertSessionOrProjectHarnessChangeLogTx(ctx, tx, HarnessAppScopeDefaultID, scopeID, ChangeLogEventHarnessDAGUpdated, cdcPayload, now); err != nil {
			return HarnessStudioGuild{}, err
		}
	} else {
		if _, err := insertProjectHarnessChangeLogTx(ctx, tx, scopeID, ChangeLogEventHarnessDAGUpdated, cdcPayload, now); err != nil {
			return HarnessStudioGuild{}, err
		}
	}
	if err := tx.Commit(); err != nil {
		return HarnessStudioGuild{}, errors.Errorf("commit upsert harness studio guild %s/%s/%s: %w", scopeType, scopeID, guildID, err)
	}
	return result, nil
}

// GetHarnessStudioGuild loads an exact scoped Studio Guild row.
func (s *Store) GetHarnessStudioGuild(ctx context.Context, scopeType, scopeID, guildID string) (HarnessStudioGuild, error) {
	st := normalizeRoleScopeType(scopeType)
	sid := normalizeRoleScopeID(st, scopeID)
	gid := strings.ToLower(strings.TrimSpace(guildID))
	row := s.readDB.QueryRowContext(ctx, `
		SELECT `+harnessStudioGuildColumns+`
		FROM harness_studio_guilds
		WHERE scope_type = ? AND scope_id = ? AND guild_id = ?
	`, st, sid, gid)
	g, err := scanStudioGuild(row)
	if err != nil {
		if stderrors.Is(err, sql.ErrNoRows) {
			return HarnessStudioGuild{}, ErrHarnessStudioGuildNotFound
		}
		return HarnessStudioGuild{}, errors.Errorf("get harness studio guild %s/%s/%s: %w", st, sid, gid, err)
	}
	return g, nil
}

// ListHarnessStudioGuilds lists stored Studio Guild rows optionally filtered by scopeType and scopeID.
func (s *Store) ListHarnessStudioGuilds(ctx context.Context, scopeType, scopeID string) ([]HarnessStudioGuild, error) {
	st := normalizeRoleScopeType(scopeType)
	sid := strings.TrimSpace(scopeID)
	if st == HarnessRoleScopeApp && sid == "" {
		sid = HarnessAppScopeDefaultID
	}

	var (
		q    strings.Builder
		args []any
	)
	q.WriteString(`SELECT ` + harnessStudioGuildColumns + ` FROM harness_studio_guilds WHERE 1=1`)
	if st != "" {
		q.WriteString(` AND scope_type = ?`)
		args = append(args, st)
	}
	if sid != "" {
		q.WriteString(` AND scope_id = ?`)
		args = append(args, sid)
	}
	q.WriteString(` ORDER BY scope_type ASC, scope_id ASC, department_no ASC, guild_id ASC`)

	rows, err := s.readDB.QueryContext(ctx, q.String(), args...)
	if err != nil {
		return nil, errors.Errorf("list harness studio guilds: %w", err)
	}
	defer rows.Close()

	var out []HarnessStudioGuild
	for rows.Next() {
		g, scanErr := scanStudioGuild(rows)
		if scanErr != nil {
			return nil, errors.Errorf("scan harness studio guild: %w", scanErr)
		}
		out = append(out, g)
	}
	if err := rows.Err(); err != nil {
		return nil, errors.Errorf("iterate harness studio guilds: %w", err)
	}
	return out, nil
}

// ResolveHarnessStudioGuild resolves the effective Studio Guild profile across Canonical -> APP -> PROJECT -> SESSION.
func (s *Store) ResolveHarnessStudioGuild(ctx context.Context, projectID, sessionID, guildID string) (HarnessStudioGuild, error) {
	return resolveStudioGuildQuery(ctx, s.readDB, projectID, sessionID, guildID)
}

// ListEffectiveHarnessStudioGuilds returns all 12 canonical Studio Guilds (01..12) resolved for projectID/sessionID.
func (s *Store) ListEffectiveHarnessStudioGuilds(ctx context.Context, projectID, sessionID string) ([]HarnessStudioGuild, error) {
	canonical := CanonicalHarnessStudioGuilds()
	out := make([]HarnessStudioGuild, 0, len(canonical))
	for _, base := range canonical {
		resolved, err := resolveStudioGuildQuery(ctx, s.readDB, projectID, sessionID, base.GuildID)
		if err != nil {
			return nil, err
		}
		out = append(out, resolved)
	}
	return out, nil
}

func resolveStudioGuildQuery(ctx context.Context, q roleConfigQuerier, projectID, sessionID, guildID string) (HarnessStudioGuild, error) {
	normGuild := strings.ToLower(strings.TrimSpace(guildID))
	if normGuild == "" {
		return HarnessStudioGuild{}, errors.New("guildId is required")
	}

	resolved, found := CanonicalHarnessStudioGuildByID(normGuild)
	type scopeTarget struct {
		scopeType string
		scopeID   string
	}
	targets := []scopeTarget{
		{scopeType: HarnessRoleScopeApp, scopeID: HarnessAppScopeDefaultID},
	}
	if pid := strings.TrimSpace(projectID); pid != "" {
		targets = append(targets, scopeTarget{scopeType: HarnessRoleScopeProject, scopeID: pid})
	}
	if sid := strings.TrimSpace(sessionID); sid != "" {
		targets = append(targets, scopeTarget{scopeType: HarnessRoleScopeSession, scopeID: sid})
	}

	for _, t := range targets {
		row := q.QueryRowContext(ctx, `
			SELECT `+harnessStudioGuildColumns+`
			FROM harness_studio_guilds
			WHERE scope_type = ? AND scope_id = ? AND guild_id = ?
		`, t.scopeType, t.scopeID, normGuild)
		cfg, err := scanStudioGuild(row)
		if err != nil {
			if stderrors.Is(err, sql.ErrNoRows) {
				continue
			}
			return HarnessStudioGuild{}, errors.Errorf("resolve studio guild %s/%s/%s: %w", t.scopeType, t.scopeID, normGuild, err)
		}
		if !found {
			resolved = cfg
			found = true
			continue
		}
		resolved.ScopeType = cfg.ScopeType
		resolved.ScopeID = cfg.ScopeID
		if cfg.PackID != "" {
			resolved.PackID = cfg.PackID
		}
		resolved.DepartmentNo = cfg.DepartmentNo
		if cfg.DisplayName != "" {
			resolved.DisplayName = cfg.DisplayName
		}
		if len(cfg.AllowedWriteGlobs) > 0 {
			resolved.AllowedWriteGlobs = cfg.AllowedWriteGlobs
		}
		if len(cfg.AllowedMCPServers) > 0 {
			resolved.AllowedMCPServers = cfg.AllowedMCPServers
		}
		if len(cfg.RequiredEvidenceKinds) > 0 {
			resolved.RequiredEvidenceKinds = cfg.RequiredEvidenceKinds
		}
		if len(cfg.DefaultMutexKeys) > 0 {
			resolved.DefaultMutexKeys = cfg.DefaultMutexKeys
		}
		if len(cfg.AntiMockRules) > 0 {
			resolved.AntiMockRules = cfg.AntiMockRules
		}
		resolved.UpdatedAt = cfg.UpdatedAt
		if cfg.Provider != "" {
			if !strings.EqualFold(strings.TrimSpace(cfg.Provider), strings.TrimSpace(resolved.Provider)) {
				resolved.Provider = cfg.Provider
				resolved.Model = cfg.Model
				resolved.Effort = cfg.Effort
				resolved.Fallbacks = cfg.Fallbacks
				continue
			}
			resolved.Provider = cfg.Provider
		}
		if cfg.Model != "" {
			resolved.Model = cfg.Model
		}
		if cfg.Effort != "" {
			resolved.Effort = cfg.Effort
		}
		if len(cfg.Fallbacks) > 0 {
			resolved.Fallbacks = cfg.Fallbacks
		}
	}

	if !found {
		return HarnessStudioGuild{}, ErrHarnessStudioGuildNotFound
	}
	return resolved, nil
}

func scanStudioGuild(scanner reviewScanner) (HarnessStudioGuild, error) {
	var (
		g             HarnessStudioGuild
		writeJSON     string
		mcpJSON       string
		evidenceJSON  string
		mutexJSON     string
		antiMockJSON  string
		fallbacksJSON string
	)
	if err := scanner.Scan(
		&g.ScopeType,
		&g.ScopeID,
		&g.GuildID,
		&g.PackID,
		&g.DepartmentNo,
		&g.DisplayName,
		&writeJSON,
		&mcpJSON,
		&evidenceJSON,
		&mutexJSON,
		&antiMockJSON,
		&g.Provider,
		&g.Model,
		&g.Effort,
		&fallbacksJSON,
		&g.UpdatedAt,
	); err != nil {
		return HarnessStudioGuild{}, err
	}
	g.AllowedWriteGlobs = unmarshalStringSliceOrDefault(writeJSON, []string{})
	g.AllowedMCPServers = unmarshalStringSliceOrDefault(mcpJSON, []string{})
	g.RequiredEvidenceKinds = unmarshalStringSliceOrDefault(evidenceJSON, []string{})
	g.DefaultMutexKeys = unmarshalStringSliceOrDefault(mutexJSON, []string{})
	g.AntiMockRules = unmarshalStringSliceOrDefault(antiMockJSON, []string{})
	g.Fallbacks = unmarshalStringSliceOrDefault(fallbacksJSON, []string{})
	return g, nil
}

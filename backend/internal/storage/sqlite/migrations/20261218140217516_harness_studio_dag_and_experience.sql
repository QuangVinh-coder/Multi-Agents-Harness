-- +goose NO TRANSACTION
-- +goose Up
-- +goose StatementBegin
-- Widen change_log.event_type CHECK to allow Studio DAG, quality contract,
-- multimodal evidence, hardware/branch lease, and experience memory CDC events
-- without dropping or invalidating any existing CDC triggers or indexes on change_log.
PRAGMA writable_schema=ON;

UPDATE sqlite_schema
SET sql = replace(
    sql,
    '''harness_full_auto_updated''
        )',
    '''harness_full_auto_updated'',
            ''harness_dag_updated'',
            ''harness_contract_updated'',
            ''harness_evidence_updated'',
            ''harness_lease_updated'',
            ''harness_memory_updated''
        )'
)
WHERE type = 'table' AND name = 'change_log';

PRAGMA writable_schema=RESET;

CREATE TEMP TABLE harness_studio_changelog_guard (
    widened INTEGER CHECK (widened = 1)
);
INSERT INTO harness_studio_changelog_guard
SELECT COUNT(*)
FROM sqlite_schema
WHERE type = 'table' AND name = 'change_log'
  AND instr(sql, '''harness_dag_updated''') > 0
  AND instr(sql, '''harness_contract_updated''') > 0
  AND instr(sql, '''harness_evidence_updated''') > 0
  AND instr(sql, '''harness_lease_updated''') > 0
  AND instr(sql, '''harness_memory_updated''') > 0;
DROP TABLE harness_studio_changelog_guard;

ALTER TABLE harness_session_grants ADD COLUMN guild_id TEXT NOT NULL DEFAULT '';
ALTER TABLE harness_session_grants ADD COLUMN dag_node_id TEXT NOT NULL DEFAULT '';
ALTER TABLE harness_session_grants ADD COLUMN quality_contract_id TEXT NOT NULL DEFAULT '';
ALTER TABLE harness_session_grants ADD COLUMN workspace_mode TEXT NOT NULL DEFAULT '';
ALTER TABLE harness_session_grants ADD COLUMN autonomy_lease_id TEXT NOT NULL DEFAULT '';

ALTER TABLE harness_review_states ADD COLUMN current_phase INTEGER NOT NULL DEFAULT 3;
ALTER TABLE harness_review_states ADD COLUMN redteam_fail_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE harness_review_states ADD COLUMN active_mutex_key TEXT NOT NULL DEFAULT '';
ALTER TABLE harness_review_states ADD COLUMN quality_contract_id TEXT NOT NULL DEFAULT '';

ALTER TABLE harness_review_rounds ADD COLUMN guild_id TEXT NOT NULL DEFAULT '';
ALTER TABLE harness_review_rounds ADD COLUMN reviewer_role TEXT NOT NULL DEFAULT 'QA_VERIFIER';
ALTER TABLE harness_review_rounds ADD COLUMN anti_mock_passed INTEGER NOT NULL DEFAULT 1;
ALTER TABLE harness_review_rounds ADD COLUMN attack_surface_json TEXT NOT NULL DEFAULT '{}';

CREATE TABLE IF NOT EXISTS harness_project_policies (
    project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
    autonomy_mode TEXT NOT NULL DEFAULT 'MANUAL_GRANTS'
        CHECK (autonomy_mode IN ('MANUAL_GRANTS', 'ZERO_TOUCH_DEV_LEASE')),
    workspace_mode TEXT NOT NULL DEFAULT 'WORKTREE'
        CHECK (workspace_mode IN ('WORKTREE', 'IN_PLACE_BRANCH_LEASE')),
    protected_branches_json TEXT NOT NULL DEFAULT '["main","master"]',
    verification_profile TEXT NOT NULL DEFAULT 'generic'
        CHECK (verification_profile IN ('generic', 'web', 'go-daemon', 'unity-3d-studio')),
    ignore_globs_json TEXT NOT NULL DEFAULT '[]',
    auto_pair_sidecar_exts_json TEXT NOT NULL DEFAULT '[".meta"]',
    active_process_names_json TEXT NOT NULL DEFAULT '[]',
    max_redteam_rounds INTEGER NOT NULL DEFAULT 2,
    max_repair_iterations INTEGER NOT NULL DEFAULT 3,
    updated_at TIMESTAMP NOT NULL
);

CREATE TABLE IF NOT EXISTS harness_studio_guilds (
    scope_type TEXT NOT NULL,
    scope_id TEXT NOT NULL,
    guild_id TEXT NOT NULL,
    department_no INTEGER NOT NULL CHECK (department_no BETWEEN 1 AND 12),
    display_name TEXT NOT NULL,
    allowed_write_globs_json TEXT NOT NULL DEFAULT '[]',
    allowed_mcp_servers_json TEXT NOT NULL DEFAULT '[]',
    required_evidence_kinds_json TEXT NOT NULL DEFAULT '[]',
    default_mutex_keys_json TEXT NOT NULL DEFAULT '[]',
    anti_mock_rules_json TEXT NOT NULL DEFAULT '[]',
    provider TEXT NOT NULL DEFAULT '',
    model TEXT NOT NULL DEFAULT '',
    effort TEXT NOT NULL DEFAULT '',
    fallbacks_json TEXT NOT NULL DEFAULT '[]',
    updated_at TIMESTAMP NOT NULL,
    PRIMARY KEY (scope_type, scope_id, guild_id)
);

CREATE INDEX IF NOT EXISTS idx_harness_studio_guilds_scope_dept
    ON harness_studio_guilds(scope_type, scope_id, department_no ASC);

INSERT OR IGNORE INTO harness_studio_guilds (
    scope_type, scope_id, guild_id, department_no, display_name,
    allowed_write_globs_json, allowed_mcp_servers_json, required_evidence_kinds_json,
    default_mutex_keys_json, anti_mock_rules_json,
    provider, model, effort, fallbacks_json, updated_at
) VALUES
    ('APP', 'default', 'guild.design_economy', 1, '01 - Game Design & Economy',
     '["Assets/Data/Design/**","Assets/Data/Economy/**","Assets/ScriptableObjects/Design/**","docs/design/**","Contracts/Economy/**"]',
     '["ao"]', '[]', '[]',
     '["no_hardcoded_magic_economy_constants","deterministic_economy_balance_tables"]',
     '', '', '', '[]', '2026-12-18T00:00:00Z'),
    ('APP', 'default', 'guild.concept_art', 2, '02 - Concept Art & Art Direction',
     '["Assets/Art/Concept/**","Assets/Textures/Concept/**","docs/art/**"]',
     '["ao","genai-3d","3d-qa-inspector"]', '["contact_sheet_6view"]', '["gpu:host"]',
     '["no_placeholder_solid_color_textures","require_reference_turnaround_sheet"]',
     '', '', '', '[]', '2026-12-18T00:00:00Z'),
    ('APP', 'default', 'guild.3d_techart', 3, '03 - 3D Modeling & Tech-Art',
     '["Assets/Art/Models/**","Assets/Art/Meshes/**","Assets/Art/Materials/**","Assets/Art/Textures/**","Assets/Prefabs/Environment/**","Assets/Prefabs/Props/**","SourceArt/Blender/**"]',
     '["ao","blender-antigravity","blender-lab-live","genai-3d","3d-qa-inspector","unity-antigravity-v2"]',
     '["contact_sheet_6view","wireframe","uv_checker","blender_viewport_8view"]',
     '["gpu:host","blender:host"]',
     '["no_primitive_placeholder_meshes","manifold_uv_non_overlapping_verified","quarantine_glb_provenance_required"]',
     '', '', '', '[]', '2026-12-18T00:00:00Z'),
    ('APP', 'default', 'guild.rig_anim', 4, '04 - Rigging & Combat Animation',
     '["Assets/Art/Animations/**","Assets/Art/Rigs/**","Assets/Animators/**","Assets/Data/Combat/**","SourceArt/Rigs/**"]',
     '["ao","blender-antigravity","blender-lab-live","3d-qa-inspector","unity-antigravity-v2"]',
     '["blender_viewport_8view","urp_filmstrip_8frame"]',
     '["gpu:host","blender:host"]',
     '["combat_windows_exact_provenance_match","no_static_zero_keyframe_clips"]',
     '', '', '', '[]', '2026-12-18T00:00:00Z'),
    ('APP', 'default', 'guild.vfx_rendering', 5, '05 - VFX, Shaders & URP Rendering',
     '["Assets/Shaders/**","Assets/Art/VFX/**","Assets/Art/Shaders/**","Assets/Settings/URP/**","Assets/Materials/VFX/**"]',
     '["ao","unity-antigravity-v2","3d-qa-inspector"]',
     '["urp_filmstrip_8frame","vram_fps_profile"]',
     '["gpu:host"]',
     '["offscreen_urp_camera_compile_verified","no_pink_error_shader_fallback"]',
     '', '', '', '[]', '2026-12-18T00:00:00Z'),
    ('APP', 'default', 'guild.audio', 6, '06 - Audio, SFX & Combat Sync',
     '["Assets/Audio/**","Assets/Data/Audio/**","Assets/Scripts/Audio/**","Tools/Verification/audio_*"]',
     '["ao","unity-antigravity-v2"]',
     '["audio_sync_report"]', '[]',
     '["no_silent_zero_amplitude_wav","combat_hit_sfx_offset_within_tolerance_ms"]',
     '', '', '', '[]', '2026-12-18T00:00:00Z'),
    ('APP', 'default', 'guild.gameplay_ui', 7, '07 - Gameplay Systems & UI',
     '["Assets/Scripts/Gameplay/**","Assets/Scripts/UI/**","Assets/UI/**","Assets/Scenes/**","Assets/Prefabs/UI/**","Assets/Prefabs/Gameplay/**","Assets/Tests/EditMode/**","Assets/Tests/PlayMode/**"]',
     '["ao","unity-antigravity-v2","cua"]',
     '["playmode_screenshot"]', '["gpu:host"]',
     '["no_mock_in_playmode_tests","no_skipped_or_ignored_tests","real_input_system_interaction_required"]',
     '', '', '', '[]', '2026-12-18T00:00:00Z'),
    ('APP', 'default', 'guild.netcode_backend', 8, '08 - Netcode, Persistence & Backend',
     '["Assets/Scripts/Netcode/**","Assets/Scripts/Persistence/**","Backend/**","Server/**","backend/**","Assets/Tests/Netcode/**"]',
     '["ao","unity-antigravity-v2"]',
     '["acid_race_report"]', '[]',
     '["no_in_memory_fake_db_in_live_uat","serializable_16thread_acid_race_required"]',
     '', '', '', '[]', '2026-12-18T00:00:00Z'),
    ('APP', 'default', 'guild.pipeline_tooling', 9, '09 - Pipeline, Build & Verification Tooling',
     '["Assets/Editor/**","Tools/**","scripts/**",".harness/gates/**","Packages/**"]',
     '["ao","unity-antigravity-v2","blender-antigravity","3d-qa-inspector"]',
     '[]', '[]',
     '["warnings_as_errors_clean_build","no_disabled_ci_gates"]',
     '', '', '', '[]', '2026-12-18T00:00:00Z'),
    ('APP', 'default', 'guild.qa_perf_redteam', 10, '10 - Multimodal QA, Perf & Black-Box Red-Team',
     '["READ_ONLY"]',
     '["ao","3d-qa-inspector","unity-antigravity-v2","cua"]',
     '["playmode_screenshot","vram_fps_profile","redteam_poc"]',
     '["gpu:host"]',
     '["strict_read_only_verifier","reproducible_poc_required_for_redteam_fail","independent_sha256_evidence_check"]',
     '', '', '', '[]', '2026-12-18T00:00:00Z'),
    ('APP', 'default', 'guild.l10n_liveops', 11, '11 - Localization, Telemetry & LiveOps',
     '["Assets/Localization/**","Assets/StreamingAssets/Localization/**","Assets/Data/LiveOps/**","Localization/**"]',
     '["ao","unity-antigravity-v2"]',
     '["playmode_screenshot"]', '[]',
     '["no_missing_locale_keys","valid_utf8_no_placeholder_lorem"]',
     '', '', '', '[]', '2026-12-18T00:00:00Z'),
    ('APP', 'default', 'guild.harness_meta', 12, '12 - Harness Architecture & Experience Distillation',
     '[".harness/**",".agents/**","docs/owner_review/**","Contracts/**"]',
     '["ao"]', '[]', '[]',
     '["preserve_pol02_and_protected_branches","evidence_backed_experience_distillation"]',
     '', '', '', '[]', '2026-12-18T00:00:00Z');

CREATE TABLE IF NOT EXISTS harness_quality_contracts (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    batch_id TEXT NOT NULL DEFAULT '',
    root_session_id TEXT NOT NULL DEFAULT '',
    normalized_brief TEXT NOT NULL,
    acceptance_criteria_json TEXT NOT NULL,
    rubric_json TEXT NOT NULL,
    interface_contracts_json TEXT NOT NULL DEFAULT '{}',
    architect_provider TEXT NOT NULL,
    architect_model TEXT NOT NULL,
    locked_at TIMESTAMP NOT NULL,
    updated_at TIMESTAMP NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_harness_quality_contracts_project_updated
    ON harness_quality_contracts(project_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_harness_quality_contracts_batch
    ON harness_quality_contracts(batch_id);

CREATE INDEX IF NOT EXISTS idx_harness_quality_contracts_root_session
    ON harness_quality_contracts(root_session_id);

CREATE TABLE IF NOT EXISTS harness_production_dag_nodes (
    id TEXT PRIMARY KEY,
    batch_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    session_id TEXT NOT NULL DEFAULT '',
    phase_no INTEGER NOT NULL CHECK (phase_no BETWEEN 1 AND 6),
    phase_kind TEXT NOT NULL CHECK (phase_kind IN (
        'INTAKE_DAG',
        'QUALITY_CONTRACT',
        'SPECIALIST_EXEC',
        'INTEGRATED_UAT',
        'BLACKBOX_REDTEAM',
        'RELEASE_DISTILL'
    )),
    guild_id TEXT NOT NULL,
    title TEXT NOT NULL,
    task_prompt TEXT NOT NULL,
    depends_on_node_ids_json TEXT NOT NULL DEFAULT '[]',
    allowed_files_scope TEXT NOT NULL,
    required_mutex_keys_json TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'PENDING',
    checkpoint_revision TEXT NOT NULL DEFAULT '',
    handoff_revision TEXT NOT NULL DEFAULT '',
    handoff_payload_json TEXT NOT NULL DEFAULT '{}',
    block_reason TEXT NOT NULL DEFAULT '',
    seq_order INTEGER NOT NULL DEFAULT 0,
    updated_at TIMESTAMP NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_harness_dag_nodes_batch_phase_seq
    ON harness_production_dag_nodes(batch_id, phase_no ASC, seq_order ASC);

CREATE INDEX IF NOT EXISTS idx_harness_dag_nodes_project_updated
    ON harness_production_dag_nodes(project_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_harness_dag_nodes_session
    ON harness_production_dag_nodes(session_id);

CREATE TABLE IF NOT EXISTS harness_evidence_artifacts (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    round_id TEXT NOT NULL DEFAULT '',
    ac_id TEXT NOT NULL DEFAULT '',
    guild_id TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL CHECK (kind IN (
        'contact_sheet_6view',
        'wireframe',
        'uv_checker',
        'blender_viewport_8view',
        'urp_filmstrip_8frame',
        'playmode_screenshot',
        'audio_sync_report',
        'acid_race_report',
        'vram_fps_profile',
        'redteam_poc'
    )),
    file_path TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    mime_type TEXT NOT NULL DEFAULT '',
    metrics_json TEXT NOT NULL DEFAULT '{}',
    verified_revision TEXT NOT NULL,
    created_at TIMESTAMP NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_harness_evidence_session_rev
    ON harness_evidence_artifacts(session_id, verified_revision, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_harness_evidence_project_created
    ON harness_evidence_artifacts(project_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_harness_evidence_run
    ON harness_evidence_artifacts(run_id);

CREATE TABLE IF NOT EXISTS harness_resource_leases (
    resource_key TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    holder_session_id TEXT NOT NULL,
    holder_run_id TEXT NOT NULL,
    holder_pid INTEGER NOT NULL DEFAULT 0,
    branch_name TEXT NOT NULL DEFAULT '',
    pre_lease_head_sha TEXT NOT NULL DEFAULT '',
    pre_lease_tree_sha TEXT NOT NULL DEFAULT '',
    lease_token_hash TEXT NOT NULL DEFAULT '',
    acquired_at TIMESTAMP NOT NULL,
    expires_at TIMESTAMP NOT NULL,
    updated_at TIMESTAMP NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_harness_resource_leases_project
    ON harness_resource_leases(project_id);

CREATE INDEX IF NOT EXISTS idx_harness_resource_leases_holder
    ON harness_resource_leases(holder_session_id, holder_run_id);

CREATE INDEX IF NOT EXISTS idx_harness_resource_leases_expires
    ON harness_resource_leases(expires_at);

CREATE TABLE IF NOT EXISTS harness_experience_memories (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    guild_id TEXT NOT NULL,
    source_session_id TEXT NOT NULL DEFAULT '',
    source_round_id TEXT NOT NULL DEFAULT '',
    defect_fingerprint TEXT NOT NULL,
    severity TEXT NOT NULL DEFAULT 'MAJOR',
    symptom TEXT NOT NULL,
    root_cause TEXT NOT NULL,
    guardrail_rule TEXT NOT NULL,
    repro_check TEXT NOT NULL DEFAULT '',
    promoted_gate_cmd TEXT NOT NULL DEFAULT '',
    hit_count INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'ACTIVE'
        CHECK (status IN ('ACTIVE', 'PROMOTED', 'ARCHIVED')),
    created_at TIMESTAMP NOT NULL,
    updated_at TIMESTAMP NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_harness_experience_project_guild_fp
    ON harness_experience_memories(project_id, guild_id, defect_fingerprint);

CREATE INDEX IF NOT EXISTS idx_harness_experience_lookup
    ON harness_experience_memories(project_id, guild_id, status, hit_count DESC, updated_at DESC);
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP INDEX IF EXISTS idx_harness_experience_lookup;
DROP INDEX IF EXISTS idx_harness_experience_project_guild_fp;
DROP TABLE IF EXISTS harness_experience_memories;

DROP INDEX IF EXISTS idx_harness_resource_leases_expires;
DROP INDEX IF EXISTS idx_harness_resource_leases_holder;
DROP INDEX IF EXISTS idx_harness_resource_leases_project;
DROP TABLE IF EXISTS harness_resource_leases;

DROP INDEX IF EXISTS idx_harness_evidence_run;
DROP INDEX IF EXISTS idx_harness_evidence_project_created;
DROP INDEX IF EXISTS idx_harness_evidence_session_rev;
DROP TABLE IF EXISTS harness_evidence_artifacts;

DROP INDEX IF EXISTS idx_harness_dag_nodes_session;
DROP INDEX IF EXISTS idx_harness_dag_nodes_project_updated;
DROP INDEX IF EXISTS idx_harness_dag_nodes_batch_phase_seq;
DROP TABLE IF EXISTS harness_production_dag_nodes;

DROP INDEX IF EXISTS idx_harness_quality_contracts_root_session;
DROP INDEX IF EXISTS idx_harness_quality_contracts_batch;
DROP INDEX IF EXISTS idx_harness_quality_contracts_project_updated;
DROP TABLE IF EXISTS harness_quality_contracts;

DROP INDEX IF EXISTS idx_harness_studio_guilds_scope_dept;
DROP TABLE IF EXISTS harness_studio_guilds;

DROP TABLE IF EXISTS harness_project_policies;

ALTER TABLE harness_review_rounds DROP COLUMN attack_surface_json;
ALTER TABLE harness_review_rounds DROP COLUMN anti_mock_passed;
ALTER TABLE harness_review_rounds DROP COLUMN reviewer_role;
ALTER TABLE harness_review_rounds DROP COLUMN guild_id;

ALTER TABLE harness_review_states DROP COLUMN quality_contract_id;
ALTER TABLE harness_review_states DROP COLUMN active_mutex_key;
ALTER TABLE harness_review_states DROP COLUMN redteam_fail_count;
ALTER TABLE harness_review_states DROP COLUMN current_phase;

ALTER TABLE harness_session_grants DROP COLUMN autonomy_lease_id;
ALTER TABLE harness_session_grants DROP COLUMN workspace_mode;
ALTER TABLE harness_session_grants DROP COLUMN quality_contract_id;
ALTER TABLE harness_session_grants DROP COLUMN dag_node_id;
ALTER TABLE harness_session_grants DROP COLUMN guild_id;

DELETE FROM change_log WHERE event_type IN (
    'harness_dag_updated',
    'harness_contract_updated',
    'harness_evidence_updated',
    'harness_lease_updated',
    'harness_memory_updated'
);

PRAGMA writable_schema=ON;

UPDATE sqlite_schema
SET sql = replace(
    sql,
    '''harness_full_auto_updated'',
            ''harness_dag_updated'',
            ''harness_contract_updated'',
            ''harness_evidence_updated'',
            ''harness_lease_updated'',
            ''harness_memory_updated''
        )',
    '''harness_full_auto_updated''
        )'
)
WHERE type = 'table' AND name = 'change_log';

PRAGMA writable_schema=RESET;
-- +goose StatementEnd

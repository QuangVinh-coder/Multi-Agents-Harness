-- +goose NO TRANSACTION
-- +goose Up
-- +goose StatementBegin
-- Widen change_log.event_type CHECK for V2 Unified Run and Batch Trace CDC events,
-- relax harness_studio_guilds.department_no CHECK to allow packs with > 12 guilds,
-- and relax harness_evidence_artifacts.kind CHECK to allow declarative Domain Pack evidence kinds
-- without dropping or invalidating any existing CDC triggers or indexes.
PRAGMA writable_schema=ON;

UPDATE sqlite_schema
SET sql = replace(
    sql,
    '''harness_memory_updated''',
    '''harness_memory_updated'', ''harness_unified_run_updated'', ''harness_trace_appended'''
)
WHERE type = 'table' AND name = 'change_log';

UPDATE sqlite_schema
SET sql = replace(
    sql,
    'CHECK (department_no BETWEEN 1 AND 12)',
    'CHECK (department_no >= 1)'
)
WHERE type = 'table' AND name = 'harness_studio_guilds';

UPDATE sqlite_schema
SET sql = replace(
    sql,
    'CHECK (kind IN (
        ''contact_sheet_6view'',
        ''wireframe'',
        ''uv_checker'',
        ''blender_viewport_8view'',
        ''urp_filmstrip_8frame'',
        ''playmode_screenshot'',
        ''audio_sync_report'',
        ''acid_race_report'',
        ''vram_fps_profile'',
        ''redteam_poc''
    ))',
    'CHECK (length(trim(kind)) > 0)'
)
WHERE type = 'table' AND name = 'harness_evidence_artifacts';

PRAGMA writable_schema=RESET;

CREATE TEMP TABLE harness_v2_schema_guard (
    widened INTEGER CHECK (widened = 1)
);
INSERT INTO harness_v2_schema_guard
SELECT COUNT(*)
FROM sqlite_schema
WHERE type = 'table' AND name = 'change_log'
  AND instr(sql, '''harness_unified_run_updated''') > 0
  AND instr(sql, '''harness_trace_appended''') > 0;
INSERT INTO harness_v2_schema_guard
SELECT COUNT(*)
FROM sqlite_schema
WHERE type = 'table' AND name = 'harness_studio_guilds'
  AND instr(sql, 'CHECK (department_no >= 1)') > 0
  AND instr(sql, 'BETWEEN 1 AND 12') = 0;
INSERT INTO harness_v2_schema_guard
SELECT COUNT(*)
FROM sqlite_schema
WHERE type = 'table' AND name = 'harness_evidence_artifacts'
  AND instr(sql, 'CHECK (length(trim(kind)) > 0)') > 0
  AND instr(sql, '''contact_sheet_6view''') = 0;
DROP TABLE harness_v2_schema_guard;

ALTER TABLE harness_project_policies ADD COLUMN pack_id TEXT NOT NULL DEFAULT '';
ALTER TABLE harness_project_policies ADD COLUMN protected_verification_globs_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE harness_project_policies ADD COLUMN holdout_verification_dir TEXT NOT NULL DEFAULT '';
ALTER TABLE harness_project_policies ADD COLUMN holdout_verification_cmd TEXT NOT NULL DEFAULT '';
ALTER TABLE harness_project_policies ADD COLUMN max_files_per_node INTEGER NOT NULL DEFAULT 0;
ALTER TABLE harness_project_policies ADD COLUMN max_diff_lines INTEGER NOT NULL DEFAULT 0;
ALTER TABLE harness_project_policies ADD COLUMN slice_enforcement TEXT NOT NULL DEFAULT 'warn';

ALTER TABLE harness_studio_guilds ADD COLUMN pack_id TEXT NOT NULL DEFAULT '';

ALTER TABLE harness_session_grants ADD COLUMN allow_protected_verification_write INTEGER NOT NULL DEFAULT 0;

ALTER TABLE harness_evidence_artifacts ADD COLUMN producer TEXT NOT NULL DEFAULT 'executor' CHECK (producer IN ('executor', 'harness_runner', 'independent_qa'));

CREATE TABLE IF NOT EXISTS harness_unified_runs (
    batch_id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    pack_id TEXT NOT NULL DEFAULT '',
    preset TEXT NOT NULL DEFAULT 'full-studio'
        CHECK (preset IN ('quick', 'standard', 'full-studio')),
    run_mode TEXT NOT NULL DEFAULT 'step'
        CHECK (run_mode IN ('step', 'unattended')),
    status TEXT NOT NULL DEFAULT 'RUNNING',
    current_phase INTEGER NOT NULL DEFAULT 1,
    completed_phase INTEGER NOT NULL DEFAULT 0,
    paused_at_phase INTEGER NOT NULL DEFAULT 0,
    selected_session_ids_json TEXT NOT NULL DEFAULT '[]',
    integration_session_id TEXT NOT NULL DEFAULT '',
    deadline_at TIMESTAMP,
    max_repair_iterations INTEGER NOT NULL DEFAULT 3,
    max_token_budget INTEGER NOT NULL DEFAULT 0,
    tokens_used INTEGER NOT NULL DEFAULT 0,
    quarantine_on_stuck INTEGER NOT NULL DEFAULT 0,
    role_summary_json TEXT NOT NULL DEFAULT '{}',
    final_revision TEXT NOT NULL DEFAULT '',
    error_message TEXT NOT NULL DEFAULT '',
    started_at TIMESTAMP NOT NULL,
    stopped_at TIMESTAMP,
    finished_at TIMESTAMP,
    updated_at TIMESTAMP NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_harness_unified_runs_project_updated
    ON harness_unified_runs(project_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_harness_unified_runs_status
    ON harness_unified_runs(status);

CREATE TABLE IF NOT EXISTS harness_batch_traces (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    project_id TEXT NOT NULL,
    batch_id TEXT NOT NULL,
    node_id TEXT NOT NULL DEFAULT '',
    session_id TEXT NOT NULL DEFAULT '',
    run_id TEXT NOT NULL DEFAULT '',
    round_id TEXT NOT NULL DEFAULT '',
    phase_no INTEGER NOT NULL DEFAULT 0,
    step_kind TEXT NOT NULL,
    status TEXT NOT NULL,
    actor_role TEXT NOT NULL DEFAULT '',
    provider TEXT NOT NULL DEFAULT '',
    model TEXT NOT NULL DEFAULT '',
    revision TEXT NOT NULL DEFAULT '',
    duration_ms INTEGER NOT NULL DEFAULT 0,
    payload_json TEXT NOT NULL DEFAULT '{}',
    created_at TIMESTAMP NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_harness_batch_traces_project_batch_seq
    ON harness_batch_traces(project_id, batch_id, seq ASC);

CREATE INDEX IF NOT EXISTS idx_harness_batch_traces_batch_node_seq
    ON harness_batch_traces(batch_id, node_id, seq ASC);
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP INDEX IF EXISTS idx_harness_batch_traces_batch_node_seq;
DROP INDEX IF EXISTS idx_harness_batch_traces_project_batch_seq;
DROP TABLE IF EXISTS harness_batch_traces;

DROP INDEX IF EXISTS idx_harness_unified_runs_status;
DROP INDEX IF EXISTS idx_harness_unified_runs_project_updated;
DROP TABLE IF EXISTS harness_unified_runs;

DELETE FROM harness_evidence_artifacts WHERE kind NOT IN (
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
);

ALTER TABLE harness_evidence_artifacts DROP COLUMN producer;

ALTER TABLE harness_session_grants DROP COLUMN allow_protected_verification_write;

DELETE FROM harness_studio_guilds WHERE department_no > 12;

ALTER TABLE harness_studio_guilds DROP COLUMN pack_id;

ALTER TABLE harness_project_policies DROP COLUMN slice_enforcement;
ALTER TABLE harness_project_policies DROP COLUMN max_diff_lines;
ALTER TABLE harness_project_policies DROP COLUMN max_files_per_node;
ALTER TABLE harness_project_policies DROP COLUMN holdout_verification_cmd;
ALTER TABLE harness_project_policies DROP COLUMN holdout_verification_dir;
ALTER TABLE harness_project_policies DROP COLUMN protected_verification_globs_json;
ALTER TABLE harness_project_policies DROP COLUMN pack_id;

DELETE FROM change_log WHERE event_type IN (
    'harness_unified_run_updated',
    'harness_trace_appended'
);

PRAGMA writable_schema=ON;

UPDATE sqlite_schema
SET sql = replace(
    sql,
    'CHECK (length(trim(kind)) > 0)',
    'CHECK (kind IN (
        ''contact_sheet_6view'',
        ''wireframe'',
        ''uv_checker'',
        ''blender_viewport_8view'',
        ''urp_filmstrip_8frame'',
        ''playmode_screenshot'',
        ''audio_sync_report'',
        ''acid_race_report'',
        ''vram_fps_profile'',
        ''redteam_poc''
    ))'
)
WHERE type = 'table' AND name = 'harness_evidence_artifacts';

UPDATE sqlite_schema
SET sql = replace(
    sql,
    'CHECK (department_no >= 1)',
    'CHECK (department_no BETWEEN 1 AND 12)'
)
WHERE type = 'table' AND name = 'harness_studio_guilds';

UPDATE sqlite_schema
SET sql = replace(
    sql,
    '''harness_memory_updated'', ''harness_unified_run_updated'', ''harness_trace_appended''',
    '''harness_memory_updated'''
)
WHERE type = 'table' AND name = 'change_log';

PRAGMA writable_schema=RESET;
-- +goose StatementEnd

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const DEFAULT_ACCOUNT_SLOTS = Object.freeze([
  Object.freeze({
    slotId: 'acc1-business',
    provider: 'codex',
    workspaceType: 'BUSINESS',
    label: 'Business Workspace (CODEX_HOME=acc1-business)',
    modelsDesc: 'gpt-6.2-sol (high / xhigh) & gpt-6.2-astra (medium) — 70% Codex Allocation',
    usedPct: 45,
    status: 'ACTIVE',
    resetAt: '2026-11-26T11:00:00+07:00',
  }),
  Object.freeze({
    slotId: 'acc1-personal',
    provider: 'codex',
    workspaceType: 'PERSONAL',
    label: 'Personal Workspace (CODEX_HOME=acc1-personal)',
    modelsDesc: 'gpt-6.2-sol (high) — Coding & Multi-Agent Fan-out (70% Codex Allocation)',
    usedPct: 18,
    status: 'STANDBY',
    resetAt: '2026-11-26T12:30:00+07:00',
  }),
]);

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    username TEXT NOT NULL,
    role TEXT NOT NULL,
    active_workspace TEXT NOT NULL,
    active_slot_id TEXT,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS projects (
    project_path TEXT PRIMARY KEY,
    project_name TEXT NOT NULL,
    has_agents_md INTEGER NOT NULL,
    has_claude_md INTEGER NOT NULL,
    rules_json TEXT NOT NULL,
    skills_json TEXT NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 0,
    auto_loaded_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS tasks (
    task_id TEXT PRIMARY KEY,
    client_request_id TEXT UNIQUE NOT NULL,
    payload_sha256 TEXT NOT NULL,
    title TEXT NOT NULL,
    prompt TEXT NOT NULL,
    task_type TEXT NOT NULL,
    status TEXT NOT NULL,
    recommended_slots_json TEXT NOT NULL,
    required_cto_domains_json TEXT NOT NULL,
    project_context_json TEXT,
    draft_metadata_json TEXT,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS assignment_grants (
    grant_id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL,
    owner_approval_ol_id TEXT NOT NULL,
    slots_json TEXT NOT NULL,
    approved_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS lanes (
    lane_id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL,
    role TEXT NOT NULL,
    model TEXT NOT NULL,
    effort TEXT NOT NULL,
    worker_count INTEGER NOT NULL,
    active_slot_id TEXT,
    author_lineage_json TEXT NOT NULL,
    candidate_revision TEXT NOT NULL,
    diff_summary TEXT NOT NULL,
    status TEXT NOT NULL,
    continuation_bundle_json TEXT,
    integrated_receipt_json TEXT,
    project_context_json TEXT,
    circuit_breaker_json TEXT,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS messages (
    msg_id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL,
    lane_id TEXT,
    reply_to TEXT,
    msg_type TEXT NOT NULL,
    from_actor TEXT NOT NULL,
    to_actor TEXT NOT NULL,
    candidate_revision TEXT,
    body TEXT NOT NULL,
    data_payload_json TEXT,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS verdicts (
    verdict_id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL,
    lane_id TEXT NOT NULL,
    role TEXT NOT NULL,
    domain TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    candidate_revision TEXT NOT NULL,
    decision TEXT NOT NULL,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS account_pool (
    slot_id TEXT PRIMARY KEY,
    provider TEXT NOT NULL,
    workspace_type TEXT NOT NULL,
    label TEXT NOT NULL,
    models_desc TEXT NOT NULL,
    used_pct INTEGER NOT NULL,
    status TEXT NOT NULL,
    reset_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS audit_events (
    event_id TEXT PRIMARY KEY,
    action TEXT NOT NULL,
    actor_id TEXT,
    target_id TEXT,
    outcome TEXT NOT NULL,
    details_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS timeline_events (
    step_id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL,
    lane_id TEXT,
    step_index INTEGER NOT NULL,
    role TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    model TEXT NOT NULL,
    effort TEXT NOT NULL,
    duration_ms INTEGER NOT NULL,
    tokens_used INTEGER,
    tools_called_json TEXT NOT NULL,
    event_marker TEXT NOT NULL,
    candidate_revision TEXT NOT NULL,
    source_ref TEXT,
    created_at TEXT NOT NULL,
    UNIQUE(task_id, candidate_revision, step_index)
  );
  CREATE TABLE IF NOT EXISTS shadow_diffs (
    shadow_id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL,
    lane_id TEXT,
    candidate_revision TEXT NOT NULL,
    stage TEXT NOT NULL,
    gemini_actor_id TEXT NOT NULL,
    codex_actor_id TEXT NOT NULL,
    consensus_items_json TEXT NOT NULL,
    conflict_items_json TEXT NOT NULL,
    status TEXT NOT NULL,
    owner_adjudication_json TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS remote_approvals (
    approval_id TEXT PRIMARY KEY,
    idempotency_key TEXT UNIQUE NOT NULL,
    payload_sha256 TEXT NOT NULL,
    target_type TEXT NOT NULL,
    target_id TEXT NOT NULL,
    owner_approval_ol_id TEXT NOT NULL,
    decision TEXT NOT NULL,
    source_device TEXT NOT NULL,
    result_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS grants_by_task ON assignment_grants(task_id);
  CREATE INDEX IF NOT EXISTS lanes_by_task ON lanes(task_id);
  CREATE INDEX IF NOT EXISTS lanes_by_slot ON lanes(active_slot_id, status);
  CREATE INDEX IF NOT EXISTS verdicts_by_lane_revision
    ON verdicts(lane_id, candidate_revision, status);
  CREATE INDEX IF NOT EXISTS timeline_by_task ON timeline_events(task_id, candidate_revision, step_index);
  CREATE INDEX IF NOT EXISTS shadow_by_task ON shadow_diffs(task_id, candidate_revision);
`;

const MIGRATION_COLUMNS = Object.freeze([
  ['tasks', 'project_context_json', 'TEXT'],
  ['tasks', 'draft_metadata_json', 'TEXT'],
  ['lanes', 'project_context_json', 'TEXT'],
  ['lanes', 'circuit_breaker_json', 'TEXT'],
  ['shadow_diffs', 'lane_id', 'TEXT'],
]);

const M32_COLUMNS = [
  ['sessions', 'session_id', 'TEXT DEFAULT NULL'],
  ['sessions', 'orchestrator_generation', 'INTEGER NOT NULL DEFAULT 0'],
  ['sessions', 'supervisor_state', "TEXT NOT NULL DEFAULT 'IDLE' CHECK(supervisor_state IN ('IDLE','ACTIVE','HIBERNATED_WAITING_RESET'))"],
  ['sessions', 'active_profile_id', 'TEXT DEFAULT NULL'],
  ['sessions', 'hibernate_until_utc', 'TEXT DEFAULT NULL'],
  ['sessions', 'subagent_spawn_locked', 'INTEGER NOT NULL DEFAULT 0 CHECK(subagent_spawn_locked IN (0,1))'],
  ['sessions', 'orchestrator_project_id', 'TEXT DEFAULT NULL'],
  ['lanes', 'dispatched_generation', 'INTEGER DEFAULT NULL'],
  ['lanes', 'merkle_revision', 'TEXT DEFAULT NULL'],
  ['lanes', 'physical_receipt_path', 'TEXT DEFAULT NULL'],
  ['lanes', 'physical_receipt_sha256', 'TEXT DEFAULT NULL'],
];

const M32_SCHEMA = `
  CREATE TABLE IF NOT EXISTS account_profiles (
    profile_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, provider TEXT NOT NULL,
    auth_dir TEXT NOT NULL, physical_dir_key TEXT NOT NULL,
    workspace_type TEXT NOT NULL CHECK(workspace_type IN ('BUSINESS','PERSONAL','UNKNOWN')),
    fast_mode TEXT NOT NULL DEFAULT 'auto_promo' CHECK(fast_mode IN ('auto_promo','always_on','off')),
    status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','DISABLED')),
    priority INTEGER NOT NULL DEFAULT 0, cooldown_until_utc TEXT, created_at_utc TEXT NOT NULL,
    UNIQUE(project_id, physical_dir_key, workspace_type)
  );
  CREATE TABLE IF NOT EXISTS usage_probe_snapshots (
    snapshot_id INTEGER PRIMARY KEY, profile_id TEXT NOT NULL REFERENCES account_profiles(profile_id),
    probe_status TEXT NOT NULL CHECK(probe_status IN ('LIVE','UNKNOWN')),
    observed_at_utc TEXT NOT NULL, valid_until_utc TEXT, payload_json TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS orchestrator_checkpoints (
    checkpoint_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, project_id TEXT NOT NULL,
    orchestrator_generation INTEGER NOT NULL, reason TEXT NOT NULL,
    from_profile_id TEXT, to_profile_id TEXT, wake_at_utc TEXT,
    payload_json TEXT NOT NULL, created_at_utc TEXT NOT NULL,
    UNIQUE(session_id, orchestrator_generation)
  );
  CREATE TABLE IF NOT EXISTS worker_runs (
    run_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, project_id TEXT NOT NULL,
    task_id TEXT NOT NULL REFERENCES tasks(task_id), lane_id TEXT NOT NULL REFERENCES lanes(lane_id),
    grant_id TEXT NOT NULL REFERENCES assignment_grants(grant_id),
    profile_id TEXT NOT NULL REFERENCES account_profiles(profile_id),
    launch_generation INTEGER NOT NULL, request_id TEXT NOT NULL, request_sha256 TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('RESERVED','RUNNING','EXITED','FAILED_TO_START','START_UNKNOWN','COMMITTED')),
    pid INTEGER, process_start_ms INTEGER, exit_code INTEGER, exit_signal TEXT,
    effective_fast_mode INTEGER NOT NULL CHECK(effective_fast_mode IN (0,1)),
    evaluated_at_utc TEXT NOT NULL, result_json TEXT, updated_at_utc TEXT NOT NULL,
    UNIQUE(session_id, request_id)
  );
  CREATE TABLE IF NOT EXISTS steering_events (
    steering_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, task_id TEXT NOT NULL REFERENCES tasks(task_id),
    request_id TEXT NOT NULL, request_sha256 TEXT NOT NULL, generation INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('NEXT_STEP','SCOPE_CONFLICT')),
    state TEXT NOT NULL CHECK(state IN ('PENDING','AWAITING_OWNER','WAITING_WORKERS','READY','CONSUMED')),
    lane_ids_json TEXT NOT NULL, worker_ids_json TEXT NOT NULL, body TEXT NOT NULL,
    decision TEXT CHECK(decision IN ('STOP_AND_APPLY','FINISH_THEN_PATCH')),
    created_at_utc TEXT NOT NULL, updated_at_utc TEXT NOT NULL,
    UNIQUE(session_id, request_id)
  );
  CREATE TABLE IF NOT EXISTS janitor_archives (
    archive_id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(task_id),
    archive_path TEXT NOT NULL UNIQUE, archive_sha256 TEXT NOT NULL,
    row_count INTEGER NOT NULL CHECK(row_count BETWEEN 1 AND 500),
    byte_length INTEGER NOT NULL, state TEXT NOT NULL CHECK(state IN ('READY','PRUNED')),
    created_at_utc TEXT NOT NULL, pruned_at_utc TEXT
  );
  CREATE UNIQUE INDEX IF NOT EXISTS m32_session_id ON sessions(session_id);
  CREATE INDEX IF NOT EXISTS m32_usage_profile ON usage_probe_snapshots(profile_id, snapshot_id DESC);
  CREATE UNIQUE INDEX IF NOT EXISTS m32_worker_live_lane ON worker_runs(lane_id)
    WHERE state IN ('RESERVED','RUNNING','START_UNKNOWN');
  CREATE INDEX IF NOT EXISTS m32_workers_project ON worker_runs(project_id, state);
  CREATE INDEX IF NOT EXISTS m32_steering_task ON steering_events(task_id, state, created_at_utc);
  CREATE INDEX IF NOT EXISTS m32_archives_task ON janitor_archives(task_id, state);
`;

function addColumns(db, definitions) {
  for (const [tableName, columnName, columnType] of definitions) {
    const columns = db.prepare(`PRAGMA table_info(${tableName})`).all();
    if (!columns.some((col) => col.name === columnName)) {
      db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${columnType}`);
    }
  }
}

function migrateLegacySchema(db) {
  addColumns(db, MIGRATION_COLUMNS);
  db.exec(`
    UPDATE shadow_diffs
    SET lane_id = (
      SELECT l.lane_id FROM lanes l
      WHERE l.task_id = shadow_diffs.task_id AND l.candidate_revision = shadow_diffs.candidate_revision
      ORDER BY l.rowid DESC LIMIT 1
    )
    WHERE lane_id IS NULL;
  `);
}

export function fenceOrchestrator(db, sessionId, generation) {
  if (!Number.isSafeInteger(generation) || generation < 0) {
    throw Object.assign(new Error('ERR_INVALID_ORCHESTRATOR_GENERATION'), { code: 'ERR_INVALID_ORCHESTRATOR_GENERATION' });
  }
  const { changes } = db.prepare(`
    UPDATE sessions SET orchestrator_generation = orchestrator_generation
    WHERE session_id = ? AND orchestrator_generation = ? AND role = 'OWNER'
  `).run(sessionId, generation);
  if (changes !== 1) {
    throw Object.assign(new Error('ERR_STALE_ORCHESTRATOR_GENERATION'), { code: 'ERR_STALE_ORCHESTRATOR_GENERATION' });
  }
  return db.prepare('SELECT * FROM sessions WHERE session_id = ?').get(sessionId);
}

export function withImmediateTransaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch {}
    throw error;
  }
}

export function openHarnessDb({ dataDir }) {
  fs.mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, 'harness_state.db'));
  let closed = false;

  function withTransaction(fn) {
    return withImmediateTransaction(db, fn);
  }

  function close({ checkpoint = true } = {}) {
    if (closed) return;
    try {
      if (checkpoint) db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    } catch {}
    db.close();
    closed = true;
  }

  const checkVersion = () => {
    const { user_version: version } = db.prepare('PRAGMA user_version').get();
    if (version > 24) {
      throw Object.assign(new Error('ERR_HARNESS_SCHEMA_TOO_NEW'), { code: 'ERR_HARNESS_SCHEMA_TOO_NEW' });
    }
    return version;
  };

  try {
    checkVersion();
    db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA foreign_keys = ON;
    `);
    withTransaction(() => {
      const version = checkVersion();
      if (version < 24) {
        db.exec(SCHEMA);
        if (version < 23) migrateLegacySchema(db);
        addColumns(db, M32_COLUMNS);
        db.exec(M32_SCHEMA);
        db.exec('PRAGMA user_version = 24');
      }
      if (db.prepare('SELECT 1 FROM account_pool LIMIT 1').get()) return;
      const insert = db.prepare(`
        INSERT INTO account_pool
          (slot_id, provider, workspace_type, label, models_desc, used_pct, status, reset_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const slot of DEFAULT_ACCOUNT_SLOTS) {
        insert.run(slot.slotId, slot.provider, slot.workspaceType, slot.label,
          slot.modelsDesc, slot.usedPct, slot.status, slot.resetAt);
      }
    });
  } catch (error) {
    close({ checkpoint: false });
    throw error;
  }

  return { db, withTransaction, close };
}

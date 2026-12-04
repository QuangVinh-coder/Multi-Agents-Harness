/**
 * Mở SQLite, nâng cấp bộ bảng và cấp giao dịch ghi đồng bộ cho engine.
 * Kiểm số thế hệ phiên điều phối trong giao dịch để từ chối lệnh từ phiên cũ.
 */
import { createHash } from 'node:crypto';
import fileSystem from 'node:fs';
import filePath from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isSafeId, isSafeRelativePath } from '../core/safe_file_system_operation.mjs';

export const SCHEMA_VERSION = 30;
const PREVIOUS_SCHEMA_VERSION = 25;
const VERSION_26_SCHEMA_VERSION = 26;
const LEGACY_SCHEMA_VERSION = 23;
const PRE_CHAT_SCHEMA_VERSION = 24;
const SQLITE_BUSY_TIMEOUT_MS = 5000;

const CHAT_SCHEMA = `
  CREATE TABLE IF NOT EXISTS chat_runs (
    run_id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    request_id TEXT NOT NULL,
    body_digest TEXT NOT NULL,
    status TEXT NOT NULL,
    profile_reference TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    started_at TEXT,
    finished_at TEXT,
    UNIQUE (project_id, request_id)
  ) STRICT;

  CREATE UNIQUE INDEX IF NOT EXISTS idx_chat_runs_one_active_per_session
    ON chat_runs (project_id, task_id, session_id)
    WHERE status IN ('PENDING', 'RUNNING', 'STOPPING', 'STOP_UNVERIFIED');

  CREATE TABLE IF NOT EXISTS chat_messages (
    message_id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    run_id TEXT REFERENCES chat_runs (run_id) ON DELETE SET NULL,
    sequence_number INTEGER NOT NULL CHECK (sequence_number >= 0),
    role TEXT NOT NULL,
    body_text TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE (project_id, task_id, session_id, sequence_number),
    UNIQUE (message_id, project_id, task_id)
  ) STRICT;

  CREATE TABLE IF NOT EXISTS chat_attachments (
    attachment_id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    message_id TEXT,
    storage_filename TEXT NOT NULL UNIQUE,
    content_type TEXT NOT NULL,
    content_length INTEGER NOT NULL CHECK (content_length >= 0),
    content_sha256 TEXT NOT NULL CHECK (length(content_sha256) = 64),
    created_at TEXT NOT NULL,
    FOREIGN KEY (message_id, project_id, task_id)
      REFERENCES chat_messages (message_id, project_id, task_id)
      ON DELETE CASCADE
  ) STRICT;
`;

const CHAT_REWIND_SCHEMA = `
  CREATE TABLE IF NOT EXISTS chat_conversations (
    project_id TEXT NOT NULL,
    task_id TEXT NOT NULL REFERENCES tasks(task_id) ON DELETE CASCADE,
    session_id TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0),
    updated_at TEXT NOT NULL,
    PRIMARY KEY (project_id, task_id, session_id)
  ) STRICT;

  CREATE TABLE IF NOT EXISTS chat_message_retirements (
    message_id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    request_id TEXT NOT NULL,
    retired_at TEXT NOT NULL,
    FOREIGN KEY (project_id, task_id, session_id)
      REFERENCES chat_conversations(project_id, task_id, session_id) ON DELETE CASCADE
  ) STRICT;

  CREATE TABLE IF NOT EXISTS chat_rewind_previews (
    preview_id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    target_message_id TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK (revision >= 0),
    message_ids_json TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (project_id, task_id, session_id)
      REFERENCES chat_conversations(project_id, task_id, session_id) ON DELETE CASCADE
  ) STRICT;

  CREATE TABLE IF NOT EXISTS chat_rewind_commits (
    project_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    request_id TEXT NOT NULL,
    payload_digest TEXT NOT NULL,
    result_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (project_id, task_id, session_id, request_id),
    FOREIGN KEY (project_id, task_id, session_id)
      REFERENCES chat_conversations(project_id, task_id, session_id) ON DELETE CASCADE
  ) STRICT;

  CREATE TABLE IF NOT EXISTS chat_file_history (
    run_id TEXT PRIMARY KEY REFERENCES chat_runs(run_id) ON DELETE CASCADE,
    project_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    lane_id TEXT NOT NULL,
    workspace_device TEXT NOT NULL,
    workspace_file TEXT NOT NULL,
    prepared_sha256 TEXT NOT NULL CHECK (length(prepared_sha256) = 64),
    completed_sha256 TEXT CHECK (completed_sha256 IS NULL OR length(completed_sha256) = 64),
    status TEXT NOT NULL CHECK (status IN ('PREPARED', 'READY')),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  ) STRICT;

  CREATE TABLE IF NOT EXISTS chat_rewind_file_previews (
    preview_id TEXT PRIMARY KEY REFERENCES chat_rewind_previews(preview_id) ON DELETE CASCADE,
    project_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    run_id TEXT NOT NULL REFERENCES chat_file_history(run_id) ON DELETE CASCADE,
    manifest_sha256 TEXT NOT NULL CHECK (length(manifest_sha256) = 64),
    changes_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (project_id, task_id, session_id)
      REFERENCES chat_conversations(project_id, task_id, session_id) ON DELETE CASCADE
  ) STRICT;

  CREATE TABLE IF NOT EXISTS chat_rewind_file_intents (
    intent_id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    request_id TEXT NOT NULL,
    preview_id TEXT NOT NULL REFERENCES chat_rewind_file_previews(preview_id) ON DELETE CASCADE,
    run_id TEXT NOT NULL REFERENCES chat_file_history(run_id) ON DELETE CASCADE,
    manifest_sha256 TEXT NOT NULL CHECK (length(manifest_sha256) = 64),
    payload_digest TEXT NOT NULL CHECK (length(payload_digest) = 64),
    status TEXT NOT NULL CHECK (status IN ('APPLYING', 'UNCERTAIN', 'COMPLETED')),
    progress_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (project_id, task_id, session_id, request_id),
    FOREIGN KEY (project_id, task_id, session_id)
      REFERENCES chat_conversations(project_id, task_id, session_id) ON DELETE CASCADE
  ) STRICT;

  CREATE UNIQUE INDEX IF NOT EXISTS idx_chat_rewind_file_intents_one_active
    ON chat_rewind_file_intents (project_id, task_id, session_id)
    WHERE status IN ('APPLYING', 'UNCERTAIN');
`;

const CHAT_USAGE_WAIT_SCHEMA = `
  CREATE TABLE IF NOT EXISTS chat_usage_waits (
    run_id TEXT PRIMARY KEY REFERENCES chat_runs(run_id) ON DELETE CASCADE,
    project_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    request_id TEXT NOT NULL,
    request_digest TEXT NOT NULL CHECK (length(request_digest) = 64),
    requested_profile_id TEXT NOT NULL,
    profile_candidates_json TEXT NOT NULL,
    chat_input_json TEXT NOT NULL,
    user_message_id TEXT NOT NULL,
    assistant_message_id TEXT NOT NULL,
    assistant_sequence_number INTEGER NOT NULL CHECK (assistant_sequence_number >= 0),
    next_check_at_utc TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('WAITING', 'DISPATCHED', 'STARTED', 'COMPLETED',
      'MID_RUN_PAUSED', 'CANCELLED', 'UNRESOLVED')),
    selected_profile_id TEXT,
    claim_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (project_id, task_id, session_id, request_id)
  ) STRICT;

  CREATE INDEX IF NOT EXISTS idx_chat_usage_wait_due
    ON chat_usage_waits (state, next_check_at_utc);
`;

/** Chuẩn hóa tên trạng thái v25 cũ rồi bảo đảm index khóa đủ vòng đời chạy chat. */
function ensureChatRunActiveIndex(db) {
  db.prepare("UPDATE chat_runs SET status = 'STOP_UNVERIFIED' WHERE status = 'UNVERIFIED'").run();
  const indexSql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?")
    .get('idx_chat_runs_one_active_per_session')?.sql?.toUpperCase() ?? '';
  const activeRunStatuses = ['PENDING', 'WAITING_USAGE', 'RUNNING', 'STOPPING', 'STOP_UNVERIFIED'];
  const indexHasAllActiveStatuses = activeRunStatuses.every((status) => indexSql.includes(`'${status}'`));
  if (indexHasAllActiveStatuses) return;
  db.exec(`
    DROP INDEX IF EXISTS idx_chat_runs_one_active_per_session;
    CREATE UNIQUE INDEX idx_chat_runs_one_active_per_session
      ON chat_runs (project_id, task_id, session_id)
      WHERE status IN ('PENDING', 'WAITING_USAGE', 'RUNNING', 'STOPPING', 'STOP_UNVERIFIED');
  `);
}

export const DEFAULT_ACCOUNT_SLOTS = Object.freeze([
  Object.freeze({
    slotId: 'acc1-business',
    provider: 'codex',
    workspaceType: 'BUSINESS',
    label: 'Business Workspace (CODEX_HOME=acc1-business)',
    modelsDesc: 'gpt-6.2-sol (high / xhigh) & gpt-6.2-astra (medium) — Dynamic Live-Usage Allocation',
    usedPct: 45,
    status: 'ACTIVE',
    resetAt: '2026-11-26T11:00:00+07:00',
  }),
  Object.freeze({
    slotId: 'acc1-personal',
    provider: 'codex',
    workspaceType: 'PERSONAL',
    label: 'Personal Workspace (CODEX_HOME=acc1-personal)',
    modelsDesc: 'gpt-6.2-sol (high) — Coding & Multi-Agent Fan-out (Dynamic Live-Usage Allocation)',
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
    data_classification TEXT NOT NULL DEFAULT 'STANDARD',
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
    state TEXT NOT NULL CHECK(state IN ('RESERVED','RUNNING','EXITED','FAILED_TO_START','START_UNKNOWN','STOP_UNVERIFIED','COMMITTED')),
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
    WHERE state IN ('RESERVED','RUNNING','START_UNKNOWN','STOP_UNVERIFIED');
  CREATE INDEX IF NOT EXISTS m32_workers_project ON worker_runs(project_id, state);
  CREATE INDEX IF NOT EXISTS m32_steering_task ON steering_events(task_id, state, created_at_utc);
  CREATE INDEX IF NOT EXISTS m32_archives_task ON janitor_archives(task_id, state);
`;

/**
 * Thêm vào bảng từng cột migration mà schema hiện tại chưa có.
 * @param db Kết nối SQLite đang mở.
 * @param definitions Các bộ tên bảng, tên cột và kiểu SQLite.
 */
function addColumns(db, definitions) {
  // Kiểm tra từng cột của migration và chỉ ALTER TABLE khi schema chưa có cột đó.
  for (const [tableName, columnName, columnType] of definitions) {
    const columns = db.prepare(`PRAGMA table_info(${tableName})`).all();
    if (!columns.some((col) => col.name === columnName)) {
      db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${columnType}`);
    }
  }
}

/**
 * Bổ sung cột cho schema cũ. Với bản so sánh thiếu lane, chọn lane có rowid lớn nhất trong cùng task và revision.
 * Nếu không tìm được lane khớp, trường này giữ NULL.
 * @param db Kết nối SQLite đang chạy migration.
 */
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

/**
 * Kiểm tra phiên Owner còn giữ số thế hệ điều phối đã gửi trong yêu cầu.
 * @param db Kết nối SQLite đang giữ giao dịch ghi. Bên gọi giữ giao dịch tới khi ghi xong.
 * @param sessionId ID phiên Owner cần kiểm tra.
 * @param generation Số thế hệ trong yêu cầu. Một phiên điều phối mới có số khác phiên cũ.
 * @returns Hàng phiên đang khớp số thế hệ.
 * @throws ERR_INVALID_ORCHESTRATOR_GENERATION khi số sai định dạng, ERR_STALE_ORCHESTRATOR_GENERATION khi phiên đã đổi.
 */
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

/**
 * Chạy thao tác dưới khóa ghi SQLite và xác nhận giao dịch ngay khi thao tác trả về.
 * @param db Kết nối SQLite chưa mở giao dịch khác.
 * @param fn Hàm đồng bộ. Phải ghi xong khi trả về vì giao dịch không chờ Promise.
 * @returns Giá trị của fn. Nếu fn hoặc lệnh xác nhận ném lỗi, thử hoàn tác rồi ném lại lỗi gốc.
 */
export function withImmediateTransaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch {
      // Giữ lỗi gốc nếu SQLite đã tự kết thúc giao dịch hoặc rollback thất bại.
    }
    throw error;
  }
}

/**
 * Tạo bản sao lưu SQLite đơn tệp nhất quán xử lý đúng WAL bằng VACUUM INTO, tính SHA-256 và kiểm PRAGMA integrity_check.
 * @param database Kết nối SQLite đang mở.
 * @param backupFilePath Đường dẫn tệp sao lưu đích (chưa tồn tại).
 * @returns Thông tin bản sao lưu gồm đường dẫn, SHA-256, dung lượng byte và trạng thái toàn vẹn.
 */
export function createConsistentDatabaseBackup(database, backupFilePath) {
  const resolvedBackupPath = filePath.resolve(backupFilePath);
  fileSystem.mkdirSync(filePath.dirname(resolvedBackupPath), { recursive: true });
  if (fileSystem.existsSync(resolvedBackupPath)) {
    fileSystem.rmSync(resolvedBackupPath, { force: true });
  }
  const escapedLiteralPath = resolvedBackupPath.replaceAll("'", "''");
  database.exec(`VACUUM INTO '${escapedLiteralPath}'`);
  const backupBytes = fileSystem.readFileSync(resolvedBackupPath);
  const backupSha256 = createHash('sha256').update(backupBytes).digest('hex');
  const verificationDatabase = new DatabaseSync(resolvedBackupPath, { readOnly: true });
  try {
    const integrityRow = verificationDatabase.prepare('PRAGMA integrity_check').get();
    if (integrityRow?.integrity_check !== 'ok') {
      throw Object.assign(new Error('ERROR_DATABASE_BACKUP_INTEGRITY_FAILED'), {
        code: 'ERROR_DATABASE_BACKUP_INTEGRITY_FAILED',
      });
    }
  } finally {
    verificationDatabase.close();
  }
  return {
    backupPath: resolvedBackupPath,
    sha256: backupSha256,
    byteLength: backupBytes.length,
    integrityOk: true,
  };
}

/** Nâng cấp bảng worker_runs lên v26 (thêm trạng thái STOP_UNVERIFIED) và gắn trigger dọn cascade khi xóa task. */
function migrateToVersion26(database) {
  const tableDefinition = database.prepare(
    "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'worker_runs'",
  ).get()?.sql ?? '';
  if (tableDefinition && !tableDefinition.includes("'STOP_UNVERIFIED'")) {
    database.exec(`
      DROP TRIGGER IF EXISTS trg_tasks_before_delete_cascade;
      CREATE TABLE worker_runs_version_26 (
        run_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, project_id TEXT NOT NULL,
        task_id TEXT NOT NULL REFERENCES tasks(task_id), lane_id TEXT NOT NULL REFERENCES lanes(lane_id),
        grant_id TEXT NOT NULL REFERENCES assignment_grants(grant_id),
        profile_id TEXT NOT NULL REFERENCES account_profiles(profile_id),
        launch_generation INTEGER NOT NULL, request_id TEXT NOT NULL, request_sha256 TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('RESERVED','RUNNING','EXITED','FAILED_TO_START','START_UNKNOWN','STOP_UNVERIFIED','COMMITTED')),
        pid INTEGER, process_start_ms INTEGER, exit_code INTEGER, exit_signal TEXT,
        effective_fast_mode INTEGER NOT NULL CHECK(effective_fast_mode IN (0,1)),
        evaluated_at_utc TEXT NOT NULL, result_json TEXT, updated_at_utc TEXT NOT NULL,
        UNIQUE(session_id, request_id)
      );
      INSERT INTO worker_runs_version_26 SELECT * FROM worker_runs;
      DROP TABLE worker_runs;
      ALTER TABLE worker_runs_version_26 RENAME TO worker_runs;
      CREATE UNIQUE INDEX IF NOT EXISTS m32_worker_live_lane ON worker_runs(lane_id)
        WHERE state IN ('RESERVED','RUNNING','START_UNKNOWN','STOP_UNVERIFIED');
      CREATE INDEX IF NOT EXISTS m32_workers_project ON worker_runs(project_id, state);
    `);
  }
  createTaskDeletionTrigger(database);
}

/** Cập nhật dọn dữ liệu vận hành theo phiên bản, giữ nhật ký kiểm toán và quyết định. */
function createTaskDeletionTrigger(database, includeDependencies = false) {
  database.exec(`
    DROP TRIGGER IF EXISTS trg_tasks_before_delete_cascade;
    CREATE TRIGGER trg_tasks_before_delete_cascade
    BEFORE DELETE ON tasks
    BEGIN
      ${includeDependencies ? `
        DELETE FROM lane_resume_intents WHERE task_id = OLD.task_id;
        DELETE FROM lane_dependency_edges WHERE task_id = OLD.task_id;
      ` : ''}
      DELETE FROM worker_runs WHERE task_id = OLD.task_id;
      DELETE FROM steering_events WHERE task_id = OLD.task_id;
      DELETE FROM janitor_archives WHERE task_id = OLD.task_id;
      DELETE FROM chat_attachments WHERE task_id = OLD.task_id;
      DELETE FROM chat_messages WHERE task_id = OLD.task_id;
      DELETE FROM chat_runs WHERE task_id = OLD.task_id;
      DELETE FROM verdicts WHERE task_id = OLD.task_id;
      DELETE FROM messages WHERE task_id = OLD.task_id;
      DELETE FROM timeline_events WHERE task_id = OLD.task_id;
      DELETE FROM shadow_diffs WHERE task_id = OLD.task_id;
      DELETE FROM lanes WHERE task_id = OLD.task_id;
      DELETE FROM assignment_grants WHERE task_id = OLD.task_id;
    END;
  `);
}

const PHASE2_ACCOUNT_PROFILE_COLUMNS = [
  ['account_profiles', 'canonical_user_id', 'TEXT'],
  ['account_profiles', 'workspace_id', 'TEXT'],
  ['account_profiles', 'workspace_name', 'TEXT'],
  ['account_profiles', 'email_hash', 'TEXT'],
  ['account_profiles', 'plan_type', 'TEXT'],
  ['account_profiles', 'display_label', 'TEXT'],
  ['account_profiles', 'capabilities_json', 'TEXT'],
  ['account_profiles', 'compliance_status', "TEXT NOT NULL DEFAULT 'ALLOWED'"],
  ['account_profiles', 'auth_state', "TEXT NOT NULL DEFAULT 'AUTHENTICATED'"],
  ['account_profiles', 'last_error_code', 'TEXT'],
  ['account_profiles', 'updated_at_utc', 'TEXT'],
];

const PHASE2_SCHEMA = `
  CREATE TABLE IF NOT EXISTS session_authority_leases (
    session_id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    orchestrator_id TEXT NOT NULL,
    authority_generation INTEGER NOT NULL,
    owner_pid INTEGER NOT NULL,
    owner_process_start_ms INTEGER NOT NULL,
    heartbeat_at_utc TEXT NOT NULL,
    expires_at_utc TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('ACTIVE', 'RELEASED', 'EXPIRED'))
  );
  CREATE TABLE IF NOT EXISTS task_ownership_leases (
    task_id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    writer_lane_id TEXT,
    writer_pid INTEGER,
    writer_process_start_ms INTEGER,
    lease_version INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL CHECK (status IN ('ACTIVE', 'HANDOFF_PENDING', 'TRANSFERRED', 'RELEASED')),
    updated_at_utc TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS cross_provider_approvals (
    approval_id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    task_id TEXT,
    from_provider TEXT NOT NULL,
    to_provider TEXT NOT NULL,
    from_profile_id TEXT,
    to_profile_id TEXT,
    from_workspace_type TEXT NOT NULL,
    to_workspace_type TEXT NOT NULL,
    data_classification TEXT NOT NULL,
    role TEXT NOT NULL,
    target_model TEXT NOT NULL,
    target_effort TEXT NOT NULL,
    reason TEXT NOT NULL,
    capability_summary_json TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'EXPIRED', 'CONSUMED')),
    expires_at_utc TEXT NOT NULL,
    created_at_utc TEXT NOT NULL,
    decided_at_utc TEXT,
    decision_channel TEXT
  );
  CREATE TABLE IF NOT EXISTS compliance_policy_revocations (
    policy_key TEXT PRIMARY KEY,
    status TEXT NOT NULL,
    reason TEXT NOT NULL,
    revoked_at_utc TEXT NOT NULL,
    min_harness_version TEXT
  );
  CREATE TABLE IF NOT EXISTS remediation_attempt_records (
    record_id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    lane_id TEXT NOT NULL,
    finding_id TEXT NOT NULL,
    canonical_fingerprint TEXT NOT NULL,
    strategy_fingerprint TEXT NOT NULL,
    strategy_description TEXT NOT NULL,
    model TEXT,
    agent TEXT,
    grant_id TEXT,
    outcome TEXT NOT NULL,
    created_at_utc TEXT NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_account_profiles_canonical_identity
    ON account_profiles (provider, canonical_user_id, workspace_id)
    WHERE canonical_user_id IS NOT NULL AND workspace_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS idx_cross_provider_approvals_status
    ON cross_provider_approvals (status, created_at_utc);
  CREATE INDEX IF NOT EXISTS idx_remediation_attempt_records_finding
    ON remediation_attempt_records (task_id, lane_id, finding_id, created_at_utc);
`;

/** Nâng cấp schema lên phiên bản 27: Global Account Pool, Multi-Session Authority, Cross-Provider Approval, Compliance Revocation và System B Remediation Ledger. */
function migrateToVersion27(database) {
  addColumns(database, PHASE2_ACCOUNT_PROFILE_COLUMNS);
  database.exec(PHASE2_SCHEMA);
}

/**
 * Đọc cấu hình lượt Codex đã lưu và đối chiếu với phạm vi của bản ghi chờ.
 * @param {object} source Bản ghi gồm payload chờ, project, task và hồ sơ được yêu cầu.
 * @param {string|null} laneId Làn ghi tệp của lượt nguồn nếu nhật ký đã lưu.
 * @returns Cấu hình đã lưu, hoặc null nếu checkpoint bị hỏng hay lệch phạm vi.
 */
export function readSavedCodexPause(source, laneId) {
  let savedInput;
  try {
    savedInput = JSON.parse(source.chat_input_json);
  } catch {
    return null;
  }
  const chatInput = savedInput && Object.hasOwn(savedInput, 'chatInput') ? savedInput.chatInput : savedInput;
  const checkpoint = savedInput?.providerCheckpoint;
  if (!chatInput || chatInput.mode !== 'workspace_write' || chatInput.projectId !== source.project_id ||
    chatInput.taskId !== source.task_id || !isSafeId(chatInput.laneId) ||
    (laneId !== null && chatInput.laneId !== laneId) ||
    !isSafeId(chatInput.profileId) || chatInput.profileId !== source.requested_profile_id ||
    typeof chatInput.fast !== 'boolean' ||
    typeof chatInput.model !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(chatInput.model) ||
    !isSafeId(chatInput.effort) ||
    checkpoint?.provider !== 'codex' ||
    (Object.hasOwn(chatInput, 'provider') && chatInput.provider !== checkpoint.provider) ||
    typeof checkpoint.threadId !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(checkpoint.threadId)) {
    return null;
  }
  const completedPaths = checkpoint.completedFileChangePaths;
  if (!Array.isArray(completedPaths) || completedPaths.length === 0 ||
    new Set(completedPaths).size !== completedPaths.length || !completedPaths.every(isSafeRelativePath)) return null;
  // Bộ ghi v27 lưu provider trong checkpoint; chatInput có thể chưa có trường này.
  return { model: chatInput.model, effort: chatInput.effort, provider: checkpoint.provider, fast: chatInput.fast };
}

/** Điền metadata còn trống cho lượt cũ; quyền tiếp tục vẫn được kiểm khi mở lại chat. */
function backfillPausedCodexRuns(database) {
  const sources = database.prepare(`
    SELECT run.run_id, run.project_id, run.task_id, run.model, run.effort, run.provider,
      wait.chat_input_json, wait.requested_profile_id, history.lane_id
    FROM chat_runs AS run
    JOIN chat_usage_waits AS wait ON wait.run_id = run.run_id AND wait.project_id = run.project_id
      AND wait.task_id = run.task_id AND wait.session_id = run.session_id
    LEFT JOIN chat_file_history AS history ON history.run_id = run.run_id
    LEFT JOIN account_profiles AS profile ON profile.project_id = run.project_id
      AND profile.profile_id = run.profile_reference
    WHERE run.status = 'PAUSED_QUOTA' AND wait.state = 'MID_RUN_PAUSED' AND run.session_id = run.task_id
      AND (profile.profile_id IS NULL OR profile.provider = 'codex')
      AND (history.run_id IS NULL OR (history.project_id = run.project_id AND history.task_id = run.task_id
        AND history.session_id = run.session_id))
  `);
  const update = database.prepare('UPDATE chat_runs SET model = ?, effort = ?, provider = ? WHERE run_id = ?');
  // Đọc từng lượt tạm dừng, giữ giá trị đã có và bỏ qua payload cũ không qua được đối chiếu.
  for (const source of sources.all()) {
    if (source.model?.trim() && source.effort?.trim() && source.provider?.trim()) continue;
    const saved = readSavedCodexPause(source, source.lane_id);
    if (!saved || (source.model?.trim() && source.model !== saved.model) ||
      (source.effort?.trim() && source.effort !== saved.effort) ||
      (source.provider?.trim() && source.provider !== saved.provider)) continue;
    update.run(source.model?.trim() ? source.model : saved.model, source.effort?.trim() ? source.effort : saved.effort,
      source.provider?.trim() ? source.provider : saved.provider, source.run_id);
  }
}

/** Thêm journal delta gắn với tin cha và khôi phục metadata của các lượt v27 đang tạm dừng. */
function migrateToVersion28(database) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS chat_message_deltas (
      message_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      task_id TEXT NOT NULL,
      sequence INTEGER NOT NULL CHECK (sequence >= 1),
      text_offset INTEGER NOT NULL CHECK (text_offset >= 0),
      delta_text TEXT NOT NULL,
      timestamp_utc TEXT NOT NULL,
      PRIMARY KEY (message_id, sequence),
      FOREIGN KEY (message_id, project_id, task_id)
        REFERENCES chat_messages (message_id, project_id, task_id)
        ON DELETE CASCADE
    ) STRICT;
    CREATE INDEX IF NOT EXISTS idx_chat_message_deltas_task
      ON chat_message_deltas (project_id, task_id, message_id, sequence);
  `);
  backfillPausedCodexRuns(database);
}

/** Tạo dữ liệu phụ thuộc và bổ sung metadata tùy chọn cho các bản ghi đã có. */
function migrateToVersion30(database) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS lane_dependency_edges (
      edge_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      task_id TEXT NOT NULL,
      consumer_lane_id TEXT NOT NULL,
      producer_lane_id TEXT,
      contract_identifier TEXT,
      required_contract_revision TEXT,
      required_contract_digest TEXT,
      required_producer_revision TEXT,
      satisfied_receipt_sha256 TEXT,
      status TEXT NOT NULL CHECK (status IN ('WAITING', 'SATISFIED', 'STALE', 'INVALIDATED')),
      created_at_utc TEXT NOT NULL,
      updated_at_utc TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS dependency_edges_by_producer
      ON lane_dependency_edges (project_id, producer_lane_id, status);
    CREATE INDEX IF NOT EXISTS dependency_edges_by_consumer
      ON lane_dependency_edges (project_id, consumer_lane_id, status);
    CREATE TABLE IF NOT EXISTS lane_resume_intents (
      intent_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      task_id TEXT NOT NULL,
      lane_id TEXT NOT NULL,
      checkpoint_revision TEXT NOT NULL,
      grant_id TEXT NOT NULL,
      deterministic_request_id TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('PENDING', 'CLAIMED', 'DISPATCHED', 'CANCELLED', 'STALE')),
      claimed_by_run_id TEXT,
      created_at_utc TEXT NOT NULL,
      updated_at_utc TEXT NOT NULL,
      UNIQUE(project_id, lane_id, checkpoint_revision, grant_id)
    );
    CREATE TABLE IF NOT EXISTS decision_records (
      record_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      task_id TEXT NOT NULL,
      lane_id TEXT,
      actor_id TEXT NOT NULL,
      role TEXT NOT NULL,
      candidate_revision TEXT,
      predeclared_criteria_json TEXT NOT NULL,
      provenance_summary_json TEXT NOT NULL,
      verdict_kind TEXT NOT NULL CHECK (verdict_kind IN ('APPROVE', 'REJECT_BOTH', 'ABSTAIN', 'ESCALATE')),
      hard_constraints_passed INTEGER NOT NULL CHECK (hard_constraints_passed IN (0, 1)),
      residual_risk TEXT,
      dissent_note TEXT,
      supersedes_record_id TEXT,
      material_new_evidence_ref TEXT,
      created_at_utc TEXT NOT NULL
    );
  `);
  const traceColumns = [
    'correlation_id', 'first_divergence_step_id', 'escape_gate', 'failure_family',
    'canonical_failure_pattern_id', 'context_digest', 'business_graph_sha256', 'sync_intent_id',
  ];
  addColumns(database, [
    ['messages', 'envelope_version', 'INTEGER'],
    ...['authority_level', 'content_sha256', 'business_graph_sha256', 'contract_revision',
      'canonical_issue_id', 'sync_intent_id'].map((column) => ['messages', column, 'TEXT']),
    ...['audit_events', 'timeline_events'].flatMap((table) =>
      traceColumns.map((column) => [table, column, 'TEXT'])),
    ...['sync_intent_id', 'channel_kind', 'canonical_issue_id', 'issue_alias_json', 'event_sequence_json']
      .map((column) => ['remediation_attempt_records', column, 'TEXT']),
  ]);
  database.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS remediation_attempt_sync_intent
      ON remediation_attempt_records (project_id, task_id, lane_id, sync_intent_id)
      WHERE sync_intent_id IS NOT NULL;
  `);
  createTaskDeletionTrigger(database, true);
}

/**
 * Mở harness_state.db, sao lưu bằng VACUUM INTO trước khi nâng schema và thêm tài khoản mặc định nếu bảng trống.
 * @param options.dataDir Thư mục chứa tệp SQLite. Tạo thư mục nếu cần.
 * @returns Kết nối SQLite, hàm chạy giao dịch đồng bộ và hàm đóng gọi lại được.
 * @throws ERR_HARNESS_SCHEMA_TOO_NEW khi tệp do phiên bản Harness mới hơn ghi.
 */
export function openHarnessDatabase({ dataDir }) {
  fileSystem.mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(filePath.join(dataDir, 'harness_state.db'));
  let closed = false;

  /**
   * Chạy callback đồng bộ trong giao dịch ghi SQLite.
   * @param fn Thao tác cần hoàn tất trước khi giao dịch commit.
   * @returns Kết quả của fn sau khi commit.
   */
  function withTransaction(fn) {
    return withImmediateTransaction(db, fn);
  }

  /**
   * Đóng kết nối một lần. Mặc định, thử ghi WAL vào tệp SQLite trước.
   * @param [options.checkpoint=true] Đặt false để bỏ lần yêu cầu checkpoint khi đóng sau lỗi khởi tạo hoặc nâng cấp.
   */
  function close({ checkpoint = true } = {}) {
    if (closed) return;
    // Nếu lấy được khóa, nhập các thay đổi từ nhật ký ghi trước (WAL) vào tệp SQLite rồi thu gọn nhật ký.
    try {
      if (checkpoint) db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    } catch {
      // Vẫn đóng kết nối để SQLite có thể phục hồi WAL ở lần mở sau.
    }
    db.close();
    closed = true;
  }

  /**
   * Trả phiên bản schema và từ chối DB do phiên bản Harness mới hơn ghi.
   * @returns Số phiên bản trong PRAGMA user_version.
   */
  const checkVersion = () => {
    const { user_version: version } = db.prepare('PRAGMA user_version').get();
    // Từ chối schema tương lai trước khi đổi journal mode hoặc ghi dữ liệu.
    if (version > SCHEMA_VERSION) {
      throw Object.assign(new Error('ERR_HARNESS_SCHEMA_TOO_NEW'), { code: 'ERR_HARNESS_SCHEMA_TOO_NEW' });
    }
    return version;
  };

  let migrationBackup = null;
  try {
    // Luôn đặt busy_timeout trước để tránh SQLITE_BUSY khi nhiều tiến trình cùng chạm DB.
    db.exec(`PRAGMA busy_timeout = ${SQLITE_BUSY_TIMEOUT_MS};`);
    const initialVersion = checkVersion();
    // Trước mọi migration trên DB đã tồn tại, tạo bản sao lưu đơn tệp nhất quán bằng VACUUM INTO.
    if (initialVersion > 0 && initialVersion < SCHEMA_VERSION) {
      const backupFileName = `harness_state.v${initialVersion}-${Date.now()}.bak.db`;
      migrationBackup = createConsistentDatabaseBackup(
        db,
        filePath.join(dataDir, 'backups', backupFileName),
      );
    }
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA foreign_keys = ON;
    `);
    withTransaction(() => {
      const version = checkVersion();
      if (version < PRE_CHAT_SCHEMA_VERSION) {
        db.exec(SCHEMA);
        if (version < LEGACY_SCHEMA_VERSION) migrateLegacySchema(db);
        addColumns(db, M32_COLUMNS);
        db.exec(M32_SCHEMA);
      }
      if (version < PREVIOUS_SCHEMA_VERSION) {
        db.exec(CHAT_SCHEMA);
      }
      // Bổ sung dữ liệu phụ cho Rewind và lịch chờ quota trước khi chốt v26.
      db.exec(CHAT_REWIND_SCHEMA);
      db.exec(CHAT_USAGE_WAIT_SCHEMA);
      addColumns(db, [['chat_rewind_file_intents', 'request_json', 'TEXT']]);
      // V28 tạo trước bản vá vẫn mở được; history có thể đọc cấu hình từ checkpoint nếu cột còn trống.
      addColumns(db, [['chat_runs', 'model', 'TEXT'], ['chat_runs', 'effort', 'TEXT'], ['chat_runs', 'provider', 'TEXT']]);
      ensureChatRunActiveIndex(db);
      if (version < VERSION_26_SCHEMA_VERSION) {
        migrateToVersion26(db);
      }
      if (version < 27) {
        migrateToVersion27(db);
      }
      if (version < 28) {
        migrateToVersion28(db);
      }
      if (version < 29) {
        addColumns(db, [['projects', 'data_classification', "TEXT NOT NULL DEFAULT 'STANDARD'"]]);
        db.exec(`
          CREATE TABLE IF NOT EXISTS remote_access_tokens (
            token_id TEXT PRIMARY KEY,
            token_sha256 TEXT NOT NULL UNIQUE,
            label TEXT NOT NULL,
            created_at_utc TEXT NOT NULL,
            expires_at_utc TEXT NOT NULL,
            revoked_at_utc TEXT,
            last_used_at_utc TEXT
          );
          CREATE INDEX IF NOT EXISTS remote_access_tokens_digest ON remote_access_tokens (token_sha256);
          CREATE INDEX IF NOT EXISTS remote_access_tokens_expiry ON remote_access_tokens (expires_at_utc);
        `);
      }
      if (version < 30) migrateToVersion30(db);
      if (!db.prepare('SELECT 1 FROM account_pool LIMIT 1').get()) {
        const insert = db.prepare(`
          INSERT INTO account_pool
            (slot_id, provider, workspace_type, label, models_desc, used_pct, status, reset_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `);
        // Bảng account_pool đang trống; thêm từng slot mặc định để Harness có tài khoản ban đầu.
        for (const slot of DEFAULT_ACCOUNT_SLOTS) {
          insert.run(slot.slotId, slot.provider, slot.workspaceType, slot.label,
            slot.modelsDesc, slot.usedPct, slot.status, slot.resetAt);
        }
      }
      if (version < SCHEMA_VERSION) db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    });
  } catch (error) {
    close({ checkpoint: false });
    throw error;
  }

  return { db, withTransaction, close, migrationBackup };
}

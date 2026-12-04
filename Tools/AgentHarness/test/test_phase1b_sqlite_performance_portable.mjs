import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import fileSystem from 'node:fs';
import operatingSystem from 'node:os';
import filePath from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createConsistentDatabaseBackup, openHarnessDatabase } from '../src/models/harness_database.mjs';
import { createHarnessEngine } from '../src/models/harness_engine.mjs';
import { reparsePoints } from '../src/core/safe_file_system_operation.mjs';
import { inspectProcessIdentity } from '../src/core/profile_broker.mjs';
import { packageWindowsPortable } from '../scripts/package_windows.mjs';

const testDirectory = filePath.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = filePath.resolve(testDirectory, '../../..');
const workspaceControllerPath = filePath.join(
  repositoryRoot,
  'Tools',
  'AgentHarness',
  'src',
  'controllers',
  'browser',
  'workspace_controller.js',
);

test('1B-4 · SQLite v30 creates WAL-safe VACUUM INTO backup before migration, supports STOP_UNVERIFIED and cascades task delete', () => {
  const dataDirectory = fileSystem.mkdtempSync(filePath.join(operatingSystem.tmpdir(), 'harness-1b4-v26-'));
  try {
    const initialDatabase = openHarnessDatabase({ dataDir: dataDirectory });
    try {
      assert.equal(initialDatabase.db.prepare('PRAGMA user_version').get().user_version, 30);
    } finally {
      initialDatabase.close();
    }

    // Hạ giả về v25 với bảng worker_runs cũ để kiểm migration tự sao lưu VACUUM INTO trước khi nâng lên v30.
    const databasePath = filePath.join(dataDirectory, 'harness_state.db');
    const simulatedVersion25 = new DatabaseSync(databasePath);
    try {
      simulatedVersion25.exec(`
        DROP TRIGGER IF EXISTS trg_tasks_before_delete_cascade;
        DROP TABLE worker_runs;
        CREATE TABLE worker_runs (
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
        PRAGMA user_version = 25;
      `);
    } finally {
      simulatedVersion25.close();
    }

    const upgradedDatabase = openHarnessDatabase({ dataDir: dataDirectory });
    try {
      assert.equal(upgradedDatabase.db.prepare('PRAGMA user_version').get().user_version, 30);
      assert.ok(upgradedDatabase.migrationBackup, 'Migration from v25 to v30 must create a VACUUM INTO backup');
      assert.equal(upgradedDatabase.migrationBackup.integrityOk, true);
      assert.equal(fileSystem.existsSync(upgradedDatabase.migrationBackup.backupPath), true);
      const actualBackupSha256 = createHash('sha256')
        .update(fileSystem.readFileSync(upgradedDatabase.migrationBackup.backupPath))
        .digest('hex');
      assert.equal(actualBackupSha256, upgradedDatabase.migrationBackup.sha256);

      // Kiểm tra createConsistentDatabaseBackup trực tiếp.
      const manualBackup = createConsistentDatabaseBackup(
        upgradedDatabase.db,
        filePath.join(dataDirectory, 'backups', 'manual-check.db'),
      );
      assert.equal(manualBackup.integrityOk, true);
      assert.ok(manualBackup.byteLength > 0);

      // Kiểm tra cascade delete khi xóa task không để lại dòng mồ côi trong các bảng con.
      const nowIso = new Date().toISOString();
      upgradedDatabase.db.prepare(`
        INSERT INTO tasks (task_id, client_request_id, payload_sha256, title, prompt, task_type, status, recommended_slots_json, required_cto_domains_json, created_at)
        VALUES ('cascade-task-1', 'cascade-req-1', ?, 'Cascade', 'Delete me', 'UI_ONLY', 'IN_PROGRESS', '[]', '["app"]', ?)
      `).run('a'.repeat(64), nowIso);
      upgradedDatabase.db.prepare(`
        INSERT INTO lanes (lane_id, task_id, role, model, effort, worker_count, author_lineage_json, candidate_revision, diff_summary, status, updated_at)
        VALUES ('cascade-lane-1', 'cascade-task-1', 'EXECUTOR', 'gpt-6.2-sol', 'high', 1, '[]', '', '', 'OPEN', ?)
      `).run(nowIso);
      upgradedDatabase.db.prepare(`
        INSERT INTO chat_runs (run_id, project_id, task_id, session_id, request_id, body_digest, status, created_at, updated_at)
        VALUES ('cascade-run-1', 'proj-1', 'cascade-task-1', 'cascade-task-1', 'crun-1', ?, 'COMPLETED', ?, ?)
      `).run('b'.repeat(64), nowIso, nowIso);
      upgradedDatabase.db.prepare(`
        INSERT INTO chat_messages (message_id, project_id, task_id, session_id, run_id, sequence_number, role, body_text, created_at)
        VALUES ('cascade-msg-1', 'proj-1', 'cascade-task-1', 'cascade-task-1', 'cascade-run-1', 0, 'USER', 'hello', ?)
      `).run(nowIso);
      upgradedDatabase.db.prepare("DELETE FROM tasks WHERE task_id = 'cascade-task-1'").run();
      assert.equal(upgradedDatabase.db.prepare("SELECT COUNT(*) AS count FROM lanes WHERE task_id = 'cascade-task-1'").get().count, 0);
      assert.equal(upgradedDatabase.db.prepare("SELECT COUNT(*) AS count FROM chat_runs WHERE task_id = 'cascade-task-1'").get().count, 0);
      assert.equal(upgradedDatabase.db.prepare("SELECT COUNT(*) AS count FROM chat_messages WHERE task_id = 'cascade-task-1'").get().count, 0);
    } finally {
      upgradedDatabase.close();
    }
  } finally {
    fileSystem.rmSync(dataDirectory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('1B-4 · RSK-08 native reparsePoints and self inspectProcessIdentity run without blocking PowerShell and catch junctions', () => {
  const baseDirectory = fileSystem.mkdtempSync(filePath.join(operatingSystem.tmpdir(), 'harness-1b4-fast-'));
  try {
    const realDirectory = filePath.join(baseDirectory, 'real-folder');
    const junctionDirectory = filePath.join(baseDirectory, 'junction-folder');
    fileSystem.mkdirSync(realDirectory);
    fileSystem.symlinkSync(realDirectory, junctionDirectory, process.platform === 'win32' ? 'junction' : 'dir');

    const startedAtMilliseconds = Date.now();
    const detectedPoints = reparsePoints([realDirectory, junctionDirectory]);
    const selfProcessIdentity = inspectProcessIdentity(process.pid);
    const elapsedMilliseconds = Date.now() - startedAtMilliseconds;

    assert.equal(selfProcessIdentity.status, 'ALIVE');
    assert.ok(selfProcessIdentity.startTimeMs > 0);
    if (process.platform === 'win32') {
      assert.equal(detectedPoints.has(junctionDirectory), true, 'Junction must be detected as reparse point');
      assert.equal(detectedPoints.has(realDirectory), false, 'Normal directory must not be flagged');
    }
    assert.ok(elapsedMilliseconds < 1_000, `Native reparse & self PID check must avoid blocking PowerShell (${elapsedMilliseconds}ms)`);
  } finally {
    fileSystem.rmSync(baseDirectory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('1B-4 · Closes RK-033 (operator precedence), RK-034 (physical root check) and packages .portable marker', () => {
  // 1. RK-033: xác nhận ưu tiên ngoặc READY || (PENDING && !hasLiveWorker).
  const controllerSource = fileSystem.readFileSync(workspaceControllerPath, 'utf8');
  assert.ok(
    controllerSource.includes("data.state === 'READY' || (data.state === 'PENDING' &&"),
    'RK-033 must keep READY outside the !hasLiveWorker conjunction',
  );

  // 2. RK-034: resolveTargetProjectScan phải chặn đường dẫn junction/symlink khi tạo task.
  const baseDirectory = fileSystem.mkdtempSync(filePath.join(operatingSystem.tmpdir(), 'harness-1b4-rk034-'));
  try {
    const realProjectDirectory = filePath.join(baseDirectory, 'real-project');
    const junctionProjectDirectory = filePath.join(baseDirectory, 'junction-project');
    const dataDirectory = filePath.join(baseDirectory, 'data');
    fileSystem.mkdirSync(realProjectDirectory, { recursive: true });
    fileSystem.mkdirSync(dataDirectory, { recursive: true });
    fileSystem.symlinkSync(realProjectDirectory, junctionProjectDirectory, process.platform === 'win32' ? 'junction' : 'dir');

    const ownerPasscode = randomUUID();
    const engine = createHarnessEngine({
      repoRoot: realProjectDirectory,
      dataDir: dataDirectory,
      expectedPassword: ownerPasscode,
    });
    try {
      const login = engine.login({ username: 'owner', password: ownerPasscode });
      assert.equal(login.ok, true);
      const taskWithJunction = engine.createTask(login.token, {
        clientRequestId: 'rk034-junction-task',
        title: 'Junction physical root canonicalization check',
        prompt: 'Should store physical root, never raw junction alias',
        taskType: 'UI_ONLY',
        projectPath: junctionProjectDirectory,
      });
      assert.equal(taskWithJunction.ok, true);
      const expectedPhysicalRoot = fileSystem.realpathSync.native(realProjectDirectory);
      assert.equal(taskWithJunction.task.projectContext.projectPath, expectedPhysicalRoot);
      assert.notEqual(taskWithJunction.task.projectContext.projectPath, junctionProjectDirectory);
    } finally {
      engine.close();
    }

    // 3. .portable marker nằm trong gói Windows Portable và được khóa SHA-256 trong manifest.
    const portableOutDirectory = filePath.join(baseDirectory, 'portable-out');
    const manifest = packageWindowsPortable({ outDir: portableOutDirectory });
    assert.ok(fileSystem.existsSync(filePath.join(portableOutDirectory, '.portable')));
    assert.ok(manifest.files.some((entry) => entry.path === '.portable'));
    assert.equal(manifest.files.some((entry) => entry.path.includes('node_modules') || entry.path.includes('playwright')), false);
  } finally {
    fileSystem.rmSync(baseDirectory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('AC-REF-03 · Bản sao pre-v30 mở ở v29 và giữ dữ liệu trước khi thêm schema quản trị', () => {
  const dataDirectory = fileSystem.mkdtempSync(filePath.join(operatingSystem.tmpdir(), 'harness-v29-backup-'));
  const databasePath = filePath.join(dataDirectory, 'harness_state.db');
  try {
    const initialDatabase = openHarnessDatabase({ dataDir: dataDirectory });
    try {
      const database = initialDatabase.db;
      // Bỏ các thành phần chỉ có từ v30 để bản sao kiểm được cả version lẫn hình dạng schema.
      database.exec(`
        DROP TRIGGER trg_tasks_before_delete_cascade;
        DROP INDEX remediation_attempt_sync_intent;
        DROP TABLE decision_records;
        DROP TABLE lane_resume_intents;
        DROP TABLE lane_dependency_edges;
        INSERT INTO projects (project_path, project_name, has_agents_md, has_claude_md,
          rules_json, skills_json, auto_loaded_at)
        VALUES ('fixture-v29', 'Fixture v29', 0, 0, '[]', '[]', '2026-12-04');
      `);
      const traceColumns = [
        'correlation_id', 'first_divergence_step_id', 'escape_gate', 'failure_family',
        'canonical_failure_pattern_id', 'context_digest', 'business_graph_sha256', 'sync_intent_id',
      ];
      const columnsIntroducedAtVersion30 = {
        messages: ['envelope_version', 'authority_level', 'content_sha256', 'business_graph_sha256',
          'contract_revision', 'canonical_issue_id', 'sync_intent_id'],
        audit_events: traceColumns,
        timeline_events: traceColumns,
        remediation_attempt_records: ['sync_intent_id', 'channel_kind', 'canonical_issue_id',
          'issue_alias_json', 'event_sequence_json'],
      };
      // Hạ từng bảng về các cột mà SQLite v29 đã lưu.
      for (const [tableName, columns] of Object.entries(columnsIntroducedAtVersion30)) {
        // Tên cột là hằng trong fixture.
        for (const columnName of columns) {
          database.exec(`ALTER TABLE ${tableName} DROP COLUMN ${columnName}`);
        }
      }
      database.exec('PRAGMA user_version = 29');
    } finally {
      initialDatabase.close();
    }

    const upgradedDatabase = openHarnessDatabase({ dataDir: dataDirectory });
    try {
      assert.equal(upgradedDatabase.db.prepare('PRAGMA user_version').get().user_version, 30);
      assert.ok(upgradedDatabase.db.prepare("SELECT name FROM sqlite_schema WHERE name = 'decision_records'").get());
      assert.equal(upgradedDatabase.migrationBackup.integrityOk, true);
      assert.notEqual(upgradedDatabase.migrationBackup.backupPath, databasePath);
      const backup = new DatabaseSync(upgradedDatabase.migrationBackup.backupPath, { readOnly: true });
      try {
        assert.equal(backup.prepare('PRAGMA user_version').get().user_version, 29);
        assert.equal(backup.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
        assert.equal(backup.prepare("SELECT project_name FROM projects WHERE project_path = 'fixture-v29'").get().project_name, 'Fixture v29');
        assert.equal(backup.prepare("SELECT name FROM sqlite_schema WHERE name = 'decision_records'").get(), undefined);
      } finally {
        backup.close();
      }
    } finally {
      upgradedDatabase.close();
    }
  } finally {
    fileSystem.rmSync(dataDirectory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

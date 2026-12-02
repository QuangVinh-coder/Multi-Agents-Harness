import assert from 'node:assert/strict';
import fileSystem from 'node:fs';
import operatingSystem from 'node:os';
import filePath from 'node:path';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createHttpHarnessServer } from '../src/controllers/hypertext_transfer_protocol_controller.mjs';
import { openProfileBroker } from '../src/core/profile_broker.mjs';
import { openWorkerSupervisor } from '../src/core/worker_supervisor.mjs';
import { loadModelPolicy } from '../src/core/model_policy.mjs';
import { openHarnessDatabase } from '../src/models/harness_database.mjs';
import { hashProjectRoot } from '../src/core/workspace_isolation.mjs';

const testDirectory = filePath.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = filePath.resolve(testDirectory, '../../..');
const modelPolicyPath = filePath.join(repositoryRoot, '.agents', 'config', 'model-policy.json');
const canonicalPath = fileSystem.realpathSync.native;

/** Tạo thư mục dự án, dữ liệu và xác thực cô lập cho bài kiểm Slice 1B-3. */
function createReconcilerFixture(prefix) {
  const baseDirectory = fileSystem.mkdtempSync(filePath.join(operatingSystem.tmpdir(), prefix));
  const projectDirectory = filePath.join(baseDirectory, 'project');
  const dataDirectory = filePath.join(baseDirectory, 'data');
  const authenticationDirectory = filePath.join(baseDirectory, 'authentication');
  for (const directory of [projectDirectory, dataDirectory, authenticationDirectory]) {
    fileSystem.mkdirSync(directory, { recursive: true });
  }
  return { baseDirectory, projectDirectory, dataDirectory, authenticationDirectory };
}

test('1B-3 · N10 Unified Startup Reconciler recovers orphaned chat_runs, dead worker_runs and dead broker leases', async () => {
  const fixture = createReconcilerFixture('harness-1b3-reconciler-');
  const projectIdentifier = hashProjectRoot(canonicalPath(fixture.projectDirectory));
  const profileDirectory = filePath.join(canonicalPath(fixture.authenticationDirectory), 'codex-reconcile');
  fileSystem.mkdirSync(profileDirectory, { recursive: true });

  // 1. Giả lập trạng thái sau crash: chat_run kẹt RUNNING, worker_run kẹt RUNNING với PID đã chết, broker lease kẹt STARTING với chủ đã chết.
  const databaseHandle = openHarnessDatabase({ dataDir: fixture.dataDirectory });
  try {
    const nowIso = new Date().toISOString();
    databaseHandle.db.prepare(`
      INSERT INTO tasks (task_id, client_request_id, payload_sha256, title, prompt, task_type, status, recommended_slots_json, required_cto_domains_json, project_context_json, created_at)
      VALUES ('task-orphan-1', 'client-orphan-1', ?, 'Orphan recovery', 'Recover crash', 'UI_ONLY', 'IN_PROGRESS', '[]', '["app"]', ?, ?)
    `).run('f'.repeat(64), JSON.stringify({ projectPath: canonicalPath(fixture.projectDirectory) }), nowIso);
    databaseHandle.db.prepare(`
      INSERT INTO chat_runs (run_id, project_id, task_id, session_id, request_id, body_digest, status, profile_reference, created_at, updated_at)
      VALUES ('orphan-chat-run-1', ?, 'task-orphan-1', 'task-orphan-1', 'req-orphan-1', ?, 'RUNNING', 'codex-reconcile', ?, ?)
    `).run(projectIdentifier, 'a'.repeat(64), nowIso, nowIso);
    databaseHandle.db.prepare(`
      INSERT INTO account_profiles (profile_id, project_id, provider, workspace_type, auth_dir, physical_dir_key, fast_mode, status, priority, created_at_utc)
      VALUES ('codex-reconcile', ?, 'codex', 'PERSONAL', ?, ?, 'off', 'ACTIVE', 1, ?)
    `).run(projectIdentifier, profileDirectory, 'b'.repeat(64), nowIso);
    databaseHandle.db.prepare(`
      INSERT INTO assignment_grants (grant_id, task_id, owner_approval_ol_id, slots_json, approved_at)
      VALUES ('grant-1', 'task-orphan-1', 'OL-2026-12-02-A02', '[]', ?)
    `).run(nowIso);
    databaseHandle.db.prepare(`
      INSERT INTO lanes (lane_id, task_id, role, model, effort, worker_count, author_lineage_json, candidate_revision, diff_summary, status, updated_at, dispatched_generation)
      VALUES ('lane-dead', 'task-orphan-1', 'EXECUTOR', 'gpt-6.2-sol', 'high', 1, '["codex-reconcile"]', '', '', 'OPEN', ?, 0)
    `).run(nowIso);
    databaseHandle.db.prepare(`
      INSERT INTO worker_runs (run_id, session_id, project_id, task_id, lane_id, grant_id, profile_id, launch_generation, request_id, request_sha256, state, pid, process_start_ms, effective_fast_mode, evaluated_at_utc, updated_at_utc)
      VALUES ('orphan-worker-1', 'session-dead', ?, 'task-orphan-1', 'lane-dead', 'grant-1', 'codex-reconcile', 0, 'wreq-1', ?, 'RUNNING', 999991, 11111, 0, ?, ?)
    `).run(projectIdentifier, 'c'.repeat(64), nowIso, nowIso);
  } finally {
    databaseHandle.close();
  }

  const brokerDirectory = filePath.join(fixture.dataDirectory, 'broker');
  const deadBroker = openProfileBroker({
    brokerDir: brokerDirectory,
    authRoots: [canonicalPath(fixture.authenticationDirectory)],
    inspectProcess: (processIdentifier) => (processIdentifier === 999990 ? { status: 'ALIVE', startTimeMs: 5555 } : { status: 'DEAD' }),
  });
  try {
    const lease = deadBroker.acquireLease({
      projectId: projectIdentifier,
      ownerPid: 999990,
      ownerProcessStartMs: 5555,
      claimId: 'crashed-starting-claim',
      authDir: profileDirectory,
    });
    deadBroker.renewLease({
      projectId: projectIdentifier,
      ownerPid: 999990,
      ownerProcessStartMs: 5555,
      physicalDirKey: lease.physicalDirKey,
      leaseVersion: lease.leaseVersion,
      claim: { claimId: 'crashed-starting-claim', phase: 'STARTING' },
    });
  } finally {
    deadBroker.close();
  }

  // 2. Mở lại server Harness thật: Startup Reconciler phải thu hồi tự động mọi trạng thái mồ côi.
  const application = createHttpHarnessServer({
    repoRoot: fixture.projectDirectory,
    dataDir: fixture.dataDirectory,
    expectedPassword: 'reconciler-password',
    m32: {
      policyPath: modelPolicyPath,
      authRoots: [canonicalPath(fixture.authenticationDirectory)],
      brokerDir: brokerDirectory,
      inspectProcess: (processIdentifier) => (
        processIdentifier === process.pid ? { status: 'ALIVE', startTimeMs: 9999 } : { status: 'DEAD' }
      ),
    },
  });
  try {
    const listening = once(application.server, 'listening');
    application.server.listen(0, '127.0.0.1');
    await listening;
    const serverUrl = `http://127.0.0.1:${application.server.address().port}`;
    const login = await (await fetch(`${serverUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: serverUrl, Connection: 'close' },
      body: JSON.stringify({ username: 'owner', password: 'reconciler-password' }),
    })).json();
    const historyResponse = await fetch(
      `${serverUrl}/api/chat/history?projectId=${encodeURIComponent(projectIdentifier)}&taskId=task-orphan-1`,
      { headers: { Authorization: `Bearer ${login.token}`, Connection: 'close' } },
    );
    assert.equal(historyResponse.status, 200);
    const historyBody = await historyResponse.json();
    assert.equal(historyBody.runs.find((item) => item.runId === 'orphan-chat-run-1')?.status, 'INTERRUPTED');

    const verifyDatabase = new DatabaseSync(filePath.join(fixture.dataDirectory, 'harness_state.db'));
    try {
      const workerRow = verifyDatabase.prepare("SELECT state FROM worker_runs WHERE run_id = 'orphan-worker-1'").get();
      assert.equal(workerRow.state, 'EXITED');
    } finally {
      verifyDatabase.close();
    }

    const verifyBroker = openProfileBroker({
      brokerDir: brokerDirectory,
      authRoots: [canonicalPath(fixture.authenticationDirectory)],
      inspectProcess: (processIdentifier) => (
        processIdentifier === process.pid ? { status: 'ALIVE', startTimeMs: 9999 } : { status: 'DEAD' }
      ),
    });
    try {
      const freshLease = verifyBroker.acquireLease({
        projectId: projectIdentifier,
        ownerPid: process.pid,
        ownerProcessStartMs: 9999,
        claimId: 'post-reconcile-claim',
        authDir: profileDirectory,
      });
      assert.equal(freshLease.ownerPid, process.pid);
    } finally {
      verifyBroker.close();
    }
  } finally {
    await application.close();
    fileSystem.rmSync(fixture.baseDirectory, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('1B-3 · AUD3-05 Worker Supervisor terminates process tree without adapter hook and marks STOP_UNVERIFIED when unconfirmable', async () => {
  const fixture = createReconcilerFixture('harness-1b3-worker-stop-');
  const projectIdentifier = hashProjectRoot(canonicalPath(fixture.projectDirectory));
  const profileDirectory = filePath.join(canonicalPath(fixture.authenticationDirectory), 'codex-worker');
  const workspaceDirectory = filePath.join(fixture.dataDirectory, 'isolated-worker-tree');
  fileSystem.mkdirSync(profileDirectory, { recursive: true });
  fileSystem.mkdirSync(workspaceDirectory, { recursive: true });

  const databaseHandle = openHarnessDatabase({ dataDir: fixture.dataDirectory });
  const policy = loadModelPolicy({ policyPath: modelPolicyPath });
  let mockProcessStatus = 'ALIVE';
  let inspectedWorkerPid = null;
  const broker = openProfileBroker({
    brokerDir: filePath.join(fixture.dataDirectory, 'broker'),
    authRoots: [canonicalPath(fixture.authenticationDirectory)],
    inspectProcess: (processIdentifier) => {
      if (processIdentifier === process.pid) return { status: 'ALIVE', startTimeMs: 7777 };
      if (processIdentifier === inspectedWorkerPid && mockProcessStatus === 'STUCK_ALIVE') {
        return { status: 'ALIVE', startTimeMs: 8888 };
      }
      try {
        process.kill(processIdentifier, 0);
        return { status: 'ALIVE', startTimeMs: 8888 };
      } catch {
        return { status: 'DEAD' };
      }
    },
  });

  try {
    const nowIso = new Date().toISOString();
    const { physicalDirKey } = broker.describeAuthDir(profileDirectory);
    databaseHandle.db.prepare(`
      INSERT INTO sessions (session_id, token, username, role, active_workspace, active_slot_id, created_at, orchestrator_generation, orchestrator_project_id, supervisor_state)
      VALUES ('session-1', 'tok-1', 'owner', 'OWNER', 'PERSONAL', NULL, ?, 0, ?, 'ACTIVE')
    `).run(nowIso, projectIdentifier);
    databaseHandle.db.prepare(`
      INSERT INTO tasks (task_id, client_request_id, payload_sha256, title, prompt, task_type, status, recommended_slots_json, required_cto_domains_json, project_context_json, created_at)
      VALUES ('task-stop-1', 'client-stop-1', ?, 'Stop test', 'Run worker', 'UI_ONLY', 'GRANT_APPROVED', '[]', '["app"]', ?, ?)
    `).run('e'.repeat(64), JSON.stringify({ projectPath: canonicalPath(fixture.projectDirectory) }), nowIso);
    databaseHandle.db.prepare(`
      INSERT INTO assignment_grants (grant_id, task_id, owner_approval_ol_id, slots_json, approved_at)
      VALUES ('grant-stop-1', 'task-stop-1', 'OL-2026-12-02-A02', ?, ?)
    `).run(JSON.stringify([{
      role: 'EXECUTOR',
      provider: 'codex',
      model: 'gpt-6.2-sol',
      effort: 'high',
      workerCount: 2,
      presetId: 'harness-default',
      routingMode: 'live_usage_dynamic',
    }]), nowIso);
    databaseHandle.db.prepare(`
      INSERT INTO account_profiles (profile_id, project_id, provider, workspace_type, auth_dir, physical_dir_key, fast_mode, status, priority, created_at_utc)
      VALUES ('codex-worker', ?, 'codex', 'PERSONAL', ?, ?, 'off', 'ACTIVE', 1, ?)
    `).run(projectIdentifier, profileDirectory, physicalDirKey, nowIso);

    const supervisor = openWorkerSupervisor({
      db: databaseHandle.db,
      broker,
      policy,
      ownerIdentity: () => ({ status: 'ALIVE', startTimeMs: 7777 }),
      resolveLaunchSpec: async () => ({
        executable: process.execPath,
        args: ['-e', 'setInterval(() => {}, 1000)'],
        cwd: canonicalPath(workspaceDirectory),
        env: { ...process.env },
        stdin: 'worker-input',
      }),
    });

    try {
      const launched = await supervisor.dispatchWorker({
        sessionId: 'session-1',
        orchestratorGeneration: 0,
        requestId: 'req-stop-real-tree',
        taskId: 'task-stop-1',
        laneId: 'lane-stop-1',
        grantId: 'grant-stop-1',
        role: 'EXECUTOR',
        model: 'gpt-6.2-sol',
        effort: 'high',
        profileId: 'codex-worker',
      });
      assert.equal(launched.run.state, 'RUNNING');
      inspectedWorkerPid = launched.run.pid;

      // Không có spec.requestSoftStop: Worker Supervisor vẫn phải chủ động dừng cây tiến trình thật và xác minh thoát.
      const verifiedStop = await supervisor.verifyWorkerStopped({ runId: launched.run.runId, timeoutMs: 5_000 });
      assert.equal(verifiedStop.verified, true, JSON.stringify(verifiedStop));
      assert.equal(verifiedStop.state, 'EXITED');

      // Kiểm tra ca không xác minh được tiến trình dừng -> chuyển STOP_UNVERIFIED (không bao giờ báo EXITED giả).
      databaseHandle.db.prepare(`
        INSERT INTO lanes (lane_id, task_id, role, model, effort, worker_count, author_lineage_json, candidate_revision, diff_summary, status, updated_at, dispatched_generation)
        VALUES ('lane-stuck', 'task-stop-1', 'EXECUTOR', 'gpt-6.2-sol', 'high', 1, '["codex-worker"]', '', '', 'OPEN', ?, 0)
      `).run(nowIso);
      databaseHandle.db.prepare(`
        INSERT INTO worker_runs (run_id, session_id, project_id, task_id, lane_id, grant_id, profile_id, launch_generation, request_id, request_sha256, state, pid, process_start_ms, effective_fast_mode, evaluated_at_utc, updated_at_utc)
        VALUES ('stuck-worker-run', 'session-1', ?, 'task-stop-1', 'lane-stuck', 'grant-stop-1', 'codex-worker', 0, 'req-stuck', ?, 'RUNNING', 999988, 8888, 0, ?, ?)
      `).run(projectIdentifier, 'e'.repeat(64), nowIso, nowIso);
      inspectedWorkerPid = 999988;
      mockProcessStatus = 'STUCK_ALIVE';
      const unverifiedStop = await supervisor.verifyWorkerStopped({ runId: 'stuck-worker-run', timeoutMs: 250 });
      assert.equal(unverifiedStop.verified, false);
      assert.equal(unverifiedStop.state, 'STOP_UNVERIFIED');
    } finally {
      await supervisor.close();
    }
  } finally {
    broker.close();
    databaseHandle.close();
    fileSystem.rmSync(fixture.baseDirectory, { recursive: true, force: true, maxRetries: 5 });
  }
});

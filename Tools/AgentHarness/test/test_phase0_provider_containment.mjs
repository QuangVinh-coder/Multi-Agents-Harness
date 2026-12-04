/**
 * Kiểm thử Phase 0 Slice 0B — Cô lập nhà cung cấp, phân tách workspace và chặn xoay tài khoản mặc định.
 * Bảo vệ các tiêu chí nghiệm thu P0-AC-04 (AUD3-02), P0-AC-05 (POL-04 / F-19) và P0-AC-06 (F-24 / N12).
 */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import fileSystem from 'node:fs';
import operatingSystem from 'node:os';
import filePath from 'node:path';
import test from 'node:test';
import { setTimeout as delayMilliseconds } from 'node:timers/promises';

import { createHarnessSupervisor } from '../src/core/harness_supervisor.mjs';
import { loadModelPolicy } from '../src/core/model_policy.mjs';
import { openProfileBroker } from '../src/core/profile_broker.mjs';
import { hashProjectRoot } from '../src/core/workspace_isolation.mjs';
import * as usageProbes from '../src/core/usage_probes.mjs';
import { openHarnessDatabase } from '../src/models/harness_database.mjs';
import { createHarnessEngine } from '../src/models/harness_engine.mjs';

const REPOSITORY_ROOT = filePath.resolve(import.meta.dirname, '..', '..', '..');
const MODEL_POLICY_PATH = filePath.join(REPOSITORY_ROOT, '.agents', 'config', 'model-policy.json');

/** Tạo thư mục tạm riêng cho mỗi ca kiểm thử và dọn sau khi ca kết thúc. */
function createTemporaryWorkspace(testContext) {
  const workspaceDirectory = fileSystem.realpathSync.native(
    fileSystem.mkdtempSync(filePath.join(operatingSystem.tmpdir(), 'harness-phase0-slice0b-')),
  );
  testContext.after(() => {
    fileSystem.rmSync(workspaceDirectory, { recursive: true, force: true, maxRetries: 5 });
  });
  return workspaceDirectory;
}

/** Ghi kịch bản CLI giả lập trả phản hồi JSON cho Antigravity và JSON-RPC cho Codex. */
function writeProbeFixtureScript(scriptPath) {
  fileSystem.writeFileSync(scriptPath, [
    'const [providerName, responseMode] = process.argv.slice(2);',
    'if (providerName === "antigravity") {',
    '  process.stdout.write(JSON.stringify({',
    '    quotas: {',
    '      "gemini-5h": { remaining_fraction: 0.25, reset_time: "2027-12-30T17:00:00Z" },',
    '      "gemini-weekly": { remaining_fraction: 0.6, reset_time: "2028-01-05T00:00:00Z" },',
    '    },',
    '  }));',
    '  process.exit(0);',
    '}',
    'const planTypeByMode = { business: "team", personal: "plus", unknown: "unrecognized_tier_value" };',
    'const selectedPlanType = planTypeByMode[responseMode] ?? "team";',
    'let bufferedText = "";',
    'process.stdin.setEncoding("utf8");',
    'process.stdin.on("data", (chunk) => {',
    '  bufferedText += chunk;',
    '  const lines = bufferedText.split(/\\r?\\n/);',
    '  bufferedText = lines.pop();',
    '  for (const line of lines) {',
    '    if (!line.trim()) continue;',
    '    const message = JSON.parse(line);',
    '    if (message.method === "initialize") {',
    '      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: {} }) + "\\n");',
    '    } else if (message.method === "account/read") {',
    '      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { account: { planType: selectedPlanType } } }) + "\\n");',
    '    } else if (message.method === "account/rateLimits/read") {',
    '      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { rateLimits: {',
    '        planType: selectedPlanType,',
    '        primary: { windowDurationMins: 300, usedPercent: 30, resetsAt: 1830186000 },',
    '        secondary: { windowDurationMins: 10080, usedPercent: 20, resetsAt: 1830700000 },',
    '      } } }) + "\\n");',
    '    }',
    '  }',
    '});',
  ].join('\n'));
}

/** Tạo snapshot hạn mức LIVE đầy đủ hai cửa sổ phục vụ kiểm thử nội bộ. */
function buildLiveUsageSnapshot(currentTimeMilliseconds, remainingPercentage, options = {}) {
  const provider = options.provider ?? 'codex';
  const workspaceType = options.workspaceType ?? 'BUSINESS';
  const resetTimeMilliseconds = options.resetTimeMilliseconds ?? (currentTimeMilliseconds + 60_000);
  const validUntilMilliseconds = options.validUntilMilliseconds ?? (currentTimeMilliseconds + 60_000);
  const resetTimestampCoordinatedUniversalTime = new Date(resetTimeMilliseconds).toISOString();
  return {
    provider,
    probeStatus: 'LIVE',
    ordinaryUsageAllowed: remainingPercentage > 0,
    observedAtUtc: new Date(currentTimeMilliseconds).toISOString(),
    validUntilUtc: new Date(validUntilMilliseconds).toISOString(),
    workspaceType,
    workspaceVerification: options.workspaceVerification ?? (workspaceType === 'UNKNOWN' ? 'UNVERIFIED' : 'VERIFIED'),
    windows: {
      '5h': { remainingPct: options.fiveHoursPercentage ?? remainingPercentage, resetAtUtc: resetTimestampCoordinatedUniversalTime },
      '7d': { remainingPct: options.sevenDaysPercentage ?? remainingPercentage, resetAtUtc: resetTimestampCoordinatedUniversalTime },
    },
    reason: null,
    staleSnapshot: null,
  };
}

test('P0-AC-04 · AUD3-02 distinguishes UNREPORTED_BY_PROBE from WORKSPACE_MISMATCH and WORKSPACE_UNVERIFIED', async (testContext) => {
  const temporaryDirectory = createTemporaryWorkspace(testContext);
  const probeScriptPath = filePath.join(temporaryDirectory, 'probe-fixture.mjs');
  writeProbeFixtureScript(probeScriptPath);
  const policy = loadModelPolicy({ policyPath: MODEL_POLICY_PATH });
  const fixedClockMilliseconds = Date.parse('2026-12-30T00:00:00Z');
  const readClock = () => fixedClockMilliseconds;

  const antigravityDirectory = filePath.join(temporaryDirectory, 'antigravity-personal');
  const codexBusinessDirectory = filePath.join(temporaryDirectory, 'codex-business');
  const codexUnknownDirectory = filePath.join(temporaryDirectory, 'codex-unknown');
  for (const directoryPath of [antigravityDirectory, codexBusinessDirectory, codexUnknownDirectory]) {
    fileSystem.mkdirSync(directoryPath, { recursive: true });
  }

  // Antigravity /usage không trả metadata workspace nên không được gắn nhãn WORKSPACE_MISMATCH giả.
  const antigravitySnapshot = await usageProbes.probeAgyUsageLive({
    authDir: antigravityDirectory,
    policy,
    executable: process.execPath,
    executableArgs: [probeScriptPath, 'antigravity', 'live'],
    now: readClock,
    workspaceType: 'PERSONAL',
  });
  assert.equal(antigravitySnapshot.probeStatus, 'LIVE', JSON.stringify(antigravitySnapshot));
  assert.equal(antigravitySnapshot.reason, null);
  assert.equal(antigravitySnapshot.workspaceType, 'UNKNOWN');
  assert.equal(antigravitySnapshot.workspaceVerification, 'UNREPORTED_BY_PROBE');
  assert.equal(antigravitySnapshot.windows['5h'].remainingPct, 25);
  assert.equal(antigravitySnapshot.windows['7d'].remainingPct, 60);

  // Không bao giờ coi UNKNOWN / UNREPORTED_BY_PROBE là xác thực thành công cho BUSINESS.
  assert.equal(typeof usageProbes.isWorkspaceCompatibleForQuota, 'function');
  assert.equal(
    usageProbes.isWorkspaceCompatibleForQuota(antigravitySnapshot, { provider: 'antigravity', workspace_type: 'PERSONAL' }),
    true,
  );
  assert.equal(
    usageProbes.isWorkspaceCompatibleForQuota(antigravitySnapshot, { provider: 'antigravity', workspace_type: 'BUSINESS' }),
    false,
  );
  assert.equal(
    usageProbes.quotaFloor(antigravitySnapshot, fixedClockMilliseconds, { provider: 'antigravity', workspace_type: 'PERSONAL' }),
    25,
  );
  assert.equal(
    usageProbes.quotaFloor(antigravitySnapshot, fixedClockMilliseconds, { provider: 'antigravity', workspace_type: 'BUSINESS' }),
    null,
  );

  // Codex trả BUSINESS thực tế khớp BUSINESS và chặn cứng khi đối chiếu PERSONAL.
  const codexVerified = await usageProbes.probeCodexUsageLive({
    authDir: codexBusinessDirectory,
    policy,
    executable: process.execPath,
    executableArgs: [probeScriptPath, 'codex', 'business'],
    now: readClock,
    workspaceType: 'BUSINESS',
  });
  assert.equal(codexVerified.probeStatus, 'LIVE', JSON.stringify(codexVerified));
  assert.equal(codexVerified.workspaceType, 'BUSINESS');
  assert.equal(codexVerified.workspaceVerification, 'VERIFIED');

  const codexMismatch = await usageProbes.probeCodexUsageLive({
    authDir: codexBusinessDirectory,
    policy,
    executable: process.execPath,
    executableArgs: [probeScriptPath, 'codex', 'business'],
    now: readClock,
    workspaceType: 'PERSONAL',
  });
  assert.equal(codexMismatch.probeStatus, 'UNKNOWN');
  assert.equal(codexMismatch.reason, 'WORKSPACE_MISMATCH');
  assert.equal(codexMismatch.workspaceVerification, 'MISMATCH');

  // Codex trả gói không nhận diện được (UNKNOWN) phải fail-closed WORKSPACE_UNVERIFIED, không coi là hợp lệ.
  const codexUnverifiedBusiness = await usageProbes.probeCodexUsageLive({
    authDir: codexUnknownDirectory,
    policy,
    executable: process.execPath,
    executableArgs: [probeScriptPath, 'codex', 'unknown'],
    now: readClock,
    workspaceType: 'BUSINESS',
  });
  assert.equal(codexUnverifiedBusiness.probeStatus, 'UNKNOWN');
  assert.equal(codexUnverifiedBusiness.reason, 'WORKSPACE_UNVERIFIED');
  assert.equal(codexUnverifiedBusiness.workspaceVerification, 'UNVERIFIED');

  const codexUnverifiedPersonal = await usageProbes.probeCodexUsageLive({
    authDir: codexUnknownDirectory,
    policy,
    executable: process.execPath,
    executableArgs: [probeScriptPath, 'codex', 'unknown'],
    now: readClock,
    workspaceType: 'PERSONAL',
  });
  assert.equal(codexUnverifiedPersonal.probeStatus, 'UNKNOWN');
  assert.equal(codexUnverifiedPersonal.reason, 'WORKSPACE_UNVERIFIED');
  assert.equal(codexUnverifiedPersonal.workspaceVerification, 'UNVERIFIED');
});

test('P0-AC-05 · POL-04 blocks same-provider automatic account rotation by default in supervisor and chat runtime', async (testContext) => {
  const temporaryDirectory = createTemporaryWorkspace(testContext);
  const authenticationRootDirectory = filePath.join(temporaryDirectory, 'profiles');
  const sourceAuthenticationDirectory = filePath.join(authenticationRootDirectory, 'source-profile');
  const alternateAuthenticationDirectory = filePath.join(authenticationRootDirectory, 'alternate-profile');
  const dataDirectory = filePath.join(temporaryDirectory, 'data');
  const brokerDirectory = filePath.join(temporaryDirectory, 'broker');
  const projectDirectory = filePath.join(temporaryDirectory, 'project-workspace');
  for (const directoryPath of [
    sourceAuthenticationDirectory,
    alternateAuthenticationDirectory,
    dataDirectory,
    brokerDirectory,
    projectDirectory,
  ]) {
    fileSystem.mkdirSync(directoryPath, { recursive: true });
  }

  let currentClockMilliseconds = Date.parse('2026-12-01T10:00:00Z');
  const readClock = () => currentClockMilliseconds;
  const databaseHandle = openHarnessDatabase({ dataDir: dataDirectory });
  const broker = openProfileBroker({
    brokerDir: brokerDirectory,
    authRoots: [authenticationRootDirectory],
    now: readClock,
    inspectProcess: () => ({ status: 'ALIVE', startTimeMs: 12345 }),
  });

  const scheduledTimers = [];
  const snapshotsByProfileIdentifier = new Map();
  const supervisor = createHarnessSupervisor({
    db: databaseHandle.db,
    broker,
    workers: { listWorkers: () => [] },
    probes: async ({ profile_id: profileIdentifier }) => snapshotsByProfileIdentifier.get(profileIdentifier) ?? null,
    now: readClock,
    schedule: (callback, delayMilliseconds) => {
      const record = { callback, delayMilliseconds, cancelled: false };
      scheduledTimers.push(record);
      return { unref() {} };
    },
  });

  try {
    const projectIdentifier = 'project-phase0-containment';
    const sessionIdentifier = randomUUID();
    const createdTimestamp = new Date(readClock()).toISOString();
    databaseHandle.db.prepare(
      'INSERT INTO sessions (token, username, role, active_workspace, created_at, session_id, orchestrator_project_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run(randomUUID(), 'owner', 'OWNER', 'BUSINESS', createdTimestamp, sessionIdentifier, projectIdentifier);

    const registerProfileStatement = databaseHandle.db.prepare(
      'INSERT INTO account_profiles (profile_id, project_id, provider, auth_dir, physical_dir_key, workspace_type, priority, created_at_utc) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    );
    registerProfileStatement.run(
      'source-profile', projectIdentifier, 'codex', sourceAuthenticationDirectory,
      broker.describeAuthDir(sourceAuthenticationDirectory).physicalDirKey, 'BUSINESS', 1, createdTimestamp,
    );
    registerProfileStatement.run(
      'alternate-profile', projectIdentifier, 'codex', alternateAuthenticationDirectory,
      broker.describeAuthDir(alternateAuthenticationDirectory).physicalDirKey, 'BUSINESS', 10, createdTimestamp,
    );

    const insertSnapshotStatement = databaseHandle.db.prepare(
      'INSERT INTO usage_probe_snapshots (profile_id, probe_status, observed_at_utc, valid_until_utc, payload_json) VALUES (?, ?, ?, ?, ?)',
    );
    const sourceInitialSnapshot = buildLiveUsageSnapshot(readClock(), 15, {
      resetTimeMilliseconds: readClock() + 3_000,
    });
    const alternateAvailableSnapshot = buildLiveUsageSnapshot(readClock(), 85, {
      resetTimeMilliseconds: readClock() + 6_000,
    });
    insertSnapshotStatement.run(
      'source-profile', sourceInitialSnapshot.probeStatus, sourceInitialSnapshot.observedAtUtc,
      sourceInitialSnapshot.validUntilUtc, JSON.stringify(sourceInitialSnapshot),
    );
    insertSnapshotStatement.run(
      'alternate-profile', alternateAvailableSnapshot.probeStatus, alternateAvailableSnapshot.observedAtUtc,
      alternateAvailableSnapshot.validUntilUtc, JSON.stringify(alternateAvailableSnapshot),
    );

    const startedState = await supervisor.start({
      sessionId: sessionIdentifier,
      orchestratorGeneration: 0,
      projectId: projectIdentifier,
      profileId: 'source-profile',
    });
    assert.equal(startedState.supervisorState, 'ACTIVE');

    // Khi source-profile gặp 429 ở cấu hình mặc định, tuyệt đối không tự xoay sang alternate-profile dù còn 85% quota.
    const afterQuotaState = await supervisor.handleQuota429({
      sessionId: sessionIdentifier,
      orchestratorGeneration: 0,
      profileId: 'source-profile',
      contextCursor: 'phase0:block-rotation',
    });
    assert.equal(afterQuotaState.supervisorState, 'HIBERNATED_WAITING_RESET');
    assert.equal(afterQuotaState.activeProfileId, null);
    assert.equal(afterQuotaState.hibernateUntilUtc, new Date(readClock() + 3_000).toISOString());

    const persistedCheckpoint = databaseHandle.db.prepare(
      'SELECT to_profile_id, payload_json FROM orchestrator_checkpoints WHERE session_id = ? ORDER BY orchestrator_generation DESC LIMIT 1',
    ).get(sessionIdentifier);
    assert.equal(persistedCheckpoint.to_profile_id, null);
    assert.equal(
      JSON.parse(persistedCheckpoint.payload_json).policyBlockedReason,
      'POLICY_SAME_PROVIDER_AUTOMATIC_ROTATION_BLOCKED',
    );

    // Khi nguồn gốc hồi quota sau thời điểm reset, chỉ đánh thức lại chính source-profile, không chuyển sang alternate-profile.
    currentClockMilliseconds += 3_000;
    snapshotsByProfileIdentifier.set('source-profile', buildLiveUsageSnapshot(readClock(), 65));
    snapshotsByProfileIdentifier.set('alternate-profile', buildLiveUsageSnapshot(readClock(), 99));
    const resumedState = await supervisor.resume({
      sessionId: sessionIdentifier,
      orchestratorGeneration: afterQuotaState.orchestratorGeneration,
    });
    assert.equal(resumedState.supervisorState, 'ACTIVE');
    assert.equal(resumedState.activeProfileId, 'source-profile');
  } finally {
    supervisor.close();
    await supervisor.waitForIdle();
    broker.close();
    databaseHandle.close();
  }

  // Kiểm tra runtime chat mặc định cũng không tự chuyển sang hồ sơ khác cùng nhà cung cấp khi hồ sơ đã chọn cạn hạn mức.
  const runtimeDataDirectory = filePath.join(temporaryDirectory, 'runtime-data');
  const runtimeAuthenticationRoot = filePath.join(temporaryDirectory, 'runtime-profiles');
  const chatSourceDirectory = filePath.join(runtimeAuthenticationRoot, 'chat-source');
  const chatBackupDirectory = filePath.join(runtimeAuthenticationRoot, 'chat-backup');
  for (const directoryPath of [runtimeDataDirectory, chatSourceDirectory, chatBackupDirectory]) {
    fileSystem.mkdirSync(directoryPath, { recursive: true });
  }
  const runtimeClock = Date.parse('2026-12-01T12:00:00Z');
  const executedProfileIdentifiers = [];
  const engine = createHarnessEngine({
    repoRoot: REPOSITORY_ROOT,
    dataDir: runtimeDataDirectory,
    expectedPassword: 'phase0-test-secret-value-not-real-key',
    m32: {
      policyPath: MODEL_POLICY_PATH,
      authRoots: [runtimeAuthenticationRoot],
      allowSameProviderAutomaticRotation: true,
      now: () => runtimeClock,
      inspectProcess: () => ({ status: 'ALIVE', startTimeMs: 45678 }),
      chatExecutor: async (executionInput) => {
        executedProfileIdentifiers.push(executionInput.profileId);
        if (executionInput.mode === 'workspace_write') {
          executionInput.onProviderEvent?.({
            type: 'thread.started',
            thread_id: '14ab0ade-03ac-4c67-b36f-a2b5328e2266',
          });
          await executionInput.onOutput?.('partial work before quota pause');
          return {
            exitCode: 1,
            processExited: true,
            outputDrained: true,
            stopConfirmed: false,
            quotaFailure: 'PROVIDER_QUOTA',
          };
        }
        await executionInput.onOutput?.('ok');
        return { exitCode: 0, processExited: true, outputDrained: true, stopConfirmed: false, quotaFailure: null };
      },
    },
  });

  try {
    const loginResult = engine.login({
      username: 'owner',
      password: 'phase0-test-secret-value-not-real-key',
      workspaceType: 'PERSONAL',
    });
    assert.equal(loginResult.ok, true);
    const ownerToken = loginResult.token;
    const openedProject = engine.openProject(ownerToken, { projectPath: projectDirectory });
    assert.equal(openedProject.ok, true);
    const projectIdentifier = openedProject.orchestrationProjectId;

    const registeredSource = await engine.orchestrationRequest('registerProfile', ownerToken, {
      projectId: projectIdentifier,
      profileId: 'chat-source',
      authDir: chatSourceDirectory,
      provider: 'codex',
      workspaceType: 'PERSONAL',
    });
    assert.equal(registeredSource.status, 201);
    const registeredBackup = await engine.orchestrationRequest('registerProfile', ownerToken, {
      projectId: projectIdentifier,
      profileId: 'chat-backup',
      authDir: chatBackupDirectory,
      provider: 'codex',
      workspaceType: 'PERSONAL',
    });
    assert.equal(registeredBackup.status, 201);

    const inspectionDatabase = openHarnessDatabase({ dataDir: runtimeDataDirectory });
    try {
      const insertUsage = inspectionDatabase.db.prepare(
        'INSERT INTO usage_probe_snapshots (profile_id, probe_status, observed_at_utc, valid_until_utc, payload_json) VALUES (?, ?, ?, ?, ?)',
      );
      const exhaustedSourceUsage = buildLiveUsageSnapshot(runtimeClock, 0, {
        workspaceType: 'PERSONAL',
        fiveHoursPercentage: 0,
        sevenDaysPercentage: 40,
        resetTimeMilliseconds: runtimeClock + 3_600_000,
      });
      const fullBackupUsage = buildLiveUsageSnapshot(runtimeClock, 95, {
        workspaceType: 'PERSONAL',
        resetTimeMilliseconds: runtimeClock + 3_600_000,
      });
      insertUsage.run(
        'chat-source', exhaustedSourceUsage.probeStatus, exhaustedSourceUsage.observedAtUtc,
        exhaustedSourceUsage.validUntilUtc, JSON.stringify(exhaustedSourceUsage),
      );
      insertUsage.run(
        'chat-backup', fullBackupUsage.probeStatus, fullBackupUsage.observedAtUtc,
        fullBackupUsage.validUntilUtc, JSON.stringify(fullBackupUsage),
      );
    } finally {
      inspectionDatabase.close();
    }

    const chatSendResponse = await engine.sendChatMessage(ownerToken, {
      projectId: projectIdentifier,
      requestId: 'chat-rotation-check-1',
      mode: 'plan_only',
      model: 'gpt-6.2-sol',
      effort: 'high',
      fast: false,
      profileId: 'chat-source',
      text: 'Kiem tra chan tu dong xoay ho so chat',
    });
    assert.equal(chatSendResponse.ok, true, JSON.stringify(chatSendResponse));
    assert.equal(chatSendResponse.status, 202);
    assert.equal(chatSendResponse.state ?? chatSendResponse.run?.status, 'WAITING_USAGE', JSON.stringify(chatSendResponse));
    assert.deepEqual(executedProfileIdentifiers, []);

    const verifyWaitDatabase = openHarnessDatabase({ dataDir: runtimeDataDirectory });
    try {
      const runRow = verifyWaitDatabase.db.prepare(
        'SELECT status, profile_reference FROM chat_runs WHERE run_id = ?',
      ).get(chatSendResponse.runId);
      assert.equal(runRow.status, 'WAITING_USAGE');
      assert.equal(runRow.profile_reference, 'chat-source');
      const waitRow = verifyWaitDatabase.db.prepare(
        'SELECT state, profile_candidates_json FROM chat_usage_waits WHERE run_id = ?',
      ).get(chatSendResponse.runId);
      assert.equal(waitRow.state, 'WAITING');
      const candidates = JSON.parse(waitRow.profile_candidates_json);
      assert.deepEqual(candidates.map((candidate) => candidate.profileId), ['chat-source']);
    } finally {
      verifyWaitDatabase.close();
    }

    // Kiểm tra hồi quy F-01: khi lượt workspace_write đang ở PAUSED_QUOTA / MID_RUN_PAUSED có sẵn hồ sơ dự phòng,
    // cả sự kiện PAUSED_QUOTA lẫn lượt gọi lại sendChatMessage cùng requestId tuyệt đối không tự kích hoạt coordinator handoff.
    const startedCoordinator = await engine.orchestrationRequest('start', ownerToken, {
      projectId: projectIdentifier,
      profileId: 'chat-backup',
      orchestratorGeneration: 0,
    });
    assert.equal(startedCoordinator.status, 200, JSON.stringify(startedCoordinator));

    const createdTask = engine.createTask(ownerToken, {
      clientRequestId: 'paused-quota-task-request',
      title: 'Paused Quota Containment',
      prompt: 'Kiem tra khong tu dong ban giao sang tai khoan khac khi PAUSED_QUOTA',
      taskType: 'UI_ONLY',
      projectPath: projectDirectory,
    });
    assert.equal(createdTask.ok, true, JSON.stringify(createdTask));
    const pausedTaskIdentifier = createdTask.task.taskId;
    const approvedGrant = await engine.orchestrationRequest('grant', ownerToken, {
      taskId: pausedTaskIdentifier,
      ownerApprovalOlId: 'OL-phase0-fixture',
      slots: [{ role: 'EXECUTOR', provider: 'codex', model: 'gpt-6.2-sol', effort: 'high', workerCount: 1 }],
    });
    assert.equal(approvedGrant.status, 200, JSON.stringify(approvedGrant));

    const pausedLaneIdentifier = 'lane-paused-quota-check';
    const pausedTimestamp = new Date(runtimeClock).toISOString();
    const freshSourceUsage = buildLiveUsageSnapshot(runtimeClock, 80, {
      workspaceType: 'PERSONAL',
      resetTimeMilliseconds: runtimeClock + 3_600_000,
    });
    const pausedSeedDatabase = openHarnessDatabase({ dataDir: runtimeDataDirectory });
    let sourcePhysicalDirectoryKey = '';
    let backupPhysicalDirectoryKey = '';
    try {
      sourcePhysicalDirectoryKey = pausedSeedDatabase.db.prepare(
        'SELECT physical_dir_key FROM account_profiles WHERE profile_id = ?',
      ).get('chat-source').physical_dir_key;
      backupPhysicalDirectoryKey = pausedSeedDatabase.db.prepare(
        'SELECT physical_dir_key FROM account_profiles WHERE profile_id = ?',
      ).get('chat-backup').physical_dir_key;
      pausedSeedDatabase.db.prepare(
        'INSERT INTO usage_probe_snapshots (profile_id, probe_status, observed_at_utc, valid_until_utc, payload_json) VALUES (?, ?, ?, ?, ?)',
      ).run(
        'chat-source', freshSourceUsage.probeStatus, freshSourceUsage.observedAtUtc,
        freshSourceUsage.validUntilUtc, JSON.stringify(freshSourceUsage),
      );
      pausedSeedDatabase.db.prepare(`
        INSERT INTO lanes (lane_id, task_id, role, model, effort, worker_count, author_lineage_json, candidate_revision,
          diff_summary, status, updated_at, dispatched_generation, project_context_json)
        VALUES (?, ?, 'EXECUTOR', 'gpt-6.2-sol', 'high', 1, '["chat-source"]', '', '', 'OPEN', ?, 0, ?)
      `).run(pausedLaneIdentifier, pausedTaskIdentifier, pausedTimestamp, JSON.stringify({ projectPath: projectDirectory }));
      pausedSeedDatabase.db.prepare(`
        INSERT INTO messages (msg_id, task_id, from_actor, to_actor, msg_type, body, data_payload_json, created_at)
        VALUES (?, ?, 'OWNER', 'ORCHESTRATOR', 'CHAT_TURN', 'Coordinator selection fixture', ?, ?)
      `).run(
        randomUUID(),
        pausedTaskIdentifier,
        JSON.stringify({
          coordinatorSelection: { profileId: 'chat-backup', model: 'gpt-6.2-sol', effort: 'high', fast: false },
        }),
        pausedTimestamp,
      );
    } finally {
      pausedSeedDatabase.close();
    }

    const pausedChatInput = {
      projectId: projectIdentifier,
      taskId: pausedTaskIdentifier,
      laneId: pausedLaneIdentifier,
      requestId: 'paused-quota-idempotent-retry-1',
      mode: 'workspace_write',
      model: 'gpt-6.2-sol',
      effort: 'high',
      fast: false,
      profileId: 'chat-source',
      text: 'Thuc thi va tam dung giua chung khi het quota',
    };
    const initialPausedRunResponse = await engine.sendChatMessage(ownerToken, pausedChatInput);
    assert.equal(initialPausedRunResponse.ok, true, JSON.stringify(initialPausedRunResponse));
    assert.equal(initialPausedRunResponse.status, 202);
    const pausedRunIdentifier = initialPausedRunResponse.runId;

    // Chờ lượt fixture hoàn tất rồi đặt đúng trạng thái PAUSED_QUOTA / MID_RUN_PAUSED có sẵn hồ sơ dự phòng chat-backup.
    let initialRunStatus = null;
    for (let pollIndex = 0; pollIndex < 40; pollIndex += 1) {
      const pollDatabase = openHarnessDatabase({ dataDir: runtimeDataDirectory });
      try {
        initialRunStatus = pollDatabase.db.prepare(
          'SELECT status FROM chat_runs WHERE run_id = ?',
        ).get(pausedRunIdentifier)?.status ?? null;
      } finally {
        pollDatabase.close();
      }
      if (initialRunStatus === 'COMPLETED' || initialRunStatus === 'PAUSED_QUOTA') break;
      await delayMilliseconds(25);
    }
    assert.ok(initialRunStatus === 'COMPLETED' || initialRunStatus === 'PAUSED_QUOTA', String(initialRunStatus));

    const injectCandidatesDatabase = openHarnessDatabase({ dataDir: runtimeDataDirectory });
    let chatRunsCountBeforeRetry = 0;
    try {
      const existingRunRow = injectCandidatesDatabase.db.prepare(
        'SELECT session_id, body_digest FROM chat_runs WHERE run_id = ?',
      ).get(pausedRunIdentifier);
      const existingUserMessage = injectCandidatesDatabase.db.prepare(
        "SELECT message_id FROM chat_messages WHERE run_id = ? AND role = 'USER'",
      ).get(pausedRunIdentifier);
      const existingAssistantMessage = injectCandidatesDatabase.db.prepare(
        "SELECT message_id, sequence_number FROM chat_messages WHERE run_id = ? AND role = 'ASSISTANT'",
      ).get(pausedRunIdentifier);
      injectCandidatesDatabase.db.prepare(
        "UPDATE chat_runs SET status = 'PAUSED_QUOTA', updated_at = ? WHERE run_id = ?",
      ).run(pausedTimestamp, pausedRunIdentifier);
      injectCandidatesDatabase.db.prepare(`
        INSERT OR REPLACE INTO chat_usage_waits (
          run_id, project_id, task_id, session_id, request_id, request_digest,
          requested_profile_id, profile_candidates_json, chat_input_json,
          user_message_id, assistant_message_id, assistant_sequence_number,
          next_check_at_utc, state, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'chat-source', ?, ?, ?, ?, ?, ?, 'MID_RUN_PAUSED', ?, ?)
      `).run(
        pausedRunIdentifier,
        projectIdentifier,
        pausedTaskIdentifier,
        existingRunRow.session_id,
        pausedChatInput.requestId,
        existingRunRow.body_digest,
        JSON.stringify([
          {
            profileId: 'chat-source',
            provider: 'codex',
            workspaceType: 'PERSONAL',
            physicalDirKeySha256: createHash('sha256').update(sourcePhysicalDirectoryKey).digest('hex'),
          },
          {
            profileId: 'chat-backup',
            provider: 'codex',
            workspaceType: 'PERSONAL',
            physicalDirKeySha256: createHash('sha256').update(backupPhysicalDirectoryKey).digest('hex'),
          },
        ]),
        JSON.stringify({
          chatInput: pausedChatInput,
          providerCheckpoint: {
            provider: 'codex',
            threadId: '14ab0ade-03ac-4c67-b36f-a2b5328e2266',
            completedFileChangePaths: [],
          },
        }),
        existingUserMessage.message_id,
        existingAssistantMessage.message_id,
        existingAssistantMessage.sequence_number,
        new Date(runtimeClock + 3_600_000).toISOString(),
        pausedTimestamp,
        pausedTimestamp,
      );
      chatRunsCountBeforeRetry = injectCandidatesDatabase.db.prepare('SELECT COUNT(*) AS total FROM chat_runs').get().total;
    } finally {
      injectCandidatesDatabase.close();
    }

    const pausedQuotaRetryResponse = await engine.sendChatMessage(ownerToken, pausedChatInput);
    assert.equal(pausedQuotaRetryResponse.ok, true, JSON.stringify(pausedQuotaRetryResponse));
    assert.equal(pausedQuotaRetryResponse.status, 200);
    assert.equal(pausedQuotaRetryResponse.state, 'PAUSED_QUOTA');
    await delayMilliseconds(100);

    const pausedVerifyDatabase = openHarnessDatabase({ dataDir: runtimeDataDirectory });
    try {
      const chatRunsCountAfterRetry = pausedVerifyDatabase.db.prepare('SELECT COUNT(*) AS total FROM chat_runs').get().total;
      assert.equal(chatRunsCountAfterRetry, chatRunsCountBeforeRetry);
      const pausedRunAfterRetry = pausedVerifyDatabase.db.prepare(
        'SELECT status, profile_reference FROM chat_runs WHERE run_id = ?',
      ).get(pausedRunIdentifier);
      assert.equal(pausedRunAfterRetry.status, 'PAUSED_QUOTA');
      assert.equal(pausedRunAfterRetry.profile_reference, 'chat-source');
      const pausedWaitAfterRetry = pausedVerifyDatabase.db.prepare(
        'SELECT state FROM chat_usage_waits WHERE run_id = ?',
      ).get(pausedRunIdentifier);
      assert.equal(pausedWaitAfterRetry.state, 'MID_RUN_PAUSED');
    } finally {
      pausedVerifyDatabase.close();
    }
    assert.deepEqual(executedProfileIdentifiers, ['chat-source']);
  } finally {
    await engine.close();
  }
});

test('P0-AC-06 · F-24 blocks BUSINESS-to-PERSONAL cross-workspace failover and default consumer rotation in engine', async (testContext) => {
  const temporaryDirectory = createTemporaryWorkspace(testContext);
  const dataDirectory = filePath.join(temporaryDirectory, 'data');
  fileSystem.mkdirSync(dataDirectory, { recursive: true });

  const engine = createHarnessEngine({
    repoRoot: REPOSITORY_ROOT,
    dataDir: dataDirectory,
    expectedPassword: 'phase0-test-secret-value-not-real-key',
  });

  try {
    const loginResult = engine.login({
      username: 'owner',
      password: 'phase0-test-secret-value-not-real-key',
      workspaceType: 'BUSINESS',
    });
    assert.equal(loginResult.ok, true);
    const sessionToken = loginResult.token;

    // Đang ở BUSINESS (acc1-business): simulate 429 tuyệt đối KHÔNG được xoay sang PERSONAL (acc1-personal).
    const crossWorkspaceResult = engine.simulateQuota429Failover(sessionToken, {});
    assert.equal(crossWorkspaceResult.ok, false, JSON.stringify(crossWorkspaceResult));
    assert.equal(crossWorkspaceResult.status, 429);
    assert.equal(crossWorkspaceResult.error, 'ERROR_FREE_ACCOUNT_AUTO_ROTATION_FORBIDDEN');
    assert.equal(crossWorkspaceResult.activeSlotId, null);
    assert.equal(crossWorkspaceResult.activeWorkspace, 'NONE');

    // Khôi phục lại BUSINESS và kiểm tra circuit breaker AUTO_ROTATE không bao giờ xoay sang acc1-personal.
    const resetResult = engine.resetWorkspaceCooldown(sessionToken, { workspaceType: 'ALL' });
    assert.equal(resetResult.ok, true);
    assert.equal(resetResult.activeSlotId, 'acc1-business');

    const hardPinBreaker = engine.evaluateCircuitBreaker(sessionToken, {
      role: 'EXECUTOR',
      model: 'gpt-6.2-sol',
      effort: 'high',
      policy: 'AUTO_ROTATE',
      usedPct: 95,
    });
    assert.equal(hardPinBreaker.ok, false, JSON.stringify(hardPinBreaker));
    assert.equal(hardPinBreaker.status, 429);
    assert.equal(hardPinBreaker.error, 'ERR_CIRCUIT_BREAKER_TRIPPED');

    const nonHardPinBreaker = engine.evaluateCircuitBreaker(sessionToken, {
      role: 'CTO',
      model: 'gpt-6.2-sol',
      effort: 'high',
      policy: 'AUTO_ROTATE',
      usedPct: 95,
    });
    assert.equal(nonHardPinBreaker.ok, true, JSON.stringify(nonHardPinBreaker));
    assert.notEqual(nonHardPinBreaker.selectedSlot?.slot_id, 'acc1-personal');
    assert.notEqual(nonHardPinBreaker.circuitBreaker?.action, 'AUTO_ROTATED');

    // Chuyển chủ động sang PERSONAL (consumer) và thử 429 -> bị chặn bởi chính sách không tự xoay consumer.
    const switchResult = engine.switchWorkspace(sessionToken, 'PERSONAL');
    assert.equal(switchResult.ok, true);
    assert.equal(switchResult.activeSlotId, 'acc1-personal');

    const consumerRotationResult = engine.simulateQuota429Failover(sessionToken, {});
    assert.equal(consumerRotationResult.ok, false, JSON.stringify(consumerRotationResult));
    assert.equal(consumerRotationResult.status, 429);
    assert.equal(consumerRotationResult.error, 'ERROR_FREE_ACCOUNT_AUTO_ROTATION_FORBIDDEN');
    const projectIdentifier = hashProjectRoot(fileSystem.realpathSync.native(REPOSITORY_ROOT));
    assert.equal(engine.setProjectDataClassification(sessionToken, projectIdentifier,
      { dataClassification: 'WORK_CONFIDENTIAL' }).status, 200);
    assert.equal(engine.resetWorkspaceCooldown(sessionToken, { workspaceType: 'ALL' }).status, 200);
    const confidential = engine.simulateQuota429Failover(sessionToken, {});
    assert.equal(confidential.status, 403);
    assert.equal(confidential.error, 'ERROR_CROSS_WORKSPACE_BOUNDARY_BLOCKED');
    assert.equal(consumerRotationResult.activeSlotId, null);
  } finally {
    await engine.close();
  }
});

/** Kiểm các hợp đồng lưu trữ và thực thi của Chặng 3.2 bằng fixture cục bộ. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import fileSystem from 'node:fs';
import operatingSystem from 'node:os';
import filePath from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { request as sendPlainRequest } from 'node:http';
import { get as getEncryptedResponse, request as sendEncryptedRequest } from 'node:https';
import { acquireSingleInstanceLock, listenOnDynamicPort, releaseSingleInstanceLock } from '../src/core/instance_lock.mjs';
import { openHarnessDatabase } from '../src/models/harness_database.mjs';
import { createHarnessServer } from '../src/server.mjs';
import { createIsolatedLaneWorkspace, hashProjectRoot } from '../src/core/workspace_isolation.mjs';
import { computeThreeWayPlan, executeThreeWayIntegration } from '../src/core/three_way_synchronization.mjs';
import { readIntegrationJournal, rollbackIntegrationRun } from '../src/core/rollback_journal.mjs';
import { createAdaptiveUsageWatchdog } from '../src/core/adaptive_usage_watchdog.mjs';
import { loadModelPolicy } from '../src/core/model_policy.mjs';
import { buildCapabilitySnapshotV2 } from '../src/core/provider_capability_discovery.mjs';
import { extractAntigravityUsageEntitlementGroups } from '../src/core/usage_probes.mjs';
import { evaluateDataBoundaryPolicy, evaluateQuotaPolicy, selectNextPaidProfileByPriority } from '../src/core/provider_compliance_gate.mjs';
import { revalidateExecutionModelTuple } from '../src/models/orchestration/account_capability_coordinator.mjs';
import { readVerifiedChatUsage } from '../src/models/orchestration/orchestration_runtime.mjs';
import { assertNoAntigravityWindowsFallback, computeAntigravityIdentityRevision, discoverAntigravityWindowsSubsystemDistributions,
  inspectAntigravityWindowsSubsystemDistribution,
  probeAntigravityWindowsSubsystemDistributionIdentity, readAntigravityWindowsSubsystemProfileFile,
  writeAntigravityWindowsSubsystemProfileFile } from '../src/core/antigravity_windows_subsystem_transport.mjs';
import { readAntigravityWslUiCache, validateAntigravityNickname,
  writeAntigravityWslUiCache } from '../src/core/antigravity_windows_subsystem_ui_cache.mjs';

const fixtureTime = Date.parse('2026-12-02T09:00:00Z');
const nativeIdentifier = 'antigravity-windows-local';
const bindingsPath = '/api/account-profiles/antigravity/wsl-bindings';
const environmentsPath = '/api/account-profiles/antigravity/wsl-environments';
const distributionListing = '  NAME                   STATE           VERSION\r\n' +
  '* Work-Alpha             Stopped         2\r\n  Work-Beta              Running         2\r\n' +
  '  Work-Gamma             Stopped         2\r\n' +
  '  Other-Account          Stopped         2\r\n  Bad-Identity           Stopped         2\r\n' +
  '  Legacy                 Stopped         1\r\n  docker-desktop-data    Running         2\r\n';

/** Dựng server loopback và chỉ cấp công cụ mô phỏng cho những lệnh WSL trong ca kiểm. */
async function createFixtureApplication(testContext, settings = {}, prepareDataDirectory = null) {
  const fixtureDirectory = fileSystem.mkdtempSync(filePath.join(operatingSystem.tmpdir(), 'harness-stage32-http-'));
  const projectDirectory = filePath.join(fixtureDirectory, 'project');
  const dataDirectory = filePath.join(fixtureDirectory, 'data');
  const profilesDirectory = filePath.join(dataDirectory, 'profiles');
  fileSystem.mkdirSync(projectDirectory);
  fileSystem.mkdirSync(profilesDirectory, { recursive: true });
  prepareDataDirectory?.(dataDirectory);
  const fixturePasscode = randomUUID();
  const application = createHarnessServer({
    repoRoot: projectDirectory,
    ['dataDir']: dataDirectory,
    expectedPassword: fixturePasscode,
    m32: {
      policyPath: fileURLToPath(new URL('../../../.agents/config/model-policy.json', import.meta.url)),
      authRoots: [profilesDirectory],
      now: () => fixtureTime,
      inspectProcess: () => ({ status: 'ALIVE', startTimeMs: 91230 }),
      ...settings,
    },
  });
  testContext.after(async () => {
    await application.close();
    fileSystem.rmSync(fixtureDirectory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const listening = once(application.server, 'listening');
  application.server.listen(0, '127.0.0.1');
  await listening;
  const origin = 'http://127.0.0.1:' + application.server.address().port;
  const login = application.engine.login({ username: 'owner', password: fixturePasscode });
  assert.equal(login.ok, true);
  const projectIdentifier = hashProjectRoot(fileSystem.realpathSync.native(projectDirectory));
  /** Gửi một yêu cầu Owner và giữ cả status HTTP để so khớp lỗi. */
  async function request(pathname, { method = 'GET', body, authenticated = true } = {}) {
    const headers = new Headers({ 'Content-Type': 'application/json' });
    if (authenticated) headers.set('Authorization', 'Bearer ' + (authenticated === true ? login.token : authenticated));
    const response = await fetch(origin + pathname, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  }
  return { application, request, dataDirectory, projectIdentifier, projectDirectory, fixturePasscode };
}

test('A1 đọc UTF-16LE có và không BOM, CRLF, WSL1, loại docker và giữ distro dừng', async () => {
  for (const encoding of ['utf16le', 'utf8']) {
    for (const prefix of ['', '\uFEFF']) {
      const calls = [];
      const environments = await discoverAntigravityWindowsSubsystemDistributions({
        async executeCommand(executable, argumentsList, options) {
          calls.push(argumentsList);
          assert.match(executable, /wsl\.exe$/u);
          assert.equal(options.shell, false);
          assert.ok(options.timeout <= 5_000);
          return { stdout: Buffer.from(prefix + distributionListing, encoding) };
        },
      });
      assert.deepEqual(calls, [['--list', '--verbose']]);
      assert.deepEqual(environments[0],
        { distributionName: 'Work-Alpha', wslVersion: 2, runtimeState: 'Stopped', isWsl2: true });
      assert.equal(environments.at(-1).isWsl2, false);
      assert.ok(environments.every((environment) => !environment.distributionName.startsWith('docker-desktop')));
    }
  }
  await assert.rejects(probeAntigravityWindowsSubsystemDistributionIdentity({
    distributionName: 'Work-Alpha', linuxUser: 'owner', antigravityExecutable: '/mnt/c/agy.exe',
  }, { executeCommand: () => assert.fail('Không được gọi WSL với đường dẫn Windows') }),
  { code: 'ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_CONFIGURATION_INVALID' });
});

test('A1 HTTP giữ native và hai WSL, rollback JSON, tuần tự gắn/gỡ, POL-03 sau khi gỡ cuối', async (testContext) => {
  const calls = [];
  const workerLaunches = [];
  let rejectConfiguration = true;
  const fixture = await createFixtureApplication(testContext, {
    executables: { agy: process.execPath },
    workspaceAllowlist: { mode: 'SCOPED_PROJECT_ROOT', allowlist: [] },
    spawnWorkerProcess(executable, commandArguments) {
      workerLaunches.push({ executable, commandArguments });
      const child = new EventEmitter();
      child['pid'] = 12340;
      child.stdin = new PassThrough();
      queueMicrotask(() => {
        child.emit('spawn');
        child.emit('exit', 0, null);
      });
      return child;
    },
    async executeAntigravityWindowsSubsystemCommand(executable, argumentsList) {
      calls.push(argumentsList);
      if (argumentsList[0] === '--list') return { stdout: Buffer.from(distributionListing, 'utf16le') };
      if (argumentsList[1] === 'Bad-Identity') return { exitCode: 78, stdout: Buffer.from('ignored@example.invalid') };
      const accountDigest = (argumentsList[1] === 'Work-Gamma' ? 'c' : argumentsList[1] === 'Work-Beta' ? 'b' : 'a').repeat(64);
      return { stdout: Buffer.from(JSON.stringify({ identity_digest: accountDigest })) };
    },
    writeAntigravityBindingFile(dataDirectory, bindings) {
      writeAntigravityWindowsSubsystemProfileFile(dataDirectory, bindings);
      if (rejectConfiguration) throw Object.assign(new Error('fixture lỗi sau rename'), { code: 'EACCES' });
    },
    antigravityWindowsSubsystemChatFixture(registration) {
      return {
        async collect() {
          const buckets = [
            { ['id']: 'gemini-5h', remaining_fraction: 0.81, reset_time: '2026-12-02T12:00:00Z' },
            { ['id']: 'gemini-weekly', remaining_fraction: 0.31, reset_time: '2026-12-09T07:00:00Z' },
          ];
          return { value: Buffer.from(JSON.stringify({ command: { data: { groups: [{ buckets }] } } })) };
        },
        async listModels() {
          return { value: Buffer.from('fixture-model-high\tFixture (' + registration.distributionName + ')\n') };
        },
        async resolveLinuxWorkingDirectory() { return { value: '/mnt/d/fixture-lane' }; },
      };
    },
  });
  const { request, dataDirectory, projectIdentifier } = fixture;
  assert.equal((await request(environmentsPath, { authenticated: false })).status, 401);
  const listed = await request(environmentsPath);
  assert.equal(listed.status, 200);
  assert.equal(listed.body.environments[0].verificationState, 'UNVERIFIED');
  assert.deepEqual(calls, [['--list', '--verbose']]);
  /** Gửi payload gắn distro theo đúng dự án fixture. */
  const bind = (distributionName) => request(bindingsPath, { method: 'POST',
    body: { distributionName, linuxUser: 'owner', ['projectId']: projectIdentifier } });
  /** Gửi yêu cầu gỡ từ bindingId mờ mà server trả về. */
  const unbind = (bindingIdentifier) => request(bindingsPath + '/' + bindingIdentifier, { method: 'DELETE' });
  assert.equal((await bind('Legacy')).status, 400);
  const signInRequired = await bind('Bad-Identity');
  assert.equal(signInRequired.body.error, 'ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_SIGN_IN_REQUIRED');
  assert.doesNotMatch(JSON.stringify(signInRequired), /ignored@example/u);
  assert.equal((await bind('Work-Alpha')).status, 500);
  assert.equal(readAntigravityWindowsSubsystemProfileFile(dataDirectory), undefined);
  assert.equal((await request('/api/account-profiles?projectId=' + projectIdentifier)).body.profiles.length, 0);
  rejectConfiguration = false;

  const setupDatabase = new DatabaseSync(filePath.join(dataDirectory, 'harness_state.db'));
  try {
    setupDatabase.prepare(`INSERT INTO account_profiles (profile_id, project_id, provider, auth_dir,
      physical_dir_key, workspace_type, fast_mode, priority, created_at_utc)
      VALUES (?, 'global-account-pool', 'antigravity', ?, 'native-fixture', 'PERSONAL', 'off', 0, '2026-12-02')`)
      .run(nativeIdentifier, dataDirectory);
  } finally {
    setupDatabase.close();
  }

  const [first, second] = await Promise.all([bind('Work-Alpha'), bind('Work-Beta')]);
  assert.equal(first.status, 201, JSON.stringify(first));
  assert.equal(second.status, 201, JSON.stringify(second));
  assert.equal(first.body.profile.windows['5h'].remainingPct, 81);
  assert.equal(second.body.capabilities.models[0].id, 'fixture-model');
  assert.equal((await bind('Other-Account')).status, 409);
  const profiles = (await request('/api/account-profiles?projectId=' + projectIdentifier)).body.profiles;
  assert.deepEqual(profiles.map((profile) => profile.transportMode).sort(),
    ['windows_native', 'wsl_isolated', 'wsl_isolated']);
  assert.equal(readAntigravityWindowsSubsystemProfileFile(dataDirectory).length, 2);
  const created = await request('/api/tasks', { method: 'POST', body: {
    projectPath: fixture.projectDirectory, clientRequestId: randomUUID(), title: 'Worker WSL',
    prompt: 'Đọc tài liệu', taskType: 'UI_ONLY',
  } });
  const taskIdentifier = created.body.task.taskId;
  const slot = { role: 'RESEARCHER', model: 'gemini-4-neon', effort: 'high' };
  const approved = await request('/api/orchestration/grants', { method: 'POST', body: {
    taskId: taskIdentifier, ownerApprovalOlId: 'OL-stage32-fixture',
    slots: [{ ...slot, provider: 'antigravity', workerCount: 1 }],
  } });
  assert.equal(approved.status, 200, JSON.stringify(approved));
  const worker = await request('/api/workers/dispatch', { method: 'POST', body: {
    ...slot, orchestratorGeneration: 0, ['requestId']: 'wsl-worker-transport',
    taskId: taskIdentifier, laneId: 'wsl-worker-lane', grantId: approved.body.grant.grantId,
    ['profileId']: second.body.profile.profileId,
  } });
  assert.equal(worker.status, 201, JSON.stringify(worker));
  assert.equal(workerLaunches.length, 1);
  assert.match(workerLaunches[0].executable, /wsl\.exe$/iu);
  assert.deepEqual(workerLaunches[0].commandArguments.slice(0, 4), ['--distribution', 'Work-Beta', '--user', 'owner']);
  assert.ok(workerLaunches[0].commandArguments.includes('plan'));
  const failureDatabase = new DatabaseSync(filePath.join(dataDirectory, 'harness_state.db'));
  try {
    failureDatabase.exec(`CREATE TRIGGER reject_binding_fixture BEFORE INSERT ON account_profiles
      BEGIN SELECT RAISE(ABORT, 'fixture SQLite'); END;`);
    assert.equal((await bind('Work-Gamma')).status, 500);
    assert.deepEqual(readAntigravityWindowsSubsystemProfileFile(dataDirectory).map((binding) => binding.distributionName),
      ['Work-Alpha', 'Work-Beta']);
    failureDatabase.exec('DROP TRIGGER reject_binding_fixture');
  } finally {
    failureDatabase.close();
  }
  const [removed, third] = await Promise.all([unbind(first.body.bindingId), bind('Work-Gamma')]);
  assert.equal(removed.status, 200);
  assert.equal(third.status, 201);
  assert.deepEqual(readAntigravityWindowsSubsystemProfileFile(dataDirectory).map((binding) => binding.distributionName),
    ['Work-Beta', 'Work-Gamma']);
  const results = await Promise.all([unbind(second.body.bindingId), unbind(third.body.bindingId)]);
  assert.deepEqual(results.map((result) => result.status), [200, 200]);
  assert.deepEqual(readAntigravityWindowsSubsystemProfileFile(dataDirectory), []);
  const stopped = await request('/api/account-profiles/update', { method: 'POST',
    body: { ['profileId']: second.body.profile.profileId, status: 'ACTIVE' } });
  assert.equal(stopped.status, 403);
  assert.equal(stopped.body.error, 'ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_PROFILE_NOT_REGISTERED');
  const staleChat = await request('/api/chat/stream', { method: 'POST', body: {
    ['projectId']: projectIdentifier, ['requestId']: 'after-last-binding', ['profileId']: second.body.profile.profileId,
    text: 'Hồ sơ cũ', mode: 'plan_only', model: 'gemini-4-neon', effort: 'high', fast: false,
  } });
  assert.equal(staleChat.status, 403);
  assert.equal(staleChat.body.error, 'ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_PROFILE_NOT_REGISTERED');
  assert.throws(() => assertNoAntigravityWindowsFallback(new Map(), { provider: 'antigravity',
    executablePath: 'agy.exe', ['profileId']: first.body.profile.profileId, profileDirectory: dataDirectory }),
  { code: 'ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_PROFILE_NOT_REGISTERED' });
});

/** Dùng HTTP, SQLite và JSON thật trong thư mục tạm. Thay lệnh WSL bằng kết quả theo tài khoản của fixture. */
async function createRelinkFixture(testContext) {
  let accountDigest = 'a'.repeat(64);
  let rejectConfiguration = false;
  const { request, dataDirectory, projectIdentifier } = await createFixtureApplication(testContext, {
    async executeAntigravityWindowsSubsystemCommand(_executable, argumentsList) {
      if (argumentsList[0] === '--list') return { stdout: Buffer.from(distributionListing, 'utf16le') };
      assert.ok(['Work-Alpha', 'Work-Beta', 'Other-Account'].includes(argumentsList[1]));
      const digest = argumentsList[1] === 'Work-Beta' ? 'c'.repeat(64) : accountDigest;
      return { stdout: Buffer.from(JSON.stringify({ identity_digest: digest })) };
    },
    writeAntigravityBindingFile(directory, bindings) {
      writeAntigravityWindowsSubsystemProfileFile(directory, bindings);
      if (rejectConfiguration) throw Object.assign(new Error('fixture lỗi sau rename'), { code: 'EACCES' });
    },
    antigravityWindowsSubsystemChatFixture() {
      return {
        async collect() { return { value: Buffer.from('{}') }; },
        async listModels() { return { value: Buffer.from('fixture-model-high\tFixture\n') }; },
      };
    },
  });
  return {
    request, dataDirectory, projectIdentifier,
    /** Đổi danh tính mà lệnh xác minh fixture trả về cho distro đang kiểm. */
    switchAccount(digestCharacter) { accountDigest = digestCharacter.repeat(64); },
    /** Mô phỏng lỗi sau khi JSON đã được thay để kiểm đường phục hồi. */
    setConfigurationFailure(shouldFail) { rejectConfiguration = shouldFail; },
    /** Gửi payload giống nút liên kết trên giao diện. */
    bind(distributionName = 'Work-Alpha', label) {
      return request(bindingsPath, { method: 'POST', body: { distributionName, linuxUser: 'owner', label } });
    },
    /** Gỡ theo ID server trả về sau khi gắn distro. */
    unbind(bindingIdentifier) { return request(bindingsPath + '/' + bindingIdentifier, { method: 'DELETE' }); },
  };
}

test('A07(a) gỡ nick A rồi liên kết nick B trên cùng distro, giữ lịch sử và giải phóng khóa thư mục', async (testContext) => {
  const { bind, unbind, switchAccount, dataDirectory, projectIdentifier } = await createRelinkFixture(testContext);
  // Đóng kết nối phụ trước khi hook dọn thư mục fixture trên Windows.
  using database = new DatabaseSync(filePath.join(dataDirectory, 'harness_state.db'));
  const first = await bind();
  assert.equal(first.status, 201, JSON.stringify(first));
  const firstProfileIdentifier = first.body.profile.profileId;
  const readProfile = database.prepare('SELECT * FROM account_profiles WHERE profile_id = ?');
  const physicalDirectoryKey = readProfile.get(firstProfileIdentifier).physical_dir_key;
  assert.equal((await unbind(first.body.bindingId)).status, 200);
  assert.equal(readProfile.get(firstProfileIdentifier).auth_state, 'UNBOUND');
  switchAccount('b');
  // Mô phỏng SQLite còn hồ sơ xác thực dù JSON đã mất binding.
  const setAuthenticationState = database.prepare('UPDATE account_profiles SET auth_state = ? WHERE profile_id = ?');
  setAuthenticationState.run('AUTHENTICATED', firstProfileIdentifier);
  const occupiedDirectory = await bind();
  assert.equal(occupiedDirectory.status, 409);
  assert.equal(occupiedDirectory.body.error, 'ERR_PROFILE_ALREADY_EXISTS');
  setAuthenticationState.run('UNBOUND', firstProfileIdentifier);
  const second = await bind();
  assert.equal(second.status, 201, JSON.stringify(second));
  const secondProfileIdentifier = second.body.profile.profileId;
  assert.notEqual(secondProfileIdentifier, firstProfileIdentifier);
  assert.equal(readProfile.get(firstProfileIdentifier), undefined);
  assert.equal(readProfile.get(secondProfileIdentifier).physical_dir_key, physicalDirectoryKey);
  // Distro đã gắn và distro khác có cùng digest đều phải bị từ chối.
  for (const duplicate of [await bind(), await bind('Other-Account')]) {
    assert.equal(duplicate.status, 409);
    assert.equal(duplicate.body.error, 'ERR_PROFILE_ALREADY_EXISTS');
  }

  database.prepare(`INSERT INTO chat_runs (run_id, project_id, task_id, session_id, request_id, body_digest,
    status, profile_reference, created_at, updated_at)
    VALUES ('relink-chat', ?, 'fixture-task', 'fixture-session', 'fixture-request', 'digest',
    'COMPLETED', ?, '2026-12-02', '2026-12-02')`).run(projectIdentifier, secondProfileIdentifier);
  assert.equal((await unbind(second.body.bindingId)).status, 200);
  switchAccount('a');
  const third = await bind();
  assert.equal(third.status, 201, JSON.stringify(third));
  assert.equal(third.body.profile.profileId, firstProfileIdentifier);
  assert.equal(readProfile.get(secondProfileIdentifier).physical_dir_key, 'unbound:' + secondProfileIdentifier);
  assert.equal(database.prepare('SELECT profile_reference FROM chat_runs WHERE run_id = ?')
    .get('relink-chat').profile_reference, secondProfileIdentifier);
  assert.equal((await unbind(third.body.bindingId)).status, 200);
  switchAccount('b');
  const fourth = await bind();
  assert.equal(fourth.status, 201, JSON.stringify(fourth));
  assert.equal(fourth.body.profile.profileId, secondProfileIdentifier);
  assert.equal(readProfile.get(secondProfileIdentifier).physical_dir_key, physicalDirectoryKey);
});

test('A07(b) xóa hồ sơ WSL2 qua API, đối soát JSON và liên kết lại cùng distro', async (testContext) => {
  const { bind, request, dataDirectory, projectIdentifier, setConfigurationFailure } = await createRelinkFixture(testContext);
  using database = new DatabaseSync(filePath.join(dataDirectory, 'harness_state.db'));
  const first = await bind();
  assert.equal(first.status, 201, JSON.stringify(first));
  const other = await bind('Work-Beta');
  assert.equal(other.status, 201, JSON.stringify(other));
  const profileIdentifier = first.body.profile.profileId;
  const deleteRequest = () => request('/api/account-profiles/delete',
    { method: 'POST', body: { ['profileId']: profileIdentifier } });
  const readProfile = database.prepare('SELECT auth_state FROM account_profiles WHERE profile_id = ?');
  const readBindings = () => readAntigravityWindowsSubsystemProfileFile(dataDirectory);
  const originalBindings = readBindings();

  const remove = await deleteRequest();
  assert.equal(remove.status, 200, JSON.stringify(remove));
  assert.equal(readProfile.get(profileIdentifier), undefined);
  const relinked = await bind();
  assert.equal(relinked.status, 201, JSON.stringify(relinked));
  assert.equal(relinked.body.bindingId, first.body.bindingId);
  assert.deepEqual(readBindings(), [originalBindings[1], originalBindings[0]]);

  database.prepare(`INSERT INTO chat_runs (run_id, project_id, task_id, session_id, request_id, body_digest,
    status, profile_reference, created_at, updated_at)
    VALUES ('active-chat', ?, 'fixture-task', 'fixture-session', 'fixture-request', 'digest',
    'WAITING_USAGE', ?, '2026-12-02', '2026-12-02')`).run(projectIdentifier, profileIdentifier);
  const active = await deleteRequest();
  assert.equal(active.status, 409);
  assert.equal(active.body.error, 'ERROR_PROFILE_IN_USE_BY_ACTIVE_TASK');
  assert.deepEqual(readBindings(), [originalBindings[1], originalBindings[0]]);
  database.exec("DELETE FROM chat_runs WHERE run_id = 'active-chat'");

  setConfigurationFailure(true);
  assert.equal((await deleteRequest()).status, 500);
  assert.equal(readProfile.get(profileIdentifier).auth_state, 'AUTHENTICATED');
  assert.deepEqual(readBindings(), [originalBindings[1], originalBindings[0]]);
  setConfigurationFailure(false);
  database.exec(`CREATE TRIGGER reject_delete_fixture BEFORE DELETE ON account_profiles
    BEGIN SELECT RAISE(ABORT, 'fixture SQLite'); END;`);
  assert.equal((await deleteRequest()).status, 500);
  assert.equal(readProfile.get(profileIdentifier).auth_state, 'AUTHENTICATED');
  assert.deepEqual(readBindings(), [originalBindings[1], originalBindings[0]]);
  database.exec('DROP TRIGGER reject_delete_fixture');
  assert.equal((await deleteRequest()).status, 200);
  assert.deepEqual(readBindings(), [originalBindings[1]]);
  assert.equal((await request(environmentsPath)).body.environments
    .find((environment) => environment.distributionName === 'Work-Alpha').bindingId, null);
});

test('A07(c) gỡ rồi liên kết cùng nick với nhãn mới sau khi dự án và độ ưu tiên thay đổi', async (testContext) => {
  const { bind, unbind, dataDirectory, projectIdentifier } = await createRelinkFixture(testContext);
  using database = new DatabaseSync(filePath.join(dataDirectory, 'harness_state.db'));
  const first = await bind('Work-Alpha', 'Nhãn ban đầu');
  assert.equal(first.status, 201, JSON.stringify(first));
  const profileIdentifier = first.body.profile.profileId;
  assert.equal((await unbind(first.body.bindingId)).status, 200);
  database.prepare(`UPDATE account_profiles SET project_id = 'global-account-pool', priority = 50,
    capabilities_json = '{}', updated_at_utc = '2026-01-01' WHERE profile_id = ?`).run(profileIdentifier);
  database.prepare(`INSERT INTO usage_probe_snapshots (profile_id, probe_status, observed_at_utc, payload_json)
    VALUES (?, 'UNKNOWN', '2026-01-01', '{}')`).run(profileIdentifier);
  const relinked = await bind('Work-Alpha', 'Nhãn mới');
  assert.equal(relinked.status, 201, JSON.stringify(relinked));
  assert.equal(relinked.body.profile.profileId, profileIdentifier);
  const row = database.prepare('SELECT * FROM account_profiles WHERE profile_id = ?').get(profileIdentifier);
  assert.equal(row.project_id, projectIdentifier);
  assert.equal(row.priority, 0);
  assert.equal(row.status, 'ACTIVE');
  assert.equal(row.auth_state, 'AUTHENTICATED');
  assert.equal(row.display_label, 'Nhãn mới');
  assert.notEqual(row.updated_at_utc, '2026-01-01');
  assert.equal(database.prepare('SELECT 1 FROM usage_probe_snapshots WHERE profile_id = ? AND observed_at_utc = ?')
    .get(profileIdentifier, '2026-01-01'), undefined);
});

test('A1 khi restart đối soát JSON đã rename nhưng transaction SQLite chưa commit', async (testContext) => {
  const fixture = await createFixtureApplication(testContext);
  const { application, projectDirectory, dataDirectory, fixturePasscode } = fixture;
  await application.close();
  const profileDirectory = filePath.join(dataDirectory, 'profiles', 'antigravity-wsl-restart');
  fileSystem.mkdirSync(profileDirectory);
  const pending = [{ profileDirectory, distributionName: 'Restart-Fixture', linuxUser: 'owner',
    accountDigest: 'a'.repeat(64) }];
  writeAntigravityWindowsSubsystemProfileFile(dataDirectory, pending);
  const journal = filePath.join(dataDirectory, 'antigravity-wsl-bindings.pending.json');
  fileSystem.writeFileSync(journal, JSON.stringify({
    previous: [], next: pending, previousFileExisted: false,
    profileIdentifier: 'uncommitted-profile', committedAuthenticationState: 'AUTHENTICATED',
  }));
  const reopened = createHarnessServer({
    repoRoot: projectDirectory, ['dataDir']: dataDirectory, expectedPassword: fixturePasscode,
    m32: { policyPath: fileURLToPath(new URL('../../../.agents/config/model-policy.json', import.meta.url)),
      authRoots: [filePath.join(dataDirectory, 'profiles')] },
  });
  try {
    assert.equal(readAntigravityWindowsSubsystemProfileFile(dataDirectory), undefined);
    assert.equal(fileSystem.existsSync(journal), false);
  } finally {
    await reopened.close();
  }
});

test('F-24 và quota độc lập theo phân loại, hãng, transport, gói và trạng thái bằng chứng', () => {
  for (const [provider, transport] of [['antigravity', 'wsl_isolated'],
    ['antigravity', 'windows_native'], ['codex', 'official_cli']]) {
    const policyKey = provider + '|' + transport + '|PAID|same_provider_quota_auto_rotation';
    const verified = { policyKey, status: 'ALLOWED', evidenceStatus: 'VERIFIED_COMPLIANT',
      verifiedAtUtc: '2026-12-01T00:00:00Z', expiresAtUtc: '2027-01-01T00:00:00Z' };
    for (const dataClassification of ['STANDARD', 'WORK_CONFIDENTIAL']) {
      for (const targetWorkspace of ['BUSINESS', 'PERSONAL', 'UNKNOWN']) {
        assert.equal(evaluateDataBoundaryPolicy({ dataClassification, targetWorkspace }).allowed,
          dataClassification === 'STANDARD' || targetWorkspace === 'BUSINESS');
      }
    }
    for (const planType of ['FREE', 'UNKNOWN', 'PRO']) {
      for (const [evidence, permitted] of [[null, false], [verified, true],
        [{ ...verified, expiresAtUtc: '2026-12-01T00:00:00Z' }, false],
        [{ ...verified, revoked: true }, false], [{ ...verified, evidenceStatus: 'UNVERIFIED_GRAY_AREA' }, false]]) {
        const decision = evaluateQuotaPolicy({ provider, transport, planType, nowMilliseconds: fixtureTime,
          registry: evidence ? [evidence] : [], optIn: true, allowSameProviderAutomaticRotation: true, jitter: true });
        assert.equal(decision.allowed, planType === 'PRO' && permitted, JSON.stringify({ provider, transport, planType, evidence }));
        if (planType !== 'PRO') assert.equal(decision.errorCode, 'ERROR_FREE_ACCOUNT_AUTO_ROTATION_FORBIDDEN');
      }
    }
  }

  const settings = { sourceProvider: 'codex', nowMilliseconds: fixtureTime, registry: [{
    policyKey: 'codex|official_cli|PAID|same_provider_quota_auto_rotation', status: 'ALLOWED',
    evidenceStatus: 'VERIFIED_COMPLIANT', verifiedAtUtc: '2026-12-01T00:00:00Z', expiresAtUtc: '2027-01-01T00:00:00Z',
  }] };
  const candidates = [
    ['free', 5, 99, 'FREE', true], ['floor', 4, 10, 'PRO', true], ['no-model', 3, 90, 'PRO', false],
    ['first-paid', 2, 42, 'PRO', true], ['second-paid', 1, 99, 'PRO', true],
  ].map(([identifier, priority, percentage, planType, modelSupported]) => ({
    profile: { profile_id: identifier, provider: 'codex', priority, status: 'ACTIVE',
      compliance_status: 'ALLOWED', workspace_type: 'PERSONAL' },
    snapshot: { planType, probeStatus: 'LIVE', ordinaryUsageAllowed: true,
      windows: { '5h': { remainingPct: percentage }, '7d': { remainingPct: percentage } } },
    transport: 'official_cli', modelSupported,
  }));
  assert.equal(selectNextPaidProfileByPriority(candidates, settings).profile_id, 'first-paid');
  assert.equal(selectNextPaidProfileByPriority(candidates, { ...settings, dataClassification: 'WORK_CONFIDENTIAL' }), null);
});

test('Lane 1 chỉ mở ngoại lệ vùng xám khi Owner bật và cả hãng lẫn gói hợp lệ', () => {
  const policyOptions = { provider: 'codex', transport: 'official_cli', planType: 'PRO',
    ownerOptInSameProviderPaidRotation: true, nowMilliseconds: fixtureTime };
  assert.equal(evaluateQuotaPolicy(policyOptions).reason, 'OWNER_OPT_IN_OL_2026_12_04_A18');
  assert.equal(evaluateQuotaPolicy({ ...policyOptions, ownerOptInSameProviderPaidRotation: false }).allowed, false);
  for (const planType of ['FREE', 'UNKNOWN']) {
    assert.equal(evaluateQuotaPolicy({ ...policyOptions, planType }).errorCode, 'ERROR_FREE_ACCOUNT_AUTO_ROTATION_FORBIDDEN');
  }
  assert.equal(evaluateQuotaPolicy({ ...policyOptions, sourceProvider: 'antigravity' }).errorCode,
    'ERROR_CROSS_PROVIDER_HANDOFF_REMOVED');
  assert.equal(evaluateQuotaPolicy({ ...policyOptions, revocations: [{ policyKey: 'codex:same_provider_quota_auto_rotation' }] })
    .errorCode, 'ERROR_COMPLIANCE_REVOKED');
});

test('F-24 cập nhật phân loại bằng Owner và C1-A giữ approval SQLite cũ vô hiệu qua bốn route', async (testContext) => {
  const { request, projectIdentifier, dataDirectory } = await createFixtureApplication(testContext);
  const classificationPath = '/api/projects/' + projectIdentifier + '/data-classification';
  assert.equal((await request(classificationPath, { authenticated: false })).status, 401);
  assert.equal((await request(classificationPath)).body.dataClassification, 'STANDARD');
  assert.equal((await request(classificationPath, { method: 'PUT', body: { dataClassification: 'OTHER' } })).status, 400);
  assert.equal((await request(classificationPath, {
    method: 'PUT', body: { dataClassification: 'WORK_CONFIDENTIAL' },
  })).status, 200);
  assert.equal((await request('/api/projects')).body.projects[0].dataClassification, 'WORK_CONFIDENTIAL');
  assert.equal((await request('/api/workspace/switch', {
    method: 'POST', body: { workspaceType: 'PERSONAL' },
  })).status, 403);

  const database = new DatabaseSync(filePath.join(dataDirectory, 'harness_state.db'));
  try {
    database.exec(`INSERT INTO cross_provider_approvals (approval_id, project_id, session_id, from_provider,
        to_provider, role, target_model, target_effort, reason, status, created_at_utc, expires_at_utc,
        from_workspace_type, to_workspace_type, data_classification, capability_summary_json)
      VALUES ('saved-approval', 'project', 'session', 'codex', 'antigravity', 'ORCHESTRATOR',
        'fixture', 'high', 'fixture', 'APPROVED', '2026-12-01', '2030-01-01',
        'BUSINESS', 'PERSONAL', 'STANDARD', '{}');`);
    for (const [method, suffix] of [['GET', ''], ['POST', ''],
      ['POST', '/saved-approval/decide'], ['POST', '/saved-approval/consume']]) {
      const pathname = '/api/approvals/cross-provider' + suffix;
      assert.equal((await request(pathname, { method, authenticated: false })).status, 401);
      const result = await request(pathname, { method });
      assert.equal(result.status, 410);
      assert.equal(result.body.error, 'ERROR_CROSS_PROVIDER_HANDOFF_REMOVED');
    }
    assert.equal(database.prepare('SELECT status FROM cross_provider_approvals').get().status, 'APPROVED');
  } finally {
    database.close();
  }
});

test('Watchdog gộp reset theo hồ sơ, giữ backoff UNKNOWN và bỏ callback đến sau close', async () => {
  let now = fixtureTime;
  const scheduled = new Map();
  const updates = [];
  const probes = [];
  let releaseProbe;
  const watchdog = createAdaptiveUsageWatchdog({
    clock: () => now, randomSource: () => 0.5, checkAtReset: true,
    scheduleTimer(callback, delay) {
      const handle = Symbol();
      scheduled.set(handle, { callback, delay });
      return handle;
    },
    cancelTimer(handle) { scheduled.delete(handle); },
    onSnapshotUpdated(update) { updates.push(update); },
    async probeProfileSnapshot(profileIdentifier) {
      probes.push(profileIdentifier);
      if (profileIdentifier === 'auth') return { probeStatus: 'UNKNOWN', errorCategory: 'AUTH_REQUIRED' };
      if (profileIdentifier === 'suspended') return { probeStatus: 'UNKNOWN', errorCategory: 'POLICY_SUSPENDED' };
      if (profileIdentifier === 'network') return { probeStatus: 'UNKNOWN', errorCategory: 'NETWORK' };
      return new Promise((resolve) => { releaseProbe = resolve; });
    },
  });
  watchdog.trackProfileAt('shared', now + 5_000);
  watchdog.trackProfileAt('shared', now + 5_000);
  assert.equal(scheduled.size, 1);
  const [handle, timer] = [...scheduled][0];
  assert.equal(timer.delay, 5_000);
  scheduled.delete(handle);
  now += timer.delay;
  timer.callback();
  const coalesced = watchdog.triggerManualRefresh('shared', { force: true });
  assert.deepEqual(probes, ['shared']);
  await watchdog.refreshProfile('auth');
  await watchdog.refreshProfile('suspended');
  const network = await watchdog.refreshProfile('network');
  assert.equal(network.schedule.recommendedAction, 'UNKNOWN_HOLD');
  assert.equal(network.schedule.autoEnableCreditsAllowed, false);
  assert.ok(network.schedule.nextCheckAtMilliseconds > now);
  assert.equal(scheduled.size, 1);
  watchdog.trackProfileAt('auth', now);
  watchdog.trackProfileAt('suspended', now);
  assert.equal(scheduled.size, 1);
  watchdog.close();
  assert.equal(scheduled.size, 0);
  releaseProbe({ probeStatus: 'LIVE', ordinaryUsageAllowed: true });
  await coalesced;
  assert.ok(!updates.some((update) => update.profileKey === 'shared'));
});

test('Hai chat WAITING dùng một probe của A trong khi chat B hoàn tất độc lập', async (testContext) => {
  let currentTime = fixtureTime;
  const resetTime = currentTime + 10_000;
  const timers = new Set();
  const probes = [];
  const runs = [];
  const fixture = await createFixtureApplication(testContext, {
    now: () => currentTime,
    schedule(callback, milliseconds) {
      const timer = { callback, deadline: currentTime + milliseconds };
      timers.add(timer);
      return () => timers.delete(timer);
    },
    async probeProfileSnapshot(profile) {
      probes.push(profile.profile_id);
      return createUsageSnapshot(currentTime, 72);
    },
    async chatExecutor(input) {
      runs.push(input.profileId);
      return 'Đã hoàn tất fixture';
    },
  });
  const { dataDirectory, projectIdentifier, request } = fixture;
  for (const identifier of ['profile-alpha', 'profile-beta']) {
    const response = await request('/api/account-profiles', { method: 'POST', body: {
      ['profileId']: identifier, provider: 'codex', workspaceType: 'BUSINESS',
      ['projectId']: projectIdentifier, ['autoCreateAuthDir']: true,
    } });
    assert.equal(response.status, 201, JSON.stringify(response));
  }

  const database = new DatabaseSync(filePath.join(dataDirectory, 'harness_state.db'));
  try {
    const empty = createUsageSnapshot(currentTime, 0, resetTime);
    database.prepare(`INSERT INTO usage_probe_snapshots (profile_id, probe_status, observed_at_utc, valid_until_utc, payload_json)
      VALUES ('profile-alpha', 'LIVE', ?, ?, ?)`).run(empty.observedAtUtc, empty.validUntilUtc, JSON.stringify(empty));
    /** Tạo một chat plan-only ở hồ sơ chỉ định. */
    const send = (requestIdentifier, profileIdentifier) => request('/api/chat/stream', { method: 'POST', body: {
      ['projectId']: projectIdentifier, ['requestId']: requestIdentifier,
      ['profileId']: profileIdentifier, model: 'gpt-6.2-sol', mode: 'plan_only', effort: 'high', fast: false,
      text: 'Kiểm chờ hạn mức trên hồ sơ ' + profileIdentifier,
    } });
    for (const identifier of ['waiting-alpha-first', 'waiting-alpha-second']) {
      const pending = await send(identifier, 'profile-alpha');
      assert.equal(pending.status, 202, JSON.stringify(pending));
      assert.equal(pending.body.state, 'WAITING_USAGE');
    }
    assert.equal(timers.size, 1);
    assert.equal([...timers][0].deadline, resetTime);
    assert.equal((await send('independent-beta', 'profile-beta')).status, 202);
    await waitForCompletedRuns(database, 1);
    assert.deepEqual(runs, ['profile-beta']);
    currentTime = resetTime;
    const [timer] = timers;
    timers.delete(timer);
    timer.callback();
    await waitForCompletedRuns(database, 3);
    assert.deepEqual(probes, ['profile-alpha']);
    assert.deepEqual(runs, ['profile-beta', 'profile-alpha', 'profile-alpha']);
  } finally {
    database.close();
  }
});

test('Watchdog nạp lại MID_RUN_PAUSED sau restart bằng đúng thread Codex và nhận checkpoint một lần', {
  skip: process.platform !== 'win32',
}, async (testContext) => {
  let currentTime = fixtureTime;
  const refillTime = currentTime + 10_000;
  const timers = new Set();
  const launched = [];
  const probes = [];
  const threadIdentifier = randomUUID();
  const authenticationDirectories = [];
  const settings = {
    now: () => currentTime,
    policyPath: fileURLToPath(new URL('../../../.agents/config/model-policy.json', import.meta.url)),
    inspectProcess: () => ({ status: 'ALIVE', startTimeMs: 91230 }),
    executables: { codex: process.execPath },
    windowsM4GuardPath: process.execPath,
    workspaceAllowlist: { mode: 'SCOPED_PROJECT_ROOT', allowlist: [] },
    schedule(callback, milliseconds) {
      const timer = { callback, deadline: currentTime + milliseconds };
      timers.add(timer);
      return () => timers.delete(timer);
    },
    async probeProfileSnapshot(profile) {
      probes.push(profile.profile_id);
      return createUsageSnapshot(currentTime, 77);
    },
    async windowsChatProcessRunner(launch) {
      launched.push(launch.commandArguments);
      if (launched.length === 1) {
        launch.onProviderEvent?.({ type: 'thread.started', thread_id: threadIdentifier });
        launch.onStandardOutput('Đã lưu checkpoint');
        return { exitCode: 1, processExited: true, outputDrained: true, stopConfirmed: false, quotaFailure: 'PROVIDER_QUOTA' };
      }
      launch.onStandardOutput('Đã tiếp tục');
      return { exitCode: 0, processExited: true, outputDrained: true, stopConfirmed: false, quotaFailure: null };
    },
  };
  const fixture = await createFixtureApplication(testContext, settings);
  const { application, dataDirectory, projectDirectory, projectIdentifier, request, fixturePasscode } = fixture;
  authenticationDirectories.push(filePath.join(dataDirectory, 'profiles'));
  const registration = await request('/api/account-profiles', { method: 'POST', body: {
    ['profileId']: 'resume-profile', ['projectId']: projectIdentifier,
    provider: 'codex', workspaceType: 'BUSINESS', ['autoCreateAuthDir']: true,
  } });
  assert.equal(registration.status, 201, JSON.stringify(registration));
  const created = await request('/api/tasks', { method: 'POST', body: {
    projectPath: projectDirectory, clientRequestId: randomUUID(),
    title: 'Lượt có checkpoint', prompt: 'Kiểm tra khôi phục', taskType: 'UI_ONLY',
  } });
  assert.equal(created.status, 201, JSON.stringify(created));
  const taskIdentifier = created.body.task.taskId;
  const grant = await request('/api/orchestration/grants', { method: 'POST', body: {
    taskId: taskIdentifier, ownerApprovalOlId: 'OL-stage32-fixture',
    slots: [{ role: 'EXECUTOR', provider: 'codex', model: 'gpt-6.2-sol', effort: 'high', workerCount: 1 }],
  } });
  assert.equal(grant.status, 200, JSON.stringify(grant));

  let database = new DatabaseSync(filePath.join(dataDirectory, 'harness_state.db'));
  let reopened;
  try {
    database.prepare("UPDATE account_profiles SET compliance_status = 'UNRECOGNIZED' WHERE profile_id = 'resume-profile'").run();
    const blockedChat = await request('/api/chat/stream', { method: 'POST', body: {
      ['projectId']: projectIdentifier, taskId: taskIdentifier, ['requestId']: 'unknown-compliance-chat',
      ['profileId']: 'resume-profile', mode: 'plan_only', model: 'gpt-6.2-sol', effort: 'high', fast: false,
      text: 'Trạng thái tuân thủ cũ không hợp lệ',
    } });
    assert.equal(blockedChat.status, 403);
    assert.equal(blockedChat.body.error, 'ERROR_COMPLIANCE_PROHIBITED');
    const blockedWorker = await request('/api/workers/dispatch', { method: 'POST', body: {
      orchestratorGeneration: 0, ['requestId']: 'unknown-compliance-worker', taskId: taskIdentifier,
      laneId: 'blocked-worker', grantId: grant.body.grant.grantId, ['profileId']: 'resume-profile',
      role: 'EXECUTOR', model: 'gpt-6.2-sol', effort: 'high',
    } });
    assert.equal(blockedWorker.status, 403);
    assert.equal(blockedWorker.body.error, 'ERROR_COMPLIANCE_PROHIBITED');
    database.prepare("UPDATE account_profiles SET compliance_status = 'ALLOWED' WHERE profile_id = 'resume-profile'").run();
    database.prepare(`INSERT INTO lanes (lane_id, task_id, role, model, effort, worker_count, author_lineage_json,
      candidate_revision, diff_summary, status, updated_at, dispatched_generation, project_context_json)
      VALUES ('resume-lane', ?, 'EXECUTOR', 'gpt-6.2-sol', 'high', 1, '[]', '', '', 'OPEN', ?, 0, ?)`)
      .run(taskIdentifier, new Date(currentTime).toISOString(), JSON.stringify({ projectPath: projectDirectory }));
    const snapshot = createUsageSnapshot(currentTime, 64, refillTime);
    database.prepare(`INSERT INTO usage_probe_snapshots
      (profile_id, probe_status, observed_at_utc, valid_until_utc, payload_json)
      VALUES ('resume-profile', 'LIVE', ?, ?, ?)`).run(snapshot.observedAtUtc, snapshot.validUntilUtc, JSON.stringify(snapshot));
    const orchestrator = await request('/api/orchestration/start', { method: 'POST', body: {
      ['projectId']: projectIdentifier, ['profileId']: 'resume-profile', orchestratorGeneration: 0,
    } });
    assert.equal(orchestrator.status, 200, JSON.stringify(orchestrator));
    const started = await request('/api/chat/stream', { method: 'POST', body: {
      ['projectId']: projectIdentifier, taskId: taskIdentifier, laneId: 'resume-lane',
      ['requestId']: 'mid-run-fixture', ['profileId']: 'resume-profile',
      mode: 'workspace_write', model: 'gpt-6.2-sol', effort: 'high', fast: false, text: 'Tạo checkpoint giữa lượt',
    } });
    assert.equal(started.status, 202, JSON.stringify(started));
    const sourceIdentifier = started.body.runId;
    const readWait = () => database.prepare('SELECT * FROM chat_usage_waits WHERE run_id = ?').get(sourceIdentifier);
    for (let attempt = 0; attempt < 35 && readWait()?.state !== 'MID_RUN_PAUSED'; attempt += 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    assert.equal(readWait()?.state, 'MID_RUN_PAUSED');
    assert.equal(JSON.parse(readWait().chat_input_json).providerCheckpoint.threadId, threadIdentifier);
    const ownerSession = database.prepare("SELECT session_id FROM sessions WHERE role = 'OWNER'").get();
    const hibernated = await application.engine.orchestrationSignals.handleQuota429({
      ['sessionId']: ownerSession.session_id, ['profileId']: 'resume-profile', orchestratorGeneration: 0,
    });
    assert.equal(hibernated.supervisorState, 'HIBERNATED_WAITING_RESET');
    database.close();
    database = null;
    await application.close();
    assert.equal(timers.size, 0);

    reopened = createHarnessServer({ repoRoot: projectDirectory, ['dataDir']: dataDirectory,
      expectedPassword: fixturePasscode, m32: { ...settings, authRoots: authenticationDirectories } });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(timers.size, 1);
    const [timer] = timers;
    assert.equal(timer.deadline, refillTime);
    currentTime = refillTime;
    timers.delete(timer);
    timer.callback();

    database = new DatabaseSync(filePath.join(dataDirectory, 'harness_state.db'));
    await waitForCompletedRuns(database, 1);
    assert.equal(launched.length, 2);
    assert.deepEqual(launched[1].slice(-3), ['resume', threadIdentifier, '-']);
    assert.equal(database.prepare("SELECT orchestrator_generation FROM sessions WHERE role = 'OWNER'").get().orchestrator_generation, 2);
    assert.equal(readWait().state, 'DISPATCHED');
    assert.ok(readWait().claim_id);
    timer.callback();
    assert.deepEqual(probes, ['resume-profile']);
    assert.equal(database.prepare('SELECT COUNT(*) AS count FROM chat_runs').get().count, 2);
  } finally {
    database?.close();
    await reopened?.close();
  }
});

test('Watchdog tiếp tục lượt chỉ đọc bằng ngữ cảnh đã lưu khi CLI không cấp thread', {
  skip: process.platform !== 'win32',
}, async (testContext) => {
  let currentTime = fixtureTime;
  const resetTime = currentTime + 10_000;
  const timers = new Set();
  const launches = [];
  const fixture = await createFixtureApplication(testContext, {
    now: () => currentTime, executables: { codex: process.execPath }, windowsM4GuardPath: process.execPath,
    schedule(callback, milliseconds) {
      const timer = { callback, milliseconds };
      timers.add(timer);
      return () => timers.delete(timer);
    },
    async probeProfileSnapshot() { return createUsageSnapshot(currentTime, 75); },
    async windowsChatProcessRunner(launch) {
      launches.push(Buffer.from(launch.standardInput).toString('utf8'));
      const exhausted = launches.length === 1;
      launch.onStandardOutput(exhausted ? 'Đoạn trả lời đã lưu' : 'Đã hoàn tất');
      return { exitCode: exhausted ? 1 : 0, processExited: true, outputDrained: true, stopConfirmed: false,
        quotaFailure: exhausted ? 'PROVIDER_QUOTA' : null };
    },
  });
  const { request, dataDirectory, projectIdentifier } = fixture;
  assert.equal((await request('/api/account-profiles', { method: 'POST', body: {
    ['profileId']: 'read-only-fixture', ['projectId']: projectIdentifier, provider: 'codex',
    workspaceType: 'BUSINESS', ['autoCreateAuthDir']: true,
  } })).status, 201);
  const database = new DatabaseSync(filePath.join(dataDirectory, 'harness_state.db'));
  try {
    const snapshot = createUsageSnapshot(currentTime, 65, resetTime);
    database.prepare(`INSERT INTO usage_probe_snapshots
      (profile_id, probe_status, observed_at_utc, valid_until_utc, payload_json)
      VALUES ('read-only-fixture', 'LIVE', ?, ?, ?)`).run(snapshot.observedAtUtc, snapshot.validUntilUtc, JSON.stringify(snapshot));
    const started = await request('/api/chat/stream', { method: 'POST', body: {
      ['projectId']: projectIdentifier, ['profileId']: 'read-only-fixture', ['requestId']: 'read-only-fixture-turn',
      mode: 'plan_only', model: 'gpt-6.2-sol', effort: 'high', fast: false, text: 'Yêu cầu fixture đầu tiên',
    } });
    assert.equal(started.status, 202);
    const readWait = database.prepare('SELECT state FROM chat_usage_waits WHERE run_id = ?');
    for (let attempt = 0; attempt < 35 && readWait.get(started.body.runId)?.state !== 'MID_RUN_PAUSED'; attempt += 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    assert.equal(readWait.get(started.body.runId)?.state, 'MID_RUN_PAUSED');
    const [timer] = timers;
    assert.equal(timer.milliseconds, 10_000);
    currentTime = resetTime;
    timers.delete(timer);
    timer.callback();
    await waitForCompletedRuns(database, 1);
    assert.equal(launches.length, 2);
    assert.match(launches[1], /Yêu cầu fixture đầu tiên/u);
    assert.match(launches[1], /Đoạn trả lời đã lưu/u);
    assert.equal(readWait.get(started.body.runId).state, 'DISPATCHED');
  } finally {
    database.close();
  }
});

/** Tạo snapshot hai cửa sổ đã xác minh cho đồng hồ fixture. */
function createUsageSnapshot(currentTime, remainingPercentage, resetTime = currentTime + 120_000) {
  const resetAtUtc = new Date(resetTime).toISOString();
  return {
    provider: 'codex', probeStatus: 'LIVE', workspaceType: 'BUSINESS', planType: 'PRO',
    observedAtUtc: new Date(currentTime).toISOString(), validUntilUtc: new Date(currentTime + 60_000).toISOString(),
    ordinaryUsageAllowed: remainingPercentage > 0,
    windows: { '5h': { remainingPct: remainingPercentage, resetAtUtc }, '7d': { remainingPct: remainingPercentage, resetAtUtc } },
  };
}

/** Chờ xử lý microtask SQLite trong fixture, giới hạn số lần đọc. */
async function waitForCompletedRuns(database, expectedCount) {
  const readCount = database.prepare("SELECT COUNT(*) AS count FROM chat_runs WHERE status = 'COMPLETED'");
  for (let attempt = 0; attempt < 35; attempt += 1) {
    if (readCount.get().count === expectedCount) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(readCount.get().count, expectedCount, JSON.stringify({
    runs: database.prepare('SELECT status FROM chat_runs').all(),
    audit: database.prepare("SELECT outcome FROM audit_events WHERE action = 'CHAT_QUOTA_RESUME_BLOCKED'").all(),
  }));
}

/** Mở backend với dữ liệu riêng và cho phép mở lại trên cùng SQLite để kiểm tra trạng thái đã lưu. */
async function withRotationApplication(settings, verify) {
  const fixtureDirectory = fileSystem.mkdtempSync(filePath.join(operatingSystem.tmpdir(), 'harness-rotation-'));
  const projectDirectory = filePath.join(fixtureDirectory, 'project');
  const dataDirectory = filePath.join(fixtureDirectory, 'data');
  const profilesDirectory = filePath.join(dataDirectory, 'profiles');
  let application;
  try {
    fileSystem.mkdirSync(projectDirectory);
    fileSystem.mkdirSync(profilesDirectory, { recursive: true });
    const projectIdentifier = hashProjectRoot(fileSystem.realpathSync.native(projectDirectory));
    const fixturePasscode = randomUUID();
    /** Đóng phiên trước khi mở lại dữ liệu cũ và đăng nhập Owner mới. */
    async function openApplication() {
      if (application) await application.close();
      application = createHarnessServer({
        repoRoot: projectDirectory,
        ['dataDir']: dataDirectory,
        expectedPassword: fixturePasscode,
        m32: {
          policyPath: fileURLToPath(new URL('../../../.agents/config/model-policy.json', import.meta.url)),
          authRoots: [profilesDirectory],
          now: () => fixtureTime,
          inspectProcess: () => ({ status: 'ALIVE', startTimeMs: 91230 }),
          ...settings,
        },
      });
      const { engine } = application;
      const login = engine.login({ username: 'owner', password: fixturePasscode });
      assert.equal(login.ok, true);
      return {
        application,
        /** Gọi operation Lane 1 qua đường xác thực Owner của backend. */
        request(operation, input = {}) { return engine.orchestrationRequest(operation, login.token, input); },
        /** Đọc trạng thái lượt chat như khi Owner mở lại hội thoại. */
        readChatHistory(taskIdentifier) {
          return engine.getChatHistory(login.token, { ['projectId']: projectIdentifier, ['taskId']: taskIdentifier });
        },
        /** Gửi lượt chỉ đọc và để runner tự quyết định chạy ngay hay chờ quota. */
        sendChat(profileIdentifier, requestIdentifier, model = 'gpt-6.2-sol') {
          return engine.sendChatMessage(login.token, {
            ['projectId']: projectIdentifier, ['profileId']: profileIdentifier, ['requestId']: requestIdentifier,
            mode: 'plan_only', model, effort: 'high', fast: false, text: 'Kiểm định tuyến theo hạn mức',
          });
        },
        /** Đổi phân loại bằng cùng thao tác Owner dùng qua HTTP. */
        classifyProject(dataClassification) {
          return engine.setProjectDataClassification(login.token, projectIdentifier, { dataClassification });
        },
      };
    }
    await verify({ openApplication, dataDirectory, projectIdentifier });
  } finally {
    try {
      if (application) await application.close();
    } finally {
      fileSystem.rmSync(fixtureDirectory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }
}

/** Đăng ký một hồ sơ Codex qua backend, với thư mục auth riêng trong fixture. */
async function registerRotationCodex(request, profileIdentifier, priority, workspaceType = 'BUSINESS') {
  const result = await request('registerProfile', {
    ['profileId']: profileIdentifier, provider: 'codex', ['autoCreateAuthDir']: true, workspaceType, priority,
  });
  assert.equal(result.status, 201, JSON.stringify(result));
}

/** Giả lập kết quả liệt kê và xác minh danh tính cho ba distro mà các ca Antigravity dùng. */
function createRotationAntigravitySettings(transportFixture) {
  const accountDigests = new Map([['Work-Alpha', 'a'], ['Work-Beta', 'b'], ['Work-Gamma', 'c']]);
  return {
    /** Trả dữ liệu tại ranh giới gọi lệnh để thao tác gắn hồ sơ đi qua kiểm tra thật của backend. */
    async executeAntigravityWindowsSubsystemCommand(executable, argumentsList) {
      if (argumentsList[0] === '--list') return { stdout: Buffer.from(distributionListing, 'utf16le') };
      const digestLetter = accountDigests.get(argumentsList[1]);
      assert.ok(digestLetter, JSON.stringify(argumentsList));
      return { stdout: Buffer.from(JSON.stringify({ identity_digest: digestLetter.repeat(64) })) };
    },
    /** Cấp phép đo và danh mục do ca kiểm điều khiển cho đúng binding đã xác minh. */
    antigravityWindowsSubsystemChatFixture() { return transportFixture; },
  };
}

/** Gắn một distro bằng dữ liệu xác minh của fixture và lấy hồ sơ vừa đăng ký. */
async function bindRotationAntigravity(request, distributionName) {
  const result = await request('bindAntigravityWindowsSubsystem', { distributionName, linuxUser: 'owner' });
  assert.equal(result.status, 201, JSON.stringify(result));
  return result.profile;
}

/** So thứ tự và số hạng thực tế của một hãng với danh sách hồ sơ dự kiến. */
function assertProviderPriority(profiles, provider, orderedIdentifiers) {
  const actual = profiles.filter((profile) => profile.provider === provider)
    .sort((first, second) => first.providerPriorityRank - second.providerPriorityRank)
    .map((profile) => [profile.profileId, profile.providerPriorityRank]);
  assert.deepEqual(actual, orderedIdentifiers.map((identifier, position) => [identifier, position + 1]));
}

test('Lane 1 E-06 đổi hạng riêng từng hãng, giữ qua restart và nhận cách gọi reorder cũ', async () => {
  const settings = createRotationAntigravitySettings({
    /** Danh mục tối thiểu cho ba hồ sơ trong ca đổi hạng. */
    async listModels() { return { value: Buffer.from('gemini-4-neon\tGemini 4 Neon\n') }; },
  });
  settings.probeProfileSnapshot = async () => ({
    ...createUsageSnapshot(fixtureTime, 80), provider: 'antigravity', workspaceType: 'PERSONAL',
  });
  await withRotationApplication(settings, async ({ openApplication }) => {
    const { request } = await openApplication();
    const codexOrder = ['codex-first', 'codex-second'];
    await registerRotationCodex(request, codexOrder[0], 20);
    await registerRotationCodex(request, codexOrder[1], 10);
    const antigravityProfiles = [];
    // Gắn lần lượt để mọi hồ sơ có danh tính và thư mục vật lý riêng.
    for (const distributionName of ['Work-Alpha', 'Work-Beta', 'Work-Gamma']) {
      antigravityProfiles.push(await bindRotationAntigravity(request, distributionName));
    }
    const initial = await request('profiles');
    const antigravityOrder = initial.profiles.filter((profile) => profile.provider === 'antigravity')
      .sort((first, second) => first.providerPriorityRank - second.providerPriorityRank)
      .map((profile) => profile.profileId);
    assert.deepEqual(new Set(antigravityOrder), new Set(antigravityProfiles.map((profile) => profile.profileId)));
    assertProviderPriority(initial.profiles, 'codex', codexOrder);
    assertProviderPriority(initial.profiles, 'antigravity', antigravityOrder);

    const reordered = [antigravityOrder[1], antigravityOrder[0], antigravityOrder[2]];
    const result = await request('reorderProfiles', { provider: 'antigravity', orderedProfileIds: reordered });
    assert.equal(result.ok, true);
    assertProviderPriority(result.profiles, 'codex', codexOrder);
    assertProviderPriority(result.profiles, 'antigravity', reordered);

    const reopened = await openApplication();
    const persisted = await reopened.request('profiles');
    assertProviderPriority(persisted.profiles, 'codex', codexOrder);
    assertProviderPriority(persisted.profiles, 'antigravity', reordered);

    // Caller cũ có thể gửi xen kẽ hai hãng. Mỗi hãng giữ thứ tự tương đối của chính nó.
    const legacy = await reopened.request('reorderProfiles', {
      orderedProfileIds: [codexOrder[1], antigravityOrder[2], codexOrder[0], antigravityOrder[0], antigravityOrder[1]],
    });
    assert.equal(legacy.ok, true);
    assertProviderPriority(legacy.profiles, 'codex', [codexOrder[1], codexOrder[0]]);
    assertProviderPriority(legacy.profiles, 'antigravity', [antigravityOrder[2], antigravityOrder[0], antigravityOrder[1]]);
  });
});

test('Lane 1 E-01 công tắc mặc định tắt, giữ khi khởi động lại và có hiệu lực ngay khi tắt', async () => {
  await withRotationApplication({}, async ({ openApplication, dataDirectory }) => {
    const { request } = await openApplication();
    const policyPath = filePath.join(dataDirectory, 'owner-rotation-policy.json');
    assert.equal(fileSystem.existsSync(policyPath), false);
    assert.equal((await request('getRotationPolicy')).policy.sameProviderPaidAutoRotationEnabled, false);
    fileSystem.writeFileSync(policyPath, '{"schemaVersion":', 'utf8');
    assert.equal((await request('getRotationPolicy')).policy.sameProviderPaidAutoRotationEnabled, false);

    const enabled = await request('updateRotationPolicy', { sameProviderPaidAutoRotationEnabled: true });
    assert.equal(enabled.policy.sameProviderPaidAutoRotationEnabled, true);
    assert.equal(enabled.policy.thresholdPercent, 10);
    assert.equal(enabled.policy.jitterMinSeconds, 20);
    assert.equal(enabled.policy.jitterMaxSeconds, 45);
    assert.deepEqual(JSON.parse(fileSystem.readFileSync(policyPath, 'utf8')), enabled.policy);
    const reopened = await openApplication();
    assert.deepEqual((await reopened.request('getRotationPolicy')).policy, enabled.policy);
    await reopened.request('updateRotationPolicy', { sameProviderPaidAutoRotationEnabled: false });
    assert.equal((await reopened.request('getRotationPolicy')).policy.sameProviderPaidAutoRotationEnabled, false);
    assert.equal(JSON.parse(fileSystem.readFileSync(policyPath, 'utf8')).sameProviderPaidAutoRotationEnabled, false);
  });
});

const ROTATION_JITTER_MILLISECONDS = 20_000;
const SOURCE_ROTATION_PROFILE = 'rotation-source';
const TARGET_ROTATION_PROFILE = 'rotation-target';

/** Giữ timer của Harness trong bộ nhớ để ca kiểm tự quyết định thời điểm gọi từng callback. */
function createRotationClock() {
  let currentTime = fixtureTime;
  const timers = new Set();
  return {
    /** Đọc thời điểm mô phỏng hiện tại. */
    now() { return currentTime; },
    /** Lưu callback cùng hạn và cấp hàm hủy cho watchdog hoặc runtime. */
    schedule(callback, milliseconds) {
      const timer = { callback, deadline: currentTime + milliseconds };
      timers.add(timer);
      return () => timers.delete(timer);
    },
    /** Liệt kê các deadline để kiểm riêng lịch jitter và lịch reset quota. */
    deadlines() { return [...timers].map((timer) => timer.deadline).sort((first, second) => first - second); },
    /** Kích hoạt lịch đã đăng ký ở đúng deadline, không chờ thời gian thực. */
    fireAt(deadline) {
      const timer = [...timers].find((item) => item.deadline === deadline);
      assert.ok(timer, 'Thiếu lịch hẹn tại ' + new Date(deadline).toISOString());
      currentTime = deadline;
      timers.delete(timer);
      timer.callback();
    },
  };
}

/** Cấp hai hồ sơ Codex và giữ lại mọi lần probe hoặc dispatch của runtime. */
async function withCodexRotation(verify, { jitterMilliseconds = ROTATION_JITTER_MILLISECONDS,
  readTargetPercentage = () => 75, reportSourceQuotaError = false, targetWorkspaceType = 'PERSONAL' } = {}) {
  const clock = createRotationClock();
  const launches = [];
  const probes = [];
  await withRotationApplication({
    now: clock.now, schedule: clock.schedule, rotationJitterMs: jitterMilliseconds,
    /** Trả giá trị lúc đo và phát tín hiệu 429 qua callback của backend khi ca kiểm yêu cầu. */
    async probeProfileSnapshot(profile, { onQuota429 }) {
      probes.push(profile.profile_id);
      const isSource = profile.profile_id === SOURCE_ROTATION_PROFILE;
      if (isSource && reportSourceQuotaError) {
        onQuota429('rotation-source-quota-error');
        return { ...createUsageSnapshot(clock.now(), 0), probeStatus: 'UNKNOWN', planType: null, windows: {} };
      }
      return { ...createUsageSnapshot(clock.now(), isSource ? 10 : readTargetPercentage()), workspaceType: profile.workspace_type };
    },
    /** Ghi hồ sơ mà runner thực sự giao lượt cho trước khi trả lời fixture. */
    async chatExecutor(input) {
      launches.push(input.profileId);
      return 'Đã hoàn tất kiểm thử xoay tài khoản';
    },
  }, async ({ openApplication, dataDirectory, projectIdentifier }) => {
    const backend = await openApplication();
    await registerRotationCodex(backend.request, SOURCE_ROTATION_PROFILE, 20);
    await registerRotationCodex(backend.request, TARGET_ROTATION_PROFILE, 10, targetWorkspaceType);
    const policy = await backend.request('updateRotationPolicy', { sameProviderPaidAutoRotationEnabled: true });
    assert.equal(policy.policy.sameProviderPaidAutoRotationEnabled, true);
    const database = new DatabaseSync(filePath.join(dataDirectory, 'harness_state.db'));
    try {
      await verify({ ...backend, clock, launches, probes, database, projectIdentifier });
    } finally {
      database.close();
    }
  });
}

/** Lưu số đo LIVE với mốc reset riêng, để lịch watchdog bắt đầu từ chính lựa chọn của runtime. */
function storeRotationUsage(database, profileIdentifier, snapshot) {
  database.prepare(`INSERT INTO usage_probe_snapshots (profile_id, probe_status, observed_at_utc, valid_until_utc, payload_json)
    VALUES (?, 'LIVE', ?, ?, ?)`).run(profileIdentifier, snapshot.observedAtUtc, snapshot.validUntilUtc, JSON.stringify(snapshot));
}

/** Đọc lượt chờ, hồ sơ mà backend đã lưu và mã ứng viên theo dõi cho đúng lượt chat. */
function readRotationWait(database, runIdentifier) {
  const saved = database.prepare(`SELECT wait.state, wait.next_check_at_utc, wait.profile_candidates_json,
    run.status, run.profile_reference FROM chat_usage_waits AS wait
    JOIN chat_runs AS run ON run.run_id = wait.run_id WHERE wait.run_id = ?`).get(runIdentifier);
  return { ...saved, candidateIdentifiers: JSON.parse(saved.profile_candidates_json).map((candidate) => candidate.profileId) };
}

/** Ghi danh mục v2 theo danh tính thật của hàng SQLite hoặc binding WSL2 đã đăng ký trong fixture. */
function storeRotationCapabilities(database, profileIdentifier, model, bindings = []) {
  const profile = database.prepare('SELECT * FROM account_profiles WHERE profile_id = ?').get(profileIdentifier);
  const binding = bindings.find((entry) => entry.profileDirectory === fileSystem.realpathSync.native(profile.auth_dir));
  if (profile.provider === 'antigravity') assert.ok(binding, profileIdentifier);
  const identityRevision = binding ? computeAntigravityIdentityRevision(binding) : createHash('sha256').update([
    profile.provider, 'official_cli', profile.physical_dir_key, profile.workspace_id ?? '', profile.canonical_user_id ?? '',
  ].join('\0')).digest('hex');
  const capabilities = buildCapabilitySnapshotV2({ ['profileId']: profileIdentifier, provider: profile.provider,
    ...(binding ? { transportKind: 'wsl_isolated' } : {}), identityRevision, observedAtMilliseconds: fixtureTime,
    catalogModels: [{ modelId: model, label: binding ? 'Gemini 4 Neon' : model, supportedEfforts: ['high'] }],
    entitlement: { status: 'VERIFIED', verifiedModelIdentifiers: [model],
      entitlementObservedAtUtc: new Date(fixtureTime).toISOString(),
      validUntilUtc: new Date(fixtureTime + 60_000).toISOString() } });
  assert.equal(capabilities.catalog.completeness, 'COMPLETE');
  database.prepare("UPDATE account_profiles SET capabilities_json = ?, auth_state = 'AUTHENTICATED' WHERE profile_id = ?")
    .run(JSON.stringify(capabilities), profileIdentifier);
}

test('Lane 1 R2 F-01 429 ghi UNKNOWN và Watchdog vẫn theo dõi cả hai hồ sơ trả phí', async () => {
  await withCodexRotation(async ({ request, sendChat, clock, probes, database, projectIdentifier }) => {
    const sourceReset = fixtureTime + 40_000;
    storeRotationUsage(database, SOURCE_ROTATION_PROFILE, createUsageSnapshot(fixtureTime, 80, sourceReset));
    assert.equal((await sendChat(SOURCE_ROTATION_PROFILE, 'rotation-before-quota-error')).status, 202);
    await waitForCompletedRuns(database, 1);
    const started = await request('start', {
      ['projectId']: projectIdentifier, ['profileId']: SOURCE_ROTATION_PROFILE, orchestratorGeneration: 0,
    });
    assert.equal(started.supervisorState, 'ACTIVE');
    storeRotationUsage(database, SOURCE_ROTATION_PROFILE, createUsageSnapshot(fixtureTime, 10, sourceReset));
    storeRotationUsage(database, TARGET_ROTATION_PROFILE, {
      ...createUsageSnapshot(fixtureTime, 80), workspaceType: 'PERSONAL',
    });
    database.prepare('UPDATE account_profiles SET plan_type = NULL WHERE profile_id = ?').run(SOURCE_ROTATION_PROFILE);
    assert.equal((await request('profileUsage', { ['profileId']: SOURCE_ROTATION_PROFILE })).probeStatus, 'UNKNOWN');
    const latestSource = database.prepare('SELECT probe_status FROM usage_probe_snapshots WHERE profile_id = ? ORDER BY snapshot_id DESC')
      .get(SOURCE_ROTATION_PROFILE);
    assert.equal(latestSource.probe_status, 'UNKNOWN');
    const checkpoint = database.prepare('SELECT payload_json FROM orchestrator_checkpoints').get();
    assert.equal(JSON.parse(checkpoint.payload_json).policyBlockedReason, undefined);
    const deadline = fixtureTime + ROTATION_JITTER_MILLISECONDS;
    assert.deepEqual(clock.deadlines(), [deadline, sourceReset]);
    clock.fireAt(deadline);
    await new Promise((resolve) => setImmediate(resolve));
    const resumed = await request('orchestrationStatus', { ['projectId']: projectIdentifier });
    assert.equal(resumed.activeProfileId, TARGET_ROTATION_PROFILE);
    assert.deepEqual(probes, [SOURCE_ROTATION_PROFILE, TARGET_ROTATION_PROFILE]);
    assert.ok(clock.deadlines().includes(sourceReset));
  }, { reportSourceQuotaError: true });
});

test('Lane 1 R2 F-03 runner xoay Codex và Antigravity WSL2 có danh mục v2 COMPLETE', async () => {
  // Mỗi hãng có hai hồ sơ riêng. Dùng đúng model của hãng ở cả tiền kiểm lẫn lúc dispatch.
  for (const [provider, model] of [['codex', 'gpt-6.2-sol'], ['antigravity', 'gemini-4-neon']]) {
    const clock = createRotationClock();
    const launches = [];
    /** Antigravity xác minh model từ nhóm usage, cùng cấu trúc được parser nhận khi đo thật. */
    function createUsageForProvider(remainingPercentage, workspaceType) {
      const usage = { ...createUsageSnapshot(clock.now(), remainingPercentage), provider, workspaceType };
      usage.buckets = Object.values(usage.windows);
      if (provider === 'antigravity') {
        usage.entitlementGroups = extractAntigravityUsageEntitlementGroups({
          command: { data: { groups: [{ description: 'Models: Gemini 4 Neon', buckets: usage.buckets }] } },
        });
        assert.equal(usage.entitlementGroups.status, 'VERIFIED');
      }
      return usage;
    }
    await withRotationApplication({
      ...createRotationAntigravitySettings({}), now: clock.now, schedule: clock.schedule,
      rotationJitterMs: ROTATION_JITTER_MILLISECONDS,
      /** Trả số đo của hồ sơ đích khi timer yêu cầu đo lại. */
      async probeProfileSnapshot(profile) {
        return createUsageForProvider(80, profile.workspace_type);
      },
      /** Ghi hồ sơ và model mà runner thực sự chuyển sang bước thực thi. */
      async chatExecutor(input) { launches.push([input.profileId, input.model]); return 'Đã chọn đúng hồ sơ'; },
    }, async ({ openApplication, dataDirectory }) => {
      const { request, sendChat } = await openApplication();
      let sourceIdentifier = SOURCE_ROTATION_PROFILE;
      let targetIdentifier = TARGET_ROTATION_PROFILE;
      let bindings = [];
      if (provider === 'codex') {
        await registerRotationCodex(request, sourceIdentifier, 20, 'PERSONAL');
        await registerRotationCodex(request, targetIdentifier, 10, 'PERSONAL');
      } else {
        sourceIdentifier = (await bindRotationAntigravity(request, 'Work-Alpha')).profileId;
        targetIdentifier = (await bindRotationAntigravity(request, 'Work-Beta')).profileId;
        bindings = readAntigravityWindowsSubsystemProfileFile(dataDirectory);
      }
      await request('updateRotationPolicy', { sameProviderPaidAutoRotationEnabled: true });
      const database = new DatabaseSync(filePath.join(dataDirectory, 'harness_state.db'));
      try {
        // Nhóm usage của Antigravity còn hiệu lực lúc xếp hàng và hết hạn trong lúc chờ jitter.
        for (const [identifier, percentage] of [[sourceIdentifier, 10], [targetIdentifier, 80]]) {
          storeRotationCapabilities(database, identifier, model, bindings);
          const usage = createUsageForProvider(percentage, 'PERSONAL');
          if (provider === 'antigravity' && identifier === targetIdentifier) {
            usage.observedAtUtc = new Date(fixtureTime - 50_000).toISOString();
            usage.validUntilUtc = new Date(fixtureTime + 10_000).toISOString();
          }
          storeRotationUsage(database, identifier, usage);
        }
        await request('updateRotationPolicy', { sameProviderPaidAutoRotationEnabled: false });
        await assert.rejects(() => sendChat(sourceIdentifier, 'rotation-complete-catalog-quota-blocked', model),
          { code: 'QUOTA_THRESHOLD_BLOCKED' });
        await request('updateRotationPolicy', { sameProviderPaidAutoRotationEnabled: true });
        const started = await sendChat(sourceIdentifier, 'rotation-complete-catalog', model);
        assert.equal(started.state, 'WAITING_USAGE', JSON.stringify(started));
        assert.deepEqual(launches, []);
        clock.fireAt(fixtureTime + ROTATION_JITTER_MILLISECONDS);
        await waitForCompletedRuns(database, 1);
        assert.deepEqual(launches, [[targetIdentifier, model]]);
        assert.equal(readRotationWait(database, started.runId).profile_reference, targetIdentifier);
      } finally {
        database.close();
      }
    });
  }
});

test('OL-2026-12-05-A03 · interactive chat quota 11%..23% dead-zone regression', async () => {
  const clock = createRotationClock();
  const launches = [];
  const model = 'gpt-6.2-sol';
  const policy = loadModelPolicy({ policyPath: fileURLToPath(new URL('../../../.agents/config/model-policy.json', import.meta.url)) });

  /** Đặt hai cửa sổ Codex Business trong cả dạng hiển thị và danh sách dùng tính trạng thái hồ sơ. */
  function createBusinessUsage(fiveHourPercentage, weeklyPercentage) {
    const usage = createUsageSnapshot(clock.now(), fiveHourPercentage);
    usage.planType = 'BUSINESS';
    usage.windows['7d'].remainingPct = weeklyPercentage;
    usage.buckets = Object.entries(usage.windows).map(([windowKey, window]) => ({ windowKey, ...window }));
    return usage;
  }

  await withRotationApplication({
    now: clock.now, schedule: clock.schedule, rotationJitterMs: ROTATION_JITTER_MILLISECONDS,
    /** Watchdog đo lại hồ sơ đích sau jitter và nhận cùng số dư đã dùng khi chọn đích. */
    async probeProfileSnapshot() { return createBusinessUsage(100, 75); },
    /** Ghi hồ sơ thực sự đến runner sau lần kiểm tra cuối trước khi thực thi. */
    async chatExecutor(input) { launches.push(input.profileId); return 'Đã chạy lượt chat theo hạn mức'; },
  }, async ({ openApplication, dataDirectory }) => {
    const { request, sendChat, readChatHistory } = await openApplication();
    await registerRotationCodex(request, SOURCE_ROTATION_PROFILE, 20);
    await registerRotationCodex(request, TARGET_ROTATION_PROFILE, 10);
    const database = new DatabaseSync(filePath.join(dataDirectory, 'harness_state.db'));
    try {
      storeRotationCapabilities(database, SOURCE_ROTATION_PROFILE, model);
      storeRotationCapabilities(database, TARGET_ROTATION_PROFILE, model);
      storeRotationUsage(database, TARGET_ROTATION_PROFILE, createBusinessUsage(100, 75));
      const readCompletedProfile = database.prepare("SELECT profile_reference FROM chat_runs WHERE run_id = ? AND status = 'COMPLETED'");
      let completedRuns = 0;

      // Cả hai trạng thái công tắc đều phải chạy tại #1 khi mỗi cửa sổ còn trên 10%.
      for (const enabled of [false, true]) {
        await request('updateRotationPolicy', { sameProviderPaidAutoRotationEnabled: enabled });
        // Hai số dư trong báo cáo lỗi và hai đầu dải đều qua cả bước nhận yêu cầu và thực thi.
        for (const percentage of [19, 12, 11, 23]) {
          storeRotationUsage(database, SOURCE_ROTATION_PROFILE, createBusinessUsage(percentage, 24));
          const started = await sendChat(SOURCE_ROTATION_PROFILE, `rotation-chat-${enabled}-${percentage}`, model);
          assert.equal(started.status, 202);
          assert.notEqual(started.state, 'WAITING_USAGE');
          completedRuns += 1;
          await waitForCompletedRuns(database, completedRuns);
          assert.equal(readCompletedProfile.get(started.runId)?.profile_reference, SOURCE_ROTATION_PROFILE);
        }
      }
      assert.deepEqual(launches, Array(8).fill(SOURCE_ROTATION_PROFILE));

      storeRotationUsage(database, SOURCE_ROTATION_PROFILE, createBusinessUsage(19, 24));
      const { profiles } = await request('profiles');
      const sourceProfile = profiles.find((profile) => profile.profileId === SOURCE_ROTATION_PROFILE);
      assert.equal(sourceProfile.quotaStatus, 'QUOTA_OK');
      assert.throws(() => revalidateExecutionModelTuple({ policy, profile: sourceProfile, model, effort: 'high',
        role: 'ORCHESTRATOR', projectSecurityClassification: 'STANDARD', nowUtcMs: clock.now() }),
        { code: 'WAIT_RESOURCE', reasonCode: 'ERR_QUOTA_FLOOR_PROTECTED', blockingWindow: '5h' });

      await request('updateRotationPolicy', { sameProviderPaidAutoRotationEnabled: false });
      const setCooldown = database.prepare('UPDATE account_profiles SET cooldown_until_utc = ? WHERE profile_id = ?');
      setCooldown.run(new Date(fixtureTime + 60_000).toISOString(), SOURCE_ROTATION_PROFILE);
      await assert.rejects(() => sendChat(SOURCE_ROTATION_PROFILE, 'rotation-hard-cooldown', model),
        { code: 'WAIT_RESOURCE' });
      setCooldown.run(null, SOURCE_ROTATION_PROFILE);
      storeRotationUsage(database, SOURCE_ROTATION_PROFILE, createBusinessUsage(19, 10));
      await assert.rejects(() => sendChat(SOURCE_ROTATION_PROFILE, 'rotation-weekly-floor-off', model),
        { code: 'QUOTA_THRESHOLD_BLOCKED' });
      storeRotationUsage(database, SOURCE_ROTATION_PROFILE, createBusinessUsage(10, 24));
      await assert.rejects(() => sendChat(SOURCE_ROTATION_PROFILE, 'rotation-chat-floor-off', model),
        { code: 'QUOTA_THRESHOLD_BLOCKED' });

      await request('updateRotationPolicy', { sameProviderPaidAutoRotationEnabled: true });
      const waiting = await sendChat(SOURCE_ROTATION_PROFILE, 'rotation-chat-floor-on', model);
      assert.equal(waiting.state, 'WAITING_USAGE');
      const deadline = fixtureTime + ROTATION_JITTER_MILLISECONDS;
      const history = await readChatHistory(waiting.taskId);
      assert.deepEqual(history.runs.find((run) => run.runId === waiting.runId)?.rotationNotice, {
        reason: 'ROTATION_JITTER_COOLDOWN', fromProfileId: SOURCE_ROTATION_PROFILE,
        toProfileId: TARGET_ROTATION_PROFILE, resumeAtUtc: new Date(deadline).toISOString(),
      });
      assert.equal(launches.length, completedRuns);
      clock.fireAt(deadline);
      await waitForCompletedRuns(database, completedRuns + 1);
      assert.deepEqual(launches, [...Array(completedRuns).fill(SOURCE_ROTATION_PROFILE), TARGET_ROTATION_PROFILE]);
      assert.equal(readCompletedProfile.get(waiting.runId)?.profile_reference, TARGET_ROTATION_PROFILE);
    } finally {
      database.close();
    }
  });
});

test('Lane 1 R2 F-04A đo lại sau jitter 35 giây khi kết quả cũ đã hết hạn', async () => {
  await withCodexRotation(async ({ sendChat, clock, probes, launches, database }) => {
    storeRotationUsage(database, SOURCE_ROTATION_PROFILE, createUsageSnapshot(fixtureTime, 10));
    storeRotationUsage(database, TARGET_ROTATION_PROFILE, {
      ...createUsageSnapshot(fixtureTime - 30_000, 80), workspaceType: 'PERSONAL',
    });
    const started = await sendChat(SOURCE_ROTATION_PROFILE, 'rotation-expired-during-jitter');
    assert.equal(started.state, 'WAITING_USAGE');
    assert.deepEqual(probes, []);
    clock.fireAt(fixtureTime + 35_000);
    await waitForCompletedRuns(database, 1);
    assert.deepEqual(probes, [TARGET_ROTATION_PROFILE]);
    assert.deepEqual(launches, [TARGET_ROTATION_PROFILE]);
  }, { jitterMilliseconds: 35_000 });
});

test('Lane 1 R2 F-04B quota đích tụt còn 5 phần trăm trong jitter dù kết quả cũ còn hạn', async () => {
  let targetPercentage = 80;
  await withCodexRotation(async ({ sendChat, clock, probes, launches, database }) => {
    storeRotationUsage(database, SOURCE_ROTATION_PROFILE, createUsageSnapshot(fixtureTime, 10));
    storeRotationUsage(database, TARGET_ROTATION_PROFILE, {
      ...createUsageSnapshot(fixtureTime, targetPercentage), workspaceType: 'PERSONAL',
    });
    const started = await sendChat(SOURCE_ROTATION_PROFILE, 'rotation-new-quota-below-threshold');
    assert.equal(started.state, 'WAITING_USAGE');
    assert.deepEqual(probes, []);
    targetPercentage = 5;
    clock.fireAt(fixtureTime + ROTATION_JITTER_MILLISECONDS);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(probes, [TARGET_ROTATION_PROFILE]);
    assert.deepEqual(launches, []);
    const waiting = readRotationWait(database, started.runId);
    assert.equal(waiting.status, 'WAITING_USAGE');
    assert.deepEqual(waiting.candidateIdentifiers, [SOURCE_ROTATION_PROFILE, TARGET_ROTATION_PROFILE]);
    const targetReset = fixtureTime + ROTATION_JITTER_MILLISECONDS + 120_000;
    assert.ok(clock.deadlines().includes(targetReset));
    targetPercentage = 80;
    clock.fireAt(targetReset);
    await waitForCompletedRuns(database, 1);
    assert.deepEqual(launches, [TARGET_ROTATION_PROFILE]);
  }, { readTargetPercentage: () => targetPercentage });
});

test('Lane 1 R2 F-05 bỏ qua hồ sơ v2 không có model và chọn ngay hồ sơ thứ ba', async () => {
  await withCodexRotation(async ({ request, sendChat, clock, launches, database }) => {
    const thirdIdentifier = 'rotation-third';
    await registerRotationCodex(request, thirdIdentifier, 1, 'PERSONAL');
    storeRotationCapabilities(database, TARGET_ROTATION_PROFILE, 'gpt-6.2-astra');
    storeRotationCapabilities(database, thirdIdentifier, 'gpt-6.2-sol');
    storeRotationUsage(database, SOURCE_ROTATION_PROFILE, createUsageSnapshot(fixtureTime, 10));
    // Cả hai hồ sơ phụ đều còn quota. Danh mục v2 quyết định hồ sơ nào được theo dõi.
    for (const identifier of [TARGET_ROTATION_PROFILE, thirdIdentifier]) {
      storeRotationUsage(database, identifier, { ...createUsageSnapshot(fixtureTime, 80), workspaceType: 'PERSONAL' });
    }
    const started = await sendChat(SOURCE_ROTATION_PROFILE, 'rotation-model-present-only-on-third');
    assert.equal(started.state, 'WAITING_USAGE');
    assert.deepEqual(readRotationWait(database, started.runId).candidateIdentifiers,
      [SOURCE_ROTATION_PROFILE, thirdIdentifier]);
    clock.fireAt(fixtureTime + ROTATION_JITTER_MILLISECONDS);
    await waitForCompletedRuns(database, 1);
    assert.deepEqual(launches, [thirdIdentifier]);
  });
});

// Cùng dữ liệu đầu vào, đổi đúng một điều kiện trong lúc timer jitter đang chờ.
for (const changeDuringJitter of ['giữ nguyên', 'tắt công tắc', 'đổi phân loại',
  'đổi phân loại với đích BUSINESS', 'thu hồi hồ sơ đích']) {
  test('Lane 1 E-04 tái kiểm sau jitter khi ' + changeDuringJitter, async () => {
    const targetWorkspaceType = changeDuringJitter === 'đổi phân loại với đích BUSINESS' ? 'BUSINESS' : 'PERSONAL';
    await withCodexRotation(async ({ request, sendChat, classifyProject, clock, launches, probes, database }) => {
      // Chạm 10% ở cửa sổ tuần vẫn phải hẹn xoay dù cửa sổ 5 giờ còn quota.
      const sourceUsage = createUsageSnapshot(fixtureTime, 10);
      sourceUsage.windows['5h'].remainingPct = 65;
      storeRotationUsage(database, SOURCE_ROTATION_PROFILE, sourceUsage);
      storeRotationUsage(database, TARGET_ROTATION_PROFILE, {
        ...createUsageSnapshot(fixtureTime, 80), workspaceType: targetWorkspaceType,
      });
      const started = await sendChat(SOURCE_ROTATION_PROFILE, 'rotation-jitter-turn');
      assert.equal(started.state, 'WAITING_USAGE', JSON.stringify(started));
      const deadline = fixtureTime + ROTATION_JITTER_MILLISECONDS;
      assert.deepEqual(clock.deadlines(), [deadline]);
      assert.deepEqual(readRotationWait(database, started.runId).candidateIdentifiers,
        [SOURCE_ROTATION_PROFILE, TARGET_ROTATION_PROFILE]);
      assert.deepEqual(launches, []);

      if (changeDuringJitter === 'tắt công tắc') {
        const result = await request('updateRotationPolicy', { sameProviderPaidAutoRotationEnabled: false });
        assert.equal(result.policy.sameProviderPaidAutoRotationEnabled, false);
      } else if (changeDuringJitter.startsWith('đổi phân loại')) {
        assert.equal(classifyProject('WORK_CONFIDENTIAL').dataClassification, 'WORK_CONFIDENTIAL');
      } else if (changeDuringJitter === 'thu hồi hồ sơ đích') {
        database.prepare("UPDATE account_profiles SET compliance_status = 'PROHIBITED' WHERE profile_id = ?")
          .run(TARGET_ROTATION_PROFILE);
      }
      clock.fireAt(deadline);

      if (changeDuringJitter === 'giữ nguyên') {
        await waitForCompletedRuns(database, 1);
        const completed = readRotationWait(database, started.runId);
        assert.equal(completed.status, 'COMPLETED');
        assert.equal(completed.profile_reference, TARGET_ROTATION_PROFILE);
        assert.deepEqual(probes, [TARGET_ROTATION_PROFILE]);
        assert.deepEqual(launches, [TARGET_ROTATION_PROFILE]);
      } else {
        // Chỉ còn lịch chờ nguồn sau khi điều kiện mới đã loại hồ sơ đích.
        const waiting = readRotationWait(database, started.runId);
        assert.equal(waiting.status, 'WAITING_USAGE');
        assert.equal(waiting.state, 'WAITING');
        assert.deepEqual(waiting.candidateIdentifiers, [SOURCE_ROTATION_PROFILE]);
        assert.equal(waiting.profile_reference, SOURCE_ROTATION_PROFILE);
        assert.deepEqual(probes, []);
        assert.deepEqual(launches, []);
      }
    }, { targetWorkspaceType });
  });
}

test('Lane 1 E-02 nguồn chạm ngưỡng và giữ chờ khi hồ sơ kế tiếp là FREE', async () => {
  await withCodexRotation(async ({ sendChat, clock, launches, database }) => {
    const targetUsage = { ...createUsageSnapshot(fixtureTime, 80), workspaceType: 'PERSONAL', planType: 'FREE' };
    const decision = evaluateQuotaPolicy({ provider: 'codex', transport: 'official_cli', planType: targetUsage.planType,
      nowMilliseconds: fixtureTime, ownerOptInSameProviderPaidRotation: true });
    assert.equal(decision.errorCode, 'ERROR_FREE_ACCOUNT_AUTO_ROTATION_FORBIDDEN');
    const sourceReset = fixtureTime + 30_000;
    storeRotationUsage(database, SOURCE_ROTATION_PROFILE, createUsageSnapshot(fixtureTime, 10, sourceReset));
    storeRotationUsage(database, TARGET_ROTATION_PROFILE, targetUsage);
    const started = await sendChat(SOURCE_ROTATION_PROFILE, 'rotation-blocks-free');
    assert.equal(started.state, 'WAITING_USAGE', JSON.stringify(started));
    assert.deepEqual(readRotationWait(database, started.runId).candidateIdentifiers, [SOURCE_ROTATION_PROFILE]);
    assert.deepEqual(clock.deadlines(), [sourceReset]);
    assert.deepEqual(launches, []);
  });
});

test('Lane 1 E-03 dự án mật chặn hồ sơ PERSONAL ngay cả khi quota còn cao', async () => {
  await withCodexRotation(async ({ classifyProject, sendChat, clock, launches, database }) => {
    assert.equal(classifyProject('WORK_CONFIDENTIAL').dataClassification, 'WORK_CONFIDENTIAL');
    const sourceReset = fixtureTime + 30_000;
    storeRotationUsage(database, SOURCE_ROTATION_PROFILE, createUsageSnapshot(fixtureTime, 10, sourceReset));
    storeRotationUsage(database, TARGET_ROTATION_PROFILE, {
      ...createUsageSnapshot(fixtureTime, 95), workspaceType: 'PERSONAL',
    });
    const started = await sendChat(SOURCE_ROTATION_PROFILE, 'rotation-blocks-personal-target');
    assert.equal(started.state, 'WAITING_USAGE', JSON.stringify(started));
    assert.deepEqual(readRotationWait(database, started.runId).candidateIdentifiers, [SOURCE_ROTATION_PROFILE]);
    assert.deepEqual(clock.deadlines(), [sourceReset]);
    await assert.rejects(() => sendChat(TARGET_ROTATION_PROFILE, 'rotation-blocks-personal-direct'),
      { code: 'ERROR_CROSS_WORKSPACE_BOUNDARY_BLOCKED' });
    assert.deepEqual(launches, []);
  });
});

test('Lane 1 E-05 watchdog tự chạy tiếp lượt WAITING_USAGE trên hồ sơ thứ hai hồi trước', async () => {
  await withCodexRotation(async ({ sendChat, clock, launches, probes, database }) => {
    const sourceReset = fixtureTime + 40_000;
    const targetReset = fixtureTime + 25_000;
    storeRotationUsage(database, SOURCE_ROTATION_PROFILE, createUsageSnapshot(fixtureTime, 10, sourceReset));
    storeRotationUsage(database, TARGET_ROTATION_PROFILE, {
      ...createUsageSnapshot(fixtureTime, 5, targetReset), workspaceType: 'PERSONAL',
    });
    const started = await sendChat(SOURCE_ROTATION_PROFILE, 'rotation-watchdog-turn');
    assert.equal(started.state, 'WAITING_USAGE', JSON.stringify(started));
    assert.deepEqual(readRotationWait(database, started.runId).candidateIdentifiers,
      [SOURCE_ROTATION_PROFILE, TARGET_ROTATION_PROFILE]);
    assert.deepEqual(clock.deadlines(), [targetReset, sourceReset]);
    assert.deepEqual(launches, []);

    // Chỉ chạy lịch của hồ sơ thứ hai. Lịch reset nguồn vẫn còn ở tương lai.
    clock.fireAt(targetReset);
    await waitForCompletedRuns(database, 1);
    assert.deepEqual(probes, [TARGET_ROTATION_PROFILE]);
    assert.deepEqual(launches, [TARGET_ROTATION_PROFILE]);
    const completed = readRotationWait(database, started.runId);
    assert.equal(completed.status, 'COMPLETED');
    assert.equal(completed.profile_reference, TARGET_ROTATION_PROFILE);
    assert.ok(clock.deadlines().includes(sourceReset));
  });
});

test('Lane 1 E-05 supervisor thức từ checkpoint khi chỉ hồ sơ thứ hai được watchdog xác nhận', async () => {
  await withCodexRotation(async ({ application, request, sendChat, clock, probes, database, projectIdentifier }) => {
    const sourceReset = fixtureTime + 40_000;
    const targetReset = fixtureTime + 25_000;
    // Ghi một lượt thật qua runner fixture để checkpoint có model và effort cần giữ khi đổi hồ sơ.
    storeRotationUsage(database, SOURCE_ROTATION_PROFILE, createUsageSnapshot(fixtureTime, 80, sourceReset));
    const previous = await sendChat(SOURCE_ROTATION_PROFILE, 'rotation-checkpoint-model');
    assert.equal(previous.status, 202);
    await waitForCompletedRuns(database, 1);
    const started = await request('start', {
      ['projectId']: projectIdentifier, ['profileId']: SOURCE_ROTATION_PROFILE, orchestratorGeneration: 0,
    });
    assert.equal(started.supervisorState, 'ACTIVE');
    storeRotationUsage(database, SOURCE_ROTATION_PROFILE, createUsageSnapshot(fixtureTime, 10, sourceReset));
    storeRotationUsage(database, TARGET_ROTATION_PROFILE, {
      ...createUsageSnapshot(fixtureTime, 5, targetReset), workspaceType: 'PERSONAL',
    });
    const ownerSession = database.prepare("SELECT session_id FROM sessions WHERE role = 'OWNER'").get();
    const sleeping = await application.engine.orchestrationSignals.handleQuota429({
      ['sessionId']: ownerSession.session_id, ['profileId']: SOURCE_ROTATION_PROFILE, orchestratorGeneration: 0,
    });
    assert.equal(sleeping.supervisorState, 'HIBERNATED_WAITING_RESET');
    assert.deepEqual(clock.deadlines(), [targetReset, sourceReset]);

    clock.fireAt(targetReset);
    // Đợi chuỗi Promise probe và callback của supervisor ghi xong trạng thái phiên.
    await new Promise((resolve) => setImmediate(resolve));
    const resumed = await request('orchestrationStatus', { ['projectId']: projectIdentifier });
    assert.equal(resumed.supervisorState, 'ACTIVE');
    assert.equal(resumed.activeProfileId, TARGET_ROTATION_PROFILE);
    assert.equal(resumed.orchestratorGeneration, sleeping.orchestratorGeneration + 1);
    assert.deepEqual(probes, [TARGET_ROTATION_PROFILE]);
    assert.ok(clock.deadlines().includes(sourceReset));
  });
});

/** Đưa payload hạn mức Antigravity qua parser thật và ghi từng lệnh transport mà backend yêu cầu. */
async function withAntigravityRotation(verify) {
  let currentTime = fixtureTime;
  let usageTimesOut = false;
  const calls = [];
  const settings = createRotationAntigravitySettings({
    /** Giữ nguyên cấu trúc phản hồi agy, gồm nhóm model có quyền và hai cửa sổ quota. */
    async collect() {
      calls.push('usage');
      if (usageTimesOut) return { reason: 'TIMEOUT' };
      const resetTime = new Date(currentTime + 3_600_000).toISOString();
      const buckets = [
        { ['id']: 'gemini-5h', remaining_fraction: 0.8, reset_time: resetTime },
        { ['id']: 'gemini-weekly', remaining_fraction: 0.6, reset_time: resetTime },
      ];
      const groups = [{ description: 'Models: Gemini 4 Neon', buckets }];
      return { value: Buffer.from(JSON.stringify({ command: { data: { groups } } })) };
    },
    /** Trả danh mục có model cùng tên với nhóm đã đọc từ usage. */
    async listModels() {
      calls.push('models');
      return { value: Buffer.from('gemini-4-neon\tGemini 4 Neon\n') };
    },
  });
  await withRotationApplication({ ...settings, now: () => currentTime }, async ({ openApplication }) => {
    const { request } = await openApplication();
    const profile = await bindRotationAntigravity(request, 'Work-Alpha');
    await verify({
      request, profile, calls,
      /** Dịch thời điểm đọc quota để phân biệt dữ liệu mới với danh mục đã lưu. */
      setTime(milliseconds) { currentTime = milliseconds; },
      /** Làm lần đo tiếp theo đi qua nhánh xử lý timeout thật của bộ probe. */
      timeOutUsage() { usageTimesOut = true; },
    });
  });
}

test('Lane 1 E-14 dùng lại catalog Antigravity hợp lệ và gọi models khi Owner buộc quét lại hoặc khi hết hạn', async () => {
  await withAntigravityRotation(async ({ request, profile, calls, setTime }) => {
    const profileIdentifier = profile.profileId;
    const savedCatalog = profile.capabilities;
    assert.equal(savedCatalog.schemaVersion, 2);
    assert.equal(savedCatalog.catalog.completeness, 'COMPLETE');
    assert.ok(savedCatalog.identityRevision);
    assert.ok(calls.includes('models'));

    const refreshTime = fixtureTime + 60_000;
    const remainingCatalogTime = Date.parse(savedCatalog.validUntilUtc) - refreshTime;
    assert.ok(remainingCatalogTime > 0 && remainingCatalogTime < 15 * 60_000);
    setTime(refreshTime);
    calls.length = 0;
    const refreshed = await request('refreshProfileUsage', {
      ['profileId']: profileIdentifier, force: true, refreshCapabilities: true,
    });
    assert.equal(refreshed.probeStatus, 'LIVE');
    assert.equal(refreshed.observedAtUtc, new Date(refreshTime).toISOString());
    assert.equal(refreshed.entitlementGroups.status, 'VERIFIED');
    assert.deepEqual(calls, ['usage']);
    assert.equal(refreshed.capabilityRefresh.status, 'UPDATED');
    assert.equal(refreshed.capabilityRefresh.capabilities.identityRevision, savedCatalog.identityRevision);
    assert.deepEqual(refreshed.capabilityRefresh.capabilities.catalog, savedCatalog.catalog);

    // Lane 1 nhận yêu cầu quét tường minh qua operation dành riêng cho catalog.
    calls.length = 0;
    const forced = await request('refreshProfileCapabilities', { ['profileId']: profileIdentifier, forceCatalogRescan: true });
    assert.equal(forced.capabilityStatus, 'UPDATED');
    assert.equal(forced.capabilities.catalog.completeness, 'COMPLETE');
    assert.deepEqual(calls, ['models']);

    setTime(Date.parse(forced.capabilities.validUntilUtc));
    calls.length = 0;
    const expired = await request('refreshProfileUsage', {
      ['profileId']: profileIdentifier, force: true, refreshCapabilities: true,
    });
    assert.equal(expired.capabilityRefresh.status, 'UPDATED');
    assert.deepEqual(calls, ['usage', 'models']);
  });
});

test('Lane 1 E-13 timeout giữ cửa sổ Antigravity trên thẻ nhưng cổng LIVE từ chối dùng để xoay', async () => {
  await withAntigravityRotation(async ({ request, profile, calls, setTime, timeOutUsage }) => {
    const profileIdentifier = profile.profileId;
    const live = await request('refreshProfileUsage', {
      ['profileId']: profileIdentifier, force: true, refreshCapabilities: false,
    });
    assert.equal(live.probeStatus, 'LIVE');
    assert.equal(live.windows['5h'].remainingPct, 80);
    assert.equal(live.windows['7d'].remainingPct, 60);

    const failureTime = fixtureTime + 1_000;
    setTime(failureTime);
    timeOutUsage();
    calls.length = 0;
    const unknown = await request('refreshProfileUsage', {
      ['profileId']: profileIdentifier, force: true, refreshCapabilities: false,
    });
    assert.deepEqual(calls, ['usage']);
    assert.equal(unknown.probeStatus, 'UNKNOWN');
    assert.equal(unknown.reason, 'TIMEOUT');
    const view = (await request('profiles')).profiles.find((candidate) => candidate.profileId === profileIdentifier);
    assert.deepEqual(view.windows, { '5h': null, '7d': null });
    assert.deepEqual(view.staleWindows, live.windows);
    assert.equal(view.staleObservedAtUtc, live.observedAtUtc);
    assert.equal(view.quotaStale, true);
    assert.equal(view.usageSnapshot.probeStatus, 'UNKNOWN');

    // Cùng hồ sơ trả phí và số đo còn hạn, bộ chọn chỉ nhận bản LIVE làm bằng chứng.
    const rotationProfile = { provider: 'antigravity', profile_id: profileIdentifier,
      workspace_type: profile.workspaceType, compliance_status: profile.complianceStatus, status: 'ACTIVE', priority: 10 };
    const paidUsage = { ...live, planType: 'PRO' };
    const candidate = { profile: rotationProfile, snapshot: paidUsage, transport: 'wsl_isolated', modelSupported: true };
    const policy = { sourceProvider: 'antigravity', nowMilliseconds: failureTime, ownerOptInSameProviderPaidRotation: true };
    assert.ok(readVerifiedChatUsage(rotationProfile, paidUsage, failureTime));
    assert.equal(selectNextPaidProfileByPriority([candidate], policy), rotationProfile);
    assert.equal(readVerifiedChatUsage(rotationProfile, view.usageSnapshot, failureTime), null);
    const stalePaidUsage = { ...view.usageSnapshot,
      staleSnapshot: { ...view.usageSnapshot.staleSnapshot, planType: 'PRO' } };
    assert.equal(selectNextPaidProfileByPriority([{ ...candidate, snapshot: stalePaidUsage }], policy), null);
  });
});

/** Hạ fixture về schema nguồn rồi kiểm nội dung, bản sao VACUUM và lần mở v30 tiếp theo. */
function verifyRemoteTokenMigration(previousVersion, testContext) {
  const dataDirectory = fileSystem.mkdtempSync(filePath.join(operatingSystem.tmpdir(), 'harness-stage32-'));
  testContext.after(() => {
    fileSystem.rmSync(dataDirectory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const initial = openHarnessDatabase({ ['dataDir']: dataDirectory });
  try {
    assert.equal(initial.db.prepare('PRAGMA user_version').get().user_version, 30);
    assert.equal(initial.migrationBackup, null);
    initial.db.exec(`
      INSERT INTO projects (project_path, project_name, has_agents_md, has_claude_md,
        rules_json, skills_json, auto_loaded_at) VALUES ('fixture', 'Fixture', 0, 0, '[]', '[]', '2026-12-02');
      INSERT INTO cross_provider_approvals (approval_id, project_id, session_id, from_provider,
        to_provider, role, target_model, target_effort, reason, status, created_at_utc, expires_at_utc,
        from_workspace_type, to_workspace_type, data_classification, capability_summary_json)
      VALUES ('old-approval', 'project', 'session', 'codex', 'antigravity', 'EXECUTOR',
        'fixture', 'high', 'fixture', 'APPROVED', '2026-12-01', '2030-01-01',
        'BUSINESS', 'PERSONAL', 'STANDARD', '{}');
    `);
    if (initial.db.prepare('PRAGMA table_info(projects)').all().some((column) => column.name === 'data_classification')) {
      initial.db.exec('ALTER TABLE projects DROP COLUMN data_classification; DROP TABLE remote_access_tokens;');
    }
    if (previousVersion === 27) initial.db.exec('DROP TABLE chat_message_deltas;');
    initial.db.exec('PRAGMA user_version = ' + previousVersion);
  } finally {
    initial.close();
  }

  const upgraded = openHarnessDatabase({ ['dataDir']: dataDirectory });
  try {
    assert.equal(upgraded.db.prepare('PRAGMA user_version').get().user_version, 30);
    assert.equal(upgraded.db.prepare('SELECT data_classification FROM projects').get().data_classification, 'STANDARD');
    assert.equal(upgraded.db.prepare('SELECT status FROM cross_provider_approvals').get().status, 'APPROVED');
    assert.deepEqual(upgraded.db.prepare('PRAGMA table_info(remote_access_tokens)').all().map((column) => column.name), [
      'token_id', 'token_sha256', 'label', 'created_at_utc', 'expires_at_utc', 'revoked_at_utc', 'last_used_at_utc',
    ]);
    const backup = new DatabaseSync(upgraded.migrationBackup.backupPath, { readOnly: true });
    try {
      assert.equal(upgraded.migrationBackup.integrityOk, true);
      assert.equal(backup.prepare('PRAGMA user_version').get().user_version, previousVersion);
      assert.equal(backup.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
      assert.equal(backup.prepare('SELECT status FROM cross_provider_approvals').get().status, 'APPROVED');
    } finally {
      backup.close();
    }
  } finally {
    upgraded.close();
  }

  const reopened = openHarnessDatabase({ ['dataDir']: dataDirectory });
  try {
    assert.equal(reopened.migrationBackup, null);
    assert.equal(reopened.db.prepare('PRAGMA user_version').get().user_version, 30);
    assert.equal(reopened.db.prepare('SELECT COUNT(*) AS count FROM remote_access_tokens').get().count, 0);
  } finally {
    reopened.close();
  }
}

for (const previousVersion of [27, 28]) {
  test('v' + previousVersion + ' lên v30 giữ approval cũ và schema token Remote sau mở lại',
    (testContext) => verifyRemoteTokenMigration(previousVersion, testContext));
}

/** Tạo thư mục cách ly cho SQLite, project và chứng thư chỉ dùng trong một ca kiểm. */
function createHardeningFixture(testContext) {
  const directory = fileSystem.mkdtempSync(filePath.join(operatingSystem.tmpdir(), 'harness-hardening-'));
  const dataDirectory = filePath.join(directory, 'data');
  const projectDirectory = filePath.join(directory, 'project');
  fileSystem.mkdirSync(projectDirectory);
  testContext.after(() => fileSystem.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return { directory, dataDirectory, projectDirectory };
}

/** Gửi yêu cầu trực tiếp đến listener fixture và giữ mã HTTP cùng body. */
function requestRemoteListener(port, pathname, { host, bearer, body } = {}) {
  return new Promise((resolve, reject) => {
    const headers = { ...(host ? { Host: host } : {}), ...(bearer ? { Authorization: 'Bearer ' + bearer } : {}) };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const request = sendPlainRequest({ hostname: '127.0.0.1', port, path: pathname, headers,
      method: body === undefined ? 'GET' : 'POST' }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('error', reject);
      response.on('end', () => {
        try { resolve({ status: response.statusCode, body: JSON.parse(Buffer.concat(chunks).toString()) }); }
        catch (error) { reject(error); }
      });
    });
    request.on('error', reject);
    request.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

/** Mở listener chính bằng cổng thử do hệ điều hành cấp. */
async function listenForHardeningTest(application) {
  const listening = once(application.server, 'listening');
  application.server.listen(0, '127.0.0.1');
  await listening;
  return application.server.address().port;
}

/** Giữ luồng SSE đang mở và trả Promise để ca kiểm chờ listener thực sự ngắt kết nối. */
function observeRemoteEventStream(port, projectIdentifier, bearer) {
  return new Promise((resolve, reject) => {
    const signal = AbortSignal.timeout(5_000);
    const request = sendPlainRequest({ hostname: '127.0.0.1', port,
      path: '/api/events/stream?projectId=' + projectIdentifier,
      headers: { Authorization: 'Bearer ' + bearer }, signal }, (response) => {
      const closed = new Promise((finish) => response.once('close', () => finish(!signal.aborted)));
      response.on('error', () => {});
      response.resume();
      resolve({ status: response.statusCode, closed });
    });
    request.once('error', reject);
    request.end();
  });
}

/** Đọc từng nhóm byte SSE đến khi máy chủ báo danh sách phê duyệt thay đổi. */
async function waitForApprovalChange(reader) {
  const decoder = new TextDecoder();
  let eventText = '';
  while (true) {
    const next = await reader.read();
    if (next.done) assert.fail('SSE kết thúc trước thông báo đổi phê duyệt.');
    eventText += decoder.decode(next.value, { stream: true });
    if (eventText.includes('event: approvals-changed\n')) return;
  }
}

test('3.2B phê duyệt gửi SSE từ phiên Owner khác sau khi tạo và từ chối bản nháp thật', async (testContext) => {
  const { application, request, projectDirectory, projectIdentifier, fixturePasscode } = await createFixtureApplication(testContext);
  const observer = application.engine.login({ username: 'owner', password: fixturePasscode });
  const connection = new AbortController();
  const deadline = AbortSignal.any([connection.signal, AbortSignal.timeout(5_000)]);
  try {
    const origin = 'http://127.0.0.1:' + application.server.address().port;
    const stream = await fetch(origin + '/api/events/stream?projectId=' + projectIdentifier, {
      headers: { Authorization: 'Bearer ' + observer.token }, signal: deadline,
    });
    assert.equal(stream.status, 200);
    const reader = stream.body.getReader();
    const created = await request('/api/tickets/voice-draft', { method: 'POST', body: {
      clientRequestId: randomUUID(), projectPath: projectDirectory, transcriptText: 'Yêu cầu phê duyệt thử qua SSE',
    } });
    assert.equal(created.status, 201);
    await waitForApprovalChange(reader);
    assert.equal((await request('/api/remote/pending-approvals')).body.draftVoiceTickets.length, 1);
    const discarded = await request('/api/tickets/discard-draft', {
      method: 'POST', body: { taskId: created.body.task.taskId },
    });
    assert.equal(discarded.status, 200);
    await waitForApprovalChange(reader);
    assert.equal((await request('/api/remote/pending-approvals')).body.draftVoiceTickets.length, 0);
  } finally {
    connection.abort();
  }
});

test('3.2B Remote lưu digest, không ghi bearer vào SQLite/WAL, áp TTL và lưu thu hồi qua restart', async (testContext) => {
  const { dataDirectory, projectDirectory } = createHardeningFixture(testContext);
  const settings = {
    ['repoRoot']: projectDirectory, ['dataDir']: dataDirectory, expectedPassword: randomUUID(),
    remoteTokenLifetimeMilliseconds: 3_600_000, loginRateLimitMaximumAttempts: 3,
    m32: { policyPath: fileURLToPath(new URL('../../../.agents/config/model-policy.json', import.meta.url)) },
    system: { networkInterfaces: () => ({ fixture: [{ address: '192.168.50.4', family: 'IPv4', internal: false }] }) },
  };
  let application = createHarnessServer(settings);
  try {
    let primaryPort = await listenForHardeningTest(application);
    const owner = application.engine.login({ username: 'owner', password: settings.expectedPassword });
    const webAccess = await requestRemoteListener(primaryPort, '/api/remote/web-access', { bearer: owner.token, body: { enabled: true } });
    const address = new URL(webAccess.body.preferredUrl);
    const remotePort = Number(address.port);
    const loginPath = '/api/auth/login';
    const remotePassword = fileSystem.readFileSync(filePath.join(dataDirectory, 'owner_local_secret.key'), 'utf8').trim();
    const signInRemote = () => requestRemoteListener(remotePort, loginPath,
      { host: address.host, body: { username: 'owner', password: remotePassword } });
    const first = await signInRemote();
    const second = await signInRemote();
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    const activeBearer = second.body.token;
    const revokedBearer = first.body.token;
    const listPath = '/api/remote-access/tokens';
    const listed = await requestRemoteListener(primaryPort, listPath, { bearer: owner.token });
    assert.equal(listed.status, 200);
    assert.equal(listed.body.tokens.length, 2);
    assert.equal(JSON.stringify(listed.body).includes(activeBearer), false);
    assert.equal(JSON.stringify(listed.body).includes(revokedBearer), false);
    assert.equal(listed.body.tokens.every((item) =>
      Date.parse(item.expiresAtUtc) - Date.parse(item.createdAtUtc) === settings.remoteTokenLifetimeMilliseconds), true);

    const databasePath = filePath.join(dataDirectory, 'harness_state.db');
    const database = new DatabaseSync(databasePath);
    try {
      const digestOf = (bearer) => createHash('sha256').update(bearer).digest('hex');
      const readToken = database.prepare('SELECT * FROM remote_access_tokens WHERE token_sha256 = ?');
      const firstRow = readToken.get(digestOf(revokedBearer));
      assert.ok(firstRow);
      const projectIdentifier = hashProjectRoot(fileSystem.realpathSync.native(projectDirectory));
      const orchestrationPath = '/api/orchestration/status?projectId=' + projectIdentifier;
      const statePath = '/api/state';
      assert.equal((await requestRemoteListener(remotePort, statePath, { host: address.host, bearer: owner.token })).status, 401);
      const storedSession = database.prepare('SELECT token FROM sessions WHERE token LIKE ?').get('%' + firstRow.token_id);
      assert.ok(storedSession);
      for (const storedValue of [storedSession.token, firstRow.token_sha256]) {
        assert.equal((await requestRemoteListener(primaryPort, statePath, { bearer: storedValue })).status, 401);
      }
      assert.equal((await requestRemoteListener(remotePort, orchestrationPath, { host: address.host, bearer: activeBearer })).status, 200);
      assert.ok(readToken.get(digestOf(activeBearer)).last_used_at_utc);
      const revokedEventStream = await observeRemoteEventStream(remotePort, projectIdentifier, revokedBearer);
      assert.equal(revokedEventStream.status, 200);
      assert.equal((await requestRemoteListener(primaryPort, listPath + '/revoke', {
        bearer: owner.token, body: { tokenIdentifier: firstRow.token_id },
      })).status, 200);
      assert.equal(await revokedEventStream.closed, true);
      assert.ok(readToken.get(digestOf(revokedBearer)).revoked_at_utc);
      assert.equal((await requestRemoteListener(remotePort, statePath, { host: address.host, bearer: revokedBearer })).status, 401);
      for (const databaseFile of [databasePath, databasePath + '-wal']) {
        const bytes = fileSystem.readFileSync(databaseFile);
        assert.equal(bytes.includes(activeBearer), false);
        assert.equal(bytes.includes(revokedBearer), false);
      }
      for (const expectedStatus of [401, 401, 401, 429]) {
        const result = await requestRemoteListener(remotePort, loginPath,
          { host: address.host, body: { username: 'owner', password: randomUUID() } });
        assert.equal(result.status, expectedStatus);
      }
    } finally {
      database.close();
    }

    await application.close();
    application = createHarnessServer(settings);
    primaryPort = await listenForHardeningTest(application);
    const statePath = '/api/state';
    assert.equal((await requestRemoteListener(primaryPort, statePath, { bearer: revokedBearer })).status, 401);
    assert.equal((await requestRemoteListener(primaryPort, statePath, { bearer: activeBearer })).status, 200);
    const reopened = new DatabaseSync(databasePath);
    try {
      reopened.prepare('UPDATE remote_access_tokens SET expires_at_utc = ? WHERE revoked_at_utc IS NULL').run(new Date().toISOString());
    } finally { reopened.close(); }
    assert.equal((await requestRemoteListener(primaryPort, statePath, { bearer: activeBearer })).status, 401);
    const projectIdentifier = hashProjectRoot(fileSystem.realpathSync.native(projectDirectory));
    assert.equal((await requestRemoteListener(primaryPort, '/api/events/stream?projectId=' + projectIdentifier,
      { bearer: activeBearer })).status, 401);
  } finally {
    await application.close();
  }
});

test('3.2B TTL cấu hình ngắn ngắt SSE đang mở và Bearer hết hạn trả 401', async (testContext) => {
  const { dataDirectory, projectDirectory } = createHardeningFixture(testContext);
  const remoteTokenLifetimeMilliseconds = 600;
  const application = createHarnessServer({ ['repoRoot']: projectDirectory, ['dataDir']: dataDirectory,
    expectedPassword: randomUUID(), remoteTokenLifetimeMilliseconds,
    m32: { policyPath: fileURLToPath(new URL('../../../.agents/config/model-policy.json', import.meta.url)) },
  });
  try {
    const primaryPort = await listenForHardeningTest(application);
    application.engine.prepareRemoteLogin();
    const password = fileSystem.readFileSync(filePath.join(dataDirectory, 'owner_local_secret.key'), 'utf8').trim();
    const remoteLogin = application.engine.login({ username: 'owner', password }, { remote: true });
    assert.equal(remoteLogin.ok, true);
    const projectIdentifier = hashProjectRoot(fileSystem.realpathSync.native(projectDirectory));
    const stream = await observeRemoteEventStream(primaryPort, projectIdentifier, remoteLogin.token);
    assert.equal(stream.status, 200);
    assert.equal(await stream.closed, true);
    assert.ok(Date.now() >= Date.parse(remoteLogin.createdAt) + remoteTokenLifetimeMilliseconds);
    assert.equal((await requestRemoteListener(primaryPort, '/api/state', { bearer: remoteLogin.token })).status, 401);
  } finally {
    await application.close();
  }
});

/** Đóng gói một giá trị DER cho chứng thư tự ký sinh mới trong ca TLS. */
function encodeCertificateField(tag, ...children) {
  const content = Buffer.concat(children);
  const length = content.length;
  const encodedLength = length < 128 ? [length] : length <= 255 ? [129, length] : [130, length >>> 8, length & 255];
  return Buffer.concat([Buffer.from([tag, ...encodedLength]), content]);
}

/** Tạo cặp TLS tạm bằng Node crypto để ca kiểm không cần OpenSSL CLI hay khóa riêng cố định. */
function createTestCertificate() {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const sequence = (...fields) => encodeCertificateField(48, ...fields);
  const algorithm = sequence(Buffer.from('06092a864886f70d01010b0500', 'hex'));
  const name = sequence(encodeCertificateField(49, sequence(Buffer.from('0603550403', 'hex'),
    encodeCertificateField(12, Buffer.from('127.0.0.1')))));
  const date = (value) => encodeCertificateField(24, Buffer.from(value.toISOString().replace(/[-:T]/gu, '').replace(/\.\d+Z$/u, 'Z')));
  const certificateBody = sequence(Buffer.from('020101', 'hex'), algorithm, name,
    sequence(date(new Date(Date.now() - 60_000)), date(new Date(Date.now() + 86_400_000))),
    name, publicKey.export({ type: 'spki', format: 'der' }));
  const signature = encodeCertificateField(3, Buffer.from([0]), sign('sha256', certificateBody, privateKey));
  const certificateBytes = sequence(certificateBody, algorithm, signature);
  return {
    certificate: '-----BEGIN CERTIFICATE-----\n' + certificateBytes.toString('base64') + '\n-----END CERTIFICATE-----\n',
    privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  };
}

/** Đọc trang gốc của listener thật qua TLS với chứng thư fixture tự ký. */
function readEncryptedPage(port, host) {
  return new Promise((resolve, reject) => {
    const request = getEncryptedResponse({ hostname: '127.0.0.1', port,
      headers: { Host: host }, rejectUnauthorized: false }, (response) => {
      response.resume();
      response.once('end', () => resolve(response.statusCode));
      response.once('error', reject);
    });
    request.once('error', reject);
  });
}

test('3.2B TLS kiểm cấu hình trước khi tạo listener, phục vụ TLS tại listener chính và LAN', async (testContext) => {
  const { directory, dataDirectory, projectDirectory } = createHardeningFixture(testContext);
  const { certificate, privateKey } = createTestCertificate();
  const certificatePath = filePath.join(directory, 'certificate.pem');
  const privateKeyPath = filePath.join(directory, 'key.pem');
  fileSystem.writeFileSync(certificatePath, certificate);
  fileSystem.writeFileSync(privateKeyPath, privateKey);
  const settings = { ['repoRoot']: projectDirectory, ['dataDir']: dataDirectory, expectedPassword: randomUUID(),
    system: { networkInterfaces: () => ({ fixture: [{ address: '192.168.50.4', family: 'IPv4', internal: false }] }) } };
  assert.throws(() => createHarnessServer({ ...settings, certificatePath }), { code: 'ERROR_TLS_CONFIGURATION_INVALID' });
  assert.throws(() => createHarnessServer({ ...settings, privateKeyPath }), { code: 'ERROR_TLS_CONFIGURATION_INVALID' });
  assert.throws(() => createHarnessServer({ ...settings, certificatePath, privateKeyPath: certificatePath }),
    { code: 'ERROR_TLS_CONFIGURATION_INVALID' });
  assert.throws(() => createHarnessServer({ ...settings, certificatePath, privateKeyPath: privateKeyPath + '.missing' }),
    { code: 'ERROR_TLS_CONFIGURATION_INVALID' });
  assert.equal(fileSystem.existsSync(dataDirectory), false);

  const application = createHarnessServer({ ...settings, certificatePath, privateKeyPath });
  try {
    const primaryPort = await listenForHardeningTest(application);
    assert.equal(await readEncryptedPage(primaryPort, '127.0.0.1:' + primaryPort), 200);
    const owner = application.engine.login({ username: 'owner', password: settings.expectedPassword });
    const enable = await new Promise((resolve, reject) => {
      const request = sendEncryptedRequest({ hostname: '127.0.0.1', port: primaryPort, rejectUnauthorized: false,
        path: '/api/remote/web-access', method: 'POST',
        headers: { Authorization: 'Bearer ' + owner.token, 'Content-Type': 'application/json' } }, (response) => {
        const chunks = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.once('error', reject);
        response.once('end', () => {
          try { resolve(JSON.parse(Buffer.concat(chunks).toString())); }
          catch (error) { reject(error); }
        });
      });
      request.once('error', reject);
      request.end('{"enabled":true}');
    });
    assert.equal(enable.tlsEnabled, true);
    const address = new URL(enable.preferredUrl);
    assert.equal(address.protocol, 'https:');
    assert.equal(new URL(enable.lanUrls[0]).protocol, 'https:');
    assert.ok(enable.qrSvg.modules.length);
    assert.equal(await readEncryptedPage(Number(address.port), address.host), 200);
  } finally {
    await application.close();
  }
});

for (const mutation of ['replace', 'delete']) {
  test('3.2B RK-032 giữ bản Owner sửa ngay trước ' + mutation + ' và mở lại được nhật ký', (testContext) => {
    const { dataDirectory, projectDirectory } = createHardeningFixture(testContext);
    const filename = 'owner-edit.txt';
    const targetPath = filePath.join(projectDirectory, filename);
    fileSystem.writeFileSync(targetPath, 'Nội dung trước đồng bộ');
    const workspace = createIsolatedLaneWorkspace({ ['dataDir']: dataDirectory,
      projectRoot: projectDirectory, ['laneId']: 'lane-hardening', allowlist: [filename] });
    const candidatePath = filePath.join(workspace.laneDir, filename);
    if (mutation === 'delete') fileSystem.unlinkSync(candidatePath);
    else fileSystem.writeFileSync(candidatePath, 'Nội dung từ lane');
    const options = { ['dataDir']: dataDirectory, ['mainDir']: projectDirectory, ['laneDir']: workspace.laneDir,
      projectHash: hashProjectRoot(fileSystem.realpathSync.native(projectDirectory)), ['runId']: 'hardening-' + mutation };
    const plan = computeThreeWayPlan({ ...options, baselineManifest: workspace.baselineManifest, allowlist: [filename] });
    const ownerBytes = Buffer.from('Nội dung Owner lưu sát thời điểm đổi tệp');
    let injected = false;
    const result = executeThreeWayIntegration({ ...options, plan, beforeFileMutation(relativePath, operation) {
      assert.equal(relativePath, filename);
      assert.equal(operation, mutation);
      assert.equal(fileSystem.readFileSync(targetPath, 'utf8'), 'Nội dung trước đồng bộ');
      fileSystem.writeFileSync(targetPath, ownerBytes);
      injected = true;
    } });
    assert.equal(injected, true);
    assert.deepEqual(fileSystem.readFileSync(targetPath), ownerBytes);
    assert.equal(result.results[0].status, 'SKIPPED_OWNER_MODIFIED');
    const reopened = readIntegrationJournal(options);
    assert.equal(reopened.records.filter((record) => record.type === 'CONFLICT_LATE_DRIFT').length, 1);
    rollbackIntegrationRun(options);
    assert.equal(readIntegrationJournal(options).rolledBack, true);
    assert.deepEqual(fileSystem.readFileSync(targetPath), ownerBytes);
  });
}

test('3.2B F-01 TLS CLI công bố và xác minh đúng khóa https:// trên loopback', async (testContext) => {
  const { directory, dataDirectory, projectDirectory } = createHardeningFixture(testContext);
  const { certificate, privateKey } = createTestCertificate();
  const certificatePath = filePath.join(directory, 'lock-certificate.pem');
  const privateKeyPath = filePath.join(directory, 'lock-key.pem');
  fileSystem.writeFileSync(certificatePath, certificate);
  fileSystem.writeFileSync(privateKeyPath, privateKey);
  fileSystem.mkdirSync(dataDirectory, { recursive: true });
  const lockHandle = await acquireSingleInstanceLock({ dataDir: dataDirectory, preferredPorts: [0] });
  assert.equal(lockHandle.mode, 'NEW_INSTANCE');
  const application = createHarnessServer(
    {
      repoRoot: projectDirectory,
      ['dataDir']: dataDirectory,
      expectedPassword: randomUUID(),
      certificatePath,
      privateKeyPath,
    },
    { ok: true, service: 'agent-harness', pid: lockHandle.pid, instanceId: lockHandle.instanceId },
  );
  try {
    const binding = await listenOnDynamicPort(application.server, { ports: [0] });
    assert.match(binding.url, /^https:\/\/127\.0\.0\.1:\d+$/u);
    await lockHandle.publish(binding);
    const secondAttempt = await acquireSingleInstanceLock({ dataDir: dataDirectory, preferredPorts: [0] });
    assert.equal(secondAttempt.mode, 'EXISTING_INSTANCE');
    assert.equal(secondAttempt.url, binding.url);
  } finally {
    await application.close();
    await releaseSingleInstanceLock(lockHandle);
  }
});

for (const mutation of ['replace', 'delete']) {
  test('3.2B F-02 RK-032 nhánh guarded giữ nguyên byte Owner và rollback sạch sau ' + mutation, (testContext) => {
    const { dataDirectory, projectDirectory } = createHardeningFixture(testContext);
    const filename = 'owner-guarded-' + mutation + '.txt';
    const targetPath = filePath.join(projectDirectory, filename);
    fileSystem.writeFileSync(targetPath, 'Nội dung trước đồng bộ guarded');
    const workspace = createIsolatedLaneWorkspace({ ['dataDir']: dataDirectory,
      projectRoot: projectDirectory, ['laneId']: 'lane-hardening-guarded-' + mutation, allowlist: [filename] });
    const candidatePath = filePath.join(workspace.laneDir, filename);
    if (mutation === 'delete') fileSystem.unlinkSync(candidatePath);
    else fileSystem.writeFileSync(candidatePath, 'Nội dung từ lane guarded');
    const options = {
      ['dataDir']: dataDirectory,
      ['mainDir']: projectDirectory,
      ['laneDir']: workspace.laneDir,
      projectHash: hashProjectRoot(fileSystem.realpathSync.native(projectDirectory)),
      ['runId']: 'hardening-guarded-' + mutation,
      guardedFileMutation: true,
    };
    const plan = computeThreeWayPlan({ ...options, baselineManifest: workspace.baselineManifest, allowlist: [filename] });
    const ownerBytes = Buffer.from('Nội dung Owner lưu ngay trước nhánh guarded ' + mutation);
    let injected = false;
    const result = executeThreeWayIntegration({
      ...options,
      plan,
      beforeFileMutation(relativePath, operation) {
        assert.equal(relativePath, filename);
        assert.equal(operation, mutation);
        fileSystem.writeFileSync(targetPath, ownerBytes);
        injected = true;
      },
    });
    assert.equal(injected, true);
    assert.deepEqual(fileSystem.readFileSync(targetPath), ownerBytes);
    assert.equal(result.results[0].status, 'SKIPPED_OWNER_MODIFIED');
    const journalBeforeRollback = readIntegrationJournal(options);
    assert.equal(journalBeforeRollback.records.filter((record) => record.type === 'CONFLICT_LATE_DRIFT').length, 1);
    const rollbackSummary = rollbackIntegrationRun(options);
    assert.equal(rollbackSummary.results[0].status, 'SKIPPED_OWNER_MODIFIED');
    assert.equal(readIntegrationJournal(options).rolledBack, true);
    assert.deepEqual(fileSystem.readFileSync(targetPath), ownerBytes);
  });
}

test('3.2A CTO R3/R5 + QA R4 probe WSL2 cấp trần 15s và chặn POL-02 trước byte đọc đầu tiên trên cả 3 đường đọc', async (testContext) => {
  let capturedTimeout = null;
  let capturedScript = '';
  const digest = 'a'.repeat(64);
  const result = await probeAntigravityWindowsSubsystemDistributionIdentity(
    { distributionName: 'Harness-ColdStart-Linux', linuxUser: 'pilot' },
    {
      async executeCommand(_executable, commandArguments, options) {
        capturedTimeout = options.timeout;
        capturedScript = commandArguments.at(-1) ?? '';
        return { exitCode: 0, stdout: Buffer.from(JSON.stringify({ identity_digest: digest, source: 'credential-user-scope' })) };
      },
    },
  );
  assert.equal(result.accountDigest, digest);
  assert.equal(capturedTimeout, 15_000);
  assert.match(capturedScript, /O_NOFOLLOW/u);
  assert.match(capturedScript, /os\.fstat/u);
  assert.match(capturedScript, /os\.path\.samestat/u);
  assert.doesNotMatch(capturedScript, /\.read_text\(/u);

  const probeScriptPath = fileURLToPath(new URL('../scripts/wsl/harness_wsl_identity_probe.py', import.meta.url));
  const pythonExecutable = process.platform === 'win32' ? 'python' : 'python3';
  const temporaryRoot = fileSystem.mkdtempSync(filePath.join(operatingSystem.tmpdir(), 'harness-wsl-probe-pol02-'));
  testContext.after(() => fileSystem.rmSync(temporaryRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

  /** Tạo cấu trúc HOME giả lập đủ cả 3 thư mục ứng viên và thư mục OAuth. */
  function createProbeHome(name) {
    const home = filePath.join(temporaryRoot, name);
    fileSystem.mkdirSync(filePath.join(home, '.gemini', 'antigravity-cli'), { recursive: true });
    fileSystem.mkdirSync(filePath.join(home, '.gemini', 'antigravity'), { recursive: true });
    fileSystem.mkdirSync(filePath.join(home, '.config', 'antigravity'), { recursive: true });
    fileSystem.mkdirSync(filePath.join(home, '.local', 'state', 'harness-wsl-pilot'), { recursive: true });
    return home;
  }

  /** Chạy trực tiếp script probe Python với HOME cô lập và trả mã thoát + đầu ra. */
  function runProbeWithHome(home) {
    return spawnSync(pythonExecutable, ['-B', probeScriptPath], {
      encoding: 'utf8',
      windowsHide: true,
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', HOME: home, USERPROFILE: home },
    });
  }

  /** Xác minh trực tiếp trong Python rằng os.read không hề được gọi khi đường dẫn trỏ cùng tệp OAuth. */
  function assertZeroDescriptorReadsOnForbiddenTarget(home) {
    const spyProgram = [
      'import importlib.util, os, sys',
      'spec = importlib.util.spec_from_file_location("probe_mod", sys.argv[1])',
      'module = importlib.util.module_from_spec(spec)',
      'spec.loader.exec_module(module)',
      'read_calls = 0',
      'original_read = os.read',
      'def tracked_read(fd, n):',
      '    global read_calls',
      '    read_calls += 1',
      '    return original_read(fd, n)',
      'os.read = tracked_read',
      'outcome = module.read_declared_identity_metadata()',
      'assert outcome is None, outcome',
      'assert read_calls == 0, read_calls',
      'print("ZERO_READ_VERIFIED")',
    ].join('\n');
    const spyRun = spawnSync(pythonExecutable, ['-B', '-c', spyProgram, probeScriptPath], {
      encoding: 'utf8',
      windowsHide: true,
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', HOME: home, USERPROFILE: home },
    });
    assert.equal(spyRun.status, 0, spyRun.stderr || spyRun.stdout);
    assert.match(spyRun.stdout, /ZERO_READ_VERIFIED/u);
  }

  // 1. Tương thích đầy đủ với cả 3 nguồn hợp lệ: verified-account.json, account_metadata.json và credential-user-scope.
  const validVerifiedHome = createProbeHome('valid-verified');
  const verifiedDigest = 'b'.repeat(64);
  fileSystem.writeFileSync(
    filePath.join(validVerifiedHome, '.local', 'state', 'harness-wsl-pilot', 'verified-account.json'),
    JSON.stringify({ identity_digest: verifiedDigest }),
  );
  const validVerifiedRun = runProbeWithHome(validVerifiedHome);
  assert.equal(validVerifiedRun.status, 0, validVerifiedRun.stderr);
  assert.deepEqual(JSON.parse(validVerifiedRun.stdout), { identity_digest: verifiedDigest, source: 'verified-account.json' });

  const validMetadataHome = createProbeHome('valid-metadata');
  fileSystem.writeFileSync(
    filePath.join(validMetadataHome, '.gemini', 'antigravity', 'account_metadata.json'),
    JSON.stringify({ email: 'Owner.Example@example.com' }),
  );
  const validMetadataRun = runProbeWithHome(validMetadataHome);
  assert.equal(validMetadataRun.status, 0, validMetadataRun.stderr);
  const expectedEmailDigest = createHash('sha256').update('owner.example@example.com', 'utf8').digest('hex');
  assert.deepEqual(JSON.parse(validMetadataRun.stdout), { identity_digest: expectedEmailDigest, source: 'account_metadata.json' });
  assert.doesNotMatch(validMetadataRun.stdout + validMetadataRun.stderr, /owner\.example@example\.com/iu);

  const validScopeHome = createProbeHome('valid-scope');
  fileSystem.writeFileSync(filePath.join(validScopeHome, '.gemini', 'antigravity-cli', 'antigravity-oauth-token'), 'fixture-token-value');
  fileSystem.writeFileSync(filePath.join(validScopeHome, '.config', 'antigravity', 'credential-user-scope'), 'valid_scope_0123456\n');
  const validScopeRun = runProbeWithHome(validScopeHome);
  assert.equal(validScopeRun.status, 0, validScopeRun.stderr);
  const expectedScopeDigest = createHash('sha256').update('agy-credential-user-scope:valid_scope_0123456', 'utf8').digest('hex');
  assert.deepEqual(JSON.parse(validScopeRun.stdout), { identity_digest: expectedScopeDigest, source: 'credential-user-scope' });
  assert.doesNotMatch(validScopeRun.stdout + validScopeRun.stderr, /fixture-token-value|valid_scope_0123456/u);

  // 2. Hardlink + symlink trên cả 3 đường đọc trỏ vào tệp OAuth (chứa JSON hợp lệ để chắc chắn không vượt qua nếu có đọc).
  const candidateRelativePaths = [
    ['verified', ['.local', 'state', 'harness-wsl-pilot', 'verified-account.json']],
    ['metadata', ['.gemini', 'antigravity', 'account_metadata.json']],
    ['scope', ['.config', 'antigravity', 'credential-user-scope']],
  ];
  for (const [label, relativeSegments] of candidateRelativePaths) {
    const hardlinkHome = createProbeHome('hardlink-' + label);
    const oauthPath = filePath.join(hardlinkHome, '.gemini', 'antigravity-cli', 'antigravity-oauth-token');
    const targetPath = filePath.join(hardlinkHome, ...relativeSegments);
    fileSystem.writeFileSync(oauthPath, label === 'scope' ? 'valid_shaped_token_12345' : JSON.stringify({ identity_digest: 'c'.repeat(64) }));
    fileSystem.linkSync(oauthPath, targetPath);
    const hardlinkRun = runProbeWithHome(hardlinkHome);
    assert.equal(hardlinkRun.status, 78, `hardlink ${label} must exit 78`);
    assert.equal(hardlinkRun.stdout.trim(), '');
    assertZeroDescriptorReadsOnForbiddenTarget(hardlinkHome);

    const symlinkHome = createProbeHome('symlink-' + label);
    const symlinkOauth = filePath.join(symlinkHome, '.gemini', 'antigravity-cli', 'antigravity-oauth-token');
    const symlinkTarget = filePath.join(symlinkHome, ...relativeSegments);
    fileSystem.writeFileSync(symlinkOauth, label === 'scope' ? 'valid_shaped_token_67890' : JSON.stringify({ identity_digest: 'd'.repeat(64) }));
    let symlinkCreated = false;
    try {
      fileSystem.symlinkSync(symlinkOauth, symlinkTarget);
      symlinkCreated = true;
    } catch {
      symlinkCreated = false;
    }
    if (symlinkCreated) {
      const symlinkRun = runProbeWithHome(symlinkHome);
      assert.equal(symlinkRun.status, 78, `symlink ${label} must exit 78`);
      assert.equal(symlinkRun.stdout.trim(), '');
      assertZeroDescriptorReadsOnForbiddenTarget(symlinkHome);
    }
  }

  // 3. Thiếu tệp OAuth -> nhánh credential-user-scope bị chặn fail-closed mã 78.
  const missingOauthHome = createProbeHome('missing-oauth');
  fileSystem.writeFileSync(filePath.join(missingOauthHome, '.config', 'antigravity', 'credential-user-scope'), 'valid_scope_9999999\n');
  const missingOauthRun = runProbeWithHome(missingOauthHome);
  assert.equal(missingOauthRun.status, 78);
  assert.equal(missingOauthRun.stdout.trim(), '');

  // 4. QA R6: PermissionError/OSError khi tra lstat đường OAuth -> fail-closed và os.read == 0 cho cả hai đường JSON.
  for (const [label, relativeSegments, payload] of [
    ['verified', ['.local', 'state', 'harness-wsl-pilot', 'verified-account.json'], JSON.stringify({ identity_digest: 'e'.repeat(64) })],
    ['metadata', ['.gemini', 'antigravity', 'account_metadata.json'], JSON.stringify({ email: 'blocked@example.com' })],
  ]) {
    const deniedHome = createProbeHome('oauth-lstat-denied-' + label);
    fileSystem.writeFileSync(filePath.join(deniedHome, ...relativeSegments), payload);
    const permissionDeniedProgram = [
      'import importlib.util, os, sys',
      'spec = importlib.util.spec_from_file_location("probe_mod", sys.argv[1])',
      'module = importlib.util.module_from_spec(spec)',
      'spec.loader.exec_module(module)',
      'read_calls = 0',
      'original_read = os.read',
      'original_lstat = os.lstat',
      'def tracked_read(fd, n):',
      '    global read_calls',
      '    read_calls += 1',
      '    return original_read(fd, n)',
      'def denied_lstat(path, *args, **kwargs):',
      '    if str(path).endswith("antigravity-oauth-token"):',
      '        raise PermissionError("simulated EACCES on oauth path")',
      '    return original_lstat(path, *args, **kwargs)',
      'os.read = tracked_read',
      'os.lstat = denied_lstat',
      'outcome = module.read_declared_identity_metadata()',
      'assert outcome is None, outcome',
      'assert read_calls == 0, read_calls',
      'print("FAIL_CLOSED_ZERO_READ_VERIFIED")',
    ].join('\n');
    const deniedRun = spawnSync(pythonExecutable, ['-B', '-c', permissionDeniedProgram, probeScriptPath], {
      encoding: 'utf8',
      windowsHide: true,
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', HOME: deniedHome, USERPROFILE: deniedHome },
    });
    assert.equal(deniedRun.status, 0, deniedRun.stderr || deniedRun.stdout);
    assert.match(deniedRun.stdout, /FAIL_CLOSED_ZERO_READ_VERIFIED/u);
  }
  assert.equal(fileSystem.existsSync(filePath.join(filePath.dirname(probeScriptPath), '__pycache__')), false);
});

test('F-01 loại Gmail WSL khỏi DB v29 trước khi ghi bản sao lưu nâng cấp', async (testContext) => {
  const legacyEmail = 'legacy.owner@gmail.com';
  const profileIdentifier = 'antigravity-wsl-legacy-fixture';
  const fixture = await createFixtureApplication(testContext, {},
    /** Tạo đúng schema hiện hành rồi lùi user_version để chạy đường sao lưu v29. */
    (dataDirectory) => {
      const database = openHarnessDatabase({ ['dataDir']: dataDirectory });
      try {
        database.db.prepare(`INSERT INTO account_profiles (profile_id, project_id, provider, auth_dir,
          physical_dir_key, workspace_type, fast_mode, priority, created_at_utc, display_label, status, auth_state)
          VALUES (?, 'global-account-pool', 'antigravity', ?, 'legacy-fixture', 'PERSONAL', 'off', 0, '2026-12-02', ?, 'DISABLED', 'UNBOUND')`)
          .run(profileIdentifier, filePath.join(dataDirectory, 'profiles', profileIdentifier), legacyEmail + ' (PRO)');
        database.db.exec('PRAGMA user_version = 29');
      } finally {
        database.close();
      }
      assert.equal(fileSystem.readFileSync(filePath.join(dataDirectory, 'harness_state.db')).includes(legacyEmail), true);
    });
  const backupDirectory = filePath.join(fixture.dataDirectory, 'backups');
  const backups = fileSystem.readdirSync(backupDirectory).filter((name) => /^harness_state\.v29-.*\.bak\.db$/u.test(name));
  assert.equal(backups.length, 1);
  const databasePath = filePath.join(fixture.dataDirectory, 'harness_state.db');
  const backupPath = filePath.join(backupDirectory, backups[0]);
  // So byte của cả bản sao trước migration và DB đang phục vụ sau migration.
  for (const inspectedPath of [backupPath, databasePath, databasePath + '-wal']) {
    if (inspectedPath.endsWith('-wal') && !fileSystem.existsSync(inspectedPath)) continue;
    assert.equal(fileSystem.readFileSync(inspectedPath).includes(legacyEmail), false, filePath.basename(inspectedPath));
  }
  for (const [inspectedPath, expectedVersion] of [[backupPath, 29], [databasePath, 30]]) {
    using database = new DatabaseSync(inspectedPath, { readOnly: true });
    assert.equal(database.prepare('PRAGMA user_version').get().user_version, expectedVersion);
    assert.equal(database.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.equal(database.prepare('SELECT display_label FROM account_profiles WHERE profile_id = ?')
      .get(profileIdentifier).display_label, 'Antigravity (Ô #1)');
  }
});

test('R03-01/14/16 chỉ chiếu Gmail và gói WSL vào hai GET Owner, giữ nhãn trung tính khi liên kết', async (testContext) => {
  const calls = [];
  let rejectConfigurationWrite = false;
  const fixture = await createFixtureApplication(testContext, {
    async discoverAccountsProbe() { return {}; },
    /** Làm lỗi đúng lượt ghi tệp binding của thao tác đổi nickname. */
    writeAntigravityBindingFile(dataDirectory, bindings) {
      if (rejectConfigurationWrite) throw new Error('fixture-binding-write');
      writeAntigravityWindowsSubsystemProfileFile(dataDirectory, bindings);
    },
    async executeAntigravityWindowsSubsystemCommand(executable, argumentsList) {
      calls.push(argumentsList);
      if (argumentsList[0] === '--list') return { stdout: Buffer.from(distributionListing, 'utf16le') };
      if (argumentsList.includes('/bin/ls') && argumentsList.includes('/home')) {
        return { stdout: Buffer.from('lost+found\nharness-pilot\n') };
      }
      if (argumentsList.includes('/usr/bin/timeout')) {
        const accountDigest = (argumentsList[1] === 'Work-Beta' ? 'b' : 'a').repeat(64);
        return { stdout: Buffer.from(JSON.stringify({ identity_digest: accountDigest })) };
      }
      if (argumentsList[1] === 'Work-Alpha') {
        return { stdout: Buffer.from(JSON.stringify({
          ok: true,
          email: 'owner.pro@gmail.com',
          plan_tier: 'Google AI Pro',
        })) };
      }
      return { stdout: Buffer.from(JSON.stringify({
        ok: true,
        email: 'owner.free@gmail.com',
        plan_tier: 'Antigravity Starter Quota',
      })) };
    },
    antigravityWindowsSubsystemChatFixture(registration) {
      return {
        async collect() { return { value: Buffer.from(JSON.stringify({ command: { data: { groups: [] } } })) }; },
        async listModels() { return { value: Buffer.from('gemini-4-neon\t' + registration.distributionName + '\n') }; },
        async resolveLinuxWorkingDirectory() { return { value: '/mnt/d/fixture-lane' }; },
      };
    },
  });
  const { request, projectIdentifier } = fixture;
  const inspectPath = environmentsPath + '/inspect';

  // Chưa bấm kiểm tra: GET chỉ liệt kê, không đánh thức distro Stopped.
  const initialList = await request(environmentsPath);
  assert.equal(initialList.status, 200);
  assert.equal(initialList.body.environments[0].accountEmail, null);
  assert.deepEqual(calls, [['--list', '--verbose']]);

  // Chưa xác thực bị chặn 401.
  assert.equal((await request(inspectPath, { method: 'POST', body: { distributionName: 'Work-Alpha' }, authenticated: false })).status, 401);

  // Chủ động kiểm tra Work-Alpha (Pro) và Work-Beta (Free).
  const inspectedPro = await request(inspectPath, {
    method: 'POST',
    body: { distributionName: 'Work-Alpha', ['projectId']: projectIdentifier },
  });
  assert.equal(inspectedPro.status, 200);
  assert.equal(inspectedPro.body.environment.detectedLinuxUser, 'harness-pilot');
  assert.equal(inspectedPro.body.environment.accountEmail, 'owner.pro@gmail.com');
  assert.equal(inspectedPro.body.environment.planTier, 'Google AI Pro');
  assert.equal(inspectedPro.body.environment.planBadge, 'PRO');

  const inspectedFree = await request(inspectPath, {
    method: 'POST',
    body: { distributionName: 'Work-Beta', ['projectId']: projectIdentifier },
  });
  assert.equal(inspectedFree.status, 200);
  assert.equal(inspectedFree.body.environment.accountEmail, 'owner.free@gmail.com');
  assert.equal(inspectedFree.body.environment.planBadge, 'FREE');

  // Lần GET kế tiếp trả lại metadata trong RAM mà không gọi lại python/ls.
  const callsBeforeSecondList = calls.length;
  const cachedList = await request(environmentsPath);
  assert.equal(cachedList.status, 200);
  assert.equal(calls.length, callsBeforeSecondList + 1);
  const alphaEntry = cachedList.body.environments.find((entry) => entry.distributionName === 'Work-Alpha');
  assert.equal(alphaEntry.accountEmail, 'owner.pro@gmail.com');
  assert.equal(alphaEntry.planBadge, 'PRO');

  // Gmail trong nhãn nhập tay bị từ chối trước khi tạo binding.
  const rejectedBinding = await request(bindingsPath, {
    method: 'POST',
    body: {
      distributionName: 'Work-Alpha',
      linuxUser: 'harness-pilot',
      label: 'owner.pro@gmail.com (PRO)',
      ['projectId']: projectIdentifier,
    },
  });
  assert.equal(rejectedBinding.status, 400);
  assert.equal(rejectedBinding.body.error, 'ERROR_ANTIGRAVITY_LABEL_CONTAINS_EMAIL');
  const bound = await request(bindingsPath, {
    method: 'POST', body: { distributionName: 'Work-Alpha', linuxUser: 'harness-pilot' },
  });
  assert.equal(bound.status, 201);
  assert.match(bound.body.profile.displayLabel, /^Antigravity \(Ô #[1-9][0-9]*\)$/u);
  assert.equal(bound.body.profile.accountEmail, undefined);
  const profileIdentifier = bound.body.profile.profileId;
  const profiles = await request('/api/account-profiles');
  const discovery = await request('/api/accounts/discovered');
  for (const profilesView of [profiles.body.profiles, discovery.body.registeredProfiles]) {
    const profile = profilesView.find((candidate) => candidate.profileId === profileIdentifier);
    assert.equal(profile.accountEmail, 'owner.pro@gmail.com');
    assert.equal(profile.planBadge, 'PRO');
  }
  assert.equal((await request('/api/accounts/discovered', { authenticated: false })).status, 401);
  const nonceEmail = 'owner.pro@gmail.com';
  for (const fileName of ['harness_state.db', 'harness_state.db-wal', 'antigravity-wsl-profiles.json']) {
    const candidatePath = filePath.join(fixture.dataDirectory, fileName);
    if (fileSystem.existsSync(candidatePath)) assert.equal(fileSystem.readFileSync(candidatePath).includes(nonceEmail), false);
  }
  assert.equal(readAntigravityWslUiCache(fixture.dataDirectory).get('work-alpha').accountEmail, nonceEmail);
  const nicknamePath = environmentsPath + '/nickname';
  assert.equal((await request(nicknamePath, {
    method: 'POST', body: { distributionName: 'Work-Alpha', nickname: 'Làm việc' },
  })).status, 200);
  assert.equal((await request('/api/account-profiles/update', {
    method: 'POST', body: { profileId: profileIdentifier, displayLabel: 'Tài khoản nhóm' },
  })).status, 200);
  assert.equal(readAntigravityWslUiCache(fixture.dataDirectory).get('work-alpha').nickname, 'Tài khoản nhóm');
  assert.equal(readAntigravityWindowsSubsystemProfileFile(fixture.dataDirectory)[0].label, 'Tài khoản nhóm');
  rejectConfigurationWrite = true;
  assert.equal((await request(nicknamePath, {
    method: 'POST', body: { distributionName: 'Work-Alpha', nickname: 'Chưa ghi xong' },
  })).status, 500);
  rejectConfigurationWrite = false;
  assert.equal(readAntigravityWslUiCache(fixture.dataDirectory).get('work-alpha').nickname, 'Tài khoản nhóm');
  assert.equal(readAntigravityWindowsSubsystemProfileFile(fixture.dataDirectory)[0].label, 'Tài khoản nhóm');
  const database = new DatabaseSync(filePath.join(fixture.dataDirectory, 'harness_state.db'), { readOnly: true });
  try {
    assert.equal(database.prepare('SELECT display_label FROM account_profiles WHERE profile_id = ?')
      .get(profileIdentifier).display_label, 'Tài khoản nhóm');
    assert.equal(database.prepare('SELECT count(*) AS total FROM audit_events WHERE instr(details_json, ?) > 0')
      .get(nonceEmail).total, 0);
    assert.equal(database.prepare('SELECT count(*) AS total FROM usage_probe_snapshots WHERE instr(payload_json, ?) > 0')
      .get(nonceEmail).total, 0);
    assert.equal(database.prepare('PRAGMA user_version').get().user_version, 30);
  } finally {
    database.close();
  }
  const longEmojiNickname = '😀'.repeat(61);
  const boundaryNickname = '😀'.repeat(40);
  // F-04: kiểm cùng giới hạn UTF-16 qua cả hai đường đổi tên, đối chiếu ba kho sau mỗi lượt.
  for (const [pathname, identity, field] of [
    [nicknamePath, { distributionName: 'Work-Alpha' }, 'nickname'],
    ['/api/account-profiles/update', { profileId: profileIdentifier }, 'displayLabel'],
  ]) {
    const previousNickname = readAntigravityWslUiCache(fixture.dataDirectory).get('work-alpha').nickname;
    const rejected = await request(pathname, { method: 'POST', body: { ...identity, [field]: longEmojiNickname } });
    assert.equal(rejected.status, 400);
    assert.equal(rejected.body.error, 'ERROR_INVALID_ANTIGRAVITY_NICKNAME');
    assert.equal(readAntigravityWslUiCache(fixture.dataDirectory).get('work-alpha').nickname, previousNickname);
    const accepted = await request(pathname, { method: 'POST', body: { ...identity, [field]: boundaryNickname } });
    assert.equal(accepted.status, 200);
    assert.equal(readAntigravityWslUiCache(fixture.dataDirectory).get('work-alpha').nickname, boundaryNickname);
    assert.equal(readAntigravityWindowsSubsystemProfileFile(fixture.dataDirectory)[0].label, boundaryNickname);
    using database = new DatabaseSync(filePath.join(fixture.dataDirectory, 'harness_state.db'), { readOnly: true });
    assert.equal(database.prepare('SELECT display_label FROM account_profiles WHERE profile_id = ?')
      .get(profileIdentifier).display_label, boundaryNickname);
  }
  assert.equal((await request(nicknamePath, {
    method: 'POST', body: { distributionName: 'Work-Alpha', nickname: '' },
  })).status, 200);
  assert.equal(readAntigravityWslUiCache(fixture.dataDirectory).get('work-alpha').nickname, null);
});

test('R03-02/14 verbose-only không gọi quiet và nickname kiểm Unicode, email, độ dài', async () => {
  const commands = [];
  const distributions = await discoverAntigravityWindowsSubsystemDistributions({
    verboseOnly: true,
    /** Giả lập danh sách không có dòng tên hoặc phiên bản. */
    async executeCommand(_executable, commandArguments) {
      commands.push(commandArguments);
      return { stdout: 'NAME STATE VERSION\n' };
    },
  });
  assert.deepEqual(distributions, []);
  assert.deepEqual(commands, [['--list', '--verbose']]);
  assert.deepEqual(validateAntigravityNickname('  Nhóm công việc  '),
    { valid: true, nickname: 'Nhóm công việc', errorCode: null });
  assert.equal(validateAntigravityNickname('  ').nickname, null);
  assert.equal(validateAntigravityNickname('Tên\n').valid, false);
  assert.equal(validateAntigravityNickname('Tên\u202E').valid, false);
  assert.equal(validateAntigravityNickname('a'.repeat(81)).valid, false);
  assert.equal(validateAntigravityNickname('a@b.example').errorCode, 'ERROR_ANTIGRAVITY_LABEL_CONTAINS_EMAIL');
});

test('R03-05 transport phân biệt CLI vắng, hết thời gian, kết quả hỏng và thiếu người dùng', async () => {
  const inputs = [
    [{ stdout: '{"ok":false,"has_antigravity_cli":false,"reason":"AGY_NOT_FOUND"}' }, 'AGY_NOT_FOUND', false],
    [{ stdout: '{"ok":false,"has_antigravity_cli":true,"reason":"NOT_SIGNED_IN"}' }, 'NOT_SIGNED_IN', true],
    [{ stdout: '{"ok":false,"has_antigravity_cli":true,"reason":"INSPECT_TIMEOUT"}' }, 'INSPECT_TIMEOUT', true],
    [{ exitCode: 'ETIMEDOUT' }, 'INSPECT_TIMEOUT', null],
    [{ stdout: '{invalid' }, 'INSPECT_PARSE_FAILED', null],
  ];
  for (const [result, reason, hasAntigravityCli] of inputs) {
    const inspection = await inspectAntigravityWindowsSubsystemDistribution(
      { distributionName: 'Fixture-Linux', linuxUser: 'owner' },
      { executeCommand: async () => result });
    assert.equal(inspection.reason, reason);
    assert.equal(inspection.hasAntigravityCli, hasAntigravityCli);
    assert.equal(inspection.accountEmail, null);
    assert.equal(Number.isFinite(Date.parse(inspection.inspectedAtUtc)), true);
  }
  const missingUser = await inspectAntigravityWindowsSubsystemDistribution(
    { distributionName: 'Fixture-Linux' }, { executeCommand: async () => ({ stdout: '' }) });
  assert.equal(missingUser.reason, 'LINUX_USER_NOT_FOUND');
  assert.equal(missingUser.hasAntigravityCli, null);
});

test('R03-03/07/08/12 Standby tạo ô tuần tự, bỏ qua tên trùng và bảo vệ Linux cá nhân', async (testContext) => {
  const created = [];
  const unregistered = [];
  let templateHasCli = false;
  const fixture = await createFixtureApplication(testContext, {
    /** Trả các loại không gian và ghi nhận tác dụng phụ giả. */
    async executeAntigravityWindowsSubsystemCommand(_executable, commandArguments) {
      if (commandArguments[0] === '--list') {
        const names = ['harness-agy-slot-1', 'Template-Linux', 'Personal-Linux', ...created];
        const listing = commandArguments[1] === '--quiet' ? names.join('\n') :
          names.map((name, index) => name + ' Stopped ' + (index === 0 ? '1' : '2')).join('\n');
        return { stdout: listing };
      }
      if (commandArguments[0] === '--unregister') {
        unregistered.push(commandArguments[1]);
        return { exitCode: 0 };
      }
      if (commandArguments.includes('/bin/ls')) return { stdout: 'owner\n' };
      const hasAntigravityCli = commandArguments[1] === 'Template-Linux' && templateHasCli;
      return { stdout: JSON.stringify({ ok: false, has_antigravity_cli: hasAntigravityCli,
        reason: hasAntigravityCli ? 'NOT_SIGNED_IN' : 'AGY_NOT_FOUND' }) };
    },
    /** Mô phỏng import, chỉ chấp nhận bản mẫu vừa được xác nhận. */
    async createAntigravityWindowsSubsystemDistribution({ sourceDistributionName, newDistributionName }) {
      assert.equal(sourceDistributionName, 'Template-Linux');
      created.push(newDistributionName);
    },
  });
  /** Gửi thao tác không kèm projectId để kiểm đường Standby. */
  const post = (suffix, body) => fixture.request(environmentsPath + suffix, { method: 'POST', body });
  const rejected = await post('/create', { auto: true });
  assert.equal(rejected.status, 400);
  assert.equal(rejected.body.error, 'ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_NO_TEMPLATE_AVAILABLE');
  assert.deepEqual(created, []);
  const protectedLinux = await post('/delete-distribution', {
    distributionName: 'Personal-Linux', confirmDistributionName: 'Personal-Linux',
  });
  assert.equal(protectedLinux.status, 400);
  assert.equal(protectedLinux.body.error, 'ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_PERSONAL_LINUX_PROTECTED');
  assert.deepEqual(unregistered, []);
  templateHasCli = true;
  assert.equal((await post('/inspect', { distributionName: 'Template-Linux' })).body.environment.hasAntigravityCli, true);
  // F-02: nguồn có cờ true cũ phải bị loại nếu CLI vừa bị gỡ.
  templateHasCli = false;
  const staleTemplate = await post('/create', { auto: true });
  assert.equal(staleTemplate.status, 400);
  assert.equal(staleTemplate.body.error, 'ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_NO_TEMPLATE_AVAILABLE');
  assert.equal(readAntigravityWslUiCache(fixture.dataDirectory).get('template-linux').hasAntigravityCli, false);
  assert.deepEqual(created, []);
  templateHasCli = true;
  assert.equal((await post('/inspect', { distributionName: 'Template-Linux' })).body.environment.hasAntigravityCli, true);
  const responses = await Promise.all([post('/create', { auto: true }), post('/create', { auto: true })]);
  assert.deepEqual(responses.map((response) => response.status), [200, 200]);
  assert.deepEqual(created, ['Harness-AGY-Slot-2', 'Harness-AGY-Slot-3']);
  for (const response of responses) {
    const entry = response.body.environments.find((environment) => environment.distributionName === response.body.distributionName);
    assert.equal(entry.inspectReason, 'NOT_SIGNED_IN');
    assert.equal(entry.accountEmail, null);
    assert.equal(entry.hasAntigravityCli, true);
  }
  const cachePath = filePath.join(fixture.dataDirectory, 'antigravity-wsl-ui-cache.json');
  fileSystem.writeFileSync(cachePath, '{"schemaVersion":2,"entries":{}}');
  assert.equal(readAntigravityWslUiCache(fixture.dataDirectory).size, 0);
  fileSystem.writeFileSync(cachePath, Buffer.alloc(1024 * 1024 + 1, 32));
  assert.equal(readAntigravityWslUiCache(fixture.dataDirectory).size, 0);
});

test('F-05 chừa chỗ trong cache trước tar và import, chỉ dọn tên đã biến mất', async (testContext) => {
  const names = Array.from({ length: 512 }, (_, index) => 'Fixture-Linux-' + (index + 1));
  const timestamp = new Date(fixtureTime).toISOString();
  const orphan = names.at(-1);
  for (const hasOrphan of [false, true]) {
    const liveNames = hasOrphan ? names.slice(0, -1) : [...names];
    const calls = [];
    let inventoryUnavailable = hasOrphan;
    const fixture = await createFixtureApplication(testContext, {
      /** Đi qua transport thật với argv WSL và archive giả. */
      async executeAntigravityWindowsSubsystemCommand(_executable, argumentsList, options) {
        if (argumentsList[0] === '--list') {
          if (inventoryUnavailable && argumentsList.includes('--quiet')) return { exitCode: 1 };
          const listing = argumentsList.includes('--quiet') ? liveNames.join('\n') :
            liveNames.map((name) => name + ' Stopped 2').join('\n');
          return { stdout: listing };
        }
        if (argumentsList.includes('/bin/ls')) return { stdout: 'owner\n' };
        if (argumentsList.includes('/bin/tar')) {
          calls.push('tar');
          fileSystem.writeSync(options.stdio[1], 'fixture archive without credentials');
          return { exitCode: 0 };
        }
        if (argumentsList[0] === '--import') {
          calls.push('import');
          liveNames.push(argumentsList[1]);
          return { exitCode: 0 };
        }
        return { stdout: '{"ok":false,"has_antigravity_cli":true,"reason":"NOT_SIGNED_IN"}' };
      },
    },
    /** Nạp 512 mục trước khi runtime đọc cache lúc khởi động. */
    (dataDirectory) => {
      const cache = new Map(names.map((distributionName) => [distributionName.toLowerCase(), {
        distributionName, detectedLinuxUser: 'owner', accountEmail: null, planTier: null, planBadge: 'UNKNOWN',
        hasAntigravityCli: true, inspectReason: 'NOT_SIGNED_IN', nickname: null, inspectedAtUtc: timestamp, updatedAtUtc: timestamp,
      }]));
      writeAntigravityWslUiCache(dataDirectory, cache);
    });
    /** Gửi auto-create và để transport dùng danh sách mock ở thời điểm gọi. */
    const create = () => fixture.request(environmentsPath + '/create', { method: 'POST', body: { auto: true } });
    if (hasOrphan) {
      assert.equal((await create()).status, 502);
      assert.equal(readAntigravityWslUiCache(fixture.dataDirectory).size, 512);
      assert.deepEqual(calls, []);
      inventoryUnavailable = false;
    }
    const response = await create();
    assert.equal(response.status, hasOrphan ? 200 : 400);
    assert.deepEqual(calls, hasOrphan ? ['tar', 'import'] : []);
    const cache = readAntigravityWslUiCache(fixture.dataDirectory);
    assert.equal(cache.size, 512);
    assert.equal(cache.has(orphan.toLowerCase()), !hasOrphan);
    if (hasOrphan) assert.equal(cache.has(response.body.distributionName.toLowerCase()), true);
    else assert.equal(response.body.error, 'ERROR_ANTIGRAVITY_UI_CACHE_FULL');
  }
});

test('R03-10/11 inspect đến muộn bị loại sau đăng xuất, đổi tài khoản và xóa', async (testContext) => {
  let pendingInspection = null;
  let signOutExitCode = 0;
  let unregisterExitCode = 2;
  let removed = false;
  const distributionName = 'Work-Alpha';
  const fixture = await createFixtureApplication(testContext, {
    /** Cho phép trả kết quả CLI cũ sau khi thao tác mới đã ghi xong. */
    async executeAntigravityWindowsSubsystemCommand(_executable, commandArguments) {
      if (commandArguments[0] === '--list') return { stdout: removed
        ? distributionListing.split('\r\n').filter((line) => !line.includes(distributionName)).join('\r\n')
        : distributionListing };
      if (commandArguments[0] === '--unregister') {
        if (unregisterExitCode === 0) removed = true;
        return { exitCode: unregisterExitCode };
      }
      if (commandArguments.includes('/bin/ls')) return { stdout: 'owner\n' };
      if (commandArguments.includes('--sign-out')) return { exitCode: signOutExitCode };
      const delayed = pendingInspection;
      if (delayed) {
        // Chỉ giữ lượt POST /inspect cũ. Lượt xác minh mới của delete phải được trả ngay.
        pendingInspection = null;
        delayed.started.resolve();
        await delayed.released.promise;
      }
      return { stdout: JSON.stringify({
        ok: true, has_antigravity_cli: true, email: 'late-account@example.test', plan_tier: 'Google AI Ultra',
      }) };
    },
    /** Giữ OAuth giả ở bước nhập mã cho tới khi test hủy qua API. */
    spawnAntigravityWindowsSubsystemSignIn() {
      const childProcess = new EventEmitter();
      childProcess.stdin = new PassThrough();
      childProcess.stdout = new PassThrough();
      /** Mô phỏng CLI thoát khi nhận tín hiệu hủy. */
      const finish = () => childProcess.emit('close', 1);
      childProcess.stdin.once('finish', finish);
      childProcess.kill = finish;
      queueMicrotask(() => childProcess.stdout.write(
        '{"event":"auth_url","url":"https://accounts.google.com/o/oauth2/v2/auth?state=fixture"}\n'));
      return childProcess;
    },
  });
  /** Gửi yêu cầu vòng đời qua HTTP bằng Owner fixture. */
  const post = (operation, body = {}) => fixture.request(environmentsPath + operation, {
    method: 'POST', body: { distributionName, ...body },
  });
  assert.equal((await post('/inspect')).body.environment.planBadge, 'ULTRA');
  assert.equal((await post('/nickname', { nickname: 'Ô thử' })).status, 200);
  /** Giữ phản hồi quét tới sau commit vòng đời và xác nhận backend bỏ dữ liệu cũ. */
  async function verifyStaleInspection(operation) {
    const delay = { started: Promise.withResolvers(), released: Promise.withResolvers() };
    pendingInspection = delay;
    const staleResponse = post('/inspect');
    await delay.started.promise;
    try {
      await operation();
    } finally {
      pendingInspection = null;
      delay.released.resolve();
    }
    const result = await staleResponse;
    assert.equal(result.status, 409);
    assert.equal(result.body.error, 'ERROR_ANTIGRAVITY_INSPECT_STALE');
  }
  await verifyStaleInspection(async () => { assert.equal((await post('/sign-out')).status, 200); });
  let cacheEntry = readAntigravityWslUiCache(fixture.dataDirectory).get('work-alpha');
  assert.equal(cacheEntry.accountEmail, null);
  assert.equal(cacheEntry.nickname, 'Ô thử');
  assert.equal((await post('/inspect')).status, 200);
  await verifyStaleInspection(async () => {
    const signIn = await post('/sign-in', { replaceExisting: true });
    assert.equal(signIn.status, 200);
    const cancelled = await fixture.request(environmentsPath + '/sign-in/cancel', {
      method: 'POST', body: { loginId: signIn.body.loginId },
    });
    assert.equal(cancelled.body.state, 'CANCELLED');
  });
  assert.equal(readAntigravityWslUiCache(fixture.dataDirectory).get('work-alpha').accountEmail, null);
  assert.equal((await post('/inspect')).status, 200);
  signOutExitCode = 2;
  assert.equal((await post('/sign-out')).status, 502);
  cacheEntry = readAntigravityWslUiCache(fixture.dataDirectory).get('work-alpha');
  assert.equal(cacheEntry.accountEmail, null);
  assert.equal(cacheEntry.planBadge, 'UNKNOWN');
  assert.equal(cacheEntry.inspectReason, 'INSPECT_TIMEOUT');
  assert.equal((await post('/inspect')).status, 200);
  assert.equal((await post('/delete-distribution', { confirmDistributionName: 'XOA' })).status, 400);
  assert.equal((await post('/delete-distribution', { confirmDistributionName: distributionName })).status, 502);
  cacheEntry = readAntigravityWslUiCache(fixture.dataDirectory).get('work-alpha');
  assert.equal(cacheEntry.accountEmail, null);
  assert.equal(cacheEntry.nickname, 'Ô thử');
  assert.equal((await post('/inspect')).status, 200);
  unregisterExitCode = 0;
  await verifyStaleInspection(async () => {
    assert.equal((await post('/delete-distribution', { confirmDistributionName: distributionName })).status, 200);
  });
  assert.equal(readAntigravityWslUiCache(fixture.dataDirectory).has('work-alpha'), false);
});

test('R03-01 khởi động ứng dụng lại giữ metadata đã quét và không đánh thức ô đang dừng', async (testContext) => {
  const fixture = await createFixtureApplication(testContext, {
    /** Chỉ trả list, user và kết quả statusLine cho lượt quét đầu. */
    async executeAntigravityWindowsSubsystemCommand(_executable, commandArguments) {
      if (commandArguments[0] === '--list') return { stdout: distributionListing };
      if (commandArguments.includes('/bin/ls')) return { stdout: 'owner\n' };
      return { stdout: '{"ok":true,"has_antigravity_cli":true,"email":"restart@example.test","plan_tier":"Google AI Pro"}' };
    },
  });
  assert.equal((await fixture.request(environmentsPath + '/inspect', {
    method: 'POST', body: { distributionName: 'Work-Alpha' },
  })).status, 200);
  await fixture.application.close();
  const commands = [];
  const restarted = createHarnessServer({
    repoRoot: fixture.projectDirectory, ['dataDir']: fixture.dataDirectory, expectedPassword: fixture.fixturePasscode,
    m32: {
      policyPath: fileURLToPath(new URL('../../../.agents/config/model-policy.json', import.meta.url)),
      authRoots: [filePath.join(fixture.dataDirectory, 'profiles')],
      /** Ghi argv để kiểm lần đọc cache chỉ gọi list. */
      async executeAntigravityWindowsSubsystemCommand(_executable, commandArguments) {
        commands.push(commandArguments);
        return { stdout: distributionListing };
      },
    },
  });
  try {
    const login = restarted.engine.login({ username: 'owner', password: fixture.fixturePasscode });
    const result = await restarted.engine.orchestrationRequest('antigravityWindowsSubsystemEnvironments', login.token, {});
    const environment = result.environments.find((entry) => entry.distributionName === 'Work-Alpha');
    assert.equal(environment.accountEmail, 'restart@example.test');
    assert.equal(environment.planBadge, 'PRO');
    assert.equal(environment.runtimeState, 'Stopped');
    assert.deepEqual(commands, [['--list', '--verbose']]);
  } finally {
    await restarted.close();
  }
});

test('UAT 3.2 tạo WSL2 qua tar loại credential trước import và dọn archive khi thành công hoặc lỗi', async (testContext) => {
  const calls = [];
  const createdDistributions = [];
  const fixture = await createFixtureApplication(testContext, {
    /** Ghi archive giả qua descriptor mà WSL thật sẽ dùng và kiểm thư mục đích tại ranh giới import. */
    async executeAntigravityWindowsSubsystemCommand(executable, commandArguments, options) {
      assert.match(executable, /wsl\.exe$/iu);
      assert.equal(options.shell, false);
      calls.push(commandArguments);
      if (commandArguments[0] === '--list') {
        const importedListing = createdDistributions.map((name) => `${name} Stopped 2\r\n`).join('');
        return { stdout: Buffer.from(distributionListing + importedListing, 'utf16le') };
      }
      if (commandArguments.includes('/bin/tar')) {
        fileSystem.writeSync(options.stdio[1], 'fixture clean root file system');
        if (commandArguments[1] === 'Work-Gamma') return { exitCode: 2 };
        return { exitCode: 0 };
      }
      assert.equal(commandArguments[0], '--import');
      const [, distributionName, installDirectory, archivePath] = commandArguments;
      assert.equal(filePath.dirname(installDirectory), filePath.join(fixture.dataDirectory, 'wsl-distros'));
      assert.equal(filePath.dirname(filePath.dirname(archivePath)), filePath.join(fixture.dataDirectory, 'wsl-exports'));
      assert.equal(fileSystem.readFileSync(archivePath, 'utf8'), 'fixture clean root file system');
      assert.deepEqual(commandArguments.slice(4), ['--version', '2']);
      if (distributionName === 'Import-Fails') return { exitCode: 1 };
      createdDistributions.push(distributionName);
      return { exitCode: 0 };
    },
  });
  const createPath = environmentsPath + '/create';
  const input = { sourceDistributionName: 'Work-Alpha', newDistributionName: 'Work-Fresh' };
  assert.equal((await fixture.request(createPath, { method: 'POST', body: input, authenticated: false })).status, 401);
  assert.equal((await fixture.request(createPath, { method: 'POST', body: input, authenticated: 'incorrect-bearer' })).status, 401);
  assert.deepEqual(calls, []);

  /** Gửi cấu hình tạo distro qua route đã xác thực. */
  const create = (overrides = {}) => fixture.request(createPath, { method: 'POST', body: { ...input, ...overrides } });
  assert.equal((await create({ newDistributionName: 'Docker-DesktopDemo' })).status, 400);
  assert.equal((await create({ newDistributionName: '../not-a-name' })).status, 400);
  assert.equal((await create({ sourceDistributionName: 'Legacy' })).status, 400);
  assert.equal((await create({ newDistributionName: 'work-beta' })).status, 409);
  const response = await create();
  assert.equal(response.status, 200);
  assert.equal(response.body.distributionName, 'Work-Fresh');
  assert.ok(response.body.environments.some((environment) => environment.distributionName === 'Work-Fresh' && environment.isWsl2));

  const archive = calls.find((commandArguments) => commandArguments.includes('/bin/tar'));
  assert.deepEqual(archive.slice(0, 6), ['--distribution', 'Work-Alpha', '--user', 'root', '--cd', '/']);
  assert.ok(archive.includes('--one-file-system'));
  assert.ok(archive.includes('--file=-'));
  assert.deepEqual(archive.filter((argument) => argument.startsWith('--exclude=')).slice(0, 12), [
    '--exclude=./home/*/.gemini', '--exclude=./home/*/.config/antigravity', '--exclude=./home/*/.local/state/harness-wsl-pilot',
    '--exclude=./root/.gemini', '--exclude=./root/.config/antigravity', '--exclude=./root/.local/state/harness-wsl-pilot',
    '--exclude=./tmp/*', '--exclude=./proc/*', '--exclude=./sys/*', '--exclude=./dev/*', '--exclude=./run/*', '--exclude=./mnt/*',
  ]);
  assert.equal(calls.some((commandArguments) => commandArguments.includes('--export')), false);
  assert.deepEqual(fileSystem.readdirSync(filePath.join(fixture.dataDirectory, 'wsl-exports')), []);
  assert.equal((await create()).status, 409);
  assert.equal((await create({ newDistributionName: 'Import-Fails' })).status, 502);
  const previousImports = calls.filter((commandArguments) => commandArguments[0] === '--import').length;
  assert.equal((await create({ sourceDistributionName: 'Work-Gamma', newDistributionName: 'Archive-Fails' })).status, 502);
  assert.equal(calls.filter((commandArguments) => commandArguments[0] === '--import').length, previousImports);
  assert.deepEqual(fileSystem.readdirSync(filePath.join(fixture.dataDirectory, 'wsl-exports')), []);
  assert.equal(fileSystem.readdirSync(filePath.join(fixture.dataDirectory, 'wsl-distros')).length, 1);
});

test('A02 agy 1.5.24 qua các màn onboarding trước và sau mã Google, chỉ xuất sự kiện đã lọc', () => {
  const helperPath = fileURLToPath(new URL('../scripts/wsl/harness_wsl_sign_in_account.py', import.meta.url));
  const pythonExecutable = process.platform === 'win32' ? 'python' : 'python3';
  // Chạy chính vòng lặp Python bằng dữ liệu PTY giả để dùng được trên Windows và Linux.
  const pythonProgram = String.raw`
import ast
from contextlib import redirect_stdout
import io
import json
from pathlib import Path
import stat
import sys
from types import SimpleNamespace
from unittest.mock import Mock

source = ast.parse(Path(sys.argv[1]).read_bytes())
replaced_modules = {"fcntl", "os", "pty", "pwd", "select", "signal", "termios"}
source.body = [
    statement for statement in source.body
    if not (isinstance(statement, ast.Import) and statement.names[0].name in replaced_modules)
]
helper = compile(source, sys.argv[1], "exec")
authorization_url = "https://accounts.google.com/o/oauth2/v2/auth?state=fixture"
terminal_descriptor = 50
input_descriptor = sys.stdin.fileno()
directory_descriptor = 60
initial_frames = [
    (terminal_descriptor, b"\x1b[2JSelect login method", {}),
    (terminal_descriptor, authorization_url.encode("ascii") + b"\r\n", {}),
    (input_descriptor, b'{"code":"fixture/code"}\n', {}),
]
theme_frame = (terminal_descriptor, b"Choose your color scheme", {})
terms_frame = (terminal_descriptor, b"Terms of Service & Data Use\r\n> [x] Yes, I agree", {})
done_frame = (terminal_descriptor, b"\r\n\x1b[32m[Done]\x1b[0m", {})
trust_frame = (terminal_descriptor, b"Do you trust the contents of this project? > Yes, I trust this folder", {})
scope_file = "credential-user-scope"
token_file = "antigravity-oauth-token"

def verify_sign_in(frames, expected_writes, expected_events, expected_status):
    transcript = iter(frames)
    current_frame = None
    versions = {token_file: 1}
    writes = []
    transcript_index = 0

    def select_ready(descriptors, *_):
        nonlocal current_frame, transcript_index
        current_frame = next(transcript)
        transcript_index += 1
        assert current_frame[0] in descriptors
        return [current_frame[0]], [], []

    def read_pipe(descriptor, _):
        assert descriptor in (terminal_descriptor, input_descriptor) and descriptor == current_frame[0]
        versions.update(current_frame[2])
        return current_frame[1]

    def open_directory(name, flags, **options):
        assert flags == 7
        assert name not in (scope_file, token_file)
        assert not options or options == {"dir_fd": directory_descriptor}
        return directory_descriptor

    def stat_session_file(name, **options):
        assert options == {"dir_fd": directory_descriptor, "follow_symlinks": False}
        assert name in (scope_file, token_file)
        if name not in versions:
            raise FileNotFoundError(name)
        version = versions[name]
        return SimpleNamespace(st_mode=stat.S_IFREG, st_size=1,
                               st_ino=1, st_mtime_ns=version, st_ctime_ns=version)

    namespace = {
        "__name__": "sign_in_fixture",
        "fcntl": SimpleNamespace(ioctl=Mock()),
        "os": SimpleNamespace(O_RDONLY=1, O_DIRECTORY=2, O_NOFOLLOW=4, open=open_directory,
                              stat=stat_session_file, read=read_pipe,
                              write=lambda descriptor, data: writes.append((transcript_index, descriptor, data)),
                              close=Mock(), killpg=Mock(), waitpid=Mock()),
        "pty": SimpleNamespace(fork=lambda: (51, terminal_descriptor)),
        "select": SimpleNamespace(select=select_ready),
        "signal": SimpleNamespace(SIGTERM=1, SIGINT=2, SIGHUP=3, SIGKILL=4, signal=Mock()),
        "termios": SimpleNamespace(TIOCSWINSZ=1),
    }
    exec(helper, namespace)
    with redirect_stdout(io.StringIO()) as standard_output:
        status = namespace["sign_in"](Path("/fixture"), Path("/fixture/agy"))
    assert status == expected_status, (status, writes)
    assert writes == [(index, terminal_descriptor, data) for index, data in expected_writes], writes
    assert [json.loads(line) for line in standard_output.getvalue().splitlines()] == expected_events

authorization_event = {"event": "auth_url", "url": authorization_url}
completed_event = {"event": "completed"}
# Mã vừa nhập đã tạo token, nhưng phải qua chọn màu, điều khoản và tin cậy mới có dấu phạm vi.
verify_sign_in(
    initial_frames[1:] + [
        (terminal_descriptor, b"Select login method\r\nUnfiltered terminal output", {token_file: 2}),
        theme_frame, terms_frame, done_frame, trust_frame,
        (terminal_descriptor, b"Ready", {scope_file: 1}),
    ],
    [(2, b"fixture/code\r"), (4, b"\r"), (6, b"\x1b[B\r"), (7, b"\r")],
    [authorization_event, completed_event], 0,
)
# Wizard cũng có thể xuất hiện trước URL. Lặp lại cùng lời nhắc sau mã không được gửi phím lần nữa.
verify_sign_in(
    [theme_frame, terms_frame, done_frame, trust_frame] + initial_frames +
    [theme_frame, terms_frame, done_frame, trust_frame, (terminal_descriptor, b"", {token_file: 2})],
    [(1, b"\r"), (3, b"\x1b[B\r"), (4, b"\r"), (5, b"\r"), (7, b"fixture/code\r")],
    [authorization_event, completed_event], 0,
)
# Token cũ, token đã đổi trước lúc gửi mã và token đổi khi chưa nộp mã đều không báo thành công.
exit_frame = (terminal_descriptor, b"", {})
for frames, writes in [
    (initial_frames + [exit_frame], [(1, b"\r"), (3, b"fixture/code\r")]),
    (initial_frames[:2] + [(terminal_descriptor, b"Awaiting code", {token_file: 2})] +
     initial_frames[2:] + [exit_frame], [(1, b"\r"), (4, b"fixture/code\r")]),
    (initial_frames[:2] + [(terminal_descriptor, b"", {token_file: 2})], [(1, b"\r")]),
]:
    verify_sign_in(frames, writes, [authorization_event], 1)
`;
  const result = spawnSync(pythonExecutable, ['-B', '-c', pythonProgram, helperPath],
    { encoding: 'utf8', timeout: 5_000, windowsHide: true });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '');
});

test('UAT 3.2 chỉ Owner mở Google OAuth, nộp mã, hủy, đăng xuất và xác nhận xóa đúng distro WSL2', async (testContext) => {
  const loginPath = environmentsPath + '/sign-in';
  const authorizationUrl = 'https://accounts.google.com/o/oauth2/v2/auth?state=fixture';
  const signedOutDistributions = new Set(['Work-Beta']);
  const removedDistributions = new Set();
  const childProcesses = [];
  const lifecycleEvents = [];
  const receivedCodes = [];
  let issueInvalidAuthorizationUrl = false;
  let pausedListing = null;
  let gammaHasCli = true;
  const fixture = await createFixtureApplication(testContext, {
    /** Lệnh fixture chỉ mô phỏng phản hồi WSL, việc gỡ binding vẫn đi qua SQLite và tệp cấu hình thật của fixture. */
    async executeAntigravityWindowsSubsystemCommand(executable, commandArguments, options) {
      assert.match(executable, /wsl\.exe$/iu);
      assert.equal(options.shell, false);
      const distributionName = commandArguments[1];
      if (commandArguments[0] === '--list') {
        const pendingListing = pausedListing;
        if (pendingListing) {
          pendingListing.started.resolve();
          await pendingListing.released.promise;
        }
        const listing = distributionListing.split('\r\n').filter((line) =>
          !removedDistributions.has(line.trim().split(/\s+/u).filter((word) => word !== '*')[0])).join('\r\n');
        return { stdout: Buffer.from(listing, 'utf16le') };
      }
      if (commandArguments[0] === '--unregister') {
        lifecycleEvents.push(['unregister', distributionName]);
        removedDistributions.add(distributionName);
        return { exitCode: 0 };
      }
      if (commandArguments.includes('/bin/ls')) return { stdout: Buffer.from('fixture-owner\n') };
      if (commandArguments.includes('--sign-out')) {
        assert.equal(commandArguments[3], 'fixture-owner');
        assert.ok(commandArguments.includes('/usr/bin/python3'));
        assert.ok(commandArguments.some((argument) => argument.includes('os.unlink') && argument.includes('credential-user-scope')));
        lifecycleEvents.push(['unlink', distributionName]);
        signedOutDistributions.add(distributionName);
        return { exitCode: 0 };
      }
      if (commandArguments.includes('/usr/bin/timeout')) {
        return { stdout: Buffer.from(JSON.stringify({ identity_digest: (distributionName === 'Work-Beta' ? 'b' : 'a').repeat(64) })) };
      }
      if (distributionName === 'Work-Gamma' && !gammaHasCli) {
        return { stdout: '{"ok":false,"has_antigravity_cli":false,"reason":"AGY_NOT_FOUND"}' };
      }
      if (signedOutDistributions.has(distributionName)) {
        return { stdout: Buffer.from(JSON.stringify({ ok: false, has_antigravity_cli: true, reason: 'NOT_SIGNED_IN' })) };
      }
      return { stdout: Buffer.from(JSON.stringify({
        ok: true, has_antigravity_cli: true, email: 'fixture-wsl@example.test', plan_tier: 'Google AI Pro',
      })) };
    },
    /** Tạo tiến trình OAuth giả với stdin thật để kiểm mã được gửi qua pipe và EOF kết thúc đúng tiến trình. */
    spawnAntigravityWindowsSubsystemSignIn(executable, commandArguments, options) {
      assert.match(executable, /wsl\.exe$/iu);
      assert.equal(options.shell, false);
      const distributionName = commandArguments[1];
      assert.deepEqual(commandArguments.slice(2, 10), ['--user', 'fixture-owner', '--cd', '/', '--exec', '/usr/bin/python3', '-B', '-c']);
      assert.match(commandArguments[10], /TIOCSWINSZ/u);
      lifecycleEvents.push(['spawn', distributionName]);
      const childProcess = new EventEmitter();
      childProcess.stdin = new PassThrough();
      childProcess.stdout = new PassThrough();
      let closed = false;
      /** Mô phỏng tiến trình đóng sau khi đã gửi sự kiện cuối cùng qua stdout. */
      function finish(exitCode) {
        if (closed) return;
        closed = true;
        if (exitCode === 0) {
          signedOutDistributions.delete(distributionName);
          childProcess.stdout.write(JSON.stringify({ event: 'completed' }) + '\n');
        }
        childProcess.stdout.end();
        lifecycleEvents.push(['stop', distributionName]);
        childProcess.emit('close', exitCode);
      }
      childProcess.stdin.on('data', (chunk) => { receivedCodes.push(JSON.parse(chunk.toString('utf8'))); });
      childProcess.stdin.once('finish', () => finish(1));
      childProcess.kill = () => finish(1);
      childProcesses.push({ finish });
      queueMicrotask(() => childProcess.stdout.write(JSON.stringify({ event: 'auth_url',
        url: issueInvalidAuthorizationUrl ? 'https://accounts.google.com.example.test/o/oauth2/auth' : authorizationUrl }) + '\n'));
      return childProcess;
    },
    /** Trả quota và mẫu model cục bộ để việc gắn hồ sơ không gọi CLI hoặc OAuth thật. */
    antigravityWindowsSubsystemChatFixture() {
      return {
        async collect() { return { value: Buffer.from(JSON.stringify({ command: { data: { groups: [] } } })) }; },
        async listModels() { return { value: Buffer.from('gemini-4-neon\tFixture\n') }; },
      };
    },
  });
  const { application, request, dataDirectory, fixturePasscode } = fixture;
  const signOutPath = environmentsPath + '/sign-out';
  const deletePath = environmentsPath + '/delete-distribution';
  const alpha = { distributionName: 'Work-Alpha' };
  const beta = { distributionName: 'Work-Beta' };
  const typedBeta = { ...beta, confirmDistributionName: beta.distributionName };
  /** Gửi POST lifecycle với Bearer fixture hoặc Bearer đã chọn cho ca từ chối. */
  const post = (pathname, body, authenticated = true) => request(pathname, { method: 'POST', body, authenticated });
  /** Lấy loginId từ phiên đã mở để đọc trạng thái qua GET. */
  const loginQuery = (loginIdentifier) => `${loginPath}?loginId=${loginIdentifier}`;
  const deniedRequests = [[loginPath, alpha], [loginPath + '/submit-code', { loginId: 'missing', authorizationCode: 'fixture' }],
    [loginPath + '/cancel', { loginId: 'missing' }], [signOutPath, alpha], [deletePath, typedBeta]];
  for (const authenticated of [false, 'incorrect-bearer']) {
    assert.equal((await request(loginQuery('missing'), { authenticated })).status, 401);
    for (const [pathname, body] of deniedRequests) assert.equal((await post(pathname, body, authenticated)).status, 401);
  }
  assert.deepEqual(lifecycleEvents, []);

  const inspected = await post(environmentsPath + '/inspect', alpha);
  assert.equal(inspected.body.environment.accountEmail, 'fixture-wsl@example.test');
  assert.equal((await post(loginPath, alpha)).status, 409);
  const started = await post(loginPath, { ...alpha, replaceExisting: true });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  const { loginId: loginIdentifier } = started.body;
  assert.equal(started.body.authorizationUrl, authorizationUrl);
  assert.equal(started.body.linuxUser, 'fixture-owner');
  assert.equal((await request(loginQuery(loginIdentifier))).body.state, 'WAITING_FOR_CODE');
  const anotherOwner = application.engine.login({ username: 'owner', password: fixturePasscode });
  assert.equal((await request(loginQuery(loginIdentifier), { authenticated: anotherOwner.token })).status, 404);
  assert.equal((await post(loginPath, alpha)).status, 409);
  const invalidCode = await post(loginPath + '/submit-code', { loginId: loginIdentifier, authorizationCode: 'code\r\n' });
  assert.equal(invalidCode.status, 400);
  assert.deepEqual(receivedCodes, []);
  const authorizationCode = 'fixture/code+value';
  const submitted = await post(loginPath + '/submit-code', { loginId: loginIdentifier, authorizationCode });
  assert.equal(submitted.status, 200);
  assert.equal(submitted.body.state, 'VERIFYING');
  assert.equal(submitted.body.authorizationUrl, null);
  assert.equal(submitted.body.environments.find((environment) => environment.distributionName === alpha.distributionName).accountEmail, null);
  assert.deepEqual(receivedCodes, [{ code: authorizationCode }]);
  assert.equal(JSON.stringify(submitted.body).includes(authorizationCode), false);
  childProcesses[0].finish(0);
  assert.equal((await request(loginQuery(loginIdentifier))).body.state, 'COMPLETED');

  assert.equal((await post(environmentsPath + '/inspect', beta)).body.environment.hasAntigravityCli, true);
  const cancelledAttempt = await post(loginPath, beta);
  const cancelled = await post(loginPath + '/cancel', { loginId: cancelledAttempt.body.loginId });
  assert.equal(cancelled.body.state, 'CANCELLED');
  assert.equal(cancelled.body.authorizationUrl, null);
  assert.deepEqual(lifecycleEvents.at(-1), ['stop', beta.distributionName]);
  issueInvalidAuthorizationUrl = true;
  assert.equal((await post(loginPath, beta)).status, 502);
  issueInvalidAuthorizationUrl = false;

  assert.equal((await post(bindingsPath, { ...alpha, linuxUser: 'fixture-owner' })).status, 201);
  const signedOut = await post(signOutPath, alpha);
  assert.equal(signedOut.status, 200);
  assert.equal(signedOut.body.distributionName, alpha.distributionName);
  assert.equal(signedOut.body.environments.find((environment) => environment.distributionName === alpha.distributionName).bindingId, null);
  assert.deepEqual(lifecycleEvents.at(-1), ['unlink', alpha.distributionName]);
  assert.deepEqual(readAntigravityWindowsSubsystemProfileFile(dataDirectory), []);
  assert.equal((await post(loginPath, alpha)).status, 200);
  assert.equal((await post(signOutPath, alpha)).status, 200);
  assert.deepEqual(lifecycleEvents.slice(-2), [['stop', alpha.distributionName], ['unlink', alpha.distributionName]]);

  assert.equal((await post(bindingsPath, { ...beta, linuxUser: 'fixture-owner' })).status, 201);
  const switchedAccount = await post(loginPath, { ...beta, replaceExisting: true });
  assert.equal(switchedAccount.status, 200);
  assert.deepEqual(lifecycleEvents.slice(-2), [['unlink', beta.distributionName], ['spawn', beta.distributionName]]);
  assert.deepEqual(readAntigravityWindowsSubsystemProfileFile(dataDirectory), []);
  assert.equal((await post(deletePath, { ...beta, confirmDistributionName: 'Work-Alpha' })).status, 400);
  assert.equal((await post(deletePath, { distributionName: 'docker-desktop-data', confirmDistributionName: 'docker-desktop-data' })).status, 400);
  assert.equal(removedDistributions.size, 0);
  const removed = await post(deletePath, typedBeta);
  assert.equal(removed.body.removedDistribution, beta.distributionName);
  assert.equal(removed.body.environments.some((environment) => environment.distributionName === beta.distributionName), false);
  assert.deepEqual(lifecycleEvents.slice(-2), [['stop', beta.distributionName], ['unregister', beta.distributionName]]);

  const gamma = { distributionName: 'Work-Gamma', linuxUser: 'fixture-owner' };
  assert.equal((await post(environmentsPath + '/inspect', gamma)).body.environment.hasAntigravityCli, true);
  assert.equal((await post(bindingsPath, gamma)).status, 201);
  // F-02: CLI bị gỡ sau bind. Lượt xóa phải giữ nguyên cấu hình và không chạy unregister.
  gammaHasCli = false;
  const previousBindings = readAntigravityWindowsSubsystemProfileFile(dataDirectory);
  const protectedGamma = await post(deletePath, { distributionName: gamma.distributionName, confirmDistributionName: gamma.distributionName });
  assert.equal(protectedGamma.status, 400);
  assert.equal(protectedGamma.body.error, 'ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_PERSONAL_LINUX_PROTECTED');
  assert.equal(removedDistributions.has(gamma.distributionName), false);
  assert.deepEqual(readAntigravityWindowsSubsystemProfileFile(dataDirectory), previousBindings);
  assert.equal(readAntigravityWslUiCache(dataDirectory).get('work-gamma').hasAntigravityCli, false);
  gammaHasCli = true;
  assert.equal((await post(deletePath, { distributionName: gamma.distributionName, confirmDistributionName: gamma.distributionName })).status, 200);
  assert.deepEqual(readAntigravityWindowsSubsystemProfileFile(dataDirectory), []);
  // F-03: một tài khoản khác còn Gmail trong danh sách khi phiên đang nộp mã bị thu hồi.
  const anotherEnvironment = await post(environmentsPath + '/inspect', { distributionName: 'Other-Account' });
  assert.equal(anotherEnvironment.body.environment.accountEmail, 'fixture-wsl@example.test');
  const revokedAttempt = await post(loginPath, alpha, anotherOwner.token);
  assert.equal(revokedAttempt.status, 200);
  const listing = { started: Promise.withResolvers(), released: Promise.withResolvers() };
  pausedListing = listing;
  const pendingSubmission = post(loginPath + '/submit-code', {
    loginId: revokedAttempt.body.loginId, authorizationCode: 'fixture/revoked',
  }, anotherOwner.token);
  try {
    await Promise.race([listing.started.promise, pendingSubmission.then(() => assert.fail('Phải chờ lượt liệt kê'))]);
    assert.equal(application.engine.logout(anotherOwner.token).ok, true);
  } finally {
    pausedListing = null;
    listing.released.resolve();
  }
  assert.deepEqual(await pendingSubmission, { status: 401, body: { ok: false, status: 401, error: 'UNAUTHORIZED' } });
  assert.equal((await post(loginPath, alpha)).status, 200);
  await application.close();
  assert.deepEqual(lifecycleEvents.at(-1), ['stop', alpha.distributionName]);
});

// Kiểm tự tách nhãn trung tính trùng nhau Antigravity (Ô #1) khi khởi động lại trên cả JSON lẫn SQLite (OL-2026-12-04-A16).
test('OL-2026-12-04-A16 · tự tách nhãn trung tính trùng nhau Antigravity (Ô #1) khi khởi động lại', async (testContext) => {
  const fixture = await createFixtureApplication(testContext, {}, (dataDirectory) => {
    const firstProfileDirectory = filePath.join(dataDirectory, 'profiles', 'antigravity-wsl-slot-a');
    const secondProfileDirectory = filePath.join(dataDirectory, 'profiles', 'antigravity-wsl-slot-b');
    fileSystem.mkdirSync(firstProfileDirectory, { recursive: true });
    fileSystem.mkdirSync(secondProfileDirectory, { recursive: true });
    writeAntigravityWindowsSubsystemProfileFile(dataDirectory, [
      {
        profileDirectory: firstProfileDirectory,
        distributionName: 'Harness-Antigravity-Test-A',
        linuxUser: 'harness-pilot',
        accountDigest: '1'.repeat(64),
        label: 'Antigravity (Ô #1)',
        usePackagedHelpers: true,
      },
      {
        profileDirectory: secondProfileDirectory,
        distributionName: 'Harness-AGY-Slot-1',
        linuxUser: 'harness-pilot',
        accountDigest: '2'.repeat(64),
        label: 'Antigravity (Ô #1)',
        usePackagedHelpers: true,
      },
    ]);
  });
  const normalizedBindings = readAntigravityWindowsSubsystemProfileFile(fixture.dataDirectory);
  assert.deepEqual(normalizedBindings.map((binding) => binding.label), [
    'Antigravity (Ô #1)',
    'Antigravity (Ô #2)',
  ]);
});

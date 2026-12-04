import assert from 'node:assert/strict';
import fileSystem from 'node:fs';
import fileSystemPromises from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import filePath from 'node:path';
import childProcess from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { PassThrough, Writable } from 'node:stream';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { createHarnessServer } from '../src/server.mjs';
import { openHarnessDatabase } from '../src/models/harness_database.mjs';
import { sha256, windows } from '../src/core/safe_file_system_operation.mjs';
import { loadModelPolicy, resolveDispatchFastMode, validateSlotWithPolicy } from '../src/core/model_policy.mjs';
import { openProfileBroker, inspectProcessIdentity } from '../src/core/profile_broker.mjs';
import { probeAgyUsageLive, probeCodexUsageLive } from '../src/core/usage_probes.mjs';
import { createEventStream } from '../src/models/orchestration/event_stream.mjs';
import { openStorageJanitor } from '../src/core/storage_janitor.mjs';
import { computeMerkleRevision, createIntegrationReceiptBridge, readPhysicalManifest, withProjectWriterLock } from '../src/core/integration_receipt_bridge.mjs';
import { createHarnessSupervisor } from '../src/core/harness_supervisor.mjs';
import { openWorkerSupervisor } from '../src/core/worker_supervisor.mjs';
import { runStartupDoctor } from '../src/core/startup_doctor.mjs';
import { computeThreeWayPlan, executeThreeWayIntegration } from '../src/core/three_way_synchronization.mjs';
import { assertNoPendingIntegration, rollbackIntegrationRun } from '../src/core/rollback_journal.mjs';
import { createIsolatedLaneWorkspace, hashProjectRoot } from '../src/core/workspace_isolation.mjs';
import { packageWindowsPortable } from '../scripts/package_windows.mjs';
import { captureWorkspaceFingerprint } from '../../../.agents/skills/agent-research/scripts/workspace_fingerprint.mjs';

const repoPolicy = (() => {
  let directory = filePath.dirname(fileURLToPath(import.meta.url));
  while (true) {
    const file = filePath.join(directory, '.agents', 'config', 'model-policy.json');
    if (fileSystem.existsSync(file)) return file;
    const parent = filePath.dirname(directory);
    if (parent === directory) return null;
    directory = parent;
  }
})();
// Trả trạng thái ALIVE cố định cho các ca không cần tiến trình thật.
const alwaysAlive = () => ({ status: 'ALIVE', startTimeMs: 1230 });
const day = 86400000;
const canon = fileSystem.realpathSync.native;

/**
 * Tạo gốc fixture tạm và đăng ký dọn thư mục, mặc định có dọn sau test.
 * @param {import('node:test').TestContext} t Ngữ cảnh test.
 * @param {object} [options] Tùy chọn cleanup, bật mặc định.
 * @returns {string} Đường dẫn thư mục fixture.
 */
function fixtureRoot(t, { cleanup = true } = {}) {
  const root = fileSystem.mkdtempSync(filePath.join(os.tmpdir(), 'ah-m32-tiếng-Việt-'));
  if (cleanup) t.after(() => fileSystem.rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  return root;
}

/**
 * Khởi động server HTTP loopback cùng Owner đăng nhập và helper gọi route.
 * @param {import('node:test').TestContext} t Ngữ cảnh test để đóng server và dọn dữ liệu.
 * @param {object|Function} [options={}] Cấu hình server hoặc hàm tạo cấu hình từ đường dẫn fixture.
 * @returns {Promise<object>} Server, token Owner và các helper HTTP.
 * @throws {Error} Khi server không nghe được hoặc đăng nhập thất bại.
 */
async function httpFixture(t, options = {}) {
  const base = fixtureRoot(t, { cleanup: false });
  const root = filePath.join(base, 'project');
  const dataDir = filePath.join(base, 'data');
  fileSystem.mkdirSync(root);
  const password = ['fixture', 'm32', 'owner'].join('-');
  const config = typeof options === 'function' ? options({ base, root, dataDir }) : options;
  const app = createHarnessServer({
    repoRoot: root, dataDir, expectedPassword: password, ...config,
  });
  t.after(async () => {
    await app.close();
    fileSystem.rmSync(base, { recursive: true, force: true, maxRetries: 5 });
  });
  const ready = once(app.server, 'listening');
  app.server.listen(0, '127.0.0.1');
  await ready;
  const url = 'http://127.0.0.1:' + app.server.address().port;
  /**
   * Đăng nhập Owner qua route fixture và trả token phiên.
   * @returns {Promise<string>} Bearer token của Owner.
   */
  async function login() {
    const response = await fetch(url + '/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'owner', password }),
    });
    const { token: ownerToken } = await response.json();
    return ownerToken;
  }
  const token = await login();
  assert.ok(token);
  return { root, base, dataDir, app, token, login, url,
    /**
     * Gọi route local bằng GET hoặc POST rồi trả status và JSON body.
     * @param {string} endpoint Đường dẫn route.
     * @param {object} [body] Dữ liệu POST; bỏ qua khi không truyền.
     * @param {object} [headers={}] Header bổ sung cho request.
     * @returns {Promise<{status: number, body: object}>} Mã HTTP và nội dung JSON.
     * @throws {Error} Khi request hoặc phân tích JSON thất bại.
     */
    async route(endpoint, body, headers = {}) {
    const res = await fetch(url + endpoint, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(5000),
    });
    return { status: res.status, body: await res.json() };
  } };
}

for (const [group, endpoint, input] of [
  ['Ca 17/19', '/api/account-profiles/usage', undefined],
  ['Ca 18/21', '/api/orchestration/status', undefined],
  ['Ca 22', '/api/storage/janitor', {}],
  ['Merkle', '/api/integration/candidate', { laneId: 'fixture', orchestratorGeneration: 0 }],
]) {
  test('G4 ' + group + ' · registered route fails closed when M3.2 is disabled', async (t) => {
    const { route } = await httpFixture(t);
    const result = await route(endpoint, input);
    assert.equal(result.status, 503, JSON.stringify(result.body));
    assert.equal(result.body.error, 'ERR_M32_NOT_CONFIGURED');
  });
}

test('G4 Doctor · startup diagnostics are available in legacy mode', async (t) => {
  const { root, route } = await httpFixture(t);
  fileSystem.writeFileSync(filePath.join(root, 'package.json'), '{}');
  const result = await route('/api/startup/doctor');
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(result.body.stack, 'Node');
  assert.deepEqual(result.body.tools.map(({ name }) => name), ['node', 'agy', 'codex', 'claude', 'git', 'cm']);
});

/**
 * Tạo WAL rollback bị ngắt khi ghi preimage rồi trả lại các đường dẫn để kiểm phục hồi.
 * @param {import('node:test').TestContext} t Ngữ cảnh test quản lý fixture tạm.
 * @returns {object} Tệp Main, temp, options và helper đọc WAL.
 * @throws {AssertionError} Nếu rollback không dừng tại điểm fixture đặt.
 */
function interruptedRollback(t) {
  const root = fixtureRoot(t);
  const mainDir = filePath.join(root, 'main');
  const dataDir = filePath.join(root, 'data');
  fileSystem.mkdirSync(mainDir);
  const rel = 'file.txt';
  const file = filePath.join(mainDir, rel);
  const original = Buffer.from('before bytes');
  const prefix = original.subarray(0, 4);
  fileSystem.writeFileSync(file, original);
  const workspace = createIsolatedLaneWorkspace({ dataDir, projectRoot: mainDir, laneId: 'test' });
  fileSystem.writeFileSync(filePath.join(workspace.laneDir, rel), 'after bytes');
  const options = { ...workspace, mainDir, dataDir, runId: 'recover' };
  options.plan = computeThreeWayPlan(options);
  const { journalPath } = executeThreeWayIntegration(options);
  // Đọc WAL fixture thành các bản ghi JSON theo dòng.
  const records = () => fileSystem.readFileSync(journalPath, 'utf8').trim().split('\n').map(JSON.parse);
  const open = fileSystem.openSync;
  const write = fileSystem.writeSync;
  const unlink = fileSystem.unlinkSync;
  let tempPath;
  let tempFd;
  t.mock.method(fileSystem, 'openSync', (target, flags, mode) => {
    const fd = open(target, flags, mode);
    if (flags === 'wx' && filePath.dirname(target) === mainDir && filePath.basename(target).startsWith('.ah_tmp__')) {
      tempPath = target;
      tempFd = fd;
    }
    return fd;
  });
  t.mock.method(fileSystem, 'writeSync', (fd, ...args) => {
    if (fd === tempFd) {
      write(fd, prefix);
      throw Object.assign(new Error('interrupted preimage write'), { code: 'EIO' });
    }
    return write(fd, ...args);
  });
  t.mock.method(fileSystem, 'unlinkSync', (target) => {
    if (target === tempPath) throw Object.assign(new Error('interrupted cleanup'), { code: 'EIO' });
    return unlink(target);
  });
  try {
    assert.throws(() => rollbackIntegrationRun(options), { code: 'ERR_ROLLBACK_INTERRUPTED' });
  } finally {
    t.mock.restoreAll();
  }
  assert.deepEqual(fileSystem.readFileSync(tempPath), prefix);
  return { root, file, tempPath, prefix, options, journalPath, records };
}

test('G4 RK-030 · preserves a same-name same-prefix temp with a foreign inode', (t) => {
  const { root, file, tempPath, prefix, options, records } = interruptedRollback(t);
  fileSystem.renameSync(tempPath, filePath.join(root, 'original-inode'));
  fileSystem.writeFileSync(tempPath, prefix, { flag: 'wx' });
  assert.throws(() => rollbackIntegrationRun(options), (error) =>
    error.code === 'ERR_ROLLBACK_INTERRUPTED' && error.cause?.code === 'ERR_FS_UNSAFE_PATH');
  assert.deepEqual(fileSystem.readFileSync(tempPath), prefix);
  assert.equal(fileSystem.readFileSync(file, 'utf8'), 'after bytes');
  assert.notEqual(records().at(-1).type, 'RUN_ROLLED_BACK');
  assert.throws(() => assertNoPendingIntegration({ ...options, runId: 'other' }),
    { code: 'ERR_INTEGRATION_INTERRUPTED' });
});

/**
 * Tạo các thư mục hồ sơ rồi trả đường dẫn vật lý chuẩn theo từng tên.
 * @param {string} base Gốc chứa các thư mục hồ sơ.
 * @param {...string} names Tên thư mục cần tạo.
 * @returns {Record<string, string>} Bản đồ tên sang đường dẫn thực.
 */
function createAuth(base, ...names) {
  return Object.fromEntries(names.map((name) => {
    const dir = filePath.join(base, name);
    fileSystem.mkdirSync(dir, { recursive: true });
    return [name, canon(dir)];
  }));
}

/**
 * Thay spawn bằng fixture và khôi phục hàm gốc sau khi test kết thúc.
 * @param {import('node:test').TestContext} t Ngữ cảnh test quản lý mock.
 * @param {Function} implementation Hàm nhận lệnh spawn và tạo tiến trình giả.
 * @returns {void}
 */
function installSpawnFixture(t, implementation) {
  const native = childProcess.spawn;
  t.mock.method(childProcess, 'spawn', (exe, args, options) => implementation(exe, args, options, native));
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
}

// Ghi CLI fixture với các phản hồi và lỗi mà ca probe cần mô phỏng.
function cliFixture(file) {
  fileSystem.writeFileSync(file, [
    'import fileSystem from "node:fs";',
    'import { spawn } from "node:child_process";',
    'import readline from "node:readline";',
    'const [mode, behavior, log, ...args] = process.argv.slice(2);',
    'const reset = "2027-12-30T17:00:00Z";',
    'fileSystem.appendFileSync(log, JSON.stringify({ cwd: process.cwd(), args, codexHome: process.env.CODEX_HOME,',
    '  claudeDir: process.env.CLAUDE_CONFIG_DIR, canary: process.env.HARNESS_M32_CANARY }) + "\\n");',
    'if (behavior === "timeout") setInterval(() => {}, 1000);',
    'else if (behavior === "tree") {',
    '  const grandchild = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", windowsHide: true });',
    '  fileSystem.appendFileSync(log, JSON.stringify({ grandchild: grandchild.pid }) + "\\n");',
    '  setInterval(() => {}, 1000);',
    '} else if (behavior === "cap") {',
    '  process.stderr.write("x".repeat(300000)); process.stdout.write("y".repeat(300000));',
    '} else if (behavior === "invalid") process.stdout.write("{broken");',
    'else if (behavior === "nonzero") process.exitCode = 9;',
    'else if (mode === "agy") process.stdout.write(JSON.stringify({ label: "Tiếng Việt",',
    '  quota: [{ id: "gemini-5h", remaining_fraction: 0, reset_time: "2027-12-31T00:00:00+07:00" },',
    '    { id: "gemini-weekly", remaining_fraction: 0.25, reset_time: reset }], noisyAccount: "quota@example.invalid" }));',
    'else {',
    '  const cli = readline.createInterface({ input: process.stdin });',
    '  for await (const line of cli) {',
    '    const request = JSON.parse(line);',
    '    if (request.method === "initialize") console.log(JSON.stringify({ id: request.id, result: {} }));',
    '    if (request.method === "account/read") console.log(JSON.stringify({ id: request.id, result: { account: {',
    '      planType: behavior === "personal" ? "plus" : "team", email: "quota@example.invalid" } } }));',
    '    if (request.method === "account/rateLimits/read" && behavior === "rate-limit") {',
    '      console.log(JSON.stringify({ id: request.id, error: { code: 429 } }));',
    '      continue;',
    '    }',
    '    if (request.method === "account/rateLimits/read") console.log(JSON.stringify({ id: request.id, result: {',
    '      rateLimits: { primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: Date.parse(reset) / 1000 },',
    '        secondary: { usedPercent: 52, windowDurationMins: 10080, resetsAt: Date.parse(reset) / 1000 } } } }));',
    '  }',
    '}',
  ].join('\n'));
}

test('Ca 17 · native AGY and Codex argv, isolated workspace, zero quota, single flight and TTL', async (t) => {
  const root = fixtureRoot(t);
  const dirs = createAuth(root, 'agy tiếng Việt', 'codex tiếng Việt');
  const file = filePath.join(root, 'CLI fixture.mjs');
  const log = filePath.join(root, 'probe-observations.jsonl');
  const policy = loadModelPolicy({ policyPath: repoPolicy });
  cliFixture(file);
  let current = Date.parse('2026-12-30T00:00:00Z');
  // Trả thời điểm giả để kiểm hạn dùng và lần làm mới quota.
  const now = () => current;
  const agyOptions = { authDir: dirs['agy tiếng Việt'], policy, executable: process.execPath,
    executableArgs: [file, 'agy', 'live', log], now };
  const codexOptions = { authDir: dirs['codex tiếng Việt'], policy, executable: process.execPath,
    executableArgs: [file, 'codex', 'live', log], now, workspaceType: 'BUSINESS' };
  const results = await Promise.all([probeAgyUsageLive(agyOptions), probeAgyUsageLive(agyOptions), probeCodexUsageLive(codexOptions)]);
  assert.deepEqual(results[0], results[1]);
  assert.equal(results[0].probeStatus, 'LIVE', results[0].reason);
  assert.equal(results[0].windows['5h'].remainingPct, 0);
  assert.equal(results[0].windows['7d'].remainingPct, 25);
  assert.equal(results[0].windows['5h'].resetAtUtc, '2027-12-30T17:00:00.000Z');
  assert.equal(results[2].probeStatus, 'LIVE', results[2].reason);
  assert.equal(results[2].windows['5h'].remainingPct, 0);
  assert.equal(results[2].windows['7d'].remainingPct, 48);
  assert.equal(JSON.stringify(results).includes('quota@example.invalid'), false);
  assert.equal((await probeCodexUsageLive({ ...codexOptions, workspaceType: 'PERSONAL' })).reason, 'WORKSPACE_MISMATCH');
  current += 59999;
  assert.deepEqual(await probeAgyUsageLive(agyOptions), results[0]);
  current++;
  const refreshed = await probeAgyUsageLive(agyOptions);
  assert.notEqual(refreshed.observedAtUtc, results[0].observedAtUtc);
  const observations = fileSystem.readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(observations.length, 3);
  const antigravity = observations.filter((entry) => entry.args[0] === 'usage');
  assert.deepEqual(antigravity.map((entry) => entry.args), Array(2).fill(['usage', '--output-format', 'json']));
  assert.deepEqual(antigravity.map((entry) => canon(entry.cwd)), Array(2).fill(dirs['agy tiếng Việt']));
  const codex = observations.find((entry) => entry.args[0] === 'app-server');
  assert.equal(canon(codex.cwd), dirs['codex tiếng Việt']);
  assert.equal(codex.codexHome, dirs['codex tiếng Việt']);
  assert.equal(codex.claudeDir, undefined);
  assert.equal(antigravity[0].codexHome, undefined);
});

test('Ca 17 · malformed, timeout, exit and combined output cap return UNKNOWN', async (t) => {
  const root = fixtureRoot(t);
  const file = filePath.join(root, 'CLI fixture.mjs');
  cliFixture(file);
  const policy = loadModelPolicy({ policyPath: repoPolicy });
  for (const [input, reason] of [['invalid', 'INVALID_RESPONSE'], ['timeout', 'TIMEOUT'], ['nonzero', 'EXIT_NONZERO'], ['cap', 'OUTPUT_LIMIT']]) {
    const dir = createAuth(root, input)[input];
    const usage = await probeAgyUsageLive({ authDir: dir, policy, executable: process.execPath,
      executableArgs: [file, 'agy', input, filePath.join(root, 'trace.jsonl')], timeoutMs: input === 'timeout' ? 250 : 4000 });
    assert.equal(usage.probeStatus, 'UNKNOWN');
    assert.equal(usage.reason, reason);
    assert.deepEqual(usage.windows, { '5h': null, '7d': null });
  }
});

test('Ca 17 · timeout cleans the real Windows child tree', async (t) => {
  if (!windows) { t.skip('Windows process-tree fixture'); return; }
  const root = fixtureRoot(t);
  const file = filePath.join(root, 'CLI fixture.mjs');
  const log = filePath.join(root, 'process-log.jsonl');
  const { auth } = createAuth(root, 'auth');
  const policy = loadModelPolicy({ policyPath: repoPolicy });
  cliFixture(file);
  let uncertain = false;
  let probePid;
  const result = await probeAgyUsageLive({ authDir: auth, policy, executable: process.execPath, timeoutMs: 1500,
    executableArgs: [file, 'agy', 'tree', log], /* Ghi PID và thời điểm khởi chạy để ca thử kiểm tra cây tiến trình sau timeout. */
    onSpawn: (processPid, processStartTimeMilliseconds) => {
      probePid = processPid;
      assert.ok(Number.isSafeInteger(processStartTimeMilliseconds) && processStartTimeMilliseconds > 0);
    },
    /* Ghi nhận cleanup chưa chắc chắn để assertion phân biệt trạng thái. */ onUncertainCleanup: () => { uncertain = true; } });
  assert.equal(result.reason, 'TIMEOUT');
  const { grandchild } = fileSystem.readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse).at(-1);
  t.diagnostic(JSON.stringify({ probePid, grandchild }));
  assert.equal(uncertain, false);
  assert.equal(inspectProcessIdentity(probePid).status, 'DEAD');
  assert.equal(inspectProcessIdentity(grandchild).status, 'DEAD');
});

test('Ca 19 · policy presets, hard pins, Argon fallback, Fast cutoff and Custom template', (t) => {
  const policy = loadModelPolicy({ policyPath: repoPolicy });
  const presets = ['harness-default', 'claude-codex-hybrid', 'all-codex', 'all-claude'];
  assert.deepEqual(Object.keys(policy.presets), presets);
  assert.equal(policy.defaultPreset, 'harness-default');
  const cutoff = Date.parse('2026-12-31T17:00:00Z');
  const beforeSunset = Date.parse('2026-11-29T14:00:00Z');
  // Gọi kiểm tra slot với policy và thời điểm mặc định của fixture.
  const check = (slot, options = {}) => validateSlotWithPolicy({ policy, slot, nowUtcMs: beforeSunset, ...options });
  for (const presetId of presets) {
    for (const [role, tuple] of Object.entries(policy.presets[presetId].roles)) {
      const result = check({ role, ...tuple }, { presetId });
      assert.deepEqual(result, { role, provider: tuple.provider, model: tuple.model, effort: tuple.effort, workerCount: 1 });
    }
  }
  const codex = { provider: 'codex', model: 'gpt-6.2-sol', effort: 'high' };
  const argon = { role: 'PLANNER', provider: 'antigravity', model: 'gemini-4-argon', effort: 'medium' };
  assert.equal(check({ role: 'ORCHESTRATOR', provider: 'antigravity', model: 'gemini-4-carbon', effort: 'high' }).model, 'gemini-4-carbon');
  const lockedPolicyFixture = structuredClone(policy);
  lockedPolicyFixture.providers.antigravity.models['gemini-4-carbon'].ownerLocked = true;
  assert.throws(() => check({ role: 'ORCHESTRATOR', provider: 'antigravity', model: 'gemini-4-carbon', effort: 'high' }, { policy: lockedPolicyFixture }),
    { code: 'ERR_POLICY_OWNER_LOCKED' });
  assert.throws(() => check({ role: 'LEAD', ...codex, effort: 'xhigh', workerCount: 2 }),
    { code: 'ERR_FANOUT_REQUIRES_SOL_HIGH' });
  assert.equal(check({ role: 'EXECUTOR', ...codex, effort: 'medium' }).effort, 'medium');
  assert.equal(check({ role: 'RESEARCHER', ...codex }).role, 'RESEARCHER');
  assert.equal(check({ role: 'MAINTAINER', provider: 'antigravity', model: 'gemini-4-neon', effort: 'high' }).role, 'MAINTAINER');
  assert.throws(() => check({ role: 'COMMENTER', ...codex }), { code: 'ERR_POLICY_ROLE_FORBIDDEN' });
  assert.throws(() => check({ role: 'CTO', provider: 'claude', model: 'claude-opus-5.5', effort: 'max' }), { code: 'ERR_POLICY_BANNED' });
  assert.throws(() => check({ role: 'COMMENTER', provider: 'antigravity', model: 'gemini-4-hydrogen', effort: 'low' }),
    { code: 'ERR_POLICY_EFFORT_FORBIDDEN' });
  assert.throws(() => check(argon, { nowUtcMs: cutoff }), { code: 'ERR_POLICY_MODEL_SUNSET' });
  assert.deepEqual(check(argon, { nowUtcMs: cutoff, autoFallbackSunset: true }), {
    role: 'PLANNER', provider: 'antigravity', model: 'gemini-4-neon', effort: 'xhigh', workerCount: 1, sunsetFallbackApplied: true,
  });
  assert.equal(check({ role: 'LEAD_UI', ...codex }).role, 'LEAD_UI');
  for (const [provider, workspaceType, profileFastMode, offset, enabled] of [
    ['codex', 'BUSINESS', 'auto_promo', -1, true], ['codex', 'BUSINESS', 'auto_promo', 0, false],
    ['codex', 'BUSINESS', 'auto_promo', 1, false], ['codex', 'PERSONAL', 'auto_promo', -1, false],
    ['codex', 'PERSONAL', 'always_on', 1, true], ['codex', 'BUSINESS', 'off', -1, false],
    ['claude', 'BUSINESS', 'always_on', -1, false],
  ]) {
    const mode = resolveDispatchFastMode({ provider, workspaceType, profileFastMode, policy, nowUtcMs: cutoff + offset });
    assert.equal(mode.enabled, enabled);
    assert.equal(mode.configValue, enabled ? 'fast' : null);
    assert.equal(mode.evaluatedAtUtc, new Date(cutoff + offset).toISOString());
  }
  const custom = { id: 'my-agent', displayName: 'Agent', cli: process.execPath, modelFlag: '--model', effortFlag: '--effort',
    profileEnv: 'MY_AGENT_HOME', usageCommand: ['usage', '--json'], models: { 'custom-model': { roles: ['TESTER'] } } };
  const template = { ...custom, efforts: ['high'] };
  const extended = loadModelPolicy({ policyPath: repoPolicy, customProviders: [custom], customAllowlist: [template] });
  assert.equal(extended.providers['my-agent'].cli, canon(process.execPath));
  assert.equal(check({ role: 'TESTER', provider: 'my-agent', model: 'custom-model', effort: 'high' }, { policy: extended }).workerCount, 1);
  for (const modified of [{ ...custom, shell: true }, { ...custom, profileFlag: '--model' },
    { ...custom, profileEnv: 'CODEX_HOME' }, { ...custom, modelFlag: '--rewritten' }]) {
    assert.throws(() => loadModelPolicy({ policyPath: repoPolicy, customProviders: [modified], customAllowlist: [template] }),
      { code: 'ERR_CUSTOM_PROVIDER_NOT_ALLOWED' });
  }
  const root = fixtureRoot(t);
  const malformed = filePath.join(root, 'policy.json');
  fileSystem.writeFileSync(malformed, JSON.stringify({ ...policy, defaultPreset: 'missing' }));
  assert.throws(() => loadModelPolicy({ policyPath: malformed }), { code: 'ERR_MODEL_POLICY_INVALID' });
  const legacyFile = filePath.join(root, 'legacy-policy.json');
  const { 'harness-default': defaultPreset, ...otherPresets } = policy.presets;
  fileSystem.writeFileSync(legacyFile, JSON.stringify({ ...policy, defaultPreset: 'do-an-3-default',
    presets: { 'do-an-3-default': { ...defaultPreset, label: 'Do an 3 Default (Gemini + Codex)' }, ...otherPresets },
  }));
  const legacyPolicy = loadModelPolicy({ policyPath: legacyFile });
  assert.deepEqual(legacyPolicy.presets, policy.presets);
  assert.equal(legacyPolicy.defaultPreset, policy.defaultPreset);
  assert.deepEqual(check({ role: 'EXECUTOR', ...codex }, { policy: legacyPolicy, presetId: 'do-an-3-default' }),
    check({ role: 'EXECUTOR', ...codex }));
  const commenter = { role: 'COMMENTER', provider: 'antigravity', model: 'gemini-4-hydrogen', effort: 'xhigh' };
  const projectPolicy = structuredClone(legacyPolicy);
  projectPolicy.presets['harness-default'].hardPins = {
    ...(projectPolicy.presets['harness-default'].hardPins ?? {}),
    COMMENTER: {
      ...commenter, effort: 'high', appliesTo: 'unity-csharp-only',
    },
  };
  assert.equal(check(commenter, { policy: projectPolicy }).effort, 'xhigh');
  assert.throws(() => check(commenter, { policy: projectPolicy, scope: 'unity' }), { code: 'ERR_POLICY_HARD_PIN' });
  assert.throws(() => check(commenter, { policy: projectPolicy, scope: 'unity-csharp-only' }), { code: 'ERR_POLICY_HARD_PIN' });
});

test('Researcher fingerprints plain folders and Git worktrees without losing pending edits', async (t) => {
  const root = fixtureRoot(t);
  const source = filePath.join(root, 'đổi tên có khoảng trắng.txt');
  fileSystem.writeFileSync(source, 'first');
  const plain = await captureWorkspaceFingerprint(root);
  assert.equal(await captureWorkspaceFingerprint(root), plain);
  fileSystem.writeFileSync(source, 'second');
  assert.notEqual(await captureWorkspaceFingerprint(root), plain);
  childProcess.execFileSync('git', ['init', '-q'], { cwd: root });
  childProcess.execFileSync('git', ['add', '--', '.'], { cwd: root });
  fileSystem.writeFileSync(source, 'pending');
  const git = await captureWorkspaceFingerprint(root);
  assert.equal(await captureWorkspaceFingerprint(root), git);
  fileSystem.writeFileSync(source, 'different');
  assert.notEqual(await captureWorkspaceFingerprint(root), git);
  childProcess.execFileSync('git', ['add', '--', '.'], { cwd: root });
  fileSystem.writeFileSync(source, 'pending');
  assert.notEqual(await captureWorkspaceFingerprint(root), git);
  fileSystem.unlinkSync(source);
  assert.match(await captureWorkspaceFingerprint(root), /"missing"/);
});

test('Company writer lock serializes current and legacy Portable instances', async (t) => {
  const root = fileSystem.realpathSync.native(fixtureRoot(t));
  const key = sha256(windows ? root.toLowerCase() : root).slice(0, 32);
  const endpoint = (prefix) => windows ? '\\\\.\\pipe\\' + prefix + key
    : process.platform === 'linux' ? '\0' + prefix + key : filePath.join(os.tmpdir(), prefix + key + '.sock');
  const legacy = 'do-an3-company-';
  const current = 'agent-harness-company-';
  /** Mở endpoint của một phiên khác và thu hồi ngay khi ca kết thúc. */
  async function reserve(prefix) {
    const server = net.createServer();
    await once(server.listen(endpoint(prefix)), 'listening');
    return () => new Promise((resolve) => server.close(resolve));
  }
  const releaseLegacy = await reserve(legacy);
  try {
    await assert.rejects(() => withProjectWriterLock(root, () => assert.fail('legacy instance holds the lock')),
      { code: 'ERR_COMPANY_WRITER_LOCK_UNAVAILABLE' });
  } finally {
    await releaseLegacy();
  }
  const releaseCurrent = await reserve(current);
  try {
    await assert.rejects(() => withProjectWriterLock(root, () => assert.fail('current instance holds the lock')),
      { code: 'ERR_COMPANY_WRITER_LOCK_UNAVAILABLE' });
    const releaseAfterFailure = await reserve(legacy);
    await releaseAfterFailure();
  } finally {
    await releaseCurrent();
  }
  assert.equal(await withProjectWriterLock(root, () => 'done'), 'done');
});

test('Ca 19 · two broker connections fence junction aliases, PID reuse and uncertain/live children', (t) => {
  const root = fixtureRoot(t);
  const { auth, outside } = createAuth(root, 'auth', 'outside');
  const { business } = createAuth(auth, 'business');
  const alias = filePath.join(auth, 'alias');
  fileSystem.symlinkSync(business, alias, windows ? 'junction' : 'dir');
  fileSystem.symlinkSync(outside, filePath.join(auth, 'escape'), windows ? 'junction' : 'dir');
  let nowMs = Date.parse('2026-11-27T12:00:00Z');
  const processes = new Map([[12, 1200], [13, 1300], [14, 1400]]);
  // PID có giá trị null mô phỏng tiến trình mà hệ điều hành chưa xác định được, để kiểm quyền giữ hồ sơ.
  function inspectProcess(pid) {
    if (!processes.has(pid)) return { status: 'DEAD' };
    const startTimeMs = processes.get(pid);
    if (startTimeMs === null) return { status: 'UNKNOWN' };
    return { status: 'ALIVE', startTimeMs };
  }
  const options = { brokerDir: filePath.join(root, 'broker'), authRoots: [auth], /* Dùng đồng hồ giả để điều khiển hạn lease trong ca thử. */ now: () => nowMs, inspectProcess };
  const a = openProfileBroker(options);
  const b = openProfileBroker(options);
  try {
    const p1 = { projectId: 'proj-one', ownerPid: 12, ownerProcessStartMs: 1200, claimId: 'a', authDir: business };
    const p2 = { projectId: 'proj-two', ownerPid: 13, ownerProcessStartMs: 1300, claimId: 'b', authDir: alias };
    const lease = a.acquireLease(p1);
    assert.equal(a.describeAuthDir(alias).physicalDirKey, lease.physicalDirKey);
    if (windows) assert.equal(a.describeAuthDir(business.toUpperCase()).physicalDirKey, lease.physicalDirKey);
    assert.throws(() => a.describeAuthDir(filePath.join(auth, 'escape')), { code: 'ERR_AUTH_DIR_NOT_ALLOWED' });
    assert.throws(() => a.describeAuthDir(filePath.parse(auth).root), { code: 'ERR_AUTH_DIR_NOT_ALLOWED' });
    assert.throws(() => b.acquireLease(p2), { code: 'ERR_PROFILE_LEASE_BUSY' });
    const claim = { ...p1, physicalDirKey: lease.physicalDirKey, leaseVersion: lease.leaseVersion };
    a.renewLease({ ...claim, claim: { claimId: 'a', phase: 'STARTING' } });
    nowMs += 36000;
    processes.set(12, 1201);
    assert.throws(() => b.acquireLease(p2), { code: 'ERR_PROCESS_IDENTITY_UNKNOWN' });
    a.renewLease({ ...claim, claim: { claimId: 'a', phase: 'RUNNING', pid: 14, startTimeMs: 1400 } });
    assert.throws(() => b.acquireLease(p2), { code: 'ERR_PROFILE_LEASE_BUSY' });
    processes.set(14, null);
    assert.throws(() => b.acquireLease(p2), { code: 'ERR_PROCESS_IDENTITY_UNKNOWN' });
    processes.set(14, 1401);
    const acquired = b.acquireLease(p2);
    assert.equal(acquired.leaseVersion, lease.leaseVersion + 1);
    assert.throws(() => a.renewLease(claim), { code: 'ERR_PROFILE_LEASE_STALE' });
    assert.throws(() => a.releaseLease(claim), { code: 'ERR_PROFILE_LEASE_STALE' });
    assert.equal(b.releaseLease({ ...p2, physicalDirKey: acquired.physicalDirKey, leaseVersion: acquired.leaseVersion }).released, true);
    assert.equal(b.acquireLease(p2).leaseVersion, acquired.leaseVersion + 1);
    assert.equal(JSON.stringify(a.listLeases()).includes(auth), false);
  } finally { a.close(); b.close(); }
});

test('M4.1 X28 · PROBING lease reclaim requires a dead owner and a known stopped probe', (t) => {
  const root = fixtureRoot(t);

  /** Tạo lease PROBING cô lập để kiểm tra từng trạng thái tiến trình cũ. */
  function createScenario(label, includeProbePid = true) {
    const scenarioRoot = filePath.join(root, label);
    const authRoot = filePath.join(scenarioRoot, 'profiles');
    const authDir = filePath.join(authRoot, 'alpha');
    fileSystem.mkdirSync(authDir, { recursive: true });
    let nowMilliseconds = Date.parse('2026-11-30T00:00:00Z');
    const processes = new Map([[121, 1210], [122, 1220], [123, 1230]]);
    /** Trả tiến trình giả là còn sống, chết hoặc chưa xác định theo Map fixture. */
    function inspectProcess(processPid) {
      if (!processes.has(processPid)) return { status: 'DEAD' };
      const processStartTimeMilliseconds = processes.get(processPid);
      if (processStartTimeMilliseconds === null) return { status: 'UNKNOWN' };
      return { status: 'ALIVE', startTimeMs: processStartTimeMilliseconds };
    }
    const options = { brokerDir: filePath.join(scenarioRoot, 'broker'), authRoots: [authRoot],
      now: () => nowMilliseconds, inspectProcess };
    const previousBroker = openProfileBroker(options);
    const replacementBroker = openProfileBroker(options);
    const previousOwner = { projectId: 'project-old', ownerPid: 121, ownerProcessStartMs: 1210,
      claimId: 'probing-' + label, authDir };
    const nextOwner = { projectId: 'project-new', ownerPid: 122, ownerProcessStartMs: 1220,
      claimId: 'replacement-' + label, authDir };
    const lease = previousBroker.acquireLease(previousOwner);
    const probingClaim = { ...previousOwner, physicalDirKey: lease.physicalDirKey, leaseVersion: lease.leaseVersion };
    previousBroker.renewLease({ ...probingClaim, claim: { claimId: previousOwner.claimId, phase: 'PROBING',
      ...(includeProbePid && { pid: 123, startTimeMs: 1230 }) } });
    return {
      processes, previousBroker, replacementBroker, previousOwner, nextOwner, probingClaim,
      expireLease() { nowMilliseconds += 90_000; },
      close() { previousBroker.close(); replacementBroker.close(); },
    };
  }

  const missingProbePid = createScenario('missing-probe-pid', false);
  try {
    missingProbePid.processes.delete(missingProbePid.previousOwner.ownerPid);
    missingProbePid.expireLease();
    assert.throws(() => missingProbePid.replacementBroker.acquireLease(missingProbePid.nextOwner),
      { code: 'ERR_PROFILE_LEASE_BUSY' });
  } finally { missingProbePid.close(); }

  const liveProbe = createScenario('live-probe');
  try {
    liveProbe.processes.delete(liveProbe.previousOwner.ownerPid);
    liveProbe.expireLease();
    assert.throws(() => liveProbe.replacementBroker.acquireLease(liveProbe.nextOwner),
      { code: 'ERR_PROFILE_LEASE_BUSY' });
  } finally { liveProbe.close(); }

  const unknownProbe = createScenario('unknown-probe');
  try {
    unknownProbe.processes.delete(unknownProbe.previousOwner.ownerPid);
    unknownProbe.processes.set(123, null);
    unknownProbe.expireLease();
    assert.throws(() => unknownProbe.replacementBroker.acquireLease(unknownProbe.nextOwner),
      { code: 'ERR_PROCESS_IDENTITY_UNKNOWN' });
  } finally { unknownProbe.close(); }

  const liveOwner = createScenario('live-owner');
  try {
    liveOwner.processes.delete(123);
    liveOwner.expireLease();
    assert.throws(() => liveOwner.replacementBroker.acquireLease(liveOwner.nextOwner),
      { code: 'ERR_PROFILE_LEASE_BUSY' });
  } finally { liveOwner.close(); }

  const stoppedProbe = createScenario('stopped-probe');
  try {
    stoppedProbe.processes.delete(stoppedProbe.previousOwner.ownerPid);
    stoppedProbe.processes.delete(123);
    stoppedProbe.expireLease();
    const acquiredLease = stoppedProbe.replacementBroker.acquireLease(stoppedProbe.nextOwner);
    assert.equal(acquiredLease.ownerPid, stoppedProbe.nextOwner.ownerPid);
  } finally { stoppedProbe.close(); }
});

test('M4.1 X28 · sequential probe PIDs rotate after exit and quarantine retains both processes', (t) => {
  const root = fixtureRoot(t);
  const authRoot = filePath.join(root, 'profiles');
  const authDir = filePath.join(authRoot, 'alpha');
  fileSystem.mkdirSync(authDir, { recursive: true });
  const processes = new Map([[121, 1210], [122, 1220], [123, 1230], [124, 1240], [125, 1250]]);
  /** Trả trạng thái tiến trình fixture theo PID và thời điểm khởi chạy. */
  function inspectProcess(processPid) {
    if (!processes.has(processPid)) return { status: 'DEAD' };
    return { status: 'ALIVE', startTimeMs: processes.get(processPid) };
  }
  const options = { brokerDir: filePath.join(root, 'broker'), authRoots: [authRoot], inspectProcess };
  const ownerBroker = openProfileBroker(options);
  const replacementBroker = openProfileBroker(options);
  try {
    const owner = { projectId: 'project-old', ownerPid: 121, ownerProcessStartMs: 1210,
      claimId: 'sequential-probe', authDir };
    const nextOwner = { projectId: 'project-new', ownerPid: 122, ownerProcessStartMs: 1220,
      claimId: 'next-probe', authDir };
    const lease = ownerBroker.acquireLease(owner);
    const claim = { ...owner, physicalDirKey: lease.physicalDirKey, leaseVersion: lease.leaseVersion };
    ownerBroker.renewLease({ ...claim, claim: { claimId: owner.claimId, phase: 'PROBING', pid: 123, startTimeMs: 1230 } });
    assert.throws(() => ownerBroker.renewLease({ ...claim,
      claim: { claimId: owner.claimId, phase: 'PROBING', pid: 124, startTimeMs: 1240 } }),
    { code: 'ERR_PROFILE_LEASE_STALE' });
    processes.delete(123);
    ownerBroker.renewLease({ ...claim, claim: { claimId: owner.claimId, phase: 'PROBING', pid: 124, startTimeMs: 1240 } });
    ownerBroker.renewLease({ ...claim, claim: { claimId: owner.claimId, phase: 'QUARANTINED',
      members: [{ pid: 125, startTimeMs: 1250 }] } });
    const quarantinedClaim = ownerBroker.listLeases()[0].claims.find(({ claimId }) => claimId === owner.claimId);
    assert.deepEqual(quarantinedClaim.members.map(({ pid }) => pid).sort(), [124, 125]);
    assert.throws(() => replacementBroker.acquireLease(nextOwner), { code: 'ERR_PROFILE_LEASE_BUSY' });
  } finally { ownerBroker.close(); replacementBroker.close(); }
});

test('M4.1 · populated v23 migrates to v30, reopens and refuses v31 unchanged', (t) => {
  const dataDir = fixtureRoot(t);
  const first = openHarnessDatabase({ dataDir });
  try {
    first.db.prepare("INSERT INTO sessions(token,username,role,active_workspace,created_at) VALUES (?, 'owner','OWNER','BUSINESS',?)")
      .run(randomUUID(), '2026-01-01T00:00:00.000Z');
    const tables = ['janitor_archives', 'steering_events', 'worker_runs', 'orchestrator_checkpoints', 'usage_probe_snapshots', 'account_profiles'];
    first.db.exec('DROP TRIGGER IF EXISTS trg_tasks_before_delete_cascade');
    first.db.exec('DROP INDEX m32_session_id');
    for (const table of tables) first.db.exec('DROP TABLE ' + table);
    for (const col of ['dispatched_generation','merkle_revision','physical_receipt_path','physical_receipt_sha256']) {
      first.db.exec('ALTER TABLE lanes DROP COLUMN ' + col);
    }
    for (const col of ['session_id','orchestrator_generation','supervisor_state','active_profile_id',
      'hibernate_until_utc','subagent_spawn_locked','orchestrator_project_id']) first.db.exec('ALTER TABLE sessions DROP COLUMN ' + col);
    first.db.exec('PRAGMA user_version=23');
  } finally {
    first.close();
  }
  // Mở lại v23 hai lần để xác nhận migration sang v30 chỉ áp dụng ở lần đầu.
  for (let i = 0; i < 2; i++) {
    const migratedDatabase = openHarnessDatabase({ dataDir });
    assert.equal(migratedDatabase.db.prepare('PRAGMA user_version').get().user_version, 30);
    assert.equal(migratedDatabase.db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
    assert.equal(migratedDatabase.db.prepare('SELECT supervisor_state FROM sessions').get().supervisor_state, 'IDLE');
    assert.ok(migratedDatabase.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='chat_messages'").get());
    migratedDatabase.close();
  }
  const file = filePath.join(dataDir, 'harness_state.db');
  const newerDatabase = new DatabaseSync(file);
  newerDatabase.exec('PRAGMA user_version=31');
  newerDatabase.close();
  const before = sha256(fileSystem.readFileSync(file));
  assert.throws(() => openHarnessDatabase({ dataDir }), { code: 'ERR_HARNESS_SCHEMA_TOO_NEW' });
  assert.equal(sha256(fileSystem.readFileSync(file)), before);
});

// Dựng cấu hình M3.2 dùng thư mục auth fixture và cho phép ghi đè tùy chọn.
function httpSettings({ base }, extra = {}) {
  const auth = createAuth(base, 'auth').auth;
  return { auth, m32: { policyPath: repoPolicy, authRoots: [auth], brokerDir: filePath.join(base, 'broker'),
    inspectProcess: alwaysAlive, ...extra } };
}

// Mở SQLite fixture với timeout chờ khóa và kiểm tra khóa ngoại.
function sqliteFixture(dataDir) {
  const sqlite = new DatabaseSync(filePath.join(dataDir, 'harness_state.db'));
  sqlite.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;');
  return sqlite;
}

/**
 * Đọc lại theo chu kỳ ngắn cho tới khi trạng thái fixture đạt điều kiện.
 * @param {Function} read Hàm đọc trạng thái mới nhất.
 * @param {Function} inspect Hàm kiểm tra trạng thái đã đạt yêu cầu chưa.
 * @param {number} [timeout=5000] Thời gian chờ tối đa, tính bằng mili giây.
 * @returns {Promise<unknown>} Trạng thái đầu tiên khớp điều kiện.
 * @throws {AssertionError} Khi hết giờ mà trạng thái chưa đổi.
 */
async function eventually(read, inspect, timeout = 5000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const current = await read();
    if (inspect(current)) return current;
    await wait(20);
  }
  assert.fail('Fixture did not reach its expected state');
}

test('Ca 19 · active HTTP facade scopes owner/profile/grant and excludes canary from argv/env/SSE/SQLite', async (t) => {
  const canary = randomUUID() + '-canary';
  const envName = 'HARNESS_M32_CANARY';
  const previous = process.env[envName];
  process.env[envName] = canary;
  t.after(() => {
    if (previous === undefined) delete process.env[envName];
    else process.env[envName] = previous;
  });
  const fixture = await httpFixture(t, ({ base }) => {
    const settings = httpSettings({ base }, { executables: { agy: process.execPath } });
    const { personal } = createAuth(settings.auth, 'personal');
    fileSystem.writeFileSync(filePath.join(personal, 'fixture-account.txt'), 'fixture');
    settings.m32.defaultAgyAuthDir = personal;
    settings.m32.antigravityNativeVerifier = async () => true;
    return settings;
  });
  const { base, root, route, url, token, dataDir } = fixture;
  const authRoot = filePath.join(base, 'auth');
  const { personal } = createAuth(authRoot, 'personal');
  const projectId = hashProjectRoot(canon(root));
  const observed = [];
  installSpawnFixture(t, (exe, args, options) => {
    observed.push({ exe, args, env: options.env, cwd: options.cwd, shell: options.shell });
    const child = new EventEmitter();
    child.pid = 333;
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    queueMicrotask(() => {
      child.emit('spawn');
      child.stdout.write(JSON.stringify({ note: canary, 'gemini-5h': { remaining_fraction: 0,
        reset_time: '2037-12-31T17:00:00Z' }, 'gemini-weekly': { remaining_fraction: 0.5, reset_time: '2037-12-30T17:00:00Z' } }));
      child.emit('exit', 0);
      child.emit('close', 0);
    });
    return child;
  });
  const model = await route('/api/model-policy');
  assert.equal(model.status, 200);
  assert.equal(model.body.projectId, projectId);
  assert.equal((await route('/api/model-policy', undefined, { Authorization: 'Bearer ' + canary })).status, 401);
  assert.equal((await route('/api/account-profiles?projectId=other')).status, 403);
  const controller = new AbortController();
  t.after(() => controller.abort());
  const stream = await fetch(url + '/api/events/stream?projectId=' + projectId, {
    headers: { Authorization: 'Bearer ' + token }, signal: controller.signal,
  });
  assert.equal(stream.status, 200);
  assert.equal(stream.headers.get('cache-control'), 'no-store');
  const reader = stream.body.getReader();
  const register = { projectId, profileId: 'antigravity-windows-local', provider: 'antigravity', workspaceType: 'PERSONAL' };
  const created = await route('/api/account-profiles', register);
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal((await route('/api/account-profiles', register)).status, 200);
  assert.equal((await route('/api/account-profiles', { ...register, profileId: 'another-native' })).status, 409);
  assert.equal((await route('/api/account-profiles', { ...register, command: canary })).status, 400);
  const usage = await route('/api/account-profiles/usage?projectId=' + projectId + '&profileId=antigravity-windows-local');
  assert.equal(usage.body.probeStatus, 'LIVE', JSON.stringify(usage.body));
  assert.equal(usage.body.windows['5h'].remainingPct, 0);
  assert.equal(observed.length, 1);
  assert.equal(observed[0].shell, false);
  assert.deepEqual(observed[0].args, ['usage', '--output-format', 'json']);
  assert.equal(canon(observed[0].cwd), personal);
  if (process.platform === 'win32') {
    // Đối chiếu đúng các biến dùng để tìm kho đăng nhập Windows, kể cả biến không được cấu hình trên máy kiểm.
    for (const key of ['USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'HOMEDRIVE', 'HOMEPATH']) {
      assert.equal(observed[0].env[key], process.env[key]);
    }
  }
  const task = await route('/api/tasks', { clientRequestId: 'm32-task', title: 'Fixture', prompt: 'Local change', taskType: 'UI_ONLY' });
  const grant = await route('/api/orchestration/grants', { taskId: task.body.task.taskId, ownerApprovalOlId: 'OL-fixture',
    slots: [{ role: 'EXECUTOR', model: 'gpt-6.2-sol', effort: 'high', provider: 'codex' }] });
  assert.equal(grant.status, 200, JSON.stringify(grant.body));
  assert.equal(grant.body.grant.slots[0].routingMode, 'live_usage_dynamic');
  const legacy = await route('/api/lanes/dispatch', { taskId: task.body.task.taskId, laneId: 'legacy-mismatch' });
  assert.equal(legacy.body.error, 'ERR_GRANT_NOT_APPROVED');
  const decode = new TextDecoder();
  let streamText = '';
  while (!streamText.includes('event: grant-approved')) {
    const next = await reader.read();
    assert.equal(next.done, false);
    streamText += decode.decode(next.value, { stream: true });
  }
  assert.equal((await route('/api/auth/logout', {})).status, 200);
  assert.equal((await route('/api/orchestration/status?projectId=' + projectId)).status, 401);
  const database = sqliteFixture(dataDir);
  try {
    const persisted = database.prepare('SELECT payload_json FROM usage_probe_snapshots').all();
    const audit = database.prepare('SELECT details_json FROM audit_events').all();
    for (const contents of [JSON.stringify(observed), JSON.stringify(created), JSON.stringify(usage),
      JSON.stringify(persisted), JSON.stringify(audit), streamText]) assert.equal(contents.includes(canary), false);
    for (const contents of [JSON.stringify(created), JSON.stringify(usage), JSON.stringify(audit), streamText]) {
      assert.equal(contents.includes('authDir'), false);
      assert.equal(contents.includes(token), false);
    }
    assert.equal(JSON.stringify(persisted).includes('noisyAccount'), false);
  } finally { database.close(); }
});

test('F-05 · native detached workers keep two PIDs through runtime quota failover and steering poll', async (t) => {
  const paths = new Map();
  const launchSpecs = [];
  t.after(async () => {
    for (const { release } of paths.values()) {
      try { fileSystem.writeFileSync(release, 'fixture-finished'); } catch {}
    }
    if (paths.size) await wait(75);
  });
  const f = await httpFixture(t, ({ base }) => {
    const script = filePath.join(base, 'worker-fixture.mjs');
    fileSystem.writeFileSync(script, [
      'import fileSystem from "node:fs";',
      'const [pidFile, release] = process.argv.slice(2);',
      'let prompt = "";',
      'for await (const text of process.stdin) prompt += text;',
      'fileSystem.writeFileSync(pidFile, JSON.stringify({ pid: process.pid, receivedPrompt: prompt === "Local task" }));',
      'await new Promise((resolve) => { const handle = setInterval(() => {',
      '  if (fileSystem.existsSync(release)) { clearInterval(handle); resolve(); }',
      '}, 25); });',
    ].join('\n'));
    const probe = filePath.join(base, 'quota-fixture.mjs');
    cliFixture(probe);
    return httpSettings({ base }, {
      // Mặc định production tắt xoay tự động (POL-04, kiểm ở test_phase0_provider_containment.mjs); fixture này bật tường minh để kiểm cơ chế checkpoint + worker tách nền trên BUSINESS.
      quotaComplianceRegistry: verifiedQuotaRegistry,
      executables: { codex: process.execPath }, inspectProcess: inspectProcessIdentity,
      probeExecutableArgs: { codex: [probe, 'codex', 'rate-limit', filePath.join(base, 'quota-trace.jsonl')] },
      /* Gắn PID/release fixture vào spec và lưu spec để assertion đọc. */ resolveLaunchSpec({ spec, laneId }) {
        launchSpecs.push(spec);
        const pidFile = filePath.join(base, laneId + '-pid');
        const release = filePath.join(base, laneId + '-release');
        paths.set(laneId, { pidFile, release });
        return { ...spec, args: [script, pidFile, release], ...(laneId === 'lane-a' && {
          /* Tạo tín hiệu release để worker fixture kết thúc mềm. */ requestSoftStop() { fileSystem.writeFileSync(release, 'soft'); return true; },
        }) };
      },
    });
  });
  const { route, root, base, dataDir } = f;
  const projectId = hashProjectRoot(canon(root));
  const { first, next } = createAuth(filePath.join(base, 'auth'), 'first', 'next');
  for (const [profileId, authDir] of [['first', first], ['next', next]]) {
    assert.equal((await route('/api/account-profiles', { projectId, profileId, authDir, provider: 'codex', workspaceType: 'BUSINESS' })).status, 201);
  }
  const gen = { orchestratorGeneration: 0 };
  const started = await route('/api/orchestration/start', { ...gen, projectId, profileId: 'first' });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  const task = (await route('/api/tasks', { clientRequestId: 'task', title: 'Work', prompt: 'Local task', taskType: 'UI_ONLY' })).body.task;
  const slot = { role: 'EXECUTOR', model: 'gpt-6.2-sol', effort: 'high' };
  const { grant } = (await route('/api/orchestration/grants', { taskId: task.taskId, ownerApprovalOlId: 'OL-fixture',
    slots: [{ ...slot, provider: 'codex', workerCount: 3 }] })).body;
  const body = { ...gen, taskId: task.taskId, grantId: grant.grantId, profileId: 'first', ...slot };
  // Gọi route dispatch với lane, request ID và phần dữ liệu ghi đè.
  const dispatch = (laneId, requestId, overrides = {}) => route('/api/workers/dispatch', { ...body, laneId, requestId, ...overrides });
  const race = await Promise.all([dispatch('lane-a', 'request-a'), dispatch('lane-a', 'duplicate')]);
  assert.deepEqual(race.map((item) => item.status).sort(), [201, 409], JSON.stringify(race));
  const a = race.find((response) => response.status === 201).body.run;
  const replay = await dispatch('lane-a', a.requestId);
  assert.equal(replay.status, 200);
  assert.equal(replay.body.run.runId, a.runId);
  assert.equal((await dispatch('lane-c', a.requestId)).body.error, 'ERR_IDEMPOTENCY_PAYLOAD_MISMATCH');
  const br = await dispatch('lane-b', 'request-b');
  assert.equal(br.status, 201, JSON.stringify(br.body));
  const b = br.body.run;
  for (const run of [a, b]) {
    assert.equal(run.state, 'RUNNING', JSON.stringify(run));
    const { pidFile } = paths.get(run.laneId);
    await eventually(() => fileSystem.existsSync(pidFile), Boolean);
    assert.deepEqual(JSON.parse(fileSystem.readFileSync(pidFile)), { pid: run.pid, receivedPrompt: true });
  }
  t.diagnostic(JSON.stringify({ laneA: a.pid, laneB: b.pid }));
  assert.equal(launchSpecs.length, 2);
  assert.equal(launchSpecs[0].env.CODEX_HOME, first);
  assert.ok(launchSpecs[0].args.includes('model_reasoning_effort="high"'));
  assert.ok(launchSpecs[0].args.includes('service_tier="fast"'));
  assert.equal((await route('/api/lanes/mutate-diff', { laneId: 'lane-a', newDiffSummary: 'ignored', actorSlotId: 'first' }))
    .body.error, 'ERR_PHYSICAL_LANE_REQUIRES_BRIDGE');
  assert.equal((await route('/api/lanes/integrate', { laneId: 'lane-a', expectedRevision: 'old' }))
    .body.error, 'ERR_PHYSICAL_LANE_REQUIRES_BRIDGE');
  // Gửi yêu cầu steering cùng generation và lane được chọn.
  const ask = (kind, requestId, laneIds = [], generation = 0) => route('/api/steering', {
    taskId: task.taskId, orchestratorGeneration: generation, kind, requestId, laneIds, body: 'Steering fixture',
  });
  for (const kind of ['CHAT', 'STATUS']) {
    const answer = await ask(kind, kind);
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    assert.deepEqual(answer.body.workers.map((run) => run.pid).sort(), [a.pid, b.pid].sort());
  }
  const nextStep = (await ask('NEXT_STEP', 'nextstep')).body;
  assert.equal(nextStep.state, 'PENDING');
  const ca = (await ask('SCOPE_CONFLICT', 'conflict-a', ['lane-a'])).body;
  const cb = (await ask('SCOPE_CONFLICT', 'conflict-b', ['lane-b'])).body;
  assert.deepEqual(ca.actions.map((item) => item.decision), ['STOP_AND_APPLY', 'FINISH_THEN_PATCH']);
  assert.deepEqual(ca.workerIds, [a.runId]);
  assert.deepEqual(cb.workerIds, [b.runId]);
  const sqlite = sqliteFixture(dataDir);
  try {
    const now = Date.now();
    const insert = sqlite.prepare('INSERT INTO usage_probe_snapshots(profile_id,probe_status,observed_at_utc,valid_until_utc,payload_json) VALUES (?, ?, ?, ?, ?)');
    for (const [profileId, pct] of [['first', 15], ['next', 55]]) {
      const snapshot = suppliedUsage(now, pct);
      insert.run(profileId, 'LIVE', snapshot.observedAtUtc, snapshot.validUntilUtc, JSON.stringify(snapshot));
    }
    const usageRoute = '/api/account-profiles/usage?projectId=' + projectId + '&profileId=first';
    assert.equal((await route(usageRoute)).body.probeStatus, 'UNKNOWN');
    assert.equal((await route(usageRoute)).status, 200);
    const next = (await route('/api/orchestration/status?projectId=' + projectId)).body;
    assert.equal(next.activeProfileId, 'next');
    assert.equal(next.orchestratorGeneration, 1);
    const recorded = JSON.parse(sqlite.prepare('SELECT payload_json FROM orchestrator_checkpoints').get().payload_json);
    assert.deepEqual(recorded.activeWorkerIds.sort(), [a.runId, b.runId].sort());
    assert.deepEqual(recorded.pendingSteeringIds.sort(), [nextStep.steeringId, ca.steeringId, cb.steeringId].sort());
    assert.equal(recorded.contextCursor, 'codex:usage:3');
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM orchestrator_checkpoints').get().n, 1);
    assert.deepEqual(next.workers.map((worker) => worker.pid).sort(), [a.pid, b.pid].sort());
  } finally { sqlite.close(); }
  assert.equal((await dispatch('lane-c', 'stale')).body.error, 'ERR_STALE_ORCHESTRATOR_GENERATION');
  assert.equal((await route('/api/workers/commit', { ...gen, runId: a.runId })).body.error, 'ERR_STALE_ORCHESTRATOR_GENERATION');
  assert.equal(launchSpecs.length, 2);
  // Gửi quyết định cho steering ở generation hiện hành.
  const decide = (steeringId, decision) => route('/api/steering/resolve', { orchestratorGeneration: 1, steeringId, decision });
  assert.equal((await decide(cb.steeringId, 'FINISH_THEN_PATCH')).body.state, 'WAITING_WORKERS');
  assert.equal(fileSystem.existsSync(paths.get('lane-b').release), false);
  const stopped = await decide(ca.steeringId, 'STOP_AND_APPLY');
  assert.equal(stopped.body.workerActions[0].state, 'STOP_REQUESTED');
  assert.equal((await decide(ca.steeringId, 'FINISH_THEN_PATCH')).body.error, 'ERR_STEERING_ALREADY_RESOLVED');
  // Đọc phần status của project từ route orchestration.
  const readStatus = () => route('/api/orchestration/status?projectId=' + projectId).then((item) => item.body);
  const firstPoll = await eventually(readStatus, (status) => status.workers.find((run) => run.runId === a.runId).state === 'EXITED');
  assert.deepEqual(firstPoll.readySteering.map((item) => item.steeringId), [ca.steeringId]);
  // GET /api/orchestration/status là chỉ đọc: không được nuốt steering READY trước khi POST /api/steering/consume.
  assert.deepEqual((await readStatus()).readySteering.map((item) => item.steeringId), [ca.steeringId]);
  const consumed = await route('/api/steering/consume', { orchestratorGeneration: 1, steeringId: ca.steeringId });
  assert.equal(consumed.status, 200);
  assert.equal(consumed.body.steering.state, 'CONSUMED');
  assert.deepEqual((await readStatus()).readySteering, []);
  assert.equal((await readStatus()).steering.find((item) => item.steeringId === nextStep.steeringId).state, 'PENDING');
  assert.equal((await route('/api/auth/logout', {})).status, 200);
  assert.equal(inspectProcessIdentity(b.pid).status, 'ALIVE');
  fileSystem.writeFileSync(paths.get('lane-b').release, 'finish');
  const newToken = await f.login();
  const asNew = { Authorization: 'Bearer ' + newToken };
  const exitPoll = await eventually(() => route('/api/orchestration/status?projectId=' + projectId, undefined, asNew).then((item) => item.body),
    (status) => status.workers.find((run) => run.runId === b.runId).state === 'EXITED');
  assert.equal(exitPoll.supervisorState, 'IDLE');
  assert.deepEqual(exitPoll.readySteering, []);
  const committed = await route('/api/workers/commit', { ...gen, runId: b.runId }, asNew);
  assert.equal(committed.body.run.state, 'COMMITTED');
  const status = (await route('/api/orchestration/status?projectId=' + projectId, undefined, asNew)).body;
  assert.equal(status.steering.find((item) => item.steeringId === nextStep.steeringId).state, 'READY');
  assert.equal(status.steering.find((item) => item.steeringId === cb.steeringId).state, 'READY');
  assert.deepEqual(status.readySteering, []);
});

/**
 * Tạo snapshot quota LIVE để kiểm thời điểm quan sát, reset và hết hạn.
 * @param {number} now Thời điểm quan sát theo mili giây.
 * @param {number} pct Phần trăm quota còn lại cho cả hai cửa sổ.
 * @param {object} [options] Provider mặc định codex, workspace BUSINESS và hai mốc mặc định sau 60 giây.
 * @returns {object} Snapshot đúng dạng route và supervisor nhận.
 */
function suppliedUsage(now, pct, { provider = 'codex', workspaceType = 'BUSINESS', resetMs = now + 60000,
  validityMs = now + 60000 } = {}) {
  const observedAtUtc = new Date(now).toISOString();
  const resetAtUtc = new Date(resetMs).toISOString();
  return { provider, workspaceType, probeStatus: 'LIVE', observedAtUtc, planType: 'PRO', ordinaryUsageAllowed: pct > 0,
    validUntilUtc: new Date(validityMs).toISOString(),
    windows: { '5h': { remainingPct: pct, resetAtUtc }, '7d': { remainingPct: pct, resetAtUtc } }, reason: null, staleSnapshot: null };
}

const verifiedQuotaRegistry = [{
  policyKey: 'codex|official_cli|PAID|same_provider_quota_auto_rotation',
  status: 'ALLOWED', evidenceStatus: 'VERIFIED_COMPLIANT',
  verifiedAtUtc: '2026-11-01T00:00:00Z', expiresAtUtc: '2030-01-01T00:00:00Z',
}];

test('Ca 21 · quota floor, failure before commit, same-provider checkpoint, hibernate and wake after reopen', async (t) => {
  const root = fixtureRoot(t);
  const { auth } = createAuth(root, 'auth');
  const files = createAuth(auth, 'from', 'to', 'other');
  const dataDir = filePath.join(root, 'data');
  let clock = Date.parse('2026-11-27T10:00:00Z');
  // Đọc đồng hồ fixture để các mốc supervisor có thể tiến theo ca thử.
  const now = () => clock;
  const projectId = 'project-fixture';
  const sessionId = randomUUID();
  const state = openHarnessDatabase({ dataDir });
  const { db } = state;
  let broker = openProfileBroker({ brokerDir: filePath.join(root, 'broker'), authRoots: [auth], now, inspectProcess: alwaysAlive });
  let supervisor;
  const snapshots = new Map();
  const plan = [];
  /**
   * Lưu callback và độ trễ để test tự kích hoạt timer mà không chờ đồng hồ thật.
   * @param {Function} run Callback sẽ chạy khi test đánh thức timer.
   * @param {number} delay Độ trễ timer theo mili giây.
   * @returns {object} Timer giả có hook theo dõi unref.
   */
  const schedule = (run, delay) => {
    const slot = { run, delay, cancelled: false, unrefCalled: false };
    plan.push(slot);
    return { /* Ghi nhận supervisor đã bỏ giữ event loop cho timer này. */ unref() { slot.unrefCalled = true; } };
  };
  const workerTrace = [{ runId: 'one', state: 'RUNNING', pid: 9100 }, { runId: 'two', state: 'RUNNING', pid: 9101 }];
  /**
   * Tạo supervisor với broker, worker trace và dữ liệu usage của fixture.
   * @param {object} brokerRef Broker cần gắn vào supervisor.
   * @returns {object} Supervisor phục vụ các assertion trong ca quota.
   */
  const make = (brokerRef = broker) => createHarnessSupervisor({ db, broker: brokerRef, workers: { /* Trả hai worker giả đang chạy để checkpoint lưu đúng ID. */ listWorkers: () => workerTrace },
    /* Đọc snapshot quota theo profile từ Map fixture. */ probes: async ({ profile_id: id }) => snapshots.get(id), now, schedule,
    // Mặc định production là false (POL-04); ca cơ học này bật tường minh để kiểm rollback SQLite, checkpoint và wake sau mở lại trên BUSINESS.
    quotaComplianceRegistry: verifiedQuotaRegistry, supportsCheckpointModel: () => true });
  // Ghi snapshot usage vào SQLite để supervisor đọc như dữ liệu đã lưu.
  const insertSample = (id, snapshot) => db.prepare('INSERT INTO usage_probe_snapshots(profile_id,probe_status,observed_at_utc,valid_until_utc,payload_json) VALUES (?,?,?,?,?)')
    .run(id, snapshot.probeStatus, snapshot.observedAtUtc, snapshot.validUntilUtc, JSON.stringify(snapshot));
  try {
    db.prepare('INSERT INTO sessions (token,username,role,active_workspace,created_at,session_id,orchestrator_project_id) VALUES (?,?,?,?,?,?,?)')
      .run(randomUUID(), 'owner', 'OWNER', 'BUSINESS', new Date(now()).toISOString(), sessionId, projectId);
    const register = db.prepare('INSERT INTO account_profiles(profile_id,project_id,provider,auth_dir,physical_dir_key,workspace_type,priority,created_at_utc) VALUES (?,?,?,?,?,?,?,?)');
    for (const [id, provider, workspace, priority] of [['from','codex','BUSINESS',0], ['to','codex','BUSINESS',1], ['other','antigravity','UNKNOWN',9]]) {
      register.run(id, projectId, provider, files[id], broker.describeAuthDir(files[id]).physicalDirKey,
        workspace, priority, new Date(now()).toISOString());
    }
    const args = { sessionId, orchestratorGeneration: 0 };
    supervisor = make();
    assert.equal((await supervisor.start({ ...args, projectId, profileId: 'from' })).supervisorState, 'ACTIVE');
    // Áp dụng snapshot quota LIVE cho profile đang hoạt động trong ca thử.
    const usage = (pct) => supervisor.applyUsage({ ...args, profileId: 'from', snapshot: suppliedUsage(now(), pct) });
    assert.equal((await usage(20.01)).subagentSpawnLocked, false);
    // Áp dụng trạng thái UNKNOWN để kiểm cách supervisor giữ khóa spawn.
    const unknown = () => supervisor.applyUsage({ ...args, profileId: 'from', snapshot: { probeStatus: 'UNKNOWN' } });
    assert.equal((await unknown()).subagentSpawnLocked, false);
    assert.equal((await usage(20)).subagentSpawnLocked, true);
    assert.equal((await unknown()).subagentSpawnLocked, true);
    assert.equal((await usage(21)).subagentSpawnLocked, false);
    insertSample('from', suppliedUsage(now(), 18, { resetMs: now() + 2000 }));
    insertSample('to', suppliedUsage(now(), 50, { resetMs: now() + 4000 }));
    insertSample('other', suppliedUsage(now(), 99, { provider: 'antigravity', workspaceType: 'UNKNOWN' }));
    db.exec("CREATE TRIGGER fail_checkpoint BEFORE INSERT ON orchestrator_checkpoints BEGIN SELECT RAISE(ABORT, 'fixture interruption'); END");
    const signal = { ...args, profileId: 'from', contextCursor: 'chat:12' };
    await assert.rejects(supervisor.handleQuota429(signal), /fixture interruption/);
    assert.equal(supervisor.status(args).orchestratorGeneration, 0);
    assert.equal(broker.listLeases().find((lease) => lease.physicalDirKey === broker.describeAuthDir(files.to).physicalDirKey).ownerProjectId, null);
    db.exec("DROP TRIGGER fail_checkpoint; CREATE TRIGGER fail_generation BEFORE UPDATE OF orchestrator_generation ON sessions WHEN new.orchestrator_generation<>old.orchestrator_generation BEGIN SELECT RAISE(ABORT, 'fault after checkpoint'); END");
    await assert.rejects(supervisor.handleQuota429(signal), /fault after checkpoint/);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM orchestrator_checkpoints').get().n, 0);
    db.exec('DROP TRIGGER fail_generation');
    const switched = await supervisor.handleQuota429(signal);
    assert.equal(switched.orchestratorGeneration, 1);
    assert.equal(switched.activeProfileId, 'to');
    assert.equal((await supervisor.handleQuota429(signal)).activeProfileId, 'to');
    const saved = JSON.parse(db.prepare('SELECT payload_json FROM orchestrator_checkpoints').get().payload_json);
    assert.deepEqual(saved, { activeWorkerIds: ['one','two'], pendingSteeringIds: [], contextCursor: 'chat:12' });
    assert.deepEqual(workerTrace.map((run) => run.pid), [9100, 9101]);
    const sleep = await supervisor.handleQuota429({ sessionId, orchestratorGeneration: 1, profileId: 'to', contextCursor: 'chat:13' });
    assert.equal(sleep.supervisorState, 'HIBERNATED_WAITING_RESET');
    assert.equal(sleep.activeProfileId, null);
    assert.equal(sleep.hibernateUntilUtc, new Date(now() + 4000).toISOString());
    assert.equal(plan.at(-1).unrefCalled, true);
    supervisor.close();
    broker.close();
    broker = openProfileBroker({ brokerDir: filePath.join(root, 'broker'), authRoots: [auth], now, inspectProcess: alwaysAlive });
    supervisor = make();
    const wake = plan.at(-1);
    assert.equal(wake.delay, 4000);
    clock += 4000;
    snapshots.set('from', suppliedUsage(now(), 41));
    snapshots.set('to', suppliedUsage(now(), 64));
    wake.run();
    await eventually(() => supervisor.status(args), (result) => result.activeProfileId === 'to');
    const resumed = supervisor.status(args);
    assert.equal(resumed.orchestratorGeneration, 3);
    assert.equal(resumed.hibernateUntilUtc, null);
    db.exec('DELETE FROM usage_probe_snapshots');
    snapshots.clear();
    const noReset = await supervisor.handleQuota429({ sessionId, orchestratorGeneration: 3, profileId: 'to', contextCursor: 'chat:14' });
    assert.equal(noReset.supervisorState, 'HIBERNATED_WAITING_RESET');
    assert.equal(noReset.hibernateUntilUtc, new Date(now() + 60_000).toISOString());
    assert.equal(plan.at(-1).delay, 60_000);
  } finally {
    supervisor?.close();
    await supervisor?.waitForIdle();
    broker.close();
    state.close();
  }
});

class EventReader extends EventEmitter {
  frames = [];
  writableLength = 0;
  headersSent = false;
  destroyed = false;
  writableEnded = false;
  blocked = false;

  /* Ghi status và headers mà EventReader nhận. */ writeHead(status, headers) {
    this.status = status;
    this.headers = headers;
  }

  /* Lưu frame SSE và báo client có còn nhận dữ liệu không. */ write(buffer) {
    this.headersSent = true;
    this.frames.push(buffer.toString());
    return !this.blocked;
  }

  /* Đánh dấu response fixture đã kết thúc. */ end() { this.writableEnded = true; }
  /* Đánh dấu response fixture đã bị ngắt. */ destroy() { this.destroyed = true; }
}

test('Ca 22 · SSE counts Unicode bytes, bounds individual clients, replays by project and requests resync', () => {
  const stream = createEventStream();
  const first = new EventReader();
  const slow = new EventReader();
  const healthy = new EventReader();
  const reconnected = new EventReader();
  const projectId = 'project-one';
  try {
    stream.attach({ response: first, sessionId: 'first', projectId });
    const cursor = /^id: ([^\n]+)/.exec(first.frames[0])[1];
    assert.match(cursor, /^[a-f0-9-]+:0$/);
    const visible = stream.publish({ projectId, type: 'sample', data: { text: 'Tiếng Việt' } });
    stream.publish({ projectId: 'other-project', type: 'sample', data: { text: 'filter out' } });
    stream.attach({ response: reconnected, sessionId: 'second', projectId, lastEventId: cursor });
    assert.equal(reconnected.frames.length, 1);
    assert.ok(reconnected.frames[0].includes(visible));
    assert.ok(reconnected.frames[0].includes('Tiếng Việt'));
    assert.throws(() => stream.attach({ response: new EventReader(), sessionId: 'bad', projectId, lastEventId: 'invalid' }),
      { code: 'ERR_INVALID_EVENT_CURSOR' });
    slow.blocked = true;
    stream.attach({ response: slow, sessionId: 'slow', projectId });
    stream.attach({ response: healthy, sessionId: 'healthy', projectId });
    const data = { text: '界'.repeat(125000) };
    for (let i = 0; i < 7; i++) stream.publish({ projectId, type: 'heavy', data });
    assert.equal(slow.destroyed, true);
    assert.equal(slow.frames.length, 1);
    assert.equal(healthy.frames.length, 8);
    assert.equal(healthy.destroyed, false);
    assert.throws(() => stream.publish({ projectId, type: 'heavy', data: { text: '界'.repeat(175000) } }),
      { code: 'ERR_SSE_EVENT_TOO_LARGE' });
    for (const lastEventId of [cursor, randomUUID() + ':0', visible.split(':')[0] + ':9999']) {
      const resync = new EventReader();
      stream.attach({ response: resync, sessionId: 'resync', projectId, lastEventId });
      assert.match(resync.frames[0], /event: resync-required/);
    }
    stream.revokeSession('first');
    assert.equal(first.destroyed, true);
    stream.close();
    assert.equal(healthy.destroyed, true);
    assert.equal(healthy.listenerCount('drain'), 0);
  } finally { stream.close(); }
});

test('Ca 22 · HTTP close terminates an attached SSE stream', async (t) => {
  const f = await httpFixture(t, ({ base }) => httpSettings({ base }));
  const projectId = hashProjectRoot(canon(f.root));
  const result = await fetch(f.url + '/api/events/stream?projectId=' + projectId, {
    headers: { Authorization: 'Bearer ' + f.token }, signal: AbortSignal.timeout(5000),
  });
  assert.equal(result.status, 200);
  assert.match(result.headers.get('content-type'), /^text\/event-stream/);
  const reader = result.body.getReader();
  assert.match(new TextDecoder().decode((await reader.read()).value), /event: cursor/);
  await f.app.close();
  await Promise.resolve(reader.read()).catch(() => {});
  assert.equal(f.app.server.listening, false);
});

test('F-08 · timeline read and ingest retain identity across a concurrent prune', async (t) => {
  const f = await httpFixture(t, ({ base }) => httpSettings({ base }));
  const taskResponse = await f.route('/api/tasks', { clientRequestId: 'archive-task', title: 'Archive', prompt: '', taskType: 'UI_ONLY' });
  assert.equal(taskResponse.status, 201);
  const { taskId } = taskResponse.body.task;
  const payload = { taskId, steps: Array.from({ length: 415 }, (_, i) => ({ stepIndex: i + 1, durationMs: i, eventMarker: 'NORMAL' })) };
  const created = await f.route('/api/timeline/ingest', payload);
  assert.equal(created.status, 201, JSON.stringify(created.body).slice(0, 300));
  assert.equal(created.body.ingestedCount, 415);
  const sqlite = sqliteFixture(f.dataDir);
  try {
    const receipt = JSON.stringify({ integratedAt: new Date(Date.now() - 15 * day).toISOString() });
    sqlite.prepare("UPDATE tasks SET status='INTEGRATED' WHERE task_id=?").run(taskId);
    sqlite.prepare("INSERT INTO lanes (lane_id,task_id,role,model,effort,worker_count,author_lineage_json,candidate_revision,diff_summary,status,integrated_receipt_json,updated_at) VALUES(?,?,?,?,?,?,?,?,?,'INTEGRATED',?,?)")
      .run('old-lane', taskId, 'EXECUTOR', 'gpt-6.2-sol', 'high', 1, '[]', 'rev-A', '', receipt, new Date().toISOString());
    sqlite.exec('BEGIN IMMEDIATE');
    const locked = await f.route('/api/storage/janitor', {});
    assert.equal(locked.status, 200, JSON.stringify(locked.body));
    assert.equal(locked.body.deferred, true);
    sqlite.exec('ROLLBACK');
    assert.equal((await f.route('/api/model-policy')).status, 200);
    sqlite.exec('BEGIN IMMEDIATE');
    const janitorBusy = await f.route('/api/storage/janitor', {});
    assert.equal(janitorBusy.status, 200, JSON.stringify(janitorBusy.body));
    assert.equal(janitorBusy.body.deferred, true);
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM timeline_events').get().n, 415);
    sqlite.exec('ROLLBACK');
    const first = await f.route('/api/storage/janitor', {});
    assert.deepEqual([first.body.archivedRows, first.body.prunedRows], [300, 300], JSON.stringify(first.body));
    const archivedPath = sqlite.prepare("SELECT archive_path FROM janitor_archives WHERE state='PRUNED'").get().archive_path;
    const open = fileSystemPromises.open;
    let waiting = 0;
    const gate = Promise.withResolvers();
    const bothReading = Promise.withResolvers();
    t.mock.method(fileSystemPromises, 'open', async (file, ...options) => {
      if (filePath.basename(file) === archivedPath && waiting < 2) {
        if (++waiting === 2) bothReading.resolve();
        await gate.promise;
      }
      return open(file, ...options);
    });
    const reading = f.route('/api/timeline?taskId=' + taskId);
    const reingesting = f.route('/api/timeline/ingest', { taskId, steps: [{ stepIndex: 401, durationMs: 1000 }] });
    let second;
    try {
      await Promise.race([bothReading.promise, wait(3500).then(() => assert.fail('archive read barrier'))]);
      second = await f.route('/api/storage/janitor', {});
      assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM timeline_events').get().n, 0);
    } finally { gate.resolve(); }
    assert.deepEqual([second.body.archivedRows, second.body.prunedRows], [115, 115], JSON.stringify(second.body));
    const [loading, replay] = await Promise.all([reading, reingesting]);
    assert.deepEqual(loading.body.steps, created.body.timeline.steps);
    assert.equal(replay.body.timeline.steps.length, 415);
    assert.deepEqual(replay.body.timeline.steps.map((row) => row.stepIndex), created.body.timeline.steps.map((row) => row.stepIndex));
    assert.equal(replay.body.timeline.steps[400].durationMs, 1000);
    for (const key of ['stepId', 'createdAt']) assert.equal(replay.body.timeline.steps[400][key], created.body.timeline.steps[400][key]);
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM timeline_events').get().n, 1);
  } finally { sqlite.close(); }
});

test('F-07 · permanent drift and abandoned temp do not stall later archive batches', async (t) => {
  const root = fixtureRoot(t);
  const dataDir = filePath.join(root, 'data');
  const archiveDir = filePath.join(root, 'archives');
  const { db, close } = openHarnessDatabase({ dataDir });
  let janitor;
  try {
    const now = Date.parse('2026-11-27T12:00:00Z');
    const old = new Date(now - 15 * day).toISOString();
    db.prepare("INSERT INTO tasks (task_id,client_request_id,payload_sha256,title,prompt,task_type,status,recommended_slots_json,required_cto_domains_json,created_at) VALUES (?, ?, ?, ?, '', 'UI_ONLY','INTEGRATED','[]','[]',?)")
      .run('task-a', 'request-a', sha256('fixture'), 'Archive test', old);
    db.prepare("INSERT INTO lanes (lane_id,task_id,role,model,effort,worker_count,author_lineage_json,candidate_revision,diff_summary,status,integrated_receipt_json,updated_at) VALUES ('lane-a','task-a','EXECUTOR','gpt-6.2-sol','high',1,'[]','rev','', 'INTEGRATED',?,?)")
      .run(JSON.stringify({ integratedAt: old }), old);
    db.prepare(`INSERT INTO timeline_events (step_id, task_id, lane_id, step_index, role, actor_id, model, effort, duration_ms, tokens_used,
      tools_called_json, event_marker, candidate_revision, source_ref, created_at)
      VALUES ('step-1','task-a','lane-a',1,'EXECUTOR','agent','gpt-6.2-sol','high',1,0,'[]','NORMAL','rev','api',?)`).run(old);
    const eligibleRow = db.prepare('SELECT rowid,* FROM timeline_events').get();
    const bytes = Buffer.from(JSON.stringify(eligibleRow) + '\n');
    const hash = sha256(bytes);
    const relative = eligibleRow.rowid + '-' + hash + '.jsonl';
    const file = filePath.join(archiveDir, relative);
    fileSystem.mkdirSync(archiveDir);
    fileSystem.writeFileSync(file, bytes);
    db.prepare("INSERT INTO janitor_archives VALUES (?, 'task-a', ?, ?, 1, ?, 'READY', ?, NULL)")
      .run(hash, relative, hash, bytes.length, old);
    const execSql = DatabaseSync.prototype.exec;
    const statements = [];
    t.mock.method(DatabaseSync.prototype, 'exec', function (sql) {
      statements.push(sql);
      return execSql.call(this, sql);
    });
    janitor = openStorageJanitor({ dbPath: filePath.join(dataDir, 'harness_state.db'), archiveDir, /* Dùng clock fixture khi janitor tính mốc archive. */ now: () => now });
    fileSystem.writeFileSync(file, Buffer.from(bytes).fill(0, 0, 1));
    await assert.rejects(janitor.runOnce(), { code: 'ERR_ARCHIVE_VERIFY_FAILED' });
    assert.equal(db.prepare('SELECT step_id FROM timeline_events').get().step_id, 'step-1');
    fileSystem.writeFileSync(file, bytes);
    db.exec("UPDATE timeline_events SET duration_ms=2 WHERE step_id='step-1'");
    assert.equal((await janitor.runOnce()).deferred, true);
    assert.equal(db.prepare('SELECT duration_ms FROM timeline_events').get().duration_ms, 2);
    assert.equal(db.prepare('SELECT 1 FROM janitor_archives WHERE archive_id=?').get(hash), undefined);
    db.exec("INSERT INTO tasks SELECT 'task-b','request-b',payload_sha256,title,prompt,task_type,status,recommended_slots_json,required_cto_domains_json,project_context_json,draft_metadata_json,created_at FROM tasks WHERE task_id='task-a'");
    db.prepare("INSERT INTO lanes (lane_id,task_id,role,model,effort,worker_count,author_lineage_json,candidate_revision,diff_summary,status,integrated_receipt_json,updated_at) VALUES ('lane-b','task-b','EXECUTOR','gpt-6.2-sol','high',1,'[]','rev','','INTEGRATED',?,?)")
      .run(JSON.stringify({ integratedAt: old }), old);
    db.prepare(`INSERT INTO timeline_events (step_id, task_id, lane_id, step_index, role, actor_id, model, effort, duration_ms, tokens_used,
      tools_called_json, event_marker, candidate_revision, source_ref, created_at)
      VALUES ('step-2','task-b','lane-b',1,'EXECUTOR','agent','gpt-6.2-sol','high',1,0,'[]','NORMAL','rev','api',?)`).run(old);
    const second = db.prepare("SELECT rowid,* FROM timeline_events WHERE task_id='task-b'").get();
    const secondHash = sha256(JSON.stringify(second) + '\n');
    const abandoned = filePath.join(archiveDir, second.rowid + '-' + secondHash + '.jsonl.tmp');
    fileSystem.writeFileSync(abandoned, 'partial');
    const result = await janitor.runOnce();
    assert.deepEqual(result, { archivedRows: 1, prunedRows: 1, deferred: false, archiveId: secondHash });
    assert.equal(db.prepare("SELECT duration_ms FROM timeline_events WHERE task_id='task-a'").get().duration_ms, 2);
    assert.deepEqual((await janitor.readArchives({ taskId: 'task-b' })).map((row) => ({ ...row })), [{ ...second }]);
    assert.equal((await janitor.runOnce()).prunedRows, 1);
    assert.equal((await janitor.readArchives({ taskId: 'task-a' }))[0].duration_ms, 2);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM janitor_archives WHERE state='PRUNED'").get().n, 2);
    assert.ok(statements.includes('PRAGMA wal_checkpoint(PASSIVE)'));
  } finally {
    await janitor?.close();
    t.mock.restoreAll();
    close();
  }
});

test('Merkle · same manifest order is immaterial and path, mode and raw bytes change the root', () => {
  const entries = ['z.txt', 'b.txt', 'đường dẫn.txt'].map((relativePath) =>
    ({ relativePath, mode: '100644', sha256: sha256(Buffer.from(relativePath)) }));
  const base = computeMerkleRevision(entries);
  assert.equal(base, computeMerkleRevision([...entries].reverse()));
  for (const edited of [{ relativePath: 'moved.txt' }, { mode: '100755' }, { sha256: sha256(Buffer.from([0xff, 0])) }]) {
    assert.notEqual(base, computeMerkleRevision([{ ...entries[0], ...edited }, ...entries.slice(1)]));
  }
  for (const bad of [[], [null], [entries[0], entries[0]], [{ ...entries[0], relativePath: '../outside' }],
    [{ ...entries[0], relativePath: 'a\\b.txt' }], [{ ...entries[0], mode: '100666' }]]) {
    assert.throws(() => computeMerkleRevision(bad), { code: 'ERR_MERKLE_MANIFEST_INVALID' });
  }
});

test('Merkle · trusted Company evidence and applied bytes agree, with receipt retry after DB interruption', (t) => {
  const root = fixtureRoot(t);
  const dataDir = filePath.join(root, 'data');
  const projectRoot = filePath.join(root, 'project');
  const workspace = filePath.join(root, 'workspace');
  const receiptDir = filePath.join(dataDir, 'receipts');
  fileSystem.mkdirSync(projectRoot);
  fileSystem.mkdirSync(workspace);
  const relativePath = 'candidate tiếng Việt.txt';
  const candidate = Buffer.from('candidate\r\nbytes');
  const appliedPath = filePath.join(projectRoot, relativePath);
  fileSystem.writeFileSync(filePath.join(workspace, relativePath), candidate);
  fileSystem.writeFileSync(appliedPath, candidate);
  const { db, close } = openHarnessDatabase({ dataDir });
  const sessionId = randomUUID();
  const projectId = hashProjectRoot(canon(projectRoot));
  const laneId = 'lane-m';
  const taskId = 'task-m';
  const at = '2026-11-27T12:00:00.000Z';
  const binding = { ticket: 'TASK-S1-1', branch: 'agents/branches/feature/lane-m', companyRevision: sha256('company revision') };
  const requiredAcceptanceCriteria = [{ id: 'AC-MERKLE-01', requireRealInteraction: false }];
  const acceptanceEvidence = {
    candidateRevision: binding.companyRevision,
    acceptanceResults: [{
      id: 'AC-MERKLE-01',
      status: 'FIX_VERIFIED',
      evidenceLevel: 'INTEGRATION',
      command: 'node --test test_orchestration.mjs',
      exitCode: 0,
      rawOutputSha256: sha256('merkle-output'),
    }],
  };
  const good = { ticket: binding.ticket, branch: binding.branch, revision: binding.companyRevision, at,
    requiredAcceptanceCriteria, acceptanceEvidence,
    files: [{ file: relativePath, sha256: sha256(candidate) }] };
  let authority = good;
  const bridge = createIntegrationReceiptBridge({ db, receiptDir, /* Cho phép ca thử đổi receipt có thẩm quyền để kiểm lỗi đối chiếu. */ readCompanyReceipt: () => authority,
    /* Đọc manifest vật lý của workspace cho đúng tệp fixture. */ readCandidateManifest: () => ({ binding, entries: readPhysicalManifest(canon(workspace), [relativePath]) }) });
  try {
    db.prepare("INSERT INTO sessions (token,username,role,active_workspace,created_at,session_id,orchestrator_project_id) VALUES (?, 'owner','OWNER','BUSINESS',?,?,?)")
      .run(randomUUID(), at, sessionId, projectId);
    db.prepare("INSERT INTO tasks (task_id,client_request_id,payload_sha256,title,prompt,task_type,status,recommended_slots_json,required_cto_domains_json,project_context_json,created_at) VALUES (?, ?, ?, 'Bridge', '', 'UI_ONLY','GRANT_APPROVED','[]',?,?,?)")
      .run(taskId, 'request-m', sha256('test'), '["ui"]', JSON.stringify({ projectPath: projectRoot }), at);
    db.prepare("INSERT INTO lanes (lane_id,task_id,role,model,effort,worker_count,author_lineage_json,candidate_revision,diff_summary,status,updated_at,dispatched_generation) VALUES (?,?,'EXECUTOR','gpt-6.2-sol','high',1,'[\"worker\"]','old','','OPEN',?,0)")
      .run(laneId, taskId, at);
    /**
     * Thêm verdict fixture cho vai trò, actor, revision và quyết định đã chọn.
     * @param {string} role Vai trò reviewer như QA hoặc CTO.
     * @param {string} actor Mã actor lưu trong verdict.
     * @param {string} revision Revision mà verdict đánh giá.
     * @param {string} decision Kết quả review cần lưu.
     * @returns {object} Kết quả chạy câu lệnh INSERT.
     */
    const addReview = (role, actor, revision, decision) => db.prepare(
      "INSERT INTO verdicts (verdict_id,task_id,lane_id,role,domain,actor_id,candidate_revision,decision,status,created_at) VALUES (?,?,?,?,'ui',?,?,?,'VALID',?)",
    ).run(randomUUID(), taskId, laneId, role, actor, revision, decision, at);
    addReview('QA', 'qa', 'old', 'PASS');
    const args = { sessionId, orchestratorGeneration: 0, laneId };
    const { merkleRevision } = bridge.stageCandidate(args);
    assert.equal(db.prepare("SELECT status FROM verdicts WHERE candidate_revision='old'").get().status, 'REVOKED_BY_DIFF');
    // Ghi receipt cho revision đang chờ kiểm tra trong ca thử.
    const record = () => bridge.recordIntegration({ ...args, expectedRevision: merkleRevision });
    assert.throws(record, { code: 'ERR_REVISION_MISMATCH_OR_MISSING_CTO' });
    addReview('QA', 'qa', merkleRevision, 'PASS');
    addReview('CTO', 'cto', merkleRevision, 'APPROVE');
    assert.throws(record, { code: 'ERR_REVISION_MISMATCH_OR_MISSING_CTO' });
    // Tạo bằng chứng review gắn với revision Company và hash vai trò.
    const evidence = (role, actor, decision) => ({
      role, actor, decision, revision: binding.companyRevision, evidenceSha256: sha256(role),
    });
    const approved = { ...good, approvals: [evidence('qa', 'qa', 'PASS'), evidence('cto-ui', 'cto', 'APPROVE')] };
    authority = { ...approved, approvals: [evidence('qa', 'worker', 'PASS'), ...approved.approvals.slice(1)] };
    assert.throws(record, { code: 'ERR_REVISION_MISMATCH_OR_MISSING_CTO' });
    authority = null;
    assert.throws(record, { code: 'ERR_COMPANY_RECEIPT_MISMATCH' });
    authority = { ...good, revision: sha256('wrong revision') };
    assert.throws(record, { code: 'ERR_COMPANY_RECEIPT_MISMATCH' });
    authority = approved;
    fileSystem.writeFileSync(appliedPath, 'different applied bytes');
    assert.throws(record, { code: 'ERR_COMPANY_RECEIPT_MISMATCH' });
    fileSystem.writeFileSync(appliedPath, candidate);
    db.exec("CREATE TRIGGER fail_receipt BEFORE UPDATE OF physical_receipt_sha256 ON lanes BEGIN SELECT RAISE(ABORT, 'fixture after rename'); END");
    assert.throws(record, /fixture after rename/);
    assert.equal(fileSystem.readdirSync(receiptDir).length, 1);
    assert.equal(db.prepare('SELECT physical_receipt_path FROM lanes').get().physical_receipt_path, null);
    db.exec('DROP TRIGGER fail_receipt');
    const receipt = record();
    assert.equal(receipt.companyRevision, binding.companyRevision);
    assert.equal(receipt.merkleRevision, merkleRevision);
    assert.equal(receipt.laneId, laneId);
    assert.equal(receipt.qaActor, 'qa');
    assert.deepEqual(receipt.ctoApprovals, [{ domain: 'ui', actorId: 'cto' }]);
    const file = filePath.join(receiptDir, receipt.physicalReceiptPath);
    const raw = fileSystem.readFileSync(file);
    assert.equal(receipt.physicalReceiptSha256, sha256(raw));
    assert.deepEqual(bridge.verifyReceipt({ laneId }), receipt);
    assert.deepEqual(record(), receipt);
    // Kiểm receipt vật lý của lane hiện tại qua bridge.
    const verify = () => bridge.verifyReceipt({ laneId });
    fileSystem.renameSync(file, file + '.saved');
    assert.throws(verify, { code: 'ERR_PHYSICAL_RECEIPT_MISMATCH' });
    fileSystem.renameSync(file + '.saved', file);
    db.prepare('UPDATE lanes SET physical_receipt_path=?').run('wrong.json');
    assert.throws(verify, { code: 'ERR_PHYSICAL_RECEIPT_MISMATCH' });
    db.prepare('UPDATE lanes SET physical_receipt_path=?, physical_receipt_sha256=?').run(receipt.physicalReceiptPath, sha256('wrong hash'));
    assert.throws(verify, { code: 'ERR_PHYSICAL_RECEIPT_MISMATCH' });
    db.prepare('UPDATE lanes SET physical_receipt_sha256=?').run(sha256(raw));
    fileSystem.appendFileSync(file, ' ');
    assert.throws(verify, { code: 'ERR_PHYSICAL_RECEIPT_MISMATCH' });
  } finally { close(); }
});

test('RK-030 · preserves a foreign empty temp and a temp with no identity record', (t) => {
  for (const kind of ['foreign-empty', 'missing-wal']) {
    const { root, tempPath, prefix, file, options, journalPath, records } = interruptedRollback(t);
    if (kind === 'foreign-empty') {
      const original = filePath.join(root, 'retained-inode');
      const inode = fileSystem.statSync(tempPath, { bigint: true }).ino;
      fileSystem.renameSync(tempPath, original);
      fileSystem.writeFileSync(tempPath, '', { flag: 'wx' });
      assert.notEqual(fileSystem.statSync(tempPath, { bigint: true }).ino, inode);
      assert.equal(fileSystem.statSync(original, { bigint: true }).ino, inode);
    } else {
      const entry = records();
      assert.equal(entry.pop().type, 'ROLLBACK_TEMP_CREATED');
      fileSystem.writeFileSync(journalPath, entry.map((record) => JSON.stringify(record)).join('\n') + '\n');
    }
    assert.throws(() => rollbackIntegrationRun(options), (error) =>
      error.code === 'ERR_ROLLBACK_INTERRUPTED' && error.cause?.code === 'ERR_FS_UNSAFE_PATH');
    assert.deepEqual(fileSystem.readFileSync(tempPath), kind === 'foreign-empty' ? Buffer.alloc(0) : prefix);
    assert.equal(fileSystem.readFileSync(file, 'utf8'), 'after bytes');
    assert.throws(() => assertNoPendingIntegration({ ...options, runId: 'another' }), { code: 'ERR_INTEGRATION_INTERRUPTED' });
  }
});

test('Startup Doctor · six commands, unsupported Node, missing CLI, timeout, Unicode and three stacks', async (t) => {
  const root = fixtureRoot(t);
  const dataDir = filePath.join(root, 'dữ liệu');
  const projectRoot = filePath.join(root, 'dự án');
  fileSystem.mkdirSync(projectRoot);
  const calls = [];
  let phase = 'versions';
  installSpawnFixture(t, (executable, args, options) => {
    calls.push({ executable, args, options });
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    queueMicrotask(() => {
      child.emit('spawn');
      if (phase === 'timeout') return;
      child.stdout.write(phase === 'versions' ? 'v24.14.0\n' : 'v23.8.1\n');
      child.emit('exit', 0);
      child.emit('close', 0);
    });
    return child;
  });
  const names = ['node', 'agy', 'codex', 'claude', 'git', 'cm'];
  const executables = Object.fromEntries(names.map((name) => [name, process.execPath]));
  const options = { projectRoot, dataDir, executables, timeoutMs: 100 };
  fileSystem.writeFileSync(filePath.join(projectRoot, 'requirements.txt'), '');
  const python = await runStartupDoctor(options);
  assert.equal(python.stack, 'Python');
  assert.deepEqual(python.tools.map(({ name, status }) => [name, status]), names.map((name) => [name, 'OK']));
  assert.deepEqual(calls.map(({ args }) => args), [...Array.from({ length: 5 }, () => ['--version']), ['version']]);
  assert.ok(calls.every(({ executable, options: launch }) => executable === canon(process.execPath) &&
    launch.cwd === projectRoot && launch.shell === false && launch.windowsHide));
  if (windows) {
    assert.equal(python.guidance[0].type, 'OWNER-ONLY');
    assert.equal(python.guidance[0].dataDir, dataDir);
  }
  fileSystem.writeFileSync(filePath.join(projectRoot, 'package.json'), '{}');
  phase = 'old';
  const node = await runStartupDoctor({ ...options, executables: { ...executables, agy: filePath.join(root, 'missing.exe') } });
  assert.equal(node.stack, 'Node');
  assert.equal(node.tools[0].status, 'UNSUPPORTED');
  assert.equal(node.tools[1].status, 'MISSING');
  fileSystem.mkdirSync(filePath.join(projectRoot, 'ProjectSettings'));
  fileSystem.writeFileSync(filePath.join(projectRoot, 'ProjectSettings/ProjectVersion.txt'), 'fixture');
  phase = 'timeout';
  const [unity] = await Promise.all([runStartupDoctor({ ...options, timeoutMs: 20 }), wait(60)]);
  assert.equal(unity.stack, 'Unity');
  assert.ok(unity.tools.every(({ status }) => status === 'TIMEOUT'));
  await assert.rejects(runStartupDoctor({ ...options, projectRoot: filePath.join(root, 'unavailable') }),
    { code: 'ERR_DOCTOR_PROJECT_UNAVAILABLE' });
  assert.equal(fileSystem.existsSync(dataDir), false);
});

test('F-01 · Windows cleanup failure quarantines the verified tree after a complete RPC timed out', async (t) => {
  if (!windows) { t.skip('Windows taskkill path'); return; }
  const probePid = 100000201;
  const descendant = 100000202;
  const members = [{ pid: probePid, startTimeMs: 1231 }, { pid: descendant, startTimeMs: 1232 }];
  let exited = false;
  /**
   * Trả trạng thái giả theo PID để kiểm nhánh sống, chết và chưa xác định.
   * @param {number} pid PID fixture cần tra.
   * @returns {object} Trạng thái cùng start time nếu tiến trình còn sống.
   */
  const inspectProcess = (pid) => {
    const member = members.find((item) => item.pid === pid);
    if (member) return exited ? { status: 'DEAD' } : { status: 'ALIVE', startTimeMs: member.startTimeMs };
    return alwaysAlive();
  };
  const f = await httpFixture(t, ({ base }) => httpSettings({ base }, {
    executables: { codex: process.execPath }, probeTimeoutMs: 80, inspectProcess,
    /* Xác nhận PID rồi trả cây tiến trình đã dựng sẵn. */ inspectProbeTree(pid) { assert.equal(pid, probePid); return members; },
  }));
  const projectId = hashProjectRoot(canon(f.root));
  const authRoot = filePath.join(f.base, 'auth');
  const { quota } = createAuth(authRoot, 'quota');
  const observer = openProfileBroker({ brokerDir: filePath.join(f.base, 'broker'), authRoots: [authRoot], inspectProcess });
  const same = { authDir: quota, projectId, ownerPid: process.pid, ownerProcessStartMs: 1230, claimId: 'subsequent' };
  const other = { ...same, projectId: 'other-project', ownerPid: 100000203 };
  let verifiedHelperCalls = 0;
  let probeCalls = 0;
  installSpawnFixture(t, (exe, args) => {
    const child = new EventEmitter();
    if (filePath.basename(exe).toLowerCase() === 'taskkill.exe') {
      verifiedHelperCalls++;
      assert.deepEqual(args, ['/PID', String(probePid), '/T', '/F']);
      assert.throws(() => observer.acquireLease(same), { code: 'ERR_PROFILE_LEASE_BUSY' });
      assert.throws(() => observer.acquireLease(other), { code: 'ERR_PROFILE_LEASE_BUSY' });
      queueMicrotask(() => child.emit('exit', 1));
      return child;
    }
    probeCalls++;
    child.pid = probePid;
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin = new Writable({ /* Nhận stdin fixture và hoàn tất ghi ngay, không giữ dữ liệu. */ write(_chunk, _encoding, done) { done(); } });
    // Tiến trình giả nhận lệnh dừng thành công để nhánh cleanup tiếp tục.
    child.kill = () => true;
    const resetsAt = Math.floor(Date.now() / 1000) + 86400;
    queueMicrotask(() => {
      child.emit('spawn');
      for (const reply of [
        { id: 1, result: {} }, { id: 2, result: { account: { planType: 'team' } } },
        { id: 3, result: { rateLimits: { primary: { windowDurationMins: 300, usedPercent: 10, resetsAt },
          secondary: { windowDurationMins: 10080, usedPercent: 15, resetsAt } } } },
      ]) child.stdout.write(JSON.stringify(reply) + '\n');
    });
    return child;
  });
  try {
    assert.equal((await f.route('/api/account-profiles', {
      projectId, profileId: 'quota', authDir: quota, provider: 'codex', workspaceType: 'BUSINESS',
    })).status, 201);
    const endpoint = '/api/account-profiles/usage?projectId=' + projectId + '&profileId=quota';
    const first = await f.route(endpoint);
    assert.equal(first.body.probeStatus, 'UNKNOWN');
    assert.equal(first.body.reason, 'TIMEOUT');
    assert.deepEqual(first.body.windows, { '5h': null, '7d': null });
    assert.equal(verifiedHelperCalls, 1);
    assert.deepEqual(observer.listLeases()[0].claims.map(({ phase, members }) => ({ phase, members })),
      [{ phase: 'QUARANTINED', members }]);
    for (const identity of [same, other]) assert.throws(() => observer.acquireLease(identity), { code: 'ERR_PROFILE_LEASE_BUSY' });
    assert.equal((await f.route(endpoint)).body.reason, 'PROFILE_LEASE_BUSY');
    assert.equal(probeCalls, 1);
    exited = true;
    assert.deepEqual(observer.acquireLease(same).claims, [{ claimId: same.claimId, phase: 'IDLE' }]);
  } finally { observer.close(); }
});

test('F-02 · loopback ServerResponse caps chunked bytes and isolates a corked client', async () => {
  const stream = createEventStream();
  const responses = new Map();
  const projectId = 'project';
  const server = http.createServer((req, res) => {
    const id = req.url;
    responses.set(id, res);
    stream.attach({ response: res, projectId, sessionId: id });
  });
  const ready = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await ready;
  const requests = [];
  let received = '';
  /**
   * Mở HTTP request loopback, giữ request để dọn cuối test và tùy chọn ghìm response.
   * @param {string} suffix Đường dẫn request trên server fixture.
   * @param {boolean} slow Có tạm dừng đọc response để mô phỏng client chậm hay không.
   * @returns {Promise<void>} Hoàn tất khi nhận headers từ server.
   * @throws {Error} Khi request loopback lỗi.
   */
  const connect = (suffix, slow) => new Promise((resolve, reject) => {
    const request = http.get({ host: '127.0.0.1', port: server.address().port, path: suffix }, (response) => {
      response.on('error', () => {});
      if (slow) response.pause();
      else response.setEncoding('utf8').on('data', (data) => { received += data; });
      resolve();
    });
    requests.push(request);
    request.on('error', reject);
  });
  try {
    await Promise.all([connect('/slow', true), connect('/healthy', false)]);
    const slow = responses.get('/slow');
    const healthy = responses.get('/healthy');
    assert.ok(slow instanceof http.ServerResponse);
    slow.cork();
    slow.write(': ' + 'x'.repeat(128) + '\n\n');
    const headerBytes = Buffer.byteLength('id: ' + 'x'.repeat(38) + '\nevent: fixture\ndata: ""\n\n');
    const exactPayload = 'z'.repeat(524288 - slow.writableLength - headerBytes);
    const id = stream.publish({ projectId, type: 'fixture', data: exactPayload });
    assert.ok(slow.writableLength <= 524288);
    assert.equal(slow.destroyed, true);
    assert.equal(healthy.destroyed, false);
    await eventually(() => received, (text) => text.includes(id) && text.includes(exactPayload));
    const follow = stream.publish({ projectId, type: 'fixture', data: 'continued' });
    await eventually(() => received, (text) => text.includes(follow) && text.includes('continued'));
    assert.equal(healthy.destroyed, false);
  } finally {
    stream.close();
    for (const request of requests) request.destroy();
    await new Promise((resolve) => server.close(resolve));
  }
});

/**
 * Dựng DB, broker, project và các helper đăng ký profile/cấp grant cho dispatch.
 * @param {import('node:test').TestContext} t Ngữ cảnh test quản lý thư mục fixture.
 * @returns {object} Tài nguyên fixture và hàm đóng broker cùng DB.
 */
function dispatchFixture(t) {
  const root = fixtureRoot(t);
  const { auth, project, workspace } = createAuth(root, 'auth', 'project', 'workspace');
  const { db, close } = openHarnessDatabase({ dataDir: filePath.join(root, 'data') });
  const broker = openProfileBroker({ brokerDir: filePath.join(root, 'broker'), authRoots: [auth], inspectProcess: alwaysAlive });
  const projectId = hashProjectRoot(project);
  const sessionId = randomUUID();
  const at = new Date().toISOString();
  db.prepare("INSERT INTO sessions(token,username,role,active_workspace,created_at,session_id,orchestrator_project_id) VALUES (?, 'owner','OWNER','BUSINESS',?,?,?)")
    .run(randomUUID(), at, sessionId, projectId);
  db.prepare("INSERT INTO tasks(task_id,client_request_id,payload_sha256,title,prompt,task_type,status,recommended_slots_json,required_cto_domains_json,project_context_json,created_at) VALUES ('task','request',?,'Test','Work','UI_ONLY','GRANT_APPROVED','[]','[]',?,?)")
    .run(sha256('fixture'), JSON.stringify({ projectPath: project }), at);
  // Đăng ký profile với khóa thư mục vật lý do broker tính.
  const register = (id, dir, provider, workspaceType = 'BUSINESS') => db.prepare(
    'INSERT INTO account_profiles(profile_id,project_id,provider,auth_dir,physical_dir_key,workspace_type,created_at_utc) VALUES (?,?,?,?,?,?,?)',
  ).run(id, projectId, provider, dir, broker.describeAuthDir(dir).physicalDirKey, workspaceType, at);
  // Lưu grant fixture rồi trả các trường chung cho lệnh dispatch.
  const grant = (slot) => {
    db.prepare("INSERT INTO assignment_grants VALUES ('grant','task','OL-demo',?,?)")
      .run(JSON.stringify([{ ...slot, scope: null, routingMode: 'live_usage_dynamic' }]), at);
    return { sessionId, orchestratorGeneration: 0, taskId: 'task', grantId: 'grant',
      role: slot.role, model: slot.model, effort: slot.effort };
  };
  return { root, auth, workspace, db, broker, projectId, sessionId, at, register, grant,
    /* Đóng broker và DB cùng vòng đời fixture. */ close() { broker.close(); close(); } };
}

test('F-03 · replacing the approved executable at its original path is refused before spawn', async (t) => {
  const fixture = dispatchFixture(t);
  const authDir = createAuth(fixture.auth, 'custom').custom;
  const exe = filePath.join(fixture.root, 'runner.exe');
  fileSystem.writeFileSync(exe, 'native fixture', { mode: 0o755 });
  const provider = { id: 'custom-runner', displayName: 'Runner', cli: exe, modelFlag: '--model',
    effortFlag: '--effort', profileEnv: 'CUSTOM_HOME', models: { example: { roles: ['TESTER'] } } };
  const policy = loadModelPolicy({ policyPath: repoPolicy, customProviders: [provider],
    customAllowlist: [{ ...provider, efforts: ['high'] }] });
  const args = fixture.grant({ role: 'TESTER', provider: provider.id, model: 'example', effort: 'high', workerCount: 1 });
  fixture.register('profile', authDir, provider.id, 'UNKNOWN');
  let spawned = 0;
  installSpawnFixture(t, () => { spawned++; throw new Error('unexpected spawn'); });
  const workers = openWorkerSupervisor({ ...fixture, policy, /* Thay executable đã duyệt để test xác minh lại trước spawn. */ resolveLaunchSpec() {
    fileSystem.renameSync(exe, exe + '.retained');
    fileSystem.writeFileSync(exe, 'replacement', { mode: 0o755 });
    return { executable: exe, args: [], cwd: fixture.workspace, env: {}, stdin: '' };
  } });
  try {
    await assert.rejects(workers.dispatchWorker({ ...args, laneId: 'lane', requestId: 'run', profileId: 'profile' }),
      { code: 'ERR_CUSTOM_PROVIDER_NOT_ALLOWED' });
    assert.equal(spawned, 0);
  } finally {
    await workers.close();
    fixture.close();
  }
});

test('F-04 · physical auth key carries quota floor and workspace mismatch to aliases', async (t) => {
  const fixture = dispatchFixture(t);
  const { shared, independent } = createAuth(fixture.auth, 'shared', 'independent');
  fixture.register('active', shared, 'codex');
  fixture.register('alias', shared, 'codex', 'PERSONAL');
  fixture.register('independent', independent, 'codex');
  fixture.db.prepare("UPDATE sessions SET supervisor_state='ACTIVE', active_profile_id='active', subagent_spawn_locked=1").run();
  const args = fixture.grant({ role: 'EXECUTOR', provider: 'codex', model: 'gpt-6.2-sol', effort: 'high', workerCount: 2 });
  const policy = loadModelPolicy({ policyPath: repoPolicy });
  let spawned = 0;
  installSpawnFixture(t, () => {
    const child = new EventEmitter();
    child.pid = 100001000 + ++spawned;
    child.stdin = new Writable({ /* Hoàn tất ngay thao tác ghi stdin để fixture giả lập child chạy nền. */ write(_chunk, _encoding, done) { done(); } });
    // Giả lập child đã được tách nền mà không gọi hệ điều hành.
    child.unref = () => {};
    queueMicrotask(() => child.emit('spawn'));
    setImmediate(() => child.emit('exit', 0, null));
    return child;
  });
  const workers = openWorkerSupervisor({ ...fixture, policy, /* Cấp spec Node tối giản cho worker fixture. */ resolveLaunchSpec() {
    return { executable: process.execPath, args: [], cwd: fixture.workspace, env: {}, stdin: '' };
  } });
  // Dispatch profile với lane và request ID riêng cho từng lần gọi.
  const dispatch = (profileId) => workers.dispatchWorker({ ...args, laneId: 'lane-' + profileId, requestId: randomUUID(), profileId });
  try {
    await assert.rejects(dispatch('alias'), { code: 'ERR_SUBAGENT_SPAWN_LOCKED' });
    assert.equal((await dispatch('independent')).run.state, 'RUNNING');
    fixture.db.exec('UPDATE sessions SET subagent_spawn_locked=0');
    fixture.db.prepare("INSERT INTO usage_probe_snapshots(profile_id,probe_status,observed_at_utc,payload_json) VALUES ('alias','UNKNOWN',?,?)")
      .run(fixture.at, JSON.stringify({ probeStatus: 'UNKNOWN', reason: 'WORKSPACE_MISMATCH' }));
    for (const profileId of ['active', 'alias']) {
      await assert.rejects(dispatch(profileId), { code: 'ERR_PROFILE_WORKSPACE_MISMATCH' });
    }
    assert.equal(spawned, 1);
    await new Promise((resolve) => setImmediate(resolve));
  } finally {
    await workers.close();
    fixture.close();
  }
});

test('F-06 · startup restores owned and vacant leases and fences a lease taken by another project', async (t) => {
  for (const scenario of ['owned', 'vacant', 'taken']) {
    const fixture = dispatchFixture(t);
    const dir = createAuth(fixture.auth, 'profile').profile;
    fixture.register('profile', dir, 'codex');
    const brokerDir = filePath.join(fixture.root, 'broker');
    /**
     * Mở supervisor cho fixture với worker list rỗng để kiểm phục hồi lease.
     * @param {object} broker Broker fixture cần dùng khi mở lại.
     * @returns {object} Supervisor được nối với DB và broker đó.
     */
    const make = (broker) => createHarnessSupervisor({ db: fixture.db, broker, workers: { /* Báo không có worker cũ trong các ca mở lại supervisor. */ listWorkers: () => [] } });
    let supervisor = make(fixture.broker);
    let restored;
    try {
      const args = { sessionId: fixture.sessionId, projectId: fixture.projectId, profileId: 'profile', orchestratorGeneration: 0 };
      await supervisor.start(args);
      const lease = fixture.broker.listLeases()[0];
      const former = { physicalDirKey: lease.physicalDirKey, leaseVersion: lease.leaseVersion, projectId: fixture.projectId,
        ownerPid: lease.ownerPid, ownerProcessStartMs: lease.ownerProcessStartMs, claimId: fixture.sessionId };
      supervisor.close();
      if (scenario !== 'owned') fixture.broker.releaseLease(former);
      if (scenario === 'taken') fixture.broker.acquireLease({ ...former, authDir: dir, projectId: 'other-project', claimId: 'other' });
      fixture.broker.close();
      restored = openProfileBroker({ brokerDir, authRoots: [fixture.auth], inspectProcess: alwaysAlive });
      const renew = restored.renewLease;
      let renewals = 0;
      // Đếm lần renew rồi vẫn gọi broker thật để kiểm đúng luồng khôi phục.
      restored.renewLease = (lease) => { renewals++; return renew(lease); };
      supervisor = make(restored);
      if (scenario === 'taken') {
        assert.equal(supervisor.status(args).supervisorState, 'IDLE');
        assert.equal(supervisor.status(args).orchestratorGeneration, 1);
        assert.equal(restored.listLeases()[0].ownerProjectId, 'other-project');
        await assert.rejects(supervisor.start({ ...args, orchestratorGeneration: 1 }), { code: 'ERR_PROFILE_LEASE_BUSY' });
      } else {
        assert.equal(supervisor.status(args).supervisorState, 'ACTIVE');
        assert.equal(renewals, 1);
        const current = restored.listLeases()[0];
        assert.equal(current.leaseVersion, lease.leaseVersion + Number(scenario === 'vacant'));
        assert.equal(current.ownerProjectId, fixture.projectId);
        assert.ok(Date.parse(current.expiresAtUtc) > Date.parse(current.heartbeatAtUtc));
        await supervisor.start(args);
        assert.equal(renewals, 2);
        if (scenario === 'owned') {
          const owner = { authDir: dir, projectId: fixture.projectId, ownerPid: current.ownerPid,
            ownerProcessStartMs: current.ownerProcessStartMs };
          const probe = { ...owner, physicalDirKey: current.physicalDirKey, leaseVersion: current.leaseVersion,
            claimId: 'running-probe' };
          restored.acquireLease(probe);
          restored.renewLease({ ...probe, claim: { claimId: probe.claimId, phase: 'PROBING' } });
          try {
            const duringProbe = await supervisor.start(args);
            assert.equal(duringProbe.supervisorState, 'ACTIVE');
            assert.equal(duringProbe.activeProfileId, 'profile');
            assert.equal(duringProbe.orchestratorGeneration, 0);
            assert.equal(restored.listLeases()[0].leaseVersion, current.leaseVersion);
            assert.equal(restored.listLeases()[0].claims.find(({ claimId }) => claimId === probe.claimId).phase, 'PROBING');
            assert.throws(() => restored.acquireLease({ ...owner, claimId: 'new-work' }), { code: 'ERR_PROFILE_LEASE_BUSY' });
            assert.throws(() => restored.acquireLease({ ...owner, projectId: 'other-project', claimId: 'new-work' }),
              { code: 'ERR_PROFILE_LEASE_BUSY' });
          } finally { restored.releaseLease(probe); }
        }
      }
    } finally {
      supervisor.close();
      restored?.close();
      fixture.close();
    }
  }
});

test('F-09 · Owner HTTP verdict labels cannot approve a physical receipt', async (t) => {
  const entry = { relativePath: 'fixture.txt', mode: '100644', sha256: sha256('fixture') };
  const merkle = computeMerkleRevision([entry]);
  const binding = { ticket: 'TASK-fixture', branch: 'agents/branches/feature/fixture', companyRevision: sha256('company') };
  const trustedReceipt = { ticket: binding.ticket, branch: binding.branch, revision: binding.companyRevision,
    at: new Date().toISOString(), files: [{ file: entry.relativePath, sha256: entry.sha256 }] };
  const f = await httpFixture(t, ({ base }) => httpSettings({ base }, { /* Trả receipt đáng tin cậy cho ca kiểm quyền phê duyệt. */ readCompanyReceipt: () => trustedReceipt }));
  const created = await f.route('/api/tasks', { clientRequestId: 'verdict-task', title: 'Review', prompt: '', taskType: 'UI_ONLY' });
  const { taskId } = created.body.task;
  const sqlite = sqliteFixture(f.dataDir);
  try {
    sqlite.prepare("INSERT INTO lanes (lane_id, task_id, role, model, effort, worker_count, author_lineage_json, candidate_revision, diff_summary, status, continuation_bundle_json, updated_at, dispatched_generation, merkle_revision) VALUES ('physical',?,'EXECUTOR','gpt-6.2-sol','high',1,'[]',?,'','OPEN',?,?,0,?)")
      .run(taskId, merkle, JSON.stringify({ physicalCandidate: { binding, manifest: [entry] } }), trustedReceipt.at, merkle);
    for (const [role, decision] of [['QA', 'PASS'], ['CTO', 'APPROVE']]) {
      const verdict = await f.route('/api/verdicts', { laneId: 'physical', role, actorId: 'self-declared-' + role,
        domain: 'ui', candidateRevision: merkle, decision });
      assert.equal(verdict.status, 409, JSON.stringify(verdict.body));
      assert.equal(verdict.body.error, 'ERR_PHYSICAL_LANE_REQUIRES_BRIDGE');
    }
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM verdicts').get().n, 0);
    const receipt = await f.route('/api/integration/receipt', { laneId: 'physical', orchestratorGeneration: 0, expectedRevision: merkle });
    assert.equal(receipt.status, 409, JSON.stringify(receipt.body));
    assert.equal(receipt.body.error, 'ERR_REVISION_MISMATCH_OR_MISSING_CTO');
    assert.equal(sqlite.prepare("SELECT status FROM lanes WHERE lane_id='physical'").get().status, 'OPEN');
  } finally { sqlite.close(); }
});

test('F-05 · facade consumes a trusted RPC quota notification and delivers ready steering once', async (t) => {
  // Mặc định production tắt xoay tự động (POL-04); fixture này bật tường minh để kiểm đường truyền RPC 429 và phát steering một lần trên BUSINESS.
  const f = await httpFixture(t, ({ base }) => httpSettings({ base }, {
    executables: { codex: process.execPath }, quotaComplianceRegistry: verifiedQuotaRegistry,
  }));
  const projectId = hashProjectRoot(canon(f.root));
  const { source, destination } = createAuth(filePath.join(f.base, 'auth'), 'source', 'destination');
  for (const [profileId, authDir] of [['source', source], ['destination', destination]]) {
    assert.equal((await f.route('/api/account-profiles', { projectId, profileId, authDir, provider: 'codex', workspaceType: 'BUSINESS' })).status, 201);
  }
  const gen = { orchestratorGeneration: 0 };
  assert.equal((await f.route('/api/orchestration/start', { ...gen, projectId, profileId: 'source' })).status, 200);
  const task = (await f.route('/api/tasks', { clientRequestId: 'quota-facade', title: 'Quota', prompt: '', taskType: 'UI_ONLY' })).body.task;
  const slot = { role: 'EXECUTOR', model: 'gpt-6.2-sol', effort: 'high', provider: 'codex', workerCount: 2 };
  const { grant } = (await f.route('/api/orchestration/grants', { taskId: task.taskId, ownerApprovalOlId: 'OL-fixture', slots: [slot] })).body;
  const db = sqliteFixture(f.dataDir);
  const pids = [10001001, 10001002];
  let probeSpawns = 0;
  installSpawnFixture(t, () => {
    probeSpawns++;
    const child = new EventEmitter();
    child.pid = 10001111;
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin = new Writable({ /* Hoàn tất stdin ngay để child giả đi hết luồng probe. */ write(_chunk, _encoding, done) { done(); } });
    queueMicrotask(() => {
      child.emit('spawn');
      child.stdout.write('{"id":1,"result":{}}\n{"id":3,"error":{"code":429}}\n');
      child.emit('exit', 0);
      child.emit('close', 0);
    });
    return child;
  });
  try {
    const { session_id: sessionId } = db.prepare('SELECT session_id FROM sessions WHERE token=?').get(f.token);
    const at = new Date().toISOString();
    const lane = db.prepare("INSERT INTO lanes (lane_id,task_id,role,model,effort,worker_count,author_lineage_json,candidate_revision,diff_summary,status,updated_at,dispatched_generation) VALUES (?,?,'EXECUTOR','gpt-6.2-sol','high',1,'[]','','','OPEN',?,0)");
    const run = db.prepare("INSERT INTO worker_runs(run_id,session_id,project_id,task_id,lane_id,grant_id,profile_id,launch_generation,request_id,request_sha256,state,pid,process_start_ms,effective_fast_mode,evaluated_at_utc,updated_at_utc) VALUES (?,?,?,?,?,?,'source',0,?,?,'RUNNING',?,1230,0,?,?)");
    for (let i = 0; i < pids.length; i++) {
      lane.run('lane-' + i, task.taskId, at);
      run.run('run-' + i, sessionId, projectId, task.taskId, 'lane-' + i, grant.grantId, 'request-' + i,
        sha256('request-' + i), pids[i], at, at);
    }
    const sample = suppliedUsage(Date.now(), 50);
    db.prepare("INSERT INTO usage_probe_snapshots (profile_id,probe_status,observed_at_utc,valid_until_utc,payload_json) VALUES ('destination','LIVE',?,?,?)")
      .run(sample.observedAtUtc, sample.validUntilUtc, JSON.stringify(sample));
    db.prepare("INSERT INTO usage_probe_snapshots (profile_id,probe_status,observed_at_utc,valid_until_utc,payload_json) VALUES ('source','LIVE',?,?,?)")
      .run(sample.observedAtUtc, sample.validUntilUtc, JSON.stringify(sample));
    const conflict = (await f.route('/api/steering', { ...gen, taskId: task.taskId, requestId: 'conflict',
      kind: 'SCOPE_CONFLICT', laneIds: ['lane-0'], body: 'Next task' })).body;
    const usage = '/api/account-profiles/usage?projectId=' + projectId + '&profileId=source';
    assert.equal((await f.route(usage)).body.probeStatus, 'UNKNOWN');
    assert.equal((await f.route(usage)).status, 200);
    // Đọc status để poll các lần chuyển trạng thái trong ca thử.
    const poll = async (headers) => (await f.route('/api/orchestration/status?projectId=' + projectId, undefined, headers)).body;
    const next = await poll();
    assert.equal(next.orchestratorGeneration, 1);
    assert.equal(next.activeProfileId, 'destination');
    assert.deepEqual(next.workers.map((worker) => worker.pid), pids);
    assert.equal(probeSpawns, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM orchestrator_checkpoints').get().n, 1);
    const resolved = await f.route('/api/steering/resolve', { orchestratorGeneration: 1,
      steeringId: conflict.steeringId, decision: 'FINISH_THEN_PATCH' });
    assert.equal(resolved.body.state, 'WAITING_WORKERS');
    db.prepare("UPDATE worker_runs SET state='EXITED' WHERE run_id='run-0'").run();
    const observerToken = await f.login();
    const observerHeaders = { Authorization: 'Bearer ' + observerToken };
    const idle = await poll(observerHeaders);
    assert.equal(idle.supervisorState, 'IDLE');
    assert.deepEqual(idle.readySteering, []);
    const steeringRow = db.prepare('SELECT state FROM steering_events WHERE steering_id=?');
    assert.equal(idle.steering.find((item) => item.steeringId === conflict.steeringId).state, 'READY');
    assert.equal(steeringRow.get(conflict.steeringId).state, 'READY');
    const observerStart = await f.route('/api/orchestration/start', { ...gen, projectId, profileId: 'destination' }, observerHeaders);
    assert.equal(observerStart.body.supervisorState, 'ACTIVE');
    assert.deepEqual((await poll(observerHeaders)).readySteering, []);
    const observerSession = db.prepare('SELECT session_id FROM sessions WHERE token=?').get(observerToken).session_id;
    assert.equal(f.app.engine.orchestrationSignals.consumeSteering({ ...gen, sessionId: observerSession, steeringId: conflict.steeringId }), null);
    assert.equal(steeringRow.get(conflict.steeringId).state, 'READY');
    assert.throws(() => f.app.engine.orchestrationSignals.consumeSteering({ ...gen, sessionId, steeringId: conflict.steeringId }),
      { code: 'ERR_STALE_ORCHESTRATOR_GENERATION' });
    const resume = await poll();
    assert.deepEqual(resume.readySteering.map(({ steeringId, body }) => ({ steeringId, body })),
      [{ steeringId: conflict.steeringId, body: 'Next task' }]);
    // GET /api/orchestration/status giữ nguyên trạng thái READY cho tới khi được tiêu thụ tường minh qua POST.
    assert.equal(resume.steering.find((item) => item.steeringId === conflict.steeringId).state, 'READY');
    assert.deepEqual((await poll()).readySteering.map(({ steeringId }) => steeringId), [conflict.steeringId]);
    const consumedResume = await f.route('/api/steering/consume', { orchestratorGeneration: 1, steeringId: conflict.steeringId });
    assert.equal(consumedResume.status, 200);
    assert.equal(consumedResume.body.steering.state, 'CONSUMED');
    assert.deepEqual((await poll()).readySteering, []);
    assert.equal((await poll()).workers.find((worker) => worker.runId === 'run-1').pid, pids[1]);
    assert.equal((await f.route('/api/orchestration/simulate-429', {})).status, 404);
  } finally { db.close(); }
});

test('R1 · Self-hosting rebinds an IDLE session from Portable A to project B', async (t) => {
  const f = await httpFixture(t, httpSettings);
  const rootB = filePath.join(f.base, 'project-b');
  const rootC = filePath.join(f.base, 'project-c');
  fileSystem.mkdirSync(rootB);
  fileSystem.mkdirSync(rootC);
  fileSystem.writeFileSync(filePath.join(rootB, 'package.json'), '{}');
  const projectA = hashProjectRoot(canon(f.root));
  const projectB = hashProjectRoot(canon(rootB));
  const { personal } = createAuth(filePath.join(f.base, 'auth'), 'personal');
  const oldStatus = await f.route('/api/orchestration/status?projectId=' + projectA);
  assert.equal(oldStatus.body.supervisorState, 'IDLE');

  const observerHeaders = { Authorization: 'Bearer ' + await f.login() };
  assert.equal((await f.route('/api/model-policy', undefined, observerHeaders)).body.projectId, projectA);

  const stream = await fetch(f.url + '/api/events/stream?projectId=' + projectA, {
    headers: { Authorization: 'Bearer ' + f.token }, signal: AbortSignal.timeout(5000),
  });
  assert.equal(stream.status, 200);
  const reader = stream.body.getReader();
  t.after(() => reader.cancel().catch(() => {}));
  assert.match(Buffer.from((await reader.read()).value).toString('utf8'), /event: cursor/);

  const opened = await f.route('/api/projects/open', { projectPath: rootB });
  assert.equal(opened.status, 200, JSON.stringify(opened.body));
  assert.equal(opened.body.orchestrationProjectId, projectB);
  assert.equal(opened.body.orchestrationRebound, true);
  assert.equal(await reader.read().then(({ done }) => done, (error) => {
    assert.equal(error.cause?.code, 'UND_ERR_SOCKET');
    return true;
  }), true);

  const policy = await f.route('/api/model-policy');
  assert.equal(policy.status, 200);
  assert.equal(policy.body.projectId, projectB);

  const registered = await f.route('/api/account-profiles', {
    projectId: projectB, profileId: 'self-host-b', authDir: personal, provider: 'codex', workspaceType: 'PERSONAL',
  });
  assert.equal(registered.status, 201, JSON.stringify(registered.body));
  assert.equal(registered.body.profile.projectId, projectB);
  const status = await f.route('/api/orchestration/status?projectId=' + projectB);
  assert.equal(status.status, 200, JSON.stringify(status.body));
  assert.equal(status.body.projectId, projectB);

  for (const projectId of ['other', hashProjectRoot(canon(rootC))]) {
    const mismatch = await f.route('/api/orchestration/status?projectId=' + projectId);
    assert.equal(mismatch.status, 403);
    assert.equal(mismatch.body.error, 'ERR_PROJECT_MISMATCH');
  }

  // Sidebar gửi projectId của A ngay khi chọn lại dự án, trong khi B vẫn là dự án đang mở trên server.
  const sidebarProfile = await f.route('/api/account-profiles', {
    projectId: projectA, profileId: 'self-host-a', authDir: personal, provider: 'codex', workspaceType: 'PERSONAL',
  });
  assert.equal(sidebarProfile.status, 201, JSON.stringify(sidebarProfile.body));
  assert.equal(sidebarProfile.body.profile.projectId, projectA);
  const sidebarStream = await fetch(f.url + '/api/events/stream?projectId=' + projectA, {
    headers: { Authorization: 'Bearer ' + f.token }, signal: AbortSignal.timeout(5000),
  });
  assert.equal(sidebarStream.status, 200);
  await sidebarStream.body.cancel();
  assert.equal((await f.route('/api/model-policy')).body.projectId, projectA);
  const doctor = await f.route('/api/startup/doctor');
  assert.equal(doctor.status, 200, JSON.stringify(doctor.body));
  assert.equal(doctor.body.stack, 'Node');
  const backToB = await f.route('/api/orchestration/status?projectId=' + projectB);
  assert.equal(backToB.status, 200, JSON.stringify(backToB.body));
  assert.equal(backToB.body.projectId, projectB);

  const observerStatus = await f.route('/api/orchestration/status?projectId=' + projectB, undefined, observerHeaders);
  assert.equal(observerStatus.status, 200, JSON.stringify(observerStatus.body));
  assert.equal(observerStatus.body.projectId, projectB);

  const unboundHeaders = { Authorization: 'Bearer ' + await f.login() };
  const openedBeforeBinding = await f.route('/api/projects/open', { projectPath: rootB }, unboundHeaders);
  assert.equal(openedBeforeBinding.body.orchestrationProjectId, projectB);
  assert.equal(openedBeforeBinding.body.orchestrationRebound, true);
  assert.equal((await f.route('/api/model-policy', undefined, unboundHeaders)).body.projectId, projectB);
  const openedAgain = await f.route('/api/projects/open', { projectPath: rootB }, unboundHeaders);
  assert.equal(openedAgain.body.orchestrationRebound, false);

  const task = await f.route('/api/tasks', {
    projectPath: rootB, clientRequestId: 'self-host-task', title: 'Project B', prompt: 'Fixture task in B', taskType: 'UI_ONLY',
  });
  assert.equal(task.status, 201, JSON.stringify(task.body));
  const { taskId } = task.body.task;
  const grant = await f.route('/api/orchestration/grants', {
    taskId, ownerApprovalOlId: 'OL-fixture',
    slots: [{ role: 'EXECUTOR', model: 'gpt-6.2-sol', effort: 'high', provider: 'codex' }],
  });
  assert.equal(grant.status, 200, JSON.stringify(grant.body));

  const database = sqliteFixture(f.dataDir);
  try {
    const { session_id: sessionId } = database.prepare('SELECT session_id FROM sessions WHERE token=?').get(f.token);
    const now = new Date().toISOString();
    const laneId = 'self-host-live-lane';
    database.prepare(`
      INSERT INTO lanes (lane_id,task_id,role,model,effort,worker_count,author_lineage_json,
        candidate_revision,diff_summary,status,updated_at,dispatched_generation)
      VALUES (?,?,'EXECUTOR','gpt-6.2-sol','high',1,'[]','','','OPEN',?,0)
    `).run(laneId, taskId, now);
    // Dùng hàng worker fixture để kiểm trạng thái sống mà không phải khởi chạy CLI.
    database.prepare(`
      INSERT INTO worker_runs (run_id,session_id,project_id,task_id,lane_id,grant_id,profile_id,
        launch_generation,request_id,request_sha256,state,effective_fast_mode,evaluated_at_utc,updated_at_utc)
      VALUES ('self-host-run',?,?,?,?,?,'self-host-b',0,'self-host-request',?,'RESERVED',0,?,?)
    `).run(sessionId, projectB, taskId, laneId, grant.body.grant.grantId, sha256('self-host-request'), now, now);
    const updateState = database.prepare("UPDATE worker_runs SET state=? WHERE run_id='self-host-run'");
    for (const state of ['RESERVED', 'RUNNING', 'START_UNKNOWN']) {
      updateState.run(state);
      const blocked = await f.route('/api/projects/open', { projectPath: f.root }, observerHeaders);
      assert.equal(blocked.status, 200, JSON.stringify(blocked.body));
      assert.equal(blocked.body.orchestrationProjectId, projectB, state);
      assert.equal(blocked.body.orchestrationRebound, false, state);
      const requested = await f.route('/api/orchestration/status?projectId=' + projectA, undefined, observerHeaders);
      assert.equal(requested.status, 403, JSON.stringify(requested.body));
      assert.equal(requested.body.error, 'ERR_PROJECT_MISMATCH');
    }
    updateState.run('EXITED');
    const switched = await f.route('/api/projects/open', { projectPath: f.root }, observerHeaders);
    assert.equal(switched.body.orchestrationProjectId, projectA);
    assert.equal(switched.body.orchestrationRebound, true);
    const knownInactive = await f.route('/api/orchestration/status?projectId=' + projectB, undefined, observerHeaders);
    assert.equal(knownInactive.status, 200, JSON.stringify(knownInactive.body));
    assert.equal(knownInactive.body.projectId, projectB);
  } finally {
    database.close();
  }

  // Mã chạy nhập engine từ models. Đường dẫn core cũ phải biến mất khỏi gói nguồn.
  const model = await import('../src/models/harness_engine.mjs');
  assert.equal(typeof model.createHarnessEngine, 'function');
  assert.equal(fileSystem.existsSync(new URL('../src/core/' + 'harness_engine.mjs', import.meta.url)), false);
});

test('R1 · Self-hosting keeps the ACTIVE session bound to Portable A', async (t) => {
  const f = await httpFixture(t, httpSettings);
  const rootB = filePath.join(f.base, 'project-b');
  fileSystem.mkdirSync(rootB);
  const projectA = hashProjectRoot(canon(f.root));
  const projectB = hashProjectRoot(canon(rootB));
  const { personal } = createAuth(filePath.join(f.base, 'auth'), 'personal');
  const profileId = 'self-host-a';
  const registered = await f.route('/api/account-profiles', {
    projectId: projectA, profileId, authDir: personal, provider: 'codex', workspaceType: 'PERSONAL',
  });
  assert.equal(registered.status, 201, JSON.stringify(registered.body));
  const start = await f.route('/api/orchestration/start', { projectId: projectA, profileId, orchestratorGeneration: 0 });
  assert.equal(start.status, 200, JSON.stringify(start.body));
  assert.equal(start.body.supervisorState, 'ACTIVE');

  const opened = await f.route('/api/projects/open', { projectPath: rootB });
  assert.equal(opened.status, 200, JSON.stringify(opened.body));
  assert.equal(opened.body.orchestrationRebound, false);
  assert.equal(opened.body.orchestrationProjectId, projectA);

  const mismatch = await f.route('/api/orchestration/status?projectId=' + projectB);
  assert.equal(mismatch.status, 403);
  assert.equal(mismatch.body.error, 'ERR_PROJECT_MISMATCH');
  const status = await f.route('/api/orchestration/status?projectId=' + projectA);
  assert.equal(status.status, 200, JSON.stringify(status.body));
  assert.equal(status.body.projectId, projectA);
  assert.equal(status.body.supervisorState, 'ACTIVE');
  assert.equal(status.body.activeProfileId, profileId);
  assert.equal(status.body.orchestratorGeneration, start.body.orchestratorGeneration);
  assert.equal((await f.route('/api/model-policy')).body.projectId, projectA);
});

test('R1 F-01 · pins the opened project to its physical directory', async (t) => {
  const f = await httpFixture(t, httpSettings);
  const rootB = filePath.join(f.base, 'physical-b');
  const rootC = filePath.join(f.base, 'unopened-c');
  const alias = filePath.join(f.base, 'project-alias');
  fileSystem.mkdirSync(filePath.join(rootB, 'child'), { recursive: true });
  fileSystem.mkdirSync(rootC);
  fileSystem.writeFileSync(filePath.join(rootB, 'package.json'), '{}');
  fileSystem.writeFileSync(filePath.join(rootC, 'requirements.txt'), '');
  fileSystem.symlinkSync(rootB, alias, windows ? 'junction' : 'dir');
  const physicalB = canon(rootB);
  const projectA = hashProjectRoot(canon(f.root));
  const projectB = hashProjectRoot(physicalB);

  const opened = await f.route('/api/projects/open', { projectPath: alias });
  assert.equal(opened.status, 200, JSON.stringify(opened.body));
  assert.equal(opened.body.orchestrationProjectId, projectB);
  const database = sqliteFixture(f.dataDir);
  try {
    assert.equal(database.prepare('SELECT project_path FROM projects WHERE is_active=1').get().project_path, physicalB);
  } finally {
    database.close();
  }
  assert.equal(opened.body.project.projectPath, physicalB);
  assert.equal((await f.route('/api/startup/doctor')).body.stack, 'Node');

  const { verifyPhysicalProjectRoot } = await import('../src/models/orchestration/orchestration_runtime.mjs');
  assert.equal(verifyPhysicalProjectRoot(physicalB), physicalB);
  assert.equal(verifyPhysicalProjectRoot(alias), null);
  assert.equal(verifyPhysicalProjectRoot(filePath.join(alias, 'child')), null);

  const stream = await fetch(f.url + '/api/events/stream?projectId=' + projectB, {
    headers: { Authorization: 'Bearer ' + f.token }, signal: AbortSignal.timeout(5000),
  });
  assert.equal(stream.status, 200);
  const reader = stream.body.getReader();
  t.after(() => reader.cancel().catch(() => {}));
  assert.match(Buffer.from((await reader.read()).value).toString('utf8'), /event: cursor/);

  // Hàng cũ lưu alias của B không đủ điều kiện làm gốc Doctor. Hàng vật lý của B vẫn phục vụ phiên hiện tại.
  const legacyDatabase = sqliteFixture(f.dataDir);
  try {
    legacyDatabase.prepare('UPDATE projects SET is_active=0').run();
    legacyDatabase.prepare(`
      INSERT INTO projects (project_path, project_name, has_agents_md, has_claude_md, rules_json, skills_json, is_active, auto_loaded_at)
      VALUES (?, 'legacy-alias', 0, 0, '[]', '[]', 1, ?)
    `).run(alias, new Date().toISOString());
  } finally {
    legacyDatabase.close();
  }
  assert.equal((await f.route('/api/startup/doctor')).body.stack, 'UNKNOWN');
  const denied = await f.route('/api/orchestration/status?projectId=' + hashProjectRoot(canon(rootC)));
  assert.equal(denied.status, 403);
  assert.equal(denied.body.error, 'ERR_PROJECT_MISMATCH');
  assert.equal((await f.route('/api/model-policy')).body.projectId, projectB);

  const { personal } = createAuth(filePath.join(f.base, 'auth'), 'personal');
  const registered = await f.route('/api/account-profiles', {
    projectId: projectB, profileId: 'physical-b', authDir: personal, provider: 'codex', workspaceType: 'PERSONAL',
  });
  assert.equal(registered.status, 201, JSON.stringify(registered.body));
  const decoder = new TextDecoder();
  let text = '';
  while (!text.includes('event: profile-registered')) {
    const next = await reader.read();
    assert.equal(next.done, false);
    text += decoder.decode(next.value, { stream: true });
  }
  await reader.cancel();

  for (const projectId of [projectA, projectB]) {
    const status = await f.route('/api/orchestration/status?projectId=' + projectId);
    assert.equal(status.status, 200, JSON.stringify(status.body));
    assert.equal(status.body.projectId, projectId);
  }
});


// Kiểm lịch sử hai dự án bằng cùng Bearer khi Owner đang bind dự án B; đọc A không được đổi binding.
test('M4.1 Chat history · legacy IDs, v25 seed dedupe, task binding and Owner-only access', async (t) => {
  const fixture = await httpFixture(t, ({ base }) => httpSettings({ base }));
  const projectBPath = filePath.join(fixture.base, 'project-b');
  fileSystem.mkdirSync(projectBPath);
  const projectAId = hashProjectRoot(canon(fixture.root));
  const projectBId = hashProjectRoot(canon(projectBPath));
  assert.notEqual(projectAId, projectBId);

  const openedProjectA = await fixture.route('/api/projects/open', { projectPath: fixture.root });
  assert.equal(openedProjectA.status, 200, JSON.stringify(openedProjectA.body));
  const taskAResult = await fixture.route('/api/tasks', { projectPath: fixture.root, clientRequestId: 'm4-chat-project-a',
    title: 'Chat A', prompt: 'Legacy seed A', taskType: 'UI_ONLY' });
  assert.equal(taskAResult.status, 201, JSON.stringify(taskAResult.body));
  const taskAId = taskAResult.body.task.taskId;

  const openedProjectB = await fixture.route('/api/projects/open', { projectPath: projectBPath });
  assert.equal(openedProjectB.status, 200, JSON.stringify(openedProjectB.body));
  const taskBResult = await fixture.route('/api/tasks', { projectPath: projectBPath, clientRequestId: 'm4-chat-project-b',
    title: 'Chat B', prompt: 'Live seed B', taskType: 'UI_ONLY' });
  assert.equal(taskBResult.status, 201, JSON.stringify(taskBResult.body));
  const taskBId = taskBResult.body.task.taskId;

  const database = sqliteFixture(fixture.dataDir);
  try {
    const insertLegacyMessage = database.prepare(`
      INSERT INTO messages (msg_id, task_id, lane_id, reply_to, msg_type, from_actor, to_actor,
        candidate_revision, body, data_payload_json, created_at)
      VALUES (?, ?, NULL, NULL, ?, ?, ?, NULL, ?, NULL, ?)
    `);
    insertLegacyMessage.run('legacy-turn-a', taskAId, 'UI_CHAT_TURN', 'owner', 'assistant', 'Legacy turn A', '2026-11-29T00:00:01.000Z');
    insertLegacyMessage.run('legacy-reply-a', taskAId, 'UI_CHAT_REPLY', 'assistant', 'owner', 'Legacy reply A', '2026-11-29T00:00:02.000Z');
    database.prepare(`
      INSERT INTO chat_messages (message_id, project_id, task_id, session_id, run_id, sequence_number, role, body_text, created_at)
      VALUES (?, ?, ?, ?, NULL, 0, 'USER', ?, ?)
    `).run('live-seed-b', projectBId, taskBId, taskBId, 'Live seed B', '2026-11-29T00:00:03.000Z');

    const bindingBefore = database.prepare('SELECT orchestrator_project_id FROM sessions WHERE token=?').get(fixture.token);
    const historyA = await fixture.route(`/api/chat/history?projectId=${projectAId}&taskId=${taskAId}`);
    assert.equal(historyA.status, 200, JSON.stringify(historyA.body));
    assert.deepEqual(historyA.body.messages.map((message) => message.messageId), [
      `legacy-task-prompt:${taskAId}`, 'legacy:legacy-turn-a', 'legacy:legacy-reply-a',
    ]);
    assert.deepEqual(historyA.body.messages.map((message) => message.text), ['Legacy seed A', 'Legacy turn A', 'Legacy reply A']);
    const repeatedHistory = await fixture.route(`/api/chat/history?projectId=${projectAId}&taskId=${taskAId}`);
    assert.deepEqual(repeatedHistory.body.messages.map((message) => message.messageId), historyA.body.messages.map((message) => message.messageId));

    const historyB = await fixture.route(`/api/chat/history?projectId=${projectBId}&taskId=${taskBId}`);
    assert.equal(historyB.status, 200, JSON.stringify(historyB.body));
    assert.deepEqual(historyB.body.messages.map((message) => message.messageId), ['live-seed-b']);
    assert.equal(historyB.body.messages.some((message) => message.text === 'Live seed B' && message.source === 'LEGACY_TASK_PROMPT'), false);

    const crossProject = await fixture.route(`/api/chat/history?projectId=${projectAId}&taskId=${taskBId}`);
    assert.equal(crossProject.status, 403);
    assert.equal(crossProject.body.error, 'ERR_PROJECT_MISMATCH');
    const unauthorized = await fixture.route(`/api/chat/history?projectId=${projectAId}&taskId=${taskAId}`, undefined,
      { Authorization: 'Bearer invalid-token' });
    assert.equal(unauthorized.status, 401);
    assert.deepEqual(database.prepare('SELECT orchestrator_project_id FROM sessions WHERE token=?').get(fixture.token), bindingBefore);

    const eventResponse = await fetch(`${fixture.url}/api/chat/events?projectId=${projectAId}&taskId=${taskAId}`, {
      headers: { Authorization: 'Bearer ' + fixture.token, Accept: 'text/event-stream' }, signal: AbortSignal.timeout(5000),
    });
    assert.equal(eventResponse.status, 200);
    const eventReader = eventResponse.body.getReader();
    t.after(() => eventReader.cancel().catch(() => {}));
    const firstFrame = await eventReader.read();
    assert.equal(firstFrame.done, false);
    assert.match(Buffer.from(firstFrame.value).toString('utf8'), /event: cursor/);

    assert.equal(database.prepare('PRAGMA user_version').get().user_version, 30);
    assert.ok(database.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_chat_runs_one_active_per_session'").get());
  } finally {
    database.close();
  }
});

// Kiểm replay và sự kiện mới chỉ tới subscriber khớp project/task.
test('M4.1 Chat event stream · replay and live frames stay inside one task', (t) => {
  const eventStream = createEventStream({ heartbeatMs: 60_000 });
  t.after(() => eventStream.close());
  const resumeCursor = eventStream.cursor();
  eventStream.publish({ projectId: 'project-a', type: 'chat-message', data: { taskId: 'task-b', messageId: 'message-b' } });
  eventStream.publish({ projectId: 'project-b', type: 'chat-message', data: { taskId: 'task-a', messageId: 'message-other-project' } });
  eventStream.publish({ projectId: 'project-a', type: 'chat-message', data: { taskId: 'task-a', messageId: 'message-a-replay' } });

  const response = new EventEmitter();
  Object.assign(response, {
    chunkedEncoding: false, writableLength: 0, writableEnded: false, destroyed: false, frames: [],
    writeHead(status, headers) { this.statusCode = status; this.headers = headers; },
    write(frame) { this.frames.push(Buffer.from(frame)); return true; },
    flushHeaders() {},
    end() { this.writableEnded = true; },
    destroy() { this.destroyed = true; },
  });
  const detach = eventStream.attach({ response, sessionId: 'owner-session', projectId: 'project-a', taskId: 'task-a', lastEventId: resumeCursor });
  eventStream.publish({ projectId: 'project-a', type: 'chat-message', data: { taskId: 'task-b', messageId: 'message-b-live' } });
  eventStream.publish({ projectId: 'project-a', type: 'chat-message', data: { taskId: 'task-a', messageId: 'message-a-live' } });
  const deliveredFrames = Buffer.concat(response.frames).toString('utf8');
  assert.match(deliveredFrames, /message-a-replay/);
  assert.match(deliveredFrames, /message-a-live/);
  assert.doesNotMatch(deliveredFrames, /message-b|message-other-project/);
  detach();
});

test('M4.1 R-04 · Win32 retire and no-replace publish preserve staged files', {
  skip: !windows && 'Windows helper fixture',
}, async (t) => {
  const root = fixtureRoot(t);
  const packageDirectory = filePath.join(root, 'portable');
  packageWindowsPortable({
    outDir: packageDirectory,
    releaseStage: 'CANDIDATE_PRE_CTO',
    candidateRevision: 'guard-fixture',
  });
  const packagedAdapterPath = filePath.join(
    packageDirectory,
    'src',
    'core',
    'safe_file_system_operation.mjs',
  );
  const packagedAdapterUrl = pathToFileURL(packagedAdapterPath).href + '?fixture=' + randomUUID();
  const { runGuardedFileMutation: runPackagedGuardedFileMutation } = await import(packagedAdapterUrl);

  /** Chụp dev/ino và hash mà helper phải khớp lại trên handle trước khi đổi tên. */
  function captureExpectedFileState(targetPath) {
    const fileInformation = fileSystem.lstatSync(targetPath, { bigint: true });
    assert.equal(fileInformation.isFile(), true);
    assert.equal(fileInformation.isSymbolicLink(), false);
    return {
      dev: String(fileInformation.dev),
      ino: String(fileInformation.ino),
      sha256: sha256(fileSystem.readFileSync(targetPath)),
    };
  }

  /** Gọi adapter đã đóng trong gói để mọi ca đi qua cùng protocol với Portable. */
  function mutate(operation, sourcePath, destinationPath, expectedFile) {
    return runPackagedGuardedFileMutation({ operation, sourcePath, destinationPath, expectedFile });
  }

  const overwriteTarget = filePath.join(root, 'overwrite.txt');
  const overwriteStaging = filePath.join(root, 'overwrite.preimage');
  const overwriteCandidate = filePath.join(root, 'overwrite.candidate');
  fileSystem.writeFileSync(overwriteTarget, 'owner baseline');
  fileSystem.writeFileSync(overwriteCandidate, 'approved replacement');
  const overwriteBefore = captureExpectedFileState(overwriteTarget);
  const overwriteRetired = mutate('retire', overwriteTarget, overwriteStaging, overwriteBefore);
  assert.equal(overwriteRetired.status, 'applied', JSON.stringify(overwriteRetired));
  assert.equal(overwriteRetired.phase, 'retired');
  assert.equal(overwriteRetired.recoveryPath, overwriteStaging);
  assert.equal(fileSystem.existsSync(overwriteTarget), false);
  assert.equal(fileSystem.readFileSync(overwriteStaging, 'utf8'), 'owner baseline');
  const overwritePublished = mutate(
    'publish',
    overwriteCandidate,
    overwriteTarget,
    captureExpectedFileState(overwriteCandidate),
  );
  assert.equal(overwritePublished.status, 'applied', JSON.stringify(overwritePublished));
  assert.equal(fileSystem.readFileSync(overwriteTarget, 'utf8'), 'approved replacement');

  const deleteTarget = filePath.join(root, 'delete.txt');
  const deleteStaging = filePath.join(root, 'delete.preimage');
  fileSystem.writeFileSync(deleteTarget, 'delete preimage');
  const deleted = mutate('retire', deleteTarget, deleteStaging, captureExpectedFileState(deleteTarget));
  assert.equal(deleted.status, 'applied', JSON.stringify(deleted));
  assert.equal(fileSystem.existsSync(deleteTarget), false);
  assert.equal(fileSystem.readFileSync(deleteStaging, 'utf8'), 'delete preimage');

  const createTarget = filePath.join(root, 'created.txt');
  const createCandidate = filePath.join(root, 'created.candidate');
  fileSystem.writeFileSync(createCandidate, 'created bytes');
  const created = mutate('publish', createCandidate, createTarget, captureExpectedFileState(createCandidate));
  assert.equal(created.status, 'applied', JSON.stringify(created));
  assert.equal(fileSystem.readFileSync(createTarget, 'utf8'), 'created bytes');
  assert.equal(fileSystem.existsSync(createCandidate), false);

  const caseSource = filePath.join(root, 'CaseOnly.txt');
  const caseDestination = filePath.join(root, 'caseonly.txt');
  const caseStaging = filePath.join(root, 'CaseOnly.recovery');
  fileSystem.writeFileSync(caseSource, 'case rename bytes');
  const caseBefore = captureExpectedFileState(caseSource);
  const caseRetired = mutate('retire', caseSource, caseStaging, caseBefore);
  assert.equal(caseRetired.status, 'applied', JSON.stringify(caseRetired));
  const casePublished = mutate('publish', caseStaging, caseDestination, caseBefore);
  assert.equal(casePublished.status, 'applied', JSON.stringify(casePublished));
  assert.equal(fileSystem.readFileSync(caseDestination, 'utf8'), 'case rename bytes');
  assert.equal(fileSystem.readdirSync(root).includes('caseonly.txt'), true);

  const racingTarget = filePath.join(root, 'racing.txt');
  const racingStaging = filePath.join(root, 'racing.preimage');
  const racingCandidate = filePath.join(root, 'racing.candidate');
  fileSystem.writeFileSync(racingTarget, 'preimage for recovery');
  fileSystem.writeFileSync(racingCandidate, 'new approved bytes');
  const racingBefore = captureExpectedFileState(racingTarget);
  const racingRetired = mutate('retire', racingTarget, racingStaging, racingBefore);
  assert.equal(racingRetired.status, 'applied', JSON.stringify(racingRetired));
  fileSystem.writeFileSync(racingTarget, 'concurrent owner publish');
  const rejectedPublish = mutate(
    'publish',
    racingCandidate,
    racingTarget,
    captureExpectedFileState(racingCandidate),
  );
  assert.equal(rejectedPublish.status, 'conflict', JSON.stringify(rejectedPublish));
  assert.equal(rejectedPublish.nativeErrorDomain, 'WIN32');
  assert.ok(rejectedPublish.nativeErrorCode > 0);
  assert.equal(rejectedPublish.sourceRetained, true);
  assert.equal(rejectedPublish.recoveryPath, racingCandidate);
  assert.deepEqual(rejectedPublish.sourceIdentity, {
    dev: String(fileSystem.statSync(racingCandidate, { bigint: true }).dev),
    ino: String(fileSystem.statSync(racingCandidate, { bigint: true }).ino),
  });
  assert.equal(fileSystem.readFileSync(racingTarget, 'utf8'), 'concurrent owner publish');
  assert.equal(fileSystem.readFileSync(racingStaging, 'utf8'), 'preimage for recovery');
  assert.equal(fileSystem.existsSync(racingCandidate), true);

  const ownerEditedTarget = filePath.join(root, 'owner-edited.txt');
  const ownerEditedStaging = filePath.join(root, 'owner-edited.preimage');
  fileSystem.writeFileSync(ownerEditedTarget, 'planned bytes');
  const plannedState = captureExpectedFileState(ownerEditedTarget);
  fileSystem.writeFileSync(ownerEditedTarget, 'owner edit after planning');
  const ownerEditConflict = mutate('retire', ownerEditedTarget, ownerEditedStaging, plannedState);
  assert.equal(ownerEditConflict.status, 'conflict', JSON.stringify(ownerEditConflict));
  assert.ok(ownerEditConflict.nativeErrorCode > 0);
  assert.equal(fileSystem.readFileSync(ownerEditedTarget, 'utf8'), 'owner edit after planning');
  assert.equal(fileSystem.existsSync(ownerEditedStaging), false);
});

test('M4.1 R-04 · guarded integration journals write, delete, create and case rename stages', {
  skip: !windows && 'Windows helper fixture',
}, async (t) => {
  const root = fixtureRoot(t);
  const packageDirectory = filePath.join(root, 'portable');
  packageWindowsPortable({ outDir: packageDirectory, candidateRevision: 'guarded-wal-fixture' });
  const packagedSynchronizationPath = filePath.join(
    packageDirectory,
    'src',
    'core',
    'three_way_synchronization.mjs',
  );
  const packagedSynchronizationUrl = pathToFileURL(packagedSynchronizationPath).href + '?fixture=' + randomUUID();
  const { computeThreeWayPlan: computePackagedPlan, executeThreeWayIntegration: executePackagedIntegration } =
    await import(packagedSynchronizationUrl);
  const packagedRollbackPath = filePath.join(packageDirectory, 'src', 'core', 'rollback_journal.mjs');
  const packagedRollbackUrl = pathToFileURL(packagedRollbackPath).href + '?fixture=' + randomUUID();
  const { rollbackIntegrationRun: rollbackPackagedIntegrationRun } = await import(packagedRollbackUrl);

  const mainDir = filePath.join(root, 'project');
  const dataDir = filePath.join(root, 'harness-data');
  fileSystem.mkdirSync(mainDir);
  fileSystem.writeFileSync(filePath.join(mainDir, 'modified.txt'), 'before update');
  fileSystem.writeFileSync(filePath.join(mainDir, 'deleted.txt'), 'before delete');
  fileSystem.writeFileSync(filePath.join(mainDir, 'CaseOnly.txt'), 'before case rename');
  const workspace = createIsolatedLaneWorkspace({ dataDir, projectRoot: mainDir, laneId: 'guarded-wal' });
  fileSystem.writeFileSync(filePath.join(workspace.laneDir, 'modified.txt'), 'approved update');
  fileSystem.unlinkSync(filePath.join(workspace.laneDir, 'deleted.txt'));
  fileSystem.unlinkSync(filePath.join(workspace.laneDir, 'CaseOnly.txt'));
  fileSystem.writeFileSync(filePath.join(workspace.laneDir, 'caseonly.txt'), 'approved case rename');
  fileSystem.writeFileSync(filePath.join(workspace.laneDir, 'created.txt'), 'approved create');

  const integrationOptions = {
    ...workspace,
    mainDir,
    dataDir,
    runId: 'guarded-wal-run',
  };
  const plan = computePackagedPlan(integrationOptions);
  const result = executePackagedIntegration({
    ...integrationOptions,
    plan,
    guardedFileMutation: true,
  });
  assert.equal(result.status, 'COMPLETED');
  assert.equal(result.results.filter(({ status }) => status === 'APPLIED').length, 4);
  assert.equal(fileSystem.readFileSync(filePath.join(mainDir, 'modified.txt'), 'utf8'), 'approved update');
  assert.equal(fileSystem.readFileSync(filePath.join(mainDir, 'created.txt'), 'utf8'), 'approved create');
  assert.equal(fileSystem.existsSync(filePath.join(mainDir, 'deleted.txt')), false);
  const appliedNames = fileSystem.readdirSync(mainDir);
  assert.equal(appliedNames.includes('CaseOnly.txt'), false);
  assert.equal(appliedNames.includes('caseonly.txt'), true);
  assert.equal(fileSystem.readFileSync(filePath.join(mainDir, 'caseonly.txt'), 'utf8'), 'approved case rename');

  const journalRecords = fileSystem.readFileSync(result.journalPath, 'utf8')
    .trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(journalRecords[1].fileMutationProtocol, 'm4-file-v1');
  assert.equal(journalRecords.filter(({ type }) => type === 'GUARDED_STAGE_READY').length, 3);
  assert.equal(journalRecords.filter(({ type, operation }) =>
    type === 'GUARDED_MUTATION_COMPLETED' && operation === 'retire').length, 3);
  assert.equal(journalRecords.filter(({ type, operation }) =>
    type === 'GUARDED_MUTATION_COMPLETED' && operation === 'publish').length, 3);
  assert.deepEqual(fileSystem.readdirSync(mainDir).filter((name) =>
    name.startsWith('.ah_tmp__') || name.includes('.__ah_case_tmp__')), []);

  const rollbackResult = rollbackPackagedIntegrationRun({
    ...integrationOptions,
    guardedFileMutation: true,
  });
  assert.equal(rollbackResult.status, 'COMPLETED');
  assert.equal(rollbackResult.results.filter(({ status }) => status === 'ROLLED_BACK').length, 4);
  assert.equal(fileSystem.readFileSync(filePath.join(mainDir, 'modified.txt'), 'utf8'), 'before update');
  assert.equal(fileSystem.existsSync(filePath.join(mainDir, 'created.txt')), false);
  assert.equal(fileSystem.readFileSync(filePath.join(mainDir, 'deleted.txt'), 'utf8'), 'before delete');
  assert.equal(fileSystem.readFileSync(filePath.join(mainDir, 'CaseOnly.txt'), 'utf8'), 'before case rename');
  const rolledBackNames = fileSystem.readdirSync(mainDir);
  assert.equal(rolledBackNames.includes('CaseOnly.txt'), true);
  assert.equal(rolledBackNames.includes('caseonly.txt'), false);

  const repeatedRollbackResult = rollbackPackagedIntegrationRun({
    ...integrationOptions,
    guardedFileMutation: true,
  });
  assert.equal(repeatedRollbackResult.status, 'COMPLETED');
  assert.equal(repeatedRollbackResult.results.filter(({ status }) => status === 'ALREADY_ROLLED_BACK').length, 4);
});

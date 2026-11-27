import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import childProcess from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { PassThrough, Writable } from 'node:stream';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { createHarnessServer } from '../src/server.mjs';
import { openHarnessDb } from '../src/db/harness_db.mjs';
import { sha256, windows } from '../src/core/fs_safe.mjs';
import { loadModelPolicy, resolveDispatchFastMode, validateSlotWithPolicy } from '../src/core/model_policy.mjs';
import { openProfileBroker, inspectProcessIdentity } from '../src/core/profile_broker.mjs';
import { probeAgyUsageLive, probeCodexUsageLive } from '../src/core/usage_probes.mjs';
import { createEventStream } from '../src/core/event_stream.mjs';
import { openStorageJanitor } from '../src/core/storage_janitor.mjs';
import { computeMerkleRevision, createIntegrationReceiptBridge, readPhysicalManifest } from '../src/core/integration_receipt_bridge.mjs';
import { createHarnessSupervisor } from '../src/core/harness_supervisor.mjs';
import { openWorkerSupervisor } from '../src/core/worker_supervisor.mjs';
import { runStartupDoctor } from '../src/core/startup_doctor.mjs';
import { computeThreeWayPlan, executeThreeWayIntegration } from '../src/core/three_way_sync.mjs';
import { assertNoPendingIntegration, rollbackIntegrationRun } from '../src/core/rollback_journal.mjs';
import { createIsolatedLaneWorkspace, hashProjectRoot } from '../src/core/workspace_isolation_a31.mjs';

const repoPolicy = (() => {
  let directory = path.dirname(fileURLToPath(import.meta.url));
  while (true) {
    const file = path.join(directory, '.agents', 'config', 'model-policy.json');
    if (fs.existsSync(file)) return file;
    const parent = path.dirname(directory);
    if (parent === directory) return null;
    directory = parent;
  }
})();
const alwaysAlive = () => ({ status: 'ALIVE', startTimeMs: 1230 });
const day = 86400000;
const canon = fs.realpathSync.native;

function fixtureRoot(t, { cleanup = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ah-m32-tiếng-Việt-'));
  if (cleanup) t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  return root;
}

async function httpFixture(t, options = {}) {
  const base = fixtureRoot(t, { cleanup: false });
  const root = path.join(base, 'project');
  const dataDir = path.join(base, 'data');
  fs.mkdirSync(root);
  const password = ['fixture', 'm32', 'owner'].join('-');
  const config = typeof options === 'function' ? options({ base, root, dataDir }) : options;
  const app = createHarnessServer({
    repoRoot: root, dataDir, expectedPassword: password, ...config,
  });
  t.after(async () => {
    await app.close();
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 5 });
  });
  const ready = once(app.server, 'listening');
  app.server.listen(0, '127.0.0.1');
  await ready;
  const url = 'http://127.0.0.1:' + app.server.address().port;
  const login = async () => (await (await fetch(url + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'owner', password }),
  })).json()).token;
  const token = await login();
  assert.ok(token);
  return { root, base, dataDir, app, token, login, url, async route(endpoint, body, headers = {}) {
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
  fs.writeFileSync(path.join(root, 'package.json'), '{}');
  const result = await route('/api/startup/doctor');
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(result.body.stack, 'Node');
  assert.deepEqual(result.body.tools.map(({ name }) => name), ['node', 'agy', 'codex', 'claude', 'git', 'cm']);
});

function interruptedRollback(t) {
  const root = fixtureRoot(t);
  const mainDir = path.join(root, 'main');
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(mainDir);
  const rel = 'file.txt';
  const file = path.join(mainDir, rel);
  const original = Buffer.from('before bytes');
  const prefix = original.subarray(0, 4);
  fs.writeFileSync(file, original);
  const workspace = createIsolatedLaneWorkspace({ dataDir, projectRoot: mainDir, laneId: 'test' });
  fs.writeFileSync(path.join(workspace.laneDir, rel), 'after bytes');
  const options = { ...workspace, mainDir, dataDir, runId: 'recover' };
  options.plan = computeThreeWayPlan(options);
  const { journalPath } = executeThreeWayIntegration(options);
  const records = () => fs.readFileSync(journalPath, 'utf8').trim().split('\n').map(JSON.parse);
  const open = fs.openSync;
  const write = fs.writeSync;
  const unlink = fs.unlinkSync;
  let tempPath;
  let tempFd;
  t.mock.method(fs, 'openSync', (target, flags, mode) => {
    const fd = open(target, flags, mode);
    if (flags === 'wx' && path.dirname(target) === mainDir && path.basename(target).startsWith('.ah_tmp__')) {
      tempPath = target;
      tempFd = fd;
    }
    return fd;
  });
  t.mock.method(fs, 'writeSync', (fd, ...args) => {
    if (fd === tempFd) {
      write(fd, prefix);
      throw Object.assign(new Error('interrupted preimage write'), { code: 'EIO' });
    }
    return write(fd, ...args);
  });
  t.mock.method(fs, 'unlinkSync', (target) => {
    if (target === tempPath) throw Object.assign(new Error('interrupted cleanup'), { code: 'EIO' });
    return unlink(target);
  });
  try {
    assert.throws(() => rollbackIntegrationRun(options), { code: 'ERR_ROLLBACK_INTERRUPTED' });
  } finally {
    t.mock.restoreAll();
  }
  assert.deepEqual(fs.readFileSync(tempPath), prefix);
  return { root, file, tempPath, prefix, options, journalPath, records };
}

test('G4 RK-030 · preserves a same-name same-prefix temp with a foreign inode', (t) => {
  const { root, file, tempPath, prefix, options, records } = interruptedRollback(t);
  fs.renameSync(tempPath, path.join(root, 'original-inode'));
  fs.writeFileSync(tempPath, prefix, { flag: 'wx' });
  assert.throws(() => rollbackIntegrationRun(options), (error) =>
    error.code === 'ERR_ROLLBACK_INTERRUPTED' && error.cause?.code === 'ERR_FS_UNSAFE_PATH');
  assert.deepEqual(fs.readFileSync(tempPath), prefix);
  assert.equal(fs.readFileSync(file, 'utf8'), 'after bytes');
  assert.notEqual(records().at(-1).type, 'RUN_ROLLED_BACK');
  assert.throws(() => assertNoPendingIntegration({ ...options, runId: 'other' }),
    { code: 'ERR_INTEGRATION_INTERRUPTED' });
});

function createAuth(base, ...names) {
  return Object.fromEntries(names.map((name) => {
    const dir = path.join(base, name);
    fs.mkdirSync(dir, { recursive: true });
    return [name, canon(dir)];
  }));
}

function installSpawnFixture(t, implementation) {
  const native = childProcess.spawn;
  t.mock.method(childProcess, 'spawn', (exe, args, options) => implementation(exe, args, options, native));
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
}

function cliFixture(file) {
  fs.writeFileSync(file, [
    'import fs from "node:fs";',
    'import { spawn } from "node:child_process";',
    'import readline from "node:readline";',
    'const [mode, behavior, log, ...args] = process.argv.slice(2);',
    'const reset = "2027-12-30T17:00:00Z";',
    'fs.appendFileSync(log, JSON.stringify({ cwd: process.cwd(), args, codexHome: process.env.CODEX_HOME,',
    '  claudeDir: process.env.CLAUDE_CONFIG_DIR, canary: process.env.HARNESS_M32_CANARY }) + "\\n");',
    'if (behavior === "timeout") setInterval(() => {}, 1000);',
    'else if (behavior === "tree") {',
    '  const grandchild = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", windowsHide: true });',
    '  fs.appendFileSync(log, JSON.stringify({ grandchild: grandchild.pid }) + "\\n");',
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
  const file = path.join(root, 'CLI fixture.mjs');
  const log = path.join(root, 'probe-observations.jsonl');
  const policy = loadModelPolicy({ policyPath: repoPolicy });
  cliFixture(file);
  let current = Date.parse('2026-12-30T00:00:00Z');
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
  const observations = fs.readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(observations.length, 3);
  assert.deepEqual(observations.filter((entry) => entry.args[0] === '--app-data-dir').map((entry) => entry.args),
    Array(2).fill(['--app-data-dir', dirs['agy tiếng Việt'], '--print', '/usage', '--output-format', 'json']));
  const codex = observations.find((entry) => entry.args[0] === 'app-server');
  assert.equal(canon(codex.cwd), dirs['codex tiếng Việt']);
  assert.equal(codex.codexHome, dirs['codex tiếng Việt']);
  assert.equal(codex.claudeDir, undefined);
  assert.equal(observations.find((entry) => entry.args[0] === '--app-data-dir').codexHome, undefined);
});

test('Ca 17 · malformed, timeout, exit and combined output cap return UNKNOWN', async (t) => {
  const root = fixtureRoot(t);
  const file = path.join(root, 'CLI fixture.mjs');
  cliFixture(file);
  const policy = loadModelPolicy({ policyPath: repoPolicy });
  for (const [input, reason] of [['invalid', 'INVALID_RESPONSE'], ['timeout', 'TIMEOUT'], ['nonzero', 'EXIT_NONZERO'], ['cap', 'OUTPUT_LIMIT']]) {
    const dir = createAuth(root, input)[input];
    const usage = await probeAgyUsageLive({ authDir: dir, policy, executable: process.execPath,
      executableArgs: [file, 'agy', input, path.join(root, 'trace.jsonl')], timeoutMs: input === 'timeout' ? 250 : 4000 });
    assert.equal(usage.probeStatus, 'UNKNOWN');
    assert.equal(usage.reason, reason);
    assert.deepEqual(usage.windows, { '5h': null, '7d': null });
  }
});

test('Ca 17 · timeout cleans the real Windows child tree', async (t) => {
  if (!windows) { t.skip('Windows process-tree fixture'); return; }
  const root = fixtureRoot(t);
  const file = path.join(root, 'CLI fixture.mjs');
  const log = path.join(root, 'process-log.jsonl');
  const { auth } = createAuth(root, 'auth');
  const policy = loadModelPolicy({ policyPath: repoPolicy });
  cliFixture(file);
  let uncertain = false;
  let probePid;
  const result = await probeAgyUsageLive({ authDir: auth, policy, executable: process.execPath, timeoutMs: 1500,
    executableArgs: [file, 'agy', 'tree', log], onSpawn: (pid) => { probePid = pid; },
    onUncertainCleanup: () => { uncertain = true; } });
  assert.equal(result.reason, 'TIMEOUT');
  const { grandchild } = fs.readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse).at(-1);
  t.diagnostic(JSON.stringify({ probePid, grandchild }));
  assert.equal(uncertain, false);
  assert.equal(inspectProcessIdentity(probePid).status, 'DEAD');
  assert.equal(inspectProcessIdentity(grandchild).status, 'DEAD');
});

test('Ca 19 · policy presets, hard pins, Argon fallback, Fast cutoff and Custom template', (t) => {
  const policy = loadModelPolicy({ policyPath: repoPolicy });
  const presets = ['do-an-3-default', 'claude-codex-hybrid', 'all-codex', 'all-claude'];
  assert.deepEqual(Object.keys(policy.presets), presets);
  const cutoff = Date.parse('2026-12-31T17:00:00Z');
  const beforeSunset = Date.parse('2026-11-29T14:00:00Z');
  const check = (slot, options = {}) => validateSlotWithPolicy({ policy, slot, nowUtcMs: beforeSunset, ...options });
  for (const presetId of presets) {
    for (const [role, tuple] of Object.entries(policy.presets[presetId].roles)) {
      const result = check({ role, ...tuple }, { presetId });
      assert.deepEqual(result, { role, provider: tuple.provider, model: tuple.model, effort: tuple.effort, workerCount: 1 });
    }
  }
  const codex = { provider: 'codex', model: 'gpt-6.2-sol', effort: 'high' };
  const argon = { role: 'PLANNER', provider: 'antigravity', model: 'gemini-4-argon', effort: 'medium' };
  assert.throws(() => check({ role: 'ORCHESTRATOR', provider: 'antigravity', model: 'gemini-4-carbon', effort: 'high' }),
    { code: 'ERR_POLICY_OWNER_LOCKED' });
  assert.throws(() => check({ role: 'LEAD', ...codex, effort: 'xhigh', workerCount: 2 }),
    { code: 'ERR_FANOUT_REQUIRES_SOL_HIGH' });
  assert.throws(() => check({ role: 'EXECUTOR', ...codex, effort: 'medium' }), { code: 'ERR_POLICY_HARD_PIN' });
  assert.throws(() => check({ role: 'RESEARCHER', ...codex }), { code: 'ERR_POLICY_ROLE_FORBIDDEN' });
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
  const malformed = path.join(root, 'policy.json');
  fs.writeFileSync(malformed, JSON.stringify({ ...policy, defaultPreset: 'missing' }));
  assert.throws(() => loadModelPolicy({ policyPath: malformed }), { code: 'ERR_MODEL_POLICY_INVALID' });
});

test('Ca 19 · two broker connections fence junction aliases, PID reuse and uncertain/live children', (t) => {
  const root = fixtureRoot(t);
  const { auth, outside } = createAuth(root, 'auth', 'outside');
  const { business } = createAuth(auth, 'business');
  const alias = path.join(auth, 'alias');
  fs.symlinkSync(business, alias, windows ? 'junction' : 'dir');
  fs.symlinkSync(outside, path.join(auth, 'escape'), windows ? 'junction' : 'dir');
  let nowMs = Date.parse('2026-11-27T12:00:00Z');
  const processes = new Map([[12, 1200], [13, 1300], [14, 1400]]);
  const inspectProcess = (pid) => processes.has(pid)
    ? processes.get(pid) === null ? { status: 'UNKNOWN' } : { status: 'ALIVE', startTimeMs: processes.get(pid) }
    : { status: 'DEAD' };
  const options = { brokerDir: path.join(root, 'broker'), authRoots: [auth], now: () => nowMs, inspectProcess };
  const a = openProfileBroker(options);
  const b = openProfileBroker(options);
  try {
    const p1 = { projectId: 'proj-one', ownerPid: 12, ownerProcessStartMs: 1200, claimId: 'a', authDir: business };
    const p2 = { projectId: 'proj-two', ownerPid: 13, ownerProcessStartMs: 1300, claimId: 'b', authDir: alias };
    const lease = a.acquireLease(p1);
    assert.equal(a.describeAuthDir(alias).physicalDirKey, lease.physicalDirKey);
    if (windows) assert.equal(a.describeAuthDir(business.toUpperCase()).physicalDirKey, lease.physicalDirKey);
    assert.throws(() => a.describeAuthDir(path.join(auth, 'escape')), { code: 'ERR_AUTH_DIR_NOT_ALLOWED' });
    assert.throws(() => a.describeAuthDir(path.parse(auth).root), { code: 'ERR_AUTH_DIR_NOT_ALLOWED' });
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

test('Ca 19 · populated v23 migrates to v24 twice and refuses a newer schema unchanged', (t) => {
  const dataDir = fixtureRoot(t);
  const first = openHarnessDb({ dataDir });
  first.db.prepare("INSERT INTO sessions(token,username,role,active_workspace,created_at) VALUES (?, 'owner','OWNER','BUSINESS',?)")
    .run(randomUUID(), '2026-01-01T00:00:00.000Z');
  const tables = ['janitor_archives', 'steering_events', 'worker_runs', 'orchestrator_checkpoints', 'usage_probe_snapshots', 'account_profiles'];
  first.db.exec('DROP INDEX m32_session_id');
  for (const table of tables) first.db.exec('DROP TABLE ' + table);
  for (const col of ['dispatched_generation','merkle_revision','physical_receipt_path','physical_receipt_sha256']) {
    first.db.exec('ALTER TABLE lanes DROP COLUMN ' + col);
  }
  for (const col of ['session_id','orchestrator_generation','supervisor_state','active_profile_id',
    'hibernate_until_utc','subagent_spawn_locked','orchestrator_project_id']) first.db.exec('ALTER TABLE sessions DROP COLUMN ' + col);
  first.db.exec('PRAGMA user_version=23');
  first.close();
  for (let i = 0; i < 2; i++) {
    const db24 = openHarnessDb({ dataDir });
    assert.equal(db24.db.prepare('PRAGMA user_version').get().user_version, 24);
    assert.equal(db24.db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
    assert.equal(db24.db.prepare('SELECT supervisor_state FROM sessions').get().supervisor_state, 'IDLE');
    if (i === 1) db24.db.exec('PRAGMA user_version=25');
    db24.close();
  }
  const file = path.join(dataDir, 'harness_state.db');
  const before = sha256(fs.readFileSync(file));
  assert.throws(() => openHarnessDb({ dataDir }), { code: 'ERR_HARNESS_SCHEMA_TOO_NEW' });
  assert.equal(sha256(fs.readFileSync(file)), before);
});

function httpSettings({ base }, extra = {}) {
  const auth = createAuth(base, 'auth').auth;
  return { auth, m32: { policyPath: repoPolicy, authRoots: [auth], brokerDir: path.join(base, 'broker'),
    inspectProcess: alwaysAlive, ...extra } };
}

function sqliteFixture(dataDir) {
  const sqlite = new DatabaseSync(path.join(dataDir, 'harness_state.db'));
  sqlite.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;');
  return sqlite;
}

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
  const fixture = await httpFixture(t, ({ base }) => httpSettings({ base }, {
    executables: { agy: process.execPath },
  }));
  const { base, root, route, url, token, dataDir } = fixture;
  const authRoot = path.join(base, 'auth');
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
  const register = { projectId, profileId: 'agy-profile', authDir: personal, provider: 'antigravity', workspaceType: 'UNKNOWN' };
  const created = await route('/api/account-profiles', register);
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal((await route('/api/account-profiles', register)).status, 200);
  assert.equal((await route('/api/account-profiles', { ...register, priority: 1 })).status, 409);
  assert.equal((await route('/api/account-profiles', { ...register, command: canary })).status, 400);
  const usage = await route('/api/account-profiles/usage?projectId=' + projectId + '&profileId=agy-profile');
  assert.equal(usage.body.probeStatus, 'LIVE', JSON.stringify(usage.body));
  assert.equal(usage.body.windows['5h'].remainingPct, 0);
  assert.equal(observed.length, 1);
  assert.equal(observed[0].shell, false);
  assert.deepEqual(observed[0].args, ['--app-data-dir', personal, '--print', '/usage', '--output-format', 'json']);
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
      try { fs.writeFileSync(release, 'fixture-finished'); } catch {}
    }
    if (paths.size) await wait(75);
  });
  const f = await httpFixture(t, ({ base }) => {
    const script = path.join(base, 'worker-fixture.mjs');
    fs.writeFileSync(script, [
      'import fs from "node:fs";',
      'const [pidFile, release] = process.argv.slice(2);',
      'let prompt = "";',
      'for await (const text of process.stdin) prompt += text;',
      'fs.writeFileSync(pidFile, JSON.stringify({ pid: process.pid, receivedPrompt: prompt === "Local task" }));',
      'await new Promise((resolve) => { const handle = setInterval(() => {',
      '  if (fs.existsSync(release)) { clearInterval(handle); resolve(); }',
      '}, 25); });',
    ].join('\n'));
    const probe = path.join(base, 'quota-fixture.mjs');
    cliFixture(probe);
    return httpSettings({ base }, {
      executables: { codex: process.execPath }, inspectProcess: inspectProcessIdentity,
      probeExecutableArgs: { codex: [probe, 'codex', 'rate-limit', path.join(base, 'quota-trace.jsonl')] },
      resolveLaunchSpec({ spec, laneId }) {
        launchSpecs.push(spec);
        const pidFile = path.join(base, laneId + '-pid');
        const release = path.join(base, laneId + '-release');
        paths.set(laneId, { pidFile, release });
        return { ...spec, args: [script, pidFile, release], ...(laneId === 'lane-a' && {
          requestSoftStop() { fs.writeFileSync(release, 'soft'); return true; },
        }) };
      },
    });
  });
  const { route, root, base, dataDir } = f;
  const projectId = hashProjectRoot(canon(root));
  const { first, next } = createAuth(path.join(base, 'auth'), 'first', 'next');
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
    await eventually(() => fs.existsSync(pidFile), Boolean);
    assert.deepEqual(JSON.parse(fs.readFileSync(pidFile)), { pid: run.pid, receivedPrompt: true });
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
  const decide = (steeringId, decision) => route('/api/steering/resolve', { orchestratorGeneration: 1, steeringId, decision });
  assert.equal((await decide(cb.steeringId, 'FINISH_THEN_PATCH')).body.state, 'WAITING_WORKERS');
  assert.equal(fs.existsSync(paths.get('lane-b').release), false);
  const stopped = await decide(ca.steeringId, 'STOP_AND_APPLY');
  assert.equal(stopped.body.workerActions[0].state, 'STOP_REQUESTED');
  assert.equal((await decide(ca.steeringId, 'FINISH_THEN_PATCH')).body.error, 'ERR_STEERING_ALREADY_RESOLVED');
  const readStatus = () => route('/api/orchestration/status?projectId=' + projectId).then((item) => item.body);
  const firstPoll = await eventually(readStatus, (status) => status.workers.find((run) => run.runId === a.runId).state === 'EXITED');
  assert.deepEqual(firstPoll.readySteering.map((item) => item.steeringId), [ca.steeringId]);
  assert.deepEqual((await readStatus()).readySteering, []);
  assert.equal((await readStatus()).steering.find((item) => item.steeringId === nextStep.steeringId).state, 'PENDING');
  assert.equal((await route('/api/auth/logout', {})).status, 200);
  assert.equal(inspectProcessIdentity(b.pid).status, 'ALIVE');
  fs.writeFileSync(paths.get('lane-b').release, 'finish');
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

function suppliedUsage(now, pct, { provider = 'codex', workspaceType = 'BUSINESS', resetMs = now + 60000,
  validityMs = now + 60000 } = {}) {
  const observedAtUtc = new Date(now).toISOString();
  const resetAtUtc = new Date(resetMs).toISOString();
  return { provider, workspaceType, probeStatus: 'LIVE', observedAtUtc,
    validUntilUtc: new Date(validityMs).toISOString(),
    windows: { '5h': { remainingPct: pct, resetAtUtc }, '7d': { remainingPct: pct, resetAtUtc } }, reason: null, staleSnapshot: null };
}

test('Ca 21 · quota floor, failure before commit, same-provider checkpoint, hibernate and wake after reopen', async (t) => {
  const root = fixtureRoot(t);
  const { auth } = createAuth(root, 'auth');
  const files = createAuth(auth, 'from', 'to', 'other');
  const dataDir = path.join(root, 'data');
  let clock = Date.parse('2026-11-27T10:00:00Z');
  const now = () => clock;
  const projectId = 'project-fixture';
  const sessionId = randomUUID();
  const state = openHarnessDb({ dataDir });
  const { db } = state;
  let broker = openProfileBroker({ brokerDir: path.join(root, 'broker'), authRoots: [auth], now, inspectProcess: alwaysAlive });
  let supervisor;
  const snapshots = new Map();
  const plan = [];
  const schedule = (run, delay) => {
    const slot = { run, delay, cancelled: false, unrefCalled: false };
    plan.push(slot);
    return { unref() { slot.unrefCalled = true; } };
  };
  const workerTrace = [{ runId: 'one', state: 'RUNNING', pid: 9100 }, { runId: 'two', state: 'RUNNING', pid: 9101 }];
  const make = (brokerRef = broker) => createHarnessSupervisor({ db, broker: brokerRef, workers: { listWorkers: () => workerTrace },
    probes: async ({ profile_id: id }) => snapshots.get(id), now, schedule });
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
    const usage = (pct) => supervisor.applyUsage({ ...args, profileId: 'from', snapshot: suppliedUsage(now(), pct) });
    assert.equal((await usage(20.01)).subagentSpawnLocked, false);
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
    assert.equal(sleep.hibernateUntilUtc, new Date(now() + 2000).toISOString());
    assert.equal(plan.at(-1).unrefCalled, true);
    supervisor.close();
    broker.close();
    broker = openProfileBroker({ brokerDir: path.join(root, 'broker'), authRoots: [auth], now, inspectProcess: alwaysAlive });
    supervisor = make();
    const wake = plan.at(-1);
    assert.equal(wake.delay, 2000);
    clock += 2000;
    snapshots.set('from', suppliedUsage(now(), 41));
    snapshots.set('to', suppliedUsage(now(), 14));
    wake.run();
    await eventually(() => supervisor.status(args), (result) => result.activeProfileId === 'from');
    const resumed = supervisor.status(args);
    assert.equal(resumed.orchestratorGeneration, 3);
    assert.equal(resumed.hibernateUntilUtc, null);
    db.exec('DELETE FROM usage_probe_snapshots');
    snapshots.clear();
    const noReset = await supervisor.handleQuota429({ sessionId, orchestratorGeneration: 3, profileId: 'from', contextCursor: 'chat:14' });
    assert.equal(noReset.supervisorState, 'HIBERNATED_WAITING_RESET');
    assert.equal(noReset.hibernateUntilUtc, null);
    assert.equal(plan.at(-1), wake);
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

  writeHead(status, headers) {
    this.status = status;
    this.headers = headers;
  }

  write(buffer) {
    this.headersSent = true;
    this.frames.push(buffer.toString());
    return !this.blocked;
  }

  end() { this.writableEnded = true; }
  destroy() { this.destroyed = true; }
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
    const open = fsPromises.open;
    let waiting = 0;
    const gate = Promise.withResolvers();
    const bothReading = Promise.withResolvers();
    t.mock.method(fsPromises, 'open', async (file, ...options) => {
      if (path.basename(file) === archivedPath && waiting < 2) {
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
  const dataDir = path.join(root, 'data');
  const archiveDir = path.join(root, 'archives');
  const { db, close } = openHarnessDb({ dataDir });
  let janitor;
  try {
    const now = Date.parse('2026-11-27T12:00:00Z');
    const old = new Date(now - 15 * day).toISOString();
    db.prepare("INSERT INTO tasks (task_id,client_request_id,payload_sha256,title,prompt,task_type,status,recommended_slots_json,required_cto_domains_json,created_at) VALUES (?, ?, ?, ?, '', 'UI_ONLY','INTEGRATED','[]','[]',?)")
      .run('task-a', 'request-a', sha256('fixture'), 'Archive test', old);
    db.prepare("INSERT INTO lanes (lane_id,task_id,role,model,effort,worker_count,author_lineage_json,candidate_revision,diff_summary,status,integrated_receipt_json,updated_at) VALUES ('lane-a','task-a','EXECUTOR','gpt-6.2-sol','high',1,'[]','rev','', 'INTEGRATED',?,?)")
      .run(JSON.stringify({ integratedAt: old }), old);
    db.prepare("INSERT INTO timeline_events VALUES ('step-1','task-a','lane-a',1,'EXECUTOR','agent','gpt-6.2-sol','high',1,0,'[]','NORMAL','rev','api',?)").run(old);
    const eligibleRow = db.prepare('SELECT rowid,* FROM timeline_events').get();
    const bytes = Buffer.from(JSON.stringify(eligibleRow) + '\n');
    const hash = sha256(bytes);
    const relative = eligibleRow.rowid + '-' + hash + '.jsonl';
    const file = path.join(archiveDir, relative);
    fs.mkdirSync(archiveDir);
    fs.writeFileSync(file, bytes);
    db.prepare("INSERT INTO janitor_archives VALUES (?, 'task-a', ?, ?, 1, ?, 'READY', ?, NULL)")
      .run(hash, relative, hash, bytes.length, old);
    const execSql = DatabaseSync.prototype.exec;
    const statements = [];
    t.mock.method(DatabaseSync.prototype, 'exec', function (sql) {
      statements.push(sql);
      return execSql.call(this, sql);
    });
    janitor = openStorageJanitor({ dbPath: path.join(dataDir, 'harness_state.db'), archiveDir, now: () => now });
    fs.writeFileSync(file, Buffer.from(bytes).fill(0, 0, 1));
    await assert.rejects(janitor.runOnce(), { code: 'ERR_ARCHIVE_VERIFY_FAILED' });
    assert.equal(db.prepare('SELECT step_id FROM timeline_events').get().step_id, 'step-1');
    fs.writeFileSync(file, bytes);
    db.exec("UPDATE timeline_events SET duration_ms=2 WHERE step_id='step-1'");
    assert.equal((await janitor.runOnce()).deferred, true);
    assert.equal(db.prepare('SELECT duration_ms FROM timeline_events').get().duration_ms, 2);
    assert.equal(db.prepare('SELECT 1 FROM janitor_archives WHERE archive_id=?').get(hash), undefined);
    db.exec("INSERT INTO tasks SELECT 'task-b','request-b',payload_sha256,title,prompt,task_type,status,recommended_slots_json,required_cto_domains_json,project_context_json,draft_metadata_json,created_at FROM tasks WHERE task_id='task-a'");
    db.prepare("INSERT INTO lanes (lane_id,task_id,role,model,effort,worker_count,author_lineage_json,candidate_revision,diff_summary,status,integrated_receipt_json,updated_at) VALUES ('lane-b','task-b','EXECUTOR','gpt-6.2-sol','high',1,'[]','rev','','INTEGRATED',?,?)")
      .run(JSON.stringify({ integratedAt: old }), old);
    db.prepare("INSERT INTO timeline_events VALUES ('step-2','task-b','lane-b',1,'EXECUTOR','agent','gpt-6.2-sol','high',1,0,'[]','NORMAL','rev','api',?)").run(old);
    const second = db.prepare("SELECT rowid,* FROM timeline_events WHERE task_id='task-b'").get();
    const secondHash = sha256(JSON.stringify(second) + '\n');
    const abandoned = path.join(archiveDir, second.rowid + '-' + secondHash + '.jsonl.tmp');
    fs.writeFileSync(abandoned, 'partial');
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
  const dataDir = path.join(root, 'data');
  const projectRoot = path.join(root, 'project');
  const workspace = path.join(root, 'workspace');
  const receiptDir = path.join(dataDir, 'receipts');
  fs.mkdirSync(projectRoot);
  fs.mkdirSync(workspace);
  const relativePath = 'candidate tiếng Việt.txt';
  const candidate = Buffer.from('candidate\r\nbytes');
  const appliedPath = path.join(projectRoot, relativePath);
  fs.writeFileSync(path.join(workspace, relativePath), candidate);
  fs.writeFileSync(appliedPath, candidate);
  const { db, close } = openHarnessDb({ dataDir });
  const sessionId = randomUUID();
  const projectId = hashProjectRoot(canon(projectRoot));
  const laneId = 'lane-m';
  const taskId = 'task-m';
  const at = '2026-11-27T12:00:00.000Z';
  const binding = { ticket: 'TASK-S1-1', branch: 'agents/branches/feature/lane-m', companyRevision: sha256('company revision') };
  const good = { ticket: binding.ticket, branch: binding.branch, revision: binding.companyRevision, at,
    files: [{ file: relativePath, sha256: sha256(candidate) }] };
  let authority = good;
  const bridge = createIntegrationReceiptBridge({ db, receiptDir, readCompanyReceipt: () => authority,
    readCandidateManifest: () => ({ binding, entries: readPhysicalManifest(canon(workspace), [relativePath]) }) });
  try {
    db.prepare("INSERT INTO sessions (token,username,role,active_workspace,created_at,session_id,orchestrator_project_id) VALUES (?, 'owner','OWNER','BUSINESS',?,?,?)")
      .run(randomUUID(), at, sessionId, projectId);
    db.prepare("INSERT INTO tasks (task_id,client_request_id,payload_sha256,title,prompt,task_type,status,recommended_slots_json,required_cto_domains_json,project_context_json,created_at) VALUES (?, ?, ?, 'Bridge', '', 'UI_ONLY','GRANT_APPROVED','[]',?,?,?)")
      .run(taskId, 'request-m', sha256('test'), '["ui"]', JSON.stringify({ projectPath: projectRoot }), at);
    db.prepare("INSERT INTO lanes (lane_id,task_id,role,model,effort,worker_count,author_lineage_json,candidate_revision,diff_summary,status,updated_at,dispatched_generation) VALUES (?,?,'EXECUTOR','gpt-6.2-sol','high',1,'[\"worker\"]','old','','OPEN',?,0)")
      .run(laneId, taskId, at);
    const addReview = (role, actor, revision, decision) => db.prepare(
      "INSERT INTO verdicts (verdict_id,task_id,lane_id,role,domain,actor_id,candidate_revision,decision,status,created_at) VALUES (?,?,?,?,'ui',?,?,?,'VALID',?)",
    ).run(randomUUID(), taskId, laneId, role, actor, revision, decision, at);
    addReview('QA', 'qa', 'old', 'PASS');
    const args = { sessionId, orchestratorGeneration: 0, laneId };
    const { merkleRevision } = bridge.stageCandidate(args);
    assert.equal(db.prepare("SELECT status FROM verdicts WHERE candidate_revision='old'").get().status, 'REVOKED_BY_DIFF');
    const record = () => bridge.recordIntegration({ ...args, expectedRevision: merkleRevision });
    assert.throws(record, { code: 'ERR_REVISION_MISMATCH_OR_MISSING_CTO' });
    addReview('QA', 'qa', merkleRevision, 'PASS');
    addReview('CTO', 'cto', merkleRevision, 'APPROVE');
    assert.throws(record, { code: 'ERR_REVISION_MISMATCH_OR_MISSING_CTO' });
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
    fs.writeFileSync(appliedPath, 'different applied bytes');
    assert.throws(record, { code: 'ERR_COMPANY_RECEIPT_MISMATCH' });
    fs.writeFileSync(appliedPath, candidate);
    db.exec("CREATE TRIGGER fail_receipt BEFORE UPDATE OF physical_receipt_sha256 ON lanes BEGIN SELECT RAISE(ABORT, 'fixture after rename'); END");
    assert.throws(record, /fixture after rename/);
    assert.equal(fs.readdirSync(receiptDir).length, 1);
    assert.equal(db.prepare('SELECT physical_receipt_path FROM lanes').get().physical_receipt_path, null);
    db.exec('DROP TRIGGER fail_receipt');
    const receipt = record();
    assert.equal(receipt.companyRevision, binding.companyRevision);
    assert.equal(receipt.merkleRevision, merkleRevision);
    assert.equal(receipt.laneId, laneId);
    assert.equal(receipt.qaActor, 'qa');
    assert.deepEqual(receipt.ctoApprovals, [{ domain: 'ui', actorId: 'cto' }]);
    const file = path.join(receiptDir, receipt.physicalReceiptPath);
    const raw = fs.readFileSync(file);
    assert.equal(receipt.physicalReceiptSha256, sha256(raw));
    assert.deepEqual(bridge.verifyReceipt({ laneId }), receipt);
    assert.deepEqual(record(), receipt);
    const verify = () => bridge.verifyReceipt({ laneId });
    fs.renameSync(file, file + '.saved');
    assert.throws(verify, { code: 'ERR_PHYSICAL_RECEIPT_MISMATCH' });
    fs.renameSync(file + '.saved', file);
    db.prepare('UPDATE lanes SET physical_receipt_path=?').run('wrong.json');
    assert.throws(verify, { code: 'ERR_PHYSICAL_RECEIPT_MISMATCH' });
    db.prepare('UPDATE lanes SET physical_receipt_path=?, physical_receipt_sha256=?').run(receipt.physicalReceiptPath, sha256('wrong hash'));
    assert.throws(verify, { code: 'ERR_PHYSICAL_RECEIPT_MISMATCH' });
    db.prepare('UPDATE lanes SET physical_receipt_sha256=?').run(sha256(raw));
    fs.appendFileSync(file, ' ');
    assert.throws(verify, { code: 'ERR_PHYSICAL_RECEIPT_MISMATCH' });
  } finally { close(); }
});

test('RK-030 · preserves a foreign empty temp and a temp with no identity record', (t) => {
  for (const kind of ['foreign-empty', 'missing-wal']) {
    const { root, tempPath, prefix, file, options, journalPath, records } = interruptedRollback(t);
    if (kind === 'foreign-empty') {
      const original = path.join(root, 'retained-inode');
      const inode = fs.statSync(tempPath, { bigint: true }).ino;
      fs.renameSync(tempPath, original);
      fs.writeFileSync(tempPath, '', { flag: 'wx' });
      assert.notEqual(fs.statSync(tempPath, { bigint: true }).ino, inode);
      assert.equal(fs.statSync(original, { bigint: true }).ino, inode);
    } else {
      const entry = records();
      assert.equal(entry.pop().type, 'ROLLBACK_TEMP_CREATED');
      fs.writeFileSync(journalPath, entry.map((record) => JSON.stringify(record)).join('\n') + '\n');
    }
    assert.throws(() => rollbackIntegrationRun(options), (error) =>
      error.code === 'ERR_ROLLBACK_INTERRUPTED' && error.cause?.code === 'ERR_FS_UNSAFE_PATH');
    assert.deepEqual(fs.readFileSync(tempPath), kind === 'foreign-empty' ? Buffer.alloc(0) : prefix);
    assert.equal(fs.readFileSync(file, 'utf8'), 'after bytes');
    assert.throws(() => assertNoPendingIntegration({ ...options, runId: 'another' }), { code: 'ERR_INTEGRATION_INTERRUPTED' });
  }
});

test('Startup Doctor · six commands, unsupported Node, missing CLI, timeout, Unicode and three stacks', async (t) => {
  const root = fixtureRoot(t);
  const dataDir = path.join(root, 'dữ liệu');
  const projectRoot = path.join(root, 'dự án');
  fs.mkdirSync(projectRoot);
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
  fs.writeFileSync(path.join(projectRoot, 'requirements.txt'), '');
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
  fs.writeFileSync(path.join(projectRoot, 'package.json'), '{}');
  phase = 'old';
  const node = await runStartupDoctor({ ...options, executables: { ...executables, agy: path.join(root, 'missing.exe') } });
  assert.equal(node.stack, 'Node');
  assert.equal(node.tools[0].status, 'UNSUPPORTED');
  assert.equal(node.tools[1].status, 'MISSING');
  fs.mkdirSync(path.join(projectRoot, 'ProjectSettings'));
  fs.writeFileSync(path.join(projectRoot, 'ProjectSettings/ProjectVersion.txt'), 'fixture');
  phase = 'timeout';
  const [unity] = await Promise.all([runStartupDoctor({ ...options, timeoutMs: 20 }), wait(60)]);
  assert.equal(unity.stack, 'Unity');
  assert.ok(unity.tools.every(({ status }) => status === 'TIMEOUT'));
  await assert.rejects(runStartupDoctor({ ...options, projectRoot: path.join(root, 'unavailable') }),
    { code: 'ERR_DOCTOR_PROJECT_UNAVAILABLE' });
  assert.equal(fs.existsSync(dataDir), false);
});

test('F-01 · Windows cleanup failure quarantines the verified tree after a complete RPC timed out', async (t) => {
  if (!windows) { t.skip('Windows taskkill path'); return; }
  const probePid = 100000201;
  const descendant = 100000202;
  const members = [{ pid: probePid, startTimeMs: 1231 }, { pid: descendant, startTimeMs: 1232 }];
  let exited = false;
  const inspectProcess = (pid) => {
    const member = members.find((item) => item.pid === pid);
    if (member) return exited ? { status: 'DEAD' } : { status: 'ALIVE', startTimeMs: member.startTimeMs };
    return alwaysAlive();
  };
  const f = await httpFixture(t, ({ base }) => httpSettings({ base }, {
    executables: { codex: process.execPath }, probeTimeoutMs: 80, inspectProcess,
    inspectProbeTree(pid) { assert.equal(pid, probePid); return members; },
  }));
  const projectId = hashProjectRoot(canon(f.root));
  const authRoot = path.join(f.base, 'auth');
  const { quota } = createAuth(authRoot, 'quota');
  const observer = openProfileBroker({ brokerDir: path.join(f.base, 'broker'), authRoots: [authRoot], inspectProcess });
  const same = { authDir: quota, projectId, ownerPid: process.pid, ownerProcessStartMs: 1230, claimId: 'subsequent' };
  const other = { ...same, projectId: 'other-project', ownerPid: 100000203 };
  let verifiedHelperCalls = 0;
  let probeCalls = 0;
  installSpawnFixture(t, (exe, args) => {
    const child = new EventEmitter();
    if (path.basename(exe).toLowerCase() === 'taskkill.exe') {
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
    child.stdin = new Writable({ write(_chunk, _encoding, done) { done(); } });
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

function dispatchFixture(t) {
  const root = fixtureRoot(t);
  const { auth, project, workspace } = createAuth(root, 'auth', 'project', 'workspace');
  const { db, close } = openHarnessDb({ dataDir: path.join(root, 'data') });
  const broker = openProfileBroker({ brokerDir: path.join(root, 'broker'), authRoots: [auth], inspectProcess: alwaysAlive });
  const projectId = hashProjectRoot(project);
  const sessionId = randomUUID();
  const at = new Date().toISOString();
  db.prepare("INSERT INTO sessions(token,username,role,active_workspace,created_at,session_id,orchestrator_project_id) VALUES (?, 'owner','OWNER','BUSINESS',?,?,?)")
    .run(randomUUID(), at, sessionId, projectId);
  db.prepare("INSERT INTO tasks(task_id,client_request_id,payload_sha256,title,prompt,task_type,status,recommended_slots_json,required_cto_domains_json,project_context_json,created_at) VALUES ('task','request',?,'Test','Work','UI_ONLY','GRANT_APPROVED','[]','[]',?,?)")
    .run(sha256('fixture'), JSON.stringify({ projectPath: project }), at);
  const register = (id, dir, provider, workspaceType = 'BUSINESS') => db.prepare(
    'INSERT INTO account_profiles(profile_id,project_id,provider,auth_dir,physical_dir_key,workspace_type,created_at_utc) VALUES (?,?,?,?,?,?,?)',
  ).run(id, projectId, provider, dir, broker.describeAuthDir(dir).physicalDirKey, workspaceType, at);
  const grant = (slot) => {
    db.prepare("INSERT INTO assignment_grants VALUES ('grant','task','OL-demo',?,?)")
      .run(JSON.stringify([{ ...slot, scope: null, routingMode: 'live_usage_dynamic' }]), at);
    return { sessionId, orchestratorGeneration: 0, taskId: 'task', grantId: 'grant',
      role: slot.role, model: slot.model, effort: slot.effort };
  };
  return { root, auth, workspace, db, broker, projectId, sessionId, at, register, grant,
    close() { broker.close(); close(); } };
}

test('F-03 · replacing the approved executable at its original path is refused before spawn', async (t) => {
  const fixture = dispatchFixture(t);
  const authDir = createAuth(fixture.auth, 'custom').custom;
  const exe = path.join(fixture.root, 'runner.exe');
  fs.writeFileSync(exe, 'native fixture', { mode: 0o755 });
  const provider = { id: 'custom-runner', displayName: 'Runner', cli: exe, modelFlag: '--model',
    effortFlag: '--effort', profileEnv: 'CUSTOM_HOME', models: { example: { roles: ['TESTER'] } } };
  const policy = loadModelPolicy({ policyPath: repoPolicy, customProviders: [provider],
    customAllowlist: [{ ...provider, efforts: ['high'] }] });
  const args = fixture.grant({ role: 'TESTER', provider: provider.id, model: 'example', effort: 'high', workerCount: 1 });
  fixture.register('profile', authDir, provider.id, 'UNKNOWN');
  let spawned = 0;
  installSpawnFixture(t, () => { spawned++; throw new Error('unexpected spawn'); });
  const workers = openWorkerSupervisor({ ...fixture, policy, resolveLaunchSpec() {
    fs.renameSync(exe, exe + '.retained');
    fs.writeFileSync(exe, 'replacement', { mode: 0o755 });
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
    child.stdin = new Writable({ write(_chunk, _encoding, done) { done(); } });
    child.unref = () => {};
    queueMicrotask(() => child.emit('spawn'));
    setImmediate(() => child.emit('exit', 0, null));
    return child;
  });
  const workers = openWorkerSupervisor({ ...fixture, policy, resolveLaunchSpec() {
    return { executable: process.execPath, args: [], cwd: fixture.workspace, env: {}, stdin: '' };
  } });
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
    const brokerDir = path.join(fixture.root, 'broker');
    const make = (broker) => createHarnessSupervisor({ db: fixture.db, broker, workers: { listWorkers: () => [] } });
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
  const f = await httpFixture(t, ({ base }) => httpSettings({ base }, { readCompanyReceipt: () => trustedReceipt }));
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
  const f = await httpFixture(t, ({ base }) => httpSettings({ base }, { executables: { codex: process.execPath } }));
  const projectId = hashProjectRoot(canon(f.root));
  const { source, destination } = createAuth(path.join(f.base, 'auth'), 'source', 'destination');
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
    child.stdin = new Writable({ write(_chunk, _encoding, done) { done(); } });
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
    const conflict = (await f.route('/api/steering', { ...gen, taskId: task.taskId, requestId: 'conflict',
      kind: 'SCOPE_CONFLICT', laneIds: ['lane-0'], body: 'Next task' })).body;
    const usage = '/api/account-profiles/usage?projectId=' + projectId + '&profileId=source';
    assert.equal((await f.route(usage)).body.probeStatus, 'UNKNOWN');
    assert.equal((await f.route(usage)).status, 200);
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
    assert.equal(resume.steering.find((item) => item.steeringId === conflict.steeringId).state, 'CONSUMED');
    assert.deepEqual((await poll()).readySteering, []);
    assert.equal((await poll()).workers.find((worker) => worker.runId === 'run-1').pid, pids[1]);
    assert.equal((await f.route('/api/orchestration/simulate-429', {})).status, 404);
  } finally { db.close(); }
});

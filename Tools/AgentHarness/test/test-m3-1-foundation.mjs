
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { spawn, spawnSync } from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const coreUrl = new URL('../src/core/', import.meta.url);
const windows = process.platform === 'win32';
const hash = (data) => createHash('sha256').update(data).digest('hex');
const put = (root, rel, bytes) => {
  const target = path.join(root, rel);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, bytes);
};
const get = (root, rel) => fs.readFileSync(path.join(root, rel));
const readHash = (root, rel) => hash(get(root, rel));
const json = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const journal = (file) => fs.readFileSync(file, 'utf8').trimEnd().split('\n').map(JSON.parse);
const caseReservation = ({ caseReserveToken }) => Buffer.from('__AH_CASE_RESERVE_V1__:' + caseReserveToken + '\r\n');
const temp = (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ah-m31-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  return fs.realpathSync.native(root);
};

async function api(t, name, exports) {
  const url = new URL(name + '.mjs', coreUrl);
  let mod;
  try {
    mod = await import(url.href);
  } catch (error) {
    assert.fail(name + ' import failed: ' + error.code + ' ' + error.message);
  }
  for (const key of exports) assert.equal(typeof mod[key], 'function', key);
  t.diagnostic(fileURLToPath(url));
  return mod;
}

async function snapshot(t, files, options = {}) {
  const { createIsolatedLaneWorkspace } = await api(t, 'workspace_isolation_a31', ['createIsolatedLaneWorkspace']);
  const root = temp(t);
  const mainDir = path.join(root, 'main');
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(mainDir);
  for (const [rel, bytes] of Object.entries(files)) put(mainDir, rel, bytes);
  options.setup?.(mainDir, root);
  const inventory = () => fs.readdirSync(mainDir, { recursive: true, withFileTypes: true })
    .filter((item) => item.isFile() || item.isDirectory())
    .map((item) => {
      const file = path.join(item.parentPath, item.name);
      return [path.relative(mainDir, file), item.isFile() ? hash(fs.readFileSync(file)) : null];
    }).sort();
  const before = options.inventory ? inventory() : null;
  const lane = createIsolatedLaneWorkspace({ dataDir, projectRoot: mainDir, laneId: 'test-lane', ...options });
  if (before) {
    assert.deepEqual(inventory(), before);
    t.diagnostic('source inventory SHA-256 ' + hash(JSON.stringify(before)));
  }
  return {
    ...lane, root, mainDir, dataDir,
    planOptions: { ...lane, mainDir, allowlist: options.allowlist },
  };
}

async function integrationApi(t) {
  return {
    ...await api(t, 'three_way_sync', ['computeThreeWayPlan', 'executeThreeWayIntegration']),
    ...await api(t, 'rollback_journal', ['assertNoPendingIntegration', 'openIntegrationJournal', 'rollbackIntegrationRun']),
  };
}

function runNode(args, options = {}) {
  return spawnSync(process.execPath, args, { timeout: 60_000, encoding: 'utf8', ...options });
}

async function closeServer(server) {
  if (!server.listening) return;
  await new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
    server.closeAllConnections();
  });
}

test('Ca 20a.1 dò marker VCS hợp lệ gần nhất', async (t) => {
  const { detectProjectVcs } = await api(t, 'vcs_adapter', ['detectProjectVcs']);
  const root = temp(t);
  fs.mkdirSync(path.join(root, 'outer/inner/child'), { recursive: true });
  assert.deepEqual(detectProjectVcs(root), { vcsType: 'none', root: null });
  fs.mkdirSync(path.join(root, 'outer/.plastic'));
  const outer = path.join(root, 'outer');
  const inner = path.join(outer, 'inner');
  const child = path.join(inner, 'child');
  assert.deepEqual(detectProjectVcs(child), { vcsType: 'plastic', root: outer });
  fs.mkdirSync(path.join(inner, '.git'));
  assert.deepEqual(detectProjectVcs(child), { vcsType: 'git', root: inner });
  fs.rmdirSync(path.join(inner, '.git'));
  put(inner, '.git', 'gitdir: local-fixture');
  assert.deepEqual(detectProjectVcs(child), { vcsType: 'git', root: inner });
  fs.mkdirSync(path.join(inner, '.plastic'));
  assert.deepEqual(detectProjectVcs(child), { vcsType: 'plastic', root: inner });
});

test('Ca 20a.2–20a.3 argv, UTF-8 và bảng lỗi VCS', async (t) => {
  const { runVcsCommand } = await api(t, 'vcs_adapter', ['runVcsCommand']);
  const cwd = path.join(temp(t), 'thư mục thử');
  fs.mkdirSync(cwd);
  const args = ['status', '--', 'tên có dấu.txt'];
  const empty = { exitCode: null, signal: null, stdout: '', stderr: '' };
  const failed = (errorCode, cliAvailable = false, output = {}) => ({
    ...empty, ...output, ok: false, cliAvailable, errorCode,
  });
  const invoke = (vcs, spawnImpl, opts = {}) => runVcsCommand(vcs, args, { cwd, spawnImpl, ...opts });
  const child = (finish) => {
    const emitter = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter() });
    queueMicrotask(() => finish(emitter));
    return emitter;
  };
  for (const [type, executable, prefix] of [['git', 'git', ['-c', 'core.quotepath=false']], ['plastic', 'cm', []]]) {
    const result = await invoke(type, (bin, argv, options) => {
      assert.equal(bin, executable);
      assert.deepEqual(argv, [...prefix, ...args]);
      assert.deepEqual(options, { cwd, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      return child((p) => {
        const bytes = Buffer.from('đúng');
        p.stdout.emit('data', bytes.subarray(0, 1));
        p.stdout.emit('data', bytes.subarray(1));
        p.emit('close', 0, null);
      });
    });
    assert.deepEqual(result, { ...empty, ok: true, cliAvailable: true, errorCode: null, stdout: 'đúng', exitCode: 0 });
  }
  for (const [code, expected] of [['ENOENT', 'ERR_VCS_CLI_NOT_FOUND'], ['EACCES', 'ERR_VCS_SPAWN_FAILED']]) {
    const err = Object.assign(new Error(code), { code });
    assert.deepEqual(await invoke('git', () => { throw err; }), failed(expected));
    assert.deepEqual(await invoke('git', () => child((p) => p.emit('error', err))), failed(expected));
  }
  assert.deepEqual(await invoke('git', () => child((p) => p.emit('close', 7, null))),
    failed('ERR_VCS_COMMAND_FAILED', true, { exitCode: 7 }));
  let killed = false;
  assert.deepEqual(await invoke('git', () => Object.assign(child(() => {}), { kill() { killed = true; } }),
    { timeoutMs: 10 }), failed('ERR_VCS_TIMEOUT', true));
  assert.equal(killed, true);
  let spawns = 0;
  const unexpected = () => { spawns += 1; };
  assert.deepEqual(await invoke('git', unexpected, { cwd: path.join(cwd, 'missing') }), failed('ERR_VCS_INVALID_CWD'));
  assert.deepEqual(await invoke('none', unexpected), failed('ERR_VCS_NOT_DETECTED'));
  assert.equal(spawns, 0);
});

test('Ca 23.1–23.3 precedence, guard, probe và cảnh báo', async (t) => {
  const { resolveHarnessDataDir: resolve, suggestSameVolumeWorkspaceRoot: suggest } =
    await api(t, 'data_dir_resolver', ['resolveHarnessDataDir', 'suggestSameVolumeWorkspaceRoot']);
  const root = temp(t);
  const appDir = path.join(root, 'app');
  const portable = path.join(appDir, 'data');
  const selected = path.join(root, 'explicit');
  const standard = path.join(root, 'ah');
  const env = { HOME: root, XDG_DATA_HOME: root, HARNESS_DATA_DIR: selected };
  const options = { env, platform: 'linux', appDir, mode: 'test' };
  fs.mkdirSync(portable, { recursive: true });
  assert.equal(resolve(options).dataDir, selected);
  assert.equal(fs.existsSync(selected), false);
  assert.equal(resolve({ ...options, env: { ...env, HARNESS_DATA_DIR: '' } }).dataDir, standard);
  put(appDir, '.portable', '');
  assert.equal(resolve({ ...options, env: { ...env, HARNESS_DATA_DIR: '' } }).dataDir, portable);
  fs.unlinkSync(path.join(appDir, '.portable'));
  fs.symlinkSync(portable, path.join(appDir, '.portable'), windows ? 'junction' : 'dir');
  assert.equal(resolve({ ...options, env: { ...env, HARNESS_DATA_DIR: '' } }).dataDir, standard);
  fs.unlinkSync(path.join(appDir, '.portable'));
  put(appDir, '.portable', '');
  let probes = [];
  const writeProbeImpl = (dir) => { probes.push(dir); return dir !== selected && dir !== portable; };
  assert.throws(() => resolve({ ...options, writeProbeImpl }), { code: 'ERR_DATA_DIR_NOT_WRITABLE' });
  assert.deepEqual(probes, [selected]);
  probes = [];
  assert.equal(resolve({ ...options, env: { ...env, HARNESS_DATA_DIR: '' }, writeProbeImpl }).dataDir, standard);
  assert.deepEqual(probes, [portable, standard]);
  assert.deepEqual(fs.readdirSync(portable), []);
  fs.unlinkSync(path.join(appDir, '.portable'));
  assert.equal(resolve({ ...options, env: { HOME: root, XDG_DATA_HOME: 'relative' } }).dataDir,
    path.join(root, '.local/share/ah'));
  assert.equal(resolve({ ...options, platform: 'darwin', env: { HOME: root } }).dataDir,
    path.join(root, 'Library/Application Support/AH'));
  if (windows) assert.equal(resolve({ ...options, platform: 'win32', env: { localappdata: root, SystemDrive: path.parse(root).root } }).dataDir, path.join(root, 'AH'));
  for (const [length, spaces, unicode, code] of [
    [60, false, false, []],
    [61, false, false, ['WARN_DATA_DIR_PATH_TOO_LONG']],
    [60, true, true, ['WARN_DATA_DIR_PATH_WHITESPACE', 'WARN_DATA_DIR_PATH_NON_ASCII']],
  ]) {
    const suffix = (spaces ? ' ' : '') + (unicode ? 'à' : '') + 'x';
    const target = path.join(root, 'x'.repeat(length - root.length - 1 - suffix.length) + suffix);
    assert.deepEqual(resolve({ ...options, env: { ...env, HARNESS_DATA_DIR: target }, writeProbeImpl }).warnings,
      code.map((item) => ({ code: item, path: target })));
  }
  const project = path.join(root, 'repo');
  fs.mkdirSync(project);
  fs.mkdirSync(path.join(project, '.git'));
  let guardedProbes = 0;
  const forbidden = (target, envPart, reason, projectPath) => {
    assert.throws(() => resolve({
      appDir, projectPath, mode: 'production',
      env: { ...envPart, HARNESS_DATA_DIR: target },
      writeProbeImpl: () => { guardedProbes += 1; return true; },
    }), { code: 'ERR_DATA_DIR_FORBIDDEN', reason });
  };
  forbidden(selected, { TEMP: root }, 'TEMP');
  forbidden(path.join(root, 'OneDrive - Test/next'), {}, 'TEMP');
  const guardRoot = fs.realpathSync.native(path.parse(root).root);
  forbidden(path.join(guardRoot, 'AH-guard-fixture/custom/data'),
    { OneDrive: path.join(guardRoot, 'AH-guard-fixture/custom') }, 'CLOUD_SYNC');
  for (const folder of ['OneDrive', 'OneDrive - Test', 'OneDriveCommercial', 'OneDriveConsumer',
    'Dropbox', 'Dropbox (Team)', 'Google Drive', 'GoogleDrive', 'iCloud', 'iCloud Drive', 'iCloudDrive']) {
    forbidden(path.join(guardRoot, 'AH-guard-fixture', folder, 'data'), {}, 'CLOUD_SYNC');
  }
  forbidden(path.join(guardRoot, 'AH-guard-fixture/program/data'),
    { ProgramFiles: path.join(guardRoot, 'AH-guard-fixture/program') }, 'PROGRAM_FILES');
  forbidden(path.join(guardRoot, 'AH-guard-fixture/repo/data'), {}, 'INSIDE_REPO',
    path.join(guardRoot, 'AH-guard-fixture/repo'));
  const alias = path.join(root, 'repo-alias');
  fs.symlinkSync(project, alias, windows ? 'junction' : 'dir');
  forbidden(path.join(alias, 'missing'), {}, 'TEMP');
  const sibling = path.join(guardRoot, 'AH-guard-fixture/repo2');
  assert.equal(resolve({ appDir, projectPath: path.join(guardRoot, 'AH-guard-fixture/repo'),
    env: { HARNESS_DATA_DIR: sibling }, writeProbeImpl }).dataDir, sibling);
  assert.equal(guardedProbes, 0);
  assert.equal(suggest({ projectPath: root, mode: 'test', env: { SystemDrive: path.parse(root).root },
    writeProbeImpl: () => assert.fail('probe on system volume') }), null);
  if (windows) {
    const systemDrive = /^C:/i.test(root) ? 'D:' : 'C:';
    const expected = path.join(path.parse(root).root, 'AH');
    assert.equal(suggest({ projectPath: root, mode: 'test', env: { systemdrive: systemDrive },
      writeProbeImpl: (candidate) => candidate === expected })?.dataDir, expected);
    assert.equal(suggest({ projectPath: root, mode: 'test', env: { SystemDrive: systemDrive },
      writeProbeImpl: () => false }), null);
  }
});

test('Ca 23.1–23.2 production guard kiểm đích Portable và đích vật lý của junction', async (t) => {
  const { resolveHarnessDataDir: resolve } = await api(t, 'data_dir_resolver', ['resolveHarnessDataDir']);
  const root = temp(t);
  const fixtureTemp = path.join(root, 'os-temp');
  const projectPath = path.join(root, 'repo');
  const appDir = path.join(projectPath, 'app');
  const standardRoot = path.join(root, 'standard');
  fs.mkdirSync(fixtureTemp);
  fs.mkdirSync(standardRoot);
  put(appDir, '.portable', '');
  assert.ok(fs.lstatSync(path.join(appDir, '.portable')).isFile());
  const portable = path.join(appDir, 'data');
  const alias = path.join(root, 'repo-alias');
  fs.symlinkSync(projectPath, alias, windows ? 'junction' : 'dir');
  assert.equal(fs.realpathSync.native(alias), projectPath);

  const tempKeys = ['TEMP', 'TMP', 'TMPDIR'];
  const previous = tempKeys.map((key) => process.env[key]);
  const probes = [];
  const env = { LOCALAPPDATA: standardRoot, XDG_DATA_HOME: standardRoot, HOME: standardRoot };
  const options = { appDir, projectPath, env, platform: windows ? 'win32' : 'linux', mode: 'production',
    writeProbeImpl(dir) { probes.push(dir); return true; } };
  try {
    for (const key of tempKeys) process.env[key] = fixtureTemp;
    assert.equal(os.tmpdir(), fixtureTemp);
    assert.equal(path.relative(os.tmpdir(), alias), path.join('..', 'repo-alias'));
    const standard = path.join(standardRoot, windows ? 'AH' : 'ah');
    const resolved = resolve(options);
    assert.equal(resolved.source, 'OS_STANDARD');
    assert.equal(resolved.dataDir, standard);
    assert.deepEqual(probes, [standard]);
    for (const target of [portable, path.join(alias, 'missing')]) {
      assert.throws(() => resolve({ ...options, env: { ...env, HARNESS_DATA_DIR: target } }),
        { code: 'ERR_DATA_DIR_FORBIDDEN', reason: 'INSIDE_REPO' });
    }
    assert.deepEqual(probes, [standard]);
  } finally {
    for (const [i, key] of tempKeys.entries()) {
      if (previous[i] === undefined) delete process.env[key];
      else process.env[key] = previous[i];
    }
  }
});

test('Ca 23.4 safety floor chặn tạo lane và báo chẩn đoán', { skip: !windows }, async (t) => {
  const { checkSystemDriveSafetyFloor: check, resolveHarnessDataDir: resolve } =
    await api(t, 'data_dir_resolver', ['checkSystemDriveSafetyFloor', 'resolveHarnessDataDir']);
  const { createIsolatedLaneWorkspace: create } = await api(t, 'workspace_isolation_a31', ['createIsolatedLaneWorkspace']);
  const root = temp(t);
  const projectRoot = path.join(root, 'main');
  fs.mkdirSync(projectRoot);
  const dataDir = path.join(root, 'data');
  const env = { systemdrive: path.parse(root).root.toLowerCase(), HARNESS_DATA_DIR: dataDir };
  const minFreeBytes = 12 * 1024 ** 3;
  for (const offset of [-1, 0, 1]) {
    const opts = { env, statfsSyncImpl: (dir) => {
      assert.equal(dir, root);
      return { bavail: BigInt(minFreeBytes / 4096 + offset), bsize: 4096n, bfree: 1n };
    } };
    if (offset < 0) {
      const error = { code: 'ERR_SYSTEM_DRIVE_LOW_SPACE', freeBytes: minFreeBytes - 4096, minFreeBytes };
      assert.throws(() => check(dataDir, opts), error);
      assert.equal(resolve({ ...opts, mode: 'test', appDir: root, writeProbeImpl: () => true })
        .systemDriveSafety.errorCode, error.code);
      assert.throws(() => create({ dataDir, projectRoot, laneId: 'low', safetyFloorOptions: opts }), error);
      assert.equal(fs.existsSync(dataDir), false);
    } else assert.equal(check(dataDir, opts).freeBytes, minFreeBytes + offset * 4096);
  }
  assert.throws(() => check(dataDir, { env, statfsSyncImpl: () => { throw new Error('fixture'); } }),
    { code: 'ERR_SYSTEM_DRIVE_STATFS_FAILED' });
  assert.throws(() => check(dataDir, { env: {} }), { code: 'ERR_SYSTEM_DRIVE_UNKNOWN' });
  assert.equal(check(dataDir, { env: { SystemDrive: /^C:/i.test(root) ? 'D:' : 'C:' },
    statfsSyncImpl: () => assert.fail('statfs on other volume') }).applies, false);
});

test('Ca 23.5 cổng bận, URL thực và listener', async (t) => {
  const { listenOnDynamicPort, acquireSingleInstanceLock } =
    await api(t, 'instance_lock', ['listenOnDynamicPort', 'acquireSingleInstanceLock']);
  const busy = http.createServer();
  const server = http.createServer();
  const exhausted = http.createServer();
  let handle;
  try {
    const previousListeners = new Map(['error', 'listening'].map((event) => [event, server.rawListeners(event)]));
    await listenOnDynamicPort(busy, { ports: [4790] });
    const binding = await listenOnDynamicPort(server, { ports: [4790, 4791] });
    assert.equal(binding.port, 4791);
    assert.equal(binding.url, 'http://127.0.0.1:4791');
    for (const [event, listeners] of previousListeners) assert.deepEqual(server.rawListeners(event), listeners);
    handle = await acquireSingleInstanceLock({ dataDir: temp(t) });
    await handle.publish(binding);
    assert.equal(json(handle.lockPath).port, server.address().port);
    const exhaustedListeners = exhausted.rawListeners('listening');
    await assert.rejects(listenOnDynamicPort(exhausted, { ports: [4790, 4791] }),
      { code: 'ERR_INSTANCE_NO_FREE_PORT', ports: [4790, 4791] });
    assert.deepEqual(exhausted.rawListeners('listening'), exhaustedListeners);
    assert.equal(exhausted.listenerCount('error'), 0);
    const bad = Object.assign(new EventEmitter(), { listen() { this.emit('error', Object.assign(new Error(), { code: 'EACCES' })); } });
    await assert.rejects(listenOnDynamicPort(bad, { ports: [0, 1] }), { code: 'EACCES' });
    assert.equal(bad.eventNames().length, 0);
  } finally {
    try {
      await Promise.all([busy, server, exhausted].map(closeServer));
    } finally {
      await handle?.release();
    }
  }
});

test('Ca 23.6–23.7 claim đồng thời và release đúng token', async (t) => {
  const { acquireSingleInstanceLock: acquire, listenOnDynamicPort: listen, releaseSingleInstanceLock: release } =
    await api(t, 'instance_lock', ['acquireSingleInstanceLock', 'listenOnDynamicPort', 'releaseSingleInstanceLock']);
  const dataDir = temp(t);
  const lockPath = path.join(dataDir, 'harness_instance.lock.json');
  put(dataDir, path.basename(lockPath), JSON.stringify({ version: 1, pid: 999999999, port: 4790,
    url: 'http://127.0.0.1:4790', instanceId: 'obsolete' }));
  const opts = { dataDir, isPidAlive: (pid) => pid === process.pid };
  let handle;
  const server = http.createServer((req, res) => res.end(JSON.stringify({
    ok: true, service: 'agent-harness', pid: process.pid, instanceId: handle.instanceId,
  })));
  const start = async () => {
    const result = await acquire(opts);
    if (result.mode === 'NEW_INSTANCE') {
      handle = result;
      await handle.publish(await listen(server, { ports: [0] }));
    }
    return result;
  };
  try {
    const results = await Promise.allSettled([start(), start()]);
    for (const result of results) if (result.status === 'rejected') throw result.reason;
    const instances = results.map((result) => result.value);
    const binding = json(lockPath);
    assert.equal(instances.filter((r) => r.mode === 'NEW_INSTANCE').length, 1);
    assert.deepEqual(instances.find((r) => r.mode === 'EXISTING_INSTANCE'),
      { mode: 'EXISTING_INSTANCE', url: binding.url, pid: binding.pid, port: binding.port });
    const other = { ...binding, instanceId: 'another-token' };
    fs.writeFileSync(lockPath, JSON.stringify(other));
    await Promise.all([
      assert.rejects(acquire(opts), { code: 'ERR_INSTANCE_UNVERIFIED' }),
      assert.rejects(acquire({ ...opts, probeHealth: () => ({
        ok: true, service: 'agent-harness', pid: process.pid + 1, instanceId: other.instanceId,
      }) }), { code: 'ERR_INSTANCE_UNVERIFIED' }),
    ]);
    await closeServer(server);
    await release(handle);
    await handle.release();
    assert.deepEqual(json(lockPath), other);
    assert.deepEqual(fs.readdirSync(path.join(dataDir, '.harness_instance_claims')), []);
  } finally {
    try { await closeServer(server); } finally { await handle?.release(); }
  }
});

test('Ca 23.7 launcher package và factory M2', async (t) => {
  const outDir = temp(t);
  const { packageWindowsPortable } = await import('../scripts/package_windows.mjs');
  const manifest = packageWindowsPortable({ outDir });
  const cmd = get(outDir, 'Start-AgentHarness.cmd').toString();
  assert.equal(manifest.version, '2.0.0');
  assert.equal(manifest.ticketId, 'TASK-2026-1126-HARNESS-M2');
  assert.equal(cmd, ['@echo off', 'setlocal', 'set "HARNESS_OPEN_BROWSER=1"',
    'node "%~dp0src\\server.mjs"', 'if errorlevel 1 pause', ''].join('\r\n'));
  const { createHarnessServer } = await import('../src/server.mjs');
  const dataDir = temp(t);
  const app = createHarnessServer({ repoRoot: outDir, dataDir });
  try {
    const listening = once(app.server, 'listening');
    app.server.listen(0, '127.0.0.1');
    await listening;
    const response = await fetch('http://127.0.0.1:' + app.server.address().port + '/api/health',
      { signal: AbortSignal.timeout(5000) });
    await response.arrayBuffer();
    assert.equal(response.status, 404);
  } finally {
    await app.close();
  }
  for (const suffix of ['-wal', '-shm']) assert.equal(fs.existsSync(path.join(dataDir, 'harness_state.db' + suffix)), false);
});

test('Ca 23.6–23.7 hai CLI cùng mở DB, re-open URL và startup lỗi', async (t) => {
  const { packageWindowsPortable } = await import('../scripts/package_windows.mjs');
  const { listenOnDynamicPort } = await api(t, 'instance_lock', ['listenOnDynamicPort']);
  const root = temp(t);
  const appDir = path.join(root, 'app');
  packageWindowsPortable({ outDir: appDir });
  const dataDir = path.join(root, 'data');
  const lockPath = path.join(dataDir, 'harness_instance.lock.json');
  put(dataDir, path.basename(lockPath), JSON.stringify({ version: 1, pid: 999999999, port: 4790,
    url: 'http://127.0.0.1:4790', instanceId: 'obsolete' }));
  const log = path.join(root, 'calls');
  const otherTemp = path.join(root, 'other-temp');
  const stopPath = path.join(root, 'stop');
  fs.mkdirSync(otherTemp);
  const env = { ...process.env, HARNESS_DATA_DIR: dataDir, HARNESS_PORT: '0', HARNESS_OPEN_BROWSER: '1',
    PORT: 'invalid-lower-priority', TEMP: otherTemp, TMP: otherTemp, TMPDIR: otherTemp };
  const stub = 'data:text/javascript,' + encodeURIComponent(
    "import cp from 'node:child_process'; import fs from 'node:fs'; import { EventEmitter } from 'node:events'; " +
    "import { DatabaseSync } from 'node:sqlite'; " +
    "import { syncBuiltinESMExports } from 'node:module'; const orig = cp.spawn; " +
    "const log = " + JSON.stringify(log) + "; " +
    "cp.spawn = (bin, args, opts) => { if (bin !== 'rundll32.exe') return orig(bin, args, opts); " +
    "fs.appendFileSync(log, JSON.stringify({bin,args,opts})+'\\n'); " +
    "return Object.assign(new EventEmitter(), {unref(){}}); }; " +
    "const exec = DatabaseSync.prototype.exec; DatabaseSync.prototype.exec = function(sql) { " +
    "if (sql.includes('PRAGMA journal_mode = WAL')) fs.appendFileSync(log, JSON.stringify({dbPid:process.pid})+'\\n'); " +
    "return exec.call(this, sql); }; " +
    "const timer = setInterval(() => { if (fs.existsSync(" + JSON.stringify(stopPath) + ")) { " +
    "clearInterval(timer); process.emit('SIGTERM'); } }, 25); timer.unref(); syncBuiltinESMExports();");
  const children = [];
  const servers = [];
  const start = (moreEnv = {}) => {
    const child = spawn(process.execPath, ['--import', stub, path.join(appDir, 'src/server.mjs')],
      { env: { ...env, ...moreEnv }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    let errors = '';
    child.stderr.on('data', (chunk) => { errors += chunk; });
    let timer;
    const url = new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('CLI URL timeout: ' + errors)), 15_000);
      child.stdout.on('data', (chunk) => {
        output += chunk;
        const match = /Agent Harness (http:\/\/127\.0\.0\.1:\d+)\s/.exec(output);
        if (match) resolve(match[1]);
      });
      child.on('error', reject);
      child.on('close', () => reject(new Error(errors)));
    }).finally(() => clearTimeout(timer));
    url.catch(() => {});
    const done = once(child, 'close', { signal: AbortSignal.timeout(20_000) });
    done.catch(() => {});
    const closed = new Promise((resolve) => child.once('close', resolve));
    const entry = { child, url, done, closed, errors: () => errors };
    children.push(entry);
    return entry;
  };
  try {
    const first = start();
    const second = start();
    const urls = await Promise.all([first.url, second.url]);
    assert.equal(urls[0], urls[1]);
    const lock = json(lockPath);
    assert.equal(urls[0], lock.url);
    assert.notEqual(lock.port, 0);
    const winner = [first, second].find((entry) => entry.child.pid === lock.pid);
    assert.ok(winner);
    const loser = winner === first ? second : first;
    assert.deepEqual(await loser.done, [0, null]);
    assert.equal(winner.child.exitCode, null);
    const health = await fetch(lock.url + '/api/health', { signal: AbortSignal.timeout(5000) })
      .then((response) => response.json());
    assert.deepEqual(health, { ok: true, service: 'agent-harness', pid: lock.pid, instanceId: lock.instanceId });
    const calls = fs.readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse);
    assert.deepEqual(calls.filter((entry) => entry.dbPid), [{ dbPid: winner.child.pid }]);
    assert.deepEqual(calls.filter((entry) => entry.bin), Array.from({ length: windows ? 2 : 0 }, () => ({
      bin: 'rundll32.exe', args: ['url.dll,FileProtocolHandler', lock.url],
      opts: { shell: false, windowsHide: true, detached: true, stdio: 'ignore' },
    })));
    put(root, path.basename(stopPath), '');
    assert.deepEqual(await winner.done, [0, null]);
    fs.unlinkSync(stopPath);
    assert.equal(fs.existsSync(lockPath), false);
    assert.deepEqual(fs.readdirSync(path.join(dataDir, '.harness_instance_claims')), []);
    for (const suffix of ['-wal', '-shm']) assert.equal(fs.existsSync(path.join(dataDir, 'harness_state.db' + suffix)), false);
    for (let port = 4790; port <= 4799; port++) {
      const server = http.createServer();
      servers.push(server);
      await listenOnDynamicPort(server, { ports: [port] });
    }
    const failedDir = path.join(root, 'failed');
    const failed = start({ HARNESS_DATA_DIR: failedDir, HARNESS_PORT: '4790' });
    assert.deepEqual(await failed.done, [1, null]);
    assert.match(failed.errors(), /ERR_INSTANCE_NO_FREE_PORT/);
    assert.deepEqual(fs.readdirSync(path.join(failedDir, '.harness_instance_claims')), []);
    for (const suffix of ['-wal', '-shm']) assert.equal(fs.existsSync(path.join(failedDir, 'harness_state.db' + suffix)), false);
  } finally {
    for (const { child } of children) {
      if (child.pid && child.exitCode === null && child.signalCode === null) child.kill();
    }
    await Promise.all([...children.map(({ closed }) => closed), ...servers.map(closeServer)]);
  }
});

test('Ca 24.1 snapshot cây sống và chạy Node trong lane', async (t) => {
  const lane = await snapshot(t, { 'src.mjs': 'export const value = 12;\n', 'sample.test.mjs':
    "import { test } from 'node:test'; import { value } from './src.mjs'; test('worker', () => { if (value !== 12) throw Error(); });\n",
    'new.txt': 'untracked' }, { inventory: true, setup: (root) => fs.mkdirSync(path.join(root, '.git')) });
  assert.equal(readHash(lane.baselineDir, 'new.txt'), readHash(lane.laneDir, 'new.txt'));
  for (const args of [['--check', 'src.mjs'], ['--test', 'sample.test.mjs']]) {
    const check = runNode(args, { cwd: lane.laneDir });
    assert.ifError(check.error);
    assert.equal(check.status, 0, check.stderr);
  }
  put(lane.laneDir, 'new.txt', 'worker');
  assert.equal(readHash(lane.baselineDir, 'new.txt'), hash('untracked'));
  const plain = await snapshot(t, { 'plain.txt': 'plain' }, { inventory: true });
  assert.equal(readHash(plain.baselineDir, 'plain.txt'), hash('plain'));
});

test('Ca 24.2 deny-list, junction và schema manifest', async (t) => {
  const secrets = ['.env.local', 'x.PEM', 'x.key', 'x.p12', 'x.pfx', 'x.jks', '.npmrc', '.pypirc',
    'ID_RSA.old', 'id_ed25519.pub', 'aSecretB.txt', 'Credentials.json', 'PhotonAppSettings.asset'];
  const build = ['.git', '.plastic', 'node_modules', '.venv', 'Library', 'Temp', 'Logs', 'obj'];
  const entries = [...secrets, ...build.map((name) => name + '/blocked'), 'secret-dir/keep/file.txt',
    'secret-dir/keep/neighbor.txt', 'secret-dir/pruned/file.txt', 'keep/source.txt', 'binary.dat'];
  const bytes = Buffer.from('\uFEFFowner\r\n');
  const files = Object.fromEntries(entries.map((rel) => [rel, 'x']));
  files['keep/source.txt'] = bytes;
  files['binary.dat'] = Buffer.from([0, 1]);
  const lane = await snapshot(t, files, {
    allowlist: [...build.map((name) => name + '/blocked'), 'secret-dir/keep/file.txt', 'outside/file.txt'],
    setup(main, root) {
      put(root, 'external/file.txt', 'outside');
      fs.symlinkSync(path.join(root, 'external'), path.join(main, 'outside'), windows ? 'junction' : 'dir');
      fs.symlinkSync(main, path.join(main, 'loop'), windows ? 'junction' : 'dir');
    },
  });
  const manifest = lane.baselineManifest;
  assert.deepEqual(json(lane.manifestPath), manifest);
  assert.deepEqual(manifest.skippedSecrets, [...secrets, 'secret-dir/keep/neighbor.txt', 'secret-dir/pruned'].sort());
  assert.deepEqual(manifest.skippedLinks, ['loop', 'outside']);
  assert.deepEqual(manifest.entries.map((e) => e.path),
    ['binary.dat', 'keep', 'keep/source.txt', 'secret-dir', 'secret-dir/keep', 'secret-dir/keep/file.txt']);
  assert.deepEqual(manifest.entries.find((e) => e.path === 'keep/source.txt'),
    { path: 'keep/source.txt', kind: 'file', isBinary: false, hasBom: true, eol: 'CRLF', size: bytes.length,
      rawSha256: hash(bytes), normalizedSha256: hash('owner\n') });
  assert.deepEqual(manifest.entries.find((e) => e.path === 'binary.dat'),
    { path: 'binary.dat', kind: 'file', isBinary: true, hasBom: false, eol: null, size: 2,
      rawSha256: hash(files['binary.dat']), normalizedSha256: null });
  if (windows) {
    const stat = fs.lstatSync;
    const reparseOnly = await snapshot(t, { 'normal.txt': 'x' }, {
      setup(main, root) {
        fs.symlinkSync(root, path.join(main, 'reparse'), 'junction');
        t.mock.method(fs, 'lstatSync', (file, ...args) => {
          const result = stat(file, ...args);
          if (path.basename(file) === 'reparse') result.isSymbolicLink = () => false;
          return result;
        });
      },
    });
    t.mock.restoreAll();
    assert.deepEqual(reparseOnly.baselineManifest.skippedLinks, ['reparse']);
  }
});

test('Ca 24.2 snapshot dừng khi thư mục cha đổi danh tính giữa lượt duyệt', async (t) => {
  const { createIsolatedLaneWorkspace: create, hashProjectRoot } =
    await api(t, 'workspace_isolation_a31', ['createIsolatedLaneWorkspace', 'hashProjectRoot']);
  for (const phase of ['directory-listing', 'before-entry', 'after-read']) {
    const root = temp(t);
    const projectRoot = path.join(root, 'main');
    const dataDir = path.join(root, 'data');
    const parent = path.join(projectRoot, 'parent');
    const moved = path.join(root, 'moved');
    put(parent, 'nested/file.txt', 'source');
    const initial = fs.lstatSync(parent, { bigint: true });
    let swapped = false;
    const swap = () => {
      fs.renameSync(parent, moved);
      fs.mkdirSync(parent);
      fs.renameSync(path.join(moved, 'nested'), path.join(parent, 'nested'));
      swapped = true;
    };
    const beforeVisitEntry = (rel) => {
      if (phase === 'before-entry' && rel === 'parent/nested/file.txt') swap();
    };
    if (phase === 'directory-listing') {
      const list = fs.readdirSync;
      t.mock.method(fs, 'readdirSync', (dir, ...args) => {
        if (dir === path.join(parent, 'nested')) swap();
        return list(dir, ...args);
      });
    } else if (phase === 'after-read') {
      const read = fs.readFileSync;
      const close = fs.closeSync;
      let sourceFd;
      t.mock.method(fs, 'readFileSync', (file, ...args) => {
        if (typeof file === 'number') sourceFd = file;
        return read(file, ...args);
      });
      t.mock.method(fs, 'closeSync', (fd) => {
        close(fd);
        if (fd === sourceFd) swap();
      });
    }
    try {
      assert.throws(() => create({ dataDir, projectRoot, laneId: phase, beforeVisitEntry }),
        { code: 'ERR_WORKSPACE_SOURCE_CHANGED', path: parent });
    } finally {
      t.mock.restoreAll();
    }
    assert.equal(swapped, true, phase);
    const replacement = fs.lstatSync(parent, { bigint: true });
    assert.notDeepEqual([replacement.dev, replacement.ino], [initial.dev, initial.ino], phase);
    assert.equal(readHash(parent, 'nested/file.txt'), hash('source'), phase);
    const workspaces = path.join(dataDir, 'projects', hashProjectRoot(projectRoot), 'workspaces');
    assert.deepEqual(fs.readdirSync(workspaces), [], phase);
  }
});

test('Ca 24.3–24.6 bảng B/L/M, giữ bản Owner và xuất đúng B/L/M', async (t) => {
  const { computeThreeWayPlan: compute, executeThreeWayIntegration: execute } = await integrationApi(t);
  const lane = await snapshot(t, {
    'owner.txt': 'B', 'same.txt': 'B', 'delete.txt': 'B', 'delete-edit.txt': 'B',
    'conflict.txt': 'B', 'format.txt': '\uFEFFB\r\n', 'noop-format.txt': '\uFEFFB\r\n',
    'empty.txt': '', 'old.txt': 'B', 'binary.dat': Buffer.from([0, 1]), 'invalid.dat': Buffer.from([0x80]),
    'protected/inner.txt': 'B',
  });
  const { laneDir, mainDir, dataDir, projectHash } = lane;
  for (const rel of ['delete.txt', 'delete-edit.txt', 'empty.txt']) fs.unlinkSync(path.join(laneDir, rel));
  for (const [rel, bytes] of Object.entries({
    'same.txt': 'S', 'conflict.txt': 'L', 'format.txt': 'L\n', 'noop-format.txt': 'B\n',
    'add.txt': 'L', 'binary.dat': Buffer.from([0, 2]), 'invalid.dat': Buffer.from([0x81]),
    'protected/inner.txt': 'L',
  })) put(laneDir, rel, bytes);
  if (windows) fs.renameSync(path.join(laneDir, 'old.txt'), path.join(laneDir, 'Old.txt'));
  for (const [rel, bytes] of Object.entries({
    'same.txt': 'S', 'owner.txt': 'Owner', 'delete-edit.txt': 'Owner', 'conflict.txt': 'Owner', 'add.txt': 'Owner',
  })) put(mainDir, rel, bytes);
  fs.rmSync(path.join(mainDir, 'protected'), { recursive: true });
  fs.symlinkSync(laneDir, path.join(mainDir, 'protected'), windows ? 'junction' : 'dir');
  const plan = compute(lane.planOptions);
  const entries = Object.fromEntries(plan.entries.map((e) => [e.path, e]));
  for (const [rel, action] of Object.entries({
    'owner.txt': 'NOOP', 'same.txt': 'NOOP', 'noop-format.txt': 'NOOP', 'delete.txt': 'APPLY_DELETE',
    'empty.txt': 'APPLY_DELETE', 'delete-edit.txt': 'CONFLICT', 'add.txt': 'CONFLICT',
    'conflict.txt': 'CONFLICT', 'format.txt': 'APPLY_WRITE', 'binary.dat': 'APPLY_WRITE',
    'invalid.dat': 'APPLY_WRITE', 'protected/inner.txt': 'CONFLICT',
    ...(windows ? { 'Old.txt': 'APPLY_CASE_RENAME' } : {}),
  })) assert.equal(entries[rel].action, action, rel);
  assert.equal(entries['protected/inner.txt'].main.kind, 'unsafe');
  assert.equal(entries['empty.txt'].baseline.rawSha256, hash(''));
  assert.equal(entries['empty.txt'].lane.rawSha256, null);
  const result = execute({ dataDir, projectHash, runId: 'conflict', plan, laneDir, mainDir });
  assert.equal(result.status, 'COMPLETED_WITH_CONFLICTS');
  const conflict = result.results.find((item) => item.path === 'conflict.txt');
  const hashes = ['B', 'L', 'M'].map((name) => readHash(conflict.artifactDir, name));
  assert.deepEqual(hashes, [hash('B'), hash('L'), hash('Owner')]);
  assert.equal(readHash(mainDir, 'conflict.txt'), hashes[2]);
  t.diagnostic('conflict B/L/M and surviving Owner SHA-256 ' + JSON.stringify(hashes));
  assert.equal(readHash(mainDir, 'format.txt'), hash('\uFEFFL\r\n'));
  assert.equal(readHash(mainDir, 'noop-format.txt'), hash('\uFEFFB\r\n'));
  assert.equal(readHash(mainDir, 'binary.dat'), hash(Buffer.from([0, 2])));
  assert.equal(readHash(mainDir, 'invalid.dat'), hash(Buffer.from([0x81])));
  if (windows) assert.ok(fs.readdirSync(mainDir).includes('Old.txt'));
});

test('Ca 24.4 case rename thất bại chặng hai, phục hồi WAL', { skip: !windows }, async (t) => {
  const { computeThreeWayPlan: compute, executeThreeWayIntegration: execute, rollbackIntegrationRun: rollback,
    assertNoPendingIntegration } =
    await integrationApi(t);
  const lane = await snapshot(t, { 'old.txt': 'B' });
  fs.renameSync(path.join(lane.laneDir, 'old.txt'), path.join(lane.laneDir, 'Old.txt'));
  put(lane.laneDir, 'Old.txt', 'L');
  const plan = compute(lane.planOptions);
  const opts = { ...lane, runId: 'case', plan };
  const rename = fs.renameSync;
  t.mock.method(fs, 'renameSync', (source, target) => {
    if (path.basename(source).includes('.__ah_case_tmp__')) throw Object.assign(new Error(), { code: 'EIO' });
    return rename(source, target);
  });
  assert.throws(() => execute(opts), { code: 'ERR_INTEGRATION_INTERRUPTED' });
  t.mock.restoreAll();
  assert.equal(fs.readdirSync(lane.mainDir).length, 1);
  assert.match(fs.readdirSync(lane.mainDir)[0], /__ah_case_tmp__/);
  assert.equal(rollback(opts).results[0].status, 'ROLLED_BACK');
  assert.deepEqual(fs.readdirSync(lane.mainDir), ['old.txt']);
  assert.equal(readHash(lane.mainDir, 'old.txt'), hash('B'));
  const applied = execute({ ...opts, runId: 'case-again' });
  assert.equal(applied.results[0].status, 'APPLIED');
  assert.deepEqual(fs.readdirSync(lane.mainDir), ['Old.txt']);
  assert.equal(readHash(lane.mainDir, 'Old.txt'), hash('L'));

  const contender = await snapshot(t, { 'old.txt': 'B' });
  fs.renameSync(path.join(contender.laneDir, 'old.txt'), path.join(contender.laneDir, 'Old.txt'));
  const contested = { ...contender, runId: 'owner-at-case-target', plan: compute(contender.planOptions) };
  const destination = path.join(contender.mainDir, 'Old.txt');
  t.mock.method(fs, 'renameSync', (source, target) => {
    if (target === destination && path.basename(source).includes('.__ah_case_tmp__')) {
      put(contender.mainDir, 'Old.txt', 'Owner');
      throw Object.assign(new Error(), { code: 'EBUSY' });
    }
    return rename(source, target);
  });
  let result;
  try {
    result = execute(contested);
  } finally {
    t.mock.restoreAll();
  }
  assert.equal(result.results[0].status, 'CONFLICT_LATE_DRIFT');
  assert.equal(readHash(result.results[0].artifactDir, 'M'), hash('Owner'));
  const late = journal(result.journalPath).find(({ type }) => type === 'CONFLICT_LATE_DRIFT');
  const tempPath = path.join(contender.mainDir, late.caseState.path);
  assert.throws(() => rollback(contested), (error) => error.code === 'ERR_ROLLBACK_INTERRUPTED' &&
    error.cause?.code === 'ERR_FS_UNSAFE_PATH' && error.cause.path === late.caseState.path);
  assert.equal(readHash(contender.mainDir, late.caseState.path), hash('B'));
  assert.equal(readHash(contender.mainDir, 'Old.txt'), hash('Owner'));
  assert.equal(journal(result.journalPath).at(-1).type, 'RUN_COMPLETED');
  const next = { ...contested, runId: 'next-run' };
  assert.throws(() => assertNoPendingIntegration(next), { code: 'ERR_INTEGRATION_INTERRUPTED' });
  fs.unlinkSync(destination);
  fs.writeFileSync(tempPath, 'late foreign bytes');
  assert.throws(() => rollback(contested), (error) => error.code === 'ERR_ROLLBACK_INTERRUPTED' &&
    error.cause?.code === 'ERR_FS_UNSAFE_PATH' && error.cause.path === late.caseState.path);
  assert.deepEqual(fs.readdirSync(contender.mainDir), [late.caseState.path]);
  assert.equal(fs.readFileSync(tempPath, 'utf8'), 'late foreign bytes');
  assert.equal(journal(result.journalPath).at(-1).type, 'RUN_COMPLETED');
  assert.throws(() => assertNoPendingIntegration(next), { code: 'ERR_INTEGRATION_INTERRUPTED' });
  fs.unlinkSync(tempPath);
  assert.equal(rollback(contested).results[0].status, 'SKIPPED_OWNER_MODIFIED');
  assert.deepEqual(fs.readdirSync(contender.mainDir), []);
  assert.equal(journal(result.journalPath).at(-1).type, 'RUN_ROLLED_BACK');
  assert.doesNotThrow(() => assertNoPendingIntegration(next));
});

test('Ca 24.4 rollback case rename ngắt trước chặng một', { skip: !windows }, async (t) => {
  const { computeThreeWayPlan: compute, executeThreeWayIntegration: execute, rollbackIntegrationRun: rollback,
    assertNoPendingIntegration } = await integrationApi(t);
  const open = fs.openSync;
  for (const variant of ['placeholder', 'foreign-file', 'junction']) {
    await t.test(variant, async (t) => {
      const lane = await snapshot(t, { 'old.txt': 'preimage' });
      fs.renameSync(path.join(lane.laneDir, 'old.txt'), path.join(lane.laneDir, 'Old.txt'));
      const opts = { ...lane, runId: 'case-reservation', plan: compute(lane.planOptions) };
      const journalPath = path.join(lane.dataDir, 'projects', lane.projectHash, 'rollback', opts.runId, 'journal.jsonl');
      t.mock.method(fs, 'openSync', (file, flags, mode) => {
        const fd = open(file, flags, mode);
        if (flags === 'wx' && path.basename(file).startsWith('old.txt.__ah_case_tmp__')) {
          fs.closeSync(fd);
          throw Object.assign(new Error('interrupted after creating case reservation'), { code: 'EIO' });
        }
        return fd;
      });
      try {
        assert.throws(() => execute(opts), (error) =>
          error.code === 'ERR_INTEGRATION_INTERRUPTED' && error.cause?.code === 'EIO');
      } finally {
        t.mock.restoreAll();
      }
      const records = journal(journalPath);
      assert.deepEqual(records.map(({ type }) => type), ['BEGIN', 'RUN_STARTED', 'PREPARING']);
      const preparing = records.at(-1);
      assert.equal(preparing.action, 'APPLY_CASE_RENAME');
      assert.equal(preparing.before.path, 'old.txt');
      assert.equal(preparing.preimageSha256, hash('preimage'));
      const tempPath = path.join(lane.mainDir, preparing.caseTempPath);
      assert.equal(fs.lstatSync(tempPath).size, 0);
      const sentinel = caseReservation(preparing);
      if (variant === 'placeholder') fs.writeFileSync(tempPath, sentinel);
      assert.equal(readHash(lane.mainDir, preparing.before.path), preparing.preimageSha256);
      if (variant === 'foreign-file') fs.writeFileSync(tempPath, 'unrelated bytes');
      if (variant === 'junction') {
        fs.unlinkSync(tempPath);
        fs.symlinkSync(lane.laneDir, tempPath, 'junction');
      }
      if (variant !== 'placeholder') {
        assert.throws(() => rollback(opts), { code: 'ERR_ROLLBACK_INTERRUPTED' });
        if (variant === 'foreign-file') {
          assert.deepEqual(fs.readFileSync(tempPath), Buffer.from('unrelated bytes'));
        } else {
          assert.ok(fs.lstatSync(tempPath).isSymbolicLink());
          assert.equal(readHash(lane.laneDir, 'Old.txt'), preparing.preimageSha256);
        }
        assert.equal(readHash(lane.mainDir, preparing.before.path), preparing.preimageSha256);
        assert.ok(!journal(journalPath).some(({ type }) => ['ROLLBACK_RESULT', 'RUN_ROLLED_BACK'].includes(type)));
        assert.throws(() => assertNoPendingIntegration({ ...opts, runId: 'next-run' }),
          { code: 'ERR_INTEGRATION_INTERRUPTED' });
        fs.unlinkSync(tempPath);
        fs.writeFileSync(tempPath, sentinel, { flag: 'wx' });
      }
      const rolled = rollback(opts);
      assert.equal(rolled.status, 'COMPLETED');
      assert.equal(rolled.results[0].status, 'ROLLED_BACK');
      assert.deepEqual(fs.readdirSync(lane.mainDir), [preparing.before.path]);
      assert.equal(readHash(lane.mainDir, preparing.before.path), preparing.preimageSha256);
      assert.equal(journal(journalPath).at(-1).type, 'RUN_ROLLED_BACK');
      assert.doesNotThrow(() => assertNoPendingIntegration({ ...opts, runId: 'next-run' }));
    });
  }
});

test('Ca 24.4 F-05 dọn tệp giữ chỗ của tích hợp và rollback', { skip: !windows }, async (t) => {
  const { computeThreeWayPlan: compute, executeThreeWayIntegration: execute, rollbackIntegrationRun: rollback,
    assertNoPendingIntegration } = await integrationApi(t);
  const open = fs.openSync;
  const rename = fs.renameSync;
  const cases = [
    { phase: 'integration', temp: 'placeholder', ownerEdited: true },
    { phase: 'integration', temp: 'foreign-file', ownerEdited: true },
    { phase: 'integration', temp: 'junction', ownerEdited: true },
    { phase: 'rollback', temp: 'placeholder' },
    { phase: 'rollback', temp: 'placeholder', ownerEdited: true },
    { phase: 'rollback', temp: 'foreign-file', ownerEdited: true },
    { phase: 'rollback', temp: 'junction', ownerEdited: true },
    { phase: 'rollback', temp: 'after-first-leg' },
  ];
  for (const { phase, temp, ownerEdited } of cases) {
    await t.test(phase + ' / ' + temp + (ownerEdited ? ' / Owner edit' : ''), async (t) => {
      const retryingRollback = phase === 'rollback';
      const afterFirstLeg = temp === 'after-first-leg';
      const lane = await snapshot(t, { 'old.txt': 'preimage' });
      fs.renameSync(path.join(lane.laneDir, 'old.txt'), path.join(lane.laneDir, 'Old.txt'));
      put(lane.laneDir, 'Old.txt', 'postimage');
      const opts = { ...lane, runId: 'case-reservation', plan: compute(lane.planOptions) };
      const next = { ...opts, runId: 'next-run' };
      const journalPath = path.join(lane.dataDir, 'projects', lane.projectHash, 'rollback', opts.runId, 'journal.jsonl');
      const mainName = retryingRollback ? 'Old.txt' : 'old.txt';
      const mainBytes = retryingRollback ? 'postimage' : 'preimage';
      const prefix = mainName + '.__ah_case_tmp__';
      if (retryingRollback) {
        assert.equal(execute(opts).results[0].status, 'APPLIED');
        assert.doesNotThrow(() => assertNoPendingIntegration(next));
      }
      assert.deepEqual(fs.readdirSync(lane.mainDir), [mainName]);
      assert.deepEqual(get(lane.mainDir, mainName), Buffer.from(mainBytes));

      const interrupt = () => { throw Object.assign(new Error('interrupted during case rename'), { code: 'EIO' }); };
      if (afterFirstLeg) {
        t.mock.method(fs, 'renameSync', (source, target) => {
          rename(source, target);
          if (source === path.join(lane.mainDir, mainName) && path.basename(target).startsWith(prefix)) interrupt();
        });
      } else {
        t.mock.method(fs, 'openSync', (file, flags, mode) => {
          const fd = open(file, flags, mode);
          if (flags === 'wx' && path.basename(file).startsWith(prefix)) {
            fs.closeSync(fd);
            interrupt();
          }
          return fd;
        });
      }
      try {
        const expectedCode = retryingRollback ? 'ERR_ROLLBACK_INTERRUPTED' : 'ERR_INTEGRATION_INTERRUPTED';
        assert.throws(() => retryingRollback ? rollback(opts) : execute(opts), (error) =>
          error.code === expectedCode && error.cause?.code === 'EIO');
      } finally {
        t.mock.restoreAll();
      }

      const records = journal(journalPath);
      assert.deepEqual(records.map(({ type }) => type), [
        'BEGIN', 'RUN_STARTED', 'PREPARING',
        ...(retryingRollback ? ['CASE_STAGE1', 'APPLIED', 'RUN_COMPLETED', 'ROLLBACK_PREPARING'] : []),
        ...(afterFirstLeg ? ['CASE_STAGE1'] : []),
      ]);
      const tempName = records.at(-1).caseTempPath;
      assert.ok(tempName.startsWith(prefix));
      const tempPath = path.join(lane.mainDir, tempName);
      const interruptedNames = afterFirstLeg ? [tempName] : [mainName, tempName].sort();
      assert.deepEqual(fs.readdirSync(lane.mainDir).sort(), interruptedNames);
      assert.deepEqual(fs.readFileSync(tempPath), Buffer.from(afterFirstLeg ? mainBytes : ''));
      if (!afterFirstLeg) fs.writeFileSync(tempPath, caseReservation(records.at(-1)));
      assert.throws(() => assertNoPendingIntegration(next), { code: 'ERR_INTEGRATION_INTERRUPTED', runId: opts.runId });

      if (ownerEdited) put(lane.mainDir, mainName, 'Owner edit');
      if (temp === 'foreign-file') fs.writeFileSync(tempPath, 'unrelated bytes');
      if (temp === 'junction') {
        fs.unlinkSync(tempPath);
        fs.symlinkSync(lane.laneDir, tempPath, 'junction');
      }
      if (temp === 'foreign-file' || temp === 'junction') {
        assert.throws(() => rollback(opts), (error) => error.code === 'ERR_ROLLBACK_INTERRUPTED' &&
          error.cause?.code === 'ERR_FS_UNSAFE_PATH' && error.cause.path === tempName);
        assert.deepEqual(fs.readdirSync(lane.mainDir).sort(), interruptedNames);
        assert.deepEqual(get(lane.mainDir, mainName), Buffer.from('Owner edit'));
        if (temp === 'foreign-file') {
          assert.deepEqual(fs.readFileSync(tempPath), Buffer.from('unrelated bytes'));
        } else {
          assert.ok(fs.lstatSync(tempPath).isSymbolicLink());
          assert.equal(fs.realpathSync.native(tempPath), fs.realpathSync.native(lane.laneDir));
          assert.deepEqual(get(lane.laneDir, 'Old.txt'), Buffer.from('postimage'));
        }
        assert.deepEqual(journal(journalPath), records);
        assert.throws(() => assertNoPendingIntegration(next), { code: 'ERR_INTEGRATION_INTERRUPTED', runId: opts.runId });
        return;
      }

      const expectedStatus = ownerEdited ? 'SKIPPED_OWNER_MODIFIED' : 'ROLLED_BACK';
      const rolled = rollback(opts);
      assert.equal(rolled.status, ownerEdited ? 'COMPLETED_WITH_SKIPS' : 'COMPLETED');
      assert.equal(rolled.results[0].status, expectedStatus);
      const finalName = ownerEdited ? mainName : 'old.txt';
      assert.deepEqual(fs.readdirSync(lane.mainDir), [finalName]);
      assert.deepEqual(get(lane.mainDir, finalName), Buffer.from(ownerEdited ? 'Owner edit' : 'preimage'));
      const rollbackTempRecords = [];
      if (!ownerEdited && retryingRollback) {
        const { writeTempPath } = records.findLast(({ type }) => type === 'ROLLBACK_PREPARING');
        const { dev, ino } = fs.lstatSync(path.join(lane.mainDir, finalName), { bigint: true });
        rollbackTempRecords.push({
          type: 'ROLLBACK_TEMP_CREATED', stepIndex: 1, path: 'Old.txt', writeTempPath,
          dev: String(dev), ino: String(ino),
        });
      }
      assert.deepEqual(journal(journalPath).slice(records.length), [
        ...(!ownerEdited && retryingRollback && !afterFirstLeg ?
          [{ type: 'CASE_STAGE1', stepIndex: 1, phase: 'rollback', caseTempPath: tempName }] : []),
        ...rollbackTempRecords,
        { type: 'ROLLBACK_RESULT', stepIndex: 1, path: 'Old.txt', status: expectedStatus },
        { type: 'RUN_ROLLED_BACK' },
      ]);
      assert.doesNotThrow(() => assertNoPendingIntegration(next));
    });
  }
});

test('Ca 24.4 F-05 phân biệt temp khi Main vắng mặt và dữ liệu dài 0 byte', { skip: !windows }, async (t) => {
  const { computeThreeWayPlan: compute, executeThreeWayIntegration: execute, rollbackIntegrationRun: rollback,
    assertNoPendingIntegration } = await integrationApi(t);
  const open = fs.openSync;
  const rename = fs.renameSync;
  const write = fs.writeSync;
  const fsync = fs.fsyncSync;
  const cases = [
    ['after-open', 'truncated'], ['partial-write', 'truncated'], ['after-fsync', 'placeholder'],
    ['after-marker', 'placeholder'], ['after-leg', 'intermediate'],
    ['after-open', 'foreign'], ['after-open', 'junction'],
    ['after-marker', 'foreign'], ['after-marker', 'junction'], ['after-marker', 'wrong-casing'],
    ['after-fsync', 'foreign-prefix'], ['after-marker', 'foreign-empty'],
  ];
  for (const phase of ['apply', 'rollback']) {
    for (const [point, kind] of phase === 'rollback' ? [...cases, ['after-marker', 'retry']] : cases) {
      await t.test(`${phase} / ${point} / ${kind}`, async (t) => {
        const lane = await snapshot(t, { 'old.txt': '' });
        fs.renameSync(path.join(lane.laneDir, 'old.txt'), path.join(lane.laneDir, 'Old.txt'));
        const opts = { ...lane, runId: 'case-empty', plan: compute(lane.planOptions) };
        assert.equal(opts.plan.entries[0].action, 'APPLY_CASE_RENAME');
        const next = { ...opts, runId: 'next-run' };
        const file = path.join(lane.dataDir, 'projects', lane.projectHash, 'rollback', opts.runId, 'journal.jsonl');
        const resumingRollback = phase === 'rollback';
        const mainName = resumingRollback ? 'Old.txt' : 'old.txt';
        const mainPath = path.join(lane.mainDir, mainName);
        const prefix = mainName + '.__ah_case_tmp__';
        if (resumingRollback) assert.equal(execute(opts).results[0].status, 'APPLIED');
        const sourceStat = fs.lstatSync(mainPath, { bigint: true });
        const interrupt = () => { throw Object.assign(new Error(point), { code: 'EIO' }); };
        let reservationFd;
        let stageFd;
        let sentinelDurable = false;
        let stage1Durable = false;
        t.mock.method(fs, 'openSync', (target, flags, mode) => {
          const fd = open(target, flags, mode);
          if (flags === 'wx' && path.basename(target).startsWith(prefix)) {
            reservationFd = fd;
            if (point === 'after-open') {
              fs.closeSync(fd);
              interrupt();
            }
          }
          return fd;
        });
        t.mock.method(fs, 'writeSync', (...args) => {
          if (args[0] === reservationFd && args[4] === 0 && point === 'partial-write') {
            write(args[0], args[1], 0, 17, 0);
            interrupt();
          }
          if (String(args[1]).includes('"type":"CASE_STAGE1"')) stageFd = args[0];
          return write(...args);
        });
        t.mock.method(fs, 'fsyncSync', (fd) => {
          fsync(fd);
          if (fd === reservationFd && fd !== stageFd) {
            sentinelDurable = true;
            if (point === 'after-fsync') interrupt();
          }
          if (fd === stageFd) {
            assert.equal(sentinelDurable, true);
            stage1Durable = true;
          }
        });
        t.mock.method(fs, 'renameSync', (source, target) => {
          if (source !== mainPath || !path.basename(target).startsWith(prefix)) return rename(source, target);
          assert.equal(stage1Durable, true);
          if (point === 'after-leg') rename(source, target);
          interrupt();
        });
        try {
          const errorCode = resumingRollback ? 'ERR_ROLLBACK_INTERRUPTED' : 'ERR_INTEGRATION_INTERRUPTED';
          assert.throws(() => resumingRollback ? rollback(opts) : execute(opts), (error) =>
            error.code === errorCode && error.cause?.code === 'EIO');
        } finally {
          t.mock.restoreAll();
        }

        let records = journal(file);
        const preparing = records.find(({ type }) => type === (resumingRollback ? 'ROLLBACK_PREPARING' : 'PREPARING'));
        let { caseTempPath } = preparing;
        const { caseReserveToken } = preparing;
        assert.deepEqual(preparing.caseSourceIdentity, { dev: String(sourceStat.dev), ino: String(sourceStat.ino) });
        assert.match(caseReserveToken, /^[a-f0-9-]{36}$/);
        const sentinel = caseReservation(preparing);
        assert.equal(sentinel.length, 61);
        const stage = records.filter((record) => record.type === 'CASE_STAGE1' && record.phase === phase);
        const hasMarker = point === 'after-marker' || point === 'after-leg';
        assert.deepEqual(stage, hasMarker ? [{ type: 'CASE_STAGE1', stepIndex: 1, phase, caseTempPath }] : []);
        let target = path.join(lane.mainDir, caseTempPath);
        const physicalBytes = point === 'after-marker' || point === 'after-fsync' ? sentinel
          : point === 'partial-write' ? sentinel.subarray(0, 17) : Buffer.alloc(0);
        assert.deepEqual(fs.readFileSync(target), physicalBytes);
        if (kind === 'retry') {
          t.mock.method(fs, 'openSync', (destination, flags, mode) => {
            const fd = open(destination, flags, mode);
            if (flags === 'wx' && path.basename(destination).startsWith(prefix)) {
              fs.closeSync(fd);
              interrupt();
            }
            return fd;
          });
          try {
            assert.throws(() => rollback(opts), (error) => error.code === 'ERR_ROLLBACK_INTERRUPTED' && error.cause?.code === 'EIO');
          } finally {
            t.mock.restoreAll();
          }
          records = journal(file);
          const replacement = records.at(-1);
          assert.equal(replacement.type, 'ROLLBACK_PREPARING');
          assert.notEqual(replacement.caseReserveToken, caseReserveToken);
          assert.notEqual(replacement.caseTempPath, caseTempPath);
          assert.equal(fs.existsSync(target), false);
          caseTempPath = replacement.caseTempPath;
          target = path.join(lane.mainDir, caseTempPath);
          assert.deepEqual(fs.readFileSync(target), Buffer.alloc(0));
          fs.writeFileSync(target, caseReservation(replacement));
        }
        let foreignIdentity;
        const replacementBytes = kind === 'foreign-prefix' ? Buffer.from('_') : Buffer.alloc(0);
        if (kind === 'foreign-prefix' || kind === 'foreign-empty') {
          const replacement = path.join(lane.laneDir, 'owner-replacement');
          fs.writeFileSync(replacement, replacementBytes, { flag: 'wx' });
          const { dev, ino } = fs.lstatSync(replacement, { bigint: true });
          foreignIdentity = { dev, ino };
          assert.notDeepEqual(foreignIdentity, { dev: sourceStat.dev, ino: sourceStat.ino });
          fs.unlinkSync(target);
          fs.renameSync(replacement, target);
        }
        if (kind !== 'intermediate') fs.unlinkSync(mainPath);
        assert.deepEqual(fs.readdirSync(lane.mainDir), [caseTempPath]);
        if (kind === 'foreign') fs.writeFileSync(target, 'foreign bytes');
        if (kind === 'junction') {
          fs.unlinkSync(target);
          fs.symlinkSync(lane.laneDir, target, 'junction');
        }
        const tempSpelling = kind === 'wrong-casing' ? caseTempPath.toUpperCase() : caseTempPath;
        if (kind === 'wrong-casing') fs.renameSync(target, path.join(lane.mainDir, tempSpelling));
        if (foreignIdentity || ['foreign', 'junction', 'wrong-casing', 'truncated'].includes(kind)) {
          assert.throws(() => rollback(opts), (error) => error.code === 'ERR_ROLLBACK_INTERRUPTED' &&
            error.cause?.code === 'ERR_FS_UNSAFE_PATH' && error.cause.path === caseTempPath);
          assert.deepEqual(fs.readdirSync(lane.mainDir), [tempSpelling]);
          if (kind === 'foreign') assert.equal(fs.readFileSync(target, 'utf8'), 'foreign bytes');
          if (kind === 'wrong-casing') assert.deepEqual(fs.readFileSync(target), sentinel);
          if (kind === 'truncated') assert.deepEqual(fs.readFileSync(target), physicalBytes);
          if (foreignIdentity) {
            const { dev, ino } = fs.lstatSync(target, { bigint: true });
            assert.deepEqual({ dev, ino }, foreignIdentity);
            assert.deepEqual(fs.readFileSync(target), replacementBytes);
            assert.equal(fs.existsSync(path.join(lane.mainDir, 'old.txt')), false);
          }
          if (kind === 'junction') {
            assert.ok(fs.lstatSync(target).isSymbolicLink());
            assert.equal(fs.realpathSync.native(target), fs.realpathSync.native(lane.laneDir));
            assert.deepEqual(get(lane.laneDir, 'Old.txt'), Buffer.alloc(0));
          }
          assert.deepEqual(journal(file), records);
          assert.throws(() => assertNoPendingIntegration(next), { code: 'ERR_INTEGRATION_INTERRUPTED', runId: opts.runId });
          return;
        }
        const recovered = kind === 'intermediate';
        if (recovered) {
          const original = path.join(lane.laneDir, 'case-source');
          const replacement = path.join(lane.laneDir, 'owner-replacement');
          fs.writeFileSync(replacement, '', { flag: 'wx' });
          const close = fs.closeSync;
          let reads = 0;
          let sourceFd;
          t.mock.method(fs, 'openSync', (file, flags, mode) => {
            const fd = open(file, flags, mode);
            if (file === target && ++reads === 2) sourceFd = fd;
            return fd;
          });
          t.mock.method(fs, 'closeSync', (fd) => {
            close(fd);
            if (fd !== sourceFd) return;
            sourceFd = undefined;
            rename(target, original);
            rename(replacement, target);
          });
          try {
            assert.throws(() => rollback(opts), (error) => error.code === 'ERR_ROLLBACK_INTERRUPTED' &&
              error.cause?.code === 'ERR_FS_UNSAFE_PATH' && error.cause.path === caseTempPath);
          } finally {
            t.mock.restoreAll();
          }
          assert.deepEqual(fs.readdirSync(lane.mainDir), [caseTempPath]);
          assert.deepEqual(fs.readFileSync(target), Buffer.alloc(0));
          assert.ok(!journal(file).some(({ type }) => type === 'RUN_ROLLED_BACK'));
          assert.throws(() => assertNoPendingIntegration(next), { code: 'ERR_INTEGRATION_INTERRUPTED', runId: opts.runId });
          fs.unlinkSync(target);
          rename(original, target);
        }
        const result = rollback(opts);
        assert.equal(result.status, recovered ? 'COMPLETED' : 'COMPLETED_WITH_SKIPS');
        assert.equal(result.results[0].status, recovered ? 'ROLLED_BACK' : 'SKIPPED_OWNER_MODIFIED');
        assert.deepEqual(fs.readdirSync(lane.mainDir), recovered ? ['old.txt'] : []);
        if (recovered) assert.deepEqual(get(lane.mainDir, 'old.txt'), Buffer.alloc(0));
        assert.equal(journal(file).at(-1).type, 'RUN_ROLLED_BACK');
        assert.doesNotThrow(() => assertNoPendingIntegration(next));
      });
    }
  }
});

test('Ca 24.4 F-05 từ chối token, định danh và mốc CASE_STAGE1 sai hợp đồng', { skip: !windows }, async (t) => {
  const { computeThreeWayPlan: compute, executeThreeWayIntegration: execute, rollbackIntegrationRun: rollback,
    assertNoPendingIntegration } = await integrationApi(t);
  const lane = await snapshot(t, { 'old.txt': '' });
  fs.renameSync(path.join(lane.laneDir, 'old.txt'), path.join(lane.laneDir, 'Old.txt'));
  const opts = { ...lane, runId: 'case-journal-validation', plan: compute(lane.planOptions) };
  const next = { ...opts, runId: 'next-run' };
  const { journalPath } = execute(opts);
  assert.equal(rollback(opts).results[0].status, 'ROLLED_BACK');
  const valid = journal(journalPath);
  const apply = valid.findIndex(({ type }) => type === 'PREPARING');
  const undo = valid.findIndex(({ type }) => type === 'ROLLBACK_PREPARING');
  const cases = [
    ['missing apply token', apply, { caseReserveToken: undefined }],
    ['invalid rollback token', undo, { caseReserveToken: '../invalid' }],
    ['reused token', undo, { caseReserveToken: valid[apply].caseReserveToken }],
    ['missing apply identity', apply, { caseSourceIdentity: undefined }],
    ['empty rollback dev', undo, { caseSourceIdentity: { ...valid[undo].caseSourceIdentity, dev: '' } }],
    ['non-string rollback ino', undo, { caseSourceIdentity: { ...valid[undo].caseSourceIdentity, ino: 0 } }],
    ['wrong step', apply + 1, { stepIndex: 2 }],
    ['wrong phase', apply + 1, { phase: 'rollback' }],
    ['wrong temp', undo + 1, { caseTempPath: valid[apply].caseTempPath }],
    ['duplicate marker', undo + 1, {}],
    ['marker after apply terminal', apply + 1, {}],
    ['marker after rollback terminal', undo + 1, {}],
  ];
  for (const [name, index, changes] of cases) {
    await t.test(name, () => {
      const records = structuredClone(valid);
      if (name.startsWith('marker after')) {
        const [record] = records.splice(index, 1);
        records.splice(index + 1, 0, record);
      } else if (name === 'duplicate marker') {
        records.splice(index, 0, records[index]);
      } else {
        Object.assign(records[index], changes);
      }
      const bytes = records.map((record) => JSON.stringify(record) + '\n').join('');
      fs.writeFileSync(journalPath, bytes);
      assert.throws(() => rollback(opts), { code: 'ERR_ROLLBACK_JOURNAL_INVALID' });
      assert.throws(() => assertNoPendingIntegration(next), { code: 'ERR_ROLLBACK_JOURNAL_INVALID' });
      assert.deepEqual(fs.readdirSync(lane.mainDir), ['old.txt']);
      assert.deepEqual(get(lane.mainDir, 'old.txt'), Buffer.alloc(0));
      assert.equal(fs.readFileSync(journalPath, 'utf8'), bytes);
    });
  }
});

test('Ca 24.5 retry và atomic write cùng volume', async (t) => {
  const { retryOnTransientFsError: retry, atomicWriteFileSameVolume: write } =
    await api(t, 'fs_safe', ['retryOnTransientFsError', 'atomicWriteFileSameVolume']);
  const dir = temp(t);
  const target = path.join(dir, 'main');
  put(dir, 'main', 'old');
  const calls = ['EBUSY', 'EPERM', 'EACCES'];
  let count = 0;
  assert.equal(retry(() => {
    if (count < calls.length) throw Object.assign(new Error(), { code: calls[count++] });
    return ++count;
  }, { baseDelayMs: 0 }), 4);
  for (const code of ['EPERM', 'EXDEV']) {
    let attempts = 0;
    assert.throws(() => retry(() => { attempts++; throw Object.assign(new Error(), { code }); },
      { baseDelayMs: 0 }), { code });
    assert.equal(attempts, code === 'EPERM' ? 5 : 1);
  }
  const order = [];
  const fsync = fs.fsyncSync;
  t.mock.method(fs, 'fsyncSync', (fd) => { order.push('fsync'); return fsync(fd); });
  t.mock.method(fs, 'renameSync', (source, dest) => {
    order.push('rename');
    assert.equal(path.dirname(source), path.dirname(dest));
    assert.match(path.basename(source), /^\.ah_tmp__/);
    throw Object.assign(new Error(), { code: 'EXDEV' });
  });
  assert.throws(() => write(target, 'new'), { code: 'EXDEV' });
  assert.deepEqual(order, ['fsync', 'rename']);
  assert.deepEqual(fs.readdirSync(dir), ['main']);
  assert.equal(readHash(dir, 'main'), hash('old'));
});

test('Ca 24.7 Owner lưu sau PREPARING và trong retry backoff', async (t) => {
  const { computeThreeWayPlan: compute, executeThreeWayIntegration: execute } = await integrationApi(t);
  for (const variant of ['staging', 'retry', 'delete', 'add']) {
    const rel = 'same.txt';
    const lane = await snapshot(t, variant === 'add' ? {} : { [rel]: 'B' });
    const target = path.join(lane.mainDir, rel);
    if (variant === 'delete') fs.unlinkSync(path.join(lane.laneDir, rel));
    else put(lane.laneDir, rel, 'L');
    const plan = compute(lane.planOptions);
    assert.equal(plan.entries[0].action, variant === 'delete' ? 'APPLY_DELETE' : 'APPLY_WRITE');
    const write = fs.writeSync;
    const rename = fs.renameSync;
    const wait = Atomics.wait;
    let saved = false;
    let pendingPreparing = false;
    const save = () => { saved = true; put(lane.mainDir, rel, 'Owner ' + variant); };
    const fsync = fs.fsyncSync;
    t.mock.method(fs, 'writeSync', (fd, data, ...args) => {
      const result = write(fd, data, ...args);
      if (String(data).includes('"type":"PREPARING"')) pendingPreparing = true;
      return result;
    });
    t.mock.method(fs, 'fsyncSync', (fd) => {
      fsync(fd);
      if (pendingPreparing && variant !== 'retry' && !saved) save();
    });
    if (variant === 'retry') {
      t.mock.method(fs, 'renameSync', (source, dest) => {
        if (dest === target && !saved) throw Object.assign(new Error(), { code: 'EBUSY' });
        return rename(source, dest);
      });
      t.mock.method(Atomics, 'wait', (...args) => { if (!saved) save(); return wait(...args); });
    }
    let result;
    try {
      result = execute({ ...lane, runId: variant, plan });
    } finally {
      t.mock.restoreAll();
    }
    assert.equal(saved, true);
    assert.equal(result.results[0].status, 'CONFLICT_LATE_DRIFT');
    const ownerHash = hash('Owner ' + variant);
    assert.equal(readHash(lane.mainDir, rel), ownerHash);
    assert.equal(readHash(result.results[0].artifactDir, 'M'), ownerHash);
    assert.equal(journal(result.journalPath).some((record) => record.type === 'APPLIED'), false);
    t.diagnostic(variant + ' Owner SHA-256 ' + ownerHash);
  }
});

async function crashFixture(t, runId, editOwner) {
  const { computeThreeWayPlan: compute, rollbackIntegrationRun: rollback } = await integrationApi(t);
  const names = Array.from({ length: 10 }, (_, i) => String(i + 1).padStart(2, '0') + '.txt');
  const lane = await snapshot(t, Object.fromEntries(names.map((name) => [name, 'B ' + name])));
  for (const name of names) put(lane.laneDir, name, 'L ' + name);
  const plan = compute(lane.planOptions);
  const { dataDir, projectHash, laneDir, mainDir } = lane;
  const options = { dataDir, projectHash, laneDir, mainDir, runId, plan };
  const url = new URL('three_way_sync.mjs', coreUrl).href;
  const child = runNode(['--input-type=module', '-e',
    "import { executeThreeWayIntegration as run } from " + JSON.stringify(url) +
    "; run({ ...JSON.parse(process.argv[1]), faultInjector(step) { if (step === 3) process.exit(73); } });",
    JSON.stringify(options)]);
  assert.ifError(child.error);
  assert.equal(child.status, 73, child.stderr);
  const hashes = () => names.map((name) => readHash(mainDir, name));
  assert.deepEqual(hashes(), names.map((name, i) => hash((i < 3 ? 'L ' : 'B ') + name)));
  const journalPath = path.join(dataDir, 'projects', projectHash, 'rollback', runId, 'journal.jsonl');
  const records = journal(journalPath);
  assert.deepEqual(records.map((r) => [r.type, r.stepIndex ?? null]), [
    ['BEGIN', null], ['RUN_STARTED', null],
    ['PREPARING', 1], ['APPLIED', 1], ['PREPARING', 2], ['APPLIED', 2], ['PREPARING', 3],
  ]);
  t.diagnostic('WAL ' + JSON.stringify(records.slice(1)));
  if (editOwner) put(mainDir, names[1], 'Owner after crash');
  t.diagnostic('before rollback SHA-256 ' + JSON.stringify(hashes()));
  const rolled = rollback(options);
  assert.deepEqual(rolled.results.map((r) => [r.stepIndex, r.status]),
    [[3, 'ROLLED_BACK'], [2, editOwner ? 'SKIPPED_OWNER_MODIFIED' : 'ROLLED_BACK'], [1, 'ROLLED_BACK']]);
  assert.equal(rolled.status, editOwner ? 'COMPLETED_WITH_SKIPS' : 'COMPLETED');
  assert.deepEqual(hashes(), names.map((name, i) => hash(editOwner && i === 1 ? 'Owner after crash' : 'B ' + name)));
  assert.deepEqual(fs.readdirSync(mainDir).sort(), names);
  t.diagnostic('after rollback SHA-256 ' + JSON.stringify(hashes()));
  assert.deepEqual(rollback(options).results.map((r) => r.status),
    ['ALREADY_ROLLED_BACK', editOwner ? 'SKIPPED_OWNER_MODIFIED' : 'ALREADY_ROLLED_BACK', 'ALREADY_ROLLED_BACK']);
}

test('Ca 24.8 crash thực file 3/10 và một lần gọi rollback', (t) => crashFixture(t, 'crash', false));
test('Ca 24.9 crash thực file 3/10 và giữ file Owner sửa sau crash', (t) => crashFixture(t, 'owner', true));

test('Ca 24.9 tiếp tục rollback với temp phục hồi ghi dở đã đăng ký trong WAL', async (t) => {
  const { computeThreeWayPlan: compute, executeThreeWayIntegration: execute, rollbackIntegrationRun: rollback } =
    await integrationApi(t);
  const rel = 'nested/file.txt';
  const preimage = Buffer.from('original preimage');
  const lane = await snapshot(t, { [rel]: preimage });
  put(lane.laneDir, rel, 'postimage');
  const opts = { ...lane, runId: 'partial-rollback-temp', plan: compute(lane.planOptions) };
  const { journalPath } = execute(opts);
  const open = fs.openSync;
  const write = fs.writeSync;
  const sync = fs.fsyncSync;
  const unlink = fs.unlinkSync;
  let tempPath;
  let tempFd;
  let walSynced = false;
  t.mock.method(fs, 'openSync', (file, flags, mode) => {
    const fd = open(file, flags, mode);
    if (flags === 'wx' && path.basename(file).startsWith('.ah_tmp__')) {
      const last = journal(journalPath).at(-1);
      assert.equal(last.type, 'ROLLBACK_PREPARING');
      tempPath = file;
      tempFd = fd;
      assert.equal(file, path.join(lane.mainDir, last.writeTempPath));
    }
    return fd;
  });
  t.mock.method(fs, 'fsyncSync', (fd) => {
    sync(fd);
    if (tempFd !== undefined && fd !== tempFd && journal(journalPath).at(-1).type === 'ROLLBACK_TEMP_CREATED') {
      walSynced = true;
    }
  });
  t.mock.method(fs, 'writeSync', (fd, ...args) => {
    if (fd !== tempFd) return write(fd, ...args);
    assert.equal(walSynced, true);
    const stat = fs.fstatSync(fd, { bigint: true });
    const record = journal(journalPath).at(-1);
    assert.equal(record.type, 'ROLLBACK_TEMP_CREATED');
    assert.deepEqual([record.dev, record.ino], [String(stat.dev), String(stat.ino)]);
    assert.equal(record.path, rel);
    assert.equal(path.join(lane.mainDir, record.writeTempPath), tempPath);
    write(fd, preimage.subarray(0, 4));
    throw Object.assign(new Error('interrupted preimage write'), { code: 'EIO' });
  });
  t.mock.method(fs, 'unlinkSync', (file) => {
    if (file === tempPath) throw Object.assign(new Error('interrupted cleanup'), { code: 'EIO' });
    return unlink(file);
  });
  try {
    assert.throws(() => rollback(opts), (error) =>
      error.code === 'ERR_ROLLBACK_INTERRUPTED' && error.cause?.code === 'EIO');
  } finally {
    t.mock.restoreAll();
  }
  assert.deepEqual(fs.readFileSync(tempPath), preimage.subarray(0, 4));
  assert.equal(readHash(lane.mainDir, rel), hash('postimage'));
  const elsewhere = path.join(lane.root, 'unrelated');
  const saved = path.join(lane.root, 'original-temp');
  put(elsewhere, 'keep.txt', 'unrelated');
  fs.renameSync(tempPath, saved);
  fs.symlinkSync(elsewhere, tempPath, windows ? 'junction' : 'dir');
  assert.throws(() => rollback(opts), { code: 'ERR_ROLLBACK_INTERRUPTED' });
  assert.ok(fs.lstatSync(tempPath).isSymbolicLink());
  assert.equal(readHash(elsewhere, 'keep.txt'), hash('unrelated'));
  assert.equal(readHash(lane.mainDir, rel), hash('postimage'));
  fs.unlinkSync(tempPath);
  const foreign = Buffer.from('unrelated bytes');
  fs.writeFileSync(tempPath, foreign, { flag: 'wx' });
  assert.throws(() => rollback(opts), { code: 'ERR_ROLLBACK_INTERRUPTED' });
  assert.deepEqual(fs.readFileSync(tempPath), foreign);
  assert.equal(readHash(lane.mainDir, rel), hash('postimage'));
  assert.equal(journal(journalPath).at(-1).type, 'ROLLBACK_TEMP_CREATED');
  fs.unlinkSync(tempPath);
  fs.renameSync(saved, tempPath);
  assert.equal(rollback(opts).results[0].status, 'ROLLED_BACK');
  assert.equal(readHash(lane.mainDir, rel), hash(preimage));
  assert.deepEqual(fs.readdirSync(path.dirname(tempPath)), ['file.txt']);
  assert.equal(rollback(opts).results[0].status, 'ALREADY_ROLLED_BACK');
  const intents = journal(journalPath).filter((record) => record.type === 'ROLLBACK_PREPARING');
  assert.equal(intents.length, 2);
  assert.notEqual(intents[0].writeTempPath, intents[1].writeTempPath);
  assert.deepEqual({ ...intents[0], writeTempPath: intents[1].writeTempPath }, intents[1]);
});

test('Ca 24.8 chặn run mới sau APPLIED bền và trước PREPARING kế tiếp', async (t) => {
  const { assertNoPendingIntegration, computeThreeWayPlan: compute, executeThreeWayIntegration: execute,
    rollbackIntegrationRun: rollback } = await integrationApi(t);
  const lane = await snapshot(t, { 'first.txt': 'B1', 'next.txt': 'B2' });
  put(lane.laneDir, 'first.txt', 'L1');
  put(lane.laneDir, 'next.txt', 'L2');
  const opts = { ...lane, runId: 'between-applied-and-preparing', plan: compute(lane.planOptions) };
  const next = { ...opts, runId: 'next-run' };
  const write = fs.writeSync;
  const sync = fs.fsyncSync;
  let appliedFd;
  let journalPath;
  t.mock.method(fs, 'writeSync', (fd, data, ...args) => {
    const written = write(fd, data, ...args);
    if (String(data).includes('"type":"APPLIED"')) appliedFd = fd;
    return written;
  });
  t.mock.method(fs, 'fsyncSync', (fd) => {
    sync(fd);
    if (fd === appliedFd) throw Object.assign(new Error('interrupted after durable APPLIED'), { code: 'EIO' });
  });
  try {
    assert.throws(() => execute(opts), (error) => {
      journalPath = error.journalPath;
      return error.code === 'ERR_INTEGRATION_INTERRUPTED' && error.cause?.code === 'EIO';
    });
  } finally {
    t.mock.restoreAll();
  }
  const records = journal(journalPath);
  assert.equal(records.at(-1).type, 'APPLIED');
  assert.deepEqual(records.filter(({ type }) => type === 'PREPARING').map(({ path }) => path), ['first.txt']);
  assert.equal(readHash(lane.mainDir, 'first.txt'), hash('L1'));
  assert.equal(readHash(lane.mainDir, 'next.txt'), hash('B2'));
  assert.throws(() => execute(next), { code: 'ERR_INTEGRATION_INTERRUPTED', runId: opts.runId, journalPath });
  assert.equal(readHash(lane.mainDir, 'next.txt'), hash('B2'));
  assert.deepEqual(rollback(opts).results.map(({ status }) => status), ['ROLLED_BACK']);
  assert.equal(readHash(lane.mainDir, 'first.txt'), hash('B1'));
  const closedRecords = journal(journalPath);
  assert.equal(closedRecords.at(-1).type, 'RUN_ROLLED_BACK');
  fs.writeFileSync(journalPath, closedRecords.slice(0, -1).map((record) => JSON.stringify(record) + '\n').join('') +
    '{"type":"RUN_ROLLED');
  assert.throws(() => execute(next), { code: 'ERR_INTEGRATION_INTERRUPTED', runId: opts.runId, journalPath });
  assert.deepEqual(rollback(opts).results.map(({ status }) => status), ['ALREADY_ROLLED_BACK']);
  assert.deepEqual(journal(journalPath), closedRecords);
  const completed = execute(next);
  const completeRecords = journal(completed.journalPath);
  assert.deepEqual(completeRecords[1], { type: 'RUN_STARTED', plannedSteps: 2 });
  assert.equal(completeRecords.at(-1).type, 'RUN_COMPLETED');
  assert.doesNotThrow(() => assertNoPendingIntegration({ ...opts, runId: 'after-completed' }));
});

test('Ca 24.9 WAL hỏng, tail dở, tạo/xóa file và PREPARING chưa mutation', async (t) => {
  const { computeThreeWayPlan: compute, executeThreeWayIntegration: execute, rollbackIntegrationRun: rollback,
    openIntegrationJournal: open } = await integrationApi(t);
  const lane = await snapshot(t, { 'delete.txt': 'B', 'keep.txt': 'B' });
  fs.unlinkSync(path.join(lane.laneDir, 'delete.txt'));
  put(lane.laneDir, 'dir/deep/add.txt', 'L');
  const opts = { ...lane, runId: 'repair', plan: compute(lane.planOptions) };
  const { journalPath } = execute(opts);
  const pre = path.join(path.dirname(journalPath), 'preimages', '1.bin');
  fs.writeFileSync(pre, 'damaged');
  assert.throws(() => rollback(opts), { code: 'ERR_ROLLBACK_JOURNAL_INVALID' });
  assert.equal(fs.existsSync(path.join(lane.mainDir, 'delete.txt')), false);
  assert.equal(readHash(lane.mainDir, 'dir/deep/add.txt'), hash('L'));
  fs.writeFileSync(pre, 'B');
  fs.appendFileSync(journalPath, '{"partial"');
  assert.deepEqual(rollback(opts).results.map((r) => r.status), ['ROLLED_BACK', 'ROLLED_BACK']);
  assert.equal(readHash(lane.mainDir, 'delete.txt'), hash('B'));
  assert.equal(fs.existsSync(path.join(lane.mainDir, 'dir')), false);
  const pending = { ...opts, runId: 'pending' };
  const wal = open(pending);
  try {
    const preimagePath = wal.storePreimage(1, Buffer.from('B'));
    const rawSha256 = hash('B');
    wal.append({
      type: 'PREPARING', stepIndex: 1, path: 'keep.txt', action: 'APPLY_DELETE',
      before: { path: 'keep.txt', rawSha256 }, intended: { path: null, rawSha256: null }, existed: true,
      preimagePath, preimageSha256: rawSha256, preimageMode: windows ? null : fs.statSync(path.join(lane.mainDir, 'keep.txt')).mode & 0o7777,
      writeTempPath: null, caseTempPath: null, intermediate: [],
    });
  } finally {
    wal.close();
  }
  assert.equal(rollback(pending).results[0].status, 'NOT_APPLIED');
});

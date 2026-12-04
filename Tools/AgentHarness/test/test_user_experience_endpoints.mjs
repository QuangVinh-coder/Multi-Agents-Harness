import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fileSystem from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import filePath from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createHarnessServer } from '../src/server.mjs';
import { loadFrontendDistribution } from '../src/controllers/frontend_distribution.mjs';

const agentNames = ['codex', 'antigravity', 'claude'];
const resetAtUtc = '2030-01-01T00:00:00.000Z';
const quota = { remainingPct: 62, resetAtUtc };

/**
 * Tìm file chính sách model bằng cách đi ngược từ thư mục của bài test.
 * @returns {string} Đường dẫn tới model-policy.json.
 * @throws {Error} Nếu không tìm thấy cấu hình trước khi tới gốc ổ đĩa.
 */
function policyPath() {
  let dir = filePath.dirname(fileURLToPath(import.meta.url));
  while (true) {
    const candidate = filePath.join(dir, '.agents', 'config', 'model-policy.json');
    if (fileSystem.existsSync(candidate)) return candidate;
    const parent = filePath.dirname(dir);
    if (dir === parent) throw new Error('Fixture model policy is unavailable');
    dir = parent;
  }
}

/**
 * Gửi yêu cầu HTTP tới loopback và giải mã body theo Content-Type.
 * @param {number} port Cổng tạm của server fixture.
 * @param {string} pathname Đường dẫn yêu cầu.
 * @param {Object} options Body, Host, token và agent tùy chọn.
 * @returns {Promise<Object>} Mã trạng thái, header, loại nội dung và body.
 * @throws {Error} Nếu kết nối lỗi hoặc JSON phản hồi không hợp lệ.
 */
function request(port, pathname, { body, host = 'localhost', token, agent } = {}) {
  return new Promise((resolve, reject) => {
    // Kết nối luôn tới loopback. Ca kiểm Remote tự truyền Host để kiểm quyết định của server.
    const headers = { Host: host, 'Content-Type': 'application/json' };
    if (token) headers.Authorization = 'Bearer ' + token;
    const method = body === undefined ? 'GET' : 'POST';
    const req = http.request({
      hostname: '127.0.0.1', port, path: pathname, method, headers,
      signal: AbortSignal.timeout(5000),
      ...(agent !== undefined ? { agent } : {}),
    }, (res) => {
      res.setEncoding('utf8');
      let content = '';
      res.on('data', (chunk) => { content += chunk; });
      res.on('error', reject);
      res.on('end', () => {
        try {
          const contentType = res.headers['content-type'] ?? '';
          const body = contentType.startsWith('application/json') ? JSON.parse(content) : content;
          resolve({ status: res.statusCode, headers: res.headers, contentType, body });
        }
        catch (error) { reject(error); }
      });
    });
    req.on('error', reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

/**
 * Dựng server thử nghiệm, đăng nhập và dọn thư mục sau khi test kết thúc.
 * @param {Object} t Ngữ cảnh test dùng để đăng ký bước dọn dẹp.
 * @param {Function} options Tạo cấu hình tùy chọn từ các thư mục fixture.
 * @returns {Promise<Object>} Server, route đã đăng nhập và các đường dẫn fixture.
 */
async function fixture(t, options = () => ({})) {
  const scratchRoot = process.env.HARNESS_UX_TEST_TEMP ?? os.tmpdir();
  const base = fileSystem.mkdtempSync(filePath.join(scratchRoot, 'ah-m33-ux-'));
  let app;
  t.after(async () => {
    await app?.close();
    assert.equal(filePath.dirname(filePath.resolve(base)), filePath.resolve(scratchRoot));
    fileSystem.rmSync(base, { recursive: true, force: true, maxRetries: 5 });
  });
  const repoRoot = filePath.join(base, 'project');
  const dataDir = filePath.join(base, 'data');
  const authRoot = filePath.join(dataDir, 'profiles');
  fileSystem.mkdirSync(repoRoot);
  fileSystem.mkdirSync(authRoot, { recursive: true });
  const password = randomUUID();
  const config = { repoRoot, dataDir, expectedPassword: password, ...options({ base, repoRoot, dataDir, authRoot }) };
  /**
   * Khởi động server trên cổng tạm, đăng nhập rồi trả route có token.
   * @returns {Promise<Object>} Server, cổng, token và hàm gọi API đã đăng nhập.
   * @throws {Error} Nếu server không mở được hoặc fixture không thể đăng nhập.
   */
  async function start() {
    app = createHarnessServer(config);
    const ready = once(app.server, 'listening');
    app.server.listen(0, '127.0.0.1');
    await ready;
    const { port } = app.server.address();
    const login = await request(port, '/api/auth/login', { body: { username: 'owner', password } });
    assert.equal(login.status, 200);
    const token = login.body.token;
    assert.ok(token);
    /** Gửi yêu cầu tới cổng fixture với Bearer token đã đăng nhập. */
    const route = (pathname, opts) => request(port, pathname, { token, ...opts });
    return { app, port, token, route };
  }
  /**
   * Khởi động lại server nhưng giữ thư mục dữ liệu để kiểm tra dữ liệu đã lưu.
   * @returns {Promise<Object>} Server mới cùng route có token mới.
   */
  async function restart() {
    await app.close();
    return start();
  }
  /** Mở kết nối SQLite tới cơ sở dữ liệu của fixture. */
  const openDb = () => {
    const db = new DatabaseSync(filePath.join(dataDir, 'harness_state.db'));
    return db;
  };
  return { ...await start(), base, repoRoot, dataDir, authRoot, password, restart, openDb };
}

test('AC-UX-05 global core inheritance is read-only and project-scoped', async (t) => {
  const f = await fixture(t, ({ base }) => {
    const userGlobalSkillsDir = filePath.join(base, 'global');
    for (const name of ['review-notes', 'unity-foreign', 'fusion-authority-implementation']) {
      const dir = filePath.join(userGlobalSkillsDir, name);
      fileSystem.mkdirSync(dir, { recursive: true });
      fileSystem.writeFileSync(filePath.join(dir, 'SKILL.md'), 'Fixture skill');
    }
    return { userGlobalSkillsDir };
  });
  const endpoint = '/api/project/rules-and-skills/merged';
  const initial = await f.route(endpoint);
  assert.equal(initial.status, 200);
  assert.ok(initial.body.globalCore.rules.length > 0);
  assert.ok(initial.body.globalCore.skills.some((skill) => skill.name === 'review-notes' && skill.source === 'USER_GLOBAL'));
  assert.deepEqual(initial.body.projectLocal, { rules: [], skills: [] });
  const globalNames = [...initial.body.merged.rules, ...initial.body.merged.skills].map(({ name }) => name);
  assert.equal(globalNames.some((name) => /unity|fusion|plastic/i.test(name)), false);
  assert.deepEqual(fileSystem.readdirSync(f.repoRoot), []);

  const other = filePath.join(f.base, 'other');
  const rules = filePath.join(other, '.agents', 'rules');
  const skill = filePath.join(other, '.agents', 'skills', 'agent-plan');
  fileSystem.mkdirSync(rules, { recursive: true });
  fileSystem.mkdirSync(skill, { recursive: true });
  const ruleFile = filePath.join(rules, 'Secure-Coding.md');
  fileSystem.writeFileSync(ruleFile, 'project-owned rule');
  fileSystem.writeFileSync(filePath.join(skill, 'SKILL.md'), 'project-owned skill');
  const suffix = '?projectPath=' + encodeURIComponent(other);
  const merged = (await f.route(endpoint + suffix)).body;
  assert.deepEqual(merged.overlapRules, ['secure-coding.md']);
  assert.deepEqual(merged.overlapSkills, ['agent-plan']);
  assert.deepEqual(merged.merged.rules.filter((entry) => entry.overlap).map((entry) => entry.key),
    ['core/secure-coding.md', 'project/Secure-Coding.md']);
  assert.deepEqual(merged.merged.skills.filter((entry) => entry.overlap).map((entry) => entry.key),
    ['core/agent-plan', 'project/agent-plan']);
  assert.equal(merged.conflictPolicy, 'KEEP_BOTH_PROJECT_PRECEDENCE_FOR_DOMAIN');
  assert.equal((await f.route('/api/project/rules-and-skills/inheritance',
    { body: { projectPath: other, inheritGlobalCore: false } })).status, 200);
  const local = (await f.route(endpoint + suffix)).body;
  assert.deepEqual(local.merged, local.projectLocal);
  assert.deepEqual(local.overlapRules, []);
  assert.deepEqual(local.overlapSkills, []);
  assert.equal((await f.route(endpoint)).body.inheritGlobalCore, true);
  assert.equal(fileSystem.readFileSync(ruleFile, 'utf8'), 'project-owned rule');
  assert.equal(fileSystem.readFileSync(filePath.join(skill, 'SKILL.md'), 'utf8'), 'project-owned skill');
  assert.equal((await f.route(endpoint, { token: null })).status, 401);
  const legacy = (await f.route('/api/project/rules-and-skills')).body;
  assert.equal(legacy.rulesCount, 0);
  assert.equal(legacy.skillsCount, 0);
});

/**
 * Đọc bit dữ liệu theo đường quét QR rồi ghép từng nhóm thành byte.
 * @param {boolean[][]} modules Ma trận ô sáng/tối của mã QR.
 * @returns {number[]} Các byte được đọc theo thứ tự trong mã.
 */
function readQrCodewords(modules) {
  const size = modules.length;
  /** Nhận diện các ô dành cho dấu định vị, đường timing và căn chỉnh. */
  const reserved = (x, y) => x === 6 || y === 6 ||
    x <= 8 && y <= 8 || x >= size - 8 && y <= 8 || x <= 8 && y >= size - 8 ||
    size > 21 && Math.abs(x - (size - 7)) <= 2 && Math.abs(y - (size - 7)) <= 2;
  const bits = [];
  let pair = 0;
  for (let right = size - 1; right > 0; right -= 2, pair++) {
    if (right === 6) right--;
    for (let row = 0; row < size; row++) {
      const y = pair % 2 === 0 ? size - 1 - row : row;
      for (let x = right; x >= right - 1; x--) {
        if (!reserved(x, y)) bits.push(Number(modules[y][x] !== ((x + y) % 2 === 0)));
      }
    }
  }
  const codewords = [];
  for (let i = 0; i + 7 < bits.length; i += 8) {
    codewords.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  }
  return codewords;
}

/**
 * Kiểm tra payload UTF-8 và dữ liệu sửa lỗi Reed–Solomon trong ma trận QR.
 * @param {boolean[][]} modules Ma trận QR cần kiểm tra.
 * @param {string} text Nội dung UTF-8 phải đọc được từ mã.
 * @returns {void} Hoàn tất khi payload và mọi syndrome đều hợp lệ.
 * @throws {AssertionError} Nếu dữ liệu hoặc phần sửa lỗi không khớp.
 */
function verifyQrPayload(modules, text) {
  const codewords = readQrCodewords(modules);
  const eccCounts = { 21: 7, 25: 10, 29: 15, 33: 20 };
  const bits = codewords.map((byte) => byte.toString(2).padStart(8, '0')).join('');
  assert.equal(bits.slice(0, 4), '0100');
  const byteLength = parseInt(bits.slice(4, 12), 2);
  const decoded = Buffer.alloc(byteLength);
  for (let i = 0; i < byteLength; i++) decoded[i] = parseInt(bits.slice(12 + 8 * i, 20 + 8 * i), 2);
  assert.deepEqual(decoded, Buffer.from(text, 'utf8'));

  const exponent = [1];
  const logs = new Map([[1, 0]]);
  for (let i = 1; i < 255; i++) {
    const doubled = exponent[i - 1] << 1;
    const next = doubled > 255 ? doubled ^ 285 : doubled;
    exponent.push(next);
    logs.set(next, i);
  }
  for (let root = 0; root < eccCounts[modules.length]; root++) {
    const syndrome = codewords.reduce((sum, byte) => byte ^ (sum ? exponent[(logs.get(sum) + root) % 255] : 0), 0);
    assert.equal(syndrome, 0, 'QR Reed–Solomon syndrome ' + root);
  }
}

test('AC-UX-02 QR model encodes the bytes with valid finder and error correction data', async () => {
  const { buildQrSvgModel } = await import('../src/controllers/remote_access.mjs');
  for (const [value, expectedSize] of [['http://100.80.1.2:4790/', 25], ['Chọn thư mục', 21],
    ['x'.repeat(53), 29], ['x'.repeat(78), 33]]) {
    const { size, modules, pathData } = buildQrSvgModel(value);
    assert.equal(size, expectedSize);
    assert.equal(modules.length, size);
    assert.ok(modules.every((row) => row.length === size));
    for (const [left, top] of [[0, 0], [size - 7, 0], [0, size - 7]]) {
      for (let y = 0; y < 7; y++) for (let x = 0; x < 7; x++) {
        const radius = Math.max(Math.abs(x - 3), Math.abs(y - 3));
        assert.equal(modules[top + y][left + x], radius !== 2);
      }
    }
    assert.match(pathData, /^M \d+ \d+ h1v1h-1z(?: M \d+ \d+ h1v1h-1z)*$/);
    assert.doesNotMatch(pathData, /<script>/i);
    verifyQrPayload(modules, value);
  }
  assert.throws(() => buildQrSvgModel('ä'.repeat(40)), RangeError);
});

/** Trả địa chỉ mạng cố định để test Remote Access không phụ thuộc máy thật. */
const networkInterfaces = () => ({
  Wifi: [{ family: 'IPv4', address: '192.168.1.10', internal: false }],
  Tailscale: [{ family: 'IPv4', address: '100.80.1.2', internal: false }],
});

test('F-01/02 remote Host allowlist, QR login and companion socket lifecycle', async (t) => {
  const { app, route, token, openDb, dataDir, password } = await fixture(t, () => ({
    system: { networkInterfaces, allowedHosts: ['machine.example', '8.8.8.8'] },
  }));
  const endpoint = '/api/remote/web-access';
  assert.equal((await route('/api/state', { host: '100.80.1.2:4790' })).body.error, 'LOCAL_HOST_REQUIRED');
  assert.equal((await route('/api/state', { host: 'evil.com' })).status, 403);
  assert.equal((await route(endpoint)).body.enabled, false);
  assert.equal((await route(endpoint, { body: { enabled: true }, token: null })).status, 401);
  const on = await route(endpoint, { body: { enabled: true } });
  assert.equal(on.status, 200);
  assert.equal(on.body.bindScope, 'all_interfaces');
  assert.ok(on.body.qrSvg.pathData);
  const remote = new URL(on.body.preferredUrl);
  assert.equal(remote.hostname, '100.80.1.2');
  assert.deepEqual(on.body.tailscaleUrls, [remote.href.replace(/\/$/, '')]);
  assert.equal((await route(endpoint)).body.preferredUrl, on.body.preferredUrl);
  const remotePort = Number(remote.port);
  const ownerKey = fileSystem.readFileSync(filePath.join(dataDir, 'owner_local_secret.key'), 'utf8').trim();
  let remoteBearer;
  for (const address of ['localhost', '100.80.1.2', '192.168.1.10']) {
    const host = address + ':' + remotePort;
    for (const [pathname, contentType] of [['/', 'text/html'], ['/index.html', 'text/html'],
      ['/app.js', 'text/javascript'], ['/styles.css', 'text/css']]) {
      const asset = await request(remotePort, pathname, { host });
      assert.equal(asset.status, 200, pathname);
      assert.ok(asset.contentType.startsWith(contentType), pathname);
    }
    for (const pathname of ['/api/state', '/api/usage', '/api/project/rules-and-skills', '/api/health', '/api/auth/login',
      '/api/live/codex', '/api/live/agy-models', '/api/unknown', '/unknown']) {
      assert.equal((await request(remotePort, pathname, { host })).status, 401, pathname);
    }
    assert.equal((await request(remotePort, '/', { host, body: {} })).status, 401);
    for (const body of [{}, { username: 'owner', password }, { username: 'owner', password: randomUUID() }]) {
      assert.equal((await request(remotePort, '/api/auth/login', { host, body })).status, 401);
    }
    const login = await request(remotePort, '/api/auth/login', { host, body: { username: 'owner', password: ownerKey } });
    assert.equal(login.status, 200);
    assert.ok(login.body.token);
    remoteBearer = login.body.token;
    assert.equal((await request(remotePort, '/api/state', { host, token: login.body.token })).status, 200);
    assert.equal((await request(remotePort, '/api/state', { host, token })).status, 401);
    assert.equal((await route('/api/state', { host })).status, address === 'localhost' ? 200 : 401);
    assert.equal((await route('/api/state', { host, token: remoteBearer })).status, 200);
  }
  for (const host of ['machine.example', 'evil.example', '8.8.8.8']) {
    for (const result of [await request(remotePort, '/', { host }),
      await request(remotePort, '/api/auth/login', { host, body: { username: 'owner', password: ownerKey } }),
      await route('/api/state', { host })]) {
      assert.equal(result.status, 403, host);
      assert.equal(result.body.error, 'LOCAL_HOST_REQUIRED', host);
    }
  }
  const sessionDb = openDb();
  const remoteDigest = createHash('sha256').update(remoteBearer).digest('hex');
  try {
    sessionDb.prepare("UPDATE sessions SET role='OBSERVER' WHERE token=?").run(token);
    sessionDb.prepare(`UPDATE sessions SET role='OBSERVER' WHERE token='remote-session:' ||
      (SELECT token_id FROM remote_access_tokens WHERE token_sha256=?)`).run(remoteDigest);
    assert.equal((await route(endpoint)).status, 403);
    assert.equal((await request(remotePort, '/api/state', { token: remoteBearer })).status, 403);
  } finally {
    sessionDb.prepare("UPDATE sessions SET role='OWNER' WHERE token=?").run(token);
    sessionDb.close();
  }
  const openSocket = net.connect(remotePort, '127.0.0.1');
  t.after(() => openSocket.destroy());
  await once(openSocket, 'connect');
  const closedSocket = once(openSocket, 'close');
  assert.equal((await route(endpoint, { body: { enabled: false } })).body.enabled, false);
  await closedSocket;
  await assert.rejects(request(remotePort, '/api/state', { token }), { code: 'ECONNREFUSED' });
  assert.equal((await route('/api/state', { host: '100.80.1.2' })).status, 403);
  const second = await route(endpoint, { body: { enabled: true } });
  const secondPort = Number(new URL(second.body.preferredUrl).port);
  const secondLogin = await request(secondPort, '/api/auth/login', { body: { username: 'owner', password: ownerKey } });
  assert.equal(secondLogin.status, 200);
  assert.equal((await request(secondPort, endpoint, { token: secondLogin.body.token, body: { enabled: false } })).body.enabled, false);
  await assert.rejects(request(secondPort, '/api/state', { token }), { code: 'ECONNREFUSED' });
  const third = await route(endpoint, { body: { enabled: true } });
  await app.close();
  await assert.rejects(request(Number(new URL(third.body.preferredUrl).port), '/api/state', { token }),
    { code: 'ECONNREFUSED' });
  const { isAllowedRemoteHostHeader } = await import('../src/controllers/remote_access.mjs');
  const enabled = { remoteEnabled: true, allowedHosts: ['machine.example'] };
  for (const host of ['100.64.0.0', '100.127.255.255', '10.0.0.1', '172.16.0.1', '172.31.255.255']) {
    assert.equal(isAllowedRemoteHostHeader(host, enabled), true, host);
  }
  for (const host of ['100.63.255.255', '100.128.0.0', '172.32.0.0', '8.8.8.8', '010.1.1.1', '10.1.1.256',
    'machine.example:4790', 'machine.example.evil.com', 'localhost\n', '192.168.1.1\t', 'localhost:99999']) {
    assert.equal(isAllowedRemoteHostHeader(host, enabled), false, host);
  }
});

test('AC-MVC-04 serves the fixed view allowlist before Local and Remote login', async (t) => {
  const { port, route } = await fixture(t, () => ({ system: { networkInterfaces } }));
  const enabled = await route('/api/remote/web-access', { body: { enabled: true } });
  assert.equal(enabled.status, 200);
  const remote = new URL(enabled.body.preferredUrl);
  const assets = [
    ['/', 'text/html'], ['/index.html', 'text/html'],
    ['/styles.css', 'text/css'], ['/views/styles.css', 'text/css'],
    ['/app.js', 'text/javascript'], ['/views/app.js', 'text/javascript'],
    ['/views/workspace_view.js', 'text/javascript'], ['/views/panels.js', 'text/javascript'],
    ['/views/format_display.js', 'text/javascript'],
    ['/controllers/browser/workspace_controller.js', 'text/javascript'],
    ['/controllers/browser/chat_controller.js', 'text/javascript'],
  ];

  for (const [listener, listenerPort, host, denied] of [
    ['Local', port, 'localhost', { status: 404, error: 'NOT_FOUND' }],
    ['Remote', Number(remote.port), remote.host, { status: 401, error: 'UNAUTHORIZED' }],
  ]) {
    const bodies = new Map();
    for (const [pathname, contentType] of assets) {
      const label = `${listener} ${pathname}`;
      const asset = await request(listenerPort, pathname, { host });
      assert.equal(asset.status, 200, label);
      assert.equal(asset.contentType, `${contentType}; charset=utf-8`, label);
      assert.equal(asset.headers['cache-control'], 'no-store', label);
      assert.equal(asset.headers['x-content-type-options'], 'nosniff', label);
      assert.ok(asset.body.length, label);
      bodies.set(pathname, asset.body);
    }
    assert.equal(bodies.get('/'), bodies.get('/index.html'), listener);
    const distribution = loadFrontendDistribution();
    const manifest = JSON.parse(fileSystem.readFileSync(filePath.join(distribution.directory, '.vite', 'manifest.json'), 'utf8'));
    const entry = manifest['index.html'];
    const entryPaths = [['/' + entry.file, 'text/javascript'], ...entry.css.map((stylesheet) => ['/' + stylesheet, 'text/css'])];
    // Kiểm entry thực của cùng bản dựng trên cả cổng Local và listener Remote.
    for (const [pathname, contentType] of entryPaths) {
      assert.ok(bodies.get('/').includes(`"${pathname}"`), `${listener} ${pathname}`);
      const asset = await request(listenerPort, pathname, { host });
      assert.equal(asset.status, 200, `${listener} ${pathname}`);
      assert.equal(asset.contentType, `${contentType}; charset=utf-8`);
      assert.equal(asset.body, fileSystem.readFileSync(distribution.get(pathname).filePath, 'utf8'));
    }
    assert.equal(bodies.get('/styles.css'), bodies.get('/views/styles.css'), listener);
    assert.equal(bodies.get('/app.js'), bodies.get('/views/app.js'), listener);

    for (const pathname of [
      '/controllers/hypertext_transfer_protocol_controller.mjs', '/controllers/http.mjs', '/controllers/remote_access.mjs', '/models/harness_database.mjs', '/models/harness_db.mjs', '/views/%2e%2e/server.mjs',
    ]) {
      const label = `${listener} ${pathname}`;
      const result = await request(listenerPort, pathname, { host });
      assert.equal(result.status, denied.status, label);
      assert.equal(result.contentType, 'application/json; charset=utf-8', label);
      assert.deepEqual(result.body, { ok: false, ...denied }, label);
    }
  }
});

test('AC-MVC-03 keeps server controllers private and closes both listeners once', async (t) => {
  const { app, route, port, ['dataDir']: dataDirectory } = await fixture(t, () => ({ system: { networkInterfaces } }));
  const enabled = await route('/api/remote/web-access', { body: { enabled: true } });
  assert.equal(enabled.status, 200);
  const remotePort = Number(new URL(enabled.body.preferredUrl).port);
  const ownerKey = fileSystem.readFileSync(filePath.join(dataDirectory, 'owner_local_secret.key'), 'utf8').trim();
  const login = await request(remotePort, '/api/auth/login', { body: { username: 'owner', password: ownerKey } });
  assert.equal(login.status, 200);
  for (const controller of ['http.mjs', 'remote_access.mjs']) {
    const pathname = '/controllers/' + controller;
    const notFound = { ok: false, status: 404, error: 'NOT_FOUND' };
    assert.equal((await request(remotePort, pathname)).status, 401);
    for (const result of [await request(port, pathname), await request(remotePort, pathname, { token: login.body.token })]) {
      assert.equal(result.status, 404, pathname);
      assert.deepEqual(result.body, notFound);
    }
  }

  const closing = app.close();
  assert.equal(app.close(), closing);
  await closing;
  assert.equal(app.close(), closing);
  assert.equal(app.server.listening, false);
  await assert.rejects(request(remotePort, '/', { agent: false }), { code: 'ECONNREFUSED' });
});

test('F-03 remote access can be disabled while the folder picker waits', async (t) => {
  const entered = Promise.withResolvers();
  const selection = Promise.withResolvers();
  const { route, repoRoot } = await fixture(t, () => ({
    system: { networkInterfaces,
      /** Giữ lời gọi chọn thư mục đang chờ để test tắt Remote Access giữa chừng. */
      async pickFolder() {
      entered.resolve();
      return selection.promise;
    } },
  }));
  const remote = '/api/remote/web-access';
  assert.equal((await route(remote, { body: { enabled: true } })).status, 200);
  const picking = route('/api/system/pick-folder', { body: {} });
  try {
    await Promise.race([entered.promise, picking.then(() => assert.fail('Picker settled before selection'))]);
    const disabled = await route(remote, { body: { enabled: false } });
    assert.equal(disabled.status, 200);
    assert.equal(disabled.body.enabled, false);
  } finally {
    selection.resolve(repoRoot);
    assert.equal((await picking).body.path, repoRoot);
  }
});

test('AC-UX-01 folder picker selects/cancels and requires Bearer', async (t) => {
  const titles = [];
  const { route, repoRoot } = await fixture(t, ({ repoRoot }) => ({
    system: { /** Ghi tiêu đề rồi trả dự án hoặc hủy nếu tiêu đề vắng mặt. */ pickFolder({ title }) { titles.push(title); return title ? repoRoot : null; } },
  }));
  const endpoint = '/api/system/pick-folder';
  assert.equal((await route(endpoint, { body: { title: 'Fixture' }, token: null })).status, 401);
  assert.deepEqual((await route(endpoint, { body: { title: 'Fixture' } })).body,
    { ok: true, status: 200, cancelled: false, path: repoRoot });
  assert.deepEqual((await route(endpoint, { body: {} })).body,
    { ok: true, status: 200, cancelled: true, path: null });
  assert.deepEqual(titles, ['Fixture', undefined]);
});

test('F-04 rejects junctions at the profiles root and target directory', async (t) => {
  const f = await fixture(t, ({ authRoot, base }) => {
    const unrelated = filePath.join(base, 'unrelated-auth-root');
    fileSystem.mkdirSync(unrelated);
    return { m32: { policyPath: policyPath(), authRoots: [unrelated, authRoot] } };
  });
  const { projectId } = (await f.route('/api/model-policy')).body;
  const endpoint = '/api/account-profiles';
  const profile = { projectId, profileId: 'sample', provider: 'codex', workspaceType: 'PERSONAL' };
  assert.equal((await f.route(endpoint, { body: profile })).status, 201);
  assert.deepEqual(fileSystem.readdirSync(f.authRoot), ['codex-sample']);
  const outside = filePath.join(f.base, 'unrelated-auth-root');
  const junctionType = process.platform === 'win32' ? 'junction' : 'dir';
  fileSystem.symlinkSync(outside, filePath.join(f.authRoot, 'codex-target-link'), junctionType);
  const target = await f.route(endpoint, { body: { ...profile, profileId: 'target-link' } });
  assert.equal(target.status, 403);
  assert.equal(target.body.error, 'ERR_AUTH_DIR_NOT_ALLOWED');
  fileSystem.renameSync(f.authRoot, filePath.join(f.dataDir, 'profiles-original'));
  fileSystem.symlinkSync(outside, f.authRoot, junctionType);
  const root = await f.route(endpoint, { body: { ...profile, profileId: 'root-link' } });
  assert.equal(root.status, 403);
  assert.equal(root.body.error, 'ERR_AUTH_DIR_NOT_ALLOWED');
  assert.deepEqual(fileSystem.readdirSync(outside), []);
});

test('AC-UX-06 Antigravity Add Account verifies an opaque binding under an Owner broker lease', async (t) => {
  if (process.platform !== 'win32') {
    t.skip('WSL account bindings are supported only by the Windows runtime.');
    return;
  }
  const verifierCalls = [];
  const verifiedBindings = new Set();
  const verifierLeasePhases = [];
  let fixtureDataDirectory;
  let ownerToken;
  let projectChangeDuringVerification = null;
  const f = await fixture(t, ({ authRoot, dataDir }) => {
    fixtureDataDirectory = dataDir;
    const firstProfileDirectory = filePath.join(authRoot, 'antigravity-first');
    const secondProfileDirectory = filePath.join(authRoot, 'antigravity-second');
    fileSystem.mkdirSync(firstProfileDirectory);
    fileSystem.mkdirSync(secondProfileDirectory);
    return { m32: {
      policyPath: policyPath(), authRoots: [authRoot],
      /** Giả lập định danh tiến trình ổn định để broker dùng đúng quy tắc lease. */
      inspectProcess: () => ({ status: 'ALIVE', startTimeMs: 1230 }),
      antigravityWindowsSubsystemProfiles: [
        { profileDirectory: firstProfileDirectory, distributionName: 'Ubuntu-First', linuxUser: 'vinh', accountDigest: 'a'.repeat(64) },
        { profileDirectory: secondProfileDirectory, distributionName: 'Ubuntu-Second', linuxUser: 'vinh', accountDigest: 'b'.repeat(64) },
      ],
      /** Giữ HTTP regression cục bộ, không mở WSL hoặc CLI nhà cung cấp trong test. */
      antigravityBindingVerifier(bindingId) {
        verifierCalls.push(bindingId);
        const brokerDatabase = new DatabaseSync(filePath.join(fixtureDataDirectory, 'broker', 'broker_state.db'));
        try {
          const lease = brokerDatabase.prepare('SELECT claims_json FROM profile_leases WHERE owner_pid=?').get(process.pid);
          verifierLeasePhases.push(lease ? Object.values(JSON.parse(lease.claims_json)).map((claim) => claim.phase) : []);
        } finally {
          brokerDatabase.close();
        }
        if (projectChangeDuringVerification) {
          const ownerDatabase = new DatabaseSync(filePath.join(fixtureDataDirectory, 'harness_state.db'));
          try {
            ownerDatabase.prepare('UPDATE sessions SET orchestrator_project_id=? WHERE token=?')
              .run(projectChangeDuringVerification, ownerToken);
          } finally {
            ownerDatabase.close();
            projectChangeDuringVerification = null;
          }
        }
        return { verified: verifiedBindings.has(bindingId) };
      },
    } };
  });
  ownerToken = f.token;
  const { projectId } = (await f.route('/api/model-policy')).body;
  const listPath = '/api/account-profiles?projectId=' + encodeURIComponent(projectId);
  const listed = await f.route(listPath);
  assert.equal(listed.status, 200);
  assert.equal(listed.body.antigravityBindings.length, 2);
  const [firstBinding, secondBinding] = listed.body.antigravityBindings;
  assert.deepEqual(Object.keys(firstBinding).sort(), ['bindingId', 'label']);
  assert.equal(firstBinding.label, 'Ubuntu-First');
  assert.match(firstBinding.bindingId, /^[a-f0-9]{32}$/u);
  assert.equal(JSON.stringify(listed.body.antigravityBindings).includes(f.authRoot), false);
  assert.equal(JSON.stringify(listed.body.antigravityBindings).includes('a'.repeat(64)), false);
  assert.equal((await f.route(listPath, { token: null })).status, 401);

  const database = f.openDb();
  const brokerDatabase = new DatabaseSync(filePath.join(f.dataDir, 'broker', 'broker_state.db'));
  try {
    for (const [profileId, authDir] of [
      ['antigravity-raw-path', filePath.join(f.authRoot, 'antigravity-first')],
      ['antigravity-auto-path', undefined],
    ]) {
      const rawRegistration = await f.route('/api/account-profiles', { body: {
        projectId, profileId, provider: 'antigravity', workspaceType: 'UNKNOWN', ...(authDir ? { authDir } : {}),
      } });
      assert.equal(rawRegistration.status, 403);
      assert.equal(rawRegistration.body.error, 'ERR_ANTIGRAVITY_BINDING_REQUIRED');
      assert.equal(database.prepare('SELECT 1 FROM account_profiles WHERE profile_id=?').get(profileId), undefined);
    }

    const secondProfile = { projectId, profileId: 'antigravity-second', provider: 'antigravity',
      workspaceType: 'UNKNOWN', bindingId: secondBinding.bindingId };
    const rejected = await f.route('/api/account-profiles', { body: secondProfile });
    assert.equal(rejected.status, 403);
    assert.equal(rejected.body.error, 'ERR_ANTIGRAVITY_BINDING_IDENTITY_NOT_VERIFIED');
    assert.equal(database.prepare('SELECT 1 FROM account_profiles WHERE profile_id=?').get(secondProfile.profileId), undefined);

    verifiedBindings.add(firstBinding.bindingId);
    const firstProfile = { projectId, profileId: 'antigravity-first', provider: 'antigravity',
      workspaceType: 'UNKNOWN', bindingId: firstBinding.bindingId };
    projectChangeDuringVerification = 'project-changed-during-verification';
    const staleProject = await f.route('/api/account-profiles', {
      body: { ...firstProfile, profileId: 'antigravity-first-stale' },
    });
    assert.equal(staleProject.status, 403);
    assert.equal(staleProject.body.error, 'ERR_PROJECT_MISMATCH');
    assert.equal(database.prepare('SELECT 1 FROM account_profiles WHERE profile_id=?').get('antigravity-first-stale'), undefined);

    const added = await f.route('/api/account-profiles', { body: firstProfile });
    assert.equal(added.status, 201);
    assert.equal(added.body.profile.profileId, firstProfile.profileId);
    assert.equal(Object.hasOwn(added.body.profile, 'authDir'), false);
    assert.equal(Object.hasOwn(added.body.profile, 'physicalDirKey'), false);
    assert.deepEqual(verifierCalls, [secondBinding.bindingId, firstBinding.bindingId, firstBinding.bindingId]);
    assert.equal(verifierLeasePhases.every((phases) => phases.includes('PROBING')), true);

    const storedProfile = database.prepare('SELECT auth_dir, physical_dir_key FROM account_profiles WHERE profile_id=?')
      .get(firstProfile.profileId);
    assert.equal(storedProfile.auth_dir, fileSystem.realpathSync.native(filePath.join(f.authRoot, 'antigravity-first')));
    const releasedLease = brokerDatabase.prepare('SELECT owner_project_id, claims_json FROM profile_leases WHERE physical_dir_key=?')
      .get(storedProfile.physical_dir_key);
    assert.ok(releasedLease);
    assert.equal(releasedLease.owner_project_id, null);
    assert.deepEqual(JSON.parse(releasedLease.claims_json), {});

    const duplicate = await f.route('/api/account-profiles', {
      body: { ...firstProfile, profileId: 'antigravity-first-again' },
    });
    assert.equal(duplicate.status, 200);
    assert.equal(duplicate.body.deduplicated, true);
    assert.equal(duplicate.body.profile.profileId, firstProfile.profileId);
  } finally {
    database.close();
    brokerDatabase.close();
  }
});

test('AC-UX-07 Codex Add Account completion persists its profile synchronously', async (t) => {
  const f = await fixture(t, ({ authRoot, base }) => {
    const script = filePath.join(base, 'codex-login-fixture.mjs');
    fileSystem.writeFileSync(script, [
      "import readline from 'node:readline';",
      "const input = readline.createInterface({ input: process.stdin });",
      "for await (const line of input) {",
      "  const request = JSON.parse(line);",
      "  if (request.method === 'initialize') process.stdout.write(JSON.stringify({ id: request.id, result: {} }) + '\\n');",
      "  if (request.method === 'account/login/start') {",
      "    process.stdout.write(JSON.stringify({ id: request.id, result: { type: 'chatgpt', loginId: 'fixture-login', authUrl: 'https://auth.openai.com/oauth/authorize?state=fixture' } }) + '\\n');",
      "    process.stdout.write(JSON.stringify({ method: 'account/login/completed', params: { loginId: 'fixture-login', success: true } }) + '\\n');",
      "  }",
      "  if (request.method === 'account/read') process.stdout.write(JSON.stringify({ id: request.id, result: { account: { type: 'chatgpt', planType: 'plus' } } }) + '\\n');",
      "}",
    ].join('\n'));
    return { m32: {
      policyPath: policyPath(), authRoots: [authRoot],
      inspectProcess: () => ({ status: 'ALIVE', startTimeMs: 1230 }),
      executables: { codex: process.execPath },
      probeExecutableArgs: { codex: [script] },
    } };
  });
  const { projectId } = (await f.route('/api/model-policy')).body;
  const started = await f.route('/api/account-profiles/sign-in', {
    body: { projectId, provider: 'codex' },
  });
  assert.equal(started.status, 202, JSON.stringify(started.body));
  const statusPath = '/api/account-profiles/sign-in?projectId=' + encodeURIComponent(projectId) +
    '&loginId=' + encodeURIComponent(started.body.loginId);
  let status;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    status = await f.route(statusPath);
    if (status.body.state === 'COMPLETED' || status.body.state === 'FAILED') break;
    await wait(20);
  }
  assert.equal(status.body.state, 'COMPLETED', JSON.stringify(status.body));
  assert.equal(status.body.profile.provider, 'codex');
  assert.equal(status.body.profile.workspaceType, 'PERSONAL');
  const pool = await f.route('/api/account-profiles?projectId=' + encodeURIComponent(projectId));
  assert.equal(pool.status, 200);
  assert.equal(pool.body.profiles.some(profile => profile.profileId === status.body.profile.profileId), true);
});

test('F-05 discovery groups all workspaces and refreshes expired and warm profile probes', async (t) => {
  const probes = [];
  const observedAt = '2029-12-01T00:00:00.000Z';
  const f = await fixture(t, ({ authRoot, base }) => {
    const script = filePath.join(base, 'probe-fixture.mjs');
    fileSystem.writeFileSync(script, `
import fileSystem from 'node:fs';
import filePath from 'node:path';
import readline from 'node:readline';
const profile = filePath.basename(process.env.CODEX_HOME);
const log = process.argv[2];
let seen = 0;
if (fileSystem.existsSync(log)) seen = fileSystem.readFileSync(log, 'utf8').trim().split('\\n').filter((entry) => entry === profile).length;
fileSystem.appendFileSync(log, profile + '\\n');
const resetsAt = Date.parse(${JSON.stringify(resetAtUtc)}) / 1000;
const account = { planType: profile === 'custom' ? 'team' : 'plus' };
const rateLimits = {
  primary: { usedPercent: 38 + seen, windowDurationMins: 300, resetsAt },
  secondary: { usedPercent: 20, windowDurationMins: 10080, resetsAt },
};
for await (const line of readline.createInterface({ input: process.stdin })) {
  const { id, method } = JSON.parse(line);
  if (method === 'initialize') console.log(JSON.stringify({ id, result: {} }));
  if (method === 'account/read') console.log(JSON.stringify({ id, result: { account } }));
  if (method === 'account/rateLimits/read') console.log(JSON.stringify({ id, result: { rateLimits } }));
}
`);
    return { m32: {
      policyPath: policyPath(), authRoots: [authRoot],
      /** Trả thời điểm cố định để phép kiểm quota không phụ thuộc đồng hồ máy. */ now: () => Date.parse(observedAt),
      /** Giả lập tiến trình còn sống để test không phụ thuộc tiến trình thật. */ inspectProcess: () => ({ status: 'ALIVE', startTimeMs: 1230 }),
      executables: { codex: process.execPath, claude: process.execPath },
      probeExecutableArgs: { codex: [script, filePath.join(base, 'probe-calls.txt')] },
      /**
       * Ghi tùy chọn probe và trả tài khoản fixture cố định cho endpoint.
       * @param {Object} options Tùy chọn probe do server gửi.
       * @returns {Object} Dữ liệu tài khoản Codex và trạng thái Antigravity.
       */
      discoverAccountsProbe(options) {
        probes.push(options);
        return {
          codex: { liveVerified: true, mappedWorkspaceType: 'BUSINESS', workspaceName: 'Fixture workspace',
            accountEmail: 'fixture-owner@example.test', emailMasked: 'f***@example.test',
            primaryWindow: { usedPct: 38, windowDurationMins: 300, resetsAtIso: resetAtUtc } },
          antigravity: { probeStatus: 'UNKNOWN' },
        };
      },
    } };
  });
  const { projectId } = (await f.route('/api/model-policy')).body;
  const profile = { projectId, profileId: 'sample', provider: 'codex', workspaceType: 'PERSONAL' };
  const endpoint = '/api/account-profiles';
  assert.equal((await f.route(endpoint, { body: profile })).status, 201);
  assert.equal((await f.route(endpoint, { body: { ...profile, authDir: '' } })).status, 200);
  assert.equal((await f.route(endpoint, { body: { ...profile, profileId: '../escape' } })).status, 400);
  assert.deepEqual(fileSystem.readdirSync(f.authRoot), ['codex-sample']);
  const explicit = filePath.join(f.authRoot, 'custom');
  fileSystem.mkdirSync(explicit);
  assert.equal((await f.route(endpoint, { body: { ...profile, profileId: 'explicit', authDir: explicit, workspaceType: 'BUSINESS',
    autoCreateAuthDir: true } })).status, 201);
  assert.equal((await f.route(endpoint, { body: { ...profile, profileId: 'outside', authDir: f.base } })).status, 403);
  const db = f.openDb();
  try {
    const expired = '2029-11-01T00:00:00.000Z';
    db.prepare("INSERT INTO usage_probe_snapshots (profile_id,probe_status,observed_at_utc,valid_until_utc,payload_json) VALUES (?,'LIVE',?,?,?)")
      .run(profile.profileId, expired, expired, JSON.stringify({
        probeStatus: 'LIVE', validUntilUtc: expired, windows: { '5h': { ...quota, remainingPct: 95 }, '7d': quota },
      }));
    assert.equal(db.prepare("SELECT auth_dir FROM account_profiles WHERE profile_id = 'explicit'").get().auth_dir,
      fileSystem.realpathSync.native(explicit));
  } finally { db.close(); }
  assert.equal((await f.route('/api/accounts/discovered', { token: null })).status, 401);
  const cached = await f.route('/api/accounts/discovered');
  assert.equal(cached.body.registeredProfiles.find(({ profileId }) => profileId === 'sample').usedPct, null);
  const discovered = await f.route('/api/accounts/discovered?refresh=1');
  assert.equal(discovered.status, 200);
  assert.deepEqual(discovered.body.agents.map(({ provider }) => provider), agentNames);
  const [codex, agy, claude] = discovered.body.agents;
  assert.deepEqual(codex.discoveredAccounts.map(({ workspaceType }) => workspaceType).sort(), ['BUSINESS', 'PERSONAL']);
  const business = codex.discoveredAccounts.find(({ workspaceType }) => workspaceType === 'BUSINESS');
  assert.deepEqual(business.windows, { '5h': quota, '7d': null });
  assert.equal(business.accountEmail, 'fixture-owner@example.test');
  assert.equal(business.emailMasked, 'f***@example.test');
  assert.equal(codex.discoveredAccounts.find(({ workspaceType }) => workspaceType === 'PERSONAL').usedPct, null);
  assert.equal(agy.discoveredAccounts[0].status, 'UNKNOWN');
  assert.equal(claude.discoveredAccounts[0].installed, true);
  assert.deepEqual(codex.registeredProfiles.map(({ profileId }) => profileId).sort(), ['explicit', 'sample']);
  for (const account of codex.registeredProfiles) {
    assert.equal(account.usageSnapshot.observedAtUtc, observedAt);
    assert.deepEqual(account.windows, { '5h': quota, '7d': { ...quota, remainingPct: 80 } });
    assert.equal(account.usedPct, 38);
  }
  const refreshed = await f.route('/api/accounts/discovered?refresh=1');
  assert.equal(refreshed.status, 200);
  assert.deepEqual(refreshed.body.registeredProfiles.map((account) => account.usedPct), [39, 39]);
  const calls = fileSystem.readFileSync(filePath.join(f.base, 'probe-calls.txt'), 'utf8').trim().split('\n').sort();
  assert.deepEqual(calls, ['codex-sample', 'codex-sample', 'custom', 'custom']);
  assert.deepEqual(probes.map(({ forceRefresh }) => forceRefresh), [false, true, true]);
});

test('UAT 3.2 trả Gmail Codex từ auth_dir của hồ sơ cho Owner và giữ email ngoài snapshot và SQLite', async (testContext) => {
  const fixtureEmail = 'ctuet-fixture@example.test';
  const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  const claims = Buffer.from(JSON.stringify({ email: fixtureEmail })).toString('base64url');
  const identityToken = [header, claims, ''].join('.');
  const application = await fixture(testContext, ({ authRoot }) => ({ m32: {
    policyPath: policyPath(), authRoots: [authRoot],
    inspectProcess: () => ({ status: 'ALIVE', startTimeMs: 1230 }),
    /** Trả thông tin native khác để bắt lỗi lấy nhầm Gmail từ Codex mặc định của máy. */
    discoverAccountsProbe() {
      return { codex: { accountEmail: 'native-fixture@example.test', liveVerified: true, mappedWorkspaceType: 'PERSONAL' },
        antigravity: { probeStatus: 'UNKNOWN' } };
    },
    /** Trả snapshot đã chuẩn hóa để kiểm đường lưu dữ liệu thật mà không khởi chạy Codex. */
    probeProfileSnapshot() {
      return { probeStatus: 'LIVE', observedAtUtc: '2026-12-03T08:00:00.000Z', validUntilUtc: resetAtUtc,
        windows: { '5h': quota, '7d': null } };
    },
  } }));
  const profilesPath = '/api/account-profiles';
  const discoveryPath = '/api/accounts/discovered';
  const profileDirectory = filePath.join(application.authRoot, 'custom-codex');
  fileSystem.mkdirSync(profileDirectory);
  const credentialPath = filePath.join(profileDirectory, 'auth.json');
  const profileIdentifier = 'ctuet-workspace';
  fileSystem.writeFileSync(credentialPath, JSON.stringify({ tokens: { id_token: identityToken } }));
  const registration = await application.route(profilesPath, { body: { ['profileId']: profileIdentifier,
    provider: 'codex', workspaceType: 'BUSINESS', workspaceName: 'Ctuet', ['authDir']: profileDirectory } });
  assert.equal(registration.status, 201);
  assert.equal((await application.route(profilesPath, { token: null })).status, 401);
  assert.equal((await application.route(discoveryPath, { token: 'wrong-owner-bearer' })).status, 401);

  /** Đọc hồ sơ vừa đăng ký từ payload Owner và từ chối phản hồi có nhầm định danh. */
  async function readProfile() {
    const response = await application.route(profilesPath);
    assert.equal(response.status, 200);
    assert.doesNotMatch(JSON.stringify(response.body), /auth_dir|authDir|id_token/u);
    assert.equal(JSON.stringify(response.body).includes(identityToken), false);
    return response.body.profiles.find(({ profileId }) => profileId === profileIdentifier);
  }
  const registered = await readProfile();
  assert.equal(registered.workspaceName, 'Ctuet');
  assert.equal(registered.accountEmail, fixtureEmail);
  assert.equal(registered.emailMasked, 'c***@example.test');
  const discovered = await application.route(discoveryPath + '?refresh=1');
  const discoveredRegistration = discovered.body.registeredProfiles.find(({ profileId }) => profileId === profileIdentifier);
  assert.equal(discoveredRegistration.accountEmail, fixtureEmail);
  assert.equal(discoveredRegistration.emailMasked, 'c***@example.test');
  assert.equal(JSON.stringify(discovered.body).includes(identityToken), false);

  // Kiểm cả snapshot và byte của SQLite/WAL để bắt email được lưu ngoài ý muốn.
  const storedDatabase = application.openDb();
  try {
    const snapshots = storedDatabase.prepare('SELECT payload_json FROM usage_probe_snapshots WHERE profile_id = ?').all(profileIdentifier);
    assert.equal(snapshots.length, 1);
    assert.equal(JSON.stringify(snapshots).includes(fixtureEmail), false);
  } finally { storedDatabase.close(); }
  for (const filename of fileSystem.readdirSync(application.dataDir).filter((name) => name.startsWith('harness_state.db'))) {
    const storedBytes = fileSystem.readFileSync(filePath.join(application.dataDir, filename));
    assert.equal(storedBytes.includes(fixtureEmail), false);
    assert.equal(storedBytes.includes(identityToken), false);
  }

  fileSystem.writeFileSync(credentialPath, JSON.stringify({ email: 'standalone-fixture@example.test' }));
  assert.equal((await readProfile()).accountEmail, 'standalone-fixture@example.test');
  fileSystem.writeFileSync(credentialPath, '{');
  assert.equal((await readProfile()).accountEmail, null);
  fileSystem.unlinkSync(credentialPath);
  assert.equal((await readProfile()).accountEmail, null);

  const redirectedDirectory = filePath.join(application.authRoot, 'redirected-codex');
  fileSystem.mkdirSync(redirectedDirectory);
  fileSystem.writeFileSync(filePath.join(redirectedDirectory, 'auth.json'), JSON.stringify({ email: fixtureEmail }));
  fileSystem.rmdirSync(profileDirectory);
  fileSystem.symlinkSync(redirectedDirectory, profileDirectory, 'junction');
  assert.equal((await readProfile()).accountEmail, null);
});

test('AC-UX-02 remote control and KeepAwake validate before invoking safe fixtures', async (t) => {
  const daemonCalls = [];
  const awakeCalls = [];
  const f = await fixture(t, ({ base }) => ({
    keepAwakeStatePath: filePath.join(base, 'state.json'),
    keepAwakeScriptPath: filePath.join(base, 'worker.ps1'),
    /**
     * Ghi lệnh giả để test xác nhận dữ liệu đã được kiểm trước khi chạy.
     * @param {string} executable Chương trình server định gọi.
     * @param {string[]} args Các đối số sẽ truyền cho chương trình.
     * @param {Object} options Tùy chọn chạy tiến trình.
     * @returns {Object} Kết quả giả có trạng thái daemon đã đăng ký.
     */
    remoteControlRunner(executable, args, options) {
      daemonCalls.push({ executable, args, options });
      return { status: 0, stdout: 'Daemon status: registered\nInstance name: fixture' };
    },
    /** Ghi thao tác giữ máy thức mà không chạy script thật. */ keepAwakeRunner(input) { awakeCalls.push(input); return { ok: true }; },
  }));
  const remote = '/api/remote/control';
  const awake = '/api/remote/keep-awake';
  assert.equal((await f.route(remote, { body: { action: 'start', instanceName: 'fixture' }, token: null })).status, 401);
  assert.equal((await f.route(remote, { body: { action: 'start', instanceName: 'x;whoami' } })).status, 400);
  assert.equal((await f.route(remote, { body: { action: 'start', instanceName: 'fixture\n' } })).status, 400);
  assert.equal(daemonCalls.length, 0);
  const started = await f.route(remote, { body: { action: 'start', instanceName: 'fixture' } });
  assert.equal(started.status, 200);
  assert.equal(started.body.status.daemonStatus, 'REGISTERED');
  assert.equal((await f.route(remote, { body: { action: 'stop' } })).status, 200);
  assert.deepEqual(daemonCalls.map(({ args }) => args), [
    ['remote-control', 'start', '--session', '--name', 'fixture'], ['remote-control', 'status'],
    ['remote-control', 'stop'], ['remote-control', 'status'],
  ]);
  assert.ok(daemonCalls.every(({ options }) => options.shell === false && options.windowsHide === true));
  assert.equal((await f.route(awake, { body: { action: 'start' }, token: null })).status, 401);
  const missing = await f.route(awake, { body: { action: 'start' } });
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error, 'ERR_KEEPAWAKE_SCRIPT_NOT_FOUND');
  const script = filePath.join(f.base, 'worker.ps1');
  fileSystem.writeFileSync(script, 'SetThreadExecutionState; powercfg.exe');
  assert.equal((await f.route(awake, { body: { action: 'start' } })).status, 403);
  assert.equal(awakeCalls.length, 0);
  fileSystem.writeFileSync(script, 'SetThreadExecutionState');
  for (const action of ['start', 'stop']) {
    assert.equal((await f.route(awake, { body: { action } })).status, 200);
  }
  assert.deepEqual(awakeCalls.map(({ action, scriptPath }) => [action, scriptPath]), [['start', script], ['stop', script]]);
});

test('F-06 worker stdin and stored contexts honor the current project inheritance', async (t) => {
  const f = await fixture(t, ({ authRoot, base, repoRoot }) => {
    const rules = filePath.join(repoRoot, '.agents', 'rules');
    const skill = filePath.join(repoRoot, '.agents', 'skills', 'agent-plan');
    fileSystem.mkdirSync(rules, { recursive: true });
    fileSystem.mkdirSync(skill, { recursive: true });
    fileSystem.writeFileSync(filePath.join(repoRoot, 'AGENTS.md'), 'Project instructions');
    fileSystem.writeFileSync(filePath.join(rules, 'secure-coding.md'), 'Project security rule');
    fileSystem.writeFileSync(filePath.join(skill, 'SKILL.md'), 'Project planning skill');
    const script = filePath.join(base, 'worker-stdin-fixture.mjs');
    fileSystem.writeFileSync(script, `
import fileSystem from 'node:fs';
const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
fileSystem.writeFileSync(process.argv[2], Buffer.concat(chunks));
`);
    return { userGlobalSkillsDir: null, m32: {
      policyPath: policyPath(), authRoots: [authRoot], executables: { codex: process.execPath },
      /** Giả lập tiến trình đang chạy để worker dùng trạng thái ổn định. */ inspectProcess: () => ({ status: 'ALIVE', startTimeMs: 1230 }),
      /** Gắn worker fixture và tệp nhận stdin vào từng lane. */
      resolveLaunchSpec({ spec, laneId }) {
        return { ...spec, args: [script, filePath.join(base, laneId + '-stdin.txt')] };
      },
    } };
  });
  const { route, repoRoot } = f;
  const rulesEndpoint = '/api/project/rules-and-skills';
  const opened = await route('/api/projects/open', { body: { projectPath: repoRoot } });
  assert.equal(opened.status, 200);
  assert.equal(opened.body.project.mergedRulesSkills.inheritGlobalCore, true);
  const { projectId } = (await route('/api/model-policy')).body;
  const profileId = 'worker-profile';
  const orchestratorGeneration = 0;
  assert.equal((await route('/api/account-profiles', { body: { projectId, profileId, provider: 'codex', workspaceType: 'BUSINESS' } })).status, 201);
  assert.equal((await route('/api/orchestration/start', { body: { projectId, profileId, orchestratorGeneration } })).status, 200);
  const prompt = 'Original task prompt';
  const created = await route('/api/tasks', { body: { clientRequestId: 'merged-context', title: 'Context', prompt, taskType: 'UI_ONLY' } });
  assert.equal(created.status, 201);
  const { taskId, projectContext } = created.body.task;
  assert.deepEqual(projectContext.mergedRulesSkills.rules.filter((entry) => entry.overlap).map((entry) => entry.key),
    ['core/secure-coding.md', 'project/secure-coding.md']);
  const slot = { role: 'EXECUTOR', model: 'gpt-6.2-sol', effort: 'high' };
  const approved = await route('/api/orchestration/grants', { body: { taskId, ownerApprovalOlId: 'OL-fixture',
    slots: [{ ...slot, provider: 'codex', workerCount: 2 }] } });
  assert.equal(approved.status, 200);
  const { grantId } = approved.body.grant;
  const db = f.openDb();
  try {
    const readTask = db.prepare('SELECT project_context_json FROM tasks WHERE task_id = ?');
    const readLane = db.prepare('SELECT project_context_json FROM lanes WHERE lane_id = ?');
    const readWorker = db.prepare('SELECT state FROM worker_runs WHERE lane_id = ?');
    /**
     * Chạy worker fixture rồi so khớp context đã lưu với nội dung worker nhận.
     * @param {string} laneId Lane cần dispatch và kiểm tra.
     * @returns {Promise<{context: Object, received: string}>} Context cùng stdin đã nhận.
     * @throws {AssertionError} Nếu worker không thoát hoặc nhận sai context.
     */
    const launch = async (laneId) => {
      const { status, body } = await route('/api/workers/dispatch', { body: {
        ...slot, orchestratorGeneration, taskId, grantId, profileId, laneId, requestId: laneId,
      } });
      assert.equal(status, 201, JSON.stringify(body));
      for (let i = 0; i < 200 && readWorker.get(laneId)?.state !== 'EXITED'; i++) await wait(20);
      assert.equal(readWorker.get(laneId)?.state, 'EXITED');
      const context = JSON.parse(readLane.get(laneId).project_context_json);
      assert.deepEqual(context, JSON.parse(readTask.get(taskId).project_context_json));
      const received = fileSystem.readFileSync(filePath.join(f.base, laneId + '-stdin.txt'), 'utf8');
      assert.equal(received, `${context.systemInstructionBrief}\n\nTask prompt\n${prompt}`);
      return { context, received };
    };
    const enabled = await launch('context-enabled');
    assert.match(enabled.received, /Global Harness Core/);
    assert.match(enabled.received, /Project-Local/);
    assert.match(enabled.received, /OL-2026-11-27-A26: Keep both sources/);
    for (const name of ['core/secure-coding.md', 'project/secure-coding.md', 'core/agent-plan', 'project/agent-plan']) {
      assert.ok(enabled.received.includes(name), name);
    }
    const toggled = await route(rulesEndpoint + '/inheritance', { body: { projectPath: repoRoot, inheritGlobalCore: false } });
    assert.equal(toggled.status, 200);
    assert.equal((await route(rulesEndpoint)).body.mergedRulesSkills.inheritGlobalCore, false);
    assert.equal(JSON.parse(readLane.get('context-enabled').project_context_json).mergedRulesSkills.inheritGlobalCore, false);
    const disabled = await launch('context-disabled');
    assert.equal(disabled.context.mergedRulesSkills.inheritGlobalCore, false);
    assert.deepEqual(disabled.context.mergedRulesSkills.rules.map(({ key }) => key), ['project/secure-coding.md']);
    assert.deepEqual(disabled.context.mergedRulesSkills.skills.map(({ key }) => key), ['project/agent-plan']);
    assert.match(disabled.received, /project\/secure-coding\.md/);
    assert.match(disabled.received, /project\/agent-plan/);
    assert.doesNotMatch(disabled.received, /Global Harness Core|\bcore\//);
  } finally { db.close(); }
});

test('F-06 legacy task dispatch after restart uses the persisted inheritance preference', async (t) => {
  const f = await fixture(t, ({ authRoot, base, repoRoot }) => {
    const rules = filePath.join(repoRoot, '.agents', 'rules');
    const skill = filePath.join(repoRoot, '.agents', 'skills', 'agent-plan');
    fileSystem.mkdirSync(rules, { recursive: true });
    fileSystem.mkdirSync(skill, { recursive: true });
    fileSystem.writeFileSync(filePath.join(rules, 'secure-coding.md'), 'Project security rule');
    fileSystem.writeFileSync(filePath.join(skill, 'SKILL.md'), 'Project planning skill');
    const script = filePath.join(base, 'legacy-stdin-fixture.mjs');
    fileSystem.writeFileSync(script, `
import fileSystem from 'node:fs';
const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
fileSystem.writeFileSync(process.argv[2], Buffer.concat(chunks));
`);
    return { userGlobalSkillsDir: null, m32: {
      policyPath: policyPath(), authRoots: [authRoot], executables: { codex: process.execPath },
      /** Giả lập tiến trình còn sống khi server khôi phục task cũ. */ inspectProcess: () => ({ status: 'ALIVE', startTimeMs: 1230 }),
      /** Gắn worker fixture với tệp stdin của ca kiểm tra sau khởi động lại. */
      resolveLaunchSpec({ spec }) {
        return { ...spec, args: [script, filePath.join(base, 'legacy-stdin.txt')] };
      },
    } };
  });
  const preference = await f.route('/api/project/rules-and-skills/inheritance', {
    body: { projectPath: f.repoRoot, inheritGlobalCore: false },
  });
  assert.equal(preference.status, 200);
  const taskId = 'legacy-task';
  const title = 'Legacy context';
  const prompt = 'Original legacy task prompt';
  const taskType = 'UI_ONLY';
  const payloadHash = createHash('sha256').update(JSON.stringify({ title, prompt, taskType })).digest('hex');
  const seedDb = f.openDb();
  try {
    seedDb.prepare(`
      INSERT INTO tasks (task_id, client_request_id, payload_sha256, title, prompt, task_type, status,
        recommended_slots_json, required_cto_domains_json, project_context_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 'CREATED', '[]', '["ui"]', ?, ?)
    `).run(taskId, 'legacy-request', payloadHash, title, prompt, taskType,
      JSON.stringify({ projectPath: f.repoRoot }), new Date().toISOString());
  } finally { seedDb.close(); }

  const { route } = await f.restart();
  const { projectId } = (await route('/api/model-policy')).body;
  const profileId = 'legacy-worker-profile';
  const orchestratorGeneration = 0;
  assert.equal((await route('/api/account-profiles', { body: { projectId, profileId, provider: 'codex', workspaceType: 'BUSINESS' } })).status, 201);
  assert.equal((await route('/api/orchestration/start', { body: { projectId, profileId, orchestratorGeneration } })).status, 200);
  const slot = { role: 'EXECUTOR', model: 'gpt-6.2-sol', effort: 'high' };
  const approved = await route('/api/orchestration/grants', { body: { taskId, ownerApprovalOlId: 'OL-fixture',
    slots: [{ ...slot, provider: 'codex' }] } });
  assert.equal(approved.status, 200);
  const { grantId } = approved.body.grant;
  const laneId = 'legacy-lane';
  const dispatched = await route('/api/workers/dispatch', { body: {
    ...slot, orchestratorGeneration, taskId, grantId, profileId, laneId, requestId: laneId,
  } });
  assert.equal(dispatched.status, 201, JSON.stringify(dispatched.body));
  const db = f.openDb();
  try {
    const readWorker = db.prepare('SELECT state FROM worker_runs WHERE lane_id = ?');
    for (let i = 0; i < 200 && readWorker.get(laneId)?.state !== 'EXITED'; i++) await wait(20);
    assert.equal(readWorker.get(laneId)?.state, 'EXITED');
  } finally { db.close(); }
  const received = fileSystem.readFileSync(filePath.join(f.base, 'legacy-stdin.txt'), 'utf8');
  assert.match(received, /Project-Local\nRules: project\/secure-coding\.md\nSkills: project\/agent-plan/);
  assert.doesNotMatch(received, /Global Harness Core|\bcore\//);
  assert.ok(received.endsWith(`\n\nTask prompt\n${prompt}`));
});

test('Session deletion removes dependent records and preserves integrated or active work', async (t) => {
  const f = await fixture(t);
  const endpoint = '/api/tasks/delete';
  const ids = {};
  for (const title of ['open', 'integrated', 'running', 'reserved']) {
    const result = await f.route('/api/tasks', { body: { clientRequestId: title, title, prompt: 'Fixture' } });
    assert.equal(result.status, 201);
    ids[title] = result.body.task.taskId;
  }
  const db = f.openDb();
  try {
    const grant = db.prepare("INSERT INTO assignment_grants VALUES (?, ?, 'OL-test', '[]', 'now')");
    const lane = db.prepare(`INSERT INTO lanes (lane_id,task_id,role,model,effort,worker_count,author_lineage_json,
      candidate_revision,diff_summary,status,updated_at) VALUES (?,?,'EXECUTOR','fixture','high',1,'[]','rev','',?,'now')`);
    db.exec(`INSERT INTO account_profiles
      (profile_id,project_id,provider,auth_dir,physical_dir_key,workspace_type,created_at_utc)
      VALUES ('profile','project','codex','fixture','fixture','PERSONAL','now')`);
    const worker = db.prepare(`INSERT INTO worker_runs (run_id,session_id,project_id,task_id,lane_id,grant_id,profile_id,
      launch_generation,request_id,request_sha256,state,effective_fast_mode,evaluated_at_utc,updated_at_utc)
      VALUES (?,'session','project',?,?,?,'profile',0,?,'fixture',?,0,'now','now')`);
    for (const [name, id] of Object.entries(ids)) {
      grant.run(name, id);
      lane.run(name, id, name === 'integrated' ? 'INTEGRATED' : 'OPEN');
      if (name !== 'integrated') worker.run(name, id, name, name, name, name === 'open' ? 'EXITED' : name.toUpperCase());
    }
    db.prepare(`INSERT INTO messages (msg_id,task_id,lane_id,msg_type,from_actor,to_actor,body,created_at)
      VALUES ('message',?,'open','NOTE','a','b','fixture','now')`).run(ids.open);
    assert.equal((await f.route(endpoint, { body: { taskId: ids.open }, token: null })).status, 401);
    assert.equal((await f.route(endpoint, { body: { taskId: ids.open } })).status, 200);
    for (const table of ['tasks', 'assignment_grants', 'lanes', 'messages', 'worker_runs']) {
      assert.equal(db.prepare('SELECT COUNT(*) AS count FROM ' + table + ' WHERE task_id=?').get(ids.open).count, 0);
    }
    for (const name of ['integrated', 'running', 'reserved']) {
      const blocked = await f.route(endpoint, { body: { taskId: ids[name] } });
      assert.equal(blocked.status, 409);
      assert.equal(blocked.body.error, 'ERR_TASK_IN_USE');
      assert.ok(db.prepare('SELECT 1 FROM tasks WHERE task_id=?').get(ids[name]));
    }
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 30);
  } finally { db.close(); }
});

test('F-07 session deletion invalidates remote approval replays', async (t) => {
  const f = await fixture(t);
  const created = await f.route('/api/tasks', { body: { clientRequestId: 'delete-approved', title: 'Approved', prompt: 'Fixture' } });
  assert.equal(created.status, 201);
  const { taskId } = created.body.task;
  const base = { ownerApprovalOlId: 'OL-fixture', decision: 'APPROVE' };
  /** Tạo remote approval cho target để kiểm tra replay theo idempotency key. */
  const approve = (input) => f.route('/api/remote/approve', { body: { ...base, ...input } });
  const byTask = { idempotencyKey: 'by-task', targetType: 'GRANT', targetId: taskId };
  const approved = await approve(byTask);
  assert.equal(approved.status, 200);
  assert.equal(approved.body.task.taskId, taskId);
  assert.equal((await approve(byTask)).body.deduplicated, true);
  const { grantId } = approved.body;
  const db = f.openDb();
  try {
    const laneId = 'pending-lane';
    db.prepare(`INSERT INTO lanes (lane_id,task_id,role,model,effort,worker_count,author_lineage_json,
      candidate_revision,diff_summary,status,updated_at) VALUES (?,?,'EXECUTOR','fixture','high',1,'[]','rev','','OPEN','now')`)
      .run(laneId, taskId);
    assert.equal((await approve({ idempotencyKey: 'by-lane', targetType: 'CTO_VERDICT', targetId: laneId })).status, 200);
    assert.equal((await approve({ idempotencyKey: 'by-grant', targetType: 'PLAN', targetId: grantId })).status, 200);
    assert.equal((await approve({ idempotencyKey: 'by-result', targetType: 'PLAN', targetId: 'historical-plan' })).status, 200);
    db.prepare("UPDATE remote_approvals SET result_json=? WHERE idempotency_key='by-result'").run(JSON.stringify({ task: { taskId } }));
    const unrelated = { idempotencyKey: 'unrelated', targetType: 'PLAN', targetId: 'other-plan' };
    assert.equal((await approve(unrelated)).status, 200);
    /** Đọc các idempotency key theo thứ tự để so sánh trước và sau khi xóa task. */
    const keys = () => db.prepare('SELECT idempotency_key FROM remote_approvals ORDER BY idempotency_key').all()
      .map(({ idempotency_key }) => idempotency_key);
    assert.deepEqual(keys(), ['by-grant', 'by-lane', 'by-result', 'by-task', 'unrelated']);
    assert.equal((await f.route('/api/tasks/delete', { body: { taskId } })).status, 200);
    assert.deepEqual(keys(), ['unrelated']);
    const replay = await approve(byTask);
    assert.equal(replay.status, 404);
    assert.equal(replay.body.error, 'TASK_NOT_FOUND');
    assert.equal(replay.body.task, undefined);
    assert.equal(replay.body.grantId, undefined);
    assert.equal((await approve(unrelated)).body.deduplicated, true);
  } finally { db.close(); }
});

test('F-07 session deletion preserves an unrelated CTO verdict whose lane ID equals the deleted task ID', async (t) => {
  const f = await fixture(t);
  /** Tạo task fixture bằng title làm cả request ID và tiêu đề. */
  const create = (title) => f.route('/api/tasks', { body: { clientRequestId: title, title, prompt: 'Fixture' } });
  const deletedTask = await create('delete-task');
  const otherTask = await create('keep-task');
  assert.equal(deletedTask.status, 201);
  assert.equal(otherTask.status, 201);
  const { taskId } = deletedTask.body.task;
  const otherTaskId = otherTask.body.task.taskId;
  /** Gửi approval cho target trùng task ID để kiểm tra dọn đúng loại dữ liệu. */
  const approve = (idempotencyKey, targetType) => f.route('/api/remote/approve', {
    body: { idempotencyKey, targetType, targetId: taskId, ownerApprovalOlId: 'OL-fixture' },
  });
  const db = f.openDb();
  try {
    db.prepare(`INSERT INTO lanes (lane_id,task_id,role,model,effort,worker_count,author_lineage_json,
      candidate_revision,diff_summary,status,updated_at) VALUES (?,?,'EXECUTOR','fixture','high',1,'[]','rev','','OPEN','now')`)
      .run(taskId, otherTaskId);
    assert.equal((await approve('delete-grant', 'GRANT')).status, 200);
    const verdict = await approve('keep-verdict', 'CTO_VERDICT');
    assert.equal(verdict.status, 200);
    assert.equal(verdict.body.lane.taskId, otherTaskId);
    const readApproval = db.prepare('SELECT * FROM remote_approvals WHERE idempotency_key = ?');
    const savedVerdict = readApproval.get('keep-verdict');
    assert.ok(savedVerdict);
    assert.ok(readApproval.get('delete-grant'));

    assert.equal((await f.route('/api/tasks/delete', { body: { taskId } })).status, 200);
    assert.equal(readApproval.get('delete-grant'), undefined);
    assert.deepEqual(readApproval.get('keep-verdict'), savedVerdict);
  } finally { db.close(); }
});

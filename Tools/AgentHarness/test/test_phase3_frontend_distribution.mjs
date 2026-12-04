/** Kiểm đồ thị bản dựng, listener HTTP và điều kiện đóng gói mà không mở browser. */
import assert from 'node:assert/strict';
import fileSystem from 'node:fs';
import fileSystemPromises from 'node:fs/promises';
import path from 'node:path';
import operatingSystem from 'node:os';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { request } from 'node:http';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  loadFrontendDistribution, resolveFrontendDirectory, verifyFrontendDistributionTree,
} from '../src/controllers/frontend_distribution.mjs';
import { createHarnessServer } from '../src/server.mjs';
import { packageWindowsPortable } from '../scripts/package_windows.mjs';
import { verifyManifest } from '../scripts/clean_room_smoke_test.mjs';

const ownerPassword = 'fixture-phase3-local-owner-value';
const applicationDirectory = fileURLToPath(new URL('../', import.meta.url));

/** Gửi yêu cầu giữ nguyên Host và path để kiểm đúng cổng Remote và URL thô. */
async function send(port, pathname, { host = 'localhost', token, body } = {}) {
  return new Promise((resolve, reject) => {
    const headers = { Host: host };
    if (token) headers.Authorization = 'Bearer ' + token;
    if (body) headers['Content-Type'] = 'application/json';
    const operation = request({ host: '127.0.0.1', port, path: pathname, headers, method: body ? 'POST' : 'GET' }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('error', reject);
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks) }));
    });
    operation.on('error', reject);
    operation.setTimeout(5000, () => operation.destroy(new Error('HTTP fixture timed out')));
    operation.end(body ? JSON.stringify(body) : undefined);
  });
}

/** Khởi động HTTP từ đúng bản mã đã sao chép, với dữ liệu mới và mạng Remote fixture. */
async function verifyListeners(createApplication, distribution, directory) {
  const dataDirectory = path.join(directory, 'data-fixture');
  const application = createApplication({
    repoRoot: directory, dataDir: dataDirectory, expectedPassword: ownerPassword,
    system: { networkInterfaces: () => ({ ethernet: [{ address: '192.168.32.10', family: 'IPv4', internal: false }] }) },
  });
  try {
    const listening = once(application.server, 'listening');
    application.server.listen(0, '127.0.0.1');
    await listening;
    const sourcePort = application.server.address().port;
    const login = await send(sourcePort, '/api/auth/login', { body: { username: 'owner', password: ownerPassword } });
    assert.equal(login.status, 200);
    const { token } = JSON.parse(login.body);
    const enabled = await send(sourcePort, '/api/remote/web-access', { token, body: { enabled: true } });
    assert.equal(enabled.status, 200);
    const remote = new URL(JSON.parse(enabled.body).preferredUrl);
    const remotePassword = fileSystem.readFileSync(path.join(dataDirectory, 'owner_local_secret.key'), 'utf8').trim();
    const remoteLogin = await send(Number(remote.port), '/api/auth/login', {
      host: remote.host, body: { username: 'owner', password: remotePassword },
    });
    assert.equal(remoteLogin.status, 200);
    const { token: remoteToken } = JSON.parse(remoteLogin.body);
    // Cùng một allowlist và header phải có hiệu lực trước login trên hai cổng.
    for (const [port, host, remoteListener] of [[sourcePort, 'localhost', false], [Number(remote.port), remote.host, true]]) {
      const listenerToken = remoteListener ? remoteToken : token;
      for (const [pathname, asset] of distribution.entries()) {
        const response = await send(port, pathname, { host });
        assert.equal(response.status, 200, pathname);
        assert.equal(response.headers['content-type'], asset.contentType);
        assert.equal(response.headers['cache-control'], 'no-store');
        assert.equal(response.headers['x-content-type-options'], 'nosniff');
        assert.deepEqual(response.body, fileSystem.readFileSync(asset.filePath), pathname);
      }
      const applicationScript = await send(port, '/app.js', { host });
      const favicon = await send(port, '/favicon.ico', { host });
      assert.equal(favicon.status, 204);
      assert.equal(favicon.body.length, 0);
      assert.equal(applicationScript.status, 200);
      assert.deepEqual((await send(port, '/views/app.js', { host })).body, applicationScript.body);
      assert.match(applicationScript.body.toString(), /buildWorkspaceViewModel/);
      assert.deepEqual((await send(port, '/styles.css', { host })).body, (await send(port, '/views/styles.css', { host })).body);
      for (const pathname of ['/assets/missing.js', '/.vite/manifest.json', '/frontend/src/main.tsx', '/src/server.mjs',
        '/api/not-a-route', '/assets/%2e%2e/index.html', '/index%2ehtml']) {
        assert.equal((await send(port, pathname, { host })).status, remoteListener ? 401 : 404, pathname);
        if (remoteListener) assert.equal((await send(port, pathname, { host, token })).status, 401, pathname);
        assert.equal((await send(port, pathname, { host, token: listenerToken })).status, 404, pathname);
      }
      assert.equal((await send(port, '/api/state', { host })).status, 401);
    }
  } finally {
    await application.close();
  }
}

test('S31-AC-06 source và mô hình thư mục Portable dùng cùng HTTP entry, MIME, alias và Remote auth', async (context) => {
  const testDirectory = fileSystem.mkdtempSync(path.join(operatingSystem.tmpdir(), 'harness-phase3-distribution-'));
  context.after(() => fileSystem.rmSync(testDirectory, { recursive: true, force: true, maxRetries: 3 }));
  const source = loadFrontendDistribution();
  verifyFrontendDistributionTree(source);
  const sourceProject = path.join(testDirectory, 'source-project');
  const portable = path.join(testDirectory, 'portable');
  fileSystem.mkdirSync(sourceProject);
  fileSystem.mkdirSync(portable);
  await verifyListeners(createHarnessServer, source, sourceProject);
  await fileSystemPromises.cp(path.join(applicationDirectory, 'src'), path.join(portable, 'src'), { recursive: true });
  await fileSystemPromises.cp(source.directory, path.join(portable, 'dist'), { recursive: true });
  fileSystem.writeFileSync(path.join(portable, '.portable'), '{}');
  assert.equal(resolveFrontendDirectory(portable), path.join(portable, 'dist'));
  const { createHarnessServer: createPortable } = await import(pathToFileURL(path.join(portable, 'src', 'server.mjs')).href);
  await verifyListeners(createPortable, loadFrontendDistribution(resolveFrontendDirectory(portable)), portable);
  fileSystem.unlinkSync(path.join(portable, 'dist', '.vite', 'manifest.json'));
  assert.throws(() => createPortable({ repoRoot: portable, dataDir: path.join(portable, 'never-created') }),
    /ERR_FRONTEND_DISTRIBUTION.+npm run build:frontend/u);
  assert.equal(fileSystem.existsSync(path.join(portable, 'never-created')), false);
});

test('S31-AC-11 packager dừng trước khi tạo đích nếu thiếu build, mất chunk hoặc thừa tệp', async (context) => {
  const testDirectory = fileSystem.mkdtempSync(path.join(operatingSystem.tmpdir(), 'harness-phase3-package-'));
  context.after(() => fileSystem.rmSync(testDirectory, { recursive: true, force: true, maxRetries: 3 }));
  const sourceRoot = path.join(testDirectory, 'source');
  const destination = path.join(testDirectory, 'output');
  const outputDirectoryField = 'outDir';
  const options = { sourceRoot, [outputDirectoryField]: destination };
  const distributionDirectory = resolveFrontendDirectory(sourceRoot);
  fileSystem.mkdirSync(sourceRoot);
  assert.throws(() => packageWindowsPortable(options), /ERR_FRONTEND_DISTRIBUTION/u);
  assert.equal(fileSystem.existsSync(destination), false);
  await fileSystemPromises.cp(loadFrontendDistribution().directory, distributionDirectory, { recursive: true });
  const entry = [...loadFrontendDistribution(distributionDirectory).entries()].find(([, asset]) => asset.contentType.startsWith('text/javascript'));
  const entryBytes = fileSystem.readFileSync(entry[1].filePath);
  fileSystem.unlinkSync(entry[1].filePath);
  assert.throws(() => packageWindowsPortable(options), /ERR_FRONTEND_DISTRIBUTION/u);
  assert.equal(fileSystem.existsSync(destination), false);
  fileSystem.writeFileSync(entry[1].filePath, entryBytes);
  const extraPath = path.join(distributionDirectory, 'foreign.ts');
  fileSystem.writeFileSync(extraPath, '');
  assert.throws(() => packageWindowsPortable(options), /Tệp ngoài manifest/u);
  assert.equal(fileSystem.existsSync(destination), false);
  fileSystem.unlinkSync(extraPath);
  const manifestPath = path.join(distributionDirectory, '.vite', 'manifest.json');
  const manifest = JSON.parse(fileSystem.readFileSync(manifestPath, 'utf8'));
  manifest['index.html'].dynamicImports = ['missing'];
  fileSystem.writeFileSync(manifestPath, JSON.stringify(manifest));
  assert.throws(() => packageWindowsPortable(options), /Manifest thiếu liên kết dynamicImports/u);
  assert.equal(fileSystem.existsSync(destination), false);
});

test('Manifest đọc được import, dynamic import và asset chung, từ chối URL trùng hoặc liên kết ra ngoài dist', async (context) => {
  const directory = fileSystem.mkdtempSync(path.join(operatingSystem.tmpdir(), 'harness-phase3-graph-'));
  context.after(() => fileSystem.rmSync(directory, { recursive: true, force: true, maxRetries: 3 }));
  const distribution = path.join(directory, 'dist');
  await fileSystemPromises.cp(loadFrontendDistribution().directory, distribution, { recursive: true });
  const manifestPath = path.join(distribution, '.vite', 'manifest.json');
  const manifest = JSON.parse(fileSystem.readFileSync(manifestPath, 'utf8'));
  const assetsDirectory = path.join(distribution, 'assets');
  fileSystem.writeFileSync(path.join(assetsDirectory, 'shared.js'), 'export const shared = true;');
  fileSystem.writeFileSync(path.join(assetsDirectory, 'deferred.js'), 'export const deferred = true;');
  fileSystem.writeFileSync(path.join(assetsDirectory, 'shared.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  manifest['index.html'].imports = ['shared'];
  manifest['index.html'].dynamicImports = ['deferred'];
  manifest.shared = { file: 'assets/shared.js', assets: ['assets/shared.svg'] };
  manifest.deferred = { file: 'assets/deferred.js', assets: ['assets/shared.svg'] };
  fileSystem.writeFileSync(manifestPath, JSON.stringify(manifest));
  const graph = loadFrontendDistribution(distribution);
  verifyFrontendDistributionTree(graph);
  assert.equal(graph.get('/assets/deferred.js').contentType, 'text/javascript; charset=utf-8');
  assert.equal(graph.get('/assets/shared.svg').contentType, 'image/svg+xml');
  manifest.duplicate = { file: 'assets/shared.js' };
  fileSystem.writeFileSync(manifestPath, JSON.stringify(manifest));
  assert.throws(() => loadFrontendDistribution(distribution), /Nhiều mục manifest/u);
  delete manifest.duplicate;
  const outside = path.join(directory, 'outside');
  fileSystem.mkdirSync(outside);
  fileSystem.writeFileSync(path.join(outside, 'chunk.js'), '');
  fileSystem.symlinkSync(outside, path.join(assetsDirectory, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  manifest.deferred.file = 'assets/linked/chunk.js';
  fileSystem.writeFileSync(manifestPath, JSON.stringify(manifest));
  assert.throws(() => loadFrontendDistribution(distribution), /Đường dẫn bản dựng không an toàn/u);
});

test('S31-AC-11 Clean-Room phát hiện sửa byte, xóa chunk hoặc tệp ngoài danh sách', async (context) => {
  const directory = fileSystem.mkdtempSync(path.join(operatingSystem.tmpdir(), 'harness-phase3-integrity-'));
  context.after(() => fileSystem.rmSync(directory, { recursive: true, force: true, maxRetries: 3 }));
  await fileSystemPromises.cp(loadFrontendDistribution().directory, path.join(directory, 'dist'), { recursive: true });
  const distribution = loadFrontendDistribution(path.join(directory, 'dist'));
  const frontendFiles = [...new Set([...distribution.entries()].map(([, asset]) => asset.filePath))]
    .map((file) => path.relative(directory, file).split(path.sep).join('/'));
  const requiredFiles = ['.portable', 'Start-AgentHarness.cmd', 'Launch-AgentHarness-GUI.vbs', 'src/server.mjs',
    'scripts/windows_m4_guard.c', 'scripts/windows_m4_guard.exe'];
  // Máy chạy chỉ cần các tệp tối thiểu để kiểm hàm phát hiện sửa đổi. Không chạy bản fixture này.
  for (const name of requiredFiles) {
    const destination = path.join(directory, name);
    fileSystem.mkdirSync(path.dirname(destination), { recursive: true });
    fileSystem.writeFileSync(destination, 'fixture');
  }
  const files = [...frontendFiles, ...requiredFiles, 'dist/.vite/manifest.json'].sort().map((name) => ({
    path: name, sha256: createHash('sha256').update(fileSystem.readFileSync(path.join(directory, name))).digest('hex'),
  }));
  const packageSha256 = createHash('sha256').update(files.map((file) => `${file.path}\n${file.sha256}\n`).join('')).digest('hex');
  fileSystem.writeFileSync(path.join(directory, 'RELEASE_MANIFEST.json'), JSON.stringify({
    appName: 'AgentHarness-Windows-Portable', version: '2.0.0', releaseStage: 'CANDIDATE_PRE_CTO',
    ticketId: 'TASK-2026-1126-HARNESS-M2', candidateRevision: 'HEAD', ctoApprovals: [], fileCount: files.length, files, packageSha256,
  }));
  assert.equal(verifyManifest(directory).packageSha256, packageSha256);
  const stylesheet = files.find((file) => file.path.endsWith('.css'));
  const modifiedPath = path.join(directory, stylesheet.path);
  const original = fileSystem.readFileSync(modifiedPath);
  fileSystem.appendFileSync(modifiedPath, ' ');
  assert.throws(() => verifyManifest(directory));
  fileSystem.unlinkSync(modifiedPath);
  assert.throws(() => verifyManifest(directory));
  fileSystem.writeFileSync(modifiedPath, original);
  fileSystem.writeFileSync(path.join(directory, 'dist', 'extra.txt'), 'fixture');
  assert.throws(() => verifyManifest(directory));
});

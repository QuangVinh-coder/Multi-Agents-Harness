/** Kiểm tra bản Portable với thư mục gói, dữ liệu và dự án riêng. */
import assert from 'node:assert/strict';
import fileSystem from 'node:fs';
import os from 'node:os';
import filePath from 'node:path';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
import { packageWindowsPortable } from './package_windows.mjs';
import { loadFrontendDistribution, verifyFrontendDistributionTree } from '../src/controllers/frontend_distribution.mjs';
import { hashProjectRoot } from '../src/core/workspace_isolation.mjs';

/** Kiểm tra manifest với tệp thật trong gói và xác nhận các tệp khởi chạy cần có.
 * @param {string} directory Thư mục gói Portable vừa tạo.
 * @returns {object} Manifest đã xác minh.
 * @throws Khi manifest, mã băm hoặc danh sách tệp không khớp gói.
 */
export function verifyManifest(directory) {
  const manifest = JSON.parse(fileSystem.readFileSync(filePath.join(directory, 'RELEASE_MANIFEST.json'), 'utf8'));
  const files = [];
  /** Gom đường dẫn và mã băm của từng tệp trong gói, bỏ manifest và vùng dữ liệu. */
  function visit(relativeDir) {
    for (const entry of fileSystem.readdirSync(filePath.join(directory, relativeDir), { withFileTypes: true })) {
      const relativePath = filePath.posix.join(relativeDir, entry.name);
      if (relativePath === 'RELEASE_MANIFEST.json' || relativePath === 'data') continue;
      if (entry.isDirectory()) {
        visit(relativePath);
      } else {
        assert.ok(entry.isFile(), `Expected a regular package file at ${relativePath}`);
        const bytes = fileSystem.readFileSync(filePath.join(directory, relativePath));
        files.push({ path: relativePath, sha256: createHash('sha256').update(bytes).digest('hex') });
      }
    }
  }
  visit('');
  // Dùng cùng thứ tự ký tự như bộ đóng gói để mã băm khớp trên các máy có ngôn ngữ khác nhau.
  files.sort((left, right) => {
    if (left.path < right.path) return -1;
    if (left.path > right.path) return 1;
    return 0;
  });
  const records = files.map(({ path: filePath, sha256 }) => filePath + '\n' + sha256 + '\n').join('');
  const packageSha256 = createHash('sha256').update(records).digest('hex');
  assert.equal(manifest.appName, 'AgentHarness-Windows-Portable');
  assert.equal(manifest.version, '2.0.0');
  assert.equal(manifest.releaseStage, 'CANDIDATE_PRE_CTO');
  assert.equal(manifest.ticketId, 'TASK-2026-1126-HARNESS-M2');
  assert.equal(manifest.candidateRevision, 'HEAD');
  assert.deepEqual(manifest.ctoApprovals, []);
  assert.equal(manifest.fileCount, files.length);
  assert.deepEqual(manifest.files, files);
  assert.equal(manifest.packageSha256, packageSha256);
  for (const file of ['.portable', 'Start-AgentHarness.cmd', 'Launch-AgentHarness-GUI.vbs', 'src/server.mjs',
    'scripts/windows_m4_guard.c', 'scripts/windows_m4_guard.exe', 'dist/index.html', 'dist/.vite/manifest.json']) {
    assert.ok(files.some((entry) => entry.path === file), `Missing ${file}`);
  }
  verifyFrontendDistributionTree(loadFrontendDistribution(filePath.join(directory, 'dist')));
  return manifest;
}

/** So mã băm HTML, JS và CSS nhận qua HTTP với tệp đúng trong gói đã xác minh. */
async function verifyFrontendResponses(baseUrl, directory, manifest) {
  const distribution = loadFrontendDistribution(filePath.join(directory, 'dist'));
  const hashes = new Map(manifest.files.map((file) => [file.path, file.sha256]));
  // Chỉ tải tệp thực được dùng làm HTML, stylesheet hoặc bundle của bản Portable.
  for (const [urlPath, asset] of distribution.entries()) {
    if (!asset.contentType.startsWith('text/')) continue;
    const relativePath = filePath.relative(directory, asset.filePath).split(filePath.sep).join('/');
    const response = await fetch(baseUrl + urlPath, { signal: AbortSignal.timeout(5_000) });
    assert.equal(response.status, 200, urlPath);
    assert.equal(response.headers.get('content-type'), asset.contentType, urlPath);
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff', urlPath);
    assert.equal(response.headers.get('cache-control'), 'no-store', urlPath);
    assert.equal(createHash('sha256').update(new Uint8Array(await response.arrayBuffer())).digest('hex'),
      hashes.get(relativePath), urlPath);
  }
}

/** Chạy helper trong gói với fixture và tệp dấu kiểm đặt ở thư mục dữ liệu tạm. */
async function verifyWindowsM4Guard(packageDirectory, fixtureDirectory) {
  const helperPath = filePath.join(packageDirectory, 'scripts', 'windows_m4_guard.exe');
  const fixturePath = filePath.join(fixtureDirectory, 'windows-m4-job-fixture.mjs');
  const fixtureSource = `
import fileSystem from 'node:fs';
import { spawn } from 'node:child_process';

const [role, parentMarkerPath, heartbeatPath] = process.argv.slice(2);
if (role === 'grandchild') {
  setInterval(() => fileSystem.appendFileSync(heartbeatPath, '.'), 20);
  // Cho tiến trình tự thoát nếu fixture gặp lỗi trước khi gửi yêu cầu Hủy.
  setTimeout(() => process.exit(0), 10_000);
} else {
  // Tắt cơ chế Node tự dọn tiến trình con khi tiến trình gốc thoát để kiểm chính Job của Harness.
  spawn(process.execPath, [process.argv[1], 'grandchild', parentMarkerPath, heartbeatPath], {
    shell: false, detached: true, windowsHide: true, stdio: 'ignore',
  });
  fileSystem.writeFileSync(parentMarkerPath, String(process.pid));
  process.stdout.write('FIXTURE_READY\\n');
  setTimeout(() => process.exit(0), 150);
}
`;
  fileSystem.writeFileSync(fixturePath, fixtureSource, 'utf8');

  /** Khởi chạy fixture qua helper với handshake rỗng trong thư mục tạm. */
  function startFixture(parentMarkerPath, heartbeatPath, shouldStart = true) {
    const child = spawn(helperPath, ['--m4-run-v1', process.execPath, fixturePath,
      'parent', parentMarkerPath, heartbeatPath], {
      cwd: fixtureDirectory, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    });
    let standardOutput = '';
    let standardError = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { standardOutput += chunk; });
    child.stderr.on('data', (chunk) => { standardError += chunk; });
    const close = once(child, 'close');
    const startFrame = Buffer.alloc(5);
    startFrame[0] = 'S'.charCodeAt(0);
    startFrame.writeUInt32LE(0, 1);
    const ready = shouldStart ? new Promise((resolve, reject) => {
      const poll = () => {
        if (standardOutput.includes('FIXTURE_READY')) return resolve();
        if (child.exitCode !== null) return reject(new Error(`Guard fixture exited early: ${standardError}`));
        setTimeout(poll, 10);
      };
      poll();
    }) : Promise.resolve();
    if (shouldStart) child.stdin.write(startFrame);
    return { child, close, ready, getStandardError: () => standardError };
  }

  /** Xác nhận một tệp fixture xuất hiện sau khi cây tiến trình được khởi chạy. */
  async function waitForFile(path) {
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      if (fileSystem.existsSync(path)) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.fail(`Guard fixture did not create ${path}`);
  }

  /** Chờ helper kết thúc với giới hạn để không biến smoke test thành tiến trình treo. */
  async function waitForClose(fixture) {
    let timeoutId;
    const result = await Promise.race([
      fixture.close.then(([code, signal]) => ({ code, signal })),
      new Promise((resolve) => { timeoutId = setTimeout(() => resolve(null), 5000); }),
    ]);
    clearTimeout(timeoutId);
    assert.ok(result, `Guard helper did not close: ${fixture.getStandardError()}`);
    return result;
  }

  const prelaunchMarker = filePath.join(fixtureDirectory, 'guard-prelaunch.marker');
  const prelaunchHeartbeat = filePath.join(fixtureDirectory, 'guard-prelaunch.heartbeat');
  const prelaunch = startFixture(prelaunchMarker, prelaunchHeartbeat, false);
  prelaunch.child.stdin.write('C');
  const prelaunchResult = await waitForClose(prelaunch);
  assert.equal(prelaunchResult.code, 130);
  assert.equal(fileSystem.existsSync(prelaunchMarker), false);

  for (const controlAction of ['cancel', 'disconnect']) {
    const parentMarker = filePath.join(fixtureDirectory, `guard-${controlAction}.marker`);
    const heartbeatPath = filePath.join(fixtureDirectory, `guard-${controlAction}.heartbeat`);
    const fixture = startFixture(parentMarker, heartbeatPath);
    await fixture.ready;
    await waitForFile(parentMarker);
    await new Promise((resolve) => setTimeout(resolve, 350));
    assert.equal(fixture.child.exitCode, null, 'Helper must stay alive while a Job descendant remains.');
    assert.ok(fileSystem.statSync(heartbeatPath).size > 0, 'Job descendant must be running before cancellation.');

    if (controlAction === 'cancel') fixture.child.stdin.write('C');
    else fixture.child.stdin.end();
    const result = await waitForClose(fixture);
    assert.equal(result.code, 130);
    const heartbeatSizeAfterClose = fileSystem.statSync(heartbeatPath).size;
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(fileSystem.statSync(heartbeatPath).size, heartbeatSizeAfterClose,
      'The Job descendant must stop before the helper confirms cancellation.');
  }
}

/** Xóa thư mục tạm của bài kiểm thử và xác nhận thư mục đã biến mất. */
function removeTempDir(directory) {
  if (!directory) return;
  // Windows có thể còn giữ tệp một lúc sau khi tiến trình chạy gói đã thoát.
  fileSystem.rmSync(directory, { recursive: true, force: true, maxRetries: 25, retryDelay: 200 });
  assert.ok(!fileSystem.existsSync(directory), `Temporary directory still exists at ${directory}`);
}

/**
 * Mở server loopback từ bản Portable mới hoặc có sẵn, kiểm API và dữ liệu sau khi mở lại.
 * @param {object} [options] Thư mục do bên gọi giữ hoặc cờ giữ lại thư mục tạm sau khi thành công.
 * @returns Kết quả smoke test cùng mã băm của gói đã kiểm.
 * @throws Khi manifest, API hoặc việc dọn thư mục tạm không đạt kiểm tra.
 */
export async function runCleanRoomSmokeTest({
  packageDirectory = process.env.HARNESS_CLEAN_ROOM_PACKAGE_DIR, keepPackageDirectory = false,
} = {}) {
  let cleanAppDir;
  let cleanDataDir;
  let cleanProjectDirectory;
  let passed = false;
  let app;
  let baseUrl;
  let token;

  /** Mở server từ gói và chuyển các thao tác ghi dự án sang thư mục dự án tạm. */
  async function start() {
    const bootstrap = `
      import { createHarnessServer } from './src/server.mjs';
      import { once } from 'node:events';
      const application = createHarnessServer({ repoRoot: process.argv[2], dataDir: process.argv[1] });
      let closing = false;
      async function shutdown() {
        if (closing) return;
        closing = true;
        try {
          await application.close();
          process.exit(0);
        } catch (error) {
          console.error(error);
          process.exit(1);
        }
      }
      process.once('message', async (message) => {
        if (message?.type === 'shutdown') await shutdown();
      });
      process.once('disconnect', shutdown);
      const listening = once(application.server, 'listening');
      application.server.listen(0, '127.0.0.1');
      await listening;
      process.send({ port: application.server.address().port });
    `;
    const child = spawn(process.execPath, ['--input-type=module', '--eval', bootstrap, cleanDataDir, cleanProjectDirectory], {
      cwd: cleanAppDir, windowsHide: true, shell: false, stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    });
    const exited = once(child, 'exit');
    void exited.catch(() => undefined);
    let diagnostics = '';
    child.stderr.on('data', (chunk) => { diagnostics = (diagnostics + chunk).slice(-4096); });
    app = {
      /** Giữ IPC tới khi server đóng SQLite, với mốc dừng cưỡng bức nếu child không thoát. */
      async close() {
        const forceShutdown = setTimeout(() => child.kill('SIGKILL'), 5000);
        let exitTimeout;
        try {
          if (child.connected) child.send({ type: 'shutdown' }, (error) => {
            if (error) child.kill('SIGKILL');
          });
          const [code] = await Promise.race([
            exited,
            new Promise((resolve, reject) => {
              exitTimeout = setTimeout(() => reject(new Error('Clean-Room server chưa thoát sau khi dừng.')), 10_000);
            }),
          ]);
          if (code !== 0) throw new Error(`Clean-Room server thoát với mã ${code}. ${diagnostics}`);
        } finally {
          clearTimeout(forceShutdown);
          clearTimeout(exitTimeout);
        }
      },
    };
    const [message] = await Promise.race([
      once(child, 'message', { signal: AbortSignal.timeout(15_000) }),
      exited.then(([code]) => { throw new Error(`Clean-Room server không mở được (${code}). ${diagnostics}`); }),
    ]);
    assert.ok(Number.isInteger(message.port));
    baseUrl = `http://127.0.0.1:${message.port}`;
  }

  /** Gửi yêu cầu JSON tới máy chủ thử và kiểm tra mã HTTP cùng cờ ok trong phản hồi.
   * @param {string} endpoint Đường dẫn API cần gọi.
   * @param {object} options Nội dung gửi, mã HTTP mong đợi và phương thức.
   * @returns {object} Dữ liệu JSON đã nhận.
   * @throws Khi phản hồi sai mã, cờ ok hoặc không đọc được JSON.
   */
  async function request(endpoint, { body, status = 200, method = body === undefined ? 'GET' : 'POST' } = {}) {
    const headers = { Accept: 'application/json' };
    if (token) headers.Authorization = 'Bearer ' + token;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetch(baseUrl + endpoint, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    const result = await response.json();
    assert.equal(response.status, status, `${method} ${endpoint} returned ${JSON.stringify(result)}`);
    assert.equal(result.ok, status < 400);
    return result;
  }

  try {
    cleanAppDir = packageDirectory ? filePath.resolve(packageDirectory)
      : fileSystem.mkdtempSync(filePath.join(os.tmpdir(), 'Agent Harness App-'));
    cleanDataDir = fileSystem.mkdtempSync(filePath.join(os.tmpdir(), 'Agent Harness Data-'));
    cleanProjectDirectory = fileSystem.mkdtempSync(filePath.join(os.tmpdir(), 'Agent Harness Project-'));
    if (!fileSystem.existsSync(filePath.join(cleanAppDir, 'RELEASE_MANIFEST.json'))) {
      packageWindowsPortable({ outDir: cleanAppDir });
    }
    cleanAppDir = fileSystem.realpathSync(cleanAppDir);
    const manifest = verifyManifest(cleanAppDir);
    assert.ok(!fileSystem.existsSync(filePath.join(cleanAppDir, '.agents')));
    // Duyệt cả cha của gói vì Node có thể phân giải dependency cài bên ngoài thư mục Portable.
    for (let directory = cleanAppDir; ; directory = filePath.dirname(directory)) {
      assert.ok(!fileSystem.existsSync(filePath.join(directory, 'node_modules')), directory);
      if (filePath.dirname(directory) === directory) break;
    }
    assert.ok(!manifest.files.some((entry) => /(?:^|\/)(?:node_modules|playwright)(?:\/|$)/i.test(entry.path)),
      'RELEASE_MANIFEST.json must never contain Playwright or node_modules.');
    await verifyWindowsM4Guard(cleanAppDir, cleanDataDir);
    await start();
    await verifyFrontendResponses(baseUrl, cleanAppDir, manifest);

    const generatedSecret = fileSystem.readFileSync(filePath.join(cleanDataDir, 'owner_local_secret.key'), 'utf8').trim();
    assert.ok(generatedSecret.length >= 16);
    const login = await request('/api/auth/login', { body: { username: 'owner', password: generatedSecret } });
    token = login.token;
    assert.ok(token);
    assert.equal(login.activeSlotId, 'acc1-business');
    const { task } = await request('/api/tasks', { status: 201, body: {
      clientRequestId: 'clean-room-smoke-task', title: 'Kiểm thử phát hành Windows Portable',
      prompt: 'Kiểm tra hợp đồng UI và API cho dữ liệu điểm.', taskType: 'CROSS_DOMAIN_UI_API',
    } });
    assert.deepEqual(task.requiredCtoDomains, ['ui', 'backend']);
    const { taskId } = task;
    const { grant } = await request('/api/grants/approve', { body: {
      taskId, ownerApprovalOlId: 'OL-CLEAN-ROOM', slots: task.recommendedSlots,
    } });
    assert.equal(grant.taskId, taskId);
    const laneId = 'lane-clean-room';
    const { lane: revA } = await request('/api/lanes/dispatch', { status: 201, body: { taskId, laneId } });
    const { message: question } = await request('/api/mailbox/send', { status: 201, body: {
      taskId, laneId, fromActor: 'LEAD_UI', toActor: 'LEAD_BACKEND',
      candidateRevision: revA.candidateRevision, body: 'API biểu diễn điểm chưa nhập như thế nào?',
    } });
    const findingPayload = { studentId: 'SV01', scoreZero: 0, scoreUnset: null, note: '' };
    const { message: finding } = await request('/api/mailbox/send', { status: 201, body: {
      taskId, laneId, replyTo: question.msgId, msgType: 'FINDING', fromActor: 'TESTER', toActor: 'EXECUTOR',
      candidateRevision: revA.candidateRevision, body: 'F-01', dataPayload: findingPayload,
    } });
    assert.equal(finding.replyTo, question.msgId);
    assert.deepEqual(finding.dataPayload, findingPayload);
    const { lane: revB } = await request('/api/lanes/mutate-diff', { body: {
      laneId, newDiffSummary: 'Revision B preserves zero and null', actorSlotId: 'acc1-business',
    } });
    const candidateRevision = revB.candidateRevision;
    assert.notEqual(candidateRevision, revA.candidateRevision);
    const ctoUi = { laneId, role: 'CTO', actorId: 'cto-ui-smoke', domain: 'ui', candidateRevision, decision: 'APPROVE' };
    const earlyCto = await request('/api/verdicts', { status: 409, body: ctoUi });
    assert.equal(earlyCto.error, 'ERR_QA_PASS_REQUIRED_BEFORE_CTO');
    await request('/api/verdicts', { status: 201, body: {
      laneId, role: 'QA', actorId: 'qa-clean-room', candidateRevision, decision: 'PASS',
    } });
    await request('/api/verdicts', { status: 201, body: ctoUi });
    await request('/api/verdicts', { status: 201, body: { ...ctoUi, domain: 'backend', actorId: 'cto-backend-smoke' } });
    const { integratedReceipt } = await request('/api/lanes/integrate', { body: { laneId, expectedRevision: candidateRevision } });
    assert.ok(integratedReceipt.receiptId);
    assert.equal(integratedReceipt.revision, candidateRevision);
    assert.deepEqual(integratedReceipt.ctoApprovals.map(({ domain }) => domain), ['ui', 'backend']);

    const openLaneId = 'lane-clean-room-continuation';
    await request('/api/lanes/dispatch', { status: 201, body: { taskId, laneId: openLaneId } });
    const classificationPath = '/api/projects/' + hashProjectRoot(fileSystem.realpathSync.native(cleanProjectDirectory)) +
      '/data-classification';
    await request(classificationPath, { method: 'PUT', body: { dataClassification: 'WORK_CONFIDENTIAL' } });
    const blockedFailover = await request('/api/agent/simulate-429', { status: 403, body: { laneId: openLaneId } });
    assert.equal(blockedFailover.error, 'ERROR_CROSS_WORKSPACE_BOUNDARY_BLOCKED');
    assert.equal(blockedFailover.activeWorkspace, 'NONE');
    assert.equal(blockedFailover.activeSlotId, null);
    const usage = await request('/api/usage');
    for (const platform of ['antigravity', 'codex']) {
      assert.equal(usage[platform].iconId, `icon-${platform}`);
      assert.match(usage[platform].iconSvg, new RegExp(`<svg\\b[^>]*data-testid="icon-${platform}"`));
    }
    assert.equal(usage.codex.workspaces.find((slot) => slot.slotId === 'acc1-business').usedPct, 100);
    const reconciled = await request('/api/agent/reconcile', { body: {} });
    assert.equal(reconciled.source, 'STANDALONE_SQLITE_RECONCILE');
    assert.ok(reconciled.reconciledLanes.some((lane) => lane.laneId === laneId));
    const denied = await request('/api/agent/test-grant', { status: 403, body: { mode: 'FORBIDDEN_FLASH_MODEL' } });
    assert.equal(denied.decision, 'DENIED');
    assert.equal(denied.cliStderrCode, 'ERR_FORBIDDEN_MODEL');
    const beforeRestart = await request('/api/state');

    await app.close();
    app = null;
    for (const suffix of ['-wal', '-shm']) {
      assert.ok(!fileSystem.existsSync(filePath.join(cleanDataDir, 'harness_state.db' + suffix)));
    }
    await start();
    await verifyFrontendResponses(baseUrl, cleanAppDir, manifest);
    const restored = await request('/api/state');
    assert.deepEqual(restored, beforeRestart);
    assert.equal(restored.session.activeSlotId, null);
    assert.equal(restored.tasks.find((item) => item.taskId === taskId).status, 'INTEGRATED');
    assert.deepEqual(restored.lanes.find((lane) => lane.laneId === laneId).integratedReceipt, integratedReceipt);
    assert.deepEqual(restored.messages.find((message) => message.msgId === finding.msgId).dataPayload, findingPayload);
    await request('/api/auth/logout', { body: {} });
    const unauthorized = await request('/api/state', { status: 401 });
    assert.equal(unauthorized.error, 'UNAUTHORIZED');
    assert.equal(verifyManifest(cleanAppDir).packageSha256, manifest.packageSha256);
    passed = true;
    return { ok: true, manifestVerified: true, cleanRoomE2ePassed: true, packageSha256: manifest.packageSha256,
      ...(packageDirectory || keepPackageDirectory ? { packageDirectory: cleanAppDir } : {}) };
  } finally {
    try {
      await app?.close();
    } finally {
      try {
        removeTempDir(cleanDataDir);
      } finally {
        try {
          removeTempDir(cleanProjectDirectory);
        } finally {
          if (!packageDirectory && (!keepPackageDirectory || !passed)) removeTempDir(cleanAppDir);
        }
      }
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(JSON.stringify(await runCleanRoomSmokeTest(), null, 2));
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
}

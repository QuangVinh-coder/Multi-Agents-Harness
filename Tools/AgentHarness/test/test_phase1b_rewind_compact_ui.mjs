import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import fileSystem from 'node:fs';
import operatingSystem from 'node:os';
import filePath from 'node:path';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createHttpHarnessServer } from '../src/controllers/hypertext_transfer_protocol_controller.mjs';
import { buildCapabilitySnapshotV2 } from '../src/core/provider_capability_discovery.mjs';
import { SCOPED_PROJECT_TRACKING_MODE } from '../src/core/workspace_isolation.mjs';

const testDirectory = filePath.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = filePath.resolve(testDirectory, '../../..');
const modelPolicyPath = filePath.join(repositoryRoot, '.agents', 'config', 'model-policy.json');
const canonicalPath = fileSystem.realpathSync.native;

/** Ghi quyền chọn Sol cho hồ sơ Codex fixture vừa đăng ký. Luồng chat đối chiếu snapshot với danh tính trong SQLite. */
function seedCodexCapability(dataDirectory, profileIdentifier) {
  const database = new DatabaseSync(filePath.join(dataDirectory, 'harness_state.db'));
  try {
    const profile = database.prepare(
      'SELECT physical_dir_key, workspace_id, canonical_user_id FROM account_profiles WHERE profile_id = ?',
    ).get(profileIdentifier);
    const identityRevision = createHash('sha256').update([
      'codex', 'official_cli', profile.physical_dir_key, profile.workspace_id ?? '', profile.canonical_user_id ?? '',
    ].join('\0')).digest('hex');
    const capability = buildCapabilitySnapshotV2({
      profileId: profileIdentifier,
      provider: 'codex',
      identityRevision,
      workspaceIdentifier: profile.workspace_id,
      catalogModels: [{ modelId: 'gpt-6.2-sol', supportedEfforts: ['high'] }],
    });
    database.prepare('UPDATE account_profiles SET capabilities_json = ? WHERE profile_id = ?')
      .run(JSON.stringify(capability), profileIdentifier);
  } finally {
    database.close();
  }
}

/** Tạo cụm thư mục tạm sạch cho máy chủ kiểm thử Slice 1B-2. */
function createSliceFixtureDirectories(prefix) {
  const baseDirectory = fileSystem.mkdtempSync(filePath.join(operatingSystem.tmpdir(), prefix));
  const projectDirectory = filePath.join(baseDirectory, 'project');
  const dataDirectory = filePath.join(baseDirectory, 'data');
  const authenticationDirectory = filePath.join(baseDirectory, 'authentication');
  for (const directory of [projectDirectory, dataDirectory, authenticationDirectory]) {
    fileSystem.mkdirSync(directory, { recursive: true });
  }
  fileSystem.writeFileSync(filePath.join(projectDirectory, 'README.md'), '# Fixture Project\n', 'utf8');
  return { baseDirectory, projectDirectory, dataDirectory, authenticationDirectory };
}

/** Khởi chạy server HTTP cục bộ và đăng nhập phiên Owner. */
async function startFixtureServer(fixture, extraM32Options = {}) {
  const ownerPasscode = randomUUID();
  const application = createHttpHarnessServer({
    repoRoot: fixture.projectDirectory,
    dataDir: fixture.dataDirectory,
    expectedPassword: ownerPasscode,
    m32: {
      policyPath: modelPolicyPath,
      authRoots: [canonicalPath(fixture.authenticationDirectory)],
      executables: { codex: null },
      brokerDir: filePath.join(fixture.dataDirectory, 'broker'),
      workspaceAllowlist: { mode: SCOPED_PROJECT_TRACKING_MODE, allowlist: [] },
      inspectProcess: () => ({ status: 'ALIVE', startTimeMs: 4321 }),
      ...extraM32Options,
    },
  });
  const listening = once(application.server, 'listening');
  application.server.listen(0, '127.0.0.1');
  await listening;
  const serverUrl = `http://127.0.0.1:${application.server.address().port}`;
  let token;
  try {
    const loginResponse = await fetch(`${serverUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: serverUrl, Connection: 'close' },
      body: JSON.stringify({ username: 'owner', password: ownerPasscode }),
    });
    const loginBody = await loginResponse.json();
    assert.equal(loginResponse.status, 200, JSON.stringify(loginBody));
    token = loginBody.token;
  } catch (error) {
    await application.close();
    throw error;
  }

  /** Gửi yêu cầu JSON đã xác thực Bearer tới server fixture. */
  async function requestJson(endpoint, body) {
    const response = await fetch(`${serverUrl}${endpoint}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        Connection: 'close',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    return { status: response.status, body: await response.json() };
  }

  return { application, serverUrl, password: ownerPasscode, token, requestJson };
}

test('1B-2 · N07 Rewind blocks WAITING_USAGE with 409, surfaces UNCERTAIN, supports Edit Message, Cancel and server-confirmed Compact', async () => {
  const fixture = createSliceFixtureDirectories('harness-1b2-api-');
  const activeRunGate = Promise.withResolvers();
  let shouldHoldFirstRun = false;
  const server = await startFixtureServer(fixture, {
    chatExecutor: async (input) => {
      if (shouldHoldFirstRun) {
        shouldHoldFirstRun = false;
        await Promise.race([
          activeRunGate.promise,
          new Promise((resolve) => input.signal?.addEventListener('abort', resolve, { once: true })),
        ]);
        if (input.signal?.aborted) {
          return { exitCode: 1, processExited: true, outputDrained: true, stopConfirmed: true, quotaFailure: null };
        }
      }
      await input.onOutput?.(`Phản hồi cho: ${input.text}`);
      return { exitCode: 0, processExited: true, outputDrained: true, stopConfirmed: false, quotaFailure: null };
    },
  });

  try {
    const policyReply = await server.requestJson('/api/model-policy');
    const projectIdentifier = policyReply.body.projectId;
    const profileDirectory = filePath.join(canonicalPath(fixture.authenticationDirectory), 'codex-chat');
    fileSystem.mkdirSync(profileDirectory, { recursive: true });
    assert.equal((await server.requestJson('/api/account-profiles', {
      projectId: projectIdentifier,
      profileId: 'codex-chat',
      provider: 'codex',
      workspaceType: 'PERSONAL',
      authDir: profileDirectory,
    })).status, 201);
    seedCodexCapability(fixture.dataDirectory, 'codex-chat');

    const taskReply = await server.requestJson('/api/tasks', {
      clientRequestId: 'slice-1b2-task',
      title: 'Slice 1B-2 Rewind Compact Edit',
      prompt: 'Khởi tạo phiên kiểm thử',
      taskType: 'UI_ONLY',
    });
    assert.equal(taskReply.status, 201);
    const taskIdentifier = taskReply.body.task.taskId;

    // 1. Kiểm tra Cancel (/api/chat/stop) trên lượt đang chạy.
    shouldHoldFirstRun = true;
    const heldReply = await server.requestJson('/api/chat/stream', {
      projectId: projectIdentifier,
      taskId: taskIdentifier,
      requestId: 'slice-1b2-cancel-run',
      text: 'Lượt sẽ bị hủy giữa chừng',
      mode: 'plan_only',
      model: 'gpt-6.2-sol',
      effort: 'high',
      fast: false,
      profileId: 'codex-chat',
    });
    assert.equal(heldReply.status, 202, JSON.stringify(heldReply.body));
    const stopReply = await server.requestJson('/api/chat/stop', {
      projectId: projectIdentifier,
      taskId: taskIdentifier,
      runId: heldReply.body.runId,
    });
    assert.ok([200, 202].includes(stopReply.status), JSON.stringify(stopReply.body));
    activeRunGate.resolve();

    let historyBody = null;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const reply = await server.requestJson(
        `/api/chat/history?projectId=${encodeURIComponent(projectIdentifier)}&taskId=${encodeURIComponent(taskIdentifier)}`,
      );
      historyBody = reply.body;
      const runRecord = historyBody.runs.find((item) => item.runId === heldReply.body.runId);
      if (runRecord && ['STOPPED', 'CANCELLED', 'FAILED', 'COMPLETED'].includes(runRecord.status)) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }

    // 2. Chạy thêm 2 lượt chat hoàn chỉnh để đủ tin cho Edit Message và Compact.
    for (const turnIndex of [1, 2]) {
      const sendReply = await server.requestJson('/api/chat/stream', {
        projectId: projectIdentifier,
        taskId: taskIdentifier,
        requestId: `slice-1b2-turn-${turnIndex}`,
        text: `Tin nhắn kiểm thử số ${turnIndex}`,
        mode: 'plan_only',
        model: 'gpt-6.2-sol',
        effort: 'high',
        fast: false,
        profileId: 'codex-chat',
      });
      assert.equal(sendReply.status, 202, JSON.stringify(sendReply.body));
      for (let attempt = 0; attempt < 40; attempt += 1) {
        const reply = await server.requestJson(
          `/api/chat/history?projectId=${encodeURIComponent(projectIdentifier)}&taskId=${encodeURIComponent(taskIdentifier)}`,
        );
        historyBody = reply.body;
        const runRecord = historyBody.runs.find((item) => item.runId === sendReply.body.runId);
        if (runRecord && runRecord.status === 'COMPLETED') break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }

    const latestUserMessage = historyBody.messages.findLast((item) => item.role === 'USER' && item.source === 'CHAT_V25');
    assert.ok(latestUserMessage, 'Latest user message must exist');

    // 3. Kiểm tra Edit Message (Rewind + replacementText + replacementOptions).
    const editPreviewReply = await server.requestJson('/api/chat/rewind/preview', {
      projectId: projectIdentifier,
      taskId: taskIdentifier,
      targetMessageId: latestUserMessage.messageId,
    });
    assert.equal(editPreviewReply.status, 201, JSON.stringify(editPreviewReply.body));
    const editCommitReply = await server.requestJson('/api/chat/rewind', {
      projectId: projectIdentifier,
      taskId: taskIdentifier,
      previewId: editPreviewReply.body.previewId,
      requestId: 'slice-1b2-edit-commit',
      restoreFiles: false,
      replacementText: 'Tin nhắn đã sửa và gửi lại',
      replacementOptions: {
        mode: 'plan_only',
        model: 'gpt-6.2-sol',
        effort: 'high',
        fast: false,
        profileId: 'codex-chat',
      },
    });
    assert.equal(editCommitReply.status, 200, JSON.stringify(editCommitReply.body));
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const reply = await server.requestJson(
        `/api/chat/history?projectId=${encodeURIComponent(projectIdentifier)}&taskId=${encodeURIComponent(taskIdentifier)}`,
      );
      historyBody = reply.body;
      const latestRun = historyBody.runs.at(-1);
      if (latestRun && latestRun.status === 'COMPLETED' &&
        historyBody.messages.some((item) => item.text === 'Tin nhắn đã sửa và gửi lại')) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.ok(
      historyBody.messages.some((item) => item.text.includes('Phản hồi cho: Tin nhắn đã sửa và gửi lại')),
      'Edit message replacement run must complete and persist assistant reply',
    );

    // 4. Kiểm tra WAITING_USAGE phải chặn Rewind & Compact bằng HTTP 409 ERR_CHAT_RUN_ACTIVE.
    const database = new DatabaseSync(filePath.join(fixture.dataDirectory, 'harness_state.db'));
    try {
      const nowIso = new Date().toISOString();
      database.prepare(`
        INSERT INTO chat_runs (run_id, project_id, task_id, session_id, request_id, body_digest, status, profile_reference, created_at, updated_at)
        VALUES ('waiting-usage-run-1', ?, ?, ?, 'waiting-req-1', ?, 'WAITING_USAGE', 'codex-chat', ?, ?)
      `).run(projectIdentifier, taskIdentifier, taskIdentifier, 'a'.repeat(64), nowIso, nowIso);
    } finally {
      database.close();
    }

    const activeMessage = historyBody.messages.findLast((item) => item.role === 'USER' && item.source === 'CHAT_V25');
    const waitingPreviewReply = await server.requestJson('/api/chat/rewind/preview', {
      projectId: projectIdentifier,
      taskId: taskIdentifier,
      targetMessageId: activeMessage.messageId,
    });
    assert.equal(waitingPreviewReply.status, 409);
    assert.equal(waitingPreviewReply.body.error, 'ERR_CHAT_RUN_ACTIVE');

    const waitingCompactReply = await server.requestJson('/api/chat/compact', {
      projectId: projectIdentifier,
      taskId: taskIdentifier,
    });
    assert.equal(waitingCompactReply.status, 409);
    assert.equal(waitingCompactReply.body.error, 'ERR_CHAT_RUN_ACTIVE');

    // Gỡ run WAITING_USAGE rồi kiểm Compact thật xác nhận từ máy chủ.
    const cleanupDatabase = new DatabaseSync(filePath.join(fixture.dataDirectory, 'harness_state.db'));
    try {
      cleanupDatabase.prepare("DELETE FROM chat_runs WHERE run_id = 'waiting-usage-run-1'").run();
    } finally {
      cleanupDatabase.close();
    }

    const compactReply = await server.requestJson('/api/chat/compact', {
      projectId: projectIdentifier,
      taskId: taskIdentifier,
    });
    assert.equal(compactReply.status, 200, JSON.stringify(compactReply.body));
    assert.equal(compactReply.body.compacted, true);
    assert.ok(compactReply.body.retiredCount >= 2);

    const historyAfterCompact = await server.requestJson(
      `/api/chat/history?projectId=${encodeURIComponent(projectIdentifier)}&taskId=${encodeURIComponent(taskIdentifier)}`,
    );
    assert.equal(historyAfterCompact.status, 200);
    assert.ok(
      historyAfterCompact.body.messages.some((item) => item.text.startsWith('[COMPACT_SUMMARY]')),
      'Compact summary must persist in chat history',
    );
    assert.equal(historyAfterCompact.body.hasUncertainRewindIntent, false);

    // 5. Kiểm tra trạng thái UNCERTAIN hiển thị trên /api/chat/history và chặn Rewind/Compact mới.
    const uncertainDatabase = new DatabaseSync(filePath.join(fixture.dataDirectory, 'harness_state.db'));
    try {
      const nowIso = new Date().toISOString();
      const firstRunId = historyBody.runs[0].runId;
      uncertainDatabase.prepare(`
        INSERT INTO chat_file_history (run_id, project_id, task_id, session_id, lane_id, workspace_device, workspace_file, prepared_sha256, completed_sha256, status, created_at, updated_at)
        VALUES (?, ?, ?, ?, 'lane-uncertain', '1', '2', ?, ?, 'READY', ?, ?)
      `).run(firstRunId, projectIdentifier, taskIdentifier, taskIdentifier, 'b'.repeat(64), 'c'.repeat(64), nowIso, nowIso);
      uncertainDatabase.prepare(`
        INSERT INTO chat_rewind_previews (preview_id, project_id, task_id, session_id, target_message_id, revision, message_ids_json, expires_at, created_at)
        VALUES ('11111111-1111-4111-8111-111111111111', ?, ?, ?, ?, 0, '[]', ?, ?)
      `).run(projectIdentifier, taskIdentifier, taskIdentifier, activeMessage.messageId, nowIso, nowIso);
      uncertainDatabase.prepare(`
        INSERT INTO chat_rewind_file_previews (preview_id, project_id, task_id, session_id, run_id, manifest_sha256, changes_json, created_at)
        VALUES ('11111111-1111-4111-8111-111111111111', ?, ?, ?, ?, ?, '[]', ?)
      `).run(projectIdentifier, taskIdentifier, taskIdentifier, firstRunId, 'c'.repeat(64), nowIso);
      uncertainDatabase.prepare(`
        INSERT INTO chat_rewind_file_intents (intent_id, project_id, task_id, session_id, request_id, preview_id, run_id, manifest_sha256, payload_digest, status, progress_json, created_at, updated_at)
        VALUES ('intent-uncertain-1', ?, ?, ?, 'req-uncertain-1', '11111111-1111-4111-8111-111111111111', ?, ?, ?, 'UNCERTAIN', '{"version":1,"files":[]}', ?, ?)
      `).run(projectIdentifier, taskIdentifier, taskIdentifier, firstRunId, 'c'.repeat(64), 'd'.repeat(64), nowIso, nowIso);
    } finally {
      uncertainDatabase.close();
    }

    const uncertainHistory = await server.requestJson(
      `/api/chat/history?projectId=${encodeURIComponent(projectIdentifier)}&taskId=${encodeURIComponent(taskIdentifier)}`,
    );
    assert.equal(uncertainHistory.status, 200);
    assert.equal(uncertainHistory.body.hasUncertainRewindIntent, true);
    assert.equal(uncertainHistory.body.activeRewindIntentStatus, 'UNCERTAIN');

    const blockedByUncertain = await server.requestJson('/api/chat/compact', {
      projectId: projectIdentifier,
      taskId: taskIdentifier,
    });
    assert.equal(blockedByUncertain.status, 409);
    assert.equal(blockedByUncertain.body.error, 'ERR_CHAT_REWIND_INTENT_ACTIVE');
  } finally {
    await server.application.close();
    fileSystem.rmSync(fixture.baseDirectory, { recursive: true, force: true, maxRetries: 5 });
  }
});

/** Khởi chạy trình duyệt Chromium thật qua Playwright bằng kênh Edge hoặc Chrome có sẵn trên máy. */
async function launchRealPlaywrightBrowser() {
  for (const browserChannel of ['msedge', 'chrome']) {
    try {
      return await chromium.launch({ channel: browserChannel, headless: true });
    } catch {
      // Thử kênh kế tiếp khi máy không cài kênh này.
    }
  }
  return chromium.launch({ headless: true });
}

test('1B-2 · Playwright real interaction verifies Rewind file list (no undefined), workspace_write lane UI and Diff button after F5', async () => {
  const fixture = createSliceFixtureDirectories('harness-1b2-ui-');
  const server = await startFixtureServer(fixture);
  let browser = null;

  try {
    browser = await launchRealPlaywrightBrowser();
    const taskReply = await server.requestJson('/api/tasks', {
      clientRequestId: 'slice-1b2-ui-task',
      title: 'UI F5 Diff and Workspace Write',
      prompt: 'Check UI controls',
      taskType: 'UI_ONLY',
      projectPath: fixture.projectDirectory,
    });
    assert.equal(taskReply.status, 201);
    const taskIdentifier = taskReply.body.task.taskId;

    assert.equal((await server.requestJson('/api/grants/approve', {
      taskId: taskIdentifier,
      ownerApprovalOlId: 'OL-2026-12-02-A02',
      slots: [{ role: 'EXECUTOR', provider: 'codex', model: 'gpt-6.2-sol', effort: 'high', workerCount: 1 }],
    })).status, 200);

    assert.equal((await server.requestJson('/api/lanes/dispatch', {
      taskId: taskIdentifier,
      laneId: 'lane-ui-f5-diff',
      role: 'EXECUTOR',
      provider: 'codex',
      model: 'gpt-6.2-sol',
      effort: 'high',
      workerCount: 1,
    })).status, 201);

    assert.equal((await server.requestJson('/api/account-profiles', {
      profileId: 'ui-f5-codex',
      provider: 'codex',
      authDir: fixture.authenticationDirectory,
      workspaceType: 'BUSINESS',
    })).status, 201);
    seedCodexCapability(fixture.dataDirectory, 'ui-f5-codex');

    const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
    await page.goto(server.serverUrl, { waitUntil: 'networkidle' });
    await page.locator('input[type="password"]').fill(server.password);
    await page.locator('button[type="submit"]').click();
    await page.locator('[data-testid="composer-mode"]').waitFor({ state: 'visible', timeout: 10_000 });

    // 1. Kiểm tra AUD3-17: confirmChatRewind hiển thị tên tệp thật từ field `file`, tuyệt đối không hiện "undefined".
    const renderedFileText = await page.evaluate(async () => {
      const module = await import('/views/workspace_view.js');
      const controller = new AbortController();
      const promise = module.confirmChatRewind({
        preview: {
          messageCount: 2,
          filesRestoreAvailable: true,
          fileResults: [
            { file: 'Assets/Player.cs', status: 'WILL_RESTORE' },
            { file: 'Assets/Player.cs.meta', status: 'SKIPPED_OWNER_MODIFIED' },
          ],
        },
        signal: controller.signal,
      });
      const items = [...document.querySelectorAll('[data-testid="rewind-file-list"] li')].map((node) => node.textContent);
      controller.abort();
      await promise;
      return items;
    });
    assert.deepEqual(renderedFileText, [
      'Assets/Player.cs',
      'Assets/Player.cs.meta · Giữ bản bạn đã sửa',
    ]);

    // 2. Chọn phiên vừa tạo, bật Mode = workspace_write với model/effort khớp làn và kiểm tra dropdown chọn làn.
    await page.getByText('UI F5 Diff and Workspace Write').first().click();
    await page.locator('[data-testid="composer-model"]').selectOption('gpt-6.2-sol');
    await page.locator('[data-testid="composer-effort"]').selectOption('high');
    await page.locator('[data-testid="composer-mode"]').selectOption('workspace_write');
    const laneSelect = page.locator('[data-testid="composer-lane"]');
    await laneSelect.waitFor({ state: 'visible', timeout: 5_000 });
    assert.equal(await laneSelect.inputValue(), 'lane-ui-f5-diff');

    // 3. Kiểm tra nút Diff (open-lane-diff) tồn tại sau F5 ngay cả khi không có worker live nào.
    await page.reload({ waitUntil: 'networkidle' });
    const passwordInput = page.locator('input[type="password"]');
    if (await passwordInput.isVisible().catch(() => false)) {
      await passwordInput.fill(server.password);
      await page.locator('button[type="submit"]').click();
    }
    const diffButton = page.locator('[data-testid="open-lane-diff"][data-lane-id="lane-ui-f5-diff"]');
    await diffButton.waitFor({ state: 'visible', timeout: 10_000 });
    await diffButton.click();
    await page.locator('[data-testid="lane-diff-dialog"]').waitFor({ state: 'visible', timeout: 5_000 });
  } finally {
    await browser?.close();
    await server.application.close();
    fileSystem.rmSync(fixture.baseDirectory, { recursive: true, force: true, maxRetries: 5 });
  }
});

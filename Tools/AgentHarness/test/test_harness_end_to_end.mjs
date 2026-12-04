import assert from 'node:assert/strict';
import fileSystem from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import filePath from 'node:path';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { createHarnessServer } from '../src/server.mjs';
import { hashProjectRoot } from '../src/core/workspace_isolation.mjs';
import { buildWorkspaceViewModel } from '../src/views/harness_application.js';
import { runCleanRoomSmokeTest } from '../scripts/clean_room_smoke_test.mjs';

const credentials = { username: 'owner', password: ['harness', 'fixture', 'owner'].join('-') };
const executor = { role: 'EXECUTOR', model: 'gpt-6.2-sol', effort: 'high', workerCount: 1 };
const expectedLiveAntigravityModelCount = 11;

// Ca E2E giữ cùng thư mục dữ liệu khi đóng rồi mở server để kiểm tra dữ liệu qua lần khởi động lại.
async function withHarness(run) {
  const root = fileSystem.mkdtempSync(filePath.join(os.tmpdir(), 'agent-harness-e2e-'));
  const dataDir = filePath.join(root, 'data');
  let app;
  let baseUrl;
  let token;

  /**
   * Khởi động server trên cổng tạm và lưu URL dùng cho các yêu cầu của test.
   * @returns {Promise<void>} Hoàn tất khi máy chủ bắt đầu lắng nghe và test đã có URL để gửi yêu cầu.
   */
  async function start() {
    app = createHarnessServer({ repoRoot: root, dataDir, expectedPassword: credentials.password });
    const listening = once(app.server, 'listening');
    app.server.listen(0, '127.0.0.1');
    await listening;
    baseUrl = `http://127.0.0.1:${app.server.address().port}`;
  }

  /** Đóng server hiện tại; có thể gọi lại sau khi đã dừng. */
  async function stop() {
    if (!app) return;
    await app.close();
    app = null;
  }

  /**
   * Gửi GET hoặc POST rồi xác nhận mã HTTP và cờ ok trong JSON.
   * @param {string} endpoint Đường dẫn API cần gọi.
   * @param {Object} options Body, mã HTTP mong đợi và token tùy chọn.
   * @returns {Promise<Object>} Nội dung JSON của phản hồi.
   * @throws {AssertionError} Nếu mã HTTP hoặc trường ok không đúng.
   */
  async function request(endpoint, { body, status = 200, authToken = token,
    method = body === undefined ? 'GET' : 'POST' } = {}) {
    const headers = { Accept: 'application/json' };
    if (authToken) headers.Authorization = 'Bearer ' + authToken;
    const hasBody = body !== undefined;
    if (hasBody) headers['Content-Type'] = 'application/json';
    const requestBody = hasBody ? JSON.stringify(body) : undefined;
    const response = await fetch(baseUrl + endpoint, {
      method,
      headers,
      body: requestBody,
      signal: AbortSignal.timeout(5_000),
    });
    const data = await response.json();
    assert.equal(response.status, status, `${method} ${endpoint} returned ${JSON.stringify(data)}`);
    assert.equal(data.ok, status < 400);
    return data;
  }

  /** Đăng nhập với workspace đã chọn và lưu token cho các yêu cầu sau. */
  async function login(workspaceType = 'BUSINESS') {
    const result = await request('/api/auth/login', { body: { ...credentials, workspaceType } });
    assert.ok(result.token);
    token = result.token;
    return result;
  }

  try {
    await start();
    await run({ request, login, start, stop, dataDir, root,
      /** URL cục bộ sau khi start mở server trên cổng tạm. */ get baseUrl() { return baseUrl; } });
  } finally {
    try {
      await stop();
    } finally {
      fileSystem.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      assert.equal(fileSystem.existsSync(root), false);
    }
  }
}

/**
 * Tạo task qua API bằng loại task và request ID do test chọn.
 * @param {Function} request Hàm gửi API trong fixture.
 * @param {string} taskType Loại task cần tạo.
 * @param {string} clientRequestId Mã chống gửi trùng của yêu cầu test.
 * @returns {Promise<Object>} Task do API tạo.
 */
async function createTask(request, taskType = 'UI_ONLY', clientRequestId = 'task-request') {
  const { task } = await request('/api/tasks', { status: 201, body: {
    clientRequestId, taskType, title: 'Kiểm thử hợp đồng', prompt: 'Kiểm tra điểm và revision.',
  } });
  return task;
}

/** Gửi Owner duyệt grant cho task với các slot được chỉ định. */
async function approve(request, taskId, slots = [executor]) {
  return request('/api/grants/approve', { body: { taskId, ownerApprovalOlId: 'OL-E2E', slots } });
}

/** Tạo lane cho task và trả lane do API ghi nhận. */
async function dispatch(request, taskId, laneId, extra = {}) {
  const { lane } = await request('/api/lanes/dispatch', { status: 201, body: { taskId, laneId, ...extra } });
  return lane;
}

/** Xác nhận endpoint trả mã HTTP và mã lỗi mong đợi. */
async function expectError(request, endpoint, status, code, body) {
  const result = await request(endpoint, { status, body });
  assert.equal(result.error, code);
  return result;
}

/**
 * Gửi GET /api/state với Host tùy chọn để kiểm tra chặn Host bên ngoài.
 * @param {string} baseUrl Địa chỉ server Harness đang chạy.
 * @param {string} host Giá trị Host cần gửi trong yêu cầu.
 * @returns {Promise<{status: number, body: Object}>} Mã HTTP và JSON phản hồi.
 * @throws {Error} Nếu yêu cầu hết giờ hoặc body không phải JSON hợp lệ.
 */
function requestWithHost(baseUrl, host) {
  return new Promise((resolve, reject) => {
    const request = http.get(new URL('/api/state', baseUrl), { headers: { Host: host } }, (response) => {
      const chunks = [];
      response.setEncoding('utf8');
      response.on('data', (chunk) => chunks.push(chunk));
      response.once('error', reject);
      response.once('end', () => {
        try {
          resolve({ status: response.statusCode, body: JSON.parse(chunks.join('')) });
        } catch (error) {
          reject(error);
        }
      });
    });
    request.setTimeout(5_000, () => request.destroy(new Error('Host check timed out')));
    request.once('error', reject);
  });
}

test('Ca 1 · EC-M2-08 · local Host, login và thu hồi token', () => withHarness(async ({ request, login, baseUrl }) => {
  await expectError(request, '/api/auth/login', 401, 'UNAUTHORIZED', { ...credentials, password: 'wrong' });
  const external = await requestWithHost(baseUrl, 'example.test:4790');
  assert.equal(external.status, 403);
  assert.deepEqual(external.body, { ok: false, status: 403, error: 'LOCAL_HOST_REQUIRED' });
  const session = await login();
  assert.equal(session.activeWorkspace, 'BUSINESS');
  assert.equal((await request('/api/state')).session.username, 'owner');
  await request('/api/auth/logout', { body: {} });
  assert.deepEqual(await expectError(request, '/api/state', 401, 'UNAUTHORIZED'), {
    ok: false, status: 401, error: 'UNAUTHORIZED',
  });
  await expectError(request, '/api/usage', 401, 'UNAUTHORIZED');
  await expectError(request, '/api/auth/logout', 401, 'UNAUTHORIZED', {});
}));

test('Ca 2 · EC-M2-01, EC-M2-02 · idempotency, miền CTO và phân bổ động theo năng lực (đã gỡ 70/30)', () => withHarness(async ({ request, login }) => {
  await login();
  const body = { clientRequestId: 'ui-key', title: 'Đổi bảng điểm', prompt: 'Cập nhật giao diện', taskType: 'UI_ONLY' };
  const first = await request('/api/tasks', { status: 201, body });
  const same = await request('/api/tasks', { body });
  assert.equal(first.deduplicated, false);
  assert.equal(same.deduplicated, true);
  assert.deepEqual(same.task, first.task);
  assert.deepEqual(first.task.requiredCtoDomains, ['ui']);
  assert.deepEqual(first.task.recommendedSlots.map((slot) => slot.role), ['RESEARCHER', 'LEAD_UI', 'EXECUTOR', 'TESTER']);
  assert.ok(first.task.allocationSummary);
  assert.equal(first.task.allocationSummary.mode, 'live_usage_dynamic');

  // Tỷ lệ 50% Gemini / 50% Codex được chấp nhận theo chính sách phân bổ động (không còn chặn 70/30).
  const dynamicGrant = await request('/api/grants/approve', {
    body: {
      taskId: first.task.taskId,
      ownerApprovalOlId: 'OL-DYNAMIC-CHECK',
      slots: [
        { role: 'RESEARCHER', model: 'Gemini 4 Neon (High)', effort: 'high', workerCount: 1 },
        executor,
      ],
    },
  });
  assert.equal(dynamicGrant.ok, true);
  assert.equal(dynamicGrant.grant.allocationSummary.mode, 'live_usage_dynamic');

  // Chặn giả mạo provider: 'codex' trên model Gemini
  await expectError(request, '/api/grants/approve', 403, 'ERR_PROVIDER_MODEL_MISMATCH', {
    taskId: first.task.taskId,
    ownerApprovalOlId: 'OL-SPOOF-CHECK',
    slots: [
      { role: 'RESEARCHER', provider: 'codex', model: 'Gemini 4 Neon (High)', effort: 'high', workerCount: 1 },
      executor,
    ],
  });

  await expectError(request, '/api/tasks', 409, 'ERR_IDEMPOTENCY_PAYLOAD_MISMATCH', { ...body, prompt: 'Đổi payload' });
  await expectError(request, '/api/tasks', 400, 'INVALID_TASK_TYPE', { ...body, clientRequestId: 'invalid', taskType: 'OTHER' });
  const cross = await request('/api/tasks', { status: 201, body: {
    clientRequestId: 'cross-key', title: 'Đổi hợp đồng', prompt: 'Cập nhật UI và API',
  } });
  assert.deepEqual(cross.task.requiredCtoDomains, ['ui', 'backend']);
  assert.ok(cross.task.recommendedSlots.some((slot) => slot.role === 'LEAD_BACKEND'));
  assert.equal(cross.task.allocationSummary.mode, 'live_usage_dynamic');
  assert.equal((await request('/api/state')).tasks.length, 2);
}));

test('Ca 3 · EC-M2-03 · grant trước dispatch, quy tắc cấm thống nhất, Carbon và Argon', () => withHarness(async ({ request, login }) => {
  await login();
  const { taskId } = await createTask(request);
  await expectError(request, '/api/lanes/dispatch', 403, 'ERR_GRANT_NOT_APPROVED', { taskId, laneId: 'pre-grant' });
  const base = { taskId, ownerApprovalOlId: 'OL-GATE' };
  const cases = [
    [{ role: 'RESEARCHER', provider: 'gemini', model: 'gemini-3.8-flash', effort: 'high' }, 'ERR_FORBIDDEN_MODEL'],
    [{ role: 'CTO', provider: 'claude', model: 'claude-opus-5.5', effort: 'max' }, 'ERR_FORBIDDEN_EFFORT'],
    [{ role: 'UNKNOWN_ROLE', model: 'gpt-6.2-sol', effort: 'high' }, 'ERR_POLICY_ROLE_FORBIDDEN'],
    [{ role: 'LEAD_UI', model: 'gpt-6.2-sol', effort: 'xhigh', workerCount: 2 }, 'ERR_FANOUT_REQUIRES_SOL_HIGH'],
  ];
  for (const [slot, error] of cases) {
    await expectError(request, '/api/grants/approve', 403, error, { ...base, slots: [slot] });
  }
  const carbonGrant = await request('/api/grants/approve', { body: {
    ...base, slots: [{ role: 'ORCHESTRATOR', provider: 'antigravity', model: 'Gemini 4 Carbon', effort: 'high', workerCount: 1 }],
  } });
  assert.equal(carbonGrant.grant.slots[0].model, 'Gemini 4 Carbon');
  const { taskId: sunsetTaskId } = await createTask(request, 'UI_ONLY', 'sunset-task-request');
  const sunsetBase = { taskId: sunsetTaskId, ownerApprovalOlId: 'OL-GATE' };
  const argon = { role: 'RESEARCHER', model: 'Gemini 4 Argon (High)', effort: 'high', workerCount: 1 };
  const leadSlot = { role: 'LEAD_UI', model: 'gpt-6.2-sol', effort: 'xhigh', workerCount: 1 };
  const testerSlot = { role: 'TESTER', model: 'gpt-6.2-sol', effort: 'high', workerCount: 1 };
  const afterSunset = '2026-11-30T00:00:05+07:00';
  await expectError(request, '/api/grants/approve', 403, 'ERR_ARGON_SUNSET_EXPIRED', {
    ...sunsetBase, slots: [argon, leadSlot, executor, testerSlot], nowIso: afterSunset,
  });
  assert.equal((await request('/api/state')).grants.length, 1);
  const accepted = await request('/api/grants/approve', { body: {
    ...sunsetBase, slots: [argon, leadSlot, executor, testerSlot], nowIso: afterSunset, autoFallbackSunset: true,
  } });
  assert.equal(accepted.grant.slots[0].model, 'Gemini 4 Neon (XHigh)');
  assert.equal(accepted.grant.slots[0].sunsetFallbackApplied, true);
  assert.equal(accepted.grant.allocationSummary.mode, 'live_usage_dynamic');
  assert.equal(accepted.task.status, 'GRANT_APPROVED');
  await expectError(request, '/api/lanes/dispatch', 403, 'ERR_GRANT_SLOT_MISMATCH', { taskId: sunsetTaskId, laneId: 'not-approved', ...argon });
  await dispatch(request, sunsetTaskId, 'after-grant');
  const { auditEvents } = await request('/api/audit');
  for (const code of ['ERR_GRANT_NOT_APPROVED', 'ERR_ARGON_SUNSET_EXPIRED', ...cases.map(([, error]) => error)]) {
    assert.ok(auditEvents.some((event) => event.action === 'REJECTED_PRE_SPAWN' && event.details.error === code), code);
  }
}));

test('Ca 4 · EC-M2-04 · reply, Finding F-01, thu hồi theo lane và tích hợp đủ CTO', () => withHarness(async ({ request, login }) => {
  await login();
  const { taskId } = await createTask(request, 'CROSS_DOMAIN_UI_API');
  await approve(request, taskId);
  const laneId = 'revision-lane';
  const revA = await dispatch(request, taskId, laneId);
  const other = await dispatch(request, taskId, 'other-lane');
  /** Tạo kết quả QA PASS độc lập gắn với lane và revision cần kiểm tra. */
  const qa = (candidateRevision, overrides = {}) => ({ laneId, candidateRevision, role: 'QA', actorId: 'qa-independent', decision: 'PASS', ...overrides });
  /** Tạo kết quả CTO APPROVE cho domain được chỉ định. */
  const cto = (candidateRevision, domain = 'ui') => ({ laneId, candidateRevision, role: 'CTO', actorId: `cto-${domain}`, domain, decision: 'APPROVE' });
  /** Gửi một verdict rồi trả kết quả API để test dùng tiếp. */
  const sign = (body) => request('/api/verdicts', { status: 201, body });
  const otherVerdict = (await sign(qa(other.candidateRevision, { laneId: other.laneId }))).verdict;
  const question = { taskId, laneId, fromActor: 'LEAD_UI', toActor: 'LEAD_BACKEND', body: 'Điểm chưa nhập được biểu diễn thế nào?' };
  await expectError(request, '/api/mailbox/send', 404, 'ERR_REPLY_TARGET_NOT_FOUND', { ...question, replyTo: 'missing' });
  const opened = await request('/api/mailbox/send', { status: 201, body: question });
  const answered = await request('/api/mailbox/send', { status: 201, body: {
    ...question, replyTo: opened.message.msgId, msgType: 'REPLY', fromActor: 'LEAD_BACKEND', toActor: 'LEAD_UI', body: 'Giá trị null.',
  } });
  assert.equal(answered.message.replyTo, opened.message.msgId);
  const payload = { studentId: 'SV01', scoreZero: 0, scoreUnset: null, empty: '' };
  const finding = await request('/api/mailbox/send', { status: 201, body: {
    taskId, laneId, fromActor: 'TESTER', toActor: 'EXECUTOR', body: 'F-01', msgType: 'FINDING',
    candidateRevision: revA.candidateRevision, dataPayload: payload,
  } });
  assert.deepEqual(finding.message.dataPayload, payload);
  /** Đổi diff của lane để API cấp revision mới và thu hồi verdict cũ. */
  const mutate = (newDiffSummary) => request('/api/lanes/mutate-diff', { body: {
    laneId, newDiffSummary, actorSlotId: 'acc1-business',
  } });
  const { newRevision: revB } = await mutate('candidate B');
  assert.notEqual(revA.candidateRevision, revB);
  await expectError(request, '/api/verdicts', 409, 'ERR_STALE_CANDIDATE_REVISION', qa(revA.candidateRevision));
  await expectError(request, '/api/verdicts', 409, 'ERR_QA_PASS_REQUIRED_BEFORE_CTO', cto(revB));
  await sign(qa(revB));
  await expectError(request, '/api/verdicts', 400, 'ERR_INVALID_CTO_DOMAIN', cto(revB, 'data'));
  await sign(cto(revB));
  await expectError(request, '/api/lanes/integrate', 409, 'ERR_REVISION_MISMATCH_OR_MISSING_CTO', { laneId, expectedRevision: revB });
  const { newRevision: revC, revokedVerdictCount } = await mutate('candidate B!');
  assert.notEqual(revB, revC);
  assert.equal(revokedVerdictCount, 2);
  const state = await request('/api/state');
  const revoked = state.verdicts.filter((verdict) => verdict.laneId === laneId && verdict.candidateRevision === revB);
  assert.equal(revoked.length, 2);
  assert.ok(revoked.every((verdict) => verdict.status === 'REVOKED_BY_DIFF'));
  assert.equal(state.verdicts.find((verdict) => verdict.verdictId === otherVerdict.verdictId).status, 'VALID');
  assert.equal(state.auditEvents.filter((event) => event.action === 'REVOKED_BY_DIFF' && event.details.laneId === laneId).length, 2);
  assert.deepEqual(state.messages.find((message) => message.msgId === finding.message.msgId).dataPayload, payload);
  await sign(qa(revC));
  await sign(cto(revC));
  await sign(cto(revC, 'backend'));
  const result = await request('/api/lanes/integrate', { body: { laneId, expectedRevision: revC } });
  assert.equal(result.task.status, 'INTEGRATED');
  assert.equal(result.lane.status, 'INTEGRATED');
  assert.ok(result.integratedReceipt.receiptId);
  assert.equal(result.integratedReceipt.revision, revC);
  assert.equal(result.integratedReceipt.qaActor, 'qa-independent');
  assert.deepEqual(result.integratedReceipt.ctoApprovals, [
    { domain: 'ui', actorId: 'cto-ui' }, { domain: 'backend', actorId: 'cto-backend' },
  ]);
}));

test('Ca 5 · EC-M2-05 & F-24 · chặn xoay chéo BUSINESS->PERSONAL, chặn tự ký và reset cooldown', () => withHarness(async ({ request, login }) => {
  await login();
  const { activeProject } = await request('/api/state');
  const classificationPath = '/api/projects/' + hashProjectRoot(fileSystem.realpathSync.native(activeProject.projectPath)) +
    '/data-classification';
  await request(classificationPath, { method: 'PUT', body: { dataClassification: 'WORK_CONFIDENTIAL' } });
  const { taskId } = await createTask(request);
  await approve(request, taskId);
  const laneId = 'failover-lane';
  const original = await dispatch(request, taskId, laneId);
  const { candidateRevision } = original;
  const blocked = await expectError(request, '/api/agent/simulate-429', 403, 'ERROR_CROSS_WORKSPACE_BOUNDARY_BLOCKED', { laneId });
  assert.equal(blocked.activeSlotId, null);
  assert.equal(blocked.activeWorkspace, 'NONE');
  const lineage = ['acc1-business'];
  const active = (await request('/api/state')).lanes[0];
  assert.deepEqual(active.authorLineage, lineage);
  for (const actorId of lineage) {
    for (const [role, decision] of [['QA', 'PASS'], ['CTO', 'APPROVE']]) {
      await expectError(request, '/api/verdicts', 403, 'ERR_SELF_APPROVAL_FORBIDDEN', {
        laneId, actorId, role, decision, candidateRevision,
      });
    }
  }
  await expectError(request, '/api/workspace/switch', 409, 'SLOT_IN_COOLDOWN_429', { targetWorkspace: 'BUSINESS' });
  const reset = await request('/api/workspace/reset-cooldown', { body: { workspaceType: 'ALL' } });
  assert.equal(reset.activeSlotId, 'acc1-business');
  const stateAfterReset = await request('/api/state');
  assert.deepEqual(stateAfterReset.usage.codex.workspaces.map(({ usedPct }) => usedPct), [45, 18]);
  await expectError(request, '/api/workspace/switch', 403, 'ERROR_CROSS_WORKSPACE_BOUNDARY_BLOCKED', { targetWorkspace: 'PERSONAL' });
  await request(classificationPath, { method: 'PUT', body: { dataClassification: 'STANDARD' } });
  const switched = await request('/api/workspace/switch', { body: { targetWorkspace: 'PERSONAL' } });
  assert.equal(switched.activeSlotId, 'acc1-personal');
  const { lanes, auditEvents } = await request('/api/state');
  assert.deepEqual(lanes[0].authorLineage, ['acc1-business', 'acc1-personal']);
  assert.equal(lanes[0].candidateRevision, candidateRevision);
  assert.ok(auditEvents.some((event) => event.action === 'CROSS_WORKSPACE_FAILOVER_BLOCKED'));
  assert.equal(auditEvents.filter((event) => event.action === 'SELF_APPROVAL_BLOCKED').length, 2);
}));

test('Ca 6 · EC-M2-06 và G5 · năm tab, Usage riêng, Antigravity LIVE_MODELS_ONLY trung thực (usedPct: null) và nguồn offline', () => withHarness(async ({ request, login, baseUrl }) => {
  await login();
  const { taskId } = await createTask(request);
  await approve(request, taskId);
  await dispatch(request, taskId, 'first-business-lane');
  await dispatch(request, taskId, 'second-business-lane');
  const state = await request('/api/state');
  const lanes = buildWorkspaceViewModel('LANES', state);
  const usage = buildWorkspaceViewModel('USAGE', state);
  assert.deepEqual(lanes.tabs.map((tab) => tab.id), ['COMMAND', 'LANES', 'MAILBOX', 'USAGE', 'AUDIT']);
  assert.equal(lanes.activeTab, 'LANES');
  assert.equal(lanes.rendersLaneRows, true);
  assert.equal(lanes.rendersUsageCards, false);
  assert.equal(Object.hasOwn(lanes, 'usage'), false);
  assert.equal(lanes.lanes.length, 2);
  assert.equal(usage.activeTab, 'USAGE');
  assert.equal(usage.rendersLaneRows, false);
  assert.equal(usage.rendersUsageCards, true);
  assert.equal(Object.hasOwn(usage, 'lanes'), false);
  assert.deepEqual(usage.usage, state.usage);
  assert.equal(buildWorkspaceViewModel('AUDIT', state).contextTiers.length, 3);
  const live = await request('/api/usage');
  for (const platform of ['antigravity', 'codex']) {
    assert.equal(live[platform].iconId, `icon-${platform}`);
    assert.match(live[platform].iconSvg, new RegExp(`<svg\\b[^>]*data-testid="icon-${platform}"`));
  }
  assert.equal(live.deduplicatedByAccountSlot, true);
  assert.equal(live.codex.deduplicatedByAccountSlot, true);
  assert.equal(live.codex.workspaces.length, 2);
  const sameSlot = live.codex.workspaces.filter((slot) => slot.slotId === 'acc1-business');
  assert.equal(sameSlot.length, 1);
  assert.equal(sameSlot[0].activeLaneCount, 2);
  assert.equal(state.usage.codex.sourceStatus, 'SQLITE_ACCOUNT_POOL');
  assert.equal(state.usage.codex.workspaces[0].usedPct, 45);
  assert.equal(live.codex.sourceStatus, 'LIVE');
  assert.equal(live.codex.liveProbe.liveVerified, true);
  const liveWorkspace = live.codex.liveProbe.mappedWorkspaceType;
  const liveSlot = liveWorkspace === 'BUSINESS' ? sameSlot[0]
    : live.codex.workspaces.find((slot) => slot.workspaceType === liveWorkspace);
  assert.ok(liveSlot, 'Phải có slot Codex tương ứng với workspace của probe live.');
  assert.equal(liveSlot.quotaSource, 'LIVE_CODEX_APP_SERVER');
  assert.equal(liveSlot.usedPct, live.codex.liveProbe.effectiveUsedPct);
  assert.equal(live.antigravity.sourceStatus, 'LIVE_MODELS_ONLY');
  assert.equal(live.antigravity.liveModelsCount, expectedLiveAntigravityModelCount);
  assert.ok(live.antigravity.liveGemini4Models.includes('gemini-4-neon-high'));
  assert.equal(live.antigravity.models.length, 4);
  assert.ok(live.antigravity.models.every((m) => m.usedPct === null));
  assert.equal(live.antigravity.models.find((model) => model.model.includes('Argon')).sunsetWatchdog, '2026-11-30T00:00:00+07:00');
  assert.equal(live.antigravity.models.find((model) => model.model.includes('Carbon')).status, 'AVAILABLE');
  const antigravityDown = await request('/api/usage?offline=antigravity');
  assert.equal(antigravityDown.antigravity.sourceStatus, 'SOURCE_OFFLINE');
  assert.equal(antigravityDown.antigravity.statusNote, 'Chưa có số liệu — xem /usage chính thức');
  assert.ok(antigravityDown.antigravity.models.every((model) => model.usedPct === null));
  assert.equal(antigravityDown.codex.sourceStatus, 'LIVE');
  const fallbackWorkspace = antigravityDown.codex.liveProbe.mappedWorkspaceType;
  const fallbackCodexSlot = antigravityDown.codex.workspaces.find((slot) =>
    fallbackWorkspace === 'BUSINESS' ? slot.slotId === 'acc1-business' : slot.workspaceType === fallbackWorkspace);
  assert.ok(fallbackCodexSlot, 'Slot Codex của probe live vẫn phải xuất hiện khi Antigravity offline.');
  assert.equal(fallbackCodexSlot.usedPct, antigravityDown.codex.liveProbe.effectiveUsedPct);
  const codexDown = await request('/api/usage?offline=codex');
  assert.equal(codexDown.codex.sourceStatus, 'SOURCE_OFFLINE');
  assert.ok(codexDown.codex.workspaces.every((slot) => slot.usedPct === null));
  assert.equal(codexDown.antigravity.sourceStatus, 'LIVE_MODELS_ONLY');
  assert.ok(codexDown.antigravity.models.every((m) => m.usedPct === null));
  for (const publicPath of [
    '/', '/index.html', '/app.js', '/views/app.js', '/views/workspace_view.js', '/views/panels.js',
    '/views/format_display.js',
    '/controllers/browser/workspace_controller.js', '/controllers/browser/chat_controller.js',
  ]) {
    const response = await fetch(baseUrl + publicPath, { signal: AbortSignal.timeout(5_000) });
    assert.equal(response.status, 200, publicPath);
    const text = await response.text();
    if (publicPath === '/' || publicPath === '/index.html') {
      assert.match(text, /<div id="app">/, publicPath);
      continue;
    }
    if (publicPath.endsWith('/app.js')) {
      assert.match(text, /export function buildWorkspaceViewModel/, publicPath);
      assert.match(text, /export function buildUiActionPayload/, publicPath);
    }
    assert.equal(/do[-_ ]?an[-_ ]?3|m15/i.test(text) || text.includes(credentials.password), false,
      `${publicPath} contains a project-specific name or hardcoded passcode (G7)`);
  }
}));

test('Ca 7 · EC-M2-07 · snapshot và token tồn tại sau khi đóng WAL', () => withHarness(async ({ request, login, stop, start, dataDir }) => {
  await login();
  const { taskId } = await createTask(request);
  await approve(request, taskId);
  const laneId = 'durable-lane';
  const { candidateRevision } = await dispatch(request, taskId, laneId);
  await request('/api/mailbox/send', { status: 201, body: {
    taskId, laneId, candidateRevision, fromActor: 'LEAD_UI', toActor: 'EXECUTOR', body: 'Persist F-01',
    dataPayload: { scoreZero: 0, scoreUnset: null },
  } });
  await expectError(request, '/api/agent/simulate-429', 429, 'ERROR_FREE_ACCOUNT_AUTO_ROTATION_FORBIDDEN', { laneId });
  const { newRevision } = await request('/api/lanes/mutate-diff', { body: {
    laneId, newDiffSummary: 'Diff lưu qua restart', actorSlotId: 'acc1-business',
  } });
  await request('/api/verdicts', { status: 201, body: {
    laneId, candidateRevision: newRevision, role: 'QA', decision: 'PASS', actorId: 'qa-durable',
  } });
  const before = await request('/api/state');
  await stop();
  assert.ok(fileSystem.existsSync(filePath.join(dataDir, 'harness_state.db')));
  for (const suffix of ['-wal', '-shm']) assert.equal(fileSystem.existsSync(filePath.join(dataDir, 'harness_state.db' + suffix)), false);
  await start();
  const after = await request('/api/state');
  assert.deepEqual(after, before);
  assert.equal(after.lanes[0].candidateRevision, newRevision);
  assert.deepEqual(after.lanes[0].authorLineage, ['acc1-business']);
  assert.deepEqual((await request('/api/audit')).auditEvents, before.auditEvents);
}));

test('Ca 8 · AC-15, AC-16 và AC-M2-04 · Windows Portable clean room', async () => {
  const result = await runCleanRoomSmokeTest();
  assert.equal(result.ok, true);
  assert.equal(result.manifestVerified, true);
  assert.equal(result.cleanRoomE2ePassed, true);
  assert.match(result.packageSha256, /^[0-9a-f]{64}$/);
});

test('Ca 9 · F-M2-01 · LOCAL_CLI grant check với assignment_grant.mjs thật', async () => {
  const dataDir = fileSystem.mkdtempSync(filePath.join(os.tmpdir(), 'agent-harness-local-cli-'));
  const app = createHarnessServer({ repoRoot: process.cwd(), dataDir, expectedPassword: credentials.password });
  try {
    const { token } = app.engine.login(credentials);
    const res = app.engine.runWindowsGrantCheck(token, { mode: 'FORBIDDEN_FLASH_MODEL' });
    assert.equal(res.ok, false);
    assert.equal(res.status, 403);
    assert.equal(res.source, 'LOCAL_CLI');
    assert.equal(res.decision, 'DENIED');
    assert.equal(res.cliStderrCode, 'ERR_FORBIDDEN_MODEL');
  } finally {
    await app.close();
    fileSystem.rmSync(dataDir, { recursive: true, force: true, maxRetries: 3 });
  }
});

test('Ca 10 · EC-M2-07, EC-M2-09, G5, G9 & R-06 · Migration DB cũ idempotent 2 lần + Tự quét Rules/Skills truyền xuống tận Dispatched Lane', async () => {
  const dataDir = fileSystem.mkdtempSync(filePath.join(os.tmpdir(), 'agent-harness-legacy-migration-'));
  let app;
  try {
    const legacyDb = new DatabaseSync(filePath.join(dataDir, 'harness_state.db'));
    legacyDb.exec(`
      CREATE TABLE tasks (
        task_id TEXT PRIMARY KEY,
        client_request_id TEXT UNIQUE NOT NULL,
        payload_sha256 TEXT NOT NULL,
        title TEXT NOT NULL,
        prompt TEXT NOT NULL,
        task_type TEXT NOT NULL,
        status TEXT NOT NULL,
        recommended_slots_json TEXT NOT NULL,
        required_cto_domains_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE lanes (
        lane_id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL,
        role TEXT NOT NULL,
        model TEXT NOT NULL,
        effort TEXT NOT NULL,
        worker_count INTEGER NOT NULL,
        active_slot_id TEXT,
        author_lineage_json TEXT NOT NULL,
        candidate_revision TEXT NOT NULL,
        diff_summary TEXT NOT NULL,
        status TEXT NOT NULL,
        continuation_bundle_json TEXT,
        integrated_receipt_json TEXT,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE shadow_diffs (
        shadow_id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL,
        candidate_revision TEXT NOT NULL,
        stage TEXT NOT NULL,
        gemini_actor_id TEXT NOT NULL,
        codex_actor_id TEXT NOT NULL,
        consensus_items_json TEXT NOT NULL,
        conflict_items_json TEXT NOT NULL,
        status TEXT NOT NULL,
        owner_adjudication_json TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      INSERT INTO tasks VALUES ('legacy-task-1', 'req-legacy-1', 'sha-1', 'Legacy Task', 'Prompt', 'UI_ONLY', 'GRANT_APPROVED', '[]', '["ui"]', '2026-11-26T00:00:00Z');
      INSERT INTO lanes VALUES ('legacy-lane-1', 'legacy-task-1', 'EXECUTOR', 'gpt-6.2-sol', 'high', 1, 'acc1-business', '["acc1-business"]', 'rev-legacy-1', 'Diff 1', 'OPEN', NULL, NULL, '2026-11-26T00:00:00Z');
      INSERT INTO lanes VALUES ('legacy-lane-2', 'legacy-task-1', 'EXECUTOR', 'gpt-6.2-sol', 'high', 1, 'acc1-business', '["acc1-business"]', 'rev-legacy-2', 'Diff 2', 'OPEN', NULL, NULL, '2026-11-26T00:00:00Z');
      INSERT INTO shadow_diffs VALUES ('legacy-shadow-1', 'legacy-task-1', 'rev-legacy-1', 'CTO', 'g1', 'c1', '[]', '[]', 'ADJUDICATED_BY_OWNER', '{"ownerApprovalOlId":"OL-1"}', '2026-11-26T00:00:00Z', '2026-11-26T00:00:00Z');
    `);
    const { createHash: hashFn } = await import('node:crypto');
    const legacyTask1Hash = hashFn('sha256').update(JSON.stringify({
      title: 'Legacy Task',
      prompt: 'Prompt',
      taskType: 'UI_ONLY',
    })).digest('hex');
    legacyDb.prepare('UPDATE tasks SET payload_sha256 = ? WHERE task_id = ?').run(legacyTask1Hash, 'legacy-task-1');
    // Kiểm chứng G9 tương thích ngược với Revision O (đường dẫn trộn hoa/thường và locale có khoảng trắng) lẫn Revision S.
    const resolvedCwd = filePath.resolve(process.cwd());
    const weirdCasePath = resolvedCwd.slice(0, 3).toLowerCase() + resolvedCwd.slice(3, 8).toUpperCase() + resolvedCwd.slice(8);
    const revOTaskHash = hashFn('sha256').update(JSON.stringify({
      title: 'Rev O Task',
      prompt: 'Prompt O',
      taskType: 'UI_ONLY',
      projectPath: weirdCasePath,
    })).digest('hex');
    const revOVoiceHash = hashFn('sha256').update(JSON.stringify({
      transcriptText: 'Sửa giao diện Tools/AgentHarness trên Revision O',
      locale: ' en-US ',
      taskType: 'UI_ONLY',
      projectPath: weirdCasePath,
    })).digest('hex');
    const revSTaskHash = hashFn('sha256').update(JSON.stringify({
      title: 'Rev S Task',
      prompt: 'Prompt S',
      taskType: 'UI_ONLY',
      projectPath: resolvedCwd.toLowerCase(),
    })).digest('hex');
    const revSVoiceHash = hashFn('sha256').update(JSON.stringify({
      transcriptText: 'Sửa giao diện Tools/AgentHarness trên Revision S',
      locale: 'en-US',
      taskType: 'UI_ONLY',
      projectPath: resolvedCwd.toLowerCase(),
    })).digest('hex');
    const revVVoiceNullHash = hashFn('sha256').update(JSON.stringify({
      transcriptText: 'Sửa giao diện Tools/AgentHarness trên Revision V với locale null',
      locale: 'vi-VN',
      taskType: 'UI_ONLY',
    })).digest('hex');
    legacyDb.prepare('INSERT INTO tasks VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
      'rev-o-task-id', 'req-rev-o-task', revOTaskHash, 'Rev O Task', 'Prompt O', 'UI_ONLY', 'CREATED', '[]', '["ui"]', '2026-11-26T00:00:00Z'
    );
    legacyDb.prepare('INSERT INTO tasks VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
      'rev-o-voice-id', 'req-rev-o-voice', revOVoiceHash, 'Sửa giao diện Tools/AgentHarness trên Revision O', 'Prompt Voice O', 'UI_ONLY', 'DRAFT', '[]', '["ui"]', '2026-11-26T00:00:00Z'
    );
    legacyDb.prepare('INSERT INTO tasks VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
      'rev-s-task-id', 'req-rev-s-task', revSTaskHash, 'Rev S Task', 'Prompt S', 'UI_ONLY', 'CREATED', '[]', '["ui"]', '2026-11-26T00:00:00Z'
    );
    legacyDb.prepare('INSERT INTO tasks VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
      'rev-s-voice-id', 'req-rev-s-voice', revSVoiceHash, 'Sửa giao diện Tools/AgentHarness trên Revision S', 'Prompt Voice S', 'UI_ONLY', 'DRAFT', '[]', '["ui"]', '2026-11-26T00:00:00Z'
    );
    legacyDb.prepare('INSERT INTO tasks VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
      'rev-v-voice-null-id', 'req-rev-v-voice-null', revVVoiceNullHash, 'Sửa giao diện Tools/AgentHarness trên Revision V với locale null', 'Prompt Voice V', 'UI_ONLY', 'DRAFT', '[]', '["ui"]', '2026-11-26T00:00:00Z'
    );
    legacyDb.close();

    app = createHarnessServer({ repoRoot: process.cwd(), dataDir, expectedPassword: credentials.password });
    await app.close();

    const migratedDb = new DatabaseSync(filePath.join(dataDir, 'harness_state.db'));
    const mixedProjJson = JSON.stringify({ projectPath: resolvedCwd, projectName: 'Sample Project' });
    const oldMetadataRevO = JSON.stringify({
      locale: 'vi-VN',
      transcriptText: 'Sửa giao diện Tools/AgentHarness trên Revision O',
    });
    const oldMetadataRevS = JSON.stringify({
      locale: 'vi-VN',
      transcriptText: 'Sửa giao diện Tools/AgentHarness trên Revision S',
    });
    const oldMetadataRevVNull = JSON.stringify({
      locale: 'vi-VN',
      transcriptText: 'Sửa giao diện Tools/AgentHarness trên Revision V với locale null',
    });
    for (const id of ['rev-o-task-id', 'rev-s-task-id']) {
      migratedDb.prepare('UPDATE tasks SET project_context_json = ? WHERE task_id = ?').run(mixedProjJson, id);
    }
    migratedDb.prepare('UPDATE tasks SET project_context_json = ?, draft_metadata_json = ? WHERE task_id = ?')
      .run(mixedProjJson, oldMetadataRevO, 'rev-o-voice-id');
    migratedDb.prepare('UPDATE tasks SET project_context_json = ?, draft_metadata_json = ? WHERE task_id = ?')
      .run(mixedProjJson, oldMetadataRevS, 'rev-s-voice-id');
    migratedDb.prepare('UPDATE tasks SET project_context_json = ?, draft_metadata_json = ? WHERE task_id = ?')
      .run(mixedProjJson, oldMetadataRevVNull, 'rev-v-voice-null-id');
    // Bản ghi audit_events mà createVoiceTicketDraft đã ghi khi tạo rev-o-voice-id trên Revision O (với locale: ' en-US ') và rev-v-voice-null-id trên Revision V (với locale: null)
    migratedDb.prepare(`
      INSERT INTO audit_events (event_id, action, actor_id, target_id, outcome, details_json, created_at)
      VALUES (?, 'VOICE_TICKET_DRAFT_CREATED', 'owner', 'rev-o-voice-id', 'OK', ?, '2026-11-26T00:00:00Z')
    `).run('audit-rev-o-voice', JSON.stringify({ clientRequestId: 'req-rev-o-voice', locale: ' en-US ', taskType: 'UI_ONLY' }));
    migratedDb.prepare(`
      INSERT INTO audit_events (event_id, action, actor_id, target_id, outcome, details_json, created_at)
      VALUES (?, 'VOICE_TICKET_DRAFT_CREATED', 'owner', 'rev-v-voice-null-id', 'OK', ?, '2026-11-26T00:00:00Z')
    `).run('audit-rev-v-voice-null', JSON.stringify({ clientRequestId: 'req-rev-v-voice-null', locale: null, taskType: 'UI_ONLY' }));
    migratedDb.close();

    app = createHarnessServer({ repoRoot: process.cwd(), dataDir, expectedPassword: credentials.password });
    const { token } = app.engine.login(credentials);
    // 0. Kiểm chứng task cũ có hash hợp lệ và project_context_json là NULL ('legacy-task-1'):
    //    - Gửi lại không kèm projectPath hoặc kèm đúng repoRoot -> trả 200 deduplicated: true
    //    - Gửi lại kèm projectPath khác hoặc đường dẫn không tồn tại -> phải chặn 409 ERR_IDEMPOTENCY_PAYLOAD_MISMATCH
    const retryNullCtxNoPath = app.engine.createTask(token, {
      clientRequestId: 'req-legacy-1',
      title: 'Legacy Task',
      prompt: 'Prompt',
      taskType: 'UI_ONLY',
    });
    assert.equal(retryNullCtxNoPath.ok, true);
    assert.equal(retryNullCtxNoPath.deduplicated, true);
    const retryNullCtxSameRoot = app.engine.createTask(token, {
      clientRequestId: 'req-legacy-1',
      title: 'Legacy Task',
      prompt: 'Prompt',
      taskType: 'UI_ONLY',
      projectPath: resolvedCwd.toLowerCase(),
    });
    assert.equal(retryNullCtxSameRoot.ok, true);
    assert.equal(retryNullCtxSameRoot.deduplicated, true);
    const retryNullCtxNonExistentPath = app.engine.createTask(token, {
      clientRequestId: 'req-legacy-1',
      title: 'Legacy Task',
      prompt: 'Prompt',
      taskType: 'UI_ONLY',
      projectPath: filePath.join(dataDir, 'non-existent-project-path'),
    });
    assert.equal(retryNullCtxNonExistentPath.ok, false);
    assert.equal(retryNullCtxNonExistentPath.status, 409);
    assert.equal(retryNullCtxNonExistentPath.error, 'ERR_IDEMPOTENCY_PAYLOAD_MISMATCH');

    // 1. Kiểm chứng retry bản ghi Revision O (hash lúc tạo dùng weirdCasePath, ngữ cảnh lưu resolvedCwd, còn retry gửi toLowerCase() và locale có khoảng trắng ' en-US ')
    const retryRevOTask = app.engine.createTask(token, {
      clientRequestId: 'req-rev-o-task',
      title: 'Rev O Task',
      prompt: 'Prompt O',
      taskType: 'UI_ONLY',
      projectPath: resolvedCwd.toLowerCase(),
    });
    assert.equal(retryRevOTask.ok, true);
    assert.equal(retryRevOTask.deduplicated, true);
    const retryRevOVoice = app.engine.createVoiceTicketDraft(token, {
      clientRequestId: 'req-rev-o-voice',
      transcriptText: 'Sửa giao diện Tools/AgentHarness trên Revision O',
      locale: ' en-US ',
      taskType: 'UI_ONLY',
      projectPath: resolvedCwd.toLowerCase(),
    });
    assert.equal(retryRevOVoice.ok, true);
    assert.equal(retryRevOVoice.deduplicated, true);
    // Nếu gửi lại bản ghi Revision O với locale đã mất khoảng trắng 'en-US' hoặc 'vi-VN' -> phải chặn 409 ERR_IDEMPOTENCY_PAYLOAD_MISMATCH
    const mismatchTrimmedLocaleRevO = app.engine.createVoiceTicketDraft(token, {
      clientRequestId: 'req-rev-o-voice',
      transcriptText: 'Sửa giao diện Tools/AgentHarness trên Revision O',
      locale: 'en-US',
      taskType: 'UI_ONLY',
      projectPath: resolvedCwd.toLowerCase(),
    });
    assert.equal(mismatchTrimmedLocaleRevO.status, 409);

    // 1b. Kiểm chứng retry bản ghi Revision V đã tạo với locale: null (mặc định vi-VN) khi gửi lại đúng locale: null -> trả 200 deduplicated: true, còn gửi lệch locale: 'en-US' -> trả 409
    const retryRevVNullLocale = app.engine.createVoiceTicketDraft(token, {
      clientRequestId: 'req-rev-v-voice-null',
      transcriptText: 'Sửa giao diện Tools/AgentHarness trên Revision V với locale null',
      locale: null,
      taskType: 'UI_ONLY',
      projectPath: resolvedCwd.toLowerCase(),
    });
    assert.equal(retryRevVNullLocale.ok, true);
    assert.equal(retryRevVNullLocale.deduplicated, true);
    assert.equal(retryRevVNullLocale.draftMetadata.locale, 'vi-VN');
    const mismatchRevVNullLocale = app.engine.createVoiceTicketDraft(token, {
      clientRequestId: 'req-rev-v-voice-null',
      transcriptText: 'Sửa giao diện Tools/AgentHarness trên Revision V với locale null',
      locale: 'en-US',
      taskType: 'UI_ONLY',
      projectPath: resolvedCwd.toLowerCase(),
    });
    assert.equal(mismatchRevVNullLocale.status, 409);

    // 1c. Kiểm chứng tạo và gửi lại nguyên yêu cầu với locale: {} (đối tượng JSON) trả 200 deduplicated: true, còn gửi lệch đối tượng locale: { lang: 'en' } trả 409
    const createdObjLocale = app.engine.createVoiceTicketDraft(token, {
      clientRequestId: 'req-voice-obj-locale',
      transcriptText: 'Sửa giao diện Tools/AgentHarness với locale là đối tượng rỗng',
      locale: {},
      taskType: 'UI_ONLY',
      projectPath: resolvedCwd,
    });
    assert.equal(createdObjLocale.ok, true);
    assert.equal(createdObjLocale.deduplicated, false);
    assert.equal(createdObjLocale.draftMetadata.locale, 'vi-VN');
    const retryObjLocale = app.engine.createVoiceTicketDraft(token, {
      clientRequestId: 'req-voice-obj-locale',
      transcriptText: 'Sửa giao diện Tools/AgentHarness với locale là đối tượng rỗng',
      locale: {},
      taskType: 'UI_ONLY',
      projectPath: resolvedCwd.toLowerCase(),
    });
    assert.equal(retryObjLocale.ok, true);
    assert.equal(retryObjLocale.deduplicated, true);
    const mismatchObjLocale = app.engine.createVoiceTicketDraft(token, {
      clientRequestId: 'req-voice-obj-locale',
      transcriptText: 'Sửa giao diện Tools/AgentHarness với locale là đối tượng rỗng',
      locale: { lang: 'en' },
      taskType: 'UI_ONLY',
      projectPath: resolvedCwd,
    });
    assert.equal(mismatchObjLocale.status, 409);

    // 2. Kiểm chứng retry bản ghi Revision S (projectPath viết thường) và chặn khi lệch locale
    const retryRevSTask = app.engine.createTask(token, {
      clientRequestId: 'req-rev-s-task',
      title: 'Rev S Task',
      prompt: 'Prompt S',
      taskType: 'UI_ONLY',
      projectPath: process.cwd().toUpperCase(),
    });
    assert.equal(retryRevSTask.ok, true);
    assert.equal(retryRevSTask.deduplicated, true);
    const mismatchedLocaleOnLegacyRow = app.engine.createVoiceTicketDraft(token, {
      clientRequestId: 'req-rev-s-voice',
      transcriptText: 'Sửa giao diện Tools/AgentHarness trên Revision S',
      locale: 'vi-VN',
      taskType: 'UI_ONLY',
      projectPath: process.cwd().toLowerCase(),
    });
    assert.equal(mismatchedLocaleOnLegacyRow.ok, false);
    assert.equal(mismatchedLocaleOnLegacyRow.status, 409);
    // Chiều thêm khoảng trắng: bản ghi tạo với 'en-US' khi gửi lại với ' en-US ' cũng phải bị chặn 409 ERR_IDEMPOTENCY_PAYLOAD_MISMATCH
    const mismatchedPaddedLocaleOnLegacyRow = app.engine.createVoiceTicketDraft(token, {
      clientRequestId: 'req-rev-s-voice',
      transcriptText: 'Sửa giao diện Tools/AgentHarness trên Revision S',
      locale: ' en-US ',
      taskType: 'UI_ONLY',
      projectPath: process.cwd().toLowerCase(),
    });
    assert.equal(mismatchedPaddedLocaleOnLegacyRow.ok, false);
    assert.equal(mismatchedPaddedLocaleOnLegacyRow.status, 409);
    assert.equal(mismatchedLocaleOnLegacyRow.error, 'ERR_IDEMPOTENCY_PAYLOAD_MISMATCH');
    const retryRevSVoice = app.engine.createVoiceTicketDraft(token, {
      clientRequestId: 'req-rev-s-voice',
      transcriptText: 'Sửa giao diện Tools/AgentHarness trên Revision S',
      locale: 'en-US',
      taskType: 'UI_ONLY',
      projectPath: process.cwd().toUpperCase(),
    });
    assert.equal(retryRevSVoice.ok, true);
    assert.equal(retryRevSVoice.deduplicated, true);
    // Kiểm chứng bản ghi shadow_diffs cũ được backfill đúng laneId = 'legacy-lane-1' và giữ nguyên ADJUDICATED_BY_OWNER khi legacy-lane-2 đổi revision
    const migratedShadowsBefore = app.engine.getShadowDiffs(token, { taskId: 'legacy-task-1' });
    assert.equal(migratedShadowsBefore.shadowDiffs[0].laneId, 'legacy-lane-1');
    assert.equal(migratedShadowsBefore.shadowDiffs[0].status, 'ADJUDICATED_BY_OWNER');
    const mutatedLane2 = app.engine.mutateLaneDiff(token, {
      laneId: 'legacy-lane-2', newDiffSummary: 'Mutated lane 2 on legacy DB', actorSlotId: 'acc1-business',
    });
    assert.equal(mutatedLane2.ok, true);
    const migratedShadowsAfter = app.engine.getShadowDiffs(token, { taskId: 'legacy-task-1' });
    assert.equal(migratedShadowsAfter.shadowDiffs[0].status, 'ADJUDICATED_BY_OWNER');
    const initialScan = app.engine.getActiveProjectScan();
    const expectedRulesCount = fileSystem.readdirSync(filePath.join(process.cwd(), '.agents', 'rules'), { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.md')).length;
    const skillsDir = filePath.join(process.cwd(), '.agents', 'skills');
    const expectedSkillsCount = fileSystem.readdirSync(skillsDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && fileSystem.existsSync(filePath.join(skillsDir, entry.name, 'SKILL.md'))).length;
    assert.equal(initialScan.hasAgentsMd, true);
    assert.equal(initialScan.rulesCount, expectedRulesCount);
    assert.ok(initialScan.rulesCount >= 10);
    assert.equal(initialScan.skillsCount, expectedSkillsCount);
    assert.ok(initialScan.rules.includes('company-workflow.md'));
    assert.ok(initialScan.skills.includes('agent-orchestrate'));

    const created = app.engine.createTask(token, {
      clientRequestId: 'chat-with-auto-loaded-rules',
      title: 'Chat mới trên DB cũ đã migrate',
      prompt: 'Kiểm tra rules và skills tự nạp vào task và truyền xuống lane',
      taskType: 'UI_ONLY',
    });
    assert.equal(created.ok, true);
    assert.ok(created.task.projectContext);
    assert.equal(created.task.projectContext.rulesCount, expectedRulesCount);
    assert.equal(created.task.projectContext.skillsCount, expectedSkillsCount);

    // G5 & G9: Mở dự án A -> Mở dự án B -> Chọn lại dự án A (truyền projectPath của A khi New Chat) -> Duyệt Grant & Dispatch bằng đúng payload của UI (buildUiActionPayload)
    const { buildUiActionPayload } = await import('../src/views/harness_application.js');
    const projBDir = fileSystem.mkdtempSync(filePath.join(os.tmpdir(), 'harness-project-b-'));
    try {
      const voiceCreatedAtANoPath = app.engine.createVoiceTicketDraft(token, {
        clientRequestId: 'voice-at-a-no-path',
        transcriptText: 'Tạo bản nháp giọng nói ở dự án A không truyền projectPath cho Tools/AgentHarness.',
        taskType: 'UI_ONLY',
      });
      assert.equal(voiceCreatedAtANoPath.ok, true);
      assert.equal(voiceCreatedAtANoPath.deduplicated, false);

      fileSystem.writeFileSync(filePath.join(projBDir, 'AGENTS.md'), '# Project B\n', 'utf8');
      const openedB = app.engine.openProject(token, { projectPath: projBDir });
      assert.equal(openedB.ok, true);
      assert.equal(app.engine.getActiveProjectScan().projectPath, filePath.resolve(projBDir));

      // Sau khi mở B (activeProject = B):
      // 1) Gửi lại nguyên yêu cầu task và voice draft đã tạo ở A mà không truyền projectPath -> phải trả 200 deduplicated: true
      const retryCreatedAtAAfterOpenB = app.engine.createTask(token, {
        clientRequestId: 'chat-with-auto-loaded-rules',
        title: 'Chat mới trên DB cũ đã migrate',
        prompt: 'Kiểm tra rules và skills tự nạp vào task và truyền xuống lane',
        taskType: 'UI_ONLY',
      });
      assert.equal(retryCreatedAtAAfterOpenB.ok, true);
      assert.equal(retryCreatedAtAAfterOpenB.deduplicated, true);
      assert.equal(retryCreatedAtAAfterOpenB.task.projectContext.projectPath, filePath.resolve(process.cwd()));

      const retryVoiceAtAAfterOpenB = app.engine.createVoiceTicketDraft(token, {
        clientRequestId: 'voice-at-a-no-path',
        transcriptText: 'Tạo bản nháp giọng nói ở dự án A không truyền projectPath cho Tools/AgentHarness.',
        taskType: 'UI_ONLY',
      });
      assert.equal(retryVoiceAtAAfterOpenB.ok, true);
      assert.equal(retryVoiceAtAAfterOpenB.deduplicated, true);

      // 2) Với task cũ có project_context_json = NULL ('legacy-task-1'), ngay cả khi B đang mở:
      //    - Gửi lại với projectPath trỏ tới A (repoRoot) trả 200 deduplicated: true
      //    - Khi approveGrant và dispatch lane trên 'legacy-task-1' lúc B đang mở, lane vẫn nhận đúng ngữ cảnh của A (repoRoot), không bị nhận nhầm ngữ cảnh B
      const retryLegacyNullCtxWhileBOpen = app.engine.createTask(token, {
        clientRequestId: 'req-legacy-1',
        title: 'Legacy Task',
        prompt: 'Prompt',
        taskType: 'UI_ONLY',
        projectPath: resolvedCwd,
      });
      assert.equal(retryLegacyNullCtxWhileBOpen.ok, true);
      assert.equal(retryLegacyNullCtxWhileBOpen.deduplicated, true);
      const legacyGrantWhileBOpen = app.engine.approveGrant(token, {
        taskId: 'legacy-task-1',
        ownerApprovalOlId: 'OL-2026-11-26-A14',
        slots: [executor],
      });
      assert.equal(legacyGrantWhileBOpen.ok, true);
      const dispatchedLegacyWhileBOpen = app.engine.dispatchLane(token, {
        taskId: 'legacy-task-1',
        laneId: 'legacy-lane-while-b-open',
      });
      assert.equal(dispatchedLegacyWhileBOpen.ok, true);
      assert.equal(dispatchedLegacyWhileBOpen.lane.projectContext.projectPath, filePath.resolve(process.cwd()));

      // Khi chọn lại dự án A (process.cwd()) ở sidebar và bấm New Chat (gửi projectPath: process.cwd()) -> task & lane phải gắn đúng dự án A, không bị dính sang dự án B
      const chatOnA = app.engine.createTask(token, {
        clientRequestId: 'chat-after-reselecting-project-a',
        title: 'Chat trên dự án A sau khi mở B rồi chọn lại A',
        prompt: 'Kiểm chứng G9 multi-project selection và G5 buildUiActionPayload',
        taskType: 'UI_ONLY',
        projectPath: process.cwd(),
      });
      assert.equal(chatOnA.ok, true);
      assert.equal(chatOnA.task.projectPath, filePath.resolve(process.cwd()));
      assert.equal(chatOnA.task.projectContext.projectPath, filePath.resolve(process.cwd()));
      assert.equal(chatOnA.task.projectContext.rulesCount, expectedRulesCount);

      // G5: Khi một task có 2 grant với bộ slot khác nhau:
      // - Trường hợp A: grant 1 có EXECUTOR, grant 2 (mới nhất) chỉ cấp RESEARCHER -> buildUiActionPayload('dispatchLane') phải chọn RESEARCHER từ grant 2 mới nhất (không lấy EXECUTOR từ recommendedSlots hay grant 1)
      const uiGrantPayload = buildUiActionPayload('approveGrant', { task: chatOnA.task });
      const grantWithExec = app.engine.approveGrant(token, uiGrantPayload);
      assert.equal(grantWithExec.ok, true);
      const latestGrantOnlyResearch = app.engine.approveGrant(token, {
        taskId: chatOnA.task.taskId,
        ownerApprovalOlId: 'OL-2026-11-26-A14',
        slots: [{ role: 'RESEARCHER', model: 'Gemini 4 Neon (High)', effort: 'high', workerCount: 1 }],
      });
      assert.equal(latestGrantOnlyResearch.ok, true);

      const uiDispatchResearchPayload = buildUiActionPayload('dispatchLane', {
        task: chatOnA.task,
        grants: [grantWithExec.grant, latestGrantOnlyResearch.grant],
        lanes: [],
      });
      assert.equal(uiDispatchResearchPayload.role, 'RESEARCHER');
      assert.equal(uiDispatchResearchPayload.model, 'Gemini 4 Neon (High)');
      const dispatchedByUiPayload = app.engine.dispatchLane(token, uiDispatchResearchPayload);
      assert.equal(dispatchedByUiPayload.ok, true);
      assert.equal(dispatchedByUiPayload.lane.projectContext.projectPath, filePath.resolve(process.cwd()));

      // Tạo thêm 1 task và 1 lane thuộc dự án B trước khi kiểm thử khôi phục migration
      const taskOnB = app.engine.createTask(token, {
        clientRequestId: 'task-on-proj-b',
        title: 'Task on Project B',
        prompt: 'Belongs to Project B',
        taskType: 'UI_ONLY',
        projectPath: projBDir,
      });
      assert.equal(taskOnB.ok, true);
      assert.equal(taskOnB.task.projectContext.projectPath, filePath.resolve(projBDir));
      const grantOnB = app.engine.approveGrant(token, {
        taskId: taskOnB.task.taskId,
        ownerApprovalOlId: 'OL-2026-11-26-A14',
        slots: [executor],
      });
      assert.equal(grantOnB.ok, true);
      const laneOnB = app.engine.dispatchLane(token, {
        taskId: taskOnB.task.taskId,
        laneId: 'lane-on-proj-b',
      });
      assert.equal(laneOnB.ok, true);
      assert.equal(laneOnB.lane.projectContext.projectPath, filePath.resolve(projBDir));

      // 3) Khởi động lại Harness trên cùng dataDir nhưng với repoRoot = projBDir (gốc B khác gốc A lúc migrate):
      //    - Giả lập:
      //      (a) taskOnB từng bị AE gán sai project_context_json về gốc A (mixedProjJson, KHÔNG phải NULL!) trong khi TASK_CREATED hoặc lane con ghi đúng B -> phải tự sửa lại taskOnB từ A về B
      //      (b) Một voice draft cũ của B ('rev-o-voice-on-b') từng bị gán sai project_context_json về gốc A, chưa có lane, draft_metadata_json.locale lưu 'vi-VN' và audit_events chỉ lưu locale gốc ' en-US ' -> phải dò khớp hash với locale gốc ' en-US ' để sửa lại từ A về B
      //      (c) Một voice draft cũ của B ('rev-v-voice-lane-only-b') từng bị AE gán sai project_context_json về gốc A, cả hash lẫn audit VOICE_TICKET_DRAFT_CREATED không chứa projectPath, nhưng lane con 'voice-lane-only-b' ghi đúng B -> phải tự sửa lại task từ A về B theo lane con
      await app.close();
      const rawDbForNull = new DatabaseSync(filePath.join(dataDir, 'harness_state.db'));
      rawDbForNull.prepare('UPDATE tasks SET project_context_json = NULL WHERE task_id = ?').run('legacy-task-1');
      rawDbForNull.prepare('UPDATE tasks SET project_context_json = ? WHERE task_id = ?').run(mixedProjJson, taskOnB.task.taskId);
      rawDbForNull.prepare('UPDATE lanes SET project_context_json = ? WHERE lane_id = ?').run(mixedProjJson, 'lane-on-proj-b');
      rawDbForNull.prepare('UPDATE lanes SET project_context_json = NULL WHERE lane_id = ?').run('legacy-lane-1');
      const revOVoiceOnBText = 'Bản nháp giọng nói Revision O trên dự án B với locale có khoảng trắng';
      const revOVoiceOnBHash = hashFn('sha256').update(JSON.stringify({
        transcriptText: revOVoiceOnBText,
        locale: ' en-US ',
        taskType: 'UI_ONLY',
        projectPath: filePath.resolve(projBDir),
      })).digest('hex');
      rawDbForNull.prepare(`
        INSERT INTO tasks (task_id, client_request_id, payload_sha256, title, prompt, task_type, status,
          recommended_slots_json, required_cto_domains_json, project_context_json, draft_metadata_json, created_at)
        VALUES (?, ?, ?, ?, ?, 'UI_ONLY', 'DRAFT', '[]', '["ui"]', ?, ?, '2026-11-26T00:00:00Z')
      `).run(
        'rev-o-voice-on-b', 'req-rev-o-voice-on-b', revOVoiceOnBHash, revOVoiceOnBText, 'Prompt Voice B',
        mixedProjJson,
        JSON.stringify({ locale: 'vi-VN', transcriptText: revOVoiceOnBText })
      );
      rawDbForNull.prepare(`
        INSERT INTO audit_events (event_id, action, actor_id, target_id, outcome, details_json, created_at)
        VALUES (?, 'VOICE_TICKET_DRAFT_CREATED', 'owner', 'rev-o-voice-on-b', 'OK', ?, '2026-11-26T00:00:00Z')
      `).run('audit-rev-o-voice-on-b', JSON.stringify({ clientRequestId: 'req-rev-o-voice-on-b', locale: ' en-US ', taskType: 'UI_ONLY' }));

      const revVVoiceLaneOnlyBText = 'Bản nháp giọng nói Revision V trên dự án B chỉ còn ngữ cảnh ở lane con';
      const revVVoiceLaneOnlyBHash = hashFn('sha256').update(JSON.stringify({
        transcriptText: revVVoiceLaneOnlyBText,
        locale: 'vi-VN',
        taskType: 'UI_ONLY',
      })).digest('hex');
      const projBCtxJson = JSON.stringify({
        projectPath: filePath.resolve(projBDir),
        projectName: filePath.basename(projBDir),
        hasAgentsMd: true,
        hasClaudeMd: false,
        rulesCount: 0,
        skillsCount: 0,
        rules: [],
        skills: [],
      });
      rawDbForNull.prepare(`
        INSERT INTO tasks (task_id, client_request_id, payload_sha256, title, prompt, task_type, status,
          recommended_slots_json, required_cto_domains_json, project_context_json, draft_metadata_json, created_at)
        VALUES (?, ?, ?, ?, ?, 'UI_ONLY', 'DRAFT', '[]', '["ui"]', ?, ?, '2026-11-26T00:00:00Z')
      `).run(
        'rev-v-voice-lane-only-b', 'req-rev-v-voice-lane-only-b', revVVoiceLaneOnlyBHash, revVVoiceLaneOnlyBText, 'Prompt Voice V B',
        mixedProjJson,
        JSON.stringify({ locale: 'vi-VN', transcriptText: revVVoiceLaneOnlyBText })
      );
      rawDbForNull.prepare(`
        INSERT INTO lanes (lane_id, task_id, role, model, effort, worker_count, active_slot_id,
          author_lineage_json, candidate_revision, diff_summary, status, continuation_bundle_json,
          project_context_json, circuit_breaker_json, updated_at)
        VALUES ('voice-lane-only-b', 'rev-v-voice-lane-only-b', 'EXECUTOR', 'gpt-6.2-sol', 'high', 1, 'acc1-business',
          '["acc1-business"]', 'rev-voice-b-1', 'Diff B', 'OPEN', NULL, ?, NULL, '2026-11-26T00:00:00Z')
      `).run(projBCtxJson);
      rawDbForNull.prepare(`
        INSERT INTO audit_events (event_id, action, actor_id, target_id, outcome, details_json, created_at)
        VALUES (?, 'VOICE_TICKET_DRAFT_CREATED', 'owner', 'rev-v-voice-lane-only-b', 'OK', ?, '2026-11-26T00:00:00Z')
      `).run('audit-rev-v-voice-lane-only-b', JSON.stringify({ clientRequestId: 'req-rev-v-voice-lane-only-b', locale: 'vi-VN', taskType: 'UI_ONLY' }));
      rawDbForNull.close();

      app = createHarnessServer({ repoRoot: projBDir, dataDir, expectedPassword: credentials.password });
      const { token: tokenRootB } = app.engine.login(credentials);
      const stateAfterRestartRootB = app.engine.getFullHarnessState(tokenRootB);
      const recoveredLegacyTask = stateAfterRestartRootB.tasks.find((t) => t.taskId === 'legacy-task-1');
      const recoveredLegacyLane = stateAfterRestartRootB.lanes.find((l) => l.laneId === 'legacy-lane-1');
      const recoveredTaskOnB = stateAfterRestartRootB.tasks.find((t) => t.taskId === taskOnB.task.taskId);
      const recoveredLaneOnB = stateAfterRestartRootB.lanes.find((l) => l.laneId === 'lane-on-proj-b');
      const recoveredVoiceOnB = stateAfterRestartRootB.tasks.find((t) => t.taskId === 'rev-o-voice-on-b');
      const recoveredVoiceLaneOnlyB = stateAfterRestartRootB.tasks.find((t) => t.taskId === 'rev-v-voice-lane-only-b');
      const recoveredChildLaneOnlyB = stateAfterRestartRootB.lanes.find((l) => l.laneId === 'voice-lane-only-b');
      assert.ok(recoveredLegacyTask?.projectContext);
      assert.equal(recoveredLegacyTask.projectContext.projectPath, filePath.resolve(process.cwd()));
      assert.ok(recoveredLegacyLane?.projectContext);
      assert.equal(recoveredLegacyLane.projectContext.projectPath, filePath.resolve(process.cwd()));
      assert.ok(recoveredTaskOnB?.projectContext);
      assert.equal(recoveredTaskOnB.projectContext.projectPath, filePath.resolve(projBDir));
      assert.ok(recoveredLaneOnB?.projectContext);
      assert.equal(recoveredLaneOnB.projectContext.projectPath, filePath.resolve(projBDir));
      assert.match(recoveredLaneOnB.projectContext.systemInstructionBrief, /Auto-loaded AGENTS\.md/);
      assert.ok(recoveredVoiceOnB?.projectContext);
      assert.equal(recoveredVoiceOnB.projectContext.projectPath, filePath.resolve(projBDir));
      assert.ok(recoveredVoiceLaneOnlyB?.projectContext);
      assert.equal(recoveredVoiceLaneOnlyB.projectContext.projectPath, filePath.resolve(projBDir));
      assert.ok(recoveredChildLaneOnlyB?.projectContext);
      assert.equal(recoveredChildLaneOnlyB.projectContext.projectPath, filePath.resolve(projBDir));

      const retryRevVVoiceLaneOnlyB = app.engine.createVoiceTicketDraft(tokenRootB, {
        clientRequestId: 'req-rev-v-voice-lane-only-b',
        transcriptText: revVVoiceLaneOnlyBText,
        locale: 'vi-VN',
        taskType: 'UI_ONLY',
        projectPath: projBDir,
      });
      assert.equal(retryRevVVoiceLaneOnlyB.ok, true);
      assert.equal(retryRevVVoiceLaneOnlyB.deduplicated, true);

      const retryRevOVoiceOnB = app.engine.createVoiceTicketDraft(tokenRootB, {
        clientRequestId: 'req-rev-o-voice-on-b',
        transcriptText: revOVoiceOnBText,
        locale: ' en-US ',
        taskType: 'UI_ONLY',
        projectPath: projBDir,
      });
      assert.equal(retryRevOVoiceOnB.ok, true);
      assert.equal(retryRevOVoiceOnB.deduplicated, true);

      const retryTaskOnBAfterRecovery = app.engine.createTask(tokenRootB, {
        clientRequestId: 'task-on-proj-b',
        title: 'Task on Project B',
        prompt: 'Belongs to Project B',
        taskType: 'UI_ONLY',
        projectPath: projBDir,
      });
      assert.equal(retryTaskOnBAfterRecovery.ok, true);
      assert.equal(retryTaskOnBAfterRecovery.deduplicated, true);
      const dispatchedNewLaneOnB = app.engine.dispatchLane(tokenRootB, {
        taskId: taskOnB.task.taskId,
        laneId: 'lane-2-on-proj-b-after-recovery',
      });
      assert.equal(dispatchedNewLaneOnB.ok, true);
      assert.equal(dispatchedNewLaneOnB.lane.projectContext.projectPath, filePath.resolve(projBDir));

      const retryLegacyWithAOnRootB = app.engine.createTask(tokenRootB, {
        clientRequestId: 'req-legacy-1',
        title: 'Legacy Task',
        prompt: 'Prompt',
        taskType: 'UI_ONLY',
        projectPath: resolvedCwd,
      });
      assert.equal(retryLegacyWithAOnRootB.ok, true);
      assert.equal(retryLegacyWithAOnRootB.deduplicated, true);
      const retryLegacyWithBOnRootB = app.engine.createTask(tokenRootB, {
        clientRequestId: 'req-legacy-1',
        title: 'Legacy Task',
        prompt: 'Prompt',
        taskType: 'UI_ONLY',
        projectPath: projBDir,
      });
      assert.equal(retryLegacyWithBOnRootB.ok, false);
      assert.equal(retryLegacyWithBOnRootB.status, 409);
      const dispatchedLegacyOnRootB = app.engine.dispatchLane(tokenRootB, {
        taskId: 'legacy-task-1',
        laneId: 'legacy-lane-restarted-on-root-b',
      });
      assert.equal(dispatchedLegacyOnRootB.ok, true);
      assert.equal(dispatchedLegacyOnRootB.lane.projectContext.projectPath, filePath.resolve(process.cwd()));
    } finally {
      fileSystem.rmSync(projBDir, { recursive: true, force: true, maxRetries: 3 });
    }

    // G7: Kiểm chứng không có endpoint cấp session tự động không cần mật khẩu, và mật khẩu có khoảng trắng đầu/cuối hoặc khóa owner_local_secret.key đều được so khớp nguyên văn qua /api/auth/login
    const defaultDataDir = fileSystem.mkdtempSync(filePath.join(os.tmpdir(), 'harness-default-auth-'));
    try {
      const defaultApp = createHarnessServer({ repoRoot: process.cwd(), dataDir: defaultDataDir });
      const generatedSecret = fileSystem.readFileSync(filePath.join(defaultDataDir, 'owner_local_secret.key'), 'utf8').trim();
      assert.equal(defaultApp.engine.login({ username: 'owner', password: 'wrong-password' }).status, 401);
      const validLogin = defaultApp.engine.login({ username: 'owner', password: generatedSecret, workspaceType: 'BUSINESS' });
      assert.equal(validLogin.ok, true);
      assert.ok(validLogin.token);
      await defaultApp.close();
    } finally {
      fileSystem.rmSync(defaultDataDir, { recursive: true, force: true, maxRetries: 3 });
    }

    const { token: finalToken } = app.engine.login(credentials);
    const granted = app.engine.approveGrant(finalToken, {
      taskId: created.task.taskId,
      ownerApprovalOlId: 'OL-2026-11-26-A14',
      slots: [executor],
    });
    assert.equal(granted.ok, true);

    const dispatched = app.engine.dispatchLane(finalToken, {
      taskId: created.task.taskId,
      laneId: 'lane-with-project-context',
    });
    assert.equal(dispatched.ok, true);
    assert.ok(dispatched.lane.projectContext, 'Dispatched lane must receive projectContext (G5)');
    assert.equal(dispatched.lane.projectContext.hasAgentsMd, true);
    assert.equal(dispatched.lane.projectContext.rulesCount, expectedRulesCount);
    assert.equal(dispatched.lane.projectContext.skillsCount, expectedSkillsCount);
    assert.ok(dispatched.lane.projectContext.systemInstructionBrief.includes(
      `Auto-loaded AGENTS.md + ${expectedRulesCount} rules + ${expectedSkillsCount} skills`));
    await app.close();
  } finally {
    try { await app?.close(); } catch {}
    fileSystem.rmSync(dataDir, { recursive: true, force: true, maxRetries: 3 });
  }
});

test('Ca 11 · EC-M2-10 · Probe Usage thật từ codex.exe app-server và agy.exe models trên máy', async () => {
  const { probeCodexAppServerLive, probeAgyModelsLive } = await import('../src/models/harness_engine.mjs');
  const codexLive = await probeCodexAppServerLive({ timeoutMs: 8000 });
  assert.equal(codexLive.liveVerified, true);
  assert.equal(codexLive.source, 'CODEX_APP_SERVER_LIVE');
  assert.equal(typeof codexLive.workspaceName, 'string');
  assert.ok(codexLive.primaryWindow && Number.isFinite(codexLive.primaryWindow.usedPct));
  assert.ok(codexLive.secondaryWindow && Number.isFinite(codexLive.secondaryWindow.usedPct));

  const agyLive = probeAgyModelsLive({ timeoutMs: 8000 });
  assert.equal(agyLive.liveVerified, true);
  assert.equal(agyLive.source, 'AGY_MODELS_LIVE');
  assert.equal(agyLive.availableModelsCount, expectedLiveAntigravityModelCount);
  assert.ok(agyLive.gemini4Models.includes('gemini-4-neon-high'));
});

test('Ca 12 · EC-M2-11 & R-04 · Chặng M2.1 #2 Replay & Usage Timeline Debugger (idempotent ingest, realpath junction guard, malformed JSONL, 0 vs null & runComparison)', () => withHarness(async ({ request, login, root }) => {
  await login();
  const { taskId } = await createTask(request, 'CROSS_DOMAIN_UI_API', 'timeline-task');
  await expectError(request, '/api/timeline/ingest', 403, 'ERR_PATH_OUTSIDE_ALLOWED_ROOT', {
    taskId, transcriptPath: 'C:/Windows/System32/drivers/etc/hosts',
  });

  // Kiểm thử chặn vượt biên qua directory junction trỏ ra ngoài root
  const outsideDir = fileSystem.mkdtempSync(filePath.join(os.tmpdir(), 'harness-outside-junction-'));
  try {
    const outsideFile = filePath.join(outsideDir, 'outside.jsonl');
    fileSystem.writeFileSync(outsideFile, '{"step_index":1}\n', 'utf8');
    const junctionDir = filePath.join(root, 'escaped-junction');
    fileSystem.symlinkSync(outsideDir, junctionDir, 'junction');
    await expectError(request, '/api/timeline/ingest', 403, 'ERR_PATH_OUTSIDE_ALLOWED_ROOT', {
      taskId, transcriptPath: filePath.join(junctionDir, 'outside.jsonl'),
    });
  } finally {
    fileSystem.rmSync(outsideDir, { recursive: true, force: true, maxRetries: 3 });
  }

  const transcriptJsonl = [
    JSON.stringify({ step_index: 1, role: 'RESEARCHER', actor: 'gemini-neon-gate7', model: 'Gemini 4 Neon (High)', effort: 'high', duration_ms: 1200, tokens_used: null, tools: ['read_file'], marker: 'NORMAL', revision: 'rev-A' }),
    '{corrupted_jsonl_line_should_be_skipped',
    JSON.stringify({ step_index: 2, role: 'EXECUTOR', actor: 'acc1-business', model: 'gpt-6.2-sol', effort: 'high', duration_ms: 3400, tokens_used: 2100, tools: ['write_file', 'run_command'], marker: '429_FAILOVER', revision: 'rev-A' }),
    JSON.stringify({ step_index: 3, role: 'TESTER', actor: 'codex-sol-tester', model: 'gpt-6.2-sol', effort: 'high', duration_ms: 1500, tokens_used: 0, tools: ['node_test'], marker: 'QA_FAIL', revision: 'rev-A' }),
    JSON.stringify({ step_index: 1, role: 'EXECUTOR', actor: 'acc1-personal', model: 'gpt-6.2-sol', effort: 'high', duration_ms: 1800, tokens_used: 1100, tools: ['edit_file'], marker: 'NORMAL', revision: 'rev-B' }),
    JSON.stringify({ step_index: 2, role: 'CTO', actor: 'codex-astra-cto', model: 'gpt-6.2-astra', effort: 'medium', duration_ms: 950, tokens_used: 600, tools: ['company-cto'], marker: 'CTO_APPROVE', revision: 'rev-B' }),
  ].join('\n');

  const firstIngest = await request('/api/timeline/ingest', { status: 201, body: { taskId, transcriptJsonl } });
  assert.equal(firstIngest.ingestedCount, 5);
  assert.equal(firstIngest.skippedMalformedLines, 1);

  const secondIngest = await request('/api/timeline/ingest', { status: 201, body: { taskId, transcriptJsonl } });
  assert.equal(secondIngest.timeline.steps.length, 5);
  assert.equal(secondIngest.timeline.summary.totalTokens, 2100 + 0 + 1100 + 600);
  assert.equal(secondIngest.timeline.summary.qaFailCount, 1);
  assert.equal(secondIngest.timeline.summary.failover429Count, 1);
  // Kiểm chứng tường minh cả tokens_used === null lẫn tokens_used === 0 được bảo toàn khác nhau
  const nullStep = secondIngest.timeline.steps.find((s) => s.candidateRevision === 'rev-A' && s.stepIndex === 1);
  const zeroStep = secondIngest.timeline.steps.find((s) => s.candidateRevision === 'rev-A' && s.stepIndex === 3);
  assert.strictEqual(nullStep.tokensUsed, null);
  assert.strictEqual(zeroStep.tokensUsed, 0);

  const fetched = await request(`/api/timeline?taskId=${encodeURIComponent(taskId)}`);
  assert.equal(fetched.runComparison.length, 2);
  const revAComp = fetched.runComparison.find((r) => r.candidateRevision === 'rev-A');
  const revBComp = fetched.runComparison.find((r) => r.candidateRevision === 'rev-B');
  assert.equal(revAComp.totalTokens, 2100);
  assert.equal(revBComp.totalTokens, 1700);
  assert.equal(revBComp.tokenDeltaFromPrevious, -400);
}));

test('Ca 13 · EC-M2-12 & R-01 · Chặng M2.1 #3 Budget Circuit-Breaker & Auto-Throttle (<15% quota, SKIPPED_UNKNOWN_QUOTA, AUTO_ROTATE nối authorLineage, THROTTLE_EFFORT, bảo vệ Hard Pins & nối Live Probe)', (testContext) => withHarness(async ({ request, login }) => {
  await login();
  const { taskId } = await createTask(request, 'UI_ONLY', 'circuit-breaker-task');
  const researchSlot = { role: 'RESEARCHER', model: 'Gemini 4 Neon (High)', effort: 'high', workerCount: 1 };
  const leadSlot = { role: 'LEAD_UI', model: 'gpt-6.2-sol', effort: 'xhigh', workerCount: 1 };
  const testerSlot = { role: 'TESTER', model: 'gpt-6.2-sol', effort: 'high', workerCount: 1 };
  // Phân bổ động theo năng lực & Live Usage (đã gỡ tỷ lệ cứng 70/30).
  const approvedGrant = await approve(request, taskId, [researchSlot, leadSlot, executor, testerSlot]);
  assert.equal(approvedGrant.grant.allocationSummary.mode, 'live_usage_dynamic');

  await expectError(request, '/api/usage/circuit-breaker', 400, 'INVALID_CIRCUIT_BREAKER_THRESHOLD', {
    role: 'EXECUTOR', model: 'gpt-6.2-sol', effort: 'high', safeRemainingThresholdPct: 0,
  });

  const unknownQuota = await request('/api/usage/circuit-breaker', {
    body: { role: 'RESEARCHER', model: 'Gemini 4 Neon (High)', effort: 'high', usedPct: null },
  });
  assert.equal(unknownQuota.circuitBreaker.action, 'SKIPPED_UNKNOWN_QUOTA');

  // F-24: chặn tuyệt đối xoay chéo BUSINESS -> PERSONAL khi hết quota dưới ngưỡng.
  await expectError(request, '/api/lanes/dispatch', 429, 'ERR_CIRCUIT_BREAKER_TRIPPED', {
    taskId,
    laneId: 'lane-cb-blocked-cross-workspace',
    role: 'EXECUTOR',
    model: 'gpt-6.2-sol',
    effort: 'high',
    simulatedPrimaryUsedPct: 89,
    simulatedSecondaryUsedPct: 40,
    circuitBreakerPolicy: 'AUTO_ROTATE',
    safeRemainingThresholdPct: 15,
  });

  const throttled = await request('/api/lanes/dispatch', {
    status: 201,
    body: {
      taskId,
      laneId: 'lane-cb-throttled-lead',
      role: 'LEAD_UI',
      model: 'gpt-6.2-sol',
      effort: 'xhigh',
      simulatedPrimaryUsedPct: 90,
      circuitBreakerPolicy: 'THROTTLE_EFFORT',
      safeRemainingThresholdPct: 15,
    },
  });
  assert.equal(throttled.circuitBreaker.action, 'THROTTLED');
  assert.equal(throttled.lane.effort, 'high');

  const tripped = await expectError(request, '/api/lanes/dispatch', 429, 'ERR_CIRCUIT_BREAKER_TRIPPED', {
    taskId,
    laneId: 'lane-cb-hard-pin-tripped',
    role: 'EXECUTOR',
    model: 'gpt-6.2-sol',
    effort: 'high',
    simulatedPrimaryUsedPct: 92,
    circuitBreakerPolicy: 'THROTTLE_EFFORT',
    safeRemainingThresholdPct: 15,
  });
  assert.equal(tripped.hardPinProtected, true);

  // 5. Nối kết quả probe live từ codex.exe app-server trực tiếp vào quyết định dispatch và đối chiếu đúng workspace nguồn
  const { mapCodexPlanToWorkspaceType, setLiveCodexProbeCacheForTest } = await import('../src/models/harness_engine.mjs');
  testContext.after(() => setLiveCodexProbeCacheForTest(null, 0));
  assert.strictEqual(mapCodexPlanToWorkspaceType(null), null);
  assert.strictEqual(mapCodexPlanToWorkspaceType('unknown'), null);
  assert.strictEqual(mapCodexPlanToWorkspaceType('team'), 'BUSINESS');
  assert.strictEqual(mapCodexPlanToWorkspaceType('plus'), 'PERSONAL');

  // Khi probe live thiếu cả 2 cửa sổ quota, kể cả có truyền kèm simulatedPrimaryUsedPct thì useLiveCodexProbe: true vẫn phải chặn 503 ERR_LIVE_QUOTA_PROBE_UNAVAILABLE
  setLiveCodexProbeCacheForTest({
    liveVerified: true,
    source: 'CODEX_APP_SERVER_LIVE',
    mappedWorkspaceType: 'PERSONAL',
    primaryWindow: null,
    secondaryWindow: null,
  });
  await expectError(request, '/api/lanes/dispatch', 503, 'ERR_LIVE_QUOTA_PROBE_UNAVAILABLE', {
    taskId,
    laneId: 'lane-cb-missing-live-windows',
    role: 'EXECUTOR',
    model: 'gpt-6.2-sol',
    effort: 'high',
    useLiveCodexProbe: true,
    simulatedPrimaryUsedPct: 10,
    safeRemainingThresholdPct: 15,
  });
  // Kể cả với lane Gemini (RESEARCHER) có grant hợp lệ, nếu bật useLiveCodexProbe: true khi thiếu cửa sổ live vẫn phải chặn 503 thay vì lọt vào SKIPPED_UNKNOWN_QUOTA
  await expectError(request, '/api/lanes/dispatch', 503, 'ERR_LIVE_QUOTA_PROBE_UNAVAILABLE', {
    taskId,
    laneId: 'lane-cb-gemini-missing-live-windows',
    role: 'RESEARCHER',
    model: 'Gemini 4 Neon (High)',
    effort: 'high',
    useLiveCodexProbe: true,
    safeRemainingThresholdPct: 15,
  });

  // Khi probe live có cửa sổ quota nhưng mappedWorkspaceType là null (planType không nhận diện được) -> chặn 409 ERR_LIVE_PROBE_WORKSPACE_MISMATCH
  setLiveCodexProbeCacheForTest({
    liveVerified: true,
    source: 'CODEX_APP_SERVER_LIVE',
    mappedWorkspaceType: null,
    primaryWindow: { usedPct: 20, remainingPct: 80 },
    secondaryWindow: null,
  });
  await expectError(request, '/api/lanes/dispatch', 409, 'ERR_LIVE_PROBE_WORKSPACE_MISMATCH', {
    taskId,
    laneId: 'lane-cb-null-mapped-ws',
    role: 'EXECUTOR',
    model: 'gpt-6.2-sol',
    effort: 'high',
    useLiveCodexProbe: true,
    safeRemainingThresholdPct: 15,
  });

  setLiveCodexProbeCacheForTest(null, 0);
  if (process.env.HARNESS_TEST_OFFLINE === '1') {
    setLiveCodexProbeCacheForTest({
      liveVerified: true,
      source: 'CODEX_APP_SERVER_LIVE',
      mappedWorkspaceType: 'BUSINESS',
      primaryWindow: { usedPct: 20, remainingPct: 80 },
      secondaryWindow: { usedPct: 30, remainingPct: 70 },
      effectiveUsedPct: 30,
    });
  }

  const liveProbe = await request('/api/live/codex');
  assert.equal(liveProbe.liveVerified, true);
  const liveWorkspace = liveProbe.mappedWorkspaceType;
  assert.ok(['BUSINESS', 'PERSONAL'].includes(liveWorkspace));
  const otherWorkspace = liveWorkspace === 'BUSINESS' ? 'PERSONAL' : 'BUSINESS';
  const effectiveRemainingPercentage = Math.min(
    liveProbe.primaryWindow?.remainingPct ?? 100,
    liveProbe.secondaryWindow?.remainingPct ?? 100,
  );
  const liveDispatchRequest = {
    taskId,
    laneId: 'lane-cb-from-live-probe',
    role: 'EXECUTOR',
    model: 'gpt-6.2-sol',
    effort: 'high',
    useLiveCodexProbe: true,
    safeRemainingThresholdPct: 15,
  };
  const isBelowQuotaThreshold = effectiveRemainingPercentage < liveDispatchRequest.safeRemainingThresholdPct;
  // Backend xác minh workspace trước khi tính quota. Slot lệch phải trả 409 ở cả hai mức quota.
  await request('/api/workspace/switch', { body: { targetWorkspace: otherWorkspace } });
  await expectError(request, '/api/lanes/dispatch', 409, 'ERR_LIVE_PROBE_WORKSPACE_MISMATCH', {
    ...liveDispatchRequest, laneId: 'lane-cb-mismatch-ws',
  });

  await request('/api/workspace/switch', { body: { targetWorkspace: liveWorkspace } });
  if (isBelowQuotaThreshold) {
    const blocked = await expectError(request, '/api/lanes/dispatch', 429,
      'ERR_CIRCUIT_BREAKER_TRIPPED', liveDispatchRequest);
    assert.equal(blocked.hardPinProtected, true);
    return;
  }
  const liveDispatched = await request('/api/lanes/dispatch', {
    status: 201,
    body: liveDispatchRequest,
  });
  assert.equal(liveDispatched.circuitBreaker.quotaSource, 'LIVE_CODEX_APP_SERVER');
  assert.equal(liveDispatched.circuitBreaker.action, 'ALLOW');
  const expectedUsed = Math.round(100 - liveDispatched.circuitBreaker.effectiveRemainingPct);
  const usageAfterLive = await request('/api/usage');
  assert.equal(usageAfterLive.codex.workspaces.find((slot) => slot.workspaceType === liveWorkspace).usedPct, expectedUsed);
  assert.equal(usageAfterLive.codex.workspaces.find((slot) => slot.workspaceType === otherWorkspace).usedPct,
    otherWorkspace === 'BUSINESS' ? 45 : 18);
}));

test('Ca 14 · EC-M2-13 & R-05 · Chặng M2.1 #4 A-B Shadow Diff 2 cột Gemini vs Codex (outer-join OMITTED, adjudicate, STALE_BY_DIFF và chặn duyệt lại bản đã stale)', () => withHarness(async ({ request, login }) => {
  await login();
  const { taskId } = await createTask(request, 'UI_ONLY', 'shadow-diff-task');
  await approve(request, taskId);
  const lane = await dispatch(request, taskId, 'lane-shadow-diff');
  const rev = lane.candidateRevision;

  await expectError(request, '/api/reviews/shadow-diff', 400, 'ERR_SHADOW_DIFF_INVALID_STREAMS', {
    taskId, candidateRevision: rev,
    geminiReview: { provider: 'codex', actorId: 'a1', items: [] },
    codexReview: { provider: 'codex', actorId: 'a2', items: [] },
  });

  // Chặn lưu shadowDiff với laneId không tồn tại (404 ERR_LANE_NOT_FOUND)
  await expectError(request, '/api/reviews/shadow-diff', 404, 'ERR_LANE_NOT_FOUND', {
    taskId,
    laneId: 'non-existent-lane',
    candidateRevision: rev,
    geminiReview: { provider: 'gemini', actorId: 'g1', candidateRevision: rev, items: [] },
    codexReview: { provider: 'codex', actorId: 'c1', candidateRevision: rev, items: [] },
  });

  const created = await request('/api/reviews/shadow-diff', {
    status: 201,
    body: {
      taskId,
      candidateRevision: rev,
      stage: 'CTO',
      geminiReview: {
        provider: 'gemini',
        actorId: 'gemini-neon-gate7',
        candidateRevision: rev,
        items: [
          { gateOrTopic: 'G4', decision: 'PASS', severity: 'INFO', sourceLine: 'test_harness_end_to_end.mjs:393', summary: 'RED -> GREEN đạt' },
          { gateOrTopic: 'G5', decision: 'PASS', severity: 'INFO', sourceLine: 'harness_engine.mjs:630', summary: 'Đạt AC' },
          { gateOrTopic: 'G9', decision: 'FAIL', severity: 'RISK', sourceLine: 'harness_db.mjs:158', summary: 'Thiếu ALTER TABLE' },
        ],
      },
      codexReview: {
        provider: 'codex',
        actorId: 'codex-astra-cto',
        candidateRevision: rev,
        items: [
          { gateOrTopic: 'G4', decision: 'PASS', severity: 'INFO', sourceLine: 'test_harness_end_to_end.mjs:393', summary: 'RED -> GREEN đạt' },
          { gateOrTopic: 'G5', decision: 'FAIL', severity: 'RISK', sourceLine: 'harness_engine.mjs:634', summary: 'usedPct cần là null' },
        ],
      },
    },
  });

  const { shadowDiff } = created;
  assert.equal(shadowDiff.consensusItems.length, 1);
  assert.equal(shadowDiff.consensusItems[0].gateOrTopic, 'G4');
  assert.equal(shadowDiff.conflictItems.length, 2);
  const g9Conflict = shadowDiff.conflictItems.find((item) => item.gateOrTopic === 'G9');
  assert.equal(g9Conflict.codexView.decision, 'OMITTED');
  assert.equal(shadowDiff.laneId, 'lane-shadow-diff');

  // Duyệt bản ghi trước -> ADJUDICATED_BY_OWNER
  const adjudicated = await request('/api/reviews/shadow-diff/adjudicate', {
    body: {
      shadowId: shadowDiff.shadowId,
      ownerApprovalOlId: 'OL-2026-11-26-A14',
      resolutions: { G5: 'ADOPT_CODEX_NULL_PCT', G9: 'ADOPT_GEMINI_ALTER_TABLE' },
    },
  });
  assert.equal(adjudicated.shadowDiff.status, 'ADJUDICATED_BY_OWNER');

  // Sau khi đã duyệt (ADJUDICATED_BY_OWNER), một lane khác trên cùng task bị dispatch và mutate-diff KHÔNG được làm stale bản ghi đã duyệt của lane-shadow-diff
  await dispatch(request, taskId, 'unrelated-lane-same-task', { diffSummary: 'Other lane diff' });
  await request('/api/lanes/mutate-diff', {
    body: { laneId: 'unrelated-lane-same-task', newDiffSummary: 'Unrelated lane mutated diff after adjudication', actorSlotId: 'acc1-business' },
  });
  const listAfterUnrelatedDiff = await request(`/api/reviews/shadow-diff?taskId=${encodeURIComponent(taskId)}`);
  assert.equal(listAfterUnrelatedDiff.shadowDiffs[0].status, 'ADJUDICATED_BY_OWNER');

  // Tạo thêm 1 bản ghi PENDING_OWNER trên cùng lane-shadow-diff trước khi mutate-diff để kiểm chứng cả PENDING_OWNER lẫn ADJUDICATED_BY_OWNER đều chuyển sang STALE_BY_DIFF và rút khỏi hàng đợi /api/remote/pending-approvals
  const pendingSecond = await request('/api/reviews/shadow-diff', {
    status: 201,
    body: {
      taskId,
      laneId: 'lane-shadow-diff',
      candidateRevision: rev,
      stage: 'GATE7',
      geminiReview: {
        provider: 'gemini',
        actorId: 'gemini-neon-gate7',
        candidateRevision: rev,
        items: [{ gateOrTopic: 'R-01', decision: 'FAIL', severity: 'RISK', sourceLine: 'harness_engine.mjs:900', summary: 'Cần check window' }],
      },
      codexReview: {
        provider: 'codex',
        actorId: 'codex-astra-cto',
        candidateRevision: rev,
        items: [{ gateOrTopic: 'R-01', decision: 'PASS', severity: 'INFO', sourceLine: 'harness_engine.mjs:900', summary: 'Đã có check' }],
      },
    },
  });
  assert.equal(pendingSecond.shadowDiff.status, 'PENDING_OWNER');
  const queueBeforeDiff = await request('/api/remote/pending-approvals');
  assert.ok(queueBeforeDiff.pendingShadowDiffs.some((s) => s.shadowId === pendingSecond.shadowDiff.shadowId));

  // Khi lane bị mutate diff sang revision mới -> mọi shadowDiff cũ (cả ADJUDICATED_BY_OWNER lẫn PENDING_OWNER) đều tự động chuyển sang STALE_BY_DIFF, rút khỏi pending-approvals và chặn duyệt lại
  await request('/api/lanes/mutate-diff', {
    body: { laneId: 'lane-shadow-diff', newDiffSummary: 'New diff after shadow diff', actorSlotId: 'acc1-business' },
  });
  const listAfterDiff = await request(`/api/reviews/shadow-diff?taskId=${encodeURIComponent(taskId)}`);
  assert.ok(listAfterDiff.shadowDiffs.every((s) => s.status === 'STALE_BY_DIFF'));
  const queueAfterDiff = await request('/api/remote/pending-approvals');
  assert.equal(queueAfterDiff.pendingShadowDiffs.some((s) => s.shadowId === pendingSecond.shadowDiff.shadowId), false);

  await expectError(request, '/api/reviews/shadow-diff/adjudicate', 409, 'ERR_SHADOW_DIFF_STALE_REVISION', {
    shadowId: shadowDiff.shadowId,
    ownerApprovalOlId: 'OL-2026-11-26-A14',
    resolutions: { G5: 'RETRY_ON_STALE' },
  });
  await expectError(request, '/api/remote/approve', 409, 'ERR_SHADOW_DIFF_STALE_REVISION', {
    idempotencyKey: 'remote-stale-shadow',
    targetType: 'SHADOW_DIFF',
    targetId: shadowDiff.shadowId,
    ownerApprovalOlId: 'OL-2026-11-26-A14',
    decision: 'APPROVE',
  });
}));

test('Ca 15 · EC-M2-14 & R-02 · Chặng M2.2 #1 Remote Control Bridge (agy remote-control + SmartKeepAwake SetThreadExecutionState + duyệt từ xa idempotent)', () => withHarness(async ({ request, login, root }) => {
  await login();
  const fakeKeepAwakePath = filePath.join(root, 'keepawake_state.json');
  fileSystem.writeFileSync(fakeKeepAwakePath, JSON.stringify({
    pid: process.pid,
    mode: 'Auto',
    idleSec: 3,
    remSec: 597,
    busyNames: ['agy', 'codex'],
    userActive: true,
  }), 'utf8');

  // AUD3-07: từ chối tham số keepAwakePath do client gửi lên qua query string.
  await expectError(request, `/api/remote/status?keepAwakePath=${encodeURIComponent(fakeKeepAwakePath)}`, 400, 'ERROR_KEEP_AWAKE_PATH_NOT_ALLOWED', undefined, 'GET');
  const status = await request('/api/remote/status');
  assert.equal(status.cliVerified, true);
  assert.ok(['REGISTERED', 'NOT_REGISTERED'].includes(status.daemonStatus));
  assert.equal(status.powerPlanModified, false);
  assert.equal(status.keepAwake.mechanism, 'SetThreadExecutionState');
  assert.equal(status.keepAwake.workerScriptVerified, true);
  assert.equal(status.keepAwake.powerPlanModified, false);

  const { taskId } = await createTask(request, 'UI_ONLY', 'remote-approval-task');
  const pendingBefore = await request('/api/remote/pending-approvals');
  assert.ok(pendingBefore.ungrantedTasks.some((t) => t.taskId === taskId));

  const approvePayload = {
    idempotencyKey: 'remote-key-01',
    targetType: 'GRANT',
    targetId: taskId,
    ownerApprovalOlId: 'OL-2026-11-26-A14',
    decision: 'APPROVE',
    sourceDevice: 'phone-remote',
  };
  const firstApprove = await request('/api/remote/approve', { body: approvePayload });
  assert.equal(firstApprove.deduplicated, false);
  assert.equal(firstApprove.task.status, 'GRANT_APPROVED');

  const retrySame = await request('/api/remote/approve', { body: approvePayload });
  assert.equal(retrySame.deduplicated, true);

  await expectError(request, '/api/remote/approve', 409, 'ERR_IDEMPOTENCY_PAYLOAD_MISMATCH', {
    ...approvePayload, decision: 'REJECT',
  });
}));

test('Ca 16 · EC-M2-15 & R-03 · Chặng M2.2 #5 Voice-to-Ticket Tiếng Việt -> hàng đợi DRAFT -> chặn chạy trước khi duyệt -> confirm-draft & discard-draft chặn kích hoạt lại', () => withHarness(async ({ request, login }) => {
  await login();

  await expectError(request, '/api/tickets/voice-draft', 422, 'ERR_STT_TRANSCRIPT_REQUIRED', {
    clientRequestId: 'voice-no-stt',
    audioMeta: { durationSec: 22, mimeType: 'audio/webm', sizeBytes: 48000 },
  });

  await expectError(request, '/api/tickets/voice-draft', 400, 'INVALID_VOICE_TRANSCRIPT', {
    clientRequestId: 'voice-empty',
    transcriptText: '   ',
  });

  const drafted = await request('/api/tickets/voice-draft', {
    status: 201,
    body: {
      clientRequestId: 'voice-vi-01',
      transcriptText: 'Thêm cầu chì bảo vệ quota dưới 15 phần trăm cho ứng dụng Agent Harness trong thư mục Tools/AgentHarness, tuyệt đối không chạm vào Assets của Unity, kiểm thử bằng node test e2e và clean room smoke test.',
      locale: 'vi-VN',
      taskType: 'UI_ONLY',
      projectPath: process.cwd(),
    },
  });
  assert.equal(drafted.task.status, 'DRAFT');
  assert.equal(drafted.task.projectPath, filePath.resolve(process.cwd()));

  // G9: Gửi lại cùng clientRequestId với projectPath viết HOA/thường khác nhau trên cùng thư mục Windows phải trả 200 deduplicated: true
  const retryCaseInsensitivePath = await request('/api/tickets/voice-draft', {
    status: 200,
    body: {
      clientRequestId: 'voice-vi-01',
      transcriptText: 'Thêm cầu chì bảo vệ quota dưới 15 phần trăm cho ứng dụng Agent Harness trong thư mục Tools/AgentHarness, tuyệt đối không chạm vào Assets của Unity, kiểm thử bằng node test e2e và clean room smoke test.',
      locale: 'vi-VN',
      taskType: 'UI_ONLY',
      projectPath: process.cwd().toUpperCase(),
    },
  });
  assert.equal(retryCaseInsensitivePath.deduplicated, true);

  // G9: Nếu gửi lại cùng clientRequestId, nội dung và projectPath nhưng đổi locale (ví dụ đã tạo với en-US rồi gửi lại với vi-VN) phải trả 409 ERR_IDEMPOTENCY_PAYLOAD_MISMATCH
  const draftedEn = await request('/api/tickets/voice-draft', {
    status: 201,
    body: {
      clientRequestId: 'voice-locale-check-01',
      transcriptText: 'Kiểm tra đổi locale từ en-US sang vi-VN trong Tools/AgentHarness.',
      locale: 'en-US',
      taskType: 'UI_ONLY',
      projectPath: process.cwd(),
    },
  });
  assert.equal(draftedEn.draftMetadata.locale, 'en-US');
  await expectError(request, '/api/tickets/voice-draft', 409, 'ERR_IDEMPOTENCY_PAYLOAD_MISMATCH', {
    clientRequestId: 'voice-locale-check-01',
    transcriptText: 'Kiểm tra đổi locale từ en-US sang vi-VN trong Tools/AgentHarness.',
    locale: 'vi-VN',
    taskType: 'UI_ONLY',
    projectPath: process.cwd(),
  });
  await expectError(request, '/api/tickets/voice-draft', 409, 'ERR_IDEMPOTENCY_PAYLOAD_MISMATCH', {
    clientRequestId: 'voice-locale-check-01',
    transcriptText: 'Kiểm tra đổi locale từ en-US sang vi-VN trong Tools/AgentHarness.',
    locale: ' en-US ',
    taskType: 'UI_ONLY',
    projectPath: process.cwd(),
  });
  // G9: Kiểm chứng tạo draft với locale: null (chấp nhận và dùng mặc định 'vi-VN' như Revision V) và gửi lại nguyên yêu cầu locale: null trả 200 deduplicated: true
  const draftedNullLocale = await request('/api/tickets/voice-draft', {
    status: 201,
    body: {
      clientRequestId: 'voice-null-locale-01',
      transcriptText: 'Kiểm tra tạo và gửi lại yêu cầu Voice-to-Ticket với locale null trong Tools/AgentHarness.',
      locale: null,
      taskType: 'UI_ONLY',
      projectPath: process.cwd(),
    },
  });
  assert.equal(draftedNullLocale.deduplicated, false);
  assert.equal(draftedNullLocale.draftMetadata.locale, 'vi-VN');
  const retryNullLocale = await request('/api/tickets/voice-draft', {
    status: 200,
    body: {
      clientRequestId: 'voice-null-locale-01',
      transcriptText: 'Kiểm tra tạo và gửi lại yêu cầu Voice-to-Ticket với locale null trong Tools/AgentHarness.',
      locale: null,
      taskType: 'UI_ONLY',
      projectPath: process.cwd().toLowerCase(),
    },
  });
  assert.equal(retryNullLocale.deduplicated, true);
  assert.equal(retryNullLocale.draftMetadata.locale, 'vi-VN');
  await expectError(request, '/api/tickets/voice-draft', 409, 'ERR_IDEMPOTENCY_PAYLOAD_MISMATCH', {
    clientRequestId: 'voice-null-locale-01',
    transcriptText: 'Kiểm tra tạo và gửi lại yêu cầu Voice-to-Ticket với locale null trong Tools/AgentHarness.',
    locale: 'en-US',
    taskType: 'UI_ONLY',
    projectPath: process.cwd(),
  });
  // G9: Kiểm chứng tạo draft qua HTTP JSON với locale: {} và gửi lại nguyên JSON locale: {} trả 200 deduplicated: true
  const draftedObjLocale = await request('/api/tickets/voice-draft', {
    status: 201,
    body: {
      clientRequestId: 'voice-obj-locale-01',
      transcriptText: 'Kiểm tra tạo và gửi lại yêu cầu Voice-to-Ticket với locale đối tượng rỗng trong Tools/AgentHarness.',
      locale: {},
      taskType: 'UI_ONLY',
      projectPath: process.cwd(),
    },
  });
  assert.equal(draftedObjLocale.deduplicated, false);
  assert.equal(draftedObjLocale.draftMetadata.locale, 'vi-VN');
  const retryObjLocaleHttp = await request('/api/tickets/voice-draft', {
    status: 200,
    body: {
      clientRequestId: 'voice-obj-locale-01',
      transcriptText: 'Kiểm tra tạo và gửi lại yêu cầu Voice-to-Ticket với locale đối tượng rỗng trong Tools/AgentHarness.',
      locale: {},
      taskType: 'UI_ONLY',
      projectPath: process.cwd().toLowerCase(),
    },
  });
  assert.equal(retryObjLocaleHttp.deduplicated, true);
  await expectError(request, '/api/tickets/voice-draft', 409, 'ERR_IDEMPOTENCY_PAYLOAD_MISMATCH', {
    clientRequestId: 'voice-obj-locale-01',
    transcriptText: 'Kiểm tra tạo và gửi lại yêu cầu Voice-to-Ticket với locale đối tượng rỗng trong Tools/AgentHarness.',
    locale: null,
    taskType: 'UI_ONLY',
    projectPath: process.cwd(),
  });
  // - Tạo 1 draft không truyền projectPath (lưu legacyPayloadSha256 trên activeProject = process.cwd())
  // - Gửi lại cùng request có kèm projectPath: process.cwd() -> trả 200 deduplicated: true (không bị lỗi 409 sau nâng cấp)
  // - Gửi lại cùng request nhưng đổi sang projectPath: otherProjDir -> trả 409 ERR_IDEMPOTENCY_PAYLOAD_MISMATCH và không làm đổi activeProject
  const legacyVoice = await request('/api/tickets/voice-draft', {
    status: 201,
    body: {
      clientRequestId: 'voice-vi-legacy-upgrade',
      transcriptText: 'Kiểm tra retry sau nâng cấp trên cùng dự án cho Tools/AgentHarness, không chạm Assets, kiểm thử bằng node test e2e.',
      locale: 'vi-VN',
      taskType: 'UI_ONLY',
    },
  });
  assert.equal(legacyVoice.deduplicated, false);
  const retryAfterUpgradeSameProj = await request('/api/tickets/voice-draft', {
    status: 200,
    body: {
      clientRequestId: 'voice-vi-legacy-upgrade',
      transcriptText: 'Kiểm tra retry sau nâng cấp trên cùng dự án cho Tools/AgentHarness, không chạm Assets, kiểm thử bằng node test e2e.',
      locale: 'vi-VN',
      taskType: 'UI_ONLY',
      projectPath: process.cwd(),
    },
  });
  assert.equal(retryAfterUpgradeSameProj.deduplicated, true);

  const otherProjDir = fileSystem.mkdtempSync(filePath.join(os.tmpdir(), 'voice-other-proj-'));
  try {
    await expectError(request, '/api/tickets/voice-draft', 409, 'ERR_IDEMPOTENCY_PAYLOAD_MISMATCH', {
      clientRequestId: 'voice-vi-01',
      transcriptText: 'Thêm cầu chì bảo vệ quota dưới 15 phần trăm cho ứng dụng Agent Harness trong thư mục Tools/AgentHarness, tuyệt đối không chạm vào Assets của Unity, kiểm thử bằng node test e2e và clean room smoke test.',
      locale: 'vi-VN',
      taskType: 'UI_ONLY',
      projectPath: otherProjDir,
    });
    const currentState = await request('/api/state');
    assert.equal(currentState.activeProject.projectPath, filePath.resolve(process.cwd()));
  } finally {
    fileSystem.rmSync(otherProjDir, { recursive: true, force: true, maxRetries: 3 });
  }
  assert.ok(drafted.draftMetadata.context);
  assert.match(drafted.draftMetadata.scope, /Tools\/AgentHarness/);
  assert.match(drafted.draftMetadata.constraints, /Assets/);
  assert.match(drafted.draftMetadata.verification, /e2e|smoke/i);
  assert.ok(Array.isArray(drafted.draftMetadata.riskSignals));

  await expectError(request, '/api/grants/approve', 409, 'ERR_VOICE_TICKET_STILL_DRAFT', {
    taskId: drafted.task.taskId,
    ownerApprovalOlId: 'OL-2026-11-26-A14',
    slots: [executor],
  });
  await expectError(request, '/api/lanes/dispatch', 409, 'ERR_VOICE_TICKET_STILL_DRAFT', {
    taskId: drafted.task.taskId,
    laneId: 'lane-from-unconfirmed-voice',
  });

  const confirmed = await request('/api/tickets/confirm-draft', {
    body: { taskId: drafted.task.taskId, ownerApprovalOlId: 'OL-2026-11-26-A14' },
  });
  assert.equal(confirmed.task.status, 'CREATED');

  await expectError(request, '/api/tickets/confirm-draft', 409, 'ERR_TASK_NOT_IN_DRAFT', {
    taskId: drafted.task.taskId,
  });

  await approve(request, drafted.task.taskId, [executor]);
  const dispatched = await dispatch(request, drafted.task.taskId, 'lane-from-confirmed-voice');
  assert.equal(dispatched.status, 'OPEN');

  const draftNoAccent = await request('/api/tickets/voice-draft', {
    status: 201,
    body: {
      clientRequestId: 'voice-vi-no-accent',
      transcriptText: 'Sua giao dien bang diem trong Tools AgentHarness khong dung vao Assets kiem tra bang node test',
    },
  });
  assert.equal(draftNoAccent.task.status, 'DRAFT');
  const discarded = await request('/api/tickets/discard-draft', {
    body: { taskId: draftNoAccent.task.taskId, reason: 'Owner hủy bản nháp thử nghiệm' },
  });
  assert.equal(discarded.task.status, 'DISCARDED');

  // Chặn cứng không cho approveGrant, dispatchLane hay remote approve trên ticket đã DISCARDED
  await expectError(request, '/api/grants/approve', 409, 'ERR_VOICE_TICKET_DISCARDED', {
    taskId: draftNoAccent.task.taskId,
    ownerApprovalOlId: 'OL-2026-11-26-A14',
    slots: [executor],
  });
  await expectError(request, '/api/lanes/dispatch', 409, 'ERR_VOICE_TICKET_DISCARDED', {
    taskId: draftNoAccent.task.taskId,
    laneId: 'lane-from-discarded-voice',
  });
  await expectError(request, '/api/remote/approve', 409, 'ERR_VOICE_TICKET_DISCARDED', {
    idempotencyKey: 'remote-discarded-voice',
    targetType: 'GRANT',
    targetId: draftNoAccent.task.taskId,
    ownerApprovalOlId: 'OL-2026-11-26-A14',
    decision: 'APPROVE',
  });
}));

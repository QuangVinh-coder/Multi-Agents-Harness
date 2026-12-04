/** Kiểm reducer và hợp đồng dữ liệu Desktop bằng Node, không dùng browser. */
import assert from 'node:assert/strict';
import fileSystem from 'node:fs';
import filePath from 'node:path';
import operatingSystem from 'node:os';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { resolveNativeTool } from '../src/core/model_policy.mjs';
import { readToolVersion } from '../src/core/startup_doctor.mjs';
import { probeAgyUsageLive } from '../src/core/usage_probes.mjs';
import { openHarnessDatabase } from '../src/models/harness_database.mjs';
import { createHarnessServer } from '../src/server.mjs';
import {
  isChatDeltaEvent, isChatHistorySnapshot, isChatMessageEvent, isChatRunEvent, readChatContextUsage,
} from '../frontend/src/contracts/chat_events.ts';
import { isWorkspaceState, isProjectSelection } from '../frontend/src/contracts/workspace_state.ts';
import { isAccountProfile, isAccountProfiles, isAntigravityWindowsSubsystemEnvironment, readAccountModels,
  readQuotaWindow } from '../frontend/src/contracts/account_usage.ts';
import { createChatState, reduceChat } from '../frontend/src/chat/chat_reducer.ts';
import {
  desktopPreferenceKey, readDesktopPreferences, readProjectRouting, roleRoutingKey, writeDesktopPreferences, writeProjectRouting,
} from '../frontend/src/services/desktop_preferences.ts';

const timestamp = '2026-12-02T07:00:00.000Z';
const taskId = 'task-one';
const runId = 'run-one';
const messageId = 'assistant-one';

/** Dựng delta giống dữ liệu SSE với offset tính theo UTF-16. */
function delta(sequence, offset, deltaText, overrides = {}) {
  return { type: 'delta', event: { taskId, sessionId: taskId, runId, messageId, sequence, offset, deltaText, timestampUtc: timestamp, ...overrides } };
}

/** Dựng tin ASSISTANT đúng hợp đồng chốt theo messageId. */
function finalMessage(text, requiresHistory = false) {
  return { type: 'message', event: { taskId, runId, messageId, sequenceNumber: 2, role: 'ASSISTANT',
    status: 'COMPLETED', text, requiresHistory } };
}

test('A16 giữ trạng thái thu gọn độc lập, vẫn nối Unicode và thay final đúng tin', () => {
  const spacesAndUnicode = '  Chào 👋\r\n';
  const addition = 'e\u0301  ';
  const otherMessage = 'assistant-other';
  const otherEvent = { ...finalMessage('Nội dung riêng').event, messageId: otherMessage, runId: 'run-other' };
  let state = reduceChat(createChatState(taskId), { type: 'message', event: otherEvent });
  state = reduceChat(state, delta(1, 0, spacesAndUnicode));
  state = reduceChat(state, { type: 'toggle', messageId });
  const reference = state.messages.get(otherMessage);
  const replay = reduceChat(state, delta(1, 0, 'Lặp'));
  assert.equal(replay, state);
  state = reduceChat(state, delta(2, spacesAndUnicode.length, addition));
  assert.equal(state.collapsedMessages.has(messageId), true);
  assert.equal(state.collapsedMessages.has(otherMessage), false);
  assert.equal(state.messages.get(otherMessage), reference);
  assert.equal(state.messages.get(messageId).text, spacesAndUnicode + addition);
  state = reduceChat(state, finalMessage(spacesAndUnicode + addition));
  assert.equal(state.messages.size, 2);
  assert.equal(state.collapsedMessages.has(messageId), true);
  state = reduceChat(state, { type: 'toggle', messageId });
  assert.equal(state.collapsedMessages.has(messageId), false);
  assert.deepEqual(Buffer.from(state.messages.get(messageId).text), Buffer.from(spacesAndUnicode + addition));
});

test('Reducer yêu cầu snapshot khi nhảy sequence, lệch offset hoặc final được rút gọn', () => {
  const state = reduceChat(createChatState(taskId), delta(1, 0, '👋'));
  assert.equal(reduceChat(state, delta(3, 2, 'x')).requiresResync, true);
  assert.equal(reduceChat(state, delta(2, 1, 'x')).requiresResync, true);
  assert.equal(reduceChat(state, delta(2, 2, 'x', { runId: 'run-other' })).requiresResync, true);
  assert.equal(reduceChat(state, finalMessage('', true)).requiresResync, true);
  assert.equal(reduceChat(state, delta(2, 2, 'x', { taskId: 'other-task', sessionId: 'other-task' })), state);
});

test('F-02 xác nhận HTTP và SSE hợp nhất cấu hình theo cả hai thứ tự, giữ trạng thái SSE mới nhất', () => {
  const contextUsage = { usedTokens: 12000, maximumTokens: 128000, source: 'runtime' };
  const selection = { model: 'gpt-6.2-sol', effort: 'high', provider: 'codex' };
  const acknowledgement = { type: 'acknowledge-run', event: { taskId, runId, status: 'PENDING', ...selection } };
  const running = { type: 'run', event: { taskId, runId, status: 'RUNNING', contextUsage } };
  const completed = { type: 'run', event: { taskId, runId, status: 'COMPLETED' } };

  for (const actions of [[acknowledgement, running], [running, acknowledgement]]) {
    const state = actions.reduce(reduceChat, createChatState(taskId));
    assert.deepEqual(state.runs.get(runId), { taskId, runId, status: 'RUNNING', ...selection, contextUsage });
  }
  const finalState = [running, completed, acknowledgement].reduce(reduceChat, createChatState(taskId));
  assert.deepEqual(finalState.runs.get(runId), { taskId, runId, status: 'COMPLETED', ...selection, contextUsage });

  const activeSelection = { ...selection, model: 'gpt-6.2-astra' };
  const actualRun = { ...running, event: { ...running.event, ...activeSelection } };
  const delayedAcknowledgement = [actualRun, acknowledgement].reduce(reduceChat, createChatState(taskId));
  assert.equal(delayedAcknowledgement.runs.get(runId).model, activeSelection.model);
});

test('F-06 số liệu token và nguồn hợp lệ đi qua SSE và history, dữ liệu lỗi vẫn giữ sự kiện run', () => {
  const contextUsage = { usedTokens: 12000, maximumTokens: 128000, source: 'runtime' };
  const run = { taskId, runId, status: 'RUNNING' };
  const historyRun = { ...run, requestId: 'desktop-request', bodyDigest: 'digest', profileReference: 'account-one',
    createdAt: timestamp, updatedAt: timestamp, startedAt: timestamp, finishedAt: null };
  const snapshot = { projectId: 'project-one', taskId, messages: [], revision: 1,
    snapshotWatermark: '00a00000-0000-0000-0000-000000000000:3', hasUncertainRewindIntent: false, activeRewindIntentStatus: null };
  assert.deepEqual(readChatContextUsage({ ...contextUsage, usedTokens: 0 }), { ...contextUsage, usedTokens: 0 });
  for (const value of [contextUsage, undefined, null, { remainingPct: 50 }, { ...contextUsage, usedTokens: '12000' },
    { ...contextUsage, usedTokens: -1 }, { ...contextUsage, maximumTokens: 0 }, { ...contextUsage, maximumTokens: 1.5 },
    { ...contextUsage, maximumTokens: Number.MAX_SAFE_INTEGER + 1 }, { ...contextUsage, source: '   ' }]) {
    const expected = value === contextUsage ? contextUsage : undefined;
    const event = { ...run, contextUsage: value };
    assert.equal(isChatRunEvent(event), true);
    assert.deepEqual(reduceChat(createChatState(taskId), { type: 'run', event }).runs.get(runId).contextUsage, expected);
    const history = { ...snapshot, runs: [{ ...historyRun, contextUsage: value }] };
    assert.equal(isChatHistorySnapshot(history), true);
    assert.deepEqual(reduceChat(createChatState(taskId), { type: 'snapshot', snapshot: history }).runs.get(runId).contextUsage, expected);
  }
});

test('Các validator chat kiểm cursor, ordinal, offset và thông báo yêu cầu history', () => {
  const validDelta = delta(1, 0, '🌱').event;
  assert.equal(isChatDeltaEvent(validDelta), true);
  assert.equal(isChatDeltaEvent({ ...validDelta, sequence: Number.MAX_SAFE_INTEGER + 1 }), false);
  assert.equal(isChatDeltaEvent({ ...validDelta, timestampUtc: 'không phải thời gian' }), false);
  assert.equal(isChatDeltaEvent({ ...validDelta, sessionId: 'phiên khác' }), false);
  assert.equal(isChatMessageEvent(finalMessage('', true).event), true);
  assert.equal(isChatMessageEvent(finalMessage('không được giữ text', true).event), false);
  const message = { taskId, runId, messageId, sequenceNumber: 2, role: 'ASSISTANT', text: '🌱',
    createdAt: timestamp, source: 'CLI', attachments: [], lastDeltaSequence: 1, nextOffset: 2 };
  const snapshot = { projectId: 'project-one', taskId, messages: [message], runs: [], revision: 4,
    snapshotWatermark: '00a00000-0000-0000-0000-000000000000:3', hasUncertainRewindIntent: false, activeRewindIntentStatus: null };
  assert.equal(isChatHistorySnapshot(snapshot), true);
  assert.equal(isChatHistorySnapshot({ ...snapshot, messages: [{ ...message, nextOffset: 1 }] }), false);
  assert.equal(isChatHistorySnapshot({ ...snapshot, snapshotWatermark: 'bad' }), false);
});

test('Workspace và bể tài khoản phân biệt trạng thái rỗng, giá trị 0 và dữ liệu hỏng', () => {
  assert.equal(isWorkspaceState({ tasks: [], lanes: [], activeProject: null }), true);
  assert.equal(isWorkspaceState({ tasks: [{ taskId: 42, title: 'Sai' }] }), false);
  assert.equal(isProjectSelection({ projectId: 'project-one', taskId: null }), true);
  assert.equal(isProjectSelection({ projectId: '', taskId }), false);
  const remainingPercentageField = 'remainingPct';
  const quota = { [remainingPercentageField]: 0, resetAtUtc: timestamp };
  const profile = { profileId: 'account-one', provider: 'codex', status: 'ACTIVE', windows: { '5h': quota, '7d': null } };
  assert.equal(isAccountProfiles({ profiles: [profile] }), true);
  assert.equal(isAccountProfiles({ profiles: [profile, profile] }), false);
  assert.deepEqual(readQuotaWindow(quota), { remainingPercentage: 0, resetAtUtc: timestamp });
  assert.equal(readQuotaWindow(null), null);
  assert.equal(readQuotaWindow({ ...quota, [remainingPercentageField]: 101 }), null);
  assert.deepEqual(readAccountModels({ capabilities: { models: [null, { id: 'blocked', provider: 'claude' }] } }), []);
});

test('Antigravity nhận metadata Owner có thể xóa và từ chối giá trị ngoài hợp đồng', () => {
  const profile = { profileId: 'fixture-account', provider: 'antigravity', accountEmail: null, planTier: null,
    planBadge: 'UNKNOWN', nickname: null, distributionName: null };
  const environment = { distributionName: 'Fixture-Alpha', runtimeState: 'Stopped', wslVersion: 2, isWsl2: true,
    bindingId: null, status: 'unbound', label: null, verificationState: 'UNVERIFIED', accountEmail: null,
    nickname: 'Tài khoản thử', hasAntigravityCli: true, inspectedAtUtc: '2026-12-04T07:00:00.000Z',
    slotNumber: 1, inspectReason: 'NOT_SIGNED_IN', planBadge: 'UNKNOWN' };
  assert.equal(isAccountProfile(profile), true);
  assert.equal(Object.hasOwn(profile, 'accountEmail'), true);
  assert.equal(isAccountProfile({ ...profile, planBadge: 'VIP' }), false);
  assert.equal(isAccountProfile({ ...profile, nickname: 'fixture@example.test' }), false);
  assert.equal(isAntigravityWindowsSubsystemEnvironment(environment), true);
  assert.equal(isAntigravityWindowsSubsystemEnvironment({ ...environment, inspectedAtUtc: null, hasAntigravityCli: null }), true);
  assert.equal(isAntigravityWindowsSubsystemEnvironment({ ...environment, hasAntigravityCli: 'true' }), false);
  assert.equal(isAntigravityWindowsSubsystemEnvironment({ ...environment, inspectedAtUtc: '2026-12-04' }), false);
  assert.equal(isAntigravityWindowsSubsystemEnvironment({ ...environment, planBadge: 'VIP' }), false);
  assert.equal(isAntigravityWindowsSubsystemEnvironment({ ...environment, slotNumber: 0 }), false);
  assert.equal(isAntigravityWindowsSubsystemEnvironment({ ...environment, inspectReason: 'OTHER' }), false);
});

test('Lưu layout có phiên bản, cho phép khóa storage và clamp cả hai cột theo viewport', () => {
  const entries = new Map();
  const storage = { getItem: (key) => entries.get(key) ?? null, setItem: (key, value) => entries.set(key, value) };
  const initial = readDesktopPreferences(storage, 1440);
  writeDesktopPreferences(storage, { ...initial, theme: 'light', sidebarWidth: 850, controlWidth: 620,
    sidebarCollapsed: true, fullscreen: 'control' });
  const wide = readDesktopPreferences(storage, 1440);
  assert.deepEqual([wide.theme, wide.sidebarWidth, wide.controlWidth, wide.sidebarCollapsed, wide.fullscreen],
    ['light', 400, 488, true, 'control']);
  const narrow = readDesktopPreferences(storage, 760);
  assert.ok(narrow.sidebarWidth + narrow.controlWidth <= 424);
  assert.ok(narrow.sidebarWidth >= 180 && narrow.controlWidth >= 238);
  entries.set(desktopPreferenceKey, '{');
  assert.deepEqual(readDesktopPreferences(storage, 1440), initial);
  entries.set(desktopPreferenceKey, JSON.stringify({ ...initial, version: 2 }));
  assert.deepEqual(readDesktopPreferences(storage, 1440), initial);
  assert.deepEqual(readDesktopPreferences({ getItem() { throw new Error('Không được truy cập'); } }, 1440), initial);
});

test('Windows tìm codex.exe trong gói npm và từ chối chạy shim', { skip: process.platform !== 'win32' }, () => {
  const fixtureDirectory = fileSystem.mkdtempSync(filePath.join(operatingSystem.tmpdir(), 'harness-codex-vendor-'));
  const originalPath = process.env.PATH;
  const originalRoamingDirectory = process.env.APPDATA;
  try {
    const roamingDirectory = filePath.join(fixtureDirectory, 'roaming');
    const commandShim = filePath.join(fixtureDirectory, 'codex.cmd');
    const powershellShim = filePath.join(fixtureDirectory, 'codex.ps1');
    const nativePath = filePath.join(fixtureDirectory, 'node_modules', '@openai', 'codex', 'node_modules', '@openai',
      'codex-win32-x64', 'vendor', 'x86_64-pc-windows-msvc', 'bin', 'codex.exe');
    process.env.PATH = fixtureDirectory;
    process.env.APPDATA = roamingDirectory;
    fileSystem.writeFileSync(commandShim, 'shim');
    fileSystem.writeFileSync(powershellShim, 'shim');
    assert.equal(resolveNativeTool('codex'), null);
    fileSystem.mkdirSync(filePath.dirname(nativePath), { recursive: true });
    fileSystem.copyFileSync(process.execPath, nativePath);
    assert.equal(resolveNativeTool('codex'), fileSystem.realpathSync.native(nativePath));
    assert.equal(resolveNativeTool('codex', commandShim), null);
    assert.equal(resolveNativeTool('codex', powershellShim), null);
    const roamingNativePath = filePath.join(roamingDirectory, 'npm', filePath.relative(fixtureDirectory, nativePath));
    fileSystem.mkdirSync(filePath.dirname(roamingNativePath), { recursive: true });
    fileSystem.renameSync(nativePath, roamingNativePath);
    assert.equal(resolveNativeTool('codex'), fileSystem.realpathSync.native(roamingNativePath));
  } finally {
    if (originalPath === undefined) delete process.env.PATH; else process.env.PATH = originalPath;
    if (originalRoamingDirectory === undefined) delete process.env.APPDATA; else process.env.APPDATA = originalRoamingDirectory;
    fileSystem.rmSync(fixtureDirectory, { recursive: true, force: true });
  }
});

test('R4-04 Startup Doctor chỉ nhận phiên bản hợp lệ của Git for Windows, Node, Plastic và Codex', () => {
  assert.equal(readToolVersion('git version 2.47.1.windows.2\r\n'), '2.47.1.windows.2');
  assert.equal(readToolVersion('git version 2.53.0.windows.2', 'git'), '2.53.0.windows.2');
  assert.equal(readToolVersion('v24.14.0'), '24.14.0');
  assert.equal(readToolVersion('1.5.22'), '1.5.22');
  assert.equal(readToolVersion('11.0.16.9692'), '11.0.16.9692');
  assert.equal(readToolVersion('codex-cli 0.170.0', 'codex'), '0.170.0');
  assert.equal(readToolVersion('codex-cli 0.170.0-alpha.1'), '0.170.0-alpha.1');
  assert.equal(readToolVersion('git version unknown'), null);
  assert.equal(readToolVersion('git version 2.53.0.windows..', 'git'), null);
  assert.equal(readToolVersion('git version 2.53.0.windows..'), null);
  assert.equal(readToolVersion('warning 2.53.0.garbage', 'git'), null);
  assert.equal(readToolVersion('warning 2.53.0.garbage'), null);
});

test('R4-01 liên kết Antigravity native sau khi xác minh phiên đăng nhập Windows', async () => {
  const fixtureDirectory = fileSystem.mkdtempSync(filePath.join(operatingSystem.tmpdir(), 'harness-antigravity-native-'));
  try {
    // Mỗi cấu hình dùng SQLite riêng, và không gọi CLI để kiểm giá trị capability.
    for (const available of [false, true]) {
      const dataDirectory = filePath.join(fixtureDirectory, available ? 'available' : 'missing');
      const localAccountDirectory = filePath.join(dataDirectory, 'antigravity-local');
      fileSystem.mkdirSync(localAccountDirectory, { recursive: true });
      const fixturePasscode = 'fixture-antigravity-desktop-contract';
      const probeTime = Date.parse(timestamp);
      let authenticated = false;
      let verificationCount = 0;
      const application = createHarnessServer({
        repoRoot: fixtureDirectory, dataDir: dataDirectory, expectedPassword: fixturePasscode,
        m32: {
          policyPath: fileURLToPath(new URL('../../../.agents/config/model-policy.json', import.meta.url)),
          executables: { agy: available ? process.execPath : null },
          defaultAgyAuthDir: localAccountDirectory,
          now: () => probeTime,
          /** Cấp định danh chủ lease cố định để fixture chạy mà không dò cây tiến trình Windows. */
          inspectProcess: () => ({ status: 'ALIVE', startTimeMs: 1230 }),
          /** Bỏ dò tài khoản ngoài fixture khi đọc trang quản lý. */
          discoverAccountsProbe: async () => ({}),
          async antigravityNativeVerifier(verificationInput) {
            verificationCount += 1;
            assert.deepEqual(verificationInput, {
              executable: fileSystem.realpathSync.native(process.execPath),
              authDirectory: fileSystem.realpathSync.native(localAccountDirectory),
            });
            return { authenticated };
          },
        },
      });
      try {
        const login = application.engine.login({ username: 'owner', password: fixturePasscode });
        assert.equal(login.ok, true);
        const listed = await application.engine.orchestrationRequest('profiles', login.token, {});
        assert.equal(listed.antigravityNativeAvailable, available);
        if (available && process.platform === 'win32') {
          const registration = { profileId: 'antigravity-windows-local', provider: 'antigravity', workspaceType: 'PERSONAL' };
          const signInRequired = { ok: false, status: 409, error: 'ERROR_ANTIGRAVITY_NATIVE_SIGN_IN_REQUIRED' };
          const empty = await application.engine.orchestrationRequest('registerProfile', login.token, registration);
          assert.deepEqual(empty, signInRequired);
          assert.equal(verificationCount, 0);
          const afterEmpty = await application.engine.orchestrationRequest('profiles', login.token, {});
          assert.deepEqual(afterEmpty.profiles, listed.profiles);

          fileSystem.writeFileSync(filePath.join(localAccountDirectory, 'antigravity_state.pbtxt'), 'fixture');
          const expired = await application.engine.orchestrationRequest('registerProfile', login.token, registration);
          assert.deepEqual(expired, signInRequired);
          assert.equal(verificationCount, 1);
          const afterExpired = await application.engine.orchestrationRequest('profiles', login.token, {});
          assert.deepEqual(afterExpired.profiles, listed.profiles);

          authenticated = true;
          // Cấp số liệu đầu tiên qua bộ phân tích của agy và để runtime tự lưu snapshot vào SQLite.
          const initialUsage = await probeAgyUsageLive({
            authDir: localAccountDirectory, now: () => probeTime, workspaceType: 'PERSONAL',
            policy: { routingPolicy: { usageProbeMinCacheSeconds: 60 } },
            antigravityUsageTransport: {
              cacheScope: 'native',
              /** Mô phỏng JSON từ agy, với cả hai mốc reset sau thời điểm probe. */
              async collect() {
                const buckets = [
                  { id: 'gemini-5h', remaining_fraction: 0.83, reset_time: '2026-12-02T12:00:00Z' },
                  { id: 'gemini-weekly', remaining_fraction: 0.21, reset_time: '2026-12-09T07:00:00Z' },
                ];
                return { value: Buffer.from(JSON.stringify({ command: { data: { groups: [{ buckets }] } } })) };
              },
            },
          });
          assert.equal(initialUsage.probeStatus, 'LIVE');
          const added = await application.engine.orchestrationRequest('registerProfile', login.token, registration);
          assert.equal(added.status, 201);
          assert.equal(added.profile.transportMode, 'windows_native');
          assert.equal(added.profile.authState, 'AUTHENTICATED');
          assert.equal(verificationCount, 2);
          // Đọc sidebar trước trang quản lý để bảo đảm nó không còn phụ thuộc vào lần dò của trang khác.
          const sidebar = await application.engine.orchestrationRequest('profiles', login.token, {});
          const management = await application.engine.discoverLocalCliAccounts(login.token);
          assert.equal(sidebar.profiles[0].quotaState, 'OK', 'Quota sidebar ở lượt đọc đầu tiên');
          assert.deepEqual(sidebar.profiles[0].windows, initialUsage.windows);
          assert.equal(management.registeredProfiles[0].quotaState, 'OK', 'Quota ACC-09 ở lượt đọc đầu tiên');
          assert.deepEqual(management.registeredProfiles[0].usageSnapshot.windows, initialUsage.windows);

          // Mô phỏng hồ sơ từ bản cũ chưa từng lưu quota để kiểm lần probe đầu ngay trong trang quản lý.
          const fixtureDatabase = openHarnessDatabase({ dataDir: dataDirectory });
          try {
            const removed = fixtureDatabase.db.prepare('DELETE FROM usage_probe_snapshots WHERE profile_id = ?')
              .run(registration.profileId);
            assert.equal(removed.changes, 1);
          } finally {
            fixtureDatabase.close();
          }
          const firstProbe = await application.engine.discoverLocalCliAccounts(login.token);
          assert.equal(firstProbe.registeredProfiles[0].quotaState, 'OK');
          assert.deepEqual(firstProbe.registeredProfiles[0].usageSnapshot.windows, initialUsage.windows);

          const repeated = await application.engine.orchestrationRequest('registerProfile', login.token, registration);
          assert.equal(repeated.status, 200);
          assert.equal(repeated.deduplicated, true);
          await assert.rejects(() => application.engine.orchestrationRequest('registerProfile', login.token,
            { ...registration, profileId: 'antigravity-second' }), { code: 'ERROR_ANTIGRAVITY_NATIVE_SINGLE_ACCOUNT_LIMIT' });
        }
      } finally {
        await application.close();
      }
    }
  } finally {
    fileSystem.rmSync(fixtureDirectory, { recursive: true, force: true, maxRetries: 3 });
  }
});

test('Phân vai lưu theo dự án và đọc lại các dự án còn hợp lệ khi storage có bản ghi hỏng', () => {
  const entries = new Map();
  const storage = { getItem: (key) => entries.get(key) ?? null, setItem: (key, value) => entries.set(key, value) };
  const custom = { preset: 'custom', routes: { ORCHESTRATOR: { provider: 'codex', model: 'gpt-6.2-sol', effort: 'high' } } };
  const otherPreset = { preset: 'all-codex', routes: {} };
  writeProjectRouting(storage, 'project-one', custom);
  writeProjectRouting(storage, 'project-two', otherPreset);
  assert.deepEqual(readProjectRouting(storage), new Map([['project-one', custom], ['project-two', otherPreset]]));
  entries.set(roleRoutingKey, JSON.stringify({ valid: custom, invalid: { preset: 'custom', routes: [] } }));
  assert.deepEqual(readProjectRouting(storage), new Map([['valid', custom]]));
  entries.set(roleRoutingKey, '{');
  assert.equal(readProjectRouting(storage).size, 0);
});

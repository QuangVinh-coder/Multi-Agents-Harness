/** Kiểm reducer và hợp đồng dữ liệu Desktop bằng Node, không dùng browser. */
import assert from 'node:assert/strict';
import fileSystem from 'node:fs';
import filePath from 'node:path';
import operatingSystem from 'node:os';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import { performance } from 'node:perf_hooks';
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

const REACT_SECTION_MARKER = '// --- Thành phần giao diện React ---';
let frontendHookRegistered = false;
let cachedTypeScriptCompiler;

/** Tải bộ biên dịch TypeScript khi có sẵn trong node_modules; trả null khi chạy môi trường sạch. */
async function resolveTypeScriptCompiler() {
  if (cachedTypeScriptCompiler !== undefined) return cachedTypeScriptCompiler;
  try {
    const loadedPackage = await import('typescript');
    cachedTypeScriptCompiler = loadedPackage.default ?? loadedPackage;
  } catch {
    cachedTypeScriptCompiler = null;
  }
  return cachedTypeScriptCompiler;
}

/** Tải các hàm thuần từ tệp giao diện .tsx để kiểm định trực tiếp bằng Node cả khi có hoặc không có node_modules. */
async function loadFrontendModuleExports(relativeModulePath) {
  const moduleAddress = new URL(relativeModulePath, import.meta.url);
  const typeScriptCompiler = await resolveTypeScriptCompiler();
  if (typeScriptCompiler) {
    if (!frontendHookRegistered) {
      frontendHookRegistered = true;
      registerHooks({
        load(address, context, nextLoad) {
          if (address.startsWith('file:') && address.endsWith('.tsx')) {
            const absoluteFilePath = fileURLToPath(address);
            const sourceText = fileSystem.readFileSync(absoluteFilePath, 'utf8');
            const compiled = typeScriptCompiler.transpileModule(sourceText, {
              fileName: absoluteFilePath,
              compilerOptions: {
                jsx: typeScriptCompiler.JsxEmit.ReactJSX,
                module: typeScriptCompiler.ModuleKind.ESNext,
                target: typeScriptCompiler.ScriptTarget.ES2022,
              },
            });
            return { format: 'module', shortCircuit: true, source: compiled.outputText };
          }
          return nextLoad(address, context);
        },
      });
    }
    try {
      return await import(moduleAddress.href);
    } catch {
      // Khi thiếu gói react trong cây làm việc cô lập, chuyển sang bộ tách kiểu tích hợp sẵn của Node 24.
    }
  }
  const absoluteFilePath = fileURLToPath(moduleAddress);
  const fullSourceText = fileSystem.readFileSync(absoluteFilePath, 'utf8');
  const markerIndex = fullSourceText.indexOf(REACT_SECTION_MARKER);
  assert.ok(markerIndex > 0, `Tệp ${relativeModulePath} cần tách rõ phần hàm thuần và phần React.`);
  const pureSection = fullSourceText
    .slice(0, markerIndex)
    .replace(/^\s*import\s+[\s\S]*?from\s+['"][^'"]+['"];\s*$/gmu, '');
  const strippedJavaScript = stripTypeScriptTypes(pureSection, { mode: 'strip', sourceUrl: moduleAddress.href });
  const encodedSource = Buffer.from(strippedJavaScript, 'utf8').toString('base64');
  return import(`data:text/javascript;base64,${encodedSource}`);
}

/** Tính độ sâu lồng tối đa của danh sách trong cây khối AST Markdown. */
function measureMaximumListDepth(blocks, currentDepth = 0) {
  let deepest = currentDepth;
  for (const block of blocks) {
    if (block.type === 'list') {
      const nextDepth = currentDepth + 1;
      if (nextDepth > deepest) deepest = nextDepth;
      for (const item of block.items) {
        const nestedDepth = measureMaximumListDepth(item.nestedBlocks, nextDepth);
        if (nestedDepth > deepest) deepest = nestedDepth;
      }
    } else if (block.type === 'blockquote') {
      const nestedDepth = measureMaximumListDepth(block.blocks, currentDepth);
      if (nestedDepth > deepest) deepest = nestedDepth;
    }
  }
  return deepest;
}

/** Đếm chính xác tổng số nút AST thực tế trong cây khối và nút nội tuyến Markdown. */
function countMarkdownAstNodes(blocks) {
  let total = 0;
  /** Đếm đệ quy từng nút nội tuyến cùng toàn bộ con bên trong. */
  function countInlineList(nodes) {
    for (const node of nodes) {
      total += 1;
      if (node.type === 'strong' || node.type === 'emphasis' || node.type === 'strike') {
        countInlineList(node.children);
      }
    }
  }
  for (const block of blocks) {
    total += 1;
    if (block.type === 'heading' || block.type === 'paragraph') {
      countInlineList(block.children);
    } else if (block.type === 'blockquote') {
      total += countMarkdownAstNodes(block.blocks);
    } else if (block.type === 'list') {
      for (const item of block.items) {
        total += 1;
        countInlineList(item.children);
        total += countMarkdownAstNodes(item.nestedBlocks);
      }
    } else if (block.type === 'table') {
      for (const headerCell of block.headers) { total += 1; countInlineList(headerCell); }
      for (const row of block.rows) {
        for (const cell of row) { total += 1; countInlineList(cell); }
      }
    }
  }
  return total;
}

/** Trích toàn bộ nội dung văn bản hiển thị ra màn hình từ cây AST Markdown để kiểm tra không mất chữ. */
function extractMarkdownVisibleText(blocks) {
  const fragments = [];
  /** Gom lần lượt chuỗi hiển thị từ danh sách nút nội tuyến. */
  function visitInlineList(nodes) {
    for (const node of nodes) {
      if (node.type === 'text' || node.type === 'code' || node.type === 'status') fragments.push(node.value);
      else if (node.type === 'strong' || node.type === 'emphasis' || node.type === 'strike') visitInlineList(node.children);
      else if (node.type === 'file-link') fragments.push(node.fileLink.label);
      else if (node.type === 'external-link' || node.type === 'disabled-link') fragments.push(node.label);
    }
  }
  for (const block of blocks) {
    if (block.type === 'heading' || block.type === 'paragraph') visitInlineList(block.children);
    else if (block.type === 'code-block') fragments.push(block.code);
    else if (block.type === 'blockquote') fragments.push(extractMarkdownVisibleText(block.blocks));
    else if (block.type === 'list') {
      for (const item of block.items) {
        visitInlineList(item.children);
        if (item.nestedBlocks.length > 0) fragments.push(extractMarkdownVisibleText(item.nestedBlocks));
      }
    } else if (block.type === 'table') {
      for (const headerCell of block.headers) visitInlineList(headerCell);
      for (const row of block.rows) {
        for (const cell of row) visitInlineList(cell);
      }
    } else if (block.type === 'plain-overflow') fragments.push(block.text);
  }
  return fragments.join('');
}

/** Gom toàn bộ nút nội tuyến từ cây khối Markdown để kiểm định dễ đọc. */
function collectInlineNodes(blocks) {
  const collected = [];
  for (const block of blocks) {
    if (block.type === 'heading' || block.type === 'paragraph') {
      collected.push(...block.children);
    } else if (block.type === 'blockquote') {
      collected.push(...collectInlineNodes(block.blocks));
    } else if (block.type === 'list') {
      for (const item of block.items) {
        collected.push(...item.children, ...collectInlineNodes(item.nestedBlocks));
      }
    } else if (block.type === 'table') {
      for (const headerCell of block.headers) collected.push(...headerCell);
      for (const row of block.rows) {
        for (const cell of row) collected.push(...cell);
      }
    }
  }
  return collected;
}

test('D3/E-07 Markdown parser phân tích đầy đủ tiêu đề, bảng GFM, code block, link tệp, trạng thái và bảo toàn khoảng trắng thuần', async () => {
  const {
    MAX_MARKDOWN_DEPTH,
    MAX_MARKDOWN_NODES,
    classifyMarkdownLink,
    parseMarkdownDocument,
  } = await loadFrontendModuleExports('../frontend/src/chat/markdown_renderer.tsx');

  assert.equal(MAX_MARKDOWN_DEPTH, 6);
  assert.equal(MAX_MARKDOWN_NODES, 4000);

  // Bảo toàn nguyên vẹn khoảng trắng đầu/cuối và CRLF của văn bản thuần khi đang stream.
  const streamedPlainText = '  Phản hồi đầu 👋\r\nphần sau e\u0301  ';
  const plainDocument = parseMarkdownDocument(streamedPlainText);
  assert.equal(plainDocument.blocks.length, 1);
  assert.equal(plainDocument.blocks[0].type, 'paragraph');
  assert.deepEqual(plainDocument.blocks[0].children, [{ type: 'text', value: streamedPlainText }]);

  const markdownSample = [
    '# Tiêu đề cấp 1',
    '## Tiêu đề cấp 2',
    'Đoạn có **chữ đậm**, *chữ nghiêng*, ~~gạch ngang~~, `inlineCode`, `PASS`, HOLD_WRITE và [STATUS.md](file:///mnt/d/Multi-Agents-Harness/docs/STATUS.md#L7-L15).',
    '',
    '| Cột 1 | Cột 2 |',
    '| --- | --- |',
    '| `FAIL` | [App.cs](Assets/Scripts/App.cs:42) |',
    '',
    '> Trích dẫn quan trọng',
    '',
    '---',
    '',
    '```typescript',
    'const answer = 42;',
    '```',
    '',
    '```javascript',
    'const unclosed = true;',
  ].join('\n');

  const parsed = parseMarkdownDocument(markdownSample);
  assert.equal(parsed.truncatedBySafetyLimit, false);
  assert.equal(parsed.blocks[0].type, 'heading');
  assert.equal(parsed.blocks[0].level, 1);
  assert.equal(parsed.blocks[1].type, 'heading');
  assert.equal(parsed.blocks[1].level, 2);
  assert.equal(parsed.blocks[2].type, 'paragraph');
  assert.equal(parsed.blocks[3].type, 'table');
  assert.equal(parsed.blocks[3].headers.length, 2);
  assert.equal(parsed.blocks[3].rows.length, 1);
  assert.equal(parsed.blocks[4].type, 'blockquote');
  assert.equal(parsed.blocks[5].type, 'horizontal-rule');
  assert.equal(parsed.blocks[6].type, 'code-block');
  assert.equal(parsed.blocks[6].language, 'typescript');
  assert.equal(parsed.blocks[6].code, 'const answer = 42;');
  assert.equal(parsed.blocks[6].closed, true);
  assert.equal(parsed.blocks[7].type, 'code-block');
  assert.equal(parsed.blocks[7].language, 'javascript');
  assert.equal(parsed.blocks[7].code, 'const unclosed = true;');
  assert.equal(parsed.blocks[7].closed, false);

  const inlineNodes = collectInlineNodes(parsed.blocks);
  assert.ok(inlineNodes.some((node) => node.type === 'strong'));
  assert.ok(inlineNodes.some((node) => node.type === 'emphasis'));
  assert.ok(inlineNodes.some((node) => node.type === 'strike'));
  assert.ok(inlineNodes.some((node) => node.type === 'code' && node.value === 'PASS' && node.statusTone === 'pass'));
  assert.ok(inlineNodes.some((node) => node.type === 'code' && node.value === 'FAIL' && node.statusTone === 'fail'));
  assert.ok(inlineNodes.some((node) => node.type === 'status' && node.value === 'HOLD_WRITE' && node.tone === 'warn'));

  const unixFileLink = classifyMarkdownLink('file:///mnt/d/Multi-Agents-Harness/docs/STATUS.md#L7-L15', 'STATUS.md');
  assert.deepEqual(unixFileLink, {
    kind: 'file',
    fileLink: {
      label: 'STATUS.md',
      rawTarget: 'file:///mnt/d/Multi-Agents-Harness/docs/STATUS.md#L7-L15',
      filePath: '/mnt/d/Multi-Agents-Harness/docs/STATUS.md',
      startLine: 7,
      endLine: 15,
      extensionBadge: 'M↓',
    },
  });

  const windowsFileLink = classifyMarkdownLink('file:///D:/Multi-Agents-Harness/Tools/AgentHarness/src/server.mjs#L42', 'server.mjs');
  assert.equal(windowsFileLink.kind, 'file');
  assert.equal(windowsFileLink.fileLink.filePath, 'D:/Multi-Agents-Harness/Tools/AgentHarness/src/server.mjs');
  assert.equal(windowsFileLink.fileLink.startLine, 42);
  assert.equal(windowsFileLink.fileLink.extensionBadge, 'JS');

  const relativeMarkdownLink = classifyMarkdownLink('docs/STATUS.md#L10', 'STATUS.md');
  assert.equal(relativeMarkdownLink.kind, 'file');
  assert.equal(relativeMarkdownLink.fileLink.filePath, 'docs/STATUS.md');
  assert.equal(relativeMarkdownLink.fileLink.startLine, 10);
  assert.equal(relativeMarkdownLink.fileLink.extensionBadge, 'M↓');

  const cSharpColonLink = classifyMarkdownLink('Assets/Scripts/App.cs:42', 'App.cs');
  assert.equal(cSharpColonLink.kind, 'file');
  assert.equal(cSharpColonLink.fileLink.filePath, 'Assets/Scripts/App.cs');
  assert.equal(cSharpColonLink.fileLink.startLine, 42);
  assert.equal(cSharpColonLink.fileLink.extensionBadge, 'CS');

  // F-06: token trạng thái OK độc lập viết hoa phải dựng huy hiệu pass, không khớp chữ thường hay nằm giữa từ.
  const okStatusParsed = parseMarkdownDocument('Trạng thái: OK. Còn chữ ok, Ok, OKAY, BOOK và docs/OK giữ văn bản thường.');
  const okStatusInlines = collectInlineNodes(okStatusParsed.blocks);
  assert.deepEqual(
    okStatusInlines.filter((node) => node.type === 'status'),
    [{ type: 'status', value: 'OK', tone: 'pass' }],
  );
  const standaloneOkParsed = parseMarkdownDocument('OK');
  assert.deepEqual(collectInlineNodes(standaloneOkParsed.blocks), [{ type: 'status', value: 'OK', tone: 'pass' }]);

  const externalWebLink = classifyMarkdownLink('https://example.com/docs', 'Tài liệu');
  assert.deepEqual(externalWebLink, { kind: 'external', href: 'https://example.com/docs', label: 'Tài liệu' });
});

test('D3/E-07 Markdown parser chặn XSS, chặn tài nguyên ảnh ngoài, giới hạn 20 tầng lồng và bảng sát 512 KiB dưới 200ms', async () => {
  const {
    MAX_MARKDOWN_DEPTH,
    MAX_MARKDOWN_NODES,
    classifyMarkdownLink,
    parseMarkdownDocument,
  } = await loadFrontendModuleExports('../frontend/src/chat/markdown_renderer.tsx');

  for (const dangerousTarget of [
    'javascript:alert(1)',
    '  \u0000JavaScript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    '//evil.example/payload',
    'file://evil-host/share/secret.txt',
  ]) {
    assert.deepEqual(classifyMarkdownLink(dangerousTarget, 'Bấm thử'), { kind: 'disabled', label: 'Bấm thử' });
  }

  const xssInput = [
    '<script>alert(1)</script>',
    '<img onerror="alert(1)" />',
    '[Nguy hiểm](javascript:alert(1))',
    '![Theo dõi](https://evil.example/tracker.png)',
  ].join('\n');
  const xssParsed = parseMarkdownDocument(xssInput);
  const xssInlines = collectInlineNodes(xssParsed.blocks);
  assert.equal(xssInlines.some((node) => node.type === 'external-link'), false);
  assert.equal(xssInlines.some((node) => node.type === 'disabled-link' && node.label === 'Nguy hiểm'), true);
  assert.equal(xssInlines.some((node) => node.type === 'disabled-link' && node.label === 'Theo dõi'), true);
  assert.ok(xssInlines.some((node) => node.type === 'text' && node.value.includes('<script>alert(1)</script>')));
  assert.ok(xssInlines.some((node) => node.type === 'text' && node.value.includes('<img onerror="alert(1)" />')));

  // Danh sách lồng 20 tầng phải bị chặn tối đa MAX_MARKDOWN_DEPTH = 6 và hạ cấp an toàn về văn bản thuần.
  const deepNestedLines = Array.from({ length: 20 }, (_, levelIndex) => `${'  '.repeat(levelIndex)}- Mục tầng ${levelIndex + 1}`);
  const deepParsed = parseMarkdownDocument(deepNestedLines.join('\n'));
  const observedDepth = measureMaximumListDepth(deepParsed.blocks);
  assert.ok(observedDepth <= MAX_MARKDOWN_DEPTH, `Độ sâu ${observedDepth} vượt trần ${MAX_MARKDOWN_DEPTH}`);
  assert.ok(JSON.stringify(deepParsed.blocks).includes('Mục tầng 20'));

  // Bảng GFM lớn sát 512 KiB phải dừng tại MAX_MARKDOWN_NODES, đưa phần dư sang plain-overflow và hoàn tất dưới 200ms.
  const tableHeader = '| Cột A | Cột B | Cột C | Cột D |\n| --- | --- | --- | --- |\n';
  const singleRow = '| `PASS` | **giá trị kiểm thử hiệu năng bảng lớn** | `Tools/AgentHarness/src/server.mjs` | dữ liệu đệm an toàn |\n';
  const targetRowCount = Math.floor((500 * 1024 - tableHeader.length) / singleRow.length);
  const hugeTableMarkdown = tableHeader + singleRow.repeat(targetRowCount);
  assert.ok(Buffer.byteLength(hugeTableMarkdown, 'utf8') > 450 * 1024);

  const startedAt = performance.now();
  const hugeParsed = parseMarkdownDocument(hugeTableMarkdown);
  const elapsedMilliseconds = performance.now() - startedAt;
  assert.equal(hugeParsed.truncatedBySafetyLimit, true);
  assert.ok(hugeParsed.nodeCount <= MAX_MARKDOWN_NODES);
  assert.equal(countMarkdownAstNodes(hugeParsed.blocks), hugeParsed.nodeCount);
  assert.equal(hugeParsed.blocks.at(-1)?.type, 'plain-overflow');
  assert.ok(elapsedMilliseconds < 200, `Thời gian phân tích bảng 500 KiB là ${elapsedMilliseconds.toFixed(1)}ms (vượt 200ms)`);

  // F-01: khi chạm trần 4000 nút ngay ranh giới inline code / link / định dạng, tổng AST không vượt trần và không mất LAST/END.
  for (const boundaryInput of [
    `${'`a` '.repeat(1999)}\`LAST\` END`,
    `${'`a`'.repeat(3999)}\`LAST\` END`,
    `${'`a` '.repeat(1999)}[LAST](docs/STATUS.md) END`,
    `${'`a` '.repeat(1999)}**LAST** END`,
    `${'`a`'.repeat(3998)}\`LAST\`\n\nEND`,
  ]) {
    const boundaryParsed = parseMarkdownDocument(boundaryInput);
    const actualAstNodes = countMarkdownAstNodes(boundaryParsed.blocks);
    const visibleText = extractMarkdownVisibleText(boundaryParsed.blocks);
    assert.equal(boundaryParsed.truncatedBySafetyLimit, true);
    assert.ok(boundaryParsed.nodeCount <= MAX_MARKDOWN_NODES, `nodeCount=${boundaryParsed.nodeCount} vượt ${MAX_MARKDOWN_NODES}`);
    assert.equal(actualAstNodes, boundaryParsed.nodeCount);
    assert.ok(actualAstNodes <= MAX_MARKDOWN_NODES, `actualAstNodes=${actualAstNodes} vượt ${MAX_MARKDOWN_NODES}`);
    assert.ok(visibleText.includes('LAST'), 'Không được mất token LAST ngay ranh giới trần AST');
    assert.ok(visibleText.includes('END'), 'Không được mất nội dung END phía sau ranh giới trần AST');
  }

  // F-02: delimiter chưa đóng hoặc lặp dày đặc không được trượt sang chi phí bậc hai và vẫn bảo toàn nguyên văn nội dung.
  const adversarialDelimiters = [
    { label: 'double-star', input: `${'**a '.repeat(5000)}TAIL_MARKER`, expectExactPreservation: false },
    { label: 'backtick', input: `${'`a '.repeat(5000)}TAIL_MARKER`, expectExactPreservation: false },
    { label: 'open-bracket', input: `${'['.repeat(5000)}TAIL_MARKER`, expectExactPreservation: true },
    { label: 'single-star-unclosed', input: `${'*a '.repeat(5000)}TAIL_MARKER`, expectExactPreservation: true },
    { label: 'open-parenthesis', input: `${'[a]('.repeat(5000)}TAIL_MARKER`, expectExactPreservation: true },
    { label: 'nested-brackets-no-target', input: `${'['.repeat(5000)}${']'.repeat(4999)} TAIL_MARKER`, expectExactPreservation: true },
  ];
  for (const sample of adversarialDelimiters) {
    const scanStartedAt = performance.now();
    const parsedSample = parseMarkdownDocument(sample.input);
    const scanElapsedMilliseconds = performance.now() - scanStartedAt;
    const actualAstNodes = countMarkdownAstNodes(parsedSample.blocks);
    const visibleText = extractMarkdownVisibleText(parsedSample.blocks);
    assert.ok(
      scanElapsedMilliseconds < 100,
      `Mẫu ${sample.label} mất ${scanElapsedMilliseconds.toFixed(1)}ms (vượt ngưỡng 100ms)`,
    );
    assert.equal(actualAstNodes, parsedSample.nodeCount);
    assert.ok(actualAstNodes <= MAX_MARKDOWN_NODES);
    assert.ok(visibleText.includes('TAIL_MARKER'), `Mẫu ${sample.label} làm mất phần đuôi nội dung`);
    if (sample.expectExactPreservation) {
      assert.equal(visibleText, sample.input, `Mẫu ${sample.label} phải bảo toàn nguyên văn nội dung`);
    }
  }
});

test('D4/E-11 CollapsibleMessage và OrchestratorResponse áp đúng ngưỡng 6 dòng, 420 ký tự và không hiện nút thừa cho tin ngắn', async () => {
  const {
    COLLAPSIBLE_CHARACTER_THRESHOLD,
    COLLAPSIBLE_LINE_THRESHOLD,
    buildCollapsedPreview,
    countMessageLines,
    shouldMessageCollapse,
  } = await loadFrontendModuleExports('../frontend/src/chat/collapsible_message.tsx');

  assert.equal(COLLAPSIBLE_LINE_THRESHOLD, 6);
  assert.equal(COLLAPSIBLE_CHARACTER_THRESHOLD, 420);

  // F-04: đếm dòng theo đúng công thức text.split(/\r?\n/).length, giữ dòng trống cuối khi chuỗi kết thúc bằng xuống dòng.
  const fiveLineMessage = 'a\nb\nc\nd\ne';
  const fiveLinesWithTrailingNewline = 'a\nb\nc\nd\ne\n';
  const fiveLinesWithTrailingCarriageReturn = 'a\nb\nc\nd\ne\r\n';
  const sixLineMessage = 'a\nb\nc\nd\ne\nf';
  assert.equal(countMessageLines(''), 0);
  assert.equal(countMessageLines(fiveLineMessage), 5);
  assert.equal(countMessageLines(fiveLinesWithTrailingNewline), 6);
  assert.equal(countMessageLines(fiveLinesWithTrailingCarriageReturn), 6);
  assert.equal(countMessageLines(sixLineMessage), 6);
  assert.equal(shouldMessageCollapse(fiveLineMessage), false);
  assert.equal(shouldMessageCollapse(fiveLinesWithTrailingNewline), true);
  assert.equal(shouldMessageCollapse(fiveLinesWithTrailingCarriageReturn), true);
  assert.equal(shouldMessageCollapse(sixLineMessage), true);
  assert.equal(shouldMessageCollapse('a'.repeat(419)), false);
  assert.equal(shouldMessageCollapse('a'.repeat(420)), true);

  const preview = buildCollapsedPreview('\n  Dòng đầu tiên  \n\n  Dòng thứ hai\nDòng thứ ba\nDòng thứ tư', 3);
  assert.equal(preview, 'Dòng đầu tiên\nDòng thứ hai\nDòng thứ ba…');
  const longPreview = buildCollapsedPreview('x'.repeat(300), 3);
  assert.equal(longPreview.length, 241);
  assert.equal(longPreview.endsWith('…'), true);

  // F-03: render trực tiếp OrchestratorResponse để xác nhận phản hồi ngắn có 0 nút thu gọn và phản hồi dài có đủ 2 nút.
  const reactModule = await import('react').catch(() => null);
  const reactDomServer = await import('react-dom/server').catch(() => null);
  if (reactModule && reactDomServer) {
    const { OrchestratorResponse } = await loadFrontendModuleExports('../frontend/src/chat/orchestrator_response.tsx');
    const createElement = reactModule.createElement;
    const renderMarkup = (messageIdentifier, text, collapsed = false) => reactDomServer.renderToStaticMarkup(
      createElement(OrchestratorResponse, {
        messageId: messageIdentifier,
        text,
        collapsed,
        onToggle: () => {},
      }),
    );

    const shortFiveLinesMarkup = renderMarkup('short-5', fiveLineMessage, false);
    assert.equal(shortFiveLinesMarkup.includes('toggle-orchestrator-response-short-5'), false);
    assert.equal(shortFiveLinesMarkup.includes('toggle-orchestrator-response-bottom-short-5'), false);
    assert.equal(shortFiveLinesMarkup.includes('data-testid="stream-response"'), true);

    const short419Markup = renderMarkup('short-419', 'a'.repeat(419), false);
    assert.equal(short419Markup.includes('toggle-orchestrator-response-short-419'), false);
    assert.equal(short419Markup.includes('toggle-orchestrator-response-bottom-short-419'), false);

    // Nếu tin ngắn từng ở trạng thái thu gọn cũ, vẫn phải hiện nút Mở rộng để người dùng không bị kẹt.
    const legacyCollapsedShortMarkup = renderMarkup('legacy-short', fiveLineMessage, true);
    assert.equal(legacyCollapsedShortMarkup.includes('toggle-orchestrator-response-legacy-short'), true);
    assert.equal(legacyCollapsedShortMarkup.includes('collapsed-preview-legacy-short'), true);

    const longSixLinesMarkup = renderMarkup('long-6', sixLineMessage, false);
    assert.equal(longSixLinesMarkup.includes('toggle-orchestrator-response-long-6'), true);
    assert.equal(longSixLinesMarkup.includes('toggle-orchestrator-response-bottom-long-6'), true);

    const trailingNewlineSixLinesMarkup = renderMarkup('trailing-nl', fiveLinesWithTrailingNewline, false);
    assert.equal(trailingNewlineSixLinesMarkup.includes('toggle-orchestrator-response-trailing-nl'), true);
    assert.equal(trailingNewlineSixLinesMarkup.includes('toggle-orchestrator-response-bottom-trailing-nl'), true);

    const long420Markup = renderMarkup('long-420', 'a'.repeat(420), false);
    assert.equal(long420Markup.includes('toggle-orchestrator-response-long-420'), true);
    assert.equal(long420Markup.includes('toggle-orchestrator-response-bottom-long-420'), true);
  }
});

test('D5/E-10 FileViewerPage đọc query không lấy token trên URL, xác thực chặt postMessage và giữ đủ vòng đời TTL 15 giây', async () => {
  const {
    VIEWER_HANDSHAKE_TIME_TO_LIVE_MILLISECONDS,
    parseViewerQuery,
    startViewerAuthorizationHandshake,
    validateViewerAuthorizationGrantMessage,
  } = await loadFrontendModuleExports('../frontend/src/viewer/file_viewer_page.tsx');

  assert.equal(VIEWER_HANDSHAKE_TIME_TO_LIVE_MILLISECONDS, 15_000);

  const parsedSingleLine = parseViewerQuery('?projectId=project-alpha&path=docs%2FSTATUS.md&line=L10&token=leaked-token');
  assert.deepEqual(parsedSingleLine, {
    projectId: 'project-alpha',
    path: 'docs/STATUS.md',
    startLine: 10,
    endLine: null,
  });
  assert.equal(Object.hasOwn(parsedSingleLine, 'token'), false);

  const parsedLineRange = parseViewerQuery('?projectId=project-alpha&path=Tools/AgentHarness/src/server.mjs&line=L10-L25');
  assert.deepEqual(parsedLineRange, {
    projectId: 'project-alpha',
    path: 'Tools/AgentHarness/src/server.mjs',
    startLine: 10,
    endLine: 25,
  });

  const parsedNumericRange = parseViewerQuery('?projectId=project-alpha&path=a.ts&line=25-10');
  assert.deepEqual(parsedNumericRange, {
    projectId: 'project-alpha',
    path: 'a.ts',
    startLine: 10,
    endLine: 25,
  });

  const parsedInvalidLine = parseViewerQuery('?projectId=project-alpha&path=a.ts&line=invalid');
  assert.deepEqual(parsedInvalidLine, {
    projectId: 'project-alpha',
    path: 'a.ts',
    startLine: null,
    endLine: null,
  });

  const validGrantOptions = {
    eventOrigin: 'http://127.0.0.1:4173',
    expectedOrigin: 'http://127.0.0.1:4173',
    sourceMatchesOpener: true,
    payload: { type: 'harness-viewer-auth-grant', nonce: 'nonce-hex-001', token: 'bearer-session-token' },
    expectedNonce: 'nonce-hex-001',
    nowMilliseconds: 10_000,
    expiresAtMilliseconds: 25_000,
  };
  assert.equal(validateViewerAuthorizationGrantMessage(validGrantOptions), 'bearer-session-token');
  assert.equal(validateViewerAuthorizationGrantMessage({ ...validGrantOptions, eventOrigin: 'https://evil.example' }), null);
  assert.equal(validateViewerAuthorizationGrantMessage({ ...validGrantOptions, sourceMatchesOpener: false }), null);
  assert.equal(validateViewerAuthorizationGrantMessage({
    ...validGrantOptions,
    payload: { type: 'harness-viewer-auth-grant', nonce: 'wrong-nonce', token: 'bearer-session-token' },
  }), null);
  assert.equal(validateViewerAuthorizationGrantMessage({
    ...validGrantOptions,
    nowMilliseconds: 25_001,
  }), null);
  assert.equal(validateViewerAuthorizationGrantMessage({
    ...validGrantOptions,
    payload: { type: 'other-event', nonce: 'nonce-hex-001', token: 'bearer-session-token' },
  }), null);
  assert.equal(validateViewerAuthorizationGrantMessage({
    ...validGrantOptions,
    payload: { type: 'harness-viewer-auth-grant', nonce: 'nonce-hex-001', token: '   ' },
  }), null);

  /** Tạo môi trường đồng hồ và listener giả lập tất định để kiểm vòng đời bắt tay /viewer theo F-05. */
  function createFakeHandshakeEnvironment(hasOpener = true) {
    let clockMilliseconds = 1_000;
    let nextTimerIdentifier = 1;
    const activeListeners = new Set();
    const scheduledTimers = new Map();
    const postedRequests = [];
    const grantedTokens = [];
    const fallbackNotices = [];
    const opener = hasOpener
      ? {
          postMessage(message, targetOrigin) {
            postedRequests.push({ message, targetOrigin });
          },
        }
      : null;

    const cleanup = startViewerAuthorizationHandshake({
      opener,
      expectedOrigin: 'http://127.0.0.1:4173',
      nonce: 'nonce-lifecycle-001',
      nowMilliseconds: () => clockMilliseconds,
      addMessageListener: (listener) => activeListeners.add(listener),
      removeMessageListener: (listener) => activeListeners.delete(listener),
      scheduleTimeout: (handler, delayMilliseconds) => {
        const timerIdentifier = nextTimerIdentifier;
        nextTimerIdentifier += 1;
        scheduledTimers.set(timerIdentifier, {
          dueAtMilliseconds: clockMilliseconds + delayMilliseconds,
          delayMilliseconds,
          handler,
        });
        return timerIdentifier;
      },
      clearScheduledTimeout: (timerIdentifier) => scheduledTimers.delete(timerIdentifier),
      onGranted: (token) => grantedTokens.push(token),
      onFallbackToLogin: (notice) => fallbackNotices.push(notice),
    });

    /** Tua đồng hồ tới mốc thời gian mong muốn và kích hoạt mọi bộ hẹn giờ đã đến hạn. */
    function advanceBy(elapsedMilliseconds) {
      clockMilliseconds += elapsedMilliseconds;
      for (const [timerIdentifier, entry] of [...scheduledTimers.entries()]) {
        if (entry.dueAtMilliseconds <= clockMilliseconds) {
          scheduledTimers.delete(timerIdentifier);
          entry.handler();
        }
      }
    }

    /** Gửi một sự kiện message tới toàn bộ listener đang còn đăng ký trên cửa sổ /viewer. */
    function dispatchMessage(event) {
      for (const listener of [...activeListeners]) listener(event);
    }

    return {
      opener,
      activeListeners,
      scheduledTimers,
      postedRequests,
      grantedTokens,
      fallbackNotices,
      advanceBy,
      dispatchMessage,
      cleanup,
    };
  }

  // F-05 (ca 1): tại 2_000ms (vẫn trong TTL 15s), listener phải còn hoạt động và nhận grant hợp lệ đúng một lần.
  const grantAtTwoSeconds = createFakeHandshakeEnvironment(true);
  assert.equal(grantAtTwoSeconds.postedRequests.length, 1);
  assert.deepEqual(grantAtTwoSeconds.postedRequests[0], {
    message: { type: 'harness-viewer-auth-request', nonce: 'nonce-lifecycle-001' },
    targetOrigin: 'http://127.0.0.1:4173',
  });
  assert.equal(grantAtTwoSeconds.scheduledTimers.size, 1);
  assert.equal([...grantAtTwoSeconds.scheduledTimers.values()][0].delayMilliseconds, 15_000);
  grantAtTwoSeconds.advanceBy(2_000);
  assert.equal(grantAtTwoSeconds.activeListeners.size, 1, 'Listener không được bị gỡ sớm ở mốc 2 giây');
  assert.equal(grantAtTwoSeconds.fallbackNotices.length, 0);
  grantAtTwoSeconds.dispatchMessage({
    origin: 'http://127.0.0.1:4173',
    source: grantAtTwoSeconds.opener,
    data: { type: 'harness-viewer-auth-grant', nonce: 'nonce-lifecycle-001', token: 'fixture-viewer-token-one' },
  });
  assert.deepEqual(grantAtTwoSeconds.grantedTokens, ['fixture-viewer-token-one']);
  assert.equal(grantAtTwoSeconds.activeListeners.size, 0, 'Phải gỡ listener ngay sau khi nhận grant hợp lệ đầu tiên');
  assert.equal(grantAtTwoSeconds.scheduledTimers.size, 0, 'Phải hủy hẹn giờ chờ ngay sau khi nhận grant hợp lệ');
  grantAtTwoSeconds.dispatchMessage({
    origin: 'http://127.0.0.1:4173',
    source: grantAtTwoSeconds.opener,
    data: { type: 'harness-viewer-auth-grant', nonce: 'nonce-lifecycle-001', token: 'fixture-viewer-token-two' },
  });
  assert.deepEqual(grantAtTwoSeconds.grantedTokens, ['fixture-viewer-token-one']);
  grantAtTwoSeconds.advanceBy(20_000);
  assert.equal(grantAtTwoSeconds.fallbackNotices.length, 0);

  // F-05 (ca 2): quá trọn 15_000ms không có grant hợp lệ thì gỡ listener và chuyển về màn hình đăng nhập.
  const expiredHandshake = createFakeHandshakeEnvironment(true);
  expiredHandshake.advanceBy(14_999);
  assert.equal(expiredHandshake.activeListeners.size, 1);
  assert.equal(expiredHandshake.fallbackNotices.length, 0);
  expiredHandshake.advanceBy(1);
  assert.equal(expiredHandshake.activeListeners.size, 0);
  assert.equal(expiredHandshake.fallbackNotices.length, 1);
  expiredHandshake.dispatchMessage({
    origin: 'http://127.0.0.1:4173',
    source: expiredHandshake.opener,
    data: { type: 'harness-viewer-auth-grant', nonce: 'nonce-lifecycle-001', token: 'fixture-viewer-token-late' },
  });
  assert.deepEqual(expiredHandshake.grantedTokens, []);

  // F-05 (ca 3): mở /viewer độc lập không có window.opener chuyển thẳng sang đăng nhập, không đăng ký listener hay timer.
  const standaloneViewer = createFakeHandshakeEnvironment(false);
  assert.equal(standaloneViewer.activeListeners.size, 0);
  assert.equal(standaloneViewer.scheduledTimers.size, 0);
  assert.equal(standaloneViewer.fallbackNotices.length, 1);
});

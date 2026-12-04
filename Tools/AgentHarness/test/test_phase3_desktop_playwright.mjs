/** Nghiệm thu Desktop bằng Edge trên source và gói Portable của cùng bản build. Chạy ngoài sandbox. */
import assert from 'node:assert/strict';
import fileSystem from 'node:fs';
import operatingSystem from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { createHarnessServer } from '../src/server.mjs';
import { buildCapabilitySnapshotV2 } from '../src/core/provider_capability_discovery.mjs';
import { createIsolatedLaneWorkspace } from '../src/core/workspace_isolation.mjs';
import { runCleanRoomSmokeTest, verifyManifest } from '../scripts/clean_room_smoke_test.mjs';

const policyPath = fileURLToPath(new URL('../../../.agents/config/model-policy.json', import.meta.url));
const originalText = '  Phản hồi đầu 👋\r\n';
const continuationText = 'phần sau e\u0301  ';
const heldAnswer = 'Trả lời chờ kiểm tra';
const cancelAnswer = 'Lượt kiểm tra Hủy';
const pausedAnswer = 'Phản hồi đã lưu trước khi hết quota';
const resumedAnswer = 'Phản hồi của lượt tiếp tục checkpoint';
const rewindOriginalPrompt = 'Tin gốc sẽ được sửa trên Desktop';
const rewindOriginalAnswer = 'Phản hồi cũ sau mốc rewind';
const rewindReplacementPrompt = 'Tin thay thế sau khi xác nhận';
const rewindReplacementAnswer = 'Phản hồi mới sau rewind';
const fixtureLaneId = 'phase3-desktop-lane';
const fixtureFile = 'desktop-fixture.txt';
const checkpointFile = 'desktop-checkpoint.txt';
const originalFileLine = 'before Desktop lane change';
const changedFileLine = 'after Desktop lane change';
const authenticationRootsField = 'authRoots';
const brokerDirectoryField = 'brokerDir';
const dataDirectoryField = 'dataDir';
const repositoryRootField = 'repoRoot';

/** Đăng nhập fixture bằng form thật. */
async function login(page, origin, password) {
  await page.goto(origin);
  await page.locator('#login-password').fill(password);
  await page.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
  await page.getByTestId('desktop-workspace').waitFor();
}

/** F5 mất Bearer và yêu cầu đăng nhập lại trước khi nối SSE. */
async function reloadAndLogin(page, passcode) {
  await page.reload({ waitUntil: 'networkidle' });
  const loginForm = page.locator('#login-form');
  await loginForm.waitFor();
  await loginForm.locator('#login-password').fill(passcode);
  await loginForm.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
  await page.getByTestId('desktop-workspace').waitFor();
}

/** Lấy thuộc tính integer từ splitter đã dựng. */
async function widthOf(separator) {
  await separator.waitFor();
  return Number(await separator.getAttribute('aria-valuenow'));
}

/** Dùng chuột kéo thật để đổi kích thước, sau đó bấm phím trên chính splitter. */
async function resize(page, separator, mouseOffset, arrow) {
  const before = await widthOf(separator);
  const bounds = await separator.boundingBox();
  assert.ok(bounds);
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + 24);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width / 2 + mouseOffset, bounds.y + 24, { steps: 4 });
  await page.mouse.up();
  assert.equal(await widthOf(separator), before + Math.abs(mouseOffset));
  await separator.press(arrow);
  assert.equal(await widthOf(separator), before + Math.abs(mouseOffset) + 12);
  assert.equal(await separator.evaluate((element) => element === document.activeElement), true);
  return before + Math.abs(mouseOffset) + 12;
}

/** S31-AC-07 kiểm màu bằng computed style và bố cục sau F5 trên cùng tab. */
async function verifyLayout(page, passcode) {
  const themeToggle = page.getByTestId('theme-toggle');
  const computed = (property) => page.evaluate((name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim(), property);
  assert.equal((await computed('--canvas')).toLowerCase(), '#141c27');
  assert.equal((await computed('--accent')).toLowerCase(), '#53c7b7');
  await themeToggle.click();
  assert.equal((await computed('--canvas')).toLowerCase(), '#f5f7fa');
  const sidebar = page.getByTestId('resize-sidebar');
  const control = page.getByTestId('resize-control');
  const sidebarWidth = await resize(page, sidebar, 28, 'ArrowRight');
  const controlWidth = await resize(page, control, -32, 'ArrowLeft');
  await page.getByTestId('toggle-sidebar').click();
  await sidebar.waitFor({ state: 'detached' });
  await page.getByTestId('toggle-control').click();
  await control.waitFor({ state: 'detached' });
  await reloadAndLogin(page, passcode);
  assert.equal(await page.getByTestId('toggle-sidebar').getAttribute('aria-expanded'), 'false');
  assert.equal(await page.getByTestId('toggle-control').getAttribute('aria-expanded'), 'false');
  assert.equal((await computed('--canvas')).toLowerCase(), '#f5f7fa');
  await page.getByTestId('toggle-sidebar').click();
  await page.getByTestId('toggle-control').click();
  assert.equal(await widthOf(sidebar), sidebarWidth);
  assert.equal(await widthOf(control), controlWidth);
  await page.getByTestId('fullscreen-chat').click();
  await sidebar.waitFor({ state: 'detached' });
  await reloadAndLogin(page, passcode);
  assert.equal(await page.getByTestId('fullscreen-chat').getAttribute('aria-pressed'), 'true');
  await page.getByTestId('fullscreen-chat').click();
  await page.getByTestId('fullscreen-control').click();
  await page.locator('#composer-prompt').waitFor({ state: 'hidden' });
  await page.getByTestId('fullscreen-control').click();
  await page.locator('#composer-prompt').waitFor();
  await page.setViewportSize({ width: 780, height: 900 });
  await page.waitForFunction(() => {
    const left = document.querySelector('[data-testid="resize-sidebar"]');
    const right = document.querySelector('[data-testid="resize-control"]');
    return Number(left?.getAttribute('aria-valuenow')) + Number(right?.getAttribute('aria-valuenow')) <= 444;
  });
  await page.setViewportSize({ width: 1440, height: 960 });
}

/** S31-AC-08 gửi tin qua phím, kiểm thu gọn độc lập và so lại nội dung với history thật. */
async function verifyChat(page, requestJson, projectId, taskId, releaseAnswer, passcode) {
  const composer = page.locator('#composer-prompt');
  const streamRequests = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/chat/stream' && request.method() === 'POST') streamRequests.push(request);
  });
  const historyEndpoint = '/api/chat/history?' + new URLSearchParams({ projectId, taskId });
  await composer.fill('ab');
  await composer.press('ArrowLeft');
  await composer.press('Shift+Enter');
  assert.equal(await composer.inputValue(), 'a\nb');
  await composer.press('Control+Enter');
  assert.equal(await composer.inputValue(), 'a\n\nb');
  assert.equal(streamRequests.length, 0);
  await composer.fill('Trả lời ngay');
  const firstResponse = page.waitForResponse((response) => response.url().endsWith('/api/chat/stream'));
  await composer.press('Enter');
  assert.equal((await firstResponse).status(), 202);
  await page.getByTestId('stream-response').filter({ hasText: 'Phản hồi đã hoàn tất' }).waitFor();
  await page.waitForFunction(() => !document.querySelector('[data-testid="btn-send-chat"]')?.disabled);
  assert.equal(streamRequests.length, 1);
  await composer.fill(heldAnswer);
  await composer.press('Enter');
  await page.waitForFunction((text) => [...document.querySelectorAll('[data-testid="stream-response"]')]
    .some((element) => element.textContent === text), originalText);
  assert.equal(streamRequests.length, 2);
  const during = await requestJson(historyEndpoint);
  const assistants = during.messages.filter((message) => message.role === 'ASSISTANT');
  assert.equal(assistants.length, 2);
  const activeResponse = assistants.at(-1);
  const previousResponse = assistants[0];
  const activeToggle = page.getByTestId('toggle-orchestrator-response-' + activeResponse.messageId);
  const previousToggle = page.getByTestId('toggle-orchestrator-response-' + previousResponse.messageId);
  const runningModel = page.getByTestId('running-model');
  await runningModel.filter({ hasText: /gpt-6\.2-sol.*high/u }).waitFor();
  const frozenBadge = await runningModel.textContent();
  const modelSelect = page.getByTestId('composer-model');
  await modelSelect.locator('option[value="gpt-6.2-sol"]').waitFor({ state: 'attached' });
  const nextModel = await modelSelect.locator('option').evaluateAll((options) =>
    options.map((option) => option.value).find((model) => model && model !== 'gpt-6.2-sol'));
  assert.ok(nextModel, 'Fixture cần ít nhất hai model Codex để đổi model lượt kế tiếp');
  await modelSelect.selectOption(nextModel);
  assert.ok((await page.getByTestId('next-model').textContent()).includes(nextModel));
  assert.equal(await runningModel.textContent(), frozenBadge);
  const contextUsage = page.getByTestId('context-usage');
  const trustedUsageLabel = 'Ngữ cảnh · 12.000 / 128.000 (9% · runtime)';
  await contextUsage.filter({ hasText: trustedUsageLabel }).waitFor();
  assert.equal(await contextUsage.textContent(), trustedUsageLabel);
  assert.deepEqual(during.runs.find((run) => run.runId === activeResponse.runId).contextUsage,
    { usedTokens: 12000, maximumTokens: 128000, source: 'runtime' });
  await reloadAndLogin(page, passcode);
  await activeToggle.waitFor();
  await runningModel.filter({ hasText: /gpt-6\.2-sol.*high/u }).waitFor();
  assert.equal(await runningModel.textContent(), frozenBadge);
  assert.equal(await contextUsage.textContent(), trustedUsageLabel);
  assert.equal(await page.locator('#' + await activeToggle.getAttribute('aria-controls')).textContent(), originalText);
  await activeToggle.click();
  assert.equal(await activeToggle.getAttribute('aria-expanded'), 'false');
  assert.equal(await previousToggle.getAttribute('aria-expanded'), 'true');
  await previousToggle.click();
  assert.equal(await previousToggle.getAttribute('aria-expanded'), 'false');
  assert.equal(await activeToggle.getAttribute('aria-expanded'), 'false');
  await modelSelect.selectOption('gpt-6.2-sol');
  await page.getByTestId('composer-effort').selectOption('medium');
  assert.match(await page.getByTestId('next-model').textContent(), /medium/u);
  assert.equal(await page.getByTestId('running-model').textContent(), frozenBadge);
  assert.equal(await contextUsage.textContent(), trustedUsageLabel);
  const steps = page.getByTestId('execution-timeline').locator('details');
  await steps.nth(0).locator('summary').click();
  assert.equal(await steps.nth(0).getAttribute('open'), '');
  assert.equal(await steps.nth(1).getAttribute('open'), null);
  await activeToggle.focus();
  releaseAnswer();
  await page.waitForFunction(() => !document.querySelector('[data-testid="btn-send-chat"]')?.disabled);
  assert.equal(await activeToggle.evaluate((element) => element === document.activeElement), true);
  await activeToggle.press('Enter');
  const currentRegion = page.locator('#' + await activeToggle.getAttribute('aria-controls'));
  assert.equal(await currentRegion.textContent(), originalText + continuationText);
  assert.equal(await previousToggle.getAttribute('aria-expanded'), 'false');
  const after = await requestJson(historyEndpoint);
  assert.equal(after.messages.find((message) => message.messageId === activeResponse.messageId).text, await currentRegion.textContent());
  await reloadAndLogin(page, passcode);
  await currentRegion.waitFor();
  assert.equal(await currentRegion.textContent(), originalText + continuationText);
  return frozenBadge;
}

/** S31-AC-09 kiểm cửa sổ quota, ARIA ACC-09 và thứ tự ưu tiên sau khi tải lại. */
async function verifyAccounts(page, requestJson, reopen, passcode) {
  await page.getByTestId('nav-accounts-usage').click();
  const profileCard = page.locator('[data-profile-id="phase3-account-one"]');
  await profileCard.waitFor();
  const toggle = profileCard.getByTestId('acc09-phase3-account-one');
  await toggle.hover();
  await toggle.focus();
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  await toggle.press('Space');
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
  const controlled = page.locator('#' + await toggle.getAttribute('aria-controls'));
  await controlled.waitFor();
  await toggle.click();
  await controlled.waitFor({ state: 'hidden' });
  const quotaRows = profileCard.locator('.quota-row');
  await quotaRows.nth(0).getByText('0%', { exact: true }).waitFor();
  assert.match(await quotaRows.nth(0).textContent(), /0%/u);
  assert.match(await quotaRows.nth(1).textContent(), /Chưa có số liệu/u);
  const offsets = await quotaRows.evaluateAll((rows) => rows.map((row) =>
    row.getBoundingClientRect().right - row.lastElementChild.getBoundingClientRect().right));
  assert.ok(offsets.every((offset) => Math.abs(offset) < 2));
  const rank = page.getByTestId('profile-priority-rank-phase3-account-one');
  assert.equal(await rank.textContent(), 'Ưu tiên #1');
  const otherCard = page.locator('[data-profile-id="phase3-account-two"]');
  const dragged = page.waitForResponse((response) =>
    response.url().endsWith('/api/account-profiles/reorder') && response.request().method() === 'POST');
  await profileCard.dragTo(otherCard);
  assert.equal((await dragged).status(), 200);
  await page.waitForFunction(() => document.querySelector('[data-testid="profile-priority-rank-phase3-account-one"]')?.textContent === 'Ưu tiên #2');
  const movedBack = page.waitForResponse((response) =>
    response.url().endsWith('/api/account-profiles/reorder') && response.request().method() === 'POST');
  await page.getByTestId('profile-move-up-phase3-account-one').press('Enter');
  assert.equal((await movedBack).status(), 200);
  const reorder = page.waitForResponse((response) =>
    response.url().endsWith('/api/account-profiles/reorder') && response.request().method() === 'POST');
  await page.getByTestId('profile-move-down-phase3-account-one').click();
  assert.equal((await reorder).status(), 200);
  assert.deepEqual((await requestJson('/api/account-profiles')).profiles.map((account) => account.profileId),
    ['phase3-account-two', 'phase3-account-one']);
  await reloadAndLogin(page, passcode);
  await page.getByTestId('nav-accounts-usage').click();
  assert.equal(await rank.textContent(), 'Ưu tiên #2');
  assert.equal(await page.getByTestId('profile-priority-rank-phase3-account-two').textContent(), 'Ưu tiên #1');
  await page.getByTestId('btn-logout').click();
  await page.locator('#login-password').waitFor();
  await reopen();
  await page.getByTestId('nav-accounts-usage').click();
  assert.equal(await rank.textContent(), 'Ưu tiên #2');
}

/** S31-AC-10 kiểm các trang quản trị và giao tiếp Browse. Hộp thoại Windows thật được nghiệm thu riêng. */
async function verifyWorkspace(page, projectPath) {
  await page.getByTestId('sidebar-projects').getByRole('button', { name: 'Mở dự án', exact: true }).click();
  let browseCount = 0;
  await page.route('**/api/system/pick-folder', async (route) => {
    assert.equal(route.request().method(), 'POST');
    browseCount++;
    await route.fulfill({ json: { ok: true, cancelled: browseCount === 1, path: browseCount === 1 ? null : projectPath } });
  });
  const browse = page.getByTestId('browse-project');
  const input = page.getByTestId('project-path');
  await input.fill('đường dẫn đang nhập');
  await browse.click();
  await browse.waitFor();
  assert.equal(await input.inputValue(), 'đường dẫn đang nhập');
  await browse.click();
  await page.waitForFunction((expected) => document.querySelector('#project-path')?.value === expected, projectPath);
  await page.unroute('**/api/system/pick-folder');
  const opened = page.waitForResponse((response) => response.url().endsWith('/api/projects/open'));
  await page.getByTestId('form-open-project').getByRole('button', { name: 'Mở', exact: true }).click();
  assert.equal((await opened).status(), 200);
  await page.getByTestId('nav-role-routing').click();
  const roles = page.locator('[data-role]');
  assert.equal(await roles.count(), 9);
  await page.getByTestId('preset-selector').selectOption('all-codex');
  assert.equal(await page.getByTestId('routing-model-PLANNER').inputValue(), 'gpt-6.2-astra');
  await page.getByTestId('nav-rules-skills').click();
  await page.getByTestId('rules-merge').waitFor();
  await page.getByRole('button', { name: 'Nhật ký kiểm tra', exact: true }).click();
  await page.getByTestId('workspace-audit').waitFor();
  await page.getByTestId('nav-automation-remote').click();
  const remote = page.getByTestId('remote-web-access');
  const enabled = page.waitForResponse((response) =>
    response.url().endsWith('/api/remote/web-access') && response.request().method() === 'POST');
  await remote.click();
  assert.equal((await enabled).status(), 200);
  await page.getByRole('img', { name: 'Mã QR truy cập từ xa' }).waitFor();
  const disabled = page.waitForResponse((response) =>
    response.url().endsWith('/api/remote/web-access') && response.request().method() === 'POST');
  await remote.click();
  assert.equal((await disabled).status(), 200);
  await page.getByTestId('remote-web-info').waitFor({ state: 'detached' });
  await page.getByTestId('nav-chat').click();
}

/** Tạo cửa sổ đã đo trong SQLite fixture, không gọi nhà cung cấp thật hoặc suy ra quota từ default. */
function seedQuota(dataDirectory) {
  const database = new DatabaseSync(path.join(dataDirectory, 'harness_state.db'));
  const remainingPercentageField = 'remainingPct';
  const now = new Date().toISOString();
  const future = new Date(Date.now() + 3_600_000).toISOString();
  try {
    const insert = database.prepare(`INSERT INTO usage_probe_snapshots
      (profile_id, probe_status, observed_at_utc, valid_until_utc, payload_json) VALUES (?, 'LIVE', ?, ?, ?)`);
    // Sau các lượt chat mới đặt 0% để phép kiểm quota không ảnh hưởng tới phần stream.
    for (const [profileId, percentage, weeklyPercentage] of [
      ['phase3-account-one', 0, null], ['phase3-account-two', 63, 92],
    ]) {
      insert.run(profileId, now, future, JSON.stringify({ probeStatus: 'LIVE', windows: {
        '5h': { [remainingPercentageField]: percentage, resetAtUtc: future },
        '7d': weeklyPercentage === null ? null : { [remainingPercentageField]: weeklyPercentage, resetAtUtc: future },
      } }));
    }
  } finally {
    database.close();
  }
}

/** Chuẩn bị lượt nguồn có checkpoint Codex và postimage để route resume chạy đủ các guard production. */
async function preparePausedRun(requestJson, { dataDirectory, workspaceDirectory, projectId, taskId }) {
  const sourceInput = { projectId, taskId, laneId: fixtureLaneId, mode: 'workspace_write',
    requestId: randomUUID(), text: 'Lượt nguồn kiểm tra hết quota', model: 'gpt-6.2-sol', effort: 'high',
    fast: false, profileId: 'phase3-account-one' };
  const sourceRun = await requestJson('/api/chat/stream', sourceInput, 202);
  const historyPath = '/api/chat/history?' + new URLSearchParams({ projectId, taskId });
  assert.equal((await requestJson(historyPath)).runs.find((run) => run.runId === sourceRun.runId)?.status, 'COMPLETED');
  const workspace = fileSystem.lstatSync(workspaceDirectory, { bigint: true });
  const binding = { projectId, taskId, runId: sourceRun.runId, laneId: fixtureLaneId, mode: 'workspace_write',
    workspaceIdentity: { device: workspace.dev.toString(), file: workspace.ino.toString() } };
  const journal = path.join(dataDirectory, 'projects', projectId, 'chat-rewind', taskId, sourceRun.runId);
  fileSystem.mkdirSync(path.join(journal, 'postimages'), { recursive: true });
  const fileBytes = Buffer.from('Change completed before quota pause\n');
  const workspaceFile = path.join(workspaceDirectory, checkpointFile);
  fileSystem.writeFileSync(workspaceFile, fileBytes);
  const postimage = fileSystem.lstatSync(workspaceFile, { bigint: true });
  fileSystem.writeFileSync(path.join(journal, 'postimages', '000000.bin'), fileBytes);
  const prepared = JSON.stringify({ version: 1, status: 'PREPARED', binding, files: [] });
  const preparedSha256 = createHash('sha256').update(prepared).digest('hex');
  const completed = JSON.stringify({ version: 1, status: 'READY', binding, preparedSha256, changes: [{
    relativePath: checkpointFile, before: null,
    after: { device: postimage.dev.toString(), inode: postimage.ino.toString(), size: fileBytes.length,
      sha256: createHash('sha256').update(fileBytes).digest('hex'), blobName: '000000.bin' },
  }] });
  fileSystem.writeFileSync(path.join(journal, 'prepared.json'), prepared);
  fileSystem.writeFileSync(path.join(journal, 'completed.json'), completed);
  const timestamp = new Date().toISOString();
  const database = new DatabaseSync(path.join(dataDirectory, 'harness_state.db'));
  try {
    const target = database.prepare('SELECT physical_dir_key FROM account_profiles WHERE profile_id = ? AND project_id = ?')
      .get('phase3-account-two', projectId);
    const storedCandidates = [{ profileId: 'phase3-account-two', provider: 'codex', workspaceType: 'BUSINESS',
      physicalDirKeySha256: createHash('sha256').update(target.physical_dir_key).digest('hex') }];
    const savedState = { chatInput: sourceInput, providerCheckpoint: { provider: 'codex',
      threadId: randomUUID(), completedFileChangePaths: [checkpointFile] } };
    const run = database.prepare('SELECT body_digest FROM chat_runs WHERE run_id = ?').get(sourceRun.runId);
    const assistantSequence = database.prepare('SELECT sequence_number FROM chat_messages WHERE message_id = ?')
      .get(sourceRun.assistantMessageId);
    database.exec('BEGIN');
    database.prepare("UPDATE chat_runs SET status = 'PAUSED_QUOTA' WHERE run_id = ?").run(sourceRun.runId);
    database.prepare(`
      INSERT INTO chat_usage_waits (run_id, project_id, task_id, session_id, request_id, request_digest,
        requested_profile_id, profile_candidates_json, chat_input_json, user_message_id, assistant_message_id,
        assistant_sequence_number, next_check_at_utc, state, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'MID_RUN_PAUSED', ?, ?)
    `).run(sourceRun.runId, projectId, taskId, taskId, sourceInput.requestId, run.body_digest, sourceInput.profileId,
      JSON.stringify(storedCandidates), JSON.stringify(savedState), sourceRun.userMessageId,
      sourceRun.assistantMessageId, assistantSequence.sequence_number, timestamp, timestamp, timestamp);
    database.prepare(`
      INSERT INTO chat_file_history (run_id, project_id, task_id, session_id, lane_id, workspace_device, workspace_file,
        prepared_sha256, completed_sha256, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'READY', ?, ?)
    `).run(sourceRun.runId, projectId, taskId, taskId, fixtureLaneId, binding.workspaceIdentity.device,
      binding.workspaceIdentity.file, preparedSha256, createHash('sha256').update(completed).digest('hex'), timestamp, timestamp);
    database.exec('COMMIT');
  } finally {
    database.close();
  }
  return sourceRun;
}

/** Trả fixture đã đóng về đúng schema v27 để lần mở sau phải chạy migration production. */
function downgradePausedFixture(dataDirectory, sourceRunId) {
  const database = new DatabaseSync(path.join(dataDirectory, 'harness_state.db'));
  try {
    database.exec(`
      BEGIN;
      DROP TABLE chat_message_deltas;
      ALTER TABLE chat_runs DROP COLUMN model;
      ALTER TABLE chat_runs DROP COLUMN effort;
      ALTER TABLE chat_runs DROP COLUMN provider;
      PRAGMA user_version = 27;
      COMMIT;
    `);
    assert.equal(database.prepare('PRAGMA user_version').get().user_version, 27);
    const columns = database.prepare('PRAGMA table_info(chat_runs)').all();
    assert.ok(columns.every(({ name }) => !['model', 'effort', 'provider'].includes(name)));
    assert.equal(database.prepare('SELECT state FROM chat_usage_waits WHERE run_id = ?').get(sourceRunId)?.state,
      'MID_RUN_PAUSED');
  } finally {
    database.close();
  }
}

/** F-01 mở phiên vừa nâng cấp, bấm tiếp tục và kiểm đúng một lượt mới trong DOM lẫn SQLite qua API. */
async function verifyResume(page, requestJson, { source, projectId, taskId, passcode }) {
  const historyPath = '/api/chat/history?' + new URLSearchParams({ projectId, taskId });
  const before = await requestJson(historyPath);
  assert.equal(before.runs.find((run) => run.runId === source.runId)?.status, 'PAUSED_QUOTA');
  await reloadAndLogin(page, passcode);
  await page.getByTestId('stream-response').filter({ hasText: pausedAnswer }).waitFor();
  const resume = page.getByRole('button', { name: 'Tiếp tục lượt tạm dừng', exact: true });
  await resume.waitFor({ state: 'visible' });
  const responsePromise = page.waitForResponse((response) =>
    response.url().endsWith('/api/chat/resume') && response.request().method() === 'POST');
  await resume.click();
  const response = await responsePromise;
  const accepted = await response.json();
  assert.equal(response.status(), 202, accepted.error);
  const payload = response.request().postDataJSON();
  assert.equal(payload.sourceRunId, source.runId);
  assert.equal(payload.profileId, 'phase3-account-two');
  assert.equal(payload.laneId, fixtureLaneId);
  assert.equal(payload.model, 'gpt-6.2-sol');
  assert.equal(payload.effort, 'high');
  assert.equal(payload.mode, 'workspace_write');
  assert.equal(payload.fast, false);
  assert.ok(payload.requestId);
  assert.notEqual(accepted.runId, source.runId);
  await page.locator(`[data-message-id="${accepted.assistantMessageId}"]`)
    .getByTestId('stream-response').filter({ hasText: resumedAnswer }).waitFor();
  assert.equal(await page.getByTestId('stream-response').filter({ hasText: resumedAnswer }).count(), 1);
  await page.getByTestId(`timeline-step-${accepted.runId}`).getByText('Đã hoàn tất', { exact: true }).waitFor();
  await resume.waitFor({ state: 'detached' });
  await page.waitForFunction(() => document.querySelector('[data-testid="btn-stop-chat"]')?.disabled);
  const history = await requestJson(historyPath);
  const newRuns = history.runs.filter((entry) => !before.runs.some((previous) => previous.runId === entry.runId));
  assert.equal(newRuns.length, 1);
  const [run] = newRuns;
  assert.equal(run.runId, accepted.runId);
  assert.equal(run.profileReference, 'phase3-account-two');
  assert.equal(run.status, 'COMPLETED');
  assert.equal(history.messages.find((message) => message.messageId === accepted.assistantMessageId)?.text, resumedAnswer);
}

/** Kiểm session, compact, rewind đã commit và bản nháp phê duyệt qua request thật. */
async function verifyChatTools(page, requestJson, projectId, taskId, passcode) {
  const historyPath = '/api/chat/history?' + new URLSearchParams({ projectId, taskId });
  await page.getByTestId('composer-model').selectOption('gpt-6.2-sol');
  await page.getByTestId('composer-effort').selectOption('high');
  await page.getByTestId('composer-mode').selectOption('workspace_write');
  await page.getByTestId('composer-lane').selectOption(fixtureLaneId);
  const composer = page.locator('#composer-prompt');
  const pendingRun = page.waitForResponse((response) => response.url().endsWith('/api/chat/stream'));
  await composer.fill(cancelAnswer);
  await composer.press('Enter');
  const accepted = await pendingRun;
  assert.equal(accepted.status(), 202);
  assert.equal(accepted.request().postDataJSON().laneId, fixtureLaneId);
  const activeRun = await accepted.json();
  await page.getByTestId('running-model').filter({ hasText: /gpt-6\.2-sol.*high/u }).waitFor();
  assert.equal(await page.getByTestId('context-usage').textContent(), 'Ngữ cảnh · Chưa có số liệu tin cậy');
  assert.equal((await requestJson(historyPath)).runs.find((run) => run.runId === activeRun.runId).contextUsage, undefined);
  const stopped = page.waitForResponse((response) => response.url().endsWith('/api/chat/stop'));
  await page.getByTestId('btn-stop-chat').click();
  assert.ok((await stopped).ok());
  await page.waitForFunction(() => document.querySelector('[data-testid="btn-stop-chat"]')?.disabled);
  assert.equal((await requestJson(historyPath)).runs.find((run) => run.runId === activeRun.runId).status, 'STOPPED');
  await page.getByTestId('composer-mode').selectOption('plan_only');
  const diff = page.getByTestId('lane-diff-dialog');
  await page.getByTestId('open-lane-diff').filter({ hasText: 'Xem Diff' }).click();
  await diff.waitFor();
  await reloadAndLogin(page, passcode);
  await diff.waitFor();
  const diffFile = diff.locator('section').filter({ has: page.getByRole('heading', { name: new RegExp(fixtureFile) }) });
  const addition = diffFile.locator('.diff-addition').filter({ hasText: changedFileLine });
  const deletion = diffFile.locator('.diff-deletion').filter({ hasText: originalFileLine });
  await addition.waitFor();
  await deletion.waitFor();
  assert.equal((await addition.textContent()).trim(), '+' + changedFileLine);
  assert.equal((await deletion.textContent()).trim(), '-' + originalFileLine);
  await diff.getByRole('button', { name: 'Đóng', exact: true }).click();
  await composer.fill(rewindOriginalPrompt);
  await composer.press('Enter');
  await page.getByTestId('stream-response').filter({ hasText: rewindOriginalAnswer }).waitFor();
  const compactResponse = page.waitForResponse((response) => response.url().endsWith('/api/chat/compact'));
  await page.getByTestId('btn-compact-chat').click();
  const compacted = await compactResponse;
  assert.equal(compacted.status(), 200);
  const compactResult = await compacted.json();
  const afterCompact = await requestJson(historyPath);
  assert.equal(afterCompact.revision, compactResult.revision);
  assert.equal(compactResult.compacted, true);
  const userMessage = afterCompact.messages.findLast((message) => message.role === 'USER');
  assert.ok(userMessage);
  assert.equal(userMessage.text, rewindOriginalPrompt);
  const retiredMessages = afterCompact.messages.filter((entry) => entry.sequenceNumber >= userMessage.sequenceNumber);
  const oldAnswer = retiredMessages.find((entry) => entry.text === rewindOriginalAnswer);
  assert.ok(oldAnswer, 'Fixture cần tin sau mốc rewind để kiểm retirement');
  const message = page.locator(`[data-message-id="${userMessage.messageId}"]`);
  const rewindPreview = page.waitForResponse((response) => response.url().endsWith('/api/chat/rewind/preview'));
  await message.getByTestId('chat-edit-message').click();
  assert.equal((await rewindPreview).status(), 201);
  const dialog = page.getByTestId('chat-rewind-dialog');
  await dialog.getByTestId('rewind-file-list').waitFor();
  assert.equal(await dialog.getByRole('textbox', { name: 'Nội dung thay thế' }).inputValue(), userMessage.text);
  await dialog.getByRole('textbox', { name: 'Nội dung thay thế' }).fill(rewindReplacementPrompt);
  const confirmation = page.waitForResponse((response) => response.url().endsWith('/api/chat/rewind/confirm'));
  await dialog.getByRole('button', { name: 'Xác nhận', exact: true }).click();
  const confirmed = await confirmation;
  const rewindResult = await confirmed.json();
  assert.equal(confirmed.status(), 200, rewindResult.error);
  for (const entry of retiredMessages) assert.ok(rewindResult.retiredMessageIds.includes(entry.messageId));
  await dialog.waitFor({ state: 'detached' });
  await message.waitFor({ state: 'detached' });
  await page.getByTestId('toggle-orchestrator-response-' + oldAnswer.messageId).waitFor({ state: 'detached' });
  await page.locator(`[data-message-id="${rewindResult.replacement.userMessageId}"]`)
    .getByText(rewindReplacementPrompt, { exact: true }).waitFor();
  await page.getByTestId('stream-response').filter({ hasText: rewindReplacementAnswer }).waitFor();
  await page.waitForFunction(() => document.querySelector('[data-testid="btn-stop-chat"]')?.disabled);
  const rewoundHistory = await requestJson(historyPath);
  assert.equal(rewoundHistory.revision, rewindResult.revision);
  assert.ok(retiredMessages.every((entry) => !rewoundHistory.messages.some((current) => current.messageId === entry.messageId)));
  assert.equal(rewoundHistory.messages.find((entry) => entry.messageId === rewindResult.replacement.userMessageId)?.text,
    rewindReplacementPrompt);
  assert.equal(rewoundHistory.messages.find((entry) => entry.messageId === rewindResult.replacement.assistantMessageId)?.text,
    rewindReplacementAnswer);
  await page.getByTestId('chat-voice-draft').click();
  await page.getByTestId('voice-transcript').fill('Kiểm tra bản nháp giọng nói trên Desktop');
  const draftResponse = page.waitForResponse((response) => response.url().endsWith('/api/tickets/voice-draft'));
  await page.getByRole('button', { name: 'Lưu bản nháp', exact: true }).click();
  assert.equal((await draftResponse).status(), 201);
  await page.getByRole('button', { name: 'Phê duyệt', exact: true }).click();
  const voice = page.getByRole('button', { name: 'Bỏ bản nháp', exact: true });
  const discarded = page.waitForResponse((response) => response.url().endsWith('/api/tickets/discard-draft'));
  await voice.click();
  assert.equal((await discarded).status(), 200);
  await voice.waitFor({ state: 'detached' });
  const pending = await requestJson('/api/remote/pending-approvals');
  assert.equal(pending.draftVoiceTickets.length, 0);
  await page.getByTestId('btn-new-session').click();
  const created = page.waitForResponse((response) => response.url().endsWith('/api/chat/stream'));
  await composer.fill('Tin đầu của phiên mới');
  await composer.press('Enter');
  const response = await created;
  assert.equal(response.status(), 202);
  const newTask = await response.json();
  assert.notEqual(newTask.taskId, taskId);
  await page.getByTestId('chat-history-search').fill('Tin đầu của phiên mới');
  await page.getByRole('button', { name: 'Tin đầu của phiên mới', exact: true }).waitFor();
  await page.waitForFunction(() => !document.querySelector('[data-testid="btn-send-chat"]')?.disabled);
  const removed = page.waitForResponse((result) => result.url().endsWith('/api/tasks/delete'));
  await page.getByRole('button', { name: 'Xóa phiên Tin đầu của phiên mới', exact: true }).click();
  await page.getByRole('button', { name: 'Xác nhận xóa', exact: true }).click();
  assert.equal((await removed).status(), 200);
  assert.equal((await requestJson('/api/state')).tasks.some((row) => row.taskId === newTask.taskId), false);
}

/** Xác minh panel vẫn xử lý bản nháp chờ duyệt và không gọi endpoint đã ngừng. */
async function verifyPendingVoiceApproval(page, requestJson) {
  const browserApprovalRequests = [];
  const removedRoute = '/api/approvals/cross-provider';
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.startsWith(removedRoute)) browserApprovalRequests.push(request.url());
  });
  const draft = await requestJson('/api/tickets/voice-draft', {
    clientRequestId: randomUUID(), transcriptText: 'Bản nháp kiểm duyệt Desktop', locale: 'vi-VN',
  }, 201);
  await page.getByRole('button', { name: 'Phê duyệt', exact: true }).click();
  const confirm = page.getByRole('button', { name: 'Xác nhận bản nháp', exact: true });
  const confirmed = page.waitForResponse((response) => response.url().endsWith('/api/tickets/confirm-draft'));
  await confirm.click();
  assert.equal((await confirmed).status(), 200);
  await confirm.waitFor({ state: 'detached' });
  const pending = await requestJson('/api/remote/pending-approvals');
  assert.ok(pending.draftVoiceTickets.every((entry) => entry.taskId !== draft.task.taskId));
  assert.deepEqual(browserApprovalRequests, []);
}

/** Chạy cùng ma trận trên mỗi bản. Ghi hash của gói dùng thật trong lượt Portable. */
for (const target of ['source', 'portable']) {
  test(`S31-AC-07..10 · Desktop Microsoft Edge · ${target}`, { timeout: 240_000 }, async (testContext) => {
    const directory = fileSystem.mkdtempSync(path.join(operatingSystem.tmpdir(), 'harness-phase3-edge-'));
    const projectPath = path.join(directory, 'project');
    const dataDirectory = path.join(directory, 'runtime');
    const authenticationDirectory = path.join(directory, 'credentials');
    const password = 'edge-fixture-' + randomUUID();
    fileSystem.mkdirSync(projectPath);
    fileSystem.mkdirSync(authenticationDirectory);
    fileSystem.writeFileSync(path.join(projectPath, 'AGENTS.md'), '# Dự án kiểm thử Desktop\n');
    fileSystem.writeFileSync(path.join(projectPath, fixtureFile), originalFileLine + '\n');
    let openApplication = createHarnessServer;
    let application;
    let browser;
    const held = Promise.withResolvers();
    try {
      if (target === 'portable') {
        const verifiedDirectory = process.env.HARNESS_VERIFIED_PORTABLE_DIR;
        const smoke = verifiedDirectory ? null : await runCleanRoomSmokeTest({ packageDirectory: path.join(directory, 'portable') });
        const packagedDirectory = path.resolve(verifiedDirectory ?? smoke.packageDirectory);
        const manifest = verifyManifest(packagedDirectory);
        const expectedPackageSha256 = smoke?.packageSha256 ?? process.env.HARNESS_VERIFIED_PORTABLE_SHA256;
        if (expectedPackageSha256 !== undefined) assert.equal(manifest.packageSha256, expectedPackageSha256);
        testContext.diagnostic(`packageSha256=${manifest.packageSha256}`);
        const module = await import(pathToFileURL(path.join(packagedDirectory, 'src', 'server.mjs')).href);
        openApplication = module.createHarnessServer;
      }
      const applicationOptions = {
        [repositoryRootField]: projectPath, [dataDirectoryField]: dataDirectory, expectedPassword: password,
        remoteControlRunner: () => ({ status: 0, stdout: 'STOPPED', stderr: '' }),
        m32: {
          policyPath, [authenticationRootsField]: [authenticationDirectory],
          [brokerDirectoryField]: path.join(dataDirectory, 'broker'),
          workspaceAllowlist: [fixtureFile, checkpointFile],
          candidateAllowlist: [fixtureFile],
          executables: { codex: null },
          /** Gửi chunk thật qua runner và SQLite, giữ chunk cuối theo thao tác thu gọn của Edge. */
          async chatExecutor({ text, sourceRunId, onOutput, onContextUsage, signal }) {
            if (text === cancelAnswer) {
              onContextUsage({ usedTokens: '12000', maximumTokens: 128000, source: 'runtime' });
              await once(signal, 'abort');
              signal.throwIfAborted();
            }
            if (sourceRunId) { onOutput(resumedAnswer); return {}; }
            if (text === 'Lượt nguồn kiểm tra hết quota') { onOutput(pausedAnswer); return {}; }
            if (text === rewindOriginalPrompt) { onOutput(rewindOriginalAnswer); return {}; }
            if (text === rewindReplacementPrompt) { onOutput(rewindReplacementAnswer); return {}; }
            if (text !== heldAnswer) { onOutput('Phản hồi đã hoàn tất'); return {}; }
            onContextUsage({ usedTokens: 12000, maximumTokens: 128000, source: 'runtime' });
            onOutput(originalText);
            await Promise.race([held.promise, once(signal, 'abort')]);
            signal.throwIfAborted();
            onOutput(continuationText);
            return {};
          },
        },
      };
      let origin;
      let token;
      /** Dùng API đối soát độc lập với DOM. Kiểm ứng dụng UI qua browser ở các hàm phía trên. */
      async function requestJson(endpoint, body, expectedStatus = 200) {
        const headers = { 'Content-Type': 'application/json', Connection: 'close' };
        if (token) headers.Authorization = 'Bearer ' + token;
        const response = await fetch(origin + endpoint, { method: body ? 'POST' : 'GET', headers,
          body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(12_000) });
        const payload = await response.json();
        assert.equal(response.status, expectedStatus, endpoint + ': ' + (payload.error ?? response.status));
        return payload;
      }
      /** Mở lại cùng cổng để giữ trạng thái chọn phiên của Desktop trong trình duyệt. */
      async function startApplication(port) {
        application = openApplication(applicationOptions);
        const listening = once(application.server, 'listening');
        application.server.listen(port, '127.0.0.1');
        await listening;
        origin = `http://127.0.0.1:${application.server.address().port}`;
        token = undefined;
        token = (await requestJson('/api/auth/login', { username: 'owner', password })).token;
        await requestJson('/api/projects/open', { projectPath });
      }
      await startApplication(0);
      const browserContext = await (browser = await chromium.launch({ channel: 'msedge', headless: true })).newContext({
        viewport: { width: 1440, height: 960 },
      });
      const page = await browserContext.newPage();
      await login(page, origin, password);
      await verifyLayout(page, password);
      await verifyWorkspace(page, projectPath);
      const { projectId } = await requestJson('/api/model-policy');
      const { task } = await requestJson('/api/tasks', { projectPath, clientRequestId: randomUUID(),
        title: 'Phiên kiểm Desktop', prompt: 'Kiểm tra luồng thật', taskType: 'UI_ONLY' }, 201);
      const slot = { role: 'EXECUTOR', provider: 'codex', model: 'gpt-6.2-sol', effort: 'high', workerCount: 1 };
      await requestJson('/api/grants/approve', { taskId: task.taskId, ownerApprovalOlId: 'OL-2026-12-02-A17', slots: [slot] });
      await requestJson('/api/lanes/dispatch', { taskId: task.taskId, laneId: fixtureLaneId, ...slot }, 201);
      const workspace = createIsolatedLaneWorkspace({ [dataDirectoryField]: dataDirectory, projectRoot: projectPath,
        laneId: fixtureLaneId, allowlist: [fixtureFile, checkpointFile] });
      fileSystem.writeFileSync(path.join(workspace.laneDir, fixtureFile), changedFileLine + '\n');
      // Fixture có workspace vật lý và không spawn worker thật. Đánh dấu generation để API tạo candidate từ workspace đó.
      const database = new DatabaseSync(path.join(dataDirectory, 'harness_state.db'));
      try {
        database.prepare('UPDATE lanes SET dispatched_generation = 0 WHERE lane_id = ?').run(fixtureLaneId);
      } finally {
        database.close();
      }
      await requestJson('/api/integration/candidate', { laneId: fixtureLaneId, orchestratorGeneration: 0 });
      // Tạo hai hồ sơ thử trên cùng bể. Đường dẫn thông tin xác thực chỉ trỏ tới fixture.
      const capabilityDatabase = new DatabaseSync(path.join(dataDirectory, 'harness_state.db'));
      try {
        const readProfile = capabilityDatabase.prepare(
          'SELECT physical_dir_key, workspace_id, canonical_user_id FROM account_profiles WHERE profile_id = ?',
        );
        const writeCapability = capabilityDatabase.prepare('UPDATE account_profiles SET capabilities_json = ? WHERE profile_id = ?');
        // Cả source và Portable dùng SQLite của fixture. Ghi cho hai hồ sơ để lượt nối phiên dùng được cả hồ sơ đích.
        for (const [index, profileId] of ['phase3-account-one', 'phase3-account-two'].entries()) {
          const authenticationDirectoryField = 'authDir';
          const directoryPath = path.join(authenticationDirectory, profileId);
          fileSystem.mkdirSync(directoryPath);
          await requestJson('/api/account-profiles', {
            projectId, profileId, provider: 'codex', workspaceType: 'BUSINESS', priority: 100 - index,
            [authenticationDirectoryField]: directoryPath,
          }, 201);
          const profile = readProfile.get(profileId);
          const identityRevision = createHash('sha256').update([
            'codex', 'official_cli', profile.physical_dir_key, profile.workspace_id ?? '', profile.canonical_user_id ?? '',
          ].join('\0')).digest('hex');
          const capability = buildCapabilitySnapshotV2({
            profileId, provider: 'codex', identityRevision, workspaceIdentifier: profile.workspace_id,
            catalogModels: [
              { modelId: 'gpt-6.2-sol', supportedEfforts: ['medium', 'high'], defaultEffort: 'high' },
              { modelId: 'gpt-6.2-astra', supportedEfforts: ['high'] },
            ],
          });
          writeCapability.run(JSON.stringify(capability), profileId);
        }
      } finally {
        capabilityDatabase.close();
      }
      await reloadAndLogin(page, password);
      await page.getByRole('button', { name: 'Phiên kiểm Desktop', exact: true }).click();
      await page.getByTestId('composer-model').selectOption('gpt-6.2-sol');
      await page.getByTestId('composer-effort').selectOption('high');
      const runningBadge = await verifyChat(page, requestJson, projectId, task.taskId, held.resolve, password);
      const source = await preparePausedRun(requestJson, {
        dataDirectory, workspaceDirectory: workspace.laneDir, projectId, taskId: task.taskId,
      });
      const port = application.server.address().port;
      await application.close();
      downgradePausedFixture(dataDirectory, source.runId);
      await startApplication(port);
      const upgradedDatabase = new DatabaseSync(path.join(dataDirectory, 'harness_state.db'), { readOnly: true });
      try {
        assert.equal(upgradedDatabase.prepare('PRAGMA user_version').get().user_version, 30);
      } finally {
        upgradedDatabase.close();
      }
      await verifyResume(page, requestJson, { source, projectId, taskId: task.taskId, passcode: password });
      await verifyChatTools(page, requestJson, projectId, task.taskId, password);
      seedQuota(dataDirectory);
      await verifyAccounts(page, requestJson, () => login(page, origin, password), password);
      await page.getByTestId('nav-chat').click();
      await verifyPendingVoiceApproval(page, requestJson);
      assert.match(runningBadge, /gpt-6\.2-sol.*high/u, 'S31-AC-08 model phải do run xác nhận');
      await browserContext.close();
    } finally {
      held.resolve();
      await browser?.close();
      await application?.close();
      fileSystem.rmSync(directory, { recursive: true, force: true, maxRetries: 3 });
    }
  });
}

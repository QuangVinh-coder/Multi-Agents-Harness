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
const completedLongAnswer = [
  'Phản hồi đã hoàn tất',
  'Dòng xác nhận thứ hai của phản hồi dài',
  'Dòng xác nhận thứ ba của phản hồi dài',
  'Dòng xác nhận thứ tư của phản hồi dài',
  'Dòng xác nhận thứ năm của phản hồi dài',
  'Dòng xác nhận thứ sáu của phản hồi dài',
].join('\n');
const originalText = '  Phản hồi đầu 👋\r\nDòng giữ stream 2\r\nDòng giữ stream 3\r\nDòng giữ stream 4\r\nDòng giữ stream 5\r\n';
const continuationText = 'phần sau e\u0301  ';
const heldAnswer = 'Trả lời chờ kiểm tra';
const shortQuestion = 'Câu hỏi ngắn kiểm ngưỡng thu gọn';
const shortAnswer = 'Trả lời ngắn dòng một\nTrả lời ngắn dòng hai';
const longMarkdownPrompt = [
  'Kiểm tra tin Owner dài dòng một',
  'Dòng hai của yêu cầu Owner',
  'Dòng ba của yêu cầu Owner',
  'Dòng bốn của yêu cầu Owner',
  'Dòng năm của yêu cầu Owner',
  'Dòng sáu của yêu cầu Owner',
].join('\n');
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
const markdownRichAnswer = [
  '# Báo cáo Markdown kiểm thử',
  '## Bảng đối chiếu hạng mục',
  'Kết quả kiểm định: PASS với mã `inlineTokenExample` và liên kết [desktop-fixture.txt](desktop-fixture.txt#L1), [AGENTS.md](AGENTS.md#L1) cùng [STATUS.md](docs/STATUS.md#L1).',
  '',
  '| Hạng mục | Trạng thái |',
  '| --- | --- |',
  '| Markdown AST | `PASS` |',
  '| Chặn XSS | `OK` |',
  '',
  '> Trích dẫn ghi chú kiểm thử an toàn.',
  '',
  '- Mục danh sách thứ nhất',
  '- Mục danh sách thứ hai',
  '',
  '```typescript',
  'const verifiedMarkdown = true;',
  '```',
  '',
  '<script>window.__harnessXssProbe = true;</script><img onerror="window.__harnessXssProbe = true" /> [Liên kết cấm](javascript:alert(1))',
].join('\n');
const authenticationRootsField = 'authRoots';
const brokerDirectoryField = 'brokerDir';
const dataDirectoryField = 'dataDir';
const repositoryRootField = 'repoRoot';
const expectedStreamAbortPaths = ['/api/events/stream', '/api/chat/events'];
const expectedChatAbortPaths = ['/api/chat/events', '/api/chat/history'];
const expectedLoginAbortPaths = [
  '/api/events/stream',
  '/api/chat/events',
  '/api/chat/history',
  '/api/account-profiles',
  '/api/remote/pending-approvals',
];

/** Tạo bộ thu lỗi trình duyệt nghiêm ngặt cho cả trang chính lẫn popup /viewer, không lọc trắng ERR_ABORTED. */
function createStrictFailureTracker() {
  const failures = [];
  const allowedAbortCounts = new Map();
  const expectedStatusRules = [];
  let activeRestartScopeCount = 0;

  /** Đăng ký bộ nghe lỗi console, pageerror, phản hồi lỗi >= 400 và requestfailed trên một trang. */
  function attachPage(page, pageLabel) {
    page.on('console', (message) => {
      if (message.type() !== 'error') return;
      const text = message.text();
      if (activeRestartScopeCount > 0 && text.includes('net::ERR_INCOMPLETE_CHUNKED_ENCODING')) {
        return;
      }
      const matchedConsoleRule = expectedStatusRules.find((rule) =>
        rule.allowConsoleStatus && rule.consoleRemaining > 0 && text.includes(String(rule.status)));
      if (matchedConsoleRule) {
        matchedConsoleRule.consoleRemaining -= 1;
        return;
      }
      failures.push(`${pageLabel} console: ${text}`);
    });
    page.on('pageerror', (error) => failures.push(`${pageLabel} pageerror: ${error.message}`));
    page.on('response', (response) => {
      if (response.status() < 400) return;
      const pathname = new URL(response.url()).pathname;
      const matchedRule = expectedStatusRules.find((rule) =>
        rule.status === response.status() && rule.pathname === pathname && rule.remaining > 0);
      if (matchedRule) {
        matchedRule.remaining -= 1;
        return;
      }
      failures.push(`${pageLabel} status ${response.status()} ${pathname}`);
    });
    page.on('requestfailed', (request) => {
      const errorText = request.failure()?.errorText ?? 'UNKNOWN_FAILURE';
      const pathname = new URL(request.url()).pathname;
      if (errorText === 'net::ERR_ABORTED' && (allowedAbortCounts.get(pathname) ?? 0) > 0) {
        return;
      }
      if (
        activeRestartScopeCount > 0
        && expectedStreamAbortPaths.includes(pathname)
        && (errorText === 'net::ERR_ABORTED' || errorText === 'net::ERR_INCOMPLETE_CHUNKED_ENCODING')
      ) {
        return;
      }
      failures.push(`${pageLabel} requestfailed ${errorText} ${pathname}`);
    });
  }

  /** Miễn trừ có phạm vi đúng đường dẫn bị chủ động ngắt khi đăng nhập, reload, đổi phiên hoặc dừng lượt. */
  async function withExpectedAborts(pathnames, action) {
    for (const pathname of pathnames) {
      allowedAbortCounts.set(pathname, (allowedAbortCounts.get(pathname) ?? 0) + 1);
    }
    try {
      return await action();
    } finally {
      await new Promise((resolve) => setTimeout(resolve, 100));
      for (const pathname of pathnames) {
        const remainingCount = (allowedAbortCounts.get(pathname) ?? 1) - 1;
        if (remainingCount <= 0) allowedAbortCounts.delete(pathname);
        else allowedAbortCounts.set(pathname, remainingCount);
      }
    }
  }

  /** Miễn trừ có phạm vi đúng lỗi cắt luồng SSE khi kiểm thử chủ động đóng và khởi động lại máy chủ. */
  async function withExpectedServerRestart(action) {
    activeRestartScopeCount += 1;
    try {
      return await action();
    } finally {
      await new Promise((resolve) => setTimeout(resolve, 150));
      activeRestartScopeCount -= 1;
    }
  }

  /** Khai báo đúng một phản hồi lỗi dự kiến cho ca kiểm thử âm tính (ví dụ 404 ngoài gói Portable). */
  function expectStatusError(status, pathname, count = 1, allowConsoleStatus = true) {
    expectedStatusRules.push({
      status,
      pathname,
      remaining: count,
      consoleRemaining: allowConsoleStatus ? count : 0,
      allowConsoleStatus,
    });
  }

  return { failures, attachPage, withExpectedAborts, withExpectedServerRestart, expectStatusError };
}

/** Lưu ảnh chụp xác minh bố cục khi môi trường yêu cầu thu bằng chứng trực quan. */
async function saveOptionalScreenshot(page, target, screenName) {
  const outputDirectory = process.env.HARNESS_CAPTURE_SCREENSHOTS_DIR;
  if (!outputDirectory) return;
  fileSystem.mkdirSync(outputDirectory, { recursive: true });
  await page.screenshot({ path: path.join(outputDirectory, `${target}-${screenName}.png`) });
}

/** Đăng nhập fixture bằng form thật và chờ luồng SSE của dự án sẵn sàng. */
async function login(page, origin, password, failureTracker) {
  const performLogin = async () => {
    const eventStreamReady = page.waitForResponse((response) =>
      new URL(response.url()).pathname === '/api/events/stream');
    await page.goto(origin);
    await page.locator('#login-password').fill(password);
    await page.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
    await page.getByTestId('desktop-workspace').waitFor();
    assert.equal((await eventStreamReady).status(), 200);
  };
  if (failureTracker) {
    await failureTracker.withExpectedAborts(expectedLoginAbortPaths, performLogin);
    return;
  }
  await performLogin();
}

/** F5 mất Bearer và yêu cầu đăng nhập lại trước khi nối SSE. */
async function reloadAndLogin(page, passcode, failureTracker) {
  const performReload = async () => {
    await page.reload({ waitUntil: 'networkidle' });
    const loginForm = page.locator('#login-form');
    await loginForm.waitFor();
    const eventStreamReady = page.waitForResponse((response) =>
      new URL(response.url()).pathname === '/api/events/stream');
    await loginForm.locator('#login-password').fill(passcode);
    await loginForm.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
    await page.getByTestId('desktop-workspace').waitFor();
    assert.equal((await eventStreamReady).status(), 200);
  };
  if (failureTracker) {
    await failureTracker.withExpectedAborts(expectedLoginAbortPaths, performReload);
    return;
  }
  await performReload();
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
async function verifyLayout(page, passcode, failureTracker) {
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
  await reloadAndLogin(page, passcode, failureTracker);
  assert.equal(await page.getByTestId('toggle-sidebar').getAttribute('aria-expanded'), 'false');
  assert.equal(await page.getByTestId('toggle-control').getAttribute('aria-expanded'), 'false');
  assert.equal((await computed('--canvas')).toLowerCase(), '#f5f7fa');
  await page.getByTestId('toggle-sidebar').click();
  await page.getByTestId('toggle-control').click();
  assert.equal(await widthOf(sidebar), sidebarWidth);
  assert.equal(await widthOf(control), controlWidth);
  await page.getByTestId('fullscreen-chat').click();
  await sidebar.waitFor({ state: 'detached' });
  await reloadAndLogin(page, passcode, failureTracker);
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
  await page.setViewportSize({ width: 1440, height: 900 });
}

/** S31-AC-08 gửi tin qua phím, kiểm thu gọn độc lập và so lại nội dung với history thật. */
async function verifyChat(page, requestJson, projectId, taskId, releaseAnswer, passcode, failureTracker) {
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
  // AC-UXR-06: kiểm hộp tiến trình sống hiển thị chỉ báo pulse, bước hoạt động và đồng hồ giây tăng thực khi đang RUNNING.
  const liveIndicator = page.getByTestId('timeline-live-indicator-' + activeResponse.runId);
  const elapsedClock = page.getByTestId('timeline-elapsed-' + activeResponse.runId);
  const currentActivity = page.getByTestId('timeline-current-activity-' + activeResponse.runId);
  await liveIndicator.waitFor({ state: 'visible' });
  await elapsedClock.waitFor({ state: 'visible' });
  await currentActivity.filter({ hasText: 'Đang đọc tệp kiểm thử…' }).waitFor({ state: 'visible' });
  const initialClockText = (await elapsedClock.textContent()).trim();
  assert.match(initialClockText, /^\d{2}:\d{2}(?::\d{2})?$/u);
  await page.waitForFunction(
    ({ runIdentifier, previousClock }) => {
      const clockElement = document.querySelector('[data-testid="timeline-elapsed-' + runIdentifier + '"]');
      return clockElement !== null && clockElement.textContent.trim() !== previousClock;
    },
    { runIdentifier: activeResponse.runId, previousClock: initialClockText },
    { timeout: 4_000 },
  );
  const activeStepSummary = page.getByTestId('timeline-step-' + activeResponse.runId).locator('summary');
  await activeStepSummary.click();
  const activeStepActivities = page.getByTestId('timeline-activities-' + activeResponse.runId);
  await activeStepActivities.filter({ hasText: 'Đang đọc tệp kiểm thử…' }).waitFor({ state: 'visible' });
  await activeStepActivities.filter({ hasText: fixtureFile }).waitFor({ state: 'visible' });
  await activeStepSummary.click();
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
  await reloadAndLogin(page, passcode, failureTracker);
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
  await reloadAndLogin(page, passcode, failureTracker);
  await currentRegion.waitFor();
  assert.equal(await currentRegion.textContent(), originalText + continuationText);
  return frozenBadge;
}

/** AC-UXR-03/04/05 kiểm Markdown an toàn, thu gọn hai đầu Owner/Orchestrator, 0 nút tin ngắn và tab /viewer qua postMessage. */
async function verifyMarkdownCollapseAndViewer(page, browserContext, requestJson, projectId, taskId, target, failureTracker) {
  const composer = page.locator('#composer-prompt');
  const historyEndpoint = '/api/chat/history?' + new URLSearchParams({ projectId, taskId });

  /** Bấm Thu gọn ở đáy rồi đo số dòng xem trước, chiều cao khung và vị trí đầu tin trong vùng nhìn. */
  async function verifyBottomCollapseAndScroll(messageId, topToggleTestId, bottomToggleTestId) {
    const article = page.locator(`[data-message-id="${messageId}"]`);
    const topToggle = page.getByTestId(topToggleTestId);
    const bottomToggle = page.getByTestId(bottomToggleTestId);
    await topToggle.waitFor({ state: 'visible' });
    await bottomToggle.waitFor({ state: 'visible' });
    const expandedBox = await article.boundingBox();
    assert.ok(expandedBox && expandedBox.height > 80);
    await bottomToggle.scrollIntoViewIfNeeded();
    await bottomToggle.click();
    assert.equal(await topToggle.getAttribute('aria-expanded'), 'false');
    const preview = article.getByTestId('collapsed-preview-' + messageId).locator('.message-collapsed-preview-text');
    await preview.waitFor({ state: 'visible' });
    const { renderedLines, lineClamp, overflow } = await preview.evaluate((previewElement) => {
      const previewHeight = previewElement.getBoundingClientRect().height;
      const previewStyle = getComputedStyle(previewElement);
      const lineHeight = previewStyle.lineHeight === 'normal'
        ? Number.parseFloat(previewStyle.fontSize) * 1.48
        : Number.parseFloat(previewStyle.lineHeight);
      return { renderedLines: previewHeight / lineHeight, lineClamp: previewStyle.webkitLineClamp, overflow: previewStyle.overflow };
    });
    assert.ok(renderedLines >= 1.5 && renderedLines <= 3.35, `${messageId}: xem trước cần 2–3 dòng, đo được ${renderedLines}`);
    assert.ok(lineClamp === '3' || overflow === 'hidden', `${messageId}: xem trước phải giới hạn nội dung tràn`);
    const collapsedBox = await article.boundingBox();
    assert.ok(collapsedBox && collapsedBox.height < expandedBox.height, 'Thu gọn phải làm giảm chiều cao khung tin');
    const headerVisibleInScroller = await page.evaluate((targetMessageId) => {
      const scroller = document.querySelector('[data-testid="chat-stream"]');
      const element = document.querySelector(`[data-message-id="${targetMessageId}"]`);
      if (!scroller || !element) return false;
      const scrollerBounds = scroller.getBoundingClientRect();
      const elementBounds = element.getBoundingClientRect();
      return elementBounds.top >= scrollerBounds.top - 12 && elementBounds.top <= scrollerBounds.bottom;
    }, messageId);
    assert.equal(headerVisibleInScroller, true, 'Sau khi bấm Thu gọn ở đáy phải cuộn về vùng đầu tin nhắn');
    await topToggle.click();
    assert.equal(await topToggle.getAttribute('aria-expanded'), 'true');
  }

  // Ca ngắn < 6 dòng: không được hiện nút thu gọn thừa trên cả Prompt Owner lẫn Phản hồi Orchestrator.
  await composer.fill(shortQuestion);
  const shortSent = page.waitForResponse((response) => response.url().endsWith('/api/chat/stream'));
  await composer.press('Enter');
  assert.equal((await shortSent).status(), 202);
  await page.getByTestId('stream-response').filter({ hasText: 'Trả lời ngắn dòng một' }).waitFor();
  await page.waitForFunction(() => !document.querySelector('[data-testid="btn-send-chat"]')?.disabled);
  const afterShort = await requestJson(historyEndpoint);
  const shortUserMessage = afterShort.messages.findLast((message) => message.role === 'USER' && message.text.includes(shortQuestion));
  const shortAssistantMessage = afterShort.messages.findLast((message) => message.role === 'ASSISTANT' && message.text === shortAnswer);
  assert.ok(shortUserMessage && shortAssistantMessage);
  assert.equal(await page.getByTestId('toggle-user-message-top-' + shortUserMessage.messageId).count(), 0);
  assert.equal(await page.getByTestId('toggle-user-message-bottom-' + shortUserMessage.messageId).count(), 0);
  assert.equal(await page.getByTestId('toggle-orchestrator-response-' + shortAssistantMessage.messageId).count(), 0);
  assert.equal(await page.getByTestId('toggle-orchestrator-response-bottom-' + shortAssistantMessage.messageId).count(), 0);

  // Ca dài >= 6 dòng: kiểm nút thu gọn ở cả đầu và đáy cho cả Owner & Orchestrator, render Markdown và mở tab /viewer.
  await composer.fill(longMarkdownPrompt);
  const longSent = page.waitForResponse((response) => response.url().endsWith('/api/chat/stream'));
  await page.getByTestId('btn-send-chat').click();
  assert.equal((await longSent).status(), 202);
  await page.getByTestId('stream-response').filter({ hasText: 'Báo cáo Markdown kiểm thử' }).waitFor();
  await page.waitForFunction(() => !document.querySelector('[data-testid="btn-send-chat"]')?.disabled);
  const afterLong = await requestJson(historyEndpoint);
  const longUserMessage = afterLong.messages.findLast((message) => message.role === 'USER' && message.text.includes('Kiểm tra tin Owner dài dòng một'));
  const longAssistantMessage = afterLong.messages.findLast((message) => message.role === 'ASSISTANT' && message.text === markdownRichAnswer);
  assert.ok(longUserMessage && longAssistantMessage);

  // Kiểm thu gọn hai đầu kèm đo chiều cao & cuộn về đầu tin cho Prompt Owner và Phản hồi Orchestrator.
  await verifyBottomCollapseAndScroll(
    longUserMessage.messageId,
    'toggle-user-message-top-' + longUserMessage.messageId,
    'toggle-user-message-bottom-' + longUserMessage.messageId,
  );
  await verifyBottomCollapseAndScroll(
    longAssistantMessage.messageId,
    'toggle-orchestrator-response-' + longAssistantMessage.messageId,
    'toggle-orchestrator-response-bottom-' + longAssistantMessage.messageId,
  );

  // Kiểm render Markdown an toàn (AC-UXR-03) trên cả Light và Dark ở viewport 1440x900, không có script/img/javascript URI.
  const assistantArticle = page.locator(`[data-message-id="${longAssistantMessage.messageId}"]`);
  const markdownSurface = assistantArticle.getByTestId('stream-response');
  assert.equal(await markdownSurface.locator('h1').textContent(), 'Báo cáo Markdown kiểm thử');
  assert.equal(await markdownSurface.locator('h2').textContent(), 'Bảng đối chiếu hạng mục');
  assert.equal(await markdownSurface.locator('.markdown-table-wrap table tbody tr').count(), 2);
  assert.ok((await markdownSurface.locator('.markdown-inline-code').count()) >= 1);
  assert.equal(await markdownSurface.locator('.markdown-code-block .copy-code').count(), 1);
  assert.equal(await markdownSurface.locator('.markdown-blockquote').count(), 1);
  assert.ok((await markdownSurface.locator('.markdown-status-pass').count()) >= 1);
  assert.equal(await markdownSurface.locator('.markdown-disabled-link', { hasText: 'Liên kết cấm' }).count(), 1);
  assert.equal(await markdownSurface.locator('script, img, a[href^="javascript:"]').count(), 0);
  assert.equal(await page.evaluate(() => window.__harnessXssProbe), undefined);
  const readStyleVariable = (name) => page.evaluate((variableName) =>
    getComputedStyle(document.documentElement).getPropertyValue(variableName).trim().toLowerCase(), name);
  const lightInlineCodeColor = await readStyleVariable('--code-inline-ink');
  await saveOptionalScreenshot(page, target, 'desktop-1440x900-markdown-light');
  await page.getByTestId('theme-toggle').click();
  const darkInlineCodeColor = await readStyleVariable('--code-inline-ink');
  assert.notEqual(darkInlineCodeColor, lightInlineCodeColor);
  assert.equal(darkInlineCodeColor, '#f2c97d');
  assert.equal(await readStyleVariable('--file-pill-ink'), '#68b5ff');
  await saveOptionalScreenshot(page, target, 'desktop-1440x900-markdown-dark');
  await page.getByTestId('theme-toggle').click();

  // AC-UXR-04: bấm link tệp mã nguồn mở tab /viewer mới qua postMessage (0 token trên URL) và tô sáng dòng L1.
  const sourceViewerPromise = browserContext.waitForEvent('page');
  await assistantArticle.locator('.markdown-file-pill', { hasText: fixtureFile }).click();
  const sourceViewerPage = await sourceViewerPromise;
  await sourceViewerPage.waitForLoadState('domcontentloaded');
  const sourceViewerAddress = new URL(sourceViewerPage.url());
  assert.equal(sourceViewerAddress.pathname, '/viewer');
  assert.equal(sourceViewerAddress.searchParams.get('projectId'), projectId);
  assert.equal(sourceViewerAddress.searchParams.get('path'), fixtureFile);
  assert.equal(sourceViewerAddress.searchParams.get('line'), 'L1');
  assert.equal(sourceViewerAddress.searchParams.has('token'), false);
  await sourceViewerPage.getByTestId('viewer-code-table').waitFor({ state: 'visible' });
  await sourceViewerPage.getByTestId('viewer-content').filter({ hasText: originalFileLine }).waitFor();
  await sourceViewerPage.locator('tr[data-line-number="1"][data-highlighted="true"]').waitFor({ state: 'visible' });
  await saveOptionalScreenshot(sourceViewerPage, target, 'desktop-1440x900-viewer-code');
  const storedViewerSecrets = await sourceViewerPage.evaluate(() => ({
    localKeys: Object.keys(window.localStorage).filter((key) => /token|auth/iu.test(key)),
    sessionKeys: Object.keys(window.sessionStorage).filter((key) => /token|auth/iu.test(key)),
  }));
  assert.deepEqual(storedViewerSecrets, { localKeys: [], sessionKeys: [] });
  await sourceViewerPage.close();

  // Kiểm mở tệp Markdown AGENTS.md trên /viewer rồi chuyển sang xem mã nguồn có tô sáng dòng L1.
  const markdownViewerPromise = browserContext.waitForEvent('page');
  await assistantArticle.locator('.markdown-file-pill', { hasText: 'AGENTS.md' }).click();
  const markdownViewerPage = await markdownViewerPromise;
  await markdownViewerPage.waitForLoadState('domcontentloaded');
  await markdownViewerPage.getByTestId('viewer-content').locator('h1', { hasText: 'Dự án kiểm thử Desktop' }).waitFor();
  await markdownViewerPage.getByTestId('viewer-toggle-mode').click();
  await markdownViewerPage.getByTestId('viewer-code-table').waitFor({ state: 'visible' });
  await markdownViewerPage.locator('tr[data-line-number="1"][data-highlighted="true"]').waitFor({ state: 'visible' });
  await markdownViewerPage.close();

  // Bản Portable sạch không chứa docs/ ngoài dự án đang mở: /viewer phải nhận đúng 404 ERR_FILE_NOT_FOUND sạch.
  if (target === 'portable') {
    failureTracker.expectStatusError(404, '/api/project/file-content', 1, true);
    const missingViewerPromise = browserContext.waitForEvent('page');
    await assistantArticle.locator('.markdown-file-pill', { hasText: 'STATUS.md' }).click();
    const missingViewerPage = await missingViewerPromise;
    await missingViewerPage.waitForLoadState('domcontentloaded');
    const missingErrorCard = missingViewerPage.getByTestId('viewer-error');
    await missingErrorCard.waitFor({ state: 'visible' });
    assert.match((await missingErrorCard.textContent()).trim(), /ERR_FILE_NOT_FOUND/u);
    await missingViewerPage.close();
  }
}

/** Mở trang Tài khoản và đợi đủ phản hồi discovered, account-profiles cùng rotation-policy trước khi thao tác hoặc restart. */
async function openAccountsAndWaitReady(page) {
  const discoveredReady = page.waitForResponse((response) =>
    new URL(response.url()).pathname === '/api/accounts/discovered' && response.request().method() === 'GET');
  const policyReady = page.waitForResponse((response) =>
    new URL(response.url()).pathname === '/api/account-profiles/rotation-policy' && response.request().method() === 'GET');
  const profilesReady = page.waitForResponse((response) =>
    new URL(response.url()).pathname === '/api/account-profiles' && response.request().method() === 'GET');
  await page.getByTestId('nav-accounts-usage').click();
  assert.equal((await discoveredReady).status(), 200);
  assert.equal((await policyReady).status(), 200);
  assert.equal((await profilesReady).status(), 200);
}

/** A02 kiểm bước mở Google và thao tác Hủy bằng phản hồi tạo ô và đăng nhập do ca kiểm chủ động giữ lại. */
async function verifyAntigravitySignInProgress(page, failureTracker) {
  const environmentsPath = '/api/account-profiles/antigravity/wsl-environments';
  const distributionName = 'Harness-AGY-Slot-1';
  const linuxUser = 'fixture-owner';
  const releaseCreate = Promise.withResolvers();
  const releaseSignIn = Promise.withResolvers();
  await page.route('**' + environmentsPath, (route) => route.fulfill({ json: { ok: true, environments: [] } }));
  await page.route('**' + environmentsPath + '/create', async (route) => {
    await releaseCreate.promise;
    await route.fulfill({ json: { ok: true, distributionName, environments: [{
      distributionName, runtimeState: 'Stopped', wslVersion: 2, isWsl2: true,
      bindingId: null, label: null, status: 'unbound', verificationState: 'UNVERIFIED',
      detectedLinuxUser: linuxUser, hasAntigravityCli: true, inspectReason: 'NOT_SIGNED_IN',
    }] } });
  });
  await page.route('**' + environmentsPath + '/sign-in', async (route) => {
    await releaseSignIn.promise;
    await route.fulfill({ json: { ok: true, distributionName, linuxUser, state: 'VERIFYING',
      ['loginId']: 'fixture-sign-in', authorizationUrl: null } });
  });
  try {
    await page.locator('[data-testid="btn-usage-add-account"][data-provider="antigravity"]').click();
    const dialog = page.getByRole('dialog', { name: 'Thêm tài khoản Antigravity' });
    const signInRequested = page.waitForRequest((request) =>
      new URL(request.url()).pathname === environmentsPath + '/sign-in' && request.method() === 'POST');
    await dialog.getByTestId('btn-add-antigravity-account').click();
    await dialog.getByRole('status').filter({ hasText: 'Bước 1/3: Đang tạo không gian riêng' }).waitFor();
    releaseCreate.resolve();
    const signInRequest = await signInRequested;
    assert.deepEqual(signInRequest.postDataJSON(), { distributionName, replaceExisting: false, linuxUser });
    await dialog.getByRole('status').filter({ hasText: 'Bước 2/3: Đang mở cổng đăng nhập Google' }).waitFor();
    const refreshButton = page.getByTestId('refresh-discovered-accounts');
    assert.equal(await refreshButton.isDisabled(), true);
    assert.equal(await page.getByTestId('toggle-same-provider-rotation').isEnabled(), true);
    await failureTracker.withExpectedAborts([environmentsPath + '/sign-in'], async () => {
      const abortedRequest = page.waitForEvent('requestfailed', (request) => request === signInRequest);
      await dialog.getByRole('button', { name: 'Hủy', exact: true }).click();
      assert.equal((await abortedRequest).failure()?.errorText, 'net::ERR_ABORTED');
      await dialog.waitFor({ state: 'detached' });
      assert.equal(await refreshButton.isEnabled(), true);
    });
  } finally {
    releaseCreate.resolve();
    releaseSignIn.resolve();
    await page.unroute('**' + environmentsPath + '/sign-in');
    await page.unroute('**' + environmentsPath + '/create');
    await page.unroute('**' + environmentsPath);
  }
}

/** A02 và F-01 kiểm trạng thái chờ và cảnh báo trong thẻ khi POST trả HTTP 200 thiếu policy. */
async function verifyInvalidRotationPolicy(page) {
  const rotationRoute = '**/api/account-profiles/rotation-policy';
  const rotationCard = page.locator('.rotation-policy-card');
  const rotationToggle = rotationCard.getByTestId('toggle-same-provider-rotation');
  const releaseRotation = Promise.withResolvers();
  await page.route(rotationRoute, async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    await releaseRotation.promise;
    await route.fulfill({ json: { ok: true } });
  });
  try {
    await rotationToggle.click();
    await rotationCard.getByRole('status').filter({ hasText: 'Đang lưu…' }).waitFor();
    assert.equal(await rotationToggle.isDisabled(), true);
    releaseRotation.resolve();
    const rotationError = rotationCard.locator(':scope > [data-testid="rotation-policy-error"][role="alert"]');
    await rotationError.filter({ hasText: 'Máy chủ trả về chính sách tự xoay không đúng định dạng.' }).waitFor();
    assert.equal(await rotationToggle.isChecked(), false);
    assert.equal(await rotationToggle.isEnabled(), true);
  } finally {
    releaseRotation.resolve();
    await page.unroute(rotationRoute);
  }
}

/** S31-AC-09 kiểm cửa sổ quota, ARIA ACC-09, thứ tự ưu tiên và công tắc Opt-in bền vững qua F5 & restart server. */
async function verifyAccounts(page, requestJson, reopen, restartServer, passcode, failureTracker) {
  await openAccountsAndWaitReady(page);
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
  await reloadAndLogin(page, passcode, failureTracker);
  await openAccountsAndWaitReady(page);
  assert.equal(await rank.textContent(), 'Ưu tiên #2');
  assert.equal(await page.getByTestId('profile-priority-rank-phase3-account-two').textContent(), 'Ưu tiên #1');
  await failureTracker.withExpectedServerRestart(async () => {
    await failureTracker.withExpectedAborts(expectedLoginAbortPaths, async () => {
      await page.getByTestId('btn-logout').click();
      await page.locator('#login-password').waitFor();
    });
  });
  await reopen();
  await openAccountsAndWaitReady(page);
  assert.equal(await rank.textContent(), 'Ưu tiên #2');

  // AC-UXR-02: chỉ có đúng 1 công tắc Opt-in duy nhất mặc định TẮT và bền vững qua cả F5 lẫn restart server thật.
  const rotationToggle = page.getByTestId('toggle-same-provider-rotation');
  assert.equal(await rotationToggle.count(), 1);
  assert.equal(await rotationToggle.isChecked(), false);
  await verifyInvalidRotationPolicy(page);
  await verifyAntigravitySignInProgress(page, failureTracker);

  // A02: giữ lần đo quota và lần đồng bộ hồ sơ đến sau POST, để kiểm riêng thời điểm mở khóa.
  const quotaRefresh = page.getByTestId('refresh-discovered-accounts');
  const quotaRefreshRoute = '**/api/account-profiles/refresh';
  const profileRefreshRoute = (address) => address.pathname === '/api/account-profiles';
  const discoveredAccountsRefreshRoute = '**/api/accounts/discovered?refresh=1';
  const releaseQuotaRefresh = Promise.withResolvers();
  const releaseProfileRefresh = Promise.withResolvers();
  await page.route(quotaRefreshRoute, async (route) => {
    await releaseQuotaRefresh.promise;
    await route.fulfill({ json: { ok: true, probeStatus: 'LIVE' } });
  });
  await page.route(profileRefreshRoute, async (route) => {
    await releaseProfileRefresh.promise;
    await route.continue();
  });
  // Đọc số liệu đã lưu để lượt làm mới giả lập giữ nguyên mức 63% cho ca kiểm số liệu cũ kế tiếp.
  await page.route(discoveredAccountsRefreshRoute, async (route) => {
    const discoveredAccountsAddress = new URL(route.request().url());
    discoveredAccountsAddress.searchParams.delete('refresh');
    await route.continue({ url: discoveredAccountsAddress.href });
  });
  try {
    const quotaRefreshRequested = page.waitForRequest((request) =>
      new URL(request.url()).pathname === '/api/account-profiles/refresh' && request.method() === 'POST');
    await quotaRefresh.click();
    await quotaRefreshRequested;
    assert.equal(await quotaRefresh.isDisabled(), true);
    assert.equal(await rotationToggle.isEnabled(), true);
    const enabledRotation = page.waitForResponse((response) =>
      response.url().endsWith('/api/account-profiles/rotation-policy') && response.request().method() === 'POST');
    const profileRefreshRequested = page.waitForRequest((request) =>
      profileRefreshRoute(new URL(request.url())) && request.method() === 'GET');
    await rotationToggle.click();
    assert.equal((await enabledRotation).status(), 200);
    await profileRefreshRequested;
    await page.locator('.rotation-policy-card').getByRole('status')
      .filter({ hasText: 'Đã bật tự xoay tài khoản trả phí cùng hãng.' }).waitFor();
    assert.equal(await page.getByTestId('rotation-policy-error').count(), 0);
    assert.equal(await rotationToggle.isChecked(), true);
    assert.equal(await rotationToggle.isEnabled(), true);
    assert.equal(await quotaRefresh.isDisabled(), true);
  } finally {
    releaseProfileRefresh.resolve();
    releaseQuotaRefresh.resolve();
    await page.unroute(profileRefreshRoute);
  }
  await page.locator('[data-testid="refresh-discovered-accounts"]:enabled').waitFor();
  await page.unroute(discoveredAccountsRefreshRoute);
  await page.unroute(quotaRefreshRoute);
  await reloadAndLogin(page, passcode, failureTracker);
  await openAccountsAndWaitReady(page);
  assert.equal(await rotationToggle.isChecked(), true);
  await failureTracker.withExpectedServerRestart(async () => {
    await restartServer();
    await reloadAndLogin(page, passcode, failureTracker);
  });
  await openAccountsAndWaitReady(page);
  assert.equal(await rotationToggle.isChecked(), true);
  assert.equal(await rank.textContent(), 'Ưu tiên #2');
  assert.equal(await page.getByTestId('profile-priority-rank-phase3-account-two').textContent(), 'Ưu tiên #1');
  const disabledRotation = page.waitForResponse((response) =>
    response.url().endsWith('/api/account-profiles/rotation-policy') && response.request().method() === 'POST');
  const refreshedAfterDisable = page.waitForResponse((response) =>
    new URL(response.url()).pathname === '/api/account-profiles' && response.request().method() === 'GET');
  await rotationToggle.click();
  assert.equal((await disabledRotation).status(), 200);
  assert.equal((await refreshedAfterDisable).status(), 200);
  assert.equal(await rotationToggle.isChecked(), false);
}

/** AC-UXR-06, AC-UXR-07 & F-03: kiểm chuyển live -> stale ngay trên màn hình đang mở không reload và đếm ngược chờ hạn mức. */
async function verifyStaleQuotaAndWaitingCountdown(page, dataDirectory, target, failureTracker) {
  // Đang đứng trên trang Tài khoản với số liệu live 63%/92% và Sidebar đang mở (0 nhãn Số liệu cũ).
  const staleCard = page.locator('[data-profile-id="phase3-account-two"]');
  const staleBadge = page.getByTestId('profile-stale-quota-badge-phase3-account-two');
  const sidebarStaleBadge = page.getByTestId('sidebar-stale-quota-badge-phase3-account-two');
  await staleCard.locator('.quota-row').nth(0).getByText('63%', { exact: true }).waitFor();
  assert.equal(await staleBadge.count(), 0);
  assert.equal(await sidebarStaleBadge.count(), 0);

  const database = new DatabaseSync(path.join(dataDirectory, 'harness_state.db'));
  const remainingPercentageField = 'remainingPct';
  const staleObservedAtUtc = new Date(Date.now() - 12 * 60_000).toISOString();
  const futureReset = new Date(Date.now() + 3_600_000).toISOString();
  const nowTimestamp = new Date(Date.now() + 2_000).toISOString();
  try {
    const insertSnapshot = database.prepare(`INSERT INTO usage_probe_snapshots
      (profile_id, probe_status, observed_at_utc, valid_until_utc, payload_json) VALUES (?, ?, ?, ?, ?)`);
    // Chuyển hồ sơ hai sang UNKNOWN kèm staleSnapshot (cập nhật updated_at_utc như backend thật) để kiểm F-03 không cần F5.
    insertSnapshot.run(
      'phase3-account-two',
      'UNKNOWN',
      nowTimestamp,
      futureReset,
      JSON.stringify({
        probeStatus: 'UNKNOWN',
        provider: 'codex',
        workspaceType: 'BUSINESS',
        reason: 'PROBE_TIMEOUT',
        windows: { '5h': null, '7d': null },
        staleSnapshot: {
          probeStatus: 'LIVE',
          provider: 'codex',
          workspaceType: 'BUSINESS',
          observedAtUtc: staleObservedAtUtc,
          windows: {
            '5h': { [remainingPercentageField]: 48, resetAtUtc: futureReset },
            '7d': { [remainingPercentageField]: 77, resetAtUtc: futureReset },
          },
        },
      }),
    );
    database.prepare('UPDATE account_profiles SET updated_at_utc = ? WHERE profile_id = ?')
      .run(nowTimestamp, 'phase3-account-two');
    // Đặt hồ sơ một có đủ hai cửa sổ LIVE với 5h = 0% để kích hoạt WAITING_USAGE kèm đếm ngược thực trên ExecutionTimeline.
    insertSnapshot.run(
      'phase3-account-one',
      'LIVE',
      nowTimestamp,
      futureReset,
      JSON.stringify({
        probeStatus: 'LIVE',
        provider: 'codex',
        workspaceType: 'BUSINESS',
        observedAtUtc: new Date().toISOString(),
        validUntilUtc: futureReset,
        windows: {
          '5h': { [remainingPercentageField]: 0, resetAtUtc: futureReset },
          '7d': { [remainingPercentageField]: 85, resetAtUtc: futureReset },
        },
      }),
    );
  } finally {
    database.close();
  }

  // Kích hoạt onRefresh() ngay trên trang đang mở (KHÔNG reload, KHÔNG gọi discover mới) để kiểm cache discovery cũ không đè live.
  const rotationToggle = page.getByTestId('toggle-same-provider-rotation');
  const triggerRefreshOne = page.waitForResponse((response) =>
    new URL(response.url()).pathname === '/api/account-profiles' && response.request().method() === 'GET');
  await rotationToggle.click();
  assert.equal((await triggerRefreshOne).status(), 200);
  await staleBadge.waitFor({ state: 'visible' });
  await sidebarStaleBadge.waitFor({ state: 'visible' });
  assert.match((await staleBadge.textContent()).trim(), /^Số liệu cũ lúc \d{2}:\d{2}$/u);
  assert.match((await sidebarStaleBadge.textContent()).trim(), /^Số liệu cũ lúc \d{2}:\d{2}$/u);
  await staleCard.locator('.quota-row').nth(0).getByText('48%', { exact: true }).waitFor();
  await staleCard.locator('.quota-row').nth(1).getByText('77%', { exact: true }).waitFor();
  await saveOptionalScreenshot(page, target, 'desktop-1440x900-accounts-stale');
  // Tắt lại công tắc Opt-in để giữ mặc định TẮT cho bước kiểm Watchdog phía dưới.
  const restoreRotation = page.waitForResponse((response) =>
    response.url().endsWith('/api/account-profiles/rotation-policy') && response.request().method() === 'POST');
  await rotationToggle.click();
  assert.equal((await restoreRotation).status(), 200);

  // Quay lại Chat, chọn hồ sơ một (0% ở cửa sổ 5h) để kiểm hộp tiến trình sống hiện đếm ngược chờ hạn mức.
  await page.getByTestId('nav-chat').click();
  await page.getByTestId('composer-profile').selectOption('phase3-account-one');
  const waitingResponse = await failureTracker.withExpectedAborts(expectedChatAbortPaths, async () => {
    const waitingSent = page.waitForResponse((response) => response.url().endsWith('/api/chat/stream'));
    await page.locator('#composer-prompt').fill('Kiểm tra đếm ngược hộp tiến trình');
    await page.locator('#composer-prompt').press('Enter');
    return waitingSent;
  });
  assert.equal(waitingResponse.status(), 202);
  const waitingPayload = await waitingResponse.json();
  const countdown = page.getByTestId('timeline-rotation-countdown-' + waitingPayload.runId);
  await countdown.waitFor({ state: 'visible' });
  assert.match((await countdown.textContent()).trim(), /(?:còn|sau) \d+s/u);
  await page.getByTestId('timeline-live-indicator-' + waitingPayload.runId).waitFor({ state: 'visible' });
  await failureTracker.withExpectedAborts(expectedChatAbortPaths, async () => {
    const stoppedWait = page.waitForResponse((response) => response.url().endsWith('/api/chat/stop'));
    await page.getByTestId('btn-stop-chat').click();
    assert.ok((await stoppedWait).ok());
    await page.waitForFunction(() => document.querySelector('[data-testid="btn-stop-chat"]')?.disabled);
  });
}

/** S31-AC-10 kiểm các trang quản trị và giao tiếp Browse. Hộp thoại Windows thật được nghiệm thu riêng. */
async function verifyWorkspace(page, projectPath, failureTracker) {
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
  await failureTracker.withExpectedAborts(expectedLoginAbortPaths, async () => {
    const opened = page.waitForResponse((response) => response.url().endsWith('/api/projects/open'));
    const refreshedState = page.waitForResponse((response) =>
      new URL(response.url()).pathname === '/api/state' && response.request().method() === 'GET');
    await page.getByTestId('form-open-project').getByRole('button', { name: 'Mở', exact: true }).click();
    assert.equal((await opened).status(), 200);
    assert.equal((await refreshedState).status(), 200);
  });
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
async function verifyResume(page, requestJson, {
  source, projectId, taskId, passcode, failureTracker, alreadyReloaded = false,
}) {
  const historyPath = '/api/chat/history?' + new URLSearchParams({ projectId, taskId });
  const before = await requestJson(historyPath);
  assert.equal(before.runs.find((run) => run.runId === source.runId)?.status, 'PAUSED_QUOTA');
  if (!alreadyReloaded) await reloadAndLogin(page, passcode, failureTracker);
  await page.getByTestId('stream-response').filter({ hasText: pausedAnswer }).waitFor();
  const resume = page.getByRole('button', { name: 'Tiếp tục lượt tạm dừng', exact: true });
  await resume.waitFor({ state: 'visible' });
  const accepted = await failureTracker.withExpectedAborts(expectedChatAbortPaths, async () => {
    const responsePromise = page.waitForResponse((response) =>
      response.url().endsWith('/api/chat/resume') && response.request().method() === 'POST');
    await resume.click();
    const response = await responsePromise;
    const resumedPayload = await response.json();
    assert.equal(response.status(), 202, resumedPayload.error);
    const payload = response.request().postDataJSON();
    assert.equal(payload.sourceRunId, source.runId);
    assert.equal(payload.profileId, 'phase3-account-two');
    assert.equal(payload.laneId, fixtureLaneId);
    assert.equal(payload.model, 'gpt-6.2-sol');
    assert.equal(payload.effort, 'high');
    assert.equal(payload.mode, 'workspace_write');
    assert.equal(payload.fast, false);
    assert.ok(payload.requestId);
    assert.notEqual(resumedPayload.runId, source.runId);
    await page.locator(`[data-message-id="${resumedPayload.assistantMessageId}"]`)
      .getByTestId('stream-response').filter({ hasText: resumedAnswer }).waitFor();
    assert.equal(await page.getByTestId('stream-response').filter({ hasText: resumedAnswer }).count(), 1);
    await page.getByTestId(`timeline-step-${resumedPayload.runId}`).getByText('Đã hoàn tất', { exact: true }).waitFor();
    await resume.waitFor({ state: 'detached' });
    await page.waitForFunction(() => document.querySelector('[data-testid="btn-stop-chat"]')?.disabled);
    return resumedPayload;
  });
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
async function verifyChatTools(page, requestJson, projectId, taskId, passcode, failureTracker) {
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
  await failureTracker.withExpectedAborts(expectedChatAbortPaths, async () => {
    const stopped = page.waitForResponse((response) => response.url().endsWith('/api/chat/stop'));
    await page.getByTestId('btn-stop-chat').click();
    assert.ok((await stopped).ok());
    await page.waitForFunction(() => document.querySelector('[data-testid="btn-stop-chat"]')?.disabled);
  });
  assert.equal((await requestJson(historyPath)).runs.find((run) => run.runId === activeRun.runId).status, 'STOPPED');
  await page.getByTestId('composer-mode').selectOption('plan_only');
  const diff = page.getByTestId('lane-diff-dialog');
  await page.getByTestId('open-lane-diff').filter({ hasText: 'Xem Diff' }).click();
  await diff.waitFor();
  await reloadAndLogin(page, passcode, failureTracker);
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
  const compactResult = await failureTracker.withExpectedAborts(expectedChatAbortPaths, async () => {
    const compactResponse = page.waitForResponse((response) => response.url().endsWith('/api/chat/compact'));
    await page.getByTestId('btn-compact-chat').click();
    const compacted = await compactResponse;
    assert.equal(compacted.status(), 200);
    return compacted.json();
  });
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
  const rewindResult = await failureTracker.withExpectedAborts(expectedChatAbortPaths, async () => {
    const confirmation = page.waitForResponse((response) => response.url().endsWith('/api/chat/rewind/confirm'));
    await dialog.getByRole('button', { name: 'Xác nhận', exact: true }).click();
    const confirmed = await confirmation;
    const confirmedPayload = await confirmed.json();
    assert.equal(confirmed.status(), 200, confirmedPayload.error);
    for (const entry of retiredMessages) assert.ok(confirmedPayload.retiredMessageIds.includes(entry.messageId));
    await dialog.waitFor({ state: 'detached' });
    await message.waitFor({ state: 'detached' });
    await page.getByTestId('toggle-orchestrator-response-' + oldAnswer.messageId).waitFor({ state: 'detached' });
    await page.locator(`[data-message-id="${confirmedPayload.replacement.userMessageId}"]`)
      .getByText(rewindReplacementPrompt, { exact: true }).waitFor();
    await page.getByTestId('stream-response').filter({ hasText: rewindReplacementAnswer }).waitFor();
    await page.waitForFunction(() => document.querySelector('[data-testid="btn-stop-chat"]')?.disabled);
    return confirmedPayload;
  });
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
  await failureTracker.withExpectedAborts(expectedChatAbortPaths, async () => {
    await page.getByTestId('btn-new-session').click();
  });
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
  await failureTracker.withExpectedAborts(expectedChatAbortPaths, async () => {
    const removed = page.waitForResponse((result) => result.url().endsWith('/api/tasks/delete'));
    await page.getByRole('button', { name: 'Xóa phiên Tin đầu của phiên mới', exact: true }).click();
    await page.getByRole('button', { name: 'Xác nhận xóa', exact: true }).click();
    assert.equal((await removed).status(), 200);
  });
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
          discoverAccountsProbe: async () => ({}),
          /** Gửi chunk thật qua runner và SQLite, giữ chunk cuối theo thao tác thu gọn của Edge. */
          async chatExecutor({ text, sourceRunId, onOutput, onContextUsage, onActivity, signal }) {
            if (text === cancelAnswer) {
              onContextUsage({ usedTokens: '12000', maximumTokens: 128000, source: 'runtime' });
              await once(signal, 'abort');
              signal.throwIfAborted();
            }
            if (sourceRunId) { onOutput(resumedAnswer); return {}; }
            if (text === 'Lượt nguồn kiểm tra hết quota') { onOutput(pausedAnswer); return {}; }
            if (text === rewindOriginalPrompt) { onOutput(rewindOriginalAnswer); return {}; }
            if (text === rewindReplacementPrompt) { onOutput(rewindReplacementAnswer); return {}; }
            if (text === shortQuestion) { onOutput(shortAnswer); return {}; }
            if (text === longMarkdownPrompt) { onOutput(markdownRichAnswer); return {}; }
            if (text !== heldAnswer) { onOutput(completedLongAnswer); return {}; }
            onActivity?.({ phase: 'READING_FILE', label: 'Đang đọc tệp kiểm thử…', detail: fixtureFile });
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
        viewport: { width: 1440, height: 900 },
      });
      const failureTracker = createStrictFailureTracker();
      const page = await browserContext.newPage();
      failureTracker.attachPage(page, 'desktop');
      let popupCounter = 0;
      browserContext.on('page', (popupPage) => {
        popupCounter += 1;
        failureTracker.attachPage(popupPage, `popup-${popupCounter}`);
      });
      await login(page, origin, password, failureTracker);
      await verifyLayout(page, password, failureTracker);
      await verifyWorkspace(page, projectPath, failureTracker);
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
      await reloadAndLogin(page, password, failureTracker);
      await failureTracker.withExpectedAborts(expectedChatAbortPaths, async () => {
        await page.getByRole('button', { name: 'Phiên kiểm Desktop', exact: true }).click();
      });
      await page.getByTestId('composer-model').selectOption('gpt-6.2-sol');
      await page.getByTestId('composer-effort').selectOption('high');
      const runningBadge = await verifyChat(page, requestJson, projectId, task.taskId, held.resolve, password, failureTracker);
      await verifyMarkdownCollapseAndViewer(page, browserContext, requestJson, projectId, task.taskId, target, failureTracker);
      const source = await preparePausedRun(requestJson, {
        dataDirectory, workspaceDirectory: workspace.laneDir, projectId, taskId: task.taskId,
      });
      const port = application.server.address().port;
      await failureTracker.withExpectedServerRestart(async () => {
        await application.close();
        downgradePausedFixture(dataDirectory, source.runId);
        await startApplication(port);
        const upgradedDatabase = new DatabaseSync(path.join(dataDirectory, 'harness_state.db'), { readOnly: true });
        try {
          assert.equal(upgradedDatabase.prepare('PRAGMA user_version').get().user_version, 30);
        } finally {
          upgradedDatabase.close();
        }
        await reloadAndLogin(page, password, failureTracker);
      });
      await verifyResume(page, requestJson, {
        source, projectId, taskId: task.taskId, passcode: password, failureTracker, alreadyReloaded: true,
      });
      await verifyChatTools(page, requestJson, projectId, task.taskId, password, failureTracker);
      seedQuota(dataDirectory);
      await verifyAccounts(
        page,
        requestJson,
        () => login(page, origin, password, failureTracker),
        async () => {
          const activePort = application.server.address().port;
          await application.close();
          await startApplication(activePort);
        },
        password,
        failureTracker,
      );
      await verifyStaleQuotaAndWaitingCountdown(page, dataDirectory, target, failureTracker);
      await page.getByTestId('nav-chat').click();
      await verifyPendingVoiceApproval(page, requestJson);
      assert.match(runningBadge, /gpt-6\.2-sol.*high/u, 'S31-AC-08 model phải do run xác nhận');
      await failureTracker.withExpectedAborts(expectedLoginAbortPaths, async () => {
        await browserContext.close();
      });
      assert.deepEqual(failureTracker.failures, []);
    } finally {
      held.resolve();
      await browser?.close();
      await application?.close();
      fileSystem.rmSync(directory, { recursive: true, force: true, maxRetries: 3 });
    }
  });
}

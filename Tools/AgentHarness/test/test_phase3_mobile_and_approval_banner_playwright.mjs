/** Nghiệm thu Edge cho thanh điều hướng di động, phê duyệt chung và sao chép LAN. Chạy ngoài sandbox. */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fileSystem from 'node:fs';
import operatingSystem from 'node:os';
import filePath from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium, expect } from 'playwright/test';
import { createHarnessServer } from '../src/server.mjs';
import { buildCapabilitySnapshotV2 } from '../src/core/provider_capability_discovery.mjs';
import { runCleanRoomSmokeTest, verifyManifest } from '../scripts/clean_room_smoke_test.mjs';

const policyPath = fileURLToPath(new URL('../../../.agents/config/model-policy.json', import.meta.url));
const projectRootField = 'repoRoot';
const dataDirectoryField = 'dataDir';
const bannerIdentifier = 'global-approval-banner';
const testDistribution = 'Harness-Review-Linux-Alpha';
const freeDistribution = 'Harness-Review-Linux-Free';
const personalDistribution = 'Owner-Personal-Linux';
const unverifiedDistribution = 'Harness-Review-Linux-Waiting';
const ultraAccountEmail = 'alpha@example.test';
const proAccountEmail = 'beta@example.test';
const secondTestDistribution = 'Harness-Review-Linux-Beta';
const expectedRestartPaths = [
  '/api/events/stream',
  '/api/chat/events',
  '/api/state',
  '/api/account-profiles',
  '/api/orchestration/status',
  '/api/remote/pending-approvals',
];
const expectedLoginAbortPaths = [
  '/api/events/stream',
  '/api/chat/events',
  '/api/chat/history',
  '/api/account-profiles',
  '/api/remote/pending-approvals',
];
const mobileMarkdownPrompt = [
  'Yêu cầu di động dòng một kiểm tra Markdown',
  'Yêu cầu di động dòng hai kiểm tra thu gọn',
  'Yêu cầu di động dòng ba kiểm tra bảng',
  'Yêu cầu di động dòng bốn kiểm tra mã',
  'Yêu cầu di động dòng năm kiểm tra Dark',
  'Yêu cầu di động dòng sáu kiểm tra Light',
].join('\n');
const mobileMarkdownAnswer = [
  '# Báo cáo di động 390px',
  '## Bảng cuộn ngang',
  'Trạng thái PASS với `mobileInlineCode` và [AGENTS.md](AGENTS.md#L1).',
  '',
  '| Cột kiểm thử di động một | Cột kiểm thử di động hai | Cột kiểm thử di động ba |',
  '| --- | --- | --- |',
  '| Giá trị dài một | `PASS` | Không được làm tràn viewport 390px |',
  '',
  '```ts',
  'export const mobileParityVerified = true;',
  '```',
].join('\n');

/** Dùng gói đã qua Clean-Room nếu host cung cấp và kiểm manifest trước khi import. */
async function loadPortableServer(directory, testContext) {
  const verifiedDirectory = process.env.HARNESS_PORTABLE_APP_DIR ?? process.env.HARNESS_VERIFIED_PORTABLE_DIR;
  const smoke = verifiedDirectory ? null : await runCleanRoomSmokeTest({ packageDirectory: filePath.join(directory, 'portable') });
  const packageDirectory = filePath.resolve(verifiedDirectory ?? smoke.packageDirectory);
  const expectedPackageSha256 = process.env.HARNESS_PORTABLE_PACKAGE_SHA256 ?? process.env.HARNESS_VERIFIED_PORTABLE_SHA256 ??
    smoke?.packageSha256;
  assert.match(expectedPackageSha256 ?? '', /^[a-f0-9]{64}$/iu, 'Gói Portable dùng chung phải kèm SHA-256 đã kiểm.');
  assert.equal(verifyManifest(packageDirectory).packageSha256.toLowerCase(), expectedPackageSha256.toLowerCase());
  testContext.diagnostic('packageSha256=' + expectedPackageSha256);
  const packagedModule = await import(pathToFileURL(filePath.join(packageDirectory, 'src', 'server.mjs')).href);
  return packagedModule.createHarnessServer;
}

/** Lưu ảnh khi host chỉ định thư mục bằng chứng. */
async function saveScreenshot(page, target, screen) {
  const directory = process.env.HARNESS_STAGE32_SCREENSHOT_DIR ?? process.env.HARNESS_CAPTURE_SCREENSHOTS_DIR;
  if (!directory) return;
  fileSystem.mkdirSync(directory, { recursive: true });
  await page.screenshot({ path: filePath.join(directory, target + '-' + screen + '.png') });
}

/** Thu lỗi gắn với đường chạy thật; chỉ miễn trừ có phạm vi đúng đường dẫn bị ngắt khi đăng nhập, tải lại hoặc restart máy chủ. */
function collectBrowserFailures(page) {
  const failures = [];
  const allowedAbortCounts = new Map();
  let activeRestartScopeCount = 0;
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    const text = message.text();
    if (
      activeRestartScopeCount > 0
      && (text.includes('net::ERR_INCOMPLETE_CHUNKED_ENCODING') || text.includes('net::ERR_CONNECTION_REFUSED'))
    ) {
      return;
    }
    failures.push('console: ' + text);
  });
  page.on('pageerror', (error) => failures.push('page: ' + error.message));
  page.on('response', (response) => {
    if (response.status() >= 400) failures.push('status ' + response.status() + ' ' + new URL(response.url()).pathname);
  });
  page.on('requestfailed', (request) => {
    const errorText = request.failure()?.errorText ?? 'UNKNOWN_FAILURE';
    const pathname = new URL(request.url()).pathname;
    if (errorText === 'net::ERR_ABORTED' && (allowedAbortCounts.get(pathname) ?? 0) > 0) {
      return;
    }
    if (
      activeRestartScopeCount > 0
      && expectedRestartPaths.includes(pathname)
      && (
        errorText === 'net::ERR_ABORTED'
        || errorText === 'net::ERR_INCOMPLETE_CHUNKED_ENCODING'
        || errorText === 'net::ERR_CONNECTION_REFUSED'
      )
    ) {
      return;
    }
    failures.push(errorText + ' ' + pathname);
  });

  /** Miễn trừ có phạm vi đúng kết nối bị ngắt chủ động khi đăng nhập, reload, đổi phiên hoặc đóng context. */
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

  return { failures, withExpectedAborts, withExpectedServerRestart };
}

/** Đăng nhập bằng form thật, chờ mở workspace và luồng SSE của dự án. */
async function signIn(page, origin, password, failureTracker) {
  const performSignIn = async () => {
    const eventStream = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/events/stream');
    await page.goto(origin);
    await page.locator('#login-password').fill(password);
    await page.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
    await expect(page.getByTestId('desktop-workspace')).toBeVisible();
    assert.equal((await eventStream).status(), 200);
  };
  if (failureTracker) {
    await failureTracker.withExpectedAborts(expectedLoginAbortPaths, performSignIn);
    return;
  }
  await performSignIn();
}

/** Mở bảng Tài khoản và đợi đủ phản hồi discovered, rotation-policy cùng account-profiles trước bước kế tiếp. */
async function openAccountsAndWaitReady(page, buttonTestId = 'nav-accounts-usage', useTap = false) {
  const discoveredReady = page.waitForResponse((response) =>
    new URL(response.url()).pathname === '/api/accounts/discovered' && response.request().method() === 'GET');
  const policyReady = page.waitForResponse((response) =>
    new URL(response.url()).pathname === '/api/account-profiles/rotation-policy' && response.request().method() === 'GET');
  const profilesReady = page.waitForResponse((response) =>
    new URL(response.url()).pathname === '/api/account-profiles' && response.request().method() === 'GET');
  if (useTap) await page.getByTestId(buttonTestId).tap();
  else await page.getByTestId(buttonTestId).click();
  assert.equal((await discoveredReady).status(), 200);
  assert.equal((await policyReady).status(), 200);
  assert.equal((await profilesReady).status(), 200);
}

/** Đo tràn ngang ở document và vùng thật đang hiển thị, đồng thời kiểm điểm bấm không bị che. */
async function verifyMobileContent(page, content) {
  await expect(content).toBeVisible();
  const contentBox = await content.boundingBox();
  const navigationBox = await page.getByTestId('mobile-bottom-nav').boundingBox();
  assert.ok(contentBox && navigationBox && contentBox.x >= 0 && contentBox.y >= 0 &&
    contentBox.x + contentBox.width <= 390.5 && contentBox.y + contentBox.height <= navigationBox.y + 0.5);
  const reachable = await content.evaluate((element) => {
    const rectangle = element.getBoundingClientRect();
    return element.contains(document.elementFromPoint(rectangle.x + rectangle.width / 2, rectangle.y + rectangle.height / 2));
  });
  assert.equal(reachable, true);
  const widths = await page.evaluate(() => [document.documentElement, document.body,
    ...document.querySelectorAll('.desktop-grid, .desktop-main:not([hidden]), .control-center, [data-testid="mobile-bottom-nav"]')]
    .map((element) => [element.scrollWidth, element.clientWidth]));
  assert.equal(widths.every(([scrollWidth, clientWidth]) => scrollWidth <= clientWidth), true, JSON.stringify(widths));
}

/** Bấm Thu gọn ở đáy, đo số dòng xem trước trong đúng khung tin rồi mở lại từ nút đầu. */
async function verifyMobileBottomCollapse(article, topTogglePrefix, bottomTogglePrefix) {
  const messageId = await article.getAttribute('data-message-id');
  const topToggle = article.getByTestId(topTogglePrefix + messageId);
  const bottomToggle = article.getByTestId(bottomTogglePrefix + messageId);
  await expect(bottomToggle).toBeVisible();
  await bottomToggle.click();
  await expect(topToggle).toHaveAttribute('aria-expanded', 'false');
  const preview = article.getByTestId('collapsed-preview-' + messageId).locator('.message-collapsed-preview-text');
  await expect(preview).toBeVisible();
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
  await topToggle.click();
  await expect(topToggle).toHaveAttribute('aria-expanded', 'true');
}

/** Bấm lần lượt từng tab và xác nhận đúng vùng đang mở tại viewport thử. */
async function verifyMobileTabs(page) {
  const navigation = page.getByTestId('mobile-bottom-nav');
  await expect(navigation).toBeVisible();
  const navigationBox = await navigation.boundingBox();
  assert.ok(navigationBox && navigationBox.height >= 56 && navigationBox.y + navigationBox.height === 844);
  assert.equal(await navigation.getByRole('button').count(), 4);
  const screens = [
    ['chat', 'Chat', page.getByTestId('chat-composer')],
    ['control', 'Điều khiển', page.getByRole('heading', { name: 'Control Center', exact: true })],
    ['accounts', 'Tài khoản', page.getByRole('heading', { name: 'Tài khoản và hạn mức', exact: true })],
    ['settings', 'Cài đặt', page.getByRole('heading', { name: 'Truy cập từ xa', exact: true })],
  ];
  // Đo rồi bấm bốn nút, kiểm nội dung được thao tác trực tiếp sau mỗi lần chuyển.
  for (const [screen, label, content] of screens) {
    const button = navigation.getByTestId('mobile-nav-' + screen);
    await expect(button).toHaveAccessibleName(label);
    const box = await button.boundingBox();
    assert.ok(box && box.width >= 44 && box.height >= 44, label + ' phải có vùng bấm 44×44.');
    if (screen === 'accounts') {
      await openAccountsAndWaitReady(page, 'mobile-nav-accounts', true);
    } else {
      await button.tap();
    }
    await expect(button).toHaveAttribute('aria-current', 'page');
    await verifyMobileContent(page, content);
  }
}

/** Lưu bản nháp bằng form và chờ máy chủ commit trước khi kiểm banner. */
async function createVoiceDraft(page, text) {
  await page.getByTestId('chat-voice-draft').click();
  await page.getByTestId('voice-transcript').fill(text);
  const created = page.waitForResponse((response) => response.url().endsWith('/api/tickets/voice-draft'));
  await page.getByRole('button', { name: 'Lưu bản nháp', exact: true }).click();
  assert.equal((await created).status(), 201);
}

/** Kiểm banner đã nối với danh sách thật và quyết định từ đúng tab Control Center. */
async function verifyApprovalDecision(page, confirm) {
  const control = page.getByRole('complementary', { name: 'Trung tâm điều khiển' });
  await page.getByTestId('global-approval-banner-open').click();
  await expect(control.getByRole('button', { name: 'Phê duyệt', exact: true })).toHaveAttribute('aria-pressed', 'true');
  const action = confirm ? 'confirm-draft' : 'discard-draft';
  const decided = page.waitForResponse((response) => response.url().endsWith('/api/tickets/' + action));
  await control.getByRole('button', { name: confirm ? 'Xác nhận bản nháp' : 'Bỏ bản nháp', exact: true }).click();
  assert.equal((await decided).status(), 200);
  await expect(page.getByTestId(bannerIdentifier)).toHaveCount(0);
}

/** Buộc browser đi qua fallback nhưng giữ lệnh copy Chromium thật để đối chiếu clipboard. */
async function verifyClipboardFallback(page, mode) {
  const expectedAddress = await page.getByTestId('remote-preferred-url').inputValue();
  await page.evaluate((clipboardMode) => {
    const originalClipboard = navigator.clipboard;
    const originalCommand = document.execCommand;
    window.clipboardFixture = { originalClipboard, originalCommand, calls: [] };
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: clipboardMode === 'missing' ? undefined : {
      writeText: () => Promise.reject(new DOMException('Fixture từ chối clipboard', 'NotAllowedError')),
    } });
    document.execCommand = function (command) {
      const field = document.activeElement;
      const selected = field instanceof HTMLTextAreaElement ? field.value.slice(field.selectionStart, field.selectionEnd) : null;
      const result = originalCommand.call(document, command);
      window.clipboardFixture.calls.push({ command, copied: result, selected });
      return result;
    };
  }, mode);
  await page.getByRole('button', { name: 'Copy URL', exact: true }).click();
  await expect(page.getByText('Đã sao chép URL.', { exact: true })).toBeVisible();
  const result = await page.evaluate(async () => {
    const clipboardFixture = window.clipboardFixture;
    document.execCommand = clipboardFixture.originalCommand;
    delete navigator.clipboard;
    delete window.clipboardFixture;
    return { calls: clipboardFixture.calls, address: await clipboardFixture.originalClipboard.readText() };
  });
  assert.deepEqual(result.calls, [{ command: 'copy', copied: true, selected: expectedAddress }]);
  assert.equal(result.address, expectedAddress);
  await expect(page.locator('.remote-copy-selection')).toHaveCount(0);
}

for (const target of ['source', 'portable']) {
  test('AC-3.2-05/06 · Edge Mobile + Desktop · ' + target, { timeout: 240_000 }, async (testContext) => {
    const directory = fileSystem.mkdtempSync(filePath.join(operatingSystem.tmpdir(), 'harness-stage32-edge-'));
    const projectDirectory = filePath.join(directory, 'project');
    const dataDirectory = filePath.join(directory, 'data');
    const profilesDirectory = filePath.join(dataDirectory, 'profiles');
    const password = randomUUID();
    fileSystem.mkdirSync(projectDirectory);
    fileSystem.mkdirSync(profilesDirectory, { recursive: true });
    fileSystem.writeFileSync(filePath.join(projectDirectory, 'AGENTS.md'), '# Dự án kiểm tra Chặng 3.2B\n');
    let application;
    let browser;
    let collectDelayMilliseconds = 0;
    try {
      const openServer = target === 'source' ? createHarnessServer : await loadPortableServer(directory, testContext);
      const serverOptions = {
        [projectRootField]: projectDirectory, [dataDirectoryField]: dataDirectory, expectedPassword: password,
        remoteControlRunner: () => ({ status: 0, stdout: 'STOPPED', stderr: '' }),
        system: { networkInterfaces: () => ({ fixture: [{ address: '192.168.50.4', family: 'IPv4', internal: false }] }) },
        m32: { policyPath, authRoots: [profilesDirectory], executables: { agy: process.execPath, codex: process.execPath }, discoverAccountsProbe: async () => ({}),
          async chatExecutor({ onOutput }) {
            onOutput(mobileMarkdownAnswer);
            return {};
          },
          executeAntigravityWindowsSubsystemCommand: async (_executable, argumentsList) => {
            if (argumentsList[0] === '--list') {
              return { stdout: Buffer.from('NAME   STATE   VERSION\r\n* ' + testDistribution + '   Stopped   2\r\n  ' +
                secondTestDistribution + '   Stopped   2\r\n  ' + freeDistribution + '   Stopped   2\r\n  ' +
                personalDistribution + '   Stopped   2\r\n  ' + unverifiedDistribution + '   Stopped   2\r\n', 'utf16le') };
            }
            if (argumentsList.includes('/bin/ls')) return { stdout: 'owner\n' };
            const distributionName = argumentsList[1];
            if (argumentsList.includes('/usr/bin/timeout')) {
              const accountDigest = (distributionName === secondTestDistribution ? 'b' : 'a').repeat(64);
              return { stdout: JSON.stringify({ identity_digest: accountDigest }) };
            }
            if (distributionName === personalDistribution) {
              return { stdout: JSON.stringify({ ok: false, has_antigravity_cli: false, reason: 'AGY_NOT_FOUND' }) };
            }
            if (distributionName === unverifiedDistribution) {
              return { stdout: '{"ok":false,"has_antigravity_cli":true,"reason":"INSPECT_TIMEOUT"}' };
            }
            const email = distributionName === testDistribution ? ultraAccountEmail :
              distributionName === secondTestDistribution ? proAccountEmail : 'free@example.test';
            const planTier = distributionName === testDistribution ? 'Google AI Ultra' :
              distributionName === secondTestDistribution ? 'Google AI Pro' : 'Starter Quota';
            return { stdout: JSON.stringify({ ok: true, has_antigravity_cli: true, email, plan_tier: planTier }) };
          },
          antigravityWindowsSubsystemChatFixture: (registration) => ({
            async collect() {
              if (collectDelayMilliseconds > 0) {
                await new Promise((resolve) => setTimeout(resolve, collectDelayMilliseconds));
              }
              const buckets = [
                { ['id']: 'gemini-5h', remaining_fraction: registration.distributionName === secondTestDistribution ? 0.62 : 0.84,
                  reset_time: '2030-01-01T00:00:00Z' },
                { ['id']: 'gemini-weekly', remaining_fraction: 0.72, reset_time: '2030-01-08T00:00:00Z' },
              ];
              const description = 'Gemini 4 Neon, Gemini 4 Carbon';
              return { value: Buffer.from(JSON.stringify({ command: { data: { groups: [{ description, buckets }] } } })) };
            },
            async listModels() {
              return { value: Buffer.from('gemini-4-neon-high\tGemini 4 Neon\ngemini-4-carbon-high\tGemini 4 Carbon\n') };
            },
          }),
        },
      };
      let origin = '';
      let owner = null;
      /** Khởi động hoặc khởi động lại máy chủ trên cùng cổng để xác minh bền vững qua restart thật. */
      async function startStageServer(port = 0) {
        application = openServer(serverOptions);
        const listening = once(application.server, 'listening');
        application.server.listen(port, '127.0.0.1');
        await listening;
        origin = 'http://127.0.0.1:' + application.server.address().port;
        owner = application.engine.login({ username: 'owner', password });
        assert.equal(owner.ok, true);
      }
      await startStageServer(0);
      /** Gửi thao tác từ phiên Owner khác để kiểm cập nhật thực qua SSE. */
      async function sendOwnerRequest(pathname, body, expectedStatus = 200) {
        const response = await fetch(origin + pathname, {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + owner.token, 'Content-Type': 'application/json', Connection: 'close' },
          body: JSON.stringify(body),
        });
        const result = await response.json();
        assert.equal(response.status, expectedStatus, pathname + ' ' + (result.error ?? ''));
        return result;
      }

      await sendOwnerRequest('/api/projects/open', { projectPath: projectDirectory });
      const codexProfile = 'stage32-codex-routing';
      const secondaryCodexProfile = 'stage32-codex-secondary';
      for (const [profileIndex, identifier] of [codexProfile, secondaryCodexProfile].entries()) {
        const profileDirectory = filePath.join(profilesDirectory, identifier);
        fileSystem.mkdirSync(profileDirectory);
        await sendOwnerRequest('/api/account-profiles', {
          profileId: identifier, provider: 'codex', workspaceType: 'BUSINESS', priority: 100 - profileIndex * 10,
          authDir: profileDirectory,
        }, 201);
      }
      // Ma trận phân vai chọn Sol cho EXECUTOR và Astra cho CTO trên cùng hồ sơ Codex fixture.
      const capabilityDatabase = new DatabaseSync(filePath.join(dataDirectory, 'harness_state.db'));
      try {
        for (const identifier of [codexProfile, secondaryCodexProfile]) {
          const profile = capabilityDatabase.prepare(
            'SELECT physical_dir_key, workspace_id, canonical_user_id FROM account_profiles WHERE profile_id = ?',
          ).get(identifier);
          const identityRevision = createHash('sha256').update([
            'codex', 'official_cli', profile.physical_dir_key, profile.workspace_id ?? '', profile.canonical_user_id ?? '',
          ].join('\0')).digest('hex');
          const capability = buildCapabilitySnapshotV2({
            profileId: identifier, provider: 'codex', identityRevision, workspaceIdentifier: profile.workspace_id,
            catalogModels: [
              { modelId: 'gpt-6.2-sol', supportedEfforts: ['high'] },
              { modelId: 'gpt-6.2-astra', supportedEfforts: ['high'] },
            ],
          });
          capabilityDatabase.prepare('UPDATE account_profiles SET capabilities_json = ? WHERE profile_id = ?')
            .run(JSON.stringify(capability), identifier);
        }
      } finally {
        capabilityDatabase.close();
      }
      browser = await chromium.launch({ channel: 'msedge', headless: true });
      const mobileContext = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
      await mobileContext.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
      const mobile = await mobileContext.newPage();
      const mobileTracker = collectBrowserFailures(mobile);
      await signIn(mobile, origin, password, mobileTracker);
      await expect(mobile.locator('html')).toHaveAttribute('data-theme', 'dark');
      await expect(mobile.locator('body')).toHaveCSS('background-color', 'rgb(20, 28, 39)');
      await verifyMobileTabs(mobile);
      const remoteToggle = mobile.getByTestId('remote-web-access');
      await remoteToggle.click();
      await expect(remoteToggle).toBeChecked();
      await expect(mobile.getByTestId('remote-unencrypted-warning')).toBeVisible();
      await verifyClipboardFallback(mobile, 'missing');
      await verifyClipboardFallback(mobile, 'rejecting');
      await saveScreenshot(mobile, target, 'mobile-390x844-remote-dark');

      await mobile.getByTestId('mobile-nav-chat').tap();
      // AC-UXR-03 & AC-UXR-05 trên Mobile 390x844 Dark: gửi tin dài, kiểm Markdown, bảng không tràn ngang và thu gọn hai đầu.
      await mobile.locator('#composer-prompt').fill(mobileMarkdownPrompt);
      const mobileChatSent = mobile.waitForResponse((response) => response.url().endsWith('/api/chat/stream'));
      await mobile.getByTestId('btn-send-chat').click();
      assert.equal((await mobileChatSent).status(), 202);
      const mobileMarkdownSurface = mobile.getByTestId('stream-response').filter({ hasText: 'Báo cáo di động 390px' });
      await expect(mobileMarkdownSurface).toBeVisible();
      await expect(mobileMarkdownSurface.locator('.markdown-table-wrap table')).toBeVisible();
      await expect(mobileMarkdownSurface.locator('.markdown-file-pill', { hasText: 'AGENTS.md' })).toBeVisible();
      await mobileMarkdownSurface.locator('h1').evaluate((element) => {
        element.scrollIntoView({ block: 'center', inline: 'nearest' });
      });
      await verifyMobileContent(mobile, mobileMarkdownSurface.locator('h1'));
      await saveScreenshot(mobile, target, 'mobile-390x844-markdown-dark');
      const mobileOwnerMessage = mobile.locator('article.outgoing[data-message-id]')
        .filter({ hasText: mobileMarkdownPrompt.split('\n')[0] });
      await verifyMobileBottomCollapse(mobileOwnerMessage, 'toggle-user-message-top-', 'toggle-user-message-bottom-');
      const mobileOrchestratorMessage = mobile.locator('article.orchestrator-message[data-message-id]')
        .filter({ has: mobileMarkdownSurface });
      await verifyMobileBottomCollapse(mobileOrchestratorMessage, 'toggle-orchestrator-response-', 'toggle-orchestrator-response-bottom-');
      await expect(mobileMarkdownSurface).toBeVisible();

      await createVoiceDraft(mobile, 'Bản nháp cần duyệt trên điện thoại');
      await expect(mobile.getByTestId('global-approval-banner-count')).toHaveText('1');
      await verifyMobileContent(mobile, mobile.getByTestId(bannerIdentifier));
      await saveScreenshot(mobile, target, 'mobile-390x844-chat-banner-dark');
      await openAccountsAndWaitReady(mobile, 'mobile-nav-accounts', true);
      await expect(mobile.getByTestId('global-approval-banner-count')).toHaveText('1');
      // AC-UXR-02 (Mobile 390x844): đúng 1 công tắc Opt-in duy nhất mặc định TẮT, vừa khung không tràn ngang.
      const mobileRotationToggle = mobile.getByTestId('toggle-same-provider-rotation');
      await expect(mobileRotationToggle).toHaveCount(1);
      await expect(mobileRotationToggle).not.toBeChecked();
      await verifyMobileContent(mobile, mobileRotationToggle);
      const mobileEnabledRotation = mobile.waitForResponse((response) =>
        response.url().endsWith('/api/account-profiles/rotation-policy') && response.request().method() === 'POST');
      await mobileRotationToggle.click();
      assert.equal((await mobileEnabledRotation).status(), 200);
      await expect(mobileRotationToggle).toBeChecked();
      const mobileDisabledRotation = mobile.waitForResponse((response) =>
        response.url().endsWith('/api/account-profiles/rotation-policy') && response.request().method() === 'POST');
      await mobileRotationToggle.click();
      assert.equal((await mobileDisabledRotation).status(), 200);
      await expect(mobileRotationToggle).not.toBeChecked();
      await mobile.getByTestId('btn-usage-add-account').and(mobile.locator('[data-provider="antigravity"]')).tap();
      const mobileAccountDialog = mobile.getByRole('dialog', { name: 'Thêm tài khoản Antigravity' });
      const mobileAlphaCard = mobileAccountDialog.getByTestId('wsl-environment-' + testDistribution);
      await expect(mobileAlphaCard.locator('[data-plan="ULTRA"]')).toBeVisible({ timeout: 30_000 });
      await expect(mobileAccountDialog.getByTestId('wsl-personal-linux-section')).toBeVisible({ timeout: 30_000 });
      assert.equal(await mobileAccountDialog.evaluate((element) => element.scrollWidth <= element.clientWidth + 1), true);
      await saveScreenshot(mobile, target, 'mobile-390x844-antigravity-dark');
      await mobileAccountDialog.getByRole('button', { name: 'Hủy', exact: true }).tap();
      await mobile.getByTestId('theme-toggle').tap();
      await expect(mobile.locator('html')).toHaveAttribute('data-theme', 'light');
      await expect(mobile.locator('body')).toHaveCSS('background-color', 'rgb(245, 247, 250)');
      await mobile.getByTestId('btn-usage-add-account').and(mobile.locator('[data-provider="antigravity"]')).tap();
      await expect(mobileAlphaCard.locator('[data-plan="ULTRA"]')).toBeVisible();
      assert.equal(await mobileAccountDialog.evaluate((element) => element.scrollWidth <= element.clientWidth + 1), true);
      await saveScreenshot(mobile, target, 'mobile-390x844-antigravity-light');
      await mobileAccountDialog.getByRole('button', { name: 'Hủy', exact: true }).tap();
      await saveScreenshot(mobile, target, 'mobile-390x844-accounts-banner-light');
      await verifyApprovalDecision(mobile, false);
      await verifyMobileTabs(mobile);
      await saveScreenshot(mobile, target, 'mobile-390x844-remote-light');
      await mobile.getByTestId('mobile-nav-chat').tap();
      await mobileMarkdownSurface.locator('h1').evaluate((element) => {
        element.scrollIntoView({ block: 'center', inline: 'nearest' });
      });
      await verifyMobileContent(mobile, mobileMarkdownSurface.locator('h1'));
      await saveScreenshot(mobile, target, 'mobile-390x844-chat-light');
      await mobileTracker.withExpectedAborts(expectedLoginAbortPaths, async () => {
        await mobileContext.close();
      });
      assert.deepEqual(mobileTracker.failures, []);

      const { task } = await sendOwnerRequest('/api/tasks', { projectPath: projectDirectory, clientRequestId: randomUUID(),
        title: 'Làn kiểm tra giao diện Desktop', prompt: 'Kiểm khả năng mở diff', taskType: 'UI_ONLY' }, 201);
      const slot = { role: 'EXECUTOR', provider: 'codex', model: 'gpt-6.2-sol', effort: 'high', workerCount: 1 };
      await sendOwnerRequest('/api/grants/approve', { taskId: task.taskId, ownerApprovalOlId: 'OL-stage32-edge-fixture', slots: [slot] });
      await sendOwnerRequest('/api/lanes/dispatch', { taskId: task.taskId, laneId: 'stage32-desktop-lane', ...slot }, 201);
      const desktopContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const desktop = await desktopContext.newPage();
      const desktopTracker = collectBrowserFailures(desktop);
      await signIn(desktop, origin, password, desktopTracker);
      await expect(desktop.getByTestId('mobile-bottom-nav')).toHaveCount(0);
      await desktop.setViewportSize({ width: 768, height: 900 });
      await expect(desktop.getByTestId('mobile-bottom-nav')).toBeVisible();
      await desktop.setViewportSize({ width: 769, height: 900 });
      await expect(desktop.getByTestId('mobile-bottom-nav')).toHaveCount(0);
      await desktop.setViewportSize({ width: 1440, height: 900 });
      for (const identifier of ['resize-sidebar', 'resize-control', 'toggle-sidebar', 'toggle-control', 'fullscreen-chat',
        'fullscreen-control', 'account-quota-panel', 'open-lane-diff']) {
        await expect(desktop.getByTestId(identifier)).toHaveCount(1);
        await expect(desktop.getByTestId(identifier)).toBeVisible();
      }
      await desktop.getByTestId('nav-automation-remote').click();
      await expect(desktop.getByTestId('remote-web-access')).toHaveCount(1);
      await expect(desktop.getByTestId('remote-web-access')).toBeVisible();
      await openAccountsAndWaitReady(desktop);
      await sendOwnerRequest('/api/tickets/voice-draft', { clientRequestId: randomUUID(), projectPath: projectDirectory,
        transcriptText: 'Bản nháp phát từ phiên Owner khác để kiểm SSE', locale: 'vi-VN' }, 201);
      await expect(desktop.getByTestId('global-approval-banner-count')).toHaveText('1', { timeout: 5000 });
      await desktop.getByTestId('btn-usage-add-account').and(desktop.locator('[data-provider="antigravity"]')).click();
      const dialog = desktop.getByRole('dialog', { name: 'Thêm tài khoản Antigravity' });
      const alphaCard = dialog.getByTestId('wsl-environment-' + testDistribution);
      const betaCard = dialog.getByTestId('wsl-environment-' + secondTestDistribution);
      await expect(alphaCard.getByText(ultraAccountEmail, { exact: true })).toBeVisible({ timeout: 30_000 });
      await expect(betaCard.getByText(proAccountEmail, { exact: true })).toBeVisible({ timeout: 30_000 });
      await expect(alphaCard.locator('[data-plan="ULTRA"]')).toBeVisible();
      await expect(betaCard.locator('[data-plan="PRO"]')).toBeVisible();
      await expect(dialog.getByTestId('wsl-environment-' + freeDistribution).locator('[data-plan="FREE"]'))
        .toBeVisible({ timeout: 30_000 });
      // F-06: chờ timeout đã hiển thị rồi kiểm hành động chính và đường quét lại.
      const unverifiedCard = dialog.getByTestId('wsl-environment-' + unverifiedDistribution);
      await expect(unverifiedCard.getByText('Chưa nhận diện được tài khoản trong thời gian chờ.', { exact: false }))
        .toBeVisible({ timeout: 30_000 });
      await expect(unverifiedCard.getByRole('button', { name: 'Chưa đủ căn cứ — Hãy quét lại', exact: true })).toBeDisabled();
      await expect(unverifiedCard.getByRole('button', { name: 'Đăng nhập Google', exact: true })).toHaveCount(0);
      await unverifiedCard.getByText('Tùy chọn khác', { exact: true }).click();
      await expect(unverifiedCard.getByRole('button', { name: 'Quét lại gói', exact: true })).toBeEnabled();
      await unverifiedCard.getByText('Tùy chọn khác', { exact: true }).click();
      assert.doesNotMatch(await dialog.innerText(), /\bWSL 2\b|\bdistro\b|User Linux/iu);
      const personalSection = dialog.getByTestId('wsl-personal-linux-section');
      await expect(personalSection).toBeVisible({ timeout: 30_000 });
      await personalSection.locator('summary').click();
      await expect(personalSection.getByText(personalDistribution, { exact: true })).toBeVisible();
      await expect(personalSection.getByRole('button')).toHaveCount(0);
      await alphaCard.getByText('Tùy chọn khác', { exact: true }).click();
      await alphaCard.getByText('Chi tiết kỹ thuật', { exact: true }).click();
      await expect(alphaCard.getByLabel('User Linux')).toHaveValue('owner');
      await alphaCard.getByText('Tùy chọn khác', { exact: true }).click();
      const freeCard = dialog.getByTestId('wsl-environment-' + freeDistribution);
      await freeCard.getByText('Tùy chọn khác', { exact: true }).click();
      await freeCard.getByRole('button', { name: 'Xóa không gian', exact: true }).click();
      const confirmation = freeCard.getByLabel('Nhập XOA để xác nhận');
      const confirmButton = freeCard.getByRole('button', { name: 'Xác nhận xóa', exact: true });
      await confirmation.fill('sai');
      await expect(confirmButton).toBeDisabled();
      await confirmation.fill('XOA');
      await expect(confirmButton).toBeEnabled();
      await freeCard.getByRole('button', { name: 'Hủy xóa', exact: true }).click();
      await saveScreenshot(desktop, target, 'desktop-1440x900-banner-wsl2');
      // F-03: Gắn hai binding WSL2 khác digest trực tiếp qua UI, kiểm tra F5 và gỡ một binding.
      for (const card of [alphaCard, betaCard]) {
        await card.getByRole('button', { name: 'Dùng tài khoản này', exact: true }).click();
        await expect(card.getByRole('button', { name: 'Gỡ khỏi Harness', exact: true })).toBeVisible({ timeout: 10_000 });
      }
      await dialog.getByRole('button', { name: 'Hủy', exact: true }).click();
      const accountsRegion = desktop.getByTestId('discovered-accounts');
      const sidebarQuota = desktop.getByTestId('account-quota-panel');
      /** Kiểm đồng thời Accounts, Sidebar và lựa chọn hồ sơ trong Composer cho danh sách binding WSL2. */
      async function verifyWindowsSubsystemViews(expectedEmails, expectedLabels, absentEmails = [], absentLabels = []) {
        for (const email of expectedEmails) await expect(accountsRegion.getByText(email, { exact: true })).toBeVisible();
        for (const email of absentEmails) await expect(accountsRegion.getByText(email, { exact: true })).toHaveCount(0);
        for (const label of expectedLabels) {
          await expect(accountsRegion.getByText(label, { exact: true })).toBeVisible();
          await expect(sidebarQuota.getByText(label, { exact: true })).toBeVisible();
        }
        for (const label of absentLabels) {
          await expect(accountsRegion.getByText(label, { exact: true })).toHaveCount(0);
          await expect(sidebarQuota.getByText(label, { exact: true })).toHaveCount(0);
        }
        const profilesAfterLeave = desktop.waitForResponse((response) =>
          new URL(response.url()).pathname === '/api/account-profiles' && response.request().method() === 'GET');
        await desktop.getByTestId('nav-chat').click();
        assert.equal((await profilesAfterLeave).status(), 200);
        const profileSelector = desktop.getByTestId('composer-profile');
        await expect(profileSelector).toBeVisible();
        const optionLabels = await profileSelector.locator('option').allTextContents();
        for (const label of expectedLabels) assert.ok(optionLabels.includes(label), JSON.stringify(optionLabels));
        for (const label of absentLabels) assert.equal(optionLabels.includes(label), false, JSON.stringify(optionLabels));
      }
      const alphaLabel = 'Antigravity (Ô #1)';
      const betaLabel = 'Antigravity (Ô #2)';
      await verifyWindowsSubsystemViews([ultraAccountEmail, proAccountEmail], [alphaLabel, betaLabel]);

      // AC-UXR-01 (E-06): tách thứ tự ưu tiên riêng theo từng hãng (Codex #1/#2 độc lập với Antigravity #1/#2).
      await openAccountsAndWaitReady(desktop);
      const antigravitySection = accountsRegion.locator('section[data-provider="antigravity"]');
      const antigravityProfileIds = await antigravitySection.locator('article[data-profile-id]')
        .evaluateAll((cards) => cards.map((card) => card.getAttribute('data-profile-id')));
      assert.equal(antigravityProfileIds.length, 2);
      const [firstAntigravityProfileId, secondAntigravityProfileId] = antigravityProfileIds;
      await expect(desktop.getByTestId('profile-priority-rank-' + codexProfile)).toHaveText('Ưu tiên #1');
      await expect(desktop.getByTestId('profile-priority-rank-' + secondaryCodexProfile)).toHaveText('Ưu tiên #2');
      await expect(desktop.getByTestId('profile-priority-rank-' + firstAntigravityProfileId)).toHaveText('Ưu tiên #1');
      await expect(desktop.getByTestId('profile-priority-rank-' + secondAntigravityProfileId)).toHaveText('Ưu tiên #2');
      await expect(desktop.getByTestId('profile-move-up-' + firstAntigravityProfileId)).toBeDisabled();
      await expect(desktop.getByTestId('profile-move-down-' + secondAntigravityProfileId)).toBeDisabled();
      const reorderAntigravity = desktop.waitForResponse((response) =>
        response.url().endsWith('/api/account-profiles/reorder') && response.request().method() === 'POST');
      await desktop.getByTestId('profile-move-up-' + secondAntigravityProfileId).click();
      const reorderAntigravityResponse = await reorderAntigravity;
      assert.equal(reorderAntigravityResponse.status(), 200);
      assert.deepEqual(reorderAntigravityResponse.request().postDataJSON(), {
        orderedProfileIds: [secondAntigravityProfileId, firstAntigravityProfileId],
        provider: 'antigravity',
      });
      await expect(desktop.getByTestId('profile-priority-rank-' + secondAntigravityProfileId)).toHaveText('Ưu tiên #1');
      await expect(desktop.getByTestId('profile-priority-rank-' + firstAntigravityProfileId)).toHaveText('Ưu tiên #2');
      // Thứ tự Codex giữ nguyên hoàn toàn sau khi đổi thứ tự Antigravity.
      await expect(desktop.getByTestId('profile-priority-rank-' + codexProfile)).toHaveText('Ưu tiên #1');
      await expect(desktop.getByTestId('profile-priority-rank-' + secondaryCodexProfile)).toHaveText('Ưu tiên #2');

      // AC-UXR-01 & AC-UXR-02: bật Opt-in + restart server thật, kiểm giữ nguyên thứ tự độc lập từng hãng và trạng thái Opt-in.
      const desktopRotationToggle = desktop.getByTestId('toggle-same-provider-rotation');
      await expect(desktopRotationToggle).toHaveCount(1);
      await expect(desktopRotationToggle).not.toBeChecked();
      const desktopEnableRotation = desktop.waitForResponse((response) =>
        response.url().endsWith('/api/account-profiles/rotation-policy') && response.request().method() === 'POST');
      const desktopRefreshedAfterEnable = desktop.waitForResponse((response) =>
        new URL(response.url()).pathname === '/api/account-profiles' && response.request().method() === 'GET');
      await desktopRotationToggle.click();
      assert.equal((await desktopEnableRotation).status(), 200);
      assert.equal((await desktopRefreshedAfterEnable).status(), 200);
      await expect(desktopRotationToggle).toBeChecked();

      // AC-UXR-07: kiểm tiến độ "Đang làm mới (1/2)…" (không bật forceCatalogRescan) và nút "Quét lại danh mục model" (forceCatalogRescan: true).
      for (const identifier of [codexProfile, secondaryCodexProfile]) {
        await sendOwnerRequest('/api/account-profiles/update', { profileId: identifier, status: 'DISABLED' });
      }
      const activePort = application.server.address().port;
      await desktopTracker.withExpectedServerRestart(async () => {
        await desktopTracker.withExpectedAborts(expectedLoginAbortPaths, async () => {
          await application.close();
          await startStageServer(activePort);
          await sendOwnerRequest('/api/projects/open', { projectPath: projectDirectory });
          await desktop.reload({ waitUntil: 'networkidle' });
          await signIn(desktop, origin, password, desktopTracker);
        });
      });
      await openAccountsAndWaitReady(desktop);
      await expect(desktop.getByTestId('profile-priority-rank-' + secondAntigravityProfileId)).toHaveText('Ưu tiên #1');
      await expect(desktop.getByTestId('profile-priority-rank-' + firstAntigravityProfileId)).toHaveText('Ưu tiên #2');
      await expect(desktop.getByTestId('profile-priority-rank-' + codexProfile)).toHaveText('Ưu tiên #1');
      await expect(desktop.getByTestId('profile-priority-rank-' + secondaryCodexProfile)).toHaveText('Ưu tiên #2');
      await expect(desktop.getByTestId('toggle-same-provider-rotation')).toBeChecked();
      const desktopDisableRotation = desktop.waitForResponse((response) =>
        response.url().endsWith('/api/account-profiles/rotation-policy') && response.request().method() === 'POST');
      await desktop.getByTestId('toggle-same-provider-rotation').click();
      assert.equal((await desktopDisableRotation).status(), 200);

      collectDelayMilliseconds = 250;
      const quotaRefreshPayloads = [];
      const captureRefreshPayload = (request) => {
        if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/account-profiles/refresh') {
          quotaRefreshPayloads.push(request.postDataJSON());
        }
      };
      desktop.on('request', captureRefreshPayload);
      const refreshButton = desktop.getByTestId('refresh-discovered-accounts');
      await refreshButton.click();
      await expect(refreshButton).toHaveText(/^Đang làm mới \([12]\/2\)…$/u, { timeout: 5_000 });
      await expect(refreshButton).toHaveText('Làm mới hạn mức', { timeout: 15_000 });
      assert.equal(quotaRefreshPayloads.length, 2);
      assert.ok(quotaRefreshPayloads.every((payload) => payload.forceCatalogRescan !== true));

      quotaRefreshPayloads.length = 0;
      const rescanCatalogButton = desktop.getByTestId('rescan-model-catalog');
      await expect(rescanCatalogButton).toBeVisible();
      await rescanCatalogButton.click();
      await expect(rescanCatalogButton).toHaveText(/^Đang quét danh mục \([12]\/2\)…$/u, { timeout: 5_000 });
      await expect(rescanCatalogButton).toHaveText('Quét lại danh mục model', { timeout: 15_000 });
      assert.equal(quotaRefreshPayloads.length, 2);
      assert.ok(quotaRefreshPayloads.every((payload) => payload.forceCatalogRescan === true));
      desktop.off('request', captureRefreshPayload);
      collectDelayMilliseconds = 0;

      for (const identifier of [codexProfile, secondaryCodexProfile]) {
        await sendOwnerRequest('/api/account-profiles/update', { profileId: identifier, status: 'ACTIVE' });
      }
      await desktopTracker.withExpectedAborts(expectedLoginAbortPaths, async () => {
        await desktop.reload({ waitUntil: 'networkidle' });
        await signIn(desktop, origin, password, desktopTracker);
      });

      // F-04: Lưu cấu hình phân vai đa provider (Antigravity + Codex) và kiểm tra giữ nguyên sau F5.
      await desktop.getByTestId('nav-role-routing').click();
      await desktop.getByLabel('ORCHESTRATOR Provider').selectOption('antigravity');
      await desktop.getByTestId('routing-model-ORCHESTRATOR').selectOption('gemini-4-neon');
      await desktop.getByLabel('EXECUTOR Provider').selectOption('codex');
      await desktop.getByTestId('routing-model-EXECUTOR').selectOption('gpt-6.2-sol');
      await desktop.getByLabel('CTO Provider').selectOption('codex');
      await desktop.getByTestId('routing-model-CTO').selectOption('gpt-6.2-astra');
      await desktopTracker.withExpectedAborts(expectedLoginAbortPaths, async () => {
        await desktop.reload({ waitUntil: 'networkidle' });
        await signIn(desktop, origin, password, desktopTracker);
      });
      await desktop.getByTestId('nav-role-routing').click();
      await expect(desktop.getByLabel('ORCHESTRATOR Provider')).toHaveValue('antigravity');
      await expect(desktop.getByTestId('routing-model-ORCHESTRATOR')).toHaveValue('gemini-4-neon');
      await expect(desktop.getByLabel('EXECUTOR Provider')).toHaveValue('codex');
      await expect(desktop.getByTestId('routing-model-EXECUTOR')).toHaveValue('gpt-6.2-sol');
      await expect(desktop.getByLabel('CTO Provider')).toHaveValue('codex');
      await expect(desktop.getByTestId('routing-model-CTO')).toHaveValue('gpt-6.2-astra');
      await openAccountsAndWaitReady(desktop);
      await verifyWindowsSubsystemViews([ultraAccountEmail, proAccountEmail], [alphaLabel, betaLabel]);
      await openAccountsAndWaitReady(desktop);
      await desktop.getByTestId('btn-usage-add-account').and(desktop.locator('[data-provider="antigravity"]')).click();
      const reopenedDialog = desktop.getByRole('dialog', { name: 'Thêm tài khoản Antigravity' });
      const reopenedBetaCard = reopenedDialog.getByTestId('wsl-environment-' + secondTestDistribution);
      const removedBindingPromise = desktop.waitForResponse((response) =>
        response.request().method() === 'DELETE'
        && new URL(response.url()).pathname.startsWith('/api/account-profiles/antigravity/wsl-bindings/'));
      await reopenedBetaCard.getByRole('button', { name: 'Gỡ khỏi Harness', exact: true }).click();
      const removedBindingResponse = await removedBindingPromise;
      assert.equal(removedBindingResponse.status(), 200);
      const removedBindingPath = new URL(removedBindingResponse.url()).pathname;
      await expect(reopenedBetaCard.getByRole('button', { name: 'Dùng tài khoản này', exact: true })).toBeVisible({ timeout: 10_000 });
      await expect(reopenedDialog.getByText('Đã gỡ tài khoản khỏi Harness.', { exact: true })).toBeVisible({ timeout: 10_000 });
      await desktopTracker.withExpectedAborts([removedBindingPath], async () => {
        await reopenedDialog.getByRole('button', { name: 'Hủy', exact: true }).click();
      });
      await verifyWindowsSubsystemViews([ultraAccountEmail], [alphaLabel], [proAccountEmail], [betaLabel]);
      await desktop.getByTestId('toggle-control').click();
      await verifyApprovalDecision(desktop, true);
      await desktopTracker.withExpectedAborts(expectedLoginAbortPaths, async () => {
        await desktopContext.close();
      });
      assert.deepEqual(desktopTracker.failures, []);
    } finally {
      await browser?.close();
      await application?.close();
      fileSystem.rmSync(directory, { recursive: true, force: true });
    }
  });
}

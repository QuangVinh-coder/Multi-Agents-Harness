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
  const directory = process.env.HARNESS_STAGE32_SCREENSHOT_DIR;
  if (!directory) return;
  fileSystem.mkdirSync(directory, { recursive: true });
  await page.screenshot({ path: filePath.join(directory, target + '-' + screen + '.png') });
}

/** Thu lỗi gắn với đường chạy thật để kết luận theo từng context của Edge. */
function collectBrowserFailures(page) {
  const failures = [];
  page.on('console', (message) => {
    if (message.type() === 'error') failures.push('console: ' + message.text());
  });
  page.on('pageerror', (error) => failures.push('page: ' + error.message));
  page.on('response', (response) => {
    if (response.status() >= 400) failures.push('HTTP ' + response.status() + ' ' + new URL(response.url()).pathname);
  });
  page.on('requestfailed', (request) => {
    if (request.failure()?.errorText !== 'net::ERR_ABORTED') failures.push(request.failure()?.errorText + ' ' + request.url());
  });
  return failures;
}

/** Đăng nhập bằng form thật, chờ mở workspace và luồng SSE của dự án. */
async function signIn(page, origin, password) {
  const eventStream = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/events/stream');
  await page.goto(origin);
  await page.locator('#login-password').fill(password);
  await page.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
  await expect(page.getByTestId('desktop-workspace')).toBeVisible();
  assert.equal((await eventStream).status(), 200);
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
    await button.tap();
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
    try {
      const openServer = target === 'source' ? createHarnessServer : await loadPortableServer(directory, testContext);
      application = openServer({
        [projectRootField]: projectDirectory, [dataDirectoryField]: dataDirectory, expectedPassword: password,
        remoteControlRunner: () => ({ status: 0, stdout: 'STOPPED', stderr: '' }),
        system: { networkInterfaces: () => ({ fixture: [{ address: '192.168.50.4', family: 'IPv4', internal: false }] }) },
        m32: { policyPath, authRoots: [profilesDirectory], executables: { agy: process.execPath, codex: process.execPath }, discoverAccountsProbe: async () => ({}),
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
      });
      const listening = once(application.server, 'listening');
      application.server.listen(0, '127.0.0.1');
      await listening;
      const origin = 'http://127.0.0.1:' + application.server.address().port;
      const owner = application.engine.login({ username: 'owner', password });
      assert.equal(owner.ok, true);
      /** Gửi thao tác từ phiên Owner khác để kiểm cập nhật thực qua SSE. */
      async function sendOwnerRequest(pathname, body, expectedStatus = 200) {
        const response = await fetch(origin + pathname, { method: 'POST',
          headers: { Authorization: 'Bearer ' + owner.token, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        const result = await response.json();
        assert.equal(response.status, expectedStatus, pathname + ' ' + (result.error ?? ''));
        return result;
      }

      await sendOwnerRequest('/api/projects/open', { projectPath: projectDirectory });
      browser = await chromium.launch({ channel: 'msedge', headless: true });
      const mobileContext = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
      await mobileContext.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
      const mobile = await mobileContext.newPage();
      const mobileFailures = collectBrowserFailures(mobile);
      await signIn(mobile, origin, password);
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
      await createVoiceDraft(mobile, 'Bản nháp cần duyệt trên điện thoại');
      await expect(mobile.getByTestId('global-approval-banner-count')).toHaveText('1');
      await verifyMobileContent(mobile, mobile.getByTestId(bannerIdentifier));
      await saveScreenshot(mobile, target, 'mobile-390x844-chat-banner-dark');
      await mobile.getByTestId('mobile-nav-accounts').tap();
      await expect(mobile.getByTestId('global-approval-banner-count')).toHaveText('1');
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
      await saveScreenshot(mobile, target, 'mobile-390x844-chat-light');
      assert.deepEqual(mobileFailures, []);
      await mobileContext.close();

      const { task } = await sendOwnerRequest('/api/tasks', { projectPath: projectDirectory, clientRequestId: randomUUID(),
        title: 'Làn kiểm tra giao diện Desktop', prompt: 'Kiểm khả năng mở diff', taskType: 'UI_ONLY' }, 201);
      const slot = { role: 'EXECUTOR', provider: 'codex', model: 'gpt-6.2-sol', effort: 'high', workerCount: 1 };
      await sendOwnerRequest('/api/grants/approve', { taskId: task.taskId, ownerApprovalOlId: 'OL-stage32-edge-fixture', slots: [slot] });
      await sendOwnerRequest('/api/lanes/dispatch', { taskId: task.taskId, laneId: 'stage32-desktop-lane', ...slot }, 201);
      const codexProfile = 'stage32-codex-routing';
      const profileDirectory = filePath.join(profilesDirectory, codexProfile);
      fileSystem.mkdirSync(profileDirectory);
      await sendOwnerRequest('/api/account-profiles', {
        profileId: codexProfile, provider: 'codex', workspaceType: 'BUSINESS', authDir: profileDirectory,
      }, 201);
      // Ma trận phân vai chọn Sol cho EXECUTOR và Astra cho CTO trên cùng hồ sơ Codex fixture.
      const capabilityDatabase = new DatabaseSync(filePath.join(dataDirectory, 'harness_state.db'));
      try {
        const profile = capabilityDatabase.prepare(
          'SELECT physical_dir_key, workspace_id, canonical_user_id FROM account_profiles WHERE profile_id = ?',
        ).get(codexProfile);
        const identityRevision = createHash('sha256').update([
          'codex', 'official_cli', profile.physical_dir_key, profile.workspace_id ?? '', profile.canonical_user_id ?? '',
        ].join('\0')).digest('hex');
        const capability = buildCapabilitySnapshotV2({
          profileId: codexProfile, provider: 'codex', identityRevision, workspaceIdentifier: profile.workspace_id,
          catalogModels: [
            { modelId: 'gpt-6.2-sol', supportedEfforts: ['high'] },
            { modelId: 'gpt-6.2-astra', supportedEfforts: ['high'] },
          ],
        });
        capabilityDatabase.prepare('UPDATE account_profiles SET capabilities_json = ? WHERE profile_id = ?')
          .run(JSON.stringify(capability), codexProfile);
      } finally {
        capabilityDatabase.close();
      }
      const desktopContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const desktop = await desktopContext.newPage();
      const desktopFailures = collectBrowserFailures(desktop);
      await signIn(desktop, origin, password);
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
      await desktop.getByTestId('nav-accounts-usage').click();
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
        await desktop.getByTestId('nav-chat').click();
        const profileSelector = desktop.getByTestId('composer-profile');
        await expect(profileSelector).toBeVisible();
        const optionLabels = await profileSelector.locator('option').allTextContents();
        for (const label of expectedLabels) assert.ok(optionLabels.includes(label), JSON.stringify(optionLabels));
        for (const label of absentLabels) assert.equal(optionLabels.includes(label), false, JSON.stringify(optionLabels));
      }
      const alphaLabel = 'Antigravity (Ô #1)';
      const betaLabel = 'Antigravity (Ô #2)';
      await verifyWindowsSubsystemViews([ultraAccountEmail, proAccountEmail], [alphaLabel, betaLabel]);
      // F-04: Lưu cấu hình phân vai đa provider (Antigravity + Codex) và kiểm tra giữ nguyên sau F5.
      await desktop.getByTestId('nav-role-routing').click();
      await desktop.getByLabel('ORCHESTRATOR Provider').selectOption('antigravity');
      await desktop.getByTestId('routing-model-ORCHESTRATOR').selectOption('gemini-4-neon');
      await desktop.getByLabel('EXECUTOR Provider').selectOption('codex');
      await desktop.getByTestId('routing-model-EXECUTOR').selectOption('gpt-6.2-sol');
      await desktop.getByLabel('CTO Provider').selectOption('codex');
      await desktop.getByTestId('routing-model-CTO').selectOption('gpt-6.2-astra');
      await desktop.reload({ waitUntil: 'networkidle' });
      await signIn(desktop, origin, password);
      await desktop.getByTestId('nav-role-routing').click();
      await expect(desktop.getByLabel('ORCHESTRATOR Provider')).toHaveValue('antigravity');
      await expect(desktop.getByTestId('routing-model-ORCHESTRATOR')).toHaveValue('gemini-4-neon');
      await expect(desktop.getByLabel('EXECUTOR Provider')).toHaveValue('codex');
      await expect(desktop.getByTestId('routing-model-EXECUTOR')).toHaveValue('gpt-6.2-sol');
      await expect(desktop.getByLabel('CTO Provider')).toHaveValue('codex');
      await expect(desktop.getByTestId('routing-model-CTO')).toHaveValue('gpt-6.2-astra');
      await desktop.getByTestId('nav-accounts-usage').click();
      await verifyWindowsSubsystemViews([ultraAccountEmail, proAccountEmail], [alphaLabel, betaLabel]);
      await desktop.getByTestId('nav-accounts-usage').click();
      await desktop.getByTestId('btn-usage-add-account').and(desktop.locator('[data-provider="antigravity"]')).click();
      const reopenedDialog = desktop.getByRole('dialog', { name: 'Thêm tài khoản Antigravity' });
      const reopenedBetaCard = reopenedDialog.getByTestId('wsl-environment-' + secondTestDistribution);
      await reopenedBetaCard.getByRole('button', { name: 'Gỡ khỏi Harness', exact: true }).click();
      await expect(reopenedBetaCard.getByRole('button', { name: 'Dùng tài khoản này', exact: true })).toBeVisible({ timeout: 10_000 });
      await reopenedDialog.getByRole('button', { name: 'Hủy', exact: true }).click();
      await verifyWindowsSubsystemViews([ultraAccountEmail], [alphaLabel], [proAccountEmail], [betaLabel]);
      await desktop.getByTestId('toggle-control').click();
      await verifyApprovalDecision(desktop, true);
      assert.deepEqual(desktopFailures, []);
    } finally {
      await browser?.close();
      await application?.close();
      fileSystem.rmSync(directory, { recursive: true, force: true });
    }
  });
}

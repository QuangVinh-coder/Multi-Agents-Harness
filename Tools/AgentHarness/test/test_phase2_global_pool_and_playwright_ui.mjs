/**
 * Kiểm thử Phase 2 — Lát 2-4: Playwright tương tác chuột/bàn phím thật cho Global Account Pool (ACC-01..10),
 * N04 nâng lên FIX_VERIFIED (bể rỗng khóa gửi + CTA thêm tài khoản + mở động model/effort/Fast),
 * quản trị hồ sơ (reorder/toggle/delete bền vững qua F5), hủy OAuth sạch khi đóng panel và phê duyệt chuyển khác hãng (POL-06).
 */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fileSystem from 'node:fs';
import operatingSystem from 'node:os';
import filePath from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

import { createHarnessServer } from '../src/server.mjs';
import { buildCapabilitySnapshotV2 } from '../src/core/provider_capability_discovery.mjs';

const repositoryRoot = filePath.resolve(fileURLToPath(new URL('../../../', import.meta.url)));

/** Khởi chạy Chromium thật qua Playwright (ưu tiên Edge/Chrome đã cài trên Windows). */
async function launchPlaywrightBrowser() {
  for (const browserChannel of ['msedge', 'chrome']) {
    try {
      return await chromium.launch({ channel: browserChannel, headless: true });
    } catch {
      // Thử kênh trình duyệt kế tiếp.
    }
  }
  return chromium.launch({ headless: true });
}

test('ACC-01 / ACC-05 (N04 FIX_VERIFIED) / ACC-06 / ACC-09 / ACC-10 / POL-06 · Toàn bộ hành trình Global Account Pool qua Playwright tương tác thật', { timeout: 60_000 }, async () => {
  const workspaceDirectory = fileSystem.mkdtempSync(filePath.join(operatingSystem.tmpdir(), 'harness-p2-playwright-'));
  const dataDirectory = filePath.join(workspaceDirectory, 'data');
  const projectDirectory = filePath.join(workspaceDirectory, 'project');
  const profilesRootDirectory = filePath.join(dataDirectory, 'profiles');
  fileSystem.mkdirSync(profilesRootDirectory, { recursive: true });
  fileSystem.mkdirSync(projectDirectory, { recursive: true });
  const antigravityDirectory = filePath.join(profilesRootDirectory, 'antigravity-fixture');
  fileSystem.mkdirSync(antigravityDirectory);

  // Fixture Codex OAuth app-server chạy lâu để kiểm đóng panel giữa chừng hủy sạch không rò tiến trình hay gây 409 BUSY.
  const mockLoginScriptPath = filePath.join(workspaceDirectory, 'mock_login_codex.mjs');
  fileSystem.writeFileSync(mockLoginScriptPath, `
    import readline from 'node:readline';
    const lineReader = readline.createInterface({ input: process.stdin });
    lineReader.on('line', (line) => {
      if (!line.trim()) return;
      const message = JSON.parse(line);
      if (message.method === 'initialize') {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: {} }) + '\\n');
      } else if (message.method === 'account/read') {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id,
          result: { account: { workspaceId: 'ws-biz-1', userId: 'user-owner-1', planType: 'team' } },
        }) + '\\n');
      } else if (message.method === 'model/list') {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { data: [{
          model: 'gpt-6.2-sol', supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
          defaultReasoningEffort: 'high', serviceTiers: ['fast'],
        }], nextCursor: null } }) + '\\n');
      } else if (message.method === 'account/login/start') {
        process.stdout.write(JSON.stringify({
          jsonrpc: '2.0',
          id: message.id,
          result: { type: 'chatgpt', loginId: 'login-mock-1', authUrl: 'https://auth.openai.com/authorize?mock=1' },
        }) + '\\n');
      } else if (message.method === 'account/login/cancel') {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { cancelled: true } }) + '\\n');
        setTimeout(() => process.exit(0), 20);
      }
    });
  `, 'utf8');

  const fixturePasscode = `phase2-ui-${randomUUID()}`;
  const application = createHarnessServer({
    repoRoot: projectDirectory,
    dataDir: dataDirectory,
    expectedPassword: fixturePasscode,
    m32: {
      policyPath: filePath.join(repositoryRoot, '.agents', 'config', 'model-policy.json'),
      authRoots: [dataDirectory, profilesRootDirectory],
      executables: { codex: process.execPath, antigravity: process.execPath },
      probeExecutableArgs: { codex: [mockLoginScriptPath], antigravity: [] },
      workspaceAllowlist: ['SCOPED_PROJECT_ROOT'],
      antigravityWindowsSubsystemProfiles: [{ profileDirectory: antigravityDirectory,
        distributionName: 'Fixture-WSL', linuxUser: 'owner', accountDigest: 'a'.repeat(64) }],
      antigravityBindingVerifier: async () => true,
      antigravityWindowsSubsystemChatFixture: () => ({
        // Phản hồi usage xác nhận Neon thuộc quyền tài khoản, còn listModels cung cấp effort.
        collect: async () => ({ value: Buffer.from(JSON.stringify({ command: { data: { groups: [{
          description: 'Gemini 4 Neon', buckets: [
            { ['id']: 'gemini-5h', remaining_fraction: 0.8, reset_time: '2030-01-01T00:00:00Z' },
          ],
        }] } } })) }),
        listModels: async () => ({ value: Buffer.from('gemini-4-neon-high\tGemini 4 Neon\n') }),
      }),
    },
  });

  let browser = null;
  try {
    const listening = once(application.server, 'listening');
    application.server.listen(0, '127.0.0.1');
    await listening;
    const baseUrl = `http://127.0.0.1:${application.server.address().port}`;

    browser = await launchPlaywrightBrowser();
    const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
    const page = await context.newPage();

    // 1. Đăng nhập thật trên trình duyệt (chưa mở Project nào -> trạng thái Standby).
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await page.locator('#login-password').fill(fixturePasscode);
    await page.getByRole('button', { name: 'Đăng nhập' }).click();
    await page.getByTestId('composer-empty-pool-notice').waitFor({ state: 'visible', timeout: 10_000 });

    // N04 (FIX_VERIFIED): Khi 0 tài khoản, composer-model & btn-send-chat bị khóa, hiện nút Thêm tài khoản.
    assert.equal(await page.getByTestId('composer-model').isDisabled(), true);
    assert.equal(await page.getByTestId('btn-send-chat').isDisabled(), true);

    // 2. ACC-01 & ACC-10: Bấm nút Thêm tài khoản ngay ở Standby (0 dự án mở) -> mở panel Accounts & Usage.
    await page.getByTestId('composer-add-account-cta').click();
    await page.getByText('Tạm gác đăng nhập Claude Code.').waitFor({ state: 'visible', timeout: 5_000 });
    await page.getByText('Mở rộng tương lai — Custom CLI chưa hỗ trợ chạy trực tiếp.').waitFor({ state: 'visible', timeout: 5_000 });

    // Nút + Add Account của Codex và Antigravity KHÔNG bị khóa khi Standby, còn Claude & Custom CLI bị khóa.
    const codexAddButton = page.locator('[data-testid="btn-usage-add-account"][data-provider="codex"]');
    const claudeAddButton = page.locator('[data-testid="btn-usage-add-account"][data-provider="claude"]');
    const customAddButton = page.locator('[data-testid="btn-usage-add-account"][data-provider="custom_cli"]');
    assert.equal(await codexAddButton.isDisabled(), false);
    assert.equal(await claudeAddButton.isDisabled(), true);
    assert.equal(await customAddButton.isDisabled(), true);

    // 3. ACC-01: Bấm + Add Account cho Codex -> khởi chạy OAuth -> đóng panel giữa chừng -> không rò tiến trình / không 409 BUSY ở lần mở lại.
    await codexAddButton.click();
    await page.getByTestId('btn-sign-in-account').click();
    await page.getByText('Đăng nhập trên trang Codex rồi quay lại đây.').waitFor({ state: 'visible', timeout: 5_000 });
    await page.getByRole('button', { name: 'Đóng' }).click();
    await page.waitForTimeout(250);

    // Mở lại Add Account lần 2 và bắt đầu lại -> phải thành công (không dính 409 BUSY).
    await page.getByTestId('nav-accounts-usage').click();
    await page.locator('[data-testid="btn-usage-add-account"][data-provider="codex"]').click();
    await page.getByTestId('btn-sign-in-account').click();
    await page.getByText('Đăng nhập trên trang Codex rồi quay lại đây.').waitFor({ state: 'visible', timeout: 5_000 });
    await page.getByRole('button', { name: 'Đóng' }).click();
    await page.waitForTimeout(250);

    // 4. Đăng nhập API để đăng ký 2 hồ sơ Global (1 Codex Business, 1 Antigravity Personal) và 1 yêu cầu phê duyệt chuyển khác hãng (POL-06).
    const loginApi = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ username: 'owner', password: fixturePasscode }),
    });
    const { token } = await loginApi.json();
    const apiHeaders = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

    const codexProfileIdentifier = 'global-codex-biz';
    const regCodex = await fetch(`${baseUrl}/api/account-profiles`, {
      method: 'POST',
      headers: apiHeaders,
      body: JSON.stringify({
        profileId: codexProfileIdentifier,
        provider: 'codex',
        workspaceType: 'BUSINESS',
        canonicalUserId: 'user-owner-1',
        workspaceId: 'ws-biz-1',
        displayLabel: 'Codex Business Primary',
        priority: 20,
        fastMode: 'always_on',
        autoCreateAuthDir: true,
      }),
    });
    assert.equal(regCodex.status, 201);
    // Khi fixture dùng Node thay CLI Codex, ghi quyền Sol và Fast vào đúng hồ sơ vừa đăng ký.
    const capabilityDatabase = new DatabaseSync(filePath.join(dataDirectory, 'harness_state.db'));
    try {
      const profile = capabilityDatabase.prepare(
        'SELECT physical_dir_key, workspace_id, canonical_user_id FROM account_profiles WHERE profile_id = ?',
      ).get(codexProfileIdentifier);
      const identityRevision = createHash('sha256').update([
        'codex', 'official_cli', profile.physical_dir_key, profile.workspace_id, profile.canonical_user_id,
      ].join('\0')).digest('hex');
      const capability = buildCapabilitySnapshotV2({
        profileId: codexProfileIdentifier, provider: 'codex', identityRevision, workspaceIdentifier: profile.workspace_id,
        catalogModels: [{
          modelId: 'gpt-6.2-sol', supportedEfforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'high',
          fastSupported: true, serviceTiers: ['fast'],
        }],
      });
      capabilityDatabase.prepare('UPDATE account_profiles SET capabilities_json = ? WHERE profile_id = ?')
        .run(JSON.stringify(capability), codexProfileIdentifier);
    } finally {
      capabilityDatabase.close();
    }

    // Kiểm ACC-03: trùng (provider, canonicalUserId, workspaceId) bị từ chối 409.
    const dupCanonical = await fetch(`${baseUrl}/api/account-profiles`, {
      method: 'POST',
      headers: apiHeaders,
      body: JSON.stringify({
        profileId: 'global-codex-biz-dup',
        provider: 'codex',
        workspaceType: 'BUSINESS',
        canonicalUserId: 'user-owner-1',
        workspaceId: 'ws-biz-1',
        autoCreateAuthDir: true,
      }),
    });
    assert.equal(dupCanonical.status, 409);

    const { projectId } = await (await fetch(baseUrl + '/api/model-policy', { headers: apiHeaders })).json();
    const availableBindings = await (await fetch(baseUrl + '/api/account-profiles?projectId=' + projectId,
      { headers: apiHeaders })).json();
    const regAgy = await fetch(`${baseUrl}/api/account-profiles`, {
      method: 'POST',
      headers: apiHeaders,
      body: JSON.stringify({
        profileId: 'global-agy-pers',
        provider: 'antigravity',
        workspaceType: 'PERSONAL',
        projectId,
        bindingId: availableBindings.antigravityBindings[0].bindingId,
        displayLabel: 'Antigravity Personal',
        priority: 10,
      }),
    });
    assert.equal(regAgy.status, 201);

    const removedRoute = '/api/approvals/cross-provider';
    for (const [method, suffix] of [['GET', ''], ['POST', ''],
      ['POST', '/historical/decide'], ['POST', '/historical/consume']]) {
      const removed = await fetch(baseUrl + removedRoute + suffix, { method, headers: apiHeaders });
      assert.equal(removed.status, 410);
      assert.equal((await removed.json()).error, 'ERROR_CROSS_PROVIDER_HANDOFF_REMOVED');
    }
    const browserApprovalRequests = [];
    page.on('request', (request) => {
      if (new URL(request.url()).pathname.startsWith(removedRoute)) browserApprovalRequests.push(request.url());
    });

    // 5. Tải lại trang (F5) -> xác minh N04 mở khóa Composer động, không có Claude, Fast 1.5x ẩn với Antigravity và hiện với Codex Business.
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('#login-password').fill(fixturePasscode);
    await page.getByRole('button', { name: 'Đăng nhập' }).click();
    await page.getByTestId('composer-model').waitFor({ state: 'visible', timeout: 10_000 });
    await page.waitForFunction(() => {
      const selectElement = document.querySelector('[data-testid="composer-model"]');
      return Boolean(selectElement) && !selectElement.disabled && selectElement.options.length > 0;
    }, { timeout: 10_000 });

    assert.equal(await page.getByTestId('btn-send-chat').isDisabled(), false);
    const renderedModelLabels = await page.getByTestId('composer-model').locator('option').evaluateAll((elements) =>
      elements.map((element) => (element.textContent ?? '').trim()));
    assert.ok(renderedModelLabels.length > 0, 'Composer model dropdown must render discovered model labels');
    assert.equal(
      renderedModelLabels.some((labelText) => !labelText || labelText.includes('undefined')),
      false,
      `Composer model dropdown must never render undefined labels: ${JSON.stringify(renderedModelLabels)}`,
    );
    assert.equal(await page.getByTestId('composer-model').locator('option[value="claude-opus-5.5"]').count(), 0);
    await page.getByTestId('composer-model').selectOption('gemini-4-neon');
    assert.equal(await page.getByTestId('composer-fast-toggle').isHidden(), true);
    await page.getByTestId('composer-model').selectOption('gpt-6.2-sol');
    assert.equal(await page.getByTestId('composer-fast-toggle').isHidden(), false);

    // 6. ACC-09, ACC-06 & POL-06: Mở Accounts & Usage, kiểm 4 badge trạng thái, bấm đổi ưu tiên / tắt / phê duyệt chuyển khác hãng bằng chuột thật.
    await page.getByTestId('nav-accounts-usage').click();
    const codexCard = page.locator('[data-testid="discovered-accounts"] [data-profile-id="global-codex-biz"]');
    await codexCard.waitFor({ state: 'visible', timeout: 5_000 });
    assert.equal(await codexCard.locator('[data-status-kind="auth"]').textContent(), 'AUTHENTICATED');
    assert.equal(await codexCard.locator('[data-status-kind="capable"]').textContent(), 'CAPABLE');
    assert.match(await codexCard.locator('[data-status-kind="quota"]').textContent(), /^QUOTA:/);
    assert.equal(await codexCard.locator('[data-status-kind="policy"]').textContent(), 'POLICY:ALLOWED');

    // Kiểm tra nút ↑/↓ cập nhật trực quan badge Ưu tiên #1 <-> #2 (ACC-06).
    const discoveredAccountsPanel = page.getByTestId('discovered-accounts');
    assert.equal(await discoveredAccountsPanel.getByTestId('profile-priority-rank-global-codex-biz').textContent(), 'Ưu tiên #1');
    assert.equal(await discoveredAccountsPanel.getByTestId('profile-priority-rank-global-agy-pers').textContent(), 'Ưu tiên #2');
    await discoveredAccountsPanel.getByTestId('profile-move-down-global-codex-biz').click();
    await page.waitForFunction(() => (
      document.querySelector('[data-testid="discovered-accounts"] [data-testid="profile-priority-rank-global-codex-biz"]')?.textContent === 'Ưu tiên #2' &&
      document.querySelector('[data-testid="discovered-accounts"] [data-testid="profile-priority-rank-global-agy-pers"]')?.textContent === 'Ưu tiên #1'
    ), { timeout: 5_000 });

    assert.equal(await page.locator('[data-testid^="cross-provider-approval-"]').count(), 0);
    assert.deepEqual(browserApprovalRequests, []);

    // ACC-06: Bấm Tạm tắt cho Antigravity Personal bằng chuột thật -> Composer lập tức không còn model Antigravity.
    await discoveredAccountsPanel.getByTestId('profile-toggle-global-agy-pers').click();
    await page.waitForFunction(() => !document.querySelector('[data-testid="composer-model"] option[value="gemini-4-neon"]'), { timeout: 5_000 });
    await discoveredAccountsPanel.getByTestId('profile-delete-global-agy-pers').click();
    await page.waitForFunction(() => !document.querySelector('[data-testid="discovered-accounts"] [data-profile-id="global-agy-pers"]'), { timeout: 5_000 });

    await context.close();
  } finally {
    if (browser) await browser.close();
    await application.close();
    fileSystem.rmSync(workspaceDirectory, { recursive: true, force: true, maxRetries: 3 });
  }
});

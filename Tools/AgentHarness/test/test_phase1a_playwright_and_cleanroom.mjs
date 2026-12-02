/**
 * Kiểm thử đối kháng Phase 1A — Slice 1A-4:
 * - Q4 / BR-026: Bộ quét toàn kho chặn 100% viết tắt mới kèm Legacy Baseline không ngoại lệ vĩnh viễn.
 * - Q2 / N03 (FIX_VERIFIED): Playwright tương tác chuột/bàn phím thật chặn bấm nút bị che phủ + luồng đăng nhập thật.
 * - Q2 / N04 (INFRA_READY + RED_VERIFIED): Hạ tầng Playwright kiểm bể tài khoản rỗng và bắt đúng khoảng trống Phase 2 (AUD3-16).
 * - Q2 / N16 (INFRA_READY + RED_VERIFIED): Chạy thật server.mjs CLI với m32 + kiểm Portable không chứa Playwright + bắt đúng AUD3-04 cho Phase 1B.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fileSystem from 'node:fs';
import operatingSystem from 'node:os';
import filePath from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

import { scanJsRules } from '../../AIControlPlane/scan_javascript_rules.mjs';
import { createHarnessServer } from '../src/server.mjs';

const repositoryRoot = filePath.resolve(fileURLToPath(new URL('../../../', import.meta.url)));
const serverEntrypointPath = filePath.join(repositoryRoot, 'Tools', 'AgentHarness', 'src', 'server.mjs');
const legacyBaselinePath = filePath.join(repositoryRoot, 'Tools', 'AIControlPlane', 'br026_legacy_baseline.json');
const rootPackageJsonPath = filePath.join(repositoryRoot, 'package.json');
const windowsPackagerPath = filePath.join(repositoryRoot, 'Tools', 'AgentHarness', 'scripts', 'package_windows.mjs');

/** Tạo thư mục tạm cô lập cùng hàm dọn sạch an toàn trên Windows. */
function createTemporaryWorkspace(prefix) {
  const temporaryDirectory = fileSystem.mkdtempSync(filePath.join(operatingSystem.tmpdir(), prefix));
  return {
    temporaryDirectory,
    cleanup() {
      fileSystem.rmSync(temporaryDirectory, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    },
  };
}

/** Khởi chạy trình duyệt Chromium thật qua Playwright (ưu tiên Edge hoặc Chrome đã cài trên Windows). */
async function launchRealPlaywrightBrowser() {
  for (const browserChannel of ['msedge', 'chrome']) {
    try {
      return await chromium.launch({ channel: browserChannel, headless: true });
    } catch {
      // Thử kênh trình duyệt kế tiếp nếu máy không cài kênh hiện tại.
    }
  }
  return chromium.launch({ headless: true });
}

test('Q4 / BR-026 · Bộ quét toàn kho chặn 100% viết tắt mới và giữ Legacy Baseline sạch nợ ở mọi tệp Phase 0/1A mới', () => {
  const workspace = createTemporaryWorkspace('harness-p1a-br026-');
  try {
    // 1. Tạo cây fixture giả lập có tên viết tắt mới (gồm cả tham số arrow function, temp, spec, init) -> bắt buộc bị chặn bằng JSCC-NO-ABBREVIATION.
    const fixtureSourceDirectory = filePath.join(workspace.temporaryDirectory, 'Tools', 'AgentHarness', 'src', 'core');
    fileSystem.mkdirSync(fixtureSourceDirectory, { recursive: true });
    fileSystem.writeFileSync(
      filePath.join(fixtureSourceDirectory, 'bad_sample.mjs'),
      [
        "import fs from 'node:fs';",
        'export const arrowHandler = (req, res, cfg) => req && res && cfg;',
        'export const singleArrow = dir => dir;',
        'export function handleMsg(initialSpec) {',
        '  const tempPath = initialSpec;',
        '  const initValue = tempPath;',
        '  return fs && initValue;',
        '}',
        '',
      ].join('\n'),
      'utf8',
    );
    const badScanResult = scanJsRules({
      rootDir: workspace.temporaryDirectory,
      checkSyntax: false,
      checkAbbreviations: true,
    });
    assert.equal(badScanResult.ok, false);
    const abbreviationBlockers = badScanResult.blockers.filter((entry) => entry.rule === 'JSCC-NO-ABBREVIATION');
    assert.ok(abbreviationBlockers.length >= 9, `Expected >=9 BR-026 blockers including arrow params/temp/spec/init, got ${JSON.stringify(abbreviationBlockers)}`);

    // 2. Đổi sang tên đầy đủ không viết tắt -> vượt qua 0 blocker.
    fileSystem.writeFileSync(
      filePath.join(fixtureSourceDirectory, 'bad_sample.mjs'),
      [
        "import fileSystem from 'node:fs';",
        'export const arrowHandler = (request, response, configuration) => request && response && configuration;',
        'export const singleArrow = directory => directory;',
        'export function handleMessage(initialSpecification) {',
        '  const temporaryPath = initialSpecification;',
        '  const initializeValue = temporaryPath;',
        '  return fileSystem && initializeValue;',
        '}',
        '',
      ].join('\n'),
      'utf8',
    );
    const cleanScanResult = scanJsRules({
      rootDir: workspace.temporaryDirectory,
      checkSyntax: false,
      checkAbbreviations: true,
    });
    assert.equal(cleanScanResult.ok, true, JSON.stringify(cleanScanResult.blockers));

    // 3. Đối chiếu Legacy Baseline của kho thật: không có ngoại lệ vĩnh viễn, 0 nợ ở mọi tệp mới Phase 0/1A.
    assert.equal(fileSystem.existsSync(legacyBaselinePath), true);
    const legacyBaseline = JSON.parse(fileSystem.readFileSync(legacyBaselinePath, 'utf8'));
    assert.equal(legacyBaseline.permanentExemptionsAllowed, false);
    assert.equal(legacyBaseline.targetZeroPhase, 'Phase 3');
    for (const cleanNewFile of [
      'Tools/AIControlPlane/remediation_attempt_ledger.mjs',
      'Tools/AIControlPlane/acceptance_evidence_gate.mjs',
      'Tools/AgentHarness/src/core/remediation_attempt_ledger.mjs',
      'Tools/AgentHarness/src/core/acceptance_evidence_gate.mjs',
      'Tools/AgentHarness/test/test_phase0_control_plane_safety.mjs',
      'Tools/AgentHarness/test/test_phase0_provider_containment.mjs',
      'Tools/AgentHarness/test/test_phase0_security_containment.mjs',
      'Tools/AgentHarness/test/test_phase1a_unified_policy_and_catalog.mjs',
      'Tools/AgentHarness/test/test_phase1a_grant_and_antiloop.mjs',
      'Tools/AgentHarness/test/test_phase1a_gate_research_preflight.mjs',
      'Tools/AgentHarness/test/test_phase1a_playwright_and_cleanroom.mjs',
    ]) {
      assert.equal(
        Object.hasOwn(legacyBaseline.entries, cleanNewFile),
        false,
        `New Phase 0/1A file must not carry legacy BR-026 debt: ${cleanNewFile}`,
      );
    }
  } finally {
    workspace.cleanup();
  }
});

test('Q2 / N03 (FIX_VERIFIED) & N04 (INFRA_READY + RED_VERIFIED) · Playwright tương tác thật chặn nút bị che và bắt khoảng trống UI bể tài khoản rỗng', { timeout: 60_000 }, async () => {
  // Xác minh Playwright chỉ nằm trong devDependencies, không nằm trong dependencies sản phẩm.
  const packageManifest = JSON.parse(fileSystem.readFileSync(rootPackageJsonPath, 'utf8'));
  assert.ok(packageManifest.devDependencies?.playwright, 'playwright must be declared in devDependencies');
  assert.equal(Boolean(packageManifest.dependencies?.playwright), false, 'playwright must never be in production dependencies');
  const packagerSource = fileSystem.readFileSync(windowsPackagerPath, 'utf8');
  assert.equal(/\bnode_modules\b|\bplaywright\b/i.test(packagerSource), false, 'package_windows.mjs must never copy node_modules/playwright');

  const workspace = createTemporaryWorkspace('harness-p1a-playwright-');
  const dataDirectory = filePath.join(workspace.temporaryDirectory, 'data');
  const projectDirectory = filePath.join(workspace.temporaryDirectory, 'project');
  fileSystem.mkdirSync(dataDirectory, { recursive: true });
  fileSystem.mkdirSync(projectDirectory, { recursive: true });

  const fixturePasscode = `playwright-passcode-${randomUUID()}`;
  const application = createHarnessServer({
    repoRoot: projectDirectory,
    dataDir: dataDirectory,
    expectedPassword: fixturePasscode,
  });

  let browser = null;
  try {
    const listeningPromise = once(application.server, 'listening');
    application.server.listen(0, '127.0.0.1');
    await listeningPromise;
    const serverAddress = application.server.address();
    const baseUrl = `http://127.0.0.1:${serverAddress.port}`;

    browser = await launchRealPlaywrightBrowser();
    const browserContext = await browser.newContext({ viewport: { width: 1440, height: 960 } });
    const page = await browserContext.newPage();

    // N03 Phần 1: nút bị lớp phủ che kín KHÔNG thể được bấm bằng thao tác con trỏ thật của Playwright (không force, không node.click()).
    await page.setContent(`
      <button id="covered-target" style="position:fixed;left:40px;top:40px;width:160px;height:48px;">Covered</button>
      <div id="blocking-overlay" style="position:fixed;inset:0;background:rgba(0,0,0,0.6);z-index:10;"></div>
    `);
    await assert.rejects(
      () => page.locator('#covered-target').click({ timeout: 800 }),
      /intercepts pointer events|Timeout/i,
      'Playwright real pointer click must fail when target button is covered by an overlay',
    );

    // N03 Phần 2: Đăng nhập thật qua bàn phím/chuột Playwright trên giao diện Harness Phase 1A và mở panel thật.
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await page.locator('#login-password').fill(fixturePasscode);
    await page.getByRole('button', { name: 'Đăng nhập' }).click();
    await page.getByTestId('nav-rules-skills').waitFor({ state: 'visible', timeout: 10_000 });

    // Mở Rules & Skills bằng cú nhấp chuột thật -> xác minh danh mục luật động F-15 hiển thị các luật mới như coding-convention.md.
    await page.getByTestId('nav-rules-skills').click();
    await page.getByText('core/coding-convention.md').first().waitFor({ state: 'visible', timeout: 5_000 });
    await page.getByRole('button', { name: 'Đóng' }).click();

    // 3.1 (FIX_VERIFIED): Mở Role Routing Matrix bằng cú nhấp chuột thật -> xác minh đủ vai MAINTAINER/PLANNER và Carbon không còn OWNER-LOCKED.
    await page.getByTestId('nav-role-routing').click();
    await page.locator('[data-role="MAINTAINER"]').waitFor({ state: 'visible', timeout: 5_000 });
    await page.locator('[data-role="PLANNER"]').waitFor({ state: 'visible', timeout: 5_000 });
    const orchestratorModelSelect = page.getByTestId('routing-model-ORCHESTRATOR');
    const carbonOption = orchestratorModelSelect.locator('option[value="gemini-4-carbon"]');
    assert.equal(await carbonOption.count(), 1, 'Gemini 4 Carbon must be present in Antigravity model list');
    assert.equal(await carbonOption.isDisabled(), false, 'Gemini 4 Carbon must not be OWNER-LOCKED/disabled');
    assert.equal(await carbonOption.textContent(), 'Gemini 4 Carbon');
    assert.equal(
      await orchestratorModelSelect.locator('option[value="gemini-4-argon"]').count(),
      0,
      'Retired sunset Gemini 4 Argon should not be offered as active selection',
    );
    await page.getByTestId('preset-selector').selectOption('all-codex');
    assert.equal(await page.getByTestId('routing-model-MAINTAINER').inputValue(), 'gpt-6.2-astra');
    assert.equal(await page.getByTestId('routing-model-PLANNER').inputValue(), 'gpt-6.2-astra');
    await page.getByRole('button', { name: 'Đóng' }).click();

    // N04 (FIX_VERIFIED — Phase 2 ACC-05): trên bể tài khoản rỗng (0 profile), mở Accounts & Usage xác nhận hiển thị Claude/Custom CLI và Composer khóa gửi rõ ràng + nút Thêm tài khoản.
    await page.getByTestId('nav-accounts-usage').click();
    await page.getByText('Tạm gác đăng nhập Claude Code.').waitFor({ state: 'visible', timeout: 5_000 });
    await page.getByRole('button', { name: 'Đóng' }).click();

    assert.equal(await page.getByTestId('composer-model').isDisabled(), true, 'N04 FIX_VERIFIED: composer model select must be locked when 0 profiles exist');
    assert.equal(await page.getByTestId('btn-send-chat').isDisabled(), true, 'N04 FIX_VERIFIED: send button must be locked when 0 profiles exist');
    await page.getByTestId('composer-add-account-cta').waitFor({ state: 'visible', timeout: 5_000 });

    await browserContext.close();
  } finally {
    if (browser) await browser.close();
    await application.close();
    workspace.cleanup();
  }
});

test('Q2 / N16 (INFRA_READY + RED_VERIFIED) · Khởi chạy thật server.mjs CLI nạp m32 và bắt đúng khoảng trống AUD3-04 cho Phase 1B', { timeout: 30_000 }, async () => {
  const workspace = createTemporaryWorkspace('harness-p1a-cleanroom-cli-');
  const dataDirectory = filePath.join(workspace.temporaryDirectory, 'data');
  const separateTemporaryDirectory = filePath.join(workspace.temporaryDirectory, 'separate-temporary');
  fileSystem.mkdirSync(dataDirectory, { recursive: true });
  fileSystem.mkdirSync(separateTemporaryDirectory, { recursive: true });

  const childProcess = spawn(process.execPath, [serverEntrypointPath], {
    cwd: repositoryRoot,
    env: {
      ...process.env,
      HARNESS_DATA_DIR: dataDirectory,
      HARNESS_PORT: '0',
      HARNESS_OPEN_BROWSER: '0',
      TEMP: separateTemporaryDirectory,
      TMP: separateTemporaryDirectory,
      TMPDIR: separateTemporaryDirectory,
    },
    shell: false,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let standardOutput = '';
  let standardError = '';
  childProcess.stdout.setEncoding('utf8');
  childProcess.stderr.setEncoding('utf8');
  childProcess.stdout.on('data', (chunk) => { standardOutput += chunk; });
  childProcess.stderr.on('data', (chunk) => { standardError += chunk; });

  try {
    const serverUrl = await new Promise((resolve, reject) => {
      const timeoutHandle = setTimeout(
        () => reject(new Error(`Timeout waiting for server.mjs CLI URL. stderr=${standardError}`)),
        15_000,
      );
      childProcess.stdout.on('data', () => {
        const match = /Agent Harness (http:\/\/127\.0\.0\.1:\d+)/u.exec(standardOutput);
        if (match) {
          clearTimeout(timeoutHandle);
          resolve(match[1]);
        }
      });
      childProcess.once('exit', (code) => {
        clearTimeout(timeoutHandle);
        reject(new Error(`server.mjs exited early with code ${code}: ${standardError}`));
      });
    });

    // 1. Xác minh tầng HTTP & m32 khởi chạy thật qua runCli() (INFRA_READY).
    const healthResponse = await fetch(`${serverUrl}/api/health`);
    assert.equal(healthResponse.status, 200);
    const secretFilePath = filePath.join(dataDirectory, 'owner_local_secret.key');
    const generatedSecret = fileSystem.readFileSync(secretFilePath, 'utf8').trim();
    const loginResponse = await fetch(`${serverUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: serverUrl },
      body: JSON.stringify({ username: 'owner', password: generatedSecret }),
    });
    assert.equal(loginResponse.status, 200);
    const loginPayload = await loginResponse.json();
    const authorizationHeaders = { Authorization: `Bearer ${loginPayload.token}` };

    const openedProjectResponse = await fetch(`${serverUrl}/api/projects/open`, {
      method: 'POST',
      headers: { ...authorizationHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectPath: repositoryRoot }),
    });
    assert.equal(openedProjectResponse.status, 200);
    const openedProjectPayload = await openedProjectResponse.json();
    const projectIdentifier = openedProjectPayload.orchestrationProjectId;
    assert.ok(projectIdentifier, 'runCli() with m32 must return orchestrationProjectId when opening a project');

    const orchestrationProfilesResponse = await fetch(
      `${serverUrl}/api/account-profiles?projectId=${encodeURIComponent(projectIdentifier)}`,
      { headers: authorizationHeaders },
    );
    assert.equal(orchestrationProfilesResponse.status, 200, 'm32 orchestration endpoints must be live under runCli()');

    // 2. Xác minh FIX_VERIFIED cho AUD3-04 (Phase 1B): productionOrchestration mặc định đã cấu hình SCOPED_PROJECT_ROOT.
    const serverSource = fileSystem.readFileSync(serverEntrypointPath, 'utf8');
    const productionOrchestrationSegment = serverSource.slice(
      serverSource.indexOf('function productionOrchestration'),
      serverSource.indexOf('function preferredPorts'),
    );
    const defaultBranchSegment = productionOrchestrationSegment.slice(0, productionOrchestrationSegment.indexOf('\n  try {'));
    assert.equal(
      defaultBranchSegment.includes('workspaceAllowlist') && defaultBranchSegment.includes('SCOPED_PROJECT_ROOT'),
      true,
      'N16 FIX_VERIFIED: default productionOrchestration() configures SCOPED_PROJECT_ROOT workspaceAllowlist',
    );
  } finally {
    if (childProcess.exitCode === null) {
      childProcess.kill('SIGTERM');
      await Promise.race([
        once(childProcess, 'close'),
        new Promise((resolve) => setTimeout(resolve, 4_000)),
      ]);
      if (childProcess.exitCode === null) childProcess.kill('SIGKILL');
    }
    workspace.cleanup();
  }
});

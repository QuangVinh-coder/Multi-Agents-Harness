
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fileSystem from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import os from 'node:os';
import filePath from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { buildCapabilitySnapshotV2 } from '../src/core/provider_capability_discovery.mjs';

const candidates = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
];
const browserExe = candidates.find(existsSync);
const forbidden = ['Finding F-01', 'CROSS_DOMAIN_UI_API', 'Giả lập 429',
  'Reset Cooldown', 'authorLineage', 'Mutate Diff'];
const xssText = '<img src=x onerror="window.__xss=1">';
/** Tạo bộ chọn CSS theo data-testid để thao tác CDP tìm đúng phần tử giao diện. */
const byId = id => '[data-testid="' + id + '"]';

/**
 * Tìm gốc kho Harness từ vị trí tệp test để nhập cấu hình dùng chung.
 * @returns {string} Đường dẫn đến thư mục có cấu hình model-policy.json.
 * @throws {Error} Nếu không tìm thấy gốc kho Harness.
 */
function actualRepoRoot() {
  let root = fileURLToPath(new URL('../../../', import.meta.url));
  while (!existsSync(filePath.join(root, '.agents', 'config', 'model-policy.json'))) {
    const parent = filePath.dirname(root);
    if (parent === root) throw new Error('Không tìm thấy .agents/config/model-policy.json.');
    root = parent;
  }
  return root;
}

// Nhánh ảo có thể chỉ chứa vài tệp. Phủ các tệp đó lên bản sao để kiểm đúng nội dung sẽ đi vào Portable.
async function fixtureSourceRoot(repoRoot, fixtureDir) {
  const branchRoot = filePath.resolve(fileURLToPath(new URL('../', import.meta.url)));
  const mainRoot = filePath.resolve(repoRoot, 'Tools', 'AgentHarness');
  if (branchRoot.toLowerCase() === mainRoot.toLowerCase()) return branchRoot;
  const sourceRoot = filePath.join(fixtureDir, 'portable-source');
  const sourceEntries = ['package.json', 'README.md', 'src', 'scripts'];
  await fileSystem.mkdir(sourceRoot);
  for (const name of sourceEntries) {
    await fileSystem.cp(filePath.join(mainRoot, name), filePath.join(sourceRoot, name), { recursive: true });
  }
  for (const name of sourceEntries) {
    const candidate = filePath.join(branchRoot, name);
    if (existsSync(candidate)) {
      await fileSystem.cp(candidate, filePath.join(sourceRoot, name), { recursive: true, force: true });
    }
  }
  // Lấy đúng bản dựng của ứng viên. Thiếu dist ở nhánh đang kiểm phải báo lỗi.
  await fileSystem.cp(filePath.join(branchRoot, 'frontend', 'dist'),
    filePath.join(sourceRoot, 'frontend', 'dist'), { recursive: true });
  return sourceRoot;
}

/**
 * Đọc lại đến khi có kết quả hoặc hết thời hạn chờ của test.
 * @param {Function} read Hàm đọc được gọi lại sau mỗi 50 ms.
 * @param {string} label Tên thao tác dùng trong lỗi hết giờ.
 * @param {number} timeout Thời hạn chờ tối đa, tính bằng mili giây.
 * @returns {Promise<*>} Kết quả truthy đầu tiên do read trả về.
 * @throws {AssertionError} Nếu hết thời hạn mà chưa có kết quả.
 */
async function eventually(read, label, timeout = 12_000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    const result = await read();
    if (result) return result;
    await delay(50);
  }
  assert.fail('Hết thời gian chờ ' + label);
}

/**
 * Chờ promise trong giới hạn thời gian rồi hủy bộ hẹn giờ.
 * @param {Promise<*>} promise Công việc cần chờ.
 * @param {number} ms Thời hạn tối đa, tính bằng mili giây.
 * @param {string} message Nội dung lỗi nếu hết giờ.
 * @returns {Promise<*>} Kết quả của promise khi hoàn tất trước thời hạn.
 * @throws {Error} Nếu hết giờ hoặc promise gốc thất bại.
 */
async function bounded(promise, ms, message) {
  const controller = new AbortController();
  try {
    return await Promise.race([promise, delay(ms, null, { signal: controller.signal }).then(() => {
      throw new Error(message);
    })]);
  } finally {
    controller.abort();
  }
}

class Cdp {
  /** Mở WebSocket của giao thức điều khiển trình duyệt CDP và ghép phản hồi theo yêu cầu. */
  constructor(url) {
    this.socket = new WebSocket(url);
    this.pending = new Map();
    this.nextId = 0;
    this.opened = new Promise((resolve, reject) => {
      this.socket.addEventListener('open', resolve, { once: true });
      this.socket.addEventListener('error', () => reject(new Error('Không mở được WebSocket CDP.')), { once: true });
      this.socket.addEventListener('close', () => reject(new Error('WebSocket CDP đã đóng.')), { once: true });
    });
    this.socket.addEventListener('message', event => {
      const packet = JSON.parse(event.data);
      const request = this.pending.get(packet.id);
      if (!request) return;
      this.pending.delete(packet.id);
      if (packet.error) request.reject(new Error(request.method + ' · CDP ' + packet.error.code));
      else request.resolve(packet.result);
    });
    this.socket.addEventListener('close', () => {
      for (const request of this.pending.values()) request.reject(new Error('Kết nối CDP đã đóng.'));
      this.pending.clear();
    });
  }

  /**
   * Gửi một lệnh CDP và chờ phản hồi đúng mã yêu cầu.
   * @param {string} method Tên lệnh CDP, như Runtime.evaluate.
   * @param {Object} params Dữ liệu gửi kèm lệnh.
   * @param {number} timeout Thời hạn mở kết nối và chờ phản hồi, tính bằng mili giây.
   * @returns {Promise<*>} Dữ liệu result do trình duyệt trả về.
   * @throws {Error} Nếu kết nối, lệnh CDP hoặc thời hạn chờ gặp lỗi.
   */
  async send(method, params = {}, timeout = 5000) {
    await bounded(this.opened, timeout, 'Hết thời gian mở CDP.');
    const id = ++this.nextId;
    try {
      const response = new Promise((resolve, reject) => {
        this.pending.set(id, { method, resolve, reject });
        this.socket.send(JSON.stringify({ id, method, params }));
      });
      return await bounded(response, timeout, 'CDP không phản hồi ' + method);
    } finally {
      this.pending.delete(id);
    }
  }

  /** Đóng WebSocket đang điều khiển trình duyệt. */ close() {
    this.socket.close();
  }

  /**
   * Chạy hàm trong trang rồi lấy giá trị trả về qua CDP.
   * @param {Function} fn Hàm phía trang cần thực thi.
   * @param {...*} args Giá trị JSON truyền vào hàm phía trang.
   * @returns {Promise<*>} Giá trị mà hàm phía trang trả về.
   * @throws {Error} Nếu CDP báo lỗi khi chạy hàm.
   */
  async evaluate(fn, ...args) {
    const expression = '(' + fn.toString() + ')(...' + JSON.stringify(args) + ')';
    const result = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error('Thao tác DOM qua CDP gặp lỗi.');
    return result.result.value;
  }

  /** Chạy fn trên page đến khi có kết quả truthy; args được truyền vào mỗi lượt. */
  async wait(fn, description, ...args) {
    return eventually(() => this.evaluate(fn, ...args), description);
  }

  /** Bấm phần tử nếu tìm thấy và nó không có cờ disabled hoặc hidden. */
  click(selector) {
    return this.evaluate(selector => {
      const node = document.querySelector(selector);
      if (!node || node.disabled || node.hidden) throw new Error('Nút chưa sẵn sàng');
      node.click();
    }, selector);
  }

  /** Đặt giá trị ô nhập và phát sự kiện change mà giao diện lắng nghe. */
  change(selector, value) {
    return this.evaluate((selector, value) => {
      const input = document.querySelector(selector);
      input.value = value;
      if (input.value !== value) throw new Error('Lựa chọn chưa sẵn sàng');
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }, selector, value);
  }
}

/**
 * Chờ trình duyệt mở cổng CDP rồi lấy địa chỉ WebSocket của trình duyệt và tab.
 * @param {string} userDataDir Thư mục hồ sơ chứa DevToolsActivePort.
 * @param {import('node:child_process').ChildProcess} browser Tiến trình trình duyệt cần theo dõi.
 * @returns {Promise<{browser: string, tab: string}>} Hai địa chỉ WebSocket CDP.
 * @throws {Error} Nếu trình duyệt thoát, endpoint CDP lỗi hoặc hết thời gian chờ.
 */
async function debugTargets(userDataDir, browser) {
  const portsFile = filePath.join(userDataDir, 'DevToolsActivePort');
  const port = await eventually(async () => {
    if (browser.exitCode !== null || browser.signalCode !== null) throw new Error('Trình duyệt đã thoát trước khi mở CDP.');
    try {
      const value = Number((await fileSystem.readFile(portsFile, 'utf8')).split(/\r?\n/)[0]);
      return Number.isInteger(value) && value > 0 ? value : null;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      return null;
    }
  }, 'cổng CDP thực tế');
  const debugUrl = 'http://127.0.0.1:' + port;
  /** Đọc một endpoint CDP cục bộ và trả JSON của endpoint đó. */
  async function read(url) {
    const response = await fetch(debugUrl + url, { signal: AbortSignal.timeout(3000) });
    assert.equal(response.status, 200);
    return response.json();
  }
  const version = await read('/json/version');
  const tab = await eventually(async () => (await read('/json/list')).find(item => item.type === 'page'), 'tab CDP');
  return { browser: version.webSocketDebuggerUrl, tab: tab.webSocketDebuggerUrl };
}

/**
 * Đóng trình duyệt qua CDP, rồi dừng tiến trình nếu nó chưa tự thoát.
 * @param {import('node:child_process').ChildProcess | undefined} browser Tiến trình trình duyệt nếu đã mở.
 * @param {Promise<*> | undefined} exited Promise hoàn tất khi tiến trình thoát.
 * @param {Cdp | undefined} browserCdp Kết nối CDP dùng để gửi Browser.close.
 * @returns {Promise<void>} Hoàn tất sau khi tiến trình đã đóng.
 * @throws {Error} Nếu tiến trình vẫn còn chạy sau khi buộc dừng.
 */
async function killBrowser(browser, exited, browserCdp) {
  if (!browser) return;
  try {
    if (browserCdp && browserCdp.socket.readyState === WebSocket.OPEN) {
      await browserCdp.send('Browser.close', {}, 2000).catch(() => {});
    }
  } finally {
    browserCdp?.close();
    const closed = await bounded(exited.then(() => true), 2000, 'Trình duyệt chưa thoát.').catch(() => false);
    if (!closed && browser.pid && browser.exitCode === null && browser.signalCode === null) {
      if (process.platform === 'win32') {
        spawnSync('taskkill.exe', ['/PID', String(browser.pid), '/T', '/F'],
          { shell: false, windowsHide: true, stdio: 'ignore', timeout: 5000 });
      } else {
        browser.kill('SIGKILL');
      }
      await bounded(exited, 5000, 'Cây tiến trình trình duyệt chưa thoát.');
    }
  }
}

/**
 * Dựng các dự án, tệp và tiến trình giả để kiểm tra giao diện mà không gọi dịch vụ thật.
 * @param {string} base Thư mục tạm chứa toàn bộ fixture.
 * @returns {Promise<Object>} Đường dẫn dự án cùng danh sách lệnh giả đã nhận.
 */
async function prepareFixture(base) {
  const root = filePath.join(base, 'plastic-unity');
  const git = filePath.join(base, 'git-python');
  const node = filePath.join(base, 'plain-node');
  const native = filePath.join(base, 'plain-native');
  const ux = filePath.join(base, 'ux-project');
  const auth = filePath.join(base, 'auth');
  const workerScript = filePath.join(base, 'sleep-worker.mjs');
  const probeScript = filePath.join(base, 'quota-probe.mjs');
  const release = filePath.join(base, 'release-worker');
  const keepAwakeScript = filePath.join(base, 'keep-awake-fixture.ps1');
  await Promise.all([
    '.plastic', 'ProjectSettings', '.agents/rules', '.agents/skills/sample',
  ].map(name => fileSystem.mkdir(filePath.join(root, name), { recursive: true }))
    .concat([fileSystem.mkdir(filePath.join(git, '.git'), { recursive: true }),
      fileSystem.mkdir(filePath.join(ux, '.agents', 'rules'), { recursive: true }),
      ...[node, native, auth].map(dir => fileSystem.mkdir(dir))]));
  await Promise.all([
    [filePath.join(root, 'ProjectSettings', 'ProjectVersion.txt'), 'm_EditorVersion: 6000.0.74f1'],
    [filePath.join(root, 'AGENTS.md'), '# Workspace rules'],
    [filePath.join(root, '.agents', 'rules', 'scope.md'), '# Scope'],
    [filePath.join(root, '.agents', 'skills', 'sample', 'SKILL.md'), '# Sample'],
    [filePath.join(git, '.git', 'HEAD'), 'ref: refs/heads/main\n'],
    [filePath.join(git, 'pyproject.toml'), '[project]\nname = "fixture"'],
    [filePath.join(node, 'package.json'), '{}'],
    [filePath.join(native, 'CMakeLists.txt'), 'project(Fixture)'],
    [filePath.join(ux, '.agents', 'rules', 'secure-coding.md'), '# Project rules fixture'],
    [keepAwakeScript, 'SetThreadExecutionState'],
    [workerScript, [
      'import { existsSync } from "node:fs";',
      'const release = process.argv[2];',
      'for await (const chunk of process.stdin) {}',
      'const deadline = Date.now() + 30000;',
      'await new Promise(resolve => { const timer = setInterval(() => {',
      '  if (existsSync(release) || Date.now() >= deadline) { clearInterval(timer); resolve(); }',
      '}, 30); });',
    ].join('\n')],
    [probeScript, [
      'import readline from "node:readline";',
      'const cli = readline.createInterface({ input: process.stdin });',
      'for await (const line of cli) {',
      '  const req = JSON.parse(line);',
      '  const resetsAt = Math.floor(Date.now() / 1000) + 86400;',
      '  const result = req.method === "account/read" ? { account: { id: "cdp-codex-fixture", planType: "team" } }',
      '    : req.method === "model/list" ? { data: [',
      '        { model: "gpt-6.2-sol", supportedReasoningEfforts: ["low", "medium", "high", "xhigh"],',
      '          defaultReasoningEffort: "high", serviceTiers: ["fast"] },',
      '        { model: "gpt-6.2-astra", supportedReasoningEfforts: ["low", "medium", "high", "xhigh"] }',
      '      ], nextCursor: null }',
      '    : req.method === "account/rateLimits/read" ? { rateLimits: {',
      '        primary: { usedPercent: 0, windowDurationMins: 300, resetsAt },',
      '        secondary: { usedPercent: 23, windowDurationMins: 10080, resetsAt } } } : {};',
      '  if (req.id != null) console.log(JSON.stringify({ id: req.id, result }));',
      '}',
    ].join('\n')],
  ].map(([target, value]) => fileSystem.writeFile(target, value, 'utf8')));
  return { root, git, node, native, ux, auth, workerScript, probeScript, release, keepAwakeScript,
    daemonCalls: [], awakeCalls: [], discoveryCalls: [] };
}

/**
 * Tạo server Harness với các bộ chọn và tiến trình giả, rồi khôi phục passcode môi trường.
 * @param {Function} createHarnessServer Hàm tạo server Harness.
 * @param {string} repoRoot Gốc kho dùng để đọc chính sách model.
 * @param {string} dataDir Thư mục dữ liệu của server fixture.
 * @param {Object} fixture Đường dẫn dự án và danh sách ghi nhận lời gọi giả.
 * @returns {Object} Server Harness đã nối với các fixture.
 */
function createFixtureServer(createHarnessServer, repoRoot, dataDir, fixture) {
  const prior = process.env.HARNESS_OWNER_PASSCODE;
  delete process.env.HARNESS_OWNER_PASSCODE;
  let pickCount = 0;
  let instance;
  try {
    return createHarnessServer({
      repoRoot: fixture.root, dataDir,
      userGlobalSkillsDir: null, keepAwakeScriptPath: fixture.keepAwakeScript,
      system: {
        /** Luôn trả thư mục xác thực khi tiêu đề yêu cầu. Với tiêu đề khác, chọn thư mục dự án lần đầu rồi trả null. */
        pickFolder({ title }) {
          if (title.startsWith('Thư mục xác thực')) return fixture.auth;
          return ++pickCount === 1 ? fixture.ux : null;
        },
        /** Trả địa chỉ mạng cố định để kiểm tra URL LAN và Tailscale. */
        networkInterfaces() {
          return {
            Wifi: [{ family: 'IPv4', address: '192.168.1.10', internal: false }],
            Tailscale: [{ family: 'IPv4', address: '100.80.1.2', internal: false }],
          };
        },
      },
      /** Ghi lệnh remote vào fixture và cập nhật trạng thái daemon giả. */
      remoteControlRunner(_executable, args) {
        const [, action, , , name] = args;
        fixture.daemonCalls.push(args);
        if (action === 'start') instance = name;
        if (action === 'stop') instance = undefined;
        return { status: 0, stdout: instance
          ? 'Daemon status: registered\nInstance name: ' + instance : 'Daemon status: not registered' };
      },
      /** Ghi thao tác giữ máy thức để test xác nhận start và stop. */
      keepAwakeRunner({ action }) {
        fixture.awakeCalls.push(action);
        return { ok: true };
      },
      m32: {
        policyPath: filePath.join(repoRoot, '.agents', 'config', 'model-policy.json'),
        brokerDir: filePath.join(dataDir, 'broker'),
        authRoots: [fixture.auth, dataDir],
        executables: { codex: process.execPath, agy: null, claude: null, git: null, cm: null },
        workspaceAllowlist: ['AGENTS.md'],
        probeExecutableArgs: { codex: [fixture.probeScript] },
        /** Bật tự dò cho CLI chạy bằng Node và cung cấp danh mục fixture theo đúng danh tính hồ sơ. */
        probeCodexCapabilities({ profile, identityRevision }) {
          return buildCapabilitySnapshotV2({
            profileId: profile.profileId,
            provider: 'codex',
            workspaceIdentifier: profile.workspaceId ?? null,
            identityRevision,
            catalogModels: [
              { modelId: 'gpt-6.2-sol', supportedEfforts: ['low', 'medium', 'high', 'xhigh'],
                defaultEffort: 'high', fastSupported: true, serviceTiers: ['fast'] },
              { modelId: 'gpt-6.2-astra', supportedEfforts: ['low', 'medium', 'high', 'xhigh'] },
            ],
          });
        },
        /** Phát một phần trả lời cố định để kiểm chat từ giao diện mà không dùng hạn mức thật. */
        async chatExecutor({ onOutput }) {
          onOutput('Fixture xác nhận đã nhận chat.');
          return {};
        },
        /** Trả quota Codex cố định và ghi nhận cờ làm mới của từng lần gọi. */
        discoverAccountsProbe({ forceRefresh }) {
          fixture.discoveryCalls.push(forceRefresh);
          return { codex: {
            liveVerified: true, mappedWorkspaceType: 'BUSINESS', workspaceName: 'Fixture workspace',
            primaryWindow: { usedPct: 38, windowDurationMins: 300, resetsAtIso: '2030-01-01T00:00:00.000Z' },
          } };
        },
        /** Hướng worker giả tới script chờ do fixture tạo. */
        resolveLaunchSpec({ spec }) {
          return { ...spec, args: [fixture.workerScript, fixture.release] };
        },
        /** Mô phỏng danh sách WSL2 và danh tính Antigravity cho ca kiểm DOM không mở WSL thật. */
        async executeAntigravityWindowsSubsystemCommand(_executable, argumentsList) {
          if (argumentsList[0] === '--list') {
            return { stdout: Buffer.from('  NAME             STATE     VERSION\r\n* CDP-Work-Alpha   Stopped   2\r\n  CDP-Work-Beta    Stopped   2\r\n', 'utf16le') };
          }
          const digest = argumentsList[1] === 'CDP-Work-Beta' ? 'b'.repeat(64) : 'a'.repeat(64);
          return { stdout: Buffer.from(JSON.stringify({ identity_digest: digest })) };
        },
        /** Trả quota và danh sách model Antigravity WSL cố định trong kiểm thử DOM. */
        antigravityWindowsSubsystemChatFixture() {
          return {
            async collect() {
              const buckets = [
                { ['id']: 'gemini-5h', remaining_fraction: 0.78, reset_time: '2030-01-01T00:00:00Z' },
                { ['id']: 'gemini-weekly', remaining_fraction: 0.64, reset_time: '2030-01-08T00:00:00Z' },
              ];
              const description = 'Gemini 4 Neon, Gemini 4 Carbon';
              return { value: Buffer.from(JSON.stringify({ command: { data: { groups: [{ description, buckets }] } } })) };
            },
            async listModels() {
              return { value: Buffer.from(
                'gemini-4-neon-low\tGemini 4 Neon (Low)\n' +
                'gemini-4-neon-medium\tGemini 4 Neon (Medium)\n' +
                'gemini-4-neon-high\tGemini 4 Neon (High)\n' +
                'gemini-4-carbon-high\tGemini 4 Carbon (High)\n',
              ) };
            },
          };
        },
      },
    });
  } finally {
    if (prior !== undefined) process.env.HARNESS_OWNER_PASSCODE = prior;
  }
}

/** Chờ đến khi selector khớp một phần tử trong page. */
async function domPresent(page, selector) {
  return page.wait(selector => Boolean(document.querySelector(selector)), selector, selector);
}

/** Chờ đến khi selector không còn phần tử nào trong page. */
async function domAbsent(page, selector) {
  return page.wait(selector => document.querySelector(selector) === null, 'gỡ ' + selector, selector);
}

/**
 * Điền các trường theo name rồi gửi form bằng hành vi của trình duyệt.
 * @param {Cdp} page Trang đang được điều khiển.
 * @param {string} selector Bộ chọn của form.
 * @param {Object} fields Giá trị được gán theo tên trường.
 * @returns {Promise<void>} Hoàn tất sau khi form được gửi.
 */
async function fillForm(page, selector, fields) {
  await domPresent(page, selector);
  await page.evaluate((selector, fields) => {
    const form = document.querySelector(selector);
    for (const [name, value] of Object.entries(fields)) form.elements.namedItem(name).value = value;
    form.requestSubmit();
  }, selector, fields);
}

/**
 * Ghi phản hồi của các route đã chọn mà vẫn trả body gốc cho giao diện.
 * @param {Cdp} page Trang đang được điều khiển.
 * @param {string[]} routes Các đường dẫn API cần ghi lại.
 * @returns {Promise<void>} Hoàn tất sau khi trang cài bộ ghi nhận.
 */
async function recordResponses(page, routes) {
  await page.evaluate(routes => {
    const responses = Object.fromEntries(routes.map(route => [route, []]));
    const originalFetch = window.fetch.bind(window);
    window.__cdpResponses = responses;
    /** Ghi JSON của route cần theo dõi rồi trả phản hồi gốc cho giao diện. */
    window.fetch = async (url, options) => {
      const response = await originalFetch(url, options);
      const pathname = new URL(url, location.href).pathname;
      if (!Object.hasOwn(responses, pathname)) return response;
      // Đọc bản sao để giao diện vẫn nhận được body gốc.
      const responseLog = responses[pathname];
      const method = options?.method ?? 'GET';
      const status = response.status;
      responseLog.push({ method, status, data: await response.clone().json() });
      return response;
    };
  }, routes);
}

/**
 * Đóng gói fixture thành bản Portable để ca CDP mở đúng nội dung ứng viên.
 * @param {string} sourceRoot Gốc mã nguồn dùng để đóng gói.
 * @param {string} outDir Thư mục nhận bản Portable.
 * @returns {Promise<void>} Hoàn tất sau khi gói đã được tạo.
 */
async function packagePortableFixture(sourceRoot, outDir) {
  const packager = pathToFileURL(filePath.join(sourceRoot, 'scripts', 'package_windows.mjs'));
  const { packageWindowsPortable } = await import(packager.href);
  packageWindowsPortable({ sourceRoot, outDir });
}

/** Tạo CLI thử cục bộ. Nó đọc ảnh, trả hai phần văn bản và chờ khi được dùng để kiểm Hủy. */
async function compilePortableChatFixture(directory) {
  const compiler = filePath.join(process.env.SystemRoot ?? 'C:\\Windows', 'Microsoft.NET',
    'Framework64', 'v4.0.30319', 'csc.exe');
  const source = filePath.join(directory, 'portable_chat_fixture.cs');
  const executable = filePath.join(directory, 'portable_chat_fixture.exe');
  await fileSystem.writeFile(source, String.raw`
using System;
using System.IO;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using System.Threading;

internal static class PortableChatFixture {
  // Trả danh tính và danh mục app-server khi server Portable xác minh hồ sơ fixture.
  private static int RunCapabilityProbe() {
    string line;
    while ((line = Console.ReadLine()) != null) {
      Match identifier = Regex.Match(line, @"""id""\s*:\s*(\d+)");
      if (!identifier.Success) continue;
      string result = "{}";
      if (line.Contains("\"account/read\"")) {
        result = "{\"account\":{\"id\":\"portable-codex-fixture\",\"planType\":\"team\"}}";
      } else if (line.Contains("\"model/list\"")) {
        result = "{\"data\":[{\"model\":\"gpt-6.2-sol\",\"supportedReasoningEfforts\":[{\"reasoningEffort\":\"high\"}]}],\"nextCursor\":null}";
      }
      Console.WriteLine("{\"jsonrpc\":\"2.0\",\"id\":" + identifier.Groups[1].Value + ",\"result\":" + result + "}");
      Console.Out.Flush();
    }
    return 0;
  }

  // Giữ cùng mã item để parser ghép hai phần và đối chiếu với nội dung khi hoàn tất.
  private static void WriteAgentMessageEvent(string eventType, string textProperty, string text) {
    string escapedText = text.Replace("\\", "\\\\").Replace("\"", "\\\"").Replace("\r", "\\r").Replace("\n", "\\n");
    Console.WriteLine("{\"type\":\"" + eventType + "\",\"item\":{\"id\":\"item_0\",\"type\":\"agent_message\",\"" +
      textProperty + "\":\"" + escapedText + "\"}}");
  }

  private static int Main(string[] arguments) {
    if (Array.IndexOf(arguments, "app-server") >= 0) return RunCapabilityProbe();
    bool jsonOutput = Array.IndexOf(arguments, "--json") >= 0;
    string prompt = Console.In.ReadToEnd();
    int imageArgument = Array.IndexOf(arguments, "--image");
    string imageDigest = "NO_IMAGE";
    if (imageArgument >= 0) {
      using (SHA256 digest = SHA256.Create()) {
        imageDigest = BitConverter.ToString(digest.ComputeHash(File.ReadAllBytes(arguments[imageArgument + 1]))).Replace("-", "");
      }
    }
    string firstText = "PORTABLE_CHAT_FIRST " + imageDigest;
    if (jsonOutput) {
      Console.WriteLine("{\"type\":\"turn.started\"}");
      WriteAgentMessageEvent("item.updated", "text_delta", firstText);
      Console.Out.Flush();
    } else {
      Console.WriteLine(firstText);
      Console.WriteLine();
    }
    if (prompt.Contains("PORTABLE_CHAT_WAIT")) Thread.Sleep(120000);
    else {
      string release = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "portable_chat_release.txt");
      int checks = 0;
      while (checks++ < 240 && !File.Exists(release)) Thread.Sleep(50);
    }
    string codeFence = new String((char)96, 3);
    string fencedBlock = codeFence + "html" + Environment.NewLine +
      "<img src=x onerror=alert(1)>" + Environment.NewLine + codeFence;
    if (jsonOutput) {
      string secondDelta = Environment.NewLine + Environment.NewLine + fencedBlock;
      WriteAgentMessageEvent("item.updated", "text_delta", secondDelta);
      WriteAgentMessageEvent("item.completed", "text", firstText + secondDelta);
      Console.WriteLine("{\"type\":\"turn.completed\",\"usage\":{\"input_tokens\":0,\"cached_input_tokens\":0,\"output_tokens\":0}}");
    } else {
      Console.WriteLine(fencedBlock);
    }
    return 0;
  }
}

`, 'utf8');
  const result = spawnSync(compiler, ['/nologo', '/target:exe', '/out:' + executable, source],
    { windowsHide: true, encoding: 'utf8', timeout: 15_000 });
  assert.equal(result.status, 0, result.error?.message ?? result.stderr ?? result.stdout);
  return executable;
}

/** Cho Company tạo biên nhận tích hợp thật trong dự án thử, với khóa thử đọc qua stdin. */
function portableCompanyCommand({ projectDirectory, modulePath, branch }, command, argumentsList, credential) {
  const runner = `
import { pathToFileURL } from 'node:url';
const [modulePath, branch, command, ...parameters] = process.argv.slice(1);
const { companyCommand, withWriterLock } = await import(pathToFileURL(modulePath));
const taskRel = 'agents/branches/feature/lane2-m4-browser-diff';
const agentModelEffort = 'codex-gpt-6-luna-max';
const info = { rel: branch, taskRel, type: 'feature', laneTask: 'lane2-m4-browser-diff', agentModelEffort,
  baseModelEffort: agentModelEffort, workerSlot: null };
process.stdout.write(JSON.stringify(await withWriterLock(() => companyCommand(command, info, parameters))));
`;
  const environment = { ...process.env };
  delete environment.COMPANY_CREDENTIAL_FILE;
  const result = spawnSync(process.execPath, ['--input-type=module', '--eval', runner, '--', modulePath, branch,
    command, ...argumentsList], { cwd: projectDirectory, env: environment, input: credential, encoding: 'utf8',
    windowsHide: true, timeout: 35_000 });
  assert.equal(result.status, 0, result.error?.message ?? result.stderr);
  return JSON.parse(result.stdout);
}

/**
 * Kiểm tra DOM không lộ chuỗi fixture cấm và không hiện nút Lanes.
 * @param {Cdp} page Trang cần kiểm tra.
 * @returns {Promise<void>} Hoàn tất khi cả hai khẳng định đều đạt.
 * @throws {AssertionError} Nếu nội dung cấm hoặc nút Lanes xuất hiện.
 */
async function assertCleanDom(page) {
  const leaked = await page.evaluate(strings => {
    const markup = new XMLSerializer().serializeToString(document.body);
    return strings.filter(text => document.body.innerText.includes(text) || markup.includes(text));
  }, forbidden);
  assert.deepEqual(leaked, []);
  assert.equal(await page.evaluate(() => [...document.querySelectorAll('nav button')]
    .some(button => button.textContent.trim() === 'Lanes')), false);
}

test('Ca 20b · Kiểm DOM thật của Agent Harness qua CDP native', { timeout: 150_000 }, async t => {
  if (!browserExe) {
    t.skip('Không tìm thấy msedge.exe hoặc chrome.exe tại các đường dẫn Windows hỗ trợ.');
    return;
  }
  const repoRoot = actualRepoRoot();
  let tmpUserDataDir, tmpDataDir, fixture, app, browser, exited, browserCdp, page, workerPid;
  let url, bearer, projectId;
  const streams = [];
  let conflictDecision;
  let steeringCall;
  const cleanupErrors = [];

  /**
   * Gọi API Harness bằng Bearer token và xác nhận phản hồi thành công.
   * @param {string} route Đường dẫn API tương đối.
   * @param {*} body Nội dung POST, hoặc undefined để gửi GET.
   * @returns {Promise<Object>} JSON phản hồi của Harness.
   * @throws {Error} Nếu yêu cầu lỗi hoặc phản hồi không báo thành công.
   */
  async function api(route, body) {
    const response = await fetch(url + route, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: bearer, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(12_000),
    });
    const payload = await response.json();
    assert.ok(response.ok && payload.ok, route + ' · HTTP ' + response.status + ' · ' + (payload.error ?? ''));
    return payload;
  }

  /** Chạy bước dọn dẹp và giữ lỗi để báo sau khi đã thử dọn tài nguyên khác. */
  async function cleanup(action) {
    try { await action(); } catch (error) { cleanupErrors.push(error); }
  }

  /**
   * Tạo project ID từ đường dẫn thật theo cùng quy tắc của server.
   * @param {string} dir Thư mục dự án trong fixture.
   * @returns {Promise<string>} Giá trị SHA-256 dùng làm project ID.
   */
  async function fixtureProjectId(dir) {
    const physical = await fileSystem.realpath(dir);
    return createHash('sha256').update(process.platform === 'win32' ? physical.toLowerCase() : physical).digest('hex');
  }

  /** Chọn dự án trong sidebar bằng tên thư mục. */
  async function selectSidebarProject(dir) {
    await page.evaluate(name => [...document.querySelectorAll('.project-button')]
      .find(button => button.textContent === name).click(), filePath.basename(dir));
  }

  /** Tìm SSE đã xác thực, còn mở và thuộc dự án trong phần danh sách sau after. */
  function openStreamFor(id, after = 0) {
    return streams.slice(after).find(stream => stream.open && stream.authenticated &&
      stream.url.searchParams.get('projectId') === id);
  }

  try {
    tmpUserDataDir = await fileSystem.mkdtemp(filePath.join(os.tmpdir(), 'harness-cdp-profile-'));
    tmpDataDir = await fileSystem.mkdtemp(filePath.join(os.tmpdir(), 'harness-cdp-data-'));
    fixture = await prepareFixture(tmpDataDir);
    const sourceRoot = await fixtureSourceRoot(repoRoot, tmpDataDir);
    const { createHarnessServer } = await import(pathToFileURL(filePath.join(sourceRoot, 'src', 'server.mjs')).href);
    const runtime = filePath.join(tmpDataDir, 'runtime');
    app = createFixtureServer(createHarnessServer, repoRoot, runtime, fixture);
    app.server.prependListener('request', (request, response) => {
      const target = new URL(request.url, 'http://127.0.0.1');
      if (target.pathname === '/api/events/stream') {
        const auth = request.headers.authorization ?? '';
        const stream = { url: target, authenticated: /^Bearer \S+$/.test(auth), open: true, response,
          cursor: request.headers['last-event-id'] };
        streams.push(stream);
        bearer = auth;
        projectId = target.searchParams.get('projectId');
        response.once('close', () => { stream.open = false; });
      } else if (target.pathname === '/api/steering/resolve' || target.pathname === '/api/steering') {
        let text = '';
        request.on('data', chunk => { text += chunk.toString('utf8'); });
        response.once('finish', () => {
          if (target.pathname.endsWith('/resolve')) {
            conflictDecision = { decision: JSON.parse(text).decision, status: response.statusCode };
          } else {
            steeringCall = { body: JSON.parse(text), status: response.statusCode };
          }
        });
      }
    });
    app.server.listen(0, '127.0.0.1');
    await once(app.server, 'listening');
    url = 'http://127.0.0.1:' + app.server.address().port;
    for (const staticPath of ['/', '/index.html', '/app.js', '/styles.css']) {
      const response = await fetch(url + staticPath, { signal: AbortSignal.timeout(4000) });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff');
      await response.body.cancel();
    }

    browser = spawn(browserExe, [
      '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
      '--disable-extensions', '--remote-debugging-port=0', '--remote-allow-origins=*',
      '--remote-debugging-address=127.0.0.1', '--window-size=1440,960',
      '--user-data-dir=' + tmpUserDataDir, 'about:blank',
    ], { shell: false, windowsHide: true, stdio: 'ignore' });
    exited = new Promise(resolve => {
      browser.once('exit', resolve);
      browser.once('error', resolve);
    });
    const targets = await Promise.race([
      debugTargets(tmpUserDataDir, browser),
      exited.then(() => { throw new Error('Trình duyệt thoát trước khi CDP sẵn sàng.'); }),
    ]);
    browserCdp = new Cdp(targets.browser);
    await bounded(browserCdp.opened, 5000, 'Không kết nối được CDP của trình duyệt.');
    page = new Cdp(targets.tab);
    await page.send('Page.navigate', { url: url + '/' });

    await t.test('Ca 20b.1 · Đăng nhập bằng khóa cục bộ và kiểm DOM mặc định', async () => {
      await domPresent(page, '#login-form');
      await assertCleanDom(page);
      const passcode = (await fileSystem.readFile(filePath.join(runtime, 'owner_local_secret.key'), 'utf8')).trim();
      assert.ok(passcode.length > 0);
      await page.evaluate(() => document.querySelector('#login-password').focus());
      await page.send('Input.insertText', { text: passcode });
      await page.click('#login-form button[type=submit]');
      await domPresent(page, byId('chat-composer'));
      await assertCleanDom(page);
      assert.equal(await page.evaluate(selector => document.querySelector(selector).getAttribute('aria-expanded'),
        byId('btn-toggle-dev-drawer')), 'false');
      await domAbsent(page, byId('dev-audit-drawer'));
      await domAbsent(page, byId('lanes-realtime-strip'));
      await page.click(byId('btn-toggle-dev-drawer'));
      await domPresent(page, byId('dev-audit-drawer'));
      await page.click(byId('btn-toggle-dev-drawer'));
      await domAbsent(page, byId('dev-audit-drawer'));
      await assertCleanDom(page);
    });

    await t.test('Ca 20b.2 · Mode, Model, Effort động theo Global Account Pool và Fast chỉ hiện với Codex', async () => {
      /** Trả danh sách cặp value và nhãn đang có trong một select. */
      async function choices(id) {
        return page.evaluate(selector => [...document.querySelector(selector).options]
          .map(option => [option.value, option.textContent]), byId(id));
      }
      assert.deepEqual(await choices('composer-mode'), [['auto_orchestrate', 'Auto-Orchestrate'],
        ['plan_only', 'Plan Only'], ['workspace_write', 'Workspace Write']]);
      // Khi chưa có tài khoản nào (0 profile), bộ chọn model và nút gửi bị khóa rõ ràng (ACC-05 / N04).
      assert.equal(await page.evaluate(selector => document.querySelector(selector).disabled, byId('composer-model')), true);
      assert.equal(await page.evaluate(selector => document.querySelector(selector).disabled, byId('btn-send-chat')), true);

      // Đăng ký 1 hồ sơ Antigravity qua WSL2 binding xác minh (POL-03) và 1 hồ sơ Codex Business (ACC-05 / ACC-10).
      const boundPreview = await api('/api/account-profiles/antigravity/wsl-bindings', {
        distributionName: 'CDP-Work-Alpha', linuxUser: 'owner', label: 'cdp-preview-agy',
      });
      await api('/api/account-profiles', {
        profileId: 'cdp-preview-codex', provider: 'codex', autoCreateAuthDir: true, workspaceType: 'BUSINESS',
      });
      await page.click(byId('nav-accounts-usage'));
      await page.wait(selector => {
        const element = document.querySelector(selector);
        return Boolean(element) && !element.disabled && element.options.length > 0;
      }, 'nạp danh sách model động sau khi có tài khoản', byId('composer-model'));
      await page.click(byId('nav-accounts-usage'));

      const model = byId('composer-model');
      const fast = byId('composer-fast-toggle');
      assert.equal(await page.evaluate(selector =>
        Boolean(document.querySelector(selector + ' option[value="claude-opus-5.5"]')), model), false);
      await page.change(model, 'gemini-4-neon');
      assert.equal(await page.evaluate(selector => document.querySelector(selector).hidden, fast), true);
      await page.change(model, 'gpt-6.2-sol');
      assert.deepEqual(await page.evaluate(selector => {
        const toggle = document.querySelector(selector);
        return [toggle.hidden, toggle.disabled, toggle.getAttribute('aria-pressed')];
      }, fast), [false, false, 'false']);
      for (const pressed of ['true', 'false']) {
        await page.click(fast);
        assert.equal(await page.evaluate(selector => document.querySelector(selector).getAttribute('aria-pressed'), fast), pressed);
      }
      for (const effort of ['low', 'xhigh']) {
        await page.change(byId('composer-effort'), effort);
        assert.equal(await page.evaluate(selector => document.querySelector(selector).value, model), 'gpt-6.2-sol');
      }
      assert.equal(await page.evaluate(selector => {
        const carbon = document.querySelector(selector + ' option[value="gemini-4-carbon"]');
        return Boolean(carbon) && !carbon.disabled && !carbon.textContent.includes('OWNER-LOCKED');
      }, model), true);
      await api('/api/account-profiles/delete', { profileId: 'cdp-preview-codex' });
      const unbindPreview = await fetch(url + '/api/account-profiles/antigravity/wsl-bindings/' + boundPreview.bindingId, {
        method: 'DELETE', headers: { Authorization: bearer }, signal: AbortSignal.timeout(12_000),
      });
      assert.equal(unbindPreview.status, 200);
      await page.click(byId('nav-accounts-usage'));
      await page.wait(selector => document.querySelector(selector)?.disabled === true, 'khóa lại composer khi xóa tài khoản thử', byId('composer-model'));
      await page.click(byId('nav-accounts-usage'));
    });


    await t.test('Ca 20b.3 · Preset động, dự án đa VCS/stack và profile Codex', async () => {
      await eventually(() => streams[0]?.authenticated, 'SSE đã xác thực');
      const livePolicy = await api('/api/model-policy');

      const sidebar = byId('sidebar-projects');
      /** Chờ dự án hiển thị đúng badge VCS và stack mà fixture mong đợi. */
      async function checkBadges(name, vcs, stack) {
        await page.wait((sidebar, name, vcs, stack) => {
          const project = [...document.querySelectorAll(sidebar + ' .project-list > li')].find(item =>
            item.querySelector('.project-button').textContent === name);
          if (!project) return false;
          const badges = [...project.querySelectorAll('.project-badges .badge')].map(badge => badge.textContent);
          return badges.includes(vcs) && badges.includes(stack);
        }, name + ' có đúng hai badge', sidebar, name, vcs, stack);
      }
      await checkBadges(filePath.basename(fixture.root), 'Plastic', 'Unity');
      await page.click(byId('nav-rules-skills'));
      await page.wait(() => {
        const text = document.querySelector('[aria-label="Rules & Skills"]')?.textContent ?? '';
        return text.includes('AGENTS.md · Đã phát hiện') && text.includes('.agents/rules/scope.md') &&
          text.includes('.agents/skills/sample/SKILL.md');
      }, 'Rules & Skills của dự án');
      await page.click(byId('nav-rules-skills'));
      for (const [dir, vcs, stack] of [[fixture.git, 'Git', 'Python'], [fixture.node, 'Plain', 'Node'], [fixture.native, 'Plain', 'Native']]) {
        await page.click(sidebar + ' .outline');
        await fillForm(page, byId('form-open-project'), { projectPath: dir });
        await checkBadges(filePath.basename(dir), vcs, stack);
        await domAbsent(page, byId('form-open-project'));
      }
      await eventually(() => streams[0].open === false, 'hủy SSE của dự án trước');
      const nativeId = await fixtureProjectId(fixture.native);
      const rootId = await fixtureProjectId(fixture.root);
      assert.equal(livePolicy.projectId, rootId);
      await eventually(() => openStreamFor(nativeId, 1), 'SSE mới của dự án Native');
      await page.wait(() => document.querySelector('.connection').textContent === 'Live', 'Native kết nối Live');
      assert.equal((await api('/api/model-policy')).projectId, nativeId);

      const streamCount = streams.length;
      await selectSidebarProject(fixture.root);
      await eventually(() => openStreamFor(rootId, streamCount), 'SSE kết nối lại về dự án gốc');
      await page.wait(() => document.querySelector('.connection').textContent === 'Live', 'dự án gốc kết nối Live');
      assert.equal((await api('/api/model-policy')).projectId, rootId);
      const addAccount = byId('btn-add-account');
      await page.wait(selector => document.querySelector(selector)?.disabled === false, '+ Add account khả dụng', addAccount);
      const accountPanel = byId('account-quota-panel');
      const before = await page.evaluate(selector => document.querySelector(selector).textContent, accountPanel);
      assert.doesNotMatch(before, /@|acc1-business|acc1-personal/);
      await page.click(addAccount + '[data-provider="codex"]');
      await domPresent(page, byId('btn-sign-in-account'));
      await page.click('.panel-heading button');
      // Ca đổi dự án cần một hồ sơ sẵn. Đăng nhập OAuth được kiểm riêng bằng app-server mô phỏng.
      await api('/api/account-profiles', {
        projectId: rootId, profileId: 'cdp-codex', authDir: fixture.auth,
        provider: 'codex', workspaceType: 'BUSINESS', fastMode: 'auto_promo',
      });
      await domPresent(page, byId('profile-fast-mode'));
      assert.deepEqual(await page.evaluate(selector => {
        const select = document.querySelector(selector);
        return [select.value, [...select.options].map(option => option.value)];
      }, byId('profile-fast-mode')), ['auto_promo', ['auto_promo', 'always_on', 'off']]);
      assert.match(await page.evaluate(selector => document.querySelector(selector).textContent, accountPanel), /cdp-codex/);
      const accounts = await api('/api/account-profiles?projectId=' + rootId);
      assert.ok(accounts.profiles.some(profile => profile.profileId === 'cdp-codex' && profile.projectId === rootId &&
        profile.workspaceType === 'BUSINESS' && profile.fastMode === 'auto_promo'));
      await page.evaluate(selector => [...document.querySelectorAll(selector + ' button')]
        .find(button => button.textContent === 'Làm mới').click(), accountPanel);
      await page.wait(selector => {
        const progress = [...document.querySelectorAll(selector + ' progress')];
        return progress.length === 2 && progress[0].value === 0 && progress[1].value === 23;
      }, 'quota 5h/7d live đã hiển thị', accountPanel);

      // Danh sách effort của Astra được lấy từ hồ sơ Codex vừa làm mới.
      await page.click(byId('nav-role-routing'));
      const selector = byId('preset-selector');
      const presetIds = await page.evaluate(selector =>
        [...document.querySelector(selector).options].map(option => option.value), selector);
      assert.deepEqual(presetIds, [...Object.keys(livePolicy.presets), 'custom']);
      for (const id of ['harness-default', 'claude-codex-hybrid', 'all-codex', 'all-claude']) assert.ok(presetIds.includes(id));
      await page.change(selector, 'all-codex');
      assert.equal(await page.evaluate(selector => document.querySelector(selector).value,
        byId('routing-model-ORCHESTRATOR')), 'gpt-6.2-astra');
      await page.change('[aria-label="Orchestrator Effort"]', 'xhigh');
      assert.equal(await page.evaluate(selector => document.querySelector(selector).value, selector), 'custom');
      await page.click(byId('nav-role-routing'));
    });

    await t.test('EC-MVC-06 · Đổi dự án hủy request cũ và tiếp nhận SSE của dự án mới', async () => {
      const rootId = await fixtureProjectId(fixture.root);
      const nativeId = await fixtureProjectId(fixture.native);
      const streamA = await eventually(() => openStreamFor(rootId), 'SSE dự án A đang mở');
      const accountPanel = byId('account-quota-panel');
      const streamCount = streams.length;
      // Giữ body của phản hồi A ngay cả khi fetch đã nhận header. Sau khi abort vẫn trả dữ liệu cũ để kiểm tra chốt sau await.
      await page.evaluate(projectId => {
        const originalFetch = window.fetch;
        const fixture = window.__cdpDelayedUsage = { originalFetch };
        const gate = Promise.withResolvers();
        fixture.release = gate.resolve;
        /** Giữ JSON của request usage này để test phản hồi đến sau khi đổi dự án. */
        window.fetch = async (input, options) => {
          const url = new URL(input, location.href);
          if (url.pathname !== '/api/account-profiles/usage' || url.searchParams.get('projectId') !== projectId) {
            return originalFetch(input, options);
          }
          const response = await originalFetch(input, options);
          return {
            ok: response.ok, status: response.status,
            /** Ghi nhận lúc body bắt đầu chờ và chỉ trả dữ liệu sau khi test mở gate. */
            async json() {
              const data = await response.json();
              fixture.signal = options?.signal;
              fixture.waiting = true;
              await gate.promise;
              fixture.delivered = true;
              return data;
            },
          };
        };
      }, rootId);
      try {
        await page.evaluate(selector => [...document.querySelectorAll(selector + ' button')]
          .find(button => button.textContent === 'Làm mới').click(), accountPanel);
        await page.wait(() => window.__cdpDelayedUsage.waiting, 'request usage của A đang chờ dữ liệu');
        await selectSidebarProject(fixture.native);
        await eventually(() => !streamA.open, 'SSE A đóng khi rebind');
        const streamB = await eventually(() => openStreamFor(nativeId, streamCount), 'SSE B mở sau rebind');
        assert.equal(streamB.cursor, undefined);
        await page.wait(() => document.querySelector('.connection').textContent === 'Live', 'SSE B Live');
        assert.equal(await page.evaluate(() => window.__cdpDelayedUsage.signal?.aborted), true);

        const profileId = 'cdp-native-sse';
        const result = await api('/api/account-profiles', {
          projectId: nativeId, profileId, provider: 'codex', autoCreateAuthDir: true, workspaceType: 'BUSINESS',
        });
        assert.equal(result.profile.projectId, nativeId);
        await page.wait((selector, name) => document.querySelector(selector).textContent.includes(name),
          'sự kiện đăng ký profile của B cập nhật DOM', accountPanel, profileId);
        const before = await page.evaluate(selector => document.querySelector(selector).textContent, accountPanel);
        assert.match(before, /cdp-codex/);
        await page.evaluate(() => window.__cdpDelayedUsage.release());
        await page.wait(() => window.__cdpDelayedUsage.delivered, 'phản hồi trễ của A đã về');
        assert.equal(await page.evaluate(selector => document.querySelector(selector).textContent, accountPanel), before);

        const after = streams.length;
        await selectSidebarProject(fixture.root);
        await eventually(() => openStreamFor(rootId, after), 'SSE kết nối lại về A');
        await page.wait(selector => document.querySelector(selector).textContent.includes('cdp-codex'),
          'nạp lại profile A', accountPanel);
      } finally {
        await page.evaluate(() => {
          const fixture = window.__cdpDelayedUsage;
          fixture.release();
          window.fetch = fixture.originalFetch;
          delete window.__cdpDelayedUsage;
        });
      }
    });

    await t.test('Ca 20b.4 · Chat text an toàn, SSE worker và hai nút xử lý xung đột', async () => {
      const chat = byId('chat-stream');
      const sendRoute = '/api/chat/stream';
      await recordResponses(page, [sendRoute, '/api/orchestration/status']);
      await page.wait(() => document.querySelector('.connection').textContent === 'Live', 'trạng thái Live');
      const liveStream = streams.findLast(stream => stream.authenticated && stream.open);
      assert.ok(liveStream);
      liveStream.response.destroy();
      await eventually(() => streams.some(stream => stream !== liveStream && stream.authenticated &&
        stream.open && stream.cursor), 'SSE kết nối lại với Last-Event-ID');
      await page.wait(() => document.querySelector('.connection').textContent === 'Live', 'khôi phục Live');
      await domAbsent(page, byId('lanes-realtime-strip'));
      const fastToggle = byId('composer-fast-toggle');
      await page.change(byId('composer-mode'), 'plan_only');
      await page.change(byId('composer-model'), 'gpt-6.2-sol');
      await page.change(byId('composer-effort'), 'high');
      await page.click(fastToggle);
      assert.equal(await page.evaluate(selector => document.querySelector(selector).getAttribute('aria-pressed'),
        fastToggle), 'true');
      await page.evaluate(text => {
        const input = document.querySelector('#composer-prompt');
        input.value = text;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      }, xssText);
      const firstChatResponse = await page.wait(route => window.__cdpResponses[route][0], 'máy chủ nhận yêu cầu chat', sendRoute);
      assert.equal(firstChatResponse.status, 202, firstChatResponse.data.error ?? 'HTTP chat');
      await page.wait(selector => document.querySelector(selector).innerText.includes('Fixture xác nhận đã nhận chat.'), 'kết quả gửi chat', chat);
      const safe = await page.evaluate((selector, text) => {
        const stream = document.querySelector(selector);
        return stream.innerText.includes(text) && !stream.querySelector('img') && window.__xss === undefined;
      }, chat, xssText);
      assert.equal(safe, true);
      const chatResponse = await page.evaluate(route => window.__cdpResponses[route].find(response => response.status === 202), sendRoute);
      assert.ok(chatResponse?.data.runId);
      await page.wait(selector => document.querySelector(selector)?.disabled === false,
        'luồng chat đã hoàn tất', byId('btn-send-chat'));
      assert.ok(streams.some(stream => stream.authenticated && stream.open));
      for (const stream of streams) {
        assert.deepEqual([...stream.url.searchParams.keys()], ['projectId']);
        assert.equal(stream.url.href.includes(bearer.slice(7)), false);
      }
      const resourceHasSecret = await page.evaluate(secret => performance.getEntriesByType('resource').some(entry =>
        entry.name.includes(secret)), bearer.slice(7));
      assert.equal(resourceHasSecret, false);

      const current = await api('/api/state');
      const task = current.tasks.find(item => item.title === xssText.slice(0, 90));
      assert.ok(task);
      assert.equal(task.taskId, chatResponse.data.taskId);
      assert.equal(task.prompt, xssText);
      const generation = { orchestratorGeneration: 0 };
      const active = await api('/api/orchestration/start', { ...generation, projectId, profileId: 'cdp-codex' });
      assert.equal(active.supervisorState, 'ACTIVE');
      const slot = { role: 'EXECUTOR', model: 'gpt-6.2-sol', effort: 'high' };
      const { grant } = await api('/api/orchestration/grants', {
        taskId: task.taskId, ownerApprovalOlId: 'OL-cdp-fixture', slots: [{ ...slot, provider: 'codex', workerCount: 1 }],
      });
      const laneId = 'cdp-worker';
      const { run } = await api('/api/workers/dispatch', {
        ...generation, ...slot, requestId: 'cdp-dispatch', taskId: task.taskId,
        laneId, grantId: grant.grantId, profileId: 'cdp-codex',
      });
      workerPid = run.pid;
      assert.equal(run.state, 'RUNNING');
      const strip = byId('lanes-realtime-strip');
      await page.wait(selector => document.querySelector(selector)?.textContent.includes('cdp-worker · RUNNING'),
        'worker RUNNING qua SSE', strip);
      await api('/api/account-profiles/antigravity/wsl-bindings', {
        distributionName: 'CDP-Work-Beta', linuxUser: 'owner', label: 'cdp-agy-fast-check',
      });
      await page.wait(selector => Boolean(document.querySelector(selector + ' option[value="gemini-4-neon"]')),
        'model Antigravity động hiện trong composer', byId('composer-model'));
      await page.change(byId('composer-mode'), 'auto_orchestrate');
      await page.change(byId('composer-model'), 'gemini-4-neon');
      await page.change(byId('composer-effort'), 'low');
      assert.deepEqual(await page.evaluate(selector => {
        const toggle = document.querySelector(selector);
        return [toggle.hidden, toggle.getAttribute('aria-pressed')];
      }, fastToggle), [true, 'false']);
      const steeringText = 'Bổ sung yêu cầu kiểm tra.';
      await page.change(byId('composer-model'), 'gpt-6.2-sol');
      await page.change(byId('composer-effort'), 'high');
      await page.click(fastToggle); assert.equal(await page.evaluate(selector => document.querySelector(selector).getAttribute('aria-pressed'), fastToggle), 'true');
      const steeringBody = '[orchestrator mode=auto_orchestrate model=gpt-6.2-sol effort=high fast=on]\n' + steeringText;
      await page.evaluate(value => {
        const text = document.querySelector('#composer-prompt');
        text.value = value;
        text.dispatchEvent(new Event('input', { bubbles: true }));
      }, steeringText);
      await page.click(byId('btn-send-chat'));
      const routed = await page.wait(route => window.__cdpResponses[route].find(response => response.status === 201),
        'chat đã gửi đến Điều phối viên', sendRoute);
      assert.equal(routed.data.route, 'steering');
      assert.equal(routed.data.message.taskId, task.taskId);
      assert.equal(routed.data.message.body, steeringBody);
      const steeringRequestId = routed.data.message.dataPayload.chatRequestId;
      await page.wait((selector, text) => document.querySelector(selector)?.textContent.includes(text),
        'hiện lời Owner trong phiên chat', chat, steeringText);
      const after = await api('/api/orchestration/status?projectId=' + projectId);
      assert.equal(after.supervisorState, 'ACTIVE');
      assert.ok(after.workers.some(worker => worker.runId === run.runId && worker.pid === workerPid && worker.state === 'RUNNING'));
      const queued = after.steering.find(item => item.requestId === steeringRequestId);
      assert.equal(queued?.taskId, task.taskId);
      assert.equal(queued.state, 'PENDING');

      const conflict = await api('/api/steering', {
        ...generation, requestId: 'cdp-conflict', taskId: task.taskId,
        kind: 'SCOPE_CONFLICT', laneIds: [laneId], body: 'Hướng mới đụng phạm vi worker.',
      });
      assert.equal(conflict.state, 'AWAITING_OWNER');
      const banner = byId('scope-conflict-banner');
      await domPresent(page, banner);
      await page.wait(() => /^\(\d+\) SCOPE_CONFLICT · Agent Harness$/.test(document.title), 'badge tab khi xung đột');
      assert.deepEqual(await page.evaluate(selector => [...document.querySelectorAll(selector + ' button')]
        .map(item => item.textContent), banner), ['Dừng worker & áp hướng mới', 'Để chạy xong rồi vá']);
      await domPresent(page, byId('btn-conflict-stop'));
      const activeThread = byId('chat-history') + ' .thread-entry[data-task-id="' + task.taskId + '"]';
      await page.wait(selector => document.querySelector(selector)?.disabled === false,
        'hoàn tất ghi lượt chat trước khi kiểm tra xóa phiên', byId('btn-send-chat'));
      await page.click(activeThread + ' .thread-delete');
      await page.click(activeThread + ' .thread-confirm button');
      await page.wait(selector => /worker đang chạy \(409\)/.test(document.querySelector(selector + ' .error')?.textContent),
        'giữ phiên đang chạy và hiện lỗi 409', activeThread);
      await domPresent(page, activeThread);
      await page.click(activeThread + ' .thread-confirm button:last-child');
      await domAbsent(page, activeThread + ' .thread-confirm');
      await domAbsent(page, activeThread + ' .error');
      await page.click(byId('btn-conflict-finish'));
      await eventually(() => conflictDecision, 'POST resolve thành công');
      assert.deepEqual(conflictDecision, { decision: 'FINISH_THEN_PATCH', status: 200 });
      await domAbsent(page, banner);
      await fileSystem.writeFile(fixture.release, '', 'utf8');
      await page.wait(selector => /\b(?:EXITED|COMMITTED)\b/.test(document.querySelector(selector)?.textContent ?? ''),
        'strip tóm tắt sau khi worker thoát', byId('lanes-realtime-summary'));
      await page.wait(() => /^\(\d+\) Worker đã kết thúc · Agent Harness$/.test(document.title),
        'badge tab khi worker đã kết thúc');
      workerPid = null;
      const ready = await page.wait((route, id) => window.__cdpResponses[route]
        .flatMap(response => response.data.readySteering ?? []).find(item => item.steeringId === id),
      'GET /api/orchestration/status trả body của steering sẵn sàng', '/api/orchestration/status', queued.steeringId);
      assert.equal(ready.body, steeringBody);
      await page.evaluate(() => [...document.querySelectorAll('aside button')].find(button => button.textContent === 'Đăng xuất').click());
      await domPresent(page, '#login-form');
      await eventually(() => streams.every(stream => !stream.open), 'đóng SSE khi đăng xuất');
    });

    await t.test('Ca 20b.5 · CLI gói Portable sạch bật policy và cho thêm profile Codex', async () => {
      const cleanOutDir = filePath.join(tmpDataDir, 'portable');
      const portableBase = process.platform === 'win32' && process.env.LOCALAPPDATA
        ? process.env.LOCALAPPDATA : os.homedir();
      const cleanDataDir = filePath.join(portableBase, 'ah-cdp-portable-test-' + randomUUID());
      await packagePortableFixture(sourceRoot, cleanOutDir);
      assert.equal(existsSync(filePath.join(cleanOutDir, '.agents')), false);

      const env = { ...process.env, HARNESS_DATA_DIR: cleanDataDir, HARNESS_PORT: '0', HARNESS_OPEN_BROWSER: '0' };
      delete env.HARNESS_M32_CONFIG;
      delete env.HARNESS_OWNER_PASSCODE;
      const portable = spawn(process.execPath, [filePath.join(cleanOutDir, 'src', 'server.mjs')], {
        cwd: cleanOutDir, env, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
      });
      const closed = new Promise(resolve => portable.once('close', resolve));
      let stdout = '', stderr = '', spawnError;
      portable.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
      portable.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
      portable.once('error', error => { spawnError = error; });
      try {
        const portableUrl = await eventually(() => {
          if (spawnError) throw spawnError;
          if (portable.exitCode !== null || portable.signalCode !== null) {
            throw new Error('CLI Portable thoát trước khi sẵn sàng. ' + stderr);
          }
          return /^Agent Harness (http:\/\/127\.0\.0\.1:\d+)\r?$/m.exec(stdout)?.[1];
        }, 'cổng thực tế của CLI Portable');
        const passcode = (await fileSystem.readFile(filePath.join(cleanDataDir, 'owner_local_secret.key'), 'utf8')).trim();
        assert.ok(passcode.length > 0);
        const profilesDir = filePath.join(cleanDataDir, 'profiles');
        assert.ok((await fileSystem.stat(profilesDir)).isDirectory());
        const authDir = filePath.join(profilesDir, 'portable-codex');
        await fileSystem.mkdir(authDir);

        await page.send('Page.navigate', { url: portableUrl + '/' });
        await page.wait(origin => location.origin === origin && document.querySelector('#login-form') !== null,
          'form đăng nhập Portable', portableUrl);
        await recordResponses(page, ['/api/auth/login', '/api/model-policy', '/api/account-profiles']);
        await fillForm(page, '#login-form', { password: passcode });
        await domPresent(page, byId('chat-composer'));
        const modelPolicy = await page.evaluate(() => window.__cdpResponses['/api/model-policy'][0]);
        assert.equal(modelPolicy.status, 200);
        assert.equal(modelPolicy.data.defaultPreset, 'harness-default');

        const addAccount = byId('btn-add-account');
        await page.wait(selector => document.querySelector(selector)?.disabled === false,
          '+ Add account khả dụng trên Portable', addAccount);
        await page.click(addAccount + '[data-provider="codex"]');
        await domPresent(page, byId('btn-sign-in-account'));
        await page.click('.panel-heading button');
        // Gói sạch dùng API đăng ký với thư mục fixture. Ca OAuth riêng không gọi hãng thật.
        const result = await page.evaluate(async ({ projectId, authDir }) => {
          const token = window.__cdpResponses['/api/auth/login'][0].data.token;
          const response = await fetch('/api/account-profiles', { method: 'POST',
            headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
            body: JSON.stringify({ projectId, profileId: 'portable-codex', authDir,
              provider: 'codex', workspaceType: 'BUSINESS', fastMode: 'auto_promo' }) });
          return { status: response.status, data: await response.json() };
        }, { projectId: modelPolicy.data.projectId, authDir });
        assert.equal(result.status, 201);
        assert.equal(result.data.profile.profileId, 'portable-codex');
        assert.equal(result.data.profile.provider, 'codex');
        // Tiến trình CLI Portable chạy riêng. Ghi snapshot vào cơ sở dữ liệu tạm của chính tiến trình đó.
        const capabilityModule = filePath.join(cleanOutDir, 'src', 'core', 'provider_capability_discovery.mjs');
        const { buildCapabilitySnapshotV2 } = await import(pathToFileURL(capabilityModule).href);
        const capabilityDatabase = new DatabaseSync(filePath.join(cleanDataDir, 'harness_state.db'));
        try {
          const profileIdentifier = result.data.profile.profileId;
          const profile = capabilityDatabase.prepare(
            'SELECT physical_dir_key, workspace_id, canonical_user_id FROM account_profiles WHERE profile_id = ?',
          ).get(profileIdentifier);
          const identityRevision = createHash('sha256').update([
            'codex', 'official_cli', profile.physical_dir_key, profile.workspace_id ?? '', profile.canonical_user_id ?? '',
          ].join('\0')).digest('hex');
          const capability = buildCapabilitySnapshotV2({
            profileId: profileIdentifier, provider: 'codex', identityRevision, workspaceIdentifier: profile.workspace_id,
            catalogModels: [{ modelId: 'gpt-6.2-sol', supportedEfforts: ['high'] }],
          });
          capabilityDatabase.prepare('UPDATE account_profiles SET capabilities_json = ? WHERE profile_id = ?')
            .run(JSON.stringify(capability), profileIdentifier);
        } finally {
          capabilityDatabase.close();
        }
        await page.wait(selector => document.querySelector(selector)?.textContent.includes('portable-codex'),
          'hiển thị profile Codex vừa thêm trên Portable', byId('account-quota-panel'));
      } finally {
        portable.kill();
        await bounded(closed, 5000, 'CLI Portable chưa thoát.').catch(async () => {
          portable.kill('SIGKILL');
          await bounded(closed, 5000, 'CLI Portable chưa thoát sau dừng cưỡng bức.');
        });
        await fileSystem.rm(cleanDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      }
    });

    await t.test('Ca 20b.6 · Chọn thư mục, Remote, tài khoản, merge, composer, lịch sử và Startup Doctor', async () => {
      const previousStreams = new Set(streams);
      // Emulate the crypto surface of an HTTP LAN/Tailscale page before the app loads.
      await page.send('Page.enable');
      await page.send('Page.addScriptToEvaluateOnNewDocument', {
        source: 'Object.defineProperty(Crypto.prototype, "subtle", { configurable: true, get() { return undefined; } });',
      });
      await page.send('Page.navigate', { url: url + '/' });
      await page.wait(origin => location.origin === origin && document.querySelector('#login-form') !== null,
        'form đăng nhập fixture UX', url);
      const passcode = (await fileSystem.readFile(filePath.join(runtime, 'owner_local_secret.key'), 'utf8')).trim();
      assert.equal(await page.evaluate(() => globalThis.crypto.subtle === undefined), true);
      assert.equal(await page.evaluate(() => document.title), 'Agent Harness');
      await fillForm(page, '#login-form', { password: passcode });
      await domPresent(page, byId('chat-composer'));
      assert.deepEqual(await page.evaluate(names => names.map(name =>
        document.querySelector('meta[name="' + name + '"]')?.content), [
        'theme-color', 'mobile-web-app-capable', 'apple-mobile-web-app-capable', 'apple-mobile-web-app-title',
      ]), ['#111819', 'yes', 'yes', 'Agent Harness']);

      const pickRoute = '/api/system/pick-folder';
      const webRoute = '/api/remote/web-access';
      const registerRoute = '/api/account-profiles';
      const voiceRoute = '/api/tickets/voice-draft';
      const deleteRoute = '/api/tasks/delete';
      const doctorRoute = '/api/startup/doctor';
      const discoveryRoute = '/api/accounts/discovered';
      const steeringRoute = '/api/chat/stream';
      await recordResponses(page, [pickRoute, webRoute, registerRoute, voiceRoute, deleteRoute, doctorRoute, discoveryRoute,
        steeringRoute]);
      const history = byId('chat-history');
      const chat = byId('chat-stream');
      /** Tạo bộ chọn cho một hàng lịch sử chat theo task ID. */
      const threadRow = id => history + ' .thread-entry[data-task-id="' + id + '"]';
      /** Đọc nội dung và badge của các tin nhắn do Owner gửi. */
      const readOutgoing = () => page.evaluate(selector =>
        [...document.querySelectorAll(selector + ' .message.outgoing')].map(message => [
          message.querySelector('p').textContent, message.querySelector('.badge')?.textContent ?? null,
        ]), chat);
      /** Gửi một prompt bằng form chat của trang. */
      const sendChat = text => fillForm(page, byId('chat-composer'), { prompt: text });
      /** Chọn dự án theo tên rồi chờ tiêu đề trang đổi tương ứng. */
      async function selectProject(dir) {
        const name = filePath.basename(dir);
        await page.evaluate(projectName => [...document.querySelectorAll('.project-button')]
          .find(button => button.textContent === projectName).click(), name);
        await page.wait(projectName => document.querySelector('.project-heading h1')?.textContent === projectName,
          'chọn dự án ' + name, name);
      }
      await selectProject(fixture.root);
      await page.wait(() => document.querySelector('.connection')?.textContent === 'Live', 'SSE Live khi thiếu Web Crypto digest');
      const projectAId = await fixtureProjectId(fixture.root);
      const liveWithoutDigest = await eventually(() => streams.find(stream =>
        !previousStreams.has(stream) && stream.open && stream.authenticated && stream.url.searchParams.get('projectId') === projectAId),
      'stream HTTP dự án A có Bearer khi thiếu digest');
      assert.equal(liveWithoutDigest.url.searchParams.get('projectId'), (await api('/api/model-policy')).projectId);

      await page.click(byId('btn-new-session'));
      await page.wait(selector => document.querySelector(selector)?.disabled === false,
        'composer sẵn sàng cho phiên mới', byId('btn-send-chat'));
      await page.change(byId('composer-mode'), 'plan_only');
      await page.change(byId('composer-model'), 'gpt-6.2-sol');
      await page.change(byId('composer-effort'), 'high');
      const firstTurn = 'Phiên CDP kiểm tra lịch sử nhiều lượt';
      const nextTurn = 'Lượt steering tiếng Việt ' + xssText;
      await sendChat(firstTurn);
      await page.wait(selector => document.querySelector(selector)?.textContent.includes('Fixture xác nhận đã nhận chat.'),
        'tạo phiên chat nhiều lượt', chat);
      const { tasks } = await api('/api/state');
      const thread = tasks.find(task => task.title === firstTurn);
      assert.ok(thread);
      const generation = { orchestratorGeneration: 0 };
      await api('/api/orchestration/start', { ...generation, projectId, profileId: 'cdp-codex' });
      const slot = { role: 'EXECUTOR', provider: 'codex', model: 'gpt-6.2-sol', effort: 'high' };
      const { grant } = await api('/api/orchestration/grants', {
        taskId: thread.taskId, ownerApprovalOlId: 'OL-cdp-fixture', slots: [{ ...slot, workerCount: 1 }],
      });
      const laneId = 'cdp-http-worker';
      await fileSystem.rm(fixture.release, { force: true });
      const { run } = await api('/api/workers/dispatch', {
        ...generation, role: slot.role, model: slot.model, effort: slot.effort, requestId: 'cdp-http-dispatch',
        taskId: thread.taskId, laneId, grantId: grant.grantId, profileId: 'cdp-codex',
      });
      workerPid = run.pid;
      assert.equal(run.state, 'RUNNING');
      await page.wait((selector, lane) => document.querySelector(selector)?.textContent.includes(lane + ' · RUNNING'),
        'worker đang chạy qua SSE khi thiếu digest', byId('lanes-realtime-strip'), laneId);
      await page.change(byId('composer-model'), 'gpt-6.2-sol');
      await page.change(byId('composer-effort'), 'high');
      await page.change(byId('composer-mode'), 'auto_orchestrate');
      await sendChat(nextTurn);
      const routed = await page.wait(route => window.__cdpResponses[route].find(response => response.status === 201),
        'lượt tiếp theo đi qua steering', steeringRoute);
      assert.equal(routed.data.taskId, thread.taskId);
      assert.equal(routed.data.route, 'steering');
      const steeringReply = routed.data.notice;
      await page.wait((selector, text) => document.querySelector(selector)?.textContent.includes(text),
        'xác nhận steering đã lưu', chat, steeringReply);
      const liveOutgoing = await readOutgoing();
      assert.deepEqual(liveOutgoing.map(([text]) => text), [firstTurn, nextTurn]);
      await fileSystem.writeFile(fixture.release, '', 'utf8');
      await page.wait((selector, lane) => new RegExp(lane + ' · (?:EXITED|COMMITTED)').test(document.querySelector(selector)?.textContent),
        'worker của ca này kết thúc', byId('lanes-realtime-strip'), laneId);
      await page.wait(() => /^\(\d+\) Worker đã kết thúc · Agent Harness$/.test(document.title),
        'worker kết thúc cập nhật tiêu đề qua SSE khi thiếu digest');
      workerPid = null;

      const picker = byId('browse-project');
      await page.click(byId('sidebar-projects') + ' .outline');
      assert.equal(await page.evaluate(selector => document.querySelector(selector).textContent, picker),
        'Chọn thư mục trên Windows...');
      await page.click(picker);
      const projectPath = byId('project-path');
      await page.wait((selector, value) => document.querySelector(selector).value === value,
        'điền đường dẫn từ folder picker', projectPath, fixture.ux);
      const manual = fixture.ux + ' ';
      await page.evaluate((selector, value) => { document.querySelector(selector).value = value; }, projectPath, manual);
      await page.click(picker);
      await page.wait((route, selector) => window.__cdpResponses[route].length === 2 &&
        document.querySelector(selector).disabled === false, 'picker trả kết quả hủy', pickRoute, picker);
      assert.deepEqual(await page.evaluate((route, input) => [
        window.__cdpResponses[route][1].data.cancelled, document.querySelector(input).value,
        [...document.querySelectorAll('[aria-label="Open Project"] .error')].some(node => node.textContent.trim()),
      ], pickRoute, projectPath), [true, manual, false]);
      await page.click(byId('form-open-project') + ' button[type=submit]');
      await page.wait(projectName => document.querySelector('.project-heading h1').textContent === projectName,
        'chuyển sang dự án ngoài Account Pool', filePath.basename(fixture.ux));
      assert.equal(await page.evaluate(() => document.querySelector('.connection').textContent), 'Standby');

      const remoteNav = byId('nav-automation-remote');
      const remoteSwitch = byId('remote-web-access');
      const remoteInfo = byId('remote-web-info');
      const manualTranscript = 'Bản nháp CDP nhập bằng bàn phím';
      await page.evaluate(() => {
        window.SpeechRecognition = class {
          /** Ghi ngôn ngữ và phát kết quả fixture ở lượt microtask kế tiếp. */
          start() {
            window.__voiceLang = this.lang;
            queueMicrotask(() => {
              this.onresult({ results: [[{ transcript: 'Bản nháp CDP phiên thứ hai' }]] });
              this.onend();
            });
          }
          /** Để giao diện gọi abort mà fixture không phát thêm sự kiện. */ abort() {}
        };
      });
      await page.click(remoteNav);
      await page.wait(selector => document.querySelector(selector)?.disabled === false, 'trạng thái Remote Access', remoteSwitch);
      assert.equal(await page.evaluate(selector => document.querySelector(selector).checked, remoteSwitch), false);
      await page.click(remoteSwitch);
      const web = await page.wait(route => window.__cdpResponses[route].find(response =>
        response.method === 'POST' && response.data.enabled), 'bật Remote Access', webRoute);
      assert.equal(web.status, 200);
      try {
        await page.wait(selector => Boolean(document.querySelector(selector + ' svg path')), 'QR xuất hiện', remoteInfo);
        const view = await page.evaluate((selector, urlInput) => {
          const info = document.querySelector(selector);
          const svg = info.querySelector('svg');
          return { url: info.querySelector(urlInput).value, namespace: svg.namespaceURI,
            path: svg.querySelector('path').getAttribute('d'), viewBox: svg.getAttribute('viewBox'),
            steps: [...info.querySelectorAll('ol li')].map(li => li.textContent),
            text: info.textContent };
        }, remoteInfo, byId('remote-preferred-url'));
        assert.equal(view.url, web.data.preferredUrl);
        assert.match(view.url, /^http:\/\/100\.80\.1\.2:\d+$/);
        assert.equal(view.namespace, 'http://www.w3.org/2000/svg');
        assert.equal(view.path, web.data.qrSvg.pathData);
        assert.equal(view.viewBox, '-4 -4 ' + (web.data.qrSvg.size + 8) + ' ' + (web.data.qrSvg.size + 8));
        assert.ok(view.text.includes(web.data.tailscaleUrls[0]) && view.text.includes(web.data.lanUrls[0]));
        await page.evaluate(selector => {
          window.__copiedUrls = [];
          Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
            /** Lưu URL được sao chép để test đọc lại đúng giá trị. */ async writeText(text) { window.__copiedUrls.push(text); },
          } });
          const copy = [...document.querySelectorAll(selector + ' button')].find(button => button.textContent === 'Copy URL');
          copy.click();
        }, remoteInfo);
        await page.wait(selector => document.querySelector(selector).textContent.includes('Đã sao chép URL.'),
          'Copy URL xác nhận sao chép', remoteInfo);
        assert.deepEqual(await page.evaluate(() => window.__copiedUrls), [web.data.preferredUrl]);
        assert.equal(view.steps.length, 3);
        assert.match(view.steps[2], /Thêm vào màn hình chính/);

        /** Chờ nút được bật rồi click khi giao diện đã sẵn sàng. */
        async function clickWhenReady(id) {
          const selector = byId(id);
          await page.wait(selector => document.querySelector(selector)?.disabled === false, selector + ' sẵn sàng', selector);
          await page.click(selector);
        }
        await clickWhenReady('keep-awake-start');
        await clickWhenReady('keep-awake-stop');
        await eventually(() => fixture.awakeCalls.length === 2, 'hai thao tác SmartKeepAwake qua mock');
        assert.deepEqual(fixture.awakeCalls, ['start', 'stop']);
        await page.evaluate(selector => { document.querySelector(selector).value = 'cdp-phone'; }, byId('remote-instance-name'));
        await clickWhenReady('remote-bridge-start');
        await page.wait(() => document.querySelector('[aria-label="Automation & Remote"]').textContent.includes('REGISTERED · cdp-phone'),
          'trạng thái bridge kèm tên phiên');
        await clickWhenReady('remote-bridge-stop');
        await eventually(() => fixture.daemonCalls.some(([, action]) => action === 'stop'), 'tắt remote bridge qua mock');
        assert.deepEqual(fixture.daemonCalls.filter(([, action]) => action !== 'status'), [
          ['remote-control', 'start', '--session', '--name', 'cdp-phone'], ['remote-control', 'stop'],
        ]);
        const microphone = byId('voice-recognition');
        assert.equal(await page.evaluate(selector => document.querySelector(selector).textContent, microphone), '🎙 Nói tiếng Việt');
        await page.click(microphone);
        await page.wait(() => document.querySelector('textarea[name="transcriptText"]').value === 'Bản nháp CDP phiên thứ hai',
          'hiện bản chép lời từ SpeechRecognition');
        assert.equal(await page.evaluate(() => window.__voiceLang), 'vi-VN');
        await page.click('[aria-label="Automation & Remote"] form button[type=submit]');
        await page.wait(route => window.__cdpResponses[route].some(response => response.status === 201),
          'tạo nháp giọng nói', voiceRoute);

        const voiceForm = '[aria-label="Automation & Remote"] form';
        await page.evaluate(() => {
          for (const name of ['SpeechRecognition', 'webkitSpeechRecognition']) {
            Object.defineProperty(window, name, { configurable: true, value: undefined });
          }
          window.__voiceErrors = [];
          window.addEventListener('error', event => window.__voiceErrors.push(event.message));
          window.addEventListener('unhandledrejection', event => window.__voiceErrors.push(String(event.reason)));
        });
        await page.wait(selector => document.querySelector(selector + ' button[type=submit]')?.disabled === false,
          'form giọng nói sẵn sàng cho lần nhập tiếp theo', voiceForm);
        await page.click(microphone);
        await page.wait(selector => [...document.querySelectorAll(selector + ' [role="status"]')].some(node =>
          node.textContent.includes('Trình duyệt chưa hỗ trợ nhận giọng nói. Bạn vẫn có thể nhập hoặc dán bản chép lời.')),
        'thông báo khi thiếu Web Speech API', voiceForm);
        await page.evaluate(selector => document.querySelector(selector + ' textarea[name="transcriptText"]').focus(), voiceForm);
        await page.send('Input.insertText', { text: manualTranscript });
        await page.click(voiceForm + ' button[type=submit]');
        const manualDraft = await page.wait((route, text) => window.__cdpResponses[route].find(response =>
          response.status === 201 && response.data.task.draftMetadata?.transcriptText === text),
        'tạo nháp bằng bàn phím sau khi thiếu mic',
        voiceRoute, manualTranscript);
        assert.equal(manualDraft.data.task.status, 'DRAFT');
        await page.wait(selector => document.querySelector(selector + ' button[type=submit]')?.disabled === false,
          'hoàn tất tạo nháp bằng bàn phím', voiceForm);
        assert.deepEqual(await page.evaluate(() => window.__voiceErrors), []);
      } finally {
        await page.wait(selector => document.querySelector(selector)?.disabled === false, 'Remote Access có thể tắt', remoteSwitch);
        await page.click(remoteSwitch);
        await page.wait((route, selector) => window.__cdpResponses[route].some(response =>
          response.method === 'POST' && response.status === 200 && response.data.enabled === false) &&
          !document.querySelector(selector + ' svg'), 'tắt Remote Access và gỡ QR', webRoute, remoteInfo);
      }
      await page.click(remoteNav);

      const usageNav = byId('nav-accounts-usage');
      const groups = byId('discovered-accounts');
      const addAccount = byId('btn-usage-add-account');
      const oldAddAccount = byId('btn-add-account');
      await page.click(usageNav);
      await domPresent(page, addAccount);
      assert.deepEqual(await page.evaluate((top, sidebar) => [
        document.querySelector(top).disabled, document.querySelector(sidebar).disabled,
      ], addAccount, oldAddAccount), [false, false]);
      await page.wait(selector => document.querySelectorAll(selector + ' section[data-provider]').length >= 3,
        'ba nhóm Agent', groups);
      const usage = await page.evaluate(selector => {
        const box = document.querySelector(selector);
        return { titles: [...box.querySelectorAll('h3')].map(node => node.textContent), text: box.textContent,
          rows: [...box.querySelectorAll('progress')].map(node => node.value),
          resets: [...box.querySelectorAll('time')].map(node => node.dateTime) };
      }, groups);
      assert.deepEqual(usage.titles, ['Codex', 'Antigravity', 'Claude Code', 'Custom CLI']);
      assert.doesNotMatch(usage.text, /LOCAL_CLI_DEFAULT|ACCOUNT_POOL/);
      const nullWindows = await page.wait(route => window.__cdpResponses[route][0]?.data.agents.flatMap(agent =>
        agent.registeredProfiles.flatMap(account =>
          ['5h', '7d'].flatMap((label, position) => account.windows[label] === null
            ? [{ provider: agent.provider, profileId: account.profileId, label, position }] : []))),
      'phản hồi khám phá hồ sơ tài khoản', discoveryRoute);
      const renderedNullWindows = await page.wait((selector, windows) => {
        const quotas = windows.map(({ provider, profileId, position }) => {
          const group = document.querySelector(selector + ' section[data-provider="' + provider + '"]');
          const card = group?.querySelector('.account-card[data-profile-id="' + CSS.escape(profileId) + '"]');
          return card?.querySelectorAll('.quota-window')[position];
        });
        return quotas.every(quota => quota?.textContent.includes('Chưa có số liệu live')) && quotas.map(quota => ({
          label: quota.querySelector('.row span')?.textContent, text: quota.textContent,
          progress: quota.querySelectorAll('progress').length,
        }));
      }, 'hiện cửa sổ chưa có số liệu theo từng hồ sơ', groups, nullWindows);
      for (const [index, window] of renderedNullWindows.entries()) {
        const { provider, label } = nullWindows[index];
        assert.equal(window.label, label, provider);
        assert.equal(window.progress, 0, provider + ' ' + label);
        assert.match(window.text, /Chưa có số liệu live/);
        assert.doesNotMatch(window.text, /%/);
      }
      await page.click(byId('refresh-discovered-accounts'));
      await eventually(() => fixture.discoveryCalls.includes(true), 'làm mới tất cả thực sự đến server');
      await page.click(addAccount + '[data-provider="codex"]');
      await domPresent(page, byId('btn-sign-in-account'));
      await page.click('.panel-heading button');
      const pool = await api('/api/account-profiles', { profileId: 'cdp-ux-auto',
        provider: 'codex', autoCreateAuthDir: true, workspaceType: 'BUSINESS' });
      assert.equal(pool.profile.profileId, 'cdp-ux-auto');
      assert.equal(pool.profile.isGlobal, true);
      await page.click(usageNav);
      assert.ok((await fileSystem.stat(filePath.join(runtime, 'profiles', 'codex-cdp-ux-auto'))).isDirectory());
      await domPresent(page, groups + ' .account-card[data-profile-id="cdp-ux-auto"]');
      await page.click(usageNav);

      const rulesNav = byId('nav-rules-skills');
      const inheritance = byId('rules-inheritance');
      const merge = byId('rules-merge');
      const bothSources = page.wait.bind(page, selector => {
        const text = document.querySelector(selector)?.textContent ?? '';
        return ['Harness Global Core', 'Project-Local', 'Trùng tên · Đã gộp cả 2',
          'core/secure-coding.md', 'project/secure-coding.md'].every(label => text.includes(label));
      }, 'giữ cả hai bản rule trùng tên', merge);
      await page.click(rulesNav);
      await bothSources();
      assert.equal(await page.evaluate(selector => document.querySelector(selector).checked, inheritance), true);
      await page.click(inheritance);
      await page.wait((control, content) => {
        const toggle = document.querySelector(control);
        const merged = document.querySelector(content);
        return !toggle.disabled && !toggle.checked && !merged.querySelector('.merge-overlap') &&
          merged.lastElementChild.textContent.includes('project/secure-coding.md') &&
          !merged.lastElementChild.textContent.includes('core/secure-coding.md');
      }, 'tắt kế thừa và giữ rule dự án', inheritance, merge);
      await page.click(inheritance);
      await bothSources();
      assert.equal(await page.evaluate(selector => document.querySelector(selector).checked, inheritance), true);
      const beforeComparison = await page.evaluate(route => window.__cdpResponses[route].length, steeringRoute);
      await page.evaluate(() => {
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
          /** Lưu nội dung để kiểm lệnh sao chép mà không ghi clipboard của Owner. */
          async writeText(text) { window.__comparisonPrompt = text; },
        } });
      });
      await page.click(byId('rules-open-comparison'));
      await domPresent(page, 'dialog.rules-comparison[open]');
      await page.click(byId('rules-copy-comparison'));
      const comparisonPrompt = await page.wait(() => window.__comparisonPrompt, 'sao chép câu lệnh đối chiếu');
      assert.match(comparisonPrompt, /core\/secure-coding\.md/);
      assert.match(comparisonPrompt, /\.agents\/rules\/secure-coding\.md/);
      await page.click(byId('rules-go-to-chat'));
      await page.wait(() => document.activeElement.id === 'composer-prompt', 'trả focus về composer');
      assert.equal(await page.evaluate(route => window.__cdpResponses[route].length, steeringRoute), beforeComparison);

      const composer = '.composer textarea';
      const resizer = '.composer-resizer';
      /** Đọc chiều cao hiện tại của ô soạn chat sau thao tác kéo. */
      const composerHeight = () => page.evaluate(selector => document.querySelector(selector).getBoundingClientRect().height, composer);
      const start = await page.evaluate((input, handle) => {
        const el = document.querySelector(input);
        const drag = document.querySelector(handle);
        const rect = drag.getBoundingClientRect();
        return { resize: getComputedStyle(el).resize, height: el.getBoundingClientRect().height,
          role: drag.getAttribute('role'), orientation: drag.getAttribute('aria-orientation'),
          cursor: getComputedStyle(drag).cursor, edge: Math.abs(rect.y + rect.height / 2 - el.form.getBoundingClientRect().top),
          x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, max: innerHeight * .55 };
      }, composer, resizer);
      assert.deepEqual([start.resize, start.role, start.orientation, start.cursor], ['none', 'separator', 'horizontal', 'ns-resize']);
      assert.ok(start.edge <= 1);
      assert.ok(start.height >= 56 && start.height <= start.max);
      /** Kéo tay nắm thật để pointer capture hoạt động cho cả hai hướng. */
      async function dragComposer(x, fromY, toY) {
        await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y: fromY, button: 'left', clickCount: 1 });
        await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y: toY, buttons: 1 });
        await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y: toY, button: 'left', clickCount: 1 });
      }
      await dragComposer(start.x, start.y, Math.max(0, start.y - 110));
      const dragged = await composerHeight();
      assert.ok(dragged > start.height && dragged <= start.max);
      await page.evaluate(selector => {
        const textarea = document.querySelector(selector);
        textarea.value = 'Nội dung tự giãn\n'.repeat(60);
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
      }, composer);
      const grown = await composerHeight();
      assert.ok(grown > dragged && grown <= start.max);
      await page.evaluate(selector => {
        const textarea = document.querySelector(selector);
        textarea.value = '';
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
      }, composer);
      await page.wait((selector, height) => document.querySelector(selector).getBoundingClientRect().height === height,
        'xóa nội dung đưa ô soạn về chiều cao đã kéo', composer, dragged);
      const secondDrag = await page.evaluate(selector => {
        const rect = document.querySelector(selector).getBoundingClientRect();
        return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, bottom: innerHeight - 1 };
      }, resizer);
      await dragComposer(secondDrag.x, secondDrag.y, secondDrag.bottom);
      await page.wait(selector => document.querySelector(selector).getBoundingClientRect().height === 56,
        'kéo xuống đến chiều cao tối thiểu 56 px', composer);

      const search = byId('chat-history-search');
      const draft = await page.evaluate(route => window.__cdpResponses[route].find(response => response.status === 201).data.task,
        voiceRoute);
      const draftRow = threadRow(draft.taskId);
      assert.equal(await page.evaluate(selector => {
        const section = document.querySelector(selector);
        return section.previousElementSibling.textContent === '+ New Session' &&
          section.querySelector('h2').textContent === 'Lịch sử đoạn chat' && !section.closest('.project-list');
      }, history), true);
      /** Nhập từ khóa và phát input để lịch sử chat lọc lại. */
      const searchFor = value => page.evaluate((selector, text) => {
        const input = document.querySelector(selector);
        input.value = text;
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }, search, value);
      await searchFor('không có phiên nào');
      await domAbsent(page, draftRow);
      await searchFor('phiên thứ hai');
      await domPresent(page, draftRow);
      assert.equal(await page.evaluate(selector => document.querySelectorAll(selector + ' .thread-entry').length, history), 1);
      assert.ok(await page.evaluate(selector => document.querySelector(selector + ' time').dateTime, draftRow));
      await page.click(draftRow + ' .thread-button');
      assert.equal(await page.evaluate(selector => document.querySelector(selector).getAttribute('aria-current'),
        draftRow + ' .thread-button'), 'true');
      await page.wait(selector => document.querySelector(selector)?.textContent.includes('Bản nháp CDP phiên thứ hai'),
        'tải tin nhắn của bản nháp đã chọn', chat);
      await page.click(draftRow + ' .thread-delete');
      await page.click(draftRow + ' .thread-confirm button');
      await domAbsent(page, draftRow);
      assert.equal(await page.evaluate(route => window.__cdpResponses[route].find(response =>
        response.status === 200)?.data.deleted, deleteRoute), true);
      assert.doesNotMatch(await page.evaluate(selector => document.querySelector(selector).textContent, byId('chat-stream')),
        /Bản nháp CDP phiên thứ hai/);

      await searchFor('');
      const typedDraft = await page.evaluate((route, transcript) => window.__cdpResponses[route]
        .find(response => response.data.task?.draftMetadata?.transcriptText === transcript).data.task, voiceRoute, manualTranscript);
      const typedDraftRow = threadRow(typedDraft.taskId);
      await domPresent(page, typedDraftRow);
      await page.click(typedDraftRow + ' .thread-button');
      // Mở hồ sơ B trước bằng một phiên fixture độc lập. Phiên đang giữ A vẫn giữ nguyên binding.
      const projectBId = await fixtureProjectId(fixture.ux);
      const loginB = await fetch(url + '/api/auth/login', { method: 'POST',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'owner', password: passcode }) });
      assert.equal(loginB.status, 200);
      const { token: secondSessionToken } = await loginB.json();
      const addedB = await fetch(url + '/api/account-profiles', { method: 'POST', headers: {
        Authorization: 'Bearer ' + secondSessionToken, 'Content-Type': 'application/json',
      }, body: JSON.stringify({ projectId: projectBId, profileId: 'cdp-ux-project-b',
        provider: 'codex', autoCreateAuthDir: true, workspaceType: 'BUSINESS' }) });
      assert.equal(addedB.status, 201);
      const standbyTurn = 'Lượt tiếp theo khi dự án đang Standby';
      await page.wait(selector => document.querySelector(selector)?.disabled === false,
        'composer nhận model khi dự án đang Standby', byId('btn-send-chat'));
      await page.change(byId('composer-mode'), 'plan_only');
      await page.change(byId('composer-model'), 'gpt-6.2-sol');
      await page.change(byId('composer-effort'), 'high');
      const earlierChatRequests = await page.evaluate(route => window.__cdpResponses[route].length, steeringRoute);
      await sendChat(standbyTurn);
      const standby = await page.wait((route, index) => window.__cdpResponses[route][index],
        'máy chủ nhận chat khi Standby', steeringRoute, earlierChatRequests);
      assert.equal(standby.status, 202, standby.data.error ?? 'HTTP chat Standby');
      await page.wait(selector => document.querySelector(selector)?.textContent.includes('Fixture xác nhận đã nhận chat.'),
        'lượt chat Standby được ghi vào cùng phiên', chat);
      const standbyOutgoing = await readOutgoing();
      assert.deepEqual(standbyOutgoing.map(([text]) => text), [typedDraft.prompt, standbyTurn]);
      assert.equal(await page.evaluate(selector => document.querySelector(selector)?.getAttribute('aria-current'),
        typedDraftRow + ' .thread-button'), 'true');

      await page.click(byId('btn-toggle-dev-drawer'));
      const doctor = byId('startup-doctor');
      await page.wait(selector => [...document.querySelectorAll(selector + ' tbody tr')].some(row =>
        row.cells[0].textContent === 'node' && row.cells[1].textContent === 'OK'), 'Startup Doctor hiển thị bảng chẩn đoán', doctor);
      const diagnostic = await page.evaluate(route => window.__cdpResponses[route][0], doctorRoute);
      assert.equal(diagnostic.status, 200);
      assert.match(await page.evaluate(selector => document.querySelector(selector).textContent, doctor), /Startup Doctor/);

      await page.send('Page.reload', { ignoreCache: true });
      await domPresent(page, '#login-form');
      assert.equal(await page.evaluate(() => performance.getEntriesByType('navigation')[0]?.type), 'reload');
      assert.equal(await page.evaluate(() => globalThis.crypto.subtle === undefined), true);
      await fillForm(page, '#login-form', { password: passcode });
      await domPresent(page, byId('chat-composer'));
      await selectProject(fixture.ux);
      await page.click(typedDraftRow + ' .thread-button');
      await page.wait(selector => document.querySelector(selector)?.textContent.includes('Fixture xác nhận đã nhận chat.'),
        'phản hồi CLI vẫn hiện sau F5', chat);
      assert.deepEqual(await readOutgoing(), standbyOutgoing);

      await selectProject(fixture.root);
      await page.click(threadRow(thread.taskId) + ' .thread-button');
      await page.wait((selector, text) => document.querySelector(selector)?.textContent.includes(text),
        'tải xong tin điều phối của dự án A sau F5', chat, nextTurn);
      assert.deepEqual(await readOutgoing(), liveOutgoing);
      const restored = await page.evaluate(selector => {
        const stream = document.querySelector(selector);
        return { messages: [...stream.querySelectorAll('.message p')].map(node => node.textContent),
          safe: !stream.querySelector('img') && window.__xss === undefined };
      }, chat);
      assert.ok(restored.safe);
      assert.equal(restored.messages.filter(message => message === nextTurn).length, 1);
      await assertCleanDom(page);
    });

    await t.test('Ca 21b · Phím chat và lệnh trạng thái không tạo lượt khác', async () => {
      await page.click(byId('btn-new-session'));
      await recordResponses(page, ['/api/chat/stream']);
      const composerInput = '#composer-prompt';
      await page.evaluate(selector => {
        const input = document.querySelector(selector);
        input.value = '/sta';
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }, composerInput);
      const option = byId('chat-slash-option');
      await page.wait(selector => document.querySelector(selector)?.textContent.startsWith('/status'), 'gợi ý /status', option);
      await page.click(option);
      await page.evaluate(selector => {
        document.querySelector(selector).dispatchEvent(new KeyboardEvent('keydown', {
          key: 'Enter', bubbles: true, cancelable: true,
        }));
      }, composerInput);
      await page.wait(selector => document.querySelector(selector)?.textContent.includes('Phiên không có lượt đang chạy.'),
        'kết quả lệnh trạng thái', byId('chat-stream'));
      assert.equal(await page.evaluate(() => window.__cdpResponses['/api/chat/stream'].length), 0);
    });

    await t.test('Ca 21b · Portable nhận ảnh, nhận từng phần trả lời, sao chép, F5 và Hủy', async () => {
      const portableDirectory = filePath.join(tmpDataDir, 'ca_21b_portable');
      const projectDirectory = filePath.join(tmpDataDir, 'ca_21b_project');
      const dataDirectory = filePath.join(tmpDataDir, 'ca_21b_data');
      const profileDirectory = filePath.join(tmpDataDir, 'ca_21b_profile');
      await Promise.all([fileSystem.mkdir(projectDirectory), fileSystem.mkdir(profileDirectory)]);
      await fileSystem.writeFile(filePath.join(projectDirectory, 'fixture-notes.txt'), 'Ghi chú thử.');
      const [executable] = await Promise.all([compilePortableChatFixture(tmpDataDir),
        packagePortableFixture(sourceRoot, portableDirectory)]);
      const { createHarnessServer } = await import(pathToFileURL(filePath.join(portableDirectory, 'src/server.mjs')));
      const password = randomUUID();
      const fixtureApp = createHarnessServer({ repoRoot: projectDirectory, dataDir: dataDirectory,
        expectedPassword: password, m32: { policyPath: filePath.join(repoRoot, '.agents/config/model-policy.json'),
          authRoots: [profileDirectory], brokerDir: filePath.join(dataDirectory, 'broker'), executables: { codex: executable } } });
      try {
        const listening = once(fixtureApp.server, 'listening');
        fixtureApp.server.listen(0, '127.0.0.1');
        await listening;
        const fixtureUrl = 'http://127.0.0.1:' + fixtureApp.server.address().port;
        const chatRoute = '/api/chat/stream';
        const loginRoute = '/api/auth/login';
        const chat = byId('chat-stream');
        const inputSelector = '#composer-prompt';
        await page.send('Page.navigate', { url: fixtureUrl + '/' });
        await page.wait(origin => location.origin === origin && Boolean(document.querySelector('#login-form')), 'form của gói', fixtureUrl);
        await recordResponses(page, [loginRoute, '/api/model-policy', chatRoute]);
        await fillForm(page, '#login-form', { password });
        await domPresent(page, byId('chat-composer'));
        const account = await page.evaluate(async ({ loginRoute, profileDirectory }) => {
          const token = window.__cdpResponses[loginRoute][0].data.token;
          const policy = window.__cdpResponses['/api/model-policy'][0].data;
          const response = await fetch('/api/account-profiles', { method: 'POST', headers: {
            Authorization: 'Bearer ' + token, 'Content-Type': 'application/json',
          }, body: JSON.stringify({ projectId: policy.projectId, profileId: 'ca-21b-profile', provider: 'codex',
            workspaceType: 'BUSINESS', authDir: profileDirectory }) });
          return response.status;
        }, { loginRoute, profileDirectory });
        assert.equal(account, 201);
        await page.wait(() => document.body.textContent.includes('ca-21b-profile'), 'hồ sơ fixture hoạt động');
        // Hồ sơ có thể hiện trên trang trước khi probe xác minh quyền dùng model.
        await page.wait(async loginRoute => {
          const token = window.__cdpResponses[loginRoute][0].data.token;
          const response = await fetch('/api/account-profiles', { headers: { Authorization: 'Bearer ' + token } });
          if (!response.ok) return false;
          const { profiles } = await response.json();
          const profile = profiles.find(profile => profile.profileId === 'ca-21b-profile');
          return profile?.modelChoices?.some(choice => choice.modelId === 'gpt-6.2-sol' && choice.status === 'AVAILABLE');
        }, 'API xác minh quyền dùng Sol của ca-21b-profile', loginRoute);
        await page.evaluate(selector => [...document.querySelectorAll(selector + ' button')]
          .find(button => button.textContent === 'Làm mới').click(), byId('account-quota-panel'));
        await page.change(byId('composer-mode'), 'plan_only');
        await page.wait(selector => {
          const select = document.querySelector(selector);
          return Boolean(select) && !select.disabled &&
            [...select.options].some(option => option.value === 'gpt-6.2-sol' && !option.disabled);
        }, 'model Sol khả dụng sau khi xác minh hồ sơ Portable', byId('composer-model'));
        await page.change(byId('composer-model'), 'gpt-6.2-sol');
        await page.wait(selector => {
          const select = document.querySelector(selector);
          return Boolean(select) && !select.disabled &&
            [...select.options].some(option => option.value === 'high' && !option.disabled);
        }, 'effort High khả dụng cho model Sol trên Portable', byId('composer-effort'));
        await page.change(byId('composer-effort'), 'high');
        const encodedPng = await page.evaluate(selector => {
          const input = document.querySelector(selector);
          const canvas = document.createElement('canvas');
          canvas.width = canvas.height = 2;
          canvas.getContext('2d').fillRect(0, 0, 2, 2);
          const base64 = canvas.toDataURL('image/png').split(',')[1];
          const bytes = Uint8Array.from(atob(base64), character => character.charCodeAt(0));
          const clipboardData = new DataTransfer();
          clipboardData.items.add(new File([bytes], 'fixture.png', { type: 'image/png' }));
          input.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
          input.value = 'Xem ảnh @fixture-no';
          input.dispatchEvent(new Event('input', { bubbles: true }));
          return base64;
        }, inputSelector);
        const sha256 = createHash('sha256').update(Buffer.from(encodedPng, 'base64')).digest('hex').toUpperCase();
        await page.wait(() => document.querySelector('.chat-draft-image')?.naturalWidth === 2, 'ảnh nháp đọc được');
        await domPresent(page, byId('chat-file-option'));
        await page.click(byId('chat-file-option'));
        assert.match(await page.evaluate(selector => document.querySelector(selector).value, inputSelector), /@fixture-notes\.txt/);
        await page.click(byId('btn-send-chat'));
        await page.wait((selector, digest) => document.querySelector(selector).textContent.includes('PORTABLE_CHAT_FIRST ' + digest) &&
          !document.querySelector(selector + ' .chat-code'),
          'phần đầu mang mã băm ảnh do CLI đọc', chat, sha256);
        // Chỉ phát phần tiếp theo sau khi trình duyệt đã nhìn thấy phần đầu.
        await fileSystem.writeFile(filePath.join(tmpDataDir, 'portable_chat_release.txt'), '');
        await page.wait(() => document.querySelector('.chat-message-image')?.naturalWidth === 2, 'ảnh hiện trong tin đã gửi');
        try {
          await domPresent(page, byId('copy-chat-code'));
        } catch (error) {
          assert.fail(error.message + ' · Hội thoại fixture: ' + await page.evaluate(selector => document.querySelector(selector)?.textContent, chat));
        }
        await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true,
          value: { async writeText(text) { window.fixtureCopiedCode = text; } } }));
        await page.click(byId('copy-chat-code'));
        assert.equal(await page.evaluate(() => window.fixtureCopiedCode), '<img src=x onerror=alert(1)>');
        assert.equal(await page.evaluate(() => document.querySelectorAll('.chat-code img').length), 0);
        await page.send('Page.reload');
        await domPresent(page, '#login-form');
        await fillForm(page, '#login-form', { password });
        await page.wait(() => document.querySelector('.chat-message-image')?.naturalWidth === 2, 'F5 tải đúng ảnh');
        await domPresent(page, byId('copy-chat-code'));
        await page.wait(selector => document.querySelector(selector)?.disabled === false, 'lượt đầu hoàn tất', byId('btn-send-chat'));
        await fillForm(page, byId('chat-composer'), { prompt: 'PORTABLE_CHAT_WAIT' });
        const stop = byId('btn-stop-chat');
        await page.wait(selector => document.querySelector(selector)?.disabled === false, 'lượt thứ hai đang chạy', stop);
        await recordResponses(page, ['/api/chat/stop', '/api/chat/history']);
        await page.click(stop);
        await page.wait(() => window.__cdpResponses['/api/chat/stop']?.some(response => response.status < 300), 'máy chủ nhận Hủy');
        await page.wait(() => window.__cdpResponses['/api/chat/history']?.some(response =>
          response.data.runs?.some(run => run.status === 'STOPPED')), 'CLI fixture đã dừng');
      } finally {
        await fixtureApp.close();
      }
    });

    await t.test('Ca 21b · Diff Portable và Hoàn tác giữ tệp Owner vừa sửa', async () => {
      const projectDirectory = filePath.join(tmpDataDir, 'ca_21b_diff_project');
      const dataDirectory = filePath.join(tmpDataDir, 'ca_21b_diff_data');
      const portableDirectory = filePath.join(tmpDataDir, 'ca_21b_portable');
      const companyRoot = filePath.join(tmpDataDir, 'ca_21b_company');
      const companyModuleRelativePath = '.agents/skills/agent-orchestrate/scripts/company_merge.mjs';
      const modulePath = filePath.join(companyRoot, companyModuleRelativePath);
      const branch = 'agents/branches/feature/lane2-m4-browser-diff/codex-gpt-6-luna-max';
      const ticket = 'ca-21b-company-diff';
      const laneId = 'ca-21b-lane-diff';
      const relativeFile = 'fixture-diff.txt';
      const targetFile = filePath.join(projectDirectory, relativeFile);
      const originalText = 'dòng gốc của fixture\n';
      const candidateText = 'dòng mới của fixture\n';
      const ownerText = 'nội dung Owner vừa lưu\n';
      if (!existsSync(portableDirectory)) await packagePortableFixture(sourceRoot, portableDirectory);
      await Promise.all([fileSystem.mkdir(projectDirectory), fileSystem.mkdir(filePath.dirname(modulePath), { recursive: true }),
        fileSystem.mkdir(filePath.join(companyRoot, 'Tools'), { recursive: true })]);
      // Company và máy chủ dùng cùng mã Portable, nhưng chạy với thư mục fixture tách khỏi dự án thật.
      await fileSystem.cp(portableDirectory, filePath.join(companyRoot, 'Tools/AgentHarness'), { recursive: true });
      await fileSystem.cp(filePath.join(repoRoot, '.agents/skills/agent-orchestrate/scripts'),
        filePath.join(companyRoot, '.agents/skills/agent-orchestrate/scripts'), { recursive: true });
      const fingerprintModuleRelativePath = '.agents/skills/agent-research/scripts/workspace_fingerprint.mjs';
      await fileSystem.cp(filePath.join(repoRoot, fingerprintModuleRelativePath),
        filePath.join(companyRoot, fingerprintModuleRelativePath));
      await fileSystem.writeFile(targetFile, originalText);
      const grantPath = filePath.join(tmpDataDir, 'ca_21b_diff_grant.json');
      await fileSystem.writeFile(grantPath, JSON.stringify({ ticket, author: 'fixture-diff-author', qa: 'fixture-diff-qa',
        ctos: { app: 'fixture-diff-cto' }, mergeCto: 'app', allowedFiles: [relativeFile],
        requiredAcceptanceCriteria: [{ id: 'AC-DIFF-01', requireRealInteraction: false }] }));
      const context = { projectDirectory, modulePath, branch };
      const { credentials } = portableCompanyCommand(context, 'company-init', [grantPath]);
      await fileSystem.writeFile(filePath.join(projectDirectory, branch, relativeFile), candidateText);
      const { revision: companyRevision } = portableCompanyCommand(context, 'company-revision', []);
      const { createIsolatedLaneWorkspace } = await import(pathToFileURL(filePath.join(portableDirectory, 'src/core/workspace_isolation.mjs')));
      const workspace = createIsolatedLaneWorkspace({ dataDir: dataDirectory, projectRoot: projectDirectory, laneId });
      await fileSystem.writeFile(filePath.join(workspace.laneDir, relativeFile), candidateText);
      const { createHarnessServer } = await import(pathToFileURL(filePath.join(portableDirectory, 'src/server.mjs')));
      const password = randomUUID();
      const fixtureApp = createHarnessServer({ repoRoot: projectDirectory, dataDir: dataDirectory, expectedPassword: password,
        m32: { policyPath: filePath.join(repoRoot, '.agents/config/model-policy.json'), authRoots: [projectDirectory],
          companyBindings: { [laneId]: { ticket, branch, companyRevision, files: [relativeFile] } } } });
      try {
        const listening = once(fixtureApp.server, 'listening');
        fixtureApp.server.listen(0, '127.0.0.1');
        await listening;
        const fixtureUrl = 'http://127.0.0.1:' + fixtureApp.server.address().port;
        let token;
        /** Gọi API fixture với phiên Owner riêng, tránh thay công việc đang hiển thị trong trình duyệt. */
        async function request(route, body, status = 200) {
          const response = await fetch(fixtureUrl + route, { method: body ? 'POST' : 'GET', headers: {
            Connection: 'close', ...(token ? { Authorization: 'Bearer ' + token } : {}),
            ...(body ? { 'Content-Type': 'application/json' } : {}),
          }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15_000) });
          const result = await response.json();
          assert.equal(response.status, status, result.error ?? route);
          return result;
        }
        token = (await request('/api/auth/login', { username: 'owner', password })).token;
        await request('/api/projects/open', { projectPath: projectDirectory });
        const { projectId } = await request('/api/model-policy');
        const { task } = await request('/api/tasks', { clientRequestId: randomUUID(),
          title: 'Ca 21b thử diff', prompt: 'Nội dung thử', taskType: 'UI_ONLY' }, 201);
        const database = new DatabaseSync(filePath.join(dataDirectory, 'harness_state.db'));
        try {
          database.prepare('UPDATE tasks SET required_cto_domains_json=? WHERE task_id=?').run('["app"]', task.taskId);
          database.prepare(`INSERT INTO lanes (lane_id,task_id,role,model,effort,worker_count,author_lineage_json,
            candidate_revision,diff_summary,status,updated_at,dispatched_generation)
            VALUES (?,?,'EXECUTOR','gpt-6-luna','max',1,'["fixture-diff-author"]','old','','OPEN',?,0)`)
            .run(laneId, task.taskId, new Date().toISOString());
        } finally {
          database.close();
        }
        const candidateInput = { laneId, orchestratorGeneration: 0 };
        const { merkleRevision } = await request('/api/integration/candidate', candidateInput);
        const evidence = filePath.join(tmpDataDir, 'ca_21b_fixture_only.md');
        await fileSystem.writeFile(evidence, [
          'Fixture cho ca kiểm Diff. Đây là dữ liệu được dựng cho bài kiểm.',
          '```json acceptance-evidence',
          JSON.stringify({
            candidateRevision: companyRevision,
            acceptanceResults: [{
              id: 'AC-DIFF-01',
              status: 'FIX_VERIFIED',
              evidenceLevel: 'INTEGRATION',
              command: 'node --test test_browser_interface.mjs',
              exitCode: 0,
              rawOutputSha256: 'a'.repeat(64),
            }],
          }),
          '```',
          '',
        ].join('\n'));
        const [qaCredential, ctoCredential] = await Promise.all([fileSystem.readFile(credentials.qa),
          fileSystem.readFile(credentials.ctos.app)]);
        portableCompanyCommand(context, 'company-qa', [companyRevision, 'PASS', evidence], qaCredential);
        portableCompanyCommand(context, 'company-cto', ['app', companyRevision, 'APPROVE', evidence], ctoCredential);
        const result = portableCompanyCommand(context, 'company-integrate', [companyRevision], ctoCredential);
        const receipt = await request('/api/integration/receipt', { ...candidateInput, expectedRevision: merkleRevision });
        assert.equal(receipt.receipt.integration.runId, result.integration.runId);
        await fileSystem.writeFile(targetFile, ownerText);

        // Chỉ dựng một dòng worker để mở Diff. Phản hồi Diff và Hoàn tác vẫn đi qua máy chủ thật.
        await page.send('Page.enable');
        await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
          const originalFetch = window.fetch.bind(window);
          window.fetch = async (resource, options) => {
            const response = await originalFetch(resource, options);
            if (new URL(resource, location.href).pathname !== '/api/orchestration/status' || !response.ok) return response;
            const data = await response.json();
            data.workers.push({ taskId: ${JSON.stringify(task.taskId)}, laneId: ${JSON.stringify(laneId)},
              state: 'RUNNING', runId: 'fixture-ca-21b-worker' });
            return Response.json(data);
          };
        })()` });
        await page.send('Page.navigate', { url: fixtureUrl + '/' });
        await page.wait(origin => location.origin === origin && Boolean(document.querySelector('#login-form')), 'đăng nhập gói Diff', fixtureUrl);
        await fillForm(page, '#login-form', { password });
        await domPresent(page, byId('open-lane-diff'));
        await page.click(byId('open-lane-diff'));
        const dialog = byId('lane-diff-dialog');
        await domPresent(page, dialog);
        await page.evaluate(selector => [...document.querySelectorAll(selector + ' button')]
          .find(button => button.textContent === 'Đã áp dụng').click(), dialog);
        const diff = await page.wait(selector => {
          const addition = document.querySelector(selector + ' .diff-addition');
          const deletion = document.querySelector(selector + ' .diff-deletion');
          return addition && deletion && { addition: addition.textContent, deletion: deletion.textContent,
            additionColor: getComputedStyle(addition).color, deletionColor: getComputedStyle(deletion).color };
        }, 'dòng thêm và dòng xóa của biên nhận', dialog);
        assert.equal(diff.addition, '+' + candidateText.trim());
        assert.equal(diff.deletion, '-' + originalText.trim());
        assert.notEqual(diff.additionColor, diff.deletionColor);
        const rollbackRoute = '/api/lanes/' + laneId + '/rollback';
        await recordResponses(page, [rollbackRoute]);
        await page.click(byId('lane-rollback'));
        await page.click(byId('confirm-lane-rollback'));
        const rollback = await page.wait(route => window.__cdpResponses[route]?.[0], 'phản hồi Hoàn tác', rollbackRoute);
        assert.equal(rollback.status, 200);
        assert.equal(rollback.data.rollback.runId, result.integration.runId);
        assert.ok(rollback.data.rollback.files.some(file => file.status === 'SKIPPED_OWNER_MODIFIED' && file.path === relativeFile));
        await page.wait(selector => document.querySelector(selector)?.textContent.includes('Giữ các tệp bạn đã sửa'),
          'giao diện báo giữ tệp đã sửa', dialog);
        assert.equal(await fileSystem.readFile(targetFile, 'utf8'), ownerText);
      } finally {
        await fixtureApp.close();
      }
    });
  } finally {
    await cleanup(() => page?.close());
    await cleanup(() => killBrowser(browser, exited, browserCdp));
    if (fixture) await cleanup(() => fileSystem.writeFile(fixture.release, '', 'utf8'));
    if (workerPid) await cleanup(async () => {
      /** Kiểm tra PID còn tồn tại và chỉ coi ESRCH là tiến trình đã thoát. */
      const isAlive = () => {
        try { process.kill(workerPid, 0); return true; }
        catch (error) { if (error.code === 'ESRCH') return false; throw error; }
      };
      try {
        await eventually(() => !isAlive(), 'worker fixture thoát', 3000);
      } catch (error) {
        if (isAlive()) process.kill(workerPid, 'SIGKILL');
        await eventually(() => !isAlive(), 'worker fixture thoát sau dừng cưỡng bức', 3000);
      }
    });
    if (app) await cleanup(async () => {
      const closing = app.close();
      app.server.closeAllConnections();
      await closing;
    });
    for (const dir of [tmpUserDataDir, tmpDataDir].filter(Boolean)) {
      await cleanup(() => fileSystem.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
    }
    if (cleanupErrors.length) throw new AggregateError(cleanupErrors, 'Dọn fixture CDP thất bại.');
  }
});


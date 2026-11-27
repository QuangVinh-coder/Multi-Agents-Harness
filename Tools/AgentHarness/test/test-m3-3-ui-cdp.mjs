
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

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
const byId = id => '[data-testid="' + id + '"]';

function actualRepoRoot() {
  let root = fileURLToPath(new URL('../../../', import.meta.url));
  while (!existsSync(path.join(root, '.agents', 'config', 'model-policy.json'))) {
    const parent = path.dirname(root);
    if (parent === root) throw new Error('Không tìm thấy .agents/config/model-policy.json.');
    root = parent;
  }
  return root;
}

async function fixtureSourceRoot(repoRoot, fixtureDir) {
  const branchRoot = fileURLToPath(new URL('../', import.meta.url));
  if (existsSync(path.join(branchRoot, 'scripts', 'package_windows.mjs'))) return branchRoot;
  const mainRoot = path.join(repoRoot, 'Tools', 'AgentHarness');
  const sourceRoot = path.join(fixtureDir, 'portable-source');
  await fs.mkdir(sourceRoot);
  for (const name of ['package.json', 'README.md', 'src', 'scripts']) {
    await fs.cp(path.join(mainRoot, name), path.join(sourceRoot, name), { recursive: true });
  }
  await fs.cp(path.join(branchRoot, 'src', 'public'), path.join(sourceRoot, 'src', 'public'), { recursive: true });
  return sourceRoot;
}

async function eventually(read, label, timeout = 12_000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    const result = await read();
    if (result) return result;
    await delay(50);
  }
  assert.fail('Hết thời gian chờ ' + label);
}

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

  close() {
    this.socket.close();
  }

  async evaluate(fn, ...args) {
    const expression = '(' + fn.toString() + ')(...' + JSON.stringify(args) + ')';
    const result = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error('Thao tác DOM qua CDP gặp lỗi.');
    return result.result.value;
  }

  async wait(fn, description, ...args) {
    return eventually(() => this.evaluate(fn, ...args), description);
  }

  click(selector) {
    return this.evaluate(selector => {
      const node = document.querySelector(selector);
      if (!node || node.disabled || node.hidden) throw new Error('Nút chưa sẵn sàng');
      node.click();
    }, selector);
  }

  change(selector, value) {
    return this.evaluate((selector, value) => {
      const input = document.querySelector(selector);
      input.value = value;
      if (input.value !== value) throw new Error('Lựa chọn chưa sẵn sàng');
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }, selector, value);
  }
}

async function debugTargets(userDataDir, browser) {
  const portsFile = path.join(userDataDir, 'DevToolsActivePort');
  const port = await eventually(async () => {
    if (browser.exitCode !== null || browser.signalCode !== null) throw new Error('Trình duyệt đã thoát trước khi mở CDP.');
    try {
      const value = Number((await fs.readFile(portsFile, 'utf8')).split(/\r?\n/)[0]);
      return Number.isInteger(value) && value > 0 ? value : null;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      return null;
    }
  }, 'cổng CDP thực tế');
  const debugUrl = 'http://127.0.0.1:' + port;
  async function read(url) {
    const response = await fetch(debugUrl + url, { signal: AbortSignal.timeout(3000) });
    assert.equal(response.status, 200);
    return response.json();
  }
  const version = await read('/json/version');
  const tab = await eventually(async () => (await read('/json/list')).find(item => item.type === 'page'), 'tab CDP');
  return { browser: version.webSocketDebuggerUrl, tab: tab.webSocketDebuggerUrl };
}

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

async function prepareFixture(base) {
  const root = path.join(base, 'plastic-unity');
  const git = path.join(base, 'git-python');
  const node = path.join(base, 'plain-node');
  const native = path.join(base, 'plain-native');
  const ux = path.join(base, 'ux-project');
  const auth = path.join(base, 'auth');
  const workerScript = path.join(base, 'sleep-worker.mjs');
  const probeScript = path.join(base, 'quota-probe.mjs');
  const release = path.join(base, 'release-worker');
  const keepAwakeScript = path.join(base, 'keep-awake-fixture.ps1');
  await Promise.all([
    '.plastic', 'ProjectSettings', '.agents/rules', '.agents/skills/sample',
  ].map(name => fs.mkdir(path.join(root, name), { recursive: true }))
    .concat([fs.mkdir(path.join(git, '.git'), { recursive: true }),
      fs.mkdir(path.join(ux, '.agents', 'rules'), { recursive: true }),
      ...[node, native, auth].map(dir => fs.mkdir(dir))]));
  await Promise.all([
    [path.join(root, 'ProjectSettings', 'ProjectVersion.txt'), 'm_EditorVersion: 6000.0.74f1'],
    [path.join(root, 'AGENTS.md'), '# Workspace rules'],
    [path.join(root, '.agents', 'rules', 'scope.md'), '# Scope'],
    [path.join(root, '.agents', 'skills', 'sample', 'SKILL.md'), '# Sample'],
    [path.join(git, '.git', 'HEAD'), 'ref: refs/heads/main\n'],
    [path.join(git, 'pyproject.toml'), '[project]\nname = "fixture"'],
    [path.join(node, 'package.json'), '{}'],
    [path.join(native, 'CMakeLists.txt'), 'project(Fixture)'],
    [path.join(ux, '.agents', 'rules', 'secure-coding.md'), '# Project rules fixture'],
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
      '  const result = req.method === "account/read" ? { account: { planType: "team" } }',
      '    : req.method === "account/rateLimits/read" ? { rateLimits: {',
      '        primary: { usedPercent: 0, windowDurationMins: 300, resetsAt },',
      '        secondary: { usedPercent: 23, windowDurationMins: 10080, resetsAt } } } : {};',
      '  if (req.id != null) console.log(JSON.stringify({ id: req.id, result }));',
      '}',
    ].join('\n')],
  ].map(([target, value]) => fs.writeFile(target, value, 'utf8')));
  return { root, git, node, native, ux, auth, workerScript, probeScript, release, keepAwakeScript,
    daemonCalls: [], awakeCalls: [], discoveryCalls: [] };
}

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
        pickFolder({ title }) {
          if (title.startsWith('Thư mục xác thực')) return fixture.auth;
          return ++pickCount === 1 ? fixture.ux : null;
        },
        networkInterfaces() {
          return {
            Wifi: [{ family: 'IPv4', address: '192.168.1.10', internal: false }],
            Tailscale: [{ family: 'IPv4', address: '100.80.1.2', internal: false }],
          };
        },
      },
      remoteControlRunner(_executable, args) {
        const [, action, , , name] = args;
        fixture.daemonCalls.push(args);
        if (action === 'start') instance = name;
        if (action === 'stop') instance = undefined;
        return { status: 0, stdout: instance
          ? 'Daemon status: registered\nInstance name: ' + instance : 'Daemon status: not registered' };
      },
      keepAwakeRunner({ action }) {
        fixture.awakeCalls.push(action);
        return { ok: true };
      },
      m32: {
        policyPath: path.join(repoRoot, '.agents', 'config', 'model-policy.json'),
        brokerDir: path.join(dataDir, 'broker'),
        authRoots: [fixture.auth, dataDir],
        executables: { codex: process.execPath, agy: null, claude: null, git: null, cm: null },
        workspaceAllowlist: ['AGENTS.md'],
        probeExecutableArgs: { codex: [fixture.probeScript] },
        discoverAccountsProbe({ forceRefresh }) {
          fixture.discoveryCalls.push(forceRefresh);
          return { codex: {
            liveVerified: true, mappedWorkspaceType: 'BUSINESS', workspaceName: 'Fixture workspace',
            primaryWindow: { usedPct: 38, windowDurationMins: 300, resetsAtIso: '2030-01-01T00:00:00.000Z' },
          } };
        },
        resolveLaunchSpec({ spec }) {
          return { ...spec, args: [fixture.workerScript, fixture.release] };
        },
      },
    });
  } finally {
    if (prior !== undefined) process.env.HARNESS_OWNER_PASSCODE = prior;
  }
}

async function domPresent(page, selector) {
  return page.wait(selector => Boolean(document.querySelector(selector)), selector, selector);
}

async function domAbsent(page, selector) {
  return page.wait(selector => document.querySelector(selector) === null, 'gỡ ' + selector, selector);
}

async function fillForm(page, selector, fields) {
  await domPresent(page, selector);
  await page.evaluate((selector, fields) => {
    const form = document.querySelector(selector);
    for (const [name, value] of Object.entries(fields)) form.elements.namedItem(name).value = value;
    form.requestSubmit();
  }, selector, fields);
}

async function recordResponses(page, routes) {
  await page.evaluate(routes => {
    const responses = Object.fromEntries(routes.map(route => [route, []]));
    const originalFetch = window.fetch.bind(window);
    window.__cdpResponses = responses;
    window.fetch = async (url, options) => {
      const response = await originalFetch(url, options);
      const pathname = new URL(url, location.href).pathname;
      if (Object.hasOwn(responses, pathname)) {
        responses[pathname].push({ method: options?.method ?? 'GET', status: response.status,
          data: await response.clone().json() });
      }
      return response;
    };
  }, routes);
}

async function packagePortableFixture(sourceRoot, outDir) {
  const packager = pathToFileURL(path.join(sourceRoot, 'scripts', 'package_windows.mjs'));
  const { packageWindowsPortable } = await import(packager.href);
  packageWindowsPortable({ sourceRoot, outDir });
}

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

  async function cleanup(action) {
    try { await action(); } catch (error) { cleanupErrors.push(error); }
  }

  try {
    tmpUserDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'harness-cdp-profile-'));
    tmpDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'harness-cdp-data-'));
    fixture = await prepareFixture(tmpDataDir);
    const sourceRoot = await fixtureSourceRoot(repoRoot, tmpDataDir);
    const { createHarnessServer } = await import(pathToFileURL(path.join(sourceRoot, 'src', 'server.mjs')).href);
    const runtime = path.join(tmpDataDir, 'runtime');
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
      const passcode = (await fs.readFile(path.join(runtime, 'owner_local_secret.key'), 'utf8')).trim();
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

    await t.test('Ca 20b.2 · Mode, Model, Effort độc lập và Fast chỉ hiện với Codex', async () => {
      async function choices(id) {
        return page.evaluate(selector => [...document.querySelector(selector).options]
          .map(option => [option.value, option.textContent]), byId(id));
      }
      assert.deepEqual(await choices('composer-mode'), [['auto_orchestrate', 'Auto-Orchestrate'],
        ['plan_only', 'Plan Only'], ['workspace_write', 'Workspace Write']]);
      assert.deepEqual(await choices('composer-effort'), [['low', 'Low'], ['medium', 'Medium'],
        ['high', 'High'], ['xhigh', 'XHigh']]);
      const model = byId('composer-model');
      const fast = byId('composer-fast-toggle');
      await page.change(model, 'gemini-4-neon');
      assert.equal(await page.evaluate(selector => document.querySelector(selector).hidden, fast), true);
      await page.change(model, 'claude-opus-5.5');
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
        return carbon?.disabled && carbon.textContent.includes('OWNER-LOCKED');
      }, model), true);
    });


    await t.test('Ca 20b.3 · Preset động, dự án đa VCS/stack và profile Codex', async () => {
      await eventually(() => streams[0]?.authenticated, 'SSE đã xác thực');
      const livePolicy = await api('/api/model-policy');
      await page.click(byId('nav-role-routing'));
      const selector = byId('preset-selector');
      const presetIds = await page.evaluate(selector =>
        [...document.querySelector(selector).options].map(option => option.value), selector);
      assert.deepEqual(presetIds, [...Object.keys(livePolicy.presets), 'custom']);
      for (const id of ['do-an-3-default', 'claude-codex-hybrid', 'all-codex', 'all-claude']) assert.ok(presetIds.includes(id));
      await page.change(selector, 'all-codex');
      assert.equal(await page.evaluate(selector => document.querySelector(selector).value,
        byId('routing-model-ORCHESTRATOR')), 'gpt-6.2-astra');
      await page.change('[aria-label="Orchestrator Effort"]', 'xhigh');
      assert.equal(await page.evaluate(selector => document.querySelector(selector).value, selector), 'custom');
      await page.click(byId('nav-role-routing'));

      const sidebar = byId('sidebar-projects');
      async function checkBadges(name, vcs, stack) {
        await page.wait((sidebar, name, vcs, stack) => {
          const project = [...document.querySelectorAll(sidebar + ' .project-list > li')].find(item =>
            item.querySelector('.project-button').textContent === name);
          if (!project) return false;
          const badges = [...project.querySelectorAll('.project-badges .badge')].map(badge => badge.textContent);
          return badges.includes(vcs) && badges.includes(stack);
        }, name + ' có đúng hai badge', sidebar, name, vcs, stack);
      }
      await checkBadges(path.basename(fixture.root), 'Plastic', 'Unity');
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
        await checkBadges(path.basename(dir), vcs, stack);
        await domAbsent(page, byId('form-open-project'));
      }
      await eventually(() => streams[0].open === false, 'hủy SSE của dự án trước');
      assert.equal(await page.evaluate(() => document.querySelector('.connection').textContent), 'Standby');
      await page.evaluate((sidebar, name) => [...document.querySelectorAll(sidebar + ' .project-button')]
        .find(button => button.textContent === name).click(), sidebar, path.basename(fixture.root));
      const addAccount = byId('btn-add-account');
      await page.wait(selector => document.querySelector(selector)?.disabled === false, '+ Add account khả dụng', addAccount);
      const accountPanel = byId('account-quota-panel');
      const before = await page.evaluate(selector => document.querySelector(selector).textContent, accountPanel);
      assert.match(before, /Chưa có số liệu live/);
      assert.doesNotMatch(before, /@|acc1-business|acc1-personal/);
      await page.click(addAccount);
      await fillForm(page, byId('form-add-account'), {
        profileId: 'cdp-codex', authDir: fixture.auth, provider: 'codex', workspaceType: 'BUSINESS', fastMode: 'auto_promo',
      });
      await domAbsent(page, byId('form-add-account'));
      await domPresent(page, byId('profile-fast-mode'));
      assert.deepEqual(await page.evaluate(selector => {
        const select = document.querySelector(selector);
        return [select.value, [...select.options].map(option => option.value)];
      }, byId('profile-fast-mode')), ['auto_promo', ['auto_promo', 'always_on', 'off']]);
      assert.match(await page.evaluate(selector => document.querySelector(selector).textContent, accountPanel), /cdp-codex/);
      const accounts = await api('/api/account-profiles?projectId=' + projectId);
      assert.ok(accounts.profiles.some(profile => profile.profileId === 'cdp-codex' &&
        profile.workspaceType === 'BUSINESS' && profile.fastMode === 'auto_promo'));
      await page.evaluate(selector => [...document.querySelectorAll(selector + ' button')]
        .find(button => button.textContent === 'Làm mới').click(), accountPanel);
      await page.wait(selector => {
        const progress = [...document.querySelectorAll(selector + ' progress')];
        return progress.length === 2 && progress[0].value === 0 && progress[1].value === 23;
      }, 'quota 5h/7d live đã hiển thị', accountPanel);
    });

    await t.test('Ca 20b.4 · Chat text an toàn, SSE worker và hai nút xử lý xung đột', async () => {
      const chat = byId('chat-stream');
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
      await page.change(byId('composer-effort'), 'xhigh');
      await page.click(fastToggle);
      assert.equal(await page.evaluate(selector => document.querySelector(selector).getAttribute('aria-pressed'),
        fastToggle), 'true');
      await page.evaluate(text => {
        const input = document.querySelector('#composer-prompt');
        input.value = text;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }));
      }, xssText);
      await page.wait(selector => document.querySelector(selector).innerText.includes('Đã tạo công việc'), 'kết quả gửi chat', chat);
      const safe = await page.evaluate((selector, text) => {
        const stream = document.querySelector(selector);
        return stream.innerText.includes(text) && !stream.querySelector('img') && window.__xss === undefined;
      }, chat, xssText);
      assert.equal(safe, true);
      const outgoingBadges = chat + ' .message.outgoing .badge';
      assert.equal(await page.evaluate(selector => document.querySelector(selector).textContent, outgoingBadges),
        'plan_only · gpt-6.2-sol · xhigh · fast=on');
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
      assert.equal(task.prompt, '[orchestrator mode=plan_only model=gpt-6.2-sol effort=xhigh fast=on]\n' + xssText);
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
      await recordResponses(page, ['/api/orchestration/status']);
      await page.change(byId('composer-mode'), 'workspace_write');
      await page.change(byId('composer-model'), 'gemini-4-neon');
      await page.change(byId('composer-effort'), 'low');
      assert.deepEqual(await page.evaluate(selector => {
        const toggle = document.querySelector(selector);
        return [toggle.hidden, toggle.getAttribute('aria-pressed')];
      }, fastToggle), [true, 'false']);
      const steeringText = 'Bổ sung yêu cầu kiểm tra.';
      const steeringBody = '[orchestrator mode=workspace_write model=gemini-4-neon effort=low fast=off]\n' + steeringText;
      await page.evaluate(value => {
        const text = document.querySelector('#composer-prompt');
        text.value = value;
        text.dispatchEvent(new Event('input', { bubbles: true }));
      }, steeringText);
      await page.click(byId('btn-send-chat'));
      await eventually(() => steeringCall?.status === 200 && steeringCall.body.kind === 'NEXT_STEP', 'chat chuyển steering');
      assert.equal(steeringCall.body.taskId, task.taskId);
      assert.equal(steeringCall.body.body, steeringBody);
      const steeringRequestId = steeringCall.body.requestId;
      assert.equal(await page.evaluate(selector => [...document.querySelectorAll(selector)].at(-1)?.textContent, outgoingBadges),
        'workspace_write · gemini-4-neon · low · fast=off');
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
      await page.click(byId('btn-conflict-finish'));
      await eventually(() => conflictDecision, 'POST resolve thành công');
      assert.deepEqual(conflictDecision, { decision: 'FINISH_THEN_PATCH', status: 200 });
      await domAbsent(page, banner);
      await fs.writeFile(fixture.release, '', 'utf8');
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
      const cleanOutDir = path.join(tmpDataDir, 'portable');
      const portableBase = process.platform === 'win32' && process.env.LOCALAPPDATA
        ? process.env.LOCALAPPDATA : os.homedir();
      const cleanDataDir = path.join(portableBase, 'ah-cdp-portable-test-' + randomUUID());
      await packagePortableFixture(sourceRoot, cleanOutDir);
      assert.equal(existsSync(path.join(cleanOutDir, '.agents')), false);

      const env = { ...process.env, HARNESS_DATA_DIR: cleanDataDir, HARNESS_PORT: '0', HARNESS_OPEN_BROWSER: '0' };
      delete env.HARNESS_M32_CONFIG;
      delete env.HARNESS_OWNER_PASSCODE;
      const portable = spawn(process.execPath, [path.join(cleanOutDir, 'src', 'server.mjs')], {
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
        const passcode = (await fs.readFile(path.join(cleanDataDir, 'owner_local_secret.key'), 'utf8')).trim();
        assert.ok(passcode.length > 0);
        const profilesDir = path.join(cleanDataDir, 'profiles');
        assert.ok((await fs.stat(profilesDir)).isDirectory());
        const authDir = path.join(profilesDir, 'portable-codex');
        await fs.mkdir(authDir);

        await page.send('Page.navigate', { url: portableUrl + '/' });
        await page.wait(origin => location.origin === origin && document.querySelector('#login-form') !== null,
          'form đăng nhập Portable', portableUrl);
        await recordResponses(page, ['/api/model-policy', '/api/account-profiles']);
        await fillForm(page, '#login-form', { password: passcode });
        await domPresent(page, byId('chat-composer'));
        const modelPolicy = await page.evaluate(() => window.__cdpResponses['/api/model-policy'][0]);
        assert.equal(modelPolicy.status, 200);
        assert.equal(modelPolicy.data.defaultPreset, 'do-an-3-default');

        const addAccount = byId('btn-add-account');
        await page.wait(selector => document.querySelector(selector)?.disabled === false,
          '+ Add account khả dụng trên Portable', addAccount);
        await page.click(addAccount);
        await fillForm(page, byId('form-add-account'), {
          profileId: 'portable-codex', authDir, provider: 'codex', workspaceType: 'BUSINESS', fastMode: 'auto_promo',
        });
        await domAbsent(page, byId('form-add-account'));
        const registration = await page.evaluate(() =>
          window.__cdpResponses['/api/account-profiles'].find(response => response.status === 201));
        assert.equal(registration?.data.profile.profileId, 'portable-codex');
        assert.equal(registration.data.profile.provider, 'codex');
        await page.wait(selector => document.querySelector(selector)?.textContent.includes('portable-codex'),
          'hiển thị profile Codex vừa thêm trên Portable', byId('account-quota-panel'));
      } finally {
        portable.kill();
        await bounded(closed, 5000, 'CLI Portable chưa thoát.').catch(async () => {
          portable.kill('SIGKILL');
          await bounded(closed, 5000, 'CLI Portable chưa thoát sau dừng cưỡng bức.');
        });
        await fs.rm(cleanDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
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
      const passcode = (await fs.readFile(path.join(runtime, 'owner_local_secret.key'), 'utf8')).trim();
      assert.equal(await page.evaluate(() => globalThis.crypto.subtle === undefined), true);
      await fillForm(page, '#login-form', { password: passcode });
      await domPresent(page, byId('chat-composer'));
      assert.equal(await page.evaluate(() => document.title), 'Agent Harness');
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
      const steeringRoute = '/api/steering';
      await recordResponses(page, [pickRoute, webRoute, registerRoute, voiceRoute, deleteRoute, doctorRoute, discoveryRoute,
        steeringRoute]);
      const history = byId('chat-history');
      const chat = byId('chat-stream');
      const threadRow = id => history + ' .thread-entry[data-task-id="' + id + '"]';
      const readOutgoing = () => page.evaluate(selector =>
        [...document.querySelectorAll(selector + ' .message.outgoing')].map(message => [
          message.querySelector('p').textContent, message.querySelector('.badge')?.textContent ?? null,
        ]), chat);
      const sendChat = text => fillForm(page, byId('chat-composer'), { prompt: text });
      async function selectProject(dir) {
        const name = path.basename(dir);
        await page.evaluate(projectName => [...document.querySelectorAll('.project-button')]
          .find(button => button.textContent === projectName).click(), name);
        await page.wait(projectName => document.querySelector('.project-heading h1')?.textContent === projectName,
          'chọn dự án ' + name, name);
      }
      await selectProject(fixture.root);
      await page.wait(() => document.querySelector('.connection')?.textContent === 'Live', 'SSE Live khi thiếu Web Crypto digest');
      const liveWithoutDigest = await eventually(() => streams.find(stream =>
        !previousStreams.has(stream) && stream.open && stream.authenticated), 'stream HTTP có Bearer khi thiếu digest');
      assert.equal(liveWithoutDigest.url.searchParams.get('projectId'), (await api('/api/model-policy')).projectId);

      const firstTurn = 'Phiên CDP kiểm tra lịch sử nhiều lượt';
      const nextTurn = 'Lượt steering tiếng Việt ' + xssText;
      await sendChat(firstTurn);
      await page.wait(selector => document.querySelector(selector)?.textContent.includes('Đã tạo công việc'),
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
      await fs.rm(fixture.release, { force: true });
      const { run } = await api('/api/workers/dispatch', {
        ...generation, role: slot.role, model: slot.model, effort: slot.effort, requestId: 'cdp-http-dispatch',
        taskId: thread.taskId, laneId, grantId: grant.grantId, profileId: 'cdp-codex',
      });
      workerPid = run.pid;
      assert.equal(run.state, 'RUNNING');
      await page.wait((selector, lane) => document.querySelector(selector)?.textContent.includes(lane + ' · RUNNING'),
        'worker đang chạy qua SSE khi thiếu digest', byId('lanes-realtime-strip'), laneId);
      await page.change(byId('composer-model'), 'gpt-6.2-sol');
      await page.change(byId('composer-effort'), 'low');
      await sendChat(nextTurn);
      const routed = await page.wait(route => window.__cdpResponses[route].find(response => response.status === 200),
        'lượt tiếp theo đi qua steering', steeringRoute);
      assert.equal(routed.data.taskId, thread.taskId);
      assert.equal(routed.data.kind, 'NEXT_STEP');
      const steeringReply = 'Đã xếp yêu cầu vào hàng đợi. Worker hiện tại tiếp tục chạy.';
      await page.wait((selector, text) => document.querySelector(selector)?.textContent.includes(text),
        'xác nhận steering đã lưu', chat, steeringReply);
      const liveOutgoing = await readOutgoing();
      assert.deepEqual(liveOutgoing.map(([text]) => text), [firstTurn, nextTurn]);
      await fs.writeFile(fixture.release, '', 'utf8');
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
        'chuyển sang dự án ngoài Account Pool', path.basename(fixture.ux));
      assert.equal(await page.evaluate(() => document.querySelector('.connection').textContent), 'Standby');

      const remoteNav = byId('nav-automation-remote');
      const remoteSwitch = byId('remote-web-access');
      const remoteInfo = byId('remote-web-info');
      const manualTranscript = 'Bản nháp CDP nhập bằng bàn phím';
      await page.evaluate(() => {
        window.SpeechRecognition = class {
          start() {
            window.__voiceLang = this.lang;
            queueMicrotask(() => {
              this.onresult({ results: [[{ transcript: 'Bản nháp CDP phiên thứ hai' }]] });
              this.onend();
            });
          }
          abort() {}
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
            async writeText(text) { window.__copiedUrls.push(text); },
          } });
          const copy = [...document.querySelectorAll(selector + ' button')].find(button => button.textContent === 'Copy URL');
          copy.click();
        }, remoteInfo);
        await page.wait(selector => document.querySelector(selector).textContent.includes('Đã sao chép URL.'),
          'Copy URL xác nhận sao chép', remoteInfo);
        assert.deepEqual(await page.evaluate(() => window.__copiedUrls), [web.data.preferredUrl]);
        assert.equal(view.steps.length, 3);
        assert.match(view.steps[2], /Thêm vào màn hình chính/);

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
        assert.deepEqual(await page.evaluate(() => [window.__voiceLang,
          document.querySelector('textarea[name="transcriptText"]').value]), ['vi-VN', 'Bản nháp CDP phiên thứ hai']);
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
      for (const agent of [/OpenAI Codex CLI/, /Google Antigravity \(Gemini 4\)/, /Anthropic Claude Code/]) {
        assert.ok(usage.titles.some(name => agent.test(name)));
      }
      for (const label of ['LOCAL_CLI_DEFAULT', 'ACCOUNT_POOL', 'REGISTERED_PROFILE', 'BUSINESS', 'PERSONAL',
        '5h', '7d', 'Chưa có số liệu live', '⚡ Fast 1.5x']) assert.ok(usage.text.includes(label), label);
      assert.ok(usage.rows.includes(38));
      assert.ok(usage.resets.includes('2030-01-01T00:00:00.000Z'));
      const nullWindows = await page.evaluate(route => window.__cdpResponses[route][0].data.agents.flatMap(agent =>
        [...agent.discoveredAccounts, ...agent.registeredProfiles].flatMap((account, index) =>
          ['5h', '7d'].flatMap((label, position) => account.windows[label] === null
            ? [{ provider: agent.provider, index, label, position }] : []))), discoveryRoute);
      for (const provider of ['antigravity', 'claude']) {
        assert.deepEqual(nullWindows.filter(window => window.provider === provider).map(window => window.label), ['5h', '7d']);
      }
      const renderedNullWindows = await page.evaluate((selector, windows) => windows.map(({ provider, index, position }) => {
        const group = document.querySelector(selector + ' section[data-provider="' + provider + '"]');
        const card = group.querySelectorAll('.account-card')[index];
        const quota = card?.querySelectorAll('.quota-window')[position];
        return { label: quota?.querySelector('.row span')?.textContent, text: quota?.textContent,
          progress: quota?.querySelectorAll('progress').length };
      }), groups, nullWindows);
      for (const [index, window] of renderedNullWindows.entries()) {
        const { provider, label } = nullWindows[index];
        assert.equal(window.label, label, provider);
        assert.equal(window.progress, 0, provider + ' ' + label);
        assert.match(window.text, /Chưa có số liệu live/);
        assert.doesNotMatch(window.text, /%/);
      }
      await page.click(byId('refresh-discovered-accounts'));
      await eventually(() => fixture.discoveryCalls.includes(true), 'làm mới tất cả thực sự đến server');
      await page.click(addAccount);
      const accountForm = byId('form-add-account');
      const authInput = accountForm + ' input[name="authDir"]';
      assert.equal(await page.evaluate(selector => document.querySelector(selector).required, authInput), false);
      await page.click(byId('browse-auth-dir'));
      await page.wait((selector, expected) => document.querySelector(selector).value === expected,
        'điền authDir bằng picker', authInput, fixture.auth);
      await fillForm(page, accountForm, { profileId: 'cdp-ux-auto', authDir: '', workspaceType: 'PERSONAL' });
      await domAbsent(page, accountForm);
      const registration = await page.wait(route => window.__cdpResponses[route].find(response =>
        response.method === 'POST' && response.status === 201), 'đăng ký profile HTTP 201', registerRoute);
      assert.equal(registration.data.profile.profileId, 'cdp-ux-auto');
      assert.equal(registration.data.profile.projectId, projectId);
      assert.ok((await fs.stat(path.join(runtime, 'profiles', 'codex-cdp-ux-auto'))).isDirectory());
      await page.wait(selector => document.querySelector(selector)?.textContent.includes('cdp-ux-auto'),
        'profile mới trên trang Accounts & Usage', groups);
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
      await page.click(rulesNav);

      const composer = '.composer textarea';
      const resizer = '.composer-resizer';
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
      await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: start.x, y: start.y, button: 'left', clickCount: 1 });
      await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: start.x, y: Math.max(0, start.y - 110), buttons: 1 });
      await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: start.x, y: Math.max(0, start.y - 110),
        button: 'left', clickCount: 1 });
      const dragged = await composerHeight();
      assert.ok(dragged > start.height && dragged <= start.max);
      await page.evaluate(selector => {
        const textarea = document.querySelector(selector);
        textarea.value = 'Nội dung tự giãn\n'.repeat(60);
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
      }, composer);
      const grown = await composerHeight();
      assert.ok(grown > dragged && grown <= start.max);
      await page.evaluate((input, handle) => {
        const textarea = document.querySelector(input);
        textarea.value = '';
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
        document.querySelector(handle).dispatchEvent(new MouseEvent('mousedown', { clientY: 100, bubbles: true }));
        window.dispatchEvent(new MouseEvent('mousemove', { clientY: 100 + innerHeight }));
        window.dispatchEvent(new MouseEvent('mouseup', { clientY: 100 + innerHeight }));
      }, composer, resizer);
      assert.equal(await composerHeight(), 56);

      const search = byId('chat-history-search');
      const draft = await page.evaluate(route => window.__cdpResponses[route].find(response => response.status === 201).data.task,
        voiceRoute);
      const draftRow = threadRow(draft.taskId);
      assert.equal(await page.evaluate(selector => {
        const section = document.querySelector(selector);
        return section.previousElementSibling.textContent === '+ New Session' &&
          section.querySelector('h2').textContent === 'Lịch sử đoạn chat' && !section.closest('.project-list');
      }, history), true);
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
      assert.match(await page.evaluate(selector => document.querySelector(selector).textContent, byId('chat-stream')),
        /Bản nháp CDP phiên thứ hai/);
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
      await page.click(typedDraftRow + ' .thread-button');
      const standbyTurn = 'Lượt tiếp theo khi dự án đang Standby';
      await sendChat(standbyTurn);
      await page.wait(selector => document.querySelector(selector)?.textContent.includes('Đã lưu tin nhắn vào phiên.'),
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
      assert.deepEqual(await readOutgoing(), standbyOutgoing);
      assert.match(await page.evaluate(selector => document.querySelector(selector).textContent, chat), /Đã lưu tin nhắn vào phiên/);

      await selectProject(fixture.root);
      await page.click(threadRow(thread.taskId) + ' .thread-button');
      assert.deepEqual(await readOutgoing(), liveOutgoing);
      const restored = await page.evaluate(selector => {
        const stream = document.querySelector(selector);
        return { messages: [...stream.querySelectorAll('.message p')].map(node => node.textContent),
          safe: !stream.querySelector('img') && window.__xss === undefined };
      }, chat);
      assert.ok(restored.safe);
      assert.ok(restored.messages.indexOf(nextTurn) < restored.messages.indexOf(steeringReply));
      await assertCleanDom(page);
    });
  } finally {
    await cleanup(() => page?.close());
    await cleanup(() => killBrowser(browser, exited, browserCdp));
    if (fixture) await cleanup(() => fs.writeFile(fixture.release, '', 'utf8'));
    if (workerPid) await cleanup(async () => {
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
      await cleanup(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
    }
    if (cleanupErrors.length) throw new AggregateError(cleanupErrors, 'Dọn fixture CDP thất bại.');
  }
});


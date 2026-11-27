import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHarnessEngine, probeCodexAppServerLive, probeAgyModelsLive } from './core/harness_engine.mjs';
import { resolveHarnessDataDir } from './core/data_dir_resolver.mjs';
import { fsError } from './core/fs_safe.mjs';
import { acquireSingleInstanceLock, defaultInstancePorts, listenOnDynamicPort } from './core/instance_lock.mjs';
import { detectProjectVcs } from './core/vcs_adapter.mjs';
import { buildQrSvgModel, discoverRemoteUrls, isAllowedRemoteHostHeader, isLoopbackHostHeader } from './core/harness_ux_helpers.mjs';

const appRoot = fileURLToPath(new URL('../', import.meta.url));
const publicDir = fileURLToPath(new URL('./public/', import.meta.url));
const possibleToolsDir = path.dirname(path.resolve(appRoot));
const defaultRepoRoot = path.basename(possibleToolsDir) === 'Tools' && path.basename(path.resolve(appRoot)) === 'AgentHarness'
  ? path.dirname(possibleToolsDir)
  : appRoot;
const STATIC_PICK_FOLDER_PS = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$dialog = New-Object System.Windows.Forms.FolderBrowserDialog
$dialog.Description = 'Select a project folder'
$dialog.ShowNewFolderButton = $false
try {
  if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
    [Console]::WriteLine($dialog.SelectedPath)
  }
} finally {
  $dialog.Dispose()
}
`;
const maxBodyBytes = 1024 * 1024;
const staticFiles = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
]);
const orchestrationRoutes = new Map([
  ['GET /api/model-policy', ['modelPolicy', []]],
  ['GET /api/account-profiles', ['profiles', ['projectId']]],
  ['POST /api/account-profiles', ['registerProfile', ['projectId', 'profileId', 'provider', 'workspaceType'],
    ['authDir', 'autoCreateAuthDir', 'fastMode', 'priority']]],
  ['GET /api/account-profiles/usage', ['profileUsage', ['projectId', 'profileId']]],
  ['POST /api/orchestration/grants', ['grant', ['taskId', 'ownerApprovalOlId', 'slots'], ['presetId', 'autoFallbackSunset']]],
  ['GET /api/orchestration/status', ['orchestrationStatus', ['projectId']]],
  ['POST /api/orchestration/start', ['start', ['projectId', 'profileId', 'orchestratorGeneration']]],
  ['POST /api/orchestration/resume', ['resume', ['orchestratorGeneration']]],
  ['POST /api/workers/dispatch', ['dispatch', ['orchestratorGeneration', 'requestId', 'taskId', 'laneId', 'grantId', 'role', 'model', 'effort', 'profileId']]],
  ['POST /api/workers/commit', ['commit', ['orchestratorGeneration', 'runId']]],
  ['POST /api/steering', ['steer', ['orchestratorGeneration', 'requestId', 'taskId', 'body'], ['kind', 'laneIds']]],
  ['POST /api/steering/resolve', ['resolveSteering', ['orchestratorGeneration', 'steeringId', 'decision']]],
  ['GET /api/events/stream', ['stream', ['projectId']]],
  ['POST /api/storage/janitor', ['janitor', []]],
  ['POST /api/integration/candidate', ['candidate', ['laneId', 'orchestratorGeneration']]],
  ['POST /api/integration/receipt', ['receipt', ['laneId', 'orchestratorGeneration', 'expectedRevision']]],
  ['GET /api/startup/doctor', ['doctor', []]],
]);

function errorResponse(error) {
  const code = error?.code ?? '';
  const fail = (status, name = code) => ({ ok: false, status, error: name });
  if (error?.errcode === 5 || error?.errcode === 6 || code === 'ERR_HARNESS_DB_BUSY') return fail(503, 'ERR_HARNESS_DB_BUSY');
  if (['ERR_M32_NOT_CONFIGURED', 'ERR_BROKER_BUSY', 'ERR_WORKERS_CLOSING', 'ERR_ORCHESTRATOR_CLOSING',
    'ERR_JANITOR_CLOSING', 'ERR_PROVIDER_ADAPTER_UNAVAILABLE', 'ERR_PROCESS_IDENTITY_UNKNOWN',
    'ERR_DOCTOR_PROJECT_UNAVAILABLE'].includes(code)) return fail(503);
  if (code === 'ERR_SUBAGENT_SPAWN_LOCKED') return fail(429);
  if (code === 'ERR_PROFILE_WORKSPACE_MISMATCH') return fail(409);
  if (/^ERR_(?:POLICY_|FANOUT_|PROJECT_MISMATCH$|AUTH_DIR_NOT_ALLOWED$|OWNER_REQUIRED$|GRANT_NOT_APPROVED$|GRANT_SLOT_MISMATCH$|PROVIDER_MODEL_MISMATCH$|CUSTOM_PROVIDER_NOT_ALLOWED$)/.test(code)) return fail(403);
  if (/^ERR_[A-Z_]+_NOT_FOUND$/.test(code)) return fail(404);
  if (/^ERR_INVALID_/.test(code) || code === 'ERR_MERKLE_MANIFEST_INVALID') return fail(400);
  if (/^ERR_(?:STALE_|IDEMPOTENCY_|PROFILE_LEASE_|PROFILE_ALREADY_|LANE_|ORCHESTRATOR_|SCOPE_CONFLICT_|STEERING_ALREADY_|COMPANY_RECEIPT_|PHYSICAL_RECEIPT_|REVISION_|VOICE_TICKET_|ARCHIVE_VERIFY_|WORKER_NOT_EXITED$|WORKSPACE_)/.test(code)) return fail(409);
  return fail(500, 'INTERNAL_SERVER_ERROR');
}

function runtimeDataDir() {
  return process.env.HARNESS_DATA_DIR || path.join(os.tmpdir(), 'AgentHarness_RuntimeData');
}

function sendJson(response, result) {
  const status = result.status && typeof result.status === 'object' ? (result.ok ? 200 : 503) : result.status ?? 200;
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  response.end(JSON.stringify(result));
}

async function readBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size <= maxBodyBytes) chunks.push(chunk);
  }
  if (size > maxBodyBytes) return { error: 'PAYLOAD_TOO_LARGE', status: 413 };
  if (size === 0) return { body: {} };
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (body && typeof body === 'object' && !Array.isArray(body)) return { body };
  } catch {}
  return { error: 'INVALID_JSON_BODY', status: 400 };
}

function getBearerToken(request) {
  return /^Bearer +([^\s,]+)$/i.exec(request.headers.authorization ?? '')?.[1] ?? null;
}

export function createHarnessServer(options = {}) {
  return createServer(options);
}

function createServer({ repoRoot = defaultRepoRoot, dataDir = runtimeDataDir(), system = {}, ...engineOptions }, health) {
  const { m32 } = engineOptions;
  const engine = createHarnessEngine({ ...engineOptions, repoRoot, dataDir });
  const remoteWebAccess = { enabled: false, companion: null };
  let remoteChange = Promise.resolve();
  let shuttingDown = false;

  function remoteWebStatus() {
    const primary = server.address();
    const companion = remoteWebAccess.companion?.address();
    const localUrl = primary?.port ? 'http://127.0.0.1:' + primary.port : null;
    const remotePort = companion?.port ?? primary?.port;
    const urls = remoteWebAccess.enabled && remotePort ? discoverRemoteUrls({
      port: remotePort, networkInterfaces: system?.networkInterfaces?.(),
    }) : { preferredUrl: null, tailscaleUrls: [], lanUrls: [] };
    const { preferredUrl, tailscaleUrls, lanUrls } = urls;
    const bindScope = companion || ['0.0.0.0', '::'].includes(primary?.address) ? 'all_interfaces' : 'loopback_only';
    return {
      ok: true, enabled: remoteWebAccess.enabled, bindScope, preferredUrl, tailscaleUrls, lanUrls, localUrl,
      qrSvg: preferredUrl ? buildQrSvgModel(preferredUrl) : null,
      pwaInstructions: 'Kết nối điện thoại với Tailscale hoặc mạng LAN tin cậy, quét mã QR và đăng nhập bằng khóa Owner trong tệp owner_local_secret.key. Khi đã vào Harness, chọn “Thêm vào màn hình chính” trong menu trình duyệt.',
    };
  }

  function stopCompanion(response) {
    const companion = remoteWebAccess.companion;
    remoteWebAccess.companion = null;
    if (!companion) return Promise.resolve();
    const onCompanion = companion.sockets.has(response?.req.socket);
    const closed = new Promise((resolve, reject) => {
      companion.close((error) => error ? reject(error) : resolve());
    });
    if (onCompanion) {
      response.setHeader('Connection', 'close');
      for (const socket of companion.sockets) {
        if (socket !== response.req.socket) socket.destroy();
      }
      response.once('finish', () => response.req.socket.end());
      closed.catch(() => {});
      return Promise.resolve();
    }
    for (const socket of companion.sockets) socket.destroy();
    return closed;
  }

  function setRemoteWebAccess(token, { enabled }, response) {
    if (typeof enabled !== 'boolean') return { ok: false, status: 400, error: 'ERR_INVALID_REMOTE_WEB_ACCESS' };
    const change = remoteChange.then(async () => {
      if (shuttingDown) return { ok: false, status: 503, error: 'ERR_REMOTE_WEB_CLOSING' };
      const auth = engine.requireOwner(token);
      if (!auth.ok) return auth;
      const wasEnabled = remoteWebAccess.enabled;
      if (enabled && !wasEnabled) {
        const primary = server.address();
        if (!primary?.port) return { ok: false, status: 503, error: 'ERR_REMOTE_WEB_NOT_LISTENING' };
        engine.prepareRemoteLogin();
        if (!['0.0.0.0', '::'].includes(primary.address)) {
          const companion = http.createServer((request, reply) => serve(request, reply, true));
          companion.sockets = new Set();
          companion.on('connection', (socket) => {
            companion.sockets.add(socket);
            socket.once('close', () => companion.sockets.delete(socket));
          });
          try {
            await new Promise((resolve, reject) => {
              companion.once('error', reject);
              companion.listen({ port: 0, host: '0.0.0.0' }, () => {
                companion.off('error', reject);
                resolve();
              });
            });
          } catch {
            return { ok: false, status: 503, error: 'ERR_REMOTE_WEB_BIND_FAILED' };
          }
          remoteWebAccess.companion = companion;
        }
      }
      remoteWebAccess.enabled = enabled;
      if (!enabled) await stopCompanion(response);
      try { return remoteWebStatus(); }
      catch (error) {
        if (enabled && !wasEnabled) {
          remoteWebAccess.enabled = false;
          await stopCompanion(response);
        }
        throw error;
      }
    });
    remoteChange = change.catch(() => {});
    return change;
  }

  async function pickFolder(token, { title }) {
    const auth = engine.requireOwner(token);
    if (!auth.ok) return auth;
    if (title !== undefined && typeof title !== 'string') {
      return { ok: false, status: 400, error: 'ERR_INVALID_PICK_FOLDER_TITLE' };
    }
    let selected;
    if (system?.pickFolder) {
      const picked = await system.pickFolder({ title });
      selected = typeof picked === 'string' ? picked : picked?.path;
    } else {
      if (process.platform !== 'win32') return { ok: false, status: 501, error: 'ERR_PICK_FOLDER_WINDOWS_REQUIRED' };
      const result = await new Promise((resolve) => {
        const child = spawn('powershell.exe', ['-NoProfile', '-STA', '-Command', STATIC_PICK_FOLDER_PS], {
          shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
        });
        let stdout = '';
        child.stdout.setEncoding('utf8');
        child.stdout.on('data', (chunk) => { stdout += chunk; });
        child.stderr.resume();
        const timer = setTimeout(() => {
          resolve({ status: 504 });
          try { child.kill(); } catch {}
        }, 120000);
        child.once('error', () => {
          clearTimeout(timer);
          resolve({ status: 503 });
        });
        child.once('close', (code) => {
          clearTimeout(timer);
          resolve(code === 0 ? { status: 200, stdout } : { status: 503 });
        });
      });
      if (result.status !== 200) {
        return { ok: false, status: result.status, error: 'ERR_PICK_FOLDER_FAILED' };
      }
      selected = result.stdout.replace(/[\r\n]+$/, '');
    }
    return { ok: true, status: 200, cancelled: !selected, path: selected || null };
  }
  const getRoutes = new Map([
    ['/api/state', (token) => engine.getFullHarnessState(token)],
    ['/api/usage', async (_token, url) => {
      const offline = url.searchParams.get('offline');
      const codexProbe = offline === 'codex' ? null : await probeCodexAppServerLive({ timeoutMs: 8000 });
      return {
        ok: true,
        status: 200,
        ...engine.getUsageSnapshot({ simulateOfflinePlatform: offline, codexProbe }),
      };
    }],
    ['/api/audit', (token) => engine.getAuditLog(token)],
    ['/api/project/rules-and-skills', () => ({ ok: true, status: 200, ...engine.getActiveProjectScan() })],
    ['/api/timeline', (token, url) => engine.getTaskTimeline(token, { taskId: url.searchParams.get('taskId') })],
    ['/api/reviews/shadow-diff', (token, url) => engine.getShadowDiffs(token, { taskId: url.searchParams.get('taskId') })],
    ['/api/remote/status', (token, url) => engine.getRemoteControlStatus(token, { keepAwakePath: url.searchParams.get('keepAwakePath') })],
    ['/api/remote/pending-approvals', (token) => engine.getPendingRemoteApprovals(token)],
    ['/api/live/codex', async () => {
      const live = await probeCodexAppServerLive();
      return { ok: live.liveVerified, status: live.liveVerified ? 200 : 503, ...live };
    }],
    ['/api/live/agy-models', () => {
      const live = probeAgyModelsLive();
      return { ok: live.liveVerified, status: live.liveVerified ? 200 : 503, ...live };
    }],
  ]);
  const postRoutes = new Map([
    ['/api/auth/logout', (token) => engine.logout(token)],
    ['/api/tasks', engine.createTask],
    ['/api/tickets/voice-draft', engine.createVoiceTicketDraft],
    ['/api/tickets/confirm-draft', engine.confirmVoiceTicketDraft],
    ['/api/tickets/discard-draft', engine.discardVoiceTicketDraft],
    ['/api/grants/approve', engine.approveGrant],
    ['/api/usage/circuit-breaker', engine.evaluateCircuitBreaker],
    ['/api/lanes/dispatch', engine.dispatchLane],
    ['/api/lanes/mutate-diff', engine.mutateLaneDiff],
    ['/api/mailbox/send', engine.sendMessage],
    ['/api/verdicts', engine.recordVerdict],
    ['/api/lanes/integrate', engine.integrateLane],
    ['/api/timeline/ingest', engine.ingestTimeline],
    ['/api/reviews/shadow-diff', engine.createShadowDiff],
    ['/api/reviews/shadow-diff/adjudicate', engine.adjudicateShadowDiff],
    ['/api/remote/approve', engine.submitRemoteApproval],
    ['/api/workspace/switch', (token, body) => engine.switchWorkspace(token, body.targetWorkspace ?? body.workspaceType)],
    ['/api/workspace/reset-cooldown', engine.resetWorkspaceCooldown],
    ['/api/agent/simulate-429', engine.simulateQuota429Failover],
    ['/api/agent/reconcile', engine.runWindowsReconcile],
    ['/api/agent/test-grant', engine.runWindowsGrantCheck],
    ['/api/projects/open', (token, body) => engine.openProject(token, body)],
  ]);
  const ownerGetRoutes = new Map([
    ['/api/accounts/discovered', (token, url) => engine.discoverLocalCliAccounts(token, { forceRefresh: url.searchParams.get('refresh') === '1' })],
    ['/api/project/rules-and-skills/merged', (token, url) => engine.getMergedRulesAndSkills(token, { projectPath: url.searchParams.get('projectPath') })],
    ['/api/remote/web-access', remoteWebStatus],
  ]);
  const ownerPostRoutes = new Map([
    ['/api/system/pick-folder', pickFolder],
    ['/api/project/rules-and-skills/inheritance', (token, { projectPath, inheritGlobalCore }) => typeof inheritGlobalCore === 'boolean'
      ? engine.getMergedRulesAndSkills(token, { projectPath, inheritGlobalCore })
      : { ok: false, status: 400, error: 'ERR_INVALID_PROJECT_INHERITANCE' }],
    ['/api/remote/control', engine.controlRemoteDaemon],
    ['/api/remote/keep-awake', engine.controlKeepAwake],
    ['/api/remote/web-access', setRemoteWebAccess],
    ['/api/tasks/delete', engine.deleteSessionTask],
  ]);

  async function handleOrchestration(request, response, url, [operation, required, optional = []], token, auth) {
    if (auth.session.role !== 'OWNER') return sendJson(response, { ok: false, status: 403, error: 'ERR_OWNER_REQUIRED' });
    if (operation !== 'doctor' && m32 === undefined) {
      return sendJson(response, { ok: false, status: 503, error: 'ERR_M32_NOT_CONFIGURED' });
    }
    let input;
    if (request.method === 'POST') {
      const payload = await readBody(request);
      if (payload.error) return sendJson(response, { ok: false, status: payload.status, error: payload.error });
      if (url.search) throw fsError('ERR_INVALID_ORCHESTRATION_PAYLOAD');
      input = payload.body;
    } else {
      input = Object.fromEntries(url.searchParams);
      if (url.searchParams.size !== Object.keys(input).length) throw fsError('ERR_INVALID_ORCHESTRATION_PAYLOAD');
    }
    if (required.some((key) => !Object.hasOwn(input, key)) ||
      Object.keys(input).some((key) => !required.includes(key) && !optional.includes(key))) {
      throw fsError('ERR_INVALID_ORCHESTRATION_PAYLOAD');
    }
    if (operation === 'stream' && request.headers['last-event-id'] !== undefined) input.lastEventId = request.headers['last-event-id'];
    const result = await engine.orchestrationRequest(operation, token, input, response);
    if (result !== null) sendJson(response, result);
  }

  async function handle(request, response, companionRequest = false) {
    const host = request.headers.host;
    const peer = request.socket.remoteAddress;
    const localPeer = peer === '127.0.0.1' || peer === '::1' || peer === '::ffff:127.0.0.1';
    const remoteRequest = companionRequest || !isLoopbackHostHeader(host) || !localPeer;
    if (remoteRequest && (!remoteWebAccess.enabled || !isAllowedRemoteHostHeader(host, { remoteEnabled: true }))) {
      return sendJson(response, { ok: false, status: 403, error: 'LOCAL_HOST_REQUIRED' });
    }
    let url;
    try {
      url = new URL(request.url, 'http://127.0.0.1');
    } catch {
      return sendJson(response, { ok: false, status: 400, error: 'INVALID_REQUEST_URL' });
    }
    const token = getBearerToken(request);
    const isStatic = request.method === 'GET' && staticFiles.has(url.pathname);
    const isLogin = request.method === 'POST' && url.pathname === '/api/auth/login';
    const isPublicRemoteRoute = (isStatic || isLogin) && request.url.split('?', 1)[0] === url.pathname;
    const remoteAuth = remoteRequest && !isPublicRemoteRoute ? engine.requireOwner(token) : null;
    if (remoteAuth && !remoteAuth.ok) return sendJson(response, remoteAuth);
    if (isLogin) {
      const payload = await readBody(request);
      if (payload.error) return sendJson(response, { ok: false, status: payload.status, error: payload.error });
      if (remoteRequest && !remoteWebAccess.enabled) {
        return sendJson(response, { ok: false, status: 403, error: 'LOCAL_HOST_REQUIRED' });
      }
      return sendJson(response, engine.login(payload.body, { remote: remoteRequest }));
    }
    if (health && request.method === 'GET' && url.pathname === '/api/health' &&
      request.socket.remoteAddress === '127.0.0.1') {
      return sendJson(response, health);
    }
    if (isStatic) {
      const [file, contentType] = staticFiles.get(url.pathname);
      const contents = await fs.promises.readFile(path.join(publicDir, file));
      response.writeHead(200, { 'Content-Type': contentType, 'X-Content-Type-Options': 'nosniff' });
      return response.end(contents);
    }
    const ownerRoute = request.method === 'GET' ? ownerGetRoutes.get(url.pathname)
      : request.method === 'POST' ? ownerPostRoutes.get(url.pathname) : undefined;
    const route = ownerRoute ?? (request.method === 'GET' ? getRoutes.get(url.pathname)
      : request.method === 'POST' ? postRoutes.get(url.pathname) : undefined);
    const orchestrationRoute = orchestrationRoutes.get(request.method + ' ' + url.pathname);
    if (!route && !orchestrationRoute) return sendJson(response, { ok: false, status: 404, error: 'NOT_FOUND' });
    const auth = remoteAuth ?? (ownerRoute ? engine.requireOwner(token) : engine.requireAuth(token));
    if (!auth.ok) return sendJson(response, auth);
    if (orchestrationRoute) return handleOrchestration(request, response, url, orchestrationRoute, token, auth);
    if (request.method === 'GET') return sendJson(response, await route(token, url));
    const payload = await readBody(request);
    if (payload.error) return sendJson(response, { ok: false, status: payload.status, error: payload.error });
    return sendJson(response, await route(token, payload.body, response));
  }

  function serve(request, response, companionRequest) {
    handle(request, response, companionRequest).catch((error) => {
      if (response.destroyed) return;
      if (response.headersSent) {
        response.destroy();
        return;
      }
      sendJson(response, errorResponse(error));
    });
  }
  const server = http.createServer((request, response) => serve(request, response, false));
  let closing;
  function close() {
    closing ??= (async () => {
      try {
        shuttingDown = true;
        engine.beginClose();
        const closePrimary = server.listening
          ? new Promise((resolve, reject) => {
            server.close((error) => error ? reject(error) : resolve());
            server.closeIdleConnections();
          }) : Promise.resolve();
        const closeRemote = remoteChange.then(() => {
          remoteWebAccess.enabled = false;
          return stopCompanion();
        });
        await Promise.all([closePrimary, closeRemote]);
      } finally {
        await engine.close();
      }
    })();
    return closing;
  }

  return { server, engine, close };
}

const BUNDLED_DEFAULT_POLICY = {
  "schemaVersion": 2,
  "updatedAt": "2026-11-26T22:24:00+07:00",
  "ownerApprovalOlId": "OL-2026-11-26-A32",
  "routingPolicy": {
    "mode": "live_usage_dynamic",
    "replacesFixedRatio": "70_30_removed_per_outsider_audit",
    "orchestratorQuotaFloorPct": 20,
    "circuitBreakerThresholdPct": 15,
    "usageProbeMinCacheSeconds": 60,
    "preferCrossProviderReview": true
  },
  "fastModePolicy": {
    "provider": "codex",
    "configKey": "service_tier",
    "configValue": "fast",
    "speedMultiplier": 1.5,
    "promoFreeWorkspaces": ["BUSINESS"],
    "promoFreeUntilLocal": "2026-12-31T23:59:59+07:00",
    "promoCutoffUtc": "2026-12-31T17:00:00Z",
    "allowedProfileModes": ["auto_promo", "always_on", "off"],
    "defaultProfileMode": "auto_promo",
    "evaluateAtDispatchTime": true
  },
  "banned": {
    "models": ["gemini-3.8-flash", "gemini-flash", "gemini-flash-lite"],
    "crossEcosystem": ["claude-inside-antigravity"],
    "efforts": {
      "claude": ["max"]
    }
  },
  "providers": {
    "antigravity": {
      "displayName": "Google Antigravity (Gemini 4)",
      "cli": "agy",
      "profileFlag": "--app-data-dir",
      "usageCommand": ["agy", "--print", "/usage", "--output-format", "json"],
      "modelsCommand": ["agy", "models"],
      "efforts": ["low", "medium", "high", "xhigh"],
      "models": {
        "gemini-pro-orchestrator-neon": { "label": "Orchestrator (Neon)", "roles": ["ORCHESTRATOR"] },
        "gemini-pro-orchestrator-argon": { "label": "Orchestrator (Argon)", "roles": ["ORCHESTRATOR"], "sunsetAt": "2026-11-30T00:00:00+07:00", "fallbackModel": "gemini-pro-orchestrator-neon" },
        "gemini-4-neon": { "label": "Gemini 4 Neon", "roles": ["ORCHESTRATOR", "PLANNER", "RESEARCHER", "CTO"] },
        "gemini-4-argon": { "label": "Gemini 4 Argon", "roles": ["ORCHESTRATOR", "PLANNER", "CTO"], "sunsetAt": "2026-11-30T00:00:00+07:00", "fallbackModel": "gemini-4-neon", "fallbackEffort": "xhigh" },
        "gemini-4-hydrogen": { "label": "Gemini 4 Hydrogen", "roles": ["COMMENTER"], "minEffort": "high" },
        "gemini-4-carbon": { "label": "Gemini 4 Carbon", "ownerLocked": true }
      }
    },
    "codex": {
      "displayName": "OpenAI Codex CLI (GPT-6.2)",
      "cli": "codex",
      "profileEnv": "CODEX_HOME",
      "supportsMultiWorkspaceDiscovery": true,
      "supportsFastMode": true,
      "efforts": ["low", "medium", "high", "xhigh"],
      "models": {
        "gpt-6.2-sol": { "label": "GPT-6.2 Sol", "roles": ["ORCHESTRATOR", "LEAD", "EXECUTOR", "TESTER"] },
        "gpt-6.2-astra": { "label": "GPT-6.2 Astra", "roles": ["ORCHESTRATOR", "PLANNER", "LEAD", "CTO", "TESTER"] }
      }
    },
    "claude": {
      "displayName": "Anthropic Claude Code",
      "cli": "claude",
      "profileEnv": "CLAUDE_CONFIG_DIR",
      "efforts": ["low", "medium", "high", "xhigh"],
      "models": {
        "claude-opus-5.5": { "label": "Claude Opus 5.5", "roles": ["ORCHESTRATOR", "PLANNER", "CTO", "REVIEWER"] },
        "claude-sonnet-5.5": { "label": "Claude Sonnet 5.5", "roles": ["EXECUTOR", "TESTER", "LEAD"] }
      }
    }
  },
  "customProviderSchema": {
    "requiredFields": ["id", "displayName", "cli", "modelFlag", "effortFlag", "models"],
    "optionalFields": ["profileEnv", "profileFlag", "usageCommand", "supportsFastMode"]
  },
  "defaultPreset": "do-an-3-default",
  "presets": {
    "do-an-3-default": {
      "label": "Do an 3 Default (Gemini + Codex)",
      "description": "Preset chuẩn theo luật dự án: Gemini điều phối/khảo sát/chú thích C#, Codex thực thi & kiểm định, định tuyến linh hoạt theo Live Usage 5h/7d.",
      "hardPins": {
        "EXECUTOR": { "provider": "codex", "model": "gpt-6.2-sol", "effort": "high" },
        "RESEARCHER": { "provider": "antigravity", "model": "gemini-4-neon", "effort": "high" },
        "COMMENTER": { "provider": "antigravity", "model": "gemini-4-hydrogen", "effort": "high", "appliesTo": "unity-csharp-only" }
      },
      "roles": {
        "ORCHESTRATOR": { "provider": "antigravity", "model": "gemini-4-neon", "effort": "high", "userSelectableEffort": true },
        "PLANNER": { "provider": "antigravity", "model": "gemini-4-neon", "effort": "high" },
        "RESEARCHER": { "provider": "antigravity", "model": "gemini-4-neon", "effort": "high" },
        "LEAD": { "provider": "codex", "model": "gpt-6.2-sol", "effort": "xhigh" },
        "EXECUTOR": { "provider": "codex", "model": "gpt-6.2-sol", "effort": "high" },
        "TESTER": { "provider": "codex", "model": "gpt-6.2-sol", "effort": "high" },
        "CTO": { "provider": "codex", "model": "gpt-6.2-astra", "effort": "medium" },
        "COMMENTER": { "provider": "antigravity", "model": "gemini-4-hydrogen", "effort": "high" }
      }
    },
    "claude-codex-hybrid": {
      "label": "Claude Code + Codex Hybrid",
      "description": "Dành cho người dùng kết hợp Claude Code điều phối/review với Codex thực thi tốc độ cao.",
      "roles": {
        "ORCHESTRATOR": { "provider": "claude", "model": "claude-opus-5.5", "effort": "high", "userSelectableEffort": true },
        "PLANNER": { "provider": "claude", "model": "claude-opus-5.5", "effort": "high" },
        "RESEARCHER": { "provider": "claude", "model": "claude-opus-5.5", "effort": "medium" },
        "LEAD": { "provider": "codex", "model": "gpt-6.2-sol", "effort": "xhigh" },
        "EXECUTOR": { "provider": "codex", "model": "gpt-6.2-sol", "effort": "high" },
        "TESTER": { "provider": "codex", "model": "gpt-6.2-sol", "effort": "high" },
        "CTO": { "provider": "claude", "model": "claude-opus-5.5", "effort": "medium" }
      }
    },
    "all-codex": {
      "label": "All-Codex Team",
      "description": "Dành cho người dùng chỉ sử dụng gói Codex Subscription.",
      "roles": {
        "ORCHESTRATOR": { "provider": "codex", "model": "gpt-6.2-astra", "effort": "medium", "userSelectableEffort": true },
        "PLANNER": { "provider": "codex", "model": "gpt-6.2-astra", "effort": "medium" },
        "RESEARCHER": { "provider": "codex", "model": "gpt-6.2-astra", "effort": "medium" },
        "LEAD": { "provider": "codex", "model": "gpt-6.2-sol", "effort": "xhigh" },
        "EXECUTOR": { "provider": "codex", "model": "gpt-6.2-sol", "effort": "high" },
        "TESTER": { "provider": "codex", "model": "gpt-6.2-sol", "effort": "high" },
        "CTO": { "provider": "codex", "model": "gpt-6.2-astra", "effort": "medium" }
      }
    },
    "all-claude": {
      "label": "All-Claude Code Team",
      "description": "Dành cho người dùng chỉ sử dụng Claude Code.",
      "roles": {
        "ORCHESTRATOR": { "provider": "claude", "model": "claude-opus-5.5", "effort": "high", "userSelectableEffort": true },
        "PLANNER": { "provider": "claude", "model": "claude-opus-5.5", "effort": "high" },
        "RESEARCHER": { "provider": "claude", "model": "claude-opus-5.5", "effort": "medium" },
        "LEAD": { "provider": "claude", "model": "claude-opus-5.5", "effort": "medium" },
        "EXECUTOR": { "provider": "claude", "model": "claude-sonnet-5.5", "effort": "high" },
        "TESTER": { "provider": "claude", "model": "claude-sonnet-5.5", "effort": "high" },
        "CTO": { "provider": "claude", "model": "claude-opus-5.5", "effort": "medium" }
      }
    }
  }
};

function productionOrchestration(projectPath, dataDir) {
  const configured = process.env.HARNESS_M32_CONFIG;
  const policyPath = path.join(projectPath, '.agents', 'config', 'model-policy.json');
  if (!configured) {
    let resolvedPolicyPath = policyPath;
    if (!fs.existsSync(policyPath)) {
      fs.mkdirSync(dataDir, { recursive: true });
      const fallbackPolicyPath = path.join(dataDir, 'default-model-policy.json');
      try {
        fs.writeFileSync(fallbackPolicyPath, JSON.stringify(BUNDLED_DEFAULT_POLICY, null, 2) + '\n',
          { encoding: 'utf8', flag: 'wx' });
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
      }
      resolvedPolicyPath = fallbackPolicyPath;
    }
    const defaultProfilesDir = path.join(dataDir, 'profiles');
    fs.mkdirSync(defaultProfilesDir, { recursive: true });
    return { policyPath: resolvedPolicyPath, brokerDir: path.join(dataDir, 'broker'), authRoots: [defaultProfilesDir] };
  }
  try {
    if (!path.isAbsolute(configured)) throw fsError('ERR_MODEL_POLICY_INVALID');
    const settings = JSON.parse(fs.readFileSync(configured, 'utf8'));
    if (!settings || typeof settings !== 'object' || Array.isArray(settings) ||
      settings.policyPath !== undefined && !path.isAbsolute(settings.policyPath)) throw fsError('ERR_MODEL_POLICY_INVALID');
    return {
      policyPath: settings.policyPath ?? policyPath, brokerDir: settings.brokerDir ?? path.join(dataDir, 'broker'),
      authRoots: settings.authRoots, executables: settings.executables, customProviders: settings.customProviders,
      customAllowlist: settings.customAllowlist, workspaceAllowlist: settings.workspaceAllowlist,
      candidateAllowlist: settings.candidateAllowlist, companyBindings: settings.companyBindings, taskScopes: settings.taskScopes,
    };
  } catch (cause) {
    throw fsError('ERR_MODEL_POLICY_INVALID', {}, cause);
  }
}

function preferredPorts() {
  const override = process.env.HARNESS_PORT ?? process.env.PORT;
  if (override === undefined) return defaultInstancePorts;
  const port = Number(override);
  if (!/^\d+$/.test(override) || !Number.isInteger(port) || port > 65535) {
    throw fsError('ERR_INSTANCE_INVALID_PORT');
  }
  return [port, ...defaultInstancePorts.filter((candidate) => candidate !== port)];
}

function announce(url) {
  console.log(`Agent Harness ${url}`);
  if (process.platform !== 'win32' || process.env.HARNESS_OPEN_BROWSER !== '1') return;
  const report = (error) => console.error('ERR_INSTANCE_BROWSER_OPEN', error.code ?? error.message);
  try {
    const browser = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], {
      shell: false, windowsHide: true, detached: true, stdio: 'ignore',
    });
    browser.once('error', report);
    browser.unref();
  } catch (error) {
    report(error);
  }
}

async function runCli() {
  let handle;
  let app;
  let stopped = false;
  let ready = false;
  let closing;
  const report = (error) => {
    console.error(error);
    process.exitCode = 1;
  };
  const shutdown = () => {
    closing ??= (async () => {
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
      try {
        if (app) {
          const closed = app.close();
          app.server.closeAllConnections();
          await closed;
        }
      } finally {
        app?.server.off('error', onError);
        if (handle?.mode === 'NEW_INSTANCE') await handle.release();
      }
    })();
    return closing;
  };
  const stop = () => {
    stopped = true;
    if (ready) shutdown().catch(report);
  };
  const onError = (error) => {
    report(error);
    stop();
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  try {
    const ports = preferredPorts();
    const projectPath = defaultRepoRoot === appRoot ? null :
      detectProjectVcs(defaultRepoRoot).root ?? (fs.existsSync(path.join(defaultRepoRoot, 'AGENTS.md')) ? defaultRepoRoot : null);
    const { dataDir } = resolveHarnessDataDir({ appDir: appRoot, projectPath, mode: 'production' });
    handle = await acquireSingleInstanceLock({ dataDir, preferredPorts: ports });
    if (stopped) return;
    if (handle.mode === 'EXISTING_INSTANCE') {
      announce(handle.url);
      return;
    }
    const { pid, instanceId } = handle;
    const repoRoot = projectPath ?? defaultRepoRoot;
    const m32 = productionOrchestration(repoRoot, handle.dataDir);
    app = createServer({ repoRoot, dataDir: handle.dataDir, m32 },
      { ok: true, service: 'agent-harness', pid, instanceId });
    const binding = await listenOnDynamicPort(app.server, { ports: handle.ports });
    app.server.on('error', onError);
    if (stopped) return;
    await handle.publish(binding);
    if (stopped) return;
    announce(binding.url);
    ready = true;
  } catch (error) {
    report(error);
  } finally {
    if (!ready) await shutdown().catch(report);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await runCli();
}

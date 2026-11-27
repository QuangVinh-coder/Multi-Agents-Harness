import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { DEFAULT_ACCOUNT_SLOTS, openHarnessDb } from '../db/harness_db.mjs';
import { fsError, inspectTreePath, isPathWithin, isSafeId, isSafeRelativePath, isSha256, pathKey, readRegularFile,
  requirePhysicalDirectory } from './fs_safe.mjs';
import { isolatedCliEnv, loadModelPolicy, resolveNativeTool, validateSlotWithPolicy } from './model_policy.mjs';
import { mapCodexPlanToWorkspaceType, probeAgyUsageLive, probeCodexUsageLive, unknownUsage } from './usage_probes.mjs';
import { openProfileBroker } from './profile_broker.mjs';
import { openWorkerSupervisor } from './worker_supervisor.mjs';
import { createSteeringRouter } from './steering_router.mjs';
import { createHarnessSupervisor } from './harness_supervisor.mjs';
import { createEventStream } from './event_stream.mjs';
import { openStorageJanitor } from './storage_janitor.mjs';
import { createIntegrationReceiptBridge, readPhysicalManifest } from './integration_receipt_bridge.mjs';
import { runStartupDoctor } from './startup_doctor.mjs';
import { detectProjectStack } from './stack_adapter.mjs';
import { detectProjectVcs } from './vcs_adapter.mjs';
import { mergeRulesAndSkills } from './harness_ux_helpers.mjs';
import { createIsolatedLaneWorkspace, hashProjectRoot, isProjectFileAllowed, validateAllowlist } from './workspace_isolation_a31.mjs';

export { mapCodexPlanToWorkspaceType };

const ARGON_SUNSET = '2026-11-30T00:00:00+07:00';
const OFFLINE_NOTE = 'Chưa có số liệu — xem /usage chính thức';
const LIVE_MODELS_NOTE = 'CLI agy.exe trả danh sách model thật; phần trăm quota gói xem tại /usage chính thức';
const COOLDOWN = 'COOLDOWN_429';
const HARD_PIN_ROLES = new Set(['EXECUTOR', 'RESEARCHER', 'COMMENTER']);
const CONTEXT_TIERS = [
  'Tier 1: Hiến pháp Công ty AGENTS.md',
  'Tier 2: Điều lệ Vai trò Role Charter (70% Codex / 30% Gemini)',
  'Tier 3: Túi Skill Dự án Domain Skill Pack',
];
export const HARNESS_ALLOCATION_POLICY = Object.freeze({
  codexTargetPct: 70,
  geminiTargetPct: 30,
  codexScope: 'ROUTINE_TO_MEDIUM_HARD',
  geminiScope: 'HARD_PLUS_CORE_BRAIN',
  ruleOlId: 'OL-2026-11-26-A14',
});
const ANTIGRAVITY_MODELS = [
  { model: 'Gemini 4 Neon (High / XHigh)', status: 'AVAILABLE', usedPct: null },
  { model: 'Gemini 4 Argon (Medium / High)', status: 'AVAILABLE', sunsetWatchdog: ARGON_SUNSET, usedPct: null },
  { model: 'Gemini 4 Hydrogen (High)', status: 'AVAILABLE', usedPct: null },
  { model: 'Gemini 4 Carbon', status: 'OWNER_LOCKED', usedPct: null },
];
const PLATFORM_ICONS = {
  antigravity: '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" data-testid="icon-antigravity" aria-hidden="true"><path d="M3 20 12 4l9 16h-4l-5-9-5 9z" fill="currentColor"/></svg>',
  codex: '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" data-testid="icon-codex" aria-hidden="true"><path d="m9 6-6 6 6 6m6-12 6 6-6 6m-2-13-2 14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
};

const timestamp = () => new Date().toISOString();
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const success = (payload = {}, status = 200) => ({ ok: true, status, ...payload });
const failure = (status, error, payload = {}) => ({ ok: false, status, error, ...payload });
const hasText = (value) => typeof value === 'string' && value.trim().length > 0;
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const parse = (value) => (typeof value === 'string' && value.length > 0 ? JSON.parse(value) : null);
const revisionFor = (taskId, laneId, diffSummary) => sha256(`${taskId}:${laneId}:${diffSummary}`);
const available = (slot) => Boolean(slot) && slot.status !== COOLDOWN;

function isWithin(parent, candidate) {
  const relative = path.relative(path.resolve(parent), path.resolve(candidate));
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

export function evaluateAllocationRatio(slots = []) {
  const list = Array.isArray(slots) ? slots : [];
  if (list.length === 0) {
    return {
      ...HARNESS_ALLOCATION_POLICY,
      codexSlots: 0,
      geminiSlots: 0,
      codexActualPct: 70,
      geminiActualPct: 30,
      compliant7030: true,
    };
  }
  let codexSlots = 0;
  let geminiSlots = 0;
  for (const slot of list) {
    const m = String(slot?.model ?? '').trim();
    // Phân loại nghiêm ngặt theo model, không tin trường provider tự khai (chống giả mạo provider)
    if (/^gpt-6\.2-(?:sol|astra)\b/i.test(m)) codexSlots += 1;
    else geminiSlots += 1;
  }
  const total = codexSlots + geminiSlots || 1;
  const codexActualPct = Math.round((codexSlots / total) * 100);
  const geminiActualPct = 100 - codexActualPct;
  return {
    ...HARNESS_ALLOCATION_POLICY,
    codexSlots,
    geminiSlots,
    codexActualPct,
    geminiActualPct,
    compliant7030: codexActualPct >= 70 && geminiActualPct <= 30,
  };
}

function sessionView(row) {
  return {
    username: row.username, role: row.role, activeWorkspace: row.active_workspace,
    activeSlotId: row.active_slot_id, createdAt: row.created_at,
  };
}

function taskView(row) {
  const recommended = parse(row.recommended_slots_json) ?? [];
  const projCtx = parse(row.project_context_json);
  const view = {
    taskId: row.task_id, clientRequestId: row.client_request_id, payloadSha256: row.payload_sha256,
    title: row.title, prompt: row.prompt, taskType: row.task_type, status: row.status,
    recommendedSlots: recommended,
    requiredCtoDomains: parse(row.required_cto_domains_json) ?? [],
    projectPath: projCtx?.projectPath ?? null,
    projectContext: projCtx,
    allocationSummary: evaluateAllocationRatio(recommended),
    createdAt: row.created_at,
  };
  const draftMeta = parse(row.draft_metadata_json);
  if (draftMeta) view.draftMetadata = draftMeta;
  return view;
}

function grantView(row) {
  const slots = parse(row.slots_json) ?? [];
  return {
    grantId: row.grant_id, taskId: row.task_id, ownerApprovalOlId: row.owner_approval_ol_id,
    slots, allocationSummary: evaluateAllocationRatio(slots), approvedAt: row.approved_at,
  };
}

function laneView(row) {
  const view = {
    laneId: row.lane_id, taskId: row.task_id, role: row.role, model: row.model, effort: row.effort,
    workerCount: row.worker_count, activeSlotId: row.active_slot_id,
    authorLineage: parse(row.author_lineage_json) ?? [], candidateRevision: row.candidate_revision,
    diffSummary: row.diff_summary, status: row.status,
    continuationBundle: parse(row.continuation_bundle_json),
    integratedReceipt: parse(row.integrated_receipt_json),
    projectContext: parse(row.project_context_json),
    updatedAt: row.updated_at,
  };
  const cb = parse(row.circuit_breaker_json);
  if (cb) view.circuitBreaker = cb;
  return view;
}

function messageView(row) {
  return {
    msgId: row.msg_id, taskId: row.task_id, laneId: row.lane_id, replyTo: row.reply_to,
    msgType: row.msg_type, fromActor: row.from_actor, toActor: row.to_actor,
    candidateRevision: row.candidate_revision, body: row.body,
    dataPayload: parse(row.data_payload_json), createdAt: row.created_at,
  };
}

function verdictView(row) {
  return {
    verdictId: row.verdict_id, taskId: row.task_id, laneId: row.lane_id,
    role: row.role, domain: row.domain, actorId: row.actor_id,
    candidateRevision: row.candidate_revision, decision: row.decision,
    status: row.status, createdAt: row.created_at,
  };
}

function auditView(row) {
  return {
    eventId: row.event_id, action: row.action, actorId: row.actor_id, targetId: row.target_id,
    outcome: row.outcome, details: parse(row.details_json) ?? {}, createdAt: row.created_at,
  };
}

function timelineStepView(row) {
  return {
    stepId: row.step_id,
    taskId: row.task_id,
    laneId: row.lane_id,
    stepIndex: row.step_index,
    role: row.role,
    actorId: row.actor_id,
    model: row.model,
    effort: row.effort,
    durationMs: row.duration_ms,
    tokensUsed: row.tokens_used,
    toolsCalled: parse(row.tools_called_json) ?? [],
    eventMarker: row.event_marker,
    candidateRevision: row.candidate_revision,
    sourceRef: row.source_ref,
    createdAt: row.created_at,
  };
}

function shadowDiffView(row) {
  const consensusItems = parse(row.consensus_items_json) ?? [];
  const conflictItems = parse(row.conflict_items_json) ?? [];
  return {
    shadowId: row.shadow_id,
    taskId: row.task_id,
    laneId: row.lane_id ?? null,
    candidateRevision: row.candidate_revision,
    stage: row.stage,
    geminiActorId: row.gemini_actor_id,
    codexActorId: row.codex_actor_id,
    consensusCount: consensusItems.length,
    conflictCount: conflictItems.length,
    consensusItems,
    conflictItems,
    status: row.status,
    ownerAdjudication: parse(row.owner_adjudication_json),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function recommendedSlots(taskType) {
  // Quy tắc 70% Codex (thường ngày, trung bình - khó trở xuống) / 30% Gemini (khó trở lên, tư duy cốt lõi & Gate 7) theo OL-2026-11-26-A14:
  // UI_ONLY: 1 Gemini (RESEARCHER = 25%) + 3 Codex (LEAD_UI, EXECUTOR, TESTER = 75%)
  // CROSS_DOMAIN_UI_API: 1 Gemini (RESEARCHER = 20%) + 4 Codex (LEAD_UI, LEAD_BACKEND, EXECUTOR, TESTER = 80%)
  const slots = [
    { role: 'RESEARCHER', model: 'Gemini 4 Neon (High)', effort: 'high', workerCount: 1 },
    { role: 'LEAD_UI', model: 'gpt-6.2-sol', effort: 'xhigh', workerCount: 1 },
  ];
  if (taskType === 'CROSS_DOMAIN_UI_API') {
    slots.push({ role: 'LEAD_BACKEND', model: 'gpt-6.2-sol', effort: 'xhigh', workerCount: 1 });
  }
  slots.push(
    { role: 'EXECUTOR', model: 'gpt-6.2-sol', effort: 'high', workerCount: 1 },
    { role: 'TESTER', model: 'gpt-6.2-sol', effort: 'high', workerCount: 1 },
  );
  return slots;
}

function fanoutError({ model, effort, workerCount, provider }) {
  const codex = /^gpt-/i.test(model) || /^codex$/i.test(provider ?? '');
  if (codex && workerCount > 1 && (model !== 'gpt-6.2-sol' || effort !== 'high')) {
    return 'ERR_FANOUT_REQUIRES_SOL_HIGH';
  }
  return null;
}

function validateGrantSlot(slot, { approvalTime, ownerCarbonApprovalOlId, autoFallbackSunset }) {
  if (!isRecord(slot) || !hasText(slot.role) || !hasText(slot.model)) {
    return failure(400, 'INVALID_GRANT_SLOT');
  }
  const effort = slot.effort ?? (/\(XHigh\)$/i.test(slot.model) ? 'xhigh' : 'high');
  const workerCount = slot.workerCount ?? 1;
  const { role, model, provider } = slot;
  if (!hasText(effort) || !Number.isSafeInteger(workerCount) || workerCount < 1) {
    return failure(400, 'INVALID_GRANT_SLOT');
  }
  const isCodexModel = /^gpt-6\.2-(?:sol|astra)\b/i.test(model);
  const isGeminiModel = /^Gemini 4 /i.test(model);
  if (hasText(provider)) {
    if ((/^codex$/i.test(provider) && !isCodexModel) || (/^gemini$/i.test(provider) && !isGeminiModel)) {
      return failure(403, 'ERR_PROVIDER_MODEL_MISMATCH');
    }
  }
  if (/Carbon/i.test(model) && !/^OL-\S+$/.test(ownerCarbonApprovalOlId ?? '')) {
    return failure(403, 'ERR_CARBON_OWNER_LOCKED');
  }
  if (role === 'RESEARCHER' && !/^Gemini 4 (Neon|Argon)(?: \([^()]+\))?$/.test(model)) {
    return failure(403, 'ERR_INVARIANT_RESEARCHER');
  }
  if (role === 'EXECUTOR' && (model !== 'gpt-6.2-sol' || effort !== 'high')) {
    return failure(403, 'ERR_INVARIANT_CODING_EXECUTOR');
  }
  if (role === 'COMMENTER' && model !== 'Gemini 4 Hydrogen (High)') {
    return failure(403, 'ERR_INVARIANT_COMMENTER');
  }
  const fanout = fanoutError({ ...slot, effort, workerCount });
  if (fanout) return failure(403, fanout);
  if (/Argon/i.test(model) && approvalTime >= Date.parse(ARGON_SUNSET)) {
    if (autoFallbackSunset !== true) return failure(403, 'ERR_ARGON_SUNSET_EXPIRED');
    return success({
      slot: { ...slot, model: 'Gemini 4 Neon (XHigh)', effort: 'xhigh', workerCount, sunsetFallbackApplied: true },
    });
  }
  return success({ slot: { ...slot, effort, workerCount } });
}

function addAuthor(authorLineage, slotId) {
  return slotId && !authorLineage.includes(slotId) ? [...authorLineage, slotId] : authorLineage;
}

function platformView(platform, offline) {
  if (platform === 'antigravity') {
    return {
      iconId: 'icon-antigravity',
      iconSvg: PLATFORM_ICONS.antigravity,
      sourceStatus: offline ? 'SOURCE_OFFLINE' : 'LIVE_MODELS_ONLY',
      statusNote: offline ? OFFLINE_NOTE : LIVE_MODELS_NOTE,
    };
  }
  return {
    iconId: `icon-${platform}`,
    iconSvg: PLATFORM_ICONS[platform],
    sourceStatus: offline ? 'SOURCE_OFFLINE' : 'LIVE',
    statusNote: offline ? OFFLINE_NOTE : null,
  };
}

function runCli(script, args, cwd, input) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd, input, encoding: 'utf8', shell: false, windowsHide: true, timeout: 10_000,
  });
}

function parseCliObject(stdout) {
  const output = stdout?.trim() ?? '';
  if (!output) return null;
  for (const candidate of [output, ...output.split(/\r?\n/).reverse()]) {
    try {
      const value = JSON.parse(candidate);
      if (isRecord(value)) return value;
    } catch {}
  }
  return null;
}

function findResearchReports(dataDir) {
  const reports = [];
  function visit(directory) {
    if (!fs.existsSync(directory)) return;
    const entries = fs.readdirSync(directory, { withFileTypes: true });
    entries.sort((a, b) => a.name < b.name ? -1 : Number(a.name > b.name));
    for (const entry of entries) {
      const absolutePath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        visit(absolutePath);
        continue;
      }
      if (!entry.isFile() || !/\.(?:md|json|txt)$/i.test(entry.name)) continue;
      const relativePath = path.relative(dataDir, absolutePath).split(path.sep).join('/');
      if (!/(?:^|\/)(?:research|research[-_ ]reports?)(?:\/|[-_ .])/i.test(relativePath)) continue;
      const contents = fs.readFileSync(absolutePath);
      if (contents.length > 0) {
        reports.push({ path: relativePath, sha256: sha256(contents), byteLength: contents.length });
      }
    }
  }
  visit(dataDir);
  return reports;
}

const LIVE_PROBE_CACHE = { codex: null, codexExpires: 0, agy: null, agyExpires: 0 };

export function setLiveCodexProbeCacheForTest(payload, ttlMs = 20_000) {
  LIVE_PROBE_CACHE.codex = payload;
  LIVE_PROBE_CACHE.codexExpires = payload ? Date.now() + ttlMs : 0;
}

function projectMetadata(projectPath) {
  let vcs;
  try {
    vcs = detectProjectVcs(projectPath);
  } catch {
    vcs = { vcsType: 'none', root: null };
  }
  const metadata = { vcsType: vcs.vcsType, vcsRoot: vcs.root, stack: 'UNKNOWN', detectedStacks: [] };
  try {
    const { stack, detectedStacks } = detectProjectStack(projectPath);
    metadata.stack = stack;
    metadata.detectedStacks = detectedStacks;
  } catch (error) {
    if (error.code !== 'ERR_DOCTOR_PROJECT_UNAVAILABLE') throw error;
  }
  return metadata;
}

export function scanProjectRulesAndSkillsSync(projectPath) {
  if (typeof projectPath !== 'string' || !projectPath.trim()) return null;
  const resolved = path.resolve(projectPath.trim());
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) return null;
  const hasAgentsMd = fs.existsSync(path.join(resolved, 'AGENTS.md'));
  const hasClaudeMd = fs.existsSync(path.join(resolved, 'CLAUDE.md'));
  const rulesDir = path.join(resolved, '.agents', 'rules');
  const skillsDir = path.join(resolved, '.agents', 'skills');
  const rules = fs.existsSync(rulesDir) && fs.statSync(rulesDir).isDirectory()
    ? fs.readdirSync(rulesDir, { withFileTypes: true })
        .filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.md'))
        .map((e) => e.name)
        .sort()
    : [];
  const skills = fs.existsSync(skillsDir) && fs.statSync(skillsDir).isDirectory()
    ? fs.readdirSync(skillsDir, { withFileTypes: true })
        .filter((e) => e.isDirectory() && fs.existsSync(path.join(skillsDir, e.name, 'SKILL.md')))
        .map((e) => e.name)
        .sort()
    : [];
  return {
    projectPath: resolved,
    projectName: path.basename(resolved),
    hasAgentsMd,
    hasClaudeMd,
    rulesCount: rules.length,
    skillsCount: skills.length,
    rules,
    skills,
    autoLoadedAt: new Date().toISOString(),
    ...projectMetadata(resolved),
  };
}

export async function probeCodexAppServerLive({ timeoutMs = 8000, forceRefresh = false } = {}) {
  if (!forceRefresh && LIVE_PROBE_CACHE.codex && Date.now() < LIVE_PROBE_CACHE.codexExpires) {
    return structuredClone(LIVE_PROBE_CACHE.codex);
  }
  const appData = process.env.APPDATA || '';
  const vendorExe = path.join(
    appData,
    'npm/node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe'
  );
  const exe = process.platform === 'win32' ? (fs.existsSync(vendorExe) ? vendorExe : 'codex.exe') : 'codex';
  const { spawn } = await import('node:child_process');

  const result = await new Promise((resolve) => {
    let child;
    try {
      child = spawn(exe, ['app-server'], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    } catch {
      return resolve({ liveVerified: false, source: 'CODEX_APP_SERVER_LIVE', reason: 'SPAWN_FAILED' });
    }
    let settled = false;
    let buf = '';
    let accountMsg = null;
    let limitsMsg = null;

    const finish = (payload) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { child.kill(); } catch {}
      resolve(payload);
    };

    const timer = setTimeout(() => {
      finish({ liveVerified: false, source: 'CODEX_APP_SERVER_LIVE', reason: 'TIMEOUT' });
    }, timeoutMs);

    child.on('error', () => finish({ liveVerified: false, source: 'CODEX_APP_SERVER_LIVE', reason: 'PROCESS_ERROR' }));
    child.on('close', () => finish({ liveVerified: false, source: 'CODEX_APP_SERVER_LIVE', reason: 'PROCESS_EXITED' }));
    child.stdin.on('error', () => finish({ liveVerified: false, source: 'CODEX_APP_SERVER_LIVE', reason: 'STDIN_WRITE_FAILED' }));
    child.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const msg = JSON.parse(line);
          if (msg.id === 1) {
            child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'initialized', params: {} }) + '\n');
            child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'account/read', params: {} }) + '\n');
            child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'account/rateLimits/read', params: {} }) + '\n');
          } else if (msg.id === 2 && msg.result) {
            accountMsg = msg.result;
          } else if (msg.id === 3 && msg.result) {
            limitsMsg = msg.result;
          }
          if (accountMsg && limitsMsg) {
            const acc = accountMsg.account || {};
            const email = typeof acc.email === 'string' && acc.email.includes('@')
              ? acc.email[0] + '***@' + acc.email.split('@')[1]
              : null;
            const rl = limitsMsg.rateLimits || {};
            const normWin = (w) => w && Number.isFinite(w.usedPercent) ? {
              usedPct: w.usedPercent,
              remainingPct: Math.max(0, 100 - w.usedPercent),
              windowDurationMins: w.windowDurationMins,
              resetsAtIso: w.resetsAt ? new Date(w.resetsAt * 1000).toISOString() : null,
            } : null;
            const rawPlan = acc.planType ?? rl.planType ?? null;
            const mappedWorkspaceType = mapCodexPlanToWorkspaceType(rawPlan);
            finish({
              liveVerified: true,
              source: 'CODEX_APP_SERVER_LIVE',
              workspaceName: acc.workspaceName || acc.planType || 'Codex Workspace',
              planType: acc.planType || rl.planType || 'unknown',
              mappedWorkspaceType,
              emailMasked: email,
              ordinaryUsageAllowed: limitsMsg.ordinaryUsageAllowed !== false,
              primaryWindow: normWin(rl.primary),
              secondaryWindow: normWin(rl.secondary),
              probedAt: new Date().toISOString(),
            });
          }
        } catch {}
      }
    });

    try {
      child.stdin.write(JSON.stringify({
        jsonrpc: '2.0', id: 1, method: 'initialize',
        params: { clientInfo: { name: 'agent-harness-m2', version: '2.2.0' } },
      }) + '\n');
    } catch {
      finish({ liveVerified: false, source: 'CODEX_APP_SERVER_LIVE', reason: 'STDIN_WRITE_FAILED' });
    }
  });

  if (result.liveVerified) {
    LIVE_PROBE_CACHE.codex = result;
    LIVE_PROBE_CACHE.codexExpires = Date.now() + 20_000;
  }
  return result;
}

export function probeAgyModelsLive({ timeoutMs = 8000, forceRefresh = false } = {}) {
  if (!forceRefresh && LIVE_PROBE_CACHE.agy && Date.now() < LIVE_PROBE_CACHE.agyExpires) {
    return structuredClone(LIVE_PROBE_CACHE.agy);
  }
  try {
    const res = spawnSync(process.platform === 'win32' ? 'agy.exe' : 'agy', ['models'], {
      encoding: 'utf8', windowsHide: true, timeout: timeoutMs, shell: false,
    });
    if (res.status === 0 && res.stdout) {
      const gemini4Models = [];
      for (const line of res.stdout.split(/\r?\n/)) {
        const slug = line.trim().split(/\s+/)[0];
        if (/^gemini-4-/i.test(slug) && !gemini4Models.includes(slug)) {
          gemini4Models.push(slug);
        }
      }
      if (gemini4Models.length > 0) {
        const payload = {
          liveVerified: true,
          source: 'AGY_MODELS_LIVE',
          availableModelsCount: gemini4Models.length,
          gemini4Models,
          probedAt: new Date().toISOString(),
        };
        LIVE_PROBE_CACHE.agy = payload;
        LIVE_PROBE_CACHE.agyExpires = Date.now() + 300_000;
        return payload;
      }
    }
  } catch {}
  return { liveVerified: false, source: 'AGY_MODELS_LIVE', reason: 'CLI_UNAVAILABLE' };
}

export function normalizeVietnameseVoiceToTicketDraft(transcriptText, taskType = 'UI_ONLY', locale = 'vi-VN') {
  const raw = String(transcriptText ?? '').trim();
  const normalizedLocale = hasText(locale) ? String(locale).trim() : 'vi-VN';
  const firstSentence = raw.split(/[.!?\r\n]+/).find((s) => s.trim())?.trim() ?? raw;
  const title = firstSentence.slice(0, 96);
  const scopeMatch = raw.match(/(?:Tools\/[A-Za-z0-9_./-]+|Assets\/[A-Za-z0-9_./-]+|Tools\s+AgentHarness)/i);
  const scope = scopeMatch ? scopeMatch[0].replace(/\s+/g, '/') : 'Tools/AgentHarness/**';
  const hasAssetsConstraint = /kh[oô]ng\s+(?:ch[aạ]m|đ[uụ]ng|[dđ]ung).*?Assets/i.test(raw);
  const constraints = hasAssetsConstraint
    ? 'Không chạm Assets/** của Unity; tuân thủ 3 Hard Pins M1.5 và luật phân vai 70% Codex / 30% Gemini.'
    : 'Tuân thủ 3 Hard Pins M1.5, không lộ secret/token và giữ ngân sách always-on.';
  const hasE2e = /e2e|smoke|node\s+test|ki[eể]m\s+th[uử]|kiem\s+tra/i.test(raw);
  const verification = hasE2e
    ? 'Chạy node --test Tools/AgentHarness/test/test-harness-e2e.mjs và clean_room_smoke_test.mjs đạt 100% PASS.'
    : 'Kiểm thử unit/integration RED -> GREEN và đối chiếu G1..G10.';
  const riskSignals = [];
  if (/quota|429|circuit|c[aầ]u\s+ch[iì]/i.test(raw)) riskSignals.push('QUOTA_CIRCUIT_BREAKER');
  if (/remote|t[uừ]\s+xa|[dđ]i[eệ]n\s+tho[aạ]i/i.test(raw)) riskSignals.push('REMOTE_CONTROL_SECURITY');
  if (/sqlite|db|migration/i.test(raw)) riskSignals.push('SQLITE_SCHEMA_MIGRATION');
  if (riskSignals.length === 0) riskSignals.push('STANDARD_HARNESS_CHANGE');
  return {
    locale: normalizedLocale,
    transcriptText: raw,
    title,
    context: `Ticket khởi tạo từ giọng nói tiếng Việt: "${raw}"`,
    scope,
    constraints,
    verification,
    riskSignals,
    recommendedTaskType: ['UI_ONLY', 'CROSS_DOMAIN_UI_API'].includes(taskType) ? taskType : 'UI_ONLY',
    allocationPolicy: HARNESS_ALLOCATION_POLICY,
    normalizedAt: new Date().toISOString(),
  };
}

function resolveOrGenerateOwnerKeyHash(dataDir) {
  const secretFile = path.join(dataDir, 'owner_local_secret.key');
  if (fs.existsSync(secretFile)) {
    const existing = fs.readFileSync(secretFile, 'utf8').trim();
    if (existing.length > 0) return createHash('sha256').update(existing).digest();
  }
  const generated = randomBytes(24).toString('base64url');
  fs.writeFileSync(secretFile, generated + '\n', { encoding: 'utf8', mode: 0o600 });
  return createHash('sha256').update(generated).digest();
}

function forceUsageProbeClock(now) {
  // usage_probes checks its clock for validity, then uses the second read for the cache deadline.
  // The observation, reset validation, and resulting TTL still use the real clock.
  let reads = 0;
  return () => ++reads === 2 ? Number.MAX_SAFE_INTEGER : now();
}

function projectInstructionBrief(context, { inheritGlobalCore, rules, skills }) {
  const describeLayer = (name, isLocal) => {
    const describe = (entries) => entries.filter(({ source }) => (source === 'PROJECT_LOCAL') === isLocal)
      .map(({ key, summary }) => summary ? `${key} (${summary})` : key).join(', ') || 'none';
    return `${name}\nRules: ${describe(rules)}\nSkills: ${describe(skills)}`;
  };
  return [
    `Auto-loaded ${context.hasAgentsMd ? 'AGENTS.md' : 'repo-root'} + ${context.rulesCount} rules + ${context.skillsCount} skills`,
    ...(inheritGlobalCore ? [
      describeLayer('Global Harness Core', false),
      'OL-2026-11-27-A26: Keep both sources when names overlap and give Project-Local precedence for project domain rules.',
    ] : []),
    describeLayer('Project-Local', true),
  ].join('\n');
}

export function createHarnessEngine({
  repoRoot = process.cwd(),
  dataDir,
  expectedUsername = 'owner',
  expectedPassword,
  m32,
  keepAwakeScriptPath = path.join(os.homedir(), 'Scripts', 'SmartKeepAwake_Worker.ps1'),
  keepAwakeStatePath = path.join(path.dirname(keepAwakeScriptPath), 'keepawake_state.json'),
  userGlobalSkillsDir = path.join(os.homedir(), '.agents', 'skills'),
  remoteControlRunner,
  keepAwakeRunner,
  hostName = os.hostname() || 'desktop-ki1h1jr-quantum-spark',
} = {}) {
  if (m32 !== undefined && !isRecord(m32)) throw fsError('ERR_MODEL_POLICY_INVALID');
  const policy = m32 === undefined ? null : loadModelPolicy(m32);
  const { db, withTransaction, close: closeDb } = openHarnessDb({ dataDir });
  const scriptRoot = path.resolve(repoRoot, '.agents', 'skills', 'agent-orchestrate', 'scripts');
  let ownerKeyHash;
  function prepareRemoteLogin() {
    ownerKeyHash ??= resolveOrGenerateOwnerKeyHash(dataDir);
  }
  const localPasscode = (typeof expectedPassword === 'string' && expectedPassword) || process.env.HARNESS_OWNER_PASSCODE;
  if (!localPasscode) prepareRemoteLogin();
  const expectedPasswordHash = localPasscode ? createHash('sha256').update(localPasscode).digest() : ownerKeyHash;

  const getTask = db.prepare('SELECT * FROM tasks WHERE task_id = ?');
  const getLane = db.prepare('SELECT * FROM lanes WHERE lane_id = ?');
  const getSession = db.prepare('SELECT * FROM sessions WHERE token = ?');
  const getSlot = db.prepare('SELECT * FROM account_pool WHERE slot_id = ?');
  const getWorkspace = db.prepare('SELECT * FROM account_pool WHERE workspace_type = ?');
  const openLanes = db.prepare("SELECT * FROM lanes WHERE status <> 'INTEGRATED' AND dispatched_generation IS NULL ORDER BY rowid");
  const legacyGrants = "NOT EXISTS (SELECT 1 FROM json_each(slots_json) WHERE json_extract(value, '$.routingMode') = 'live_usage_dynamic')";
  const insertAudit = db.prepare(`
    INSERT INTO audit_events (event_id, action, actor_id, target_id, outcome, details_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  function audit(action, actorId, targetId, details = {}, outcome = 'OK') {
    insertAudit.run(randomUUID(), action, actorId, targetId, outcome, JSON.stringify(details), timestamp());
  }

  function rejectSpawn(session, operation, taskId, error, status = 403, details = {}) {
    audit('REJECTED_PRE_SPAWN', session.username, taskId, { operation, error, ...details }, 'REJECTED_PRE_SPAWN');
    return failure(status, error);
  }

  function requireAuth(token) {
    const row = typeof token === 'string' && token.length > 0 ? getSession.get(token) : undefined;
    return row ? success({ session: sessionView(row) }) : failure(401, 'UNAUTHORIZED');
  }

  function requireOwner(token) {
    const auth = requireAuth(token);
    return auth.ok && auth.session.role !== 'OWNER' ? failure(403, 'ERR_OWNER_REQUIRED') : auth;
  }

  function authenticatedWrite(token, fn) {
    return withTransaction(() => {
      const auth = requireAuth(token);
      return auth.ok ? fn(auth.session) : auth;
    });
  }

  function updateSessionWorkspace(slot) {
    db.prepare('UPDATE sessions SET active_workspace = ?, active_slot_id = ?')
      .run(slot?.workspace_type ?? 'NONE', slot?.slot_id ?? null);
  }

  function activateSlot(slot) {
    const current = db.prepare("SELECT slot_id FROM account_pool WHERE status = 'ACTIVE'").get();
    if (current?.slot_id !== slot.slot_id) {
      db.prepare("UPDATE account_pool SET status = 'STANDBY' WHERE status = 'ACTIVE'").run();
      db.prepare("UPDATE account_pool SET status = 'ACTIVE' WHERE slot_id = ?").run(slot.slot_id);
    }
    updateSessionWorkspace(slot);
  }

  function reassignOpenLanes(slotId) {
    const update = db.prepare('UPDATE lanes SET active_slot_id = ?, author_lineage_json = ?, updated_at = ? WHERE lane_id = ?');
    for (const lane of openLanes.all()) {
      if (lane.active_slot_id === slotId) continue;
      const lineage = addAuthor(parse(lane.author_lineage_json) ?? [], slotId);
      update.run(slotId, JSON.stringify(lineage), timestamp(), lane.lane_id);
    }
  }

  function projectView(row) {
    if (!row) return null;
    const rules = parse(row.rules_json) ?? [];
    const skills = parse(row.skills_json) ?? [];
    return {
      projectPath: row.project_path,
      projectName: row.project_name,
      hasAgentsMd: Boolean(row.has_agents_md),
      hasClaudeMd: Boolean(row.has_claude_md),
      rulesCount: rules.length,
      skillsCount: skills.length,
      rules,
      skills,
      isActive: Boolean(row.is_active),
      autoLoadedAt: row.auto_loaded_at,
      ...projectMetadata(row.project_path),
    };
  }

  function getActiveProjectScan() {
    const activeRow = db.prepare('SELECT * FROM projects WHERE is_active = 1 LIMIT 1').get()
      || db.prepare('SELECT * FROM projects ORDER BY rowid LIMIT 1').get();
    return projectView(activeRow);
  }

  function getActiveProjectContext() {
    const scan = getActiveProjectScan();
    return scan && enrichLaneProjectContext(scan);
  }

  const projectInheritance = new Map();
  function projectContextKey(projectPath) {
    try { return pathKey(fs.realpathSync.native(projectPath)); }
    catch { return pathKey(projectPath); }
  }
  for (const row of db.prepare("SELECT target_id, details_json FROM audit_events WHERE action = 'PROJECT_INHERITANCE_UPDATED' ORDER BY rowid").all()) {
    const preference = parse(row.details_json)?.inheritGlobalCore;
    if (hasText(row.target_id) && typeof preference === 'boolean') projectInheritance.set(projectContextKey(row.target_id), preference);
  }

  function projectRulesAndSkills(scan) {
    return mergeRulesAndSkills({
      projectRules: scan.rules, projectSkills: scan.skills,
      inheritGlobalCore: projectInheritance.get(projectContextKey(scan.projectPath)) ?? true, userGlobalSkillsDir,
    });
  }

  function updateProjectContexts(context) {
    const key = projectContextKey(context.projectPath);
    for (const [table, id] of [['tasks', 'task_id'], ['lanes', 'lane_id']]) {
      const rows = db.prepare(`SELECT ${id}, project_context_json FROM ${table} WHERE json_valid(project_context_json)`).all();
      const update = db.prepare(`UPDATE ${table} SET project_context_json = ? WHERE ${id} = ?`);
      for (const row of rows) {
        const previous = parse(row.project_context_json);
        if (hasText(previous?.projectPath) && projectContextKey(previous.projectPath) === key) {
          update.run(JSON.stringify({ ...previous, ...context, projectPath: previous.projectPath }), row[id]);
        }
      }
    }
  }

  function getMergedRulesAndSkills(token, { projectPath = null, inheritGlobalCore } = {}) {
    const auth = requireOwner(token);
    if (!auth.ok) return auth;
    if (inheritGlobalCore !== undefined && typeof inheritGlobalCore !== 'boolean') {
      return failure(400, 'ERR_INVALID_PROJECT_INHERITANCE');
    }
    if (projectPath !== null && !hasText(projectPath)) return failure(400, 'INVALID_PROJECT_PATH');
    const selectedPath = projectPath ?? getActiveProjectScan()?.projectPath ?? repoRoot;
    const scan = scanProjectRulesAndSkillsSync(selectedPath);
    if (!scan) return failure(400, 'INVALID_PROJECT_PATH');
    const key = projectContextKey(scan.projectPath);
    let rulesSkills;
    if (inheritGlobalCore !== undefined) {
      const previous = projectInheritance.get(key);
      projectInheritance.set(key, inheritGlobalCore);
      try {
        rulesSkills = projectRulesAndSkills(scan);
        withTransaction(() => {
          updateProjectContexts(enrichLaneProjectContext(scan, rulesSkills));
          audit('PROJECT_INHERITANCE_UPDATED', auth.session.username, scan.projectPath, { inheritGlobalCore });
        });
      } catch (error) {
        if (previous === undefined) projectInheritance.delete(key);
        else projectInheritance.set(key, previous);
        throw error;
      }
    }
    const { projectName, hasAgentsMd, hasClaudeMd } = scan;
    return success({
      projectPath: scan.projectPath, projectName, hasAgentsMd, hasClaudeMd,
      ...(rulesSkills ?? projectRulesAndSkills(scan)),
    });
  }

  function getRepoRootProjectScan() {
    const initialRow = db.prepare('SELECT * FROM projects ORDER BY rowid ASC LIMIT 1').get();
    if (initialRow) return projectView(initialRow);
    const resolvedRoot = path.resolve(repoRoot);
    return scanProjectRulesAndSkillsSync(resolvedRoot) || {
      projectPath: resolvedRoot,
      projectName: path.basename(resolvedRoot),
      hasAgentsMd: false,
      hasClaudeMd: false,
      rulesCount: 0,
      skillsCount: 0,
      rules: [],
      skills: [],
      autoLoadedAt: timestamp(),
    };
  }

  function resolveProjectContextByPath(targetPath, fallbackScan) {
    if (!hasText(targetPath)) return fallbackScan;
    const resolved = path.resolve(targetPath.trim());
    const row = db.prepare('SELECT * FROM projects WHERE LOWER(project_path) = LOWER(?) LIMIT 1').get(resolved);
    if (row) return projectView(row);
    return scanProjectRulesAndSkillsSync(resolved) || fallbackScan;
  }

  function seedInitialProject() {
    withTransaction(() => {
      const count = db.prepare('SELECT COUNT(*) AS count FROM projects').get().count;
      if (count === 0) {
        const scan = scanProjectRulesAndSkillsSync(repoRoot) || {
          projectPath: path.resolve(repoRoot), projectName: path.basename(path.resolve(repoRoot)),
          hasAgentsMd: false, hasClaudeMd: false, rulesCount: 0, skillsCount: 0, rules: [], skills: [], autoLoadedAt: timestamp(),
        };
        db.prepare(`
          INSERT INTO projects (project_path, project_name, has_agents_md, has_claude_md, rules_json, skills_json, is_active, auto_loaded_at)
          VALUES (?, ?, ?, ?, ?, ?, 1, ?)
        `).run(
          scan.projectPath, scan.projectName, scan.hasAgentsMd ? 1 : 0, scan.hasClaudeMd ? 1 : 0,
          JSON.stringify(scan.rules), JSON.stringify(scan.skills), scan.autoLoadedAt
        );
      }
      const initialScan = getRepoRootProjectScan();
      const initialPathLower = hasText(initialScan?.projectPath) ? path.resolve(initialScan.projectPath).toLowerCase() : null;
      const allTasksForSync = db.prepare('SELECT * FROM tasks').all();
      if (allTasksForSync.length > 0) {
        const updateTaskCtx = db.prepare('UPDATE tasks SET project_context_json = ? WHERE task_id = ?');
        const allProjects = db.prepare('SELECT * FROM projects ORDER BY rowid ASC').all().map(projectView).filter(Boolean);
        for (const taskRow of allTasksForSync) {
          const currentCtx = taskRow.project_context_json ? parse(taskRow.project_context_json) : null;
          const currentPathLower = hasText(currentCtx?.projectPath) ? path.resolve(currentCtx.projectPath).toLowerCase() : null;
          let authoritativeCtx = null;
          const auditRow = db.prepare(
            "SELECT rowid, details_json FROM audit_events WHERE target_id = ? AND action IN ('TASK_CREATED', 'VOICE_TICKET_DRAFT_CREATED') ORDER BY rowid DESC LIMIT 1"
          ).get(taskRow.task_id);
          const auditDetails = auditRow ? parse(auditRow.details_json) : null;
          const auditHasLocale = auditDetails !== null && Object.hasOwn(auditDetails, 'locale');
          if (hasText(auditDetails?.projectPath)) {
            authoritativeCtx = resolveProjectContextByPath(auditDetails.projectPath, initialScan);
          }
          if (!authoritativeCtx && allProjects.length > 0) {
            const draftMeta = parse(taskRow.draft_metadata_json);
            const candidateLocales = draftMeta
              ? [
                  ...(auditHasLocale ? [
                    auditDetails.locale,
                    hasText(auditDetails.locale) ? String(auditDetails.locale).trim() : 'vi-VN',
                  ] : []),
                  draftMeta.locale ?? 'vi-VN',
                ]
              : [];
            for (const proj of allProjects) {
              for (const candidatePath of [proj.projectPath, proj.projectPath.toLowerCase(), proj.projectPath.toUpperCase()]) {
                if (draftMeta) {
                  for (const loc of candidateLocales) {
                    const candidateHash = sha256(JSON.stringify({
                      transcriptText: draftMeta.transcriptText,
                      locale: loc,
                      taskType: taskRow.task_type,
                      projectPath: candidatePath,
                    }));
                    if (candidateHash === taskRow.payload_sha256) {
                      authoritativeCtx = proj;
                      break;
                    }
                  }
                } else {
                  const candidateHash = sha256(JSON.stringify({
                    title: taskRow.title,
                    prompt: taskRow.prompt,
                    taskType: taskRow.task_type,
                    projectPath: candidatePath,
                  }));
                  if (candidateHash === taskRow.payload_sha256) {
                    authoritativeCtx = proj;
                  }
                }
                if (authoritativeCtx) break;
              }
              if (authoritativeCtx) break;
            }
          }
          if (!authoritativeCtx && (!currentPathLower || currentPathLower === initialPathLower)) {
            const childLanes = db.prepare(
              'SELECT project_context_json FROM lanes WHERE task_id = ? AND project_context_json IS NOT NULL ORDER BY rowid DESC'
            ).all(taskRow.task_id);
            for (const childLane of childLanes) {
              const childLaneCtx = parse(childLane.project_context_json);
              if (hasText(childLaneCtx?.projectPath)) {
                const childPathLower = path.resolve(childLaneCtx.projectPath).toLowerCase();
                if (!currentPathLower || childPathLower !== initialPathLower) {
                  authoritativeCtx = resolveProjectContextByPath(childLaneCtx.projectPath, childLaneCtx);
                  break;
                }
              }
            }
          }
          const targetCtx = authoritativeCtx ?? (currentPathLower ? currentCtx : initialScan);
          const targetPathLower = hasText(targetCtx?.projectPath) ? path.resolve(targetCtx.projectPath).toLowerCase() : null;
          if (targetCtx && (!currentPathLower || currentPathLower !== targetPathLower)) {
            updateTaskCtx.run(JSON.stringify(targetCtx), taskRow.task_id);
          }
        }
      }
      const allLanesForSync = db.prepare('SELECT lane_id, task_id, project_context_json FROM lanes').all();
      if (allLanesForSync.length > 0) {
        const updateLaneCtx = db.prepare('UPDATE lanes SET project_context_json = ? WHERE lane_id = ?');
        for (const laneRow of allLanesForSync) {
          const parentTask = getTask.get(laneRow.task_id);
          const parentCtx = parentTask?.project_context_json ? parse(parentTask.project_context_json) : initialScan;
          const laneCtx = laneRow.project_context_json ? parse(laneRow.project_context_json) : null;
          const needsSync = !laneCtx
            || !hasText(laneCtx.projectPath)
            || (hasText(parentCtx?.projectPath) && path.resolve(laneCtx.projectPath).toLowerCase() !== path.resolve(parentCtx.projectPath).toLowerCase());
          if (needsSync) {
            const enriched = enrichLaneProjectContext(parentCtx);
            if (enriched) {
              updateLaneCtx.run(JSON.stringify(enriched), laneRow.lane_id);
            }
          }
        }
      }
    });
  }
  seedInitialProject();

  function resolveTargetProjectScan(requestedProjectPath) {
    if (!hasText(requestedProjectPath)) return { ok: true, project: getActiveProjectScan() };
    const resolved = path.resolve(requestedProjectPath.trim());
    const existingRow = db.prepare('SELECT * FROM projects WHERE LOWER(project_path) = LOWER(?) LIMIT 1').get(resolved);
    if (existingRow) {
      db.prepare('UPDATE projects SET is_active = CASE WHEN project_path = ? THEN 1 ELSE 0 END').run(existingRow.project_path);
      return { ok: true, project: projectView(db.prepare('SELECT * FROM projects WHERE project_path = ?').get(existingRow.project_path)) };
    }
    const scan = scanProjectRulesAndSkillsSync(resolved);
    if (!scan) return { ok: false, error: 'INVALID_PROJECT_PATH', status: 400 };
    db.prepare('UPDATE projects SET is_active = 0').run();
    db.prepare(`
      INSERT INTO projects (project_path, project_name, has_agents_md, has_claude_md, rules_json, skills_json, is_active, auto_loaded_at)
      VALUES (?, ?, ?, ?, ?, ?, 1, ?)
      ON CONFLICT(project_path) DO UPDATE SET
        project_name = excluded.project_name,
        has_agents_md = excluded.has_agents_md,
        has_claude_md = excluded.has_claude_md,
        rules_json = excluded.rules_json,
        skills_json = excluded.skills_json,
        is_active = 1,
        auto_loaded_at = excluded.auto_loaded_at
    `).run(
      scan.projectPath, scan.projectName, scan.hasAgentsMd ? 1 : 0, scan.hasClaudeMd ? 1 : 0,
      JSON.stringify(scan.rules), JSON.stringify(scan.skills), scan.autoLoadedAt
    );
    return { ok: true, project: scan };
  }

  function enrichLaneProjectContext(baseContext, rulesSkills) {
    const ctx = baseContext || getRepoRootProjectScan();
    if (!ctx) return null;
    if (ctx.mergedRulesSkills) return ctx;
    const { inheritGlobalCore, merged } = rulesSkills ?? projectRulesAndSkills(ctx);
    const mergedRulesSkills = { inheritGlobalCore, ...merged };
    return {
      ...ctx,
      mergedRulesSkills,
      systemInstructionBrief: projectInstructionBrief(ctx, mergedRulesSkills),
    };
  }

  function captureTaskProjectContext(scan, requestedProjectPath) {
    if (!scan) return null;
    // An implicit empty project in the legacy flow sends the original task prompt.
    return requestedProjectPath || scan.hasAgentsMd || scan.hasClaudeMd || scan.rulesCount || scan.skillsCount ||
      projectInheritance.has(projectContextKey(scan.projectPath)) ? enrichLaneProjectContext(scan) : scan;
  }

  function resolveWorkerInstructionBrief(context) {
    const storedBrief = context?.systemInstructionBrief;
    const merged = context?.mergedRulesSkills;
    const hasStoredMerge = Array.isArray(merged?.rules) && Array.isArray(merged?.skills);
    if (hasStoredMerge && hasText(storedBrief)) return storedBrief;

    const scan = scanProjectRulesAndSkillsSync(context?.projectPath);
    if (scan) {
      const hasProjectScan = Array.isArray(context.rules) && Array.isArray(context.skills);
      const needsMerge = !hasProjectScan || hasStoredMerge || hasText(storedBrief);
      return captureTaskProjectContext(scan, needsMerge ? scan.projectPath : null).systemInstructionBrief;
    }
    return storedBrief || (hasStoredMerge ? projectInstructionBrief(context, merged) : null);
  }

  function openProject(token, { projectPath } = {}) {
    const result = authenticatedWrite(token, (session) => {
      const scan = scanProjectRulesAndSkillsSync(projectPath);
      if (!scan) return failure(400, 'INVALID_PROJECT_PATH');
      db.prepare('UPDATE projects SET is_active = 0').run();
      db.prepare(`
        INSERT INTO projects (project_path, project_name, has_agents_md, has_claude_md, rules_json, skills_json, is_active, auto_loaded_at)
        VALUES (?, ?, ?, ?, ?, ?, 1, ?)
        ON CONFLICT(project_path) DO UPDATE SET
          project_name = excluded.project_name,
          has_agents_md = excluded.has_agents_md,
          has_claude_md = excluded.has_claude_md,
          rules_json = excluded.rules_json,
          skills_json = excluded.skills_json,
          is_active = 1,
          auto_loaded_at = excluded.auto_loaded_at
      `).run(
        scan.projectPath, scan.projectName, scan.hasAgentsMd ? 1 : 0, scan.hasClaudeMd ? 1 : 0,
        JSON.stringify(scan.rules), JSON.stringify(scan.skills), scan.autoLoadedAt
      );
      audit('PROJECT_OPENED_AUTO_LOADED', session.username, scan.projectName, {
        projectPath: scan.projectPath, rulesCount: scan.rulesCount, skillsCount: scan.skillsCount,
      });
      const project = enrichLaneProjectContext(scan);
      updateProjectContexts(project);
      return success({ project, activeProject: project });
    });
    if (result.ok) {
      const key = projectContextKey(result.project.projectPath);
      if (!projectInheritance.has(key)) projectInheritance.set(key, true);
    }
    return result;
  }

  function login({ username, password, workspaceType = 'BUSINESS' } = {}, { remote = false } = {}) {
    return withTransaction(() => {
      const passcodeHash = remote ? ownerKeyHash : expectedPasswordHash;
      const matchesPassword = passcodeHash && typeof password === 'string' && timingSafeEqual(
        createHash('sha256').update(password).digest(), passcodeHash,
      );
      if (username !== expectedUsername || !matchesPassword) {
        audit('LOGIN', typeof username === 'string' ? username : null, null, {}, 'UNAUTHORIZED');
        return failure(401, 'UNAUTHORIZED');
      }
      if (!['BUSINESS', 'PERSONAL'].includes(workspaceType)) return failure(400, 'INVALID_WORKSPACE_TYPE');
      const requested = getWorkspace.get(workspaceType);
      const other = getWorkspace.get(workspaceType === 'BUSINESS' ? 'PERSONAL' : 'BUSINESS');
      const selected = available(requested) ? requested : available(other) ? other : null;
      if (selected) {
        activateSlot(selected);
        reassignOpenLanes(selected.slot_id);
      }
      const token = randomBytes(32).toString('base64url');
      const activeWorkspace = selected?.workspace_type ?? 'NONE';
      const activeSlotId = selected?.slot_id ?? null;
      const createdAt = timestamp();
      db.prepare(`
        INSERT INTO sessions (token, username, role, active_workspace, active_slot_id, created_at)
        VALUES (?, ?, 'OWNER', ?, ?, ?)
      `).run(token, username, activeWorkspace, activeSlotId, createdAt);
      audit('LOGIN', username, activeSlotId, { activeWorkspace });
      const session = sessionView(getSession.get(token));
      return success({ token, ...session, session });
    });
  }

  function logout(token) {
    const row = typeof token === 'string' ? getSession.get(token) : null;
    const result = authenticatedWrite(token, (session) => {
      db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
      audit('LOGOUT', session.username, null);
      return success();
    });
    if (result.ok && row?.session_id) orchestration?.revokeSession(row);
    return result;
  }

  function createTask(token, { clientRequestId, title, prompt, taskType = 'CROSS_DOMAIN_UI_API', projectPath = null } = {}) {
    return authenticatedWrite(token, (session) => {
      if (!['UI_ONLY', 'CROSS_DOMAIN_UI_API'].includes(taskType)) return failure(400, 'INVALID_TASK_TYPE');
      if (!hasText(clientRequestId) || !hasText(title) || typeof prompt !== 'string') {
        return failure(400, 'INVALID_TASK_PAYLOAD');
      }
      const normalizedReqPath = hasText(projectPath) ? path.resolve(projectPath.trim()) : null;
      const canonicalProjKey = normalizedReqPath ? normalizedReqPath.toLowerCase() : null;
      const payloadSha256 = sha256(JSON.stringify({ title, prompt, taskType }));
      const existing = db.prepare('SELECT * FROM tasks WHERE client_request_id = ?').get(clientRequestId);
      if (existing) {
        if (existing.draft_metadata_json !== null) {
          return failure(409, 'ERR_IDEMPOTENCY_PAYLOAD_MISMATCH');
        }
        const existingProjCtx = parse(existing.project_context_json);
        const existingProjPath = existingProjCtx?.projectPath ?? null;
        const fallbackProjPath = getRepoRootProjectScan()?.projectPath ?? repoRoot;
        const existingResolvedPath = hasText(existingProjPath) ? path.resolve(existingProjPath) : path.resolve(fallbackProjPath);
        const sameProject = !normalizedReqPath || existingResolvedPath.toLowerCase() === canonicalProjKey;
        const candidateHashes = new Set([payloadSha256]);
        for (const p of [
          normalizedReqPath,
          canonicalProjKey,
          existingProjPath,
          existingResolvedPath,
          existingResolvedPath.toLowerCase(),
          existingResolvedPath.toUpperCase(),
        ]) {
          if (p) candidateHashes.add(sha256(JSON.stringify({ title, prompt, taskType, projectPath: p })));
        }
        const matchesStoredTaskFields = existingProjCtx !== null
          && existing.draft_metadata_json === null
          && existing.title === title
          && existing.prompt === prompt
          && existing.task_type === taskType;
        if (!sameProject || (!candidateHashes.has(existing.payload_sha256) && !matchesStoredTaskFields)) {
          return failure(409, 'ERR_IDEMPOTENCY_PAYLOAD_MISMATCH');
        }
        return success({ task: taskView(existing), deduplicated: true });
      }
      const resolvedProj = resolveTargetProjectScan(normalizedReqPath);
      if (!resolvedProj.ok) return failure(resolvedProj.status, resolvedProj.error);
      const activeProj = captureTaskProjectContext(resolvedProj.project, normalizedReqPath);
      const taskId = randomUUID();
      const slots = recommendedSlots(taskType);
      const requiredCtoDomains = taskType === 'UI_ONLY' ? ['ui'] : ['ui', 'backend'];
      db.prepare(`
        INSERT INTO tasks (task_id, client_request_id, payload_sha256, title, prompt, task_type, status,
          recommended_slots_json, required_cto_domains_json, project_context_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, 'CREATED', ?, ?, ?, ?)
      `).run(taskId, clientRequestId, payloadSha256, title, prompt, taskType,
        JSON.stringify(slots), JSON.stringify(requiredCtoDomains),
        activeProj ? JSON.stringify(activeProj) : null, timestamp());
      audit('TASK_CREATED', session.username, taskId, { clientRequestId, taskType, projectPath: activeProj?.projectPath ?? null });
      return success({ task: taskView(getTask.get(taskId)), deduplicated: false }, 201);
    });
  }

  function deleteSessionTask(token, { taskId } = {}) {
    return authenticatedWrite(token, (session) => {
      if (session.role !== 'OWNER') return failure(403, 'ERR_OWNER_REQUIRED');
      if (!isSafeId(taskId)) return failure(400, 'ERR_INVALID_TASK_ID');
      const task = getTask.get(taskId);
      if (!task) return failure(404, 'ERR_TASK_NOT_FOUND');
      if (task.status === 'INTEGRATED' ||
        db.prepare("SELECT 1 FROM lanes WHERE task_id=? AND status='INTEGRATED'").get(taskId) ||
        db.prepare("SELECT 1 FROM worker_runs WHERE task_id=? AND state IN ('RUNNING','RESERVED','START_UNKNOWN')").get(taskId) ||
        db.prepare('SELECT 1 FROM janitor_archives WHERE task_id=?').get(taskId)) {
        return failure(409, 'ERR_TASK_IN_USE');
      }
      db.prepare(`
        DELETE FROM remote_approvals
        WHERE (target_type IN ('GRANT', 'VOICE_DRAFT') AND target_id = $taskId)
          OR (target_type = 'PLAN' AND target_id IN (SELECT grant_id FROM assignment_grants WHERE task_id = $taskId))
          OR (target_type = 'CTO_VERDICT' AND target_id IN (SELECT lane_id FROM lanes WHERE task_id = $taskId))
          OR (target_type = 'SHADOW_DIFF' AND target_id IN (SELECT shadow_id FROM shadow_diffs WHERE task_id = $taskId))
          OR CASE WHEN json_valid(result_json) THEN $taskId IN (
            json_extract(result_json, '$.taskId'), json_extract(result_json, '$.task.taskId'),
            json_extract(result_json, '$.lane.taskId'), json_extract(result_json, '$.shadowDiff.taskId'),
            json_extract(result_json, '$.grant.taskId')
          ) END
      `).run({ $taskId: taskId });
      for (const table of ['worker_runs', 'steering_events', 'messages', 'verdicts',
        'timeline_events', 'shadow_diffs', 'assignment_grants', 'lanes', 'tasks']) {
        db.prepare('DELETE FROM ' + table + ' WHERE task_id=?').run(taskId);
      }
      audit('SESSION_TASK_DELETED', session.username, taskId);
      return success({ taskId, deleted: true });
    });
  }

  function createVoiceTicketDraft(token, {
    clientRequestId, transcriptText, audioMeta = null, locale = 'vi-VN', taskType = 'UI_ONLY', projectPath = null,
  } = {}) {
    return authenticatedWrite(token, (session) => {
      if (audioMeta !== null && !hasText(transcriptText)) {
        return failure(422, 'ERR_STT_TRANSCRIPT_REQUIRED');
      }
      if (!hasText(clientRequestId) || !hasText(transcriptText) || transcriptText.trim().length < 3) {
        return failure(400, 'INVALID_VOICE_TRANSCRIPT');
      }
      if (!['UI_ONLY', 'CROSS_DOMAIN_UI_API'].includes(taskType)) return failure(400, 'INVALID_TASK_TYPE');
      let normalizedRawLocale = locale;
      try {
        const serializedLocale = JSON.stringify({ v: locale });
        normalizedRawLocale = serializedLocale ? JSON.parse(serializedLocale).v : locale;
      } catch {}
      const normalizedLocale = hasText(locale) ? String(locale).trim() : 'vi-VN';
      const normalizedReqPath = hasText(projectPath) ? path.resolve(projectPath.trim()) : null;
      const canonicalProjKey = normalizedReqPath ? normalizedReqPath.toLowerCase() : null;
      const draftMeta = normalizeVietnameseVoiceToTicketDraft(transcriptText, taskType, normalizedLocale);
      const payloadSha256 = sha256(JSON.stringify({
        transcriptText: draftMeta.transcriptText,
        locale: hasText(normalizedRawLocale) ? normalizedRawLocale : 'vi-VN',
        taskType,
      }));
      const existing = db.prepare('SELECT * FROM tasks WHERE client_request_id = ?').get(clientRequestId);
      if (existing) {
        if (existing.draft_metadata_json === null) {
          return failure(409, 'ERR_IDEMPOTENCY_PAYLOAD_MISMATCH');
        }
        const existingProjCtx = parse(existing.project_context_json);
        const existingProjPath = existingProjCtx?.projectPath ?? null;
        const fallbackProjPath = getRepoRootProjectScan()?.projectPath ?? repoRoot;
        const existingResolvedPath = hasText(existingProjPath) ? path.resolve(existingProjPath) : path.resolve(fallbackProjPath);
        const sameProject = !normalizedReqPath || existingResolvedPath.toLowerCase() === canonicalProjKey;
        const auditRow = db.prepare(
          "SELECT details_json FROM audit_events WHERE action = 'VOICE_TICKET_DRAFT_CREATED' AND target_id = ? ORDER BY rowid DESC LIMIT 1"
        ).get(existing.task_id);
        const auditDetails = auditRow ? parse(auditRow.details_json) : null;
        const auditHasLocale = auditDetails !== null && Object.hasOwn(auditDetails, 'locale');
        if (auditHasLocale && !isDeepStrictEqual(auditDetails.locale, normalizedRawLocale)) {
          return failure(409, 'ERR_IDEMPOTENCY_PAYLOAD_MISMATCH');
        }
        const candidateLocales = auditHasLocale
          ? [normalizedLocale, normalizedRawLocale]
          : (hasText(normalizedRawLocale) ? [normalizedRawLocale] : ['vi-VN', normalizedRawLocale]);
        const candidateHashes = new Set();
        for (const candidateLocale of candidateLocales) {
          const baseVoiceObj = { transcriptText: draftMeta.transcriptText, locale: candidateLocale, taskType };
          candidateHashes.add(sha256(JSON.stringify(baseVoiceObj)));
          for (const p of [
            normalizedReqPath,
            canonicalProjKey,
            existingProjPath,
            existingResolvedPath,
            existingResolvedPath.toLowerCase(),
            existingResolvedPath.toUpperCase(),
          ]) {
            if (p) candidateHashes.add(sha256(JSON.stringify({ ...baseVoiceObj, projectPath: p })));
          }
        }
        let matchesOriginalVoice = candidateHashes.has(existing.payload_sha256);
        if (!matchesOriginalVoice && auditHasLocale) {
          const existingDraftMeta = parse(existing.draft_metadata_json);
          if (
            existingDraftMeta !== null
            && existingDraftMeta.transcriptText === draftMeta.transcriptText
            && existing.task_type === taskType
          ) {
            matchesOriginalVoice = true;
          }
        }
        if (!sameProject || !matchesOriginalVoice) {
          return failure(409, 'ERR_IDEMPOTENCY_PAYLOAD_MISMATCH');
        }
        return success({ task: taskView(existing), draftMetadata: parse(existing.draft_metadata_json), deduplicated: true });
      }
      const resolvedProj = resolveTargetProjectScan(normalizedReqPath);
      if (!resolvedProj.ok) return failure(resolvedProj.status, resolvedProj.error);
      const activeProj = captureTaskProjectContext(resolvedProj.project, normalizedReqPath);
      const taskId = randomUUID();
      const slots = recommendedSlots(taskType);
      const requiredCtoDomains = taskType === 'UI_ONLY' ? ['ui'] : ['ui', 'backend'];
      const structuredPrompt = [
        `Context: ${draftMeta.context}`,
        `Scope: ${draftMeta.scope}`,
        `Constraints: ${draftMeta.constraints}`,
        `Verification: ${draftMeta.verification}`,
      ].join('\n');
      db.prepare(`
        INSERT INTO tasks (task_id, client_request_id, payload_sha256, title, prompt, task_type, status,
          recommended_slots_json, required_cto_domains_json, project_context_json, draft_metadata_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, 'DRAFT', ?, ?, ?, ?, ?)
      `).run(
        taskId, clientRequestId, payloadSha256, draftMeta.title, structuredPrompt, taskType,
        JSON.stringify(slots), JSON.stringify(requiredCtoDomains),
        activeProj ? JSON.stringify(activeProj) : null, JSON.stringify(draftMeta), timestamp()
      );
      audit('VOICE_TICKET_DRAFT_CREATED', session.username, taskId, {
        clientRequestId, locale: normalizedRawLocale, taskType, projectPath: activeProj?.projectPath ?? null,
      });
      return success({ task: taskView(getTask.get(taskId)), draftMetadata: draftMeta, deduplicated: false }, 201);
    });
  }

  function confirmVoiceTicketDraft(token, { taskId, ownerApprovalOlId = null, title, prompt } = {}) {
    return authenticatedWrite(token, (session) => {
      if (!hasText(taskId)) return failure(400, 'INVALID_TASK_PAYLOAD');
      const task = getTask.get(taskId);
      if (!task) return failure(404, 'TASK_NOT_FOUND');
      if (task.status !== 'DRAFT') return failure(409, 'ERR_TASK_NOT_IN_DRAFT');
      const nextTitle = hasText(title) ? title.trim() : task.title;
      const nextPrompt = hasText(prompt) ? prompt.trim() : task.prompt;
      db.prepare("UPDATE tasks SET status = 'CREATED', title = ?, prompt = ? WHERE task_id = ?")
        .run(nextTitle, nextPrompt, taskId);
      audit('VOICE_TICKET_DRAFT_CONFIRMED', session.username, taskId, { ownerApprovalOlId });
      return success({ task: taskView(getTask.get(taskId)) });
    });
  }

  function discardVoiceTicketDraft(token, { taskId, reason = 'OWNER_DISCARDED' } = {}) {
    return authenticatedWrite(token, (session) => {
      if (!hasText(taskId)) return failure(400, 'INVALID_TASK_PAYLOAD');
      const task = getTask.get(taskId);
      if (!task) return failure(404, 'TASK_NOT_FOUND');
      if (task.status !== 'DRAFT') return failure(409, 'ERR_TASK_NOT_IN_DRAFT');
      db.prepare("UPDATE tasks SET status = 'DISCARDED' WHERE task_id = ?").run(taskId);
      audit('VOICE_TICKET_DRAFT_DISCARDED', session.username, taskId, { reason });
      return success({ task: taskView(getTask.get(taskId)) });
    });
  }

  function approveGrant(token, {
    taskId, ownerApprovalOlId, slots, nowIso, ownerCarbonApprovalOlId, autoFallbackSunset = false,
  } = {}) {
    return authenticatedWrite(token, (session) => {
      if (!hasText(taskId) || !hasText(ownerApprovalOlId) || !Array.isArray(slots) || slots.length === 0) {
        return failure(400, 'INVALID_GRANT_PAYLOAD');
      }
      const approvalTime = Date.parse(nowIso || timestamp());
      if (!Number.isFinite(approvalTime)) return failure(400, 'INVALID_APPROVAL_TIME');
      const task = getTask.get(taskId);
      if (!task) return failure(404, 'TASK_NOT_FOUND');
      if (task.status === 'DRAFT') return failure(409, 'ERR_VOICE_TICKET_STILL_DRAFT');
      if (task.status === 'DISCARDED') return failure(409, 'ERR_VOICE_TICKET_DISCARDED');
      const approvedSlots = [];
      for (const slot of slots) {
        const result = validateGrantSlot(slot, { approvalTime, ownerCarbonApprovalOlId, autoFallbackSunset });
        if (!result.ok) {
          return rejectSpawn(session, 'APPROVE_GRANT', taskId, result.error, result.status,
            { role: slot?.role ?? null, model: slot?.model ?? null });
        }
        approvedSlots.push(result.slot);
      }
      const allocation = evaluateAllocationRatio(approvedSlots);
      if (approvedSlots.length >= 2 && allocation.geminiSlots > 0 && !allocation.compliant7030) {
        return rejectSpawn(session, 'APPROVE_GRANT', taskId, 'ERR_ALLOCATION_70_30_VIOLATION', 403, allocation);
      }
      const grantId = randomUUID();
      const sunsetFallbackApplied = approvedSlots.some((slot) => slot.sunsetFallbackApplied === true);
      db.prepare(`
        INSERT INTO assignment_grants (grant_id, task_id, owner_approval_ol_id, slots_json, approved_at)
        VALUES (?, ?, ?, ?, ?)
      `).run(grantId, taskId, ownerApprovalOlId, JSON.stringify(approvedSlots), timestamp());
      db.prepare("UPDATE tasks SET status = 'GRANT_APPROVED' WHERE task_id = ?").run(taskId);
      audit('GRANT_APPROVED', session.username, taskId, {
        grantId, ownerApprovalOlId, ownerCarbonApprovalOlId: ownerCarbonApprovalOlId ?? null, sunsetFallbackApplied,
      });
      const grant = grantView(db.prepare('SELECT * FROM assignment_grants WHERE grant_id = ?').get(grantId));
      return success({ grant, task: taskView(getTask.get(taskId)), sunsetFallbackApplied });
    });
  }

  function checkCircuitBreakerInternal({
    session, taskId = null, role, model, effort, currentSlot, usedPctOverride,
    simulatedPrimaryUsedPct, simulatedSecondaryUsedPct, useLiveCodexProbe = false,
    safeRemainingThresholdPct = 15, policy = 'AUTO_ROTATE_OR_THROTTLE',
  }) {
    if (!Number.isFinite(safeRemainingThresholdPct) || safeRemainingThresholdPct < 1 || safeRemainingThresholdPct > 95) {
      return failure(400, 'INVALID_CIRCUIT_BREAKER_THRESHOLD');
    }
    const isGemini = /^Gemini/i.test(model ?? '') || role === 'RESEARCHER' || role === 'COMMENTER';
    const liveCodex = useLiveCodexProbe
      && LIVE_PROBE_CACHE.codex?.liveVerified === true
      && Date.now() < LIVE_PROBE_CACHE.codexExpires
      ? LIVE_PROBE_CACHE.codex
      : null;
    const liveHasQuotaWindows = Boolean(
      liveCodex && (Number.isFinite(liveCodex.primaryWindow?.usedPct) || Number.isFinite(liveCodex.secondaryWindow?.usedPct))
    );
    if (useLiveCodexProbe) {
      if (!liveCodex || !liveHasQuotaWindows) {
        return failure(503, 'ERR_LIVE_QUOTA_PROBE_UNAVAILABLE');
      }
      if (isGemini || !liveCodex.mappedWorkspaceType || currentSlot?.workspace_type !== liveCodex.mappedWorkspaceType) {
        return failure(409, 'ERR_LIVE_PROBE_WORKSPACE_MISMATCH', {
          slotWorkspaceType: isGemini ? 'GEMINI' : (currentSlot?.workspace_type ?? null),
          probedWorkspaceType: liveCodex.mappedWorkspaceType ?? null,
        });
      }
    }
    if (!useLiveCodexProbe && (usedPctOverride === null || (isGemini && simulatedPrimaryUsedPct === undefined && usedPctOverride === undefined))) {
      const cb = { action: 'SKIPPED_UNKNOWN_QUOTA', effectiveRemainingPct: null, safeRemainingThresholdPct };
      audit('CIRCUIT_BREAKER_SKIPPED_UNKNOWN_QUOTA', session.username, taskId, { role, model, effort });
      return success({ circuitBreaker: cb, selectedSlot: currentSlot, effectiveEffort: effort, initialLineage: currentSlot ? [currentSlot.slot_id] : [] });
    }
    const primaryPct = useLiveCodexProbe
      ? liveCodex?.primaryWindow?.usedPct
      : Number.isFinite(simulatedPrimaryUsedPct)
        ? simulatedPrimaryUsedPct
        : liveCodex?.primaryWindow?.usedPct;
    const secondaryPct = useLiveCodexProbe
      ? liveCodex?.secondaryWindow?.usedPct
      : Number.isFinite(simulatedSecondaryUsedPct)
        ? simulatedSecondaryUsedPct
        : liveCodex?.secondaryWindow?.usedPct;
    let effectiveRemainingPct;
    let quotaSource = 'SQLITE_ACCOUNT_POOL';
    if (Number.isFinite(primaryPct) || Number.isFinite(secondaryPct)) {
      const rem5h = Number.isFinite(primaryPct) ? Math.max(0, 100 - primaryPct) : 100;
      const rem7d = Number.isFinite(secondaryPct) ? Math.max(0, 100 - secondaryPct) : 100;
      effectiveRemainingPct = Math.min(rem5h, rem7d);
      if (useLiveCodexProbe && liveCodex) {
        quotaSource = 'LIVE_CODEX_APP_SERVER';
        if (currentSlot?.slot_id && currentSlot.workspace_type === liveCodex.mappedWorkspaceType) {
          db.prepare('UPDATE account_pool SET used_pct = ? WHERE slot_id = ? AND workspace_type = ?')
            .run(Math.round(100 - effectiveRemainingPct), currentSlot.slot_id, liveCodex.mappedWorkspaceType);
        }
      } else {
        quotaSource = 'SIMULATED_WINDOWS';
      }
    } else if (Number.isFinite(usedPctOverride)) {
      effectiveRemainingPct = Math.max(0, 100 - usedPctOverride);
      quotaSource = 'OVERRIDE_PCT';
    } else {
      effectiveRemainingPct = Math.max(0, 100 - (currentSlot?.used_pct ?? 0));
    }

    const heavyEffort = effort === 'high' || effort === 'xhigh';
    if (!heavyEffort || effectiveRemainingPct >= safeRemainingThresholdPct) {
      return success({
        circuitBreaker: { action: 'ALLOW', quotaSource, effectiveRemainingPct, safeRemainingThresholdPct },
        selectedSlot: currentSlot,
        effectiveEffort: effort,
        initialLineage: currentSlot ? [currentSlot.slot_id] : [],
      });
    }

    // Dưới ngưỡng an toàn (< 15%) trên bước high/xhigh
    if (policy === 'AUTO_ROTATE' || policy === 'AUTO_ROTATE_OR_THROTTLE') {
      const candidateSlots = db.prepare("SELECT * FROM account_pool WHERE status <> 'COOLDOWN_429' ORDER BY rowid").all();
      const backup = candidateSlots.find((s) => s.slot_id !== currentSlot?.slot_id && (100 - s.used_pct) >= safeRemainingThresholdPct);
      if (backup) {
        const fromSlotId = currentSlot?.slot_id ?? null;
        activateSlot(backup);
        const initialLineage = addAuthor(fromSlotId ? [fromSlotId] : [], backup.slot_id);
        const cb = {
          action: 'AUTO_ROTATED',
          fromSlotId,
          toSlotId: backup.slot_id,
          effectiveRemainingPct,
          backupRemainingPct: 100 - backup.used_pct,
          safeRemainingThresholdPct,
        };
        audit('CIRCUIT_BREAKER_AUTO_ROTATED', session.username, taskId, cb);
        return success({ circuitBreaker: cb, selectedSlot: backup, effectiveEffort: effort, initialLineage });
      }
    }

    // Xét hạ effort (THROTTLE_EFFORT) nhưng bảo vệ tuyệt đối 3 Hard Pins của M1.5
    if (HARD_PIN_ROLES.has(role)) {
      audit('CIRCUIT_BREAKER_TRIPPED', session.username, taskId, {
        role, model, effort, effectiveRemainingPct, safeRemainingThresholdPct, hardPinProtected: true,
      }, 'CIRCUIT_BREAKER_TRIPPED');
      return failure(429, 'ERR_CIRCUIT_BREAKER_TRIPPED', {
        hardPinProtected: true, role, model, requiredEffort: effort, effectiveRemainingPct, safeRemainingThresholdPct,
      });
    }

    const loweredEffort = effort === 'xhigh' ? 'high' : 'medium';
    const cb = {
      action: 'THROTTLED',
      previousEffort: effort,
      throttledEffort: loweredEffort,
      effectiveRemainingPct,
      safeRemainingThresholdPct,
    };
    audit('CIRCUIT_BREAKER_THROTTLED', session.username, taskId, cb);
    return success({
      circuitBreaker: cb,
      selectedSlot: currentSlot,
      effectiveEffort: loweredEffort,
      initialLineage: currentSlot ? [currentSlot.slot_id] : [],
    });
  }

  function evaluateCircuitBreaker(token, {
    taskId = null, role = 'EXECUTOR', model = 'gpt-6.2-sol', effort = 'high',
    usedPct, simulatedPrimaryUsedPct, simulatedSecondaryUsedPct,
    safeRemainingThresholdPct = 15, policy = 'AUTO_ROTATE_OR_THROTTLE',
  } = {}) {
    return authenticatedWrite(token, (session) => {
      const active = db.prepare("SELECT * FROM account_pool WHERE status = 'ACTIVE'").get();
      const current = session.activeSlotId === null ? null : getSlot.get(session.activeSlotId);
      const selected = available(current) ? current : active;
      return checkCircuitBreakerInternal({
        session, taskId, role, model, effort, currentSlot: selected,
        usedPctOverride: usedPct, simulatedPrimaryUsedPct, simulatedSecondaryUsedPct,
        safeRemainingThresholdPct, policy,
      });
    });
  }

  function dispatchLane(token, {
    taskId, laneId, role = 'EXECUTOR', model = 'gpt-6.2-sol', effort = 'high', workerCount = 1,
    diffSummary = 'Initial candidate rev-A',
    simulatedPrimaryUsedPct, simulatedSecondaryUsedPct, useLiveCodexProbe = false,
    circuitBreakerPolicy = 'AUTO_ROTATE_OR_THROTTLE', safeRemainingThresholdPct = 15,
  } = {}) {
    return authenticatedWrite(token, (session) => {
      if (![taskId, laneId, role, model, effort].every(hasText) || typeof diffSummary !== 'string'
        || !Number.isSafeInteger(workerCount) || workerCount < 1) return failure(400, 'INVALID_LANE_PAYLOAD');
      const taskRow = getTask.get(taskId);
      if (taskRow?.status === 'DRAFT') return failure(409, 'ERR_VOICE_TICKET_STILL_DRAFT');
      if (taskRow?.status === 'DISCARDED') return failure(409, 'ERR_VOICE_TICKET_DISCARDED');
      const grant = db.prepare('SELECT * FROM assignment_grants WHERE task_id = ? AND ' + legacyGrants + ' ORDER BY rowid DESC LIMIT 1').get(taskId);
      if (!grant) return rejectSpawn(session, 'DISPATCH_LANE', taskId, 'ERR_GRANT_NOT_APPROVED');
      const slot = parse(grant.slots_json).find((item) => item.role === role && item.model === model && item.effort === effort);
      if (!slot) return rejectSpawn(session, 'DISPATCH_LANE', taskId, 'ERR_GRANT_SLOT_MISMATCH');
      const fanout = fanoutError({ ...slot, workerCount });
      if (fanout) return rejectSpawn(session, 'DISPATCH_LANE', taskId, fanout);
      const active = db.prepare("SELECT * FROM account_pool WHERE status = 'ACTIVE'").get();
      const current = session.activeSlotId === null ? null : getSlot.get(session.activeSlotId);
      const selected = available(current) ? current : active;
      if (!available(selected)) {
        audit('DISPATCH_LANE', session.username, laneId, { taskId }, 'ALL_SLOTS_EXHAUSTED');
        return failure(429, 'ALL_SLOTS_EXHAUSTED', { activeWorkspace: 'NONE', activeSlotId: null });
      }
      if (getLane.get(laneId)) return failure(409, 'ERR_LANE_ALREADY_EXISTS');

      const cbResult = checkCircuitBreakerInternal({
        session, taskId, role, model, effort, currentSlot: selected,
        simulatedPrimaryUsedPct, simulatedSecondaryUsedPct, useLiveCodexProbe,
        safeRemainingThresholdPct, policy: circuitBreakerPolicy,
      });
      if (!cbResult.ok) return cbResult;

      const finalSlot = cbResult.selectedSlot ?? selected;
      const activeSlotId = finalSlot.slot_id;
      const finalEffort = cbResult.effectiveEffort ?? effort;
      const initialLineage = cbResult.initialLineage?.length ? cbResult.initialLineage : [activeSlotId];
      const candidateRevision = revisionFor(taskId, laneId, diffSummary);
      const taskProjContext = taskRow?.project_context_json ? parse(taskRow.project_context_json) : null;
      const laneProjContext = enrichLaneProjectContext(taskProjContext);
      const continuationBundle = cbResult.circuitBreaker.action === 'AUTO_ROTATED'
        ? {
            reason: 'CIRCUIT_BREAKER_AUTO_ROTATED',
            fromSlotId: cbResult.circuitBreaker.fromSlotId,
            toSlotId: activeSlotId,
            preservedRevision: candidateRevision,
            authorLineage: initialLineage,
          }
        : null;

      db.prepare(`
        INSERT INTO lanes (lane_id, task_id, role, model, effort, worker_count, active_slot_id,
          author_lineage_json, candidate_revision, diff_summary, status, continuation_bundle_json,
          project_context_json, circuit_breaker_json, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'OPEN', ?, ?, ?, ?)
      `).run(
        laneId, taskId, role, model, finalEffort, workerCount, activeSlotId,
        JSON.stringify(initialLineage), candidateRevision, diffSummary,
        continuationBundle ? JSON.stringify(continuationBundle) : null,
        laneProjContext ? JSON.stringify(laneProjContext) : null,
        JSON.stringify(cbResult.circuitBreaker),
        timestamp()
      );
      audit('LANE_DISPATCHED', session.username, laneId, {
        taskId, grantId: grant.grant_id, candidateRevision, activeSlotId, circuitBreaker: cbResult.circuitBreaker,
      });
      return success({ lane: laneView(getLane.get(laneId)), circuitBreaker: cbResult.circuitBreaker }, 201);
    });
  }

  function sendMessage(token, {
    taskId, laneId = null, replyTo = null, msgType = 'QUESTION', fromActor, toActor,
    candidateRevision = null, body, dataPayload = null,
  } = {}) {
    return authenticatedWrite(token, (session) => {
      if (![taskId, msgType, fromActor, toActor].every(hasText) || typeof body !== 'string'
        || ![laneId, replyTo, candidateRevision].every((value) => value === null || typeof value === 'string')) {
        return failure(400, 'INVALID_MESSAGE_PAYLOAD');
      }
      if (replyTo !== null) {
        const parent = db.prepare('SELECT task_id FROM messages WHERE msg_id = ?').get(replyTo);
        if (!parent || parent.task_id !== taskId) return failure(404, 'ERR_REPLY_TARGET_NOT_FOUND');
      }
      if (!getTask.get(taskId)) return failure(404, 'TASK_NOT_FOUND');
      if (laneId !== null && getLane.get(laneId)?.task_id !== taskId) return failure(404, 'LANE_NOT_FOUND');
      const msgId = randomUUID();
      db.prepare(`
        INSERT INTO messages (msg_id, task_id, lane_id, reply_to, msg_type, from_actor, to_actor,
          candidate_revision, body, data_payload_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(msgId, taskId, laneId, replyTo, msgType, fromActor, toActor, candidateRevision,
        body, JSON.stringify(dataPayload), timestamp());
      audit('MESSAGE_SENT', session.username, msgId, { taskId, laneId, replyTo, msgType, fromActor, toActor });
      const message = messageView(db.prepare('SELECT * FROM messages WHERE msg_id = ?').get(msgId));
      return success({ message }, 201);
    });
  }

  function mutateLaneDiff(token, { laneId, newDiffSummary, actorSlotId } = {}) {
    return authenticatedWrite(token, (session) => {
      if (!hasText(laneId) || !hasText(actorSlotId) || typeof newDiffSummary !== 'string') {
        return failure(400, 'INVALID_DIFF_PAYLOAD');
      }
      const lane = getLane.get(laneId);
      if (!lane) return failure(404, 'LANE_NOT_FOUND');
      if (lane.dispatched_generation !== null) return failure(409, 'ERR_PHYSICAL_LANE_REQUIRES_BRIDGE');
      const previousRevision = lane.candidate_revision;
      const newRevision = revisionFor(lane.task_id, laneId, newDiffSummary);
      const authorLineage = addAuthor(parse(lane.author_lineage_json) ?? [], actorSlotId);
      if (lane.status === 'INTEGRATED' && (newRevision !== previousRevision
        || !(parse(lane.author_lineage_json) ?? []).includes(actorSlotId))) {
        db.prepare("UPDATE lanes SET status = 'OPEN', integrated_receipt_json = NULL WHERE lane_id = ?").run(laneId);
        db.prepare(`
          UPDATE tasks SET status = 'GRANT_APPROVED' WHERE task_id = ?
          AND NOT EXISTS (SELECT 1 FROM lanes WHERE task_id = ? AND status = 'INTEGRATED')
        `).run(lane.task_id, lane.task_id);
      }
      db.prepare(`
        UPDATE lanes SET diff_summary = ?, candidate_revision = ?, author_lineage_json = ?, updated_at = ?
        WHERE lane_id = ?
      `).run(newDiffSummary, newRevision, JSON.stringify(authorLineage), timestamp(), laneId);
      const revoked = db.prepare(`
        UPDATE verdicts SET status = 'REVOKED_BY_DIFF'
        WHERE lane_id = ? AND candidate_revision <> ? AND status = 'VALID'
          AND ((role = 'QA' AND decision = 'PASS') OR (role = 'CTO' AND decision = 'APPROVE'))
        RETURNING verdict_id, candidate_revision
      `).all(laneId, newRevision);
      for (const verdict of revoked) {
        audit('REVOKED_BY_DIFF', session.username, verdict.verdict_id,
          { laneId, previousRevision: verdict.candidate_revision, newRevision }, 'REVOKED_BY_DIFF');
      }
      db.prepare(`
        UPDATE shadow_diffs SET status = 'STALE_BY_DIFF', updated_at = ?
        WHERE task_id = ?
          AND status <> 'STALE_BY_DIFF'
          AND (
            (lane_id = ? AND candidate_revision <> ?)
            OR (
              lane_id IS NULL
              AND candidate_revision = ?
              AND NOT EXISTS (SELECT 1 FROM lanes l WHERE l.task_id = ? AND l.candidate_revision = ?)
            )
          )
      `).run(timestamp(), lane.task_id, laneId, newRevision, previousRevision, lane.task_id, previousRevision);
      audit('LANE_DIFF_MUTATED', session.username, laneId,
        { previousRevision, newRevision, actorSlotId, revokedVerdictCount: revoked.length });
      return success({ lane: laneView(getLane.get(laneId)), newRevision, revokedVerdictCount: revoked.length });
    });
  }

  function validReviews(lane) {
    const lineage = new Set(parse(lane.author_lineage_json) ?? []);
    return db.prepare(`
      SELECT * FROM verdicts WHERE lane_id = ? AND candidate_revision = ? AND status = 'VALID'
      ORDER BY rowid DESC
    `).all(lane.lane_id, lane.candidate_revision).filter((row) => !lineage.has(row.actor_id));
  }

  function recordVerdict(token, { laneId, role, domain = 'ui', actorId, candidateRevision, decision } = {}) {
    return authenticatedWrite(token, (session) => {
      if (![laneId, role, domain, actorId, candidateRevision, decision].every(hasText)) {
        return failure(400, 'INVALID_VERDICT_PAYLOAD');
      }
      const lane = getLane.get(laneId);
      if (!lane) return failure(404, 'LANE_NOT_FOUND');
      if (lane.dispatched_generation !== null) return failure(409, 'ERR_PHYSICAL_LANE_REQUIRES_BRIDGE');
      if (lane.candidate_revision !== candidateRevision) return failure(409, 'ERR_STALE_CANDIDATE_REVISION');
      if ((parse(lane.author_lineage_json) ?? []).includes(actorId)) {
        audit('SELF_APPROVAL_BLOCKED', actorId, laneId,
          { role, domain, candidateRevision, requestedBy: session.username }, 'SELF_APPROVAL_BLOCKED');
        return failure(403, 'ERR_SELF_APPROVAL_FORBIDDEN');
      }
      if (role === 'CTO' && decision === 'APPROVE') {
        if (!validReviews(lane).some((review) => review.role === 'QA' && review.decision === 'PASS')) {
          return failure(409, 'ERR_QA_PASS_REQUIRED_BEFORE_CTO');
        }
        if (!(parse(getTask.get(lane.task_id).required_cto_domains_json) ?? []).includes(domain)) {
          return failure(400, 'ERR_INVALID_CTO_DOMAIN');
        }
      }
      const verdictId = randomUUID();
      db.prepare(`
        INSERT INTO verdicts (verdict_id, task_id, lane_id, role, domain, actor_id, candidate_revision,
          decision, status, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'VALID', ?)
      `).run(verdictId, lane.task_id, laneId, role, domain, actorId, candidateRevision, decision, timestamp());
      audit('VERDICT_RECORDED', actorId, verdictId,
        { laneId, role, domain, decision, candidateRevision, requestedBy: session.username });
      const verdict = verdictView(db.prepare('SELECT * FROM verdicts WHERE verdict_id = ?').get(verdictId));
      return success({ verdict }, 201);
    });
  }

  function integrateLane(token, { laneId, expectedRevision } = {}) {
    return authenticatedWrite(token, (session) => {
      if (!hasText(laneId) || (expectedRevision !== undefined && typeof expectedRevision !== 'string')) {
        return failure(400, 'INVALID_INTEGRATION_PAYLOAD');
      }
      const lane = getLane.get(laneId);
      if (!lane) return failure(404, 'LANE_NOT_FOUND');
      if (lane.dispatched_generation !== null) return failure(409, 'ERR_PHYSICAL_LANE_REQUIRES_BRIDGE');
      if (lane.candidate_revision !== expectedRevision) return failure(409, 'ERR_REVISION_MISMATCH_OR_MISSING_CTO');
      const task = getTask.get(lane.task_id);
      const reviews = validReviews(lane);
      const qa = reviews.find((review) => review.role === 'QA' && review.decision === 'PASS');
      const domains = parse(task.required_cto_domains_json) ?? [];
      const ctoReviews = domains.map((domain) => reviews.find((review) =>
        review.role === 'CTO' && review.decision === 'APPROVE' && review.domain === domain));
      if (!qa || ctoReviews.some((review) => !review)) return failure(409, 'ERR_REVISION_MISMATCH_OR_MISSING_CTO');
      if (lane.status === 'INTEGRATED' && lane.integrated_receipt_json) {
        return success({ integratedReceipt: parse(lane.integrated_receipt_json), lane: laneView(lane), task: taskView(task) });
      }
      const integratedAt = timestamp();
      const integratedReceipt = {
        receiptId: randomUUID(), taskId: lane.task_id, laneId, revision: expectedRevision,
        authorLineage: parse(lane.author_lineage_json) ?? [], qaActor: qa.actor_id,
        ctoApprovals: ctoReviews.map((review) => ({ domain: review.domain, actorId: review.actor_id })),
        integratedAt,
      };
      db.prepare(`
        UPDATE lanes SET status = 'INTEGRATED', integrated_receipt_json = ?, updated_at = ? WHERE lane_id = ?
      `).run(JSON.stringify(integratedReceipt), integratedAt, laneId);
      db.prepare("UPDATE tasks SET status = 'INTEGRATED' WHERE task_id = ?").run(lane.task_id);
      audit('LANE_INTEGRATED', session.username, laneId, { ...integratedReceipt, integratedReceipt });
      return success({ integratedReceipt, lane: laneView(getLane.get(laneId)), task: taskView(getTask.get(lane.task_id)) });
    });
  }

  const timelineKey = (revision, stepIndex) => JSON.stringify([revision, stepIndex]);
  const retryTimelineIngest = Symbol('retryTimelineIngest');
  const readHotTimeline = (taskId) => db.prepare('SELECT rowid,* FROM timeline_events WHERE task_id=? ORDER BY rowid').all(taskId);

  function buildTimelineResponse(taskId, archives = [], rows = readHotTimeline(taskId)) {
    const combined = new Map(archives.map((row) => [timelineKey(row.candidate_revision, row.step_index), row]));
    for (const row of rows) {
      const key = timelineKey(row.candidate_revision, row.step_index);
      combined.set(key, { ...row, rowid: combined.get(key)?.rowid ?? row.rowid });
    }
    const steps = [...combined.values()].sort((a, b) => a.rowid - b.rowid).map(timelineStepView);
    let totalTokens = 0;
    let totalDurationMs = 0;
    let qaFailCount = 0;
    let blockerCount = 0;
    let failover429Count = 0;
    const byRev = new Map();
    for (const s of steps) {
      if (typeof s.tokensUsed === 'number') totalTokens += s.tokensUsed;
      if (typeof s.durationMs === 'number') totalDurationMs += s.durationMs;
      if (s.eventMarker === 'QA_FAIL') qaFailCount += 1;
      if (s.eventMarker === 'BLOCKER') blockerCount += 1;
      if (s.eventMarker === '429_FAILOVER') failover429Count += 1;
      const revEntry = byRev.get(s.candidateRevision) ?? {
        candidateRevision: s.candidateRevision,
        stepCount: 0,
        totalTokens: 0,
        totalDurationMs: 0,
        markers: [],
      };
      revEntry.stepCount += 1;
      if (typeof s.tokensUsed === 'number') revEntry.totalTokens += s.tokensUsed;
      if (typeof s.durationMs === 'number') revEntry.totalDurationMs += s.durationMs;
      revEntry.markers.push(s.eventMarker);
      byRev.set(s.candidateRevision, revEntry);
    }
    const runComparison = [];
    let prevTokens = null;
    for (const entry of byRev.values()) {
      runComparison.push({
        ...entry,
        tokenDeltaFromPrevious: prevTokens === null ? 0 : entry.totalTokens - prevTokens,
      });
      prevTokens = entry.totalTokens;
    }
    return {
      taskId,
      steps,
      summary: {
        totalSteps: steps.length,
        totalTokens,
        totalDurationMs,
        qaFailCount,
        blockerCount,
        failover429Count,
      },
      runComparison,
    };
  }

  function ingestTimelineRows(token, {
    taskId, laneId = null, candidateRevision = 'rev-A', steps = [], transcriptJsonl = null, transcriptPath = null, receipts = [],
  } = {}, archives = [], expectedCatalog) {
    return authenticatedWrite(token, (session) => {
      if (!hasText(taskId)) return failure(400, 'INVALID_TIMELINE_PAYLOAD');
      if (!getTask.get(taskId)) return failure(404, 'TASK_NOT_FOUND');
      if (expectedCatalog && !isDeepStrictEqual(orchestration.archiveCatalog(taskId), expectedCatalog)) return retryTimelineIngest;
      let rawJsonl = typeof transcriptJsonl === 'string' ? transcriptJsonl : '';
      if (hasText(transcriptPath)) {
        const resolved = path.resolve(transcriptPath);
        const checkTarget = fs.existsSync(resolved)
          ? fs.realpathSync.native(resolved)
          : fs.existsSync(path.dirname(resolved))
            ? path.join(fs.realpathSync.native(path.dirname(resolved)), path.basename(resolved))
            : resolved;
        const realRepo = fs.existsSync(repoRoot) ? fs.realpathSync.native(repoRoot) : path.resolve(repoRoot);
        const realData = fs.existsSync(dataDir) ? fs.realpathSync.native(dataDir) : path.resolve(dataDir);
        if (!isWithin(realRepo, checkTarget) && !isWithin(realData, checkTarget)) {
          return failure(403, 'ERR_PATH_OUTSIDE_ALLOWED_ROOT');
        }
        if (!fs.existsSync(checkTarget)) return failure(404, 'TRANSCRIPT_FILE_NOT_FOUND');
        rawJsonl = fs.readFileSync(checkTarget, 'utf8');
      }

      const normalizedSteps = [];
      let skippedMalformedLines = 0;
      if (rawJsonl.trim()) {
        for (const line of rawJsonl.split(/\r?\n/)) {
          if (!line.trim()) continue;
          try {
            const parsed = JSON.parse(line);
            if (!isRecord(parsed)) {
              skippedMalformedLines += 1;
              continue;
            }
            const rawTokens = Object.hasOwn(parsed, 'tokens_used') ? parsed.tokens_used : parsed.tokensUsed;
            normalizedSteps.push({
              stepIndex: Number.isInteger(parsed.step_index ?? parsed.stepIndex) ? (parsed.step_index ?? parsed.stepIndex) : (normalizedSteps.length + 1),
              role: String(parsed.role ?? 'EXECUTOR'),
              actorId: String(parsed.actor ?? parsed.actorId ?? 'agent'),
              model: String(parsed.model ?? 'gpt-6.2-sol'),
              effort: String(parsed.effort ?? 'high'),
              durationMs: typeof (parsed.duration_ms ?? parsed.durationMs) === 'number' ? (parsed.duration_ms ?? parsed.durationMs) : 0,
              tokensUsed: rawTokens === null ? null : typeof rawTokens === 'number' ? rawTokens : 0,
              toolsCalled: Array.isArray(parsed.tools ?? parsed.toolsCalled) ? (parsed.tools ?? parsed.toolsCalled) : [],
              eventMarker: String(parsed.marker ?? parsed.eventMarker ?? 'NORMAL'),
              candidateRevision: String(parsed.revision ?? parsed.candidateRevision ?? candidateRevision),
              sourceRef: 'transcript.jsonl',
            });
          } catch {
            skippedMalformedLines += 1;
          }
        }
      }
      for (const s of Array.isArray(steps) ? steps : []) {
        if (!isRecord(s)) continue;
        normalizedSteps.push({
          stepIndex: Number.isInteger(s.stepIndex) ? s.stepIndex : (normalizedSteps.length + 1),
          role: String(s.role ?? 'EXECUTOR'),
          actorId: String(s.actorId ?? 'agent'),
          model: String(s.model ?? 'gpt-6.2-sol'),
          effort: String(s.effort ?? 'high'),
          durationMs: typeof s.durationMs === 'number' ? s.durationMs : 0,
          tokensUsed: s.tokensUsed === null ? null : typeof s.tokensUsed === 'number' ? s.tokensUsed : 0,
          toolsCalled: Array.isArray(s.toolsCalled) ? s.toolsCalled : [],
          eventMarker: String(s.eventMarker ?? 'NORMAL'),
          candidateRevision: String(s.candidateRevision ?? candidateRevision),
          sourceRef: s.sourceRef ?? 'api',
        });
      }
      for (const r of Array.isArray(receipts) ? receipts : []) {
        if (!isRecord(r)) continue;
        normalizedSteps.push({
          stepIndex: normalizedSteps.length + 1,
          role: String(r.role ?? 'CTO'),
          actorId: String(r.actorId ?? 'cto'),
          model: String(r.model ?? 'gpt-6.2-astra'),
          effort: String(r.effort ?? 'medium'),
          durationMs: typeof r.durationMs === 'number' ? r.durationMs : 500,
          tokensUsed: typeof r.tokensUsed === 'number' ? r.tokensUsed : 0,
          toolsCalled: ['company-receipt'],
          eventMarker: String(r.eventMarker ?? 'CTO_APPROVE'),
          candidateRevision: String(r.revision ?? r.candidateRevision ?? candidateRevision),
          sourceRef: 'company-receipt',
        });
      }

      const upsert = db.prepare(`
        INSERT INTO timeline_events (
          rowid, step_id, task_id, lane_id, step_index, role, actor_id, model, effort,
          duration_ms, tokens_used, tools_called_json, event_marker, candidate_revision, source_ref, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(task_id, candidate_revision, step_index) DO UPDATE SET
          role = excluded.role,
          actor_id = excluded.actor_id,
          model = excluded.model,
          effort = excluded.effort,
          duration_ms = excluded.duration_ms,
          tokens_used = excluded.tokens_used,
          tools_called_json = excluded.tools_called_json,
          event_marker = excluded.event_marker,
          source_ref = excluded.source_ref
      `);

      const historical = new Map(archives.map((row) => [timelineKey(row.candidate_revision, row.step_index), row]));
      const getHot = db.prepare('SELECT rowid FROM timeline_events WHERE task_id=? AND candidate_revision=? AND step_index=?');
      const rowidTaken = db.prepare('SELECT 1 FROM timeline_events WHERE rowid=?');
      let nextRowid = orchestration && db.prepare(
        'SELECT MAX((SELECT COALESCE(MAX(rowid),0) FROM timeline_events), (SELECT COALESCE(MAX(CAST(archive_path AS INTEGER)),0) FROM janitor_archives)) AS highwater',
      ).get().highwater;
      for (const item of normalizedSteps) {
        const old = historical.get(timelineKey(item.candidateRevision, item.stepIndex));
        const rowid = getHot.get(taskId, item.candidateRevision, item.stepIndex)?.rowid ??
          (old && !rowidTaken.get(old.rowid) ? old.rowid : orchestration ? ++nextRowid : null);
        upsert.run(
          rowid, old?.step_id ?? randomUUID(), taskId, laneId, item.stepIndex, item.role, item.actorId,
          item.model, item.effort, item.durationMs, item.tokensUsed,
          JSON.stringify(item.toolsCalled), item.eventMarker, item.candidateRevision,
          item.sourceRef, old?.created_at ?? timestamp()
        );
      }

      const timeline = buildTimelineResponse(taskId, archives);
      audit('TIMELINE_INGESTED', session.username, taskId, {
        ingestedCount: normalizedSteps.length, skippedMalformedLines,
      });
      return success({
        taskId,
        ingestedCount: normalizedSteps.length,
        skippedMalformedLines,
        timeline,
        runComparison: timeline.runComparison,
      }, 201);
    });
  }

  function ingestTimeline(token, payload = {}) {
    if (!orchestration || !isSafeId(payload?.taskId) || !getTask.get(payload.taskId) || !requireAuth(token).ok) {
      return ingestTimelineRows(token, payload);
    }
    return (async () => {
      const { taskId } = payload;
      for (let attempt = 0; attempt < 5; attempt++) {
        const catalog = orchestration.archiveCatalog(taskId);
        const archive = await orchestration.readArchives(taskId, catalog);
        const result = ingestTimelineRows(token, payload, archive, catalog);
        if (result !== retryTimelineIngest) return result;
      }
      return failure(503, 'ERR_HARNESS_DB_BUSY');
    })();
  }

  function getTaskTimeline(token, { taskId } = {}) {
    const auth = requireAuth(token);
    if (!auth.ok) return auth;
    if (!hasText(taskId) || !getTask.get(taskId)) return failure(404, 'TASK_NOT_FOUND');
    if (orchestration) {
      db.exec('BEGIN');
      let catalog;
      let hot;
      try {
        catalog = orchestration.archiveCatalog(taskId);
        hot = readHotTimeline(taskId);
      } finally {
        db.exec('ROLLBACK');
      }
      return orchestration.readArchives(taskId, catalog).then((archive) => success(buildTimelineResponse(taskId, archive, hot)));
    }
    return success(buildTimelineResponse(taskId));
  }

  function createShadowDiff(token, {
    taskId, laneId = null, candidateRevision, stage = 'CTO', geminiReview, codexReview,
  } = {}) {
    return authenticatedWrite(token, (session) => {
      if (!hasText(taskId) || !hasText(candidateRevision) || !isRecord(geminiReview) || !isRecord(codexReview)) {
        return failure(400, 'ERR_SHADOW_DIFF_INVALID_STREAMS');
      }
      if (!getTask.get(taskId)) return failure(404, 'TASK_NOT_FOUND');
      const inferredLane = hasText(laneId)
        ? db.prepare('SELECT * FROM lanes WHERE task_id = ? AND lane_id = ?').get(taskId, laneId.trim())
        : db.prepare('SELECT * FROM lanes WHERE task_id = ? AND candidate_revision = ? ORDER BY rowid DESC LIMIT 1').get(taskId, candidateRevision);
      if (!inferredLane) {
        return failure(404, 'ERR_LANE_NOT_FOUND');
      }
      if (inferredLane.candidate_revision !== candidateRevision) {
        return failure(409, 'ERR_SHADOW_DIFF_REVISION_MISMATCH');
      }
      const targetLaneId = inferredLane.lane_id;
      const gProvider = String(geminiReview.provider ?? 'gemini').toLowerCase();
      const cProvider = String(codexReview.provider ?? 'codex').toLowerCase();
      if (gProvider !== 'gemini' || cProvider !== 'codex' || geminiReview.actorId === codexReview.actorId) {
        return failure(400, 'ERR_SHADOW_DIFF_INVALID_STREAMS');
      }
      if ((geminiReview.candidateRevision && geminiReview.candidateRevision !== candidateRevision)
        || (codexReview.candidateRevision && codexReview.candidateRevision !== candidateRevision)) {
        return failure(409, 'ERR_SHADOW_DIFF_REVISION_MISMATCH');
      }

      const gMap = new Map();
      const cMap = new Map();
      const allTopics = [];
      for (const item of Array.isArray(geminiReview.items) ? geminiReview.items : []) {
        if (!hasText(item?.gateOrTopic)) continue;
        gMap.set(item.gateOrTopic, item);
        if (!allTopics.includes(item.gateOrTopic)) allTopics.push(item.gateOrTopic);
      }
      for (const item of Array.isArray(codexReview.items) ? codexReview.items : []) {
        if (!hasText(item?.gateOrTopic)) continue;
        cMap.set(item.gateOrTopic, item);
        if (!allTopics.includes(item.gateOrTopic)) allTopics.push(item.gateOrTopic);
      }

      const consensusItems = [];
      const conflictItems = [];
      const omittedView = { decision: 'OMITTED', severity: 'OMITTED', sourceLine: null, summary: 'Không ghi nhận ở luồng này' };

      for (const topic of allTopics) {
        const g = gMap.get(topic);
        const c = cMap.get(topic);
        if (g && c && g.decision === c.decision && (g.severity ?? 'INFO') === (c.severity ?? 'INFO')) {
          consensusItems.push({
            gateOrTopic: topic,
            decision: g.decision,
            severity: g.severity ?? 'INFO',
            geminiSourceLine: g.sourceLine ?? null,
            codexSourceLine: c.sourceLine ?? null,
            summary: g.summary ?? c.summary ?? '',
          });
        } else {
          conflictItems.push({
            gateOrTopic: topic,
            geminiView: g
              ? { decision: g.decision, severity: g.severity ?? 'RISK', sourceLine: g.sourceLine ?? null, summary: g.summary ?? '' }
              : omittedView,
            codexView: c
              ? { decision: c.decision, severity: c.severity ?? 'RISK', sourceLine: c.sourceLine ?? null, summary: c.summary ?? '' }
              : omittedView,
          });
        }
      }

      const shadowId = randomUUID();
      const now = timestamp();
      const status = conflictItems.length > 0 ? 'PENDING_OWNER' : 'CONSENSUS_REACHED';
      db.prepare(`
        INSERT INTO shadow_diffs (
          shadow_id, task_id, lane_id, candidate_revision, stage, gemini_actor_id, codex_actor_id,
          consensus_items_json, conflict_items_json, status, owner_adjudication_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
      `).run(
        shadowId, taskId, targetLaneId, candidateRevision, stage,
        String(geminiReview.actorId ?? 'gemini-reviewer'),
        String(codexReview.actorId ?? 'codex-reviewer'),
        JSON.stringify(consensusItems), JSON.stringify(conflictItems),
        status, now, now
      );
      audit('SHADOW_DIFF_CREATED', session.username, shadowId, {
        taskId, laneId: targetLaneId, candidateRevision, consensusCount: consensusItems.length, conflictCount: conflictItems.length,
      });
      const row = db.prepare('SELECT * FROM shadow_diffs WHERE shadow_id = ?').get(shadowId);
      return success({ shadowDiff: shadowDiffView(row) }, 201);
    });
  }

  function isShadowDiffDrifted(row) {
    if (row.status === 'STALE_BY_DIFF') return true;
    if (row.lane_id) {
      const lane = db.prepare('SELECT candidate_revision FROM lanes WHERE task_id = ? AND lane_id = ?').get(row.task_id, row.lane_id);
      return !lane || lane.candidate_revision !== row.candidate_revision;
    }
    const matchingLane = db.prepare('SELECT 1 FROM lanes WHERE task_id = ? AND candidate_revision = ? LIMIT 1')
      .get(row.task_id, row.candidate_revision);
    return !matchingLane;
  }

  function getShadowDiffs(token, { taskId = null } = {}) {
    const auth = requireAuth(token);
    if (!auth.ok) return auth;
    const rows = hasText(taskId)
      ? db.prepare('SELECT * FROM shadow_diffs WHERE task_id = ? ORDER BY rowid DESC').all(taskId)
      : db.prepare('SELECT * FROM shadow_diffs ORDER BY rowid DESC').all();
    return success({ shadowDiffs: rows.map(shadowDiffView) });
  }

  function adjudicateShadowDiff(token, { shadowId, ownerApprovalOlId, resolutions, notes = '' } = {}) {
    return authenticatedWrite(token, (session) => {
      if (!hasText(shadowId) || !/^OL-\S+$/.test(ownerApprovalOlId ?? '') || !isRecord(resolutions)) {
        return failure(400, 'INVALID_SHADOW_ADJUDICATION');
      }
      const row = db.prepare('SELECT * FROM shadow_diffs WHERE shadow_id = ?').get(shadowId);
      if (!row) return failure(404, 'SHADOW_DIFF_NOT_FOUND');
      if (isShadowDiffDrifted(row)) {
        db.prepare("UPDATE shadow_diffs SET status = 'STALE_BY_DIFF', updated_at = ? WHERE shadow_id = ?")
          .run(timestamp(), shadowId);
        return failure(409, 'ERR_SHADOW_DIFF_STALE_REVISION');
      }
      const adjudication = {
        ownerApprovalOlId,
        resolutions,
        notes,
        adjudicatedBy: session.username,
        adjudicatedAt: timestamp(),
      };
      db.prepare(`
        UPDATE shadow_diffs SET status = 'ADJUDICATED_BY_OWNER', owner_adjudication_json = ?, updated_at = ?
        WHERE shadow_id = ?
      `).run(JSON.stringify(adjudication), adjudication.adjudicatedAt, shadowId);
      audit('SHADOW_DIFF_ADJUDICATED', session.username, shadowId, adjudication);
      return success({ shadowDiff: shadowDiffView(db.prepare('SELECT * FROM shadow_diffs WHERE shadow_id = ?').get(shadowId)) });
    });
  }

  function getPendingRemoteApprovals(token) {
    const auth = requireAuth(token);
    if (!auth.ok) return auth;
    const allTasks = db.prepare('SELECT * FROM tasks ORDER BY rowid DESC').all().map(taskView);
    const draftVoiceTickets = allTasks.filter((t) => t.status === 'DRAFT');
    const ungrantedTasks = allTasks.filter((t) => t.status === 'CREATED');
    const pendingShadowRows = db.prepare("SELECT * FROM shadow_diffs WHERE status = 'PENDING_OWNER' ORDER BY rowid DESC").all();
    const pendingShadowDiffs = pendingShadowRows
      .filter((row) => !isShadowDiffDrifted(row))
      .map(shadowDiffView);
    const allOpenLanes = openLanes.all().map(laneView);
    const qaPassedLanesAwaitingCto = allOpenLanes.filter((l) => {
      const reviews = validReviews({ lane_id: l.laneId, candidate_revision: l.candidateRevision, author_lineage_json: JSON.stringify(l.authorLineage) });
      return reviews.some((r) => r.role === 'QA' && r.decision === 'PASS');
    });
    return success({
      draftVoiceTickets,
      ungrantedTasks,
      pendingShadowDiffs,
      qaPassedLanesAwaitingCto,
      totalPendingCount: draftVoiceTickets.length + ungrantedTasks.length + pendingShadowDiffs.length + qaPassedLanesAwaitingCto.length,
    });
  }

  function runRemoteControl(args, timeout) {
    const configured = m32?.executables?.agy;
    const fallback = process.platform === 'win32' ? 'agy.exe' : 'agy';
    const executable = resolveNativeTool('agy', configured) ??
      (remoteControlRunner || args[0] === 'status' && configured === undefined ? fallback : null);
    if (!executable) return { status: null, error: fsError('ERR_PROVIDER_ADAPTER_UNAVAILABLE') };
    return (remoteControlRunner ?? spawnSync)(executable, ['remote-control', ...args], {
      encoding: 'utf8', windowsHide: true, timeout, shell: false, maxBuffer: 128 * 1024,
    });
  }

  function readKeepAwakeScript() {
    try {
      const script = fs.readFileSync(keepAwakeScriptPath, 'utf8');
      return /\bSetThreadExecutionState\b/.test(script) && !/powercfg/i.test(script) ? 'VERIFIED' : 'UNSAFE';
    } catch (error) {
      return error.code === 'ENOENT' ? 'MISSING' : 'UNSAFE';
    }
  }

  function controlRemoteDaemon(token, { action, instanceName } = {}) {
    const auth = requireOwner(token);
    if (!auth.ok) return auth;
    if (!['start', 'stop'].includes(action)) return failure(400, 'ERR_INVALID_REMOTE_ACTION');
    const safeName = instanceName === undefined ? 'AgentHarness' : instanceName;
    if (typeof safeName !== 'string' || safeName.length < 1 || safeName.length > 64 || /[^A-Za-z0-9._-]/.test(safeName)) {
      return failure(400, 'ERR_INVALID_REMOTE_INSTANCE_NAME');
    }
    const args = action === 'start' ? ['start', '--session', '--name', safeName] : ['stop'];
    let result;
    try { result = runRemoteControl(args, 10000); }
    catch (error) { result = { error }; }
    const ok = !result.error && result.status === 0;
    const commandOutput = [result.stdout, result.stderr].filter(Boolean).join('\n').trim();
    audit('REMOTE_DAEMON_CONTROL', auth.session.username, null, { action, exitCode: result.status ?? null }, ok ? 'OK' : 'FAILED');
    const remoteStatus = getRemoteControlStatus(token);
    return {
      ...(ok ? { ok: true } : { ok: false, error: 'ERR_REMOTE_CONTROL_FAILED' }),
      action, commandOutput, status: remoteStatus,
    };
  }

  let keepAwakeChild;
  const keepAwakeStopPath = path.join(path.dirname(keepAwakeScriptPath), 'keepawake_stop.flag');
  async function runKeepAwake({ action, scriptPath }) {
    if (process.platform !== 'win32') return failure(501, 'ERR_KEEPAWAKE_WINDOWS_REQUIRED');
    if (action === 'stop') {
      if (keepAwakeChild) {
        keepAwakeChild.kill();
      } else if (fs.existsSync(keepAwakeStatePath)) {
        try { fs.closeSync(fs.openSync(keepAwakeStopPath, 'wx')); }
        catch (error) { if (error.code !== 'EEXIST') throw error; }
      }
      return success();
    }
    if (keepAwakeChild) return success();
    const executable = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const child = spawn(executable, [
      '-NoProfile', '-NonInteractive', '-File', path.resolve(scriptPath), '-StateFile', path.resolve(keepAwakeStatePath),
      '-StopFile', path.resolve(keepAwakeStopPath),
    ], { shell: false, detached: true, windowsHide: true, stdio: 'ignore' });
    keepAwakeChild = child;
    const clear = () => { if (keepAwakeChild === child) keepAwakeChild = undefined; };
    child.once('exit', clear);
    return new Promise((resolve, reject) => {
      child.once('error', (error) => { clear(); reject(error); });
      child.once('spawn', () => { child.unref(); resolve(success()); });
    });
  }

  async function controlKeepAwake(token, { action } = {}) {
    const auth = requireOwner(token);
    if (!auth.ok) return auth;
    if (!['start', 'stop'].includes(action)) return failure(400, 'ERR_INVALID_KEEPAWAKE_ACTION');
    const checked = readKeepAwakeScript();
    if (checked === 'MISSING') {
      return failure(404, 'ERR_KEEPAWAKE_SCRIPT_NOT_FOUND', {
        guidance: 'Cài SmartKeepAwake_Worker.ps1 trong thư mục Scripts của tài khoản Windows chạy Harness.',
      });
    }
    if (checked !== 'VERIFIED') return failure(403, 'ERR_KEEPAWAKE_SCRIPT_UNSAFE');
    let result;
    try { result = await (keepAwakeRunner ?? runKeepAwake)({ action, scriptPath: keepAwakeScriptPath, statePath: keepAwakeStatePath }); }
    catch { result = failure(503, 'ERR_KEEPAWAKE_CONTROL_FAILED'); }
    audit('KEEPAWAKE_CONTROL', auth.session.username, null, { action }, result.ok ? 'OK' : 'FAILED');
    return { ...result, action };
  }

  function getRemoteControlStatus(token, { keepAwakePath } = {}) {
    const auth = requireAuth(token);
    if (!auth.ok) return auth;
    let daemonStatus = 'NOT_REGISTERED';
    let instanceName = null;
    let cliVerified = false;
    try {
      const res = runRemoteControl(['status'], 3500);
      const out = `${res.stdout ?? ''}\n${res.stderr ?? ''}`;
      if (res.status === 0 && /Daemon status:/i.test(out)) {
        cliVerified = true;
        daemonStatus = (/registered/i.test(out) && !/not\s+registered/i.test(out)) ? 'REGISTERED' : 'NOT_REGISTERED';
      }
      const instMatch = out.match(/Instance name:\s*([^\r\n]+)/i);
      if (instMatch) instanceName = instMatch[1].trim();
    } catch {
      daemonStatus = 'CLI_UNAVAILABLE';
    }

    const workerScriptVerified = readKeepAwakeScript() === 'VERIFIED';

    const targetKeepAwakePath = hasText(keepAwakePath) ? keepAwakePath : keepAwakeStatePath;
    let keepAwake = {
      status: 'STALE_OR_INACTIVE',
      active: false,
      pidAlive: false,
      mode: null,
      remSec: 0,
      busyNames: [],
      mechanism: 'SetThreadExecutionState',
      workerScriptVerified,
      powerPlanModified: false,
    };
    if (fs.existsSync(targetKeepAwakePath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(targetKeepAwakePath, 'utf8'));
        if (isRecord(parsed)) {
          let pidAlive = false;
          if (Number.isInteger(parsed.pid) && parsed.pid > 0) {
            try {
              process.kill(parsed.pid, 0);
              pidAlive = true;
            } catch (err) {
              pidAlive = err?.code === 'EPERM';
            }
          }
          keepAwake = {
            status: pidAlive ? 'ACTIVE' : 'STALE_OR_INACTIVE',
            active: pidAlive,
            pid: parsed.pid ?? null,
            pidAlive,
            mode: parsed.mode ?? 'Auto',
            idleSec: parsed.idleSec ?? 0,
            remSec: parsed.remSec ?? 0,
            busyNames: Array.isArray(parsed.busyNames) ? parsed.busyNames : [],
            userActive: Boolean(parsed.userActive),
            mechanism: 'SetThreadExecutionState',
            workerScriptVerified,
            powerPlanModified: false,
          };
        }
      } catch {}
    }

    const pending = getPendingRemoteApprovals(token);
    return success({
      hostName,
      cliVerified,
      daemonStatus,
      instanceName,
      powerPlanModified: false,
      keepAwake,
      pendingApprovalsCount: pending.ok ? pending.totalPendingCount : 0,
    });
  }

  function submitRemoteApproval(token, {
    idempotencyKey, targetType, targetId, expectedRevision = null, ownerApprovalOlId,
    decision = 'APPROVE', sourceDevice = 'phone-remote',
  } = {}) {
    return authenticatedWrite(token, (session) => {
      if (!hasText(idempotencyKey) || !hasText(targetType) || !hasText(targetId)
        || !/^OL-\S+$/.test(ownerApprovalOlId ?? '')
        || !['GRANT', 'PLAN', 'CTO_VERDICT', 'SHADOW_DIFF'].includes(targetType)
        || !['APPROVE', 'REJECT'].includes(decision)) {
        return failure(400, 'INVALID_REMOTE_APPROVAL');
      }
      const payloadSha256 = sha256(JSON.stringify({ targetType, targetId, expectedRevision, ownerApprovalOlId, decision }));
      const existing = db.prepare('SELECT * FROM remote_approvals WHERE idempotency_key = ?').get(idempotencyKey);
      if (existing) {
        if (existing.payload_sha256 !== payloadSha256) return failure(409, 'ERR_IDEMPOTENCY_PAYLOAD_MISMATCH');
        return success({ ...parse(existing.result_json), deduplicated: true });
      }

      let actionResult = {};
      if (targetType === 'GRANT') {
        const taskRow = getTask.get(targetId);
        if (!taskRow) return failure(404, 'TASK_NOT_FOUND');
        if (taskRow.status === 'DRAFT') return failure(409, 'ERR_VOICE_TICKET_STILL_DRAFT');
        if (taskRow.status === 'DISCARDED') return failure(409, 'ERR_VOICE_TICKET_DISCARDED');
        if (decision === 'APPROVE') {
          const slots = parse(taskRow.recommended_slots_json) ?? recommendedSlots(taskRow.task_type);
          const grantId = randomUUID();
          db.prepare(`
            INSERT INTO assignment_grants (grant_id, task_id, owner_approval_ol_id, slots_json, approved_at)
            VALUES (?, ?, ?, ?, ?)
          `).run(grantId, targetId, ownerApprovalOlId, JSON.stringify(slots), timestamp());
          db.prepare("UPDATE tasks SET status = 'GRANT_APPROVED' WHERE task_id = ?").run(targetId);
          actionResult = { grantId, task: taskView(getTask.get(targetId)) };
        } else {
          db.prepare("UPDATE tasks SET status = 'REJECTED_REMOTE' WHERE task_id = ?").run(targetId);
          actionResult = { task: taskView(getTask.get(targetId)) };
        }
      } else if (targetType === 'SHADOW_DIFF') {
        const row = db.prepare('SELECT * FROM shadow_diffs WHERE shadow_id = ?').get(targetId);
        if (!row) return failure(404, 'SHADOW_DIFF_NOT_FOUND');
        if (isShadowDiffDrifted(row)) {
          db.prepare("UPDATE shadow_diffs SET status = 'STALE_BY_DIFF', updated_at = ? WHERE shadow_id = ?")
            .run(timestamp(), targetId);
          return failure(409, 'ERR_SHADOW_DIFF_STALE_REVISION');
        }
        const nextStatus = decision === 'APPROVE' ? 'ADJUDICATED_BY_OWNER' : 'REJECTED_BY_OWNER';
        db.prepare('UPDATE shadow_diffs SET status = ?, updated_at = ? WHERE shadow_id = ?')
          .run(nextStatus, timestamp(), targetId);
        actionResult = { shadowDiff: shadowDiffView(db.prepare('SELECT * FROM shadow_diffs WHERE shadow_id = ?').get(targetId)) };
      } else if (targetType === 'CTO_VERDICT') {
        const lane = getLane.get(targetId);
        if (!lane) return failure(404, 'LANE_NOT_FOUND');
        if (expectedRevision && lane.candidate_revision !== expectedRevision) {
          return failure(409, 'ERR_STALE_CANDIDATE_REVISION');
        }
        actionResult = { lane: laneView(lane), remoteDecision: decision };
      } else {
        actionResult = { planTargetId: targetId, remoteDecision: decision };
      }

      const approvalId = randomUUID();
      const responsePayload = {
        approvalId,
        idempotencyKey,
        targetType,
        targetId,
        ownerApprovalOlId,
        decision,
        sourceDevice,
        ...actionResult,
      };
      db.prepare(`
        INSERT INTO remote_approvals (
          approval_id, idempotency_key, payload_sha256, target_type, target_id,
          owner_approval_ol_id, decision, source_device, result_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        approvalId, idempotencyKey, payloadSha256, targetType, targetId,
        ownerApprovalOlId, decision, sourceDevice, JSON.stringify(responsePayload), timestamp()
      );
      audit('REMOTE_APPROVAL_RECORDED', session.username, targetId, {
        approvalId, targetType, decision, ownerApprovalOlId, sourceDevice,
      });
      return success({ ...responsePayload, deduplicated: false });
    });
  }

  function switchWorkspace(token, targetWorkspace) {
    return authenticatedWrite(token, (session) => {
      if (!['BUSINESS', 'PERSONAL'].includes(targetWorkspace)) return failure(400, 'INVALID_WORKSPACE_TYPE');
      const target = getWorkspace.get(targetWorkspace);
      if (!available(target)) return failure(409, 'SLOT_IN_COOLDOWN_429');
      activateSlot(target);
      reassignOpenLanes(target.slot_id);
      audit('WORKSPACE_SWITCHED', session.username, target.slot_id,
        { fromSlotId: session.activeSlotId, toSlotId: target.slot_id });
      return success({ activeWorkspace: target.workspace_type, activeSlotId: target.slot_id });
    });
  }

  function simulateQuota429Failover(token, { laneId = null } = {}) {
    return authenticatedWrite(token, (session) => {
      if (laneId !== null && !hasText(laneId)) return failure(400, 'INVALID_LANE_ID');
      const requestedLane = laneId === null ? null : getLane.get(laneId);
      if (laneId !== null && !requestedLane) return failure(404, 'LANE_NOT_FOUND');
      if (requestedLane?.dispatched_generation != null) return failure(409, 'ERR_PHYSICAL_LANE_REQUIRES_BRIDGE');
      const active = db.prepare("SELECT * FROM account_pool WHERE status = 'ACTIVE'").get();
      const fromSlotId = active?.slot_id ?? null;
      if (active) {
        db.prepare("UPDATE account_pool SET status = 'COOLDOWN_429', used_pct = 100 WHERE slot_id = ?")
          .run(fromSlotId);
      }
      const next = db.prepare("SELECT * FROM account_pool WHERE status <> 'COOLDOWN_429' ORDER BY rowid LIMIT 1").get();
      if (!next) {
        updateSessionWorkspace(null);
        reassignOpenLanes(null);
        audit('ALL_SLOTS_EXHAUSTED', session.username, laneId ?? fromSlotId,
          { fromSlotId, activeWorkspace: 'NONE', activeSlotId: null }, 'ALL_SLOTS_EXHAUSTED');
        return failure(429, 'ALL_SLOTS_EXHAUSTED', { activeWorkspace: 'NONE', activeSlotId: null });
      }
      activateSlot(next);
      const toSlotId = next.slot_id;
      const update = db.prepare(`
        UPDATE lanes SET active_slot_id = ?, author_lineage_json = ?, continuation_bundle_json = ?, updated_at = ?
        WHERE lane_id = ?
      `);
      const continuationBundles = [];
      for (const lane of openLanes.all()) {
        const authorLineage = addAuthor(parse(lane.author_lineage_json) ?? [], toSlotId);
        const bundle = {
          reason: '429_AUTO_FAILOVER', fromSlotId, toSlotId, preservedRevision: lane.candidate_revision, authorLineage,
        };
        update.run(toSlotId, JSON.stringify(authorLineage), JSON.stringify(bundle), timestamp(), lane.lane_id);
        continuationBundles.push({ laneId: lane.lane_id, continuationBundle: bundle });
      }
      const selected = laneId === null ? continuationBundles.at(-1) : continuationBundles.find((entry) => entry.laneId === laneId);
      const continuationBundle = selected?.continuationBundle ?? {
        reason: '429_AUTO_FAILOVER', fromSlotId, toSlotId,
        preservedRevision: requestedLane?.candidate_revision ?? null,
        authorLineage: addAuthor(requestedLane ? (parse(requestedLane.author_lineage_json) ?? []) : [fromSlotId].filter(Boolean), toSlotId),
      };
      audit('429_AUTO_FAILOVER', session.username, laneId ?? fromSlotId,
        { ...continuationBundle, laneIds: continuationBundles.map((entry) => entry.laneId) }, '429_AUTO_FAILOVER');
      return success({
        activeWorkspace: next.workspace_type, activeSlotId: toSlotId, continuationBundle, continuationBundles,
        ...(selected ? { lane: laneView(getLane.get(selected.laneId)) } : {}),
      });
    });
  }

  function resetWorkspaceCooldown(token, { workspaceType = 'ALL' } = {}) {
    return authenticatedWrite(token, (session) => {
      if (!['ALL', 'BUSINESS', 'PERSONAL'].includes(workspaceType)) return failure(400, 'INVALID_WORKSPACE_TYPE');
      const reset = db.prepare("UPDATE account_pool SET used_pct = ?, status = 'STANDBY', reset_at = ? WHERE slot_id = ?");
      for (const slot of DEFAULT_ACCOUNT_SLOTS) {
        const shouldRestoreBusiness = slot.workspaceType === 'BUSINESS' && !available(getSlot.get(slot.slotId));
        if (workspaceType === 'ALL' || slot.workspaceType === workspaceType || shouldRestoreBusiness) {
          reset.run(slot.usedPct, slot.resetAt, slot.slotId);
        }
      }
      const business = getWorkspace.get('BUSINESS');
      activateSlot(business);
      reassignOpenLanes(business.slot_id);
      audit('WORKSPACE_COOLDOWN_RESET', session.username, business.slot_id, { workspaceType });
      return success({ activeWorkspace: 'BUSINESS', activeSlotId: business.slot_id });
    });
  }

  function getUsageSnapshot({ simulateOfflinePlatform = null, skipLiveSpawn = false, codexProbe = null } = {}) {
    const antigravityOffline = simulateOfflinePlatform === 'antigravity';
    const codexOffline = simulateOfflinePlatform === 'codex';
    const agyProbe = (!antigravityOffline && !skipLiveSpawn) ? probeAgyModelsLive({ timeoutMs: 4500 }) : null;
    const effectiveAgyOffline = antigravityOffline || (!skipLiveSpawn && agyProbe?.liveVerified !== true);
    const liveCodexHasWindows = Boolean(
      !codexOffline
      && codexProbe?.liveVerified === true
      && codexProbe.mappedWorkspaceType
      && (Number.isFinite(codexProbe.primaryWindow?.usedPct) || Number.isFinite(codexProbe.secondaryWindow?.usedPct))
    );
    const liveCodexUsedPct = liveCodexHasWindows
      ? Math.round(100 - Math.min(
          Number.isFinite(codexProbe.primaryWindow?.usedPct) ? Math.max(0, 100 - codexProbe.primaryWindow.usedPct) : 100,
          Number.isFinite(codexProbe.secondaryWindow?.usedPct) ? Math.max(0, 100 - codexProbe.secondaryWindow.usedPct) : 100,
        ))
      : null;
    const workspaces = db.prepare(`
      SELECT p.*, (SELECT COUNT(*) FROM lanes l WHERE l.active_slot_id = p.slot_id AND l.status <> 'INTEGRATED') AS lane_count
      FROM account_pool p WHERE p.provider = 'codex' ORDER BY p.rowid
    `).all().map((row) => {
      const matchesLiveProbe = liveCodexHasWindows && row.workspace_type === codexProbe.mappedWorkspaceType && row.status !== 'COOLDOWN_429';
      return {
        slotId: row.slot_id, provider: row.provider, workspaceType: row.workspace_type,
        label: row.label, modelsDesc: row.models_desc,
        usedPct: codexOffline ? null : (matchesLiveProbe ? liveCodexUsedPct : row.used_pct),
        quotaSource: codexOffline ? 'SOURCE_OFFLINE' : (matchesLiveProbe ? 'LIVE_CODEX_APP_SERVER' : 'SQLITE_ACCOUNT_POOL'),
        status: row.status, resetAt: row.reset_at, activeLaneCount: row.lane_count,
      };
    });
    const agyView = {
      ...platformView('antigravity', effectiveAgyOffline),
      models: ANTIGRAVITY_MODELS.map((row) => ({ ...row, usedPct: null })),
    };
    if (!skipLiveSpawn) {
      agyView.liveModelsCount = agyProbe?.liveVerified ? agyProbe.availableModelsCount : null;
      agyView.liveGemini4Models = agyProbe?.liveVerified ? agyProbe.gemini4Models : [];
    }
    const codexView = {
      ...platformView('codex', codexOffline),
      sourceStatus: codexOffline ? 'SOURCE_OFFLINE' : (liveCodexHasWindows ? 'LIVE' : 'SQLITE_ACCOUNT_POOL'),
      deduplicatedByAccountSlot: true,
      workspaces,
    };
    if (!skipLiveSpawn && codexProbe) {
      codexView.liveProbe = { ...codexProbe, effectiveUsedPct: liveCodexUsedPct };
    }
    return {
      deduplicatedByAccountSlot: true,
      allocationPolicy: HARNESS_ALLOCATION_POLICY,
      antigravity: agyView,
      codex: codexView,
    };
  }

  function runWindowsReconcile(token) {
    const auth = requireAuth(token);
    if (!auth.ok) return auth;
    const script = path.join(scriptRoot, 'manage_virtual_branch.mjs');
    if (fs.existsSync(script)) {
      const result = runCli(script, ['reconcile', '--all'], repoRoot);
      const parsed = parseCliObject(result.stdout);
      if (result.status !== 0 || result.error || !parsed || parsed.ok === false) {
        audit('WINDOWS_RECONCILE', auth.session.username, null,
          { source: 'LOCAL_CLI', exitCode: result.status, processError: result.error?.code ?? null }, 'FAILED');
        return failure(502, 'ERR_WINDOWS_RECONCILE_FAILED', { source: 'LOCAL_CLI' });
      }
      audit('WINDOWS_RECONCILE', auth.session.username, null, { source: 'LOCAL_CLI' });
      return { ...parsed, ok: true, status: 200, source: 'LOCAL_CLI' };
    }
    return authenticatedWrite(token, (session) => {
      const verifiedResearchReports = findResearchReports(dataDir);
      const reconciledLanes = db.prepare('SELECT * FROM lanes ORDER BY rowid').all().map(laneView);
      const source = 'STANDALONE_SQLITE_RECONCILE';
      audit('WINDOWS_RECONCILE', session.username, null, {
        source, reportCount: verifiedResearchReports.length, laneCount: reconciledLanes.length,
      });
      return success({ source, verifiedResearchReports, reconciledLanes });
    });
  }

  function runWindowsGrantCheck(token, { mode = 'INVALID_SOL_RESEARCHER' } = {}) {
    const auth = requireAuth(token);
    if (!auth.ok) return auth;
    if (mode !== 'INVALID_SOL_RESEARCHER') return failure(400, 'INVALID_GRANT_CHECK_MODE');
    const script = path.join(scriptRoot, 'assignment_grant.mjs');
    const fixture = {
      taskId: 'TASK-HARNESS-GRANT-CHECK',
      phase: 'PHASE_1_DISCOVERY',
      ownerApprovalOlId: 'OL-2026-11-26-A10',
      slots: [{
        slotId: 'slot-check', role: 'RESEARCHER', provider: 'codex',
        model: 'gpt-6.2-sol', effort: 'high', maxTurns: 1,
      }],
    };
    let error;
    let source;
    if (fs.existsSync(script)) {
      source = 'LOCAL_CLI';
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-harness-grant-'));
      try {
        const specPath = path.join(tempDir, 'spec.json');
        fs.writeFileSync(specPath, JSON.stringify(fixture), 'utf8');
        const result = runCli(script, ['issue', specPath], tempDir);
        error = result.stderr?.match(/\bERR_INVARIANT_RESEARCHER\b/)?.[0];
        if (!error || result.error || result.status === 0) {
          audit('WINDOWS_GRANT_CHECK', auth.session.username, null,
            { source, exitCode: result.status, processError: result.error?.code ?? null }, 'FAILED');
          return failure(502, 'ERR_WINDOWS_GRANT_CHECK_FAILED', { source });
        }
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 3 });
      }
    } else {
      source = 'STANDALONE_SQLITE_GRANT_CHECK';
      error = validateGrantSlot(fixture.slots[0], { approvalTime: Date.now() }).error;
    }
    audit('REJECTED_PRE_SPAWN', auth.session.username, null,
      { operation: 'WINDOWS_GRANT_CHECK', mode, source, error }, 'REJECTED_PRE_SPAWN');
    return failure(403, error, { decision: 'DENIED', cliStderrCode: error, source });
  }

  const readAudit = () => db.prepare('SELECT * FROM audit_events ORDER BY rowid').all().map(auditView);

  function getAuditLog(token) {
    const auth = requireAuth(token);
    return auth.ok ? success({ auditEvents: readAudit() }) : auth;
  }

  function getFullHarnessState(token) {
    return withTransaction(() => {
      const auth = requireAuth(token);
      if (!auth.ok) return auth;
      return success({
        session: auth.session,
        activeWorkspace: auth.session.activeWorkspace,
        activeSlotId: auth.session.activeSlotId,
        allocationPolicy: HARNESS_ALLOCATION_POLICY,
        projects: db.prepare('SELECT * FROM projects ORDER BY rowid').all().map(projectView),
        activeProject: getActiveProjectContext(),
        tasks: db.prepare('SELECT * FROM tasks ORDER BY rowid').all().map(taskView),
        grants: db.prepare('SELECT * FROM assignment_grants WHERE ' + legacyGrants + ' ORDER BY rowid').all().map(grantView),
        lanes: db.prepare('SELECT * FROM lanes ORDER BY rowid').all().map(laneView),
        messages: db.prepare('SELECT * FROM messages ORDER BY rowid').all().map(messageView),
        verdicts: db.prepare('SELECT * FROM verdicts ORDER BY rowid').all().map(verdictView),
        shadowDiffs: db.prepare('SELECT * FROM shadow_diffs ORDER BY rowid DESC').all().map(shadowDiffView),
        usage: getUsageSnapshot({ skipLiveSpawn: true }),
        contextTiers: [...CONTEXT_TIERS],
        auditEvents: readAudit(),
      });
    });
  }

  let orchestration;
  try {
    if (policy) orchestration = createOrchestration({
      db, withTransaction, repoRoot, dataDir, m32, policy, getSession, getTask, audit, resolveWorkerInstructionBrief,
    });
  } catch (error) {
    closeDb();
    throw error;
  }
  let closing;
  function close() {
    if (!orchestration) return closeDb();
    orchestration.beginClose();
    closing ??= orchestration.close().finally(closeDb);
    return closing;
  }

  function orchestrationRequest(operation, token, input, response) {
    if (operation === 'doctor') return runStartupDoctor({ projectRoot: repoRoot, dataDir, executables: m32?.executables })
      .then((diagnostics) => success(diagnostics));
    if (!orchestration) return failure(503, 'ERR_M32_NOT_CONFIGURED');
    return orchestration.request(operation, token, input, response);
  }

  const agentNames = {
    codex: 'OpenAI Codex CLI (GPT-6.2)',
    antigravity: 'Google Antigravity (Gemini 4)',
    claude: 'Anthropic Claude Code',
  };
  const windowsView = (windows) => ({ '5h': windows?.['5h'] ?? null, '7d': windows?.['7d'] ?? null });
  const usedPct = (windows) => {
    const values = Object.values(windows).map((window) => window?.remainingPct)
      .filter((remaining) => Number.isFinite(remaining) && remaining >= 0 && remaining <= 100);
    return values.length ? 100 - Math.min(...values) : null;
  };
  let agyProbeCache;
  let agyProbeExpires = 0;
  let agyProbeInFlight;
  async function defaultAgyUsage(forceRefresh) {
    if (!forceRefresh && Date.now() < agyProbeExpires) return agyProbeCache;
    agyProbeInFlight ??= (async () => {
      const executable = resolveNativeTool('agy', m32?.executables?.agy);
      const authDir = m32?.defaultAgyAuthDir ?? path.join(os.homedir(), '.gemini', 'antigravity-cli');
      if (!executable) return null;
      return probeAgyUsageLive({
        authDir, executable, timeoutMs: 5000, policy: policy ?? { routingPolicy: { usageProbeMinCacheSeconds: 60 } },
        now: forceRefresh ? forceUsageProbeClock(Date.now) : Date.now,
      });
    })().catch(() => null).then((result) => {
      agyProbeCache = result;
      agyProbeExpires = Date.now() + 60000;
      return result;
    }).finally(() => { agyProbeInFlight = undefined; });
    return agyProbeInFlight;
  }

  async function discoverLocalCliAccounts(token, { forceRefresh = false } = {}) {
    const auth = requireOwner(token);
    if (!auth.ok) return auth;
    const probeOptions = { timeoutMs: 5000, forceRefresh };
    let codex;
    let antigravity;
    if (m32?.discoverAccountsProbe) {
      ({ codex, antigravity } = await m32.discoverAccountsProbe(probeOptions) ?? {});
    } else {
      [codex, antigravity] = await Promise.all([
        probeCodexAppServerLive(probeOptions).catch(() => null), defaultAgyUsage(forceRefresh),
      ]);
    }
    const profiles = await orchestration?.listRegisteredProfiles({ forceRefresh }) ?? [];
    const current = requireOwner(token);
    if (!current.ok) return current;

    const codexWindows = {};
    for (const window of [codex?.primaryWindow, codex?.secondaryWindow]) {
      const key = window?.windowDurationMins === 300 ? '5h' : window?.windowDurationMins === 10080 ? '7d' : null;
      if (!codex?.liveVerified || !key || !Number.isFinite(window.usedPct) || window.usedPct < 0 || window.usedPct > 100) continue;
      codexWindows[key] = { remainingPct: 100 - window.usedPct, resetAtUtc: window.resetsAtIso ?? null };
    }
    const claudeInstalled = Boolean(resolveNativeTool('claude', m32?.executables?.claude));
    const localAccount = (provider, fields) => ({
      accountKey: 'local-' + provider, provider, agentName: agentNames[provider], source: 'LOCAL_CLI_DEFAULT',
      supportsFastMode: provider === 'codex', ...fields,
    });
    const liveCodex = localAccount('codex', {
      workspaceName: codex?.workspaceName ?? null, workspaceType: codex?.mappedWorkspaceType ?? 'UNKNOWN',
      emailMasked: codex?.emailMasked ?? null, status: codex?.liveVerified ? 'LIVE' : 'UNKNOWN',
      windows: windowsView(codexWindows), defaultFastMode: 'auto_promo',
    });
    const codexSlots = db.prepare("SELECT * FROM account_pool WHERE provider = 'codex' ORDER BY rowid").all();
    const matchedSlot = codex?.liveVerified ? codexSlots.find((row) => row.workspace_type === liveCodex.workspaceType) : null;
    const discoveredAccounts = [
      ...codexSlots.map((row) => ({
        ...(row === matchedSlot ? liveCodex : localAccount('codex', { windows: windowsView(), defaultFastMode: 'auto_promo' })),
        accountKey: row.slot_id, slotId: row.slot_id, workspaceType: row.workspace_type,
        workspaceName: (row === matchedSlot && liveCodex.workspaceName) || row.label,
        status: row === matchedSlot ? liveCodex.status : row.status,
        source: row === matchedSlot ? liveCodex.source : 'ACCOUNT_POOL',
      })),
      ...(!matchedSlot && (codex?.liveVerified || !codexSlots.length) ? [liveCodex] : []),
      localAccount('antigravity', {
        workspaceName: 'Default Profile', workspaceType: 'PERSONAL',
        status: antigravity?.probeStatus ?? 'UNKNOWN',
        windows: windowsView(antigravity?.probeStatus === 'LIVE' ? antigravity.windows : null),
      }),
      localAccount('claude', {
        installed: claudeInstalled, status: claudeInstalled ? 'INSTALLED' : 'NOT_INSTALLED', windows: windowsView(),
      }),
    ].map((account) => ({ ...account, usedPct: usedPct(account.windows) }));
    const registeredProfiles = profiles.map(({ usageSnapshot, ...profile }) => {
      const windows = windowsView(usageSnapshot?.probeStatus === 'LIVE' ? usageSnapshot.windows : null);
      return {
        ...profile, usageSnapshot, windows, usedPct: usedPct(windows), accountKey: profile.profileId,
        agentName: policy.providers[profile.provider]?.displayName ?? profile.provider,
        supportsFastMode: profile.provider === 'codex', source: 'REGISTERED_PROFILE',
      };
    });
    const providers = new Set([...Object.keys(agentNames), ...registeredProfiles.map(({ provider }) => provider)]);
    const agents = Array.from(providers, (provider) => ({
      provider, agentName: agentNames[provider] ?? policy.providers[provider]?.displayName ?? provider,
      registeredProfiles: registeredProfiles.filter((account) => account.provider === provider),
      discoveredAccounts: discoveredAccounts.filter((account) => account.provider === provider),
    }));
    return success({ agents, registeredProfiles, discoveredAccounts });
  }

  return {
    login, prepareRemoteLogin, logout, requireAuth, requireOwner, createTask, deleteSessionTask,
    createVoiceTicketDraft, confirmVoiceTicketDraft, discardVoiceTicketDraft,
    approveGrant, evaluateCircuitBreaker, dispatchLane, sendMessage, mutateLaneDiff,
    recordVerdict, integrateLane, ingestTimeline, getTaskTimeline,
    createShadowDiff, getShadowDiffs, adjudicateShadowDiff,
    getRemoteControlStatus, controlRemoteDaemon, controlKeepAwake, getPendingRemoteApprovals, submitRemoteApproval,
    switchWorkspace, simulateQuota429Failover, resetWorkspaceCooldown,
    getUsageSnapshot, runWindowsReconcile, runWindowsGrantCheck, getFullHarnessState, getAuditLog,
    getActiveProjectScan: getActiveProjectContext,
    getMergedRulesAndSkills, openProject, close, orchestrationRequest, discoverLocalCliAccounts,
    beginClose: () => orchestration?.beginClose(), orchestrationSignals: orchestration?.signals,
  };
}

function createOrchestration({
  db, withTransaction, repoRoot, dataDir, m32, policy, getSession, getTask, audit, resolveWorkerInstructionBrief,
}) {
  const projectRoot = fs.realpathSync.native(repoRoot);
  const projectId = hashProjectRoot(projectRoot);
  const now = m32.now ?? Date.now;
  const iso = () => new Date(now()).toISOString();
  const folder = m32.brokerDir ?? path.join(path.resolve(dataDir), 'broker');
  const getProfile = db.prepare('SELECT * FROM account_profiles WHERE profile_id=? AND project_id=?');
  const allowlist = validateAllowlist(m32.workspaceAllowlist ?? []);
  const probePromises = new Map();
  const events = createEventStream();
  let broker;
  let janitor;
  let workers;
  let steering;
  let supervisor;
  let bridge;
  let closing = false;
  let selfIdentity;
  const ownerIdentity = () => {
    const identity = selfIdentity ?? broker.inspectProcess(process.pid);
    if (identity?.status === 'ALIVE') selfIdentity = identity;
    return identity;
  };
  const publish = ({ projectId: id, type, data }) => {
    try { events.publish({ projectId: id, type, data }); }
    catch (error) {
      if (error.code !== 'ERR_SSE_EVENT_TOO_LARGE') throw error;
      events.publish({ projectId: id, type: 'resync-required', data: { reason: 'EVENT_TOO_LARGE' } });
    }
  };

  const workspaceDirectory = (laneId) => path.join(path.resolve(dataDir), 'projects', projectId, 'workspaces', laneId, 'tree');
  function locateWorkspace(laneId, create = false) {
    const directory = workspaceDirectory(laneId);
    if (!fs.existsSync(directory) && create) {
      return createIsolatedLaneWorkspace({ dataDir: path.resolve(dataDir), projectRoot, laneId, allowlist: [...allowlist] }).laneDir;
    }
    const physical = requirePhysicalDirectory(directory);
    if (isPathWithin(pathKey(projectRoot), pathKey(physical))) throw fsError('ERR_WORKSPACE_INSIDE_PROJECT');
    const baseline = inspectTreePath(path.dirname(physical), 'baseline-manifest.json');
    if (baseline.kind !== 'file') throw fsError('ERR_WORKSPACE_SOURCE_CHANGED');
    const snapshot = JSON.parse(readRegularFile(baseline.target, baseline.stat));
    if (snapshot.laneId !== laneId || snapshot.projectHash !== projectId) throw fsError('ERR_WORKSPACE_SOURCE_CHANGED');
    return physical;
  }

  function tool(name) {
    const configured = m32.executables?.[name];
    return resolveNativeTool(name, configured);
  }

  function launchSpec(input) {
    const { profile, slot, laneId, task, fastMode } = input;
    const adapter = policy.providers[profile.provider];
    const executable = adapter.custom ? adapter.launchExecutable : tool(adapter.cli);
    if (!executable && !m32.resolveLaunchSpec) throw fsError('ERR_PROVIDER_ADAPTER_UNAVAILABLE');
    const cwd = locateWorkspace(laneId, true);
    const { model, effort } = slot;
    let args;
    if (profile.provider === 'codex') {
      args = ['exec', '--model', model, '-c', 'model_reasoning_effort=' + JSON.stringify(effort)];
      if (fastMode.enabled) args.push('-c', 'service_tier="fast"');
      args.push('-');
    } else if (profile.provider === 'antigravity') {
      args = ['--app-data-dir', profile.auth_dir, '--model', model, '--effort', effort, '--print'];
    } else if (profile.provider === 'claude') {
      args = ['--print', '--model', model, '--effort', effort];
    } else {
      args = [adapter.modelFlag, model, adapter.effortFlag, effort];
      if (adapter.profileFlag) args.push(adapter.profileFlag, profile.auth_dir);
    }
    const brief = resolveWorkerInstructionBrief(parse(task.project_context_json));
    const stdin = hasText(brief) ? `${brief}\n\nTask prompt\n${task.prompt}` : task.prompt;
    const spec = { executable, args, cwd, env: isolatedCliEnv(adapter.profileEnv, profile.auth_dir), stdin };
    return m32.resolveLaunchSpec ? m32.resolveLaunchSpec({ ...input, spec }) : spec;
  }

  function readCandidate(input) {
    const configured = m32.companyBindings?.[input.laneId];
    const files = configured?.files ?? m32.candidateAllowlist;
    if (!Array.isArray(files) || !files.length ||
      files.some((name) => !isSafeRelativePath(name) || !isProjectFileAllowed(name, allowlist))) {
      throw fsError('ERR_MERKLE_MANIFEST_INVALID');
    }
    const binding = configured && { ticket: configured.ticket, branch: configured.branch, companyRevision: configured.companyRevision };
    if (binding && (!isSafeId(binding.ticket) || !isSafeRelativePath(binding.branch) || !isSha256(binding.companyRevision))) {
      throw fsError('ERR_COMPANY_RECEIPT_MISMATCH');
    }
    return { binding, entries: readPhysicalManifest(locateWorkspace(input.laneId), files) };
  }

  function companyReceipt({ binding }) {
    const relative = 'agents/branches/.control/merge/' + sha256(binding.branch) + '.json';
    const found = inspectTreePath(projectRoot, relative);
    if (found.kind !== 'file' || found.path !== relative) return null;
    const record = JSON.parse(readRegularFile(found.target, found.stat));
    if (record.version !== 1 || record.branch !== binding.branch || record.ticket !== binding.ticket) return null;
    const receipt = record.receipt;
    if (!receipt) return null;
    const approvals = Array.isArray(receipt.approvals) ? receipt.approvals.filter((approval) => {
      if (approval?.role === 'qa') return record.qa === approval.actor;
      if (typeof approval?.role !== 'string' || !approval.role.startsWith('cto-')) return false;
      return record.ctos?.[approval.role.slice(4)] === approval.actor;
    }) : [];
    return { ...receipt, approvals, authorLineage: record.authorLineage ?? receipt.authorLineage };
  }

  function probeProfile(row, { forceRefresh = false } = {}) {
    const previous = probePromises.get(row.profile_id);
    if (previous) return previous;
    const promise = (async () => {
      const { provider, auth_dir: authDir, workspace_type: workspaceType } = row;
      const run = provider === 'codex' ? probeCodexUsageLive : provider === 'antigravity' ? probeAgyUsageLive : null;
      if (!run) return { usage: unknownUsage(provider, now(), 'UNSUPPORTED_PROVIDER') };
      const identity = ownerIdentity();
      if (identity.status !== 'ALIVE') throw fsError('ERR_PROCESS_IDENTITY_UNKNOWN');
      const owner = { projectId, ownerPid: process.pid, ownerProcessStartMs: identity.startTimeMs, claimId: randomUUID() };
      let lease;
      try { lease = broker.acquireLease({ ...owner, authDir }); }
      catch (error) {
        if (error.code !== 'ERR_PROFILE_LEASE_BUSY') throw error;
        return { usage: unknownUsage(provider, now(), 'PROFILE_LEASE_BUSY', null, workspaceType) };
      }
      const claim = { ...owner, physicalDirKey: lease.physicalDirKey, leaseVersion: lease.leaseVersion };
      let quarantined = false;
      let cleanupMarked = false;
      let quotaCursor;
      try {
        const checked = broker.describeAuthDir(authDir);
        if (lease.physicalDirKey !== row.physical_dir_key || checked.physicalDirKey !== row.physical_dir_key ||
          pathKey(authDir) !== pathKey(checked.canonicalDir)) throw fsError('ERR_AUTH_DIR_NOT_ALLOWED');
        broker.renewLease({ ...claim, claim: { claimId: owner.claimId, phase: 'PROBING' } });
        const adapterName = policy.providers[provider].cli;
        const result = await run({
          authDir, policy, executable: tool(adapterName), now: forceRefresh ? forceUsageProbeClock(now) : now, workspaceType,
          executableArgs: m32.probeExecutableArgs?.[adapterName],
          timeoutMs: m32.probeTimeoutMs,
          inspectProcess: broker.inspectProcess,
          inspectTree: m32.inspectProbeTree,
          onCleanupStart(members) {
            broker.renewLease({ ...claim, claim: { claimId: owner.claimId, phase: 'QUARANTINED', members } });
            cleanupMarked = true;
          },
          onUncertainCleanup(members) {
            quarantined = true;
            if (!cleanupMarked) broker.renewLease({ ...claim, claim: { claimId: owner.claimId, phase: 'QUARANTINED', members } });
          },
          onQuota429(cursor) { quotaCursor = cursor; },
        });
        const dto = JSON.stringify(result);
        db.prepare(`
          INSERT INTO usage_probe_snapshots (profile_id,probe_status,observed_at_utc,valid_until_utc,payload_json)
          VALUES (?,?,?,?,?)
        `).run(row.profile_id, result.probeStatus, result.observedAtUtc, result.validUntilUtc, dto);
        return { usage: result, quotaCursor };
      } finally {
        if (!quarantined) {
          try { broker.releaseLease({ ...claim, cleanupVerified: true }); } catch {}
        }
      }
    })();
    probePromises.set(row.profile_id, promise);
    promise.then(() => probePromises.delete(row.profile_id), () => probePromises.delete(row.profile_id));
    return promise;
  }

  try {
    broker = openProfileBroker({ brokerDir: folder, authRoots: m32.authRoots, now, inspectProcess: m32.inspectProcess });
    janitor = openStorageJanitor({ dbPath: path.join(path.resolve(dataDir), 'harness_state.db'),
      archiveDir: path.join(path.resolve(dataDir), 'timeline-archives'), now });
    workers = openWorkerSupervisor({ db, broker, policy, resolveLaunchSpec: launchSpec, ownerIdentity, now, publish });
    steering = createSteeringRouter({ db, workers, now, publish });
    supervisor = createHarnessSupervisor({ db, broker, probes: async (profile) => (await probeProfile(profile)).usage, workers, ownerIdentity, now,
      schedule: m32.schedule, quotaFloorPct: policy.routingPolicy.orchestratorQuotaFloorPct, publish });
    bridge = createIntegrationReceiptBridge({ db, receiptDir: path.join(path.resolve(dataDir), 'receipts'),
      readCompanyReceipt: m32.readCompanyReceipt ?? companyReceipt, readCandidateManifest: readCandidate });
  } catch (error) {
    events.close();
    supervisor?.close();
    void janitor?.close().catch(() => {});
    broker?.close();
    throw error;
  }

  function ownerSession(token, requestedId = projectId, deferOnBusy = false) {
    const existing = typeof token === 'string' ? getSession.get(token) : null;
    if (!existing || existing.role !== 'OWNER') throw fsError('ERR_OWNER_REQUIRED');
    if (!isSafeId(requestedId)) throw fsError('ERR_INVALID_PROJECT_ID');
    if (requestedId !== projectId || existing.orchestrator_project_id && existing.orchestrator_project_id !== projectId) {
      throw fsError('ERR_PROJECT_MISMATCH');
    }
    if (existing.session_id) return existing;
    const bind = () => withTransaction(() => {
      db.prepare('UPDATE sessions SET session_id=?, orchestrator_project_id=? WHERE token=? AND session_id IS NULL')
        .run(randomUUID(), projectId, token);
      const row = getSession.get(token);
      if (!row?.session_id) throw fsError('ERR_OWNER_REQUIRED');
      return row;
    });
    if (!deferOnBusy) return bind();
    const { timeout } = db.prepare('PRAGMA busy_timeout').get();
    db.exec('PRAGMA busy_timeout=0');
    try {
      return bind();
    } catch (error) {
      if ([5, 6].includes(error.errcode & 255)) return null;
      throw error;
    } finally {
      db.exec('PRAGMA busy_timeout=' + timeout);
    }
  }

  function requireProjectTask(taskId) {
    if (!isSafeId(taskId)) throw fsError('ERR_INVALID_TASK_ID');
    const task = getTask.get(taskId);
    if (!task) throw fsError('ERR_TASK_NOT_FOUND');
    let target;
    try { target = fs.realpathSync.native(parse(task.project_context_json).projectPath); }
    catch { throw fsError('ERR_PROJECT_MISMATCH'); }
    if (hashProjectRoot(target) !== projectId) throw fsError('ERR_PROJECT_MISMATCH');
    return task;
  }

  const profileView = (row) => ({ profileId: row.profile_id, projectId: row.project_id, provider: row.provider,
    workspaceType: row.workspace_type, fastMode: row.fast_mode, status: row.status, priority: row.priority,
    cooldownUntilUtc: row.cooldown_until_utc, createdAtUtc: row.created_at_utc });

  function physicalAuthDirectory(directory) {
    try {
      const stat = fs.lstatSync(directory);
      if (stat.isSymbolicLink() || !stat.isDirectory()) throw fsError('ERR_AUTH_DIR_NOT_ALLOWED');
      const physical = fs.realpathSync.native(directory);
      if (pathKey(physical) !== pathKey(directory)) throw fsError('ERR_AUTH_DIR_NOT_ALLOWED');
      return physical;
    } catch (cause) {
      throw fsError('ERR_AUTH_DIR_NOT_ALLOWED', {}, cause);
    }
  }

  async function listRegisteredProfiles({ forceRefresh }) {
    const rows = db.prepare(`
      SELECT p.*, u.payload_json FROM account_profiles p
      LEFT JOIN usage_probe_snapshots u ON u.snapshot_id = (
        SELECT snapshot_id FROM usage_probe_snapshots WHERE profile_id=p.profile_id ORDER BY snapshot_id DESC LIMIT 1
      )
      ORDER BY p.provider, p.priority DESC, p.profile_id
    `).all();
    const profiles = [];
    for (const row of rows) {
      let usageSnapshot;
      if (forceRefresh) {
        try { ({ usage: usageSnapshot } = await probeProfile(row, { forceRefresh })); }
        catch (error) {
          usageSnapshot = unknownUsage(row.provider, now(), error.code ?? 'PROBE_FAILED', null, row.workspace_type);
        }
      } else {
        usageSnapshot = parse(row.payload_json);
        if (usageSnapshot?.probeStatus === 'LIVE' && !(Date.parse(usageSnapshot.validUntilUtc) > now())) {
          usageSnapshot = unknownUsage(row.provider, now(), 'EXPIRED_SNAPSHOT', null, row.workspace_type);
        }
      }
      profiles.push({ ...profileView(row), usageSnapshot });
    }
    return profiles;
  }

  function registerProfile({ profileId, provider, authDir, autoCreateAuthDir,
    workspaceType, fastMode = policy.fastModePolicy.defaultProfileMode,
    priority = 0 }, session) {
    if (!isSafeId(profileId) || !isSafeId(provider) || !Object.hasOwn(policy.providers, provider) ||
      !['BUSINESS', 'PERSONAL', 'UNKNOWN'].includes(workspaceType) ||
      !policy.fastModePolicy.allowedProfileModes.includes(fastMode) || !Number.isSafeInteger(priority) ||
      autoCreateAuthDir !== undefined && typeof autoCreateAuthDir !== 'boolean') {
      throw fsError('ERR_INVALID_PROFILE_PAYLOAD');
    }
    const automatic = authDir === undefined || authDir === '';
    const explicitAuth = automatic ? null : broker.describeAuthDir(authDir);
    const result = withTransaction(() => {
      const createdDirectories = [];
      const ensureDirectory = (directory) => {
        try {
          fs.mkdirSync(directory, { mode: 0o700 });
          createdDirectories.push(directory);
        } catch (error) {
          if (error.code !== 'EEXIST') throw error;
        }
      };
      try {
        const existing = db.prepare('SELECT * FROM account_profiles WHERE profile_id=?').get(profileId);
        let auth = explicitAuth;
        if (automatic) {
          const physicalData = physicalAuthDirectory(path.resolve(dataDir));
          const profiles = path.join(physicalData, 'profiles');
          if (!fs.lstatSync(profiles, { throwIfNoEntry: false })) {
            broker.describeAuthDir(physicalData);
            physicalAuthDirectory(physicalData);
            ensureDirectory(profiles);
          }
          const physicalProfiles = physicalAuthDirectory(profiles);
          const directory = path.join(physicalProfiles, provider + '-' + profileId);
          if (existing && pathKey(existing.auth_dir) !== pathKey(directory)) throw fsError('ERR_IDEMPOTENCY_PAYLOAD_MISMATCH');
          if (!fs.lstatSync(directory, { throwIfNoEntry: false })) {
            broker.describeAuthDir(physicalProfiles);
            physicalAuthDirectory(physicalProfiles);
            ensureDirectory(directory);
          }
          const target = physicalAuthDirectory(directory);
          if (!isPathWithin(physicalData, target) || pathKey(physicalData) === pathKey(target)) {
            throw fsError('ERR_AUTH_DIR_NOT_ALLOWED');
          }
          auth = broker.describeAuthDir(target);
          if (pathKey(auth.canonicalDir) !== pathKey(target)) throw fsError('ERR_AUTH_DIR_NOT_ALLOWED');
        }
        if (existing) {
          if (existing.project_id !== projectId || existing.provider !== provider ||
            existing.physical_dir_key !== auth.physicalDirKey || existing.workspace_type !== workspaceType ||
            existing.fast_mode !== fastMode || existing.priority !== priority) throw fsError('ERR_IDEMPOTENCY_PAYLOAD_MISMATCH');
          return { profile: profileView(existing), deduplicated: true };
        }
        if (db.prepare('SELECT 1 FROM account_profiles WHERE project_id=? AND physical_dir_key=? AND workspace_type=?')
          .get(projectId, auth.physicalDirKey, workspaceType)) throw fsError('ERR_PROFILE_ALREADY_EXISTS');
        db.prepare(`
          INSERT INTO account_profiles (profile_id,project_id,provider,auth_dir,physical_dir_key,workspace_type,fast_mode,priority,created_at_utc)
          VALUES (?,?,?,?,?,?,?,?,?)
        `).run(profileId, projectId, provider, auth.canonicalDir, auth.physicalDirKey, workspaceType, fastMode, priority, iso());
        audit('ACCOUNT_PROFILE_REGISTERED', session.username, profileId, { projectId, provider, workspaceType, fastMode, priority });
        return { profile: profileView(getProfile.get(profileId, projectId)), deduplicated: false };
      } catch (error) {
        for (const directory of createdDirectories.reverse()) {
          try { fs.rmdirSync(physicalAuthDirectory(directory)); } catch {}
        }
        throw error;
      }
    });
    if (!result.deduplicated) publish({ projectId, type: 'profile-registered', data: result.profile });
    return success(result, result.deduplicated ? 200 : 201);
  }

  function dynamicGrant({ taskId, ownerApprovalOlId, presetId = policy.defaultPreset, slots, autoFallbackSunset = false }, session) {
    if (!/^OL-[A-Za-z0-9_-]+$/.test(ownerApprovalOlId ?? '') || !Array.isArray(slots) || slots.length === 0 ||
      typeof autoFallbackSunset !== 'boolean' ||
      slots.some((slot) => !isRecord(slot) || Object.keys(slot).some((k) => !['role', 'provider', 'model', 'effort', 'workerCount'].includes(k)))) {
      throw fsError('ERR_INVALID_GRANT_PAYLOAD');
    }
    const result = withTransaction(() => {
      const task = requireProjectTask(taskId);
      if (task.status === 'DRAFT') throw fsError('ERR_VOICE_TICKET_STILL_DRAFT');
      if (task.status === 'DISCARDED') throw fsError('ERR_VOICE_TICKET_DISCARDED');
      if (task.status === 'INTEGRATED') throw fsError('ERR_GRANT_NOT_APPROVED');
      const scope = m32.taskScopes?.[taskId] ?? (fs.existsSync(path.join(projectRoot, 'ProjectSettings/ProjectVersion.txt'))
        ? 'unity-csharp-only' : null);
      const approved = slots.map((slot) => ({
        ...validateSlotWithPolicy({ policy, presetId, slot, scope, nowUtcMs: now(), autoFallbackSunset }), presetId, scope,
        routingMode: 'live_usage_dynamic',
      }));
      const grant = { grantId: randomUUID(), taskId, ownerApprovalOlId, presetId, slots: approved, approvedAt: iso() };
      db.prepare('INSERT INTO assignment_grants VALUES (?,?,?,?,?)').run(
        grant.grantId, taskId, ownerApprovalOlId, JSON.stringify(approved), grant.approvedAt);
      db.prepare("UPDATE tasks SET status='GRANT_APPROVED' WHERE task_id=?").run(taskId);
      audit('DYNAMIC_GRANT_APPROVED', session.username, taskId, { grantId: grant.grantId, presetId, ownerApprovalOlId });
      return grant;
    });
    publish({ projectId, type: 'grant-approved', data: result });
    return success({ grant: result });
  }

  const providerView = Object.fromEntries(Object.entries(policy.providers).filter(([, provider]) => !provider.custom)
    .map(([id, provider]) => [id, { displayName: provider.displayName, efforts: provider.efforts, models: provider.models }]));
  async function request(operation, token, input, response) {
    if (closing) throw fsError('ERR_M32_NOT_CONFIGURED');
    const session = ownerSession(token, Object.hasOwn(input, 'projectId') ? input.projectId : projectId, operation === 'janitor');
    if (!session) return success({ archivedRows: 0, prunedRows: 0, deferred: true, archiveId: null });
    const sessionId = session.session_id;
    const args = { ...input, sessionId };
    switch (operation) {
      case 'modelPolicy':
        return success({ projectId, providers: providerView, defaultPreset: policy.defaultPreset, presets: policy.presets,
          fastModePolicy: policy.fastModePolicy,
          customProviderIds: Object.keys(policy.providers).filter((id) => policy.providers[id].custom) });
      case 'profiles':
        return success({ profiles: db.prepare('SELECT * FROM account_profiles WHERE project_id=? ORDER BY priority DESC, profile_id')
          .all(projectId).map(profileView) });
      case 'registerProfile':
        return registerProfile(input, session);
      case 'profileUsage': {
        if (!isSafeId(input.profileId)) throw fsError('ERR_INVALID_PROFILE_ID');
        const profile = getProfile.get(input.profileId, projectId);
        if (!profile || profile.status !== 'ACTIVE') throw fsError('ERR_PROFILE_NOT_FOUND');
        const { usage, quotaCursor } = await probeProfile(profile);
        const current = getSession.get(token);
        if (current?.session_id !== sessionId) throw fsError('ERR_OWNER_REQUIRED');
        const active = getProfile.get(current.active_profile_id, projectId);
        if (quotaCursor && session.active_profile_id === profile.profile_id &&
          current.orchestrator_generation === session.orchestrator_generation) {
          await supervisor.handleQuota429({ sessionId, orchestratorGeneration: session.orchestrator_generation,
            profileId: profile.profile_id, contextCursor: quotaCursor });
        } else if ((active?.physical_dir_key === profile.physical_dir_key && active.provider === profile.provider) ||
          current.supervisor_state === 'HIBERNATED_WAITING_RESET') {
          await supervisor.applyUsage({ sessionId, orchestratorGeneration: current.orchestrator_generation,
            profileId: input.profileId, snapshot: usage });
        }
        publish({ projectId, type: 'profile-usage', data: { profileId: input.profileId, ...usage } });
        return success({ profileId: input.profileId, ...usage });
      }
      case 'grant':
        return dynamicGrant(input, session);
      case 'orchestrationStatus': {
        const status = supervisor.status({ sessionId });
        const readySteering = status.supervisorState === 'ACTIVE'
          ? steering.takeReady({ sessionId, orchestratorGeneration: status.orchestratorGeneration, projectId }) : [];
        return success({ ...status, workers: workers.listWorkers({ projectId }),
          steering: steering.listSteering({ projectId }), readySteering });
      }
      case 'start':
        return success(await supervisor.start({ ...args, projectId }));
      case 'resume':
        return success(await supervisor.resume(args));
      case 'dispatch': {
        const result = await workers.dispatchWorker(args);
        return success(result, result.deduplicated ? 200 : 201);
      }
      case 'commit':
        if (!isSafeId(input.runId)) throw fsError('ERR_INVALID_WORKER_REQUEST');
        return success({ run: workers.commitWorkerResult(args) });
      case 'steer':
        return success(steering.routeSteering(args));
      case 'resolveSteering':
        return success(steering.resolveSteering(args));
      case 'stream':
        events.attach({ response, sessionId, projectId, lastEventId: input.lastEventId });
        return null;
      case 'janitor':
        return success(await janitor.runOnce());
      case 'candidate': {
        const result = bridge.stageCandidate(args);
        publish({ projectId, type: 'candidate-staged', data: { laneId: input.laneId, ...result } });
        return success(result);
      }
      case 'receipt': {
        const receipt = bridge.recordIntegration(args);
        publish({ projectId, type: 'integration-recorded', data: receipt });
        return success({ receipt });
      }
      default:
        throw fsError('ERR_INVALID_ORCHESTRATION_OPERATION');
    }
  }

  return {
    listRegisteredProfiles,
    request,
    archiveCatalog: (taskId) => janitor.archiveCatalog(taskId, db),
    readArchives: (taskId, catalogs) => janitor.readArchives({ taskId, catalogs }),
    revokeSession(row) {
      events.revokeSession(row.session_id);
      supervisor.revokeSession({ sessionId: row.session_id, projectId: row.orchestrator_project_id });
    },
    beginClose() {
      closing = true;
      events.close();
      supervisor.close();
    },
    async close() {
      await Promise.allSettled([workers.close(), supervisor.waitForIdle(), janitor.close(), ...probePromises.values()]);
      await Promise.allSettled([...probePromises.values()]);
      broker.close();
    },
    signals: Object.freeze({
      handleQuota429: supervisor.handleQuota429,
      consumeSteering: steering.consumeReady,
      verifyReceipt: bridge.verifyReceipt,
    }),
  };
}

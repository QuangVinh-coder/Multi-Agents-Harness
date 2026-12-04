/**
 * Cấp nghiệp vụ đăng nhập, chuyển dự án, ticket và xét duyệt lane cho controller HTTP.
 * Ghi trạng thái vào SQLite và chuyển các yêu cầu về worker, tài khoản và SSE sang runtime điều phối.
 */
import fileSystem from 'node:fs';
import os from 'node:os';
import filePath from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { DEFAULT_ACCOUNT_SLOTS, openHarnessDatabase, SCHEMA_VERSION, withImmediateTransaction } from './harness_database.mjs';
import { containsEmailLikePattern } from '../core/antigravity_windows_subsystem_ui_cache.mjs';
import { createOrchestration, forceUsageProbeClock, verifyPhysicalProjectRoot } from './orchestration/orchestration_runtime.mjs';
import { hashProjectRoot } from '../core/workspace_isolation.mjs';
import { evaluateDataBoundaryPolicy, evaluateQuotaPolicy } from '../core/provider_compliance_gate.mjs';
import { createFileSystemError, isSafeId, pathKey } from '../core/safe_file_system_operation.mjs';
import { loadModelPolicy, resolveNativeTool } from '../core/model_policy.mjs';
import { mapCodexPlanToWorkspaceType, probeAgyUsageLive } from '../core/usage_probes.mjs';
import { runStartupDoctor } from '../core/startup_doctor.mjs';
import { detectProjectStack } from '../core/stack_adapter.mjs';
import { detectProjectVersionControl } from '../core/version_control_adapter.mjs';
import { mergeRulesAndSkills } from '../core/rules_and_skills_catalog.mjs';
import {
  MAXIMUM_DISTINCT_REMEDIATION_STRATEGIES,
  createRemediationAttemptLedger,
} from '../core/remediation_attempt_ledger.mjs';

export { mapCodexPlanToWorkspaceType };

const ARGON_SUNSET = '2026-11-30T00:00:00+07:00';
const LIVE_PROBE_TIMEOUT_MS = 8_000;
const CODEX_LIVE_CACHE_TTL_MS = 20_000;
const AGY_MODELS_CACHE_TTL_MS = 300_000;
const TIMELINE_INGEST_MAX_ATTEMPTS = 5;
const OFFLINE_NOTE = 'Chưa có số liệu — xem /usage chính thức';
const LIVE_MODELS_NOTE = 'CLI agy.exe trả danh sách model thật; phần trăm quota gói xem tại /usage chính thức';
const COOLDOWN = 'COOLDOWN_429';
const DEFAULT_REMOTE_TOKEN_LIFETIME_MILLISECONDS = 12 * 60 * 60 * 1_000;
const MAXIMUM_REMOTE_TOKEN_LIFETIME_MILLISECONDS = 24 * 60 * 60 * 1_000;
const REMOTE_BEARER_PATTERN = /^remote\.[A-Za-z0-9_-]{43}$/u;
const REMOTE_SESSION_KEY_PREFIX = 'remote-session:';
const REMOTE_TOKEN_IDENTIFIER_PATTERN = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const PROTECTED_EFFORT_ROLES = new Set(['EXECUTOR', 'RESEARCHER', 'COMMENTER']);
const ALLOWED_GRANT_ROLES = new Set([
  'ORCHESTRATOR',
  'PLANNER',
  'RESEARCHER',
  'MAINTAINER',
  'BA',
  'ARCHITECT',
  'LEAD',
  'LEAD_UI',
  'LEAD_BACKEND',
  'QA_LEAD',
  'EXECUTOR',
  'COMMENTER',
  'TESTER',
  'REVIEWER',
  'CTO',
]);
const ALLOWED_POLICY_EFFORTS = new Set(['low', 'medium', 'high', 'xhigh']);
const CODEX_ALLOWED_EFFORTS_BY_MODEL = new Map([
  ['gpt-6.2-sol', new Set(['high', 'xhigh'])],
  ['gpt-6.2-astra', new Set(['medium', 'high'])],
]);
const CONTEXT_TIERS = [
  'Tier 1: Hiến pháp Công ty AGENTS.md',
  'Tier 2: Điều lệ Vai trò Role Charter (Phân bổ động theo năng lực & Live Usage)',
  'Tier 3: Túi Skill Dự án Domain Skill Pack',
];
export const HARNESS_ALLOCATION_POLICY = Object.freeze({
  mode: 'live_usage_dynamic',
  replacesFixedRatio: '70_30_removed_per_master_plan',
  codexScope: 'DYNAMIC_BY_CAPABILITY_AND_QUOTA',
  geminiScope: 'DYNAMIC_BY_CAPABILITY_AND_QUOTA',
  ruleOlId: 'OL-2026-12-01-A01',
});
const ANTIGRAVITY_MODELS = [
  { model: 'Gemini 4 Neon (High / XHigh)', status: 'AVAILABLE', usedPct: null },
  { model: 'Gemini 4 Argon (Medium / High)', status: 'AVAILABLE', sunsetWatchdog: ARGON_SUNSET, usedPct: null },
  { model: 'Gemini 4 Hydrogen (High)', status: 'AVAILABLE', usedPct: null },
  { model: 'Gemini 4 Carbon', status: 'AVAILABLE', usedPct: null },
];
const PLATFORM_ICONS = {
  antigravity: '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" data-testid="icon-antigravity" aria-hidden="true"><path d="M3 20 12 4l9 16h-4l-5-9-5 9z" fill="currentColor"/></svg>',
  codex: '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" data-testid="icon-codex" aria-hidden="true"><path d="m9 6-6 6 6 6m6-12 6 6-6 6m-2-13-2 14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
};

/** Tạo dấu thời gian ISO UTC để ghi vào bản ghi và audit. */
const timestamp = () => new Date().toISOString();
/** Tạo mã SHA-256 cho chuỗi hoặc dữ liệu cần đối chiếu. */
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
/** Tạo phản hồi thành công gồm trạng thái HTTP và dữ liệu trả về. */
const success = (payload = {}, status = 200) => ({ ok: true, status, ...payload });
/** Tạo phản hồi lỗi HTTP kèm mã lỗi và dữ liệu bổ sung. */
const failure = (status, error, payload = {}) => ({ ok: false, status, error, ...payload });
/** Kiểm tra chuỗi có nội dung sau khi bỏ khoảng trắng hai đầu. */
const hasText = (value) => typeof value === 'string' && value.trim().length > 0;
/** Nhận diện object dữ liệu, không tính null và mảng. */
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
/** Đọc JSON không rỗng, trả null với đầu vào rỗng và ném SyntaxError nếu JSON sai. */
const parse = (value) => (typeof value === 'string' && value.length > 0 ? JSON.parse(value) : null);
/** Tạo revision từ task, lane và nội dung diff để đối chiếu ứng viên. */
const revisionFor = (taskId, laneId, diffSummary) => sha256(`${taskId}:${laneId}:${diffSummary}`);
/** Kiểm tra slot có tồn tại và chưa ở trạng thái COOLDOWN_429. */
const available = (slot) => Boolean(slot) && slot.status !== COOLDOWN;

/** Kiểm tra candidate nằm trong parent sau khi chuẩn hóa hai đường dẫn. */
function isWithin(parent, candidate) {
  const relative = filePath.relative(filePath.resolve(parent), filePath.resolve(candidate));
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${filePath.sep}`) && !filePath.isAbsolute(relative));
}

/** Tính tỷ lệ phân bổ thực tế theo nhà cung cấp cho mục đích quan sát; không áp tỷ lệ cứng 70/30. */
export function evaluateAllocationRatio(slots = []) {
  const list = Array.isArray(slots) ? slots : [];
  if (list.length === 0) {
    return {
      ...HARNESS_ALLOCATION_POLICY,
      codexSlots: 0,
      geminiSlots: 0,
      codexActualPct: 0,
      geminiActualPct: 0,
    };
  }
  let codexSlots = 0;
  let geminiSlots = 0;
  for (const slot of list) {
    const model = String(slot?.model ?? '').trim();
    if (/^gpt-/i.test(model)) codexSlots += 1;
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
  };
}

/** Chuyển hàng phiên trong SQLite thành dữ liệu gọn để trả về controller. */
function sessionView(row) {
  return {
    username: row.username, role: row.role, activeWorkspace: row.active_workspace,
    activeSlotId: row.active_slot_id, createdAt: row.created_at,
  };
}

/** Chuyển hàng task thành dữ liệu API và đọc các trường JSON đã lưu. */
function taskView(row) {
  const recommended = parse(row.recommended_slots_json) ?? [];
  const projectContext = parse(row.project_context_json);
  const view = {
    taskId: row.task_id, clientRequestId: row.client_request_id, payloadSha256: row.payload_sha256,
    title: row.title, prompt: row.prompt, taskType: row.task_type, status: row.status,
    recommendedSlots: recommended,
    requiredCtoDomains: parse(row.required_cto_domains_json) ?? [],
    projectPath: projectContext?.projectPath ?? null,
    projectContext,
    allocationSummary: evaluateAllocationRatio(recommended),
    createdAt: row.created_at,
  };
  const draftMeta = parse(row.draft_metadata_json);
  if (draftMeta) view.draftMetadata = draftMeta;
  return view;
}

/** Chuyển hàng grant thành dữ liệu API, gồm slot và tỷ lệ phân bổ. */
function grantView(row) {
  const slots = parse(row.slots_json) ?? [];
  return {
    grantId: row.grant_id, taskId: row.task_id, ownerApprovalOlId: row.owner_approval_ol_id,
    slots, allocationSummary: evaluateAllocationRatio(slots), approvedAt: row.approved_at,
  };
}

/** Chuyển hàng lane thành dữ liệu API và đọc các trường JSON đã lưu. */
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
  const circuitBreaker = parse(row.circuit_breaker_json);
  if (circuitBreaker) view.circuitBreaker = circuitBreaker;
  return view;
}

/** Chuyển hàng message thành dữ liệu API và đọc payload JSON. */
function messageView(row) {
  return {
    msgId: row.msg_id, taskId: row.task_id, laneId: row.lane_id, replyTo: row.reply_to,
    msgType: row.msg_type, fromActor: row.from_actor, toActor: row.to_actor,
    candidateRevision: row.candidate_revision, body: row.body,
    dataPayload: parse(row.data_payload_json), createdAt: row.created_at,
  };
}

/** Chuyển hàng verdict thành dữ liệu phản hồi cho API. */
function verdictView(row) {
  return {
    verdictId: row.verdict_id, taskId: row.task_id, laneId: row.lane_id,
    role: row.role, domain: row.domain, actorId: row.actor_id,
    candidateRevision: row.candidate_revision, decision: row.decision,
    status: row.status, createdAt: row.created_at,
  };
}

/** Chuyển hàng audit thành dữ liệu API và đọc chi tiết JSON. */
function auditView(row) {
  return {
    eventId: row.event_id, action: row.action, actorId: row.actor_id, targetId: row.target_id,
    outcome: row.outcome, details: parse(row.details_json) ?? {}, createdAt: row.created_at,
  };
}

/** Chuyển hàng timeline thành một bước có các trường đã chuẩn hóa. */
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

/** Chuyển hàng shadow diff thành dữ liệu API và đếm mục đồng thuận, xung đột. */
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

/** Chọn các slot mặc định theo loại task, thêm LEAD_BACKEND cho task liên miền. */
function recommendedSlots(taskType) {
  // Đề xuất slot mặc định theo loại task; tỷ lệ phân bổ thực tế chạy động theo năng lực và Live Usage (đã gỡ 70/30).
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

/** Trả mã lỗi khi Codex chạy nhiều worker sai model hoặc effort, nếu không thì null. */
function fanoutError({ model, effort, workerCount, provider }) {
  const codex = /^gpt-/i.test(model) || /^codex$/i.test(provider ?? '');
  if (codex && workerCount > 1 && (model !== 'gpt-6.2-sol' || effort !== 'high')) {
    return 'ERR_FANOUT_REQUIRES_SOL_HIGH';
  }
  return null;
}

/** Kiểm tra model, provider, vai trò và quy tắc cấm thống nhất của slot Owner gửi duyệt.
 * @param slot Slot cần kiểm tra.
 * @param options Thời điểm duyệt, mã duyệt Carbon và lựa chọn dùng model dự phòng.
 * @returns Phản hồi lỗi hoặc slot đã chuẩn hóa sau khi kiểm tra.
 */
function validateGrantSlot(slot, { approvalTime, ownerCarbonApprovalOlId, autoFallbackSunset }) {
  if (!isRecord(slot) || !hasText(slot.role) || !hasText(slot.model)) {
    return failure(400, 'INVALID_GRANT_SLOT');
  }
  const normalizedRole = String(slot.role).trim().toUpperCase();
  if (!ALLOWED_GRANT_ROLES.has(normalizedRole)) {
    return failure(403, 'ERR_POLICY_ROLE_FORBIDDEN');
  }
  const effort = String(slot.effort ?? (/\(XHigh\)$/i.test(slot.model) ? 'xhigh' : 'high')).trim().toLowerCase();
  const workerCount = slot.workerCount ?? 1;
  const { model, provider } = slot;
  if (!hasText(effort) || !Number.isSafeInteger(workerCount) || workerCount < 1) {
    return failure(400, 'INVALID_GRANT_SLOT');
  }
  if (/flash/i.test(model)) {
    return failure(403, 'ERR_FORBIDDEN_MODEL');
  }
  const isCodexModel = /^gpt-/i.test(model);
  const isGeminiModel = /^gemini[\s-]/i.test(model);
  const isClaudeModel = /^claude[\s-]/i.test(model);
  const normalizedProvider = hasText(provider) ? String(provider).trim().toLowerCase() : null;
  if (!isCodexModel && !isGeminiModel && !isClaudeModel) {
    return failure(403, 'ERR_FORBIDDEN_MODEL');
  }
  if ((normalizedProvider === 'claude' || isClaudeModel) && effort === 'max') {
    return failure(403, 'ERR_FORBIDDEN_EFFORT');
  }
  if (!ALLOWED_POLICY_EFFORTS.has(effort)) {
    return failure(403, 'ERR_POLICY_EFFORT_FORBIDDEN');
  }
  if (normalizedProvider) {
    const isGeminiProvider = normalizedProvider === 'gemini' || normalizedProvider === 'antigravity';
    if (isGeminiProvider && isClaudeModel) {
      return failure(403, 'ERR_FORBIDDEN_MODEL');
    }
    if ((normalizedProvider === 'codex' && !isCodexModel) ||
      (isGeminiProvider && !isGeminiModel) ||
      (normalizedProvider === 'claude' && !isClaudeModel)) {
      return failure(403, 'ERR_PROVIDER_MODEL_MISMATCH');
    }
  }
  if (isCodexModel) {
    const normalizedCodexModel = String(model).trim().toLowerCase();
    const allowedCodexEfforts = CODEX_ALLOWED_EFFORTS_BY_MODEL.get(normalizedCodexModel);
    if (allowedCodexEfforts && !allowedCodexEfforts.has(effort)) {
      return failure(403, 'ERR_POLICY_EFFORT_FORBIDDEN');
    }
  }
  // Gemini 4 Carbon không còn bị khóa cứng OWNER-LOCKED theo OL-2026-11-30-X12; năng lực tài khoản được kiểm động ở Phase 2 (ACC-05).
  const fanout = fanoutError({ ...slot, effort, workerCount });
  if (fanout) return failure(403, fanout);
  if (/Argon/i.test(model) && approvalTime >= Date.parse(ARGON_SUNSET)) {
    if (autoFallbackSunset !== true) return failure(403, 'ERR_ARGON_SUNSET_EXPIRED');
    return success({
      slot: { ...slot, role: normalizedRole, model: 'Gemini 4 Neon (XHigh)', effort: 'xhigh', workerCount, sunsetFallbackApplied: true },
    });
  }
  return success({ slot: { ...slot, role: normalizedRole, effort, workerCount } });
}

/** Thêm slot vào authorLineage nếu chưa có, giữ nguyên mảng khi slot rỗng hoặc đã có. */
function addAuthor(authorLineage, slotId) {
  return slotId && !authorLineage.includes(slotId) ? [...authorLineage, slotId] : authorLineage;
}

/** Tạo thông tin biểu tượng và trạng thái nguồn cho nền tảng trong trang Usage. */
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

/** Chạy script Node trong thư mục chỉ định, không qua shell và chờ tối đa 10 giây.
 * @param script Đường dẫn script Node.
 * @param args Các đối số truyền cho script.
 * @param cwd Thư mục làm việc.
 * @param input Nội dung gửi qua stdin.
 * @returns Kết quả tiến trình từ spawnSync.
 */
function runCli(script, args, cwd, input) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd, input, encoding: 'utf8', shell: false, windowsHide: true, timeout: 10_000,
  });
}

/** Đọc object JSON trong stdout hoặc các dòng cuối của log CLI, trả null nếu không tìm thấy. */
function parseCliObject(stdout) {
  const output = stdout?.trim() ?? '';
  if (!output) return null;
  // Thử stdout đầy đủ rồi từng dòng từ cuối lên để tìm JSON sau log CLI; dừng khi gặp object hợp lệ hoặc hết ứng viên.
  for (const candidate of [output, ...output.split(/\r?\n/).reverse()]) {
    try {
      const value = JSON.parse(candidate);
      if (isRecord(value)) return value;
    } catch {
      // CLI có thể in nhật ký xen cùng JSON. Thử dòng trước đó khi chuỗi này không đọc được.
      continue;
    }
  }
  return null;
}

/** Tìm báo cáo trong thư mục research và trả đường dẫn, mã SHA-256 cùng dung lượng byte.
 * @param dataDir Thư mục dữ liệu cần quét.
 * @returns Danh sách báo cáo Markdown, JSON hoặc TXT tìm được.
 */
function findResearchReports(dataDir) {
  const reports = [];
  /** Duyệt thư mục con và thêm báo cáo research đã nhận diện vào mảng dùng chung.
   * @param directory Thư mục đang xét.
   */
  function visit(directory) {
    if (!fileSystem.existsSync(directory)) return;
    const entries = fileSystem.readdirSync(directory, { withFileTypes: true });
    entries.sort((a, b) => a.name < b.name ? -1 : Number(a.name > b.name));
    // Duyệt mục thư mục đã sắp xếp để gom báo cáo nghiên cứu; nhánh con được thăm tiếp và lượt này dừng khi hết mục.
    for (const entry of entries) {
      const absolutePath = filePath.join(directory, entry.name);
      if (entry.isDirectory()) {
        visit(absolutePath);
        continue;
      }
      if (!entry.isFile() || !/\.(?:md|json|txt)$/i.test(entry.name)) continue;
      const relativePath = filePath.relative(dataDir, absolutePath).split(filePath.sep).join('/');
      if (!/(?:^|\/)(?:research|research[-_ ]reports?)(?:\/|[-_ .])/i.test(relativePath)) continue;
      const contents = fileSystem.readFileSync(absolutePath);
      if (contents.length > 0) {
        reports.push({ path: relativePath, sha256: sha256(contents), byteLength: contents.length });
      }
    }
  }
  visit(dataDir);
  return reports;
}

const LIVE_PROBE_CACHE = { codex: null, codexExpires: 0, agy: null, agyExpires: 0 };

/** Đặt kết quả quota Codex giả và thời hạn dùng lại để kiểm thử không gọi CLI thật. */
export function setLiveCodexProbeCacheForTest(payload, ttlMs = CODEX_LIVE_CACHE_TTL_MS) {
  LIVE_PROBE_CACHE.codex = payload;
  LIVE_PROBE_CACHE.codexExpires = payload ? Date.now() + ttlMs : 0;
}

/** Đọc loại quản lý mã nguồn và stack của dự án, dùng giá trị UNKNOWN khi stack không khả dụng. */
function projectMetadata(projectPath) {
  let vcs;
  try {
    vcs = detectProjectVersionControl(projectPath);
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

/** Xác minh đường dẫn vật lý của dự án, trả null nếu đường dẫn không còn hợp lệ. */
function capturePhysicalProjectRoot(resolvedPath) {
  try {
    return verifyPhysicalProjectRoot(fileSystem.realpathSync.native(resolvedPath));
  } catch {
    return null;
  }
}

/** Quét nhanh AGENTS.md, CLAUDE.md và danh sách .agents/rules, .agents/skills của một thư mục dự án. */
export function scanProjectRulesAndSkillsSync(projectPath) {
  if (typeof projectPath !== 'string' || !projectPath.trim()) return null;
  const resolved = filePath.resolve(projectPath.trim());
  if (!fileSystem.existsSync(resolved) || !fileSystem.statSync(resolved).isDirectory()) return null;
  const hasAgentsMd = fileSystem.existsSync(filePath.join(resolved, 'AGENTS.md'));
  const hasClaudeMd = fileSystem.existsSync(filePath.join(resolved, 'CLAUDE.md'));
  const rulesDir = filePath.join(resolved, '.agents', 'rules');
  const skillsDir = filePath.join(resolved, '.agents', 'skills');
  const rules = fileSystem.existsSync(rulesDir) && fileSystem.statSync(rulesDir).isDirectory()
    ? fileSystem.readdirSync(rulesDir, { withFileTypes: true })
        .filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.md'))
        .map((e) => e.name)
        .sort()
    : [];
  const skills = fileSystem.existsSync(skillsDir) && fileSystem.statSync(skillsDir).isDirectory()
    ? fileSystem.readdirSync(skillsDir, { withFileTypes: true })
        .filter((e) => e.isDirectory() && fileSystem.existsSync(filePath.join(skillsDir, e.name, 'SKILL.md')))
        .map((e) => e.name)
        .sort()
    : [];
  return {
    projectPath: resolved,
    projectName: filePath.basename(resolved),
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

/** Chuyển cửa sổ quota Codex sang phần trăm đã dùng, còn lại và thời điểm đặt lại UTC. */
function normalizeCodexRateWindow(window) {
  if (!window || !Number.isFinite(window.usedPercent)) return null;
  return {
    usedPct: window.usedPercent,
    remainingPct: Math.max(0, 100 - window.usedPercent),
    windowDurationMins: window.windowDurationMins,
    resetsAtIso: window.resetsAt ? new Date(window.resetsAt * 1000).toISOString() : null,
  };
}

/**
 * Đọc tài khoản và quota từ CLI Codex App Server.
 * @param [options.timeoutMs] Giới hạn thời gian chờ.
 * @param [options.forceRefresh] Bỏ cache và hỏi CLI lại.
 * @returns liveVerified khi đã nhận phản hồi tài khoản và quota; từng cửa sổ quota vẫn có thể null. Nếu chưa đọc được, kết quả nêu reason.
 */
export async function probeCodexAppServerLive({ timeoutMs = LIVE_PROBE_TIMEOUT_MS, forceRefresh = false } = {}) {
  if (!forceRefresh && LIVE_PROBE_CACHE.codex && Date.now() < LIVE_PROBE_CACHE.codexExpires) {
    return structuredClone(LIVE_PROBE_CACHE.codex);
  }
  const appData = process.env.APPDATA || '';
  const vendorExe = filePath.join(
    appData,
    'npm/node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe'
  );
  let executable = 'codex';
  if (process.platform === 'win32') {
    executable = fileSystem.existsSync(vendorExe) ? vendorExe : 'codex.exe';
  }
  const { spawn } = await import('node:child_process');

  const result = await new Promise((resolve) => {
    let child;
    try {
      child = spawn(executable, ['app-server'], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, shell: false });
    } catch {
      return resolve({ liveVerified: false, source: 'CODEX_APP_SERVER_LIVE', reason: 'SPAWN_FAILED' });
    }
    let settled = false;
    let pendingLine = '';
    let accountResult = null;
    let limitsResult = null;

    /** Chốt kết quả probe đúng một lần, dừng CLI và gỡ bộ hẹn giờ trước khi trả payload.
     * @param payload Kết quả probe gửi lại cho bên gọi.
     */
    const finish = (payload) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { child.kill(); } catch {
        // CLI có thể đã thoát trước khi kết quả được trả cho caller.
      }
      resolve(payload);
    };

    const timer = setTimeout(() => {
      finish({ liveVerified: false, source: 'CODEX_APP_SERVER_LIVE', reason: 'TIMEOUT' });
    }, timeoutMs);

    child.on('error', () => finish({ liveVerified: false, source: 'CODEX_APP_SERVER_LIVE', reason: 'PROCESS_ERROR' }));
    child.on('close', () => finish({ liveVerified: false, source: 'CODEX_APP_SERVER_LIVE', reason: 'PROCESS_EXITED' }));
    child.stdin.on('error', () => finish({ liveVerified: false, source: 'CODEX_APP_SERVER_LIVE', reason: 'STDIN_WRITE_FAILED' }));
    child.stdout.on('data', (chunk) => {
      pendingLine += chunk.toString('utf8');
      const lines = pendingLine.split(/\r?\n/);
      pendingLine = lines.pop() ?? '';
      // Xử lý các dòng JSON-RPC hoàn chỉnh trong chunk để ghép kết quả tài khoản và quota; dừng sau dòng cuối của chunk.
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const message = JSON.parse(line);
          if (message.id === 1) {
            child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'initialized', params: {} }) + '\n');
            child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'account/read', params: {} }) + '\n');
            child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'account/rateLimits/read', params: {} }) + '\n');
          } else if (message.id === 2 && message.result) {
            accountResult = message.result;
          } else if (message.id === 3 && message.result) {
            limitsResult = message.result;
          }
          if (!accountResult || !limitsResult) continue;

          const account = accountResult.account || {};
          const accountEmail = typeof account.email === 'string' && account.email.includes('@')
            ? account.email.trim()
            : null;
          // Giữ cả email đầy đủ cho UI Owner (OL-2026-12-03-A03) lẫn bản che emailMasked cho tương thích ngược.
          const emailMasked = accountEmail
            ? accountEmail[0] + '***@' + accountEmail.split('@')[1]
            : null;
          const rateLimits = limitsResult.rateLimits || {};
          const rawPlan = account.planType ?? rateLimits.planType ?? null;
          const mappedWorkspaceType = mapCodexPlanToWorkspaceType(rawPlan);
          finish({
            liveVerified: true,
            source: 'CODEX_APP_SERVER_LIVE',
            workspaceName: account.workspaceName || account.planType || 'Codex Workspace',
            planType: account.planType || rateLimits.planType || 'unknown',
            mappedWorkspaceType,
            accountEmail,
            emailMasked,
            ordinaryUsageAllowed: limitsResult.ordinaryUsageAllowed !== false,
            primaryWindow: normalizeCodexRateWindow(rateLimits.primary),
            secondaryWindow: normalizeCodexRateWindow(rateLimits.secondary),
            probedAt: new Date().toISOString(),
          });
        } catch {
          // Dữ liệu CLI chưa dùng được. Chờ dòng tiếp theo hoặc hết thời gian chờ.
          continue;
        }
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
    LIVE_PROBE_CACHE.codexExpires = Date.now() + CODEX_LIVE_CACHE_TTL_MS;
  }
  return result;
}

/** Gọi CLI Antigravity (agy) lấy danh sách model hiện có trên máy (có cache ngắn). */
export function probeAgyModelsLive({ timeoutMs = LIVE_PROBE_TIMEOUT_MS, forceRefresh = false } = {}) {
  if (!forceRefresh && LIVE_PROBE_CACHE.agy && Date.now() < LIVE_PROBE_CACHE.agyExpires) {
    return structuredClone(LIVE_PROBE_CACHE.agy);
  }
  try {
    const result = spawnSync(process.platform === 'win32' ? 'agy.exe' : 'agy', ['models'], {
      encoding: 'utf8', windowsHide: true, timeout: timeoutMs, shell: false,
    });
    if (result.status === 0 && result.stdout) {
      const gemini4Models = [];
      // Tách stdout của agy thành dòng để giữ các slug Gemini 4 duy nhất; dừng sau dòng cuối của kết quả CLI.
      for (const line of result.stdout.split(/\r?\n/)) {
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
        LIVE_PROBE_CACHE.agyExpires = Date.now() + AGY_MODELS_CACHE_TTL_MS;
        return payload;
      }
    }
  } catch {
    // Khi CLI không chạy được, dùng cùng kết quả với trường hợp danh sách model không đọc được.
  }
  return { liveVerified: false, source: 'AGY_MODELS_LIVE', reason: 'CLI_UNAVAILABLE' };
}

/** Chuẩn hóa bản chép lời tiếng Việt từ mic/người dùng thành bản nháp Voice Ticket chờ Owner xác nhận. */
export function normalizeVietnameseVoiceToTicketDraft(transcriptText, taskType = 'UI_ONLY', locale = 'vi-VN') {
  const raw = String(transcriptText ?? '').trim();
  const normalizedLocale = hasText(locale) ? String(locale).trim() : 'vi-VN';
  const firstSentence = raw.split(/[.!?\r\n]+/).find((s) => s.trim())?.trim() ?? raw;
  const title = firstSentence.slice(0, 96);
  const scopeMatch = raw.match(/(?:Tools\/[A-Za-z0-9_./-]+|Assets\/[A-Za-z0-9_./-]+|Tools\s+AgentHarness)/i);
  const scope = scopeMatch ? scopeMatch[0].replace(/\s+/g, '/') : 'Tools/AgentHarness/**';
  const hasAssetsConstraint = /kh[oô]ng\s+(?:ch[aạ]m|đ[uụ]ng|[dđ]ung).*?Assets/i.test(raw);
  const constraints = hasAssetsConstraint
    ? 'Không chạm Assets/** của Unity; giữ chính sách phân bổ động live_usage_dynamic và không tự hạ effort vai trò được bảo vệ.'
    : 'Tuân thủ chính sách phân bổ động live_usage_dynamic, không lộ secret/token và giữ ngân sách always-on.';
  const hasE2e = /e2e|smoke|node\s+test|ki[eể]m\s+th[uử]|kiem\s+tra/i.test(raw);
  const verification = hasE2e
    ? 'Chạy node --test Tools/AgentHarness/test/test_harness_end_to_end.mjs và clean_room_smoke_test.mjs đạt 100% PASS.'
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

/** Đọc khóa Owner hiện có hoặc tạo khóa cục bộ rồi trả về mã SHA-256 của khóa. */
function resolveOrGenerateOwnerKeyHash(dataDir) {
  const secretFile = filePath.join(dataDir, 'owner_local_secret.key');
  if (fileSystem.existsSync(secretFile)) {
    const existing = fileSystem.readFileSync(secretFile, 'utf8').trim();
    if (existing.length > 0) return createHash('sha256').update(existing).digest();
  }
  const generated = randomBytes(24).toString('base64url');
  fileSystem.writeFileSync(secretFile, generated + '\n', { encoding: 'utf8', mode: 0o600 });
  return createHash('sha256').update(generated).digest();
}

/** Tạo tóm tắt rules và skills mà Worker cần đọc trước khi làm task.
 * @param context Kết quả quét dự án.
 * @param options Cờ kế thừa và danh sách rules, skills đã gộp.
 * @returns Chuỗi chỉ dẫn tách phần Harness dùng chung và phần riêng của dự án.
 */
function projectInstructionBrief(context, { inheritGlobalCore, rules, skills }) {
  /** Tạo phần rules và skills thuộc lớp dùng chung hoặc riêng của dự án. */
  const describeLayer = (name, isLocal) => {
    /** Lọc một danh sách rule hoặc skill theo lớp rồi tạo chuỗi tên kèm mô tả. */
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

/** Dọn nhãn WSL cũ trước khi SQLite chép dữ liệu sang bản sao lưu nâng cấp. */
function sanitizeLegacyAntigravityLabelsBeforeMigration(databasePath) {
  if (!fileSystem.existsSync(databasePath)) return;
  const database = new DatabaseSync(databasePath);
  try {
    database.exec('PRAGMA busy_timeout = 5000');
    const { user_version: schemaVersion } = database.prepare('PRAGMA user_version').get();
    if (schemaVersion <= 0 || schemaVersion >= SCHEMA_VERSION) return;
    const columns = new Set(database.prepare('PRAGMA table_info(account_profiles)').all().map((column) => column.name));
    if (!columns.has('profile_id') || !columns.has('display_label')) return;
    const providerFilter = columns.has('provider') ? "provider = 'antigravity' AND " : '';
    const directoryFilter = columns.has('auth_dir') ? " OR auth_dir LIKE '%antigravity-wsl-%'" : '';
    database.exec('PRAGMA secure_delete = ON');
    const changedCount = withImmediateTransaction(database, () => {
      const profiles = database.prepare(`SELECT profile_id, display_label FROM account_profiles
        WHERE ${providerFilter}(profile_id LIKE 'antigravity-wsl-%'${directoryFilter}) ORDER BY profile_id`).all();
      const updateLabel = database.prepare('UPDATE account_profiles SET display_label = ? WHERE profile_id = ?');
      let changed = 0;
      // Giữ nguyên ID và lịch sử. Thứ tự hồ sơ chỉ dùng để cấp số cho nhãn thay thế.
      for (const [index, profile] of profiles.entries()) {
        if (!containsEmailLikePattern(profile.display_label)) continue;
        changed += updateLabel.run('Antigravity (Ô #' + (index + 1) + ')', profile.profile_id).changes;
      }
      return changed;
    });
    if (!changedCount) return;
    const checkpoint = database.prepare('PRAGMA wal_checkpoint(TRUNCATE)');
    if (checkpoint.get().busy !== 0) throw createFileSystemError('ERR_HARNESS_DB_BUSY');
    database.exec('VACUUM');
    // VACUUM có thể ghi thêm vào WAL. Xóa các frame trước khi mở lại để nâng schema.
    if (checkpoint.get().busy !== 0) throw createFileSystemError('ERR_HARNESS_DB_BUSY');
  } finally {
    database.close();
  }
}

/**
 * Mở SQLite và chuẩn bị các thao tác nghiệp vụ cho controller HTTP.
 * @param [options.repoRoot] Gốc Harness dùng để tìm dự án và công cụ.
 * @param options.dataDir Nơi lưu SQLite, khóa Owner và dữ liệu runtime.
 * @param [options.m32] Chính sách model và cấu hình CLI cho runtime điều phối.
 * @returns Engine có close để dừng runtime và đóng SQLite.
 */
export function createHarnessEngine({
  repoRoot = process.cwd(),
  dataDir,
  expectedUsername = 'owner',
  expectedPassword,
  remoteTokenLifetimeMilliseconds = DEFAULT_REMOTE_TOKEN_LIFETIME_MILLISECONDS,
  m32,
  keepAwakeScriptPath = filePath.join(os.homedir(), 'Scripts', 'SmartKeepAwake_Worker.ps1'),
  keepAwakeStatePath = filePath.join(filePath.dirname(keepAwakeScriptPath), 'keepawake_state.json'),
  userGlobalSkillsDir = filePath.join(os.homedir(), '.agents', 'skills'),
  remoteControlRunner,
  keepAwakeRunner,
  hostName = os.hostname() || 'desktop-ki1h1jr-quantum-spark',
} = {}) {
  if (m32 !== undefined && !isRecord(m32)) throw createFileSystemError('ERR_MODEL_POLICY_INVALID');
  if (!Number.isSafeInteger(remoteTokenLifetimeMilliseconds) || remoteTokenLifetimeMilliseconds < 1 ||
    remoteTokenLifetimeMilliseconds > MAXIMUM_REMOTE_TOKEN_LIFETIME_MILLISECONDS) {
    throw createFileSystemError('ERROR_REMOTE_TOKEN_LIFETIME_INVALID');
  }
  const policy = m32 === undefined ? null : loadModelPolicy(m32);
  const canonicalRepoRoot = capturePhysicalProjectRoot(filePath.resolve(repoRoot));
  sanitizeLegacyAntigravityLabelsBeforeMigration(filePath.join(dataDir, 'harness_state.db'));
  const { db, withTransaction, close: closeDb } = openHarnessDatabase({ dataDir });
  const scriptRoot = filePath.resolve(repoRoot, '.agents', 'skills', 'agent-orchestrate', 'scripts');
  let ownerKeyHash;
  /** Nạp mã băm khóa Owner khi lần đầu cần xác thực đăng nhập từ xa. */
  function prepareRemoteLogin() {
    ownerKeyHash ??= resolveOrGenerateOwnerKeyHash(dataDir);
  }
  const localPasscode = (typeof expectedPassword === 'string' && expectedPassword) || process.env.HARNESS_OWNER_PASSCODE;
  if (!localPasscode) prepareRemoteLogin();
  const expectedPasswordHash = localPasscode ? createHash('sha256').update(localPasscode).digest() : ownerKeyHash;

  const getTask = db.prepare('SELECT * FROM tasks WHERE task_id = ?');
  const getLane = db.prepare('SELECT * FROM lanes WHERE lane_id = ?');
  const readSessionByStorageKey = db.prepare('SELECT * FROM sessions WHERE token = ?');
  const readRemoteTokenByDigest = db.prepare('SELECT * FROM remote_access_tokens WHERE token_sha256 = ?');
  const readRemoteTokenByIdentifier = db.prepare('SELECT * FROM remote_access_tokens WHERE token_id = ?');
  const updateRemoteTokenLastUse = db.prepare('UPDATE remote_access_tokens SET last_used_at_utc = ? WHERE token_id = ?');
  const getSlot = db.prepare('SELECT * FROM account_pool WHERE slot_id = ?');
  const getWorkspace = db.prepare('SELECT * FROM account_pool WHERE workspace_type = ?');
  const openLanes = db.prepare("SELECT * FROM lanes WHERE status <> 'INTEGRATED' AND dispatched_generation IS NULL ORDER BY rowid");
  const legacyGrants = "NOT EXISTS (SELECT 1 FROM json_each(slots_json) WHERE json_extract(value, '$.routingMode') = 'live_usage_dynamic')";
  const insertAudit = db.prepare(`
    INSERT INTO audit_events (event_id, action, actor_id, target_id, outcome, details_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  /** Ghi hành động và kết quả vào audit_events để truy lại thay đổi nghiệp vụ. */
  function audit(action, actorId, targetId, details = {}, outcome = 'OK') {
    insertAudit.run(randomUUID(), action, actorId, targetId, outcome, JSON.stringify(details), timestamp());
  }

  /** Ghi nhận yêu cầu spawn bị từ chối trước khi trả phản hồi lỗi cho caller.
   * @param session Phiên đã xác thực để ghi tên người gửi vào audit.
   * @param operation Tên thao tác bị từ chối.
   * @param taskId Task liên quan, nếu có.
   * @param error Mã lỗi trả về caller.
   * @param status Mã HTTP lỗi, mặc định là 403.
   * @param details Chi tiết bổ sung cho audit.
   * @returns Phản hồi lỗi theo status và error.
   */
  function rejectSpawn(session, operation, taskId, error, status = 403, details = {}) {
    audit('REJECTED_PRE_SPAWN', session.username, taskId, { operation, error, ...details }, 'REJECTED_PRE_SPAWN');
    return failure(status, error);
  }

  /** Dùng cùng quy tắc hết hạn cho Bearer và quyền nội bộ của phiên đã xác thực. */
  function remoteTokenIsActive(record, nowMilliseconds = Date.now()) {
    return record?.revoked_at_utc === null && nowMilliseconds < Date.parse(record.expires_at_utc);
  }

  /** Tra Bearer Remote qua digest và dùng khóa lưu trữ riêng để lấy phiên Owner. */
  function readAuthenticatedSession(token, remoteOnly = false) {
    if (!hasText(token) || token.startsWith(REMOTE_SESSION_KEY_PREFIX)) return null;
    if (!REMOTE_BEARER_PATTERN.test(token)) {
      const row = remoteOnly ? null : readSessionByStorageKey.get(token);
      return row ? { row, remoteToken: null } : null;
    }
    const digest = createHash('sha256').update(token).digest();
    const remoteToken = readRemoteTokenByDigest.get(digest.toString('hex'));
    const nowMilliseconds = Date.now();
    if (!remoteTokenIsActive(remoteToken, nowMilliseconds) ||
      !timingSafeEqual(digest, Buffer.from(remoteToken.token_sha256, 'hex'))) return null;
    const row = readSessionByStorageKey.get(REMOTE_SESSION_KEY_PREFIX + remoteToken.token_id);
    if (!row) return null;
    // Gộp các lần kiểm quyền liền nhau để SSE và API không ghi WAL cho cùng một lượt truy cập.
    if (!remoteToken.last_used_at_utc || nowMilliseconds - Date.parse(remoteToken.last_used_at_utc) >= 30_000) {
      updateRemoteTokenLastUse.run(new Date(nowMilliseconds).toISOString(), remoteToken.token_id);
    }
    return { row, remoteToken };
  }

  /** Cho runtime tra lại khóa lưu trữ nội bộ, kể cả khi phục hồi checkpoint qua session_id. */
  function readAuthorizedStoredSession(storageKey) {
    if (typeof storageKey !== 'string') return undefined;
    if (storageKey.startsWith(REMOTE_SESSION_KEY_PREFIX) &&
      !remoteTokenIsActive(readRemoteTokenByIdentifier.get(storageKey.slice(REMOTE_SESSION_KEY_PREFIX.length)))) {
      return undefined;
    }
    return readSessionByStorageKey.get(storageKey);
  }

  /** Trả phiên công khai nếu Bearer hợp lệ, kèm hạn nếu được cấp từ Remote. */
  function requireAuth(token, { remoteOnly = false } = {}) {
    const authenticated = readAuthenticatedSession(token, remoteOnly);
    if (!authenticated) return failure(401, 'UNAUTHORIZED');
    return success({
      session: sessionView(authenticated.row),
      ...(authenticated.remoteToken ? { authorizationExpiresAtUtc: authenticated.remoteToken.expires_at_utc } : {}),
    });
  }

  /** Dùng requireAuth rồi trả lỗi 403 nếu phiên không thuộc Owner. */
  function requireOwner(token, options) {
    const auth = requireAuth(token, options);
    return auth.ok && auth.session.role !== 'OWNER' ? failure(403, 'ERR_OWNER_REQUIRED') : auth;
  }

  /** Xác thực token bên trong giao dịch rồi mới gọi fn với phiên hợp lệ.
   * @param token Token phiên đăng nhập.
   * @param fn Thao tác cần chạy với phiên đã xác thực.
   * @returns Kết quả của fn hoặc lỗi xác thực.
   */
  function authenticatedWrite(token, fn) {
    return withTransaction(() => {
      const auth = requireAuth(token);
      return auth.ok ? fn(auth.session) : auth;
    });
  }

  /** Đồng bộ WAL ngay khi cấp hay thu hồi token để trạng thái quyền sống qua dừng đột ngột. */
  function writeRemoteTokenTransaction(operation) {
    const previousSynchronousMode = db.prepare('PRAGMA synchronous').get().synchronous;
    db.exec('PRAGMA synchronous = FULL');
    try {
      return withTransaction(operation);
    } finally {
      db.exec('PRAGMA synchronous = ' + previousSynchronousMode);
    }
  }

  /** Ghi workspace và slot đang hoạt động vào đúng phiên hiện tại trong SQLite (khóa theo WHERE token = ?). */
  function updateSessionWorkspace(slot, sessionToken = null) {
    const authenticated = readAuthenticatedSession(sessionToken);
    if (!authenticated) return;
    db.prepare('UPDATE sessions SET active_workspace = ?, active_slot_id = ? WHERE token = ?')
      .run(slot?.workspace_type ?? 'NONE', slot?.slot_id ?? null, authenticated.row.token);
  }

  /** Đặt slot thành ACTIVE, hạ slot đang hoạt động về STANDBY rồi chỉ cập nhật đúng phiên yêu cầu.
   * @param slot Slot cần kích hoạt.
   * @param [sessionToken=null] Token phiên cần cập nhật active_workspace; bỏ qua nếu phiên đang khởi tạo riêng.
   */
  function activateSlot(slot, sessionToken = null) {
    const current = db.prepare("SELECT slot_id FROM account_pool WHERE status = 'ACTIVE'").get();
    if (current?.slot_id !== slot.slot_id) {
      db.prepare("UPDATE account_pool SET status = 'STANDBY' WHERE status = 'ACTIVE'").run();
      db.prepare("UPDATE account_pool SET status = 'ACTIVE' WHERE slot_id = ?").run(slot.slot_id);
    }
    updateSessionWorkspace(slot, sessionToken);
  }

  /** Chuyển các lane còn mở sang slot mới và thêm slot đó vào authorLineage khi cần. */
  function reassignOpenLanes(slotId) {
    const update = db.prepare('UPDATE lanes SET active_slot_id = ?, author_lineage_json = ?, updated_at = ? WHERE lane_id = ?');
    // Chuyển các lane còn mở sang slot mới và ghi thêm tác giả vào lineage; dừng khi đã xét hết lane.
    for (const lane of openLanes.all()) {
      if (lane.active_slot_id === slotId) continue;
      const lineage = addAuthor(parse(lane.author_lineage_json) ?? [], slotId);
      update.run(slotId, JSON.stringify(lineage), timestamp(), lane.lane_id);
    }
  }

  /** Chuyển hàng dự án thành dữ liệu API, đọc danh sách rules và skills đã lưu. */
  function projectView(row) {
    if (!row) return null;
    const rules = parse(row.rules_json) ?? [];
    const skills = parse(row.skills_json) ?? [];
    const physicalRoot = verifyPhysicalProjectRoot(row.project_path);
    return {
      projectPath: row.project_path,
      ...(physicalRoot ? { ['projectId']: hashProjectRoot(physicalRoot) } : {}),
      projectName: row.project_name,
      hasAgentsMd: Boolean(row.has_agents_md),
      hasClaudeMd: Boolean(row.has_claude_md),
      rulesCount: rules.length,
      skillsCount: skills.length,
      rules,
      skills,
      isActive: Boolean(row.is_active),
      dataClassification: row.data_classification,
      autoLoadedAt: row.auto_loaded_at,
      ...projectMetadata(row.project_path),
    };
  }

  /** Trả dự án đang hoạt động, nếu chưa có thì dùng hàng dự án đầu tiên trong SQLite. */
  function getActiveProjectScan() {
    const activeRow = db.prepare('SELECT * FROM projects WHERE is_active = 1 LIMIT 1').get()
      || db.prepare('SELECT * FROM projects ORDER BY rowid LIMIT 1').get();
    return projectView(activeRow);
  }

  /** Chỉ dùng thư mục vật lý đã lưu. Khi đường dẫn không còn hợp lệ, kiểm lại gốc vật lý lúc khởi động. */
  function getActiveProjectRoot() {
    const active = db.prepare('SELECT project_path FROM projects WHERE is_active = 1 LIMIT 1').get();
    const projectRoot = verifyPhysicalProjectRoot(active?.project_path) ?? verifyPhysicalProjectRoot(canonicalRepoRoot);
    if (!projectRoot) throw createFileSystemError('ERR_DOCTOR_PROJECT_UNAVAILABLE');
    return projectRoot;
  }

  /** Làm giàu kết quả quét dự án đang hoạt động bằng rules và skills đã gộp. */
  function getActiveProjectContext() {
    const scan = getActiveProjectScan();
    return scan && enrichLaneProjectContext(scan);
  }

  const projectInheritance = new Map();
  /** Tạo khóa so sánh đường dẫn thật, hoặc dùng đường dẫn ban đầu nếu chưa đọc được. */
  function projectContextKey(projectPath) {
    try { return pathKey(fileSystem.realpathSync.native(projectPath)); }
    catch { return pathKey(projectPath); }
  }
  // Nạp lựa chọn kế thừa gần nhất từ audit để khôi phục cấu hình từng dự án; dừng sau audit cuối cùng của hành động này.
  for (const row of db.prepare("SELECT target_id, details_json FROM audit_events WHERE action = 'PROJECT_INHERITANCE_UPDATED' ORDER BY rowid").all()) {
    const preference = parse(row.details_json)?.inheritGlobalCore;
    if (hasText(row.target_id) && typeof preference === 'boolean') projectInheritance.set(projectContextKey(row.target_id), preference);
  }

  /** Gộp rules và skills của dự án với phần Harness dùng chung theo lựa chọn đã lưu. */
  function projectRulesAndSkills(scan) {
    return mergeRulesAndSkills({
      projectRules: scan.rules,
      projectSkills: scan.skills,
      inheritGlobalCore: projectInheritance.get(projectContextKey(scan.projectPath)) ?? true,
      userGlobalSkillsDir,
      projectStacks: scan.stacks ?? (scan.stack ? [scan.stack] : []),
      projectVersionControl: scan.vcs ?? null,
    });
  }

  /** Cập nhật context của task và lane cùng trỏ tới dự án có projectPath tương ứng. */
  function updateProjectContexts(context) {
    const key = projectContextKey(context.projectPath);
    // Cập nhật lần lượt bảng tasks rồi lanes để cùng dùng projectPath đã chuẩn hóa; vòng ngoài dừng sau hai bảng.
    for (const [table, id] of [['tasks', 'task_id'], ['lanes', 'lane_id']]) {
      const rows = db.prepare(`SELECT ${id}, project_context_json FROM ${table} WHERE json_valid(project_context_json)`).all();
      const update = db.prepare(`UPDATE ${table} SET project_context_json = ? WHERE ${id} = ?`);
      // Chỉ sửa bản ghi có projectPath trỏ cùng dự án; dừng khi đã xét hết các context hợp lệ của bảng.
      for (const row of rows) {
        const previous = parse(row.project_context_json);
        if (hasText(previous?.projectPath) && projectContextKey(previous.projectPath) === key) {
          update.run(JSON.stringify({ ...previous, ...context, projectPath: previous.projectPath }), row[id]);
        }
      }
    }
  }

  /** Owner xem rules và skills đã gộp, có thể đổi lựa chọn kế thừa và cập nhật context liên quan.
   * @param token Token phiên Owner.
   * @param options Đường dẫn dự án tùy chọn và cờ inheritGlobalCore cần lưu.
   * @returns Dữ liệu dự án cùng rules, skills đã gộp hoặc mã lỗi đầu vào.
   * @throws Ném tiếp lỗi ghi SQLite sau khi khôi phục lựa chọn kế thừa trong bộ nhớ.
   */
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

  /** Đọc context dự án gốc từ SQLite, hoặc quét gốc repo nếu chưa có hàng lưu. */
  function getRepoRootProjectScan() {
    const initialRow = db.prepare('SELECT * FROM projects ORDER BY rowid ASC LIMIT 1').get();
    if (initialRow) return projectView(initialRow);
    const resolvedRoot = filePath.resolve(repoRoot);
    return scanProjectRulesAndSkillsSync(resolvedRoot) || {
      projectPath: resolvedRoot,
      projectName: filePath.basename(resolvedRoot),
      hasAgentsMd: false,
      hasClaudeMd: false,
      rulesCount: 0,
      skillsCount: 0,
      rules: [],
      skills: [],
      autoLoadedAt: timestamp(),
    };
  }

  /** Tìm context theo đường dẫn trong SQLite, rồi quét thư mục và cuối cùng dùng fallback. */
  function resolveProjectContextByPath(targetPath, fallbackScan) {
    if (!hasText(targetPath)) return fallbackScan;
    const resolved = filePath.resolve(targetPath.trim());
    const row = db.prepare('SELECT * FROM projects WHERE LOWER(project_path) = LOWER(?) LIMIT 1').get(resolved);
    if (row) return projectView(row);
    return scanProjectRulesAndSkillsSync(resolved) || fallbackScan;
  }

  /** Khởi tạo dự án gốc và khôi phục context của task, lane cũ trong một giao dịch.
   * @returns Không trả dữ liệu, các thay đổi được ghi trực tiếp vào SQLite.
   */
  function seedInitialProject() {
    withTransaction(() => {
      const count = db.prepare('SELECT COUNT(*) AS count FROM projects').get().count;
      if (count === 0) {
        const initialScan = canonicalRepoRoot && scanProjectRulesAndSkillsSync(canonicalRepoRoot);
        const scan = initialScan || {
          projectPath: filePath.resolve(repoRoot), projectName: filePath.basename(filePath.resolve(repoRoot)),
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
      const initialPathLower = hasText(initialScan?.projectPath) ? filePath.resolve(initialScan.projectPath).toLowerCase() : null;
      const allTasksForSync = db.prepare('SELECT * FROM tasks').all();
      if (allTasksForSync.length > 0) {
        const updateTaskCtx = db.prepare('UPDATE tasks SET project_context_json = ? WHERE task_id = ?');
        const allProjects = db.prepare('SELECT * FROM projects ORDER BY rowid ASC').all().map(projectView).filter(Boolean);
        // Khôi phục context đáng tin cậy cho từng task cũ từ audit, payload hoặc lane con; dừng sau task cuối.
        for (const taskRow of allTasksForSync) {
          const currentCtx = taskRow.project_context_json ? parse(taskRow.project_context_json) : null;
          const currentPathLower = hasText(currentCtx?.projectPath) ? filePath.resolve(currentCtx.projectPath).toLowerCase() : null;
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
            // Tìm project khớp payload hash của task cũ; dừng khi có project phù hợp hoặc đã xét hết project.
            for (const proj of allProjects) {
              // Thử đường dẫn gốc, chữ thường và chữ hoa đã tham gia tạo hash; dừng ở biến thể khớp đầu tiên.
              for (const candidatePath of [proj.projectPath, proj.projectPath.toLowerCase(), proj.projectPath.toUpperCase()]) {
                if (draftMeta) {
                  // Thử locale của bản nháp với đường dẫn này để dựng lại hash; dừng khi khớp hoặc hết locale.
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
            // Nếu task chưa có đường dẫn dự án, lấy đường dẫn từ lane con đầu tiên có thông tin này.
            // Nếu task đang trỏ về thư mục gốc, tìm lane con đầu tiên trỏ sang thư mục khác.
            for (const childLane of childLanes) {
              const childLaneCtx = parse(childLane.project_context_json);
              if (hasText(childLaneCtx?.projectPath)) {
                const childPathLower = filePath.resolve(childLaneCtx.projectPath).toLowerCase();
                if (!currentPathLower || childPathLower !== initialPathLower) {
                  authoritativeCtx = resolveProjectContextByPath(childLaneCtx.projectPath, childLaneCtx);
                  break;
                }
              }
            }
          }
          const targetCtx = authoritativeCtx ?? (currentPathLower ? currentCtx : initialScan);
          const targetPathLower = hasText(targetCtx?.projectPath) ? filePath.resolve(targetCtx.projectPath).toLowerCase() : null;
          if (targetCtx && (!currentPathLower || currentPathLower !== targetPathLower)) {
            updateTaskCtx.run(JSON.stringify(targetCtx), taskRow.task_id);
          }
        }
      }
      const allLanesForSync = db.prepare('SELECT lane_id, task_id, project_context_json FROM lanes').all();
      if (allLanesForSync.length > 0) {
        const updateLaneCtx = db.prepare('UPDATE lanes SET project_context_json = ? WHERE lane_id = ?');
        // Đồng bộ context mỗi lane với task cha, chỉ ghi khi context thiếu hoặc đường dẫn lệch; dừng sau lane cuối.
        for (const laneRow of allLanesForSync) {
          const parentTask = getTask.get(laneRow.task_id);
          const parentCtx = parentTask?.project_context_json ? parse(parentTask.project_context_json) : initialScan;
          const laneCtx = laneRow.project_context_json ? parse(laneRow.project_context_json) : null;
          const needsSync = !laneCtx
            || !hasText(laneCtx.projectPath)
            || (hasText(parentCtx?.projectPath) && filePath.resolve(laneCtx.projectPath).toLowerCase() !== filePath.resolve(parentCtx.projectPath).toLowerCase());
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

  /** Chọn dự án đang mở hoặc quét, lưu và kích hoạt dự án theo đường dẫn yêu cầu.
   * @param requestedProjectPath Đường dẫn dự án, bỏ trống để dùng dự án đang hoạt động.
   * @returns Object có project khi thành công hoặc mã lỗi khi đường dẫn không hợp lệ.
   */
  function resolveTargetProjectScan(requestedProjectPath, { activateProject = true } = {}) {
    if (!hasText(requestedProjectPath)) return { ok: true, project: getActiveProjectScan() };
    // RK-034: luôn chuẩn hóa qua đường dẫn vật lý thật để chặn symlink/junction.
    const physicalProjectRoot = capturePhysicalProjectRoot(filePath.resolve(requestedProjectPath.trim()));
    if (!physicalProjectRoot) {
      return { ok: false, error: activateProject ? 'INVALID_PROJECT_PATH' : 'ERR_PROJECT_MISMATCH', status: activateProject ? 400 : 403 };
    }
    const existingRow = db.prepare('SELECT * FROM projects WHERE LOWER(project_path) = LOWER(?) LIMIT 1').get(physicalProjectRoot);
    if (existingRow) {
      if (activateProject) {
        db.prepare('UPDATE projects SET is_active = CASE WHEN project_path = ? THEN 1 ELSE 0 END').run(existingRow.project_path);
      }
      return { ok: true, project: projectView(db.prepare('SELECT * FROM projects WHERE project_path = ?').get(existingRow.project_path)) };
    }
    if (!activateProject) return { ok: false, error: 'ERR_PROJECT_MISMATCH', status: 403 };
    const scan = scanProjectRulesAndSkillsSync(physicalProjectRoot);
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

  /** Bổ sung rules, skills và chỉ dẫn Worker vào context dự án nếu chưa được gộp. */
  function enrichLaneProjectContext(baseContext, rulesSkills) {
    const projectContext = baseContext || getRepoRootProjectScan();
    if (!projectContext) return null;
    if (projectContext.mergedRulesSkills) return projectContext;
    const { inheritGlobalCore, merged } = rulesSkills ?? projectRulesAndSkills(projectContext);
    const mergedRulesSkills = { inheritGlobalCore, ...merged };
    return {
      ...projectContext,
      mergedRulesSkills,
      systemInstructionBrief: projectInstructionBrief(projectContext, mergedRulesSkills),
    };
  }

  /** Giữ cách gửi task cũ khi dự án rỗng, còn dự án có cấu hình sẽ được làm giàu context. */
  function captureTaskProjectContext(scan, requestedProjectPath) {
    if (!scan) return null;
    // An implicit empty project in the legacy flow sends the original task prompt.
    return requestedProjectPath || scan.hasAgentsMd || scan.hasClaudeMd || scan.rulesCount || scan.skillsCount ||
      projectInheritance.has(projectContextKey(scan.projectPath)) ? enrichLaneProjectContext(scan) : scan;
  }

  /** Dùng chỉ dẫn đã lưu khi đủ dữ liệu, nếu thiếu thì quét lại và dựng phần còn thiếu. */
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

  /** Mở dự án vật lý, lưu cấu hình đã quét và cập nhật context, binding của phiên.
   * @param token Token phiên đăng nhập.
   * @param options Đường dẫn thư mục dự án cần mở.
   * @returns Dự án vừa mở cùng mã runtime nếu có, hoặc phản hồi lỗi.
   */
  function openProject(token, { projectPath } = {}) {
    const result = authenticatedWrite(token, (session) => {
      const canonicalPath = hasText(projectPath) ? capturePhysicalProjectRoot(filePath.resolve(projectPath.trim())) : null;
      const scan = canonicalPath && scanProjectRulesAndSkillsSync(canonicalPath);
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
      if (orchestration) {
        // Cập nhật binding sau khi dự án mới đã được lưu thành công.
        const { projectId, rebound } = orchestration.syncSessionProject(
          readAuthenticatedSession(token)?.row.token, result.project.projectPath);
        return { ...result, orchestrationProjectId: projectId, orchestrationRebound: rebound };
      }
    }
    return result;
  }

  /** Xác thực Owner, ưu tiên workspace yêu cầu rồi thử workspace kia; nếu hết slot khả dụng, kể cả do COOLDOWN_429, vẫn tạo phiên với NONE.
   * @param credentials Tên, mật khẩu và workspace ưu tiên.
   * @param options Cờ remote để dùng khóa Owner dành cho điều khiển từ xa.
   * @returns Token và dữ liệu phiên, hoặc lỗi đăng nhập hay workspace.
   */
  function login({ username, password, workspaceType = 'BUSINESS' } = {}, { remote = false } = {}) {
    const writeLogin = remote ? writeRemoteTokenTransaction : withTransaction;
    return writeLogin(() => {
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
      let selected = null;
      if (available(requested)) selected = requested;
      else if (available(other)) selected = other;
      if (selected) {
        activateSlot(selected);
        reassignOpenLanes(selected.slot_id);
      }
      const token = (remote ? 'remote.' : '') + randomBytes(32).toString('base64url');
      const remoteTokenIdentifier = remote ? randomUUID() : null;
      const storageKey = remote ? REMOTE_SESSION_KEY_PREFIX + remoteTokenIdentifier : token;
      const activeWorkspace = selected?.workspace_type ?? 'NONE';
      const activeSlotId = selected?.slot_id ?? null;
      const createdAt = timestamp();
      db.prepare(`
        INSERT INTO sessions (token, username, role, active_workspace, active_slot_id, created_at)
        VALUES (?, ?, 'OWNER', ?, ?, ?)
      `).run(storageKey, username, activeWorkspace, activeSlotId, createdAt);
      if (remote) {
        const expiresAt = new Date(Date.parse(createdAt) + remoteTokenLifetimeMilliseconds).toISOString();
        db.prepare(`
          INSERT INTO remote_access_tokens (token_id, token_sha256, label, created_at_utc, expires_at_utc)
          VALUES (?, ?, ?, ?, ?)
        `).run(remoteTokenIdentifier, sha256(token), 'Đăng nhập từ xa', createdAt, expiresAt);
      }
      audit('LOGIN', username, activeSlotId, { activeWorkspace, remote: Boolean(remote) });
      const session = sessionView(readSessionByStorageKey.get(storageKey));
      return success({ token, ...session, session });
    });
  }

  /** Xóa phiên đã xác thực, ghi audit và thu hồi phiên trong runtime nếu có.
   * @param token Token phiên cần kết thúc.
   * @returns Phản hồi xác nhận đăng xuất hoặc lỗi xác thực.
   */
  function logout(token) {
    let row;
    const writeLogout = typeof token === 'string' && REMOTE_BEARER_PATTERN.test(token) ? writeRemoteTokenTransaction : withTransaction;
    const result = writeLogout(() => {
      const authenticated = readAuthenticatedSession(token);
      if (!authenticated) return failure(401, 'UNAUTHORIZED');
      ({ row } = authenticated);
      if (authenticated.remoteToken) markRemoteTokenRevoked(authenticated.remoteToken.token_id, timestamp());
      else db.prepare('DELETE FROM sessions WHERE token = ?').run(row.token);
      audit('LOGOUT', row.username, null);
      return success();
    });
    if (result.ok) disconnectRevokedSession(row);
    return result;
  }

  /** Báo runtime dừng các luồng thuộc phiên vừa bị thu hồi sau khi SQLite đã commit. */
  function disconnectRevokedSession(row) {
    if (!row) return;
    orchestration?.revokeChatToken(row.token);
    if (row.session_id) orchestration?.revokeSession(row);
  }

  /** Thu hồi token trong cùng giao dịch với xóa phiên gắn token đó. */
  function markRemoteTokenRevoked(tokenIdentifier, revokedAt) {
    db.prepare('UPDATE remote_access_tokens SET revoked_at_utc = ? WHERE token_id = ? AND revoked_at_utc IS NULL')
      .run(revokedAt, tokenIdentifier);
    const storageKey = REMOTE_SESSION_KEY_PREFIX + tokenIdentifier;
    const row = readSessionByStorageKey.get(storageKey);
    db.prepare('DELETE FROM sessions WHERE token = ?').run(storageKey);
    return row;
  }

  /** Liệt kê metadata công khai của phiên Remote, bỏ Bearer và digest. */
  function listRemoteTokens(token) {
    const authorization = requireOwner(token);
    if (!authorization.ok) return authorization;
    const tokens = db.prepare(`SELECT token_id, label, created_at_utc, expires_at_utc, revoked_at_utc, last_used_at_utc
      FROM remote_access_tokens ORDER BY created_at_utc DESC, token_id`).all().map((record) => ({
      tokenIdentifier: record.token_id, label: record.label, createdAtUtc: record.created_at_utc,
      expiresAtUtc: record.expires_at_utc, revokedAtUtc: record.revoked_at_utc, lastUsedAtUtc: record.last_used_at_utc,
    }));
    return success({ tokens });
  }

  /** Thu hồi một phiên Remote theo mã công khai từ danh sách token. */
  function revokeRemoteToken(token, { tokenIdentifier }) {
    let row;
    const result = writeRemoteTokenTransaction(() => {
      const authorization = requireOwner(token);
      if (!authorization.ok) return authorization;
      if (typeof tokenIdentifier !== 'string' || !REMOTE_TOKEN_IDENTIFIER_PATTERN.test(tokenIdentifier)) {
        return failure(400, 'ERROR_INVALID_REMOTE_TOKEN_IDENTIFIER');
      }
      const previous = readRemoteTokenByIdentifier.get(tokenIdentifier);
      if (!previous) return failure(404, 'ERROR_REMOTE_TOKEN_NOT_FOUND');
      if (!previous.revoked_at_utc) {
        row = markRemoteTokenRevoked(tokenIdentifier, timestamp());
        audit('REMOTE_TOKEN_REVOKED', authorization.session.username, tokenIdentifier);
      }
      return success({ tokenIdentifier, revoked: true });
    });
    if (result.ok) disconnectRevokedSession(row);
    return result;
  }

  /** Thu hồi các phiên Remote còn hiệu lực, kể cả những phiên cấp ở lần chạy trước. */
  function revokeRemoteSessions({ actorUsername = 'owner' } = {}) {
    const revokedRows = [];
    const revokedCount = writeRemoteTokenTransaction(() => {
      const tokens = db.prepare('SELECT token_id FROM remote_access_tokens WHERE revoked_at_utc IS NULL').all();
      const revokedAt = timestamp();
      // Duyệt các bản ghi SQLite để thu hồi cả khi listener vừa chạy lại sau sự cố.
      for (const record of tokens) {
        revokedRows.push(markRemoteTokenRevoked(record.token_id, revokedAt));
      }
      if (tokens.length) audit('REMOTE_SESSIONS_REVOKED', actorUsername, null, { revokedCount: tokens.length });
      return tokens.length;
    });
    // Kết thúc mọi kênh stream thuộc các phiên đã thu hồi trong giao dịch.
    for (const row of revokedRows) disconnectRevokedSession(row);
    return success({ revokedCount });
  }

  /** Tạo task từ payload hợp lệ, request trùng được trả lại nếu nội dung và dự án khớp.
   * @param token Token phiên.
   * @param options Mã request, tiêu đề, prompt, loại task và dự án tùy chọn.
   * @returns Task mới hoặc task đã nhận trước đó, kèm mã lỗi nếu dữ liệu sai.
   */
  /** Tạo hoặc nhận lại task trong giao dịch mà caller đã mở. */
  function createTaskInTransaction(session, { clientRequestId, title, prompt, taskType = 'CROSS_DOMAIN_UI_API',
    projectPath = null, activateProject = true } = {}) {
    if (!['UI_ONLY', 'CROSS_DOMAIN_UI_API'].includes(taskType)) return failure(400, 'INVALID_TASK_TYPE');
    if (!hasText(clientRequestId) || !hasText(title) || typeof prompt !== 'string') {
      return failure(400, 'INVALID_TASK_PAYLOAD');
    }
    const normalizedReqPath = hasText(projectPath) ? filePath.resolve(projectPath.trim()) : null;
    const canonicalProjKey = normalizedReqPath ? normalizedReqPath.toLowerCase() : null;
    const payloadSha256 = sha256(JSON.stringify({ title, prompt, taskType }));
    const existing = db.prepare('SELECT * FROM tasks WHERE client_request_id = ?').get(clientRequestId);
    if (existing) {
      if (existing.draft_metadata_json !== null) return failure(409, 'ERR_IDEMPOTENCY_PAYLOAD_MISMATCH');
      const existingProjCtx = parse(existing.project_context_json);
      const existingProjPath = existingProjCtx?.projectPath ?? null;
      const fallbackProjPath = getRepoRootProjectScan()?.projectPath ?? repoRoot;
      const existingResolvedPath = hasText(existingProjPath) ? filePath.resolve(existingProjPath) : filePath.resolve(fallbackProjPath);
      const sameProject = !normalizedReqPath || existingResolvedPath.toLowerCase() === canonicalProjKey;
      const candidateHashes = new Set([payloadSha256]);
      // Thử các dạng projectPath cũ để nhận diện request task trùng; dừng sau khi xét hết ứng viên.
      for (const candidateProjectPath of [normalizedReqPath, canonicalProjKey, existingProjPath,
        existingResolvedPath, existingResolvedPath.toLowerCase(), existingResolvedPath.toUpperCase()]) {
        if (candidateProjectPath) {
          candidateHashes.add(sha256(JSON.stringify({ title, prompt, taskType, projectPath: candidateProjectPath })));
        }
      }
      const matchesStoredTaskFields = existingProjCtx !== null && existing.draft_metadata_json === null
        && existing.title === title && existing.prompt === prompt && existing.task_type === taskType;
      if (!sameProject || (!candidateHashes.has(existing.payload_sha256) && !matchesStoredTaskFields)) {
        return failure(409, 'ERR_IDEMPOTENCY_PAYLOAD_MISMATCH');
      }
      return success({ task: taskView(existing), deduplicated: true });
    }
    const resolvedProject = resolveTargetProjectScan(normalizedReqPath, { activateProject });
    if (!resolvedProject.ok) return failure(resolvedProject.status, resolvedProject.error);
    const activeProject = captureTaskProjectContext(resolvedProject.project, normalizedReqPath);
    const taskId = randomUUID();
    const slots = recommendedSlots(taskType);
    const requiredCtoDomains = taskType === 'UI_ONLY' ? ['ui'] : ['ui', 'backend'];
    db.prepare(`
      INSERT INTO tasks (task_id, client_request_id, payload_sha256, title, prompt, task_type, status,
        recommended_slots_json, required_cto_domains_json, project_context_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 'CREATED', ?, ?, ?, ?)
    `).run(taskId, clientRequestId, payloadSha256, title, prompt, taskType,
      JSON.stringify(slots), JSON.stringify(requiredCtoDomains),
      activeProject ? JSON.stringify(activeProject) : null, timestamp());
    audit('TASK_CREATED', session.username, taskId, { clientRequestId, taskType, projectPath: activeProject?.projectPath ?? null });
    return success({ task: taskView(getTask.get(taskId)), deduplicated: false }, 201);
  }

  /** Bọc tạo task trong giao dịch Owner như trước, để HTTP task hiện tại giữ nguyên hợp đồng. */
  function createTask(token, input = {}) {
    return authenticatedWrite(token, (session) => createTaskInTransaction(session, input));
  }

  /** Qua authenticatedWrite, Owner chỉ xóa task/lane chưa tích hợp, không có worker/chat đang chạy, intent Rewind còn mở hoặc bản lưu janitor; grant liên quan cũng bị xóa.
   * @param token Token phiên.
   * @param options Mã task cần xóa.
   * @returns Xác nhận xóa hoặc lỗi nếu task không tồn tại hay đang được dùng.
   */
  function deleteSessionTask(token, { taskId } = {}) {
    return authenticatedWrite(token, (session) => {
      if (session.role !== 'OWNER') return failure(403, 'ERR_OWNER_REQUIRED');
      if (!isSafeId(taskId)) return failure(400, 'ERR_INVALID_TASK_ID');
      const task = getTask.get(taskId);
      if (!task) return failure(404, 'ERR_TASK_NOT_FOUND');
      // Chat đang chạy hoặc Rewind chưa chốt vẫn cần task và các hàng liên kết để hoàn tất an toàn.
      const activeChatRun = db.prepare(`
        SELECT 1 FROM chat_runs WHERE task_id = ?
          AND status IN ('PENDING', 'RUNNING', 'STOPPING', 'STOP_UNVERIFIED') LIMIT 1
      `).get(taskId);
      const activeChatRewind = db.prepare(`
        SELECT 1 FROM chat_rewind_file_intents WHERE task_id = ? AND status IN ('APPLYING', 'UNCERTAIN') LIMIT 1
      `).get(taskId);
      if (task.status === 'INTEGRATED' ||
        db.prepare("SELECT 1 FROM lanes WHERE task_id=? AND status='INTEGRATED'").get(taskId) ||
        db.prepare("SELECT 1 FROM worker_runs WHERE task_id=? AND state IN ('RUNNING','RESERVED','START_UNKNOWN')").get(taskId) ||
        activeChatRun || activeChatRewind ||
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
      // Xóa dữ liệu liên quan theo danh sách bảng phụ thuộc task; dừng sau bảng cuối rồi ghi audit xóa.
      for (const table of ['worker_runs', 'steering_events', 'messages', 'verdicts',
        'timeline_events', 'shadow_diffs', 'assignment_grants', 'lanes', 'tasks']) {
        db.prepare('DELETE FROM ' + table + ' WHERE task_id=?').run(taskId);
      }
      audit('SESSION_TASK_DELETED', session.username, taskId);
      return success({ taskId, deleted: true });
    });
  }

  /** Tạo ticket thoại ở trạng thái DRAFT, chuẩn hóa transcript và nhận diện request gửi lặp.
   * @param token Token phiên.
   * @param options Transcript, locale, loại task, dự án và metadata âm thanh tùy chọn.
   * @returns Ticket nháp mới hoặc ticket đã tạo trước đó, kèm lỗi nếu đầu vào không hợp lệ.
   */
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
      } catch {
        // Đầu vào từ bên gọi nhúng có thể không chuyển được sang JSON. Giữ giá trị gốc để chọn locale mặc định.
      }
      const normalizedLocale = hasText(locale) ? String(locale).trim() : 'vi-VN';
      const normalizedReqPath = hasText(projectPath) ? filePath.resolve(projectPath.trim()) : null;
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
        const existingResolvedPath = hasText(existingProjPath) ? filePath.resolve(existingProjPath) : filePath.resolve(fallbackProjPath);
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
        // Thử từng locale cũ để khôi phục hash của bản nháp gửi lặp; dừng sau locale cuối dù có thể tạo nhiều hash.
        for (const candidateLocale of candidateLocales) {
          const baseVoiceObj = { transcriptText: draftMeta.transcriptText, locale: candidateLocale, taskType };
          candidateHashes.add(sha256(JSON.stringify(baseVoiceObj)));
          // Với locale này, thử các đường dẫn đã lưu để giữ tương thích hash; dừng khi hết các dạng projectPath.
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

  /** Qua authenticatedWrite xác thực phiên rồi chuyển ticket DRAFT thành CREATED, giữ title/prompt cũ nếu bỏ trống; ownerApprovalOlId chỉ ghi vào audit.
   * @param token Token phiên.
   * @param options Mã task, mã phê duyệt Owner và nội dung muốn thay.
   * @returns Task đã xác nhận hoặc lỗi nếu ticket không còn ở trạng thái DRAFT.
   */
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

  /** Đánh dấu ticket DRAFT là DISCARDED và ghi lý do vào audit.
   * @param token Token phiên.
   * @param options Mã task và lý do hủy.
   * @returns Task đã hủy hoặc lỗi nếu ticket không còn ở trạng thái DRAFT.
   */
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

  /** Qua authenticatedWrite xác thực phiên; chỉ yêu cầu ownerApprovalOlId có nội dung, rồi kiểm tra slot và tỷ lệ trước khi lưu grant.
   * @param token Token phiên.
   * @param options Mã task, mã phê duyệt, slot và lựa chọn cho model Argon hết hạn.
   * @returns Grant cùng task đã duyệt, hoặc lỗi kiểm tra.
   */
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
      // Kiểm tra từng slot Owner duyệt trước khi phát grant; dừng ngay ở slot lỗi hoặc sau khi đã xét hết slot.
      for (const slot of slots) {
        const result = validateGrantSlot(slot, { approvalTime, ownerCarbonApprovalOlId, autoFallbackSunset });
        if (!result.ok) {
          return rejectSpawn(session, 'APPROVE_GRANT', taskId, result.error, result.status,
            { role: slot?.role ?? null, model: slot?.model ?? null });
        }
        approvedSlots.push(result.slot);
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

  /** Tính quota còn lại rồi cho phép, đổi slot hoặc giảm effort theo policy và Hard Pins.
   * @param options Phiên, task, role/model/effort, slot, số quota, nguồn probe, ngưỡng và policy.
   * @returns Quyết định circuit breaker cùng slot và effort được chọn, hoặc mã lỗi.
   */
  function checkCircuitBreakerInternal({
    session, sessionToken = null, taskId = null, role, model, effort, currentSlot, usedPctOverride,
    simulatedPrimaryUsedPct, simulatedSecondaryUsedPct, useLiveCodexProbe = false,
    safeRemainingThresholdPct = 15, policy = 'AUTO_ROTATE_OR_THROTTLE',
  }) {
    if (!Number.isFinite(safeRemainingThresholdPct) || safeRemainingThresholdPct < 1 || safeRemainingThresholdPct > 95) {
      return failure(400, 'INVALID_CIRCUIT_BREAKER_THRESHOLD');
    }
    const isGemini = /^gemini[\s-]/i.test(model ?? '');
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
      const circuitBreaker = { action: 'SKIPPED_UNKNOWN_QUOTA', effectiveRemainingPct: null, safeRemainingThresholdPct };
      audit('CIRCUIT_BREAKER_SKIPPED_UNKNOWN_QUOTA', session.username, taskId, { role, model, effort });
      return success({ circuitBreaker, selectedSlot: currentSlot, effectiveEffort: effort, initialLineage: currentSlot ? [currentSlot.slot_id] : [] });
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

    if (policy === 'AUTO_ROTATE' || policy === 'AUTO_ROTATE_OR_THROTTLE') {
      // Slot legacy không có gói xác minh. Cổng quota không chấp nhận suy gói từ tên workspace.
      const decision = evaluateQuotaPolicy({ provider: currentSlot?.provider?.toLowerCase(),
        transport: 'official_cli', planType: null });
      audit('LEGACY_SLOT_QUOTA_ROTATION_BLOCKED', session.username, taskId,
        { fromSlotId: currentSlot?.slot_id ?? null, policy }, decision.errorCode);
    }

    // Bảo vệ các vai trò không được tự hạ effort khi chạm ngưỡng (Q6).
    if (PROTECTED_EFFORT_ROLES.has(role)) {
      audit('CIRCUIT_BREAKER_TRIPPED', session.username, taskId, {
        role, model, effort, effectiveRemainingPct, safeRemainingThresholdPct, hardPinProtected: true,
      }, 'CIRCUIT_BREAKER_TRIPPED');
      return failure(429, 'ERR_CIRCUIT_BREAKER_TRIPPED', {
        hardPinProtected: true, role, model, requiredEffort: effort, effectiveRemainingPct, safeRemainingThresholdPct,
      });
    }

    const loweredEffort = effort === 'xhigh' ? 'high' : 'medium';
    const circuitBreaker = {
      action: 'THROTTLED',
      previousEffort: effort,
      throttledEffort: loweredEffort,
      effectiveRemainingPct,
      safeRemainingThresholdPct,
    };
    audit('CIRCUIT_BREAKER_THROTTLED', session.username, taskId, circuitBreaker);
    return success({
      circuitBreaker,
      selectedSlot: currentSlot,
      effectiveEffort: loweredEffort,
      initialLineage: currentSlot ? [currentSlot.slot_id] : [],
    });
  }

  /** Xác thực phiên, lấy slot hiện tại rồi chạy kiểm tra quota theo policy.
   * @param token Token phiên.
   * @param options Task, vai trò, model, effort và dữ liệu quota mô phỏng.
   * @returns Quyết định circuit breaker cùng slot được chọn hoặc mã lỗi.
   */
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
        session, sessionToken: token, taskId, role, model, effort, currentSlot: selected,
        usedPctOverride: usedPct, simulatedPrimaryUsedPct, simulatedSecondaryUsedPct,
        safeRemainingThresholdPct, policy,
      });
    });
  }

  /** Tạo lane từ grant đã duyệt sau khi kiểm quota, lưu revision, lineage và context dự án.
   * @param token Token phiên.
   * @param options Task, lane, vai trò, model, effort, số worker và dữ liệu quota tùy chọn.
   * @returns Lane mới và quyết định circuit breaker, hoặc mã lỗi trước khi tạo lane.
   */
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
        session, sessionToken: token, taskId, role, model, effort, currentSlot: selected,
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

  /** Kiểm tra task, lane và tin nhắn được trả lời rồi lưu message cùng audit.
   * @param token Token phiên.
   * @param options Task, lane, người gửi/nhận, nội dung và payload message.
   * @returns Message đã lưu hoặc mã lỗi liên kết hay dữ liệu.
   */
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

  /** Qua authenticatedWrite, đổi diff tạo revision mới, thu hồi QA PASS và CTO APPROVE còn VALID ở revision khác và đánh dấu shadow diff liên quan STALE_BY_DIFF. Lane đã tích hợp sẽ mở lại, xóa biên nhận nếu đổi revision hoặc thêm tác giả mới.
   * @param token Token phiên.
   * @param options Lane, diff mới và slot tác giả.
   * @returns Lane đã đổi, revision mới và số verdict bị thu hồi.
   */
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
      // Ghi audit cho từng verdict QA/CTO bị revision mới thu hồi; dừng khi hết các hàng UPDATE trả về.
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

  /** Lấy verdict còn hiệu lực ở revision hiện tại, bỏ qua người có tên trong authorLineage. */
  function validReviews(lane) {
    const lineage = new Set(parse(lane.author_lineage_json) ?? []);
    return db.prepare(`
      SELECT * FROM verdicts WHERE lane_id = ? AND candidate_revision = ? AND status = 'VALID'
      ORDER BY rowid DESC
    `).all(lane.lane_id, lane.candidate_revision).filter((row) => !lineage.has(row.actor_id));
  }

  /** Lưu verdict cho revision hiện tại và chặn tác giả tự duyệt hoặc CTO duyệt thiếu QA.
   * @param token Token phiên.
   * @param options Lane, vai trò, domain, actor, revision và quyết định.
   * @returns Verdict vừa lưu hoặc mã lỗi về revision, quyền độc lập hay điều kiện duyệt.
   */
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

  /** Qua authenticatedWrite xác thực phiên, tích hợp khi có QA PASS và CTO APPROVE cho mọi domain bắt buộc ở đúng revision; vẫn kiểm tra các duyệt trước khi trả biên nhận cũ.
   * @param token Token phiên.
   * @param options Lane và revision Owner yêu cầu tích hợp.
   * @returns Biên nhận tích hợp cùng lane, task. Dùng lại biên nhận nếu đã tích hợp.
   */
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

  /**
   * Ghi nhận phương pháp khắc phục vào sổ chống lặp 5 chiến lược của Hệ thống B trong SQLite + tệp ledger nguyên tử (ADV-01 / BR-024).
   * Dùng giao dịch SQLite BEGIN IMMEDIATE để khóa liên tiến trình và không đặt lại lịch sử thất bại khi đổi model, agent, grant hoặc phiên.
   */
  function recordRemediationAttempt(token, {
    projectId = 'global-account-pool',
    taskId,
    laneId,
    finding,
    strategy,
    candidateHash = null,
    model = null,
    agent = null,
    grantId = null,
    outcome = 'QA_FAIL',
    rootCauseAnalysisSummary = null,
  } = {}) {
    return authenticatedWrite(token, (session) => {
      if (!isSafeId(taskId) || !isSafeId(laneId) || !finding || !strategy) {
        return failure(400, 'ERROR_REMEDIATION_ATTEMPT_INVALID_PAYLOAD');
      }
      const ledgerDirectory = filePath.join(dataDir, 'remediation-ledgers');
      fileSystem.mkdirSync(ledgerDirectory, { recursive: true });
      const ledgerFilePath = filePath.join(ledgerDirectory, `${taskId}-${laneId}.json`);
      const ledger = createRemediationAttemptLedger({
        ledgerFilePath,
        taskIdentifier: `${taskId}:${laneId}`,
      });

      try {
        if (hasText(rootCauseAnalysisSummary) && hasText(finding.findingId)) {
          ledger.recordRootCauseAnalysisCheckpoint({
            findingId: finding.findingId,
            rootCauseSummary: rootCauseAnalysisSummary,
            evidenceReference: `system-b:${taskId}:${laneId}:${session.username}`,
          });
        }
        const registered = ledger.registerRemediationAttempt({
          finding,
          strategy,
          candidateHash,
          actorContext: { model, agent, grantId, sessionUser: session.username },
        });
        if (hasText(outcome)) {
          ledger.recordAttemptOutcome({
            findingId: registered.findingId,
            attemptIdentifier: registered.attemptIdentifier,
            outcome,
            candidateHash,
          });
        }
        const recordIdentifier = randomUUID();
        const createdAtUtc = timestamp();
        const strategyDescription = `${strategy.targetLayerOrComponent} | ${strategy.changeMechanism}`;
        db.prepare(`
          INSERT INTO remediation_attempt_records
            (record_id, project_id, task_id, lane_id, finding_id, canonical_fingerprint, strategy_fingerprint,
             strategy_description, model, agent, grant_id, outcome, created_at_utc)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          recordIdentifier,
          projectId,
          taskId,
          laneId,
          registered.findingId,
          registered.canonicalFingerprint,
          registered.attemptIdentifier,
          strategyDescription,
          model,
          agent,
          grantId,
          outcome,
          createdAtUtc,
        );
        audit('REMEDIATION_ATTEMPT_RECORDED', session.username, laneId, {
          recordId: recordIdentifier,
          taskId,
          findingId: registered.findingId,
          distinctStrategyCount: registered.distinctStrategyCount,
          maximumStrategies: MAXIMUM_DISTINCT_REMEDIATION_STRATEGIES,
        });
        return success({
          recordId: recordIdentifier,
          findingId: registered.findingId,
          canonicalFingerprint: registered.canonicalFingerprint,
          attemptIdentifier: registered.attemptIdentifier,
          distinctStrategyCount: registered.distinctStrategyCount,
          remainingStrategySlots: registered.remainingStrategySlots,
          maximumStrategies: MAXIMUM_DISTINCT_REMEDIATION_STRATEGIES,
        }, 201);
      } catch (ledgerError) {
        const errorCode = ledgerError?.code ?? 'ERROR_REMEDIATION_LEDGER_BLOCKED';
        audit('REMEDIATION_ATTEMPT_BLOCKED', session.username, laneId, {
          taskId,
          findingId: finding?.findingId ?? null,
          errorCode,
        }, errorCode);
        return failure(409, errorCode, {
          findingId: finding?.findingId ?? null,
          maximumStrategies: MAXIMUM_DISTINCT_REMEDIATION_STRATEGIES,
          message: ledgerError?.message ?? errorCode,
        });
      }
    });
  }

  /** Đọc lịch sử các chiến lược khắc phục đã thử trên Hệ thống B cho task/lane. */
  function getRemediationLedger(token, { taskId, laneId = null } = {}) {
    const authentication = requireAuth(token);
    if (!authentication.ok) return authentication;
    if (!hasText(taskId)) return failure(400, 'ERROR_REMEDIATION_TASK_REQUIRED');
    const rows = hasText(laneId)
      ? db.prepare('SELECT * FROM remediation_attempt_records WHERE task_id = ? AND lane_id = ? ORDER BY created_at_utc ASC, rowid ASC').all(taskId, laneId)
      : db.prepare('SELECT * FROM remediation_attempt_records WHERE task_id = ? ORDER BY created_at_utc ASC, rowid ASC').all(taskId);
    return success({
      taskId,
      laneId,
      maximumStrategies: MAXIMUM_DISTINCT_REMEDIATION_STRATEGIES,
      attempts: rows.map((row) => ({
        recordId: row.record_id,
        projectId: row.project_id,
        taskId: row.task_id,
        laneId: row.lane_id,
        findingId: row.finding_id,
        canonicalFingerprint: row.canonical_fingerprint,
        strategyFingerprint: row.strategy_fingerprint,
        strategyDescription: row.strategy_description,
        model: row.model,
        agent: row.agent,
        grantId: row.grant_id,
        outcome: row.outcome,
        createdAtUtc: row.created_at_utc,
      })),
    });
  }

  /** Tạo khóa timeline từ revision và số thứ tự bước để gộp bản lưu trữ với SQLite. */
  const timelineKey = (revision, stepIndex) => JSON.stringify([revision, stepIndex]);
  const retryTimelineIngest = Symbol('retryTimelineIngest');
  /** Đọc các bước timeline còn trong SQLite theo thứ tự rowid. */
  const readHotTimeline = (taskId) => db.prepare('SELECT rowid,* FROM timeline_events WHERE task_id=? ORDER BY rowid').all(taskId);

  /** Gộp bước đã lưu trữ với bước trong SQLite rồi tính tổng và so sánh từng revision.
   * @param taskId Mã task của timeline.
   * @param archives Các bước đã chuyển vào kho lưu trữ.
   * @param rows Các bước còn trong SQLite, mặc định được đọc từ taskId.
   * @returns Các bước theo thứ tự hiển thị, số liệu tổng và chênh lệch token giữa revision.
   */
  function buildTimelineResponse(taskId, archives = [], rows = readHotTimeline(taskId)) {
    const combined = new Map(archives.map((row) => [timelineKey(row.candidate_revision, row.step_index), row]));
    // Ghép các bước đang ở SQLite với các bước đã đọc từ bản lưu trữ để trả timeline.
    // Khi cùng revision và số thứ tự bước, dùng nội dung từ SQLite và giữ rowid cũ để giữ vị trí hiển thị.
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
    const stepsByRevision = new Map();
    // Cộng số liệu từng step và gom marker theo revision để dựng summary; dừng khi hết các bước của task.
    for (const step of steps) {
      if (typeof step.tokensUsed === 'number') totalTokens += step.tokensUsed;
      if (typeof step.durationMs === 'number') totalDurationMs += step.durationMs;
      if (step.eventMarker === 'QA_FAIL') qaFailCount += 1;
      if (step.eventMarker === 'BLOCKER') blockerCount += 1;
      if (step.eventMarker === '429_FAILOVER') failover429Count += 1;
      const revisionSummary = stepsByRevision.get(step.candidateRevision) ?? {
        candidateRevision: step.candidateRevision,
        stepCount: 0,
        totalTokens: 0,
        totalDurationMs: 0,
        markers: [],
      };
      revisionSummary.stepCount += 1;
      if (typeof step.tokensUsed === 'number') revisionSummary.totalTokens += step.tokensUsed;
      if (typeof step.durationMs === 'number') revisionSummary.totalDurationMs += step.durationMs;
      revisionSummary.markers.push(step.eventMarker);
      stepsByRevision.set(step.candidateRevision, revisionSummary);
    }
    const runComparison = [];
    let previousTokens = null;
    // Tính chênh token giữa các revision theo thứ tự xuất hiện; dừng sau revision cuối.
    for (const entry of stepsByRevision.values()) {
      runComparison.push({
        ...entry,
        tokenDeltaFromPrevious: previousTokens === null ? 0 : entry.totalTokens - previousTokens,
      });
      previousTokens = entry.totalTokens;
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

  /** Giữ null cho token chưa có số liệu, giữ số hợp lệ và đổi giá trị khác thành 0. */
  function timelineTokenCount(value) {
    if (value === null) return null;
    return typeof value === 'number' ? value : 0;
  }

  /** Đọc transcript an toàn, chuẩn hóa JSONL/API/receipt rồi upsert bước timeline vào SQLite.
   * @param token Token phiên.
   * @param options Task, nguồn transcript, steps và receipts cần nhập.
   * @param archives Các bước lấy từ kho lưu trữ để giữ rowid và thời điểm cũ.
   * @param expectedCatalog Danh mục archive phải còn giống trước khi ghi, lệch thì yêu cầu thử lại.
   * @returns Phản hồi nhập timeline hoặc dấu hiệu retry khi danh mục archive vừa đổi.
   */
  function ingestTimelineRows(token, {
    taskId, laneId = null, candidateRevision = 'rev-A', steps = [], transcriptJsonl = null, transcriptPath = null, receipts = [],
  } = {}, archives = [], expectedCatalog) {
    return authenticatedWrite(token, (session) => {
      if (!hasText(taskId)) return failure(400, 'INVALID_TIMELINE_PAYLOAD');
      if (!getTask.get(taskId)) return failure(404, 'TASK_NOT_FOUND');
      if (expectedCatalog && !isDeepStrictEqual(orchestration.archiveCatalog(taskId), expectedCatalog)) return retryTimelineIngest;
      let rawJsonl = typeof transcriptJsonl === 'string' ? transcriptJsonl : '';
      if (hasText(transcriptPath)) {
        // Đối chiếu đích thật trước khi đọc, kể cả khi chỉ thư mục cha đi qua lối tắt trên đĩa.
        const resolved = filePath.resolve(transcriptPath);
        let checkTarget = resolved;
        if (fileSystem.existsSync(resolved)) {
          checkTarget = fileSystem.realpathSync.native(resolved);
        } else {
          const parentDirectory = filePath.dirname(resolved);
          if (fileSystem.existsSync(parentDirectory)) {
            checkTarget = filePath.join(fileSystem.realpathSync.native(parentDirectory), filePath.basename(resolved));
          }
        }
        const realRepo = fileSystem.existsSync(repoRoot) ? fileSystem.realpathSync.native(repoRoot) : filePath.resolve(repoRoot);
        const realData = fileSystem.existsSync(dataDir) ? fileSystem.realpathSync.native(dataDir) : filePath.resolve(dataDir);
        if (!isWithin(realRepo, checkTarget) && !isWithin(realData, checkTarget)) {
          return failure(403, 'ERR_PATH_OUTSIDE_ALLOWED_ROOT');
        }
        if (!fileSystem.existsSync(checkTarget)) return failure(404, 'TRANSCRIPT_FILE_NOT_FOUND');
        rawJsonl = fileSystem.readFileSync(checkTarget, 'utf8');
      }

      const normalizedSteps = [];
      let skippedMalformedLines = 0;
      if (rawJsonl.trim()) {
        // Chuẩn hóa từng dòng transcript JSONL thành timeline step; bỏ dòng rỗng hoặc lỗi và dừng sau dòng cuối.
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
              tokensUsed: timelineTokenCount(rawTokens),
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
      // Thêm các step gửi trực tiếp qua API sau khi xác nhận từng phần tử là object; dừng sau phần tử cuối.
      for (const s of Array.isArray(steps) ? steps : []) {
        if (!isRecord(s)) continue;
        normalizedSteps.push({
          stepIndex: Number.isInteger(s.stepIndex) ? s.stepIndex : (normalizedSteps.length + 1),
          role: String(s.role ?? 'EXECUTOR'),
          actorId: String(s.actorId ?? 'agent'),
          model: String(s.model ?? 'gpt-6.2-sol'),
          effort: String(s.effort ?? 'high'),
          durationMs: typeof s.durationMs === 'number' ? s.durationMs : 0,
          tokensUsed: timelineTokenCount(s.tokensUsed),
          toolsCalled: Array.isArray(s.toolsCalled) ? s.toolsCalled : [],
          eventMarker: String(s.eventMarker ?? 'NORMAL'),
          candidateRevision: String(s.candidateRevision ?? candidateRevision),
          sourceRef: s.sourceRef ?? 'api',
        });
      }
      // Thêm một bước vào timeline cho mỗi biên nhận Company hợp lệ.
      // Dùng vai trò CTO khi biên nhận không ghi vai trò.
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
      // Upsert từng step chuẩn hóa, giữ rowid lịch sử khi còn trống và cấp số mới khi cần; dừng sau step cuối.
      for (const item of normalizedSteps) {
        const old = historical.get(timelineKey(item.candidateRevision, item.stepIndex));
        // Dùng lại thứ tự cũ nếu hàng còn trong DB hoặc nếu mã hàng đã lưu trữ còn trống.
        let rowid = getHot.get(taskId, item.candidateRevision, item.stepIndex)?.rowid;
        if (rowid == null) {
          if (old && !rowidTaken.get(old.rowid)) rowid = old.rowid;
          else if (orchestration) rowid = ++nextRowid;
          else rowid = null;
        }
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

  /** Nhập timeline đồng bộ nếu runtime tắt, task ID không an toàn, task không tồn tại hoặc xác thực thất bại.
   * @param token Token phiên.
   * @param payload Task và dữ liệu timeline cần nhập.
   * @returns Kết quả đồng bộ ở nhánh trực tiếp; nhánh đọc archive trả Promise và lỗi 503 ERR_HARNESS_DB_BUSY nếu hết lượt thử.
   */
  function ingestTimeline(token, payload = {}) {
    if (!orchestration || !isSafeId(payload?.taskId) || !getTask.get(payload.taskId) || !requireAuth(token).ok) {
      return ingestTimelineRows(token, payload);
    }
    return (async () => {
      const { taskId } = payload;
      // Đọc archive theo danh mục hiện tại; nếu janitor đổi danh mục trong lúc chờ, thử lại đến khi được chấp nhận hoặc hết số lượt.
      for (let attempt = 0; attempt < TIMELINE_INGEST_MAX_ATTEMPTS; attempt++) {
        const catalog = orchestration.archiveCatalog(taskId);
        const archive = await orchestration.readArchives(taskId, catalog);
        const result = ingestTimelineRows(token, payload, archive, catalog);
        if (result !== retryTimelineIngest) return result;
      }
      return failure(503, 'ERR_HARNESS_DB_BUSY');
    })();
  }

  /** Xác thực phiên rồi trả timeline của task, ghép archive với snapshot trong SQLite.
   * @param token Token phiên.
   * @param options Mã task cần đọc.
   * @returns Timeline hoặc Promise chờ đọc archive, kèm lỗi xác thực hay task không tồn tại.
   */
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

  /** So sánh hai luồng review độc lập theo chủ đề rồi lưu đồng thuận và xung đột.
   * @param token Token phiên.
   * @param options Task, lane/revision, giai đoạn và hai kết quả Gemini, Codex.
   * @returns Shadow diff vừa lưu hoặc lỗi nếu task, lane hay revision không khớp.
   */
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
      // Ghi các mục Gemini hợp lệ vào map và tập chủ đề chung; dừng sau mục cuối của luồng Gemini.
      for (const item of Array.isArray(geminiReview.items) ? geminiReview.items : []) {
        if (!hasText(item?.gateOrTopic)) continue;
        gMap.set(item.gateOrTopic, item);
        if (!allTopics.includes(item.gateOrTopic)) allTopics.push(item.gateOrTopic);
      }
      // Ghi các mục Codex hợp lệ vào map và bổ sung chủ đề chưa có; dừng sau mục cuối của luồng Codex.
      for (const item of Array.isArray(codexReview.items) ? codexReview.items : []) {
        if (!hasText(item?.gateOrTopic)) continue;
        cMap.set(item.gateOrTopic, item);
        if (!allTopics.includes(item.gateOrTopic)) allTopics.push(item.gateOrTopic);
      }

      const consensusItems = [];
      const conflictItems = [];
      const omittedView = { decision: 'OMITTED', severity: 'OMITTED', sourceLine: null, summary: 'Không ghi nhận ở luồng này' };

      // So sánh từng chủ đề có trong ít nhất một review để tách đồng thuận khỏi xung đột; dừng sau chủ đề cuối.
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

  /** Kiểm tra shadow diff đã lỗi thời do lane mất hoặc revision hiện tại đã đổi. */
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

  /** Lấy shadow diff theo task nếu có taskId, nếu không thì trả toàn bộ danh sách.
   * @param token Token phiên.
   * @param options Mã task tùy chọn để lọc danh sách.
   * @returns Danh sách shadow diff hoặc lỗi xác thực.
   */
  function getShadowDiffs(token, { taskId = null } = {}) {
    const auth = requireAuth(token);
    if (!auth.ok) return auth;
    const rows = hasText(taskId)
      ? db.prepare('SELECT * FROM shadow_diffs WHERE task_id = ? ORDER BY rowid DESC').all(taskId)
      : db.prepare('SELECT * FROM shadow_diffs ORDER BY rowid DESC').all();
    return success({ shadowDiffs: rows.map(shadowDiffView) });
  }

  /** Qua authenticatedWrite xác thực phiên và kiểm tra ownerApprovalOlId theo dạng OL-...; ghi quyết định nếu revision khớp, nếu lệch thì đánh diff là stale.
   * @param token Token phiên.
   * @param options Mã diff, mã phê duyệt, resolutions và ghi chú.
   * @returns Shadow diff đã phân xử hoặc lỗi không tìm thấy, sai mã phê duyệt hay revision cũ.
   */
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

  /** Gom ticket nháp, task chưa có grant, shadow diff chờ Owner và lane mở đã có QA PASS; lane vẫn được liệt kê nếu CTO đã duyệt.
   * @param token Token phiên.
   * @returns Các nhóm đang chờ cùng tổng số mục, hoặc lỗi xác thực.
   */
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

  /** Chạy lệnh agy remote-control với executable đã cấu hình hoặc đường dẫn dự phòng.
   * @param args Các đối số của remote-control.
   * @param timeout Thời gian chờ tiến trình.
   * @returns Kết quả tiến trình hoặc lỗi khi không có adapter.
   */
  function runRemoteControl(args, timeout) {
    const configured = m32?.executables?.agy;
    const fallback = process.platform === 'win32' ? 'agy.exe' : 'agy';
    const executable = resolveNativeTool('agy', configured) ??
      (remoteControlRunner || args[0] === 'status' && configured === undefined ? fallback : null);
    if (!executable) return { status: null, error: createFileSystemError('ERR_PROVIDER_ADAPTER_UNAVAILABLE') };
    return (remoteControlRunner ?? spawnSync)(executable, ['remote-control', ...args], {
      encoding: 'utf8', windowsHide: true, timeout, shell: false, maxBuffer: 128 * 1024,
    });
  }

  /** Trả VERIFIED nếu nội dung script có SetThreadExecutionState và không chứa powercfg; hàm không chạy script để xác minh. */
  function readKeepAwakeScript() {
    try {
      const script = fileSystem.readFileSync(keepAwakeScriptPath, 'utf8');
      return /\bSetThreadExecutionState\b/.test(script) && !/powercfg/i.test(script) ? 'VERIFIED' : 'UNSAFE';
    } catch (error) {
      return error.code === 'ENOENT' ? 'MISSING' : 'UNSAFE';
    }
  }

  /** Owner bật hoặc tắt agy remote-control rồi ghi audit và đọc lại trạng thái.
   * @param token Token phiên Owner.
   * @param options Hành động start/stop và tên instance tùy chọn.
   * @returns Kết quả lệnh, đầu ra và trạng thái daemon sau thao tác.
   */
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
  const keepAwakeStopPath = filePath.join(filePath.dirname(keepAwakeScriptPath), 'keepawake_stop.flag');
  /** Chạy hoặc dừng worker giữ máy thức trên Windows bằng tiến trình PowerShell nền.
   * @param options Hành động và đường dẫn script đã xác minh.
   * @returns Promise kết quả, gồm lỗi nếu không phải Windows. Stop gửi tín hiệu/tạo cờ khi cần rồi trả { ok: true, status: 200 }; start trả ngay nếu worker đã chạy, còn lại chờ spawn.
   * @throws Từ chối Promise nếu tiến trình worker báo lỗi khi khởi động.
   */
  async function runKeepAwake({ action, scriptPath }) {
    if (process.platform !== 'win32') return failure(501, 'ERR_KEEPAWAKE_WINDOWS_REQUIRED');
    if (action === 'stop') {
      if (keepAwakeChild) {
        keepAwakeChild.kill();
      } else if (fileSystem.existsSync(keepAwakeStatePath)) {
        try { fileSystem.closeSync(fileSystem.openSync(keepAwakeStopPath, 'wx')); }
        catch (error) { if (error.code !== 'EEXIST') throw error; }
      }
      return success();
    }
    if (keepAwakeChild) return success();
    const executable = filePath.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const child = spawn(executable, [
      '-NoProfile', '-NonInteractive', '-File', filePath.resolve(scriptPath), '-StateFile', filePath.resolve(keepAwakeStatePath),
      '-StopFile', filePath.resolve(keepAwakeStopPath),
    ], { shell: false, detached: true, windowsHide: true, stdio: 'ignore' });
    keepAwakeChild = child;
    /** Bỏ tham chiếu tiến trình nếu callback thuộc đúng worker đang được theo dõi. */
    const clear = () => { if (keepAwakeChild === child) keepAwakeChild = undefined; };
    child.once('exit', clear);
    return new Promise((resolve, reject) => {
      child.once('error', (error) => { clear(); reject(error); });
      child.once('spawn', () => { child.unref(); resolve(success()); });
    });
  }

  /** Owner xác minh script giữ máy thức, gọi worker rồi ghi kết quả vào audit.
   * @param token Token phiên Owner.
   * @param options Hành động start hoặc stop.
   * @returns Kết quả thao tác worker kèm action, hoặc mã lỗi. Gọi getRemoteControlStatus để đọc trạng thái worker.
   */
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

  /** Đọc trạng thái agy và file worker để báo daemon, máy thức và số duyệt đang chờ.
   * @param token Token phiên.
   * @param options Đường dẫn file trạng thái tùy chọn.
   * @returns Trạng thái đã đọc hoặc lỗi xác thực.
   */
  function getRemoteControlStatus(token, { keepAwakePath } = {}) {
    const auth = requireAuth(token);
    if (!auth.ok) return auth;
    // AUD3-07: Không bao giờ chấp nhận đường dẫn cục bộ hoặc đường dẫn mạng UNC do client truyền vào.
    if (keepAwakePath !== undefined && keepAwakePath !== null && String(keepAwakePath).length > 0) {
      return failure(400, 'ERROR_KEEP_AWAKE_PATH_NOT_ALLOWED');
    }
    let daemonStatus = 'NOT_REGISTERED';
    let instanceName = null;
    let cliVerified = false;
    try {
      const result = runRemoteControl(['status'], 3500);
      const out = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
      if (result.status === 0 && /Daemon status:/i.test(out)) {
        cliVerified = true;
        daemonStatus = (/registered/i.test(out) && !/not\s+registered/i.test(out)) ? 'REGISTERED' : 'NOT_REGISTERED';
      }
      const instMatch = out.match(/Instance name:\s*([^\r\n]+)/i);
      if (instMatch) instanceName = instMatch[1].trim();
    } catch {
      daemonStatus = 'CLI_UNAVAILABLE';
    }

    const workerScriptVerified = readKeepAwakeScript() === 'VERIFIED';

    const targetKeepAwakePath = typeof keepAwakeStatePath === 'string' && !/^(?:\\\\|\/\/)/.test(keepAwakeStatePath)
      ? keepAwakeStatePath
      : null;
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
    if (targetKeepAwakePath && fileSystem.existsSync(targetKeepAwakePath)) {
      try {
        const parsed = JSON.parse(fileSystem.readFileSync(targetKeepAwakePath, 'utf8'));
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
      } catch {
        // SmartKeepAwake có thể chưa ghi đủ trạng thái. Giữ kết quả chưa xác minh cho lần đọc này.
      }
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

  /** Ghi quyết định từ thiết bị từ xa đúng một lần theo idempotencyKey và loại mục tiêu.
   * @param token Token phiên.
   * @param options Loại/ID mục tiêu, revision, mã phê duyệt, quyết định và thiết bị gửi.
   * @returns Kết quả xử lý đã lưu, request trùng cùng payload được nhận diện lại.
   */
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
          const candidateSlots = parse(taskRow.recommended_slots_json) ?? recommendedSlots(taskRow.task_type);
          if (!Array.isArray(candidateSlots) || candidateSlots.length === 0) {
            return failure(400, 'INVALID_GRANT_PAYLOAD');
          }
          const validatedRemoteSlots = [];
          const approvalTimestampMilliseconds = Date.now();
          for (const candidateSlot of candidateSlots) {
            const validationResult = validateGrantSlot(candidateSlot, {
              approvalTime: approvalTimestampMilliseconds,
              autoFallbackSunset: false,
            });
            if (!validationResult.ok) {
              return rejectSpawn(session, 'REMOTE_APPROVE_GRANT', targetId, validationResult.error, validationResult.status, {
                role: candidateSlot?.role ?? null,
                model: candidateSlot?.model ?? null,
                sourceDevice,
              });
            }
            validatedRemoteSlots.push(validationResult.slot);
          }
          const grantId = randomUUID();
          db.prepare(`
            INSERT INTO assignment_grants (grant_id, task_id, owner_approval_ol_id, slots_json, approved_at)
            VALUES (?, ?, ?, ?, ?)
          `).run(grantId, targetId, ownerApprovalOlId, JSON.stringify(validatedRemoteSlots), timestamp());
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

  /** Chuyển sang workspace còn dùng được, cập nhật lane đang mở và ghi audit.
   * @param token Token phiên.
   * @param targetWorkspace Workspace BUSINESS hoặc PERSONAL.
   * @returns Workspace và slot đang hoạt động, hoặc mã lỗi nếu slot đang cooldown.
   */
  function switchWorkspace(token, targetWorkspace) {
    return authenticatedWrite(token, (session) => {
      if (!['BUSINESS', 'PERSONAL'].includes(targetWorkspace)) return failure(400, 'INVALID_WORKSPACE_TYPE');
      const boundary = evaluateDataBoundaryPolicy({
        dataClassification: getActiveProjectScan()?.dataClassification, targetWorkspace,
      });
      if (!boundary.allowed) return failure(403, boundary.errorCode);
      const target = getWorkspace.get(targetWorkspace);
      if (!available(target)) return failure(409, 'SLOT_IN_COOLDOWN_429');
      activateSlot(target, token);
      reassignOpenLanes(target.slot_id);
      audit('WORKSPACE_SWITCHED', session.username, target.slot_id,
        { fromSlotId: session.activeSlotId, toSlotId: target.slot_id });
      return success({ activeWorkspace: target.workspace_type, activeSlotId: target.slot_id });
    });
  }

  /** Mô phỏng lỗi quota 429, chuyển lane mở sang slot dự phòng và giữ revision.
   * @param token Token phiên.
   * @param options Lane cần theo dõi, nếu bỏ trống thì chọn lane được chuyển cuối cùng.
   * @returns Slot mới cùng các gói tiếp tục, hoặc lỗi khi hết slot khả dụng.
   */
  function simulateQuota429Failover(token, { laneId = null } = {}) {
    return authenticatedWrite(token, (session) => {
      if (laneId !== null && !hasText(laneId)) return failure(400, 'INVALID_LANE_ID');
      const requestedLane = laneId === null ? null : getLane.get(laneId);
      if (laneId !== null && !requestedLane) return failure(404, 'LANE_NOT_FOUND');
      if (requestedLane?.dispatched_generation != null) return failure(409, 'ERR_PHYSICAL_LANE_REQUIRES_BRIDGE');
      const active = db.prepare("SELECT * FROM account_pool WHERE status = 'ACTIVE'").get();
      const fromSlotId = active?.slot_id ?? null;
      const fromWorkspaceType = active?.workspace_type ?? null;
      if (active) {
        db.prepare("UPDATE account_pool SET status = 'COOLDOWN_429', used_pct = 100 WHERE slot_id = ?")
          .run(fromSlotId);
      }
      updateSessionWorkspace(null, token);
      reassignOpenLanes(null);
      const candidates = fromSlotId
        ? db.prepare("SELECT * FROM account_pool WHERE status <> 'COOLDOWN_429' ORDER BY rowid").all()
        : [];
      const classification = getActiveProjectScan()?.dataClassification;
      const blocked = candidates.find((candidate) =>
        !evaluateDataBoundaryPolicy({ dataClassification: classification, targetWorkspace: candidate.workspace_type }).allowed);
      const result = { fromSlotId, fromWorkspaceType, activeWorkspace: 'NONE', activeSlotId: null };
      if (blocked && !candidates.some((candidate) => candidate.workspace_type === 'BUSINESS')) {
        const boundary = evaluateDataBoundaryPolicy({ dataClassification: classification,
          targetWorkspace: blocked.workspace_type });
        audit('CROSS_WORKSPACE_FAILOVER_BLOCKED', session.username, laneId ?? fromSlotId,
          { ...result, blockedTargetSlotIdentifier: blocked.slot_id }, boundary.errorCode);
        return failure(403, boundary.errorCode, result);
      }
      if (candidates.length === 0) {
        audit('ALL_SLOTS_EXHAUSTED', session.username, laneId ?? fromSlotId, result, 'ALL_SLOTS_EXHAUSTED');
        return failure(429, 'ALL_SLOTS_EXHAUSTED', result);
      }
      const quota = evaluateQuotaPolicy({ provider: active.provider.toLowerCase(),
        transport: 'official_cli', planType: null });
      audit('LEGACY_SLOT_QUOTA_ROTATION_BLOCKED', session.username, laneId ?? fromSlotId, result, quota.errorCode);
      return failure(429, quota.errorCode, result);
    });
  }

  /** Đặt lại quota theo workspace chọn, kích hoạt slot BUSINESS và gán lại lane đủ điều kiện mà không đổi trạng thái lane.
   * @param token Token phiên.
   * @param options BUSINESS, PERSONAL hoặc ALL, mặc định là ALL.
   * @returns Workspace BUSINESS đang hoạt động và slot của nó.
   */
  function resetWorkspaceCooldown(token, { workspaceType = 'ALL' } = {}) {
    return authenticatedWrite(token, (session) => {
      if (!['ALL', 'BUSINESS', 'PERSONAL'].includes(workspaceType)) return failure(400, 'INVALID_WORKSPACE_TYPE');
      const reset = db.prepare("UPDATE account_pool SET used_pct = ?, status = 'STANDBY', reset_at = ? WHERE slot_id = ?");
      // Đặt lại quota slot theo workspace được chọn, đồng thời phục hồi slot Business nếu cần; dừng sau slot cuối.
      for (const slot of DEFAULT_ACCOUNT_SLOTS) {
        const shouldRestoreBusiness = slot.workspaceType === 'BUSINESS' && !available(getSlot.get(slot.slotId));
        if (workspaceType === 'ALL' || slot.workspaceType === workspaceType || shouldRestoreBusiness) {
          reset.run(slot.usedPct, slot.resetAt, slot.slotId);
        }
      }
      const business = getWorkspace.get('BUSINESS');
      activateSlot(business, token);
      reassignOpenLanes(business.slot_id);
      audit('WORKSPACE_COOLDOWN_RESET', session.username, business.slot_id, { workspaceType });
      return success({ activeWorkspace: 'BUSINESS', activeSlotId: business.slot_id });
    });
  }

  /** Tạo snapshot Usage từ slot SQLite và probe live, có thể bỏ spawn hoặc giả lập nguồn offline.
   * @param options Chế độ offline, cờ bỏ probe và kết quả probe Codex có sẵn.
   * @returns Dữ liệu Usage cho Antigravity và Codex.
   */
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
      const matchesLiveProbe = liveCodexHasWindows && row.workspace_type === codexProbe.mappedWorkspaceType && row.status !== COOLDOWN;
      let usedPct = row.used_pct;
      let quotaSource = 'SQLITE_ACCOUNT_POOL';
      if (codexOffline) {
        usedPct = null;
        quotaSource = 'SOURCE_OFFLINE';
      } else if (matchesLiveProbe) {
        usedPct = liveCodexUsedPct;
        quotaSource = 'LIVE_CODEX_APP_SERVER';
      }
      return {
        slotId: row.slot_id, provider: row.provider, workspaceType: row.workspace_type,
        label: row.label, modelsDesc: row.models_desc,
        usedPct, quotaSource,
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
    let codexSourceStatus = 'SQLITE_ACCOUNT_POOL';
    if (codexOffline) codexSourceStatus = 'SOURCE_OFFLINE';
    else if (liveCodexHasWindows) codexSourceStatus = 'LIVE';
    const codexView = {
      ...platformView('codex', codexOffline),
      sourceStatus: codexSourceStatus,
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

  /** Chạy CLI reconcile nếu có; nếu không, quét báo cáo trong dataDir và đọc danh sách lane từ SQLite.
   * @param token Token phiên.
   * @returns Kết quả reconcile cùng nguồn đã dùng, hoặc lỗi CLI.
   */
  function runWindowsReconcile(token) {
    const auth = requireAuth(token);
    if (!auth.ok) return auth;
    const script = filePath.join(scriptRoot, 'manage_virtual_branch.mjs');
    if (fileSystem.existsSync(script)) {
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

  /** Kiểm tra Harness từ chối slot chứa model cấm theo chính sách thống nhất, qua CLI hoặc bộ kiểm tra nội bộ.
   * @param token Token phiên.
   * @param options Chế độ fixture cần chạy (mặc định FORBIDDEN_FLASH_MODEL).
   * @returns Kết quả DENIED và mã lỗi đã nhận diện, hoặc lỗi khi kiểm tra thất bại.
   */
  function runWindowsGrantCheck(token, { mode = 'FORBIDDEN_FLASH_MODEL' } = {}) {
    const auth = requireAuth(token);
    if (!auth.ok) return auth;
    if (mode !== 'FORBIDDEN_FLASH_MODEL') return failure(400, 'INVALID_GRANT_CHECK_MODE');
    const script = filePath.join(scriptRoot, 'assignment_grant.mjs');
    const fixture = {
      taskId: 'TASK-HARNESS-GRANT-CHECK',
      phase: 'PHASE_1_DISCOVERY',
      ownerApprovalOlId: 'OL-2026-12-01-A04',
      slots: [{
        slotId: 'slot-check', role: 'RESEARCHER', provider: 'gemini',
        model: 'gemini-3.8-flash', effort: 'high', maxTurns: 1,
      }],
    };
    let error;
    let source;
    if (fileSystem.existsSync(script)) {
      source = 'LOCAL_CLI';
      const tempDir = fileSystem.mkdtempSync(filePath.join(os.tmpdir(), 'agent-harness-grant-'));
      try {
        const specPath = filePath.join(tempDir, 'spec.json');
        fileSystem.writeFileSync(specPath, JSON.stringify(fixture), 'utf8');
        const result = runCli(script, ['issue', specPath], tempDir);
        error = result.stderr?.match(/\bERR_FORBIDDEN_MODEL\b/)?.[0];
        if (!error || result.error || result.status === 0) {
          audit('WINDOWS_GRANT_CHECK', auth.session.username, null,
            { source, exitCode: result.status, processError: result.error?.code ?? null }, 'FAILED');
          return failure(502, 'ERR_WINDOWS_GRANT_CHECK_FAILED', { source });
        }
      } finally {
        fileSystem.rmSync(tempDir, { recursive: true, force: true, maxRetries: 3 });
      }
    } else {
      source = 'STANDALONE_SQLITE_GRANT_CHECK';
      error = validateGrantSlot(fixture.slots[0], { approvalTime: Date.now() }).error;
    }
    audit('REJECTED_PRE_SPAWN', auth.session.username, null,
      { operation: 'WINDOWS_GRANT_CHECK', mode, source, error }, 'REJECTED_PRE_SPAWN');
    return failure(403, error, { decision: 'DENIED', cliStderrCode: error, source });
  }

  /** Đọc audit_events theo thứ tự tạo và chuyển từng hàng thành dữ liệu API. */
  const readAudit = () => db.prepare('SELECT * FROM audit_events ORDER BY rowid').all().map(auditView);

  /** Trả audit log sau khi xác thực token.
   * @param token Token phiên.
   * @returns Danh sách audit event hoặc lỗi xác thực.
   */
  function getAuditLog(token) {
    const auth = requireAuth(token);
    return auth.ok ? success({ auditEvents: readAudit() }) : auth;
  }

  /** Gom trạng thái Harness trong một giao dịch, không gọi probe live cho Usage.
   * @param token Token phiên.
   * @returns Phiên, dự án, task, grant, lane, review, Usage và audit hiện có.
   */
  function getFullHarnessState(token) {
    return withTransaction(() => {
      const auth = requireAuth(token);
      if (!auth.ok) return auth;
      const lanes = db.prepare('SELECT * FROM lanes ORDER BY rowid').all().map((row) => ({
        ...laneView(row), ...orchestration?.readLaneDependencyProjection(row),
      }));
      return success({
        session: auth.session,
        activeWorkspace: auth.session.activeWorkspace,
        activeSlotId: auth.session.activeSlotId,
        allocationPolicy: HARNESS_ALLOCATION_POLICY,
        projects: db.prepare('SELECT * FROM projects ORDER BY rowid').all().map(projectView),
        activeProject: getActiveProjectContext(),
        tasks: db.prepare('SELECT * FROM tasks ORDER BY rowid').all().map(taskView),
        grants: db.prepare('SELECT * FROM assignment_grants WHERE ' + legacyGrants + ' ORDER BY rowid').all().map(grantView),
        lanes,
        messages: db.prepare('SELECT * FROM messages ORDER BY rowid').all().map(messageView),
        verdicts: db.prepare('SELECT * FROM verdicts ORDER BY rowid').all().map(verdictView),
        shadowDiffs: db.prepare('SELECT * FROM shadow_diffs ORDER BY rowid DESC').all().map(shadowDiffView),
        usage: getUsageSnapshot({ skipLiveSpawn: true }),
        contextTiers: [...CONTEXT_TIERS],
        auditEvents: readAudit(),
      });
    });
  }

  /** Trả cùng dữ liệu dự án mà state gửi cho sidebar. */
  function listProjects(token) {
    const ownership = requireOwner(token);
    return ownership.ok
      ? success({ projects: db.prepare('SELECT * FROM projects ORDER BY rowid').all().map(projectView) })
      : ownership;
  }

  /** Chỉ nhận dự án có trong SQLite với mã băm của đường dẫn vật lý. */
  function findProjectForDataClassification(projectIdentifier) {
    return db.prepare('SELECT project_path, data_classification FROM projects').all().find((project) => {
      const physicalRoot = verifyPhysicalProjectRoot(project.project_path);
      return physicalRoot && hashProjectRoot(physicalRoot) === projectIdentifier;
    });
  }

  /** Đọc phân loại hiện hành bằng phiên Owner. */
  function getProjectDataClassification(token, projectIdentifier) {
    const ownership = requireOwner(token);
    if (!ownership.ok) return ownership;
    const project = findProjectForDataClassification(projectIdentifier);
    return project
      ? success({ ['projectId']: projectIdentifier, dataClassification: project.data_classification })
      : failure(404, 'ERROR_PROJECT_NOT_FOUND');
  }

  /** Ghi phân loại và sự kiện audit trong cùng giao dịch. */
  function setProjectDataClassification(token, projectIdentifier, input) {
    const ownership = requireOwner(token);
    if (!ownership.ok) return ownership;
    if (!input || Object.keys(input).length !== 1 ||
      !['STANDARD', 'WORK_CONFIDENTIAL'].includes(input.dataClassification)) {
      return failure(400, 'ERROR_INVALID_DATA_CLASSIFICATION');
    }
    return withTransaction(() => {
      const project = findProjectForDataClassification(projectIdentifier);
      if (!project) return failure(404, 'ERROR_PROJECT_NOT_FOUND');
      db.prepare('UPDATE projects SET data_classification = ? WHERE project_path = ?')
        .run(input.dataClassification, project.project_path);
      audit('PROJECT_DATA_CLASSIFICATION_UPDATED', ownership.session.username, projectIdentifier,
        { dataClassification: input.dataClassification });
      return success({ ['projectId']: projectIdentifier, dataClassification: input.dataClassification });
    });
  }

  let orchestration;
  try {
    if (policy) orchestration = createOrchestration({
      db, repoRoot: canonicalRepoRoot, getActiveProjectRoot, dataDir, m32, policy,
      getSession: { get: readAuthorizedStoredSession }, getTask, audit,
      resolveWorkerInstructionBrief, createTaskInTransaction,
    });
  } catch (error) {
    closeDb();
    throw error;
  }
  let closing;
  /** Ngừng nhận việc mới, đợi runtime đóng rồi đóng SQLite, cache Promise để gọi lặp an toàn.
   * @returns Promise đóng runtime và database, hoặc kết quả đóng database khi không có runtime.
   */
  function close() {
    if (!orchestration) return closeDb();
    // Ngắt SSE và ngừng nhận việc mới trước khi đợi runtime. Giữ DB mở để các tác vụ đang chạy ghi kết quả cuối.
    orchestration.beginClose();
    closing ??= orchestration.close().finally(closeDb);
    return closing;
  }

  /** Chuyển yêu cầu doctor hoặc thao tác điều phối đến nơi xử lý phù hợp.
   * @param operation Tên thao tác, doctor chạy được cả khi runtime tắt.
   * @param token Token phiên.
   * @param input Dữ liệu yêu cầu.
   * @param response Phản hồi HTTP được runtime dùng khi cần.
   * @returns Kết quả doctor, lỗi thiếu cấu hình hoặc kết quả runtime.
   */
  function orchestrationRequest(operation, token, input, response) {
    if (operation === 'doctor') {
      const authorization = requireOwner(token);
      if (!authorization.ok) return authorization;
      return runStartupDoctor({ projectRoot: getActiveProjectRoot(), dataDir, executables: m32?.executables })
        .then((diagnostics) => success(diagnostics));
    }
    return invokeOrchestration('request', token, input, response, operation);
  }

  /** Đổi Bearer thành khóa nội bộ đã xác thực trước khi chuyển HTTP, SSE hay chat vào runtime. */
  function invokeOrchestration(method, token, input, response, operation) {
    if (!orchestration) return failure(503, 'ERR_M32_NOT_CONFIGURED');
    const authenticated = readAuthenticatedSession(token);
    if (!authenticated) return failure(401, 'UNAUTHORIZED');
    if (authenticated.row.role !== 'OWNER') return failure(403, 'ERR_OWNER_REQUIRED');
    const sessionKey = authenticated.row.token;
    return method === 'request' ? orchestration.request(operation, sessionKey, input, response)
      : orchestration[method](sessionKey, input, response);
  }

  /** Đọc history chat khi Bearer còn hợp lệ; runtime tự kiểm Owner, project và task đã đăng ký. */
  function getChatHistory(token, input) {
    return invokeOrchestration('getChatHistory', token, input);
  }

  /** Lấy trang diff của lane sau khi runtime xác minh quyền Owner, project và revision đã lưu. */
  function getLaneDiff(token, input) {
    return invokeOrchestration('getLaneDiff', token, input);
  }

  /** Chuyển yêu cầu hoàn tác Owner tới runtime để khóa project và kiểm receipt. */
  function rollbackLane(token, input) {
    return invokeOrchestration('rollbackLane', token, input);
  }

  /** Tạo preview Rewind sau khi runtime xác thực Owner, project và task. */
  function previewChatRewind(token, input) {
    return invokeOrchestration('previewChatRewind', token, input);
  }

  /** Ẩn suffix hội thoại bằng retirement ID sau khi runtime xác thực preview và request. */
  function rewindChatConversation(token, input) {
    return invokeOrchestration('rewindChatConversation', token, input);
  }

  /** Nén các tin nhắn cũ trong phiên hội thoại và trả xác nhận revision từ máy chủ. */
  function compactChatConversation(token, input) {
    return invokeOrchestration('compactChatConversation', token, input);
  }

  /** Mở SSE chat theo project/task mà không đổi binding project của phiên Owner. */
  function streamChatEvents(token, input, response) {
    return invokeOrchestration('streamChatEvents', token, input, response);
  }

  /** Xác thực project và task trước khi controller đọc body ảnh. */
  /** Chuyển yêu cầu gợi ý tên tệp sang runtime để xác thực project và quét có giới hạn. */
  function listProjectFiles(token, input) {
    return invokeOrchestration('listProjectFiles', token, input);
  }

  function authorizeChatAttachmentUpload(token, input) {
    return invokeOrchestration('authorizeChatAttachmentUpload', token, input);
  }

  /** Lưu ảnh chat theo project và task đã được runtime xác thực. */
  function createChatAttachment(token, input) {
    return invokeOrchestration('createChatAttachment', token, input);
  }

  /** Đọc bytes ảnh chat sau khi runtime xác thực quyền trên đúng project và task. */
  function getChatAttachment(token, input) {
    return invokeOrchestration('getChatAttachment', token, input);
  }

  /** Gửi lượt chat đã kiểm mode, profile và quyền project trong runtime. */
  function sendChatMessage(token, input) {
    return invokeOrchestration('sendChatMessage', token, input);
  }

  /** Chuyển yêu cầu bàn giao của Điều phối viên vào runtime đã gắn với dự án. */
  function resumeChatMessage(token, input) {
    return invokeOrchestration('resumeChatMessage', token, input);
  }

  /** Dừng run chat gắn với đúng project/task sau khi kiểm Owner Bearer. */
  function stopChatRun(token, input) {
    return invokeOrchestration('stopChatRun', token, input);
  }

  const agentNames = {
    codex: 'OpenAI Codex CLI (GPT-6.2)',
    antigravity: 'Google Antigravity (Gemini 4)',
    claude: 'Anthropic Claude Code',
  };
  /** Chỉ giữ hai cửa sổ quota 5h và 7d để trả về giao diện. */
  const windowsView = (windows) => ({ '5h': windows?.['5h'] ?? null, '7d': windows?.['7d'] ?? null });
  /** Tính phần trăm đã dùng từ cửa sổ còn ít quota nhất, hoặc null nếu không có số hợp lệ. */
  const usedPct = (windows) => {
    const values = Object.values(windows).map((window) => window?.remainingPct)
      .filter((remaining) => Number.isFinite(remaining) && remaining >= 0 && remaining <= 100);
    return values.length ? 100 - Math.min(...values) : null;
  };
  let agyProbeCache;
  let agyProbeExpires = 0;
  let agyProbeInFlight;
  /** Lấy quota Antigravity và cache kết quả 60 giây; forceRefresh bỏ cache nhưng vẫn dùng probe đang chạy nếu có.
   * @param forceRefresh Bỏ số liệu đã lưu. Nếu đang có lượt kiểm tra, dùng chung kết quả của lượt đó.
   * @returns Dữ liệu quota, hoặc null khi không có executable hay probe lỗi.
   */
  async function defaultAgyUsage(forceRefresh) {
    if (!forceRefresh && Date.now() < agyProbeExpires) return agyProbeCache;
    agyProbeInFlight ??= (async () => {
      const executable = resolveNativeTool('agy', m32?.executables?.agy);
      const authDir = m32?.defaultAgyAuthDir ?? filePath.join(os.homedir(), '.gemini', 'antigravity-cli');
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

  /** Owner dò tài khoản CLI và profile đã đăng ký rồi chuẩn hóa về danh sách Usage chung.
   * @param token Token phiên Owner.
   * @param options Cờ forceRefresh cho probe và profile.
   * @returns Danh sách agent, profile đăng ký và tài khoản phát hiện trên máy.
   * @throws Ném tiếp lỗi nếu probe do cấu hình cung cấp bị từ chối.
   */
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
    const profiles = await orchestration?.listRegisteredProfiles({ forceRefresh, refreshCapabilities: forceRefresh }) ?? [];
    const current = requireOwner(token);
    if (!current.ok) return current;

    const codexWindows = {};
    // Chuyển hai cửa sổ quota Codex thành khóa 5h/7d sau khi kiểm tra dữ liệu; dừng khi xét xong cả hai cửa sổ.
    for (const window of [codex?.primaryWindow, codex?.secondaryWindow]) {
      const durationMinutes = window?.windowDurationMins;
      let key;
      if (durationMinutes === 5 * 60) key = '5h';
      else if (durationMinutes === 7 * 24 * 60) key = '7d';
      if (!codex?.liveVerified || !key || !Number.isFinite(window.usedPct) || window.usedPct < 0 || window.usedPct > 100) continue;
      codexWindows[key] = { remainingPct: 100 - window.usedPct, resetAtUtc: window.resetsAtIso ?? null };
    }
    const claudeInstalled = Boolean(resolveNativeTool('claude', m32?.executables?.claude));
    /** Tạo bản ghi tài khoản cục bộ với tên agent, nguồn và các trường quota truyền vào. */
    const localAccount = (provider, fields) => ({
      accountKey: 'local-' + provider, provider, agentName: agentNames[provider], source: 'LOCAL_CLI_DEFAULT',
      supportsFastMode: provider === 'codex', ...fields,
    });
    /** Đọc email khai báo tùy chọn từ tệp metadata không nhạy cảm của Antigravity (không bao giờ đụng tệp OAuth). */
    function readDeclaredAntigravityEmail(homeDirectory) {
      try {
        const metadataPath = filePath.join(homeDirectory, '.gemini', 'antigravity', 'account_metadata.json');
        const metadataStatus = fileSystem.lstatSync(metadataPath);
        if (metadataStatus.isSymbolicLink() || !metadataStatus.isFile() || metadataStatus.size <= 0 || metadataStatus.size > 8192) {
          return null;
        }
        const payload = JSON.parse(fileSystem.readFileSync(metadataPath, 'utf8'));
        return typeof payload?.email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(payload.email.trim())
          ? payload.email.trim()
          : null;
      } catch {
        return null;
      }
    }
    const nativeAntigravityProfile = profiles.find((profile) => profile.profileId === 'antigravity-windows-local');
    const antigravityAccountEmail = readDeclaredAntigravityEmail(os.homedir());
    const codexEmailHash = typeof codex?.accountEmail === 'string' && codex.accountEmail.includes('@')
      ? createHash('sha256').update(codex.accountEmail.trim().toLowerCase()).digest('hex')
      : null;
    const liveCodex = localAccount('codex', {
      workspaceName: codex?.workspaceName ?? null, workspaceType: codex?.mappedWorkspaceType ?? 'UNKNOWN',
      accountEmail: codex?.accountEmail ?? null, emailMasked: codex?.emailMasked ?? null,
      status: codex?.liveVerified ? 'LIVE' : 'UNKNOWN',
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
        workspaceName: nativeAntigravityProfile?.displayLabel || 'Antigravity Windows (agy.exe)',
        workspaceType: 'PERSONAL',
        accountEmail: antigravityAccountEmail,
        status: antigravity?.probeStatus ?? 'UNKNOWN',
        windows: windowsView(antigravity?.probeStatus === 'LIVE' ? antigravity.windows : null),
      }),
      localAccount('claude', {
        installed: claudeInstalled, status: claudeInstalled ? 'INSTALLED' : 'NOT_INSTALLED', windows: windowsView(),
      }),
    ].map((account) => ({ ...account, usedPct: usedPct(account.windows) }));
    const registeredProfiles = profiles.map(({ usageSnapshot, ...profile }) => {
      const windows = windowsView(usageSnapshot?.probeStatus === 'LIVE' ? usageSnapshot.windows : null);
      const matchedCodexEmail = profile.provider === 'codex' && codexEmailHash && usageSnapshot?.emailHash === codexEmailHash
        ? codex.accountEmail
        : null;
      const matchedAntigravityEmail = profile.profileId === 'antigravity-windows-local' ? antigravityAccountEmail : null;
      return orchestration.attachAntigravityOwnerMetadata({
        ...profile, usageSnapshot, windows, usedPct: usedPct(windows), accountKey: profile.profileId,
        accountEmail: profile.accountEmail ?? matchedCodexEmail ?? matchedAntigravityEmail ?? null,
        agentName: policy.providers[profile.provider]?.displayName ?? profile.provider,
        supportsFastMode: profile.provider === 'codex', source: 'REGISTERED_PROFILE',
      });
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
    login, prepareRemoteLogin, logout, listRemoteTokens, revokeRemoteToken, revokeRemoteSessions,
    requireAuth, requireOwner, createTask, deleteSessionTask,
    createVoiceTicketDraft, confirmVoiceTicketDraft, discardVoiceTicketDraft,
    approveGrant, evaluateCircuitBreaker, dispatchLane, sendMessage, mutateLaneDiff,
    recordVerdict, integrateLane, recordRemediationAttempt, getRemediationLedger, ingestTimeline, getTaskTimeline,
    createShadowDiff, getShadowDiffs, adjudicateShadowDiff,
    getRemoteControlStatus, controlRemoteDaemon, controlKeepAwake, getPendingRemoteApprovals, submitRemoteApproval,
    switchWorkspace, simulateQuota429Failover, resetWorkspaceCooldown,
    getUsageSnapshot, runWindowsReconcile, runWindowsGrantCheck, getFullHarnessState, getAuditLog,
    getActiveProjectScan: getActiveProjectContext,
     getMergedRulesAndSkills, openProject, listProjects, getProjectDataClassification, setProjectDataClassification,
     close, orchestrationRequest, getChatHistory, getLaneDiff, rollbackLane, streamChatEvents,
    listProjectFiles,
    authorizeChatAttachmentUpload, createChatAttachment, getChatAttachment,
    previewChatRewind, rewindChatConversation, compactChatConversation, sendChatMessage, resumeChatMessage, stopChatRun, discoverLocalCliAccounts,
    /** Ngừng nhận việc mới từ runtime nếu engine đang được bật. */
    beginClose: () => orchestration?.beginClose(), orchestrationSignals: orchestration?.signals,
    /** Thông báo danh sách phê duyệt đã đổi sau khi giao dịch ghi thành công. */
    publishApprovalChange: () => orchestration?.publishApprovalChange(),
  };
}

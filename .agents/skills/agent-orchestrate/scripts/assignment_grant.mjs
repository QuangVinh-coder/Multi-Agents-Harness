#!/usr/bin/env node
/** Kiểm bảng phân công đã được Owner duyệt và theo dõi số lượt còn lại của mỗi slot. */

import fileSystem from "node:fs";
import filePath from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { createRemediationAttemptLedger, executeCrossStoreLedgerSync, MAXIMUM_DISTINCT_REMEDIATION_STRATEGIES,
  reconcileCrossStoreLedger } from "../../../../Tools/AgentHarness/src/core/remediation_attempt_ledger.mjs";

export const ARGON_SUNSET_ISO = "2026-11-30T00:00:00+07:00";
export const ARGON_SUNSET_MS = Date.parse(ARGON_SUNSET_ISO);

const OL_ID_RE = /^OL-\d{4}-\d{2}-\d{2}-[A-Z]\d{2}$/;
const X23_APPROVAL_ID = "OL-2026-11-28-X23";
const GRANT_DIR_REL = "agents/branches/.control/grants";
const GRANT_LOCK_TIMEOUT_MS = 5000;
const STALE_GRANT_LOCK_MS = 30_000;
const GRANT_LOCK_POLL_MS = 15;
const MODEL_POLICY_PATH = filePath.resolve(
  filePath.dirname(fileURLToPath(import.meta.url)),
  "../../../config/model-policy.json"
);

const ALLOWED_ROLES = new Set([
  "ORCHESTRATOR",
  "PLANNER",
  "RESEARCHER",
  "MAINTAINER",
  "BA",
  "ARCHITECT",
  "LEAD",
  "QA_LEAD",
  "EXECUTOR",
  "COMMENTER",
  "TESTER",
  "REVIEWER",
  "CTO",
]);

/** Dừng xử lý với mã thoát 2 khi điều kiện kiểm tra không đạt. */
function requireRule(condition, message) {
  if (!condition) {
    const err = new Error(message);
    err.exitCode = 2;
    throw err;
  }
}


/** Đối chiếu quota từng cửa sổ và bảo vệ nguồn QA độc lập trước khi dùng slot. */
export function verifyDispatchReadiness({ windows, floorPct = 20, estimatedTurnReservePct = 4,
  weeklyFloorPct = 10, role, slotId, actorId, accountId, authorLineage = [] } = {}) {
  const tester = ["TESTER", "QA", "S4"].includes(String(role ?? "").toUpperCase()) || /(?:^|-)s4(?:-|$)/iu.test(slotId ?? "");
  const identity = actorId ?? accountId;
  if (tester && identity && authorLineage.some((author) => String(author).toLowerCase() === String(identity).toLowerCase())) {
    return { allowed: false, status: "BLOCKED", reasonCode: "ERR_AUTHOR_LINEAGE_REVIEW_FORBIDDEN" };
  }
  const validPercentage = (value) => Number.isFinite(value) && value >= 0 && value <= 100;
  const entries = Array.isArray(windows) ? windows.map((window) => [window?.windowKey ?? window?.kind, window])
    : Object.entries(windows ?? {});
  const measured = entries.filter(([windowName]) => ["5h", "7d", "weekly"].includes(windowName));
  const wait = (blockingWindow) => ({ allowed: false, status: "WAIT_RESOURCE",
    reasonCode: "ERR_QUOTA_FLOOR_PROTECTED", blockingWindow });
  if (!measured.length || (tester && authorLineage.length > 0 && !identity)) return wait(null);
  // Kiểm số dư dự kiến theo từng cửa sổ. QA giữ sàn tuần lớn hơn 10 phần trăm.
  for (const [windowName, reading] of measured) {
    const weekly = windowName !== "5h";
    const remaining = typeof reading === "number" ? reading : reading?.remainingPct ?? reading?.remainingPercentage;
    const floor = reading?.floorPct ?? (weekly ? weeklyFloorPct : floorPct);
    const reserve = reading?.estimatedTurnReservePct ?? estimatedTurnReservePct;
    if (![remaining, floor, reserve].every(validPercentage) || remaining - reserve < floor ||
        (weekly && remaining <= 10) || (tester && weekly && remaining - reserve <= 10)) return wait(windowName);
  }
  return { allowed: true, status: "QUOTA_OK", reasonCode: null, blockingWindow: null };
}

const loadGovernanceModule = createRequire(import.meta.url);

/** Dùng cùng dấu niêm phong với launcher Wave 0 để mọi đường cấp Grant có kết quả giống nhau. */
export function verifyBootstrapGovernanceSeal(projectRootDirectory, options = {}) {
  if (typeof projectRootDirectory === "object") {
    options = projectRootDirectory;
    projectRootDirectory = options.rootDirectory ?? options.rootDir;
  }
  const governance = loadGovernanceModule("./gemini_turn.mjs");
  const result = governance.verifyBootstrapGovernanceSeal(projectRootDirectory, {
    ...options,
    taskIdentifier: options.taskIdentifier ?? options.taskId,
    bootstrapRequested: options.bootstrapRequested === true || options.bootstrapMode === true,
    expectedBusinessGraphSha256: options.expectedBusinessGraphSha256 ?? options.businessGraphSha256,
  });
  return result;
}

export { PRE_H1_BOOTSTRAP_SUBTICKETS } from "./gemini_turn.mjs";

const reformGovernanceTicket = /^reform-(?:h[12]-|w[23]-)/iu;

/** Xác minh Plan và khoá byte đồ thị khi cấp grant sau H1. */
function resolveGrantGovernance(projectRootDirectory, specification) {
  const taskIdentifier = specification.taskId;
  const graphPath = filePath.join(projectRootDirectory, "docs", "architecture", "business-graph.json");
  const bootstrapRequested = specification.bootstrapRequested === true || specification.bootstrapMode === true ||
    specification.businessGraphSha256 === "BOOTSTRAP_PRE_H1";
  if (bootstrapRequested) {
    const bootstrap = verifyBootstrapGovernanceSeal(projectRootDirectory, { taskIdentifier, bootstrapRequested });
    return { contractRevision: "v1", businessGraphSha256: bootstrap.businessGraphSha256 };
  }

  let hasGovernanceAnchor = false;
  try {
    verifyBootstrapGovernanceSeal(projectRootDirectory, { taskIdentifier: "reform-w1-lane1b", bootstrapRequested: true });
  } catch (error) {
    if (error.code !== "ERR_BOOTSTRAP_PERMANENTLY_SEALED") throw error;
    hasGovernanceAnchor = true;
  }
  if (!hasGovernanceAnchor && !specification.enforcePostH1Governance && !specification.planPath &&
      specification.verifyPlan !== true && !specification.businessGraphSha256 &&
      !reformGovernanceTicket.test(taskIdentifier ?? "")) return {};

  const graphStatus = fileSystem.lstatSync(graphPath, { throwIfNoEntry: false });
  const expectedBusinessGraphSha256 = specification.businessGraphSha256 ??
    (graphStatus?.isFile() && createHash("sha256").update(fileSystem.readFileSync(graphPath)).digest("hex"));
  const binding = verifyBootstrapGovernanceSeal(projectRootDirectory, { taskIdentifier, expectedBusinessGraphSha256 });
  const architecture = loadGovernanceModule("../../../../Tools/AIControlPlane/build_architecture_graph.mjs");
  let verified;
  if (typeof architecture.verifyPlanCompleteness === "function") {
    requireRule(Boolean(specification.planPath), "ERR_PLAN_VERIFICATION_REQUIRED: Thiếu đường dẫn Plan.");
    verified = architecture.verifyPlanCompleteness(projectRootDirectory, specification.planPath, {
      plannedFiles: specification.allowedFiles ?? specification.plannedFiles,
    });
    requireRule(verified && typeof verified.then !== "function" && verified.ok !== false && verified.verified !== false &&
      !(verified.errors?.length), verified?.errorCode ?? verified?.errors?.[0]?.code ?? "ERR_PLAN_VERIFICATION_REQUIRED");
    requireRule(!verified.businessGraphSha256 || verified.businessGraphSha256 === binding.businessGraphSha256,
      "ERR_BUSINESS_GRAPH_DRIFT: Kết quả Plan không khớp SHA-256 của Business Graph.");
  } else {
    requireRule(false, "ERR_PLAN_VERIFICATION_REQUIRED: Lane 1A chưa cung cấp verifyPlanCompleteness.");
  }
  return { contractRevision: "v1", businessGraphSha256: binding.businessGraphSha256,
    coveredReqIds: verified.coveredReqIds ?? [], preservedReqIds: verified.preservedReqIds ?? [] };
}

/** Đọc sổ finding dưới khoá grant và chỉ mở lượt sắp sửa sau khi đối chiếu chiến lược cùng checkpoint. */
function prepareFindingRemediation(projectRootDirectory, grant, options) {
  if (!options.findingId) return null;
  requireRule(typeof options.attemptId === "string" && options.attemptId.trim(), "ERR_REMEDIATION_CAP: Thiếu mã lượt sửa.");
  const ledgerPath = filePath.join(projectRootDirectory, "agents", "branches", ".control", "ledger",
    createHash("sha256").update(grant.taskId).digest("hex") + ".json");
  const ledger = createRemediationAttemptLedger({ ledgerFilePath: ledgerPath, taskIdentifier: grant.taskId });
  const snapshot = options.database ? reconcileCrossStoreLedger({ ledgerFilePath: ledgerPath, database: options.database,
    taskIdentifier: grant.taskId, projectId: options.projectId, laneId: options.laneId }) : ledger.getSnapshot();
  const fingerprint = snapshot.findingFingerprintByAlias[options.findingId] ?? options.findingId;
  const finding = Object.hasOwn(snapshot.findingsByFingerprint, fingerprint) && snapshot.findingsByFingerprint[fingerprint];
  requireRule(finding, "ERROR_FINDING_NOT_FOUND: Grant sửa QA cần finding đã ghi.");
  const attempts = finding.distinctStrategies;
  const strategy = attempts.find((entry) => entry.attemptIdentifier === options.remediationAttemptId);
  requireRule(strategy?.outcome === "REGISTERED" && attempts.length <= MAXIMUM_DISTINCT_REMEDIATION_STRATEGIES &&
    !finding.tradeoffConflict && !grant.tradeoffConflict,
    "ERR_REMEDIATION_CAP: Cần chiến lược đã đăng ký, còn trong trần và chưa có xung đột.");
  const consumedStrategies = grant.consumedRemediationStrategies ?? [];
  const consumed = consumedStrategies.find((entry) => entry.attemptIdentifier === strategy.attemptIdentifier);
  requireRule(!consumed || (options.attemptId && consumed.attemptId === options.attemptId),
    "ERROR_DUPLICATE_REMEDIATION_STRATEGY: Chiến lược đã dùng cho lượt khác.");
  const needsCheckpoint = attempts.length > 2 || finding.consecutiveQaFails >= 2 ||
    grant.escalationLocked || grant.consecutiveQaFails >= 2;
  if (!needsCheckpoint) return { ledger, ledgerPath, finding, strategy, consumed, checkpoint: null };
  const checkpoint = finding.rootCauseAnalysisCheckpoints.find((entry) => entry.rcaCheckpointId === options.rcaCheckpointId);
  requireRule(checkpoint?.rootCauseSummary && checkpoint.evidenceReference &&
    (!checkpoint.consumedByGrantId || (checkpoint.consumedByGrantId === grant.grantId &&
      (checkpoint.consumedByAttemptId === strategy.attemptIdentifier || consumed))),
    "ERROR_RCA_CHECKPOINT_ALREADY_CONSUMED: Cần checkpoint hợp lệ chưa tiêu cho lượt sửa.");
  return { ledger, ledgerPath, finding, strategy, checkpoint, consumed };
}

/** Ghi việc tiêu checkpoint trước khi cộng lượt, với định danh ổn định cho lần xử lý lại. */
function consumeFindingRemediation(grant, prepared, options) {
  if (!prepared || prepared.consumed) return;
  const { finding, strategy, checkpoint, ledger, ledgerPath } = prepared;
  if (checkpoint) {
    if (options.database) {
      const eventId = createHash("sha256").update(JSON.stringify([checkpoint.rcaCheckpointId, grant.grantId])).digest("hex");
      executeCrossStoreLedgerSync({ ledgerFilePath: ledgerPath, database: options.database, taskIdentifier: grant.taskId,
        projectId: options.projectId, laneId: options.laneId, event: { eventId, kind: "RCA_CHECKPOINT_CONSUMED",
          findingFingerprint: finding.canonicalFingerprint, findingId: finding.findingId,
          outcome: "CONSUMED", rcaCheckpointId: checkpoint.rcaCheckpointId,
          attemptIdentifier: strategy.attemptIdentifier, consumedByGrantId: grant.grantId } });
    } else {
      ledger.consumeRootCauseAnalysisCheckpoint({ findingId: finding.findingId,
        rcaCheckpointId: checkpoint.rcaCheckpointId, grantId: grant.grantId, attemptIdentifier: strategy.attemptIdentifier });
    }
  }
  grant.consumedRemediationStrategies ??= [];
  grant.consumedRemediationStrategies.push({ attemptIdentifier: strategy.attemptIdentifier, attemptId: options.attemptId,
    rcaCheckpointId: checkpoint?.rcaCheckpointId ?? null });
}

/** Kiểm tra Argon đã tới mốc ngừng hỗ trợ. Khi bỏ tham số, ưu tiên HARNESS_NOW_ISO rồi mới dùng giờ hệ thống. */
export function isArgonRetired(nowIso = process.env.HARNESS_NOW_ISO) {
  const nowMs = nowIso ? Date.parse(nowIso) : Date.now();
  requireRule(!Number.isNaN(nowMs), `Mốc thời gian không hợp lệ: ${nowIso}`);
  return nowMs >= ARGON_SUNSET_MS;
}

/** Trả model Argon đã chọn và tự chuyển sang Neon nếu được cho phép sau ngày ngừng hỗ trợ.
 * @param {string} modelLabel Tên model trong slot.
 * @param {string} effort Mức effort của model.
 * @param {boolean} autoFallback Cho phép tự chuyển model khi Argon hết hạn.
 * @param {string} nowIso Mốc ISO dùng để kiểm tra thời hạn.
 * @returns {{model: string, effort: string, autoFallbackFrom: string|null}} Model và effort cần dùng.
 * @throws Khi mốc thời gian sai hoặc Argon đã hết hạn mà không cho phép tự chuyển.
 */
export function resolveArgonModel(
  modelLabel,
  effort,
  autoFallback = false,
  nowIso = process.env.HARNESS_NOW_ISO
) {
  if (!/argon/i.test(String(modelLabel || ""))) {
    return { model: modelLabel, effort, autoFallbackFrom: null };
  }
  if (!isArgonRetired(nowIso)) {
    return { model: modelLabel, effort, autoFallbackFrom: null };
  }
  if (autoFallback) {
    return {
      model: "Gemini 4 Neon (XHigh)",
      effort: "xhigh",
      autoFallbackFrom: modelLabel,
    };
  }
  requireRule(
    false,
    `ARGON_SUNSET_EXPIRED: Model "${modelLabel}" đã tới hạn ngừng hỗ trợ từ ${ARGON_SUNSET_ISO} (OL-2026-11-26-A06). Hãy chuyển sang "Gemini 4 Neon (XHigh)" hoặc dùng cờ --auto-fallback-sunset.`
  );
}

const ALLOWED_THREAT_TIERS = new Set(["TIER_A", "TIER_B", "TIER_C"]);

/** Chuẩn hóa tên provider và đổi bí danh antigravity thành gemini. */
function normalizeProvider(raw) {
  const p = String(raw || "").trim().toLowerCase();
  if (p === "antigravity") return "gemini";
  return p;
}

/** Chạy hàm được truyền vào khi giữ khóa grant rồi xóa khóa sau khi hàm kết thúc.
 * @param {string} grantPath Đường dẫn tệp grant cần khóa.
 * @param {Function} fn Thao tác đọc hoặc ghi grant.
 * @returns {*} Kết quả của hàm được truyền vào.
 * @throws Khi không lấy được khóa trong thời hạn hoặc thao tác bên trong thất bại.
 */
function withGrantLock(grantPath, fn) {
  const lockPath = `${grantPath}.lock`;
  fileSystem.mkdirSync(filePath.dirname(grantPath), { recursive: true });
  const deadline = Date.now() + GRANT_LOCK_TIMEOUT_MS;
  let lockHandle = null;
  while (lockHandle === null) {
    try {
      // Chế độ wx chỉ tạo tệp khi chưa có khóa để hai lượt dùng cùng grant không ghi đè số lượt của nhau.
      lockHandle = fileSystem.openSync(lockPath, "wx", 0o600);
    } catch (error) {
      if (!error || error.code !== "EEXIST") throw error;
      try {
        const lockInfo = fileSystem.statSync(lockPath);
        if (Date.now() - lockInfo.mtimeMs > STALE_GRANT_LOCK_MS) {
          fileSystem.rmSync(lockPath, { force: true });
          continue;
        }
      } catch {
        // Khóa có thể vừa được tiến trình khác xóa. Thử mở lại cho đến khi hết thời gian chờ.
      }
      if (Date.now() > deadline) {
        requireRule(false, "ERR_GRANT_LOCK_TIMEOUT: Không lấy được khóa nguyên tử trên file Assignment Grant.");
      }
      const nextPollAt = Date.now() + GRANT_LOCK_POLL_MS;
      while (Date.now() < nextPollAt) {
        // Giữ khoảng cách giữa hai lần thử mở tệp khóa đồng bộ.
      }
    }
  }
  try {
    return fn();
  } finally {
    try {
      fileSystem.closeSync(lockHandle);
    } catch {
      // Vẫn thử xóa tệp khóa để lượt sau có thể tiếp tục.
    }
    fileSystem.rmSync(lockPath, { force: true });
  }
}
/** Đưa tên model về dạng chữ thường, bỏ ngoặc và nối các từ bằng dấu gạch ngang. */
function normalizeModelKey(model) {
  return String(model || "")
    .trim()
    .toLowerCase()
    .replace(/[()]/g, "")
    .replace(/\s+/g, "-");
}

function readModelPolicy() {
  return JSON.parse(fileSystem.readFileSync(MODEL_POLICY_PATH, "utf8"));
}

// Chỉ mở ngoại lệ khi cả mã Owner và task khớp policy đã lưu.
function ticketPolicyForSpec(rawSpec) {
  let modelPolicy;
  try {
    modelPolicy = readModelPolicy();
  } catch (error) {
    if (error?.code === "ENOENT" && rawSpec.ownerApprovalOlId !== X23_APPROVAL_ID) return null;
    throw error;
  }
  const configuredTickets = Object.values(modelPolicy.assignmentTicketPolicies || {});
  const ticket = configuredTickets.find(
    (candidate) => candidate.approvalId === rawSpec.ownerApprovalOlId
  ) || null;
  if (ticket) {
    const bundle = ticket.taskBundles[rawSpec.taskId];
    requireRule(
      bundle,
      `ERR_TICKET_TASK_MISMATCH: Task "${rawSpec.taskId}" is not listed in the X23 policy.`
    );
    requireRule(
      rawSpec.phase === bundle.phase,
      `ERR_TICKET_PHASE_MISMATCH: Task "${rawSpec.taskId}" requires phase "${bundle.phase}".`
    );
  } else {
    requireRule(
      !configuredTickets.some((candidate) => candidate.taskBundles?.[rawSpec.taskId]),
      `ERR_TICKET_APPROVAL_MISMATCH: Task "${rawSpec.taskId}" requires its configured X23 approval.`
    );
  }
  return ticket;
}

// Đối chiếu policy đã lưu với cấu hình hiện hành trước khi tin vào marker Fast.
function ticketPolicyForGrant(grant) {
  let modelPolicy;
  try {
    modelPolicy = readModelPolicy();
  } catch (error) {
    if (
      error?.code === "ENOENT" &&
      !grant.ticketPolicy &&
      grant.ownerApprovalOlId !== X23_APPROVAL_ID
    ) return null;
    throw error;
  }
  if (!grant.ticketPolicy) {
    const missingSnapshot = Object.values(modelPolicy.assignmentTicketPolicies || {}).some(
      (ticket) =>
        ticket.approvalId === grant.ownerApprovalOlId ||
        ticket.taskBundles?.[grant.taskId]
    );
    requireRule(
      !missingSnapshot,
      `ERR_TICKET_POLICY_MISSING: X23 grant for task "${grant.taskId}" has no persisted ticket policy.`
    );
    return null;
  }
  const configured = Object.values(modelPolicy.assignmentTicketPolicies || {}).find(
    (ticket) => ticket.policyId === grant.ticketPolicy.policyId
  );
  requireRule(
    configured &&
      JSON.stringify(configured) === JSON.stringify(grant.ticketPolicy) &&
      grant.ownerApprovalOlId === configured.approvalId &&
      typeof grant.grantId === "string" && grant.grantId.trim().length > 0 &&
      configured.taskBundles?.[grant.taskId] &&
      grant.phase === configured.taskBundles[grant.taskId].phase,
    `ERR_TICKET_POLICY_MISMATCH: Ticket policy for task "${grant.taskId}" does not match model-policy.json.`
  );
  return configured;
}

// Đảm bảo grant không thể tạo thêm lượt bằng metadata âm, lẻ hoặc vượt giới hạn đã duyệt.
function validateBudgetMetadata(rawSlot, maxTurnsCap = null) {
  const maxTurns = Number(rawSlot.maxTurns ?? 1);
  const consumedTurns = Number(rawSlot.consumedTurns ?? 0);
  requireRule(
    Number.isSafeInteger(maxTurns) && maxTurns >= 1,
    `ERR_GRANT_BUDGET_INVALID: maxTurns must be a positive safe integer for slot "${rawSlot.slotId}".`
  );
  requireRule(
    Number.isSafeInteger(consumedTurns) && consumedTurns >= 0 && consumedTurns <= maxTurns,
    `ERR_GRANT_BUDGET_INVALID: consumedTurns must be between zero and maxTurns for slot "${rawSlot.slotId}".`
  );
  if (maxTurnsCap !== null) {
    requireRule(
      Number.isSafeInteger(maxTurnsCap) && maxTurns <= maxTurnsCap,
      `ERR_TICKET_BUDGET_EXCEEDED: maxTurns exceeds the approved cap for slot "${rawSlot.slotId}".`
    );
  }
  return { ...rawSlot, maxTurns, consumedTurns };
}

/** Kiểm tra slot theo vai trò và chính sách model, rồi trả về bản đã chuẩn hóa.
 * @param {object} rawSlot Slot cần kiểm tra.
 * @param {object} options Cờ tự chuyển model và mốc thời gian dùng để kiểm tra Argon.
 * @returns {object} Bản sao slot đã chuẩn hóa provider, model và giới hạn lượt.
 * @throws Khi slot vi phạm cấu trúc hoặc chính sách vai trò, provider, model hay effort.
 */
export function verifySlotInvariants(
  rawSlot,
  { autoFallbackSunset = false, nowIso = process.env.HARNESS_NOW_ISO, ticketPolicy = null, ticketBundle = null } = {}
) {
  requireRule(rawSlot && typeof rawSlot === "object", "Slot phân công không hợp lệ.");
  const slot = { ...rawSlot };
  // Bỏ marker do caller gửi; Fast phải được suy ra từ ticket đã xác minh.
  delete slot.serviceTier;
  delete slot.ticketPolicyId;
  delete slot.ticketBranchSlug;
  delete slot.ticketReadOnlyRequired;
  delete slot.ticketWriterRequired;
  requireRule(
    typeof slot.slotId === "string" && /^[a-z0-9][a-z0-9_.-]{0,80}$/i.test(slot.slotId),
    `slotId không hợp lệ: ${slot.slotId}`
  );
  const role = String(slot.role || "").toUpperCase();
  requireRule(ALLOWED_ROLES.has(role), `Vai trò không hợp lệ trong Bảng phân công: ${slot.role}`);
  const provider = normalizeProvider(slot.provider);
  requireRule(
    ["gemini", "codex", "claude"].includes(provider),
    `Provider không hợp lệ cho slot ${slot.slotId}: ${slot.provider}`
  );

  const modelStr = String(slot.model || "").trim();
  const effortStr = String(slot.effort || "").trim().toLowerCase();
  requireRule(modelStr.length > 0 && effortStr.length > 0, `Thiếu model hoặc effort tại slot ${slot.slotId}`);

  // 1. Cấm tuyệt đối Gemini 3.8 Flash / Flash-Lite và Claude Max effort
  requireRule(
    !/flash/i.test(modelStr),
    `ERR_FORBIDDEN_MODEL: Cấm tuyệt đối dòng Flash ("${modelStr}") tại slot ${slot.slotId} (CPG-02).`
  );
  requireRule(
    !(provider === "claude" && effortStr === "max"),
    `ERR_FORBIDDEN_EFFORT: Cấm mức effort Max của Claude tại slot ${slot.slotId} (CPG-02).`
  );
  requireRule(
    !(provider === "gemini" && /claude/i.test(modelStr)),
    `ERR_FORBIDDEN_MODEL: Cấm dùng model Claude trong hệ Gemini tại slot ${slot.slotId} (CPG-02).`
  );

  // 2. Gemini 4 Carbon không còn bị khóa cứng OWNER-LOCKED (OL-2026-11-30-X12); quyền dùng phụ thuộc năng lực tài khoản.

  // 3. Argon Sunset Watchdog (30/11/2026 theo OL-2026-11-26-A06)
  const resolved = resolveArgonModel(modelStr, effortStr, autoFallbackSunset, nowIso);
  slot.model = resolved.model;
  slot.effort = resolved.effort;
  if (resolved.autoFallbackFrom) {
    slot.autoFallbackFrom = resolved.autoFallbackFrom;
  }

  const mKey = normalizeModelKey(slot.model);
  const workerCount = Number(slot.workerCount ?? 1);
  const ticketSlot = ticketBundle?.slots?.[slot.slotId];
  const budgetCheckedSlot = validateBudgetMetadata(slot, ticketSlot?.maxTurns ?? null);
  const ticketApproved = Boolean(
    ticketSlot &&
      ticketSlot.role === role &&
      provider === ticketPolicy.provider &&
      mKey === normalizeModelKey(ticketSlot.model) &&
      slot.effort === String(ticketSlot.effort).toLowerCase() &&
      budgetCheckedSlot.maxTurns <= ticketSlot.maxTurns
  );
  if (ticketPolicy) {
    requireRule(
      ticketApproved,
      `ERR_TICKET_POLICY_SLOT: Role/model/effort is not approved by ${ticketPolicy.policyId} for slot ${slot.slotId}.`
    );
  }
  requireRule(Number.isInteger(workerCount) && workerCount >= 1 && workerCount <= 32, "workerCount không hợp lệ.");

  // 4. Quy tắc fanout đa-agent Codex (> 1 worker yêu cầu gpt-6.2-sol high để tránh vượt hạn mức).
  if (provider === "codex" && workerCount > 1) {
    requireRule(
      mKey === "gpt-6.2-sol" && slot.effort === "high",
      `ERR_INVARIANT_EXECUTOR_FANOUT: Lane đa-agent có ${workerCount} sub-agent (${slot.slotId}) bắt buộc dùng Codex gpt-6.2-sol (high) để tối ưu quota (OL-2026-11-26-A05).`
    );
  }

  // 5. Kiểm tra tính hợp lệ của model/effort Codex theo nguồn chính sách thống nhất (hỗ trợ cả RESEARCHER, PLANNER, MAINTAINER, EXECUTOR, LEAD, TESTER, REVIEWER, CTO).
  if (provider === "codex") {
    const validCodex =
      ticketApproved ||
      (mKey === "gpt-6.2-sol" && ["high", "xhigh"].includes(slot.effort)) ||
      (mKey === "gpt-6.2-astra" && ["medium", "high"].includes(slot.effort));
    requireRule(
      validCodex,
      `Model/effort Codex không hợp lệ tại slot ${slot.slotId}: ${slot.model} (${slot.effort}).`
    );
  }

  slot.role = role;
  slot.provider = provider;
  slot.workerCount = workerCount;
  slot.maxTurns = budgetCheckedSlot.maxTurns;
  slot.consumedTurns = budgetCheckedSlot.consumedTurns;
  if (ticketApproved) {
    slot.ticketPolicyId = ticketPolicy.policyId;
    slot.serviceTier = ticketPolicy.serviceTier;
    slot.ticketBranchSlug = ticketBundle.branchSlug || null;
    slot.ticketReadOnlyRequired = ticketPolicy.readOnlyRoles.includes(role);
    slot.ticketWriterRequired = ticketPolicy.writerRoles.includes(role);
  }
  return slot;
}

const VALID_GRANT_TASK_IDENTIFIER_PATTERN = /^[a-z0-9][a-z0-9_.-]{0,80}$/i;

/** Kiểm tra chuỗi có hợp lệ làm mã taskId của tệp Assignment Grant hay không. */
export function isValidAssignmentGrantTaskIdentifier(taskIdentifier) {
  return typeof taskIdentifier === "string" && VALID_GRANT_TASK_IDENTIFIER_PATTERN.test(taskIdentifier);
}

/** Tạo đường dẫn tệp grant từ thư mục gốc và mã task đã kiểm tra. */
function grantFilePath(rootDir, taskId) {
  requireRule(
    isValidAssignmentGrantTaskIdentifier(taskId),
    `taskId không hợp lệ: ${taskId}`
  );
  return filePath.join(rootDir, GRANT_DIR_REL, `${taskId}.json`);
}

/** Ghi JSON qua tệp tạm rồi đổi tên vào đích để tránh để lại nội dung ghi dở.
 * @param {string} targetPath Đường dẫn tệp JSON đích.
 * @param {object} data Dữ liệu cần lưu.
 * @throws Khi không tạo được thư mục, ghi tệp hoặc đổi tên tệp tạm.
 */
function atomicWriteJson(targetPath, data) {
  fileSystem.mkdirSync(filePath.dirname(targetPath), { recursive: true });
  const tmpPath = `${targetPath}.${randomUUID()}.tmp`;
  fileSystem.writeFileSync(tmpPath, JSON.stringify(data, null, 2), { encoding: "utf8", flag: "wx", mode: 0o600 });
  try {
    fileSystem.renameSync(tmpPath, targetPath);
  } finally {
    fileSystem.rmSync(tmpPath, { force: true });
  }
}

/**
 * Kiểm bảng phân công, ghi grant theo task và trả bản ghi đã lưu.
 * @param {string} rootDir Gốc dự án chứa vùng điều phối nhánh ảo.
 * @param {object} rawSpec Bảng phân công gồm task, mã Owner duyệt và các slot.
 * @throws Khi bảng không hợp lệ, không lấy được khóa hoặc không ghi được grant.
 */
export function issueAssignmentGrant(
  rootDir,
  rawSpec,
  { autoFallbackSunset = false, nowIso = process.env.HARNESS_NOW_ISO } = {}
) {
  requireRule(rawSpec && typeof rawSpec === "object", "Đặc tả Assignment Grant không hợp lệ.");
  requireRule(
    typeof rawSpec.ownerApprovalOlId === "string" && OL_ID_RE.test(rawSpec.ownerApprovalOlId),
    `Thiếu mã quyết định duyệt Bảng phân công của Owner (ownerApprovalOlId): ${rawSpec.ownerApprovalOlId}`
  );
  requireRule(Array.isArray(rawSpec.slots) && rawSpec.slots.length > 0, "Bảng phân công phải có ít nhất 1 slot.");

  const ticketPolicy = ticketPolicyForSpec(rawSpec);
  const ticketBundle = ticketPolicy?.taskBundles?.[rawSpec.taskId] || null;
  const seenSlots = new Set();
  const validatedSlots = rawSpec.slots.map((s) => {
    const checked = verifySlotInvariants(s, { autoFallbackSunset, nowIso, ticketPolicy, ticketBundle });
    requireRule(!seenSlots.has(checked.slotId), `Trùng slotId trong Bảng phân công: ${checked.slotId}`);
    seenSlots.add(checked.slotId);
    return checked;
  });

  const tableSha256 = createHash("sha256")
    .update(JSON.stringify({ taskId: rawSpec.taskId, phase: rawSpec.phase, slots: validatedSlots }))
    .digest("hex");

  const threatTier = rawSpec.threatTier ? String(rawSpec.threatTier).toUpperCase() : "TIER_A";
  requireRule(
    ALLOWED_THREAT_TIERS.has(threatTier),
    `threatTier không hợp lệ: ${rawSpec.threatTier} (cho phép: TIER_A, TIER_B, TIER_C).`
  );

  const grantId = rawSpec.grantId || `grant-${rawSpec.taskId}-${tableSha256.slice(0, 12)}`;
  if (ticketPolicy) {
    requireRule(
      typeof grantId === "string" && grantId.trim().length > 0,
      "ERR_TICKET_GRANT_ID_INVALID: X23 grantId must be a non-empty string."
    );
  }
  const grantRecord = {
    grantId,
    taskId: rawSpec.taskId,
    phase: rawSpec.phase || "PHASE_1_DISCOVERY",
    threatTier,
    ownerApprovalOlId: rawSpec.ownerApprovalOlId,
    ...(ticketPolicy ? { ticketPolicy: JSON.parse(JSON.stringify(ticketPolicy)) } : {}),
    consecutiveQaFails: Number(rawSpec.consecutiveQaFails ?? 0),
    tradeoffConflict: Boolean(rawSpec.tradeoffConflict ?? false),
    escalationLocked: Boolean(rawSpec.escalationLocked ?? false),
    lockedDecisions: Array.isArray(rawSpec.lockedDecisions) ? rawSpec.lockedDecisions : [],
    tableSha256,
    issuedAt: nowIso || new Date().toISOString(),
    slots: validatedSlots,
  };

  const outPath = grantFilePath(rootDir, rawSpec.taskId);
  return withGrantLock(outPath, () => {
    // Bất biến BR-024 / N05: cấp lại grant cho cùng task tuyệt đối không reset lượt đã tiêu hay lịch sử QA fail.
    const governance = resolveGrantGovernance(rootDir, rawSpec);
    Object.assign(grantRecord, governance);
    if (Array.isArray(rawSpec.dependencyEdges)) grantRecord.dependencyEdges = rawSpec.dependencyEdges;
    let existingGrant = null;
    if (fileSystem.existsSync(outPath)) {
      try {
        existingGrant = JSON.parse(fileSystem.readFileSync(outPath, "utf8"));
      } catch {
        existingGrant = null;
      }
    }
    if (existingGrant && existingGrant.taskId === rawSpec.taskId) {
      /** Gộp lịch sử lượt đã tiêu, lỗi hạ tầng và mã attempt của một slot theo nguyên tắc đơn điệu tăng. */
      const mergeSlotHistoryEntry = (existingEntry, sourceSlot) => {
        const previousAttempts = Array.isArray(existingEntry?.consumedAttemptIds) ? existingEntry.consumedAttemptIds : [];
        const incomingAttempts = Array.isArray(sourceSlot?.consumedAttemptIds) ? sourceSlot.consumedAttemptIds : [];
        const mergedAttempts = [...new Set([...previousAttempts, ...incomingAttempts])].slice(-32);
        return {
          role: String(sourceSlot?.role || existingEntry?.role || "").toUpperCase(),
          consumedTurns: Math.max(Number(existingEntry?.consumedTurns ?? 0), Number(sourceSlot?.consumedTurns ?? 0)),
          infraAborts: Math.max(Number(existingEntry?.infraAborts ?? 0), Number(sourceSlot?.infraAborts ?? 0)),
          consumedAttemptIds: mergedAttempts,
          lastConsumedAt: sourceSlot?.lastConsumedAt || existingEntry?.lastConsumedAt || null,
          lastInfraAbortReason: sourceSlot?.lastInfraAbortReason || existingEntry?.lastInfraAbortReason || null,
          transferredToSlotId: existingEntry?.transferredToSlotId || sourceSlot?.transferredToSlotId || null,
        };
      };

      const preservedSlotHistory = {};
      for (const [historicalSlotIdentifier, historicalSlotEntry] of Object.entries(
        existingGrant.historicalSlotStateById || {}
      )) {
        preservedSlotHistory[historicalSlotIdentifier] = mergeSlotHistoryEntry(null, historicalSlotEntry);
      }
      for (const [historicalSlotIdentifier, historicalTurnCount] of Object.entries(
        existingGrant.historicalConsumedTurnsBySlot || {}
      )) {
        preservedSlotHistory[historicalSlotIdentifier] = mergeSlotHistoryEntry(
          preservedSlotHistory[historicalSlotIdentifier],
          { consumedTurns: Number(historicalTurnCount ?? 0) }
        );
      }
      for (const existingSlot of existingGrant.slots || []) {
        preservedSlotHistory[existingSlot.slotId] = mergeSlotHistoryEntry(
          preservedSlotHistory[existingSlot.slotId],
          existingSlot
        );
        // Slot còn hoạt động trong bản cũ chưa bị chuyển giao sang slot khác.
        preservedSlotHistory[existingSlot.slotId].transferredToSlotId = null;
      }

      /** Áp lịch sử slot vào slot mới và kiểm tra không vượt trần maxTurns. */
      const applyHistoricalSlotState = (targetSlot, historicalState, accumulateTurns = false) => {
        if (!historicalState) return;
        const previousTurns = Number(historicalState.consumedTurns ?? 0);
        const currentTurns = Number(targetSlot.consumedTurns ?? 0);
        const mergedTurns = accumulateTurns ? currentTurns + previousTurns : Math.max(currentTurns, previousTurns);
        requireRule(
          mergedTurns <= targetSlot.maxTurns,
          `ERR_GRANT_BUDGET_INVALID: maxTurns (${targetSlot.maxTurns}) không được nhỏ hơn số lượt đã tiêu (${mergedTurns}) của slot "${targetSlot.slotId}".`
        );
        targetSlot.consumedTurns = mergedTurns;
        targetSlot.infraAborts = Math.max(Number(targetSlot.infraAborts ?? 0), Number(historicalState.infraAborts ?? 0));
        const mergedAttemptIds = [
          ...(Array.isArray(historicalState.consumedAttemptIds) ? historicalState.consumedAttemptIds : []),
          ...(Array.isArray(targetSlot.consumedAttemptIds) ? targetSlot.consumedAttemptIds : []),
        ];
        if (mergedAttemptIds.length > 0) {
          targetSlot.consumedAttemptIds = [...new Set(mergedAttemptIds)].slice(-32);
        }
        if (historicalState.lastConsumedAt && !targetSlot.lastConsumedAt) {
          targetSlot.lastConsumedAt = historicalState.lastConsumedAt;
        }
        if (historicalState.lastInfraAbortReason && !targetSlot.lastInfraAbortReason) {
          targetSlot.lastInfraAbortReason = historicalState.lastInfraAbortReason;
        }
      };

      const nextSlotIdentifiers = new Set(grantRecord.slots.map((nextSlot) => nextSlot.slotId));
      const newSlotsByRole = new Map();

      // Bước 1: khôi phục đầy đủ lịch sử (turns, infraAborts, attempts) cho các slot trùng mã hoặc từng bị xóa rồi thêm lại.
      for (const nextSlot of grantRecord.slots) {
        const priorState = preservedSlotHistory[nextSlot.slotId];
        if (priorState) {
          applyHistoricalSlotState(nextSlot, priorState, false);
          // Nếu slot này từng chuyển giao sang slot hậu duệ nay bị gỡ bỏ, kế thừa tiếp trạng thái mới nhất từ chuỗi chuyển giao.
          const visitedTransferIds = new Set([nextSlot.slotId]);
          let descendantSlotId = priorState.transferredToSlotId;
          while (descendantSlotId && !visitedTransferIds.has(descendantSlotId)) {
            visitedTransferIds.add(descendantSlotId);
            const descendantState = preservedSlotHistory[descendantSlotId];
            if (!descendantState) break;
            const nextDescendantSlotId = descendantState.transferredToSlotId;
            if (!nextSlotIdentifiers.has(descendantSlotId)) {
              applyHistoricalSlotState(nextSlot, descendantState, false);
              descendantState.transferredToSlotId = nextSlot.slotId;
            }
            descendantSlotId = nextDescendantSlotId;
          }
          priorState.transferredToSlotId = null;
        } else {
          const roleKey = String(nextSlot.role || "").toUpperCase();
          if (!newSlotsByRole.has(roleKey)) newSlotsByRole.set(roleKey, []);
          newSlotsByRole.get(roleKey).push(nextSlot);
        }
      }

      // Bước 2: chống lách đổi tên slot (ví dụ exec-1 -> exec-2 cùng task và role) để xóa lượt tiêu hoặc infraAborts.
      const unclaimedDroppedSlotsByRole = new Map();
      for (const [historicalSlotIdentifier, historicalSlotEntry] of Object.entries(preservedSlotHistory)) {
        if (nextSlotIdentifiers.has(historicalSlotIdentifier)) continue;
        if (historicalSlotEntry.transferredToSlotId) continue;
        const hasHistoryDebt =
          historicalSlotEntry.consumedTurns > 0 ||
          historicalSlotEntry.infraAborts > 0 ||
          historicalSlotEntry.consumedAttemptIds.length > 0;
        if (!hasHistoryDebt || !historicalSlotEntry.role) continue;
        if (!unclaimedDroppedSlotsByRole.has(historicalSlotEntry.role)) {
          unclaimedDroppedSlotsByRole.set(historicalSlotEntry.role, []);
        }
        unclaimedDroppedSlotsByRole.get(historicalSlotEntry.role).push({
          slotId: historicalSlotIdentifier,
          entry: historicalSlotEntry,
        });
      }

      for (const [roleKey, droppedSlots] of unclaimedDroppedSlotsByRole.entries()) {
        const candidateNewSlots = newSlotsByRole.get(roleKey) || [];
        if (candidateNewSlots.length === 0) continue;
        droppedSlots.sort((leftItem, rightItem) =>
          (rightItem.entry.consumedTurns - leftItem.entry.consumedTurns) ||
          (rightItem.entry.infraAborts - leftItem.entry.infraAborts)
        );
        for (let index = 0; index < droppedSlots.length; index++) {
          const targetIndex = Math.min(index, candidateNewSlots.length - 1);
          const targetSlot = candidateNewSlots[targetIndex];
          const droppedItem = droppedSlots[index];
          const shouldAccumulate = index >= candidateNewSlots.length;
          applyHistoricalSlotState(targetSlot, droppedItem.entry, shouldAccumulate);
          droppedItem.entry.transferredToSlotId = targetSlot.slotId;
        }
      }

      const preservedHistoricalTurns = {};
      for (const nextSlot of grantRecord.slots) {
        preservedSlotHistory[nextSlot.slotId] = mergeSlotHistoryEntry(
          preservedSlotHistory[nextSlot.slotId],
          nextSlot
        );
        preservedSlotHistory[nextSlot.slotId].transferredToSlotId = null;
      }
      for (const [historicalSlotIdentifier, historicalSlotEntry] of Object.entries(preservedSlotHistory)) {
        preservedHistoricalTurns[historicalSlotIdentifier] = historicalSlotEntry.consumedTurns;
      }

      if (Array.isArray(existingGrant.consumedRemediationStrategies)) {
        grantRecord.consumedRemediationStrategies = existingGrant.consumedRemediationStrategies;
      }
      grantRecord.historicalSlotStateById = preservedSlotHistory;
      grantRecord.historicalConsumedTurnsBySlot = preservedHistoricalTurns;
      grantRecord.consecutiveQaFails = Math.max(
        Number(existingGrant.consecutiveQaFails ?? 0),
        Number(grantRecord.consecutiveQaFails ?? 0)
      );
      grantRecord.totalQaFails = Math.max(
        Number(existingGrant.totalQaFails ?? 0),
        Number(rawSpec.totalQaFails ?? 0)
      );
      grantRecord.tradeoffConflict = Boolean(existingGrant.tradeoffConflict || grantRecord.tradeoffConflict);
      grantRecord.escalationLocked = Boolean(
        existingGrant.escalationLocked || grantRecord.escalationLocked || grantRecord.consecutiveQaFails >= 2
      );
      grantRecord.lockedDecisions = [
        ...new Set([
          ...(Array.isArray(existingGrant.lockedDecisions) ? existingGrant.lockedDecisions : []),
          ...grantRecord.lockedDecisions,
        ]),
      ];
      if (Array.isArray(existingGrant.qaVerdictHistory)) {
        grantRecord.qaVerdictHistory = [...existingGrant.qaVerdictHistory];
      }
    }
    const authorLineage = [...new Set([...(existingGrant?.authorLineage ?? []), ...(rawSpec.authorLineage ?? [])])];
    if (authorLineage.length) grantRecord.authorLineage = authorLineage;
    if (rawSpec.dispatchReadiness) {
      const readiness = verifyDispatchReadiness({ ...rawSpec.dispatchReadiness, authorLineage });
      requireRule(readiness.allowed, `${readiness.status}: ${readiness.reasonCode}`);
    }
    atomicWriteJson(outPath, grantRecord);
    return grantRecord;
  });
}

/** Đồng bộ kết luận QA từ company_merge trực tiếp vào Assignment Grant của task để triệt tiêu split-brain (N05). */
export function recordUnifiedQaOutcome(
  repositoryRootDirectory,
  taskIdentifier,
  { decision, revision = null, actor = null, evidenceSha256 = null } = {}
) {
  const normalizedDecision = String(decision || "").trim().toUpperCase();
  requireRule(["PASS", "FAIL"].includes(normalizedDecision), `Kết luận QA không hợp lệ: ${decision}`);
  if (!isValidAssignmentGrantTaskIdentifier(taskIdentifier)) return null;
  const grantPath = grantFilePath(repositoryRootDirectory, taskIdentifier);
  if (!fileSystem.existsSync(grantPath)) return null;
  return withGrantLock(grantPath, () => {
    const grant = JSON.parse(fileSystem.readFileSync(grantPath, "utf8"));
    const history = Array.isArray(grant.qaVerdictHistory) ? grant.qaVerdictHistory : [];
    history.push({
      decision: normalizedDecision,
      revision,
      actor,
      evidenceSha256,
      recordedAt: new Date().toISOString(),
    });
    grant.qaVerdictHistory = history;
    if (normalizedDecision === "FAIL") {
      grant.consecutiveQaFails = Number(grant.consecutiveQaFails ?? 0) + 1;
      grant.totalQaFails = Number(grant.totalQaFails ?? 0) + 1;
      if (grant.consecutiveQaFails >= 2) {
        grant.escalationLocked = true;
      }
    } else if (normalizedDecision === "PASS") {
      grant.consecutiveQaFails = 0;
    }
    atomicWriteJson(grantPath, grant);
    return grant;
  });
}

/** Xác nhận slot tồn tại, còn được phép chạy và khớp model/provider đang gọi.
 * @param {object} grant Bản ghi phân công đã đọc.
 * @param {string} slotId Mã slot cần dùng.
 * @param {object} options Provider, model, effort và tùy chọn kiểm tra thời hạn.
 * @returns {object} Slot đã được duyệt trong grant.
 * @throws Khi thiếu slot, slot bị khóa hoặc thông tin lệnh không khớp grant.
 */
function validateSlotAgainstGrant(grant, slotId, { provider, model, effort, autoFallbackSunset = false, nowIso = process.env.HARNESS_NOW_ISO, allowFindingRemediation = false }) {
  const slot = (grant.slots || []).find((s) => s.slotId === slotId);
  const ticketPolicy = ticketPolicyForGrant(grant);
  const ticketBundle = ticketPolicy?.taskBundles?.[grant.taskId] || null;
  const checkedSlot = slot
    ? ticketPolicy
      ? verifySlotInvariants(slot, { ticketPolicy, ticketBundle, autoFallbackSunset, nowIso })
      : validateBudgetMetadata(slot)
    : null;
  if (!ticketPolicy && checkedSlot) {
    delete checkedSlot.serviceTier;
    delete checkedSlot.ticketPolicyId;
    delete checkedSlot.ticketBranchSlug;
    delete checkedSlot.ticketReadOnlyRequired;
    delete checkedSlot.ticketWriterRequired;
  }
  requireRule(slot, `ERR_GRANT_SLOT_MISSING: Không tìm thấy slot "${slotId}" trong Bảng phân công của task "${grant.taskId}".`);

  // X23 cần effort rõ ràng ngay cả khi caller gọi hàm trực tiếp thay vì qua CLI.
  if (checkedSlot.ticketPolicyId === "M4-X23") {
    requireRule(
      typeof effort === "string" && effort.trim().length > 0,
      `ERR_GRANT_EFFORT_REQUIRED: Slot X23 "${slotId}" yêu cầu truyền effort tường minh.`
    );
  }

  // Cưỡng chế cứng Escalation Cap = 2 & Tradeoff Conflict trên EXECUTOR/TESTER (R-03/R-04, OL-2026-11-27-A12)
  if (
    (slot.role === "EXECUTOR" || slot.role === "TESTER") &&
    ((!allowFindingRemediation && (grant.escalationLocked === true || (grant.consecutiveQaFails || 0) >= 2)) ||
      grant.tradeoffConflict === true)
  ) {
    requireRule(
      false,
      `ERR_ESCALATION_CAP_LOCKED: Task "${grant.taskId}" đã chạm ngưỡng dừng (consecutiveQaFails=${grant.consecutiveQaFails || 0}, tradeoffConflict=${Boolean(grant.tradeoffConflict)}). Cấm cấp thêm lượt ${slot.role}; bắt buộc chuyển CTO phân xử hoặc trình Owner.`
    );
  }
  if ((slot.infraAborts || 0) >= 2) {
    requireRule(
      false,
      `ERR_INFRA_CIRCUIT_BREAKER_TRIPPED: Slot "${slotId}" đã lỗi hạ tầng ${slot.infraAborts} lần liên tiếp; cần sửa cờ CLI/môi trường trước khi gọi lại.`
    );
  }

  // Kiểm tra lại Argon Sunset Watchdog tại thời điểm thực thi
  const resolved = resolveArgonModel(checkedSlot.model, checkedSlot.effort, autoFallbackSunset, nowIso);
  const expectedProvider = normalizeProvider(checkedSlot.provider);
  const actualProvider = normalizeProvider(provider);
  requireRule(
    expectedProvider === actualProvider,
    `ERR_GRANT_MODEL_MISMATCH: Slot "${slotId}" chỉ được duyệt cho provider "${expectedProvider}", nhưng lệnh đang cố gọi "${actualProvider}".`
  );

  const expectedModelKey = normalizeModelKey(resolved.model);
  const actualModelKey = normalizeModelKey(model);
  const modelMatches =
    expectedModelKey === actualModelKey ||
    expectedModelKey === `${actualModelKey}-${String(effort || "").toLowerCase()}`;
  requireRule(
    modelMatches,
    `ERR_GRANT_MODEL_MISMATCH: Slot "${slotId}" được duyệt model "${resolved.model}", nhưng lệnh đang cố gọi "${model}".`
  );

  if (effort) {
    requireRule(
      String(resolved.effort).toLowerCase() === String(effort).toLowerCase(),
      `ERR_GRANT_MODEL_MISMATCH: Slot "${slotId}" được duyệt mức effort "${resolved.effort}", nhưng lệnh đang cố gọi "${effort}".`
    );
  }
  return checkedSlot;
}

/** Đọc grant để kiểm tra slot còn lượt và khớp lệnh mà không ghi thay đổi.
 * @param {string} rootDir Thư mục gốc dự án.
 * @param {string} taskId Mã task cần kiểm tra.
 * @param {string} slotId Mã slot cần kiểm tra.
 * @param {object} options Provider, model, effort và cờ tự chuyển model.
 * @returns {object} Kết quả kiểm tra cùng slot được duyệt.
 * @throws Khi thiếu grant, lệnh không khớp hoặc slot đã hết lượt.
 */
export function checkAssignmentGrantSlot(
  rootDir,
  taskId,
  slotId,
  { provider, model, effort, autoFallbackSunset = false, nowIso = process.env.HARNESS_NOW_ISO,
    findingId, remediationAttemptId, rcaCheckpointId, attemptId, dispatchReadiness }
) {
  const file = grantFilePath(rootDir, taskId);
  requireRule(fileSystem.existsSync(file), `ERR_GRANT_MISSING: Chưa có Bảng phân công được Owner duyệt cho task "${taskId}".`);
  const grant = JSON.parse(fileSystem.readFileSync(file, "utf8"));
  requireRule(grant.taskId === taskId, `ERR_GRANT_TASK_MISMATCH: Grant file does not belong to requested task "${taskId}".`);
  if (grant.businessGraphSha256) verifyBootstrapGovernanceSeal(rootDir, {
    taskIdentifier: taskId, businessGraphSha256: grant.businessGraphSha256,
  });
  const prepared = prepareFindingRemediation(rootDir, grant, { findingId, remediationAttemptId, rcaCheckpointId, attemptId });
  const slot = validateSlotAgainstGrant(grant, slotId, { provider, model, effort, autoFallbackSunset, nowIso,
    allowFindingRemediation: Boolean(prepared?.checkpoint) });
  requireRule(!findingId || slot.role === "EXECUTOR", "ERR_REMEDIATION_CAP: Chỉ slot thực thi được cấp lượt sửa.");
  if (dispatchReadiness) {
    const readiness = verifyDispatchReadiness({ ...dispatchReadiness, role: slot.role, slotId,
      authorLineage: grant.authorLineage ?? dispatchReadiness.authorLineage });
    requireRule(readiness.allowed, `${readiness.status}: ${readiness.reasonCode}`);
  }
  requireRule(
    slot.consumedTurns < slot.maxTurns,
    `ERR_GRANT_BUDGET_EXCEEDED: Slot "${slotId}" đã dùng hết trần lượt (${slot.consumedTurns}/${slot.maxTurns}).`
  );
  return { ok: true, readOnlyCheck: true, grantId: grant.grantId, taskId: grant.taskId, slot };
}

/** Kiểm tra trước grant X23 bằng đường chỉ đọc để effort sai không mở khóa ghi.
 * @param {string} rootDir Thư mục gốc dự án.
 * @param {string} taskId Mã task cần kiểm tra.
 * @param {string} slotId Mã slot sắp dùng.
 * @param {object} options Provider, model, effort và tùy chọn kiểm tra thời hạn.
 * @returns {void} Không trả dữ liệu; grant X23 hợp lệ sẽ được kiểm tra lại trong khóa ghi.
 * @throws Khi grant X23 thiếu effort, effort không khớp hoặc slot không thể chạy.
 */
function preflightX23GrantConsumption(
  rootDir,
  taskId,
  slotId,
  { provider, model, effort, autoFallbackSunset = false, nowIso = process.env.HARNESS_NOW_ISO }
) {
  // Đọc grant trước khóa để nhận diện policy mà không đổi consumedTurns hay tạo lượt chạy.
  const file = grantFilePath(rootDir, taskId);
  requireRule(fileSystem.existsSync(file), `ERR_GRANT_MISSING: Chưa có Bảng phân công được Owner duyệt cho task "${taskId}".`);
  const grant = JSON.parse(fileSystem.readFileSync(file, "utf8"));
  requireRule(grant.taskId === taskId, `ERR_GRANT_TASK_MISMATCH: Grant file does not belong to requested task "${taskId}".`);
  const ticketPolicy = ticketPolicyForGrant(grant);

  // Grant legacy giữ đường xử lý cũ; chỉ X23 cần qua kiểm tra effort trước khi mở khóa ghi.
  if (ticketPolicy?.policyId !== "M4-X23") return;
  // Trong khóa ghi, lượt trùng được nhận diện trước khi kiểm số lượt còn lại.
  validateSlotAgainstGrant(grant, slotId, { provider, model, effort, autoFallbackSunset, nowIso });
}

/** Cập nhật các cờ escalation có kiểu hợp lệ trong grant của task.
 * @param {string} rootDir Thư mục gốc dự án.
 * @param {string} taskId Mã task cần cập nhật.
 * @param {object} patch Các trường escalation muốn thay đổi.
 * @returns {object} Grant sau khi lưu.
 * @throws Khi không tìm thấy grant hoặc không ghi được tệp.
 */
export function recordGrantEscalationState(rootDir, taskId, patch = {}) {
  const file = grantFilePath(rootDir, taskId);
  requireRule(fileSystem.existsSync(file), `ERR_GRANT_MISSING: Chưa có Grant cho task "${taskId}".`);
  return withGrantLock(file, () => {
    const grant = JSON.parse(fileSystem.readFileSync(file, "utf8"));
    if (typeof patch.consecutiveQaFails === "number") grant.consecutiveQaFails = patch.consecutiveQaFails;
    if (typeof patch.tradeoffConflict === "boolean") grant.tradeoffConflict = patch.tradeoffConflict;
    if (typeof patch.escalationLocked === "boolean") grant.escalationLocked = patch.escalationLocked;
    if (Array.isArray(patch.lockedDecisions)) grant.lockedDecisions = patch.lockedDecisions;
    atomicWriteJson(file, grant);
    return grant;
  });
}

/** Ghi lỗi hạ tầng của slot. Khi hoàn lượt, giảm bộ đếm và giữ lịch sử mã lượt chạy.
 * @param {string} rootDir Thư mục gốc dự án.
 * @param {string} taskId Mã task có grant.
 * @param {string} slotId Slot gặp lỗi.
 * @param {object} options Lý do lỗi và cờ hoàn lượt.
 * @returns {object} Mã grant, mã task và slot sau khi lưu.
 * @throws Khi thiếu grant hoặc slot.
 */
export function recordInfraAbort(rootDir, taskId, slotId, { reason = "INFRA_ABORT", refundLastTurn = false } = {}) {
  const file = grantFilePath(rootDir, taskId);
  requireRule(fileSystem.existsSync(file), `ERR_GRANT_MISSING: Chưa có Grant cho task "${taskId}".`);
  return withGrantLock(file, () => {
    const grant = JSON.parse(fileSystem.readFileSync(file, "utf8"));
    const slot = (grant.slots || []).find((s) => s.slotId === slotId);
    requireRule(slot, `ERR_GRANT_SLOT_MISSING: Không tìm thấy slot "${slotId}".`);
    slot.infraAborts = (slot.infraAborts || 0) + 1;
    slot.lastInfraAbortReason = String(reason);
    if (refundLastTurn && (slot.consumedTurns || 0) > 0) {
      slot.consumedTurns -= 1;
    }
    atomicWriteJson(file, grant);
    return { grantId: grant.grantId, taskId: grant.taskId, slot };
  });
}

/** Kiểm tra grant và slot. Nếu mã lượt chạy còn trong 32 mã gần nhất đã lưu, trả slot hiện tại với cờ idempotentReplay và giữ nguyên số lượt đã dùng.
 * @param {string} rootDir Thư mục gốc dự án.
 * @param {string} taskId Mã task có grant.
 * @param {string} slotId Slot sắp chạy.
 * @param {object} options Provider, model, effort, mã attempt và tùy chọn fallback.
 * @returns {object} Mã grant, mã task và slot. Có thêm cờ idempotentReplay khi mã lượt chạy đã được ghi nhận.
 * @throws Khi grant không hợp lệ, slot không khớp hoặc đã dùng hết lượt.
 */
export function consumeAssignmentGrantSlot(
  rootDir,
  taskId,
  slotId,
  { provider, model, effort, attemptId = null, autoFallbackSunset = false, nowIso = process.env.HARNESS_NOW_ISO, sandbox = null, expectedGrantId = null,
    findingId, remediationAttemptId, rcaCheckpointId, database, projectId, laneId, dispatchReadiness }
) {
  const file = grantFilePath(rootDir, taskId);
  requireRule(
    fileSystem.existsSync(file),
    `ERR_GRANT_MISSING: Chưa có Bảng phân công được Owner duyệt cho task "${taskId}".`
  );
  // Với X23, xác nhận effort trước khi withGrantLock tạo hoặc chiếm khóa ghi.
  preflightX23GrantConsumption(rootDir, taskId, slotId, {
    provider,
    model,
    effort,
    autoFallbackSunset,
    nowIso,
  });
  return withGrantLock(file, () => {
    const grant = JSON.parse(fileSystem.readFileSync(file, "utf8"));
    requireRule(grant.taskId === taskId, `ERR_GRANT_TASK_MISMATCH: Grant file does not belong to requested task "${taskId}".`);
    if (expectedGrantId !== null) {
      requireRule(grant.grantId === expectedGrantId, `ERR_GRANT_ID_MISMATCH: Grant changed before consumption for task "${taskId}".`);
    }
    if (grant.businessGraphSha256) verifyBootstrapGovernanceSeal(rootDir, {
      taskIdentifier: taskId, businessGraphSha256: grant.businessGraphSha256,
    });
    const remediationOptions = { findingId, remediationAttemptId, rcaCheckpointId, database, projectId, laneId, attemptId };
    const role = (grant.slots || []).find((entry) => entry.slotId === slotId)?.role;
    requireRule(!findingId || role === "EXECUTOR", "ERR_REMEDIATION_CAP: Chỉ slot thực thi được cấp lượt sửa.");
    const prepared = prepareFindingRemediation(rootDir, grant, remediationOptions);
    const slot = validateSlotAgainstGrant(grant, slotId, { provider, model, effort, autoFallbackSunset, nowIso,
      allowFindingRemediation: Boolean(prepared?.checkpoint) });
    if (dispatchReadiness) {
      const readiness = verifyDispatchReadiness({ ...dispatchReadiness, role, slotId,
        authorLineage: grant.authorLineage ?? dispatchReadiness.authorLineage });
      requireRule(readiness.allowed, `${readiness.status}: ${readiness.reasonCode}`);
    }
    if (slot.ticketPolicyId === "M4-X23" && slot.ticketReadOnlyRequired) {
      // Từ chối sandbox không chỉ đọc trước khi tiêu lượt nghiên cứu hoặc phản biện.
      requireRule(
        sandbox === "read-only",
        "ERR_TICKET_READ_ONLY_SANDBOX: M4-X23 research and review slots require sandbox=read-only."
      );
    }
    const seenAttempts = Array.isArray(slot.consumedAttemptIds) ? slot.consumedAttemptIds : [];
    if (attemptId && seenAttempts.includes(attemptId)) {
      return { grantId: grant.grantId, taskId: grant.taskId, slot, idempotentReplay: true };
    }
    requireRule(
      slot.consumedTurns < slot.maxTurns,
      `ERR_GRANT_BUDGET_EXCEEDED: Slot "${slotId}" đã dùng hết trần lượt (${slot.consumedTurns}/${slot.maxTurns}).`
    );

    consumeFindingRemediation(grant, prepared, remediationOptions);
    slot.consumedTurns += 1;
    slot.lastConsumedAt = nowIso || new Date().toISOString();
    if (attemptId) {
      seenAttempts.push(attemptId);
      slot.consumedAttemptIds = seenAttempts.slice(-32);
    }
    const persistedSlot = (grant.slots || []).find((entry) => entry.slotId === slotId);
    if (persistedSlot) Object.assign(persistedSlot, slot);
    atomicWriteJson(file, grant);
    return { grantId: grant.grantId, taskId: grant.taskId, slot };
  });
}

/** Đọc lệnh CLI issue, check hoặc verify và in kết quả dạng JSON. */
function main() {
  const [cmd, ...args] = process.argv.slice(2);
  const rootDir = fileSystem.realpathSync(process.cwd());
  if (cmd === "issue") {
    const specPath = args.find((a) => !a.startsWith("--"));
    requireRule(specPath && fileSystem.existsSync(specPath), "Cách gọi: assignment_grant.mjs issue <grant-spec.json> [--auto-fallback-sunset]");
    const autoFallbackSunset = args.includes("--auto-fallback-sunset");
    const spec = JSON.parse(fileSystem.readFileSync(specPath, "utf8").replace(/^\uFEFF/, ""));
    const issued = issueAssignmentGrant(rootDir, spec, { autoFallbackSunset });
    console.log(JSON.stringify(issued, null, 2));
    return;
  }
  /**
   * Tách effort khỏi giá trị của các cờ, ví dụ max sau --attempt-id chỉ là mã lượt.
   * @param {boolean} allowVerifyOptions Cho phép cờ dùng riêng khi tiêu lượt.
   * @returns {object} Đối số vị trí và tùy chọn đã kiểm tra.
   * @throws Khi cờ bị lặp, thiếu giá trị hoặc danh sách đối số không hợp lệ.
   */
  const parseCliArgs = (allowVerifyOptions) => {
    const positionals = [];
    const parsed = {
      autoFallbackSunset: false,
      attemptId: null,
      expectedGrantId: null,
      sandbox: null,
    };
    const seenOptions = new Set();
    const valueOptions = allowVerifyOptions
      ? new Map([
          ["--attempt-id", "attemptId"],
          ["--grant-id", "expectedGrantId"],
          ["--sandbox", "sandbox"],
        ])
      : new Map();
    // Khi gặp cờ có giá trị, lấy cả cặp rồi chuyển sang đối số tiếp theo.
    for (let index = 0; index < args.length; index++) {
      const argument = args[index];
      if (argument === "--auto-fallback-sunset") {
        if (seenOptions.has(argument)) throw new Error("Tùy chọn --auto-fallback-sunset bị lặp.");
        seenOptions.add(argument);
        parsed.autoFallbackSunset = true;
        continue;
      }
      const valueKey = valueOptions.get(argument);
      if (valueKey) {
        if (seenOptions.has(argument)) throw new Error(`Tùy chọn ${argument} bị lặp.`);
        const value = args[index + 1];
        if (!value || value.startsWith("--")) {
          throw new Error(`Thiếu giá trị cho tùy chọn ${argument}.`);
        }
        seenOptions.add(argument);
        parsed[valueKey] = value;
        index++;
        continue;
      }
      if (argument.startsWith("--")) throw new Error(`Tùy chọn không được hỗ trợ: ${argument}.`);
      positionals.push(argument);
    }
    if (positionals.length < 4 || positionals.length > 5) {
      throw new Error("Cần 4 hoặc 5 đối số vị trí: task, slot, provider, model và effort.");
    }
    return { positionals, ...parsed };
  };

  if (cmd === "check") {
    const parsed = parseCliArgs(false);
    const [taskId, slotId, provider, model, effort] = parsed.positionals;
    const { autoFallbackSunset } = parsed;
    const res = checkAssignmentGrantSlot(rootDir, taskId, slotId, {
      provider,
      model,
      effort,
      autoFallbackSunset,
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }
  if (cmd === "verify") {
    const parsed = parseCliArgs(true);
    const [taskId, slotId, provider, model, effort] = parsed.positionals;
    const { autoFallbackSunset, attemptId, expectedGrantId, sandbox } = parsed;
    const res = consumeAssignmentGrantSlot(rootDir, taskId, slotId, {
      provider,
      model,
      effort,
      attemptId,
      autoFallbackSunset,
      sandbox,
      expectedGrantId,
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }
  requireRule(false, "Cách gọi: assignment_grant.mjs <issue|check|verify> [args...]");
}

const entryScriptArgument = process.argv[1];
if (entryScriptArgument && (
    import.meta.url === `file://${filePath.resolve(entryScriptArgument).replaceAll("\\", "/")}` ||
    filePath.basename(entryScriptArgument) === "assignment_grant.mjs")) {
  try {
    main();
  } catch (err) {
    console.error(`[assignment_grant] LỖI: ${err.message}`);
    process.exit(err.exitCode || 2);
  }
}

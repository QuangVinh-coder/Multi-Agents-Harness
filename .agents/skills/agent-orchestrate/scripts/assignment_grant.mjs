#!/usr/bin/env node
// Quản lý Cổng duyệt Bảng phân công (Pre-Dispatch Assignment Grant),
// cưỡng chế 3 Đinh Ghim Cố Định (Coding = gpt-6.2-sol high, Researcher = Gemini 4 Neon High, Commenter = Gemini 4 Hydrogen High),
// khóa Gemini 4 Carbon (OWNER-LOCKED) và Argon Sunset Watchdog (2026-11-30T00:00:00+07:00) theo OL-2026-11-26-A01..A07.

import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";

export const ARGON_SUNSET_ISO = "2026-11-30T00:00:00+07:00";
export const ARGON_SUNSET_MS = Date.parse(ARGON_SUNSET_ISO);

const OL_ID_RE = /^OL-\d{4}-\d{2}-\d{2}-[A-Z]\d{2}$/;
const GRANT_DIR_REL = "agents/branches/.control/grants";

const ALLOWED_ROLES = new Set([
  "ORCHESTRATOR",
  "PLANNER",
  "RESEARCHER",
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

function requireRule(condition, message) {
  if (!condition) {
    const err = new Error(message);
    err.exitCode = 2;
    throw err;
  }
}

export function isArgonRetired(nowIso = process.env.HARNESS_NOW_ISO) {
  const nowMs = nowIso ? Date.parse(nowIso) : Date.now();
  requireRule(!Number.isNaN(nowMs), `Mốc thời gian không hợp lệ: ${nowIso}`);
  return nowMs >= ARGON_SUNSET_MS;
}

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

function normalizeProvider(raw) {
  const p = String(raw || "").trim().toLowerCase();
  if (p === "antigravity") return "gemini";
  return p;
}

function withGrantLock(grantPath, fn) {
  const lockPath = `${grantPath}.lock`;
  fs.mkdirSync(path.dirname(grantPath), { recursive: true });
  const deadline = Date.now() + 5000;
  let fd = null;
  while (fd === null) {
    try {
      fd = fs.openSync(lockPath, "wx", 0o600);
    } catch (err) {
      if (err && err.code === "EEXIST") {
        // Stale lock recovery (> 30s)
        try {
          const st = fs.statSync(lockPath);
          if (Date.now() - st.mtimeMs > 30000) {
            fs.rmSync(lockPath, { force: true });
            continue;
          }
        } catch {}
        if (Date.now() > deadline) {
          requireRule(false, "ERR_GRANT_LOCK_TIMEOUT: Không lấy được khóa nguyên tử trên file Assignment Grant.");
        }
        const waitUntil = Date.now() + 15;
        while (Date.now() < waitUntil) {}
        continue;
      }
      throw err;
    }
  }
  try {
    return fn();
  } finally {
    try { fs.closeSync(fd); } catch {}
    fs.rmSync(lockPath, { force: true });
  }
}
function normalizeModelKey(model) {
  return String(model || "")
    .trim()
    .toLowerCase()
    .replace(/[()]/g, "")
    .replace(/\s+/g, "-");
}

export function verifySlotInvariants(
  rawSlot,
  { autoFallbackSunset = false, nowIso = process.env.HARNESS_NOW_ISO } = {}
) {
  requireRule(rawSlot && typeof rawSlot === "object", "Slot phân công không hợp lệ.");
  const slot = { ...rawSlot };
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

  // 2. Khóa cứng Gemini 4 Carbon (OWNER-LOCKED theo OL-2026-11-26-A04)
  if (/carbon/i.test(modelStr)) {
    requireRule(
      typeof slot.ownerCarbonApprovalOlId === "string" && OL_ID_RE.test(slot.ownerCarbonApprovalOlId),
      `ERR_CARBON_OWNER_LOCKED: Model "${modelStr}" tại slot ${slot.slotId} bị khóa cứng (OL-2026-11-26-A04). Chỉ được mở khi có ownerCarbonApprovalOlId hợp lệ do Owner yêu cầu đích danh.`
    );
  }

  // 3. Argon Sunset Watchdog (30/11/2026 theo OL-2026-11-26-A06)
  const resolved = resolveArgonModel(modelStr, effortStr, autoFallbackSunset, nowIso);
  slot.model = resolved.model;
  slot.effort = resolved.effort;
  if (resolved.autoFallbackFrom) {
    slot.autoFallbackFrom = resolved.autoFallbackFrom;
  }

  const mKey = normalizeModelKey(slot.model);
  const workerCount = Number(slot.workerCount ?? 1);
  requireRule(Number.isInteger(workerCount) && workerCount >= 1 && workerCount <= 32, "workerCount không hợp lệ.");

  // 4. Đinh ghim cố định #1: RESEARCHER luôn là Gemini 4 Neon (High) (hoặc Neon XHigh / Argon trước 30/11 cho Gate 7 vượt cấp)
  if (role === "RESEARCHER") {
    requireRule(
      provider === "gemini" &&
        (mKey.startsWith("gemini-4-neon") || mKey.startsWith("gemini-4-argon")) &&
        ["high", "xhigh", "medium"].includes(slot.effort),
      `ERR_INVARIANT_RESEARCHER: Vai RESEARCHER tại slot ${slot.slotId} bắt buộc dùng Gemini 4 Neon (High) (cấm giao cho "${provider}/${slot.model}" — OL-2026-11-26-X19, A02).`
    );
  }

  // 5. Đinh ghim cố định #2: CODING EXECUTOR và Đa-Agent nhiều worker luôn là Codex gpt-6.2-sol (high)
  if (role === "EXECUTOR") {
    if (workerCount > 1) {
      requireRule(
        provider === "codex" && mKey === "gpt-6.2-sol" && slot.effort === "high",
        `ERR_INVARIANT_EXECUTOR_FANOUT: Lane đa-agent có ${workerCount} sub-agent (${slot.slotId}) bắt buộc dùng Codex gpt-6.2-sol (high) để tối ưu quota (OL-2026-11-26-A05).`
      );
    } else if (provider === "codex") {
      const hasEscalation =
        typeof slot.explicitEscalationOlId === "string" && OL_ID_RE.test(slot.explicitEscalationOlId);
      requireRule(
        (mKey === "gpt-6.2-sol" && slot.effort === "high") ||
          (hasEscalation && mKey === "gpt-6.2-astra" && ["medium", "high"].includes(slot.effort)),
        `ERR_INVARIANT_CODING_MODEL: Vai EXECUTOR (Coding) tại slot ${slot.slotId} bắt buộc cố định là Codex gpt-6.2-sol (high) (OL-2026-11-26-A02).`
      );
    }
  }

  // 6. Đinh ghim cố định #3: COMMENTER chỉ dùng Gemini 4 Hydrogen (High)
  if (role === "COMMENTER") {
    requireRule(
      provider === "gemini" &&
        mKey.startsWith("gemini-4-hydrogen") &&
        ["high", "xhigh"].includes(slot.effort),
      `ERR_INVARIANT_COMMENTER: Vai COMMENTER tại slot ${slot.slotId} bắt buộc chỉ dùng Gemini 4 Hydrogen (High) để không tốn quota Neon (OL-2026-11-26-A04).`
    );
  }

  // 7. Kiểm tra tính hợp lệ của model Codex ở các vai Tầng 2/Tầng 3 (LEAD, TESTER, REVIEWER, CTO)
  if (provider === "codex") {
    const validCodex =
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
  slot.maxTurns = Number(slot.maxTurns ?? 1);
  slot.consumedTurns = Number(slot.consumedTurns ?? 0);
  return slot;
}

function grantFilePath(rootDir, taskId) {
  requireRule(
    typeof taskId === "string" && /^[a-z0-9][a-z0-9_.-]{0,80}$/i.test(taskId),
    `taskId không hợp lệ: ${taskId}`
  );
  return path.join(rootDir, GRANT_DIR_REL, `${taskId}.json`);
}

function atomicWriteJson(targetPath, data) {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const tmpPath = `${targetPath}.${randomUUID()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), { encoding: "utf8", flag: "wx", mode: 0o600 });
  try {
    fs.renameSync(tmpPath, targetPath);
  } finally {
    fs.rmSync(tmpPath, { force: true });
  }
}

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

  const seenSlots = new Set();
  const validatedSlots = rawSpec.slots.map((s) => {
    const checked = verifySlotInvariants(s, { autoFallbackSunset, nowIso });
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

  const grantRecord = {
    grantId: rawSpec.grantId || `grant-${rawSpec.taskId}-${tableSha256.slice(0, 12)}`,
    taskId: rawSpec.taskId,
    phase: rawSpec.phase || "PHASE_1_DISCOVERY",
    threatTier,
    ownerApprovalOlId: rawSpec.ownerApprovalOlId,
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
    atomicWriteJson(outPath, grantRecord);
    return grantRecord;
  });
}

function validateSlotAgainstGrant(grant, slotId, { provider, model, effort, autoFallbackSunset = false, nowIso = process.env.HARNESS_NOW_ISO }) {
  const slot = (grant.slots || []).find((s) => s.slotId === slotId);
  requireRule(slot, `ERR_GRANT_SLOT_MISSING: Không tìm thấy slot "${slotId}" trong Bảng phân công của task "${grant.taskId}".`);

  // Cưỡng chế cứng Escalation Cap = 2 & Tradeoff Conflict trên EXECUTOR/TESTER (R-03/R-04, OL-2026-11-27-A12)
  if (
    (slot.role === "EXECUTOR" || slot.role === "TESTER") &&
    (grant.escalationLocked === true || (grant.consecutiveQaFails || 0) >= 2 || grant.tradeoffConflict === true)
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
  const resolved = resolveArgonModel(slot.model, slot.effort, autoFallbackSunset, nowIso);
  const expectedProvider = normalizeProvider(slot.provider);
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
  return slot;
}

export function checkAssignmentGrantSlot(
  rootDir,
  taskId,
  slotId,
  { provider, model, effort, autoFallbackSunset = false, nowIso = process.env.HARNESS_NOW_ISO }
) {
  const file = grantFilePath(rootDir, taskId);
  requireRule(fs.existsSync(file), `ERR_GRANT_MISSING: Chưa có Bảng phân công được Owner duyệt cho task "${taskId}".`);
  const grant = JSON.parse(fs.readFileSync(file, "utf8"));
  const slot = validateSlotAgainstGrant(grant, slotId, { provider, model, effort, autoFallbackSunset, nowIso });
  requireRule(
    (slot.consumedTurns || 0) < (slot.maxTurns || 1),
    `ERR_GRANT_BUDGET_EXCEEDED: Slot "${slotId}" đã dùng hết trần lượt (${slot.consumedTurns}/${slot.maxTurns}).`
  );
  return { ok: true, readOnlyCheck: true, grantId: grant.grantId, taskId: grant.taskId, slot };
}

export function recordGrantEscalationState(rootDir, taskId, patch = {}) {
  const file = grantFilePath(rootDir, taskId);
  requireRule(fs.existsSync(file), `ERR_GRANT_MISSING: Chưa có Grant cho task "${taskId}".`);
  return withGrantLock(file, () => {
    const grant = JSON.parse(fs.readFileSync(file, "utf8"));
    if (typeof patch.consecutiveQaFails === "number") grant.consecutiveQaFails = patch.consecutiveQaFails;
    if (typeof patch.tradeoffConflict === "boolean") grant.tradeoffConflict = patch.tradeoffConflict;
    if (typeof patch.escalationLocked === "boolean") grant.escalationLocked = patch.escalationLocked;
    if (Array.isArray(patch.lockedDecisions)) grant.lockedDecisions = patch.lockedDecisions;
    atomicWriteJson(file, grant);
    return grant;
  });
}

export function recordInfraAbort(rootDir, taskId, slotId, { reason = "INFRA_ABORT", refundLastTurn = false } = {}) {
  const file = grantFilePath(rootDir, taskId);
  requireRule(fs.existsSync(file), `ERR_GRANT_MISSING: Chưa có Grant cho task "${taskId}".`);
  return withGrantLock(file, () => {
    const grant = JSON.parse(fs.readFileSync(file, "utf8"));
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

export function consumeAssignmentGrantSlot(
  rootDir,
  taskId,
  slotId,
  { provider, model, effort, attemptId = null, autoFallbackSunset = false, nowIso = process.env.HARNESS_NOW_ISO }
) {
  const file = grantFilePath(rootDir, taskId);
  requireRule(
    fs.existsSync(file),
    `ERR_GRANT_MISSING: Chưa có Bảng phân công được Owner duyệt cho task "${taskId}".`
  );
  return withGrantLock(file, () => {
    const grant = JSON.parse(fs.readFileSync(file, "utf8"));
    const slot = validateSlotAgainstGrant(grant, slotId, { provider, model, effort, autoFallbackSunset, nowIso });
    const seenAttempts = Array.isArray(slot.consumedAttemptIds) ? slot.consumedAttemptIds : [];
    if (attemptId && seenAttempts.includes(attemptId)) {
      return { grantId: grant.grantId, taskId: grant.taskId, slot, idempotentReplay: true };
    }
    requireRule(
      (slot.consumedTurns || 0) < (slot.maxTurns || 1),
      `ERR_GRANT_BUDGET_EXCEEDED: Slot "${slotId}" đã dùng hết trần lượt (${slot.consumedTurns}/${slot.maxTurns}).`
    );

    slot.consumedTurns = (slot.consumedTurns || 0) + 1;
    slot.lastConsumedAt = nowIso || new Date().toISOString();
    if (attemptId) {
      seenAttempts.push(attemptId);
      slot.consumedAttemptIds = seenAttempts.slice(-32);
    }
    atomicWriteJson(file, grant);
    return { grantId: grant.grantId, taskId: grant.taskId, slot };
  });
}

function main() {
  const [cmd, ...args] = process.argv.slice(2);
  const rootDir = fs.realpathSync(process.cwd());
  if (cmd === "issue") {
    const specPath = args.find((a) => !a.startsWith("--"));
    requireRule(specPath && fs.existsSync(specPath), "Cách gọi: assignment_grant.mjs issue <grant-spec.json> [--auto-fallback-sunset]");
    const autoFallbackSunset = args.includes("--auto-fallback-sunset");
    const spec = JSON.parse(fs.readFileSync(specPath, "utf8").replace(/^\uFEFF/, ""));
    const issued = issueAssignmentGrant(rootDir, spec, { autoFallbackSunset });
    console.log(JSON.stringify(issued, null, 2));
    return;
  }
  if (cmd === "check") {
    const [taskId, slotId, provider, model, effort] = args.filter((a) => !a.startsWith("--"));
    const autoFallbackSunset = args.includes("--auto-fallback-sunset");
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
    const [taskId, slotId, provider, model, effort] = args.filter((a) => !a.startsWith("--"));
    const autoFallbackSunset = args.includes("--auto-fallback-sunset");
    const attemptIdx = args.indexOf("--attempt-id");
    const attemptId = attemptIdx >= 0 ? args[attemptIdx + 1] : null;
    const res = consumeAssignmentGrantSlot(rootDir, taskId, slotId, {
      provider,
      model,
      effort,
      attemptId,
      autoFallbackSunset,
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }
  requireRule(false, "Cách gọi: assignment_grant.mjs <issue|check|verify> [args...]");
}

if (import.meta.url === `file://${path.resolve(process.argv[1]).replaceAll("\\", "/")}` ||
    path.basename(process.argv[1] || "") === "assignment_grant.mjs") {
  try {
    main();
  } catch (err) {
    console.error(`[assignment_grant] LỖI: ${err.message}`);
    process.exit(err.exitCode || 2);
  }
}

#!/usr/bin/env node
/** Ghi lời thoại của Owner vào sổ theo tháng sau khi che những chuỗi khớp mẫu bí mật. */
import fileSystem from "node:fs";
import filePath from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";

export const VALID_KINDS = Object.freeze([
  "REQUEST",
  "QUESTION",
  "CORRECTION",
  "APPROVAL",
  "RUNTIME_FEEDBACK",
]);

const SECRET_PATTERNS = [
  /mongodb(?:\+srv)?:\/\/[^\s/:@]+:[^\s@]+@/gi,
  /\bBearer\s+[A-Za-z0-9._~+/-]{24,}={0,2}\b/g,
  /\bAIza[\w-]{35}\b/g,
  /\bsk-(?:proj-)?[\w-]{24,}\b/g,
  /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----[\s\S]*?-----END (?:[A-Z0-9]+ )*PRIVATE KEY-----/g,
];

/** Thay chuỗi khớp mẫu bí mật bằng nhãn `[REDACTED]` trước khi ghi sổ. */
export function redactSecrets(text) {
  let redactedText = String(text ?? "");
  for (const pattern of SECRET_PATTERNS) {
    redactedText = redactedText.replace(pattern, "[REDACTED]");
  }
  return redactedText;
}

/** Tạo các phần ngày giờ theo múi giờ địa phương để đặt mã và dấu thời gian cho mục log. */
function formatOffsetTimestamp(date = new Date()) {
  /** Bổ sung số 0 để tháng, ngày, giờ và phút luôn có hai chữ số. */
  const pad = (n) => String(n).padStart(2, "0");
  const tzMinutes = -date.getTimezoneOffset();
  const sign = tzMinutes >= 0 ? "+" : "-";
  const absTz = Math.abs(tzMinutes);
  const hh = pad(Math.floor(absTz / 60));
  const mm = pad(absTz % 60);
  return {
    yyyy: String(date.getFullYear()),
    mm: pad(date.getMonth() + 1),
    dd: pad(date.getDate()),
    isoLocal: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())} ${sign}${hh}:${mm}`,
  };
}

/** Tạm dừng đồng bộ số mili giây đã nhận trong lúc chờ khóa. */
function sleepSync(ms) {
  const shared = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(shared, 0, 0, ms);
}

const OWNER_LOG_LOCK_TIMEOUT_MS = 5000;
const STALE_LOCK_AGE_MS = 30_000;
const LOCK_POLL_INTERVAL_MS = 20;

/** Tạo tệp khóa, thử lại khi khóa đang được giữ và dừng nếu chờ quá lâu.
 * @param {string} lockPath Đường dẫn tệp dùng làm khóa.
 * @param {number} timeoutMs Thời gian chờ tối đa tính bằng mili giây.
 * @throws Khi hệ thống tệp gặp lỗi khác ngoài khóa đang tồn tại hoặc hết thời gian chờ.
 */
function acquireAtomicLock(lockPath, timeoutMs = OWNER_LOG_LOCK_TIMEOUT_MS) {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    try {
      // Chế độ wx chỉ tạo tệp khi đường dẫn chưa tồn tại, để hai lượt ghi cùng tháng dùng chung một khóa.
      const fd = fileSystem.openSync(lockPath, "wx", 0o600);
      fileSystem.writeSync(fd, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
      fileSystem.closeSync(fd);
      return;
    } catch (err) {
      if (err?.code !== "EEXIST") throw err;
      try {
        const lockInfo = fileSystem.statSync(lockPath);
        if (Date.now() - lockInfo.mtimeMs > STALE_LOCK_AGE_MS) {
          fileSystem.rmSync(lockPath, { force: true });
          continue;
        }
      } catch {
        // Chủ khóa có thể vừa xóa tệp. Lượt kế tiếp sẽ thử tạo khóa lại.
      }
      if (Date.now() >= deadline) {
        throw new Error(`ERR_OWNER_LOG_LOCK_TIMEOUT: Không lấy được khóa ${lockPath} sau ${timeoutMs}ms.`);
      }
      sleepSync(LOCK_POLL_INTERVAL_MS);
    }
  }
}

/**
 * Ghi một mục OL vào sổ tháng và trả ID, đường dẫn, loại mục cùng giờ địa phương.
 * @param {object} options Gốc dự án, thông tin người ghi và lời thoại đã nhận từ Owner.
 * @param {string} options.kind Loại mục có trong `VALID_KINDS`, ví dụ `APPROVAL`.
 * @param {string} options.verbatim Lời Owner để chèn dưới dạng trích dẫn Markdown.
 * @throws Khi đầu vào thiếu, loại mục sai, không lấy được khóa hoặc hệ thống tệp báo lỗi.
 */
export function appendOwnerLog({
  rootDir = process.cwd(),
  agentLetter = "A",
  agentRole = "Antigravity — ORCHESTRATOR",
  task = "",
  kind = "",
  title = "",
  verbatim = "",
  recordedIn = "",
  now = new Date(),
} = {}) {
  const letter = String(agentLetter || "").trim().toUpperCase();
  if (!/^[A-Z]$/.test(letter)) {
    throw new Error(`ERR_INVALID_AGENT_LETTER: agentLetter phải là 1 chữ cái A-Z (nhận: "${agentLetter}").`);
  }
  const normalizedKind = String(kind || "").trim().toUpperCase();
  if (!VALID_KINDS.includes(normalizedKind)) {
    throw new Error(`ERR_INVALID_OWNER_LOG_KIND: Loại "${kind}" không hợp lệ (cho phép: ${VALID_KINDS.join(", ")}).`);
  }
  const cleanTitle = redactSecrets(String(title || "").trim());
  if (!cleanTitle) {
    throw new Error("ERR_MISSING_TITLE: Thiếu tiêu đề mục OL-.");
  }
  const cleanRole = redactSecrets(String(agentRole || "Antigravity — ORCHESTRATOR").trim());
  const cleanVerbatim = redactSecrets(String(verbatim || "").trim());
  if (!cleanVerbatim) {
    throw new Error("ERR_MISSING_VERBATIM: Thiếu lời thoại nguyên văn của Owner.");
  }
  const cleanTask = redactSecrets(String(task || "").trim()) || "(chung)";
  const cleanRecorded = redactSecrets(String(recordedIn || "").trim()) || "Ghi nhận vào sổ lời Owner.";

  const ts = formatOffsetTimestamp(now);
  const logDir = filePath.join(rootDir, "docs", "owner-log");
  fileSystem.mkdirSync(logDir, { recursive: true });
  const monthFile = filePath.join(logDir, `${ts.yyyy}-${ts.mm}.md`);
  const lockFile = `${monthFile}.lock`;

  acquireAtomicLock(lockFile);
  try {
    let existing = "";
    if (fileSystem.existsSync(monthFile)) {
      existing = fileSystem.readFileSync(monthFile, "utf8");
    } else {
      existing = `# Owner dialogue log — ${ts.yyyy}-${ts.mm}\n`;
    }

    const dayPrefix = `OL-${ts.yyyy}-${ts.mm}-${ts.dd}-${letter}`;
    const re = new RegExp(`${dayPrefix}(\\d{2})`, "g");
    let highestSequence = 0;
    for (const matchedId of existing.matchAll(re)) {
      const sequence = Number(matchedId[1]);
      if (sequence > highestSequence) highestSequence = sequence;
    }
    const nextId = `${dayPrefix}${String(highestSequence + 1).padStart(2, "0")}`;
    const quotedVerbatim = cleanVerbatim
      .split(/\r?\n/)
      .map((line) => (line.length ? `  > ${line}` : "  >"))
      .join("\n");

    const entry = [
      "",
      `### ${nextId} — ${cleanTitle}`,
      "",
      `- **Lúc:** ${ts.isoLocal}`,
      `- **Agent / vai:** ${cleanRole}`,
      `- **Task:** ${cleanTask}`,
      `- **Loại:** ${normalizedKind}`,
      "- **Lời thoại (nguyên văn):**",
      quotedVerbatim,
      `- **Đã ghi vào:** ${cleanRecorded}`,
      "",
    ].join("\n");

    const separator = existing.endsWith("\n") ? "\n" : "\n\n";
    fileSystem.writeFileSync(monthFile, existing + separator + entry.trimStart(), "utf8");
    return { id: nextId, file: monthFile, kind: normalizedKind, timestamp: ts.isoLocal };
  } finally {
    fileSystem.rmSync(lockFile, { force: true });
  }
}

/** Quyết định bật Fast theo profile, workspace và hạn khuyến mãi.
 * @param {object} options Chính sách, workspace, chế độ profile và thời điểm kiểm tra.
 * @returns {object} Cờ enabled và lý do. Nhánh khuyến mãi còn hiệu lực trả thêm cấu hình Fast.
 */
export function evaluateFastMode({
  policy,
  workspaceType = "PERSONAL",
  profileFastMode = "auto_promo",
  now = new Date(),
} = {}) {
  const mode = String(profileFastMode || policy?.fastModePolicy?.defaultProfileMode || "auto_promo").toLowerCase();
  if (mode === "off") return { enabled: false, reason: "PROFILE_OFF" };
  if (mode === "always_on") return { enabled: true, reason: "PROFILE_ALWAYS_ON" };
  const cutoffIso = policy?.fastModePolicy?.promoCutoffUtc || "2026-12-31T17:00:00Z";
  const allowedWorkspaces = Array.isArray(policy?.fastModePolicy?.promoFreeWorkspaces)
    ? policy.fastModePolicy.promoFreeWorkspaces.map((w) => String(w).toUpperCase())
    : ["BUSINESS"];
  const ws = String(workspaceType || "").toUpperCase();
  if (!allowedWorkspaces.includes(ws)) {
    return { enabled: false, reason: "NON_PROMO_WORKSPACE" };
  }
  const nowMs = now instanceof Date ? now.getTime() : Date.parse(String(now));
  const cutoffMs = Date.parse(cutoffIso);
  if (!Number.isFinite(nowMs) || !Number.isFinite(cutoffMs) || nowMs >= cutoffMs) {
    return { enabled: false, reason: "PROMO_EXPIRED" };
  }
  return { enabled: true, reason: "PROMO_ACTIVE_BUSINESS", configKey: "service_tier", configValue: "fast" };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({
    options: {
      root: { type: "string" },
      agent: { type: "string", default: "A" },
      role: { type: "string", default: "Antigravity — ORCHESTRATOR" },
      task: { type: "string", default: "" },
      kind: { type: "string" },
      title: { type: "string" },
      verbatim: { type: "string" },
      "verbatim-file": { type: "string" },
      recorded: { type: "string", default: "" },
    },
  });
  const verbatimText = values["verbatim-file"]
    ? fileSystem.readFileSync(values["verbatim-file"], "utf8")
    : values.verbatim;
  const result = appendOwnerLog({
    rootDir: values.root ? filePath.resolve(values.root) : process.cwd(),
    agentLetter: values.agent,
    agentRole: values.role,
    task: values.task,
    kind: values.kind,
    title: values.title,
    verbatim: verbatimText,
    recordedIn: values.recorded,
  });
  console.log(JSON.stringify(result));
}

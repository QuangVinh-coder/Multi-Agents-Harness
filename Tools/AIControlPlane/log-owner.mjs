#!/usr/bin/env node
// Công cụ ghi sổ lời Owner nguyên văn (docs/owner-log/YYYY-MM.md) có khóa file nguyên tử (wx)
// chống trùng mã OL- và khóa cứng tập giá trị Loại hợp lệ (R-V2-09, OL-2026-11-26-A32).
import fs from "node:fs";
import path from "node:path";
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

export function redactSecrets(text) {
  let out = String(text ?? "");
  for (const re of SECRET_PATTERNS) {
    out = out.replace(re, "[REDACTED]");
  }
  return out;
}

function formatOffsetTimestamp(date = new Date()) {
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

function sleepSync(ms) {
  const shared = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(shared, 0, 0, ms);
}

function acquireAtomicLock(lockPath, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    try {
      const fd = fs.openSync(lockPath, "wx", 0o600);
      fs.writeSync(fd, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
      fs.closeSync(fd);
      return;
    } catch (err) {
      if (err?.code !== "EEXIST") throw err;
      try {
        const st = fs.statSync(lockPath);
        if (Date.now() - st.mtimeMs > 30_000) {
          fs.rmSync(lockPath, { force: true });
          continue;
        }
      } catch {}
      if (Date.now() >= deadline) {
        throw new Error(`ERR_OWNER_LOG_LOCK_TIMEOUT: Không lấy được khóa ${lockPath} sau ${timeoutMs}ms.`);
      }
      sleepSync(20);
    }
  }
}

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
  const logDir = path.join(rootDir, "docs", "owner-log");
  fs.mkdirSync(logDir, { recursive: true });
  const monthFile = path.join(logDir, `${ts.yyyy}-${ts.mm}.md`);
  const lockFile = `${monthFile}.lock`;

  acquireAtomicLock(lockFile);
  try {
    let existing = "";
    if (fs.existsSync(monthFile)) {
      existing = fs.readFileSync(monthFile, "utf8");
    } else {
      existing = `# Owner dialogue log — ${ts.yyyy}-${ts.mm}\n`;
    }

    const dayPrefix = `OL-${ts.yyyy}-${ts.mm}-${ts.dd}-${letter}`;
    const re = new RegExp(`${dayPrefix}(\\d{2})`, "g");
    let maxSeq = 0;
    for (const m of existing.matchAll(re)) {
      const n = Number(m[1]);
      if (n > maxSeq) maxSeq = n;
    }
    const nextId = `${dayPrefix}${String(maxSeq + 1).padStart(2, "0")}`;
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
    fs.writeFileSync(monthFile, existing + separator + entry.trimStart(), "utf8");
    return { id: nextId, file: monthFile, kind: normalizedKind, timestamp: ts.isoLocal };
  } finally {
    fs.rmSync(lockFile, { force: true });
  }
}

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
    ? fs.readFileSync(values["verbatim-file"], "utf8")
    : values.verbatim;
  const result = appendOwnerLog({
    rootDir: values.root ? path.resolve(values.root) : process.cwd(),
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

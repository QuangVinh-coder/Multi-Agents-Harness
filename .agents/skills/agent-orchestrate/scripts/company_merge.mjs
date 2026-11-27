import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { spawnSync } from "node:child_process";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";

const root = fs.realpathSync(process.cwd());
const directory = "agents/branches/.control/merge";
const reserved = new Set(["BRANCH_HANDOFF.md", "PROMPT.md", "BRANCH_MANIFEST.json", "CONTINUATION_BUNDLE.json"]);
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const time = () => new Date().toISOString();
const registryKey = (branch) => hash(branch);
const stateFile = (branch) => directory + "/" + registryKey(branch) + ".json";

function requireThat(condition, message) {
  if (!condition) throw new Error(message);
}

function safeParts(rel) {
  requireThat(typeof rel === "string" && rel.length > 0 && rel === rel.normalize("NFC"), "Invalid path");
  const parts = rel.split("/");
  for (const part of parts) {
    requireThat(part && part !== "." && part !== ".." && !/[\\:*?"<>|\x00-\x1f~]/u.test(part) &&
      !/[ .]$/.test(part) && !/^(?:con|nul|aux|prn|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(part), "Invalid path component");
  }
  return parts;
}

export function safePath(base, rel, kind = "file") {
  const parts = safeParts(rel);
  let current = base;
  for (const [index, part] of parts.entries()) {
    current = path.join(current, part);
    const st = fs.lstatSync(current, { throwIfNoEntry: false });
    if (!st) continue;
    const isDir = index < parts.length - 1 || kind === "directory";
    requireThat(!st.isSymbolicLink() && (isDir ? st.isDirectory() : st.isFile() && st.nlink === 1), "Untrusted file type: " + rel);
    requireThat(fs.realpathSync.native(current) === current, "Noncanonical path: " + rel);
  }
  return current;
}

function sensitivePart(part) {
  return /^(?:auth\.json$|settings\.local\.json$|company-credentials-|\.env(?:\.|$)|\.ssh$|\.aws$|\.gnupg$|\.npmrc$|\.netrc$|id_(?:rsa|ed25519)|credentials?(?:\.|$)|secrets?(?:\.|$))|\.(?:pem|pfx|p12|key|jks|keystore)$/i.test(part);
}

export function allowedTarget(rel) {
  const parts = safeParts(rel);
  const lower = rel.toLowerCase();
  const top = parts[0].toLowerCase();
  requireThat(!["agents", "library", "logs", "obj", "temp", ".vs", ".plastic", ".git", "usersettings"].includes(top) &&
    !/^(?:\.agents\/skills\/unity-2d-project-guardian|\.claude\/agents)(?:\/|$)/.test(lower) &&
    !/\.(?:sln|csproj|csproj\.lscache)$/i.test(rel) && lower !== ".claude/settings.local.json" &&
    !parts.some(sensitivePart) &&
    ![...reserved].some((name) => name.toLowerCase() === lower), "Forbidden merge path: " + rel);
  return rel;
}

function readBytes(base, rel) {
  const abs = safePath(base, rel);
  return fs.existsSync(abs) ? fs.readFileSync(abs) : null;
}

function checkedContent(bytes) {
  const content = bytes.toString("utf8");
  const secret = /\bBearer\s+[A-Za-z0-9._~+/-]{24,}={0,2}\b|-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----|\bAKIA[A-Z0-9]{16}\b|\bAIza[\w-]{35}\b|\bgh[pousr]_[A-Za-z0-9]{30,}|\bxox[baprs]-[\w-]{10,}|\bsk-(?:proj-)?[\w-]{24,}|\b(?:postgres(?:ql)?|mongodb(?:\+srv)?|mysql|redis|amqp)s?:\/\/[^/\s:@]*:[^@\s/]+@/i;
  requireThat(!secret.test(content), "Possible secret in candidate or evidence");
}

function independentInput(raw) {
  const abs = path.resolve(raw);
  const volume = path.parse(abs).root;
  safePath(volume, path.relative(volume, abs).split(path.sep).join("/"));
  const logical = abs.split(path.sep).join("/").toLowerCase();
  requireThat(!logical.includes("/agents/branches/"), "Use orchestrator-held input outside worker lanes");
  requireThat(!abs.split(path.sep).some((part) => sensitivePart(part) || [".plastic", ".git", "usersettings"].includes(part.toLowerCase())), "Forbidden input");
  const bytes = fs.readFileSync(abs);
  requireThat(bytes.length > 0 && bytes.toString("utf8").trim(), "Empty grant or evidence");
  checkedContent(bytes);
  return bytes;
}

function atomicJson(file, value) {
  const abs = safePath(root, file);
  const tmp = abs + "." + randomUUID() + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { flag: "wx", mode: 0o600, flush: true });
  try {
    fs.renameSync(tmp, abs);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function stateFor(branch) {
  const bytes = readBytes(root, stateFile(branch));
  requireThat(bytes, "Company grant missing");
  const state = JSON.parse(bytes);
  requireThat(state.branch === branch && state.version === 1, "Invalid grant registry");
  return state;
}

export function companyStatus(branch) {
  if (!fs.existsSync(safePath(root, stateFile(branch)))) return null;
  const state = stateFor(branch);
  if (state.receipt) return "INTEGRATED";
  if (state.intent) return "MERGING";
  return "ACTIVE";
}

export function companyStateOrNull(branch) {
  if (!fs.existsSync(safePath(root, stateFile(branch)))) return null;
  return stateFor(branch);
}

export function appendCompanyAuthorLineage(branch, newAccount) {
  if (!fs.existsSync(safePath(root, stateFile(branch)))) return null;
  const state = stateFor(branch);
  requireThat(!state.intent && !state.receipt, "Cannot rotate account on closed or merging candidate");
  const id = (value) => typeof value === "string" && /^[a-z0-9][a-z0-9_.:@/-]{0,149}$/i.test(value);
  requireThat(id(newAccount), "Invalid new account identifier");
  const reviewers = new Set([state.qa, ...Object.values(state.ctos)].map((s) => s.toLowerCase()));
  requireThat(!reviewers.has(newAccount.toLowerCase()), "New account in authorLineage conflicts with assigned QA/CTO");
  const lineage = Array.isArray(state.authorLineage) ? [...state.authorLineage] : [state.author];
  if (!lineage.some((a) => a.toLowerCase() === newAccount.toLowerCase())) {
    lineage.push(newAccount);
  }
  state.authorLineage = lineage;
  atomicJson(stateFile(branch), state);
  return state.authorLineage;
}

function allStates() {
  const dir = safePath(root, directory, "directory");
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((file) => file.endsWith(".json")).map((file) => {
    const state = JSON.parse(readBytes(root, directory + "/" + file));
    requireThat(state.version === 1 && registryKey(state.branch) + ".json" === file, "Invalid grant registry");
    return state;
  });
}

function overlaps(a, b) {
  const x = a.toLowerCase(), y = b.toLowerCase();
  return x === y || x.startsWith(y + "/") || y.startsWith(x + "/");
}

export function guardDirect(cmd, info, files = []) {
  for (const state of allStates()) {
    if (!state.receipt && ((cmd === "clean" && overlaps(state.branch, info.rel)) ||
        (cmd === "init" && info.taskRel === path.posix.dirname(state.branch)) ||
        (cmd === "integrate" && files.some((file) => state.allowedFiles.some((protectedFile) => overlaps(protectedFile, file)))))) {
      throw new Error("Active company grant protects lane or destination");
    }
    if (cmd !== "clean" && state.branch === info.rel) throw new Error("Use company command for this branch");
  }
}

export async function withWriterLock(action) {
  const id = "do-an3-company-" + hash(process.platform === "win32" ? root.toLowerCase() : root).slice(0, 32);
  const endpoint = process.platform === "win32" ? "\\\\.\\pipe\\" + id :
    process.platform === "linux" ? "\0" + id : path.join(os.tmpdir(), id + ".sock");
  const lock = net.createServer((socket) => socket.destroy());
  await new Promise((resolve, reject) => {
    lock.once("error", () => reject(new Error("Writer lock unavailable")));
    lock.listen(endpoint, resolve);
  });
  try {
    return action();
  } finally {
    await new Promise((resolve) => lock.close(resolve));
  }
}

function checkGrant(grant) {
  const id = (value) => typeof value === "string" && /^[a-z0-9][a-z0-9_.:@/-]{0,149}$/i.test(value);
  requireThat(grant && id(grant.ticket) && id(grant.author) && id(grant.qa) && grant.ctos &&
    typeof grant.ctos === "object" && !Array.isArray(grant.ctos), "Invalid grant");
  const domains = Object.keys(grant.ctos);
  requireThat(domains.length && new Set(domains.map((domain) => domain.toLowerCase())).size === domains.length && domains.every((domain) => /^[a-z][a-z0-9_-]{0,48}$/i.test(domain) &&
    !["constructor", "prototype"].includes(domain.toLowerCase())) && domains.includes(grant.mergeCto), "Invalid CTO domains or mergeCto");
  const rawLineage = Array.isArray(grant.authorLineage) && grant.authorLineage.length > 0
    ? grant.authorLineage
    : [grant.author];
  requireThat(rawLineage.every(id) && rawLineage.some((a) => a.toLowerCase() === grant.author.toLowerCase()), "Invalid authorLineage");
  const uniqueLineage = [];
  for (const item of rawLineage) {
    if (!uniqueLineage.some((x) => x.toLowerCase() === item.toLowerCase())) uniqueLineage.push(item);
  }
  const reviewers = [grant.qa, ...Object.values(grant.ctos)];
  requireThat(reviewers.every(id) && new Set(reviewers.map((s) => s.toLowerCase())).size === reviewers.length, "Reviewers must be independent");
  const lineageLower = new Set(uniqueLineage.map((s) => s.toLowerCase()));
  requireThat(!reviewers.some((r) => lineageLower.has(r.toLowerCase())), "Actors must be independent across entire authorLineage");
  requireThat(Array.isArray(grant.allowedFiles) && grant.allowedFiles.length > 0, "Missing file grant");
  const files = grant.allowedFiles.map(allowedTarget).sort();
  requireThat(!files.some((file, index) => files.slice(index + 1).some((other) => overlaps(file, other))), "Duplicate or overlapping paths");
  return { files, authorLineage: uniqueLineage };
}

function init(info, file) {
  const grant = JSON.parse(independentInput(file).toString("utf8").replace(/^\uFEFF/, ""));
  const { files, authorLineage } = checkGrant(grant);
  const branchDir = safePath(root, info.rel, "directory");
  const taskDir = safePath(root, info.taskRel, "directory");
  requireThat(!fs.existsSync(branchDir) && !fs.existsSync(safePath(root, stateFile(info.rel))), "Lane already initialized");
  requireThat(!fs.existsSync(taskDir) || fs.readdirSync(taskDir).length === 0, "Stage conflict cluster before requesting company review");
  for (const other of allStates()) {
    requireThat(other.ticket !== grant.ticket && (other.receipt || !other.allowedFiles.some((p) => files.some((f) => overlaps(p, f)))), "Ticket or destination already reserved");
  }
  const baseline = Object.create(null);
  const copies = new Map();
  for (const file of files) {
    const bytes = readBytes(root, file);
    if (bytes) checkedContent(bytes);
    baseline[file] = bytes ? hash(bytes) : null;
    if (bytes) copies.set(file, bytes);
  }
  const keyDir = fs.mkdtempSync(path.join(os.tmpdir(), "company-credentials-"));
  const credentialHashes = {};
  function issue(role) {
    const keyPath = path.join(keyDir, randomUUID());
    const value = randomBytes(32).toString("hex");
    fs.writeFileSync(keyPath, value, { mode: 0o600, flag: "wx" });
    credentialHashes[role] = hash(value);
    return keyPath;
  }
  const credentials = { qa: issue("qa"), ctos: Object.fromEntries(Object.keys(grant.ctos).map((domain) => [domain, issue("cto-" + domain)])) };
  const state = { version: 1, branch: info.rel, ticket: grant.ticket, author: grant.author, authorLineage, qa: grant.qa, ctos: grant.ctos,
    mergeCto: grant.mergeCto, allowedFiles: files, baseline, credentialHashes, history: [], intent: null, receipt: null };
  const registry = safePath(root, directory, "directory");
  fs.mkdirSync(registry, { recursive: true });
  atomicJson(stateFile(info.rel), state);
  fs.mkdirSync(branchDir, { recursive: true });
  for (const [file, bytes] of copies) {
    const dest = safePath(branchDir, file);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, bytes, { flag: "wx" });
  }
  atomicJson(info.rel + "/BRANCH_MANIFEST.json", { branch: info.rel, taskDir: info.taskRel, ...info, status: "INITIALIZED", assignedTask: grant.ticket, activeAccount: grant.author, authorLineage, allowedFiles: files, baselineHashes: Object.fromEntries(Object.entries(baseline).filter(([, value]) => value).map(([file, value]) => [file, value.toUpperCase()])), createdAt: time() });
  return { ticket: grant.ticket, branch: info.rel, authorLineage, credentials };
}

function inspect(state) {
  const branch = safePath(root, state.branch, "directory");
  const siblings = fs.readdirSync(path.dirname(branch));
  requireThat(siblings.length === 1 && siblings[0] === path.basename(branch), "Conflict cluster requires a single reviewed staging candidate");
  const files = new Map();
  function visit(dir = "") {
    for (const entry of fs.readdirSync(path.join(branch, dir), { withFileTypes: true })) {
      const rel = dir ? dir + "/" + entry.name : entry.name;
      safePath(branch, rel, entry.isDirectory() ? "directory" : "file");
      if (reserved.has(rel)) {
        requireThat(entry.isFile(), "Invalid handoff metadata");
      } else if (entry.isDirectory()) {
        requireThat(state.allowedFiles.some((file) => file.startsWith(rel + "/")), "Undeclared directory: " + rel);
        visit(rel);
      } else {
        requireThat(state.allowedFiles.includes(rel), "Undeclared file: " + rel);
        const bytes = readBytes(branch, rel);
        checkedContent(bytes);
        files.set(rel, { file: rel, sha256: hash(bytes), bytes });
      }
    }
  }
  visit();
  for (const file of state.allowedFiles) requireThat(state.baseline[file] === null || files.has(file), "Missing granted baseline file: " + file);
  const dirty = state.allowedFiles.map((f) => files.get(f)).filter((entry) => entry && state.baseline[entry.file] !== entry.sha256);
  requireThat(dirty.length, "No changed files");
  const manifest = dirty.map(({ file, sha256 }) => ({ file, sha256 }));
  const revision = hash(JSON.stringify([state.ticket, state.branch, state.author, state.allowedFiles, state.baseline, manifest]));
  return { revision, dirty, manifest };
}

function readStdinBounded(timeoutMs = 3000) {
  const clamped = Math.min(5000, Math.max(500, Number(process.env.COMPANY_CREDENTIAL_TIMEOUT_MS || timeoutMs) || 3000));
  const res = spawnSync(
    process.execPath,
    [
      "-e",
      "let d='';process.stdin.setEncoding('utf8');process.stdin.on('data',c=>d+=c);process.stdin.on('end',()=>process.stdout.write(d));",
    ],
    { stdio: [0, "pipe", "ignore"], timeout: clamped, encoding: "utf8" }
  );
  if (res.error && res.error.code === "ETIMEDOUT") {
    throw new Error(`ERR_CREDENTIAL_TIMEOUT: Stdin credential read timed out after ${clamped}ms`);
  }
  requireThat(res.status === 0, "ERR_CREDENTIAL_TIMEOUT: Failed to read credential from stdin");
  return String(res.stdout || "").trim();
}

function authenticate(state, role) {
  const expected = state.credentialHashes[role];
  requireThat(typeof expected === "string", "Unassigned role");
  let rawToken = "";
  const credFile = process.env.COMPANY_CREDENTIAL_FILE;
  if (credFile) {
    rawToken = independentInput(credFile).toString("utf8").trim();
  } else {
    requireThat(!process.stdin.isTTY, "ERR_CREDENTIAL_TIMEOUT: Missing piped credential on stdin (TTY detected)");
    rawToken = readStdinBounded(3000);
  }
  requireThat(rawToken.length > 0, "ERR_CREDENTIAL_TIMEOUT: Empty credential input");
  const supplied = hash(rawToken);
  requireThat(timingSafeEqual(Buffer.from(expected), Buffer.from(supplied)), "Invalid role credential");
}

function saveEvidenceSnapshot(state, role, bytes, sha256) {
  const snapDir = safePath(root, directory + "/evidence", "directory");
  fs.mkdirSync(snapDir, { recursive: true });
  const seq = state.history.length + 1;
  const safeRole = String(role).replace(/[^a-z0-9_-]/gi, "_");
  const snapRel = `${directory}/evidence/${registryKey(state.branch)}-${safeRole}-r${seq}-${sha256.slice(0, 12)}.md`;
  const snapAbs = safePath(root, snapRel);
  if (!fs.existsSync(snapAbs)) {
    fs.writeFileSync(snapAbs, bytes, { flag: "wx", mode: 0o600, flush: true });
  }
  return snapRel;
}

function readEvidenceRecordBytes(rec) {
  if (rec.evidenceSnapshot) {
    const snapBytes = readBytes(root, rec.evidenceSnapshot);
    if (snapBytes !== null) {
      checkedContent(snapBytes);
      return snapBytes;
    }
  }
  return independentInput(rec.evidence);
}

function verifyOwnerLogHasId(olId, needle = "") {
  requireThat(/^OL-\d{4}-\d{2}-\d{2}-[A-Z]\d{2}$/.test(String(olId || "")), `ERR_INVALID_OWNER_WAIVER_ID: ${olId}`);
  const ym = olId.slice(3, 10);
  const logPath = path.join(root, "docs", "owner-log", `${ym}.md`);
  requireThat(fs.existsSync(logPath), `ERR_OWNER_WAIVER_NOT_FOUND: Không tìm thấy sổ owner-log ${ym}.md`);
  const content = fs.readFileSync(logPath, "utf8");
  const marker = `### ${olId}`;
  const idx = content.indexOf(marker);
  requireThat(idx >= 0, `ERR_OWNER_WAIVER_NOT_FOUND: Không tìm thấy mã ${olId} trong docs/owner-log/${ym}.md`);
  if (needle) {
    const nextIdx = content.indexOf("\n### OL-", idx + marker.length);
    const section = content.slice(idx, nextIdx >= 0 ? nextIdx : content.length);
    requireThat(section.includes(needle), `ERR_OWNER_WAIVER_SCOPE_MISMATCH: Mục ${olId} không nhắc tới "${needle}"`);
  }
}

function verifyRiskRegisterHasId(rkId) {
  requireThat(/^RK-\d{3,}$/.test(String(rkId || "")), `ERR_INVALID_BACKLOG_ID: ${rkId}`);
  const rkPath = path.join(root, "docs", "RISK_REGISTER.md");
  requireThat(fs.existsSync(rkPath), "ERR_RISK_REGISTER_MISSING: Thiếu docs/RISK_REGISTER.md");
  const content = fs.readFileSync(rkPath, "utf8");
  requireThat(new RegExp(`\\|\\s*${rkId}\\s*\\|`).test(content), `ERR_BACKLOG_ID_NOT_FOUND: Chưa ghi ${rkId} trong docs/RISK_REGISTER.md`);
}

function verdict(state, snapshot, role, actor, revision, decision, file) {
  requireThat(!state.intent && !state.receipt && snapshot.revision === revision, "Stale or closed revision");
  const lineage = Array.isArray(state.authorLineage) ? state.authorLineage : [state.author];
  requireThat(!lineage.some((a) => a.toLowerCase() === String(actor).toLowerCase()), "Author lineage cannot review own candidate");
  const allowed = role === "qa" ? ["PASS", "FAIL"] : ["APPROVE", "REJECT"];
  requireThat(allowed.includes(decision), "Invalid verdict");
  const bytes = independentInput(file);
  const sha = hash(bytes);
  const evidenceSnapshot = saveEvidenceSnapshot(state, role, bytes, sha);
  const record = { role, actor, revision, decision, evidenceSha256: sha, evidence: path.resolve(file), evidenceSnapshot, at: time() };
  state.history.push(record);
  atomicJson(stateFile(state.branch), state);
  return record;
}

function hasBlockingDefectTag(text) {
  for (const line of String(text || "").split(/\r?\n/)) {
    if (!/\b(?:VERIFIED_FAIL|SECURITY_DEFECT)\b/.test(line)) continue;
    // Bỏ qua câu phủ định tường minh kiểu "0 SECURITY_DEFECT", "no VERIFIED_FAIL", "Không phát hiện SECURITY_DEFECT"
    const cleaned = line
      .replace(/\b(?:0|no|none|zero)\s+(?:VERIFIED_FAIL|SECURITY_DEFECT)\b/gi, "")
      .replace(/không\s+(?:có|phát\s+hiện|tồn\s+tại|ghi\s+nhận)[^\n.;]{0,40}\b(?:VERIFIED_FAIL|SECURITY_DEFECT)\b/gi, "")
      .replace(/\b(?:VERIFIED_FAIL|SECURITY_DEFECT)\s*[:=]\s*(?:0|none|false)\b/gi, "");
    if (/\b(?:VERIFIED_FAIL|SECURITY_DEFECT)\b/.test(cleaned)) return true;
  }
  return false;
}
function parseArbitrateOptions(extraArgs) {
  const opts = {
    attestationFile: null,
    category: "SUBJECTIVE_UX",
    tier: "TIER_A",
    ownerWaiverOlId: null,
    backlogId: null,
  };
  for (let i = 0; i < extraArgs.length; i++) {
    const a = extraArgs[i];
    if (a === "--category" && extraArgs[i + 1]) opts.category = String(extraArgs[++i]).toUpperCase();
    else if (a === "--tier" && extraArgs[i + 1]) opts.tier = String(extraArgs[++i]).toUpperCase();
    else if (a === "--owner-waiver" && extraArgs[i + 1]) opts.ownerWaiverOlId = String(extraArgs[++i]);
    else if (a === "--backlog-id" && extraArgs[i + 1]) opts.backlogId = String(extraArgs[++i]);
    else if (!a.startsWith("--") && !opts.attestationFile) opts.attestationFile = a;
    else requireThat(false, `Invalid arbitration option: ${a}`);
  }
  return opts;
}

function arbitrate(state, snapshot, domain, revision, decision, file, extraArgs = []) {
  requireThat(!state.intent && !state.receipt && snapshot.revision === revision, "Stale or closed revision");
  const actor = state.ctos[domain];
  requireThat(typeof actor === "string", "Unknown CTO domain");
  const lineage = Array.isArray(state.authorLineage) ? state.authorLineage : [state.author];
  requireThat(!lineage.some((a) => a.toLowerCase() === String(actor).toLowerCase()), "Author lineage cannot arbitrate own candidate");
  const normalizedDecision =
    decision === "FORCE_FIX" ? "RETURN_TO_FIX" : decision === "BLOCK_OWNER" ? "ESCALATE_OWNER" : decision;
  const allowed = ["ARBITRATED_PASS", "RETURN_TO_FIX", "ESCALATE_OWNER"];
  requireThat(allowed.includes(normalizedDecision), "Invalid arbitration decision");

  const opts = Array.isArray(extraArgs) ? parseArbitrateOptions(extraArgs) : { attestationFile: extraArgs || null, category: "SUBJECTIVE_UX", tier: "TIER_A", ownerWaiverOlId: null, backlogId: null };
  const allowedCategories = new Set([
    "SUBJECTIVE_UX",
    "OUT_OF_TIER_THREAT",
    "PHYSICAL_TRADEOFF_LOCKED",
    "DEFERRED_TO_BACKLOG",
    "OWNER_ACCEPTED_RISK",
    "VERIFIED_FAIL",
    "SECURITY_DEFECT",
  ]);
  requireThat(allowedCategories.has(opts.category), `Invalid arbitration category: ${opts.category}`);
  requireThat(["TIER_A", "TIER_B", "TIER_C"].includes(opts.tier), `Invalid threat tier: ${opts.tier}`);

  const qaRecords = state.history.filter((item) => item.role === "qa");
  const totalQaFails = qaRecords.filter((item) => item.decision === "FAIL").length;
  let consecutiveQaFails = 0;
  const trailingQaFailRecords = [];
  for (let i = qaRecords.length - 1; i >= 0; i--) {
    if (qaRecords[i].decision === "FAIL") {
      consecutiveQaFails++;
      trailingQaFailRecords.push(qaRecords[i]);
    } else {
      break;
    }
  }
  requireThat(
    consecutiveQaFails >= 2 || totalQaFails >= 3 || opts.category === "PHYSICAL_TRADEOFF_LOCKED",
    "ERR_ARBITRATION_REQUIRES_QA_CAP: Arbitration requires 2 consecutive QA_FAIL, 3 total QA_FAIL records, or PHYSICAL_TRADEOFF_LOCKED"
  );

  const evidenceBytes = independentInput(file);
  const evidenceText = evidenceBytes.toString("utf8");
  const qaFailsToCheck = [
    ...new Set([
      ...trailingQaFailRecords,
      ...qaRecords.filter((item) => item.decision === "FAIL" && item.revision === revision),
    ]),
  ];

  let attestationSha256 = null;
  if (normalizedDecision === "ARBITRATED_PASS") {
    requireThat(
      opts.category !== "VERIFIED_FAIL" && opts.category !== "SECURITY_DEFECT",
      "ERR_ARBITRATION_CANNOT_OVERRIDE_VERIFIED_FAIL: Cannot arbitrate PASS for VERIFIED_FAIL or SECURITY_DEFECT"
    );
    if (opts.tier === "TIER_C" && ["OUT_OF_TIER_THREAT", "DEFERRED_TO_BACKLOG", "OWNER_ACCEPTED_RISK"].includes(opts.category)) {
      requireThat(false, "ERR_TIER_C_WAIVER_FORBIDDEN: Không được dùng ARBITRATED_PASS/Waiver bỏ qua lỗi trên TIER_C (DS/Backend/PayOS/Secret).");
    }
    if (opts.category === "OWNER_ACCEPTED_RISK" || opts.ownerWaiverOlId) {
      verifyOwnerLogHasId(opts.ownerWaiverOlId);
      verifyRiskRegisterHasId(opts.backlogId);
    } else if (opts.category === "DEFERRED_TO_BACKLOG") {
      verifyRiskRegisterHasId(opts.backlogId);
    }
    requireThat(
      !hasBlockingDefectTag(evidenceText),
      "ERR_ARBITRATION_CANNOT_OVERRIDE_VERIFIED_FAIL: CTO evidence contains verified failure or security defect"
    );
    requireThat(
      !/\bexitCode["']?\s*[:=]\s*(?!0\b)-?\d+\b/i.test(evidenceText),
      "ERR_ARBITRATION_CANNOT_OVERRIDE_VERIFIED_FAIL: CTO evidence reported non-zero exitCode"
    );
    for (const qaRec of qaFailsToCheck) {
      const qaBytes = readEvidenceRecordBytes(qaRec);
      requireThat(hash(qaBytes) === qaRec.evidenceSha256, "ERR_QA_EVIDENCE_TAMPERED: QA evidence changed after review");
      const qaText = qaBytes.toString("utf8");
      requireThat(
        !hasBlockingDefectTag(qaText),
        "ERR_ARBITRATION_CANNOT_OVERRIDE_VERIFIED_FAIL: Raw QA finding contains verified failure or security defect"
      );
      requireThat(
        !/\bexitCode["']?\s*[:=]\s*(?!0\b)-?\d+\b/i.test(qaText),
        "ERR_ARBITRATION_CANNOT_OVERRIDE_VERIFIED_FAIL: Raw QA finding reported non-zero exitCode"
      );
    }
    if (opts.attestationFile) {
      const attestBytes = independentInput(opts.attestationFile);
      attestationSha256 = hash(attestBytes);
      const attest = JSON.parse(attestBytes.toString("utf8").replace(/^\uFEFF/, ""));
      requireThat(attest.candidateMerkleHash === revision, "ERR_ATTESTATION_REVISION_MISMATCH");
      requireThat(attest.exitCode === 0, "ERR_ATTESTATION_NON_ZERO_EXIT: Execution attestation reported non-zero exitCode");
    }
  }

  const evSha = hash(evidenceBytes);
  const evidenceSnapshot = saveEvidenceSnapshot(state, "arb-" + domain, evidenceBytes, evSha);
  const record = {
    role: "cto-" + domain,
    kind: "ARBITRATION",
    actor,
    revision,
    decision: normalizedDecision,
    category: opts.category,
    tier: opts.tier,
    ownerWaiverOlId: opts.ownerWaiverOlId,
    backlogId: opts.backlogId,
    needsOwnerAck: normalizedDecision === "ARBITRATED_PASS",
    evidenceSha256: evSha,
    evidence: path.resolve(file),
    evidenceSnapshot,
    attestationSha256,
    at: time(),
  };
  state.history.push(record);
  atomicJson(stateFile(state.branch), state);
  return record;
}

function preCtoCheck(state, revision) {
  const snapshot = inspect(state);
  const branchDir = safePath(root, state.branch, "directory");
  const handoffPath = path.join(branchDir, "BRANCH_HANDOFF.md");
  const qaForRev = state.history.filter((h) => h.role === "qa" && h.revision === revision);
  const missing = [];
  if (snapshot.revision !== revision) missing.push("REVISION_MISMATCH");
  if (!fs.existsSync(handoffPath)) missing.push("MISSING_BRANCH_HANDOFF");
  if (qaForRev.length === 0) missing.push("MISSING_QA_VERDICT_FOR_REVISION");
  return {
    ticket: state.ticket,
    branch: state.branch,
    revision: snapshot.revision,
    requestedRevision: revision,
    dirtyFileCount: snapshot.manifest.length,
    qaVerdictsForRevision: qaForRev.map((q) => ({ decision: q.decision, at: q.at, evidenceSnapshot: q.evidenceSnapshot || q.evidence })),
    readyForCto: missing.length === 0,
    missing,
  };
}

function closeOwnerOverride(state, revision, ownerOlId, receiptFile) {
  if (state.receipt) {
    requireThat(state.receipt.revision === revision, "Another revision already closed");
    return state.receipt;
  }
  verifyOwnerLogHasId(ownerOlId);
  const receiptBytes = independentInput(receiptFile);
  const parsed = JSON.parse(receiptBytes.toString("utf8").replace(/^\uFEFF/, ""));
  requireThat(parsed.ticket === state.ticket && parsed.revision === revision, "Receipt ticket/revision mismatch");
  requireThat(Array.isArray(parsed.files) && parsed.files.length > 0, "Receipt missing files manifest");
  for (const entry of parsed.files) {
    requireThat(state.allowedFiles.includes(entry.file), "Receipt file outside grant: " + entry.file);
    const bytes = readBytes(root, entry.file);
    requireThat(bytes !== null && hash(bytes) === entry.sha256, "Main-tree byte mismatch for override file: " + entry.file);
  }
  const closedReceipt = {
    ticket: state.ticket,
    branch: state.branch,
    revision,
    integrationMode: "OWNER_DIRECT_OVERRIDE",
    ownerDecisionOlId: ownerOlId,
    receiptEvidenceSha256: hash(receiptBytes),
    receiptEvidence: path.resolve(receiptFile),
    authorLineage: state.authorLineage || [state.author],
    files: parsed.files,
    preservedHistoryCount: state.history.length,
    closedAt: time(),
  };
  state.receipt = closedReceipt;
  atomicJson(stateFile(state.branch), state);
  return closedReceipt;
}

function integrate(state, revision) {
  if (state.receipt) {
    requireThat(state.receipt.revision === revision, "Another revision already integrated");
    return state.receipt;
  }
  const snapshot = inspect(state);
  requireThat(snapshot.revision === revision, "Revision changed");
  const recover = state.intent !== null;
  requireThat(!recover || state.intent.revision === revision, "Pending merge belongs to another revision");

  if (!recover) {
    for (const file of state.allowedFiles) {
      const actual = currentHash(file);
      const expectedBaseline = state.baseline[file];
      requireThat(actual === expectedBaseline, "ERR_MAIN_TREE_DRIFT: Main tree changed since lane init: " + file);
    }
  }

  let needsOwnerAck = false;
  const latestQaGate = state.history.findLast(
    (item) => item.revision === revision && (item.role === "qa" || item.kind === "ARBITRATION")
  );
  let qaApproval = null;
  if (latestQaGate) {
    if (latestQaGate.role === "qa" && latestQaGate.decision === "PASS") {
      qaApproval = latestQaGate;
    } else if (latestQaGate.kind === "ARBITRATION" && latestQaGate.decision === "ARBITRATED_PASS") {
      qaApproval = latestQaGate;
      needsOwnerAck = true;
    }
  }
  requireThat(Boolean(qaApproval), "Missing current approval for qa");
  requireThat(hash(independentInput(qaApproval.evidence)) === qaApproval.evidenceSha256, "Evidence changed after review");

  const ctoRoles = Object.keys(state.ctos).map((domain) => "cto-" + domain);
  const ctoApprovals = ctoRoles.map((role) => {
    const latestCtoVerdict = state.history.findLast((item) => item.role === role && !item.kind && item.revision === revision);
    const latestRoleEvent = state.history.findLast((item) => item.role === role && item.revision === revision);
    requireThat(latestCtoVerdict?.decision === "APPROVE", "Missing current approval for " + role);
    requireThat(
      !latestRoleEvent?.kind || latestRoleEvent.decision === "ARBITRATED_PASS",
      "Latest arbitration revoked approval for " + role
    );
    requireThat(hash(independentInput(latestCtoVerdict.evidence)) === latestCtoVerdict.evidenceSha256, "Evidence changed after review");
    return latestCtoVerdict;
  });
  const approvals = [qaApproval, ...ctoApprovals];
  const transaction = recover ? state.intent.transaction : randomUUID();
  requireThat(typeof transaction === "string" && /^[0-9a-f-]{36}$/.test(transaction), "Invalid merge journal");
  const workRel = directory + "/" + transaction;
  const workDir = safePath(root, workRel, "directory");
  const dirty = new Map(snapshot.dirty.map((entry, index) => [entry.file, {
    ...entry, stage: path.join(workDir, index + ".ready"), backup: path.join(workDir, index + ".before"),
  }]));
  for (const entry of dirty.values()) {
    if (!recover || !fs.existsSync(entry.stage)) continue;
    const staged = fs.lstatSync(entry.stage);
    if (staged.nlink === 1) continue;
    const parent = path.posix.dirname(entry.file);
    if (parent !== ".") safePath(root, parent, "directory");
    const target = fs.lstatSync(path.join(root, entry.file), { throwIfNoEntry: false });
    requireThat(staged.isFile() && staged.nlink === 2 && target?.isFile() &&
      target.dev === staged.dev && target.ino === staged.ino, "Unexpected pending file link");
    fs.unlinkSync(entry.stage);
  }
  function currentHash(file) {
    const bytes = readBytes(root, file);
    return bytes ? hash(bytes) : null;
  }
  for (const file of state.allowedFiles) {
    const actual = currentHash(file);
    const entry = dirty.get(file);
    const retiring = recover && actual === null && entry && fs.existsSync(entry.backup) &&
      hash(fs.readFileSync(entry.backup)) === state.baseline[file];
    requireThat(actual === state.baseline[file] || retiring || (recover && actual === entry?.sha256), "Owner baseline changed: " + file);
  }
  if (!recover) {
    fs.mkdirSync(workDir);
    state.intent = { revision, transaction, started: time(), files: snapshot.manifest };
    atomicJson(stateFile(state.branch), state);
  }
  for (const entry of dirty.values()) {
    const actual = currentHash(entry.file);
    if (recover && actual === entry.sha256) continue;
    const dest = safePath(root, entry.file);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const baseline = state.baseline[entry.file];
    if (baseline !== null && !fs.existsSync(entry.backup)) {
      requireThat(actual === baseline, "Owner baseline changed: " + entry.file);
      fs.renameSync(dest, entry.backup);
      if (hash(fs.readFileSync(entry.backup)) !== baseline) {
        fs.linkSync(entry.backup, dest);
        fs.unlinkSync(entry.backup);
        throw new Error("Owner edit retained: " + entry.file);
      }
    }
    if (baseline !== null) requireThat(hash(fs.readFileSync(entry.backup)) === baseline, "Backup differs from baseline");
    const stage = safePath(workDir, path.basename(entry.stage));
    fs.writeFileSync(stage, entry.bytes, { flush: true, mode: 0o600 });
    fs.linkSync(stage, dest);
    fs.unlinkSync(stage);
  }
  for (const entry of dirty.values()) requireThat(currentHash(entry.file) === entry.sha256, "Post-merge hash mismatch");
  state.receipt = { ticket: state.ticket, branch: state.branch, revision, actor: state.ctos[state.mergeCto], authorLineage: state.authorLineage || [state.author], needsOwnerAck, files: snapshot.manifest, approvals, at: time() };
  atomicJson(stateFile(state.branch), state);
  return state.receipt;
}

export function companyCommand(cmd, info, args) {
  if (cmd === "company-arbitrate") {
    requireThat(args.length >= 4, "Invalid company command arguments");
    const state = stateFor(info.rel);
    authenticate(state, "cto-" + args[0]);
    return arbitrate(state, inspect(state), args[0], args[1], args[2], args[3], args.slice(4));
  }
  if (cmd === "company-pre-cto-check") {
    requireThat(args.length === 1, "Invalid company command arguments");
    const state = stateFor(info.rel);
    return preCtoCheck(state, args[0]);
  }
  if (cmd === "company-close-override") {
    requireThat(args.length === 3, "Invalid company command arguments");
    const state = stateFor(info.rel);
    return closeOwnerOverride(state, args[0], args[1], args[2]);
  }
  const sizes = { "company-init": 1, "company-revision": 0, "company-qa": 3, "company-cto": 4, "company-integrate": 1 };
  requireThat(Object.hasOwn(sizes, cmd) && args.length === sizes[cmd], "Invalid company command arguments");
  if (cmd === "company-init") return init(info, args[0]);
  const state = stateFor(info.rel);
  if (cmd === "company-integrate") {
    authenticate(state, "cto-" + state.mergeCto);
    return integrate(state, args[0]);
  }
  if (cmd === "company-revision") {
    const snapshot = inspect(state);
    return { ticket: state.ticket, revision: snapshot.revision, authorLineage: state.authorLineage || [state.author], files: snapshot.manifest };
  }
  const role = cmd === "company-qa" ? "qa" : "cto-" + args[0];
  authenticate(state, role);
  const actor = cmd === "company-qa" ? state.qa : state.ctos[args[0]];
  return verdict(state, inspect(state), role, actor, ...args.slice(-3));
}

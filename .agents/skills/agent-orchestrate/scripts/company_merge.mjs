/** Điều phối tích hợp nhánh Company theo revision và bằng chứng đã ký của QA, CTO. */
import fileSystem from "node:fs";
import os from "node:os";
import filePath from "node:path";
import { spawnSync } from "node:child_process";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { computeMerkleRevision, hashPhysicalProjectRoot, readPhysicalManifest, withProjectWriterLock } from "../../../../Tools/AgentHarness/src/core/integration_receipt_bridge.mjs";
import { computeThreeWayPlan, executeThreeWayIntegration } from "../../../../Tools/AgentHarness/src/core/three_way_synchronization.mjs";
import { applyTextFormat, normalizeLfNoBom, syncDirectory } from "../../../../Tools/AgentHarness/src/core/safe_file_system_operation.mjs";
import { readIntegrationJournal } from "../../../../Tools/AgentHarness/src/core/rollback_journal.mjs";
import {
  extractAcceptanceEvidencePacket,
  normalizeRequiredAcceptanceCriteria,
  verifyAcceptanceEvidencePacket,
} from "../../../../Tools/AgentHarness/src/core/acceptance_evidence_gate.mjs";
import {
  createRemediationAttemptLedger,
  detectWaitForGraphCycle,
} from "../../../../Tools/AgentHarness/src/core/remediation_attempt_ledger.mjs";
import { recordUnifiedQaOutcome } from "./assignment_grant.mjs";

const root = fileSystem.realpathSync.native(process.cwd());
const directory = "agents/branches/.control/merge";
const ledgerDirectory = "agents/branches/.control/ledger";
const PASSING_ACCEPTANCE_STATUS_SET = new Set(["PASS", "FIX_VERIFIED", "FULL_ACCEPTED"]);
const reserved = new Set(["BRANCH_HANDOFF.md", "PROMPT.md", "BRANCH_MANIFEST.json", "CONTINUATION_BUNDLE.json"]);
/** Tính SHA-256 của dữ liệu để so sánh nội dung tệp. */
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
/** Trả thời điểm hiện tại theo ISO để ghi vào hồ sơ. */
const time = () => new Date().toISOString();
/** Tạo khóa registry từ tên nhánh. */
const registryKey = (branch) => hash(branch);
/** Tạo đường dẫn hồ sơ merge ứng với nhánh. */
const stateFile = (branch) => directory + "/" + registryKey(branch) + ".json";

/** Ném lỗi khi điều kiện bảo vệ của lệnh không đạt. */
function requireThat(condition, message) {
  if (!condition) throw new Error(message);
}

/** Kiểm tra đường dẫn tương đối rồi trả các đoạn an toàn để ghép với thư mục gốc. */
function safeParts(rel) {
  requireThat(typeof rel === "string" && rel.length > 0 && rel === rel.normalize("NFC"), "Invalid path");
  const parts = rel.split("/");
  for (const part of parts) {
    requireThat(part && part !== "." && part !== ".." && !/[\\:*?"<>|\x00-\x1f~]/u.test(part) &&
      !/[ .]$/.test(part) && !/^(?:con|nul|aux|prn|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(part), "Invalid path component");
  }
  return parts;
}

/**
 * Kiểm tra từng phần đường dẫn trước khi mở tệp hoặc thư mục.
 * @param {string} base Thư mục gốc đã xác định.
 * @param {string} rel Đường dẫn tương đối, ngăn bằng `/`.
 * @param {string} kind Loại đích: `file` hoặc `directory` (mặc định `file`).
 * @returns {string} Đường dẫn hoàn chỉnh, kể cả khi đích chưa tồn tại.
 * @throws Khi có tên cấm, liên kết hoặc sai loại tệp.
 */
export function safePath(base, rel, kind = "file") {
  const parts = safeParts(rel);
  let current = base;
  for (const [index, part] of parts.entries()) {
    current = filePath.join(current, part);
    const fileInfo = fileSystem.lstatSync(current, { throwIfNoEntry: false });
    if (!fileInfo) continue;
    requireThat(!fileInfo.isSymbolicLink(), "Untrusted file type: " + rel);
    const requiresDirectory = index < parts.length - 1 || kind === "directory";
    // nlink đếm số tên trỏ đến cùng một tệp. Đích tích hợp chỉ được có một tên trên đĩa.
    const hasExpectedType = requiresDirectory
      ? fileInfo.isDirectory()
      : fileInfo.isFile() && fileInfo.nlink === 1;
    requireThat(hasExpectedType, "Untrusted file type: " + rel);
    requireThat(fileSystem.realpathSync.native(current) === current, "Noncanonical path: " + rel);
  }
  return current;
}

/** Nhận diện tên thư mục hoặc tệp có thể chứa thông tin đăng nhập hay khóa riêng. */
function sensitivePart(part) {
  return /^(?:auth\.json$|settings\.local\.json$|company-credentials-|\.env(?:\.|$)|\.ssh$|\.aws$|\.gnupg$|\.npmrc$|\.netrc$|id_(?:rsa|ed25519)|credentials?(?:\.|$)|secrets?(?:\.|$))|\.(?:pem|pfx|p12|key|jks|keystore)$/i.test(part);
}

/** Từ chối đường dẫn merge nằm ngoài vùng được phép hoặc chứa dữ liệu nhạy cảm.
 * @param {string} rel Đường dẫn tương đối của tệp ứng viên.
 * @returns {string} Đường dẫn đã được giữ nguyên sau khi kiểm tra.
 * @throws Khi đường dẫn không an toàn hoặc bị loại khỏi phạm vi merge.
 */
export function allowedTarget(rel) {
  const parts = safeParts(rel);
  const lower = rel.toLowerCase();
  const top = parts[0].toLowerCase();
  requireThat(!["agents", "library", "logs", "obj", "temp", ".vs", ".plastic", ".git", "usersettings"].includes(top) &&
    !/^\.claude\/agents(?:\/|$)/.test(lower) &&
    !/\.(?:sln|csproj|csproj\.lscache)$/i.test(rel) && lower !== ".claude/settings.local.json" &&
    !parts.some(sensitivePart) &&
    ![...reserved].some((name) => name.toLowerCase() === lower), "Forbidden merge path: " + rel);
  return rel;
}

/** Đọc tệp an toàn theo đường dẫn tương đối, trả null nếu tệp chưa tồn tại. */
function readBytes(base, rel) {
  const abs = safePath(base, rel);
  return fileSystem.existsSync(abs) ? fileSystem.readFileSync(abs) : null;
}

/** Dừng nếu nội dung khớp mẫu thường gặp của mật khẩu, token hoặc khóa riêng. */
function checkedContent(bytes) {
  const content = bytes.toString("utf8");
  const secret = /\bBearer\s+[A-Za-z0-9._~+/-]{24,}={0,2}\b|-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----|\bAKIA[A-Z0-9]{16}\b|\bAIza[\w-]{35}\b|\bgh[pousr]_[A-Za-z0-9]{30,}|\bxox[baprs]-[\w-]{10,}|\bsk-(?:proj-)?[\w-]{24,}|\b(?:postgres(?:ql)?|mongodb(?:\+srv)?|mysql|redis|amqp)s?:\/\/[^/\s:@]*:[^@\s/]+@/i;
  requireThat(!secret.test(content), "Possible secret in candidate or evidence");
}

/** Đọc bằng chứng hoặc grant độc lập sau khi chặn đường dẫn lane và tệp nhạy cảm.
 * @param {string} raw Đường dẫn đầu vào cần đọc.
 * @returns {Buffer} Nội dung đã kiểm tra dữ liệu nhạy cảm.
 * @throws Khi đầu vào nằm trong vùng cấm, rỗng hoặc có mẫu secret.
 */
function independentInput(raw) {
  const abs = filePath.resolve(raw);
  const volume = filePath.parse(abs).root;
  safePath(volume, filePath.relative(volume, abs).split(filePath.sep).join("/"));
  const logical = abs.split(filePath.sep).join("/").toLowerCase();
  requireThat(!logical.includes("/agents/branches/"), "Use orchestrator-held input outside worker lanes");
  requireThat(!abs.split(filePath.sep).some((part) => sensitivePart(part) || [".plastic", ".git", "usersettings"].includes(part.toLowerCase())), "Forbidden input");
  const bytes = fileSystem.readFileSync(abs);
  requireThat(bytes.length > 0 && bytes.toString("utf8").trim(), "Empty grant or evidence");
  checkedContent(bytes);
  return bytes;
}

/** Ghi JSON qua tệp tạm rồi đổi tên vào đích đã kiểm tra. */
function atomicJson(file, value) {
  const abs = safePath(root, file);
  const tmp = abs + "." + randomUUID() + ".tmp";
  fileSystem.writeFileSync(tmp, JSON.stringify(value, null, 2), { flag: "wx", mode: 0o600, flush: true });
  try {
    fileSystem.renameSync(tmp, abs);
  } finally {
    fileSystem.rmSync(tmp, { force: true });
  }
}

/** Mở sổ nhật ký chống vòng lặp và 5 phương pháp khắc phục (Lõi 1) theo mã ticket. */
function openTicketRemediationLedger(ticketIdentifier) {
  const ledgerRelativePath = `${ledgerDirectory}/${hash(ticketIdentifier)}.json`;
  const ledgerFilePath = safePath(root, ledgerRelativePath);
  return createRemediationAttemptLedger({
    ledgerFilePath,
    taskIdentifier: ticketIdentifier,
  });
}

/** Rút danh sách mã tiêu chí nghiệm thu đang trượt từ gói bằng chứng QA nếu có. */
function extractFailingAcceptanceIdentifiers(evidenceText) {
  let packet = null;
  try {
    packet = extractAcceptanceEvidencePacket(evidenceText);
  } catch {
    return { packet: null, failingAcceptanceIds: [] };
  }
  if (!packet || typeof packet !== "object" || Array.isArray(packet)) {
    return { packet: null, failingAcceptanceIds: [] };
  }
  const collectedIdentifiers = new Set();
  if (Array.isArray(packet.failingAcceptanceIds)) {
    for (const rawIdentifier of packet.failingAcceptanceIds) {
      const normalizedIdentifier = String(rawIdentifier ?? "").trim();
      if (normalizedIdentifier) collectedIdentifiers.add(normalizedIdentifier);
    }
  }
  if (Array.isArray(packet.acceptanceResults)) {
    for (const resultEntry of packet.acceptanceResults) {
      if (!resultEntry || typeof resultEntry !== "object") continue;
      const entryIdentifier = String(resultEntry.id ?? "").trim();
      const entryStatus = String(resultEntry.status ?? "").trim().toUpperCase();
      if (entryIdentifier && !PASSING_ACCEPTANCE_STATUS_SET.has(entryStatus)) {
        collectedIdentifiers.add(entryIdentifier);
      }
    }
  }
  return {
    packet,
    failingAcceptanceIds: [...collectedIdentifiers].sort(),
  };
}

/** Đọc và xác nhận hồ sơ registry của nhánh. */
function stateFor(branch) {
  const bytes = readBytes(root, stateFile(branch));
  requireThat(bytes, "Company grant missing");
  const state = JSON.parse(bytes);
  requireThat(state.branch === branch && state.version === 1, "Invalid grant registry");
  return state;
}

/** Trả trạng thái của nhánh hoặc null nếu chưa có hồ sơ Company. */
export function companyStatus(branch) {
  if (!fileSystem.existsSync(safePath(root, stateFile(branch)))) return null;
  const state = stateFor(branch);
  if (state.receipt) return "INTEGRATED";
  if (state.intent) return "MERGING";
  return "ACTIVE";
}

/** Trả hồ sơ Company đã kiểm tra hoặc null nếu nhánh chưa được khởi tạo. */
export function companyStateOrNull(branch) {
  if (!fileSystem.existsSync(safePath(root, stateFile(branch)))) return null;
  return stateFor(branch);
}

/** Thêm tài khoản sửa mới vào lịch sử tác giả nếu nhánh còn mở và tài khoản không phải người review.
 * @param {string} branch Nhánh ứng viên cần cập nhật.
 * @param {string} newAccount Tài khoản tiếp tục sửa ứng viên.
 * @returns {string[]|null} Lịch sử tác giả đã lưu, hoặc null nếu chưa có hồ sơ.
 * @throws Khi nhánh đang ghép/đã đóng hoặc tài khoản sai định dạng, trùng người review.
 */
export function appendCompanyAuthorLineage(branch, newAccount) {
  if (!fileSystem.existsSync(safePath(root, stateFile(branch)))) return null;
  const state = stateFor(branch);
  requireThat(!state.intent && !state.receipt, "Cannot rotate account on closed or merging candidate");
  /** Kiểm định dạng mã tài khoản dùng trong hồ sơ review. */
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

/** Đọc toàn bộ hồ sơ nhánh và xác nhận tên tệp khớp với mã nhánh bên trong. */
function allStates() {
  const dir = safePath(root, directory, "directory");
  if (!fileSystem.existsSync(dir)) return [];
  return fileSystem.readdirSync(dir).filter((file) => file.endsWith(".json")).map((file) => {
    const state = JSON.parse(readBytes(root, directory + "/" + file));
    requireThat(state.version === 1 && registryKey(state.branch) + ".json" === file, "Invalid grant registry");
    return state;
  });
}

/** Kiểm tra hai đường dẫn có trùng nhau hoặc một đường dẫn nằm trong đường dẫn kia. */
function overlaps(a, b) {
  const x = a.toLowerCase(), y = b.toLowerCase();
  return x === y || x.startsWith(y + "/") || y.startsWith(x + "/");
}

/** Chặn lệnh trực tiếp có thể sửa lane hoặc đích đang được grant bảo vệ.
 * @param {string} cmd Lệnh trực tiếp cần kiểm tra.
 * @param {object} info Đường dẫn task hoặc lane đã phân tích.
 * @param {string[]} files Các tệp dự định tích hợp.
 * @throws Khi thao tác đụng vùng của grant đang mở. Với chính nhánh Company, lệnh Direct ngoài clean bị chặn kể cả sau khi nhánh đã đóng.
 */
export function guardDirect(cmd, info, files = []) {
  for (const state of allStates()) {
    if (!state.receipt && ((cmd === "clean" && overlaps(state.branch, info.rel)) ||
        (cmd === "init" && info.taskRel === filePath.posix.dirname(state.branch)) ||
        (cmd === "integrate" && files.some((file) => state.allowedFiles.some((protectedFile) => overlaps(protectedFile, file)))))) {
      throw new Error("Active company grant protects lane or destination");
    }
    if (cmd !== "clean" && state.branch === info.rel) throw new Error("Use company command for this branch");
  }
}

/** Chuyển khóa ghi của Company sang primitive dùng chung với Harness theo gốc dự án vật lý.
 * @param {Function} action Thao tác cần chạy khi đang giữ khóa.
 * @returns {*} Kết quả của hàm được truyền vào.
 * @throws Khi không tạo được khóa ghi.
 */
export async function withWriterLock(action) {
  return withProjectWriterLock(root, action);
}

/** Kiểm grant, người review và danh sách tệp, rồi trả đường dẫn cùng lịch sử tác giả đã chuẩn hóa.
 * @param {object} grant Dữ liệu phân công Company cần kiểm tra.
 * @returns {{files: string[], authorLineage: string[]}} Phạm vi tệp và lịch sử tác giả hợp lệ.
 * @throws Khi grant thiếu trường, người review trùng vai hoặc đường dẫn chồng lấn.
 */
function checkGrant(grant) {
  /** Kiểm định dạng mã tài khoản hoặc mã vai trò trong grant. */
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

/** Tạo lane từ grant, chép bản gốc và cấp tệp credential riêng cho người review.
 * @param {object} info Thông tin đường dẫn lane và thư mục task.
 * @param {string} file Tệp grant do người điều phối cung cấp.
 * @returns {object} Mã ticket, nhánh, lineage và đường dẫn credential vừa tạo.
 * @throws Khi grant, lane, cụm lane hoặc phạm vi tệp xung đột dữ liệu hiện có.
 */
function init(info, file) {
  const grant = JSON.parse(independentInput(file).toString("utf8").replace(/^\uFEFF/, ""));
  const { files, authorLineage } = checkGrant(grant);
  const branchDir = safePath(root, info.rel, "directory");
  const taskDir = safePath(root, info.taskRel, "directory");
  requireThat(!fileSystem.existsSync(branchDir) && !fileSystem.existsSync(safePath(root, stateFile(info.rel))), "Lane already initialized");
  requireThat(!fileSystem.existsSync(taskDir) || fileSystem.readdirSync(taskDir).length === 0, "Stage conflict cluster before requesting company review");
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
  const keyDir = fileSystem.mkdtempSync(filePath.join(os.tmpdir(), "company-credentials-"));
  const credentialHashes = {};
  /** Tạo credential ngẫu nhiên cho một vai trò và chỉ lưu mã băm vào registry. */
  function issue(role) {
    const keyPath = filePath.join(keyDir, randomUUID());
    const value = randomBytes(32).toString("hex");
    fileSystem.writeFileSync(keyPath, value, { mode: 0o600, flag: "wx" });
    credentialHashes[role] = hash(value);
    return keyPath;
  }
  const requiredAcceptanceCriteria = normalizeRequiredAcceptanceCriteria(grant.requiredAcceptanceCriteria);
  requireThat(
    requiredAcceptanceCriteria.length > 0,
    "ERROR_ACCEPTANCE_CRITERIA_REQUIRED: Grant Company bắt buộc khai báo ít nhất 1 tiêu chí nghiệm thu trong requiredAcceptanceCriteria."
  );
  if (Array.isArray(grant.dependencyEdges) && grant.dependencyEdges.length > 0) {
    const cycleCheck = detectWaitForGraphCycle(grant.dependencyEdges);
    requireThat(
      !cycleCheck.hasCycle,
      `${cycleCheck.errorCode}: Phát hiện chu trình phụ thuộc lane (${cycleCheck.cyclePath.join(" -> ")})`
    );
  }
  const credentials = { qa: issue("qa"), ctos: Object.fromEntries(Object.keys(grant.ctos).map((domain) => [domain, issue("cto-" + domain)])) };
  const state = { version: 1, branch: info.rel, ticket: grant.ticket, author: grant.author, authorLineage, qa: grant.qa, ctos: grant.ctos,
    mergeCto: grant.mergeCto, allowedFiles: files, baseline, credentialHashes, credentialDirectory: keyDir,
    requiredAcceptanceCriteria,
    pendingRemediationAttempts: [],
    history: [], intent: null, receipt: null };
  const registry = safePath(root, directory, "directory");
  fileSystem.mkdirSync(registry, { recursive: true });
  atomicJson(stateFile(info.rel), state);
  fileSystem.mkdirSync(branchDir, { recursive: true });
  for (const [file, bytes] of copies) {
    const dest = safePath(branchDir, file);
    fileSystem.mkdirSync(filePath.dirname(dest), { recursive: true });
    fileSystem.writeFileSync(dest, bytes, { flag: "wx" });
  }
  atomicJson(info.rel + "/BRANCH_MANIFEST.json", { branch: info.rel, taskDir: info.taskRel, ...info, status: "INITIALIZED", assignedTask: grant.ticket, activeAccount: grant.author, authorLineage, allowedFiles: files, baselineHashes: Object.fromEntries(Object.entries(baseline).filter(([, value]) => value).map(([file, value]) => [file, value.toUpperCase()])), createdAt: time() });
  return { ticket: grant.ticket, branch: info.rel, authorLineage, credentials };
}

/** Kiểm nội dung lane, tìm tệp đã đổi và tạo mã revision từ trạng thái hiện tại.
 * @param {object} state Hồ sơ grant của lane.
 * @returns {{revision: string, dirty: object[], manifest: object[]}} Revision và các tệp đã đổi.
 * @throws Khi cụm lane, tệp hoặc nội dung vượt khỏi grant.
 */
function inspect(state) {
  const branch = safePath(root, state.branch, "directory");
  const siblings = fileSystem.readdirSync(filePath.dirname(branch));
  requireThat(siblings.length === 1 && siblings[0] === filePath.basename(branch), "Conflict cluster requires a single reviewed staging candidate");
  const files = new Map();
  /** Duyệt cây lane và thu mã băm của tệp được grant. */
  function visit(dir = "") {
    for (const entry of fileSystem.readdirSync(filePath.join(branch, dir), { withFileTypes: true })) {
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

/** Đọc credential từ stdin trong thời hạn giới hạn và trả chuỗi đã bỏ khoảng trắng.
 * @param {number} timeoutMs Thời gian chờ mặc định tính bằng mili giây.
 * @returns {string} Credential nhận được.
 * @throws Khi stdin quá hạn hoặc tiến trình đọc không thành công.
 */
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

/** Xác minh credential của vai trò bằng mã băm so sánh an toàn theo thời gian.
 * @param {object} state Hồ sơ grant có mã băm credential.
 * @param {string} role Vai trò cần xác thực.
 * @throws Khi vai trò chưa được cấp hoặc credential không khớp.
 */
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

/** Lưu bản sao bằng chứng có mã băm vào registry và trả đường dẫn tương đối.
 * @param {object} state Hồ sơ grant cần cập nhật.
 * @param {string} role Vai trò đã gửi bằng chứng.
 * @param {Buffer} bytes Nội dung bằng chứng.
 * @param {string} sha256 Mã băm của nội dung.
 * @returns {string} Đường dẫn bản sao trong registry.
 */
function saveEvidenceSnapshot(state, role, bytes, sha256) {
  const snapDir = safePath(root, directory + "/evidence", "directory");
  fileSystem.mkdirSync(snapDir, { recursive: true });
  const seq = state.history.length + 1;
  const safeRole = String(role).replace(/[^a-z0-9_-]/gi, "_");
  const snapRel = `${directory}/evidence/${registryKey(state.branch)}-${safeRole}-r${seq}-${sha256.slice(0, 12)}.md`;
  const snapAbs = safePath(root, snapRel);
  if (!fileSystem.existsSync(snapAbs)) {
    fileSystem.writeFileSync(snapAbs, bytes, { flag: "wx", mode: 0o600, flush: true });
  }
  return snapRel;
}

/** Đọc bản sao bằng chứng đã lưu nếu có, nếu không thì đọc tệp gốc. */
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

/** Xác nhận mã Owner tồn tại trong sổ tháng và tùy chọn có nhắc đúng phạm vi.
 * @param {string} olId Mã quyết định theo định dạng OL.
 * @param {string} needle Nội dung phải xuất hiện trong mục Owner nếu được truyền.
 * @throws Khi mã sai định dạng, không có trong sổ hoặc khác phạm vi yêu cầu.
 */
function verifyOwnerLogHasId(olId, needle = "") {
  requireThat(/^OL-\d{4}-\d{2}-\d{2}-[A-Z]\d{2}$/.test(String(olId || "")), `ERR_INVALID_OWNER_WAIVER_ID: ${olId}`);
  const ym = olId.slice(3, 10);
  const logPath = filePath.join(root, "docs", "owner-log", `${ym}.md`);
  requireThat(fileSystem.existsSync(logPath), `ERR_OWNER_WAIVER_NOT_FOUND: Không tìm thấy sổ owner-log ${ym}.md`);
  const content = fileSystem.readFileSync(logPath, "utf8");
  const marker = `### ${olId}`;
  const idx = content.indexOf(marker);
  requireThat(idx >= 0, `ERR_OWNER_WAIVER_NOT_FOUND: Không tìm thấy mã ${olId} trong docs/owner-log/${ym}.md`);
  if (needle) {
    const nextIdx = content.indexOf("\n### OL-", idx + marker.length);
    const section = content.slice(idx, nextIdx >= 0 ? nextIdx : content.length);
    requireThat(section.includes(needle), `ERR_OWNER_WAIVER_SCOPE_MISMATCH: Mục ${olId} không nhắc tới "${needle}"`);
  }
}

/** Xác nhận mã rủi ro có trong docs/RISK_REGISTER.md. */
function verifyRiskRegisterHasId(rkId) {
  requireThat(/^RK-\d{3,}$/.test(String(rkId || "")), `ERR_INVALID_BACKLOG_ID: ${rkId}`);
  const rkPath = filePath.join(root, "docs", "RISK_REGISTER.md");
  requireThat(fileSystem.existsSync(rkPath), "ERR_RISK_REGISTER_MISSING: Thiếu docs/RISK_REGISTER.md");
  const content = fileSystem.readFileSync(rkPath, "utf8");
  requireThat(new RegExp(`\\|\\s*${rkId}\\s*\\|`).test(content), `ERR_BACKLOG_ID_NOT_FOUND: Chưa ghi ${rkId} trong docs/RISK_REGISTER.md`);
}

/** Kiểm tra quyền review, lưu bằng chứng và ghi verdict cho revision hiện tại.
 * @param {object} state Hồ sơ grant của lane.
 * @param {object} snapshot Ảnh chụp revision và tệp đang đổi.
 * @param {string} role Vai trò QA hoặc CTO ghi verdict.
 * @param {string} actor Tài khoản reviewer.
 * @param {string} revision Revision được review.
 * @param {string} decision Quyết định hợp lệ của vai trò.
 * @param {string} file Tệp bằng chứng review.
 * @returns {object} Bản ghi verdict đã lưu.
 * @throws Khi revision cũ, tác giả tự review hoặc bằng chứng không hợp lệ.
 */
function verdict(state, snapshot, role, actor, revision, decision, file) {
  requireThat(!state.intent && !state.receipt && snapshot.revision === revision, "Stale or closed revision");
  const lineage = Array.isArray(state.authorLineage) ? state.authorLineage : [state.author];
  requireThat(!lineage.some((a) => a.toLowerCase() === String(actor).toLowerCase()), "Author lineage cannot review own candidate");
  const allowed = role === "qa" ? ["PASS", "FAIL"] : ["APPROVE", "REJECT"];
  requireThat(allowed.includes(decision), "Invalid verdict");
  const bytes = independentInput(file);
  const evidenceText = bytes.toString("utf8");
  let acceptanceGateSummary = null;
  if (role === "qa" && decision === "PASS") {
    requireThat(
      Array.isArray(state.requiredAcceptanceCriteria) && state.requiredAcceptanceCriteria.length > 0,
      "ERROR_ACCEPTANCE_CRITERIA_REQUIRED: Hồ sơ nhánh Company thiếu requiredAcceptanceCriteria bắt buộc."
    );
    acceptanceGateSummary = verifyAcceptanceEvidencePacket({
      requiredAcceptanceCriteria: state.requiredAcceptanceCriteria,
      expectedCandidateRevision: revision,
      rawEvidenceText: evidenceText,
    });
  }
  const sha = hash(bytes);
  const evidenceSnapshot = saveEvidenceSnapshot(state, role, bytes, sha);
  const record = {
    role,
    actor,
    revision,
    decision,
    evidenceSha256: sha,
    evidence: filePath.resolve(file),
    evidenceSnapshot,
    ...(acceptanceGateSummary ? { acceptanceGateVerified: true, verifiedCriteriaIds: acceptanceGateSummary.verifiedCriteriaIds } : {}),
    at: time(),
  };
  // Đồng bộ Lõi 1 chống vòng lặp và Assignment Grant trước khi lưu lịch sử nhánh để tránh lệch state.history.
  if (role === "qa") {
    const remediationLedger = openTicketRemediationLedger(state.ticket);
    const parsedEvidence = extractFailingAcceptanceIdentifiers(evidenceText);
    const existingHistoryLength = remediationLedger.getSnapshot().acceptanceHistory.length;
    if (parsedEvidence.failingAcceptanceIds.length > 0 || (decision === "PASS" && existingHistoryLength > 0)) {
      remediationLedger.recordCandidateAcceptanceResult({
        candidateHash: revision,
        failingAcceptanceIds: decision === "PASS" ? [] : parsedEvidence.failingAcceptanceIds,
      });
    }
    if (Array.isArray(state.pendingRemediationAttempts) && state.pendingRemediationAttempts.length > 0) {
      const mappedOutcome = decision === "PASS" ? "QA_PASS" : "QA_FAIL";
      const hasTradeoffConflict = Boolean(parsedEvidence.packet?.tradeoffConflict);
      for (const pendingAttempt of state.pendingRemediationAttempts) {
        remediationLedger.recordAttemptOutcome({
          findingId: pendingAttempt.findingId,
          attemptIdentifier: pendingAttempt.attemptIdentifier,
          outcome: mappedOutcome,
          candidateHash: revision,
          tradeoffConflict: hasTradeoffConflict,
        });
      }
      state.pendingRemediationAttempts = [];
    }
    const grantTaskIdentifier = state.grantTaskId || state.ticket;
    recordUnifiedQaOutcome(root, grantTaskIdentifier, {
      decision,
      revision,
      actor,
      evidenceSha256: sha,
    });
  }
  state.history.push(record);
  atomicJson(stateFile(state.branch), state);
  return record;
}

/** Đăng ký một phương pháp khắc phục (REMEDIATION_STRATEGY) vào sổ nhật ký Lõi 1 trước khi mở lượt sửa. */
function registerCompanyRemediation(state, attemptFilePath) {
  requireThat(!state.intent && !state.receipt, "Cannot register remediation on closed or merging candidate");
  const rawAttemptBytes = independentInput(attemptFilePath);
  const attemptPayload = JSON.parse(rawAttemptBytes.toString("utf8").replace(/^\uFEFF/, ""));
  const remediationLedger = openTicketRemediationLedger(state.ticket);
  const registeredAttempt = remediationLedger.registerRemediationAttempt({
    finding: attemptPayload.finding,
    strategy: attemptPayload.strategy,
    candidateHash: attemptPayload.candidateHash ?? null,
    actorContext: attemptPayload.actorContext ?? {},
  });
  if (!Array.isArray(state.pendingRemediationAttempts)) {
    state.pendingRemediationAttempts = [];
  }
  state.pendingRemediationAttempts.push({
    findingId: registeredAttempt.findingId,
    attemptIdentifier: registeredAttempt.attemptIdentifier,
    registeredAt: time(),
  });
  atomicJson(stateFile(state.branch), state);
  return registeredAttempt;
}

/** Ghi nhận hoàn tất RCA Checkpoint sau 2 lần QA_FAIL liên tiếp để mở quyền thử chiến lược 3..5. */
function recordCompanyRootCauseAnalysis(state, findingIdentifier, rootCauseSummary, evidenceReference) {
  requireThat(!state.intent && !state.receipt, "Cannot record RCA on closed or merging candidate");
  const remediationLedger = openTicketRemediationLedger(state.ticket);
  return remediationLedger.recordRootCauseAnalysisCheckpoint({
    findingId: findingIdentifier,
    rootCauseSummary,
    evidenceReference,
  });
}

/** Tìm tag lỗi đã xác nhận, bỏ qua các dòng phủ định rõ ràng. */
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
/** Đọc cờ phân xử và đường dẫn attestation từ các đối số còn lại.
 * @param {string[]} extraArgs Đối số sau tên quyết định.
 * @returns {object} Tệp attestation, loại vấn đề, tier và mã waiver/backlog.
 * @throws Khi gặp cờ hoặc giá trị không hợp lệ.
 */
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

/** Ghi quyết định phân xử CTO sau khi kiểm ngưỡng QA, tier, bằng chứng và waiver.
 * @param {object} state Hồ sơ grant có lịch sử QA và CTO.
 * @param {object} snapshot Revision hiện tại của lane.
 * @param {string} domain Miền sản phẩm do CTO phụ trách.
 * @param {string} revision Revision được phân xử.
 * @param {string} decision Quyết định phân xử từ CLI.
 * @param {string} file Tệp bằng chứng CTO.
 * @param {string[]|string} extraArgs Cờ phân xử hoặc đường dẫn attestation.
 * @returns {object} Bản ghi phân xử đã lưu.
 * @throws Khi không đạt ngưỡng QA, bằng chứng có lỗi chặn hoặc thiếu hồ sơ waiver.
 */
function arbitrate(state, snapshot, domain, revision, decision, file, extraArgs = []) {
  requireThat(!state.intent && !state.receipt && snapshot.revision === revision, "Stale or closed revision");
  const actor = state.ctos[domain];
  requireThat(typeof actor === "string", "Unknown CTO domain");
  const lineage = Array.isArray(state.authorLineage) ? state.authorLineage : [state.author];
  requireThat(!lineage.some((a) => a.toLowerCase() === String(actor).toLowerCase()), "Author lineage cannot arbitrate own candidate");
  // CLI vẫn nhận hai tên quyết định cũ. Hồ sơ dùng tên quyết định hiện hành.
  let normalizedDecision = decision;
  if (decision === "FORCE_FIX") {
    normalizedDecision = "RETURN_TO_FIX";
  } else if (decision === "BLOCK_OWNER") {
    normalizedDecision = "ESCALATE_OWNER";
  }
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
      requireThat(false, "ERR_TIER_C_WAIVER_FORBIDDEN: Không được dùng ARBITRATED_PASS/Waiver bỏ qua lỗi trên TIER_C.");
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
    evidence: filePath.resolve(file),
    evidenceSnapshot,
    attestationSha256,
    at: time(),
  };
  state.history.push(record);
  atomicJson(stateFile(state.branch), state);
  return record;
}

/** Kiểm revision, tệp bàn giao và xem QA đã ghi kết luận cho revision này chưa. Kết luận FAIL cũng được tính.
 * @param {object} state Hồ sơ grant và lịch sử review của lane.
 * @param {string} revision Revision cần kiểm tra.
 * @returns {object} Tình trạng sẵn sàng và mục còn thiếu.
 */
function preCtoCheck(state, revision) {
  const snapshot = inspect(state);
  const branchDir = safePath(root, state.branch, "directory");
  const handoffPath = filePath.join(branchDir, "BRANCH_HANDOFF.md");
  const qaForRev = state.history.filter((h) => h.role === "qa" && h.revision === revision);
  const missing = [];
  if (snapshot.revision !== revision) missing.push("REVISION_MISMATCH");
  if (!fileSystem.existsSync(handoffPath)) missing.push("MISSING_BRANCH_HANDOFF");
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

/** Dọn thư mục tệp tạm credential trong hệ điều hành sau khi nhánh Company đã đóng/tích hợp (AUD3-10). */
function cleanupCredentialDirectory(state) {
  const credentialDirectory = state?.credentialDirectory;
  if (typeof credentialDirectory !== "string" || !credentialDirectory.trim()) return;
  const resolvedDirectory = filePath.resolve(credentialDirectory);
  const expectedPrefix = filePath.resolve(os.tmpdir()) + filePath.sep;
  if (
    resolvedDirectory.toLowerCase().startsWith(expectedPrefix.toLowerCase()) &&
    filePath.basename(resolvedDirectory).startsWith("company-credentials-")
  ) {
    try {
      fileSystem.rmSync(resolvedDirectory, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    } catch {
      // Không làm hỏng biên lai tích hợp nếu tệp tạm đã được dọn trước đó.
    }
  }
  state.credentialDirectory = null;
}

/** Đóng lane theo quyết định Owner sau khi đối chiếu receipt và mã băm tệp main.
 * @param {object} state Hồ sơ grant của lane.
 * @param {string} revision Revision cần đóng.
 * @param {string} ownerOlId Mã quyết định Owner trong sổ tháng.
 * @param {string} receiptFile Tệp receipt Owner đã duyệt.
 * @returns {object} Receipt tích hợp đã lưu.
 * @throws Khi receipt sai revision, tệp không thuộc grant hoặc nội dung main đã đổi.
 */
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
    receiptEvidence: filePath.resolve(receiptFile),
    authorLineage: state.authorLineage || [state.author],
    files: parsed.files,
    preservedHistoryCount: state.history.length,
    closedAt: time(),
  };
  state.receipt = closedReceipt;
  cleanupCredentialDirectory(state);
  atomicJson(stateFile(state.branch), state);
  return closedReceipt;
}

/**
 * Đọc binding M4 đã được Harness lưu trong registry Company và xác minh scope cùng hai revision.
 * @param state Registry Company của branch đang tích hợp.
 * @param revision Revision Company mà QA và CTO đã duyệt.
 * @param snapshot Danh sách tệp hiện tại của branch Company.
 * @returns Binding M4 đã được xác minh, hoặc null để giữ nguyên workflow legacy.
 * @throws ERR_COMPANY_BINDING_REQUIRED nếu marker stage còn nhưng record bị thiếu.
 * @throws ERR_COMPANY_BINDING_INVALID nếu root, scope, manifest hoặc revision không khớp.
 */
function readHarnessBinding(state, revision, snapshot) {
  const binding = state.harnessBinding;
  if (state.harnessBindingRequired !== true && binding === undefined) return null;

  const invalidBinding = () => new Error("ERR_COMPANY_BINDING_INVALID");
  const validIdentifier = (value) => typeof value === "string" && /^[a-z0-9][a-z0-9_.:@/-]{0,149}$/i.test(value);
  const validSha256 = (value) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
  requireThat(state.harnessBindingRequired === true, invalidBinding().message);
  requireThat(binding && typeof binding === "object" && !Array.isArray(binding), "ERR_COMPANY_BINDING_REQUIRED");

  let candidateRevision;
  try {
    safeParts(binding.branch);
    candidateRevision = computeMerkleRevision(binding.manifest);
  } catch {
    throw invalidBinding();
  }

  requireThat(binding.bindingVersion === 1 && validIdentifier(binding.ticket) &&
    validIdentifier(binding.laneId) && validIdentifier(binding.taskId) &&
    binding.branch === state.branch && binding.ticket === state.ticket &&
    validSha256(binding.companyRevision) && binding.companyRevision === revision &&
    snapshot.revision === revision && validSha256(binding.candidateRevision) &&
    binding.candidateRevision === binding.merkleRevision &&
    binding.candidateRevision === candidateRevision && validSha256(binding.projectHash) &&
    typeof binding.projectRoot === "string" && filePath.isAbsolute(binding.projectRoot) &&
    binding.projectRoot === root && binding.projectHash === hashPhysicalProjectRoot(root) &&
    typeof binding.dataDir === "string" && filePath.isAbsolute(binding.dataDir) &&
    Array.isArray(state.allowedFiles) && Array.isArray(binding.manifest) && binding.manifest.length > 0,
    invalidBinding().message);

  // Mỗi mục trong manifest phải thuộc grant Company hiện có trước khi đọc cây ứng viên.
  for (const entry of binding.manifest) {
    try {
      requireThat(entry && typeof entry === "object" && Object.keys(entry).length === 3 &&
        typeof entry.relativePath === "string" && allowedTarget(entry.relativePath) === entry.relativePath &&
        state.allowedFiles.includes(entry.relativePath) &&
        ["100644", "100755"].includes(entry.mode) && validSha256(entry.sha256), invalidBinding().message);
    } catch {
      throw invalidBinding();
    }
  }

  let physicalDataDirectory;
  let physicalLaneDirectory;
  try {
    physicalDataDirectory = fileSystem.realpathSync.native(binding.dataDir);
    const expectedLaneDirectory = filePath.join(physicalDataDirectory, "projects", binding.projectHash,
      "workspaces", binding.laneId, "tree");
    physicalLaneDirectory = fileSystem.realpathSync.native(expectedLaneDirectory);
    requireThat(physicalDataDirectory === binding.dataDir && physicalLaneDirectory === expectedLaneDirectory,
      invalidBinding().message);
  } catch {
    throw invalidBinding();
  }

  // Từ chối dataDir nằm trong hoặc bao trùm projectRoot để plan chỉ dùng workspace ngoài cây Main.
  const dataRelativeToProject = filePath.relative(root, physicalDataDirectory);
  const projectRelativeToData = filePath.relative(physicalDataDirectory, root);
  const dataInsideProject = dataRelativeToProject === "" ||
    (dataRelativeToProject !== ".." && !dataRelativeToProject.startsWith(".." + filePath.sep) &&
      !filePath.isAbsolute(dataRelativeToProject));
  const projectInsideData = projectRelativeToData === "" ||
    (projectRelativeToData !== ".." && !projectRelativeToData.startsWith(".." + filePath.sep) &&
      !filePath.isAbsolute(projectRelativeToData));
  requireThat(!dataInsideProject && !projectInsideData, invalidBinding().message);

  let currentManifest;
  const candidatePathKeys = new Set();
  try {
    // Đọc lại đúng các đường dẫn đã được băm lúc stage để phát hiện tệp đổi sau khi duyệt.
    currentManifest = readPhysicalManifest(physicalLaneDirectory,
      binding.manifest.map((entry) => entry.relativePath));
    for (const entry of binding.manifest) {
      const pathKey = entry.relativePath.normalize("NFC").toLowerCase();
      requireThat(!candidatePathKeys.has(pathKey), invalidBinding().message);
      candidatePathKeys.add(pathKey);
    }
  } catch {
    throw invalidBinding();
  }
  requireThat(JSON.stringify(currentManifest) === JSON.stringify(binding.manifest), invalidBinding().message);
  return { binding, laneDirectory: physicalLaneDirectory };
}

/** Đọc baseline ngoài Main và đối chiếu hash của từng đường dẫn Company được cấp.
 * @param state Registry Company giữ hash ban đầu của các đường dẫn được cấp.
 * @param binding Binding M4 đã xác minh project và lane.
 * @param laneDirectory Cây candidate vật lý nằm trong vùng dữ liệu Harness.
 * @returns Manifest baseline đã xác minh để lập plan ba chiều.
 * @throws ERR_COMPANY_BASELINE_INVALID hoặc ERR_COMPANY_BASELINE_MISMATCH khi snapshot không khớp.
 */
function readBoundBaselineManifest(state, binding, laneDirectory) {
  const workspaceDirectory = filePath.dirname(laneDirectory);
  const baselineDirectory = filePath.join(workspaceDirectory, "baseline");
  const physicalBaselineDirectory = fileSystem.realpathSync.native(baselineDirectory);
  requireThat(physicalBaselineDirectory === baselineDirectory, "ERR_COMPANY_BASELINE_INVALID");
  const manifestPath = safePath(workspaceDirectory, "baseline-manifest.json");
  const manifestInfo = fileSystem.lstatSync(manifestPath);
  requireThat(manifestInfo.isFile() && manifestInfo.nlink === 1 && manifestInfo.size <= 2 * 1024 * 1024,
    "ERR_COMPANY_BASELINE_INVALID");
  const baselineManifest = JSON.parse(fileSystem.readFileSync(manifestPath, "utf8"));
  requireThat(baselineManifest?.version === 1 && baselineManifest.projectHash === binding.projectHash &&
    baselineManifest.laneId === binding.laneId && Array.isArray(baselineManifest.entries),
    "ERR_COMPANY_BASELINE_INVALID");

  const baselineByPath = new Map();
  const normalizedPaths = new Set();
  // Trên Windows, hai cách viết chỉ khác hoa/thường không thể đại diện cho hai tệp baseline riêng.
  for (const entry of baselineManifest.entries) {
    if (!entry || typeof entry.path !== "string") continue;
    const normalizedPath = entry.path.normalize("NFC").toLowerCase();
    if (normalizedPaths.has(normalizedPath)) throw new Error("ERR_COMPANY_BASELINE_INVALID");
    normalizedPaths.add(normalizedPath);
    baselineByPath.set(entry.path, entry);
  }
  // Chỉ chấp nhận preimage trong snapshot baseline ngoài Main đã khớp hash Company ghi lúc init.
  for (const file of state.allowedFiles) {
    const entry = baselineByPath.get(file);
    const baselineHash = entry?.kind === "file" ? entry.rawSha256 : null;
    requireThat(state.baseline[file] === baselineHash && (!entry || entry.kind === "file"),
      "ERR_COMPANY_BASELINE_MISMATCH: " + file);
  }
  return baselineManifest;
}

/** Đọc hash hiện tại của tệp Company và giữ null cho đường dẫn chưa tồn tại.
 * @param relativePath Đường dẫn tương đối đã qua kiểm tra grant.
 * @returns SHA-256 hiện tại hoặc null nếu tệp chưa có.
 */
function hashCurrentCompanyFile(relativePath) {
  const bytes = readBytes(root, relativePath);
  return bytes ? hash(bytes) : null;
}

/** Ghi snapshot sau áp và metadata liên kết vào thư mục WAL ngoài dự án.
 * @param binding Binding vật lý đã xác minh cho candidate.
 * @param runId ID WAL đã lưu trong intent Company.
 * @param journal WAL đã được parser core xác minh.
 * @param approvedManifest Danh sách tệp Company ký duyệt.
 * @param postManifest Snapshot hậu áp đã đọc lại từ project root.
 * @param snapshotFiles Byte candidate đã đọc từ workspace sealed.
 * @returns Đường dẫn và SHA-256 của bằng chứng ngoài dự án.
 * @throws Khi WAL hoặc thư mục bằng chứng lệch khỏi binding.
 */
function persistGuardedApplyEvidence(binding, runId, journal, approvedManifest, postManifest, snapshotFiles) {
  const expectedRunDirectory = filePath.join(binding.dataDir, "projects", binding.projectHash, "rollback", runId);
  const physicalRunDirectory = fileSystem.realpathSync.native(filePath.dirname(journal.journalPath));
  requireThat(physicalRunDirectory === expectedRunDirectory && filePath.dirname(journal.journalPath) === expectedRunDirectory,
    "ERR_GUARDED_COMPANY_JOURNAL_SCOPE");

  const postimageDirectory = filePath.join(expectedRunDirectory, "postimages");
  if (!fileSystem.existsSync(postimageDirectory)) {
    fileSystem.mkdirSync(postimageDirectory, { mode: 0o700 });
    syncDirectory(expectedRunDirectory);
  }
  const postimageDirectoryInfo = fileSystem.lstatSync(postimageDirectory);
  requireThat(postimageDirectoryInfo.isDirectory() && fileSystem.realpathSync.native(postimageDirectory) === postimageDirectory,
    "ERR_GUARDED_COMPANY_EVIDENCE_SCOPE");
  const postimages = [];
  // Sao chép đúng byte từ workspace candidate đã bind, không dựng postimage từ nội dung Main.
  for (const [index, entry] of approvedManifest.entries()) {
    const candidateBytes = snapshotFiles.get(entry.file);
    requireThat(Buffer.isBuffer(candidateBytes) && hash(candidateBytes) === entry.sha256,
      "ERR_COMPANY_CANDIDATE_MISMATCH");
    const postimageName = String(index + 1).padStart(6, "0") + ".bin";
    const postimagePath = filePath.join(postimageDirectory, postimageName);
    if (fileSystem.existsSync(postimagePath)) {
      const existing = fileSystem.lstatSync(postimagePath);
      requireThat(existing.isFile() && existing.nlink === 1 && hash(fileSystem.readFileSync(postimagePath)) === entry.sha256,
        "ERR_GUARDED_COMPANY_EVIDENCE_MISMATCH");
    } else {
      const descriptor = fileSystem.openSync(postimagePath, "wx", 0o600);
      try {
        fileSystem.writeFileSync(descriptor, candidateBytes);
        fileSystem.fsyncSync(descriptor);
      } finally {
        fileSystem.closeSync(descriptor);
      }
    }
    postimages.push({ file: entry.file, path: "postimages/" + postimageName, sha256: entry.sha256 });
  }

  const evidence = {
    version: 1,
    binding: {
      projectRoot: binding.projectRoot, projectHash: binding.projectHash, dataDir: binding.dataDir,
      laneId: binding.laneId, taskId: binding.taskId, ticket: binding.ticket, branch: binding.branch,
      companyRevision: binding.companyRevision, candidateRevision: binding.candidateRevision,
      merkleRevision: binding.merkleRevision,
    },
    runId,
    journalPath: journal.journalPath,
    applyPrefix: journal.applyPrefix,
    preimages: journal.records.filter((entry) => entry.type === "PREPARING").map((entry) => ({
      file: entry.path, path: entry.preimagePath, sha256: entry.preimageSha256,
    })),
    approvedManifest,
    postManifest,
    postimages,
  };
  const evidenceBytes = Buffer.from(JSON.stringify(evidence) + "\n");
  const evidencePath = filePath.join(expectedRunDirectory, "company-apply-evidence.json");
  if (fileSystem.existsSync(evidencePath)) {
    const evidenceInfo = fileSystem.lstatSync(evidencePath);
    requireThat(evidenceInfo.isFile() && evidenceInfo.nlink === 1, "ERR_GUARDED_COMPANY_EVIDENCE_MISMATCH");
    requireThat(fileSystem.readFileSync(evidencePath).equals(evidenceBytes), "ERR_GUARDED_COMPANY_EVIDENCE_MISMATCH");
  } else {
    const descriptor = fileSystem.openSync(evidencePath, "wx", 0o600);
    try {
      fileSystem.writeFileSync(descriptor, evidenceBytes);
      fileSystem.fsyncSync(descriptor);
    } finally {
      fileSystem.closeSync(descriptor);
    }
  }
  syncDirectory(postimageDirectory);
  syncDirectory(expectedRunDirectory);
  return { path: evidencePath, sha256: hash(evidenceBytes) };
}

/** Xác minh WAL hoàn tất, đúng manifest và giữ preimage khớp baseline ngoài Main.
 * @param journal WAL đã parse bằng API core.
 * @param binding Binding xác định thư mục WAL vật lý.
 * @param runId ID lượt đã lưu trong intent.
 * @param state Registry Company giữ baseline được duyệt.
 * @param approvedByPath Map đường dẫn và digest đã duyệt.
 * @throws Khi protocol, manifest, preimage hoặc postimage không khớp.
 */
function verifyCompletedGuardedCompanyJournal(journal, binding, runId, state, approvedByPath) {
  const expectedRunDirectory = filePath.join(binding.dataDir, "projects", binding.projectHash, "rollback", runId);
  requireThat(journal && journal.runId === runId && journal.fileMutationProtocol === "m4-file-v1" &&
    journal.journalPath === filePath.join(expectedRunDirectory, "journal.jsonl") &&
    !journal.pending && !journal.rolledBack && !journal.hasIncompleteTail &&
    journal.applyPrefix && /^[a-f0-9]{64}$/.test(journal.applyPrefix.sha256),
    "ERR_GUARDED_COMPANY_JOURNAL_INCOMPLETE");
  const started = journal.records.filter((entry) => entry.type === "RUN_STARTED");
  const completed = journal.records.filter((entry) => entry.type === "RUN_COMPLETED");
  const preparing = journal.records.filter((entry) => entry.type === "PREPARING");
  const applied = journal.records.filter((entry) => entry.type === "APPLIED");
  requireThat(started.length === 1 && started[0].fileMutationProtocol === "m4-file-v1" &&
    started[0].plannedSteps === approvedByPath.size && completed.length === 1 &&
    !journal.records.some((entry) => entry.type === "CONFLICT_LATE_DRIFT" || entry.type.startsWith("ROLLBACK_")) &&
    preparing.length === approvedByPath.size && applied.length === approvedByPath.size,
    "ERR_GUARDED_COMPANY_APPLY_CONFLICT");

  const runDirectory = filePath.dirname(journal.journalPath);
  const preparedByPath = new Map();
  // Mỗi preimage hiện có phải là byte WAL trong vùng dữ liệu ngoài Main và trùng baseline Company.
  for (const entry of preparing) {
    const approved = approvedByPath.get(entry.path);
    requireThat(approved && !preparedByPath.has(entry.path) && entry.action === "APPLY_WRITE" &&
      entry.intended?.rawSha256 === approved.sha256 &&
      entry.before?.rawSha256 === state.baseline[entry.path] &&
      entry.existed === (state.baseline[entry.path] !== null), "ERR_GUARDED_COMPANY_JOURNAL_SCOPE");
    if (entry.existed) {
      const expectedPreimagePath = "preimages/" + entry.stepIndex + ".bin";
      const preimage = readBytes(runDirectory, expectedPreimagePath);
      requireThat(entry.preimagePath === expectedPreimagePath && entry.preimageSha256 === state.baseline[entry.path] &&
        preimage && hash(preimage) === entry.preimageSha256, "ERR_GUARDED_COMPANY_PREIMAGE_MISMATCH");
    } else {
      requireThat(entry.preimagePath === null && entry.preimageSha256 === null,
        "ERR_GUARDED_COMPANY_PREIMAGE_MISMATCH");
    }
    preparedByPath.set(entry.path, entry);
  }
  const appliedByPath = new Map();
  // Mỗi bước đã chuẩn bị phải có đúng một completion với digest candidate đã ký duyệt.
  for (const entry of applied) {
    const prepared = preparedByPath.get(entry.path);
    const approved = approvedByPath.get(entry.path);
    requireThat(prepared && approved && prepared.stepIndex === entry.stepIndex && !appliedByPath.has(entry.path) &&
      entry.postimageSha256 === approved.sha256, "ERR_GUARDED_COMPANY_POSTIMAGE_MISMATCH");
    appliedByPath.set(entry.path, entry);
  }
  requireThat(appliedByPath.size === approvedByPath.size, "ERR_GUARDED_COMPANY_APPLY_CONFLICT");
}

/** Áp candidate đã bind sau review bằng plan giới hạn đúng manifest Company.
 * @param state Registry Company chứa grant, review và intent.
 * @param revision Revision Company đã được QA/CTO duyệt.
 * @param snapshot Danh sách byte và digest hiện tại trên branch Company.
 * @param bindingRecord Binding M4 cùng cây candidate vật lý đã xác minh.
 * @param approvals Các verdict QA/CTO vừa được kiểm tra.
 * @param needsOwnerAck Cờ yêu cầu Owner xác nhận sau phân xử.
 * @returns Receipt chỉ sau khi WAL và hậu kiểm đều hoàn tất.
 * @throws Khi scope, plan, guard, WAL hoặc postimage không khớp.
 */
function integrateBoundCompanyCandidate(
  state,
  revision,
  snapshot,
  bindingRecord,
  approvals,
  needsOwnerAck,
  verifiedAcceptanceEvidence = null
) {
  const { binding, laneDirectory } = bindingRecord;
  const candidateByPath = new Map(binding.manifest.map((entry) => [entry.relativePath, entry]));
  const approvedByPath = new Map(snapshot.manifest.map((entry) => [entry.file, entry]));
  requireThat(candidateByPath.size === binding.manifest.length && approvedByPath.size === snapshot.manifest.length &&
    candidateByPath.size === approvedByPath.size, "ERR_COMPANY_CANDIDATE_SCOPE_MISMATCH");
  // Candidate đã stage phải chứa đúng từng path và digest trong snapshot Company được review.
  for (const approved of snapshot.manifest) {
    const candidate = candidateByPath.get(approved.file);
    requireThat(candidate && candidate.sha256 === approved.sha256, "ERR_COMPANY_CANDIDATE_MISMATCH: " + approved.file);
  }

  const companyFiles = new Map(snapshot.dirty.map((entry) => [entry.file, entry]));
  const candidateFiles = new Map();
  // Đọc byte từ cây đã stage và so với Company để execute không nhận nội dung ngoài Merkle revision.
  for (const approved of snapshot.manifest) {
    const companyEntry = companyFiles.get(approved.file);
    const candidateBytes = readBytes(laneDirectory, approved.file);
    requireThat(companyEntry && candidateBytes && hash(candidateBytes) === approved.sha256 &&
      companyEntry.bytes.equals(candidateBytes), "ERR_COMPANY_CANDIDATE_MISMATCH: " + approved.file);
    candidateFiles.set(approved.file, candidateBytes);
  }
  const baselineManifest = readBoundBaselineManifest(state, binding, laneDirectory);
  const approvedPaths = snapshot.manifest.map((entry) => entry.file);
  const recovering = state.intent !== null;
  const runId = state.intent?.transaction ?? randomUUID();
  requireThat(typeof runId === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(runId),
    "ERR_GUARDED_COMPANY_RUN_INVALID");
  const stableBinding = {
    projectRoot: binding.projectRoot, projectHash: binding.projectHash, dataDir: binding.dataDir,
    laneId: binding.laneId, taskId: binding.taskId, ticket: binding.ticket, branch: binding.branch,
    companyRevision: binding.companyRevision, candidateRevision: binding.candidateRevision,
    merkleRevision: binding.merkleRevision,
  };
  if (state.intent) {
    requireThat(state.intent.kind === "HARNESS_GUARDED_APPLY" && state.intent.revision === revision &&
      JSON.stringify(state.intent.binding) === JSON.stringify(stableBinding) &&
      JSON.stringify(state.intent.files) === JSON.stringify(snapshot.manifest),
      "ERR_GUARDED_COMPANY_RECOVERY_REQUIRED");
  }

  const journal = readIntegrationJournal({ dataDir: binding.dataDir, projectHash: binding.projectHash, runId, mainDir: root });
  if (journal) {
    requireThat(recovering, "ERR_GUARDED_COMPANY_RUN_EXISTS");
    try {
      verifyCompletedGuardedCompanyJournal(journal, binding, runId, state, approvedByPath);
    } catch (cause) {
      if (cause.message === "ERR_GUARDED_COMPANY_APPLY_CONFLICT") throw cause;
      throw Object.assign(new Error("ERR_GUARDED_COMPANY_RECOVERY_REQUIRED"), { cause });
    }
  } else {
    for (const file of state.allowedFiles) {
      requireThat(hashCurrentCompanyFile(file) === state.baseline[file], "ERR_MAIN_TREE_DRIFT: " + file);
    }
    const completePlan = computeThreeWayPlan({ baselineManifest, laneDir: laneDirectory, mainDir: root,
      allowlist: approvedPaths });
    // Plan có thể chứa registry hoặc cấu hình không thuộc Company snapshot; bỏ chúng trước mọi kiểm tra và áp dụng.
    const plan = { ...completePlan, entries: completePlan.entries.filter((entry) => approvedByPath.has(entry.path)) };
    requireThat(plan.projectHash === binding.projectHash && plan.laneId === binding.laneId &&
      plan.entries.length === snapshot.manifest.length, "ERR_GUARDED_COMPANY_PLAN_SCOPE");
    const plannedPaths = new Set();
    // Plan chỉ được chứa thay đổi ghi đè/tạo mới và phải khớp digest cuối cùng của candidate.
    for (const planEntry of plan.entries) {
      requireThat(!plannedPaths.has(planEntry.path), "ERR_GUARDED_COMPANY_PLAN_SCOPE");
      plannedPaths.add(planEntry.path);
      const approved = approvedByPath.get(planEntry.path);
      const candidateBytes = candidateFiles.get(planEntry.path);
      requireThat(approved && planEntry.action === "APPLY_WRITE" && planEntry.lane.kind === "file" &&
        planEntry.lane.path === planEntry.path && planEntry.lane.rawSha256 === approved.sha256 &&
        candidateBytes && hash(candidateBytes) === approved.sha256, "ERR_GUARDED_COMPANY_PLAN_UNSUPPORTED: " + planEntry.path);
      const baselineHash = planEntry.baseline.kind === "file" ? planEntry.baseline.rawSha256 : null;
      const currentHashValue = planEntry.main.kind === "file" ? planEntry.main.rawSha256 : null;
      requireThat(baselineHash === state.baseline[planEntry.path] && currentHashValue === baselineHash,
        "ERR_MAIN_TREE_DRIFT: " + planEntry.path);
      const textFormat = planEntry.baseline.kind === "file" && !planEntry.baseline.isBinary
        ? planEntry.baseline : planEntry.lane;
      const plannedBytes = planEntry.lane.isBinary ? candidateBytes : Buffer.from(
        applyTextFormat(normalizeLfNoBom(candidateBytes.toString("utf8")), textFormat));
      requireThat(hash(plannedBytes) === approved.sha256, "ERR_GUARDED_COMPANY_FINAL_DIGEST_MISMATCH: " + planEntry.path);
    }
    requireThat(plannedPaths.size === approvedByPath.size &&
      [...approvedByPath.keys()].every((path) => plannedPaths.has(path)), "ERR_GUARDED_COMPANY_PLAN_SCOPE");
    if (!state.intent) {
      state.intent = { kind: "HARNESS_GUARDED_APPLY", revision, transaction: runId, started: time(),
        files: snapshot.manifest, binding: stableBinding };
      atomicJson(stateFile(state.branch), state);
    }
    const result = executeThreeWayIntegration({ plan, projectHash: binding.projectHash, runId,
      dataDir: binding.dataDir, laneDir: laneDirectory, mainDir: root, guardedFileMutation: true });
    requireThat(result.status === "COMPLETED" && result.results.length === approvedPaths.length &&
      result.results.every((entry) => entry.status === "APPLIED" && approvedByPath.get(entry.path)?.sha256 === entry.postimageSha256),
      "ERR_GUARDED_COMPANY_APPLY_CONFLICT");
  }

  const appliedManifest = readPhysicalManifest(root, approvedPaths);
  requireThat(appliedManifest.length === snapshot.manifest.length && appliedManifest.every((entry) =>
    approvedByPath.get(entry.relativePath)?.sha256 === entry.sha256), "ERR_GUARDED_COMPANY_POSTIMAGE_MISMATCH");
  const verifiedJournal = readIntegrationJournal({ dataDir: binding.dataDir, projectHash: binding.projectHash, runId, mainDir: root });
  verifyCompletedGuardedCompanyJournal(verifiedJournal, binding, runId, state, approvedByPath);
  const evidence = persistGuardedApplyEvidence(binding, runId, verifiedJournal, snapshot.manifest, appliedManifest, candidateFiles);
  state.receipt = {
    ticket: state.ticket, branch: state.branch, revision, actor: state.ctos[state.mergeCto],
    authorLineage: state.authorLineage || [state.author], needsOwnerAck,
    ...(Array.isArray(state.requiredAcceptanceCriteria) && state.requiredAcceptanceCriteria.length > 0
      ? {
          acceptanceGateVerified: true,
          requiredAcceptanceCriteria: state.requiredAcceptanceCriteria,
          acceptanceEvidence: verifiedAcceptanceEvidence,
        }
      : {}),
    files: snapshot.manifest, approvals,
    integration: { ...stableBinding, runId, journalPath: verifiedJournal.journalPath,
      applyPrefix: verifiedJournal.applyPrefix, evidencePath: evidence.path, evidenceSha256: evidence.sha256 },
    at: time(),
  };
  cleanupCredentialDirectory(state);
  atomicJson(stateFile(state.branch), state);
  return state.receipt;
}

/** Kiểm duyệt QA/CTO rồi áp dụng tệp của lane vào cây dự án và ghi receipt.
 * @param {object} state Hồ sơ grant của lane.
 * @param {string} revision Revision cần tích hợp.
 * @returns {object} Receipt ghi các tệp và phê duyệt đã dùng.
 * @throws Khi revision, baseline, bằng chứng hoặc phê duyệt không còn hợp lệ.
 */
function integrate(state, revision) {
  if (state.receipt) {
    requireThat(state.receipt.revision === revision, "Another revision already integrated");
    return state.receipt;
  }
  const snapshot = inspect(state);
  requireThat(snapshot.revision === revision, "Revision changed");
  const bindingRecord = readHarnessBinding(state, revision, snapshot);
  const harnessBinding = bindingRecord?.binding ?? null;
  const recover = state.intent !== null;
  requireThat(!recover || state.intent.revision === revision, "Pending merge belongs to another revision");
  if (harnessBinding && recover) {
    requireThat(state.intent.kind === "HARNESS_GUARDED_APPLY", "ERR_GUARDED_COMPANY_RECOVERY_REQUIRED");
  }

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
  const qaApprovalBytes = independentInput(qaApproval.evidence);
  requireThat(hash(qaApprovalBytes) === qaApproval.evidenceSha256, "Evidence changed after review");
  requireThat(
    Array.isArray(state.requiredAcceptanceCriteria) && state.requiredAcceptanceCriteria.length > 0,
    "ERROR_ACCEPTANCE_CRITERIA_REQUIRED: Hồ sơ nhánh Company thiếu requiredAcceptanceCriteria bắt buộc."
  );
  const verificationResult = verifyAcceptanceEvidencePacket({
    requiredAcceptanceCriteria: state.requiredAcceptanceCriteria,
    expectedCandidateRevision: revision,
    rawEvidenceText: qaApprovalBytes.toString("utf8"),
  });
  const acceptanceGateVerified = true;
  const verifiedAcceptanceEvidence = verificationResult.packet;

  const ledgerSnapshot = openTicketRemediationLedger(state.ticket).getSnapshot();
  const hasUnresolvedTradeoffConflict = Object.values(ledgerSnapshot.findingsByFingerprint ?? {})
    .some((findingRecord) => findingRecord?.tradeoffConflict === true);
  requireThat(
    !hasUnresolvedTradeoffConflict,
    "ERROR_TRADEOFF_CONFLICT_LOCKED: Ticket còn finding bị khóa do TRADEOFF_CONFLICT chưa được phân xử."
  );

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
  if (harnessBinding) {
    return integrateBoundCompanyCandidate(
      state,
      revision,
      snapshot,
      bindingRecord,
      approvals,
      needsOwnerAck,
      verifiedAcceptanceEvidence
    );
  }
  const transaction = recover ? state.intent.transaction : randomUUID();
  requireThat(typeof transaction === "string" && /^[0-9a-f-]{36}$/.test(transaction), "Invalid merge journal");
  const workRel = directory + "/" + transaction;
  const workDir = safePath(root, workRel, "directory");
  const dirty = new Map(snapshot.dirty.map((entry, index) => [entry.file, {
    ...entry, stage: filePath.join(workDir, index + ".ready"), backup: filePath.join(workDir, index + ".before"),
  }]));
  for (const entry of dirty.values()) {
    if (!recover || !fileSystem.existsSync(entry.stage)) continue;
    const staged = fileSystem.lstatSync(entry.stage);
    if (staged.nlink === 1) continue;
    const parent = filePath.posix.dirname(entry.file);
    if (parent !== ".") safePath(root, parent, "directory");
    const target = fileSystem.lstatSync(filePath.join(root, entry.file), { throwIfNoEntry: false });
    requireThat(staged.isFile() && staged.nlink === 2 && target?.isFile() &&
      target.dev === staged.dev && target.ino === staged.ino, "Unexpected pending file link");
    fileSystem.unlinkSync(entry.stage);
  }
  /** Tính mã băm của tệp trong cây dự án, trả null nếu tệp chưa có. */
  function currentHash(file) {
    const bytes = readBytes(root, file);
    return bytes ? hash(bytes) : null;
  }
  for (const file of state.allowedFiles) {
    const actual = currentHash(file);
    const entry = dirty.get(file);
    const retiring = recover && actual === null && entry && fileSystem.existsSync(entry.backup) &&
      hash(fileSystem.readFileSync(entry.backup)) === state.baseline[file];
    requireThat(actual === state.baseline[file] || retiring || (recover && actual === entry?.sha256), "Owner baseline changed: " + file);
  }
  if (!recover) {
    fileSystem.mkdirSync(workDir);
    state.intent = { revision, transaction, started: time(), files: snapshot.manifest };
    atomicJson(stateFile(state.branch), state);
  }
  for (const entry of dirty.values()) {
    const actual = currentHash(entry.file);
    if (recover && actual === entry.sha256) continue;
    const dest = safePath(root, entry.file);
    fileSystem.mkdirSync(filePath.dirname(dest), { recursive: true });
    const baseline = state.baseline[entry.file];
    if (baseline !== null && !fileSystem.existsSync(entry.backup)) {
      requireThat(actual === baseline, "Owner baseline changed: " + entry.file);
      fileSystem.renameSync(dest, entry.backup);
      if (hash(fileSystem.readFileSync(entry.backup)) !== baseline) {
        fileSystem.linkSync(entry.backup, dest);
        fileSystem.unlinkSync(entry.backup);
        throw new Error("Owner edit retained: " + entry.file);
      }
    }
    if (baseline !== null) requireThat(hash(fileSystem.readFileSync(entry.backup)) === baseline, "Backup differs from baseline");
    const stage = safePath(workDir, filePath.basename(entry.stage));
    fileSystem.writeFileSync(stage, entry.bytes, { flush: true, mode: 0o600 });
    fileSystem.linkSync(stage, dest);
    fileSystem.unlinkSync(stage);
  }
  for (const entry of dirty.values()) requireThat(currentHash(entry.file) === entry.sha256, "Post-merge hash mismatch");
  state.receipt = {
    ticket: state.ticket, branch: state.branch, revision, actor: state.ctos[state.mergeCto],
    authorLineage: state.authorLineage || [state.author], needsOwnerAck,
    ...(acceptanceGateVerified
      ? {
          acceptanceGateVerified: true,
          requiredAcceptanceCriteria: state.requiredAcceptanceCriteria,
          acceptanceEvidence: verifiedAcceptanceEvidence,
        }
      : {}),
    files: snapshot.manifest, approvals, at: time(),
  };
  cleanupCredentialDirectory(state);
  atomicJson(stateFile(state.branch), state);
  return state.receipt;
}

/** Chuyển lệnh Company sang khởi tạo, kiểm revision, review, phân xử hoặc tích hợp.
 * @param {string} cmd Tên lệnh Company.
 * @param {object} info Thông tin đường dẫn branch đã phân tích.
 * @param {string[]} args Các đối số của lệnh.
 * @returns {object} Kết quả của thao tác được chọn.
 * @throws Khi đối số sai, xác thực thất bại hoặc thao tác Company không đạt kiểm tra.
 */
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
  if (cmd === "company-remediation") {
    requireThat(args.length === 1, "Invalid company command arguments");
    const state = stateFor(info.rel);
    return registerCompanyRemediation(state, args[0]);
  }
  if (cmd === "company-rca") {
    requireThat(args.length === 3, "Invalid company command arguments");
    const state = stateFor(info.rel);
    return recordCompanyRootCauseAnalysis(state, args[0], args[1], args[2]);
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

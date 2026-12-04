/** Chuẩn bị và chạy một lượt Codex từ CLI, rồi lưu dấu phiên của nhánh để lần sau tiếp tục. */
import fileSystem from "node:fs";
import filePath from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { startCodexTurnProcess } from "./codex_turn_process.mjs";
import { checkAssignmentGrantSlot, consumeAssignmentGrantSlot } from "./assignment_grant.mjs";
import { evaluateModelAvailability, loadModelPolicy } from "../../../../Tools/AgentHarness/src/core/model_policy.mjs";

const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const X23_BRANCH_SLUGS = new Set([
  "lane1-m4-1-2a",
  "lane2-m4-1-2b",
  "lane3-m4-2-3a",
  "lane4-m4-2-3b",
]);

/** Chuẩn hóa đường dẫn và từ chối liên kết tượng trưng.
 * @param {string} location Đường dẫn checkpoint, profile hoặc lane.
 * @returns {string} Đường dẫn tuyệt đối đã kiểm tra.
 * @throws Khi đường dẫn đi qua liên kết hoặc không tồn tại.
 */
function checkedPath(location) {
  const absolute = filePath.resolve(location);
  if (
    filePath.relative(absolute, fileSystem.realpathSync.native(absolute)) !== "" ||
    fileSystem.lstatSync(absolute).isSymbolicLink()
  ) {
    throw new Error("Đường dẫn checkpoint hoặc lane không được liên kết.");
  }
  return absolute;
}

/** Duyệt lane và dừng nếu gặp liên kết, cấu hình cục bộ hoặc hard link. */
function checkLaneTree(dir) {
  for (const entry of fileSystem.readdirSync(dir, { withFileTypes: true })) {
    const file = filePath.join(dir, entry.name);
    if (entry.isSymbolicLink() || /^\.codex$|^\.git$/i.test(entry.name))
      throw new Error("Lane chứa liên kết hoặc cấu hình runtime cục bộ.");
    if (entry.isDirectory()) checkLaneTree(file);
    else if (!entry.isFile() || fileSystem.statSync(file).nlink !== 1)
      throw new Error("Lane chứa file đặc biệt hoặc hard link.");
  }
}

/** Ghi dữ liệu vào tệp tạm rồi đổi tên sang tệp đích.
 * @param {string} file Đường dẫn tệp cần cập nhật.
 * @param {string} data Nội dung cần ghi.
 */
function atomicWrite(file, data) {
  const tmp = file + "." + randomUUID();
  fileSystem.writeFileSync(tmp, data, { flag: "wx", mode: 0o600 });
  try {
    fileSystem.renameSync(tmp, file);
  } finally {
    fileSystem.rmSync(tmp, { force: true });
  }
}

/** So sánh phần định danh bất biến trước khi cập nhật checkpoint X23 theo UUID.
 * @param {object} storedBinding Binding đã có trên đĩa.
 * @param {object} expectedBinding Binding dự kiến cho cùng UUID.
 * @returns {boolean} True khi thread, lane, grant, task, slot và sandbox đều trùng.
 */
function hasSameX23ThreadIdentity(storedBinding, expectedBinding) {
  return (
    storedBinding?.ticketPolicyId === "M4-X23" &&
    expectedBinding?.ticketPolicyId === "M4-X23" &&
    typeof storedBinding.threadId === "string" &&
    typeof expectedBinding.threadId === "string" &&
    storedBinding.threadId.toLowerCase() === expectedBinding.threadId.toLowerCase() &&
    storedBinding.branch === expectedBinding.branch &&
    storedBinding.taskId === expectedBinding.taskId &&
    storedBinding.grantId === expectedBinding.grantId &&
    storedBinding.slotId === expectedBinding.slotId &&
    storedBinding.sandbox === expectedBinding.sandbox
  );
}

/** Ghi checkpoint X23 theo UUID mà không cho UUID trỏ sang định danh khác.
 * @param {string} file Tệp checkpoint dành riêng cho UUID của thread.
 * @param {object} checkpointRecord Trạng thái mới cùng định danh cần giữ nguyên.
 * @returns {void} Tệp mới được tạo an toàn hoặc checkpoint cùng định danh được cập nhật.
 * @throws Khi tệp đã gắn UUID đó với lane, grant, task, slot hoặc sandbox khác.
 */
function writeX23ThreadBindingCheckpoint(file, checkpointRecord) {
  const checkpointJson = JSON.stringify(checkpointRecord, null, 2);
  if (fileSystem.existsSync(file)) {
    const storedBinding = JSON.parse(fileSystem.readFileSync(file, "utf8"));
    if (!hasSameX23ThreadIdentity(storedBinding, checkpointRecord)) {
      throw new Error("Refusing to replace a different X23 UUID binding.");
    }
    atomicWrite(file, checkpointJson);
    return;
  }

  // Tệp tạm nằm cùng thư mục để hard link tạo UUID mới theo thao tác không ghi đè.
  const temporaryFile = file + "." + randomUUID();
  fileSystem.writeFileSync(temporaryFile, checkpointJson, {
    flag: "wx",
    mode: 0o600,
  });
  try {
    try {
      fileSystem.linkSync(temporaryFile, file);
    } catch (error) {
      // Launcher song song có thể vừa tạo cùng UUID; chỉ cập nhật nếu định danh khớp.
      if (error?.code !== "EEXIST") throw error;
      const storedBinding = JSON.parse(fileSystem.readFileSync(file, "utf8"));
      if (!hasSameX23ThreadIdentity(storedBinding, checkpointRecord)) {
        throw new Error("Refusing to replace a different X23 UUID binding.");
      }
      atomicWrite(file, checkpointJson);
    }
  } finally {
    fileSystem.rmSync(temporaryFile, { force: true });
  }
}

/**
 * Tìm checkpoint X23 đã được lưu theo lane trước khi launcher có bảng tra UUID chung.
 * @param {string} launchDirectory Thư mục chứa checkpoint của từng lane.
 * @param {string} threadId Mã thread người dùng yêu cầu tiếp tục.
 * @returns {object|null} Checkpoint của đúng thread nếu vẫn còn ở lane.
 * @throws Khi hai lane gắn cùng mã thread với quyền hoặc dự án khác nhau.
 */
function findLegacyX23LaneBinding(launchDirectory, threadId) {
  if (!fileSystem.existsSync(launchDirectory)) return null;
  let matchingBinding = null;
  // Chỉ đọc tệp checkpoint của các lane M4, không đi sâu vào thư mục lưu theo UUID.
  for (const entry of fileSystem.readdirSync(checkedPath(launchDirectory), { withFileTypes: true })) {
    const laneParts = /^(feature|fix|docs|test|refactor)_(lane[1-9]\d*-[a-z0-9-]+)_(codex-[a-z0-9.-]+)\.json$/.exec(entry.name);
    if (!laneParts || !X23_BRANCH_SLUGS.has(laneParts[2])) continue;
    const checkpointPath = checkedPath(filePath.join(launchDirectory, entry.name));
    if (!entry.isFile() || fileSystem.statSync(checkpointPath).nlink !== 1) {
      throw new Error("Checkpoint của làn M4 phải là tệp thường trong thư mục điều phối.");
    }
    const checkpoint = JSON.parse(fileSystem.readFileSync(checkpointPath, "utf8"));
    if (checkpoint.ticketPolicyId !== "M4-X23" ||
        typeof checkpoint.threadId !== "string" ||
        checkpoint.threadId.toLowerCase() !== threadId.toLowerCase()) continue;
    const expectedBranch = ["agents/branches", ...laneParts.slice(1)].join("/");
    if (checkpoint.branch !== expectedBranch ||
        (matchingBinding && !hasSameX23ThreadIdentity(matchingBinding, checkpoint))) {
      throw new Error("Các checkpoint M4 ghi thông tin khác nhau cho cùng mã thread.");
    }
    matchingBinding = checkpoint;
  }
  return matchingBinding;
}

/** Tìm Codex CLI đã cài ngoài workspace để chạy lượt được giao.
 * @returns {string} Đường dẫn tệp chương trình Codex CLI.
 * @throws Khi không tìm thấy Codex CLI hợp lệ.
 */
function nativeCodex() {
  const exe = process.platform === "win32" ? "codex.exe" : "codex";
  const paths = (process.env.PATH || "")
    .split(filePath.delimiter)
    .filter(filePath.isAbsolute);
  if (
    process.platform === "win32" &&
    process.env.APPDATA &&
    ["x64", "arm64"].includes(process.arch)
  ) {
    const arch = process.arch === "x64" ? "x86_64" : "aarch64";
    paths.unshift(
      filePath.join(
        process.env.APPDATA,
        "npm/node_modules/@openai/codex/node_modules/@openai",
        "codex-win32-" + process.arch,
        "vendor",
        arch + "-pc-windows-msvc",
        "bin",
      ),
    );
  }
  for (const dir of paths) {
    const file = filePath.join(dir, exe);
    if (!fileSystem.existsSync(file)) continue;
    const actual = fileSystem.realpathSync.native(file);
    const rel = filePath.relative(process.cwd(), actual);
    if (rel === ".." || rel.startsWith(".." + filePath.sep) || filePath.isAbsolute(rel))
      return actual;
  }
  throw new Error("Không tìm thấy Codex CLI native ngoài workspace.");
}

const DIAGNOSTIC_SECRET_PATTERNS = [
  /mongodb(?:\+srv)?:\/\/[^\s/:@]+:[^\s@]+@/gi,
  /\bBearer\s+[A-Za-z0-9._~+/-]{20,}={0,2}\b/g,
  /\bAIza[\w-]{35}\b/g,
  /\bsk-(?:proj-|ant-|live-|test-|svcacct-)?[A-Za-z0-9_-]{24,}\b/g,
  /\b(?:AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{30,}|xox[baprs]-[A-Za-z0-9-]{10,})\b/g,
  /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----[\s\S]*?-----END (?:[A-Z0-9]+ )*PRIVATE KEY-----/g,
];

const ALLOWED_CODEX_ENVIRONMENT_KEYS = new Set([
  "PATH",
  "PATHEXT",
  "SYSTEMROOT",
  "COMSPEC",
  "WINDIR",
  "TEMP",
  "TMP",
  "TMPDIR",
  "HOME",
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH",
  "APPDATA",
  "LOCALAPPDATA",
  "PROGRAMFILES",
  "PROGRAMFILES(X86)",
  "PROGRAMDATA",
  "OS",
  "NUMBER_OF_PROCESSORS",
  "PROCESSOR_ARCHITECTURE",
  "LANG",
  "LC_ALL",
  "TERM",
  "NO_COLOR",
  "FORCE_COLOR",
]);

const QUOTA_ERROR_CODE_PATTERNS = [
  "usage_limit_exceeded",
  "rate_limit_exceeded",
  "insufficient_quota",
  "credits_depleted",
  "workspace_owner_credits_depleted",
  "workspace_member_credits_depleted",
  "workspace_owner_usage_limit_reached",
  "workspace_member_usage_limit_reached",
];

/** Che các chuỗi khớp mẫu bí mật trước khi lưu thông tin chẩn đoán vào manifest hoặc stderr. */
function redactDiagnosticText(rawText) {
  let sanitizedText = String(rawText ?? "");
  for (const secretPattern of DIAGNOSTIC_SECRET_PATTERNS) {
    sanitizedText = sanitizedText.replace(secretPattern, "[REDACTED]");
  }
  return sanitizedText.replace(/\s+/g, " ").trim().slice(0, 400);
}

/** Tạo danh sách đối số CLI Codex, luôn giữ đầy đủ cờ cách ly kể cả khi bật CODEX_ALLOW_USER_CONFIG=1. */
export function buildCodexExecutionArguments({
  allowUserConfiguration = false,
  workingDirectory,
  sandboxMode,
  modelName,
  reasoningEffort,
  fastModeEnabled = false,
  isResume = false,
  threadIdentity = null,
}) {
  const executionArguments = ["-a", "never", "exec"];
  if (!allowUserConfiguration) {
    executionArguments.push("--ignore-user-config", "--ignore-rules");
  }
  executionArguments.push(
    "-C",
    workingDirectory,
    "-s",
    sandboxMode,
    "-c",
    "sandbox_workspace_write.writable_roots=[]",
    "-c",
    "sandbox_workspace_write.exclude_slash_tmp=true",
    "-c",
    "sandbox_workspace_write.exclude_tmpdir_env_var=true",
    "-c",
    "sandbox_workspace_write.network_access=false",
    "-c",
    "features.multi_agent=false",
    "-c",
    "features.apps=false",
    "-c",
    "features.plugins=false",
    "-m",
    modelName,
    "-c",
    "model_reasoning_effort=" + JSON.stringify(reasoningEffort),
  );
  if (fastModeEnabled) {
    executionArguments.push("-c", "service_tier=" + JSON.stringify("fast"));
  }
  if (isResume) {
    executionArguments.push("resume");
  }
  executionArguments.push("--json", "--skip-git-repo-check");
  if (isResume && threadIdentity) {
    executionArguments.push(threadIdentity);
  }
  executionArguments.push("-");
  return executionArguments;
}

/** Chỉ chuyển các biến hệ điều hành thiết yếu cho tiến trình Codex, chặn rò bí mật môi trường host. */
export function buildIsolatedCodexEnvironment(sourceEnvironment = process.env, resolvedProfileDirectory = null) {
  const isolatedEnvironment = {};
  for (const environmentKey of Object.keys(sourceEnvironment || {})) {
    if (!ALLOWED_CODEX_ENVIRONMENT_KEYS.has(environmentKey.toUpperCase())) continue;
    const environmentValue = sourceEnvironment[environmentKey];
    if (environmentValue !== undefined) {
      isolatedEnvironment[environmentKey] = environmentValue;
    }
  }
  if (resolvedProfileDirectory) {
    isolatedEnvironment.CODEX_HOME = resolvedProfileDirectory;
  }
  return isolatedEnvironment;
}

/** Xác minh đường dẫn tệp đầu ra nằm an toàn trong thư mục gốc dự án và không chạm vùng nhạy cảm. */
export function resolveSafeOutputFilePath(projectRootDirectory, requestedOutputPath) {
  const canonicalProjectRoot = fileSystem.realpathSync.native(filePath.resolve(projectRootDirectory));
  const resolvedOutputPath = filePath.resolve(canonicalProjectRoot, requestedOutputPath);
  const relativeOutputPath = filePath.relative(canonicalProjectRoot, resolvedOutputPath);
  if (
    !relativeOutputPath ||
    relativeOutputPath === ".." ||
    relativeOutputPath.startsWith(".." + filePath.sep) ||
    filePath.isAbsolute(relativeOutputPath)
  ) {
    throw new Error("ERROR_OUTPUT_PATH_OUTSIDE_ROOT: Đường dẫn tệp đầu ra vượt khỏi thư mục gốc dự án.");
  }
  const pathSegments = relativeOutputPath.split(filePath.sep).map((segment) => segment.toLowerCase());
  if (pathSegments.includes(".git") || pathSegments.includes(".codex")) {
    throw new Error("ERROR_OUTPUT_PATH_RESERVED: Không cho phép ghi tệp đầu ra vào thư mục .git hoặc .codex.");
  }
  let existingAncestorDirectory = filePath.dirname(resolvedOutputPath);
  while (!fileSystem.existsSync(existingAncestorDirectory)) {
    const nextParentDirectory = filePath.dirname(existingAncestorDirectory);
    if (nextParentDirectory === existingAncestorDirectory) break;
    existingAncestorDirectory = nextParentDirectory;
  }
  checkedPath(existingAncestorDirectory);
  if (fileSystem.existsSync(resolvedOutputPath)) {
    checkedPath(resolvedOutputPath);
  }
  return resolvedOutputPath;
}

/** Đọc JSONL của Codex và trích xuất thread, phản hồi cuối cùng mã lỗi có cấu trúc. */
export function decodeCodexTurnOutput(standardOutput) {
  let threadId = null;
  let turnState = "initial";
  let finalResponse = "";
  let diagnosticText = "";
  const errorCodes = [];
  let hasProtocolError = false;
  for (const outputLine of (standardOutput || "").split(/\r?\n/).filter((textLine) => textLine.trim())) {
    let parsedEvent;
    try {
      parsedEvent = JSON.parse(outputLine);
    } catch {
      hasProtocolError = true;
      continue;
    }
    if (!parsedEvent || typeof parsedEvent.type !== "string" || turnState === "completed") {
      hasProtocolError = true;
      continue;
    }
    if (parsedEvent.type === "thread.started") {
      if (turnState !== "initial" || !uuid.test(parsedEvent.thread_id || "")) {
        hasProtocolError = true;
        continue;
      }
      threadId = parsedEvent.thread_id;
      turnState = "thread";
    } else if (parsedEvent.type === "turn.started") {
      if (turnState !== "thread") hasProtocolError = true;
      turnState = "active";
    } else if (
      parsedEvent.type === "item.completed" &&
      parsedEvent.item?.type === "agent_message"
    ) {
      if (turnState !== "active" || typeof parsedEvent.item.text !== "string") {
        hasProtocolError = true;
      } else {
        finalResponse = parsedEvent.item.text.trim();
      }
    } else if (parsedEvent.type === "turn.completed") {
      if (turnState !== "active") hasProtocolError = true;
      turnState = "completed";
    } else if (parsedEvent.type === "error" || parsedEvent.type === "turn.failed") {
      hasProtocolError = true;
      const structuredErrorInformation = parsedEvent.error?.codex_error_info ?? parsedEvent.codex_error_info ?? "";
      const structuredErrorCode = parsedEvent.error?.code ?? parsedEvent.code ?? "";
      if (typeof structuredErrorInformation === "string" && structuredErrorInformation.trim()) {
        errorCodes.push(structuredErrorInformation.trim());
      }
      if (typeof structuredErrorCode === "string" && structuredErrorCode.trim()) {
        errorCodes.push(structuredErrorCode.trim());
      }
      const eventMessage = String(parsedEvent.error?.message ?? parsedEvent.message ?? "").trim();
      if (eventMessage) {
        diagnosticText += (diagnosticText ? " " : "") + eventMessage;
      }
    }
  }
  return {
    threadId,
    ok: !hasProtocolError && turnState === "completed" && Boolean(finalResponse),
    final: finalResponse,
    diagnostic: diagnosticText,
    errorCodes,
  };
}

/** Phân loại kết quả CLI Codex kèm mã nguyên nhân chuẩn và chẩn đoán đã che bí mật. */
export function classifyCodexTurnOutcome(processResult, decodedTurn) {
  if (!processResult.error && !processResult.signal && processResult.status === 0 && decodedTurn.ok) {
    const blockedByPlan = /^\s*BLOCKED:\s*plan\b/im.test(decodedTurn.final);
    return {
      status: blockedByPlan ? "BLOCKED" : "COMPLETED",
      code: 0,
      reasonCode: blockedByPlan ? "BLOCKED_BY_PLAN" : "COMPLETED",
      diagnosticSummary: "",
    };
  }
  const normalizedErrorCodes = (decodedTurn.errorCodes || []).map((codeItem) => codeItem.toLowerCase());
  const rawCombinedMessage = [
    ...normalizedErrorCodes,
    decodedTurn.diagnostic || "",
    processResult.stderr || "",
    processResult.error?.message || "",
  ]
    .filter(Boolean)
    .join(" ");
  const diagnosticSummary = redactDiagnosticText(rawCombinedMessage);
  const matchesCreditsDepleted =
    normalizedErrorCodes.some((codeItem) => codeItem.includes("credits_depleted")) ||
    /(out\s+of\s+credits|credits?\s+(?:depleted|exhausted))/i.test(rawCombinedMessage);
  const matchesQuotaOrRateLimit =
    matchesCreditsDepleted ||
    normalizedErrorCodes.some((codeItem) => QUOTA_ERROR_CODE_PATTERNS.includes(codeItem)) ||
    /(429|usage[\s_-]+limit|rate[\s_-]+limit|insufficient[\s_-]+quota|quota|too\s+many\s+requests)/i.test(
      rawCombinedMessage,
    );
  if (matchesQuotaOrRateLimit) {
    return {
      status: "PAUSED_QUOTA",
      code: 3,
      reasonCode: matchesCreditsDepleted ? "CREDITS_DEPLETED" : "QUOTA_EXHAUSTED",
      diagnosticSummary,
    };
  }
  if (
    /(ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket\s+hang\s+up|network\s+error|fetch\s+failed|connection\s+refused)/i.test(
      rawCombinedMessage,
    )
  ) {
    return {
      status: "PAUSED_NETWORK",
      code: 4,
      reasonCode: "NETWORK_ERROR",
      diagnosticSummary,
    };
  }
  const isDeadlineExceeded = Boolean(processResult.timedOut)
    || /deadline\s+exceeded/i.test(processResult.error?.message || "");
  const fallbackReasonCode = isDeadlineExceeded
    ? "TURN_TIMEOUT"
    : processResult.signal
      ? `SIGNAL_${String(processResult.signal).toUpperCase()}`
      : "TURN_FAILED";
  return {
    status: "BLOCKED",
    code: 1,
    reasonCode: fallbackReasonCode,
    diagnosticSummary,
  };
}

/** Tạo bản ghi checkpoint chuẩn gắn đầy đủ định danh grant (task, grant, slot) cho mọi lane.
 * @param {object} options Thông tin lượt chạy và grant preflight đã xác minh.
 * @returns {object} Bản ghi checkpoint sẽ lưu vào tệp binding và manifest.
 */
export function buildCodexCheckpointRecord({
  attemptId,
  branch,
  threadId,
  status,
  reasonCode,
  sandbox,
  model,
  effort,
  accountProfile,
  grantPreflight,
  grantSlot,
  finalSha256,
  updatedAt = new Date().toISOString(),
}) {
  return {
    attemptId,
    branch: branch || null,
    threadId,
    status,
    reasonCode,
    sandbox,
    model,
    effort,
    accountProfile,
    ...(grantPreflight
      ? {
          ...(grantPreflight.slot.ticketPolicyId === "M4-X23" ? { ticketPolicyId: "M4-X23" } : {}),
          taskId: grantPreflight.taskId,
          grantId: grantPreflight.grantId,
          slotId: grantSlot,
        }
      : {}),
    finalSha256,
    updatedAt,
  };
}

/**
 * Chạy điểm vào dùng chung cho lệnh mở và tiếp tục một thread Codex.
 * @param {boolean} resume Nếu true, nhận thread ID. Khi có nhánh, đối chiếu ID với hồ sơ khởi chạy.
 * @param {string[]} args Các đối số CLI sau tên script, gồm model, effort và tệp prompt.
 * @returns Mã thoát của launcher. Lỗi đối số hoặc lỗi ghi đầu ra được ném cho script gọi.
 */
export async function codexTurn(resume, args) {
  const positionalArgs = [];
  let branch = process.env.BRANCH_PATH || null;
  let readOnly = false;
  let grantTask = process.env.COMPANY_GRANT_TASK || null;
  let grantSlot = process.env.COMPANY_GRANT_SLOT || null;
  let accountProfile = process.env.CODEX_ACCOUNT_PROFILE || null;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--branch" && args[i + 1])
      branch = args[++i].replaceAll("\\", "/");
    else if (args[i] === "--read-only") readOnly = true;
    else if (args[i] === "--grant-task" && args[i + 1])
      grantTask = args[++i];
    else if (args[i] === "--grant-slot" && args[i + 1])
      grantSlot = args[++i];
    else if (args[i] === "--account-profile" && args[i + 1])
      accountProfile = args[++i];
    else if (args[i].startsWith("--"))
      throw new Error("Tham số launcher không hợp lệ.");
    else positionalArgs.push(args[i]);
  }
  const [identity, model, effort, promptFile, out] = positionalArgs;
  const ticketModelCandidate = model === "gpt-6-luna" && effort === "max";
  if (
    positionalArgs.length < 4 ||
    positionalArgs.length > 5 ||
    (ticketModelCandidate && (!grantTask || !grantSlot)) ||
    (resume && !uuid.test(identity))
  )
    throw new Error("Kiểm lại thread, model, effort và đường dẫn prompt.");
  const prompt = fileSystem.readFileSync(promptFile, "utf8");
  const root = fileSystem.realpathSync.native(process.cwd());

  if (resume && (!grantTask || !grantSlot)) {
    throw new Error("ERROR_RESUME_GRANT_REQUIRED: Tiếp tục phiên Codex bắt buộc cung cấp --grant-task và --grant-slot hợp lệ (fail-closed).");
  }
  if (grantTask || grantSlot) {
    if (!grantTask || !grantSlot) {
      throw new Error("Phải truyền đủ cả --grant-task và --grant-slot.");
    }
  }

  // Xác minh trước để resume giữ đúng task, grant và slot trước khi tiêu lượt.
  const grantPreflight = grantTask && grantSlot
    ? checkAssignmentGrantSlot(root, grantTask, grantSlot, { provider: "codex", model, effort })
    : null;
  const policy = loadModelPolicy({ policyPath: new URL("../../../config/model-policy.json", import.meta.url) });
  const modelAvailability = evaluateModelAvailability({ policy, provider: "codex", modelId: model, effort,
    role: grantPreflight?.slot.role ?? null });
  if (modelAvailability.status === "POLICY_BLOCKED" ||
      (!ticketModelCandidate && (!Object.hasOwn(policy.providers.codex.models, model) ||
        !policy.providers.codex.efforts.includes(effort)))) {
    throw new Error(`Model hoặc effort Codex vi phạm chính sách (${modelAvailability.reasonCode}).`);
  }
  let resolvedProfileDir = null;
  if (accountProfile) {
    resolvedProfileDir = checkedPath(accountProfile);
    if (!fileSystem.statSync(resolvedProfileDir).isDirectory()) {
      throw new Error("Thư mục --account-profile không hợp lệ.");
    }
  }

  // Các thư mục checkpoint dùng chung giúp tra UUID toàn repo và vẫn giữ đường root cũ.
  const controlDirectory = filePath.join(root, "agents/branches/.control");
  const launchDirectory = filePath.join(controlDirectory, "launch");
  const x23ThreadBindingDirectory = filePath.join(launchDirectory, "x23-threads");
  const rootX23BindingDirectory = filePath.join(launchDirectory, "root-x23");
  const grantThreadBindingDirectory = filePath.join(launchDirectory, "grant-threads");
  let cwd = root;
  let manifest;
  let manifestFile;
  let bindingFile;
  let laneBinding = null;
  let binding = null;
  let x23ThreadBindingFile = null;
  let x23ThreadBinding = null;
  let rootX23BindingFile = null;
  let rootX23Binding = null;
  let grantThreadBindingFile = null;
  let grantThreadBinding = null;

  // Resume tra UUID dùng chung trước; thư mục root-x23 cũ vẫn được đọc để tương thích.
  if (resume) {
    x23ThreadBindingFile = filePath.join(x23ThreadBindingDirectory, `${identity.toLowerCase()}.json`);
    rootX23BindingFile = filePath.join(rootX23BindingDirectory, `${identity.toLowerCase()}.json`);
    grantThreadBindingFile = filePath.join(grantThreadBindingDirectory, `${identity.toLowerCase()}.json`);
    // Mọi thư mục checkpoint đã tồn tại phải là thư mục thật, không phải đường dẫn liên kết.
    for (const directory of [
      controlDirectory,
      launchDirectory,
      x23ThreadBindingDirectory,
      rootX23BindingDirectory,
      grantThreadBindingDirectory,
    ]) {
      if (fileSystem.existsSync(directory)) checkedPath(directory);
    }
    if (fileSystem.existsSync(grantThreadBindingFile)) {
      grantThreadBinding = JSON.parse(
        fileSystem.readFileSync(checkedPath(grantThreadBindingFile), "utf8"),
      );
    }
    if (fileSystem.existsSync(x23ThreadBindingFile)) {
      x23ThreadBinding = JSON.parse(
        fileSystem.readFileSync(checkedPath(x23ThreadBindingFile), "utf8"),
      );
      if (
        x23ThreadBinding.ticketPolicyId !== "M4-X23" ||
        x23ThreadBinding.threadId?.toLowerCase() !== identity.toLowerCase() ||
        !uuid.test(x23ThreadBinding.threadId) ||
        typeof x23ThreadBinding.taskId !== "string" ||
        typeof x23ThreadBinding.grantId !== "string" ||
        typeof x23ThreadBinding.slotId !== "string" ||
        (x23ThreadBinding.sandbox !== "read-only" &&
          !(x23ThreadBinding.branch && x23ThreadBinding.sandbox === "workspace-write")) ||
        !(x23ThreadBinding.branch === null || typeof x23ThreadBinding.branch === "string")
      ) {
        throw new Error("Invalid X23 UUID thread binding.");
      }
    }
    if (fileSystem.existsSync(rootX23BindingFile)) {
      rootX23Binding = JSON.parse(
        fileSystem.readFileSync(checkedPath(rootX23BindingFile), "utf8"),
      );
      if (
        rootX23Binding.threadId?.toLowerCase() !== identity.toLowerCase() ||
        rootX23Binding.branch !== null ||
        rootX23Binding.ticketPolicyId !== "M4-X23"
      ) {
        throw new Error("Invalid X23 root thread binding.");
      }
    }
  }
  if (branch) {
    const parts = branch.split("/");
    if (
      !/^agents\/branches\/(feature|fix|docs|test|refactor)\/lane[1-9]\d*-[a-z0-9][a-z0-9-]*\/[a-z0-9.-]+$/.test(
        branch,
      ) ||
      parts[4].replace(/-w[1-9]\d*$/, "") !== "codex-" + model + "-" + effort
    )
      throw new Error("Nhánh không khớp model/effort.");
    cwd = checkedPath(filePath.join(root, branch));
    checkLaneTree(cwd);
    manifestFile = checkedPath(filePath.join(cwd, "BRANCH_MANIFEST.json"));
    manifest = JSON.parse(fileSystem.readFileSync(manifestFile, "utf8"));
    if (manifest.branch !== branch)
      throw new Error("Sai định danh lane trong manifest.");
    // Lane mới cần thư mục tra cứu chung trước khi launcher đọc checkpoint theo tên lane.
    for (const directory of [controlDirectory, launchDirectory]) {
      if (!fileSystem.existsSync(directory)) fileSystem.mkdirSync(directory, { mode: 0o700 });
      checkedPath(directory);
    }
    bindingFile = filePath.join(launchDirectory, parts.slice(2).join("_") + ".json");
    if (fileSystem.existsSync(bindingFile))
      laneBinding = JSON.parse(fileSystem.readFileSync(checkedPath(bindingFile), "utf8"));
  }

  const preflightIsX23 = grantPreflight?.slot.ticketPolicyId === "M4-X23";
  // UUID binding dùng chung là nguồn chính; file root hoặc lane cũ chỉ là đường tương thích.
  const legacyX23LaneBinding = resume && !x23ThreadBinding
    ? findLegacyX23LaneBinding(launchDirectory, identity)
    : null;
  if (rootX23Binding && legacyX23LaneBinding) {
    throw new Error("Cùng một mã thread M4 xuất hiện ở cả checkpoint gốc và checkpoint của làn.");
  }
  binding = x23ThreadBinding || rootX23Binding || legacyX23LaneBinding || laneBinding || grantThreadBinding;
  const bindingIsX23 = binding?.ticketPolicyId === "M4-X23";

  // Nếu nhiều checkpoint cùng nhận một UUID, mọi bản phải giữ nguyên cùng một định danh.
  if (
    resume &&
    x23ThreadBinding &&
    rootX23Binding &&
    !hasSameX23ThreadIdentity(x23ThreadBinding, rootX23Binding)
  ) {
    throw new Error("Conflicting X23 UUID and legacy root bindings.");
  }
  if (
    resume &&
    x23ThreadBinding &&
    laneBinding?.threadId === identity &&
    laneBinding.ticketPolicyId === "M4-X23" &&
    !hasSameX23ThreadIdentity(x23ThreadBinding, laneBinding)
  ) {
    throw new Error("Conflicting X23 UUID and lane bindings.");
  }
  // Chọn sandbox theo lane và grant; khi resume, giữ chế độ chỉ đọc đã gắn với thread.
  const sandbox =
    !branch ||
    readOnly ||
    grantPreflight?.slot.ticketReadOnlyRequired ||
    (resume && binding?.sandbox === "read-only")
      ? "read-only"
      : "workspace-write";
  if (resume && (preflightIsX23 || bindingIsX23)) {
    // X23 chỉ được tiếp tục khi grant hiện tại khớp nguyên UUID, lane, task, grant, slot và sandbox.
    const expectedX23Binding = preflightIsX23
      ? {
          ticketPolicyId: "M4-X23",
          threadId: identity,
          branch: branch || null,
          taskId: grantPreflight.taskId,
          grantId: grantPreflight.grantId,
          slotId: grantSlot,
          sandbox,
        }
      : null;
    if (
      !preflightIsX23 ||
      !bindingIsX23 ||
      !hasSameX23ThreadIdentity(binding, expectedX23Binding)
    ) {
      throw new Error("X23 resume must retain its original UUID, lane, grant, task, slot, and sandbox.");
    }
  } else if (
    resume &&
    branch &&
    (!binding || binding.threadId !== identity || binding.branch !== branch)
  ) {
    // Lane legacy chỉ giữ một thread hiện hành nên vẫn phải khớp đúng checkpoint theo lane.
    throw new Error("Thread chưa được launcher xác nhận cho lane này.");
  }
  const branchSlug = branch?.split("/")[3] || null;
  const expectedBranchSlug = grantPreflight?.slot.ticketBranchSlug || null;
  if (
    X23_BRANCH_SLUGS.has(branchSlug) &&
    (!preflightIsX23 || expectedBranchSlug !== branchSlug)
  ) {
    throw new Error("X23 lane slugs require their matching verified ticket grant.");
  }
  if (preflightIsX23) {
    if (
      (grantPreflight.slot.ticketWriterRequired && (!branch || branchSlug !== expectedBranchSlug)) ||
      (branch && (!expectedBranchSlug || branchSlug !== expectedBranchSlug))
    ) {
      throw new Error("X23 lane slots must use the branch slug bound to their task grant.");
    }
  }
  if (preflightIsX23) {
    // Tạo nơi lưu chỉ sau khi binding đã qua xác minh, để lỗi binding không tiêu lượt hay spawn.
    const x23CheckpointDirectories = branch
      ? [controlDirectory, launchDirectory, x23ThreadBindingDirectory]
      : [
          controlDirectory,
          launchDirectory,
          x23ThreadBindingDirectory,
          rootX23BindingDirectory,
        ];
    for (const directory of x23CheckpointDirectories) {
      if (!fileSystem.existsSync(directory)) {
        fileSystem.mkdirSync(directory, { recursive: true, mode: 0o700 });
      }
      checkedPath(directory);
    }
  }

  if (resume && (!grantTask || !grantSlot)) {
    throw new Error("ERROR_RESUME_GRANT_REQUIRED: Tiếp tục phiên Codex bắt buộc cung cấp --grant-task và --grant-slot hợp lệ (fail-closed).");
  }
  if (resume && branch && (!binding?.taskId || !binding?.slotId)) {
    throw new Error("ERROR_RESUME_GRANT_MISMATCH: Checkpoint của lane thiếu liên kết task và slot grant gốc.");
  }
  if (resume && binding?.taskId && binding.taskId !== grantTask) {
    throw new Error("ERROR_RESUME_GRANT_MISMATCH: Mã task của grant không khớp với phiên đã khởi tạo.");
  }
  if (resume && binding?.slotId && binding.slotId !== grantSlot) {
    throw new Error("ERROR_RESUME_GRANT_MISMATCH: Mã slot của grant không khớp với phiên đã khởi tạo.");
  }

  if (sandbox === "read-only" && out) {
    throw new Error("ERROR_READ_ONLY_OUTPUT_FILE_FORBIDDEN: Chế độ chỉ đọc không được phép ghi tệp đầu ra [out].");
  }
  const validatedOutputPath = out ? resolveSafeOutputFilePath(root, out) : null;

  const exe = nativeCodex();
  const attemptId = randomUUID();
  // Chỉ tiêu lượt Grant SAU KHI đã kiểm xong profile, nhánh, manifest và executable (R-05, OL-2026-11-27-A12).
  let verifiedGrantSlot = null;
  if (grantTask && grantSlot) {
    const consumedGrant = consumeAssignmentGrantSlot(root, grantTask, grantSlot, {
      provider: "codex",
      model,
      effort,
      attemptId,
      sandbox,
      expectedGrantId: grantPreflight?.grantId ?? null,
    });
    verifiedGrantSlot = consumedGrant.slot;
  }
  const fastMode = verifiedGrantSlot?.fastMode === true || verifiedGrantSlot?.serviceTier === "fast";
  if (ticketModelCandidate && (verifiedGrantSlot?.ticketPolicyId !== "M4-X23" || !fastMode)) {
    throw new Error("GPT-6 Luna Max requires an eligible M4-X23 Assignment Grant.");
  }
  /** Lưu trạng thái lượt vào binding theo lane và UUID, rồi cập nhật manifest của lane.
   * @param {string} status Trạng thái lượt hiện tại.
   * @param {string|null} threadId UUID thread Codex đã được launcher nhận.
   * @param {string|null} lastError Mã lỗi lưu trong manifest nếu lượt dừng lỗi.
   * @param {string|null} finalSha256 Mã băm câu trả lời cuối khi có kết quả.
   * @returns {void} Không trả dữ liệu; checkpoint root X23 và lane được ghi theo phạm vi của chúng.
   * @throws Khi UUID X23 đã gắn với định danh khác hoặc không thể ghi checkpoint.
   */
  function checkpoint(status, threadId, lastError = null, finalSha256 = null, reasonCode = null) {
    const rootScopedX23 = !branch && preflightIsX23;
    const rootScopedGrant = !branch && !preflightIsX23 && Boolean(grantPreflight);
    // Root không có grant hay X23 thì giữ hành vi cũ, không ghi checkpoint thừa.
    if (!branch && !rootScopedX23 && !rootScopedGrant) return;
    checkedPath(cwd);
    let targetBindingFile = bindingFile;
    if (branch) {
      checkedPath(filePath.dirname(bindingFile));
    } else if (rootScopedX23) {
      // Root X23 chỉ có checkpoint khi Codex đã cấp UUID để đặt tên tệp.
      if (!threadId || !uuid.test(threadId)) return;
      checkedPath(rootX23BindingDirectory);
      targetBindingFile =
        rootX23BindingFile || filePath.join(rootX23BindingDirectory, `${threadId.toLowerCase()}.json`);
    } else {
      if (!threadId || !uuid.test(threadId)) return;
      for (const directory of [controlDirectory, launchDirectory, grantThreadBindingDirectory]) {
        if (!fileSystem.existsSync(directory)) {
          fileSystem.mkdirSync(directory, { recursive: true, mode: 0o700 });
        }
        checkedPath(directory);
      }
      targetBindingFile =
        grantThreadBindingFile || filePath.join(grantThreadBindingDirectory, `${threadId.toLowerCase()}.json`);
    }

    // Mọi checkpoint có grant đều lưu cố định lane, task, grant, slot và sandbox để chặn tráo grant khi resume.
    const checkpointRecord = buildCodexCheckpointRecord({
      attemptId,
      branch,
      threadId,
      status,
      reasonCode,
      sandbox,
      model,
      effort,
      accountProfile: resolvedProfileDir,
      grantPreflight,
      grantSlot,
      finalSha256,
    });

    if (preflightIsX23 && threadId && uuid.test(threadId)) {
      checkedPath(x23ThreadBindingDirectory);
      const x23ThreadFile = filePath.join(x23ThreadBindingDirectory, `${threadId.toLowerCase()}.json`);

      // Kiểm tra cả UUID lẫn alias root trước khi ghi bất kỳ bản checkpoint nào.
      for (const bindingPath of [x23ThreadFile, ...(branch ? [] : [targetBindingFile])]) {
        if (!fileSystem.existsSync(bindingPath)) continue;
        const storedBinding = JSON.parse(fileSystem.readFileSync(checkedPath(bindingPath), "utf8"));
        if (!hasSameX23ThreadIdentity(storedBinding, checkpointRecord)) {
          throw new Error("Refusing to replace a different X23 thread binding.");
        }
      }

      // UUID là khóa tra cứu toàn repo; root-x23 vẫn được cập nhật cho bản ghi cũ.
      writeX23ThreadBindingCheckpoint(x23ThreadFile, checkpointRecord);
      if (!branch) {
        writeX23ThreadBindingCheckpoint(targetBindingFile, checkpointRecord);
      }
    } else if (rootScopedGrant && targetBindingFile) {
      atomicWrite(targetBindingFile, JSON.stringify(checkpointRecord, null, 2));
    }

    if (branch) {
      // Cập nhật con trỏ lane trước manifest như luồng checkpoint hiện có.
      atomicWrite(bindingFile, JSON.stringify(checkpointRecord, null, 2));
      atomicWrite(
        manifestFile,
        JSON.stringify(
          { ...manifest, ...checkpointRecord, promptFile, lastError },
          null,
          2,
        ),
      );
    }
  }
  // Giữ đầy đủ cờ cách ly kể cả khi CODEX_ALLOW_USER_CONFIG=1 để không làm mất bảo vệ sandbox trên Windows.
  const allowUserConfiguration = process.env.CODEX_ALLOW_USER_CONFIG === "1";
  const executionArguments = buildCodexExecutionArguments({
    allowUserConfiguration,
    workingDirectory: cwd,
    sandboxMode: sandbox,
    modelName: model,
    reasoningEffort: effort,
    fastModeEnabled: fastMode,
    isResume: resume,
    threadIdentity: identity,
  });
  checkpoint("RUNNING", resume ? identity : null);
  const isolatedChildEnvironment = buildIsolatedCodexEnvironment(process.env, resolvedProfileDir);
  const timeoutMilliseconds = Math.max(60_000, Number(process.env.CODEX_TURN_TIMEOUT_MS || 1_200_000) || 1_200_000);
  const processResult = await startCodexTurnProcess(exe, executionArguments, {
    cwd,
    env: isolatedChildEnvironment,
    input: prompt,
    timeout: timeoutMilliseconds,
  });
  const decodedTurn = decodeCodexTurnOutput(processResult.stdout);
  if (resume && decodedTurn.threadId?.toLowerCase() !== identity.toLowerCase()) decodedTurn.ok = false;
  const turnOutcome = classifyCodexTurnOutcome(processResult, decodedTurn);
  const finalSha256 = turnOutcome.code
    ? null
    : createHash("sha256").update(decodedTurn.final, "utf8").digest("hex");
  const resultingThread = resume ? identity : decodedTurn.threadId;
  if (turnOutcome.code) {
    const recordedErrorDetail = turnOutcome.diagnosticSummary
      ? `${turnOutcome.reasonCode}: ${turnOutcome.diagnosticSummary}`
      : turnOutcome.reasonCode;
    checkpoint(turnOutcome.status, resultingThread, recordedErrorDetail, null, turnOutcome.reasonCode);
    console.error(`[codex] ${turnOutcome.status} (${turnOutcome.reasonCode})${turnOutcome.diagnosticSummary ? `: ${turnOutcome.diagnosticSummary}` : ""}`);
    return turnOutcome.code;
  }
  try {
    if (validatedOutputPath) {
      const outputParentDirectory = filePath.dirname(validatedOutputPath);
      fileSystem.mkdirSync(outputParentDirectory, { recursive: true });
      checkedPath(outputParentDirectory);
      atomicWrite(validatedOutputPath, decodedTurn.final);
    }
  } catch {
    checkpoint("BLOCKED", resultingThread, "OUTPUT_WRITE_FAILED", finalSha256, "OUTPUT_WRITE_FAILED");
    throw new Error("Không lưu được đầu ra của lượt. Thread đã được giữ để đối soát.");
  }
  checkpoint(turnOutcome.status, resultingThread, null, finalSha256, turnOutcome.reasonCode);
  console.log(
    "[codex] thread=" +
      decodedTurn.threadId +
      " attempt=" +
      attemptId +
      " status=" +
      turnOutcome.status,
  );
  console.log("=== FINAL ===");
  console.log(decodedTurn.final);
  return 0;
}

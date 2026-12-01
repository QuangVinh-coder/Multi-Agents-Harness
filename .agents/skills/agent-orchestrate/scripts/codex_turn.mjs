/** Chuẩn bị và chạy một lượt Codex từ CLI, rồi lưu dấu phiên của nhánh để lần sau tiếp tục. */
import fileSystem from "node:fs";
import filePath from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { startCodexTurnProcess } from "./codex_turn_process.mjs";
import { checkAssignmentGrantSlot, consumeAssignmentGrantSlot } from "./assignment_grant.mjs";

const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const approved = new Map([
  ["gpt-6.2-sol", ["high", "xhigh"]],
  ["gpt-6.2-astra", ["high", "medium"]],
]);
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

/** Đọc JSONL của Codex và xác nhận thread, turn cùng phản hồi cuối đã hoàn tất.
 * @param {string} stdout Nội dung sự kiện Codex ghi ra stdout.
 * @returns {{threadId: string|null, ok: boolean, final: string, diagnostic: string}} Kết quả lượt đã giải mã.
 */
function decodeTurn(stdout) {
  // Lượt hợp lệ phải mở thread, bắt đầu turn và kết thúc sau khi đã có phản hồi của agent.
  let threadId = null;
  let state = "initial";
  let final = "";
  let diagnostic = "";
  let invalid = false;
  for (const line of (stdout || "").split(/\r?\n/).filter((s) => s.trim())) {
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      invalid = true;
      continue;
    }
    if (!event || typeof event.type !== "string" || state === "completed") {
      invalid = true;
      continue;
    }
    if (event.type === "thread.started") {
      if (state !== "initial" || !uuid.test(event.thread_id || "")) {
        invalid = true;
        continue;
      }
      threadId = event.thread_id;
      state = "thread";
    } else if (event.type === "turn.started") {
      if (state !== "thread") invalid = true;
      state = "active";
    } else if (
      event.type === "item.completed" &&
      event.item?.type === "agent_message"
    ) {
      if (state !== "active" || typeof event.item.text !== "string")
        invalid = true;
      else final = event.item.text.trim();
    } else if (event.type === "turn.completed") {
      if (state !== "active") invalid = true;
      state = "completed";
    } else if (event.type === "error" || event.type === "turn.failed") {
      invalid = true;
      diagnostic += " " + String(event.error?.message ?? event.message ?? "");
    }
  }
  return {
    threadId,
    ok: !invalid && state === "completed" && Boolean(final),
    final,
    diagnostic,
  };
}

/** Phân loại kết quả CLI thành hoàn tất, hết quota, lỗi mạng hoặc bị chặn. */
function outcome(res, turn) {
  if (!res.error && !res.signal && res.status === 0 && turn.ok) {
    return {
      status: /^\s*BLOCKED:\s*plan\b/im.test(turn.final)
        ? "BLOCKED"
        : "COMPLETED",
      code: 0,
    };
  }
  const message = turn.diagnostic + " " + (res.stderr || "");
  if (
    /(429|usage\s+limit|rate\s+limit|quota|too\s+many\s+requests)/i.test(
      message,
    )
  )
    return { status: "PAUSED_QUOTA", code: 3 };
  if (
    /(ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket\s+hang\s+up|network\s+error|fetch\s+failed|connection\s+refused)/i.test(
      message,
    )
  )
    return { status: "PAUSED_NETWORK", code: 4 };
  return { status: "BLOCKED", code: 1 };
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
    (!approved.get(model)?.includes(effort) && !ticketModelCandidate) ||
    (ticketModelCandidate && (!grantTask || !grantSlot)) ||
    (resume && !uuid.test(identity))
  )
    throw new Error("Kiểm lại thread, model, effort và đường dẫn prompt.");
  const prompt = fileSystem.readFileSync(promptFile, "utf8");
  const root = fileSystem.realpathSync.native(process.cwd());

  if (grantTask || grantSlot) {
    if (!grantTask || !grantSlot) {
      throw new Error("Phải truyền đủ cả --grant-task và --grant-slot.");
    }
  }

  // Xác minh trước để resume giữ đúng task, grant và slot trước khi tiêu lượt.
  const grantPreflight = grantTask && grantSlot
    ? checkAssignmentGrantSlot(root, grantTask, grantSlot, { provider: "codex", model, effort })
    : null;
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

  // Resume tra UUID dùng chung trước; thư mục root-x23 cũ vẫn được đọc để tương thích.
  if (resume) {
    x23ThreadBindingFile = filePath.join(x23ThreadBindingDirectory, `${identity.toLowerCase()}.json`);
    rootX23BindingFile = filePath.join(rootX23BindingDirectory, `${identity.toLowerCase()}.json`);
    // Mọi thư mục checkpoint đã tồn tại phải là thư mục thật, không phải đường dẫn liên kết.
    for (const directory of [
      controlDirectory,
      launchDirectory,
      x23ThreadBindingDirectory,
      rootX23BindingDirectory,
    ]) {
      if (fileSystem.existsSync(directory)) checkedPath(directory);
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
  binding = x23ThreadBinding || rootX23Binding || legacyX23LaneBinding || laneBinding;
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
  const fastMode =
    verifiedGrantSlot?.ticketPolicyId === "M4-X23" &&
    verifiedGrantSlot.serviceTier === "fast";
  if (ticketModelCandidate && !fastMode) {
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
  function checkpoint(status, threadId, lastError = null, finalSha256 = null) {
    const rootScopedX23 = !branch && preflightIsX23;
    // Root legacy không có binding nếu không phải X23; các lượt đó giữ nguyên hành vi cũ.
    if (!branch && !rootScopedX23) return;
    checkedPath(cwd);
    let targetBindingFile = bindingFile;
    if (branch) {
      checkedPath(filePath.dirname(bindingFile));
    } else {
      // Root X23 chỉ có checkpoint khi Codex đã cấp UUID để đặt tên tệp.
      if (!threadId || !uuid.test(threadId)) return;
      checkedPath(rootX23BindingDirectory);
      targetBindingFile =
        rootX23BindingFile || filePath.join(rootX23BindingDirectory, `${threadId.toLowerCase()}.json`);
    }

    // Cùng một UUID phải giữ nguyên lane, task, grant, slot và sandbox ở mọi lần cập nhật.
    const checkpointRecord = {
      attemptId,
      branch: branch || null,
      threadId,
      status,
      sandbox,
      model,
      effort,
      accountProfile: resolvedProfileDir,
      ...(grantPreflight?.slot.ticketPolicyId === "M4-X23"
        ? {
            ticketPolicyId: "M4-X23",
            taskId: grantPreflight.taskId,
            grantId: grantPreflight.grantId,
            slotId: grantSlot,
          }
        : {}),
      finalSha256,
      updatedAt: new Date().toISOString(),
    };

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
  // Mặc định giữ cờ strict isolation; trên Windows khi sandbox cần whitelist PowerShell/Node đặt CODEX_ALLOW_USER_CONFIG=1.
  const allowUserConfig = process.env.CODEX_ALLOW_USER_CONFIG === "1";
  const flags = allowUserConfig
    ? [
        "exec",
        "-C",
        cwd,
        "-s",
        sandbox,
        "-m",
        model,
        "-c",
        "model_reasoning_effort=" + JSON.stringify(effort),
      ]
    : [
        "-a",
        "never",
        "exec",
        "--ignore-user-config",
        "--ignore-rules",
        "-C",
        cwd,
        "-s",
        sandbox,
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
        model,
        "-c",
        "model_reasoning_effort=" + JSON.stringify(effort),
      ];
  // Fast chỉ bật theo slot ticket mà bước consume grant vừa xác minh.
  if (fastMode) flags.push("-c", "service_tier=" + JSON.stringify("fast"));
  if (resume) flags.push("resume");
  flags.push("--json", "--skip-git-repo-check");
  if (resume) flags.push(identity);
  flags.push("-");
  checkpoint("RUNNING", resume ? identity : null);
  const childEnv = resolvedProfileDir
    ? { ...process.env, CODEX_HOME: resolvedProfileDir }
    : process.env;
  const timeoutMs = Math.max(60_000, Number(process.env.CODEX_TURN_TIMEOUT_MS || 1_200_000) || 1_200_000);
  const res = await startCodexTurnProcess(exe, flags, { cwd, env: childEnv, input: prompt, timeout: timeoutMs });
  const turn = decodeTurn(res.stdout);
  if (resume && turn.threadId?.toLowerCase() !== identity.toLowerCase()) turn.ok = false;
  const result = outcome(res, turn);
  const finalSha256 = result.code
    ? null
    : createHash("sha256").update(turn.final, "utf8").digest("hex");
  const resultingThread = resume ? identity : turn.threadId;
  if (result.code) {
    checkpoint(result.status, resultingThread, result.status);
    console.error("[codex] " + result.status);
    return result.code;
  }
  try {
    if (out) {
      const output = filePath.resolve(out);
      const parent = filePath.dirname(output);
      let existing = parent;
      while (!fileSystem.existsSync(existing)) existing = filePath.dirname(existing);
      checkedPath(existing);
      fileSystem.mkdirSync(parent, { recursive: true });
      checkedPath(parent);
      atomicWrite(output, turn.final);
    }
  } catch {
    checkpoint("BLOCKED", resultingThread, "OUTPUT_WRITE_FAILED", finalSha256);
    throw new Error("Không lưu được đầu ra của lượt. Thread đã được giữ để đối soát.");
  }
  checkpoint(result.status, resultingThread, null, finalSha256);
  console.log(
    "[codex] thread=" +
      turn.threadId +
      " attempt=" +
      attemptId +
      " status=" +
      result.status,
  );
  console.log("=== FINAL ===");
  console.log(turn.final);
  return 0;
}

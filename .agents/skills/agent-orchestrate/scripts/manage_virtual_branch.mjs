#!/usr/bin/env node
/** Quản lý nhánh ảo, điểm tiếp tục của agent và trạng thái trên đĩa mà Orchestrator dùng khi khôi phục phiên. */

import fileSystem from "node:fs";
import filePath from "node:path";
import { createHash } from "node:crypto";
import { evaluateModelAvailability, loadModelPolicy } from "../../../../Tools/AgentHarness/src/core/model_policy.mjs";

import {
  allowedTarget,
  appendCompanyAuthorLineage,
  companyCommand,
  companyStateOrNull,
  companyStatus,
  guardDirect,
  safePath,
  withWriterLock,
} from "./company_merge.mjs";
import {
  ARGON_SUNSET_ISO,
  checkAssignmentGrantSlot,
} from "./assignment_grant.mjs";

const ROOT = fileSystem.realpathSync(process.cwd());
const ORCHESTRATOR_STATE_REL = "agents/branches/ORCHESTRATOR_STATE.json";
const ALLOWED_TYPES = new Set(["feature", "fix", "refactor", "test", "docs"]);
const ALLOWED_STATUSES = new Set([
  "INITIALIZED",
  "RUNNING",
  "PAUSED_QUOTA",
  "PAUSED_NETWORK",
  "BLOCKED",
  "COMPLETED",
  "INTEGRATED",
]);

const FORBIDDEN_PREFIXES = [
  "Library/",
  "Logs/",
  "obj/",
  "Temp/",
  ".vs/",
  ".plastic/",
  "UserSettings/",
  ".claude/agents/",
];

/** Tách provider, model và effort mặc định từ định danh nhánh chuẩn CPG-02 cho bước preflight. */
function parseBranchGrantDefaults(baseModelEffort) {
  const effortMatch = /^(.*)-(low|medium|high|xhigh)$/i.exec(String(baseModelEffort || ""));
  const effort = effortMatch ? effortMatch[2].toLowerCase() : "high";
  const modelWithoutEffort = effortMatch ? effortMatch[1] : String(baseModelEffort || "");
  if (modelWithoutEffort.startsWith("codex-")) {
    return { provider: "codex", model: modelWithoutEffort.slice("codex-".length), effort };
  }
  if (modelWithoutEffort.startsWith("gemini-")) {
    return { provider: "gemini", model: modelWithoutEffort, effort };
  }
  if (modelWithoutEffort.startsWith("claude-")) {
    return { provider: "claude", model: modelWithoutEffort, effort };
  }
  return { provider: "codex", model: modelWithoutEffort, effort };
}

/** In thông báo lỗi của CLI rồi dừng với mã thoát 2. */
function fail(msg) {
  console.error(`[manage_virtual_branch] LỖI: ${msg}`);
  process.exit(2);
}

/** Chuẩn hóa đường dẫn sang dấu / và bỏ dấu / ở hai đầu. */
function norm(p) {
  return p.replaceAll("\\", "/").replace(/^\/+|\/+$/g, "");
}

/** Tính SHA-256 viết hoa của nội dung tệp. */
function sha256File(absPath) {
  return createHash("sha256").update(fileSystem.readFileSync(absPath)).digest("hex").toUpperCase();
}

/** Cho biết đường dẫn có thuộc vùng không được clone hoặc tích hợp hay không. */
function isForbiddenTarget(relPath) {
  const n = norm(relPath);
  if (FORBIDDEN_PREFIXES.some((prefix) => n === prefix.slice(0, -1) || n.startsWith(prefix))) return true;
  if (/\.(csproj|sln|csproj\.lscache)$/i.test(n)) return true;
  return false;
}

/** Kiểm định tên thư mục model/effort và trả thông tin worker nếu có hậu tố -wN.
 * @param {string} dirName Tên thư mục agent trong lane.
 * @returns {object} Model/effort gốc cùng số worker đã tách.
 * @throws Khi tên model, hậu tố worker hoặc thời hạn Argon không hợp lệ.
 */
function parseAgentModelDir(dirName) {
  let baseModelEffort = dirName;
  let workerSlot = null;
  const suffixMatch = dirName.match(/^(.*)-w([0-9a-zA-Z]+)$/);
  if (suffixMatch) {
    if (!/^[1-9]\d*$/.test(suffixMatch[2])) {
      fail(`Hậu tố worker "${dirName}" không hợp lệ (phải là -w1, -w2, ... với số nguyên dương >= 1).`);
    }
    baseModelEffort = suffixMatch[1];
    workerSlot = Number(suffixMatch[2]);
  }
  if (!/^(?:codex-gpt-|gemini-|claude-)[a-z0-9.-]+-(?:low|medium|high|xhigh)$/.test(baseModelEffort)) {
    fail(`Định danh nhánh "${dirName}" cần có provider, model và effort hợp lệ.`);
  }
  const { provider, model, effort } = parseBranchGrantDefaults(baseModelEffort);
  const policyProvider = provider === "gemini" ? "antigravity" : provider;
  const policy = loadModelPolicy({ policyPath: new URL("../../../config/model-policy.json", import.meta.url) });
  const definition = policy.providers[policyProvider];
  const availability = evaluateModelAvailability({ policy, provider: policyProvider, modelId: model, effort });
  if (availability.reasonCode === "MODEL_SUNSET") {
    fail(
      `ARGON_SUNSET_EXPIRED: Nhánh "${dirName}" dùng Gemini 4 Argon đã hết hạn từ ${ARGON_SUNSET_ISO} (OL-2026-11-26-A06). Hãy dùng gemini-4-neon-xhigh.`
    );
  }
  if (availability.status === "POLICY_BLOCKED" || !Object.hasOwn(definition.models, model) ||
      !definition.efforts.includes(effort)) {
    fail(`Định danh model "${dirName}" vi phạm chính sách (${availability.reasonCode}).`);
  }
  return { agentModelEffort: dirName, baseModelEffort, workerSlot };
}

/** Kiểm tra đường dẫn nhánh đủ năm cấp và tách loại lane, task cùng model.
 * @param {string} rawPath Đường dẫn branch tương đối.
 * @returns {object} Các phần đã kiểm tra của đường dẫn branch.
 * @throws Khi cấu trúc, loại lane, tên task hoặc model sai định dạng.
 */
function parseBranchPath(rawPath) {
  const rel = norm(rawPath);
  const parts = rel.split("/");
  if (parts.length !== 5 || parts[0] !== "agents" || parts[1] !== "branches") {
    fail(
      `Đường dẫn nhánh "${rawPath}" sai cấu trúc. Phải có dạng: agents/branches/<type>/lane<X>-<task-slug>/<agent>-<model>-<effort>[-w<N>]`
    );
  }
  const [, , type, laneTask, agentModelDir] = parts;
  if (!ALLOWED_TYPES.has(type)) {
    fail(`Loại nhánh "${type}" không hợp lệ (cho phép: ${[...ALLOWED_TYPES].join(", ")}).`);
  }
  if (!/^lane[1-9]\d*-[a-z0-9][a-z0-9-]*$/.test(laneTask)) {
    fail(`Tên thư mục task "${laneTask}" phải có dạng "lane<X>-<task-slug>" bằng chữ thường kebab-case (VD: lane1-fix-inventory-shop).`);
  }
  const modelInfo = parseAgentModelDir(agentModelDir);
  return {
    rel,
    type,
    laneTask,
    ...modelInfo,
    taskRel: `agents/branches/${type}/${laneTask}`,
  };
}

/** Nhận đường dẫn task hoặc nhánh rồi trả thông tin đã tách.
 * @param {string} rawPath Đường dẫn tương đối của thư mục task hoặc nhánh.
 * @returns {object} Loại đường dẫn và các phần đã kiểm tra.
 * @throws Khi cấu trúc hoặc tên task/nhánh sai định dạng.
 */
function parseTaskOrBranchPath(rawPath) {
  const rel = norm(rawPath);
  const parts = rel.split("/");
  if (parts.length === 5) {
    const parsed = parseBranchPath(rel);
    return { kind: "branch", ...parsed };
  }
  if (parts.length === 4 && parts[0] === "agents" && parts[1] === "branches") {
    const [, , type, laneTask] = parts;
    if (!ALLOWED_TYPES.has(type)) fail(`Loại nhánh "${type}" không hợp lệ.`);
    if (!/^lane[1-9]\d*-[a-z0-9][a-z0-9-]*$/.test(laneTask)) {
      fail(`Tên thư mục task "${laneTask}" phải có dạng "lane<X>-<task-slug>".`);
    }
    return { kind: "task", rel, type, laneTask, taskRel: rel };
  }
  fail(`Đường dẫn "${rawPath}" phải là thư mục task (4 cấp) hoặc thư mục nhánh model (5 cấp) dưới agents/branches/.`);
}

/** Liệt kê tệp trong branch theo thứ tự tên, bỏ các tệp handoff và manifest.
 * @param {string} branchAbs Đường dẫn tuyệt đối của branch.
 * @returns {string[]} Đường dẫn tương đối của các tệp làm việc.
 */
function walkBranchFiles(branchAbs) {
  const out = [];
  if (!fileSystem.existsSync(branchAbs)) return out;
  /** Đi sâu qua thư mục con và thêm các tệp không phải metadata vào danh sách. */
  const walk = (dir) => {
    for (const entry of fileSystem.readdirSync(dir)) {
      const full = filePath.join(dir, entry);
      const rel = norm(filePath.relative(branchAbs, full));
      safePath(branchAbs, rel, fileSystem.lstatSync(full).isDirectory() ? "directory" : "file");
      if (
        rel === "BRANCH_MANIFEST.json" ||
        rel === "BRANCH_HANDOFF.md" ||
        rel === "PROMPT.md" ||
        rel === "CONTINUATION_BUNDLE.json"
      )
        continue;
      const st = fileSystem.statSync(full);
      if (st.isDirectory()) walk(full);
      else out.push(rel);
    }
  };
  walk(branchAbs);
  return out.sort();
}

/** Đọc manifest của branch, trả null nếu thiếu hoặc JSON không đọc được. */
function readManifest(branchAbs) {
  const mp = safePath(branchAbs, "BRANCH_MANIFEST.json");
  if (!fileSystem.existsSync(mp)) return null;
  try {
    return JSON.parse(fileSystem.readFileSync(mp, "utf8"));
  } catch {
    return null;
  }
}

/** Ghi lại manifest JSON của branch. */
function writeManifest(branchAbs, manifest) {
  fileSystem.writeFileSync(safePath(branchAbs, "BRANCH_MANIFEST.json"), JSON.stringify(manifest, null, 2), "utf8");
}

/** Tìm tệp mới hoặc có mã băm khác baseline đã lưu trong manifest. */
function computeDirtyFiles(branchAbs, manifest) {
  const files = walkBranchFiles(branchAbs);
  const baseHashes = manifest?.baselineHashes || {};
  const dirty = [];
  for (const f of files) {
    const abs = filePath.join(branchAbs, f);
    if (!baseHashes[f]) {
      dirty.push(f);
    } else if (sha256File(abs) !== baseHashes[f]) {
      dirty.push(f);
    }
  }
  return dirty;
}

/** Tìm mọi thư mục task trực tiếp dưới các loại nhánh được hỗ trợ.
 * @returns {string[]} Đường dẫn tương đối của các thư mục task.
 */
function discoverAllTaskDirs() {
  const branchesRoot = filePath.join(ROOT, "agents/branches");
  if (!fileSystem.existsSync(branchesRoot)) return [];
  const taskDirs = [];
  for (const typeDir of fileSystem.readdirSync(branchesRoot)) {
    if (!ALLOWED_TYPES.has(typeDir)) continue;
    const typeAbs = safePath(ROOT, "agents/branches/" + typeDir, "directory");
    for (const laneDir of fileSystem.readdirSync(typeAbs)) {
      const laneAbs = filePath.join(typeAbs, laneDir);
      if (!fileSystem.lstatSync(laneAbs).isDirectory()) continue;
      safePath(typeAbs, laneDir, "directory");
      taskDirs.push(`agents/branches/${typeDir}/${laneDir}`);
    }
  }
  return taskDirs.sort();
}

/** Tổng hợp trạng thái các lane của task và tệp đang bị nhiều lane cùng sửa.
 * @param {string} taskRel Đường dẫn tương đối của thư mục task.
 * @returns {object} Báo cáo mode, trạng thái, thành viên và tệp chồng lấn.
 * @throws Khi thư mục task không tồn tại.
 */
function buildTaskStatusReport(taskRel) {
  const taskAbs = safePath(ROOT, taskRel, "directory");
  if (!fileSystem.existsSync(taskAbs)) {
    fail(`Thư mục task không tồn tại: ${taskRel}`);
  }
  const subdirs = fileSystem
    .readdirSync(taskAbs)
    .filter((d) => fileSystem.lstatSync(filePath.join(taskAbs, d)).isDirectory())
    .sort();
  if (subdirs.length === 0) {
    return { taskDir: taskRel, mode: "EMPTY", state: "EMPTY", memberCount: 0, members: [], overlappingFiles: [] };
  }
  const mode = subdirs.length === 1 ? "DISJOINT" : "CONFLICT_CLUSTER";
  const branchSummaries = [];
  const fileToBranches = new Map();
  let allCompleted = true;

  for (const sub of subdirs) {
    const bRel = `${taskRel}/${sub}`;
    const bAbs = safePath(taskAbs, sub, "directory");
    const manifest = readManifest(bAbs) || {};
    const handoffExists = fileSystem.existsSync(filePath.join(bAbs, "BRANCH_HANDOFF.md"));
    const trustedStatus = companyStatus(bRel);
    const workerStatus = manifest.status || (handoffExists ? "COMPLETED" : "INITIALIZED");
    // Khi Company vẫn giữ nhánh ở ACTIVE, trạng thái INTEGRATED trong manifest của Worker chưa có hiệu lực.
    let status;
    if (trustedStatus === "ACTIVE") {
      status = workerStatus === "INTEGRATED" ? "RUNNING" : workerStatus;
    } else {
      status = trustedStatus || workerStatus;
    }
    const isDone = (status === "COMPLETED" || status === "INTEGRATED") && handoffExists;
    if (!isDone) allCompleted = false;
    const files = walkBranchFiles(bAbs);
    const dirtyFiles = computeDirtyFiles(bAbs, manifest);
    for (const f of files) {
      if (!fileToBranches.has(f)) fileToBranches.set(f, []);
      fileToBranches.get(f).push(sub);
    }
    branchSummaries.push({
      branch: bRel,
      modelDir: sub,
      baseModelEffort: manifest.baseModelEffort || sub.replace(/-w[1-9]\d*$/, ""),
      workerSlot: manifest.workerSlot ?? null,
      status,
      threadId: manifest.threadId || null,
      activeAccount: manifest.activeAccount || null,
      authorLineage: manifest.authorLineage || (manifest.activeAccount ? [manifest.activeAccount] : []),
      assignedTask: manifest.assignedTask || null,
      lastCompletedStep: manifest.lastCompletedStep || null,
      lastError: manifest.lastError || null,
      promptFile: manifest.promptFile || null,
      handoffReady: handoffExists,
      files,
      dirtyFiles,
      updatedAt: manifest.updatedAt || manifest.createdAt || null,
    });
  }

  const overlappingFiles = [...fileToBranches.entries()]
    .filter(([, holders]) => holders.length > 1)
    .map(([file, holders]) => ({ file, holders }));

  let clusterState = "IN_PROGRESS";
  const allIntegrated = branchSummaries.every((m) => m.status === "INTEGRATED");
  const hasPaused = branchSummaries.some((m) => m.status === "PAUSED_QUOTA" || m.status === "PAUSED_NETWORK");
  if (allIntegrated) {
    clusterState = "INTEGRATED";
  } else if (mode === "DISJOINT") {
    if (allCompleted) {
      clusterState = "READY_FOR_IMMEDIATE_REVIEW";
    } else if (hasPaused) {
      clusterState = "PAUSED";
    }
  } else {
    clusterState = allCompleted ? "READY_TO_MERGE_CLUSTER" : "WAITING_FOR_CONFLICT_CLUSTER";
  }

  return {
    taskDir: taskRel,
    mode,
    state: clusterState,
    memberCount: subdirs.length,
    members: branchSummaries,
    overlappingFiles,
  };
}

/** Ghi snapshot trạng thái hiện tại của mọi task vào ORCHESTRATOR_STATE.json. */
function syncOrchestratorState() {
  const stateAbs = safePath(ROOT, ORCHESTRATOR_STATE_REL);
  const branchesRoot = filePath.join(ROOT, "agents/branches");
  if (!fileSystem.existsSync(branchesRoot)) return;
  const tasks = discoverAllTaskDirs().map((t) => buildTaskStatusReport(t));
  const payload = {
    updatedAt: new Date().toISOString(),
    laneCount: tasks.length,
    lanes: tasks,
  };
  fileSystem.writeFileSync(stateAbs, JSON.stringify(payload, null, 2), "utf8");
}

/** Tạo danh sách lane đã xong và bước cần làm để tiếp tục phần còn lại.
 * @param {string[]} taskDirs Các thư mục task cần kiểm tra.
 * @returns {object} Danh sách lane bỏ qua và hành động khôi phục.
 */
function buildRecoveryPlan(taskDirs) {
  const skipped = [];
  const actions = [];
  for (const taskRel of taskDirs) {
    const report = buildTaskStatusReport(taskRel);
    for (const m of report.members) {
      if (m.status === "INTEGRATED" || (m.status === "COMPLETED" && m.handoffReady)) {
        skipped.push({
          branch: m.branch,
          taskDir: taskRel,
          status: m.status,
          reason: m.status === "INTEGRATED" ? "Đã tích hợp vào cây chính" : "Đã hoàn tất và có BRANCH_HANDOFF.md",
        });
        continue;
      }
      const isCodex = m.baseModelEffort.startsWith("codex-");
      const codexParts = isCodex ? m.baseModelEffort.replace(/^codex-/, "").match(/^(.*)-(medium|high|xhigh)$/) : null;
      const modelName = codexParts ? codexParts[1] : m.baseModelEffort;
      const effortName = codexParts ? codexParts[2] : null;
      const action = m.threadId ? "RESUME_THREAD" : "RESTART_FROM_BRANCH_DISK";
      const grantTaskPlaceholder = m.assignedTask || "<taskId>";
      const resumeCommand =
        isCodex && m.threadId && effortName
          ? `node .agents/skills/agent-orchestrate/scripts/resume_codex_thread.mjs ${m.threadId} ${modelName} ${effortName} ${m.promptFile || "<promptFile>"} --branch ${m.branch} --grant-task ${grantTaskPlaceholder} --grant-slot <slotId>`
          : null;
      actions.push({
        branch: m.branch,
        taskDir: taskRel,
        mode: report.mode,
        status: m.status,
        action,
        threadId: m.threadId,
        activeAccount: m.activeAccount,
        authorLineage: m.authorLineage,
        assignedTask: m.assignedTask,
        lastCompletedStep: m.lastCompletedStep,
        lastError: m.lastError,
        dirtyFiles: m.dirtyFiles,
        resumeCommand,
      });
    }
  }
  return {
    generatedAt: new Date().toISOString(),
    skippedCount: skipped.length,
    actionCount: actions.length,
    skipped,
    actions,
  };
}

/** Đối chiếu báo cáo research, handoff cũ và trạng thái nhánh trên đĩa.
 * @returns {object} Báo cáo research đã xác minh, handoff cũ và trạng thái nhánh.
 */
function buildReconcileReport() {
  const verifiedResearchReports = [];
  const researchRoot = filePath.join(ROOT, "docs/research");
  if (fileSystem.existsSync(researchRoot)) {
    /** Tìm báo cáo research đã xác minh và lưu model, conversation cùng mã băm. */
    const walkResearch = (dir) => {
      for (const entry of fileSystem.readdirSync(dir, { withFileTypes: true })) {
        const full = filePath.join(dir, entry.name);
        if (entry.isDirectory()) {
          walkResearch(full);
        } else if (entry.isFile() && entry.name.endsWith(".md")) {
          const text = fileSystem.readFileSync(full, "utf8");
          const m = text.match(
            /^<!--\s*model:\s*([^;]+);\s*conversation:\s*([\da-f-]{36});\s*read_only_verified:\s*true\s*-->/i
          );
          if (m) {
            verifiedResearchReports.push({
              file: norm(filePath.relative(ROOT, full)),
              model: m[1].trim(),
              conversationId: m[2].trim(),
              sha256: sha256File(full),
            });
          }
        }
      }
    };
    walkResearch(researchRoot);
  }

  const staleHandoffs = [];
  const handoffRoot = filePath.join(ROOT, "docs/handoff");
  if (fileSystem.existsSync(handoffRoot)) {
    for (const entry of fileSystem.readdirSync(handoffRoot, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".md") || entry.name === "README.md") continue;
      const full = filePath.join(handoffRoot, entry.name);
      const rel = norm(filePath.relative(ROOT, full));
      const text = fileSystem.readFileSync(full, "utf8");
      if (/chưa\s+gọi\s+gemini/i.test(text) && verifiedResearchReports.length > 0) {
        staleHandoffs.push({
          file: rel,
          reason: "Handoff còn ghi 'Chưa gọi Gemini' nhưng trên đĩa đã có báo cáo read_only_verified: true",
          availableReportsCount: verifiedResearchReports.length,
        });
      }
    }
  }

  const taskDirs = discoverAllTaskDirs();
  const branches = taskDirs.map((t) => buildTaskStatusReport(t));
  return {
    checkedAt: new Date().toISOString(),
    verifiedResearchReports,
    staleHandoffs,
    branches,
  };
}

/** Chuyển các đối số --name value thành object cờ của CLI. */
function parseFlags(args) {
  const flags = {};
  for (let i = 0; i < args.length; i++) {
    const k = args[i];
    if (k.startsWith("--")) {
      const val = i + 1 < args.length && !args[i + 1].startsWith("--") ? args[++i] : "true";
      flags[k.slice(2)] = val;
    }
  }
  return flags;
}

const [cmd, targetArg, ...restArgs] = process.argv.slice(2);
/** Thực hiện lệnh branch đã chọn và đồng bộ trạng thái sau thao tác ghi.
 * @throws Khi cú pháp, đường dẫn hoặc trạng thái branch không hợp lệ.
 */
function run() {
  if (!cmd || !targetArg) {
    fail(
      "Cách gọi: manage_virtual_branch.mjs <init|checkpoint|continue-on-new-account|reconcile|status|recover|integrate|clean> <branchOrTaskPath|--all> [args...]"
    );
  }

  if (targetArg !== "--all" && (filePath.isAbsolute(targetArg) || targetArg.includes(":"))) fail("Expected a relative branch path");
  if (cmd.startsWith("company-")) {
    const result = companyCommand(cmd, parseBranchPath(targetArg), restArgs);
    console.log(JSON.stringify(result));
    return;
  }
  if (cmd === "init") {
    const info = parseBranchPath(targetArg);
    const branchAbs = safePath(ROOT, info.rel, "directory");
    guardDirect("init", info);
    for (const input of restArgs) {
      const rel = allowedTarget(input.replaceAll("\\", "/"));
      safePath(ROOT, rel);
      safePath(branchAbs, rel);
    }
    fileSystem.mkdirSync(branchAbs, { recursive: true });
    const cloned = {};
    for (const rawFile of restArgs) {
      const fileRel = norm(rawFile);
      if (isForbiddenTarget(fileRel)) {
        fail(`Không được phép clone vùng cấm "${fileRel}" vào nhánh ảo.`);
      }
      const srcAbs = filePath.join(ROOT, fileRel);
      if (fileSystem.existsSync(srcAbs) && fileSystem.statSync(srcAbs).isFile()) {
        const dstAbs = filePath.join(branchAbs, fileRel);
        fileSystem.mkdirSync(filePath.dirname(dstAbs), { recursive: true });
        fileSystem.copyFileSync(srcAbs, dstAbs);
        cloned[fileRel] = sha256File(srcAbs);
      }
    }
    const now = new Date().toISOString();
    const manifest = {
      branch: info.rel,
      taskDir: info.taskRel,
      type: info.type,
      laneTask: info.laneTask,
      agentModelEffort: info.agentModelEffort,
      baseModelEffort: info.baseModelEffort,
      workerSlot: info.workerSlot,
      status: "INITIALIZED",
      threadId: null,
      assignedTask: null,
      activeAccount: null,
      authorLineage: [],
      allowedFiles: Object.keys(cloned),
      promptFile: null,
      lastCompletedStep: null,
      lastError: null,
      createdAt: now,
      updatedAt: now,
      baselineHashes: cloned,
    };
    writeManifest(branchAbs, manifest);
    syncOrchestratorState();
    console.log(`Đã khởi tạo nhánh ảo: ${info.rel} (đã clone ${Object.keys(cloned).length} file gốc).`);
  } else if (cmd === "checkpoint") {
    const info = parseBranchPath(targetArg);
    const branchAbs = safePath(ROOT, info.rel, "directory");
    if (!fileSystem.existsSync(branchAbs)) {
      fail(`Nhánh ảo không tồn tại: ${info.rel}`);
    }
    const manifest = readManifest(branchAbs);
    if (!manifest) {
      fail(`Thiếu BRANCH_MANIFEST.json trong ${info.rel}`);
    }
    const flags = parseFlags(restArgs);
    if (flags.status === "INTEGRATED" || flags["allowed-files"]) guardDirect("checkpoint", info);
    if (flags.status) {
      if (!ALLOWED_STATUSES.has(flags.status)) {
        fail(`Trạng thái "${flags.status}" không hợp lệ (cho phép: ${[...ALLOWED_STATUSES].join(", ")}).`);
      }
      manifest.status = flags.status;
    }
    if (flags.thread) manifest.threadId = flags.thread;
    if (flags.task) manifest.assignedTask = flags.task;
    if (flags.step) manifest.lastCompletedStep = flags.step;
    if (flags.error !== undefined) manifest.lastError = flags.error === "none" ? null : flags.error;
    if (flags["prompt-file"]) manifest.promptFile = norm(flags["prompt-file"]);
    if (flags["allowed-files"]) {
      manifest.allowedFiles = flags["allowed-files"]
        .split(",")
        .map((x) => norm(x.trim()))
        .filter(Boolean);
    }
    manifest.updatedAt = new Date().toISOString();
    writeManifest(branchAbs, manifest);
    syncOrchestratorState();
    console.log(JSON.stringify({ branch: info.rel, status: manifest.status, threadId: manifest.threadId, updatedAt: manifest.updatedAt }));
  } else if (cmd === "continue-on-new-account") {
    const info = parseBranchPath(targetArg);
    const branchAbs = safePath(ROOT, info.rel, "directory");
    if (!fileSystem.existsSync(branchAbs)) {
      fail(`Nhánh ảo không tồn tại: ${info.rel}`);
    }
    const manifest = readManifest(branchAbs);
    if (!manifest) {
      fail(`Thiếu BRANCH_MANIFEST.json trong ${info.rel}`);
    }
    const flags = parseFlags(restArgs);
    const newAccount = flags["new-account"];
    if (!newAccount || !/^[a-z0-9][a-z0-9_.:@/-]{0,149}$/i.test(newAccount)) {
      fail("Phải truyền --new-account <slotId> hợp lệ khi chuyển tiếp tài khoản/workspace.");
    }
    const workspaceType = flags["workspace-type"] || null;
    const compState = companyStateOrNull(info.rel);
    const previousAccount = manifest.activeAccount || compState?.author || null;
    let lineage = Array.isArray(manifest.authorLineage) && manifest.authorLineage.length > 0
      ? [...manifest.authorLineage]
      : compState?.authorLineage
      ? [...compState.authorLineage]
      : previousAccount
      ? [previousAccount]
      : [];
    if (!lineage.some((a) => a.toLowerCase() === newAccount.toLowerCase())) {
      lineage.push(newAccount);
    }
    if (compState) {
      lineage = appendCompanyAuthorLineage(info.rel, newAccount);
    }
    const dirtyFiles = computeDirtyFiles(branchAbs, manifest);
    const fileSnapshots = dirtyFiles.map((fileRel) => {
      const abs = filePath.join(branchAbs, fileRel);
      return {
        file: fileRel,
        currentSha256: sha256File(abs),
        baselineSha256: manifest.baselineHashes?.[fileRel] || null,
        preview: fileSystem.readFileSync(abs, "utf8").slice(0, 4000),
      };
    });
    const now = new Date().toISOString();
    const bundle = {
      branch: info.rel,
      assignedTask: manifest.assignedTask || compState?.ticket || null,
      previousAccount,
      previousThreadId: manifest.threadId || null,
      newAccount,
      workspaceType,
      authorLineage: lineage,
      lastCompletedStep: manifest.lastCompletedStep || null,
      lastError: manifest.lastError || null,
      dirtyFiles,
      allowedFiles: manifest.allowedFiles || compState?.allowedFiles || [],
      fileSnapshots,
      createdAt: now,
    };
    const bundleRel = `${info.rel}/CONTINUATION_BUNDLE.json`;
    fileSystem.writeFileSync(safePath(branchAbs, "CONTINUATION_BUNDLE.json"), JSON.stringify(bundle, null, 2), "utf8");
    manifest.previousAccount = previousAccount;
    manifest.previousThreadId = manifest.threadId || null;
    manifest.activeAccount = newAccount;
    manifest.workspaceType = workspaceType;
    manifest.authorLineage = lineage;
    manifest.threadId = null;
    manifest.updatedAt = now;
    writeManifest(branchAbs, manifest);
    syncOrchestratorState();
    console.log(
      JSON.stringify({
        branch: info.rel,
        previousAccount,
        newAccount,
        workspaceType,
        dirtyFiles,
        authorLineage: lineage,
        bundlePath: bundleRel,
      })
    );
  } else if (cmd === "preflight") {
    const preflightStartedAt = Date.now();
    const branchInformation = parseBranchPath(targetArg);
    const branchAbsolutePath = safePath(ROOT, branchInformation.rel, "directory");
    if (!fileSystem.existsSync(branchAbsolutePath)) {
      fail(`ERROR_PREFLIGHT_BRANCH_MISSING: Nhánh ảo không tồn tại: ${branchInformation.rel}`);
    }
    const manifest = readManifest(branchAbsolutePath);
    if (!manifest || manifest.branch !== branchInformation.rel) {
      fail(`ERROR_PREFLIGHT_MANIFEST_INVALID: Thiếu hoặc sai BRANCH_MANIFEST.json trong ${branchInformation.rel}`);
    }
    const currentStatus = companyStatus(branchInformation.rel) || manifest.status;
    if (currentStatus === "INTEGRATED" || currentStatus === "MERGING") {
      fail(`ERROR_PREFLIGHT_BRANCH_CLOSED: Nhánh "${branchInformation.rel}" đang ở trạng thái ${currentStatus}.`);
    }
    const allowedFiles = Array.isArray(manifest.allowedFiles) ? manifest.allowedFiles : [];
    const baselineHashes = manifest.baselineHashes || {};
    for (const relativeFile of allowedFiles) {
      const normalizedFile = norm(relativeFile);
      if (isForbiddenTarget(normalizedFile)) {
        fail(`ERROR_PREFLIGHT_FORBIDDEN_FILE: Đường dẫn cấm trong allowedFiles: ${normalizedFile}`);
      }
      const targetInsideBranch = safePath(branchAbsolutePath, normalizedFile, "file");
      if (baselineHashes[normalizedFile] && !fileSystem.existsSync(targetInsideBranch)) {
        fail(`ERROR_PREFLIGHT_MISSING_ALLOWED_FILE: Thiếu tệp nền đã cấp phép trong nhánh ảo: ${normalizedFile}`);
      }
    }
    const flags = parseFlags(restArgs);
    let grantChecked = false;
    if (flags["grant-task"] || flags["grant-slot"]) {
      if (!flags["grant-task"] || !flags["grant-slot"]) {
        fail("ERROR_PREFLIGHT_GRANT_FLAGS: Phải truyền đủ cả --grant-task và --grant-slot.");
      }
      const defaultGrantParameters = parseBranchGrantDefaults(branchInformation.baseModelEffort);
      checkAssignmentGrantSlot(ROOT, flags["grant-task"], flags["grant-slot"], {
        provider: flags.provider || defaultGrantParameters.provider,
        model: flags.model || defaultGrantParameters.model,
        effort: flags.effort || defaultGrantParameters.effort,
      });
      grantChecked = true;
    }
    console.log(JSON.stringify({
      ok: true,
      branch: branchInformation.rel,
      status: currentStatus,
      checkedFilesCount: allowedFiles.length,
      grantChecked,
      durationMs: Date.now() - preflightStartedAt,
    }));
  } else if (cmd === "reconcile") {
    const report = buildReconcileReport();
    syncOrchestratorState();
    console.log(JSON.stringify(report, null, 2));
  } else if (cmd === "status") {
    if (targetArg === "--all") {
      const taskDirs = discoverAllTaskDirs();
      const lanes = taskDirs.map((t) => buildTaskStatusReport(t));
      syncOrchestratorState();
      console.log(JSON.stringify({ updatedAt: new Date().toISOString(), laneCount: lanes.length, lanes }, null, 2));
    } else {
      const info = parseTaskOrBranchPath(targetArg);
      const report = buildTaskStatusReport(info.taskRel);
      console.log(JSON.stringify(report, null, 2));
    }
  } else if (cmd === "recover") {
    const taskDirs =
      targetArg === "--all"
        ? discoverAllTaskDirs()
        : [parseTaskOrBranchPath(targetArg).taskRel];
    const plan = buildRecoveryPlan(taskDirs);
    console.log(JSON.stringify(plan, null, 2));
  } else if (cmd === "integrate") {
    const info = parseBranchPath(targetArg);
    const branchAbs = safePath(ROOT, info.rel, "directory");
    if (!fileSystem.existsSync(branchAbs)) {
      fail(`Nhánh ảo không tồn tại: ${info.rel}`);
    }
    guardDirect("integrate", info);
    const taskAbs = safePath(ROOT, info.taskRel, "directory");
    const siblingDirs = fileSystem
      .readdirSync(taskAbs)
      .filter((d) => fileSystem.lstatSync(filePath.join(taskAbs, d)).isDirectory());
    if (siblingDirs.length > 1) {
      for (const sib of siblingDirs) {
        const sibAbs = filePath.join(taskAbs, sib);
        const sibManifest = readManifest(sibAbs);
        const sibStatus = sibManifest?.status || null;
        if (
          !fileSystem.existsSync(filePath.join(sibAbs, "BRANCH_HANDOFF.md")) ||
          (sibStatus && sibStatus !== "COMPLETED" && sibStatus !== "INTEGRATED")
        ) {
          fail(
            `Nhánh "${info.rel}" thuộc cụm CONFLICT_CLUSTER (${info.taskRel}) và nhánh "${sib}" chưa hoàn tất (status=${sibStatus || "MISSING_HANDOFF"}). Theo TW-11 (OL-2026-11-22-A04, A18), phải đợi toàn bộ cụm bàn giao đủ mới merge!`
          );
        }
      }
    }
    const branchFiles = walkBranchFiles(branchAbs);
    const filterSet = restArgs.length > 0 ? new Set(restArgs.map(norm)) : null;
    const selected = branchFiles.filter((file) => !filterSet || filterSet.has(file));
    for (const file of selected) {
      allowedTarget(file);
      safePath(ROOT, file);
    }
    guardDirect("integrate", info, selected);
    const integrated = [];
    for (const f of branchFiles) {
      if (filterSet && !filterSet.has(f)) continue;
      if (isForbiddenTarget(f)) {
        fail(`Từ chối tích hợp file thuộc vùng bảo vệ/cấm: ${f}`);
      }
      const srcAbs = filePath.join(branchAbs, f);
      const dstAbs = filePath.join(ROOT, f);
      fileSystem.mkdirSync(filePath.dirname(dstAbs), { recursive: true });
      fileSystem.copyFileSync(srcAbs, dstAbs);
      integrated.push({ file: f, sha256: sha256File(dstAbs) });
    }
    const manifest = readManifest(branchAbs);
    if (manifest) {
      const now = new Date().toISOString();
      manifest.status = "INTEGRATED";
      manifest.integratedAt = now;
      manifest.updatedAt = now;
      writeManifest(branchAbs, manifest);
    }
    syncOrchestratorState();
    console.log(`Đã tích hợp ${integrated.length} file từ ${info.rel} vào working tree:`);
    for (const item of integrated) {
      console.log(`  [INTEGRATED] ${item.file} (SHA256=${item.sha256})`);
    }
  } else if (cmd === "clean") {
    const info = parseTaskOrBranchPath(targetArg);
    guardDirect("clean", info);
    const abs = safePath(ROOT, info.rel, "directory");
    if (fileSystem.existsSync(abs)) {
      fileSystem.rmSync(abs, { recursive: true, force: true });
      console.log(`Đã dọn sạch thư mục nhánh ảo: ${info.rel}`);
    } else {
      console.log(`Thư mục nhánh ảo không còn tồn tại: ${info.rel}`);
    }
    syncOrchestratorState();
  } else {
    fail(
      `Lệnh không hợp lệ "${cmd}" (chỉ hỗ trợ: init, checkpoint, continue-on-new-account, reconcile, status, recover, integrate, clean).`
    );
  }
}

try {
  if (cmd === "preflight" || cmd === "recover" || cmd === "reconcile" || (cmd === "status" && targetArg !== "--all")) run();
  else await withWriterLock(run);
} catch (error) {
  fail(error.message);
}

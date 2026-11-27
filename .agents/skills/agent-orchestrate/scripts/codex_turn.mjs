import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { consumeAssignmentGrantSlot } from "./assignment_grant.mjs";

const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const approved = new Map([
  ["gpt-6.2-sol", ["high", "xhigh"]],
  ["gpt-6.2-astra", ["high", "medium"]],
]);

function checkedPath(location) {
  const absolute = path.resolve(location);
  if (
    path.relative(absolute, fs.realpathSync.native(absolute)) !== "" ||
    fs.lstatSync(absolute).isSymbolicLink()
  ) {
    throw new Error("Đường dẫn checkpoint hoặc lane không được liên kết.");
  }
  return absolute;
}

function checkLaneTree(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isSymbolicLink() || /^\.codex$|^\.git$/i.test(entry.name))
      throw new Error("Lane chứa liên kết hoặc cấu hình runtime cục bộ.");
    if (entry.isDirectory()) checkLaneTree(file);
    else if (!entry.isFile() || fs.statSync(file).nlink !== 1)
      throw new Error("Lane chứa file đặc biệt hoặc hard link.");
  }
}

function atomicWrite(file, data) {
  const tmp = file + "." + randomUUID();
  fs.writeFileSync(tmp, data, { flag: "wx", mode: 0o600 });
  try {
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function nativeCodex() {
  const exe = process.platform === "win32" ? "codex.exe" : "codex";
  const paths = (process.env.PATH || "")
    .split(path.delimiter)
    .filter(path.isAbsolute);
  if (
    process.platform === "win32" &&
    process.env.APPDATA &&
    ["x64", "arm64"].includes(process.arch)
  ) {
    const arch = process.arch === "x64" ? "x86_64" : "aarch64";
    paths.unshift(
      path.join(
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
    const file = path.join(dir, exe);
    if (!fs.existsSync(file)) continue;
    const actual = fs.realpathSync.native(file);
    const rel = path.relative(process.cwd(), actual);
    if (rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel))
      return actual;
  }
  throw new Error("Không tìm thấy Codex CLI native ngoài workspace.");
}

function decodeTurn(stdout) {
  let threadId = null,
    state = "initial",
    final = "",
    diagnostic = "",
    invalid = false;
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

export function codexTurn(resume, args) {
  const pos = [];
  let branch = process.env.BRANCH_PATH || null,
    readOnly = false,
    grantTask = process.env.COMPANY_GRANT_TASK || null,
    grantSlot = process.env.COMPANY_GRANT_SLOT || null,
    accountProfile = process.env.CODEX_ACCOUNT_PROFILE || null;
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
    else pos.push(args[i]);
  }
  const [identity, model, effort, promptFile, out] = pos;
  if (
    pos.length < 4 ||
    pos.length > 5 ||
    !approved.get(model)?.includes(effort) ||
    (resume && !uuid.test(identity))
  )
    throw new Error("Kiểm lại thread, model, effort và đường dẫn prompt.");
  const prompt = fs.readFileSync(promptFile, "utf8");
  const root = fs.realpathSync.native(process.cwd());

  if (grantTask || grantSlot) {
    if (!grantTask || !grantSlot) {
      throw new Error("Phải truyền đủ cả --grant-task và --grant-slot.");
    }
  }

  let resolvedProfileDir = null;
  if (accountProfile) {
    resolvedProfileDir = checkedPath(accountProfile);
    if (!fs.statSync(resolvedProfileDir).isDirectory()) {
      throw new Error("Thư mục --account-profile không hợp lệ.");
    }
  }

  let cwd = root,
    manifest,
    manifestFile,
    bindingFile,
    binding;
  if (branch) {
    const parts = branch.split("/");
    if (
      !/^agents\/branches\/(feature|fix|docs|test|refactor)\/lane[1-9]\d*-[a-z0-9][a-z0-9-]*\/[a-z0-9.-]+$/.test(
        branch,
      ) ||
      parts[4].replace(/-w[1-9]\d*$/, "") !== "codex-" + model + "-" + effort
    )
      throw new Error("Nhánh không khớp model/effort.");
    cwd = checkedPath(path.join(root, branch));
    checkLaneTree(cwd);
    manifestFile = checkedPath(path.join(cwd, "BRANCH_MANIFEST.json"));
    manifest = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
    if (manifest.branch !== branch)
      throw new Error("Sai định danh lane trong manifest.");
    const ctl = path.join(root, "agents/branches/.control");
    for (const dir of [ctl, path.join(ctl, "launch")]) {
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { mode: 0o700 });
      checkedPath(dir);
    }
    bindingFile = path.join(ctl, "launch", parts.slice(2).join("_") + ".json");
    if (fs.existsSync(bindingFile))
      binding = JSON.parse(fs.readFileSync(checkedPath(bindingFile), "utf8"));
    if (
      resume &&
      (!binding || binding.threadId !== identity || binding.branch !== branch)
    )
      throw new Error("Thread chưa được launcher xác nhận cho lane này.");
  }

  const exe = nativeCodex();
  const attemptId = randomUUID();
  // Chỉ tiêu lượt Grant SAU KHI đã kiểm xong profile, nhánh, manifest và executable (R-05, OL-2026-11-27-A12).
  if (grantTask && grantSlot) {
    consumeAssignmentGrantSlot(root, grantTask, grantSlot, {
      provider: "codex",
      model,
      effort,
      attemptId,
    });
  }
  const sandbox =
    !branch || readOnly || (resume && binding?.sandbox === "read-only")
      ? "read-only"
      : "workspace-write";
  function checkpoint(status, threadId, lastError = null, finalSha256 = null) {
    if (!branch) return;
    checkedPath(cwd);
    checkedPath(path.dirname(bindingFile));
    const checkpoint = {
      attemptId,
      branch,
      threadId,
      status,
      sandbox,
      model,
      effort,
      accountProfile: resolvedProfileDir,
      finalSha256,
      updatedAt: new Date().toISOString(),
    };
    atomicWrite(bindingFile, JSON.stringify(checkpoint, null, 2));
    atomicWrite(
      manifestFile,
      JSON.stringify(
        { ...manifest, ...checkpoint, promptFile, lastError },
        null,
        2,
      ),
    );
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
  if (resume) flags.push("resume");
  flags.push("--json", "--skip-git-repo-check");
  if (resume) flags.push(identity);
  flags.push("-");
  checkpoint("RUNNING", resume ? identity : null);
  const childEnv = resolvedProfileDir
    ? { ...process.env, CODEX_HOME: resolvedProfileDir }
    : process.env;
  const timeoutMs = Math.max(60_000, Number(process.env.CODEX_TURN_TIMEOUT_MS || 1_200_000) || 1_200_000);
  const res = spawnSync(exe, flags, {
    cwd,
    input: prompt,
    encoding: "utf8",
    shell: false,
    windowsHide: true,
    timeout: timeoutMs,
    maxBuffer: 32 * 1024 * 1024,
    env: childEnv,
  });
  const turn = decodeTurn(res.stdout);
  if (resume && turn.threadId !== identity) turn.ok = false;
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
      const output = path.resolve(out);
      const parent = path.dirname(output);
      let existing = parent;
      while (!fs.existsSync(existing)) existing = path.dirname(existing);
      checkedPath(existing);
      fs.mkdirSync(parent, { recursive: true });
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

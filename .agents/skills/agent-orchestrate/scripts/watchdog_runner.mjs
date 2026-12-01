#!/usr/bin/env node
/**
 * Theo dõi tiến trình cho Orchestrator và Executor. Khi tiến trình treo, ghi nguyên nhân
 * và thử dừng cây tiến trình. Cờ `--max-retries` giới hạn số lượt chạy lại khi log ngừng tăng.
 */
//
// Cách gọi:
//   node .agents/skills/agent-orchestrate/scripts/watchdog_runner.mjs run --label <name> [--interval-ms 120000] [--max-retries 1] [--log-file <path>] [--done-regex <regex>] [--branch <branchPath>] -- <cmd> [args...]
//   node .agents/skills/agent-orchestrate/scripts/watchdog_runner.mjs scan

import fileSystem from "node:fs";
import filePath from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const DEFAULT_INTERVAL_MS = 120_000; // Chu kỳ mặc định của hồ sơ build dài (TW-14).
export const MAXIMUM_WATCHDOG_STALL_RESTARTS = 2;
const WATCHDOG_PROFILES = Object.freeze({
  cli: { profile: "cli", intervalMs: 15_000, maxRetries: 0, autoRestartOnStall: false },
  llm: { profile: "llm", intervalMs: 360_000, maxRetries: 0, autoRestartOnStall: false },
  build: { profile: "build", intervalMs: DEFAULT_INTERVAL_MS, maxRetries: 1, autoRestartOnStall: true },
});
const DEFAULT_DONE_REGEX =
  "Application will terminate with return code (\\d+)|=== FINAL ===|</test-run>";

/** Suy mã thoát từ dấu kết thúc và kết quả ở cuối log. */
function inferMarkerExitCode(match, tail) {
  if (match[1] !== undefined) return Number(match[1]);
  const matchedText = String(match[0] || "");
  if (/<\/test-run>/i.test(matchedText)) {
    const failedMatch = tail.match(/\bfailed\s*=\s*"(\d+)"/i);
    const resultMatch = tail.match(/\bresult\s*=\s*"([^"]+)"/i);
    if (failedMatch) {
      if (Number(failedMatch[1]) !== 0) return 1;
      return !resultMatch || /^passed$/i.test(resultMatch[1]) ? 0 : 1;
    }
    if (resultMatch) {
      return /^passed$/i.test(resultMatch[1]) ? 0 : 1;
    }
    // Thấy thẻ đóng của báo cáo vẫn cần số ca lỗi hoặc kết quả trước khi ghi nhận thành công.
    return 1;
  }
  return 0;
}

/** Yêu cầu dừng cả cây tiến trình rồi thử dừng riêng tiến trình chính. */
function killProcessTree(pid) {
  if (!pid || pid <= 0) return;
  try {
    if (process.platform === "win32") {
      spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { shell: false, stdio: "ignore" });
    } else {
      process.kill(-pid, "SIGKILL");
    }
  } catch {
    // Vẫn thử dừng tiến trình chính nếu không dừng được cả nhóm.
  }
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // PID có thể đã thoát khi lệnh dừng cả nhóm hoàn tất.
  }
}

/** Trả kích thước tệp, hoặc 0 nếu đường dẫn thiếu hay không đọc được. */
function getFileSizeSafe(filePath) {
  if (!filePath || !fileSystem.existsSync(filePath)) return 0;
  try {
    return fileSystem.statSync(filePath).size;
  } catch {
    return 0;
  }
}

/** Đọc log từ vị trí byte đã cho, giới hạn dữ liệu và trả chuỗi rỗng khi lỗi. */
function readTailSafe(filePath, startOffset, maxBytes = 8192) {
  if (!filePath || !fileSystem.existsSync(filePath)) return "";
  try {
    const stat = fileSystem.statSync(filePath);
    const start = Math.min(stat.size, Math.max(startOffset, stat.size - maxBytes));
    const fd = fileSystem.openSync(filePath, "r");
    const buf = Buffer.alloc(stat.size - start);
    fileSystem.readSync(fd, buf, 0, buf.length, start);
    fileSystem.closeSync(fd);
    return buf.toString("utf8");
  } catch {
    return "";
  }
}

/** Ghi các trường watchdog vào manifest branch nếu tệp manifest tồn tại. */
function updateBranchWatchdogState(branchPath, patch) {
  if (!branchPath) return;
  const mp = filePath.join(process.cwd(), branchPath, "BRANCH_MANIFEST.json");
  if (!fileSystem.existsSync(mp)) return;
  try {
    const m = JSON.parse(fileSystem.readFileSync(mp, "utf8"));
    Object.assign(m, patch, { updatedAt: new Date().toISOString() });
    fileSystem.writeFileSync(mp, JSON.stringify(m, null, 2), "utf8");
  } catch {}
}

/** Đọc profile watchdog, cờ giới hạn và lệnh con từ đối số CLI.
 * @param {string[]} argv Đối số sau tên script.
 * @returns {object} Cấu hình lần chạy, gồm profile và lệnh con.
 * @throws Khi tên profile, số lần thử lại hoặc đường dẫn nhánh không hợp lệ.
 */
export function parseWatchdogOptions(argv) {
  const sepIdx = argv.indexOf("--");
  const flagPart = sepIdx >= 0 ? argv.slice(0, sepIdx) : argv;
  const cmdPart = sepIdx >= 0 ? argv.slice(sepIdx + 1) : [];

  const opts = {
    mode: flagPart[0] || "run",
    profile: "llm",
    label: "task",
    intervalMs: null,
    wallTimeoutMs: null,
    maxRetries: null,
    logFile: null,
    doneRegex: DEFAULT_DONE_REGEX,
    branch: null,
    cmd: cmdPart[0] || null,
    cmdArgs: cmdPart.slice(1),
  };

  let legacyBuildProfile = false;
  // Tách cờ giám sát khỏi argv của tiến trình con trước khi chọn cấu hình theo profile.
  for (let i = 1; i < flagPart.length; i++) {
    const k = flagPart[i];
    const next = flagPart[i + 1];
    if (k === "--profile" && next) {
      const requestedProfile = String(flagPart[++i]).toLowerCase();
      // Lệnh lưu từ bản trước vẫn vào chế độ build và nhận marker kết thúc cũ.
      const profileName = requestedProfile === "unity" ? "build" : requestedProfile;
      if (!Object.hasOwn(WATCHDOG_PROFILES, profileName)) {
        throw new Error(`Hồ sơ watchdog không hợp lệ "${requestedProfile}" (cho phép: cli, llm, build).`);
      }
      opts.profile = profileName;
      legacyBuildProfile = requestedProfile === "unity";
    } else if (k === "--label" && next) opts.label = flagPart[++i];
    else if (k === "--interval-ms" && next) opts.intervalMs = Math.max(100, Number(flagPart[++i]) || DEFAULT_INTERVAL_MS);
    else if (k === "--wall-timeout-ms" && next) opts.wallTimeoutMs = Math.max(100, Number(flagPart[++i]) || 0);
    else if (k === "--max-retries" && next) {
      const parsedRetries = Number(flagPart[++i]);
      if (!Number.isSafeInteger(parsedRetries) || parsedRetries < 0 || parsedRetries > MAXIMUM_WATCHDOG_STALL_RESTARTS) {
        throw new Error(`ERROR_WATCHDOG_MAX_RETRIES_EXCEEDED: --max-retries phải là số nguyên từ 0 đến ${MAXIMUM_WATCHDOG_STALL_RESTARTS}.`);
      }
      opts.maxRetries = parsedRetries;
    }
    else if (k === "--log-file" && next) opts.logFile = flagPart[++i];
    else if (k === "--done-regex" && next) opts.doneRegex = flagPart[++i];
    else if (k === "--branch" && next) {
      const normalizedBranch = String(flagPart[++i]).replaceAll("\\", "/").replace(/^\/+|\/+$/gu, "");
      if (
        filePath.isAbsolute(normalizedBranch) ||
        normalizedBranch.includes("..") ||
        !normalizedBranch.startsWith("agents/branches/")
      ) {
        throw new Error(`ERROR_WATCHDOG_BRANCH_PATH_INVALID: --branch phải nằm trong agents/branches/: ${normalizedBranch}`);
      }
      opts.branch = normalizedBranch;
    }
  }
  if (legacyBuildProfile && opts.doneRegex === DEFAULT_DONE_REGEX) {
    opts.doneRegex += "|Exiting batchmode successfully now!";
  }
  const base = WATCHDOG_PROFILES[opts.profile];
  if (opts.intervalMs === null) opts.intervalMs = base.intervalMs;
  if (opts.maxRetries === null) opts.maxRetries = base.maxRetries;
  opts.autoRestartOnStall = base.autoRestartOnStall;
  return opts;
}

/** Chạy lệnh một lần và theo dõi log, dấu hoàn tất cùng thời hạn.
 * @param {object} opts Cấu hình lệnh, log và khoảng kiểm tra.
 * @param {number} attemptIndex Số thứ tự lần chạy hiện tại.
 * @returns {Promise<object>} Kết quả thoát, treo, hết giờ hoặc lỗi khởi chạy.
 */
async function runSingleAttempt(opts, attemptIndex) {
  return new Promise((resolve) => {
    const doneRe = new RegExp(opts.doneRegex, "i");
    let stdoutBytes = 0;
    let lastCheckedBytes = 0;
    const startOffset = getFileSizeSafe(opts.logFile);
    let lastCheckedLogFileSize = startOffset;
    let settled = false;
    let pollTimer = null;
    let watchdogTimer = null;
    let wallTimer = null;

    const child = spawn(opts.cmd, opts.cmdArgs, {
      cwd: process.cwd(),
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    /** Chốt kết quả một lần, dọn bộ hẹn giờ rồi giải quyết Promise của lần chạy. */
    const finish = (outcome) => {
      if (settled) return;
      settled = true;
      if (pollTimer) clearInterval(pollTimer);
      if (watchdogTimer) clearInterval(watchdogTimer);
      if (wallTimer) clearTimeout(wallTimer);
      resolve(outcome);
    };

    if (opts.wallTimeoutMs && opts.wallTimeoutMs > 0) {
      wallTimer = setTimeout(() => {
        killProcessTree(child.pid);
        finish({
          status: "WALL_TIMEOUT_EXCEEDED",
          exitCode: 124,
          pid: child.pid,
          attempt: attemptIndex,
          note: `Watchdog vượt deadline tuyệt đối ${opts.wallTimeoutMs}ms (kể cả khi vẫn phát log); đã dừng PID ${child.pid}.`,
        });
      }, opts.wallTimeoutMs);
    }

    child.stdout.on("data", (chunk) => {
      stdoutBytes += chunk.length;
      process.stdout.write(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stdoutBytes += chunk.length;
      process.stderr.write(chunk);
    });

    child.on("exit", (code) => {
      // Nếu tiến trình chính đã exit nhưng cháu giữ pipe không đóng (grandchild pipe inheritance trên Windows),
      // dọn cây tiến trình sau 250ms thay vì treo vô hạn chờ sự kiện "close".
      setTimeout(() => {
        if (!settled) {
          killProcessTree(child.pid);
          finish({
            status: "COMPLETED_HUNG_CLEANED",
            exitCode: code ?? 1,
            pid: child.pid,
            attempt: attemptIndex,
            note: `Tiến trình chính PID ${child.pid} đã exit(${code ?? 1}) nhưng tiến trình con giữ pipe; đã dọn cây tiến trình.`,
          });
        }
      }, 250).unref();
    });

    child.on("close", (code) => {
      finish({
        status: "EXITED_NORMALLY",
        exitCode: code ?? 1,
        attempt: attemptIndex,
      });
    });

    child.on("error", (err) => {
      finish({
        status: "SPAWN_ERROR",
        exitCode: 1,
        error: err.message,
        attempt: attemptIndex,
      });
    });

    const fastCheckMs = Math.min(250, Math.max(40, Math.floor(opts.intervalMs / 4)));
    let completedMarkerSeenAt = 0;

    pollTimer = setInterval(() => {
      if (!opts.logFile) return;
      const tail = readTailSafe(opts.logFile, startOffset);
      const match = tail.match(doneRe);
      if (match) {
        if (!completedMarkerSeenAt) {
          completedMarkerSeenAt = Date.now();
          return;
        }
        if (Date.now() - completedMarkerSeenAt >= fastCheckMs) {
          const parsedCode = inferMarkerExitCode(match, tail);
          killProcessTree(child.pid);
          finish({
            status: "COMPLETED_HUNG_CLEANED",
            exitCode: parsedCode,
            pid: child.pid,
            attempt: attemptIndex,
            note: `Phát hiện log hoàn tất (${match[0]}) nhưng tiến trình con giữ handle; đã tắt PID ${child.pid} với exitCode=${parsedCode}.`,
          });
        }
      }
    }, fastCheckMs);

    watchdogTimer = setInterval(() => {
      const curLogSize = getFileSizeSafe(opts.logFile);
      const tail = readTailSafe(opts.logFile, startOffset);
      const match = tail.match(doneRe);
      if (match) {
        const parsedCode = inferMarkerExitCode(match, tail);
        killProcessTree(child.pid);
        finish({
          status: "COMPLETED_HUNG_CLEANED",
          exitCode: parsedCode,
          pid: child.pid,
          attempt: attemptIndex,
          note: `Watchdog phát hiện tiến trình đã hoàn tất trong log nhưng bị treo handle; đã dọn PID ${child.pid} với exitCode=${parsedCode}.`,
        });
        return;
      }

      const byteDelta = stdoutBytes - lastCheckedBytes;
      const logDelta = curLogSize - lastCheckedLogFileSize;
      lastCheckedBytes = stdoutBytes;
      lastCheckedLogFileSize = curLogSize;

      if (byteDelta === 0 && logDelta === 0) {
        killProcessTree(child.pid);
        finish({
          status: "STALLED_MID_TASK",
          exitCode: 124,
          pid: child.pid,
          attempt: attemptIndex,
          tailLog: tail.slice(-500),
          note: `Watchdog phát hiện PID ${child.pid} treo không có tiến triển sau ${opts.intervalMs}ms; đã dừng cây tiến trình để sửa/khởi động lại.`,
        });
      }
    }, opts.intervalMs);
  });
}

/** Chạy điểm vào CLI của watchdog khi được gọi trực tiếp bằng Node.js. */
async function runWatchdogCommandLine() {
  const opts = parseWatchdogOptions(process.argv.slice(2));

  if (opts.mode === "describe-profile") {
    console.log(JSON.stringify({
      profile: opts.profile,
      intervalMs: opts.intervalMs,
      maxRetries: opts.maxRetries,
      autoRestartOnStall: opts.autoRestartOnStall,
    }));
    process.exit(0);
  }

  if (opts.mode === "scan" || opts.mode === "sweep") {
    const report = {
      scannedAt: new Date().toISOString(),
      watchdogIntervalSeconds: 120,
      orchestratorStateExists: fileSystem.existsSync(filePath.join(process.cwd(), "agents/branches/ORCHESTRATOR_STATE.json")),
    };
    console.log(JSON.stringify(report, null, 2));
    process.exit(0);
  }

  if (!opts.cmd) {
    console.error("Cách gọi: watchdog_runner.mjs run --label <name> [options] -- <command> [args...]");
    process.exit(2);
  }

  let finalOutcome = null;
  const restartedFromStall = [];

  for (let attempt = 1; attempt <= opts.maxRetries + 1; attempt++) {
    updateBranchWatchdogState(opts.branch, {
      watchdogLabel: opts.label,
      watchdogAttempt: attempt,
      watchdogLastCheckAt: new Date().toISOString(),
    });
    const outcome = await runSingleAttempt(opts, attempt);
    finalOutcome = outcome;

    if (outcome.status === "STALLED_MID_TASK" && opts.autoRestartOnStall && attempt <= opts.maxRetries) {
      restartedFromStall.push({
        attempt,
        pid: outcome.pid,
        note: outcome.note,
      });
      console.error(`[WATCHDOG] ${outcome.note} -> Đang tự động khởi động lại (lần ${attempt + 1}/${opts.maxRetries + 1})...`);
      continue;
    }
    break;
  }

  const summary = {
    label: opts.label,
    finalStatus: finalOutcome.status,
    exitCode: finalOutcome.exitCode,
    attemptsUsed: finalOutcome.attempt,
    restartedFromStall,
    note: finalOutcome.note || null,
  };

  updateBranchWatchdogState(opts.branch, {
    watchdogSummary: summary,
  });

  console.log(`[WATCHDOG_SUMMARY] ${JSON.stringify(summary)}`);
  process.exit(finalOutcome.exitCode ?? 1);
}

if (process.argv[1] && pathToFileURL(filePath.resolve(process.argv[1])).href === import.meta.url) {
  await runWatchdogCommandLine();
}

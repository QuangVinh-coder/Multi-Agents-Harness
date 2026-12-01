/**
 * Core đo quota từ CLI để runtime quyết định tài khoản nào còn dùng được.
 * Khi CLI bị ngắt, Harness thử dừng tiến trình đã nhận diện và báo lại nếu chưa xác minh được việc dọn dẹp.
 */
import fileSystem from 'node:fs';
import filePath from 'node:path';
import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { createFileSystemError, sha256, windows } from './safe_file_system_operation.mjs';
import { isolatedCliEnv, nativeExecutable } from './model_policy.mjs';
import { inspectProcessIdentity, inspectWindowsProcessTree } from './profile_broker.mjs';

const cache = new Map();
const MAX_PROBE_OUTPUT_BYTES = 524_288;
const DEFAULT_PROBE_TIMEOUT_MS = 8_000;
const PROCESS_CLEANUP_TIMEOUT_MS = 2_500;
const MIN_CACHE_TTL_MS = 60_000;
const MIN_RETRY_DELAY_MS = 5_000;
const RETRY_JITTER_MS = 5_001;
/** Đổi thời điểm mili giây thành UTC; trả null nếu giá trị không tạo được ngày hợp lệ. */
const iso = (ms) => Number.isFinite(ms) && Number.isFinite(new Date(ms).getTime()) ? new Date(ms).toISOString() : null;
/** Chỉ nhận số phần trăm quota trong khoảng từ 0 đến 100. */
const isValidPercentageValue = (value) => Number.isFinite(value) && value >= 0 && value <= 100;

/** Đổi tên gói Codex được hỗ trợ sang BUSINESS, PERSONAL hoặc null nếu không nhận diện được. */
export function mapCodexPlanToWorkspaceType(planType) {
  const plan = String(planType ?? '').trim().toLowerCase();
  if (/^(team|business|enterprise|edu)$/.test(plan)) return 'BUSINESS';
  if (/^(plus|pro|personal|free)$/.test(plan)) return 'PERSONAL';
  return null;
}

/**
 * Dừng cây tiến trình CLI sau khi xác minh PID và thời điểm khởi chạy còn khớp.
 * @param child Tiến trình CLI do phép đo quota mở.
 * @param members PID cùng thời điểm khởi chạy của các tiến trình đã ghi nhận.
 * @param inspectProcess Hàm kiểm tra PID và thời điểm khởi chạy hiện tại.
 * @returns true khi đã gửi tín hiệu dừng cho nhóm ngoài Windows. Trên Windows, còn phải xác minh từng tiến trình đã ghi nhận không còn chạy.
 */
function stopTree(child, members, inspectProcess) {
  if (!members?.length) return Promise.resolve(false);
  const root = inspectProcess(child.pid);
  // PID có thể được cấp lại trong lúc dọn. Đối chiếu thời điểm khởi chạy trước khi gửi tín hiệu.
  if (root?.status !== 'ALIVE' || root.startTimeMs !== members[0].startTimeMs) return Promise.resolve(false);
  if (!windows) {
    try {
      process.kill(-child.pid, 'SIGKILL');
      return Promise.resolve(true);
    } catch {
      try {
        child.kill('SIGKILL');
      } catch {
        // Tiến trình gốc có thể đã thoát trong lúc dọn. Vẫn trả kết quả chưa xác minh được cả nhóm.
      }
      return Promise.resolve(false);
    }
  }
  return new Promise((resolve) => {
    /** Thử dừng tiến trình gốc khi taskkill lỗi hoặc hết thời gian chờ. */
    const fallback = () => {
      try {
        child.kill();
      } catch {
        // Tiến trình gốc có thể đã thoát. Bên gọi vẫn cần xử lý khả năng còn tiến trình con.
      }
      resolve(false);
    };
    let killer;
    try {
      killer = spawn(filePath.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'),
        ['/PID', String(child.pid), '/T', '/F'], { shell: false, windowsHide: true, stdio: 'ignore' });
    } catch {
      fallback();
      return;
    }
    const timeout = setTimeout(() => {
      try {
        killer.kill();
      } catch {
        // Công cụ dọn có thể đã thoát sát hạn. Tiếp tục thử dừng tiến trình gốc.
      }
      fallback();
    }, PROCESS_CLEANUP_TIMEOUT_MS);
    timeout.unref();
    killer.once('error', () => { clearTimeout(timeout); fallback(); });
    killer.once('exit', (code) => {
      clearTimeout(timeout);
      if (code === 0) resolve(members.every(({ pid, startTimeMs }) => {
        const identity = inspectProcess(pid);
        return identity?.status === 'DEAD' ||
          identity?.status === 'ALIVE' && identity.startTimeMs !== startTimeMs;
      }));
      else fallback();
    });
  });
}

/**
 * Chạy CLI trong giới hạn thời gian và tổng dung lượng đầu ra.
 * @param options.executable CLI được gọi trực tiếp bằng danh sách đối số.
 * @param options.maxBytes Tổng byte tối đa từ stdout và stderr.
 * @param [options.protocol] Giao thức stdin/stdout; nếu thiếu, trả hai buffer đầu ra.
 * @param [options.onSpawn] Nhận PID và thời điểm khởi chạy đã xác minh của CLI.
 * @param [options.onUncertainCleanup] Nhận các tiến trình chưa xác minh được đã dừng.
 * @returns Promise chứa value là dữ liệu đã phân tích nếu có protocol, hoặc value và stderr là hai bộ đệm. Khi thất bại, trả reason.
 */
export async function runBoundedCli({ executable, args, cwd, env, timeoutMs, maxBytes,
  protocol, onSpawn, onCleanupStart, onUncertainCleanup,
  inspectProcess = inspectProcessIdentity, inspectTree = inspectWindowsProcessTree }) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(executable, args, { cwd, env, detached: !windows, shell: false, windowsHide: true,
        stdio: [protocol ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
    } catch {
      resolve({ reason: 'SPAWN_FAILED' });
      return;
    }
    let bytes = 0;
    let exited = false;
    let settled = false;
    let startTimeMs;
    const chunks = [];
    const stderrChunks = [];
    /**
     * Chốt kết quả một lần, gỡ listener và thử dừng cây CLI khi cần dọn tiến trình.
     * @param result Kết quả quota hoặc mã lý do để trả caller.
     * @param [cleanup=false] Có kiểm tra và dừng tiến trình sau lỗi cần dọn hay không.
     */
    const finish = async (result, cleanup = false) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.stdout.off('data', onOut);
      child.stderr.off('data', onErr);
      if (cleanup && child.pid) {
        let members = null;
        let stopped = false;
        try {
          if (!exited && Number.isSafeInteger(startTimeMs)) {
            const tree = windows ? inspectTree(child.pid) : [{ pid: child.pid, startTimeMs }];
            if (tree?.[0]?.pid === child.pid && tree[0].startTimeMs === startTimeMs) members = tree;
          }
          onCleanupStart?.(members ?? []);
          stopped = await stopTree(child, members, inspectProcess);
        } catch {
          // Nếu kiểm cây hoặc dừng tiến trình lỗi, đi qua nhánh báo chưa xác minh được bên dưới.
          stopped = false;
        }
        if (!stopped) {
          try {
            onUncertainCleanup?.(members ?? []);
          } catch {
            // Lỗi báo dọn dẹp không được giữ phụ thuộc vào tiến trình này hoặc chặn trả kết quả.
          }
          child.unref?.();
        }
      }
      child.stdout.destroy();
      child.stderr.destroy();
      child.stdin?.destroy();
      child.removeListener('spawn', onStart);
      child.removeListener('exit', onExit);
      child.removeListener('close', onClose);
      resolve(result);
    };
    /** Đếm byte đầu ra, từ chối vượt giới hạn rồi lưu hoặc chuyển tiếp chunk stdout. */
    const onData = (chunk, stdout) => {
      bytes += chunk.length;
      if (bytes > maxBytes) {
        void finish({ reason: 'OUTPUT_LIMIT' }, true);
        return;
      }
      if (!stdout) {
        if (!protocol) stderrChunks.push(chunk);
        return;
      }
      if (!protocol) {
        chunks.push(chunk);
        return;
      }
      try {
        protocol.receive(chunk, child.stdin);
      } catch {
        void finish({ reason: 'INVALID_RESPONSE' }, true);
      }
    };
    /** Chuyển chunk stdout vào bộ xử lý chung để đếm và phân tích dữ liệu. */
    const onOut = (chunk) => onData(chunk, true);
    /** Chuyển chunk stderr vào bộ xử lý chung để đếm và lưu lỗi khi không dùng protocol. */
    const onErr = (chunk) => onData(chunk, false);
    /** Ghi PID và thời điểm khởi chạy, rồi báo tiến trình mới trước khi bắt đầu giao thức. */
    const onStart = () => {
      try {
        const identity = Number.isSafeInteger(child.pid) ? inspectProcess(child.pid) : null;
        if (identity?.status === 'ALIVE') startTimeMs = identity.startTimeMs;
        onSpawn?.(child.pid, startTimeMs);
        protocol?.start(child.stdin);
      } catch {
        void finish({ reason: 'SPAWN_FAILED' }, true);
      }
    };
    /** Ghi nhận sự kiện exit để bước dọn biết CLI đã kết thúc hay chưa. */
    const onExit = () => { exited = true; };
    /** Chọn kết quả theo mã thoát, rồi phân tích protocol hoặc trả hai luồng đầu ra. */
    const onClose = (code) => {
      if (code !== 0) {
        void finish({ reason: 'EXIT_NONZERO' });
        return;
      }
      if (protocol) {
        try {
          const value = protocol.result();
          void finish(value ? { value } : { reason: 'INVALID_RESPONSE' });
        } catch {
          void finish({ reason: 'INVALID_RESPONSE' });
        }
      } else void finish({ value: Buffer.concat(chunks), stderr: Buffer.concat(stderrChunks) });
    };
    const timer = setTimeout(() => void finish({ reason: 'TIMEOUT' }, true), timeoutMs);
    timer.unref();
    child.once('spawn', onStart);
    child.once('exit', onExit);
    child.once('close', onClose);
    child.once('error', () => void finish({ reason: 'SPAWN_FAILED' }, Boolean(child.pid)));
    child.stdin?.on('error', () => {});
    child.stdout.on('data', onOut);
    child.stderr.on('data', onErr);
  });
}

/** Tạo kết quả UNKNOWN khi quota không đo được, đồng thời giữ lại snapshot cũ nếu có. */
export function unknownUsage(
  provider,
  nowMs,
  reason,
  staleSnapshot = null,
  workspaceType = 'UNKNOWN',
  workspaceVerification = null,
) {
  return {
    provider,
    probeStatus: 'UNKNOWN',
    observedAtUtc: iso(nowMs),
    validUntilUtc: null,
    workspaceType,
    workspaceVerification,
    windows: { '5h': null, '7d': null },
    reason,
    staleSnapshot,
  };
}

/**
 * Kiểm tra trạng thái xác minh workspace của snapshot có tương thích với hồ sơ tài khoản hay không.
 * Tuyệt đối không coi trạng thái UNKNOWN hay UNREPORTED_BY_PROBE là xác thực hợp lệ cho workspace BUSINESS.
 * @param {object|null} snapshot Snapshot hạn mức vừa đo hoặc đã lưu.
 * @param {object|null} profile Hồ sơ tài khoản trong SQLite, hoặc null khi kiểm nội bộ snapshot.
 * @returns {boolean} True khi snapshot phù hợp nhà cung cấp và loại workspace của hồ sơ.
 */
export function isWorkspaceCompatibleForQuota(snapshot, profile) {
  if (!profile) return true;
  if (!snapshot || profile.provider !== snapshot.provider) return false;
  if (snapshot.workspaceVerification === 'MISMATCH' || snapshot.workspaceVerification === 'UNVERIFIED') {
    return false;
  }
  if (snapshot.workspaceType === profile.workspace_type) return true;
  if (snapshot.workspaceVerification === 'UNREPORTED_BY_PROBE' && snapshot.workspaceType === 'UNKNOWN') {
    return profile.workspace_type !== 'BUSINESS';
  }
  return false;
}

/**
 * Phân biệt giữa đầu dò không trả metadata workspace, thiếu xác minh và lệch workspace thực sự.
 * @param {object|null} snapshot Snapshot LIVE hoặc staleSnapshot cần đối chiếu.
 * @param {string|undefined} expectedWorkspaceType Loại workspace hồ sơ đăng ký, nếu caller yêu cầu đối chiếu.
 * @returns {'OK'|'WORKSPACE_MISMATCH'|'WORKSPACE_UNVERIFIED'} Kết quả đối chiếu workspace.
 */
function verifySnapshotWorkspaceMatch(snapshot, expectedWorkspaceType) {
  if (!snapshot || expectedWorkspaceType === undefined) return 'OK';
  if (snapshot.workspaceVerification === 'UNREPORTED_BY_PROBE') return 'OK';
  if (snapshot.workspaceType === expectedWorkspaceType) return 'OK';
  if (snapshot.workspaceType === 'UNKNOWN') return 'WORKSPACE_UNVERIFIED';
  return 'WORKSPACE_MISMATCH';
}

/** Lấy phần trăm quota thấp hơn giữa 5 giờ và 7 ngày, hoặc `null` nếu số đo hết hạn hay lệch tài khoản. */
export function quotaFloor(snapshot, nowMs, profile) {
  if (snapshot?.probeStatus !== 'LIVE' || !Number.isFinite(Date.parse(snapshot.validUntilUtc)) ||
    Date.parse(snapshot.validUntilUtc) <= nowMs ||
    !isWorkspaceCompatibleForQuota(snapshot, profile)) return null;
  const windows = ['5h', '7d'].map((key) => snapshot.windows?.[key]);
  if (windows.some((item) => !isValidPercentageValue(item?.remainingPct) || !Number.isFinite(Date.parse(item.resetAtUtc)) ||
    Date.parse(item.resetAtUtc) <= nowMs)) return null;
  return Math.min(...windows.map((item) => item.remainingPct));
}

/** Đọc snapshot gần nhất cho đúng dự án, provider và thư mục xác thực vật lý của profile. */
export function latestPhysicalUsage(db, profile) {
  const row = db.prepare('SELECT u.payload_json FROM usage_probe_snapshots u JOIN account_profiles p ON p.profile_id=u.profile_id WHERE p.project_id=? AND p.provider=? AND p.physical_dir_key=? ORDER BY u.snapshot_id DESC LIMIT 1')
    .get(profile.project_id, profile.provider, profile.physical_dir_key);
  return JSON.parse(row?.payload_json ?? 'null');
}

/**
 * Tìm hai cửa sổ quota Antigravity trong JSON lồng nhau và đổi số còn lại sang phần trăm.
 * @param payload Nội dung JSON CLI trả về.
 * @returns Workspace type UNKNOWN cùng dữ liệu 5h/7d, hoặc null nếu thiếu cửa sổ.
 * @throws INVALID_RESPONSE nếu quota trùng, sai đơn vị hoặc có thời điểm reset không hợp lệ.
 */
function agyWindows(payload) {
  const found = new Map();
  const ids = new Map([['gemini-5h', '5h'], ['gemini-weekly', '7d']]);
  /** Ghi một cửa sổ quota đã biết sau khi kiểm tra phần còn lại và thời điểm reset. */
  function record(id, value) {
    if (!ids.has(id)) return;
    const { remaining_fraction: remaining, reset_time: reset } = value ?? {};
    const resetAtUtc = typeof reset === 'string' && /(?:Z|[+-]\d\d:\d\d)$/.test(reset) ? iso(Date.parse(reset)) : null;
    if (found.has(id) || !Number.isFinite(remaining) || remaining < 0 || remaining > 1 || !resetAtUtc) {
      throw createFileSystemError('INVALID_RESPONSE');
    }
    found.set(id, { remainingPct: remaining * 100, resetAtUtc });
  }
  /**
   * Duyệt payload lồng nhau, giữ mã quota từ tên trường và giới hạn độ sâu 64 cấp.
   * @param value Mảng hoặc object đang xét.
   * @param depth Độ sâu hiện tại trong payload.
   * @param fromKey Mã quota lấy từ khóa cha, nếu có.
   * @throws INVALID_RESPONSE nếu payload vượt độ sâu hoặc mã trường mâu thuẫn.
   */
  function walk(value, depth = 0, fromKey) {
    if (!value || typeof value !== 'object') return;
    if (depth > 64) throw createFileSystemError('INVALID_RESPONSE');
    if (Array.isArray(value)) {
      // Xét từng phần tử sâu thêm một cấp; phản hồi lồng quá 64 cấp bị từ chối ở guard phía trên.
      for (const item of value) walk(item, depth + 1);
    } else {
      const id = value.id ?? value.bucket_id ?? value.quota_id ?? value.bucket;
      if (fromKey && id && ids.has(id) && id !== fromKey) throw createFileSystemError('INVALID_RESPONSE');
      record(fromKey ?? id, value);
      // Duyệt từng trường JSON; giữ tên trường làm mã quota khi nó khớp một mã đã biết.
      for (const [key, item] of Object.entries(value)) walk(item, depth + 1, ids.has(key) ? key : undefined);
    }
  }
  walk(payload);
  if (found.size !== 2) return null;
  return {
    workspaceType: 'UNKNOWN',
    workspaceVerification: 'UNREPORTED_BY_PROBE',
    windows: Object.fromEntries([...found].map(([id, quota]) => [ids.get(id), quota])),
  };
}

/**
 * Tạo bộ trao đổi JSON-RPC để Codex trả thông tin tài khoản và quota.
 * @param onQuota429 Hàm được báo nhãn codex:usage:<id> khi CLI trả lỗi 429.
 * @returns Các hàm bắt đầu, nhận chunk dữ liệu và đọc kết quả đã phân tích.
 */
function codexProtocol(onQuota429) {
  const decoder = new StringDecoder('utf8');
  const replies = new Map();
  let pending = '';
  let value;
  let quotaSignaled = false;
  /** Gửi một yêu cầu JSON-RPC trên stdin của CLI. */
  const send = (stream, method, id, params = {}) => stream.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  /**
   * Đọc một dòng phản hồi. Sau khi khởi tạo, câu trả lời 2 và 3 có thể đến theo thứ tự bất kỳ.
   * @param line Một dòng JSON-RPC hoàn chỉnh từ stdout.
   * @param stream stdin của CLI để gửi yêu cầu tiếp theo hoặc đóng trao đổi.
   * @throws SyntaxError nếu dòng không phải JSON. INVALID_RESPONSE nếu phản hồi đến trước khởi tạo, trùng hoặc sai cấu trúc.
   */
  const accept = (line, stream) => {
    if (!line.trim()) return;
    const message = JSON.parse(line);
    if (![1, 2, 3].includes(message.id)) return;
    if (quotaSignaled) return;
    if (replies.has(1) && !replies.has(message.id) && !message.method &&
      (message.error?.code === 429 || message.error?.data?.status === 429)) {
      quotaSignaled = true;
      onQuota429?.('codex:usage:' + message.id);
      stream.end();
      return;
    }
    if (message.method || replies.has(message.id) || message.error || !message.result || (message.id !== 1 && !replies.has(1))) {
      throw createFileSystemError('INVALID_RESPONSE');
    }
    replies.set(message.id, message.result);
    if (message.id === 1) {
      send(stream, 'initialized');
      send(stream, 'account/read', 2);
      send(stream, 'account/rateLimits/read', 3);
    } else if (replies.has(2) && replies.has(3)) {
      const account = replies.get(2).account;
      const limits = replies.get(3).rateLimits;
      const workspaceType = mapCodexPlanToWorkspaceType(account?.planType ?? limits?.planType) ?? 'UNKNOWN';
      const windows = Object.create(null);
      // Ánh xạ `primary` và `secondary` vào quota 5h/7d.
      // Thiếu cửa sổ, trùng khóa hoặc sai số đo thì từ chối phản hồi.
      for (const item of [limits?.primary, limits?.secondary]) {
        let key = null;
        if (item?.windowDurationMins === 300) key = '5h';
        else if (item?.windowDurationMins === 10_080) key = '7d';
        const resetAtUtc = Number.isSafeInteger(item?.resetsAt) ? iso(item.resetsAt * 1000) : null;
        if (!key || windows[key] || !isValidPercentageValue(item.usedPercent) || !resetAtUtc) throw createFileSystemError('INVALID_RESPONSE');
        windows[key] = { remainingPct: 100 - item.usedPercent, resetAtUtc };
      }
      value = {
        workspaceType,
        workspaceVerification: workspaceType === 'UNKNOWN' ? 'UNVERIFIED' : 'VERIFIED',
        windows: { ...windows },
      };
      stream.end();
    }
  };
  return {
    /** Gửi yêu cầu initialize để mở phiên JSON-RPC với Codex CLI. */
    start: (stream) => send(stream, 'initialize', 1, { clientInfo: { name: 'agent-harness-m32', version: '2.4.0' } }),
    /** Ghép chunk UTF-8 thành dòng hoàn chỉnh rồi chuyển từng dòng cho bộ phân tích. */
    receive(chunk, stream) {
      pending += decoder.write(chunk);
      const lines = pending.split(/\r?\n/);
      pending = lines.pop();
      // Gửi từng dòng hoàn chỉnh cho `accept`; giữ dòng cuối chưa có newline để ghép với chunk sau.
      for (const line of lines) accept(line, stream);
    },
    /** Trả quota đã nhận; từ chối nếu stdout còn một dòng JSON chưa hoàn chỉnh. */
    result() {
      if ((pending + decoder.end()).trim()) throw createFileSystemError('INVALID_RESPONSE');
      return value;
    },
  };
}

/**
 * Đo quota của một profile, dùng cache theo thư mục xác thực và giữ snapshot tốt gần nhất.
 * @param provider Tên provider CLI cần hỏi.
 * @param options Thư mục xác thực, policy, lệnh, thời hạn và callback theo dõi tiến trình.
 * @returns Snapshot LIVE hoặc UNKNOWN; request đồng thời cùng profile dùng chung một phép đo.
 * @throws ERR_INVALID_PROBE_OPTIONS nếu thư mục, lệnh hoặc thời hạn không hợp lệ.
 */
async function probe(provider, { authDir, policy, executable, executableArgs = [], timeoutMs = DEFAULT_PROBE_TIMEOUT_MS,
  now = Date.now, workspaceType, onSpawn, onCleanupStart, onUncertainCleanup, onQuota429, inspectProcess, inspectTree, antigravityUsageTransport } = {}) {
  const ttlMs = Math.max(MIN_CACHE_TTL_MS, policy?.routingPolicy?.usageProbeMinCacheSeconds * 1000);
  const exe = nativeExecutable(executable);
  /** Dùng chung mã lỗi cho mọi tùy chọn không đạt điều kiện đo quota. */
  const reject = () => { throw createFileSystemError('ERR_INVALID_PROBE_OPTIONS'); };
  if (typeof authDir !== 'string' || !filePath.isAbsolute(authDir) || !Number.isFinite(ttlMs) ||
    (executable != null && !exe) || !Array.isArray(executableArgs) || !executableArgs.every((arg) => typeof arg === 'string') ||
    !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || typeof now !== 'function' || !iso(now())) reject();
  let canonical;
  try {
    canonical = fileSystem.realpathSync.native(authDir);
    if (!fileSystem.statSync(canonical).isDirectory()) reject();
  } catch {
    reject();
  }
  const startedAt = now();
  // Gắn cache với danh tính Linux để số đo cũ không lọt sang một tài khoản vừa được gán lại.
  const transportCacheScope = provider === 'antigravity' ? antigravityUsageTransport?.cacheScope ?? 'native' : 'native';
  const key = sha256(provider + '|' + canonical.toLowerCase() + '|' + transportCacheScope);
  let entry = cache.get(key);
  if (!entry) {
    entry = { last: null, result: null, inflight: null, retryAt: 0 };
    cache.set(key, entry);
  }
  /** Gọi CLI, phân tích hai cửa sổ quota rồi cập nhật cache hoặc lịch thử lại. */
  async function collectUsage() {
    const command = provider === 'codex' ? ['app-server']
      : ['--app-data-dir', canonical, '--print', '/usage', '--output-format', 'json'];
    const commandOptions = {
      executable: exe, args: [...executableArgs, ...command], cwd: canonical,
      env: isolatedCliEnv(provider === 'codex' ? 'CODEX_HOME' : null, canonical), timeoutMs, maxBytes: MAX_PROBE_OUTPUT_BYTES,
      protocol: provider === 'codex' ? codexProtocol(onQuota429) : null,
      onSpawn, onCleanupStart, onUncertainCleanup, inspectProcess, inspectTree,
    };
    // Hồ sơ WSL dùng trình chạy riêng để đọc đúng kho Google đã đăng ký.
    const execution = provider === 'antigravity' && antigravityUsageTransport
      ? await antigravityUsageTransport.collect(commandOptions)
      : exe ? await runBoundedCli(commandOptions) : { reason: 'SPAWN_FAILED' };
    const completedAt = now();
    let value = null;
    try {
      if (!execution.reason && provider === 'codex') value = execution.value;
      else if (!execution.reason) {
        const payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(execution.value));
        if (payload?.error?.status === 429 || payload?.error?.code === 429) onQuota429?.('antigravity:usage');
        value = agyWindows(payload);
      }
    } catch {
      // Phản hồi đọc lỗi dùng nhánh UNKNOWN bên dưới. Số đo thành công gần nhất vẫn được giữ.
      value = null;
    }
    if (value && ['5h', '7d'].every((window) => Date.parse(value.windows[window]?.resetAtUtc) > completedAt)) {
      entry.result = { provider, probeStatus: 'LIVE', observedAtUtc: iso(completedAt),
        validUntilUtc: iso(completedAt + ttlMs), ...value, reason: null, staleSnapshot: null };
      entry.last = entry.result;
      entry.retryAt = completedAt + ttlMs;
    } else {
      entry.result = unknownUsage(provider, completedAt, execution.reason ?? 'INVALID_RESPONSE', entry.last);
      entry.retryAt = completedAt + MIN_RETRY_DELAY_MS + Math.floor(Math.random() * RETRY_JITTER_MS);
    }
    return entry.result;
  }

  let result = entry.result && startedAt < entry.retryAt ? entry.result : null;
  if (result === null) {
    // Hai yêu cầu cùng tài khoản dùng chung phép đo đang chạy để không mở CLI hai lần.
    entry.inflight ??= collectUsage().finally(() => { entry.inflight = null; });
    result = await entry.inflight;
  }
  if (result.probeStatus === 'LIVE' && quotaFloor(result, now()) === null) {
    return unknownUsage(provider, now(), 'INVALID_RESPONSE', structuredClone(result), result.workspaceType, result.workspaceVerification ?? null);
  }
  const snapshotToVerify = result.probeStatus === 'LIVE' ? result : result.staleSnapshot;
  const workspaceVerificationOutcome = verifySnapshotWorkspaceMatch(snapshotToVerify, workspaceType);
  if (workspaceVerificationOutcome === 'WORKSPACE_MISMATCH') {
    return unknownUsage(provider, now(), 'WORKSPACE_MISMATCH', null, 'UNKNOWN', 'MISMATCH');
  }
  if (workspaceVerificationOutcome === 'WORKSPACE_UNVERIFIED') {
    return unknownUsage(provider, now(), 'WORKSPACE_UNVERIFIED', null, 'UNKNOWN', 'UNVERIFIED');
  }
  return structuredClone(result);
}

/** Đo quota live của Antigravity bằng cấu hình profile được truyền vào. */
export const probeAgyUsageLive = (options) => probe('antigravity', options);
/** Đo quota live của Codex bằng giao thức JSON-RPC của app-server. */
export const probeCodexUsageLive = (options) => probe('codex', options);

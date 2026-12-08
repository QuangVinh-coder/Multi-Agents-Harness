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
const DEFAULT_WINDOWS_SUBSYSTEM_PROBE_TIMEOUT_MILLISECONDS = 20_000;
const DEFAULT_ENTITLEMENT_TTL_MILLISECONDS = 15 * 60 * 1000;
const PROCESS_CLEANUP_TIMEOUT_MS = 2_500;
const MIN_CACHE_TTL_MS = 60_000;
const MIN_RETRY_DELAY_MS = 5_000;
const RETRY_JITTER_MS = 5_001;
/** Đổi thời điểm mili giây thành UTC; trả null nếu giá trị không tạo được ngày hợp lệ. */
const iso = (ms) => Number.isFinite(ms) && Number.isFinite(new Date(ms).getTime()) ? new Date(ms).toISOString() : null;
/** Chỉ nhận số phần trăm quota trong khoảng từ 0 đến 100. */
const isValidPercentageValue = (value) => Number.isFinite(value) && value >= 0 && value <= 100;

const CODEX_PERSONAL_PLAN_TYPES = new Set([
  'free', 'go', 'plus', 'pro', 'prolite', 'promax', 'personal',
]);
const CODEX_BUSINESS_PLAN_TYPES = new Set([
  'team', 'self_serve_business_prolite', 'self_serve_business_usage_based', 'business',
  'ent26', 'enterprise_cbp_automation', 'enterprise_cbp_usage_based', 'enterprise',
  'edu', 'edu_plus', 'edu_pro', 'sci', 'sci_plus',
]);

/** Đổi đủ 20 gói PlanType Codex 0.170 sang BUSINESS, PERSONAL hoặc null nếu chưa rõ. */
export function mapCodexPlanToWorkspaceType(planType) {
  const normalizedPlan = String(planType ?? '').trim().toLowerCase();
  if (CODEX_BUSINESS_PLAN_TYPES.has(normalizedPlan)) return 'BUSINESS';
  if (CODEX_PERSONAL_PLAN_TYPES.has(normalizedPlan)) return 'PERSONAL';
  return null;
}

/** Phân loại lỗi đo quota theo ACC-08 và POL-04 từ mã thoát cùng nội dung stderr. */
export function classifyUsageProbeFailure(rawReason, stderrText = '') {
  const normalizedStderr = String(stderrText ?? '').toLowerCase();
  if (rawReason === 'TIMEOUT') return { reason: 'TIMEOUT', errorCategory: 'TIMEOUT' };
  if (rawReason === 'OUTPUT_LIMIT') return { reason: 'OUTPUT_LIMIT', errorCategory: 'OUTPUT_LIMIT' };
  if (rawReason === 'SPAWN_FAILED') return { reason: 'SPAWN_FAILED', errorCategory: 'SPAWN_FAILED' };
  if (rawReason === 'ERROR_ANTIGRAVITY_WINDOWS_SUBSYSTEM_SIGN_IN_REQUIRED') {
    return { reason: rawReason, errorCategory: 'AUTH_REQUIRED' };
  }
  if (/\b(?:account\s+suspended|suspended|banned|policy_violation|policy\s+violation|account\s+disabled)\b/u.test(normalizedStderr)) {
    return { reason: 'POLICY_SUSPENDED', errorCategory: 'POLICY_SUSPENDED' };
  }
  if (/\b(?:out\s+of\s+credits|insufficient\s+credits|credit\s+balance\s+exhausted)\b/u.test(normalizedStderr)) {
    return { reason: 'OUT_OF_CREDITS', errorCategory: 'OUT_OF_CREDITS' };
  }
  if (/\b(?:usage_limit_exceeded|usage\s+limit\s+exceeded)\b/u.test(normalizedStderr)) {
    return { reason: 'USAGE_LIMIT_EXCEEDED', errorCategory: 'USAGE_LIMIT_EXCEEDED' };
  }
  if (/\b(?:429|too\s+many\s+requests|rate[\s_-]?limit)\b/u.test(normalizedStderr)) {
    return { reason: 'RATE_LIMITED_429', errorCategory: 'RATE_LIMITED_429' };
  }
  if (/\b(?:auth_required|unauthorized|401|login\s+required|not\s+logged\s+in|token\s+expired|sign\s+in\s+required)\b/u.test(normalizedStderr)) {
    return { reason: 'AUTH_REQUIRED', errorCategory: 'AUTH_REQUIRED' };
  }
  if (/\b(?:enotfound|econnrefused|econnreset|etimedout|network\s+error|offline|dns\s+lookup\s+failed)\b/u.test(normalizedStderr)) {
    return { reason: 'OFFLINE', errorCategory: 'OFFLINE' };
  }
  if (rawReason === 'SCHEMA_UNSUPPORTED') return { reason: 'SCHEMA_UNSUPPORTED', errorCategory: 'SCHEMA_UNSUPPORTED' };
  if (rawReason === 'EXIT_NONZERO') return { reason: 'EXIT_NONZERO', errorCategory: 'EXIT_NONZERO' };
  return { reason: rawReason ?? 'INVALID_RESPONSE', errorCategory: rawReason ?? 'INVALID_RESPONSE' };
}

/** Xác nhận tiến trình đã thoát hẳn hoặc PID đã được hệ điều hành cấp lại cho tiến trình khác. */
function isProcessStopped(identity, expectedStartTimeMilliseconds) {
  return identity?.status === 'DEAD' ||
    (identity?.status === 'ALIVE' && identity.startTimeMs !== expectedStartTimeMilliseconds);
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
  const allMembersStopped = () => members.every(({ pid, startTimeMs }) =>
    isProcessStopped(inspectProcess(pid), startTimeMs));
  const root = inspectProcess(child.pid);
  // PID có thể được cấp lại hoặc tiến trình đã tự kết thúc trước khi dọn.
  // Nếu cả gốc lẫn mọi tiến trình con đã ghi nhận đều không còn chạy thì xác nhận đã dừng sạch.
  if (isProcessStopped(root, members[0].startTimeMs)) {
    return Promise.resolve(allMembersStopped());
  }
  if (root?.status !== 'ALIVE') return Promise.resolve(false);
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
      if (allMembersStopped()) resolve(true);
      else if (code === 0) resolve(false);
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
          if (Number.isSafeInteger(startTimeMs)) {
            const rootIdentity = inspectProcess(child.pid);
            const rootAlreadyStopped = isProcessStopped(rootIdentity, startTimeMs);
            if (!exited && !rootAlreadyStopped) {
              const tree = windows ? inspectTree(child.pid) : [{ pid: child.pid, startTimeMs }];
              members = tree?.[0]?.pid === child.pid && tree[0].startTimeMs === startTimeMs
                ? tree
                : [{ pid: child.pid, startTimeMs }];
            } else if (rootAlreadyStopped) {
              members = [{ pid: child.pid, startTimeMs }];
            }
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
        stderrChunks.push(chunk);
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
      const stderrBuffer = Buffer.concat(stderrChunks);
      if (code !== 0) {
        void finish({ reason: 'EXIT_NONZERO', exitCode: code, stderr: stderrBuffer });
        return;
      }
      if (protocol) {
        try {
          const value = protocol.result();
          void finish(value ? { value, stderr: stderrBuffer } : { reason: 'INVALID_RESPONSE', stderr: stderrBuffer });
        } catch (protocolError) {
          void finish({ reason: protocolError?.code === 'SCHEMA_UNSUPPORTED' ? 'SCHEMA_UNSUPPORTED' : 'INVALID_RESPONSE', stderr: stderrBuffer });
        }
      } else void finish({ value: Buffer.concat(chunks), stderr: stderrBuffer });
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
  errorCategory = null,
) {
  return {
    provider,
    probeStatus: 'UNKNOWN',
    quotaState: staleSnapshot?.probeStatus === 'LIVE' ? 'STALE' : 'UNKNOWN',
    observedAtUtc: iso(nowMs),
    validUntilUtc: null,
    workspaceType,
    workspaceVerification,
    windows: { '5h': null, '7d': null },
    buckets: [],
    ordinaryUsageAllowed: null,
    spendControlReached: false,
    reason,
    errorCategory: errorCategory ?? reason,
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

/**
 * Kiểm phần trăm và hạn dùng của bucket. Antigravity trả null cho mốc reset khi bucket còn nguyên quota.
 * @param {object} bucketItem Bucket đã chuẩn hóa.
 * @param {number} nowMs Mốc đối chiếu tính bằng mili giây từ epoch.
 * @param {string} provider Nhà cung cấp của snapshot.
 * @returns {boolean} Bucket có thể dùng tại mốc đối chiếu.
 */
function isCurrentUsageBucket(bucketItem, nowMs, provider) {
  return isValidPercentageValue(bucketItem?.remainingPct) &&
    ((provider === 'antigravity' && bucketItem.resetAtUtc === null && bucketItem.remainingPct === 100) ||
      Date.parse(bucketItem.resetAtUtc) > nowMs);
}

/** Lấy phần trăm quota thấp nhất trên toàn bộ cửa sổ động (1/2/N bucket) hoặc `null` nếu hết hạn hay lệch tài khoản. */
export function quotaFloor(snapshot, nowMs, profile) {
  if (snapshot?.probeStatus !== 'LIVE' || !Number.isFinite(Date.parse(snapshot.validUntilUtc)) ||
    Date.parse(snapshot.validUntilUtc) <= nowMs ||
    !isWorkspaceCompatibleForQuota(snapshot, profile)) return null;
  if (snapshot.ordinaryUsageAllowed === false || snapshot.spendControlReached === true) {
    return 0;
  }
  if (Array.isArray(snapshot.buckets) && snapshot.buckets.length > 0) {
    const validBucketValues = [];
    for (const bucketItem of snapshot.buckets) {
      if (!isCurrentUsageBucket(bucketItem, nowMs, snapshot.provider)) {
        return null;
      }
      validBucketValues.push(bucketItem.remainingPct);
    }
    return Math.min(...validBucketValues);
  }
  const windows = ['5h', '7d'].map((key) => snapshot.windows?.[key]);
  if (windows.some((item) => !isValidPercentageValue(item?.remainingPct) || !Number.isFinite(Date.parse(item.resetAtUtc)) ||
    Date.parse(item.resetAtUtc) <= nowMs)) return null;
  return Math.min(...windows.map((item) => item.remainingPct));
}

/** Đọc snapshot gần nhất theo provider và thư mục xác thực vật lý trong Global Account Pool. */
export function latestPhysicalUsage(db, profile) {
  const row = db.prepare('SELECT u.payload_json FROM usage_probe_snapshots u JOIN account_profiles p ON p.profile_id=u.profile_id WHERE p.provider=? AND p.physical_dir_key=? ORDER BY u.snapshot_id DESC LIMIT 1')
    .get(profile.provider, profile.physical_dir_key);
  return JSON.parse(row?.payload_json ?? 'null');
}

/** Chuẩn hóa nhãn model Antigravity để đối chiếu không phân biệt hoa thường giữa agy usage và agy models. */
export function normalizeAntigravityModelLabel(rawLabel) {
  if (typeof rawLabel !== 'string') return '';
  return rawLabel
    .trim()
    .replace(/^models?(?:\s+within\s+this\s+group)?\s*:\s*/iu, '')
    .replace(/\.+$/u, '')
    .replace(/\s*\((?:low|medium|high|xhigh|max|ultra)\)\s*$/iu, '')
    .replace(/\.+$/u, '')
    .replace(/\s+/gu, ' ')
    .trim()
    .toLowerCase();
}

/**
 * Trích xuất danh sách nhóm quyền model từ phản hồi JSON của lệnh `agy usage --output-format json`.
 * Độc lập hoàn toàn với tỷ lệ phần trăm hạn mức còn lại để tài khoản hết 0% quota vẫn giữ quyền model.
 */
export function extractAntigravityUsageEntitlementGroups(payload) {
  const groups = payload?.command?.data?.groups ?? payload?.data?.groups ?? payload?.groups;
  const verifiedGroupDescriptions = [];
  const normalizedLabels = new Set();

  if (Array.isArray(groups)) {
    for (const groupItem of groups) {
      if (typeof groupItem?.description === 'string' && groupItem.description.trim()) {
        const descriptionText = groupItem.description.trim();
        if (!verifiedGroupDescriptions.includes(descriptionText)) {
          verifiedGroupDescriptions.push(descriptionText);
        }
        const strippedDescription = descriptionText.replace(/^models?(?:\s+within\s+this\s+group)?\s*:\s*/iu, '');
        for (const labelSegment of strippedDescription.split(/[,;\r\n]+/u)) {
          const normalizedLabel = normalizeAntigravityModelLabel(labelSegment);
          if (normalizedLabel) normalizedLabels.add(normalizedLabel);
        }
      }
      if (Array.isArray(groupItem?.models)) {
        for (const modelEntry of groupItem.models) {
          const candidateLabel = typeof modelEntry === 'string'
            ? modelEntry
            : (modelEntry?.displayName ?? modelEntry?.label ?? modelEntry?.id ?? modelEntry?.model ?? '');
          const normalizedLabel = normalizeAntigravityModelLabel(candidateLabel);
          if (normalizedLabel) normalizedLabels.add(normalizedLabel);
        }
      }
    }
  }

  return {
    status: Array.isArray(groups) ? 'VERIFIED' : 'UNVERIFIED',
    source: 'AGY_USAGE_GROUPS',
    verifiedGroupDescriptions,
    normalizedModelLabels: [...normalizedLabels],
  };
}

/** Chuẩn hóa danh sách cửa sổ động (1/2/N bucket) của Antigravity và giữ tương thích trường windows 5h/7d. */
function agyWindows(payload) {
  const knownAliases = new Map([
    ['gemini-5h', '5h'],
    ['gemini-weekly', '7d'],
    ['claude-5h', 'claude-5h'],
    ['claude-weekly', 'claude-7d'],
  ]);
  const foundByKey = new Map();
  /** Ghi một bucket hạn mức hợp lệ sau khi kiểm tra tỷ lệ còn lại và mốc reset UTC. */
  function record(rawIdentifier, value) {
    if (!rawIdentifier || typeof rawIdentifier !== 'string') return;
    const mappedKey = knownAliases.get(rawIdentifier) ?? rawIdentifier;
    const { remaining_fraction: remaining, reset_time: reset } = value ?? {};
    const hasQuotaFields = remaining !== undefined || reset !== undefined;
    if (!knownAliases.has(rawIdentifier) && !hasQuotaFields) return;
    const resetMilliseconds = typeof reset === 'string' && /(?:Z|[+-]\d\d:\d\d)$/.test(reset) ? Date.parse(reset) : NaN;
    if (foundByKey.has(mappedKey) || !Number.isFinite(remaining) || remaining < 0 || remaining > 1 ||
      !Number.isFinite(resetMilliseconds) || (resetMilliseconds === 0 && remaining !== 1)) {
      throw createFileSystemError('INVALID_RESPONSE');
    }
    // agy dùng epoch zero cho cửa sổ chưa có lịch reset vì quota vẫn còn nguyên.
    const resetAtUtc = resetMilliseconds === 0 ? null : iso(resetMilliseconds);
    foundByKey.set(mappedKey, {
      limitId: rawIdentifier,
      windowKey: mappedKey,
      remainingPct: remaining * 100,
      resetAtUtc,
    });
  }
  /** Duyệt payload lồng nhau, giữ mã bucket từ tên trường và giới hạn độ sâu 64 cấp. */
  function walk(value, depth = 0, fromKey) {
    if (!value || typeof value !== 'object') return;
    if (depth > 64) throw createFileSystemError('INVALID_RESPONSE');
    if (Array.isArray(value)) {
      for (const item of value) walk(item, depth + 1);
    } else {
      const identifier = value.id ?? value.bucket_id ?? value.quota_id ?? value.bucket;
      if (fromKey && identifier && knownAliases.has(identifier) && identifier !== fromKey) {
        throw createFileSystemError('INVALID_RESPONSE');
      }
      record(fromKey ?? identifier, value);
      for (const [key, item] of Object.entries(value)) {
        walk(item, depth + 1, knownAliases.has(key) ? key : undefined);
      }
    }
  }
  walk(payload);
  if (foundByKey.size === 0) return null;
  const buckets = [...foundByKey.values()];
  const windows = {
    '5h': foundByKey.has('5h')
      ? { remainingPct: foundByKey.get('5h').remainingPct, resetAtUtc: foundByKey.get('5h').resetAtUtc }
      : null,
    '7d': foundByKey.has('7d')
      ? { remainingPct: foundByKey.get('7d').remainingPct, resetAtUtc: foundByKey.get('7d').resetAtUtc }
      : null,
  };
  const minimumRemaining = Math.min(...buckets.map((bucketItem) => bucketItem.remainingPct));
  const entitlementGroups = extractAntigravityUsageEntitlementGroups(payload);
  return {
    workspaceType: 'UNKNOWN',
    workspaceVerification: 'UNREPORTED_BY_PROBE',
    windows,
    buckets,
    ordinaryUsageAllowed: minimumRemaining > 0,
    spendControlReached: false,
    quotaState: minimumRemaining <= 0 ? 'EXHAUSTED' : 'OK',
    entitlementGroups,
  };
}

/** Chuyển một đối tượng RateLimitWindow của Codex thành bucket chuẩn hóa. */
function normalizeCodexWindowBucket(windowItem, limitIdentifier) {
  if (!windowItem || typeof windowItem !== 'object') return null;
  const durationMinutes = Number(windowItem.windowDurationMins);
  if (!Number.isSafeInteger(durationMinutes) || durationMinutes <= 0) {
    throw createFileSystemError('INVALID_RESPONSE');
  }
  let windowKey = `${durationMinutes}m`;
  if (durationMinutes === 300) windowKey = '5h';
  else if (durationMinutes === 10_080) windowKey = '7d';
  const resetAtUtc = Number.isSafeInteger(windowItem.resetsAt) ? iso(windowItem.resetsAt * 1000) : null;
  if (!isValidPercentageValue(windowItem.usedPercent) || !resetAtUtc) {
    throw createFileSystemError('INVALID_RESPONSE');
  }
  return {
    limitId: limitIdentifier,
    windowKey,
    windowDurationMinutes: durationMinutes,
    remainingPct: 100 - windowItem.usedPercent,
    resetAtUtc,
  };
}

/** Chuẩn hóa phản hồi account/read và account/rateLimits/read của Codex hỗ trợ 1/2/N bucket và rateLimitsByLimitId. */
export function parseCodexRateLimitsPayload(accountReply, rateLimitsReply) {
  const account = accountReply?.account ?? null;
  const primaryLimits = rateLimitsReply?.rateLimits ?? null;
  if (!primaryLimits || typeof primaryLimits !== 'object') {
    throw createFileSystemError('SCHEMA_UNSUPPORTED');
  }
  const planType = account?.planType ?? primaryLimits?.planType ?? null;
  const workspaceType = mapCodexPlanToWorkspaceType(planType) ?? 'UNKNOWN';
  const primaryLimitIdentifier = typeof primaryLimits.limitId === 'string' && primaryLimits.limitId.trim()
    ? primaryLimits.limitId.trim()
    : 'primary';

  const windows = { '5h': null, '7d': null };
  const primarySeenKeys = new Set();
  const allBuckets = [];
  for (const windowCandidate of [primaryLimits.primary, primaryLimits.secondary]) {
    if (!windowCandidate) continue;
    const normalizedBucket = normalizeCodexWindowBucket(windowCandidate, primaryLimitIdentifier);
    if (!normalizedBucket) continue;
    if (primarySeenKeys.has(normalizedBucket.windowKey)) {
      throw createFileSystemError('INVALID_RESPONSE');
    }
    primarySeenKeys.add(normalizedBucket.windowKey);
    allBuckets.push(normalizedBucket);
    if (normalizedBucket.windowKey === '5h' || normalizedBucket.windowKey === '7d') {
      windows[normalizedBucket.windowKey] = {
        remainingPct: normalizedBucket.remainingPct,
        resetAtUtc: normalizedBucket.resetAtUtc,
      };
    }
  }

  const normalizedByLimitIdentifier = {};
  const rawLimitMap = rateLimitsReply?.rateLimitsByLimitId;
  if (rawLimitMap && typeof rawLimitMap === 'object' && !Array.isArray(rawLimitMap)) {
    for (const [limitKey, limitEntry] of Object.entries(rawLimitMap)) {
      if (!limitEntry || typeof limitEntry !== 'object') continue;
      const entryBuckets = [];
      for (const windowCandidate of [limitEntry.primary, limitEntry.secondary]) {
        if (!windowCandidate) continue;
        const normalizedBucket = normalizeCodexWindowBucket(windowCandidate, limitEntry.limitId ?? limitKey);
        if (normalizedBucket) entryBuckets.push(normalizedBucket);
      }
      normalizedByLimitIdentifier[limitKey] = {
        limitId: limitEntry.limitId ?? limitKey,
        limitName: limitEntry.limitName ?? null,
        planType: limitEntry.planType ?? planType,
        spendControlReached: Boolean(limitEntry.spendControlReached),
        rateLimitReachedType: limitEntry.rateLimitReachedType ?? null,
        buckets: entryBuckets,
      };
      if (allBuckets.length === 0) {
        for (const extraBucket of entryBuckets) allBuckets.push(extraBucket);
      }
    }
  }

  if (allBuckets.length === 0) {
    throw createFileSystemError('INVALID_RESPONSE');
  }

  const ordinaryUsageAllowed = typeof rateLimitsReply?.ordinaryUsageAllowed === 'boolean'
    ? rateLimitsReply.ordinaryUsageAllowed
    : null;
  const spendControlReached = Boolean(primaryLimits.spendControlReached);
  const rateLimitReachedType = typeof primaryLimits.rateLimitReachedType === 'string'
    ? primaryLimits.rateLimitReachedType
    : null;
  const creditsSnapshot = primaryLimits.credits && typeof primaryLimits.credits === 'object'
    ? {
      hasCredits: Boolean(primaryLimits.credits.hasCredits),
      unlimited: Boolean(primaryLimits.credits.unlimited),
      balance: primaryLimits.credits.balance ?? null,
    }
    : null;
  const minimumRemaining = Math.min(...allBuckets.map((bucketItem) => bucketItem.remainingPct));
  let quotaState = 'OK';
  if (spendControlReached) quotaState = 'SPEND_CONTROL_REACHED';
  else if (creditsSnapshot && creditsSnapshot.hasCredits === false && ordinaryUsageAllowed === false) quotaState = 'CREDITS_EXHAUSTED';
  else if (ordinaryUsageAllowed === false || minimumRemaining <= 0 || Boolean(rateLimitReachedType)) quotaState = 'EXHAUSTED';

  const normalizedEmail = typeof account?.email === 'string' && account.email.trim()
    ? account.email.trim().toLowerCase()
    : null;

  return {
    workspaceType,
    workspaceVerification: workspaceType === 'UNKNOWN' ? 'UNVERIFIED' : 'VERIFIED',
    planType,
    accountId: typeof rateLimitsReply?.accountId === 'string' ? rateLimitsReply.accountId : null,
    workspaceName: typeof account?.workspaceName === 'string' ? account.workspaceName : null,
    emailHash: normalizedEmail ? sha256(normalizedEmail) : null,
    ordinaryUsageAllowed,
    spendControlReached,
    rateLimitReachedType,
    credits: creditsSnapshot,
    quotaState,
    windows,
    buckets: allBuckets,
    rateLimitsByLimitId: normalizedByLimitIdentifier,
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
  /** Đọc một dòng phản hồi. Sau khi khởi tạo, câu trả lời 2 và 3 có thể đến theo thứ tự bất kỳ. */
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
      value = parseCodexRateLimitsPayload(replies.get(2), replies.get(3));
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
async function probe(provider, { authDir, policy, executable, executableArgs = [], timeoutMs,
  now = Date.now, workspaceType, onSpawn, onCleanupStart, onUncertainCleanup, onQuota429, inspectProcess, inspectTree, antigravityUsageTransport } = {}) {
  const resolvedTimeoutMilliseconds = timeoutMs !== undefined
    ? timeoutMs
    : (provider === 'antigravity' && antigravityUsageTransport?.registration
      ? DEFAULT_WINDOWS_SUBSYSTEM_PROBE_TIMEOUT_MILLISECONDS
      : DEFAULT_PROBE_TIMEOUT_MS);
  const ttlMs = Math.max(MIN_CACHE_TTL_MS, policy?.routingPolicy?.usageProbeMinCacheSeconds * 1000);
  const exe = nativeExecutable(executable);
  /** Dùng chung mã lỗi cho mọi tùy chọn không đạt điều kiện đo quota. */
  const reject = () => { throw createFileSystemError('ERR_INVALID_PROBE_OPTIONS'); };
  if (typeof authDir !== 'string' || !filePath.isAbsolute(authDir) || !Number.isFinite(ttlMs) ||
    (executable != null && !exe) || !Array.isArray(executableArgs) || !executableArgs.every((arg) => typeof arg === 'string') ||
    !Number.isSafeInteger(resolvedTimeoutMilliseconds) || resolvedTimeoutMilliseconds < 1 || typeof now !== 'function' || !iso(now())) reject();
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
    const command = provider === 'codex' ? ['app-server'] : ['usage', '--output-format', 'json'];
    const environment = isolatedCliEnv(provider === 'codex' ? 'CODEX_HOME' : null, canonical);
    if (provider === 'antigravity' && !antigravityUsageTransport && process.platform === 'win32') {
      // agy.exe đọc kho đăng nhập của tài khoản Windows đang chạy Harness.
      // Chỉ chuyển các biến vị trí cần thiết vào môi trường CLI đã lọc.
      for (const key of ['USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'HOMEDRIVE', 'HOMEPATH']) {
        if (process.env[key] !== undefined) environment[key] = process.env[key];
      }
    }
    const commandOptions = {
      executable: exe, args: [...executableArgs, ...command], cwd: canonical,
      env: environment, timeoutMs: resolvedTimeoutMilliseconds, maxBytes: MAX_PROBE_OUTPUT_BYTES,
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
    const stderrText = execution.stderr ? Buffer.from(execution.stderr).toString('utf8') : '';
    const hasCurrentBuckets = Boolean(
      value &&
      Array.isArray(value.buckets) &&
      value.buckets.length > 0 &&
      value.buckets.every((bucketItem) => isCurrentUsageBucket(bucketItem, completedAt, provider)),
    );
    if (hasCurrentBuckets) {
      const observedUtc = iso(completedAt);
      const enrichedValue = value.entitlementGroups?.status === 'VERIFIED'
        ? {
          ...value,
          entitlementGroups: {
            ...value.entitlementGroups,
            entitlementObservedAtUtc: observedUtc,
            validUntilUtc: iso(completedAt + DEFAULT_ENTITLEMENT_TTL_MILLISECONDS),
          },
        }
        : value;
      entry.result = { provider, probeStatus: 'LIVE', observedAtUtc: observedUtc,
        validUntilUtc: iso(completedAt + ttlMs), ...enrichedValue, reason: null, errorCategory: null, staleSnapshot: null };
      entry.last = entry.result;
      entry.retryAt = completedAt + ttlMs;
    } else {
      const classifiedFailure = classifyUsageProbeFailure(execution.reason ?? 'INVALID_RESPONSE', stderrText);
      if (classifiedFailure.errorCategory === 'RATE_LIMITED_429') {
        onQuota429?.(provider + ':usage:stderr');
      }
      entry.result = unknownUsage(
        provider,
        completedAt,
        classifiedFailure.reason,
        entry.last,
        'UNKNOWN',
        null,
        classifiedFailure.errorCategory,
      );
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
/** Bí danh rõ nghĩa để đo quota và nhóm quyền model live của Antigravity. */
export const probeAntigravityUsageLive = probeAgyUsageLive;
/** Đo quota live của Codex bằng giao thức JSON-RPC của app-server. */
export const probeCodexUsageLive = (options) => probe('codex', options);

/**
 * Bộ giám sát hạn mức thích ứng (Adaptive Usage Watchdog — Q5 / ACC-08 / POL-09).
 * Thay thế polling 30 giây cố định bằng lịch dựa trên mốc resetAtUtc, gom yêu cầu đồng thời
 * (single-flight), giãn cách tăng dần kèm jitter khi lỗi và kiểm tra sớm có giới hạn.
 */
import { createFileSystemError } from './safe_file_system_operation.mjs';

const DEFAULT_BASE_FAILURE_BACKOFF_MILLISECONDS = 15_000;
const DEFAULT_MAXIMUM_FAILURE_BACKOFF_MILLISECONDS = 900_000;
const DEFAULT_EARLY_CHECK_LEAD_MILLISECONDS = 15_000;
const DEFAULT_MAXIMUM_EARLY_CHECKS_PER_CYCLE = 2;
const DEFAULT_HEALTHY_RECHECK_FLOOR_MILLISECONDS = 60_000;
const DEFAULT_HEALTHY_RECHECK_CEILING_MILLISECONDS = 600_000;
const DEFAULT_JITTER_RATIO = 0.15;
const MINIMUM_MANUAL_REFRESH_COOLDOWN_MILLISECONDS = 2_000;

/** Tìm thời điểm reset sớm nhất còn nằm trong tương lai của snapshot LIVE. */
export function findEarliestFutureResetTimestamp(snapshot, currentTimeMilliseconds) {
  if (!snapshot || typeof snapshot !== 'object') return null;
  const candidateResetTimes = [];
  if (Array.isArray(snapshot.buckets)) {
    for (const bucketItem of snapshot.buckets) {
      const parsedTimestamp = Date.parse(bucketItem?.resetAtUtc ?? '');
      if (Number.isFinite(parsedTimestamp) && parsedTimestamp > currentTimeMilliseconds) {
        candidateResetTimes.push(parsedTimestamp);
      }
    }
  }
  if (candidateResetTimes.length === 0 && snapshot.windows && typeof snapshot.windows === 'object') {
    for (const windowItem of Object.values(snapshot.windows)) {
      const parsedTimestamp = Date.parse(windowItem?.resetAtUtc ?? '');
      if (Number.isFinite(parsedTimestamp) && parsedTimestamp > currentTimeMilliseconds) {
        candidateResetTimes.push(parsedTimestamp);
      }
    }
  }
  if (candidateResetTimes.length === 0) return null;
  return Math.min(...candidateResetTimes);
}

/** Tính độ trễ thử lại theo lũy thừa hai kèm jitter tất định hoặc ngẫu nhiên có trần. */
export function computeAdaptiveBackoffDelay({
  consecutiveFailures,
  baseBackoffMilliseconds = DEFAULT_BASE_FAILURE_BACKOFF_MILLISECONDS,
  maximumBackoffMilliseconds = DEFAULT_MAXIMUM_FAILURE_BACKOFF_MILLISECONDS,
  jitterRatio = DEFAULT_JITTER_RATIO,
  randomSource = Math.random,
} = {}) {
  const safeFailureCount = Math.max(1, Number.isSafeInteger(consecutiveFailures) ? consecutiveFailures : 1);
  const exponentialDelay = Math.min(
    maximumBackoffMilliseconds,
    baseBackoffMilliseconds * (2 ** Math.min(10, safeFailureCount - 1)),
  );
  const rawRandom = Number(randomSource());
  const clampedRandom = Number.isFinite(rawRandom) ? Math.min(1, Math.max(0, rawRandom)) : 0.5;
  const jitterOffset = Math.round(exponentialDelay * jitterRatio * clampedRandom);
  return Math.min(maximumBackoffMilliseconds, exponentialDelay + jitterOffset);
}

/**
 * Quyết định trạng thái điều phối và thời điểm kiểm tra kế tiếp từ một snapshot hạn mức.
 * Không suy diễn UNKNOWN thành 0% hay 100%, luôn tuân thủ ordinaryUsageAllowed và không tự bật Credits.
 */
export function computeNextWatchdogSchedule({
  snapshot,
  currentTimeMilliseconds,
  consecutiveFailures = 0,
  earlyChecksUsed = 0,
  baseBackoffMilliseconds = DEFAULT_BASE_FAILURE_BACKOFF_MILLISECONDS,
  maximumBackoffMilliseconds = DEFAULT_MAXIMUM_FAILURE_BACKOFF_MILLISECONDS,
  earlyCheckLeadMilliseconds = DEFAULT_EARLY_CHECK_LEAD_MILLISECONDS,
  maximumEarlyChecksPerCycle = DEFAULT_MAXIMUM_EARLY_CHECKS_PER_CYCLE,
  healthyRecheckFloorMilliseconds = DEFAULT_HEALTHY_RECHECK_FLOOR_MILLISECONDS,
  healthyRecheckCeilingMilliseconds = DEFAULT_HEALTHY_RECHECK_CEILING_MILLISECONDS,
  jitterRatio = DEFAULT_JITTER_RATIO,
  randomSource = Math.random,
} = {}) {
  if (!Number.isFinite(currentTimeMilliseconds)) {
    throw createFileSystemError('ERROR_WATCHDOG_CLOCK_INVALID');
  }
  if (!snapshot || snapshot.probeStatus !== 'LIVE') {
    const errorCategory = snapshot?.errorCategory ?? snapshot?.reason ?? 'UNKNOWN';
    if (errorCategory === 'POLICY_SUSPENDED') {
      return {
        recommendedAction: 'POLICY_BLOCKED',
        nextCheckAtMilliseconds: null,
        delayMilliseconds: null,
        earlyCheckScheduled: false,
        autoEnableCreditsAllowed: false,
        reason: 'POLICY_SUSPENDED',
      };
    }
    if (errorCategory === 'AUTH_REQUIRED') {
      return {
        recommendedAction: 'AUTH_REQUIRED',
        nextCheckAtMilliseconds: null,
        delayMilliseconds: null,
        earlyCheckScheduled: false,
        autoEnableCreditsAllowed: false,
        reason: 'AUTH_REQUIRED',
      };
    }
    const backoffDelay = computeAdaptiveBackoffDelay({
      consecutiveFailures: Math.max(1, consecutiveFailures),
      baseBackoffMilliseconds,
      maximumBackoffMilliseconds,
      jitterRatio,
      randomSource,
    });
    return {
      recommendedAction: 'UNKNOWN_HOLD',
      nextCheckAtMilliseconds: currentTimeMilliseconds + backoffDelay,
      delayMilliseconds: backoffDelay,
      earlyCheckScheduled: false,
      autoEnableCreditsAllowed: false,
      reason: errorCategory,
    };
  }

  const earliestResetTimestamp = findEarliestFutureResetTimestamp(snapshot, currentTimeMilliseconds);
  const ordinaryUsageBlocked = snapshot.ordinaryUsageAllowed === false || snapshot.spendControlReached === true;
  const bucketPercentages = Array.isArray(snapshot.buckets) && snapshot.buckets.length > 0
    ? snapshot.buckets.map((bucketItem) => bucketItem.remainingPct).filter(Number.isFinite)
    : Object.values(snapshot.windows ?? {}).map((windowItem) => windowItem?.remainingPct).filter(Number.isFinite);
  const minimumRemainingPercentage = bucketPercentages.length > 0 ? Math.min(...bucketPercentages) : null;
  const isExhausted = ordinaryUsageBlocked ||
    snapshot.quotaState === 'EXHAUSTED' ||
    snapshot.quotaState === 'SPEND_CONTROL_REACHED' ||
    snapshot.quotaState === 'CREDITS_EXHAUSTED' ||
    (minimumRemainingPercentage !== null && minimumRemainingPercentage <= 0);

  if (isExhausted) {
    if (earliestResetTimestamp !== null) {
      const remainingUntilReset = Math.max(0, earliestResetTimestamp - currentTimeMilliseconds);
      const canScheduleEarlyCheck = earlyChecksUsed < maximumEarlyChecksPerCycle &&
        remainingUntilReset > earlyCheckLeadMilliseconds * 2;
      const targetCheckTimestamp = canScheduleEarlyCheck
        ? earliestResetTimestamp - earlyCheckLeadMilliseconds
        : earliestResetTimestamp + Math.round(
          Math.min(10_000, earlyCheckLeadMilliseconds) * Math.min(1, Math.max(0, Number(randomSource()) || 0.25)),
        );
      return {
        recommendedAction: 'WAIT_RESOURCE',
        nextCheckAtMilliseconds: targetCheckTimestamp,
        delayMilliseconds: Math.max(1_000, targetCheckTimestamp - currentTimeMilliseconds),
        earlyCheckScheduled: canScheduleEarlyCheck,
        autoEnableCreditsAllowed: false,
        reason: ordinaryUsageBlocked ? 'ORDINARY_USAGE_DISALLOWED' : 'QUOTA_EXHAUSTED',
      };
    }
    const fallbackDelay = computeAdaptiveBackoffDelay({
      consecutiveFailures: Math.max(1, consecutiveFailures),
      baseBackoffMilliseconds,
      maximumBackoffMilliseconds,
      jitterRatio,
      randomSource,
    });
    return {
      recommendedAction: 'WAIT_RESOURCE',
      nextCheckAtMilliseconds: currentTimeMilliseconds + fallbackDelay,
      delayMilliseconds: fallbackDelay,
      earlyCheckScheduled: false,
      autoEnableCreditsAllowed: false,
      reason: 'QUOTA_EXHAUSTED_NO_RESET_TIMESTAMP',
    };
  }

  const validUntilTimestamp = Date.parse(snapshot.validUntilUtc ?? '');
  const validityRemaining = Number.isFinite(validUntilTimestamp)
    ? Math.max(healthyRecheckFloorMilliseconds, validUntilTimestamp - currentTimeMilliseconds)
    : healthyRecheckFloorMilliseconds;
  const boundedHealthyDelay = Math.min(healthyRecheckCeilingMilliseconds, validityRemaining);
  return {
    recommendedAction: 'READY',
    nextCheckAtMilliseconds: currentTimeMilliseconds + boundedHealthyDelay,
    delayMilliseconds: boundedHealthyDelay,
    earlyCheckScheduled: false,
    autoEnableCreditsAllowed: false,
    reason: 'OK',
  };
}

/**
 * Tạo bộ điều phối Adaptive Watchdog quản lý nhiều hồ sơ tài khoản không tạo bão probe.
 * @param {object} options Hàm đo quota, đồng hồ, nguồn jitter và bộ hẹn giờ tùy chỉnh.
 */
export function createAdaptiveUsageWatchdog({
  probeProfileSnapshot,
  clock = Date.now,
  randomSource = Math.random,
  scheduleTimer = setTimeout,
  cancelTimer = clearTimeout,
  maximumEarlyChecksPerCycle = DEFAULT_MAXIMUM_EARLY_CHECKS_PER_CYCLE,
  baseBackoffMilliseconds = DEFAULT_BASE_FAILURE_BACKOFF_MILLISECONDS,
  maximumBackoffMilliseconds = DEFAULT_MAXIMUM_FAILURE_BACKOFF_MILLISECONDS,
  onSnapshotUpdated = null,
  checkAtReset = false,
} = {}) {
  if (typeof probeProfileSnapshot !== 'function') {
    throw createFileSystemError('ERROR_WATCHDOG_PROBE_HANDLER_REQUIRED');
  }
  const statesByProfileKey = new Map();
  let closed = false;

  /** Trả về hoặc khởi tạo trạng thái theo dõi riêng cho một hồ sơ. */
  function getOrCreateProfileState(profileKey) {
    let profileState = statesByProfileKey.get(profileKey);
    if (!profileState) {
      profileState = {
        profileKey,
        inflightPromise: null,
        timerHandle: null,
        timerDeadline: null,
        timerTracksWait: false,
        lastSnapshot: null,
        lastSchedule: null,
        consecutiveFailures: 0,
        earlyChecksUsed: 0,
        lastCycleResetTimestamp: null,
        lastCompletedAtMilliseconds: 0,
        probeCount: 0,
      };
      statesByProfileKey.set(profileKey, profileState);
    }
    return profileState;
  }

  /** Xóa bộ hẹn giờ đang chờ của một hồ sơ nếu có. */
  function clearProfileTimer(profileState) {
    if (profileState.timerHandle !== null) {
      if (typeof profileState.timerHandle === 'function') profileState.timerHandle();
      else cancelTimer(profileState.timerHandle);
      profileState.timerHandle = null;
      profileState.timerDeadline = null;
      profileState.timerTracksWait = false;
    }
  }

  /** Giữ một hẹn giờ theo hồ sơ và chia nhỏ thời gian nếu vượt giới hạn của Node. */
  function armProfileTimer(profileState, deadline, tracksWait = false) {
    if (closed || !Number.isFinite(deadline) ||
      (profileState.timerDeadline !== null && profileState.timerDeadline <= deadline)) return;
    clearProfileTimer(profileState);
    profileState.timerDeadline = deadline;
    profileState.timerTracksWait = tracksWait;
    const timerHandle = scheduleTimer(() => {
      if (closed || statesByProfileKey.get(profileState.profileKey) !== profileState ||
        profileState.timerHandle !== timerHandle) return;
      profileState.timerHandle = null;
      profileState.timerDeadline = null;
      profileState.timerTracksWait = false;
      if (clock() < deadline) {
        armProfileTimer(profileState, deadline, tracksWait);
      } else {
        void executeProbe(profileState.profileKey).catch(() => {});
      }
    }, Math.max(1, Math.min(2_147_483_647, deadline - clock())));
    timerHandle?.unref?.();
    profileState.timerHandle = timerHandle;
  }

  /** Gộp yêu cầu của các lượt cùng hồ sơ vào mốc đã lưu, giữ backoff và trạng thái khóa. */
  function trackProfileAt(profileKey, deadline) {
    if (closed || typeof profileKey !== 'string' || !profileKey || !Number.isFinite(deadline)) return;
    const profileState = getOrCreateProfileState(profileKey);
    const action = profileState.lastSchedule?.recommendedAction;
    if (profileState.inflightPromise || ['AUTH_REQUIRED', 'POLICY_BLOCKED', 'UNKNOWN_HOLD'].includes(action)) return;
    if (action === 'READY' && !profileState.timerTracksWait) clearProfileTimer(profileState);
    armProfileTimer(profileState, deadline, true);
  }

  /** Chạy một phép đo duy nhất (single-flight) và tự đặt lịch lần kiểm tra thích ứng kế tiếp. */
  async function executeProbe(profileKey, { manual = false, force = false } = {}) {
    if (closed) throw createFileSystemError('ERROR_WATCHDOG_CLOSED');
    if (typeof profileKey !== 'string' || !profileKey.trim()) {
      throw createFileSystemError('ERROR_WATCHDOG_PROFILE_KEY_INVALID');
    }
    const profileState = getOrCreateProfileState(profileKey);
    if (profileState.inflightPromise) {
      return profileState.inflightPromise;
    }
    const nowMilliseconds = clock();
    if (
      manual &&
      !force &&
      profileState.lastSnapshot &&
      nowMilliseconds - profileState.lastCompletedAtMilliseconds < MINIMUM_MANUAL_REFRESH_COOLDOWN_MILLISECONDS
    ) {
      return {
        profileKey,
        snapshot: profileState.lastSnapshot,
        schedule: profileState.lastSchedule,
        coalesced: true,
        probeCount: profileState.probeCount,
      };
    }

    clearProfileTimer(profileState);
    profileState.inflightPromise = (async () => {
      profileState.probeCount += 1;
      let snapshot;
      try {
        snapshot = await probeProfileSnapshot(profileKey, { manual });
      } catch (probeError) {
        snapshot = {
          probeStatus: 'UNKNOWN',
          quotaState: profileState.lastSnapshot?.probeStatus === 'LIVE' ? 'STALE' : 'UNKNOWN',
          reason: probeError?.code ?? 'PROBE_EXCEPTION',
          errorCategory: probeError?.code ?? 'PROBE_EXCEPTION',
          staleSnapshot: profileState.lastSnapshot,
        };
      }
      const completedAtMilliseconds = clock();
      if (closed || statesByProfileKey.get(profileKey) !== profileState) {
        return { profileKey, snapshot, schedule: null, coalesced: false, probeCount: profileState.probeCount };
      }
      profileState.lastCompletedAtMilliseconds = completedAtMilliseconds;

      if (snapshot?.probeStatus === 'LIVE') {
        profileState.consecutiveFailures = 0;
        const earliestReset = findEarliestFutureResetTimestamp(snapshot, completedAtMilliseconds);
        if (earliestReset !== profileState.lastCycleResetTimestamp) {
          profileState.lastCycleResetTimestamp = earliestReset;
          profileState.earlyChecksUsed = 0;
        }
      } else {
        profileState.consecutiveFailures += 1;
      }

      let schedule = computeNextWatchdogSchedule({
        snapshot,
        currentTimeMilliseconds: completedAtMilliseconds,
        consecutiveFailures: profileState.consecutiveFailures,
        earlyChecksUsed: profileState.earlyChecksUsed,
        maximumEarlyChecksPerCycle,
        baseBackoffMilliseconds,
        maximumBackoffMilliseconds,
        randomSource,
      });
      const reset = checkAtReset && schedule.recommendedAction === 'WAIT_RESOURCE'
        ? findEarliestFutureResetTimestamp(snapshot, completedAtMilliseconds) : null;
      if (reset) schedule = { ...schedule, nextCheckAtMilliseconds: reset,
        delayMilliseconds: reset - completedAtMilliseconds, earlyCheckScheduled: false };
      if (schedule.earlyCheckScheduled) {
        profileState.earlyChecksUsed += 1;
      }
      profileState.lastSnapshot = snapshot;
      profileState.lastSchedule = schedule;
      if (!closed && Number.isFinite(schedule.delayMilliseconds) && schedule.delayMilliseconds > 0) {
        armProfileTimer(profileState, schedule.nextCheckAtMilliseconds);
      }
      onSnapshotUpdated?.({ profileKey, snapshot, schedule });

      return {
        profileKey,
        snapshot,
        schedule,
        coalesced: false,
        probeCount: profileState.probeCount,
      };
    })().finally(() => {
      profileState.inflightPromise = null;
    });

    return profileState.inflightPromise;
  }

  /** Đọc ảnh chụp trạng thái watchdog của một hoặc toàn bộ hồ sơ. */
  function getStatus(profileKey = null) {
    if (profileKey !== null) {
      const profileState = statesByProfileKey.get(profileKey);
      if (!profileState) return null;
      return {
        profileKey: profileState.profileKey,
        inFlight: Boolean(profileState.inflightPromise),
        consecutiveFailures: profileState.consecutiveFailures,
        earlyChecksUsed: profileState.earlyChecksUsed,
        probeCount: profileState.probeCount,
        lastCompletedAtUtc: profileState.lastCompletedAtMilliseconds
          ? new Date(profileState.lastCompletedAtMilliseconds).toISOString()
          : null,
        schedule: profileState.lastSchedule,
        quotaState: profileState.lastSnapshot?.quotaState ?? 'UNKNOWN',
      };
    }
    return [...statesByProfileKey.keys()].map((key) => getStatus(key));
  }

  /** Gỡ bỏ lịch theo dõi của một hồ sơ khi tài khoản bị tắt hoặc xóa. */
  function untrackProfile(profileKey) {
    const profileState = statesByProfileKey.get(profileKey);
    if (!profileState) return;
    clearProfileTimer(profileState);
    statesByProfileKey.delete(profileKey);
  }

  /** Dừng toàn bộ bộ hẹn giờ khi máy chủ Harness tắt. */
  function close() {
    if (closed) return;
    closed = true;
    for (const profileState of statesByProfileKey.values()) {
      clearProfileTimer(profileState);
    }
    statesByProfileKey.clear();
  }

  return {
    refreshProfile: (profileKey, options = {}) => executeProbe(profileKey, { manual: false, ...options }),
    triggerManualRefresh: (profileKey, options = {}) => executeProbe(profileKey, { manual: true, ...options }),
    getStatus,
    trackProfileAt,
    untrackProfile,
    close,
  };
}

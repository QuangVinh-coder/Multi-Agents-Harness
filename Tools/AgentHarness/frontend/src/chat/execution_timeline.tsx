/** Hiển thị tiến trình thực thi sống với chỉ báo chuyển động, đồng hồ giây, bước CLI và đếm ngược chuyển tài khoản. */
import { useEffect, useRef, useState } from 'react';
import type { ChatActivityEvent, ChatActivityPhase, ChatRunEvent, ChatRunStatus } from '../contracts/chat_events.ts';

export type TimelineChatRun = ChatRunEvent & { startedAt?: string | null };

const statusLabels: Record<ChatRunStatus, string> = {
  PENDING: 'Đang chờ', WAITING_USAGE: 'Đang chờ hạn mức', RUNNING: 'Đang chạy',
  STOPPING: 'Đang dừng', STOP_UNVERIFIED: 'Chưa xác nhận đã dừng', COMPLETED: 'Đã hoàn tất',
  FAILED: 'Thất bại', STOPPED: 'Đã dừng', PAUSED_QUOTA: 'Tạm dừng do hạn mức', INTERRUPTED: 'Bị gián đoạn',
};

const phaseLabels: Record<ChatActivityPhase, string> = {
  PREPARING: 'Khởi tạo',
  THINKING: 'Suy luận',
  READING_FILE: 'Đọc tệp',
  RUNNING_COMMAND: 'Chạy lệnh',
  WRITING_FILE: 'Ghi tệp',
  COMPOSING: 'Soạn phản hồi',
  ROTATING: 'Chuyển tài khoản',
};

/** Xác định trạng thái lượt cần hiển thị chỉ báo sống và đồng hồ chạy giây thực. */
export function isLiveTimelineStatus(status: ChatRunStatus): boolean {
  return status === 'RUNNING' || status === 'PENDING' || status === 'WAITING_USAGE' || status === 'STOPPING';
}

/** Xác định lượt đang có đồng hồ đếm ngược chờ jitter chuyển tài khoản hoặc Watchdog hồi hạn mức. */
export function hasActiveCountdown(run: TimelineChatRun): boolean {
  return (isLiveTimelineStatus(run.status) || run.status === 'PAUSED_QUOTA') &&
    Boolean(run.rotationNotice || run.nextCheckAtUtc);
}

/** Định dạng khoảng thời gian đang chạy thành 00:01 hoặc 01:02:03 theo giây thực. */
export function formatElapsedDuration(elapsedMilliseconds: number): string {
  const totalSeconds = Math.max(0, Math.floor(elapsedMilliseconds / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const minuteText = String(minutes).padStart(2, '0');
  const secondText = String(seconds).padStart(2, '0');
  if (hours > 0) {
    return `${String(hours).padStart(2, '0')}:${minuteText}:${secondText}`;
  }
  return `${minuteText}:${secondText}`;
}

/** Xác định mốc bắt đầu tin cậy nhất của lượt từ startedAtUtc, lịch sử, bước đầu tiên hoặc mốc ghi nhận cục bộ. */
export function resolveRunStartedAtMilliseconds(
  run: TimelineChatRun,
  activities: readonly ChatActivityEvent[],
  fallbackStartedAtMilliseconds: number,
): number {
  const candidates = [run.startedAtUtc, run.startedAt, activities[0]?.startedAtUtc];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.length > 0) {
      const parsed = Date.parse(candidate);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return fallbackStartedAtMilliseconds;
}

/** Cung cấp nhãn bước mặc định hợp lý khi lượt đang chạy nhưng chưa nhận sự kiện chat-activity đầu tiên. */
export function describeDefaultActivityLabel(status: ChatRunStatus): string {
  if (status === 'PENDING') return 'Đang khởi tạo…';
  if (status === 'WAITING_USAGE') return 'Đang chờ hạn mức…';
  if (status === 'STOPPING') return 'Đang dừng lượt…';
  return 'Đang suy luận…';
}

/** Dựng thông điệp đếm ngược khi chờ nghỉ jitter chuyển tài khoản hoặc chờ Watchdog hồi hạn mức. */
export function buildRotationOrWatchdogCountdownText(run: TimelineChatRun, nowMilliseconds: number): string | null {
  if (!isLiveTimelineStatus(run.status) && run.status !== 'PAUSED_QUOTA') return null;
  const notice = run.rotationNotice ?? null;
  const targetTimestamp = notice?.resumeAtUtc ?? run.nextCheckAtUtc ?? null;
  const targetMilliseconds = targetTimestamp ? Date.parse(targetTimestamp) : Number.NaN;
  const remainingSeconds = Number.isFinite(targetMilliseconds)
    ? Math.max(0, Math.ceil((targetMilliseconds - nowMilliseconds) / 1000))
    : null;

  if (notice) {
    if (notice.reason === 'WATCHDOG_WAIT' && !notice.toProfileId) {
      return remainingSeconds !== null
        ? `Đang chờ hạn mức hồi… (kiểm tra lại sau ${remainingSeconds}s)`
        : 'Đang chờ hạn mức hồi…';
    }
    const targetAccountLabel = notice.toProfileId || 'tài khoản kế tiếp';
    if (notice.reason === 'ROTATION_JITTER_COOLDOWN' || notice.toProfileId) {
      return remainingSeconds !== null
        ? `Đang chờ nghỉ jitter trước khi chuyển sang ${targetAccountLabel} (còn ${remainingSeconds}s)`
        : `Đang chuyển sang ${targetAccountLabel}…`;
    }
    return remainingSeconds !== null ? `${notice.reason} (còn ${remainingSeconds}s)` : notice.reason;
  }

  if ((run.status === 'WAITING_USAGE' || run.status === 'PAUSED_QUOTA') && run.nextCheckAtUtc) {
    return remainingSeconds !== null
      ? `Đang chờ hạn mức hồi… (kiểm tra lại sau ${remainingSeconds}s)`
      : 'Đang chờ hạn mức hồi…';
  }
  return null;
}

// --- Thành phần giao diện React ---

interface ExecutionTimelineProperties {
  runs: ReadonlyMap<string, TimelineChatRun>;
  activitiesByRunId?: Readonly<Record<string, readonly ChatActivityEvent[]>>;
}

/** Định dạng giờ:phút:giây địa phương gọn cho từng bước hoạt động trong khung chi tiết. */
function formatActivityClock(timestampUtc: string): string {
  const parsed = Date.parse(timestampUtc);
  if (!Number.isFinite(parsed)) return '';
  const date = new Date(parsed);
  return [date.getHours(), date.getMinutes(), date.getSeconds()]
    .map((part) => String(part).padStart(2, '0'))
    .join(':');
}

/** Mỗi details giữ trạng thái đóng/mở riêng và cập nhật tiến trình sống mà không làm mất chữ đang stream. */
export function ExecutionTimeline({ runs, activitiesByRunId = {} }: ExecutionTimelineProperties) {
  const [nowMilliseconds, setNowMilliseconds] = useState(() => Date.now());
  const firstObservedStartByRunId = useRef<Map<string, number>>(new Map());
  const runList = [...runs.values()];
  const hasActiveRun = runList.some((run) => isLiveTimelineStatus(run.status));
  const hasActiveCountdownRun = runList.some((run) => hasActiveCountdown(run));
  const shouldTickClock = hasActiveRun || hasActiveCountdownRun;
  // Luôn lấy mốc đồng hồ tươi khi lượt mới xuất hiện sau thời gian rỗi để không nhảy thời gian sai.
  const currentClockMilliseconds = Math.max(nowMilliseconds, Date.now());

  // Ghi nhớ thời điểm đầu tiên nhìn thấy mỗi lượt đang chạy và dọn khóa của các lượt không còn trong danh sách.
  const activeRunIdentifiers = new Set(runList.map((run) => run.runId));
  for (const trackedIdentifier of firstObservedStartByRunId.current.keys()) {
    if (!activeRunIdentifiers.has(trackedIdentifier)) {
      firstObservedStartByRunId.current.delete(trackedIdentifier);
    }
  }
  for (const run of runList) {
    if (isLiveTimelineStatus(run.status) && !firstObservedStartByRunId.current.has(run.runId)) {
      firstObservedStartByRunId.current.set(run.runId, currentClockMilliseconds);
    }
  }

  useEffect(() => {
    if (!shouldTickClock) return;
    setNowMilliseconds(Date.now());
    const intervalHandle = window.setInterval(() => {
      setNowMilliseconds(Date.now());
    }, 1000);
    return () => {
      window.clearInterval(intervalHandle);
    };
  }, [shouldTickClock]);

  if (!runList.length) return null;

  return (
    <section className="execution-timeline timeline" aria-label="Tiến trình thực thi" data-testid="execution-timeline">
      {runList.map((run) => {
        const liveRun = isLiveTimelineStatus(run.status);
        const activities = Object.hasOwn(activitiesByRunId, run.runId) ? (activitiesByRunId[run.runId] ?? []) : [];
        const latestActivity = activities.at(-1);
        const fallbackStartedAt = firstObservedStartByRunId.current.get(run.runId) ?? currentClockMilliseconds;
        const startedAtMilliseconds = resolveRunStartedAtMilliseconds(run, activities, fallbackStartedAt);
        const elapsedText = formatElapsedDuration(currentClockMilliseconds - startedAtMilliseconds);
        const currentStepLabel = latestActivity?.label ?? describeDefaultActivityLabel(run.status);
        const countdownText = buildRotationOrWatchdogCountdownText(run, currentClockMilliseconds);

        return (
          <details
            key={run.runId}
            className={liveRun ? 'timeline-step live' : 'timeline-step'}
            data-testid={`timeline-step-${run.runId}`}
          >
            <summary className="timeline-summary">
              {liveRun && (
                <span
                  className="timeline-live-indicator"
                  data-testid={`timeline-live-indicator-${run.runId}`}
                  aria-hidden="true"
                />
              )}
              <strong>{statusLabels[run.status]}</strong>
              {liveRun && (
                <span
                  className="timeline-activity-summary"
                  data-testid={`timeline-current-activity-${run.runId}`}
                >
                  {currentStepLabel}
                </span>
              )}
              {countdownText && (
                <span
                  className="timeline-rotation-countdown"
                  data-testid={`timeline-rotation-countdown-${run.runId}`}
                >
                  {countdownText}
                </span>
              )}
              {liveRun && (
                <span
                  className="timeline-elapsed"
                  data-testid={`timeline-elapsed-${run.runId}`}
                >
                  {elapsedText}
                </span>
              )}
            </summary>
            <div className="timeline-step-body small muted">
              <div>Lượt {run.runId}</div>
              {activities.length > 0 && (
                <ol className="timeline-activity-list" data-testid={`timeline-activities-${run.runId}`}>
                  {activities.map((activity) => (
                    <li key={`${activity.runId}-${activity.sequence}`} className="timeline-activity-item">
                      <span className="tag timeline-activity-phase">{phaseLabels[activity.phase]}</span>
                      <span className="timeline-activity-label">{activity.label}</span>
                      {activity.detail && <code className="timeline-activity-detail">{activity.detail}</code>}
                      <time className="timeline-activity-time" dateTime={activity.timestampUtc}>
                        {formatActivityClock(activity.timestampUtc)}
                      </time>
                    </li>
                  ))}
                </ol>
              )}
              {run.error && <div role="alert">{run.error}</div>}
              {run.nextCheckAtUtc && (
                <time dateTime={run.nextCheckAtUtc}>{new Date(run.nextCheckAtUtc).toLocaleString('vi-VN')}</time>
              )}
            </div>
          </details>
        );
      })}
    </section>
  );
}

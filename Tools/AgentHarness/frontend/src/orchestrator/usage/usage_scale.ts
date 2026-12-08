/**
 * Thang chia trục biểu đồ và bộ tính nhịp tiêu thụ hạn mức chuyển thể từ Orchestrator
 * (`frontend/src/renderer/lib/usage-report.ts` & `usage-limits.ts`, Apache-2.0, commit 3bb5062).
 * Thay đổi: chuẩn hóa tên hàm/biến theo BR-026 và dùng trực tiếp dữ liệu quota 5h/7d của Multi-Agents-Harness.
 */

export interface NiceScaleResult {
  maximum: number;
  ticks: number[];
}

export interface LimitWindowPace {
  atReset: number;
  runsOutAt: Date | null;
}

export const SERIES_TONES = [
  'bg-foreground/85',
  'bg-foreground/45',
  'bg-foreground/25',
  'bg-foreground/15',
] as const;

const PROVIDER_HUES: Record<string, number | null> = {
  codex: 299,
  antigravity: 260,
};

const HOUR_MILLISECONDS = 3_600_000;
const MINUTE_MILLISECONDS = 60_000;

/** Chọn lớp màu theo thứ tự chuỗi dữ liệu trong biểu đồ hoặc thanh phân bổ. */
export function seriesTone(index: number): string {
  return SERIES_TONES[Math.min(index, SERIES_TONES.length - 1)] ?? SERIES_TONES[0];
}

/** Trả về màu đại diện theo nhà cung cấp dựa trên hệ token OKLCH của Orchestrator. */
export function providerDisplayTone(provider: string): string {
  const normalized = provider.trim().toLowerCase();
  const hue = PROVIDER_HUES[normalized] ?? null;
  if (hue === null) {
    return 'oklch(var(--agent-tone-lightness, 0.72) 0 0)';
  }
  return `oklch(var(--agent-tone-lightness, 0.72) var(--agent-tone-chroma, 0.14) ${hue})`;
}

/** Tính mốc chia trục tung đẹp mắt (1, 2, 2.5, 5, 10 × 10^n) từ giá trị đỉnh. */
export function niceScale(peak: number, tickCount = 4): NiceScaleResult {
  if (!Number.isFinite(peak) || peak <= 0) {
    return { maximum: 1, ticks: [0, 1] };
  }
  const safeTickCount = Math.max(1, tickCount);
  const rawStep = peak / safeTickCount;
  const magnitude = 10 ** Math.floor(Math.log10(rawStep));
  const step =
    [1, 2, 2.5, 5, 10]
      .map((factor) => factor * magnitude)
      .find((candidate) => candidate >= rawStep) ?? 10 * magnitude;
  const maximum = Math.ceil(peak / step) * step;
  const ticks: number[] = [];
  for (let value = 0; value <= maximum + step / 2; value += step) {
    ticks.push(Number(value.toPrecision(12)));
  }
  return { maximum, ticks };
}

/** Giới hạn phần trăm trong khoảng [0, 100]. */
export function clampPercentage(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, value));
}

/** Chọn lớp cảnh báo màu thanh tiến trình theo mức đã tiêu thụ (75% cảnh báo, 100% cạn). */
export function usedTone(usedPercentage: number): string | null {
  if (usedPercentage >= 100) return 'bg-error';
  if (usedPercentage >= 75) return 'bg-warning';
  return null;
}

/** Định dạng khoảng thời gian đếm ngược tới mốc hồi quota (ví dụ: 2d 3h, 4h 12m, 15m). */
export function formatCountdown(resetAtUtc: string | null | undefined, now: Date): string | null {
  if (!resetAtUtc) return null;
  const remainingMilliseconds = Date.parse(resetAtUtc) - now.getTime();
  if (!Number.isFinite(remainingMilliseconds) || remainingMilliseconds <= 0) {
    return null;
  }
  const totalMinutes = Math.ceil(remainingMilliseconds / MINUTE_MILLISECONDS);
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${totalMinutes % 60}m`;
  return `${totalMinutes}m`;
}

/** Dự báo nhịp tiêu thụ đến mốc hồi dựa trên phần trăm đã dùng và thời điểm đo gần nhất. */
export function computeLimitWindowPace(
  remainingPercentage: number | null,
  resetAtUtc: string | null,
  observedAtUtc: string | null,
  durationMinutes: number,
): LimitWindowPace | null {
  if (remainingPercentage === null || !resetAtUtc || !observedAtUtc || durationMinutes <= 0) {
    return null;
  }
  const resetMilliseconds = Date.parse(resetAtUtc);
  const observedMilliseconds = Date.parse(observedAtUtc);
  if (!Number.isFinite(resetMilliseconds) || !Number.isFinite(observedMilliseconds)) {
    return null;
  }
  const startMilliseconds = resetMilliseconds - durationMinutes * MINUTE_MILLISECONDS;
  const elapsedMilliseconds = observedMilliseconds - startMilliseconds;
  const usedPercentage = clampPercentage(100 - remainingPercentage);
  const minimumElapsed = Math.min(HOUR_MILLISECONDS, (resetMilliseconds - startMilliseconds) / 10);
  if (
    !(elapsedMilliseconds >= minimumElapsed) ||
    !(resetMilliseconds > observedMilliseconds) ||
    !(usedPercentage > 0) ||
    usedPercentage >= 100
  ) {
    return null;
  }
  const ratePerMillisecond = usedPercentage / elapsedMilliseconds;
  const atReset = Math.min(100, usedPercentage + ratePerMillisecond * (resetMilliseconds - observedMilliseconds));
  const runsOutMilliseconds = observedMilliseconds + (100 - usedPercentage) / ratePerMillisecond;
  return {
    atReset,
    runsOutAt: runsOutMilliseconds < resetMilliseconds ? new Date(runsOutMilliseconds) : null,
  };
}

/** Định dạng mốc thời gian UTC sang giờ địa phương để hiển thị lịch sử đo hoặc hồi quota. */
export function formatLocalTimestamp(timestampUtc: string | null | undefined): string {
  if (!timestampUtc) return 'Chưa có số liệu';
  const parsed = Date.parse(timestampUtc);
  if (!Number.isFinite(parsed)) return 'Chưa có số liệu';
  return new Date(parsed).toLocaleString('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

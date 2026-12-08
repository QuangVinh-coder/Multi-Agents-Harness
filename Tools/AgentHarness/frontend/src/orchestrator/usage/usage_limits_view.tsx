/**
 * Bảng hiển thị hạn mức cửa sổ 5h / 7d theo nhà cung cấp chuyển thể từ Orchestrator
 * (`frontend/src/renderer/components/usage/UsageLimits.tsx`, Apache-2.0, commit 3bb5062).
 * Thay đổi: bỏ Electron/i18next/Zustand, nối trực tiếp UsageQuotaSnapshot của Harness và chuẩn BR-026.
 */
import { useMemo } from 'react';
import { EditorialIcon } from '../icons/editorial_icons.tsx';
import { cn } from '../shared_utilities.ts';
import { Button } from '../ui/button.tsx';
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip.tsx';
import {
  clampPercentage,
  computeLimitWindowPace,
  formatCountdown,
  formatLocalTimestamp,
  providerDisplayTone,
  usedTone,
} from './usage_scale.ts';

export interface QuotaLimitSnapshot {
  profileId: string;
  displayLabel: string;
  provider: string;
  status: string;
  quotaStatus: string;
  fiveHourRemaining: number | null;
  fiveHourResetAtUtc: string | null;
  sevenDayRemaining: number | null;
  sevenDayResetAtUtc: string | null;
  observedAtUtc: string | null;
}

export interface UsageLimitsViewProperties {
  snapshots: readonly QuotaLimitSnapshot[];
  now: Date;
  onRefresh?: () => void;
  refreshing?: boolean;
}

interface ProviderGroup {
  provider: string;
  label: string;
  snapshots: QuotaLimitSnapshot[];
  latestObservedAtUtc: string | null;
}

const PROVIDER_ORDER = ['codex', 'antigravity'];
const PROVIDER_LABELS: Record<string, string> = {
  codex: 'Codex',
  antigravity: 'Antigravity',
};
const FIVE_HOUR_MINUTES = 300;
const SEVEN_DAY_MINUTES = 10_080;

/** Nhóm danh sách tài khoản theo nhà cung cấp và giữ thứ tự ổn định. */
function groupSnapshotsByProvider(snapshots: readonly QuotaLimitSnapshot[]): ProviderGroup[] {
  const grouped = new Map<string, QuotaLimitSnapshot[]>();
  for (const snapshot of snapshots) {
    const key = snapshot.provider || 'unknown';
    const existing = grouped.get(key) ?? [];
    existing.push(snapshot);
    grouped.set(key, existing);
  }

  const orderedKeys = [
    ...PROVIDER_ORDER.filter((key) => grouped.has(key)),
    ...[...grouped.keys()].filter((key) => !PROVIDER_ORDER.includes(key)).sort(),
  ];

  return orderedKeys.map((providerKey) => {
    const entries = grouped.get(providerKey) ?? [];
    const observedTimestamps = entries
      .map((entry) => entry.observedAtUtc)
      .filter((value): value is string => Boolean(value))
      .sort();
    return {
      provider: providerKey,
      label: PROVIDER_LABELS[providerKey] ?? providerKey,
      snapshots: entries,
      latestObservedAtUtc: observedTimestamps.at(-1) ?? null,
    };
  });
}

/** Hiển thị trạng thái hạn mức 5h và 7d của từng tài khoản theo giao diện Orchestrator. */
export function UsageLimitsView({
  snapshots,
  now,
  onRefresh,
  refreshing = false,
}: UsageLimitsViewProperties) {
  const providerGroups = useMemo(() => groupSnapshotsByProvider(snapshots), [snapshots]);

  if (providerGroups.length === 0) {
    return (
      <div className="flex flex-col items-center gap-2 py-16 text-center" data-testid="usage-limits-empty">
        <p className="text-control font-medium text-foreground">Chưa có tài khoản nào trong bộ lọc hiện tại.</p>
        <p className="max-w-sm text-xs text-muted-foreground">
          Thêm tài khoản hoặc đổi bộ lọc nhà cung cấp để theo dõi cửa sổ hạn mức 5h và 7d.
        </p>
        {onRefresh ? (
          <Button variant="ghost" size="sm" disabled={refreshing} onClick={onRefresh}>
            Làm mới hạn mức
          </Button>
        ) : null}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-10" data-testid="usage-limits-view">
      {providerGroups.map((group) => (
        <section
          key={group.provider}
          aria-labelledby={`usage-limits-${group.provider}`}
          className="flex flex-col gap-4"
        >
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h2
              id={`usage-limits-${group.provider}`}
              className="inline-flex items-center gap-2 text-control font-medium text-foreground"
            >
              <span
                aria-hidden="true"
                className="size-2.5 rounded-full"
                style={{ backgroundColor: providerDisplayTone(group.provider) }}
              />
              {group.label}
            </h2>
            <span className="text-xs text-muted-foreground">{group.snapshots.length} tài khoản</span>
            {group.latestObservedAtUtc ? (
              <span className="ms-auto text-xs text-muted-foreground">
                Đo gần nhất: {formatLocalTimestamp(group.latestObservedAtUtc)}
              </span>
            ) : null}
          </div>

          <div className="grid grid-cols-[minmax(7rem,auto)_5.5rem_minmax(0,1fr)_auto] items-center gap-x-4 gap-y-3">
            {group.snapshots.map((snapshot, index) => (
              <AccountLimitRows
                key={snapshot.profileId}
                snapshot={snapshot}
                first={index === 0}
                now={now}
              />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

interface AccountLimitRowsProperties {
  snapshot: QuotaLimitSnapshot;
  first: boolean;
  now: Date;
}

/** Hiển thị tiêu đề tài khoản và các hàng tiến trình cửa sổ 5h / 7d. */
function AccountLimitRows({ snapshot, first, now }: AccountLimitRowsProperties) {
  const hasQuotaWarning = snapshot.quotaStatus !== 'QUOTA_OK';
  const hasMissingWindows = snapshot.fiveHourRemaining === null && snapshot.sevenDayRemaining === null;

  return (
    <>
      <div
        className={cn(
          'col-span-full flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5',
          !first && 'mt-4 border-t border-border/60 pt-4',
        )}
        data-usage-account={snapshot.profileId}
      >
        <span className="truncate text-control font-medium text-foreground">{snapshot.displayLabel}</span>
        <span className="text-xs text-muted-foreground">
          {snapshot.status} · {snapshot.quotaStatus}
        </span>
        {hasQuotaWarning ? (
          <span className="inline-flex items-center gap-1 text-xs text-warning">
            <EditorialIcon iconKey="ShieldAlert" className="size-icon-sm self-center" />
            Đang chạm ngưỡng hạn mức
          </span>
        ) : null}
      </div>

      <LimitWindowRow
        label="Cửa sổ 5h"
        remainingPercentage={snapshot.fiveHourRemaining}
        resetAtUtc={snapshot.fiveHourResetAtUtc}
        observedAtUtc={snapshot.observedAtUtc}
        durationMinutes={FIVE_HOUR_MINUTES}
        provider={snapshot.provider}
        now={now}
      />
      <LimitWindowRow
        label="Cửa sổ 7d"
        remainingPercentage={snapshot.sevenDayRemaining}
        resetAtUtc={snapshot.sevenDayResetAtUtc}
        observedAtUtc={snapshot.observedAtUtc}
        durationMinutes={SEVEN_DAY_MINUTES}
        provider={snapshot.provider}
        now={now}
      />
      {hasMissingWindows ? (
        <p className="col-span-full text-xs text-muted-foreground">
          Chưa có số liệu đo cửa sổ 5h / 7d cho tài khoản này.
        </p>
      ) : null}
    </>
  );
}

interface LimitWindowRowProperties {
  label: string;
  remainingPercentage: number | null;
  resetAtUtc: string | null;
  observedAtUtc: string | null;
  durationMinutes: number;
  provider: string;
  now: Date;
}

/** Hiển thị một hàng thanh tiến trình hạn mức với aria-valuenow, mốc hồi và dự báo nhịp. */
function LimitWindowRow({
  label,
  remainingPercentage,
  resetAtUtc,
  observedAtUtc,
  durationMinutes,
  provider,
  now,
}: LimitWindowRowProperties) {
  if (remainingPercentage === null) {
    return (
      <>
        <span className="truncate text-control text-foreground">{label}</span>
        <span className="col-span-3 text-xs text-muted-foreground">Chưa có số liệu</span>
      </>
    );
  }

  const remaining = Math.round(clampPercentage(remainingPercentage));
  const used = Math.round(clampPercentage(100 - remaining));
  const tone = usedTone(used);
  const pace = computeLimitWindowPace(remaining, resetAtUtc, observedAtUtc, durationMinutes);
  const usedAtReset = pace ? Math.min(100, Math.round(pace.atReset)) : null;
  const countdown = formatCountdown(resetAtUtc, now);
  const runsOutIn = pace?.runsOutAt ? formatCountdown(pace.runsOutAt.toISOString(), now) : null;

  return (
    <>
      <span className="truncate text-control text-foreground">{label}</span>
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="cursor-default text-end">
            <span className="text-heading-sm tabular-nums text-foreground">{used}%</span>
            <span className="ms-1 text-xs text-muted-foreground">đã dùng</span>
          </span>
        </TooltipTrigger>
        <TooltipContent side="top">
          Còn lại {remaining}% · Hồi lúc {formatLocalTimestamp(resetAtUtc)}
        </TooltipContent>
      </Tooltip>

      <div
        role="progressbar"
        aria-label={`${label}: đã dùng ${used}% (còn ${remaining}%)`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={used}
        className="relative h-2.5 min-w-0 overflow-hidden rounded-full bg-muted"
      >
        <div
          className={cn('h-full rounded-full', tone)}
          style={{
            width: `${used}%`,
            backgroundColor: tone ? undefined : providerDisplayTone(provider),
          }}
        />
        {usedAtReset !== null && usedAtReset > used ? (
          <div
            aria-hidden="true"
            className="absolute inset-y-0 w-0.5 bg-foreground/70"
            style={{ insetInlineStart: `min(${usedAtReset}%, calc(100% - 0.125rem))` }}
          />
        ) : null}
      </div>

      <span className="whitespace-nowrap text-end text-xs tabular-nums text-muted-foreground">
        {countdown ? `Hồi sau ${countdown}` : resetAtUtc ? formatLocalTimestamp(resetAtUtc) : 'Chưa rõ mốc hồi'}
      </span>

      {pace ? (
        <p
          className={cn(
            'col-span-2 col-start-3 -mt-2 inline-flex items-center gap-1.5 text-xs tabular-nums',
            pace.runsOutAt ? 'text-warning' : 'text-muted-foreground',
          )}
        >
          {pace.runsOutAt ? <EditorialIcon iconKey="ShieldAlert" className="size-icon-sm" /> : null}
          {pace.runsOutAt
            ? runsOutIn
              ? `Theo nhịp hiện tại sẽ cạn sau ${runsOutIn}`
              : 'Theo nhịp hiện tại đã chạm ngưỡng cạn'
            : `Dự kiến dùng khoảng ${usedAtReset ?? 0}% tới mốc hồi`}
        </p>
      ) : null}
    </>
  );
}

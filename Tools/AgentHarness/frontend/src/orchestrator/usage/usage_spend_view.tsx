/**
 * Giao diện thống kê phiên, làn và phân bổ theo dự án/nhà cung cấp chuyển thể từ Orchestrator
 * (`frontend/src/renderer/components/usage/UsageSpend.tsx`, Apache-2.0, commit 3bb5062).
 * Thay đổi: bỏ i18next/OpenAPI/router, nối trực tiếp UsageDashboardSummary thật và giữ "Chưa có số liệu" cho chỉ số chưa đo.
 */
import { useMemo, useState } from 'react';
import { cn } from '../shared_utilities.ts';
import { Button } from '../ui/button.tsx';
import { UsageBarChart, type UsageBarChartSeries } from './usage_bar_chart.tsx';
import { providerDisplayTone, seriesTone } from './usage_scale.ts';

export interface SpendDailyPoint {
  dateKey: string;
  label: string;
  completedSessions: number;
  activeSessions: number;
  totalSessions: number;
}

export interface SpendBreakdownRow {
  groupKey: string;
  label: string;
  sessions: number;
  lanes: number;
  sharePercent: number;
}

export interface UsageSpendSummary {
  totalSessions: number;
  totalLanes: number;
  completedSessions: number;
  activeProfilesCount: number;
  dailySeries: SpendDailyPoint[];
  projectBreakdown: SpendBreakdownRow[];
  providerBreakdown: SpendBreakdownRow[];
  costLabel: string;
  cacheSavingsLabel: string;
  tokenSummaryLabel: string;
}

export interface UsageSpendViewProperties {
  summary: UsageSpendSummary;
}

type BreakdownGroup = 'project' | 'provider' | 'day';

const BREAKDOWN_ROW_LIMIT = 10;
const COMPLETED_BAR_COLOR = 'var(--color-status-ready, oklch(0.72 0.14 150))';
const ACTIVE_BAR_COLOR = 'var(--color-status-working, oklch(0.72 0.14 250))';

/** Thanh tỷ trọng ngang nhỏ gọn dùng trong danh sách nhà cung cấp và bảng phân bổ. */
function ShareBar({
  fraction,
  tone,
  className,
}: {
  fraction: number;
  tone?: string;
  className?: string;
}) {
  const clampedPercent = Math.min(1, Math.max(0, fraction)) * 100;
  return (
    <span aria-hidden="true" className={cn('block h-1 overflow-hidden rounded-full bg-muted', className)}>
      <span
        className={cn('block h-full rounded-full', !tone && 'bg-foreground/45')}
        style={{ width: `${clampedPercent}%`, backgroundColor: tone }}
      />
    </span>
  );
}

/** Ô chỉ số tóm tắt theo chuẩn typography của Orchestrator. */
function SummaryStatistic({
  label,
  value,
  sublabel,
  testId,
}: {
  label: string;
  value: string | number;
  sublabel?: string;
  testId?: string;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <dt className="truncate text-xs text-muted-foreground">{label}</dt>
      <dd className="m-0 text-heading-sm font-semibold tabular-nums text-foreground" data-testid={testId}>
        {value}
      </dd>
      {sublabel ? <span className="truncate text-xs text-muted-foreground">{sublabel}</span> : null}
    </div>
  );
}

/** Hiển thị tổng quan phiên hoạt động, biểu đồ cột chồng theo ngày và bảng phân bổ chi tiết. */
export function UsageSpendView({ summary }: UsageSpendViewProperties) {
  const [breakdownGroup, setBreakdownGroup] = useState<BreakdownGroup>('project');
  const [showAllRows, setShowAllRows] = useState(false);

  const chartSeries: UsageBarChartSeries = useMemo(
    () => ({
      periods: summary.dailySeries.map((point) => point.dateKey),
      segments: [
        { key: 'completed', label: 'Hoàn tất', color: COMPLETED_BAR_COLOR },
        { key: 'active', label: 'Đang hoạt động', color: ACTIVE_BAR_COLOR },
      ],
      values: summary.dailySeries.map((point) => [point.completedSessions, point.activeSessions]),
    }),
    [summary.dailySeries],
  );

  const chartTotalSessions = useMemo(
    () => summary.dailySeries.reduce((accumulator, point) => accumulator + point.totalSessions, 0),
    [summary.dailySeries],
  );

  const labelByDateKey = useMemo(
    () => new Map(summary.dailySeries.map((point) => [point.dateKey, point.label])),
    [summary.dailySeries],
  );

  const breakdownRows = useMemo(() => {
    if (breakdownGroup === 'project') {
      return summary.projectBreakdown.map((row) => ({
        key: row.groupKey,
        label: row.label,
        sessions: row.sessions,
        lanes: row.lanes,
        sharePercent: row.sharePercent,
        tone: undefined as string | undefined,
      }));
    }
    if (breakdownGroup === 'provider') {
      return summary.providerBreakdown.map((row) => ({
        key: row.groupKey,
        label: row.label,
        sessions: row.sessions,
        lanes: row.lanes,
        sharePercent: row.sharePercent,
        tone: providerDisplayTone(row.groupKey),
      }));
    }
    const nonEmptyDays = [...summary.dailySeries]
      .filter((point) => point.totalSessions > 0)
      .reverse();
    return nonEmptyDays.map((point) => ({
      key: point.dateKey,
      label: point.dateKey === 'unknown' ? 'Không rõ ngày' : point.dateKey,
      sessions: point.totalSessions,
      lanes: point.completedSessions,
      sharePercent:
        chartTotalSessions > 0 ? Math.round((point.totalSessions / chartTotalSessions) * 1000) / 10 : 0,
      tone: undefined as string | undefined,
    }));
  }, [breakdownGroup, chartTotalSessions, summary.dailySeries, summary.projectBreakdown, summary.providerBreakdown]);

  const visibleRows = showAllRows ? breakdownRows : breakdownRows.slice(0, BREAKDOWN_ROW_LIMIT);

  return (
    <div className="flex flex-col gap-8" data-testid="usage-spend-view">
      <section className="grid gap-8 lg:grid-cols-[minmax(0,19rem)_minmax(0,1fr)]">
        <div className="flex min-h-0 min-w-0 flex-col gap-5">
          <div className="flex flex-col gap-1">
            <span className="text-xs text-muted-foreground">Tổng phiên trong khoảng lọc</span>
            <p className="text-heading-lg font-semibold tabular-nums text-foreground">
              {summary.totalSessions}
            </p>
            <p className="truncate text-xs text-muted-foreground">
              {summary.completedSessions} hoàn tất · {summary.totalLanes} làn thực thi
            </p>
          </div>

          <div className="flex flex-col gap-2">
            <span className="text-xs font-medium text-muted-foreground">Tài khoản theo nhà cung cấp</span>
            {summary.providerBreakdown.length === 0 ? (
              <p className="text-xs text-muted-foreground">Chưa có tài khoản trong bộ lọc.</p>
            ) : (
              <ul className="flex flex-col gap-2.5" aria-label="Phân bổ theo nhà cung cấp">
                {summary.providerBreakdown.map((providerRow, index) => {
                  const fraction = providerRow.sharePercent / 100;
                  const tone = providerDisplayTone(providerRow.groupKey);
                  return (
                    <li key={providerRow.groupKey} className="flex min-w-0 flex-col gap-1.5">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span
                          aria-hidden="true"
                          className={cn('size-2 shrink-0 rounded-full', seriesTone(index))}
                          style={{ backgroundColor: tone }}
                        />
                        <span className="min-w-0 flex-1 truncate text-control text-foreground">
                          {providerRow.label}
                          <span className="ms-1.5 text-xs text-muted-foreground">
                            {providerRow.lanes} hoạt động
                          </span>
                        </span>
                        <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                          {providerRow.sharePercent}%
                        </span>
                        <span className="w-12 shrink-0 text-end text-control tabular-nums text-foreground">
                          {providerRow.sessions}
                        </span>
                      </div>
                      <ShareBar fraction={fraction} tone={tone} className="ms-4.5" />
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>

        <div className="flex min-w-0 flex-col gap-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-control font-medium text-foreground">Phiên hoạt động theo ngày</h2>
            <span className="text-xs text-muted-foreground">
              Tổng trên biểu đồ:{' '}
              <strong className="tabular-nums text-foreground" data-testid="usage-chart-total">
                {chartTotalSessions}
              </strong>{' '}
              phiên
            </span>
          </div>
          <UsageBarChart
            series={chartSeries}
            label="Biểu đồ cột chồng số phiên theo ngày"
            formatValue={(value) => String(Math.round(value))}
            formatPeriod={(period) => labelByDateKey.get(period) ?? period}
            formatPeriodLong={(period) => (period === 'unknown' ? 'Không rõ ngày' : period)}
            emptyMessage="Chưa có phiên nào trong bộ lọc hiện tại."
            totalLabel="Tổng phiên"
          />
        </div>
      </section>

      <section aria-labelledby="usage-totals" className="flex flex-col gap-3">
        <h2 id="usage-totals" className="text-control font-medium text-foreground">
          Chỉ số tổng hợp
        </h2>
        <dl className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-3 lg:grid-cols-5">
          <SummaryStatistic
            label="Phiên trong khoảng lọc"
            value={summary.totalSessions}
            sublabel={`${summary.completedSessions} hoàn tất`}
            testId="usage-total-sessions"
          />
          <SummaryStatistic
            label="Làn thực thi"
            value={summary.totalLanes}
            sublabel="Theo các phiên đã lọc"
            testId="usage-total-lanes"
          />
          <SummaryStatistic
            label="Tài khoản hoạt động"
            value={summary.activeProfilesCount}
            sublabel="Theo bộ lọc nhà cung cấp"
          />
          <SummaryStatistic
            label="Token đã ghi nhận"
            value={summary.tokenSummaryLabel}
            sublabel="Hạn mức đo theo cửa sổ 5h / 7d"
            testId="usage-token-total"
          />
          <SummaryStatistic
            label="Chi phí / Tiết kiệm Cache"
            value={summary.costLabel}
            sublabel={summary.cacheSavingsLabel}
            testId="usage-cost-total"
          />
        </dl>
      </section>

      <section aria-labelledby="usage-breakdown" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="usage-breakdown" className="text-control font-medium text-foreground">
            Phân bổ chi tiết
          </h2>
          <div role="group" aria-label="Nhóm phân bổ" className="flex items-center gap-1">
            {(
              [
                { value: 'project', label: 'Dự án' },
                { value: 'provider', label: 'Nhà cung cấp' },
                { value: 'day', label: 'Theo ngày' },
              ] as const
            ).map((groupOption) => (
              <Button
                key={groupOption.value}
                type="button"
                size="sm"
                variant="ghost"
                aria-pressed={breakdownGroup === groupOption.value}
                onClick={() => {
                  setBreakdownGroup(groupOption.value);
                  setShowAllRows(false);
                }}
              >
                {groupOption.label}
              </Button>
            ))}
          </div>
        </div>

        {visibleRows.length === 0 ? (
          <p className="py-6 text-xs text-muted-foreground">Chưa có dữ liệu phân bổ trong bộ lọc hiện tại.</p>
        ) : (
          <table className="w-full table-fixed border-collapse text-control" data-testid="usage-breakdown-table">
            <thead>
              <tr className="text-start text-xs text-muted-foreground">
                <th scope="col" className="w-8 py-2 text-start font-normal" aria-hidden="true" />
                <th scope="col" className="py-2 text-start font-normal">
                  {breakdownGroup === 'project'
                    ? 'Dự án'
                    : breakdownGroup === 'provider'
                      ? 'Nhà cung cấp'
                      : 'Ngày'}
                </th>
                <th scope="col" className="w-24 py-2 text-end font-normal">
                  {breakdownGroup === 'provider' ? 'Tài khoản' : 'Phiên'}
                </th>
                <th scope="col" className="w-28 py-2 text-end font-normal">
                  {breakdownGroup === 'provider'
                    ? 'Hoạt động'
                    : breakdownGroup === 'day'
                      ? 'Hoàn tất'
                      : 'Làn'}
                </th>
                <th scope="col" className="w-36 py-2 ps-6 text-end font-normal">
                  Tỷ trọng
                </th>
              </tr>
            </thead>
            <tbody className="tabular-nums">
              {visibleRows.map((row, index) => (
                <tr key={row.key} className="border-t border-border/60">
                  <td className="py-2.5 text-xs text-muted-foreground">{index + 1}</td>
                  <td className="truncate py-2.5 text-foreground">{row.label}</td>
                  <td className="py-2.5 text-end text-foreground">{row.sessions}</td>
                  <td className="py-2.5 text-end text-muted-foreground">{row.lanes}</td>
                  <td className="py-2.5 ps-6 text-muted-foreground">
                    <span className="flex items-center justify-end gap-2">
                      <ShareBar fraction={row.sharePercent / 100} tone={row.tone} className="w-14" />
                      <span className="w-12 text-end">{row.sharePercent}%</span>
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        {breakdownRows.length > BREAKDOWN_ROW_LIMIT ? (
          <Button
            type="button"
            variant="quiet"
            size="sm"
            className="self-start"
            aria-expanded={showAllRows}
            onClick={() => setShowAllRows((previous) => !previous)}
          >
            {showAllRows ? 'Thu gọn' : `Xem thêm (${breakdownRows.length - BREAKDOWN_ROW_LIMIT})`}
          </Button>
        ) : null}
      </section>
    </div>
  );
}

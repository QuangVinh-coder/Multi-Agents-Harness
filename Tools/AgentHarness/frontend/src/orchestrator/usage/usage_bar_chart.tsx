/**
 * Biểu đồ cột chồng bằng div + Radix Tooltip chuyển thể từ Orchestrator
 * (`frontend/src/renderer/components/usage/UsageChart.tsx`, Apache-2.0, commit 3bb5062).
 * Thay đổi: bỏ i18next và OpenAPI types, dùng relative import và chuẩn đặt tên BR-026.
 */
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip.tsx';
import { niceScale } from './usage_scale.ts';

export interface UsageBarSegment {
  key: string;
  label: string;
  color: string;
}

export interface UsageBarChartSeries {
  periods: string[];
  segments: UsageBarSegment[];
  values: number[][];
}

export interface UsageBarChartProperties {
  series: UsageBarChartSeries;
  formatValue: (value: number) => string;
  formatPeriod: (period: string) => string;
  formatPeriodLong: (period: string) => string;
  label: string;
  emptyMessage?: string;
  totalLabel?: string;
}

const CHART_HEIGHT = 200;
const MAX_AXIS_LABELS = 7;

/** Vẽ biểu đồ cột chồng theo từng ngày với trục tung tự chia mốc và tooltip chi tiết. */
export function UsageBarChart({
  series,
  formatValue,
  formatPeriod,
  formatPeriodLong,
  label,
  emptyMessage = 'Chưa có dữ liệu trong khoảng thời gian đã chọn.',
  totalLabel = 'Tổng',
}: UsageBarChartProperties) {
  const totals = series.values.map((periodValues) =>
    periodValues.reduce((accumulator, entryValue) => accumulator + entryValue, 0),
  );
  const grandTotal = totals.reduce((accumulator, entryValue) => accumulator + entryValue, 0);

  if (series.periods.length === 0 || grandTotal === 0) {
    return (
      <p
        className="rounded-md border border-dashed border-border/60 py-12 text-center text-xs text-muted-foreground"
        data-testid="usage-chart-empty"
      >
        {emptyMessage}
      </p>
    );
  }

  const { maximum, ticks } = niceScale(Math.max(0, ...totals));
  const labelEvery = Math.max(1, Math.ceil(series.periods.length / MAX_AXIS_LABELS));

  return (
    <figure aria-label={label} className="m-0 flex flex-col gap-2">
      <div className="flex gap-3">
        <div
          className="relative w-14 shrink-0 text-end text-2xs tabular-nums text-muted-foreground"
          style={{ height: CHART_HEIGHT }}
          aria-hidden="true"
        >
          {ticks.map((tick) => (
            <span
              key={tick}
              className="absolute end-0"
              style={{ bottom: `${(tick / maximum) * 100}%`, transform: 'translateY(50%)' }}
            >
              {formatValue(tick)}
            </span>
          ))}
        </div>
        <div className="relative min-w-0 flex-1" style={{ height: CHART_HEIGHT }}>
          {ticks.map((tick) => (
            <div
              key={tick}
              aria-hidden="true"
              className="absolute inset-x-0 border-t border-border/60"
              style={{ bottom: `${(tick / maximum) * 100}%` }}
            />
          ))}
          <div className="absolute inset-0 flex items-end gap-px">
            {series.periods.map((period, periodIndex) => {
              const total = totals[periodIndex] ?? 0;
              const periodValues = series.values[periodIndex] ?? [];
              const barHeightPercentage = maximum > 0 ? (total / maximum) * 100 : 0;

              return (
                <Tooltip key={period}>
                  <TooltipTrigger asChild>
                    <div
                      tabIndex={0}
                      aria-label={`${formatPeriodLong(period)}: ${formatValue(total)}`}
                      className="group flex h-full min-w-0 flex-1 flex-col justify-end rounded-sm outline-none hover:bg-foreground/5 focus-visible:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    >
                      <div
                        className="flex flex-col-reverse overflow-hidden rounded-t-sm"
                        style={{ height: `${barHeightPercentage}%` }}
                      >
                        {periodValues.map((segmentValue, segmentIndex) => {
                          const segment = series.segments[segmentIndex];
                          if (!segment || segmentValue <= 0 || total <= 0) return null;
                          return (
                            <div
                              key={segment.key}
                              style={{
                                height: `${(segmentValue / total) * 100}%`,
                                backgroundColor: segment.color,
                              }}
                            />
                          );
                        })}
                      </div>
                    </div>
                  </TooltipTrigger>
                  <TooltipContent side="top" className="flex flex-col gap-1 tabular-nums">
                    <span className="font-medium">{formatPeriodLong(period)}</span>
                    {series.segments.map((segment, segmentIndex) => (
                      <span key={segment.key} className="flex items-center justify-between gap-4">
                        <span className="inline-flex items-center gap-1.5">
                          <span
                            aria-hidden="true"
                            className="size-2 rounded-full"
                            style={{ backgroundColor: segment.color }}
                          />
                          {segment.label}
                        </span>
                        <span>{formatValue(periodValues[segmentIndex] ?? 0)}</span>
                      </span>
                    ))}
                    {series.segments.length > 1 ? (
                      <span className="flex justify-between gap-4 border-t border-border/60 pt-1">
                        <span>{totalLabel}</span>
                        <span>{formatValue(total)}</span>
                      </span>
                    ) : null}
                  </TooltipContent>
                </Tooltip>
              );
            })}
          </div>
        </div>
      </div>

      <div className="flex gap-3" aria-hidden="true">
        <div className="w-14 shrink-0" />
        <div className="flex min-w-0 flex-1 gap-px text-2xs tabular-nums text-muted-foreground">
          {series.periods.map((period, index) => (
            <span key={period} className="min-w-0 flex-1 overflow-visible whitespace-nowrap text-center">
              {index % labelEvery === 0 || index === series.periods.length - 1 ? formatPeriod(period) : ''}
            </span>
          ))}
        </div>
      </div>

      {series.segments.length > 1 ? (
        <ul className="flex flex-wrap gap-x-4 gap-y-1 ps-[4.25rem] text-xs text-muted-foreground">
          {series.segments.map((segment) => (
            <li key={segment.key} className="inline-flex items-center gap-1.5">
              <span
                aria-hidden="true"
                className="size-2 rounded-xs"
                style={{ backgroundColor: segment.color }}
              />
              {segment.label}
            </li>
          ))}
        </ul>
      ) : null}
    </figure>
  );
}

/**
 * Trang Usage và Hạn mức nối các component Orchestrator đã port với dữ liệu thật của Multi-Agents-Harness.
 * Giữ nguyên chữ ký UsageDashboardProperties và các data-testid để tương thích shell và bộ kiểm tra hợp đồng.
 */
import { useEffect, useMemo, useState } from 'react';
import type { AccountProfile } from '../contracts/account_usage.ts';
import type { WorkspaceLane, WorkspaceProject, WorkspaceTask } from '../contracts/workspace_state.ts';
import { EditorialIcon } from '../orchestrator/icons/editorial_icons.tsx';
import { cn } from '../orchestrator/shared_utilities.ts';
import { Button } from '../orchestrator/ui/button.tsx';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '../orchestrator/ui/tooltip.tsx';
import { UsageLimitsView } from '../orchestrator/usage/usage_limits_view.tsx';
import { UsageSpendView } from '../orchestrator/usage/usage_spend_view.tsx';
import { buildUsageDashboardSummary, type UsageRangeFilter } from './usage_metrics.ts';

export interface UsageDashboardProperties {
  tasks: WorkspaceTask[];
  lanes: WorkspaceLane[];
  profiles: AccountProfile[];
  projects: WorkspaceProject[];
  activeProjectPath: string | null;
  onRefreshAccounts: () => Promise<void>;
}

type UsageViewTab = 'spend' | 'limits';

/** Cập nhật đồng hồ hiện tại theo chu kỳ để bộ đếm ngược hạn mức luôn chính xác. */
function useCurrentClock(intervalMilliseconds: number): Date {
  const [currentClock, setCurrentClock] = useState(() => new Date());
  useEffect(() => {
    const timerIdentifier = window.setInterval(() => setCurrentClock(new Date()), intervalMilliseconds);
    return () => window.clearInterval(timerIdentifier);
  }, [intervalMilliseconds]);
  return currentClock;
}

/** Trang thống kê phiên chạy, làn và hạn mức đa nhà cung cấp theo cấu trúc UsageView của Orchestrator. */
export function UsageDashboard({
  tasks,
  lanes,
  profiles,
  projects,
  activeProjectPath,
  onRefreshAccounts,
}: UsageDashboardProperties) {
  const [activeTab, setActiveTab] = useState<UsageViewTab>('spend');
  const [rangeFilter, setRangeFilter] = useState<UsageRangeFilter>('7d');
  const [projectPathFilter, setProjectPathFilter] = useState<string>(activeProjectPath ?? 'all');
  const [providerFilter, setProviderFilter] = useState<string>('all');
  const [refreshing, setRefreshing] = useState(false);
  const currentClock = useCurrentClock(30_000);

  const summary = useMemo(
    () =>
      buildUsageDashboardSummary({
        tasks,
        lanes,
        profiles,
        projects,
        rangeFilter,
        projectPathFilter,
        providerFilter,
      }),
    [lanes, profiles, projectPathFilter, projects, providerFilter, rangeFilter, tasks],
  );

  /** Làm mới hạn mức từ backend cho các tài khoản đang bật. */
  async function handleRefreshQuota() {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await onRefreshAccounts();
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <TooltipProvider>
      <section
        className="flex min-h-0 flex-1 flex-col bg-background text-foreground"
        data-testid="usage-dashboard"
        aria-label="Thống kê sử dụng và hạn mức"
      >
        <div className="shrink-0 border-b border-border/60">
          <div className="mx-auto flex w-full max-w-6xl flex-col gap-3 px-6 py-3">
            <header className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <EditorialIcon iconKey="Gauge" className="size-icon-md text-muted-foreground" />
                <h2 className="text-heading-sm font-medium text-foreground">Usage &amp; Hạn mức</h2>
                <span className="text-xs text-muted-foreground">({summary.timezoneName})</span>
              </div>
              <p className="text-xs text-muted-foreground">
                Chi phí và tổng token lịch sử chỉ hiện khi CLI cung cấp nguồn
              </p>
            </header>

            <div className="flex min-h-control-md flex-wrap items-center gap-2">
              <div role="group" aria-label="Chế độ xem Usage" className="flex min-w-0 items-center gap-1">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-pressed={activeTab === 'spend'}
                  data-testid="usage-tab-spend"
                  onClick={() => setActiveTab('spend')}
                >
                  Phiên &amp; Phân bổ
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-pressed={activeTab === 'limits'}
                  data-testid="usage-tab-limits"
                  onClick={() => setActiveTab('limits')}
                >
                  Hạn mức (5h / 7d)
                </Button>
              </div>

              <div className="ms-auto flex flex-wrap items-center gap-1.5">
                {activeTab === 'spend' ? (
                  <>
                    <select
                      aria-label="Khoảng thời gian"
                      data-testid="usage-range-filter"
                      className="h-control-md rounded-(--radius-control) border border-border bg-background px-2 py-0 text-xs leading-normal text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      value={rangeFilter}
                      onChange={(event) => setRangeFilter(event.currentTarget.value as UsageRangeFilter)}
                    >
                      <option value="1d">24 giờ qua</option>
                      <option value="7d">7 ngày qua</option>
                      <option value="30d">30 ngày qua</option>
                      <option value="90d">90 ngày qua</option>
                      <option value="all">Tất cả thời gian</option>
                    </select>
                    <select
                      aria-label="Lọc theo dự án"
                      data-testid="usage-project-filter"
                      className="h-control-md max-w-48 rounded-(--radius-control) border border-border bg-background px-2 py-0 text-xs leading-normal text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      value={projectPathFilter}
                      onChange={(event) => setProjectPathFilter(event.currentTarget.value)}
                    >
                      <option value="all">Tất cả dự án</option>
                      {projects.map((project) => (
                        <option key={project.projectPath} value={project.projectPath}>
                          {project.projectName ?? project.displayName ?? project.projectPath}
                        </option>
                      ))}
                    </select>
                  </>
                ) : null}

                <select
                  aria-label="Lọc theo nhà cung cấp"
                  data-testid="usage-provider-filter"
                  className="h-control-md rounded-(--radius-control) border border-border bg-background px-2 py-0 text-xs leading-normal text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  value={providerFilter}
                  onChange={(event) => setProviderFilter(event.currentTarget.value)}
                >
                  <option value="all">Tất cả nhà cung cấp</option>
                  <option value="codex">Codex</option>
                  <option value="antigravity">Antigravity</option>
                </select>

                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      variant="quiet"
                      size="sm"
                      disabled={refreshing}
                      data-testid="usage-refresh-quota"
                      onClick={() => {
                        void handleRefreshQuota();
                      }}
                    >
                      <EditorialIcon
                        iconKey="RefreshCw"
                        className={cn('size-icon-sm', refreshing && 'animate-spin motion-reduce:animate-none')}
                      />
                      <span>{refreshing ? 'Đang cập nhật...' : 'Làm mới hạn mức'}</span>
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="bottom">Cập nhật số liệu hạn mức từ backend</TooltipContent>
                </Tooltip>
              </div>
            </div>
          </div>
        </div>

        <main className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-6xl px-6 pt-5 pb-6">
            {activeTab === 'spend' ? (
              <UsageSpendView summary={summary} />
            ) : (
              <UsageLimitsView
                snapshots={summary.quotaSnapshots}
                now={currentClock}
                refreshing={refreshing}
                onRefresh={() => {
                  void handleRefreshQuota();
                }}
              />
            )}
          </div>
        </main>
      </section>
    </TooltipProvider>
  );
}

/** Tổng hợp chỉ số phiên, làn và hạn mức từ dữ liệu thật của Harness để vẽ Usage Dashboard. */
import { readQuotaWindow, type AccountProfile } from '../contracts/account_usage.ts';
import type { WorkspaceLane, WorkspaceProject, WorkspaceTask } from '../contracts/workspace_state.ts';

export type UsageRangeFilter = '1d' | '7d' | '30d' | '90d' | 'all';

const RANGE_DAY_COUNTS: Record<Exclude<UsageRangeFilter, 'all'>, number> = {
  '1d': 1,
  '7d': 7,
  '30d': 30,
  '90d': 90,
};

export interface UsageDailyPoint {
  dateKey: string;
  label: string;
  completedSessions: number;
  activeSessions: number;
  totalSessions: number;
}

export interface UsageBreakdownRow {
  groupKey: string;
  label: string;
  sessions: number;
  lanes: number;
  sharePercent: number;
}

export interface UsageQuotaSnapshot {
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

export interface UsageDashboardSummary {
  totalSessions: number;
  totalLanes: number;
  completedSessions: number;
  activeProfilesCount: number;
  dailySeries: UsageDailyPoint[];
  projectBreakdown: UsageBreakdownRow[];
  providerBreakdown: UsageBreakdownRow[];
  quotaSnapshots: UsageQuotaSnapshot[];
  costLabel: string;
  cacheSavingsLabel: string;
  tokenSummaryLabel: string;
  timezoneName: string;
}

/** Chuyển mốc thời gian ISO sang khóa ngày YYYY-MM-DD theo múi giờ địa phương. */
export function toLocalDateKey(timestamp: string | undefined): string | null {
  if (!timestamp) return null;
  const parsed = Date.parse(timestamp);
  if (!Number.isFinite(parsed)) return null;
  const date = new Date(parsed);
  const year = String(date.getFullYear());
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** Kiểm tra một task có nằm trong khoảng ngày lọc tính từ referenceDate hay không. */
function isWithinRange(createdAt: string | undefined, rangeFilter: UsageRangeFilter, referenceDate: Date): boolean {
  if (rangeFilter === 'all') return true;
  if (!createdAt) return false;
  const parsed = Date.parse(createdAt);
  if (!Number.isFinite(parsed)) return false;
  const days = RANGE_DAY_COUNTS[rangeFilter];
  const endOfDay = new Date(referenceDate);
  endOfDay.setHours(23, 59, 59, 999);
  const startOfRange = new Date(endOfDay);
  startOfRange.setDate(startOfRange.getDate() - (days - 1));
  startOfRange.setHours(0, 0, 0, 0);
  return parsed >= startOfRange.getTime() && parsed <= endOfDay.getTime();
}

/** Xác định tên hiển thị gọn của dự án từ danh sách projects hoặc đường dẫn. */
function resolveProjectLabel(projectPath: string | null | undefined, projects: WorkspaceProject[]): string {
  if (!projectPath) return 'Chưa gắn dự án';
  const matched = projects.find((project) => project.projectPath === projectPath);
  if (matched?.projectName) return matched.projectName;
  if (matched?.displayName) return matched.displayName;
  const segments = projectPath.split(/[\\/]/).filter(Boolean);
  return segments.at(-1) ?? projectPath;
}

/** Kiểm tra task có được xem là đã hoàn tất/tích hợp trên tổng hợp hay không. */
function isCompletedTask(task: WorkspaceTask, taskLanes: WorkspaceLane[]): boolean {
  const status = (task.status ?? '').trim().toUpperCase();
  if (['COMPLETED', 'INTEGRATED', 'COMMITTED', 'CTO_APPROVED'].includes(status)) return true;
  return taskLanes.length > 0 && taskLanes.every((lane) =>
    ['COMPLETED', 'INTEGRATED', 'COMMITTED', 'CTO_APPROVED'].includes((lane.status ?? '').trim().toUpperCase()),
  );
}

interface BuildUsageSummaryOptions {
  tasks: WorkspaceTask[];
  lanes: WorkspaceLane[];
  profiles: AccountProfile[];
  projects: WorkspaceProject[];
  rangeFilter: UsageRangeFilter;
  projectPathFilter: string;
  providerFilter: string;
  referenceDate?: Date;
}

/** Tính toàn bộ số liệu biểu đồ, hạn mức và breakdown với nguồn dữ liệu thật. */
export function buildUsageDashboardSummary({
  tasks,
  lanes,
  profiles,
  projects,
  rangeFilter,
  projectPathFilter,
  providerFilter,
  referenceDate = new Date(),
}: BuildUsageSummaryOptions): UsageDashboardSummary {
  const filteredTasks = tasks.filter((task) => {
    if (projectPathFilter !== 'all' && task.projectPath !== projectPathFilter) return false;
    return isWithinRange(task.createdAt, rangeFilter, referenceDate);
  });

  const taskIdentifierSet = new Set(filteredTasks.map((task) => task.taskId));
  const filteredLanes = lanes.filter((lane) => taskIdentifierSet.has(lane.taskId));

  const dailyBuckets = new Map<string, { completedSessions: number; activeSessions: number }>();
  if (rangeFilter !== 'all') {
    const dayCount = RANGE_DAY_COUNTS[rangeFilter];
    for (let offset = dayCount - 1; offset >= 0; offset -= 1) {
      const day = new Date(referenceDate);
      day.setDate(day.getDate() - offset);
      const year = String(day.getFullYear());
      const month = String(day.getMonth() + 1).padStart(2, '0');
      const dateNumber = String(day.getDate()).padStart(2, '0');
      dailyBuckets.set(`${year}-${month}-${dateNumber}`, { completedSessions: 0, activeSessions: 0 });
    }
  }

  let completedSessions = 0;
  const projectCounts = new Map<string, { label: string; sessions: number; lanes: number }>();

  for (const task of filteredTasks) {
    const taskLanes = filteredLanes.filter((lane) => lane.taskId === task.taskId);
    const completed = isCompletedTask(task, taskLanes);
    if (completed) completedSessions += 1;

    const dateKey = toLocalDateKey(task.createdAt) ?? 'unknown';
    const currentBucket = dailyBuckets.get(dateKey) ?? { completedSessions: 0, activeSessions: 0 };
    if (completed) currentBucket.completedSessions += 1;
    else currentBucket.activeSessions += 1;
    dailyBuckets.set(dateKey, currentBucket);

    const projectKey = task.projectPath ?? '__unassigned__';
    const existingProject = projectCounts.get(projectKey) ?? {
      label: resolveProjectLabel(task.projectPath, projects),
      sessions: 0,
      lanes: 0,
    };
    existingProject.sessions += 1;
    existingProject.lanes += taskLanes.length;
    projectCounts.set(projectKey, existingProject);
  }

  const dailySeries: UsageDailyPoint[] = [...dailyBuckets.entries()]
    .sort(([leftKey], [rightKey]) => leftKey.localeCompare(rightKey))
    .map(([dateKey, bucket]) => ({
      dateKey,
      label: dateKey === 'unknown' ? 'Không rõ' : dateKey.slice(5),
      completedSessions: bucket.completedSessions,
      activeSessions: bucket.activeSessions,
      totalSessions: bucket.completedSessions + bucket.activeSessions,
    }));

  const totalSessions = filteredTasks.length;
  const projectBreakdown: UsageBreakdownRow[] = [...projectCounts.entries()]
    .map(([groupKey, entry]) => ({
      groupKey,
      label: entry.label,
      sessions: entry.sessions,
      lanes: entry.lanes,
      sharePercent: totalSessions > 0 ? Math.round((entry.sessions / totalSessions) * 1000) / 10 : 0,
    }))
    .sort((left, right) => right.sessions - left.sessions);

  const filteredProfiles = profiles.filter((profile) =>
    providerFilter === 'all' || profile.provider === providerFilter,
  );

  const providerCounts = new Map<string, { label: string; profiles: number; active: number }>();
  for (const profile of filteredProfiles) {
    const label = profile.provider === 'codex'
      ? 'Codex'
      : profile.provider === 'antigravity'
        ? 'Antigravity'
        : profile.provider;
    const entry = providerCounts.get(profile.provider) ?? { label, profiles: 0, active: 0 };
    entry.profiles += 1;
    if (profile.status === 'ACTIVE') entry.active += 1;
    providerCounts.set(profile.provider, entry);
  }

  const totalProviderProfiles = filteredProfiles.length;
  const providerBreakdown: UsageBreakdownRow[] = [...providerCounts.entries()].map(([groupKey, entry]) => ({
    groupKey,
    label: entry.label,
    sessions: entry.profiles,
    lanes: entry.active,
    sharePercent: totalProviderProfiles > 0 ? Math.round((entry.profiles / totalProviderProfiles) * 1000) / 10 : 0,
  }));

  const quotaSnapshots: UsageQuotaSnapshot[] = filteredProfiles.map((profile) => {
    const fiveHour = readQuotaWindow(profile.windows?.['5h']);
    const sevenDay = readQuotaWindow(profile.windows?.['7d']);
    return {
      profileId: profile.profileId,
      displayLabel: profile.displayLabel ?? profile.nickname ?? profile.profileId,
      provider: profile.provider,
      status: profile.status ?? 'UNKNOWN',
      quotaStatus: profile.quotaStatus ?? 'QUOTA_OK',
      fiveHourRemaining: fiveHour ? fiveHour.remainingPercentage : null,
      fiveHourResetAtUtc: fiveHour ? fiveHour.resetAtUtc : null,
      sevenDayRemaining: sevenDay ? sevenDay.remainingPercentage : null,
      sevenDayResetAtUtc: sevenDay ? sevenDay.resetAtUtc : null,
      observedAtUtc: profile.updatedAtUtc ?? null,
    };
  });

  return {
    totalSessions,
    totalLanes: filteredLanes.length,
    completedSessions,
    activeProfilesCount: filteredProfiles.filter((profile) => profile.status === 'ACTIVE').length,
    dailySeries,
    projectBreakdown,
    providerBreakdown,
    quotaSnapshots,
    costLabel: 'Chưa có số liệu',
    cacheSavingsLabel: 'Chưa có số liệu',
    tokenSummaryLabel: 'Chưa có số liệu',
    timezoneName: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Local',
  };
}

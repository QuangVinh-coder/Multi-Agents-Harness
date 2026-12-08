/** Kiểm tra hợp đồng Usage Dashboard, thang chia niceScale, nhịp hạn mức 5h/7d và đối chiếu tổng số liệu. */
import assert from 'node:assert/strict';
import fileSystem from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import {
  clampPercentage,
  computeLimitWindowPace,
  formatCountdown,
  niceScale,
  usedTone,
} from '../frontend/src/orchestrator/usage/usage_scale.ts';
import { buildUsageDashboardSummary, toLocalDateKey } from '../frontend/src/panels/usage_metrics.ts';

test('niceScale tính mốc trục tung hợp lệ cho giá trị 0, âm, lẻ và lớn', () => {
  assert.deepEqual(niceScale(0), { maximum: 1, ticks: [0, 1] });
  assert.deepEqual(niceScale(-5), { maximum: 1, ticks: [0, 1] });
  assert.deepEqual(niceScale(Number.NaN), { maximum: 1, ticks: [0, 1] });

  const smallScale = niceScale(7);
  assert.ok(smallScale.maximum >= 7);
  assert.equal(smallScale.ticks[0], 0);
  assert.equal(smallScale.ticks.at(-1), smallScale.maximum);

  const largeScale = niceScale(183);
  assert.ok(largeScale.maximum >= 183);
  assert.equal(largeScale.ticks[0], 0);
  assert.equal(largeScale.ticks.at(-1), largeScale.maximum);
  for (let index = 1; index < largeScale.ticks.length; index += 1) {
    assert.ok((largeScale.ticks[index] ?? 0) > (largeScale.ticks[index - 1] ?? 0));
  }
});

test('usage_scale tính đúng đếm ngược, ngưỡng cảnh báo và nhịp tiêu thụ cửa sổ 5h/7d', () => {
  const now = new Date('2026-12-08T10:00:00.000Z');
  assert.equal(formatCountdown('2026-12-08T10:45:00.000Z', now), '45m');
  assert.equal(formatCountdown('2026-12-08T12:15:00.000Z', now), '2h 15m');
  assert.equal(formatCountdown('2026-12-10T13:00:00.000Z', now), '2d 3h');
  assert.equal(formatCountdown('2026-12-08T09:00:00.000Z', now), null);
  assert.equal(formatCountdown(null, now), null);

  assert.equal(clampPercentage(-10), 0);
  assert.equal(clampPercentage(125), 100);
  assert.equal(usedTone(50), null);
  assert.equal(usedTone(75), 'bg-warning');
  assert.equal(usedTone(100), 'bg-error');

  // Cửa sổ 5h (300 phút): reset lúc 13:00Z, tức bắt đầu lúc 08:00Z. Lúc 10:00Z (đã trôi 2h/5h) dùng 60% -> dự kiến cạn trước reset.
  const paceRunsOut = computeLimitWindowPace(40, '2026-12-08T13:00:00.000Z', '2026-12-08T10:00:00.000Z', 300);
  assert.ok(paceRunsOut);
  assert.equal(paceRunsOut.atReset, 100);
  assert.ok(paceRunsOut.runsOutAt instanceof Date);

  // Thiếu dữ liệu remaining hoặc resetAtUtc trả về null an toàn.
  assert.equal(computeLimitWindowPace(null, '2026-12-08T13:00:00.000Z', '2026-12-08T10:00:00.000Z', 300), null);
  assert.equal(computeLimitWindowPace(80, null, '2026-12-08T10:00:00.000Z', 300), null);
});

test('buildUsageDashboardSummary khớp tổng biểu đồ, bảng phân bổ và xử lý ngày trống / thiếu quota', () => {
  const referenceDate = new Date('2026-12-08T12:00:00.000Z');
  const tasks = [
    { taskId: 'task-1', title: 'Tạo shell', projectPath: 'D:\\Alpha', status: 'COMPLETED', createdAt: '2026-12-08T09:00:00.000Z' },
    { taskId: 'task-2', title: 'Sửa chart', projectPath: 'D:\\Alpha', status: 'CREATED', createdAt: '2026-12-08T08:00:00.000Z' },
    { taskId: 'task-3', title: 'Kiểm định', projectPath: 'D:\\Beta', status: 'INTEGRATED', createdAt: '2026-11-20T08:00:00.000Z' },
    { taskId: 'task-4', title: 'Lịch sử xa', projectPath: 'D:\\Beta', status: 'CREATED', createdAt: '2026-09-25T08:00:00.000Z' },
  ];
  const lanes = [
    { laneId: 'lane-1', taskId: 'task-1', role: 'EXECUTOR', status: 'COMPLETED' },
    { laneId: 'lane-2', taskId: 'task-1', role: 'TESTER', status: 'CTO_APPROVED' },
    { laneId: 'lane-3', taskId: 'task-2', role: 'EXECUTOR', status: 'RUNNING' },
    { laneId: 'lane-4', taskId: 'task-3', role: 'EXECUTOR', status: 'INTEGRATED' },
  ];
  const profiles = [
    {
      profileId: 'codex-main',
      provider: 'codex',
      displayLabel: 'Codex Chính',
      status: 'ACTIVE',
      quotaStatus: 'QUOTA_OK',
      updatedAtUtc: '2026-12-08T11:50:00.000Z',
      windows: {
        '5h': { remainingPct: 82, resetAtUtc: '2026-12-08T15:00:00.000Z' },
      },
    },
    {
      profileId: 'agy-empty',
      provider: 'antigravity',
      displayLabel: 'Antigravity Chưa Đo',
      status: 'ACTIVE',
      quotaStatus: 'QUOTA_OK',
      windows: {},
    },
  ];
  const projects = [
    { projectPath: 'D:\\Alpha', projectName: 'Alpha' },
    { projectPath: 'D:\\Beta', projectName: 'Beta' },
  ];

  // Kiểm lọc 1d, 7d, 30d, 90d, all
  const summary1d = buildUsageDashboardSummary({
    tasks,
    lanes,
    profiles,
    projects,
    rangeFilter: '1d',
    projectPathFilter: 'all',
    providerFilter: 'all',
    referenceDate,
  });
  assert.equal(summary1d.dailySeries.length, 1);
  assert.equal(summary1d.totalSessions, 2);
  assert.equal(summary1d.completedSessions, 1);
  assert.equal(summary1d.totalLanes, 3);
  assert.equal(summary1d.dailySeries.reduce((accumulator, point) => accumulator + point.totalSessions, 0), summary1d.totalSessions);

  const summary90d = buildUsageDashboardSummary({
    tasks,
    lanes,
    profiles,
    projects,
    rangeFilter: '90d',
    projectPathFilter: 'all',
    providerFilter: 'all',
    referenceDate,
  });
  assert.equal(summary90d.dailySeries.length, 90);
  assert.equal(summary90d.totalSessions, 4);
  assert.equal(summary90d.dailySeries.reduce((accumulator, point) => accumulator + point.totalSessions, 0), 4);
  assert.equal(
    summary90d.projectBreakdown.reduce((accumulator, row) => accumulator + row.sessions, 0),
    summary90d.totalSessions,
  );
  assert.equal(
    summary90d.projectBreakdown.reduce((accumulator, row) => accumulator + row.lanes, 0),
    summary90d.totalLanes,
  );

  // Kiểm thiếu cửa sổ quota vẫn trả null trung thực
  const codexSnapshot = summary90d.quotaSnapshots.find((entry) => entry.profileId === 'codex-main');
  const agySnapshot = summary90d.quotaSnapshots.find((entry) => entry.profileId === 'agy-empty');
  assert.equal(codexSnapshot?.fiveHourRemaining, 82);
  assert.equal(codexSnapshot?.sevenDayRemaining, null);
  assert.equal(agySnapshot?.fiveHourRemaining, null);
  assert.equal(agySnapshot?.sevenDayRemaining, null);

  // Kiểm bộ lọc dự án trống
  const emptyProjectSummary = buildUsageDashboardSummary({
    tasks,
    lanes,
    profiles,
    projects,
    rangeFilter: '7d',
    projectPathFilter: 'D:\\NonExistent',
    providerFilter: 'all',
    referenceDate,
  });
  assert.equal(emptyProjectSummary.totalSessions, 0);
  assert.equal(emptyProjectSummary.dailySeries.length, 7);
  assert.equal(emptyProjectSummary.dailySeries.reduce((accumulator, point) => accumulator + point.totalSessions, 0), 0);
  assert.equal(emptyProjectSummary.projectBreakdown.length, 0);
  assert.equal(emptyProjectSummary.costLabel, 'Chưa có số liệu');
  assert.equal(emptyProjectSummary.tokenSummaryLabel, 'Chưa có số liệu');
  assert.equal(emptyProjectSummary.cacheSavingsLabel, 'Chưa có số liệu');
  assert.equal(toLocalDateKey('invalid-date'), null);
});

test('Các tệp Usage đã port tuân thủ ghi nguồn Apache-2.0, import tương đối và chữ ký UsageDashboard', () => {
  const frontendRoot = path.resolve('Tools/AgentHarness/frontend/src');
  const portedFiles = [
    'orchestrator/usage/usage_scale.ts',
    'orchestrator/usage/usage_bar_chart.tsx',
    'orchestrator/usage/usage_limits_view.tsx',
    'orchestrator/usage/usage_spend_view.tsx',
  ];

  for (const relativePath of portedFiles) {
    const content = fileSystem.readFileSync(path.join(frontendRoot, relativePath), 'utf8');
    assert.match(content, /Apache-2\.0/, `${relativePath} thiếu thông báo Apache-2.0`);
    assert.match(content, /3bb5062/, `${relativePath} thiếu mã commit nguồn 3bb5062`);
    assert.doesNotMatch(content, /@orchestrator\//, `${relativePath} không được dùng alias @orchestrator`);
    assert.ok(content.split('\n').length < 500, `${relativePath} vượt quá giới hạn 500 dòng`);
  }

  const dashboardContent = fileSystem.readFileSync(path.join(frontendRoot, 'panels/usage_dashboard.tsx'), 'utf8');
  assert.match(dashboardContent, /export interface UsageDashboardProperties/);
  assert.match(dashboardContent, /data-testid="usage-dashboard"/);
  assert.match(dashboardContent, /data-testid="usage-range-filter"/);
  assert.match(dashboardContent, /data-testid="usage-project-filter"/);
  assert.match(dashboardContent, /data-testid="usage-provider-filter"/);
  assert.match(dashboardContent, /data-testid="usage-refresh-quota"/);
  assert.doesNotMatch(dashboardContent, /@orchestrator\//);
});

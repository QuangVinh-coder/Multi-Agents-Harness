/** Kiểm bảng phân loại 4 cột Kanban, độ ưu tiên xung đột và đối chiếu số liệu Usage Dashboard. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildKanbanColumns, classifyKanbanTask } from '../frontend/src/panels/kanban_board_model.ts';
import { buildUsageDashboardSummary } from '../frontend/src/panels/usage_metrics.ts';

test('Phân loại Kanban ưu tiên Cần bạn > Sẵn sàng tích hợp > Đang duyệt > Đang làm', () => {
  const readyTask = { taskId: 'task-ready', title: 'Sẵn sàng gộp', status: 'IN_PROGRESS' };
  const approvalCard = classifyKanbanTask(
    readyTask,
    [{ laneId: 'lane-1', taskId: 'task-ready', role: 'EXECUTOR', status: 'CTO_APPROVED' }],
    [],
    [{ identifier: 'task-ready', kind: 'GRANT', title: 'Chờ duyệt quyền', description: 'Cần xác nhận' }],
    false,
  );
  assert.equal(approvalCard.column, 'needs_you');
  assert.equal(approvalCard.hasPendingApproval, true);
  assert.equal(approvalCard.attentionReason, 'Chờ duyệt quyền');

  const quotaCard = classifyKanbanTask(
    { taskId: 'task-quota', title: 'Chờ hồi quota', status: 'CREATED' },
    [{ laneId: 'lane-2', taskId: 'task-quota', role: 'EXECUTOR', status: 'WAIT_RESOURCE' }],
    [],
    [],
    false,
  );
  assert.equal(quotaCard.column, 'needs_you');
  assert.equal(quotaCard.statusLabel, 'Chờ hạn mức');
  assert.ok(quotaCard.quotaResetHint);

  const readyCard = classifyKanbanTask(
    readyTask,
    [{ laneId: 'lane-3', taskId: 'task-ready', role: 'EXECUTOR', status: 'CTO_APPROVED' }],
    [],
    [],
    false,
  );
  assert.equal(readyCard.column, 'ready_to_merge');

  const reviewCard = classifyKanbanTask(
    { taskId: 'task-review', title: 'Đang kiểm định', status: 'CREATED' },
    [{ laneId: 'lane-4', taskId: 'task-review', role: 'TESTER', status: 'QA_REVIEW' }],
    [],
    [],
    false,
  );
  assert.equal(reviewCard.column, 'in_review');

  const workingCard = classifyKanbanTask(
    { taskId: 'task-working', title: 'Đang triển khai', status: 'CREATED' },
    [{ laneId: 'lane-5', taskId: 'task-working', role: 'EXECUTOR', status: 'RUNNING' }],
    [{ laneId: 'lane-5', state: 'RUNNING' }],
    [],
    false,
  );
  assert.equal(workingCard.column, 'working');
  assert.equal(workingCard.activeWorkerCount, 1);
});

test('buildKanbanColumns giữ đủ 4 cột và lọc chính xác theo từ khóa tìm kiếm', () => {
  const columns = buildKanbanColumns({
    tasks: [
      { taskId: 'task-1', title: 'Sửa nút cửa sổ', status: 'CREATED' },
      { taskId: 'task-2', title: 'Tích hợp Board Kanban', status: 'COMPLETED' },
    ],
    lanes: [
      { laneId: 'lane-1', taskId: 'task-1', role: 'EXECUTOR', status: 'RUNNING' },
      { laneId: 'lane-2', taskId: 'task-2', role: 'CTO', status: 'CTO_APPROVED' },
    ],
    workers: [{ laneId: 'lane-1', state: 'RUNNING' }],
    approvals: [],
    searchQuery: 'Kanban',
  });
  assert.equal(columns.length, 4);
  assert.equal(columns.find((column) => column.key === 'working')?.items.length, 0);
  assert.equal(columns.find((column) => column.key === 'ready_to_merge')?.items.length, 1);
});

test('UsageDashboard đối chiếu tổng biểu đồ khớp nguồn lọc và giữ trung thực Chưa có số liệu', () => {
  const referenceDate = new Date('2026-12-08T10:00:00.000Z');
  const summary = buildUsageDashboardSummary({
    tasks: [
      { taskId: 'task-a', title: 'Phiên A', projectPath: 'D:\\ProjectA', status: 'COMPLETED', createdAt: '2026-12-08T08:00:00.000Z' },
      { taskId: 'task-b', title: 'Phiên B', projectPath: 'D:\\ProjectA', status: 'CREATED', createdAt: '2026-12-07T08:00:00.000Z' },
      { taskId: 'task-old', title: 'Phiên cũ', projectPath: 'D:\\ProjectB', status: 'COMPLETED', createdAt: '2026-10-01T08:00:00.000Z' },
    ],
    lanes: [
      { laneId: 'lane-a', taskId: 'task-a', role: 'EXECUTOR', status: 'CTO_APPROVED' },
      { laneId: 'lane-b', taskId: 'task-b', role: 'EXECUTOR', status: 'RUNNING' },
      { laneId: 'lane-old', taskId: 'task-old', role: 'EXECUTOR', status: 'COMPLETED' },
    ],
    profiles: [
      {
        profileId: 'codex-1',
        provider: 'codex',
        displayLabel: 'Codex chính',
        status: 'ACTIVE',
        quotaStatus: 'QUOTA_OK',
        updatedAtUtc: '2026-12-08T09:55:00.000Z',
        windows: {
          '5h': { remainingPct: 91, resetAtUtc: '2026-12-08T14:00:00.000Z' },
          '7d': { remainingPct: 80, resetAtUtc: '2026-12-12T00:00:00.000Z' },
        },
      },
      {
        profileId: 'antigravity-1',
        provider: 'antigravity',
        displayLabel: 'Antigravity Windows',
        status: 'ACTIVE',
        quotaStatus: 'QUOTA_OK',
        windows: {},
      },
    ],
    projects: [
      { projectPath: 'D:\\ProjectA', projectName: 'ProjectA' },
      { projectPath: 'D:\\ProjectB', projectName: 'ProjectB' },
    ],
    rangeFilter: '7d',
    projectPathFilter: 'D:\\ProjectA',
    providerFilter: 'codex',
    referenceDate,
  });

  const dailyTotal = summary.dailySeries.reduce((accumulator, point) => accumulator + point.totalSessions, 0);
  assert.equal(summary.totalSessions, 2);
  assert.equal(dailyTotal, summary.totalSessions);
  assert.equal(summary.totalLanes, 2);
  assert.equal(summary.completedSessions, 1);
  assert.equal(summary.quotaSnapshots.length, 1);
  assert.equal(summary.quotaSnapshots[0]?.fiveHourRemaining, 91);
  assert.equal(summary.costLabel, 'Chưa có số liệu');
  assert.equal(summary.cacheSavingsLabel, 'Chưa có số liệu');
  assert.equal(summary.tokenSummaryLabel, 'Chưa có số liệu');
});

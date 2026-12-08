/** Kiểm hợp đồng ánh xạ thẻ Board Orchestrator, chi tiết tác vụ và cấu trúc port Kanban của Harness. */
import assert from 'node:assert/strict';
import fileSystem from 'node:fs';
import filePath from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  buildKanbanColumns,
  buildTaskDetailSummary,
  classifyKanbanTask,
  KANBAN_COLUMNS,
  toHarnessBoardSession,
} from '../frontend/src/panels/kanban_board_model.ts';

const testDirectory = filePath.dirname(fileURLToPath(import.meta.url));
const frontendRoot = filePath.resolve(testDirectory, '../frontend/src');

test('toHarnessBoardSession ánh xạ đủ 4 cột và chỉ hiển thị branch thật khi có lane.branchName', () => {
  const withBranchCard = classifyKanbanTask(
    {
      taskId: 'task-branch',
      title: 'Cổng Board Kanban',
      status: 'IN_PROGRESS',
      createdAt: '2026-12-08T08:00:00.000Z',
    },
    [
      {
        laneId: 'lane-branch',
        taskId: 'task-branch',
        role: 'EXECUTOR',
        status: 'RUNNING',
        branchName: 'ao/task-branch/lane-board',
        candidateRevision: 'abcdef123456',
        updatedAt: '2026-12-08T08:15:00.000Z',
      },
    ],
    [{ laneId: 'lane-branch', state: 'RUNNING' }],
    [],
    false,
  );
  const mappedWithBranch = toHarnessBoardSession(withBranchCard);
  assert.equal(mappedWithBranch.presentation.kanbanColumn, 'working');
  assert.equal(mappedWithBranch.presentation.branch, 'ao/task-branch/lane-board');
  assert.equal(mappedWithBranch.presentation.activity?.state, 'active');
  assert.equal(mappedWithBranch.presentation.updatedAt, '2026-12-08T08:15:00.000Z');
  assert.equal(mappedWithBranch.card.candidateRevision, 'abcdef123456');
  assert.equal(mappedWithBranch.presentation.trackerIssue, undefined);

  const withoutBranchCard = classifyKanbanTask(
    {
      taskId: 'task-plain',
      title: 'Phiên trực tiếp không nhánh',
      status: 'CREATED',
      createdAt: '2026-12-08T07:00:00.000Z',
    },
    [],
    [],
    [],
    false,
  );
  const mappedPlain = toHarnessBoardSession(withoutBranchCard);
  assert.equal(mappedPlain.presentation.kanbanColumn, 'working');
  assert.equal(mappedPlain.presentation.branch, undefined);
  assert.equal(mappedPlain.presentation.activity, undefined);
  assert.equal(mappedPlain.card.candidateRevision, null);
  assert.equal(mappedPlain.card.verdictLabel, null);
});

test('toHarnessBoardSession giữ đúng nhãn WAIT_RESOURCE, phê duyệt và kiểm định thật', () => {
  const quotaCard = classifyKanbanTask(
    { taskId: 'task-wait', title: 'Đợi hồi quota', status: 'CREATED' },
    [{ laneId: 'lane-wait', taskId: 'task-wait', role: 'EXECUTOR', status: 'WAIT_RESOURCE' }],
    [],
    [],
    false,
  );
  const mappedQuota = toHarnessBoardSession(quotaCard);
  assert.equal(mappedQuota.presentation.kanbanColumn, 'needs_you');
  assert.equal(mappedQuota.presentation.displayStatus, 'Chờ hạn mức');
  assert.equal(mappedQuota.presentation.activity?.state, 'blocked');
  assert.ok(mappedQuota.card.quotaResetHint);

  const reviewCard = classifyKanbanTask(
    { taskId: 'task-review', title: 'Đang kiểm định QA', status: 'CREATED' },
    [{ laneId: 'lane-review', taskId: 'task-review', role: 'TESTER', status: 'QA_REVIEW' }],
    [],
    [],
    false,
    [
      {
        verdictId: 'verdict-1',
        taskId: 'task-review',
        laneId: 'lane-review',
        role: 'TESTER',
        decision: 'QA_PASS',
        status: 'VERIFIED',
      },
    ],
  );
  const mappedReview = toHarnessBoardSession(reviewCard);
  assert.equal(mappedReview.presentation.kanbanColumn, 'in_review');
  assert.equal(mappedReview.card.verdictLabel, 'TESTER: QA_PASS');

  const readyCard = classifyKanbanTask(
    { taskId: 'task-ready', title: 'Đã duyệt tích hợp', status: 'IN_PROGRESS' },
    [{ laneId: 'lane-ready', taskId: 'task-ready', role: 'CTO', status: 'CTO_APPROVED' }],
    [],
    [],
    false,
  );
  const mappedReady = toHarnessBoardSession(readyCard);
  assert.equal(mappedReady.presentation.kanbanColumn, 'ready_to_merge');
  assert.equal(mappedReady.presentation.status, 'mergeable');
});

test('buildTaskDetailSummary tổng hợp đúng làn, worker, nhánh, verdict và phê duyệt theo taskId', () => {
  const summary = buildTaskDetailSummary({
    task: {
      taskId: 'task-detail-1',
      title: 'Tích hợp chi tiết Board',
      prompt: 'Kiểm tra hiển thị làn và phê duyệt thật.',
      status: 'IN_PROGRESS',
      createdAt: '2026-12-08T08:00:00.000Z',
    },
    lanes: [
      {
        laneId: 'lane-executor',
        taskId: 'task-detail-1',
        role: 'EXECUTOR',
        model: 'gpt-6.2-codex',
        effort: 'high',
        status: 'QA_REVIEW',
        branchName: 'feat/kanban-detail',
        candidateRevision: 'deadbeef0011',
        diffSummary: '3 tệp thay đổi',
      },
      {
        laneId: 'lane-other',
        taskId: 'task-other',
        role: 'EXECUTOR',
        status: 'RUNNING',
        branchName: 'feat/unrelated',
      },
    ],
    workers: [
      { laneId: 'lane-executor', state: 'EXITED' },
      { laneId: 'lane-other', state: 'RUNNING' },
    ],
    approvals: [
      {
        identifier: 'task-detail-1',
        kind: 'GRANT',
        title: 'Phê duyệt mở rộng quyền',
        description: 'Cấp quyền chạy bộ test tích hợp.',
      },
      {
        identifier: 'task-other',
        kind: 'SHADOW_DIFF',
        title: 'Khác task',
        description: 'Không được lẫn vào task này.',
      },
    ],
    verdicts: [
      {
        verdictId: 'verdict-10',
        taskId: 'task-detail-1',
        laneId: 'lane-executor',
        role: 'TESTER',
        decision: 'QA_PASS',
        status: 'VERIFIED',
      },
    ],
    hasScopeConflict: false,
  });

  assert.equal(summary.card.column, 'needs_you');
  assert.equal(summary.laneEntries.length, 1);
  assert.equal(summary.laneEntries[0]?.branchName, 'feat/kanban-detail');
  assert.equal(summary.laneEntries[0]?.workerState, 'EXITED');
  assert.equal(summary.laneEntries[0]?.verdict?.decision, 'QA_PASS');
  assert.deepEqual(summary.branchNames, ['feat/kanban-detail']);
  assert.equal(summary.approvals.length, 1);
  assert.equal(summary.approvals[0]?.title, 'Phê duyệt mở rộng quyền');

  const directSummary = buildTaskDetailSummary({
    task: { taskId: 'task-direct', title: 'Phiên trực tiếp', status: 'CREATED' },
    lanes: [],
    workers: [],
    approvals: [],
  });
  assert.equal(directSummary.laneEntries.length, 0);
  assert.deepEqual(directSummary.branchNames, []);
  assert.equal(directSummary.approvals.length, 0);
});

test('buildKanbanColumns giữ đủ 4 tiêu đề tiếng Việt và lọc cả theo branchName', () => {
  assert.deepEqual(
    KANBAN_COLUMNS.map((column) => [column.key, column.title]),
    [
      ['working', 'Đang làm'],
      ['needs_you', 'Cần bạn'],
      ['in_review', 'Đang duyệt'],
      ['ready_to_merge', 'Sẵn sàng tích hợp'],
    ],
  );

  const columns = buildKanbanColumns({
    tasks: [
      { taskId: 'task-a', title: 'Task đầu', status: 'CREATED' },
      { taskId: 'task-b', title: 'Task thứ hai', status: 'CREATED' },
    ],
    lanes: [
      { laneId: 'lane-a', taskId: 'task-a', role: 'EXECUTOR', status: 'RUNNING', branchName: 'feat/board-ui' },
      { laneId: 'lane-b', taskId: 'task-b', role: 'EXECUTOR', status: 'RUNNING', branchName: 'fix/login' },
    ],
    workers: [],
    approvals: [],
    searchQuery: 'board-ui',
  });
  assert.equal(columns.find((column) => column.key === 'working')?.items.length, 1);
  assert.equal(columns.find((column) => column.key === 'working')?.items[0]?.task.taskId, 'task-a');
});

test('Các tệp Board port tuân thủ header Apache-2.0, import tương đối, testid và không kéo Electron/i18next', () => {
  const portedFiles = [
    'orchestrator/board/board_presentation.ts',
    'orchestrator/board/session_card_view.tsx',
    'orchestrator/board/sessions_board_view.tsx',
  ];
  for (const relativeFile of portedFiles) {
    const content = fileSystem.readFileSync(filePath.join(frontendRoot, relativeFile), 'utf8');
    assert.match(content, /Apache-2\.0/, `${relativeFile} phải giữ thông báo Apache-2.0`);
    assert.match(content, /3bb5062/, `${relativeFile} phải ghi commit nguồn 3bb5062`);
    assert.doesNotMatch(content, /from\s+['"](?:@orchestrator|react-i18next|@tanstack|electron)|aoBridge/);
  }

  const boardContent = fileSystem.readFileSync(filePath.join(frontendRoot, 'panels/kanban_board.tsx'), 'utf8');
  assert.match(boardContent, /export interface KanbanBoardProperties/);
  for (const propertyName of [
    'projectLabel',
    'projectOpen',
    'tasks',
    'lanes',
    'workers',
    'approvals',
    'conflictTaskIdentifier',
    'selectedTaskIdentifier',
    'searchQuery',
    'onSearchQueryChange',
    'savedScrollTop',
    'onSaveScrollTop',
    'onSelectTask',
    'onCreateTask',
    'onOpenApprovals',
    'onInspectTask',
  ]) {
    assert.ok(boardContent.includes(propertyName), `Thiếu thuộc tính ${propertyName} trong KanbanBoardProperties`);
  }
  assert.match(boardContent, /data-testid="kanban-board"/);
  assert.match(boardContent, /kanban-card-\$\{/);
  assert.doesNotMatch(boardContent, /@orchestrator/);

  const detailContent = fileSystem.readFileSync(filePath.join(frontendRoot, 'panels/kanban_task_detail.tsx'), 'utf8');
  assert.match(detailContent, /data-testid="kanban-task-detail"/);
  assert.doesNotMatch(detailContent, /@orchestrator/);
});

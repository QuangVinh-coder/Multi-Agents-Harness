/** Phân loại task theo dữ liệu thật của Harness vào bốn cột Kanban với ưu tiên rõ ràng. */
import type { WorkspaceLane, WorkspaceTask } from '../contracts/workspace_state.ts';
import type { SessionActivity, SessionStatus } from '../orchestrator/board/board_presentation.ts';
import type { BoardSessionPresentation } from '../orchestrator/board/session_card_view.tsx';
import type { PendingApproval } from './approvals_panel.tsx';

export type KanbanColumnKey = 'working' | 'needs_you' | 'in_review' | 'ready_to_merge';

export interface KanbanColumnDefinition {
  key: KanbanColumnKey;
  title: string;
  tone: 'info' | 'warning' | 'review' | 'success';
}

export const KANBAN_COLUMNS: KanbanColumnDefinition[] = [
  { key: 'working', title: 'Đang làm', tone: 'info' },
  { key: 'needs_you', title: 'Cần bạn', tone: 'warning' },
  { key: 'in_review', title: 'Đang duyệt', tone: 'review' },
  { key: 'ready_to_merge', title: 'Sẵn sàng tích hợp', tone: 'success' },
];

export interface WorkerRuntimeState {
  laneId: string;
  state: string;
}

export interface WorkspaceLaneDetails extends WorkspaceLane {
  branchName?: string;
  candidateRevision?: string;
  diffSummary?: string;
  updatedAt?: string;
  workerCount?: number;
  activeSlotId?: string | null;
  projectContext?: { branch?: string; [key: string]: unknown } | null;
}

export interface TaskVerdictSummary {
  verdictId?: string;
  taskId: string;
  laneId: string;
  role?: string;
  domain?: string;
  candidateRevision?: string;
  decision: string;
  status: string;
}

export interface KanbanCardItem {
  task: WorkspaceTask;
  column: KanbanColumnKey;
  statusLabel: string;
  attentionReason: string | null;
  laneCount: number;
  activeWorkerCount: number;
  roles: string[];
  hasPendingApproval: boolean;
  hasScopeConflict: boolean;
  quotaResetHint: string | null;
  branchName: string | null;
  branchNames: string[];
  candidateRevision: string | null;
  verdictLabel: string | null;
  workerActivityLabel: string | null;
  updatedAt: string;
  taskLanes: WorkspaceLaneDetails[];
  taskWorkers: WorkerRuntimeState[];
  taskApprovals: PendingApproval[];
  taskVerdicts: TaskVerdictSummary[];
}

export interface KanbanColumnGroup extends KanbanColumnDefinition {
  items: KanbanCardItem[];
}

export interface HarnessBoardSessionItem {
  card: KanbanCardItem;
  presentation: BoardSessionPresentation;
}

export interface KanbanTaskDetailLaneEntry {
  lane: WorkspaceLaneDetails;
  branchName: string | null;
  workerState: string | null;
  verdict: TaskVerdictSummary | null;
}

export interface KanbanTaskDetailSummary {
  card: KanbanCardItem;
  laneEntries: KanbanTaskDetailLaneEntry[];
  branchNames: string[];
  approvals: PendingApproval[];
  verdicts: TaskVerdictSummary[];
}

const blockedOrWaitingStatuses = new Set([
  'WAIT_RESOURCE',
  'WAITING_USAGE',
  'PAUSED_QUOTA',
  'BLOCKED',
  'FAILED',
  'ERROR',
  'STOP_UNVERIFIED',
  'CONFLICT',
]);

const readyToMergeStatuses = new Set([
  'CTO_APPROVED',
  'READY_TO_MERGE',
  'INTEGRATED',
  'COMMITTED',
  'COMPLETED',
]);

const reviewStatuses = new Set([
  'QA_REVIEW',
  'CTO_REVIEW',
  'IN_REVIEW',
  'AWAITING_REVIEW',
  'TESTING',
  'EXITED',
]);

const verdictStatusHighlights = new Set([
  'QA_PASS',
  'QA_FAIL',
  'CTO_APPROVED',
  'CTO_REJECTED',
  'INTEGRATED',
]);

/** Chuẩn hóa nhãn trạng thái sang viết hoa để đối chiếu tập trạng thái. */
function normalizeStatus(rawStatus: string | undefined): string {
  return (rawStatus ?? '').trim().toUpperCase();
}

/** Đọc tên nhánh thật gắn với làn làm việc nếu server hoặc context dự án có cung cấp. */
function readLaneBranchName(lane: WorkspaceLaneDetails): string | null {
  if (typeof lane.branchName === 'string' && lane.branchName.trim().length > 0) {
    return lane.branchName.trim();
  }
  const projectContext = lane.projectContext;
  if (projectContext && typeof projectContext === 'object' && !Array.isArray(projectContext)) {
    const branchValue = projectContext.branch;
    if (typeof branchValue === 'string' && branchValue.trim().length > 0) {
      return branchValue.trim();
    }
  }
  return null;
}

/** Chọn mốc thời gian mới nhất từ task và các làn liên quan để sắp xếp và hiển thị tương đối. */
function resolveLatestUpdatedAt(task: WorkspaceTask, taskLanes: WorkspaceLaneDetails[]): string {
  let latestTimestamp = task.createdAt && Number.isFinite(Date.parse(task.createdAt)) ? Date.parse(task.createdAt) : 0;
  let latestIso = task.createdAt && latestTimestamp > 0 ? task.createdAt : '';
  for (const lane of taskLanes) {
    if (!lane.updatedAt) continue;
    const parsed = Date.parse(lane.updatedAt);
    if (Number.isFinite(parsed) && parsed > latestTimestamp) {
      latestTimestamp = parsed;
      latestIso = lane.updatedAt;
    }
  }
  return latestIso;
}

/** Trích nhãn kết luận kiểm định thật từ danh sách verdict hoặc trạng thái đã chốt của làn. */
function resolveVerdictLabel(
  taskVerdicts: TaskVerdictSummary[],
  laneStatuses: string[],
): string | null {
  const latestVerdict = taskVerdicts.at(-1);
  if (latestVerdict) {
    const decision = latestVerdict.decision.trim();
    const role = latestVerdict.role?.trim();
    if (role && decision) return `${role}: ${decision}`;
    if (decision) return decision;
    if (latestVerdict.status.trim()) return latestVerdict.status.trim();
  }
  const matchedStatus = laneStatuses.find((status) => verdictStatusHighlights.has(status));
  return matchedStatus ?? null;
}

/** Xác định cột Kanban và lý do cần xử lý cho một task dựa trên thứ tự ưu tiên cố định. */
export function classifyKanbanTask(
  task: WorkspaceTask,
  taskLanes: WorkspaceLaneDetails[],
  taskWorkers: WorkerRuntimeState[],
  taskApprovals: PendingApproval[],
  hasScopeConflict: boolean,
  taskVerdicts: TaskVerdictSummary[] = [],
): KanbanCardItem {
  const laneStatuses = taskLanes.map((lane) => normalizeStatus(lane.status));
  const workerStatuses = taskWorkers.map((worker) => normalizeStatus(worker.state));
  const taskStatus = normalizeStatus(task.status);
  const roles = [...new Set(taskLanes.map((lane) => lane.role).filter((role): role is string => Boolean(role)))];
  const activeWorkerCount = taskWorkers.filter((worker) =>
    ['RUNNING', 'STARTING', 'WORKING', 'SPAWNING'].includes(normalizeStatus(worker.state)),
  ).length;
  const branchNames = [
    ...new Set(
      taskLanes
        .map((lane) => readLaneBranchName(lane))
        .filter((branch): branch is string => Boolean(branch)),
    ),
  ];
  const branchName = branchNames[0] ?? null;
  const candidateRevision =
    taskLanes
      .map((lane) => (typeof lane.candidateRevision === 'string' ? lane.candidateRevision.trim() : ''))
      .find((revision) => revision.length > 0) ?? null;
  const verdictLabel = resolveVerdictLabel(taskVerdicts, laneStatuses);
  const workerActivityLabel =
    activeWorkerCount > 0
      ? `${activeWorkerCount} worker đang chạy`
      : taskWorkers.length > 0
        ? (workerStatuses.filter(Boolean).slice(0, 2).join(' · ') || null)
        : null;
  const updatedAt = resolveLatestUpdatedAt(task, taskLanes);

  const hasPendingApproval = taskApprovals.length > 0;
  const blockedStatus = [taskStatus, ...laneStatuses, ...workerStatuses].find((status) =>
    blockedOrWaitingStatuses.has(status),
  );
  const isWaitingQuota = [taskStatus, ...laneStatuses, ...workerStatuses].some((status) =>
    ['WAIT_RESOURCE', 'WAITING_USAGE', 'PAUSED_QUOTA'].includes(status),
  );

  // Ưu tiên 1: Cần bạn xử lý (phê duyệt chờ, xung đột hướng đi, chờ quota hoặc lỗi/chặn).
  if (hasPendingApproval || hasScopeConflict || blockedStatus) {
    let attentionReason = 'Cần kiểm tra trạng thái';
    let statusLabel = blockedStatus ?? 'Cần xử lý';
    let quotaResetHint: string | null = null;
    if (hasScopeConflict) {
      attentionReason = 'Xung đột hướng thực thi (SCOPE_CONFLICT)';
      statusLabel = 'Xung đột hướng';
    } else if (hasPendingApproval) {
      attentionReason = taskApprovals[0]?.title ?? 'Đang chờ Owner phê duyệt';
      statusLabel = 'Chờ phê duyệt';
    } else if (isWaitingQuota) {
      attentionReason = 'Tạm dừng chờ hồi hạn mức sử dụng';
      statusLabel = 'Chờ hạn mức';
      quotaResetHint = 'Tự tiếp tục khi tài khoản hồi hạn mức';
    } else if (blockedStatus) {
      attentionReason = `Trạng thái dừng ở ${blockedStatus}`;
    }
    return {
      task,
      column: 'needs_you',
      statusLabel,
      attentionReason,
      laneCount: taskLanes.length,
      activeWorkerCount,
      roles,
      hasPendingApproval,
      hasScopeConflict,
      quotaResetHint,
      branchName,
      branchNames,
      candidateRevision,
      verdictLabel,
      workerActivityLabel,
      updatedAt,
      taskLanes,
      taskWorkers,
      taskApprovals,
      taskVerdicts,
    };
  }

  // Ưu tiên 2: Đủ điều kiện sẵn sàng tích hợp khi tất cả làn đều đã duyệt hoặc hoàn tất.
  const allLanesReady = taskLanes.length > 0 && laneStatuses.every((status) => readyToMergeStatuses.has(status));
  if (allLanesReady || (taskLanes.length === 0 && readyToMergeStatuses.has(taskStatus))) {
    return {
      task,
      column: 'ready_to_merge',
      statusLabel: taskStatus && readyToMergeStatuses.has(taskStatus) ? taskStatus : 'Đã duyệt',
      attentionReason: null,
      laneCount: taskLanes.length,
      activeWorkerCount,
      roles,
      hasPendingApproval: false,
      hasScopeConflict: false,
      quotaResetHint: null,
      branchName,
      branchNames,
      candidateRevision,
      verdictLabel,
      workerActivityLabel,
      updatedAt,
      taskLanes,
      taskWorkers,
      taskApprovals,
      taskVerdicts,
    };
  }

  // Ưu tiên 3: Đang ở vòng kiểm thử QA hoặc duyệt CTO.
  const reviewStatus = [taskStatus, ...laneStatuses, ...workerStatuses].find((status) => reviewStatuses.has(status));
  if (reviewStatus) {
    return {
      task,
      column: 'in_review',
      statusLabel: reviewStatus === 'EXITED' ? 'Chờ kiểm tra' : reviewStatus,
      attentionReason: null,
      laneCount: taskLanes.length,
      activeWorkerCount,
      roles,
      hasPendingApproval: false,
      hasScopeConflict: false,
      quotaResetHint: null,
      branchName,
      branchNames,
      candidateRevision,
      verdictLabel,
      workerActivityLabel,
      updatedAt,
      taskLanes,
      taskWorkers,
      taskApprovals,
      taskVerdicts,
    };
  }

  // Ưu tiên 4: Đang làm hoặc phiên vừa tạo.
  return {
    task,
    column: 'working',
    statusLabel: activeWorkerCount > 0 ? `${activeWorkerCount} worker đang chạy` : (task.status || 'Đang mở'),
    attentionReason: null,
    laneCount: taskLanes.length,
    activeWorkerCount,
    roles,
    hasPendingApproval: false,
    hasScopeConflict: false,
    quotaResetHint: null,
    branchName,
    branchNames,
    candidateRevision,
    verdictLabel,
    workerActivityLabel,
    updatedAt,
    taskLanes,
    taskWorkers,
    taskApprovals,
    taskVerdicts,
  };
}

interface BuildKanbanColumnsOptions {
  tasks: WorkspaceTask[];
  lanes: WorkspaceLaneDetails[];
  workers: WorkerRuntimeState[];
  approvals: PendingApproval[];
  verdicts?: TaskVerdictSummary[];
  conflictTaskIdentifier?: string | null;
  searchQuery?: string;
}

/** Gom và lọc các thẻ task vào đủ 4 cột Kanban giữ nguyên thứ tự cột cố định. */
export function buildKanbanColumns({
  tasks,
  lanes,
  workers,
  approvals,
  verdicts = [],
  conflictTaskIdentifier = null,
  searchQuery = '',
}: BuildKanbanColumnsOptions): KanbanColumnGroup[] {
  const normalizedQuery = searchQuery.trim().toLocaleLowerCase();
  const filteredTasks = tasks.filter((task) => {
    if (!normalizedQuery) return true;
    const taskLanes = lanes.filter((lane) => lane.taskId === task.taskId);
    const branchText = taskLanes.map((lane) => readLaneBranchName(lane) ?? '').join(' ');
    const roleText = taskLanes.map((lane) => lane.role ?? '').join(' ');
    const searchable = `${task.title} ${task.prompt ?? ''} ${task.status ?? ''} ${branchText} ${roleText}`.toLocaleLowerCase();
    return searchable.includes(normalizedQuery);
  });

  const grouped = new Map<KanbanColumnKey, KanbanCardItem[]>();
  for (const column of KANBAN_COLUMNS) {
    grouped.set(column.key, []);
  }

  for (const task of filteredTasks) {
    const taskLanes = lanes.filter((lane) => lane.taskId === task.taskId);
    const taskLaneIdentifiers = new Set(taskLanes.map((lane) => lane.laneId));
    const taskWorkers = workers.filter((worker) => taskLaneIdentifiers.has(worker.laneId));
    const taskApprovals = approvals.filter((approval) => approval.identifier === task.taskId);
    const taskVerdicts = verdicts.filter((verdict) => verdict.taskId === task.taskId);
    const hasScopeConflict = Boolean(conflictTaskIdentifier && conflictTaskIdentifier === task.taskId);
    const card = classifyKanbanTask(task, taskLanes, taskWorkers, taskApprovals, hasScopeConflict, taskVerdicts);
    grouped.get(card.column)?.push(card);
  }

  return KANBAN_COLUMNS.map((column) => ({
    ...column,
    items: grouped.get(column.key) ?? [],
  }));
}

/** Ánh xạ thẻ Kanban của Harness sang cấu trúc BoardSessionPresentation của Orchestrator. */
export function toHarnessBoardSession(item: KanbanCardItem): HarnessBoardSessionItem {
  let status: SessionStatus = 'idle';
  if (item.column === 'needs_you') {
    status = item.hasPendingApproval || item.hasScopeConflict ? 'needs_input' : 'ci_failed';
  } else if (item.column === 'ready_to_merge') {
    status = 'mergeable';
  } else if (item.column === 'in_review') {
    status = 'review_pending';
  } else {
    status = item.activeWorkerCount > 0 ? 'working' : 'idle';
  }

  let activity: SessionActivity | undefined;
  if (item.activeWorkerCount > 0) {
    activity = { state: 'active', lastActivityAt: item.updatedAt };
  } else if (item.column === 'needs_you') {
    activity = { state: 'blocked', lastActivityAt: item.updatedAt };
  } else if (
    item.taskWorkers.length > 0 &&
    item.taskWorkers.every((worker) => normalizeStatus(worker.state) === 'EXITED')
  ) {
    activity = { state: 'exited', lastActivityAt: item.updatedAt };
  } else if (item.taskWorkers.length > 0) {
    activity = { state: 'idle', lastActivityAt: item.updatedAt };
  }

  return {
    card: item,
    presentation: {
      activity,
      branch: item.branchName ?? undefined,
      displayStatus: item.statusLabel,
      id: item.task.taskId,
      kanbanColumn: item.column,
      provider: item.roles[0] ?? 'harness',
      status,
      title: item.task.title || 'Phiên chưa đặt tên',
      updatedAt: item.updatedAt,
    },
  };
}

/** Tổng hợp đầy đủ thông tin thật của task, làn, worker, verdict và phê duyệt cho ngăn chi tiết. */
export function buildTaskDetailSummary({
  task,
  lanes,
  workers,
  approvals,
  verdicts = [],
  hasScopeConflict = false,
}: {
  task: WorkspaceTask;
  lanes: WorkspaceLaneDetails[];
  workers: WorkerRuntimeState[];
  approvals: PendingApproval[];
  verdicts?: TaskVerdictSummary[];
  hasScopeConflict?: boolean;
}): KanbanTaskDetailSummary {
  const taskLanes = lanes.filter((lane) => lane.taskId === task.taskId);
  const taskLaneIdentifiers = new Set(taskLanes.map((lane) => lane.laneId));
  const taskWorkers = workers.filter((worker) => taskLaneIdentifiers.has(worker.laneId));
  const taskApprovals = approvals.filter((approval) => approval.identifier === task.taskId);
  const taskVerdicts = verdicts.filter((verdict) => verdict.taskId === task.taskId);
  const card = classifyKanbanTask(task, taskLanes, taskWorkers, taskApprovals, hasScopeConflict, taskVerdicts);

  const laneEntries: KanbanTaskDetailLaneEntry[] = taskLanes.map((lane) => {
    const matchedWorker = taskWorkers.find((worker) => worker.laneId === lane.laneId);
    const matchedVerdict = [...taskVerdicts].reverse().find((verdict) => verdict.laneId === lane.laneId) ?? null;
    return {
      lane,
      branchName: readLaneBranchName(lane),
      workerState: matchedWorker?.state ?? null,
      verdict: matchedVerdict,
    };
  });

  return {
    card,
    laneEntries,
    branchNames: card.branchNames,
    approvals: taskApprovals,
    verdicts: taskVerdicts,
  };
}

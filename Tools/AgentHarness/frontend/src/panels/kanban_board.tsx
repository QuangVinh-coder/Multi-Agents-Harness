/** Hiển thị Board Kanban 4 cột theo chuẩn Orchestrator cho dự án đang mở và giữ bộ lọc, vị trí cuộn khi chuyển qua lại với Chat. */
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  boardKanbanColumnOrder,
  formatTimeCompact,
  getKanbanColumnView,
} from '../orchestrator/board/board_presentation.ts';
import { SessionCardView } from '../orchestrator/board/session_card_view.tsx';
import {
  SessionsBoardGridView,
  type BoardColumnLabels,
} from '../orchestrator/board/sessions_board_view.tsx';
import { BotBoardIcon } from '../orchestrator/icons/board_icons.tsx';
import { EditorialIcon } from '../orchestrator/icons/editorial_icons.tsx';
import { Button } from '../orchestrator/ui/button.tsx';
import { Input } from '../orchestrator/ui/input.tsx';
import type { WorkspaceTask } from '../contracts/workspace_state.ts';
import type { PendingApproval } from './approvals_panel.tsx';
import {
  buildKanbanColumns,
  toHarnessBoardSession,
  type HarnessBoardSessionItem,
  type TaskVerdictSummary,
  type WorkerRuntimeState,
  type WorkspaceLaneDetails,
} from './kanban_board_model.ts';
import { KanbanTaskDetail } from './kanban_task_detail.tsx';

export interface KanbanBoardProperties {
  projectLabel: string;
  projectOpen: boolean;
  tasks: WorkspaceTask[];
  lanes: WorkspaceLaneDetails[];
  workers: WorkerRuntimeState[];
  approvals: PendingApproval[];
  conflictTaskIdentifier?: string | null;
  selectedTaskIdentifier: string | null;
  searchQuery: string;
  onSearchQueryChange: (value: string) => void;
  savedScrollTop: number;
  onSaveScrollTop: (scrollTop: number) => void;
  onSelectTask: (taskIdentifier: string) => void;
  onCreateTask: () => void;
  onOpenApprovals: () => void;
  onInspectTask?: (taskIdentifier: string) => void;
  verdicts?: TaskVerdictSummary[];
}

const BOARD_COLUMN_LABELS: BoardColumnLabels = {
  columnAria: (label) => `Cột ${label}`,
  emptyColumn: 'Không có mục nào.',
};

const PULL_REQUEST_LABELS = {
  short: 'PR',
  states: {
    closed: 'Đã đóng',
    draft: 'Bản nháp',
    merged: 'Đã tích hợp',
    open: 'Đang mở',
  },
};

/** Định dạng thời gian đầy đủ cho tooltip của từng thẻ tác vụ trên Board. */
function formatExactActivityTime(timestampValue: string): string {
  if (!timestampValue) return 'Chưa có thời điểm hoạt động';
  const parsed = Date.parse(timestampValue);
  if (!Number.isFinite(parsed)) return 'Chưa có thời điểm hoạt động';
  return new Date(parsed).toLocaleString('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** Hiển thị icon vai trò/tác vụ gọn ở đầu thẻ thay cho avatar provider cố định. */
function renderHarnessTaskAvatar(provider: string) {
  return (
    <span
      aria-hidden="true"
      className="inline-flex size-6 shrink-0 items-center justify-center rounded-md border border-border bg-raised text-muted-foreground"
      title={provider}
    >
      <BotBoardIcon className="size-icon-md" />
    </span>
  );
}

/** Hiển thị phần bổ sung bằng dữ liệu thật của Harness (số làn, worker, revision, verdict, chờ quota). */
function renderHarnessCardArtifacts(item: HarnessBoardSessionItem) {
  const { card } = item;
  const hasMetadata =
    card.laneCount > 0 ||
    card.activeWorkerCount > 0 ||
    Boolean(card.candidateRevision) ||
    Boolean(card.verdictLabel) ||
    Boolean(card.attentionReason) ||
    Boolean(card.quotaResetHint);

  if (!hasMetadata) return null;

  return (
    <div className="space-y-1.5 text-2xs">
      {card.attentionReason ? (
        <p className="line-clamp-2 text-status-needs-you" title={card.attentionReason}>
          {card.attentionReason}
        </p>
      ) : null}
      {card.quotaResetHint ? (
        <p className="text-muted-foreground">{card.quotaResetHint}</p>
      ) : null}
      <div className="flex flex-wrap items-center gap-1.5 text-muted-foreground">
        {card.laneCount > 0 ? (
          <span className="rounded border border-border bg-background/60 px-1.5 py-0.5 tabular-nums">
            {card.laneCount} làn
          </span>
        ) : null}
        {card.activeWorkerCount > 0 ? (
          <span className="rounded border border-border bg-background/60 px-1.5 py-0.5 text-status-working tabular-nums">
            {card.activeWorkerCount} đang chạy
          </span>
        ) : null}
        {card.verdictLabel ? (
          <span className="rounded border border-border bg-background/60 px-1.5 py-0.5 font-mono text-foreground">
            {card.verdictLabel}
          </span>
        ) : null}
        {card.candidateRevision ? (
          <span
            className="rounded border border-border bg-background/60 px-1.5 py-0.5 font-mono text-passive"
            title={card.candidateRevision}
          >
            {card.candidateRevision.slice(0, 8)}
          </span>
        ) : null}
        {card.roles.slice(0, 2).map((role) => (
          <span className="rounded bg-raised px-1.5 py-0.5 font-mono" key={role}>
            {role}
          </span>
        ))}
      </div>
    </div>
  );
}

/** Bảng Kanban 4 cột sử dụng lưới SessionsBoardGridView và SessionCardView từ Orchestrator. */
export function KanbanBoard({
  projectLabel,
  projectOpen,
  tasks,
  lanes,
  workers,
  approvals,
  conflictTaskIdentifier = null,
  selectedTaskIdentifier,
  searchQuery,
  onSearchQueryChange,
  savedScrollTop,
  onSaveScrollTop,
  onSelectTask,
  onCreateTask,
  onOpenApprovals,
  onInspectTask,
  verdicts = [],
}: KanbanBoardProperties) {
  const scrollContainerReference = useRef<HTMLDivElement>(null);
  const [inspectedTaskIdentifier, setInspectedTaskIdentifier] = useState<string | null>(selectedTaskIdentifier);
  const [detailDismissed, setDetailDismissed] = useState(false);

  useEffect(() => {
    setInspectedTaskIdentifier(selectedTaskIdentifier);
    setDetailDismissed(false);
  }, [selectedTaskIdentifier]);

  useEffect(() => {
    const container = scrollContainerReference.current;
    if (container && savedScrollTop > 0) {
      container.scrollTop = savedScrollTop;
    }
  }, [savedScrollTop]);

  const columns = useMemo(
    () =>
      buildKanbanColumns({
        tasks,
        lanes,
        workers,
        approvals,
        verdicts,
        conflictTaskIdentifier,
        searchQuery,
      }),
    [approvals, conflictTaskIdentifier, lanes, searchQuery, tasks, verdicts, workers],
  );

  const boardColumns = useMemo(
    () => boardKanbanColumnOrder.map((columnKey) => getKanbanColumnView(columnKey)),
    [],
  );

  const boardSessions = useMemo(
    () =>
      columns.flatMap((column) =>
        column.items.map((item) => ({
          ...toHarnessBoardSession(item),
          presentation: {
            ...toHarnessBoardSession(item).presentation,
          },
        })),
      ),
    [columns],
  );

  const totalCount = boardSessions.length;
  const activeDetailTaskIdentifier = detailDismissed
    ? null
    : (inspectedTaskIdentifier ?? selectedTaskIdentifier);
  const inspectedTask = activeDetailTaskIdentifier
    ? (tasks.find((task) => task.taskId === activeDetailTaskIdentifier) ?? null)
    : null;

  return (
    <section
      aria-label="Board công việc dự án"
      className="flex h-full min-h-0 flex-col overflow-y-auto bg-background text-foreground"
      data-testid="kanban-board"
      onScroll={(event) => onSaveScrollTop(event.currentTarget.scrollTop)}
      ref={scrollContainerReference}
    >
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-border-strong px-4 py-3">
        <div className="min-w-0">
          <h2 className="truncate text-base font-semibold tracking-tight text-foreground">
            Board · {projectOpen ? projectLabel : 'Chưa mở dự án'}
          </h2>
          <p className="text-xs text-muted-foreground">
            {totalCount} tác vụ hiển thị · Bấm thẻ để mở phiên chat, bấm biểu tượng chi tiết để xem làn và phê duyệt
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[200px]">
            <EditorialIcon
              className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground"
              iconKey="Search"
            />
            <Input
              aria-label="Lọc thẻ trên Board"
              className="pl-8"
              data-testid="kanban-search-input"
              onChange={(event) => onSearchQueryChange(event.currentTarget.value)}
              placeholder="Lọc task trên Board..."
              type="search"
              value={searchQuery}
            />
          </div>
          {approvals.length > 0 ? (
            <Button
              data-testid="kanban-open-approvals"
              onClick={onOpenApprovals}
              size="sm"
              type="button"
              variant="outline"
            >
              <EditorialIcon iconKey="ShieldAlert" />
              <span>Phê duyệt ({approvals.length})</span>
            </Button>
          ) : null}
          <Button
            data-testid="kanban-new-task"
            onClick={onCreateTask}
            size="sm"
            type="button"
            variant="primary"
          >
            <EditorialIcon iconKey="Plus" />
            <span>Task mới</span>
          </Button>
        </div>
      </header>

      {!projectOpen ? (
        <div className="m-4 rounded-lg border border-border bg-surface p-5">
          <strong className="text-sm font-semibold text-foreground">Chưa có dự án đang mở</strong>
          <p className="mt-1 text-xs text-muted-foreground">
            Hãy mở một dự án ở thanh bên trái để xem các phiên và làn công việc trên Board.
          </p>
        </div>
      ) : tasks.length === 0 ? (
        <div className="m-4 rounded-lg border border-border bg-surface p-5">
          <strong className="text-sm font-semibold text-foreground">Chưa có tác vụ nào trong dự án này</strong>
          <p className="mt-1 text-xs text-muted-foreground">
            Bấm “Task mới” để bắt đầu phiên làm việc đầu tiên trên Board.
          </p>
        </div>
      ) : (
        <div className="min-h-[22rem] flex-1">
          <SessionsBoardGridView
            columns={boardColumns}
            labels={BOARD_COLUMN_LABELS}
            renderSessionCard={(session) => {
              const matchedItem = boardSessions.find((entry) => entry.presentation.id === session.id);
              if (!matchedItem) return null;
              const { card } = matchedItem;
              return (
                <SessionCardView
                  action={
                    <Button
                      aria-label={`Xem chi tiết ${card.task.title || card.task.taskId}`}
                      data-testid={`kanban-inspect-${card.task.taskId}`}
                      onClick={(event) => {
                        event.stopPropagation();
                        setDetailDismissed(false);
                        setInspectedTaskIdentifier(card.task.taskId);
                        onInspectTask?.(card.task.taskId);
                      }}
                      size="icon-xs"
                      title="Xem chi tiết làn và phê duyệt"
                      type="button"
                      variant="quiet"
                    >
                      <EditorialIcon iconKey="Layers" />
                    </Button>
                  }
                  artifacts={renderHarnessCardArtifacts(matchedItem)}
                  cardTestId={`kanban-card-${card.task.taskId}`}
                  labels={{
                    formatTime: (timestamp) => (timestamp ? formatTimeCompact(timestamp) : 'Mới tạo'),
                    intakeIssue: (identifier) => identifier,
                    pullRequest: PULL_REQUEST_LABELS,
                    updatedAt: formatExactActivityTime,
                  }}
                  onOpen={() => {
                    setDetailDismissed(false);
                    setInspectedTaskIdentifier(card.task.taskId);
                    onSelectTask(card.task.taskId);
                  }}
                  pullRequests={[]}
                  renderAvatar={renderHarnessTaskAvatar}
                  selected={selectedTaskIdentifier === card.task.taskId}
                  session={session}
                />
              );
            }}
            sessions={boardSessions.map((entry) => entry.presentation)}
          />
        </div>
      )}

      {projectOpen && inspectedTask ? (
        <KanbanTaskDetail
          approvals={approvals}
          hasScopeConflict={Boolean(conflictTaskIdentifier && conflictTaskIdentifier === inspectedTask.taskId)}
          lanes={lanes}
          onClose={() => {
            setDetailDismissed(true);
            setInspectedTaskIdentifier(null);
          }}
          onOpenApprovals={onOpenApprovals}
          onOpenChat={onSelectTask}
          task={inspectedTask}
          verdicts={verdicts}
          workers={workers}
        />
      ) : null}
    </section>
  );
}

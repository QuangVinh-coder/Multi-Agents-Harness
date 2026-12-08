/**
 * Ngăn chi tiết tác vụ trên Board Kanban hiển thị đầy đủ dữ liệu thật về làn, worker, nhánh và phê duyệt.
 * Tham khảo bố cục vùng chi tiết từ Orchestrator (`packages/product-ui/src/SessionInspectorView.tsx`, commit 3bb5062).
 */
import { useMemo } from 'react';
import {
  branchTopic,
  formatTimeCompact,
  getKanbanColumnView,
} from '../orchestrator/board/board_presentation.ts';
import { GitBranchBoardIcon } from '../orchestrator/icons/board_icons.tsx';
import { EditorialIcon } from '../orchestrator/icons/editorial_icons.tsx';
import { cn } from '../orchestrator/shared_utilities.ts';
import { Button } from '../orchestrator/ui/button.tsx';
import type { WorkspaceTask } from '../contracts/workspace_state.ts';
import type { PendingApproval } from './approvals_panel.tsx';
import {
  buildTaskDetailSummary,
  type TaskVerdictSummary,
  type WorkerRuntimeState,
  type WorkspaceLaneDetails,
} from './kanban_board_model.ts';

export interface KanbanTaskDetailProperties {
  task: WorkspaceTask;
  lanes: WorkspaceLaneDetails[];
  workers: WorkerRuntimeState[];
  approvals: PendingApproval[];
  verdicts?: TaskVerdictSummary[];
  hasScopeConflict?: boolean;
  onOpenChat: (taskIdentifier: string) => void;
  onOpenApprovals: () => void;
  onClose: () => void;
}

/** Định dạng thời gian đầy đủ cho tooltip mốc tạo tác vụ. */
function formatExactTimestamp(timestampValue: string | undefined): string {
  if (!timestampValue) return 'Chưa có mốc thời gian';
  const parsed = Date.parse(timestampValue);
  if (!Number.isFinite(parsed)) return 'Chưa có mốc thời gian';
  return new Date(parsed).toLocaleString('vi-VN');
}

/** Hiển thị ngăn tổng hợp chi tiết của một task đang chọn ngay dưới hoặc cạnh lưới Board. */
export function KanbanTaskDetail({
  task,
  lanes,
  workers,
  approvals,
  verdicts = [],
  hasScopeConflict = false,
  onOpenChat,
  onOpenApprovals,
  onClose,
}: KanbanTaskDetailProperties) {
  const detailSummary = useMemo(
    () =>
      buildTaskDetailSummary({
        task,
        lanes,
        workers,
        approvals,
        verdicts,
        hasScopeConflict,
      }),
    [approvals, hasScopeConflict, lanes, task, verdicts, workers],
  );
  const { card, laneEntries, branchNames, approvals: taskApprovals } = detailSummary;
  const columnView = getKanbanColumnView(card.column);

  return (
    <aside
      aria-label={`Chi tiết tác vụ ${task.title || task.taskId}`}
      className="shrink-0 border-t border-border-strong bg-surface/95 px-4 py-3 text-foreground"
      data-testid="kanban-task-detail"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className="size-[var(--size-swatch)] shrink-0 rounded-full"
              style={{ backgroundColor: columnView.dot }}
            />
            <span className={cn('text-xs font-medium', columnView.titleClassName)}>
              {columnView.label}
            </span>
            <span className="rounded bg-raised px-1.5 py-0.5 font-mono text-2xs text-muted-foreground">
              {card.statusLabel}
            </span>
            <span className="font-mono text-2xs text-passive" title={formatExactTimestamp(task.createdAt)}>
              {task.taskId}
            </span>
            {card.updatedAt ? (
              <span className="text-2xs text-muted-foreground" title={formatExactTimestamp(card.updatedAt)}>
                · {formatTimeCompact(card.updatedAt)}
              </span>
            ) : null}
          </div>
          <h3 className="truncate text-sm font-semibold text-foreground" title={task.title}>
            {task.title || 'Phiên chưa đặt tên'}
          </h3>
          {branchNames.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              {branchNames.map((branch) => (
                <span
                  className="inline-flex items-center gap-1 rounded border border-border bg-background/60 px-2 py-0.5 font-mono text-2xs"
                  key={branch}
                  title={branch}
                >
                  <GitBranchBoardIcon className="size-icon-2xs shrink-0" />
                  <span>{branchTopic(branch)}</span>
                </span>
              ))}
            </div>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {taskApprovals.length > 0 ? (
            <Button
              data-testid="kanban-detail-open-approvals"
              onClick={onOpenApprovals}
              size="sm"
              type="button"
              variant="outline"
            >
              <EditorialIcon iconKey="ShieldAlert" />
              <span>Phê duyệt ({taskApprovals.length})</span>
            </Button>
          ) : null}
          <Button
            data-testid="kanban-detail-open-chat"
            onClick={() => onOpenChat(task.taskId)}
            size="sm"
            type="button"
            variant="primary"
          >
            <EditorialIcon iconKey="MessagesSquare" />
            <span>Mở phiên chat</span>
          </Button>
          <Button
            aria-label="Đóng chi tiết tác vụ"
            data-testid="kanban-task-detail-close"
            onClick={onClose}
            size="icon-sm"
            title="Đóng chi tiết"
            type="button"
            variant="quiet"
          >
            <EditorialIcon iconKey="X" />
          </Button>
        </div>
      </div>

      {card.attentionReason || card.quotaResetHint ? (
        <div
          className="mt-2.5 flex flex-wrap items-center gap-2 rounded-md border border-status-needs-you/40 bg-[color-mix(in_srgb,var(--color-status-needs-you)_8%,transparent)] px-3 py-2 text-xs"
          role="status"
        >
          <EditorialIcon className="text-status-needs-you" iconKey="ShieldAlert" />
          {card.attentionReason ? <span className="font-medium text-foreground">{card.attentionReason}</span> : null}
          {card.quotaResetHint ? <span className="text-muted-foreground">· {card.quotaResetHint}</span> : null}
        </div>
      ) : null}

      {task.prompt ? (
        <p className="mt-2.5 line-clamp-2 text-xs leading-relaxed text-muted-foreground" title={task.prompt}>
          {task.prompt}
        </p>
      ) : null}

      {taskApprovals.length > 0 ? (
        <div className="mt-3 space-y-1.5" data-testid="kanban-detail-approvals">
          <div className="text-2xs font-medium uppercase tracking-wide text-muted-foreground">
            Yêu cầu chờ phê duyệt ({taskApprovals.length})
          </div>
          <div className="grid gap-1.5 sm:grid-cols-2">
            {taskApprovals.map((approval, index) => (
              <div
                className="rounded-md border border-border bg-background/70 px-2.5 py-2 text-xs"
                key={`${approval.kind}-${approval.identifier}-${index}`}
              >
                <div className="flex items-center justify-between gap-2">
                  <strong className="truncate font-medium text-foreground">{approval.title}</strong>
                  <span className="shrink-0 rounded bg-raised px-1.5 py-0.5 font-mono text-2xs text-status-needs-you">
                    {approval.kind}
                  </span>
                </div>
                {approval.description ? (
                  <p className="mt-0.5 line-clamp-2 text-2xs text-muted-foreground">{approval.description}</p>
                ) : null}
              </div>
            ))}
          </div>
        </div>
      ) : null}

      <div className="mt-3 space-y-1.5" data-testid="kanban-detail-lanes">
        <div className="flex items-center justify-between text-2xs font-medium uppercase tracking-wide text-muted-foreground">
          <span>Làn điều phối &amp; Worker ({laneEntries.length})</span>
          {card.candidateRevision ? (
            <span className="font-mono text-passive" title={card.candidateRevision}>
              Revision: {card.candidateRevision.slice(0, 12)}
            </span>
          ) : null}
        </div>
        {laneEntries.length === 0 ? (
          <p className="rounded-md border border-border bg-background/50 px-3 py-2 text-xs text-muted-foreground">
            Phiên trực tiếp — chưa tách làn điều phối.
          </p>
        ) : (
          <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">
            {laneEntries.map(({ lane, branchName, workerState, verdict }) => (
              <article
                className="space-y-1 rounded-md border border-border bg-background/70 px-3 py-2 text-xs"
                data-testid={`kanban-detail-lane-${lane.laneId}`}
                key={lane.laneId}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-2xs font-semibold text-foreground">
                    {lane.role ?? 'LANE'}
                  </span>
                  <span className="rounded bg-raised px-1.5 py-0.5 font-mono text-2xs text-muted-foreground">
                    {lane.status ?? 'CREATED'}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-2xs text-muted-foreground">
                  {lane.model ? <span className="font-mono">{lane.model}</span> : null}
                  {lane.effort ? <span>· {lane.effort}</span> : null}
                  {workerState ? (
                    <span className="rounded bg-raised px-1.5 py-0.5 font-mono text-foreground">
                      Worker: {workerState}
                    </span>
                  ) : null}
                  {verdict ? (
                    <span className="rounded bg-raised px-1.5 py-0.5 font-mono text-status-ready">
                      {verdict.role ? `${verdict.role}: ${verdict.decision}` : verdict.decision}
                    </span>
                  ) : null}
                </div>
                {branchName ? (
                  <div className="flex items-center gap-1 font-mono text-2xs text-muted-foreground" title={branchName}>
                    <GitBranchBoardIcon className="size-icon-2xs shrink-0" />
                    <span className="truncate">{branchTopic(branchName)}</span>
                  </div>
                ) : null}
                {lane.candidateRevision ? (
                  <div className="font-mono text-2xs text-passive" title={lane.candidateRevision}>
                    Rev: {lane.candidateRevision.slice(0, 12)}
                  </div>
                ) : null}
                {lane.diffSummary ? (
                  <p className="line-clamp-2 text-2xs text-muted-foreground">{lane.diffSummary}</p>
                ) : null}
                {lane.waitingOnLaneIds && lane.waitingOnLaneIds.length > 0 ? (
                  <p className="text-2xs text-status-needs-you">
                    Đang chờ làn: {lane.waitingOnLaneIds.join(', ')}
                  </p>
                ) : null}
              </article>
            ))}
          </div>
        )}
      </div>
    </aside>
  );
}

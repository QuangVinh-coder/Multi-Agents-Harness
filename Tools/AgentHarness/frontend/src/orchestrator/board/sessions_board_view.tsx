/**
 * Lưới Kanban 4 cột chuyển thể từ Orchestrator
 * (`packages/product-ui/src/SessionsBoardView.tsx`,
 * Apache-2.0, commit 3bb5062fc20b2333f6114b79158c98ac6b9982b0).
 * Thay đổi: tách riêng phần lưới cột từ SessionsBoardView.tsx, chuẩn hóa tên biến/props theo BR-026.
 */
import { Fragment, type ReactNode } from 'react';
import { cn } from '../shared_utilities.ts';
import { toKanbanColumn, type KanbanColumn, type KanbanColumnView } from './board_presentation.ts';
import { boardSessionNeedsAttention, type BoardSessionPresentation } from './session_card_view.tsx';
import './board_styles.css';

export interface BoardColumnLabels {
  columnAria: (label: string) => string;
  emptyColumn?: string;
}

export interface SessionsBoardGridViewProperties<
  TSession extends BoardSessionPresentation = BoardSessionPresentation,
> {
  columns: KanbanColumnView[];
  labels: BoardColumnLabels;
  renderSessionCard: (session: TSession) => ReactNode;
  sessions: TSession[];
}

/** Hiển thị lưới 4 cột dọc chia đường kẻ mảnh và đường gạch ngang đầu cột theo bố cục Orchestrator. */
export function SessionsBoardGridView<TSession extends BoardSessionPresentation>({
  columns,
  labels,
  renderSessionCard,
  sessions,
}: SessionsBoardGridViewProperties<TSession>) {
  const byColumn = new Map<KanbanColumn, TSession[]>();
  for (const session of sessions) {
    const column = toKanbanColumn(session.kanbanColumn, session.status);
    const sessionsForColumn = byColumn.get(column);
    if (sessionsForColumn) sessionsForColumn.push(session);
    else byColumn.set(column, [session]);
  }

  return (
    <div
      className="board-horizontal-scrollbar scrollbar-none h-full overflow-x-auto overflow-y-hidden"
      data-testid="board-horizontal-scroll"
    >
      <div className="relative grid h-full min-w-[64rem] grid-cols-4 divide-x divide-border-strong xl:min-w-0">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-12 z-10 border-t border-border-strong"
        />
        {columns.map((column) => (
          <BoardColumnView
            column={column}
            key={column.column}
            labels={labels}
            renderSessionCard={renderSessionCard}
            sessions={byColumn.get(column.column) ?? []}
          />
        ))}
      </div>
    </div>
  );
}

function BoardColumnView<TSession extends BoardSessionPresentation>({
  column,
  labels,
  renderSessionCard,
  sessions,
}: {
  column: KanbanColumnView;
  labels: BoardColumnLabels;
  renderSessionCard: (session: TSession) => ReactNode;
  sessions: TSession[];
}) {
  const orderedSessions = [...sessions].sort((leftSession, rightSession) => {
    const attentionPriority =
      Number(boardSessionNeedsAttention(rightSession)) - Number(boardSessionNeedsAttention(leftSession));
    return attentionPriority || rightSession.updatedAt.localeCompare(leftSession.updatedAt);
  });

  return (
    <section
      aria-label={labels.columnAria(column.label)}
      className="flex min-w-0 flex-col overflow-hidden"
      data-testid={column.columnTestId ?? 'board-column'}
      data-column={column.column}
    >
      <div className="flex h-12 shrink-0 items-center gap-2.5 px-4">
        <span
          data-testid="board-column-swatch"
          className="size-[var(--size-swatch)] rounded-full"
          style={{ backgroundColor: column.dot }}
        />
        <span className={cn('text-xs font-medium', column.titleClassName)}>{column.label}</span>
        <span
          className="ml-auto tabular-nums text-xs leading-none text-passive"
          data-testid={column.countTestId}
        >
          {orderedSessions.length}
        </span>
      </div>
      <div className="scrollbar-none min-h-0 flex-1 overflow-y-auto px-3 pb-3 pt-3">
        <div className="flex min-h-full flex-col gap-2.5">
          {orderedSessions.length === 0 && labels.emptyColumn ? (
            <p className="py-4 text-center text-xs text-muted-foreground">{labels.emptyColumn}</p>
          ) : (
            orderedSessions.map((session) => (
              <Fragment key={session.id}>{renderSessionCard(session)}</Fragment>
            ))
          )}
        </div>
      </div>
    </section>
  );
}

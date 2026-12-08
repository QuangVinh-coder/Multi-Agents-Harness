/**
 * Thành phần phụ trợ cho thẻ Board Kanban chuyển thể từ Orchestrator
 * (`packages/product-ui/src/SessionsBoardView.tsx` & `UserAvatar.tsx`,
 * Apache-2.0, commit 3bb5062fc20b2333f6114b79158c98ac6b9982b0).
 * Thay đổi: tách khối PR/metric/avatar để giữ session_card_view.tsx gọn dưới 550 dòng và tuân thủ BR-026.
 */
import { Fragment, forwardRef, type ComponentType, type HTMLAttributes, type ReactNode } from 'react';
import { GitPullRequestBoardIcon, MessageSquareBoardIcon } from '../icons/board_icons.tsx';
import { cn } from '../shared_utilities.ts';
import { attentionZone, type KanbanColumn, type SessionActivity, type SessionStatus } from './board_presentation.ts';

export type ExternalLinkTelemetryIdentifier =
  | 'board.issue_link'
  | 'board.pr_link'
  | 'board.pr_comments'
  | 'inspector.pr_link';

export interface ExternalLinkProperties {
  ariaLabel?: string;
  children: ReactNode;
  className?: string;
  href: string;
  section?: 'comments';
  stopPropagation?: boolean;
  telemetryId?: ExternalLinkTelemetryIdentifier;
  title?: string;
}

export type ExternalLinkComponent = ComponentType<ExternalLinkProperties>;

/** Liên kết mặc định an toàn khi caller không truyền cầu mở trình duyệt ngoài. */
export function DefaultExternalLink({
  ariaLabel,
  children,
  className,
  href,
  stopPropagation,
  telemetryId,
  title,
}: ExternalLinkProperties) {
  return (
    <a
      aria-label={ariaLabel}
      className={className}
      data-telemetry-id={telemetryId}
      href={href}
      onClick={(event) => {
        if (stopPropagation) event.stopPropagation();
      }}
      ref={(anchorElement) => {
        if (anchorElement) anchorElement.setAttribute('rel', 'noreferrer noopener');
      }}
      target="_blank"
      title={title}
    >
      {children}
    </a>
  );
}

export interface BoardSessionStatusPresentation {
  className: string;
  indicatorClassName: string;
  label: string;
  tone?: string;
}

export type BoardPullRequestState = 'closed' | 'open' | 'draft' | 'merged';

export interface BoardReviewerPresentation {
  id: string;
}

export interface BoardPullRequestPresentation {
  commentCount?: number;
  number: number;
  reviewers?: BoardReviewerPresentation[];
  state: BoardPullRequestState;
  url: string;
}

export interface BoardTrackerIssue {
  number: number;
  repository: string;
  url: string;
  intake?: boolean;
}

export type BoardPullRequestProgress = Record<BoardPullRequestState, number> & { total: number };

export interface BoardUsagePresentation {
  accessibleLabel: string;
  compactLabel: string;
}

export interface BoardPullRequestLabels {
  more?: (count: number) => string;
  progress?: (progress: BoardPullRequestProgress) => string;
  short: string;
  showLess?: string;
  states: Record<BoardPullRequestState, string>;
}

export interface BoardSessionPresentation {
  activity?: SessionActivity;
  branch?: string;
  id: string;
  kanbanColumn?: KanbanColumn;
  displayStatus?: string;
  pullRequestMix?: { lead?: string; detail: string };
  statusReadiness?: 'checking' | 'ready' | 'unavailable';
  isTerminated?: boolean;
  provider: string;
  status: SessionStatus;
  statusPresentation?: BoardSessionStatusPresentation;
  plainSurface?: boolean;
  title: string;
  trackerIssue?: BoardTrackerIssue;
  updatedAt: string;
  lastUserMessageAt?: string;
}

/** Ảnh đại diện ký tự đầu cho reviewer/agent không phụ thuộc URL ảnh ngoài. */
export function SessionUserAvatar({ name, className }: { name: string; className?: string }) {
  const initials =
    name
      .replace(/^@/, '')
      .trim()
      .split(/[-_\s]+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase() ?? '')
      .join('') || '?';

  return (
    <span
      aria-hidden="true"
      className={cn(
        'relative inline-flex size-icon-sm shrink-0 items-center justify-center overflow-hidden rounded-full bg-muted text-micro font-semibold text-muted-foreground',
        className,
      )}
    >
      {initials}
    </span>
  );
}

/** Xác định thẻ có cần nổi bật cảnh báo "Cần bạn" hay không. */
export function boardSessionNeedsAttention(session: BoardSessionPresentation): boolean {
  if (session.statusReadiness && session.statusReadiness !== 'ready') return false;
  if (session.statusPresentation) return false;
  if (session.kanbanColumn === 'needs_you') return true;
  switch (session.displayStatus) {
    case 'Blocked':
    case 'Needs input':
    case 'CI failing':
    case 'Merge conflicts':
    case 'Changes requested':
      return true;
    case undefined:
      return attentionZone(session.status) === 'action' || session.activity?.state === 'blocked';
    default:
      return false;
  }
}

export const SessionUsageMetricView = forwardRef<
  HTMLSpanElement,
  { usage: BoardUsagePresentation } & HTMLAttributes<HTMLSpanElement>
>(({ className, usage, ...restAttributes }, forwardedReference) => (
  <span
    {...restAttributes}
    className={cn(
      'inline-flex shrink-0 items-center gap-1 whitespace-nowrap font-sans text-2xs text-muted-foreground',
      className,
    )}
    ref={forwardedReference}
  >
    <span className="sr-only">{usage.accessibleLabel}</span>
    <span aria-hidden="true">{usage.compactLabel}</span>
  </span>
));
SessionUsageMetricView.displayName = 'SessionUsageMetricView';

export const BOARD_MERGED_PULL_REQUEST_LIMIT = 3;
export const BOARD_TOTAL_PULL_REQUEST_LIMIT = 6;

export interface LimitedBoardPullRequests<T extends { state: BoardPullRequestState }> {
  hiddenCount: number;
  visible: T[];
}

/** Giới hạn số lượng PR hiển thị trên thẻ khi một phiên có quá nhiều mục đã gộp. */
export function limitBoardPullRequests<T extends { state: BoardPullRequestState }>(
  pullRequests: readonly T[],
  options: { mergedLimit?: number; totalLimit?: number } = {},
): LimitedBoardPullRequests<T> {
  const mergedLimit = Math.max(0, options.mergedLimit ?? BOARD_MERGED_PULL_REQUEST_LIMIT);
  const totalLimit = Math.max(0, options.totalLimit ?? BOARD_TOTAL_PULL_REQUEST_LIMIT);
  const open: T[] = [];
  const draft: T[] = [];
  const merged: T[] = [];
  const closed: T[] = [];

  for (const item of pullRequests) {
    if (item.state === 'open') open.push(item);
    else if (item.state === 'draft') draft.push(item);
    else if (item.state === 'merged') merged.push(item);
    else closed.push(item);
  }

  if (pullRequests.length <= totalLimit && merged.length + closed.length <= mergedLimit) {
    return { hiddenCount: 0, visible: [...pullRequests] };
  }

  let remaining = totalLimit;
  const visibleOpen = open.slice(0, remaining);
  remaining -= visibleOpen.length;
  const visibleDraft = draft.slice(0, remaining);
  remaining -= visibleDraft.length;
  let settledBudget = Math.min(mergedLimit, remaining);
  const mergedTake = Math.min(merged.length, settledBudget);
  const visibleMerged = mergedTake > 0 ? merged.slice(-mergedTake) : [];
  settledBudget -= visibleMerged.length;
  const closedTake = Math.min(closed.length, settledBudget);
  const visibleClosed = closedTake > 0 ? closed.slice(-closedTake) : [];
  const visible = [...visibleOpen, ...visibleDraft, ...visibleMerged, ...visibleClosed];
  return { hiddenCount: pullRequests.length - visible.length, visible };
}

export interface BoardPullRequestGroupModel {
  pullRequests: BoardPullRequestPresentation[];
  state: BoardPullRequestState;
}

/** Gom các PR theo trạng thái để hiển thị theo nhóm gọn gàng trên thẻ. */
export function groupBoardPullRequests(pullRequests: BoardPullRequestPresentation[]): BoardPullRequestGroupModel[] {
  const groups = new Map<BoardPullRequestState, BoardPullRequestGroupModel>();
  for (const item of pullRequests) {
    const group = groups.get(item.state);
    if (group) group.pullRequests.push(item);
    else groups.set(item.state, { state: item.state, pullRequests: [item] });
  }
  return Array.from(groups.values());
}

/** Đếm tổng số PR theo từng trạng thái cho chân thẻ khi phiên đã kết thúc. */
export function countBoardPullRequests(pullRequests: BoardPullRequestPresentation[]): BoardPullRequestProgress {
  const progress: BoardPullRequestProgress = { closed: 0, draft: 0, merged: 0, open: 0, total: pullRequests.length };
  for (const item of pullRequests) progress[item.state] += 1;
  return progress;
}

function lifecycleClassName(state: BoardPullRequestState): string {
  if (state === 'draft') return 'text-passive';
  if (state === 'merged') return 'text-status-merged';
  if (state === 'closed') return 'text-error';
  return 'text-success';
}

/** Hiển thị một nhóm PR cùng trạng thái trên thẻ Board. */
export function BoardPullRequestGroup({
  externalLink: ExternalLink,
  group,
  labels,
}: {
  externalLink: ExternalLinkComponent;
  group: BoardPullRequestGroupModel;
  labels: BoardPullRequestLabels;
}) {
  const statusLabel = labels.states[group.state];
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
      {group.pullRequests.map((item) => {
        const hasComments = (item.commentCount ?? 0) > 0;
        return (
          <Fragment key={item.url || item.number}>
            <ExternalLink
              ariaLabel={`PR #${item.number} ${statusLabel}`}
              className="pr-link inline-flex min-w-0 max-w-full shrink-0 items-center gap-x-2 py-0.5 hover:underline"
              href={item.url}
              stopPropagation
              telemetryId="board.pr_link"
            >
              <GitPullRequestBoardIcon aria-hidden="true" className={cn('size-icon-sm shrink-0', lifecycleClassName(group.state))} />
              <span className="sr-only">{labels.short}</span>
              <span className="truncate font-sans text-xs font-medium text-foreground">#{item.number}</span>
              <span className="sr-only">{statusLabel}</span>
              {hasComments ? (
                <div className="-ml-0.5 flex shrink-0 items-center pl-1">
                  {(item.reviewers ?? []).slice(0, 3).map((reviewer, index) => (
                    <SessionUserAvatar
                      className={cn('size-5 rounded-full border-2 border-surface ring-1 ring-border', index > 0 && '-ml-1.5')}
                      key={`${reviewer.id}-${index}`}
                      name={reviewer.id}
                    />
                  ))}
                </div>
              ) : null}
            </ExternalLink>
            {hasComments ? (
              <ExternalLink
                ariaLabel={`${item.commentCount} nhận xét tại #${item.number}`}
                className="pr-link ml-auto inline-flex shrink-0 items-center gap-1 text-xs tabular-nums text-muted-foreground hover:underline"
                href={item.url}
                section="comments"
                stopPropagation
                telemetryId="board.pr_comments"
              >
                <MessageSquareBoardIcon aria-hidden="true" className="size-icon-2xs" />
                {item.commentCount}
              </ExternalLink>
            ) : null}
          </Fragment>
        );
      })}
    </div>
  );
}

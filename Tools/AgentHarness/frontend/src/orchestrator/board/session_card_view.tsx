/**
 * Thẻ hiển thị từng phiên làm việc trên Board Kanban chuyển thể từ Orchestrator
 * (`packages/product-ui/src/SessionsBoardView.tsx`,
 * Apache-2.0, commit 3bb5062fc20b2333f6114b79158c98ac6b9982b0).
 * Thay đổi: tách riêng từ SessionsBoardView.tsx, chuẩn hóa tên biến/props theo BR-026, gỡ Electron/i18next.
 */
import { useState, type ReactNode } from 'react';
import {
  CircleDotBoardIcon,
  GitBranchBoardIcon,
  LoaderCircleBoardIcon,
} from '../icons/board_icons.tsx';
import { cn } from '../shared_utilities.ts';
import {
  BoardPullRequestGroup,
  boardSessionNeedsAttention,
  countBoardPullRequests,
  DefaultExternalLink,
  groupBoardPullRequests,
  limitBoardPullRequests,
  SessionUsageMetricView,
  type BoardPullRequestLabels,
  type BoardPullRequestPresentation,
  type BoardSessionPresentation,
  type BoardUsagePresentation,
  type ExternalLinkComponent,
} from './board_card_parts.tsx';
import {
  branchTopic,
  defaultProductUITranslator,
  getDisplayStatusLabel,
  getKanbanColumnView,
  getSessionStatusView,
  toKanbanColumn,
  type ProductUITranslator,
} from './board_presentation.ts';
import './board_styles.css';

export {
  boardSessionNeedsAttention,
  countBoardPullRequests,
  groupBoardPullRequests,
  limitBoardPullRequests,
  SessionUsageMetricView,
  SessionUserAvatar,
  type BoardPullRequestLabels,
  type BoardPullRequestPresentation,
  type BoardPullRequestProgress,
  type BoardPullRequestState,
  type BoardReviewerPresentation,
  type BoardSessionPresentation,
  type BoardSessionStatusPresentation,
  type BoardTrackerIssue,
  type BoardUsagePresentation,
  type ExternalLinkComponent,
  type ExternalLinkProperties,
} from './board_card_parts.tsx';

const IN_PROGRESS_DISPLAY_STATUSES = new Set<string>([
  'Working',
  'Fixing CI failures',
  'Addressing comments',
  'Reviewing',
  'Retrying review',
  'Đang làm',
]);

function sameLabel(firstLabel: string, secondLabel: string): boolean {
  const normalize = (value: string) =>
    value
      .toLowerCase()
      .replace(/^(feat|fix|chore|refactor|session)\//, '')
      .replace(/[^a-z0-9]+/g, '');
  return normalize(firstLabel) === normalize(secondLabel);
}

export interface SessionCardViewProperties {
  action?: ReactNode;
  artifacts?: ReactNode;
  branchAction?: ReactNode;
  branchIcon?: ReactNode;
  branchLabel?: ReactNode;
  cardTestId?: string;
  compact?: boolean;
  error?: string;
  externalLink?: ExternalLinkComponent;
  footer?: ReactNode;
  interactive?: boolean;
  labels: {
    formatTime: (timestamp: string) => string;
    intakeIssue: (identifier: string) => string;
    issue?: (identifier: string) => string;
    pullRequest: BoardPullRequestLabels;
    updatedAt: (timestamp: string) => string;
  };
  onOpen?: () => void;
  overlay?: ReactNode;
  pullRequests?: BoardPullRequestPresentation[];
  renderAvatar: (provider: string) => ReactNode;
  still?: boolean;
  renderUsage?: (usage: BoardUsagePresentation) => ReactNode;
  resource?: BoardUsagePresentation & { tone?: 'neutral' | 'warning' | 'critical' };
  selected?: boolean;
  session: BoardSessionPresentation;
  tag?: ReactNode;
  translate?: ProductUITranslator;
  usage?: BoardUsagePresentation;
}

/** Hiển thị một thẻ tác vụ/phiên theo bố cục thẻ Board chuẩn của Orchestrator. */
export function SessionCardView({
  action,
  artifacts,
  branchAction,
  branchIcon,
  branchLabel,
  cardTestId,
  compact = false,
  error,
  externalLink = DefaultExternalLink,
  footer,
  interactive = true,
  labels,
  onOpen,
  overlay,
  pullRequests = [],
  renderAvatar,
  renderUsage = (usage) => <SessionUsageMetricView usage={usage} />,
  resource,
  selected,
  session,
  tag,
  still = false,
  translate,
  usage,
}: SessionCardViewProperties) {
  const translateStatus = translate ?? defaultProductUITranslator;
  const badge = getSessionStatusView(session.status, translate);
  const statusPresentation = session.statusPresentation;
  const needsAttention = boardSessionNeedsAttention(session);
  const column = getKanbanColumnView(toKanbanColumn(session.kanbanColumn, session.status), translate);
  const statusClassName =
    session.displayStatus === 'Closed without merge'
      ? 'text-status-exited'
      : session.displayStatus === 'Merged'
        ? 'text-status-merged'
        : (session.displayStatus ? session.displayStatus === 'Mergeable' : session.status === 'mergeable')
          ? 'text-success'
          : (session.statusPresentation?.className ?? column.titleClassName);
  const branch = session.branch ?? '';
  const topic = branchTopic(branch);
  const showBranch =
    Boolean(branchLabel) || (branch !== '' && !sameLabel(topic, session.title) && !sameLabel(topic, session.id));
  const renderedStatusLabel =
    session.statusReadiness === 'checking'
      ? translateStatus('session.statusChecking')
      : session.statusReadiness === 'unavailable'
        ? translateStatus('session.statusUnavailable')
        : (statusPresentation?.label ??
            session.pullRequestMix?.lead ??
            (session.displayStatus ? getDisplayStatusLabel(session.displayStatus, translate) : badge.label));
  const statusDetail =
    session.statusReadiness !== 'checking' && session.statusReadiness !== 'unavailable' && !statusPresentation
      ? session.pullRequestMix?.detail
      : undefined;
  const isFinishedForPullRequestProgress =
    session.status === 'terminated' || (session.status === 'merged' && session.isTerminated === true);
  const pullRequestProgressLabel =
    pullRequests.length > 0 && isFinishedForPullRequestProgress
      ? labels.pullRequest.progress?.(countBoardPullRequests(pullRequests))
      : undefined;
  const showStatusLoader =
    session.statusReadiness === 'checking' ||
    (session.statusReadiness !== 'unavailable' &&
      !needsAttention &&
      (session.displayStatus
        ? IN_PROGRESS_DISPLAY_STATUSES.has(session.displayStatus) || session.activity?.state === 'active'
        : session.status === 'working' || session.status === 'review_pending'));

  const listSelection = selected !== undefined;
  const statusLabel = (
    <span
      className={cn(
        'inline-flex min-w-0 max-w-full items-center text-2xs font-medium',
        needsAttention ? 'text-status-needs-you' : statusClassName,
      )}
      data-kanban-column={statusPresentation ? undefined : column.column}
      data-testid="session-status"
    >
      {showStatusLoader ? (
        <span aria-hidden="true" className="mr-1 block size-icon-2xs animate-spin align-middle">
          <LoaderCircleBoardIcon className="size-full" />
        </span>
      ) : null}
      <span className="min-w-0 truncate" title={statusDetail ? `${renderedStatusLabel} · ${statusDetail}` : undefined}>
        {renderedStatusLabel}
        {statusDetail ? <span className="text-muted-foreground"> · {statusDetail}</span> : null}
      </span>
    </span>
  );
  const metrics = (
    <>
      {resource ? (
        <SessionUsageMetricView
          className={cn(resource.tone === 'critical' && 'text-destructive', resource.tone === 'warning' && 'text-warning')}
          data-resource-tone={resource.tone ?? 'neutral'}
          data-testid="session-resource"
          usage={resource}
        />
      ) : null}
      {resource ? <span aria-hidden="true" className="text-border-strong">·</span> : null}
      {usage ? renderUsage(usage) : null}
      {usage ? <span aria-hidden="true" className="text-border-strong">·</span> : null}
      <span className="tabular-nums text-muted-foreground" title={labels.updatedAt(session.updatedAt)}>
        {labels.formatTime(session.updatedAt)}
      </span>
    </>
  );

  const [pullRequestsExpanded, setPullRequestsExpanded] = useState(false);
  const limitedPullRequests = limitBoardPullRequests(pullRequests);
  const hasOverflowPullRequests = limitedPullRequests.hiddenCount > 0;
  const visiblePullRequests =
    pullRequestsExpanded || !hasOverflowPullRequests ? pullRequests : limitedPullRequests.visible;
  const pullRequestGroups = groupBoardPullRequests(visiblePullRequests)
    .flatMap((group) => {
      const compactGroup = group.pullRequests.filter((item) => (item.commentCount ?? 0) === 0);
      const commented = group.pullRequests.filter((item) => (item.commentCount ?? 0) > 0);
      return [
        ...(compactGroup.length > 0 ? [{ ...group, pullRequests: compactGroup }] : []),
        ...commented.map((item) => ({ ...group, pullRequests: [item] })),
      ];
    })
    .map((group) => (
      <BoardPullRequestGroup
        externalLink={externalLink}
        group={group}
        key={`${group.state}-${group.pullRequests.map((item) => item.url || item.number).join('-')}`}
        labels={labels.pullRequest}
      />
    ));

  const ExternalLink = externalLink;
  const issueLink = session.trackerIssue ? (
    <ExternalLink
      ariaLabel={(session.trackerIssue.intake ? labels.intakeIssue : (labels.issue ?? labels.intakeIssue))(
        `${session.trackerIssue.repository}#${session.trackerIssue.number}`,
      )}
      className="inline-flex min-w-0 max-w-full items-center gap-x-2 self-start py-0.5 hover:underline"
      href={session.trackerIssue.url}
      stopPropagation
      telemetryId="board.issue_link"
    >
      <CircleDotBoardIcon className="size-icon-sm shrink-0" />
      <span className="truncate text-xs font-medium text-foreground">#{session.trackerIssue.number}</span>
    </ExternalLink>
  ) : null;

  const pullRequestOverflowToggle = hasOverflowPullRequests ? (
    <button
      aria-expanded={pullRequestsExpanded}
      className="self-start rounded-sm py-0.5 text-2xs text-muted-foreground hover:text-foreground hover:underline"
      data-testid="session-pr-overflow-toggle"
      onClick={(event) => {
        event.stopPropagation();
        setPullRequestsExpanded((current) => !current);
      }}
      type="button"
    >
      {pullRequestsExpanded
        ? (labels.pullRequest.showLess ?? 'Thu gọn')
        : (labels.pullRequest.more
            ? labels.pullRequest.more(limitedPullRequests.hiddenCount)
            : `+${limitedPullRequests.hiddenCount} thêm`)}
    </button>
  ) : null;

  const branchRow = showBranch ? (
    <>
      {branchIcon ?? <GitBranchBoardIcon aria-hidden="true" className="size-icon-2xs shrink-0" />}
      {branchLabel ?? <span className="truncate text-muted-foreground" title={branch}>{topic}</span>}
      {branchAction}
    </>
  ) : null;

  return (
    <div
      onClick={interactive ? onOpen : undefined}
      data-board-card="true"
      data-telemetry-id={interactive ? 'board.card' : undefined}
      role={interactive || still ? undefined : 'listitem'}
      className={cn(
        still
          ? 'relative w-full rounded-lg bg-popover text-left'
          : listSelection
            ? 'group relative w-full rounded-lg border border-border text-left'
            : 'group relative w-full rounded-lg border border-border text-left transition-[background-color,box-shadow,transform] duration-fast ease-out',
        !still && ((session.plainSurface ? undefined : badge.cardClassName) ?? 'border-border bg-surface'),
        interactive &&
          (listSelection
            ? 'cursor-pointer'
            : 'cursor-pointer hover:bg-interactive-hover focus-within:bg-interactive-hover active:scale-[0.99] has-[button:active]:scale-100 has-[a:active]:scale-100'),
        needsAttention &&
          (still
            ? 'bg-[color-mix(in_srgb,var(--color-status-needs-you)_10%,var(--popover))]'
            : 'animate-attention-card-pulse border-status-needs-you bg-[color-mix(in_srgb,var(--color-status-needs-you)_8%,var(--color-surface))]'),
        selected && 'border-border-strong bg-interactive-hover',
        compact && 'h-full',
      )}
      data-selected={selected || undefined}
      data-testid={cardTestId ?? 'board-session-card'}
      data-session-id={session.id}
    >
      {interactive && onOpen && !listSelection ? (
        <button aria-label={session.title} className="pointer-events-none absolute inset-0 outline-none" type="button" />
      ) : null}
      <div className={still ? 'px-3 pb-1.5 pt-2.5' : compact ? 'px-3 py-2' : 'px-3.5 pb-2.5 pt-2.5'}>
        {tag ? (
          <div className="mb-1.5 flex min-w-0" data-testid="board-session-tag">
            {tag}
          </div>
        ) : null}
        <div className={cn('flex min-w-0 items-center', still ? 'gap-2' : 'gap-2.5')}>
          {renderAvatar(session.provider)}
          <div
            className="min-w-0 flex-1 line-clamp-2 overflow-hidden text-balance text-sm-md font-semibold leading-tight tracking-tight text-foreground"
            title={session.title}
          >
            {session.title}
          </div>
          {overlay || action ? (
            <div className="relative z-10 -mr-1 shrink-0 self-center">
              {overlay}
              {action}
            </div>
          ) : null}
        </div>
        {compact ? (
          <div className="mt-1 flex min-w-0 flex-col gap-1 text-2xs text-muted-foreground" data-testid="session-card-meta">
            {issueLink}
            <div className="flex min-h-5 min-w-0 items-center gap-2">
              <div className="flex min-w-0 flex-1 items-center gap-1.5 font-sans">{branchRow}</div>
              <div className="flex min-w-0 max-w-[70%] items-center justify-end gap-2 whitespace-nowrap">
                {statusLabel}
                <div className="flex shrink-0 items-center gap-2">{metrics}</div>
              </div>
            </div>
            {pullRequestGroups.length > 0 ? (
              <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-0.5">
                {pullRequestGroups}
                {pullRequestOverflowToggle}
              </div>
            ) : null}
          </div>
        ) : showBranch ? (
          <div className={cn('flex min-w-0 items-center gap-1.5 font-sans text-2xs text-muted-foreground', still ? 'mt-1' : 'mt-1.5')}>
            {branchRow}
          </div>
        ) : null}
        {compact && pullRequestProgressLabel ? (
          <div className="mt-1 min-w-0 truncate text-2xs text-muted-foreground" data-testid="session-pr-progress" title={pullRequestProgressLabel}>
            {pullRequestProgressLabel}
          </div>
        ) : null}
      </div>
      {!compact && (issueLink || pullRequests.length > 0) && (
        <div className={cn('flex min-w-0 flex-col gap-1.5 pb-1', still ? 'px-3' : 'px-3.5')}>
          <div className="flex min-w-0 flex-col gap-y-1 font-sans text-2xs text-muted-foreground">
            {issueLink}
            {pullRequestGroups}
            {pullRequestOverflowToggle}
          </div>
        </div>
      )}
      {artifacts ? <div className={cn('relative z-10 min-w-0 pb-2', compact ? 'px-3' : 'px-3.5')}>{artifacts}</div> : null}
      {compact ? null : (
        <div
          className={cn(
            'grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2',
            still ? 'px-3 pb-2.5 pt-1' : 'border-t border-border px-3.5 py-2.5',
          )}
        >
          <div className="flex min-w-0 flex-1">{statusLabel}</div>
          <div className="ml-auto flex shrink-0 items-center gap-2 whitespace-nowrap text-2xs text-muted-foreground">
            {metrics}
          </div>
          {pullRequestProgressLabel ? (
            <div className="col-span-2 min-w-0 truncate text-2xs text-muted-foreground" data-testid="session-pr-progress" title={pullRequestProgressLabel}>
              {pullRequestProgressLabel}
            </div>
          ) : null}
        </div>
      )}
      {error ? (
        <div className="border-t border-border px-3.5 py-1.5 text-2xs text-destructive" role="alert">
          {error}
        </div>
      ) : null}
      {footer}
    </div>
  );
}

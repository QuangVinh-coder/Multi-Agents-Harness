/**
 * Myna UI drawings (MIT, @mynaui/icons-react) và các nét fallback lucide từ Orchestrator
 * (packages/product-ui/src/icons.tsx, Apache-2.0, commit 3bb5062).
 * Thay đổi: chuẩn hóa tên biến/props theo BR-026 của Multi-Agents-Harness.
 */
import type { ReactNode, SVGAttributes } from 'react';
import { cn } from '../shared_utilities.ts';

type BoardSvgProperties = SVGAttributes<SVGSVGElement>;

const CROP_VIEWBOX = '1.2 1.2 21.6 21.6';
const CROP_STROKE = '1.35';

function BoardIconFrame({
  children,
  className,
  frame = 'crop',
  iconName,
  ...restAttributes
}: BoardSvgProperties & {
  children: ReactNode;
  frame?: 'crop' | 'full';
  iconName: string;
}) {
  return (
    <svg
      aria-hidden="true"
      className={cn('icon', `icon-${iconName}`, className)}
      fill="none"
      height="24"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth={frame === 'crop' ? CROP_STROKE : '1.5'}
      viewBox={frame === 'crop' ? CROP_VIEWBOX : '0 0 24 24'}
      width="24"
      xmlns="http://www.w3.org/2000/svg"
      {...restAttributes}
    >
      {children}
    </svg>
  );
}

export function ChevronBoardIcon({
  direction,
  ...restAttributes
}: BoardSvgProperties & {
  direction: 'down' | 'right' | 'up';
}) {
  return (
    <BoardIconFrame frame="full" iconName={`chevron-${direction}`} {...restAttributes}>
      {direction === 'down' ? (
        <path d="m6 9 6 6 6-6" />
      ) : direction === 'up' ? (
        <path d="m18 15-6-6-6 6" />
      ) : (
        <path d="m9 18 6-6-6-6" />
      )}
    </BoardIconFrame>
  );
}

export function BotBoardIcon(restAttributes: BoardSvgProperties) {
  return (
    <BoardIconFrame frame="full" iconName="bot" {...restAttributes}>
      <path d="M12 8V4H8" />
      <rect width="16" height="12" x="4" y="8" rx="2" />
      <path d="M2 14h2" />
      <path d="M20 14h2" />
      <path d="M9 13v2" />
      <path d="M15 13v2" />
    </BoardIconFrame>
  );
}

export function CheckBoardIcon(restAttributes: BoardSvgProperties) {
  return (
    <BoardIconFrame frame="full" iconName="check" {...restAttributes}>
      <path d="M20 6 9 17l-5-5" />
    </BoardIconFrame>
  );
}

export function CircleDotBoardIcon(restAttributes: BoardSvgProperties) {
  return (
    <BoardIconFrame iconName="circle-dot" {...restAttributes}>
      <circle cx="12" cy="12" r="10" />
      <circle cx="12" cy="12" r="1" />
    </BoardIconFrame>
  );
}

export function GitBranchBoardIcon(restAttributes: BoardSvgProperties) {
  return (
    <BoardIconFrame iconName="git-branch" {...restAttributes}>
      <path d="M6 15a3 3 0 1 1 0 6 3 3 0 0 1 0-6" />
      <path d="M18 9a3 3 0 1 1 0-6 3 3 0 0 1 0 6m0 0a9 9 0 0 1-9 9m-3-3V3" />
    </BoardIconFrame>
  );
}

export function GitPullRequestBoardIcon(restAttributes: BoardSvgProperties) {
  return (
    <BoardIconFrame iconName="git-pull-request" {...restAttributes}>
      <path d="M6 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6m12 12a3 3 0 1 0 0-6 3 3 0 0 0 0 6M6 9v12m12-6V7.5a2 2 0 0 0-2-2h-2.5" />
      <path d="M14.5 8 12 5.5 14.5 3" />
    </BoardIconFrame>
  );
}

export function LoaderCircleBoardIcon(restAttributes: BoardSvgProperties) {
  return (
    <BoardIconFrame iconName="loader-circle" {...restAttributes}>
      <path d="M12 3v3m6.366-.366-2.12 2.12M21 12h-3m.366 6.366-2.12-2.12M12 21v-3m-6.366.366 2.12-2.12M3 12h3m-.366-6.366 2.12 2.12" />
    </BoardIconFrame>
  );
}

export function MessageSquareBoardIcon(restAttributes: BoardSvgProperties) {
  return (
    <BoardIconFrame frame="full" iconName="message-square" {...restAttributes}>
      <path d="M3.464 16.828C2 15.657 2 14.771 2 11s0-5.657 1.464-6.828C4.93 3 7.286 3 12 3s7.071 0 8.535 1.172S22 7.229 22 11s0 4.657-1.465 5.828C19.072 18 16.714 18 12 18c-2.51 0-3.8 1.738-6 3v-3.212c-1.094-.163-1.899-.45-2.536-.96" />
    </BoardIconFrame>
  );
}

export function CheckStateBoardIcon({
  state,
  ...restAttributes
}: BoardSvgProperties & {
  state: 'failed' | 'running' | 'pending' | 'passed' | 'skipped';
}) {
  return (
    <BoardIconFrame frame="full" iconName={`check-${state}`} strokeWidth="2" {...restAttributes}>
      {state === 'running' ? (
        <>
          <circle cx="12" cy="12" opacity="0.3" r="10" />
          <path d="M22 12A10 10 0 0 0 12 2" />
        </>
      ) : (
        <circle cx="12" cy="12" r="10" />
      )}
      {state === 'passed' ? <path d="m8.5 12.5 2.5 2.5 4.5-5" /> : null}
      {state === 'failed' ? <path d="m15 9-6 6m0-6 6 6" /> : null}
      {state === 'pending' ? <path d="M12 7v5l3 2" /> : null}
      {state === 'skipped' ? <path d="m8.5 15.5 7-7" /> : null}
    </BoardIconFrame>
  );
}

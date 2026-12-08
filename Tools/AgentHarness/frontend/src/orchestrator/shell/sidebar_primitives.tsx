/**
 * Các hàng điều hướng, tiêu đề nhóm gập mở và hàng dự án/tác vụ chuyển thể từ Orchestrator
 * (`Sidebar.tsx`, Apache-2.0, commit 3bb5062) sang chuẩn Multi-Agents-Harness.
 */
import type { ReactNode } from 'react';
import { EditorialIcon, type EditorialIconKey } from '../icons/editorial_icons.tsx';
import { cn } from '../shared_utilities.ts';
import { NAV_ROW_HIGHLIGHT_HOST_CLASS, NavRowHighlight } from '../ui/nav_row_highlight.tsx';

const SIDEBAR_ROW_BASE_CLASS =
  'flex h-8.5 w-full items-center gap-2.5 rounded-lg border-0 bg-transparent px-2.5 text-left text-sm font-medium text-sidebar-foreground/85 transition-none [&_svg]:size-4 [&_svg]:shrink-0';

const SECTION_HEADER_CLASS =
  'flex h-7.5 w-full min-w-0 items-center gap-2 rounded-md border-0 bg-transparent px-2.5 text-xs font-medium text-muted-foreground [&_svg]:size-3.5 [&_svg]:shrink-0';

export interface SidebarNavigationRowProperties {
  iconKey: EditorialIconKey;
  label: string;
  active: boolean;
  testIdentifier: string;
  onClick: () => void;
  trailing?: ReactNode;
  className?: string;
}

/** Hàng điều hướng chính trong sidebar sử dụng nền phủ tức thì NavRowHighlight. */
export function SidebarNavigationRow({
  iconKey,
  label,
  active,
  testIdentifier,
  onClick,
  trailing,
  className,
}: SidebarNavigationRowProperties) {
  return (
    <button
      type="button"
      className={cn(SIDEBAR_ROW_BASE_CLASS, NAV_ROW_HIGHLIGHT_HOST_CLASS, className)}
      data-testid={testIdentifier}
      data-active={active ? 'true' : undefined}
      aria-current={active ? 'page' : undefined}
      onClick={onClick}
    >
      <NavRowHighlight active={active} />
      <span className="relative z-[1] inline-flex shrink-0 items-center justify-center text-muted-foreground group-data-[active=true]/nav-row:text-foreground">
        <EditorialIcon iconKey={iconKey} />
      </span>
      <span className="relative z-[1] min-w-0 flex-1 truncate">{label}</span>
      {trailing ? <span className="relative z-[1] ml-auto shrink-0">{trailing}</span> : null}
    </button>
  );
}

export interface SidebarSectionDisclosureProperties {
  label: string;
  open: boolean;
  onToggle: () => void;
  trailing?: ReactNode;
  className?: string;
}

/** Tiêu đề nhóm có thể gập/mở theo phong cách Orchestrator kèm nút hành động phụ bên phải. */
export function SidebarSectionDisclosure({
  label,
  open,
  onToggle,
  trailing,
  className,
}: SidebarSectionDisclosureProperties) {
  return (
    <div
      className={cn(
        SECTION_HEADER_CLASS,
        NAV_ROW_HIGHLIGHT_HOST_CLASS,
        'gap-0 rounded-lg pl-0 pr-1',
        className,
      )}
    >
      <NavRowHighlight />
      <button
        type="button"
        aria-expanded={open}
        aria-label={label}
        className="relative z-[1] flex min-w-0 flex-1 items-center gap-1.5 self-stretch border-0 bg-transparent pl-2.5 pr-1.5 text-left text-xs font-medium text-muted-foreground hover:bg-transparent! hover:text-foreground"
        onClick={onToggle}
      >
        <span className="truncate">{label}</span>
        <EditorialIcon
          iconKey="ChevronRight"
          className={cn('size-3.5 shrink-0 transition-transform duration-150', open && 'rotate-90')}
        />
      </button>
      {trailing ? <span className="relative z-[1] shrink-0">{trailing}</span> : null}
    </div>
  );
}

export interface SidebarProjectRowProperties {
  projectName: string;
  projectPath: string;
  active: boolean;
  expanded: boolean;
  disabled: boolean;
  vcsBadge: string;
  stackBadge: string;
  compact: boolean;
  onSelect: () => void;
  onToggleExpand?: () => void;
}

/** Hàng dự án giữ nguyên selector .project-button / .project-badges để tương thích bộ test tự động. */
export function SidebarProjectRow({
  projectName,
  projectPath,
  active,
  expanded,
  disabled,
  vcsBadge,
  stackBadge,
  compact,
  onSelect,
  onToggleExpand,
}: SidebarProjectRowProperties) {
  return (
    <div
      className={cn(
        'project-entry group/project relative flex min-w-0 items-center rounded-lg transition-none',
        active && 'bg-interactive-active',
      )}
    >
      <button
        type="button"
        title={projectPath}
        disabled={disabled}
        data-project-row-trigger=""
        data-active={active ? 'true' : undefined}
        aria-current={active ? 'true' : undefined}
        className={cn(
          'project-button flex h-8.5 min-w-0 flex-1 items-center gap-2 rounded-lg border-0 bg-transparent px-2.5 text-left text-sm font-medium text-sidebar-foreground/85 hover:bg-transparent! hover:text-foreground',
          NAV_ROW_HIGHLIGHT_HOST_CLASS,
        )}
        onClick={onSelect}
      >
        <NavRowHighlight active={active} disabled={disabled} />
        <span
          aria-hidden="true"
          className="relative z-[1] inline-flex size-4 shrink-0 items-center justify-center text-muted-foreground"
        >
          <span className="project-row-folder inline-flex transition-opacity duration-100">
            <EditorialIcon iconKey={expanded ? 'FolderOpen' : 'Folder'} />
          </span>
          {onToggleExpand ? (
            <span
              className={cn(
                'project-row-chevron absolute inline-flex items-center justify-center transition-[opacity,transform] duration-150',
                expanded && 'rotate-90',
              )}
              onClick={(event) => {
                event.stopPropagation();
                onToggleExpand();
              }}
            >
              <EditorialIcon iconKey="ChevronRight" className="size-3.5" />
            </span>
          ) : null}
        </span>
        <span className="grow relative z-[1] truncate">{projectName}</span>
      </button>
      {!compact ? (
        <span className="project-badges relative z-[1] flex max-w-[44%] shrink-0 items-center gap-1 pr-1.5">
          <span className="badge tag">{vcsBadge}</span>
          <span className="badge tag">{stackBadge}</span>
        </span>
      ) : null}
    </div>
  );
}

export interface SidebarTaskRowProperties {
  taskId: string;
  title: string;
  createdAt?: string;
  active: boolean;
  pending: boolean;
  confirmingDeletion: boolean;
  errorMessage: string;
  onSelect: () => void;
  onRequestDelete: () => void;
  onConfirmDelete: () => void;
  onCancelDelete: () => void;
}

/** Hàng tác vụ/phiên dưới cây dự án với chấm trạng thái, ngày tạo và xác nhận xóa tại chỗ. */
export function SidebarTaskRow({
  taskId,
  title,
  createdAt,
  active,
  pending,
  confirmingDeletion,
  errorMessage,
  onSelect,
  onRequestDelete,
  onConfirmDelete,
  onCancelDelete,
}: SidebarTaskRowProperties) {
  return (
    <li className="thread-entry group/task-row relative py-0.5" data-task-id={taskId}>
      <button
        type="button"
        className={cn(
          'thread-button flex min-h-8 w-full min-w-0 items-center gap-2 rounded-lg border-0 bg-transparent px-2 py-1 text-left text-[13px] font-normal text-sidebar-foreground/80 hover:bg-transparent! hover:text-foreground',
          NAV_ROW_HIGHLIGHT_HOST_CLASS,
        )}
        aria-label={title}
        title={title}
        data-active={active ? 'true' : undefined}
        aria-current={active ? 'true' : undefined}
        onClick={onSelect}
      >
        <NavRowHighlight active={active} />
        <span className="relative z-[1] inline-flex shrink-0 items-center justify-center">
          <span
            aria-hidden="true"
            className={cn(
              'size-1.5 rounded-full',
              active ? 'bg-foreground' : 'bg-muted-foreground/55',
            )}
          />
        </span>
        <span className="thread-label grow relative z-[1] min-w-0">
          <span className="block truncate">{title}</span>
          {createdAt ? (
            <time className="block text-[10px] text-muted-foreground" dateTime={createdAt}>
              {new Date(createdAt).toLocaleDateString('vi-VN')}
            </time>
          ) : null}
        </span>
      </button>
      <button
        type="button"
        className="thread-delete inline-flex size-7 shrink-0 items-center justify-center rounded-md border-0 bg-transparent p-0 text-muted-foreground opacity-70 transition-opacity hover:bg-interactive-hover hover:text-foreground hover:opacity-100 focus-visible:opacity-100"
        aria-label={`Xóa phiên ${title}`}
        title={`Xóa phiên ${title}`}
        disabled={pending}
        onClick={onRequestDelete}
      >
        <EditorialIcon iconKey="X" className="size-3.5" />
      </button>
      {confirmingDeletion ? (
        <div className="thread-confirm col-span-full mt-1 flex flex-wrap gap-1 px-2 pb-1">
          <button
            type="button"
            className="rounded-md border border-border bg-secondary px-2 py-1 text-xs font-medium text-foreground hover:bg-interactive-hover"
            disabled={pending}
            onClick={onConfirmDelete}
          >
            Xác nhận xóa
          </button>
          <button
            type="button"
            className="rounded-md border border-transparent bg-transparent px-2 py-1 text-xs text-muted-foreground hover:bg-interactive-hover hover:text-foreground"
            onClick={onCancelDelete}
          >
            Hủy
          </button>
        </div>
      ) : null}
      {confirmingDeletion && errorMessage ? (
        <p className="error col-span-full px-2 text-xs text-destructive" role="alert">
          {errorMessage}
        </p>
      ) : null}
    </li>
  );
}

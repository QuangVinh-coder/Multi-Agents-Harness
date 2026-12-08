/**
 * Thanh tiêu đề cửa sổ Windows chuyển thể từ Orchestrator (`WindowTitlebar.tsx`, Apache-2.0, commit 3bb5062).
 * Thay đổi: dùng cầu nối Tauri v2 (`plugin:window|*`), tách phóng to cửa sổ khỏi chế độ tập trung 1 panel, giữ BrandMark Harness.
 */
import { Copy, Minus, Square, X } from 'lucide-react';
import { useMemo, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { BrandMark } from '../../application/desktop_icons.tsx';
import {
  createHarnessPlatformBridge,
  startDraggingDesktopWindow,
  type HarnessPlatformBridge,
} from '../../services/tauri_window.ts';
import { EditorialIcon } from '../icons/editorial_icons.tsx';
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip.tsx';

const INTERACTIVE_TITLEBAR_SELECTOR =
  'button, input, select, textarea, a, label, [role="button"], [role="menuitem"], [popover], .window-titlebar__actions, .window-titlebar__controls';

export interface WindowTitlebarProperties {
  title: string;
  viewLabel?: string;
  sidebarExpanded: boolean;
  sidebarLabel: string;
  onToggleSidebar: () => void;
  compactDesktop: boolean;
  actions?: ReactNode;
  platformBridge?: HarnessPlatformBridge;
}

/** Kiểm tra phần tử đích có phải nút hay vùng điều khiển không được kích hoạt kéo cửa sổ. */
function isInteractiveTitlebarTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(INTERACTIVE_TITLEBAR_SELECTOR) !== null;
}

/** Hiển thị thanh tiêu đề gắn nút đóng/mở sidebar, tên dự án và bộ điều khiển cửa sổ Windows. */
export function WindowTitlebar({
  title,
  viewLabel,
  sidebarExpanded,
  sidebarLabel,
  onToggleSidebar,
  compactDesktop,
  actions,
  platformBridge: providedBridge,
}: WindowTitlebarProperties) {
  const defaultBridge = useMemo(() => createHarnessPlatformBridge(), []);
  const platformBridge = providedBridge ?? defaultBridge;
  const [windowMaximized, setWindowMaximized] = useState(false);

  /** Bắt đầu kéo cửa sổ Tauri khi nhấn giữ chuột trái trên vùng trống thanh tiêu đề. */
  function handleTitlebarPointerDown(event: ReactPointerEvent<HTMLElement>) {
    if (!platformBridge.isDesktopShell || event.button !== 0 || !event.isPrimary || event.detail > 1) return;
    if (isInteractiveTitlebarTarget(event.target)) return;
    if (providedBridge) {
      void providedBridge.startWindowDrag();
    } else {
      startDraggingDesktopWindow();
    }
  }

  /** Phóng to hoặc khôi phục cửa sổ khi nhấp đúp vùng trống thanh tiêu đề, tách biệt khỏi chế độ 1 panel. */
  function handleTitlebarDoubleClick(event: ReactPointerEvent<HTMLElement>) {
    if (!platformBridge.isDesktopShell || isInteractiveTitlebarTarget(event.target)) return;
    setWindowMaximized((previousState) => !previousState);
    void platformBridge.toggleMaximizeWindow();
  }

  /** Đổi trạng thái phóng to/khôi phục cửa sổ khi bấm nút điều khiển Windows. */
  function handleToggleMaximizeClick() {
    setWindowMaximized((previousState) => !previousState);
    void platformBridge.toggleMaximizeWindow();
  }

  return (
    <header
      className="window-titlebar desktop-header"
      data-tauri-drag-region=""
      data-testid="window-titlebar"
      onDoubleClick={handleTitlebarDoubleClick}
      onPointerDown={handleTitlebarPointerDown}
    >
      <div className="window-titlebar__brand brand">
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              className="window-titlebar__toggle"
              title={sidebarLabel}
              aria-label={sidebarLabel}
              aria-expanded={sidebarExpanded}
              data-testid="toggle-sidebar"
              onClick={onToggleSidebar}
            >
              <EditorialIcon iconKey="PanelLeft" className="window-titlebar__toggle-icon" />
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom">{sidebarLabel}</TooltipContent>
        </Tooltip>
        <BrandMark />
        <div className="project-heading flex min-w-0 items-center gap-2">
          <h1 className="truncate text-[13px] font-semibold tracking-tight text-foreground">{title}</h1>
          {viewLabel ? (
            <span className="hidden shrink-0 rounded-md border border-border bg-secondary/70 px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground sm:inline-flex">
              {viewLabel}
            </span>
          ) : null}
        </div>
      </div>

      <div className="window-titlebar__spacer" data-tauri-drag-region="" />

      {actions ? <div className="window-titlebar__actions header-actions">{actions}</div> : null}

      {compactDesktop ? (
        <div className="window-titlebar__controls" role="group" aria-label="Điều khiển cửa sổ">
          <button
            type="button"
            className="window-titlebar__control"
            title="Thu nhỏ"
            aria-label="Thu nhỏ"
            data-testid="window-minimize"
            onClick={() => {
              void platformBridge.minimizeWindow();
            }}
          >
            <Minus aria-hidden="true" className="window-titlebar__control-icon" />
          </button>
          <button
            type="button"
            className="window-titlebar__control"
            title={windowMaximized ? 'Khôi phục' : 'Phóng to hoặc khôi phục'}
            aria-label={windowMaximized ? 'Khôi phục' : 'Phóng to hoặc khôi phục'}
            data-testid="window-maximize"
            onClick={handleToggleMaximizeClick}
          >
            {windowMaximized ? (
              <Copy aria-hidden="true" className="window-titlebar__control-icon window-titlebar__control-icon--maximize" />
            ) : (
              <Square aria-hidden="true" className="window-titlebar__control-icon window-titlebar__control-icon--maximize" />
            )}
          </button>
          <button
            type="button"
            className="window-titlebar__control window-titlebar__control--close"
            title="Đóng ứng dụng"
            aria-label="Đóng ứng dụng"
            data-testid="window-close"
            onClick={() => {
              void platformBridge.closeWindow();
            }}
          >
            <X aria-hidden="true" className="window-titlebar__control-icon" />
          </button>
        </div>
      ) : null}
    </header>
  );
}

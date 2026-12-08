/**
 * Cụm nút tùy chọn vùng làm việc trên thanh tiêu đề (toàn màn hình 1 panel, giao diện sáng/tối, Startup Doctor, đăng xuất).
 */
import { DesktopIcon } from '../../application/desktop_icons.tsx';
import type { WorkspaceView } from '../../application/project_sidebar.tsx';
import type { DesktopPreferences } from '../../services/desktop_preferences.ts';

export interface WorkspaceTitlebarActionsProperties {
  compactDesktop: boolean;
  controlToggleExpanded: boolean;
  controlLabel: string;
  chatFullscreen: boolean;
  controlFullscreen: boolean;
  theme: DesktopPreferences['theme'];
  currentView: WorkspaceView;
  toolsView: 'rules' | 'doctor';
  onToggleControl: () => void;
  onToggleChatFullscreen: () => void;
  onToggleControlFullscreen: () => void;
  onToggleTheme: () => void;
  onToggleDoctor: () => void;
  onLogout: () => void;
}

/** Hiển thị nút đóng/mở Control Center cùng nhóm tùy chọn nhanh theo chế độ desktop hoặc trình duyệt. */
export function WorkspaceTitlebarActions({
  compactDesktop,
  controlToggleExpanded,
  controlLabel,
  chatFullscreen,
  controlFullscreen,
  theme,
  currentView,
  toolsView,
  onToggleControl,
  onToggleChatFullscreen,
  onToggleControlFullscreen,
  onToggleTheme,
  onToggleDoctor,
  onLogout,
}: WorkspaceTitlebarActionsProperties) {
  const chatFullscreenLabel = chatFullscreen ? 'Thoát toàn màn hình Chat' : 'Toàn màn hình Chat';
  const controlFullscreenLabel = controlFullscreen ? 'Thoát toàn màn hình điều khiển' : 'Toàn màn hình điều khiển';
  const themeLabel = theme === 'dark' ? 'Giao diện sáng' : 'Giao diện tối';

  const workspaceOptionButtons = (
    <>
      <button
        type="button"
        className="ghost icon-button"
        title={chatFullscreenLabel}
        aria-label={chatFullscreenLabel}
        data-testid="fullscreen-chat"
        aria-pressed={chatFullscreen}
        onClick={onToggleChatFullscreen}
      >
        <DesktopIcon name={chatFullscreen ? 'shrink' : 'expand'} />
        {compactDesktop && <span>{chatFullscreenLabel}</span>}
      </button>
      <button
        type="button"
        className="ghost icon-button"
        title={controlFullscreenLabel}
        aria-label={controlFullscreenLabel}
        data-testid="fullscreen-control"
        aria-pressed={controlFullscreen}
        onClick={onToggleControlFullscreen}
      >
        <DesktopIcon name={controlFullscreen ? 'shrink' : 'expand'} />
        {compactDesktop && <span>{controlFullscreenLabel}</span>}
      </button>
      <button
        type="button"
        className="ghost icon-button"
        title={themeLabel}
        aria-label={themeLabel}
        data-testid="theme-toggle"
        aria-pressed={theme === 'light'}
        onClick={onToggleTheme}
      >
        <DesktopIcon name={theme === 'dark' ? 'sun' : 'moon'} />
        {compactDesktop && <span>{themeLabel}</span>}
      </button>
      <button
        type="button"
        className="ghost icon-button"
        title="Startup Doctor"
        aria-label="Startup Doctor"
        data-testid="btn-toggle-dev-drawer"
        aria-expanded={currentView === 'tools' && toolsView === 'doctor'}
        onClick={onToggleDoctor}
      >
        <DesktopIcon name="doctor" />
        {compactDesktop && <span>Startup Doctor</span>}
      </button>
      <button
        type="button"
        className="ghost icon-button"
        title="Đăng xuất"
        aria-label="Đăng xuất"
        data-testid="btn-logout"
        onClick={onLogout}
      >
        <DesktopIcon name="logout" />
        {compactDesktop && <span>Đăng xuất</span>}
      </button>
    </>
  );

  return (
    <>
      <button
        type="button"
        className="ghost icon-button"
        title={controlLabel}
        aria-label={controlLabel}
        data-testid="toggle-control"
        aria-expanded={controlToggleExpanded}
        onClick={onToggleControl}
      >
        <DesktopIcon name="control" />
      </button>
      {compactDesktop ? (
        <div className="workspace-options">
          <button
            type="button"
            className="ghost compact-button"
            popoverTarget="native-workspace-options"
            data-testid="workspace-options"
          >
            Tùy chọn
          </button>
          <div
            id="native-workspace-options"
            className="workspace-options-popover"
            popover="auto"
            onClick={(event) => {
              if (event.target instanceof Element && event.target.closest('button')) {
                event.currentTarget.hidePopover();
              }
            }}
          >
            {workspaceOptionButtons}
          </div>
        </div>
      ) : (
        workspaceOptionButtons
      )}
    </>
  );
}

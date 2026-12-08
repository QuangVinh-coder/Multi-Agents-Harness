/**
 * Thanh điều hướng dự án, cây phiên/tác vụ và mục quản trị dùng chung trạng thái workspace.
 * Cấu trúc và thẩm mỹ chuyển thể từ Orchestrator (`Sidebar.tsx`, Apache-2.0, commit 3bb5062).
 */
import { useRef, useState, type ReactNode } from 'react';
import { isNonemptyText, isRecord, type WorkspaceProject, type WorkspaceTask } from '../contracts/workspace_state.ts';
import type { EditorialIconKey } from '../orchestrator/icons/editorial_icons.tsx';
import { EditorialIcon } from '../orchestrator/icons/editorial_icons.tsx';
import {
  SidebarNavigationRow,
  SidebarProjectRow,
  SidebarSectionDisclosure,
  SidebarTaskRow,
} from '../orchestrator/shell/sidebar_primitives.tsx';
import { describeRequestError, HarnessRequestError, type HarnessClient } from '../services/harness_client.ts';

export type WorkspaceView = 'board' | 'chat' | 'usage' | 'settings' | 'accounts' | 'routing' | 'remote' | 'tools';

interface ProjectSidebarProperties {
  client: HarnessClient;
  activeProject: WorkspaceProject | null;
  projects: WorkspaceProject[];
  connected: boolean;
  compact: boolean;
  accountQuota: ReactNode;
  onLogout: () => void;
  tasks: WorkspaceTask[];
  taskId: string | null;
  currentView: WorkspaceView;
  onNavigate: (view: WorkspaceView) => void;
  onOpenProject: (projectPath: string) => Promise<void>;
  onSelectSession: (taskId: string | null) => void;
  onRefresh: () => Promise<void>;
}

interface NavigationEntry {
  value: WorkspaceView;
  label: string;
  testIdentifier: string;
  iconKey: EditorialIconKey;
}

const PRIMARY_NAVIGATION: NavigationEntry[] = [
  { value: 'board', label: 'Board', testIdentifier: 'nav-board', iconKey: 'LayoutGrid' },
  { value: 'chat', label: 'Chat', testIdentifier: 'nav-chat', iconKey: 'MessagesSquare' },
  { value: 'usage', label: 'Usage', testIdentifier: 'nav-usage', iconKey: 'Gauge' },
];

const MANAGEMENT_NAVIGATION: NavigationEntry[] = [
  { value: 'accounts', label: 'Tài khoản và hạn mức', testIdentifier: 'nav-accounts-usage', iconKey: 'Users' },
  { value: 'routing', label: 'Phân vai và model', testIdentifier: 'nav-role-routing', iconKey: 'SlidersHorizontal' },
  { value: 'remote', label: 'Truy cập từ xa', testIdentifier: 'nav-automation-remote', iconKey: 'Smartphone' },
  { value: 'tools', label: 'Luật, skill và nhật ký', testIdentifier: 'nav-rules-skills', iconKey: 'ScrollText' },
];

/** Định dạng nhãn VCS ngắn gọn cho từng dự án trong danh sách. */
function formatVersionControlBadge(versionControlType: WorkspaceProject['vcsType']): string {
  if (versionControlType === 'git') return 'Git';
  if (versionControlType === 'plastic') return 'Plastic';
  if (versionControlType === 'plain' || versionControlType === 'none') return 'Plain';
  return 'Chưa xác định VCS';
}

/** Hiển thị thanh bên Dự án -> Cây tác vụ -> Điều hướng Board/Chat/Usage và chân trang Cài đặt ghim cố định. */
export function ProjectSidebar(properties: ProjectSidebarProperties) {
  const {
    client,
    activeProject,
    projects,
    connected,
    compact,
    accountQuota,
    tasks,
    taskId,
    currentView,
    onNavigate,
    onOpenProject,
    onSelectSession,
    onRefresh,
    onLogout,
  } = properties;

  const projectPathInput = useRef<HTMLInputElement>(null);
  const projectPathDraft = useRef('');
  const [openingProjectForm, setOpeningProjectForm] = useState(false);
  const [projectsSectionOpen, setProjectsSectionOpen] = useState(true);
  const [tasksSectionOpen, setTasksSectionOpen] = useState(true);
  const [managementSectionOpen, setManagementSectionOpen] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [pending, setPending] = useState(false);
  const [confirmDeletion, setConfirmDeletion] = useState('');

  const normalizedSearch = searchQuery.trim().toLocaleLowerCase();
  const visibleTasks = tasks.filter(
    (task) => !normalizedSearch || (task.title + ' ' + (task.prompt ?? '')).toLocaleLowerCase().includes(normalizedSearch),
  );
  const defaultFallbackView: WorkspaceView = activeProject ? 'board' : 'chat';

  /** Thực thi thao tác bất đồng bộ trên server và hiển thị lỗi rõ ràng nếu thất bại. */
  async function performSidebarOperation(operation: () => Promise<void>) {
    if (pending) return;
    setPending(true);
    setErrorMessage('');
    try {
      await operation();
    } catch (error) {
      setErrorMessage(
        confirmDeletion && error instanceof HarnessRequestError && error.status === 409
          ? 'Không thể xóa phiên đã tích hợp, đã lưu trữ hoặc còn worker đang chạy (409).'
          : describeRequestError(error),
      );
    } finally {
      setPending(false);
    }
  }

  /** Chuyển màn hình chính hoặc quay lại màn hình mặc định khi bấm lại mục đang chọn. */
  function toggleNavigationTarget(target: WorkspaceView) {
    onNavigate(currentView === target ? defaultFallbackView : target);
  }

  /** Dựng danh sách hàng điều hướng theo cấu trúc NavRowHighlight đồng nhất. */
  function renderNavigationEntries(entries: NavigationEntry[]) {
    return entries.map((entry) => (
      <SidebarNavigationRow
        key={entry.value}
        iconKey={entry.iconKey}
        label={entry.label}
        active={currentView === entry.value}
        testIdentifier={entry.testIdentifier}
        onClick={() => toggleNavigationTarget(entry.value)}
      />
    ));
  }

  return (
    <aside
      className="project-sidebar project-sidebar-orchestrator workspace-panel flex h-full flex-col bg-sidebar text-sidebar-foreground select-none"
      aria-label="Dự án và phiên"
    >
      <div className="sidebar-top-action flex items-center gap-2 px-2.5 pt-2.5 pb-1.5">
        <button
          type="button"
          className="new-session-button flex h-8.5 flex-1 items-center justify-center gap-1.5 rounded-lg border border-border bg-secondary/75 px-2.5 text-[13px] font-medium text-foreground hover:bg-secondary"
          data-testid="btn-new-session"
          onClick={() => {
            onSelectSession(null);
            onNavigate('chat');
          }}
        >
          <EditorialIcon iconKey="Plus" className="size-3.5" />
          <span>{compact ? 'Phiên mới' : 'New Session'}</span>
        </button>
        <span className={`connection tag shrink-0${connected ? ' accent' : ''}`} role="status">
          <span className="dot" />
          {connected ? 'Live' : 'Standby'}
        </span>
      </div>

      <nav className="px-2 pb-1.5" aria-label="Không gian làm việc">
        <div className="nav-list grid gap-0.5">{renderNavigationEntries(PRIMARY_NAVIGATION)}</div>
      </nav>

      <div className="mx-2.5 border-t border-sidebar-border" />

      <div className="rail-body project-sidebar-scrollbar flex-1 min-h-0 overflow-y-auto px-2 py-2">
        <section className="space-y-1.5" data-testid="sidebar-projects">
          <SidebarSectionDisclosure
            label="Dự án"
            open={projectsSectionOpen}
            onToggle={() => setProjectsSectionOpen((previousOpen) => !previousOpen)}
            trailing={
              <button
                type="button"
                className="outline inline-flex h-6 items-center gap-1 rounded-md border border-transparent bg-transparent px-1.5 text-[11px] font-medium text-muted-foreground hover:bg-interactive-hover hover:text-foreground"
                aria-expanded={openingProjectForm}
                onClick={() => {
                  if (projectPathInput.current) projectPathDraft.current = projectPathInput.current.value;
                  setOpeningProjectForm(!openingProjectForm);
                }}
              >
                <EditorialIcon iconKey="Plus" className="size-3.5" />
                <span>Mở dự án</span>
              </button>
            }
          />

          {!activeProject ? <p className="standby-note small muted px-2.5">Chưa mở dự án</p> : null}

          {openingProjectForm ? (
            <form
              aria-label="Open Project"
              data-testid="form-open-project"
              className="grid gap-1.5 rounded-lg border border-border bg-background/50 p-2 text-xs"
              onSubmit={(event) => {
                event.preventDefault();
                const submittedPath = new FormData(event.currentTarget).get('projectPath');
                if (typeof submittedPath === 'string') {
                  projectPathDraft.current = submittedPath;
                  void performSidebarOperation(async () => {
                    await onOpenProject(submittedPath.trim());
                    setOpeningProjectForm(false);
                  });
                }
              }}
            >
              <label htmlFor="project-path" className="text-[11px] font-medium text-muted-foreground">
                Đường dẫn dự án
              </label>
              <input
                name="projectPath"
                id="project-path"
                data-testid="project-path"
                ref={projectPathInput}
                defaultValue={projectPathDraft.current}
                required
              />
              <div className="action-row">
                <button
                  type="button"
                  disabled={pending}
                  data-testid="browse-project"
                  onClick={() => {
                    const inputElement = projectPathInput.current;
                    void performSidebarOperation(async () => {
                      const pickResult = await client.request('/api/system/pick-folder', {
                        body: { title: 'Chọn thư mục dự án — Agent Harness' },
                      });
                      if (!isRecord(pickResult) || typeof pickResult.cancelled !== 'boolean') {
                        throw new Error('Không đọc được kết quả chọn thư mục.');
                      }
                      // Nếu form đã đóng hoặc picker bị hủy, giữ nguyên giá trị của trường hiện tại.
                      if (
                        inputElement &&
                        inputElement === projectPathInput.current &&
                        !pickResult.cancelled &&
                        isNonemptyText(pickResult.path)
                      ) {
                        inputElement.value = pickResult.path;
                      }
                    });
                  }}
                >
                  Chọn thư mục trên Windows...
                </button>
                <button type="submit" disabled={pending}>
                  Mở
                </button>
              </div>
            </form>
          ) : null}

          {projectsSectionOpen ? (
            <ul className="project-list plain-list grid gap-0.5">
              {projects.map((project) => {
                const isActiveProject = project.projectPath === activeProject?.projectPath;
                const projectTitle = project.projectName ?? project.displayName ?? project.projectPath;
                return (
                  <li key={project.projectPath}>
                    <SidebarProjectRow
                      projectName={projectTitle}
                      projectPath={project.projectPath}
                      active={isActiveProject}
                      expanded={isActiveProject && tasksSectionOpen}
                      disabled={pending}
                      vcsBadge={formatVersionControlBadge(project.vcsType)}
                      stackBadge={project.stack && project.stack !== 'UNKNOWN' ? project.stack : 'Chưa xác định stack'}
                      compact={compact}
                      onSelect={() => {
                        void performSidebarOperation(() => onOpenProject(project.projectPath));
                      }}
                      onToggleExpand={
                        isActiveProject
                          ? () => setTasksSectionOpen((previousOpen) => !previousOpen)
                          : undefined
                      }
                    />
                  </li>
                );
              })}
            </ul>
          ) : null}
        </section>

        <section className="mt-2.5 space-y-1.5" data-testid="chat-history">
          <SidebarSectionDisclosure
            label={compact ? 'Phiên' : 'Lịch sử đoạn chat'}
            open={tasksSectionOpen}
            onToggle={() => setTasksSectionOpen((previousOpen) => !previousOpen)}
          />
          {tasksSectionOpen ? (
            <div className="space-y-1.5 pl-1.5">
              <input
                className="session-search w-full rounded-md border border-border bg-background/70 px-2.5 py-1 text-xs text-foreground placeholder:text-muted-foreground"
                type="search"
                aria-label="Tìm phiên"
                placeholder="Tìm phiên"
                data-testid="chat-history-search"
                value={searchQuery}
                onInput={(event) => setSearchQuery(event.currentTarget.value)}
              />
              <ul className="plain-list ml-1.5 grid gap-0.5 border-l border-sidebar-border pl-2">
                {visibleTasks.map((task) => (
                  <SidebarTaskRow
                    key={task.taskId}
                    taskId={task.taskId}
                    title={task.title}
                    createdAt={task.createdAt}
                    active={taskId === task.taskId}
                    pending={pending}
                    confirmingDeletion={confirmDeletion === task.taskId}
                    errorMessage={errorMessage}
                    onSelect={() => {
                      onSelectSession(task.taskId);
                      onNavigate('chat');
                    }}
                    onRequestDelete={() => {
                      setErrorMessage('');
                      setConfirmDeletion(confirmDeletion === task.taskId ? '' : task.taskId);
                    }}
                    onConfirmDelete={() => {
                      void performSidebarOperation(async () => {
                        await client.request('/api/tasks/delete', { body: { taskId: task.taskId } });
                        if (taskId === task.taskId) onSelectSession(null);
                        await onRefresh();
                        setConfirmDeletion('');
                      });
                    }}
                    onCancelDelete={() => {
                      setErrorMessage('');
                      setConfirmDeletion('');
                    }}
                  />
                ))}
              </ul>
            </div>
          ) : null}
        </section>

        {!compact ? (
          <section className="mt-2.5 space-y-1">
            <SidebarSectionDisclosure
              label="Quản trị"
              open={managementSectionOpen}
              onToggle={() => setManagementSectionOpen((previousOpen) => !previousOpen)}
            />
            {managementSectionOpen ? (
              <div className="nav-list grid gap-0.5">{renderNavigationEntries(MANAGEMENT_NAVIGATION)}</div>
            ) : null}
          </section>
        ) : null}

        {errorMessage && !confirmDeletion ? (
          <p className="mt-2 px-2 text-xs text-destructive" role="alert">
            {errorMessage}
          </p>
        ) : null}
      </div>

      <footer className="rail-footer mt-auto flex flex-col gap-1 border-t border-sidebar-border px-2 py-2">
        {accountQuota}
        <SidebarNavigationRow
          iconKey="Settings"
          label="Cài đặt"
          active={currentView === 'settings'}
          testIdentifier="nav-settings"
          className="sidebar-settings-trigger"
          onClick={() => toggleNavigationTarget('settings')}
        />
        {compact ? (
          <details className="sidebar-settings" data-testid="sidebar-settings">
            <summary>Quản trị nhanh</summary>
            <nav className="nav-list grid gap-0.5" aria-label="Quản trị nhanh">
              {renderNavigationEntries(MANAGEMENT_NAVIGATION)}
            </nav>
          </details>
        ) : (
          <button
            type="button"
            className="ghost compact-button sidebar-logout flex w-full items-center justify-start gap-2 rounded-lg border-0 bg-transparent px-2.5 py-1.5 text-xs text-muted-foreground hover:bg-interactive-hover hover:text-foreground"
            onClick={onLogout}
          >
            <EditorialIcon iconKey="LogOut" className="size-3.5" />
            <span>Đăng xuất</span>
          </button>
        )}
      </footer>
    </aside>
  );
}

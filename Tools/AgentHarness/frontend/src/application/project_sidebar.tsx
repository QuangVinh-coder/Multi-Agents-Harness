/** Điều hướng dự án, phiên và các trang quản trị dùng cùng trạng thái workspace. */
import { useRef, useState, type ReactNode } from 'react';
import { isNonemptyText, isRecord, type WorkspaceProject, type WorkspaceTask } from '../contracts/workspace_state.ts';
import { describeRequestError, HarnessRequestError, type HarnessClient } from '../services/harness_client.ts';
import { DesktopIcon } from './desktop_icons.tsx';

export type WorkspaceView = 'chat' | 'accounts' | 'routing' | 'remote' | 'tools';

interface ProjectSidebarProperties {
  client: HarnessClient;
  activeProject: WorkspaceProject | null;
  projects: WorkspaceProject[];
  connected: boolean;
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

const navigation: { value: WorkspaceView; label: string; testIdentifier: string }[] = [
  { value: 'chat', label: 'Chat', testIdentifier: 'nav-chat' },
  { value: 'accounts', label: 'Tài khoản và hạn mức', testIdentifier: 'nav-accounts-usage' },
  { value: 'routing', label: 'Phân vai và model', testIdentifier: 'nav-role-routing' },
  { value: 'remote', label: 'Truy cập từ xa', testIdentifier: 'nav-automation-remote' },
  { value: 'tools', label: 'Luật, skill và nhật ký', testIdentifier: 'nav-rules-skills' },
];

/** Thực hiện thao tác dự án và phiên trên các nút thật. Hủy Browse vẫn giữ đường dẫn đã nhập. */
export function ProjectSidebar(properties: ProjectSidebarProperties) {
  const { client, activeProject, projects, connected, accountQuota, tasks, taskId, currentView, onNavigate,
    onOpenProject, onSelectSession, onRefresh, onLogout } = properties;
  const projectPathInput = useRef<HTMLInputElement>(null);
  const projectPathDraft = useRef('');
  const [opening, setOpening] = useState(false);
  const [search, setSearch] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [pending, setPending] = useState(false);
  const [confirmDeletion, setConfirmDeletion] = useState('');
  const visibleTasks = tasks.filter((task) =>
    (task.title + ' ' + (task.prompt ?? '')).toLocaleLowerCase().includes(search.toLocaleLowerCase()));

  /** Thao tác sidebar có thể thay đổi server, hiển thị lỗi trước khi người dùng thử lại. */
  async function perform(operation: () => Promise<void>) {
    if (pending) return;
    setPending(true);
    setErrorMessage('');
    try { await operation(); } catch (error) {
      setErrorMessage(confirmDeletion && error instanceof HarnessRequestError && error.status === 409
        ? 'Không thể xóa phiên đã tích hợp, đã lưu trữ hoặc còn worker đang chạy (409).'
        : describeRequestError(error));
    }
    finally { setPending(false); }
  }

  return <aside className="project-sidebar workspace-panel" aria-label="Dự án và phiên">
    <header className="rail-header">
      <div><h2>Workspace</h2><small className="muted">Dự án và phiên chat</small></div>
      <span className={`connection tag${connected ? ' accent' : ''}`} role="status"><span className="dot" />{connected ? 'Live' : 'Standby'}</span>
    </header>
    <div className="rail-body">
      <section className="sidebar-section" data-testid="sidebar-projects">
        <div className="row between"><h3 className="kicker">Dự án</h3>
        <button type="button" className="outline ghost compact-button" onClick={() => {
          if (projectPathInput.current) projectPathDraft.current = projectPathInput.current.value;
          setOpening(!opening);
        }}
          aria-expanded={opening}><DesktopIcon name="plus" />Mở dự án</button></div>
        {!activeProject && <p className="standby-note small muted">Chưa mở dự án</p>}
        {opening && <form aria-label="Open Project" data-testid="form-open-project" onSubmit={(event) => {
          event.preventDefault();
          const submittedPath = new FormData(event.currentTarget).get('projectPath');
          if (typeof submittedPath === 'string') {
            projectPathDraft.current = submittedPath;
            void perform(async () => { await onOpenProject(submittedPath.trim()); setOpening(false); });
          }
        }}>
          <label htmlFor="project-path">Đường dẫn dự án</label>
          <input name="projectPath" id="project-path" data-testid="project-path" ref={projectPathInput}
            defaultValue={projectPathDraft.current} required />
          <div className="action-row">
            <button type="button" disabled={pending} data-testid="browse-project" onClick={() => {
              const input = projectPathInput.current;
              void perform(async () => {
                const result = await client.request('/api/system/pick-folder', { body: { title: 'Chọn thư mục dự án — Agent Harness' } });
                if (!isRecord(result) || typeof result.cancelled !== 'boolean') throw new Error('Không đọc được kết quả chọn thư mục.');
                // Nếu form đã đóng hoặc picker bị hủy, giữ nguyên giá trị của trường hiện tại.
                if (input && input === projectPathInput.current && !result.cancelled && isNonemptyText(result.path)) {
                  input.value = result.path;
                }
              });
            }}>Chọn thư mục trên Windows...</button>
            <button type="submit" disabled={pending}>Mở</button>
          </div>
        </form>}
        <ul className="project-list plain-list nav-list">
          {projects.map((project) =>
            <li key={project.projectPath} className="project-entry"><button className="project-button nav-button" type="button" title={project.projectPath}
              aria-current={project.projectPath === activeProject?.projectPath ? 'true' : undefined}
              disabled={pending} onClick={() => {
              void perform(() => onOpenProject(project.projectPath));
            }}><DesktopIcon name="folder" /><span className="grow">{project.projectName ?? project.displayName ?? project.projectPath}</span></button>
              <span className="project-badges">
                <span className="badge tag">{project.vcsType === 'git' ? 'Git' : project.vcsType === 'plastic' ? 'Plastic' :
                  (project.vcsType === 'plain' || project.vcsType === 'none') ? 'Plain' : 'Chưa xác định VCS'}</span>
                <span className="badge tag">{project.stack && project.stack !== 'UNKNOWN' ? project.stack : 'Chưa xác định stack'}</span>
              </span>
            </li>)}
        </ul>
      </section>
      <button type="button" className="ghost compact-button new-session" data-testid="btn-new-session"
        onClick={() => {
          onSelectSession(null);
          onNavigate('chat');
        }}>+ New Session</button>
      <section className="sidebar-section" data-testid="chat-history">
        <h2 className="kicker">Lịch sử đoạn chat</h2>
        <input className="session-search" type="search" aria-label="Tìm phiên" placeholder="Tìm phiên" data-testid="chat-history-search" value={search}
          onInput={(event) => setSearch(event.currentTarget.value)} />
        <ul className="plain-list nav-list">
          {visibleTasks.map((task) => <li className="thread-entry" key={task.taskId} data-task-id={task.taskId}>
            <button type="button" className="thread-button nav-button" aria-label={task.title} title={task.title}
              aria-current={taskId === task.taskId ? 'true' : undefined} onClick={() => {
              onSelectSession(task.taskId); onNavigate('chat');
            }}><DesktopIcon name="chat" /><span className="thread-label grow">
              <span>{task.title}</span>
              {task.createdAt && <time dateTime={task.createdAt}>{new Date(task.createdAt).toLocaleDateString('vi-VN')}</time>}
            </span></button>
            <button type="button" className="thread-delete icon-button ghost" aria-label={`Xóa phiên ${task.title}`} title={`Xóa phiên ${task.title}`} disabled={pending}
              onClick={() => { setErrorMessage(''); setConfirmDeletion(confirmDeletion === task.taskId ? '' : task.taskId); }}><DesktopIcon name="close" /></button>
            {confirmDeletion === task.taskId && <div className="thread-confirm">
              <button type="button" disabled={pending} onClick={() => {
                void perform(async () => {
                  await client.request('/api/tasks/delete', { body: { taskId: task.taskId } });
                  if (taskId === task.taskId) onSelectSession(null);
                  await onRefresh(); setConfirmDeletion('');
                });
              }}>Xác nhận xóa</button>
              <button type="button" onClick={() => { setErrorMessage(''); setConfirmDeletion(''); }}>Hủy</button>
            </div>}
            {confirmDeletion === task.taskId && errorMessage && <p className="error" role="alert">{errorMessage}</p>}
          </li>)}
        </ul>
      </section>
      <nav className="sidebar-section" aria-label="Không gian làm việc">
        <h3 className="kicker">Điều hướng</h3><div className="nav-list">
        {navigation.map(({ value, label, testIdentifier }) => <button type="button" className="nav-button" key={value}
          data-testid={testIdentifier} aria-current={currentView === value ? 'page' : undefined}
          onClick={() => onNavigate(currentView === value ? 'chat' : value)}><DesktopIcon name={value} /><span>{label}</span></button>)}
        </div>
      </nav>
      {errorMessage && !confirmDeletion && <p role="alert">{errorMessage}</p>}
    </div>
    <footer className="rail-footer">
      {accountQuota}
      <button type="button" className="ghost compact-button sidebar-logout" onClick={onLogout}>
        <DesktopIcon name="logout" />Đăng xuất
      </button>
    </footer>
  </aside>;
}

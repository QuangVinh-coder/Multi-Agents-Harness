/** Kiểm dữ liệu workspace trước khi dùng đường dẫn, quyền và định danh do API hoặc storage trả về. */
export interface WorkspaceProject {
  projectId?: string;
  projectPath: string;
  displayName?: string;
  projectName?: string;
  vcsType?: string;
  stack?: string;
  dataClassification?: 'STANDARD' | 'WORK_CONFIDENTIAL';
}

export interface WorkspaceTask {
  taskId: string;
  title: string;
  prompt?: string;
  projectPath?: string | null;
  status?: string;
  createdAt?: string;
}

export interface WorkspaceState {
  tasks: WorkspaceTask[];
  projects?: WorkspaceProject[];
  recentProjects?: WorkspaceProject[];
  activeProject?: WorkspaceProject | null;
  activeProjectIdentifier?: string | null;
  lanes?: WorkspaceLane[];
}

export interface WorkspaceLane {
  laneId: string;
  taskId: string;
  role?: string;
  model?: string;
  effort?: string;
  status?: string;
  dependencyStatus?: string;
  missingPrerequisites?: string[];
  waitingOnLaneIds?: string[];
}

export interface ProjectSelection {
  projectId: string;
  taskId: string | null;
}

/** Thu hẹp một object JSON trước khi đọc trường. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Kiểm danh sách theo bộ kiểm cho từng phần tử, kể cả khi danh sách rỗng. */
export function isList<Element>(value: unknown, check: (element: unknown) => element is Element): value is Element[] {
  return Array.isArray(value) && value.every(check);
}

/** Kiểm giá trị chuỗi khác rỗng dùng cho định danh, nhãn và đường dẫn do server cấp. */
export function isNonemptyText(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

/** Kiểm project đang mở hoặc mục lịch sử project. */
export function isWorkspaceProject(value: unknown): value is WorkspaceProject {
  return isRecord(value) && isNonemptyText(value.projectPath) &&
    (value.projectId === undefined || isNonemptyText(value.projectId)) &&
    (value.displayName === undefined || typeof value.displayName === 'string') &&
    (value.projectName === undefined || typeof value.projectName === 'string') &&
    (value.dataClassification === undefined || value.dataClassification === 'STANDARD' ||
      value.dataClassification === 'WORK_CONFIDENTIAL') &&
    (value.vcsType === undefined || typeof value.vcsType === 'string') &&
    (value.stack === undefined || typeof value.stack === 'string');
}

/** Kiểm một mục hội thoại trước khi cho phép chọn hoặc xóa theo taskId. */
export function isWorkspaceTask(value: unknown): value is WorkspaceTask {
  return isRecord(value) && isNonemptyText(value.taskId) && typeof value.title === 'string' &&
    (value.prompt === undefined || typeof value.prompt === 'string') &&
    (value.projectPath === undefined || value.projectPath === null || isNonemptyText(value.projectPath)) &&
    (value.status === undefined || typeof value.status === 'string') &&
    (value.createdAt === undefined || (typeof value.createdAt === 'string' && Number.isFinite(Date.parse(value.createdAt))));
}

/** Kiểm snapshot workspace, chấp nhận trạng thái Standby khi chưa có project mở. */
export function isWorkspaceState(value: unknown): value is WorkspaceState {
  return isRecord(value) && isList(value.tasks, isWorkspaceTask) &&
    (value.projects === undefined || isList(value.projects, isWorkspaceProject)) &&
    (value.recentProjects === undefined || isList(value.recentProjects, isWorkspaceProject)) &&
    (value.activeProject === undefined || value.activeProject === null || isWorkspaceProject(value.activeProject)) &&
    (value.activeProjectIdentifier === undefined || value.activeProjectIdentifier === null ||
      (typeof value.activeProjectIdentifier === 'string' && /^[a-f0-9]{64}$/u.test(value.activeProjectIdentifier))) &&
    (value.lanes === undefined || isList(value.lanes, isWorkspaceLane));
}

/** Kiểm phạm vi lane trước khi dùng nó trong composer hoặc mở diff. */
export function isWorkspaceLane(value: unknown): value is WorkspaceLane {
  return isRecord(value) && isNonemptyText(value.laneId) && isNonemptyText(value.taskId) &&
    ['role', 'model', 'effort', 'status', 'dependencyStatus'].every((key) => value[key] === undefined || typeof value[key] === 'string') &&
    (value.missingPrerequisites === undefined || isList(value.missingPrerequisites, isNonemptyText)) &&
    (value.waitingOnLaneIds === undefined || isList(value.waitingOnLaneIds, isNonemptyText));
}

/** Kiểm lựa chọn khôi phục sau F5 trước khi đối chiếu nó với workspace hiện tại. */
export function isProjectSelection(value: unknown): value is ProjectSelection {
  return isRecord(value) && isNonemptyText(value.projectId) &&
    (value.taskId === null || isNonemptyText(value.taskId));
}

/** Dựng workspace ba vùng, điều phối phiên đăng nhập và lưu bố cục Desktop. */
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { fallbackModelPolicy } from '../../../src/controllers/browser/workspace_controller.js';
import {
  DEFAULT_OWNER_ROTATION_POLICY,
  isAccountProfiles,
  parseOwnerRotationPolicy,
  readAccountModels,
  type AccountModel,
  type AccountProfile,
  type OwnerRotationPolicy,
} from '../contracts/account_usage.ts';
import { isList, isNonemptyText, isProjectSelection, isRecord, isWorkspaceState, type ProjectSelection, type WorkspaceState } from '../contracts/workspace_state.ts';
import { buildChoicesByProfileId, isChoiceFastAvailable, readStoredComposerSelection } from '../chat/chat_composer.tsx';
import { ChatSession } from '../chat/chat_session.tsx';
import { AccountsAndUsage } from '../panels/accounts_and_usage.tsx';
import { readPendingApprovals, type PendingApproval } from '../panels/approvals_panel.tsx';
import { RemoteAccess } from '../panels/remote_access.tsx';
import { RoleRoutingMatrix } from '../panels/role_routing_matrix.tsx';
import { WorkspaceTools } from '../panels/workspace_tools.tsx';
import { readEventStream, ResyncRequiredError } from '../services/chat_event_stream.ts';
import { clampDesktopPreferences, readDesktopPreferences, readProjectRouting, writeDesktopPreferences, writeProjectRouting,
  type DesktopPreferences, type RoleRoute } from '../services/desktop_preferences.ts';
import {
  createHarnessClient, describeRequestError, endpoint, HarnessRequestError, type HarnessClient,
} from '../services/harness_client.ts';
import { AccountQuotaPanel, ControlCenter, type ControlCenterTab } from './control_center.tsx';
import { BrandMark, DesktopIcon } from './desktop_icons.tsx';
import { LoginScreen } from './login_screen.tsx';
import { ProjectSidebar, type WorkspaceView } from './project_sidebar.tsx';

const activeSessionKey = 'harness.desktop.activeSession.v1';
const mobileViewport = '(max-width: 768px)';
const mobileNavigation = [
  { screen: 'chat', label: 'Chat', icon: 'chat' },
  { screen: 'control', label: 'Điều khiển', icon: 'control' },
  { screen: 'accounts', label: 'Tài khoản', icon: 'accounts' },
  { screen: 'settings', label: 'Cài đặt', icon: 'tools' },
] as const;
type MobileScreen = typeof mobileNavigation[number]['screen'];
const browserLayoutStorage = {
  getItem: (key: string) => window.localStorage.getItem(key),
  setItem: (key: string, value: string) => window.localStorage.setItem(key, value),
};

/** Khôi phục lựa chọn theo đúng project, hoặc mở phiên gần nhất khi chưa có dữ liệu của tab. */
function restoredTask(projectId: string | null, fallback: string | null) {
  if (!projectId) return null;
  try {
    const serialized = window.sessionStorage.getItem(`${activeSessionKey}.${projectId}`);
    const value: unknown = serialized === null ? null : JSON.parse(serialized);
    return isProjectSelection(value) && value.projectId === projectId ? value.taskId : fallback;
  } catch { return fallback; }
}

/** Khôi phục trạng thái Fast theo dự án sau F5 nếu cặp (profileId, model) vẫn hỗ trợ Fast. */
function resolveRestoredFast(
  projectId: string | null,
  profiles: AccountProfile[],
  models: AccountModel[],
): boolean {
  const stored = readStoredComposerSelection(projectId);
  if (!stored?.fast) return false;
  const activePoolProfiles = profiles.filter((entry) =>
    entry.status === 'ACTIVE' &&
    (entry.provider === 'codex' || entry.provider === 'antigravity') &&
    entry.policyStatus !== 'BLOCKED' &&
    entry.policyStatus !== 'DENIED',
  );
  const scopedProfiles = activePoolProfiles.filter((entry) =>
    !entry.projectId || entry.projectId === 'global-account-pool' || entry.projectId === projectId ||
    (entry.provider === 'antigravity' && entry.profileId.startsWith('antigravity-wsl-')),
  );
  const candidateProfiles = scopedProfiles.length > 0 ? scopedProfiles : activePoolProfiles;
  if (candidateProfiles.length === 0) return false;
  const choicesByProfileId = buildChoicesByProfileId(candidateProfiles, models);
  const targetProfile = stored.profileId
    ? candidateProfiles.find((entry) => entry.profileId === stored.profileId)
    : (candidateProfiles.find((entry) =>
      (choicesByProfileId.get(entry.profileId) ?? []).some(
        (choice) => choice.modelId === stored.model && choice.status === 'AVAILABLE',
      ),
    ) ?? candidateProfiles[0]);
  if (!targetProfile) return false;
  const profileChoices = choicesByProfileId.get(targetProfile.profileId) ?? [];
  const matchedChoice = stored.model
    ? profileChoices.find((choice) => choice.modelId === stored.model)
    : profileChoices.find((choice) => choice.status === 'AVAILABLE');
  return isChoiceFastAvailable(matchedChoice, stored.effort || undefined);
}

/** Gắn chuột và phím vào cùng thao tác thay đổi độ rộng, theo hướng của cột tương ứng. */
function DesktopSeparator({ side, width, onResize }: {
  side: 'sidebar' | 'control'; width: number; onResize: (width: number) => void;
}) {
  const isSidebar = side === 'sidebar';
  const direction = isSidebar ? 1 : -1;

  /** Bắt con trỏ vào splitter cho đến khi thả hoặc cửa sổ hủy thao tác. */
  function startDrag(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || !event.isPrimary) return;
    const element = event.currentTarget;
    element.focus();
    const start = event.clientX;
    const pointerIdentifier = event.pointerId;
    element.setPointerCapture(pointerIdentifier);
    /** Dùng vị trí tại pointerdown để mỗi lần di chuột tính trên cùng một mốc. */
    function move(pointer: globalThis.PointerEvent) {
      if (pointer.pointerId === pointerIdentifier) onResize(width + direction * (pointer.clientX - start));
    }
    /** Dọn listener khi browser nhả pointer capture. */
    function release() {
      element.removeEventListener('pointermove', move);
    }
    element.addEventListener('pointermove', move);
    element.addEventListener('lostpointercapture', release, { once: true });
  }

  return <div role="separator" tabIndex={0} className="desktop-splitter" aria-orientation="vertical"
    aria-label={isSidebar ? 'Đổi độ rộng thanh dự án' : 'Đổi độ rộng trung tâm điều khiển'}
    aria-valuemin={isSidebar ? 180 : 238} aria-valuemax={isSidebar ? 400 : 488} aria-valuenow={width}
    data-testid={`resize-${side}`} onPointerDown={startDrag} onKeyDown={(event) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      onResize(width + direction * (event.key === 'ArrowLeft' ? -12 : 12));
    }} />;
}

/** Khởi tạo token cho đúng tab và hủy cây workspace khi logout hoặc mất quyền. */
export function DesktopApplication() {
  const [authorizationToken, setAuthorizationToken] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  useEffect(() => {
    // Dọn khóa cũ từng lưu Bearer khi nâng từ bản Desktop trước.
    try { window.sessionStorage.removeItem('harness.desktop.authorization.v1'); }
    catch { /* Trình duyệt có thể chặn truy cập storage. */ }
    document.documentElement.dataset.theme = readDesktopPreferences(browserLayoutStorage, window.innerWidth).theme;
  }, []);
  const authenticate = useCallback((token: string) => {
    setAuthorizationToken(token);
    setNotice('');
  }, []);
  const expire = useCallback(() => {
    setAuthorizationToken(null);
    setNotice('Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.');
  }, []);
  const client = useMemo(() => createHarnessClient(authorizationToken, expire), [authorizationToken, expire]);

  /** Yêu cầu server thu hồi token trước khi bỏ thông tin phiên trên tab. */
  async function logout() {
    try { await client.request('/api/auth/logout', { body: {} }); }
    catch (error) { setNotice(describeRequestError(error)); }
    finally { setAuthorizationToken(null); }
  }

  return authorizationToken ? <DesktopWorkspace client={client} onLogout={() => { void logout(); }} onAuthenticationLost={expire} /> :
    <LoginScreen onLogin={authenticate} notice={notice} />;
}

/** Giữ mỗi vùng DOM dưới quyền một component và lọc phiên, lane theo project đang mở. */
function DesktopWorkspace({ client, onLogout, onAuthenticationLost }: {
  client: HarnessClient; onLogout: () => void; onAuthenticationLost: () => void;
}) {
  const [preferences, setPreferences] = useState(() => readDesktopPreferences(browserLayoutStorage, window.innerWidth));
  const [workspace, setWorkspace] = useState<WorkspaceState | null>(null);
  const [policy, setPolicy] = useState<unknown>(null);
  const [workspaceInitialized, setWorkspaceInitialized] = useState(false);
  const [accountsInitialized, setAccountsInitialized] = useState(false);
  const [selection, setSelection] = useState<ProjectSelection | null>(null);
  const [view, setView] = useState<WorkspaceView>('chat');
  const [mobile, setMobile] = useState(() => window.matchMedia(mobileViewport).matches);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [mobileControlOpen, setMobileControlOpen] = useState(false);
  const [controlTab, setControlTab] = useState<ControlCenterTab>('lanes');
  const [approvals, setApprovals] = useState<PendingApproval[]>([]);
  const approvalRequestSequence = useRef(0);
  const [quickAddVersion, setQuickAddVersion] = useState(0);
  const [profiles, setProfiles] = useState<AccountProfile[]>([]);
  const [models, setModels] = useState<AccountModel[]>([]);
  const [rotationPolicy, setRotationPolicy] = useState<OwnerRotationPolicy>(DEFAULT_OWNER_ROTATION_POLICY);
  const accountRequestSequence = useRef(0);
  // Giữ lựa chọn Fast qua F5 và khi lượt đầu tạo task mới làm ChatSession dựng lại.
  const [fast, setFast] = useState(false);
  const userChangedFastForProject = useRef<string | null>(null);
  const [errorMessage, setErrorMessage] = useState('');
  const [toolsView, setToolsView] = useState<'rules' | 'doctor'>('rules');
  const [runtime, setRuntime] = useState<{ projectId: string; status: Record<string, unknown> } | null>(null);
  const [connectedProject, setConnectedProject] = useState<string | null>(null);
  const [routingByProject, setRoutingByProject] = useState(() => readProjectRouting(browserLayoutStorage));
  const [resolving, setResolving] = useState(false);
  const activeProject = workspace?.activeProject ?? null;
  const projectId = workspace?.activeProjectIdentifier ?? null;
  const managingAccounts = view === 'accounts';
  const orchestrationUnavailable = policy === fallbackModelPolicy;
  const projectRouting = routingByProject.get(projectId ?? '');
  const projectLabel = activeProject?.projectName ?? activeProject?.displayName ?? activeProject?.projectPath ?? 'Standby';
  const taskId = selection?.projectId === projectId ? selection?.taskId ?? null : null;
  const projectPath = activeProject?.projectPath ?? null;
  const tasks = workspace?.tasks.filter((task) => projectPath && task.projectPath === projectPath) ?? [];
  const lanes = workspace?.lanes?.filter((lane) => tasks.some((task) => task.taskId === lane.taskId)) ?? [];
  const currentRuntime = runtime?.projectId === projectId ? runtime?.status : undefined;
  const workers = isList(currentRuntime?.workers, isRecord) ? currentRuntime.workers.flatMap((worker) =>
    isNonemptyText(worker.laneId) && isNonemptyText(worker.state) ? [{ laneId: worker.laneId, state: worker.state }] : []) : [];
  const conflict = isList(currentRuntime?.steering, isRecord) ? currentRuntime.steering.find((item) =>
    item.kind === 'SCOPE_CONFLICT' && item.state === 'AWAITING_OWNER' && !item.decision &&
      isNonemptyText(item.steeringId)) : undefined;
  const completedWorkerCount = workers.filter((worker) => ['EXITED', 'COMMITTED'].includes(worker.state)).length;
  const showSidebar = mobile ? mobileSidebarOpen : preferences.fullscreen === 'none' && !preferences.sidebarCollapsed;
  const showControl = mobile ? mobileControlOpen && !mobileSidebarOpen : preferences.fullscreen === 'control' ||
    (preferences.fullscreen === 'none' && !preferences.controlCollapsed);
  const showMain = mobile ? !mobileControlOpen && !mobileSidebarOpen : preferences.fullscreen !== 'control';
  const layoutColumns = mobile || preferences.fullscreen === 'control' ? 'minmax(0, 1fr)' :
    `${showSidebar ? `${preferences.sidebarWidth}px 8px ` : ''}minmax(300px, 1fr)${showControl ? ` 8px ${preferences.controlWidth}px` : ''}`;
  const sidebarExpanded = mobile ? mobileSidebarOpen : !preferences.sidebarCollapsed;
  const sidebarLabel = sidebarExpanded ? 'Thu thanh dự án' : 'Mở thanh dự án';
  const mobileScreen = mobileControlOpen ? 'control' : view === 'chat' || view === 'accounts' ? view : 'settings';
  const controlLabel = preferences.controlCollapsed ? 'Mở điều khiển' : 'Thu điều khiển';
  const chatFullscreen = preferences.fullscreen === 'chat';
  const controlFullscreen = preferences.fullscreen === 'control';
  const chatFullscreenLabel = chatFullscreen ? 'Thoát toàn màn hình Chat' : 'Toàn màn hình Chat';
  const controlFullscreenLabel = controlFullscreen ? 'Thoát toàn màn hình điều khiển' : 'Toàn màn hình điều khiển';
  const themeLabel = preferences.theme === 'dark' ? 'Giao diện sáng' : 'Giao diện tối';

  /** Ghi nhận thao tác bật/tắt Fast của người dùng để không bị ghi đè bởi lần đồng bộ nền. */
  const handleFastChange = useCallback((enabled: boolean) => {
    userChangedFastForProject.current = projectId;
    setFast(enabled);
  }, [projectId]);

  useEffect(() => {
    if (!projectId) {
      setFast(false);
      return;
    }
    if (!workspaceInitialized || !accountsInitialized) return;
    if (userChangedFastForProject.current === projectId) return;
    setFast(resolveRestoredFast(projectId, profiles, models));
  }, [accountsInitialized, models, profiles, projectId, workspaceInitialized]);

  /** Cập nhật bố cục một lần qua cùng giới hạn khi dùng phím, chuột hoặc đổi kích thước cửa sổ. */
  const updatePreferences = useCallback((update: Partial<DesktopPreferences>) => {
    setPreferences((previousValue) => clampDesktopPreferences({ ...previousValue, ...update }, window.innerWidth));
  }, []);

  useEffect(() => {
    const media = window.matchMedia(mobileViewport);
    const changeViewport = (event: MediaQueryListEvent) => setMobile(event.matches);
    const resize = () => updatePreferences({});
    media.addEventListener('change', changeViewport);
    window.addEventListener('resize', resize);
    return () => {
      window.removeEventListener('resize', resize);
      media.removeEventListener('change', changeViewport);
    };
  }, [updatePreferences]);

  useEffect(() => {
    document.documentElement.dataset.theme = preferences.theme;
    writeDesktopPreferences(browserLayoutStorage, preferences);
  }, [preferences]);

  useEffect(() => {
    document.title = conflict ? '(1) SCOPE_CONFLICT · Agent Harness' :
      completedWorkerCount ? `(${completedWorkerCount}) Worker đã kết thúc · Agent Harness` : 'Agent Harness';
    return () => { document.title = 'Agent Harness'; };
  }, [conflict, completedWorkerCount]);

  /** Đọc và kiểm snapshot workspace từ server, không dùng dự án đang mở làm gốc static. */
  const refreshWorkspace = useCallback(async (signal?: AbortSignal, replaceSelection = false) => {
    const result = await client.request('/api/state', { signal });
    if (!isWorkspaceState(result)) throw new Error('Trạng thái workspace không hợp lệ.');
    if (!signal?.aborted) setWorkspace((previousValue) => !previousValue || replaceSelection ? result : {
      ...result, activeProject: previousValue.activeProject, activeProjectIdentifier: previousValue.activeProjectIdentifier,
    });
    return result;
  }, [client]);

  /** Cập nhật một danh sách phê duyệt cho toàn workspace và loại phản hồi đến trễ. */
  const refreshApprovals = useCallback(async (signal?: AbortSignal) => {
    const sequence = ++approvalRequestSequence.current;
    const result = await client.request('/api/remote/pending-approvals', { signal });
    if (!signal?.aborted && sequence === approvalRequestSequence.current) setApprovals(readPendingApprovals(result));
  }, [client]);

  /** Cập nhật sidebar và banner sau khi lưu bản nháp ở Chat hay Truy cập từ xa. */
  const refreshWorkspaceAndApprovals = useCallback(async () => {
    await Promise.all([refreshWorkspace(), refreshApprovals()]);
  }, [refreshWorkspace, refreshApprovals]);

  useEffect(() => {
    const lifetime = new AbortController();
    /** Khi chưa có SSE hoặc mất kết nối, đọc lại phê duyệt theo chu kỳ giới hạn. */
    const refresh = () => { void refreshApprovals(lifetime.signal).catch((error: unknown) => {
      if (!lifetime.signal.aborted) setErrorMessage(describeRequestError(error));
    }); };
    refresh();
    const timer = window.setInterval(refresh, 15_000);
    return () => { lifetime.abort(); window.clearInterval(timer); };
  }, [projectId, refreshApprovals]);

  /** Đọc thứ tự cùng capability toàn bể kể cả ở Standby. */
  const refreshAccounts = useCallback(async (signal?: AbortSignal) => {
    const sequence = ++accountRequestSequence.current;
    const result = await client.request(endpoint('/api/account-profiles', { projectId }), { signal }).catch((error: unknown) => {
      if (error instanceof HarnessRequestError && error.code === 'ERR_M32_NOT_CONFIGURED') return { profiles: [] };
      throw error;
    });
    if (!isAccountProfiles(result)) throw new Error('Danh sách tài khoản không hợp lệ.');
    // Một lần tải bắt đầu trước thao tác xóa không được ghi đè danh sách được tải sau đó.
    if (!signal?.aborted && sequence === accountRequestSequence.current) {
      setProfiles(result.profiles);
      setModels(result.profiles.length > 0 ? readAccountModels(result, result.profiles) : []);
      const parsedRotationPolicy = parseOwnerRotationPolicy(result.rotationPolicy);
      if (parsedRotationPolicy) setRotationPolicy(parsedRotationPolicy);
    }
  }, [client, projectId]);

  /** Dùng chính sách hiển thị có sẵn khi máy chủ nhúng không bật runtime điều phối. */
  const readModelPolicy = useCallback(async (signal?: AbortSignal) => {
    try { return await client.request('/api/model-policy', { signal }); }
    catch (error) {
      if (error instanceof HarnessRequestError && error.code === 'ERR_M32_NOT_CONFIGURED') return fallbackModelPolicy;
      throw error;
    }
  }, [client]);

  /** Đọc worker và yêu cầu steering đúng project. Quyền supervisor vẫn do server kiểm. */
  const refreshRuntime = useCallback(async (signal?: AbortSignal) => {
    if (!projectId) return;
    const result = await client.request(endpoint('/api/orchestration/status', { projectId }), { signal });
    if (!signal?.aborted && isRecord(result)) setRuntime({ projectId, status: result });
  }, [client, projectId]);

  useEffect(() => {
    const lifetime = new AbortController();
    const { signal } = lifetime;
    void Promise.all([refreshWorkspace(signal, true), readModelPolicy(signal)]).then(([snapshot, configuration]) => {
      if (signal.aborted) return;
      setPolicy(configuration);
      const identifier = snapshot.activeProjectIdentifier ?? null;
      const matchingTasks = snapshot.tasks.filter((task) => task.projectPath === snapshot.activeProject?.projectPath);
      const restored = restoredTask(identifier, matchingTasks.at(-1)?.taskId ?? null);
      setSelection(identifier ? { projectId: identifier, taskId: matchingTasks.some((task) => task.taskId === restored) ? restored : null } : null);
    }).catch((error: unknown) => { if (!signal.aborted) setErrorMessage(describeRequestError(error)); })
      .finally(() => { if (!signal.aborted) setWorkspaceInitialized(true); });
    return () => lifetime.abort();
  }, [readModelPolicy, refreshWorkspace]);

  useEffect(() => {
    const lifetime = new AbortController();
    // Cập nhật khi vào hoặc rời bảng tài khoản vì thao tác xóa từ tab khác có thể không phát sự kiện.
    void refreshAccounts(lifetime.signal).catch((error: unknown) => {
      if (!lifetime.signal.aborted) setErrorMessage(describeRequestError(error));
    }).finally(() => { if (!lifetime.signal.aborted) setAccountsInitialized(true); });
    return () => lifetime.abort();
  }, [managingAccounts, refreshAccounts]);

  useEffect(() => {
    if (!projectId || !workspaceInitialized || orchestrationUnavailable) return;
    const lifetime = new AbortController();
    const { signal } = lifetime;
    let refreshTimer: number | undefined;
    let reconnectTimer: number | undefined;
    let lastEventIdentifier: string | null = null;
    /** Gộp cụm sự kiện của dự án, tách chat khỏi lần tải snapshot workspace. */
    function queueRefresh() {
      if (refreshTimer !== undefined) return;
      refreshTimer = window.setTimeout(() => {
        refreshTimer = undefined;
        void Promise.allSettled([refreshWorkspace(signal), refreshAccounts(signal), refreshRuntime(signal)]);
      }, 180);
    }
    /** Thử nối lại nếu lỗi mạng. Khi server từ chối quyền, kết thúc vòng thử lại. */
    async function followProject() {
      try {
        await readEventStream(client, endpoint('/api/events/stream', { projectId }), signal, lastEventIdentifier, ({ type, identifier }) => {
          lastEventIdentifier = identifier;
          if (type === 'approvals-changed') void refreshApprovals(signal).catch(() => undefined);
          else if (!type.startsWith('chat-') && type !== 'cursor') queueRefresh();
        }, () => {
          if (!signal.aborted) setConnectedProject(projectId);
          void refreshApprovals(signal).catch(() => undefined);
        });
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof HarnessRequestError && (error.status === 401 || error.status === 403)) {
          if (error.status === 401) onAuthenticationLost();
          return;
        }
        if (error instanceof ResyncRequiredError) lastEventIdentifier = null;
        queueRefresh();
      } finally {
        if (!signal.aborted) setConnectedProject(null);
      }
      if (!signal.aborted) reconnectTimer = window.setTimeout(() => { void followProject(); }, 3000);
    }
    void refreshRuntime(signal).catch(() => undefined);
    void followProject();
    return () => {
      lifetime.abort();
      setConnectedProject(null);
      if (refreshTimer !== undefined) window.clearTimeout(refreshTimer);
      if (reconnectTimer !== undefined) window.clearTimeout(reconnectTimer);
    };
  }, [client, projectId, refreshWorkspace, refreshAccounts, refreshRuntime, refreshApprovals, onAuthenticationLost,
    orchestrationUnavailable, workspaceInitialized]);

  /** Ghi lựa chọn phiên cho F5 và giữ null khi Owner bắt đầu hội thoại mới. */
  function selectTask(identifier: string | null) {
    if (!projectId) return;
    const nextSelection = { projectId, taskId: identifier };
    setSelection(nextSelection);
    try { window.sessionStorage.setItem(`${activeSessionKey}.${projectId}`, JSON.stringify(nextSelection)); }
    catch { /* Việc lưu có thể bị chặn, phiên đang mở vẫn dùng state. */ }
  }

  /** Chuyển project chỉ sau khi server cho phép và trả lại binding cho dữ liệu chat. */
  async function openProject(path: string) {
    if (!path) throw new Error('Nhập đường dẫn dự án hoặc chọn Duyệt thư mục.');
    await client.request('/api/projects/open', { body: { projectPath: path } });
    const [snapshot, configuration] = await Promise.all([refreshWorkspace(undefined, true), readModelPolicy()]);
    setPolicy(configuration);
    const identifier = snapshot.activeProjectIdentifier ?? null;
    if (identifier !== projectId) {
      userChangedFastForProject.current = null;
      setFast(false);
    }
    const matchingTasks = snapshot.tasks.filter((task) => task.projectPath === snapshot.activeProject?.projectPath);
    const restored = restoredTask(identifier, matchingTasks.at(-1)?.taskId ?? null);
    setSelection(identifier ? { projectId: identifier, taskId: matchingTasks.some((task) => task.taskId === restored) ? restored : null } : null);
    setMobileSidebarOpen(false);
    setMobileControlOpen(false);
    setControlTab('lanes');
    setView('chat');
  }

  /** Mở công cụ trên vùng chính và chuyển về bố cục mặc định khi trước đó chỉ mở cột phải. */
  function navigate(target: WorkspaceView) {
    if (target === 'tools') setToolsView('rules');
    setQuickAddVersion(0);
    if (preferences.fullscreen === 'control') updatePreferences({ fullscreen: 'none' });
    setMobileSidebarOpen(false);
    setMobileControlOpen(false);
    setView(target);
  }

  /** Mở đúng một vùng nội dung dưới thanh điều hướng di động. */
  function navigateMobile(screen: MobileScreen) {
    if (screen === 'control') {
      setMobileSidebarOpen(false);
      setMobileControlOpen(true);
    } else {
      navigate(screen === 'settings' ? 'remote' : screen);
    }
  }

  /** Từ mọi màn hình, mở đúng vùng phê duyệt kể cả khi Control Center đang thu gọn. */
  function openApprovals() {
    setControlTab('approvals');
    if (mobile) {
      navigateMobile('control');
    } else {
      updatePreferences({ controlCollapsed: false, ...(chatFullscreen ? { fullscreen: 'none' } : {}) });
    }
  }

  /** Gửi lựa chọn của Owner gắn với đúng thế hệ supervisor và lấy lại trạng thái từ server. */
  async function resolveConflict(decision: 'STOP_AND_APPLY' | 'FINISH_THEN_PATCH') {
    if (!conflict || resolving) return;
    const generation = currentRuntime?.orchestratorGeneration;
    if (typeof generation !== 'number' && typeof generation !== 'string') return;
    setResolving(true);
    try {
      await client.request('/api/steering/resolve', { body: {
        orchestratorGeneration: generation, steeringId: conflict.steeringId, decision,
      } });
      await refreshRuntime();
    } catch (error) { setErrorMessage(describeRequestError(error)); }
    finally { setResolving(false); }
  }

  /** Lưu lần chỉnh này theo dự án đang hiển thị; Standby chỉ dùng cấu hình tạm. */
  function changeRouting(preset: string, routes: Record<string, RoleRoute>) {
    const routing = { preset, routes };
    if (projectId) writeProjectRouting(browserLayoutStorage, projectId, routing);
    setRoutingByProject((previousValue) => new Map(previousValue).set(projectId ?? '', routing));
  }

  return <div className="desktop-workspace" data-testid="desktop-workspace">
    <header className="desktop-header">
      <div className="brand"><BrandMark /><div className="project-heading grow"><h1>{activeProject ? projectLabel : 'Multi-Agents-Harness'}</h1>
        <span className="kicker">Mission Control</span></div></div>
      <div className="header-actions">
        <button type="button" className="ghost icon-button" title={sidebarLabel} aria-label={sidebarLabel}
          data-testid="toggle-sidebar" aria-expanded={sidebarExpanded}
          onClick={() => mobile ? setMobileSidebarOpen(!mobileSidebarOpen)
            : updatePreferences({ sidebarCollapsed: !preferences.sidebarCollapsed, fullscreen: 'none' })}>
          <DesktopIcon name="sidebar" /></button>
        <button type="button" className="ghost icon-button" title={controlLabel} aria-label={controlLabel}
          data-testid="toggle-control" aria-expanded={!preferences.controlCollapsed}
          onClick={() => updatePreferences({ controlCollapsed: !preferences.controlCollapsed, fullscreen: 'none' })}>
          <DesktopIcon name="control" /></button>
        <button type="button" className="ghost compact-button" title={chatFullscreenLabel} aria-label={chatFullscreenLabel}
          data-testid="fullscreen-chat" aria-pressed={chatFullscreen}
          onClick={() => { setView('chat'); updatePreferences({ fullscreen: chatFullscreen ? 'none' : 'chat' }); }}>
          <DesktopIcon name={chatFullscreen ? 'shrink' : 'expand'} /><span>Chat</span></button>
        <button type="button" className="ghost compact-button" title={controlFullscreenLabel} aria-label={controlFullscreenLabel}
          data-testid="fullscreen-control" aria-pressed={controlFullscreen}
          onClick={() => updatePreferences({ fullscreen: controlFullscreen ? 'none' : 'control' })}>
          <DesktopIcon name={controlFullscreen ? 'shrink' : 'expand'} /><span>Điều khiển</span></button>
        <button type="button" className="ghost icon-button" title={themeLabel} aria-label={themeLabel}
          data-testid="theme-toggle" aria-pressed={preferences.theme === 'light'}
          onClick={() => updatePreferences({ theme: preferences.theme === 'dark' ? 'light' : 'dark' })}>
          <DesktopIcon name={preferences.theme === 'dark' ? 'sun' : 'moon'} /></button>
        <button type="button" className="ghost icon-button" title="Startup Doctor" aria-label="Startup Doctor"
          data-testid="btn-toggle-dev-drawer" aria-expanded={view === 'tools' && toolsView === 'doctor'}
          onClick={() => {
            if (controlFullscreen) updatePreferences({ fullscreen: 'none' });
            setToolsView('doctor'); setView(view === 'tools' && toolsView === 'doctor' ? 'chat' : 'tools');
          }}><DesktopIcon name="doctor" /></button>
        <button type="button" className="ghost icon-button" title="Đăng xuất" aria-label="Đăng xuất"
          data-testid="btn-logout" onClick={onLogout}><DesktopIcon name="logout" /></button>
      </div>
    </header>
    {errorMessage && <p className="desktop-error" role="alert">{errorMessage}</p>}
    {approvals.length > 0 && <section className="global-approval-banner notice warning" data-testid="global-approval-banner"
      aria-label="Yêu cầu phê duyệt">
      <p role="status"><strong data-testid="global-approval-banner-count">{approvals.length}</strong> yêu cầu đang chờ phê duyệt</p>
      <button type="button" data-testid="global-approval-banner-open" onClick={openApprovals}>Mở phê duyệt</button>
    </section>}
    <div className="desktop-grid" style={{ gridTemplateColumns: layoutColumns }}>
      {showSidebar && <ProjectSidebar client={client} activeProject={activeProject}
        projects={workspace?.projects ?? workspace?.recentProjects ?? []} connected={!!projectId && connectedProject === projectId}
        accountQuota={<AccountQuotaPanel key={projectId ?? 'standby'} client={client} projectId={projectId} profiles={profiles}
          onRefresh={refreshAccounts} editing={view !== 'accounts'}
          onAddCodex={() => { navigate('accounts'); setQuickAddVersion((version) => version + 1); }} />}
        onLogout={onLogout} tasks={tasks} taskId={taskId} currentView={view} onNavigate={navigate} onOpenProject={openProject}
        onSelectSession={(identifier) => { selectTask(identifier); if (mobile) navigate('chat'); }}
        onRefresh={async () => { await refreshWorkspace(); }} />}
      {!mobile && showSidebar && <DesktopSeparator side="sidebar" width={preferences.sidebarWidth} onResize={(sidebarWidth) => updatePreferences({ sidebarWidth })} />}
      <main className="desktop-main" hidden={!showMain}>
        {conflict && view === 'chat' && <section className="desktop-card notice warning" data-testid="scope-conflict-banner">
          <p role="status">SCOPE_CONFLICT · {typeof conflict.warning === 'string' ? conflict.warning : 'Hướng mới xung đột với worker đang chạy.'}</p>
          <button type="button" disabled={resolving} data-testid="btn-conflict-stop"
            onClick={() => { void resolveConflict('STOP_AND_APPLY'); }}>Dừng worker &amp; áp hướng mới</button>{' '}
          <button type="button" disabled={resolving} data-testid="btn-conflict-finish"
            onClick={() => { void resolveConflict('FINISH_THEN_PATCH'); }}>Để chạy xong rồi vá</button>
        </section>}
        <div className="chat-view" hidden={view !== 'chat'}>
          {workspaceInitialized && accountsInitialized ? <ChatSession key={`${projectId ?? ''}/${taskId ?? ''}`} client={client} projectPath={projectPath}
            projectId={projectId} projectLabel={projectLabel} taskId={taskId} models={models} profiles={profiles} lanes={lanes.filter((lane) => lane.taskId === taskId)}
            policy={policy} preferredModel={projectRouting?.routes.ORCHESTRATOR} fast={fast} onFastChange={handleFastChange}
            onOpenAccounts={() => navigate('accounts')} onAuthenticationLost={onAuthenticationLost}
             onWorkspaceRefresh={refreshWorkspaceAndApprovals}
            onSessionCreated={(identifier) => {
              selectTask(identifier);
              void refreshWorkspace().catch((error: unknown) => setErrorMessage(describeRequestError(error)));
            }} /> : <p role="status">Đang tải không gian làm việc…</p>}
        </div>
        {mobile && mobileScreen === 'settings' && showMain && <nav className="mobile-settings-navigation" aria-label="Cài đặt">
          <button type="button" onClick={() => navigate('remote')} aria-pressed={view === 'remote'}>Truy cập từ xa</button>
          <button type="button" onClick={() => navigate('tools')} aria-pressed={view === 'tools'}>Công cụ</button>
          <button type="button" onClick={() => navigate('routing')} aria-pressed={view === 'routing'}>Phân vai</button>
        </nav>}
        {view === 'accounts' && <AccountsAndUsage key={quickAddVersion} quickAddVersion={quickAddVersion}
          client={client} profiles={profiles} rotationPolicy={rotationPolicy}
          onRotationPolicyChange={setRotationPolicy} onRefresh={refreshAccounts} onClose={() => navigate('chat')}
          approvals={showControl && controlTab === 'approvals' ? undefined : approvals} onApprovalsChanged={refreshApprovals} />}
        {view === 'routing' && <RoleRoutingMatrix key={projectId ?? 'standby'} policy={policy} models={models} profiles={profiles}
          routing={projectRouting ?? null} onChange={changeRouting} projectOpen={Boolean(projectId)}
          onClose={() => setView('chat')} />}
        {view === 'remote' && <RemoteAccess client={client} projectPath={projectPath}
          onWorkspaceRefresh={refreshWorkspaceAndApprovals} onClose={() => navigate('chat')}
          approvals={showControl && controlTab === 'approvals' ? undefined : approvals} onApprovalsChanged={refreshApprovals} />}
        {view === 'tools' && <div data-testid={toolsView === 'doctor' ? 'dev-audit-drawer' : 'workspace-tools'}>
          <WorkspaceTools client={client} projectId={projectId} projectPath={projectPath} key={toolsView}
            initialView={toolsView} onClose={() => setView('chat')} />
        </div>}
      </main>
      {!mobile && showControl && preferences.fullscreen === 'none' && <DesktopSeparator side="control" width={preferences.controlWidth}
        onResize={(controlWidth) => updatePreferences({ controlWidth })} />}
      {showControl && <ControlCenter key={projectId ?? 'standby'} client={client} projectId={projectId}
        lanes={lanes} profiles={profiles} workers={workers} tab={controlTab} onTabChange={setControlTab}
        approvals={approvals} onApprovalsChanged={refreshApprovals} />}
    </div>
    {mobile && <nav className="mobile-bottom-navigation" aria-label="Điều hướng chính" data-testid="mobile-bottom-nav">
      {mobileNavigation.map(({ screen, label, icon }) => <button type="button" key={screen}
        data-testid={`mobile-nav-${screen}`} aria-current={screen === mobileScreen && !mobileSidebarOpen ? 'page' : undefined}
        onClick={() => navigateMobile(screen)}><DesktopIcon name={icon} /><span>{label}</span></button>)}
    </nav>}
  </div>;
}

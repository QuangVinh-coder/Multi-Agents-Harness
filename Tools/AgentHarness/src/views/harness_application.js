/**
 * Điểm khởi động giao diện Harness. Nối màn hình workspace và các panel với controller quản lý dự án và chat.
 */
// Cả /views/app.js và /app.js đều phải tải cùng tệp dưới /views/.
import {
  buildUiActionPayloadCore, buildWorkspaceViewModelCore, createWorkspaceShell, createHtmlElement,
  normalizeProject, projectKey, renderLoginScreen, renderProjectHeading, renderProjects,
} from '../views/workspace_view.js';
import { createPanels } from '../views/panels.js';
import { createChatController, createVoiceRecorder } from '../controllers/browser/chat_controller.js';
import { createWorkspaceController, ROLES } from '../controllers/browser/workspace_controller.js';

/** Trả về view-model theo tab đang chọn (giữ export tương thích ngược cho kiểm thử). */
export function buildWorkspaceViewModel(activeTab, fullState = {}) {
  return buildWorkspaceViewModelCore(activeTab, fullState);
}

/** Tạo payload gửi API tương ứng với từng thao tác UI (giữ export tương thích ngược). */
export function buildUiActionPayload(action, context = {}) {
  return buildUiActionPayloadCore(action, context);
}

/** Nối các callback của shell và panel với controller khi trang trình duyệt được tải. */
function mount(root) {
  let ui;
  let mobileOpen = false;
  /** Trả giao diện hiện tại cho controller đang xử lý chat. */
  const getUi = () => ui;
  /** Đóng menu mobile khi controller chat hoặc panel yêu cầu. */
  const closeMobile = () => setMobile(false);
  const controller = createWorkspaceController({
    mountShell,
    showLogin,
    /** Đóng panel mà không chuyển tiêu điểm về nút đã mở. */
    closePanel: () => panels.closePanel(false),
    projectChanged,
    setLive,
    /** Vẽ lại bảng tài khoản khi controller yêu cầu. */
    drawAccounts: () => panels.drawAccounts(),
    /** Vẽ lại ô nhập chat khi danh sách tài khoản hoặc năng lực model thay đổi (ACC-05). */
    drawComposer: () => chat.drawComposer(),
    /** Chuyển lỗi nhận từ controller sang panel tài khoản. */
    showAccountError: message => panels.showAccountError(message),
    /** Gọi chat controller để vẽ lại hội thoại. */
    drawChat: () => chat.drawChat(),
    /** Gọi chat controller để vẽ lại vùng realtime. */
    drawRealtime: () => chat.drawRealtime(),
  });
  const chat = createChatController(controller, {
    getUi,
    closeMobile,
    /** Mở panel Accounts & Usage khi bể tài khoản rỗng cần thêm tài khoản (ACC-05). */
    openAccountsPanel: () => panels.openPanel('usage', getUi()?.accountsNav),
    /** Làm mới hàng đợi thoại khi controller chat yêu cầu. */
    refreshVoiceQueue: () => panels.refreshVoiceQueue(),
  });
  const panels = createPanels({
    getUi,
    /** Cung cấp dự án hiện tại cho các panel. */
    getProject: () => controller.project,
    /** Cung cấp chính sách hiện tại cho các panel. */
    getPolicy: () => controller.policy,
    /** Cung cấp cấu hình định tuyến đang áp dụng. */
    getRouting: () => controller.workspace.routing,
    /** Cung cấp trạng thái tài khoản, gồm hồ sơ, số liệu và lựa chọn Fast. */
    getAccountPool: () => controller.accountPool,
    roleNames: ROLES,
    actions: {
      ...controller.panelActions,
      openProject: controller.openProject,
      modelsFor: controller.modelsFor,
      refreshUsage: controller.refreshUsage,
      registerProfile: controller.registerProfile,
      updateProfile: controller.updateProfile,
      deleteProfile: controller.deleteProfile,
      reorderProfiles: controller.reorderProfiles,
      refreshSingleProfileUsage: controller.refreshSingleProfileUsage,
      /** Mở phiên đăng nhập chính thức của hãng vào Global Account Pool (không buộc phải mở dự án — ACC-01). */
      startAccountSignIn: (projectId, provider, signal) => controller.request(
        '/api/account-profiles/sign-in',
        projectId ? { projectId, provider } : { provider },
        signal,
      ),
      /** Đọc kết quả phiên đăng nhập mà Owner đã mở. */
      readAccountSignIn: (projectId, loginId, signal) => controller.request(
        '/api/account-profiles/sign-in?' + new URLSearchParams(projectId ? { projectId, loginId } : { loginId }),
        undefined,
        signal,
      ),
      /** Chỉ hủy yêu cầu đăng nhập đang chờ, giữ nguyên các hồ sơ đã xác nhận. */
      cancelAccountSignIn: (projectId, loginId, signal) => controller.request(
        '/api/account-profiles/sign-in/cancel',
        projectId ? { projectId, loginId } : { loginId },
        signal,
      ),
      refreshAccountProfiles: controller.refreshProfiles,
      setProfileFast: controller.setProfileFast,
      applyRouting: chat.applyRouting,
      createVoiceDraft: chat.createVoiceDraft,
      loadVoiceQueue: chat.loadVoiceQueue,
      resolveVoiceDraft: chat.resolveVoiceDraft,
      closeMobile,
      createVoiceRecorder,
    },
  });

  /** Xóa giao diện workspace và vẽ lại màn hình đăng nhập. */
  function showLogin() {
    ui = null;
    renderLoginScreen(root, controller.login);
  }

  /** Dựng shell, nối các thao tác UI rồi thay nội dung trong phần tử gốc. */
  function mountShell() {
    ui = createWorkspaceShell({
      enterHistoryQuery: chat.enterHistoryQuery,
      openPanel: panels.openPanel,
      startSession: chat.startSession,
      logout: controller.logout,
      /** Đảo trạng thái mở menu mobile khi người dùng bấm nút. */
      toggleMobile: () => setMobile(!mobileOpen),
      /** Đóng panel hoặc menu mobile khi người dùng nhấn Escape.
       * @param event Sự kiện phím của shell workspace.
       */
      onKeyDown: event => {
        if (event.key !== 'Escape') return;
        if (panels.isOpen()) panels.closePanel();
        else if (mobileOpen) closeMobile();
      },
    });
    root.replaceChildren(ui.shell);
    closeMobile();
  }

  /** Mở hoặc đóng menu mobile và đồng bộ trạng thái trợ năng của nút. */
  function setMobile(open) {
    mobileOpen = open;
    ui.shell.classList.toggle('mobile-open', open);
    ui.mobileButton.setAttribute('aria-expanded', String(open));
  }

  /** Cập nhật nhãn và kiểu hiển thị theo trạng thái kết nối. */
  function setLive(live) {
    if (!ui) return;
    ui.connection.textContent = live ? 'Live' : 'Standby';
    ui.connection.classList.toggle('is-live', live);
  }

  /** Vẽ lại tiêu đề, dự án, lịch sử chat, tài khoản và trạng thái phiên. */
  function projectChanged() {
    const { project, state, workspace } = controller;
    renderProjectHeading(ui.projectHeading, project);
    const projects = (state.projects ?? []).map(normalizeProject).filter(Boolean);
    const feedback = createHtmlElement('p', { class: 'error', role: 'status', hidden: true });

    /** Mở dự án được chọn và báo lỗi nếu yêu cầu còn thuộc màn hình hiện tại.
     * @param item Dự án người dùng chọn.
     * @param isSelected Cho biết dự án này đã đang mở hay chưa.
     */
    async function selectProject(item, isSelected) {
      closeMobile();
      if (isSelected) return;
      feedback.hidden = true;
      try {
        await controller.openProject(item.projectPath);
      } catch (error) {
        // Bỏ lỗi của thao tác đã hủy hoặc của màn hình danh sách đã bị thay thế.
        if (!feedback.isConnected || error.name === 'AbortError') return;
        feedback.textContent = error.message;
        feedback.hidden = false;
      }
    }

    renderProjects(ui.projects, projects, projectKey(project), {
      /** Mở panel dự án từ nút mở trong danh sách. */
      openProject: opener => panels.openPanel('project', opener),
      selectProject,
    });
    ui.projects.append(feedback);
    ui.historySearch.value = workspace.historyQuery;
    chat.drawHistory();
    panels.drawAccounts();
    chat.drawComposer();
    chat.drawChat();
    chat.drawRealtime();
  }

  showLogin();
}

if (typeof document !== 'undefined') {
  const root = document.getElementById('app');
  if (root) mount(root);
}

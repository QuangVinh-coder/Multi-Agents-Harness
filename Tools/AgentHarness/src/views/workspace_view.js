/**
 * Dựng màn hình đăng nhập, thanh bên, lịch sử chat và ô soạn tin bằng DOM.
 * Controller truyền dữ liệu và nhận thao tác của Owner qua các hàm gọi lại.
 */
import { formatDisplayTime, stackLabel, usedPercent, vcsLabel } from './format_display.js';

export { outgoingChatMessage } from './format_display.js';

const TABS = [
  { id: 'COMMAND', label: 'COMMAND', icon: 'chat' },
  { id: 'LANES', label: 'LANES', icon: 'branches' },
  { id: 'MAILBOX', label: 'MAILBOX', icon: 'mail' },
  { id: 'USAGE', label: 'USAGE', icon: 'gauge' },
  { id: 'AUDIT', label: 'AUDIT', icon: 'shield' },
];

const CONTEXT_TIERS = [
  { name: 'Dự án', scope: 'AGENTS.md · CLAUDE.md' },
  { name: 'Luật dự án', scope: '.agents/rules/*.md' },
  { name: 'Kỹ năng dự án', scope: '.agents/skills/*/SKILL.md' },
];

const WORKFLOW_STEPS = [
  'Tạo ticket', 'Soạn plan', 'Rà soát độc lập', 'Duyệt Assignment Grant', 'Dispatch Lane',
  'Chuẩn bị diff', 'Ký QA_PASS', 'Ký CTO_APPROVE', 'Integrate',
];

/** Giữ mảng có sẵn, đổi object thành danh sách và gắn id cho object con. */
function list(value) {
  if (Array.isArray(value)) return value;
  if (value && typeof value === 'object') {
    return Object.entries(value).map(([id, entry]) => (
      entry && typeof entry === 'object' ? { id, ...entry } : entry
    ));
  }
  return [];
}

/** Chuẩn hóa tên, đường dẫn, luật và kỹ năng của dự án cho view.
 * @param project Bản ghi dự án hoặc metadata nhận từ máy chủ.
 * @returns Dự án đã chuẩn hóa, hoặc null nếu bản ghi không có dấu hiệu nhận diện.
 */
function normalizeProject(project) {
  if (!project || typeof project !== 'object') return null;
  const metadata = project.rulesAndSkills ?? project.scan ?? project;
  const projectPath = project.projectPath ?? project.path ?? metadata.projectPath;
  const projectName = project.projectName ?? project.name ?? metadata.projectName ??
    projectPath?.split(/[\\/]+/).filter(Boolean).at(-1);
  if (!projectPath && !projectName && project.id == null && project.projectId == null) return null;
  const rules = list(metadata.rules).filter(name => typeof name === 'string');
  const skills = list(metadata.skills).filter(name => typeof name === 'string');
  return {
    ...project,
    projectPath,
    projectName: projectName ?? String(project.id ?? project.projectId),
    hasAgentsMd: metadata.hasAgentsMd === true,
    hasClaudeMd: metadata.hasClaudeMd === true,
    rulesCount: Number.isInteger(metadata.rulesCount) ? metadata.rulesCount : rules.length,
    skillsCount: Number.isInteger(metadata.skillsCount) ? metadata.skillsCount : skills.length,
    autoLoadedAt: metadata.autoLoadedAt ?? project.autoLoadedAt,
    rules,
    skills,
  };
}

/** Tạo khóa từ đường dẫn không phân biệt hoa thường, mã dự án hoặc trả null nếu thiếu. */
function projectKey(project) {
  const path = project?.projectPath ?? project?.path;
  if (path) return `path:${String(path).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()}`;
  const identity = project?.projectId ?? project?.id ?? project?.projectName ?? project?.name;
  return identity == null ? null : `id:${identity}`;
}

/** So khớp dự án theo ID, đường dẫn hoặc khóa đường dẫn đã chuẩn hóa. */
function projectMatches(project, identity) {
  if (identity == null) return false;
  return [project.id, project.projectId, project.projectPath].some(value =>
    value != null && String(value) === String(identity),
  ) || projectKey(project) === projectKey({ projectPath: String(identity) });
}

/** Gom trạng thái máy chủ thành dữ liệu mà tab workspace đang chọn cần dùng.
 * @param activeTab Mã tab cần hiển thị.
 * @param fullState Trạng thái dự án, ticket, lane, hộp thư và số liệu, mặc định không có dữ liệu.
 * @returns Dữ liệu đã chuẩn hóa cho tab hợp lệ; tab lạ được đổi về COMMAND.
 */
export function buildWorkspaceViewModelCore(activeTab, fullState = {}) {
  const tab = TABS.some(entry => entry.id === activeTab) ? activeTab : 'COMMAND';
  const projects = list(fullState.projects).map(normalizeProject).filter(Boolean);
  const activeProject = normalizeProject(fullState.activeProject) ??
    projects.find(project => projectMatches(project, fullState.activeProjectId ?? fullState.activeProjectPath ?? fullState.activeProject)) ??
    normalizeProject(fullState.project) ?? projects[0] ?? null;
  const view = {
    tabs: TABS.map(entry => ({ ...entry })),
    activeTab: tab,
    activeProject,
    projects,
    rendersLaneRows: tab === 'LANES',
    rendersUsageCards: tab === 'USAGE',
  };

  switch (tab) {
    case 'COMMAND':
      view.tasks = list(fullState.tasks ?? fullState.tickets);
      view.assignmentGrant = fullState.assignmentGrant ?? null;
      break;
    case 'LANES':
      view.lanes = fullState.lanes ?? [];
      view.workflowSteps = fullState.workflowSteps ?? WORKFLOW_STEPS;
      break;
    case 'MAILBOX':
      view.mailbox = fullState.mailbox ?? fullState.messages ?? [];
      view.findings = fullState.findings ?? view.mailbox.findings ?? [];
      break;
    case 'USAGE':
      view.usage = fullState.usage ?? {};
      break;
    case 'AUDIT':
      view.contextTiers = Array.isArray(fullState.contextTiers) && fullState.contextTiers.length === 3
        ? fullState.contextTiers
        : CONTEXT_TIERS.map(tier => ({ ...tier }));
      view.auditEvents = fullState.auditEvents ?? [];
      break;
  }
  return view;
}

/** Dựng payload gửi máy chủ theo thao tác và task hoặc lane đang chọn.
 * @param action Mã thao tác trên giao diện.
 * @param context Dữ liệu task, lane, grant và lựa chọn hiện tại, mặc định không có dữ liệu.
 * @returns Payload của thao tác, hoặc bản sao context nếu mã thao tác chưa biết.
 */
export function buildUiActionPayloadCore(action, context = {}) {
  const task = context.task ?? {};
  const lane = context.lane ?? {};
  const selectedTaskId = taskId(task) ?? lane.taskId ?? lane.ticketId ?? null;
  const grants = Array.isArray(context.grants) ? context.grants : [];
  const matchingGrants = grants.filter(entry => String(entry?.taskId ?? entry?.ticketId ?? '') === String(selectedTaskId));
  // Nếu task có nhiều grant, lấy grant cuối cùng trong danh sách nhận được.
  const grant = matchingGrants.at(-1)
    ?? context.grant
    ?? null;
  const selectedLaneId = lane.laneId ?? lane.id ?? context.laneId ?? null;
  const selectedRevision = taskRevision(lane) ?? taskRevision(task) ?? null;
  // Dùng các vai mặc định khi task chưa có danh sách vai được khuyến nghị.
  const recommendedSlots = Array.isArray(task.recommendedSlots) && task.recommendedSlots.length > 0
    ? task.recommendedSlots
    : [
        { role: 'RESEARCHER', model: 'Gemini 4 Neon (High)', effort: 'high', workerCount: 1 },
        { role: 'LEAD_UI', model: 'gpt-6.2-sol', effort: 'xhigh', workerCount: 1 },
        { role: 'EXECUTOR', model: 'gpt-6.2-sol', effort: 'high', workerCount: 1 },
        { role: 'TESTER', model: 'gpt-6.2-sol', effort: 'high', workerCount: 1 },
      ];
  switch (action) {
    case 'approveGrant':
      return {
        taskId: selectedTaskId,
        ownerApprovalOlId: context.ownerApprovalOlId || 'OL-2026-11-26-A14',
        slots: recommendedSlots,
      };
    case 'dispatchLane': {
      const grantSlots = Array.isArray(grant?.slots) ? grant.slots : [];
      const slotPool = grantSlots.length > 0 ? grantSlots : recommendedSlots;
      // Ưu tiên EXECUTOR, rồi slot đầu tiên, cuối cùng dùng cấu hình mặc định.
      const chosenSlot = slotPool.find(slot => slot.role === 'EXECUTOR')
        || slotPool[0]
        || { role: 'EXECUTOR', model: 'gpt-6.2-sol', effort: 'high', workerCount: 1 };
      const existingCount = Array.isArray(context.lanes)
        ? context.lanes.filter(entry => (entry?.taskId ?? entry?.ticketId) === selectedTaskId).length
        : 0;
      return {
        taskId: selectedTaskId,
        laneId: selectedLaneId || `lane-${selectedTaskId || 'task'}-${existingCount + 1}`,
        role: chosenSlot.role || 'EXECUTOR',
        model: chosenSlot.model || 'gpt-6.2-sol',
        effort: chosenSlot.effort || 'high',
        workerCount: Number.isInteger(chosenSlot.workerCount) ? chosenSlot.workerCount : 1,
      };
    }
    case 'mutateDiff':
      return {
        laneId: selectedLaneId,
        newDiffSummary: context.newDiffSummary || `UI diff update ${Date.now()}`,
        actorSlotId: lane.activeSlotId || context.slotId || 'acc1-business',
      };
    case 'qaPass':
      return {
        laneId: selectedLaneId,
        role: 'QA',
        domain: 'ui',
        actorId: context.actorId || 'qa-ui-reviewer',
        candidateRevision: selectedRevision,
        decision: 'PASS',
      };
    case 'ctoApprove':
      return {
        laneId: selectedLaneId,
        role: 'CTO',
        domain: context.domain || 'ui',
        actorId: context.actorId || `cto-${context.domain || 'ui'}-reviewer`,
        candidateRevision: selectedRevision,
        decision: 'APPROVE',
      };
    case 'integrate':
      return {
        laneId: selectedLaneId,
        expectedRevision: selectedRevision,
      };
    case 'switchAccount':
      return {
        targetWorkspace: context.slotId === 'acc1-business' ? 'PERSONAL' : 'BUSINESS',
      };
    case 'simulate429':
      return {
        laneId: selectedLaneId ?? null,
      };
    case 'resetCooldown':
      return {
        workspaceType: context.workspaceType || 'ALL',
      };
    default:
      return { ...context };
  }
}

/** Trả taskId, ticketId hoặc id dưới dạng chuỗi; thiếu mã thì trả null. */
function taskId(task) {
  const id = task?.taskId ?? task?.ticketId ?? task?.id;
  return id == null ? null : String(id);
}

/** Lấy tiêu đề từ title, name, prompt, mã task hoặc nhãn Cuộc chat. */
function taskTitle(task) {
  return task.title ?? task.name ?? task.prompt ?? taskId(task) ?? 'Cuộc chat';
}

/** Lấy revision đang dùng, kể cả khi revision được gói trong object. */
function taskRevision(record) {
  const revision = record?.candidateRevision ?? record?.revisionId ?? record?.revision;
  return revision && typeof revision === 'object' ? revision.id ?? revision.revisionId : revision;
}

const MODES = [
  ['auto_orchestrate', 'Auto-Orchestrate'], ['plan_only', 'Plan Only'], ['workspace_write', 'Workspace Write'],
];
const EFFORTS = [['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['xhigh', 'XHigh']];

/**
 * Tạo phần tử DOM, gắn thuộc tính và thêm nội dung.
 * @param {string} htmlTagName Tên thẻ HTML.
 * @param {Object<string, unknown>} attributes Thuộc tính và hàm xử lý sự kiện, mặc định không có thuộc tính bổ sung.
 * @param {...unknown} children Nội dung văn bản, Node hoặc mảng lồng.
 * @returns {HTMLElement} Phần tử đã gắn thuộc tính và nội dung.
 */
function createHtmlElement(htmlTagName, attributes = {}, ...children) {
  const element = document.createElement(htmlTagName);
  // Với từng thuộc tính, giá trị hàm ở tên bắt đầu bằng on được đăng ký làm sự kiện; false, null và undefined bị bỏ qua.
  for (const [attributeName, attributeValue] of Object.entries(attributes)) {
    if (attributeName.startsWith('on') && typeof attributeValue === 'function') {
      element.addEventListener(attributeName.slice(2), attributeValue);
    } else if (attributeValue !== false && attributeValue != null) {
      element.setAttribute(attributeName, attributeValue === true ? '' : String(attributeValue));
    }
  }
  // Duyệt nội dung sau khi trải các mảng lồng; bỏ null và undefined, thêm Node hoặc hiển thị giá trị thành chữ.
  for (const childValue of children.flat(Infinity)) {
    if (childValue == null) continue;
    if (childValue instanceof Node) element.append(childValue);
    else {
      const childText = document.createTextNode('');
      childText.textContent = String(childValue);
      element.append(childText);
    }
  }
  return element;
}

/** Tạo thuộc tính test id để tìm phần tử trong giao diện. */
const testId = value => ({ 'data-testid': value });
/** Ghép các phần tử vào một hàng giao diện. */
const row = (...children) => createHtmlElement('div', { class: 'row' }, children);
/** Tạo đoạn chữ phụ có kiểu hiển thị mờ. */
const muted = text => createHtmlElement('p', { class: 'muted' }, text);
/** Tạo nhãn nhỏ dùng cho trạng thái hoặc thông tin ngắn. */
const badge = text => createHtmlElement('span', { class: 'badge' }, text);
/** Tạo nút hành động với kiểu button mặc định. */
const button = (text, onclick, attrs = {}) => createHtmlElement('button', { type: 'button', onclick, ...attrs }, text);
/** Ghép nhãn chữ với ô nhập liệu. */
const field = (text, input) => createHtmlElement('label', { class: 'field' }, text, input);
/** Trả các cặp khóa và giá trị của danh sách lựa chọn. */
const options = selector => Object.entries(selector ?? {});

/** Tạo ô chọn có nhãn trợ năng và đánh dấu lựa chọn hiện tại.
 * @param label Tên hiển thị cho ô chọn.
 * @param choices Các lựa chọn gồm mã, chữ hiển thị và trạng thái khóa tùy chọn.
 * @param value Mã lựa chọn cần chọn ban đầu.
 * @param onchange Hàm nhận sự kiện khi người dùng đổi lựa chọn.
 * @param attrs Thuộc tính bổ sung cho ô chọn, mặc định không có thuộc tính bổ sung.
 * @returns Ô chọn đã tạo.
 */
function select(label, choices, value, onchange, attrs = {}) {
  const input = createHtmlElement('select', { 'aria-label': label, onchange, ...attrs },
    choices.map(([id, text, disabled]) => createHtmlElement('option', { value: id, disabled }, text)));
  input.value = value;
  return input;
}

/** Tạo biểu mẫu gửi dữ liệu, khóa nút trong lúc xử lý và hiện lỗi nếu thất bại.
 * @param label Chữ trên nút gửi.
 * @param action Hàm nhận dữ liệu biểu mẫu sau khi gửi.
 * @param fields Các trường được thêm vào biểu mẫu.
 * @param attrs Thuộc tính bổ sung cho biểu mẫu, mặc định không có thuộc tính bổ sung.
 * @returns Biểu mẫu có nút gửi và vùng báo lỗi.
 */
function submit(label, action, fields, attrs = {}) {
  const submitButton = createHtmlElement('button', { class: 'primary', type: 'submit' }, label);
  const error = createHtmlElement('p', { class: 'error', role: 'status', hidden: true });
  const form = createHtmlElement('form', { class: 'stack', ...attrs,
    /** Gửi dữ liệu không tải lại trang và khóa nút đến khi xử lý xong. */
    onsubmit: async event => {
    event.preventDefault();
    if (submitButton.disabled) return;
    submitButton.disabled = true;
    error.hidden = true;
    try {
      await action(Object.fromEntries(new FormData(form)));
    } catch (failure) {
      error.textContent = failure.message;
      error.hidden = false;
    } finally {
      submitButton.disabled = false;
    }
  } }, fields, error, submitButton);
  return form;
}

/** Dựng bảng cuộn từ tiêu đề cột và các dòng dữ liệu. */
function table(headers, records) {
  return createHtmlElement('div', { class: 'table-scroll', tabindex: '0', 'aria-label': 'Bảng dữ liệu' },
    createHtmlElement('table', {}, createHtmlElement('thead', {}, createHtmlElement('tr', {}, headers.map(label => createHtmlElement('th', { scope: 'col' }, label)))),
      createHtmlElement('tbody', {}, records.map(record => createHtmlElement('tr', {}, record.map(cell => createHtmlElement('td', {}, cell)))))));
}

/** Dựng quota đã dùng và thời điểm đặt lại nếu dữ liệu có giá trị.
 * @param label Tên cửa sổ quota.
 * @param sample Số liệu đã dùng và thời điểm đặt lại.
 * @returns Phần tử hiển thị tỷ lệ dùng và thời điểm đặt lại nếu có.
 */
function quotaWindow(label, sample) {
  const used = usedPercent(sample);
  const reset = sample?.resetAtUtc ?? sample?.resetsAtIso;
  return createHtmlElement('div', { class: 'quota-window' }, row(createHtmlElement('span', {}, label),
    createHtmlElement('span', { class: 'muted' }, used == null ? 'Chưa có số liệu live' : used + '% đã dùng')),
    used == null ? null : createHtmlElement('progress', { value: used, max: 100, 'aria-label': 'Quota ' + label }),
    reset && Number.isFinite(Date.parse(reset))
      ? createHtmlElement('p', { class: 'muted small' }, 'Reset ', createHtmlElement('time', { datetime: reset }, formatDisplayTime(reset)))
      : null);
}

/** Tạo công tắc đang khóa sẵn cùng nhãn cho người dùng.
 * @param label Chữ bên cạnh công tắc.
 * @param id Giá trị test id của ô công tắc.
 * @returns Ô checkbox và nhãn chứa nó.
 */
function toggleSwitch(label, id) {
  const control = createHtmlElement('input', { type: 'checkbox', role: 'switch', disabled: true, ...testId(id) });
  return { control, label: createHtmlElement('label', { class: 'toggle-field' }, control, label) };
}

/** Dựng ảnh SVG cho mã QR từ kích thước và dữ liệu đường nét.
 * @param qrData Dữ liệu mã QR gồm kích thước và đường SVG.
 * @param qrData.size Kích thước vùng mã trước phần lề.
 * @param qrData.pathData Dữ liệu đường SVG của mã.
 * @returns Hình SVG có nhãn trợ năng.
 */
function qrGraphic({ size, pathData }) {
  const namespace = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(namespace, 'svg');
  const side = size + 8;
  svg.setAttribute('class', 'remote-qr');
  svg.setAttribute('viewBox', '-4 -4 ' + side + ' ' + side);
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', 'Mã QR truy cập Agent Harness');
  svg.setAttribute('shape-rendering', 'crispEdges');
  const path = document.createElementNS(namespace, 'path');
  path.setAttribute('fill', 'currentColor');
  path.setAttribute('d', pathData);
  svg.append(path);
  return svg;
}

/** Vẽ màn hình đăng nhập và đặt tiêu điểm vào ô khóa.
 * @param root Phần tử gốc nhận màn hình đăng nhập.
 * @param onLogin Hàm kiểm tra khóa sau khi người dùng gửi biểu mẫu.
 */
export function renderLoginScreen(root, onLogin) {
  const password = createHtmlElement('input', {
    id: 'login-password', name: 'password', type: 'password', autocomplete: 'current-password', required: true,
  });
  const login = submit('Đăng nhập', onLogin, [
    createHtmlElement('div', { class: 'brand-mark', 'aria-hidden': 'true' }, 'H'),
    createHtmlElement('h1', {}, 'Agent Harness'),
    muted('Nhập khóa đăng nhập cục bộ để mở workspace.'),
    field('Khóa đăng nhập', password),
  ], { id: 'login-form', class: 'login-card stack' });
  root.replaceChildren(createHtmlElement('main', { class: 'login-screen' }, login));
  password.focus();
}

/**
 * Dựng khung workspace và trả các vùng DOM cho controller cập nhật.
 * @param callbacks Hàm tìm lịch sử, mở panel, tạo phiên, đăng xuất, đổi menu mobile và xử lý phím.
 * @returns Khung workspace cùng các vùng DOM do controller sử dụng.
 */
export function createWorkspaceShell({ enterHistoryQuery, openPanel, startSession, logout, toggleMobile, onKeyDown }) {
  const projects = createHtmlElement('section', { class: 'stack project-section', ...testId('sidebar-projects') });
  const historyList = createHtmlElement('ul', { class: 'thread-list' });
  const historySearch = createHtmlElement('input', {
    type: 'search', 'aria-label': 'Tìm đoạn chat', placeholder: 'Tìm đoạn chat…',
    /** Chuyển từ khóa mới cho controller để lọc lịch sử. */
    oninput: event => enterHistoryQuery(event.target.value),
    ...testId('chat-history-search'),
  });
  const history = createHtmlElement('section', { class: 'stack chat-history', 'aria-labelledby': 'chat-history-heading',
    ...testId('chat-history') }, createHtmlElement('h2', { id: 'chat-history-heading' }, 'Lịch sử đoạn chat'), historySearch, historyList);
  const accounts = createHtmlElement('div', { class: 'stack accounts' });
  const projectHeading = createHtmlElement('div', { class: 'project-heading' });
  const connection = createHtmlElement('span', { class: 'connection', role: 'status' }, 'Standby');
  const layers = createHtmlElement('div', { class: 'realtime' });
  const chat = createHtmlElement('section', { class: 'chat-stream', 'aria-label': 'Hội thoại', ...testId('chat-stream') });
  const composer = createHtmlElement('div', { class: 'composer-dock' });
  const panel = createHtmlElement('div', { class: 'panel-host' });
  const dev = button('Developer / Audit', event => openPanel('audit', event.currentTarget), {
    class: 'quiet', 'aria-expanded': 'false', ...testId('btn-toggle-dev-drawer'),
  });
  const accountsNav = button('Accounts & Usage', event => openPanel('usage', event.currentTarget),
    testId('nav-accounts-usage'));
  const sidebar = createHtmlElement('aside', { class: 'sidebar', id: 'workspace-sidebar' },
    createHtmlElement('div', { class: 'sidebar-top stack' },
      createHtmlElement('div', { class: 'brand' }, createHtmlElement('span', { class: 'brand-mark', 'aria-hidden': 'true' }, 'H'), 'Agent Harness'),
      button('+ New Session', () => startSession(), { class: 'new-session', ...testId('btn-new-session') }),
      history,
      projects,
      createHtmlElement('nav', { class: 'sidebar-nav', 'aria-label': 'Workspace' },
        accountsNav,
        button('Rules & Skills', event => openPanel('rules', event.currentTarget), testId('nav-rules-skills')),
        button('Automation & Remote', event => openPanel('remote', event.currentTarget), testId('nav-automation-remote')),
        button('Role Routing Matrix', event => openPanel('routing', event.currentTarget), testId('nav-role-routing')))),
    createHtmlElement('footer', { class: 'sidebar-footer stack' },
      createHtmlElement('details', { ...testId('account-quota-panel'), open: true },
        createHtmlElement('summary', {}, 'Account & Quota'), accounts),
      createHtmlElement('div', { class: 'sidebar-footer-actions' }, dev, button('Đăng xuất', logout, { class: 'quiet' }))));
  const mobileButton = button('Workspace', toggleMobile, {
    class: 'mobile-switch', 'aria-expanded': 'false', 'aria-controls': 'workspace-sidebar',
  });
  const shell = createHtmlElement('div', { class: 'shell', onkeydown: onKeyDown }, sidebar, createHtmlElement('main', { class: 'chat-workspace' },
    createHtmlElement('header', { class: 'workspace-top' }, mobileButton, projectHeading, connection), layers, chat, composer, panel));
  return { shell, projects, historyList, historySearch, accounts, accountsNav, projectHeading,
    connection, layers, chat, composer, panel, dev, mobileButton };
}

/** Vẽ danh sách dự án và đánh dấu dự án đang mở.
 * @param container Vùng DOM chứa danh sách.
 * @param projects Các dự án đã chuẩn hóa.
 * @param active Khóa của dự án đang mở.
 * @param callbacks Các hàm openProject và selectProject của danh sách.
 */
export function renderProjects(container, projects, active, { openProject, selectProject }) {
  container.replaceChildren(createHtmlElement('h2', { class: 'section-label' }, 'Workspace / Projects'),
    button('+ Open Project', event => openProject(event.currentTarget), { class: 'outline' }),
    createHtmlElement('ul', { class: 'project-list' }, projects.map(item => {
      const selected = projectKey(item) === active;
      return createHtmlElement('li', {},
        button(item.projectName, () => selectProject(item, selected), { class: 'project-button', 'aria-pressed': String(selected) }),
        createHtmlElement('div', { class: 'project-badges' }, badge(vcsLabel(item)), badge(stackLabel(item))));
    })));
}

/** Cập nhật tên dự án, đường dẫn và nhãn của nó. */
export function renderProjectHeading(heading, project) {
  heading.replaceChildren(createHtmlElement('h1', {}, project?.projectName ?? 'Workspace'),
    project?.projectPath ? createHtmlElement('p', { class: 'path', title: project.projectPath }, project.projectPath) : null,
    project ? row(badge(vcsLabel(project)), badge(stackLabel(project)), badge('Rules · Skills')) : null);
}

/** Vẽ lịch sử chat, xác nhận xóa và trạng thái khi không có kết quả.
 * @param historyList Vùng DOM chứa các phiên chat.
 * @param options Danh sách phiên chat, từ khóa, phiên đang mở, trạng thái xóa và hàm mở hoặc xóa.
 */
export function renderHistory(historyList, { tasks, query, activeTaskId, isDeleting, openTask, deleteTask }) {
  historyList.replaceChildren(...tasks.map(task => {
    const id = taskId(task);
    const open = button('', () => openTask(task), {
      class: 'thread-button', 'aria-current': String(activeTaskId === id),
    });
    open.append(createHtmlElement('span', {}, taskTitle(task)),
      createHtmlElement('span', { class: 'thread-meta' }, task.status || 'Chưa rõ trạng thái',
        task.createdAt && Number.isFinite(Date.parse(task.createdAt))
          ? [' · ', createHtmlElement('time', { datetime: task.createdAt }, formatDisplayTime(task.createdAt))] : null));
    const error = createHtmlElement('p', { class: 'error', role: 'status' });
    const confirm = createHtmlElement('div', { class: 'row thread-confirm', hidden: true });
    const remove = button('Xóa', () => {
      error.textContent = '';
      confirm.hidden = false;
      remove.hidden = true;
      approve.focus();
    }, { class: 'quiet thread-delete', 'aria-label': 'Xóa ' + taskTitle(task), disabled: isDeleting(id) });
    const approve = button('Xóa phiên', () => deleteTask(id, { approve, cancel, error }));
    const cancel = button('Giữ phiên', () => { confirm.hidden = true; remove.hidden = false; remove.focus(); });
    confirm.append(approve, cancel);
    return createHtmlElement('li', { class: 'thread-entry', 'data-task-id': id }, open, remove, confirm, error);
  }));
  if (!tasks.length) historyList.append(createHtmlElement('li', { class: 'muted small' },
    query ? 'Không tìm thấy đoạn chat.' : 'Chưa có đoạn chat trong dự án.'));
}

/** Tạo lựa chọn cho ô model từ năng lực tài khoản thực, bảo đảm không bao giờ hiển thị undefined. */
export function modelChoices(models) {
  return models.map((model) => {
    const resolvedLabel = model.label || model.displayName || model.name || model.id;
    return [model.id, resolvedLabel, Boolean(model.disabled)];
  });
}

/** Vẽ ô soạn tin và giữ trạng thái model, effort cùng bản nháp của phiên.
 * @param composer Vùng DOM chứa ô soạn tin.
 * @param options Lựa chọn hiện tại, model khả dụng, hàm gửi và hàm đổi kích thước.
 */
export function renderComposer(composer, { selected, available, availableLanes = [], openAccountsPanel = null, onSend, resize, onDraftInput }) {
  const session = selected.session;
  const suggestions = createHtmlElement('div', { class: 'row wrap', ...testId('chat-file-suggestions') });
  const attachmentChips = createHtmlElement('div', { class: 'row wrap', ...testId('chat-attachment-chips') });
  const attachmentFeedback = createHtmlElement('p', { role: 'status' });
  const maximumImageBytes = 5 * 1024 * 1024;
  const maximumImageCount = 4;
  const mimeTypes = new Set(['image/png', 'image/jpeg', 'image/webp']);

  /** In mỗi ảnh đang chuẩn bị gửi và cập nhật danh sách sau khi người dùng bỏ ảnh. */
  function showDraftImages() {
    attachmentChips.replaceChildren(...(session.draftImages ?? []).map((image, index) => {
      const name = image.name || 'Ảnh ' + (index + 1);
      const picture = createHtmlElement('img', { alt: name, class: 'chat-draft-image' });
      const reader = new FileReader();
      // Chỉ đọc tệp đang nằm trong bản nháp, nên ảnh xem trước chưa được gửi đến máy chủ.
      reader.addEventListener('load', () => { if (picture.isConnected) picture.src = reader.result; }, { once: true });
      reader.readAsDataURL(image);
      return row(picture, button(name + ' · Bỏ ảnh', () => {
        if (session.sending) return;
        session.draftImages = session.draftImages.filter((file) => file !== image);
        showDraftImages();
        prompt.focus();
      }, { class: 'quiet', ...testId('remove-chat-attachment') }));
    }));
  }
  const prompt = createHtmlElement('textarea', {
    name: 'prompt', id: 'composer-prompt', rows: '2', placeholder: 'Nhắn cho Orchestrator…',
    'aria-label': 'Nhắn cho Orchestrator',
    /** Lưu nội dung vừa nhập để bản nháp còn lại khi vẽ lại giao diện. */
    oninput: event => {
      session.draft = event.target.value;
      onDraftInput?.(event.target, suggestions);
    },
    /** Dán ảnh vào bản nháp. Khi clipboard chứa chữ, textarea dùng thao tác dán thông thường. */
    onpaste: (event) => {
      const images = [...(event.clipboardData?.files ?? [])].filter((file) => mimeTypes.has(file.type));
      if (session.sending || !images.length) return;
      event.preventDefault();
      const nextImages = [...(session.draftImages ?? []), ...images];
      if (nextImages.length > maximumImageCount || nextImages.some((image) => image.size > maximumImageBytes)) {
        attachmentFeedback.textContent = 'Mỗi tin gửi được tối đa 4 ảnh. Mỗi ảnh tối đa 5 MiB.';
        return;
      }
      session.draftImages = nextImages;
      attachmentFeedback.textContent = '';
      showDraftImages();
    },
    /** Enter gửi tin. Shift+Enter hoặc Ctrl+Enter xuống dòng và giữ bản nháp trong ô nhập. */
    onkeydown: event => {
      if (event.key !== 'Enter' || event.isComposing || event.altKey || event.metaKey) return;
      if (event.ctrlKey) {
        event.preventDefault();
        const promptInput = event.target;
        promptInput.setRangeText('\n', promptInput.selectionStart, promptInput.selectionEnd, 'end');
        promptInput.dispatchEvent(new Event('input', { bubbles: true }));
        return;
      }
      if (event.shiftKey) return;
      event.preventDefault();
      event.target.form.requestSubmit();
    },
  });
  const handle = createHtmlElement('div', { class: 'composer-resizer', tabindex: '0', role: 'separator',
    'aria-orientation': 'horizontal', 'aria-controls': 'composer-prompt', 'aria-valuemin': '56',
    'aria-label': 'Điều chỉnh chiều cao ô chat' });
  prompt.value = session.draft;
  showDraftImages();
  const fast = button('⚡ Fast', () => {
    selected.fast = !selected.fast;
    syncFast();
  }, { class: 'fast-toggle', ...testId('composer-fast-toggle') });
  const hasCallableAccount = available.length > 0;
  const effortLabelById = new Map([
    ['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['xhigh', 'XHigh'], ['max', 'Max'],
  ]);
  /** Chỉ bật công tắc Fast khi model/profile thực sự hỗ trợ chế độ Fast 1.5x (ACC-05). */
  function syncFast() {
    const activeModel = available.find(model => model.id === selected.model);
    const fastCapable = Boolean(activeModel && activeModel.fastSupported === true);
    fast.hidden = !fastCapable;
    fast.disabled = !fastCapable;
    fast.setAttribute('aria-pressed', String(fastCapable && selected.fast));
  }
  const effort = createHtmlElement('select', { 'aria-label': 'Effort', ...testId('composer-effort') });
  /** Đồng bộ danh sách mức Effort theo năng lực thật của model đang chọn (ACC-05). */
  function syncEffortOptions() {
    const activeModel = available.find(model => model.id === selected.model);
    const supportedEfforts = activeModel?.supportedEfforts?.length
      ? activeModel.supportedEfforts
      : [];
    if (supportedEfforts.length === 0) {
      effort.replaceChildren(createHtmlElement('option', { value: '', disabled: true }, 'Chưa có mức effort'));
      effort.value = '';
      effort.disabled = true;
      return;
    }
    if (!supportedEfforts.includes(selected.effort)) {
      selected.effort = activeModel.defaultEffort ?? supportedEfforts[0];
    }
    effort.replaceChildren(...supportedEfforts.map((effortId) =>
      createHtmlElement('option', { value: effortId }, effortLabelById.get(effortId) ?? effortId)));
    effort.value = selected.effort;
    effort.disabled = false;
  }
  effort.onchange = (event) => {
    selected.effort = event.target.value;
    syncWorkspaceWriteLane();
  };
  syncFast();
  syncEffortOptions();
  const laneSelect = createHtmlElement('select', { 'aria-label': 'Làn sửa tệp', ...testId('composer-lane') });
  const laneField = field('Làn sửa tệp', laneSelect);
  /** Đồng bộ danh sách làn EXECUTOR khả dụng khi người dùng chọn chế độ Workspace Write. */
  function syncWorkspaceWriteLane() {
    const isWorkspaceWrite = selected.mode === 'workspace_write';
    laneField.hidden = !isWorkspaceWrite;
    if (!isWorkspaceWrite) return;
    const matchingLanes = availableLanes.filter((lane) => lane.role === 'EXECUTOR' &&
      lane.model === selected.model && lane.effort === selected.effort && lane.status !== 'INTEGRATED');
    const currentLaneId = selected.selectedLaneId ?? selected.laneId ?? '';
    const resolvedLaneId = matchingLanes.some((lane) => lane.laneId === currentLaneId)
      ? currentLaneId
      : (matchingLanes.length === 1 ? matchingLanes[0].laneId : '');
    const laneChoices = matchingLanes.length > 0
      ? [
        ...(!resolvedLaneId && matchingLanes.length > 1 ? [['', 'Chọn làn sửa tệp…', true]] : []),
        ...matchingLanes.map((lane) => [lane.laneId, `${lane.laneId} (${lane.status || 'OPEN'})`, false]),
      ]
      : [['', 'Chưa có làn được duyệt', true]];
    selected.selectedLaneId = resolvedLaneId || null;
    laneSelect.replaceChildren(...laneChoices.map(([identifier, label, disabled]) =>
      createHtmlElement('option', { value: identifier, disabled }, label)));
    laneSelect.value = resolvedLaneId;
    laneSelect.disabled = matchingLanes.length === 0;
  }
  laneSelect.onchange = (event) => {
    selected.selectedLaneId = event.target.value || null;
  };
  const model = createHtmlElement('select', { 'aria-label': 'Orchestrator Model', ...testId('composer-model') });
  if (hasCallableAccount) {
    model.replaceChildren(...modelChoices(available).map(([identifier, label, disabled]) =>
      createHtmlElement('option', { value: identifier, disabled }, label)));
    model.value = selected.model;
    model.disabled = false;
  } else {
    model.replaceChildren(createHtmlElement('option', { value: '', disabled: true }, 'Chưa có tài khoản khả dụng'));
    model.value = '';
    model.disabled = true;
  }
  model.onchange = (event) => {
    selected.model = event.target.value;
    syncEffortOptions();
    syncFast();
    syncWorkspaceWriteLane();
  };
  const mode = select('Mode', MODES, selected.mode, event => {
    selected.mode = event.target.value;
    syncWorkspaceWriteLane();
  }, testId('composer-mode'));
  syncWorkspaceWriteLane();
  const sendLocked = Boolean(session.sending) || !hasCallableAccount || !selected.model;
  const send = createHtmlElement('button', {
    type: 'submit', class: 'primary send', disabled: sendLocked, ...testId('btn-send-chat'),
  }, 'Gửi', createHtmlElement('span', { 'aria-hidden': 'true' }, ' ↑'));
  const emptyPoolBanner = !hasCallableAccount
    ? createHtmlElement('div', { class: 'notice', role: 'status', ...testId('composer-empty-pool-notice') },
      createHtmlElement('span', {}, 'Chưa có tài khoản khả dụng trong Global Account Pool. Thêm tài khoản để mở khóa gửi chat.'),
      openAccountsPanel
        ? button('Thêm tài khoản', () => openAccountsPanel(), { class: 'quiet', ...testId('composer-add-account-cta') })
        : null)
    : null;
  const form = createHtmlElement('form', { class: 'composer', ...testId('chat-composer'),
    /** Bỏ qua tin rỗng, khi đang gửi hoặc tin chat thường khi bể tài khoản chưa có model khả dụng (vẫn cho phép lệnh /status cục bộ). */
    onsubmit: event => {
    event.preventDefault();
    const text = prompt.value.trim() || (session.draftImages?.length ? 'Ảnh đính kèm' : '');
    const isLocalSlashCommand = /^\/[a-z]+\b/u.test(text);
    if (!text || session.sending || (!isLocalSlashCommand && (!hasCallableAccount || !selected.model))) return;
    session.draft = prompt.value;
    session.sending = send.disabled = true;
    onSend(text, send);
  } }, handle, emptyPoolBanner, prompt, attachmentChips, attachmentFeedback, suggestions, createHtmlElement('div', { class: 'composer-controls' },
    field('Mode', mode), laneField, createHtmlElement('div', { class: 'composer-models' },
      field('Orchestrator Model', model), field('Effort', effort), fast, send)));
  composer.replaceChildren(form, createHtmlElement('p', { class: 'composer-footnote' }, 'Enter để gửi. Shift+Enter hoặc Ctrl+Enter để xuống dòng.'));
  const grow = resize(prompt, handle, session);
  grow();
}

/**
 * Cho xem đoạn chat và tệp sẽ thay đổi trước khi xác nhận Rewind hoặc sửa tin nhắn.
 * @param preview Dữ liệu xem trước, có số tin nhắn và kết quả theo từng tệp.
 * @param originalText Tin nhắn cũ khi mở chế độ sửa. Bỏ qua khi chỉ quay lại mốc.
 * @param signal Đóng hộp thoại khi người dùng rời dự án hoặc phiên hiện tại.
 * @returns Lựa chọn giữ/khôi phục tệp, nội dung sửa nếu có, hoặc null khi hủy.
 */
export function confirmChatRewind({ preview, originalText, signal }) {
  if (signal?.aborted) return Promise.resolve(null);
  const editing = typeof originalText === 'string';
  const replacement = editing ? createHtmlElement('textarea', { required: true, rows: 5,
    'data-testid': 'rewind-replacement-text' }, originalText) : null;
  const restoreFiles = createHtmlElement('input', { type: 'checkbox', ...testId('rewind-restore-files') });
  const fileOptions = preview.filesRestoreAvailable
    ? field('Hoàn tác các tệp đã liệt kê', restoreFiles)
    : muted('Phiên này chỉ hỗ trợ quay lại lịch sử chat. Các tệp trên đĩa sẽ được giữ.');
  const fileList = createHtmlElement('ul', { ...testId('rewind-file-list') },
    (preview.fileResults ?? []).map((file) => createHtmlElement('li', {},
      (file.file ?? file.relativePath ?? '') + (file.status === 'SKIPPED_OWNER_MODIFIED' ? ' · Giữ bản bạn đã sửa' : ''))));
  fileList.hidden = (preview.fileResults?.length ?? 0) === 0;
  const dialog = createHtmlElement('dialog', { 'aria-label': editing ? 'Sửa tin nhắn' : 'Quay lại mốc',
    ...testId('rewind-dialog') });
  return new Promise((resolve) => {
    /** Xóa hộp thoại một lần rồi trả lựa chọn để controller gửi lên máy chủ. */
    function settle(result) {
      signal?.removeEventListener('abort', dismiss);
      if (dialog.open) dialog.close();
      dialog.remove();
      resolve(result);
    }
    /** Đóng hộp thoại khi bấm Hủy, Escape hoặc rời phiên. */
    function dismiss() { settle(null); }
    const form = createHtmlElement('form', { class: 'stack', onsubmit(event) {
      event.preventDefault();
      if (editing && !replacement.value.trim()) {
        replacement.focus();
        return;
      }
      settle({ restoreFiles: preview.filesRestoreAvailable && restoreFiles.checked,
        ...(editing ? { replacementText: replacement.value.trim() } : {}) });
    } }, createHtmlElement('h2', {}, editing ? 'Sửa tin nhắn và gửi lại' : 'Quay lại mốc chat'),
      muted('Sẽ ẩn ' + preview.messageCount + ' tin nhắn tính từ mốc này.'),
      replacement ? field('Nội dung muốn gửi lại', replacement) : null,
      fileList, fileOptions,
      row(button('Hủy', dismiss), createHtmlElement('button', { type: 'submit',
        class: 'primary', ...testId('confirm-rewind') }, editing ? 'Lưu và gửi lại' : 'Quay lại')));
    dialog.append(form);
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      dismiss();
    }, { once: true });
    signal?.addEventListener('abort', dismiss, { once: true });
    document.body.append(dialog);
    dialog.showModal();
  });
}

/** Giữ câu trả lời và đoạn mã dưới dạng chữ. Đoạn nằm giữa hai dấu huyền được vẽ bằng thẻ code. */
function renderInlineChatText(text) {
  return text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/u).map((part) => {
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return createHtmlElement('code', {}, part.slice(1, -1));
    }
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return createHtmlElement('strong', {}, part.slice(2, -2));
    }
    return document.createTextNode(part);
  });
}

/** Vẽ mã và cho nút Sao chép lấy đúng nội dung bên trong hàng rào Markdown. */
function renderChatCodeBlock(codeText, language) {
  const feedback = createHtmlElement('span', { role: 'status' });
  const copyButton = button('Sao chép mã', async () => {
    try {
      await navigator.clipboard.writeText(codeText);
      feedback.textContent = 'Đã sao chép';
    } catch {
      feedback.textContent = 'Chưa sao chép được. Bạn có thể chọn và sao chép đoạn mã.';
    }
  }, testId('copy-chat-code'));
  return createHtmlElement('div', { class: 'chat-code', ...testId('chat-code-block') },
    row(language ? muted(language) : null, copyButton, feedback),
    createHtmlElement('pre', {}, createHtmlElement('code', {}, codeText)));
}

/**
 * Vẽ Markdown từ câu trả lời đang nhận, gồm đoạn văn, tiêu đề, danh sách và khối mã.
 * Ví dụ, chuỗi <img> vẫn hiện nguyên văn. Model có thể gửi dấu đóng khối mã ở chunk sau.
 */
function renderAssistantChatText(text) {
  const markdown = createHtmlElement('div', { class: 'chat-markdown' });
  const lines = String(text ?? '').replaceAll('\r\n', '\n').split('\n');
  let position = 0;
  let paragraph = [];
  const codeFencePattern = /^\s*(`{3,}|~{3,})([\w+.-]*)\s*$/u;
  const headingPattern = /^(#{1,4})\s+(.+)$/u;
  const bulletPattern = /^\s*[-+*]\s+(.+)$/u;

  /** Vẽ những dòng văn bản tích lũy trước khi bắt đầu khối Markdown khác. */
  function appendParagraph() {
    if (!paragraph.length) return;
    markdown.append(createHtmlElement('p', {}, renderInlineChatText(paragraph.join('\n'))));
    paragraph = [];
  }

  // Đọc theo thứ tự nhận được. Khi gặp khối riêng, lưu đoạn văn đang đọc trước khi vẽ khối mới.
  while (position < lines.length) {
    const line = lines[position];
    position += 1;
    const codeFence = codeFencePattern.exec(line);
    const heading = headingPattern.exec(line);
    const bullet = bulletPattern.exec(line);
    if (codeFence) {
      appendParagraph();
      const [openingFence, language] = codeFence.slice(1);
      const codeLines = [];
      // Giữ khoảng trắng bên trong mã và dừng tại hàng rào cùng loại. Khối chưa đóng vẫn đọc được khi đang stream.
      while (position < lines.length) {
        const codeLine = lines[position];
        position += 1;
        const closingFence = codeFencePattern.exec(codeLine);
        if (closingFence && !closingFence[2] && closingFence[1].startsWith(openingFence)) break;
        codeLines.push(codeLine);
      }
      markdown.append(renderChatCodeBlock(codeLines.join('\n'), language));
    } else if (heading) {
      appendParagraph();
      markdown.append(createHtmlElement('h' + (heading[1].length + 2), {}, renderInlineChatText(heading[2])));
    } else if (bullet) {
      appendParagraph();
      const items = createHtmlElement('ul', {}, createHtmlElement('li', {}, renderInlineChatText(bullet[1])));
      // Các dòng gạch đầu dòng liên tiếp cùng thuộc một danh sách.
      while (position < lines.length) {
        const nextBullet = bulletPattern.exec(lines[position]);
        if (!nextBullet) break;
        items.append(createHtmlElement('li', {}, renderInlineChatText(nextBullet[1])));
        position += 1;
      }
      markdown.append(items);
    } else if (line.trim()) {
      paragraph.push(line);
    } else {
      appendParagraph();
    }
  }
  appendParagraph();
  return markdown;
}

/** Vẽ gợi ý ban đầu hoặc tin nhắn của phiên rồi cuộn xuống nếu cần.
 * @param chat Vùng DOM chứa hội thoại.
 * @param composer Ô soạn tin dùng để điền gợi ý mẫu.
 * @param session Phiên chat có danh sách tin nhắn.
 * @param scrollToBottom true để cuộn tới tin nhắn cuối sau khi cập nhật.
 * @param options Hành động quay lại mốc hoặc sửa tin nhắn đã lưu.
 */
export function renderChat(chat, composer, session, scrollToBottom, { onRewind, onEdit, readAttachment } = {}) {
  const initial = !session.messages.length;
  const view = initial ? createHtmlElement('div', { class: 'chat-empty' },
    createHtmlElement('div', { class: 'chat-glyph', 'aria-hidden': 'true' }, '◇'),
    createHtmlElement('h2', {}, 'Chúng ta xây gì tiếp theo?'),
    muted('Mô tả một việc bạn muốn Orchestrator xử lý trong workspace.'),
    createHtmlElement('div', { class: 'suggestions' }, [
      'Khảo sát cấu trúc dự án', 'Lập kế hoạch cho tính năng mới', 'Tóm tắt công việc đang chạy',
    ].map(text => button(text, () => {
      const input = composer.querySelector('textarea');
      input.value = text;
      input.dispatchEvent(new Event('input'));
      input.focus();
    })))) : createHtmlElement('div', { class: 'messages', role: 'log', 'aria-label': 'Tin nhắn' },
    session.messages.map((message) => {
      const { speaker, text, configuration, messageId } = message;
      // Chỉ tin nhắn thật đã lưu của Owner có mã dùng để xác định mốc trên máy chủ.
      const actions = speaker === 'Bạn' && messageId
        ? row(onEdit ? button('Sửa tin nhắn', () => onEdit(message), testId('edit-chat-message')) : null,
          onRewind ? button('Quay lại mốc', () => onRewind(message), testId('rewind-chat-message')) : null) : null;
      const messageContent = speaker === 'Bạn' ? createHtmlElement('p', {}, text) : renderAssistantChatText(text);
      const images = (message.attachments ?? []).map((attachment, index) => {
        const picture = createHtmlElement('img', { alt: 'Ảnh đính kèm ' + (index + 1), class: 'chat-message-image' });
        void readAttachment?.(attachment.attachmentId).then((url) => {
          if (picture.isConnected) picture.src = url;
        }).catch(() => {
          if (picture.isConnected) picture.replaceWith(muted('Chưa tải được ảnh đính kèm.'));
        });
        return picture;
      });
      return createHtmlElement('article', { class: speaker === 'Bạn' ? 'message outgoing' : 'message' },
        createHtmlElement('h3', {}, speaker), messageContent, images, configuration && badge(configuration), actions);
    }));
  chat.replaceChildren(view);
  if (scrollToBottom && !initial) chat.scrollTop = chat.scrollHeight;
}

export {
  EFFORTS, MODES, badge, button, field, createHtmlElement, muted, normalizeProject, options,
  projectKey, projectMatches, qrGraphic, quotaWindow, row, select, submit, table, taskId, taskTitle,
  testId, toggleSwitch,
};

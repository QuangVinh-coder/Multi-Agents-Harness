/**
 * Controller phía trình duyệt quản lý đăng nhập, đổi dự án, kết nối SSE realtime và Account Pool.
 * Mọi yêu cầu mạng gắn với AbortController theo vòng đời dự án đang mở để tránh dữ liệu cũ ghi đè màn hình mới.
 */
import { MODES, normalizeProject, options, projectKey, taskId } from '../../views/workspace_view.js';

export const ROLES = ['Orchestrator', 'Planner', 'Researcher', 'Maintainer', 'Lead', 'Executor', 'Tester', 'CTO', 'Commenter'];
export const LIVE_STATES = new Set(['RESERVED', 'RUNNING', 'START_UNKNOWN']);
export const DONE_STATES = new Set(['EXITED', 'COMMITTED', 'FAILED_TO_START']);
const SSE_RETRY_MIN_MS = 300;
const SSE_RETRY_MAX_MS = 4000;
const DEFAULT_PRESET = 'harness-default';

/** Tạo cấu hình model cho một vai, mặc định dùng effort `high`.
 * @param {string} provider Nhà cung cấp model.
 * @param {string} model Mã model.
 * @param {string} effort Mức effort, mặc định là `high`.
 * @returns {{provider: string, model: string, effort: string}} Cấu hình model của vai.
 */
const fallbackSlot = (provider, model, effort = 'high') => ({ provider, model, effort });
const neon = fallbackSlot('antigravity', 'gemini-4-neon');
const hydrogen = fallbackSlot('antigravity', 'gemini-4-hydrogen');
const sol = fallbackSlot('codex', 'gpt-6.2-sol');
const astra = fallbackSlot('codex', 'gpt-6.2-astra', 'medium');
const opus = fallbackSlot('claude', 'claude-opus-5.5');
const sonnet = fallbackSlot('claude', 'claude-sonnet-5.5');
const lead = { ...sol, effort: 'xhigh' };

/** Gán các cấu hình model lần lượt cho danh sách vai trong `ROLES`.
 * @param {string} label Tên preset hiển thị.
 * @param {...object} slots Cấu hình model theo đúng thứ tự vai.
 * @returns {object} Preset gồm tên và cấu hình theo vai.
 */
function preset(label, ...slots) {
  return {
    label,
    roles: Object.fromEntries(slots.map((slot, i) => [ROLES[i].toUpperCase(), slot])),
  };
}

const FALLBACK_POLICY = {
  defaultPreset: DEFAULT_PRESET,
  providers: {
    antigravity: { models: {
      'gemini-4-neon': { label: 'Gemini 4 Neon', roles: ['ORCHESTRATOR', 'PLANNER', 'RESEARCHER', 'MAINTAINER', 'CTO'] },
      'gemini-4-argon': { label: 'Gemini 4 Argon', roles: ['ORCHESTRATOR', 'PLANNER', 'CTO'], sunsetAt: '2026-11-30T00:00:00+07:00' },
      'gemini-4-hydrogen': { label: 'Gemini 4 Hydrogen', roles: ['COMMENTER'] },
      'gemini-4-carbon': { label: 'Gemini 4 Carbon', roles: ['ORCHESTRATOR', 'PLANNER', 'RESEARCHER', 'MAINTAINER', 'CTO'] },
    } },
    codex: { models: {
      'gpt-6.2-sol': { label: 'GPT-6.2 Sol', roles: ['ORCHESTRATOR', 'PLANNER', 'RESEARCHER', 'MAINTAINER', 'LEAD', 'EXECUTOR', 'TESTER'] },
      'gpt-6.2-astra': { label: 'GPT-6.2 Astra', roles: ['ORCHESTRATOR', 'PLANNER', 'RESEARCHER', 'MAINTAINER', 'LEAD', 'CTO', 'TESTER'] },
    } },
    claude: { models: {
      'claude-opus-5.5': { label: 'Claude Opus 5.5', roles: ['ORCHESTRATOR', 'PLANNER', 'RESEARCHER', 'MAINTAINER', 'CTO'] },
      'claude-sonnet-5.5': { label: 'Claude Sonnet 5.5', roles: ['PLANNER', 'RESEARCHER', 'MAINTAINER', 'LEAD', 'EXECUTOR', 'TESTER'] },
    } },
  },
  presets: {
    [DEFAULT_PRESET]: preset('Harness Default (Gemini + Codex)', neon, neon, neon, neon, lead, sol, sol, astra, hydrogen),
    'claude-codex-hybrid': preset('Claude Code + Codex Hybrid', opus, opus, { ...opus, effort: 'medium' },
      { ...opus, effort: 'medium' }, lead, sol, sol, { ...opus, effort: 'medium' }),
    'all-codex': preset('All-Codex Team', astra, astra, astra, astra, lead, sol, sol, astra),
    'all-claude': preset('All-Claude Code Team', opus, opus, { ...opus, effort: 'medium' },
      { ...opus, effort: 'medium' }, { ...opus, effort: 'medium' }, sonnet, sonnet, { ...opus, effort: 'medium' }),
  },
};

/** Ghép đường dẫn API với các tham số query đã mã hóa. */
const endpoint = (pathname, query) => pathname + '?' + new URLSearchParams(query);

// Harness dùng SHA-256 của đường dẫn chuẩn hóa để khớp projectId của máy chủ.
// Phép tính này dùng được trên LAN HTTP, nơi Web Crypto digest có thể không khả dụng.
function sha256Hex(messageBytes) {
  const roundConstants = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ];
  const hashState = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const paddedMessage = new Uint8Array(Math.ceil((messageBytes.length + 9) / 64) * 64);
  paddedMessage.set(messageBytes);
  paddedMessage[messageBytes.length] = 0x80;
  const messageView = new DataView(paddedMessage.buffer);
  messageView.setBigUint64(paddedMessage.length - 8, BigInt(messageBytes.length) * 8n);
  const messageSchedule = new Uint32Array(64);
  /** Xoay vòng phải các bit của từ 32 bit trong phép tính SHA-256.
   * @param {number} inputWord Từ 32 bit cần xoay.
   * @param {number} rotationAmount Số bit dịch sang phải.
   * @returns {number} Từ sau khi các bit tràn bên phải được chuyển sang trái.
   */
  const rotate = (inputWord, rotationAmount) =>
    (inputWord >>> rotationAmount) | (inputWord << (32 - rotationAmount));
  // Mỗi khối 64 byte được xử lý riêng; kết quả khối này làm đầu vào cho khối kế tiếp.
  for (let blockOffset = 0; blockOffset < paddedMessage.length; blockOffset += 64) {
    // Đọc 16 từ 32 bit đầu tiên của khối hiện tại vào lịch thông điệp.
    for (let wordIndex = 0; wordIndex < 16; wordIndex++) {
      messageSchedule[wordIndex] = messageView.getUint32(blockOffset + wordIndex * 4);
    }
    // Sau 16 từ đầu, tạo từng từ còn lại theo công thức SHA-256 bằng các từ cách 2, 7, 15 và 16 vị trí.
    for (let wordIndex = 16; wordIndex < messageSchedule.length; wordIndex++) {
      const wordFifteenPositionsBack = messageSchedule[wordIndex - 15];
      const wordTwoPositionsBack = messageSchedule[wordIndex - 2];
      const smallSigmaZero = rotate(wordFifteenPositionsBack, 7)
        ^ rotate(wordFifteenPositionsBack, 18) ^ (wordFifteenPositionsBack >>> 3);
      const smallSigmaOne = rotate(wordTwoPositionsBack, 17)
        ^ rotate(wordTwoPositionsBack, 19) ^ (wordTwoPositionsBack >>> 10);
      messageSchedule[wordIndex] = messageSchedule[wordIndex - 16] + smallSigmaZero
        + messageSchedule[wordIndex - 7] + smallSigmaOne;
    }
    let [workingStateA, workingStateB, workingStateC, workingStateD,
      workingStateE, workingStateF, workingStateG, workingStateH] = hashState;
    // Chạy đủ 64 lượt; mỗi lượt dùng một từ lịch và hằng số tương ứng để cập nhật tám từ trạng thái.
    for (let roundIndex = 0; roundIndex < messageSchedule.length; roundIndex++) {
      const upperSigmaOne = rotate(workingStateE, 6)
        ^ rotate(workingStateE, 11) ^ rotate(workingStateE, 25);
      const chooseResult = (workingStateE & workingStateF) ^ (~workingStateE & workingStateG);
      const firstTemporaryValue = workingStateH + upperSigmaOne + chooseResult
        + roundConstants[roundIndex] + messageSchedule[roundIndex];
      const upperSigmaZero = rotate(workingStateA, 2)
        ^ rotate(workingStateA, 13) ^ rotate(workingStateA, 22);
      const majorityResult = (workingStateA & workingStateB)
        ^ (workingStateA & workingStateC) ^ (workingStateB & workingStateC);
      workingStateH = workingStateG;
      workingStateG = workingStateF;
      workingStateF = workingStateE;
      workingStateE = (workingStateD + firstTemporaryValue) >>> 0;
      workingStateD = workingStateC;
      workingStateC = workingStateB;
      workingStateB = workingStateA;
      workingStateA = (firstTemporaryValue + upperSigmaZero + majorityResult) >>> 0;
    }
    const updatedHashWords = [workingStateA, workingStateB, workingStateC, workingStateD,
      workingStateE, workingStateF, workingStateG, workingStateH];
    // Cộng trạng thái sau 64 lượt vào tổng băm trước khi xử lý khối tiếp theo.
    for (let wordIndex = 0; wordIndex < hashState.length; wordIndex++) {
      hashState[wordIndex] += updatedHashWords[wordIndex];
    }
  }
  return Array.from(hashState, hashWord => hashWord.toString(16).padStart(8, '0')).join('');
}

/** Tạo SHA-256 từ đường dẫn dự án, hạ chữ với đường dẫn Windows để khớp mã máy chủ.
 * @param {object|null} project Dự án cần lấy đường dẫn.
 * @returns {string|null} Mã dự án dùng để khớp với máy chủ.
 */
function projectIdFor(project) {
  if (!project?.projectPath) return null;
  const path = project.projectPath;
  const rootKey = /^(?:[a-z]:\\|\\\\)/i.test(path) ? path.toLowerCase() : path;
  return sha256Hex(new TextEncoder().encode(rootKey));
}

/** Tạo trạng thái trống cho phiên chat, mạng, worker và cấu hình điều phối của một dự án. */
function newWorkspace() {
  return {
    session: { task: null, messages: [], draft: '' }, sessions: new Map(),
    network: null, workers: new Map(), conflicts: new Map(), steeringResults: new Set(),
    historyQuery: '', routing: null, mode: MODES[0][0], model: '', effort: 'high', fast: false,
  };
}

/** Tạo bộ nhớ đệm trống cho hồ sơ và mức dùng của một mã liên kết dự án. */
function newAccountPool() {
  return { usage: new Map(), profiles: [], profileFast: new Map(), legacyUsage: null };
}

/** Ghi xung đột đang chờ Owner hoặc gỡ nó khi sự kiện steering đã có kết quả.
 * @param {object} target Workspace nhận cập nhật.
 * @param {object} event Sự kiện steering do máy chủ gửi.
 */
function applySteering(target, event) {
  if (!event?.steeringId) return;
  if (event.kind === 'SCOPE_CONFLICT' && event.state === 'AWAITING_OWNER' && !event.decision) {
    target.conflicts.set(event.steeringId, event);
  } else {
    target.conflicts.delete(event.steeringId);
  }
}

/** Máy chủ nắm quyền rebind. Controller giữ request và SSE theo vòng đời dự án đang xem. */
export function createWorkspaceController(view) {
  let token = null;
  let state = {};
  let project = null;
  let workspaces = new Map();
  let workspace = newWorkspace();
  let policy = FALLBACK_POLICY;
  let accountPool = newAccountPool();
  const accountPools = new Map();
  let projectLifetime = new AbortController();
  let openingProject;
  const notices = new Set();

  /** Gửi yêu cầu JSON và đổi mã lỗi máy chủ thành thông báo dễ hiểu cho giao diện.
   * @param {string} path Đường dẫn API.
   * @param {object|undefined} body Dữ liệu POST, hoặc `undefined` cho GET.
   * @param {AbortSignal|undefined} signal Tín hiệu hủy nếu caller có.
   * @returns {Promise<object>} Dữ liệu JSON máy chủ trả về.
   * @throws {Error} Khi yêu cầu bị hủy, lỗi mạng hoặc máy chủ trả lỗi.
   */
  async function sendRequest(path, body, signal) {
    const headers = { Accept: 'application/json' };
    if (token) headers.Authorization = 'Bearer ' + token;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetch(path, {
      headers, signal, cache: 'no-store', credentials: 'same-origin',
      method: body === undefined ? 'GET' : 'POST', body: body === undefined ? undefined : JSON.stringify(body),
    });
    signal?.throwIfAborted();
    const data = await response.json();
    signal?.throwIfAborted();
    if (!response.ok || data?.ok === false) {
      const messages = {
        INVALID_PROJECT_PATH: 'Không mở được thư mục. Kiểm tra đường dẫn dự án trên máy.',
        ERR_AUTH_DIR_NOT_ALLOWED: 'Chọn thư mục xác thực trong phạm vi đã cấu hình cho Harness.',
        ERR_PROFILE_ALREADY_EXISTS: 'Thư mục xác thực này đã có profile cho loại workspace đã chọn.',
        ERR_TASK_NOT_FOUND: 'Phiên này đã được xóa hoặc không còn tồn tại.',
        ERR_PICK_FOLDER_WINDOWS_REQUIRED: 'Hộp thoại chọn thư mục cần máy chủ Windows. Bạn vẫn có thể dán đường dẫn.',
        ERR_PICK_FOLDER_FAILED: 'Không mở được hộp thoại trên máy chủ Windows. Bạn vẫn có thể dán đường dẫn.',
        ERR_REMOTE_WEB_BIND_FAILED: 'Không mở được cổng Remote Access trên máy chủ.',
        ERR_INVALID_REMOTE_INSTANCE_NAME: 'Tên phiên chỉ được dùng chữ không dấu, số, dấu chấm, gạch dưới và gạch ngang.',
        ERR_KEEPAWAKE_SCRIPT_NOT_FOUND: 'Máy chủ chưa có SmartKeepAwake_Worker.ps1 trong thư mục Scripts.',
      };
      const error = new Error(Object.hasOwn(messages, data?.error)
        ? messages[data.error] : 'Yêu cầu chưa hoàn tất (HTTP ' + response.status + ').');
      error.code = data?.error;
      error.status = response.status;
      throw error;
    }
    return data;
  }


  /** Gửi yêu cầu gắn với dự án đang mở và, nếu có, vòng đời riêng của panel.
   * @param {string} path Đường dẫn API.
   * @param {object|undefined} body Dữ liệu POST, hoặc `undefined` cho GET.
   * @param {AbortSignal|undefined} signal Tín hiệu hủy riêng của caller, nếu có.
   * @returns {Promise<object>} Dữ liệu JSON máy chủ trả về.
   * @throws {Error} Khi yêu cầu lỗi hoặc một trong các tín hiệu bị hủy.
   */
  function request(path, body, signal) {
    // Request thuộc cả dự án đang xem lẫn panel khởi tạo nó, nếu panel có vòng đời riêng.
    const projectSignal = projectLifetime.signal;
    const lifetime = signal ? AbortSignal.any([projectSignal, signal]) : projectSignal;
    return sendRequest(path, body, lifetime);
  }

  /** Gửi hoặc đọc ảnh của đúng dự án và phiên. Token chỉ đi qua tiêu đề xác thực. */
  async function requestChatAttachment(projectId, taskId, attachmentId = null, image = null) {
    const signal = projectLifetime.signal;
    const query = new URLSearchParams({ projectId, taskId });
    const attachmentPath = '/api/chat/attachments' + (attachmentId ? '/' + encodeURIComponent(attachmentId) : '');
    const headers = { Accept: image ? 'application/json' : 'image/png, image/jpeg, image/webp' };
    if (token) headers.Authorization = 'Bearer ' + token;
    if (image) headers['Content-Type'] = image.type;
    const response = await fetch(attachmentPath + '?' + query, { headers, signal, cache: 'no-store',
      credentials: 'same-origin', method: image ? 'POST' : 'GET', body: image });
    signal.throwIfAborted();
    if (!response.ok) throw new Error('Ảnh chưa tải được (HTTP ' + response.status + ').');
    return image ? response.json() : response.blob();
  }

  /** Mở luồng sự kiện đã gắn Bearer với dự án hiện tại để chat đọc phản hồi từng phần.
   * @param {string} path Đường dẫn GET SSE đã chứa projectId và taskId.
   * @param {string|undefined} lastEventId Mã cuối cùng đã nhận để máy chủ phát lại phần còn thiếu.
   * @param {AbortSignal|undefined} signal Tín hiệu hủy riêng của phiên chat, nếu có.
   * @returns {Promise<Response>} Phản hồi SSE còn mở để caller đọc từng khung.
   * @throws {Error} Khi token thiếu, luồng không hợp lệ, máy chủ từ chối hoặc yêu cầu bị hủy.
   */
  async function requestEventStream(path, lastEventId, signal) {
    const projectSignal = projectLifetime.signal;
    const lifetime = signal ? AbortSignal.any([projectSignal, signal]) : projectSignal;
    const headers = { Accept: 'text/event-stream' };
    if (token) headers.Authorization = 'Bearer ' + token;
    if (lastEventId) headers['Last-Event-ID'] = lastEventId;
    const response = await fetch(path, { headers, signal: lifetime, cache: 'no-store', credentials: 'same-origin' });
    lifetime.throwIfAborted();
    if (!response.ok || !response.body || !response.headers.get('Content-Type')?.startsWith('text/event-stream')) {
      const details = await response.json().catch(() => null);
      const error = new Error(details?.error || 'Luồng chat tạm thời gián đoạn.');
      error.code = details?.error;
      error.status = response.status;
      throw error;
    }
    return response;
  }

  /** Đăng nhập Owner, nạp trạng thái và chính sách model rồi mở dự án hiện hành.
   * @param {object} credentials Thông tin đăng nhập.
   * @param {string} credentials.password Khóa Owner.
   * @returns {Promise<void>} Hoàn tất sau khi dựng giao diện chính.
   * @throws {Error} Khi đăng nhập hoặc nạp trạng thái ban đầu thất bại.
   */
  async function login({ password }) {
    let authenticationResponse;
    try {
      authenticationResponse = await request('/api/auth/login', {
        username: 'owner', password, workspaceType: 'BUSINESS',
      });
    } catch (error) {
      throw new Error(error.code === 'UNAUTHORIZED' ? 'Khóa đăng nhập không hợp lệ.' : error.message);
    }
    token = authenticationResponse.token;
    try {
      [state, policy] = await Promise.all([
        request('/api/state'), request('/api/model-policy').catch(() => FALLBACK_POLICY),
      ]);
    } catch (error) {
      void revokeToken();
      token = null;
      disconnectProject();
      throw error;
    }
    view.mountShell();
    activateProject(normalizeProject(state.activeProject ?? state.projects?.[0]), policy.projectId);
  }

  /** Yêu cầu máy chủ thu hồi token, bỏ qua lỗi mạng nếu máy chủ đã mất kết nối.
   * @returns {Promise<object|undefined>} Phản hồi đăng xuất hoặc `undefined` nếu request lỗi.
   */
  function revokeToken() {
    return sendRequest('/api/auth/logout', {}).catch(() => {
      // Vẫn thoát phiên trên máy người dùng khi máy chủ đã mất kết nối.
    });
  }

  /** Đóng vùng làm việc đang xem, xóa dữ liệu phiên và trở về màn hình đăng nhập.
   * @returns {Promise<void>} Hoàn tất sau khi kết thúc yêu cầu thu hồi token.
   */
  async function logout() {
    const revocation = revokeToken();
    disconnectProject();
    view.closePanel();
    token = null;
    state = {};
    project = null;
    workspaces = new Map();
    workspace = newWorkspace();
    policy = FALLBACK_POLICY;
    accountPool = newAccountPool();
    accountPools.clear();
    notices.clear();
    document.title = 'Agent Harness';
    view.showLogin();
    await revocation;
  }

  /** Thêm ticket vào state hoặc thay bản cũ có cùng mã ticket.
   * @param {object} task Ticket máy chủ vừa trả về.
   */
  function cacheTask(task) {
    state.tasks = [...(state.tasks ?? []).filter(item => taskId(item) !== taskId(task)), task];
  }

  /** Hủy yêu cầu và SSE của dự án hiện tại, rồi báo view rằng luồng đã dừng. */
  function disconnectProject() {
    const network = workspace.network;
    // Hủy request ngay cả khi SSE chưa có kết nối, ví dụ dự án đang ở Standby.
    projectLifetime.abort();
    projectLifetime = new AbortController();
    workspace.network = null;
    // Reader có thể đang chờ dữ liệu hoặc đang tạm dừng để đọc status. Đóng nó ở cả hai trường hợp.
    if (network?.reader) void network.reader.cancel().catch(() => {
      // Abort fetch có thể đã đóng reader.
    });
    view.setLive(false);
  }

  /** Chuyển giao diện sang dự án đã xác nhận, mở SSE khi mã liên kết khớp dự án.
   * @param {object} next Dự án mới.
   * @param {string|null|undefined} binding Mã liên kết do máy chủ xác nhận.
   */
  function activateProject(next, binding) {
    // Sau khi máy chủ xác nhận dự án, ngắt luồng cũ trước khi giao dữ liệu mới cho màn hình.
    disconnectProject();
    view.closePanel();
    if (binding !== policy.projectId) policy = { ...policy, projectId: binding };
    // Global Account Pool dùng chung cho mọi dự án và cả trạng thái Standby (ACC-01 / ACC-07).
    project = next;
    const key = projectKey(next);
    if (!workspaces.has(key)) workspaces.set(key, newWorkspace());
    workspace = workspaces.get(key);
    workspace.projectId = projectIdFor(next);
    view.projectChanged();
    // Khi supervisor ACTIVE, máy chủ có thể giữ binding cũ. Dự án ngoài pool chỉ xem ở Standby.
    if (binding && workspace.projectId === binding) void connectStream(workspace);
    void refreshProfiles().catch(error => reportRefreshError(error));
  }

  /** Xin mở dự án. Chỉ đổi dự án trên giao diện khi máy chủ cho phép. Nếu phiên đang chạy và yêu cầu bị từ chối, giữ dự án đang dùng.
   * @param {string} projectPath Đường dẫn thư mục cần mở.
   * @returns {Promise<void>} Hoàn tất sau khi máy chủ xác nhận và giao diện chuyển dự án.
   * @throws {Error} Nếu đã có yêu cầu mở đang chạy hoặc máy chủ từ chối yêu cầu.
   */
  async function openProject(projectPath) {
    const signal = projectLifetime.signal;
    // open thay đổi binding trên máy chủ. Tuần tự hóa thao tác mở để phản hồi không đảo thứ tự chọn.
    if (openingProject === signal) throw new Error('Đang mở dự án. Vui lòng đợi yêu cầu hoàn tất.');
    openingProject = signal;
    try {
      const result = await request('/api/projects/open', { projectPath: projectPath.trim() });
      const opened = normalizeProject(result.project);
      const binding = Object.hasOwn(result, 'orchestrationProjectId') ? result.orchestrationProjectId
        : policy.projectId && (await request('/api/model-policy')).projectId;
      signal.throwIfAborted();
      state.projects = [...(state.projects ?? []).filter(item => projectKey(item) !== projectKey(opened)), opened];
      activateProject(opened, binding);
    } finally {
      if (openingProject === signal) openingProject = null;
    }
  }

  /** Lọc model theo vai và nhà cung cấp, vẫn giữ model trong preset hoặc đang chọn.
   * @param {string} role Vai cần tìm model.
   * @param {string|null} providerId Chỉ lấy nhà cung cấp này nếu được truyền.
   * @param {string} currentModel Model hiện tại được giữ lại trong danh sách.
   * @returns {Array<object>} Các model hợp vai, kể cả model khóa Owner hoặc thuộc preset.
   */
  function modelsFor(role, providerId = null, currentModel = '') {
    const presetModels = new Set(Object.values(policy.presets).map(preset => preset.roles?.[role]?.model));
    const currentTimeMilliseconds = Date.now();
    return options(policy.providers).flatMap(([provider, info]) =>
      options(info.models).filter(([id, model]) => {
        if (providerId && providerId !== provider) return false;
        const isModelSunset = Boolean(model.sunsetAt) && currentTimeMilliseconds >= Date.parse(model.sunsetAt);
        if (isModelSunset && id !== currentModel) return false;
        return Boolean(model.ownerLocked || model.roles?.includes(role) || presetModels.has(id) || id === currentModel);
      })
        .map(([id, model]) => ({ id, provider, ...model })));
  }


  /** Đổi tiêu đề tab để báo sự kiện mới, chỉ tính một lần cho mỗi cặp loại và mã.
   * @param {string} kind Loại sự kiện cần báo.
   * @param {string} id Mã sự kiện dùng để bỏ qua thông báo trùng.
   */
  function notifyTab(kind, id) {
    const key = kind + ':' + id;
    if (!id || notices.has(key)) return;
    notices.add(key);
    document.title = '(' + notices.size + ') ' + kind + ' · Agent Harness';
  }

  /** Nạp snapshot, giữ worker đã thấy hoặc còn chạy, dựng lại xung đột và báo hướng đã sẵn sàng.
   * @param {object} target Vùng làm việc nhận snapshot.
   * @param {object} network Luồng mạng cần xác nhận vẫn thuộc dự án hiện tại.
   * @returns {Promise<void>} Hoàn tất sau khi trạng thái và view được cập nhật.
   * @throws {Error} Khi yêu cầu tải trạng thái thất bại hoặc luồng bị hủy.
   */
  async function refreshStatus(target, network) {
    const data = await request(endpoint('/api/orchestration/status', { projectId: network.projectId }),
      undefined, network.signal);
    if (!isCurrentStream(target, network)) return;
    network.status = data;
    const previous = target.workers;
    target.workers = new Map(data.workers.filter(run => previous.has(run.runId) || LIVE_STATES.has(run.state))
      .map(run => [run.runId, run]));
    target.conflicts.clear();
    // Áp dụng các sự kiện hướng điều chỉnh trong snapshot để dựng lại SCOPE_CONFLICT đang chờ.
    data.steering.forEach(item => applySteering(target, item));
    // Với mỗi hướng đã sẵn sàng, chỉ ghi thông báo khi ticket còn phiên và mã steeringId chưa xuất hiện trước đó.
    for (const item of data.readySteering ?? []) {
      const session = target.sessions.get(item.taskId);
      if (!target.steeringResults.has(item.steeringId) && session) {
        target.steeringResults.add(item.steeringId);
        session.messages.push({ speaker: 'Orchestrator', text: 'Đã tiếp nhận hướng điều chỉnh.' });
        if (target.session === session) view.drawChat();
      }
    }
    view.drawRealtime();
  }

  /** Cập nhật vùng làm việc theo sự kiện SSE và nạp lại snapshot khi cần đồng bộ.
   * @param {object} target Vùng làm việc nhận sự kiện.
   * @param {object} network Luồng SSE đang phát sự kiện.
   * @param {string} type Tên sự kiện do máy chủ gửi.
   * @param {object} data Nội dung sự kiện.
   * @returns {Promise<void>} Hoàn tất sau khi xử lý sự kiện và các lần nạp trạng thái cần thiết.
   * @throws {Error} Khi yêu cầu đồng bộ trạng thái thất bại.
   */
  async function onStreamEvent(target, network, type, data) {
    if (!isCurrentStream(target, network)) return;
    if (type.startsWith('worker-')) {
      target.workers.set(data.runId, data);
      view.drawRealtime();
      if (DONE_STATES.has(data.state)) {
        notifyTab('Worker đã kết thúc', data.runId);
        await refreshStatus(target, network);
      }
    } else if (type === 'steering-routed' || type === 'steering-resolved') {
      applySteering(target, data);
      if (type === 'steering-routed' && target.conflicts.has(data.steeringId)) {
        notifyTab('SCOPE_CONFLICT', data.steeringId);
      }
      view.drawRealtime();
      // Khôi phục đúng ưu tiên ngoặc (RK-033): READY luôn làm mới ngay, PENDING chỉ chờ khi còn worker chạy.
      if (data.state === 'READY' || (data.state === 'PENDING' &&
        ![...target.workers.values()].some(run => run.taskId === data.taskId && LIVE_STATES.has(run.state)))) {
        await refreshStatus(target, network);
      }
    } else if (type === 'orchestrator-state') {
      network.status = data;
    } else if (type === 'profile-usage') {
      accountPool.usage.set(data.profileId, data);
      view.drawAccounts();
    } else if (type === 'profile-in-use') {
      // Trạng thái lấy từ tiến trình đã xuất phản hồi, nên tài khoản mới vào hàng chờ chưa có nhãn.
      const profile = accountPool.profiles.find((item) => item.profileId === data.profileId);
      if (profile && typeof data.inUse === 'boolean') {
        cacheProfile({ ...profile, inUse: data.inUse });
        view.drawAccounts();
      }
    } else if (type === 'profile-registered') {
      const { capabilities: updatedCapabilities, ...registeredProfile } = data ?? {};
      cacheProfile(registeredProfile);
      if (updatedCapabilities) accountPool.capabilities = updatedCapabilities;
      view.drawAccounts();
      view.drawComposer?.();
      void refreshProfiles().catch(reportRefreshError);
    } else if (type === 'resync-required') {
      await Promise.all([refreshProfiles().catch(reportRefreshError), refreshStatus(target, network)]);
    }
  }

  /** Xác nhận luồng chưa bị hủy và vẫn gắn với dự án đang mở.
   * @param {object} target Dự án của luồng.
   * @param {object} network Trạng thái kết nối cần kiểm tra.
   * @returns {boolean} Luồng còn thuộc dự án đang mở hay không.
   */
  function isCurrentStream(target, network) {
    return !network.signal.aborted && workspace === target && target.network === network;
  }

  // Trình duyệt có thể nhận nửa sự kiện trong một lượt đọc. Giữ phần còn thiếu tới khi đủ hai dấu xuống dòng.
  async function readStream(response, target, network, onChunk) {
    const reader = response.body.getReader();
    network.reader = reader;
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      if (!network.cursor) await refreshStatus(target, network);
      // Đọc các phần phản hồi khi stream còn thuộc workspace đang mở; dừng khi đổi dự án hoặc stream đóng.
      while (isCurrentStream(target, network)) {
        const chunk = await reader.read();
        if (chunk.done || !isCurrentStream(target, network)) break;
        onChunk();
        buffer += decoder.decode(chunk.value, { stream: true });
        // Xử lý từng khung SSE đủ dấu phân cách; dừng khi buffer chưa có khung hoàn chỉnh tiếp theo.
        while (isCurrentStream(target, network)) {
          const boundary = buffer.indexOf('\n\n');
          if (boundary < 0) break;
          const frame = buffer.slice(0, boundary).split('\n');
          buffer = buffer.slice(boundary + 2);
          const type = frame.find(line => line.startsWith('event: '))?.slice(7);
          const payload = frame.filter(line => line.startsWith('data: ')).map(line => line.slice(6)).join('\n');
          const cursor = frame.find(line => line.startsWith('id: '))?.slice(4);
          if (type && payload) await onStreamEvent(target, network, type, JSON.parse(payload));
          if (cursor) network.cursor = cursor;
        }
      }
    } finally {
      await reader.cancel().catch(() => {
        // Stream có thể đã đóng khi fetch bị hủy hoặc máy chủ ngắt kết nối.
      });
      reader.releaseLock();
      network.reader = null;
    }
  }

  /** Chờ hết thời gian lùi dần hoặc kết thúc sớm khi dự án bị đổi.
   * @param {AbortSignal} signal Tín hiệu hủy kết nối.
   * @param {number} backoff Thời gian chờ tính bằng mili giây.
   * @returns {Promise<void>} Hoàn tất khi hết giờ hoặc nhận tín hiệu hủy.
   */
  function waitToReconnect(signal, backoff) {
    return new Promise(resolve => {
      /** Dọn hẹn giờ và listener hủy trước khi giải phóng vòng chờ. */
      function finish() {
        clearTimeout(timer);
        signal.removeEventListener('abort', finish);
        resolve();
      }
      const timer = setTimeout(finish, backoff);
      signal.addEventListener('abort', finish, { once: true });
    });
  }

  /** Mở SSE cho dự án và thử lại khi gián đoạn, dừng khi dự án đổi hoặc máy chủ từ chối tiếp tục.
   * @param {object} target Dự án nhận sự kiện.
   * @returns {Promise<void>} Hoàn tất khi đổi dự án, khi máy chủ từ chối quyền truy cập (401/403) hoặc khi hệ thống chưa cấu hình luồng.
   */
  async function connectStream(target) {
    const signal = projectLifetime.signal;
    const network = { signal, projectId: target.projectId, cursor: '', status: null };
    target.network = network;
    const url = endpoint('/api/events/stream', { projectId: network.projectId });
    let backoff = SSE_RETRY_MIN_MS;
    // Nối lại sau gián đoạn; dừng khi đổi workspace, bị hủy, trả 401/403 hoặc báo chưa cấu hình.
    while (isCurrentStream(target, network)) {
      try {
        const headers = { Authorization: 'Bearer ' + token, Accept: 'text/event-stream' };
        if (network.cursor) headers['Last-Event-ID'] = network.cursor;
        const response = await fetch(url, { headers, signal });
        if (!isCurrentStream(target, network)) break;
        if (response.status === 401 || response.status === 403) {
          await response.body?.cancel();
          break;
        }
        if (response.status === 503) {
          const error = await response.json().catch(() => null);
          if (error?.error === 'ERR_M32_NOT_CONFIGURED') break;
        }
        if (!response.ok || !response.body || !response.headers.get('Content-Type')?.startsWith('text/event-stream')) {
          if (!response.bodyUsed) await response.body?.cancel();
          throw new Error('Luồng sự kiện tạm thời gián đoạn.');
        }
        view.setLive(true);
        await readStream(response, target, network, () => { backoff = SSE_RETRY_MIN_MS; });
      } catch (error) {
        if (signal.aborted) break;
        // Khi mất luồng, khoảng chờ tăng dần để trình duyệt không liên tục thử mở lại kết nối.
      }
      if (!isCurrentStream(target, network)) break;
      view.setLive(false);
      // Chỉ dùng Last-Event-ID khi nối lại stream của cùng dự án. Dự án mới bắt đầu với cursor rỗng.
      await waitToReconnect(signal, backoff);
      backoff = Math.min(backoff * 2, SSE_RETRY_MAX_MS);
    }
    if (isCurrentStream(target, network)) {
      target.network = null;
      view.setLive(false);
      view.drawAccounts();
    }
  }

  /** Hiện lỗi tải hồ sơ nhưng bỏ qua lỗi do yêu cầu đã bị hủy khi đổi dự án.
   * @param {Error} error Lỗi từ thao tác nạp lại.
   */
  function reportRefreshError(error) {
    if (error.name !== 'AbortError') view.showAccountError(error.message);
  }

  /** Thêm hồ sơ vào bộ nhớ đệm hoặc thay bản đã lưu cùng mã.
   * @param {object} profile Hồ sơ máy chủ vừa trả về.
   */
  function cacheProfile(profile) {
    accountPool.profiles = [...accountPool.profiles.filter(item => item.profileId !== profile.profileId), profile];
  }

  /** Đọc lại danh sách hồ sơ Global Account Pool (hoạt động cả khi Standby không mở dự án — ACC-01). */
  async function refreshProfiles() {
    const target = accountPool;
    const activeProjectIdentifier = workspace.projectId ?? null;
    const signal = projectLifetime.signal;
    const profilesEndpoint = activeProjectIdentifier
      ? endpoint('/api/account-profiles', { projectId: activeProjectIdentifier })
      : '/api/account-profiles';
    const data = await request(profilesEndpoint);
    if (signal.aborted || target !== accountPool) return;
    target.profiles = Array.isArray(data.profiles) ? data.profiles : [];
    target.capabilities = data.capabilities ?? null;
    target.antigravityBindings = data.antigravityBindings ?? [];
    for (const profileItem of target.profiles) {
      if (profileItem.usageSnapshot) {
        target.usage.set(profileItem.profileId, profileItem.usageSnapshot);
      }
    }
    view.drawAccounts();
    view.drawComposer?.();
  }

  /** Cập nhật mức dùng cho từng hồ sơ (hỗ trợ abort khi đổi dự án và Adaptive Watchdog ở Standby). */
  async function refreshUsage() {
    const target = accountPool;
    const { profiles } = target;
    const projectId = policy.projectId;
    const signal = projectLifetime.signal;
    if (profiles.length) {
      const updates = await Promise.allSettled(profiles.map(profile => (
        projectId
          ? request(endpoint('/api/account-profiles/usage', { projectId, profileId: profile.profileId }), undefined, signal)
          : request('/api/account-profiles/refresh', { profileId: profile.profileId, force: true }, signal)
      )));
      signal.throwIfAborted();
      updates.forEach((update, index) => target.usage.set(profiles[index].profileId,
        update.status === 'fulfilled' ? update.value : null));
      view.drawAccounts();
      return;
    }
    try {
      const usage = await request('/api/usage');
      signal.throwIfAborted();
      target.legacyUsage = usage;
    } catch (error) {
      if (!signal.aborted) target.legacyUsage = null;
      throw error;
    }
    view.drawAccounts();
  }

  /** Gửi yêu cầu tạo hồ sơ vào Global Account Pool (không gửi nhầm projectId của Project A khi đang Standby). */
  async function registerProfile(fields, signal) {
    const target = accountPool;
    const projectSignal = projectLifetime.signal;
    const directory = fields.authDir?.trim();
    const result = await request('/api/account-profiles', {
      profileId: fields.profileId.trim(),
      provider: fields.provider,
      ...(fields.bindingId ? { bindingId: fields.bindingId }
        : directory ? { authDir: directory } : { autoCreateAuthDir: true }),
      workspaceType: fields.workspaceType,
      fastMode: fields.provider === 'codex' ? fields.fastMode : 'off',
    }, signal);
    if (projectSignal.aborted || signal?.aborted || accountPool !== target) return;
    cacheProfile(result.profile);
    await refreshProfiles();
  }

  /** Cập nhật cấu hình hồ sơ (bật/tắt, fastMode, ưu tiên) bền vững vào SQLite (ACC-06). */
  async function updateProfile(profileId, patch, signal) {
    const result = await request('/api/account-profiles/update', { profileId, ...patch }, signal);
    if (result?.profile) cacheProfile(result.profile);
    await refreshProfiles();
    return result?.profile ?? null;
  }

  /** Xóa hồ sơ khỏi Global Account Pool (máy chủ tự chặn nếu đang có tác vụ chạy — ACC-06). */
  async function deleteProfile(profileId, signal) {
    const result = await request('/api/account-profiles/delete', { profileId }, signal);
    await refreshProfiles();
    return result;
  }

  /** Lưu thứ tự ưu tiên tài khoản do Owner sắp xếp (ACC-06). */
  async function reorderProfiles(orderedProfileIds, signal) {
    await request('/api/account-profiles/reorder', { orderedProfileIds }, signal);
    await refreshProfiles();
  }

  /** Làm mới mức dùng của một hồ sơ đơn lẻ qua Adaptive Watchdog (ACC-06 / ACC-08). */
  async function refreshSingleProfileUsage(profileId, signal) {
    const result = await request('/api/account-profiles/refresh', { profileId, force: true }, signal);
    accountPool.usage.set(profileId, result);
    await refreshProfiles();
    return result;
  }

  /** Lưu lựa chọn Fast bền vững vào SQLite cho hồ sơ (ACC-05 / ACC-06). */
  function setProfileFast(profileId, value, saved) {
    if (value === saved) accountPool.profileFast.delete(profileId);
    else accountPool.profileFast.set(profileId, value);
    void updateProfile(profileId, { fastMode: value }).catch(error => reportRefreshError(error));
  }

  const panelActions = {
    /** Mở hộp thoại chọn thư mục trên máy chủ theo tiêu đề do panel cung cấp. */
    pickFolder: (title, signal) => request('/api/system/pick-folder', { title }, signal),
    /** Liệt kê tài khoản CLI đã phát hiện, có thể yêu cầu máy chủ quét lại. */
    discoverAccounts: (refresh, signal) => request('/api/accounts/discovered' + (refresh ? '?refresh=1' : ''), undefined, signal),
    /** Đọc danh sách phê duyệt chuyển khác hãng đang chờ Owner xác nhận (POL-06). */
    loadCrossProviderApprovals: (signal) => request('/api/approvals/cross-provider?status=PENDING', undefined, signal),
    /** Gửi quyết định phê duyệt hoặc từ chối chuyển khác hãng (POL-06). */
    decideCrossProviderApproval: (approvalId, decision, signal) => request('/api/approvals/cross-provider/decide', {
      approvalId, decision, decisionChannel: 'desktop',
    }, signal),
    /** Khám phá đa workspace cho hồ sơ Codex (Phương án A có fallback Phương án B — ACC-02). */
    discoverCodexWorkspaces: (profileId, signal) => request('/api/account-profiles/discover-workspaces', { profileId }, signal),
    /** Tải Rules và Skills đã gộp cho đường dẫn dự án. */
    loadRules: (projectPath, signal) => request(endpoint('/api/project/rules-and-skills/merged', { projectPath }), undefined, signal),
    /** Lưu lựa chọn có kế thừa Rules và Skills lõi cho dự án hay không. */
    setInheritance: (projectPath, inheritGlobalCore, signal) =>
      request('/api/project/rules-and-skills/inheritance', { projectPath, inheritGlobalCore }, signal),
    /** Đọc trạng thái bật hoặc tắt Remote Access trên máy chủ. */
    loadRemoteAccess: signal => request('/api/remote/web-access', undefined, signal),
    /** Gửi lựa chọn bật hoặc tắt Remote Access. */
    setRemoteAccess: (enabled, signal) => request('/api/remote/web-access', { enabled }, signal),
    /** Chuyển thao tác điều khiển cầu nối Remote tới máy chủ. */
    controlRemoteBridge: (body, signal) => request('/api/remote/control', body, signal),
    /** Chuyển thao tác Keep Awake tới máy chủ. */
    controlKeepAwake: (body, signal) => request('/api/remote/keep-awake', body, signal),
    /** Tải trạng thái Remote Access và Keep Awake. */
    loadRemoteStatus: signal => request('/api/remote/status', undefined, signal),
    /** Tải kết quả Startup Doctor. */
    loadDoctor: signal => request('/api/startup/doctor', undefined, signal),
    /** Tải các bản ghi kiểm toán để panel hiển thị. */
    loadAudit: signal => request('/api/audit', undefined, signal),
  };

  return {
    panelActions,
    /** Trạng thái Harness được nạp từ máy chủ sau khi đăng nhập. */
    get state() { return state; },
    /** Dự án hiện đang mở trong trình duyệt. */
    get project() { return project; },
  /** Vùng làm việc gắn với dự án hiện tại. */
    get workspace() { return workspace; },
    /** Chính sách model đang áp dụng cho binding hiện tại. */
    get policy() { return policy; },
    /** Bộ nhớ đệm Global Account Pool và mức dùng hiện tại. */
    get accountPool() { return accountPool; },
    /** Tín hiệu hủy mọi yêu cầu và luồng khi chuyển khỏi dự án hiện tại. */
    get signal() { return projectLifetime.signal; },
    login, logout, request, requestEventStream, requestChatAttachment, openProject, cacheTask, modelsFor, applySteering, refreshUsage, refreshProfiles,
    registerProfile, updateProfile, deleteProfile, reorderProfiles, refreshSingleProfileUsage, setProfileFast,
  };
}

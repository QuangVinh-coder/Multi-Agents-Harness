/**
 * Controller phía trình duyệt xử lý khung chat, lịch sử phiên, gửi steering, voice draft và xử lý SCOPE_CONFLICT.
 * Khôi phục nội dung từ ticket và hộp thư, gửi thao tác qua controller của dự án đang mở.
 */
import { outgoingChatMessage } from '../../views/format_display.js';
import { button, confirmChatRewind, createHtmlElement, projectMatches, renderChat, renderComposer, renderHistory,
  row, taskId, taskTitle, testId } from '../../views/workspace_view.js';
import { DONE_STATES, LIVE_STATES } from './workspace_controller.js';

const MIN_COMPOSER_HEIGHT = 56;
const MAX_COMPOSER_VIEWPORT_RATIO = 0.55;
const COMPOSER_KEY_STEP = 16;
const ACTIVE_CHAT_RUN_STATES = new Set(['PENDING', 'WAITING_USAGE', 'RUNNING', 'STOPPING', 'STOP_UNVERIFIED']);
// Các lệnh của ô chat chỉ thao tác với phiên hoặc gọi chế độ chỉ đọc đã có.
const CHAT_SLASH_COMMANDS = new Map([
  ['/plan', 'Chỉ lập kế hoạch'], ['/review', 'Rà soát công việc'], ['/status', 'Xem trạng thái phiên'],
  ['/rewind', 'Quay lại mốc'], ['/compact', 'Gọn ngữ cảnh phiên'],
]);

/** Tạo khóa riêng theo dự án để khôi phục đúng phiên chat sau khi đóng tab hoặc F5.
 * @param {string} projectId Mã dự án đã được máy chủ xác nhận.
 * @returns {string} Khóa localStorage dùng cho dự án.
 */
function activeChatStorageKey(projectId) {
  return 'agent-harness-active-chat:' + projectId;
}

/** Chỉ nhớ lựa chọn hiển thị để sau F5, Sửa tin nhắn dùng lại model và chế độ của phiên. */
function chatSettingsStorageKey(projectId, currentTaskId) {
  return activeChatStorageKey(projectId) + ':settings:' + currentTaskId;
}

/** Lưu model, mode và tùy chọn của phiên. Hồ sơ xác thực và nội dung chat luôn ở máy chủ. */
function rememberChatSettings(target, currentTaskId) {
  try {
    globalThis.localStorage?.setItem(chatSettingsStorageKey(target.projectId, currentTaskId), JSON.stringify({
      mode: target.mode, model: target.model, effort: target.effort, fast: target.fast,
    }));
  } catch {
    // Trình duyệt có thể tắt lưu cục bộ. Người dùng vẫn có thể chat trong tab đang mở.
  }
}

/** Nạp lựa chọn đã lưu cho đúng dự án và phiên. Máy chủ vẫn kiểm quyền mỗi lần gửi. */
function restoreChatSettings(target, currentTaskId) {
  if (!target.projectId) return;
  try {
    const saved = JSON.parse(globalThis.localStorage?.getItem(chatSettingsStorageKey(target.projectId, currentTaskId)) ?? 'null');
    if (!saved || typeof saved.model !== 'string' || typeof saved.effort !== 'string' || typeof saved.fast !== 'boolean' ||
      !['plan_only', 'auto_orchestrate', 'workspace_write'].includes(saved.mode)) return;
    target.model = saved.model;
    target.mode = saved.mode;
    target.effort = saved.effort;
    target.fast = saved.fast;
  } catch {
    // Bỏ qua tùy chọn hỏng, không ảnh hưởng lịch sử đã lưu.
  }
}

/** Tạo mã ngẫu nhiên để máy chủ nhận diện riêng từng yêu cầu gửi từ trình duyệt. */
function clientRequestId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

const CHAT_TURN = 'UI_CHAT_TURN';
const CHAT_REPLY = 'UI_CHAT_REPLY';
const CHAT_SAVED = 'Đã lưu tin nhắn vào phiên.';

/** Gắn thao tác kéo và phím điều chỉnh chiều cao cho ô nhập, rồi trả về hàm tự co giãn theo nội dung.
 * @param {HTMLTextAreaElement} prompt Ô nhập tin nhắn.
 * @param {HTMLElement} handle Tay nắm đổi chiều cao.
 * @param {object} session Phiên chat cần nhớ chiều cao.
 * @param {AbortSignal} signal Tín hiệu kết thúc khi đổi dự án.
 * @returns {Function} Hàm cập nhật chiều cao theo nội dung ô nhập.
 */
function resizeComposer(prompt, handle, session, signal) {
  /** Lấy giới hạn chiều cao theo cửa sổ, tối thiểu 56 px. */
  const maxHeight = () => Math.max(MIN_COMPOSER_HEIGHT, Math.floor(window.innerHeight * MAX_COMPOSER_VIEWPORT_RATIO));
  /** Giới hạn chiều cao yêu cầu rồi cập nhật kích thước và thuộc tính trợ năng.
   * @param {number} height Chiều cao cần đặt, tính bằng pixel.
   * @returns {number} Chiều cao thực tế sau khi giới hạn.
   */
  function setHeight(height) {
    const px = Math.max(MIN_COMPOSER_HEIGHT, Math.min(height, maxHeight()));
    prompt.style.height = px + 'px';
    handle.setAttribute('aria-valuemax', String(maxHeight()));
    handle.setAttribute('aria-valuenow', String(px));
    return px;
  }
  /** Co giãn ô nhập theo nội dung, đồng thời giữ chiều cao đã chọn của phiên. */
  function grow() {
    prompt.style.height = MIN_COMPOSER_HEIGHT + 'px';
    const borders = prompt.offsetHeight - prompt.clientHeight;
    setHeight(Math.max(session.composerHeight ?? MIN_COMPOSER_HEIGHT, prompt.scrollHeight + borders));
  }
  prompt.addEventListener('input', grow);
  handle.addEventListener('keydown', event => {
    const delta = { ArrowUp: COMPOSER_KEY_STEP, ArrowDown: -COMPOSER_KEY_STEP }[event.key];
    if (typeof delta !== 'number') return;
    event.preventDefault();
    session.composerHeight = setHeight(prompt.offsetHeight + delta);
  });
  let activeDrag;
  /** Bắt đầu kéo nếu sự kiện hợp lệ và gắn thao tác với vòng đời dự án đang mở.
   * @param {MouseEvent|PointerEvent} event Sự kiện bắt đầu kéo.
   * @param {boolean} pointer Cho biết sự kiện dùng Pointer Events.
   */
  function beginDrag(event, pointer) {
    if (activeDrag || event.button !== 0 || pointer && !event.isPrimary) return;
    event.preventDefault();
    handle.focus();
    const { clientY, pointerId } = event;
    const start = prompt.offsetHeight;
    activeDrag = new AbortController();
    // Đổi dự án kết thúc thao tác kéo kể cả khi người dùng chưa nhả chuột.
    const options = { signal: AbortSignal.any([signal, activeDrag.signal]) };
    /** Kiểm tra sự kiện di chuyển hoặc kết thúc có thuộc đúng con trỏ đang kéo hay không.
     * @param {MouseEvent|PointerEvent} next Sự kiện cần đối chiếu.
     * @returns {boolean} Sự kiện có thuộc lượt kéo hiện tại hay không.
     */
    const matches = next => !pointer || next.pointerId === pointerId;
    /** Hủy các listener của lượt kéo và giải phóng trạng thái kéo. */
    function stop() {
      activeDrag.abort();
      activeDrag = null;
    }
    /** Kết thúc lượt kéo khi nhận đúng sự kiện của con trỏ đang dùng. */
    const finish = next => { if (matches(next)) stop(); };
    window.addEventListener(pointer ? 'pointermove' : 'mousemove', next => {
      if (matches(next) && prompt.isConnected) session.composerHeight = setHeight(start + clientY - next.clientY);
    }, options);
    window.addEventListener(pointer ? 'pointerup' : 'mouseup', finish, options);
    window.addEventListener('blur', stop, options);
    if (pointer) window.addEventListener('pointercancel', finish, options);
  }
  handle.addEventListener('pointerdown', event => beginDrag(event, true));
  handle.addEventListener('mousedown', event => beginDrag(event, false));
  return grow;
}

/** Dừng nhận giọng nói khi panel đóng để kết quả đến muộn không điền vào bản chép lời khác. */
export function createVoiceRecorder(signal, { onTranscript, onStatus, onListening }) {
  const unsupported = 'Trình duyệt chưa hỗ trợ nhận giọng nói. Bạn vẫn có thể nhập hoặc dán bản chép lời.';
  if (!(window.SpeechRecognition || window.webkitSpeechRecognition)) onStatus(unsupported);
  let recognition;
  let hasResult = false;
  /** Bắt đầu nhận giọng nói khi phiên còn mở và trình duyệt hỗ trợ API này. */
  function start() {
    if (signal.aborted || recognition) return;
    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Recognition) {
      onStatus(unsupported);
      return;
    }
    try {
      recognition = new Recognition();
      hasResult = false;
      recognition.lang = 'vi-VN';
      /** Chuyển kết quả nhận dạng thành bản chép lời và báo Owner kiểm tra trước khi tạo nháp.
       * @param {object} event Kết quả do API nhận dạng giọng nói gửi về.
       */
      recognition.onresult = event => {
        if (signal.aborted) return;
        hasResult = true;
        const text = [...event.results].map(result => result[0].transcript).join(' ').trim();
        onTranscript(text);
        onStatus('Kiểm tra bản chép lời trước khi tạo bản nháp.');
      };
      /** Báo lỗi nhận dạng để Owner có thể kiểm tra quyền mic hoặc nhập nội dung thủ công. */
      recognition.onerror = () => {
        if (signal.aborted) return;
        hasResult = true;
        onStatus('Không nhận được giọng nói. Kiểm tra quyền mic hoặc nhập bản chép lời.');
      };
      /** Xóa phiên nhận dạng đã kết thúc và báo trạng thái nghe nếu panel còn mở. */
      recognition.onend = () => {
        recognition = null;
        if (signal.aborted) return;
        onListening(false);
        if (!hasResult) onStatus('Đã dừng nghe. Bạn có thể thử lại.');
      };
      recognition.start();
      onListening(true);
      onStatus('Đang nghe tiếng Việt…');
    } catch {
      recognition = null;
      onStatus('Không mở được mic. Kiểm tra quyền mic hoặc nhập bản chép lời.');
    }
  }
  signal.addEventListener('abort', () => recognition?.abort(), { once: true });
  return { start };
}

/** Giữ bản nháp theo từng workspace và khôi phục hội thoại từ lịch sử lưu trên máy chủ. */
export function createChatController(controller, view) {
  const { request, requestEventStream, modelsFor, cacheTask, applySteering } = controller;

  /** Lưu hoặc xóa phiên chat đang mở riêng theo mã dự án.
   * @param {string|null} projectId Mã dự án đang xem.
   * @param {string|null} taskId Mã phiên cần khôi phục, hoặc null khi Owner mở phiên mới.
   */
  function rememberActiveSession(projectId, taskId) {
    if (!projectId || !globalThis.localStorage) return;
    const key = activeChatStorageKey(projectId);
    if (taskId) globalThis.localStorage.setItem(key, taskId);
    else globalThis.localStorage.removeItem(key);
  }

  /** Lọc lịch sử theo dự án đang mở.
   * @param {Array<object>} tasks Danh sách phiên cần lọc, mặc định lấy từ trạng thái hiện tại.
   * @returns {Array<object>} Các phiên thuộc dự án đang mở, hoặc danh sách rỗng nếu chưa chọn dự án.
   */
  function tasksForProject(tasks = controller.state.tasks ?? []) {
    const { project } = controller;
    if (!project) return [];
    return tasks.filter(task => projectMatches(project, task.projectPath ?? task.projectContext?.projectPath));
  }

  /** Lưu từ khóa lịch sử rồi vẽ lại danh sách phiên.
   * @param {string} query Từ khóa Owner nhập vào ô tìm kiếm.
   */
  function enterHistoryQuery(query) {
    controller.workspace.historyQuery = query;
    drawHistory();
  }

  /** Vẽ lịch sử của dự án và nối các nút mở hoặc xóa phiên với trạng thái hiện tại. */
  function drawHistory() {
    const { workspace: target, state, signal } = controller;
    const ui = view.getUi();
    const deletingTasks = target.deletingTasks ??= new Set();
    const query = target.historyQuery.trim().toLocaleLowerCase('vi');
    const rememberedTaskId = target.projectId && globalThis.localStorage
      ? globalThis.localStorage.getItem(activeChatStorageKey(target.projectId)) : null;
    if (!target.session.task && rememberedTaskId) {
      const rememberedTask = tasksForProject().find(task => taskId(task) === rememberedTaskId);
      if (rememberedTask) {
        startSession(rememberedTask);
        return;
      }
    }
    const tasks = tasksForProject().filter(task => taskId(task) && task.status !== 'DISCARDED' &&
      [taskTitle(task), task.status].some(value => String(value).toLocaleLowerCase('vi').includes(query))).toReversed();
    renderHistory(ui.historyList, {
      tasks, query, activeTaskId: taskId(target.session.task),
      /** Cho view biết phiên nào đang chờ máy chủ xác nhận xóa.
       * @param {string} id Mã phiên cần kiểm tra.
       * @returns {boolean} Có yêu cầu xóa đang chạy cho phiên này hay không.
       */
      isDeleting: id => deletingTasks.has(id),
      openTask: startSession,
      /** Xóa phiên trên máy chủ rồi cập nhật trạng thái giao diện sau khi được xác nhận.
       * @param {string} id Mã phiên cần xóa.
       * @param {object} controls Nút xác nhận, nút hủy và vùng hiển thị lỗi.
       * @returns {Promise<void>} Hoàn tất sau khi yêu cầu xóa được xử lý.
       */
      deleteTask: async (id, { approve, cancel, error }) => {
        if (deletingTasks.has(id)) return;
        if (target.sessions.get(id)?.sending) {
          error.textContent = 'Đợi yêu cầu gửi tin nhắn hoàn tất trước khi xóa phiên.';
          return;
        }
        deletingTasks.add(id);
        cancel.disabled = true;
        approve.disabled = true;
        error.textContent = '';
        try {
          const result = await request('/api/tasks/delete', { taskId: id });
          if (signal.aborted) return;
          if (!result.deleted) throw new Error('Máy chủ chưa xác nhận đã xóa phiên.');
          state.tasks = (state.tasks ?? []).filter(item => taskId(item) !== id);
          state.messages = (state.messages ?? []).filter(message => message.taskId !== id);
          target.sessions.delete(id);
          if (target.projectId && globalThis.localStorage?.getItem(activeChatStorageKey(target.projectId)) === id) {
            rememberActiveSession(target.projectId, null);
          }
          // Xóa worker thuộc phiên vừa xóa; worker của ticket khác vẫn được giữ lại.
          for (const [key, worker] of target.workers) {
            if (worker.taskId === id) target.workers.delete(key);
          }
          // Gỡ các xung đột gắn với ticket này khỏi workspace sau khi máy chủ xác nhận xóa.
          for (const [key, conflict] of target.conflicts) {
            if (conflict.taskId === id) target.conflicts.delete(key);
          }
          if (taskId(target.session.task) === id) {
            target.session = { task: null, messages: [], draft: '' };
            if (controller.workspace === target) { drawChat(); drawComposer(); }
          }
          if (controller.workspace === target) {
            drawHistory();
            drawRealtime();
            ui.historySearch.focus();
          }
          view.refreshVoiceQueue();
        } catch (failure) {
          if (signal.aborted) return;
          error.textContent = failure.status === 409
            ? 'Không thể xóa phiên đã tích hợp, đã lưu trữ hoặc còn worker đang chạy (409).' : failure.message;
        } finally {
          cancel.disabled = false;
          approve.disabled = false;
          deletingTasks.delete(id);
          if (!signal.aborted) {
            // Tìm thẻ lịch sử của phiên vừa xử lý để bật lại nút Xóa.
            for (const entry of ui.historyList.querySelectorAll('.thread-entry')) {
              if (entry.dataset.taskId === id) entry.querySelector('.thread-delete').disabled = false;
            }
          }
        }
      },
    });
  }

  /** Mở lại phiên đã có hoặc tạo phiên trống, rồi làm mới các phần chat liên quan.
   * @param {object|null} task Phiên cần mở, hoặc `null` để bắt đầu đoạn chat mới.
   */
  function startSession(task = null) {
    const { workspace, state } = controller;
    if (task) {
      const id = taskId(task);
      rememberActiveSession(workspace.projectId, id);
      if (!workspace.sessions.has(id)) {
        const original = outgoingChatMessage(task.prompt ?? taskTitle(task));
        const status = original.configuration ? 'Đã tạo công việc · ' : 'Trạng thái phiên · ';
        const messages = [original, { speaker: 'Orchestrator', text: status + task.status }];
        // API trạng thái trả tin hộp thư theo thứ tự ghi để khôi phục đúng trình tự hội thoại.
        for (const message of state.messages ?? []) {
          if (message.taskId !== id || message.laneId != null) continue;
          if (message.msgType === CHAT_TURN && message.fromActor === 'OWNER' && message.toActor === 'ORCHESTRATOR') {
            messages.push(outgoingChatMessage(message.body));
            if (message.dataPayload?.route === 'mailbox') messages.push({ speaker: 'Orchestrator', text: CHAT_SAVED });
          } else if (message.msgType === CHAT_REPLY && message.fromActor === 'ORCHESTRATOR' && message.toActor === 'OWNER') {
            messages.push({ speaker: 'Orchestrator', text: message.body });
          }
        }
        workspace.sessions.set(id, { task, messages, draft: '' });
      }
      workspace.session = workspace.sessions.get(id);
      restoreChatSettings(workspace, id);
      void loadSessionHistory(workspace, workspace.session);
    } else {
      rememberActiveSession(workspace.projectId, null);
      workspace.session.eventController?.abort();
      workspace.session = { task: null, messages: [], draft: '' };
      workspace.workers = new Map([...workspace.workers].filter(([, run]) => LIVE_STATES.has(run.state)));
    }
    drawHistory();
    drawChat();
    drawRealtime();
    drawComposer();
    view.closeMobile();
    view.getUi().composer.querySelector('textarea')?.focus();
  }

  /** Gợi ý đường dẫn từ máy chủ khi Owner gõ @ và chọn một tệp trong dự án đang mở. */
  async function suggestChatFiles(target, session, input, suggestions) {
    session.fileSuggestionController?.abort();
    session.fileSuggestionController = new AbortController();
    const signal = AbortSignal.any([controller.signal, session.fileSuggestionController.signal]);
    const caret = input.selectionStart;
    const valueAtRequest = input.value;
    const reference = /(?:^|\s)@([^@\s]{1,120})$/.exec(valueAtRequest.slice(0, caret));
    suggestions.replaceChildren();
    if (!reference || !target.projectId || target.mode === 'auto_orchestrate') return;
    try {
      const query = new URLSearchParams({ projectId: target.projectId, q: reference[1], limit: 8 });
      const result = await request('/api/project/files?' + query, undefined, signal);
      if (signal.aborted || target.session !== session || !input.isConnected ||
        input.value !== valueAtRequest || input.selectionStart !== caret) return;
      suggestions.replaceChildren(...result.suggestions.map((relativePath) => button(relativePath, () => {
        if (input.value !== valueAtRequest || target.session !== session) return;
        const referenceStart = caret - reference[1].length - 1;
        input.setRangeText('@' + relativePath + ' ', referenceStart, caret, 'end');
        session.draft = input.value;
        (session.selectedFileReferences ??= new Set()).add(relativePath);
        suggestions.replaceChildren();
        input.focus();
      }, { class: 'quiet', ...testId('chat-file-option') })));
    } catch {
      // Khi đổi dự án hoặc máy chủ chưa trả gợi ý, giữ nguyên nội dung đang nhập.
    }
  }

  /** Chọn model động từ Global Account Pool khả dụng (ACC-05 / N04), khóa gửi khi 0 tài khoản và nối thao tác gửi tin. */
  function drawComposer() {
    const { workspace: selected, policy, project, signal, accountPool } = controller;
    const ui = view.getUi();
    const session = selected.session;
    const discoveredModels = Array.isArray(accountPool?.capabilities?.models)
      ? accountPool.capabilities.models.filter((modelItem) =>
        modelItem.provider !== 'claude' && modelItem.provider !== 'custom_cli')
      : [];
    const available = discoveredModels.map((modelItem) => ({
      id: modelItem.id,
      provider: modelItem.provider,
      displayName: modelItem.displayName ?? modelItem.id,
      supportedEfforts: Array.isArray(modelItem.supportedEfforts) && modelItem.supportedEfforts.length > 0
        ? modelItem.supportedEfforts
        : ['low', 'medium', 'high'],
      defaultEffort: modelItem.defaultEffort ?? 'high',
      fastSupported: Boolean(modelItem.fastSupported),
      ownerLocked: false,
    }));
    const suggested = (selected.routing?.roles ?? policy.presets[policy.defaultPreset]?.roles)?.ORCHESTRATOR;
    if (available.length === 0) {
      selected.model = '';
    } else if (!available.some(model => model.id === selected.model)) {
      const suggestedInPool = suggested?.model && available.find((model) => model.id === suggested.model);
      selected.model = suggestedInPool?.id ?? available[0].id;
    }
    const activeModel = available.find((model) => model.id === selected.model) ?? null;
    if (activeModel && !activeModel.supportedEfforts.includes(selected.effort)) {
      selected.effort = activeModel.defaultEffort ?? activeModel.supportedEfforts[0] ?? 'high';
    }
    const currentTaskIdentifier = taskId(session.task);
    const availableLanes = (controller.state.lanes ?? []).filter((lane) => !currentTaskIdentifier || lane.taskId === currentTaskIdentifier);
    renderComposer(ui.composer, {
      selected, available, availableLanes,
      openAccountsPanel: () => view.openAccountsPanel?.(),
      onDraftInput: (input, suggestions) => {
        if (/^\/[a-z]*$/u.test(input.value)) {
          const matches = [...CHAT_SLASH_COMMANDS].filter(([command]) => command.startsWith(input.value));
          suggestions.replaceChildren(...matches.map(([command, label]) => button(command + ' · ' + label, () => {
            input.value = session.draft = command;
            suggestions.replaceChildren();
            input.focus();
          }, { class: 'quiet', ...testId('chat-slash-option') })));
        } else {
          void suggestChatFiles(selected, session, input, suggestions);
        }
      },
      /** Gắn bộ đổi kích thước với tín hiệu dự án để dừng thao tác khi chuyển dự án. */
      resize: (...args) => resizeComposer(...args, signal),
      /** Gửi nội dung chat và bật lại nút gửi khi yêu cầu kết thúc.
       * @param {string} text Nội dung Owner gửi.
       * @param {HTMLButtonElement} send Nút gửi cần khóa trong lúc yêu cầu chạy.
       */
      onSend: (text, send) => {
        void sendChat(selected, session, project, text).finally(() => {
          session.sending = Boolean(session.activeRunId);
          send.disabled = session.sending;
          if (!signal.aborted && selected.session === session) {
            const currentSend = ui.composer.querySelector('button[type=submit]');
            if (currentSend) currentSend.disabled = session.sending;
          }
        });
      },
    });
    const controls = ui.composer.querySelector('.composer-controls');
    controls?.append(button('Dừng', () => { void stopChatRun(selected, session); }, {
      class: 'quiet', disabled: !session.activeRunId, ...testId('btn-stop-chat'),
    }));
  }

  /** Vẽ tin nhắn của phiên hiện tại và tùy chọn cuộn tới tin mới nhất.
   * @param {boolean} scrollToBottom Có cuộn xuống cuối danh sách sau khi vẽ hay không.
   */
  function drawChat(scrollToBottom = true) {
    const { chat, composer } = view.getUi();
    const { workspace } = controller;
    const session = workspace.session;
    const canRewind = !session.activeRunId && !session.rewinding;
    renderChat(chat, composer, session, scrollToBottom, {
      readAttachment: (attachmentId) => readChatImage(workspace, session, attachmentId),
      onEdit: canRewind ? (message) => rewindChatToMessage(workspace, session, message, true) : undefined,
      onRewind: canRewind ? (message) => rewindChatToMessage(workspace, session, message) : undefined,
    });
    if (session.skippedRewindFiles?.length) {
      // Kết quả đến sau khi kiểm lại tệp. Nếu Owner vừa lưu trong lúc hộp thoại mở, vẫn hiện đúng tệp được giữ.
      chat.append(createHtmlElement('p', { role: 'status', class: 'muted', ...testId('chat-rewind-file-result') },
        'Giữ các tệp bạn đã sửa: ' + session.skippedRewindFiles.join(', ')));
      if (scrollToBottom) chat.scrollTop = chat.scrollHeight;
    }
  }

  /** Đọc ảnh đã lưu của phiên. Trong lúc stream, các lần vẽ lại dùng cùng bản ảnh đã tải. */
  function readChatImage(workspace, session, attachmentId) {
    const projectSignal = controller.signal;
    if (session.imageSource?.signal !== projectSignal) {
      session.imageSource = { signal: projectSignal, requests: new Map() };
    }
    const { requests } = session.imageSource;
    if (!requests.has(attachmentId)) {
      const pendingImage = controller.requestChatAttachment(workspace.projectId, taskId(session.task), attachmentId)
        .then((image) => {
          projectSignal.throwIfAborted();
          const imageUrl = URL.createObjectURL(image);
          projectSignal.addEventListener('abort', () => URL.revokeObjectURL(imageUrl), { once: true });
          return imageUrl;
        }).catch(error => { requests.delete(attachmentId); throw error; });
      requests.set(attachmentId, pendingImage);
    }
    return requests.get(attachmentId);
  }

  /** Lấy xác nhận trước khi gửi thay đổi lịch sử cùng tùy chọn hoàn tác tệp cho đúng dự án và phiên. */
  async function rewindChatToMessage(target, session, message, editing = false) {
    const projectId = target.projectId;
    const currentTaskId = taskId(session.task);
    if (!projectId || !currentTaskId || !message?.messageId || session.activeRunId || session.rewinding) return;
    const projectSignal = controller.signal;
    const sessionSignal = session.eventController?.signal;
    const signal = sessionSignal ? AbortSignal.any([projectSignal, sessionSignal]) : projectSignal;
    session.rewinding = true;
    try {
      const preview = await request('/api/chat/rewind/preview', {
        projectId, taskId: currentTaskId, targetMessageId: message.messageId,
      }, signal);
      if (signal.aborted || target.session !== session) return;
      const decision = await confirmChatRewind({ preview, signal, ...(editing ? { originalText: message.text } : {}) });
      if (!decision || signal.aborted || target.session !== session) return;
      let replacementOptions;
      if (editing) {
        const profiles = await chatProfilesForProject(target, signal);
        const { mode, model, effort, fast, profileId, laneId } = buildNativeChatOptions(target, profiles);
        replacementOptions = { mode, model, effort, fast, profileId, ...(laneId ? { laneId } : {}) };
      }
      const result = await request('/api/chat/rewind', { projectId, taskId: currentTaskId, previewId: preview.previewId,
        requestId: clientRequestId(), restoreFiles: decision.restoreFiles,
        ...(editing ? { replacementText: decision.replacementText, replacementOptions } : {}) }, signal);
      if (!signal.aborted && target.session === session) {
        session.skippedRewindFiles = (result.fileResults ?? []).filter((fileResult) =>
          fileResult.status === 'SKIPPED_OWNER_MODIFIED').map((fileResult) => fileResult.file ?? fileResult.relativePath);
        loadSessionHistory(target, session);
      }
    } catch (error) {
      if (!signal.aborted && target.session === session) {
        const errorText = String(error.message ?? '');
        const guidance = errorText.includes('ERR_CHAT_FILE_RESTORE_UNCERTAIN') || errorText.includes('ERR_CHAT_REWIND_INTENT_ACTIVE')
          ? 'Trạng thái khôi phục tệp đang cần đối soát an toàn (UNCERTAIN). Khởi động lại hoặc kiểm tra tệp trước khi thử lại.'
          : 'Không thể quay lại mốc chat: ' + errorText;
        session.messages.push({ speaker: 'Orchestrator', text: guidance });
      }
    } finally {
      session.rewinding = false;
      if (!projectSignal.aborted && target.session === session) drawChat(false);
    }
  }

  /** Chọn hồ sơ đang hoạt động cho nhà cung cấp của model, ưu tiên hồ sơ đang được dùng.
   * @param {object} target Workspace có lựa chọn model, mode, effort và Fast.
   * @param {object[]} profiles Danh sách hồ sơ đã lấy cho đúng workspace của lượt chat.
   * @returns {object} Các tùy chọn chat đã ràng buộc với dự án và tài khoản.
   * @throws {Error} Khi chưa mở dự án, model hoặc tài khoản phù hợp.
   */
  function buildNativeChatOptions(target, profiles = controller.accountPool.profiles) {
    const model = modelsFor('ORCHESTRATOR').find(item => item.id === target.model);
    if (!target.projectId || !model) throw new Error('Chọn một dự án và model trước khi gửi tin nhắn.');
    const matchingProfiles = profiles
      .filter(profile => profile.status === 'ACTIVE' && profile.provider === model.provider &&
        profile.capable !== false && (profile.policyStatus === 'ALLOWED' || profile.policyStatus === 'CONDITIONAL'))
      .toSorted((first, second) => Number(Boolean(second.inUse)) - Number(Boolean(first.inUse)) ||
        (Number(second.priority) || 0) - (Number(first.priority) || 0) ||
        String(first.profileId).localeCompare(String(second.profileId)));
    const profile = matchingProfiles[0];
    if (!profile) throw new Error('Thêm hoặc kích hoạt một tài khoản ' + model.provider + ' trước khi chat.');
    let laneId;
    if (target.mode === 'workspace_write') {
      const currentTaskId = taskId(target.session.task);
      const lanes = (controller.state.lanes ?? []).filter((lane) => lane.taskId === currentTaskId &&
        lane.role === 'EXECUTOR' && lane.model === target.model && lane.effort === target.effort && lane.status !== 'INTEGRATED');
      const chosenLaneId = target.selectedLaneId ?? target.laneId;
      laneId = (chosenLaneId ? lanes.find((lane) => lane.laneId === chosenLaneId)
        : lanes.length === 1 ? lanes[0] : null)?.laneId;
      if (!laneId) throw new Error('Cần chọn làn sửa tệp đã được cấp quyền trong phiên này.');
    }
    return {
      projectId: target.projectId,
      mode: target.mode || 'plan_only',
      model: target.model,
      effort: target.effort,
      fast: model.provider === 'codex' && target.fast === true,
      profileId: profile.profileId,
      ...(laneId ? { laneId } : {}),
    };
  }

  /** Lấy hồ sơ cho dự án gửi chat. Khi Company giữ A mà đang xem B, chỉ đọc danh sách B. */
  async function chatProfilesForProject(target, signal) {
    if (!target.projectId) return [];
    if (target.projectId === controller.policy.projectId) {
      if (!controller.accountPool.profiles.length) await controller.refreshProfiles();
      signal.throwIfAborted();
      return controller.accountPool.profiles;
    }
    const query = new URLSearchParams({ projectId: target.projectId });
    const result = await request('/api/account-profiles?' + query, undefined, signal);
    signal.throwIfAborted();
    return result.profiles;
  }

  /** Tiếp tục nghe sự kiện sau khi A hết hạn mức để nhận đúng lượt B trong cùng cuộc trò chuyện. */
  function hasChatEventsToFollow(session) {
    return Boolean(session.activeRunId) || session.runStatus === 'PAUSED_QUOTA';
  }
  /** Đưa snapshot bền vững của máy chủ vào phiên và bật hoặc tắt nút Dừng theo trạng thái run.
   * @param {object} target Workspace nhận dữ liệu.
   * @param {object} session Phiên chat đang được nạp.
   * @param {object} history Snapshot có messages, runs và snapshotWatermark.
   */
  function applyChatHistory(target, session, history) {
    const previousRunId = session.activeRunId;
    const activeRun = [...(history.runs ?? [])].reverse().find(run => ACTIVE_CHAT_RUN_STATES.has(run.status));
    session.messages = (history.messages ?? []).map((message) => {
      // Bỏ dòng cấu hình máy chủ từng ghi vào đầu tin cũ. Tin nhập mới giữ nguyên từng chữ.
      const content = message.role !== 'USER' ? { speaker: 'Orchestrator', text: message.text }
        : message.source === 'CHAT_V25' ? { speaker: 'Bạn', text: message.text } : outgoingChatMessage(message.text);
      return { ...content, messageId: message.messageId, attachments: message.attachments ?? [] };
    });
    session.activeRunId = activeRun?.runId ?? null;
    session.runStatus = activeRun?.status ?? history.runs?.at(-1)?.status ?? null;
    session.sending = Boolean(session.activeRunId);
    if (activeRun) {
      const statusText = activeRun.status === 'WAITING_USAGE' ? 'Đang chờ hạn mức của tài khoản.'
        : activeRun.status === 'STOPPING' ? 'Đang dừng lượt chat…' : 'Đang nhận phản hồi…';
      session.messages.push({ messageId: null, speaker: 'Orchestrator', text: statusText });
    }
    if (!activeRun && session.runStatus === 'PAUSED_QUOTA') {
      session.messages.push({ messageId: null, speaker: 'Hệ thống', text: 'Lượt này đã tạm dừng vì hết hạn mức.' });
    }
    session.snapshotWatermark = history.snapshotWatermark ?? session.snapshotWatermark ?? '';
    if (controller.workspace === target && target.session === session) {
      drawChat();
      if (previousRunId !== session.activeRunId || !session.activeRunId) drawComposer();
    }
  }

  /** Tải lịch sử đúng project/task để F5 và đổi phiên không trộn hội thoại.
   * @param {object} target Workspace có mã projectId.
   * @param {object} session Phiên có taskId cần nạp.
   * @param {AbortSignal|undefined} signal Tín hiệu hủy riêng của thao tác.
   * @returns {Promise<object|null>} Snapshot đã áp dụng, hoặc null nếu phiên không còn hiện hành.
   */
  async function loadChatHistory(target, session, signal) {
    const currentTaskId = taskId(session.task);
    if (!target.projectId || !currentTaskId) return null;
    const query = new URLSearchParams({ projectId: target.projectId, taskId: currentTaskId });
    const history = await request('/api/chat/history?' + query, undefined, signal);
    if (signal?.aborted || target.sessions.get(currentTaskId) !== session) return null;
    applyChatHistory(target, session, history);
    return history;
  }

  /** Nạp lịch sử khi Owner mở lại phiên rồi tiếp tục theo dõi lượt còn chạy.
   * @param {object} target Workspace đang hiển thị.
   * @param {object} session Phiên chat đã chọn.
   */
  function loadSessionHistory(target, session) {
    session.eventController?.abort();
    session.eventController = new AbortController();
    const signal = AbortSignal.any([controller.signal, session.eventController.signal]);
    void loadChatHistory(target, session, signal).then(history => {
      if (history && hasChatEventsToFollow(session)) return watchChatEvents(target, session, history, signal);
    }).catch(error => {
      if (signal.aborted) return;
      session.messages.push({ speaker: 'Orchestrator', text: 'Không tải được lịch sử chat: ' + error.message });
      if (controller.workspace === target && target.session === session) drawChat();
    });
  }

  /** Theo dõi sự kiện chat theo project/task và nạp snapshot mới khi có tin hoặc cần đồng bộ lại.
   * @param {object} target Workspace đang hiển thị.
   * @param {object} session Phiên có lượt đang chạy.
   * @param {object} history Snapshot xác định mã sự kiện bắt đầu.
   * @param {AbortSignal} signal Tín hiệu dừng khi đổi dự án hoặc phiên.
   * @returns {Promise<void>} Hoàn tất khi lượt chat dừng hoặc tín hiệu bị hủy.
   */
  async function watchChatEvents(target, session, history, signal) {
    if (typeof requestEventStream !== 'function') return;
    const currentTaskId = taskId(session.task);
    const query = new URLSearchParams({ projectId: target.projectId, taskId: currentTaskId });
    const path = '/api/chat/events?' + query;
    let cursor = history.snapshotWatermark ?? '';
    let retryDelayMilliseconds = 250;
    while (!signal.aborted && hasChatEventsToFollow(session)) {
      let reader;
      try {
        const response = await requestEventStream(path, cursor || undefined, signal);
        reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        while (!signal.aborted && hasChatEventsToFollow(session)) {
          const chunk = await reader.read();
          if (chunk.done || signal.aborted) break;
          buffer += decoder.decode(chunk.value, { stream: true });
          while (!signal.aborted) {
            const boundary = buffer.indexOf('\n\n');
            if (boundary < 0) break;
            const frame = buffer.slice(0, boundary).split(/\r?\n/);
            buffer = buffer.slice(boundary + 2);
            const eventType = frame.find(line => line.startsWith('event: '))?.slice(7);
            const payload = frame.filter(line => line.startsWith('data: ')).map(line => line.slice(6)).join('\n');
            const eventId = frame.find(line => line.startsWith('id: '))?.slice(4);
            if (eventId) cursor = eventId;
            if (!eventType || !payload) continue;
            const data = JSON.parse(payload);
            if (data.taskId && data.taskId !== currentTaskId) continue;
            if (['resync-required', 'chat-message', 'chat-run', 'chat-handoff', 'chat-rewind'].includes(eventType)) {
              const snapshot = await loadChatHistory(target, session, signal);
              if (snapshot?.snapshotWatermark) cursor = snapshot.snapshotWatermark;
            }
          }
          retryDelayMilliseconds = 250;
        }
      } catch (error) {
        if (signal.aborted) return;
        if (error.status === 401 || error.status === 403) {
          session.messages.push({ speaker: 'Orchestrator', text: 'Luồng chat mất quyền truy cập. Đăng nhập lại để tiếp tục.' });
          if (controller.workspace === target && target.session === session) drawChat();
          return;
        }
      } finally {
        if (reader) {
          try { await reader.cancel(); } catch { /* Luồng có thể đã đóng khi phiên kết thúc. */ }
          reader.releaseLock();
        }
      }
      if (!signal.aborted && hasChatEventsToFollow(session)) {
        await new Promise(resolve => setTimeout(resolve, retryDelayMilliseconds));
        retryDelayMilliseconds = Math.min(retryDelayMilliseconds * 2, 4000);
      }
    }
  }

  /** Gửi yêu cầu Dừng cho runId hiện tại và chờ sự kiện chat xác nhận trạng thái cuối.
   * @param {object} target Workspace chứa projectId.
   * @param {object} session Phiên chat đang chạy.
   * @returns {Promise<void>} Hoàn tất sau phản hồi Dừng hoặc khi không còn run để dừng.
   */
  async function stopChatRun(target, session) {
    const currentTaskId = taskId(session.task);
    if (!target.projectId || !currentTaskId || !session.activeRunId) return;
    try {
      const result = await request('/api/chat/stop', {
        projectId: target.projectId, taskId: currentTaskId, runId: session.activeRunId,
      });
      session.runStatus = result.state;
      if (controller.workspace === target && target.session === session) drawComposer();
    } catch (error) {
      if (controller.signal.aborted) return;
      session.messages.push({ speaker: 'Orchestrator', text: 'Không dừng được lượt chat: ' + error.message });
      if (controller.workspace === target && target.session === session) drawChat();
    }
  }

  /** Gửi lượt tới Chat API đã ràng buộc project/task, rồi đọc tới khi run kết thúc.
   * @param {object} target Workspace nhận lượt chat.
   * @param {object} session Phiên chat được cập nhật.
   * @param {object|null} selectedProject Dự án đang chọn.
   * @param {string} text Nội dung Owner gửi.
   * @returns {Promise<void>} Hoàn tất sau khi lượt chat kết thúc hoặc bị hủy.
   */
  async function sendChat(target, session, selectedProject, text) {
    const submittedText = text;
    const slash = /^(\/[a-z]+)(?:\s+([\s\S]*))?$/u.exec(text);
    const command = slash?.[1];
    const commandText = slash?.[2]?.trim();
    if (command === '/rewind' && !commandText) {
      session.draft = '';
      const latestUserMessage = session.messages.findLast((message) => message.speaker === 'Bạn' && message.messageId);
      if (latestUserMessage) await rewindChatToMessage(target, session, latestUserMessage);
      else {
        session.messages.push({ speaker: 'Orchestrator', text: 'Phiên này chưa có tin nhắn để quay lại.' });
        drawChat();
      }
      drawComposer();
      return;
    }
    if (command === '/status' && !commandText) {
      session.draft = '';
      const status = session.activeRunId ? 'Phiên có một lượt đang xử lý.' : 'Phiên không có lượt đang chạy.';
      session.messages.push({ speaker: 'Hệ thống', text: status });
      drawChat();
      drawComposer();
      return;
    }
    if (command === '/compact' && !commandText) {
      session.draft = '';
      const currentTaskIdentifier = taskId(session.task);
      if (!target.projectId || !currentTaskIdentifier) {
        session.messages.push({ speaker: 'Hệ thống', text: 'Chưa có phiên hội thoại đã lưu để nén ngữ cảnh.' });
        drawChat();
        drawComposer();
        return;
      }
      try {
        const compactResult = await request('/api/chat/compact', {
          projectId: target.projectId,
          taskId: currentTaskIdentifier,
        }, controller.signal);
        if (controller.signal.aborted || target.session !== session) return;
        if (compactResult.compacted === true) {
          await loadChatHistory(target, session, controller.signal);
          session.messages.push({
            speaker: 'Hệ thống',
            text: `Đã nén ${compactResult.retiredCount} tin nhắn cũ, giữ ${compactResult.remainingCount} tin gần nhất.`,
          });
        } else {
          session.messages.push({ speaker: 'Hệ thống', text: 'Hội thoại còn ngắn, chưa cần nén ngữ cảnh.' });
        }
      } catch (error) {
        if (!controller.signal.aborted && target.session === session) {
          session.messages.push({ speaker: 'Hệ thống', text: 'Không thể nén ngữ cảnh phiên: ' + error.message });
        }
      }
      if (!controller.signal.aborted && target.session === session) {
        drawChat();
        drawComposer();
      }
      return;
    }
    if (command === '/plan' || command === '/review') {
      target.mode = 'plan_only';
      if (command === '/plan' && !commandText) session.draft = '';
      drawComposer();
      if (command === '/plan' && !commandText) return;
      text = command === '/review' ? 'Rà soát công việc' + (commandText ? ': ' + commandText : ' trong phiên này.') : commandText;
    }
    const { signal } = controller;
    const images = [...(session.draftImages ?? [])];
    let acceptedResponse = null;
    let localMessage;
    try {
      const profiles = await chatProfilesForProject(target, signal);
      const chatOptions = buildNativeChatOptions(target, profiles);
      let currentTaskId = taskId(session.task);
      if (images.length && !currentTaskId) {
        // API ảnh chỉ nhận phiên đã lưu. Gửi lại cùng yêu cầu tạo phiên nếu lần trước mất phản hồi.
        if (session.pendingImageTask?.text !== text) session.pendingImageTask = { text, requestId: clientRequestId() };
        const created = await request('/api/tasks', { clientRequestId: session.pendingImageTask.requestId,
          title: text.slice(0, 90), prompt: text, taskType: 'UI_ONLY',
          projectPath: selectedProject?.projectPath, activateProject: false });
        signal.throwIfAborted();
        session.task = created.task;
        currentTaskId = taskId(created.task);
        target.sessions.set(currentTaskId, session);
        rememberActiveSession(target.projectId, currentTaskId);
        cacheTask(session.task);
        drawHistory();
      }
      // Chỉ gửi đường dẫn đã chọn và vẫn còn được nhắc trong nội dung tin, kể cả khi đường dẫn có dấu cách.
      const fileReferences = [...(session.selectedFileReferences ?? [])].filter((relativePath) =>
        text.includes('@' + relativePath + ' ') || text.endsWith('@' + relativePath));
      const requestFingerprint = JSON.stringify({ chatOptions, taskId: currentTaskId ?? null, text, fileReferences });
      const previous = session.pendingChatRequest;
      const sameImages = previous?.images?.length === images.length &&
        images.every((image, index) => previous.images[index] === image);
      const pendingRequest = previous?.fingerprint === requestFingerprint && sameImages
        ? previous : { fingerprint: requestFingerprint, requestId: clientRequestId(), images };
      session.pendingChatRequest = pendingRequest;
      if (images.length && !pendingRequest.attachmentIds) {
        const uploaded = await Promise.all(images.map((image) =>
          controller.requestChatAttachment(target.projectId, currentTaskId, null, image)));
        pendingRequest.attachmentIds = uploaded.map((image) => image.attachmentId);
      }
      localMessage = { messageId: null, speaker: 'Bạn', text };
      session.messages.push(localMessage);
      if (target.session === session) drawChat();
      const run = await request('/api/chat/stream', {
        ...chatOptions,
        ...(currentTaskId ? { taskId: currentTaskId } : {}),
        requestId: pendingRequest.requestId, text, title: text.slice(0, 90),
        ...(pendingRequest.attachmentIds?.length ? { attachmentIds: pendingRequest.attachmentIds } : {}),
        ...(fileReferences.length ? { fileRefs: fileReferences } : {}),
      });
      if (signal.aborted) return;
      const currentResponseTaskId = taskId(run);
      const routedMessage = ['mailbox', 'steering'].includes(run.route) && run.message?.taskId === currentResponseTaskId;
      if (!currentResponseTaskId || (currentTaskId && currentResponseTaskId !== currentTaskId) ||
        (!run.runId && !routedMessage)) throw new Error('Máy chủ trả lời cho phiên chat khác. Bản nháp vẫn còn.');
      acceptedResponse = run;
      rememberChatSettings(target, currentResponseTaskId);
      session.pendingChatRequest = null;
      session.pendingImageTask = null;
      session.draftImages = [];
      if (session.draft.trim() === submittedText) session.draft = '';
      session.selectedFileReferences?.clear();
      if (!session.task) {
        session.task = { taskId: run.taskId, title: text.slice(0, 90), prompt: text,
          status: 'IN_PROGRESS', projectPath: selectedProject?.projectPath ?? null };
        target.sessions.set(run.taskId, session);
        rememberActiveSession(target.projectId, run.taskId);
        try {
          const refreshedState = await request('/api/state');
          controller.state.tasks = refreshedState.tasks ?? controller.state.tasks ?? [];
          session.task = controller.state.tasks.find(task => taskId(task) === run.taskId) ?? session.task;
          cacheTask(session.task);
        } catch (error) {
          if (signal.aborted) return;
          // POST đã tạo run; giữ taskId trả về để lịch sử vẫn mở được nếu snapshot tổng tạm lỗi.
          cacheTask(session.task);
        }
        drawHistory();
      }
      if (routedMessage) {
        // Tin đã được lưu cho Điều phối viên. Lượt CLI hiện có, nếu có, vẫn thuộc chính phiên này.
        session.sending = Boolean(session.activeRunId);
        await loadChatHistory(target, session, signal);
        if (signal.aborted) return;
        session.messages.push({ speaker: 'Hệ thống', text: run.notice ?? 'Đã lưu tin nhắn vào phiên.' });
        if (target.session === session) drawChat();
        if (target.session === session) drawComposer();
        return;
      }
      session.activeRunId = run.runId;
      session.runStatus = run.state ?? 'PENDING';
      session.sending = Boolean(session.activeRunId);
      if (target.session === session) drawComposer();
      const history = await loadChatHistory(target, session, signal);
      if (history && hasChatEventsToFollow(session)) {
        session.eventController?.abort();
        session.eventController = new AbortController();
        await watchChatEvents(target, session, history,
          AbortSignal.any([signal, session.eventController.signal]));
      }
    } catch (error) {
      if (signal.aborted) return;
      if (acceptedResponse?.runId) {
        session.activeRunId = acceptedResponse.runId;
        session.runStatus = acceptedResponse.state ?? 'PENDING';
        session.sending = Boolean(session.activeRunId);
        session.messages.push({ speaker: 'Orchestrator',
          text: 'Yêu cầu đã được gửi, nhưng chưa tải được lịch sử chat: ' + error.message + '. Nút Dừng vẫn có thể dùng.' });
      } else if (acceptedResponse) {
        session.messages.push({ speaker: 'Hệ thống', text: 'Tin đã lưu. Tải lại lịch sử để xem phản hồi của Điều phối viên.' });
      } else {
        session.messages = session.messages.filter((message) => message !== localMessage);
        if (!session.draft) session.draft = text;
        session.messages.push({ speaker: 'Orchestrator', text: error.message + ' Bạn có thể gửi lại.' });
        session.activeRunId = null;
        session.sending = false;
      }
    }
    if (!signal.aborted) {
      if (target.session === session) drawChat();
      if (target.session === session) drawComposer();
      drawRealtime();
    }
  }

  /** Xem diff đã kiểm theo làn và gửi Hoàn tác khi Owner xác nhận đúng lượt tích hợp. */
  function openLaneChangeViewer(target, laneId) {
    const projectId = target.projectId;
    if (!projectId) return;
    const projectSignal = controller.signal;
    const lifetime = new AbortController();
    const signal = AbortSignal.any([projectSignal, lifetime.signal]);
    let pageLifetime;
    const body = createHtmlElement('div', { class: 'stack' });
    const feedback = createHtmlElement('p', { role: 'status' });
    const dialog = createHtmlElement('dialog', { 'aria-label': 'Thay đổi của làn', ...testId('lane-diff-dialog') });

    /** Đóng yêu cầu tải và hộp thoại khi chọn dự án khác hoặc bấm Đóng. */
    function closeDiffViewer() {
      projectSignal.removeEventListener('abort', closeDiffViewer);
      lifetime.abort();
      if (dialog.open) dialog.close();
      dialog.remove();
    }

    /** Gửi đúng revision và mã lượt mà máy chủ mới xác nhận để hoàn tác. */
    async function rollBackDiff(diff) {
      const confirmButton = button('Xác nhận hoàn tác', async () => {
        confirmButton.disabled = true;
        try {
          const result = await request('/api/lanes/' + encodeURIComponent(laneId) + '/rollback', {
            projectId, candidateRevision: diff.appliedRevision, runId: diff.integrationRunId,
          }, signal);
          if (signal.aborted) return;
          const skipped = result.rollback.files.filter((file) => file.status === 'SKIPPED_OWNER_MODIFIED');
          feedback.textContent = skipped.length
            ? 'Đã hoàn tác. Giữ các tệp bạn đã sửa: ' + skipped.map((file) => file.path).join(', ')
            : 'Đã hoàn tác các tệp trong lượt tích hợp.';
          confirmButton.remove();
        } catch (error) {
          if (!signal.aborted) feedback.textContent = error.message;
          confirmButton.disabled = false;
        }
      }, { class: 'primary', ...testId('confirm-lane-rollback') });
      feedback.replaceChildren('Khôi phục các tệp thuộc lượt tích hợp này?', confirmButton);
    }

    /** Nạp từng trang để diff dài vẫn đọc được. Tất cả dòng là chữ do DOM hiển thị. */
    async function loadDiff(view, cursor, append = false) {
      pageLifetime?.abort();
      pageLifetime = new AbortController();
      const pageSignal = AbortSignal.any([signal, pageLifetime.signal]);
      feedback.textContent = 'Đang đọc thay đổi…';
      try {
        const query = new URLSearchParams({ projectId, view, ...(cursor ? { cursor } : {}) });
        const diff = await request('/api/lanes/' + encodeURIComponent(laneId) + '/diff?' + query,
          undefined, pageSignal);
        if (pageSignal.aborted) return;
        if (!append) body.replaceChildren();
        body.querySelector('[data-testid=next-diff-page]')?.remove();
        if (diff.availability !== 'AVAILABLE') {
          feedback.textContent = 'Chưa có thay đổi đã được xác minh cho làn này.';
          return;
        }
        // Duyệt các tệp trên trang hiện tại, giữ tên tệp và từng dòng thay đổi theo đúng thứ tự.
        for (const file of diff.files) {
          const lines = file.hunks.flatMap((hunk) => String(hunk).split('\n').map((line) =>
            createHtmlElement('div', { class: line.startsWith('+') ? 'diff-addition' :
              line.startsWith('-') ? 'diff-deletion' : 'diff-context' }, line)));
          body.append(createHtmlElement('section', { class: 'stack' },
            createHtmlElement('strong', {}, file.path + ' · ' + file.status),
            createHtmlElement('pre', { class: 'workspace-diff-lines' }, lines)));
        }
        if (diff.nextCursor) body.append(button('Xem tiếp', () => loadDiff(view, diff.nextCursor, true),
          testId('next-diff-page')));
        feedback.replaceChildren(...(diff.rollbackEnabled && diff.integrationRunId
          ? [button('Hoàn tác', () => rollBackDiff(diff), testId('lane-rollback'))] : []));
      } catch (error) {
        if (!pageSignal.aborted) feedback.textContent = error.message;
      }
    }

    dialog.append(createHtmlElement('div', { class: 'stack' },
      createHtmlElement('h2', {}, 'Thay đổi của làn ' + laneId),
      row(button('Ứng viên', () => loadDiff('candidate')), button('Đã áp dụng', () => loadDiff('applied')),
        button('Đóng', closeDiffViewer)), body, feedback));
    dialog.addEventListener('close', closeDiffViewer, { once: true });
    projectSignal.addEventListener('abort', closeDiffViewer, { once: true });
    document.body.append(dialog);
    dialog.showModal();
    void loadDiff('candidate');
  }

  /** Vẽ trạng thái worker và banner để Owner xử lý xung đột hướng điều phối. */
  function drawRealtime() {
    const { workspace: target } = controller;
    const network = target.network;
    const workers = [...target.workers.values()];
    const runningWorkers = workers.filter(run => LIVE_STATES.has(run.state));
    const completedWorkers = workers.filter(run => DONE_STATES.has(run.state));
    const projectTaskIdentifiers = new Set(tasksForProject(controller.state.tasks).map((task) => taskId(task)).filter(Boolean));
    const persistedLaneIdentifiers = (controller.state.lanes ?? [])
      .filter((lane) => lane?.laneId && lane.status !== 'DISCARDED' &&
        (projectTaskIdentifiers.size === 0 || projectTaskIdentifiers.has(lane.taskId)))
      .map((lane) => lane.laneId);
    const diffLaneIdentifiers = [...new Set([
      ...workers.map((worker) => worker.laneId).filter(Boolean),
      ...persistedLaneIdentifiers,
    ])];
    let strip = null;
    if (runningWorkers.length || completedWorkers.length || diffLaneIdentifiers.length) {
      let summary;
      if (runningWorkers.length) {
        const badges = runningWorkers.map(run => createHtmlElement('span', { class: 'worker' }, run.laneId + ' · ' + run.state));
        summary = row(createHtmlElement('strong', {}, 'Lanes Realtime'), badges);
      } else if (completedWorkers.length) {
        const status = completedWorkers.at(-1).state;
        summary = createHtmlElement('p', { class: 'lanes-summary', ...testId('lanes-realtime-summary') },
          'Lanes Realtime · ' + completedWorkers.length + ' worker đã kết thúc · ' + status);
      } else {
        summary = createHtmlElement('p', { class: 'lanes-summary', ...testId('lanes-realtime-summary') },
          'Lanes · ' + diffLaneIdentifiers.length + ' làn có thể xem thay đổi');
      }
      strip = createHtmlElement('section', {
        class: 'lanes-strip', 'aria-label': 'Lanes Realtime', ...testId('lanes-realtime-strip'),
      }, summary, row(diffLaneIdentifiers.map((laneId) =>
        button('Xem thay đổi · ' + laneId, () => openLaneChangeViewer(target, laneId),
          { 'data-lane-id': laneId, ...testId('open-lane-diff') }))));
    }
    const conflict = target.conflicts.values().next().value;
    /** Tạo nút gửi quyết định xử lý xung đột và cập nhật phiên sau phản hồi máy chủ.
     * @param {string} label Nhãn nút hiển thị.
     * @param {string} decision Mã quyết định gửi lên API.
     * @param {string} id Mã dùng để tìm nút trong kiểm tra giao diện.
     * @returns {HTMLElement} Nút quyết định được view hiển thị.
     */
    function resolve(label, decision, id) {
      return button(label, async () => {
        network.resolving = conflict.steeringId;
        network.decisionError = '';
        drawRealtime();
        try {
          const result = await request('/api/steering/resolve', {
            orchestratorGeneration: network.status?.orchestratorGeneration ?? conflict.generation,
            steeringId: conflict.steeringId, decision,
          }, network.signal);
          network.signal.throwIfAborted();
          applySteering(target, result);
          const session = target.sessions.get(conflict.taskId);
          session?.messages.push({ speaker: 'Orchestrator', text: 'Đã ghi nhận quyết định · ' + label });
          if (controller.workspace === target && target.session === session) drawChat();
        } catch (error) {
          network.decisionError = error.message;
        } finally {
          network.resolving = null;
          if (controller.workspace === target && target.network === network) drawRealtime();
        }
      }, { disabled: !network || network.resolving === conflict.steeringId, ...testId(id) });
    }
    const banner = conflict ? createHtmlElement('section', { class: 'conflict-banner', ...testId('scope-conflict-banner') },
      createHtmlElement('p', { role: 'status' }, 'SCOPE_CONFLICT · ',
        network?.decisionError || conflict.warning || 'Hướng mới xung đột với worker đang chạy.'),
      row(resolve('Dừng worker & áp hướng mới', 'STOP_AND_APPLY', 'btn-conflict-stop'),
        resolve('Để chạy xong rồi vá', 'FINISH_THEN_PATCH', 'btn-conflict-finish'))) : null;
    view.getUi().layers.replaceChildren(...[strip, banner].filter(Boolean));
  }

  /** Lưu cấu hình vai trò và cập nhật model, effort của Orchestrator đang chọn.
   * @param {object} routing Cấu hình vai trò nhận từ máy chủ.
   */
  function applyRouting(routing) {
    const { workspace } = controller;
    workspace.routing = routing;
    const orchestrator = routing.roles.ORCHESTRATOR;
    if (orchestrator?.model) {
      workspace.model = orchestrator.model;
      workspace.effort = orchestrator.effort;
    }
    drawComposer();
  }

  /** Gửi bản chép lời để tạo ticket nháp cho dự án hiện tại.
   * @param {string} transcriptText Nội dung nhận dạng giọng nói cần chuyển thành nháp.
   * @param {AbortSignal} signal Tín hiệu hủy theo vòng đời dự án.
   * @returns {Promise<void>} Hoàn tất sau khi lưu ticket vào lịch sử.
   * @throws {Error} Khi máy chủ không tạo được ticket nháp.
   */
  async function createVoiceDraft(transcriptText, signal) {
    const result = await request('/api/tickets/voice-draft', {
      clientRequestId: clientRequestId(), transcriptText, locale: 'vi-VN',
      projectPath: controller.project?.projectPath ?? null,
    }, signal);
    cacheTask(result.task);
    drawHistory();
  }

  /** Tải các yêu cầu duyệt giọng nói và chỉ giữ nháp thuộc dự án đang mở.
   * @param {AbortSignal} signal Tín hiệu hủy theo vòng đời dự án.
   * @returns {Promise<object>} Danh sách yêu cầu duyệt và các nháp đã lọc theo dự án.
   * @throws {Error} Khi máy chủ không trả được hàng đợi.
   */
  async function loadVoiceQueue(signal) {
    const data = await request('/api/remote/pending-approvals', undefined, signal);
    return { ...data, draftVoiceTickets: tasksForProject(data.draftVoiceTickets) };
  }

  // Bản nháp chỉ thành công việc sau khi Owner xác nhận; cả hai thao tác cập nhật lịch sử phiên.
  async function resolveVoiceDraft(taskId, confirm, signal) {
    const route = confirm ? '/api/tickets/confirm-draft' : '/api/tickets/discard-draft';
    const result = await request(route, { taskId }, signal);
    cacheTask(result.task);
    drawHistory();
  }

  return {
    enterHistoryQuery, drawHistory, startSession, drawComposer, drawChat, drawRealtime,
    applyRouting, createVoiceDraft, loadVoiceQueue, resolveVoiceDraft, buildNativeChatOptions,
  };
}

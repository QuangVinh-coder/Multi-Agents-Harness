/** Chuyển đầu ra có cấu trúc của CLI thành văn bản, tiến độ và checkpoint riêng biệt. */
import { StringDecoder } from 'node:string_decoder';

const maximumEventBytes = 1024 * 1024;
const maximumDetailCharacters = 160;
const activityLabels = Object.freeze({
  PREPARING: 'Đang chuẩn bị',
  THINKING: 'Đang suy luận',
  READING_FILE: 'Đang đọc tệp',
  RUNNING_COMMAND: 'Đang chạy lệnh',
  WRITING_FILE: 'Đang ghi tệp',
  COMPOSING: 'Đang soạn phản hồi',
  ROTATING: 'Đang chuyển hồ sơ',
});
const sensitiveDetail = /\b(?:bearer|authorization|api[\s_.-]*key|[\w.-]*token|password|passwd|secret[\w.-]*|credentials?[\w.-]*)\b|\.env\S*|(?:^|[\\/])(?:\.codex\b|\.gemini\b|auth\.json\b)|\b(?:sk-|gh[pousr]_|github_pat_|eyJ|AKIA|AIza)|\bkey\s*[:=]|\.(?:key|pem|pfx|p12)\b|\x1b/iu;

/** Giữ chi tiết ngắn cho giao diện và bỏ trọn trường khi có dấu hiệu chứa thông tin đăng nhập. */
export function sanitizeCliActivityDetail(detail) {
  if (typeof detail !== 'string') return undefined;
  if (sensitiveDetail.test(detail)) return '[Đã ẩn thông tin nhạy cảm]';
  const cleaned = detail.replace(/[\u0000-\u001f\u007f-\u009f]+/gu, ' ').trim();
  return cleaned.slice(0, maximumDetailCharacters).replace(/[\uD800-\uDBFF]$/u, '') || undefined;
}

/** Tạo nhãn từ pha đã biết, không đưa văn bản suy luận hoặc toàn bộ payload công cụ lên giao diện. */
function addActivity(output, phase, detail) {
  const safeDetail = sanitizeCliActivityDetail(detail);
  output.activities.push({ phase, label: activityLabels[phase], ...(safeDetail ? { detail: safeDetail } : {}) });
}

/** Ghi văn bản và đếm ký tự khác khoảng trắng để phân biệt phản hồi thật với lượt chỉ có hoạt động. */
function addAssistantText(output, state, text) {
  if (typeof text !== 'string' || !text.length) return;
  output.textDeltas.push(text);
  state.emittedAssistantChars += text.replace(/\s/gu, '').length;
}

/** Với kết quả toàn văn, chỉ nhận hậu tố của phần đã phát từ đúng tin hoặc đúng lượt. */
function addAssistantSnapshot(output, state, previousText, fullText) {
  if (typeof fullText !== 'string' || !fullText.startsWith(previousText)) return previousText;
  addAssistantText(output, state, fullText.slice(previousText.length));
  return fullText;
}

/** Ghi số token khi CLI cung cấp số nguyên không âm. */
function readUsage(usage) {
  const inputTokens = usage?.input_tokens;
  const outputTokens = usage?.output_tokens;
  if (!Number.isSafeInteger(inputTokens) && !Number.isSafeInteger(outputTokens)) return undefined;
  return {
    ...(Number.isSafeInteger(inputTokens) && inputTokens >= 0 ? { inputTokens } : {}),
    ...(Number.isSafeInteger(outputTokens) && outputTokens >= 0 ? { outputTokens } : {}),
  };
}

/** Ánh xạ tên công cụ của hai CLI sang pha, ưu tiên loại thao tác quan sát được từ tên công cụ. */
function toolActivityPhase(toolName = '') {
  if (/write|edit|patch|replace|create_file|delete_file/iu.test(toolName)) return 'WRITING_FILE';
  if (/read|view|list|grep|search|find|glob/iu.test(toolName)) return 'READING_FILE';
  return 'RUNNING_COMMAND';
}

/** Chỉ tên chương trình được dùng làm chi tiết. Đối số lệnh có thể chứa dữ liệu của Owner. */
function describeCommand(command) {
  if (typeof command !== 'string') return undefined;
  if (sensitiveDetail.test(command)) return '[Đã ẩn thông tin nhạy cảm]';
  return /^\s*([a-z][a-z0-9_.-]{0,63})(?:\s|$)/iu.exec(command)?.[1];
}

/** Đọc một sự kiện AGY, trong đó result.response có thể lặp toàn văn các step_update. */
function parseAntigravityEvent(event, output, state) {
  const update = event.step_update;
  const result = event.result;
  const conversationId = event.conversation_id ?? event.init?.conversation_id ??
    update?.conversation_id ?? result?.conversation_id;
  if (typeof conversationId === 'string') output.checkpoints.conversationId = conversationId;
  if (event.event === 'init') addActivity(output, 'PREPARING');
  if (event.event === 'step_update' && update && typeof update === 'object') {
    if (update.state === 'FAILED' && update.error) output.providerErrors.push(update.error);
    const stepType = typeof update.step_type === 'string' ? update.step_type.toLowerCase() : '';
    if (stepType === 'agent_response') {
      if (state.activityStep !== update.step_index || !state.hasComposingActivity) {
        addActivity(output, 'COMPOSING');
        state.activityStep = update.step_index;
        state.hasComposingActivity = true;
      }
      if (typeof update.text_delta === 'string') {
        addAssistantText(output, state, update.text_delta);
        state.assistantText += update.text_delta;
      }
    } else if (/think|reason/iu.test(stepType)) {
      addActivity(output, 'THINKING');
    } else if (/tool|command|file|search|grep/iu.test(stepType)) {
      const toolName = update.tool_name ?? update.tool_call?.name ?? update.tool?.name ?? stepType;
      const phase = toolActivityPhase(toolName);
      const changedPath = update.file_path ?? update.path ?? update.tool_call?.arguments?.path;
      const detail = phase === 'RUNNING_COMMAND' ? describeCommand(update.command) ?? toolName : changedPath ?? toolName;
      addActivity(output, phase, detail);
      if (update.state === 'DONE' && phase === 'WRITING_FILE' && typeof changedPath === 'string') {
        output.checkpoints.fileChanges.push({ path: changedPath });
      }
    }
  }
  if (event.event === 'result' && result) {
    if (result.status === 'SUCCESS' || result.status === undefined) {
      const previousText = state.emittedAssistantChars || result.response?.startsWith?.(state.assistantText)
        ? state.assistantText : '';
      state.assistantText = addAssistantSnapshot(output, state, previousText, result.response);
    } else {
      output.providerErrors.push(result);
    }
  }
  if (event.event === 'error') output.providerErrors.push(event.error ?? event);
  const usage = readUsage(result?.usage ?? update?.usage ?? event.usage);
  if (usage) output.checkpoints.usage = usage;
}

/** Đọc nội dung của một tin Codex theo danh tính item, nối delta hoặc phần mới của snapshot. */
function readCodexAssistantMessage(event, item, output, state) {
  const itemIdentifier = item?.id ?? event.item_id ?? 'agent-message';
  const previousText = state.itemMessages.get(itemIdentifier) ?? '';
  const delta = item?.text_delta ?? item?.delta ?? event.text_delta ?? event.delta;
  if (!state.itemMessages.has(itemIdentifier)) addActivity(output, 'COMPOSING');
  if (typeof item?.text === 'string' && item.text.startsWith(previousText) &&
    (event.type === 'item.completed' || typeof delta !== 'string')) {
    state.itemMessages.set(itemIdentifier, addAssistantSnapshot(output, state, previousText, item.text));
  } else if (typeof delta === 'string') {
    addAssistantText(output, state, delta);
    state.itemMessages.set(itemIdentifier, previousText + delta);
  } else {
    state.itemMessages.set(itemIdentifier, addAssistantSnapshot(output, state, previousText, item?.text));
  }
  if (event.type === 'item.completed') state.completedMessages.add(itemIdentifier);
}

/** Đọc một sự kiện Codex và giữ cả envelope thật cho những nơi đang lưu checkpoint. */
function parseCodexEvent(event, output, state) {
  if (event.type === 'thread.started' && typeof event.thread_id === 'string') {
    output.checkpoints.threadId = event.thread_id;
  }
  if (event.type === 'turn.started') addActivity(output, 'PREPARING');
  if (event.type === 'error' || event.type === 'turn.failed') output.providerErrors.push(event.error ?? event);
  const usage = readUsage(event.usage);
  if (usage) output.checkpoints.usage = usage;
  const item = event.item;
  if (item?.type === 'agent_message' || event.type === 'item.agent_message.delta') {
    const itemIdentifier = item?.id ?? event.item_id ?? 'agent-message';
    if (!state.completedMessages.has(itemIdentifier)) readCodexAssistantMessage(event, item, output, state);
  } else if (item?.type === 'reasoning') {
    addActivity(output, 'THINKING');
  } else if (item?.type === 'command_execution') {
    addActivity(output, 'RUNNING_COMMAND', describeCommand(item.command));
  } else if (item?.type === 'file_change') {
    addActivity(output, 'WRITING_FILE', item.changes?.[0]?.path);
    if (event.type === 'item.completed' && (item.status === 'completed' || item.status === undefined) &&
      Array.isArray(item.changes)) output.checkpoints.fileChanges.push(...item.changes);
  } else if (item?.type === 'mcp_tool_call') {
    const toolName = typeof item.tool === 'string' ? item.tool : '';
    addActivity(output, toolActivityPhase(toolName), toolName);
  }
}

/** Ghép byte UTF-8 và chỉ chuyển dòng NDJSON đã đủ. Mỗi lần gọi trả phần mới phát sinh. */
function createLineParser(parseEvent, state) {
  const decoder = new StringDecoder('utf8');
  let pending = '';
  let flushed = false;
  /** Đọc hết dòng hiện có; ở EOF vẫn xử lý dòng cuối nếu CLI không in newline. */
  function consume(text, finalChunk) {
    const output = { textDeltas: [], activities: [], checkpoints: { fileChanges: [] }, providerEvents: [], providerErrors: [] };
    const lines = (pending + text).split('\n');
    pending = finalChunk ? '' : lines.pop();
    if (Buffer.byteLength(pending, 'utf8') > maximumEventBytes) throw new RangeError('CLI event exceeds 1 MiB');
    // Dòng chẩn đoán hoặc dòng JSON lỗi không bao giờ được tính là văn bản trợ lý.
    for (const line of lines) {
      if (!line.trim()) continue;
      if (Buffer.byteLength(line, 'utf8') > maximumEventBytes) throw new RangeError('CLI event exceeds 1 MiB');
      let event;
      try { event = JSON.parse(line); } catch { continue; }
      if (!event || typeof event !== 'object' || Array.isArray(event)) continue;
      output.providerEvents.push(event);
      parseEvent(event, output, state);
    }
    return { ...output, emittedAssistantChars: state.emittedAssistantChars };
  }
  return {
    /** Nhận chunk byte từ stdout. String fixture đi qua cùng bộ giải mã như tiến trình thật. */
    push(chunk) { return consume(flushed ? '' : decoder.write(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)), false); },
    /** Chốt bộ giải mã một lần sau khi stdout đóng. */
    flush() {
      if (flushed) return consume('', false);
      flushed = true;
      return consume(decoder.end(), true);
    },
    /** Trả số ký tự phản hồi đã phát tính đến lần đọc gần nhất. */
    get emittedAssistantChars() { return state.emittedAssistantChars; },
  };
}

/** Tạo bộ đọc stream-json của Antigravity cho đúng một lượt. */
export function createAntigravityStreamJsonParser() {
  return createLineParser(parseAntigravityEvent, { emittedAssistantChars: 0, assistantText: '' });
}

/** Tạo bộ đọc JSON Lines của Codex cho đúng một lượt. */
export function createCodexJsonLineParser() {
  return createLineParser(parseCodexEvent, { emittedAssistantChars: 0, itemMessages: new Map(), completedMessages: new Set() });
}

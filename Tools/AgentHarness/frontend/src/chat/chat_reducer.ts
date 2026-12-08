/** Ghép snapshot và delta theo tin nhắn, giữ riêng lựa chọn thu gọn và tiến trình hoạt động của từng lượt. */
import type {
  ChatActivityEvent,
  ChatDeltaEvent,
  ChatHistorySnapshot,
  ChatMessageEvent,
  ChatRunEvent,
} from '../contracts/chat_events.ts';
import { parseChatRunRotationNotice, readChatContextUsage, type ChatContextUsage } from '../contracts/chat_events.ts';

/** Số bước hoạt động gần nhất tối đa được giữ lại trong bộ nhớ cho mỗi lượt chạy. */
export const MAXIMUM_ACTIVITIES_PER_RUN = 24;

export type DisplayChatRun = Omit<ChatRunEvent, 'contextUsage'> & {
  contextUsage?: ChatContextUsage;
  startedAt?: string | null;
};

interface ChatDisplayMessage {
  messageId: string;
  runId: string | null;
  sequenceNumber: number | null;
  role: 'USER' | 'ASSISTANT';
  text: string;
  source?: string;
  lastDeltaSequence: number;
  attachments: ChatHistorySnapshot['messages'][number]['attachments'];
  finalized: boolean;
}

export interface ChatState {
  taskId: string;
  revision: number;
  messages: ReadonlyMap<string, ChatDisplayMessage>;
  runs: ReadonlyMap<string, DisplayChatRun>;
  activitiesByRunId: Record<string, ChatActivityEvent[]>;
  collapsedMessages: ReadonlySet<string>;
  requiresResync: boolean;
  uncertainRewind: boolean;
}

export type ChatAction =
  | { type: 'snapshot'; snapshot: ChatHistorySnapshot }
  | { type: 'delta'; event: ChatDeltaEvent }
  | { type: 'message'; event: ChatMessageEvent }
  | { type: 'activity'; event: ChatActivityEvent }
  | { type: 'run'; event: ChatRunEvent }
  | { type: 'acknowledge-run'; event: ChatRunEvent }
  | { type: 'toggle'; messageId: string };

/** Tạo state của đúng task. Caller tạo lại state khi chuyển workspace hoặc task. */
export function createChatState(taskId: string): ChatState {
  return {
    taskId, revision: 0, messages: new Map(), runs: new Map(), activitiesByRunId: {}, collapsedMessages: new Set(),
    requiresResync: false, uncertainRewind: false,
  };
}

/** Liệt kê trạng thái còn có thể tiếp tục ghi tin trong cùng lượt. */
export function isActiveChatRun(status: ChatRunEvent['status']) {
  return status === 'PENDING' || status === 'WAITING_USAGE' || status === 'RUNNING' || status === 'STOPPING';
}

/** Chỉ thay tham chiếu của tin đang đổi. React giữ nguyên nút, vùng focus và nội dung các tin còn lại. */
function updateMessage(state: ChatState, message: ChatDisplayMessage): ChatState {
  return { ...state, messages: new Map(state.messages).set(message.messageId, message) };
}

/** Đối chiếu định danh, sequence và offset UTF-16 trước khi nối một delta. */
function applyDelta(state: ChatState, event: ChatDeltaEvent): ChatState {
  const existing = state.messages.get(event.messageId);
  if (event.sessionId !== state.taskId || (existing && (existing.runId !== event.runId || existing.role !== 'ASSISTANT'))) {
    return { ...state, requiresResync: true };
  }
  const lastSequence = existing?.lastDeltaSequence ?? 0;
  if (event.sequence <= lastSequence) return state;
  const previousText = existing?.text ?? '';
  if (existing?.finalized || event.sequence !== lastSequence + 1 || event.offset !== previousText.length) {
    return { ...state, requiresResync: true };
  }
  return updateMessage(state, {
    messageId: event.messageId, runId: event.runId, role: 'ASSISTANT', text: previousText + event.deltaText,
    sequenceNumber: existing?.sequenceNumber ?? null, lastDeltaSequence: event.sequence, attachments: [], finalized: false,
  });
}

/** Chốt theo messageId, hoặc yêu cầu snapshot khi server lược nguyên văn do giới hạn frame. */
function applyMessage(state: ChatState, event: ChatMessageEvent): ChatState {
  const existing = state.messages.get(event.messageId);
  if (event.requiresHistory || (existing && (existing.runId !== event.runId || existing.role !== event.role))) {
    return { ...state, requiresResync: true };
  }
  return updateMessage(state, {
    messageId: event.messageId, runId: event.runId, role: event.role, text: event.text,
    sequenceNumber: event.sequenceNumber, lastDeltaSequence: existing?.lastDeltaSequence ?? 0,
    attachments: existing?.attachments ?? [], source: existing?.source, finalized: true,
  });
}

/** Đọc danh sách bước hoạt động của một lượt chỉ từ thuộc tính riêng, không đụng chuỗi kế thừa Object.prototype. */
function readOwnedActivities(
  activitiesByRunId: Record<string, ChatActivityEvent[]>,
  runId: string,
): ChatActivityEvent[] {
  return Object.hasOwn(activitiesByRunId, runId) ? (activitiesByRunId[runId] ?? []) : [];
}

/** Ghi an toàn một mục vào bảng activitiesByRunId bằng thuộc tính riêng kể cả khi runId trùng tên khóa kế thừa. */
function setOwnedActivities(
  activitiesByRunId: Record<string, ChatActivityEvent[]>,
  runId: string,
  activities: ChatActivityEvent[],
): Record<string, ChatActivityEvent[]> {
  const nextActivitiesByRunId: Record<string, ChatActivityEvent[]> = {};
  for (const existingRunId of Object.keys(activitiesByRunId)) {
    Object.defineProperty(nextActivitiesByRunId, existingRunId, {
      value: activitiesByRunId[existingRunId],
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }
  Object.defineProperty(nextActivitiesByRunId, runId, {
    value: activities,
    enumerable: true,
    configurable: true,
    writable: true,
  });
  return nextActivitiesByRunId;
}

/** Lưu tối đa 24 bước tiến trình gần nhất cho mỗi lượt, khử trùng theo sequence và tách biệt hoàn toàn khỏi tin ASSISTANT. */
function applyActivity(state: ChatState, event: ChatActivityEvent): ChatState {
  const existingActivities = readOwnedActivities(state.activitiesByRunId, event.runId);
  if (existingActivities.some((entry) => entry.sequence === event.sequence)) {
    return state;
  }
  const orderedActivities = [...existingActivities, event]
    .sort((left, right) => left.sequence - right.sequence)
    .slice(-MAXIMUM_ACTIVITIES_PER_RUN);
  return {
    ...state,
    activitiesByRunId: setOwnedActivities(state.activitiesByRunId, event.runId, orderedActivities),
  };
}

/** Áp hướng xử lý của một sự kiện đã kiểm schema, giữ reducer thuần để dùng trong test Node. */
export function reduceChat(state: ChatState, action: ChatAction): ChatState {
  if (action.type === 'toggle') {
    if (!state.messages.has(action.messageId)) return state;
    const collapsedMessages = new Set(state.collapsedMessages);
    if (collapsedMessages.has(action.messageId)) collapsedMessages.delete(action.messageId);
    else collapsedMessages.add(action.messageId);
    return { ...state, collapsedMessages };
  }
  if (action.type === 'snapshot') {
    const { snapshot } = action;
    if (snapshot.taskId !== state.taskId) return state;
    const runs = new Map<string, DisplayChatRun>(snapshot.runs.map((run) => {
      const normalizedRotationNotice = run.rotationNotice != null
        ? parseChatRunRotationNotice(run.rotationNotice)
        : null;
      const { nextCheckAtUtc, rotationNotice: _ignoredRotationNotice, ...baseRun } = run;
      const normalizedRun: DisplayChatRun = {
        ...baseRun,
        taskId: state.taskId,
        contextUsage: readChatContextUsage(run.contextUsage),
      };
      if (typeof nextCheckAtUtc === 'string' && nextCheckAtUtc.length > 0) {
        normalizedRun.nextCheckAtUtc = nextCheckAtUtc;
      }
      if (normalizedRotationNotice !== null) {
        normalizedRun.rotationNotice = normalizedRotationNotice;
      }
      return [run.runId, normalizedRun];
    }));
    const retainedActivities: Record<string, ChatActivityEvent[]> = {};
    for (const runIdentifier of Object.keys(state.activitiesByRunId)) {
      if (Object.hasOwn(state.activitiesByRunId, runIdentifier) && runs.has(runIdentifier)) {
        Object.defineProperty(retainedActivities, runIdentifier, {
          value: state.activitiesByRunId[runIdentifier],
          enumerable: true,
          configurable: true,
          writable: true,
        });
      }
    }
    return {
      ...state, runs, activitiesByRunId: retainedActivities, revision: snapshot.revision, requiresResync: false,
      uncertainRewind: snapshot.hasUncertainRewindIntent,
      messages: new Map(snapshot.messages.map((message) => {
        const status = message.runId ? runs.get(message.runId)?.status : undefined;
        return [message.messageId, { ...message, finalized: !status || !isActiveChatRun(status) }];
      })),
    };
  }
  if (action.event.taskId !== state.taskId || (state.requiresResync && action.type !== 'acknowledge-run')) return state;
  if (action.type === 'delta') return applyDelta(state, action.event);
  if (action.type === 'message') return applyMessage(state, action.event);
  if (action.type === 'activity') return applyActivity(state, action.event);
  const lastRun = state.runs.get(action.event.runId);
  const parsedRotationNotice = action.event.rotationNotice !== undefined
    ? (action.event.rotationNotice === null ? null : parseChatRunRotationNotice(action.event.rotationNotice))
    : undefined;
  const event: DisplayChatRun = {
    ...action.event,
    contextUsage: readChatContextUsage(action.event.contextUsage),
    ...(parsedRotationNotice !== undefined ? { rotationNotice: parsedRotationNotice } : {}),
  };
  // Xác nhận HTTP cập nhật cấu hình còn thiếu, nhưng chỉ SSE quyết định trạng thái sau khi run xuất hiện.
  const [previous, latest] = action.type === 'acknowledge-run' && lastRun ? [event, lastRun] : [lastRun, event];
  const mergedStartedAtUtc = latest.startedAtUtc ?? previous?.startedAtUtc;
  const retainsWaitingNotice = latest.status === 'WAITING_USAGE' ||
    latest.status === 'PENDING' ||
    latest.status === 'PAUSED_QUOTA';
  const mergedRotationNotice = latest.rotationNotice !== undefined
    ? latest.rotationNotice
    : (retainsWaitingNotice ? previous?.rotationNotice : undefined);
  const run: DisplayChatRun = {
    ...previous,
    ...latest,
    model: latest.model ?? previous?.model,
    effort: latest.effort ?? previous?.effort,
    provider: latest.provider ?? previous?.provider,
    contextUsage: latest.contextUsage ?? previous?.contextUsage,
  };
  if (mergedStartedAtUtc !== undefined) run.startedAtUtc = mergedStartedAtUtc;
  if (mergedRotationNotice !== undefined) run.rotationNotice = mergedRotationNotice;
  else delete run.rotationNotice;
  return { ...state, runs: new Map(state.runs).set(run.runId, run) };
}

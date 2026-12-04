/** Hợp đồng dữ liệu giữa HTTP/SSE của Harness và bộ đọc chat trên trình duyệt. */

const CHAT_RUN_STATUSES = [
  'PENDING', 'WAITING_USAGE', 'RUNNING', 'STOPPING', 'STOP_UNVERIFIED',
  'COMPLETED', 'FAILED', 'STOPPED', 'PAUSED_QUOTA', 'INTERRUPTED',
] as const;

export type ChatRunStatus = typeof CHAT_RUN_STATUSES[number];
type ChatRole = 'USER' | 'ASSISTANT';

export interface ChatContextUsage {
  usedTokens: number;
  maximumTokens: number;
  source: string;
}

interface ChatResumeOptions {
  laneId: string;
  targetProfileIds: string[];
  fast: boolean;
}

interface ChatRunSelection {
  model?: string | null;
  effort?: string | null;
  provider?: string | null;
  contextUsage?: unknown;
  resumeOptions?: ChatResumeOptions;
}

export interface ChatDeltaEvent {
  taskId: string;
  sessionId: string;
  runId: string;
  messageId: string;
  sequence: number;
  /** Số đơn vị UTF-16 đã nhận trước delta, cùng đơn vị với String.length. */
  offset: number;
  deltaText: string;
  timestampUtc: string;
}

export interface ChatMessageEvent {
  taskId: string;
  runId: string;
  messageId: string;
  sequenceNumber: number;
  role: ChatRole;
  status: ChatRunStatus;
  text: string;
  requiresHistory?: boolean;
}

export interface ChatRunEvent extends ChatRunSelection {
  taskId: string;
  runId: string;
  status: ChatRunStatus;
  messageId?: string;
  sequenceNumber?: number;
  error?: string;
  nextCheckAtUtc?: string;
}

interface ChatHistoryAttachment {
  attachmentId: string;
  contentType: string;
  contentLength: number;
  contentSha256: string;
  createdAt: string;
}

export interface ChatHistoryMessage {
  taskId: string;
  runId: string | null;
  messageId: string;
  sequenceNumber: number;
  role: ChatRole;
  text: string;
  createdAt: string;
  source: string;
  attachments: ChatHistoryAttachment[];
  lastDeltaSequence: number;
  nextOffset: number;
}

export interface ChatHistoryRun extends ChatRunSelection {
  runId: string;
  status: ChatRunStatus;
  requestId: string;
  bodyDigest: string;
  profileReference: string | null;
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface ChatHistorySnapshot {
  projectId: string;
  taskId: string;
  messages: ChatHistoryMessage[];
  runs: ChatHistoryRun[];
  revision: number;
  snapshotWatermark: string;
  hasUncertainRewindIntent: boolean;
  activeRewindIntentStatus: 'APPLYING' | 'UNCERTAIN' | null;
}

/** Nhận object JSON trước khi đọc trường theo tên. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Kiểm mảng vào vẫn mang phần tử unknown cho tới khi từng phần tử được xác thực. */
function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

/** ID và tên nguồn do server cấp luôn là chuỗi khác rỗng. */
function isNonemptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

/** Chấp nhận snapshot cũ chưa có metadata và giữ nguyên các giá trị run do máy chủ xác nhận. */
function hasValidRunSelection(value: Record<string, unknown>): boolean {
  return [value.model, value.effort, value.provider]
    .every((field) => field == null || isNonemptyString(field)) &&
    (value.resumeOptions === undefined || (isRecord(value.resumeOptions) &&
      isNonemptyString(value.resumeOptions.laneId) && typeof value.resumeOptions.fast === 'boolean' &&
      isUnknownArray(value.resumeOptions.targetProfileIds) &&
      value.resumeOptions.targetProfileIds.length > 0 &&
      value.resumeOptions.targetProfileIds.every(isNonemptyString)));
}

/** Bắt giá trị số nguyên không âm và còn biểu diễn chính xác bằng JavaScript. */
function isNonnegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** Chỉ nhận số liệu ngữ cảnh có đơn vị token và có nguồn do runtime cung cấp. */
export function readChatContextUsage(value: unknown): ChatContextUsage | undefined {
  if (!isRecord(value) || !isNonnegativeInteger(value.usedTokens) ||
    !isNonnegativeInteger(value.maximumTokens) || value.maximumTokens === 0 ||
    typeof value.source !== 'string' || !value.source.trim()) return undefined;
  return { usedTokens: value.usedTokens, maximumTokens: value.maximumTokens, source: value.source.trim() };
}

/** Kiểm enum trạng thái trước khi chuyển sự kiện cho giao diện. */
function isChatRunStatus(value: unknown): value is ChatRunStatus {
  return CHAT_RUN_STATUSES.some((status) => status === value);
}

/** Kiểm vai của tin nhắn cho cả lịch sử lẫn sự kiện. */
function isChatRole(value: unknown): value is ChatRole {
  return value === 'USER' || value === 'ASSISTANT';
}

/** Kiểm cấu trúc cursor SSE, gồm epoch và số thứ tự còn biểu diễn chính xác. */
export function isSnapshotWatermark(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const match = /^([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}):(0|[1-9][0-9]*)$/u.exec(value);
  return match !== null && Number.isSafeInteger(Number(match[2]));
}

/** Kiểm một delta trước khi bộ đọc đối chiếu phiên, sequence và offset của tin. */
export function isChatDeltaEvent(value: unknown): value is ChatDeltaEvent {
  return isRecord(value) && isNonemptyString(value.taskId) && value.sessionId === value.taskId &&
    isNonemptyString(value.runId) && isNonemptyString(value.messageId) &&
    isNonnegativeInteger(value.sequence) && value.sequence >= 1 && isNonnegativeInteger(value.offset) &&
    isNonemptyString(value.deltaText) && isNonemptyString(value.timestampUtc) &&
    Number.isFinite(Date.parse(value.timestampUtc));
}

/** Kiểm tin nguyên văn hoặc thông báo gọn yêu cầu lấy history. */
export function isChatMessageEvent(value: unknown): value is ChatMessageEvent {
  return isRecord(value) && isNonemptyString(value.taskId) && isNonemptyString(value.runId) &&
    isNonemptyString(value.messageId) && isNonnegativeInteger(value.sequenceNumber) &&
    isChatRole(value.role) && isChatRunStatus(value.status) && typeof value.text === 'string' &&
    (value.requiresHistory === undefined || value.requiresHistory === false ||
      (value.requiresHistory === true && value.role === 'ASSISTANT' && value.text === ''));
}

/** Kiểm trạng thái lượt và các trường tùy chọn đi kèm. */
export function isChatRunEvent(value: unknown): value is ChatRunEvent {
  return isRecord(value) && isNonemptyString(value.taskId) && isNonemptyString(value.runId) &&
    isChatRunStatus(value.status) && hasValidRunSelection(value) &&
    (value.messageId === undefined || isNonemptyString(value.messageId)) &&
    (value.sequenceNumber === undefined || isNonnegativeInteger(value.sequenceNumber)) &&
    (value.error === undefined || isNonemptyString(value.error)) &&
    (value.nextCheckAtUtc === undefined || isNonemptyString(value.nextCheckAtUtc));
}

/** Kiểm metadata ảnh do history công khai. */
function isChatHistoryAttachment(value: unknown): value is ChatHistoryAttachment {
  return isRecord(value) && isNonemptyString(value.attachmentId) && isNonemptyString(value.contentType) &&
    isNonnegativeInteger(value.contentLength) && typeof value.contentSha256 === 'string' &&
    /^[a-f0-9]{64}$/u.test(value.contentSha256) && isNonemptyString(value.createdAt);
}

/** Kiểm tin đã lưu và offset khớp số đơn vị UTF-16 trong phần văn bản đã commit. */
export function isChatHistoryMessage(value: unknown): value is ChatHistoryMessage {
  return isRecord(value) && isNonemptyString(value.taskId) &&
    (value.runId === null || isNonemptyString(value.runId)) && isNonemptyString(value.messageId) &&
    isNonnegativeInteger(value.sequenceNumber) && isChatRole(value.role) &&
    typeof value.text === 'string' && isNonemptyString(value.createdAt) && isNonemptyString(value.source) &&
    isUnknownArray(value.attachments) && value.attachments.every(isChatHistoryAttachment) &&
    isNonnegativeInteger(value.lastDeltaSequence) && value.nextOffset === value.text.length;
}

/** Kiểm dữ liệu lượt mà history trả cùng các tin nhắn. */
function isChatHistoryRun(value: unknown): value is ChatHistoryRun {
  return isRecord(value) && isNonemptyString(value.runId) && isChatRunStatus(value.status) && hasValidRunSelection(value) &&
    isNonemptyString(value.requestId) && isNonemptyString(value.bodyDigest) &&
    (value.profileReference === null || typeof value.profileReference === 'string') &&
    isNonemptyString(value.createdAt) && isNonemptyString(value.updatedAt) &&
    (value.startedAt === null || isNonemptyString(value.startedAt)) &&
    (value.finishedAt === null || isNonemptyString(value.finishedAt));
}

/** Kiểm snapshot trước khi dùng văn bản và cursor làm điểm bắt đầu kết nối SSE. */
export function isChatHistorySnapshot(value: unknown): value is ChatHistorySnapshot {
  return isRecord(value) && isNonemptyString(value.projectId) && isNonemptyString(value.taskId) &&
    isUnknownArray(value.messages) && value.messages.every((message) =>
      isChatHistoryMessage(message) && message.taskId === value.taskId) &&
    isUnknownArray(value.runs) && value.runs.every(isChatHistoryRun) &&
    isNonnegativeInteger(value.revision) && isSnapshotWatermark(value.snapshotWatermark) &&
    typeof value.hasUncertainRewindIntent === 'boolean' &&
    (value.activeRewindIntentStatus === null || value.activeRewindIntentStatus === 'APPLYING' ||
      value.activeRewindIntentStatus === 'UNCERTAIN');
}

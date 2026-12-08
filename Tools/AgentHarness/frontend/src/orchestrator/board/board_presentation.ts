/**
 * Mô hình trình bày trạng thái và cột Board Kanban chuyển thể từ Orchestrator
 * (`packages/product-ui/src/session-models.ts`, `session-presentation.ts`, `formatting.ts`,
 * Apache-2.0, commit 3bb5062fc20b2333f6114b79158c98ac6b9982b0).
 * Thay đổi: gỡ react-i18next, chuẩn hóa toàn bộ tên định danh theo BR-026 và bổ sung khóa cột Kanban tiếng Việt cho Harness.
 */

export const SESSION_STATUSES = [
  'working', 'pr_open', 'draft', 'ci_failed', 'review_pending', 'changes_requested',
  'commented', 'approved', 'mergeable', 'merged', 'needs_input', 'exited',
  'no_signal', 'idle', 'terminated', 'unknown',
] as const;

export type SessionStatus = (typeof SESSION_STATUSES)[number];

export const SESSION_ACTIVITY_STATES = [
  'active', 'idle', 'waiting_input', 'blocked', 'exited', 'unknown',
] as const;

export type SessionActivityState = (typeof SESSION_ACTIVITY_STATES)[number];

export interface SessionActivity {
  state: SessionActivityState;
  lastActivityAt: string;
}

export const KANBAN_COLUMN_KEYS = [
  'building', 'validating', 'needs_review', 'ready', 'archive',
  'working', 'needs_you', 'in_review', 'ready_to_merge',
] as const;

export type KanbanColumn = (typeof KANBAN_COLUMN_KEYS)[number];

/** Kiểm tra chuỗi có thuộc tập mã cột Kanban hợp lệ của Board hay không. */
export function isKanbanColumn(value: string): value is KanbanColumn {
  return KANBAN_COLUMN_KEYS.some((column) => column === value);
}

export const DISPLAY_STATUSES = [
  'Working', 'Blocked', 'Needs input', 'Exited', 'No signal', 'Interrupted', 'Idle',
  'Fixing CI failures', 'Addressing comments', 'Review scheduled', 'Reviewing', 'Retrying review',
  'Draft', 'Awaiting review', 'Review failed', 'Review cancelled', 'CI failing', 'Merge conflicts',
  'Commented', 'Changes requested', 'Waiting on base PR', 'Mergeable', 'Approved', 'Merged',
  'Closed without merge', 'Terminated',
] as const;

export type DisplayStatus = (typeof DISPLAY_STATUSES)[number];

/** Kiểm tra chuỗi trạng thái hiển thị có khớp danh sách chuẩn từ upstream hay không. */
export function isDisplayStatus(value: string): value is DisplayStatus {
  return DISPLAY_STATUSES.some((status) => status === value);
}

export interface SessionStatusModel {
  status: SessionStatus;
}

/** Chuẩn hóa chuỗi trạng thái bất kỳ về SessionStatus an toàn cho tầng giao diện. */
export function toSessionStatus(status?: string, isTerminated = false): SessionStatus {
  if (status && SESSION_STATUSES.some((candidate) => candidate === status)) {
    return status as SessionStatus;
  }
  return isTerminated ? 'terminated' : 'unknown';
}

/** Chuẩn hóa trạng thái hoạt động của worker/agent sang cấu trúc SessionActivity. */
export function toSessionActivity(
  activity?: { state?: string; lastActivityAt?: string } | null,
): SessionActivity | undefined {
  if (!activity) return undefined;
  const matchedState = activity.state && SESSION_ACTIVITY_STATES.some((candidate) => candidate === activity.state)
    ? (activity.state as SessionActivityState)
    : 'unknown';
  return { state: matchedState, lastActivityAt: activity.lastActivityAt ?? '' };
}

export type RelativeTimeMessageKey = 'time.justNow' | 'time.minutesAgo' | 'time.hoursAgo' | 'time.daysAgo';

export type RelativeTimeTranslator = (
  key: RelativeTimeMessageKey,
  values?: Readonly<{ count: number }>,
) => string;

const vietnameseRelativeTimeTranslator: RelativeTimeTranslator = (key, values) => {
  const count = values?.count ?? 0;
  switch (key) {
    case 'time.justNow':
      return 'Vừa xong';
    case 'time.minutesAgo':
      return `${count} phút trước`;
    case 'time.hoursAgo':
      return `${count} giờ trước`;
    case 'time.daysAgo':
      return `${count} ngày trước`;
  }
};

export interface FormatTimeCompactOptions {
  now?: number | Date;
  translate?: RelativeTimeTranslator;
}

/** Định dạng mốc thời gian ngắn gọn theo khoảng cách tương đối so với hiện tại. */
export function formatTimeCompact(
  isoDate: string | null | undefined,
  options: FormatTimeCompactOptions = {},
): string {
  const translate = options.translate ?? vietnameseRelativeTimeTranslator;
  if (!isoDate) return translate('time.justNow');
  const timestamp = new Date(isoDate).getTime();
  if (!Number.isFinite(timestamp)) return translate('time.justNow');
  const currentTime = options.now instanceof Date ? options.now.getTime() : (options.now ?? Date.now());
  const differenceMilliseconds = currentTime - timestamp;
  if (differenceMilliseconds <= 0) return translate('time.justNow');
  const differenceMinutes = Math.floor(differenceMilliseconds / 60_000);
  if (differenceMinutes < 1) return translate('time.justNow');
  if (differenceMinutes < 60) return translate('time.minutesAgo', { count: differenceMinutes });
  const differenceHours = Math.floor(differenceMinutes / 60);
  if (differenceHours < 24) return translate('time.hoursAgo', { count: differenceHours });
  return translate('time.daysAgo', { count: Math.floor(differenceHours / 24) });
}

/** Rút gọn tiền tố namespace `ao/<session>/` của tên nhánh nếu có, giữ nguyên nhánh thường. */
export function branchTopic(name: string): string {
  const match = /^ao\/([^/]+)\/(.+)$/.exec(name);
  if (!match) return name;
  const sessionSegment = match[1] ?? '';
  const topicSegment = match[2] ?? '';
  return topicSegment === 'root' ? sessionSegment : topicSegment;
}

export type SessionPresentationMessageKey =
  | 'session.statusChecking'
  | 'session.statusUnavailable'
  | `activity.${SessionActivityState}`
  | `status.${SessionStatus}`
  | `zone.${AttentionZone}`
  | `column.${KanbanColumn}`
  | `displayStatus.${string}`;

export type ProductUITranslator = (
  key: SessionPresentationMessageKey,
  values?: Readonly<Record<string, string | number>>,
) => string;

const boardMessageLabels: Record<SessionPresentationMessageKey, string> = {
  'session.statusChecking': 'Đang kiểm tra…',
  'session.statusUnavailable': 'Chưa xác minh được',
  'activity.active': 'Đang chạy',
  'activity.idle': 'Đang rảnh',
  'activity.waiting_input': 'Chờ nhập liệu',
  'activity.blocked': 'Chờ quyết định',
  'activity.exited': 'Đã thoát',
  'activity.unknown': 'Chưa rõ',
  'status.working': 'Đang làm',
  'status.idle': 'Tạm nghỉ',
  'status.needs_input': 'Cần phản hồi',
  'status.exited': 'Đã dừng',
  'status.no_signal': 'Không có tín hiệu',
  'status.ci_failed': 'Kiểm tra thất bại',
  'status.changes_requested': 'Cần chỉnh sửa',
  'status.commented': 'Có nhận xét',
  'status.review_pending': 'Chờ duyệt',
  'status.draft': 'Bản nháp',
  'status.pr_open': 'Đang mở',
  'status.approved': 'Đã duyệt',
  'status.mergeable': 'Sẵn sàng',
  'status.merged': 'Đã tích hợp',
  'status.terminated': 'Đã kết thúc',
  'status.unknown': 'Chưa rõ trạng thái',
  'zone.merge': 'Sẵn sàng tích hợp',
  'zone.action': 'Cần bạn',
  'zone.pending': 'Đang duyệt',
  'zone.working': 'Đang làm',
  'zone.done': 'Đã kết thúc',
  'column.building': 'Đang làm',
  'column.validating': 'Đang kiểm định',
  'column.needs_review': 'Đang duyệt',
  'column.ready': 'Sẵn sàng tích hợp',
  'column.archive': 'Lưu trữ',
  'column.working': 'Đang làm',
  'column.needs_you': 'Cần bạn',
  'column.in_review': 'Đang duyệt',
  'column.ready_to_merge': 'Sẵn sàng tích hợp',
  'displayStatus.working': 'Đang làm',
  'displayStatus.blocked': 'Đang chặn',
  'displayStatus.needsInput': 'Cần phản hồi',
  'displayStatus.exited': 'Đã dừng',
  'displayStatus.noSignal': 'Không tín hiệu',
  'displayStatus.interrupted': 'Bị gián đoạn',
  'displayStatus.idle': 'Tạm nghỉ',
  'displayStatus.fixingCiFailures': 'Đang sửa lỗi kiểm tra',
  'displayStatus.addressingComments': 'Đang xử lý góp ý',
  'displayStatus.reviewScheduled': 'Đã xếp lịch duyệt',
  'displayStatus.reviewing': 'Đang duyệt',
  'displayStatus.retryingReview': 'Đang duyệt lại',
  'displayStatus.draft': 'Bản nháp',
  'displayStatus.awaitingReview': 'Chờ duyệt',
  'displayStatus.reviewFailed': 'Duyệt thất bại',
  'displayStatus.reviewCancelled': 'Đã hủy duyệt',
  'displayStatus.ciFailing': 'Lỗi kiểm tra',
  'displayStatus.mergeConflicts': 'Xung đột tích hợp',
  'displayStatus.commented': 'Có nhận xét',
  'displayStatus.changesRequested': 'Yêu cầu sửa',
  'displayStatus.waitingOnBasePR': 'Đang chờ nhánh gốc',
  'displayStatus.mergeable': 'Sẵn sàng tích hợp',
  'displayStatus.approved': 'Đã duyệt',
  'displayStatus.merged': 'Đã tích hợp',
  'displayStatus.closedWithoutMerge': 'Đóng chưa tích hợp',
  'displayStatus.terminated': 'Đã kết thúc',
};

export const displayStatusLabelKeys: Record<DisplayStatus, `displayStatus.${string}`> = {
  Working: 'displayStatus.working', Blocked: 'displayStatus.blocked',
  'Needs input': 'displayStatus.needsInput', Exited: 'displayStatus.exited',
  'No signal': 'displayStatus.noSignal', Interrupted: 'displayStatus.interrupted',
  Idle: 'displayStatus.idle', 'Fixing CI failures': 'displayStatus.fixingCiFailures',
  'Addressing comments': 'displayStatus.addressingComments', 'Review scheduled': 'displayStatus.reviewScheduled',
  Reviewing: 'displayStatus.reviewing', 'Retrying review': 'displayStatus.retryingReview',
  Draft: 'displayStatus.draft', 'Awaiting review': 'displayStatus.awaitingReview',
  'Review failed': 'displayStatus.reviewFailed', 'Review cancelled': 'displayStatus.reviewCancelled',
  'CI failing': 'displayStatus.ciFailing', 'Merge conflicts': 'displayStatus.mergeConflicts',
  Commented: 'displayStatus.commented', 'Changes requested': 'displayStatus.changesRequested',
  'Waiting on base PR': 'displayStatus.waitingOnBasePR', Mergeable: 'displayStatus.mergeable',
  Approved: 'displayStatus.approved', Merged: 'displayStatus.merged',
  'Closed without merge': 'displayStatus.closedWithoutMerge', Terminated: 'displayStatus.terminated',
};

export const defaultProductUITranslator: ProductUITranslator = (key) => boardMessageLabels[key] ?? key;

/** Dịch nhãn displayStatus chuẩn nếu có trong từ điển, giữ nguyên chuỗi gốc nếu là cụm mới từ Harness. */
export function getDisplayStatusLabel(
  displayStatus: string,
  translate: ProductUITranslator = defaultProductUITranslator,
): string {
  if (!isDisplayStatus(displayStatus)) return displayStatus;
  return translate(displayStatusLabelKeys[displayStatus]);
}

export interface SessionStatusView {
  label: string;
  className: string;
  dotClassName: string;
  cardClassName?: string;
}

const sessionStatusStyles: Record<SessionStatus, Omit<SessionStatusView, 'label'>> = {
  working: { className: 'text-status-working', dotClassName: 'bg-status-working' },
  idle: { className: 'text-status-idle', dotClassName: 'bg-status-idle' },
  needs_input: { className: 'text-status-needs-you', dotClassName: 'bg-status-needs-you' },
  exited: { className: 'text-status-exited', dotClassName: 'bg-status-exited' },
  no_signal: { className: 'text-status-unknown', dotClassName: 'bg-status-unknown' },
  ci_failed: { className: 'text-status-exited', dotClassName: 'bg-status-exited' },
  changes_requested: { className: 'text-status-needs-you', dotClassName: 'bg-status-needs-you' },
  commented: { className: 'text-status-in-review', dotClassName: 'bg-status-in-review' },
  review_pending: { className: 'text-status-in-review', dotClassName: 'bg-status-in-review' },
  draft: { className: 'text-status-in-review', dotClassName: 'bg-status-in-review' },
  pr_open: { className: 'text-status-in-review', dotClassName: 'bg-status-in-review' },
  approved: { className: 'text-status-ready', dotClassName: 'bg-status-ready' },
  mergeable: { className: 'text-status-ready', dotClassName: 'bg-status-ready' },
  merged: { className: 'text-status-merged', dotClassName: 'bg-status-merged' },
  terminated: {
    className: 'text-status-terminated-foreground',
    dotClassName: 'bg-status-terminated',
    cardClassName: 'session-card-terminated',
  },
  unknown: { className: 'text-status-unknown', dotClassName: 'bg-status-unknown' },
};

/** Trả bộ màu, chấm trạng thái và nhãn hiển thị cho một SessionStatus. */
export function getSessionStatusView(
  status: SessionStatus,
  translate: ProductUITranslator = defaultProductUITranslator,
): SessionStatusView {
  const normalizedStatus = sessionStatusStyles[status] ? status : 'unknown';
  return { ...sessionStatusStyles[normalizedStatus], label: translate(`status.${normalizedStatus}`) };
}

export type AttentionZone = 'merge' | 'action' | 'pending' | 'working' | 'done';

/** Xác định vùng chú ý cho thẻ phiên khi chưa có cột Kanban tường minh. */
export function attentionZone(input: SessionStatus | SessionStatusModel): AttentionZone {
  const status = typeof input === 'string' ? input : input.status;
  switch (status) {
    case 'merged':
    case 'approved':
    case 'mergeable':
      return 'merge';
    case 'terminated':
      return 'done';
    case 'needs_input':
    case 'exited':
    case 'no_signal':
    case 'ci_failed':
    case 'changes_requested':
    case 'commented':
    case 'unknown':
      return 'action';
    case 'review_pending':
    case 'pr_open':
    case 'draft':
      return 'pending';
    case 'working':
    case 'idle':
      return 'working';
  }
}

export const boardKanbanColumnOrder: KanbanColumn[] = ['working', 'needs_you', 'in_review', 'ready_to_merge'];

/** Ánh xạ cột đích hoặc SessionStatus fallback sang cột Kanban hợp lệ. */
export function toKanbanColumn(column: string | undefined, status: SessionStatus): KanbanColumn {
  if (column && isKanbanColumn(column)) return column;
  switch (attentionZone(status)) {
    case 'merge':
      return 'ready_to_merge';
    case 'action':
      return 'needs_you';
    case 'pending':
      return 'in_review';
    case 'done':
      return 'archive';
    case 'working':
      return 'working';
  }
}

export interface KanbanColumnView {
  column: KanbanColumn;
  label: string;
  glow: string;
  dot: string;
  dotGlow: boolean;
  titleClassName: string;
  dotClassName: string;
  columnTestId?: string;
  countTestId?: string;
}

const columnStylesByTone = {
  working: {
    glow: 'color-mix(in srgb, var(--color-status-working) 7%, transparent)',
    dot: 'var(--color-status-working)',
    dotGlow: true,
    titleClassName: 'text-status-working',
    dotClassName: 'bg-status-working',
  },
  needsYou: {
    glow: 'color-mix(in srgb, var(--color-status-needs-you) 6%, transparent)',
    dot: 'var(--color-status-needs-you)',
    dotGlow: true,
    titleClassName: 'text-status-needs-you',
    dotClassName: 'bg-status-needs-you',
  },
  validating: {
    glow: 'color-mix(in srgb, var(--color-status-validating) 5%, transparent)',
    dot: 'var(--color-status-validating)',
    dotGlow: false,
    titleClassName: 'text-status-validating',
    dotClassName: 'bg-status-validating',
  },
  inReview: {
    glow: 'color-mix(in srgb, var(--color-status-in-review) 5%, transparent)',
    dot: 'var(--color-status-in-review)',
    dotGlow: false,
    titleClassName: 'text-status-in-review',
    dotClassName: 'bg-status-in-review',
  },
  ready: {
    glow: 'color-mix(in srgb, var(--color-status-ready) 7%, transparent)',
    dot: 'var(--color-status-ready)',
    dotGlow: true,
    titleClassName: 'text-status-ready',
    dotClassName: 'bg-status-ready',
  },
  archive: {
    glow: 'var(--color-overlay-faint)',
    dot: 'var(--color-status-terminated)',
    dotGlow: false,
    titleClassName: 'text-status-terminated-foreground',
    dotClassName: 'bg-status-terminated',
  },
} as const;

const kanbanColumnBases: Record<KanbanColumn, Omit<KanbanColumnView, 'label'> & { labelKey: SessionPresentationMessageKey }> = {
  building: { column: 'building', labelKey: 'column.building', ...columnStylesByTone.working },
  validating: { column: 'validating', labelKey: 'column.validating', ...columnStylesByTone.validating },
  needs_review: { column: 'needs_review', labelKey: 'column.needs_review', ...columnStylesByTone.inReview },
  ready: { column: 'ready', labelKey: 'column.ready', ...columnStylesByTone.ready },
  archive: { column: 'archive', labelKey: 'column.archive', ...columnStylesByTone.archive },
  working: { column: 'working', labelKey: 'column.working', ...columnStylesByTone.working, columnTestId: 'kanban-column-working', countTestId: 'kanban-count-working' },
  needs_you: { column: 'needs_you', labelKey: 'column.needs_you', ...columnStylesByTone.needsYou, columnTestId: 'kanban-column-needs_you', countTestId: 'kanban-count-needs_you' },
  in_review: { column: 'in_review', labelKey: 'column.in_review', ...columnStylesByTone.inReview, columnTestId: 'kanban-column-in_review', countTestId: 'kanban-count-in_review' },
  ready_to_merge: { column: 'ready_to_merge', labelKey: 'column.ready_to_merge', ...columnStylesByTone.ready, columnTestId: 'kanban-column-ready_to_merge', countTestId: 'kanban-count-ready_to_merge' },
};

/** Trả cấu hình hiển thị (nhãn, màu chấm, test ID) cho một cột Kanban. */
export function getKanbanColumnView(
  column: KanbanColumn,
  translate: ProductUITranslator = defaultProductUITranslator,
): KanbanColumnView {
  const { labelKey, ...view } = kanbanColumnBases[column];
  return { ...view, label: translate(labelKey) };
}

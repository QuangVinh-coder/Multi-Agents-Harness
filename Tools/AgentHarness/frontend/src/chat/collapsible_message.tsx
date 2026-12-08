/** Bọc khung tin nhắn dài với nút Thu gọn ở cả đầu và cuối cùng bản xem trước gọn. */
import type { ReactNode, RefObject } from 'react';

/** Số dòng tối thiểu để bật nút Thu gọn hai đầu cho tin nhắn dài. */
export const COLLAPSIBLE_LINE_THRESHOLD = 6;
/** Số ký tự tối thiểu để bật nút Thu gọn hai đầu kể cả khi tin nhắn không ngắt nhiều dòng. */
export const COLLAPSIBLE_CHARACTER_THRESHOLD = 420;
/** Giới hạn độ dài bản xem trước hiển thị khi tin nhắn đang thu gọn. */
const MAXIMUM_PREVIEW_CHARACTERS = 240;

/** Đếm số dòng thực của tin nhắn theo đúng công thức split(/\r?\n/) trong đặc tả D4. */
export function countMessageLines(text: string): number {
  return text === '' ? 0 : text.split(/\r?\n/u).length;
}

/** Xác định tin nhắn có đạt ngưỡng thu gọn theo số dòng hoặc số ký tự hay không. */
export function shouldMessageCollapse(text: string): boolean {
  return countMessageLines(text) >= COLLAPSIBLE_LINE_THRESHOLD || text.length >= COLLAPSIBLE_CHARACTER_THRESHOLD;
}

/** Tạo bản xem trước tối đa 3 dòng không rỗng, cắt gọn ở ngưỡng 240 ký tự kèm dấu ba chấm. */
export function buildCollapsedPreview(text: string, maximumLines = 3): string {
  const safeMaximumLines = Math.max(1, Math.floor(maximumLines));
  const nonEmptyLines = text
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (nonEmptyLines.length === 0) return '';
  const selectedLines = nonEmptyLines.slice(0, safeMaximumLines);
  const joinedPreview = selectedLines.join('\n');
  const truncatedByLines = nonEmptyLines.length > safeMaximumLines;
  if (joinedPreview.length > MAXIMUM_PREVIEW_CHARACTERS) {
    return `${joinedPreview.slice(0, MAXIMUM_PREVIEW_CHARACTERS).trimEnd()}…`;
  }
  return truncatedByLines ? `${joinedPreview}…` : joinedPreview;
}

// --- Thành phần giao diện React ---

export interface CollapsibleMessageProperties {
  messageId: string;
  text: string;
  collapsed: boolean;
  onToggle: (messageId: string) => void;
  alwaysShowTopToggle?: boolean;
  topToggleLabel?: { collapse: string; expand: string };
  topTestId?: string;
  bottomTestId?: string;
  bodyId?: string;
  bodyTestId?: string;
  bodyClassName?: string;
  articleRef?: RefObject<HTMLElement | null>;
  headerPrefix?: ReactNode;
  children: ReactNode;
}

/** Hiển thị vùng nội dung tin nhắn kèm nút thu gọn ở đầu, ở đáy và bản xem trước khi đóng. */
export function CollapsibleMessage({
  messageId,
  text,
  collapsed,
  onToggle,
  alwaysShowTopToggle = false,
  topToggleLabel,
  topTestId,
  bottomTestId,
  bodyId,
  bodyTestId,
  bodyClassName,
  articleRef,
  headerPrefix,
  children,
}: CollapsibleMessageProperties) {
  const lineCount = countMessageLines(text);
  const isCollapsible = shouldMessageCollapse(text);
  const showTopToggle = alwaysShowTopToggle || isCollapsible || collapsed;
  const resolvedBodyId = bodyId ?? `collapsible-message-body-${messageId}`;
  const collapseLabel = topToggleLabel?.collapse ?? 'Thu gọn';
  const expandLabel = topToggleLabel?.expand ?? 'Mở rộng';
  const previewText = collapsed ? buildCollapsedPreview(text, 3) : '';

  /** Thu gọn từ đáy khung tin và kéo khung tin về vùng nhìn gần nhất để người đọc không lạc vị trí. */
  function handleBottomCollapse() {
    onToggle(messageId);
    articleRef?.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  return (
    <>
      {(headerPrefix || showTopToggle) && (
        <header className="collapsible-message-header">
          <div className="collapsible-message-prefix">{headerPrefix}</div>
          {showTopToggle && (
            <button
              type="button"
              className="ghost compact-button response-toggle"
              aria-controls={resolvedBodyId}
              aria-expanded={!collapsed}
              data-testid={topTestId}
              onClick={() => onToggle(messageId)}
            >
              {collapsed ? expandLabel : collapseLabel}
            </button>
          )}
        </header>
      )}
      <div
        id={resolvedBodyId}
        data-testid={bodyTestId}
        className={bodyClassName ?? 'message-text'}
        hidden={collapsed}
      >
        {children}
      </div>
      {collapsed && (
        <div
          className="message-collapsed-preview muted small"
          data-testid={`collapsed-preview-${messageId}`}
        >
          <p className="message-collapsed-preview-text">{previewText || 'Nội dung đang được thu gọn.'}</p>
          <button
            type="button"
            className="ghost compact-button message-expand-inline"
            onClick={() => onToggle(messageId)}
          >
            {`Mở rộng (${Math.max(1, lineCount)} dòng)`}
          </button>
        </div>
      )}
      {!collapsed && isCollapsible && (
        <div className="message-collapse-footer">
          <button
            type="button"
            className="ghost compact-button response-toggle"
            aria-controls={resolvedBodyId}
            aria-expanded={true}
            data-testid={bottomTestId}
            onClick={handleBottomCollapse}
          >
            Thu gọn
          </button>
        </div>
      )}
    </>
  );
}

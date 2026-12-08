/** Dựng phản hồi Orchestrator bằng Markdown thuần React và khung thu gọn hai đầu. */
import { memo, useRef, useState } from 'react';
import { CollapsibleMessage } from './collapsible_message.tsx';
import { MarkdownRenderer, type MarkdownFileLink } from './markdown_renderer.tsx';

interface OrchestratorResponseProperties {
  messageId: string;
  text: string;
  collapsed: boolean;
  onToggle: (messageId: string) => void;
  onOpenFileLink?: (fileLink: MarkdownFileLink) => void;
}

/** Hiển thị nút thu gọn ở cả đầu và cuối khi phản hồi đạt ngưỡng dài, đồng thời giữ nút mở rộng nếu tin đang thu gọn. */
export const OrchestratorResponse = memo(function OrchestratorResponse({
  messageId, text, collapsed, onToggle, onOpenFileLink,
}: OrchestratorResponseProperties) {
  const [copyError, setCopyError] = useState('');
  const articleReference = useRef<HTMLElement | null>(null);
  const responseIdentifier = `stream-response-${messageId}`;

  return (
    <article
      ref={articleReference}
      className="chat-message message orchestrator-message"
      data-message-id={messageId}
    >
      <span className="avatar agent" aria-hidden="true">AI</span>
      <div className="message-body card">
        <CollapsibleMessage
          messageId={messageId}
          text={text}
          collapsed={collapsed}
          onToggle={onToggle}
          topToggleLabel={{ collapse: 'Thu gọn phản hồi', expand: 'Mở rộng phản hồi' }}
          topTestId={`toggle-orchestrator-response-${messageId}`}
          bottomTestId={`toggle-orchestrator-response-bottom-${messageId}`}
          bodyId={responseIdentifier}
          bodyTestId="stream-response"
          bodyClassName="message-text"
          articleRef={articleReference}
          headerPrefix={<strong>Orchestrator</strong>}
        >
          <MarkdownRenderer text={text} onOpenFileLink={onOpenFileLink} onCopyError={setCopyError} />
        </CollapsibleMessage>
        {copyError && !collapsed && <p role="alert">{copyError}</p>}
      </div>
    </article>
  );
});

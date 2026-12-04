/** Dựng từng phản hồi từ nút React và văn bản thuần để nội dung provider không chạy như HTML. */
import { memo, useState } from 'react';

interface OrchestratorResponseProperties {
  messageId: string;
  text: string;
  collapsed: boolean;
  onToggle: (messageId: string) => void;
}

/** Giữ nguyên bản văn trong vùng phản hồi. Code block có nút sao chép riêng cho từng khối. */
function ResponseText({ text, onCopyError }: { text: string; onCopyError: (errorMessage: string) => void }) {
  const blocks = text.split(/(```[^\r\n]*\r?\n[\s\S]*?```)/u);
  return <>
    {blocks.map((block, index) => {
      const codeBlock = /^```[^\r\n]*\r?\n([\s\S]*?)```$/u.exec(block);
      if (!codeBlock) return <span key={index}>{block}</span>;
      const code = (codeBlock[1] ?? '').replace(/\r?\n$/u, '');
      return <span key={index} className="chat-code"><code>{block}</code>
        <button type="button" data-testid="copy-chat-code" aria-label="Sao chép mã" className="copy-code" onClick={() => {
          if (!navigator.clipboard) { onCopyError('Không sao chép được mã.'); return; }
          void navigator.clipboard.writeText(code).then(() => onCopyError(''),
            () => onCopyError('Không sao chép được mã.'));
        }} />
      </span>;
    })}
  </>;
}

/** Thu gọn đúng vùng văn bản của một tin. Nút giữ nguyên vị trí và focus khi nhận delta. */
export const OrchestratorResponse = memo(function OrchestratorResponse({
  messageId, text, collapsed, onToggle,
}: OrchestratorResponseProperties) {
  const [copyError, setCopyError] = useState('');
  const responseIdentifier = `stream-response-${messageId}`;
  return <article className="chat-message message orchestrator-message" data-message-id={messageId}>
    <span className="avatar agent" aria-hidden="true">AI</span>
    <div className="message-body card">
      <header><strong>Orchestrator</strong>
        <button type="button" className="ghost compact-button response-toggle" aria-controls={responseIdentifier} aria-expanded={!collapsed}
          data-testid={`toggle-orchestrator-response-${messageId}`} onClick={() => onToggle(messageId)}>
          {collapsed ? 'Mở rộng phản hồi' : 'Thu gọn phản hồi'}
        </button>
      </header>
      <div id={responseIdentifier} data-testid="stream-response" className="message-text" hidden={collapsed}>
        <ResponseText text={text} onCopyError={setCopyError} />
      </div>
      {copyError && !collapsed && <p role="alert">{copyError}</p>}
      </div>
  </article>;
});

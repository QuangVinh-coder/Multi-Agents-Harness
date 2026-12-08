/** Trang đọc tệp chuyên dụng trên đường dẫn /viewer với xác thực hai chiều cùng origin không lộ token trên URL. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BrandMark, DesktopIcon } from '../application/desktop_icons.tsx';
import { LoginScreen } from '../application/login_screen.tsx';
import { MarkdownRenderer, type MarkdownFileLink } from '../chat/markdown_renderer.tsx';
import { isNonemptyText, isRecord } from '../contracts/workspace_state.ts';
import { readDesktopPreferences, writeDesktopPreferences } from '../services/desktop_preferences.ts';
import {
  createHarnessClient, createRequestIdentifier, describeRequestError, HarnessRequestError,
} from '../services/harness_client.ts';

/** Thời hạn hiệu lực của nonce và thời gian chờ bắt tay postMessage từ cửa sổ Chat mở sang /viewer. */
export const VIEWER_HANDSHAKE_TIME_TO_LIVE_MILLISECONDS = 15_000;
const VIEWER_HANDSHAKE_REQUEST_TYPE = 'harness-viewer-auth-request';
const VIEWER_HANDSHAKE_GRANT_TYPE = 'harness-viewer-auth-grant';

export interface ViewerQueryParameters {
  projectId: string;
  path: string;
  startLine: number | null;
  endLine: number | null;
}

export interface ViewerAuthorizationGrantValidationOptions {
  eventOrigin: string;
  expectedOrigin: string;
  sourceMatchesOpener: boolean;
  payload: unknown;
  expectedNonce: string;
  nowMilliseconds: number;
  expiresAtMilliseconds: number;
}

/** Tách dải số dòng hợp lệ từ tham số truy vấn line (10, L10, 10-25, L10-L25). */
function parseViewerLineParameter(rawLineValue: string | null): { startLine: number | null; endLine: number | null } {
  if (!rawLineValue) return { startLine: null, endLine: null };
  const match = /^[lL]?(\d{1,7})(?:-[lL]?(\d{1,7}))?$/u.exec(rawLineValue.trim());
  if (!match) return { startLine: null, endLine: null };
  const firstLine = Number(match[1]);
  if (!Number.isSafeInteger(firstLine) || firstLine < 1) return { startLine: null, endLine: null };
  if (!match[2]) return { startLine: firstLine, endLine: null };
  const secondLine = Number(match[2]);
  if (!Number.isSafeInteger(secondLine) || secondLine < 1) return { startLine: firstLine, endLine: null };
  return {
    startLine: Math.min(firstLine, secondLine),
    endLine: Math.max(firstLine, secondLine),
  };
}

/** Đọc tham số projectId, path và line từ chuỗi truy vấn của /viewer; bỏ qua hoàn toàn mọi token trên URL. */
export function parseViewerQuery(search: string): ViewerQueryParameters {
  const queryParameters = new URLSearchParams(search);
  const projectId = (queryParameters.get('projectId') ?? '').trim();
  const path = (queryParameters.get('path') ?? '').trim();
  const { startLine, endLine } = parseViewerLineParameter(queryParameters.get('line'));
  return { projectId, path, startLine, endLine };
}

/** Xác định giá trị bất kỳ có phải bản ghi JSON thuần hay không để đọc trường an toàn. */
function isPlainObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Kiểm tra chặt chẽ bản tin trao token từ cửa sổ Chat cùng origin, đúng opener, đúng nonce và còn hạn TTL. */
export function validateViewerAuthorizationGrantMessage(
  options: ViewerAuthorizationGrantValidationOptions,
): string | null {
  if (!options.eventOrigin || options.eventOrigin !== options.expectedOrigin) return null;
  if (!options.sourceMatchesOpener) return null;
  if (!options.expectedNonce) return null;
  if (!Number.isFinite(options.nowMilliseconds) || !Number.isFinite(options.expiresAtMilliseconds)) return null;
  if (options.nowMilliseconds > options.expiresAtMilliseconds) return null;
  if (!isPlainObjectRecord(options.payload)) return null;

  const messageRecord = options.payload;
  if (messageRecord.type !== VIEWER_HANDSHAKE_GRANT_TYPE) return null;
  if (typeof messageRecord.nonce !== 'string' || messageRecord.nonce !== options.expectedNonce) return null;
  if (typeof messageRecord.token !== 'string' || messageRecord.token.trim().length === 0) return null;
  return messageRecord.token;
}

export interface PostMessageReceiver {
  postMessage(message: unknown, targetOrigin: string): void;
}

export interface ViewerAuthorizationHandshakeMessage {
  origin: string;
  source: unknown;
  data: unknown;
}

export interface ViewerAuthorizationHandshakeOptions {
  opener: unknown;
  expectedOrigin: string;
  nonce: string;
  nowMilliseconds: () => number;
  addMessageListener: (listener: (event: ViewerAuthorizationHandshakeMessage) => void) => void;
  removeMessageListener: (listener: (event: ViewerAuthorizationHandshakeMessage) => void) => void;
  scheduleTimeout: (handler: () => void, delayMilliseconds: number) => number;
  clearScheduledTimeout: (timerHandle: number) => void;
  onGranted: (token: string) => void;
  onFallbackToLogin: (notice: string) => void;
}

/** Xác nhận tham chiếu cửa sổ mở hỗ trợ gửi bản tin postMessage cùng origin. */
function isPostMessageReceiver(value: unknown): value is PostMessageReceiver {
  return typeof value === 'object' && value !== null && 'postMessage' in value && typeof value.postMessage === 'function';
}

/** Khởi chạy vòng đời bắt tay nhận token một lần từ cửa sổ Chat trong trọn thời hạn TTL 15 giây. */
export function startViewerAuthorizationHandshake(options: ViewerAuthorizationHandshakeOptions): () => void {
  if (!isPostMessageReceiver(options.opener)) {
    options.onFallbackToLogin('Đăng nhập để xem tệp trong dự án hiện tại.');
    return () => {};
  }

  const expectedOpenerSource: unknown = options.opener;
  const expiresAtMilliseconds = options.nowMilliseconds() + VIEWER_HANDSHAKE_TIME_TO_LIVE_MILLISECONDS;
  let settled = false;
  let fallbackTimer: number | undefined;

  /** Dọn listener và hẹn giờ ngay khi bắt tay thành công, quá hạn hoặc hủy component. */
  function cleanupHandshake(): void {
    options.removeMessageListener(handleAuthorizationMessage);
    if (fallbackTimer !== undefined) {
      options.clearScheduledTimeout(fallbackTimer);
      fallbackTimer = undefined;
    }
  }

  /** Chỉ nhận đúng token cấp một lần từ chính cửa sổ mở tab cùng origin trong hạn TTL 15 giây. */
  function handleAuthorizationMessage(event: ViewerAuthorizationHandshakeMessage): void {
    if (settled) return;
    const grantedToken = validateViewerAuthorizationGrantMessage({
      eventOrigin: event.origin,
      expectedOrigin: options.expectedOrigin,
      sourceMatchesOpener: event.source === expectedOpenerSource,
      payload: event.data,
      expectedNonce: options.nonce,
      nowMilliseconds: options.nowMilliseconds(),
      expiresAtMilliseconds,
    });
    if (!grantedToken) return;
    settled = true;
    cleanupHandshake();
    options.onGranted(grantedToken);
  }

  // Đặt hẹn giờ trọn 15 giây trước khi đăng ký listener để cleanupHandshake luôn có timer hợp lệ.
  fallbackTimer = options.scheduleTimeout(() => {
    if (settled) return;
    settled = true;
    cleanupHandshake();
    options.onFallbackToLogin('Không nhận được phiên xác thực từ cửa sổ Chat. Hãy đăng nhập trực tiếp để xem tệp.');
  }, VIEWER_HANDSHAKE_TIME_TO_LIVE_MILLISECONDS);

  options.addMessageListener(handleAuthorizationMessage);

  try {
    options.opener.postMessage(
      { type: VIEWER_HANDSHAKE_REQUEST_TYPE, nonce: options.nonce },
      options.expectedOrigin,
    );
  } catch {
    settled = true;
    cleanupHandshake();
    options.onFallbackToLogin('Không thể kết nối lại cửa sổ Chat. Hãy đăng nhập trực tiếp để xem tệp.');
  }

  return () => {
    settled = true;
    cleanupHandshake();
  };
}

// --- Thành phần giao diện React ---

interface ViewerDocumentContent {
  path: string;
  relativePath: string;
  fileName: string;
  language: string;
  isMarkdown: boolean;
  content: string;
  lineCount: number;
  truncated: boolean;
}

const browserLayoutStorage = {
  getItem: (key: string) => window.localStorage.getItem(key),
  setItem: (key: string, value: string) => window.localStorage.setItem(key, value),
};

/** Xác thực hình dạng dữ liệu tệp do API POST /api/project/file-content trả về. */
function parseViewerDocumentResponse(value: unknown): ViewerDocumentContent | null {
  if (!isRecord(value)) return null;
  if (
    typeof value.path !== 'string' ||
    typeof value.relativePath !== 'string' ||
    typeof value.fileName !== 'string' ||
    typeof value.language !== 'string' ||
    typeof value.isMarkdown !== 'boolean' ||
    typeof value.content !== 'string' ||
    typeof value.lineCount !== 'number' ||
    typeof value.truncated !== 'boolean'
  ) {
    return null;
  }
  return {
    path: value.path,
    relativePath: value.relativePath,
    fileName: value.fileName,
    language: value.language,
    isMarkdown: value.isMarkdown,
    content: value.content,
    lineCount: value.lineCount,
    truncated: value.truncated,
  };
}

/** Chuyển lỗi API trình xem tệp thành thông báo tiếng Việt rõ nguyên nhân cho Owner. */
function describeViewerLoadError(error: unknown): string {
  if (error instanceof HarnessRequestError) {
    if (error.status === 403) {
      return `Không được phép xem tệp này vì nằm ngoài ranh giới dự án đang mở hoặc thuộc nhóm tệp nhạy cảm. (${error.code})`;
    }
    if (error.status === 404) {
      return `Không tìm thấy tệp trong dự án đang mở. (${error.code})`;
    }
    if (error.status === 413) {
      return `Tệp vượt quá giới hạn dung lượng 512 KiB nên không thể mở trực tiếp trong trình xem. (${error.code})`;
    }
  }
  return describeRequestError(error);
}

/** Quy đổi liên kết tệp tương đối (./ hoặc ../) theo thư mục chứa tệp Markdown đang mở trong /viewer. */
function resolveRelativeViewerPath(currentRelativePath: string, targetPath: string): string {
  const normalizedTarget = targetPath.replaceAll('\\', '/');
  if (!normalizedTarget.startsWith('./') && !normalizedTarget.startsWith('../')) {
    return targetPath;
  }
  const normalizedCurrent = currentRelativePath.replaceAll('\\', '/');
  const slashIndex = normalizedCurrent.lastIndexOf('/');
  const baseSegments = slashIndex > 0 ? normalizedCurrent.slice(0, slashIndex).split('/').filter(Boolean) : [];
  const targetSegments = normalizedTarget.split('/');
  const resolvedSegments = [...baseSegments];
  for (const segment of targetSegments) {
    if (!segment || segment === '.') continue;
    if (segment === '..') {
      if (resolvedSegments.length > 0 && resolvedSegments[resolvedSegments.length - 1] !== '..') {
        resolvedSegments.pop();
      } else {
        resolvedSegments.push('..');
      }
    } else {
      resolvedSegments.push(segment);
    }
  }
  return resolvedSegments.join('/');
}

/** Tạo chuỗi URL cho /viewer chỉ chứa projectId, path và dải dòng, không chứa token. */
function buildViewerLocation(target: ViewerQueryParameters): string {
  const searchParameters = new URLSearchParams();
  if (target.projectId) searchParameters.set('projectId', target.projectId);
  if (target.path) searchParameters.set('path', target.path);
  if (target.startLine !== null) {
    const lineValue = target.endLine !== null && target.endLine !== target.startLine
      ? `L${target.startLine}-L${target.endLine}`
      : `L${target.startLine}`;
    searchParameters.set('line', lineValue);
  }
  return `/viewer?${searchParameters.toString()}`;
}

/** Định dạng nhãn hiển thị dải dòng đang được nhắm tới trên thanh tiêu đề. */
function formatLineBadge(startLine: number | null, endLine: number | null): string {
  if (startLine === null) return '';
  if (endLine !== null && endLine !== startLine) return `Dòng L${startLine}–L${endLine}`;
  return `Dòng L${startLine}`;
}

/** Hiển thị nội dung tệp của dự án trên tab trình duyệt riêng /viewer. */
export function FileViewerPage() {
  const [viewerTarget, setViewerTarget] = useState<ViewerQueryParameters>(() => parseViewerQuery(window.location.search));
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    const storedPreferences = readDesktopPreferences(browserLayoutStorage, window.innerWidth);
    return storedPreferences.theme;
  });
  const [authorizationToken, setAuthorizationToken] = useState<string | null>(null);
  const [handshakePending, setHandshakePending] = useState<boolean>(() => Boolean(window.opener));
  const [loginNotice, setLoginNotice] = useState('');
  const [fileDocument, setFileDocument] = useState<ViewerDocumentContent | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [statusMessage, setStatusMessage] = useState('');
  const [viewMode, setViewMode] = useState<'formatted' | 'source'>('formatted');
  const highlightedRowReference = useRef<HTMLTableRowElement | null>(null);
  const statusTimerReference = useRef<number | undefined>(undefined);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  useEffect(() => () => {
    if (statusTimerReference.current !== undefined) window.clearTimeout(statusTimerReference.current);
  }, []);

  useEffect(() => {
    /** Đồng bộ lại tệp đang xem khi người dùng bấm nút Quay lại hoặc Tiến tới trên trình duyệt. */
    function handleHistoryChange() {
      setViewerTarget(parseViewerQuery(window.location.search));
    }
    window.addEventListener('popstate', handleHistoryChange);
    return () => window.removeEventListener('popstate', handleHistoryChange);
  }, []);

  useEffect(() => startViewerAuthorizationHandshake({
    opener: window.opener,
    expectedOrigin: window.location.origin,
    nonce: createRequestIdentifier(),
    nowMilliseconds: () => Date.now(),
    addMessageListener: (listener) => window.addEventListener('message', listener),
    removeMessageListener: (listener) => window.removeEventListener('message', listener),
    scheduleTimeout: (handler, delayMilliseconds) => window.setTimeout(handler, delayMilliseconds),
    clearScheduledTimeout: (timerHandle) => window.clearTimeout(timerHandle),
    onGranted: (grantedToken) => {
      setAuthorizationToken(grantedToken);
      setLoginNotice('');
      setHandshakePending(false);
    },
    onFallbackToLogin: (notice) => {
      setHandshakePending(false);
      setLoginNotice(notice);
    },
  }), []);

  const handleAuthenticationExpired = useCallback(() => {
    setAuthorizationToken(null);
    setFileDocument(null);
    setLoginNotice('Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại để xem tệp.');
  }, []);

  const client = useMemo(
    () => createHarnessClient(authorizationToken, handleAuthenticationExpired),
    [authorizationToken, handleAuthenticationExpired],
  );

  useEffect(() => {
    if (!authorizationToken) return;
    if (!isNonemptyText(viewerTarget.projectId) || !isNonemptyText(viewerTarget.path)) {
      setFileDocument(null);
      setLoadError('Thiếu tham số projectId hoặc path trong đường dẫn /viewer.');
      return;
    }

    const requestController = new AbortController();
    setLoading(true);
    setLoadError('');
    setStatusMessage('');

    void client.request('/api/project/file-content', {
      body: { projectId: viewerTarget.projectId, path: viewerTarget.path },
      signal: requestController.signal,
    }).then((responseBody) => {
      if (requestController.signal.aborted) return;
      const parsedDocument = parseViewerDocumentResponse(responseBody);
      if (!parsedDocument) {
        throw new Error('Phản hồi đọc tệp từ máy chủ không đúng định dạng.');
      }
      setFileDocument(parsedDocument);
      setViewMode(parsedDocument.isMarkdown ? 'formatted' : 'source');
      document.title = `${parsedDocument.fileName} · Trình xem tệp · Agent Harness`;
    }).catch((error: unknown) => {
      if (requestController.signal.aborted) return;
      setFileDocument(null);
      setLoadError(describeViewerLoadError(error));
    }).finally(() => {
      if (!requestController.signal.aborted) setLoading(false);
    });

    return () => requestController.abort();
  }, [authorizationToken, client, viewerTarget.path, viewerTarget.projectId]);

  const showSourceCode = Boolean(fileDocument && (!fileDocument.isMarkdown || viewMode === 'source'));
  const codeLines = useMemo(
    () => (fileDocument ? fileDocument.content.split(/\r?\n/u) : []),
    [fileDocument],
  );

  useEffect(() => {
    if (!showSourceCode || viewerTarget.startLine === null) return;
    highlightedRowReference.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [fileDocument, showSourceCode, viewerTarget.startLine, viewerTarget.endLine]);

  /** Hiện thông báo trạng thái ngắn hạn sau thao tác sao chép. */
  function publishTemporaryStatus(message: string) {
    setStatusMessage(message);
    if (statusTimerReference.current !== undefined) window.clearTimeout(statusTimerReference.current);
    statusTimerReference.current = window.setTimeout(() => setStatusMessage(''), 2500);
  }

  /** Chuyển đổi giao diện Sáng/Tối và đồng bộ vào cùng cấu hình cục bộ của Desktop. */
  function toggleTheme() {
    const nextTheme = theme === 'dark' ? 'light' : 'dark';
    setTheme(nextTheme);
    const currentPreferences = readDesktopPreferences(browserLayoutStorage, window.innerWidth);
    writeDesktopPreferences(browserLayoutStorage, { ...currentPreferences, theme: nextTheme });
  }

  /** Sao chép văn bản vào clipboard và hiển thị kết quả cho người dùng. */
  function copyTextToClipboard(text: string, successLabel: string) {
    if (!navigator.clipboard) {
      publishTemporaryStatus('Trình duyệt không hỗ trợ sao chép trực tiếp.');
      return;
    }
    void navigator.clipboard.writeText(text).then(
      () => publishTemporaryStatus(successLabel),
      () => publishTemporaryStatus('Không sao chép được nội dung vào clipboard.'),
    );
  }

  /** Mở liên kết tệp khác ngay trong tab /viewer hiện tại mà vẫn giữ nguyên projectId. */
  function handleOpenNestedFileLink(fileLink: MarkdownFileLink) {
    const nextPath = fileDocument
      ? resolveRelativeViewerPath(fileDocument.relativePath, fileLink.filePath)
      : fileLink.filePath;
    const nextTarget: ViewerQueryParameters = {
      projectId: viewerTarget.projectId,
      path: nextPath,
      startLine: fileLink.startLine,
      endLine: fileLink.endLine,
    };
    window.history.pushState(null, '', buildViewerLocation(nextTarget));
    setViewerTarget(nextTarget);
  }

  if (handshakePending) {
    return (
      <main className="viewer-page viewer-centered" data-testid="file-viewer-page">
        <div className="desktop-card card stack">
          <div className="brand">
            <BrandMark />
            <div>
              <span className="kicker">Trình xem tệp</span>
              <h1>Đang xác thực phiên từ cửa sổ Chat…</h1>
            </div>
          </div>
          <p className="muted small" role="status">Vui lòng chờ trong giây lát.</p>
        </div>
      </main>
    );
  }

  if (!authorizationToken) {
    return (
      <LoginScreen
        notice={loginNotice}
        onLogin={(token) => {
          setAuthorizationToken(token);
          setLoginNotice('');
        }}
      />
    );
  }

  const lineBadgeText = formatLineBadge(viewerTarget.startLine, viewerTarget.endLine);
  const highlightEndLine = viewerTarget.endLine ?? viewerTarget.startLine;

  return (
    <div className="viewer-page" data-testid="file-viewer-page">
      <header className="viewer-header">
        <div className="brand viewer-title-group">
          <BrandMark />
          <div className="viewer-heading-text">
            <h1 data-testid="viewer-file-name">{fileDocument?.fileName ?? (viewerTarget.path || 'Trình xem tệp')}</h1>
            <p className="muted small viewer-relative-path" data-testid="viewer-relative-path">
              {fileDocument?.relativePath || viewerTarget.path || 'Chưa chọn tệp'}
            </p>
          </div>
          {fileDocument?.language && <span className="tag accent">{fileDocument.language}</span>}
          {lineBadgeText && (
            <button
              type="button"
              className="tag viewer-line-badge"
              data-testid="viewer-line-badge"
              onClick={() => {
                if (fileDocument?.isMarkdown) setViewMode('source');
                highlightedRowReference.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
              }}
            >
              {lineBadgeText}
            </button>
          )}
        </div>
        <div className="viewer-actions">
          {fileDocument?.isMarkdown && (
            <button
              type="button"
              className="compact-button"
              data-testid="viewer-toggle-mode"
              onClick={() => setViewMode(viewMode === 'formatted' ? 'source' : 'formatted')}
            >
              {viewMode === 'formatted' ? 'Xem mã nguồn' : 'Xem định dạng'}
            </button>
          )}
          <button
            type="button"
            className="compact-button"
            data-testid="viewer-copy-path"
            disabled={!fileDocument && !viewerTarget.path}
            onClick={() => copyTextToClipboard(fileDocument?.relativePath || viewerTarget.path, 'Đã sao chép đường dẫn.')}
          >
            Sao chép đường dẫn
          </button>
          <button
            type="button"
            className="compact-button"
            data-testid="viewer-copy-content"
            disabled={!fileDocument}
            onClick={() => {
              if (fileDocument) copyTextToClipboard(fileDocument.content, 'Đã sao chép nội dung tệp.');
            }}
          >
            Sao chép nội dung
          </button>
          <button
            type="button"
            className="ghost icon-button"
            data-testid="viewer-theme-toggle"
            title={theme === 'dark' ? 'Giao diện sáng' : 'Giao diện tối'}
            aria-label={theme === 'dark' ? 'Giao diện sáng' : 'Giao diện tối'}
            aria-pressed={theme === 'light'}
            onClick={toggleTheme}
          >
            <DesktopIcon name={theme === 'dark' ? 'sun' : 'moon'} />
          </button>
        </div>
      </header>
      <main className="viewer-main">
        {statusMessage && <p className="notice viewer-status" role="status">{statusMessage}</p>}
        {loading && <p className="muted" role="status">Đang tải nội dung tệp…</p>}
        {!loading && loadError && (
          <section className="desktop-card card" role="alert" data-testid="viewer-error">
            <h2>Không thể mở tệp</h2>
            <p>{loadError}</p>
          </section>
        )}
        {!loading && fileDocument && (
          <article className="desktop-card card viewer-surface" data-testid="viewer-content">
            {fileDocument.truncated && (
              <p className="notice warning small" role="status">
                Nội dung hiển thị đã được rút gọn theo giới hạn an toàn của máy chủ.
              </p>
            )}
            {fileDocument.isMarkdown && viewMode === 'formatted' ? (
              <MarkdownRenderer
                text={fileDocument.content}
                onOpenFileLink={handleOpenNestedFileLink}
                onCopyError={(errorMessage) => {
                  if (errorMessage) publishTemporaryStatus(errorMessage);
                }}
              />
            ) : (
              <div className="viewer-code-scroll">
                <table className="viewer-code-table" data-testid="viewer-code-table">
                  <tbody>
                    {codeLines.map((lineText, lineIndex) => {
                      const lineNumber = lineIndex + 1;
                      const isHighlighted = viewerTarget.startLine !== null &&
                        highlightEndLine !== null &&
                        lineNumber >= viewerTarget.startLine &&
                        lineNumber <= highlightEndLine;
                      const isFirstHighlightedLine = isHighlighted && lineNumber === viewerTarget.startLine;
                      return (
                        <tr
                          key={lineNumber}
                          ref={isFirstHighlightedLine ? highlightedRowReference : undefined}
                          className={isHighlighted ? 'viewer-line-highlighted' : undefined}
                          data-line-number={lineNumber}
                          data-highlighted={isHighlighted ? 'true' : undefined}
                        >
                          <td className="viewer-line-number" aria-hidden="true">{lineNumber}</td>
                          <td className="viewer-line-content"><code>{lineText || ' '}</code></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </article>
        )}
      </main>
    </div>
  );
}

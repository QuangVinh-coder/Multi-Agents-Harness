/** Nối snapshot, SSE và thao tác của một phiên chat. Component được thay khi chuyển task hoặc dự án. */
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import type { AccountModel, AccountProfile } from '../contracts/account_usage.ts';
import {
  isChatDeltaEvent,
  isChatHistorySnapshot,
  isChatMessageEvent,
  isChatRunEvent,
  parseChatActivityEvent,
} from '../contracts/chat_events.ts';
import { isList, isNonemptyText, isRecord, isWorkspaceTask, type WorkspaceLane } from '../contracts/workspace_state.ts';
import { readEventStream, ResyncRequiredError } from '../services/chat_event_stream.ts';
import { createRequestIdentifier, describeRequestError, endpoint, HarnessRequestError, type HarnessClient } from '../services/harness_client.ts';
import { ChatComposer, type ChatOptions } from './chat_composer.tsx';
import { resolveWriteLaneEffort } from './chat_composer_helpers.ts';
import { createChatState, isActiveChatRun, reduceChat, type ChatState } from './chat_reducer.ts';
import { CollapsibleMessage } from './collapsible_message.tsx';
import { ExecutionTimeline } from './execution_timeline.tsx';
import type { MarkdownFileLink } from './markdown_renderer.tsx';
import { OrchestratorResponse } from './orchestrator_response.tsx';
import { VoiceDraftForm } from '../panels/approvals_panel.tsx';

const VIEWER_HANDSHAKE_REQUEST_TYPE = 'harness-viewer-auth-request';
const VIEWER_HANDSHAKE_GRANT_TYPE = 'harness-viewer-auth-grant';

interface ChatSessionProperties {
  client: HarnessClient;
  projectId: string | null;
  projectPath: string | null;
  projectLabel: string;
  taskId: string | null;
  models: AccountModel[];
  profiles: AccountProfile[];
  lanes: WorkspaceLane[];
  policy?: unknown;
  preferredModel?: { model: string; effort: string };
  fast: boolean;
  onFastChange: (enabled: boolean) => void;
  onOpenAccounts: () => void;
  onSessionCreated: (taskId: string) => void;
  onWorkspaceRefresh: () => Promise<unknown>;
  onAuthenticationLost: () => void;
}

interface RewindPreview {
  previewId: string;
  files: string[];
  originalText: string | null;
  canRestoreFiles: boolean;
}

/** Tải ảnh lịch sử với Bearer và thu hồi URL tạm khi rời tin hoặc đổi phiên. */
function ChatImage({ client, projectId, taskId, attachmentId }: {
  client: HarnessClient; projectId: string; taskId: string; attachmentId: string;
}) {
  const [imageUrl, setImageUrl] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  useEffect(() => {
    const lifecycle = new AbortController();
    let objectUrl = '';
    void client.send(endpoint('/api/chat/attachments/' + encodeURIComponent(attachmentId), { projectId, taskId }),
      { signal: lifecycle.signal }).then((response) => response.blob()).then((image) => {
      if (lifecycle.signal.aborted) return;
      if (!['image/png', 'image/jpeg', 'image/webp'].includes(image.type)) throw new Error('Loại ảnh không được hỗ trợ.');
      objectUrl = URL.createObjectURL(image);
      setImageUrl(objectUrl);
    }).catch((error: unknown) => {
      if (!lifecycle.signal.aborted) setErrorMessage(describeRequestError(error));
    });
    return () => { lifecycle.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [attachmentId, client, projectId, taskId]);
  const imageSourceAttribute = 'src';
  return imageUrl ? <img className="chat-message-image" {...{ [imageSourceAttribute]: imageUrl }} alt="Ảnh đính kèm" /> :
    <span>{errorMessage || 'Đang tải ảnh…'}</span>;
}

/** Lấy đường dẫn tệp do preview trả, để hộp thoại chỉ hiển thị tên, không diễn giải nội dung. */
function rewindFilePaths(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const files: unknown[] = value;
  return files.flatMap((file) => {
    if (typeof file === 'string') return [file];
    if (!isRecord(file)) return [];
    const path = file.relativePath ?? file.file ?? file.path;
    return typeof path === 'string' ? [path] : [];
  });
}

/** Dựng tin nhắn Owner kèm khung thu gọn hai đầu và giữ nguyên các thao tác Sửa tin hoặc Quay lại. */
interface OwnerMessageProperties {
  messageId: string;
  text: string;
  directiveLabel: string | null;
  collapsed: boolean;
  onToggle: (messageId: string) => void;
  attachments: { attachmentId: string }[];
  client: HarnessClient;
  projectId: string | null;
  taskId: string | null;
  canRewind: boolean;
  onEdit: (messageId: string, originalText: string) => void;
  onRewind: (messageId: string) => void;
}

const OwnerMessage = memo(function OwnerMessage({
  messageId, text, directiveLabel, collapsed, onToggle, attachments, client, projectId, taskId,
  canRewind, onEdit, onRewind,
}: OwnerMessageProperties) {
  const articleReference = useRef<HTMLElement | null>(null);
  return (
    <article
      ref={articleReference}
      className="chat-message message outgoing"
      data-message-id={messageId}
    >
      <span className="avatar" aria-hidden="true">Bạn</span>
      <div className="message-body">
        <CollapsibleMessage
          messageId={messageId}
          text={text}
          collapsed={collapsed}
          onToggle={onToggle}
          topToggleLabel={{ collapse: 'Thu gọn', expand: 'Mở rộng' }}
          topTestId={`toggle-user-message-top-${messageId}`}
          bottomTestId={`toggle-user-message-bottom-${messageId}`}
          bodyId={`user-message-body-${messageId}`}
          bodyClassName="message-text"
          articleRef={articleReference}
          headerPrefix={
            <div className="row wrap">
              <strong>Bạn</strong>
              {directiveLabel && <span className="badge tag">{directiveLabel}</span>}
            </div>
          }
        >
          <p className="owner-message-text">{text}</p>
        </CollapsibleMessage>
        {projectId && taskId && attachments.map((attachment) => (
          <ChatImage
            key={attachment.attachmentId}
            client={client}
            projectId={projectId}
            taskId={taskId}
            attachmentId={attachment.attachmentId}
          />
        ))}
        {canRewind && (
          <div className="action-row">
            <button type="button" data-testid="chat-edit-message" onClick={() => onEdit(messageId, text)}>Sửa tin</button>
            <button type="button" data-testid="chat-rewind-message" onClick={() => onRewind(messageId)}>Quay lại đây</button>
          </div>
        )}
      </div>
    </article>
  );
});

/** Chỉ lấy snapshot khi mở phiên, có sự kiện làm đổi lịch sử, hoặc khi phát hiện lệch chuỗi. */
export function ChatSession({
  client, projectId, projectPath, projectLabel, taskId, models, profiles, lanes, policy, preferredModel, fast, onFastChange, onOpenAccounts, onSessionCreated,
  onWorkspaceRefresh, onAuthenticationLost,
}: ChatSessionProperties) {
  const [conversation, setConversation] = useState(() => createChatState(taskId ?? ''));
  const currentConversation = useRef(conversation);
  const currentOptions = useRef<ChatOptions | null>(null);
  const operationLifetime = useRef<AbortController | null>(null);
  const pendingRequest = useRef<{
    fingerprint: string;
    requestId: string;
    imageTaskId?: string;
    attachments?: string[];
    autoLaneId?: string;
    autoLaneEffort?: string;
  } | null>(null);
  const pendingResume = useRef<{ sourceRunId: string; profileId: string; requestId: string } | null>(null);
  const openedViewerWindows = useRef<Set<Window>>(new Set());
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [requestedRunId, setRequestedRunId] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [notice, setNotice] = useState('');
  const [compacting, setCompacting] = useState(false);
  const [compactedRevision, setCompactedRevision] = useState(0);
  const [rewind, setRewind] = useState<RewindPreview | null>(null);
  const [replacement, setReplacement] = useState('');
  const [restoreFiles, setRestoreFiles] = useState(false);
  const [confirmingRewind, setConfirmingRewind] = useState(false);
  const [resuming, setResuming] = useState(false);
  const [voiceDraftOpen, setVoiceDraftOpen] = useState(false);
  const activeRun = [...conversation.runs.values()].find((run) => isActiveChatRun(run.status));
  const pausedRun = [...conversation.runs.values()].reverse().find((run) => run.status === 'PAUSED_QUOTA' && run.resumeOptions);
  const currentRunId = activeRun?.runId || requestedRunId;
  const updatingHistory = compacting || conversation.revision < compactedRevision;

  /** Cập nhật React đồng thời với state đọc đồng bộ của frame SSE tiếp theo. */
  const publishState = useCallback((state: ChatState) => {
    currentConversation.current = state;
    setConversation(state);
  }, []);

  /** Đổi một lựa chọn thu gọn, giữ callback ổn định để tin cũ không render lại mỗi delta. */
  const toggleMessage = useCallback((messageId: string) => {
    publishState(reduceChat(currentConversation.current, { type: 'toggle', messageId }));
  }, [publishState]);

  /** Mở liên kết tệp sang tab /viewer mới trên cùng origin mà không đưa Bearer token lên URL. */
  const openFileLink = useCallback((fileLink: MarkdownFileLink) => {
    if (!projectId) {
      setErrorMessage('Mở dự án trước khi xem tệp.');
      return;
    }
    const searchParameters = new URLSearchParams();
    searchParameters.set('projectId', projectId);
    searchParameters.set('path', fileLink.filePath);
    if (fileLink.startLine !== null) {
      const lineRangeText = fileLink.endLine !== null && fileLink.endLine !== fileLink.startLine
        ? `L${fileLink.startLine}-L${fileLink.endLine}`
        : `L${fileLink.startLine}`;
      searchParameters.set('line', lineRangeText);
    }
    const viewerLocation = `/viewer?${searchParameters.toString()}`;
    // Dọn các tham chiếu cửa sổ /viewer đã đóng trước khi thêm tab mới.
    for (const existingWindow of [...openedViewerWindows.current]) {
      if (existingWindow.closed) openedViewerWindows.current.delete(existingWindow);
    }
    const viewerWindow = window.open(viewerLocation, '_blank');
    if (viewerWindow) {
      openedViewerWindows.current.add(viewerWindow);
    } else {
      setNotice('Trình duyệt đã chặn cửa sổ bật lên khi mở trình xem tệp.');
    }
  }, [projectId]);

  useEffect(() => {
    /** Chỉ cấp token một lần cho đúng cửa sổ /viewer do chính tab Chat này mở trên cùng origin. */
    function handleViewerAuthorizationRequest(event: MessageEvent) {
      if (event.origin !== window.location.origin) return;
      if (!client.authorizationToken) return;
      if (!isRecord(event.data) || event.data.type !== VIEWER_HANDSHAKE_REQUEST_TYPE) return;
      if (typeof event.data.nonce !== 'string' || event.data.nonce.trim().length === 0) return;
      const trackedWindows = openedViewerWindows.current;
      let matchedWindow: Window | null = null;
      for (const candidateWindow of [...trackedWindows]) {
        if (candidateWindow.closed) {
          trackedWindows.delete(candidateWindow);
          continue;
        }
        if (event.source === candidateWindow) {
          matchedWindow = candidateWindow;
        }
      }
      if (!matchedWindow) return;
      trackedWindows.delete(matchedWindow);
      matchedWindow.postMessage(
        {
          type: VIEWER_HANDSHAKE_GRANT_TYPE,
          nonce: event.data.nonce,
          token: client.authorizationToken,
        },
        window.location.origin,
      );
    }
    window.addEventListener('message', handleViewerAuthorizationRequest);
    return () => {
      window.removeEventListener('message', handleViewerAuthorizationRequest);
      openedViewerWindows.current.clear();
    };
  }, [client]);

  useEffect(() => {
    const lifetime = new AbortController();
    operationLifetime.current = lifetime;
    return () => { lifetime.abort(); operationLifetime.current = null; };
  }, []);

  useEffect(() => {
    if (!projectId || !taskId) return;
    const lifetime = new AbortController();
    const { signal } = lifetime;
    const historyPath = endpoint('/api/chat/history', { projectId, taskId });
    const eventsPath = endpoint('/api/chat/events', { projectId, taskId });
    let timer: number | undefined;

    /** Mở hoặc bắt kịp luồng từ snapshot hợp lệ, rồi thử lại có khoảng nghỉ nếu kết nối gián đoạn. */
    async function follow() {
      try {
        const snapshot = await client.request(historyPath, { signal });
        signal.throwIfAborted();
        if (!isChatHistorySnapshot(snapshot) || snapshot.projectId !== projectId || snapshot.taskId !== taskId) {
          throw new ResyncRequiredError('Lịch sử chat không khớp phiên đang mở.');
        }
        publishState(reduceChat(currentConversation.current, { type: 'snapshot', snapshot }));
        if (snapshot.runs.length) setRequestedRunId('');
        await readEventStream(client, eventsPath, signal, snapshot.snapshotWatermark, ({ type, data }) => {
          signal.throwIfAborted();
          const previousState = currentConversation.current;
          let nextState: ChatState;
          if (type === 'chat-delta' && isChatDeltaEvent(data)) nextState = reduceChat(previousState, { type: 'delta', event: data });
          else if (type === 'chat-message' && isChatMessageEvent(data)) nextState = reduceChat(previousState, { type: 'message', event: data });
          else if (type === 'chat-activity') {
            const activityEvent = parseChatActivityEvent(data);
            if (!activityEvent) return;
            nextState = reduceChat(previousState, { type: 'activity', event: activityEvent });
          } else if (type === 'chat-run' && isChatRunEvent(data)) {
            nextState = reduceChat(previousState, { type: 'run', event: data });
            if (data.taskId === taskId && !isActiveChatRun(data.status)) setRequestedRunId('');
            // Lịch sử trả tin đã lưu sau khi dừng và cấu hình tiếp tục khi quota tạm dừng lượt.
            if (data.taskId === taskId && (data.status === 'STOPPED' || data.status === 'PAUSED_QUOTA')) {
              publishState(nextState);
              throw new ResyncRequiredError('Đồng bộ lịch sử sau khi dừng hoặc tạm dừng lượt chat.');
            }
          } else if (['chat-rewind', 'chat-handoff', 'chat-delta', 'chat-message', 'chat-run'].includes(type)) {
            throw new ResyncRequiredError('Lịch sử chat cần đồng bộ lại.');
          } else return;
          if (nextState.requiresResync) throw new ResyncRequiredError('Thiếu sự kiện của tin nhắn.');
          if (previousState !== nextState) publishState(nextState);
        });
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof HarnessRequestError && (error.status === 401 || error.status === 403)) {
          if (error.status === 401) onAuthenticationLost();
          else setErrorMessage(describeRequestError(error));
          return;
        }
        if (!(error instanceof ResyncRequiredError)) setErrorMessage(describeRequestError(error));
        else { timer = window.setTimeout(() => { void follow(); }, 200); return; }
      }
      if (!signal.aborted) timer = window.setTimeout(() => { void follow(); }, 1500);
    }
    void follow();
    return () => { lifetime.abort(); if (timer !== undefined) window.clearTimeout(timer); };
  }, [client, projectId, taskId, refreshVersion, onAuthenticationLost, publishState]);

  /** Gửi thao tác phụ với tín hiệu phiên, rồi hiển thị lỗi nếu màn hình này vẫn đang mở. */
  async function perform(operation: (signal: AbortSignal) => Promise<void>) {
    const signal = operationLifetime.current?.signal;
    if (!signal || signal.aborted) return false;
    setErrorMessage('');
    try { await operation(signal); return !signal.aborted; }
    catch (error) { if (!signal.aborted) setErrorMessage(describeRequestError(error)); return false; }
  }

  /** Bổ sung cấu hình từ xác nhận HTTP kể cả khi SSE đã tạo hoặc kết thúc lượt. */
  function acknowledgeRun(result: Record<string, unknown>) {
    const acknowledgedRun = { ...result, status: result.state };
    if (isChatRunEvent(acknowledgedRun)) {
      publishState(reduceChat(currentConversation.current, { type: 'acknowledge-run', event: acknowledgedRun }));
    } else if (isNonemptyText(result.runId) && !currentConversation.current.runs.has(result.runId)) {
      setRequestedRunId(result.runId);
    }
  }

  /** Chờ history đạt revision mới trước khi cho phép sửa tin sau Compact. */
  function compact() {
    if (!projectId || !taskId || currentRunId || updatingHistory || conversation.uncertainRewind) return Promise.resolve(false);
    setCompacting(true);
    return perform(async (signal) => {
      const result = await client.request('/api/chat/compact', { body: { projectId, taskId }, signal });
      signal.throwIfAborted();
      if (!isRecord(result) || typeof result.revision !== 'number' || !Number.isSafeInteger(result.revision)) {
        throw new Error('Máy chủ chưa xác nhận revision sau khi nén.');
      }
      setCompactedRevision(result.revision);
      setRefreshVersion((version) => version + 1);
      setNotice(result.compacted === true ? 'Đã nén ngữ cảnh phiên.' : 'Hội thoại còn ngắn, chưa cần nén.');
    }).finally(() => setCompacting(false));
  }

  /** Giữ cùng requestId khi thử lại cùng nội dung; tự tạo ngầm làn cách ly nếu Workspace Write chưa có làn. */
  function send(text: string, images: File[], options: ChatOptions | null, fileReferences: string[]) {
    if (text.trim() === '/status') {
      setNotice(currentRunId ? 'Phiên có lượt đang chạy.' : 'Phiên không có lượt đang chạy.');
      return Promise.resolve(true);
    }
    if (text.trim() === '/compact') return compact();
    return perform(async (signal) => {
      if (!projectId || !options) throw new Error('Chọn dự án, tài khoản và cấu hình phù hợp trước khi gửi.');
      const fingerprint = JSON.stringify([text, options, images.map((image) => [image.name, image.size, image.lastModified]), fileReferences]);
      const previousRequest = pendingRequest.current;
      const request = previousRequest?.fingerprint === fingerprint ? previousRequest : { fingerprint, requestId: createRequestIdentifier() };
      pendingRequest.current = request;
      let targetTaskId = taskId ?? request.imageTaskId;
      const needsAutoWriteLane = options.mode === 'workspace_write' && !options.laneId;
      if ((images.length > 0 || needsAutoWriteLane) && !targetTaskId) {
        const result = await client.request('/api/tasks', { body: {
          clientRequestId: request.requestId, title: text.trim().slice(0, 90) || 'Phiên làm việc',
          prompt: text || 'Phiên làm việc', taskType: 'UI_ONLY', projectPath, activateProject: false,
        }, signal });
        signal.throwIfAborted();
        if (!isRecord(result) || !isWorkspaceTask(result.task)) throw new Error('Máy chủ chưa tạo phiên làm việc.');
        targetTaskId = result.task.taskId;
        request.imageTaskId = targetTaskId;
      }
      let effectiveOptions = options;
      if (needsAutoWriteLane && targetTaskId) {
        if (!request.autoLaneId) {
          const selectedProfile = profiles.find((entry) => entry.profileId === options.profileId);
          const selectedProvider = selectedProfile?.provider === 'antigravity' ? 'antigravity' : 'codex';
          const laneEffort = resolveWriteLaneEffort(options.model, options.effort);
          const approvalStamp = String(Date.now());
          const laneIdentifier = `lane-write-${approvalStamp}`;
          await client.request('/api/grants/approve', {
            body: {
              taskId: targetTaskId,
              ownerApprovalOlId: `OL-UI-${approvalStamp}`,
              slots: [{
                role: 'EXECUTOR',
                provider: selectedProvider,
                model: options.model,
                effort: laneEffort,
                workerCount: 1,
              }],
            },
            signal,
          });
          signal.throwIfAborted();
          await client.request('/api/lanes/dispatch', {
            body: {
              taskId: targetTaskId,
              laneId: laneIdentifier,
              role: 'EXECUTOR',
              model: options.model,
              effort: laneEffort,
            },
            signal,
          });
          signal.throwIfAborted();
          request.autoLaneId = laneIdentifier;
          request.autoLaneEffort = laneEffort;
        }
        effectiveOptions = {
          ...options,
          effort: request.autoLaneEffort ?? options.effort,
          laneId: request.autoLaneId,
        };
      }
      if (images.length && !request.attachments) {
        request.attachments = await Promise.all(images.map(async (image) => {
          const result = await client.request(endpoint('/api/chat/attachments', { projectId, taskId: targetTaskId }),
            { body: image, contentType: image.type, signal });
          if (!isRecord(result) || !isNonemptyText(result.attachmentId)) throw new Error('Máy chủ chưa lưu ảnh.');
          return result.attachmentId;
        }));
      }
      const fileReferenceField = 'fileRefs';
      const result = await client.request('/api/chat/stream', { body: {
        ...effectiveOptions, projectId, ...(targetTaskId ? { taskId: targetTaskId } : {}), text: text.trim() ? text : 'Ảnh đính kèm',
        title: text.trim().slice(0, 90) || 'Ảnh đính kèm', requestId: request.requestId,
        ...(request.attachments ? { attachmentIds: request.attachments } : {}),
        ...(fileReferences.length ? { [fileReferenceField]: fileReferences } : {}),
      }, signal });
      signal.throwIfAborted();
      if (!isRecord(result) || !isNonemptyText(result.taskId) || (targetTaskId && result.taskId !== targetTaskId)) {
        throw new Error('Phản hồi gửi chat không khớp phiên.');
      }
      pendingRequest.current = null;
      if (isNonemptyText(result.notice)) setNotice(result.notice);
      if (needsAutoWriteLane) void onWorkspaceRefresh().catch(() => undefined);
      if (result.taskId !== taskId) onSessionCreated(result.taskId);
      else acknowledgeRun(result);
      if (images.length || !result.runId) setRefreshVersion((version) => version + 1);
    });
  }

  /** Dùng lane và hồ sơ được ghi cùng checkpoint, kể cả sau khi người dùng đổi cấu hình composer. */
  function resumePausedRun() {
    if (!projectId || !taskId || currentRunId || resuming || !pausedRun?.resumeOptions ||
      !pausedRun.model || !pausedRun.effort) return;
    const { laneId, targetProfileIds, fast: savedFast } = pausedRun.resumeOptions;
    const preferredProfileId = currentOptions.current?.profileId;
    const profileId = preferredProfileId && targetProfileIds.includes(preferredProfileId)
      ? preferredProfileId : targetProfileIds[0];
    if (!profileId) return;
    const sourceRunId = pausedRun.runId;
    const previous = pendingResume.current;
    const requestId = previous?.sourceRunId === sourceRunId && previous.profileId === profileId
      ? previous.requestId : createRequestIdentifier();
    pendingResume.current = { sourceRunId, profileId, requestId };
    setResuming(true);
    void perform(async (signal) => {
      const result = await client.request('/api/chat/resume', { body: {
        projectId, taskId, sourceRunId, profileId, laneId, requestId,
        model: pausedRun.model, effort: pausedRun.effort, mode: 'workspace_write', fast: savedFast,
        text: 'Tiếp tục công việc đang dở từ checkpoint của lượt tạm dừng. Kiểm tra các thay đổi đã lưu trên làn trước khi làm tiếp.',
      }, signal });
      signal.throwIfAborted();
      if (!isRecord(result) || result.taskId !== taskId || !isNonemptyText(result.runId)) {
        throw new Error('Máy chủ chưa xác nhận lượt tiếp tục.');
      }
      pendingResume.current = null;
      acknowledgeRun(result);
      setRefreshVersion((version) => version + 1);
    }).finally(() => setResuming(false));
  }

  /** Yêu cầu preview từ máy chủ trước khi cho phép sửa hoặc quay lại tin đã gửi. */
  function previewRewind(messageId: string, originalText: string | null) {
    if (!projectId || !taskId || updatingHistory) return;
    void perform(async (signal) => {
      const result = await client.request('/api/chat/rewind/preview', { body: { projectId, taskId, targetMessageId: messageId }, signal });
      if (!isRecord(result) || !isNonemptyText(result.previewId)) throw new Error('Máy chủ chưa trả bản xem trước.');
      setRewind({ previewId: result.previewId, files: rewindFilePaths(result.fileResults),
        originalText, canRestoreFiles: result.filesRestoreAvailable === true });
      setReplacement(originalText ?? '');
      setRestoreFiles(false);
    });
  }

  const orderedMessages = [...conversation.messages.values()].sort((left, right) =>
    (left.sequenceNumber ?? Number.MAX_SAFE_INTEGER) - (right.sequenceNumber ?? Number.MAX_SAFE_INTEGER));
  const waitingDependencyLanes = lanes.filter((lane) =>
    lane.status === 'WAIT_DEPENDENCY' || lane.dependencyStatus === 'WAIT_DEPENDENCY');
  return <section className="chat-session" aria-label="Chat">
    <ChatComposer client={client} projectId={projectId} projectLabel={projectLabel} models={models} profiles={profiles} lanes={lanes} policy={policy} preferredModel={preferredModel}
      fast={fast} onFastChange={onFastChange}
      activeRun={Boolean(currentRunId)} runningModel={activeRun?.model && activeRun.effort ? `${activeRun.model} · ${activeRun.effort}` : null}
      contextUsage={activeRun?.contextUsage}
      canCompact={Boolean(taskId && !currentRunId && !updatingHistory && !conversation.uncertainRewind)}
      onSend={send} onOptions={(options) => { currentOptions.current = options; }}
      onVoiceDraft={() => setVoiceDraftOpen(true)}
      onOpenAccounts={onOpenAccounts} onCompact={() => { void compact(); }} onStop={() => {
        if (!projectId || !taskId || !currentRunId) return;
        void perform(async (signal) => {
          await client.request('/api/chat/stop', { body: { projectId, taskId, runId: currentRunId }, signal });
          if (!signal.aborted) setNotice('Máy chủ đã nhận yêu cầu dừng.');
        });
      }}>
      <div className="chat-scroller chat-scroll" data-testid="chat-stream">
        <div className="chat-inner">
          {waitingDependencyLanes.length > 0 && <section className="notice warning" role="status"
            data-testid="lane-wait-dependency-banner" aria-label="Trạng thái chờ phụ thuộc làn">
            <strong>WAIT_DEPENDENCY · {waitingDependencyLanes.length} làn đang chờ điều kiện tiên quyết</strong>
            <ul className="plain-list">
              {waitingDependencyLanes.map((lane) => {
                const prerequisites = [...new Set([
                  ...(lane.waitingOnLaneIds ?? []),
                  ...(lane.missingPrerequisites ?? []),
                ])];
                return <li key={lane.laneId}>
                  <span>{lane.laneId}</span>
                  {lane.role && <span> ({lane.role})</span>}
                  <span> — Chưa hoàn tất, đang chờ: </span>
                  <strong>{prerequisites.length > 0 ? prerequisites.join(', ') : 'làn hoặc hợp đồng tiên quyết chưa tích hợp'}</strong>
                </li>;
              })}
            </ul>
          </section>}
          {!orderedMessages.length && <header className="chat-intro">
            <h2>{projectId ? 'Bắt đầu hội thoại' : 'Mở dự án để bắt đầu chat.'}</h2>
            <p className="muted small">{projectId ? 'Giao việc cho Orchestrator hoặc mở một phiên trong lịch sử chat.' : 'Chọn Mở dự án trong thanh Workspace.'}</p>
          </header>}
          {orderedMessages.map((message) => {
            if (message.role === 'ASSISTANT') return <OrchestratorResponse key={message.messageId}
              messageId={message.messageId} text={message.text}
              collapsed={conversation.collapsedMessages.has(message.messageId)}
              onToggle={toggleMessage} onOpenFileLink={openFileLink} />;
            const directive = message.source === 'CHAT_TURN'
              ? /^\[orchestrator mode=([^\s]+) model=([^\s]*) effort=([^\s]+) fast=(on|off)\]\n/u.exec(message.text)
              : null;
            const text = directive ? message.text.slice(directive[0].length) : message.text;
            const directiveLabel = directive ? `${directive.slice(1, 4).join(' · ')} · fast=${directive[4]}` : null;
            return <OwnerMessage
              key={message.messageId}
              messageId={message.messageId}
              text={text}
              directiveLabel={directiveLabel}
              collapsed={conversation.collapsedMessages.has(message.messageId)}
              onToggle={toggleMessage}
              attachments={message.attachments}
              client={client}
              projectId={projectId}
              taskId={taskId}
              canRewind={!currentRunId && !updatingHistory && !conversation.uncertainRewind}
              onEdit={(targetMessageId, originalText) => previewRewind(targetMessageId, originalText)}
              onRewind={(targetMessageId) => previewRewind(targetMessageId, null)}
            />;
          })}
          <ExecutionTimeline runs={conversation.runs} activitiesByRunId={conversation.activitiesByRunId} />
          {errorMessage && <p role="alert">{errorMessage}</p>}
          {notice && <p role="status">{notice}</p>}
          {conversation.uncertainRewind && <p role="alert">Khôi phục tệp đang cần đối soát an toàn (UNCERTAIN).</p>}
          {pausedRun && !currentRunId && <button type="button" disabled={resuming} onClick={resumePausedRun}>Tiếp tục lượt tạm dừng</button>}
        </div>
      </div>
    </ChatComposer>
    {voiceDraftOpen && <dialog open className="desktop-dialog" aria-label="Bản nháp giọng nói">
      <h2>Bản nháp giọng nói</h2>
      <VoiceDraftForm client={client} projectPath={projectPath} microphoneTestIdentifier="chat-voice-microphone" onSaved={() => {
        setVoiceDraftOpen(false); setNotice('Đã lưu bản nháp. Mở Phê duyệt để xác nhận.');
        void onWorkspaceRefresh().catch((error: unknown) => setErrorMessage(describeRequestError(error)));
      }} />
      <button type="button" onClick={() => setVoiceDraftOpen(false)}>Đóng</button>
    </dialog>}
    {rewind && taskId && projectId && <dialog open className="desktop-dialog" data-testid="chat-rewind-dialog" aria-label="Xem trước quay lại hội thoại">
      <h2>Quay lại hội thoại</h2>
      <ul data-testid="rewind-file-list">{rewind.files.length ? rewind.files.map((path) => <li key={path}>{path}</li>) :
        <li>Không có tệp bị ảnh hưởng.</li>}</ul>
      <label><input type="checkbox" checked={restoreFiles} disabled={!rewind.canRestoreFiles}
        onChange={(event) => setRestoreFiles(event.currentTarget.checked)} /> Khôi phục các tệp đủ điều kiện</label>
      {rewind.originalText !== null && <label>Nội dung thay thế <textarea value={replacement}
        onChange={(event) => setReplacement(event.currentTarget.value)} /></label>}
      <div className="action-row">
        <button type="button" disabled={confirmingRewind} onClick={() => setRewind(null)}>Đóng</button>
        <button type="button" disabled={confirmingRewind} onClick={() => {
          setConfirmingRewind(true);
          void perform(async (signal) => {
            const replacementOptions = currentOptions.current;
            if (rewind.originalText !== null && !replacementOptions) throw new Error('Chọn cấu hình lượt thay thế trước khi sửa.');
            const result = await client.request('/api/chat/rewind/confirm', { body: {
              projectId, taskId, previewId: rewind.previewId, requestId: createRequestIdentifier(), restoreFiles,
              ...(rewind.originalText !== null ? { replacementText: replacement, replacementOptions } : {}),
            }, signal });
            if (!signal.aborted) {
              setRewind(null);
              const fileResults = isRecord(result) && isList(result.fileResults, isRecord) ? result.fileResults : [];
              const kept = rewindFilePaths(fileResults.filter((file) => file.status === 'SKIPPED_OWNER_MODIFIED'));
              if (kept.length) setNotice('Giữ các tệp bạn đã sửa: ' + kept.join(', '));
            }
          }).finally(() => setConfirmingRewind(false));
        }}>Xác nhận</button>
      </div>
    </dialog>}
  </section>;
}

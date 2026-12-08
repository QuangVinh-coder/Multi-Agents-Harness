/** Lưu, chạy và dừng lượt chat sau khi runtime đã xác thực project và profile. */
import { createHash, randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { advertisesAntigravityStreamOutput, buildAntigravityWindowsSubsystemChatLaunch } from '../../core/antigravity_windows_subsystem_transport.mjs';
import { createAntigravityStreamJsonParser, createCodexJsonLineParser, sanitizeCliActivityDetail } from '../../core/cli_activity_parser.mjs';
import { createFileSystemError } from '../../core/safe_file_system_operation.mjs';
import { applyAntigravityWindowsSubsystemModelArguments } from './account_capability_coordinator.mjs';
import { appendChatMessageDelta, finalizeChatMessageBody, prepareChatMessageDeltaText,
  splitChatMessageDeltaText } from './chat_message_deltas.mjs';
import { publishFinalAssistantChatMessage } from './event_stream.mjs';

const ACTIVE_RUN_STATES = Object.freeze(['PENDING', 'WAITING_USAGE', 'RUNNING', 'STOPPING', 'STOP_UNVERIFIED']);
const TERMINAL_RUN_STATES = new Set(['COMPLETED', 'FAILED', 'STOPPED', 'PAUSED_QUOTA', 'INTERRUPTED']);
const MAXIMUM_PROVIDER_STDERR_BYTES = 64 * 1024;
const MAXIMUM_CAPABILITY_HELP_BYTES = 32 * 1024;
const maximumRetainedActivities = 24;
const nativeChatCapabilityCaches = new WeakMap();
const CAPABILITY_DISCOVERY_TIMEOUT_MS = 1500;
const ANTIGRAVITY_CHAT_OPTIONS = Object.freeze([
  '--app-data-dir', '--mode', '--sandbox', '--disable-slash-commands', '--model', '--input-format', '--print',
]);
const PROVIDER_QUOTA_MARKERS = Object.freeze([
  /\bRESOURCE_EXHAUSTED\b/i,
  /\busage_limit_exceeded\b/i,
  /\brate_limit_error\b/i,
  /\bTOO_MANY_REQUESTS\b/i,
  /\bHTTP(?:\s+status)?\s*[:=]?\s*429\b/i,
  /\b429\b[^\r\n]{0,160}\b(?:quota|rate\s+limit|usage\s+limit|too many requests)\b/i,
  /\b(?:quota|rate\s+limit)\b[^\r\n]{0,160}\b429\b/i,
  /\b(?:you(?:'|’)ve|you have) (?:hit|reached) your (?:usage|rate) limit\b/i,
  /\b(?:you have )?(?:exceeded|exhausted) your (?:current )?quota\b/i,
  /\bquota (?:has been |was )?(?:exceeded|exhausted)\b/i,
]);

/** Nhận diện thông báo hết quota trong luồng lỗi hoặc sự kiện lỗi của CLI. */
function hasProviderQuotaMarker(errorText, provider) {
  return ['codex', 'antigravity', 'claude'].includes(provider) &&
    PROVIDER_QUOTA_MARKERS.some((marker) => marker.test(errorText));
}

/** Kiểm tra help có nêu đúng option và giá trị cần dùng cho chế độ đọc AGY hay không. */
function advertisesOption(helpText, option) {
  const escapedOption = option.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^\\w-])${escapedOption}(?=$|[^\\w-])`, 'im').test(helpText);
}

/** Yêu cầu mỗi giá trị an toàn xuất hiện gần phần mô tả của option tương ứng. */
function advertisesOptionValue(helpText, option, value) {
  const helpLines = helpText.split(/\r?\n/);
  return helpLines.some((line, lineIndex) => {
    if (!advertisesOption(line, option)) return false;
    return helpLines.slice(lineIndex, lineIndex + 4).join(' ').toLowerCase().includes(value.toLowerCase());
  });
}

/** Dò capability bằng help giới hạn thời gian, không gửi stdin hay khởi chạy nội dung chat. */
export function discoverAntigravityChatCapabilities({ executablePath, workingDirectory, environment,
  requireEffortFlag = true, spawnSyncProcess = spawnSync } = {}) {
  if (typeof executablePath !== 'string' || executablePath.length === 0 ||
    typeof workingDirectory !== 'string' || workingDirectory.length === 0 ||
    !environment || typeof environment !== 'object' || typeof spawnSyncProcess !== 'function') {
    return { supported: false };
  }
  let capabilityCache = nativeChatCapabilityCaches.get(spawnSyncProcess);
  if (!capabilityCache) {
    capabilityCache = new Map();
    nativeChatCapabilityCaches.set(spawnSyncProcess, capabilityCache);
  }
  const capabilityKey = JSON.stringify([executablePath, requireEffortFlag]);
  const cached = capabilityCache.get(capabilityKey);
  if (cached?.expiresAt > Date.now()) return cached.capability;
  let result;
  try {
    result = spawnSyncProcess(executablePath, ['--help'], {
      cwd: workingDirectory,
      env: environment,
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
      timeout: CAPABILITY_DISCOVERY_TIMEOUT_MS,
      maxBuffer: MAXIMUM_CAPABILITY_HELP_BYTES * 2,
    });
  } catch {
    return { supported: false };
  }
  if (result?.error || result?.signal || result?.status !== 0) return { supported: false };
  const outputParts = [result.stdout, result.stderr].map((part) => Buffer.isBuffer(part)
    ? part : Buffer.from(typeof part === 'string' ? part : '', 'utf8'));
  if (outputParts.some((part) => part.length > MAXIMUM_CAPABILITY_HELP_BYTES)) return { supported: false };
  const helpText = Buffer.concat(outputParts).toString('utf8');
  const hasRequiredOptions = ANTIGRAVITY_CHAT_OPTIONS.every((option) => advertisesOption(helpText, option)) &&
    (!requireEffortFlag || advertisesOption(helpText, '--effort'));
  const hasReadOnlyModes = advertisesOptionValue(helpText, '--mode', 'plan') &&
    advertisesOptionValue(helpText, '--input-format', 'text');
  const capability = { supported: hasRequiredOptions && hasReadOnlyModes,
    outputFormat: advertisesAntigravityStreamOutput(helpText) ? 'stream-json' : 'text' };
  if (capabilityCache.size >= 32) capabilityCache.delete(capabilityCache.keys().next().value);
  capabilityCache.set(capabilityKey, { capability, expiresAt: Date.now() + 60_000 });
  return capability;
}

/** Chọn cú pháp model đã xác minh trước khi hỏi CLI WSL về kiểu truyền effort bằng cờ riêng. */
export async function prepareAntigravityWindowsSubsystemChatLaunch({ transport, processOptions, runId,
  projectRoot, validatedSlot, workspaceWrite = false, accessLevel = 'safe', assertProbeStopped }) {
  const { model, effort, antigravityRawVariant } = validatedSlot;
  const capability = await transport.discoverChatCapabilities({ ...processOptions, requireEffortFlag: !antigravityRawVariant });
  assertProbeStopped();
  if (!(capability?.supported === true || (Boolean(antigravityRawVariant) && capability?.supportedWithoutEffort === true))) {
    throw createFileSystemError('ERR_CHAT_PRODUCTION_PROVIDER_UNSUPPORTED');
  }
  const directory = await transport.resolveLinuxWorkingDirectory(processOptions, projectRoot);
  assertProbeStopped();
  if (typeof directory?.value !== 'string') throw createFileSystemError('ERR_CHAT_PRODUCTION_PROVIDER_UNSUPPORTED');
  const launch = buildAntigravityWindowsSubsystemChatLaunch(transport.registration,
    { runId, linuxWorkingDirectory: directory.value, model, effort, workspaceWrite, accessLevel,
      outputFormat: capability.outputFormat ?? 'text' });
  return { ...launch, commandArguments: applyAntigravityWindowsSubsystemModelArguments(
    launch.commandArguments, model, effort, antigravityRawVariant) };
}

/** Tạo runner chat có giao dịch SQLite và executor fixture để không gọi CLI thật trong kiểm chứng. */
export function createChatStreamRunner({ database, withTransaction, authorizeChatRequest, createTaskInTransaction,
  validateChatInput, executeChatRun, publishChatEvent, scheduleChatUsageWait, getCurrentTime = Date.now, stopConfirmationTimeoutMs = 2000,
  captureCheckpointAuthority, revalidateBeforeExecution,
  drainTimeoutMs = 5000 }) {
  if (!database || typeof withTransaction !== 'function' || typeof authorizeChatRequest !== 'function' ||
    typeof createTaskInTransaction !== 'function' || typeof validateChatInput !== 'function' ||
    typeof publishChatEvent !== 'function' || !Number.isSafeInteger(stopConfirmationTimeoutMs) || stopConfirmationTimeoutMs < 1 ||
    !Number.isSafeInteger(drainTimeoutMs) || drainTimeoutMs < 1) {
    throw createFileSystemError('ERR_CHAT_RUNNER_INVALID_OPTIONS');
  }
  const activeExecutions = new Map();

  /** Đọc số liệu ngữ cảnh thật của lượt đang chạy để snapshot và SSE dùng cùng nguồn. */
  function readContextUsage(runId) {
    return activeExecutions.get(runId)?.contextUsage;
  }

  /** Gắn lựa chọn đã commit cho mọi trạng thái, kể cả dừng trước khi spawn hoặc phục hồi lúc khởi động. */
  function publishRunStatus(projectId, data) {
    const selection = database.prepare('SELECT model, effort, provider, started_at FROM chat_runs WHERE run_id = ?').get(data.runId);
    const contextUsage = readContextUsage(data.runId);
    const { started_at: startedAtUtc, ...executionSelection } = selection ?? {};
    publishChatEvent({ projectId, type: 'chat-run', data: { ...data, ...executionSelection,
      ...(startedAtUtc ? { startedAtUtc } : {}),
      ...(contextUsage ? { contextUsage } : {}) } });
  }

  /** Giữ tối đa 24 bước trên lượt hiện hành để phát lại khi người dùng vừa mở SSE. */
  function publishActivity(execution, { phase, label, detail }) {
    if (activeExecutions.get(execution.runId) !== execution || execution.closeTimedOut ||
      execution.controller.signal.aborted || typeof label !== 'string' ||
      !['PREPARING', 'THINKING', 'READING_FILE', 'RUNNING_COMMAND', 'WRITING_FILE', 'COMPOSING', 'ROTATING'].includes(phase)) return;
    const safeDetail = sanitizeCliActivityDetail(detail);
    const data = { taskId: execution.taskId, runId: execution.runId, sequence: ++execution.activitySequence,
      phase, label, ...(safeDetail ? { detail: safeDetail } : {}), startedAtUtc: execution.startedAtUtc,
      timestampUtc: new Date(getCurrentTime()).toISOString() };
    execution.recentActivities.push(data);
    if (execution.recentActivities.length > maximumRetainedActivities) execution.recentActivities.shift();
    publishChatEvent({ projectId: execution.projectId, type: 'chat-activity', data });
  }

  /** Lấy các bước từ đúng task đang chạy để mở lại Timeline giữa lượt. */
  function readRecentActivities(projectId, taskId) {
    return [...activeExecutions.values()].filter((execution) =>
      execution.projectId === projectId && execution.taskId === taskId).flatMap((execution) => execution.recentActivities);
  }

  /** Chỉ ghi số liệu có đơn vị token rõ ràng từ executor và phát ngay cả khi lượt đang đợi đầu ra. */
  function updateContextUsage(execution, value, status) {
    if (!value || !Number.isSafeInteger(value.usedTokens) || value.usedTokens < 0 ||
      !Number.isSafeInteger(value.maximumTokens) || value.maximumTokens <= 0 ||
      typeof value.source !== 'string' || !value.source.trim() || execution.closeTimedOut ||
      activeExecutions.get(execution.runId) !== execution) return;
    execution.contextUsage = { usedTokens: value.usedTokens, maximumTokens: value.maximumTokens, source: value.source.trim() };
    if (status) publishRunStatus(execution.projectId, { taskId: execution.taskId, runId: execution.runId, status });
  }
  let closing = false;

  /** Băm payload chuẩn hóa để nhận diện lần gửi trùng giữa các retry. */
  function digestRequest(input) {
    const normalizedPayload = {
      projectId: input.projectId,
      taskId: input.taskId ?? null,
      requestId: input.requestId,
      ...(input.sourceRunId ? { sourceRunId: input.sourceRunId } : {}),
      text: input.text,
      title: input.title ?? null,
      mode: input.mode,
      ...(input.accessLevel !== undefined ? { accessLevel: input.accessLevel } : {}),
      model: input.model,
      effort: input.effort,
      fast: input.fast,
      profileId: input.profileId,
      laneId: input.laneId ?? null,
      attachmentIds: input.attachmentIds ?? [],
      fileRefs: input.fileRefs ?? [],
    };
    return createHash('sha256').update(JSON.stringify(normalizedPayload)).digest('hex');
  }

  /** Chỉ giữ trường chat đã duyệt để lần kiểm quota sau khởi động lại có thể dựng lại yêu cầu. */
  function normalizeWaitingChatInput(input) {
    return {
      projectId: input.projectId,
      taskId: input.taskId ?? null,
      requestId: input.requestId,
      sourceRunId: input.sourceRunId ?? null,
      text: input.text,
      title: input.title ?? null,
      mode: input.mode,
      ...(input.accessLevel !== undefined ? { accessLevel: input.accessLevel } : {}),
      model: input.model,
      effort: input.effort,
      fast: input.fast,
      profileId: input.profileId,
      laneId: input.laneId ?? null,
      attachmentIds: input.attachmentIds ?? [],
      fileRefs: input.fileRefs ?? [],
    };
  }

  /** Tạo tin USER ở vị trí tiếp theo trong phiên chat gắn với task. */
  function insertUserMessage({ projectId, taskId, runId, text, createdAt }) {
    const { next_sequence_number: sequenceNumber } = database.prepare(`
      SELECT COALESCE(MAX(sequence_number), -1) + 1 AS next_sequence_number
      FROM chat_messages WHERE project_id = ? AND task_id = ? AND session_id = ?
    `).get(projectId, taskId, taskId);
    const messageId = randomUUID();
    database.prepare(`
      INSERT INTO chat_messages (message_id, project_id, task_id, session_id, run_id,
        sequence_number, role, body_text, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 'USER', ?, ?)
    `).run(messageId, projectId, taskId, taskId, runId, sequenceNumber, text, createdAt);
    return { messageId, sequenceNumber };
  }

  /** Tăng revision ngay trong giao dịch nhận tin gửi mới, để preview cũ không thể áp dụng lại. */
  function advanceChatConversationRevision({ projectId, taskId, updatedAt }) {
    database.prepare(`
      INSERT INTO chat_conversations (project_id, task_id, session_id, revision, updated_at)
      VALUES (?, ?, ?, 1, ?)
      ON CONFLICT(project_id, task_id, session_id) DO UPDATE SET
        revision = chat_conversations.revision + 1,
        updated_at = excluded.updated_at
    `).run(projectId, taskId, taskId, updatedAt);
  }

  /** Gắn mọi ảnh chờ vào tin USER trong cùng giao dịch tạo run và message. */
  function linkChatAttachmentsToUserMessage({ attachmentIds, messageId, projectId, taskId }) {
    if (!attachmentIds?.length) return;
    const updateAttachment = database.prepare(`
      UPDATE chat_attachments SET message_id = ?
      WHERE attachment_id = ? AND project_id = ? AND task_id = ? AND message_id IS NULL
    `);
    // Mỗi cập nhật phải gắn đúng một ảnh chờ trong cùng project/task, nếu không giao dịch sẽ rollback.
    for (const attachmentId of attachmentIds) {
      const result = updateAttachment.run(messageId, attachmentId.toLowerCase(), projectId, taskId);
      if (result.changes !== 1) throw createFileSystemError('ERR_INVALID_CHAT_ATTACHMENT_REFERENCE');
    }
  }

  /** Cập nhật bộ đếm và gửi delta cho đúng phiên sau khi SQLite đã xác nhận ghi. */
  function publishCommittedDelta(execution, delta) {
    execution.lastDeltaSequence = delta.sequence;
    execution.nextOffset = delta.offset + delta.deltaText.length;
    execution.outputParts.push(delta.deltaText);
    publishChatEvent({ projectId: execution.projectId, type: 'chat-delta', data: delta });
  }

  /** Chuẩn bị delta tại vị trí đã commit tiếp theo. Hàm này được gọi trong giao dịch ghi. */
  function writeAssistantDelta(execution, text, timestampUtc) {
    return appendChatMessageDelta(database, execution, {
      sequence: execution.lastDeltaSequence + 1, offset: execution.nextOffset, deltaText: text, timestampUtc,
    });
  }

  /** Lưu phần đầu ra mới, giữ surrogate bị cắt để ghép với callback kế tiếp. */
  function appendAssistantOutput(execution, outputChunk) {
    if (execution.closeTimedOut) return;
    if (typeof outputChunk !== 'string' || outputChunk.length === 0) return;
    const prepared = prepareChatMessageDeltaText(execution.pendingHighSurrogate, outputChunk);
    const timestampUtc = new Date(getCurrentTime()).toISOString();
    // Ghi từng phần vừa ngân sách frame; dừng ngay nếu lượt đã mất quyền nhận đầu ra.
    for (const text of splitChatMessageDeltaText(prepared.text)) {
      const delta = withTransaction(() => writeAssistantDelta(execution, text, timestampUtc));
      if (!delta) return;
      execution.pendingHighSurrogate = '';
      publishCommittedDelta(execution, delta);
    }
    execution.pendingHighSurrogate = prepared.pendingHighSurrogate;
  }

  /** Chốt phần Unicode còn chờ và dựng tin cuối trong giao dịch đang đổi trạng thái lượt. */
  function materializeAssistantOutput(execution, timestampUtc) {
    // Khi kết thúc chỉ còn high surrogate lẻ, dùng ký tự thay thế UTF-8 đúng như các đoạn trước.
    const trailingDelta = execution.pendingHighSurrogate ? writeAssistantDelta(execution, '\uFFFD', timestampUtc) : null;
    const message = finalizeChatMessageBody(database, execution);
    return { trailingDelta, message };
  }

  /** Phát phần còn chờ trước tin cuối để thứ tự delta trên SSE khớp với journal. */
  function publishFinalAssistantOutput(execution, { trailingDelta, message }, status) {
    if (trailingDelta) {
      execution.pendingHighSurrogate = '';
      publishCommittedDelta(execution, trailingDelta);
    }
    publishFinalAssistantChatMessage(publishChatEvent, execution.projectId, message, status);
  }

  /** Chốt trạng thái khi executor trả kết quả hoặc đã xác nhận dừng sau Hủy. */
  function finishRun(execution, status, errorCode = null) {
    const finishedAt = new Date(getCurrentTime()).toISOString();
    const result = withTransaction(() => {
      const run = database.prepare('SELECT status FROM chat_runs WHERE run_id = ?').get(execution.runId);
      if (!run || run.status === 'STOP_UNVERIFIED' || TERMINAL_RUN_STATES.has(run.status)) return null;
      const finalStatus = run.status === 'STOPPING' && !execution.nativeChatTransport ? 'STOPPED' : status;
      const output = materializeAssistantOutput(execution, finishedAt);
      database.prepare('UPDATE chat_runs SET status = ?, updated_at = ?, finished_at = ? WHERE run_id = ?')
        .run(finalStatus, finishedAt, finishedAt, execution.runId);
      database.prepare(`
        UPDATE chat_usage_waits SET state = ?, next_check_at_utc = ?, updated_at = ?
        WHERE run_id = ? AND state = 'STARTED'
      `).run(finalStatus === 'PAUSED_QUOTA' ? 'MID_RUN_PAUSED' : 'COMPLETED', finishedAt, finishedAt, execution.runId);
      return { finalStatus, output };
    });
    if (execution.stopTimer) clearTimeout(execution.stopTimer);
    if (!result) return null;
    publishFinalAssistantOutput(execution, result.output, result.finalStatus);
    publishRunStatus(execution.projectId, {
      taskId: execution.taskId, runId: execution.runId, status: result.finalStatus,
      messageId: execution.assistantMessageId, sequenceNumber: execution.assistantSequenceNumber,
      ...(result.finalStatus === 'PAUSED_QUOTA' && execution.providerCheckpoint
        ? { providerCheckpoint: execution.providerCheckpoint } : {}),
      ...(errorCode ? { error: errorCode } : {}),
    });
    return result.finalStatus;
  }

  /** Giữ checkpoint Codex từ envelope gốc để tương thích với file_change và thread_id hiện hành. */
  function persistCodexCheckpoint(execution, event) {
    if (!event || typeof event !== 'object') return;
    const checkpoint = execution.providerCheckpoint ?? {
      provider: 'codex', threadId: null, completedFileChangePaths: [],
    };
    if (event.type === 'thread.started' && typeof event.thread_id === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(event.thread_id)) {
      checkpoint.threadId = event.thread_id;
    }
    if (event.type === 'item.completed' && event.item?.type === 'file_change' &&
      (event.item.status === 'completed' || event.item.status === undefined) && Array.isArray(event.item.changes)) {
      // Chỉ giữ đường dẫn tương đối đã hoàn tất để về sau đối chiếu với snapshot của workspace cô lập.
      for (const change of event.item.changes) {
        const relativePath = change?.path;
        if (typeof relativePath !== 'string' || relativePath.length === 0 || relativePath.length > 1024 ||
          relativePath.startsWith('/') || relativePath.includes('\\') || /[\u0000-\u001f\u007f]/.test(relativePath) ||
          relativePath.split('/').some((part) => part === '' || part === '.' || part === '..')) continue;
        if (!checkpoint.completedFileChangePaths.includes(relativePath)) checkpoint.completedFileChangePaths.push(relativePath);
      }
    }
    if (!checkpoint.threadId && checkpoint.completedFileChangePaths.length === 0) return;
    persistProviderCheckpoint(execution, checkpoint);
  }

  /** Lưu conversation AGY đã nhận, còn danh sách tệp ghi được đối chiếu từ hậu ảnh của lane. */
  function persistAntigravityCheckpoint(execution, { conversationId }) {
    if (typeof conversationId !== 'string' || !/^[a-z0-9-]{1,128}$/iu.test(conversationId) ||
      execution.providerCheckpoint?.conversationId === conversationId) return;
    persistProviderCheckpoint(execution, { provider: 'antigravity', conversationId });
  }

  /** Cập nhật checkpoint trong envelope hiện hành, giữ quyền phiên và yêu cầu đã lưu. */
  function persistProviderCheckpoint(execution, checkpoint) {
    if (execution.closeTimedOut) return;
    execution.providerCheckpoint = checkpoint;
    withTransaction(() => {
      const row = database.prepare(`
        SELECT chat_input_json FROM chat_usage_waits WHERE run_id = ? AND state = 'STARTED'
      `).get(execution.runId);
      if (!row) return;
      let savedInput;
      try { savedInput = JSON.parse(row.chat_input_json); } catch { return; }
      if (!savedInput || typeof savedInput !== 'object' || Array.isArray(savedInput)) return;
      const envelope = Object.hasOwn(savedInput, 'chatInput')
        ? savedInput : { chatInput: savedInput, providerCheckpoint: null };
      envelope.providerCheckpoint = checkpoint;
      database.prepare(`
        UPDATE chat_usage_waits SET chat_input_json = ?, updated_at = ?
        WHERE run_id = ? AND state = 'STARTED'
      `).run(JSON.stringify(envelope), new Date(getCurrentTime()).toISOString(), execution.runId);
    });
  }

  /** Ghi STOP_UNVERIFIED nếu executor không xác nhận dừng trong thời hạn đối soát. */
  function markStopUnverified(execution) {
    const updatedAt = new Date(getCurrentTime()).toISOString();
    const output = withTransaction(() => {
      const run = database.prepare('SELECT status FROM chat_runs WHERE run_id = ?').get(execution.runId);
      if (run?.status !== 'STOPPING') return null;
      const finalOutput = materializeAssistantOutput(execution, updatedAt);
      database.prepare(`
        UPDATE chat_runs SET status = 'STOP_UNVERIFIED', updated_at = ?
        WHERE run_id = ? AND status = 'STOPPING'
      `).run(updatedAt, execution.runId);
      return finalOutput;
    });
    if (!output) return;
    publishFinalAssistantOutput(execution, output, 'STOP_UNVERIFIED');
    publishRunStatus(execution.projectId, {
      taskId: execution.taskId, runId: execution.runId, status: 'STOP_UNVERIFIED',
    });
  }

  /** Chuyển PENDING sang RUNNING, lưu từng phần đầu ra và giữ phần đã có khi Hủy. */
  async function runReservedChat(execution, validatedInput) {
    const startedAt = new Date(getCurrentTime()).toISOString();
    const started = withTransaction(() => {
      const result = database.prepare(`
        UPDATE chat_runs SET status = 'RUNNING', started_at = ?, updated_at = ?
        WHERE run_id = ? AND status = 'PENDING'
      `).run(startedAt, startedAt, execution.runId);
      if (result.changes === 1) {
        database.prepare(`
          UPDATE chat_usage_waits SET state = 'STARTED', updated_at = ?
          WHERE run_id = ? AND state = 'DISPATCHED'
        `).run(startedAt, execution.runId);
      }
      return result.changes === 1;
    });
    if (!started) {
      const status = database.prepare('SELECT status FROM chat_runs WHERE run_id = ?').get(execution.runId)?.status;
      if (status === 'STOPPING') finishRun(execution, 'STOPPED');
      return;
    }
    execution.startedAtUtc = startedAt;
    publishRunStatus(execution.projectId, {
      taskId: execution.taskId, runId: execution.runId, status: 'RUNNING',
    });
    const isNativeChat = Boolean(validatedInput.nativeChatTransport);
    try {
      if (execution.controller.signal.aborted) return finishRun(execution, 'STOPPED');
      publishActivity(execution, { phase: 'PREPARING', label: 'Đang chuẩn bị' });
      const runInput = { ...validatedInput, taskId: execution.taskId, runId: execution.runId,
        projectId: execution.projectId, userMessageId: execution.userMessageId,
        cwd: execution.projectRoot, signal: execution.controller.signal,
        onOutput: (chunk) => appendAssistantOutput(execution, chunk),
        onActivity: (activity) => publishActivity(execution, activity),
        onContextUsage: (contextUsage) => {
          if (!execution.controller.signal.aborted) updateContextUsage(execution, contextUsage, 'RUNNING');
        } };
      if (execution.provider === 'codex') {
        runInput.onProviderEvent = (event) => persistCodexCheckpoint(execution, event);
      }
      if (execution.provider === 'antigravity') {
        runInput.onCheckpoint = (checkpoint) => persistAntigravityCheckpoint(execution, checkpoint);
      }
      revalidateBeforeExecution?.(runInput);
      const result = await executeChatRun(runInput);
      if (execution.closeTimedOut) return;
      updateContextUsage(execution, result?.contextUsage);
      if (isNativeChat) {
        const verifiedOutcome = result?.processExited === true && result.outputDrained === true &&
          Number.isInteger(result.exitCode) && typeof result.stopConfirmed === 'boolean';
        if (!verifiedOutcome) {
          if (execution.controller.signal.aborted) markStopUnverified(execution);
          else finishRun(execution, 'FAILED', 'ERR_CHAT_NATIVE_OUTCOME_UNVERIFIED');
        } else if (result.exitCode === 130 && result.stopConfirmed === true) finishRun(execution, 'STOPPED');
        else if (result.exitCode === 0 && result.stopConfirmed === false &&
          (result.noOutputDiagnostic === 'ERR_CHAT_PROVIDER_NO_OUTPUT' ||
            !execution.outputParts.some((part) => /\S/u.test(part)) && !execution.pendingHighSurrogate)) {
          finishRun(execution, 'FAILED', 'ERR_CHAT_PROVIDER_NO_OUTPUT');
        }
        else if (result.exitCode === 0 && result.stopConfirmed === false) finishRun(execution, 'COMPLETED');
        else if (result.quotaFailure === 'PROVIDER_QUOTA' && !execution.controller.signal.aborted) {
          finishRun(execution, 'PAUSED_QUOTA', 'ERR_CHAT_PROVIDER_QUOTA');
        }
        else if (execution.controller.signal.aborted) markStopUnverified(execution);
        else finishRun(execution, 'FAILED');
        return;
      }
      const finalText = typeof result === 'string' ? result : result?.text;
      if (typeof finalText === 'string') {
        const streamedText = execution.outputParts.join('') + execution.pendingHighSurrogate;
        // Provider có thể trả lại toàn văn. Chỉ nối hậu tố nếu văn bản đã nhận khớp đầu kết quả.
        if (finalText.startsWith(streamedText)) appendAssistantOutput(execution, finalText.slice(streamedText.length));
      }
      finishRun(execution, 'COMPLETED');
    } catch (error) {
      if (execution.closeTimedOut) return;
      if (isNativeChat && execution.controller.signal.aborted) markStopUnverified(execution);
      else {
        const isInvalidMediaReference = ['ERR_INVALID_CHAT_ATTACHMENT_REFERENCE', 'ERR_INVALID_CHAT_FILE_REFERENCE']
          .includes(error?.code);
        finishRun(execution, execution.controller.signal.aborted ? 'STOPPED' : 'FAILED',
          isNativeChat && isInvalidMediaReference ? error.code : null);
      }
    } finally {
      // Hủy timer kể cả khi lượt kết thúc với trạng thái chưa xác minh để timer không dùng SQLite đã đóng.
      if (execution.stopTimer) clearTimeout(execution.stopTimer);
      activeExecutions.delete(execution.runId);
    }
  }

  /**
   * Đặt trước run và tin USER trong giao dịch của bên gọi.
   *
   * validateOnly=true chỉ kiểm tra dữ liệu và quyền của lượt gửi; hàm không tăng revision,
   * tạo run, lưu tin nhắn hay gắn tệp đính kèm. Rewind dùng bước này trước khi khôi phục tệp.
   *
   * @param {string} token Bearer đã đăng nhập cần xác thực.
   * @param {object} input Nội dung và lựa chọn của lượt chat cần kiểm tra hoặc đặt trước.
   * @param {object} [options] Điều khiển việc đặt trước run.
   * @param {boolean} [options.advanceRevision=true] Có tăng revision khi thật sự tạo run hay không.
   * @param {boolean} [options.validateOnly=false] Chỉ kiểm tra, không ghi dữ liệu vào SQLite.
   * @param {object|null} [options.interruptedContext=null] Context project/task đã xác minh khi khởi động lại; khi có giá trị, chỉ lưu run INTERRUPTED và bỏ qua xác thực Bearer.
   * @param {string|null} [options.expectedUserMessageId=null] Tin USER đã xác minh sở hữu ảnh được gửi lại cùng lượt.
   * @returns {object} Kết quả kiểm tra hoặc thông tin run và tin USER đã đặt trước.
   * @throws {Error} Khi giao dịch SQLite hoặc thao tác ghi tin nhắn thất bại.
   */
  function reserveWithinTransaction(token, input, { advanceRevision = true, validateOnly = false,
    interruptedContext = null, expectedUserMessageId = null } = {}) {
    if (closing) return { ok: false, status: 503, error: 'ERR_CHAT_RUNNER_CLOSING' };
    if (typeof executeChatRun !== 'function') return { ok: false, status: 503, error: 'ERR_CHAT_EXECUTOR_UNAVAILABLE' };
    if (validateOnly && !input.taskId) return { ok: false, status: 400, error: 'ERR_INVALID_CHAT_PAYLOAD' };
    const bodyDigest = digestRequest(input);
    const context = interruptedContext ?? authorizeChatRequest(token, input.projectId, input.taskId ?? null);
    const existing = database.prepare('SELECT * FROM chat_runs WHERE project_id = ? AND request_id = ?')
      .get(input.projectId, input.requestId);
    if (existing) {
      if (existing.body_digest !== bodyDigest) return { ok: false, status: 409, error: 'ERR_CHAT_IDEMPOTENCY_CONFLICT' };
      return { ok: true, status: 200, deduplicated: true, taskId: existing.task_id,
        runId: existing.run_id, state: existing.status,
        model: existing.model, effort: existing.effort, provider: existing.provider };
    }
    if (!interruptedContext) validateChatInput(input, context, { discoverProviderCapabilities: false,
      expectedUserMessageId });

    let taskId = input.taskId;
    if (!taskId) {
      const clientRequestId = 'chat-' + createHash('sha256').update(input.projectId + ':' + input.requestId).digest('hex');
      const taskResult = createTaskInTransaction(context.session, { clientRequestId, title: input.title || input.text.slice(0, 80),
        prompt: input.text, taskType: 'UI_ONLY', projectPath: context.projectRoot, activateProject: false });
      if (!taskResult.ok) return taskResult;
      taskId = taskResult.task.taskId;
    }
    const boundContext = interruptedContext ?? authorizeChatRequest(token, input.projectId, taskId);
    const activeRewindIntent = validateOnly ? null : database.prepare(`
      SELECT intent_id FROM chat_rewind_file_intents
      WHERE project_id = ? AND task_id = ? AND session_id = ? AND status IN ('APPLYING', 'UNCERTAIN')
      LIMIT 1
    `).get(input.projectId, taskId, taskId);
    if (activeRewindIntent) return { ok: false, status: 409, error: 'ERR_CHAT_REWIND_INTENT_ACTIVE' };
    const readyInput = interruptedContext ? null : validateChatInput(input, boundContext, {
      discoverProviderCapabilities: true, expectedUserMessageId,
    });
    const reusedAttachmentIds = new Set();
    if (expectedUserMessageId && Array.isArray(input.attachmentIds)) {
      const sourceAttachment = database.prepare(`
        SELECT 1 FROM chat_attachments
        WHERE attachment_id = ? AND project_id = ? AND task_id = ? AND message_id = ?
      `);
      for (const attachmentId of input.attachmentIds) {
        if (sourceAttachment.get(attachmentId.toLowerCase(), input.projectId, taskId, expectedUserMessageId)) {
          reusedAttachmentIds.add(attachmentId.toLowerCase());
        }
      }
    }
    const activeRun = database.prepare(`
      SELECT run_id FROM chat_runs WHERE project_id = ? AND task_id = ? AND session_id = ?
        AND status IN (${ACTIVE_RUN_STATES.map(() => '?').join(', ')}) LIMIT 1
    `).get(input.projectId, taskId, taskId, ...ACTIVE_RUN_STATES);
    if (activeRun) return { ok: false, status: 409, error: 'ERR_CHAT_SESSION_BUSY' };

    // Xác thực lượt gửi mà chưa ghi run, tin nhắn hoặc tệp đính kèm vào SQLite.
    if (validateOnly) {
      return { ok: true, status: 200, deduplicated: false, projectId: input.projectId,
        taskId, validatedInput: readyInput };
    }

    const createdAt = new Date(getCurrentTime()).toISOString();
    if (advanceRevision) advanceChatConversationRevision({ projectId: input.projectId, taskId, updatedAt: createdAt });
    const runId = randomUUID();
    const quotaWait = readyInput?.quotaWait ?? null;
    database.prepare(`
      INSERT INTO chat_runs (run_id, project_id, task_id, session_id, request_id, body_digest,
        status, profile_reference, created_at, updated_at, model, effort, provider)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(runId, input.projectId, taskId, taskId, input.requestId, bodyDigest,
      quotaWait ? 'WAITING_USAGE' : 'PENDING', readyInput?.profileId ?? input.profileId, createdAt, createdAt,
      readyInput?.validatedSlot?.model ?? null, readyInput?.validatedSlot?.effort ?? null, readyInput?.provider ?? null);
    if (interruptedContext) {
      // Lượt thay thế được khôi phục sau khi máy chủ khởi động chỉ lưu vào lịch sử với trạng thái INTERRUPTED.
      database.prepare("UPDATE chat_runs SET status = 'INTERRUPTED', finished_at = ? WHERE run_id = ?").run(createdAt, runId);
    }
    const message = insertUserMessage({ projectId: input.projectId, taskId, runId, text: input.text, createdAt });
    const newPendingAttachmentIds = (input.attachmentIds ?? []).filter((attachmentId) =>
      !reusedAttachmentIds.has(attachmentId.toLowerCase()));
    linkChatAttachmentsToUserMessage({ attachmentIds: newPendingAttachmentIds, messageId: message.messageId,
      projectId: input.projectId, taskId });
    const assistantMessageId = randomUUID();
    const assistantSequenceNumber = message.sequenceNumber + 1;
    const checkpointCandidates = readyInput?.nativeChatTransport && Array.isArray(readyInput.resumeProfileCandidates)
      ? readyInput.resumeProfileCandidates : null;
    if (quotaWait || (checkpointCandidates && taskId)) {
      const waitingInput = normalizeWaitingChatInput(input);
      const savedInput = JSON.stringify({ chatInput: waitingInput, providerCheckpoint: null,
        ...(readyInput?.automaticCheckpointResume && readyInput.quotaRotationSourceProfile
          ? { rotationSource: readyInput.quotaRotationSourceProfile } : {}),
        checkpointAuthority: captureCheckpointAuthority?.(boundContext, input) ?? null });
      const profileCandidates = quotaWait?.profileCandidates ?? checkpointCandidates;
      const waitState = quotaWait ? 'WAITING' : 'DISPATCHED';
      database.prepare(`
        INSERT INTO chat_usage_waits (run_id, project_id, task_id, session_id, request_id, request_digest,
          requested_profile_id, profile_candidates_json, chat_input_json, user_message_id,
          assistant_message_id, assistant_sequence_number, next_check_at_utc, state, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(runId, input.projectId, taskId, taskId, input.requestId, bodyDigest, input.profileId,
        JSON.stringify(profileCandidates), savedInput, message.messageId,
        assistantMessageId, assistantSequenceNumber, quotaWait?.nextCheckAtUtc ?? createdAt, waitState, createdAt, createdAt);
      if (!quotaWait) {
        return { ok: true, status: 202, deduplicated: false, projectId: input.projectId, taskId, runId,
          userMessageId: message.messageId, userSequenceNumber: message.sequenceNumber,
          assistantMessageId, assistantSequenceNumber, projectRoot: boundContext.projectRoot,
          validatedInput: readyInput };
      }
      return { ok: true, status: 202, deduplicated: false, waitingUsage: true,
        projectId: input.projectId, taskId, runId, userMessageId: message.messageId,
        userSequenceNumber: message.sequenceNumber, assistantMessageId, assistantSequenceNumber,
        nextCheckAtUtc: quotaWait.nextCheckAtUtc };
    }
    return { ok: true, status: 202, deduplicated: false, projectId: input.projectId, taskId,
      runId, userMessageId: message.messageId, userSequenceNumber: message.sequenceNumber,
      assistantMessageId, assistantSequenceNumber,
      projectRoot: boundContext.projectRoot, validatedInput: readyInput };
  }

  /** Phát reservation đã commit qua đúng luồng PENDING và khởi chạy executor một lần. */
  function dispatchReserved(reserved, input, { publishUserMessage = true } = {}) {
    if (!reserved.ok || reserved.deduplicated) return reserved;
    const selection = database.prepare('SELECT model, effort, provider FROM chat_runs WHERE run_id = ?').get(reserved.runId);
    if (reserved.waitingUsage) {
      publishChatEvent({ projectId: reserved.projectId, type: 'chat-message', data: {
        taskId: reserved.taskId, runId: reserved.runId, messageId: reserved.userMessageId,
        sequenceNumber: reserved.userSequenceNumber, role: 'USER', text: input.text, status: 'WAITING_USAGE',
      } });
      publishRunStatus(reserved.projectId, {
        taskId: reserved.taskId, runId: reserved.runId, status: 'WAITING_USAGE',
        nextCheckAtUtc: reserved.nextCheckAtUtc,
      });
      scheduleChatUsageWait?.(reserved.runId, reserved.nextCheckAtUtc);
      return { ok: true, status: 202, taskId: reserved.taskId, runId: reserved.runId,
        userMessageId: reserved.userMessageId, assistantMessageId: reserved.assistantMessageId,
        state: 'WAITING_USAGE', nextCheckAtUtc: reserved.nextCheckAtUtc, ...selection };
    }
    const execution = { projectId: reserved.projectId, taskId: reserved.taskId, runId: reserved.runId,
      userMessageId: reserved.userMessageId,
      assistantMessageId: reserved.assistantMessageId, assistantSequenceNumber: reserved.assistantSequenceNumber,
      projectRoot: reserved.projectRoot, nativeChatTransport: Boolean(reserved.validatedInput.nativeChatTransport),
      provider: reserved.validatedInput.provider ?? null, providerCheckpoint: null,
      recentActivities: [], activitySequence: 0, startedAtUtc: null,
      outputParts: [], lastDeltaSequence: 0, nextOffset: 0, pendingHighSurrogate: '',
      controller: new AbortController(), stopTimer: null, closeTimedOut: false };
    activeExecutions.set(execution.runId, execution);
    if (publishUserMessage) {
      publishChatEvent({ projectId: execution.projectId, type: 'chat-message', data: {
        taskId: execution.taskId, runId: execution.runId, messageId: reserved.userMessageId,
        sequenceNumber: reserved.userSequenceNumber, role: 'USER', text: input.text, status: 'PENDING',
      } });
    }
    publishRunStatus(execution.projectId, { taskId: execution.taskId, runId: execution.runId, status: 'PENDING' });
    const validatedInput = { ...input, ...reserved.validatedInput };
    execution.promise = Promise.resolve().then(() => runReservedChat(execution, validatedInput));
    return { ok: true, status: 202, taskId: execution.taskId, runId: execution.runId,
      userMessageId: reserved.userMessageId, assistantMessageId: execution.assistantMessageId, state: 'PENDING', ...selection };
  }

  /** Đọc lịch chờ nội bộ; JSON lỗi được giữ nguyên trạng thái để runtime dừng an toàn. */
  function readUsageWait(row) {
    if (!row) return null;
    let chatInput = null;
    let profileCandidates = null;
    let providerCheckpoint = null;
    let savedInput = null;
    try { savedInput = JSON.parse(row.chat_input_json); } catch { /* Runtime sẽ giữ run lại để Owner dừng hoặc kiểm tra. */ }
    if (savedInput && typeof savedInput === 'object' && !Array.isArray(savedInput) &&
      Object.hasOwn(savedInput, 'chatInput')) {
      chatInput = savedInput.chatInput;
      if (savedInput.providerCheckpoint && typeof savedInput.providerCheckpoint === 'object' &&
        !Array.isArray(savedInput.providerCheckpoint)) providerCheckpoint = savedInput.providerCheckpoint;
    } else {
      chatInput = savedInput;
    }
    try { profileCandidates = JSON.parse(row.profile_candidates_json); } catch { /* Không suy đoán hồ sơ khi dữ liệu lỗi. */ }
    return { ...row, chatInput, providerCheckpoint: providerCheckpoint ?? null, profileCandidates,
      checkpointAuthority: savedInput?.checkpointAuthority ?? null, rotationSource: savedInput?.rotationSource ?? null };
  }

  /** Trả các lượt chưa bắt đầu mà runtime phải hẹn lại hoặc đối soát lúc mở Harness. */
  function listUsageWaits() {
    return database.prepare(`
      SELECT w.*, r.status AS run_status, r.started_at, r.profile_reference,
        EXISTS (SELECT 1 FROM chat_messages m WHERE m.run_id = w.run_id AND m.role = 'ASSISTANT') AS has_assistant_output
      FROM chat_usage_waits w JOIN chat_runs r ON r.run_id = w.run_id
      WHERE w.state IN ('WAITING', 'DISPATCHED', 'MID_RUN_PAUSED')
      ORDER BY w.next_check_at_utc, w.run_id
    `).all().map(readUsageWait);
  }

  /** Đọc một lượt đang chờ mà không trả nội dung ra khỏi runtime. */
  function getUsageWait(runId) {
    return readUsageWait(database.prepare(`
      SELECT w.*, r.status AS run_status, r.started_at, r.profile_reference,
        EXISTS (SELECT 1 FROM chat_messages m WHERE m.run_id = w.run_id AND m.role = 'ASSISTANT') AS has_assistant_output
      FROM chat_usage_waits w JOIN chat_runs r ON r.run_id = w.run_id
      WHERE w.run_id = ? AND w.state IN ('WAITING', 'DISPATCHED', 'MID_RUN_PAUSED')
    `).get(runId));
  }

  /** Đưa về WAITING chỉ khi DB chứng minh run chưa qua RUNNING và chưa lưu câu trả lời. */
  function rearmUnstartedUsageWait(runId, nextCheckAtUtc) {
    const updatedAt = new Date(getCurrentTime()).toISOString();
    return withTransaction(() => {
      const result = database.prepare(`
        UPDATE chat_usage_waits SET state = 'WAITING', next_check_at_utc = ?,
          selected_profile_id = NULL, claim_id = NULL, updated_at = ?
        WHERE run_id = ? AND state = 'DISPATCHED'
          AND EXISTS (SELECT 1 FROM chat_runs r WHERE r.run_id = chat_usage_waits.run_id
            AND r.status = 'PENDING' AND r.started_at IS NULL)
          AND NOT EXISTS (SELECT 1 FROM chat_messages m WHERE m.run_id = chat_usage_waits.run_id
            AND m.role = 'ASSISTANT')
      `).run(nextCheckAtUtc, updatedAt, runId);
      if (result.changes !== 1) return false;
      const runUpdate = database.prepare(`
        UPDATE chat_runs SET status = 'WAITING_USAGE', updated_at = ?
        WHERE run_id = ? AND status = 'PENDING' AND started_at IS NULL
      `).run(updatedAt, runId);
      if (runUpdate.changes !== 1) throw createFileSystemError('ERR_CHAT_USAGE_WAIT_STATE_CHANGED');
      return true;
    });
  }

  /** Hẹn lại sau khi probe chưa cho thấy một hồ sơ dùng được ở cả hai cửa sổ. */
  function rescheduleUsageWait(runId, nextCheckAtUtc) {
    const updatedAt = new Date(getCurrentTime()).toISOString();
    return withTransaction(() => database.prepare(`
      UPDATE chat_usage_waits SET next_check_at_utc = ?, updated_at = ?
      WHERE run_id = ? AND state = 'WAITING'
        AND EXISTS (SELECT 1 FROM chat_runs r WHERE r.run_id = chat_usage_waits.run_id
          AND r.status = 'WAITING_USAGE' AND r.started_at IS NULL)
    `).run(nextCheckAtUtc, updatedAt, runId).changes === 1);
  }

  /** Claim nguyên tử và chỉ dispatch run chưa từng qua điểm bắt đầu của executor. */
  function dispatchUsageWait(runId, { profileId, input, validatedInput }) {
    if (closing) return { ok: false, status: 503, error: 'ERR_CHAT_RUNNER_CLOSING' };
    const updatedAt = new Date(getCurrentTime()).toISOString();
    const prepared = withTransaction(() => {
      const row = database.prepare(`
        SELECT w.*, r.status AS run_status, r.started_at, r.body_digest
        FROM chat_usage_waits w JOIN chat_runs r ON r.run_id = w.run_id
        WHERE w.run_id = ?
      `).get(runId);
      if (!row || row.state !== 'WAITING' || row.run_status !== 'WAITING_USAGE' || row.started_at !== null ||
        row.body_digest !== row.request_digest || Date.parse(row.next_check_at_utc) > getCurrentTime() ||
        validatedInput?.profileId !== profileId) return null;
      let candidates;
      try { candidates = JSON.parse(row.profile_candidates_json); } catch { return null; }
      if (!Array.isArray(candidates) || !candidates.some((candidate) => candidate?.profileId === profileId)) return null;
      const userMessage = database.prepare(`
        SELECT message_id, sequence_number FROM chat_messages
        WHERE message_id = ? AND project_id = ? AND task_id = ? AND session_id = ? AND run_id = ? AND role = 'USER'
      `).get(row.user_message_id, row.project_id, row.task_id, row.session_id, runId);
      if (!userMessage || database.prepare(`
        SELECT 1 FROM chat_messages WHERE run_id = ? AND role = 'ASSISTANT' LIMIT 1
      `).get(runId)) return null;
      const claimId = randomUUID();
      const runUpdate = database.prepare(`
        UPDATE chat_runs SET status = 'PENDING', profile_reference = ?, updated_at = ?, model = ?, effort = ?, provider = ?
        WHERE run_id = ? AND status = 'WAITING_USAGE' AND started_at IS NULL AND body_digest = ?
      `).run(profileId, updatedAt, validatedInput.validatedSlot?.model ?? null, validatedInput.validatedSlot?.effort ?? null,
        validatedInput.provider ?? null, runId, row.request_digest);
      if (runUpdate.changes !== 1) return null;
      const waitUpdate = database.prepare(`
        UPDATE chat_usage_waits SET state = 'DISPATCHED', selected_profile_id = ?, claim_id = ?, updated_at = ?
        WHERE run_id = ? AND state = 'WAITING'
      `).run(profileId, claimId, updatedAt, runId);
      if (waitUpdate.changes !== 1) throw createFileSystemError('ERR_CHAT_USAGE_WAIT_STATE_CHANGED');
      return { ok: true, status: 202, projectId: row.project_id, taskId: row.task_id, runId,
        userMessageId: userMessage.message_id, userSequenceNumber: userMessage.sequence_number,
        assistantMessageId: row.assistant_message_id, assistantSequenceNumber: row.assistant_sequence_number,
        projectRoot: validatedInput.projectRoot, validatedInput };
    });
    if (!prepared) return { ok: false, status: 409, error: 'ERR_CHAT_USAGE_WAIT_CLAIM_LOST' };
    return dispatchReserved(prepared, input, { publishUserMessage: false });
  }

  /** Giữ nguyên hợp đồng send: giao dịch reserve trước rồi mới phát sự kiện và chạy executor. */
  function send(token, input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      return { ok: false, status: 400, error: 'ERR_INVALID_CHAT_PAYLOAD' };
    }
    if (closing) return { ok: false, status: 503, error: 'ERR_CHAT_RUNNER_CLOSING' };
    if (typeof executeChatRun !== 'function') return { ok: false, status: 503, error: 'ERR_CHAT_EXECUTOR_UNAVAILABLE' };
    const reserved = withTransaction(() => reserveWithinTransaction(token, input));
    return dispatchReserved(reserved, input);
  }

  /** Nhận đúng lời bàn giao Điều phối viên gửi và chỉ claim checkpoint A một lần. */
  function resume(token, input, { validateSource } = {}) {
    if (!input || typeof input !== 'object' || Array.isArray(input) ||
      typeof input.sourceRunId !== 'string' || input.sourceRunId.length === 0) {
      return { ok: false, status: 400, error: 'ERR_INVALID_CHAT_HANDOFF_PAYLOAD' };
    }
    if (closing) return { ok: false, status: 503, error: 'ERR_CHAT_RUNNER_CLOSING' };
    if (typeof executeChatRun !== 'function') return { ok: false, status: 503, error: 'ERR_CHAT_EXECUTOR_UNAVAILABLE' };

    const bodyDigest = digestRequest(input);
    const reservation = withTransaction(() => {
      const source = database.prepare(`
        SELECT wait.state AS wait_state, wait.claim_id, wait.user_message_id, run.status AS run_status,
          run.project_id, run.task_id, run.session_id
        FROM chat_usage_waits AS wait JOIN chat_runs AS run ON run.run_id = wait.run_id
        WHERE wait.run_id = ?
      `).get(input.sourceRunId);
      if (!source || source.project_id !== input.projectId || source.task_id !== input.taskId ||
        source.session_id !== input.taskId) {
        return { ok: false, status: 404, error: 'ERR_CHAT_HANDOFF_SOURCE_NOT_FOUND' };
      }

      const existingRun = database.prepare(`
        SELECT run_id, body_digest, status, task_id FROM chat_runs
        WHERE project_id = ? AND request_id = ?
      `).get(input.projectId, input.requestId);
      if (existingRun) {
        if (existingRun.body_digest !== bodyDigest) {
          return { ok: false, status: 409, error: 'ERR_CHAT_IDEMPOTENCY_CONFLICT' };
        }
        if (source.wait_state === 'DISPATCHED' && source.claim_id === existingRun.run_id) {
          return { ok: true, status: 200, deduplicated: true, taskId: existingRun.task_id,
            runId: existingRun.run_id, state: existingRun.status };
        }
        return { ok: false, status: 409, error: 'ERR_CHAT_HANDOFF_ALREADY_DISPATCHED' };
      }
      if (source.wait_state === 'DISPATCHED' && source.claim_id) {
        return { ok: false, status: 409, error: 'ERR_CHAT_HANDOFF_ALREADY_DISPATCHED' };
      }

      if (source.run_status !== 'PAUSED_QUOTA' || source.wait_state !== 'MID_RUN_PAUSED') {
        return { ok: false, status: 409, error: 'ERR_CHAT_HANDOFF_SOURCE_NOT_PAUSED' };
      }

      const sourceUserMessage = database.prepare(`
        SELECT message_id FROM chat_messages
        WHERE message_id = ? AND project_id = ? AND task_id = ? AND session_id = ? AND run_id = ? AND role = 'USER'
      `).get(source.user_message_id, input.projectId, input.taskId, input.taskId, input.sourceRunId);
      if (!sourceUserMessage) return { ok: false, status: 409, error: 'ERR_CHAT_HANDOFF_SOURCE_NOT_FOUND' };

      const requestedAttachmentIds = Array.isArray(input.attachmentIds) ? input.attachmentIds : [];
      const sourceAttachmentCount = requestedAttachmentIds.length > 0 && requestedAttachmentIds.length <= 4
        ? requestedAttachmentIds.filter((attachmentId) => typeof attachmentId === 'string' && database.prepare(`
          SELECT 1 FROM chat_attachments
          WHERE attachment_id = ? AND project_id = ? AND task_id = ? AND message_id = ?
        `).get(attachmentId.toLowerCase(), input.projectId, input.taskId, sourceUserMessage.message_id)).length
        : 0;
      const expectedUserMessageId = sourceAttachmentCount > 0
        ? sourceUserMessage.message_id : null;

      // Y?u c?u m?i ph?i ??i so?t ngu?n tr??c khi ??t l??t B. Y?u c?u g?i l?i ?? ???c x? l? ? tr?n.
      validateSource?.();
      const reserved = reserveWithinTransaction(token, input, { expectedUserMessageId });
      if (!reserved.ok) return reserved;
      if (reserved.deduplicated) return reserved;
      if (reserved.waitingUsage || reserved.validatedInput?.profileId !== input.profileId) {
        throw createFileSystemError('ERR_CHAT_HANDOFF_PROFILE_UNAVAILABLE');
      }

      const updatedAt = new Date(getCurrentTime()).toISOString();
      const claimed = database.prepare(`
        UPDATE chat_usage_waits SET state = 'DISPATCHED', claim_id = ?, updated_at = ?
        WHERE run_id = ? AND state = 'MID_RUN_PAUSED'
          AND EXISTS (SELECT 1 FROM chat_runs WHERE run_id = chat_usage_waits.run_id AND status = 'PAUSED_QUOTA')
      `).run(reserved.runId, updatedAt, input.sourceRunId);
      if (claimed.changes !== 1) throw createFileSystemError('ERR_CHAT_HANDOFF_SOURCE_NOT_PAUSED');
      return reserved;
    });

    if (!reservation.ok || reservation.deduplicated) return reservation;
    return dispatchReserved(reservation, input);
  }

  /** Xác thực project/task/run, nhận Hủy lặp an toàn và trả 202 khi chưa xác nhận dừng. */
  function stop(token, input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      return { ok: false, status: 400, error: 'ERR_INVALID_CHAT_STOP_PAYLOAD' };
    }
    const { projectId, taskId, runId } = input;
    const stopResult = withTransaction(() => {
      authorizeChatRequest(token, projectId, taskId);
      const run = database.prepare(`
        SELECT run_id, status FROM chat_runs
        WHERE project_id = ? AND task_id = ? AND session_id = ? AND run_id = ?
      `).get(projectId, taskId, taskId, runId);
      if (!run) return { ok: false, status: 404, error: 'ERR_CHAT_RUN_NOT_FOUND' };
      if (run.status === 'WAITING_USAGE') {
        const updatedAt = new Date(getCurrentTime()).toISOString();
        database.prepare(`
          UPDATE chat_runs SET status = 'STOPPED', updated_at = ?, finished_at = ?
          WHERE run_id = ? AND status = 'WAITING_USAGE'
        `).run(updatedAt, updatedAt, runId);
        database.prepare(`
          UPDATE chat_usage_waits SET state = 'CANCELLED', updated_at = ?
          WHERE run_id = ? AND state IN ('WAITING', 'DISPATCHED')
        `).run(updatedAt, runId);
        return { ok: true, status: 200, taskId, runId, state: 'STOPPED', terminal: true,
          stoppedBeforeSpawn: true };
      }
      if (TERMINAL_RUN_STATES.has(run.status) || run.status === 'STOP_UNVERIFIED') {
        return { ok: true, status: 200, taskId, runId, state: run.status, terminal: true };
      }
      const updatedAt = new Date(getCurrentTime()).toISOString();
      database.prepare("UPDATE chat_runs SET status = 'STOPPING', updated_at = ? WHERE run_id = ?").run(updatedAt, runId);
      return { ok: true, status: 202, taskId, runId, state: 'STOPPING', terminal: false };
    });
    if (!stopResult.ok) return stopResult;
    if (stopResult.stoppedBeforeSpawn) {
      publishRunStatus(projectId, { taskId, runId, status: 'STOPPED' });
      return stopResult;
    }
    if (stopResult.terminal) return stopResult;
    const execution = activeExecutions.get(runId);
    if (!execution) {
      markStopUnverified({ runId, projectId, taskId });
      return { ok: true, status: 202, taskId, runId, state: 'STOP_UNVERIFIED' };
    }
    execution.controller.abort();
    execution.stopTimer = setTimeout(() => markStopUnverified(execution), stopConfirmationTimeoutMs);
    execution.stopTimer.unref();
    publishRunStatus(projectId, { taskId, runId, status: 'STOPPING' });
    return stopResult;
  }

  /** Ngừng nhận lượt mới và gửi tín hiệu Hủy cho mọi lượt còn đang chạy. */
  function beginClose() {
    if (closing) return;
    closing = true;
    for (const execution of activeExecutions.values()) {
      const updatedAt = new Date(getCurrentTime()).toISOString();
      const changes = withTransaction(() => database.prepare(`
        UPDATE chat_runs SET status = 'STOPPING', updated_at = ?
        WHERE run_id = ? AND status IN ('PENDING', 'RUNNING')
      `).run(updatedAt, execution.runId).changes);
      if (changes) publishRunStatus(execution.projectId, {
        taskId: execution.taskId, runId: execution.runId, status: 'STOPPING',
      });
      execution.controller.abort();
    }
  }

  /** Chờ runner trong giới hạn cấu hình rồi để các lượt chưa dứt ở STOP_UNVERIFIED. */
  async function close() {
    beginClose();
    const executions = [...activeExecutions.values()];
    if (executions.length === 0) return { timedOutRunIds: [] };
    let timeoutHandle;
    const drained = Promise.allSettled(executions.map((execution) => execution.promise)).then(() => true);
    const timedOut = await Promise.race([drained, new Promise((resolve) => {
      timeoutHandle = setTimeout(() => resolve(false), drainTimeoutMs);
    })]);
    clearTimeout(timeoutHandle);
    if (timedOut) return { timedOutRunIds: [] };

    const timedOutExecutions = [...activeExecutions.values()];
    for (const execution of timedOutExecutions) {
      // Fixture có thể không tôn trọng AbortSignal; bỏ qua kết quả muộn trước khi SQLite đóng.
      execution.closeTimedOut = true;
      if (execution.stopTimer) clearTimeout(execution.stopTimer);
      markStopUnverified(execution);
      activeExecutions.delete(execution.runId);
    }
    return { timedOutRunIds: timedOutExecutions.map((execution) => execution.runId) };
  }

  return { send, resume, reserveWithinTransaction, dispatchReserved, listUsageWaits, getUsageWait, readContextUsage, readRecentActivities, publishRunStatus,
    rearmUnstartedUsageWait, rescheduleUsageWait, dispatchUsageWait, stop, beginClose, close };
}

/**
 * Chạy CLI qua helper Win32, gửi đầu vào theo khung giao thức và chờ đóng đủ các luồng.
 * @param {{spawnProcess?: typeof spawn}} options Bộ tạo tiến trình, có thể thay bằng fixture.
 * @returns {(request: {absoluteHelperPath: string, executablePath: string, commandArguments: string[], workingDirectory: string, environment: NodeJS.ProcessEnv, standardInput: string, provider?: string, abortSignal?: AbortSignal, onStandardOutput?: (text: string) => void, onProviderEvent?: (event: object) => void}) => Promise<{exitCode: number | null, processExited: boolean, outputDrained: boolean, stopConfirmed: boolean, quotaFailure: string | null}>}
 */
export function createWindowsChatProcessRunner({ spawnProcess = spawn } = {}) {
  return async function run({
    absoluteHelperPath,
    executablePath,
    commandArguments,
    workingDirectory,
    environment,
    standardInput,
    provider,
    abortSignal,
    beforeSpawn,
    onStandardOutput,
    onProviderEvent,
    onActivity,
    onCheckpoint,
    outputFormat,
  }) {
    if (abortSignal?.aborted) {
      return { exitCode: 130, processExited: true, outputDrained: true, stopConfirmed: true, quotaFailure: null };
    }

    const inputBytes = Buffer.from(standardInput, 'utf8');
    if (inputBytes.length > 16 * 1024 * 1024) {
      throw new RangeError('standardInput exceeds the 16 MiB limit');
    }

    beforeSpawn?.();
    const child = spawnProcess(
      absoluteHelperPath,
      ['--m4-run-v1', executablePath, ...commandArguments],
      {
        cwd: workingDirectory,
        env: environment,
        shell: false,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );

    child.stderr.setEncoding('utf8');
    const structuredParser = provider === 'codex' && (outputFormat === 'json' ||
      commandArguments.includes('--json') || typeof onProviderEvent === 'function')
      ? createCodexJsonLineParser()
      : provider === 'antigravity' && outputFormat === 'stream-json' ? createAntigravityStreamJsonParser() : null;
    if (!structuredParser) child.stdout.setEncoding('utf8');

    return await new Promise((resolve, reject) => {
      let abortRequested = false;
      let settled = false;
      let inputFrameWritten = false;
      let outputHandlerError;
      let processExitObserved = false;
      let processExitCode = null;
      let processExitSignal = null;
      const standardErrorChunks = [];
      let capturedStandardErrorBytes = 0;
      let structuredQuotaReported = false;
      let emittedAssistantChars = 0;

      const removeAbortListener = () => {
        abortSignal?.removeEventListener('abort', requestStop);
      };
      const fail = (error) => {
        if (settled) return;
        settled = true;
        removeAbortListener();
        reject(error);
      };
      const requestStop = () => {
        if (abortRequested || settled) return;
        abortRequested = true;
        if (inputFrameWritten) {
          try {
            child.stdin.write('C');
          } catch (error) {
            fail(error);
          }
        }
      };

      /** Chuyển từng nhánh đã tách tới nơi xử lý, chỉ lỗi CLI mới được dùng để xác định quota. */
      function forwardStructuredOutput(batch) {
        // Sự kiện gốc vẫn cần cho caller từng nhận thread và file_change của Codex.
        for (const event of batch.providerEvents) onProviderEvent?.(event);
        onCheckpoint?.(batch.checkpoints);
        // Gửi các bước riêng khỏi văn bản để SQLite chỉ nhận phản hồi của trợ lý.
        for (const activity of batch.activities) onActivity?.(activity);
        for (const text of batch.textDeltas) onStandardOutput?.(text);
        emittedAssistantChars = batch.emittedAssistantChars;
        structuredQuotaReported ||= batch.providerErrors.some((failure) =>
          [failure, failure?.message, failure?.code, failure?.status, failure?.error, failure?.error_message,
            failure?.error?.message, failure?.error?.code, failure?.error?.status, failure?.response]
            .some((value) => value === 429 || typeof value === 'string' &&
              (hasProviderQuotaMarker(value, provider) || /^429$/u.test(value))));
      }

      child.stdout.on('data', (chunk) => {
        try {
          if (structuredParser) {
            forwardStructuredOutput(structuredParser.push(chunk));
          } else {
            const characters = chunk.replace(/\s/gu, '').length;
            if (characters && !emittedAssistantChars) onActivity?.({ phase: 'COMPOSING', label: 'Đang soạn phản hồi' });
            emittedAssistantChars += characters;
            onStandardOutput?.(chunk);
          }
        } catch (error) {
          outputHandlerError ??= error;
        }
      });
      child.stderr.on('data', (text) => {
        const remainingBytes = MAXIMUM_PROVIDER_STDERR_BYTES - capturedStandardErrorBytes;
        if (remainingBytes <= 0) return;
        const chunkBytes = Buffer.from(text, 'utf8');
        const boundedChunk = chunkBytes.subarray(0, remainingBytes);
        standardErrorChunks.push(boundedChunk);
        capturedStandardErrorBytes += boundedChunk.length;
      });
      child.stdin.on('error', fail);
      child.stdout.on('error', fail);
      child.stderr.on('error', fail);
      child.on('error', fail);
      child.once('exit', (exitCode, signal) => {
        processExitObserved = true;
        processExitCode = exitCode;
        processExitSignal = signal;
      });
      child.on('close', (closeExitCode, closeSignal) => {
        if (settled) return;
        if (structuredParser) {
          try { forwardStructuredOutput(structuredParser.flush()); }
          catch (error) { outputHandlerError ??= error; }
        }
        if (outputHandlerError) {
          fail(outputHandlerError);
          return;
        }
        settled = true;
        removeAbortListener();
        const processExited = processExitObserved &&
          (processExitCode === closeExitCode || (processExitCode === null && processExitSignal === closeSignal));
        const stderrText = Buffer.concat(standardErrorChunks, capturedStandardErrorBytes).toString('utf8');
        const noOutputDiagnostic = !abortRequested && processExited && processExitCode === 0 &&
          emittedAssistantChars === 0
          ? 'ERR_CHAT_PROVIDER_NO_OUTPUT'
          : null;
        resolve({
          exitCode: processExited ? processExitCode : null,
          processExited,
          outputDrained: true,
          stopConfirmed: abortRequested && processExited && processExitCode === 130,
          quotaFailure: !abortRequested && processExited && Number.isInteger(processExitCode) && processExitCode !== 0 &&
            (structuredQuotaReported || hasProviderQuotaMarker(stderrText, provider)) ? 'PROVIDER_QUOTA' : null,
          ...(noOutputDiagnostic ? { noOutputDiagnostic } : {}),
        });
      });

      if (abortSignal) {
        abortSignal.addEventListener('abort', requestStop, { once: true });
        if (abortSignal.aborted) requestStop();
      }

      const frame = Buffer.allocUnsafe(5 + inputBytes.length);
      frame[0] = 'S'.charCodeAt(0);
      frame.writeUInt32LE(inputBytes.length, 1);
      inputBytes.copy(frame, 5);
      try {
        child.stdin.write(frame);
        inputFrameWritten = true;
        if (abortRequested) child.stdin.write('C');
      } catch (error) {
        fail(error);
      }
    });
  };
}

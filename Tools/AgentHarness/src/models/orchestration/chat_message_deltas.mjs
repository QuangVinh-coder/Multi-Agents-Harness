/** Lưu journal đầu ra chat và dựng lại văn bản đã commit cho history, handoff và phục hồi. */
import { createFileSystemError } from '../../core/safe_file_system_operation.mjs';

// JSON có thể mã hóa mỗi byte điều khiển thành sáu byte. 64 KiB còn dư chỗ cho metadata và framing SSE.
const MAXIMUM_DELTA_UTF8_BYTES = 64 * 1024;

/**
 * Ghép surrogate đang chờ với đầu ra kế tiếp và giữ lại high surrogate cuối nếu có.
 * Chuỗi UTF-16 không hợp lệ được thay bằng U+FFFD để SQLite và SSE giữ cùng văn bản UTF-8.
 */
export function prepareChatMessageDeltaText(pendingHighSurrogate, outputChunk) {
  const combinedText = pendingHighSurrogate + outputChunk;
  const lastCodeUnit = combinedText.charCodeAt(combinedText.length - 1);
  const hasTrailingHighSurrogate = lastCodeUnit >= 0xD800 && lastCodeUnit <= 0xDBFF;
  return {
    text: (hasTrailingHighSurrogate ? combinedText.slice(0, -1) : combinedText).toWellFormed(),
    pendingHighSurrogate: hasTrailingHighSurrogate ? combinedText.slice(-1) : '',
  };
}

/** Tách văn bản theo ngân sách byte UTF-8 tại biên code point, giữ cặp CRLF trong cùng phần khi có thể. */
export function* splitChatMessageDeltaText(text) {
  if (!text) return;
  if (Buffer.byteLength(text, 'utf8') <= MAXIMUM_DELTA_UTF8_BYTES) {
    yield text;
    return;
  }
  let chunkStart = 0;
  let position = 0;
  let chunkBytes = 0;
  // Mỗi bước tính byte của một code point. Khi vượt ngân sách, gửi phần vừa đủ rồi tiếp tục tại cùng ký tự.
  for (const character of text) {
    const characterBytes = Buffer.byteLength(character, 'utf8');
    if (chunkBytes + characterBytes > MAXIMUM_DELTA_UTF8_BYTES) {
      const keepCarriageReturn = character === '\n' && text[position - 1] === '\r';
      const chunkEnd = keepCarriageReturn ? position - 1 : position;
      yield text.slice(chunkStart, chunkEnd);
      chunkStart = chunkEnd;
      chunkBytes = keepCarriageReturn ? 1 : 0;
    }
    chunkBytes += characterBytes;
    position += character.length;
  }
  yield text.slice(chunkStart);
}

/**
 * Đọc văn bản và watermark của một tin trong snapshot của bên gọi.
 * Cột body_bytes là CAST(body_text AS BLOB) để SQLite trả đầy đủ cả ký tự NUL nếu provider có gửi.
 */
export function readEffectiveChatMessageContent(database, message) {
  if (!message) return { text: '', lastDeltaSequence: 0, nextOffset: 0 };
  const bodyText = Buffer.from(message.body_bytes).toString('utf8');
  if (message.role !== 'ASSISTANT') return { text: bodyText, lastDeltaSequence: 0, nextOffset: bodyText.length };
  if (bodyText.length > 0) {
    const latestDelta = database.prepare(`
      SELECT sequence FROM chat_message_deltas WHERE message_id = ? ORDER BY sequence DESC LIMIT 1
    `).get(message.message_id);
    return { text: bodyText, lastDeltaSequence: latestDelta?.sequence ?? 0, nextOffset: bodyText.length };
  }
  const deltas = database.prepare(`
    SELECT sequence, CAST(delta_text AS BLOB) AS delta_bytes
    FROM chat_message_deltas WHERE message_id = ? ORDER BY sequence ASC
  `).all(message.message_id);
  const text = deltas.map((delta) => Buffer.from(delta.delta_bytes).toString('utf8')).join('');
  return { text, lastDeltaSequence: deltas.at(-1)?.sequence ?? 0, nextOffset: text.length };
}

/**
 * Chèn một delta không rỗng trong giao dịch ghi của bên gọi.
 * Delta đầu tạo tin ASSISTANT; bên gọi chỉ dùng frame trả về sau khi commit thành công.
 */
export function appendChatMessageDelta(database, execution, { sequence, offset, deltaText, timestampUtc }) {
  if (!deltaText) return null;
  if (!database.isTransaction) throw createFileSystemError('ERR_CHAT_DELTA_TRANSACTION_REQUIRED');
  const { projectId, taskId, runId, assistantMessageId, assistantSequenceNumber } = execution;
  const activeRun = database.prepare(`
    SELECT 1 FROM chat_runs
    WHERE run_id = ? AND project_id = ? AND task_id = ? AND session_id = ?
      AND status IN ('RUNNING', 'STOPPING')
  `).get(runId, projectId, taskId, taskId);
  if (!activeRun) return null;
  if (sequence === 1) {
    database.prepare(`
      INSERT INTO chat_messages (message_id, project_id, task_id, session_id, run_id,
        sequence_number, role, body_text, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 'ASSISTANT', '', ?)
    `).run(assistantMessageId, projectId, taskId, taskId, runId, assistantSequenceNumber, timestampUtc);
  }
  database.prepare(`
    INSERT INTO chat_message_deltas (message_id, project_id, task_id, sequence, text_offset, delta_text, timestamp_utc)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(assistantMessageId, projectId, taskId, sequence, offset, deltaText, timestampUtc);
  return { taskId, sessionId: taskId, runId, messageId: assistantMessageId, sequence, offset, deltaText, timestampUtc };
}

/**
 * Vật hóa journal trong cùng giao dịch với trạng thái cuối của lượt.
 * Trả tin cuối đã dựng, hoặc null nếu lượt chưa tạo tin ASSISTANT.
 */
export function finalizeChatMessageBody(database, { projectId, taskId, runId }) {
  if (!database.isTransaction) throw createFileSystemError('ERR_CHAT_DELTA_TRANSACTION_REQUIRED');
  const message = database.prepare(`
    SELECT message_id, sequence_number, role, CAST(body_text AS BLOB) AS body_bytes
    FROM chat_messages
    WHERE project_id = ? AND task_id = ? AND session_id = ? AND run_id = ? AND role = 'ASSISTANT'
  `).get(projectId, taskId, taskId, runId);
  if (!message) return null;
  const content = readEffectiveChatMessageContent(database, message);
  if (message.body_bytes.length === 0 && content.lastDeltaSequence > 0) {
    database.prepare('UPDATE chat_messages SET body_text = ? WHERE message_id = ?')
      .run(content.text, message.message_id);
  }
  return { taskId, runId, messageId: message.message_id, sequenceNumber: message.sequence_number,
    role: message.role, text: content.text };
}

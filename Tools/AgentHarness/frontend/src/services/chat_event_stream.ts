/** Đọc khung SSE có Bearer. Chỉ các sự kiện hợp lệ mới được chuyển vào bộ reducer. */
import { isSnapshotWatermark } from '../contracts/chat_events.ts';
import { HarnessRequestError, type HarnessClient } from './harness_client.ts';

interface StreamCursor {
  epoch: string;
  sequence: number;
}

export interface EventStreamFrame {
  identifier: string;
  type: string;
  data: unknown;
}

export class ResyncRequiredError extends Error {}

/** Tách cursor do server cấp để bỏ frame phát lại và nhận biết server đổi epoch. */
function parseCursor(identifier: string): StreamCursor {
  if (!isSnapshotWatermark(identifier)) throw new ResyncRequiredError('Cursor SSE không hợp lệ.');
  const separator = identifier.lastIndexOf(':');
  return { epoch: identifier.slice(0, separator), sequence: Number(identifier.slice(separator + 1)) };
}

/** Đọc từng dòng SSE sau khi đã ghép đủ một khung, giữ nguyên phần dữ liệu JSON. */
function parseFrame(text: string): EventStreamFrame | null {
  let identifier = '';
  let type = 'message';
  const dataLines: string[] = [];
  // Bỏ bình luận heartbeat. SSE chỉ bỏ đúng một dấu cách sau dấu hai chấm.
  for (const line of text.split(/\r\n|\n|\r/u)) {
    const separator = line.indexOf(':');
    if (separator <= 0) continue;
    const field = line.slice(0, separator);
    const value = line.slice(separator + 1).replace(/^ /u, '');
    if (field === 'id') identifier = value;
    if (field === 'event') type = value;
    if (field === 'data') dataLines.push(value);
  }
  if (!dataLines.length) return null;
  try {
    const data: unknown = JSON.parse(dataLines.join('\n'));
    return { identifier, type, data };
  } catch {
    throw new ResyncRequiredError('Dữ liệu SSE không phải JSON hợp lệ.');
  }
}

/** Đọc cho đến khi kết nối hết dữ liệu, bị hủy hoặc caller yêu cầu lấy snapshot mới. */
export async function readEventStream(
  client: HarnessClient,
  pathname: string,
  signal: AbortSignal,
  lastEventIdentifier: string | null,
  receive: (frame: EventStreamFrame) => void,
  onConnected?: () => void,
) {
  const headers = new Headers({ Accept: 'text/event-stream' });
  if (client.authorizationToken) headers.set('Authorization', `Bearer ${client.authorizationToken}`);
  if (lastEventIdentifier) headers.set('Last-Event-ID', lastEventIdentifier);
  const response = await fetch(pathname, { headers, signal, redirect: 'error', cache: 'no-store' });
  if (!response.ok) throw new HarnessRequestError(response.status, `HTTP_${response.status}`);
  if (!response.body || !response.headers.get('content-type')?.startsWith('text/event-stream')) {
    throw new ResyncRequiredError('Máy chủ không trả luồng SSE.');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let pending = '';
  let cursor = lastEventIdentifier ? parseCursor(lastEventIdentifier) : null;
  try {
    onConnected?.();
    // Ghép phần cuối còn thiếu với byte mới. Decoder giữ ký tự UTF-8 bị cắt giữa hai lần đọc.
    while (!signal.aborted) {
      const result = await reader.read();
      signal.throwIfAborted();
      if (result.done) return;
      pending += decoder.decode(result.value, { stream: true });
      let boundary = /\r\n\r\n|\n\n|\r\r/u.exec(pending);
      // Một lần đọc có thể chứa nhiều khung. Phần chưa có dấu kết thúc để lại cho lượt sau.
      while (boundary) {
        const frame = parseFrame(pending.slice(0, boundary.index));
        pending = pending.slice(boundary.index + boundary[0].length);
        boundary = /\r\n\r\n|\n\n|\r\r/u.exec(pending);
        if (!frame) continue;
        if (frame.type === 'resync-required') throw new ResyncRequiredError('Máy chủ yêu cầu tải lại lịch sử.');
        const nextCursor = parseCursor(frame.identifier);
        if (cursor?.epoch && cursor.epoch !== nextCursor.epoch) throw new ResyncRequiredError('Máy chủ đã đổi phiên SSE.');
        if (cursor && nextCursor.sequence <= cursor.sequence) continue;
        // Nhiều task dùng chung cursor của server. Chỉ sequence riêng của từng tin mới phải liền nhau.
        cursor = nextCursor;
        receive(frame);
      }
      if (pending.length > 512 * 1024) throw new ResyncRequiredError('Khung SSE vượt giới hạn.');
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

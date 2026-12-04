/**
 * Chuyển sự kiện điều phối của từng dự án tới trình duyệt qua SSE.
 * Giữ các bản tin gần nhất để phát lại khi mất kết nối và ngắt trình duyệt không đọc kịp.
 */
import { ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import { createFileSystemError } from '../../core/safe_file_system_operation.mjs';

const RING_LIMIT_BYTES = 2 * 1024 * 1024;
const CLIENT_LIMIT_BYTES = 512 * 1024;
const HEARTBEAT_INTERVAL_MS = 15_000;
const cursorPattern = /^([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}):(0|[1-9][0-9]*)$/;
/** Mã hóa mã sự kiện, tên và dữ liệu thành một frame SSE. */
const encode = (eventId, type, data) => Buffer.from('id: ' + eventId + '\nevent: ' + type + '\ndata: ' + JSON.stringify(data) + '\n\n');

/** Phát tin cuối sau commit, kèm payload gọn để SSE dùng nếu toàn văn vượt ngân sách frame. */
export function publishFinalAssistantChatMessage(publishEvent, projectId, message, status) {
  if (!message) return;
  const data = { ...message, status };
  publishEvent({ projectId, type: 'chat-message', data,
    oversizedData: { ...data, text: '', requiresHistory: true } });
}

/**
 * Tạo bộ phát SSE theo dự án với tối đa 2 MiB dữ liệu phát lại.
 * @param [options.heartbeatMs] Khoảng cách giữa hai tín hiệu giữ kết nối, theo mili giây.
 * @returns Các hàm phát tin, gắn kết nối vào phiên, thu hồi kết nối và dừng bộ phát.
 * @throws ERR_INVALID_EVENT_OPTIONS nếu khoảng chờ không phải số nguyên dương an toàn.
 */
export function createEventStream({ heartbeatMs = HEARTBEAT_INTERVAL_MS } = {}) {
  if (!Number.isSafeInteger(heartbeatMs) || heartbeatMs < 1) throw createFileSystemError('ERR_INVALID_EVENT_OPTIONS');
  const epoch = randomUUID();
  const ring = [];
  const subscribers = new Set();
  let bytes = 0;
  let eventSequence = 0;
  let closed = false;
  /** Trả mã của sự kiện cuối cùng trong lần chạy hiện tại. */
  const cursor = () => epoch + ':' + eventSequence;

  /**
   * Gửi frame hoặc xếp hàng khi trình duyệt đọc chậm.
   * Ngắt kết nối nếu bộ đệm vượt 512 KiB.
   * @param subscriber Kết nối SSE đã đăng ký.
   * @param frame Frame SSE dạng Buffer.
   */
  function send(subscriber, frame) {
    if (!subscribers.has(subscriber)) return;
    const { response } = subscriber;
    let framingBytes = 0;
    if (!subscriber.blocked && response instanceof ServerResponse && response.chunkedEncoding) {
      // Mỗi phần HTTP có độ dài dạng hex và hai cặp xuống dòng ngoài nội dung SSE.
      framingBytes = frame.length.toString(16).length + 4;
    }
    // Ngắt trình duyệt đọc chậm khi hàng đợi và bộ đệm HTTP cộng lại vượt 512 KiB.
    const pendingBytes = subscriber.bytes + response.writableLength + frame.length + framingBytes;
    if (pendingBytes > CLIENT_LIMIT_BYTES) {
      subscriber.detach(true);
      return;
    }
    if (subscriber.blocked) {
      subscriber.queue.push(frame);
      subscriber.bytes += frame.length;
    } else {
      try {
        subscriber.blocked = !response.write(frame);
        if (subscriber.bytes + response.writableLength > CLIENT_LIMIT_BYTES) subscriber.detach(true);
      } catch { subscriber.detach(true); }
    }
  }

  const heartbeat = setInterval(() => {
    // Gửi tín hiệu giữ kết nối tới từng trình duyệt đã đăng ký; dừng sau khi đã kiểm tra hết các kết nối.
    for (const subscriber of subscribers) send(subscriber, Buffer.from(': heartbeat\n\n'));
  }, heartbeatMs);
  heartbeat.unref();

  /**
 * Lưu sự kiện vào lịch sử 2 MiB rồi gửi tới kết nối cùng dự án và phiên chat nếu có.
   * @param options.projectId Dự án nhận sự kiện.
   * @param [options.data.taskId] Phiên chat nhận sự kiện khi trình duyệt mở stream theo task.
   * @param options.type Tên sự kiện gồm chữ, số, gạch dưới hoặc gạch nối.
   * @param options.data Dữ liệu được mã hóa thành JSON.
   * @param [options.oversizedData] Payload thay thế nếu frame cùng phần đóng khung HTTP vượt ngân sách.
   * @returns Mã sự kiện mới, hoặc null nếu bộ phát đã đóng.
   * @throws ERR_INVALID_EVENT_TYPE nếu tên sự kiện sai định dạng hoặc ERR_SSE_EVENT_TOO_LARGE nếu frame vượt giới hạn.
   */
  function publish({ projectId, type, data, oversizedData }) {
    if (closed) return null;
    if (typeof type !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(type)) throw createFileSystemError('ERR_INVALID_EVENT_TYPE');
    const eventId = epoch + ':' + (eventSequence + 1);
    const textAloneExceedsLimit = typeof data?.text === 'string' && oversizedData !== undefined &&
      Buffer.byteLength(data.text, 'utf8') > CLIENT_LIMIT_BYTES;
    let frame = encode(eventId, type, textAloneExceedsLimit ? oversizedData : data);
    if (oversizedData !== undefined && !textAloneExceedsLimit &&
        frame.length + frame.length.toString(16).length + 4 > CLIENT_LIMIT_BYTES) {
      // Giữ cùng cursor cho thông báo gọn để client tải history một lần theo đúng tin nhắn.
      frame = encode(eventId, type, oversizedData);
    }
    if (frame.length > CLIENT_LIMIT_BYTES) throw createFileSystemError('ERR_SSE_EVENT_TOO_LARGE');
    eventSequence++;
    const taskId = typeof data?.taskId === 'string' ? data.taskId : null;
    ring.push({ eventSequence, frame, projectId, taskId });
    bytes += frame.length;
    // Bỏ bản tin cũ nhất khi bộ đệm phát lại vượt 2 MiB; dừng ngay khi tổng byte đã trong giới hạn.
    while (bytes > RING_LIMIT_BYTES) bytes -= ring.shift().frame.length;
    // Xét từng trình duyệt đã đăng ký và gửi nếu cùng dự án; dừng sau khi đã kiểm tra hết các kết nối.
    // Gửi live frame cho subscriber đúng project và giới hạn task nếu stream chat đã chọn task.
    for (const subscriber of subscribers) {
      const matchesProject = subscriber.projectId === projectId || projectId === 'global-account-pool';
      if (matchesProject && (subscriber.taskId === null || subscriber.taskId === taskId)) send(subscriber, frame);
    }
    return eventId;
  }

  /**
   * Mở SSE cho dự án và phát lại các sự kiện còn giữ sau mã cuối của trình duyệt.
   * @param options.response Phản hồi HTTP dùng cho kết nối SSE.
   * @param [options.sessionId] Phiên Company gắn với kết nối.
   * @param [options.chatTokenHash] Khóa băm riêng của Bearer dùng cho kết nối chat.
   * @param options.projectId Dự án nhận sự kiện.
   * @param [options.taskId] Chỉ nhận sự kiện thuộc phiên chat này.
   * @param [options.lastEventId] Mã sự kiện cuối. Mã từ lần chạy trước hoặc ngoài khoảng phát lại buộc trình duyệt tải lại trạng thái.
   * @returns Hàm gỡ kết nối SSE.
   * @throws ERR_M32_NOT_CONFIGURED nếu bộ phát đã đóng và ERR_INVALID_EVENT_CURSOR nếu mã cuối sai định dạng.
   */
  function attach({ response, sessionId = null, chatTokenHash = null, projectId, taskId = null, lastEventId }) {
    if (closed) throw createFileSystemError('ERR_M32_NOT_CONFIGURED');
    const lastEventCursorMatch = lastEventId === undefined ? null : cursorPattern.exec(lastEventId);
    if (lastEventId !== undefined && (!lastEventCursorMatch || !Number.isSafeInteger(Number(lastEventCursorMatch[2])))) throw createFileSystemError('ERR_INVALID_EVENT_CURSOR');
    const subscriber = { response, sessionId, chatTokenHash, projectId, taskId, queue: [], bytes: 0, blocked: false, detach };
    /**
     * Gỡ kết nối và listener. Khi destroy=true, hủy phản hồi ngay.
     * @param [destroy=false] true để hủy phản hồi thay vì kết thúc bình thường.
     */
    function detach(destroy = false) {
      if (!subscribers.delete(subscriber)) return;
      response.off('drain', drain);
      response.off('close', onEnd);
      response.off('error', onEnd);
      subscriber.queue.length = 0;
      if (destroy) response.destroy();
      else if (!response.destroyed && !response.writableEnded) response.end();
    }
    /** Gỡ kết nối khi phản hồi đóng hoặc báo lỗi. */
    const onEnd = () => detach();
    /** Gửi tiếp frame đã xếp hàng sau khi phản hồi báo có thể ghi thêm. */
    function drain() {
      subscriber.blocked = false;
      // Gửi lần lượt các frame đang chờ khi phản hồi sẵn sàng và kết nối còn hoạt động.
      // Dừng khi hết hàng chờ, phản hồi bị nghẽn hoặc kết nối đã bị gỡ.
      while (!subscriber.blocked && subscriber.queue.length && subscribers.has(subscriber)) {
        const frame = subscriber.queue.shift();
        subscriber.bytes -= frame.length;
        send(subscriber, frame);
      }
    }
    response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff' });
    response.on('drain', drain);
    response.once('close', onEnd);
    response.once('error', onEnd);
    subscribers.add(subscriber);
    response.flushHeaders?.();
    if (response.writableLength > CLIENT_LIMIT_BYTES) {
      detach(true);
      return detach;
    }
    if (!lastEventCursorMatch) {
      send(subscriber, encode(cursor(), 'cursor', { cursor: cursor() }));
      return detach;
    }

    const [, lastEventEpoch, lastEventSequenceText] = lastEventCursorMatch;
    const lastEventSequence = Number(lastEventSequenceText);
    const earliestRetainedEventSequence = ring[0]?.eventSequence ?? eventSequence + 1;
    const requiresResync = lastEventEpoch !== epoch || lastEventSequence < earliestRetainedEventSequence - 1 || lastEventSequence > eventSequence;
    if (requiresResync) {
      // Trình duyệt tải lại trạng thái khi mã sự kiện cuối thuộc tiến trình cũ hoặc nằm ngoài lịch sử giữ lại.
      send(subscriber, encode(cursor(), 'resync-required', { cursor: cursor() }));
      return detach;
    }
    // Đọc từng bản tin còn trong lịch sử để phát lại bản mới hơn mã cuối; dừng sau khi đã xét hết lịch sử.
    for (const eventRecord of ring) {
      if (eventRecord.eventSequence > lastEventSequence && eventRecord.projectId === projectId &&
        (taskId === null || eventRecord.taskId === taskId)) send(subscriber, eventRecord.frame);
    }
    return detach;
  }

  /** Ngắt SSE Company của phiên khi đổi binding hoặc đăng xuất. */
  function revokeSession(sessionId) {
    // Bỏ qua SSE chat vì chúng thuộc khóa Bearer, không thuộc binding Company.
    for (const subscriber of subscribers) if (subscriber.chatTokenHash === null && subscriber.sessionId === sessionId) subscriber.detach(true);
  }

  /** Ngắt mọi SSE chat của đúng Bearer sau khi token đã được băm ở runtime. */
  function revokeChatToken(chatTokenHash) {
    // Duyệt đủ các kết nối để cùng một Bearer đóng mọi stream chat đang mở.
    for (const subscriber of subscribers) if (subscriber.chatTokenHash === chatTokenHash) subscriber.detach(true);
  }

  /** Dừng heartbeat, gỡ mọi kết nối SSE và xóa lịch sử sự kiện. */
  function close() {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    // Gỡ từng trình duyệt còn kết nối; dừng khi đã duyệt hết các kết nối.
    for (const subscriber of subscribers) subscriber.detach(true);
    ring.length = 0;
  }
  return { publish, attach, revokeSession, revokeChatToken, close, cursor };
}

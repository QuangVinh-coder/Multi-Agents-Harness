/** Gọi API trên cùng origin và giữ mã lỗi backend để thao tác có thể xử lý chính xác. */
import { isNonemptyText, isRecord } from '../contracts/workspace_state.ts';

export class HarnessRequestError extends Error {
  constructor(readonly status: number, readonly code: string) {
    const messages: Record<number, string> = {
      401: 'Thông tin đăng nhập không hợp lệ hoặc phiên đã hết hạn.',
      403: 'Máy chủ từ chối quyền thực hiện thao tác này.',
      429: 'Máy chủ đang giới hạn yêu cầu. Hãy thử lại sau.',
    };
    const accountMessages: Record<string, string> = {
      ERROR_ACCOUNT_SIGN_IN_UNAVAILABLE: 'Không tìm thấy codex.exe native hoặc môi trường đăng nhập Codex chưa sẵn sàng. Hãy kiểm tra cài đặt Codex CLI rồi thử lại.',
      ERROR_ANTIGRAVITY_NATIVE_UNAVAILABLE: 'Không tìm thấy agy.exe trên Windows. Hãy kiểm tra cài đặt Antigravity CLI.',
      ERROR_ANTIGRAVITY_NATIVE_SIGN_IN_REQUIRED: 'Chưa phát hiện phiên đăng nhập Antigravity hợp lệ trên Windows. Hãy đăng nhập Antigravity CLI (agy) rồi thử lại.',
      ERROR_ANTIGRAVITY_NATIVE_SINGLE_ACCOUNT_LIMIT: 'Windows agy.exe chỉ hỗ trợ một tài khoản gốc. Để thêm nhiều tài khoản Antigravity độc lập, hãy cấu hình hồ sơ WSL2.',
    };
    super(`${(Object.hasOwn(accountMessages, code) ? accountMessages[code] : messages[status]) ?? 'Máy chủ không hoàn tất thao tác.'} (${code})`);
    this.name = 'HarnessRequestError';
  }
}

interface HarnessRequestOptions {
  body?: object | Blob;
  signal?: AbortSignal;
  contentType?: string;
}

/** Ghép query bằng URLSearchParams để định danh và đường dẫn được mã hóa một lần. */
export function endpoint(pathname: string, query: Record<string, string | null | undefined>): string {
  const search = new URLSearchParams();
  // Bỏ trường không có giá trị, ví dụ projectId khi bể tài khoản ở Standby.
  for (const [key, value] of Object.entries(query)) {
    if (value != null) search.set(key, value);
  }
  return search.size ? `${pathname}?${search}` : pathname;
}

/** Tạo HTTP client cố định theo phiên đăng nhập; phiên cũ không đổi sang token của phiên mới. */
export function createHarnessClient(authorizationToken: string | null, onUnauthorized?: () => void) {
  /** Gửi Bearer cho đúng API cùng origin và giải mã lỗi trước khi chuyển dữ liệu cho caller. */
  async function send(pathname: string, { body, signal, contentType }: HarnessRequestOptions = {}) {
    if (!pathname.startsWith('/api/') || pathname.includes('\\')) throw new Error('Đường dẫn API không hợp lệ.');
    const headers = new Headers();
    if (authorizationToken) headers.set('Authorization', `Bearer ${authorizationToken}`);
    if (body !== undefined) headers.set('Content-Type', contentType ?? 'application/json');
    const response = await fetch(pathname, {
      headers, signal, redirect: 'error', cache: 'no-store', method: body === undefined ? 'GET' : 'POST',
      body: body === undefined ? undefined : body instanceof Blob ? body : JSON.stringify(body),
    });
    if (!response.ok) {
      let responseBody: unknown;
      try { responseBody = await response.json(); } catch { responseBody = null; }
      const code = isRecord(responseBody) && isNonemptyText(responseBody.error) ? responseBody.error : `HTTP_${response.status}`;
      if (response.status === 401 && !signal?.aborted) onUnauthorized?.();
      throw new HarnessRequestError(response.status, code);
    }
    return response;
  }

  /** Đọc JSON với kiểu unknown; caller kiểm shape trước khi dùng làm dữ liệu giao diện. */
  async function request(pathname: string, options?: HarnessRequestOptions): Promise<unknown> {
    const responseBody: unknown = await (await send(pathname, options)).json();
    if (!isRecord(responseBody) || responseBody.ok !== true) {
      throw new Error('Phản hồi API không đúng định dạng.');
    }
    return responseBody;
  }

  return { request, send, authorizationToken };
}

export type HarnessClient = ReturnType<typeof createHarnessClient>;

/** Tạo mã yêu cầu ngẫu nhiên cả trên listener LAN dùng HTTP, nơi randomUUID có thể không có. */
export function createRequestIdentifier() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Ưu tiên thông báo đã có mã lỗi backend hoặc dùng tiếng Việt cho lỗi mạng. */
export function describeRequestError(error: unknown) {
  if (error instanceof TypeError) return 'Không kết nối được máy chủ Harness. Hãy thử lại.';
  return error instanceof Error ? error.message : 'Không hoàn tất được thao tác.';
}

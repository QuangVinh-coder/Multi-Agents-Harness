/** Giao tiếp với vỏ Tauri v2 khi giao diện chạy trong ứng dụng desktop, fallback an toàn trên trình duyệt. */

interface TauriInternalsBridge {
  invoke: (command: string, argumentsMap?: Record<string, unknown>) => Promise<unknown>;
}

/** Giao diện nền tảng thống nhất cho các thao tác cửa sổ, kéo titlebar và mở liên kết ngoài. */
export interface HarnessPlatformBridge {
  readonly isDesktopShell: boolean;
  minimizeWindow: () => Promise<void>;
  toggleMaximizeWindow: () => Promise<void>;
  closeWindow: () => Promise<void>;
  startWindowDrag: () => Promise<void>;
  openExternalUrl: (targetUrl: string) => Promise<void>;
}

/** Kiểm tra runtime hiện tại có bridge của Tauri v2 hay không mà không dùng ép kiểu any. */
function readTauriInternalsBridge(): TauriInternalsBridge | null {
  if (typeof window === 'undefined') return null;
  const candidate = Reflect.get(window, '__TAURI_INTERNALS__');
  if (!candidate || typeof candidate !== 'object') return null;
  const invokeMethod = Reflect.get(candidate, 'invoke');
  if (typeof invokeMethod !== 'function') return null;
  return {
    invoke: (command: string, argumentsMap?: Record<string, unknown>) =>
      Promise.resolve(invokeMethod.call(candidate, command, argumentsMap)),
  };
}

/** Cho biết giao diện đang chạy bên trong ứng dụng Tauri desktop. */
export function isDesktopShellAvailable(): boolean {
  return typeof window !== 'undefined' && readTauriInternalsBridge() !== null;
}

/** Dùng lệnh plugin cửa sổ đã cấp quyền cho trang Harness do Node phục vụ trên loopback. */
async function invokeWindowCommand(command: string, argumentsMap?: Record<string, unknown>): Promise<void> {
  const bridge = readTauriInternalsBridge();
  if (!bridge) return;
  try {
    await bridge.invoke(command, argumentsMap);
  } catch (error) {
    console.error('Không thể thực hiện lệnh điều khiển cửa sổ Tauri.', error);
  }
}

/** Thu cửa sổ desktop xuống thanh tác vụ. */
export function minimizeDesktopWindow(): void {
  void invokeWindowCommand('plugin:window|minimize');
}

/** Phóng to hoặc đưa cửa sổ desktop về kích thước trước đó. */
export function toggleMaximizeDesktopWindow(): void {
  void invokeWindowCommand('plugin:window|toggle_maximize');
}

/** Đóng cửa sổ desktop qua vòng đời của Tauri. */
export function closeDesktopWindow(): void {
  void invokeWindowCommand('plugin:window|close');
}

/** Giao thao tác kéo thanh tiêu đề cho hệ điều hành. */
export function startDraggingDesktopWindow(): void {
  void invokeWindowCommand('plugin:window|start_dragging');
}

/** Mở liên kết http/https bên ngoài qua Tauri nếu chạy desktop, fallback tab mới trên trình duyệt. */
export async function openExternalUrl(targetUrl: string): Promise<void> {
  const trimmed = targetUrl.trim();
  if (!/^https?:\/\//iu.test(trimmed)) return;
  const bridge = readTauriInternalsBridge();
  if (bridge) {
    await invokeWindowCommand('open_external_url', { url: trimmed });
    return;
  }
  if (typeof window !== 'undefined') {
    window.open(trimmed, '_blank', 'noopener,noreferrer');
  }
}

/** Tạo bridge nền tảng dùng chung cho toàn bộ màn hình desktop Harness. */
export function createHarnessPlatformBridge(): HarnessPlatformBridge {
  return {
    isDesktopShell: isDesktopShellAvailable(),
    minimizeWindow: () => invokeWindowCommand('plugin:window|minimize'),
    toggleMaximizeWindow: () => invokeWindowCommand('plugin:window|toggle_maximize'),
    closeWindow: () => invokeWindowCommand('plugin:window|close'),
    startWindowDrag: () => invokeWindowCommand('plugin:window|start_dragging'),
    openExternalUrl,
  };
}

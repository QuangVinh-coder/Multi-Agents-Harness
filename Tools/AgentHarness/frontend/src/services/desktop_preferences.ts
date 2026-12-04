/** Lưu bố cục Desktop theo phiên bản, tách khỏi thông tin xác thực. */
import { isNonemptyText, isRecord } from '../contracts/workspace_state.ts';

export interface RoleRoute {
  provider: string;
  model: string;
  effort: string;
}

export interface ProjectRouting {
  preset: string;
  routes: Record<string, RoleRoute>;
}

export interface DesktopPreferences {
  version: 1;
  theme: 'dark' | 'light';
  sidebarWidth: number;
  controlWidth: number;
  sidebarCollapsed: boolean;
  controlCollapsed: boolean;
  fullscreen: 'none' | 'chat' | 'control';
}

export const desktopPreferenceKey = 'harness.desktop.preferences';
export const roleRoutingKey = 'harness.desktop.roleRouting.v1';
const defaults: DesktopPreferences = {
  version: 1, theme: 'dark', sidebarWidth: 244, controlWidth: 310,
  sidebarCollapsed: false, controlCollapsed: false, fullscreen: 'none',
};

/** Bảo toàn mức tối thiểu của hai panel và dành chỗ cho vùng nội dung trên viewport hẹp. */
export function clampDesktopPreferences(preferences: DesktopPreferences, viewportWidth: number): DesktopPreferences {
  const width = Number.isFinite(viewportWidth) ? Math.floor(viewportWidth) : 1024;
  const panelBudget = Math.max(418, width - 336);
  const requestedSidebarWidth = Number.isFinite(preferences.sidebarWidth) ? preferences.sidebarWidth : defaults.sidebarWidth;
  const requestedControlWidth = Number.isFinite(preferences.controlWidth) ? preferences.controlWidth : defaults.controlWidth;
  const sidebarWidth = Math.min(400, panelBudget - 238, Math.max(180, Math.round(requestedSidebarWidth)));
  const controlWidth = Math.min(488, panelBudget - sidebarWidth, Math.max(238, Math.round(requestedControlWidth)));
  return { ...preferences, sidebarWidth, controlWidth };
}

/** Chỉ dùng dữ liệu đúng phiên bản và đúng kiểu. Storage bị chặn vẫn mở Desktop với mặc định. */
export function readDesktopPreferences(storage: Pick<Storage, 'getItem'>, viewportWidth: number): DesktopPreferences {
  try {
    const serialized = storage.getItem(desktopPreferenceKey);
    const value: unknown = serialized === null ? null : JSON.parse(serialized);
    if (isDesktopPreferences(value)) return clampDesktopPreferences(value, viewportWidth);
  } catch {
    // Mặc định cũng phải được clamp theo kích thước cửa sổ hiện tại.
  }
  return clampDesktopPreferences(defaults, viewportWidth);
}

/** Xác thực toàn bộ dữ liệu bố cục trước khi dùng các giá trị do localStorage trả về. */
function isDesktopPreferences(value: unknown): value is DesktopPreferences {
  return typeof value === 'object' && value !== null && 'version' in value && value.version === 1 &&
    'theme' in value && (value.theme === 'dark' || value.theme === 'light') &&
    'sidebarWidth' in value && typeof value.sidebarWidth === 'number' && Number.isFinite(value.sidebarWidth) &&
    'controlWidth' in value && typeof value.controlWidth === 'number' && Number.isFinite(value.controlWidth) &&
    'sidebarCollapsed' in value && typeof value.sidebarCollapsed === 'boolean' &&
    'controlCollapsed' in value && typeof value.controlCollapsed === 'boolean' &&
    'fullscreen' in value && (value.fullscreen === 'none' || value.fullscreen === 'chat' || value.fullscreen === 'control');
}

/** Ghi bố cục đã kiểm giới hạn. Khi trình duyệt chặn ghi, bố cục vẫn có hiệu lực trong phiên hiện tại. */
export function writeDesktopPreferences(storage: Pick<Storage, 'setItem'>, preferences: DesktopPreferences) {
  try {
    storage.setItem(desktopPreferenceKey, JSON.stringify(preferences));
  } catch {
    // Trình duyệt có thể vô hiệu hóa lưu trữ hoặc đã hết dung lượng.
  }
}

/** Một vai chưa được gán có thể có provider và model rỗng. */
function isRoleRoute(value: unknown): value is RoleRoute {
  return isRecord(value) && typeof value.provider === 'string' &&
    typeof value.model === 'string' && typeof value.effort === 'string';
}

/** Kiểm từng dự án trước khi khôi phục preset và các lựa chọn model. */
function isProjectRouting(value: unknown): value is ProjectRouting {
  return isRecord(value) && isNonemptyText(value.preset) && isRecord(value.routes) &&
    Object.values(value.routes).every(isRoleRoute);
}

/** Bỏ từng dự án có dữ liệu lỗi. Storage bị chặn thì dùng cấu hình mặc định. */
export function readProjectRouting(storage: Pick<Storage, 'getItem'>): Map<string, ProjectRouting> {
  try {
    const serialized = storage.getItem(roleRoutingKey);
    const value: unknown = serialized === null ? null : JSON.parse(serialized);
    if (isRecord(value)) return new Map(Object.entries(value).flatMap(([identifier, routing]) =>
      isNonemptyText(identifier) && isProjectRouting(routing) ? [[identifier, routing]] : []));
  } catch {
    // Vẫn cho chỉnh cấu hình trong phiên hiện tại nếu không đọc được storage.
  }
  return new Map();
}

/** Đọc bản mới nhất trước khi ghi để giữ các dự án vừa được chỉnh ở tab khác. */
export function writeProjectRouting(storage: Pick<Storage, 'getItem' | 'setItem'>, identifier: string, routing: ProjectRouting) {
  const savedRoutes = readProjectRouting(storage).set(identifier, routing);
  try { storage.setItem(roleRoutingKey, JSON.stringify(Object.fromEntries(savedRoutes))); }
  catch { /* Cấu hình vẫn có hiệu lực trong phiên hiện tại. */ }
}

/** Các hàm thuần lọc danh mục cài đặt và tạo danh sách hàng cấu hình giao diện để kiểm thử độc lập trên Node 24. */
import type { EditorialIconKey } from '../../orchestrator/icons/editorial_icons.tsx';
import type { DesktopPreferences } from '../../services/desktop_preferences.ts';

export type SettingsCategory = 'appearance' | 'accounts' | 'routing' | 'remote' | 'tools';

export interface SettingsCategoryItem {
  key: SettingsCategory;
  label: string;
  description: string;
  iconKey: EditorialIconKey;
  keywords: readonly string[];
}

export const SETTINGS_CATEGORIES: readonly SettingsCategoryItem[] = [
  {
    key: 'appearance',
    label: 'Giao diện',
    description: 'Chế độ sáng/tối và hiển thị panel',
    iconKey: 'SlidersHorizontal',
    keywords: ['theme', 'dark', 'light', 'sidebar', 'control', 'focus', 'màu', 'sáng', 'tối', 'giao diện'],
  },
  {
    key: 'accounts',
    label: 'Tài khoản và hạn mức',
    description: 'Hồ sơ Codex, Antigravity và chính sách xoay',
    iconKey: 'Users',
    keywords: ['account', 'quota', 'profile', 'rotation', 'codex', 'antigravity', 'tài khoản', 'hạn mức'],
  },
  {
    key: 'routing',
    label: 'Phân vai và model',
    description: 'Model mặc định và mức suy luận theo vai',
    iconKey: 'Layers',
    keywords: ['routing', 'role', 'model', 'effort', 'preset', 'phân vai', 'suy luận'],
  },
  {
    key: 'remote',
    label: 'Truy cập từ xa',
    description: 'Tailscale, LAN, mã QR và token phiên',
    iconKey: 'Smartphone',
    keywords: ['remote', 'tailscale', 'lan', 'qr', 'token', 'từ xa', 'di động'],
  },
  {
    key: 'tools',
    label: 'Luật và công cụ',
    description: 'Rules, Skills, nhật ký và Startup Doctor',
    iconKey: 'Wrench',
    keywords: ['rules', 'skills', 'doctor', 'tools', 'luật', 'công cụ', 'nhật ký'],
  },
];

function normalizeSearchText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase()
    .trim();
}

/** Lọc danh sách danh mục cài đặt theo từ khóa tiếng Việt không dấu hoặc có dấu. */
export function filterSettingsCategories(
  query: string,
  categories: readonly SettingsCategoryItem[] = SETTINGS_CATEGORIES,
): SettingsCategoryItem[] {
  const normalizedQuery = normalizeSearchText(query);
  if (!normalizedQuery) return [...categories];

  return categories.filter((category) => {
    const searchableParts = [category.key, category.label, category.description, ...category.keywords];
    return searchableParts.some((part) => normalizeSearchText(part).includes(normalizedQuery));
  });
}

export interface AppearanceToggleRowDescriptor {
  id: string;
  testId: string;
  iconKey: EditorialIconKey;
  label: string;
  description: string;
  checked: boolean;
  buildPreferencePatch: (nextChecked: boolean) => Partial<DesktopPreferences>;
}

/** Tạo danh sách các hàng công tắc cho mục Giao diện từ `DesktopPreferences` hiện tại. */
export function buildAppearanceSettingsRows(preferences: DesktopPreferences): AppearanceToggleRowDescriptor[] {
  return [
    {
      id: 'control-center-visibility',
      testId: 'settings-toggle-control-collapsed',
      iconKey: 'PanelRight',
      label: 'Hiển thị panel Control Center bên phải',
      description: 'Khi tắt, vùng giữa dành trọn cho Board, Chat hoặc Usage.',
      checked: !preferences.controlCollapsed,
      buildPreferencePatch: (nextChecked) => ({
        controlCollapsed: !nextChecked,
        fullscreen: 'none',
      }),
    },
    {
      id: 'sidebar-visibility',
      testId: 'settings-toggle-sidebar-collapsed',
      iconKey: 'PanelLeft',
      label: 'Hiển thị thanh bên Dự án và Phiên',
      description: 'Có thể thu gọn nhanh từ nút ở góc trên bên trái.',
      checked: !preferences.sidebarCollapsed,
      buildPreferencePatch: (nextChecked) => ({
        sidebarCollapsed: !nextChecked,
        fullscreen: 'none',
      }),
    },
    {
      id: 'focus-mode',
      testId: 'settings-toggle-focus-mode',
      iconKey: 'LayoutGrid',
      label: 'Chế độ tập trung khung nội dung chính',
      description: 'Ẩn tạm thời các panel phụ để mở rộng không gian làm việc.',
      checked: preferences.fullscreen === 'chat',
      buildPreferencePatch: (nextChecked) => ({
        fullscreen: nextChecked ? 'chat' : 'none',
      }),
    },
  ];
}

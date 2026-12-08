/**
 * Thanh tìm kiếm danh mục và mục cài đặt chuyển thể từ Orchestrator
 * (`D:\Harness-Orchestrator-Lab\frontend\src\renderer\components\settings\SettingsSearch.tsx`,
 * Apache-2.0 §4(b), commit 3bb5062).
 * Thay đổi: dùng `EditorialIcon` và `Input` qua relative import, chuẩn hóa tên theo BR-026.
 */
import type { ReactNode } from 'react';
import { EditorialIcon } from '../icons/editorial_icons.tsx';
import { Input } from '../ui/input.tsx';

export interface SettingsSearchProperties {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  ariaLabel: string;
  trailing?: ReactNode;
  testId?: string;
}

/** Ô tìm kiếm chuẩn Orchestrator dùng trong thanh bên hoặc đầu nhóm cài đặt. */
export function SettingsSearch({
  value,
  onChange,
  placeholder,
  ariaLabel,
  trailing,
  testId = 'settings-search-input',
}: SettingsSearchProperties) {
  return (
    <div className="flex items-center gap-2 pb-2">
      <div className="relative min-w-0 flex-1">
        <EditorialIcon
          iconKey="Search"
          className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-settings-muted"
        />
        <Input
          aria-label={ariaLabel}
          data-testid={testId}
          className="h-control-form rounded-md border border-(--color-border-settings-input) bg-(--color-bg-settings-input) pl-9 pr-3 text-settings-label placeholder:text-settings-muted"
          onChange={(event) => onChange(event.target.value)}
          placeholder={placeholder}
          type="search"
          value={value}
        />
      </div>
      {trailing}
    </div>
  );
}

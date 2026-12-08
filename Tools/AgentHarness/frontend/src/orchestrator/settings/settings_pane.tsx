/**
 * Bố cục 2 cột Rail trái + Thân phải cho Cài đặt, chuyển thể từ Orchestrator
 * (`D:\Harness-Orchestrator-Lab\frontend\src\renderer\components\SettingsDialog.tsx`,
 * Apache-2.0 §4(b), commit 3bb5062).
 * Thay đổi: gỡ Radix Dialog portal, Zustand, React Query và `aoBridge`; nối phím Escape và
 * trạng thái lưu trực tiếp qua props Harness; chuẩn hóa định danh theo BR-026.
 */
import { useEffect, type ReactNode } from 'react';
import { EditorialIcon, type EditorialIconKey } from '../icons/editorial_icons.tsx';
import { cn } from '../shared_utilities.ts';
import { Button } from '../ui/button.tsx';
import { NAV_ROW_HIGHLIGHT_HOST_CLASS, NavRowHighlight } from '../ui/nav_row_highlight.tsx';
import { SettingsPageTitleContext, SettingsSaveStatus, type SettingsSavePhase } from './settings_primitives.tsx';

export interface SettingsNavigationItem {
  key: string;
  label: string;
  description?: string;
  iconKey: EditorialIconKey;
  active: boolean;
  disabled?: boolean;
  testId?: string;
  onSelect: () => void;
}

export interface SettingsPaneProperties {
  railTitle?: string;
  activeTitle: string;
  activeDescription?: string;
  navigationItems: readonly SettingsNavigationItem[];
  searchSlot?: ReactNode;
  searchQuery?: string;
  onClearSearch?: () => void;
  savePhase?: SettingsSavePhase;
  saveErrorMessage?: string | null;
  onRetrySave?: () => void;
  onClose: () => void;
  testId?: string;
  children: ReactNode;
}

/** Khung Cài đặt 2 cột chuẩn Orchestrator: danh mục + tìm kiếm bên trái, tiêu đề + nội dung cuộn bên phải. */
export function SettingsPane({
  railTitle = 'Cài đặt',
  activeTitle,
  activeDescription,
  navigationItems,
  searchSlot,
  searchQuery = '',
  onClearSearch,
  savePhase = 'idle',
  saveErrorMessage,
  onRetrySave,
  onClose,
  testId = 'settings-panel',
  children,
}: SettingsPaneProperties) {
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return;
      const targetElement = event.target instanceof Element ? event.target : null;
      if (targetElement?.closest('[data-settings-inline-edit]')) return;
      const focusedElement = document.activeElement instanceof Element ? document.activeElement : null;
      const popupSelector = '[role="menu"], [role="listbox"], [role="dialog"], [data-radix-popper-content-wrapper]';
      if (targetElement?.closest(popupSelector) || focusedElement?.closest(popupSelector)) return;

      if (searchQuery && onClearSearch) {
        event.preventDefault();
        onClearSearch();
        return;
      }
      event.preventDefault();
      onClose();
    };

    document.addEventListener('keydown', handleKeyDown, true);
    return () => document.removeEventListener('keydown', handleKeyDown, true);
  }, [onClearSearch, onClose, searchQuery]);

  return (
    <SettingsPageTitleContext.Provider value={activeTitle}>
      <section
        className="flex min-h-0 flex-1 flex-col overflow-hidden bg-card text-foreground md:flex-row"
        data-testid={testId}
        aria-label="Cài đặt hệ thống"
      >
        <aside className="flex w-full shrink-0 flex-col border-b border-(--color-border-settings-dialog-header) bg-card md:w-64 md:border-b-0 md:border-r">
          <div className="px-3 pb-1.5 pt-3">
            <p className="px-1 text-2xs font-medium tracking-normal text-muted-foreground/70">{railTitle}</p>
          </div>
          {searchSlot ? <div className="px-2.5">{searchSlot}</div> : null}
          <nav aria-label="Danh mục cài đặt" className="flex flex-col gap-0.5 px-2 pb-2">
            {navigationItems.length > 0 ? (
              navigationItems.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  aria-current={item.active ? 'page' : undefined}
                  data-active={item.active}
                  data-testid={item.testId}
                  disabled={item.disabled}
                  onClick={item.onSelect}
                  className={cn(
                    NAV_ROW_HIGHLIGHT_HOST_CLASS,
                    'flex h-8 w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 text-left text-sm font-medium text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50',
                  )}
                >
                  <NavRowHighlight active={item.active} disabled={item.disabled} />
                  <EditorialIcon iconKey={item.iconKey} className="relative z-[1] size-4 shrink-0" />
                  <span className="relative z-[1] min-w-0 flex-1 truncate">{item.label}</span>
                </button>
              ))
            ) : (
              <p className="px-2.5 py-3 text-xs text-settings-muted" data-testid="settings-search-empty">
                Không tìm thấy mục phù hợp.
              </p>
            )}
          </nav>
          <div className="mt-auto hidden md:block">
            <SettingsSaveStatus phase={savePhase} errorMessage={saveErrorMessage} onRetry={onRetrySave} />
          </div>
        </aside>

        <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-card">
          <header className="flex shrink-0 items-center justify-between gap-4 border-b border-(--color-border-settings-dialog-header) px-6 py-3.5">
            <div className="min-w-0">
              <h2 className="truncate text-base font-medium leading-6 text-settings-title">{activeTitle}</h2>
              {activeDescription ? (
                <p className="truncate text-xs leading-4 text-settings-muted">{activeDescription}</p>
              ) : null}
            </div>
            <div className="flex shrink-0 items-center gap-3">
              <SettingsSaveStatus phase={savePhase} errorMessage={saveErrorMessage} onRetry={onRetrySave} compact />
              <Button
                type="button"
                variant="quiet"
                size="sm"
                data-testid="settings-close"
                aria-label="Đóng cài đặt"
                onClick={onClose}
              >
                <EditorialIcon iconKey="X" className="size-4" />
                <span>Đóng</span>
              </Button>
            </div>
          </header>

          <div className="settings-thin-scrollbar min-h-0 flex-1 overflow-y-auto">
            <div className="settings-dialog-body mx-auto flex w-full max-w-4xl flex-col gap-6 px-6 pb-12 pt-5">
              {children}
            </div>
          </div>
        </div>
      </section>
    </SettingsPageTitleContext.Provider>
  );
}

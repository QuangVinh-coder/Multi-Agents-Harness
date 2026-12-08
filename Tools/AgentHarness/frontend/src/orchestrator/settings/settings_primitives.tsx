/**
 * Các thành phần cài đặt chuẩn Orchestrator (SettingsSection, SettingsRow, SettingsInlineInput, SettingsSaveStatus)
 * chuyển thể từ `D:\Harness-Orchestrator-Lab` (`SettingsSection.tsx`, `SettingsRow.tsx`, `SettingsDialog.tsx`,
 * Apache-2.0 §4(b), commit 3bb5062).
 * Thay đổi: gỡ `useTranslation`/`AppIcon`, nối qua `EditorialIcon` và `cn`, chuẩn hóa định danh theo BR-026.
 */
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type HTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { EditorialIcon, type EditorialIconKey } from '../icons/editorial_icons.tsx';
import { cn } from '../shared_utilities.ts';
import { Button } from '../ui/button.tsx';

/** Ngữ cảnh tiêu đề trang cài đặt để ẩn tiêu đề section nếu trùng với tiêu đề trang. */
export const SettingsPageTitleContext = createContext<string | null>(null);

function repeatsPageTitle(title: string, pageTitle: string | null): boolean {
  if (!pageTitle) return false;
  return title.trim().toLocaleLowerCase() === pageTitle.trim().toLocaleLowerCase();
}

export interface SettingsSectionProperties {
  title: string;
  sectionId?: string;
  titleHidden?: boolean;
  description?: ReactNode;
  grouped?: boolean;
  toolbar?: ReactNode;
  action?: ReactNode;
  titleAction?: ReactNode;
  testId?: string;
  groupClassName?: string;
  children: ReactNode;
}

/** Nhóm các hàng cài đặt trong thẻ `.settings-grouped-rows` hoặc danh sách dọc có tiêu đề và mô tả. */
export function SettingsSection({
  title,
  sectionId,
  titleHidden,
  description,
  grouped,
  toolbar,
  action,
  titleAction,
  testId,
  groupClassName,
  children,
}: SettingsSectionProperties) {
  const pageTitle = useContext(SettingsPageTitleContext);
  const showTitle = !titleHidden && !repeatsPageTitle(title, pageTitle);
  const heading = <h2 className="min-w-0 text-sm font-medium leading-5 text-foreground">{title}</h2>;
  const body = (
    <div
      className={cn(
        'w-full',
        grouped ? 'settings-grouped-rows flex w-full flex-col' : 'flex w-full flex-col gap-1.5',
        grouped && groupClassName,
      )}
    >
      {children}
    </div>
  );

  return (
    <section
      className="flex w-full flex-col items-stretch gap-(--size-settings-section-inner-gap)"
      data-testid={testId ?? (sectionId ? 'settings-section' : undefined)}
      data-section={sectionId}
    >
      {action || (showTitle && titleAction) ? (
        <div className="flex h-5 items-center justify-between gap-3 px-(--settings-row-inset)">
          {!showTitle ? (
            <span />
          ) : titleAction ? (
            <div className="flex min-w-0 items-center gap-0.5">
              {heading}
              {titleAction}
            </div>
          ) : (
            heading
          )}
          {action ? <div className="flex shrink-0 items-center">{action}</div> : null}
        </div>
      ) : showTitle ? (
        <h2 className="px-(--settings-row-inset) text-sm font-medium leading-5 text-foreground">{title}</h2>
      ) : null}
      {showTitle && description ? (
        <p className="-mt-2 px-(--settings-row-inset) text-pretty text-xs leading-4 text-settings-muted">{description}</p>
      ) : null}
      {toolbar !== undefined ? (
        <div className="flex w-full flex-col">
          {toolbar}
          {body}
        </div>
      ) : (
        body
      )}
    </section>
  );
}

function SettingsRowLabel({
  iconKey,
  leading,
  label,
  description,
}: {
  iconKey?: EditorialIconKey;
  leading?: ReactNode;
  label: ReactNode;
  description?: ReactNode;
}) {
  const lead = leading ? <div className="flex shrink-0 items-center self-center">{leading}</div> : null;
  if (description === undefined) {
    return (
      <div className="flex min-w-0 flex-1 items-center gap-(--size-settings-row-icon-gap)">
        {lead}
        {iconKey ? <EditorialIcon iconKey={iconKey} className="size-4 shrink-0 text-settings-muted" /> : null}
        <span className="min-w-0 truncate text-sm leading-5 text-settings-label">{label}</span>
      </div>
    );
  }
  return (
    <div className="flex min-w-0 flex-1 items-start gap-(--size-settings-row-icon-gap)">
      {lead}
      {iconKey ? <EditorialIcon iconKey={iconKey} className="mt-[2.5px] size-4 shrink-0 text-settings-muted" /> : null}
      <div className="min-w-0 flex-1">
        <div className="text-sm leading-5 text-settings-label">{label}</div>
        <div className="mt-0.5 text-pretty text-xs leading-4 text-settings-muted">{description}</div>
      </div>
    </div>
  );
}

export interface SettingsRowProperties extends Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  iconKey?: EditorialIconKey;
  leading?: ReactNode;
  label: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  className?: string;
}

/** Một hàng cài đặt chuẩn: nhãn + mô tả bên trái, vùng điều khiển căn phải tối đa 60% chiều rộng. */
export function SettingsRow({
  iconKey,
  leading,
  label,
  description,
  children,
  className,
  ...restAttributes
}: SettingsRowProperties) {
  return (
    <div {...restAttributes} className={cn('settings-row-bar', className)}>
      <SettingsRowLabel iconKey={iconKey} leading={leading} label={label} description={description} />
      <div
        className={cn(
          'flex max-w-[60%] shrink-0 items-center justify-end [--size-settings-inline-input-max-percent:100%] [--size-settings-row-value-max-percent:100%]',
          description !== undefined && 'self-center',
        )}
      >
        {children}
      </div>
    </div>
  );
}

export interface SettingsInlineInputProperties {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  onCommit?: (value: string) => void;
  onCancel?: () => void;
  placeholder?: string;
  className?: string;
}

/** Hiển thị giá trị tĩnh kèm nút bút chì; chuyển sang ô nhập liệu khi người dùng nhấn. */
export function SettingsInlineInput({
  id,
  label,
  value,
  onChange,
  onCommit,
  onCancel,
  placeholder,
  className,
}: SettingsInlineInputProperties) {
  const [editing, setEditing] = useState(false);
  const inputReference = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!editing) return;
    const inputElement = inputReference.current;
    if (!inputElement) return;
    inputElement.focus();
    inputElement.select();
  }, [editing]);

  const finishEditing = () => {
    setEditing(false);
    onCommit?.(value);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      finishEditing();
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      setEditing(false);
      onCancel?.();
    }
  };

  if (!editing) {
    return (
      <button
        type="button"
        className={cn('settings-inline-edit-trigger inline-flex items-center gap-1.5 text-sm text-settings-muted hover:text-foreground', className)}
        aria-label={`Chỉnh sửa ${label}`}
        onClick={() => setEditing(true)}
      >
        <span className="settings-row-value truncate" title={value || placeholder}>
          {value || placeholder}
        </span>
        <EditorialIcon iconKey="Pencil" className="settings-inline-edit-icon size-3.5" />
      </button>
    );
  }

  return (
    <input
      ref={inputReference}
      id={id}
      data-settings-inline-edit=""
      aria-label={label}
      className={cn(
        'settings-inline-edit-input h-7 rounded-md border border-(--color-border-settings-input) bg-(--color-bg-settings-input) px-2 text-sm text-settings-label outline-none',
        className,
      )}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      onBlur={finishEditing}
      onKeyDown={handleKeyDown}
      placeholder={placeholder}
    />
  );
}

export interface SettingsInputRowProperties extends SettingsInlineInputProperties {
  iconKey?: EditorialIconKey;
}

/** Hàng cài đặt tích hợp sẵn ô nhập liệu chỉnh sửa tại chỗ. */
export function SettingsInputRow({
  iconKey,
  label,
  id,
  value,
  onChange,
  onCommit,
  onCancel,
  placeholder,
  className,
}: SettingsInputRowProperties) {
  return (
    <SettingsRow iconKey={iconKey} label={label}>
      <SettingsInlineInput
        id={id}
        label={label}
        value={value}
        onChange={onChange}
        onCommit={onCommit}
        onCancel={onCancel}
        placeholder={placeholder}
        className={className}
      />
    </SettingsRow>
  );
}

export type SettingsSavePhase = 'idle' | 'saving' | 'saved' | 'failed';

export interface SettingsSaveStatusProperties {
  phase: SettingsSavePhase;
  errorMessage?: string | null;
  onRetry?: () => void;
  compact?: boolean;
}

/** Hiển thị trạng thái lưu cài đặt (Đã lưu / Đang lưu / Lỗi kèm nút thử lại). */
export function SettingsSaveStatus({
  phase,
  errorMessage,
  onRetry,
  compact = false,
}: SettingsSaveStatusProperties) {
  if (phase === 'idle') return null;

  if (compact) {
    return (
      <div className="flex items-center gap-1.5 text-xs" role="status" aria-live="polite" data-testid="settings-save-status">
        {phase === 'failed' ? (
          <span className="inline-flex items-center gap-1 text-destructive" role="alert">
            <EditorialIcon iconKey="ShieldAlert" className="size-3.5 shrink-0" />
            <span>{errorMessage || 'Lưu thất bại'}</span>
          </span>
        ) : phase === 'saving' ? (
          <span className="inline-flex items-center gap-1 text-settings-muted">
            <EditorialIcon iconKey="RefreshCw" className="size-3.5 shrink-0 animate-spin" />
            <span>Đang lưu...</span>
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 text-settings-muted">
            <EditorialIcon iconKey="CircleCheck" className="size-3.5 shrink-0 text-emerald-500" />
            <span>Đã lưu</span>
          </span>
        )}
      </div>
    );
  }

  return (
    <div
      className="mt-2 border-t border-(--color-border-settings-dialog-header) px-2 py-3 text-xs"
      role="status"
      aria-live="polite"
      data-testid="settings-save-status-rail"
    >
      {phase === 'failed' ? (
        <div className="space-y-2 text-destructive">
          <p className="flex items-start gap-2" role="alert">
            <EditorialIcon iconKey="ShieldAlert" className="size-4 shrink-0" />
            <span>{errorMessage || 'Không thể lưu thay đổi'}</span>
          </p>
          {onRetry ? (
            <Button className="text-settings-label" variant="link" onClick={onRetry} type="button">
              Thử lại
            </Button>
          ) : null}
        </div>
      ) : phase === 'saving' ? (
        <p className="flex items-center gap-2 text-settings-muted">
          <EditorialIcon iconKey="RefreshCw" className="size-4 shrink-0 animate-spin" />
          <span>Đang lưu...</span>
        </p>
      ) : (
        <p className="flex items-center gap-2 text-settings-muted">
          <EditorialIcon iconKey="CircleCheck" className="size-4 shrink-0 text-emerald-500" />
          <span>Đã lưu</span>
        </p>
      )}
    </div>
  );
}

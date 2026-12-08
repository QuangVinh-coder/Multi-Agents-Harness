/**
 * Nền highlight tức thì cho các hàng điều hướng, chuyển thể từ Orchestrator
 * (`packages/product-ui/src/NavRowHighlight.tsx`, Apache-2.0, commit 3bb5062).
 */
import { cn } from '../shared_utilities.ts';

export const NAV_ROW_HIGHLIGHT_HOST_CLASS =
  'group/nav-row relative hover:bg-transparent! focus-visible:bg-transparent! active:bg-transparent! data-[active=true]:bg-transparent! hover:text-foreground data-[active=true]:font-medium data-[active=true]:text-foreground';

/** Lớp phủ nền của một hàng điều hướng khi được chọn hoặc trỏ chuột/phím tới. */
export function NavRowHighlight({
  active = false,
  className,
  disabled = false,
}: {
  active?: boolean;
  className?: string;
  disabled?: boolean;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'pointer-events-none absolute inset-0 rounded-lg bg-interactive-hover',
        active ? 'bg-interactive-active opacity-100' : 'opacity-0',
        disabled && !active && 'opacity-0!',
        className,
      )}
      data-nav-row-highlight=""
      data-nav-row-highlight-idle={active || disabled ? undefined : ''}
    />
  );
}

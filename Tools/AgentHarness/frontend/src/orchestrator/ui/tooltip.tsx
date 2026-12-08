/**
 * Tooltip Radix chuyển thể từ Orchestrator (`components/ui/tooltip.tsx`, Apache-2.0, commit 3bb5062).
 * Thay đổi: bỏ store keybindings và Electron shortcut IPC, giữ tooltip hover/focus thuần Radix.
 */
import * as React from 'react';
import { Tooltip as TooltipPrimitive } from 'radix-ui';
import { cn } from '../shared_utilities.ts';

export function TooltipProvider({
  delayDuration = 300,
  disableHoverableContent = true,
  ...restAttributes
}: React.ComponentProps<typeof TooltipPrimitive.Provider>) {
  return (
    <TooltipPrimitive.Provider
      data-slot="tooltip-provider"
      delayDuration={delayDuration}
      disableHoverableContent={disableHoverableContent}
      {...restAttributes}
    />
  );
}

export function Tooltip(restAttributes: React.ComponentProps<typeof TooltipPrimitive.Root>) {
  return <TooltipPrimitive.Root data-slot="tooltip" {...restAttributes} />;
}

export function TooltipTrigger(restAttributes: React.ComponentProps<typeof TooltipPrimitive.Trigger>) {
  return <TooltipPrimitive.Trigger data-slot="tooltip-trigger" {...restAttributes} />;
}

export function TooltipContent({
  className,
  sideOffset = 4,
  children,
  hideArrow = false,
  container,
  ...restAttributes
}: React.ComponentProps<typeof TooltipPrimitive.Content> & {
  hideArrow?: boolean;
  container?: HTMLElement | null;
}) {
  return (
    <TooltipPrimitive.Portal container={container}>
      <TooltipPrimitive.Content
        data-slot="tooltip-content"
        sideOffset={sideOffset}
        className={cn(
          'pointer-events-none z-50 w-fit origin-(--radix-tooltip-content-transform-origin) animate-in rounded-md bg-overlay px-3 py-1.5 text-xs text-wrap text-popover-foreground shadow-(--shadow-popover) fade-in-0 zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95',
          className,
        )}
        {...restAttributes}
      >
        {children}
        {hideArrow ? null : (
          <TooltipPrimitive.Arrow className="z-50 size-2.5 translate-y-[calc(-50%_-_2px)] rotate-45 rounded-[2px] bg-overlay fill-overlay" />
        )}
      </TooltipPrimitive.Content>
    </TooltipPrimitive.Portal>
  );
}

/**
 * Công tắc bật/tắt chuẩn hóa chuyển thể từ Orchestrator (`components/ui/switch.tsx`, Apache-2.0, commit 3bb5062).
 */
import * as React from 'react';
import { Switch as SwitchPrimitive } from 'radix-ui';
import { cn } from '../shared_utilities.ts';

/** Công tắc trượt Radix kèm bề mặt inset đồng nhất trên Cài đặt. */
export function Switch({
  className,
  ...restAttributes
}: React.ComponentProps<typeof SwitchPrimitive.Root>) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      className={cn(
        'switch-inset peer relative inline-flex h-4 w-8 shrink-0 cursor-pointer items-center rounded-full border border-transparent transition-[background-color,border-color,box-shadow] duration-fast ease-out outline-none after:absolute after:-inset-x-3 after:-inset-y-2 motion-reduce:transition-none disabled:cursor-not-allowed disabled:opacity-50',
        className,
      )}
      {...restAttributes}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className="pointer-events-none block size-3.5 rounded-full transition-transform duration-fast ease-out motion-reduce:transition-none data-[state=unchecked]:translate-x-0 data-[state=checked]:translate-x-4"
      />
    </SwitchPrimitive.Root>
  );
}

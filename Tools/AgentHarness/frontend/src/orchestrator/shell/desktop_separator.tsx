/**
 * Thanh kéo đổi độ rộng giữa cột trái, vùng chính và cột phải của DesktopWorkspace.
 */
import type { PointerEvent } from 'react';

export interface DesktopSeparatorProperties {
  side: 'sidebar' | 'control';
  width: number;
  onResize: (width: number) => void;
}

/** Gắn cả thao tác kéo con trỏ và phím mũi tên để đổi độ rộng cột tương ứng. */
export function DesktopSeparator({ side, width, onResize }: DesktopSeparatorProperties) {
  const isSidebar = side === 'sidebar';
  const direction = isSidebar ? 1 : -1;

  /** Bắt con trỏ vào splitter cho đến khi thả hoặc trình duyệt hủy thao tác. */
  function startDrag(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || !event.isPrimary) return;
    const element = event.currentTarget;
    element.focus();
    const startCoordinate = event.clientX;
    const pointerIdentifier = event.pointerId;
    element.setPointerCapture(pointerIdentifier);

    /** Dùng tọa độ tại pointerdown để mỗi bước kéo tính theo cùng mốc ban đầu. */
    function handlePointerMove(pointer: globalThis.PointerEvent) {
      if (pointer.pointerId === pointerIdentifier) {
        onResize(width + direction * (pointer.clientX - startCoordinate));
      }
    }

    /** Dọn listener sau khi trình duyệt nhả pointer capture. */
    function handlePointerRelease() {
      element.removeEventListener('pointermove', handlePointerMove);
    }

    element.addEventListener('pointermove', handlePointerMove);
    element.addEventListener('lostpointercapture', handlePointerRelease, { once: true });
  }

  return (
    <div
      role="separator"
      tabIndex={0}
      className="desktop-splitter"
      aria-orientation="vertical"
      aria-label={isSidebar ? 'Đổi độ rộng thanh dự án' : 'Đổi độ rộng trung tâm điều khiển'}
      aria-valuemin={isSidebar ? 180 : 238}
      aria-valuemax={isSidebar ? 400 : 488}
      aria-valuenow={width}
      data-testid={`resize-${side}`}
      onPointerDown={startDrag}
      onKeyDown={(event) => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        event.preventDefault();
        onResize(width + direction * (event.key === 'ArrowLeft' ? -12 : 12));
      }}
    />
  );
}

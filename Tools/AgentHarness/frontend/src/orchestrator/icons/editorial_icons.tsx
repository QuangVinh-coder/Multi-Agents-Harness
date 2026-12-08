/**
 * Bộ icon monoline 17×17 (nét 1.35) chuyển thể từ Orchestrator (Apache-2.0, commit 3bb5062).
 * Thay đổi: chuẩn hóa tên và props theo BR-026 của Multi-Agents-Harness.
 */
import type { ReactNode, SVGAttributes } from 'react';
import { cn } from '../shared_utilities.ts';

export const EDITORIAL_VIEWBOX = '1.5 1.5 17 17';
export const EDITORIAL_STROKE = 1.35;

export const editorialIcons = {
  Search: () => (<><circle cx="9.1" cy="9.1" r="5.6" /><path d="M13.2 13.2L16.75 16.75" /></>),
  PanelLeft: () => (<><rect x="2.6" y="3.6" width="14.8" height="12.8" rx="2.6" /><path d="M7.35 3.8V16.2" /></>),
  PanelRight: () => (<><rect x="2.6" y="3.6" width="14.8" height="12.8" rx="2.6" /><path d="M12.65 3.8V16.2" /></>),
  ArrowLeft: () => (<><path d="M15.6 10H4.6" /><path d="M9.1 5.5L4.6 10L9.1 14.5" /></>),
  ArrowRight: () => (<><path d="M4.4 10H15.4" /><path d="M10.9 5.5L15.4 10L10.9 14.5" /></>),
  ArrowUp: () => (<><path d="M10 15.6V4.6" /><path d="M5.5 9.1L10 4.6L14.5 9.1" /></>),
  ArrowDown: () => (<><path d="M10 4.4V15.4" /><path d="M5.5 10.9L10 15.4L14.5 10.9" /></>),
  ArrowUpRight: () => (<><path d="M5.75 14.25L14.25 5.75" /><path d="M7.75 5.75H14.25V12.25" /></>),
  Plus: () => (<><path d="M10 4.25V15.75" /><path d="M4.25 10H15.75" /></>),
  LayoutGrid: () => (<><rect x="3.1" y="3.1" width="5.6" height="5.6" rx="1.6" /><rect x="11.3" y="3.1" width="5.6" height="5.6" rx="1.6" /><rect x="3.1" y="11.3" width="5.6" height="5.6" rx="1.6" /><rect x="11.3" y="11.3" width="5.6" height="5.6" rx="1.6" /></>),
  Gauge: () => (<><path d="M 4.32 14.65 A 6.70 6.70 0 1 1 15.68 14.65" /><path d="M10.95 10.15L13.75 7.35" /><circle cx="10" cy="11.1" r="1.3" /></>),
  Smartphone: () => (<><rect x="5.25" y="2.6" width="9.5" height="14.8" rx="2.5" /><path d="M8.75 14.75H11.25" /></>),
  Settings: () => (<><path d="M 7.59 5.83 Q 8.57 5.26 8.97 3.03 Q 10.00 2.82 11.03 3.03 Q 11.43 5.26 12.41 5.83 Q 13.39 6.39 15.53 5.62 Q 16.22 6.41 16.55 7.40 Q 14.82 8.87 14.82 10.00 Q 14.82 11.13 16.55 12.60 Q 16.22 13.59 15.53 14.38 Q 13.39 13.61 12.41 14.17 Q 11.43 14.74 11.03 16.97 Q 10.00 17.18 8.97 16.97 Q 8.57 14.74 7.59 14.17 Q 6.61 13.61 4.47 14.38 Q 3.78 13.59 3.45 12.60 Q 5.18 11.13 5.18 10.00 Q 5.18 8.87 3.45 7.40 Q 3.78 6.41 4.47 5.62 Q 6.61 6.39 7.59 5.83 Z" /><circle cx="10" cy="10" r="2.25" /></>),
  Settings2: () => (<><path d="M3.2 6.6H6.2" /><path d="M10.8 6.6H16.8" /><circle cx="8.5" cy="6.6" r="2.15" /><path d="M3.2 13.4H9.2" /><path d="M13.8 13.4H16.8" /><circle cx="11.5" cy="13.4" r="2.15" /></>),
  MessagesSquare: () => (<><path d="M13.4 9.6V6.1C13.4 4.7 12.25 3.55 10.85 3.55H5.55C4.15 3.55 3 4.7 3 6.1V9.7C3 11.1 4.15 12.25 5.55 12.25H6.15V14.3L8.6 12.25H10.85C12.25 12.25 13.4 11.1 13.4 9.6Z" /><path d="M13.5 7.75H14.65C15.95 7.75 17 8.8 17 10.1V13.1C17 14.4 15.95 15.45 14.65 15.45H14.1V17.1L12.05 15.45H10.15C9.2 15.45 8.4 14.9 8.05 14.1" /></>),
  Trash2: () => (<><path d="M3.8 5.8H16.2" /><path d="M7.6 5.8V4.4C7.6 3.65 8.2 3.1 8.95 3.1H11.05C11.8 3.1 12.4 3.65 12.4 4.4V5.8" /><path d="M5.25 5.8L5.95 14.65C6.05 15.8 7.0 16.7 8.15 16.7H11.85C13.0 16.7 13.95 15.8 14.05 14.65L14.75 5.8" /><path d="M8.5 9.2V13.4" /><path d="M11.5 9.2V13.4" /></>),
  User: () => (<><circle cx="10" cy="6.6" r="2.9" /><path d="M4.3 16.3C4.85 13.75 7.15 12.1 10 12.1C12.85 12.1 15.15 13.75 15.7 16.3" /></>),
  Users: () => (<><circle cx="7.9" cy="6.8" r="2.65" /><path d="M3.1 16.1C3.6 13.8 5.5 12.3 7.9 12.3C10.3 12.3 12.2 13.8 12.7 16.1" /><path d="M13.1 4.6C14.3 4.9 15.15 5.95 15.15 7.2C15.15 8.45 14.3 9.5 13.1 9.8" /><path d="M14.4 12.5C15.7 13.0 16.65 14.2 17.0 15.8" /></>),
  LogOut: () => (<><path d="M8.4 3.4H5.7C4.45 3.4 3.45 4.4 3.45 5.65V14.35C3.45 15.6 4.45 16.6 5.7 16.6H8.4" /><path d="M8.2 10H16.55" /><path d="M13.35 6.8L16.55 10L13.35 13.2" /></>),
  GitBranch: () => (<><circle cx="6.2" cy="5.2" r="1.8" /><circle cx="6.2" cy="14.8" r="1.8" /><circle cx="14.2" cy="6.6" r="1.8" /><path d="M6.2 7.0V13.0" /><path d="M14.2 8.4C14.2 11.6 11.4 13.6 7.8 14.4" /></>),
  GitPullRequest: () => (<><circle cx="5.6" cy="5.2" r="1.85" /><circle cx="5.6" cy="14.8" r="1.85" /><circle cx="14.4" cy="14.8" r="1.85" /><path d="M5.6 7.05V12.95" /><path d="M14.4 12.95V7.8C14.4 6.35 13.25 5.2 11.8 5.2H10.2" /><path d="M11.9 3.45L10.05 5.2L11.9 6.95" /></>),
  Folder: () => (<><path d="M3.0 6.2C3.0 4.95 4.0 3.95 5.25 3.95H7.65C8.3 3.95 8.9 4.25 9.3 4.75L10.1 5.75C10.45 6.2 11.0 6.45 11.55 6.45H14.75C16.0 6.45 17.0 7.45 17.0 8.7V13.8C17.0 15.05 16.0 16.05 14.75 16.05H5.25C4.0 16.05 3.0 15.05 3.0 13.8V6.2Z" /></>),
  FolderOpen: () => (<><path d="M3.0 6.2C3.0 5.0 4.0 4.0 5.2 4.0H7.5C8.1 4.0 8.7 4.3 9.1 4.8L9.8 5.7C10.15 6.15 10.7 6.4 11.25 6.4H14.5C15.6 6.4 16.4 7.2 16.4 8.3V9.1" /><path d="M3.0 14.2L4.5 9.8C4.8 9.0 5.55 8.5 6.4 8.5H15.6C16.75 8.5 17.55 9.6 17.2 10.7L15.9 14.6C15.6 15.45 14.8 16.0 13.9 16.0H4.9C3.85 16.0 3.0 15.15 3.0 14.2V6.2" /></>),
  FolderPlus: () => (<><path d="M3.0 6.2C3.0 4.95 4.0 3.95 5.25 3.95H7.65C8.3 3.95 8.9 4.25 9.3 4.75L10.1 5.75C10.45 6.2 11.0 6.45 11.55 6.45H14.75C16.0 6.45 17.0 7.45 17.0 8.7V13.8C17.0 15.05 16.0 16.05 14.75 16.05H5.25C4.0 16.05 3.0 15.05 3.0 13.8V6.2Z" /><path d="M10 9.1V13.5" /><path d="M7.8 11.3H12.2" /></>),
  Layers: () => (<><path d="M10 3.2L16.6 6.8L10 10.4L3.4 6.8L10 3.2Z" /><path d="M3.4 10.2L10 13.8L16.6 10.2" /><path d="M3.4 13.4L10 17.0L16.6 13.4" /></>),
  ShieldCheck: () => (<><path d="M10 2.9L15.6 5.15V9.8C15.6 13.25 13.2 15.95 10 17.1C6.8 15.95 4.4 13.25 4.4 9.8V5.15L10 2.9Z" /><path d="M7.55 10.1L9.25 11.8L12.65 8.3" /></>),
  ShieldAlert: () => (<><path d="M10 2.9L15.6 5.15V9.8C15.6 13.25 13.2 15.95 10 17.1C6.8 15.95 4.4 13.25 4.4 9.8V5.15L10 2.9Z" /><path d="M10 7.1V10.6" /><path d="M10 13.25H10.01" strokeWidth="2.1" /></>),
  ScrollText: () => (<><path d="M6.1 3.4H14.4C15.6 3.4 16.5 4.3 16.5 5.5V14.3C16.5 15.55 15.55 16.5 14.3 16.5H5.7C4.45 16.5 3.5 15.55 3.5 14.3V12.8H6.1V3.4Z" /><path d="M8.5 7.2H13.6" /><path d="M8.5 10.4H13.6" /><path d="M8.5 13.5H11.6" /></>),
  RefreshCw: () => (<><path d="M 3.89 7.78 A 6.50 6.50 0 0 1 16.11 7.78" /><path d="M 14.16 6.56 L 16.11 7.78 L 17.04 5.68" /><path d="M 16.11 12.22 A 6.50 6.50 0 0 1 3.89 12.22" /><path d="M 5.84 13.44 L 3.89 12.22 L 2.96 14.32" /></>),
  SlidersHorizontal: () => (<><path d="M3.2 5.2H16.8" /><path d="M8.5 3.5V6.9" /><path d="M3.2 10.0H16.8" /><path d="M13.2 8.3V11.7" /><path d="M3.2 14.8H16.8" /><path d="M6.8 13.1V16.5" /></>),
  Check: () => (<><path d="M4.6 10.5L8.2 14.1L15.6 6.2" /></>),
  X: () => (<><path d="M5.2 5.2L14.8 14.8" /><path d="M14.8 5.2L5.2 14.8" /></>),
  ChevronDown: () => (<><path d="M5.6 7.8L10 12.2L14.4 7.8" /></>),
  ChevronLeft: () => (<><path d="M12.2 5.6L7.8 10L12.2 14.4" /></>),
  ChevronRight: () => (<><path d="M7.8 5.6L12.2 10L7.8 14.4" /></>),
  Pencil: () => (<><path d="M13.65 3.85C14.45 3.05 15.75 3.05 16.55 3.85C17.35 4.65 17.35 5.95 16.55 6.75L7.85 15.45L3.8 16.4L4.75 12.35L13.65 3.85Z" /></>),
  Clock: () => (<><circle cx="10" cy="10" r="6.8" /><path d="M10 6.4V10.1L12.5 11.6" /></>),
  CircleCheck: () => (<><circle cx="10" cy="10" r="6.8" /><path d="M7.1 10.2L9.1 12.2L13.1 8.1" /></>),
  CircleDot: () => (<><circle cx="10" cy="10" r="6.8" /><circle cx="10" cy="10" r="1.5" fill="currentColor" stroke="none" /></>),
  Wrench: () => (<><path d="M12.6 4.2C11.1 4.8 10.35 6.45 10.85 8.0L5.1 13.75C4.35 14.5 4.35 15.7 5.1 16.45C5.85 17.2 7.05 17.2 7.8 16.45L13.55 10.7C15.1 11.2 16.75 10.45 17.35 8.95C17.65 8.15 17.6 7.3 17.25 6.6L15.1 8.75L12.8 6.45L14.95 4.3C14.25 3.95 13.4 3.9 12.6 4.2Z" /></>),
  ExternalLink: () => (<><path d="M11.6 3.5H16.5V8.4" /><path d="M9.6 10.4L16.4 3.6" /><path d="M15.2 12.0V14.3C15.2 15.55 14.2 16.55 12.95 16.55H5.7C4.45 16.55 3.45 15.55 3.45 14.3V7.05C3.45 5.8 4.45 4.8 5.7 4.8H8.0" /></>),
  FileDiff: () => (<><path d="M6.6 2.7H12.1L15.6 6.2V15.1C15.6 16.3 14.6 17.3 13.4 17.3H6.6C5.4 17.3 4.4 16.3 4.4 15.1V4.9C4.4 3.7 5.4 2.7 6.6 2.7Z" /><path d="M10 7.7V11.3" /><path d="M8.2 9.5H11.8" /><path d="M8.2 14.0H11.8" /></>),
} as const satisfies Record<string, () => ReactNode>;

export type EditorialIconKey = keyof typeof editorialIcons;

export interface EditorialIconProperties extends SVGAttributes<SVGSVGElement> {
  iconKey: EditorialIconKey;
}

/** Hiển thị một biểu tượng SVG 17×17 nét 1.35 theo hệ thống editorial của Orchestrator. */
export function EditorialIcon({ iconKey, className, ...restAttributes }: EditorialIconProperties) {
  const renderPaths = editorialIcons[iconKey];
  return (
    <svg
      aria-hidden="true"
      className={cn('shrink-0', className)}
      fill="none"
      height="16"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth={EDITORIAL_STROKE}
      viewBox={EDITORIAL_VIEWBOX}
      width="16"
      {...restAttributes}
    >
      {renderPaths()}
    </svg>
  );
}

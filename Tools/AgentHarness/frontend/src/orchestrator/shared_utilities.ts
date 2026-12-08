/**
 * Tiện ích gộp class CSS chuyển thể từ Orchestrator (Apache-2.0, commit 3bb5062).
 * Thay đổi: đổi tên tham số theo chuẩn đặt tên đầy đủ BR-026 của Multi-Agents-Harness.
 */
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

/** Gộp nhiều giá trị class Tailwind và loại bỏ xung đột ưu tiên. */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

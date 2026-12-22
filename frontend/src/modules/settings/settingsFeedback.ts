/**
 * 设置页通用反馈：toast、确认框与错误文案提取。
 * 沿用旧 settings.js 的 window.showToast / alert / confirm 口径。
 */
import { ApiError } from '../../api/client';

export type ToastKind = 'success' | 'error' | 'warning' | 'info';

export function notify(message: string, type: ToastKind = 'info'): void {
  window.showToast?.(message, type);
}

export function askConfirm(message: string): boolean {
  return window.confirm(message);
}

export function alertUser(message: string): void {
  window.alert(message);
}

export function errorText(error: unknown, fallback = '操作失败'): string {
  if (error instanceof ApiError) return error.message || fallback;
  if (error instanceof Error) return error.message || fallback;
  return fallback;
}

export function isForbidden(error: unknown): boolean {
  return error instanceof ApiError && error.status === 403;
}

export function errorField(error: unknown, field: string): string {
  if (!(error instanceof ApiError)) return '';
  const payload = error.payload;
  if (!payload || typeof payload !== 'object') return '';
  const value = (payload as Record<string, unknown>)[field];
  return typeof value === 'string' ? value : '';
}

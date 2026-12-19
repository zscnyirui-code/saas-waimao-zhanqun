// OG05 全局 Toast 队列状态与 OX01 高敏操作二次验证（Step-up 2FA）纯校验模块（无 'use client'）。

export type ToastTone = 'info' | 'success' | 'warn' | 'danger'

export interface ToastItem {
  readonly id: string
  readonly tone: ToastTone
  readonly message: string
  readonly durationMs?: number
}

export const MAX_VISIBLE_TOASTS = 4
export const DEFAULT_TOAST_DURATION_MS = 4500

const TOTP_SIX_DIGIT_RE = /^\d{6}$/

export function enqueueToast(queue: readonly ToastItem[], item: ToastItem): readonly ToastItem[] {
  const deduped = queue.filter((existing) => existing.id !== item.id)
  const next = [...deduped, item]
  if (next.length <= MAX_VISIBLE_TOASTS) return next
  return next.slice(next.length - MAX_VISIBLE_TOASTS)
}

export function removeToast(queue: readonly ToastItem[], id: string): readonly ToastItem[] {
  return queue.filter((item) => item.id !== id)
}

export function validateStepUpTotpCode(raw: string): boolean {
  return TOTP_SIX_DIGIT_RE.test(raw.trim())
}

'use client'

import { createContext, type ReactNode, useCallback, useContext, useEffect, useRef, useState } from 'react'
import { DEFAULT_TOAST_DURATION_MS, enqueueToast, removeToast, type ToastItem, type ToastTone } from './toast-store'

interface ToastContextValue {
  readonly pushToast: (input: { readonly tone?: ToastTone; readonly message: string; readonly durationMs?: number }) => string
  readonly dismissToast: (id: string) => void
}

const ToastContext = createContext<ToastContextValue | null>(null)

const TONE_CLASS: Record<ToastTone, string> = {
  info: 'border-info/30 bg-surface text-ink',
  success: 'border-ok/30 bg-surface text-ink',
  warn: 'border-warn/40 bg-surface text-ink',
  danger: 'border-danger/40 bg-surface text-danger',
}

export function ToastProvider({ children, locale = 'zh-CN' }: { children: ReactNode; locale?: string }) {
  const [items, setItems] = useState<readonly ToastItem[]>([])
  const timersRef = useRef<Map<string, number>>(new Map())
  const seqRef = useRef(0)

  const dismissToast = useCallback((id: string) => {
    const timer = timersRef.current.get(id)
    if (timer !== undefined) {
      window.clearTimeout(timer)
      timersRef.current.delete(id)
    }
    setItems((prev) => removeToast(prev, id))
  }, [])

  const pushToast = useCallback(
    (input: { readonly tone?: ToastTone; readonly message: string; readonly durationMs?: number }): string => {
      seqRef.current += 1
      const id = `toast-${Date.now()}-${seqRef.current}`
      const durationMs = input.durationMs ?? DEFAULT_TOAST_DURATION_MS
      const item: ToastItem = {
        id,
        tone: input.tone ?? 'info',
        message: input.message,
        durationMs,
      }
      setItems((prev) => enqueueToast(prev, item))
      if (durationMs > 0 && typeof window !== 'undefined') {
        const timer = window.setTimeout(() => dismissToast(id), durationMs)
        timersRef.current.set(id, timer)
      }
      return id
    },
    [dismissToast],
  )

  useEffect(() => {
    const timers = timersRef.current
    return () => {
      for (const t of timers.values()) window.clearTimeout(t)
      timers.clear()
    }
  }, [])

  const closeLabel = locale === 'en' ? 'Dismiss notification' : '关闭提示'

  return (
    <ToastContext.Provider value={{ pushToast, dismissToast }}>
      {children}
      <div
        aria-live="polite"
        aria-atomic="false"
        className="pointer-events-none fixed right-4 bottom-4 z-50 flex w-[min(24rem,calc(100vw-2rem))] flex-col gap-2"
      >
        {items.map((item) => {
          const content = (
            <>
              <span className="min-w-0 flex-1 leading-snug [overflow-wrap:anywhere]">{item.message}</span>
              <button
                type="button"
                onClick={() => dismissToast(item.id)}
                aria-label={closeLabel}
                className="ui-interactive inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] text-xs text-ink-muted hover:bg-surface-hover hover:text-ink"
              >
                ×
              </button>
            </>
          )
          const cardClass = `pointer-events-auto flex items-center justify-between gap-2 rounded-[var(--radius-card)] border px-3.5 py-2.5 text-sm shadow-lg ${TONE_CLASS[item.tone]}`
          return item.tone === 'danger' ? (
            <div key={item.id} role="alert" className={cardClass}>
              {content}
            </div>
          ) : (
            <div key={item.id} role="status" className={cardClass}>
              {content}
            </div>
          )
        })}
      </div>
    </ToastContext.Provider>
  )
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext)
  if (!ctx) {
    return {
      pushToast: () => '',
      dismissToast: () => {},
    }
  }
  return ctx
}

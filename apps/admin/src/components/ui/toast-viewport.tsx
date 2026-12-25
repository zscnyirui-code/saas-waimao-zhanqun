'use client'

import { createContext, type ReactNode, useContext, useEffect, useMemo, useRef } from 'react'
import { Toaster, toast } from 'sonner'
import { DEFAULT_TOAST_DURATION_MS, MAX_VISIBLE_TOASTS, type ToastTone } from './toast-store'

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

// 队列、叠放、悬停与页面隐藏时暂停计时、滑动关闭、Alt+T 键盘聚焦交给 sonner；卡片仍是本站样式与文案。
export function ToastProvider({ children, locale = 'zh-CN' }: { children: ReactNode; locale?: string }) {
  const seqRef = useRef(0)
  const pushedRef = useRef(new Set<string>())
  const closeLabel = locale === 'en' ? 'Dismiss notification' : '关闭提示'

  // sonner 的队列是全局的：提供者卸载时收掉自己发出的提示，免得下一个 Toaster 把它们重放出来。
  useEffect(() => {
    const pushed = pushedRef.current
    return () => {
      for (const id of pushed) toast.dismiss(id)
      pushed.clear()
    }
  }, [])

  const value = useMemo<ToastContextValue>(
    () => ({
      pushToast: (input) => {
        seqRef.current += 1
        const id = `toast-${Date.now()}-${seqRef.current}`
        pushedRef.current.add(id)
        const tone = input.tone ?? 'info'
        const durationMs = input.durationMs ?? DEFAULT_TOAST_DURATION_MS
        const cardClass = `flex w-full items-center justify-between gap-2 rounded-[var(--radius-card)] border px-3.5 py-2.5 text-sm shadow-lg ${TONE_CLASS[tone]}`
        const content = (
          <>
            <span className="min-w-0 flex-1 leading-snug [overflow-wrap:anywhere]">{input.message}</span>
            <button
              type="button"
              onClick={() => toast.dismiss(id)}
              aria-label={closeLabel}
              className="ui-interactive inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] text-xs text-ink-muted hover:bg-surface-hover hover:text-ink"
            >
              ×
            </button>
          </>
        )
        toast.custom(
          () =>
            tone === 'danger' ? (
              <div role="alert" className={cardClass}>
                {content}
              </div>
            ) : (
              <div role="status" aria-live="polite" className={cardClass}>
                {content}
              </div>
            ),
          // sonner 只给自带样式的提示定宽，自定义卡片要自己占满列表宽度
          { id, duration: durationMs > 0 ? durationMs : Number.POSITIVE_INFINITY, className: 'w-full' },
        )
        return id
      },
      dismissToast: (id) => {
        toast.dismiss(id)
      },
    }),
    [closeLabel],
  )

  return (
    <ToastContext.Provider value={value}>
      {children}
      <Toaster
        position="bottom-right"
        visibleToasts={MAX_VISIBLE_TOASTS}
        offset={16}
        mobileOffset={16}
        containerAriaLabel={locale === 'en' ? 'Notifications' : '通知'}
        style={{ fontFamily: 'inherit', ['--width' as string]: 'min(24rem, calc(100vw - 2rem))' }}
      />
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

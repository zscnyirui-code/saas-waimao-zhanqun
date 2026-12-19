'use client'

import { useLocale } from 'next-intl'
import { getInviteWireMessages, normalizeInviteWireLocale } from './invite-wire-model'

/**
 * /join/invite-wire 运行异常边界（Tokens v2 + MWG accessible-error-announcement）：
 * 支持 en / zh-CN / zh-TW 三语友好提示，绝不向前端暴露内部错误消息、堆栈或原始 UUID。
 */
export default function InviteWireErrorBoundary({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const rawLocale = useLocale()
  const locale = normalizeInviteWireLocale(rawLocale)
  const copy = getInviteWireMessages(locale).errorBoundary

  return (
    <div lang={locale} className="flex min-h-dvh w-full max-w-full flex-col overflow-x-clip bg-canvas text-ink">
      <main id="main" tabIndex={-1} className="mx-auto flex w-full max-w-2xl flex-1 items-center px-4 py-16 focus:outline-none md:px-8">
        <section role="alert" className="w-full min-w-0 rounded-[var(--radius-card)] border border-danger bg-surface p-6 shadow-[var(--shadow-card)] md:p-8">
          <p className="type-caption font-medium text-danger">{copy.eyebrow}</p>
          <h1 className="type-h1 mt-2 text-ink">{copy.title}</h1>
          <p className="type-body mt-3 text-ink-muted">{copy.body}</p>
          <div className="mt-6 flex flex-wrap gap-3">
            <button
              type="button"
              onClick={() => reset()}
              className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-5 py-2.5 text-sm font-medium text-on-brand hover:bg-brand-strong"
            >
              {copy.retryButton}
            </button>
            <a
              href="/"
              className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-5 py-2.5 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {copy.homeLink}
            </a>
          </div>
        </section>
      </main>
    </div>
  )
}

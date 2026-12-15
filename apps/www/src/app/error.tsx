'use client'

import { useLocale } from 'next-intl'
import { getWwwCopy } from '@/components/www-shell'

/**
 * 官网运行出错边界（Tokens v2 + mwg: accessibility）：
 * 仅展示可读提示与原路重试 / 返回首页入口，不向访问者泄露内部错误堆栈。
 */
export default function WwwErrorBoundary({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const locale = useLocale()
  const copy = getWwwCopy(locale).states

  return (
    <div className="flex min-h-dvh flex-col bg-canvas text-ink">
      <main id="main" tabIndex={-1} className="mx-auto flex w-full max-w-2xl flex-1 items-center px-4 py-16 md:px-8 focus:outline-none">
        <section role="alert" className="w-full rounded-[var(--radius-card)] border border-danger/25 bg-surface p-6 shadow-[var(--shadow-card)] md:p-8">
          <p className="text-xs font-medium text-danger">{copy.errorEyebrow}</p>
          <h1 className="mt-2 text-[28px] font-bold leading-[36px] text-ink">{copy.errorTitle}</h1>
          <p className="mt-3 text-sm leading-6 text-ink-muted">{copy.errorBody}</p>
          <div className="mt-6 flex flex-wrap gap-3">
            <button
              type="button"
              onClick={() => reset()}
              className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-5 text-sm font-medium text-on-brand hover:bg-brand-strong"
            >
              {copy.errorRetry}
            </button>
            <a
              href="/"
              className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-5 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {copy.errorCtaHome}
            </a>
          </div>
        </section>
      </main>
    </div>
  )
}

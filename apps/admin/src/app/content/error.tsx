'use client'

import Link from 'next/link'
import { useLocale } from 'next-intl'
import en from './messages/content.en.json'
import zhCN from './messages/content.zh-CN.json'

export default function ContentError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const locale = useLocale()
  const copy = (locale === 'en' ? en : zhCN).error

  return (
    <section className="mx-auto w-full max-w-2xl px-4 py-8">
      <div role="alert" className="space-y-4 rounded-[var(--radius-card)] border border-danger/25 bg-surface p-6 shadow-[var(--shadow-card)]">
        <h1 className="type-h2 text-ink">{copy.title}</h1>
        <p className="type-body text-ink-muted">{copy.body}</p>
        <div className="flex flex-wrap items-center gap-3 pt-1">
          <button
            type="button"
            data-action="content-error-retry"
            onClick={reset}
            className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
          >
            {copy.retry}
          </button>
          <Link
            href="/"
            className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
          >
            {copy.backHome}
          </Link>
        </div>
      </div>
    </section>
  )
}

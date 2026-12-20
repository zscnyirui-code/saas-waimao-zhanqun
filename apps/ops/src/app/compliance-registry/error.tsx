'use client'

import enCopy from './messages.en.json'
import zhCopy from './messages.zh-CN.json'

export default function ComplianceRegistryErrorBoundary({ reset }: { readonly error: Error & { digest?: string }; readonly reset: () => void }) {
  const isEn = typeof document !== 'undefined' && document.documentElement.lang.toLowerCase().startsWith('en')
  const copy = isEn ? enCopy : zhCopy

  return (
    <section
      data-compliance-registry-state="error"
      className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-danger bg-surface p-6 shadow-[var(--shadow-card)]"
    >
      <div role="alert" className="space-y-1 rounded-[var(--radius-control)] bg-danger-soft px-4 py-3 text-danger">
        <h2 className="type-h3 font-semibold">{copy.states.errorTitle}</h2>
        <p className="text-xs [overflow-wrap:anywhere]">{copy.states.errorBody}</p>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={reset}
          className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-ink hover:bg-surface-hover"
        >
          {copy.states.retryAction}
        </button>
        <a
          href="/"
          className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] px-3 py-2 text-sm font-medium text-brand hover:text-brand-strong"
        >
          {copy.states.backToOverview}
        </a>
      </div>
    </section>
  )
}

import { getLocale } from 'next-intl/server'
import en from './messages/en.json'
import zhCN from './messages/zh-CN.json'

export default async function MobileQuotesLoading() {
  const locale = await getLocale()
  const copy = locale === 'en' ? en : zhCN

  return (
    <section aria-busy="true" className="mx-auto w-full min-w-0 max-w-2xl space-y-3 py-2">
      <div className="flex items-center gap-2 text-xs text-ink-muted">
        <progress aria-label={copy.loadingLabel} className="h-2 w-24 accent-brand" />
        <span>{copy.loadingLabel}</span>
      </div>
      {[0, 1].map((idx) => (
        <div key={idx} aria-hidden="true" className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
          <div className="h-4 w-2/3 rounded bg-surface-muted motion-safe:animate-pulse motion-reduce:animate-none" />
          <div className="mt-3 h-3 w-full rounded bg-surface-muted motion-safe:animate-pulse motion-reduce:animate-none" />
        </div>
      ))}
    </section>
  )
}

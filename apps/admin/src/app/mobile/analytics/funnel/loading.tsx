import { getLocale } from 'next-intl/server'
import en from './messages.en.json'
import zhCN from './messages.zh-CN.json'

const SKELETON_CARDS = ['filters', 'funnel', 'response', 'rankings'] as const

export default async function MobileAnalyticsFunnelLoading() {
  const locale = await getLocale()
  const copy = locale === 'en' ? en : zhCN

  return (
    <section data-route-state="loading" aria-busy="true" className="mx-auto w-full min-w-0 max-w-2xl space-y-4 py-3">
      <div className="flex items-center gap-2.5 text-xs text-ink-muted">
        <progress aria-label={copy.routeState.loadingLabel} className="h-2 w-28 accent-brand" />
        <span className="[overflow-wrap:anywhere]">{copy.routeState.loadingLabel}</span>
      </div>
      <div className="space-y-3">
        {SKELETON_CARDS.map((cardKey) => (
          <div key={cardKey} aria-hidden="true" className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
            <div className="h-4 w-44 max-w-full rounded bg-surface-muted motion-safe:animate-pulse motion-reduce:animate-none" />
            <div className="mt-3 h-3 w-full rounded bg-surface-muted motion-safe:animate-pulse motion-reduce:animate-none" />
            <div className="mt-3 h-20 w-full rounded bg-surface-muted motion-safe:animate-pulse motion-reduce:animate-none" />
          </div>
        ))}
      </div>
    </section>
  )
}

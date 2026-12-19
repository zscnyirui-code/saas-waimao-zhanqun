import { getLocale } from 'next-intl/server'
import en from './messages.en.json'
import zhCN from './messages.zh-CN.json'

const SKELETON_PANELS = ['spec-source', 'packaging-specs', 'validity-visibility', 'version-diff'] as const

export default async function ProductContentStatesLoading() {
  const locale = await getLocale()
  const copy = locale === 'en' ? en : zhCN

  return (
    <section
      data-route-state="loading"
      aria-busy="true"
      aria-label={copy.routeState.loadingLabel}
      className="mx-auto w-full min-w-0 max-w-6xl space-y-6 px-4 py-6 md:px-6"
    >
      <div className="flex flex-wrap items-center gap-3 text-xs text-ink-muted">
        <progress aria-label={copy.routeState.loadingLabel} className="h-2 w-28 accent-brand" />
        <span className="[overflow-wrap:anywhere]">{copy.routeState.loadingHint}</span>
      </div>

      <div className="space-y-2">
        <div className="h-7 w-64 max-w-full animate-pulse rounded-[var(--radius-control)] bg-surface-muted motion-reduce:animate-none" />
        <div className="h-4 w-96 max-w-full animate-pulse rounded-[var(--radius-control)] bg-surface-muted motion-reduce:animate-none" />
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        {SKELETON_PANELS.map((panelKey) => (
          <div
            key={panelKey}
            aria-hidden="true"
            className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
          >
            <div className="h-5 w-1/2 animate-pulse rounded-[var(--radius-control)] bg-surface-muted motion-reduce:animate-none" />
            <div className="h-4 w-3/4 animate-pulse rounded-[var(--radius-control)] bg-surface-muted motion-reduce:animate-none" />
            <div className="h-11 w-full animate-pulse rounded-[var(--radius-control)] bg-surface-muted motion-reduce:animate-none" />
            <div className="h-11 w-2/3 animate-pulse rounded-[var(--radius-control)] bg-surface-muted motion-reduce:animate-none" />
          </div>
        ))}
      </div>
    </section>
  )
}

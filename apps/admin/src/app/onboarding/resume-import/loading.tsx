import { getLocale } from 'next-intl/server'
import en from './messages.en.json'
import zhCN from './messages.zh-CN.json'

const SKELETON_PANELS = ['resume', 'sources', 'langchoice'] as const

export default async function OnboardingResumeImportLoading() {
  const locale = await getLocale()
  const copy = locale === 'en' ? en : zhCN

  return (
    <section data-route-state="loading" aria-busy="true" aria-label={copy.routeState.loadingLabel} className="mx-auto w-full min-w-0 max-w-6xl space-y-5 py-4">
      <div className="flex items-center gap-2.5 text-xs text-ink-muted">
        <progress aria-label={copy.routeState.loadingLabel} className="h-2 w-28 accent-brand" />
        <span>{copy.routeState.loadingLabel}</span>
      </div>

      <div className="space-y-4">
        {SKELETON_PANELS.map((panelKey) => (
          <div key={panelKey} aria-hidden="true" className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
            <div className="h-5 w-60 max-w-full rounded bg-surface-muted motion-safe:animate-pulse motion-reduce:animate-none" />
            <div className="mt-3 h-3.5 w-full rounded bg-surface-muted motion-safe:animate-pulse motion-reduce:animate-none" />
            <div className="mt-4 h-24 w-full rounded bg-surface-muted motion-safe:animate-pulse motion-reduce:animate-none" />
          </div>
        ))}
      </div>
    </section>
  )
}

import Link from 'next/link'
import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { Button } from '@/components/ui/button'
import { requireSession } from '@/server/session'
import en from '../messages/en.json'
import zhCN from '../messages/zh-CN.json'

export const dynamic = 'force-dynamic'

const PRESET_KEYS = ['architectural', 'technical', 'catalog'] as const

export default async function SiteThemePage() {
  await requireSession()
  const [locale, navT] = await Promise.all([getLocale(), getTranslations('nav')])
  const copy = (locale === 'en' ? en : zhCN).theme
  const title = navT('siteTheme')

  return (
    <AppShell current="/site/theme" title={title}>
      <div className="mx-auto w-full max-w-6xl space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1.5">
            <h1 className="sr-only md:not-sr-only type-h1 text-ink">{copy.title}</h1>
            <p className="type-body text-ink-muted">{copy.subtitle}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/onboarding">{copy.openOnboarding}</Link>
            </Button>
            <Button asChild className="min-h-11">
              <Link href="/editor">{copy.openEditor}</Link>
            </Button>
          </div>
        </header>

        <section className="grid grid-cols-1 gap-4 md:grid-cols-3">
          {PRESET_KEYS.map((key) => {
            const preset = copy.presets[key]
            return (
              <article
                key={key}
                className="flex min-w-0 flex-col justify-between gap-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
              >
                <div className="space-y-2.5">
                  <span className="inline-flex rounded-full bg-brand-soft px-2.5 py-0.5 text-xs font-medium text-brand">{preset.badge}</span>
                  <h2 className="type-h3 text-ink">{preset.name}</h2>
                  <p className="text-sm text-ink">{preset.audience}</p>
                  <p className="text-xs leading-relaxed text-ink-muted">{preset.highlights}</p>
                </div>
                <Button asChild variant="outline" className="min-h-11 w-full">
                  <Link href="/editor">{copy.openEditor}</Link>
                </Button>
              </article>
            )
          })}
        </section>

        <section className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
          <h2 className="type-h3 text-ink">{copy.guaranteesTitle}</h2>
          <ul className="space-y-2 text-sm text-ink-muted">
            <li>• {copy.guarantees.static}</li>
            <li>• {copy.guarantees.facts}</li>
            <li>• {copy.guarantees.tokens}</li>
          </ul>
        </section>
      </div>
    </AppShell>
  )
}

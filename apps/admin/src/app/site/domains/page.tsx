import Link from 'next/link'
import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { Button } from '@/components/ui/button'
import { DataRow } from '@/components/ui/data-row'
import { requireSession } from '@/server/session'
import en from '../messages/en.json'
import zhCN from '../messages/zh-CN.json'
import { SiteDomainsWorkbench } from './domains-workbench'

export const dynamic = 'force-dynamic'

const STEP_KEYS = ['cname', 'txt', 'mx'] as const

export default async function SiteDomainsPage() {
  await requireSession()
  const [locale, navT] = await Promise.all([getLocale(), getTranslations('nav')])
  const copy = (locale === 'en' ? en : zhCN).domains
  const title = navT('siteDomains')

  return (
    <AppShell current="/site/domains" title={title}>
      <div className="mx-auto w-full max-w-5xl space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1.5">
            <h1 className="sr-only md:not-sr-only type-h1 text-ink">{copy.title}</h1>
            <p className="type-body text-ink-muted">{copy.subtitle}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/onboarding">{copy.goOnboarding}</Link>
            </Button>
            <Button asChild className="min-h-11">
              <Link href="/settings">{copy.goSettings}</Link>
            </Button>
          </div>
        </header>

        <section className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
          <DataRow label={copy.statusLabel} value={copy.statusValue} />
          <DataRow label={copy.httpsLabel} value={copy.httpsValue} />
          <p className="rounded-[var(--radius-control)] bg-info-soft px-3.5 py-2.5 text-xs leading-relaxed text-info">{copy.tierNotice}</p>
        </section>

        <SiteDomainsWorkbench locale={locale} />

        <section
          aria-labelledby="dns-guide-heading"
          className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
        >
          <h2 id="dns-guide-heading" className="type-h2 text-ink">
            {copy.dnsTitle}
          </h2>
          <ol className="space-y-3">
            {STEP_KEYS.map((key) => {
              const step = copy.steps[key]
              return (
                <li
                  key={key}
                  className={`rounded-[var(--radius-control)] border p-4 ${key === 'mx' ? 'border-warn/40 bg-warn-soft/50' : 'border-line bg-canvas'}`}
                >
                  <h3 className="text-sm font-semibold text-ink">{step.title}</h3>
                  <p className="mt-1 text-xs leading-relaxed text-ink-muted">{step.desc}</p>
                </li>
              )
            })}
          </ol>
        </section>
      </div>
    </AppShell>
  )
}

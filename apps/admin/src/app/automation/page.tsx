import Link from 'next/link'
import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { Button } from '@/components/ui/button'
import { requireSession } from '@/server/session'
import { AutomationKillSwitchCard } from './automation-kill-switch'
import en from './messages/en.json'
import zhCN from './messages/zh-CN.json'

export const dynamic = 'force-dynamic'

export default async function AutomationCenterPage() {
  await requireSession()
  const [locale, navT] = await Promise.all([getLocale(), getTranslations('nav')])
  const copy = locale === 'en' ? en : zhCN
  const title = navT('automation')

  const modules = [
    { key: 'escalation', href: '/inquiries/escalation' },
    { key: 'grants', href: '/marketing/grants' },
    { key: 'seo', href: '/seo' },
  ] as const

  return (
    <AppShell current="/automation" title={title}>
      <div className="mx-auto w-full max-w-6xl space-y-6">
        <header className="space-y-1.5">
          <h1 className="sr-only md:not-sr-only type-h1 text-ink">{copy.title}</h1>
          <p className="type-body text-ink-muted">{copy.subtitle}</p>
        </header>

        <AutomationKillSwitchCard locale={locale} live />

        <section className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
          <span className="inline-flex rounded-full bg-ok-soft px-2.5 py-0.5 text-xs font-medium text-ok">{copy.guardrailBadge}</span>
          <p className="mt-1.5 text-xs leading-relaxed text-ink-muted">{copy.guardrailNote}</p>
        </section>

        <section aria-labelledby="automation-rules-heading" className="space-y-3">
          <h2 id="automation-rules-heading" className="type-h2 text-ink">
            {copy.rulesHeading}
          </h2>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            {modules.map((item) => {
              const card = copy.cards[item.key]
              return (
                <article
                  key={item.key}
                  className="flex min-w-0 flex-col justify-between gap-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
                >
                  <div className="space-y-2">
                    <span className="inline-flex rounded-full bg-brand-soft px-2.5 py-0.5 text-xs font-medium text-brand">{card.badge}</span>
                    <h3 className="type-h3 text-ink">{card.title}</h3>
                    <p className="text-sm leading-relaxed text-ink-muted">{card.desc}</p>
                  </div>
                  <Button asChild variant="outline" className="min-h-11 w-full sm:w-auto">
                    <Link href={item.href}>{card.cta}</Link>
                  </Button>
                </article>
              )
            })}
          </div>
        </section>
      </div>
    </AppShell>
  )
}

import Link from 'next/link'
import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { Button } from '@/components/ui/button'
import { requireSession } from '@/server/session'
import en from './messages/en.json'
import zhCN from './messages/zh-CN.json'

export const dynamic = 'force-dynamic'

export default async function SiteOverviewPage() {
  await requireSession()
  const [locale, navT] = await Promise.all([getLocale(), getTranslations('nav')])
  const copy = (locale === 'en' ? en : zhCN).overview
  const title = navT('site')

  const primaryCards = [
    { key: 'editor', href: '/editor', primary: true },
    { key: 'seo', href: '/seo', primary: false },
    { key: 'onboarding', href: '/onboarding', primary: false },
  ] as const

  const sectionCards = [
    { key: 'pages', href: '/site/pages' },
    { key: 'languages', href: '/site/languages' },
    { key: 'theme', href: '/site/theme' },
    { key: 'domains', href: '/site/domains' },
    { key: 'releases', href: '/site/releases' },
  ] as const

  return (
    <AppShell current="/site" title={title}>
      <div className="mx-auto w-full max-w-6xl space-y-6">
        <header className="space-y-1.5">
          <h1 className="sr-only md:not-sr-only type-h1 text-ink">{copy.title}</h1>
          <p className="type-body text-ink-muted">{copy.subtitle}</p>
        </header>

        <section className="flex flex-col gap-2 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0 space-y-1">
            <span className="inline-flex rounded-full bg-info-soft px-2.5 py-0.5 text-xs font-medium text-info">{copy.statusBadge}</span>
            <p className="text-xs leading-relaxed text-ink-muted">{copy.statusNote}</p>
          </div>
        </section>

        <section aria-labelledby="site-primary-heading" className="space-y-3">
          <h2 id="site-primary-heading" className="type-h2 text-ink">
            {copy.primaryHeading}
          </h2>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            {primaryCards.map((item) => {
              const card = copy.cards[item.key]
              return (
                <article
                  key={item.key}
                  className="flex min-w-0 flex-col justify-between gap-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
                >
                  <div className="space-y-1.5">
                    <h3 className="type-h3 text-ink">{card.title}</h3>
                    <p className="text-sm leading-relaxed text-ink-muted">{card.desc}</p>
                  </div>
                  <Button asChild variant={item.primary ? 'default' : 'outline'} className="min-h-11 w-full sm:w-auto">
                    <Link href={item.href}>{card.cta}</Link>
                  </Button>
                </article>
              )
            })}
          </div>
        </section>

        <section aria-labelledby="site-sections-heading" className="space-y-3">
          <h2 id="site-sections-heading" className="type-h2 text-ink">
            {copy.sectionsHeading}
          </h2>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {sectionCards.map((item) => {
              const card = copy.cards[item.key]
              return (
                <article
                  key={item.key}
                  className="flex min-w-0 flex-col justify-between gap-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
                >
                  <div className="space-y-1.5">
                    <h3 className="type-h3 text-ink">{card.title}</h3>
                    <p className="text-sm leading-relaxed text-ink-muted">{card.desc}</p>
                  </div>
                  <div>
                    <Button asChild variant="outline" className="min-h-11">
                      <Link href={item.href}>{card.cta}</Link>
                    </Button>
                  </div>
                </article>
              )
            })}
          </div>
        </section>
      </div>
    </AppShell>
  )
}

import Link from 'next/link'
import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { roleGate } from '@/components/role-gate'
import { Button } from '@/components/ui/button'
import { EDITOR_WINDOW } from '@/lib/editor-window-name'
import { hasConfiguredDatabaseUrl, isValidUuid } from '@/server/api-http'
import { getDb } from '@/server/db'
import { memberMay } from '@/server/member-may'
import { requireSession } from '@/server/session'
import { loadSiteOverview } from '@/server/site-overview'
import en from './messages/en.json'
import zhCN from './messages/zh-CN.json'

export const dynamic = 'force-dynamic'

export default async function SiteOverviewPage() {
  const session = await requireSession()
  const blocked = await roleGate(session, 'website', '/site')
  if (blocked) return blocked
  const [locale, navT] = await Promise.all([getLocale(), getTranslations('nav')])
  const copy = (locale === 'en' ? en : zhCN).overview
  const title = navT('site')
  const overview =
    hasConfiguredDatabaseUrl() && isValidUuid(session.tenantId) && isValidUuid(session.userId) ? await loadSiteOverview(await getDb(), session) : null
  const published = overview?.live?.publishedAt
  const mayPublish = overview && !overview.live && !overview.offline ? await memberMay(session, 'site.publish') : false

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

        {overview?.outdatedTemplates && !overview.offline ? (
          <p data-outdated-templates="" role="status" className="rounded-[var(--radius-card)] border border-line bg-warn-soft p-4 text-sm text-warn">
            {copy.status.outdatedTemplates}{' '}
            <Link href="/site/releases" className="font-medium underline">
              {copy.status.republish}
            </Link>
          </p>
        ) : null}

        {overview?.noindexSinceVerification ? (
          <p data-noindex-since-verification="" role="status" className="rounded-[var(--radius-card)] border border-line bg-warn-soft p-4 text-sm text-warn">
            {copy.status.noindexSinceVerification}{' '}
            <Link href="/site/releases" className="font-medium underline">
              {copy.status.republish}
            </Link>
          </p>
        ) : null}

        {overview ? (
          <section
            data-site-state={overview.offline ? 'offline' : overview.live ? 'live' : 'draft'}
            className="flex flex-col gap-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)] sm:flex-row sm:items-center sm:justify-between"
          >
            <div className="min-w-0 space-y-2">
              <span
                className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium ${overview.live && !overview.offline ? 'bg-ok-soft text-ok' : 'bg-warn-soft text-warn'}`}
              >
                {overview.offline ? copy.status.offline : overview.live ? copy.status.live : copy.status.draft}
              </span>
              {overview.offline ? (
                <p role="status" className="text-sm text-danger">
                  {copy.status.offlineNotice}{' '}
                  <Link href="/settings/enforcement" className="font-medium underline">
                    {copy.status.offlineDetails}
                  </Link>
                </p>
              ) : null}
              <dl className="space-y-1 text-sm">
                <div className="flex flex-wrap gap-x-2">
                  <dt className="text-ink-muted">{overview.live ? copy.status.address : copy.status.futureAddress}</dt>
                  <dd className="min-w-0 font-medium text-ink [overflow-wrap:anywhere]">{overview.hostname ?? copy.status.noAddress}</dd>
                </div>
                {overview.customHostname ? (
                  <div className="flex flex-wrap gap-x-2">
                    <dt className="text-ink-muted">{copy.status.customDomain}</dt>
                    <dd className="min-w-0 font-medium text-ink [overflow-wrap:anywhere]">{overview.customHostname}</dd>
                  </div>
                ) : null}
                <div className="flex flex-wrap gap-x-2">
                  <dt className="text-ink-muted">{copy.status.lastPublish}</dt>
                  <dd className="text-ink">
                    {overview.live && published ? (
                      <>
                        <time dateTime={published.toISOString()}>
                          {new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }).format(published)} UTC
                        </time>
                        {` · v${overview.live.version}`}
                      </>
                    ) : (
                      copy.status.never
                    )}
                  </dd>
                </div>
                <div className="flex flex-wrap gap-x-2">
                  <dt className="text-ink-muted">{copy.status.drafts}</dt>
                  <dd className="text-ink">
                    {(overview.live ? copy.status.changed : copy.status.pages).replace(
                      '{count}',
                      String(overview.live ? overview.changedSincePublish : overview.pageCount),
                    )}
                  </dd>
                </div>
              </dl>
            </div>
            {mayPublish ? (
              <Button asChild className="min-h-11 w-full sm:w-auto">
                <Link href="/site/releases" data-site-action="publish">
                  {locale === 'en' ? 'Publish the website' : '发布网站'}
                </Link>
              </Button>
            ) : null}
            {overview.live && !overview.offline && overview.hostname ? (
              <Button asChild variant="outline" className="min-h-11 w-full sm:w-auto">
                <a href={`https://${overview.hostname}`} target="_blank" rel="noopener">
                  {copy.status.visit}
                </a>
              </Button>
            ) : null}
          </section>
        ) : null}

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
                    <Link href={item.href} target={item.key === 'editor' ? EDITOR_WINDOW : undefined}>
                      {card.cta}
                    </Link>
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

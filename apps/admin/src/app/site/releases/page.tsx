import Link from 'next/link'
import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { roleGate } from '@/components/role-gate'
import { Button } from '@/components/ui/button'
import { hasConfiguredDatabaseUrl, isValidUuid } from '@/server/api-http'
import { getDb } from '@/server/db'
import { memberMay } from '@/server/member-may'
import { readScheduledPublishes, type ScheduledPublishView } from '@/server/scheduled-publish'
import { requireSession } from '@/server/session'
import { loadSiteOverview } from '@/server/site-overview'
import { listSiteReleasesSnapshot } from '@/server/site-releases'
import en from '../messages/en.json'
import zhCN from '../messages/zh-CN.json'
import { SiteReleasesConsole, type SiteReleasesSnapshotView } from './site-releases-console'

export const dynamic = 'force-dynamic'

const QA_KEYS = ['facts', 'seo', 'compliance', 'performance'] as const

export default async function SiteReleasesPage() {
  const session = await requireSession()
  const blocked = await roleGate(session, 'website', '/site/releases')
  if (blocked) return blocked
  const [locale, navT] = await Promise.all([getLocale(), getTranslations('nav')])
  const copy = (locale === 'en' ? en : zhCN).releases
  const title = navT('siteReleases')
  const canPublish = await memberMay(session, 'site.publish')

  let initialSnapshot: SiteReleasesSnapshotView | null = null
  let initialSchedule: ScheduledPublishView | null = null
  let outdatedNotice: string | null = null
  let siteHostname: string | null = null
  if (hasConfiguredDatabaseUrl() && isValidUuid(session.tenantId) && isValidUuid(session.userId)) {
    try {
      initialSnapshot = await listSiteReleasesSnapshot(await getDb(), session)
    } catch {
      initialSnapshot = null
    }
    try {
      initialSchedule = await readScheduledPublishes(await getDb(), session)
    } catch {
      initialSchedule = null
    }
    const overview = await loadSiteOverview(await getDb(), session).catch(() => null)
    siteHostname = overview?.hostname ?? null
    if (overview?.outdatedTemplates && !overview.offline) outdatedNotice = (locale === 'en' ? en : zhCN).overview.status.outdatedTemplates
  }

  return (
    <AppShell current="/site/releases" title={title}>
      <div className="mx-auto w-full max-w-6xl space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1.5">
            <h1 className="sr-only md:not-sr-only type-h1 text-ink">{copy.title}</h1>
            <p className="type-body text-ink-muted">{copy.subtitle}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/seo">{copy.openSeo}</Link>
            </Button>
            <Button asChild className="min-h-11">
              <Link href="/editor">{copy.openEditor}</Link>
            </Button>
          </div>
        </header>

        <section
          aria-labelledby="release-qa-heading"
          className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
        >
          <h2 id="release-qa-heading" className="type-h2 text-ink">
            {copy.qaTitle}
          </h2>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {QA_KEYS.map((key) => {
              const item = copy.qaItems[key]
              return (
                <article key={key} className="rounded-[var(--radius-control)] border border-line bg-canvas p-4">
                  <h3 className="text-sm font-semibold text-ink">{item.title}</h3>
                  <p className="mt-1 text-xs leading-relaxed text-ink-muted">{item.desc}</p>
                </article>
              )
            })}
          </div>
        </section>

        <SiteReleasesConsole
          locale={locale}
          initialSnapshot={initialSnapshot}
          initialSchedule={initialSchedule}
          canPublish={canPublish}
          askDraftNotices
          outdatedNotice={outdatedNotice}
          siteHostname={siteHostname}
        />
      </div>
    </AppShell>
  )
}

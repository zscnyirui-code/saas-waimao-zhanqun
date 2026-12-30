import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { roleGate } from '@/components/role-gate'
import { Button } from '@/components/ui/button'
import { hasConfiguredDatabaseUrl, isValidUuid } from '@/server/api-http'
import { getDb } from '@/server/db'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { memberMay } from '@/server/member-may'
import { requireSession } from '@/server/session'
import { loadSiteOverview } from '@/server/site-overview'
import { listSiteReleasesSnapshot } from '@/server/site-releases'
import en from './messages.en.json'
import zhCN from './messages.zh-CN.json'
import type { QaDimensionKey, SiteReleasesQaSnapshot } from './release-qa-rollback-model'
import { ReleaseQaWorkbench } from './release-qa-workbench'

export const dynamic = 'force-dynamic'

// publishing and rolling back run the database fact check (c6-db-fact-check) and nothing else
const CHECKED: readonly QaDimensionKey[] = ['facts']

export default async function SiteReleaseQaRollbackPage() {
  const session = await requireSession()
  const blocked = await roleGate(session, 'website', '/site/releases')
  if (blocked) return blocked
  const [rawLocale, unprovisionedDemo] = await Promise.all([getLocale(), isUnprovisionedLocalDemoSession(session)])
  const locale: EnabledAdminLocale = rawLocale === 'en' ? 'en' : 'zh-CN'
  const copy = locale === 'en' ? en : zhCN

  let initialSnapshot: SiteReleasesQaSnapshot | null = null
  let siteHostname: string | null = null
  if (!unprovisionedDemo && hasConfiguredDatabaseUrl() && isValidUuid(session.tenantId) && isValidUuid(session.userId)) {
    try {
      initialSnapshot = await listSiteReleasesSnapshot(await getDb(), session)
    } catch {
      initialSnapshot = null
    }
    siteHostname = (await loadSiteOverview(await getDb(), session).catch(() => null))?.hostname ?? null
  }

  return (
    <AppShell current="/site/releases" title={copy.pageTitle}>
      <div className="mx-auto w-full min-w-0 max-w-6xl space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1.5">
            <h1 className="sr-only md:not-sr-only type-h1 text-ink [overflow-wrap:anywhere]">{copy.pageTitle}</h1>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.pageSubtitle}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/site/releases" className="min-h-11">
                {copy.backToReleases}
              </Link>
            </Button>
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/facts" className="min-h-11">
                {copy.openFactsLedger}
              </Link>
            </Button>
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/seo" className="min-h-11">
                {copy.openSeoRules}
              </Link>
            </Button>
            <Button asChild className="min-h-11">
              <Link href="/editor" className="min-h-11">
                {copy.openVisualEditor}
              </Link>
            </Button>
          </div>
        </header>

        {unprovisionedDemo ? (
          <LocalDemoNotice locale={locale} />
        ) : (
          <ReleaseQaWorkbench
            locale={locale}
            initialSnapshot={initialSnapshot}
            checkedDimensions={CHECKED}
            siteHostname={siteHostname}
            canPublish={await memberMay(session, 'site.publish')}
          />
        )}
      </div>
    </AppShell>
  )
}

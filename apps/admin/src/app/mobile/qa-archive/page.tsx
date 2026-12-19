import { getLocale } from 'next-intl/server'
import en from '@/app/site/releases/delivery-receipt-messages.en.json'
import zhCN from '@/app/site/releases/delivery-receipt-messages.zh-CN.json'
import type { SiteReleasesSnapshotView } from '@/app/site/releases/site-releases-console'
import { AppShell } from '@/components/app-shell'
import { hasConfiguredDatabaseUrl, isValidUuid } from '@/server/api-http'
import { getDb } from '@/server/db'
import { requireSession } from '@/server/session'
import { listSiteReleasesSnapshot } from '@/server/site-releases'
import { MobileQaArchive } from './mobile-qa-archive'

export const dynamic = 'force-dynamic'

export default async function MobileQaArchivePage() {
  const session = await requireSession()
  const locale = await getLocale()
  const copy = (locale === 'en' ? en : zhCN).mobileArchive

  let initialSnapshot: SiteReleasesSnapshotView | undefined
  if (hasConfiguredDatabaseUrl() && isValidUuid(session.tenantId) && isValidUuid(session.userId)) {
    try {
      initialSnapshot = await listSiteReleasesSnapshot(await getDb(), session)
    } catch {
      initialSnapshot = undefined
    }
  }

  return (
    <AppShell current="/site/releases" title={copy.pageTitle}>
      <MobileQaArchive locale={locale} initialSnapshot={initialSnapshot} />
    </AppShell>
  )
}

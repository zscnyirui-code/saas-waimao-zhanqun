import { randomUUID } from 'node:crypto'
import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { CertificatesPanel } from '@/components/certificates-panel'
import { parseCatalogViewState } from '@/components/desktop/catalog-data'
import { FactsDesktopWorkbench, type MerchantFactsSnapshotView } from '@/components/desktop/catalog-facts'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { roleGate } from '@/components/role-gate'
import { hasConfiguredDatabaseUrl, isValidUuid } from '@/server/api-http'
import { getDb } from '@/server/db'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { listFactCertificates } from '@/server/fact-certificates'
import { type FactTracking, readFactTracking } from '@/server/fact-tracking'
import { memberMay } from '@/server/member-may'
import { listMerchantFactsSnapshot, listMerchantProductsSnapshot } from '@/server/merchant-catalog-ledger'
import { type FactReviewDetails, readFactReviewDetails } from '@/server/merchant-fact-review'
import { requireSession } from '@/server/session'
import { merchantSpecNames, ownFieldVisibility, specNames } from '@/server/spec-names'
import { CompanyStory } from './company-story'
import { DntInventory } from './dnt-inventory'
import { ExpiryReminders, FactUsageList } from './fact-tracking'
import en from './incoterms/en.json'
import zhCN from './incoterms/zh-CN.json'
import { PendingSyncPages } from './pending-sync-pages'

export const dynamic = 'force-dynamic'

export default async function FactsPage(props?: { searchParams?: Promise<{ state?: string | string[]; product?: string | string[] }> }) {
  const session = await requireSession()
  const [locale, t, params, unprovisionedDemo] = await Promise.all([
    getLocale(),
    getTranslations('nav'),
    props?.searchParams ?? Promise.resolve<{ state?: string | string[]; product?: string | string[] }>({}),
    isUnprovisionedLocalDemoSession(session),
  ])
  const title = t('facts')
  // a role that may not read the ledger is told so, not shown a workbench that looks unconnected
  const blocked = unprovisionedDemo ? null : await roleGate(session, 'facts', '/facts')
  if (blocked) return blocked
  const incotermsTitle = (locale === 'en' ? en : zhCN).title

  let initialSnapshot: MerchantFactsSnapshotView | null = null
  let reviewDetails: FactReviewDetails | undefined
  let tracking: FactTracking | undefined
  let forProduct: { id: string; name: string } | undefined
  let readFailed = false
  if (!unprovisionedDemo && hasConfiguredDatabaseUrl() && isValidUuid(session.tenantId) && isValidUuid(session.userId)) {
    try {
      initialSnapshot = await listMerchantFactsSnapshot(await getDb(), session, undefined, locale)
    } catch {
      readFailed = true
    }
    reviewDetails = await readFactReviewDetails(await getDb(), session, locale).catch(() => undefined)
    tracking = await readFactTracking(await getDb(), session, locale).catch(() => undefined)
    if (typeof params.product === 'string') {
      // only a product of this workspace that this member may read
      const catalog = await listMerchantProductsSnapshot(await getDb(), session).catch(() => undefined)
      const found = catalog?.products.find((item) => item.id === params.product)
      if (found) forProduct = { id: found.id, name: found.nameZh }
    }
  }

  const trackingLocale = locale === 'en' ? 'en' : 'zh-CN'
  const certificates = initialSnapshot ? await listFactCertificates(await getDb(), session).catch(() => []) : []
  const canWrite = await memberMay(session, 'fact.manage')
  const names = initialSnapshot ? await merchantSpecNames(await getDb(), session, trackingLocale) : specNames(trackingLocale)
  const ownFields = initialSnapshot ? await ownFieldVisibility(await getDb(), session).catch(() => ({})) : {}

  return (
    <AppShell current="/facts" title={title}>
      <div className="space-y-6">
        {readFailed && (
          <p role="alert" data-facts-read-failed="" className="rounded-[var(--radius-control)] border border-warn/40 bg-warn-soft p-4 type-body text-ink">
            {locale === 'en' ? 'Your fact ledger could not be read just now. Reload the page to try again.' : '事实账本这次读取失败，请刷新页面重试。'}
          </p>
        )}
        {tracking && <ExpiryReminders locale={trackingLocale} items={tracking.expiring} specNames={names} />}
        <FactsDesktopWorkbench
          locale={locale}
          incotermsTitle={incotermsTitle}
          initialState={parseCatalogViewState(params.state)}
          liveEnabled={!unprovisionedDemo}
          initialSnapshot={initialSnapshot}
          reviewDetails={reviewDetails}
          canWrite={canWrite}
          forProduct={forProduct}
          specNames={names}
          ownFields={ownFields}
        />
        <CertificatesPanel items={certificates} locale={trackingLocale} canWrite={canWrite} specNames={names} />
        {tracking && <FactUsageList locale={trackingLocale} items={tracking.used} canSync={tracking.canSync} specNames={names} />}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
            {unprovisionedDemo ? <LocalDemoNotice locale={locale} /> : <PendingSyncPages key={randomUUID()} />}
          </div>
          <div className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
            {/* 只重置本次服务端会话下的禁译词查询，不将用户或租户编号交给客户端。 */}
            <DntInventory key={randomUUID()} />
          </div>
          {!unprovisionedDemo && <CompanyStory key={randomUUID()} />}
        </div>
      </div>
    </AppShell>
  )
}

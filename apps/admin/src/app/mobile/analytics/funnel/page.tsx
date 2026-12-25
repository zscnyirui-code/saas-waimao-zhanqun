import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { readViewedProductNames } from '@/server/product-names'
import { requireSession } from '@/server/session'
import { loadFunnelStoredCounts } from './load-stored-counts'
import en from './messages.en.json'
import zhCN from './messages.zh-CN.json'
import { normalizeChannelFilter, normalizeFunnelPeriod } from './mobile-funnel-model'
import { MobileFunnelWorkbench } from './mobile-funnel-workbench'

export const dynamic = 'force-dynamic'

export default async function MobileAnalyticsFunnelPage(props?: { searchParams?: Promise<{ period?: string | string[]; channel?: string | string[] }> }) {
  const session = await requireSession()
  const [locale, unprovisionedDemo, resolvedSearch] = await Promise.all([
    getLocale(),
    isUnprovisionedLocalDemoSession(session),
    props?.searchParams ?? Promise.resolve<{ period?: string | string[]; channel?: string | string[] }>({}),
  ])
  const copy = locale === 'en' ? en : zhCN
  const stored = unprovisionedDemo ? null : await loadFunnelStoredCounts(session)
  const initialPeriod = normalizeFunnelPeriod(resolvedSearch?.period)
  const initialChannel = normalizeChannelFilter(resolvedSearch?.channel)

  const productNames = unprovisionedDemo ? {} : await readViewedProductNames(session)

  return (
    <AppShell current="/mobile/analytics/funnel" title={copy.pageTitle}>
      <div className="mx-auto w-full min-w-0 max-w-2xl space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <h1 className="type-h1 text-ink">{copy.pageTitle}</h1>
          <Link
            href="/mobile/analytics"
            className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-3.5 text-xs font-medium text-ink-muted hover:bg-surface-hover hover:text-ink"
          >
            {copy.nav.mobileAnalytics}
          </Link>
        </div>
        <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.pageSubtitle}</p>
      </div>

      {unprovisionedDemo ? (
        <div className="mx-auto mt-4 w-full min-w-0 max-w-2xl">
          <LocalDemoNotice locale={locale} />
        </div>
      ) : (
        <MobileFunnelWorkbench
          productNames={productNames}
          key={locale}
          locale={locale}
          initialPeriod={initialPeriod}
          initialChannel={initialChannel}
          stored={stored}
        />
      )}
    </AppShell>
  )
}

import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { readBuyerActions, readDailyPageviews, readInquiryBreakdowns, readResponseTimes } from '@/server/analytics-measurements'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { readViewedProductNames } from '@/server/product-names'
import { requireSession } from '@/server/session'
import { BuyerActionsSection } from './buyer-actions-section'
import { InquiryBreakdownSection } from './inquiry-breakdown-section'
import en from './messages.en.json'
import zhCN from './messages.zh-CN.json'
import { addUtcDays, normalizePerformancePeriod } from './performance-analytics-model'
import { PerformanceAnalyticsWorkbench } from './performance-analytics-workbench'
import { ResponseTimeSection } from './response-time-section'

export const dynamic = 'force-dynamic'

export default async function AnalyticsPerformancePage(props?: { searchParams?: Promise<{ period?: string }> }) {
  const session = await requireSession()
  const [locale, unprovisionedDemo, resolvedSearch] = await Promise.all([
    getLocale(),
    isUnprovisionedLocalDemoSession(session),
    props?.searchParams ?? Promise.resolve<{ period?: string }>({}),
  ])
  const copy = locale === 'en' ? en : zhCN
  const initialPeriod = normalizePerformancePeriod(resolvedSearch?.period)

  // 读库失败或非店主时不给数据，由面板走接口并显示相应状态。
  const stored = !unprovisionedDemo && process.env.DATABASE_URL?.trim() ? await readDailyPageviews(session).catch(() => null) : null

  const responseTimes = !unprovisionedDemo && process.env.DATABASE_URL?.trim() ? await readResponseTimes(session).catch(() => null) : null

  const productNames = unprovisionedDemo ? {} : await readViewedProductNames(session)

  const breakdowns = !unprovisionedDemo && process.env.DATABASE_URL?.trim() ? await readInquiryBreakdowns(session).catch(() => null) : null

  const actions = !unprovisionedDemo && process.env.DATABASE_URL?.trim() ? await readBuyerActions(session).catch(() => null) : null

  return (
    <AppShell current="/analytics/performance" title={copy.pageTitle}>
      <div className="max-w-6xl space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="type-h1 text-ink">{copy.pageTitle}</h1>
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href="/analytics"
              className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-3.5 text-xs font-medium text-ink-muted hover:bg-surface-hover hover:text-ink sm:text-sm"
            >
              {copy.nav.trafficSources}
            </Link>
            <Link
              href="/analytics/weekly"
              className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-3.5 text-xs font-medium text-brand hover:bg-surface-hover sm:text-sm"
            >
              {copy.nav.weeklyReports}
            </Link>
          </div>
        </div>
        <p className="type-body text-ink-muted">{copy.pageSubtitle}</p>
      </div>

      {unprovisionedDemo ? (
        <div className="mt-5 max-w-6xl">
          <LocalDemoNotice locale={locale} />
        </div>
      ) : (
        <PerformanceAnalyticsWorkbench
          productNames={productNames}
          key={locale}
          locale={locale}
          initialPeriod={initialPeriod}
          {...(stored ? { storedPageviews: stored, referenceUtcDay: addUtcDays(new Date().toISOString().slice(0, 10), 1) } : {})}
        />
      )}
      {responseTimes && <ResponseTimeSection locale={locale} rows={responseTimes} />}
      {breakdowns && <InquiryBreakdownSection locale={locale} breakdowns={breakdowns} />}
      {actions && <BuyerActionsSection locale={locale} actions={actions} />}
    </AppShell>
  )
}

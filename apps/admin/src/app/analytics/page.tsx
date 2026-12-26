import Link from 'next/link'
import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { readOverviewFigures } from '@/server/analytics-measurements'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { memberRole } from '@/server/member-may'
import { type AdminSession, requireSession } from '@/server/session'
import en from './messages/en.json'
import zhCN from './messages/zh-CN.json'
import { type AnalyticsOverviewLiveMetrics, AnalyticsOverviewPanel } from './overview-panel'
import postsEn from './social-posts/messages.en.json'
import postsZh from './social-posts/messages.zh-CN.json'
import { TrafficSources } from './traffic-sources'

export const dynamic = 'force-dynamic'

async function loadAnalyticsOverviewFromPg(session: AdminSession): Promise<AnalyticsOverviewLiveMetrics | null> {
  if (!process.env.DATABASE_URL?.trim()) return null
  try {
    return await readOverviewFigures(session)
  } catch {
    return null
  }
}

export default async function AnalyticsPage() {
  const session = await requireSession()
  const [locale, t, unprovisionedDemo] = await Promise.all([getLocale(), getTranslations(), isUnprovisionedLocalDemoSession(session)])
  const liveMetrics = unprovisionedDemo ? null : await loadAnalyticsOverviewFromPg(session)
  const title = t('nav.analytics')
  const copy = locale === 'en' ? en : zhCN
  // 访问来源接口只给所有者
  const role = await memberRole(session)
  const ownerOnly = role !== null && role !== 'OWNER'

  return (
    <AppShell current="/analytics" title={title}>
      <h1 className="sr-only md:not-sr-only md:text-2xl md:font-semibold">{title}</h1>
      <AnalyticsOverviewPanel locale={locale} liveMetrics={liveMetrics} />
      <p className="mt-4">
        <Link href="/analytics/social-posts" className="inline-flex min-h-11 items-center text-sm font-medium underline underline-offset-4">
          {(locale === 'en' ? postsEn : postsZh).open}
        </Link>
      </p>
      <section
        aria-labelledby="traffic-sources"
        className="mt-5 max-w-5xl rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:mt-6 md:p-5"
      >
        <h2 id="traffic-sources" className="text-base font-medium">
          {copy.title}
        </h2>
        <p className="mt-1 text-sm text-ink-muted">{copy.scope}</p>
        {unprovisionedDemo ? (
          <LocalDemoNotice locale={locale} />
        ) : ownerOnly ? (
          <p data-role-note="" className="mt-3 text-sm text-ink-muted">
            {locale === 'en' ? 'Only the workspace owner can see traffic sources.' : '只有工作区所有者可以查看访问来源。'}
          </p>
        ) : (
          <TrafficSources key={locale} copy={copy} />
        )}
      </section>
    </AppShell>
  )
}

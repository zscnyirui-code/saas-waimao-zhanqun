import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { getDb } from '@/server/db'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { type AdminSession, requireSession } from '@/server/session'
import en from './messages/en.json'
import zhCN from './messages/zh-CN.json'
import { type AnalyticsOverviewLiveMetrics, AnalyticsOverviewPanel } from './overview-panel'
import { TrafficSources } from './traffic-sources'

export const dynamic = 'force-dynamic'

async function loadAnalyticsOverviewFromPg(session: AdminSession, locale: string): Promise<AnalyticsOverviewLiveMetrics | null> {
  if (!Boolean(process.env.DATABASE_URL?.trim())) return null
  try {
    const db = await getDb()
    return await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }, async (tx) => {
      const inqRes = await tx.query<{ c: number }>("SELECT count(*)::int AS c FROM inquiry WHERE tenant_id = $1 AND created_at >= now() - interval '30 days'", [
        session.tenantId,
      ])
      const qtRes = await tx.query<{ c: number }>("SELECT count(*)::int AS c FROM quote WHERE tenant_id = $1 AND created_at >= now() - interval '30 days'", [
        session.tenantId,
      ])
      let visits = 0
      await tx.query('SAVEPOINT sp_ana_pv')
      try {
        const pvRes = await tx.query<{ s: number }>(
          "SELECT coalesce(sum(impressions), 0)::int AS s FROM search_query_metric WHERE tenant_id = $1 AND created_at >= now() - interval '30 days'",
          [session.tenantId],
        )
        visits = Number(pvRes.rows[0]?.s ?? 0)
        await tx.query('RELEASE SAVEPOINT sp_ana_pv')
      } catch {
        await tx.query('ROLLBACK TO SAVEPOINT sp_ana_pv')
      }
      const inq = Number(inqRes.rows[0]?.c ?? 0)
      const qt = Number(qtRes.rows[0]?.c ?? 0)
      const effectiveVisits = Math.max(visits, inq)
      const conv = effectiveVisits > 0 ? `${((inq / effectiveVisits) * 100).toFixed(1)}%` : '0.0%'
      return {
        visitors: String(effectiveVisits),
        inquiries: String(inq),
        conversion: conv,
        quotes: String(qt),
        hint: locale === 'en' ? 'Live PostgreSQL (30d)' : '真库实时汇总（近 30 天）',
      }
    })
  } catch {
    return null
  }
}

export default async function AnalyticsPage() {
  const session = await requireSession()
  const [locale, t, unprovisionedDemo] = await Promise.all([getLocale(), getTranslations(), isUnprovisionedLocalDemoSession(session)])
  const liveMetrics = unprovisionedDemo ? null : await loadAnalyticsOverviewFromPg(session, locale)
  const title = t('nav.analytics')
  const copy = locale === 'en' ? en : zhCN

  return (
    <AppShell current="/analytics" title={title}>
      <h1 className="sr-only md:not-sr-only md:text-2xl md:font-semibold">{title}</h1>
      <AnalyticsOverviewPanel locale={locale} liveMetrics={liveMetrics} />
      <section
        aria-labelledby="traffic-sources"
        className="mt-5 max-w-5xl rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:mt-6 md:p-5"
      >
        <h2 id="traffic-sources" className="text-base font-medium">
          {copy.title}
        </h2>
        <p className="mt-1 text-sm text-ink-muted">{copy.scope}</p>
        {unprovisionedDemo ? <LocalDemoNotice locale={locale} /> : <TrafficSources key={locale} copy={copy} />}
      </section>
    </AppShell>
  )
}

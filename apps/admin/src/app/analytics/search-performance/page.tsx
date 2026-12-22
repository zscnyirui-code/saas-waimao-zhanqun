import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { loadG5SearchWorkspace } from '@/server/r3r4-growth-store'
import { requireSession } from '@/server/session'

export const dynamic = 'force-dynamic'

export default async function SearchPerformancePage() {
  const session = await requireSession()
  const [locale, queries] = await Promise.all([getLocale(), loadG5SearchWorkspace(session)])
  const isEn = locale === 'en'

  return (
    <AppShell current="/analytics" title={isEn ? 'Search Performance & Organic SEO' : '搜索表现与自然搜索词诊断'}>
      <div className="space-y-6">
        <header>
          <p className="text-xs font-medium text-brand">
            {isEn ? 'Google Search Console & Bing Webmaster Telemetry' : '自然搜索曝光、点击率排名与高曝光低点击页面诊断'}
          </p>
          <h1 className="mt-1 text-2xl font-semibold text-ink">{isEn ? 'Organic Search Performance & Meta Optimization' : '搜索表现与 SEO 诊断中心'}</h1>
        </header>

        <div className="grid gap-6 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
          <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
            <h2 className="text-base font-semibold text-ink">{isEn ? 'Top Search Queries & Diagnostic Suggestions' : '搜索词表现与标题摘要优化建议'}</h2>
            {queries.length > 0 ? (
              <ul className="mt-4 divide-y divide-line">
                {queries.map((q) => {
                  const ctr = q.impressions > 0 ? ((q.clicks / q.impressions) * 100).toFixed(1) : '0.0'
                  return (
                    <li key={q.id} className="space-y-1.5 py-3.5 text-sm">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-ink">{q.queryText}</span>
                        <span className="text-xs text-ink-muted">
                          {q.impressions} impr · {q.clicks} clicks · CTR {ctr}% · Pos #{(q.avgPositionTenths / 10).toFixed(1)}
                        </span>
                      </div>
                      <p className="text-xs text-ink-muted">{q.pagePath}</p>
                      {q.optimizationHint ? (
                        <p className="rounded-[var(--radius-control)] bg-brand-soft/50 px-3 py-1.5 text-xs text-brand-strong">{q.optimizationHint}</p>
                      ) : null}
                    </li>
                  )
                })}
              </ul>
            ) : (
              <p className="mt-4 text-sm text-ink-muted">
                {isEn
                  ? 'No search query records synced yet. Record or import a GSC query sample on the right.'
                  : '尚未同步自然搜索词数据，可在右侧导入或录入搜索词快照生成自动诊断建议。'}
              </p>
            )}
          </section>

          <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
            <h2 className="text-base font-semibold text-ink">{isEn ? 'Sync / Diagnose Search Query' : '录入搜索词表现并生成诊断'}</h2>
            <form method="POST" action="/api/r3r4/growth" className="mt-4 space-y-3">
              <input type="hidden" name="action" value="seed_search_queries" />
              <input type="hidden" name="returnTo" value="/analytics/search-performance" />
              <input
                name="queryText"
                defaultValue="ip65 commercial led downlight dali-2 supplier"
                className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
              />
              <input
                name="pagePath"
                defaultValue="/en/products/dl-12-commercial-downlight"
                className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
              />
              <div className="grid grid-cols-2 gap-3">
                <input
                  name="impressions"
                  type="number"
                  defaultValue="1250"
                  className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                />
                <input
                  name="clicks"
                  type="number"
                  defaultValue="31"
                  className="block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                />
              </div>
              <button
                type="submit"
                className="ui-interactive inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
              >
                {isEn ? 'Analyze CTR & Generate Title Fix' : '运行点击率诊断并生成优化建议'}
              </button>
            </form>
          </section>
        </div>
      </div>
    </AppShell>
  )
}

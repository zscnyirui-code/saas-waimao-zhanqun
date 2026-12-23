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
            {isEn ? 'Verified Page Telemetry & Provenance-Tagged Diagnostics' : '绑定真实租户站点路由 · 明确区分遥测来源与未知排名'}
          </p>
          <h1 className="mt-1 text-2xl font-semibold text-ink">{isEn ? 'Organic Search Performance & Meta Optimization' : '搜索表现与 SEO 诊断中心'}</h1>
        </header>

        <div className="grid gap-6 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
          <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
            <h2 className="text-base font-semibold text-ink">{isEn ? 'Recorded Search Queries & Factual Suggestions' : '搜索词表现与事实对齐诊断建议'}</h2>
            {queries.length > 0 ? (
              <ul className="mt-4 divide-y divide-line">
                {queries.map((q) => {
                  const ctr = q.impressions > 0 ? ((q.clicks / q.impressions) * 100).toFixed(1) : '0.0'
                  const posText = q.avgPositionTenths === null ? 'Unknown' : `#${(q.avgPositionTenths / 10).toFixed(1)}`
                  const isUnverified = q.telemetryProvenance === 'LEGACY_UNSOURCED' || q.telemetryProvenance === 'MANUAL_UNVERIFIED'
                  return (
                    <li key={q.id} className="space-y-1.5 py-3.5 text-sm">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-ink">{q.queryText}</span>
                          <span className="rounded-full bg-canvas px-2 py-0.5 text-xs text-ink-muted">
                            {q.searchEngine} · {q.telemetryProvenance}
                            {isUnverified ? (isEn ? ' (Unverified)' : '（未核验来源）') : ''}
                          </span>
                        </div>
                        <span className="text-xs text-ink-muted">
                          {q.impressions} impr · {q.clicks} clicks · CTR {ctr}% · Pos {posText}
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
                  ? 'No search query records stored yet. Bind a query snapshot to an existing tenant page on the right.'
                  : '尚未录入自然搜索词快照。请在右侧选择已存在的站点页面路由并填写实测曝光与点击数据（未采集排名留空即记录为 Unknown）。'}
              </p>
            )}
          </section>

          <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
            <h2 className="text-base font-semibold text-ink">{isEn ? 'Record Search Query Snapshot' : '录入搜索词表现快照（需绑定真实页面）'}</h2>
            <form method="POST" action="/api/r3r4/growth" className="mt-4 space-y-3">
              <input type="hidden" name="action" value="seed_search_queries" />
              <input type="hidden" name="returnTo" value="/analytics/search-performance" />
              <div className="grid grid-cols-2 gap-3">
                <label className="block text-xs font-medium text-ink">
                  {isEn ? 'Search Engine' : '搜索引擎'}
                  <select
                    name="searchEngine"
                    defaultValue="GOOGLE"
                    className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                  >
                    <option value="GOOGLE">Google</option>
                    <option value="BING">Bing</option>
                  </select>
                </label>
                <label className="block text-xs font-medium text-ink">
                  {isEn ? 'Telemetry Provenance' : '数据来源标识'}
                  <select
                    name="telemetryProvenance"
                    defaultValue="MANUAL_UNVERIFIED"
                    className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                  >
                    <option value="MANUAL_UNVERIFIED">{isEn ? 'Manual Entry (Unverified)' : '手工录入（未核验）'}</option>
                    <option value="MANUAL_IMPORT_CSV">{isEn ? 'CSV Export Import' : '控制台导出 CSV'}</option>
                    <option value="GSC_VERIFIED">{isEn ? 'GSC Verified Snapshot' : 'GSC 核验快照'}</option>
                    <option value="BING_VERIFIED">{isEn ? 'Bing Webmaster Snapshot' : 'Bing 核验快照'}</option>
                  </select>
                </label>
              </div>
              <label className="block text-xs font-medium text-ink">
                {isEn ? 'Search Query' : '搜索词'}
                <input
                  name="queryText"
                  required
                  placeholder={isEn ? 'Enter actual search query' : '输入实际搜索词'}
                  className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                />
              </label>
              <label className="block text-xs font-medium text-ink">
                {isEn ? 'Existing Site Page Route' : '已存在的站点页面路径'}
                <input
                  name="pagePath"
                  required
                  placeholder="/about"
                  className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                />
              </label>
              <div className="grid grid-cols-3 gap-3">
                <label className="block text-xs font-medium text-ink">
                  {isEn ? 'Impressions' : '曝光量'}
                  <input
                    name="impressions"
                    type="number"
                    min="0"
                    required
                    placeholder="0"
                    className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                  />
                </label>
                <label className="block text-xs font-medium text-ink">
                  {isEn ? 'Clicks' : '点击量'}
                  <input
                    name="clicks"
                    type="number"
                    min="0"
                    required
                    placeholder="0"
                    className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                  />
                </label>
                <label className="block text-xs font-medium text-ink">
                  {isEn ? 'Avg Pos (Optional)' : '平均排名（可选）'}
                  <input
                    name="avgPosition"
                    type="number"
                    min="1"
                    max="1000"
                    step="0.1"
                    placeholder="Unknown"
                    className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                  />
                </label>
              </div>
              <button
                type="submit"
                className="ui-interactive inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
              >
                {isEn ? 'Verify Page & Save Search Snapshot' : '校验页面绑定并保存诊断快照'}
              </button>
            </form>
          </section>
        </div>
      </div>
    </AppShell>
  )
}

import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { loadG5LiveReleasePages, loadG5SearchWorkspace } from '@/server/r3r4-growth-store'
import { requireSession } from '@/server/session'

export const dynamic = 'force-dynamic'

const INDEXING_STATUS_OPTIONS = [
  ['INDEXED', 'Indexed (Healthy)', '已正常收录（INDEXED）'],
  ['CRAWLED_NOT_INDEXED', 'Crawled — Currently Not Indexed', '已抓取但未收录（CRAWLED_NOT_INDEXED）'],
  ['DISCOVERED_NOT_INDEXED', 'Discovered — Currently Not Indexed', '已发现但未收录（DISCOVERED_NOT_INDEXED）'],
  ['BLOCKED_NOINDEX', 'Excluded by noindex Tag', '被 noindex 标签拦截（BLOCKED_NOINDEX）'],
  ['CANONICAL_MISMATCH', 'Duplicate / Canonical Mismatch', '规范链接不一致（CANONICAL_MISMATCH）'],
  ['NOT_FOUND_404', 'Not Found (404)', '页面不存在 404（NOT_FOUND_404）'],
] as const

export default async function SearchPerformancePage() {
  const session = await requireSession()
  const [locale, queries, livePages] = await Promise.all([getLocale(), loadG5SearchWorkspace(session), loadG5LiveReleasePages(session)])
  const isEn = locale === 'en'

  const anomalyCount = queries.filter((q) => q.indexingStatus !== 'INDEXED').length
  const lowCtrCount = queries.filter((q) => q.impressions > 0 && (q.clicks / q.impressions) * 100 < 4).length

  return (
    <AppShell current="/analytics" title={isEn ? 'Search Performance & Organic SEO' : '搜索表现与自然搜索词诊断'}>
      <div className="space-y-6">
        <header>
          <p className="text-xs font-medium text-brand">
            {isEn
              ? 'Live Release Page Binding · Indexing Anomaly Diagnostics & Factual CTR Optimization'
              : '绑定线上已发布页面 · 收录异常诊断与基于已确认事实的低点击率优化建议'}
          </p>
          <h1 className="mt-1 text-2xl font-semibold text-ink">{isEn ? 'Organic Search Performance & Indexing Diagnostics' : '搜索表现与收录诊断中心'}</h1>
          <div className="mt-3 flex flex-wrap gap-3 text-xs text-ink-muted">
            <span className="rounded-full border border-line bg-surface px-3 py-1">
              {isEn ? `Live Release Pages: ${livePages.length}` : `线上已发布页面：${livePages.length}`}
            </span>
            <span className="rounded-full border border-line bg-surface px-3 py-1">
              {isEn ? `Recorded Queries: ${queries.length}` : `已接入查询词：${queries.length}`}
            </span>
            <span className="rounded-full border border-line bg-surface px-3 py-1">
              {isEn ? `Indexing Anomalies: ${anomalyCount}` : `收录异常项：${anomalyCount}`}
            </span>
            <span className="rounded-full border border-line bg-surface px-3 py-1">
              {isEn ? `Low CTR (<4%): ${lowCtrCount}` : `低点击率（<4%）：${lowCtrCount}`}
            </span>
          </div>
        </header>

        <div className="grid gap-6 lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1.05fr)]">
          <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
            <h2 className="text-base font-semibold text-ink">
              {isEn ? 'Search Queries, Bound Live Pages & Modification Advice' : '查询词、关联具体页面与收录/点击率修改建议'}
            </h2>
            {queries.length > 0 ? (
              <ul className="mt-4 divide-y divide-line">
                {queries.map((q) => {
                  const ctrNum = q.impressions > 0 ? (q.clicks / q.impressions) * 100 : 0
                  const ctr = ctrNum.toFixed(1)
                  const posText = q.avgPositionTenths === null ? 'Unknown' : `#${(q.avgPositionTenths / 10).toFixed(1)}`
                  const isUnverified = q.telemetryProvenance !== 'GSC_VERIFIED' && q.telemetryProvenance !== 'BING_VERIFIED'
                  const hasAnomaly = q.indexingStatus !== 'INDEXED'
                  const isLowCtr = q.impressions > 0 && ctrNum < 4

                  return (
                    <li key={q.id} className="space-y-2 py-4 text-sm">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-ink">{q.queryText}</span>
                          <span className="rounded-full bg-canvas px-2 py-0.5 text-xs text-ink-muted">
                            {q.searchEngine} · {q.telemetryProvenance}
                            {isUnverified ? (isEn ? ' (Manual)' : '（手工导入）') : ''}
                          </span>
                          <span
                            className={
                              hasAnomaly
                                ? 'rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-xs font-medium text-ink'
                                : 'rounded-full bg-canvas px-2 py-0.5 text-xs text-ink-muted'
                            }
                          >
                            {q.indexingStatus}
                          </span>
                          {isLowCtr ? (
                            <span className="rounded-full border border-line-strong bg-canvas px-2 py-0.5 text-xs font-medium text-ink">
                              {isEn ? 'Low CTR' : '点击率偏低'}
                            </span>
                          ) : null}
                        </div>
                        <span className="text-xs text-ink-muted">
                          {q.impressions} impr · {q.clicks} clicks · CTR {ctr}% · Pos {posText}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="font-mono text-ink">{q.boundPageRoute ?? q.pagePath}</span>
                        {q.boundPageType ? <span className="rounded bg-canvas px-1.5 py-0.5 font-medium text-ink-muted">{q.boundPageType}</span> : null}
                        {q.boundPageId ? (
                          <a href={`/editor?pageId=${encodeURIComponent(q.boundPageId)}`} className="font-medium text-brand underline-offset-2 hover:underline">
                            {isEn ? 'Edit Bound Page →' : '编辑关联页面 →'}
                          </a>
                        ) : null}
                        {q.indexingStatus === 'BLOCKED_NOINDEX' || q.indexingStatus === 'CANONICAL_MISMATCH' ? (
                          <a href="/seo" className="font-medium text-brand underline-offset-2 hover:underline">
                            {isEn ? 'Inspect SEO Meta →' : '检查站点 SEO 设置 →'}
                          </a>
                        ) : null}
                        {q.indexingStatus === 'NOT_FOUND_404' ? (
                          <a href="/seo/redirects" className="font-medium text-brand underline-offset-2 hover:underline">
                            {isEn ? 'Configure 301 Redirect →' : '配置 301 重定向 →'}
                          </a>
                        ) : null}
                      </div>

                      {q.optimizationHint ? (
                        <p className="rounded-[var(--radius-control)] bg-brand-soft/50 px-3 py-2 text-xs text-brand-strong">{q.optimizationHint}</p>
                      ) : null}
                    </li>
                  )
                })}
              </ul>
            ) : (
              <p className="mt-4 text-sm text-ink-muted">
                {isEn
                  ? 'No search query records stored yet. Select a live published page on the right or import a Search Console / Bing Webmaster CSV table.'
                  : '尚未录入搜索表现记录。请在右侧选择线上已发布页面录入单条快照，或批量粘贴站长工具导出的 CSV 查询词与收录问题表。'}
              </p>
            )}
          </section>

          <div className="space-y-6">
            <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
              <h2 className="text-base font-semibold text-ink">{isEn ? 'Record Query & Indexing Snapshot' : '录入单条查询词与收录状态（关联线上页面）'}</h2>
              <form method="POST" action="/api/r3r4/growth" className="mt-4 space-y-3">
                <input type="hidden" name="action" value="seed_search_queries" />
                <input type="hidden" name="returnTo" value="/analytics/search-performance" />
                <div className="grid grid-cols-2 gap-3">
                  <label className="block text-xs font-medium text-ink">
                    {isEn ? 'Search Engine' : '搜索引擎'}
                    <select
                      name="searchEngine"
                      defaultValue="GOOGLE"
                      aria-invalid="false"
                      className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                    >
                      <option value="GOOGLE">Google Search Console</option>
                      <option value="BING">Bing Webmaster</option>
                    </select>
                  </label>
                  <label className="block text-xs font-medium text-ink">
                    {isEn ? 'Telemetry Provenance' : '数据来源标识'}
                    <select
                      name="telemetryProvenance"
                      defaultValue="MANUAL_UNVERIFIED"
                      aria-invalid="false"
                      className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                    >
                      <option value="MANUAL_UNVERIFIED">{isEn ? 'Manual Entry' : '手工录入'}</option>
                      <option value="MANUAL_IMPORT_CSV">{isEn ? 'Webmaster CSV Export' : '站长工具 CSV'}</option>
                    </select>
                  </label>
                </div>

                <div>
                  <label htmlFor="g5-bound-page-path" className="block text-xs font-medium text-ink">
                    {isEn ? 'Bound Live Release Page' : '关联已上线页面（仅限当前 LIVE 版本）'}
                  </label>
                  {livePages.length > 0 ? (
                    <select
                      id="g5-bound-page-path"
                      name="pagePath"
                      required
                      defaultValue={livePages[0]?.route ?? '/'}
                      aria-invalid="false"
                      className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                    >
                      {livePages.map((lp) => (
                        <option key={`${lp.id}-${lp.locale}`} value={lp.route}>
                          {`${lp.route} (${lp.localizedPath} · ${lp.pageType})`}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      id="g5-bound-page-path"
                      name="pagePath"
                      required
                      aria-invalid="false"
                      placeholder={isEn ? '/ (publish a live release in /editor first)' : '/（请先在编辑器发布上线站点）'}
                      className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                    />
                  )}
                </div>

                <label className="block text-xs font-medium text-ink">
                  {isEn ? 'Indexing Status' : '收录状态 / 异常类型'}
                  <select
                    name="indexingStatus"
                    defaultValue="INDEXED"
                    aria-invalid="false"
                    className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                  >
                    {INDEXING_STATUS_OPTIONS.map(([code, en, zh]) => (
                      <option key={code} value={code}>
                        {isEn ? en : zh}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block text-xs font-medium text-ink">
                  {isEn ? 'Search Query' : '查询词'}
                  <input
                    name="queryText"
                    required
                    aria-invalid="false"
                    placeholder={isEn ? 'e.g. ip66 led high bay manufacturer' : '例如：ip66 led high bay manufacturer'}
                    className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                  />
                </label>

                <div className="grid grid-cols-3 gap-3">
                  <label className="block text-xs font-medium text-ink">
                    {isEn ? 'Impressions' : '展示量'}
                    <input
                      name="impressions"
                      type="number"
                      min="0"
                      required
                      aria-invalid="false"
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
                      aria-invalid="false"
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
                  {isEn ? 'Bind Live Page & Generate Advice' : '绑定上线页面并生成修改建议'}
                </button>
              </form>
            </section>

            <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
              <h2 className="text-base font-semibold text-ink">
                {isEn ? 'Bulk Import Search Console / Bing CSV' : '批量导入站长工具 CSV（查询词与收录问题）'}
              </h2>
              <p className="mt-1 text-xs text-ink-muted">
                {isEn
                  ? 'Columns: query,page_path,impressions,clicks,avg_position,indexing_status (every row is tagged MANUAL_IMPORT_CSV and verified against live release routes).'
                  : '格式：query,page_path,impressions,clicks,avg_position,indexing_status（自动标记为 MANUAL_IMPORT_CSV 并逐行校验已上线页面路由）。'}
              </p>
              <form method="POST" action="/api/r3r4/growth" encType="multipart/form-data" className="mt-3 space-y-3">
                <input type="hidden" name="action" value="import_search_csv" />
                <input type="hidden" name="returnTo" value="/analytics/search-performance" />
                <label className="block text-xs font-medium text-ink">
                  {isEn ? 'Source Webmaster Tool' : '来源站长工具'}
                  <select
                    name="searchEngine"
                    defaultValue="GOOGLE"
                    aria-invalid="false"
                    className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                  >
                    <option value="GOOGLE">Google Search Console</option>
                    <option value="BING">Bing Webmaster</option>
                  </select>
                </label>
                <label className="block text-xs font-medium text-ink">
                  {isEn ? 'Upload CSV File (Optional)' : '上传 CSV 文件（可选）'}
                  <input
                    type="file"
                    name="csvFile"
                    accept=".csv,text/csv,text/plain"
                    className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-xs text-ink"
                  />
                </label>
                <label className="block text-xs font-medium text-ink">
                  {isEn ? 'Or Paste CSV Rows' : '或直接粘贴 CSV 行'}
                  <textarea
                    name="csvText"
                    rows={4}
                    placeholder={'query,page_path,impressions,clicks,avg_position,indexing_status\nled high bay,/,420,8,7.4,INDEXED'}
                    className="mt-1 block w-full rounded-[var(--radius-control)] border border-line-strong bg-surface p-3 font-mono text-xs text-ink"
                  />
                </label>
                <button
                  type="submit"
                  className="ui-interactive inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
                >
                  {isEn ? 'Validate Routes & Import CSV' : '校验页面路由并批量导入 CSV'}
                </button>
              </form>
            </section>
          </div>
        </div>
      </div>
    </AppShell>
  )
}

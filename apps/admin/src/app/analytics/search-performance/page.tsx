import { getLocale } from 'next-intl/server'
import { pageTypeName } from '@/app/editor/page-type-names'
import { AppShell } from '@/components/app-shell'
import {
  formatLocalizedG5Advice,
  formatLocalizedIndexingStatus,
  G5_LOW_CTR_MIN_IMPRESSIONS,
  G5_LOW_CTR_THRESHOLD_PERCENT,
  loadG5SearchTotals,
  loadG5SearchWorkspace,
  loadG5SiteRouteCatalog,
} from '@/server/r3r4-growth-store'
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

function describeSearchPerformanceError(code: string, isEn: boolean): string {
  switch (code) {
    case 'unverified_page_path':
      return isEn
        ? 'That URL or path is not part of the live published storefront (only live release pages, /products/<active-slug>, /contact, /privacy, /terms, or NOT_FOUND_404 paths can be recorded).'
        : '该网址或路径不属于当前已发布的线上站点（仅支持已上线页面、/products/<已上架产品>、/contact、/privacy、/terms，或将状态选为 404 未找到以记录失效链接）。'
    case 'invalid_impressions_or_clicks':
      return isEn
        ? 'Impressions and clicks must be non-negative whole numbers, and clicks cannot exceed impressions.'
        : '展示量与点击量必须为非负整数，且点击量不能大于展示量。'
    case 'missing_impressions_or_clicks':
      return isEn ? 'Enter both impressions and clicks.' : '请填写展示量与点击量。'
    case 'invalid_avg_position':
      return isEn ? 'Average position must be between 1.0 and 1000.0 (or left blank if unknown).' : '平均排名须在 1.0 到 1000.0 之间（未知可留空）。'
    case 'forbidden_search_role':
    case 'forbidden_viewer_mutation':
      return isEn
        ? 'Your member role cannot record search data. Ask an owner, admin or editor.'
        : '当前成员角色不能录入搜索数据。请让所有者、管理员或编辑来录入。'
    case 'missing_indexing_status':
      return isEn
        ? 'This export has no reason column. Choose the indexing status of the report it came from, then import again.'
        : '该导出文件没有原因列。请选择它所属报告的收录状态后重新导入。'
    case 'missing_query_page':
      return isEn
        ? 'Some rows have no page. Choose "Page these queries belong to", then import again.'
        : '部分行没有页面地址。请先选择“这些查询词所属页面”，再重新导入。'
    case 'search_csv_batch_too_large':
      return isEn ? 'Import at most 1,000 rows at a time.' : '每次最多导入 1000 行。'
    case 'invalid_indexing_status':
      return isEn ? 'Unrecognized indexing status or coverage reason in import.' : '未能识别该收录状态或覆盖率异常原因。'
    case 'empty_search_csv':
      return isEn
        ? 'Provide at least one CSV or JSON row from Google Search Console or Bing Webmaster.'
        : '请上传或粘贴至少一条 Google Search Console / Bing Webmaster 的 CSV 或 JSON 记录。'
    case 'invalid_search_json':
    case 'invalid_search_json_row':
      return isEn ? 'Malformed JSON file or pasted JSON array.' : 'JSON 格式有误，请检查括号与字段格式。'
    case 'invalid_search_csv_columns':
      return isEn
        ? 'Unrecognized CSV columns. Include headers (e.g. Top queries,Page,Clicks,Impressions,CTR,Position) or query,page_path,impressions,clicks,avg_position,indexing_status.'
        : 'CSV 列数不匹配，请包含站长工具表头（如 Top queries,Page,Clicks,Impressions,CTR,Position）或按 query,page_path,impressions,clicks,avg_position,indexing_status 填写。'
    case 'invalid_search_query_input':
      return isEn
        ? 'Enter a valid search query (2–240 chars) and a valid page path or full https:// URL.'
        : '请输入有效的查询词（2–240 字符）及以 / 开头或 https:// 开头的页面地址。'
    default:
      return isEn ? `Could not save search snapshot (${code}).` : `保存搜索表现数据未通过校验（${code}）。`
  }
}

export default async function SearchPerformancePage(props?: { readonly searchParams?: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await requireSession()
  const [locale, queries, totals, catalog, resolvedSearch] = await Promise.all([
    getLocale(),
    loadG5SearchWorkspace(session),
    loadG5SearchTotals(session),
    loadG5SiteRouteCatalog(session),
    props?.searchParams ? props.searchParams : Promise.resolve({} as Record<string, string | string[] | undefined>),
  ])
  const isEn = locale === 'en'
  const rawError = resolvedSearch?.error
  const errorCode = typeof rawError === 'string' ? rawError.trim() : Array.isArray(rawError) ? (rawError[0] ?? '').trim() : ''

  const livePages = catalog.livePages
  const rawLine = resolvedSearch?.line
  const errorLine = typeof rawLine === 'string' && /^\d{1,5}$/.test(rawLine) ? rawLine : null

  return (
    <AppShell current="/analytics" title={isEn ? 'Search Performance & Organic SEO' : '搜索表现与自然搜索词诊断'}>
      <div className="space-y-6">
        <header>
          <p className="text-xs font-medium text-brand">
            {isEn
              ? 'Live Storefront & Catalog Route Binding · GSC/Bing CSV+JSON Import & Bilingual SEO Diagnostics'
              : '关联线上页面与产品目录路由 · 支持 GSC/Bing CSV 与 JSON 导入及中文收录/点击率优化建议'}
          </p>
          <h1 className="mt-1 text-2xl font-semibold text-ink">{isEn ? 'Organic Search Performance & Indexing Diagnostics' : '搜索表现与收录诊断中心'}</h1>
          <div className="mt-3 flex flex-wrap gap-3 text-xs text-ink-muted">
            <span className="rounded-full border border-line bg-surface px-3 py-1">
              {isEn ? `Live Release Pages: ${livePages.length}` : `线上已发布页面：${livePages.length}`}
            </span>
            <span className="rounded-full border border-line bg-surface px-3 py-1">
              {isEn ? `Active Product Pages: ${catalog.catalogProducts.length}` : `已上架产品页：${catalog.catalogProducts.length}`}
            </span>
            <span className="rounded-full border border-line bg-surface px-3 py-1">
              {isEn ? `Organic Storefront Visits: ${catalog.organicPageviewsCount}` : `自然搜索实测访问：${catalog.organicPageviewsCount}`}
            </span>
            <span className="rounded-full border border-line bg-surface px-3 py-1">
              {isEn ? `Recorded Queries: ${totals.queries}` : `已接入查询词：${totals.queries}`}
            </span>
            <span className="rounded-full border border-line bg-surface px-3 py-1">
              {isEn ? `Indexing Anomalies: ${totals.anomalies}` : `收录异常项：${totals.anomalies}`}
            </span>
            <span className="rounded-full border border-line bg-surface px-3 py-1">
              {isEn ? `Low CTR (≥10 impr, <4%): ${totals.lowCtr}` : `低点击率（展示≥10 且 <4%）：${totals.lowCtr}`}
            </span>
          </div>
        </header>

        {errorCode ? (
          <div role="alert" className="rounded-[var(--radius-control)] border border-amber-500/50 bg-amber-500/10 px-4 py-3 text-sm text-ink">
            {errorLine ? (isEn ? `Line ${errorLine}: ` : `第 ${errorLine} 行：`) : ''}
            {describeSearchPerformanceError(errorCode, isEn)}
          </div>
        ) : null}

        <div className="grid gap-6 lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1.05fr)]">
          <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
            <h2 className="text-base font-semibold text-ink">
              {isEn ? 'Search Queries, Bound Live Pages & Modification Advice' : '查询词、关联具体页面与收录/点击率修改建议'}
            </h2>
            {totals.queries > queries.length ? (
              <p className="mt-1 text-xs text-ink-muted">
                {isEn
                  ? `Showing ${queries.length} of ${totals.queries}: indexing problems first, then by impressions.`
                  : `共 ${totals.queries} 条，显示其中 ${queries.length} 条：收录异常在前，其余按展示量排序。`}
              </p>
            ) : null}
            {queries.length > 0 ? (
              <ul className="mt-4 divide-y divide-line">
                {queries.map((q) => {
                  const ctrNum = q.impressions > 0 ? (q.clicks / q.impressions) * 100 : 0
                  const ctr = ctrNum.toFixed(1)
                  const posText = q.avgPositionTenths === null ? (isEn ? 'Unknown' : '未知') : `#${(q.avgPositionTenths / 10).toFixed(1)}`
                  const isUnverified = q.telemetryProvenance !== 'GSC_VERIFIED' && q.telemetryProvenance !== 'BING_VERIFIED'
                  const hasAnomaly = q.indexingStatus !== 'INDEXED'
                  const isLowCtr = q.impressions >= G5_LOW_CTR_MIN_IMPRESSIONS && ctrNum < G5_LOW_CTR_THRESHOLD_PERCENT
                  const editorLocale = q.boundPageLocale ?? catalog.defaultLocale ?? 'en'
                  const liveStorefrontHref = catalog.siteBaseUrl && q.indexingStatus !== 'NOT_FOUND_404' ? `${catalog.siteBaseUrl}${q.pagePath}` : null
                  const localizedAdvice = formatLocalizedG5Advice(q, isEn)
                  const localizedStatus = formatLocalizedIndexingStatus(q.indexingStatus, isEn)

                  return (
                    <li key={q.id} className="space-y-2 py-4 text-sm">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-ink">{q.queryText}</span>
                          <span className="rounded-full bg-canvas px-2 py-0.5 text-xs text-ink-muted">
                            {q.searchEngine} · {q.telemetryProvenance}
                            {isUnverified ? (isEn ? ' (Manual)' : '（站长导入/手工）') : ''}
                          </span>
                          <span
                            className={
                              hasAnomaly
                                ? 'rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-xs font-medium text-ink'
                                : 'rounded-full bg-canvas px-2 py-0.5 text-xs text-ink-muted'
                            }
                          >
                            {localizedStatus}
                          </span>
                          {isLowCtr ? (
                            <span className="rounded-full border border-line-strong bg-canvas px-2 py-0.5 text-xs font-medium text-ink">
                              {isEn ? 'Low CTR' : '点击率偏低'}
                            </span>
                          ) : null}
                        </div>
                        <span className="text-xs text-ink-muted">
                          {isEn
                            ? `${q.impressions} impr · ${q.clicks} clicks · CTR ${ctr}% · Pos ${posText}`
                            : `展示 ${q.impressions} · 点击 ${q.clicks} · 点击率 ${ctr}% · 排名 ${posText}`}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="font-mono text-ink">{q.boundPageRoute ?? q.pagePath}</span>
                        {q.boundPageType ? <span className="rounded bg-canvas px-1.5 py-0.5 font-medium text-ink-muted">{q.boundPageType}</span> : null}
                        {q.boundPageId ? (
                          <a
                            href={`/editor?pageId=${encodeURIComponent(q.boundPageId)}&locale=${encodeURIComponent(editorLocale)}`}
                            className="font-medium text-brand underline-offset-2 hover:underline"
                          >
                            {isEn ? 'Edit Bound Page →' : '编辑关联页面 →'}
                          </a>
                        ) : q.boundPageType === 'PRODUCT_DETAIL' || q.boundPageType === 'PRODUCT_LIST' ? (
                          <a href="/products" className="font-medium text-brand underline-offset-2 hover:underline">
                            {isEn ? 'Edit Product Specs →' : '编辑产品规格 →'}
                          </a>
                        ) : null}
                        {liveStorefrontHref ? (
                          <a
                            href={liveStorefrontHref}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="font-medium text-ink-muted underline-offset-2 hover:text-ink hover:underline"
                          >
                            {isEn ? 'View Live URL ↗' : '查看线上页面 ↗'}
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

                      <p className="rounded-[var(--radius-control)] bg-brand-soft/50 px-3 py-2 text-xs text-brand-strong">{localizedAdvice}</p>
                    </li>
                  )
                })}
              </ul>
            ) : (
              <p className="mt-4 text-sm text-ink-muted">
                {isEn
                  ? 'No search query records stored yet. Select a live published page on the right or import a Search Console / Bing Webmaster CSV or JSON file.'
                  : '尚未录入搜索表现记录。请在右侧选择线上已发布页面录入快照，或直接上传/粘贴 Google Search Console 与 Bing Webmaster 导出的 CSV / JSON 文件。'}
              </p>
            )}
          </section>

          <div className="space-y-6">
            <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
              <h2 id="g5-single-snapshot-heading" className="text-base font-semibold text-ink">
                {isEn ? 'Record Query & Indexing Snapshot' : '录入单条查询词与收录状态（支持完整网址或路径）'}
              </h2>
              <form method="POST" action="/api/r3r4/growth" aria-labelledby="g5-single-snapshot-heading" className="mt-4 space-y-3">
                <input type="hidden" name="action" value="seed_search_queries" />
                <input type="hidden" name="returnTo" value="/analytics/search-performance" />
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="g5-search-engine" className="block text-xs font-medium text-ink">
                      {isEn ? 'Search Engine' : '搜索引擎'}
                    </label>
                    <select
                      id="g5-search-engine"
                      name="searchEngine"
                      defaultValue="GOOGLE"
                      aria-invalid="false"
                      className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                    >
                      <option value="GOOGLE">Google Search Console</option>
                      <option value="BING">Bing Webmaster</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="g5-provenance" className="block text-xs font-medium text-ink">
                      {isEn ? 'Telemetry Provenance' : '数据来源标识'}
                    </label>
                    <select
                      id="g5-provenance"
                      name="telemetryProvenance"
                      defaultValue="MANUAL_UNVERIFIED"
                      aria-invalid="false"
                      className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                    >
                      <option value="MANUAL_UNVERIFIED">{isEn ? 'Manual Entry' : '手工录入'}</option>
                      <option value="MANUAL_IMPORT_CSV">{isEn ? 'Webmaster Export' : '站长工具导出'}</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label htmlFor="g5-bound-page-path" className="block text-xs font-medium text-ink">
                    {isEn ? 'Live Page / Product URL or Path' : '关联已上线页面、产品页或 404 路径'}
                  </label>
                  {livePages.length > 0 ? (
                    <>
                      <input
                        id="g5-bound-page-path"
                        name="pagePath"
                        list="g5-live-route-datalist"
                        required
                        defaultValue={livePages[0]?.route ?? '/'}
                        autoCorrect="off"
                        autoCapitalize="none"
                        spellCheck={false}
                        aria-invalid="false"
                        placeholder={isEn ? '/ or /products/slug or full https:// URL' : '/ 或 /products/slug 或完整 https:// 网址'}
                        className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                      />
                      <datalist id="g5-live-route-datalist">
                        {livePages.map((lp) => (
                          <option key={`${lp.id}-${lp.locale}`} value={lp.route}>
                            {`${lp.route} (${lp.localizedPath} · ${pageTypeName(lp.pageType, !isEn)})`}
                          </option>
                        ))}
                        <option value="/products">{isEn ? '/products (Catalog Index)' : '/products（产品总览页）'}</option>
                        {catalog.catalogProducts.map((prod) => (
                          <option key={prod.id} value={prod.route}>
                            {`${prod.route} (${prod.nameZh} · PRODUCT_DETAIL)`}
                          </option>
                        ))}
                        <option value="/contact">{isEn ? '/contact (Contact Page)' : '/contact（联系我们）'}</option>
                        <option value="/privacy">{isEn ? '/privacy (Privacy Policy)' : '/privacy（隐私政策）'}</option>
                        <option value="/terms">{isEn ? '/terms (Terms)' : '/terms（服务条款）'}</option>
                      </datalist>
                    </>
                  ) : (
                    <input
                      id="g5-bound-page-path"
                      name="pagePath"
                      required
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      aria-invalid="false"
                      placeholder={isEn ? '/ (publish a live release in /editor first)' : '/（请先在编辑器发布上线站点）'}
                      className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                    />
                  )}
                </div>

                <div>
                  <label htmlFor="g5-indexing-status" className="block text-xs font-medium text-ink">
                    {isEn ? 'Indexing Status' : '收录状态 / 异常类型'}
                  </label>
                  <select
                    id="g5-indexing-status"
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
                </div>

                <div>
                  <label htmlFor="g5-query-text" className="block text-xs font-medium text-ink">
                    {isEn ? 'Search Query (Optional for Indexing Anomalies)' : '查询词（仅记录页面收录异常时可留空）'}
                  </label>
                  <input
                    id="g5-query-text"
                    name="queryText"
                    aria-invalid="false"
                    placeholder={isEn ? 'e.g. ip66 led high bay manufacturer' : '例如：ip66 led high bay manufacturer'}
                    className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                  />
                </div>

                <div className="grid grid-cols-3 gap-3">
                  <div>
                    <label htmlFor="g5-impressions" className="block text-xs font-medium text-ink">
                      {isEn ? 'Impressions' : '展示量'}
                    </label>
                    <input
                      id="g5-impressions"
                      name="impressions"
                      type="number"
                      min="0"
                      defaultValue="0"
                      required
                      aria-invalid="false"
                      className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                    />
                  </div>
                  <div>
                    <label htmlFor="g5-clicks" className="block text-xs font-medium text-ink">
                      {isEn ? 'Clicks' : '点击量'}
                    </label>
                    <input
                      id="g5-clicks"
                      name="clicks"
                      type="number"
                      min="0"
                      defaultValue="0"
                      required
                      aria-invalid="false"
                      className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                    />
                  </div>
                  <div>
                    <label htmlFor="g5-avg-pos" className="block text-xs font-medium text-ink">
                      {isEn ? 'Avg Pos (Optional)' : '平均排名（可选）'}
                    </label>
                    <input
                      id="g5-avg-pos"
                      name="avgPosition"
                      type="number"
                      min="1"
                      max="1000"
                      step="0.1"
                      placeholder={isEn ? 'Unknown' : '未知'}
                      className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  className="ui-interactive inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
                >
                  {isEn ? 'Bind Live Route & Generate Advice' : '校验页面路由并生成修改建议'}
                </button>
              </form>
            </section>

            <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
              <h2 id="g5-bulk-import-heading" className="text-base font-semibold text-ink">
                {isEn ? 'Bulk Import GSC / Bing CSV or JSON' : '批量导入 GSC / Bing 站长工具 CSV 或 JSON'}
              </h2>
              <p className="mt-1 text-xs text-ink-muted">
                {isEn
                  ? 'Accepts real Google Search Console & Bing Webmaster CSV headers (Top queries, Page/URL, Clicks, Impressions, CTR%, Position, Reason/Indexing status), URL-only indexing tables, or JSON arrays/rows.'
                  : '支持直接导入 Google Search Console 与 Bing Webmaster 原始 CSV（含 Top queries、Page/URL、Clicks、Impressions、带 % 的 CTR、Position、Reason 收录原因）、纯网址收录状态表或 JSON 数组。'}
              </p>
              <form method="POST" action="/api/r3r4/growth" encType="multipart/form-data" aria-labelledby="g5-bulk-import-heading" className="mt-3 space-y-3">
                <input type="hidden" name="action" value="import_search_csv" />
                <input type="hidden" name="returnTo" value="/analytics/search-performance" />
                <div>
                  <label htmlFor="g5-import-engine" className="block text-xs font-medium text-ink">
                    {isEn ? 'Source Webmaster Tool' : '来源站长工具'}
                  </label>
                  <select
                    id="g5-import-engine"
                    name="searchEngine"
                    defaultValue="GOOGLE"
                    aria-invalid="false"
                    className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                  >
                    <option value="GOOGLE">Google Search Console</option>
                    <option value="BING">Bing Webmaster</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="g5-import-default-status" className="block text-xs font-medium text-ink">
                    {isEn ? 'Status for rows without a reason column' : '没有原因列的行按此收录状态记录'}
                  </label>
                  <select
                    id="g5-import-default-status"
                    name="defaultIndexingStatus"
                    defaultValue=""
                    className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                  >
                    <option value="">{isEn ? 'Use the file as it is' : '按文件内容'}</option>
                    {INDEXING_STATUS_OPTIONS.map(([code, en, zh]) => (
                      <option key={code} value={code}>
                        {isEn ? en : zh}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="g5-import-default-page" className="block text-xs font-medium text-ink">
                    {isEn ? 'Page these queries belong to' : '这些查询词所属页面'}
                  </label>
                  <select
                    id="g5-import-default-page"
                    name="defaultPagePath"
                    defaultValue=""
                    className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink"
                  >
                    <option value="">{isEn ? 'Use the pages in the file' : '使用文件中的页面'}</option>
                    {[...new Set(livePages.map((lp) => lp.route))].map((route) => (
                      <option key={route} value={route}>
                        {route}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="g5-csv-file" className="block text-xs font-medium text-ink">
                    {isEn ? 'Upload CSV or JSON File (Optional)' : '上传 CSV 或 JSON 文件（可选）'}
                  </label>
                  <input
                    id="g5-csv-file"
                    type="file"
                    name="csvFile"
                    accept=".csv,.json,text/csv,application/json,text/plain"
                    className="mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-xs text-ink"
                  />
                </div>
                <div>
                  <label htmlFor="g5-csv-text" className="block text-xs font-medium text-ink">
                    {isEn ? 'Or Paste CSV / JSON Rows' : '或直接粘贴 CSV / JSON 内容'}
                  </label>
                  <textarea
                    id="g5-csv-text"
                    name="csvText"
                    rows={4}
                    placeholder={
                      'Top queries,Page,Clicks,Impressions,CTR,Position\nled high bay,https://acme.residential-agent.com/products/dl-100,8,420,1.9%,7.4'
                    }
                    className="mt-1 block w-full rounded-[var(--radius-control)] border border-line-strong bg-surface p-3 font-mono text-xs text-ink"
                  />
                </div>
                <button
                  type="submit"
                  className="ui-interactive inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
                >
                  {isEn ? 'Validate Routes & Import Data' : '校验路由并批量导入 CSV / JSON'}
                </button>
              </form>
            </section>
          </div>
        </div>
      </div>
    </AppShell>
  )
}

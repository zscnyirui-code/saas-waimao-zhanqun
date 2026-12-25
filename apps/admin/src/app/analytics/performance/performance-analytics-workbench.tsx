'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import en from './messages.en.json'
import zhCN from './messages.zh-CN.json'
import {
  buildRankedProductRows,
  computeRelativeBarPercent,
  normalizePerformancePeriod,
  type PageviewItem,
  PERFORMANCE_PERIODS,
  type PerformancePeriod,
  pageviewsResponseSchema,
  summarizePageviewWindow,
  type TopProductItem,
  topProductsResponseSchema,
} from './performance-analytics-model'

type LoadFailure = 'unauthenticated' | 'forbidden' | 'failed'
type PageviewsState = 'loading' | LoadFailure | { items: PageviewItem[] }
type TopProductsState = 'loading' | LoadFailure | { products: TopProductItem[] }

export interface PerformanceAnalyticsWorkbenchProps {
  productNames?: Readonly<Record<string, string>>
  locale: string
  initialPeriod?: PerformancePeriod
  referenceUtcDay?: string
  /** 服务端已从落库事件算好的每日浏览量；给了就不再请求接口。 */
  storedPageviews?: PageviewItem[]
}

async function fetchPageviews(signal: AbortSignal): Promise<Exclude<PageviewsState, 'loading'>> {
  const res = await fetch('/api/analytics/pageviews', {
    cache: 'no-store',
    mode: 'same-origin',
    redirect: 'error',
    signal,
  })
  if (res.status === 401) return 'unauthenticated'
  if (res.status === 403) return 'forbidden'
  if (res.status !== 200) return 'failed'
  const parsed = pageviewsResponseSchema.safeParse(await res.json())
  return parsed.success ? { items: parsed.data.items } : 'failed'
}

async function fetchTopProducts(signal: AbortSignal): Promise<Exclude<TopProductsState, 'loading'>> {
  // G1-05 contract: GET /api/analytics/top-products strictly forbids query parameters.
  const res = await fetch('/api/analytics/top-products', {
    cache: 'no-store',
    mode: 'same-origin',
    redirect: 'error',
    signal,
  })
  if (res.status === 401) return 'unauthenticated'
  if (res.status === 403) return 'forbidden'
  if (res.status !== 200) return 'failed'
  const parsed = topProductsResponseSchema.safeParse(await res.json())
  return parsed.success ? { products: parsed.data.products } : 'failed'
}

export function PerformanceAnalyticsWorkbench({ locale, initialPeriod, referenceUtcDay, storedPageviews, productNames }: PerformanceAnalyticsWorkbenchProps) {
  const copy = locale === 'en' ? en : zhCN
  const [period, setPeriod] = useState<PerformancePeriod>(() => normalizePerformancePeriod(initialPeriod))

  const [pvState, setPvState] = useState<PageviewsState>(storedPageviews ? { items: storedPageviews } : 'loading')
  const [pvReloadKey, setPvReloadKey] = useState(0)

  const [tpState, setTpState] = useState<TopProductsState>('loading')
  const [tpReloadKey, setTpReloadKey] = useState(0)

  // biome-ignore lint/correctness/useExhaustiveDependencies: pvReloadKey triggers isolated pageviews retry
  useEffect(() => {
    if (storedPageviews) return
    const controller = new AbortController()
    setPvState('loading')
    void fetchPageviews(controller.signal).then(
      (next) => {
        if (!controller.signal.aborted) setPvState(next)
      },
      () => {
        if (!controller.signal.aborted) setPvState('failed')
      },
    )
    return () => controller.abort()
  }, [pvReloadKey])

  // biome-ignore lint/correctness/useExhaustiveDependencies: tpReloadKey triggers isolated top-products retry
  useEffect(() => {
    const controller = new AbortController()
    setTpState('loading')
    void fetchTopProducts(controller.signal).then(
      (next) => {
        if (!controller.signal.aborted) setTpState(next)
      },
      () => {
        if (!controller.signal.aborted) setTpState('failed')
      },
    )
    return () => controller.abort()
  }, [tpReloadKey])

  const handleSelectPeriod = (next: PerformancePeriod) => {
    setPeriod(next)
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href)
      url.searchParams.set('period', next)
      window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`)
    }
  }

  const pvLoaded = typeof pvState === 'object'
  const windowSummary = pvLoaded ? summarizePageviewWindow(pvState.items, period, referenceUtcDay) : null

  const observedSumText = windowSummary?.observedSum ?? '—'
  const observedDaysText = windowSummary ? String(windowSummary.observedDays) : '—'
  const unrecordedDaysText = windowSummary ? String(windowSummary.unrecordedDays) : '—'
  const latestObservedText = windowSummary?.latestObserved ? windowSummary.latestObserved.pageviews : '—'
  const latestObservedDayCaption = windowSummary?.latestObserved
    ? `${copy.pageviews.latestDayPrefix}${windowSummary.latestObserved.day}`
    : copy.pageviews.latestDayNone

  const tpLoaded = typeof tpState === 'object'
  const rankedProducts = tpLoaded ? buildRankedProductRows(tpState.products, copy.topProducts.itemPrefix) : { rows: [], totalTopViews: null }

  const renderPanelFailure = (failure: LoadFailure, retryModule: 'pageviews' | 'top-products', onRetry: () => void) => (
    <div className="mt-4 space-y-3 rounded-[var(--radius-control)] border border-danger/25 bg-danger-soft p-4 text-sm">
      <p role="alert" className="text-danger [overflow-wrap:anywhere]">
        {copy.common[failure]}
      </p>
      <div className="flex flex-wrap items-center gap-2.5">
        {failure === 'unauthenticated' ? (
          <a
            href="/login"
            className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-4 py-2 text-sm font-medium text-ink hover:bg-surface-hover"
          >
            {copy.common.signIn}
          </a>
        ) : (
          <Button type="button" variant="outline" data-perf-retry={retryModule} onClick={onRetry} className="min-h-11">
            {copy.common.retry}
          </Button>
        )}
      </div>
    </div>
  )

  return (
    <div data-perf-workbench className="mt-4 max-w-6xl space-y-6 md:mt-6">
      {/* Panel 1: Daily Pageviews & Window Coverage */}
      <section
        data-perf-module="pageviews"
        aria-labelledby="perf-pageviews-heading"
        className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:p-6"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            <h2 id="perf-pageviews-heading" className="type-h2 text-ink">
              {copy.pageviews.title}
            </h2>
            <p className="type-body text-ink-muted">{copy.pageviews.scope}</p>
          </div>

          <fieldset className="inline-flex flex-wrap rounded-[var(--radius-control)] bg-surface-muted p-1">
            <legend className="sr-only">{copy.pageviews.periodGroupLabel}</legend>
            {PERFORMANCE_PERIODS.map((key) => {
              const active = period === key
              return (
                <button
                  key={key}
                  type="button"
                  data-perf-period={key}
                  aria-pressed={active}
                  onClick={() => handleSelectPeriod(key)}
                  className="ui-interactive min-h-11 rounded-[calc(var(--radius-control)-2px)] px-3 text-xs font-medium text-ink-muted hover:text-ink aria-pressed:bg-surface aria-pressed:text-ink aria-pressed:shadow-[var(--shadow-card)] sm:text-sm"
                >
                  {copy.pageviews.periods[key]}
                </button>
              )
            })}
          </fieldset>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <article className="min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
            <p className="type-caption text-ink-muted">{copy.pageviews.observedSumLabel}</p>
            <p data-perf-metric="observed-sum" className="type-metric mt-1.5 text-ink tabular-nums [overflow-wrap:anywhere]">
              {observedSumText}
            </p>
          </article>

          <article className="min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
            <p className="type-caption text-ink-muted">{copy.pageviews.observedDaysLabel}</p>
            <p data-perf-metric="observed-days" className="type-metric mt-1.5 text-ink tabular-nums">
              {observedDaysText}
            </p>
          </article>

          <article className="min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
            <p className="type-caption text-ink-muted">{copy.pageviews.unrecordedDaysLabel}</p>
            <p data-perf-metric="unrecorded-days" className="type-metric mt-1.5 text-ink tabular-nums">
              {unrecordedDaysText}
            </p>
          </article>

          <article className="min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
            <p className="type-caption text-ink-muted">{copy.pageviews.latestObservedLabel}</p>
            <p data-perf-metric="latest-observed" className="type-metric mt-1.5 text-ink tabular-nums [overflow-wrap:anywhere]">
              {latestObservedText}
            </p>
            <p data-perf-latest-day className="type-caption mt-1 text-ink-subtle">
              {latestObservedDayCaption}
            </p>
          </article>
        </div>

        <div
          role="note"
          data-perf-coverage-note
          className="mt-3 rounded-[var(--radius-control)] border border-info/25 bg-info-soft px-3.5 py-2.5 text-xs leading-relaxed text-ink"
        >
          {copy.pageviews.coverageSummary}
        </div>

        {pvState === 'loading' ? (
          <div aria-busy="true" className="mt-4 flex items-center gap-3 rounded-[var(--radius-control)] bg-surface-muted p-4 text-sm text-ink-muted">
            <progress aria-label={copy.common.loading} className="h-2 w-24 accent-brand" />
            <span>{copy.common.loading}</span>
          </div>
        ) : typeof pvState === 'string' ? (
          renderPanelFailure(pvState, 'pageviews', () => setPvReloadKey((n) => n + 1))
        ) : !windowSummary || windowSummary.observedItems.length === 0 ? (
          <p role="status" className="mt-4 rounded-[var(--radius-control)] border border-line bg-canvas p-4 text-sm text-ink-muted">
            {pvState.items.length === 0 ? copy.pageviews.emptyAll : copy.pageviews.emptyWindow}
          </p>
        ) : (
          <div className="mt-5 space-y-5">
            <figure
              data-perf-chart="pageviews"
              aria-labelledby="perf-pageviews-chart-caption"
              className="rounded-[var(--radius-control)] border border-line bg-canvas p-4"
            >
              <figcaption id="perf-pageviews-chart-caption" className="type-caption mb-3 text-ink-muted">
                {copy.pageviews.chartCaption}
              </figcaption>
              <div aria-hidden="true" className="space-y-2">
                {windowSummary.observedItems.map((item) => {
                  const pct = computeRelativeBarPercent(item.pageviews, windowSummary.maxObservedViews)
                  return (
                    <div key={item.day} data-perf-bar={item.day} className="grid grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-3 text-xs">
                      <span className="font-mono text-ink-muted tabular-nums">{item.day}</span>
                      <div className="h-3 w-full overflow-hidden rounded-full bg-surface-muted">
                        <div className="h-full rounded-full bg-brand" style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  )
                })}
              </div>
            </figure>

            <div className="overflow-x-auto">
              <table data-perf-table="pageviews" className="w-full table-fixed text-sm">
                <caption className="sr-only">{copy.pageviews.tableCaption}</caption>
                <thead className="border-b border-line text-ink-muted">
                  <tr>
                    <th scope="col" className="w-2/5 py-2.5 pr-3 text-left font-medium">
                      {copy.pageviews.colDay}
                    </th>
                    <th scope="col" className="py-2.5 text-right font-medium">
                      {copy.pageviews.colViews}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {windowSummary.observedItems.map((item) => (
                    <tr key={item.day} className="border-b border-line last:border-b-0">
                      <th scope="row" className="py-3 pr-3 text-left font-mono font-normal text-ink tabular-nums">
                        {item.day}
                      </th>
                      <td className="py-3 text-right font-medium text-ink tabular-nums [overflow-wrap:anywhere]">{item.pageviews}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>

      {/* Lower Split: Top 10 Viewed Products Ranking + Desktop Conversion Funnel & Cross-Navigation */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Panel 2: Top Viewed Products Ranking (Top 10, 30d UTC) */}
        <section
          data-perf-module="top-products"
          aria-labelledby="perf-top-products-heading"
          className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:p-6"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1 space-y-1">
              <h2 id="perf-top-products-heading" className="type-h2 text-ink">
                {copy.topProducts.title}
              </h2>
              <p className="type-body text-ink-muted">{copy.topProducts.scope}</p>
            </div>
            <Link
              href="/products"
              className="ui-interactive inline-flex min-h-11 shrink-0 items-center rounded-[var(--radius-control)] border border-line bg-surface px-3.5 text-xs font-medium text-brand hover:bg-surface-hover sm:text-sm"
            >
              {copy.nav.productCatalog}
            </Link>
          </div>

          {tpState === 'loading' ? (
            <div aria-busy="true" className="mt-4 flex items-center gap-3 rounded-[var(--radius-control)] bg-surface-muted p-4 text-sm text-ink-muted">
              <progress aria-label={copy.common.loading} className="h-2 w-24 accent-brand" />
              <span>{copy.common.loading}</span>
            </div>
          ) : typeof tpState === 'string' ? (
            renderPanelFailure(tpState, 'top-products', () => setTpReloadKey((n) => n + 1))
          ) : rankedProducts.rows.length === 0 ? (
            <p role="status" className="mt-4 rounded-[var(--radius-control)] border border-line bg-canvas p-4 text-sm text-ink-muted">
              {copy.topProducts.empty}
            </p>
          ) : (
            <div className="mt-4 overflow-x-auto">
              <table data-perf-table="top-products" className="w-full table-fixed text-sm">
                <caption className="sr-only">{copy.topProducts.tableCaption}</caption>
                <thead className="border-b border-line text-ink-muted">
                  <tr>
                    <th scope="col" className="w-16 py-2.5 pr-2 text-left font-medium">
                      {copy.topProducts.colRank}
                    </th>
                    <th scope="col" className="py-2.5 pr-3 text-left font-medium">
                      {copy.topProducts.colProduct}
                    </th>
                    <th scope="col" className="w-24 py-2.5 pr-3 text-right font-medium">
                      {copy.topProducts.colViews}
                    </th>
                    <th scope="col" className="w-36 py-2.5 text-left font-medium">
                      {copy.topProducts.colShare}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rankedProducts.rows.map((row) => (
                    <tr key={row.rank} data-perf-rank={row.rank} className="border-b border-line last:border-b-0">
                      <td data-col="rank" className="py-3 pr-2 font-mono text-xs font-semibold text-ink-muted tabular-nums">
                        {row.rankBadge}
                      </td>
                      <th scope="row" className="py-3 pr-3 text-left font-medium text-ink [overflow-wrap:anywhere]">
                        {(tpLoaded && productNames?.[tpState.products[row.rank - 1]?.productId ?? '']) || row.displayLabel}
                      </th>
                      <td data-col="views" className="py-3 pr-3 text-right font-mono font-medium text-ink tabular-nums [overflow-wrap:anywhere]">
                        {row.views}
                      </td>
                      <td data-col="share" className="py-3">
                        <Progress
                          state="active"
                          value={row.sharePercent}
                          max={100}
                          aria-label={`${copy.topProducts.shareLabelPrefix} ${row.rankBadge}`}
                          valueText={`${row.sharePercent}%`}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* Panel 3: Desktop Conversion Funnel & Cross-Navigation */}
        <section
          data-perf-module="conversion-funnel"
          aria-labelledby="perf-funnel-heading"
          className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:p-6"
        >
          <div className="space-y-1">
            <h2 id="perf-funnel-heading" className="type-h2 text-ink">
              {copy.funnel.title}
            </h2>
            <p className="type-body text-ink-muted">{copy.funnel.scope}</p>
          </div>

          <div
            role="note"
            data-perf-attribution-notice
            className="mt-4 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft px-3.5 py-3 text-xs leading-relaxed text-ink"
          >
            {copy.funnel.attributionNotice}
          </div>

          <ol data-perf-funnel-stages className="mt-4 space-y-3">
            <li data-perf-stage="site-pageviews" className="rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <p className="type-caption font-medium text-ink-muted">{copy.funnel.stages.sitePageviews.step}</p>
                <span className="font-mono text-base font-semibold text-ink tabular-nums">{observedSumText}</span>
              </div>
              <p className="mt-1 text-sm font-medium text-ink">{copy.funnel.stages.sitePageviews.title}</p>
              <p className="type-caption mt-1 text-ink-subtle">{copy.funnel.stages.sitePageviews.hint}</p>
              <div className="mt-2.5">
                <Link
                  href="/analytics"
                  className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-3.5 text-xs font-medium text-brand hover:bg-surface-hover sm:text-sm"
                >
                  {copy.funnel.stages.sitePageviews.action}
                </Link>
              </div>
            </li>

            <li data-perf-stage="product-views" className="rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <p className="type-caption font-medium text-ink-muted">{copy.funnel.stages.productViews.step}</p>
                <span className="font-mono text-base font-semibold text-ink tabular-nums">{rankedProducts.totalTopViews ?? '—'}</span>
              </div>
              <p className="mt-1 text-sm font-medium text-ink">{copy.funnel.stages.productViews.title}</p>
              <p className="type-caption mt-1 text-ink-subtle">{copy.funnel.stages.productViews.hint}</p>
              <div className="mt-2.5">
                <Link
                  href="/products"
                  className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-3.5 text-xs font-medium text-brand hover:bg-surface-hover sm:text-sm"
                >
                  {copy.funnel.stages.productViews.action}
                </Link>
              </div>
            </li>

            <li data-perf-stage="buyer-inquiries" className="rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <p className="type-caption font-medium text-ink-muted">{copy.funnel.stages.buyerInquiries.step}</p>
                <span className="font-mono text-base font-semibold text-ink-muted tabular-nums">—</span>
              </div>
              <p className="mt-1 text-sm font-medium text-ink">{copy.funnel.stages.buyerInquiries.title}</p>
              <p className="type-caption mt-1 text-ink-subtle">{copy.funnel.stages.buyerInquiries.hint}</p>
              <div className="mt-2.5">
                <Link
                  href="/inquiries"
                  className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-3.5 text-xs font-medium text-brand hover:bg-surface-hover sm:text-sm"
                >
                  {copy.funnel.stages.buyerInquiries.action}
                </Link>
              </div>
            </li>

            <li data-perf-stage="weekly-digest" className="rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <p className="type-caption font-medium text-ink-muted">{copy.funnel.stages.weeklyDigest.step}</p>
              </div>
              <p className="mt-1 text-sm font-medium text-ink">{copy.funnel.stages.weeklyDigest.title}</p>
              <p className="type-caption mt-1 text-ink-subtle">{copy.funnel.stages.weeklyDigest.hint}</p>
              <div className="mt-2.5">
                <Link
                  href="/analytics/weekly"
                  className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-3.5 text-xs font-medium text-brand hover:bg-surface-hover sm:text-sm"
                >
                  {copy.funnel.stages.weeklyDigest.action}
                </Link>
              </div>
            </li>
          </ol>
        </section>
      </div>
    </div>
  )
}

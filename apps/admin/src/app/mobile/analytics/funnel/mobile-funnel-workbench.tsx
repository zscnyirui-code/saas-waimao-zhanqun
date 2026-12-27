'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import en from './messages.en.json'
import zhCN from './messages.zh-CN.json'
import {
  buildRankedFunnelProducts,
  FUNNEL_CHANNEL_FILTERS,
  FUNNEL_PERIODS,
  type FunnelChannelFilter,
  type FunnelPeriod,
  type FunnelStoredCounts,
  filterTrafficSources,
  hasActiveFunnelFilter,
  type LoadFailure,
  normalizeChannelFilter,
  normalizeFunnelPeriod,
  type PageviewsParsed,
  parsePageviewsPayload,
  parseTopProductsPayload,
  parseTrafficSourcesPayload,
  summarizeFunnelPageviews,
  type TopProductsParsed,
  type TrafficSourcesParsed,
} from './mobile-funnel-model'

type PageviewsState = 'loading' | LoadFailure | PageviewsParsed
type TrafficSourcesState = 'loading' | LoadFailure | TrafficSourcesParsed
type TopProductsState = 'loading' | LoadFailure | TopProductsParsed

export interface MobileFunnelWorkbenchProps {
  productNames?: Readonly<Record<string, string>>
  locale: string
  initialPeriod?: FunnelPeriod
  initialChannel?: FunnelChannelFilter
  referenceUtcDay?: string
  stored?: FunnelStoredCounts | null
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
  const parsed = parsePageviewsPayload(await res.json())
  return parsed ?? 'failed'
}

async function fetchTrafficSources(signal: AbortSignal): Promise<Exclude<TrafficSourcesState, 'loading'>> {
  // Backend contract forbids query parameters on /api/analytics/traffic-sources.
  const res = await fetch('/api/analytics/traffic-sources', {
    cache: 'no-store',
    mode: 'same-origin',
    redirect: 'error',
    signal,
  })
  if (res.status === 401) return 'unauthenticated'
  if (res.status === 403) return 'forbidden'
  if (res.status !== 200) return 'failed'
  const parsed = parseTrafficSourcesPayload(await res.json())
  return parsed ?? 'failed'
}

async function fetchTopProducts(signal: AbortSignal): Promise<Exclude<TopProductsState, 'loading'>> {
  // Backend contract forbids query parameters on /api/analytics/top-products.
  const res = await fetch('/api/analytics/top-products', {
    cache: 'no-store',
    mode: 'same-origin',
    redirect: 'error',
    signal,
  })
  if (res.status === 401) return 'unauthenticated'
  if (res.status === 403) return 'forbidden'
  if (res.status !== 200) return 'failed'
  const parsed = parseTopProductsPayload(await res.json())
  return parsed ?? 'failed'
}

function syncUrlSearch(nextPeriod: FunnelPeriod, nextChannel: FunnelChannelFilter): void {
  if (typeof window === 'undefined') return
  const url = new URL(window.location.href)
  url.searchParams.set('period', nextPeriod)
  if (nextChannel === 'ALL') {
    url.searchParams.delete('channel')
  } else {
    url.searchParams.set('channel', nextChannel)
  }
  window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`)
}

export function MobileFunnelWorkbench({ locale, initialPeriod, initialChannel, referenceUtcDay, stored, productNames }: MobileFunnelWorkbenchProps) {
  const copy = locale === 'en' ? en : zhCN
  const [period, setPeriod] = useState<FunnelPeriod>(() => normalizeFunnelPeriod(initialPeriod))
  const [channel, setChannel] = useState<FunnelChannelFilter>(() => normalizeChannelFilter(initialChannel))

  const [pvState, setPvState] = useState<PageviewsState>('loading')
  const [pvReloadKey, setPvReloadKey] = useState(0)

  const [tsState, setTsState] = useState<TrafficSourcesState>('loading')
  const [tsReloadKey, setTsReloadKey] = useState(0)

  const [tpState, setTpState] = useState<TopProductsState>('loading')
  const [tpReloadKey, setTpReloadKey] = useState(0)

  // biome-ignore lint/correctness/useExhaustiveDependencies: pvReloadKey triggers isolated pageviews retry
  useEffect(() => {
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

  // biome-ignore lint/correctness/useExhaustiveDependencies: tsReloadKey triggers isolated traffic-sources retry
  useEffect(() => {
    const controller = new AbortController()
    setTsState('loading')
    void fetchTrafficSources(controller.signal).then(
      (next) => {
        if (!controller.signal.aborted) setTsState(next)
      },
      () => {
        if (!controller.signal.aborted) setTsState('failed')
      },
    )
    return () => controller.abort()
  }, [tsReloadKey])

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

  const handlePeriodChange = (nextPeriod: FunnelPeriod) => {
    setPeriod(nextPeriod)
    syncUrlSearch(nextPeriod, channel)
  }

  const handleChannelChange = (nextChannel: FunnelChannelFilter) => {
    setChannel(nextChannel)
    syncUrlSearch(period, nextChannel)
  }

  const handleResetFilters = () => {
    setPeriod('30d')
    setChannel('ALL')
    syncUrlSearch('30d', 'ALL')
  }

  const pvLoaded = typeof pvState === 'object'
  const tsLoaded = typeof tsState === 'object'
  const tpLoaded = typeof tpState === 'object'

  const storedWindow = stored?.windows[period]
  const hasStoredTrafficSources = Boolean(storedWindow && Array.isArray(storedWindow.trafficSources))
  const hasStoredTopProducts = Boolean(storedWindow && Array.isArray(storedWindow.topProducts))

  const activeStoredDays = stored ? (channel === 'ALL' ? stored.days : (stored.daysByChannel?.[channel] ?? [])) : null
  const pvWindow = stored
    ? summarizeFunnelPageviews(activeStoredDays, period, stored.until)
    : pvLoaded
      ? summarizeFunnelPageviews(pvState.items, period, referenceUtcDay)
      : null

  const filteredTraffic = hasStoredTrafficSources
    ? filterTrafficSources(storedWindow?.trafficSources ?? [], channel)
    : tsLoaded
      ? filterTrafficSources(tsState.sources, channel)
      : { rows: [], totalKnownViews: null }

  const activeStoredProductViews = storedWindow ? (channel === 'ALL' ? storedWindow.productViews : (storedWindow.productViewsByChannel?.[channel] ?? 0)) : 0

  const rankedProducts = hasStoredTopProducts
    ? buildRankedFunnelProducts(
        channel === 'ALL' ? (storedWindow?.topProducts ?? []) : (storedWindow?.topProductsByChannel?.[channel] ?? []),
        copy.topProducts.itemPrefix,
        String(activeStoredProductViews),
      )
    : tpLoaded
      ? buildRankedFunnelProducts(tpState.products, copy.topProducts.itemPrefix, tpState.totalProductViews)
      : { rows: [], totalTopViews: null }

  const activeStoredVisits = storedWindow ? (channel === 'ALL' ? storedWindow.visits : Number(pvWindow?.observedSum ?? 0)) : 0

  const activeFilter = hasActiveFunnelFilter(period, channel)
  const hasAnyStoredActivity = stored
    ? FUNNEL_PERIODS.some((key) => {
        const w = stored.windows[key]
        return w.visits > 0 || w.productViews > 0 || w.inquiries > 0 || w.quotes > 0 || w.deals > 0
      })
    : false
  const storedWindowHasActivity = storedWindow
    ? activeStoredVisits > 0 ||
      activeStoredProductViews > 0 ||
      (channel === 'ALL' && (storedWindow.inquiries > 0 || storedWindow.quotes > 0 || storedWindow.deals > 0))
    : false

  const channelFilteredEmpty = channel !== 'ALL' && (hasStoredTrafficSources || tsLoaded) && filteredTraffic.rows.length === 0
  const periodFilteredEmpty = period !== '30d' && (Boolean(stored) || pvLoaded) && (pvWindow?.windowRows.length ?? 0) === 0
  const showFilteredEmptyA09 = stored
    ? activeFilter && hasAnyStoredActivity && !storedWindowHasActivity
    : activeFilter && (channelFilteredEmpty || periodFilteredEmpty)

  const stagePageviewsText =
    pvState === 'loading' ? copy.common.loading : typeof pvState === 'string' ? copy.metrics.loadFailed : (pvWindow?.observedSum ?? copy.metrics.unknown)

  const stageVisitsText = storedWindow ? String(activeStoredVisits) : stagePageviewsText

  const stageProductViewsText = storedWindow
    ? String(activeStoredProductViews)
    : tpState === 'loading'
      ? copy.common.loading
      : typeof tpState === 'string'
        ? copy.metrics.loadFailed
        : (rankedProducts.totalTopViews ?? copy.metrics.unknown)

  const stageInquiriesText = storedWindow
    ? channel === 'ALL'
      ? String(storedWindow.inquiries)
      : copy.metrics.unknown
    : pvState === 'loading'
      ? copy.common.loading
      : pvLoaded
        ? (pvState.inquiryConversions ?? copy.metrics.unknown)
        : copy.metrics.unknown

  const firstResponseText = storedWindow
    ? channel === 'ALL'
      ? (storedWindow.firstResponseMinutes ?? copy.metrics.unknown)
      : copy.metrics.unknown
    : pvState === 'loading'
      ? copy.common.loading
      : pvLoaded
        ? (pvState.firstResponseMinutes ?? copy.metrics.unknown)
        : copy.metrics.unknown

  const formDropOffText = storedWindow
    ? channel === 'ALL'
      ? (storedWindow.formDropOffs ?? copy.metrics.unknown)
      : (storedWindow.formDropOffsByChannel?.[channel] ?? copy.metrics.unknown)
    : pvState === 'loading'
      ? copy.common.loading
      : pvLoaded
        ? (pvState.formDropOffCount ?? copy.metrics.unknown)
        : copy.metrics.unknown

  const observedSumText = stored
    ? (pvWindow?.observedSum ?? '0')
    : pvState === 'loading'
      ? copy.common.loading
      : typeof pvState === 'string'
        ? copy.metrics.loadFailed
        : (pvWindow?.observedSum ?? copy.metrics.unknown)

  const observedDaysText = stored
    ? String(pvWindow?.observedDays ?? 0)
    : pvState === 'loading'
      ? copy.common.loading
      : typeof pvState === 'string'
        ? copy.metrics.loadFailed
        : String(pvWindow?.observedDays ?? 0)

  const unrecordedDaysText = stored
    ? String(pvWindow?.unrecordedDays ?? 0)
    : pvState === 'loading'
      ? copy.common.loading
      : typeof pvState === 'string'
        ? copy.metrics.loadFailed
        : String(pvWindow?.unrecordedDays ?? 0)

  const renderLoadingBlock = () => (
    <div aria-busy="true" className="mt-3 flex items-center gap-3 rounded-[var(--radius-control)] bg-surface-muted p-3.5 text-xs text-ink-muted">
      <progress aria-label={copy.common.loading} className="h-2 w-24 accent-brand" />
      <span className="[overflow-wrap:anywhere]">{copy.common.loading}</span>
    </div>
  )

  const renderFailureBlock = (failure: LoadFailure, retryModule: 'pageviews' | 'traffic-sources' | 'top-products', statusAttr: string, onRetry: () => void) => (
    <div className="mt-3 space-y-3 rounded-[var(--radius-control)] border border-danger/25 bg-danger-soft p-3.5 text-sm">
      <div className="flex items-center justify-between gap-2">
        <span data-funnel-value={statusAttr} className="type-caption font-semibold text-danger">
          {copy.metrics.loadFailed}
        </span>
      </div>
      <p role="alert" className="text-xs leading-relaxed text-danger [overflow-wrap:anywhere]">
        {copy.common[failure]}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {failure === 'unauthenticated' ? (
          <a
            href="/login"
            className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2 text-xs font-medium text-ink hover:bg-surface-hover"
          >
            {copy.common.signIn}
          </a>
        ) : (
          <Button type="button" variant="outline" data-funnel-retry={retryModule} onClick={onRetry} className="min-h-11">
            {copy.common.retry}
          </Button>
        )}
      </div>
    </div>
  )

  return (
    <div data-mobile-funnel-workbench className="@container mx-auto mt-4 w-full min-w-0 max-w-2xl space-y-4 pb-6">
      {/* Filter Controls: 7d / 30d / 90d Window + Acquisition Channel */}
      <section className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
        <h2 className="type-h3 text-ink">{copy.filters.sectionTitle}</h2>

        <fieldset className="grid grid-cols-3 gap-1.5 rounded-[var(--radius-control)] bg-surface-muted p-1">
          <legend className="sr-only">{copy.filters.periodGroupLabel}</legend>
          {FUNNEL_PERIODS.map((key) => {
            const active = period === key
            return (
              <button
                key={key}
                type="button"
                data-funnel-period={key}
                aria-pressed={active}
                onClick={() => handlePeriodChange(key)}
                className="ui-interactive min-h-11 rounded-[calc(var(--radius-control)-2px)] px-2 text-xs font-medium text-ink-muted hover:text-ink aria-pressed:bg-surface aria-pressed:text-ink aria-pressed:shadow-[var(--shadow-card)]"
              >
                {copy.filters.periods[key]}
              </button>
            )
          })}
        </fieldset>

        <div className="min-w-0 space-y-1.5">
          <label htmlFor="mobile-funnel-channel-select" className="block text-xs font-medium text-ink-muted">
            {copy.filters.channelLabel}
          </label>
          <select
            id="mobile-funnel-channel-select"
            name="channel"
            data-funnel-channel-select
            value={channel}
            onChange={(event) => handleChannelChange(normalizeChannelFilter(event.target.value))}
            className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 text-sm text-ink"
          >
            {FUNNEL_CHANNEL_FILTERS.map((key) => (
              <option key={key} value={key}>
                {copy.filters.channels[key]}
              </option>
            ))}
          </select>
        </div>
      </section>

      {/* Dedicated Filtered Empty State + One-Click Reset */}
      {showFilteredEmptyA09 ? (
        <div
          role="status"
          data-funnel-a09
          data-funnel-state="filtered-empty"
          className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-warn/30 bg-warn-soft p-4 shadow-[var(--shadow-card)]"
        >
          <div className="space-y-1 [overflow-wrap:anywhere]">
            <p className="type-caption font-semibold text-warn">{copy.filteredEmpty.badge}</p>
            <h2 className="type-h3 text-ink">{copy.filteredEmpty.title}</h2>
            <p className="text-xs leading-relaxed text-ink-muted">{copy.filteredEmpty.description}</p>
          </div>
          <div>
            <Button type="button" variant="outline" data-funnel-action="reset-filters" onClick={handleResetFilters} className="min-h-11 w-full sm:w-auto">
              {copy.filteredEmpty.resetAction}
            </Button>
          </div>
        </div>
      ) : null}

      {/* Card 1: Mobile Conversion Funnel (Visits -> Product Views -> Inquiry Conversions) */}
      <section
        data-funnel-module="conversion-funnel"
        className="min-w-0 space-y-3.5 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]"
      >
        <div className="min-w-0 space-y-1">
          <h2 className="type-h2 text-ink">{copy.funnel.title}</h2>
          <p className="text-xs leading-relaxed text-ink-muted [overflow-wrap:anywhere]">{copy.funnel.scope}</p>
        </div>

        <div
          role="note"
          data-funnel-attribution-note
          className="rounded-[var(--radius-control)] border border-info/25 bg-info-soft px-3 py-2.5 text-xs leading-relaxed text-ink [overflow-wrap:anywhere]"
        >
          {stored ? copy.stored.note : copy.funnel.attributionNote}
        </div>

        <ol className="space-y-2.5">
          <li data-funnel-stage="pageviews" className="min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <p className="type-caption font-medium text-ink-muted">{copy.funnel.stages.pageviews.step}</p>
              <span data-funnel-value="stage-pageviews" className="font-mono text-lg font-bold text-ink tabular-nums [overflow-wrap:anywhere]">
                {stageVisitsText}
              </span>
            </div>
            <p className="mt-1 text-sm font-medium text-ink">{copy.funnel.stages.pageviews.title}</p>
            <p className="type-caption mt-1 text-ink-subtle [overflow-wrap:anywhere]">{stored ? copy.stored.visitsHint : copy.funnel.stages.pageviews.hint}</p>
            <div className="mt-2.5">
              <Link
                href="/mobile/analytics"
                className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-3.5 text-xs font-medium text-brand hover:bg-surface-hover"
              >
                {copy.funnel.stages.pageviews.action}
              </Link>
            </div>
          </li>

          <li data-funnel-stage="product-views" className="min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <p className="type-caption font-medium text-ink-muted">{copy.funnel.stages.productViews.step}</p>
              <span data-funnel-value="stage-product-views" className="font-mono text-lg font-bold text-ink tabular-nums [overflow-wrap:anywhere]">
                {stageProductViewsText}
              </span>
            </div>
            <p className="mt-1 text-sm font-medium text-ink">{copy.funnel.stages.productViews.title}</p>
            <p className="type-caption mt-1 text-ink-subtle [overflow-wrap:anywhere]">
              {stored ? copy.stored.productViewsHint : copy.funnel.stages.productViews.hint}
            </p>
            <div className="mt-2.5">
              <Link
                href="/mobile/products"
                className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-3.5 text-xs font-medium text-brand hover:bg-surface-hover"
              >
                {copy.funnel.stages.productViews.action}
              </Link>
            </div>
          </li>

          <li data-funnel-stage="inquiries" className="min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <p className="type-caption font-medium text-ink-muted">{copy.funnel.stages.inquiries.step}</p>
              <span data-funnel-value="stage-inquiries" className="font-mono text-lg font-bold text-ink tabular-nums [overflow-wrap:anywhere]">
                {stageInquiriesText}
              </span>
            </div>
            <p className="mt-1 text-sm font-medium text-ink">{stored ? copy.stored.inquiriesTitle : copy.funnel.stages.inquiries.title}</p>
            <p className="type-caption mt-1 text-ink-subtle [overflow-wrap:anywhere]">
              {stored ? copy.stored.inquiriesHint : copy.funnel.stages.inquiries.hint}
            </p>
            <div className="mt-2.5 flex flex-wrap gap-2">
              <Link
                href="/inquiries"
                className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-3.5 text-xs font-medium text-brand hover:bg-surface-hover"
              >
                {copy.funnel.stages.inquiries.action}
              </Link>
              <Link
                href="/mobile/quotes"
                className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-3.5 text-xs font-medium text-ink hover:bg-surface-hover"
              >
                {copy.funnel.quotesShortcut}
              </Link>
            </div>
          </li>

          {storedWindow
            ? (['quotes', 'deals'] as const).map((key) => (
                <li key={key} data-funnel-stage={key} className="min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <p className="type-caption font-medium text-ink-muted">{copy.stored[key].step}</p>
                    <span data-funnel-value={`stage-${key}`} className="font-mono text-lg font-bold text-ink tabular-nums [overflow-wrap:anywhere]">
                      {channel === 'ALL' ? storedWindow[key] : copy.metrics.unknown}
                    </span>
                  </div>
                  <p className="mt-1 text-sm font-medium text-ink">{copy.stored[key].title}</p>
                  <p className="type-caption mt-1 text-ink-subtle [overflow-wrap:anywhere]">{copy.stored[key].hint}</p>
                </li>
              ))
            : null}
        </ol>
      </section>

      {/* Card 2: First Response Duration & Form Drop-off */}
      <section
        data-funnel-module="first-response"
        className="min-w-0 space-y-3.5 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]"
      >
        <div className="min-w-0 space-y-1">
          <h2 className="type-h2 text-ink">{copy.firstResponse.title}</h2>
          <p className="text-xs leading-relaxed text-ink-muted [overflow-wrap:anywhere]">{copy.firstResponse.scope}</p>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <article className="min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
            <div className="flex items-baseline justify-between gap-2">
              <p className="type-caption text-ink-muted">{copy.firstResponse.responseLabel}</p>
              <span className="type-caption text-ink-subtle">{copy.firstResponse.responseUnit}</span>
            </div>
            <p data-funnel-value="first-response" className="type-metric mt-1.5 text-ink tabular-nums [overflow-wrap:anywhere]">
              {firstResponseText}
            </p>
            <p className="type-caption mt-1 text-ink-subtle [overflow-wrap:anywhere]">{copy.firstResponse.responseHint}</p>
          </article>

          <article className="min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
            <div className="flex items-baseline justify-between gap-2">
              <p className="type-caption text-ink-muted">{copy.firstResponse.dropOffLabel}</p>
              <span className="type-caption text-ink-subtle">{copy.firstResponse.dropOffUnit}</span>
            </div>
            <p data-funnel-value="form-dropoff" className="type-metric mt-1.5 text-ink tabular-nums [overflow-wrap:anywhere]">
              {formDropOffText}
            </p>
            <p className="type-caption mt-1 text-ink-subtle [overflow-wrap:anywhere]">{copy.firstResponse.dropOffHint}</p>
          </article>
        </div>

        <div className="flex flex-wrap gap-2">
          <Link
            href="/inquiries"
            className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-canvas px-3.5 text-xs font-medium text-brand hover:bg-surface-hover"
          >
            {copy.firstResponse.inquiriesAction}
          </Link>
          <Link
            href="/settings"
            className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-canvas px-3.5 text-xs font-medium text-ink hover:bg-surface-hover"
          >
            {copy.firstResponse.slaSettingsAction}
          </Link>
        </div>
      </section>

      {/* Card 3: Traffic Sources Ranking */}
      <section
        data-funnel-module="traffic-sources"
        data-module-state={hasStoredTrafficSources ? 'ready' : tsState === 'loading' ? 'loading' : typeof tsState === 'string' ? 'failed' : 'ready'}
        className="min-w-0 space-y-3.5 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]"
      >
        <div className="min-w-0 space-y-1">
          <h2 className="type-h2 text-ink">{copy.trafficSources.title}</h2>
          <p className="text-xs leading-relaxed text-ink-muted [overflow-wrap:anywhere]">{copy.trafficSources.scope}</p>
        </div>

        {!hasStoredTrafficSources && tsState === 'loading' ? (
          renderLoadingBlock()
        ) : !hasStoredTrafficSources && typeof tsState === 'string' && tsState !== 'loading' ? (
          renderFailureBlock(tsState, 'traffic-sources', 'traffic-sources-status', () => setTsReloadKey((n) => n + 1))
        ) : filteredTraffic.rows.length === 0 ? (
          <p role="status" className="rounded-[var(--radius-control)] border border-line bg-canvas p-3.5 text-xs text-ink-muted [overflow-wrap:anywhere]">
            {channel !== 'ALL' ? copy.filteredEmpty.title : copy.trafficSources.emptyBaseline}
          </p>
        ) : (
          <div className="min-w-0 overflow-x-auto">
            <table data-funnel-table="traffic-sources" className="w-full table-fixed text-xs sm:text-sm">
              <caption className="sr-only">{copy.trafficSources.tableCaption}</caption>
              <thead className="border-b border-line text-ink-muted">
                <tr>
                  <th scope="col" className="w-2/5 py-2 pr-2 text-left font-medium">
                    {copy.trafficSources.colChannel}
                  </th>
                  <th scope="col" className="w-1/4 py-2 pr-2 text-right font-medium">
                    {copy.trafficSources.colViews}
                  </th>
                  <th scope="col" className="py-2 text-left font-medium">
                    {copy.trafficSources.colShare}
                  </th>
                </tr>
              </thead>
              <tbody>
                {filteredTraffic.rows.map((row) => (
                  <tr key={row.channel} data-source-channel={row.channel} className="border-b border-line last:border-b-0">
                    <th scope="row" className="py-2.5 pr-2 text-left font-medium text-ink [overflow-wrap:anywhere]">
                      {copy.filters.channels[row.channel]}
                    </th>
                    <td data-col="views" className="py-2.5 pr-2 text-right font-mono font-medium text-ink tabular-nums [overflow-wrap:anywhere]">
                      {row.views ?? copy.metrics.unknown}
                    </td>
                    <td data-col="share" className="py-2.5">
                      {row.sharePercent !== null ? (
                        <Progress
                          state="active"
                          value={row.sharePercent}
                          max={100}
                          aria-label={`${copy.trafficSources.shareLabelPrefix} ${copy.filters.channels[row.channel]}`}
                        />
                      ) : (
                        <Progress state="unavailable" aria-label={`${copy.trafficSources.shareLabelPrefix} ${copy.filters.channels[row.channel]}`} />
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Card 4: Top Products Ranking (UUID-scrubbed) */}
      <section
        data-funnel-module="top-products"
        data-module-state={hasStoredTopProducts ? 'ready' : tpState === 'loading' ? 'loading' : typeof tpState === 'string' ? 'failed' : 'ready'}
        className="min-w-0 space-y-3.5 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]"
      >
        <div className="min-w-0 space-y-1">
          <h2 className="type-h2 text-ink">{copy.topProducts.title}</h2>
          <p className="text-xs leading-relaxed text-ink-muted [overflow-wrap:anywhere]">{copy.topProducts.scope}</p>
        </div>

        {!hasStoredTopProducts && tpState === 'loading' ? (
          renderLoadingBlock()
        ) : !hasStoredTopProducts && typeof tpState === 'string' && tpState !== 'loading' ? (
          renderFailureBlock(tpState, 'top-products', 'top-products-status', () => setTpReloadKey((n) => n + 1))
        ) : rankedProducts.rows.length === 0 ? (
          <p role="status" className="rounded-[var(--radius-control)] border border-line bg-canvas p-3.5 text-xs text-ink-muted [overflow-wrap:anywhere]">
            {copy.topProducts.emptyBaseline}
          </p>
        ) : (
          <div className="min-w-0 overflow-x-auto">
            <table data-funnel-table="top-products" className="w-full table-fixed text-xs sm:text-sm">
              <caption className="sr-only">{copy.topProducts.tableCaption}</caption>
              <thead className="border-b border-line text-ink-muted">
                <tr>
                  <th scope="col" className="w-12 py-2 pr-1.5 text-left font-medium">
                    {copy.topProducts.colRank}
                  </th>
                  <th scope="col" className="py-2 pr-2 text-left font-medium">
                    {copy.topProducts.colProduct}
                  </th>
                  <th scope="col" className="w-20 py-2 pr-2 text-right font-medium">
                    {copy.topProducts.colViews}
                  </th>
                  <th scope="col" className="w-24 py-2 text-left font-medium">
                    {copy.topProducts.colShare}
                  </th>
                </tr>
              </thead>
              <tbody>
                {rankedProducts.rows.map((row) => (
                  <tr key={row.rank} data-product-rank={row.rank} className="border-b border-line last:border-b-0">
                    <td data-col="rank" className="py-2.5 pr-1.5 font-mono text-xs font-semibold text-ink-muted tabular-nums">
                      {row.rankBadge}
                    </td>
                    <th scope="row" className="py-2.5 pr-2 text-left font-medium text-ink [overflow-wrap:anywhere]">
                      {productNames?.[row.productId] || row.displayLabel}
                    </th>
                    <td data-col="views" className="py-2.5 pr-2 text-right font-mono font-medium text-ink tabular-nums [overflow-wrap:anywhere]">
                      {row.views ?? copy.metrics.unknown}
                    </td>
                    <td data-col="share" className="py-2.5">
                      {row.sharePercent !== null ? (
                        <Progress state="active" value={row.sharePercent} max={100} aria-label={`${copy.topProducts.shareLabelPrefix} ${row.rankBadge}`} />
                      ) : (
                        <Progress state="unavailable" aria-label={`${copy.topProducts.shareLabelPrefix} ${row.rankBadge}`} />
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Card 5: Daily Pageview Observations & Coverage Honesty */}
      <section
        data-funnel-module="pageviews"
        data-module-state={stored ? 'ready' : pvState === 'loading' ? 'loading' : typeof pvState === 'string' ? 'failed' : 'ready'}
        className="min-w-0 space-y-3.5 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]"
      >
        <div className="min-w-0 space-y-1">
          <h2 className="type-h2 text-ink">{copy.pageviews.title}</h2>
          <p className="text-xs leading-relaxed text-ink-muted [overflow-wrap:anywhere]">{copy.pageviews.scope}</p>
        </div>

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
          <article className="min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas p-3">
            <p className="type-caption text-ink-muted">{copy.pageviews.observedSumLabel}</p>
            <p data-funnel-value="observed-sum" className="mt-1 font-mono text-lg font-bold text-ink tabular-nums [overflow-wrap:anywhere]">
              {observedSumText}
            </p>
          </article>

          <article className="min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas p-3">
            <p className="type-caption text-ink-muted">{copy.pageviews.observedDaysLabel}</p>
            <p data-funnel-value="observed-days" className="mt-1 font-mono text-lg font-bold text-ink tabular-nums">
              {observedDaysText}
            </p>
          </article>

          <article className="min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas p-3">
            <p className="type-caption text-ink-muted">{copy.pageviews.unrecordedDaysLabel}</p>
            <p data-funnel-value="unrecorded-days" className="mt-1 font-mono text-lg font-bold text-ink tabular-nums">
              {unrecordedDaysText}
            </p>
          </article>
        </div>

        <div
          role="note"
          data-funnel-coverage-note
          className="rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2.5 text-xs leading-relaxed text-ink-muted [overflow-wrap:anywhere]"
        >
          {copy.pageviews.coverageNote}
        </div>

        {!stored && pvState === 'loading' ? (
          renderLoadingBlock()
        ) : !stored && typeof pvState === 'string' && pvState !== 'loading' ? (
          renderFailureBlock(pvState, 'pageviews', 'pageviews-status', () => setPvReloadKey((n) => n + 1))
        ) : !pvWindow || pvWindow.windowRows.length === 0 ? (
          <p role="status" className="rounded-[var(--radius-control)] border border-line bg-canvas p-3.5 text-xs text-ink-muted [overflow-wrap:anywhere]">
            {stored
              ? showFilteredEmptyA09
                ? copy.filteredEmpty.title
                : copy.pageviews.emptyBaseline
              : period !== '30d'
                ? copy.filteredEmpty.title
                : copy.pageviews.emptyBaseline}
          </p>
        ) : (
          <div className="min-w-0 overflow-x-auto">
            <table data-funnel-table="pageviews" className="w-full table-fixed text-xs sm:text-sm">
              <caption className="sr-only">{copy.pageviews.tableCaption}</caption>
              <thead className="border-b border-line text-ink-muted">
                <tr>
                  <th scope="col" className="w-1/2 py-2 pr-2 text-left font-medium">
                    {copy.pageviews.colDay}
                  </th>
                  <th scope="col" className="py-2 text-right font-medium">
                    {copy.pageviews.colViews}
                  </th>
                </tr>
              </thead>
              <tbody>
                {pvWindow.windowRows.map((row) => (
                  <tr key={row.day} className="border-b border-line last:border-b-0">
                    <th scope="row" className="py-2.5 pr-2 text-left font-mono font-normal text-ink tabular-nums">
                      {row.day}
                    </th>
                    <td data-col="views" className="py-2.5 text-right font-mono font-medium text-ink tabular-nums [overflow-wrap:anywhere]">
                      {row.pageviews ?? copy.metrics.unknown}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  )
}

'use client'

import Link from 'next/link'
import { useCallback, useEffect, useRef, useState } from 'react'
import enCopy from './mobile-home-worklist-messages.en.json'
import zhCopy from './mobile-home-worklist-messages.zh-CN.json'

export interface SiteReleaseSummary {
  liveVersion: number | null
  lastPublishedAt: string | null
  draftPageCount: number
  blockingCount: number
}

type CardKey = 'inquiries' | 'quotes' | 'facts' | 'site'
export type WorklistCard = CardKey | 'marketing'
const ALL_CARDS: readonly WorklistCard[] = ['inquiries', 'quotes', 'facts', 'site', 'marketing']

type CardState<T> = { status: 'idle' } | { status: 'loading' } | { status: 'ready'; data: T } | { status: 'error' }

interface WorklistCardsState {
  inquiries: CardState<number>
  quotes: CardState<number>
  facts: CardState<number>
  site: CardState<SiteReleaseSummary>
}

const CLOSED_INQUIRY_STATUSES = new Set(['REPLIED', 'CLOSED', 'ARCHIVED', 'SPAM', 'RESOLVED'])
const PENDING_QUOTE_STATUSES = new Set(['DRAFT', 'PENDING', 'PENDING_APPROVAL', 'NEEDS_REVIEW'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/** 解析 /api/merchant/inquiries 载荷；非法结构返回 null，避免把异常误判成 0。 */
export function parseInquiriesCount(payload: unknown): number | null {
  if (!isRecord(payload) || !Array.isArray(payload.items)) return null
  // The items are one page; the database count covers every inquiry
  if (isRecord(payload.counts) && typeof payload.counts.unreplied === 'number') return payload.counts.unreplied
  let pending = 0
  for (const row of payload.items) {
    if (!isRecord(row) || typeof row.status !== 'string') continue
    if (!CLOSED_INQUIRY_STATUSES.has(row.status.trim().toUpperCase())) pending += 1
  }
  return pending
}

/** 解析 /api/merchant/quotes 载荷；非法结构返回 null。 */
export function parseQuotesCount(payload: unknown): number | null {
  if (!isRecord(payload) || !Array.isArray(payload.quotes)) return null
  let pending = 0
  for (const row of payload.quotes) {
    if (!isRecord(row) || typeof row.status !== 'string') continue
    // a quote that was sent back waits for nobody
    if (PENDING_QUOTE_STATUSES.has(row.status.trim().toUpperCase()) && row.sentBack !== true) pending += 1
  }
  return pending
}

/** 解析 /api/merchant/facts 载荷；非法结构返回 null。 */
export function parseFactsCount(payload: unknown): number | null {
  if (!isRecord(payload)) return null
  if (isRecord(payload.counts) && typeof payload.counts.pending === 'number' && Number.isFinite(payload.counts.pending) && payload.counts.pending >= 0) {
    return Math.floor(payload.counts.pending)
  }
  if (Array.isArray(payload.items)) {
    let pending = 0
    for (const row of payload.items) {
      if (isRecord(row) && row.effectiveStatus === 'pending') pending += 1
    }
    return pending
  }
  return null
}

/** 解析 /api/releases 载荷；提取线上版本、最近发布时间、草稿页数与阻断数。 */
export function parseReleasesStatus(payload: unknown): SiteReleaseSummary | null {
  if (!isRecord(payload) || !Array.isArray(payload.releases)) return null
  const site = isRecord(payload.site) ? payload.site : null
  const currentReleaseId = typeof site?.currentReleaseId === 'string' ? site.currentReleaseId : null
  const draftPageCount =
    typeof site?.draftPageCount === 'number' && Number.isFinite(site.draftPageCount) && site.draftPageCount >= 0 ? Math.floor(site.draftPageCount) : 0

  const rows = payload.releases.filter(isRecord)
  const activeRelease =
    (currentReleaseId ? rows.find((r) => r.id === currentReleaseId) : undefined) ??
    rows.find((r) => typeof r.status === 'string' && ['LIVE', 'PUBLISHED'].includes(r.status.trim().toUpperCase())) ??
    null

  const liveVersion =
    activeRelease && typeof activeRelease.version === 'number' && Number.isFinite(activeRelease.version) ? Math.floor(activeRelease.version) : null
  const lastPublishedAt = activeRelease && typeof activeRelease.publishedAt === 'string' ? activeRelease.publishedAt : null
  const latest = rows[0]
  const blockingCount =
    latest && typeof latest.blockingCount === 'number' && Number.isFinite(latest.blockingCount) && latest.blockingCount >= 0
      ? Math.floor(latest.blockingCount)
      : 0

  return { liveVersion, lastPublishedAt, draftPageCount, blockingCount }
}

function formatPublishedTime(iso: string | null, locale: string): string | null {
  if (!iso) return null
  const ms = Date.parse(iso)
  if (Number.isNaN(ms)) return null
  try {
    return new Intl.DateTimeFormat(locale === 'en' ? 'en-US' : 'zh-CN', {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: 'UTC',
    }).format(new Date(ms))
  } catch {
    return iso.slice(0, 16).replace('T', ' ')
  }
}

const INITIAL_STATE: WorklistCardsState = {
  inquiries: { status: 'idle' },
  quotes: { status: 'idle' },
  facts: { status: 'idle' },
  site: { status: 'idle' },
}

const CARD_ENDPOINTS: Record<CardKey, string> = {
  inquiries: '/api/merchant/inquiries',
  quotes: '/api/merchant/quotes',
  facts: '/api/merchant/facts',
  site: '/api/releases',
}

/**
 * 商户首页实时待办与网站/营销状态卡（Tokens v2 + mwg: accessibility / css-layout / spinner）：
 * - 默认按需加载（首屏零静默请求，严格兼容既有首页锁测）；
 * - 4 个同源真实接口独立并行拉取，单卡失败严格隔离仅该卡显示 `—` 与单卡重试（绝不显示为 0）；
 * - 零值、未读取与失败三态清晰区分；全交互按钮与链接均满足 `min-h-11`（>=44px）。
 */
export function MobileHomeWorklist({
  locale,
  autoLoad = false,
  cards: shown = ALL_CARDS,
}: {
  locale: string
  autoLoad?: boolean
  /** The cards this member's role can use; a card left out is neither loaded nor linked */
  cards?: readonly WorklistCard[]
}) {
  const copy = locale === 'en' ? enCopy : zhCopy
  const [cards, setCards] = useState<WorklistCardsState>(INITIAL_STATE)
  const [hasLoadedOnce, setHasLoadedOnce] = useState(false)

  const controllersRef = useRef<Partial<Record<CardKey, AbortController>>>({})
  const seqRef = useRef<Record<CardKey, number>>({ inquiries: 0, quotes: 0, facts: 0, site: 0 })

  const fetchSingleCard = useCallback(async (key: CardKey) => {
    controllersRef.current[key]?.abort()
    const controller = new AbortController()
    controllersRef.current[key] = controller
    const nextSeq = seqRef.current[key] + 1
    seqRef.current[key] = nextSeq

    setCards((prev) => ({ ...prev, [key]: { status: 'loading' } }))

    try {
      const response = await fetch(CARD_ENDPOINTS[key], {
        method: 'GET',
        cache: 'no-store',
        signal: controller.signal,
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const payload: unknown = await response.json()
      if (seqRef.current[key] !== nextSeq) return

      if (key === 'inquiries') {
        const count = parseInquiriesCount(payload)
        setCards((prev) => ({ ...prev, inquiries: count === null ? { status: 'error' } : { status: 'ready', data: count } }))
      } else if (key === 'quotes') {
        const count = parseQuotesCount(payload)
        setCards((prev) => ({ ...prev, quotes: count === null ? { status: 'error' } : { status: 'ready', data: count } }))
      } else if (key === 'facts') {
        const count = parseFactsCount(payload)
        setCards((prev) => ({ ...prev, facts: count === null ? { status: 'error' } : { status: 'ready', data: count } }))
      } else {
        const summary = parseReleasesStatus(payload)
        setCards((prev) => ({ ...prev, site: summary === null ? { status: 'error' } : { status: 'ready', data: summary } }))
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return
      if (seqRef.current[key] !== nextSeq) return
      setCards((prev) => ({ ...prev, [key]: { status: 'error' } }))
    }
  }, [])

  // a string, so that a new array with the same cards does not start another load
  const shownKey = shown.join()
  const loadAll = useCallback(() => {
    setHasLoadedOnce(true)
    void Promise.allSettled(shownKey.split(',').flatMap((key) => (key in CARD_ENDPOINTS ? [fetchSingleCard(key as CardKey)] : [])))
  }, [fetchSingleCard, shownKey])

  useEffect(() => {
    if (autoLoad) {
      loadAll()
    }
    return () => {
      for (const controller of Object.values(controllersRef.current)) {
        controller?.abort()
      }
    }
  }, [autoLoad, loadAll])

  const anyLoading =
    cards.inquiries.status === 'loading' || cards.quotes.status === 'loading' || cards.facts.status === 'loading' || cards.site.status === 'loading'

  const renderCountCard = ({
    cardKey,
    title,
    href,
    cta,
    zeroHint,
    countHint,
    state,
  }: {
    cardKey: 'inquiries' | 'quotes' | 'facts'
    title: string
    href: string
    cta: string
    zeroHint: string
    countHint: string
    state: CardState<number>
  }) => (
    <article
      key={cardKey}
      data-worklist-card={cardKey}
      aria-busy={state.status === 'loading' ? 'true' : undefined}
      className="flex min-w-0 flex-col justify-between rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]"
    >
      <div>
        <h3 className="text-sm font-medium text-ink-muted">{title}</h3>
        {state.status === 'loading' ? (
          <div className="mt-3 space-y-2">
            <progress className="sr-only" aria-label={copy.loadingLabel} />
            <div className="h-8 w-16 animate-pulse rounded-[var(--radius-control)] bg-surface-muted motion-reduce:animate-none" aria-hidden="true" />
            <div className="h-4 w-28 animate-pulse rounded-[var(--radius-control)] bg-surface-muted motion-reduce:animate-none" aria-hidden="true" />
          </div>
        ) : state.status === 'ready' ? (
          <>
            <p data-metric-value="" className="type-metric mt-2 text-ink">
              {state.data}
            </p>
            <p className="mt-1 text-xs text-ink-muted">{state.data === 0 ? zeroHint : `${state.data} ${countHint}`}</p>
          </>
        ) : (
          <>
            <p data-metric-value="" className="type-metric mt-2 text-ink-subtle">
              —
            </p>
            {state.status === 'error' ? (
              <p role="alert" className="mt-1 text-xs text-danger">
                {copy.loadFailed}
              </p>
            ) : (
              <p className="mt-1 text-xs text-ink-subtle">{copy.notLoaded}</p>
            )}
          </>
        )}
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        {state.status === 'error' ? (
          <button
            type="button"
            data-retry-card={cardKey}
            onClick={() => {
              void fetchSingleCard(cardKey)
            }}
            className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-xs font-medium text-ink hover:bg-surface-hover"
          >
            {copy.retryButton}
          </button>
        ) : null}
        <Link
          href={href}
          className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line bg-canvas px-3.5 text-xs font-medium text-brand hover:bg-surface-hover hover:text-brand-strong"
        >
          {cta}
        </Link>
      </div>
    </article>
  )

  const siteState = cards.site
  const publishedTime = siteState.status === 'ready' ? formatPublishedTime(siteState.data.lastPublishedAt, locale) : null

  return (
    <section
      aria-labelledby="live-worklist-heading"
      className="mt-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:mt-6 md:p-5"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h2 id="live-worklist-heading" className="text-base font-semibold text-ink">
            {copy.sectionHeading}
          </h2>
          <p className="mt-1 text-xs leading-5 text-ink-muted">{copy.sectionSubtitle}</p>
        </div>
        <button
          type="button"
          data-action="load-worklist"
          disabled={anyLoading}
          onClick={loadAll}
          className="ui-interactive ui-press-primary inline-flex min-h-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong disabled:opacity-50"
        >
          {hasLoadedOnce ? copy.refreshButton : copy.loadButton}
        </button>
      </div>

      <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {shown.includes('inquiries') &&
          renderCountCard({
            cardKey: 'inquiries',
            title: copy.inquiriesTitle,
            // the card counts the unanswered ones, so it opens that list
            href: '/inquiries?status=unreplied',
            cta: copy.inquiriesCta,
            zeroHint: copy.inquiriesZeroHint,
            countHint: copy.inquiriesCountHint,
            state: cards.inquiries,
          })}
        {shown.includes('quotes') &&
          renderCountCard({
            cardKey: 'quotes',
            title: copy.quotesTitle,
            href: '/quotes',
            cta: copy.quotesCta,
            zeroHint: copy.quotesZeroHint,
            countHint: copy.quotesCountHint,
            state: cards.quotes,
          })}
        {shown.includes('facts') &&
          renderCountCard({
            cardKey: 'facts',
            title: copy.factsTitle,
            href: '/facts',
            cta: copy.factsCta,
            zeroHint: copy.factsZeroHint,
            countHint: copy.factsCountHint,
            state: cards.facts,
          })}

        {shown.includes('site') ? (
          <article
            data-worklist-card="site"
            aria-busy={siteState.status === 'loading' ? 'true' : undefined}
            className="flex min-w-0 flex-col justify-between rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]"
          >
            <div>
              <h3 className="text-sm font-medium text-ink-muted">{copy.siteTitle}</h3>
              {siteState.status === 'loading' ? (
                <div className="mt-3 space-y-2">
                  <progress className="sr-only" aria-label={copy.loadingLabel} />
                  <div className="h-8 w-20 animate-pulse rounded-[var(--radius-control)] bg-surface-muted motion-reduce:animate-none" aria-hidden="true" />
                  <div className="h-4 w-36 animate-pulse rounded-[var(--radius-control)] bg-surface-muted motion-reduce:animate-none" aria-hidden="true" />
                </div>
              ) : siteState.status === 'ready' ? (
                <>
                  <p data-metric-value="" className="type-metric mt-2 text-ink">
                    {siteState.data.liveVersion === null ? '—' : `v${siteState.data.liveVersion}`}
                  </p>
                  <div className="mt-1 space-y-0.5 text-xs text-ink-muted">
                    <p>{siteState.data.liveVersion === null ? copy.siteNotPublished : `${copy.sitePublishedAtLabel}${publishedTime ?? '—'}`}</p>
                    <p>
                      {copy.siteDraftPagesLabel}
                      {siteState.data.draftPageCount}
                      {siteState.data.blockingCount > 0 ? ` · ${copy.siteBlockersLabel}${siteState.data.blockingCount}` : ''}
                    </p>
                  </div>
                </>
              ) : (
                <>
                  <p data-metric-value="" className="type-metric mt-2 text-ink-subtle">
                    —
                  </p>
                  {siteState.status === 'error' ? (
                    <p role="alert" className="mt-1 text-xs text-danger">
                      {copy.loadFailed}
                    </p>
                  ) : (
                    <p className="mt-1 text-xs text-ink-subtle">{copy.notLoaded}</p>
                  )}
                </>
              )}
            </div>

            <div className="mt-4 flex flex-wrap items-center gap-2">
              {siteState.status === 'error' ? (
                <button
                  type="button"
                  data-retry-card="site"
                  onClick={() => {
                    void fetchSingleCard('site')
                  }}
                  className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-xs font-medium text-ink hover:bg-surface-hover"
                >
                  {copy.retryButton}
                </button>
              ) : null}
              <Link
                href="/site/releases"
                className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line bg-canvas px-3.5 text-xs font-medium text-brand hover:bg-surface-hover hover:text-brand-strong"
              >
                {copy.siteCta}
              </Link>
            </div>
          </article>
        ) : null}

        {shown.includes('marketing') ? (
          <article
            data-worklist-card="marketing"
            className="flex min-w-0 flex-col justify-between rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] sm:col-span-2 lg:col-span-2"
          >
            <div>
              <h3 className="text-sm font-medium text-ink-muted">{copy.marketingTitle}</h3>
              <p data-metric-value="" className="type-metric mt-2 text-ink-subtle">
                —
              </p>
              <p className="mt-1 text-xs leading-5 text-ink-muted">{copy.marketingUnconnected}</p>
            </div>
            <div className="mt-4">
              <Link
                href="/marketing/accounts"
                className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line bg-canvas px-3.5 text-xs font-medium text-brand hover:bg-surface-hover hover:text-brand-strong"
              >
                {copy.marketingCta}
              </Link>
            </div>
          </article>
        ) : null}
      </div>
    </section>
  )
}

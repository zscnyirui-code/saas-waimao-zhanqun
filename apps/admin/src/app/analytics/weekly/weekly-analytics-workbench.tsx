'use client'

import Link from 'next/link'
import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import en from './messages.en.json'
import zhCN from './messages.zh-CN.json'
import {
  computeBarPercent,
  filterPageviewsByPeriod,
  maxDecimalPageviews,
  normalizeWeeklyPeriod,
  type PageviewItem,
  pageviewsResponseSchema,
  type RecipientItem,
  recipientAddResponseSchema,
  recipientsListResponseSchema,
  sumDecimalPageviews,
  type TopProductItem,
  topProductsResponseSchema,
  UUID_RE,
  WEEKLY_PERIODS,
  type WeeklyPeriod,
} from './weekly-analytics-model'

type LoadFailure = 'unauthenticated' | 'forbidden' | 'failed'
type PageviewsState = 'loading' | LoadFailure | { items: PageviewItem[] }
type TopProductsState = 'loading' | LoadFailure | { products: TopProductItem[] }
type RecipientsState = 'loading' | LoadFailure | { items: RecipientItem[]; nextCursor: string | null }

export interface WeeklyRecipientCandidate {
  readonly userId: string
  readonly name: string | null
  readonly email: string | null
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export interface WeeklyAnalyticsWorkbenchProps {
  productNames?: Readonly<Record<string, string>>
  locale: string
  initialPeriod?: WeeklyPeriod
  referenceUtcDay?: string
  storedPageviews?: PageviewItem[]
  initialCandidates?: ReadonlyArray<WeeklyRecipientCandidate>
  initialMemberDirectory?: ReadonlyArray<WeeklyRecipientCandidate>
  /** the server has a mail service, so the report is really sent */
  mailConnected?: boolean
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

async function fetchRecipientsPage(after?: string | null, signal?: AbortSignal): Promise<Exclude<RecipientsState, 'loading'>> {
  const url = after ? `/api/reports/weekly/recipients?after=${encodeURIComponent(after)}` : '/api/reports/weekly/recipients'
  const res = await fetch(url, {
    cache: 'no-store',
    mode: 'same-origin',
    redirect: 'error',
    signal,
  })
  if (res.status === 401) return 'unauthenticated'
  if (res.status === 403) return 'forbidden'
  if (res.status !== 200) return 'failed'
  const parsed = recipientsListResponseSchema.safeParse(await res.json())
  return parsed.success ? { items: parsed.data.items, nextCursor: parsed.data.nextCursor } : 'failed'
}

function formatCandidateDisplay(member: WeeklyRecipientCandidate): string {
  const parts = [member.name?.trim(), member.email?.trim()].filter(Boolean)
  return parts.length > 0 ? parts.join(' · ') : member.userId
}

export function WeeklyAnalyticsWorkbench({
  mailConnected = false,
  locale,
  initialPeriod,
  referenceUtcDay,
  productNames,
  storedPageviews,
  initialCandidates,
  initialMemberDirectory,
}: WeeklyAnalyticsWorkbenchProps) {
  const copy = locale === 'en' ? en : zhCN
  const [period, setPeriod] = useState<WeeklyPeriod>(() => normalizeWeeklyPeriod(initialPeriod))

  // 模块 1：浏览量趋势独立状态与重试计数
  const [pvState, setPvState] = useState<PageviewsState>(() => (storedPageviews ? { items: storedPageviews } : 'loading'))
  const [pvReloadKey, setPvReloadKey] = useState(0)

  // 模块 2：热门商品排行独立状态与重试计数
  const [tpState, setTpState] = useState<TopProductsState>('loading')
  const [tpReloadKey, setTpReloadKey] = useState(0)

  // 模块 3：周报收件人独立状态、表单与防连点锁
  const [rcState, setRcState] = useState<RecipientsState>('loading')
  const [rcReloadKey, setRcReloadKey] = useState(0)
  const [userIdInput, setUserIdInput] = useState('')
  const [candidates, setCandidates] = useState<ReadonlyArray<WeeklyRecipientCandidate>>(() => initialCandidates ?? [])
  const [memberDirectory, setMemberDirectory] = useState<ReadonlyArray<WeeklyRecipientCandidate>>(() => initialMemberDirectory ?? initialCandidates ?? [])
  const [recipientError, setRecipientError] = useState<string | null>(null)
  const [fieldInvalid, setFieldInvalid] = useState(false)
  const [recipientStatus, setRecipientStatus] = useState<string | null>(null)
  const [isAdding, setIsAdding] = useState(false)
  const [removingId, setRemovingId] = useState<string | null>(null)
  const [isLoadingMore, setIsLoadingMore] = useState(false)

  const addingLockRef = useRef(false)
  const removingLockRef = useRef<string | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)

  // biome-ignore lint/correctness/useExhaustiveDependencies: pvReloadKey 用于触发单模块手动重试
  useEffect(() => {
    if (storedPageviews && pvReloadKey === 0) return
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

  // biome-ignore lint/correctness/useExhaustiveDependencies: tpReloadKey 用于触发单模块手动重试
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

  // biome-ignore lint/correctness/useExhaustiveDependencies: rcReloadKey 用于触发单模块手动重试
  useEffect(() => {
    const controller = new AbortController()
    setRcState('loading')
    void fetchRecipientsPage(null, controller.signal).then(
      (next) => {
        if (!controller.signal.aborted) setRcState(next)
      },
      () => {
        if (!controller.signal.aborted) setRcState('failed')
      },
    )
    return () => controller.abort()
  }, [rcReloadKey])

  useEffect(() => {
    if (initialCandidates !== undefined) return
    const controller = new AbortController()
    void fetch('/api/reports/weekly/candidates', { cache: 'no-store', signal: controller.signal })
      .then(async (res) =>
        res.ok
          ? ((await res.json()) as {
              items?: ReadonlyArray<WeeklyRecipientCandidate>
              directory?: ReadonlyArray<WeeklyRecipientCandidate>
            })
          : null,
      )
      .then((body) => {
        if (!controller.signal.aborted && Array.isArray(body?.items)) {
          setCandidates(body.items)
          setMemberDirectory(Array.isArray(body.directory) ? body.directory : body.items)
        }
      })
      .catch(() => {})
    return () => controller.abort()
  }, [initialCandidates])

  const memberLabel = (userId: string) => {
    const lower = userId.toLowerCase()
    const member = memberDirectory.find((item) => item.userId.toLowerCase() === lower) ?? candidates.find((item) => item.userId.toLowerCase() === lower)
    return member ? formatCandidateDisplay(member) : userId
  }

  const candidateOptionValue = (member: WeeklyRecipientCandidate) => member.email?.trim() || member.userId

  const resolveInputTarget = (
    raw: string,
  ): { kind: 'candidate'; member: WeeklyRecipientCandidate } | { kind: 'uuid'; userId: string } | { kind: 'email'; email: string } | null => {
    const lower = raw.toLowerCase()
    const exactCandidate = candidates.find(
      (item) =>
        item.userId.toLowerCase() === lower ||
        (item.email && item.email.trim().toLowerCase() === lower) ||
        formatCandidateDisplay(item).toLowerCase() === lower,
    )
    if (exactCandidate) return { kind: 'candidate', member: exactCandidate }

    const nameMatches = candidates.filter((item) => item.name && item.name.trim().toLowerCase() === lower)
    if (nameMatches.length === 1 && nameMatches[0]) {
      return { kind: 'candidate', member: nameMatches[0] }
    }

    if (UUID_RE.test(raw)) return { kind: 'uuid', userId: lower }
    if (EMAIL_RE.test(raw)) return { kind: 'email', email: lower }
    return null
  }

  const handleSelectPeriod = (next: WeeklyPeriod) => {
    setPeriod(next)
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href)
      url.searchParams.set('period', next)
      window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`)
    }
  }

  const refreshRecipientsSilently = useCallback(async () => {
    try {
      const fresh = await fetchRecipientsPage(null)
      setRcState(fresh)
    } catch {
      setRcState('failed')
    }
  }, [])

  const handleAddRecipient = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (addingLockRef.current) return

    const trimmed = userIdInput.trim()
    setRecipientStatus(null)

    if (!trimmed) {
      setFieldInvalid(true)
      setRecipientError(copy.recipients.validationEmpty)
      inputRef.current?.focus()
      return
    }

    const resolved = resolveInputTarget(trimmed)
    if (!resolved) {
      setFieldInvalid(true)
      setRecipientError(copy.recipients.validationUuid)
      inputRef.current?.focus()
      return
    }

    const knownUserId =
      resolved.kind === 'candidate'
        ? resolved.member.userId.toLowerCase()
        : resolved.kind === 'uuid'
          ? resolved.userId
          : (memberDirectory.find((m) => m.email?.trim().toLowerCase() === resolved.email)?.userId.toLowerCase() ?? null)

    if (knownUserId && typeof rcState === 'object' && rcState.items.some((item) => item.userId.toLowerCase() === knownUserId)) {
      setFieldInvalid(true)
      setRecipientError(copy.recipients.validationDuplicate)
      inputRef.current?.focus()
      return
    }

    const requestBody =
      resolved.kind === 'email' ? { email: resolved.email } : { userId: resolved.kind === 'candidate' ? resolved.member.userId.toLowerCase() : resolved.userId }

    setFieldInvalid(false)
    setRecipientError(null)
    addingLockRef.current = true
    setIsAdding(true)

    try {
      const res = await fetch('/api/reports/weekly/recipients', {
        method: 'POST',
        cache: 'no-store',
        mode: 'same-origin',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestBody),
      })

      if (res.status === 401) {
        setRecipientError(copy.common.unauthenticated)
        return
      }
      if (res.status === 403) {
        setRecipientError(copy.recipients.errorForbidden)
        return
      }
      if (res.status === 404) {
        setFieldInvalid(true)
        setRecipientError(copy.recipients.errorNotFound)
        return
      }
      if (res.status === 400 || res.status === 413 || res.status === 415) {
        setFieldInvalid(true)
        setRecipientError(copy.recipients.errorInvalid)
        return
      }
      if (res.status !== 200) {
        setRecipientError(copy.common.failed)
        return
      }

      const parsed = recipientAddResponseSchema.safeParse(await res.json())
      if (!parsed.success) {
        setRecipientError(copy.common.failed)
        return
      }

      setUserIdInput('')
      setFieldInvalid(false)
      await refreshRecipientsSilently()
      setRecipientStatus(parsed.data.changed ? copy.recipients.statusAdded : copy.recipients.statusUnchanged)
    } catch {
      setRecipientError(copy.common.failed)
    } finally {
      addingLockRef.current = false
      setIsAdding(false)
    }
  }

  const handleRemoveRecipient = async (userId: string) => {
    if (removingLockRef.current) return
    removingLockRef.current = userId
    setRemovingId(userId)
    setRecipientError(null)
    setRecipientStatus(null)

    try {
      const res = await fetch(`/api/reports/weekly/recipients/${encodeURIComponent(userId)}`, {
        method: 'DELETE',
        cache: 'no-store',
        mode: 'same-origin',
        redirect: 'error',
      })
      if (res.status === 401) {
        setRecipientError(copy.common.unauthenticated)
        return
      }
      if (res.status === 403) {
        setRecipientError(copy.recipients.errorForbidden)
        return
      }
      if (res.status !== 204 && res.status !== 200) {
        setRecipientError(copy.recipients.errorRemove)
        return
      }
      await refreshRecipientsSilently()
      setRecipientStatus(copy.recipients.statusRemoved)
    } catch {
      setRecipientError(copy.recipients.errorRemove)
    } finally {
      removingLockRef.current = null
      setRemovingId(null)
    }
  }

  const handleLoadMoreRecipients = async () => {
    if (isLoadingMore || typeof rcState !== 'object' || !rcState.nextCursor) return
    setIsLoadingMore(true)
    setRecipientError(null)
    try {
      const next = await fetchRecipientsPage(rcState.nextCursor)
      if (typeof next === 'string') {
        setRecipientError(copy.common.failed)
      } else {
        setRcState((prev) => {
          if (typeof prev !== 'object') return next
          const existing = new Set(prev.items.map((i) => i.userId))
          const merged = [...prev.items, ...next.items.filter((i) => !existing.has(i.userId))]
          return { items: merged, nextCursor: next.nextCursor }
        })
      }
    } catch {
      setRecipientError(copy.common.failed)
    } finally {
      setIsLoadingMore(false)
    }
  }

  const filteredPageviews = typeof pvState === 'object' ? filterPageviewsByPeriod(pvState.items, period, referenceUtcDay) : []
  const totalPageviewsText = filteredPageviews.length > 0 ? sumDecimalPageviews(filteredPageviews) : '—'
  const recordedDaysText = typeof pvState === 'object' ? String(filteredPageviews.length) : '—'
  const maxDayViews = filteredPageviews.length > 0 ? maxDecimalPageviews(filteredPageviews) : '0'

  const renderModuleFailure = (failure: LoadFailure, retryModule: 'pageviews' | 'top-products' | 'weekly-recipients', onRetry: () => void) => (
    <div className="mt-4 space-y-3 rounded-[var(--radius-control)] border border-danger/25 bg-danger-soft p-4 text-sm">
      <p role="alert" className="text-danger [overflow-wrap:anywhere]">
        {copy.common[failure]}
      </p>
      {failure === 'unauthenticated' ? (
        <a
          href="/login"
          className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-4 py-2 text-sm font-medium text-ink hover:bg-surface-hover"
        >
          {copy.common.signIn}
        </a>
      ) : null}
      {failure === 'failed' ? (
        <Button type="button" variant="outline" data-weekly-retry={retryModule} onClick={onRetry} className="min-h-11">
          {copy.common.retry}
        </Button>
      ) : null}
    </div>
  )

  return (
    <div data-weekly-workbench className="mt-4 max-w-6xl space-y-6 md:mt-6">
      {/* 模块 1：每日浏览量趋势与时间窗切换 */}
      <section
        data-weekly-module="pageviews"
        aria-labelledby="weekly-pageviews-heading"
        className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:p-6"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            <h2 id="weekly-pageviews-heading" className="type-h2 text-ink">
              {copy.pageviews.title}
            </h2>
            <p className="type-body text-ink-muted">{copy.pageviews.scope}</p>
          </div>

          <fieldset className="inline-flex flex-wrap rounded-[var(--radius-control)] bg-surface-muted p-1">
            <legend className="sr-only">{copy.pageviews.periodGroupLabel}</legend>
            {WEEKLY_PERIODS.map((key) => {
              const active = period === key
              return (
                <button
                  key={key}
                  type="button"
                  data-weekly-period={key}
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

        {/* 窗口汇总指标（空窗口或未加载完成时诚实显示 —，绝不伪造 0% 转化率） */}
        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <article className="min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
            <p className="type-caption text-ink-muted">{copy.pageviews.totalLabel}</p>
            <p data-weekly-metric="total-pageviews" className="type-metric mt-1.5 text-ink [overflow-wrap:anywhere]">
              {totalPageviewsText}
            </p>
          </article>
          <article className="min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
            <p className="type-caption text-ink-muted">{copy.pageviews.recordedDaysLabel}</p>
            <p data-weekly-metric="recorded-days" className="type-metric mt-1.5 text-ink">
              {recordedDaysText}
            </p>
          </article>
        </div>
        <p className="type-caption mt-2 text-ink-subtle">{copy.pageviews.unconnectedNote}</p>

        {pvState === 'loading' ? (
          <div aria-busy="true" className="mt-4 flex items-center gap-3 rounded-[var(--radius-control)] bg-surface-muted p-4 text-sm text-ink-muted">
            <progress aria-label={copy.common.loading} className="h-2 w-24 accent-brand" />
            <span>{copy.common.loading}</span>
          </div>
        ) : typeof pvState === 'string' ? (
          renderModuleFailure(pvState, 'pageviews', () => setPvReloadKey((n) => n + 1))
        ) : filteredPageviews.length === 0 ? (
          <p role="status" className="mt-4 rounded-[var(--radius-control)] border border-line bg-canvas p-4 text-sm text-ink-muted">
            {pvState.items.length === 0 ? copy.pageviews.emptyAll : copy.pageviews.emptyPeriod}
          </p>
        ) : (
          <div className="mt-5 space-y-5">
            {/* 语义化视觉柱状图（辅以下方精确数据表对照，符合 MWG accessibility 图表与数据表双轨规范） */}
            <figure
              data-weekly-chart="pageviews"
              aria-labelledby="weekly-pageviews-chart-caption"
              className="rounded-[var(--radius-control)] border border-line bg-canvas p-4"
            >
              <figcaption id="weekly-pageviews-chart-caption" className="type-caption mb-3 text-ink-muted">
                {copy.pageviews.chartCaption}
              </figcaption>
              <div aria-hidden="true" className="space-y-2">
                {filteredPageviews.map((item) => {
                  const pct = computeBarPercent(item.pageviews, maxDayViews)
                  return (
                    <div key={item.day} data-weekly-bar={item.day} className="grid grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-3 text-xs">
                      <span className="font-mono text-ink-muted tabular-nums">{item.day}</span>
                      <div className="h-3 w-full overflow-hidden rounded-full bg-surface-muted">
                        <div className="h-full rounded-full bg-brand" style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  )
                })}
              </div>
            </figure>

            {/* 无障碍语义化每日浏览量明细数据表 */}
            <div className="overflow-x-auto">
              <table data-weekly-table="pageviews" className="w-full table-fixed text-sm">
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
                  {filteredPageviews.map((item) => (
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

      {/* 下半区双栏：热门商品访问排行 + 周报订阅收件人管理 */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* 模块 2：热门商品访问排行 */}
        <section
          data-weekly-module="top-products"
          aria-labelledby="weekly-top-products-heading"
          className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:p-6"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1 space-y-1">
              <h2 id="weekly-top-products-heading" className="type-h2 text-ink">
                {copy.topProducts.title}
              </h2>
              <p className="type-body text-ink-muted">{copy.topProducts.scope}</p>
            </div>
            <Link
              href="/products"
              className="ui-interactive inline-flex min-h-11 shrink-0 items-center rounded-[var(--radius-control)] border border-line bg-surface px-3.5 text-xs font-medium text-brand hover:bg-surface-hover sm:text-sm"
            >
              {copy.topProducts.manageProducts}
            </Link>
          </div>

          {tpState === 'loading' ? (
            <div aria-busy="true" className="mt-4 flex items-center gap-3 rounded-[var(--radius-control)] bg-surface-muted p-4 text-sm text-ink-muted">
              <progress aria-label={copy.common.loading} className="h-2 w-24 accent-brand" />
              <span>{copy.common.loading}</span>
            </div>
          ) : typeof tpState === 'string' ? (
            renderModuleFailure(tpState, 'top-products', () => setTpReloadKey((n) => n + 1))
          ) : tpState.products.length === 0 ? (
            <p role="status" className="mt-4 rounded-[var(--radius-control)] border border-line bg-canvas p-4 text-sm text-ink-muted">
              {copy.topProducts.empty}
            </p>
          ) : (
            <div className="mt-4 overflow-x-auto">
              <table data-weekly-table="top-products" className="w-full table-fixed text-sm">
                <caption className="sr-only">{copy.topProducts.tableCaption}</caption>
                <thead className="border-b border-line text-ink-muted">
                  <tr>
                    <th scope="col" className="w-14 py-2.5 pr-2 text-left font-medium">
                      {copy.topProducts.colRank}
                    </th>
                    <th scope="col" className="py-2.5 pr-3 text-left font-medium">
                      {copy.topProducts.colProductId}
                    </th>
                    <th scope="col" className="w-28 py-2.5 text-right font-medium">
                      {copy.topProducts.colViews}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {tpState.products.map((product, idx) => (
                    <tr key={product.productId} className="border-b border-line last:border-b-0">
                      <td className="py-3 pr-2 font-mono text-xs text-ink-muted tabular-nums">{idx + 1}</td>
                      <th scope="row" className="py-3 pr-3 text-left font-normal text-ink [overflow-wrap:anywhere]">
                        {productNames?.[product.productId] ?? product.productId}
                      </th>
                      <td data-col="views" className="py-3 text-right font-medium text-ink tabular-nums [overflow-wrap:anywhere]">
                        {product.views}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* 模块 3：经营周报订阅收件人管理 */}
        <section
          data-weekly-module="weekly-recipients"
          aria-labelledby="weekly-recipients-heading"
          className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:p-6"
        >
          <div className="space-y-1">
            <h2 id="weekly-recipients-heading" className="type-h2 text-ink">
              {copy.recipients.title}
            </h2>
            <p className="type-body text-ink-muted">{copy.recipients.scope}</p>
          </div>

          <div
            data-weekly-delivery-notice
            className="mt-4 rounded-[var(--radius-control)] border border-info/25 bg-info-soft px-3.5 py-3 text-xs leading-relaxed text-ink"
          >
            {mailConnected ? copy.recipients.deliveryNoticeConnected : copy.recipients.deliveryNotice}
          </div>

          <form
            data-weekly-form="add-recipient"
            aria-labelledby="weekly-recipients-heading"
            noValidate
            onSubmit={handleAddRecipient}
            className="mt-4 space-y-2.5"
          >
            {candidates.length > 0 ? (
              <div className="space-y-1">
                <label htmlFor="weekly-recipient-member" className="block text-sm font-medium text-ink">
                  {copy.recipients.memberLabel}
                </label>
                <select
                  id="weekly-recipient-member"
                  data-weekly-field="recipient-member"
                  value={(() => {
                    const normalizedInput = userIdInput.trim().toLowerCase()
                    const matched = candidates.find(
                      (item) => candidateOptionValue(item).toLowerCase() === normalizedInput || item.userId.toLowerCase() === normalizedInput,
                    )
                    return matched ? candidateOptionValue(matched) : ''
                  })()}
                  onChange={(e) => {
                    setUserIdInput(e.target.value)
                    setFieldInvalid(false)
                    setRecipientError(null)
                  }}
                  className="min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
                >
                  <option value="">{copy.recipients.memberPlaceholder}</option>
                  {candidates.map((item) => (
                    <option key={candidateOptionValue(item)} value={candidateOptionValue(item)}>
                      {formatCandidateDisplay(item)}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}

            <div className="space-y-1">
              <label htmlFor="weekly-recipient-user-id" className="block text-sm font-medium text-ink">
                {copy.recipients.fieldLabel}
              </label>
              <p id="weekly-recipient-hint" className="type-caption text-ink-muted">
                {copy.recipients.fieldHint}
              </p>
              <input
                ref={inputRef}
                id="weekly-recipient-user-id"
                name="userId"
                type="text"
                list={candidates.length > 0 ? 'weekly-recipient-candidates-datalist' : undefined}
                data-weekly-field="recipient-user-id"
                value={userIdInput}
                onChange={(e) => {
                  setUserIdInput(e.target.value)
                  if (fieldInvalid) {
                    setFieldInvalid(false)
                    setRecipientError(null)
                  }
                }}
                placeholder={copy.recipients.fieldPlaceholder}
                autoComplete="email"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                aria-invalid={fieldInvalid ? 'true' : 'false'}
                aria-describedby={recipientError ? 'weekly-recipient-hint weekly-recipient-error' : 'weekly-recipient-hint'}
                className="min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle aria-[invalid=true]:border-danger"
              />
              {candidates.length > 0 ? (
                <datalist id="weekly-recipient-candidates-datalist">
                  {candidates.map((item) => (
                    <option key={candidateOptionValue(item)} value={candidateOptionValue(item)}>
                      {formatCandidateDisplay(item)}
                    </option>
                  ))}
                </datalist>
              ) : null}
            </div>

            <Button
              type="submit"
              data-weekly-action="add-recipient"
              disabled={isAdding}
              aria-busy={isAdding ? 'true' : undefined}
              className="ui-press-primary min-h-11"
            >
              {isAdding ? copy.recipients.addingButton : copy.recipients.addButton}
            </Button>

            {recipientError ? (
              <p
                id="weekly-recipient-error"
                data-weekly-recipient-error
                role="alert"
                className="rounded-[var(--radius-control)] bg-danger-soft px-3 py-2 text-xs text-danger [overflow-wrap:anywhere]"
              >
                {recipientError}
              </p>
            ) : null}

            {recipientStatus ? (
              <p
                data-weekly-recipient-status
                role="status"
                className="rounded-[var(--radius-control)] bg-ok-soft px-3 py-2 text-xs text-ok [overflow-wrap:anywhere]"
              >
                {recipientStatus}
              </p>
            ) : null}
          </form>

          <div className="mt-5 space-y-3 border-t border-line pt-4">
            <h3 className="type-h3 text-ink">{copy.recipients.listHeading}</h3>

            {rcState === 'loading' ? (
              <div aria-busy="true" className="flex items-center gap-3 rounded-[var(--radius-control)] bg-surface-muted p-4 text-sm text-ink-muted">
                <progress aria-label={copy.common.loading} className="h-2 w-24 accent-brand" />
                <span>{copy.common.loading}</span>
              </div>
            ) : typeof rcState === 'string' ? (
              renderModuleFailure(rcState, 'weekly-recipients', () => setRcReloadKey((n) => n + 1))
            ) : rcState.items.length === 0 ? (
              <p role="status" className="rounded-[var(--radius-control)] border border-line bg-canvas p-4 text-sm text-ink-muted">
                {copy.recipients.empty}
              </p>
            ) : (
              <div className="space-y-3">
                <ul className="divide-y divide-line rounded-[var(--radius-control)] border border-line bg-canvas">
                  {rcState.items.map((item) => {
                    const isRemoving = removingId === item.userId
                    return (
                      <li key={item.userId} data-weekly-recipient-row={item.userId} className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5">
                        <span className="min-w-0 flex-1 text-sm text-ink [overflow-wrap:anywhere]">{memberLabel(item.userId)}</span>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          data-weekly-remove={item.userId}
                          disabled={isRemoving}
                          aria-busy={isRemoving ? 'true' : undefined}
                          aria-label={`${copy.recipients.removeButton} ${memberLabel(item.userId)}`}
                          onClick={() => handleRemoveRecipient(item.userId)}
                          className="min-h-11 text-danger hover:text-danger"
                        >
                          {isRemoving ? copy.recipients.removingButton : copy.recipients.removeButton}
                        </Button>
                      </li>
                    )
                  })}
                </ul>

                {rcState.nextCursor ? (
                  <Button type="button" variant="outline" disabled={isLoadingMore} onClick={handleLoadMoreRecipients} className="min-h-11 w-full">
                    {isLoadingMore ? copy.recipients.loadingMore : copy.recipients.loadMore}
                  </Button>
                ) : null}
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  )
}

'use client'

import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import {
  countShotItemsByStatus,
  filterShotItemsByStatus,
  formatEntityShortRef,
  formatUtcDayLabel,
  mergeShotListPage,
  normalizeUuidInput,
  parseShotDismissResponse,
  parseShotListResponse,
  SHOT_STATUS_FILTERS,
  type ShotItemStatus,
  type ShotListItem,
  type ShotListWorkbenchLocale,
  type ShotStatusFilter,
} from './shot-list-metrics-model'

export interface ShotListChecklistSectionProps {
  locale: ShotListWorkbenchLocale
  initialPlanId?: string | null
  initialStatusFilter?: ShotStatusFilter
}

type LoadState = 'idle' | 'loading' | 'ready' | 'error'

type ShotCopy = (typeof zhMessages)['shotList']

function resolveShotError(status: number | null, copy: ShotCopy): string {
  if (status === 401) return copy.errors.unauthenticated
  if (status === 403) return copy.errors.forbidden
  if (status === 404) return copy.errors.notFound
  return copy.errors.unavailable
}

function statusBadgeClasses(status: ShotItemStatus): string {
  if (status === 'FULFILLED') return 'bg-ok-soft text-ok border-ok/30'
  if (status === 'DISMISSED') return 'bg-surface-muted text-ink-muted border-line'
  return 'bg-warn-soft text-warn border-warn/30'
}

export function ShotListChecklistSection({ locale, initialPlanId = null, initialStatusFilter = 'ALL' }: ShotListChecklistSectionProps) {
  const copy = (locale === 'en' ? enMessages : zhMessages).shotList
  const normalizedInitialPlan = normalizeUuidInput(initialPlanId)

  const [planDraft, setPlanDraft] = useState('')
  const [planInputInvalid, setPlanInputInvalid] = useState(false)
  const [activePlanId, setActivePlanId] = useState<string | null>(normalizedInitialPlan)
  const [statusFilter, setStatusFilter] = useState<ShotStatusFilter>(initialStatusFilter)

  const [loadState, setLoadState] = useState<LoadState>(normalizedInitialPlan ? 'loading' : 'idle')
  const [loadError, setLoadError] = useState<string | null>(null)
  const [items, setItems] = useState<ShotListItem[]>([])
  const [nextCursor, setNextCursor] = useState<string | null>(null)

  const [loadingMore, setLoadingMore] = useState(false)
  const [paginationError, setPaginationError] = useState<string | null>(null)

  const [dismissingIds, setDismissingIds] = useState<Record<string, boolean>>({})
  const [dismissError, setDismissError] = useState<string | null>(null)
  const [dismissFeedback, setDismissFeedback] = useState<string | null>(null)

  const planInputRef = useRef<HTMLInputElement | null>(null)
  const requestSeqRef = useRef(0)
  const itemsRef = useRef<ShotListItem[]>([])
  itemsRef.current = items

  const fetchFirstPage = useCallback(
    async (targetPlanId: string) => {
      const seq = ++requestSeqRef.current
      setLoadState('loading')
      setLoadError(null)
      setPaginationError(null)
      setDismissError(null)
      setDismissFeedback(null)

      try {
        const res = await fetch(`/api/merchant/content-plans/${encodeURIComponent(targetPlanId)}/shot-list`, {
          method: 'GET',
          cache: 'no-store',
        })
        if (seq !== requestSeqRef.current) return
        if (!res.ok) {
          setItems([])
          setNextCursor(null)
          setLoadError(resolveShotError(res.status, copy))
          setLoadState('error')
          return
        }
        const parsed = parseShotListResponse(await res.json())
        if (seq !== requestSeqRef.current) return
        setItems(parsed.items)
        setNextCursor(parsed.nextCursor)
        setLoadState('ready')
      } catch {
        if (seq !== requestSeqRef.current) return
        setItems([])
        setNextCursor(null)
        setLoadError(copy.errors.unavailable)
        setLoadState('error')
      }
    },
    [copy],
  )

  useEffect(() => {
    if (normalizedInitialPlan) {
      void fetchFirstPage(normalizedInitialPlan)
    }
  }, [normalizedInitialPlan, fetchFirstPage])

  const handlePlanSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const validPlanId = normalizeUuidInput(planDraft)
    if (!validPlanId) {
      setPlanInputInvalid(true)
      planInputRef.current?.focus()
      return
    }
    setPlanInputInvalid(false)
    setPlanDraft('')
    setActivePlanId(validPlanId)
    await fetchFirstPage(validPlanId)
  }

  const handleLoadMore = async () => {
    if (!activePlanId || !nextCursor || loadingMore) return
    const targetPlanId = activePlanId
    const cursor = nextCursor
    setLoadingMore(true)
    setPaginationError(null)

    try {
      const res = await fetch(`/api/merchant/content-plans/${encodeURIComponent(targetPlanId)}/shot-list?after=${encodeURIComponent(cursor)}`, {
        method: 'GET',
        cache: 'no-store',
      })
      if (!res.ok) {
        setPaginationError(copy.paginationError)
        return
      }
      const parsed = parseShotListResponse(await res.json())
      setItems((prev) => mergeShotListPage(prev, parsed.items))
      setNextCursor(parsed.nextCursor)
    } catch {
      setPaginationError(copy.paginationError)
    } finally {
      setLoadingMore(false)
    }
  }

  const handleDismiss = async (targetItem: ShotListItem) => {
    if (!activePlanId || targetItem.status !== 'OPEN' || dismissingIds[targetItem.id]) return
    const currentPlanId = activePlanId
    const snapshotBefore = targetItem

    setDismissError(null)
    setDismissFeedback(null)
    setDismissingIds((prev) => ({ ...prev, [targetItem.id]: true }))

    // 乐观过渡为已忽略，若服务端回执失败则立即回滚并通过权威 GET 核对真实落库结果（F2-09）
    setItems((prev) => prev.map((entry) => (entry.id === targetItem.id ? { ...entry, status: 'DISMISSED' } : entry)))

    try {
      const res = await fetch(`/api/merchant/content-plans/${encodeURIComponent(currentPlanId)}/shot-list/${encodeURIComponent(targetItem.id)}/dismiss`, {
        method: 'POST',
        cache: 'no-store',
      })

      if (res.ok) {
        const confirmed = parseShotDismissResponse(await res.json())
        setItems((prev) => prev.map((entry) => (entry.id === targetItem.id ? confirmed : entry)))
        setDismissFeedback(copy.dismissConfirmed)
        return
      }

      // 先回滚乐观态，再向服务端发起只读回读核对事务是否实际已提交
      setItems((prev) => prev.map((entry) => (entry.id === targetItem.id ? snapshotBefore : entry)))

      try {
        const reconcileRes = await fetch(`/api/merchant/content-plans/${encodeURIComponent(currentPlanId)}/shot-list`, {
          method: 'GET',
          cache: 'no-store',
        })
        if (reconcileRes.ok) {
          const reconciled = parseShotListResponse(await reconcileRes.json())
          setItems((prev) =>
            mergeShotListPage(
              reconciled.items,
              prev.filter((p) => !reconciled.items.some((r) => r.id === p.id)),
            ),
          )
          const serverItem = reconciled.items.find((entry) => entry.id === targetItem.id)
          if (serverItem?.status === 'DISMISSED') {
            setDismissFeedback(copy.dismissReconciled)
            return
          }
        }
      } catch {
        // 回读同样不可达时保留已回滚的 OPEN 快照并提示错误
      }

      setDismissError(res.status === 401 || res.status === 403 || res.status === 404 ? resolveShotError(res.status, copy) : copy.dismissError)
    } catch {
      setItems((prev) => prev.map((entry) => (entry.id === targetItem.id ? snapshotBefore : entry)))
      setDismissError(copy.dismissError)
    } finally {
      setDismissingIds((prev) => {
        const next = { ...prev }
        delete next[targetItem.id]
        return next
      })
    }
  }

  const counts = useMemo(() => countShotItemsByStatus(items), [items])
  const visibleItems = useMemo(() => filterShotItemsByStatus(items, statusFilter), [items, statusFilter])

  return (
    <section
      data-section="shot-list-checklist"
      aria-labelledby="shot-list-section-heading"
      className="space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)] md:p-6"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <h2 id="shot-list-section-heading" className="type-h2 text-ink">
            {copy.sectionTitle}
          </h2>
          <p className="type-body text-ink-muted">{copy.sectionDescription}</p>
        </div>
        {activePlanId ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex min-h-8 items-center gap-1.5 rounded-[var(--radius-pill)] border border-line bg-surface-muted px-3 py-1 text-xs font-medium text-ink">
              <span className="text-ink-muted">{copy.activePlanLabel}:</span>
              <span data-active-plan-ref className="font-mono font-semibold text-brand">
                {formatEntityShortRef(activePlanId, 'PLAN')}
              </span>
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-shot-refresh
              onClick={() => void fetchFirstPage(activePlanId)}
              disabled={loadState === 'loading'}
              className="ui-press-outline min-h-11"
            >
              {copy.refresh}
            </Button>
          </div>
        ) : null}
      </div>

      <form data-shot-plan-form onSubmit={(e) => void handlePlanSubmit(e)} noValidate className="space-y-2">
        <label htmlFor="shot-plan-id-input" className="block text-sm font-medium text-ink">
          {copy.planInputLabel}
        </label>
        <p id="shot-plan-id-hint" className="type-caption text-ink-muted">
          {copy.planInputHint}
        </p>
        <div className="flex flex-col gap-2.5 sm:flex-row">
          <input
            ref={planInputRef}
            id="shot-plan-id-input"
            name="planId"
            type="text"
            autoComplete="off"
            spellCheck={false}
            data-shot-plan-input
            value={planDraft}
            onChange={(e) => {
              setPlanDraft(e.target.value)
              if (planInputInvalid) setPlanInputInvalid(false)
            }}
            placeholder={copy.planInputPlaceholder}
            aria-invalid={planInputInvalid ? 'true' : 'false'}
            aria-describedby={planInputInvalid ? 'shot-plan-id-hint shot-plan-id-error' : 'shot-plan-id-hint'}
            className="min-h-11 min-w-0 flex-1 rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2 text-sm text-ink placeholder:text-ink-subtle aria-[invalid=true]:border-danger"
          />
          <Button type="submit" variant="default" data-shot-plan-submit className="ui-press-primary min-h-11 shrink-0">
            {copy.planSubmit}
          </Button>
        </div>
        {planInputInvalid ? (
          <p id="shot-plan-id-error" role="alert" data-shot-plan-input-error className="text-sm font-medium text-danger">
            {copy.planInputError}
          </p>
        ) : null}
      </form>

      {/* 状态筛选组：客户端内存筛选，绝不污染后端仅允许 ?after 的查询参数 */}
      <fieldset data-shot-status-filters className="m-0 flex flex-wrap items-center gap-2 border-0 border-t border-line p-0 pt-4">
        <legend className="sr-only">{copy.filterGroupLabel}</legend>
        {SHOT_STATUS_FILTERS.map((filterKey) => {
          const active = statusFilter === filterKey
          return (
            <button
              key={filterKey}
              type="button"
              data-shot-filter={filterKey}
              aria-pressed={active ? 'true' : 'false'}
              onClick={() => setStatusFilter(filterKey)}
              className={`ui-interactive inline-flex min-h-11 items-center gap-1.5 rounded-[var(--radius-control)] border px-3.5 py-2 text-xs font-medium sm:text-sm ${
                active ? 'border-brand bg-brand-soft text-brand' : 'border-line bg-surface text-ink-muted hover:bg-surface-hover hover:text-ink'
              }`}
            >
              <span>{copy.filters[filterKey]}</span>
              <span className="rounded-[var(--radius-pill)] bg-surface-muted px-2 py-0.5 font-mono text-xs text-ink">{counts[filterKey]}</span>
            </button>
          )
        })}
      </fieldset>

      {dismissFeedback ? (
        <p role="status" data-shot-dismiss-feedback className="rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft px-3.5 py-2.5 text-sm text-ok">
          {dismissFeedback}
        </p>
      ) : null}

      {dismissError ? (
        <div
          role="alert"
          data-shot-dismiss-error
          className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3.5 py-3 text-sm text-danger"
        >
          {dismissError}
        </div>
      ) : null}

      {loadState === 'idle' ? (
        <div data-shot-state="idle" className="rounded-[var(--radius-card)] border border-dashed border-line-strong bg-surface-muted/60 p-6 text-center">
          <p className="text-sm font-semibold text-ink">{copy.idleTitle}</p>
          <p className="mt-1 text-sm text-ink-muted">{copy.idleDescription}</p>
        </div>
      ) : loadState === 'loading' ? (
        <div data-shot-state="loading" aria-busy="true" className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface-muted/50 p-5">
          <progress aria-label={copy.loadingLabel} className="sr-only" />
          <p role="status" className="text-sm text-ink-muted">
            {copy.loadingLabel}
          </p>
        </div>
      ) : loadState === 'error' ? (
        <div
          role="alert"
          data-shot-state="error"
          className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border border-danger/30 bg-danger-soft p-4"
        >
          <div className="flex min-w-0 flex-1 items-start gap-2.5">
            <Icon name="alertTriangle" size={18} className="mt-0.5 shrink-0 text-danger" />
            <p className="text-sm font-medium text-danger">{loadError}</p>
          </div>
          {activePlanId ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-shot-retry
              onClick={() => void fetchFirstPage(activePlanId)}
              className="ui-press-outline min-h-11"
            >
              {copy.retry}
            </Button>
          ) : null}
        </div>
      ) : items.length === 0 ? (
        <div data-shot-state="empty" className="rounded-[var(--radius-card)] border border-line bg-surface-muted/50 p-6 text-center">
          <p className="text-sm font-semibold text-ink">{copy.emptyTitle}</p>
          <p className="mt-1 text-sm text-ink-muted">{copy.emptyDescription}</p>
        </div>
      ) : visibleItems.length === 0 ? (
        <div data-shot-state="filtered-empty" className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface-muted/50 p-6 text-center">
          <p className="text-sm font-semibold text-ink">{copy.filteredEmptyTitle}</p>
          <p className="text-sm text-ink-muted">{copy.filteredEmptyDescription}</p>
          <Button type="button" variant="outline" size="sm" data-shot-reset-filter onClick={() => setStatusFilter('ALL')} className="ui-press-outline min-h-11">
            {copy.resetFilter}
          </Button>
        </div>
      ) : (
        <div data-shot-state="ready" className="space-y-4">
          <ul data-shot-list className="space-y-3">
            {visibleItems.map((item) => {
              const shortRef = formatEntityShortRef(item.id, 'SHOT')
              const isDismissing = Boolean(dismissingIds[item.id])
              return (
                <li
                  key={item.id}
                  data-shot-item
                  data-shot-status={item.status}
                  className="rounded-[var(--radius-card)] border border-line bg-surface p-4 transition-colors hover:border-line-strong"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1 space-y-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-xs font-semibold text-ink-muted">{shortRef}</span>
                        <span
                          data-shot-status-badge={item.status}
                          className={`inline-flex items-center rounded-[var(--radius-pill)] border px-2.5 py-0.5 text-xs font-medium ${statusBadgeClasses(item.status)}`}
                        >
                          {copy.statusBadges[item.status]}
                        </span>
                        <span
                          data-shot-aspect-ratio
                          className="inline-flex items-center rounded-[var(--radius-pill)] border border-info/25 bg-info-soft px-2.5 py-0.5 text-xs font-medium text-info"
                        >
                          {copy.aspectRatioLabel}: {item.aspectRatio ?? copy.aspectRatioFlexible}
                        </span>
                      </div>

                      <h3 className="text-base font-semibold text-ink">{item.description}</h3>

                      {item.guidance ? (
                        <p data-shot-guidance className="text-sm text-ink-muted">
                          <span className="font-medium text-ink">{copy.guidanceLabel}: </span>
                          {item.guidance}
                        </p>
                      ) : null}

                      <div className="flex flex-wrap items-center gap-4 text-xs text-ink-subtle">
                        <span>
                          {copy.createdAtLabel}: <time dateTime={item.createdAt}>{formatUtcDayLabel(item.createdAt)}</time>
                        </span>
                        {item.resolvedAt ? (
                          <span>
                            {copy.resolvedAtLabel}: <time dateTime={item.resolvedAt}>{formatUtcDayLabel(item.resolvedAt)}</time>
                          </span>
                        ) : null}
                      </div>
                    </div>

                    {item.status === 'OPEN' ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        data-shot-dismiss
                        disabled={isDismissing}
                        aria-busy={isDismissing ? 'true' : undefined}
                        onClick={() => void handleDismiss(item)}
                        className="ui-press-outline min-h-11 shrink-0"
                      >
                        <Icon name="x" size={14} />
                        <span>{isDismissing ? copy.dismissingAction : copy.dismissAction}</span>
                      </Button>
                    ) : null}
                  </div>
                </li>
              )
            })}
          </ul>

          {paginationError ? (
            <div
              role="alert"
              data-shot-pagination-error
              className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3.5 py-2.5 text-sm text-danger"
            >
              <span>{paginationError}</span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-shot-load-more-retry
                onClick={() => void handleLoadMore()}
                className="ui-press-outline min-h-11"
              >
                {copy.retry}
              </Button>
            </div>
          ) : null}

          {nextCursor ? (
            <div className="flex justify-center pt-1">
              <Button
                type="button"
                variant="outline"
                data-shot-load-more
                disabled={loadingMore}
                aria-busy={loadingMore ? 'true' : undefined}
                onClick={() => void handleLoadMore()}
                className="ui-press-outline min-h-11"
              >
                {loadingMore ? copy.loadingMore : copy.loadMore}
              </Button>
            </div>
          ) : null}
        </div>
      )}
    </section>
  )
}

'use client'

import Link from 'next/link'
import { type MouseEvent, useCallback, useEffect, useRef, useState } from 'react'
import { Icon } from '@/components/icons'
import type { NavIconKey } from '@/components/nav'
import { NavIcon } from '@/components/nav-icons'
import { Button } from '@/components/ui/button'
import { SkeletonCard, SkeletonLine } from '@/components/ui/skeleton'
import {
  computeOverallStatus,
  createInitialUnconnectedSnapshot,
  type FilteredQueueItem,
  formatMetricDisplay,
  formatSummaryTimestamp,
  HOME_STAT_DESCRIPTORS,
  HOME_SUMMARY_ENDPOINT,
  HOME_TODO_DESCRIPTORS,
  HOME_TODO_WORKSPACE_DESTINATIONS,
  type HomeSummaryLocale,
  type HomeSummarySnapshot,
  type HomeWorkspaceScope,
  parseFilteredQueueItemsFromPayload,
  preserveReadyMetricsOnFailure,
  redactRawUuids,
  resolveFallbackStatFromHttp,
  resolveFallbackTodoFromHttp,
  resolveSummaryFromHttp,
  type SevenDayStatCell,
  type SevenDayStatDescriptor,
  type SevenDayStatKey,
  type SummaryMetricKey,
  type TodoCategoryDescriptor,
  type TodoCategoryKey,
  type TodoMetricCell,
} from './home-summary-model'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'

type QueueSliceState =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly items: readonly FilteredQueueItem[] }
  | { readonly status: 'unconnected' }
  | { readonly status: 'error' }

export interface HomeSummaryWorkbenchProps {
  readonly locale: HomeSummaryLocale
  readonly workspaceScope: HomeWorkspaceScope
  readonly initialSnapshot?: HomeSummarySnapshot | null
  readonly autoFetch?: boolean
  readonly initialQueue?: TodoCategoryKey | null
  readonly initialQueues?: Partial<Record<TodoCategoryKey, readonly FilteredQueueItem[]>> | null
}

function TodoLeadingIcon({ icon }: { readonly icon: TodoCategoryDescriptor['icon'] }) {
  if (icon === 'alertTriangle' || icon === 'clock') {
    return <Icon name={icon} size={18} />
  }
  return <NavIcon name={icon as NavIconKey} className="size-4" />
}

async function safeReadJson(res: Response): Promise<unknown> {
  try {
    return await res.json()
  } catch {
    return null
  }
}

async function fetchFallbackEndpoint(url: string, signal?: AbortSignal): Promise<{ readonly status: number; readonly payload: unknown }> {
  try {
    const res = await fetch(url, {
      method: 'GET',
      cache: 'no-store',
      mode: 'same-origin',
      redirect: 'error',
      headers: { accept: 'application/json' },
      signal,
    })
    const payload = await safeReadJson(res)
    return { status: res.status, payload }
  } catch {
    return { status: 500, payload: null }
  }
}

async function fetchAggregatedFallbackSnapshot(signal?: AbortSignal): Promise<HomeSummarySnapshot> {
  const [todoResults, statResults] = await Promise.all([
    Promise.all(
      HOME_TODO_DESCRIPTORS.map(async (desc) => {
        const { status, payload } = await fetchFallbackEndpoint(desc.fallbackEndpoint, signal)
        return [desc.key, resolveFallbackTodoFromHttp(desc, status, payload)] as const
      }),
    ),
    Promise.all(
      HOME_STAT_DESCRIPTORS.map(async (desc) => {
        const { status, payload } = await fetchFallbackEndpoint(desc.fallbackEndpoint, signal)
        return [desc.key, resolveFallbackStatFromHttp(desc, status, payload)] as const
      }),
    ),
  ])

  const todos = Object.fromEntries(todoResults) as unknown as Readonly<Record<TodoCategoryKey, TodoMetricCell>>
  const stats = Object.fromEntries(statResults) as unknown as Readonly<Record<SevenDayStatKey, SevenDayStatCell>>

  return {
    overallStatus: computeOverallStatus(todos, stats),
    source: 'fallback',
    todos,
    stats,
    updatedAtIso: null,
    snapshotShortRef: null,
    summaryErrorRef: null,
  }
}

export function HomeSummaryWorkbench({
  locale,
  workspaceScope,
  initialSnapshot = null,
  autoFetch = true,
  initialQueue = null,
  initialQueues = null,
}: HomeSummaryWorkbenchProps) {
  const copy = locale === 'en' ? enMessages : zhMessages
  const [isInitialLoading, setIsInitialLoading] = useState<boolean>(() => autoFetch && initialSnapshot === null)
  const [snapshot, setSnapshot] = useState<HomeSummarySnapshot>(() => initialSnapshot ?? createInitialUnconnectedSnapshot())
  const [retryingKeys, setRetryingKeys] = useState<ReadonlySet<string>>(() => new Set())
  const [activeQueue, setActiveQueue] = useState<TodoCategoryKey | null>(initialQueue)
  const [queueSlices, setQueueSlices] = useState<Partial<Record<TodoCategoryKey, QueueSliceState>>>(() => {
    if (!initialQueues) return {}
    const seeded: Partial<Record<TodoCategoryKey, QueueSliceState>> = {}
    for (const [k, list] of Object.entries(initialQueues) as [TodoCategoryKey, readonly FilteredQueueItem[] | undefined][]) {
      if (list) seeded[k] = { status: 'ready', items: list }
    }
    return seeded
  })

  const snapshotRef = useRef<HomeSummarySnapshot>(snapshot)
  snapshotRef.current = snapshot

  const queueSlicesRef = useRef<Partial<Record<TodoCategoryKey, QueueSliceState>>>(queueSlices)
  queueSlicesRef.current = queueSlices

  const mountedRef = useRef<boolean>(true)
  const inFlightLocksRef = useRef<Set<string>>(new Set())

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const syncLockState = useCallback(() => {
    if (mountedRef.current) {
      setRetryingKeys(new Set(inFlightLocksRef.current))
    }
  }, [])

  const acquireLock = useCallback(
    (lockKey: string): boolean => {
      if (inFlightLocksRef.current.has(lockKey) || inFlightLocksRef.current.has('summary')) {
        return false
      }
      inFlightLocksRef.current.add(lockKey)
      syncLockState()
      return true
    },
    [syncLockState],
  )

  const releaseLock = useCallback(
    (lockKey: string) => {
      inFlightLocksRef.current.delete(lockKey)
      syncLockState()
    },
    [syncLockState],
  )

  const loadQueueSlice = useCallback(async (key: TodoCategoryKey, force = false): Promise<void> => {
    const desc = HOME_TODO_DESCRIPTORS.find((item) => item.key === key)
    if (!desc) return
    if (!force && queueSlicesRef.current[key]?.status === 'ready') {
      return
    }

    setQueueSlices((prev) => ({ ...prev, [key]: { status: 'loading' } }))
    const { status, payload } = await fetchFallbackEndpoint(desc.fallbackEndpoint)
    if (!mountedRef.current) return

    if (status === 404 || status === 501 || status === 403) {
      setQueueSlices((prev) => ({ ...prev, [key]: { status: 'unconnected' } }))
      return
    }
    if (status < 200 || status >= 300) {
      setQueueSlices((prev) => ({ ...prev, [key]: { status: 'error' } }))
      return
    }

    const items = parseFilteredQueueItemsFromPayload(key, payload)
    setQueueSlices((prev) => ({ ...prev, [key]: { status: 'ready', items } }))

    const resolvedCell = resolveFallbackTodoFromHttp(desc, status, payload)
    if (resolvedCell.status === 'ready' && resolvedCell.count !== null) {
      setSnapshot((prev) => {
        const currentCell = prev.todos[key]
        if (currentCell.status === 'ready' && currentCell.count === resolvedCell.count) {
          return prev
        }
        const nextTodos = { ...prev.todos, [key]: resolvedCell }
        return {
          ...prev,
          todos: nextTodos,
          overallStatus: computeOverallStatus(nextTodos, prev.stats),
        }
      })
    }
  }, [])

  const syncQueueQueryParam = useCallback((nextQueue: TodoCategoryKey | null) => {
    if (typeof window === 'undefined') return
    try {
      const url = new URL(window.location.href)
      if (nextQueue) {
        url.searchParams.set('queue', nextQueue)
      } else {
        url.searchParams.delete('queue')
      }
      window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`)
    } catch {
      // Ignore synthetic URL errors in isolated DOM environments
    }
  }, [])

  const handleTodoCardClick = useCallback(
    (event: MouseEvent<HTMLAnchorElement>, key: TodoCategoryKey) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
        return
      }
      event.preventDefault()
      setActiveQueue(key)
      syncQueueQueryParam(key)
      void loadQueueSlice(key)
    },
    [loadQueueSlice, syncQueueQueryParam],
  )

  const handleCloseQueue = useCallback(() => {
    setActiveQueue(null)
    syncQueueQueryParam(null)
  }, [syncQueueQueryParam])

  const loadSummarySnapshot = useCallback(async (signal?: AbortSignal): Promise<HomeSummarySnapshot> => {
    try {
      const res = await fetch(HOME_SUMMARY_ENDPOINT, {
        method: 'GET',
        cache: 'no-store',
        mode: 'same-origin',
        redirect: 'error',
        headers: { accept: 'application/json' },
        signal,
      })

      if (res.status === 404 || res.status === 501) {
        return await fetchAggregatedFallbackSnapshot(signal)
      }

      const payload = await safeReadJson(res)
      const resolved = resolveSummaryFromHttp(res.status, payload)
      if (resolved.overallStatus === 'failed') {
        return preserveReadyMetricsOnFailure(snapshotRef.current, resolved)
      }
      return resolved
    } catch {
      const failed = resolveSummaryFromHttp(500, null)
      return preserveReadyMetricsOnFailure(snapshotRef.current, failed)
    }
  }, [])

  useEffect(() => {
    if (!autoFetch) return
    const controller = new AbortController()
    if (initialSnapshot === null) {
      setIsInitialLoading(true)
    }

    void loadSummarySnapshot(controller.signal).then((next) => {
      if (!controller.signal.aborted && mountedRef.current) {
        setSnapshot(next)
        setIsInitialLoading(false)
      }
    })

    return () => {
      controller.abort()
    }
  }, [autoFetch, initialSnapshot, loadSummarySnapshot])

  useEffect(() => {
    if (!initialQueue) return
    if (queueSlicesRef.current[initialQueue]) return
    void loadQueueSlice(initialQueue)
  }, [initialQueue, loadQueueSlice])

  const handleRefreshSummary = useCallback(async () => {
    if (!acquireLock('summary')) return
    try {
      const next = await loadSummarySnapshot()
      if (mountedRef.current) {
        setSnapshot(next)
      }
      if (activeQueue) {
        await loadQueueSlice(activeQueue, true)
      }
    } finally {
      releaseLock('summary')
    }
  }, [acquireLock, activeQueue, loadQueueSlice, loadSummarySnapshot, releaseLock])

  const handleRetryCard = useCallback(
    async (metricKey: SummaryMetricKey) => {
      if (!acquireLock(metricKey)) return
      try {
        const current = snapshotRef.current
        if (current.source === 'fallback') {
          const todoDesc: TodoCategoryDescriptor | undefined = HOME_TODO_DESCRIPTORS.find((item) => item.key === metricKey)
          if (todoDesc) {
            const { status, payload } = await fetchFallbackEndpoint(todoDesc.fallbackEndpoint)
            const updatedCell = resolveFallbackTodoFromHttp(todoDesc, status, payload)
            if (mountedRef.current) {
              setSnapshot((prev) => {
                const nextTodos = { ...prev.todos, [todoDesc.key]: updatedCell }
                return {
                  ...prev,
                  todos: nextTodos,
                  overallStatus: computeOverallStatus(nextTodos, prev.stats),
                }
              })
            }
            return
          }

          const statDesc: SevenDayStatDescriptor | undefined = HOME_STAT_DESCRIPTORS.find((item) => item.key === metricKey)
          if (statDesc) {
            const { status, payload } = await fetchFallbackEndpoint(statDesc.fallbackEndpoint)
            const updatedStat = resolveFallbackStatFromHttp(statDesc, status, payload)
            if (mountedRef.current) {
              setSnapshot((prev) => {
                const nextStats = { ...prev.stats, [statDesc.key]: updatedStat }
                return {
                  ...prev,
                  stats: nextStats,
                  overallStatus: computeOverallStatus(prev.todos, nextStats),
                }
              })
            }
            return
          }
        }

        const refreshed = await loadSummarySnapshot()
        if (mountedRef.current) {
          setSnapshot(refreshed)
        }
      } finally {
        releaseLock(metricKey)
      }
    },
    [acquireLock, loadSummarySnapshot, releaseLock],
  )

  if (isInitialLoading) {
    return (
      <section data-summary-state="loading" aria-busy="true" aria-label={copy.loading.ariaLabel} className="w-full min-w-0 space-y-6 overflow-x-clip">
        <p role="status" className="type-caption text-ink-muted">
          {copy.loading.hint}
        </p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4 md:gap-4">
          {HOME_STAT_DESCRIPTORS.map((stat) => (
            <SkeletonCard key={stat.key} lines={3} label={copy.loading.ariaLabel} className="min-w-0 motion-reduce:animate-none" />
          ))}
        </div>
        <div className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
          <SkeletonLine className="h-5 w-44 max-w-full motion-reduce:animate-none" />
          {HOME_TODO_DESCRIPTORS.map((todo) => (
            <SkeletonLine key={todo.key} className="h-11 w-full rounded-[var(--radius-control)] motion-reduce:animate-none" />
          ))}
        </div>
      </section>
    )
  }

  const formattedUpdatedAt = formatSummaryTimestamp(snapshot.updatedAtIso, locale)
  const isSummaryBusy = retryingKeys.has('summary')
  const safeWorkspaceRef = redactRawUuids(workspaceScope.workspaceShortRef, 'WS')
  const safeSnapshotRef = snapshot.snapshotShortRef ? redactRawUuids(snapshot.snapshotShortRef, 'SUM') : null
  const safeSummaryErrRef = snapshot.summaryErrorRef ? redactRawUuids(snapshot.summaryErrorRef, 'REF') : null
  const activeQueueSlice = activeQueue ? (queueSlices[activeQueue] ?? { status: 'loading' }) : null

  return (
    <div data-workbench="home-summary" data-overall-status={snapshot.overallStatus} className="w-full min-w-0 space-y-6 overflow-x-clip">
      {/* 工作区状态栏与手动刷新按钮 */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border border-line bg-surface px-4 py-3 shadow-[var(--shadow-card)]">
        <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-ink-muted">
          <span className="inline-flex items-center gap-1.5 font-medium text-ink">
            <span>{copy.toolbar.workspaceLabel}:</span>
            <span className="font-mono">{safeWorkspaceRef}</span>
          </span>
          <span className="rounded-full bg-surface-muted px-2.5 py-0.5 font-medium text-ink-muted">
            {snapshot.source === 'fallback' ? copy.toolbar.sourceFallback : copy.toolbar.sourceSummary}
          </span>
          {safeSnapshotRef ? (
            <span className="inline-flex items-center gap-1">
              <span>{copy.toolbar.snapshotLabel}:</span>
              <span className="font-mono">{safeSnapshotRef}</span>
            </span>
          ) : null}
          {formattedUpdatedAt ? (
            <span className="inline-flex items-center gap-1">
              <span>{copy.toolbar.updatedAtLabel}:</span>
              <span className="tabular-nums">{formattedUpdatedAt}</span>
            </span>
          ) : null}
        </div>

        <Button
          type="button"
          variant="outline"
          size="sm"
          data-action="refresh-summary"
          disabled={isSummaryBusy}
          aria-busy={isSummaryBusy ? 'true' : undefined}
          onClick={() => void handleRefreshSummary()}
          className="ui-press-outline min-h-11"
        >
          {isSummaryBusy ? copy.toolbar.refreshing : copy.toolbar.refresh}
        </Button>
      </div>

      {/* 汇总级错误提示卡（500 / 401 / 403），不中断下方已就绪卡片与待办直达入口 */}
      {snapshot.overallStatus === 'failed' || snapshot.overallStatus === 'unauthenticated' || snapshot.overallStatus === 'forbidden' ? (
        <div
          role="alert"
          data-summary-alert={snapshot.overallStatus}
          className="space-y-4 rounded-[var(--radius-card)] border border-danger/30 bg-surface p-5 shadow-[var(--shadow-card)]"
        >
          <div className="flex items-start gap-3">
            <span aria-hidden="true" className="inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-danger-soft text-danger">
              <Icon name="alertTriangle" size={20} />
            </span>
            <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
              <p className="type-caption font-medium text-danger">{copy.errors.summaryBadge}</p>
              <h2 className="type-h3 font-semibold text-ink">
                {snapshot.overallStatus === 'unauthenticated'
                  ? copy.errors.unauthenticatedTitle
                  : snapshot.overallStatus === 'forbidden'
                    ? copy.errors.forbiddenTitle
                    : copy.errors.summaryFailedTitle}
              </h2>
              <p className="type-body text-ink-muted">
                {snapshot.overallStatus === 'unauthenticated'
                  ? copy.errors.unauthenticatedDesc
                  : snapshot.overallStatus === 'forbidden'
                    ? copy.errors.forbiddenDesc
                    : copy.errors.summaryFailedDesc}
              </p>
              {safeSummaryErrRef ? (
                <p className="type-caption font-mono text-ink-subtle">
                  {copy.errors.referenceLabel}: {safeSummaryErrRef}
                </p>
              ) : null}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 border-t border-line pt-3">
            <Button
              type="button"
              variant="default"
              data-retry-target="summary"
              disabled={isSummaryBusy}
              aria-busy={isSummaryBusy ? 'true' : undefined}
              onClick={() => void handleRefreshSummary()}
              className="ui-press-primary min-h-11"
            >
              {isSummaryBusy ? copy.errors.retrying : copy.errors.retrySummary}
            </Button>
          </div>
        </div>
      ) : null}

      {/* 五类实时待办计数与带筛选参数直达列表 */}
      <section aria-labelledby="home-summary-todos-heading" data-section="todos" className="space-y-3">
        <div className="space-y-1">
          <h2 id="home-summary-todos-heading" className="type-h2 text-ink">
            {copy.todos.heading}
          </h2>
          <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.todos.description}</p>
        </div>

        <ul className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {HOME_TODO_DESCRIPTORS.map((desc) => {
            const cell = snapshot.todos[desc.key]
            const itemCopy = copy.todos.items[desc.key]
            const isCardRetrying = retryingKeys.has(desc.key)
            const isActiveQueue = activeQueue === desc.key

            if (cell.status === 'error') {
              const safeCardErr = cell.errorRef ? redactRawUuids(cell.errorRef, 'REF') : null
              return (
                <li
                  key={desc.key}
                  data-todo-card={desc.key}
                  data-todo-status="error"
                  className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-danger/30 bg-surface p-4 shadow-[var(--shadow-card)]"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-3">
                      <span
                        aria-hidden="true"
                        className="flex size-9 shrink-0 items-center justify-center rounded-[var(--radius-control)] bg-danger-soft text-danger"
                      >
                        <TodoLeadingIcon icon={desc.icon} />
                      </span>
                      <span className="type-body-strong text-ink [overflow-wrap:anywhere]">{itemCopy.title}</span>
                    </div>

                    <Link
                      href={desc.href}
                      data-todo-link={desc.key}
                      aria-current={isActiveQueue ? 'true' : undefined}
                      onClick={(event) => handleTodoCardClick(event, desc.key)}
                      className="ui-interactive inline-flex min-h-11 items-center gap-1 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-xs font-medium text-ink hover:bg-surface-hover"
                    >
                      <span>{copy.states.openFilteredList}</span>
                      <Icon name="chevronRight" size={14} className="shrink-0 text-ink-subtle" />
                    </Link>
                  </div>

                  <div
                    role="alert"
                    data-card-alert={desc.key}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] bg-danger-soft p-3"
                  >
                    <div className="min-w-0 flex-1 space-y-0.5 [overflow-wrap:anywhere]">
                      <p className="type-caption font-medium text-danger">{copy.errors.cardLoadFailed}</p>
                      {safeCardErr ? (
                        <p className="type-caption font-mono text-ink-muted">
                          {copy.errors.referenceLabel}: {safeCardErr}
                        </p>
                      ) : null}
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      data-retry-target={desc.key}
                      disabled={isCardRetrying || isSummaryBusy}
                      aria-busy={isCardRetrying ? 'true' : undefined}
                      onClick={() => void handleRetryCard(desc.key)}
                      className="ui-press-outline min-h-11"
                    >
                      {isCardRetrying ? copy.errors.retrying : copy.errors.retryCard}
                    </Button>
                  </div>
                </li>
              )
            }

            const displayValue = formatMetricDisplay(cell, locale, copy.states.unconnected)

            return (
              <li key={desc.key} data-todo-card={desc.key} data-todo-status={cell.status} className="min-w-0">
                <Link
                  href={desc.href}
                  data-todo-link={desc.key}
                  aria-current={isActiveQueue ? 'true' : undefined}
                  onClick={(event) => handleTodoCardClick(event, desc.key)}
                  className={`ui-interactive flex min-h-11 h-full w-full min-w-0 items-center justify-between gap-3 rounded-[var(--radius-card)] border bg-surface p-4 shadow-[var(--shadow-card)] hover:border-line-strong hover:bg-surface-hover ${
                    isActiveQueue ? 'border-brand ring-1 ring-brand/30' : 'border-line'
                  }`}
                >
                  <div className="flex min-w-0 flex-1 items-start gap-3">
                    <span
                      aria-hidden="true"
                      className="flex size-9 shrink-0 items-center justify-center rounded-[var(--radius-control)] bg-brand-soft text-brand"
                    >
                      <TodoLeadingIcon icon={desc.icon} />
                    </span>
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <p className="type-body-strong text-ink [overflow-wrap:anywhere]">{itemCopy.title}</p>
                      <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{itemCopy.hint}</p>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    <span
                      data-todo-count={desc.key}
                      data-metric-status={cell.status}
                      className={
                        cell.status === 'ready'
                          ? 'inline-flex min-w-9 items-center justify-center rounded-full bg-brand-soft px-3 py-1 text-base font-semibold tabular-nums text-brand'
                          : 'inline-flex items-center justify-center rounded-full bg-surface-muted px-2.5 py-1 text-xs font-medium text-ink-muted'
                      }
                    >
                      {displayValue}
                    </span>
                    <Icon name="chevronRight" size={16} className="shrink-0 text-ink-subtle" />
                  </div>
                </Link>
              </li>
            )
          })}
        </ul>
      </section>

      {activeQueue && activeQueueSlice ? (
        <section
          id="home-summary-filtered-queue"
          aria-labelledby="home-summary-filtered-queue-heading"
          data-section="filtered-queue"
          data-active-queue={activeQueue}
          className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:p-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-3">
            <div className="min-w-0 space-y-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <h3 id="home-summary-filtered-queue-heading" className="type-h3 font-semibold text-ink">
                  {copy.todos.items[activeQueue].title}
                </h3>
                {activeQueueSlice.status === 'ready' ? (
                  <span
                    data-filtered-queue-count={activeQueue}
                    className="rounded-full bg-brand-soft px-2.5 py-0.5 text-xs font-medium tabular-nums text-brand"
                  >
                    {activeQueueSlice.items.length} {copy.queuePanel.countSuffix}
                  </span>
                ) : null}
              </div>
              <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.todos.items[activeQueue].hint}</p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Link
                href={HOME_TODO_WORKSPACE_DESTINATIONS[activeQueue]}
                data-queue-module-link={activeQueue}
                className="ui-interactive inline-flex min-h-11 items-center gap-1.5 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-xs font-medium text-ink hover:bg-surface-hover"
              >
                <span>{copy.queuePanel.openModule}</span>
                <Icon name="chevronRight" size={14} className="shrink-0 text-ink-subtle" />
              </Link>
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-action="close-filtered-queue"
                onClick={handleCloseQueue}
                className="ui-press-outline min-h-11"
              >
                {copy.queuePanel.close}
              </Button>
            </div>
          </div>

          {activeQueueSlice.status === 'loading' ? (
            <p role="status" className="type-body text-ink-muted">
              {copy.queuePanel.loading}
            </p>
          ) : activeQueueSlice.status === 'unconnected' ? (
            <p className="type-body text-ink-muted">{copy.queuePanel.unconnected}</p>
          ) : activeQueueSlice.status === 'error' ? (
            <p role="alert" className="type-body text-danger">
              {copy.queuePanel.error}
            </p>
          ) : activeQueueSlice.items.length === 0 ? (
            <p className="type-body text-ink-muted">{copy.queuePanel.empty}</p>
          ) : (
            <ul data-filtered-queue-list={activeQueue} className="divide-y divide-line">
              {activeQueueSlice.items.map((item) => {
                const safeRef = redactRawUuids(item.refCode, 'REF')
                const safeTitle = redactRawUuids(item.title, 'REF')
                const safeSubtitle = redactRawUuids(item.subtitle, 'REF')
                const safeMeta = item.meta ? redactRawUuids(item.meta, 'REF') : null
                return (
                  <li key={safeRef} data-filtered-queue-item={safeRef} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-1 last:pb-1">
                    <div className="min-w-0 flex-1 space-y-0.5 [overflow-wrap:anywhere]">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded bg-surface-muted px-2 py-0.5 font-mono text-xs text-ink-muted">{safeRef}</span>
                        <span className="type-body-strong text-ink">{safeTitle}</span>
                      </div>
                      <p className="type-caption text-ink-muted">{safeSubtitle}</p>
                      {safeMeta ? <p className="type-caption font-mono text-ink-subtle">{safeMeta}</p> : null}
                    </div>
                    <Link
                      href={item.actionHref}
                      data-filtered-queue-open={safeRef}
                      className="ui-interactive inline-flex min-h-11 shrink-0 items-center gap-1 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-xs font-medium text-ink hover:bg-surface-hover"
                    >
                      <span>{copy.states.openFilteredList}</span>
                      <Icon name="chevronRight" size={14} className="shrink-0 text-ink-subtle" />
                    </Link>
                  </li>
                )
              })}
            </ul>
          )}
        </section>
      ) : null}

      {/* 四张近 7 天经营统计卡 */}
      <section aria-labelledby="home-summary-stats-heading" data-section="seven-day-stats" className="space-y-3">
        <div className="space-y-1">
          <h2 id="home-summary-stats-heading" className="type-h2 text-ink">
            {copy.stats.heading}
          </h2>
          <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.stats.description}</p>
        </div>

        <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4 md:gap-4">
          {HOME_STAT_DESCRIPTORS.map((desc) => {
            const cell = snapshot.stats[desc.key]
            const statCopy = copy.stats.items[desc.key]
            const isStatRetrying = retryingKeys.has(desc.key)

            return (
              <li
                key={desc.key}
                data-stat-card={desc.key}
                data-stat-status={cell.status}
                className={`flex min-w-0 flex-col justify-between rounded-[var(--radius-card)] border bg-surface p-5 shadow-[var(--shadow-card)] ${
                  cell.status === 'error' ? 'border-danger/30' : 'border-line'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <span className="type-body-strong text-ink-muted [overflow-wrap:anywhere]">{statCopy.title}</span>
                  <span
                    aria-hidden="true"
                    className={`flex size-8 shrink-0 items-center justify-center rounded-[var(--radius-control)] ${
                      cell.status === 'error' ? 'bg-danger-soft text-danger' : 'bg-brand-soft text-brand'
                    }`}
                  >
                    <NavIcon name={desc.icon} className="size-4" />
                  </span>
                </div>

                {cell.status === 'error' ? (
                  <div role="alert" data-card-alert={desc.key} className="mt-4 space-y-3 rounded-[var(--radius-control)] bg-danger-soft p-3">
                    <p className="type-caption font-medium text-danger [overflow-wrap:anywhere]">{copy.errors.cardLoadFailed}</p>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      data-retry-target={desc.key}
                      disabled={isStatRetrying || isSummaryBusy}
                      aria-busy={isStatRetrying ? 'true' : undefined}
                      onClick={() => void handleRetryCard(desc.key)}
                      className="ui-press-outline min-h-11 w-full"
                    >
                      {isStatRetrying ? copy.errors.retrying : copy.errors.retryCard}
                    </Button>
                  </div>
                ) : (
                  <div className="mt-4 space-y-2">
                    <div>
                      <span
                        data-stat-value={desc.key}
                        data-metric-status={cell.status}
                        className={
                          cell.status === 'ready'
                            ? 'type-metric text-ink'
                            : 'inline-flex items-center rounded-full bg-surface-muted px-3 py-1 text-sm font-medium text-ink-muted'
                        }
                      >
                        {formatMetricDisplay(cell, locale, copy.states.unconnected)}
                      </span>
                    </div>
                    <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                      {cell.status === 'ready' ? statCopy.readyHint : statCopy.unconnectedHint}
                    </p>
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      </section>
    </div>
  )
}

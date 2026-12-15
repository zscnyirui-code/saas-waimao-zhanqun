'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { ReplyTemplateInspector } from './reply-template-inspector'
import { ReplyTemplatesFilterBar } from './reply-templates-filter-bar'
import {
  filterReplyTemplates,
  parseReplyTemplateBatch,
  type RawReplyTemplateItem,
  resolvePurposeBadgeTone,
  summarizeTemplateInventory,
  type TemplateFilterCriteria,
  type TemplatePurpose,
  toCatalogRecords,
} from './reply-templates-model'
import en from './workbench-messages.en.json'
import zhCN from './workbench-messages.zh-CN.json'

export interface ReplyTemplatesWorkbenchProps {
  readonly locale: 'zh-CN' | 'en'
}

type InventoryPhase = 'loading' | 'loadingMore' | 'ready' | 'login' | 'forbidden' | 'failed'

interface InventoryState {
  readonly phase: InventoryPhase
  readonly items: readonly RawReplyTemplateItem[]
  readonly nextCursor: string | null
}

const ENDPOINT = '/api/replies/templates'
const INITIAL_FILTERS: TemplateFilterCriteria = {
  purpose: 'ALL',
  language: 'ALL',
  keyword: '',
}

const INITIAL_INVENTORY: InventoryState = {
  phase: 'loading',
  items: [],
  nextCursor: null,
}

export function ReplyTemplatesWorkbench({ locale }: ReplyTemplatesWorkbenchProps) {
  const copy = locale === 'en' ? en : zhCN
  const [inventory, setInventory] = useState<InventoryState>(INITIAL_INVENTORY)
  const [criteria, setCriteria] = useState<TemplateFilterCriteria>(INITIAL_FILTERS)
  const [selectedId, setSelectedId] = useState<string | null>(null)

  const mountedRef = useRef(true)
  const bootstrappedRef = useRef(false)
  const pendingControllerRef = useRef<AbortController | null>(null)

  const executeRead = useCallback(async (afterCursor: string | null, baseItems: readonly RawReplyTemplateItem[]) => {
    if (pendingControllerRef.current) return

    const controller = new AbortController()
    const { signal } = controller
    pendingControllerRef.current = controller

    setInventory((prev) => ({
      ...prev,
      phase: afterCursor ? 'loadingMore' : 'loading',
    }))

    function commit(nextState: InventoryState, clearSelection: boolean) {
      if (!mountedRef.current || signal.aborted) return
      pendingControllerRef.current = null
      if (clearSelection) {
        setSelectedId(null)
      }
      setInventory(nextState)
    }

    const timeoutId = window.setTimeout(() => {
      commit({ phase: 'failed', items: [], nextCursor: null }, true)
      controller.abort()
    }, 30_000)
    signal.addEventListener('abort', () => window.clearTimeout(timeoutId), { once: true })

    try {
      const url = afterCursor ? `${ENDPOINT}?after=${encodeURIComponent(afterCursor)}` : ENDPOINT
      const response = await fetch(url, {
        method: 'GET',
        mode: 'same-origin',
        cache: 'no-store',
        redirect: 'error',
        signal,
      })
      if (!mountedRef.current || signal.aborted) return

      if (response.status === 401) {
        commit({ phase: 'login', items: [], nextCursor: null }, true)
        return
      }
      if (response.status === 403) {
        commit({ phase: 'forbidden', items: [], nextCursor: null }, true)
        return
      }
      if (response.status !== 200) {
        commit({ phase: 'failed', items: [], nextCursor: null }, true)
        return
      }

      const payload = (await response.json()) as unknown
      if (!mountedRef.current || signal.aborted) return

      const parsedPage = parseReplyTemplateBatch(payload, afterCursor)
      if (!parsedPage) {
        commit({ phase: 'failed', items: [], nextCursor: null }, true)
        return
      }

      const combined = [...baseItems, ...parsedPage.items]
      commit(
        {
          phase: 'ready',
          items: combined,
          nextCursor: parsedPage.nextCursor,
        },
        combined.length === 0,
      )
    } catch {
      commit({ phase: 'failed', items: [], nextCursor: null }, true)
    } finally {
      window.clearTimeout(timeoutId)
    }
  }, [])

  useEffect(() => {
    mountedRef.current = true
    if (!bootstrappedRef.current) {
      bootstrappedRef.current = true
      void executeRead(null, [])
    }
    return () => {
      mountedRef.current = false
      queueMicrotask(() => {
        if (!mountedRef.current) {
          pendingControllerRef.current?.abort()
          pendingControllerRef.current = null
        }
      })
    }
  }, [executeRead])

  const catalogRecords = useMemo(() => toCatalogRecords(inventory.items), [inventory.items])
  const stats = useMemo(() => summarizeTemplateInventory(catalogRecords), [catalogRecords])
  const filteredRecords = useMemo(() => filterReplyTemplates(catalogRecords, criteria), [catalogRecords, criteria])

  const activeSelected = useMemo(() => {
    if (filteredRecords.length === 0) return null
    if (selectedId) {
      const found = filteredRecords.find((record) => record.id === selectedId)
      if (found) return found
    }
    return filteredRecords[0] ?? null
  }, [filteredRecords, selectedId])

  const isBusy = inventory.phase === 'loading' || inventory.phase === 'loadingMore'
  const isErrorState = inventory.phase === 'login' || inventory.phase === 'forbidden' || inventory.phase === 'failed'

  const handleResetFilters = () => {
    setCriteria(INITIAL_FILTERS)
  }

  const handleRefreshFromFirstPage = () => {
    void executeRead(null, [])
  }

  const handleLoadMore = () => {
    if (!inventory.nextCursor || isBusy) return
    void executeRead(inventory.nextCursor, inventory.items)
  }

  return (
    <div data-templates-workbench="root" className="space-y-6">
      {/* 汇总指标栏 */}
      <section aria-label={copy.pageTitle} className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
          <p className="type-caption text-ink-muted">{copy.stats.loadedTotal}</p>
          <p className="mt-1 type-metric text-ink">{stats.totalLoaded}</p>
        </div>
        <div className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
          <p className="type-caption text-ink-muted">{copy.stats.visibleMatches}</p>
          <p className="mt-1 type-metric text-ink">{filteredRecords.length}</p>
        </div>
        <div className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
          <p className="type-caption text-ink-muted">{copy.stats.languagesCount}</p>
          <p className="mt-1 type-metric text-ink">{stats.byLanguage.length}</p>
        </div>
        <div className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
          <p className="type-caption text-ink-muted">{copy.stats.paginationStatus}</p>
          <p className="mt-2 type-body-strong text-ink">{inventory.nextCursor ? copy.stats.moreAvailable : copy.stats.allLoaded}</p>
        </div>
      </section>

      {/* 用途、语种与标题检索栏 */}
      <ReplyTemplatesFilterBar
        copy={copy}
        criteria={criteria}
        stats={stats}
        disabled={isBusy || isErrorState}
        onKeywordChange={(keyword) => setCriteria((prev) => ({ ...prev, keyword }))}
        onLanguageChange={(language) => setCriteria((prev) => ({ ...prev, language }))}
        onPurposeChange={(purpose: 'ALL' | TemplatePurpose) => setCriteria((prev) => ({ ...prev, purpose }))}
        onResetFilters={handleResetFilters}
      />

      {/* 状态播报与异常恢复区 */}
      <div role="status" className="sr-only">
        {inventory.phase === 'loading' ? copy.list.loading : null}
        {inventory.phase === 'loadingMore' ? copy.list.loadingMore : null}
        {inventory.phase === 'ready' ? `${copy.stats.loadedTotal}: ${stats.totalLoaded}` : null}
      </div>

      {inventory.phase === 'login' ? (
        <div role="alert" className="space-y-3 rounded-[var(--radius-card)] border border-warn/30 bg-surface p-5 shadow-[var(--shadow-card)]">
          <div className="flex items-start gap-3">
            <span aria-hidden="true" className="inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-warn-soft text-warn">
              <Icon name="alertTriangle" size={18} />
            </span>
            <div className="min-w-0 flex-1 space-y-1">
              <h2 className="type-h3 text-ink">{copy.alerts.loginTitle}</h2>
              <p className="type-body text-ink-muted">{copy.alerts.loginDescription}</p>
            </div>
          </div>
          <div>
            <Button asChild variant="outline" className="ui-press-outline min-h-11">
              <a href="/login" data-templates-action="sign-in" className="min-h-11">
                {copy.alerts.signInAction}
              </a>
            </Button>
          </div>
        </div>
      ) : null}

      {inventory.phase === 'forbidden' ? (
        <div role="alert" className="space-y-2 rounded-[var(--radius-card)] border border-danger/30 bg-surface p-5 shadow-[var(--shadow-card)]">
          <div className="flex items-start gap-3">
            <span aria-hidden="true" className="inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-danger-soft text-danger">
              <Icon name="alertTriangle" size={18} />
            </span>
            <div className="min-w-0 flex-1 space-y-1">
              <h2 className="type-h3 text-ink">{copy.alerts.forbiddenTitle}</h2>
              <p className="type-body text-ink-muted">{copy.alerts.forbiddenDescription}</p>
            </div>
          </div>
        </div>
      ) : null}

      {inventory.phase === 'failed' ? (
        <div role="alert" className="space-y-3 rounded-[var(--radius-card)] border border-danger/30 bg-surface p-5 shadow-[var(--shadow-card)]">
          <div className="flex items-start gap-3">
            <span aria-hidden="true" className="inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-danger-soft text-danger">
              <Icon name="alertTriangle" size={18} />
            </span>
            <div className="min-w-0 flex-1 space-y-1">
              <h2 className="type-h3 text-ink">{copy.alerts.failedTitle}</h2>
              <p className="type-body text-ink-muted">{copy.alerts.failedDescription}</p>
            </div>
          </div>
          <div>
            <Button type="button" variant="outline" data-templates-action="retry" onClick={handleRefreshFromFirstPage} className="ui-press-outline min-h-11">
              {copy.alerts.retryAction}
            </Button>
          </div>
        </div>
      ) : null}

      {/* 主工作区：左侧分页目录列表 + 右侧元数据摘要与询盘回跳 */}
      {!isErrorState ? (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)] lg:items-start">
          <section
            aria-label={copy.list.heading}
            className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
          >
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-3">
              <h2 className="type-h3 text-ink">{copy.list.heading}</h2>
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-templates-action="refresh"
                disabled={isBusy}
                onClick={handleRefreshFromFirstPage}
                className="ui-press-outline min-h-11"
              >
                {copy.list.refresh}
              </Button>
            </div>

            {inventory.phase === 'loading' && catalogRecords.length === 0 ? (
              <div className="py-8 text-center">
                <p className="type-body text-ink-muted">{copy.list.loading}</p>
              </div>
            ) : catalogRecords.length === 0 ? (
              <div className="space-y-2 py-8 text-center">
                <p className="type-h3 text-ink">{copy.list.emptyTitle}</p>
                <p className="mx-auto max-w-md type-body text-ink-muted">{copy.list.emptyDescription}</p>
              </div>
            ) : filteredRecords.length === 0 ? (
              <div className="space-y-3 py-8 text-center">
                <p className="type-h3 text-ink">{copy.list.filteredEmptyTitle}</p>
                <p className="mx-auto max-w-md type-body text-ink-muted">{copy.list.filteredEmptyDescription}</p>
                <div>
                  <Button
                    type="button"
                    variant="outline"
                    data-templates-action="reset-filters"
                    onClick={handleResetFilters}
                    className="ui-press-outline min-h-11"
                  >
                    {copy.filters.resetFilters}
                  </Button>
                </div>
              </div>
            ) : (
              <ul aria-label={copy.list.heading} className="divide-y divide-line">
                {filteredRecords.map((record) => {
                  const isSelected = activeSelected?.id === record.id
                  return (
                    <li key={record.id} className="py-1.5 first:pt-0 last:pb-0">
                      <button
                        type="button"
                        data-template-select={String(record.ordinal)}
                        aria-pressed={isSelected}
                        onClick={() => setSelectedId(record.id)}
                        className={`ui-interactive flex min-h-11 w-full items-start justify-between gap-3 rounded-[var(--radius-control)] border px-3.5 py-3 text-left ${
                          isSelected ? 'border-brand bg-brand-soft/50 text-ink' : 'border-transparent bg-surface text-ink hover:bg-surface-hover'
                        }`}
                      >
                        <div className="min-w-0 flex-1 space-y-1.5 [overflow-wrap:anywhere]">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono type-caption tabular-nums text-ink-subtle">{record.catalogCode}</span>
                            <span className="type-body-strong text-ink">
                              <bdi dir="auto" translate="no" className="whitespace-pre-wrap">
                                {record.name}
                              </bdi>
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={`inline-flex items-center rounded-[var(--radius-pill)] px-2.5 py-0.5 type-caption font-medium ${resolvePurposeBadgeTone(record.purpose)}`}
                            >
                              {copy.purposes[record.purpose]}
                            </span>
                            <span className="inline-flex items-center rounded-[var(--radius-pill)] bg-surface-muted px-2.5 py-0.5 font-mono type-caption text-ink-muted">
                              <bdi translate="no">{record.language}</bdi>
                            </span>
                          </div>
                        </div>

                        <span aria-hidden="true" className="mt-1 shrink-0 text-ink-subtle">
                          <Icon name={isSelected ? 'check' : 'chevronRight'} size={16} />
                        </span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}

            {inventory.nextCursor ? (
              <div className="border-t border-line pt-4">
                <Button
                  type="button"
                  variant="outline"
                  data-templates-action="load-more"
                  aria-disabled={isBusy || undefined}
                  onClick={isBusy ? undefined : handleLoadMore}
                  className="ui-press-outline min-h-11 w-full sm:w-auto"
                >
                  {inventory.phase === 'loadingMore' ? copy.list.loadingMore : copy.list.loadMore}
                </Button>
              </div>
            ) : null}
          </section>

          <ReplyTemplateInspector copy={copy} selected={activeSelected} />
        </div>
      ) : null}
    </div>
  )
}

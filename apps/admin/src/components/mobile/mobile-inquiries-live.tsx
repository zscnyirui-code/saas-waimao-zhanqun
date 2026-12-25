'use client'

import Link from 'next/link'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import en from './mobile-inquiries-messages.en.json'
import zhCN from './mobile-inquiries-messages.zh-CN.json'
import type { MobileViewState } from './view-state'

export type MobileInquiryTab = 'all' | 'new' | 'active' | 'mine'

export interface MobileInquiryListItem {
  readonly id: string
  readonly buyerName: string | null
  readonly buyerCompany: string | null
  readonly buyerCountry: string | null
  readonly buyerEmail: string | null
  readonly buyerPhone: string | null
  readonly channel: string
  readonly status: string
  readonly assigneeId: string | null
  readonly isMine: boolean
  readonly messagePreview: string
  readonly receivedAtIso: string
  readonly piiRedacted: boolean
}

export interface MobileInquiriesLiveProps {
  locale: string
  initialState?: MobileViewState
  pageSize?: number
  autoLoad?: boolean
}

const TAB_KEYS: readonly MobileInquiryTab[] = ['all', 'new', 'active', 'mine']

function filterItemsByTab(items: readonly MobileInquiryListItem[], tab: MobileInquiryTab): readonly MobileInquiryListItem[] {
  if (tab === 'all') return items
  if (tab === 'new') return items.filter((item) => item.status === 'NEW')
  if (tab === 'mine') return items.filter((item) => item.isMine)
  return items.filter((item) => item.status === 'IN_PROGRESS' || item.status === 'QUOTED' || item.status === 'NEGOTIATING')
}

function formatTimestamp(iso: string): string {
  return iso.length >= 16 ? iso.slice(0, 16).replace('T', ' ') : iso
}

function isListItem(raw: unknown): raw is MobileInquiryListItem {
  if (!raw || typeof raw !== 'object') return false
  const r = raw as Record<string, unknown>
  return typeof r.id === 'string' && typeof r.status === 'string' && typeof r.channel === 'string' && typeof r.receivedAtIso === 'string'
}

/**
 * 手机端 M02 真实询盘列表（UI-MB-02）：
 * - 默认 autoLoad=false 以兼容既有 /inquiries 零预读锁测，点击「读取询盘 / 刷新」调用真实 GET /api/merchant/inquiries
 * - 保留四类筛选 Tab、加载/空/出错三态与分页，失败或 403 绝不伪造 0 条
 * - 每条询盘卡片跳转 /inquiries/[id]，全部控件 >= 44px 触控目标且走 Tokens v2
 */
export function MobileInquiriesLive({ locale, initialState = 'empty', pageSize = 10, autoLoad = false }: MobileInquiriesLiveProps) {
  const copy = (locale === 'en' ? en : zhCN).list
  const [activeTab, setActiveTab] = useState<MobileInquiryTab>('all')
  const [statusFilter, setStatusFilter] = useState('')
  const [canExport, setCanExport] = useState(false)
  const [viewState, setViewState] = useState<MobileViewState | 'loaded'>(initialState)
  const [items, setItems] = useState<readonly MobileInquiryListItem[] | null>(null)
  const [errorKind, setErrorKind] = useState<'generic' | 'forbidden'>('generic')
  const [page, setPage] = useState(1)
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [moreState, setMoreState] = useState<'idle' | 'loading' | 'failed'>('idle')
  const [moreCount, setMoreCount] = useState(0)
  const firstNewRef = useRef<string | null>(null)
  const listRef = useRef<HTMLUListElement>(null)
  const reqSeqRef = useRef(0)
  const abortRef = useRef<AbortController | null>(null)

  useEffect(() => {
    setViewState(initialState)
  }, [initialState])

  // with `after`, adds the next rows of the chosen status; otherwise starts the list again
  const loadInquiries = useCallback(async (status = '', after: string | null = null, pageAfter = 1) => {
    reqSeqRef.current += 1
    const seq = reqSeqRef.current
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller

    const fail = (kind: 'generic' | 'forbidden') => {
      // further rows that fail leave the shown ones in place
      if (after && kind === 'generic') {
        setMoreState('failed')
        return
      }
      setItems(null)
      setErrorKind(kind)
      setViewState('error')
    }

    setMoreState(after ? 'loading' : 'idle')
    setMoreCount(0)
    if (!after) {
      setViewState('loading')
      setNextCursor(null)
    }
    setErrorKind('generic')

    try {
      const query = new URLSearchParams({ ...(status ? { status } : {}), ...(after ? { after } : {}) }).toString()
      const res = await fetch(`/api/merchant/inquiries${query ? `?${query}` : ''}`, {
        method: 'GET',
        mode: 'same-origin',
        cache: 'no-store',
        signal: controller.signal,
      })
      if (seq !== reqSeqRef.current) return
      if (!res.ok) {
        fail(res.status === 403 ? 'forbidden' : 'generic')
        return
      }
      const data = (await res.json()) as { items?: unknown; canExport?: unknown; nextCursor?: unknown }
      if (seq !== reqSeqRef.current) return
      if (!Array.isArray(data?.items)) {
        fail('generic')
        return
      }
      const valid = data.items.filter(isListItem)
      setNextCursor(typeof data.nextCursor === 'string' ? data.nextCursor : null)
      setCanExport(data.canExport === true)
      if (after) {
        setItems((shown) => [...(shown ?? []), ...valid])
        setMoreState('idle')
        setMoreCount(valid.length)
        if (valid[0]) {
          firstNewRef.current = valid[0].id
          setPage(pageAfter)
        }
        return
      }
      setItems(valid)
      setPage(1)
      setViewState(valid.length > 0 ? 'loaded' : 'empty')
    } catch {
      if (seq !== reqSeqRef.current || controller.signal.aborted) return
      fail('generic')
    }
  }, [])

  useEffect(() => {
    if (autoLoad) {
      void loadInquiries()
    }
    return () => {
      abortRef.current?.abort()
    }
  }, [autoLoad, loadInquiries])

  // the button that loaded more is gone, so focus moves to the first new row
  useEffect(() => {
    if (!moreCount || !firstNewRef.current) return
    listRef.current?.querySelector<HTMLElement>(`a[href="/inquiries/${firstNewRef.current}"]`)?.focus()
    firstNewRef.current = null
  }, [moreCount])

  const filtered = useMemo(() => filterItemsByTab(items ?? [], activeTab), [items, activeTab])
  const safePageSize = Math.max(1, pageSize)
  const totalPages = Math.max(1, Math.ceil(filtered.length / safePageSize))
  const currentPage = Math.min(page, totalPages)
  const pagedItems = useMemo(() => {
    const start = (currentPage - 1) * safePageSize
    return filtered.slice(start, start + safePageSize)
  }, [filtered, currentPage, safePageSize])

  const statusMap = copy.status as Record<string, string>

  function handleSelectTab(nextTab: MobileInquiryTab) {
    setActiveTab(nextTab)
    setPage(1)
    if (statusFilter) {
      setStatusFilter('')
      void loadInquiries()
    }
  }

  // a status covers the whole list, so it replaces the tab instead of narrowing it
  function handleSelectStatus(nextStatus: string) {
    setStatusFilter(nextStatus)
    setActiveTab('all')
    setPage(1)
    void loadInquiries(nextStatus)
  }

  return (
    <div data-mobile-inquiries-live="" className="mx-auto max-w-2xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-bold text-ink">{copy.title}</h1>
        <button
          type="button"
          data-action="mobile-load-inquiries"
          disabled={viewState === 'loading'}
          onClick={() => void loadInquiries(statusFilter)}
          className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover disabled:opacity-60"
        >
          {items !== null ? copy.refreshAction : copy.loadAction}
        </button>
      </div>

      <div role="tablist" aria-label={copy.tabsLabel} className="flex gap-1 overflow-x-auto border-b border-line pb-px">
        {TAB_KEYS.map((tabKey) => {
          const selected = activeTab === tabKey
          return (
            <button
              key={tabKey}
              type="button"
              role="tab"
              aria-selected={selected}
              onClick={() => handleSelectTab(tabKey)}
              className="ui-interactive relative inline-flex min-h-11 shrink-0 items-center whitespace-nowrap border-b-2 border-transparent px-3 text-sm font-medium text-ink-muted hover:text-ink aria-selected:border-brand aria-selected:text-brand"
            >
              {copy.tabs[tabKey]}
            </button>
          )
        })}
      </div>

      {items !== null ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <label className="flex items-center gap-2 text-sm text-ink-muted">
            {copy.statusFilterLabel}
            <select
              value={statusFilter}
              onChange={(event) => handleSelectStatus(event.target.value)}
              className="ui-interactive min-h-11 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-base text-ink"
            >
              <option value="">{copy.statusFilterAll}</option>
              {Object.entries(statusMap).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          {canExport ? (
            <Link
              href="/dialogs/export-spam-product?scope=INQUIRIES_LEADS"
              className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {copy.exportAction}
            </Link>
          ) : null}
        </div>
      ) : null}

      {viewState === 'loading' ? (
        <section data-view-state="loading" aria-busy="true" className="space-y-3">
          <div className="flex items-center gap-2 text-xs text-ink-muted">
            <progress aria-label={copy.loadingLabel} className="h-2 w-24 accent-brand" />
            <span>{copy.loadingLabel}</span>
          </div>
          <div className="space-y-3">
            {[0, 1, 2].map((idx) => (
              <div
                key={idx}
                data-skeleton-card=""
                aria-hidden="true"
                className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]"
              >
                <div className="h-4 w-2/3 rounded bg-surface-muted motion-safe:animate-pulse" />
                <div className="mt-2.5 h-3 w-1/2 rounded bg-surface-muted motion-safe:animate-pulse" />
                <div className="mt-3 h-3 w-full rounded bg-surface-muted motion-safe:animate-pulse" />
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {viewState === 'error' ? (
        <section data-view-state="error" className="rounded-[var(--radius-card)] border border-danger/25 bg-surface p-5 shadow-[var(--shadow-card)]">
          <p role="alert" className="rounded-[var(--radius-control)] bg-danger-soft px-3.5 py-3 text-sm text-danger">
            {errorKind === 'forbidden' ? copy.forbiddenMessage : copy.errorMessage}
          </p>
          <button
            type="button"
            data-action="retry"
            onClick={() => void loadInquiries(statusFilter)}
            className="ui-interactive ui-press-outline mt-4 inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
          >
            {copy.reloadAction}
          </button>
        </section>
      ) : null}

      {viewState === 'empty' || (viewState === 'loaded' && pagedItems.length === 0) ? (
        <section
          data-view-state="empty"
          className="rounded-[var(--radius-card)] border border-line bg-surface px-5 py-8 text-center shadow-[var(--shadow-card)]"
        >
          <h2 className="text-base font-medium text-ink">
            {items === null ? copy.notLoadedTitle : items.length === 0 && !statusFilter ? copy.emptyTitle : copy.emptyFilteredTitle}
          </h2>
          <p className="mx-auto mt-2 max-w-sm text-sm text-ink-muted">
            {items === null ? copy.notLoadedBody : items.length === 0 && !statusFilter ? copy.emptyBody : copy.emptyFilteredBody}
          </p>
          <div className="mt-5">
            <Link
              href="/site"
              className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
            >
              {copy.emptyAction}
            </Link>
          </div>
        </section>
      ) : null}

      {viewState === 'loaded' && pagedItems.length > 0 ? (
        <section data-view-state="loaded" className="space-y-3">
          <p role="status" className="sr-only">
            {moreCount > 0 ? copy.loadedMore.replace('{count}', String(moreCount)) : ''}
          </p>
          <ul ref={listRef} className="space-y-3">
            {pagedItems.map((item) => {
              const buyerName = item.buyerName ?? copy.buyerFallback
              const statusLabel = statusMap[item.status] ?? item.status
              const ownerLabel = item.isMine ? copy.mineBadge : item.assigneeId ? copy.assignedBadge : copy.unassignedBadge
              return (
                <li key={item.id}>
                  <Link
                    href={`/inquiries/${item.id}`}
                    className="ui-interactive block min-h-11 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] hover:border-brand/40 hover:bg-surface-hover"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="min-w-0 flex-1 truncate text-sm font-semibold text-ink">{buyerName}</span>
                      <time dateTime={item.receivedAtIso} className="shrink-0 text-xs tabular-nums text-ink-muted">
                        {formatTimestamp(item.receivedAtIso)}
                      </time>
                    </div>
                    <p className="mt-1 truncate text-xs text-ink-muted">
                      {[item.buyerCompany, item.buyerCountry, item.channel].filter(Boolean).join(' · ') || item.channel}
                    </p>
                    <p className="mt-2 line-clamp-2 break-words text-sm text-ink">{item.messagePreview}</p>
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      <span className="inline-flex rounded-[var(--radius-pill)] bg-brand-soft px-2.5 py-0.5 text-xs font-medium text-brand">{statusLabel}</span>
                      <span className="inline-flex rounded-[var(--radius-pill)] bg-surface-muted px-2.5 py-0.5 text-xs text-ink-muted">{ownerLabel}</span>
                      {item.piiRedacted ? (
                        <span className="inline-flex rounded-[var(--radius-pill)] bg-surface-muted px-2.5 py-0.5 text-xs text-ink-muted">
                          {copy.redactedLabel}
                        </span>
                      ) : null}
                    </div>
                  </Link>
                </li>
              )
            })}
          </ul>

          {totalPages > 1 ? (
            <div className="flex items-center justify-between gap-3 pt-1">
              <button
                type="button"
                data-action="mobile-page-prev"
                disabled={currentPage <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover disabled:opacity-50"
              >
                {copy.prevPage}
              </button>
              <span className="text-xs tabular-nums text-ink-muted">
                {copy.pageIndicator.replace('{page}', String(currentPage)).replace('{total}', String(totalPages))}
              </span>
              <button
                type="button"
                data-action="mobile-page-next"
                disabled={currentPage >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover disabled:opacity-50"
              >
                {copy.nextPage}
              </button>
            </div>
          ) : null}

          {nextCursor && currentPage >= totalPages ? (
            <div className="space-y-2">
              {moreState === 'failed' ? (
                <p role="alert" className="rounded-[var(--radius-control)] bg-danger-soft px-3.5 py-3 text-sm text-danger">
                  {copy.loadMoreError}
                </p>
              ) : null}
              <button
                type="button"
                data-action="mobile-load-more"
                disabled={moreState === 'loading'}
                onClick={() => void loadInquiries(statusFilter, nextCursor, Math.floor(filtered.length / safePageSize) + 1)}
                className="ui-interactive ui-press-outline inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover disabled:opacity-60"
              >
                {copy.loadMoreAction}
              </button>
            </div>
          ) : null}
        </section>
      ) : null}
    </div>
  )
}

'use client'

import Link from 'next/link'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ManualInquiryForm } from '@/components/desktop/manual-inquiry-form'
import {
  forgetUnanswered,
  type InboxNarrow,
  InboxSearch,
  inboxUrl,
  rememberedInbox,
  rememberedStatus,
  rememberInbox,
  rememberInboxAddress,
  UnansweredFilter,
} from '@/components/inbox-search'
import { LIST_PAGE_SIZE } from '@/components/list-cap'
import { inquiryChannelLabel } from '@/lib/inquiry-channel-label'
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
  readonly newBuyerMessage?: boolean
  readonly assigneeId: string | null
  readonly isMine: boolean
  readonly messagePreview: string
  readonly receivedAtIso: string
  readonly piiRedacted: boolean
}

export interface MobileInquiriesLiveProps {
  /** false hides manual entry; the server refuses it too */
  canReply?: boolean
  /** true shows the way to the export; the export route checks the permission again */
  canExport?: boolean
  locale: string
  initialState?: MobileViewState
  pageSize?: number
  autoLoad?: boolean
  /** read on opening at phone width; wider screens have the desktop inbox, which reads itself */
  loadOnPhone?: boolean
  /** The address asks for the unanswered ones only */
  initialUnanswered?: InboxNarrow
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

const addButton =
  'ui-interactive ui-press-outline inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover'

/**
 * 手机端 M02 真实询盘列表（UI-MB-02）：
 * - 默认 autoLoad=false 以兼容既有 /inquiries 零预读锁测，点击「读取询盘 / 刷新」调用真实 GET /api/merchant/inquiries
 * - 保留四类筛选 Tab、加载/空/出错三态与分页，失败或 403 绝不伪造 0 条
 * - 每条询盘卡片跳转 /inquiries/[id]，全部控件 >= 44px 触控目标且走 Tokens v2
 */
export function MobileInquiriesLive({
  locale,
  initialState = 'empty',
  pageSize = 10,
  autoLoad = false,
  loadOnPhone = false,
  canReply = true,
  canExport = false,
  initialUnanswered = false,
}: MobileInquiriesLiveProps) {
  const copy = (locale === 'en' ? en : zhCN).list
  const [activeTab, setActiveTab] = useState<MobileInquiryTab>('all')
  // one stored status over every inquiry, '' for all; it replaces the tab
  const [statusFilter, setStatusFilter] = useState('')
  const [unanswered, setUnanswered] = useState<InboxNarrow>(initialUnanswered)
  // every read takes it, the ones on arrival included
  const unansweredRef = useRef<InboxNarrow>(initialUnanswered)
  const [viewState, setViewState] = useState<MobileViewState | 'loaded'>(initialState)
  const [items, setItems] = useState<readonly MobileInquiryListItem[] | null>(null)
  const [errorKind, setErrorKind] = useState<'generic' | 'forbidden' | 'signedOut'>('generic')
  const [page, setPage] = useState(1)
  const [search, setSearch] = useState({ query: '', total: 0, matched: 0, page: 1 })
  const [adding, setAdding] = useState(false)
  const reqSeqRef = useRef(0)
  const abortRef = useRef<AbortController | null>(null)
  // what the latest read asked for: its rows are only that group or status, '' for every inquiry
  const askedRef = useRef('')

  useEffect(() => {
    setViewState(initialState)
  }, [initialState])

  const loadInquiries = useCallback(async (query = '', status = '', serverPage = 1) => {
    reqSeqRef.current += 1
    const seq = reqSeqRef.current
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    askedRef.current = status

    setViewState('loading')
    setErrorKind('generic')

    try {
      const res = await fetch(inboxUrl(query, status, serverPage, unansweredRef.current), {
        method: 'GET',
        mode: 'same-origin',
        cache: 'no-store',
        signal: controller.signal,
      })
      if (seq !== reqSeqRef.current) return
      if (res.status === 401) {
        setItems(null)
        setErrorKind('signedOut')
        setViewState('error')
        return
      }
      if (res.status === 403) {
        setItems(null)
        setErrorKind('forbidden')
        setViewState('error')
        return
      }
      if (!res.ok) {
        setItems(null)
        setErrorKind('generic')
        setViewState('error')
        return
      }
      const data = (await res.json()) as { items?: unknown; total?: number; matched?: number }
      if (seq !== reqSeqRef.current) return
      if (!Array.isArray(data?.items)) {
        setItems(null)
        setErrorKind('generic')
        setViewState('error')
        return
      }
      const valid = data.items.filter(isListItem)
      setItems(valid)
      rememberInbox(query, serverPage, status, unansweredRef.current)
      setSearch({ query, total: data.total ?? valid.length, matched: data.matched ?? data.total ?? valid.length, page: serverPage })
      setPage(1)
      setViewState(valid.length > 0 ? 'loaded' : 'empty')
    } catch {
      if (seq !== reqSeqRef.current || controller.signal.aborted) return
      setItems(null)
      setErrorKind('generic')
      setViewState('error')
    }
  }, [])

  useEffect(() => {
    const last = rememberedInbox()
    const status = rememberedStatus()
    if (autoLoad || last || status) {
      setStatusFilter(status)
      void loadInquiries(last?.query, status, last?.page)
    }
    return () => {
      abortRef.current?.abort()
    }
  }, [autoLoad, loadInquiries])

  // the effect above already reads what was remembered
  useEffect(() => {
    if (loadOnPhone && window.matchMedia?.('(max-width: 767px)').matches && !rememberedInbox() && !rememberedStatus()) void loadInquiries()
  }, [loadOnPhone, loadInquiries])

  const filtered = useMemo(() => filterItemsByTab(items ?? [], activeTab), [items, activeTab])
  const safePageSize = Math.max(1, pageSize)
  const totalPages = Math.max(1, Math.ceil(filtered.length / safePageSize))
  const currentPage = Math.min(page, totalPages)
  const pagedItems = useMemo(() => {
    const start = (currentPage - 1) * safePageSize
    return filtered.slice(start, start + safePageSize)
  }, [filtered, currentPage, safePageSize])

  const statusMap = copy.status as Record<string, string>

  const serverGroup = (tab: MobileInquiryTab) => (tab === 'new' ? 'new' : tab === 'active' ? 'open' : '')

  // what the server is asked for on a reload, a search and a page turn
  const serverStatus = statusFilter || serverGroup(activeTab)

  function handleSelectTab(nextTab: MobileInquiryTab) {
    setActiveTab(nextTab)
    setPage(1)
    setStatusFilter('')
    // With more than one page, a tab is filtered in the database ("mine" has no server filter and stays local).
    // Rows read for another group or a status are not all this tab shows, so it reads again.
    const narrowed = askedRef.current !== '' && askedRef.current !== serverGroup(nextTab)
    if (narrowed || (items && search.total > LIST_PAGE_SIZE)) void loadInquiries(search.query, serverGroup(nextTab), 1)
  }

  function handleSelectStatus(nextStatus: string) {
    setStatusFilter(nextStatus)
    setActiveTab('all')
    setPage(1)
    void loadInquiries(search.query, nextStatus, 1)
  }

  function removeUnanswered() {
    unansweredRef.current = false
    setUnanswered(false)
    forgetUnanswered()
    void loadInquiries(search.query, serverStatus, 1)
  }

  return (
    <div data-mobile-inquiries-live="" className="mx-auto max-w-2xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-bold text-ink">{copy.title}</h1>
        <button
          type="button"
          data-action="mobile-load-inquiries"
          disabled={viewState === 'loading'}
          onClick={() => void loadInquiries(search.query, serverStatus, search.page)}
          className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover disabled:opacity-60"
        >
          {items !== null ? copy.refreshAction : copy.loadAction}
        </button>
      </div>

      {!canReply ? null : adding ? (
        <div>
          <button type="button" data-action="mobile-manual-inquiry-close" onClick={() => setAdding(false)} className={addButton}>
            {locale === 'en' ? 'Cancel' : '取消'}
          </button>
          <ManualInquiryForm
            locale={locale}
            onSaved={() => {
              setAdding(false)
              setStatusFilter('')
              void loadInquiries()
            }}
          />
        </div>
      ) : (
        <button type="button" data-action="mobile-manual-inquiry" onClick={() => setAdding(true)} className={addButton}>
          {locale === 'en' ? 'Manual entry' : '手动录入'}
        </button>
      )}

      {canExport && items !== null ? (
        <Link href="/dialogs/export-spam-product?scope=INQUIRIES_LEADS" className={addButton}>
          {copy.exportAction}
        </Link>
      ) : null}

      {items !== null ? (
        <InboxSearch
          key={search.query}
          locale={locale}
          shown={items.length}
          total={search.total}
          matched={search.matched}
          page={search.page}
          onPage={(next) => void loadInquiries(search.query, serverStatus, next)}
          query={search.query}
          onSearch={(next) => void loadInquiries(next, serverStatus)}
        />
      ) : null}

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

      {unanswered ? <UnansweredFilter locale={locale} only={unanswered} onRemove={removeUnanswered} /> : null}

      {items !== null || statusFilter ? (
        <label className="block text-sm text-ink-muted">
          {copy.statusFilterLabel}
          <select
            data-inbox-status=""
            value={statusFilter}
            onChange={(event) => handleSelectStatus(event.target.value)}
            className="ui-interactive mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-base text-ink"
          >
            <option value="">{copy.statusFilterAll}</option>
            {Object.entries(statusMap).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
      ) : null}

      {statusFilter && (viewState === 'loaded' || viewState === 'empty') ? (
        <p data-status-count="" role="status" className="text-sm text-ink-muted">
          {copy.statusCount
            .replace('{count}', search.matched.toLocaleString(locale === 'en' ? 'en-US' : 'zh-CN'))
            .replace('{status}', statusMap[statusFilter] ?? statusFilter)}
        </p>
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
            {errorKind === 'signedOut' ? copy.signedOutMessage : errorKind === 'forbidden' ? copy.forbiddenMessage : copy.errorMessage}
          </p>
          {errorKind === 'signedOut' ? (
            <a href="/login" className="mt-4 inline-flex min-h-11 items-center text-sm font-medium text-brand underline">
              {copy.signInAction}
            </a>
          ) : null}
          <button
            type="button"
            data-action="retry"
            onClick={() => void loadInquiries(search.query, serverStatus, search.page)}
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
            {items === null
              ? copy.notLoadedTitle
              : search.query && !statusFilter
                ? copy.noMatchTitle
                : items.length === 0 && !statusFilter
                  ? copy.emptyTitle
                  : copy.emptyFilteredTitle}
          </h2>
          <p className="mx-auto mt-2 max-w-sm text-sm text-ink-muted">
            {items === null
              ? copy.notLoadedBody
              : search.query && !statusFilter
                ? copy.noMatchBody
                : items.length === 0 && !statusFilter
                  ? copy.emptyBody
                  : copy.emptyFilteredBody}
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
          <ul className="space-y-3">
            {pagedItems.map((item) => {
              const buyerName = item.buyerName ?? copy.buyerFallback
              const statusLabel = statusMap[item.status] ?? item.status
              const ownerLabel = item.isMine ? copy.mineBadge : item.assigneeId ? copy.assignedBadge : copy.unassignedBadge
              return (
                <li key={item.id}>
                  <Link
                    href={`/inquiries/${item.id}`}
                    onClick={rememberInboxAddress}
                    className="ui-interactive block min-h-11 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] hover:border-brand/40 hover:bg-surface-hover"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="min-w-0 flex-1 truncate text-sm font-semibold text-ink">{buyerName}</span>
                      <time dateTime={item.receivedAtIso} className="shrink-0 text-xs tabular-nums text-ink-muted">
                        {formatTimestamp(item.receivedAtIso)}
                      </time>
                    </div>
                    <p className="mt-1 truncate text-xs text-ink-muted">
                      {[item.buyerCompany, item.buyerCountry, inquiryChannelLabel(item.channel, locale)].filter(Boolean).join(' · ')}
                    </p>
                    <p className="mt-2 line-clamp-2 break-words text-sm text-ink">{item.messagePreview}</p>
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      <span className="inline-flex rounded-[var(--radius-pill)] bg-brand-soft px-2.5 py-0.5 text-xs font-medium text-brand">{statusLabel}</span>
                      {item.newBuyerMessage ? (
                        <span className="inline-flex rounded-[var(--radius-pill)] bg-danger-soft px-2.5 py-0.5 text-xs font-medium text-danger">
                          {copy.buyerNewBadge}
                        </span>
                      ) : null}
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
        </section>
      ) : null}
    </div>
  )
}

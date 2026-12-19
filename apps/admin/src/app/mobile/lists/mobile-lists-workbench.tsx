'use client'

// Mobile Lists Workbench (/mobile/lists · ADM-MOBILE-LISTS-WIRE / UI-MB-03):
// - Three real API-wired tabs: M10 Contacts (/api/crm/contacts), M11 Products (/api/merchant/products), M12 Assets 3-col grid (/api/merchant/assets);
// - Strict 4-state honesty: loading / empty (HTTP 200 & []) / error (500/401/403 + isolated retry) / unconnected (404/501, never fake 0);
// - RM08 native <dialog> customer handover flow;
// - RM09 due follow-ups list (/api/crm/deals/due-followups?throughOn=YYYY-MM-DD) with the same 4-state honesty.
import Link from 'next/link'
import { type FormEvent, type KeyboardEvent, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { CustomerHandoverDialog, type HandoverSuccessPayload } from './customer-handover-dialog'
import en from './messages.en.json'
import zhCN from './messages.zh-CN.json'
import {
  buildFallbackHandoverMembers,
  classifyNon200Status,
  type EndpointErrorReason,
  type EndpointResourceState,
  type HandoverMemberOption,
  interpolateTemplate,
  isValidThroughOnDate,
  MOBILE_LIST_PAGE_SIZE,
  MOBILE_LIST_TABS,
  type MobileAssetItem,
  type MobileContactItem,
  type MobileDueFollowUpItem,
  type MobileListTab,
  type MobileProductItem,
  normalizeMobileListTab,
  normalizeThroughOnDate,
  paginateSlice,
  parseAssetsPayload,
  parseContactsPayload,
  parseDueFollowUpsPayload,
  parseProductsPayload,
} from './mobile-lists-model'

type LazyTabResourceState<T> = { readonly kind: 'idle' } | EndpointResourceState<T>

export interface MobileListsWorkbenchProps {
  readonly locale: string
  readonly initialTab?: MobileListTab
  readonly initialThroughOn?: string
}

function syncUrlQuery(tab: MobileListTab, throughOn: string): void {
  if (typeof window === 'undefined') return
  const url = new URL(window.location.href)
  url.searchParams.set('tab', tab)
  url.searchParams.set('throughOn', throughOn)
  window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`)
}

async function fetchContactsEndpoint(
  fallbackLabel: string,
  signal: AbortSignal,
): Promise<{
  readonly state: Exclude<EndpointResourceState<MobileContactItem>, { readonly kind: 'loading' }>
  readonly members: readonly HandoverMemberOption[]
}> {
  const res = await fetch('/api/crm/contacts', {
    method: 'GET',
    mode: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    signal,
  })
  if (res.status !== 200) {
    return { state: classifyNon200Status<MobileContactItem>(res.status), members: [] }
  }
  const parsed = parseContactsPayload(await res.json(), fallbackLabel)
  if (!parsed) {
    return { state: { kind: 'error', reason: 'server_error', httpStatus: 200 }, members: [] }
  }
  if (parsed.items.length === 0) {
    return { state: { kind: 'empty' }, members: parsed.members }
  }
  return { state: { kind: 'ready', items: parsed.items }, members: parsed.members }
}

async function fetchProductsEndpoint(
  fallbackLabel: string,
  signal: AbortSignal,
): Promise<Exclude<EndpointResourceState<MobileProductItem>, { readonly kind: 'loading' }>> {
  const res = await fetch('/api/merchant/products', {
    method: 'GET',
    mode: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    signal,
  })
  if (res.status !== 200) {
    return classifyNon200Status<MobileProductItem>(res.status)
  }
  const parsed = parseProductsPayload(await res.json(), fallbackLabel)
  if (!parsed) {
    return { kind: 'error', reason: 'server_error', httpStatus: 200 }
  }
  return parsed.length === 0 ? { kind: 'empty' } : { kind: 'ready', items: parsed }
}

async function fetchAssetsEndpoint(
  fallbackLabel: string,
  signal: AbortSignal,
): Promise<Exclude<EndpointResourceState<MobileAssetItem>, { readonly kind: 'loading' }>> {
  const res = await fetch('/api/merchant/assets', {
    method: 'GET',
    mode: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    signal,
  })
  if (res.status !== 200) {
    return classifyNon200Status<MobileAssetItem>(res.status)
  }
  const parsed = parseAssetsPayload(await res.json(), fallbackLabel)
  if (!parsed) {
    return { kind: 'error', reason: 'server_error', httpStatus: 200 }
  }
  return parsed.length === 0 ? { kind: 'empty' } : { kind: 'ready', items: parsed }
}

async function fetchDueFollowUpsEndpoint(
  throughOn: string,
  signal: AbortSignal,
): Promise<Exclude<EndpointResourceState<MobileDueFollowUpItem>, { readonly kind: 'loading' }>> {
  const res = await fetch(`/api/crm/deals/due-followups?throughOn=${encodeURIComponent(throughOn)}`, {
    method: 'GET',
    mode: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    signal,
  })
  if (res.status !== 200) {
    return classifyNon200Status<MobileDueFollowUpItem>(res.status)
  }
  const parsed = parseDueFollowUpsPayload(await res.json(), throughOn)
  if (!parsed) {
    return { kind: 'error', reason: 'server_error', httpStatus: 200 }
  }
  return parsed.length === 0 ? { kind: 'empty' } : { kind: 'ready', items: parsed }
}

export function MobileListsWorkbench({ locale, initialTab, initialThroughOn }: MobileListsWorkbenchProps) {
  const copy = locale === 'en' ? en : zhCN
  const uid = useId()
  const throughOnInputId = `${uid}-through-on`
  const throughOnErrorId = `${uid}-through-on-error`

  const tabButtonRefs = useRef<Record<MobileListTab, HTMLButtonElement | null>>({
    contacts: null,
    products: null,
    assets: null,
  })

  const [activeTab, setActiveTab] = useState<MobileListTab>(() => normalizeMobileListTab(initialTab))
  const [pages, setPages] = useState<Record<MobileListTab, number>>({ contacts: 1, products: 1, assets: 1 })

  // Isolated states & reload keys per tab so retrying one tab never re-spams the other tabs.
  const [contactsVisited, setContactsVisited] = useState(() => normalizeMobileListTab(initialTab) === 'contacts')
  const [contactsReloadKey, setContactsReloadKey] = useState(0)
  const [contactsState, setContactsState] = useState<LazyTabResourceState<MobileContactItem>>(() =>
    normalizeMobileListTab(initialTab) === 'contacts' ? { kind: 'loading' } : { kind: 'idle' },
  )
  const [serverMembers, setServerMembers] = useState<readonly HandoverMemberOption[]>([])

  const [productsVisited, setProductsVisited] = useState(() => normalizeMobileListTab(initialTab) === 'products')
  const [productsReloadKey, setProductsReloadKey] = useState(0)
  const [productsState, setProductsState] = useState<LazyTabResourceState<MobileProductItem>>(() =>
    normalizeMobileListTab(initialTab) === 'products' ? { kind: 'loading' } : { kind: 'idle' },
  )

  const [assetsVisited, setAssetsVisited] = useState(() => normalizeMobileListTab(initialTab) === 'assets')
  const [assetsReloadKey, setAssetsReloadKey] = useState(0)
  const [assetsState, setAssetsState] = useState<LazyTabResourceState<MobileAssetItem>>(() =>
    normalizeMobileListTab(initialTab) === 'assets' ? { kind: 'loading' } : { kind: 'idle' },
  )

  // RM08 customer handover dialog state
  const [handoverTarget, setHandoverTarget] = useState<MobileContactItem | null>(null)
  const [handoverOpen, setHandoverOpen] = useState(false)
  const [handoverReceipt, setHandoverReceipt] = useState<HandoverSuccessPayload | null>(null)

  // RM09 due follow-ups state
  const [appliedThroughOn, setAppliedThroughOn] = useState(() => normalizeThroughOnDate(initialThroughOn))
  const [throughOnInput, setThroughOnInput] = useState(() => normalizeThroughOnDate(initialThroughOn))
  const [throughOnError, setThroughOnError] = useState<string | null>(null)
  const [followUpsReloadKey, setFollowUpsReloadKey] = useState(0)
  const [followUpsState, setFollowUpsState] = useState<EndpointResourceState<MobileDueFollowUpItem>>({ kind: 'loading' })

  const effectiveHandoverMembers = useMemo(
    () => (serverMembers.length > 0 ? serverMembers : buildFallbackHandoverMembers(copy.contacts.defaultMembers)),
    [copy.contacts.defaultMembers, serverMembers],
  )

  // M10 Contacts fetch effect
  // biome-ignore lint/correctness/useExhaustiveDependencies: contactsReloadKey triggers isolated contacts retry
  useEffect(() => {
    if (!contactsVisited) return
    const controller = new AbortController()
    setContactsState({ kind: 'loading' })
    void fetchContactsEndpoint(copy.contacts.fallbackItem, controller.signal).then(
      (res) => {
        if (!controller.signal.aborted) {
          setContactsState(res.state)
          setServerMembers(res.members)
        }
      },
      () => {
        if (!controller.signal.aborted) {
          setContactsState({ kind: 'error', reason: 'server_error', httpStatus: null })
        }
      },
    )
    return () => controller.abort()
  }, [contactsVisited, contactsReloadKey, copy.contacts.fallbackItem])

  // M11 Products fetch effect
  // biome-ignore lint/correctness/useExhaustiveDependencies: productsReloadKey triggers isolated products retry
  useEffect(() => {
    if (!productsVisited) return
    const controller = new AbortController()
    setProductsState({ kind: 'loading' })
    void fetchProductsEndpoint(copy.products.fallbackItem, controller.signal).then(
      (next) => {
        if (!controller.signal.aborted) setProductsState(next)
      },
      () => {
        if (!controller.signal.aborted) setProductsState({ kind: 'error', reason: 'server_error', httpStatus: null })
      },
    )
    return () => controller.abort()
  }, [productsVisited, productsReloadKey, copy.products.fallbackItem])

  // M12 Assets fetch effect
  // biome-ignore lint/correctness/useExhaustiveDependencies: assetsReloadKey triggers isolated assets retry
  useEffect(() => {
    if (!assetsVisited) return
    const controller = new AbortController()
    setAssetsState({ kind: 'loading' })
    void fetchAssetsEndpoint(copy.assets.fallbackItem, controller.signal).then(
      (next) => {
        if (!controller.signal.aborted) setAssetsState(next)
      },
      () => {
        if (!controller.signal.aborted) setAssetsState({ kind: 'error', reason: 'server_error', httpStatus: null })
      },
    )
    return () => controller.abort()
  }, [assetsVisited, assetsReloadKey, copy.assets.fallbackItem])

  // RM09 Due follow-ups fetch effect
  // biome-ignore lint/correctness/useExhaustiveDependencies: followUpsReloadKey triggers isolated RM09 retry
  useEffect(() => {
    const controller = new AbortController()
    setFollowUpsState({ kind: 'loading' })
    void fetchDueFollowUpsEndpoint(appliedThroughOn, controller.signal).then(
      (next) => {
        if (!controller.signal.aborted) setFollowUpsState(next)
      },
      () => {
        if (!controller.signal.aborted) setFollowUpsState({ kind: 'error', reason: 'server_error', httpStatus: null })
      },
    )
    return () => controller.abort()
  }, [appliedThroughOn, followUpsReloadKey])

  function activateTab(nextTab: MobileListTab, moveFocus = false) {
    setActiveTab(nextTab)
    if (nextTab === 'contacts' && !contactsVisited) {
      setContactsVisited(true)
      setContactsState({ kind: 'loading' })
    } else if (nextTab === 'products' && !productsVisited) {
      setProductsVisited(true)
      setProductsState({ kind: 'loading' })
    } else if (nextTab === 'assets' && !assetsVisited) {
      setAssetsVisited(true)
      setAssetsState({ kind: 'loading' })
    }
    syncUrlQuery(nextTab, appliedThroughOn)
    if (moveFocus) {
      tabButtonRefs.current[nextTab]?.focus()
    }
  }

  function handleTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, currentTab: MobileListTab) {
    const idx = MOBILE_LIST_TABS.indexOf(currentTab)
    if (event.key === 'ArrowRight') {
      event.preventDefault()
      const next = MOBILE_LIST_TABS[(idx + 1) % MOBILE_LIST_TABS.length] ?? 'contacts'
      activateTab(next, true)
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault()
      const prev = MOBILE_LIST_TABS[(idx - 1 + MOBILE_LIST_TABS.length) % MOBILE_LIST_TABS.length] ?? 'contacts'
      activateTab(prev, true)
    } else if (event.key === 'Home') {
      event.preventDefault()
      activateTab('contacts', true)
    } else if (event.key === 'End') {
      event.preventDefault()
      activateTab('assets', true)
    }
  }

  function retryTab(tab: MobileListTab) {
    setPages((prev) => ({ ...prev, [tab]: 1 }))
    if (tab === 'contacts') {
      setContactsVisited(true)
      setContactsReloadKey((n) => n + 1)
    } else if (tab === 'products') {
      setProductsVisited(true)
      setProductsReloadKey((n) => n + 1)
    } else {
      setAssetsVisited(true)
      setAssetsReloadKey((n) => n + 1)
    }
  }

  function handleHandoverSuccess(result: HandoverSuccessPayload) {
    setHandoverReceipt(result)
    setContactsState((prev) => {
      if (prev.kind !== 'ready') return prev
      return {
        kind: 'ready',
        items: prev.items.map((item) => (item.rawId === result.contactRawId ? { ...item, ownerDisplay: result.assigneeDisplayName } : item)),
      }
    })
  }

  function handleThroughOnSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const trimmed = throughOnInput.trim()
    if (!isValidThroughOnDate(trimmed)) {
      setThroughOnError(copy.followUps.invalidDateError)
      return
    }
    setThroughOnError(null)
    if (trimmed === appliedThroughOn) {
      setFollowUpsReloadKey((n) => n + 1)
    } else {
      setAppliedThroughOn(trimmed)
    }
    syncUrlQuery(activeTab, trimmed)
  }

  function resolveErrorText(reason: EndpointErrorReason): string {
    if (reason === 'unauthenticated') return copy.states.unauthenticated
    if (reason === 'forbidden') return copy.states.forbidden
    return copy.states.serverError
  }

  function resolveTabBadge(state: LazyTabResourceState<unknown>): string | null {
    if (state.kind === 'idle' || state.kind === 'loading') return null
    if (state.kind === 'empty') return '0'
    if (state.kind === 'ready') return String(state.items.length)
    if (state.kind === 'unconnected') return copy.states.unconnectedShort
    return '—'
  }

  function renderLoadingSkeleton(kind: MobileListTab | 'followups') {
    const isGrid = kind === 'assets'
    const placeholders = isGrid ? ['a1', 'a2', 'a3', 'a4', 'a5', 'a6'] : ['r1', 'r2', 'r3']
    return (
      <div
        data-list-state={kind === 'followups' ? undefined : 'loading'}
        data-followups-state={kind === 'followups' ? 'loading' : undefined}
        aria-busy="true"
        className="space-y-3"
      >
        <div className="flex items-center gap-2.5 rounded-[var(--radius-control)] bg-surface-muted px-3 py-2.5 text-xs text-ink-muted">
          <progress aria-label={copy.states.loading} className="h-2 w-24 accent-brand" />
          <span className="[overflow-wrap:anywhere]">{copy.states.loading}</span>
        </div>
        <div className={isGrid ? 'grid grid-cols-3 gap-2' : 'space-y-2.5'}>
          {placeholders.map((key) => (
            <div key={key} aria-hidden="true" className="min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas p-3">
              {isGrid ? (
                <div className="aspect-square w-full rounded bg-surface-muted motion-safe:animate-pulse motion-reduce:animate-none" />
              ) : (
                <div className="h-4 w-2/3 rounded bg-surface-muted motion-safe:animate-pulse motion-reduce:animate-none" />
              )}
              <div className="mt-2 h-3 w-full rounded bg-surface-muted motion-safe:animate-pulse motion-reduce:animate-none" />
            </div>
          ))}
        </div>
      </div>
    )
  }

  function renderErrorState(
    reason: EndpointErrorReason,
    onRetry: () => void,
    attrs: { readonly listRetry?: MobileListTab; readonly followUpsRetry?: boolean },
  ) {
    return (
      <div
        data-list-state={attrs.listRetry ? 'error' : undefined}
        data-followups-state={attrs.followUpsRetry ? 'error' : undefined}
        className="space-y-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-4"
      >
        <p className="type-caption font-semibold text-danger">{copy.states.errorBadge}</p>
        <p role="alert" className="text-xs leading-relaxed text-danger [overflow-wrap:anywhere]">
          {resolveErrorText(reason)}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          {reason === 'unauthenticated' ? (
            <a
              href="/login"
              className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2 text-xs font-medium text-ink hover:bg-surface-hover"
            >
              {copy.states.signIn}
            </a>
          ) : null}
          <Button
            type="button"
            variant="outline"
            data-list-retry={attrs.listRetry}
            data-followups-retry={attrs.followUpsRetry ? '' : undefined}
            onClick={onRetry}
            className="min-h-11"
          >
            {copy.states.retry}
          </Button>
        </div>
      </div>
    )
  }

  function renderUnconnectedState(
    httpStatus: 404 | 501,
    title: string,
    body: string,
    onRecheck: () => void,
    attrs: { readonly listRecheck?: MobileListTab; readonly followUpsRecheck?: boolean },
  ) {
    return (
      <div
        role="status"
        data-list-state={attrs.listRecheck ? 'unconnected' : undefined}
        data-followups-state={attrs.followUpsRecheck ? 'unconnected' : undefined}
        data-http-status={String(httpStatus)}
        className="space-y-2.5 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="type-caption font-semibold text-warn">{copy.states.unconnectedBadge}</span>
          <span className="font-mono text-xs text-warn tabular-nums">HTTP {httpStatus}</span>
        </div>
        <h3 className="type-h3 text-ink [overflow-wrap:anywhere]">{title}</h3>
        <p className="text-xs leading-relaxed text-ink-muted [overflow-wrap:anywhere]">{body}</p>
        <div>
          <Button
            type="button"
            variant="outline"
            data-list-recheck={attrs.listRecheck}
            data-followups-recheck={attrs.followUpsRecheck ? '' : undefined}
            onClick={onRecheck}
            className="min-h-11"
          >
            {copy.states.recheck}
          </Button>
        </div>
      </div>
    )
  }

  function renderEmptyState(title: string, body: string, actionHref: string | null, actionLabel: string | null, isFollowUps = false) {
    return (
      <div
        role="status"
        data-list-state={isFollowUps ? undefined : 'empty'}
        data-followups-state={isFollowUps ? 'empty' : undefined}
        className="space-y-2.5 rounded-[var(--radius-control)] border border-line bg-canvas p-4 text-center"
      >
        <p
          data-empty-count={isFollowUps ? undefined : '0'}
          data-followups-empty-count={isFollowUps ? '0' : undefined}
          className="mx-auto inline-flex rounded-[var(--radius-pill)] bg-surface-muted px-2.5 py-0.5 font-mono text-xs font-semibold text-ink-muted tabular-nums"
        >
          0
        </p>
        <h3 className="type-h3 text-ink [overflow-wrap:anywhere]">{title}</h3>
        <p className="mx-auto max-w-sm text-xs leading-relaxed text-ink-muted [overflow-wrap:anywhere]">{body}</p>
        {actionHref && actionLabel ? (
          <div className="pt-1">
            <Link
              href={actionHref}
              className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface px-4 text-xs font-medium text-brand hover:bg-surface-hover"
            >
              {actionLabel}
            </Link>
          </div>
        ) : null}
      </div>
    )
  }

  function renderPagination(tab: MobileListTab, currentPage: number, totalPages: number, totalItems: number) {
    if (totalPages <= 1) return null
    const summaryText = interpolateTemplate(copy.pagination.pageOf, {
      current: currentPage,
      total: totalPages,
      count: totalItems,
    })
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
        <span className="text-xs text-ink-muted tabular-nums [overflow-wrap:anywhere]">{summaryText}</span>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-page-prev={tab}
            disabled={currentPage <= 1}
            onClick={() => setPages((prev) => ({ ...prev, [tab]: Math.max(1, currentPage - 1) }))}
            className="min-h-11"
          >
            {copy.pagination.prev}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-page-next={tab}
            disabled={currentPage >= totalPages}
            onClick={() => setPages((prev) => ({ ...prev, [tab]: Math.min(totalPages, currentPage + 1) }))}
            className="min-h-11"
          >
            {copy.pagination.next}
          </Button>
        </div>
      </div>
    )
  }

  const tabIdMap: Record<MobileListTab, string> = {
    contacts: `${uid}-tab-contacts`,
    products: `${uid}-tab-products`,
    assets: `${uid}-tab-assets`,
  }

  const tabStateByKey: Record<MobileListTab, LazyTabResourceState<unknown>> = {
    contacts: contactsState,
    products: productsState,
    assets: assetsState,
  }

  const contactsSlice = contactsState.kind === 'ready' ? paginateSlice(contactsState.items, pages.contacts, MOBILE_LIST_PAGE_SIZE) : null
  const productsSlice = productsState.kind === 'ready' ? paginateSlice(productsState.items, pages.products, MOBILE_LIST_PAGE_SIZE) : null
  const assetsSlice = assetsState.kind === 'ready' ? paginateSlice(assetsState.items, pages.assets, MOBILE_LIST_PAGE_SIZE) : null

  return (
    <div data-mobile-lists-workbench className="@container mx-auto mt-4 w-full min-w-0 max-w-2xl space-y-4 pb-6">
      {/* RM08 Handover Success Receipt Banner */}
      {handoverReceipt ? (
        <div
          role="status"
          data-handover-receipt=""
          className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border border-ok/30 bg-ok-soft p-3.5 shadow-[var(--shadow-card)]"
        >
          <div className="min-w-0 flex-1 space-y-0.5 [overflow-wrap:anywhere]">
            <p className="type-caption font-semibold text-ok">{copy.handover.receiptTitle}</p>
            <p className="text-xs text-ink">
              {interpolateTemplate(copy.handover.receiptSummary, {
                customer: handoverReceipt.contactName,
                assignee: handoverReceipt.assigneeDisplayName,
              })}
            </p>
          </div>
          <Button type="button" variant="outline" size="sm" onClick={() => setHandoverReceipt(null)} className="min-h-11">
            {copy.handover.dismissReceipt}
          </Button>
        </div>
      ) : null}

      {/* Card 1: M10 Contacts / M11 Products / M12 Assets 3-Tab Directory */}
      <section
        data-mobile-lists-tabs-card=""
        className="min-w-0 space-y-3.5 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">{copy.tabs.sectionTitle}</h2>
          <Button type="button" variant="outline" size="sm" data-lists-refresh={activeTab} onClick={() => retryTab(activeTab)} className="min-h-11">
            {copy.tabs.refreshAction}
          </Button>
        </div>

        <div role="tablist" aria-label={copy.tabs.ariaLabel} className="flex gap-1 overflow-x-auto border-b border-line pb-px">
          {MOBILE_LIST_TABS.map((tabKey) => {
            const selected = activeTab === tabKey
            const badgeText = resolveTabBadge(tabStateByKey[tabKey])
            return (
              <button
                key={tabKey}
                ref={(el) => {
                  tabButtonRefs.current[tabKey] = el
                }}
                id={tabIdMap[tabKey]}
                type="button"
                role="tab"
                data-lists-tab={tabKey}
                aria-selected={selected}
                tabIndex={selected ? 0 : -1}
                onClick={() => activateTab(tabKey)}
                onKeyDown={(event) => handleTabKeyDown(event, tabKey)}
                className="ui-interactive relative inline-flex min-h-11 shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 border-transparent px-3.5 py-2 text-sm font-medium text-ink-muted hover:text-ink aria-selected:border-brand aria-selected:text-brand"
              >
                <span>{copy.tabs[tabKey]}</span>
                {badgeText !== null ? (
                  <span
                    data-tab-badge={tabKey}
                    className="rounded-[var(--radius-pill)] bg-surface-muted px-2 py-0.5 font-mono text-xs text-ink-muted tabular-nums"
                  >
                    {badgeText}
                  </span>
                ) : null}
              </button>
            )
          })}
        </div>

        {/* Panel M10: Contacts (/api/crm/contacts) */}
        <div role="tabpanel" aria-labelledby={tabIdMap.contacts} data-lists-panel="contacts" hidden={activeTab !== 'contacts'}>
          {activeTab === 'contacts' ? (
            <div className="min-w-0 space-y-3 pt-1">
              {contactsState.kind === 'idle' || contactsState.kind === 'loading' ? (
                renderLoadingSkeleton('contacts')
              ) : contactsState.kind === 'unconnected' ? (
                renderUnconnectedState(contactsState.httpStatus, copy.contacts.unconnectedTitle, copy.contacts.unconnectedBody, () => retryTab('contacts'), {
                  listRecheck: 'contacts',
                })
              ) : contactsState.kind === 'error' ? (
                renderErrorState(contactsState.reason, () => retryTab('contacts'), { listRetry: 'contacts' })
              ) : contactsState.kind === 'empty' ? (
                renderEmptyState(copy.contacts.emptyTitle, copy.contacts.emptyBody, '/inquiries', copy.contacts.emptyAction)
              ) : contactsSlice ? (
                <div data-list-state="ready" className="min-w-0 space-y-3">
                  {/* biome-ignore lint/a11y/noRedundantRoles: Safari strips list semantics when list-style is reset */}
                  <ul role="list" data-contacts-list="" className="space-y-2.5">
                    {contactsSlice.pageItems.map((contact) => (
                      <li
                        key={contact.refCode}
                        data-contact-card={contact.refCode}
                        className="min-w-0 space-y-2.5 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <p className="text-sm font-semibold text-ink [overflow-wrap:anywhere]">{contact.displayName}</p>
                            <p className="text-xs text-ink-muted [overflow-wrap:anywhere]">
                              {contact.companyName ?? copy.contacts.companyFallback}
                              {contact.country ? ` · ${contact.country}` : ''}
                            </p>
                          </div>
                          <span className="rounded-[var(--radius-pill)] bg-brand-soft px-2.5 py-0.5 text-xs font-medium text-brand">
                            {copy.contacts.stages[contact.stage]}
                          </span>
                        </div>

                        {contact.email || contact.phone ? (
                          <div className="space-y-0.5 text-xs text-ink-muted [overflow-wrap:anywhere]">
                            {contact.email ? <p>{contact.email}</p> : null}
                            {contact.phone ? <p className="tabular-nums">{contact.phone}</p> : null}
                          </div>
                        ) : null}

                        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-2.5 text-xs text-ink-muted">
                          <span className="min-w-0 [overflow-wrap:anywhere]">
                            {copy.contacts.ownerLabel}: <strong className="font-medium text-ink">{contact.ownerDisplay ?? copy.contacts.unassigned}</strong>
                            {' · '}
                            <span className="font-mono text-ink-subtle">{contact.refCode}</span>
                            {contact.updatedDay ? ` · ${copy.contacts.updatedLabel} ${contact.updatedDay}` : ''}
                          </span>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            data-handover-trigger={contact.refCode}
                            onClick={() => {
                              setHandoverTarget(contact)
                              setHandoverOpen(true)
                            }}
                            className="min-h-11 w-full sm:w-auto"
                          >
                            {copy.contacts.handoverAction}
                          </Button>
                        </div>
                      </li>
                    ))}
                  </ul>
                  {renderPagination('contacts', contactsSlice.currentPage, contactsSlice.totalPages, contactsSlice.totalItems)}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>

        {/* Panel M11: Products (/api/merchant/products) */}
        <div role="tabpanel" aria-labelledby={tabIdMap.products} data-lists-panel="products" hidden={activeTab !== 'products'}>
          {activeTab === 'products' ? (
            <div className="min-w-0 space-y-3 pt-1">
              {productsState.kind === 'idle' || productsState.kind === 'loading' ? (
                renderLoadingSkeleton('products')
              ) : productsState.kind === 'unconnected' ? (
                renderUnconnectedState(productsState.httpStatus, copy.products.unconnectedTitle, copy.products.unconnectedBody, () => retryTab('products'), {
                  listRecheck: 'products',
                })
              ) : productsState.kind === 'error' ? (
                renderErrorState(productsState.reason, () => retryTab('products'), { listRetry: 'products' })
              ) : productsState.kind === 'empty' ? (
                renderEmptyState(copy.products.emptyTitle, copy.products.emptyBody, '/mobile/products', copy.products.emptyAction)
              ) : productsSlice ? (
                <div data-list-state="ready" className="min-w-0 space-y-3">
                  {/* biome-ignore lint/a11y/noRedundantRoles: Safari strips list semantics when list-style is reset */}
                  <ul role="list" data-products-list="" className="space-y-2.5">
                    {productsSlice.pageItems.map((product) => (
                      <li
                        key={`${product.refCode}-${product.slug}`}
                        data-product-card={product.refCode}
                        className="min-w-0 space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <p className="text-sm font-semibold text-ink [overflow-wrap:anywhere]">{product.nameDisplay}</p>
                            <p className="text-xs text-ink-muted [overflow-wrap:anywhere]">
                              {product.categoryDisplay ?? copy.products.categoryFallback}
                              {product.skuDisplay ? ` · ${copy.products.skuLabel}: ${product.skuDisplay}` : ''}
                              {product.modelDisplay ? ` · ${copy.products.modelLabel}: ${product.modelDisplay}` : ''}
                            </p>
                          </div>
                          <span className="rounded-[var(--radius-pill)] bg-surface-muted px-2.5 py-0.5 text-xs font-medium text-ink">
                            {copy.products.statuses[product.status]}
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 text-xs text-ink-muted">
                          <span className="rounded-[var(--radius-control)] border border-line bg-surface px-2 py-0.5">
                            {copy.products.priceModes[product.priceDisplay]}
                          </span>
                          <span className="tabular-nums">
                            {copy.products.confirmedFactsLabel}: {product.confirmedFactCount}
                          </span>
                          {product.expiredFactCount > 0 ? (
                            <span className="font-medium text-warn tabular-nums">
                              {copy.products.expiredFactsLabel}: {product.expiredFactCount}
                            </span>
                          ) : null}
                          <span className="tabular-nums">
                            {copy.products.localesLabel}: {product.localesCount}
                          </span>
                          <span className="font-mono text-ink-subtle">{product.refCode}</span>
                        </div>

                        <div className="pt-1">
                          <Link
                            href="/mobile/products"
                            className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-3.5 text-xs font-medium text-brand hover:bg-surface-hover"
                          >
                            {copy.products.publishEntry}
                          </Link>
                        </div>
                      </li>
                    ))}
                  </ul>
                  {renderPagination('products', productsSlice.currentPage, productsSlice.totalPages, productsSlice.totalItems)}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>

        {/* Panel M12: Assets 3-Column Grid (/api/merchant/assets) */}
        <div role="tabpanel" aria-labelledby={tabIdMap.assets} data-lists-panel="assets" hidden={activeTab !== 'assets'}>
          {activeTab === 'assets' ? (
            <div className="min-w-0 space-y-3 pt-1">
              {assetsState.kind === 'idle' || assetsState.kind === 'loading' ? (
                renderLoadingSkeleton('assets')
              ) : assetsState.kind === 'unconnected' ? (
                renderUnconnectedState(assetsState.httpStatus, copy.assets.unconnectedTitle, copy.assets.unconnectedBody, () => retryTab('assets'), {
                  listRecheck: 'assets',
                })
              ) : assetsState.kind === 'error' ? (
                renderErrorState(assetsState.reason, () => retryTab('assets'), { listRetry: 'assets' })
              ) : assetsState.kind === 'empty' ? (
                renderEmptyState(copy.assets.emptyTitle, copy.assets.emptyBody, '/assets', copy.assets.emptyAction)
              ) : assetsSlice ? (
                <div data-list-state="ready" className="min-w-0 space-y-3">
                  {/* biome-ignore lint/a11y/noRedundantRoles: Safari strips list semantics on CSS Grid lists */}
                  <ul role="list" data-assets-grid="" className="grid grid-cols-3 gap-2">
                    {assetsSlice.pageItems.map((asset) => (
                      <li
                        key={asset.refCode}
                        data-asset-card={asset.refCode}
                        className="flex min-w-0 flex-col justify-between rounded-[var(--radius-control)] border border-line bg-canvas p-2.5"
                      >
                        <div className="flex aspect-square w-full flex-col items-center justify-center rounded-[calc(var(--radius-control)-2px)] bg-surface-muted p-1.5 text-center">
                          <span className="rounded-[var(--radius-pill)] bg-surface px-2 py-0.5 text-xs font-semibold text-ink">
                            {copy.assets.mediaKinds[asset.mediaKind]}
                          </span>
                          <span className="mt-1 font-mono text-xs text-ink-subtle">{asset.refCode}</span>
                        </div>
                        <div className="mt-2 min-w-0 space-y-1">
                          <p className="text-xs font-medium text-ink [overflow-wrap:anywhere]">{asset.titleDisplay}</p>
                          <p className="text-xs text-ink-muted [overflow-wrap:anywhere]">
                            {copy.assets.sourceKinds[asset.sourceKind]}
                            {asset.sizeLabel ? ` · ${asset.sizeLabel}` : ''}
                          </p>
                        </div>
                      </li>
                    ))}
                  </ul>
                  {renderPagination('assets', assetsSlice.currentPage, assetsSlice.totalPages, assetsSlice.totalItems)}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      </section>

      {/* Card 2: RM09 Due Deal Follow-ups (/api/crm/deals/due-followups?throughOn=YYYY-MM-DD) */}
      <section
        data-rm09-followups=""
        className="min-w-0 space-y-3.5 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]"
      >
        <div className="min-w-0 space-y-1">
          <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">{copy.followUps.title}</h2>
          <p className="text-xs leading-relaxed text-ink-muted [overflow-wrap:anywhere]">{copy.followUps.scope}</p>
        </div>

        <div className="min-w-0">
          <form
            method="get"
            action="/mobile/lists"
            noValidate
            onSubmit={handleThroughOnSubmit}
            className="grid grid-cols-1 gap-2.5 sm:grid-cols-[1fr_auto] sm:items-end"
          >
            <div className="min-w-0 space-y-1">
              <label htmlFor={throughOnInputId} className="block text-xs font-medium text-ink">
                {copy.followUps.dateLabel}
              </label>
              <input
                id={throughOnInputId}
                name="throughOn"
                type="date"
                required
                min="0001-01-01"
                max="9999-12-31"
                autoComplete="off"
                value={throughOnInput}
                onChange={(event) => {
                  setThroughOnInput(event.target.value)
                  if (throughOnError) setThroughOnError(null)
                }}
                aria-invalid={throughOnError ? 'true' : 'false'}
                aria-describedby={throughOnError ? throughOnErrorId : undefined}
                className="ui-interactive min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas px-3 text-sm text-ink aria-invalid:border-danger"
              />
            </div>
            <Button type="submit" variant="outline" data-followups-apply="" className="min-h-11 w-full sm:w-auto">
              {copy.followUps.applyDate}
            </Button>
          </form>
          {throughOnError ? (
            <p id={throughOnErrorId} data-followups-date-error="" role="alert" className="mt-1.5 text-xs text-danger [overflow-wrap:anywhere]">
              {throughOnError}
            </p>
          ) : null}
        </div>

        {followUpsState.kind === 'loading' ? (
          renderLoadingSkeleton('followups')
        ) : followUpsState.kind === 'unconnected' ? (
          renderUnconnectedState(
            followUpsState.httpStatus,
            copy.followUps.unconnectedTitle,
            copy.followUps.unconnectedBody,
            () => setFollowUpsReloadKey((n) => n + 1),
            { followUpsRecheck: true },
          )
        ) : followUpsState.kind === 'error' ? (
          renderErrorState(followUpsState.reason, () => setFollowUpsReloadKey((n) => n + 1), { followUpsRetry: true })
        ) : followUpsState.kind === 'empty' ? (
          renderEmptyState(copy.followUps.emptyTitle, copy.followUps.emptyBody, null, null, true)
        ) : (
          /* biome-ignore lint/a11y/noRedundantRoles: Safari strips list semantics when list-style is reset */
          <ul role="list" data-followups-list="" className="space-y-2">
            {followUpsState.items.map((deal) => (
              <li
                key={deal.refCode}
                data-followup-item={deal.refCode}
                className="flex min-w-0 flex-wrap items-center justify-between gap-2.5 rounded-[var(--radius-control)] border border-line bg-canvas p-3"
              >
                <div className="min-w-0 flex-1 space-y-0.5 [overflow-wrap:anywhere]">
                  <p className="text-sm font-medium text-ink">{deal.summaryDisplay ?? `${copy.followUps.dealPrefix} ${deal.refCode}`}</p>
                  <p className="text-xs text-ink-muted tabular-nums">
                    {copy.followUps.dueDateLabel}: <span className="font-mono font-medium text-ink">{deal.expectedNextFollowUpOn}</span>
                    {' · '}
                    <span className="font-mono text-ink-subtle">{deal.refCode}</span>
                  </p>
                </div>
                <Link
                  href="/customers/reschedule"
                  className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-3 text-xs font-medium text-brand hover:bg-surface-hover"
                >
                  {copy.followUps.rescheduleAction}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      <CustomerHandoverDialog
        open={handoverOpen}
        onOpenChange={setHandoverOpen}
        copy={copy}
        contact={handoverTarget}
        members={effectiveHandoverMembers}
        onHandoverSuccess={handleHandoverSuccess}
      />
    </div>
  )
}

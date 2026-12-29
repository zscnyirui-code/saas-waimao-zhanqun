'use client'

import Link from 'next/link'
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Icon } from '@/components/icons'
import { LIST_PAGE_SIZE, listQuery } from '@/components/list-cap'
import { ReaderTime } from '@/components/local-time'
import { Button } from '@/components/ui/button'
import { SkeletonCard, SkeletonTable } from '@/components/ui/skeleton'
import { merchantMoney } from '@/lib/money'
// 商户后台收款请求工作台：直连 /api/payment-requests 真库读写、后端全状态筛选、诚实沙盒/线下水单状态展示、三态容错与无障碍详情抽屉闭环。
import { FULL_PAYMENT_LABEL, shownPaymentLabel } from '@/lib/payment-label'
import { cn } from '@/lib/utils'
import { buyerMailNotice } from './buyer-payment-mail'
import { PaymentCreateDialog } from './payment-create-dialog'
import { PaymentDetailDrawer, type VerifiedLiveStatusPatch } from './payment-detail-drawer'
import { getPaymentCopy } from './payment-messages'
import {
  countByPaymentStatus,
  EMPTY_PAYMENT_CHANNELS,
  filterPaymentRequests,
  formatUtcTimestamp,
  PAYMENT_FILTER_KEYS,
  type PaymentChannelsSnapshot,
  type PaymentFilterKey,
  type PaymentQuoteSummaryItem,
  type PaymentRequestViewItem,
  type PaymentWorkbenchSnapshot,
  shownPaymentStatus,
} from './payment-model'
import { PaymentEnvironmentBadge, PaymentStatusBadge } from './payment-status-badge'

export interface PaymentRequestsWorkbenchProps {
  readonly locale: string
  readonly initialSnapshot?: PaymentWorkbenchSnapshot | null
  /** Status tab already applied by the server */
  readonly status?: PaymentFilterKey
  /** The rows are a server search or status filter, so no rows does not mean no requests */
  readonly serverFiltered?: boolean
}

/** Status tabs of a list longer than one page are filtered by the server, so they reach older requests */
function openStatus(key: PaymentFilterKey) {
  const params = new URLSearchParams(listQuery())
  params.delete('page')
  if (key === 'ALL') params.delete('status')
  else params.set('status', key)
  window.location.assign(params.size ? `/payments?${params}` : '/payments')
}

type LoadPhase = 'loading' | 'ready' | 'error'
type ErrorKind = 'generic' | 'forbidden' | 'unauthenticated'

function resolveMilestoneKindLabel(kind: string, copy: ReturnType<typeof getPaymentCopy>): string {
  const upper = kind.trim().toUpperCase()
  if (upper === 'SAMPLE_FEE') return copy.milestones.SAMPLE_FEE
  if (upper === 'DEPOSIT') return copy.milestones.DEPOSIT
  if (upper === 'BALANCE') return copy.milestones.BALANCE
  return copy.milestones.CUSTOM
}

export function PaymentRequestsWorkbench({ locale, initialSnapshot, status, serverFiltered = false }: PaymentRequestsWorkbenchProps) {
  const copy = getPaymentCopy(locale)
  const searchInputId = useId()
  const tableCaptionId = useId()

  const hasInitial = initialSnapshot !== undefined && initialSnapshot !== null
  const [phase, setPhase] = useState<LoadPhase>(hasInitial ? 'ready' : 'loading')
  const [errorKind, setErrorKind] = useState<ErrorKind>('generic')
  const [refreshing, setRefreshing] = useState(false)

  const [rows, setRows] = useState<readonly PaymentRequestViewItem[]>(() => (hasInitial ? initialSnapshot.paymentRequests : []))
  const [channels, setChannels] = useState<PaymentChannelsSnapshot>(() => (hasInitial ? initialSnapshot.channels : EMPTY_PAYMENT_CHANNELS))
  const [quotes, setQuotes] = useState<readonly PaymentQuoteSummaryItem[]>(() => (hasInitial && initialSnapshot.quotes ? initialSnapshot.quotes : []))

  const [totals, setTotals] = useState({
    all: initialSnapshot?.paymentRequestTotal ?? 0,
    byStatus: initialSnapshot?.paymentStatusCounts ?? {},
  })

  const [statusFilter, setStatusFilter] = useState<PaymentFilterKey>(status ?? 'ALL')
  const [searchQuery, setSearchQuery] = useState('')
  const [activeRequestId, setActiveRequestId] = useState<string | null>(null)
  const [createOpen, setCreateOpen] = useState(false)

  const rootRef = useRef<HTMLDivElement>(null)
  const createTriggerRef = useRef<HTMLButtonElement>(null)
  const lastOpenerIdRef = useRef<string | null>(null)

  const loadPaymentRequests = useCallback(async (mode: 'initial' | 'refresh') => {
    if (mode === 'initial') {
      setPhase('loading')
    } else {
      setRefreshing(true)
    }
    setErrorKind('generic')

    try {
      const res = await fetch(`/api/payment-requests${listQuery()}`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
      })

      if (!res.ok) {
        if (res.status === 401) setErrorKind('unauthenticated')
        else if (res.status === 403) setErrorKind('forbidden')
        else setErrorKind('generic')
        setPhase('error')
        return
      }

      const payload = (await res.json()) as {
        quotes?: readonly PaymentQuoteSummaryItem[]
        paymentRequests?: readonly PaymentRequestViewItem[]
        channels?: PaymentChannelsSnapshot
        paymentRequestTotal?: number
        paymentStatusCounts?: Record<string, number>
      }

      setTotals({ all: payload.paymentRequestTotal ?? 0, byStatus: payload.paymentStatusCounts ?? {} })

      setRows(Array.isArray(payload.paymentRequests) ? payload.paymentRequests : [])
      if (payload.channels) {
        setChannels(payload.channels)
      }
      // what each quote still takes changes with every request
      if (payload.quotes) setQuotes(payload.quotes)
      setPhase('ready')
    } catch {
      setErrorKind('generic')
      setPhase('error')
    } finally {
      setRefreshing(false)
    }
  }, [])

  useEffect(() => {
    if (initialSnapshot === undefined || initialSnapshot === null) {
      void loadPaymentRequests('initial')
    }
  }, [initialSnapshot, loadPaymentRequests])

  // Beyond one page, or with a server status filter, the figures come from the database
  const counts = useMemo(() => {
    const local = countByPaymentStatus(rows)
    if (!status && totals.all <= rows.length) return local
    for (const key of PAYMENT_FILTER_KEYS) local[key] = key === 'ALL' ? totals.all : (totals.byStatus[key] ?? 0)
    return local
  }, [rows, status, totals])
  const serverTabs = Boolean(status) || totals.all > LIST_PAGE_SIZE
  const filteredRows = useMemo(() => filterPaymentRequests(rows, statusFilter, searchQuery), [rows, statusFilter, searchQuery])

  const activeItem = useMemo(() => (activeRequestId ? (rows.find((item) => item.id === activeRequestId) ?? null) : null), [rows, activeRequestId])

  function openDetailForRow(requestId: string) {
    lastOpenerIdRef.current = requestId
    const openerBtn = rootRef.current?.querySelector<HTMLButtonElement>(`button[data-payment-open-id="${requestId}"]`)
    if (openerBtn && document.activeElement !== openerBtn) {
      openerBtn.focus()
    }
    setActiveRequestId(requestId)
  }

  const handleReturnDrawerFocus = useCallback(() => {
    const targetId = lastOpenerIdRef.current
    if (!targetId) return
    const btn = rootRef.current?.querySelector<HTMLButtonElement>(`button[data-payment-open-id="${targetId}"]`)
    if (btn?.isConnected && !btn.disabled && !btn.hidden) {
      btn.focus()
    }
  }, [])

  const handleStatusVerified = useCallback((requestId: string, patch: VerifiedLiveStatusPatch) => {
    setRows((prev) =>
      prev.map((row) =>
        row.id === requestId
          ? {
              ...row,
              status: patch.status,
              livemode: patch.livemode,
              expiresAtIso: patch.expiresAtIso,
              statusChangedAtIso: patch.statusChangedAtIso,
            }
          : row,
      ),
    )
  }, [])

  const [mailNotice, setMailNotice] = useState<{ readonly requestId: string; readonly state: string } | null>(null)

  const handleCreated = useCallback(
    async (created: PaymentRequestViewItem, milestoneCount?: number, buyerMail?: string) => {
      setMailNotice(buyerMail ? { requestId: created.id, state: buyerMail } : null)
      await loadPaymentRequests('refresh')
      // 刚建的分期计划：让尾款（#2）不用刷新页面就能选
      if (milestoneCount) setQuotes((prev) => prev.map((q) => (q.id === created.quoteId ? { ...q, milestoneCount } : q)))
    },
    [loadPaymentRequests],
  )

  const errorMessage =
    errorKind === 'forbidden' ? copy.states.errorForbidden : errorKind === 'unauthenticated' ? copy.states.errorUnauthenticated : copy.states.errorDescription

  return (
    <div ref={rootRef} className="mx-auto w-full min-w-0 max-w-6xl space-y-6">
      <header className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 space-y-1.5">
          <h1 className="sr-only md:not-sr-only type-h1 text-ink">{copy.pageTitle}</h1>
          <p className="type-body text-ink-muted">{copy.pageSubtitle}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            data-payments-action="refresh"
            aria-busy={refreshing || undefined}
            disabled={phase === 'loading' || refreshing}
            onClick={() => void loadPaymentRequests('refresh')}
            className="ui-press-outline min-h-11"
          >
            {refreshing ? copy.actions.refreshingList : copy.actions.refreshList}
          </Button>
          <Button asChild variant="outline" className="ui-press-outline min-h-11">
            <Link href="/quotes">{copy.actions.goToQuotes}</Link>
          </Button>
          {phase === 'error' && errorKind === 'forbidden' ? null : (
            <Button
              ref={createTriggerRef}
              type="button"
              variant="default"
              data-payments-action="open-create"
              onClick={() => setCreateOpen(true)}
              className="ui-press-primary min-h-11"
            >
              {copy.actions.createRequest}
            </Button>
          )}
        </div>
      </header>

      {/* kept in the document so that the line is announced when it appears */}
      <div role="status">
        {mailNotice ? (
          <p data-buyer-mail-notice={mailNotice.state} className="rounded-[var(--radius-control)] border border-line bg-surface px-4 py-3 type-body text-ink">
            {buyerMailNotice(locale, mailNotice.state)}{' '}
            <Link href={`/quotes/payments/${mailNotice.requestId}`} className="inline-flex min-h-11 items-center underline">
              {locale === 'en' ? 'Open payment request' : '打开收款单'}
            </Link>
          </p>
        ) : null}
      </div>

      <section className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] bg-info-soft px-2.5 py-0.5 text-xs font-medium text-info">
            <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
            {copy.honestyBannerBadge}
          </span>
        </div>
        <p className="mt-1.5 text-xs leading-5 text-ink-muted">{copy.honestyBannerText}</p>
      </section>

      {phase === 'ready' ? (
        <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
            <p className="type-caption text-ink-muted">{copy.metrics.totalTitle}</p>
            <p className="type-metric mt-1 text-ink">{counts.ALL}</p>
            <p className="type-caption mt-1 text-ink-subtle">{copy.metrics.totalHint}</p>
          </div>
          <div className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
            <p className="type-caption text-ink-muted">{copy.metrics.pendingTitle}</p>
            <p className="type-metric mt-1 text-warn">{counts.PENDING}</p>
            <p className="type-caption mt-1 text-ink-subtle">{copy.metrics.pendingHint}</p>
          </div>
          <div className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
            <p className="type-caption text-ink-muted">{copy.metrics.reviewTitle}</p>
            <p className="type-metric mt-1 text-info">{counts.PROCESSING}</p>
            <p className="type-caption mt-1 text-ink-subtle">{copy.metrics.reviewHint}</p>
          </div>
          <div className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
            <p className="type-caption text-ink-muted">{copy.metrics.completedTitle}</p>
            <p className="type-metric mt-1 text-ink">{counts.SUCCEEDED}</p>
            <p className="type-caption mt-1 text-ink-subtle">{copy.metrics.completedHint}</p>
          </div>
        </section>
      ) : null}

      {/* The tabs carry counts: without a list they would be invented zeros */}
      {phase === 'ready' ? (
        <form
          action="/payments"
          method="get"
          onSubmit={(event) => event.preventDefault()}
          className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]"
        >
          <fieldset className="flex flex-wrap items-center gap-2">
            <legend className="sr-only">{copy.filters.groupAriaLabel}</legend>
            {PAYMENT_FILTER_KEYS.map((key) => {
              const active = statusFilter === key
              return (
                <button
                  key={key}
                  type="button"
                  data-status-filter={key}
                  aria-pressed={active}
                  onClick={() => (serverTabs ? openStatus(key) : setStatusFilter(key))}
                  className={cn(
                    'ui-interactive inline-flex min-h-11 items-center gap-1.5 rounded-[var(--radius-control)] border px-3 py-1.5 text-sm font-medium',
                    active ? 'border-brand bg-brand-soft text-brand' : 'border-line bg-canvas text-ink-muted hover:bg-surface-hover hover:text-ink',
                  )}
                >
                  <span>{copy.filters.tabs[key]}</span>
                  <span className="rounded-[var(--radius-pill)] bg-surface px-1.5 py-0.5 text-xs tabular-nums text-ink-muted">{counts[key]}</span>
                </button>
              )
            })}
          </fieldset>

          <div className="flex flex-col gap-1.5 sm:max-w-md">
            <label htmlFor={searchInputId} className="type-caption font-medium text-ink-muted">
              {copy.filters.searchLabel}
            </label>
            <input
              id={searchInputId}
              type="search"
              name="q"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={copy.filters.searchPlaceholder}
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-canvas px-3 text-sm text-ink"
            />
          </div>
        </form>
      ) : null}

      {phase === 'loading' ? (
        <section
          data-payments-state="loading"
          aria-busy="true"
          aria-label={copy.states.loadingTitle}
          className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
        >
          <progress aria-label={copy.states.loadingTitle} className="sr-only" />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <SkeletonCard lines={2} label={copy.states.loadingTitle} className="min-w-0 motion-reduce:animate-none" />
            <SkeletonCard lines={2} label={copy.states.loadingTitle} className="min-w-0 motion-reduce:animate-none" />
            <SkeletonCard lines={2} label={copy.states.loadingTitle} className="min-w-0 motion-reduce:animate-none" />
          </div>
          <SkeletonTable rows={4} columns={5} label={copy.states.loadingDescription} className="min-w-0 motion-reduce:animate-none" />
        </section>
      ) : phase === 'error' ? (
        <section data-payments-state="error" className="rounded-[var(--radius-card)] border border-danger/30 bg-surface p-6 shadow-[var(--shadow-card)]">
          <div role="alert" className="space-y-4">
            <div className="flex items-start gap-3">
              <span aria-hidden="true" className="inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-danger-soft text-danger">
                <Icon name="alertTriangle" size={20} />
              </span>
              <div className="min-w-0 flex-1 space-y-1">
                <p className="type-caption font-medium text-danger">{copy.states.errorBadge}</p>
                <h2 className="type-h2 text-ink">{copy.states.errorTitle}</h2>
                <p className="type-body text-ink-muted">{errorMessage}</p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-3 border-t border-line pt-4">
              <Button
                type="button"
                variant="default"
                data-payments-action="retry"
                onClick={() => void loadPaymentRequests('initial')}
                className="ui-press-primary min-h-11"
              >
                {copy.actions.retryLoad}
              </Button>
            </div>
          </div>
        </section>
      ) : rows.length === 0 && !serverFiltered ? (
        <section data-payments-state="empty" className="rounded-[var(--radius-card)] border border-line bg-surface p-8 text-center shadow-[var(--shadow-card)]">
          <div className="mx-auto max-w-md space-y-3">
            <h2 className="type-h2 text-ink">{copy.states.emptyTitle}</h2>
            <p className="type-body text-ink-muted">{copy.states.emptyDescription}</p>
            <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
              <Button type="button" variant="default" onClick={() => setCreateOpen(true)} className="ui-press-primary min-h-11">
                {copy.actions.createRequest}
              </Button>
              <Button asChild variant="outline" className="ui-press-outline min-h-11">
                <Link href="/quotes">{copy.actions.goToQuotes}</Link>
              </Button>
            </div>
          </div>
        </section>
      ) : filteredRows.length === 0 ? (
        <section
          data-payments-state="filter-empty"
          className="rounded-[var(--radius-card)] border border-line bg-surface p-8 text-center shadow-[var(--shadow-card)]"
        >
          <div className="mx-auto max-w-md space-y-3">
            <h2 className="type-h2 text-ink">{copy.states.filterEmptyTitle}</h2>
            <p className="type-body text-ink-muted">{copy.states.filterEmptyDescription}</p>
            <div className="pt-2">
              <Button
                type="button"
                variant="outline"
                data-payments-action="reset-filters"
                onClick={() => {
                  if (serverFiltered) window.location.assign('/payments')
                  setStatusFilter('ALL')
                  setSearchQuery('')
                }}
                className="ui-press-outline min-h-11"
              >
                {copy.actions.resetFilters}
              </Button>
            </div>
          </div>
        </section>
      ) : (
        <section data-payments-state="ready" className="overflow-hidden rounded-[var(--radius-card)] border border-line bg-surface shadow-[var(--shadow-card)]">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-canvas px-4 py-2.5">
            <span className="type-caption text-ink-muted">{copy.table.originalCurrencyNote}</span>
          </div>

          <section aria-labelledby={tableCaptionId} className="w-full max-w-full overflow-x-auto">
            <table className="w-full border-collapse text-left max-md:block">
              <caption id={tableCaptionId} className="sr-only">
                {copy.table.caption}
              </caption>
              <thead className="border-b border-line bg-canvas max-md:hidden">
                <tr>
                  <th scope="col" className="type-caption px-4 py-3 font-medium text-ink-muted">
                    {copy.table.columns.quoteAndMilestone}
                  </th>
                  <th scope="col" className="type-caption px-4 py-3 font-medium text-ink-muted">
                    {copy.table.columns.amount}
                  </th>
                  <th scope="col" className="type-caption px-4 py-3 font-medium text-ink-muted">
                    {copy.table.columns.methodAndEnv}
                  </th>
                  <th scope="col" className="type-caption px-4 py-3 font-medium text-ink-muted">
                    {copy.table.columns.status}
                  </th>
                  <th scope="col" className="type-caption px-4 py-3 font-medium text-ink-muted">
                    {copy.table.columns.expiresAt}
                  </th>
                  <th scope="col" className="type-caption px-4 py-3 text-right font-medium text-ink-muted">
                    {copy.table.columns.action}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line max-md:block max-md:space-y-3 max-md:divide-y-0 max-md:p-3">
                {filteredRows.map((row) => (
                  <tr
                    key={row.id}
                    data-payment-row-id={row.id}
                    onClick={(event) => {
                      const target = event.target as HTMLElement | null
                      if (target?.closest('button, a')) return
                      openDetailForRow(row.id)
                    }}
                    className="ui-interactive cursor-pointer hover:bg-surface-hover max-md:block max-md:rounded-[var(--radius-card)] max-md:border max-md:border-line max-md:p-3.5"
                  >
                    <th scope="row" className="px-4 py-3.5 align-middle font-normal max-md:block max-md:px-0 max-md:py-1.5">
                      <div className="min-w-0 space-y-0.5">
                        <p className="type-body-strong text-ink">{row.quoteNumber ?? copy.table.unnumberedQuote}</p>
                        <p className="type-caption text-ink-muted">
                          {row.label === FULL_PAYMENT_LABEL
                            ? `#${row.milestoneSeq} · ${shownPaymentLabel(row.label, locale)}`
                            : `#${row.milestoneSeq} · ${resolveMilestoneKindLabel(row.milestoneKind, copy)} · ${row.label}`}
                        </p>
                      </div>
                    </th>
                    <td
                      data-col-label={copy.table.columns.amount}
                      className="px-4 py-3.5 align-middle max-md:flex max-md:items-center max-md:justify-between max-md:gap-2 max-md:px-0 max-md:py-1.5 max-md:before:text-xs max-md:before:text-ink-muted max-md:before:content-[attr(data-col-label)]"
                    >
                      <span className="type-body-strong tabular-nums text-ink">{merchantMoney(row.amountMinor, row.currency)}</span>
                    </td>
                    <td
                      data-col-label={copy.table.columns.methodAndEnv}
                      className="px-4 py-3.5 align-middle max-md:flex max-md:flex-wrap max-md:items-center max-md:justify-between max-md:gap-2 max-md:px-0 max-md:py-1.5 max-md:before:text-xs max-md:before:text-ink-muted max-md:before:content-[attr(data-col-label)]"
                    >
                      <div className="flex flex-col items-start gap-1 max-md:items-end">
                        <span className="type-caption text-ink">
                          {row.method === 'PSP'
                            ? row.provider
                              ? `${copy.methods.PSP} (${row.provider})`
                              : copy.methods.PSP
                            : row.method === 'BANK_TRANSFER'
                              ? copy.methods.BANK_TRANSFER
                              : copy.methods.PAYMENT_LINK}
                        </span>
                        <PaymentEnvironmentBadge method={row.method} livemode={row.livemode} copy={copy} />
                      </div>
                    </td>
                    <td
                      data-col-label={copy.table.columns.status}
                      className="px-4 py-3.5 align-middle max-md:flex max-md:items-center max-md:justify-between max-md:gap-2 max-md:px-0 max-md:py-1.5 max-md:before:text-xs max-md:before:text-ink-muted max-md:before:content-[attr(data-col-label)]"
                    >
                      <PaymentStatusBadge status={shownPaymentStatus(row)} method={row.method} livemode={row.livemode} copy={copy} />
                    </td>
                    <td
                      data-col-label={copy.table.columns.expiresAt}
                      className="px-4 py-3.5 align-middle max-md:flex max-md:items-center max-md:justify-between max-md:gap-2 max-md:px-0 max-md:py-1.5 max-md:before:text-xs max-md:before:text-ink-muted max-md:before:content-[attr(data-col-label)]"
                    >
                      <span className="type-caption tabular-nums text-ink-muted">
                        <ReaderTime value={formatUtcTimestamp(row.expiresAtIso)} />
                      </span>
                    </td>
                    <td className="px-4 py-3.5 text-right align-middle max-md:block max-md:px-0 max-md:pt-2 max-md:pb-0">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        data-payment-open-id={row.id}
                        onClick={() => openDetailForRow(row.id)}
                        className="ui-press-outline min-h-11 max-md:w-full"
                      >
                        <span>{copy.actions.viewDetails}</span>
                        <Icon name="chevronRight" size={16} />
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </section>
      )}

      <PaymentDetailDrawer
        locale={locale}
        item={activeItem}
        copy={copy}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setActiveRequestId(null)
        }}
        onReturnFocus={handleReturnDrawerFocus}
        onStatusVerified={handleStatusVerified}
      />

      <PaymentCreateDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        copy={copy}
        locale={locale}
        plannedQuoteIds={new Set(rows.map((row) => row.quoteId))}
        quotes={quotes}
        channels={channels}
        returnFocusRef={createTriggerRef}
        onCreated={handleCreated}
      />
    </div>
  )
}

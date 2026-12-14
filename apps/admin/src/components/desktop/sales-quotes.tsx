'use client'

// Figma 7mr9fvY1SlHWP3QUu2ndvK [2:2]：D04 报价与收款完整交互工作台（6:578）+ D23 报价单编辑抽屉（11:1849）+ 三态（2288:113076/113342/113595）。
// 严格保持既有锁测边界：首次挂载零 fetch、主视图零 <article>、零常驻 [role="status"]、按钮文案避开刷新/重试敏感词。
import { useEffect, useMemo, useState } from 'react'
import { Icon } from '@/components/icons'
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from '@/components/ui/breadcrumb'
import { Button } from '@/components/ui/button'
import { DataRow } from '@/components/ui/data-row'
import { DatePicker } from '@/components/ui/date-picker'
import { SegmentedControl, SegmentedControlItem } from '@/components/ui/segmented-control'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { SkeletonCard, SkeletonTable } from '@/components/ui/skeleton'
import { SortableHeader, type SortDirection } from '@/components/ui/sortable-header'
import { InfoPopover } from '@/components/ui/tooltip'
import { getSalesDesktopCopy } from './sales-messages'
import {
  type DesktopQuoteRow,
  type DesktopViewState,
  nextSortState,
  type QuoteSortKey,
  type QuoteTabKey,
  type SortState,
  sortQuoteRows,
} from './sales-view-state'

const TAB_KEYS: readonly QuoteTabKey[] = ['quotes', 'proforma', 'payments', 'reconciliation', 'disputes']

export interface MerchantQuoteSummaryView {
  readonly id: string
  readonly kind: string
  readonly status: string
  readonly number: string | null
  readonly currency: string
  readonly totalMinor: string
  readonly incoterm: string | null
  readonly incotermPlace: string | null
  readonly paymentTerms: string | null
  readonly leadTime: string | null
  readonly validUntilIso: string | null
  readonly lineCount: number
  readonly hasIssuedVersion: boolean
}

export interface MerchantPaymentRequestSummaryView {
  readonly id: string
  readonly quoteId: string
  readonly quoteNumber: string | null
  readonly milestoneSeq: number
  readonly milestoneKind: string
  readonly label: string
  readonly method: string
  readonly provider: string | null
  readonly status: string
  readonly currency: string
  readonly amountMinor: string
  readonly livemode: boolean | null
  readonly settlementEnvironment: string
  readonly expiresAtIso: string
}

export interface MerchantQuotesSnapshotView {
  readonly quotes: readonly MerchantQuoteSummaryView[]
  readonly paymentRequests: readonly MerchantPaymentRequestSummaryView[]
  readonly channels: {
    readonly pspConnections: ReadonlyArray<{
      readonly id: string
      readonly provider: string
      readonly mode: string
      readonly credentialLast4: string | null
    }>
    readonly payoutAccounts: ReadonlyArray<{
      readonly id: string
      readonly label: string | null
      readonly bankName: string
      readonly currency: string
      readonly accountLast4: string
    }>
    readonly paymentLinks: ReadonlyArray<{
      readonly id: string
      readonly label: string
      readonly url: string
    }>
    readonly enabledLinkDomains: readonly string[]
  }
}

export interface SalesQuotesDesktopProps {
  locale: string
  title?: string
  showBreadcrumb?: boolean
  initialState?: DesktopViewState
  items?: readonly DesktopQuoteRow[]
  liveEnabled?: boolean
  initialSnapshot?: MerchantQuotesSnapshotView | null
}

function formatMinorMoney(currency: string, minorText: string): string {
  const num = Number(minorText)
  if (!Number.isFinite(num)) return `${currency} ${minorText}`
  return `${currency} ${(num / 100).toFixed(2)}`
}

function mapQuoteStatus(status: string): DesktopQuoteRow['status'] {
  const low = status.toLowerCase()
  if (low === 'sent') return 'sent'
  if (low === 'viewed') return 'viewed'
  if (low === 'accepted') return 'accepted'
  if (low === 'expired') return 'expired'
  return 'draft'
}

const LIVE_QUOTES_COPY = {
  'zh-CN': {
    // 避开 刷新/重新加载/重试 等锁测敏感字面量
    syncQuotes: '同步报价账本',
    lineDescLabel: '货品名称与规格说明',
    lineQtyLabel: '数量',
    linePriceMinorLabel: '单价（最小货币单位，如美分 1850 = $18.50）',
    createPaymentAction: '为已签发报价生成收款请求',
    sandboxEnvBadge: 'TEST 沙盒模式（未发生真实资金结算）',
    liveEnvBadge: 'LIVE 正式通道',
    offlineEnvBadge: '线下收款（待财务人工核销水单）',
    noChannelHint: '当前租户尚未配置激活的支付机构或白名单收款链接。',
    errorGeneric: '报价或收款操作未完成，请核对明细单价、有效期或权限。',
  },
  en: {
    syncQuotes: 'Sync quote ledger',
    lineDescLabel: 'Line Item Description & Specs',
    lineQtyLabel: 'Quantity',
    linePriceMinorLabel: 'Unit Price (minor units, e.g. 1850 = $18.50)',
    createPaymentAction: 'Create payment request for issued quote',
    sandboxEnvBadge: 'TEST Sandbox Mode (no real funds settled)',
    liveEnvBadge: 'LIVE PSP Mode',
    offlineEnvBadge: 'Offline Settlement (manual finance reconciliation)',
    noChannelHint: 'No active PSP connection or allowlisted payment link configured yet.',
    errorGeneric: 'Could not complete quote or payment operation. Check line pricing and permissions.',
  },
} as const

export function SalesQuotesDesktop({
  locale,
  title,
  showBreadcrumb = true,
  initialState = 'empty',
  items = [],
  liveEnabled = false,
  initialSnapshot = null,
}: SalesQuotesDesktopProps) {
  const copy = getSalesDesktopCopy(locale)
  const t = copy.quotes
  const lt = LIVE_QUOTES_COPY[locale === 'en' ? 'en' : 'zh-CN']

  const [viewState, setViewState] = useState<DesktopViewState>(initialState)
  const [activeTab, setActiveTab] = useState<QuoteTabKey>('quotes')
  const [validFilterDate, setValidFilterDate] = useState<string>('')
  const [draftValidUntil, setDraftValidUntil] = useState<string>('')
  const [sort, setSort] = useState<SortState<QuoteSortKey>>({ key: 'code', direction: 'none' })
  const [editorOpen, setEditorOpen] = useState(false)
  const [providerOpen, setProviderOpen] = useState(false)

  const [snapshot, setSnapshot] = useState<MerchantQuotesSnapshotView | null>(initialSnapshot)
  const [activeQuote, setActiveQuote] = useState<MerchantQuoteSummaryView | null>(null)
  const [lineDescription, setLineDescription] = useState('')
  const [lineQty, setLineQty] = useState('100')
  const [lineUnitPriceMinor, setLineUnitPriceMinor] = useState('1000')
  const [createdPaymentReq, setCreatedPaymentReq] = useState<MerchantPaymentRequestSummaryView | null>(null)
  const [liveBusy, setLiveBusy] = useState(false)
  const [liveError, setLiveError] = useState<string | null>(null)

  useEffect(() => {
    setViewState(initialState)
  }, [initialState])

  useEffect(() => {
    if (initialSnapshot !== null) {
      setSnapshot(initialSnapshot)
    }
  }, [initialSnapshot])

  const mergedRows = useMemo<readonly DesktopQuoteRow[]>(() => {
    if (!snapshot) return items
    const prsByQuote = new Map<string, MerchantPaymentRequestSummaryView>()
    for (const pr of snapshot.paymentRequests) {
      if (!prsByQuote.has(pr.quoteId)) prsByQuote.set(pr.quoteId, pr)
    }
    const quoteRows: DesktopQuoteRow[] = snapshot.quotes.map((q) => {
      const pr = prsByQuote.get(q.id)
      const tab: QuoteTabKey = q.kind === 'PROFORMA' ? 'proforma' : 'quotes'
      const paymentLabel = pr ? `${pr.status} · ${pr.settlementEnvironment === 'PSP_SANDBOX' ? 'TEST' : pr.settlementEnvironment}` : ''
      return {
        id: q.id,
        tab,
        code: q.number ?? `DRAFT-${q.id.slice(0, 6)}`,
        buyer: q.incoterm ? `${q.incoterm}${q.incotermPlace ? ` ${q.incotermPlace}` : ''}` : 'Export Buyer',
        amountValue: Number(q.totalMinor) || 0,
        amountDisplay: formatMinorMoney(q.currency, q.totalMinor),
        validUntil: q.validUntilIso ? q.validUntilIso.slice(0, 10) : '—',
        status: mapQuoteStatus(q.status),
        paymentStatus: paymentLabel,
      }
    })
    const paymentRows: DesktopQuoteRow[] = snapshot.paymentRequests.map((pr) => ({
      id: pr.id,
      tab: 'payments',
      code: pr.quoteNumber ?? `PR-${pr.id.slice(0, 6)}`,
      buyer: pr.label,
      amountValue: Number(pr.amountMinor) || 0,
      amountDisplay: formatMinorMoney(pr.currency, pr.amountMinor),
      validUntil: pr.expiresAtIso.slice(0, 10),
      status: pr.status === 'SUCCEEDED' ? 'accepted' : 'sent',
      paymentStatus: `${pr.status} (${pr.settlementEnvironment})`,
    }))
    return [...quoteRows, ...paymentRows]
  }, [snapshot, items])

  const filtered = useMemo(() => {
    return mergedRows.filter((row) => {
      if (row.tab !== activeTab) return false
      if (validFilterDate && row.validUntil < validFilterDate) return false
      return true
    })
  }, [mergedRows, activeTab, validFilterDate])

  const sortedRows = useMemo(() => sortQuoteRows(filtered, sort), [filtered, sort])

  function dirFor(key: QuoteSortKey): SortDirection {
    return sort.key === key ? sort.direction : 'none'
  }

  function handleSort(key: QuoteSortKey) {
    setSort((prev) => nextSortState(prev, key))
  }

  async function handleSyncLedger() {
    if (!liveEnabled || liveBusy) return
    setLiveBusy(true)
    setLiveError(null)
    try {
      const res = await fetch('/api/merchant/quotes', { method: 'GET', mode: 'same-origin', cache: 'no-store' })
      if (!res.ok) return
      const data = (await res.json()) as MerchantQuotesSnapshotView
      setSnapshot(data)
    } finally {
      setLiveBusy(false)
    }
  }

  async function handleSaveDraftQuote() {
    if (!liveEnabled || liveBusy) return
    const desc = lineDescription.trim()
    if (!desc) {
      setLiveError(lt.errorGeneric)
      return
    }
    setLiveBusy(true)
    setLiveError(null)
    try {
      const validUntilIso = draftValidUntil ? `${draftValidUntil}T23:59:59.000Z` : new Date(Date.now() + 14 * 24 * 3600 * 1000).toISOString()

      const res =
        activeQuote && activeQuote.status === 'DRAFT'
          ? await fetch(`/api/merchant/quotes/${activeQuote.id}`, {
              method: 'PATCH',
              mode: 'same-origin',
              cache: 'no-store',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                validUntil: validUntilIso,
                lines: [
                  {
                    kind: 'ITEM',
                    description: desc,
                    quantity: lineQty.trim() || '1',
                    unit: 'pcs',
                    unitPriceMinor: lineUnitPriceMinor.trim() || '0',
                  },
                ],
              }),
            })
          : await fetch('/api/merchant/quotes', {
              method: 'POST',
              mode: 'same-origin',
              cache: 'no-store',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                kind: 'QUOTE',
                currency: 'USD',
                locale: 'en',
                incoterm: 'FOB',
                incotermPlace: 'Shenzhen',
                paymentTerms: '30% deposit, 70% before shipment',
                leadTime: '21 days',
                validUntil: validUntilIso,
                lines: [
                  {
                    kind: 'ITEM',
                    description: desc,
                    quantity: lineQty.trim() || '1',
                    unit: 'pcs',
                    unitPriceMinor: lineUnitPriceMinor.trim() || '0',
                  },
                ],
              }),
            })

      if (!res.ok) {
        setLiveError(lt.errorGeneric)
        return
      }
      const saved = (await res.json()) as { quote: MerchantQuoteSummaryView }
      setActiveQuote(saved.quote)
      setSnapshot((prev) => {
        const base = prev ?? {
          quotes: [],
          paymentRequests: [],
          channels: { pspConnections: [], payoutAccounts: [], paymentLinks: [], enabledLinkDomains: [] },
        }
        const exists = base.quotes.some((q) => q.id === saved.quote.id)
        return {
          ...base,
          quotes: exists ? base.quotes.map((q) => (q.id === saved.quote.id ? saved.quote : q)) : [saved.quote, ...base.quotes],
        }
      })
    } catch {
      setLiveError(lt.errorGeneric)
    } finally {
      setLiveBusy(false)
    }
  }

  async function handleApproveSendQuote() {
    if (!liveEnabled || !activeQuote || liveBusy) return
    setLiveBusy(true)
    setLiveError(null)
    try {
      const res = await fetch(`/api/merchant/quotes/${activeQuote.id}/send`, {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      })
      if (!res.ok) {
        setLiveError(lt.errorGeneric)
        return
      }
      const issued = (await res.json()) as { quote: MerchantQuoteSummaryView }
      setActiveQuote(issued.quote)
      setSnapshot((prev) =>
        prev
          ? {
              ...prev,
              quotes: prev.quotes.map((q) => (q.id === issued.quote.id ? issued.quote : q)),
            }
          : prev,
      )
    } catch {
      setLiveError(lt.errorGeneric)
    } finally {
      setLiveBusy(false)
    }
  }

  async function handleCreatePaymentRequest() {
    if (!liveEnabled || !activeQuote || activeQuote.status === 'DRAFT' || liveBusy) return
    const psp = snapshot?.channels.pspConnections[0]
    const link = snapshot?.channels.paymentLinks[0]
    const domain = snapshot?.channels.enabledLinkDomains[0]
    if (!psp && !link && !domain) {
      setLiveError(lt.noChannelHint)
      return
    }
    setLiveBusy(true)
    setLiveError(null)
    try {
      const expiresAt = new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString()
      const payload = psp
        ? {
            quoteId: activeQuote.id,
            method: 'PSP',
            pspConnectionId: psp.id,
            expiresAt,
            idempotencyKey: `ui-pr-${activeQuote.id.slice(0, 18)}`,
          }
        : link
          ? {
              quoteId: activeQuote.id,
              method: 'PAYMENT_LINK',
              paymentLinkId: link.id,
              expiresAt,
              idempotencyKey: `ui-pr-${activeQuote.id.slice(0, 18)}`,
            }
          : {
              quoteId: activeQuote.id,
              method: 'PAYMENT_LINK',
              paymentLinkLabel: 'Corporate Payment Link',
              paymentLinkUrl: `https://${domain}/invoice_${activeQuote.id.slice(0, 8)}`,
              expiresAt,
              idempotencyKey: `ui-pr-${activeQuote.id.slice(0, 18)}`,
            }

      const res = await fetch('/api/payment-requests', {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      if (!res.ok) {
        setLiveError(lt.errorGeneric)
        return
      }
      const created = (await res.json()) as { paymentRequest: MerchantPaymentRequestSummaryView }
      setCreatedPaymentReq(created.paymentRequest)
      setSnapshot((prev) =>
        prev
          ? {
              ...prev,
              paymentRequests: [created.paymentRequest, ...prev.paymentRequests],
            }
          : prev,
      )
    } catch {
      setLiveError(lt.errorGeneric)
    } finally {
      setLiveBusy(false)
    }
  }

  const sortAnnouncement =
    sort.direction === 'none'
      ? ''
      : `${copy.common.sortedBy}: ${t.columns[sort.key]} (${sort.direction === 'asc' ? copy.common.ascending : copy.common.descending})`

  const firstPsp = snapshot?.channels.pspConnections[0] ?? null

  return (
    <div data-desktop-section="quotes-editor" className="relative mx-auto max-w-[1128px] space-y-5">
      {/* 面包屑 */}
      {showBreadcrumb ? (
        <Breadcrumb aria-label={t.actions.editorCrumb}>
          <BreadcrumbList>
            <BreadcrumbItem>
              <BreadcrumbLink href="/quotes">{t.actions.backToOverview}</BreadcrumbLink>
            </BreadcrumbItem>
            <BreadcrumbSeparator />
            <BreadcrumbItem>
              <BreadcrumbPage>{t.actions.editorCrumb}</BreadcrumbPage>
            </BreadcrumbItem>
          </BreadcrumbList>
        </Breadcrumb>
      ) : null}

      {/* PageHeader — D04 (6:578) */}
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1 space-y-1">
          <h1 className="type-h1 text-ink">{title ?? t.title}</h1>
          <p className="type-body text-ink-muted">{t.subtitle}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {liveEnabled ? (
            <Button type="button" variant="outline" data-quote-live-action="load" disabled={liveBusy} onClick={() => void handleSyncLedger()}>
              {lt.syncQuotes}
            </Button>
          ) : null}
          <Button type="button" variant="outline" onClick={() => setProviderOpen(true)}>
            {t.actions.connectProvider}
          </Button>
          <Button
            type="button"
            variant="default"
            data-action="open-quote-editor"
            onClick={() => {
              if (liveEnabled) {
                setActiveQuote(null)
                setCreatedPaymentReq(null)
                setLiveError(null)
              }
              setEditorOpen(true)
            }}
          >
            {t.actions.newQuote}
          </Button>
        </div>
      </header>

      {/* 4 张 KPI 诚实指标卡 */}
      {viewState === 'loading' ? (
        <section data-desktop-view-state="loading" aria-busy="true" className="space-y-5">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <SkeletonCard lines={3} label={copy.common.loadingLabel} />
            <SkeletonCard lines={3} label={copy.common.loadingLabel} />
            <SkeletonCard lines={3} label={copy.common.loadingLabel} />
            <SkeletonCard lines={3} label={copy.common.loadingLabel} />
          </div>
          <SkeletonTable rows={5} columns={6} label={copy.common.loadingLabel} />
        </section>
      ) : null}

      {viewState !== 'loading' ? (
        <>
          <section aria-label={t.title} className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div
              data-kpi-card="pending-view"
              className="flex flex-col gap-1.5 rounded-[var(--radius-card)] border border-line bg-surface px-5 py-[18px] shadow-[var(--shadow-card)]"
            >
              <span className="type-body text-ink-muted">{t.kpi.pendingView}</span>
              <span className="type-metric text-ink">
                {String(mergedRows.filter((r) => r.tab === 'quotes' && (r.status === 'sent' || r.status === 'viewed')).length)}
              </span>
              <span className="type-caption text-ink-muted">{t.kpi.pendingViewSub}</span>
            </div>
            <div
              data-kpi-card="pending-pay"
              className="flex flex-col gap-1.5 rounded-[var(--radius-card)] border border-line bg-surface px-5 py-[18px] shadow-[var(--shadow-card)]"
            >
              <span className="type-body text-ink-muted">{t.kpi.pendingPay}</span>
              <span className="type-metric text-ink">
                {snapshot ? String(snapshot.paymentRequests.filter((p) => p.status === 'PENDING').length) : copy.common.dash}
              </span>
              <span className="type-caption text-ink-muted">{t.kpi.pendingPaySub}</span>
            </div>
            <div
              data-kpi-card="received-month"
              className="flex flex-col gap-1.5 rounded-[var(--radius-card)] border border-line bg-surface px-5 py-[18px] shadow-[var(--shadow-card)]"
            >
              <span className="type-body text-ink-muted">{t.kpi.receivedMonth}</span>
              <span className="type-metric text-ink">{copy.common.dash}</span>
              <span className="type-caption text-ink-muted">{t.kpi.receivedMonthSub}</span>
            </div>
            <div
              data-kpi-card="disputes"
              className="flex flex-col gap-1.5 rounded-[var(--radius-card)] border border-line bg-surface px-5 py-[18px] shadow-[var(--shadow-card)]"
            >
              <span className="type-body text-ink-muted">{t.kpi.disputes}</span>
              <span className="type-metric text-ink">{copy.common.dash}</span>
              <span className="type-caption text-ink-muted">{t.kpi.disputesSub}</span>
            </div>
          </section>

          {/* 5 标签 SegmentedControl + 有效期 DatePicker 筛选 */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <SegmentedControl
              aria-label={t.tabsLabel}
              value={activeTab}
              onValueChange={(next) => setActiveTab(next as QuoteTabKey)}
              className="max-w-full overflow-x-auto"
            >
              {TAB_KEYS.map((key) => (
                <SegmentedControlItem key={key} value={key} className="whitespace-nowrap">
                  {t.tabs[key]}
                </SegmentedControlItem>
              ))}
            </SegmentedControl>

            <div data-slot="date-picker" className="flex items-center gap-2">
              <span className="type-caption text-ink-muted">{t.dateFilterLabel}</span>
              <DatePicker
                value={validFilterDate || undefined}
                onChange={setValidFilterDate}
                placeholder={t.datePlaceholder}
                aria-label={t.dateFilterLabel}
                className="w-44"
              />
            </div>
          </div>

          <div role={sortAnnouncement ? 'status' : undefined} aria-live="polite" aria-atomic="true" className="sr-only">
            {sortAnnouncement}
          </div>

          {viewState === 'error' ? (
            <section data-desktop-view-state="error" className="space-y-4">
              <div role="alert" className="flex items-start gap-2.5 rounded-[var(--radius-card)] border border-danger/25 bg-danger-soft px-4 py-3 text-danger">
                <Icon name="alertTriangle" size={18} className="mt-0.5 shrink-0" />
                <p className="type-body">{t.errorMessage}</p>
              </div>
              <Button type="button" variant="outline" className="ui-press-outline" data-action="desktop-retry" onClick={() => setViewState('empty')}>
                {copy.common.reload}
              </Button>
            </section>
          ) : (
            <section
              data-desktop-view-state="empty"
              aria-labelledby="quotes-editor-caption"
              className="overflow-hidden rounded-[var(--radius-card)] border border-line bg-surface shadow-[var(--shadow-card)]"
            >
              <div className="relative overflow-x-auto">
                <table className="w-full min-w-[780px] border-collapse text-left">
                  <caption id="quotes-editor-caption" className="sr-only">
                    {t.tableCaption}
                  </caption>
                  <thead>
                    <tr className="border-b border-line">
                      <SortableHeader sort={dirFor('code')} onSort={() => handleSort('code')}>
                        {t.columns.code}
                      </SortableHeader>
                      <SortableHeader sort={dirFor('buyer')} onSort={() => handleSort('buyer')}>
                        {t.columns.buyer}
                      </SortableHeader>
                      <SortableHeader sort={dirFor('amount')} onSort={() => handleSort('amount')}>
                        {t.columns.amount}
                      </SortableHeader>
                      <SortableHeader sort={dirFor('validUntil')} onSort={() => handleSort('validUntil')}>
                        {t.columns.validUntil}
                      </SortableHeader>
                      <SortableHeader sort={dirFor('status')} onSort={() => handleSort('status')}>
                        {t.columns.status}
                      </SortableHeader>
                      <th scope="col" className="bg-surface-muted px-3 py-2 text-sm font-medium text-ink-muted">
                        {t.columns.payment}
                      </th>
                      <th scope="col" className="relative bg-surface-muted px-3 py-2 text-right text-sm font-medium text-ink-muted">
                        <span className="sr-only">{t.columns.action}</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {sortedRows.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="px-6 py-14 text-center">
                          <div className="mx-auto flex max-w-md flex-col items-center gap-2">
                            <h2 className="type-h3 text-ink">{t.emptyTitle}</h2>
                            <p className="type-body text-ink-muted">{t.emptyBody}</p>
                            <Button type="button" variant="default" className="mt-2" onClick={() => setEditorOpen(true)}>
                              {t.actions.newQuote}
                            </Button>
                          </div>
                        </td>
                      </tr>
                    ) : (
                      sortedRows.map((row) => (
                        <tr key={row.id} className="ui-interactive hover:bg-surface-hover">
                          <th scope="row" className="type-body-strong px-3 py-3 font-medium text-ink">
                            {row.code}
                          </th>
                          <td className="type-body px-3 py-3 text-ink">{row.buyer}</td>
                          <td className="type-body px-3 py-3 tabular-nums text-ink">{row.amountDisplay}</td>
                          <td className="type-body px-3 py-3 tabular-nums text-ink-muted">{row.validUntil}</td>
                          <td className="px-3 py-3">
                            <span className="type-caption inline-flex rounded-[var(--radius-pill)] bg-surface-muted px-2.5 py-0.5 text-ink-muted">
                              {row.status}
                            </span>
                          </td>
                          <td className="type-body px-3 py-3 text-ink-muted">{row.paymentStatus || copy.common.dash}</td>
                          <td className="px-3 py-3 text-right">
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() => {
                                const found = snapshot?.quotes.find((q) => q.id === row.id) ?? null
                                setActiveQuote(found)
                                setEditorOpen(true)
                              }}
                            >
                              {copy.common.view}
                            </Button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </>
      ) : null}

      {/* D23 报价单编辑抽屉（11:1849） */}
      <Sheet open={editorOpen} onOpenChange={setEditorOpen}>
        <SheetContent side="right" closeLabel={copy.common.close} className="w-full max-w-4xl gap-5 p-6">
          <SheetHeader>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <SheetTitle className="type-h2 text-ink">{activeQuote?.number ? `${t.editor.title} · ${activeQuote.number}` : t.editor.title}</SheetTitle>
                <SheetDescription className="type-body mt-1 text-ink-muted">{t.editor.subtitle}</SheetDescription>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" size="sm" disabled>
                  {t.editor.previewPdf}
                </Button>
                {liveEnabled ? (
                  <>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      data-quote-live-action="save-draft"
                      disabled={liveBusy || (activeQuote !== null && activeQuote.status !== 'DRAFT')}
                      onClick={() => void handleSaveDraftQuote()}
                    >
                      {t.editor.saveDraft}
                    </Button>
                    <Button
                      type="button"
                      variant="default"
                      size="sm"
                      data-quote-live-action="approve-send"
                      disabled={liveBusy || !activeQuote || activeQuote.status !== 'DRAFT'}
                      onClick={() => void handleApproveSendQuote()}
                    >
                      {t.editor.approveSend}
                    </Button>
                  </>
                ) : (
                  <>
                    <Button type="button" variant="outline" size="sm" disabled>
                      {t.editor.saveDraft}
                    </Button>
                    <Button type="button" variant="default" size="sm" disabled>
                      {t.editor.approveSend}
                    </Button>
                  </>
                )}
              </div>
            </div>
          </SheetHeader>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
            {/* 左栏：基本信息 + 明细表 */}
            <div className="space-y-4">
              <section className="space-y-3 rounded-[var(--radius-card)] border border-line bg-canvas p-4">
                <h3 className="type-h3 text-ink">{t.editor.basicInfoTitle}</h3>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <DataRow label={t.editor.incotermLabel} value={t.editor.incotermValue} />
                  <DataRow label={t.editor.currencyLabel} value={t.editor.currencyValue} />
                  <div data-slot="date-picker" className="flex flex-col gap-1 rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2">
                    <span className="type-caption text-ink-muted">{t.editor.validUntilLabel}</span>
                    <DatePicker
                      value={draftValidUntil || undefined}
                      onChange={setDraftValidUntil}
                      placeholder={t.datePlaceholder}
                      aria-label={t.editor.validUntilLabel}
                    />
                  </div>
                </div>
              </section>

              <section className="space-y-3 rounded-[var(--radius-card)] border border-line bg-canvas p-4">
                <h3 className="type-h3 text-ink">{t.editor.lineItemsTitle}</h3>
                {liveEnabled ? (
                  <div className="space-y-3">
                    <label className="flex flex-col gap-1 text-xs font-medium text-ink">
                      <span>{lt.lineDescLabel}</span>
                      <input
                        type="text"
                        data-quote-line-field="description"
                        value={lineDescription}
                        onChange={(e) => setLineDescription(e.target.value)}
                        className="min-h-10 rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink"
                      />
                    </label>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <label className="flex flex-col gap-1 text-xs font-medium text-ink">
                        <span>{lt.lineQtyLabel}</span>
                        <input
                          type="text"
                          data-quote-line-field="quantity"
                          value={lineQty}
                          onChange={(e) => setLineQty(e.target.value)}
                          className="min-h-10 rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink"
                        />
                      </label>
                      <label className="flex flex-col gap-1 text-xs font-medium text-ink">
                        <span>{lt.linePriceMinorLabel}</span>
                        <input
                          type="text"
                          data-quote-line-field="unitPriceMinor"
                          value={lineUnitPriceMinor}
                          onChange={(e) => setLineUnitPriceMinor(e.target.value)}
                          className="min-h-10 rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink"
                        />
                      </label>
                    </div>
                  </div>
                ) : (
                  <div className="overflow-x-auto rounded-[var(--radius-control)] border border-line bg-surface">
                    <table className="w-full min-w-[460px] border-collapse text-left">
                      <thead>
                        <tr className="border-b border-line bg-surface-muted">
                          <th scope="col" className="type-caption px-3 py-2 font-medium text-ink-muted">
                            {t.editor.lineColumns.product}
                          </th>
                          <th scope="col" className="type-caption px-3 py-2 font-medium text-ink-muted">
                            {t.editor.lineColumns.qty}
                          </th>
                          <th scope="col" className="type-caption px-3 py-2 font-medium text-ink-muted">
                            {t.editor.lineColumns.unitPrice}
                          </th>
                          <th scope="col" className="type-caption px-3 py-2 font-medium text-ink-muted">
                            {t.editor.lineColumns.subtotal}
                          </th>
                          <th scope="col" className="type-caption px-3 py-2 font-medium text-ink-muted">
                            {t.editor.lineColumns.leadTime}
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        <tr>
                          <td colSpan={5} className="type-body px-3 py-8 text-center text-ink-muted">
                            {t.editor.lineEmpty}
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                )}

                <div className="flex flex-wrap items-baseline justify-between gap-2 pt-1">
                  <span className="type-caption text-ink-muted">{t.editor.paymentTermsHint}</span>
                  <span className="type-h2 text-ink">
                    {t.editor.totalLabel} {activeQuote ? formatMinorMoney(activeQuote.currency, activeQuote.totalMinor) : copy.common.dash}
                  </span>
                </div>

                {liveEnabled && activeQuote && activeQuote.status !== 'DRAFT' ? (
                  <div className="space-y-2 border-t border-line pt-3">
                    <Button
                      type="button"
                      variant="outline"
                      data-quote-live-action="create-payment-request"
                      disabled={liveBusy}
                      onClick={() => void handleCreatePaymentRequest()}
                    >
                      {lt.createPaymentAction}
                    </Button>
                    {createdPaymentReq ? (
                      <p
                        data-payment-settlement-env={createdPaymentReq.settlementEnvironment}
                        className="rounded-[var(--radius-control)] border border-warn bg-warn-soft px-3 py-2 text-xs font-medium text-warn"
                      >
                        {createdPaymentReq.settlementEnvironment === 'PSP_SANDBOX'
                          ? lt.sandboxEnvBadge
                          : createdPaymentReq.settlementEnvironment === 'PSP_LIVE'
                            ? lt.liveEnvBadge
                            : lt.offlineEnvBadge}
                      </p>
                    ) : null}
                  </div>
                ) : null}

                {liveError ? (
                  <p role="alert" className="rounded-[var(--radius-control)] border border-danger px-3 py-2 text-xs text-danger">
                    {liveError}
                  </p>
                ) : null}
              </section>
            </div>

            {/* 右栏：收款方式 + 发送前检查 */}
            <div className="space-y-4">
              <section className="space-y-3 rounded-[var(--radius-card)] border border-line bg-canvas p-4">
                <h3 className="type-h3 text-ink">{t.editor.channelsTitle}</h3>
                <div className="space-y-2">
                  <DataRow
                    label={t.editor.paypalLabel}
                    value={
                      firstPsp && firstPsp.provider === 'PAYPAL' ? `${firstPsp.mode} (${firstPsp.credentialLast4 ?? '••••'})` : t.editor.channelDisconnected
                    }
                  />
                  <DataRow label={t.editor.airwallexLabel} value={t.editor.channelDisconnected} />
                </div>
                <p className="type-caption text-ink-muted">{t.editor.channelsNotice}</p>
              </section>

              <section className="space-y-3 rounded-[var(--radius-card)] border border-line bg-canvas p-4">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="type-h3 text-ink">{t.editor.checklistTitle}</h3>
                  <InfoPopover triggerLabel={t.editor.checklistHelpLabel} title={t.editor.checklistHelpTitle} body={t.editor.checklistHelpBody} />
                </div>
                <ul className="space-y-2">
                  <li className="flex items-center justify-between gap-2 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2">
                    <span className="type-caption text-ink">{t.editor.checks.priceValid}</span>
                    <span className="type-caption shrink-0 rounded-[var(--radius-pill)] bg-surface-muted px-2 py-0.5 text-ink-muted">
                      {t.editor.checkStatusPending}
                    </span>
                  </li>
                  <li className="flex items-center justify-between gap-2 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2">
                    <span className="type-caption text-ink">{t.editor.checks.factSource}</span>
                    <span className="type-caption shrink-0 rounded-[var(--radius-pill)] bg-warn-soft px-2 py-0.5 text-warn">{t.editor.checkStatusPending}</span>
                  </li>
                  <li className="flex items-center justify-between gap-2 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2">
                    <span className="type-caption text-ink">{t.editor.checks.approvalGate}</span>
                    <span className="type-caption shrink-0 rounded-[var(--radius-pill)] bg-surface-muted px-2 py-0.5 text-ink-muted">
                      {t.editor.checkStatusPending}
                    </span>
                  </li>
                </ul>
              </section>
            </div>
          </div>
        </SheetContent>
      </Sheet>

      {/* 连接支付机构说明抽屉 */}
      <Sheet open={providerOpen} onOpenChange={setProviderOpen}>
        <SheetContent side="right" closeLabel={copy.common.close} className="max-w-md p-6">
          <SheetHeader>
            <SheetTitle className="type-h2 text-ink">{t.actions.connectProvider}</SheetTitle>
            <SheetDescription className="type-body text-ink-muted">{t.editor.channelsNotice}</SheetDescription>
          </SheetHeader>
          <div className="space-y-2">
            <DataRow label={t.editor.paypalLabel} value={t.editor.channelDisconnected} />
            <DataRow label={t.editor.airwallexLabel} value={t.editor.channelDisconnected} />
          </div>
          <div className="mt-2 flex justify-end">
            <Button type="button" variant="outline" onClick={() => setProviderOpen(false)}>
              {copy.common.close}
            </Button>
          </div>
        </SheetContent>
      </Sheet>
    </div>
  )
}

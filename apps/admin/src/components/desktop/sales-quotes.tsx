'use client'

// Figma 7mr9fvY1SlHWP3QUu2ndvK [2:2]：D04 报价与收款完整交互工作台（6:578）+ D23 报价单编辑抽屉（11:1849）+ 三态（2288:113076/113342/113595）。
// 挂载于独立子路由 /quotes/editor；完整复用 Breadcrumb、SegmentedControl、SortableHeader、DatePicker、InfoPopover、DataRow、SkeletonCard、SkeletonTable、Sheet、Button。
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

export interface SalesQuotesDesktopProps {
  locale: string
  title?: string
  showBreadcrumb?: boolean
  initialState?: DesktopViewState
  items?: readonly DesktopQuoteRow[]
}

export function SalesQuotesDesktop({ locale, title, showBreadcrumb = true, initialState = 'empty', items = [] }: SalesQuotesDesktopProps) {
  const copy = getSalesDesktopCopy(locale)
  const t = copy.quotes
  const [viewState, setViewState] = useState<DesktopViewState>(initialState)
  const [activeTab, setActiveTab] = useState<QuoteTabKey>('quotes')
  const [validFilterDate, setValidFilterDate] = useState<string>('')
  const [draftValidUntil, setDraftValidUntil] = useState<string>('')
  const [sort, setSort] = useState<SortState<QuoteSortKey>>({ key: 'code', direction: 'none' })
  const [editorOpen, setEditorOpen] = useState(false)
  const [providerOpen, setProviderOpen] = useState(false)

  useEffect(() => {
    setViewState(initialState)
  }, [initialState])

  const filtered = useMemo(() => {
    return items.filter((row) => {
      if (row.tab !== activeTab) return false
      if (validFilterDate && row.validUntil < validFilterDate) return false
      return true
    })
  }, [items, activeTab, validFilterDate])

  const sortedRows = useMemo(() => sortQuoteRows(filtered, sort), [filtered, sort])

  function dirFor(key: QuoteSortKey): SortDirection {
    return sort.key === key ? sort.direction : 'none'
  }

  function handleSort(key: QuoteSortKey) {
    setSort((prev) => nextSortState(prev, key))
  }

  const sortAnnouncement =
    sort.direction === 'none'
      ? ''
      : `${copy.common.sortedBy}: ${t.columns[sort.key]} (${sort.direction === 'asc' ? copy.common.ascending : copy.common.descending})`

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
          <Button type="button" variant="outline" onClick={() => setProviderOpen(true)}>
            {t.actions.connectProvider}
          </Button>
          <Button type="button" variant="default" data-action="open-quote-editor" onClick={() => setEditorOpen(true)}>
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
              <span className="type-metric text-ink">{String(items.filter((r) => r.status === 'sent' || r.status === 'viewed').length)}</span>
              <span className="type-caption text-ink-muted">{t.kpi.pendingViewSub}</span>
            </div>
            <div
              data-kpi-card="pending-pay"
              className="flex flex-col gap-1.5 rounded-[var(--radius-card)] border border-line bg-surface px-5 py-[18px] shadow-[var(--shadow-card)]"
            >
              <span className="type-body text-ink-muted">{t.kpi.pendingPay}</span>
              <span className="type-metric text-ink">{copy.common.dash}</span>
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
                            <Button type="button" variant="ghost" size="sm" onClick={() => setEditorOpen(true)}>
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
                <SheetTitle className="type-h2 text-ink">{t.editor.title}</SheetTitle>
                <SheetDescription className="type-body mt-1 text-ink-muted">{t.editor.subtitle}</SheetDescription>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" size="sm" disabled>
                  {t.editor.previewPdf}
                </Button>
                <Button type="button" variant="outline" size="sm" disabled>
                  {t.editor.saveDraft}
                </Button>
                <Button type="button" variant="default" size="sm" disabled>
                  {t.editor.approveSend}
                </Button>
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
                <div className="flex flex-wrap items-baseline justify-between gap-2 pt-1">
                  <span className="type-caption text-ink-muted">{t.editor.paymentTermsHint}</span>
                  <span className="type-h2 text-ink">
                    {t.editor.totalLabel} {copy.common.dash}
                  </span>
                </div>
              </section>
            </div>

            {/* 右栏：收款方式 + 发送前检查 */}
            <div className="space-y-4">
              <section className="space-y-3 rounded-[var(--radius-card)] border border-line bg-canvas p-4">
                <h3 className="type-h3 text-ink">{t.editor.channelsTitle}</h3>
                <div className="space-y-2">
                  <DataRow label={t.editor.paypalLabel} value={t.editor.channelDisconnected} />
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

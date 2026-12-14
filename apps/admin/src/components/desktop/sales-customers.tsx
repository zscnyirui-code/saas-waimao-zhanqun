'use client'

// Figma 7mr9fvY1SlHWP3QUu2ndvK [2:2]：D03 客户与线索（6:329）+ D25 客户详情抽屉（26:2004）+ 三态（2288:112230/112522/112801）。
// 复用 SegmentedControl、SortableHeader、DataRow、ListItem、SkeletonTable、Breadcrumb、Sheet、Button 共用原语。
// 严格保持 /customers/import 与 /customers/follow-ups 在 DOM 中各唯一出现 1 次（兼容 adm-crm-due-followups-view 锁测）。
import Link from 'next/link'
import { type MouseEvent, useEffect, useMemo, useRef, useState } from 'react'
import { Icon } from '@/components/icons'
import { Breadcrumb, BreadcrumbItem, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from '@/components/ui/breadcrumb'
import { Button } from '@/components/ui/button'
import { DataRow, ListItem } from '@/components/ui/data-row'
import { SegmentedControl, SegmentedControlItem } from '@/components/ui/segmented-control'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { SkeletonTable } from '@/components/ui/skeleton'
import { SortableHeader, type SortDirection } from '@/components/ui/sortable-header'
import { getSalesDesktopCopy } from './sales-messages'
import {
  type CustomerSortKey,
  type CustomerStageFilter,
  type DesktopCustomerRow,
  type DesktopViewState,
  filterCustomerRows,
  nextSortState,
  type SortState,
  sortCustomerRows,
} from './sales-view-state'

const STAGE_KEYS: readonly CustomerStageFilter[] = ['all', 'active', 'newLead', 'won', 'dormant', 'blocked']

// 详情抽屉有多个入口，列表排序后也只回到实际打开它的按钮。
function useDrawerFocus() {
  const opener = useRef<HTMLButtonElement | null>(null)
  const openFrom = (open: () => void) => (event: MouseEvent<HTMLButtonElement>) => {
    opener.current = event.currentTarget
    open()
  }

  function restoreFocus(event: Event) {
    const button = opener.current
    if (!button) return
    // Radix 在卸载后通知；期间用户可能已经聚焦到另一处。
    const { activeElement, body } = button.ownerDocument
    if (activeElement && activeElement !== body) return
    opener.current = null
    if (!button.isConnected || button.disabled || button.closest('[hidden], [inert], [aria-disabled="true"], [aria-hidden="true"]')) return
    if (button.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) === false) return
    button.focus()
    if (button.ownerDocument.activeElement === button) event.preventDefault()
  }

  return { openFrom, restoreFocus }
}

export interface SalesCustomersDesktopProps {
  locale: string
  initialState?: DesktopViewState
  importHref: string
  importLabel: string
  followUpsHref: string
  followUpsLabel: string
  openDealsLabel?: string
  rescheduleDealsLabel?: string
  items?: readonly DesktopCustomerRow[]
}

export function SalesCustomersDesktop({
  locale,
  initialState = 'empty',
  importHref,
  importLabel,
  followUpsHref,
  followUpsLabel,
  openDealsLabel,
  rescheduleDealsLabel,
  items = [],
}: SalesCustomersDesktopProps) {
  const copy = getSalesDesktopCopy(locale)
  const t = copy.customers
  const [viewState, setViewState] = useState<DesktopViewState>(initialState)
  const [stage, setStage] = useState<CustomerStageFilter>('all')
  const [sort, setSort] = useState<SortState<CustomerSortKey>>({ key: 'company', direction: 'none' })
  const [detailTarget, setDetailTarget] = useState<DesktopCustomerRow | null>(null)
  const detailFocus = useDrawerFocus()
  const addFocus = useDrawerFocus()
  const [detailOpen, setDetailOpen] = useState(false)
  const [addOpen, setAddOpen] = useState(false)

  useEffect(() => {
    setViewState(initialState)
  }, [initialState])

  const counts = useMemo(() => {
    const map: Record<CustomerStageFilter, number> = {
      all: items.length,
      active: 0,
      newLead: 0,
      won: 0,
      dormant: 0,
      blocked: 0,
    }
    for (const row of items) {
      map[row.stage] += 1
    }
    return map
  }, [items])

  const visibleRows = useMemo(() => sortCustomerRows(filterCustomerRows(items, stage), sort), [items, stage, sort])

  function dirFor(key: CustomerSortKey): SortDirection {
    return sort.key === key ? sort.direction : 'none'
  }

  function handleSort(key: CustomerSortKey) {
    setSort((prev) => nextSortState(prev, key))
  }

  function openDetail(row: DesktopCustomerRow | null) {
    setDetailTarget(row)
    setDetailOpen(true)
  }

  const sortAnnouncement =
    sort.direction === 'none'
      ? ''
      : `${copy.common.sortedBy}: ${t.columns[sort.key]} (${sort.direction === 'asc' ? copy.common.ascending : copy.common.descending})`

  return (
    <div data-desktop-section="customers" className="relative mx-auto max-w-[1128px] space-y-5">
      {/* PageHeader — 移动端仅展示客户相关操作入口，桌面端呈现完整 D03 页头 */}
      <header className="mt-4 flex flex-wrap items-start justify-between gap-4 md:mt-0">
        <div className="hidden min-w-0 flex-1 space-y-1 md:block">
          <h1 className="type-h1 text-ink">{t.title}</h1>
          <p className="type-body text-ink-muted">{t.subtitle}</p>
        </div>
        <div className="mx-auto flex w-full max-w-2xl flex-wrap items-center gap-2 md:mx-0 md:w-auto md:max-w-none">
          <Button asChild variant="outline" className="min-h-11 w-full sm:w-auto md:min-h-9">
            <Link href={importHref}>{importLabel}</Link>
          </Button>
          <Button asChild variant="outline" className="min-h-11 w-full sm:w-auto md:min-h-9">
            <Link href={followUpsHref}>{followUpsLabel}</Link>
          </Button>
          {openDealsLabel && (
            <Button asChild variant="outline" className="min-h-11 w-full sm:w-auto md:min-h-9">
              <Link href="/customers/open-deals" prefetch={false}>
                {openDealsLabel}
              </Link>
            </Button>
          )}
          {rescheduleDealsLabel && (
            <Button asChild variant="outline" className="min-h-11 w-full sm:w-auto md:min-h-9">
              <Link href="/customers/reschedule" prefetch={false}>
                {rescheduleDealsLabel}
              </Link>
            </Button>
          )}
          <Button type="button" variant="default" className="hidden md:inline-flex" onClick={addFocus.openFrom(() => setAddOpen(true))}>
            {t.actions.addCustomer}
          </Button>
        </div>
      </header>

      {/* 桌面端主区（移动端使用页面中的 md:hidden MobileCollectionView） */}
      <div className="hidden space-y-5 md:block">
        {/* Filters — 6 态 SegmentedControl */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <SegmentedControl
            aria-label={t.filtersLabel}
            value={stage}
            onValueChange={(next) => setStage(next as CustomerStageFilter)}
            className="max-w-full overflow-x-auto"
          >
            {STAGE_KEYS.map((key) => (
              <SegmentedControlItem key={key} value={key} className="gap-1.5 whitespace-nowrap">
                <span>{t.filters[key]}</span>
                <span className="type-caption rounded-[var(--radius-pill)] bg-canvas px-1.5 py-0.5 tabular-nums text-ink-muted">{counts[key]}</span>
              </SegmentedControlItem>
            ))}
          </SegmentedControl>

          <Button
            type="button"
            variant="outline"
            size="sm"
            data-action="open-customer-detail"
            onClick={detailFocus.openFrom(() => openDetail(visibleRows[0] ?? null))}
          >
            {t.actions.inspectDetail}
          </Button>
        </div>

        {/* 排序播报（MWG sortable-table：单一视觉隐藏 role="status"） */}
        <div role="status" className="sr-only">
          {sortAnnouncement}
        </div>

        {viewState === 'loading' ? (
          <section data-desktop-view-state="loading" aria-busy="true">
            <SkeletonTable rows={6} columns={7} label={copy.common.loadingLabel} />
          </section>
        ) : null}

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
        ) : null}

        {viewState === 'empty' ? (
          <section
            data-desktop-view-state="empty"
            aria-labelledby="customers-table-caption"
            className="overflow-hidden rounded-[var(--radius-card)] border border-line bg-surface shadow-[var(--shadow-card)]"
          >
            <div className="relative overflow-x-auto">
              <table className="w-full min-w-[820px] border-collapse text-left">
                <caption id="customers-table-caption" className="sr-only">
                  {t.tableCaption}
                </caption>
                <thead>
                  <tr className="border-b border-line">
                    <SortableHeader sort={dirFor('company')} onSort={() => handleSort('company')}>
                      {t.columns.company}
                    </SortableHeader>
                    <SortableHeader sort={dirFor('contact')} onSort={() => handleSort('contact')}>
                      {t.columns.contact}
                    </SortableHeader>
                    <SortableHeader sort={dirFor('country')} onSort={() => handleSort('country')}>
                      {t.columns.country}
                    </SortableHeader>
                    <SortableHeader sort={dirFor('inquiries')} onSort={() => handleSort('inquiries')}>
                      {t.columns.inquiries}
                    </SortableHeader>
                    <SortableHeader sort={dirFor('revenue')} onSort={() => handleSort('revenue')}>
                      {t.columns.revenue}
                    </SortableHeader>
                    <SortableHeader sort={dirFor('lastInteraction')} onSort={() => handleSort('lastInteraction')}>
                      {t.columns.lastInteraction}
                    </SortableHeader>
                    <th scope="col" className="bg-surface-muted px-3 py-2 text-sm font-medium text-ink-muted">
                      {t.columns.tag}
                    </th>
                    <th scope="col" className="relative bg-surface-muted px-3 py-2 text-right text-sm font-medium text-ink-muted">
                      <span className="sr-only">{t.columns.action}</span>
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {visibleRows.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="px-6 py-14 text-center">
                        <div className="mx-auto flex max-w-md flex-col items-center gap-2">
                          <h2 className="type-h3 text-ink">{t.emptyTitle}</h2>
                          <p className="type-body text-ink-muted">{t.emptyBody}</p>
                        </div>
                      </td>
                    </tr>
                  ) : (
                    visibleRows.map((row) => (
                      <tr key={row.id} className="ui-interactive hover:bg-surface-hover">
                        <th scope="row" className="type-body-strong px-3 py-3 font-medium text-ink">
                          {row.company}
                        </th>
                        <td className="type-body px-3 py-3 text-ink">{row.contact}</td>
                        <td className="type-body px-3 py-3 text-ink-muted">{row.country}</td>
                        <td className="type-body px-3 py-3 tabular-nums text-ink">{row.inquiriesCount}</td>
                        <td className="type-body px-3 py-3 tabular-nums text-ink">{row.revenueDisplay || copy.common.dash}</td>
                        <td className="type-body px-3 py-3 text-ink-muted">{row.lastInteraction}</td>
                        <td className="px-3 py-3">
                          <span className="type-caption inline-flex rounded-[var(--radius-pill)] bg-surface-muted px-2.5 py-0.5 text-ink-muted">{row.tag}</span>
                        </td>
                        <td className="px-3 py-3 text-right">
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            data-action="open-customer-detail"
                            onClick={detailFocus.openFrom(() => openDetail(row))}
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
        ) : null}
      </div>

      {/* D25 客户详情抽屉（26:2004） */}
      <Sheet open={detailOpen} onOpenChange={setDetailOpen}>
        <SheetContent side="right" closeLabel={copy.common.close} onCloseAutoFocus={detailFocus.restoreFocus} className="w-full max-w-4xl gap-5 p-6">
          <SheetHeader>
            <Breadcrumb aria-label={t.detail.crumbFallback}>
              <BreadcrumbList>
                <BreadcrumbItem>
                  <span className="text-ink-muted">{t.detail.crumbRoot}</span>
                </BreadcrumbItem>
                <BreadcrumbSeparator />
                <BreadcrumbItem>
                  <BreadcrumbPage>{detailTarget?.company ?? t.detail.crumbFallback}</BreadcrumbPage>
                </BreadcrumbItem>
              </BreadcrumbList>
            </Breadcrumb>
            <div className="mt-2 flex flex-wrap items-start justify-between gap-3">
              <div>
                <SheetTitle className="type-h2 text-ink">{detailTarget?.company ?? t.detail.crumbFallback}</SheetTitle>
                <SheetDescription className="type-body mt-1 text-ink-muted">
                  {detailTarget ? `${detailTarget.country} · ${detailTarget.tag} · ${detailTarget.owner}` : t.detail.subtitleEmpty}
                </SheetDescription>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" size="sm" disabled={!detailTarget}>
                  {t.detail.actions.shareCard}
                </Button>
                <Button type="button" variant="outline" size="sm" disabled={!detailTarget}>
                  {t.detail.actions.exportData}
                </Button>
                <Button type="button" variant="default" size="sm" disabled={!detailTarget}>
                  {t.detail.actions.newQuote}
                </Button>
              </div>
            </div>
          </SheetHeader>

          {/* 4 张 KPI 指标卡 */}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <div data-kpi-card="revenue" className="flex flex-col gap-1.5 rounded-[var(--radius-card)] border border-line bg-canvas px-5 py-[18px]">
              <span className="type-body text-ink-muted">{t.detail.kpi.revenue}</span>
              <span className="type-metric text-ink">{detailTarget ? detailTarget.revenueDisplay : copy.common.dash}</span>
              <span className="type-caption text-ink-muted">{t.detail.kpi.revenueSub}</span>
            </div>
            <div data-kpi-card="inquiries" className="flex flex-col gap-1.5 rounded-[var(--radius-card)] border border-line bg-canvas px-5 py-[18px]">
              <span className="type-body text-ink-muted">{t.detail.kpi.inquiries}</span>
              <span className="type-metric text-ink">{detailTarget ? String(detailTarget.inquiriesCount) : copy.common.countZero}</span>
              <span className="type-caption text-ink-muted">{t.detail.kpi.inquiriesSub}</span>
            </div>
            <div data-kpi-card="accept-rate" className="flex flex-col gap-1.5 rounded-[var(--radius-card)] border border-line bg-canvas px-5 py-[18px]">
              <span className="type-body text-ink-muted">{t.detail.kpi.acceptRate}</span>
              <span className="type-metric text-ink">{copy.common.dash}</span>
              <span className="type-caption text-ink-muted">{t.detail.kpi.acceptRateSub}</span>
            </div>
            <div data-kpi-card="avg-pay" className="flex flex-col gap-1.5 rounded-[var(--radius-card)] border border-line bg-canvas px-5 py-[18px]">
              <span className="type-body text-ink-muted">{t.detail.kpi.avgPayDays}</span>
              <span className="type-metric text-ink">{copy.common.dash}</span>
              <span className="type-caption text-ink-muted">{t.detail.kpi.avgPayDaysSub}</span>
            </div>
          </div>

          {/* 752px / 360px 比例双栏：左往来记录时间轴，右联系人 + 公司信息 + 隐私 */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
            <section className="flex flex-col gap-3 rounded-[var(--radius-card)] border border-line bg-surface p-5">
              <h3 className="type-h3 text-ink">{t.detail.timelineTitle}</h3>
              <p className="type-body text-ink-muted">{t.detail.timelineEmpty}</p>
            </section>

            <div className="flex flex-col gap-4">
              <section className="rounded-[var(--radius-card)] border border-line bg-surface p-4">
                <h3 className="type-h3 mb-2 text-ink">{t.detail.contactsTitle}</h3>
                {detailTarget ? (
                  <ListItem title={detailTarget.contact} description={detailTarget.email} />
                ) : (
                  <ListItem title={t.detail.contactsEmptyTitle} description={t.detail.contactsEmptyDesc} />
                )}
              </section>

              <section className="space-y-2 rounded-[var(--radius-card)] border border-line bg-surface p-4">
                <h3 className="type-h3 text-ink">{t.detail.companyInfoTitle}</h3>
                <DataRow label={t.detail.companyFields.domain} value={detailTarget?.domain ?? copy.common.dash} />
                <DataRow label={t.detail.companyFields.country} value={detailTarget?.country ?? copy.common.dash} />
                <DataRow label={t.detail.companyFields.tag} value={detailTarget?.tag ?? copy.common.dash} />
                <DataRow label={t.detail.companyFields.source} value={detailTarget?.source ?? copy.common.dash} />
              </section>

              <section className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-4">
                <h3 className="type-h3 text-ink">{t.detail.privacyTitle}</h3>
                <p className="type-caption text-ink-muted">{t.detail.privacyBody}</p>
                <Button type="button" variant="danger" size="sm" disabled={!detailTarget}>
                  {t.detail.privacyAction}
                </Button>
              </section>
            </div>
          </div>
        </SheetContent>
      </Sheet>

      {/* 新增客户说明抽屉 */}
      <Sheet open={addOpen} onOpenChange={setAddOpen}>
        <SheetContent side="right" closeLabel={copy.common.close} onCloseAutoFocus={addFocus.restoreFocus} className="max-w-md p-6">
          <SheetHeader>
            <SheetTitle className="type-h2 text-ink">{t.addSheet.title}</SheetTitle>
            <SheetDescription className="type-body text-ink-muted">{t.addSheet.body}</SheetDescription>
          </SheetHeader>
          <div className="mt-2 flex justify-end">
            <Button type="button" variant="outline" onClick={() => setAddOpen(false)}>
              {copy.common.close}
            </Button>
          </div>
        </SheetContent>
      </Sheet>
    </div>
  )
}

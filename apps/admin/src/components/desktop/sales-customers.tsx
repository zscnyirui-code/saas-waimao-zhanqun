'use client'

import Link from 'next/link'
import { type FormEvent, type MouseEvent, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { AddCustomerForm } from '@/app/customers/add-customer'
import { CustomerTimeline } from '@/app/customers/customer-timeline'
import {
  buildCrmLiveSnapshot,
  buildPrivacyEraseAuditReceipt,
  buildPrivacyExportPackage,
  buildPrivacyExportReceipt,
  type CrmLiveErrorKind,
  type CrmLiveSnapshot,
  type CustomerPrivacyEraseReceipt,
  type CustomerPrivacyExportPackage,
  type CustomerPrivacyExportReceipt,
  classifyCrmHttpFailure,
  customerCrmFigures,
  deriveLiveCustomerRows,
  formatIsoCalendarDate,
  getCustomersCrmLiveCopy,
  getRequiredEraseConfirmPhrase,
  isErasePhraseExactMatch,
  isValidIsoCalendarDate,
  parseDueFollowUpsPayload,
  parseEditBaselinesPayload,
} from '@/app/customers/customers-crm-model'
import { formatCountryLabel } from '@/app/customers/directory/contacts-directory-model'
import { DrawerDuplicates } from '@/app/customers/drawer-duplicates'
import { DrawerPrivacy } from '@/app/customers/drawer-privacy'
import { Icon } from '@/components/icons'
import { Breadcrumb, BreadcrumbItem, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from '@/components/ui/breadcrumb'
import { Button } from '@/components/ui/button'
import { DataRow, ListItem } from '@/components/ui/data-row'
import { SegmentedControl, SegmentedControlItem } from '@/components/ui/segmented-control'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { SkeletonTable } from '@/components/ui/skeleton'
import { SortableHeader } from '@/components/ui/sortable-header'
import { useTableSort } from '@/components/ui/use-table-sort'
// Figma 7mr9fvY1SlHWP3QUu2ndvK [2:2]：D03 客户与线索（6:329）+ D25 客户详情抽屉（26:2004）+ 三态（2288:112230/112522/112801）。
// 复用 SegmentedControl、DataRow、ListItem、SkeletonTable、Breadcrumb、Sheet、Button 共用原语，结合原生 <dialog> 完成隐私导出与删除确认闭环。
// 严格保持主页面 /customers/import 与 /customers/follow-ups 在主区 DOM 中各唯一出现 1 次（100% 兼容既有 adm-crm-* 与 adm-desk-sales 锁测）。
import { contactSourceLabel } from '@/lib/inquiry-channel-label'
import { cn } from '@/lib/utils'
import { getSalesDesktopCopy } from './sales-messages'
import {
  type CustomerSortKey,
  type CustomerStageFilter,
  type DesktopCustomerRow,
  type DesktopViewState,
  filterCustomerRows,
  sortCustomerRows,
} from './sales-view-state'

const STAGE_KEYS: readonly CustomerStageFilter[] = ['all', 'active', 'newLead', 'won', 'lost', 'dormant', 'blocked']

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

const CUSTOMER_SORT_KEYS: readonly CustomerSortKey[] = ['company', 'contact', 'country', 'inquiries', 'revenue', 'lastInteraction']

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
  liveCrm?: boolean
  routeEntryGuard?: boolean
  throughOn?: string
  /** Set on the real page: export and erasure become recorded, authenticator-verified requests */
  privacyTenantId?: string
  /** The member may create quotes: the drawer then starts one for the open customer */
  canQuote?: boolean
  /** 没有导入权限的成员不给“新增客户”和导入入口 */
  canAdd?: boolean
  /** 跟进与商机基线接口要有回复询盘的权限 */
  canFollowUp?: boolean
  onPrivacyExport?: (pkg: CustomerPrivacyExportPackage) => void | Promise<void>
  onPrivacyErase?: (req: { customerId: string; company: string; confirmPhrase: string }) => void | Promise<void>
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
  liveCrm = false,
  routeEntryGuard = false,
  throughOn,
  privacyTenantId,
  canQuote,
  canAdd = true,
  canFollowUp = true,
  onPrivacyExport,
  onPrivacyErase,
}: SalesCustomersDesktopProps) {
  const copy = getSalesDesktopCopy(locale)
  const t = copy.customers
  const lc = getCustomersCrmLiveCopy(locale)

  const [viewState, setViewState] = useState<DesktopViewState>(initialState)
  const [stage, setStage] = useState<CustomerStageFilter>('all')
  const sort = useTableSort<DesktopCustomerRow, CustomerSortKey>({ columns: CUSTOMER_SORT_KEYS })
  const [detailTarget, setDetailTarget] = useState<DesktopCustomerRow | null>(null)
  const detailFocus = useDrawerFocus()
  const addFocus = useDrawerFocus()
  const [detailOpen, setDetailOpen] = useState(false)
  const [addOpen, setAddOpen] = useState(false)

  // 受控实时 CRM 状态（due-followups + edit-baselines）
  const [crmStatus, setCrmStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle')
  const [crmSnapshot, setCrmSnapshot] = useState<CrmLiveSnapshot | null>(null)
  const [crmErrorKind, setCrmErrorKind] = useState<CrmLiveErrorKind | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const reqSeqRef = useRef(0)

  const effectiveThroughOn = useMemo(() => (throughOn && isValidIsoCalendarDate(throughOn) ? throughOn : formatIsoCalendarDate()), [throughOn])

  // 隐私导出与删除原生 <dialog> 状态
  const uid = useId()
  const exportTitleId = `${uid}-export-title`
  const exportDescId = `${uid}-export-desc`
  const eraseTitleId = `${uid}-erase-title`
  const eraseDescId = `${uid}-erase-desc`
  const eraseInputId = `${uid}-erase-phrase`
  const eraseHintId = `${uid}-erase-hint`
  const eraseErrorId = `${uid}-erase-error`

  const exportDialogRef = useRef<HTMLDialogElement>(null)
  const eraseDialogRef = useRef<HTMLDialogElement>(null)
  const exportTriggerRef = useRef<HTMLButtonElement>(null)
  const eraseTriggerRef = useRef<HTMLButtonElement>(null)
  const exportConfirmBtnRef = useRef<HTMLButtonElement>(null)
  const eraseCancelBtnRef = useRef<HTMLButtonElement>(null)
  const eraseInputRef = useRef<HTMLInputElement>(null)
  const wasExportOpenRef = useRef(false)
  const wasEraseOpenRef = useRef(false)
  const nestedEscapeConsumedRef = useRef(false)

  const [exportDialogOpen, setExportDialogOpen] = useState(false)
  const [exportGeneratedAt, setExportGeneratedAt] = useState('')
  const [exportSubmitting, setExportSubmitting] = useState(false)
  const [exportError, setExportError] = useState<string | null>(null)
  const [exportReceipts, setExportReceipts] = useState<Record<string, CustomerPrivacyExportReceipt>>({})

  const [eraseDialogOpen, setEraseDialogOpen] = useState(false)
  const [erasePhrase, setErasePhrase] = useState('')
  const [eraseBlurTouched, setEraseBlurTouched] = useState(false)
  const [eraseSubmitAttempted, setEraseSubmitAttempted] = useState(false)
  const [eraseSubmitting, setEraseSubmitting] = useState(false)
  const [eraseError, setEraseError] = useState<string | null>(null)
  const [eraseReceipts, setEraseReceipts] = useState<Record<string, CustomerPrivacyEraseReceipt>>({})

  const [privacyAction, setPrivacyAction] = useState<'export' | 'erase' | null>(null)

  useEffect(() => {
    setViewState(initialState)
  }, [initialState])

  const loadLiveCrm = useCallback(async () => {
    if (!liveCrm || !canFollowUp) return
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    const seq = ++reqSeqRef.current

    setCrmStatus('loading')
    setCrmErrorKind(null)
    setViewState('loading')

    try {
      const [dueRes, baseRes] = await Promise.all([
        fetch(`/api/crm/deals/due-followups?throughOn=${encodeURIComponent(effectiveThroughOn)}`, {
          method: 'GET',
          mode: 'same-origin',
          cache: 'no-store',
          signal: controller.signal,
        }),
        fetch('/api/crm/deals/edit-baselines', {
          method: 'GET',
          mode: 'same-origin',
          cache: 'no-store',
          signal: controller.signal,
        }),
      ])

      if (controller.signal.aborted || seq !== reqSeqRef.current) return

      if (!dueRes.ok || !baseRes.ok) {
        setCrmSnapshot(null)
        setCrmErrorKind(classifyCrmHttpFailure(dueRes.status, baseRes.status))
        setCrmStatus('error')
        setViewState('error')
        return
      }

      const [duePayload, basePayload] = await Promise.all([dueRes.json(), baseRes.json()])
      if (controller.signal.aborted || seq !== reqSeqRef.current) return

      const dueItems = parseDueFollowUpsPayload(duePayload, effectiveThroughOn)
      const baseParsed = parseEditBaselinesPayload(basePayload)
      if (!dueItems || !baseParsed) {
        setCrmSnapshot(null)
        setCrmErrorKind('unavailable')
        setCrmStatus('error')
        setViewState('error')
        return
      }

      const snapshot = buildCrmLiveSnapshot({
        throughOn: effectiveThroughOn,
        dueItems,
        baselineItems: baseParsed.items,
        nextCursor: baseParsed.nextCursor,
      })
      setCrmSnapshot(snapshot)
      setCrmErrorKind(null)
      setCrmStatus('ready')
      setViewState('empty')
    } catch {
      if (controller.signal.aborted || seq !== reqSeqRef.current) return
      setCrmSnapshot(null)
      setCrmErrorKind('unavailable')
      setCrmStatus('error')
      setViewState('error')
    }
  }, [liveCrm, canFollowUp, effectiveThroughOn])

  // biome-ignore lint/correctness/useExhaustiveDependencies: locale 切换时主动刷新实时随访与商机基线快照
  useEffect(() => {
    if (!liveCrm) return
    const onCustomersPath = typeof window !== 'undefined' && /\/customers(?:\/|$)/.test(window.location.pathname)
    const shouldAutoFetch = !routeEntryGuard || Boolean(throughOn) || onCustomersPath
    if (shouldAutoFetch) {
      void loadLiveCrm()
    }
    return () => {
      abortRef.current?.abort()
    }
  }, [liveCrm, routeEntryGuard, throughOn, locale, loadLiveCrm])

  useEffect(() => {
    if (exportDialogOpen) {
      wasExportOpenRef.current = true
      const dlg = exportDialogRef.current
      if (dlg && !dlg.open) {
        if (typeof dlg.showModal === 'function') dlg.showModal()
        else dlg.setAttribute('open', '')
      }
      exportConfirmBtnRef.current?.focus()
    } else if (wasExportOpenRef.current) {
      wasExportOpenRef.current = false
      const trigger = exportTriggerRef.current
      if (trigger?.isConnected && !trigger.disabled) trigger.focus()
    }
  }, [exportDialogOpen])

  useEffect(() => {
    if (eraseDialogOpen) {
      wasEraseOpenRef.current = true
      const dlg = eraseDialogRef.current
      if (dlg && !dlg.open) {
        if (typeof dlg.showModal === 'function') dlg.showModal()
        else dlg.setAttribute('open', '')
      }
      eraseCancelBtnRef.current?.focus()
    } else if (wasEraseOpenRef.current) {
      wasEraseOpenRef.current = false
      const trigger = eraseTriggerRef.current
      if (trigger?.isConnected && !trigger.disabled) trigger.focus()
    }
  }, [eraseDialogOpen])

  const effectiveRows = useMemo(
    () => (liveCrm && crmSnapshot ? deriveLiveCustomerRows(crmSnapshot, items, locale) : items),
    [liveCrm, crmSnapshot, items, locale],
  )

  const counts = useMemo(() => {
    const map: Record<CustomerStageFilter, number> = {
      all: effectiveRows.length,
      active: 0,
      newLead: 0,
      won: 0,
      lost: 0,
      dormant: 0,
      blocked: 0,
    }
    for (const row of effectiveRows) {
      map[row.stage] += 1
    }
    return map
  }, [effectiveRows])

  // the workspace has no main currency, so amounts in two currencies have no order
  const sortableRevenue = new Set(effectiveRows.flatMap((row) => row.revenueCurrencies ?? [])).size <= 1

  const visibleRows = useMemo(
    () => sortCustomerRows(filterCustomerRows(effectiveRows, stage), { key: sort.sortKey ?? 'company', direction: sort.direction }),
    [effectiveRows, stage, sort.sortKey, sort.direction],
  )

  function openDetail(row: DesktopCustomerRow | null) {
    setExportDialogOpen(false)
    setEraseDialogOpen(false)
    setExportError(null)
    setEraseError(null)
    setErasePhrase('')
    setEraseBlurTouched(false)
    setEraseSubmitAttempted(false)
    setPrivacyAction(null)
    setDetailTarget(row)
    setDetailOpen(true)
  }

  function handleDetailOpenChange(nextOpen: boolean) {
    if (!nextOpen) {
      setExportDialogOpen(false)
      setEraseDialogOpen(false)
      setPrivacyAction(null)
    }
    setDetailOpen(nextOpen)
  }

  function markNestedEscapeConsumed() {
    nestedEscapeConsumedRef.current = true
    queueMicrotask(() => {
      nestedEscapeConsumedRef.current = false
    })
  }

  function openExportDialog() {
    if (!detailTarget) return
    setExportError(null)
    setExportGeneratedAt(new Date().toISOString())
    setExportDialogOpen(true)
  }

  function closeExportDialog() {
    if (exportSubmitting) return
    setExportDialogOpen(false)
    setExportError(null)
  }

  function openEraseDialog() {
    if (!detailTarget) return
    setErasePhrase('')
    setEraseBlurTouched(false)
    setEraseSubmitAttempted(false)
    setEraseError(null)
    setEraseDialogOpen(true)
  }

  function closeEraseDialog() {
    if (eraseSubmitting) return
    setEraseDialogOpen(false)
    setEraseError(null)
  }

  const pendingExportPackage = useMemo(
    () => (detailTarget && exportDialogOpen ? buildPrivacyExportPackage(detailTarget, crmSnapshot, exportGeneratedAt || new Date().toISOString()) : null),
    [detailTarget, exportDialogOpen, crmSnapshot, exportGeneratedAt],
  )

  async function handleConfirmExport() {
    if (!detailTarget || !pendingExportPackage || exportSubmitting) return
    setExportSubmitting(true)
    setExportError(null)
    try {
      await onPrivacyExport?.(pendingExportPackage)
      const receipt = buildPrivacyExportReceipt(pendingExportPackage)
      setExportReceipts((prev) => ({ ...prev, [detailTarget.id]: receipt }))
      setExportDialogOpen(false)
    } catch {
      setExportError(lc.privacyExport.errorFallback)
    } finally {
      setExportSubmitting(false)
    }
  }

  const requiredErasePhrase = useMemo(() => getRequiredEraseConfirmPhrase(detailTarget, locale), [detailTarget, locale])
  const erasePhraseMatched = isErasePhraseExactMatch(erasePhrase, requiredErasePhrase)
  const showEraseMismatch = (eraseSubmitAttempted || (eraseBlurTouched && erasePhrase.length > 0)) && !erasePhraseMatched

  async function handleConfirmErase(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!detailTarget || eraseSubmitting) return
    if (!erasePhraseMatched) {
      setEraseSubmitAttempted(true)
      eraseInputRef.current?.focus()
      return
    }
    setEraseSubmitting(true)
    setEraseError(null)
    try {
      if (onPrivacyErase) {
        await onPrivacyErase({
          customerId: detailTarget.id,
          company: detailTarget.company,
          confirmPhrase: erasePhrase,
        })
      }
      const receipt = buildPrivacyEraseAuditReceipt({
        target: detailTarget,
        matchedPhrase: erasePhrase,
        requestedAtIso: new Date().toISOString(),
        persistenceStatus: onPrivacyErase ? 'SUBMITTED' : 'PENDING_BACKEND_ERASURE',
      })
      setEraseReceipts((prev) => ({ ...prev, [detailTarget.id]: receipt }))
      setEraseDialogOpen(false)
    } catch {
      setEraseError(lc.privacyErase.errorFallback)
    } finally {
      setEraseSubmitting(false)
    }
  }

  const sortAnnouncement = !sort.sortKey
    ? ''
    : `${copy.common.sortedBy}: ${t.columns[sort.sortKey]} (${sort.direction === 'asc' ? copy.common.ascending : copy.common.descending})`

  const currentExportReceipt = detailTarget ? (exportReceipts[detailTarget.id] ?? null) : null
  const currentEraseReceipt = detailTarget ? (eraseReceipts[detailTarget.id] ?? null) : null
  const liveStateAttr = !liveCrm
    ? undefined
    : crmStatus === 'loading'
      ? 'loading'
      : crmStatus === 'error'
        ? 'error'
        : crmSnapshot && effectiveRows.length === 0
          ? 'empty'
          : crmSnapshot
            ? 'ready'
            : 'idle'

  const errorMessageText = liveCrm && crmErrorKind ? lc.errors[crmErrorKind] : t.errorMessage

  return (
    <div data-desktop-section="customers" data-crm-live-state={liveStateAttr} className="relative mx-auto min-w-0 max-w-[1128px] space-y-5">
      {/* PageHeader — 保持 4 个子路由入口在主区 DOM 中各唯一出现 1 次 */}
      <header className="mt-4 flex flex-wrap items-start justify-between gap-4 md:mt-0">
        <div className="hidden min-w-0 flex-1 space-y-1 md:block">
          <h1 className="type-h1 text-ink">{t.title}</h1>
          <p className="type-body text-ink-muted">{t.subtitle}</p>
        </div>
        <div className="mx-auto flex w-full max-w-2xl flex-wrap items-center gap-2 md:mx-0 md:w-auto md:max-w-none">
          {canAdd ? (
            <Button asChild variant="outline" className="min-h-11 w-full sm:w-auto">
              <Link href={importHref}>{importLabel}</Link>
            </Button>
          ) : null}
          <Button asChild variant="outline" className="min-h-11 w-full sm:w-auto">
            <Link href={followUpsHref}>{followUpsLabel}</Link>
          </Button>
          {openDealsLabel && (
            <Button asChild variant="outline" className="min-h-11 w-full sm:w-auto">
              <Link href="/customers/open-deals" prefetch={false}>
                {openDealsLabel}
              </Link>
            </Button>
          )}
          {rescheduleDealsLabel && (
            <Button asChild variant="outline" className="min-h-11 w-full sm:w-auto">
              <Link href="/customers/reschedule" prefetch={false}>
                {rescheduleDealsLabel}
              </Link>
            </Button>
          )}
          {canAdd ? (
            <Button type="button" variant="default" className="min-h-11" onClick={addFocus.openFrom(() => setAddOpen(true))}>
              {t.actions.addCustomer}
            </Button>
          ) : null}
        </div>
      </header>

      {/* 工作台主区：离线默认维持 md:block，实时模式支持 390px/1440px 全端无溢出展示 */}
      <div className={liveCrm ? 'min-w-0 space-y-5' : 'hidden space-y-5 md:block'}>
        {liveCrm && canFollowUp && (crmSnapshot || crmStatus === 'idle') ? (
          <section
            data-crm-live-summary={crmSnapshot ? '' : undefined}
            data-due-count={crmSnapshot ? String(crmSnapshot.dueCount) : undefined}
            data-open-deals-count={crmSnapshot ? String(crmSnapshot.openDealsCount) : undefined}
            className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0 space-y-0.5">
                <h2 className="type-h3 text-ink">{lc.liveSummary.heading}</h2>
                <p className="type-caption text-ink-muted">
                  {lc.liveSummary.cutoffPrefix}{' '}
                  <time dateTime={effectiveThroughOn} className="tabular-nums text-ink">
                    {effectiveThroughOn}
                  </time>
                </p>
              </div>
              <Button
                type="button"
                variant="outline"
                className="min-h-11"
                data-action="crm-live-refresh"
                disabled={crmStatus === 'loading'}
                onClick={() => void loadLiveCrm()}
              >
                {crmStatus === 'loading' ? lc.liveSummary.refreshingLabel : lc.liveSummary.refreshAction}
              </Button>
            </div>

            {crmSnapshot ? (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div data-crm-summary-item="due" className="min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
                  <span className="type-caption text-ink-muted">{lc.liveSummary.dueCardLabel}</span>
                  <p className="type-metric mt-1 tabular-nums text-ink">{crmSnapshot.dueCount}</p>
                  <p className="type-caption mt-1 text-ink-muted">
                    {crmSnapshot.earliestDueOn ? (
                      <>
                        {lc.liveSummary.dueEarliestPrefix}{' '}
                        <time dateTime={crmSnapshot.earliestDueOn} className="tabular-nums text-ink">
                          {crmSnapshot.earliestDueOn}
                        </time>
                      </>
                    ) : (
                      lc.liveSummary.dueNone
                    )}
                  </p>
                </div>

                <div data-crm-summary-item="open-deals" className="min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
                  <span className="type-caption text-ink-muted">{lc.liveSummary.openDealsLabel}</span>
                  <p className="type-metric mt-1 tabular-nums text-ink">
                    {crmSnapshot.openDealsCount}
                    {crmSnapshot.hasMoreBaselines ? '+' : ''}
                  </p>
                  <p className="type-caption mt-1 text-ink-muted">
                    {lc.liveSummary.scheduledPrefix} {crmSnapshot.scheduledCount} · {lc.liveSummary.unscheduledPrefix} {crmSnapshot.unscheduledCount}
                    {crmSnapshot.hasMoreBaselines ? ` ${lc.liveSummary.hasMoreSuffix}` : ''}
                  </p>
                </div>

                <div data-crm-summary-item="forecast" className="min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
                  <span className="type-caption text-ink-muted">{lc.liveSummary.forecastLabel}</span>
                  {crmSnapshot.forecastByCurrency.length > 0 ? (
                    <ul className="mt-1.5 space-y-1 text-sm font-medium tabular-nums text-ink">
                      {crmSnapshot.forecastByCurrency.map((item) => (
                        <li key={item.currency} className="min-w-0 [overflow-wrap:anywhere]">
                          {item.totalMinor} {item.currency}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="type-body mt-1 text-ink-muted">{lc.liveSummary.forecastEmpty}</p>
                  )}
                </div>
              </div>
            ) : null}
          </section>
        ) : null}

        {/* Filters — 6 态 SegmentedControl */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <SegmentedControl
            aria-label={t.filtersLabel}
            value={stage}
            onValueChange={(next) => setStage(next as CustomerStageFilter)}
            className="max-w-full overflow-x-auto"
          >
            {/* "Lost" appears once there is one to show */}
            {STAGE_KEYS.filter((key) => key !== 'lost' || counts.lost > 0 || stage === 'lost').map((key) => (
              <SegmentedControlItem key={key} value={key} className="min-h-11 gap-1.5 whitespace-nowrap">
                <span>{t.filters[key]}</span>
                <span className="type-caption rounded-[var(--radius-pill)] bg-canvas px-1.5 py-0.5 tabular-nums text-ink-muted">{counts[key]}</span>
              </SegmentedControlItem>
            ))}
          </SegmentedControl>

          <Button
            type="button"
            variant="outline"
            size="sm"
            className="min-h-11"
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
          <section data-desktop-view-state="error" data-crm-error-kind={liveCrm && crmErrorKind ? crmErrorKind : undefined} className="space-y-4">
            <div role="alert" className="flex items-start gap-2.5 rounded-[var(--radius-card)] border border-danger/25 bg-danger-soft px-4 py-3 text-danger">
              <Icon name="alertTriangle" size={18} className="mt-0.5 shrink-0" />
              <p className="type-body min-w-0 [overflow-wrap:anywhere]">{errorMessageText}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {liveCrm && crmErrorKind === 'unauthenticated' ? (
                <Button asChild variant="default" className="min-h-11">
                  <a href="/login">{lc.errors.signInAction}</a>
                </Button>
              ) : null}
              <Button
                type="button"
                variant="outline"
                className="min-h-11 ui-press-outline"
                data-action="desktop-retry"
                onClick={() => {
                  if (liveCrm) void loadLiveCrm()
                  else setViewState('empty')
                }}
              >
                {liveCrm ? lc.errors.retryAction : copy.common.reload}
              </Button>
            </div>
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
                    <SortableHeader sort={sort.dirFor('company')} onSort={() => sort.toggle('company')}>
                      {t.columns.company}
                    </SortableHeader>
                    <SortableHeader sort={sort.dirFor('contact')} onSort={() => sort.toggle('contact')}>
                      {t.columns.contact}
                    </SortableHeader>
                    <SortableHeader sort={sort.dirFor('country')} onSort={() => sort.toggle('country')}>
                      {t.columns.country}
                    </SortableHeader>
                    <SortableHeader sort={sort.dirFor('inquiries')} onSort={() => sort.toggle('inquiries')}>
                      {t.columns.inquiries}
                    </SortableHeader>
                    {sortableRevenue ? (
                      <SortableHeader sort={sort.dirFor('revenue')} onSort={() => sort.toggle('revenue')}>
                        {t.columns.revenue}
                      </SortableHeader>
                    ) : (
                      <th scope="col" className="bg-surface-muted px-3 py-2 text-left text-sm font-medium text-ink-muted">
                        {t.columns.revenue}
                      </th>
                    )}
                    <SortableHeader sort={sort.dirFor('lastInteraction')} onSort={() => sort.toggle('lastInteraction')}>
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
                          <p className="type-body text-ink-muted">{liveCrm && crmSnapshot ? lc.liveSummary.emptyNotice : t.emptyBody}</p>
                        </div>
                      </td>
                    </tr>
                  ) : (
                    visibleRows.map((row) => (
                      <tr key={row.id} className="ui-interactive hover:bg-surface-hover">
                        <th scope="row" className="type-body-strong px-3 py-3 font-medium text-ink">
                          {/* On a phone the last column is off screen, so the name opens the customer too */}
                          <button
                            type="button"
                            className={cn('text-left max-md:min-h-11 max-md:text-brand max-md:underline', !(row.companyName ?? row.company) && 'md:hidden')}
                            onClick={detailFocus.openFrom(() => openDetail(row))}
                          >
                            {(row.companyName ?? row.company) || row.contact}
                          </button>
                        </th>
                        <td className="type-body px-3 py-3 text-ink">{row.contact}</td>
                        <td className="type-body px-3 py-3 text-ink-muted">{formatCountryLabel(row.country, locale)}</td>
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
                            className="min-h-11"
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
      <Sheet open={detailOpen} onOpenChange={handleDetailOpenChange}>
        <SheetContent
          side="right"
          closeLabel={copy.common.close}
          onCloseAutoFocus={detailFocus.restoreFocus}
          onEscapeKeyDown={(event) => {
            if (exportDialogOpen || eraseDialogOpen || privacyAction || nestedEscapeConsumedRef.current) {
              event.preventDefault()
              if (privacyAction) setPrivacyAction(null)
              if (exportDialogOpen) closeExportDialog()
              else if (eraseDialogOpen) closeEraseDialog()
            }
          }}
          className="w-full max-w-4xl gap-5 p-6"
        >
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
              <div className="min-w-0">
                <SheetTitle className="type-h2 text-ink">{detailTarget?.company ?? t.detail.crumbFallback}</SheetTitle>
                <SheetDescription className="type-body mt-1 text-ink-muted">
                  {detailTarget ? `${formatCountryLabel(detailTarget.country, locale)} · ${detailTarget.tag} · ${detailTarget.owner}` : t.detail.subtitleEmpty}
                </SheetDescription>
              </div>
              <div className="flex flex-wrap gap-2">
                {!privacyTenantId && (
                  <Button type="button" variant="outline" size="sm" className="min-h-11" disabled={!detailTarget}>
                    {t.detail.actions.shareCard}
                  </Button>
                )}
                <Button
                  ref={exportTriggerRef}
                  type="button"
                  variant="outline"
                  size="sm"
                  className="min-h-11"
                  data-action="open-privacy-export"
                  disabled={!detailTarget}
                  onClick={() => (privacyTenantId ? setPrivacyAction('export') : openExportDialog())}
                >
                  {t.detail.actions.exportData}
                </Button>
                {!privacyTenantId && (
                  <Button type="button" variant="default" size="sm" className="min-h-11" disabled={!detailTarget}>
                    {t.detail.actions.newQuote}
                  </Button>
                )}
                {privacyTenantId && canQuote && detailTarget && (
                  <Button asChild variant="default" size="sm" className="min-h-11">
                    <Link href={`/quotes/editor?contact=${detailTarget.id}`} prefetch={false}>
                      {t.detail.actions.newQuote}
                    </Link>
                  </Button>
                )}
              </div>
            </div>
          </SheetHeader>

          {/* 隐私导出与删除申请可核验回执区 */}
          {currentExportReceipt ? (
            <div
              role="status"
              aria-live="polite"
              data-privacy-export-receipt={currentExportReceipt.receiptId}
              className="space-y-1 rounded-[var(--radius-card)] border border-ok/30 bg-ok-soft px-4 py-3 text-sm text-ink"
            >
              <p className="font-medium text-ok">{lc.privacyExport.receiptTitle}</p>
              <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                {lc.privacyExport.receiptMetaPrefix} {currentExportReceipt.receiptId} · {currentExportReceipt.company} · {currentExportReceipt.byteLength}{' '}
                {lc.privacyExport.receiptBytesSuffix}
              </p>
            </div>
          ) : null}

          {currentEraseReceipt ? (
            <div
              role="status"
              aria-live="polite"
              data-privacy-erase-receipt={currentEraseReceipt.auditReceiptId}
              data-persistence-status={currentEraseReceipt.persistenceStatus}
              className="space-y-1 rounded-[var(--radius-card)] border border-warn/30 bg-warn-soft px-4 py-3 text-sm text-ink"
            >
              <p className="font-medium text-warn">{lc.privacyErase.receiptTitle}</p>
              <p className="type-caption text-ink">
                {currentEraseReceipt.persistenceStatus === 'PENDING_BACKEND_ERASURE'
                  ? lc.privacyErase.receiptDegradedBody
                  : lc.privacyErase.receiptSubmittedBody}
              </p>
              <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                {lc.privacyErase.receiptMetaPrefix} {currentEraseReceipt.auditReceiptId} · {currentEraseReceipt.company} · {currentEraseReceipt.requestedAtIso}
              </p>
            </div>
          ) : null}

          {/* 4 张 KPI 指标卡 */}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <div data-kpi-card="revenue" className="flex flex-col gap-1.5 rounded-[var(--radius-card)] border border-line bg-canvas px-5 py-[18px]">
              <span className="type-body text-ink-muted">{t.detail.kpi.revenue}</span>
              <span className="type-metric text-ink">{detailTarget ? detailTarget.revenueDisplay || copy.common.dash : copy.common.dash}</span>
              <span className="type-caption text-ink-muted">{t.detail.kpi.revenueSub}</span>
            </div>
            <div data-kpi-card="inquiries" className="flex flex-col gap-1.5 rounded-[var(--radius-card)] border border-line bg-canvas px-5 py-[18px]">
              <span className="type-body text-ink-muted">{t.detail.kpi.inquiries}</span>
              <span className="type-metric text-ink">{detailTarget ? String(detailTarget.inquiriesCount) : copy.common.countZero}</span>
              <span className="type-caption text-ink-muted">{t.detail.kpi.inquiriesSub}</span>
            </div>
            <div data-kpi-card="accept-rate" className="flex flex-col gap-1.5 rounded-[var(--radius-card)] border border-line bg-canvas px-5 py-[18px]">
              <span className="type-body text-ink-muted">{t.detail.kpi.acceptRate}</span>
              <span className="type-metric text-ink">
                {detailTarget?.acceptance?.sent
                  ? `${Math.round((detailTarget.acceptance.accepted / detailTarget.acceptance.sent) * 100)}% (${detailTarget.acceptance.accepted}/${detailTarget.acceptance.sent})`
                  : copy.common.dash}
              </span>
              <span className="type-caption text-ink-muted">{t.detail.kpi.acceptRateSub}</span>
            </div>
            <div data-kpi-card="avg-pay" className="flex flex-col gap-1.5 rounded-[var(--radius-card)] border border-line bg-canvas px-5 py-[18px]">
              <span className="type-body text-ink-muted">{t.detail.kpi.avgPayDays}</span>
              <span className="type-metric text-ink">{copy.common.dash}</span>
              <span className="type-caption text-ink-muted">{t.detail.kpi.avgPayDaysSub}</span>
            </div>
          </div>

          {/* 关联随访与商机快捷深链入口 */}
          <section data-crm-drawer-deeplinks="" className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-4">
            <div className="space-y-1">
              <h3 className="type-h3 text-ink">{lc.drawerLinks.heading}</h3>
              <p className="type-caption text-ink-muted">{lc.drawerLinks.description}</p>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <Button asChild variant="outline" size="sm" className="min-h-11 justify-start">
                <Link href="/customers/follow-ups" prefetch={false}>
                  {lc.drawerLinks.followUps}
                </Link>
              </Button>
              <Button asChild variant="outline" size="sm" className="min-h-11 justify-start">
                <Link href="/customers/open-deals" prefetch={false}>
                  {lc.drawerLinks.openDeals}
                </Link>
              </Button>
              <Button asChild variant="outline" size="sm" className="min-h-11 justify-start">
                <Link href="/customers/import" prefetch={false}>
                  {lc.drawerLinks.importContacts}
                </Link>
              </Button>
              <Button asChild variant="outline" size="sm" className="min-h-11 justify-start">
                <Link href="/customers/reschedule" prefetch={false}>
                  {lc.drawerLinks.rescheduleDeals}
                </Link>
              </Button>
            </div>
          </section>

          {/* 752px / 360px 比例双栏：左往来记录时间轴，右联系人 + 公司信息 + 隐私 */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
            <section className="flex flex-col gap-3 rounded-[var(--radius-card)] border border-line bg-surface p-5">
              <h3 className="type-h3 text-ink">{t.detail.timelineTitle}</h3>
              {privacyTenantId && detailTarget?.id ? (
                <CustomerTimeline contactId={detailTarget.id} locale={locale} empty={t.detail.timelineEmpty} />
              ) : (
                <p className="type-body text-ink-muted">{t.detail.timelineEmpty}</p>
              )}
              <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-3.5 text-sm">
                <p className="font-medium text-ink">{lc.drawerLinks.liveSummaryHeading}</p>
                {crmSnapshot ? (
                  <p className="type-caption mt-1 text-ink-muted">
                    {lc.liveSummary.dueCardLabel}: {customerCrmFigures(detailTarget, crmSnapshot).due.length}
                    {customerCrmFigures(detailTarget, crmSnapshot).dueMayBeMore ? '+' : ''} · {lc.liveSummary.openDealsLabel}:{' '}
                    {customerCrmFigures(detailTarget, crmSnapshot).open.length}
                    {customerCrmFigures(detailTarget, crmSnapshot).openMayBeMore ? '+' : ''}
                  </p>
                ) : (
                  <p className="type-caption mt-1 text-ink-muted">{lc.drawerLinks.liveNotLoaded}</p>
                )}
              </div>
            </section>

            <div className="flex flex-col gap-4">
              {detailTarget?.duplicates?.length ? (
                <DrawerDuplicates key={detailTarget.id} row={detailTarget} locale={locale} canMerge={canFollowUp && canQuote === true} />
              ) : null}
              <section className="rounded-[var(--radius-card)] border border-line bg-surface p-4">
                <h3 className="type-h3 mb-2 text-ink">{t.detail.contactsTitle}</h3>
                {detailTarget ? (
                  <ListItem title={detailTarget.contact} description={detailTarget.email || copy.common.dash} />
                ) : (
                  <ListItem title={t.detail.contactsEmptyTitle} description={t.detail.contactsEmptyDesc} />
                )}
              </section>

              <section className="space-y-2 rounded-[var(--radius-card)] border border-line bg-surface p-4">
                <h3 className="type-h3 text-ink">{t.detail.companyInfoTitle}</h3>
                <DataRow label={t.detail.companyFields.domain} value={detailTarget?.domain || copy.common.dash} />
                <DataRow label={t.detail.companyFields.country} value={detailTarget ? formatCountryLabel(detailTarget.country, locale) : copy.common.dash} />
                <DataRow label={t.detail.companyFields.tag} value={detailTarget?.tag ?? copy.common.dash} />
                <DataRow label={t.detail.companyFields.source} value={detailTarget ? contactSourceLabel(detailTarget.source, locale) : copy.common.dash} />
              </section>

              <section className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-4">
                <h3 className="type-h3 text-ink">{t.detail.privacyTitle}</h3>
                <p className="type-caption text-ink-muted">{t.detail.privacyBody}</p>
                <Button
                  ref={eraseTriggerRef}
                  type="button"
                  variant="danger"
                  size="sm"
                  className="min-h-11"
                  data-action="open-privacy-erase"
                  disabled={!detailTarget}
                  onClick={() => (privacyTenantId ? setPrivacyAction('erase') : openEraseDialog())}
                >
                  {t.detail.privacyAction}
                </Button>
              </section>
            </div>
          </div>

          {privacyTenantId && (
            <DrawerPrivacy
              locale={locale}
              tenantId={privacyTenantId}
              action={privacyAction}
              customer={detailTarget}
              buildFile={() => detailTarget && buildPrivacyExportPackage(detailTarget, crmSnapshot, new Date().toISOString())}
              onClose={() => setPrivacyAction(null)}
            />
          )}

          {/* 原生 <dialog> #1：客户隐私数据导出确认与结构化 JSON 预览（遵循 MWG dialog：无冗余 role / aria-modal） */}
          {exportDialogOpen && detailTarget && pendingExportPackage ? (
            <dialog
              ref={exportDialogRef}
              data-dialog="customer-privacy-export"
              aria-labelledby={exportTitleId}
              aria-describedby={exportDescId}
              onCancel={(event) => {
                event.preventDefault()
                markNestedEscapeConsumed()
                closeExportDialog()
              }}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.preventDefault()
                  event.stopPropagation()
                  markNestedEscapeConsumed()
                  closeExportDialog()
                }
              }}
              className="m-auto w-[min(38rem,calc(100vw-1.5rem))] max-w-none rounded-[var(--radius-card)] border border-line bg-surface p-0 text-ink shadow-[var(--shadow-floating)] backdrop:bg-scrim"
            >
              <div className="flex max-h-[85dvh] flex-col">
                <header className="border-b border-line px-5 py-4">
                  <h2 id={exportTitleId} className="type-h2 text-ink">
                    {lc.privacyExport.dialogTitle}
                  </h2>
                  <p id={exportDescId} className="mt-1 text-sm text-ink-muted">
                    {lc.privacyExport.dialogDescription}
                  </p>
                </header>

                <div className="flex-1 space-y-3 overflow-y-auto px-5 py-4">
                  <p className="rounded-[var(--radius-control)] border border-warn/25 bg-warn-soft/60 px-3.5 py-2.5 text-xs text-warn">
                    {lc.privacyExport.scopeNotice}
                  </p>
                  <div className="space-y-1.5">
                    <p className="text-xs font-medium text-ink-muted">{lc.privacyExport.previewLabel}</p>
                    <pre
                      data-export-json-preview=""
                      className="max-h-60 overflow-auto rounded-[var(--radius-control)] border border-line bg-canvas p-3 font-mono text-xs text-ink"
                    >
                      {JSON.stringify(pendingExportPackage, null, 2)}
                    </pre>
                  </div>
                  {exportError ? (
                    <p role="alert" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3.5 py-2.5 text-xs text-danger">
                      {exportError}
                    </p>
                  ) : null}
                </div>

                <footer className="flex flex-col-reverse gap-2 border-t border-line bg-canvas px-5 py-4 sm:flex-row sm:justify-end">
                  <Button
                    type="button"
                    variant="outline"
                    className="min-h-11"
                    data-action="cancel-privacy-export"
                    disabled={exportSubmitting}
                    onClick={closeExportDialog}
                  >
                    {lc.privacyExport.cancelAction}
                  </Button>
                  <Button
                    ref={exportConfirmBtnRef}
                    type="button"
                    variant="default"
                    className="min-h-11"
                    data-action="confirm-privacy-export"
                    disabled={exportSubmitting}
                    aria-busy={exportSubmitting ? 'true' : undefined}
                    onClick={() => void handleConfirmExport()}
                  >
                    {exportSubmitting ? lc.privacyExport.confirmingAction : lc.privacyExport.confirmAction}
                  </Button>
                </footer>
              </div>
            </dialog>
          ) : null}

          {/* 原生 <dialog> #2：客户隐私删除二次确认（严格匹配客户名称/确认词，后端未接时诚实降级记录审计回执） */}
          {eraseDialogOpen && detailTarget ? (
            <dialog
              ref={eraseDialogRef}
              data-dialog="customer-privacy-erase"
              aria-labelledby={eraseTitleId}
              aria-describedby={eraseDescId}
              onCancel={(event) => {
                event.preventDefault()
                markNestedEscapeConsumed()
                closeEraseDialog()
              }}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.preventDefault()
                  event.stopPropagation()
                  markNestedEscapeConsumed()
                  closeEraseDialog()
                }
              }}
              className="m-auto w-[min(36rem,calc(100vw-1.5rem))] max-w-none rounded-[var(--radius-card)] border border-line bg-surface p-0 text-ink shadow-[var(--shadow-floating)] backdrop:bg-scrim"
            >
              <form noValidate onSubmit={(event) => void handleConfirmErase(event)} className="flex max-h-[85dvh] flex-col">
                <header className="border-b border-line px-5 py-4">
                  <h2 id={eraseTitleId} className="type-h2 text-ink">
                    {lc.privacyErase.dialogTitle}
                  </h2>
                  <p id={eraseDescId} className="mt-1 text-sm text-ink-muted">
                    {lc.privacyErase.dialogDescription}
                  </p>
                </header>

                <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
                  {!onPrivacyErase ? (
                    <p
                      data-erase-degraded-notice=""
                      className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft px-3.5 py-2.5 text-xs leading-5 text-warn"
                    >
                      {lc.privacyErase.degradedNotice}
                    </p>
                  ) : null}

                  <div className="space-y-1.5">
                    <label htmlFor={eraseInputId} className="block text-sm font-medium text-ink">
                      {lc.privacyErase.phraseLabel}
                    </label>
                    <p id={eraseHintId} className="text-xs text-ink-muted">
                      {lc.privacyErase.phraseHintPrefix}{' '}
                      <code className="rounded bg-surface-muted px-1.5 py-0.5 font-mono text-xs font-medium text-ink">{requiredErasePhrase}</code>
                    </p>
                    <input
                      id={eraseInputId}
                      ref={eraseInputRef}
                      name="confirmPhrase"
                      type="text"
                      required
                      autoComplete="off"
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      disabled={eraseSubmitting}
                      value={erasePhrase}
                      onChange={(event) => {
                        const nextVal = event.currentTarget.value
                        setErasePhrase(nextVal)
                        if (isErasePhraseExactMatch(nextVal, requiredErasePhrase)) {
                          setEraseSubmitAttempted(false)
                        }
                      }}
                      onBlur={() => setEraseBlurTouched(true)}
                      aria-invalid={showEraseMismatch ? 'true' : 'false'}
                      aria-describedby={showEraseMismatch ? `${eraseHintId} ${eraseErrorId}` : eraseHintId}
                      className="ui-interactive block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 font-mono text-sm text-ink aria-invalid:border-danger"
                    />
                    {showEraseMismatch ? (
                      <p id={eraseErrorId} role="alert" className="text-xs text-danger">
                        {lc.privacyErase.phraseMismatchError}
                      </p>
                    ) : null}
                  </div>

                  {eraseError ? (
                    <p role="alert" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3.5 py-2.5 text-xs text-danger">
                      {eraseError}
                    </p>
                  ) : null}
                </div>

                <footer className="flex flex-col-reverse gap-2 border-t border-line bg-canvas px-5 py-4 sm:flex-row sm:justify-end">
                  <Button
                    ref={eraseCancelBtnRef}
                    type="button"
                    variant="outline"
                    className="min-h-11"
                    data-action="cancel-privacy-erase"
                    disabled={eraseSubmitting}
                    onClick={closeEraseDialog}
                  >
                    {lc.privacyErase.cancelAction}
                  </Button>
                  <Button
                    type="submit"
                    variant="danger"
                    className="min-h-11"
                    data-action="confirm-privacy-erase"
                    disabled={!erasePhraseMatched || eraseSubmitting}
                    aria-busy={eraseSubmitting ? 'true' : undefined}
                  >
                    {eraseSubmitting ? lc.privacyErase.confirmingAction : lc.privacyErase.confirmAction}
                  </Button>
                </footer>
              </form>
            </dialog>
          ) : null}
        </SheetContent>
      </Sheet>

      {/* 新增客户说明抽屉 */}
      <Sheet open={addOpen} onOpenChange={setAddOpen}>
        <SheetContent side="right" closeLabel={copy.common.close} onCloseAutoFocus={addFocus.restoreFocus} className="max-w-md p-6">
          <SheetHeader>
            <SheetTitle className="type-h2 text-ink">{t.addSheet.title}</SheetTitle>
            <SheetDescription className="type-body text-ink-muted">{t.addSheet.body}</SheetDescription>
          </SheetHeader>
          <AddCustomerForm locale={locale} />
          <div className="mt-2 flex justify-end">
            <Button type="button" variant="outline" className="min-h-11" onClick={() => setAddOpen(false)}>
              {copy.common.close}
            </Button>
          </div>
        </SheetContent>
      </Sheet>
    </div>
  )
}

export const SalesCustomersWorkbench = SalesCustomersDesktop

'use client'

import { type FormEvent, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { limitChangeText } from '@/components/workbench/limit-change'
import enCopy from './messages.en.json'
import zhCopy from './messages.zh-CN.json'
import { StaffAuditExportDialog } from './staff-audit-export-dialog'
import {
  createEmptyAuditFilterState,
  formatActionTypeLabel,
  isReadonlyStaffConsoleRole,
  parseFilterBoundaryMs,
  type SanitizedStaffAuditItem,
  STAFF_AUDIT_ACTION_TYPES,
  type StaffActionRiskLevel,
  type StaffAuditCursorPage,
  type StaffAuditFilterState,
  type StaffAuditViewState,
} from './staff-audit-model'

export interface StaffAuditExportResultSummary {
  readonly csv: string
  readonly filename: string
  readonly rowCount: number
  readonly exportAuditEntry?: SanitizedStaffAuditItem
}

export interface StaffAuditWorkbenchProps {
  readonly locale: string
  readonly currentStaffId: string
  readonly currentStaffRole: string
  readonly viewState?: StaffAuditViewState | null
  readonly initialPage?: StaffAuditCursorPage
  readonly initialFilters?: Partial<StaffAuditFilterState>
  readonly pageSize?: number
  readonly autoFetchOnMount?: boolean
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly onQueryAudit?: (params: {
    readonly filters: StaffAuditFilterState
    readonly cursor: string | null
    readonly limit: number
  }) => Promise<StaffAuditCursorPage>
  readonly onExportCsv?: (params: {
    readonly filters: StaffAuditFilterState
    readonly reason: string
    readonly idempotencyKey: string
  }) => Promise<StaffAuditExportResultSummary>
}

/** Asks the server for the export and saves the returned file */
async function downloadStaffAuditCsv(params: {
  readonly filters: StaffAuditFilterState
  readonly reason: string
  readonly idempotencyKey: string
}): Promise<StaffAuditExportResultSummary> {
  const res = await fetch('/api/ops/audit', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(params) })
  const json = (await res.json().catch(() => ({}))) as StaffAuditExportResultSummary & { code?: string }
  if (!res.ok || typeof json.csv !== 'string') throw Object.assign(new Error('export_failed'), { code: json.code })
  // The byte order mark keeps Chinese reasons readable when the file is opened in a spreadsheet
  const url = URL.createObjectURL(new Blob(['\uFEFF', json.csv], { type: 'text/csv;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = json.filename
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 0)
  return json
}

function riskBadgeClass(level: StaffActionRiskLevel): string {
  if (level === 'HIGH') return 'bg-danger-soft text-danger'
  if (level === 'MEDIUM') return 'bg-warn-soft text-warn'
  return 'bg-ok-soft text-ok'
}

function filterClientSideItems(items: readonly SanitizedStaffAuditItem[], filters: StaffAuditFilterState): readonly SanitizedStaffAuditItem[] {
  const startMs = parseFilterBoundaryMs(filters.startTime, 'start')
  const endMs = parseFilterBoundaryMs(filters.endTime, 'end')

  return items.filter((item) => {
    if (filters.operatorQuery && !item.operatorShortRef.toLowerCase().includes(filters.operatorQuery.toLowerCase())) {
      return false
    }
    if (filters.tenantId && !(item.tenantShortRef ?? '').toLowerCase().includes(filters.tenantId.toLowerCase())) {
      return false
    }
    if (filters.actionType && filters.actionType !== 'ALL' && item.actionType.toUpperCase() !== filters.actionType.toUpperCase()) {
      return false
    }
    if (filters.requestId && !item.requestId.toLowerCase().includes(filters.requestId.toLowerCase())) {
      return false
    }
    const ms = Date.parse(item.occurredAtIso)
    if (startMs !== null && Number.isFinite(ms) && ms < startMs) return false
    if (endMs !== null && Number.isFinite(ms) && ms > endMs) return false
    return true
  })
}

function OperatorIdentity({ item }: { readonly item: SanitizedStaffAuditItem }) {
  if (!item.operatorName) return item.operatorShortRef
  return (
    <>
      {item.operatorName}
      <span className="block font-mono text-xs font-normal text-ink-muted">{item.operatorShortRef}</span>
    </>
  )
}

export function StaffAuditWorkbench({
  locale,
  currentStaffRole,
  viewState = null,
  initialPage,
  initialFilters,
  pageSize = 20,
  autoFetchOnMount = false,
  viewportMode = 'auto',
  onQueryAudit,
  onExportCsv = downloadStaffAuditCsv,
}: StaffAuditWorkbenchProps) {
  const copy = locale === 'en' ? enCopy : zhCopy
  const isReadonlyRole = isReadonlyStaffConsoleRole(currentStaffRole)

  const filterHeadingId = useId()
  const operatorInputId = useId()
  const tenantInputId = useId()
  const actionSelectId = useId()
  const startTimeInputId = useId()
  const endTimeInputId = useId()
  const requestIdInputId = useId()
  const tableHeadingId = useId()

  const [activeFilters, setActiveFilters] = useState<StaffAuditFilterState>(() => createEmptyAuditFilterState(initialFilters))
  const [draftOperator, setDraftOperator] = useState(() => initialFilters?.operatorQuery?.trim() ?? '')
  const [draftTenant, setDraftTenant] = useState(() => initialFilters?.tenantId?.trim() ?? '')
  const [draftAction, setDraftAction] = useState(() => initialFilters?.actionType?.trim() || 'ALL')
  const [draftStartTime, setDraftStartTime] = useState(() => initialFilters?.startTime?.trim() ?? '')
  const [draftEndTime, setDraftEndTime] = useState(() => initialFilters?.endTime?.trim() ?? '')
  const [draftRequestId, setDraftRequestId] = useState(() => initialFilters?.requestId?.trim() ?? '')

  const [activeCursor, setActiveCursor] = useState<string | null>(null)
  const [pageNumber, setPageNumber] = useState(1)
  const [pageData, setPageData] = useState<StaffAuditCursorPage>(() => initialPage ?? { items: [], nextCursor: null, hasMore: false })

  const [runtimeState, setRuntimeState] = useState<'ready' | StaffAuditViewState>(() => {
    if (viewState) return viewState
    if (autoFetchOnMount && !initialPage) return 'loading'
    if (initialPage && initialPage.items.length > 0) return 'ready'
    return 'empty'
  })

  const [exportDialogOpen, setExportDialogOpen] = useState(false)
  const [exportSubmitting, setExportSubmitting] = useState(false)
  const [exportErrorCode, setExportErrorCode] = useState<'reason_required' | 'reason_too_long' | 'forbidden' | 'export_failed' | null>(null)
  const [lastExportReceipt, setLastExportReceipt] = useState<{
    readonly filename: string
    readonly rowCount: number
    readonly requestId: string | null
  } | null>(null)
  const [liveAnnouncement, setLiveAnnouncement] = useState('')

  const initialFetchedRef = useRef(false)
  const initialFiltersRef = useRef(activeFilters)

  const executeQuery = useCallback(
    async (filtersToQuery: StaffAuditFilterState, cursorToQuery: string | null, targetPageNumber: number) => {
      // 直接切换至 loading，确保从 error 重试期间绝不误闪 empty 空态
      setRuntimeState('loading')
      try {
        if (onQueryAudit) {
          const result = await onQueryAudit({
            filters: filtersToQuery,
            cursor: cursorToQuery,
            limit: pageSize,
          })
          setPageData(result)
          setActiveCursor(cursorToQuery)
          setPageNumber(targetPageNumber)
          setRuntimeState(result.items.length === 0 ? 'empty' : 'ready')
          return
        }

        const qs = new URLSearchParams({ view: 'staff' })
        if (filtersToQuery.operatorQuery) qs.set('operatorQuery', filtersToQuery.operatorQuery)
        if (filtersToQuery.tenantId) qs.set('tenantId', filtersToQuery.tenantId)
        if (filtersToQuery.actionType && filtersToQuery.actionType !== 'ALL') qs.set('actionType', filtersToQuery.actionType)
        if (filtersToQuery.startTime) qs.set('startTime', filtersToQuery.startTime)
        if (filtersToQuery.endTime) qs.set('endTime', filtersToQuery.endTime)
        if (filtersToQuery.requestId) qs.set('requestId', filtersToQuery.requestId)
        if (cursorToQuery) qs.set('cursor', cursorToQuery)
        qs.set('limit', String(pageSize))

        const resp = await fetch(`/api/ops/audit?${qs.toString()}`, {
          method: 'GET',
          headers: { Accept: 'application/json' },
        })
        if (resp.status === 403 || resp.status === 401) {
          setRuntimeState('forbidden')
          return
        }
        if (!resp.ok) {
          setRuntimeState('error')
          return
        }
        const payload = (await resp.json()) as { items?: readonly SanitizedStaffAuditItem[]; nextCursor?: string | null; hasMore?: boolean }
        const items = Array.isArray(payload.items) ? payload.items : []
        setPageData({
          items,
          nextCursor: typeof payload.nextCursor === 'string' ? payload.nextCursor : null,
          hasMore: Boolean(payload.hasMore),
        })
        setActiveCursor(cursorToQuery)
        setPageNumber(targetPageNumber)
        setRuntimeState(items.length === 0 ? 'empty' : 'ready')
      } catch (err) {
        const errCode = (err as { code?: unknown } | null)?.code
        if (errCode === 'forbidden') {
          setRuntimeState('forbidden')
          return
        }
        setRuntimeState('error')
      }
    },
    [onQueryAudit, pageSize],
  )

  useEffect(() => {
    if (!autoFetchOnMount || viewState) return
    if (initialFetchedRef.current) return
    initialFetchedRef.current = true
    if (!initialPage) {
      void executeQuery(initialFiltersRef.current, null, 1)
    }
  }, [autoFetchOnMount, viewState, initialPage, executeQuery])

  const visibleItems = useMemo(() => {
    if (onQueryAudit || autoFetchOnMount) return pageData.items
    return filterClientSideItems(pageData.items, activeFilters)
  }, [onQueryAudit, autoFetchOnMount, pageData.items, activeFilters])

  const effectiveState: 'ready' | StaffAuditViewState = useMemo(() => {
    if (viewState) return viewState
    if (runtimeState !== 'ready' && runtimeState !== 'empty') {
      return runtimeState
    }
    return visibleItems.length === 0 ? 'empty' : 'ready'
  }, [viewState, runtimeState, visibleItems.length])

  function handleFilterSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const nextFilters = createEmptyAuditFilterState({
      operatorQuery: draftOperator,
      tenantId: draftTenant,
      actionType: draftAction,
      startTime: draftStartTime,
      endTime: draftEndTime,
      requestId: draftRequestId,
    })
    setDraftOperator(nextFilters.operatorQuery)
    setDraftTenant(nextFilters.tenantId)
    setDraftAction(nextFilters.actionType)
    setDraftStartTime(nextFilters.startTime)
    setDraftEndTime(nextFilters.endTime)
    setDraftRequestId(nextFilters.requestId)
    setActiveFilters(nextFilters)
    setActiveCursor(null)
    setPageNumber(1)
    setLiveAnnouncement(copy.liveAnnouncer.filterApplied)

    if (onQueryAudit || autoFetchOnMount) {
      void executeQuery(nextFilters, null, 1)
    }
  }

  function handleFilterReset() {
    const empty = createEmptyAuditFilterState()
    setDraftOperator('')
    setDraftTenant('')
    setDraftAction('ALL')
    setDraftStartTime('')
    setDraftEndTime('')
    setDraftRequestId('')
    setActiveFilters(empty)
    setActiveCursor(null)
    setPageNumber(1)
    setLiveAnnouncement(copy.liveAnnouncer.filterReset)

    if (onQueryAudit || autoFetchOnMount) {
      void executeQuery(empty, null, 1)
    }
  }

  function handleNextCursorPage() {
    if (!pageData.hasMore || !pageData.nextCursor) return
    setLiveAnnouncement(copy.liveAnnouncer.nextPageLoaded)
    void executeQuery(activeFilters, pageData.nextCursor, pageNumber + 1)
  }

  function handleResetCursor() {
    if (activeCursor === null && pageNumber === 1) return
    setLiveAnnouncement(copy.liveAnnouncer.cursorReset)
    void executeQuery(activeFilters, null, 1)
  }

  async function handleConfirmExport(payload: { readonly reason: string; readonly idempotencyKey: string }) {
    setExportSubmitting(true)
    setExportErrorCode(null)
    try {
      const exported = await onExportCsv({
        filters: activeFilters,
        reason: payload.reason,
        idempotencyKey: payload.idempotencyKey,
      })
      setLastExportReceipt({
        filename: exported.filename,
        rowCount: exported.rowCount,
        requestId: exported.exportAuditEntry?.requestId ?? null,
      })
      setExportDialogOpen(false)
      setLiveAnnouncement(copy.liveAnnouncer.exportCompleted)
      await executeQuery(activeFilters, null, 1)
    } catch (err) {
      const code = (err as { code?: unknown } | null)?.code
      if (code === 'reason_required' || code === 'reason_too_long' || code === 'forbidden') {
        setExportErrorCode(code)
      } else {
        setExportErrorCode('export_failed')
      }
    } finally {
      setExportSubmitting(false)
    }
  }

  // 403 无权限态：只读无权提示且彻底隐藏导出/提交写控件
  if (effectiveState === 'forbidden') {
    return (
      <section
        data-staff-audit-state="forbidden"
        data-http-status={403}
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-warn bg-surface p-6 shadow-[var(--shadow-card)]"
      >
        <div role="alert" className="space-y-1 rounded-[var(--radius-control)] bg-warn-soft px-4 py-3 text-warn">
          <h2 className="type-h2">{copy.states.forbiddenTitle}</h2>
          <p className="type-body text-ink [overflow-wrap:anywhere]">{copy.states.forbiddenBody}</p>
        </div>
        <div>
          <a
            href="/"
            className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-ink hover:bg-surface-hover"
          >
            {copy.states.backToOverview}
          </a>
        </div>
      </section>
    )
  }

  return (
    <div className="min-w-0 space-y-6">
      <div aria-live="polite" className="sr-only">
        {liveAnnouncement}
      </div>

      <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.page.subtitle}</p>

      {isReadonlyRole ? (
        <section
          data-staff-audit-readonly-notice=""
          className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface-muted px-4 py-3 text-xs text-ink"
        >
          <p className="font-semibold text-ink">{copy.readonlyBanner.title}</p>
          <p className="mt-0.5 text-ink-muted [overflow-wrap:anywhere]">{copy.readonlyBanner.body}</p>
        </section>
      ) : null}

      {lastExportReceipt ? (
        <output data-audit-export-receipt="" className="block min-w-0 rounded-[var(--radius-card)] border border-line bg-ok-soft px-4 py-3 text-xs text-ok">
          <p className="font-semibold">{copy.exportReceipt.title}</p>
          <p className="mt-0.5 text-ink [overflow-wrap:anywhere]">
            {copy.exportReceipt.metaPrefix}
            {lastExportReceipt.rowCount} ({lastExportReceipt.filename})
            {lastExportReceipt.requestId ? ` · ${copy.exportReceipt.requestRefPrefix}${lastExportReceipt.requestId}` : ''}
          </p>
        </output>
      ) : null}

      {/* 多维筛选栏：在 loading / empty / error / ready 全态保持挂载，确保出错后保留原筛选条件一键重试 */}
      <search className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
        <form data-staff-audit-filter-form="" method="GET" aria-labelledby={filterHeadingId} onSubmit={handleFilterSubmit} className="min-w-0 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 id={filterHeadingId} className="type-h3 text-ink">
              {copy.filters.heading}
            </h2>
            {!isReadonlyRole ? (
              <button
                type="button"
                data-staff-audit-action="open-export"
                onClick={() => {
                  setExportErrorCode(null)
                  setExportDialogOpen(true)
                }}
                className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 py-2 text-xs font-medium text-ink hover:bg-surface-hover"
              >
                {copy.table.exportTrigger}
              </button>
            ) : null}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <div className="min-w-0 space-y-1">
              <label htmlFor={operatorInputId} className="block text-xs font-medium text-ink">
                {copy.filters.operatorLabel}
              </label>
              <input
                id={operatorInputId}
                name="operatorQuery"
                type="search"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                value={draftOperator}
                placeholder={copy.filters.operatorPlaceholder}
                onChange={(e) => setDraftOperator(e.target.value)}
                className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
              />
            </div>

            <div className="min-w-0 space-y-1">
              <label htmlFor={tenantInputId} className="block text-xs font-medium text-ink">
                {copy.filters.tenantLabel}
              </label>
              <input
                id={tenantInputId}
                name="tenantId"
                type="search"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                value={draftTenant}
                placeholder={copy.filters.tenantPlaceholder}
                onChange={(e) => setDraftTenant(e.target.value)}
                className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
              />
            </div>

            <div className="min-w-0 space-y-1">
              <label htmlFor={actionSelectId} className="block text-xs font-medium text-ink">
                {copy.filters.actionTypeLabel}
              </label>
              <select
                id={actionSelectId}
                name="actionType"
                value={draftAction}
                onChange={(e) => setDraftAction(e.target.value)}
                className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
              >
                <option value="ALL">{copy.filters.allActionsOption}</option>
                {STAFF_AUDIT_ACTION_TYPES.map((actType) => (
                  <option key={actType} value={actType}>
                    {copy.actions[actType]}
                  </option>
                ))}
              </select>
            </div>

            <div className="min-w-0 space-y-1">
              <label htmlFor={startTimeInputId} className="block text-xs font-medium text-ink">
                {copy.filters.startTimeLabel}
              </label>
              <input
                id={startTimeInputId}
                name="startTime"
                type="datetime-local"
                value={draftStartTime}
                onChange={(e) => setDraftStartTime(e.target.value)}
                className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
              />
            </div>

            <div className="min-w-0 space-y-1">
              <label htmlFor={endTimeInputId} className="block text-xs font-medium text-ink">
                {copy.filters.endTimeLabel}
              </label>
              <input
                id={endTimeInputId}
                name="endTime"
                type="datetime-local"
                value={draftEndTime}
                onChange={(e) => setDraftEndTime(e.target.value)}
                className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
              />
            </div>

            <div className="min-w-0 space-y-1">
              <label htmlFor={requestIdInputId} className="block text-xs font-medium text-ink">
                {copy.filters.requestIdLabel}
              </label>
              <input
                id={requestIdInputId}
                name="requestId"
                type="search"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                value={draftRequestId}
                placeholder={copy.filters.requestIdPlaceholder}
                onChange={(e) => setDraftRequestId(e.target.value)}
                className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="submit"
                data-filter-action="apply"
                className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 py-2 text-sm font-medium text-on-brand hover:bg-brand-strong"
              >
                {copy.filters.applyButton}
              </button>
              <button
                type="button"
                data-filter-action="reset"
                onClick={handleFilterReset}
                className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-ink hover:bg-surface-hover"
              >
                {copy.filters.resetButton}
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs text-ink-muted">
              <span className="tabular-nums">
                {copy.pagination.pageIndicatorPrefix}
                {pageNumber}
              </span>
              <button
                type="button"
                data-audit-pagination="reset-cursor"
                disabled={activeCursor === null && pageNumber === 1}
                onClick={handleResetCursor}
                className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-xs font-medium text-ink hover:bg-surface-hover disabled:pointer-events-none disabled:opacity-45"
              >
                {copy.pagination.resetCursor}
              </button>
              <button
                type="button"
                data-audit-pagination="next"
                disabled={!pageData.hasMore || !pageData.nextCursor}
                onClick={handleNextCursorPage}
                className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-xs font-medium text-ink hover:bg-surface-hover disabled:pointer-events-none disabled:opacity-45"
              >
                {copy.pagination.nextPage}
              </button>
            </div>
          </div>
        </form>
      </search>

      {/* 状态 1：加载骨架态 */}
      {effectiveState === 'loading' ? (
        <section
          data-staff-audit-state="loading"
          aria-busy="true"
          className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]"
        >
          <div className="flex items-center gap-3 text-xs text-ink-muted">
            <progress aria-label={copy.states.loadingTitle} className="h-2 w-28 accent-brand" />
            <span>{copy.states.loadingTitle}</span>
          </div>
          <div className="space-y-3">
            {[0, 1, 2].map((idx) => (
              <div key={idx} aria-hidden="true" className="flex items-center justify-between gap-4 rounded-[var(--radius-control)] border border-line p-4">
                <div className="h-4 w-1/4 rounded bg-surface-muted motion-safe:animate-pulse" />
                <div className="h-4 w-1/3 rounded bg-surface-muted motion-safe:animate-pulse" />
                <div className="h-4 w-20 rounded bg-surface-muted motion-safe:animate-pulse" />
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {/* 状态 2：出错态（完整保留全部筛选条件与游标，按原筛选一键重试，重试期间不误闪空态） */}
      {effectiveState === 'error' ? (
        <section
          data-staff-audit-state="error"
          className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-danger bg-surface p-6 shadow-[var(--shadow-card)]"
        >
          <div role="alert" className="space-y-1 rounded-[var(--radius-control)] bg-danger-soft px-4 py-3 text-danger">
            <h2 className="type-h3 font-semibold">{copy.states.errorTitle}</h2>
            <p className="text-xs [overflow-wrap:anywhere]">{copy.states.errorBody}</p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              data-staff-audit-action="retry"
              onClick={() => {
                void executeQuery(activeFilters, activeCursor, pageNumber)
              }}
              className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {copy.states.retryAction}
            </button>
            <a
              href="/"
              className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] px-3 py-2 text-sm font-medium text-brand hover:text-brand-strong"
            >
              {copy.states.backToOverview}
            </a>
          </div>
        </section>
      ) : null}

      {/* 状态 3：空状态（中英精确提示“该时间段没有操作” / "No operations in this time range"） */}
      {effectiveState === 'empty' ? (
        <section
          data-staff-audit-state="empty"
          className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]"
        >
          <h2 className="type-h2 text-ink">{copy.states.emptyTitle}</h2>
          <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.states.emptyBody}</p>
        </section>
      ) : null}

      {/* 状态 4：就绪态（1440 桌面语义无障碍表格 <caption> + <th scope="col"> 与 390 窄屏堆叠卡片零溢出） */}
      {effectiveState === 'ready' ? (
        <section
          data-staff-audit-state="ready"
          aria-labelledby={tableHeadingId}
          className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
        >
          <div className="min-w-0 space-y-1">
            <h2 id={tableHeadingId} className="type-h2 text-ink">
              {copy.table.sectionTitle}
            </h2>
            <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.table.sectionSubtitle}</p>
          </div>

          {viewportMode !== 'mobile' ? (
            <div className={viewportMode === 'desktop' ? 'overflow-x-auto' : 'hidden overflow-x-auto md:block'}>
              <table className="w-full min-w-0 border-collapse text-left text-xs">
                <caption className="sr-only">{copy.table.caption}</caption>
                <thead>
                  <tr className="border-b border-line bg-surface-muted text-ink-muted">
                    <th scope="col" className="px-3 py-2.5 font-medium">
                      {copy.table.cols.occurredAt}
                    </th>
                    <th scope="col" className="px-3 py-2.5 font-medium">
                      {copy.table.cols.operator}
                    </th>
                    <th scope="col" className="px-3 py-2.5 font-medium">
                      {copy.table.cols.target}
                    </th>
                    <th scope="col" className="px-3 py-2.5 font-medium">
                      {copy.table.cols.actionAndRisk}
                    </th>
                    <th scope="col" className="px-3 py-2.5 font-medium">
                      {copy.table.cols.reason}
                    </th>
                    <th scope="col" className="px-3 py-2.5 font-medium">
                      {copy.table.cols.requestId}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {visibleItems.map((item) => (
                    <tr key={item.safeKey} data-audit-row={item.safeKey} className="align-top hover:bg-surface-hover">
                      <td className="px-3 py-3 tabular-nums text-ink">{item.occurredAtMalaysia}</td>
                      <td className="px-3 py-3 font-semibold text-ink [overflow-wrap:anywhere]">
                        <OperatorIdentity item={item} />
                      </td>
                      <td className="min-w-0 px-3 py-3">
                        <p className="font-medium text-ink">{item.tenantShortRef ?? copy.table.globalScopeLabel}</p>
                        <p className="text-ink-muted [overflow-wrap:anywhere]">
                          {item.targetType} · {item.targetShortRef}
                        </p>
                      </td>
                      <td className="px-3 py-3">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-medium text-ink">{formatActionTypeLabel(item.actionType, copy)}</span>
                          <span className={`inline-flex rounded-[var(--radius-pill)] px-2.5 py-0.5 font-medium ${riskBadgeClass(item.riskLevel)}`}>
                            {copy.riskLevels[item.riskLevel]}
                          </span>
                        </div>
                      </td>
                      <td className="min-w-0 px-3 py-3 text-ink [overflow-wrap:anywhere]">
                        {item.reason}
                        {item.limitChange ? <span className="mt-1 block">{limitChangeText(locale, item.limitChange)}</span> : null}
                      </td>
                      <td className="min-w-0 px-3 py-3 font-mono text-ink-muted [overflow-wrap:anywhere]">{item.requestId}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}

          {viewportMode !== 'desktop' ? (
            <div className={viewportMode === 'mobile' ? 'space-y-3' : 'space-y-3 md:hidden'}>
              {visibleItems.map((item) => (
                <article
                  key={item.safeKey}
                  data-audit-mobile-card={item.safeKey}
                  className="min-w-0 space-y-2.5 rounded-[var(--radius-card)] border border-line bg-canvas p-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-xs font-semibold tabular-nums text-ink-muted">{item.occurredAtMalaysia}</p>
                      <h3 className="type-h3 font-semibold text-ink [overflow-wrap:anywhere]">{formatActionTypeLabel(item.actionType, copy)}</h3>
                    </div>
                    <span className={`inline-flex rounded-[var(--radius-pill)] px-2.5 py-0.5 text-xs font-medium ${riskBadgeClass(item.riskLevel)}`}>
                      {copy.riskLevels[item.riskLevel]}
                    </span>
                  </div>

                  <dl className="grid grid-cols-1 gap-1.5 text-xs">
                    <div className="flex items-start justify-between gap-2">
                      <dt className="text-ink-muted">{copy.table.cols.operator}</dt>
                      <dd className="text-right font-semibold text-ink [overflow-wrap:anywhere]">
                        <OperatorIdentity item={item} />
                      </dd>
                    </div>
                    <div className="flex items-start justify-between gap-2">
                      <dt className="text-ink-muted">{copy.table.cols.target}</dt>
                      <dd className="text-right font-medium text-ink [overflow-wrap:anywhere]">
                        {item.tenantShortRef ?? copy.table.globalScopeLabel} · {item.targetShortRef}
                      </dd>
                    </div>
                    <div className="min-w-0 space-y-0.5">
                      <dt className="text-ink-muted">{copy.table.cols.reason}</dt>
                      <dd className="text-ink [overflow-wrap:anywhere]">
                        {item.reason}
                        {item.limitChange ? <span className="mt-1 block">{limitChangeText(locale, item.limitChange)}</span> : null}
                      </dd>
                    </div>
                    <div className="min-w-0 space-y-0.5">
                      <dt className="text-ink-muted">{copy.table.cols.requestId}</dt>
                      <dd className="font-mono text-ink-muted [overflow-wrap:anywhere]">{item.requestId}</dd>
                    </div>
                  </dl>
                </article>
              ))}
            </div>
          ) : null}
        </section>
      ) : null}

      {!isReadonlyRole ? (
        <StaffAuditExportDialog
          open={exportDialogOpen}
          onOpenChange={setExportDialogOpen}
          copy={copy}
          activeFilters={activeFilters}
          submitting={exportSubmitting}
          serverErrorCode={exportErrorCode}
          viewportMode={viewportMode}
          onSubmitExport={handleConfirmExport}
        />
      ) : null}
    </div>
  )
}

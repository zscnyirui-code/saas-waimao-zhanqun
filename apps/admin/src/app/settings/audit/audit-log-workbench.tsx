'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { type FormEvent, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { ReaderTime } from '@/components/local-time'
import { Button } from '@/components/ui/button'
import { SkeletonLine } from '@/components/ui/skeleton'
import { StepUpDialog } from '@/components/ui/step-up-dialog'
import { useToast } from '@/components/ui/toast-viewport'
import { AuditEventsView } from './audit-events-view'
import {
  AUDIT_ACTION_CATEGORIES,
  type AuditActionCategory,
  type AuditEventRecord,
  type AuditExportReceipt,
  type AuditFilterState,
  type AuditViewPhase,
  buildAuditEventsUrl,
  buildWorkspaceRef,
  DEFAULT_AUDIT_FILTERS,
  filterAuditEvents,
  formatAuditUtcTimestamp,
  hasActiveAuditFilters,
  isAuditDateRangeValid,
  normalizeAuditEventsPayload,
  normalizeAuditExportReceipt,
} from './audit-log-model'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'

export interface AuditLogWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly workspaceRef?: string
  readonly initialEvents?: readonly AuditEventRecord[]
  readonly initialPhase?: AuditViewPhase
  readonly autoFetch?: boolean
}

export function AuditLogWorkbench({ locale, workspaceRef, initialEvents = [], initialPhase, autoFetch = true }: AuditLogWorkbenchProps) {
  const copy = locale === 'en' ? enMessages : zhMessages
  const { pushToast } = useToast()
  const runtimeFetch = typeof fetch === 'function' ? fetch : undefined

  const safeWorkspaceRef = useMemo(
    () => (workspaceRef && /^WSP-[A-Z0-9]{6}$/.test(workspaceRef) ? workspaceRef : buildWorkspaceRef(workspaceRef)),
    [workspaceRef],
  )

  const [phase, setPhase] = useState<AuditViewPhase>(() => initialPhase ?? (autoFetch ? 'loading' : 'ready'))
  const [events, setEvents] = useState<readonly AuditEventRecord[]>(initialEvents)
  const [draftFilters, setDraftFilters] = useState<AuditFilterState>(DEFAULT_AUDIT_FILTERS)
  const [appliedFilters, setAppliedFilters] = useState<AuditFilterState>(DEFAULT_AUDIT_FILTERS)
  const [dateRangeError, setDateRangeError] = useState(false)

  const [stepUpOpen, setStepUpOpen] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [exportReceipt, setExportReceipt] = useState<AuditExportReceipt | null>(null)
  const [exportPendingNotice, setExportPendingNotice] = useState(false)
  const [exportError, setExportError] = useState<string | null>(null)

  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [loadingOlder, setLoadingOlder] = useState(false)
  // false: the export needs two-factor set up first, so say that instead of asking for a code that does not exist
  const [twoFactorEnrolled, setTwoFactorEnrolled] = useState(true)
  const [needsTwoFactor, setNeedsTwoFactor] = useState(false)

  const reqSeqRef = useRef(0)
  const rawEventsRef = useRef<unknown[]>([])

  const toolbarHeadingId = useId()
  const filterHeadingId = useId()
  const actorInputId = useId()
  const categorySelectId = useId()
  const dateFromInputId = useId()
  const dateToInputId = useId()

  const loadEvents = useCallback(
    async (targetFilters: AuditFilterState, before?: string) => {
      if (!runtimeFetch) return
      reqSeqRef.current += 1
      const seq = reqSeqRef.current
      if (before) setLoadingOlder(true)
      else {
        setLoadingOlder(false)
        setPhase('loading')
      }

      try {
        const base = buildAuditEventsUrl(targetFilters)
        const url = before ? `${base}${base.includes('?') ? '&' : '?'}before=${before}` : base
        const res = await runtimeFetch(url, { method: 'GET', cache: 'no-store' })
        if (seq !== reqSeqRef.current) return

        if (res.status === 401 || res.status === 403) {
          setEvents([])
          setStepUpOpen(false)
          setPhase('forbidden')
          return
        }

        if (res.status === 404 || res.status === 501) {
          setEvents([])
          setPhase('backend_pending')
          return
        }

        if (!res.ok) {
          setPhase('error')
          return
        }

        const body = (await res.json()) as { events?: unknown; nextCursor?: unknown; twoFactorEnrolled?: unknown }
        // Older pages are normalised together with the shown ones so the short event refs stay unique.
        const raw = before && Array.isArray(body.events) ? { ...body, events: [...rawEventsRef.current, ...body.events] } : body
        const parsed = normalizeAuditEventsPayload(raw, copy.table.unrecordedIp)
        if (seq !== reqSeqRef.current) return
        if (!parsed.ok) {
          setPhase('error')
          return
        }

        rawEventsRef.current = Array.isArray(raw.events) ? raw.events : []
        setNextCursor(typeof body.nextCursor === 'string' ? body.nextCursor : null)
        setTwoFactorEnrolled(body.twoFactorEnrolled !== false)
        setEvents(parsed.events)
        setPhase('ready')
        setLoadingOlder(false)
      } catch {
        if (seq !== reqSeqRef.current) return
        setPhase('error')
      }
    },
    [copy.table.unrecordedIp, runtimeFetch],
  )

  useEffect(() => {
    if (!autoFetch) return
    void loadEvents(DEFAULT_AUDIT_FILTERS)
  }, [autoFetch, loadEvents])

  const visibleEvents = useMemo(() => filterAuditEvents(events, appliedFilters), [appliedFilters, events])

  const handleApplyFilters = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (!isAuditDateRangeValid(draftFilters)) {
      setDateRangeError(true)
      return
    }
    setDateRangeError(false)
    setAppliedFilters(draftFilters)
    void loadEvents(draftFilters)
  }

  const handleClearFilters = () => {
    setDateRangeError(false)
    setDraftFilters(DEFAULT_AUDIT_FILTERS)
    setAppliedFilters(DEFAULT_AUDIT_FILTERS)
    void loadEvents(DEFAULT_AUDIT_FILTERS)
  }

  const handleVerifiedExport = useCallback(
    async (totpCode: string) => {
      setStepUpOpen(false)
      if (!runtimeFetch) return
      setExporting(true)
      setExportReceipt(null)
      setExportPendingNotice(false)
      setExportError(null)

      try {
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          'X-Step-Up-Code': totpCode,
        }
        if (typeof window !== 'undefined' && window.location?.origin) {
          headers.Origin = window.location.origin
        }

        const res = await runtimeFetch('/api/audit/exports', {
          method: 'POST',
          headers,
          cache: 'no-store',
          body: JSON.stringify({
            format: 'csv',
            stepUpCode: totpCode,
            filters: {
              actor: appliedFilters.actor.trim() || undefined,
              category: appliedFilters.category !== 'ALL' ? appliedFilters.category : undefined,
              from: appliedFilters.dateFrom.trim() || undefined,
              to: appliedFilters.dateTo.trim() || undefined,
            },
          }),
        })

        if (res.status === 404 || res.status === 501) {
          setExportPendingNotice(true)
          pushToast({ tone: 'warn', message: copy.exportFlow.pendingToastWarn })
          return
        }

        if (res.status === 401 || res.status === 403) {
          setExportError(copy.exportFlow.errorForbidden)
          pushToast({ tone: 'danger', message: copy.exportFlow.errorForbidden })
          return
        }

        if (!res.ok) {
          setExportError(copy.exportFlow.errorGeneral)
          pushToast({ tone: 'danger', message: copy.exportFlow.errorGeneral })
          return
        }

        let payload: unknown = {}
        try {
          payload = await res.json()
        } catch {
          payload = {}
        }

        const receipt = normalizeAuditExportReceipt(payload, appliedFilters)
        const csv = (payload as { csv?: unknown }).csv
        if (typeof csv === 'string' && typeof document !== 'undefined') {
          // BOM：让 Excel 按 UTF-8 打开中文。
          const url = URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }))
          const link = document.createElement('a')
          link.href = url
          link.download = `audit-log-${receipt.exportCode}.csv`
          link.click()
          URL.revokeObjectURL(url)
        }
        setExportReceipt(receipt)
        pushToast({ tone: 'success', message: copy.exportFlow.receiptToastSuccess })
      } catch {
        setExportError(copy.exportFlow.errorGeneral)
        pushToast({ tone: 'danger', message: copy.exportFlow.errorGeneral })
      } finally {
        setExporting(false)
      }
    },
    [
      appliedFilters,
      copy.exportFlow.errorForbidden,
      copy.exportFlow.errorGeneral,
      copy.exportFlow.pendingToastWarn,
      copy.exportFlow.receiptToastSuccess,
      pushToast,
      runtimeFetch,
    ],
  )

  const formatScopeSummary = (receipt: AuditExportReceipt): string => {
    const actorPart = receipt.actorFilter || copy.exportFlow.receiptAllActors
    const categoryPart = copy.categories[receipt.categoryFilter]
    const datePart = receipt.dateFrom || receipt.dateTo ? `${receipt.dateFrom || '…'} ~ ${receipt.dateTo || '…'}` : copy.exportFlow.receiptAllDates
    return `${actorPart} · ${categoryPart} · ${datePart}`
  }

  return (
    <div data-workbench="audit-log" className="min-w-0 space-y-6">
      <section
        aria-labelledby={toolbarHeadingId}
        className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:p-5"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 basis-64 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <h2 id={toolbarHeadingId} className="type-h2 text-ink">
                {copy.toolbar.heading}
              </h2>
              <span className="inline-flex items-center rounded-[var(--radius-pill)] border border-line bg-surface-muted px-2.5 py-0.5 font-mono text-xs text-ink-muted">
                {copy.toolbar.workspaceRefLabel}: {safeWorkspaceRef}
              </span>
              {phase === 'ready' ? (
                <span className="inline-flex items-center rounded-[var(--radius-pill)] border border-line bg-surface-muted px-2.5 py-0.5 text-xs font-medium text-ink-muted">
                  {copy.toolbar.matchedCountLabel}: {visibleEvents.length}
                </span>
              ) : null}
            </div>
            <p className="text-xs text-ink-muted">{copy.toolbar.utcNotice}</p>
          </div>

          {phase !== 'forbidden' ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                data-action="refresh-audit"
                disabled={phase === 'loading'}
                onClick={() => void loadEvents(appliedFilters)}
                className="min-h-11"
              >
                {phase === 'loading' ? copy.toolbar.refreshingButton : copy.toolbar.refreshButton}
              </Button>
              <Button
                type="button"
                data-action="open-export-stepup"
                disabled={phase === 'loading' || exporting}
                onClick={() => {
                  setExportError(null)
                  if (twoFactorEnrolled) setStepUpOpen(true)
                  else setNeedsTwoFactor(true)
                }}
                className="ui-press-primary min-h-11"
              >
                {exporting ? copy.toolbar.exportingButton : copy.toolbar.exportButton}
              </Button>
            </div>
          ) : null}
        </div>

        {phase !== 'forbidden' ? (
          <search aria-label={copy.filters.landmarkLabel}>
            <form
              data-slot="audit-filter-form"
              aria-labelledby={filterHeadingId}
              onSubmit={handleApplyFilters}
              className="space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5 md:p-4"
            >
              <h3 id={filterHeadingId} className="text-xs font-semibold tracking-wide text-ink-muted uppercase">
                {copy.filters.heading}
              </h3>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <div className="min-w-0 space-y-1">
                  <label htmlFor={actorInputId} className="block text-xs font-medium text-ink">
                    {copy.filters.actorLabel}
                  </label>
                  <input
                    id={actorInputId}
                    name="actor"
                    type="search"
                    data-field="filter-actor"
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    placeholder={copy.filters.actorPlaceholder}
                    value={draftFilters.actor}
                    onChange={(e) => setDraftFilters((prev) => ({ ...prev, actor: e.target.value }))}
                    className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink placeholder:text-ink-subtle"
                  />
                </div>

                <div className="min-w-0 space-y-1">
                  <label htmlFor={categorySelectId} className="block text-xs font-medium text-ink">
                    {copy.filters.categoryLabel}
                  </label>
                  <select
                    id={categorySelectId}
                    name="category"
                    data-field="filter-category"
                    value={draftFilters.category}
                    onChange={(e) =>
                      setDraftFilters((prev) => ({
                        ...prev,
                        category: e.target.value as AuditActionCategory,
                      }))
                    }
                    className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink"
                  >
                    {AUDIT_ACTION_CATEGORIES.map((cat) => (
                      <option key={cat} value={cat}>
                        {copy.categories[cat]}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="min-w-0 space-y-1">
                  <label htmlFor={dateFromInputId} className="block text-xs font-medium text-ink">
                    {copy.filters.dateFromLabel}
                  </label>
                  <input
                    id={dateFromInputId}
                    name="dateFrom"
                    type="date"
                    data-field="filter-date-from"
                    value={draftFilters.dateFrom}
                    aria-invalid={dateRangeError ? 'true' : undefined}
                    onChange={(e) => {
                      const nextVal = e.target.value
                      setDraftFilters((prev) => {
                        const next = { ...prev, dateFrom: nextVal }
                        if (dateRangeError && isAuditDateRangeValid(next)) {
                          setDateRangeError(false)
                        }
                        return next
                      })
                    }}
                    className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink"
                  />
                </div>

                <div className="min-w-0 space-y-1">
                  <label htmlFor={dateToInputId} className="block text-xs font-medium text-ink">
                    {copy.filters.dateToLabel}
                  </label>
                  <input
                    id={dateToInputId}
                    name="dateTo"
                    type="date"
                    data-field="filter-date-to"
                    value={draftFilters.dateTo}
                    aria-invalid={dateRangeError ? 'true' : undefined}
                    onChange={(e) => {
                      const nextVal = e.target.value
                      setDraftFilters((prev) => {
                        const next = { ...prev, dateTo: nextVal }
                        if (dateRangeError && isAuditDateRangeValid(next)) {
                          setDateRangeError(false)
                        }
                        return next
                      })
                    }}
                    className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink"
                  />
                </div>
              </div>

              {dateRangeError ? (
                <p
                  role="alert"
                  data-slot="audit-date-range-error"
                  className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger"
                >
                  {copy.filters.dateRangeInvalidAlert}
                </p>
              ) : null}

              <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                <Button
                  type="button"
                  variant="outline"
                  data-action="reset-filters"
                  disabled={!hasActiveAuditFilters(draftFilters) && !hasActiveAuditFilters(appliedFilters) && !dateRangeError}
                  onClick={handleClearFilters}
                  className="min-h-11"
                >
                  {copy.filters.resetButton}
                </Button>
                <Button type="submit" data-action="apply-filters" disabled={phase === 'loading'} className="min-h-11">
                  {copy.filters.applyButton}
                </Button>
              </div>
            </form>
          </search>
        ) : null}

        {exportReceipt ? (
          <div
            role="status"
            data-slot="audit-export-receipt"
            className="space-y-2 rounded-[var(--radius-control)] border border-ok/25 bg-ok-soft px-4 py-3 text-sm text-ink"
          >
            <p className="font-medium text-ok">{copy.exportFlow.receiptHeading}</p>
            <dl className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <dt className="text-ink-muted">{copy.exportFlow.receiptCodeLabel}:</dt>
                <dd className="font-mono font-semibold text-ink">{exportReceipt.exportCode}</dd>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <dt className="text-ink-muted">{copy.exportFlow.receiptStatusLabel}:</dt>
                <dd className="font-medium text-ink">
                  {exportReceipt.status === 'QUEUED' ? copy.exportFlow.receiptStatusQueued : copy.exportFlow.receiptStatusReady}
                </dd>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <dt className="text-ink-muted">{copy.exportFlow.receiptScopeLabel}:</dt>
                <dd className="text-ink [overflow-wrap:anywhere]">{formatScopeSummary(exportReceipt)}</dd>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <dt className="text-ink-muted">{copy.exportFlow.receiptRequestedAtLabel}:</dt>
                <dd className="font-mono text-ink">
                  <ReaderTime value={formatAuditUtcTimestamp(exportReceipt.requestedAt, locale, copy.table.unknownTime)} />
                </dd>
              </div>
              {exportReceipt.recordCount !== null ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  <dt className="text-ink-muted">{copy.exportFlow.receiptRecordCountLabel}:</dt>
                  <dd className="font-mono text-ink">{exportReceipt.recordCount}</dd>
                </div>
              ) : null}
            </dl>
          </div>
        ) : null}

        {needsTwoFactor ? (
          <div
            role="alert"
            data-slot="audit-export-needs-2fa"
            className="space-y-2 rounded-[var(--radius-control)] border border-warn/25 bg-warn-soft/60 px-4 py-3 text-sm text-ink"
          >
            <p>{copy.exportFlow.needsTwoFactor}</p>
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/settings/two-factor">{copy.exportFlow.setUpTwoFactor}</Link>
            </Button>
          </div>
        ) : null}

        {exportPendingNotice ? (
          <div
            role="status"
            data-slot="audit-export-pending-receipt"
            className="rounded-[var(--radius-control)] border border-warn/25 bg-warn-soft/60 px-4 py-3 text-sm text-ink"
          >
            <p className="font-medium text-warn">{copy.exportFlow.pendingTitle}</p>
            <p className="mt-1 text-xs leading-5 text-ink-muted">{copy.exportFlow.pendingBody}</p>
          </div>
        ) : null}

        {exportError ? (
          <div
            role="alert"
            data-slot="audit-export-error"
            className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-4 py-3 text-sm text-danger"
          >
            {exportError}
          </div>
        ) : null}

        {phase === 'loading' ? (
          <div data-slot="audit-loading-state" aria-busy="true" className="space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
            <progress aria-label={copy.states.loadingLabel} className="sr-only" />
            <SkeletonLine className="h-5 w-48 max-w-full motion-reduce:animate-none" />
            <SkeletonLine className="h-12 w-full motion-reduce:animate-none" />
            <SkeletonLine className="h-12 w-full motion-reduce:animate-none" />
            <SkeletonLine className="h-12 w-full motion-reduce:animate-none" />
          </div>
        ) : null}

        {phase === 'forbidden' ? (
          <div
            role="alert"
            data-slot="audit-forbidden-state"
            className="space-y-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-4 py-5 text-sm text-ink"
          >
            <div className="space-y-1.5">
              <h3 className="font-semibold text-base text-danger">{copy.states.forbiddenTitle}</h3>
              <p className="text-sm leading-6 text-ink-muted [overflow-wrap:anywhere]">{copy.states.forbiddenBody}</p>
            </div>
            <div className="pt-1">
              <Button asChild variant="outline" className="min-h-11">
                <Link href="/settings">{copy.states.forbiddenBackButton}</Link>
              </Button>
            </div>
          </div>
        ) : null}

        {phase === 'backend_pending' ? (
          <div
            role="status"
            data-slot="audit-backend-pending"
            className="rounded-[var(--radius-control)] border border-warn/25 bg-warn-soft/60 px-4 py-4 text-sm text-ink"
          >
            <p className="font-medium text-warn">{copy.states.backendPendingTitle}</p>
            <p className="mt-1 text-xs leading-5 text-ink-muted">{copy.states.backendPendingBody}</p>
          </div>
        ) : null}

        {phase === 'error' ? (
          <div
            role="alert"
            data-slot="audit-load-error"
            className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-4 py-4 text-sm text-danger"
          >
            <div className="min-w-0 flex-1 space-y-1">
              <p className="font-medium">{copy.states.loadErrorTitle}</p>
              <p className="text-xs text-ink-muted">{copy.states.loadErrorBody}</p>
            </div>
            <Button type="button" variant="outline" data-action="retry-events" onClick={() => void loadEvents(appliedFilters)} className="min-h-11">
              {copy.states.retryButton}
            </Button>
          </div>
        ) : null}

        {phase === 'ready' && visibleEvents.length > 0 ? <AuditEventsView locale={locale} copy={copy} events={visibleEvents} /> : null}

        {phase === 'ready' && nextCursor ? (
          <div className="flex justify-center">
            <Button
              type="button"
              variant="outline"
              data-action="load-older"
              disabled={loadingOlder}
              onClick={() => void loadEvents(appliedFilters, nextCursor)}
              className="min-h-11"
            >
              {loadingOlder ? copy.toolbar.refreshingButton : copy.toolbar.loadOlderButton}
            </Button>
          </div>
        ) : null}

        {phase === 'ready' && visibleEvents.length === 0 && hasActiveAuditFilters(appliedFilters) ? (
          <div
            role="status"
            data-slot="audit-empty-filtered"
            className="flex flex-col items-start justify-between gap-3 rounded-[var(--radius-control)] border border-line bg-canvas p-5 sm:flex-row sm:items-center"
          >
            <div className="min-w-0 flex-1 space-y-1">
              <p className="font-medium text-sm text-ink">{copy.states.emptyFilteredTitle}</p>
              <p className="text-xs leading-5 text-ink-muted">{copy.states.emptyFilteredBody}</p>
            </div>
            <Button type="button" variant="outline" data-action="clear-filters" onClick={handleClearFilters} className="min-h-11">
              {copy.states.clearFiltersButton}
            </Button>
          </div>
        ) : null}

        {phase === 'ready' && visibleEvents.length === 0 && !hasActiveAuditFilters(appliedFilters) ? (
          <div role="status" data-slot="audit-empty-initial" className="space-y-1 rounded-[var(--radius-control)] border border-line bg-canvas p-6 text-center">
            <p className="font-medium text-sm text-ink">{copy.states.emptyInitialTitle}</p>
            <p className="text-xs leading-5 text-ink-muted">{copy.states.emptyInitialBody}</p>
          </div>
        ) : null}
      </section>

      <StepUpDialog
        open={stepUpOpen}
        locale={locale}
        actionTitle={copy.exportFlow.stepUpTitle}
        riskSummary={copy.exportFlow.stepUpRiskSummary}
        onClose={() => setStepUpOpen(false)}
        onVerified={(totpCode) => void handleVerifiedExport(totpCode)}
      />
    </div>
  )
}

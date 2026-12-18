'use client'

import { type FormEvent, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import enCopy from './messages.en.json'
import zhCopy from './messages.zh-CN.json'
import { TenantOffboardDialog } from './tenant-offboard-dialog'
import {
  applyOffboardExecutionResponse,
  buildOffboardSnapshotUrl,
  classifyOffboardHttpFailure,
  evaluateLegalHoldGuard,
  filterOffboardWorkflows,
  formatMalaysiaDateTime,
  getRetryableFailedSubsystems,
  type HistoricalDeletionAuditRecord,
  isReadonlyOpsRole,
  OFFBOARD_OVERALL_STATUSES,
  OFFBOARD_SUBSYSTEM_KEYS,
  type OffboardAuditField,
  type OffboardAuditFormMode,
  type OffboardOverallStatus,
  type OffboardSubsystemKey,
  type OffboardSubsystemStatus,
  type OffboardValidationErrorCode,
  type OpsOffboardViewState,
  parseTenantOffboardSnapshotPayload,
  type TenantOffboardFilterParams,
  type TenantOffboardMessages,
  type TenantOffboardSnapshot,
  type TenantOffboardWorkflowItem,
  toDomSafeKey,
  toShortEntityRef,
  validateOffboardExecutionRequest,
} from './tenant-offboard-model'

export interface TenantOffboardWorkbenchProps {
  readonly locale: string
  readonly currentStaffId: string
  readonly currentStaffRole: string
  readonly viewState?: OpsOffboardViewState | null
  readonly initialSnapshot?: TenantOffboardSnapshot
  readonly initialFilters?: Partial<TenantOffboardFilterParams>
  readonly autoFetchOnMount?: boolean
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly nowProvider?: () => number
}

const EMPTY_SNAPSHOT: TenantOffboardSnapshot = {
  canWrite: true,
  workflows: [],
  retentionPolicies: [],
  upcomingExpirations: [],
  deletionAuditLogs: [],
}

function overallStatusToneClass(status: OffboardOverallStatus): string {
  switch (status) {
    case 'completed':
      return 'bg-ok-soft text-ok'
    case 'legal_hold_blocked':
    case 'partial_failed':
      return 'bg-danger-soft text-danger'
    case 'pending_external':
    case 'in_progress':
      return 'bg-warn-soft text-warn'
    case 'ready_to_purge':
      return 'bg-info-soft text-info'
  }
}

function subsystemStatusToneClass(status: OffboardSubsystemStatus): string {
  switch (status) {
    case 'succeeded':
      return 'bg-ok-soft text-ok'
    case 'failed':
      return 'bg-danger-soft text-danger'
    case 'pending_external':
    case 'running':
      return 'bg-warn-soft text-warn'
    case 'pending':
      return 'bg-surface-muted text-ink-muted'
  }
}

function resolveCategoryLabel(copy: TenantOffboardMessages, category: string): string {
  const known = copy.retentionPolicies.categories as Readonly<Record<string, string>>
  return known[category] ?? category
}

function resolveValidationMessage(copy: TenantOffboardMessages, code: OffboardValidationErrorCode): string {
  switch (code) {
    case 'TICKET_REQUIRED':
      return copy.dialog.errors.ticketRequired
    case 'TICKET_RAW_UUID':
      return copy.dialog.errors.ticketRawUuid
    case 'REASON_TOO_SHORT':
      return copy.dialog.errors.reasonTooShort
    case 'REASON_TOO_LONG':
      return copy.dialog.errors.reasonTooLong
    case 'REASON_RAW_UUID':
      return copy.dialog.errors.reasonRawUuid
    case 'OTP_INVALID':
      return copy.dialog.errors.otpInvalid
    case 'LEGAL_HOLD_BLOCKED':
      return copy.dialog.errors.legalHoldBlocked
    case 'FORBIDDEN_READONLY':
      return copy.dialog.errors.forbidden
    case 'ALREADY_COMPLETED':
    case 'NO_FAILED_SUBSYSTEMS':
      return copy.dialog.errors.serverError
  }
}

export function TenantOffboardWorkbench({
  locale,
  currentStaffId,
  currentStaffRole,
  viewState = null,
  initialSnapshot,
  initialFilters,
  autoFetchOnMount = false,
  viewportMode = 'auto',
  nowProvider,
}: TenantOffboardWorkbenchProps) {
  const copy: TenantOffboardMessages = locale === 'en' ? enCopy : zhCopy

  const summaryHeadingId = useId()
  const filterHeadingId = useId()
  const queryInputId = useId()
  const statusSelectId = useId()
  const queueHeadingId = useId()
  const policyHeadingId = useId()
  const expiryHeadingId = useId()
  const auditHeadingId = useId()

  const ticketInputId = useId()
  const ticketErrorId = useId()
  const reasonInputId = useId()
  const reasonErrorId = useId()
  const otpInputId = useId()
  const otpErrorId = useId()

  const ticketInputRef = useRef<HTMLInputElement>(null)
  const reasonInputRef = useRef<HTMLTextAreaElement>(null)
  const otpInputRef = useRef<HTMLInputElement>(null)
  const inFlightRef = useRef(false)
  const idemSeqRef = useRef(0)

  const [activeFilters, setActiveFilters] = useState<TenantOffboardFilterParams>(() => ({
    q: initialFilters?.q?.trim() || '',
    status: initialFilters?.status?.trim() || 'ALL',
  }))
  const [draftQ, setDraftQ] = useState(() => initialFilters?.q?.trim() || '')
  const [draftStatus, setDraftStatus] = useState(() => initialFilters?.status?.trim() || 'ALL')

  const [snapshot, setSnapshot] = useState<TenantOffboardSnapshot>(() => initialSnapshot ?? EMPTY_SNAPSHOT)
  const [runtimeState, setRuntimeState] = useState<'ready' | OpsOffboardViewState>(() => {
    if (viewState) return viewState
    if (autoFetchOnMount && !initialSnapshot) return 'loading'
    if (initialSnapshot && initialSnapshot.workflows.length === 0) return 'empty'
    if (!initialSnapshot) return 'empty'
    return 'ready'
  })

  const [dialogOpen, setDialogOpen] = useState(false)
  const [dialogMode, setDialogMode] = useState<OffboardAuditFormMode>('INITIAL_PURGE')
  const [dialogWorkflowKey, setDialogWorkflowKey] = useState<string | null>(null)
  const [draftTicket, setDraftTicket] = useState('')
  const [draftReason, setDraftReason] = useState('')
  const [draftOtp, setDraftOtp] = useState('')
  const [fieldError, setFieldError] = useState<{ readonly field: OffboardAuditField; readonly message: string } | null>(null)
  const [submitErrorKind, setSubmitErrorKind] = useState<'forbidden' | 'server_error' | 'legal_hold_blocked' | null>(null)
  const [isSubmitting, setIsSubmitting] = useState(false)

  const [liveAnnouncement, setLiveAnnouncement] = useState('')

  const initialFetchedRef = useRef(false)
  const initialFiltersRef = useRef(activeFilters)

  const getNowMs = useCallback(() => (nowProvider ? nowProvider() : Date.now()), [nowProvider])

  const loadSnapshotFromApi = useCallback(async (filtersToFetch: TenantOffboardFilterParams) => {
    setRuntimeState('loading')
    try {
      const resp = await fetch(buildOffboardSnapshotUrl(filtersToFetch), {
        method: 'GET',
        headers: { Accept: 'application/json' },
      })
      if (!resp.ok) {
        const classified = classifyOffboardHttpFailure(resp.status)
        setRuntimeState(classified.state)
        return
      }
      const json = (await resp.json()) as unknown
      const parsed = parseTenantOffboardSnapshotPayload(json)
      if (!parsed.ok) {
        setRuntimeState('error')
        return
      }
      setSnapshot(parsed.snapshot)
      const matched = filterOffboardWorkflows(parsed.snapshot.workflows, filtersToFetch)
      setRuntimeState(matched.length === 0 ? 'empty' : 'ready')
    } catch {
      setRuntimeState('error')
    }
  }, [])

  useEffect(() => {
    if (!autoFetchOnMount || viewState) return
    if (initialFetchedRef.current) return
    initialFetchedRef.current = true
    if (!initialSnapshot) {
      void loadSnapshotFromApi(initialFiltersRef.current)
    }
  }, [autoFetchOnMount, viewState, initialSnapshot, loadSnapshotFromApi])

  const effectiveCanWrite = useMemo(() => snapshot.canWrite && !isReadonlyOpsRole(currentStaffRole), [snapshot.canWrite, currentStaffRole])

  const visibleWorkflows = useMemo(() => filterOffboardWorkflows(snapshot.workflows, activeFilters), [snapshot.workflows, activeFilters])

  const effectiveViewState: 'ready' | OpsOffboardViewState = useMemo(() => {
    if (viewState) return viewState
    if (runtimeState !== 'ready' && runtimeState !== 'empty') {
      return runtimeState
    }
    return visibleWorkflows.length === 0 ? 'empty' : 'ready'
  }, [viewState, runtimeState, visibleWorkflows.length])

  const summaryCounts = useMemo(() => {
    const all = snapshot.workflows
    return {
      total: all.length,
      legalHold: all.filter((w) => w.overallStatus === 'legal_hold_blocked').length,
      attention: all.filter((w) => w.overallStatus === 'partial_failed' || w.overallStatus === 'pending_external').length,
      completed: all.filter((w) => w.overallStatus === 'completed').length,
    }
  }, [snapshot.workflows])

  const activeDialogWorkflow = useMemo(
    () => (dialogWorkflowKey ? (snapshot.workflows.find((w) => w.safeKey === dialogWorkflowKey) ?? null) : null),
    [dialogWorkflowKey, snapshot.workflows],
  )

  const activeDialogTargetSubsystems: readonly OffboardSubsystemKey[] = useMemo(() => {
    if (!activeDialogWorkflow) return []
    return dialogMode === 'RETRY_FAILED_ONLY' ? getRetryableFailedSubsystems(activeDialogWorkflow) : [...OFFBOARD_SUBSYSTEM_KEYS]
  }, [activeDialogWorkflow, dialogMode])

  function handleFilterSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const nextFilters: TenantOffboardFilterParams = {
      q: draftQ.trim(),
      status: draftStatus,
    }
    setDraftQ(nextFilters.q)
    setActiveFilters(nextFilters)
    setLiveAnnouncement(copy.liveAnnouncer.filterApplied)
    if (autoFetchOnMount) {
      void loadSnapshotFromApi(nextFilters)
    }
  }

  function handleFilterReset() {
    const resetFilters: TenantOffboardFilterParams = { q: '', status: 'ALL' }
    setDraftQ('')
    setDraftStatus('ALL')
    setActiveFilters(resetFilters)
    setLiveAnnouncement(copy.liveAnnouncer.filterReset)
    if (autoFetchOnMount) {
      void loadSnapshotFromApi(resetFilters)
    }
  }

  function openConfirmDialog(workflow: TenantOffboardWorkflowItem, mode: OffboardAuditFormMode) {
    const holdCheck = evaluateLegalHoldGuard(workflow)
    if (!holdCheck.allowed) {
      setLiveAnnouncement(copy.liveAnnouncer.legalHoldBlocked)
      return
    }
    if (!effectiveCanWrite) return

    setDialogWorkflowKey(workflow.safeKey)
    setDialogMode(mode)
    setDraftTicket('')
    setDraftReason('')
    setDraftOtp('')
    setFieldError(null)
    setSubmitErrorKind(null)
    setDialogOpen(true)
  }

  async function handleDialogSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (inFlightRef.current || !activeDialogWorkflow) return

    setFieldError(null)
    setSubmitErrorKind(null)

    idemSeqRef.current += 1
    const idempotencyKey = `idem-${activeDialogWorkflow.workflowShortRef}-${dialogMode}-${idemSeqRef.current}`

    const validated = validateOffboardExecutionRequest({
      workflow: activeDialogWorkflow,
      mode: dialogMode,
      canWrite: snapshot.canWrite,
      actorRole: currentStaffRole,
      ticketRef: draftTicket,
      reason: draftReason,
      otpCode: draftOtp,
      idempotencyKey,
    })

    if (!validated.ok) {
      if (validated.code === 'legal_hold_blocked') {
        setSubmitErrorKind('legal_hold_blocked')
        setLiveAnnouncement(copy.liveAnnouncer.legalHoldBlocked)
        return
      }
      if (validated.code === 'forbidden_readonly') {
        setSubmitErrorKind('forbidden')
        return
      }
      if (validated.field) {
        setFieldError({
          field: validated.field,
          message: resolveValidationMessage(copy, validated.errorCode),
        })
        if (validated.field === 'ticketRef') {
          ticketInputRef.current?.focus()
        } else if (validated.field === 'reason') {
          reasonInputRef.current?.focus()
        } else if (validated.field === 'otpCode') {
          otpInputRef.current?.focus()
        }
      }
      return
    }

    inFlightRef.current = true
    setIsSubmitting(true)
    try {
      const resp = await fetch(validated.endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'Idempotency-Key': validated.payload.idempotencyKey,
        },
        body: JSON.stringify(validated.payload),
      })

      if (resp.status === 401 || resp.status === 403) {
        setSubmitErrorKind('forbidden')
        return
      }
      if (!resp.ok) {
        setSubmitErrorKind('server_error')
        return
      }

      const rawJson = (await resp.json()) as unknown
      const nowMs = getNowMs()
      const updatedWorkflow = applyOffboardExecutionResponse({
        workflow: activeDialogWorkflow,
        rawResponse: rawJson,
        mode: dialogMode,
        ticketRef: validated.payload.ticketRef,
        actorStaffId: currentStaffId,
        nowMs,
      })

      const clearedCount = updatedWorkflow.subsystems.filter((sub) => sub.status === 'succeeded').length
      const outcomeStatus: HistoricalDeletionAuditRecord['outcomeStatus'] =
        updatedWorkflow.overallStatus === 'completed'
          ? 'completed'
          : updatedWorkflow.overallStatus === 'pending_external'
            ? 'pending_external'
            : updatedWorkflow.overallStatus === 'legal_hold_blocked'
              ? 'legal_hold_blocked'
              : 'partial_failed'

      const newAuditEntry: HistoricalDeletionAuditRecord = {
        safeKey: toDomSafeKey(`${updatedWorkflow.workflowShortRef}-${nowMs}-${idemSeqRef.current}`, 'aud'),
        auditReceiptRef: updatedWorkflow.completionReceipt?.receiptRef ?? toShortEntityRef(`${updatedWorkflow.workflowShortRef}-${idemSeqRef.current}`, 'AUD'),
        tenantShortRef: updatedWorkflow.tenantShortRef,
        merchantName: updatedWorkflow.merchantName,
        ticketRef: validated.payload.ticketRef,
        operatorShortRef: toShortEntityRef(currentStaffId, 'STF'),
        clearedSubsystemsCount: clearedCount,
        totalSubsystemsCount: OFFBOARD_SUBSYSTEM_KEYS.length,
        outcomeStatus,
        executedAtUtc8: formatMalaysiaDateTime(nowMs),
      }

      setSnapshot((prev) => ({
        ...prev,
        workflows: prev.workflows.map((wf) => (wf.safeKey === updatedWorkflow.safeKey ? updatedWorkflow : wf)),
        deletionAuditLogs: [newAuditEntry, ...prev.deletionAuditLogs],
      }))

      setLiveAnnouncement(copy.liveAnnouncer.executionUpdated)
      setDialogOpen(false)
      setDraftTicket('')
      setDraftReason('')
      setDraftOtp('')
    } catch {
      setSubmitErrorKind('server_error')
    } finally {
      inFlightRef.current = false
      setIsSubmitting(false)
    }
  }

  const showDesktopTables = viewportMode === 'desktop' || viewportMode === 'auto'
  const showMobileCards = viewportMode === 'mobile' || viewportMode === 'auto'
  const desktopContainerClass = viewportMode === 'auto' ? 'hidden overflow-x-auto md:block' : 'overflow-x-auto'
  const mobileContainerClass = viewportMode === 'auto' ? 'space-y-3 md:hidden' : 'space-y-3'

  if (effectiveViewState === 'loading') {
    return (
      <section
        data-tenant-offboard-workbench="loading"
        data-viewport-mode={viewportMode}
        aria-busy="true"
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]"
      >
        <div className="flex items-center gap-3 text-xs text-ink-muted">
          <progress aria-label={copy.states.loadingTitle} className="h-2 w-28 accent-brand" />
          <span>{copy.states.loadingTitle}</span>
        </div>
      </section>
    )
  }

  if (effectiveViewState === 'forbidden') {
    return (
      <section
        data-tenant-offboard-workbench="forbidden"
        data-viewport-mode={viewportMode}
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-danger bg-surface p-6 shadow-[var(--shadow-card)]"
      >
        <div role="alert" className="space-y-1 rounded-[var(--radius-control)] bg-danger-soft px-4 py-3 text-danger">
          <h2 className="type-h3 font-semibold">{copy.states.forbiddenTitle}</h2>
          <p className="text-xs [overflow-wrap:anywhere]">{copy.states.forbiddenBody}</p>
        </div>
        <a
          href="/"
          className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] px-3 py-2 text-sm font-medium text-brand hover:text-brand-strong"
        >
          {copy.states.backToOverview}
        </a>
      </section>
    )
  }

  if (effectiveViewState === 'not_connected') {
    return (
      <section
        data-tenant-offboard-workbench="not_connected"
        data-viewport-mode={viewportMode}
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]"
      >
        <div className="space-y-1 rounded-[var(--radius-control)] bg-warn-soft px-4 py-3 text-warn">
          <h2 className="type-h3 font-semibold">{copy.states.notConnectedTitle}</h2>
          <p className="text-xs [overflow-wrap:anywhere]">{copy.states.notConnectedBody}</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            data-offboard-action="reload"
            onClick={() => void loadSnapshotFromApi(activeFilters)}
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
    )
  }

  if (effectiveViewState === 'error') {
    return (
      <section
        data-tenant-offboard-workbench="error"
        data-viewport-mode={viewportMode}
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-danger bg-surface p-6 shadow-[var(--shadow-card)]"
      >
        <div role="alert" className="space-y-1 rounded-[var(--radius-control)] bg-danger-soft px-4 py-3 text-danger">
          <h2 className="type-h3 font-semibold">{copy.states.errorTitle}</h2>
          <p className="text-xs [overflow-wrap:anywhere]">{copy.states.errorBody}</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            data-offboard-action="reload"
            onClick={() => void loadSnapshotFromApi(activeFilters)}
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
    )
  }

  return (
    <div data-tenant-offboard-workbench={effectiveViewState} data-viewport-mode={viewportMode} className="min-w-0 space-y-6">
      <p className="sr-only" aria-live="polite">
        {liveAnnouncement}
      </p>

      <p className="type-body text-ink-muted">{copy.page.subtitle}</p>

      {!effectiveCanWrite ? (
        <section data-offboard-readonly-banner="true" className="min-w-0 rounded-[var(--radius-card)] border border-line bg-info-soft px-4 py-3 text-info">
          <h2 className="type-body-strong">{copy.readonly.bannerTitle}</h2>
          <p className="mt-1 text-xs [overflow-wrap:anywhere]">{copy.readonly.bannerBody}</p>
        </section>
      ) : null}

      <section aria-labelledby={summaryHeadingId} className="min-w-0 space-y-3">
        <h2 id={summaryHeadingId} className="type-h3 text-ink">
          {copy.summary.heading}
        </h2>
        <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <article className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
            <p className="type-caption text-ink-muted">{copy.summary.totalWorkflows}</p>
            <p className="type-metric mt-1 text-ink">{summaryCounts.total}</p>
          </article>
          <article className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
            <p className="type-caption text-ink-muted">{copy.summary.legalHoldBlocked}</p>
            <p className="type-metric mt-1 text-danger">{summaryCounts.legalHold}</p>
          </article>
          <article className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
            <p className="type-caption text-ink-muted">{copy.summary.attentionRequired}</p>
            <p className="type-metric mt-1 text-warn">{summaryCounts.attention}</p>
          </article>
          <article className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
            <p className="type-caption text-ink-muted">{copy.summary.completedWorkflows}</p>
            <p className="type-metric mt-1 text-ok">{summaryCounts.completed}</p>
          </article>
        </div>
      </section>

      <section aria-labelledby={filterHeadingId} className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
        <h2 id={filterHeadingId} className="type-h3 mb-3 text-ink">
          {copy.filters.heading}
        </h2>
        <form noValidate onSubmit={handleFilterSubmit} className="grid min-w-0 grid-cols-1 gap-3 md:grid-cols-[1fr_220px_auto]">
          <div className="min-w-0 space-y-1">
            <label htmlFor={queryInputId} className="block text-xs font-medium text-ink-muted">
              {copy.filters.queryLabel}
            </label>
            <input
              id={queryInputId}
              type="search"
              name="q"
              value={draftQ}
              onChange={(e) => setDraftQ(e.target.value)}
              placeholder={copy.filters.queryPlaceholder}
              className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
            />
          </div>
          <div className="min-w-0 space-y-1">
            <label htmlFor={statusSelectId} className="block text-xs font-medium text-ink-muted">
              {copy.filters.statusLabel}
            </label>
            <select
              id={statusSelectId}
              name="status"
              value={draftStatus}
              onChange={(e) => setDraftStatus(e.target.value)}
              className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
            >
              <option value="ALL">{copy.filters.statusAll}</option>
              {OFFBOARD_OVERALL_STATUSES.map((statusKey) => (
                <option key={statusKey} value={statusKey}>
                  {copy.overallStatuses[statusKey]}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <button
              type="submit"
              className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 py-2 text-sm font-medium text-on-brand hover:bg-brand-strong"
            >
              {copy.filters.submitAction}
            </button>
            <button
              type="button"
              onClick={handleFilterReset}
              className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface px-4 py-2 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {copy.filters.resetAction}
            </button>
          </div>
        </form>
      </section>

      <section aria-labelledby={queueHeadingId} className="min-w-0 space-y-4">
        <h2 id={queueHeadingId} className="type-h2 text-ink">
          {copy.workflowCard.sectionHeading}
        </h2>

        {visibleWorkflows.length === 0 ? (
          <div className="rounded-[var(--radius-card)] border border-line bg-surface p-6 text-sm text-ink-muted shadow-[var(--shadow-card)]">
            <p className="font-medium text-ink">{copy.states.emptyTitle}</p>
            <p className="mt-1 text-xs">{copy.states.emptyBody}</p>
          </div>
        ) : (
          <div className="space-y-4">
            {visibleWorkflows.map((wf) => {
              const failedSubsystems = wf.subsystems.filter((sub) => sub.status === 'failed')
              return (
                <article
                  key={wf.safeKey}
                  data-offboard-workflow-key={wf.safeKey}
                  data-overall-status={wf.overallStatus}
                  data-legal-hold={wf.legalHoldActive ? 'true' : 'false'}
                  className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line pb-4">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="type-h3 font-semibold text-ink [overflow-wrap:anywhere]">{wf.merchantName}</h3>
                        <span
                          data-offboard-overall-badge={wf.overallStatus}
                          className={`inline-flex items-center rounded-[var(--radius-pill)] px-2.5 py-1 text-xs font-medium ${overallStatusToneClass(wf.overallStatus)}`}
                        >
                          {copy.overallStatuses[wf.overallStatus]}
                        </span>
                      </div>
                      <dl className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-muted">
                        <div className="flex items-center gap-1">
                          <dt>{copy.workflowCard.tenantRefLabel}:</dt>
                          <dd className="font-mono text-ink">{wf.tenantShortRef}</dd>
                        </div>
                        <div className="flex items-center gap-1">
                          <dt>{copy.workflowCard.workflowRefLabel}:</dt>
                          <dd className="font-mono text-ink">{wf.workflowShortRef}</dd>
                        </div>
                        <div className="flex items-center gap-1">
                          <dt>{copy.workflowCard.domainLabel}:</dt>
                          <dd className="text-ink [overflow-wrap:anywhere]">{wf.primaryDomain}</dd>
                        </div>
                        <div className="flex items-center gap-1">
                          <dt>{copy.workflowCard.deactivatedAtLabel}:</dt>
                          <dd className="text-ink">{wf.deactivatedAtUtc8}</dd>
                        </div>
                        <div className="flex items-center gap-1">
                          <dt>{copy.workflowCard.cdnCredentialLabel}:</dt>
                          <dd className={wf.cdnConfigured ? 'text-ok' : 'text-warn'}>
                            {wf.cdnConfigured ? copy.workflowCard.cdnConfiguredYes : copy.workflowCard.cdnConfiguredNo}
                          </dd>
                        </div>
                      </dl>
                    </div>

                    {effectiveCanWrite ? (
                      <div className="flex flex-wrap items-center gap-2">
                        {wf.legalHoldActive ? (
                          <button
                            type="button"
                            data-offboard-action="start-purge"
                            data-workflow-key={wf.safeKey}
                            disabled
                            onClick={() => openConfirmDialog(wf, 'INITIAL_PURGE')}
                            className="ui-interactive inline-flex min-h-11 cursor-not-allowed items-center justify-center rounded-[var(--radius-control)] border border-danger bg-danger-soft px-4 py-2 text-sm font-medium text-danger opacity-70"
                          >
                            {copy.workflowCard.startPurgeBlockedAction}
                          </button>
                        ) : wf.overallStatus === 'ready_to_purge' ? (
                          <button
                            type="button"
                            data-offboard-action="start-purge"
                            data-workflow-key={wf.safeKey}
                            onClick={() => openConfirmDialog(wf, 'INITIAL_PURGE')}
                            className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 py-2 text-sm font-medium text-on-brand hover:bg-brand-strong"
                          >
                            {copy.workflowCard.startPurgeAction}
                          </button>
                        ) : wf.overallStatus === 'partial_failed' ? (
                          <button
                            type="button"
                            data-offboard-action="retry-failed"
                            data-workflow-key={wf.safeKey}
                            onClick={() => openConfirmDialog(wf, 'RETRY_FAILED_ONLY')}
                            className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 py-2 text-sm font-medium text-on-brand hover:bg-brand-strong"
                          >
                            {copy.workflowCard.retryFailedAction}
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                  </div>

                  {wf.legalHoldActive ? (
                    <div
                      data-legal-hold-banner={wf.safeKey}
                      role="status"
                      className="space-y-1.5 rounded-[var(--radius-control)] border border-danger bg-danger-soft px-4 py-3 text-danger"
                    >
                      <p className="text-sm font-semibold">{copy.workflowCard.legalHoldTitle}</p>
                      <dl className="grid min-w-0 grid-cols-1 gap-1 text-xs sm:grid-cols-2">
                        <div className="min-w-0">
                          <dt className="font-medium">{copy.workflowCard.legalHoldCaseLabel}</dt>
                          <dd className="font-mono [overflow-wrap:anywhere]">{wf.legalHoldCaseRef ?? '—'}</dd>
                        </div>
                        <div className="min-w-0">
                          <dt className="font-medium">{copy.workflowCard.legalHoldReasonLabel}</dt>
                          <dd className="[overflow-wrap:anywhere]">{wf.legalHoldReason ?? '—'}</dd>
                        </div>
                      </dl>
                      <p className="text-xs [overflow-wrap:anywhere]">{copy.workflowCard.legalHoldGuardHint}</p>
                    </div>
                  ) : null}

                  <div className="min-w-0 space-y-2">
                    <p className="text-xs font-medium text-ink-muted">{copy.subsystems.heading}</p>
                    <ul data-subsystem-list={wf.safeKey} className="grid min-w-0 grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
                      {wf.subsystems.map((sub) => (
                        <li
                          key={sub.key}
                          data-subsystem-key={sub.key}
                          data-subsystem-status={sub.status}
                          className="min-w-0 space-y-1.5 rounded-[var(--radius-control)] border border-line bg-surface-muted p-3"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-medium text-ink">{copy.subsystems.labels[sub.key]}</span>
                            <span
                              className={`inline-flex shrink-0 items-center rounded-[var(--radius-pill)] px-2 py-0.5 text-xs font-medium ${subsystemStatusToneClass(sub.status)}`}
                            >
                              {copy.subsystems.statuses[sub.status]}
                            </span>
                          </div>
                          {sub.key === 'cdn_cache' && !wf.cdnConfigured ? (
                            <p className="text-xs text-warn [overflow-wrap:anywhere]">{copy.subsystems.cdnUnconfiguredNote}</p>
                          ) : null}
                          {sub.status === 'failed' && sub.failureDetail ? (
                            <p className="text-xs text-danger [overflow-wrap:anywhere]">{sub.failureDetail}</p>
                          ) : null}
                          {sub.updatedAtUtc8 ? (
                            <p className="text-xs text-ink-muted">
                              {copy.subsystems.updatedAtPrefix}
                              {sub.updatedAtUtc8}
                            </p>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  </div>

                  {wf.overallStatus === 'partial_failed' && failedSubsystems.length > 0 ? (
                    <div
                      data-failed-subsystems-summary={wf.safeKey}
                      className="space-y-1 rounded-[var(--radius-control)] bg-danger-soft px-4 py-3 text-xs text-danger"
                    >
                      <p className="font-semibold">{copy.workflowCard.failedSummaryTitle}</p>
                      <ul className="list-inside list-disc space-y-0.5">
                        {failedSubsystems.map((sub) => (
                          <li key={sub.key} className="[overflow-wrap:anywhere]">
                            <span className="font-medium">{copy.subsystems.labels[sub.key]}</span>
                            {sub.failureDetail ? ` — ${sub.failureDetail}` : ''}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}

                  {wf.overallStatus === 'pending_external' ? (
                    <div className="rounded-[var(--radius-control)] bg-warn-soft px-4 py-3 text-xs text-warn">{copy.workflowCard.pendingExternalWarning}</div>
                  ) : null}

                  {wf.overallStatus === 'completed' && wf.completionReceipt ? (
                    <div
                      data-offboard-completion-receipt={wf.safeKey}
                      className="space-y-2 rounded-[var(--radius-control)] border border-line bg-ok-soft px-4 py-3 text-ok"
                    >
                      <p className="text-sm font-semibold">{copy.workflowCard.receiptTitle}</p>
                      <p className="text-xs font-medium text-ink [overflow-wrap:anywhere]">{copy.workflowCard.rollingColdBackupNotice}</p>
                      <dl className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-muted">
                        <div className="flex items-center gap-1">
                          <dt>{copy.workflowCard.receiptRefLabel}:</dt>
                          <dd className="font-mono text-ink">{wf.completionReceipt.receiptRef}</dd>
                        </div>
                        <div className="flex items-center gap-1">
                          <dt>{copy.workflowCard.receiptTicketLabel}:</dt>
                          <dd className="font-mono text-ink">{wf.completionReceipt.ticketRef}</dd>
                        </div>
                        <div className="flex items-center gap-1">
                          <dt>{copy.workflowCard.receiptOperatorLabel}:</dt>
                          <dd className="font-mono text-ink">{wf.completionReceipt.operatorShortRef}</dd>
                        </div>
                        <div className="flex items-center gap-1">
                          <dt>{copy.workflowCard.receiptCompletedAtLabel}:</dt>
                          <dd className="text-ink">{wf.completionReceipt.completedAtUtc8}</dd>
                        </div>
                      </dl>
                    </div>
                  ) : null}
                </article>
              )
            })}
          </div>
        )}
      </section>

      <section
        data-offboard-section="retention-policies"
        aria-labelledby={policyHeadingId}
        className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="space-y-1">
          <h2 id={policyHeadingId} className="type-h2 text-ink">
            {copy.retentionPolicies.heading}
          </h2>
          <p className="type-caption text-ink-muted">{copy.retentionPolicies.description}</p>
        </div>

        {snapshot.retentionPolicies.length === 0 ? (
          <p className="text-sm text-ink-muted">{copy.retentionPolicies.empty}</p>
        ) : (
          <>
            {showDesktopTables ? (
              <div
                // biome-ignore lint/a11y/noNoninteractiveTabindex: MWG responsive-table requires keyboard-scrollable container
                tabIndex={0}
                className={desktopContainerClass}
              >
                <table className="w-full min-w-[640px] border-collapse text-left text-sm">
                  <thead>
                    <tr className="border-b border-line text-xs text-ink-muted">
                      <th scope="col" className="py-2.5 pr-4 font-medium">
                        {copy.retentionPolicies.columns.policyCode}
                      </th>
                      <th scope="col" className="py-2.5 pr-4 font-medium">
                        {copy.retentionPolicies.columns.dataCategory}
                      </th>
                      <th scope="col" className="py-2.5 pr-4 font-medium">
                        {copy.retentionPolicies.columns.activePurgeSla}
                      </th>
                      <th scope="col" className="py-2.5 pr-4 font-medium">
                        {copy.retentionPolicies.columns.coldBackupDays}
                      </th>
                      <th scope="col" className="py-2.5 pr-4 font-medium">
                        {copy.retentionPolicies.columns.rollingRule}
                      </th>
                      <th scope="col" className="py-2.5 font-medium">
                        {copy.retentionPolicies.columns.statutoryBasis}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {snapshot.retentionPolicies.map((pol) => (
                      <tr key={pol.safeKey} className="align-top">
                        <td className="py-3 pr-4 font-mono text-xs text-ink">{pol.policyCode}</td>
                        <td className="py-3 pr-4 text-ink">{resolveCategoryLabel(copy, pol.dataCategory)}</td>
                        <td className="py-3 pr-4 text-xs text-ink-muted [overflow-wrap:anywhere]">{pol.activePurgeSla}</td>
                        <td className="py-3 pr-4 font-medium text-ink">
                          {pol.coldBackupRetentionDays}
                          {copy.retentionPolicies.daysSuffix}
                        </td>
                        <td className="py-3 pr-4 text-xs text-ink-muted [overflow-wrap:anywhere]">{pol.rollingPurgeRule}</td>
                        <td className="py-3 text-xs text-ink-muted [overflow-wrap:anywhere]">{pol.statutoryBasis}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}

            {showMobileCards ? (
              <div className={mobileContainerClass}>
                {snapshot.retentionPolicies.map((pol) => (
                  <article key={pol.safeKey} data-mobile-card="true" className="min-w-0 space-y-2 rounded-[var(--radius-control)] border border-line p-3.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-xs font-semibold text-ink">{pol.policyCode}</span>
                      <span className="rounded-[var(--radius-pill)] bg-info-soft px-2 py-0.5 text-xs font-medium text-info">
                        {pol.coldBackupRetentionDays}
                        {copy.retentionPolicies.daysSuffix}
                      </span>
                    </div>
                    <p className="text-sm font-medium text-ink [overflow-wrap:anywhere]">{resolveCategoryLabel(copy, pol.dataCategory)}</p>
                    <p className="text-xs text-ink-muted [overflow-wrap:anywhere]">{pol.activePurgeSla}</p>
                    <p className="text-xs text-ink-muted [overflow-wrap:anywhere]">{pol.rollingPurgeRule}</p>
                    <p className="text-xs text-ink-subtle [overflow-wrap:anywhere]">{pol.statutoryBasis}</p>
                  </article>
                ))}
              </div>
            ) : null}
          </>
        )}
      </section>

      <section
        data-offboard-section="upcoming-expirations"
        aria-labelledby={expiryHeadingId}
        className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="space-y-1">
          <h2 id={expiryHeadingId} className="type-h2 text-ink">
            {copy.upcomingExpirations.heading}
          </h2>
          <p className="type-caption text-ink-muted">{copy.upcomingExpirations.description}</p>
        </div>

        {snapshot.upcomingExpirations.length === 0 ? (
          <p className="text-sm text-ink-muted">{copy.upcomingExpirations.empty}</p>
        ) : (
          <>
            {showDesktopTables ? (
              <div
                // biome-ignore lint/a11y/noNoninteractiveTabindex: MWG responsive-table requires keyboard-scrollable container
                tabIndex={0}
                className={desktopContainerClass}
              >
                <table className="w-full min-w-[640px] border-collapse text-left text-sm">
                  <thead>
                    <tr className="border-b border-line text-xs text-ink-muted">
                      <th scope="col" className="py-2.5 pr-4 font-medium">
                        {copy.upcomingExpirations.columns.taskRef}
                      </th>
                      <th scope="col" className="py-2.5 pr-4 font-medium">
                        {copy.upcomingExpirations.columns.tenant}
                      </th>
                      <th scope="col" className="py-2.5 pr-4 font-medium">
                        {copy.upcomingExpirations.columns.dataScope}
                      </th>
                      <th scope="col" className="py-2.5 pr-4 font-medium">
                        {copy.upcomingExpirations.columns.scheduledAt}
                      </th>
                      <th scope="col" className="py-2.5 pr-4 font-medium">
                        {copy.upcomingExpirations.columns.remainingDays}
                      </th>
                      <th scope="col" className="py-2.5 font-medium">
                        {copy.upcomingExpirations.columns.holdGuard}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {snapshot.upcomingExpirations.map((task) => (
                      <tr key={task.safeKey} className="align-top">
                        <td className="py-3 pr-4 font-mono text-xs text-ink">{task.taskShortRef}</td>
                        <td className="py-3 pr-4 text-ink">
                          <span className="font-medium [overflow-wrap:anywhere]">{task.merchantName}</span>
                          <span className="ml-1.5 font-mono text-xs text-ink-muted">({task.tenantShortRef})</span>
                        </td>
                        <td className="py-3 pr-4 text-xs text-ink-muted [overflow-wrap:anywhere]">{task.dataScope}</td>
                        <td className="py-3 pr-4 text-xs text-ink">{task.scheduledPurgeAtUtc8}</td>
                        <td className="py-3 pr-4 font-medium text-ink">
                          {task.remainingDays}
                          {copy.upcomingExpirations.remainingDaysSuffix}
                        </td>
                        <td className="py-3">
                          <span
                            className={`inline-flex rounded-[var(--radius-pill)] px-2.5 py-0.5 text-xs font-medium ${
                              task.legalHoldBlocked ? 'bg-danger-soft text-danger' : 'bg-ok-soft text-ok'
                            }`}
                          >
                            {task.legalHoldBlocked ? copy.upcomingExpirations.holdActive : copy.upcomingExpirations.holdClear}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}

            {showMobileCards ? (
              <div className={mobileContainerClass}>
                {snapshot.upcomingExpirations.map((task) => (
                  <article key={task.safeKey} data-mobile-card="true" className="min-w-0 space-y-2 rounded-[var(--radius-control)] border border-line p-3.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-xs text-ink-muted">{task.taskShortRef}</span>
                      <span
                        className={`rounded-[var(--radius-pill)] px-2 py-0.5 text-xs font-medium ${
                          task.legalHoldBlocked ? 'bg-danger-soft text-danger' : 'bg-ok-soft text-ok'
                        }`}
                      >
                        {task.legalHoldBlocked ? copy.upcomingExpirations.holdActive : copy.upcomingExpirations.holdClear}
                      </span>
                    </div>
                    <p className="text-sm font-medium text-ink [overflow-wrap:anywhere]">
                      {task.merchantName} ({task.tenantShortRef})
                    </p>
                    <p className="text-xs text-ink-muted [overflow-wrap:anywhere]">{task.dataScope}</p>
                    <p className="text-xs text-ink-muted">
                      {task.scheduledPurgeAtUtc8} · {task.remainingDays}
                      {copy.upcomingExpirations.remainingDaysSuffix}
                    </p>
                  </article>
                ))}
              </div>
            ) : null}
          </>
        )}
      </section>

      <section
        data-offboard-section="deletion-audit-logs"
        aria-labelledby={auditHeadingId}
        className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="space-y-1">
          <h2 id={auditHeadingId} className="type-h2 text-ink">
            {copy.deletionAuditLogs.heading}
          </h2>
          <p className="type-caption text-ink-muted">{copy.deletionAuditLogs.description}</p>
        </div>

        {snapshot.deletionAuditLogs.length === 0 ? (
          <p className="text-sm text-ink-muted">{copy.deletionAuditLogs.empty}</p>
        ) : (
          <>
            {showDesktopTables ? (
              <div
                // biome-ignore lint/a11y/noNoninteractiveTabindex: MWG responsive-table requires keyboard-scrollable container
                tabIndex={0}
                className={desktopContainerClass}
              >
                <table className="w-full min-w-[640px] border-collapse text-left text-sm">
                  <thead>
                    <tr className="border-b border-line text-xs text-ink-muted">
                      <th scope="col" className="py-2.5 pr-4 font-medium">
                        {copy.deletionAuditLogs.columns.auditRef}
                      </th>
                      <th scope="col" className="py-2.5 pr-4 font-medium">
                        {copy.deletionAuditLogs.columns.tenant}
                      </th>
                      <th scope="col" className="py-2.5 pr-4 font-medium">
                        {copy.deletionAuditLogs.columns.ticketRef}
                      </th>
                      <th scope="col" className="py-2.5 pr-4 font-medium">
                        {copy.deletionAuditLogs.columns.operatorRef}
                      </th>
                      <th scope="col" className="py-2.5 pr-4 font-medium">
                        {copy.deletionAuditLogs.columns.subsystemsProgress}
                      </th>
                      <th scope="col" className="py-2.5 pr-4 font-medium">
                        {copy.deletionAuditLogs.columns.outcome}
                      </th>
                      <th scope="col" className="py-2.5 font-medium">
                        {copy.deletionAuditLogs.columns.executedAt}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {snapshot.deletionAuditLogs.map((log) => (
                      <tr key={log.safeKey} className="align-top">
                        <td className="py-3 pr-4 font-mono text-xs text-ink">{log.auditReceiptRef}</td>
                        <td className="py-3 pr-4 text-ink">
                          <span className="font-medium [overflow-wrap:anywhere]">{log.merchantName}</span>
                          <span className="ml-1.5 font-mono text-xs text-ink-muted">({log.tenantShortRef})</span>
                        </td>
                        <td className="py-3 pr-4 font-mono text-xs text-ink">{log.ticketRef}</td>
                        <td className="py-3 pr-4 font-mono text-xs text-ink-muted">{log.operatorShortRef}</td>
                        <td className="py-3 pr-4 text-xs text-ink">
                          {log.clearedSubsystemsCount} / {log.totalSubsystemsCount}
                        </td>
                        <td className="py-3 pr-4">
                          <span
                            className={`inline-flex rounded-[var(--radius-pill)] px-2.5 py-0.5 text-xs font-medium ${overallStatusToneClass(log.outcomeStatus)}`}
                          >
                            {copy.overallStatuses[log.outcomeStatus]}
                          </span>
                        </td>
                        <td className="py-3 text-xs text-ink-muted">{log.executedAtUtc8}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}

            {showMobileCards ? (
              <div className={mobileContainerClass}>
                {snapshot.deletionAuditLogs.map((log) => (
                  <article key={log.safeKey} data-mobile-card="true" className="min-w-0 space-y-2 rounded-[var(--radius-control)] border border-line p-3.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-xs font-semibold text-ink">{log.auditReceiptRef}</span>
                      <span className={`rounded-[var(--radius-pill)] px-2 py-0.5 text-xs font-medium ${overallStatusToneClass(log.outcomeStatus)}`}>
                        {copy.overallStatuses[log.outcomeStatus]}
                      </span>
                    </div>
                    <p className="text-sm font-medium text-ink [overflow-wrap:anywhere]">
                      {log.merchantName} ({log.tenantShortRef})
                    </p>
                    <p className="font-mono text-xs text-ink-muted">
                      {log.ticketRef} · {log.operatorShortRef} · {log.clearedSubsystemsCount}/{log.totalSubsystemsCount}
                    </p>
                    <p className="text-xs text-ink-subtle">{log.executedAtUtc8}</p>
                  </article>
                ))}
              </div>
            ) : null}
          </>
        )}
      </section>

      <TenantOffboardDialog
        id="tenant-offboard-confirm-dialog"
        open={dialogOpen}
        onOpenChange={(nextOpen) => {
          if (!isSubmitting) {
            setDialogOpen(nextOpen)
          }
        }}
        title={dialogMode === 'RETRY_FAILED_ONLY' ? copy.dialog.retryFailedTitle : copy.dialog.initialPurgeTitle}
        description={copy.dialog.description}
        closeLabel={copy.dialog.closeAction}
        preventDismiss={isSubmitting}
        viewportMode={viewportMode}
      >
        {activeDialogWorkflow ? (
          <form noValidate onSubmit={(e) => void handleDialogSubmit(e)} className="min-w-0 space-y-4">
            <div className="space-y-2 rounded-[var(--radius-control)] border border-line bg-surface-muted p-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-ink-muted">{copy.dialog.targetTenantLabel}</span>
                <span className="font-medium text-ink [overflow-wrap:anywhere]">
                  {activeDialogWorkflow.merchantName} ({activeDialogWorkflow.tenantShortRef})
                </span>
              </div>
              <div className="space-y-1">
                <span className="block text-ink-muted">{copy.dialog.targetSubsystemsLabel}</span>
                <div className="flex flex-wrap gap-1.5">
                  {activeDialogTargetSubsystems.map((key) => (
                    <span key={key} className="rounded-[var(--radius-pill)] bg-brand-soft px-2.5 py-0.5 font-medium text-brand">
                      {copy.subsystems.labels[key]}
                    </span>
                  ))}
                </div>
              </div>
            </div>

            {submitErrorKind ? (
              <div
                role="alert"
                data-offboard-submit-error={submitErrorKind}
                className="rounded-[var(--radius-control)] bg-danger-soft px-3.5 py-2.5 text-xs text-danger [overflow-wrap:anywhere]"
              >
                {submitErrorKind === 'forbidden'
                  ? copy.dialog.errors.forbidden
                  : submitErrorKind === 'legal_hold_blocked'
                    ? copy.dialog.errors.legalHoldBlocked
                    : copy.dialog.errors.serverError}
              </div>
            ) : null}

            <div className="space-y-1.5">
              <label htmlFor={ticketInputId} className="block text-xs font-medium text-ink">
                {copy.dialog.ticketLabel}
              </label>
              <input
                ref={ticketInputRef}
                id={ticketInputId}
                type="text"
                name="ticketRef"
                autoComplete="off"
                value={draftTicket}
                aria-invalid={fieldError?.field === 'ticketRef' ? 'true' : 'false'}
                aria-describedby={fieldError?.field === 'ticketRef' ? ticketErrorId : undefined}
                onChange={(e) => {
                  setDraftTicket(e.target.value)
                  if (fieldError?.field === 'ticketRef') setFieldError(null)
                }}
                placeholder={copy.dialog.ticketPlaceholder}
                className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
              />
              {fieldError?.field === 'ticketRef' ? (
                <p id={ticketErrorId} role="alert" className="text-xs text-danger">
                  {fieldError.message}
                </p>
              ) : null}
            </div>

            <div className="space-y-1.5">
              <label htmlFor={reasonInputId} className="block text-xs font-medium text-ink">
                {copy.dialog.reasonLabel}
              </label>
              <textarea
                ref={reasonInputRef}
                id={reasonInputId}
                name="reason"
                rows={3}
                value={draftReason}
                aria-invalid={fieldError?.field === 'reason' ? 'true' : 'false'}
                aria-describedby={fieldError?.field === 'reason' ? reasonErrorId : undefined}
                onChange={(e) => {
                  setDraftReason(e.target.value)
                  if (fieldError?.field === 'reason') setFieldError(null)
                }}
                placeholder={copy.dialog.reasonPlaceholder}
                className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
              />
              {fieldError?.field === 'reason' ? (
                <p id={reasonErrorId} role="alert" className="text-xs text-danger">
                  {fieldError.message}
                </p>
              ) : null}
            </div>

            <div className="space-y-1.5">
              <label htmlFor={otpInputId} className="block text-xs font-medium text-ink">
                {copy.dialog.otpLabel}
              </label>
              <input
                ref={otpInputRef}
                id={otpInputId}
                type="text"
                name="otpCode"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={draftOtp}
                aria-invalid={fieldError?.field === 'otpCode' ? 'true' : 'false'}
                aria-describedby={fieldError?.field === 'otpCode' ? otpErrorId : undefined}
                onChange={(e) => {
                  setDraftOtp(e.target.value)
                  if (fieldError?.field === 'otpCode') setFieldError(null)
                }}
                placeholder={copy.dialog.otpPlaceholder}
                className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 font-mono text-sm tracking-widest text-ink placeholder:font-sans placeholder:tracking-normal placeholder:text-ink-subtle"
              />
              {fieldError?.field === 'otpCode' ? (
                <p id={otpErrorId} role="alert" className="text-xs text-danger">
                  {fieldError.message}
                </p>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2.5 border-t border-line pt-4">
              <button
                type="button"
                data-safe-cancel="true"
                disabled={isSubmitting}
                onClick={() => setDialogOpen(false)}
                className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface px-4 py-2 text-sm font-medium text-ink hover:bg-surface-hover disabled:pointer-events-none disabled:opacity-45"
              >
                {copy.dialog.cancelAction}
              </button>
              <button
                type="submit"
                disabled={isSubmitting}
                aria-busy={isSubmitting ? 'true' : undefined}
                className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 py-2 text-sm font-medium text-on-brand hover:bg-brand-strong disabled:pointer-events-none disabled:opacity-55"
              >
                {isSubmitting
                  ? copy.dialog.submittingAction
                  : dialogMode === 'RETRY_FAILED_ONLY'
                    ? copy.dialog.confirmRetryAction
                    : copy.dialog.confirmInitialAction}
              </button>
            </div>
          </form>
        ) : null}
      </TenantOffboardDialog>
    </div>
  )
}

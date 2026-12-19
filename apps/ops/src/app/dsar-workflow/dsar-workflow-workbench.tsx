'use client'

import { type FormEvent, useCallback, useEffect, useId, useRef, useState } from 'react'
import { DsarActionDialog } from './dsar-action-dialog'
import {
  buildDsarCasesSnapshotUrl,
  buildDsarErasureEndpoint,
  buildDsarExportBundleEndpoint,
  buildDsarRectifyEndpoint,
  buildDsarSignedLinkEndpoint,
  canRoleMutateDsarCases,
  classifyDsarHttpFailure,
  computeDsarStatutoryCountdown,
  createDefaultDsarWorkflowSnapshot,
  type DsarCaseKind,
  type DsarCaseRecord,
  type DsarCaseStatus,
  type DsarDialogFieldKey,
  type DsarFilterParams,
  type DsarGateErrorCode,
  type DsarResponsibilityRole,
  type DsarSubsystemCode,
  type DsarSubsystemStatus,
  type DsarWorkflowMessages,
  type DsarWorkflowSnapshot,
  type DsarWriteActionKind,
  evaluateDsarVerificationGate,
  filterDsarCases,
  finalizeDsarRectification,
  finalizeDsarSignedLinkDelivery,
  getTargetSubsystemsForExecution,
  isDsarWorkflowSnapshotEmpty,
  type OpsDsarViewState,
  parseDsarWorkflowSnapshotPayload,
  preflightDsarWriteAction,
  reconcileDsarErasureSubsystems,
  reconcileDsarExportOutcome,
  toggleDsarErasureScopeConfirmed,
  updateDsarCaseVerification,
} from './dsar-workflow-model'
import enCopy from './messages.en.json'
import zhCopy from './messages.zh-CN.json'

export interface DsarWorkflowWorkbenchProps {
  readonly locale: string
  readonly currentStaffId: string
  readonly currentStaffRole: string
  readonly viewState?: OpsDsarViewState | null
  readonly initialSnapshot?: DsarWorkflowSnapshot
  readonly initialFilters?: Partial<DsarFilterParams>
  readonly autoFetchOnMount?: boolean
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly nowProvider?: () => number
  readonly onSnapshotUpdate?: (next: DsarWorkflowSnapshot) => void
  readonly onGateError?: (errorCode: DsarGateErrorCode) => void
}

function getSubsystemLabel(code: DsarSubsystemCode, copy: DsarWorkflowMessages): string {
  switch (code) {
    case 'database':
      return copy.erasureFlow.subsystemDatabase
    case 'object_storage':
      return copy.erasureFlow.subsystemObjectStorage
    case 'log_archive':
      return copy.erasureFlow.subsystemLogArchive
    case 'mail_queue':
      return copy.erasureFlow.subsystemMailQueue
  }
}

function getSubsystemStatusLabel(status: DsarSubsystemStatus, copy: DsarWorkflowMessages): string {
  switch (status) {
    case 'succeeded':
      return copy.erasureFlow.subStatusSucceeded
    case 'failed':
      return copy.erasureFlow.subStatusFailed
    case 'exempted':
      return copy.erasureFlow.subStatusExempted
    default:
      return copy.erasureFlow.subStatusPending
  }
}

function getSubsystemBadgeTone(status: DsarSubsystemStatus): string {
  switch (status) {
    case 'succeeded':
      return 'border-ok bg-ok-soft text-ok'
    case 'failed':
      return 'border-danger bg-danger-soft text-danger'
    case 'exempted':
      return 'border-info bg-info-soft text-info'
    default:
      return 'border-line bg-surface-muted text-ink-muted'
  }
}

function getCaseStatusTone(status: DsarCaseStatus): string {
  switch (status) {
    case 'completed':
      return 'border-ok bg-ok-soft text-ok'
    case 'partial_failure':
    case 'bundle_failed':
    case 'blocked_legal_hold':
      return 'border-danger bg-danger-soft text-danger'
    case 'bundle_ready':
    case 'verified_ready':
      return 'border-info bg-info-soft text-info'
    default:
      return 'border-warn bg-warn-soft text-warn'
  }
}

function getExemptionCategoryLabel(category: 'tax_billing' | 'audit_trail' | 'dispute_evidence', copy: DsarWorkflowMessages): string {
  switch (category) {
    case 'tax_billing':
      return copy.erasureFlow.exemptionTaxBilling
    case 'audit_trail':
      return copy.erasureFlow.exemptionAuditTrail
    case 'dispute_evidence':
      return copy.erasureFlow.exemptionDisputeEvidence
  }
}

export function DsarWorkflowWorkbench({
  locale,
  currentStaffRole,
  viewState = null,
  initialSnapshot,
  initialFilters,
  autoFetchOnMount = false,
  viewportMode = 'auto',
  nowProvider,
  onSnapshotUpdate,
  onGateError,
}: DsarWorkflowWorkbenchProps) {
  const copy: DsarWorkflowMessages = locale === 'en' ? enCopy : zhCopy
  const filterHeadingId = useId()
  const tableCaptionId = useId()
  const roleFilterId = useId()
  const kindFilterId = useId()
  const keywordInputId = useId()
  const proofInputId = useId()
  const dialogAlertId = useId()
  const fieldNameInputId = useId()
  const prevValInputId = useId()
  const corrValInputId = useId()
  const evidenceInputId = useId()
  const ticketRefInputId = useId()
  const auditReasonInputId = useId()
  const totpInputId = useId()

  const nowMs = nowProvider ? nowProvider() : Date.now()

  const [activeFilters, setActiveFilters] = useState<DsarFilterParams>(() => ({
    role: initialFilters?.role ?? 'ALL',
    kind: initialFilters?.kind ?? 'ALL',
    keyword: initialFilters?.keyword?.trim() ?? '',
  }))
  const [draftRoleFilter, setDraftRoleFilter] = useState<'ALL' | DsarResponsibilityRole>(() => initialFilters?.role ?? 'ALL')
  const [draftKindFilter, setDraftKindFilter] = useState<'ALL' | DsarCaseKind>(() => initialFilters?.kind ?? 'ALL')
  const [draftKeyword, setDraftKeyword] = useState<string>(() => initialFilters?.keyword?.trim() ?? '')

  const [runtimeState, setRuntimeState] = useState<'ready' | OpsDsarViewState>(() => {
    if (viewState) return viewState
    if (autoFetchOnMount && !initialSnapshot) return 'loading'
    if (initialSnapshot && isDsarWorkflowSnapshotEmpty(initialSnapshot)) return 'empty'
    return 'ready'
  })

  const [snapshot, setSnapshot] = useState<DsarWorkflowSnapshot>(
    () => initialSnapshot ?? createDefaultDsarWorkflowSnapshot({ currentRole: currentStaffRole, nowMs }),
  )

  const prevInitialSnapshotRef = useRef(initialSnapshot)
  useEffect(() => {
    if (initialSnapshot && initialSnapshot !== prevInitialSnapshotRef.current) {
      prevInitialSnapshotRef.current = initialSnapshot
      setSnapshot(initialSnapshot)
      const resetFilters: DsarFilterParams = {
        role: initialFilters?.role ?? 'ALL',
        kind: initialFilters?.kind ?? 'ALL',
        keyword: initialFilters?.keyword?.trim() ?? '',
      }
      setActiveFilters(resetFilters)
      setDraftRoleFilter(resetFilters.role)
      setDraftKindFilter(resetFilters.kind)
      setDraftKeyword(resetFilters.keyword)
      setSelectedCaseRef(initialSnapshot.cases[0]?.caseRef ?? '')
      setRuntimeState(isDsarWorkflowSnapshotEmpty(initialSnapshot) ? 'empty' : 'ready')
    }
  }, [initialSnapshot, initialFilters])

  const [selectedCaseRef, setSelectedCaseRef] = useState<string>(() => snapshot.cases[0]?.caseRef ?? '')
  const [caseErrorCode, setCaseErrorCode] = useState<DsarGateErrorCode | null>(null)
  const [liveAnnouncement, setLiveAnnouncement] = useState('')

  const activeCase =
    snapshot.cases.find((item) => item.caseRef === selectedCaseRef) ?? filterDsarCases(snapshot.cases, activeFilters)[0] ?? snapshot.cases[0] ?? null

  const [draftProofRef, setDraftProofRef] = useState<string>(() => activeCase?.verification.identityProofRef ?? '')
  const [draftIdentityVerified, setDraftIdentityVerified] = useState<boolean>(() => activeCase?.verification.identityVerified ?? false)
  const [draftTenantVerified, setDraftTenantVerified] = useState<boolean>(() => activeCase?.verification.tenantScopeVerified ?? false)

  // 原生 <dialog> 状态与字段引用
  const [dialogMode, setDialogMode] = useState<DsarWriteActionKind | null>(null)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [dialogError, setDialogError] = useState<DsarGateErrorCode | null>(null)
  const [dialogInvalidField, setDialogInvalidField] = useState<DsarDialogFieldKey | null>(null)

  const [fieldName, setFieldName] = useState('')
  const [previousValueSummary, setPreviousValueSummary] = useState('')
  const [correctedValue, setCorrectedValue] = useState('')
  const [verificationEvidence, setVerificationEvidence] = useState('')
  const [ticketRef, setTicketRef] = useState('')
  const [auditReason, setAuditReason] = useState('')
  const [totpCode, setTotpCode] = useState('')

  const fieldNameRef = useRef<HTMLInputElement>(null)
  const previousValueRef = useRef<HTMLInputElement>(null)
  const correctedValueRef = useRef<HTMLInputElement>(null)
  const evidenceRef = useRef<HTMLInputElement>(null)
  const ticketRefEl = useRef<HTMLInputElement>(null)
  const auditReasonEl = useRef<HTMLTextAreaElement>(null)
  const totpCodeEl = useRef<HTMLInputElement>(null)

  const initialMountFetchedRef = useRef(false)
  const initialFiltersRef = useRef(activeFilters)

  const activeCaseRefValue = activeCase?.caseRef ?? ''
  const activeProofValue = activeCase?.verification.identityProofRef ?? ''
  const activeIdentityChecked = activeCase?.verification.identityVerified ?? false
  const activeTenantChecked = activeCase?.verification.tenantScopeVerified ?? false
  const lastSelectedCaseRef = useRef(activeCaseRefValue)

  useEffect(() => {
    if (!activeCaseRefValue) return
    setDraftProofRef(activeProofValue)
    setDraftIdentityVerified(activeIdentityChecked)
    setDraftTenantVerified(activeTenantChecked)
    if (lastSelectedCaseRef.current !== activeCaseRefValue) {
      lastSelectedCaseRef.current = activeCaseRefValue
      setCaseErrorCode(null)
    }
  }, [activeCaseRefValue, activeProofValue, activeIdentityChecked, activeTenantChecked])

  const commitSnapshot = useCallback(
    (next: DsarWorkflowSnapshot) => {
      setSnapshot(next)
      onSnapshotUpdate?.(next)
    },
    [onSnapshotUpdate],
  )

  const updateSingleCase = useCallback(
    (caseRef: string, updater: (prev: DsarCaseRecord) => DsarCaseRecord) => {
      setSnapshot((prevSnapshot) => {
        const nextCases = prevSnapshot.cases.map((item) => (item.caseRef === caseRef ? updater(item) : item))
        const nextSnapshot: DsarWorkflowSnapshot = {
          ...prevSnapshot,
          cases: nextCases,
        }
        onSnapshotUpdate?.(nextSnapshot)
        return nextSnapshot
      })
    },
    [onSnapshotUpdate],
  )

  const loadCasesFromApi = useCallback(
    async (filtersToFetch: DsarFilterParams) => {
      setRuntimeState('loading')
      try {
        const resp = await fetch(buildDsarCasesSnapshotUrl(filtersToFetch), {
          method: 'GET',
          headers: { Accept: 'application/json' },
        })
        if (!resp.ok) {
          setRuntimeState(classifyDsarHttpFailure(resp.status))
          return
        }
        const rawJson = (await resp.json()) as unknown
        const parsed = parseDsarWorkflowSnapshotPayload(rawJson, { currentRole: currentStaffRole })
        if (!parsed.ok) {
          setRuntimeState('error')
          return
        }
        commitSnapshot(parsed.snapshot)
        if (parsed.snapshot.cases[0]) {
          setSelectedCaseRef(parsed.snapshot.cases[0].caseRef)
        }
        setRuntimeState(isDsarWorkflowSnapshotEmpty(parsed.snapshot) ? 'empty' : 'ready')
      } catch {
        setRuntimeState('error')
      }
    },
    [commitSnapshot, currentStaffRole],
  )

  useEffect(() => {
    if (!autoFetchOnMount || viewState || initialSnapshot) return
    if (initialMountFetchedRef.current) return
    initialMountFetchedRef.current = true
    void loadCasesFromApi(initialFiltersRef.current)
  }, [autoFetchOnMount, viewState, initialSnapshot, loadCasesFromApi])

  const effectiveState = viewState ?? runtimeState
  const canWrite = canRoleMutateDsarCases(currentStaffRole) && snapshot.canWrite
  const filteredCases = filterDsarCases(snapshot.cases, activeFilters)

  function focusDialogField(field: DsarDialogFieldKey | undefined) {
    if (!field) return
    const map: Record<DsarDialogFieldKey, HTMLElement | null> = {
      fieldName: fieldNameRef.current,
      previousValueSummary: previousValueRef.current,
      correctedValue: correctedValueRef.current,
      verificationEvidence: evidenceRef.current,
      ticketRef: ticketRefEl.current,
      auditReason: auditReasonEl.current,
      totpCode: totpCodeEl.current,
    }
    map[field]?.focus()
  }

  function handleFilterSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const nextFilters: DsarFilterParams = {
      role: draftRoleFilter,
      kind: draftKindFilter,
      keyword: draftKeyword.trim(),
    }
    setActiveFilters(nextFilters)
    const nextMatched = filterDsarCases(snapshot.cases, nextFilters)
    if (nextMatched.length > 0 && !nextMatched.some((item) => item.caseRef === selectedCaseRef)) {
      setSelectedCaseRef(nextMatched[0]?.caseRef ?? '')
    }
    setLiveAnnouncement(copy.liveAnnouncer.filterApplied)
    if (autoFetchOnMount) {
      void loadCasesFromApi(nextFilters)
    }
  }

  function handleFilterReset() {
    const reset: DsarFilterParams = { role: 'ALL', kind: 'ALL', keyword: '' }
    setDraftRoleFilter('ALL')
    setDraftKindFilter('ALL')
    setDraftKeyword('')
    setActiveFilters(reset)
    if (snapshot.cases[0]) {
      setSelectedCaseRef(snapshot.cases[0].caseRef)
    }
    setLiveAnnouncement(copy.liveAnnouncer.filterApplied)
    if (autoFetchOnMount) {
      void loadCasesFromApi(reset)
    }
  }

  function handleSaveVerification() {
    if (!activeCase || !canWrite) return
    const updated = updateDsarCaseVerification(activeCase, {
      identityVerified: draftIdentityVerified,
      identityProofRef: draftProofRef,
      tenantScopeVerified: draftTenantVerified,
    })
    updateSingleCase(activeCase.caseRef, () => updated)
    const gate = evaluateDsarVerificationGate(updated)
    if (!gate.allowed) {
      setCaseErrorCode('identity_unverified')
      onGateError?.('identity_unverified')
      return
    }
    setCaseErrorCode(null)
    setLiveAnnouncement(copy.liveAnnouncer.verificationSaved)
  }

  function openActionDialog(mode: DsarWriteActionKind) {
    if (!activeCase) return
    if (!canWrite) {
      setCaseErrorCode('forbidden_readonly')
      onGateError?.('forbidden_readonly')
      return
    }
    const gate = evaluateDsarVerificationGate(activeCase)
    if (!gate.allowed) {
      setCaseErrorCode('identity_unverified')
      onGateError?.('identity_unverified')
      return
    }
    if (mode === 'execute_erasure' || (mode === 'retry_failed_subsystems' && activeCase.requestKind === 'erasure')) {
      if (activeCase.legalHoldActive) {
        setCaseErrorCode('legal_hold_blocked')
        onGateError?.('legal_hold_blocked')
        return
      }
      if (!activeCase.erasureScopeConfirmed) {
        setCaseErrorCode('erasure_scope_unconfirmed')
        onGateError?.('erasure_scope_unconfirmed')
        return
      }
    }
    setCaseErrorCode(null)
    setFieldName('')
    setPreviousValueSummary('')
    setCorrectedValue('')
    setVerificationEvidence('')
    setTicketRef('')
    setAuditReason('')
    setTotpCode('')
    setDialogError(null)
    setDialogInvalidField(null)
    setDialogMode(mode)
  }

  async function handleDialogFormSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!activeCase || !dialogMode || isSubmitting) return

    const check = preflightDsarWriteAction(
      activeCase,
      dialogMode,
      {
        fieldName,
        previousValueSummary,
        correctedValue,
        verificationEvidence,
        ticketRef,
        auditReason,
        totpCode,
      },
      canWrite,
    )

    if (!check.ok) {
      setDialogError(check.errorCode)
      setDialogInvalidField(check.field ?? null)
      onGateError?.(check.errorCode)
      focusDialogField(check.field)
      return
    }

    setDialogError(null)
    setDialogInvalidField(null)
    setIsSubmitting(true)

    const currentTimeMs = nowProvider ? nowProvider() : Date.now()
    const endpoint =
      dialogMode === 'generate_bundle' || (dialogMode === 'retry_failed_subsystems' && activeCase.requestKind !== 'erasure')
        ? buildDsarExportBundleEndpoint(activeCase.caseRef)
        : dialogMode === 'deliver_signed_link'
          ? buildDsarSignedLinkEndpoint(activeCase.caseRef)
          : dialogMode === 'rectify_field'
            ? buildDsarRectifyEndpoint(activeCase.caseRef)
            : buildDsarErasureEndpoint(activeCase.caseRef)

    const requestBody = {
      caseRef: activeCase.caseRef,
      responsibilityRole: activeCase.responsibilityRole,
      requestKind: activeCase.requestKind,
      lockedTenantRef: activeCase.verification.lockedTenantRef,
      targetSubsystems: check.targetSubsystems,
      ticketRef: check.audit.ticketRef,
      auditReason: check.audit.auditReason,
      totpCode: check.audit.totpCode,
      ...(check.rectification ?? {}),
    }

    try {
      const resp = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(requestBody),
      })

      if (!resp.ok) {
        setDialogError('write_request_failed')
        onGateError?.('write_request_failed')
        setIsSubmitting(false)
        return
      }

      const body = ((await resp.json().catch(() => ({}))) ?? {}) as Record<string, unknown>

      updateSingleCase(activeCase.caseRef, (prev) => {
        if (dialogMode === 'generate_bundle' || (dialogMode === 'retry_failed_subsystems' && prev.requestKind !== 'erasure')) {
          const incomingSubsystems = Array.isArray(body.subsystems)
            ? (body.subsystems as {
                subsystem: DsarSubsystemCode
                status: DsarSubsystemStatus
                failureReason?: string | null
              }[])
            : undefined
          return reconcileDsarExportOutcome(prev, {
            bundleSucceeded: body.bundleSucceeded !== false,
            bundleRef: typeof body.bundleRef === 'string' ? body.bundleRef : undefined,
            format: body.format === 'CSV_ARCHIVE' ? 'CSV_ARCHIVE' : 'JSON_ZIP',
            bundleFailureReason: typeof body.bundleFailureReason === 'string' ? body.bundleFailureReason : null,
            subsystems: incomingSubsystems,
            nowMs: currentTimeMs,
          })
        }

        if (dialogMode === 'deliver_signed_link') {
          return finalizeDsarSignedLinkDelivery(prev, {
            ticketRef: check.audit.ticketRef,
            signedDownloadUrl: typeof body.signedDownloadUrl === 'string' ? body.signedDownloadUrl : undefined,
            expiresInHours: typeof body.expiresInHours === 'number' ? body.expiresInHours : 24,
            nowMs: currentTimeMs,
          })
        }

        if (dialogMode === 'rectify_field' && check.rectification) {
          return finalizeDsarRectification(prev, {
            fieldName: check.rectification.fieldName,
            previousValueSummary: check.rectification.previousValueSummary,
            correctedValue: check.rectification.correctedValue,
            verificationEvidence: check.rectification.verificationEvidence,
            ticketRef: check.audit.ticketRef,
            nowMs: currentTimeMs,
          })
        }

        const incomingErasureSubsystems = Array.isArray(body.subsystems)
          ? (body.subsystems as {
              subsystem: DsarSubsystemCode
              status: DsarSubsystemStatus
              failureReason?: string | null
            }[])
          : check.targetSubsystems.map((code) => ({
              subsystem: code,
              status: 'succeeded' as const,
              failureReason: null,
            }))
        return reconcileDsarErasureSubsystems(prev, incomingErasureSubsystems, currentTimeMs)
      })

      setIsSubmitting(false)
      setDialogMode(null)
      setLiveAnnouncement(copy.liveAnnouncer.actionCompleted)
    } catch {
      setDialogError('write_request_failed')
      onGateError?.('write_request_failed')
      setIsSubmitting(false)
    }
  }

  if (effectiveState === 'loading') {
    return (
      <section
        data-dsar-state="loading"
        aria-busy="true"
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]"
      >
        <div className="flex items-center gap-3 text-xs text-ink-muted">
          <progress aria-label={copy.states.loadingTitle} className="h-2 w-28 accent-brand" />
          <span>{copy.states.loadingTitle}</span>
        </div>
        <div className="space-y-3">
          {[0, 1, 2, 3].map((idx) => (
            <div key={idx} aria-hidden="true" className="flex items-center justify-between gap-4 rounded-[var(--radius-control)] border border-line p-4">
              <div className="h-4 w-1/3 rounded bg-surface-muted motion-safe:animate-pulse" />
              <div className="h-4 w-1/4 rounded bg-surface-muted motion-safe:animate-pulse" />
              <div className="h-4 w-20 rounded bg-surface-muted motion-safe:animate-pulse" />
            </div>
          ))}
        </div>
      </section>
    )
  }

  if (effectiveState === 'not_connected') {
    return (
      <section
        data-dsar-state="not_connected"
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]"
      >
        <h2 className="type-h2 text-ink">{copy.states.notConnectedTitle}</h2>
        <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.states.notConnectedBody}</p>
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            data-dsar-action="retry"
            onClick={() => {
              void loadCasesFromApi(activeFilters)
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
    )
  }

  if (effectiveState === 'forbidden') {
    return (
      <section
        data-dsar-state="forbidden"
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-warn bg-surface p-6 shadow-[var(--shadow-card)]"
      >
        <h2 className="type-h2 text-ink">{copy.states.forbiddenTitle}</h2>
        <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.states.forbiddenBody}</p>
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

  if (effectiveState === 'error') {
    return (
      <section
        data-dsar-state="error"
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-danger bg-surface p-6 shadow-[var(--shadow-card)]"
      >
        <div role="alert" className="space-y-1 rounded-[var(--radius-control)] bg-danger-soft px-4 py-3 text-danger">
          <h2 className="type-h3 font-semibold">{copy.states.errorTitle}</h2>
          <p className="text-xs [overflow-wrap:anywhere]">{copy.states.errorBody}</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            data-dsar-action="retry"
            onClick={() => {
              void loadCasesFromApi(activeFilters)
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
    )
  }

  if (effectiveState === 'empty' || filteredCases.length === 0) {
    return (
      <section data-dsar-state="empty" className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]">
        <h2 className="type-h2 text-ink">{copy.states.emptyTitle}</h2>
        <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.states.emptyBody}</p>
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            data-dsar-action="reset-filter"
            onClick={handleFilterReset}
            className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-ink hover:bg-surface-hover"
          >
            {copy.states.resetFilterAction}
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

  const activeVerificationGate = activeCase ? evaluateDsarVerificationGate(activeCase) : null
  const activeSla = activeCase ? computeDsarStatutoryCountdown(activeCase, nowMs) : null
  const failedSubsystems = activeCase ? activeCase.subsystems.filter((item) => item.status === 'failed') : []

  const dialogTitle =
    dialogMode === 'generate_bundle'
      ? copy.dialog.titleGenerateBundle
      : dialogMode === 'deliver_signed_link'
        ? copy.dialog.titleSignedLink
        : dialogMode === 'rectify_field'
          ? copy.dialog.titleRectify
          : dialogMode === 'retry_failed_subsystems'
            ? copy.dialog.titleRetrySubsystems
            : copy.dialog.titleErasure

  const dialogConfirmLabel =
    dialogMode === 'generate_bundle'
      ? copy.dialog.confirmGenerateBundle
      : dialogMode === 'deliver_signed_link'
        ? copy.dialog.confirmSignedLink
        : dialogMode === 'rectify_field'
          ? copy.dialog.confirmRectify
          : dialogMode === 'retry_failed_subsystems'
            ? copy.dialog.confirmRetrySubsystems
            : copy.dialog.confirmErasure

  const dialogTargets =
    activeCase && (dialogMode === 'execute_erasure' || dialogMode === 'retry_failed_subsystems')
      ? getTargetSubsystemsForExecution(activeCase, dialogMode === 'retry_failed_subsystems')
      : []

  return (
    <div data-dsar-state="ready" className="min-w-0 space-y-6">
      <output aria-live="polite" className="sr-only">
        {liveAnnouncement}
      </output>

      <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.page.subtitle}</p>

      {!canWrite ? (
        <section data-dsar-readonly-banner="true" className="min-w-0 rounded-[var(--radius-card)] border border-warn bg-warn-soft px-4 py-3 text-warn">
          <h2 className="type-body-strong">{copy.states.readonlyTitle}</h2>
          <p className="mt-1 type-caption [overflow-wrap:anywhere]">{copy.states.readonlyBody}</p>
        </section>
      ) : null}

      {/* 责任角色与四类请求筛选栏 */}
      <section aria-labelledby={filterHeadingId} className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
        <h2 id={filterHeadingId} className="type-h3 text-ink">
          {copy.filters.heading}
        </h2>
        <form noValidate data-dsar-filter-form="true" onSubmit={handleFilterSubmit} className="mt-4 grid min-w-0 grid-cols-1 gap-4 md:grid-cols-4">
          <div className="min-w-0 space-y-1.5">
            <label htmlFor={roleFilterId} className="block type-caption font-medium text-ink">
              {copy.filters.roleLabel}
            </label>
            <select
              id={roleFilterId}
              name="roleFilter"
              value={draftRoleFilter}
              onChange={(e) => setDraftRoleFilter(e.target.value as 'ALL' | DsarResponsibilityRole)}
              className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink"
            >
              <option value="ALL">{copy.filters.roleAll}</option>
              <option value="CONTROLLER">{copy.filters.roleController}</option>
              <option value="PROCESSOR">{copy.filters.roleProcessor}</option>
            </select>
          </div>

          <div className="min-w-0 space-y-1.5">
            <label htmlFor={kindFilterId} className="block type-caption font-medium text-ink">
              {copy.filters.kindLabel}
            </label>
            <select
              id={kindFilterId}
              name="kindFilter"
              value={draftKindFilter}
              onChange={(e) => setDraftKindFilter(e.target.value as 'ALL' | DsarCaseKind)}
              className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink"
            >
              <option value="ALL">{copy.filters.kindAll}</option>
              <option value="access">{copy.filters.kindAccess}</option>
              <option value="portability">{copy.filters.kindPortability}</option>
              <option value="rectification">{copy.filters.kindRectification}</option>
              <option value="erasure">{copy.filters.kindErasure}</option>
            </select>
          </div>

          <div className="min-w-0 space-y-1.5">
            <label htmlFor={keywordInputId} className="block type-caption font-medium text-ink">
              {copy.filters.keywordLabel}
            </label>
            <input
              id={keywordInputId}
              type="search"
              name="keyword"
              value={draftKeyword}
              onChange={(e) => setDraftKeyword(e.target.value)}
              placeholder={copy.filters.keywordPlaceholder}
              className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
            />
          </div>

          <div className="flex flex-wrap items-end gap-2">
            <button
              type="submit"
              data-dsar-action="apply-filter"
              className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 py-2 text-sm font-medium text-on-brand hover:bg-brand-strong"
            >
              {copy.filters.applyAction}
            </button>
            <button
              type="button"
              data-dsar-action="reset-filter"
              onClick={handleFilterReset}
              className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {copy.filters.resetAction}
            </button>
          </div>
        </form>
      </section>

      {/* 1440 桌面语义表格 / 390 移动卡片双视口队列 */}
      {viewportMode !== 'mobile' ? (
        <section
          aria-labelledby={tableCaptionId}
          // biome-ignore lint/a11y/noNoninteractiveTabindex: MWG responsive-table requires keyboard-scrollable container
          tabIndex={0}
          data-dsar-desktop-table="true"
          className={`min-w-0 overflow-x-auto rounded-[var(--radius-card)] border border-line bg-surface shadow-[var(--shadow-card)] ${viewportMode === 'auto' ? 'hidden md:block' : ''}`}
        >
          <table className="w-full min-w-[46rem] border-collapse text-left text-sm">
            <caption id={tableCaptionId} className="border-b border-line px-5 py-3 text-left type-body-strong text-ink">
              {copy.table.caption}
            </caption>
            <thead className="border-b border-line bg-surface-muted text-xs text-ink-muted">
              <tr>
                <th scope="col" className="px-4 py-3 font-medium">
                  {copy.table.colCaseRef}
                </th>
                <th scope="col" className="px-4 py-3 font-medium">
                  {copy.table.colRole}
                </th>
                <th scope="col" className="px-4 py-3 font-medium">
                  {copy.table.colKind}
                </th>
                <th scope="col" className="px-4 py-3 font-medium">
                  {copy.table.colTenant}
                </th>
                <th scope="col" className="px-4 py-3 font-medium">
                  {copy.table.colSla}
                </th>
                <th scope="col" className="px-4 py-3 font-medium">
                  {copy.table.colStatus}
                </th>
                <th scope="col" className="px-4 py-3 font-medium">
                  {copy.table.colAction}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {filteredCases.map((item) => {
                const sla = computeDsarStatutoryCountdown(item, nowMs)
                const isSelected = activeCase?.caseRef === item.caseRef
                const slaTone =
                  sla.urgency === 'overdue'
                    ? 'border-danger bg-danger-soft text-danger'
                    : sla.urgency === 'due_soon'
                      ? 'border-warn bg-warn-soft text-warn'
                      : sla.urgency === 'completed'
                        ? 'border-ok bg-ok-soft text-ok'
                        : 'border-line bg-surface-muted text-ink-muted'
                const slaText =
                  sla.urgency === 'completed'
                    ? copy.sla.completedLabel
                    : sla.urgency === 'overdue'
                      ? `${copy.sla.overduePrefix} ${sla.overdueDays} ${copy.sla.daysUnit}`
                      : sla.urgency === 'due_soon'
                        ? `${copy.sla.dueSoonPrefix} ${sla.remainingDays} ${copy.sla.daysUnit}`
                        : `${copy.sla.normalPrefix} ${sla.remainingDays} ${copy.sla.daysUnit}`

                return (
                  <tr key={item.safeKey} data-dsar-case-row={item.caseRef} className={isSelected ? 'bg-brand-soft' : 'hover:bg-surface-hover'}>
                    <td className="px-4 py-3 font-medium text-ink">
                      <div>{item.caseRef}</div>
                      <div className="type-caption text-ink-muted">{item.regulation}</div>
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`inline-flex rounded-[var(--radius-pill)] border px-2.5 py-0.5 text-xs font-medium ${
                          item.responsibilityRole === 'CONTROLLER' ? 'border-brand bg-brand-soft text-brand' : 'border-info bg-info-soft text-info'
                        }`}
                      >
                        {copy.roles[item.responsibilityRole]}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-ink">{copy.kinds[item.requestKind]}</td>
                    <td className="max-w-[15rem] px-4 py-3">
                      <div className="font-medium text-ink [overflow-wrap:anywhere]">{item.tenantName}</div>
                      <div className="type-caption text-ink-muted [overflow-wrap:anywhere]">{item.subjectMaskedIdentifier}</div>
                    </td>
                    <td className="px-4 py-3">
                      <span
                        data-dsar-sla-case={item.caseRef}
                        data-dsar-sla-urgency={sla.urgency}
                        className={`inline-flex rounded-[var(--radius-pill)] border px-2.5 py-0.5 text-xs font-medium ${slaTone}`}
                      >
                        {slaText}
                      </span>
                      <div className="mt-1 type-caption text-ink-muted">{sla.deadlineUtc8}</div>
                    </td>
                    <td className="px-4 py-3">
                      <span className={`inline-flex rounded-[var(--radius-pill)] border px-2.5 py-0.5 text-xs font-medium ${getCaseStatusTone(item.status)}`}>
                        {copy.statuses[item.status]}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <button
                        type="button"
                        data-dsar-select-case={item.caseRef}
                        aria-pressed={isSelected}
                        onClick={() => setSelectedCaseRef(item.caseRef)}
                        className={`ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border px-3 py-2 text-xs font-medium ${
                          isSelected
                            ? 'ui-press-primary border-brand bg-brand text-on-brand'
                            : 'ui-press-outline border-line-strong bg-surface text-ink hover:bg-surface-hover'
                        }`}
                      >
                        {isSelected ? copy.table.selectedAction : copy.table.inspectAction}
                      </button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </section>
      ) : null}

      {viewportMode !== 'desktop' ? (
        <section data-dsar-mobile-cards="true" className={`min-w-0 space-y-3 ${viewportMode === 'auto' ? 'md:hidden' : ''}`}>
          {filteredCases.map((item) => {
            const sla = computeDsarStatutoryCountdown(item, nowMs)
            const isSelected = activeCase?.caseRef === item.caseRef
            const slaText =
              sla.urgency === 'completed'
                ? copy.sla.completedLabel
                : sla.urgency === 'overdue'
                  ? `${copy.sla.overduePrefix} ${sla.overdueDays} ${copy.sla.daysUnit}`
                  : sla.urgency === 'due_soon'
                    ? `${copy.sla.dueSoonPrefix} ${sla.remainingDays} ${copy.sla.daysUnit}`
                    : `${copy.sla.normalPrefix} ${sla.remainingDays} ${copy.sla.daysUnit}`

            return (
              <article
                key={item.safeKey}
                data-mobile-card={item.caseRef}
                className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="type-body-strong text-ink">
                    {item.caseRef} · {item.regulation}
                  </span>
                  <span className={`inline-flex rounded-[var(--radius-pill)] border px-2.5 py-0.5 text-xs font-medium ${getCaseStatusTone(item.status)}`}>
                    {copy.statuses[item.status]}
                  </span>
                </div>
                <div className="space-y-1 text-xs text-ink-muted">
                  <p className="font-medium text-ink [overflow-wrap:anywhere]">
                    {copy.roles[item.responsibilityRole]} · {copy.kinds[item.requestKind]}
                  </p>
                  <p className="[overflow-wrap:anywhere]">
                    {item.tenantName} ({item.primaryDomain})
                  </p>
                  <p className="[overflow-wrap:anywhere]">{item.subjectMaskedIdentifier}</p>
                  <p data-dsar-sla-case={item.caseRef} data-dsar-sla-urgency={sla.urgency}>
                    {slaText} · {sla.deadlineUtc8}
                  </p>
                </div>
                <button
                  type="button"
                  data-dsar-select-case={item.caseRef}
                  aria-pressed={isSelected}
                  onClick={() => setSelectedCaseRef(item.caseRef)}
                  className={`ui-interactive inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] border px-4 py-2 text-sm font-medium ${
                    isSelected
                      ? 'ui-press-primary border-brand bg-brand text-on-brand'
                      : 'ui-press-outline border-line-strong bg-surface text-ink hover:bg-surface-hover'
                  }`}
                >
                  {isSelected ? copy.table.selectedAction : copy.table.inspectAction}
                </button>
              </article>
            )
          })}
        </section>
      ) : null}

      {/* 当前选中专案详情与硬门禁处置区 */}
      {activeCase && activeVerificationGate && activeSla ? (
        <section
          data-dsar-active-case={activeCase.caseRef}
          className="min-w-0 space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)] md:p-6"
        >
          <div className="flex flex-wrap items-start justify-between gap-4 border-b border-line pb-4">
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="type-h2 text-ink">
                  {activeCase.caseRef} · {copy.kinds[activeCase.requestKind]}
                </h2>
                <span
                  data-dsar-role-badge={activeCase.responsibilityRole}
                  className={`inline-flex rounded-[var(--radius-pill)] border px-3 py-0.5 text-xs font-medium ${
                    activeCase.responsibilityRole === 'CONTROLLER' ? 'border-brand bg-brand-soft text-brand' : 'border-info bg-info-soft text-info'
                  }`}
                >
                  {copy.roles[activeCase.responsibilityRole]}
                </span>
                <span
                  data-dsar-case-status={activeCase.status}
                  className={`inline-flex rounded-[var(--radius-pill)] border px-3 py-0.5 text-xs font-medium ${getCaseStatusTone(activeCase.status)}`}
                >
                  {copy.statuses[activeCase.status]}
                </span>
              </div>
              <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                {activeCase.tenantName} · {activeCase.primaryDomain} · {activeCase.subjectMaskedIdentifier}
              </p>
              <p className="type-caption text-ink-muted">
                {copy.sla.deadlineLabel}: {activeSla.deadlineUtc8}
              </p>
            </div>
          </div>

          <div
            data-dsar-role-explainer={activeCase.responsibilityRole}
            className="min-w-0 rounded-[var(--radius-control)] border border-line bg-surface-muted px-4 py-3 text-xs text-ink"
          >
            <p className="font-medium text-ink">{copy.roles[activeCase.responsibilityRole]}</p>
            <p className="mt-1 text-ink-muted [overflow-wrap:anywhere]">
              {activeCase.responsibilityRole === 'CONTROLLER' ? copy.roles.controllerExplainer : copy.roles.processorExplainer}
            </p>
          </div>

          {caseErrorCode ? (
            <div
              role="alert"
              data-dsar-error-code={caseErrorCode}
              className="rounded-[var(--radius-control)] border border-danger bg-danger-soft px-4 py-3 text-xs font-medium text-danger [overflow-wrap:anywhere]"
            >
              {copy.errors[caseErrorCode]}
            </div>
          ) : null}

          {/* 第一步：身份核验与租户范围核定硬门禁 */}
          <div className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line p-4">
            <h3 className="type-h3 text-ink">{copy.verification.heading}</h3>

            {!activeVerificationGate.allowed ? (
              <div
                data-dsar-gate-banner="identity_unverified"
                className="rounded-[var(--radius-control)] border border-warn bg-warn-soft px-4 py-3 text-xs text-warn"
              >
                <p className="font-semibold">{copy.verification.unverifiedBannerTitle}</p>
                <p className="mt-1 [overflow-wrap:anywhere]">{copy.verification.unverifiedBannerBody}</p>
              </div>
            ) : (
              <div data-dsar-gate-banner="verified" className="rounded-[var(--radius-control)] border border-ok bg-ok-soft px-4 py-3 text-xs text-ok">
                <p className="font-semibold">{copy.verification.verifiedBannerTitle}</p>
                <p className="mt-1 [overflow-wrap:anywhere]">
                  {copy.verification.verifiedBannerBody}
                  {activeCase.verification.lockedTenantRef ? ` (${copy.verification.lockedTenantLabel}: ${activeCase.verification.lockedTenantRef})` : ''}
                </p>
              </div>
            )}

            {canWrite && activeCase.status !== 'completed' ? (
              <div className="grid min-w-0 grid-cols-1 gap-3">
                <div className="min-w-0 space-y-1">
                  <label htmlFor={proofInputId} className="block type-caption font-medium text-ink">
                    {copy.verification.proofLabel}
                  </label>
                  <input
                    id={proofInputId}
                    type="text"
                    name="identityProofRef"
                    value={draftProofRef}
                    onChange={(e) => setDraftProofRef(e.target.value)}
                    placeholder={copy.verification.proofPlaceholder}
                    className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
                  />
                </div>

                <label className="inline-flex min-h-11 cursor-pointer items-center gap-3 rounded-[var(--radius-control)] border border-line px-3 py-2 text-sm text-ink hover:bg-surface-hover">
                  <input
                    type="checkbox"
                    name="identityVerified"
                    checked={draftIdentityVerified}
                    onChange={(e) => setDraftIdentityVerified(e.target.checked)}
                    className="size-4 accent-brand"
                  />
                  <span className="[overflow-wrap:anywhere]">{copy.verification.identityCheckbox}</span>
                </label>

                <label className="inline-flex min-h-11 cursor-pointer items-center gap-3 rounded-[var(--radius-control)] border border-line px-3 py-2 text-sm text-ink hover:bg-surface-hover">
                  <input
                    type="checkbox"
                    name="tenantScopeVerified"
                    checked={draftTenantVerified}
                    onChange={(e) => setDraftTenantVerified(e.target.checked)}
                    className="size-4 accent-brand"
                  />
                  <span className="[overflow-wrap:anywhere]">
                    {activeCase.responsibilityRole === 'CONTROLLER' ? copy.verification.tenantCheckboxController : copy.verification.tenantCheckboxProcessor}
                  </span>
                </label>

                <div>
                  <button
                    type="button"
                    data-dsar-action="save-verification"
                    onClick={handleSaveVerification}
                    className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-ink hover:bg-surface-hover"
                  >
                    {copy.verification.saveAction}
                  </button>
                </div>
              </div>
            ) : null}
          </div>

          {/* 第二步 A：查阅 / 可携带导出处置流 */}
          {activeCase.requestKind === 'access' || activeCase.requestKind === 'portability' ? (
            <div className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line p-4">
              <div className="space-y-1">
                <h3 className="type-h3 text-ink">{copy.exportFlow.heading}</h3>
                <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.exportFlow.description}</p>
              </div>

              {activeCase.status === 'bundle_failed' ? (
                <div
                  data-dsar-bundle-failed="true"
                  className="rounded-[var(--radius-control)] border border-danger bg-danger-soft px-4 py-3 text-xs text-danger"
                >
                  <p className="font-semibold">{copy.exportFlow.failedTitle}</p>
                  {activeCase.bundleFailureReason ? <p className="mt-1 [overflow-wrap:anywhere]">{activeCase.bundleFailureReason}</p> : null}
                </div>
              ) : null}

              {activeCase.status === 'partial_failure' ? (
                <div
                  data-dsar-partial-failure-panel="true"
                  className="space-y-2 rounded-[var(--radius-control)] border border-danger bg-danger-soft px-4 py-3 text-xs text-danger"
                >
                  <p className="font-semibold">{copy.erasureFlow.partialFailureTitle}</p>
                  <p className="[overflow-wrap:anywhere]">{copy.erasureFlow.partialFailureBody}</p>
                  <ul className="list-disc space-y-1 pl-5">
                    {failedSubsystems.map((sub) => (
                      <li key={sub.subsystem} className="[overflow-wrap:anywhere]">
                        {getSubsystemLabel(sub.subsystem, copy)}: {sub.failureReason ?? copy.erasureFlow.subStatusFailed}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {activeCase.status === 'bundle_ready' && activeCase.exportBundle ? (
                <div
                  data-dsar-bundle-ready="true"
                  className="space-y-1 rounded-[var(--radius-control)] border border-info bg-info-soft px-4 py-3 text-xs text-info"
                >
                  <p className="font-semibold">{copy.exportFlow.bundleReadyTitle}</p>
                  <p>
                    {copy.exportFlow.bundleRefLabel}: {activeCase.exportBundle.bundleRef} · {copy.exportFlow.bundleFormatLabel}:{' '}
                    {activeCase.exportBundle.format}
                  </p>
                  <p>
                    {copy.exportFlow.generatedAtLabel}: {activeCase.exportBundle.generatedAtUtc8}
                  </p>
                </div>
              ) : null}

              {activeCase.status === 'completed' && activeCase.exportBundle?.signedDownloadUrl ? (
                <div
                  data-dsar-signed-link-ready="true"
                  className="space-y-1 rounded-[var(--radius-control)] border border-ok bg-ok-soft px-4 py-3 text-xs text-ok"
                >
                  <p className="font-semibold">{copy.exportFlow.signedLinkIssuedTitle}</p>
                  <p className="[overflow-wrap:anywhere]">
                    {copy.exportFlow.signedUrlLabel}: {activeCase.exportBundle.signedDownloadUrl}
                  </p>
                  <p>
                    {copy.exportFlow.expiresAtLabel}: {activeCase.exportBundle.linkExpiresAtUtc8}
                  </p>
                </div>
              ) : null}

              {canWrite && activeCase.status !== 'completed' ? (
                <div className="flex flex-wrap items-center gap-3">
                  {activeCase.status === 'partial_failure' ? (
                    <button
                      type="button"
                      data-dsar-action="open-retry-subsystems"
                      data-dsar-primary-execute="true"
                      disabled={!activeVerificationGate.allowed}
                      onClick={() => openActionDialog('retry_failed_subsystems')}
                      className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 py-2 text-sm font-medium text-on-brand hover:bg-brand-strong disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      {copy.erasureFlow.retryFailedSubsystemsAction}
                    </button>
                  ) : activeCase.status === 'bundle_ready' ? (
                    <button
                      type="button"
                      data-dsar-action="open-signed-link"
                      data-dsar-primary-execute="true"
                      disabled={!activeVerificationGate.allowed}
                      onClick={() => openActionDialog('deliver_signed_link')}
                      className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 py-2 text-sm font-medium text-on-brand hover:bg-brand-strong disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      {copy.exportFlow.issueSignedLinkAction}
                    </button>
                  ) : (
                    <button
                      type="button"
                      data-dsar-action="open-generate-bundle"
                      data-dsar-primary-execute="true"
                      disabled={!activeVerificationGate.allowed}
                      onClick={() => openActionDialog('generate_bundle')}
                      className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 py-2 text-sm font-medium text-on-brand hover:bg-brand-strong disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      {activeCase.status === 'bundle_failed' ? copy.exportFlow.retryGenerateAction : copy.exportFlow.generateAction}
                    </button>
                  )}
                </div>
              ) : null}
            </div>
          ) : null}

          {/* 第二步 B：单一字段更正处置流 */}
          {activeCase.requestKind === 'rectification' ? (
            <div className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line p-4">
              <div className="space-y-1">
                <h3 className="type-h3 text-ink">{copy.rectificationFlow.heading}</h3>
                <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.rectificationFlow.description}</p>
              </div>

              {activeCase.rectificationReceipt ? (
                <div
                  data-dsar-rectification-receipt={activeCase.rectificationReceipt.receiptRef}
                  className="space-y-1.5 rounded-[var(--radius-control)] border border-ok bg-ok-soft px-4 py-3 text-xs text-ink"
                >
                  <p className="font-semibold text-ok">
                    {copy.rectificationFlow.receiptTitle} · {activeCase.rectificationReceipt.receiptRef}
                  </p>
                  <p className="[overflow-wrap:anywhere]">
                    {copy.rectificationFlow.fieldNameLabel}: <span className="font-medium">{activeCase.rectificationReceipt.fieldName}</span>
                  </p>
                  <p className="[overflow-wrap:anywhere]">
                    {copy.rectificationFlow.previousValueLabel}: {activeCase.rectificationReceipt.previousValueSummary}
                  </p>
                  <p className="[overflow-wrap:anywhere]">
                    {copy.rectificationFlow.correctedValueLabel}: <span className="font-medium">{activeCase.rectificationReceipt.correctedValue}</span>
                  </p>
                  <p className="[overflow-wrap:anywhere]">
                    {copy.rectificationFlow.evidenceLabel}: {activeCase.rectificationReceipt.verificationEvidence}
                  </p>
                </div>
              ) : null}

              {canWrite && activeCase.status !== 'completed' ? (
                <div>
                  <button
                    type="button"
                    data-dsar-action="open-rectify"
                    data-dsar-primary-execute="true"
                    disabled={!activeVerificationGate.allowed}
                    onClick={() => openActionDialog('rectify_field')}
                    className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 py-2 text-sm font-medium text-on-brand hover:bg-brand-strong disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    {copy.rectificationFlow.openAction}
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}

          {/* 第二步 C：跨子系统删除、法律保全硬阻断、法定保留豁免与部分失败单独重试处置流 */}
          {activeCase.requestKind === 'erasure' ? (
            <div className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line p-4">
              <div className="space-y-1">
                <h3 className="type-h3 text-ink">{copy.erasureFlow.heading}</h3>
                <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.erasureFlow.description}</p>
              </div>

              {activeCase.legalHoldActive ? (
                <div
                  data-dsar-legal-hold-banner="true"
                  className="space-y-1 rounded-[var(--radius-control)] border border-danger bg-danger-soft px-4 py-3 text-xs text-danger"
                >
                  <p className="font-semibold">{copy.erasureFlow.legalHoldBlockedTitle}</p>
                  {activeCase.legalHoldRef ? (
                    <p>
                      {copy.erasureFlow.legalHoldRefLabel}: {activeCase.legalHoldRef}
                    </p>
                  ) : null}
                  {activeCase.legalHoldReason ? <p className="[overflow-wrap:anywhere]">{activeCase.legalHoldReason}</p> : null}
                </div>
              ) : null}

              {activeCase.statutoryExemptions.length > 0 ? (
                <div className="space-y-2 rounded-[var(--radius-control)] border border-line bg-surface-muted p-3.5 text-xs">
                  <p className="font-semibold text-ink">{copy.erasureFlow.exemptionsTitle}</p>
                  <ul className="space-y-2">
                    {activeCase.statutoryExemptions.map((ex) => (
                      <li
                        key={`${ex.category}-${ex.retainedScope}`}
                        data-dsar-exemption-item={ex.category}
                        className="rounded-[var(--radius-control)] border border-line bg-surface p-2.5"
                      >
                        <p className="font-medium text-ink">{getExemptionCategoryLabel(ex.category, copy)}</p>
                        <p className="mt-0.5 text-ink-muted [overflow-wrap:anywhere]">{ex.retainedScope}</p>
                        <p className="mt-0.5 text-ink-muted [overflow-wrap:anywhere]">
                          {copy.erasureFlow.legalBasisLabel}: {ex.legalBasis}
                        </p>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              <div className="space-y-2">
                <p className="type-body-strong text-ink">{copy.erasureFlow.subsystemsTitle}</p>
                <div className="grid min-w-0 grid-cols-1 gap-2.5 sm:grid-cols-2">
                  {activeCase.subsystems.map((sub) => (
                    <div
                      key={sub.subsystem}
                      data-dsar-subsystem-item={sub.subsystem}
                      data-dsar-subsystem-status={sub.status}
                      className="min-w-0 rounded-[var(--radius-control)] border border-line p-3 text-xs"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-medium text-ink">{getSubsystemLabel(sub.subsystem, copy)}</span>
                        <span className={`inline-flex rounded-[var(--radius-pill)] border px-2 py-0.5 font-medium ${getSubsystemBadgeTone(sub.status)}`}>
                          {getSubsystemStatusLabel(sub.status, copy)}
                        </span>
                      </div>
                      {sub.failureReason ? <p className="mt-1.5 text-danger [overflow-wrap:anywhere]">{sub.failureReason}</p> : null}
                    </div>
                  ))}
                </div>
              </div>

              {activeCase.status === 'partial_failure' ? (
                <div
                  data-dsar-partial-failure-panel="true"
                  className="space-y-2 rounded-[var(--radius-control)] border border-danger bg-danger-soft px-4 py-3 text-xs text-danger"
                >
                  <p className="font-semibold">{copy.erasureFlow.partialFailureTitle}</p>
                  <p className="[overflow-wrap:anywhere]">{copy.erasureFlow.partialFailureBody}</p>
                  <ul className="list-disc space-y-1 pl-5">
                    {failedSubsystems.map((sub) => (
                      <li key={sub.subsystem} className="[overflow-wrap:anywhere]">
                        {getSubsystemLabel(sub.subsystem, copy)}: {sub.failureReason ?? copy.erasureFlow.subStatusFailed}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {canWrite && !activeCase.legalHoldActive && activeCase.status !== 'completed' ? (
                <label className="inline-flex min-h-11 cursor-pointer items-center gap-3 rounded-[var(--radius-control)] border border-line px-3 py-2 text-sm text-ink hover:bg-surface-hover">
                  <input
                    type="checkbox"
                    name="erasureScopeConfirmed"
                    checked={activeCase.erasureScopeConfirmed}
                    onChange={(e) => {
                      const checked = e.target.checked
                      updateSingleCase(activeCase.caseRef, (prev) => toggleDsarErasureScopeConfirmed(prev, checked))
                    }}
                    className="size-4 accent-brand"
                  />
                  <span className="[overflow-wrap:anywhere]">{copy.erasureFlow.scopeConfirmCheckbox}</span>
                </label>
              ) : null}

              {canWrite && activeCase.status !== 'completed' ? (
                <div className="flex flex-wrap items-center gap-3">
                  {activeCase.status === 'partial_failure' ? (
                    <button
                      type="button"
                      data-dsar-action="open-retry-subsystems"
                      data-dsar-primary-execute="true"
                      disabled={!activeVerificationGate.allowed || activeCase.legalHoldActive || !activeCase.erasureScopeConfirmed}
                      onClick={() => openActionDialog('retry_failed_subsystems')}
                      className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 py-2 text-sm font-medium text-on-brand hover:bg-brand-strong disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      {copy.erasureFlow.retryFailedSubsystemsAction}
                    </button>
                  ) : (
                    <button
                      type="button"
                      data-dsar-action="open-erasure"
                      data-dsar-primary-execute="true"
                      disabled={!activeVerificationGate.allowed || activeCase.legalHoldActive || !activeCase.erasureScopeConfirmed}
                      onClick={() => openActionDialog('execute_erasure')}
                      className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-danger px-4 py-2 text-sm font-medium text-on-brand hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      {copy.erasureFlow.executeErasureAction}
                    </button>
                  )}
                </div>
              ) : null}
            </div>
          ) : null}

          {activeCase.status === 'completed' && activeCase.completionReceiptRef ? (
            <div
              data-dsar-completion-receipt={activeCase.completionReceiptRef}
              className="space-y-1 rounded-[var(--radius-control)] border border-ok bg-ok-soft px-4 py-3 text-xs text-ink"
            >
              <p className="font-semibold text-ok">{copy.receipt.completedTitle}</p>
              <p>
                {copy.receipt.receiptRefLabel}: <span className="font-medium">{activeCase.completionReceiptRef}</span>
              </p>
              {activeCase.completionAuditRef ? (
                <p>
                  {copy.receipt.auditRefLabel}: {activeCase.completionAuditRef}
                </p>
              ) : null}
              {activeCase.completedAtUtc8 ? (
                <p>
                  {copy.receipt.completedAtLabel}: {activeCase.completedAtUtc8}
                </p>
              ) : null}
            </div>
          ) : null}
        </section>
      ) : null}

      <DsarActionDialog
        actionMode={dialogMode}
        open={dialogMode !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !isSubmitting) {
            setDialogMode(null)
            setDialogError(null)
            setDialogInvalidField(null)
          }
        }}
        title={dialogTitle}
        description={copy.dialog.description}
        closeLabel={copy.dialog.closeAction}
        preventDismiss={isSubmitting}
        viewportMode={viewportMode}
      >
        <form noValidate data-dsar-dialog-form="true" onSubmit={handleDialogFormSubmit} className="min-w-0 space-y-4">
          {dialogError ? (
            <div
              id={dialogAlertId}
              role="alert"
              data-dsar-dialog-error={dialogError}
              className="rounded-[var(--radius-control)] border border-danger bg-danger-soft px-3.5 py-2.5 text-xs font-medium text-danger [overflow-wrap:anywhere]"
            >
              {copy.errors[dialogError]}
            </div>
          ) : null}

          {dialogTargets.length > 0 ? (
            <div className="rounded-[var(--radius-control)] border border-line bg-surface-muted px-3.5 py-2.5 text-xs text-ink">
              <p className="font-medium">{copy.dialog.targetSubsystemsLabel}</p>
              <p className="mt-1 text-ink-muted">{dialogTargets.map((code) => getSubsystemLabel(code, copy)).join(' · ')}</p>
            </div>
          ) : null}

          {dialogMode === 'rectify_field' ? (
            <div className="grid min-w-0 grid-cols-1 gap-3">
              <div className="min-w-0 space-y-1">
                <label htmlFor={fieldNameInputId} className="block type-caption font-medium text-ink">
                  {copy.rectificationFlow.fieldNameLabel}
                </label>
                <input
                  id={fieldNameInputId}
                  ref={fieldNameRef}
                  type="text"
                  name="fieldName"
                  value={fieldName}
                  aria-invalid={dialogInvalidField === 'fieldName' ? 'true' : 'false'}
                  aria-describedby={dialogInvalidField === 'fieldName' && dialogError ? dialogAlertId : undefined}
                  onChange={(e) => {
                    setFieldName(e.target.value)
                    if (dialogInvalidField === 'fieldName') setDialogInvalidField(null)
                  }}
                  placeholder={copy.rectificationFlow.fieldNamePlaceholder}
                  className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink"
                />
              </div>

              <div className="min-w-0 space-y-1">
                <label htmlFor={prevValInputId} className="block type-caption font-medium text-ink">
                  {copy.rectificationFlow.previousValueLabel}
                </label>
                <input
                  id={prevValInputId}
                  ref={previousValueRef}
                  type="text"
                  name="previousValueSummary"
                  value={previousValueSummary}
                  aria-invalid={dialogInvalidField === 'previousValueSummary' ? 'true' : 'false'}
                  aria-describedby={dialogInvalidField === 'previousValueSummary' && dialogError ? dialogAlertId : undefined}
                  onChange={(e) => {
                    setPreviousValueSummary(e.target.value)
                    if (dialogInvalidField === 'previousValueSummary') setDialogInvalidField(null)
                  }}
                  placeholder={copy.rectificationFlow.previousValuePlaceholder}
                  className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink"
                />
              </div>

              <div className="min-w-0 space-y-1">
                <label htmlFor={corrValInputId} className="block type-caption font-medium text-ink">
                  {copy.rectificationFlow.correctedValueLabel}
                </label>
                <input
                  id={corrValInputId}
                  ref={correctedValueRef}
                  type="text"
                  name="correctedValue"
                  value={correctedValue}
                  aria-invalid={dialogInvalidField === 'correctedValue' ? 'true' : 'false'}
                  aria-describedby={dialogInvalidField === 'correctedValue' && dialogError ? dialogAlertId : undefined}
                  onChange={(e) => {
                    setCorrectedValue(e.target.value)
                    if (dialogInvalidField === 'correctedValue') setDialogInvalidField(null)
                  }}
                  placeholder={copy.rectificationFlow.correctedValuePlaceholder}
                  className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink"
                />
              </div>

              <div className="min-w-0 space-y-1">
                <label htmlFor={evidenceInputId} className="block type-caption font-medium text-ink">
                  {copy.rectificationFlow.evidenceLabel}
                </label>
                <input
                  id={evidenceInputId}
                  ref={evidenceRef}
                  type="text"
                  name="verificationEvidence"
                  value={verificationEvidence}
                  aria-invalid={dialogInvalidField === 'verificationEvidence' ? 'true' : 'false'}
                  aria-describedby={dialogInvalidField === 'verificationEvidence' && dialogError ? dialogAlertId : undefined}
                  onChange={(e) => {
                    setVerificationEvidence(e.target.value)
                    if (dialogInvalidField === 'verificationEvidence') setDialogInvalidField(null)
                  }}
                  placeholder={copy.rectificationFlow.evidencePlaceholder}
                  className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink"
                />
              </div>
            </div>
          ) : null}

          <div className="min-w-0 space-y-1">
            <label htmlFor={ticketRefInputId} className="block type-caption font-medium text-ink">
              {copy.dialog.ticketRefLabel}
            </label>
            <input
              id={ticketRefInputId}
              ref={ticketRefEl}
              type="text"
              name="ticketRef"
              value={ticketRef}
              aria-invalid={dialogInvalidField === 'ticketRef' ? 'true' : 'false'}
              aria-describedby={dialogInvalidField === 'ticketRef' && dialogError ? dialogAlertId : undefined}
              onChange={(e) => {
                setTicketRef(e.target.value)
                if (dialogInvalidField === 'ticketRef') setDialogInvalidField(null)
              }}
              placeholder={copy.dialog.ticketRefPlaceholder}
              className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink"
            />
          </div>

          <div className="min-w-0 space-y-1">
            <label htmlFor={auditReasonInputId} className="block type-caption font-medium text-ink">
              {copy.dialog.auditReasonLabel}
            </label>
            <textarea
              id={auditReasonInputId}
              ref={auditReasonEl}
              name="auditReason"
              rows={3}
              value={auditReason}
              aria-invalid={dialogInvalidField === 'auditReason' ? 'true' : 'false'}
              aria-describedby={dialogInvalidField === 'auditReason' && dialogError ? dialogAlertId : undefined}
              onChange={(e) => {
                setAuditReason(e.target.value)
                if (dialogInvalidField === 'auditReason') setDialogInvalidField(null)
              }}
              placeholder={copy.dialog.auditReasonPlaceholder}
              className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink"
            />
          </div>

          <div className="min-w-0 space-y-1">
            <label htmlFor={totpInputId} className="block type-caption font-medium text-ink">
              {copy.dialog.totpCodeLabel}
            </label>
            <input
              id={totpInputId}
              ref={totpCodeEl}
              type="text"
              name="totpCode"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={totpCode}
              aria-invalid={dialogInvalidField === 'totpCode' ? 'true' : 'false'}
              aria-describedby={dialogInvalidField === 'totpCode' && dialogError ? dialogAlertId : undefined}
              onChange={(e) => {
                setTotpCode(e.target.value)
                if (dialogInvalidField === 'totpCode') setDialogInvalidField(null)
              }}
              placeholder={copy.dialog.totpCodePlaceholder}
              className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink"
            />
          </div>

          <div className="flex flex-wrap items-center justify-end gap-3 border-t border-line pt-4">
            <button
              type="button"
              data-dsar-dialog-cancel="true"
              disabled={isSubmitting}
              onClick={() => setDialogMode(null)}
              className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {copy.dialog.cancelAction}
            </button>
            <button
              type="submit"
              data-dsar-dialog-confirm="true"
              disabled={isSubmitting}
              className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 py-2 text-sm font-medium text-on-brand hover:bg-brand-strong disabled:opacity-45"
            >
              {dialogConfirmLabel}
            </button>
          </div>
        </form>
      </DsarActionDialog>
    </div>
  )
}

'use client'

import { useRouter } from 'next/navigation'
import { type FormEvent, useCallback, useEffect, useId, useRef, useState } from 'react'
import { withItemLabels } from './item-labels'
import {
  applyCommittedKybDecision,
  buildKybCaseDecisionEndpoint,
  buildKybCaseDetailHref,
  buildKybCasesUrlWithFilters,
  canRoleMutateKybReview,
  classifyKybHttpFailureStatus,
  containsRawUuid,
  createDefaultKybLocalDraft,
  createDefaultKybReviewSnapshot,
  filterKybQueueCases,
  findKybCaseByParam,
  isHighRiskApproveBlocked,
  isSnapshotEmpty,
  KYB_CASES_SNAPSHOT_ENDPOINT,
  KYB_QUEUE_STATUS_FILTERS,
  KYB_REVIEW_DECISIONS,
  KYB_SUPPLEMENT_CHECKLIST_CODES,
  type KybCaseRecord,
  type KybDecisionReceipt,
  type KybLocalDraft,
  type KybQueueFilterParams,
  type KybQueueStatusFilter,
  type KybReviewDecisionType,
  type KybReviewSnapshot,
  type KybSupplementChecklistCode,
  type KybValidationErrorCode,
  type KybVersionConflictState,
  MAX_KYB_REVIEW_REASON_LENGTH,
  MIN_KYB_REVIEW_REASON_LENGTH,
  type OpsKybViewModeState,
  parseKybConflictResponsePayload,
  parseKybSnapshotPayload,
  parseSingleKybCasePayload,
  replaceKybSnapshotCase,
  toShortKybRef,
  validateKybDecisionDraft,
} from './kyb-review-model'
import { KybVersionCompareDialog } from './kyb-version-compare-dialog'
import enCopy from './messages.en.json'
import zhCopy from './messages.zh-CN.json'

export interface KybReviewWorkbenchProps {
  readonly locale: string
  readonly activeCaseParam: string
  readonly currentStaffId: string
  readonly currentStaffRole: string
  readonly viewState?: OpsKybViewModeState | null
  readonly screeningProviderConnected?: boolean
  readonly initialSnapshot?: KybReviewSnapshot
  readonly initialFilters?: Partial<KybQueueFilterParams>
  readonly autoFetchOnMount?: boolean
  readonly serverMode?: boolean
  /** cases whose decision waits for a second staff member: no other decision is offered for them */
  readonly waitingCaseIds?: readonly string[]
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly nowProvider?: () => number
}

interface ValidationErrorState {
  readonly errorCode: KybValidationErrorCode
  readonly field: 'reason' | 'supplementItems' | 'decision' | 'role'
}

export function KybReviewWorkbench({
  locale,
  activeCaseParam,
  currentStaffId,
  currentStaffRole,
  viewState = null,
  screeningProviderConnected = true,
  initialSnapshot,
  initialFilters,
  autoFetchOnMount = false,
  serverMode = false,
  waitingCaseIds = [],
  viewportMode = 'auto',
  nowProvider,
}: KybReviewWorkbenchProps) {
  const copy = locale === 'en' ? enCopy : zhCopy
  const queueHeadingId = useId()
  const keywordInputId = useId()
  const decisionHeadingId = useId()
  const reasonInputId = useId()
  const guidanceInputId = useId()
  const validationErrorId = useId()
  const highRiskBlockId = useId()
  const radioIdPrefix = useId()
  const supplementIdPrefix = useId()

  const [activeFilters, setActiveFilters] = useState<KybQueueFilterParams>(() => ({
    queueStatus: initialFilters?.queueStatus ?? 'PENDING',
    keyword: initialFilters?.keyword?.trim() ?? '',
  }))
  const [draftKeyword, setDraftKeyword] = useState(() => initialFilters?.keyword?.trim() ?? '')

  const [runtimeState, setRuntimeState] = useState<'ready' | OpsKybViewModeState>(() => {
    if (viewState) return viewState
    if (autoFetchOnMount && !initialSnapshot) return 'loading'
    if (initialSnapshot && isSnapshotEmpty(initialSnapshot)) return 'empty'
    return 'ready'
  })

  const [snapshot, setSnapshot] = useState<KybReviewSnapshot>(
    () =>
      initialSnapshot ??
      (serverMode
        ? { canWrite: false, screeningProviderConnected: false, cases: [] }
        : createDefaultKybReviewSnapshot({
            currentRole: currentStaffRole,
            screeningProviderConnected,
          })),
  )

  const [loadedCase, setLoadedCase] = useState<KybCaseRecord | null>(() => findKybCaseByParam(snapshot.cases, activeCaseParam))
  const [localDraft, setLocalDraft] = useState<KybLocalDraft>(() => createDefaultKybLocalDraft(findKybCaseByParam(snapshot.cases, activeCaseParam)))
  const [validationError, setValidationError] = useState<ValidationErrorState | null>(null)
  const [conflictState, setConflictState] = useState<KybVersionConflictState | null>(null)
  const [compareDialogOpen, setCompareDialogOpen] = useState(false)
  const [latestReceipt, setLatestReceipt] = useState<KybDecisionReceipt | null>(null)
  const router = useRouter()
  const [serverReceipt, setServerReceipt] = useState<{ ref: string; status: 'EFFECTIVE' | 'PENDING_REVIEW'; version: number } | null>(null)
  const liveIdempotency = useRef<{ fingerprint: string; key: string } | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [liveAnnouncement, setLiveAnnouncement] = useState('')

  const reasonTextareaRef = useRef<HTMLTextAreaElement>(null)
  const initialMountFetchedRef = useRef(false)
  const initialFiltersRef = useRef(activeFilters)

  const loadSnapshotFromApi = useCallback(
    async (filtersToFetch: KybQueueFilterParams) => {
      setRuntimeState('loading')
      try {
        const resp = await fetch(buildKybCasesUrlWithFilters(filtersToFetch), {
          method: 'GET',
          headers: { Accept: 'application/json' },
        })
        if (!resp.ok) {
          setRuntimeState(classifyKybHttpFailureStatus(resp.status))
          return
        }
        const json = (await resp.json()) as unknown
        let parsed = parseKybSnapshotPayload(json, {
          currentRole: currentStaffRole,
          forceScreeningDisconnected: !screeningProviderConnected,
        })
        if (!parsed.ok) {
          setRuntimeState('error')
          return
        }
        // A direct deep link may target a case outside the capped queue. Resolve
        // that exact ID, never substitute the first unrelated case.
        let resolved = findKybCaseByParam(parsed.snapshot.cases, activeCaseParam, serverMode)
        if (serverMode && !resolved && containsRawUuid(activeCaseParam)) {
          const direct = await fetch(`${KYB_CASES_SNAPSHOT_ENDPOINT}?caseId=${encodeURIComponent(activeCaseParam)}`, {
            method: 'GET',
            headers: { Accept: 'application/json' },
          })
          if (direct.status !== 404 && !direct.ok) {
            setRuntimeState(classifyKybHttpFailureStatus(direct.status))
            return
          }
          if (direct.ok) {
            const exact = parseKybSnapshotPayload(await direct.json(), {
              currentRole: currentStaffRole,
              forceScreeningDisconnected: !screeningProviderConnected,
            })
            if (!exact.ok) {
              setRuntimeState('error')
              return
            }
            resolved = findKybCaseByParam(exact.snapshot.cases, activeCaseParam, true)
            if (resolved) parsed = { ok: true, snapshot: { ...parsed.snapshot, cases: [...parsed.snapshot.cases, resolved] } }
          }
        }
        setSnapshot(parsed.snapshot)
        if (isSnapshotEmpty(parsed.snapshot) || (serverMode && !resolved)) {
          setLoadedCase(null)
          setRuntimeState('empty')
          return
        }
        setLoadedCase(resolved)
        setLocalDraft(createDefaultKybLocalDraft(resolved))
        setConflictState(null)
        setValidationError(null)
        setRuntimeState('ready')
      } catch {
        setRuntimeState('error')
      }
    },
    [activeCaseParam, currentStaffRole, screeningProviderConnected, serverMode],
  )

  useEffect(() => {
    if (!autoFetchOnMount || viewState || initialSnapshot) return
    if (initialMountFetchedRef.current) return
    initialMountFetchedRef.current = true
    void loadSnapshotFromApi(initialFiltersRef.current)
  }, [autoFetchOnMount, viewState, initialSnapshot, loadSnapshotFromApi])

  const effectiveState = viewState ?? runtimeState

  if (effectiveState === 'loading') {
    return (
      <section
        data-kyb-review-state="loading"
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
        data-kyb-review-state="not_connected"
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]"
      >
        <h2 className="type-h2 text-ink">{copy.states.notConnectedTitle}</h2>
        <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.states.notConnectedBody}</p>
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

  if (effectiveState === 'forbidden') {
    return (
      <section
        data-kyb-review-state="forbidden"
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

  if (effectiveState === 'locked') {
    return (
      <section
        data-kyb-review-state="locked"
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-warn bg-surface p-6 shadow-[var(--shadow-card)]"
      >
        <h2 className="type-h2 text-ink">{copy.states.lockedTitle}</h2>
        <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.states.lockedBody}</p>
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
        data-kyb-review-state="error"
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-danger bg-surface p-6 shadow-[var(--shadow-card)]"
      >
        <div role="alert" className="space-y-1 rounded-[var(--radius-control)] bg-danger-soft px-4 py-3 text-danger">
          <h2 className="type-h3 font-semibold">{copy.states.errorTitle}</h2>
          <p className="text-xs [overflow-wrap:anywhere]">{copy.states.errorBody}</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            data-kyb-action="retry"
            onClick={() => {
              void loadSnapshotFromApi(activeFilters)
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

  if (effectiveState === 'empty' || !loadedCase) {
    return (
      <section
        data-kyb-review-state="empty"
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]"
      >
        <h2 className="type-h2 text-ink">{copy.states.emptyTitle}</h2>
        <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.states.emptyBody}</p>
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

  const effectiveScreeningConnected =
    screeningProviderConnected && snapshot.screeningProviderConnected && loadedCase.screeningSummary.screeningProviderConnected
  const roleCanDecide = canRoleMutateKybReview(currentStaffRole)
  const canWriteRoleAndSnapshot = roleCanDecide && snapshot.canWrite
  const canMutateCase = canWriteRoleAndSnapshot && !loadedCase.caseLocked
  const highRiskApproveBlocked =
    (serverMode && loadedCase.apiRiskKnown !== true) || isHighRiskApproveBlocked(loadedCase, screeningProviderConnected && snapshot.screeningProviderConnected)
  const filteredQueueCases = filterKybQueueCases(snapshot.cases, activeFilters)
  const reasonInvalid = validationError?.field === 'reason'

  const bucketCounts: Readonly<Record<KybQueueStatusFilter, number>> = snapshot.bucketCounts ?? {
    PENDING: snapshot.cases.filter((c) => c.queueBucket === 'PENDING').length,
    NEEDS_INFO: snapshot.cases.filter((c) => c.queueBucket === 'NEEDS_INFO').length,
    RESOLVED: snapshot.cases.filter((c) => c.queueBucket === 'RESOLVED').length,
  }

  function handleBucketSwitch(nextBucket: KybQueueStatusFilter) {
    const nextFilters: KybQueueFilterParams = {
      queueStatus: nextBucket,
      keyword: activeFilters.keyword,
    }
    setActiveFilters(nextFilters)
    setLiveAnnouncement(copy.liveAnnouncer.filterUpdated)
    if (autoFetchOnMount) {
      void loadSnapshotFromApi(nextFilters)
    }
  }

  function handleFilterSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const nextFilters: KybQueueFilterParams = {
      queueStatus: activeFilters.queueStatus,
      keyword: draftKeyword.trim(),
    }
    setActiveFilters(nextFilters)
    setLiveAnnouncement(copy.liveAnnouncer.filterUpdated)
    if (autoFetchOnMount) {
      void loadSnapshotFromApi(nextFilters)
    }
  }

  function handleFilterReset() {
    const nextFilters: KybQueueFilterParams = {
      queueStatus: 'PENDING',
      keyword: '',
    }
    setDraftKeyword('')
    setActiveFilters(nextFilters)
    setLiveAnnouncement(copy.liveAnnouncer.filterUpdated)
    if (autoFetchOnMount) {
      void loadSnapshotFromApi(nextFilters)
    }
  }

  function handleSelectCase(targetCase: KybCaseRecord) {
    setLoadedCase(targetCase)
    setLocalDraft(createDefaultKybLocalDraft(targetCase))
    setConflictState(null)
    setCompareDialogOpen(false)
    setValidationError(null)
    setLatestReceipt(null)
    setServerReceipt(null)
    setLiveAnnouncement(copy.liveAnnouncer.caseSwitched)
  }

  function handleToggleSupplement(code: KybSupplementChecklistCode) {
    setLocalDraft((prev) => {
      const exists = prev.supplementItems.includes(code)
      const nextItems = exists ? prev.supplementItems.filter((item) => item !== code) : [...prev.supplementItems, code]
      return { ...prev, supplementItems: nextItems }
    })
    if (validationError?.field === 'supplementItems') {
      setValidationError(null)
    }
  }

  function handleReloadLatestVersion() {
    if (!conflictState) return
    const latest = conflictState.latestCase
    setSnapshot((prev) => ({
      ...prev,
      cases: prev.cases.map((item) => (item.caseSafeKey === latest.caseSafeKey ? latest : item)),
    }))
    setLoadedCase(latest)
    setConflictState(null)
    setCompareDialogOpen(false)
    setValidationError(null)
    setLiveAnnouncement(copy.liveAnnouncer.reloadedLatest)
  }

  async function handleDecisionSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!loadedCase || submitting) return

    const validation = validateKybDecisionDraft({
      caseRecord: loadedCase,
      draft: localDraft,
      canWrite: canMutateCase,
      screeningProviderConnected: screeningProviderConnected && snapshot.screeningProviderConnected,
    })

    if (!validation.ok) {
      setValidationError({ errorCode: validation.errorCode, field: validation.field })
      if (validation.field === 'reason') {
        reasonTextareaRef.current?.focus()
      }
      return
    }

    setValidationError(null)
    if (serverMode && (!loadedCase.apiCaseId || (localDraft.decision === 'APPROVE' && highRiskApproveBlocked))) {
      setValidationError({ errorCode: 'WRITE_REQUEST_FAILED', field: 'role' })
      return
    }
    const nowMs = nowProvider ? nowProvider() : Date.now()
    const expectedVersion = loadedCase.version
    const supplements = localDraft.decision === 'REQUEST_MORE_INFO' ? [...localDraft.supplementItems] : []

    setSubmitting(true)
    try {
      if (typeof fetch === 'function') {
        const liveReason =
          localDraft.decision === 'REQUEST_MORE_INFO'
            ? [validation.normalizedReason, supplements.join(', '), validation.normalizedGuidance].filter(Boolean).join('\n')
            : validation.normalizedReason
        // Keep the same command id for a lost-response retry of unchanged inputs.
        // what the merchant reads: the ticked items and the note written for them, never the internal reason
        const merchantRequest = localDraft.decision === 'APPROVE' ? undefined : { items: supplements, note: localDraft.merchantGuidanceNote.trim() }
        const fingerprint = JSON.stringify([loadedCase.apiCaseId, expectedVersion, localDraft.decision, liveReason, merchantRequest])
        if (serverMode && liveIdempotency.current?.fingerprint !== fingerprint) {
          liveIdempotency.current = { fingerprint, key: crypto.randomUUID() }
        }
        const highRisk = loadedCase.riskLevel === 'high' || loadedCase.apiRiskKnown !== true
        const livePayload = {
          expectedVersion,
          decision: localDraft.decision === 'APPROVE' ? 'APPROVED' : localDraft.decision === 'REJECT' ? 'REJECTED' : 'NEEDS_INFO',
          reason: liveReason,
          merchantRequest,
          idempotencyKey: liveIdempotency.current?.key,
          staffRiskLevel: highRisk ? 'HIGH' : 'NORMAL',
          reviewMode: highRisk ? 'SECOND_PERSON' : 'NONE',
        }
        const endpoint = serverMode
          ? `${KYB_CASES_SNAPSHOT_ENDPOINT}/${encodeURIComponent(loadedCase.apiCaseId ?? '')}/decision`
          : buildKybCaseDecisionEndpoint(loadedCase.caseSafeKey)
        const resp = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify(
            serverMode
              ? livePayload
              : {
                  actionType: 'KYB_DECISION',
                  caseShortRef: loadedCase.caseShortRef,
                  tenantShortRef: loadedCase.tenantShortRef,
                  decision: localDraft.decision,
                  expectedVersion,
                  reason: validation.normalizedReason,
                  supplementChecklist: supplements,
                  merchantGuidanceNote: localDraft.decision === 'REQUEST_MORE_INFO' ? validation.normalizedGuidance : '',
                },
          ),
        })

        if (resp.status === 412) {
          const body = (await resp.json().catch(() => null)) as { reason?: unknown } | null
          setValidationError({
            errorCode: body?.reason === 'second_person_required' ? 'SECOND_PERSON_REQUIRED' : 'WRITE_REQUEST_FAILED',
            field: 'role',
          })
          return
        }

        if (resp.status === 409) {
          let rawConflictJson: unknown = null
          try {
            rawConflictJson = (await resp.json()) as unknown
          } catch {
            rawConflictJson = null
          }
          if ((rawConflictJson as { reason?: unknown } | null)?.reason === 'decision_waiting') {
            setValidationError({ errorCode: 'DECISION_WAITING', field: 'role' })
            return
          }
          if (serverMode) {
            const latest = parseSingleKybCasePayload((rawConflictJson as { latestCase?: unknown } | null)?.latestCase)
            if (!latest || latest.apiCaseId !== loadedCase.apiCaseId) {
              setValidationError({ errorCode: 'WRITE_REQUEST_FAILED', field: 'role' })
              return
            }
          }
          const parsedConflict = parseKybConflictResponsePayload({
            rawResponse: rawConflictJson,
            loadedBaseCase: loadedCase,
            localDraft,
            expectedVersion,
            nowMs,
            forceScreeningDisconnected: !(screeningProviderConnected && snapshot.screeningProviderConnected),
          })
          // the write reply carries no owner count; a decision does not change it
          const conflict =
            parsedConflict.latestCase.beneficialOwnerSummary.uboCount === null
              ? { ...parsedConflict, latestCase: { ...parsedConflict.latestCase, beneficialOwnerSummary: loadedCase.beneficialOwnerSummary } }
              : parsedConflict
          setConflictState(conflict)
          setSnapshot((prev) => replaceKybSnapshotCase(prev, conflict.latestCase))
          setLiveAnnouncement(copy.liveAnnouncer.conflictDetected)
          return
        }

        if (resp.status === 403 || resp.status === 423) {
          setValidationError({ errorCode: 'FORBIDDEN_READONLY_OR_LOCKED', field: 'role' })
          return
        }

        if (serverMode) {
          if (!resp.ok) {
            setValidationError({ errorCode: 'WRITE_REQUEST_FAILED', field: 'role' })
            return
          }
          const body = (await resp.json()) as { status?: unknown; staffActionId?: unknown; committedVersion?: unknown; kybCase?: unknown }
          const persisted = parseSingleKybCasePayload(body.kybCase)
          if (
            !persisted ||
            persisted.apiCaseId !== loadedCase.apiCaseId ||
            typeof body.staffActionId !== 'string' ||
            body.committedVersion !== persisted.version ||
            (body.status !== 'EFFECTIVE' && body.status !== 'PENDING_REVIEW') ||
            (body.status === 'EFFECTIVE' && persisted.version <= expectedVersion)
          ) {
            setValidationError({ errorCode: 'WRITE_REQUEST_FAILED', field: 'role' })
            return
          }
          const reread = { ...persisted, beneficialOwnerSummary: loadedCase.beneficialOwnerSummary }
          const actual = body.status === 'PENDING_REVIEW' ? { ...reread, caseLocked: true } : reread
          setSnapshot((prev) => replaceKybSnapshotCase(prev, actual))
          setLoadedCase(actual)
          setServerReceipt({ ref: toShortKybRef(body.staffActionId, 'ACT'), status: body.status, version: persisted.version })
          setLatestReceipt(null)
          setConflictState(null)
          setValidationError(null)
          // the panel of the waiting decision, with Withdraw, is rendered by the server part of the page
          if (body.status === 'PENDING_REVIEW') router.refresh()
          return
        }
        if (!resp.ok && resp.status !== 404 && resp.status !== 501) {
          setValidationError({ errorCode: 'WRITE_REQUEST_FAILED', field: 'role' })
          return
        }
      }

      if (serverMode) {
        setValidationError({ errorCode: 'WRITE_REQUEST_FAILED', field: 'role' })
        return
      }

      const applied = applyCommittedKybDecision({
        snapshot,
        targetCaseSafeKey: loadedCase.caseSafeKey,
        loadedBaseCase: loadedCase,
        expectedVersion,
        draft: localDraft,
        reviewerStaffId: currentStaffId,
        reviewerRole: currentStaffRole,
        screeningProviderConnected: screeningProviderConnected && snapshot.screeningProviderConnected,
        nowMs,
      })

      if (!applied.ok) {
        if (applied.status === 409) {
          setConflictState(applied.conflict)
          setLiveAnnouncement(copy.liveAnnouncer.conflictDetected)
          return
        }
        setValidationError({ errorCode: applied.errorCode, field: 'role' })
        return
      }

      setSnapshot(applied.updatedSnapshot)
      setLoadedCase(applied.updatedCase)
      setLatestReceipt(applied.receipt)
      setConflictState(null)
      setValidationError(null)
      setLiveAnnouncement(copy.liveAnnouncer.decisionCommitted)
    } catch {
      setValidationError({ errorCode: 'WRITE_REQUEST_FAILED', field: 'role' })
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div
      data-kyb-review-state="ready"
      data-active-queue-status={activeFilters.queueStatus}
      data-active-keyword={activeFilters.keyword}
      className="min-w-0 space-y-6"
    >
      <div aria-live="polite" className="sr-only">
        {liveAnnouncement}
      </div>

      <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.page.subtitle}</p>

      {!canMutateCase ? (
        <section
          data-kyb-readonly-guard="true"
          aria-label={copy.states.readonlyBannerTitle}
          className="min-w-0 space-y-1 rounded-[var(--radius-card)] border border-warn bg-warn-soft px-4 py-3"
        >
          <h2 className="type-h3 text-warn">{copy.states.readonlyBannerTitle}</h2>
          <p className="text-xs text-ink [overflow-wrap:anywhere]">{copy.states.readonlyBannerBody}</p>
        </section>
      ) : null}

      <div className="grid min-w-0 grid-cols-1 gap-6 lg:grid-cols-12">
        <aside className="min-w-0 space-y-4 lg:col-span-4">
          <search className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
            <h2 id={queueHeadingId} className="type-h3 text-ink">
              {copy.queue.heading}
            </h2>

            <fieldset className="min-w-0 border-0 p-0">
              <legend className="sr-only">{copy.queue.statusTabsLabel}</legend>
              <div className="flex flex-wrap gap-2">
                {KYB_QUEUE_STATUS_FILTERS.map((bucket) => {
                  const active = activeFilters.queueStatus === bucket
                  return (
                    <button
                      key={bucket}
                      type="button"
                      data-kyb-queue-filter={bucket}
                      aria-pressed={active}
                      onClick={() => handleBucketSwitch(bucket)}
                      className={`ui-interactive inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-[var(--radius-control)] border px-3 py-2 text-xs font-medium ${
                        active ? 'border-brand bg-brand-soft text-brand' : 'border-line bg-surface text-ink hover:bg-surface-hover'
                      }`}
                    >
                      <span>{copy.queue.buckets[bucket]}</span>
                      <span className="rounded-[var(--radius-pill)] bg-surface-muted px-2 py-0.5 text-xs text-ink-muted">{bucketCounts[bucket]}</span>
                    </button>
                  )
                })}
              </div>
            </fieldset>

            <form
              method="GET"
              action={KYB_CASES_SNAPSHOT_ENDPOINT}
              data-kyb-filter-form=""
              aria-labelledby={queueHeadingId}
              onSubmit={handleFilterSubmit}
              className="space-y-3"
            >
              <div className="min-w-0 space-y-1">
                <label htmlFor={keywordInputId} className="block text-xs font-medium text-ink">
                  {copy.queue.keywordLabel}
                </label>
                <input
                  id={keywordInputId}
                  name="keyword"
                  type="search"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={draftKeyword}
                  placeholder={copy.queue.keywordPlaceholder}
                  onChange={(e) => setDraftKeyword(e.target.value)}
                  className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
                />
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  type="submit"
                  className="ui-interactive ui-press-primary inline-flex min-h-11 flex-1 items-center justify-center rounded-[var(--radius-control)] bg-brand px-3 py-2 text-xs font-medium text-on-brand hover:bg-brand-strong"
                >
                  {copy.queue.applyButton}
                </button>
                <button
                  type="button"
                  data-kyb-action="reset-filters"
                  onClick={handleFilterReset}
                  className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-xs font-medium text-ink hover:bg-surface-hover"
                >
                  {copy.queue.resetButton}
                </button>
              </div>
            </form>

            {filteredQueueCases.length === 0 ? (
              <p data-kyb-queue-empty="true" className="rounded-[var(--radius-control)] border border-line bg-surface-muted p-3 text-xs text-ink-muted">
                {copy.queue.filteredEmpty}
              </p>
            ) : (
              <ul className="space-y-2">
                {filteredQueueCases.map((item) => {
                  const isSelected = item.caseSafeKey === loadedCase.caseSafeKey
                  return (
                    <li key={item.caseSafeKey} data-kyb-queue-item={item.caseSafeKey}>
                      <a
                        data-kyb-case-link={item.caseSafeKey}
                        href={buildKybCaseDetailHref(item.caseSafeKey, activeFilters)}
                        aria-current={isSelected ? 'true' : undefined}
                        onClick={(e) => {
                          e.preventDefault()
                          handleSelectCase(item)
                        }}
                        className={`ui-interactive block min-h-11 rounded-[var(--radius-control)] border p-3 ${
                          isSelected ? 'border-brand bg-brand-soft' : 'border-line bg-surface hover:bg-surface-hover'
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-ink">{item.caseShortRef}</span>
                          <span
                            className={`rounded-[var(--radius-pill)] px-2 py-0.5 text-xs font-medium ${
                              item.riskLevel === 'high'
                                ? 'bg-danger-soft text-danger'
                                : item.riskLevel === 'medium'
                                  ? 'bg-warn-soft text-warn'
                                  : 'bg-ok-soft text-ok'
                            }`}
                          >
                            {item.apiRiskKnown === false ? (locale === 'en' ? 'Not assessed yet' : '尚未评定') : copy.riskLevels[item.riskLevel]}
                          </span>
                        </div>
                        <p className="mt-1 text-sm font-medium text-ink [overflow-wrap:anywhere]">{item.entitySummary.legalEntityName}</p>
                        {waitingCaseIds.includes(item.apiCaseId ?? '') ? (
                          <p data-kyb-queue-waiting="" className="mt-1 text-xs font-semibold text-warn">
                            {locale === 'en' ? 'Waiting for a second staff member' : '等待第二人复核'}
                          </p>
                        ) : null}
                        <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-xs text-ink-muted">
                          <span>{`${copy.queue.versionBadgePrefix}${item.version}`}</span>
                          <span>{copy.lifecycleStatuses[item.lifecycleStatus]}</span>
                        </div>
                      </a>
                    </li>
                  )
                })}
              </ul>
            )}
          </search>
        </aside>

        <div className="min-w-0 space-y-5 lg:col-span-8">
          <section className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line pb-4">
              <div className="min-w-0 space-y-1">
                <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">{loadedCase.entitySummary.legalEntityName}</h2>
                <p className="text-xs text-ink-muted [overflow-wrap:anywhere]">
                  {`${copy.detail.caseHeaderPrefix}${loadedCase.caseShortRef} · ${copy.detail.tenantRefPrefix}${loadedCase.tenantShortRef}`}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span
                  data-kyb-loaded-version={String(loadedCase.version)}
                  className="rounded-[var(--radius-pill)] border border-brand bg-brand-soft px-3 py-1 text-xs font-semibold text-brand"
                >
                  {`${copy.detail.loadedVersionPrefix}${loadedCase.version}`}
                </span>
                <span
                  data-kyb-risk-level={loadedCase.riskLevel}
                  className={`rounded-[var(--radius-pill)] px-3 py-1 text-xs font-semibold ${
                    loadedCase.riskLevel === 'high'
                      ? 'bg-danger-soft text-danger'
                      : loadedCase.riskLevel === 'medium'
                        ? 'bg-warn-soft text-warn'
                        : 'bg-ok-soft text-ok'
                  }`}
                >
                  {loadedCase.apiRiskKnown === false ? (locale === 'en' ? 'Not assessed yet' : '尚未评定') : copy.riskLevels[loadedCase.riskLevel]}
                </span>
              </div>
            </div>

            <div className="grid min-w-0 grid-cols-1 gap-4 md:grid-cols-2">
              <article data-kyb-entity-summary="" className="min-w-0 space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
                <h3 className="type-h3 text-ink">{copy.detail.entityCardTitle}</h3>
                <dl className="space-y-1.5 text-xs">
                  <div className="flex flex-wrap justify-between gap-2">
                    <dt className="text-ink-muted">{copy.detail.legalNameLabel}</dt>
                    <dd className="font-medium text-ink [overflow-wrap:anywhere]">{loadedCase.entitySummary.legalEntityName}</dd>
                  </div>
                  <div className="flex flex-wrap justify-between gap-2">
                    <dt className="text-ink-muted">{copy.detail.jurisdictionLabel}</dt>
                    <dd className="font-medium text-ink">{loadedCase.entitySummary.registrationJurisdiction}</dd>
                  </div>
                  <div className="flex flex-wrap justify-between gap-2">
                    <dt className="text-ink-muted">{copy.detail.regNumberMaskedLabel}</dt>
                    <dd className="font-mono text-ink">{loadedCase.entitySummary.registrationNumberMasked}</dd>
                  </div>
                  <div className="flex flex-wrap justify-between gap-2">
                    <dt className="text-ink-muted">{copy.detail.incorporationYearLabel}</dt>
                    <dd className="text-ink">{loadedCase.entitySummary.incorporationYear}</dd>
                  </div>
                  <div className="flex flex-wrap justify-between gap-2">
                    <dt className="text-ink-muted">{copy.detail.industryLabel}</dt>
                    <dd className="text-ink [overflow-wrap:anywhere]">{loadedCase.entitySummary.industryCategory}</dd>
                  </div>
                </dl>
              </article>

              <article data-kyb-ubo-summary="" className="min-w-0 space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
                <h3 className="type-h3 text-ink">{copy.detail.uboCardTitle}</h3>
                <dl className="space-y-1.5 text-xs">
                  <div className="flex flex-wrap justify-between gap-2">
                    <dt className="text-ink-muted">{copy.detail.uboCountLabel}</dt>
                    <dd className="font-medium text-ink">
                      {loadedCase.beneficialOwnerSummary.uboCount === null
                        ? copy.detail.uboCountNeedsView
                        : `${loadedCase.beneficialOwnerSummary.uboCount} ${copy.detail.uboCountSuffix}`}
                    </dd>
                  </div>
                  <div className="space-y-0.5">
                    <dt className="text-ink-muted">{copy.detail.uboOwnershipLabel}</dt>
                    <dd className="font-medium text-ink [overflow-wrap:anywhere]">{loadedCase.beneficialOwnerSummary.ownershipBreakdownSummary}</dd>
                  </div>
                  <div className="space-y-0.5">
                    <dt className="text-ink-muted">{copy.detail.uboControlLabel}</dt>
                    <dd className="text-ink [overflow-wrap:anywhere]">{loadedCase.beneficialOwnerSummary.controlStructureSummary}</dd>
                  </div>
                </dl>
                <p className="text-xs text-ink-muted [overflow-wrap:anywhere]">{copy.detail.uboRedactionNotice}</p>
              </article>
            </div>

            <article
              data-kyb-screening-card=""
              data-kyb-screening-unconnected={effectiveScreeningConnected ? 'false' : 'true'}
              className={`min-w-0 space-y-2 rounded-[var(--radius-control)] border p-4 ${
                effectiveScreeningConnected ? 'border-line bg-canvas' : 'border-warn bg-warn-soft'
              }`}
            >
              <h3 className="type-h3 text-ink">{copy.detail.screeningCardTitle}</h3>
              {effectiveScreeningConnected ? (
                <div className="space-y-1 text-xs">
                  <p className="font-medium text-ink [overflow-wrap:anywhere]">
                    <span className="text-ink-muted">{`${copy.detail.screeningStatusLabel}: `}</span>
                    {loadedCase.screeningSummary.hitSummary}
                  </p>
                  <p className="text-ink-muted">{`${copy.detail.screeningTimeLabel}: ${loadedCase.screeningSummary.lastScreenedAtUtc8}`}</p>
                </div>
              ) : (
                <div className="space-y-1 text-xs">
                  <p className="font-semibold text-warn [overflow-wrap:anywhere]">{copy.detail.screeningUnconnectedBanner}</p>
                  <p className="text-ink [overflow-wrap:anywhere]">{copy.detail.screeningUnconnectedDetail}</p>
                </div>
              )}
            </article>

            <section
              data-kyb-jit-doc-gate=""
              className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-info bg-info-soft p-4"
            >
              <div className="min-w-0 flex-1 space-y-1">
                <h3 className="type-body-strong text-info">{copy.detail.jitGateTitle}</h3>
                <p className="text-xs text-ink [overflow-wrap:anywhere]">
                  {serverMode ? (roleCanDecide ? copy.detail.documentCheckBody : copy.detail.documentCheckBodyNoRole) : copy.detail.jitGateBody}
                </p>
              </div>
              {serverMode ? null : (
                <a
                  href={`/tenants/${encodeURIComponent(loadedCase.tenantShortRef)}?jit=unrequested`}
                  className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 py-2 text-xs font-medium text-ink hover:bg-surface-hover"
                >
                  {copy.detail.jitGateAction}
                </a>
              )}
            </section>

            <div className="flex flex-wrap gap-4 border-t border-line pt-3 text-xs text-ink-muted">
              <span>{`${copy.detail.updatedAtPrefix}${loadedCase.updatedAtUtc8}`}</span>
              <span>{`${copy.detail.lastReviewerPrefix}${loadedCase.lastReviewerLabel}`}</span>
              <span className="[overflow-wrap:anywhere]">{`${copy.detail.lastReasonPrefix}${withItemLabels(loadedCase.lastDecisionReason, locale)}`}</span>
            </div>
          </section>

          {conflictState ? (
            <section
              data-kyb-conflict-banner=""
              role="alert"
              className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-danger bg-danger-soft p-5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="type-h2 text-danger">{copy.conflict.bannerTitle}</h2>
                <span
                  data-kyb-local-draft-preserved="true"
                  className="rounded-[var(--radius-pill)] border border-info bg-surface px-3 py-1 text-xs font-medium text-info"
                >
                  {copy.conflict.draftPreservedBadge}
                </span>
              </div>
              <p className="text-xs text-ink [overflow-wrap:anywhere]">
                {`${copy.conflict.bannerBodyPrefix}${conflictState.expectedVersion}${copy.conflict.bannerBodyMiddle}${conflictState.latestVersion}${copy.conflict.bannerBodySuffix}`}
              </p>
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  data-kyb-action="open-version-compare"
                  onClick={() => setCompareDialogOpen(true)}
                  className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-ink hover:bg-surface-hover"
                >
                  {copy.conflict.compareAction}
                </button>
                <button
                  type="button"
                  data-kyb-action="reload-latest-version"
                  onClick={handleReloadLatestVersion}
                  className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 py-2 text-sm font-medium text-on-brand hover:bg-brand-strong"
                >
                  {copy.conflict.reloadLatestAction}
                </button>
              </div>
            </section>
          ) : null}

          <section className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
            <div className="min-w-0 space-y-1">
              <h2 id={decisionHeadingId} className="type-h2 text-ink">
                {copy.decisions.formHeading}
              </h2>
              <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.decisions.formSubtitle}</p>
            </div>

            {waitingCaseIds.includes(loadedCase.apiCaseId ?? '') ? (
              <p data-kyb-awaiting-second="" className="rounded-[var(--radius-control)] border border-warn bg-warn-soft px-3 py-2 text-sm text-ink">
                {locale === 'en'
                  ? 'A decision on this case is waiting for a second staff member. No other decision can be proposed until it is confirmed, withdrawn or sent back.'
                  : '本案有一项判定正在等待第二人复核。在它被确认、撤回或退回之前，不能再提交判定。'}{' '}
                <a href={`/kyb/${encodeURIComponent(loadedCase.apiCaseId ?? '')}`} className="inline-flex min-h-11 items-center underline">
                  {locale === 'en' ? 'Open this case page to see the proposal' : '打开本案页面查看该提议'}
                </a>
              </p>
            ) : (
              <form
                method="POST"
                action={buildKybCaseDecisionEndpoint(loadedCase.caseSafeKey)}
                data-kyb-decision-form=""
                aria-labelledby={decisionHeadingId}
                onSubmit={handleDecisionSubmit}
                className="space-y-4"
              >
                <fieldset className="min-w-0 space-y-2 rounded-[var(--radius-control)] border border-line p-3">
                  <legend className="px-1 text-xs font-semibold text-ink">{copy.decisions.decisionLegend}</legend>
                  <div className="space-y-2">
                    {KYB_REVIEW_DECISIONS.map((decisionOption: KybReviewDecisionType) => {
                      const radioId = `${radioIdPrefix}-${decisionOption}`
                      const isOptionDisabled = !canMutateCase || (decisionOption === 'APPROVE' && highRiskApproveBlocked)
                      return (
                        <div key={decisionOption} className="flex min-h-11 items-center gap-2.5 rounded-[var(--radius-control)] px-2 hover:bg-surface-hover">
                          <input
                            id={radioId}
                            type="radio"
                            name="decision"
                            value={decisionOption}
                            checked={localDraft.decision === decisionOption}
                            disabled={isOptionDisabled}
                            aria-describedby={decisionOption === 'APPROVE' && highRiskApproveBlocked ? highRiskBlockId : undefined}
                            onChange={() => {
                              setLocalDraft((prev) => ({ ...prev, decision: decisionOption }))
                              if (validationError?.field === 'decision' || validationError?.field === 'supplementItems') {
                                setValidationError(null)
                              }
                            }}
                            className="h-4 w-4 accent-brand"
                          />
                          <label htmlFor={radioId} className="flex min-h-11 flex-1 cursor-pointer items-center text-sm text-ink [overflow-wrap:anywhere]">
                            {copy.decisions.options[decisionOption]}
                          </label>
                        </div>
                      )
                    })}
                  </div>
                </fieldset>

                {highRiskApproveBlocked ? (
                  <p
                    id={highRiskBlockId}
                    data-kyb-high-risk-block-reason=""
                    className="rounded-[var(--radius-control)] border border-warn bg-warn-soft px-3 py-2 text-xs font-medium text-warn [overflow-wrap:anywhere]"
                  >
                    {serverMode && roleCanDecide && loadedCase.apiRiskKnown !== true
                      ? locale === 'en'
                        ? 'Not assessed yet. Approval needs a risk level set by staff and two-person sanctions screening, both in the screening section above.'
                        : '尚未评定。通过需要员工填写风险等级并完成两人制裁筛查，均在上方的筛查区操作。'
                      : copy.decisions.highRiskApproveBlockedReason}
                  </p>
                ) : null}

                {localDraft.decision !== 'APPROVE' ? (
                  <div className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
                    <p data-kyb-merchant-visible="" className="text-xs text-ink-muted [overflow-wrap:anywhere]">
                      {copy.decisions.merchantVisibleHint}
                    </p>
                    {localDraft.decision === 'REQUEST_MORE_INFO' ? (
                      <fieldset className="min-w-0 space-y-2">
                        <legend className="text-xs font-semibold text-ink">{copy.decisions.supplementLegend}</legend>
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                          {KYB_SUPPLEMENT_CHECKLIST_CODES.map((code) => {
                            const checkboxId = `${supplementIdPrefix}-${code}`
                            const checked = localDraft.supplementItems.includes(code)
                            return (
                              <div key={code} className="flex min-h-11 items-center gap-2 rounded-[var(--radius-control)] border border-line bg-surface px-3">
                                <input
                                  id={checkboxId}
                                  type="checkbox"
                                  name="supplementItems"
                                  value={code}
                                  checked={checked}
                                  disabled={!canMutateCase}
                                  onChange={() => handleToggleSupplement(code)}
                                  className="h-4 w-4 accent-brand"
                                />
                                <label
                                  htmlFor={checkboxId}
                                  className="flex min-h-11 flex-1 cursor-pointer items-center text-xs text-ink [overflow-wrap:anywhere]"
                                >
                                  {copy.decisions.supplementItems[code]}
                                </label>
                              </div>
                            )
                          })}
                        </div>
                      </fieldset>
                    ) : null}

                    <div className="min-w-0 space-y-1">
                      <label htmlFor={guidanceInputId} className="block text-xs font-medium text-ink">
                        {localDraft.decision === 'REJECT' ? copy.decisions.merchantRejectionLabel : copy.decisions.merchantGuidanceLabel}
                      </label>
                      <input
                        id={guidanceInputId}
                        name="merchantGuidanceNote"
                        type="text"
                        value={localDraft.merchantGuidanceNote}
                        disabled={!canMutateCase}
                        placeholder={copy.decisions.merchantGuidancePlaceholder}
                        onChange={(e) => setLocalDraft((prev) => ({ ...prev, merchantGuidanceNote: e.target.value }))}
                        className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
                      />
                    </div>
                  </div>
                ) : null}

                <div className="min-w-0 space-y-1">
                  <label htmlFor={reasonInputId} className="block text-xs font-medium text-ink">
                    {copy.decisions.reasonLabel}
                  </label>
                  <textarea
                    id={reasonInputId}
                    ref={reasonTextareaRef}
                    name="reason"
                    rows={4}
                    minLength={MIN_KYB_REVIEW_REASON_LENGTH}
                    maxLength={MAX_KYB_REVIEW_REASON_LENGTH}
                    value={localDraft.reason}
                    disabled={!canMutateCase}
                    placeholder={copy.decisions.reasonPlaceholder}
                    aria-invalid={reasonInvalid ? 'true' : 'false'}
                    aria-describedby={reasonInvalid ? validationErrorId : undefined}
                    onChange={(e) => {
                      const nextReason = e.target.value
                      setLocalDraft((prev) => ({ ...prev, reason: nextReason }))
                      if (validationError?.field === 'reason' && nextReason.trim().length >= MIN_KYB_REVIEW_REASON_LENGTH) {
                        setValidationError(null)
                      }
                    }}
                    className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
                  />
                </div>

                {validationError ? (
                  <div
                    id={validationErrorId}
                    role="alert"
                    data-kyb-validation-error={validationError.errorCode}
                    className="rounded-[var(--radius-control)] bg-danger-soft px-3 py-2 text-xs font-medium text-danger [overflow-wrap:anywhere]"
                  >
                    {copy.decisions.errors[validationError.errorCode]}
                  </div>
                ) : null}

                <div className="flex flex-wrap items-center justify-end gap-3">
                  <button
                    type="submit"
                    data-kyb-action="submit-decision"
                    aria-describedby={highRiskApproveBlocked && localDraft.decision === 'APPROVE' ? highRiskBlockId : undefined}
                    disabled={!canMutateCase || submitting || (highRiskApproveBlocked && localDraft.decision === 'APPROVE')}
                    className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-5 py-2.5 text-sm font-medium text-on-brand hover:bg-brand-strong disabled:pointer-events-none disabled:opacity-45"
                  >
                    {copy.decisions.submitButtons[localDraft.decision]}
                  </button>
                </div>
              </form>
            )}
          </section>

          {serverReceipt ? (
            <section data-kyb-server-receipt="" className="min-w-0 space-y-2 rounded-[var(--radius-card)] border border-line bg-surface p-5" aria-live="polite">
              <h2 className="type-h2 text-ink">
                {serverReceipt.status === 'EFFECTIVE'
                  ? locale === 'en'
                    ? 'Server decision committed'
                    : '服务端决定已生效'
                  : locale === 'en'
                    ? 'Awaiting second-person review'
                    : '等待第二人复核'}
              </h2>
              <p className="text-sm text-ink">
                {serverReceipt.ref} · v{serverReceipt.version}
              </p>
            </section>
          ) : null}
          {latestReceipt ? (
            <section
              data-kyb-decision-receipt=""
              data-receipt-decision={latestReceipt.decision}
              data-receipt-merchant-status={latestReceipt.merchantReadbackStatus}
              data-receipt-payout-released={String(latestReceipt.payoutReleased)}
              className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-ok bg-ok-soft p-5"
            >
              <h2 className="type-h2 text-ok">{copy.receipt.heading}</h2>
              <dl className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-2">
                <div>
                  <dt className="text-ink-muted">{copy.receipt.receiptRefLabel}</dt>
                  <dd className="font-mono font-medium text-ink">{latestReceipt.receiptRef}</dd>
                </div>
                <div>
                  <dt className="text-ink-muted">{copy.receipt.auditRefLabel}</dt>
                  <dd className="font-mono font-medium text-ink">{latestReceipt.auditRef}</dd>
                </div>
                <div>
                  <dt className="text-ink-muted">{copy.receipt.actionTypeLabel}</dt>
                  <dd className="font-mono text-ink">{latestReceipt.actionType}</dd>
                </div>
                <div>
                  <dt className="text-ink-muted">{copy.receipt.caseRefLabel}</dt>
                  <dd className="font-mono text-ink">{latestReceipt.caseShortRef}</dd>
                </div>
                <div>
                  <dt className="text-ink-muted">{copy.receipt.committedVersionLabel}</dt>
                  <dd className="font-semibold text-ink">{`v${latestReceipt.committedVersion}`}</dd>
                </div>
                <div>
                  <dt className="text-ink-muted">{copy.receipt.decisionLabel}</dt>
                  <dd className="font-medium text-ink">{copy.decisions.options[latestReceipt.decision]}</dd>
                </div>
                <div>
                  <dt className="text-ink-muted">{copy.receipt.payoutReleaseLabel}</dt>
                  <dd className="font-medium text-ink">{latestReceipt.payoutReleased ? copy.receipt.payoutReleasedYes : copy.receipt.payoutReleasedNo}</dd>
                </div>
                <div>
                  <dt className="text-ink-muted">{copy.receipt.merchantReadbackLabel}</dt>
                  <dd className="font-medium text-ink">{copy.receipt.merchantStatuses[latestReceipt.merchantReadbackStatus]}</dd>
                </div>
                <div>
                  <dt className="text-ink-muted">{copy.receipt.reviewerLabel}</dt>
                  <dd className="text-ink">{latestReceipt.reviewerLabel}</dd>
                </div>
                <div>
                  <dt className="text-ink-muted">{copy.receipt.decidedAtLabel}</dt>
                  <dd className="text-ink">{latestReceipt.decidedAtUtc8}</dd>
                </div>
              </dl>

              {latestReceipt.supplementChecklistForMerchant.length > 0 ? (
                <div className="space-y-1 border-t border-line pt-2 text-xs">
                  <p className="font-medium text-ink">{copy.receipt.supplementListLabel}</p>
                  <ul className="list-inside list-disc space-y-0.5 text-ink">
                    {latestReceipt.supplementChecklistForMerchant.map((code) => (
                      <li key={code}>{copy.decisions.supplementItems[code]}</li>
                    ))}
                  </ul>
                  {latestReceipt.merchantGuidanceNote ? (
                    <p className="text-ink [overflow-wrap:anywhere]">
                      <span className="font-medium">{`${copy.receipt.merchantGuidanceLabel}: `}</span>
                      {latestReceipt.merchantGuidanceNote}
                    </p>
                  ) : null}
                </div>
              ) : null}
            </section>
          ) : null}
        </div>
      </div>

      <KybVersionCompareDialog
        open={compareDialogOpen}
        onOpenChange={setCompareDialogOpen}
        copy={copy}
        conflict={conflictState}
        onReloadLatest={handleReloadLatestVersion}
        viewportMode={viewportMode}
      />
    </div>
  )
}

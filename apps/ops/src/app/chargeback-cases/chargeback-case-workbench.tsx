'use client'

import { type FormEvent, useEffect, useId, useRef, useState } from 'react'
import {
  attachChargebackEvidenceItem,
  type ChargebackCaseStatus,
  type ChargebackCasesSnapshot,
  type ChargebackErrorCode,
  type ChargebackEvidenceType,
  type ChargebackFilterParams,
  type ChargebackMessages,
  canRoleMutateChargebackCases,
  confirmPayoutRestrictionReview,
  diagnoseChargebackEvidenceChecklist,
  filterChargebackCases,
  formatMinorCurrencyAmount,
  ingestDisputeWebhookCallback,
  isCaseDeadlinePassed,
  type OpsChargebackViewState,
  type PayoutRestrictionDecision,
  proposePayoutRestrictionReview,
  recordInstitutionAdjudication,
  submitChargebackEvidencePackage,
} from './chargeback-case-model'
import { ChargebackReviewDialog } from './chargeback-review-dialog'
import enCopy from './messages.en.json'
import zhCopy from './messages.zh-CN.json'
import { buildSandboxDuplicateWebhookEvent, createSandboxChargebackSnapshot } from './payment-sandbox-evidence'

export interface ChargebackCaseWorkbenchProps {
  readonly locale: string
  readonly currentStaffId: string
  readonly currentStaffRole: string
  readonly viewState?: OpsChargebackViewState | null
  readonly sandboxMode?: boolean
  readonly initialSnapshot?: ChargebackCasesSnapshot
  readonly initialFilters?: Partial<ChargebackFilterParams>
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly nowProvider?: () => number
}

type LiveAnnouncerKey = keyof ChargebackMessages['liveAnnouncer']

function caseStatusBadgeTone(status: ChargebackCaseStatus): string {
  if (status === 'ADJUDICATED_MERCHANT_WON') return 'bg-ok-soft text-ok'
  if (status === 'ADJUDICATED_MERCHANT_LOST') return 'bg-danger-soft text-danger'
  if (status === 'UNDER_INSTITUTION_REVIEW') return 'bg-info-soft text-info'
  if (status === 'EVIDENCE_READY') return 'bg-brand-soft text-brand'
  return 'bg-warn-soft text-warn'
}

export function ChargebackCaseWorkbench({
  locale,
  currentStaffId,
  currentStaffRole,
  viewState = null,
  sandboxMode = true,
  initialSnapshot,
  initialFilters,
  viewportMode = 'auto',
  nowProvider,
}: ChargebackCaseWorkbenchProps) {
  const copy = locale === 'en' ? enCopy : zhCopy

  const filterHeadingId = useId()
  const keywordInputId = useId()
  const statusSelectId = useId()
  const evidenceTypeSelectId = useId()
  const docRefInputId = useId()
  const evidenceSummaryInputId = useId()
  const payoutDecisionSelectId = useId()
  const capAmountInputId = useId()
  const payoutReasonInputId = useId()
  const reviewCommentInputId = useId()

  const readNow = () => (nowProvider ? nowProvider() : Date.now())

  const [snapshot, setSnapshot] = useState<ChargebackCasesSnapshot>(
    () =>
      initialSnapshot ??
      createSandboxChargebackSnapshot({
        currentRole: currentStaffRole,
        sandboxMode,
        nowMs: readNow(),
      }),
  )

  const [activeFilters, setActiveFilters] = useState<ChargebackFilterParams>(() => ({
    statusFilter: initialFilters?.statusFilter ?? 'ALL',
    keyword: initialFilters?.keyword?.trim() ?? '',
  }))
  const [draftStatus, setDraftStatus] = useState<'ALL' | ChargebackCaseStatus>(() => initialFilters?.statusFilter ?? 'ALL')
  const [draftKeyword, setDraftKeyword] = useState<string>(() => initialFilters?.keyword?.trim() ?? '')

  const [selectedCaseKey, setSelectedCaseKey] = useState<string>(() => snapshot.cases[0]?.safeKey ?? '')
  const [observedNowMs, setObservedNowMs] = useState<number>(() => readNow())

  const [attachType, setAttachType] = useState<ChargebackEvidenceType>('delivery_receipt')
  const [attachDocRef, setAttachDocRef] = useState('')
  const [attachSummary, setAttachSummary] = useState('')

  const [payoutDecision, setPayoutDecision] = useState<PayoutRestrictionDecision>('CONDITIONAL_RESTORE_CAP')
  const [capAmountMajor, setCapAmountMajor] = useState('')
  const [payoutReason, setPayoutReason] = useState('')

  const [reviewDialogOpen, setReviewDialogOpen] = useState(false)
  const [reviewComment, setReviewComment] = useState('')
  const [dialogErrorCode, setDialogErrorCode] = useState<ChargebackErrorCode | null>(null)

  const [activeErrorCode, setActiveErrorCode] = useState<ChargebackErrorCode | null>(null)
  const [liveAnnouncementKey, setLiveAnnouncementKey] = useState<LiveAnnouncerKey | null>(null)
  const duplicateReplaySeqRef = useRef(0)

  const isReadonlyView = viewState === 'forbidden' || !canRoleMutateChargebackCases(currentStaffRole) || !snapshot.canWrite
  const canWrite = !isReadonlyView

  const filteredCases = filterChargebackCases(snapshot.cases, activeFilters)
  const selectedCase = snapshot.cases.find((item) => item.safeKey === selectedCaseKey) ?? filteredCases[0] ?? snapshot.cases[0] ?? null

  const diagnosis = selectedCase ? diagnoseChargebackEvidenceChecklist(selectedCase.evidenceChecklist, copy) : null

  useEffect(() => {
    if (!diagnosis || diagnosis.missingTypes.length === 0) return
    if (!diagnosis.missingTypes.includes(attachType)) {
      const firstMissing = diagnosis.missingTypes[0]
      if (firstMissing) setAttachType(firstMissing)
    }
  }, [diagnosis, attachType])

  if (viewState === 'loading') {
    return (
      <section
        data-chargeback-state="loading"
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

  if (viewState === 'not_connected') {
    return (
      <section
        data-chargeback-state="not_connected"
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

  if (viewState === 'error') {
    return (
      <section
        data-chargeback-state="error"
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-danger bg-surface p-6 shadow-[var(--shadow-card)]"
      >
        <div role="alert" className="space-y-1 rounded-[var(--radius-control)] bg-danger-soft px-4 py-3 text-danger">
          <h2 className="type-h3 font-semibold">{copy.states.errorTitle}</h2>
          <p className="text-xs [overflow-wrap:anywhere]">{copy.states.errorBody}</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            data-chargeback-action="retry"
            onClick={() => {
              setObservedNowMs(readNow())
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

  if (viewState === 'empty' || snapshot.cases.length === 0) {
    return (
      <section
        data-chargeback-state="empty"
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]"
      >
        <h2 className="type-h2 text-ink">{copy.states.emptyTitle}</h2>
        <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.states.emptyBody}</p>
      </section>
    )
  }

  const effectiveNowMs = Math.max(observedNowMs, readNow())
  const isSelectedDeadlinePassed = selectedCase ? isCaseDeadlinePassed(selectedCase, effectiveNowMs) : false
  const isBeforeSubmissionStage = selectedCase !== null && (selectedCase.status === 'EVIDENCE_INCOMPLETE' || selectedCase.status === 'EVIDENCE_READY')

  const showDesktopTable = viewportMode !== 'mobile'
  const showMobileCards = viewportMode !== 'desktop'
  const desktopWrapperClass = viewportMode === 'desktop' ? 'block' : 'hidden md:block'
  const mobileWrapperClass = viewportMode === 'mobile' ? 'block' : 'md:hidden'

  function handleSelectCase(safeKey: string) {
    setSelectedCaseKey(safeKey)
    setActiveErrorCode(null)
    setDialogErrorCode(null)
    setObservedNowMs(readNow())
  }

  function handleApplyFilter() {
    setActiveFilters({
      statusFilter: draftStatus,
      keyword: draftKeyword.trim(),
    })
    setLiveAnnouncementKey('filterUpdated')
  }

  function handleResetFilter() {
    setDraftStatus('ALL')
    setDraftKeyword('')
    setActiveFilters({ statusFilter: 'ALL', keyword: '' })
    setLiveAnnouncementKey('filterUpdated')
  }

  function handleAttachEvidence(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!selectedCase || !canWrite) return
    const nowMs = readNow()
    setObservedNowMs(nowMs)

    const res = attachChargebackEvidenceItem(snapshot, {
      caseSafeKey: selectedCase.safeKey,
      evidenceType: attachType,
      documentRef: attachDocRef,
      summary: attachSummary,
      actorStaffId: currentStaffId,
      actorRole: currentStaffRole,
      nowMs,
    })

    if (!res.ok) {
      setActiveErrorCode(res.errorCode)
      return
    }

    setSnapshot(res.snapshot)
    setAttachDocRef('')
    setAttachSummary('')
    setActiveErrorCode(null)
    setLiveAnnouncementKey('evidenceAttached')
  }

  function handleSubmitEvidencePackage() {
    if (!selectedCase || !canWrite) return
    const nowMs = readNow()
    setObservedNowMs(nowMs)

    const res = submitChargebackEvidencePackage(snapshot, {
      caseSafeKey: selectedCase.safeKey,
      actorStaffId: currentStaffId,
      actorRole: currentStaffRole,
      nowMs,
    })

    if (!res.ok) {
      setActiveErrorCode(res.errorCode)
      return
    }

    setSnapshot(res.snapshot)
    setActiveErrorCode(null)
    setLiveAnnouncementKey('evidenceSubmitted')
  }

  function handleAdjudicate(outcome: 'MERCHANT_WON' | 'MERCHANT_LOST') {
    if (!selectedCase || !canWrite) return
    const nowMs = readNow()
    setObservedNowMs(nowMs)

    const res = recordInstitutionAdjudication(snapshot, {
      caseSafeKey: selectedCase.safeKey,
      outcome,
      actorStaffId: currentStaffId,
      actorRole: currentStaffRole,
      nowMs,
    })

    if (!res.ok) {
      setActiveErrorCode(res.errorCode)
      return
    }

    setSnapshot(res.snapshot)
    setActiveErrorCode(null)
    setLiveAnnouncementKey('adjudicationRecorded')
  }

  function handleReplayDuplicateCallback() {
    if (!selectedCase || !canWrite) return
    const nowMs = readNow()
    setObservedNowMs(nowMs)
    duplicateReplaySeqRef.current += 1

    const eventPayload = buildSandboxDuplicateWebhookEvent(selectedCase, duplicateReplaySeqRef.current, nowMs)
    const res = ingestDisputeWebhookCallback(snapshot, {
      ...eventPayload,
      actorRole: currentStaffRole,
    })

    if (!res.ok) {
      setActiveErrorCode(res.errorCode)
      return
    }

    setSnapshot(res.snapshot)
    setActiveErrorCode(null)
    setLiveAnnouncementKey('callbackDeduplicated')
  }

  function handleProposePayoutRestriction(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!selectedCase || !canWrite) return
    const nowMs = readNow()
    setObservedNowMs(nowMs)

    const res = proposePayoutRestrictionReview(snapshot, {
      caseSafeKey: selectedCase.safeKey,
      decision: payoutDecision,
      capAmountMajor: payoutDecision === 'CONDITIONAL_RESTORE_CAP' ? capAmountMajor : undefined,
      reason: payoutReason,
      initiatorStaffId: currentStaffId,
      actorRole: currentStaffRole,
      nowMs,
    })

    if (!res.ok) {
      setActiveErrorCode(res.errorCode)
      return
    }

    setSnapshot(res.snapshot)
    setCapAmountMajor('')
    setPayoutReason('')
    setActiveErrorCode(null)
    setLiveAnnouncementKey('payoutProposed')
  }

  function handleConfirmPayoutReview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!selectedCase || !canWrite) return
    const nowMs = readNow()
    setObservedNowMs(nowMs)

    const res = confirmPayoutRestrictionReview(snapshot, {
      caseSafeKey: selectedCase.safeKey,
      reviewerStaffId: currentStaffId,
      reviewerRole: currentStaffRole,
      reviewComment,
      nowMs,
    })

    if (!res.ok) {
      setDialogErrorCode(res.errorCode)
      return
    }

    setSnapshot(res.snapshot)
    setReviewComment('')
    setDialogErrorCode(null)
    setReviewDialogOpen(false)
    setActiveErrorCode(null)
    setLiveAnnouncementKey('payoutConfirmed')
  }

  return (
    <div data-chargeback-workbench="" className="min-w-0 space-y-6">
      <output aria-live="polite" className="sr-only">
        {liveAnnouncementKey ? copy.liveAnnouncer[liveAnnouncementKey] : ''}
      </output>

      <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.page.subtitle}</p>

      {snapshot.sandboxMode ? (
        <section
          data-chargeback-sandbox-banner="true"
          className="min-w-0 rounded-[var(--radius-card)] border border-info bg-info-soft p-4 text-ink shadow-[var(--shadow-card)]"
        >
          <div className="flex flex-wrap items-center gap-2">
            <span
              data-sandbox-badge="true"
              className="inline-flex items-center rounded-[var(--radius-pill)] border border-info bg-surface px-2.5 py-0.5 text-xs font-semibold text-info"
            >
              {copy.sandbox.badge}
            </span>
            <h2 className="type-h3 font-semibold text-ink">{copy.sandbox.bannerTitle}</h2>
          </div>
          <p className="mt-1 text-xs text-ink-muted [overflow-wrap:anywhere]">{copy.sandbox.bannerBody}</p>
        </section>
      ) : null}

      {isReadonlyView ? (
        <section
          data-chargeback-readonly-banner="true"
          role="status"
          className="min-w-0 rounded-[var(--radius-card)] border border-warn bg-warn-soft p-4 text-ink shadow-[var(--shadow-card)]"
        >
          <h2 className="type-h3 font-semibold text-warn">{copy.states.readonlyBannerTitle}</h2>
          <p className="mt-1 text-xs text-ink [overflow-wrap:anywhere]">{copy.states.readonlyBannerBody}</p>
        </section>
      ) : null}

      {activeErrorCode ? (
        <div
          role="alert"
          data-chargeback-error-code={activeErrorCode}
          className="rounded-[var(--radius-control)] border border-danger bg-danger-soft px-4 py-3 text-xs font-medium text-danger [overflow-wrap:anywhere]"
        >
          {copy.errors[activeErrorCode]}
        </div>
      ) : null}

      <section
        aria-labelledby={filterHeadingId}
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id={filterHeadingId} className="type-h3 font-semibold text-ink">
            {copy.filters.heading}
          </h2>
          <span
            data-chargeback-total-cases=""
            data-count={String(snapshot.cases.length)}
            className="inline-flex items-center rounded-[var(--radius-pill)] bg-surface-muted px-3 py-1 text-xs font-medium text-ink-muted tabular-nums"
          >
            {copy.filters.totalCasesPrefix}
            {snapshot.cases.length}
          </span>
        </div>

        <div className="grid min-w-0 gap-3 md:grid-cols-[1fr_240px_auto]">
          <div className="min-w-0 space-y-1">
            <label htmlFor={keywordInputId} className="block text-xs font-medium text-ink-muted">
              {copy.filters.keywordLabel}
            </label>
            <input
              id={keywordInputId}
              type="text"
              value={draftKeyword}
              onChange={(e) => setDraftKeyword(e.target.value)}
              placeholder={copy.filters.keywordPlaceholder}
              className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
            />
          </div>

          <div className="min-w-0 space-y-1">
            <label htmlFor={statusSelectId} className="block text-xs font-medium text-ink-muted">
              {copy.filters.statusLabel}
            </label>
            <select
              id={statusSelectId}
              value={draftStatus}
              onChange={(e) => setDraftStatus(e.target.value as 'ALL' | ChargebackCaseStatus)}
              className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
            >
              <option value="ALL">{copy.filters.allStatusesOption}</option>
              <option value="EVIDENCE_INCOMPLETE">{copy.caseStatuses.EVIDENCE_INCOMPLETE}</option>
              <option value="EVIDENCE_READY">{copy.caseStatuses.EVIDENCE_READY}</option>
              <option value="UNDER_INSTITUTION_REVIEW">{copy.caseStatuses.UNDER_INSTITUTION_REVIEW}</option>
              <option value="ADJUDICATED_MERCHANT_WON">{copy.caseStatuses.ADJUDICATED_MERCHANT_WON}</option>
              <option value="ADJUDICATED_MERCHANT_LOST">{copy.caseStatuses.ADJUDICATED_MERCHANT_LOST}</option>
            </select>
          </div>

          <div className="flex flex-wrap items-end gap-2">
            <button
              type="button"
              data-chargeback-filter-apply=""
              onClick={handleApplyFilter}
              className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {copy.filters.applyButton}
            </button>
            <button
              type="button"
              data-chargeback-filter-reset=""
              onClick={handleResetFilter}
              className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm font-medium text-ink-muted hover:bg-surface-hover"
            >
              {copy.filters.resetButton}
            </button>
          </div>
        </div>

        {showDesktopTable ? (
          <div className={`${desktopWrapperClass} overflow-x-auto rounded-[var(--radius-control)] border border-line`}>
            <table data-chargeback-cases-table="true" className="w-full min-w-full border-collapse text-left text-sm">
              <caption className="border-b border-line bg-surface-muted px-4 py-2.5 text-left text-xs font-medium text-ink-muted">{copy.table.caption}</caption>
              <thead className="border-b border-line bg-surface-muted text-xs font-medium text-ink-muted">
                <tr>
                  <th scope="col" className="px-4 py-3">
                    {copy.table.cols.caseRef}
                  </th>
                  <th scope="col" className="px-4 py-3">
                    {copy.table.cols.tenant}
                  </th>
                  <th scope="col" className="px-4 py-3">
                    {copy.table.cols.amount}
                  </th>
                  <th scope="col" className="px-4 py-3">
                    {copy.table.cols.evidenceSummary}
                  </th>
                  <th scope="col" className="px-4 py-3">
                    {copy.table.cols.deadline}
                  </th>
                  <th scope="col" className="px-4 py-3">
                    {copy.table.cols.lifecycle}
                  </th>
                  <th scope="col" className="px-4 py-3">
                    {copy.table.cols.actions}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {filteredCases.map((row) => {
                  const rowDiag = diagnoseChargebackEvidenceChecklist(row.evidenceChecklist, copy)
                  const isCurrent = selectedCase?.safeKey === row.safeKey
                  return (
                    <tr key={row.safeKey} data-chargeback-row={row.safeKey} className={isCurrent ? 'bg-surface-muted' : 'bg-surface'}>
                      <td className="px-4 py-3 align-top">
                        <div className="font-medium text-ink">{row.shortRef}</div>
                        <div className="text-xs text-ink-muted [overflow-wrap:anywhere]">{row.disputeId}</div>
                      </td>
                      <td className="px-4 py-3 align-top">
                        <div className="font-medium text-ink [overflow-wrap:anywhere]">{row.tenantName}</div>
                        <div className="text-xs text-ink-muted">{row.tenantShortRef}</div>
                      </td>
                      <td className="px-4 py-3 align-top font-medium text-ink tabular-nums">{formatMinorCurrencyAmount(row.amountMinor, row.currency)}</td>
                      <td className="px-4 py-3 align-top">
                        <span
                          className={`inline-flex rounded-[var(--radius-pill)] px-2.5 py-0.5 text-xs font-medium ${rowDiag.allReady ? 'bg-ok-soft text-ok' : 'bg-warn-soft text-warn'}`}
                        >
                          {rowDiag.diagnosisText}
                        </span>
                      </td>
                      <td className="px-4 py-3 align-top text-xs text-ink-muted tabular-nums">{row.evidenceDeadlineUtc8}</td>
                      <td className="px-4 py-3 align-top">
                        <div className="space-y-1">
                          <span className={`inline-flex rounded-[var(--radius-pill)] px-2.5 py-0.5 text-xs font-medium ${caseStatusBadgeTone(row.status)}`}>
                            {copy.caseStatuses[row.status]}
                          </span>
                          <div className="text-xs text-ink-muted">
                            {copy.table.dedupCountPrefix}
                            {row.deduplicatedCallbackCount}
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3 align-top">
                        <button
                          type="button"
                          data-select-case={row.safeKey}
                          aria-pressed={isCurrent}
                          onClick={() => handleSelectCase(row.safeKey)}
                          className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-xs font-medium text-ink hover:bg-surface-hover"
                        >
                          {isCurrent ? copy.table.selectedButton : copy.table.inspectButton}
                        </button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        ) : null}

        {showMobileCards ? (
          <div data-chargeback-cases-mobile="true" className={`${mobileWrapperClass} min-w-0 space-y-3`}>
            {filteredCases.map((row) => {
              const rowDiag = diagnoseChargebackEvidenceChecklist(row.evidenceChecklist, copy)
              const isCurrent = selectedCase?.safeKey === row.safeKey
              return (
                <article key={row.safeKey} className="min-w-0 space-y-2 rounded-[var(--radius-control)] border border-line bg-surface p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-ink">{row.shortRef}</span>
                    <span className="font-semibold text-ink tabular-nums">{formatMinorCurrencyAmount(row.amountMinor, row.currency)}</span>
                  </div>
                  <p className="text-xs text-ink-muted [overflow-wrap:anywhere]">
                    {row.tenantName} / {row.disputeId}
                  </p>
                  <p className="text-xs font-medium text-warn [overflow-wrap:anywhere]">{rowDiag.diagnosisText}</p>
                  <p className="text-xs text-ink-muted tabular-nums">{row.evidenceDeadlineUtc8}</p>
                  <button
                    type="button"
                    data-select-case={row.safeKey}
                    aria-pressed={isCurrent}
                    onClick={() => handleSelectCase(row.safeKey)}
                    className="ui-interactive ui-press-outline inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-xs font-medium text-ink hover:bg-surface-hover"
                  >
                    {isCurrent ? copy.table.selectedButton : copy.table.inspectButton}
                  </button>
                </article>
              )
            })}
          </div>
        ) : null}
      </section>

      {selectedCase && diagnosis ? (
        <div data-chargeback-selected-case={selectedCase.safeKey} className="grid min-w-0 gap-6 lg:grid-cols-2">
          <section className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 space-y-1">
                <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">{copy.evidence.sectionTitle}</h2>
                <p className="text-xs text-ink-muted [overflow-wrap:anywhere]">{copy.evidence.sectionSubtitle}</p>
              </div>
              <span
                data-chargeback-case-status={selectedCase.status}
                className={`inline-flex rounded-[var(--radius-pill)] px-3 py-1 text-xs font-semibold ${caseStatusBadgeTone(selectedCase.status)}`}
              >
                {copy.caseStatuses[selectedCase.status]}
              </span>
            </div>

            <div
              data-evidence-diagnosis="true"
              className={`rounded-[var(--radius-control)] border px-4 py-3 text-sm font-medium ${diagnosis.allReady ? 'border-ok bg-ok-soft text-ok' : 'border-warn bg-warn-soft text-warn'}`}
            >
              {diagnosis.diagnosisText}
            </div>

            {isBeforeSubmissionStage && isSelectedDeadlinePassed ? (
              <div
                data-deadline-sealed-banner="true"
                role="status"
                className="space-y-1 rounded-[var(--radius-control)] border border-danger bg-danger-soft px-4 py-3 text-danger"
              >
                <p className="text-sm font-semibold">{copy.evidence.deadlineSealedTitle}</p>
                <p className="text-xs [overflow-wrap:anywhere]">{copy.evidence.deadlineSealedBody}</p>
              </div>
            ) : null}

            <ul className="min-w-0 space-y-3">
              {diagnosis.items.map((item) => (
                <li
                  key={item.evidenceType}
                  data-evidence-item={item.evidenceType}
                  className="min-w-0 space-y-1 rounded-[var(--radius-control)] border border-line bg-surface-muted p-3.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-ink">{copy.evidence.itemTitles[item.evidenceType]}</span>
                    <span
                      data-evidence-status={item.status}
                      className={`inline-flex rounded-[var(--radius-pill)] px-2.5 py-0.5 text-xs font-semibold ${item.isReady ? 'bg-ok-soft text-ok' : 'bg-warn-soft text-warn'}`}
                    >
                      {copy.evidence.statusLabels[item.status]}
                    </span>
                  </div>
                  {item.isReady && item.documentRef ? (
                    <p className="text-xs text-ink-muted [overflow-wrap:anywhere]">
                      {copy.evidence.docRefPrefix}
                      {item.documentRef} - {item.summary}
                    </p>
                  ) : (
                    <p className="text-xs text-ink-muted">{copy.evidence.noDocumentYet}</p>
                  )}
                </li>
              ))}
            </ul>

            {canWrite && isBeforeSubmissionStage && !isSelectedDeadlinePassed && !diagnosis.allReady ? (
              <form
                data-chargeback-write-form="attach-evidence"
                onSubmit={handleAttachEvidence}
                className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-line p-4"
              >
                <h3 className="type-h3 font-semibold text-ink">{copy.evidence.attachHeading}</h3>

                <div className="space-y-1">
                  <label htmlFor={evidenceTypeSelectId} className="block text-xs font-medium text-ink-muted">
                    {copy.evidence.evidenceTypeLabel}
                  </label>
                  <select
                    id={evidenceTypeSelectId}
                    name="evidenceType"
                    value={attachType}
                    onChange={(e) => setAttachType(e.target.value as ChargebackEvidenceType)}
                    className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
                  >
                    {diagnosis.missingTypes.map((missingType) => (
                      <option key={missingType} value={missingType}>
                        {copy.evidence.itemTitles[missingType]}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <label htmlFor={docRefInputId} className="block text-xs font-medium text-ink-muted">
                    {copy.evidence.documentRefLabel}
                  </label>
                  <input
                    id={docRefInputId}
                    type="text"
                    name="documentRef"
                    value={attachDocRef}
                    onChange={(e) => setAttachDocRef(e.target.value)}
                    placeholder={copy.evidence.documentRefPlaceholder}
                    className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
                  />
                </div>

                <div className="space-y-1">
                  <label htmlFor={evidenceSummaryInputId} className="block text-xs font-medium text-ink-muted">
                    {copy.evidence.summaryLabel}
                  </label>
                  <textarea
                    id={evidenceSummaryInputId}
                    name="evidenceSummary"
                    rows={2}
                    value={attachSummary}
                    onChange={(e) => setAttachSummary(e.target.value)}
                    placeholder={copy.evidence.summaryPlaceholder}
                    className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
                  />
                </div>

                <button
                  type="submit"
                  data-chargeback-write-action="attach-evidence"
                  className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-ink hover:bg-surface-hover"
                >
                  {copy.evidence.attachButton}
                </button>
              </form>
            ) : null}

            {canWrite && isBeforeSubmissionStage ? (
              <div>
                <button
                  type="button"
                  data-chargeback-write-action="submit-evidence"
                  disabled={isSelectedDeadlinePassed || !diagnosis.allReady}
                  onClick={handleSubmitEvidencePackage}
                  className="ui-interactive ui-press-primary inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 py-2 text-sm font-medium text-on-brand hover:bg-brand-strong disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {copy.evidence.submitPackageButton}
                </button>
              </div>
            ) : null}

            {canWrite && selectedCase.status === 'UNDER_INSTITUTION_REVIEW' ? (
              <div className="space-y-2 rounded-[var(--radius-control)] border border-line p-4">
                <h3 className="type-h3 font-semibold text-ink">{copy.evidence.adjudicationHeading}</h3>
                <div className="flex flex-wrap gap-3">
                  <button
                    type="button"
                    data-chargeback-write-action="adjudicate-won"
                    onClick={() => handleAdjudicate('MERCHANT_WON')}
                    className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-ok bg-ok-soft px-4 py-2 text-sm font-medium text-ok"
                  >
                    {copy.evidence.adjudicateWonButton}
                  </button>
                  <button
                    type="button"
                    data-chargeback-write-action="adjudicate-lost"
                    onClick={() => handleAdjudicate('MERCHANT_LOST')}
                    className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-danger bg-danger-soft px-4 py-2 text-sm font-medium text-danger"
                  >
                    {copy.evidence.adjudicateLostButton}
                  </button>
                </div>
              </div>
            ) : null}
          </section>

          <div className="min-w-0 space-y-6">
            <section className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
              <div className="space-y-1">
                <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">{copy.payout.sectionTitle}</h2>
                <p className="text-xs text-ink-muted [overflow-wrap:anywhere]">{copy.payout.sectionSubtitle}</p>
              </div>

              <div className="rounded-[var(--radius-control)] border border-line bg-surface-muted p-3.5 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-ink-muted">{copy.payout.currentStatusLabel}</span>
                  <span
                    data-payout-restriction-status={selectedCase.payoutRestrictionStatus}
                    className={`inline-flex rounded-[var(--radius-pill)] px-2.5 py-0.5 text-xs font-semibold ${
                      selectedCase.payoutRestrictionStatus === 'CONDITIONALLY_RESTORED' ? 'bg-ok-soft text-ok' : 'bg-danger-soft text-danger'
                    }`}
                  >
                    {copy.payout.statuses[selectedCase.payoutRestrictionStatus]}
                  </span>
                </div>
                {selectedCase.payoutRestrictionStatus === 'CONDITIONALLY_RESTORED' && selectedCase.restoredDailyCapMinor !== null ? (
                  <p className="mt-1 text-xs font-medium text-ink tabular-nums">
                    {copy.payout.dailyCapPrefix}
                    {formatMinorCurrencyAmount(selectedCase.restoredDailyCapMinor, selectedCase.currency)}
                  </p>
                ) : null}
              </div>

              {selectedCase.pendingPayoutReview ? (
                <div data-pending-payout-review="true" className="space-y-2 rounded-[var(--radius-control)] border border-brand bg-brand-soft p-4">
                  <h3 className="type-h3 font-semibold text-ink">{copy.payout.pendingTitle}</h3>
                  <p className="text-xs text-ink-muted">
                    {copy.payout.initiatorPrefix}
                    {selectedCase.pendingPayoutReview.initiatorShortRef} / {copy.payout.requestedAtPrefix}
                    {selectedCase.pendingPayoutReview.requestedAtUtc8}
                  </p>
                  <p className="text-xs font-medium text-ink">
                    {copy.payout.decisions[selectedCase.pendingPayoutReview.decision]}
                    {selectedCase.pendingPayoutReview.capAmountMinor !== null
                      ? ` (${copy.payout.proposedCapPrefix}${formatMinorCurrencyAmount(selectedCase.pendingPayoutReview.capAmountMinor, selectedCase.currency)})`
                      : ''}
                  </p>
                  <p className="text-xs text-ink-muted [overflow-wrap:anywhere]">{selectedCase.pendingPayoutReview.reason}</p>
                  {canWrite ? (
                    <button
                      type="button"
                      data-chargeback-write-action="open-payout-review-dialog"
                      onClick={(e) => {
                        e.currentTarget.focus()
                        setDialogErrorCode(null)
                        setReviewDialogOpen(true)
                      }}
                      className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 py-2 text-xs font-medium text-on-brand hover:bg-brand-strong"
                    >
                      {copy.payout.openReviewDialogButton}
                    </button>
                  ) : null}
                </div>
              ) : null}

              {canWrite ? (
                <form
                  data-chargeback-write-form="propose-payout-restriction"
                  onSubmit={handleProposePayoutRestriction}
                  className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-line p-4"
                >
                  <h3 className="type-h3 font-semibold text-ink">{copy.payout.formHeading}</h3>

                  <div className="space-y-1">
                    <label htmlFor={payoutDecisionSelectId} className="block text-xs font-medium text-ink-muted">
                      {copy.payout.decisionLabel}
                    </label>
                    <select
                      id={payoutDecisionSelectId}
                      name="payoutDecision"
                      value={payoutDecision}
                      onChange={(e) => setPayoutDecision(e.target.value as PayoutRestrictionDecision)}
                      className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
                    >
                      <option value="MAINTAIN_RESTRICTION">{copy.payout.decisions.MAINTAIN_RESTRICTION}</option>
                      <option value="CONDITIONAL_RESTORE_CAP">{copy.payout.decisions.CONDITIONAL_RESTORE_CAP}</option>
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label htmlFor={capAmountInputId} className="block text-xs font-medium text-ink-muted">
                      {copy.payout.capAmountLabel}
                    </label>
                    <input
                      id={capAmountInputId}
                      type="text"
                      name="capAmountMajor"
                      inputMode="decimal"
                      disabled={payoutDecision !== 'CONDITIONAL_RESTORE_CAP'}
                      value={capAmountMajor}
                      onChange={(e) => setCapAmountMajor(e.target.value)}
                      placeholder={copy.payout.capAmountPlaceholder}
                      className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink disabled:opacity-45"
                    />
                  </div>

                  <div className="space-y-1">
                    <label htmlFor={payoutReasonInputId} className="block text-xs font-medium text-ink-muted">
                      {copy.payout.reasonLabel}
                    </label>
                    <textarea
                      id={payoutReasonInputId}
                      name="payoutReason"
                      rows={2}
                      value={payoutReason}
                      onChange={(e) => setPayoutReason(e.target.value)}
                      placeholder={copy.payout.reasonPlaceholder}
                      className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
                    />
                  </div>

                  <button
                    type="submit"
                    data-chargeback-write-action="propose-payout-restriction"
                    className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-ink hover:bg-surface-hover"
                  >
                    {copy.payout.proposeButton}
                  </button>
                </form>
              ) : null}
            </section>

            <section className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 space-y-1">
                  <h2 className="type-h3 font-semibold text-ink">{copy.callbacks.sectionTitle}</h2>
                  <p className="text-xs text-ink-muted [overflow-wrap:anywhere]">{copy.callbacks.sectionSubtitle}</p>
                </div>
                <span
                  data-chargeback-dedup-count={String(selectedCase.deduplicatedCallbackCount)}
                  className="inline-flex rounded-[var(--radius-pill)] bg-surface-muted px-3 py-1 text-xs font-semibold text-ink tabular-nums"
                >
                  {copy.table.dedupCountPrefix}
                  {selectedCase.deduplicatedCallbackCount}
                </span>
              </div>

              {canWrite ? (
                <button
                  type="button"
                  data-chargeback-write-action="replay-duplicate-callback"
                  onClick={handleReplayDuplicateCallback}
                  className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 py-2 text-xs font-medium text-ink hover:bg-surface-hover"
                >
                  {copy.callbacks.replayDuplicateButton}
                </button>
              ) : null}

              <ul data-chargeback-callback-timeline="true" className="min-w-0 space-y-2">
                {selectedCase.callbackTimeline.map((cb) => (
                  <li key={cb.callbackRef} className="rounded-[var(--radius-control)] border border-line bg-surface-muted px-3 py-2 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-ink">{copy.callbacks.kinds[cb.kind]}</span>
                      <span className="text-ink-muted tabular-nums">{cb.receivedAtUtc8}</span>
                    </div>
                    <p className="mt-0.5 text-ink-muted [overflow-wrap:anywhere]">
                      {cb.callbackRef} / {cb.externalEventId}
                    </p>
                  </li>
                ))}
              </ul>
            </section>
          </div>
        </div>
      ) : null}

      <section className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
        <h2 className="type-h2 text-ink">{copy.receipts.sectionTitle}</h2>
        {snapshot.receipts.length === 0 ? (
          <p className="text-xs text-ink-muted">{copy.receipts.emptyText}</p>
        ) : (
          <div className="grid min-w-0 gap-3 md:grid-cols-2">
            {snapshot.receipts.map((receipt) => (
              <article
                key={receipt.receiptRef}
                data-chargeback-receipt-card={receipt.receiptRef}
                className="min-w-0 space-y-2 rounded-[var(--radius-control)] border border-line bg-surface-muted p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-ink">{copy.receipts.kinds[receipt.receiptKind]}</span>
                  {receipt.sandboxMode ? (
                    <span
                      data-sandbox-badge="true"
                      className="inline-flex items-center rounded-[var(--radius-pill)] border border-info bg-info-soft px-2.5 py-0.5 text-xs font-semibold text-info"
                    >
                      {copy.sandbox.badge}
                    </span>
                  ) : null}
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-medium text-ink">{receipt.tenantName}</span>
                  <span className="font-semibold text-ink tabular-nums">{receipt.amountDisplay}</span>
                </div>
                <p className="text-xs text-ink-muted [overflow-wrap:anywhere]">
                  {copy.receipts.disputePrefix}
                  {receipt.disputeId} / {copy.receipts.auditPrefix}
                  {receipt.auditRef}
                </p>
                <p className="text-xs text-ink-muted tabular-nums">
                  {copy.receipts.operatorPrefix}
                  {receipt.operatorShortRef}
                  {receipt.reviewerShortRef ? ` -> ${receipt.reviewerShortRef}` : ''} / {receipt.createdAtUtc8}
                </p>
              </article>
            ))}
          </div>
        )}
      </section>

      {canWrite ? (
        <ChargebackReviewDialog
          id="chargeback-payout-review-dialog"
          open={reviewDialogOpen}
          onOpenChange={(nextOpen) => {
            setReviewDialogOpen(nextOpen)
            if (!nextOpen) setDialogErrorCode(null)
          }}
          title={copy.payout.dialog.title}
          description={copy.payout.dialog.description}
          closeLabel={copy.payout.dialog.closeLabel}
          viewportMode={viewportMode}
        >
          <form data-chargeback-write-form="confirm-payout-review" onSubmit={handleConfirmPayoutReview} className="min-w-0 space-y-4">
            {dialogErrorCode ? (
              <div
                role="alert"
                data-chargeback-error-code={dialogErrorCode}
                className="rounded-[var(--radius-control)] border border-danger bg-danger-soft px-3 py-2.5 text-xs font-medium text-danger [overflow-wrap:anywhere]"
              >
                {copy.errors[dialogErrorCode]}
              </div>
            ) : null}

            <div className="space-y-1">
              <label htmlFor={reviewCommentInputId} className="block text-xs font-medium text-ink-muted">
                {copy.payout.dialog.commentLabel}
              </label>
              <textarea
                id={reviewCommentInputId}
                name="reviewComment"
                rows={3}
                aria-invalid={dialogErrorCode !== null ? 'true' : undefined}
                value={reviewComment}
                onChange={(e) => setReviewComment(e.target.value)}
                placeholder={copy.payout.dialog.commentPlaceholder}
                className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
              />
            </div>

            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={() => setReviewDialogOpen(false)}
                className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface px-4 py-2 text-sm font-medium text-ink hover:bg-surface-hover"
              >
                {copy.payout.dialog.cancelButton}
              </button>
              <button
                type="submit"
                data-chargeback-write-action="confirm-payout-review"
                className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 py-2 text-sm font-medium text-on-brand hover:bg-brand-strong"
              >
                {copy.payout.dialog.confirmButton}
              </button>
            </div>
          </form>
        </ChargebackReviewDialog>
      ) : null}
    </div>
  )
}

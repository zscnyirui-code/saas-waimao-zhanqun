'use client'

import { type FormEvent, useEffect, useId, useRef, useState } from 'react'
import { ReviewGate } from '../review-gate/review-gate'
import type { ReviewGateRecord } from '../review-gate/review-gate-model'
import { type BadgeTone, PolicyNotice, StatusBadge } from '../workbench/primitives'
import {
  type AuthorityVerifyErrorCode,
  attachLegalReviewGateSubmission,
  type CounterNoticeErrorCode,
  computeStatutorySlaCountdown,
  createDefaultLegalRequests,
  evaluateLegalGateEligibility,
  finalizeLegalActionFromReviewGate,
  formatLegalUtc8DateTime,
  formatSafeStaffLabel,
  isOfficialAuthorityOrder,
  type LegalActionDisposition,
  type LegalCaseStatus,
  type LegalRequestRecord,
  redactRestrictedEvidence,
  registerCounterNotice,
  type StatutorySlaUrgency,
  scrubRawUuids,
  unsealRestrictedEvidence,
  type VaultAccessState,
  type VaultUnsealErrorCode,
  verifyOfficialAuthoritySource,
} from './legal-compliance-model'
import enCopy from './messages.en.json'
import zhCopy from './messages.zh-CN.json'

export interface LegalTakedownEvidencePanelProps {
  readonly locale: string
  readonly currentStaffId?: string
  readonly currentStaffRole?: string
  readonly currentStaffDisplayName?: string
  readonly initialCases?: readonly LegalRequestRecord[]
  readonly selectedCaseId?: string
  readonly expectedTotpCode?: string
  readonly nowProvider?: () => number
}

type SourceFilter = 'ALL' | 'IP_ONLY' | 'OFFICIAL_ONLY'

const DEFAULT_STAFF_ID = 'ops-legal-seat-0100'
const DEFAULT_STAFF_ROLE = 'OPS_RISK'

const CASE_STATUS_TONE: Record<LegalCaseStatus, BadgeTone> = {
  INTAKE_REVIEW: 'warn',
  AUTHORITY_REJECTED: 'danger',
  PENDING_DUAL_REVIEW: 'warn',
  TAKEDOWN_EXECUTED: 'ok',
  LEGAL_HOLD_ACTIVE: 'danger',
  COUNTER_NOTICE_PENDING: 'info',
}

const SLA_TONE: Record<StatutorySlaUrgency, BadgeTone> = {
  NORMAL: 'info',
  DUE_SOON: 'warn',
  OVERDUE: 'danger',
}

export function LegalTakedownEvidencePanel({
  locale,
  currentStaffId = DEFAULT_STAFF_ID,
  currentStaffRole = DEFAULT_STAFF_ROLE,
  currentStaffDisplayName,
  initialCases,
  selectedCaseId,
  expectedTotpCode,
  nowProvider,
}: LegalTakedownEvidencePanelProps) {
  const isEn = locale === 'en'
  const copy = isEn ? enCopy : zhCopy
  const getNowMs = () => (nowProvider ? nowProvider() : Date.now())

  const [cases, setCases] = useState<readonly LegalRequestRecord[]>(() => initialCases ?? createDefaultLegalRequests())
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>('ALL')
  const [activeCaseId, setActiveCaseId] = useState<string>(() => selectedCaseId ?? (initialCases ?? createDefaultLegalRequests())[0]?.caseId ?? '')
  const [vaultByCaseId, setVaultByCaseId] = useState<Readonly<Record<string, VaultAccessState | undefined>>>({})
  const [vaultReasonInput, setVaultReasonInput] = useState<string>('')
  const [vaultError, setVaultError] = useState<VaultUnsealErrorCode | null>(null)

  const [verifyNoteInput, setVerifyNoteInput] = useState<string>('')
  const [verifyError, setVerifyError] = useState<AuthorityVerifyErrorCode | null>(null)

  const [selectedDisposition, setSelectedDisposition] = useState<LegalActionDisposition>('EXECUTE_TAKEDOWN')

  const [parentNoticeRefInput, setParentNoticeRefInput] = useState<string>('')
  const [respondentStatementInput, setRespondentStatementInput] = useState<string>('')
  const [jurisdictionConsent, setJurisdictionConsent] = useState<boolean>(false)
  const [counterError, setCounterError] = useState<CounterNoticeErrorCode | null>(null)

  const panelHeadingId = useId()
  const filterSelectId = useId()
  const queueCaptionId = useId()
  const vaultReasonId = useId()
  const vaultErrorId = useId()
  const verifyNoteId = useId()
  const verifyErrorId = useId()
  const parentRefId = useId()
  const statementId = useId()
  const consentId = useId()
  const counterErrorId = useId()

  const vaultReasonRef = useRef<HTMLInputElement>(null)
  const verifyNoteRef = useRef<HTMLInputElement>(null)
  const parentRefInputRef = useRef<HTMLInputElement>(null)
  const statementInputRef = useRef<HTMLTextAreaElement>(null)
  const consentInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!initialCases || initialCases.length === 0) return
    setCases((prev) => {
      const existingIds = new Set(prev.map((c) => c.caseId))
      const additions = initialCases.filter((c) => !existingIds.has(c.caseId))
      return additions.length > 0 ? [...prev, ...additions] : prev
    })
  }, [initialCases])

  // 员工身份或角色切换时自动重封受限证据视图并清空未提交的启封理由，防止跨席位残留
  useEffect(() => {
    void currentStaffId
    void currentStaffRole
    setVaultByCaseId({})
    setVaultReasonInput('')
    setVaultError(null)
  }, [currentStaffId, currentStaffRole])

  const filteredCases = cases.filter((item) => {
    if (sourceFilter === 'IP_ONLY') return !isOfficialAuthorityOrder(item.category)
    if (sourceFilter === 'OFFICIAL_ONLY') return isOfficialAuthorityOrder(item.category)
    return true
  })

  const activeCase = filteredCases.find((item) => item.caseId === activeCaseId) ?? filteredCases[0] ?? cases[0]
  const nowMs = getNowMs()

  const selectCase = (nextCase: LegalRequestRecord) => {
    setActiveCaseId(nextCase.caseId)
    setVaultError(null)
    setVaultReasonInput('')
    setVerifyError(null)
    setVerifyNoteInput('')
    setCounterError(null)
    setParentNoticeRefInput('')
    setRespondentStatementInput('')
    setJurisdictionConsent(false)
    setSelectedDisposition(nextCase.pendingDisposition ?? (isOfficialAuthorityOrder(nextCase.category) ? 'PLACE_LEGAL_HOLD' : 'EXECUTE_TAKEDOWN'))
  }

  const updateCaseRecord = (caseId: string, updater: (current: LegalRequestRecord) => LegalRequestRecord) => {
    setCases((prev) => prev.map((item) => (item.caseId === caseId ? updater(item) : item)))
  }

  const handleUnsealSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!activeCase) return
    const result = unsealRestrictedEvidence({
      record: activeCase,
      actorStaffId: currentStaffId,
      actorRole: currentStaffRole,
      reason: vaultReasonInput,
      locale,
      nowMs: getNowMs(),
    })
    if (!result.ok) {
      setVaultError(result.errorCode)
      if (result.errorCode === 'vault_reason_too_short') {
        vaultReasonRef.current?.focus()
      }
      return
    }
    setVaultError(null)
    setVaultReasonInput('')
    setVaultByCaseId((prev) => ({ ...prev, [activeCase.caseId]: result.vaultState }))
  }

  const handleReseal = () => {
    if (!activeCase) return
    setVaultByCaseId((prev) => ({ ...prev, [activeCase.caseId]: undefined }))
    setVaultError(null)
  }

  const handleAuthorityDecision = (decision: 'VERIFIED_VALID' | 'REJECTED_INVALID') => {
    if (!activeCase) return
    const res = verifyOfficialAuthoritySource(activeCase, {
      decision,
      verificationNote: verifyNoteInput,
      nowMs: getNowMs(),
    })
    if (!res.ok) {
      setVerifyError(res.errorCode)
      verifyNoteRef.current?.focus()
      return
    }
    setVerifyError(null)
    setVerifyNoteInput('')
    updateCaseRecord(activeCase.caseId, () => res.record)
  }

  const handleAuthorityVerifyFormSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    handleAuthorityDecision('VERIFIED_VALID')
  }

  const handleGateSubmitted = (submitted: ReviewGateRecord): ReviewGateRecord => {
    const safeSubmitted: ReviewGateRecord = {
      ...submitted,
      initiatorDisplayName: formatSafeStaffLabel(submitted.initiatorStaffId, submitted.initiatorDisplayName, locale),
    }
    if (activeCase) {
      updateCaseRecord(activeCase.caseId, (curr) => attachLegalReviewGateSubmission(curr, selectedDisposition, safeSubmitted))
    }
    return safeSubmitted
  }

  const handleGateApproved = (approved: ReviewGateRecord): ReviewGateRecord => {
    const safeApproved: ReviewGateRecord = {
      ...approved,
      initiatorDisplayName: formatSafeStaffLabel(approved.initiatorStaffId, approved.initiatorDisplayName, locale),
      reviewerDisplayName: formatSafeStaffLabel(approved.reviewerStaffId ?? currentStaffId, approved.reviewerDisplayName, locale),
    }
    if (activeCase) {
      const currentNow = getNowMs()
      updateCaseRecord(activeCase.caseId, (curr) => {
        const finalized = finalizeLegalActionFromReviewGate(curr, safeApproved, currentNow, locale)
        return finalized.ok ? finalized.record : curr
      })
    }
    return safeApproved
  }

  const handleGateRevoked = (revoked: ReviewGateRecord): ReviewGateRecord => {
    const safeRevoked: ReviewGateRecord = {
      ...revoked,
      initiatorDisplayName: formatSafeStaffLabel(revoked.initiatorStaffId, revoked.initiatorDisplayName, locale),
    }
    if (activeCase) {
      updateCaseRecord(activeCase.caseId, (curr) => ({
        ...curr,
        status: 'INTAKE_REVIEW',
        reviewRecords: curr.reviewRecords.map((r) => (r.id === safeRevoked.id ? safeRevoked : r)),
      }))
    }
    return safeRevoked
  }

  const handleCounterNoticeSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!activeCase) return
    const result = registerCounterNotice(activeCase, {
      parentNoticeRef: parentNoticeRefInput,
      respondentStatement: respondentStatementInput,
      jurisdictionConsent,
      nowMs: getNowMs(),
    })
    if (!result.ok) {
      setCounterError(result.errorCode)
      if (result.errorCode === 'counter_notice_parent_mismatch') {
        parentRefInputRef.current?.focus()
      } else if (result.errorCode === 'statement_too_short' || result.errorCode === 'raw_uuid_forbidden') {
        statementInputRef.current?.focus()
      } else if (result.errorCode === 'jurisdiction_consent_required') {
        consentInputRef.current?.focus()
      }
      return
    }
    setCounterError(null)
    setParentNoticeRefInput('')
    setRespondentStatementInput('')
    setJurisdictionConsent(false)
    updateCaseRecord(activeCase.caseId, () => result.record)
  }

  const activeVaultState = activeCase ? vaultByCaseId[activeCase.caseId] : undefined
  const redactedEvidence = activeCase ? redactRestrictedEvidence(activeCase, activeVaultState, locale) : null
  const activeSla = activeCase
    ? computeStatutorySlaCountdown({
        submittedAt: activeCase.submittedAt,
        statutoryWindowHours: activeCase.statutoryWindowHours,
        nowMs,
      })
    : null
  const gateEligibility = activeCase ? evaluateLegalGateEligibility(activeCase) : null
  const safeCurrentStaffDisplay = formatSafeStaffLabel(currentStaffId, currentStaffDisplayName, locale)

  return (
    <section
      aria-labelledby={panelHeadingId}
      data-legal-takedown-panel=""
      className="space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-line pb-4">
        <div className="min-w-0 max-w-2xl">
          <h2 id={panelHeadingId} className="type-h2 text-ink">
            {copy.takedown.heading}
          </h2>
          <p className="mt-1 text-sm text-ink-muted">{copy.takedown.lead}</p>
        </div>

        <div className="w-full sm:w-64">
          <label htmlFor={filterSelectId} className="block text-xs font-medium text-ink-muted">
            {copy.takedown.filterLabel}
          </label>
          <select
            id={filterSelectId}
            name="legalSourceFilter"
            value={sourceFilter}
            onChange={(event) => {
              const next = event.target.value
              if (next === 'ALL' || next === 'IP_ONLY' || next === 'OFFICIAL_ONLY') {
                setSourceFilter(next)
              }
            }}
            className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
          >
            <option value="ALL">{copy.takedown.filters.ALL}</option>
            <option value="IP_ONLY">{copy.takedown.filters.IP_ONLY}</option>
            <option value="OFFICIAL_ONLY">{copy.takedown.filters.OFFICIAL_ONLY}</option>
          </select>
        </div>
      </div>

      <section
        aria-labelledby={queueCaptionId}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: MWG responsive-table requires keyboard-scrollable container
        tabIndex={0}
        className="w-full overflow-x-auto rounded-[var(--radius-card)] border border-line bg-surface"
      >
        <table className="w-full min-w-[680px] border-collapse text-left text-sm">
          <caption id={queueCaptionId} className="border-b border-line bg-surface-muted/60 px-4 py-2.5 text-left text-xs font-medium text-ink-muted">
            {copy.takedown.queue.caption}
          </caption>
          <thead className="border-b border-line bg-surface-muted text-xs font-medium text-ink-muted">
            <tr>
              <th scope="col" className="px-4 py-2.5 whitespace-nowrap">
                {copy.takedown.queue.colCaseRef}
              </th>
              <th scope="col" className="px-4 py-2.5 whitespace-nowrap">
                {copy.takedown.queue.colCategory}
              </th>
              <th scope="col" className="px-4 py-2.5">
                {copy.takedown.queue.colTenant}
              </th>
              <th scope="col" className="px-4 py-2.5 whitespace-nowrap">
                {copy.takedown.queue.colStatutorySla}
              </th>
              <th scope="col" className="px-4 py-2.5 whitespace-nowrap">
                {copy.takedown.queue.colStatus}
              </th>
              <th scope="col" className="px-4 py-2.5 whitespace-nowrap">
                {copy.takedown.queue.colAction}
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {filteredCases.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-6 text-center text-sm text-ink-muted">
                  {copy.takedown.queue.empty}
                </td>
              </tr>
            ) : (
              filteredCases.map((item) => {
                const rowSla = computeStatutorySlaCountdown({
                  submittedAt: item.submittedAt,
                  statutoryWindowHours: item.statutoryWindowHours,
                  nowMs,
                })
                const isSelected = activeCase?.caseId === item.caseId
                return (
                  <tr key={item.caseId} className={isSelected ? 'bg-brand-soft/40' : 'hover:bg-surface-hover'}>
                    <td className="px-4 py-3 font-mono text-xs font-semibold text-ink whitespace-nowrap">
                      <div className="flex items-center gap-2">
                        <span>{item.caseRef}</span>
                        <StatusBadge tone="danger">{copy.takedown.vault.restrictedBadge}</StatusBadge>
                      </div>
                    </td>
                    <td className="px-4 py-3 text-xs text-ink whitespace-nowrap">{copy.takedown.categories[item.category]}</td>
                    <td className="px-4 py-3 text-xs text-ink">
                      <p className="font-medium text-ink">{isEn ? item.tenantNameEn : item.tenantNameZh}</p>
                      <p className="mt-0.5 font-mono text-ink-muted">{item.targetUrlPath}</p>
                    </td>
                    <td className="px-4 py-3 text-xs whitespace-nowrap">
                      <div className="space-y-1">
                        <StatusBadge tone={SLA_TONE[rowSla.urgency]}>{copy.takedown.sla.urgency[rowSla.urgency]}</StatusBadge>
                        <p className="font-mono text-ink-muted">{rowSla.deadlineUtc8}</p>
                      </div>
                    </td>
                    <td className="px-4 py-3 text-xs whitespace-nowrap">
                      <StatusBadge tone={CASE_STATUS_TONE[item.status]}>{copy.takedown.statuses[item.status]}</StatusBadge>
                    </td>
                    <td className="px-4 py-2.5 whitespace-nowrap">
                      <button
                        type="button"
                        data-select-legal-case={item.caseId}
                        aria-pressed={isSelected ? 'true' : 'false'}
                        onClick={() => selectCase(item)}
                        className={`ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border px-3.5 text-xs font-medium ${
                          isSelected ? 'border-brand bg-brand text-on-brand' : 'ui-press-outline border-line-strong bg-surface text-ink hover:bg-surface-hover'
                        }`}
                      >
                        {isSelected ? copy.takedown.queue.selectedCta : copy.takedown.queue.inspectCta}
                      </button>
                    </td>
                  </tr>
                )
              })
            )}
          </tbody>
        </table>
      </section>

      {activeCase && redactedEvidence && activeSla && gateEligibility ? (
        <article className="space-y-5 rounded-[var(--radius-card)] border border-line bg-canvas p-5">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line pb-4">
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-sm font-bold text-ink">{activeCase.caseRef}</span>
                <span
                  data-restricted-vault-badge="RESTRICTED"
                  className="inline-flex items-center rounded-[var(--radius-pill)] border border-danger/30 bg-danger-soft px-2.5 py-0.5 font-mono text-xs font-semibold text-danger"
                >
                  {copy.takedown.vault.restrictedBadge}
                </span>
                <StatusBadge tone={CASE_STATUS_TONE[activeCase.status]}>{copy.takedown.statuses[activeCase.status]}</StatusBadge>
              </div>
              <h3 className="text-base font-semibold text-ink">{isEn ? activeCase.tenantNameEn : activeCase.tenantNameZh}</h3>
              <p className="text-sm text-ink-muted">{scrubRawUuids(isEn ? activeCase.summaryEn : activeCase.summaryZh)}</p>
            </div>
          </div>

          {activeCase.confidentialToMerchant ? (
            <div
              data-confidential-merchant-hidden="true"
              className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft px-4 py-3 text-xs font-medium text-ink"
            >
              {copy.takedown.authority.confidentialBanner}
            </div>
          ) : null}

          <PolicyNotice tone="info">{copy.takedown.authority.offlineReplyNotice}</PolicyNotice>

          <div data-statutory-sla-card="" className="rounded-[var(--radius-card)] border border-line bg-surface p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-sm font-semibold text-ink">{copy.takedown.sla.cardTitle}</h4>
              <StatusBadge tone={SLA_TONE[activeSla.urgency]}>{copy.takedown.sla.urgency[activeSla.urgency]}</StatusBadge>
            </div>
            <dl className="mt-3 grid grid-cols-1 gap-3 text-xs sm:grid-cols-3">
              <div>
                <dt className="text-ink-muted">{copy.takedown.sla.submittedAtLabel}</dt>
                <dd className="mt-0.5 font-mono font-medium text-ink">{formatLegalUtc8DateTime(activeCase.submittedAt)}</dd>
              </div>
              <div>
                <dt className="text-ink-muted">{copy.takedown.sla.deadlineLabel}</dt>
                <dd className="mt-0.5 font-mono font-medium text-ink">{activeSla.deadlineUtc8}</dd>
              </div>
              <div>
                <dt className="text-ink-muted">{copy.takedown.sla.remainingLabel}</dt>
                <dd className="mt-0.5 font-semibold text-ink">
                  {activeSla.overdue
                    ? copy.takedown.sla.overdueText
                    : copy.takedown.sla.remainingFormat
                        .replace('{hours}', String(activeSla.remainingHours))
                        .replace('{minutes}', String(activeSla.remainingMinutes))}
                </dd>
              </div>
            </dl>
          </div>

          <div className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-sm font-semibold text-ink">{copy.takedown.vault.title}</h4>
              {redactedEvidence.isUnsealed ? (
                <button
                  type="button"
                  data-vault-action="reseal"
                  onClick={handleReseal}
                  className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-xs font-medium text-ink hover:bg-surface-hover"
                >
                  {copy.takedown.vault.resealCta}
                </button>
              ) : null}
            </div>
            <p className="text-xs text-ink-muted">{copy.takedown.vault.sealedNotice}</p>

            <dl className="grid grid-cols-1 gap-3 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5 text-xs sm:grid-cols-2">
              <div>
                <dt className="text-ink-muted">{copy.takedown.vault.entityLabel}</dt>
                <dd className="mt-0.5 font-medium text-ink">{redactedEvidence.complainantEntityDisplay}</dd>
              </div>
              <div>
                <dt className="text-ink-muted">{copy.takedown.vault.emailLabel}</dt>
                <dd className="mt-0.5 font-mono font-medium text-ink">{redactedEvidence.complainantContactDisplay}</dd>
              </div>
              <div>
                <dt className="text-ink-muted">{copy.takedown.vault.phoneLabel}</dt>
                <dd className="mt-0.5 font-mono font-medium text-ink">{redactedEvidence.complainantPhoneDisplay}</dd>
              </div>
              <div className="min-w-0">
                <dt className="text-ink-muted">{copy.takedown.vault.hashLabel}</dt>
                <dd className="mt-0.5 break-all font-mono font-medium text-ink">{redactedEvidence.evidenceHashDisplay}</dd>
              </div>
            </dl>

            {redactedEvidence.isUnsealed && activeVaultState ? (
              <div
                data-vault-access-receipt={activeVaultState.vaultAccessRef}
                className="rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft p-3.5 text-xs"
              >
                <p className="font-semibold text-ink">{copy.takedown.vault.receiptTitle}</p>
                <dl className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-3">
                  <div>
                    <dt className="text-ink-muted">{copy.takedown.vault.receiptRefLabel}</dt>
                    <dd className="mt-0.5 font-mono font-medium text-ink">{activeVaultState.vaultAccessRef}</dd>
                  </div>
                  <div>
                    <dt className="text-ink-muted">{copy.takedown.vault.receiptTimeLabel}</dt>
                    <dd className="mt-0.5 font-mono font-medium text-ink">{activeVaultState.accessedAtUtc8}</dd>
                  </div>
                  <div>
                    <dt className="text-ink-muted">{copy.takedown.vault.receiptActorLabel}</dt>
                    <dd className="mt-0.5 font-medium text-ink">{activeVaultState.accessorBadge}</dd>
                  </div>
                </dl>
              </div>
            ) : (
              <form data-vault-unseal-form="" noValidate onSubmit={handleUnsealSubmit} className="space-y-3">
                <div>
                  <label htmlFor={vaultReasonId} className="block text-xs font-medium text-ink-muted">
                    {copy.takedown.vault.reasonLabel}
                  </label>
                  <div className="mt-1 flex flex-col gap-2 sm:flex-row">
                    <input
                      ref={vaultReasonRef}
                      id={vaultReasonId}
                      name="vaultReason"
                      type="text"
                      required
                      aria-invalid={vaultError === 'vault_reason_too_short' ? 'true' : 'false'}
                      aria-describedby={vaultError ? vaultErrorId : undefined}
                      value={vaultReasonInput}
                      onChange={(event) => {
                        setVaultReasonInput(event.target.value)
                        if (vaultError) setVaultError(null)
                      }}
                      placeholder={copy.takedown.vault.reasonPlaceholder}
                      className="ui-interactive min-h-11 flex-1 rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
                    />
                    <button
                      type="submit"
                      className="ui-interactive ui-press-outline inline-flex min-h-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-xs font-medium text-ink hover:bg-surface-hover"
                    >
                      {copy.takedown.vault.unsealCta}
                    </button>
                  </div>
                </div>
                {vaultError ? (
                  <p
                    id={vaultErrorId}
                    role="alert"
                    data-vault-error={vaultError}
                    className="rounded-[var(--radius-control)] bg-danger-soft px-3.5 py-2 text-xs text-danger"
                  >
                    {copy.takedown.vault.errors[vaultError]}
                  </p>
                ) : null}
              </form>
            )}
          </div>

          {isOfficialAuthorityOrder(activeCase.category) ? (
            <div className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="text-sm font-semibold text-ink">{copy.takedown.authority.verifyTitle}</h4>
                <StatusBadge
                  tone={
                    activeCase.authorityVerification === 'VERIFIED_VALID' ? 'ok' : activeCase.authorityVerification === 'REJECTED_INVALID' ? 'danger' : 'warn'
                  }
                >
                  {copy.takedown.authority.statuses[activeCase.authorityVerification]}
                </StatusBadge>
              </div>

              {activeCase.authorityVerificationNote ? (
                <p className="rounded-[var(--radius-control)] bg-surface-muted px-3.5 py-2 text-xs text-ink">{activeCase.authorityVerificationNote}</p>
              ) : null}

              {activeCase.authorityVerification === 'PENDING_VERIFICATION' ? (
                <form data-authority-verify-form="" noValidate onSubmit={handleAuthorityVerifyFormSubmit} className="space-y-3">
                  <div>
                    <label htmlFor={verifyNoteId} className="block text-xs font-medium text-ink-muted">
                      {copy.takedown.authority.noteLabel}
                    </label>
                    <input
                      ref={verifyNoteRef}
                      id={verifyNoteId}
                      name="verificationNote"
                      type="text"
                      required
                      aria-invalid={verifyError ? 'true' : 'false'}
                      aria-describedby={verifyError ? verifyErrorId : undefined}
                      value={verifyNoteInput}
                      onChange={(event) => {
                        setVerifyNoteInput(event.target.value)
                        if (verifyError) setVerifyError(null)
                      }}
                      placeholder={copy.takedown.authority.notePlaceholder}
                      className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
                    />
                  </div>
                  {verifyError ? (
                    <p id={verifyErrorId} role="alert" className="text-xs text-danger">
                      {copy.takedown.authority.errors[verifyError]}
                    </p>
                  ) : null}
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="submit"
                      className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-xs font-medium text-on-brand hover:bg-brand-strong"
                    >
                      {copy.takedown.authority.verifyApproveCta}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleAuthorityDecision('REJECTED_INVALID')}
                      className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-danger/40 bg-surface px-4 text-xs font-medium text-danger hover:bg-danger-soft"
                    >
                      {copy.takedown.authority.verifyRejectCta}
                    </button>
                  </div>
                </form>
              ) : null}
            </div>
          ) : null}

          <div className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4">
            {activeCase.executionReceipt ? (
              <article
                data-legal-execution-receipt={activeCase.caseId}
                data-legal-disposition={activeCase.executionReceipt.disposition}
                className="space-y-2 rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft p-4"
              >
                <h4 className="text-sm font-semibold text-ink">{copy.takedown.gate.receiptTitle}</h4>
                <dl className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-3">
                  <div>
                    <dt className="text-ink-muted">{copy.takedown.gate.receiptRefLabel}</dt>
                    <dd className="mt-0.5 font-mono font-medium text-ink">{activeCase.executionReceipt.receiptRef}</dd>
                  </div>
                  <div>
                    <dt className="text-ink-muted">{copy.takedown.gate.auditRefLabel}</dt>
                    <dd className="mt-0.5 font-mono font-medium text-ink">{activeCase.executionReceipt.auditRef}</dd>
                  </div>
                  <div>
                    <dt className="text-ink-muted">{copy.takedown.gate.dispositionLabel}</dt>
                    <dd className="mt-0.5 font-medium text-ink">{copy.takedown.gate.dispositions[activeCase.executionReceipt.disposition]}</dd>
                  </div>
                  <div>
                    <dt className="text-ink-muted">{copy.takedown.gate.effectiveAtLabel}</dt>
                    <dd className="mt-0.5 font-mono font-medium text-ink">{activeCase.executionReceipt.effectiveAtUtc8}</dd>
                  </div>
                  <div>
                    <dt className="text-ink-muted">{copy.takedown.gate.reviewerLabel}</dt>
                    <dd className="mt-0.5 font-medium text-ink">{activeCase.executionReceipt.reviewerBadge}</dd>
                  </div>
                </dl>
              </article>
            ) : null}

            {!gateEligibility.eligible && gateEligibility.blockerCode !== 'case_already_finalized' && activeCase.reviewRecords.length === 0 ? (
              <div data-legal-gate-locked={gateEligibility.blockerCode}>
                <PolicyNotice tone="warn">
                  <p className="font-semibold text-ink">
                    {gateEligibility.blockerCode === 'authority_verification_rejected'
                      ? copy.takedown.gate.lockedRejectedTitle
                      : copy.takedown.gate.lockedPendingTitle}
                  </p>
                  <p className="mt-1 text-xs text-ink-muted">
                    {gateEligibility.blockerCode === 'authority_verification_rejected'
                      ? copy.takedown.gate.lockedRejectedBody
                      : copy.takedown.gate.lockedPendingBody}
                  </p>
                </PolicyNotice>
              </div>
            ) : (
              <div data-legal-review-gate={activeCase.caseId} className="space-y-4">
                <fieldset className="space-y-2">
                  <legend className="text-xs font-semibold text-ink">{copy.takedown.gate.dispositionLegend}</legend>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {(['EXECUTE_TAKEDOWN', 'PLACE_LEGAL_HOLD'] as const).map((disp) => {
                      const checked = selectedDisposition === disp
                      return (
                        <label
                          key={disp}
                          className={`ui-interactive flex min-h-11 cursor-pointer items-center gap-2.5 rounded-[var(--radius-control)] border px-3.5 py-2 text-xs font-medium ${
                            checked ? 'border-brand bg-brand-soft text-ink' : 'border-line bg-canvas text-ink-muted hover:bg-surface-hover'
                          }`}
                        >
                          <input
                            type="radio"
                            name="legalDisposition"
                            value={disp}
                            checked={checked}
                            disabled={activeCase.reviewRecords.length > 0}
                            onChange={() => setSelectedDisposition(disp)}
                          />
                          <span>{copy.takedown.gate.dispositions[disp]}</span>
                        </label>
                      )
                    })}
                  </div>
                </fieldset>

                <PolicyNotice tone="info">{copy.takedown.gate.gateLead}</PolicyNotice>

                <ReviewGate
                  key={`${activeCase.caseId}-${activeCase.reviewRecords.length === 0 ? selectedDisposition : 'submitted'}`}
                  locale={locale}
                  tenantId={activeCase.tenantSlug}
                  currentStaffId={currentStaffId}
                  currentStaffDisplayName={safeCurrentStaffDisplay}
                  defaultActionType={selectedDisposition === 'EXECUTE_TAKEDOWN' ? 'SITE_TAKEDOWN' : 'TENANT_FREEZE'}
                  externalRecords={activeCase.reviewRecords}
                  expectedTotpCode={expectedTotpCode}
                  nowProvider={nowProvider}
                  onRecordSubmitted={handleGateSubmitted}
                  onRecordApproved={handleGateApproved}
                  onRecordRevoked={handleGateRevoked}
                />
              </div>
            )}
          </div>

          {!isOfficialAuthorityOrder(activeCase.category) ? (
            <div className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-4">
              <h4 className="text-sm font-semibold text-ink">{copy.takedown.counterNotice.title}</h4>
              <p className="text-xs text-ink-muted">{copy.takedown.counterNotice.lead}</p>

              {activeCase.counterNotice ? (
                <article
                  data-counter-notice-receipt={activeCase.counterNotice.counterNoticeRef}
                  className="space-y-2 rounded-[var(--radius-control)] border border-info/25 bg-info-soft p-4 text-xs"
                >
                  <h5 className="font-semibold text-ink">{copy.takedown.counterNotice.receiptTitle}</h5>
                  <dl className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    <div>
                      <dt className="text-ink-muted">{copy.takedown.counterNotice.counterRefLabel}</dt>
                      <dd className="mt-0.5 font-mono font-medium text-ink">{activeCase.counterNotice.counterNoticeRef}</dd>
                    </div>
                    <div>
                      <dt className="text-ink-muted">{copy.takedown.counterNotice.filedAtLabel}</dt>
                      <dd className="mt-0.5 font-mono font-medium text-ink">{activeCase.counterNotice.filedAtUtc8}</dd>
                    </div>
                    <div>
                      <dt className="text-ink-muted">{copy.takedown.counterNotice.restorationEndsLabel}</dt>
                      <dd className="mt-0.5 font-mono font-semibold text-ink">{activeCase.counterNotice.restorationWindowEndsUtc8}</dd>
                    </div>
                  </dl>
                  <p className="pt-1 text-ink">{scrubRawUuids(activeCase.counterNotice.respondentStatement)}</p>
                </article>
              ) : (
                <form data-counter-notice-form="" noValidate onSubmit={handleCounterNoticeSubmit} className="space-y-3">
                  <div>
                    <label htmlFor={parentRefId} className="block text-xs font-medium text-ink-muted">
                      {copy.takedown.counterNotice.parentRefLabel}
                    </label>
                    <input
                      ref={parentRefInputRef}
                      id={parentRefId}
                      name="parentNoticeRef"
                      type="text"
                      required
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      aria-invalid={counterError === 'counter_notice_parent_mismatch' ? 'true' : 'false'}
                      aria-describedby={counterError === 'counter_notice_parent_mismatch' ? counterErrorId : undefined}
                      value={parentNoticeRefInput}
                      onChange={(event) => {
                        setParentNoticeRefInput(event.target.value)
                        if (counterError) setCounterError(null)
                      }}
                      placeholder={copy.takedown.counterNotice.parentRefPlaceholder}
                      className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 font-mono text-sm text-ink placeholder:text-ink-subtle"
                    />
                  </div>

                  <div>
                    <label htmlFor={statementId} className="block text-xs font-medium text-ink-muted">
                      {copy.takedown.counterNotice.statementLabel}
                    </label>
                    <textarea
                      ref={statementInputRef}
                      id={statementId}
                      name="respondentStatement"
                      rows={3}
                      required
                      aria-invalid={counterError === 'statement_too_short' || counterError === 'raw_uuid_forbidden' ? 'true' : 'false'}
                      aria-describedby={counterError === 'statement_too_short' || counterError === 'raw_uuid_forbidden' ? counterErrorId : undefined}
                      value={respondentStatementInput}
                      onChange={(event) => {
                        setRespondentStatementInput(event.target.value)
                        if (counterError) setCounterError(null)
                      }}
                      placeholder={copy.takedown.counterNotice.statementPlaceholder}
                      className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
                    />
                  </div>

                  <div className="flex min-h-11 items-center gap-2.5 rounded-[var(--radius-control)] border border-line bg-canvas px-3.5 py-2">
                    <input
                      ref={consentInputRef}
                      id={consentId}
                      name="jurisdictionConsent"
                      type="checkbox"
                      checked={jurisdictionConsent}
                      aria-invalid={counterError === 'jurisdiction_consent_required' ? 'true' : 'false'}
                      onChange={(event) => {
                        setJurisdictionConsent(event.target.checked)
                        if (counterError) setCounterError(null)
                      }}
                    />
                    <label htmlFor={consentId} className="flex-1 cursor-pointer text-xs font-medium text-ink">
                      {copy.takedown.counterNotice.consentLabel}
                    </label>
                  </div>

                  {counterError ? (
                    <p
                      id={counterErrorId}
                      role="alert"
                      data-counter-notice-error={counterError}
                      className="rounded-[var(--radius-control)] bg-danger-soft px-3.5 py-2 text-xs text-danger"
                    >
                      {copy.takedown.counterNotice.errors[counterError]}
                    </p>
                  ) : null}

                  <div>
                    <button
                      type="submit"
                      className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
                    >
                      {copy.takedown.counterNotice.submitCta}
                    </button>
                  </div>
                </form>
              )}
            </div>
          ) : null}
        </article>
      ) : null}
    </section>
  )
}

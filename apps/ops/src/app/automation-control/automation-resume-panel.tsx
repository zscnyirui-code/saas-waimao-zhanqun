'use client'

import { type FormEvent, useEffect, useId, useRef, useState } from 'react'
import { AutomationConfirmDialog } from './automation-confirm-dialog'
import {
  AUTOMATION_INDUSTRY_CODES,
  AUTOMATION_RESUME_ENDPOINT,
  AUTOMATION_SCOPES,
  type AutomationControlMessages,
  type AutomationControlSnapshot,
  type AutomationScope,
  type AutomationValidationErrorCode,
  buildAutomationResumeCancelEndpoint,
  buildAutomationResumeExecuteEndpoint,
  buildAutomationResumePostReviewEndpoint,
  cancelDelayedResumeSchedule,
  completeDelayedResumePostReview,
  type DelayedResumeActionRecord,
  formatMalaysiaInputValue,
  generateAutomationIdempotencyKey,
  matureDelayedResumeById,
  partitionTenantsForScope,
  type ResumeSubmitField,
  type ScheduleDelayedResumeResult,
  toStaffIdentityKey,
  validateAndScheduleDelayedResume,
} from './automation-control-model'

export interface AutomationResumePanelProps {
  readonly copy: AutomationControlMessages
  readonly snapshot: AutomationControlSnapshot
  readonly canWrite: boolean
  readonly currentStaffId: string
  readonly currentStaffRole: string
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly nowProvider?: () => number
  readonly onSnapshotChange: (next: AutomationControlSnapshot) => void
  readonly onAnnounce: (message: string) => void
  /** Set on the live page: every write is followed by a fresh read of the database. */
  readonly reloadAfterWrite?: () => Promise<void>
}

async function writeFailureCode(resp: Response): Promise<AutomationValidationErrorCode> {
  const body = (await resp.json().catch(() => null)) as { reason?: unknown } | null
  if (body?.reason === 'resume_all_held') return 'RESUME_ALL_HELD'
  return body?.reason === 'platform_pause_first' ? 'PLATFORM_PAUSE_FIRST' : 'WRITE_REQUEST_FAILED'
}

export function AutomationResumePanel({
  copy,
  snapshot,
  canWrite,
  currentStaffId,
  currentStaffRole,
  viewportMode = 'auto',
  nowProvider,
  onSnapshotChange,
  onAnnounce,
  reloadAfterWrite,
}: AutomationResumePanelProps) {
  const sectionHeadingId = useId()
  const formHeadingId = useId()
  const resumeTargetSelectId = useId()
  const effectiveAtInputId = useId()
  const effectiveAtHintId = useId()
  const resumeReasonId = useId()
  const resumeErrorId = useId()
  const cancelReasonId = useId()
  const cancelErrorId = useId()
  const postReviewNoteId = useId()
  const postReviewErrorId = useId()

  const [resumeScope, setResumeScope] = useState<AutomationScope>('PLATFORM')
  const [resumeTargetKey, setResumeTargetKey] = useState<string>('')
  const [unselectedEligibleKeys, setUnselectedEligibleKeys] = useState<ReadonlySet<string>>(() => new Set())
  const [effectiveAtInput, setEffectiveAtInput] = useState<string>(() => {
    const baseMs = nowProvider ? nowProvider() : 1_700_000_000_000
    return formatMalaysiaInputValue(baseMs + 30 * 60_000)
  })
  const [resumeReason, setResumeReason] = useState<string>('')
  const [resumeIdempotencyKey, setResumeIdempotencyKey] = useState<string>(() =>
    generateAutomationIdempotencyKey('resume', nowProvider ? nowProvider() : 1_700_000_000_000, 'init'),
  )
  const [resumeError, setResumeError] = useState<{
    readonly errorCode: AutomationValidationErrorCode
    readonly field: ResumeSubmitField
  } | null>(null)

  const [confirmResumeOpen, setConfirmResumeOpen] = useState<boolean>(false)
  const [pendingResumeCheck, setPendingResumeCheck] = useState<Extract<ScheduleDelayedResumeResult, { readonly ok: true }> | null>(null)
  const [submittingResume, setSubmittingResume] = useState<boolean>(false)

  const [cancellingRecord, setCancellingRecord] = useState<DelayedResumeActionRecord | null>(null)
  const [cancelReason, setCancelReason] = useState<string>('')
  const [cancelError, setCancelError] = useState<AutomationValidationErrorCode | null>(null)
  const [submittingCancel, setSubmittingCancel] = useState<boolean>(false)

  const [postReviewingRecord, setPostReviewingRecord] = useState<DelayedResumeActionRecord | null>(null)
  const [postReviewNote, setPostReviewNote] = useState<string>('')
  const [postReviewError, setPostReviewError] = useState<AutomationValidationErrorCode | null>(null)
  const [submittingPostReview, setSubmittingPostReview] = useState<boolean>(false)

  const [queueErrorNotice, setQueueErrorNotice] = useState<AutomationValidationErrorCode | null>(null)

  const resumeScopeValueRef = useRef<AutomationScope>('PLATFORM')
  const resumeTargetValueRef = useRef<string>('')
  const unselectedKeysRef = useRef<ReadonlySet<string>>(unselectedEligibleKeys)
  const effectiveAtValueRef = useRef<string>(effectiveAtInput)
  const resumeReasonValueRef = useRef<string>('')
  const resumeIdemValueRef = useRef<string>(resumeIdempotencyKey)
  const cancelReasonValueRef = useRef<string>('')
  const postReviewNoteValueRef = useRef<string>('')

  const resumeTargetSelectRef = useRef<HTMLSelectElement>(null)
  const effectiveAtInputRef = useRef<HTMLInputElement>(null)
  const resumeReasonInputRef = useRef<HTMLTextAreaElement>(null)
  const cancelReasonTextareaRef = useRef<HTMLTextAreaElement>(null)
  const postReviewNoteTextareaRef = useRef<HTMLTextAreaElement>(null)

  const isLive = Boolean(reloadAfterWrite)
  // A key stands for one command: a new one whenever anything about the request changes
  // biome-ignore lint/correctness/useExhaustiveDependencies: the extra dependencies are what rotates the key
  useEffect(() => {
    if (!isLive) return
    const key = `idem-resume-${crypto.randomUUID().replaceAll('-', '')}`
    resumeIdemValueRef.current = key
    setResumeIdempotencyKey(key)
  }, [isLive, resumeScope, resumeTargetKey, resumeReason, effectiveAtInput, unselectedEligibleKeys])

  useEffect(() => {
    if (!isLive) return
    const inHalfAnHour = formatMalaysiaInputValue(Date.now() + 30 * 60_000)
    effectiveAtValueRef.current = inHalfAnHour
    setEffectiveAtInput(inHalfAnHour)
  }, [isLive])

  const currentStaffKey = toStaffIdentityKey(currentStaffId)
  const partition = partitionTenantsForScope(snapshot, resumeScope, resumeTargetKey)
  const rosterPartition = partition.targetValid ? partition : partitionTenantsForScope(snapshot, 'PLATFORM', '')
  const activeSelectedEligibleTenants = rosterPartition.eligibleTenants.filter((t) => !unselectedEligibleKeys.has(t.safeKey))
  const totalResumableSlotsPreview = activeSelectedEligibleTenants.reduce((sum, t) => sum + t.remainingActiveSlots, 0)

  function toggleEligibleTenantSelection(safeKey: string) {
    const next = new Set(unselectedKeysRef.current)
    if (next.has(safeKey)) next.delete(safeKey)
    else next.add(safeKey)
    unselectedKeysRef.current = next
    setUnselectedEligibleKeys(next)
    if (resumeError?.field === 'tenants') setResumeError(null)
  }

  function handleResumePreValidate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submittingResume) return

    const nowMs = nowProvider ? nowProvider() : Date.now()
    const liveScope = resumeScopeValueRef.current
    const liveTarget = liveScope === 'PLATFORM' ? '' : (resumeTargetSelectRef.current?.value ?? resumeTargetValueRef.current)
    const liveEffectiveAt = effectiveAtInputRef.current?.value ?? effectiveAtValueRef.current
    const liveReason = resumeReasonInputRef.current?.value ?? resumeReasonValueRef.current
    const liveIdem = resumeIdemValueRef.current

    const livePartition = partitionTenantsForScope(snapshot, liveScope, liveTarget)
    const selectedKeys = livePartition.eligibleTenants.filter((t) => !unselectedKeysRef.current.has(t.safeKey)).map((t) => t.safeKey)

    const check = validateAndScheduleDelayedResume({
      snapshot,
      actorStaffId: currentStaffId,
      actorRole: currentStaffRole,
      scope: liveScope,
      targetKey: liveTarget,
      selectedTenantSafeKeys: selectedKeys,
      effectiveAtInput: liveEffectiveAt,
      reason: liveReason,
      idempotencyKey: liveIdem,
      nowMs,
    })

    if (!check.ok) {
      setResumeError({ errorCode: check.errorCode, field: check.field })
      if (check.field === 'target') resumeTargetSelectRef.current?.focus()
      else if (check.field === 'effectiveAt') effectiveAtInputRef.current?.focus()
      else if (check.field === 'reason') resumeReasonInputRef.current?.focus()
      return
    }

    setResumeError(null)
    setPendingResumeCheck(check)
    setConfirmResumeOpen(true)
  }

  async function handleConfirmDelayedResume() {
    if (!pendingResumeCheck || submittingResume) return
    setSubmittingResume(true)
    try {
      if (typeof fetch === 'function') {
        const resp = await fetch(AUTOMATION_RESUME_ENDPOINT, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(pendingResumeCheck.requestPayload),
        })
        if (!resp.ok) {
          setConfirmResumeOpen(false)
          setResumeError({ errorCode: await writeFailureCode(resp), field: 'role' })
          return
        }
      }

      const nowMs = nowProvider ? nowProvider() : Date.now()
      const nextKey = reloadAfterWrite
        ? `idem-resume-${crypto.randomUUID().replaceAll('-', '')}`
        : generateAutomationIdempotencyKey('resume', nowMs + 1, pendingResumeCheck.record.actionRef)
      resumeIdemValueRef.current = nextKey
      setResumeIdempotencyKey(nextKey)
      await (reloadAfterWrite ? reloadAfterWrite() : onSnapshotChange(pendingResumeCheck.nextSnapshot))
      setConfirmResumeOpen(false)
      setPendingResumeCheck(null)
      onAnnounce(copy.liveAnnouncer.resumeScheduled)
    } catch {
      setConfirmResumeOpen(false)
      setResumeError({ errorCode: 'WRITE_REQUEST_FAILED', field: 'role' })
    } finally {
      setSubmittingResume(false)
    }
  }

  function handleOpenCancelDialog(record: DelayedResumeActionRecord) {
    cancelReasonValueRef.current = ''
    setCancelReason('')
    setCancelError(null)
    setCancellingRecord(record)
  }

  async function handleConfirmCancelSchedule() {
    if (!cancellingRecord || submittingCancel) return
    const nowMs = nowProvider ? nowProvider() : Date.now()
    const liveCancelReason = cancelReasonTextareaRef.current?.value ?? cancelReasonValueRef.current

    const check = cancelDelayedResumeSchedule({
      snapshot,
      actionRef: cancellingRecord.actionRef,
      actorStaffId: currentStaffId,
      actorRole: currentStaffRole,
      cancelReason: liveCancelReason,
      nowMs,
    })

    if (!check.ok) {
      setCancelError(check.errorCode)
      if (check.field === 'cancelReason') cancelReasonTextareaRef.current?.focus()
      return
    }

    setSubmittingCancel(true)
    try {
      if (typeof fetch === 'function') {
        const resp = await fetch(buildAutomationResumeCancelEndpoint(cancellingRecord.actionRef), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(check.requestPayload),
        })
        if (!resp.ok) {
          setCancelError('WRITE_REQUEST_FAILED')
          return
        }
      }

      setCancelError(null)
      setCancellingRecord(null)
      await (reloadAfterWrite ? reloadAfterWrite() : onSnapshotChange(check.nextSnapshot))
      onAnnounce(copy.liveAnnouncer.resumeCancelled)
    } catch {
      setCancelError('WRITE_REQUEST_FAILED')
    } finally {
      setSubmittingCancel(false)
    }
  }

  async function handleEvaluateDueMaturity(record: DelayedResumeActionRecord) {
    const nowMs = nowProvider ? nowProvider() : Date.now()
    const matured = matureDelayedResumeById({
      snapshot,
      actionRef: record.actionRef,
      nowMs,
    })
    if (!matured.ok) {
      setQueueErrorNotice(matured.errorCode)
      return
    }
    if (reloadAfterWrite) {
      try {
        const resp = await fetch(buildAutomationResumeExecuteEndpoint(record.actionRef), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
        })
        if (!resp.ok) {
          setQueueErrorNotice(await writeFailureCode(resp))
          return
        }
      } catch {
        setQueueErrorNotice('WRITE_REQUEST_FAILED')
        return
      }
    }
    setQueueErrorNotice(null)
    await (reloadAfterWrite ? reloadAfterWrite() : onSnapshotChange(matured.nextSnapshot))
    onAnnounce(copy.liveAnnouncer.resumeMatured)
  }

  function handleOpenPostReviewDialog(record: DelayedResumeActionRecord) {
    postReviewNoteValueRef.current = ''
    setPostReviewNote('')
    setPostReviewError(null)
    setPostReviewingRecord(record)
  }

  async function handleConfirmPostReview() {
    if (!postReviewingRecord || submittingPostReview) return
    const nowMs = nowProvider ? nowProvider() : Date.now()
    const liveNote = postReviewNoteTextareaRef.current?.value ?? postReviewNoteValueRef.current

    const check = completeDelayedResumePostReview({
      snapshot,
      actionRef: postReviewingRecord.actionRef,
      reviewerStaffId: currentStaffId,
      reviewerRole: currentStaffRole,
      reviewNote: liveNote,
      nowMs,
    })

    if (!check.ok) {
      setPostReviewError(check.errorCode)
      if (check.field === 'reviewNote') postReviewNoteTextareaRef.current?.focus()
      return
    }

    setSubmittingPostReview(true)
    try {
      if (typeof fetch === 'function') {
        const resp = await fetch(buildAutomationResumePostReviewEndpoint(postReviewingRecord.actionRef), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(check.requestPayload),
        })
        if (!resp.ok) {
          setPostReviewError('WRITE_REQUEST_FAILED')
          return
        }
      }

      setPostReviewError(null)
      setPostReviewingRecord(null)
      await (reloadAfterWrite ? reloadAfterWrite() : onSnapshotChange(check.nextSnapshot))
      onAnnounce(copy.liveAnnouncer.postReviewCompleted)
    } catch {
      setPostReviewError('WRITE_REQUEST_FAILED')
    } finally {
      setSubmittingPostReview(false)
    }
  }

  return (
    <section
      data-automation-resume-panel=""
      aria-labelledby={sectionHeadingId}
      className="min-w-0 space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="min-w-0 space-y-1">
        <h2 id={sectionHeadingId} className="type-h2 text-ink">
          {copy.resume.sectionTitle}
        </h2>
        <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.resume.sectionSubtitle}</p>
      </div>

      <div data-resume-eligibility-roster="" className="min-w-0 space-y-4 rounded-[var(--radius-control)] border border-line bg-surface-muted p-4">
        <h3 className="type-h3 text-ink">{copy.resume.rosterHeading}</h3>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="min-w-0 space-y-2">
            <h4 className="text-xs font-semibold text-ok">{copy.resume.eligibleGroupTitle}</h4>
            {rosterPartition.eligibleTenants.length === 0 ? (
              <p className="rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-xs text-ink-muted">{copy.resume.eligibleEmptyHint}</p>
            ) : (
              <div className="space-y-2">
                {rosterPartition.eligibleTenants.map((tenant) => {
                  const isChecked = !unselectedEligibleKeys.has(tenant.safeKey)
                  return (
                    <label
                      key={tenant.safeKey}
                      data-resume-tenant={tenant.safeKey}
                      data-tenant-eligibility="ELIGIBLE"
                      className="flex min-h-11 cursor-pointer items-start gap-3 rounded-[var(--radius-control)] border border-line bg-surface p-3 hover:bg-surface-hover"
                    >
                      <input
                        type="checkbox"
                        data-eligible-tenant-checkbox={tenant.safeKey}
                        checked={isChecked}
                        disabled={!canWrite}
                        onChange={() => toggleEligibleTenantSelection(tenant.safeKey)}
                        className="mt-1 accent-brand"
                      />
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-mono text-xs font-semibold text-ink">{tenant.shortRef}</span>
                          <span className="rounded-full bg-ok-soft px-2 py-0.5 text-xs font-medium text-ok">
                            {copy.resume.remainingSlotsBadge}: {tenant.remainingActiveSlots}
                          </span>
                        </div>
                        <div className="text-xs font-medium text-ink [overflow-wrap:anywhere]">{tenant.tenantName}</div>
                        <div className="flex flex-wrap gap-2 text-xs text-ink-muted">
                          <span>
                            {copy.resume.cancelledNeverResurrectBadge}: {tenant.cancelledByMerchantSlots}
                          </span>
                          <span>·</span>
                          <span>
                            {copy.resume.historicalNeverResurrectBadge}: {tenant.historicalConsumedSlots}
                          </span>
                        </div>
                      </div>
                    </label>
                  )
                })}
              </div>
            )}
          </div>

          <div className="min-w-0 space-y-2">
            <h4 className="text-xs font-semibold text-danger">{copy.resume.blockedGroupTitle}</h4>
            {rosterPartition.blockedTenants.length === 0 ? (
              <p className="rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-xs text-ink-muted">{copy.resume.blockedEmptyHint}</p>
            ) : (
              <div className="space-y-2">
                {rosterPartition.blockedTenants.map((tenant) => (
                  <div
                    key={tenant.safeKey}
                    data-resume-tenant={tenant.safeKey}
                    data-tenant-eligibility="INELIGIBLE"
                    className="flex min-h-11 items-start gap-3 rounded-[var(--radius-control)] border border-danger bg-danger-soft p-3"
                  >
                    <input
                      type="checkbox"
                      data-blocked-tenant-checkbox={tenant.safeKey}
                      checked={false}
                      disabled
                      aria-label={`${tenant.shortRef} ${copy.resume.blockedHardNotice}`}
                      className="mt-1 opacity-50"
                    />
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-mono text-xs font-semibold text-ink">{tenant.shortRef}</span>
                        <span data-tenant-block-notice="" className="rounded-full bg-surface px-2.5 py-0.5 text-xs font-semibold text-danger">
                          {copy.resume.blockedHardNotice}
                        </span>
                      </div>
                      <div className="text-xs font-medium text-ink [overflow-wrap:anywhere]">{tenant.tenantName}</div>
                      {tenant.blockReasonCode ? (
                        <p className="text-xs font-medium text-danger [overflow-wrap:anywhere]">{copy.blockReasons[tenant.blockReasonCode]}</p>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {canWrite ? (
        <form
          method="POST"
          action={AUTOMATION_RESUME_ENDPOINT}
          data-automation-resume-form=""
          aria-labelledby={formHeadingId}
          onSubmit={handleResumePreValidate}
          className="min-w-0 space-y-4 rounded-[var(--radius-control)] border border-line bg-surface p-4"
        >
          <h3 id={formHeadingId} className="type-h3 text-ink">
            {copy.resume.formTitle}
          </h3>

          {resumeError ? (
            <div
              id={resumeErrorId}
              role="alert"
              data-resume-error={resumeError.errorCode}
              className="rounded-[var(--radius-control)] border border-danger bg-danger-soft px-3.5 py-2.5 text-xs font-medium text-danger [overflow-wrap:anywhere]"
            >
              {copy.errors[resumeError.errorCode]}
            </div>
          ) : null}

          <fieldset className="min-w-0 space-y-2">
            <legend className="text-xs font-medium text-ink">{copy.resume.scopeLegend}</legend>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {AUTOMATION_SCOPES.map((sc) => (
                <label
                  key={sc}
                  className={`ui-interactive flex min-h-11 cursor-pointer items-center gap-2.5 rounded-[var(--radius-control)] border px-3 py-2 text-xs font-medium ${
                    resumeScope === sc ? 'border-brand bg-brand-soft text-ink' : 'border-line bg-surface-muted text-ink hover:bg-surface-hover'
                  }`}
                >
                  <input
                    type="radio"
                    name="resumeScope"
                    value={sc}
                    checked={resumeScope === sc}
                    onChange={() => {
                      resumeScopeValueRef.current = sc
                      resumeTargetValueRef.current = ''
                      setResumeScope(sc)
                      setResumeTargetKey('')
                      setResumeError(null)
                    }}
                    className="accent-brand"
                  />
                  <span>{copy.scopes[sc]}</span>
                </label>
              ))}
            </div>
          </fieldset>

          {resumeScope === 'INDUSTRY' ? (
            <div className="min-w-0 space-y-1">
              <label htmlFor={resumeTargetSelectId} className="block text-xs font-medium text-ink">
                {copy.resume.industryTargetLabel}
              </label>
              <select
                id={resumeTargetSelectId}
                ref={resumeTargetSelectRef}
                name="resumeTargetKey"
                value={resumeTargetKey}
                aria-invalid={resumeError?.field === 'target' ? 'true' : 'false'}
                aria-describedby={resumeError?.field === 'target' ? resumeErrorId : undefined}
                onChange={(e) => {
                  resumeTargetValueRef.current = e.target.value
                  setResumeTargetKey(e.target.value)
                  if (resumeError?.field === 'target') setResumeError(null)
                }}
                className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
              >
                <option value="">{copy.resume.industryTargetPlaceholder}</option>
                {AUTOMATION_INDUSTRY_CODES.map((ind) => (
                  <option key={ind} value={ind}>
                    {copy.industries[ind]}
                  </option>
                ))}
              </select>
            </div>
          ) : null}

          {resumeScope === 'TENANT' ? (
            <div className="min-w-0 space-y-1">
              <label htmlFor={resumeTargetSelectId} className="block text-xs font-medium text-ink">
                {copy.resume.tenantTargetLabel}
              </label>
              <select
                id={resumeTargetSelectId}
                ref={resumeTargetSelectRef}
                name="resumeTargetKey"
                value={resumeTargetKey}
                aria-invalid={resumeError?.field === 'target' ? 'true' : 'false'}
                aria-describedby={resumeError?.field === 'target' ? resumeErrorId : undefined}
                onChange={(e) => {
                  resumeTargetValueRef.current = e.target.value
                  setResumeTargetKey(e.target.value)
                  if (resumeError?.field === 'target') setResumeError(null)
                }}
                className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
              >
                <option value="">{copy.resume.tenantTargetPlaceholder}</option>
                {snapshot.tenants
                  .filter((t) => t.eligibility === 'ELIGIBLE')
                  .map((t) => (
                    <option key={t.safeKey} value={t.safeKey}>
                      {t.shortRef} · {t.tenantName}
                    </option>
                  ))}
              </select>
            </div>
          ) : null}

          <div className="grid grid-cols-1 gap-2 rounded-[var(--radius-control)] border border-line bg-surface-muted p-3 text-xs sm:grid-cols-3">
            <div>
              <span className="block text-ink-muted">{copy.resume.includedEligibleCountLabel}</span>
              <span className="font-mono text-sm font-semibold text-ok tabular-nums">{activeSelectedEligibleTenants.length}</span>
            </div>
            <div>
              <span className="block text-ink-muted">{copy.resume.excludedBlockedCountLabel}</span>
              <span className="font-mono text-sm font-semibold text-danger tabular-nums">{rosterPartition.blockedTenants.length}</span>
            </div>
            <div>
              <span className="block text-ink-muted">{copy.resume.totalResumableSlotsLabel}</span>
              <span className="font-mono text-sm font-semibold text-ink tabular-nums">{totalResumableSlotsPreview}</span>
            </div>
          </div>

          <div className="min-w-0 space-y-1">
            <label htmlFor={effectiveAtInputId} className="block text-xs font-medium text-ink">
              {copy.resume.effectiveAtLabel}
            </label>
            <input
              id={effectiveAtInputId}
              ref={effectiveAtInputRef}
              type="text"
              name="effectiveAt"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              value={effectiveAtInput}
              placeholder={copy.resume.effectiveAtPlaceholder}
              aria-invalid={resumeError?.field === 'effectiveAt' ? 'true' : 'false'}
              aria-describedby={resumeError?.field === 'effectiveAt' ? `${effectiveAtHintId} ${resumeErrorId}` : effectiveAtHintId}
              onChange={(e) => {
                effectiveAtValueRef.current = e.target.value
                setEffectiveAtInput(e.target.value)
                if (resumeError?.field === 'effectiveAt') setResumeError(null)
              }}
              className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 font-mono text-sm text-ink"
            />
            <p id={effectiveAtHintId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
              {copy.resume.effectiveAtHint}
            </p>
          </div>

          <div className="min-w-0 space-y-1">
            <label htmlFor={resumeReasonId} className="block text-xs font-medium text-ink">
              {copy.resume.reasonLabel}
            </label>
            <textarea
              id={resumeReasonId}
              ref={resumeReasonInputRef}
              name="resumeReason"
              rows={3}
              value={resumeReason}
              placeholder={copy.resume.reasonPlaceholder}
              aria-invalid={resumeError?.field === 'reason' ? 'true' : 'false'}
              aria-describedby={resumeError?.field === 'reason' ? resumeErrorId : undefined}
              onChange={(e) => {
                resumeReasonValueRef.current = e.target.value
                setResumeReason(e.target.value)
                if (resumeError?.field === 'reason') setResumeError(null)
              }}
              className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
            />
          </div>

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={submittingResume}
              className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-5 py-2 text-sm font-medium text-on-brand hover:bg-brand-strong disabled:opacity-50"
            >
              {copy.resume.submitResumeButton}
            </button>
          </div>
        </form>
      ) : null}

      <div data-delayed-resume-queue="" className="min-w-0 space-y-3">
        <h3 className="type-h3 text-ink">{copy.resume.queueHeading}</h3>

        {queueErrorNotice ? (
          <div
            role="alert"
            data-queue-error={queueErrorNotice}
            className="rounded-[var(--radius-control)] border border-warn bg-warn-soft px-3.5 py-2.5 text-xs font-medium text-warn [overflow-wrap:anywhere]"
          >
            {copy.errors[queueErrorNotice]}
          </div>
        ) : null}

        {snapshot.delayedResumes.length === 0 ? (
          <p className="rounded-[var(--radius-control)] border border-line bg-surface-muted px-4 py-3 text-xs text-ink-muted">{copy.resume.queueEmptyHint}</p>
        ) : (
          <div className="space-y-3">
            {snapshot.delayedResumes.map((record) => {
              const isInitiatorSelf = record.initiatorStaffKey === currentStaffKey
              return (
                <article
                  key={record.actionRef}
                  data-delayed-resume-item={record.actionRef}
                  data-resume-status={record.status}
                  className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-line bg-surface-muted p-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-semibold text-ink">{record.actionRef}</span>
                      <span className="font-mono text-xs text-ink-muted">{record.auditRef}</span>
                    </div>
                    <span
                      className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium ${
                        record.status === 'post_reviewed'
                          ? 'bg-ok-soft text-ok'
                          : record.status === 'cancelled'
                            ? 'bg-danger-soft text-danger'
                            : record.status === 'executed_pending_post_review'
                              ? 'bg-info-soft text-info'
                              : 'bg-warn-soft text-warn'
                      }`}
                    >
                      {copy.resumeLifecycleStatuses[record.status]}
                    </span>
                  </div>

                  <dl className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-4">
                    <div>
                      <dt className="text-ink-muted">{copy.resume.effectiveAtColLabel}</dt>
                      <dd className="font-mono text-ink">{record.effectiveAtUtc8}</dd>
                    </div>
                    <div>
                      <dt className="text-ink-muted">{copy.resume.eligibleRefsColLabel}</dt>
                      <dd className="font-mono text-ink [overflow-wrap:anywhere]">{record.eligibleTenantRefs.join(', ')}</dd>
                    </div>
                    <div>
                      <dt className="text-ink-muted">{copy.resume.resumedSlotsColLabel}</dt>
                      <dd className="font-mono font-semibold text-ink tabular-nums">{record.totalRemainingActiveSlots}</dd>
                    </div>
                    <div>
                      <dt className="text-ink-muted">{copy.resume.initiatorColLabel}</dt>
                      <dd className="font-mono text-ink">{record.initiatorLabel}</dd>
                    </div>
                  </dl>

                  {record.status === 'cancelled' && record.cancelReason ? (
                    <div className="rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-xs text-ink-muted [overflow-wrap:anywhere]">
                      <span className="font-medium text-danger">{copy.resume.cancelledSummaryLabel}: </span>
                      {record.cancelReason} ({record.cancelledAtUtc8 ?? '—'})
                    </div>
                  ) : null}

                  {record.status === 'post_reviewed' && record.postReviewNote ? (
                    <div className="rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-xs text-ink-muted [overflow-wrap:anywhere]">
                      <span className="font-medium text-ok">{copy.resume.postReviewedSummaryLabel}: </span>
                      {record.postReviewNote} · {record.postReviewerLabel ?? '—'} ({record.postReviewedAtUtc8 ?? '—'})
                    </div>
                  ) : null}

                  {canWrite && record.status === 'delayed_pending' ? (
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <button
                        type="button"
                        data-resume-action="open-cancel-dialog"
                        onClick={() => handleOpenCancelDialog(record)}
                        className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-danger bg-surface px-4 py-2 text-xs font-medium text-danger hover:bg-danger-soft"
                      >
                        {copy.resume.openCancelButton}
                      </button>
                      <button
                        type="button"
                        data-resume-action="evaluate-due"
                        onClick={() => handleEvaluateDueMaturity(record)}
                        className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 py-2 text-xs font-medium text-ink hover:bg-surface-hover"
                      >
                        {copy.resume.evaluateDueButton}
                      </button>
                    </div>
                  ) : null}

                  {record.status === 'executed_pending_post_review' ? (
                    isInitiatorSelf ? (
                      <div
                        data-self-review-blocked="true"
                        className="rounded-[var(--radius-control)] border border-warn bg-warn-soft px-3.5 py-2.5 text-xs font-medium text-warn [overflow-wrap:anywhere]"
                      >
                        {copy.resume.selfReviewBlockedNotice}
                      </div>
                    ) : canWrite ? (
                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <button
                          type="button"
                          data-resume-action="open-post-review-dialog"
                          onClick={() => handleOpenPostReviewDialog(record)}
                          className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 py-2 text-xs font-medium text-on-brand hover:bg-brand-strong"
                        >
                          {copy.resume.openPostReviewButton}
                        </button>
                      </div>
                    ) : null
                  ) : null}
                  {record.stillPausedTenantRefs?.length ? (
                    <p data-resume-still-paused="" className="text-xs text-warn [overflow-wrap:anywhere]">
                      {copy.resume.stillPausedLabel}: {record.stillPausedTenantRefs.join(', ')}
                    </p>
                  ) : null}
                </article>
              )
            })}
          </div>
        )}
      </div>

      <AutomationConfirmDialog
        id="automation-resume-confirm-dialog"
        open={confirmResumeOpen}
        onOpenChange={setConfirmResumeOpen}
        title={copy.resume.confirmDialogTitle}
        description={copy.resume.confirmDialogDescription}
        closeLabel={copy.pause.dialogCloseLabel}
        preventDismiss={submittingResume}
        viewportMode={viewportMode}
      >
        {pendingResumeCheck ? (
          <div className="min-w-0 space-y-4">
            <dl className="space-y-2 rounded-[var(--radius-control)] border border-line bg-surface-muted p-3 text-xs">
              <div className="flex items-center justify-between gap-2">
                <dt className="text-ink-muted">{copy.resume.effectiveAtColLabel}</dt>
                <dd className="font-mono font-medium text-ink">{pendingResumeCheck.record.effectiveAtUtc8}</dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-ink-muted">{copy.resume.eligibleRefsColLabel}</dt>
                <dd className="font-mono font-medium text-ink [overflow-wrap:anywhere]">{pendingResumeCheck.requestPayload.eligibleTenantRefs.join(', ')}</dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-ink-muted">{copy.resume.totalResumableSlotsLabel}</dt>
                <dd className="font-mono font-semibold text-ink tabular-nums">{pendingResumeCheck.requestPayload.totalRemainingActiveSlots}</dd>
              </div>
            </dl>
            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                data-dialog-confirm="resume"
                disabled={submittingResume}
                onClick={() => {
                  void handleConfirmDelayedResume()
                }}
                className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 py-2 text-sm font-medium text-on-brand hover:bg-brand-strong disabled:opacity-50"
              >
                {copy.resume.confirmResumeAction}
              </button>
            </div>
          </div>
        ) : null}
      </AutomationConfirmDialog>

      <AutomationConfirmDialog
        id="automation-cancel-resume-dialog"
        open={cancellingRecord !== null}
        onOpenChange={(open) => {
          if (!open) setCancellingRecord(null)
        }}
        title={copy.resume.cancelDialogTitle}
        description={copy.resume.cancelDialogDescription}
        closeLabel={copy.pause.dialogCloseLabel}
        preventDismiss={submittingCancel}
        viewportMode={viewportMode}
      >
        <div className="min-w-0 space-y-4">
          {cancelError ? (
            <div
              id={cancelErrorId}
              role="alert"
              data-cancel-error={cancelError}
              className="rounded-[var(--radius-control)] border border-danger bg-danger-soft px-3 py-2 text-xs font-medium text-danger [overflow-wrap:anywhere]"
            >
              {copy.errors[cancelError]}
            </div>
          ) : null}
          <div className="min-w-0 space-y-1">
            <label htmlFor={cancelReasonId} className="block text-xs font-medium text-ink">
              {copy.resume.cancelReasonLabel}
            </label>
            <textarea
              id={cancelReasonId}
              ref={cancelReasonTextareaRef}
              name="cancelReason"
              rows={3}
              value={cancelReason}
              placeholder={copy.resume.cancelReasonPlaceholder}
              aria-invalid={cancelError ? 'true' : 'false'}
              aria-describedby={cancelError ? cancelErrorId : undefined}
              onChange={(e) => {
                cancelReasonValueRef.current = e.target.value
                setCancelReason(e.target.value)
                if (cancelError) setCancelError(null)
              }}
              className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
            />
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <button
              type="button"
              data-dialog-confirm="cancel-resume"
              disabled={submittingCancel}
              onClick={() => {
                void handleConfirmCancelSchedule()
              }}
              className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-danger px-4 py-2 text-sm font-medium text-on-brand hover:opacity-95 disabled:opacity-50"
            >
              {copy.resume.confirmCancelButton}
            </button>
          </div>
        </div>
      </AutomationConfirmDialog>

      <AutomationConfirmDialog
        id="automation-post-review-dialog"
        open={postReviewingRecord !== null}
        onOpenChange={(open) => {
          if (!open) setPostReviewingRecord(null)
        }}
        title={copy.resume.postReviewDialogTitle}
        description={copy.resume.postReviewDialogDescription}
        closeLabel={copy.pause.dialogCloseLabel}
        preventDismiss={submittingPostReview}
        viewportMode={viewportMode}
      >
        <div className="min-w-0 space-y-4">
          {postReviewError ? (
            <div
              id={postReviewErrorId}
              role="alert"
              data-post-review-error={postReviewError}
              className="rounded-[var(--radius-control)] border border-danger bg-danger-soft px-3 py-2 text-xs font-medium text-danger [overflow-wrap:anywhere]"
            >
              {copy.errors[postReviewError]}
            </div>
          ) : null}
          <div className="min-w-0 space-y-1">
            <label htmlFor={postReviewNoteId} className="block text-xs font-medium text-ink">
              {copy.resume.postReviewNoteLabel}
            </label>
            <textarea
              id={postReviewNoteId}
              ref={postReviewNoteTextareaRef}
              name="postReviewNote"
              rows={3}
              value={postReviewNote}
              placeholder={copy.resume.postReviewNotePlaceholder}
              aria-invalid={postReviewError ? 'true' : 'false'}
              aria-describedby={postReviewError ? postReviewErrorId : undefined}
              onChange={(e) => {
                postReviewNoteValueRef.current = e.target.value
                setPostReviewNote(e.target.value)
                if (postReviewError) setPostReviewError(null)
              }}
              className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
            />
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <button
              type="button"
              data-dialog-confirm="post-review"
              disabled={submittingPostReview}
              onClick={() => {
                void handleConfirmPostReview()
              }}
              className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 py-2 text-sm font-medium text-on-brand hover:bg-brand-strong disabled:opacity-50"
            >
              {copy.resume.confirmPostReviewButton}
            </button>
          </div>
        </div>
      </AutomationConfirmDialog>
    </section>
  )
}

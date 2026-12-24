'use client'

import { type FormEvent, useEffect, useId, useRef, useState } from 'react'
import { EnforcementDialog } from './enforcement-dialog'
import {
  approveHighRiskEnforcementReview,
  ENFORCEMENT_ACTION_KINDS,
  ENFORCEMENT_ACTIONS_ENDPOINT,
  ENFORCEMENT_POLICY_CODES,
  ENFORCEMENT_REVIEWS_ENDPOINT,
  ENFORCEMENT_TRIAGE_ENDPOINT,
  type EnforcementActionKind,
  type EnforcementExecutionReceipt,
  type EnforcementFilterParams,
  type EnforcementMessages,
  type EnforcementSnapshot,
  type EnforcementSubmitField,
  type EnforcementValidationErrorCode,
  filterQueueItems,
  isHighRiskEnforcementKind,
  type PendingEnforcementReviewItem,
  type ReviewGateMode,
  revokeHighRiskEnforcementReview,
  toStaffIdentityKey,
  triageReportQueueItemToTenant,
  validateAndSubmitEnforcementAction,
} from './enforcement-model'

export interface EnforcementTriagePanelProps {
  readonly copy: EnforcementMessages
  readonly snapshot: EnforcementSnapshot
  readonly filters: EnforcementFilterParams
  readonly canWrite: boolean
  readonly currentStaffId: string
  readonly currentStaffRole: string
  readonly expectedTotpCode?: string
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly nowProvider?: () => number
  readonly onSnapshotChange: (next: EnforcementSnapshot) => void
  readonly onAnnounce: (message: string) => void
  /** Set on the live page: every write is followed by a fresh read of the database. */
  readonly reloadAfterWrite?: () => Promise<void>
}

export function EnforcementTriagePanel({
  copy,
  snapshot,
  filters,
  canWrite,
  currentStaffId,
  currentStaffRole,
  expectedTotpCode,
  viewportMode = 'auto',
  nowProvider,
  onSnapshotChange,
  onAnnounce,
  reloadAfterWrite,
}: EnforcementTriagePanelProps) {
  const sectionHeadingId = useId()
  const triageFormHeadingId = useId()
  const triageQueueSelectId = useId()
  const triageTenantSelectId = useId()
  const triageErrorId = useId()

  const actionFormHeadingId = useId()
  const tenantSelectId = useId()
  const linkedQueueSelectId = useId()
  const policySelectId = useId()
  const targetPageId = useId()
  const delayMinutesId = useId()
  const merchantNoticeId = useId()
  const merchantNoticeHintId = useId()
  const internalReasonId = useId()
  const actionErrorId = useId()

  const totpInputId = useId()
  const reviewReasonId = useId()
  const totpErrorId = useId()
  const revokeReasonId = useId()
  const revokeErrorId = useId()

  const [triageQueueSafeKey, setTriageQueueSafeKey] = useState<string>(
    () => snapshot.queueItems.find((q) => q.boundTenantSafeKey === null)?.safeKey ?? snapshot.queueItems[0]?.safeKey ?? '',
  )
  const [triageTenantSafeKey, setTriageTenantSafeKey] = useState<string>(() => snapshot.tenants[0]?.safeKey ?? '')
  const [triageError, setTriageError] = useState<{
    readonly errorCode: EnforcementValidationErrorCode
    readonly field: 'queueItem' | 'tenant' | 'role'
  } | null>(null)
  const [submittingTriage, setSubmittingTriage] = useState(false)

  const [tenantSafeKey, setTenantSafeKey] = useState<string>(() => snapshot.tenants[0]?.safeKey ?? '')
  const [linkedQueueSafeKey, setLinkedQueueSafeKey] = useState<string>('')
  const [kind, setKind] = useState<EnforcementActionKind>('WARNING')
  const [policyCode, setPolicyCode] = useState<string>('')
  const [targetPagePath, setTargetPagePath] = useState<string>('')
  const [reviewMode, setReviewMode] = useState<ReviewGateMode>('SECOND_PERSON')
  const [delayMinutes, setDelayMinutes] = useState<string>('30')
  const [merchantNotice, setMerchantNotice] = useState<string>('')
  const [internalReason, setInternalReason] = useState<string>('')
  const [draftError, setDraftError] = useState<{
    readonly errorCode: EnforcementValidationErrorCode
    readonly field: EnforcementSubmitField
  } | null>(null)
  const [submittingAction, setSubmittingAction] = useState(false)

  const [activeReviewItem, setActiveReviewItem] = useState<PendingEnforcementReviewItem | null>(null)
  const [totpCode, setTotpCode] = useState<string>('')
  const [reviewReason, setReviewReason] = useState<string>('')
  const [totpError, setTotpError] = useState<{
    readonly errorCode: EnforcementValidationErrorCode
    readonly field: 'totp' | 'reviewReason' | 'role'
  } | null>(null)
  const [submittingTotp, setSubmittingTotp] = useState(false)

  const [revokingReviewItem, setRevokingReviewItem] = useState<PendingEnforcementReviewItem | null>(null)
  const [revokeReason, setRevokeReason] = useState<string>('')
  const [revokeError, setRevokeError] = useState<{
    readonly errorCode: EnforcementValidationErrorCode
    readonly field: 'revokeReason' | 'role'
  } | null>(null)
  const [submittingRevoke, setSubmittingRevoke] = useState(false)

  const [latestReceipt, setLatestReceipt] = useState<EnforcementExecutionReceipt | null>(null)

  const triageQueueSelectRef = useRef<HTMLSelectElement>(null)
  const triageTenantSelectRef = useRef<HTMLSelectElement>(null)
  const tenantSelectRef = useRef<HTMLSelectElement>(null)
  const policySelectRef = useRef<HTMLSelectElement>(null)
  const targetPageInputRef = useRef<HTMLInputElement>(null)
  const delayInputRef = useRef<HTMLInputElement>(null)
  const noticeInputRef = useRef<HTMLTextAreaElement>(null)
  const reasonInputRef = useRef<HTMLTextAreaElement>(null)
  const totpInputRef = useRef<HTMLInputElement>(null)
  const reviewReasonRef = useRef<HTMLTextAreaElement>(null)
  const revokeReasonRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    if (!tenantSafeKey && snapshot.tenants[0]) {
      setTenantSafeKey(snapshot.tenants[0].safeKey)
    }
    if (!triageTenantSafeKey && snapshot.tenants[0]) {
      setTriageTenantSafeKey(snapshot.tenants[0].safeKey)
    }
  }, [snapshot.tenants, tenantSafeKey, triageTenantSafeKey])

  const filteredQueueItems = filterQueueItems(snapshot.queueItems, filters)
  const currentStaffKey = toStaffIdentityKey(currentStaffId)
  const highRiskSelected = isHighRiskEnforcementKind(kind)

  const showDesktopTable = viewportMode !== 'mobile'
  const showMobileCards = viewportMode !== 'desktop'
  const desktopContainerClass = viewportMode === 'desktop' ? 'block' : 'hidden md:block'
  const mobileContainerClass = viewportMode === 'mobile' ? 'block' : 'md:hidden'

  function handleLoadQueueItemIntoForm(queueSafeKey: string) {
    const item = snapshot.queueItems.find((q) => q.safeKey === queueSafeKey)
    if (!item) return
    setTriageQueueSafeKey(item.safeKey)
    setLinkedQueueSafeKey(item.safeKey)
    if (item.boundTenantSafeKey) {
      setTenantSafeKey(item.boundTenantSafeKey)
      setTriageTenantSafeKey(item.boundTenantSafeKey)
    }
    setPolicyCode(item.category)
    setTargetPagePath(item.targetPagePath)
    setDraftError(null)
  }

  async function handleTriageSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submittingTriage) return

    const nowMs = nowProvider ? nowProvider() : Date.now()
    const check = triageReportQueueItemToTenant({
      snapshot,
      actorRole: currentStaffRole,
      queueItemSafeKey: triageQueueSafeKey,
      tenantSafeKey: triageTenantSafeKey,
      nowMs,
    })

    if (!check.ok) {
      setTriageError({ errorCode: check.errorCode, field: check.field })
      if (check.field === 'queueItem') triageQueueSelectRef.current?.focus()
      else if (check.field === 'tenant') triageTenantSelectRef.current?.focus()
      return
    }

    setSubmittingTriage(true)
    try {
      if (typeof fetch === 'function') {
        const resp = await fetch(ENFORCEMENT_TRIAGE_ENDPOINT, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            queueShortRef: check.updatedItem.shortRef,
            tenantShortRef: check.updatedItem.boundTenantShortRef,
            auditRef: check.auditRef,
          }),
        })
        if (!resp.ok) {
          setTriageError({ errorCode: 'WRITE_REQUEST_FAILED', field: 'role' })
          return
        }
      }

      setTriageError(null)
      await (reloadAfterWrite ? reloadAfterWrite() : onSnapshotChange(check.nextSnapshot))
      setLinkedQueueSafeKey(check.updatedItem.safeKey)
      if (check.updatedItem.boundTenantSafeKey) {
        setTenantSafeKey(check.updatedItem.boundTenantSafeKey)
      }
      setTargetPagePath(check.updatedItem.targetPagePath)
      onAnnounce(copy.liveAnnouncer.reportTriaged)
    } catch {
      setTriageError({ errorCode: 'WRITE_REQUEST_FAILED', field: 'role' })
    } finally {
      setSubmittingTriage(false)
    }
  }

  async function handleEnforcementSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submittingAction) return

    const nowMs = nowProvider ? nowProvider() : Date.now()
    const validation = validateAndSubmitEnforcementAction({
      snapshot,
      actorStaffId: currentStaffId,
      actorRole: currentStaffRole,
      tenantSafeKey,
      linkedQueueSafeKey,
      kind,
      policyCode,
      targetPagePath,
      merchantNotice,
      internalReason,
      reviewMode,
      delayMinutes,
      nowMs,
    })

    if (!validation.ok) {
      setDraftError({ errorCode: validation.errorCode, field: validation.field })
      if (validation.field === 'tenant') tenantSelectRef.current?.focus()
      else if (validation.field === 'policyCode') policySelectRef.current?.focus()
      else if (validation.field === 'targetPagePath') targetPageInputRef.current?.focus()
      else if (validation.field === 'scheduledEffectiveAt') delayInputRef.current?.focus()
      else if (validation.field === 'merchantNotice') noticeInputRef.current?.focus()
      else if (validation.field === 'internalReason') reasonInputRef.current?.focus()
      return
    }

    // 高危处置（SITE_FREEZE / SERVICE_TERMINATION）：自动进入双人复核或延时生效闸门，绝不直接发出 ACTIVE 处置写请求
    if (validation.requiresReviewGate && !reloadAfterWrite) {
      setDraftError(null)
      onSnapshotChange(validation.nextSnapshot)
      setMerchantNotice('')
      setInternalReason('')
      onAnnounce(copy.liveAnnouncer.reviewQueued)
      return
    }

    setSubmittingAction(true)
    try {
      const pending = validation.pendingReview
      const draft = validation.activeRecord ?? (pending && { ...pending, shortRef: pending.proposedEnforcementShortRef })
      let serverRefs: { enforcementShortRef?: string; auditRef?: string } = {}
      if (typeof fetch === 'function' && draft) {
        const resp = await fetch(ENFORCEMENT_ACTIONS_ENDPOINT, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            enforcementShortRef: draft.shortRef,
            auditRef: draft.auditRef,
            tenantShortRef: draft.tenantShortRef,
            linkedQueueShortRef: draft.linkedQueueShortRef,
            kind: draft.kind,
            policyCode: draft.policyCode,
            targetPagePath: draft.targetPagePath,
            merchantNotice: draft.merchantNotice,
            internalReason: draft.internalReason,
            ...(pending ? { reviewMode: pending.reviewMode, scheduledEffectiveAtMs: pending.scheduledEffectiveAtMs } : {}),
          }),
        })
        if (!resp.ok) {
          setDraftError({ errorCode: 'WRITE_REQUEST_FAILED', field: 'role' })
          return
        }
        if (reloadAfterWrite) serverRefs = (await resp.json()) as typeof serverRefs
      }

      setDraftError(null)
      await (reloadAfterWrite ? reloadAfterWrite() : onSnapshotChange(validation.nextSnapshot))
      // A request waiting for the second person is not an executed action: no receipt, the queue shows it
      if (!pending) {
        setLatestReceipt({
          ...validation.receipt,
          ...(serverRefs.enforcementShortRef ? { receiptRef: serverRefs.enforcementShortRef, enforcementShortRef: serverRefs.enforcementShortRef } : {}),
          ...(serverRefs.auditRef ? { auditRef: serverRefs.auditRef } : {}),
        })
      }
      setMerchantNotice('')
      setInternalReason('')
      onAnnounce(pending ? copy.liveAnnouncer.reviewQueued : copy.liveAnnouncer.enforcementActivated)
    } catch {
      setDraftError({ errorCode: 'WRITE_REQUEST_FAILED', field: 'role' })
    } finally {
      setSubmittingAction(false)
    }
  }

  async function handleTotpApproveSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!activeReviewItem || submittingTotp) return

    const nowMs = nowProvider ? nowProvider() : Date.now()
    const check = approveHighRiskEnforcementReview({
      snapshot,
      reviewId: activeReviewItem.reviewId,
      reviewerStaffId: currentStaffId,
      reviewerRole: currentStaffRole,
      totpCode,
      expectedTotpCode,
      reviewReason,
      nowMs,
    })

    if (!check.ok) {
      setTotpError({ errorCode: check.errorCode, field: check.field })
      if (check.field === 'totp') totpInputRef.current?.focus()
      else if (check.field === 'reviewReason') reviewReasonRef.current?.focus()
      return
    }

    setSubmittingTotp(true)
    try {
      let receipt = check.receipt
      if (typeof fetch === 'function') {
        const resp = await fetch(ENFORCEMENT_REVIEWS_ENDPOINT, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            reviewId: activeReviewItem.reviewId,
            enforcementShortRef: check.activeRecord.shortRef,
            auditRef: check.activeRecord.auditRef,
            tenantShortRef: check.activeRecord.tenantShortRef,
            kind: check.activeRecord.kind,
            policyCode: check.activeRecord.policyCode,
            reviewReason: reviewReason.trim(),
            totpCode: totpCode.trim(),
          }),
        })
        if (!resp.ok) {
          setTotpError(resp.status === 403 ? { errorCode: 'TOTP_REJECTED', field: 'totp' } : { errorCode: 'WRITE_REQUEST_FAILED', field: 'role' })
          return
        }
        if (reloadAfterWrite) {
          const refs = (await resp.json()) as { enforcementShortRef: string; auditRef: string }
          receipt = { ...receipt, ...refs, receiptRef: refs.enforcementShortRef }
        }
      }

      await (reloadAfterWrite ? reloadAfterWrite() : onSnapshotChange(check.nextSnapshot))
      setLatestReceipt(receipt)
      setTotpError(null)
      setTotpCode('')
      setReviewReason('')
      setActiveReviewItem(null)
      onAnnounce(copy.liveAnnouncer.reviewApproved)
    } catch {
      setTotpError({ errorCode: 'WRITE_REQUEST_FAILED', field: 'role' })
    } finally {
      setSubmittingTotp(false)
    }
  }

  async function handleRevokeSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!revokingReviewItem || submittingRevoke) return

    const check = revokeHighRiskEnforcementReview({
      snapshot,
      reviewId: revokingReviewItem.reviewId,
      actorRole: currentStaffRole,
      revokeReason,
    })

    if (!check.ok) {
      setRevokeError({ errorCode: check.errorCode, field: check.field })
      if (check.field === 'revokeReason') revokeReasonRef.current?.focus()
      return
    }

    setSubmittingRevoke(true)
    try {
      if (typeof fetch === 'function') {
        const resp = await fetch(`${ENFORCEMENT_REVIEWS_ENDPOINT}/revoke`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            reviewId: revokingReviewItem.reviewId,
            revokeReason: revokeReason.trim(),
          }),
        })
        if (!resp.ok) {
          setRevokeError({ errorCode: 'WRITE_REQUEST_FAILED', field: 'role' })
          return
        }
      }

      await (reloadAfterWrite ? reloadAfterWrite() : onSnapshotChange(check.nextSnapshot))
      setRevokeError(null)
      setRevokeReason('')
      setRevokingReviewItem(null)
      onAnnounce(copy.liveAnnouncer.reviewRevoked)
    } catch {
      setRevokeError({ errorCode: 'WRITE_REQUEST_FAILED', field: 'role' })
    } finally {
      setSubmittingRevoke(false)
    }
  }

  return (
    <section
      data-enforcement-triage-panel=""
      aria-labelledby={sectionHeadingId}
      className="min-w-0 space-y-6 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="min-w-0 space-y-1">
        <h2 id={sectionHeadingId} className="type-h2 text-ink [overflow-wrap:anywhere]">
          {copy.triage.sectionTitle}
        </h2>
        <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.triage.sectionSubtitle}</p>
      </div>

      {showDesktopTable ? (
        <div className={`${desktopContainerClass} overflow-x-auto rounded-[var(--radius-control)] border border-line`}>
          <table className="w-full min-w-full border-collapse text-left text-sm">
            <caption className="border-b border-line bg-surface-muted px-4 py-2.5 text-left text-xs font-medium text-ink-muted">
              {copy.triage.queueTableCaption}
            </caption>
            <thead className="border-b border-line bg-surface-muted text-xs font-medium text-ink-muted">
              <tr>
                <th scope="col" className="px-4 py-3">
                  {copy.triage.cols.queueRef}
                </th>
                <th scope="col" className="px-4 py-3">
                  {copy.triage.cols.source}
                </th>
                <th scope="col" className="px-4 py-3">
                  {copy.triage.cols.category}
                </th>
                <th scope="col" className="px-4 py-3">
                  {copy.triage.cols.tenant}
                </th>
                <th scope="col" className="px-4 py-3">
                  {copy.triage.cols.targetPath}
                </th>
                <th scope="col" className="px-4 py-3">
                  {copy.triage.cols.status}
                </th>
                <th scope="col" className="px-4 py-3">
                  {copy.triage.cols.receivedAt}
                </th>
                {canWrite ? (
                  <th scope="col" className="px-4 py-3">
                    {copy.triage.cols.actions}
                  </th>
                ) : null}
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {filteredQueueItems.map((item) => (
                <tr key={item.safeKey} data-queue-item={item.safeKey} data-queue-status={item.status} className="align-top">
                  <td className="px-4 py-3 font-mono text-xs text-ink">
                    <div>{item.shortRef}</div>
                    <div className="text-ink-muted">{item.reportShortRef}</div>
                  </td>
                  <td className="px-4 py-3 text-xs text-ink">{copy.sources[item.source]}</td>
                  <td className="px-4 py-3 text-xs text-ink">
                    <div className="font-medium">{copy.categories[item.category]}</div>
                    <p className="mt-0.5 max-w-xs text-ink-muted [overflow-wrap:anywhere]">{item.categorySummary}</p>
                  </td>
                  <td className="px-4 py-3 text-xs">
                    {item.boundTenantShortRef ? (
                      <div className="space-y-0.5">
                        <div className="font-mono font-medium text-ink">{item.boundTenantShortRef}</div>
                        <div className="text-ink-muted [overflow-wrap:anywhere]">{item.boundTenantName}</div>
                      </div>
                    ) : (
                      <span className="inline-flex rounded-[var(--radius-pill)] bg-warn-soft px-2.5 py-1 text-xs font-medium text-warn">
                        {copy.triage.unboundBadge}
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3 font-mono text-xs text-ink-muted [overflow-wrap:anywhere]">{item.targetHostPath}</td>
                  <td className="px-4 py-3 text-xs font-medium text-ink">{copy.queueStatuses[item.status]}</td>
                  <td className="px-4 py-3 font-mono text-xs text-ink-muted">{item.receivedAtUtc8}</td>
                  {canWrite ? (
                    <td className="px-4 py-3">
                      {item.status !== 'CLOSED' ? (
                        <button
                          type="button"
                          data-queue-action="select-for-triage"
                          onClick={() => handleLoadQueueItemIntoForm(item.safeKey)}
                          className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-1.5 text-xs font-medium text-ink hover:bg-surface-hover"
                        >
                          {copy.triage.selectQueueAction}
                        </button>
                      ) : null}
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {showMobileCards ? (
        <div className={`${mobileContainerClass} space-y-3`}>
          {filteredQueueItems.map((item) => (
            <article
              key={item.safeKey}
              data-mobile-card="queue-item"
              data-queue-item={item.safeKey}
              data-queue-status={item.status}
              className="min-w-0 space-y-2.5 rounded-[var(--radius-control)] border border-line bg-surface-muted p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-mono text-xs font-semibold text-ink">
                  {item.shortRef} · {item.reportShortRef}
                </span>
                <span className="rounded-[var(--radius-pill)] bg-surface px-2.5 py-0.5 text-xs font-medium text-ink">{copy.queueStatuses[item.status]}</span>
              </div>
              <div className="text-xs font-medium text-ink">
                {copy.sources[item.source]} · {copy.categories[item.category]}
              </div>
              <p className="text-xs text-ink-muted [overflow-wrap:anywhere]">{item.categorySummary}</p>
              <div className="font-mono text-xs text-ink-muted [overflow-wrap:anywhere]">{item.targetHostPath}</div>
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span>{item.boundTenantShortRef ? `${item.boundTenantShortRef} · ${item.boundTenantName ?? ''}` : copy.triage.unboundBadge}</span>
                <span className="font-mono text-ink-muted">{item.receivedAtUtc8}</span>
              </div>
              {canWrite && item.status !== 'CLOSED' ? (
                <button
                  type="button"
                  data-queue-action="select-for-triage"
                  onClick={() => handleLoadQueueItemIntoForm(item.safeKey)}
                  className="ui-interactive ui-press-outline inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-xs font-medium text-ink hover:bg-surface-hover"
                >
                  {copy.triage.selectQueueAction}
                </button>
              ) : null}
            </article>
          ))}
        </div>
      ) : null}

      {canWrite ? (
        <form
          method="POST"
          action={ENFORCEMENT_TRIAGE_ENDPOINT}
          data-report-triage-form=""
          aria-labelledby={triageFormHeadingId}
          onSubmit={handleTriageSubmit}
          className="min-w-0 space-y-4 rounded-[var(--radius-control)] border border-line bg-surface-muted p-4"
        >
          <h3 id={triageFormHeadingId} className="type-h3 text-ink">
            {copy.triage.triageFormTitle}
          </h3>

          {triageError ? (
            <div
              id={triageErrorId}
              role="alert"
              data-triage-error={triageError.errorCode}
              className="rounded-[var(--radius-control)] border border-danger bg-danger-soft px-3.5 py-2.5 text-xs font-medium text-danger [overflow-wrap:anywhere]"
            >
              {copy.errors[triageError.errorCode]}
            </div>
          ) : null}

          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <div className="min-w-0 space-y-1">
              <label htmlFor={triageQueueSelectId} className="block text-xs font-medium text-ink">
                {copy.triage.triageQueueLabel}
              </label>
              <select
                id={triageQueueSelectId}
                ref={triageQueueSelectRef}
                name="triageQueueSafeKey"
                value={triageQueueSafeKey}
                aria-invalid={triageError?.field === 'queueItem' ? 'true' : 'false'}
                aria-describedby={triageError?.field === 'queueItem' ? triageErrorId : undefined}
                onChange={(e) => {
                  setTriageQueueSafeKey(e.target.value)
                  if (triageError?.field === 'queueItem') setTriageError(null)
                }}
                className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
              >
                <option value="">{copy.triage.triageQueuePlaceholder}</option>
                {snapshot.queueItems
                  .filter((q) => q.status !== 'CLOSED')
                  .map((q) => (
                    <option key={q.safeKey} value={q.safeKey}>
                      {q.shortRef} · {copy.categories[q.category]} ({q.boundTenantShortRef ?? copy.triage.unboundBadge})
                    </option>
                  ))}
              </select>
            </div>

            <div className="min-w-0 space-y-1">
              <label htmlFor={triageTenantSelectId} className="block text-xs font-medium text-ink">
                {copy.triage.triageTenantLabel}
              </label>
              <select
                id={triageTenantSelectId}
                ref={triageTenantSelectRef}
                name="triageTenantSafeKey"
                value={triageTenantSafeKey}
                aria-invalid={triageError?.field === 'tenant' ? 'true' : 'false'}
                aria-describedby={triageError?.field === 'tenant' ? triageErrorId : undefined}
                onChange={(e) => {
                  setTriageTenantSafeKey(e.target.value)
                  if (triageError?.field === 'tenant') setTriageError(null)
                }}
                className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
              >
                <option value="">{copy.triage.triageTenantPlaceholder}</option>
                {snapshot.tenants.map((tenant) => (
                  <option key={tenant.safeKey} value={tenant.safeKey}>
                    {tenant.shortRef} · {tenant.tenantName}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-end">
              <button
                type="submit"
                disabled={submittingTriage}
                className="ui-interactive ui-press-outline inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-ink hover:bg-surface-hover disabled:opacity-50"
              >
                {copy.triage.triageSubmitButton}
              </button>
            </div>
          </div>
        </form>
      ) : null}

      {canWrite ? (
        <form
          method="POST"
          action={ENFORCEMENT_ACTIONS_ENDPOINT}
          data-enforcement-action-form=""
          aria-labelledby={actionFormHeadingId}
          onSubmit={handleEnforcementSubmit}
          className="min-w-0 space-y-5 rounded-[var(--radius-control)] border border-line bg-surface p-5"
        >
          <h3 id={actionFormHeadingId} className="type-h3 text-ink">
            {copy.triage.actionFormTitle}
          </h3>

          {draftError ? (
            <div
              id={actionErrorId}
              role="alert"
              data-enforcement-error={draftError.errorCode}
              className="rounded-[var(--radius-control)] border border-danger bg-danger-soft px-4 py-3 text-xs font-medium text-danger [overflow-wrap:anywhere]"
            >
              {copy.errors[draftError.errorCode]}
            </div>
          ) : null}

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div className="min-w-0 space-y-1">
              <label htmlFor={tenantSelectId} className="block text-xs font-medium text-ink">
                {copy.triage.tenantLabel}
              </label>
              <select
                id={tenantSelectId}
                ref={tenantSelectRef}
                name="tenantSafeKey"
                value={tenantSafeKey}
                aria-invalid={draftError?.field === 'tenant' ? 'true' : 'false'}
                aria-describedby={draftError?.field === 'tenant' ? actionErrorId : undefined}
                onChange={(e) => {
                  setTenantSafeKey(e.target.value)
                  if (draftError?.field === 'tenant') setDraftError(null)
                }}
                className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
              >
                {snapshot.tenants.map((tenant) => (
                  <option key={tenant.safeKey} value={tenant.safeKey}>
                    {tenant.shortRef} · {tenant.tenantName} ({copy.siteStatuses[tenant.siteStatus]})
                  </option>
                ))}
              </select>
            </div>

            <div className="min-w-0 space-y-1">
              <label htmlFor={linkedQueueSelectId} className="block text-xs font-medium text-ink">
                {copy.triage.linkedQueueLabel}
              </label>
              <select
                id={linkedQueueSelectId}
                name="linkedQueueSafeKey"
                value={linkedQueueSafeKey}
                onChange={(e) => {
                  const nextKey = e.target.value
                  setLinkedQueueSafeKey(nextKey)
                  const matched = snapshot.queueItems.find((q) => q.safeKey === nextKey)
                  if (matched?.boundTenantSafeKey) {
                    setTenantSafeKey(matched.boundTenantSafeKey)
                  }
                  if (matched && !targetPagePath) {
                    setTargetPagePath(matched.targetPagePath)
                  }
                }}
                className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
              >
                <option value="">{copy.triage.noLinkedQueueOption}</option>
                {snapshot.queueItems
                  .filter((q) => q.status !== 'CLOSED')
                  .map((q) => (
                    <option key={q.safeKey} value={q.safeKey}>
                      {q.shortRef} · {copy.categories[q.category]}
                    </option>
                  ))}
              </select>
            </div>
          </div>

          <fieldset className="min-w-0 space-y-2">
            <legend className="text-xs font-medium text-ink">{copy.triage.kindLegend}</legend>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {ENFORCEMENT_ACTION_KINDS.map((optionKind) => {
                const isHigh = isHighRiskEnforcementKind(optionKind)
                const checked = kind === optionKind
                const unavailable = Boolean(reloadAfterWrite) && (optionKind === 'PAGE_TAKEDOWN' || optionKind === 'SERVICE_TERMINATION')
                return (
                  <label
                    key={optionKind}
                    className={`ui-interactive flex min-h-11 cursor-pointer items-center justify-between gap-2 rounded-[var(--radius-control)] border px-3.5 py-2.5 text-sm ${
                      checked ? 'border-brand bg-brand-soft text-ink' : 'border-line bg-canvas text-ink hover:bg-surface-hover'
                    }`}
                  >
                    <span className="flex items-center gap-2 font-medium">
                      <input
                        type="radio"
                        name="kind"
                        value={optionKind}
                        checked={checked}
                        disabled={unavailable}
                        onChange={() => {
                          setKind(optionKind)
                          if (draftError?.field === 'kind' || draftError?.field === 'targetPagePath') {
                            setDraftError(null)
                          }
                        }}
                        className="accent-brand"
                      />
                      <span>{copy.kinds[optionKind]}</span>
                    </span>
                    <span
                      className={`rounded-[var(--radius-pill)] px-2 py-0.5 text-xs font-medium ${
                        isHigh ? 'bg-danger-soft text-danger' : 'bg-info-soft text-info'
                      }`}
                    >
                      {unavailable ? copy.triage.unavailableTag : isHigh ? copy.triage.highRiskTag : copy.triage.standardRiskTag}
                    </span>
                  </label>
                )
              })}
            </div>
          </fieldset>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div className="min-w-0 space-y-1">
              <label htmlFor={policySelectId} className="block text-xs font-medium text-ink">
                {copy.triage.policyCodeLabel}
              </label>
              <select
                id={policySelectId}
                ref={policySelectRef}
                name="policyCode"
                value={policyCode}
                aria-invalid={draftError?.field === 'policyCode' ? 'true' : 'false'}
                aria-describedby={draftError?.field === 'policyCode' ? actionErrorId : undefined}
                onChange={(e) => {
                  setPolicyCode(e.target.value)
                  if (draftError?.field === 'policyCode') setDraftError(null)
                }}
                className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
              >
                <option value="">{copy.triage.policyCodePlaceholder}</option>
                {ENFORCEMENT_POLICY_CODES.map((code) => (
                  <option key={code} value={code}>
                    {code} · {copy.categories[code]}
                  </option>
                ))}
              </select>
            </div>

            {kind === 'PAGE_TAKEDOWN' ? (
              <div className="min-w-0 space-y-1">
                <label htmlFor={targetPageId} className="block text-xs font-medium text-ink">
                  {copy.triage.targetPagePathLabel}
                </label>
                <input
                  id={targetPageId}
                  ref={targetPageInputRef}
                  type="text"
                  name="targetPagePath"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={targetPagePath}
                  placeholder={copy.triage.targetPagePathPlaceholder}
                  aria-invalid={draftError?.field === 'targetPagePath' ? 'true' : 'false'}
                  aria-describedby={draftError?.field === 'targetPagePath' ? actionErrorId : undefined}
                  onChange={(e) => {
                    setTargetPagePath(e.target.value)
                    if (draftError?.field === 'targetPagePath') setDraftError(null)
                  }}
                  className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 font-mono text-sm text-ink"
                />
              </div>
            ) : null}
          </div>

          {highRiskSelected ? (
            <div className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-warn bg-warn-soft p-4">
              <fieldset className="min-w-0 space-y-2">
                <legend className="text-xs font-semibold text-warn">{copy.triage.reviewModeLegend}</legend>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <label className="flex min-h-11 cursor-pointer items-center gap-2 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-xs font-medium text-ink">
                    <input
                      type="radio"
                      name="reviewMode"
                      value="SECOND_PERSON"
                      checked={reviewMode === 'SECOND_PERSON'}
                      onChange={() => {
                        setReviewMode('SECOND_PERSON')
                        if (draftError?.field === 'scheduledEffectiveAt') setDraftError(null)
                      }}
                      className="accent-brand"
                    />
                    <span>{copy.triage.reviewModeSecondPerson}</span>
                  </label>
                  <label className="flex min-h-11 cursor-pointer items-center gap-2 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-xs font-medium text-ink">
                    <input
                      type="radio"
                      name="reviewMode"
                      value="DELAYED"
                      checked={reviewMode === 'DELAYED'}
                      disabled={Boolean(reloadAfterWrite)}
                      onChange={() => setReviewMode('DELAYED')}
                      className="accent-brand"
                    />
                    <span>
                      {copy.triage.reviewModeDelayed}
                      {reloadAfterWrite ? ` · ${copy.triage.unavailableTag}` : ''}
                    </span>
                  </label>
                </div>
              </fieldset>

              {reviewMode === 'DELAYED' ? (
                <div className="min-w-0 space-y-1">
                  <label htmlFor={delayMinutesId} className="block text-xs font-medium text-ink">
                    {copy.triage.delayMinutesLabel}
                  </label>
                  <input
                    id={delayMinutesId}
                    ref={delayInputRef}
                    type="text"
                    inputMode="numeric"
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    name="delayMinutes"
                    value={delayMinutes}
                    aria-invalid={draftError?.field === 'scheduledEffectiveAt' ? 'true' : 'false'}
                    aria-describedby={draftError?.field === 'scheduledEffectiveAt' ? actionErrorId : undefined}
                    onChange={(e) => {
                      setDelayMinutes(e.target.value)
                      if (draftError?.field === 'scheduledEffectiveAt') setDraftError(null)
                    }}
                    className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 font-mono text-sm text-ink"
                  />
                  <p className="text-xs text-ink-muted">{copy.triage.delayMinutesHint}</p>
                </div>
              ) : null}
            </div>
          ) : null}

          <div className="min-w-0 space-y-1">
            <label htmlFor={merchantNoticeId} className="block text-xs font-medium text-ink">
              {copy.triage.merchantNoticeLabel}
            </label>
            <textarea
              id={merchantNoticeId}
              ref={noticeInputRef}
              name="merchantNotice"
              rows={3}
              value={merchantNotice}
              placeholder={copy.triage.merchantNoticePlaceholder}
              aria-invalid={draftError?.field === 'merchantNotice' ? 'true' : 'false'}
              aria-describedby={draftError?.field === 'merchantNotice' ? `${merchantNoticeHintId} ${actionErrorId}` : merchantNoticeHintId}
              onChange={(e) => {
                setMerchantNotice(e.target.value)
                if (draftError?.field === 'merchantNotice') setDraftError(null)
              }}
              className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
            />
            <p id={merchantNoticeHintId} className="text-xs text-ink-muted">
              {copy.triage.merchantNoticeHint}
            </p>
          </div>

          <div className="min-w-0 space-y-1">
            <label htmlFor={internalReasonId} className="block text-xs font-medium text-ink">
              {copy.triage.internalReasonLabel}
            </label>
            <textarea
              id={internalReasonId}
              ref={reasonInputRef}
              name="internalReason"
              rows={2}
              value={internalReason}
              placeholder={copy.triage.internalReasonPlaceholder}
              aria-invalid={draftError?.field === 'internalReason' ? 'true' : 'false'}
              aria-describedby={draftError?.field === 'internalReason' ? actionErrorId : undefined}
              onChange={(e) => {
                setInternalReason(e.target.value)
                if (draftError?.field === 'internalReason') setDraftError(null)
              }}
              className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
            />
          </div>

          <div>
            <button
              type="submit"
              disabled={submittingAction}
              className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-5 py-2.5 text-sm font-medium text-on-brand hover:bg-brand-strong disabled:opacity-50"
            >
              {highRiskSelected ? copy.triage.submitHighRiskButton : copy.triage.submitStandardButton}
            </button>
          </div>
        </form>
      ) : null}

      <div data-pending-review-queue="" className="min-w-0 space-y-3">
        <h3 className="type-h3 text-ink">{copy.triage.pendingQueueTitle}</h3>
        {snapshot.pendingReviews.length === 0 ? (
          <p className="rounded-[var(--radius-control)] border border-line bg-surface-muted px-4 py-3 text-xs text-ink-muted">{copy.triage.pendingEmptyHint}</p>
        ) : (
          <div className="space-y-3">
            {snapshot.pendingReviews.map((review) => {
              const isSelfInitiated = review.initiatorStaffKey === currentStaffKey
              return (
                <article
                  key={review.reviewId}
                  data-pending-enforcement-review={review.safeKey}
                  data-review-status={review.status}
                  className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-warn bg-warn-soft p-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="font-mono text-xs font-semibold text-ink">
                      {review.reviewId} · {review.auditRef} · {review.tenantShortRef}
                    </div>
                    <span className="rounded-[var(--radius-pill)] bg-surface px-2.5 py-1 text-xs font-medium text-warn">
                      {copy.reviewStatuses[review.status]}
                    </span>
                  </div>

                  <div className="text-xs text-ink [overflow-wrap:anywhere]">
                    <span className="font-semibold">{copy.kinds[review.kind]}</span> · {review.policyCode} · {review.tenantName}
                    {review.scheduledEffectiveAtUtc8 ? ` · ${review.scheduledEffectiveAtUtc8}` : ''}
                  </div>
                  <p className="text-xs text-ink-muted [overflow-wrap:anywhere]">{review.merchantNotice}</p>

                  {isSelfInitiated ? (
                    <p
                      data-self-review-blocked="true"
                      className="rounded-[var(--radius-control)] border border-warn bg-surface px-3 py-2 text-xs font-medium text-warn [overflow-wrap:anywhere]"
                    >
                      {copy.triage.selfReviewBlockedNotice}
                    </p>
                  ) : null}

                  {canWrite ? (
                    <div className="flex flex-wrap items-center gap-2.5">
                      {!isSelfInitiated ? (
                        <button
                          type="button"
                          data-enforcement-review-action="open-totp-approve"
                          onClick={() => {
                            setActiveReviewItem(review)
                            setTotpCode('')
                            setReviewReason('')
                            setTotpError(null)
                          }}
                          className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 py-2 text-xs font-medium text-on-brand hover:bg-brand-strong"
                        >
                          {copy.triage.approveWithTotpButton}
                        </button>
                      ) : null}
                      <button
                        type="button"
                        data-enforcement-review-action="open-revoke-dialog"
                        onClick={() => {
                          setRevokingReviewItem(review)
                          setRevokeReason('')
                          setRevokeError(null)
                        }}
                        className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 py-2 text-xs font-medium text-ink hover:bg-surface-hover"
                      >
                        {copy.triage.revokeReviewButton}
                      </button>
                    </div>
                  ) : null}
                </article>
              )
            })}
          </div>
        )}
      </div>

      {latestReceipt ? (
        <section
          data-enforcement-execution-receipt={latestReceipt.receiptRef}
          aria-label={copy.receipt.executionTitle}
          className="min-w-0 space-y-2.5 rounded-[var(--radius-control)] border border-ok bg-ok-soft p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="type-h3 font-semibold text-ok">{copy.receipt.executionTitle}</h3>
            <span className="font-mono text-xs font-semibold text-ink">
              {copy.receipt.auditRefLabel}: {latestReceipt.auditRef}
            </span>
          </div>
          <div className="grid grid-cols-1 gap-2 text-xs text-ink sm:grid-cols-2">
            <div>
              <span className="font-medium">{copy.receipt.enforcementRefLabel}: </span>
              <span className="font-mono">{latestReceipt.enforcementShortRef}</span>
            </div>
            <div>
              <span className="font-medium">{copy.receipt.tenantLabel}: </span>
              <span>
                {latestReceipt.tenantShortRef} · {latestReceipt.tenantName}
              </span>
            </div>
            <div>
              <span className="font-medium">{copy.receipt.actionKindLabel}: </span>
              <span>
                {copy.kinds[latestReceipt.kind]} ({latestReceipt.policyCode})
              </span>
            </div>
            <div>
              <span className="font-medium">{copy.receipt.timestampLabel}: </span>
              <span className="font-mono">{latestReceipt.timestampUtc8}</span>
            </div>
          </div>
          <p className="rounded-[var(--radius-control)] bg-surface px-3 py-2 text-xs font-medium text-ink [overflow-wrap:anywhere]">
            {copy.receipt.singleAppealNotice}
          </p>
        </section>
      ) : null}

      <EnforcementDialog
        id="enforcement-totp-review-dialog"
        open={activeReviewItem !== null}
        onOpenChange={(open) => {
          if (!open) {
            setActiveReviewItem(null)
            setTotpError(null)
          }
        }}
        title={copy.triage.totpDialogTitle}
        description={copy.triage.totpDialogDescription}
        closeLabel={copy.triage.dialogCloseLabel}
        preventDismiss={submittingTotp}
        viewportMode={viewportMode}
      >
        <form method="POST" action={ENFORCEMENT_REVIEWS_ENDPOINT} onSubmit={handleTotpApproveSubmit} className="space-y-4">
          {totpError ? (
            <div
              id={totpErrorId}
              role="alert"
              data-totp-error={totpError.errorCode}
              className="rounded-[var(--radius-control)] border border-danger bg-danger-soft px-3.5 py-2.5 text-xs font-medium text-danger [overflow-wrap:anywhere]"
            >
              {copy.errors[totpError.errorCode]}
            </div>
          ) : null}

          <div className="min-w-0 space-y-1">
            <label htmlFor={totpInputId} className="block text-xs font-medium text-ink">
              {copy.triage.totpCodeLabel}
            </label>
            <input
              id={totpInputId}
              ref={totpInputRef}
              type="text"
              name="totpCode"
              inputMode="numeric"
              autoComplete="one-time-code"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={6}
              value={totpCode}
              placeholder={copy.triage.totpCodePlaceholder}
              aria-invalid={totpError?.field === 'totp' ? 'true' : 'false'}
              aria-describedby={totpError?.field === 'totp' ? totpErrorId : undefined}
              onChange={(e) => {
                setTotpCode(e.target.value)
                if (totpError?.field === 'totp') setTotpError(null)
              }}
              className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 font-mono text-base tracking-widest text-ink"
            />
          </div>

          <div className="min-w-0 space-y-1">
            <label htmlFor={reviewReasonId} className="block text-xs font-medium text-ink">
              {copy.triage.reviewReasonLabel}
            </label>
            <textarea
              id={reviewReasonId}
              ref={reviewReasonRef}
              name="reviewReason"
              rows={3}
              value={reviewReason}
              placeholder={copy.triage.reviewReasonPlaceholder}
              aria-invalid={totpError?.field === 'reviewReason' ? 'true' : 'false'}
              aria-describedby={totpError?.field === 'reviewReason' ? totpErrorId : undefined}
              onChange={(e) => {
                setReviewReason(e.target.value)
                if (totpError?.field === 'reviewReason') setTotpError(null)
              }}
              className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
            />
          </div>

          <div className="flex flex-wrap justify-end gap-2">
            <button
              type="submit"
              disabled={submittingTotp}
              className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 py-2 text-sm font-medium text-on-brand hover:bg-brand-strong disabled:opacity-50"
            >
              {copy.triage.confirmTotpApproveButton}
            </button>
          </div>
        </form>
      </EnforcementDialog>

      <EnforcementDialog
        id="enforcement-revoke-review-dialog"
        open={revokingReviewItem !== null}
        onOpenChange={(open) => {
          if (!open) {
            setRevokingReviewItem(null)
            setRevokeError(null)
          }
        }}
        title={copy.triage.revokeDialogTitle}
        description={copy.triage.revokeDialogDescription}
        closeLabel={copy.triage.dialogCloseLabel}
        preventDismiss={submittingRevoke}
        viewportMode={viewportMode}
      >
        <form method="POST" action={`${ENFORCEMENT_REVIEWS_ENDPOINT}/revoke`} onSubmit={handleRevokeSubmit} className="space-y-4">
          {revokeError ? (
            <div
              id={revokeErrorId}
              role="alert"
              data-revoke-error={revokeError.errorCode}
              className="rounded-[var(--radius-control)] border border-danger bg-danger-soft px-3.5 py-2.5 text-xs font-medium text-danger [overflow-wrap:anywhere]"
            >
              {copy.errors[revokeError.errorCode]}
            </div>
          ) : null}

          <div className="min-w-0 space-y-1">
            <label htmlFor={revokeReasonId} className="block text-xs font-medium text-ink">
              {copy.triage.revokeReasonLabel}
            </label>
            <textarea
              id={revokeReasonId}
              ref={revokeReasonRef}
              name="revokeReason"
              rows={3}
              value={revokeReason}
              aria-invalid={revokeError?.field === 'revokeReason' ? 'true' : 'false'}
              aria-describedby={revokeError?.field === 'revokeReason' ? revokeErrorId : undefined}
              onChange={(e) => {
                setRevokeReason(e.target.value)
                if (revokeError?.field === 'revokeReason') setRevokeError(null)
              }}
              className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
            />
          </div>

          <div className="flex flex-wrap justify-end gap-2">
            <button
              type="submit"
              disabled={submittingRevoke}
              className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-danger bg-danger-soft px-4 py-2 text-sm font-medium text-danger disabled:opacity-50"
            >
              {copy.triage.revokeConfirmButton}
            </button>
          </div>
        </form>
      </EnforcementDialog>
    </section>
  )
}

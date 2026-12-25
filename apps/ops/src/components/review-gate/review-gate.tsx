'use client'

import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react'
import { containsRawUuid, toShortEntityRef } from '@/app/tenant-directory/tenant-directory-model'
import { type BadgeTone, PolicyNotice, StatusBadge } from '../workbench/primitives'
import enCopy from './messages.en.json'
import zhCopy from './messages.zh-CN.json'
import {
  approveReviewGateAction,
  canStaffApproveReview,
  formatKualaLumpurDateTime,
  formatKualaLumpurDateTimeLocalInput,
  formatRemainingCountdown,
  isValidReviewReason,
  isValidTotpCode,
  matureDelayedReviewGateAction,
  type ReviewGateErrorCode,
  type ReviewGateRecord,
  type ReviewGateStatus,
  type ReviewMode,
  revokeReviewGateAction,
  submitReviewGateAction,
} from './review-gate-model'

export type SupportedGateActionType = 'TENANT_FREEZE' | 'SITE_FREEZE' | 'SITE_TAKEDOWN'

export interface ReviewGateProps {
  readonly locale: string
  readonly tenantId: string
  readonly currentStaffId: string
  readonly currentStaffDisplayName?: string
  readonly defaultActionType?: SupportedGateActionType
  readonly initialRecords?: readonly ReviewGateRecord[]
  readonly externalRecords?: readonly ReviewGateRecord[]
  /** Only offer what the server stores: recorded requests and their second-person approval */
  readonly persistedOnly?: boolean
  readonly isLiveConnected?: boolean
  readonly expectedTotpCode?: string
  readonly nowProvider?: () => number
  readonly onRecordSubmitted?: (record: ReviewGateRecord) => Promise<ReviewGateRecord | undefined> | ReviewGateRecord | undefined
  readonly onRecordApproved?: (
    record: ReviewGateRecord,
    input: { readonly totpCode: string; readonly reason: string },
  ) => Promise<ReviewGateRecord | undefined> | ReviewGateRecord | undefined
  readonly onRecordRevoked?: (
    record: ReviewGateRecord,
    input: { readonly reason: string },
  ) => Promise<ReviewGateRecord | undefined> | ReviewGateRecord | undefined
}

const STATUS_BADGE_TONE: Record<ReviewGateStatus, BadgeTone> = {
  PENDING_REVIEW: 'warn',
  SCHEDULED_DELAYED: 'warn',
  POST_REVIEW_REQUIRED: 'info',
  EFFECTIVE: 'ok',
  REVOKED: 'neutral',
}

const CJK_CHAR_RE = /[\u4e00-\u9fff]/

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

function focusDialogEntry(dialog: HTMLDialogElement): void {
  if (dialog.contains(document.activeElement)) return
  const preferred = dialog.querySelector<HTMLElement>('[data-safe-cancel], [autofocus]') ?? dialog.querySelector<HTMLElement>(FOCUSABLE_SELECTOR)
  preferred?.focus()
}

/**
 * 原生 <dialog> 居中确认弹层（遵循 MWG dialog 规范）：
 * - 不写冗余 role="dialog" 或 aria-modal；
 * - 使用 showModal() / close() 管理模态顶层与回焦，全部按钮严格满足 min-h-11（>=44px）触控尺寸。
 */
function ReviewGateDialog({
  open,
  onClose,
  modalId,
  title,
  subtitle,
  closeLabel,
  children,
}: {
  readonly open: boolean
  readonly onClose: () => void
  readonly modalId: string
  readonly title: string
  readonly subtitle: string
  readonly closeLabel: string
  readonly children: ReactNode
}) {
  const titleId = useId()
  const dialogRef = useRef<HTMLDialogElement>(null)
  const openerRef = useRef<HTMLElement | null>(null)
  const wasOpenRef = useRef(false)

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return

    if (open) {
      if (!wasOpenRef.current) {
        openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
      }
      wasOpenRef.current = true
      if (!dialog.hasAttribute('open')) {
        if (typeof dialog.showModal === 'function') {
          dialog.showModal()
        } else {
          dialog.setAttribute('open', '')
        }
      }
      focusDialogEntry(dialog)
    } else {
      if (dialog.hasAttribute('open')) {
        if (typeof dialog.close === 'function') {
          dialog.close()
        } else {
          dialog.removeAttribute('open')
        }
      }
      if (wasOpenRef.current) {
        wasOpenRef.current = false
        const opener = openerRef.current
        openerRef.current = null
        if (opener && document.contains(opener) && document.activeElement !== opener) {
          opener.focus()
        }
      }
    }
  }, [open])

  return (
    <dialog
      ref={dialogRef}
      data-review-gate-modal={modalId}
      aria-labelledby={titleId}
      onClose={onClose}
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && open) {
          event.preventDefault()
          onClose()
        }
      }}
      className="ops-modal fixed inset-0 m-auto max-h-[85dvh] w-[calc(100vw-2rem)] max-w-lg rounded-[var(--radius-card)] border border-line bg-surface p-0 text-ink shadow-[var(--shadow-floating)]"
    >
      <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
        <div className="min-w-0">
          <h2 id={titleId} className="text-base font-semibold text-ink">
            {title}
          </h2>
          <p className="mt-1 text-xs text-ink-muted">{subtitle}</p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="ui-interactive ui-press-outline inline-flex min-h-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface px-3.5 text-xs font-medium text-ink hover:bg-surface-hover"
        >
          {closeLabel}
        </button>
      </div>
      <div className="flex-1 overflow-y-auto px-5 py-4">{children}</div>
    </dialog>
  )
}

function mergeRecords(externalRecords: readonly ReviewGateRecord[] | undefined, localRecords: readonly ReviewGateRecord[]): readonly ReviewGateRecord[] {
  if (!externalRecords || externalRecords.length === 0) return localRecords
  const localById = new Map(localRecords.map((item) => [item.id, item]))
  const merged: ReviewGateRecord[] = []
  const seen = new Set<string>()
  for (const ext of externalRecords) {
    const localOverride = localById.get(ext.id)
    merged.push(localOverride ?? ext)
    seen.add(ext.id)
  }
  for (const loc of localRecords) {
    if (!seen.has(loc.id)) {
      merged.push(loc)
    }
  }
  return merged
}

export function ReviewGate({
  locale,
  tenantId,
  currentStaffId,
  currentStaffDisplayName,
  defaultActionType = 'TENANT_FREEZE',
  initialRecords,
  externalRecords,
  isLiveConnected = false,
  persistedOnly = false,
  expectedTotpCode,
  nowProvider,
  onRecordSubmitted,
  onRecordApproved,
  onRecordRevoked,
}: ReviewGateProps) {
  const isEn = locale === 'en'
  const copy = isEn ? enCopy : zhCopy
  const getNowMs = () => (nowProvider ? nowProvider() : Date.now())

  const [localRecords, setLocalRecords] = useState<readonly ReviewGateRecord[]>(() => initialRecords ?? [])
  const [clockMs, setClockMs] = useState<number>(() => getNowMs())

  // 提交表单状态
  const [actionType, setActionType] = useState<SupportedGateActionType>(defaultActionType)
  const [reviewMode, setReviewMode] = useState<ReviewMode>('SECOND_PERSON')
  const [effectiveAtInput, setEffectiveAtInput] = useState<string>(() => formatKualaLumpurDateTimeLocalInput(getNowMs() + 30 * 60_000))
  const [submitReason, setSubmitReason] = useState<string>('')
  const [effectiveAtError, setEffectiveAtError] = useState<ReviewGateErrorCode | null>(null)
  const [submitReasonError, setSubmitReasonError] = useState<ReviewGateErrorCode | null>(null)
  const [submitBannerError, setSubmitBannerError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState<boolean>(false)

  // Step-up TOTP 复核批准弹层状态
  const [approveTargetId, setApproveTargetId] = useState<string | null>(null)
  const [totpCode, setTotpCode] = useState<string>('')
  const [reviewReason, setReviewReason] = useState<string>('')
  const [totpError, setTotpError] = useState<ReviewGateErrorCode | null>(null)
  const [reviewReasonError, setReviewReasonError] = useState<ReviewGateErrorCode | null>(null)
  const [approveBannerError, setApproveBannerError] = useState<string | null>(null)
  const [approving, setApproving] = useState<boolean>(false)

  // 撤销排程弹层状态
  const [revokeTargetId, setRevokeTargetId] = useState<string | null>(null)
  const [revokeReason, setRevokeReason] = useState<string>('')
  const [revokeReasonError, setRevokeReasonError] = useState<ReviewGateErrorCode | null>(null)
  const [revokeBannerError, setRevokeBannerError] = useState<string | null>(null)
  const [revoking, setRevoking] = useState<boolean>(false)

  const headingId = useId()
  const submitFormHeadingId = useId()
  const actionTypeId = useId()
  const effectiveAtId = useId()
  const effectiveAtHintId = useId()
  const effectiveAtErrorId = useId()
  const submitReasonId = useId()
  const submitReasonErrorId = useId()

  const totpInputId = useId()
  const totpHintId = useId()
  const totpErrorId = useId()
  const reviewReasonId = useId()
  const reviewReasonErrorId = useId()

  const revokeReasonId = useId()
  const revokeReasonErrorId = useId()

  const effectiveAtRef = useRef<HTMLInputElement>(null)
  const submitReasonRef = useRef<HTMLTextAreaElement>(null)
  const totpInputRef = useRef<HTMLInputElement>(null)
  const reviewReasonRef = useRef<HTMLTextAreaElement>(null)
  const revokeReasonRef = useRef<HTMLTextAreaElement>(null)

  const records = mergeRecords(externalRecords, localRecords)
  const hasScheduledDelayed = records.some((item) => item.status === 'SCHEDULED_DELAYED')

  // 延时生效倒计时与到点自动转入待事后复查（POST_REVIEW_REQUIRED）
  useEffect(() => {
    if (!hasScheduledDelayed) return
    const tick = () => {
      const now = nowProvider ? nowProvider() : Date.now()
      setClockMs(now)
      setLocalRecords((prev) => {
        let changed = false
        const next = prev.map((rec) => {
          if (rec.status !== 'SCHEDULED_DELAYED') return rec
          const matured = matureDelayedReviewGateAction(rec, now)
          if (matured.ok) {
            changed = true
            return matured.record
          }
          return rec
        })
        return changed ? next : prev
      })
    }
    const timer = window.setInterval(tick, 1000)
    return () => window.clearInterval(timer)
  }, [hasScheduledDelayed, nowProvider])

  const resolveActionLabel = (code: string): string => {
    const map = copy.form.actionTypes as Record<string, string>
    return map[code] ?? code
  }

  const formatLocalizedNote = (text: string): string => {
    if (isEn && CJK_CHAR_RE.test(text)) {
      return copy.queue.nonLatinReasonNote.replace('{count}', String(text.length))
    }
    return text
  }

  const formatLocalizedStaff = (displayName: string | null, staffId: string): string => {
    if (displayName && !(isEn && CJK_CHAR_RE.test(displayName))) return displayName
    // 没有可显示的姓名时用员工短号，不露出完整 UUID
    return containsRawUuid(staffId) ? toShortEntityRef(staffId.toLowerCase(), 'STF') : staffId
  }

  const resolveErrorText = (code: ReviewGateErrorCode): string => {
    return copy.errors[code]
  }

  const upsertLocalRecord = (updated: ReviewGateRecord) => {
    setLocalRecords((prev) => {
      const exists = prev.some((item) => item.id === updated.id)
      if (exists) {
        return prev.map((item) => (item.id === updated.id ? updated : item))
      }
      return [updated, ...prev]
    })
  }

  const handleCreateSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setSubmitBannerError(null)
    const now = getNowMs()
    setClockMs(now)

    const result = submitReviewGateAction({
      tenantId,
      actionType,
      riskLevel: 'HIGH',
      reviewMode,
      initiatorStaffId: currentStaffId,
      initiatorDisplayName: currentStaffDisplayName ?? null,
      reason: submitReason,
      effectiveAt: reviewMode === 'DELAYED' ? effectiveAtInput : null,
      nowMs: now,
    })

    if (!result.ok) {
      if (result.errorCode === 'effective_at_required' || result.errorCode === 'effective_at_must_be_future') {
        setEffectiveAtError(result.errorCode)
        effectiveAtRef.current?.focus()
        return
      }
      if (result.errorCode === 'reason_too_short') {
        setEffectiveAtError(null)
        setSubmitReasonError('reason_too_short')
        submitReasonRef.current?.focus()
        return
      }
      setSubmitBannerError(resolveErrorText(result.errorCode))
      return
    }

    setEffectiveAtError(null)
    setSubmitReasonError(null)
    setSubmitting(true)
    try {
      const persisted = onRecordSubmitted ? await onRecordSubmitted(result.record) : undefined
      upsertLocalRecord(persisted ?? result.record)
      setSubmitReason('')
    } catch {
      setSubmitBannerError(copy.errors.live_request_failed)
    } finally {
      setSubmitting(false)
    }
  }

  const openApproveDialog = (record: ReviewGateRecord) => {
    const check = canStaffApproveReview(record, currentStaffId)
    if (!check.allowed) {
      return
    }
    setApproveTargetId(record.id)
    setTotpCode('')
    setReviewReason('')
    setTotpError(null)
    setReviewReasonError(null)
    setApproveBannerError(null)
  }

  const handleApproveSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setApproveBannerError(null)
    const target = records.find((item) => item.id === approveTargetId)
    if (!target) {
      setApproveTargetId(null)
      return
    }

    const now = getNowMs()
    setClockMs(now)
    if (persistedOnly) {
      if (!isValidReviewReason(reviewReason)) {
        setReviewReasonError('reason_too_short')
        reviewReasonRef.current?.focus()
        return
      }
      setApproving(true)
      try {
        const persisted = await onRecordApproved?.(target, { totpCode: '', reason: reviewReason.trim() })
        if (!persisted) throw new Error('not_persisted')
        upsertLocalRecord(persisted)
        setApproveTargetId(null)
      } catch {
        setApproveBannerError(copy.errors.live_request_failed)
      } finally {
        setApproving(false)
      }
      return
    }

    const result = approveReviewGateAction(target, {
      reviewerStaffId: currentStaffId,
      reviewerDisplayName: currentStaffDisplayName ?? null,
      totpCode,
      expectedTotpCode,
      reason: reviewReason,
      nowMs: now,
    })

    if (!result.ok) {
      if (result.errorCode === 'invalid_totp_code' || result.errorCode === 'totp_verification_failed') {
        setTotpError(result.errorCode)
        totpInputRef.current?.focus()
        return
      }
      if (result.errorCode === 'reason_too_short') {
        setTotpError(null)
        setReviewReasonError('reason_too_short')
        reviewReasonRef.current?.focus()
        return
      }
      setApproveBannerError(resolveErrorText(result.errorCode))
      return
    }

    setTotpError(null)
    setReviewReasonError(null)
    setApproving(true)
    try {
      const persisted = onRecordApproved ? await onRecordApproved(result.record, { totpCode, reason: reviewReason.trim() }) : undefined
      upsertLocalRecord(persisted ?? result.record)
      setApproveTargetId(null)
    } catch {
      setApproveBannerError(copy.errors.live_request_failed)
    } finally {
      setApproving(false)
    }
  }

  const openRevokeDialog = (record: ReviewGateRecord) => {
    if (record.status !== 'PENDING_REVIEW' && record.status !== 'SCHEDULED_DELAYED') return
    setRevokeTargetId(record.id)
    setRevokeReason('')
    setRevokeReasonError(null)
    setRevokeBannerError(null)
  }

  const handleRevokeSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setRevokeBannerError(null)
    const target = records.find((item) => item.id === revokeTargetId)
    if (!target) {
      setRevokeTargetId(null)
      return
    }

    const now = getNowMs()
    setClockMs(now)
    const result = revokeReviewGateAction(target, {
      revokedByStaffId: currentStaffId,
      reason: revokeReason,
      nowMs: now,
    })

    if (!result.ok) {
      if (result.errorCode === 'reason_too_short') {
        setRevokeReasonError('reason_too_short')
        revokeReasonRef.current?.focus()
        return
      }
      setRevokeBannerError(resolveErrorText(result.errorCode))
      return
    }

    setRevokeReasonError(null)
    setRevoking(true)
    try {
      const persisted = onRecordRevoked ? await onRecordRevoked(result.record, { reason: revokeReason.trim() }) : undefined
      upsertLocalRecord(persisted ?? result.record)
      setRevokeTargetId(null)
    } catch {
      setRevokeBannerError(copy.errors.live_request_failed)
    } finally {
      setRevoking(false)
    }
  }

  const hasPendingOnlineAction = records.some((rec) => rec.status === 'PENDING_REVIEW' || rec.status === 'SCHEDULED_DELAYED')

  return (
    <section data-review-gate={tenantId} aria-labelledby={headingId} className="space-y-4 rounded-[var(--radius-card)] border border-line bg-canvas p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 id={headingId} className="text-sm font-semibold text-ink">
            {persistedOnly ? copy.persisted.title : copy.title}
          </h3>
          <p className="mt-1 text-xs leading-5 text-ink-muted">{persistedOnly ? copy.persisted.subtitle : copy.subtitle}</p>
        </div>
        <StatusBadge tone={isLiveConnected ? 'ok' : 'pending'}>{isLiveConnected ? copy.liveHint : copy.offlineHint}</StatusBadge>
      </div>

      {hasPendingOnlineAction ? (
        <div data-review-gate-online-banner="" role="status" aria-live="polite">
          <PolicyNotice tone="warn">{copy.onlineBanner}</PolicyNotice>
        </div>
      ) : null}

      {persistedOnly ? null : (
        <form
          data-review-gate-submit-form=""
          aria-labelledby={submitFormHeadingId}
          onSubmit={handleCreateSubmit}
          noValidate
          className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4"
        >
          <h4 id={submitFormHeadingId} className="text-xs font-semibold text-ink">
            {copy.form.heading}
          </h4>

          <div>
            <label htmlFor={actionTypeId} className="block text-xs font-medium text-ink-muted">
              {copy.form.actionTypeLabel}
            </label>
            <select
              id={actionTypeId}
              name="actionType"
              value={actionType}
              onChange={(event) => {
                const val = event.target.value
                if (val === 'SITE_FREEZE' || val === 'SITE_TAKEDOWN' || val === 'TENANT_FREEZE') {
                  setActionType(val)
                }
              }}
              className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
            >
              <option value="TENANT_FREEZE">{copy.form.actionTypes.TENANT_FREEZE}</option>
              <option value="SITE_FREEZE">{copy.form.actionTypes.SITE_FREEZE}</option>
              <option value="SITE_TAKEDOWN">{copy.form.actionTypes.SITE_TAKEDOWN}</option>
            </select>
          </div>

          <fieldset className="space-y-2">
            <legend className="text-xs font-medium text-ink-muted">{copy.form.modeLegend}</legend>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {(['SECOND_PERSON', 'DELAYED'] as const).map((modeOption) => {
                const checked = reviewMode === modeOption
                return (
                  <label
                    key={modeOption}
                    className={`ui-interactive flex min-h-11 cursor-pointer items-center gap-2.5 rounded-[var(--radius-control)] border px-3 py-2 text-xs font-medium ${
                      checked ? 'border-brand bg-brand-soft text-ink' : 'border-line bg-canvas text-ink-muted hover:bg-surface-hover'
                    }`}
                  >
                    <input
                      type="radio"
                      name="reviewMode"
                      value={modeOption}
                      checked={checked}
                      onChange={() => {
                        setReviewMode(modeOption)
                        setEffectiveAtError(null)
                      }}
                    />
                    <span>{copy.form.modes[modeOption]}</span>
                  </label>
                )
              })}
            </div>
          </fieldset>

          {reviewMode === 'DELAYED' ? (
            <div>
              <label htmlFor={effectiveAtId} className="block text-xs font-medium text-ink-muted">
                {copy.form.effectiveAtLabel}
              </label>
              <p id={effectiveAtHintId} className="mt-0.5 text-xs text-ink-muted">
                {copy.form.effectiveAtHint}
              </p>
              <input
                ref={effectiveAtRef}
                id={effectiveAtId}
                name="effectiveAt"
                type="datetime-local"
                required
                aria-invalid={effectiveAtError ? 'true' : 'false'}
                aria-describedby={effectiveAtError ? `${effectiveAtHintId} ${effectiveAtErrorId}` : effectiveAtHintId}
                value={effectiveAtInput}
                onChange={(event) => {
                  setEffectiveAtInput(event.target.value)
                  if (effectiveAtError) setEffectiveAtError(null)
                }}
                className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
              />
              {effectiveAtError ? (
                <p id={effectiveAtErrorId} role="alert" className="mt-1 text-xs text-danger">
                  {resolveErrorText(effectiveAtError)}
                </p>
              ) : null}
            </div>
          ) : null}

          <div>
            <label htmlFor={submitReasonId} className="block text-xs font-medium text-ink-muted">
              {copy.form.reasonLabel}
            </label>
            <textarea
              ref={submitReasonRef}
              id={submitReasonId}
              name="reason"
              rows={3}
              required
              aria-invalid={submitReasonError ? 'true' : 'false'}
              aria-describedby={submitReasonError ? submitReasonErrorId : undefined}
              value={submitReason}
              onChange={(event) => {
                setSubmitReason(event.target.value)
                if (submitReasonError && isValidReviewReason(event.target.value)) {
                  setSubmitReasonError(null)
                }
              }}
              placeholder={copy.form.reasonPlaceholder}
              className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
            />
            {submitReasonError ? (
              <p id={submitReasonErrorId} role="alert" className="mt-1 text-xs text-danger">
                {resolveErrorText(submitReasonError)}
              </p>
            ) : null}
          </div>

          {submitBannerError ? (
            <p role="alert" className="rounded-[var(--radius-control)] bg-danger-soft px-3 py-2 text-xs text-danger">
              {submitBannerError}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center justify-end">
            <button
              type="submit"
              disabled={submitting}
              data-review-gate-action="submit"
              className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong disabled:opacity-50"
            >
              {copy.form.submitButton}
            </button>
          </div>
        </form>
      )}

      <div className="space-y-3">
        <h4 className="text-xs font-semibold text-ink">{copy.queue.heading}</h4>

        {records.length === 0 ? (
          <p className="rounded-[var(--radius-control)] border border-line bg-surface px-4 py-3 text-xs text-ink-muted">{copy.queue.empty}</p>
        ) : (
          records.map((record) => {
            const isAwaitingReview = record.status === 'PENDING_REVIEW' || record.status === 'POST_REVIEW_REQUIRED'
            const isSelfInitiated = record.initiatorStaffId === currentStaffId
            const canApprove = canStaffApproveReview(record, currentStaffId).allowed
            const canRevoke = !persistedOnly && (record.status === 'PENDING_REVIEW' || record.status === 'SCHEDULED_DELAYED')
            const countdown =
              record.status === 'SCHEDULED_DELAYED' && record.scheduledEffectiveAt ? formatRemainingCountdown(record.scheduledEffectiveAt, clockMs) : null
            const showReceipt = record.status === 'EFFECTIVE' || record.status === 'POST_REVIEW_REQUIRED'

            return (
              <div
                key={record.id}
                data-review-gate-item={record.id}
                data-review-gate-status={record.status}
                className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-ink">{resolveActionLabel(record.actionType)}</p>
                    <p className="mt-0.5 text-xs text-ink-muted">
                      {`${copy.queue.initiatorLabel}: ${formatLocalizedStaff(record.initiatorDisplayName, record.initiatorStaffId)} · ${copy.queue.requestedAtLabel}: ${formatKualaLumpurDateTime(record.requestedAt)}`}
                    </p>
                  </div>
                  <StatusBadge tone={STATUS_BADGE_TONE[record.status]}>{copy.queue.statuses[record.status]}</StatusBadge>
                </div>

                <p className="text-xs text-ink">
                  <span className="font-medium text-ink-muted">{copy.queue.reasonLabel}: </span>
                  {formatLocalizedNote(record.requestReason)}
                </p>

                {countdown && record.scheduledEffectiveAt ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-warn/25 bg-warn-soft px-3.5 py-2.5">
                    <div className="text-xs text-ink">
                      <span className="font-medium">{copy.queue.scheduledAtLabel}: </span>
                      <span>{formatKualaLumpurDateTime(record.scheduledEffectiveAt)}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-medium text-ink-muted">{copy.queue.countdownLabel}</span>
                      <span data-review-gate-countdown="" className="type-metric text-warn">
                        {countdown.formatted}
                      </span>
                    </div>
                  </div>
                ) : null}

                {isAwaitingReview && isSelfInitiated ? (
                  <p
                    data-review-gate-self-block=""
                    role="status"
                    className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft px-3.5 py-2.5 text-xs font-medium text-ink"
                  >
                    {copy.selfReviewBlocked}
                  </p>
                ) : null}

                {record.status === 'REVOKED' && record.revokeReason ? (
                  <p className="rounded-[var(--radius-control)] bg-surface-muted px-3.5 py-2.5 text-xs text-ink-muted">
                    <span className="font-medium text-ink">{copy.queue.revokeReasonLabel}: </span>
                    {formatLocalizedNote(record.revokeReason)}
                  </p>
                ) : null}

                {showReceipt ? (
                  <article data-review-gate-receipt={record.id} className="space-y-2 rounded-[var(--radius-control)] border border-ok/25 bg-ok-soft p-3.5">
                    <h5 className="text-xs font-semibold text-ink">{copy.receipt.heading}</h5>
                    <dl className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-2">
                      <div>
                        <dt className="text-ink-muted">{copy.receipt.actionLabel}</dt>
                        <dd data-receipt-field="action" className="mt-0.5 font-medium text-ink">
                          {resolveActionLabel(record.actionType)}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-ink-muted">{copy.receipt.effectiveAtLabel}</dt>
                        <dd data-receipt-field="effectiveAt" className="mt-0.5 font-medium text-ink">
                          {record.effectiveAt ? formatKualaLumpurDateTime(record.effectiveAt) : '—'}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-ink-muted">{copy.receipt.reviewerLabel}</dt>
                        <dd data-receipt-field="reviewer" className="mt-0.5 font-medium text-ink">
                          {record.reviewerStaffId ? formatLocalizedStaff(record.reviewerDisplayName, record.reviewerStaffId) : copy.receipt.pendingPostReviewer}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-ink-muted">{copy.receipt.auditRefLabel}</dt>
                        <dd data-receipt-field="auditRef" className="mt-0.5 font-mono font-medium text-ink">
                          {record.auditRef}
                        </dd>
                      </div>
                    </dl>
                    {record.reviewReason ? (
                      <p className="border-t border-ok/20 pt-2 text-xs text-ink">
                        <span className="font-medium text-ink-muted">{copy.receipt.reviewNoteLabel}: </span>
                        {formatLocalizedNote(record.reviewReason)}
                      </p>
                    ) : null}
                  </article>
                ) : null}

                {canApprove || canRevoke ? (
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    {canApprove ? (
                      <button
                        type="button"
                        data-review-gate-action="open-approve"
                        data-record-id={record.id}
                        onClick={() => openApproveDialog(record)}
                        className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
                      >
                        {record.status === 'POST_REVIEW_REQUIRED' ? copy.queue.postReviewButton : copy.queue.approveButton}
                      </button>
                    ) : null}

                    {canRevoke ? (
                      <button
                        type="button"
                        data-review-gate-action="open-revoke"
                        data-record-id={record.id}
                        onClick={() => openRevokeDialog(record)}
                        className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-danger/40 bg-surface px-4 text-sm font-medium text-danger hover:bg-danger-soft"
                      >
                        {copy.queue.revokeButton}
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </div>
            )
          })
        )}
      </div>

      <ReviewGateDialog
        open={approveTargetId !== null}
        onClose={() => setApproveTargetId(null)}
        modalId="totp-step-up"
        title={persistedOnly ? copy.persisted.approveTitle : copy.stepUpModal.title}
        subtitle={persistedOnly ? copy.persisted.approveSubtitle : copy.stepUpModal.subtitle}
        closeLabel={copy.stepUpModal.closeButton}
      >
        <form onSubmit={handleApproveSubmit} noValidate className="space-y-4">
          {persistedOnly ? null : (
            <div>
              <label htmlFor={totpInputId} className="block text-xs font-medium text-ink-muted">
                {copy.stepUpModal.totpLabel}
              </label>
              <p id={totpHintId} className="mt-0.5 text-xs text-ink-muted">
                {copy.stepUpModal.totpHint}
              </p>
              <input
                ref={totpInputRef}
                id={totpInputId}
                name="totpCode"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                enterKeyHint="next"
                maxLength={6}
                required
                aria-invalid={totpError ? 'true' : 'false'}
                aria-describedby={totpError ? `${totpHintId} ${totpErrorId}` : totpHintId}
                value={totpCode}
                onChange={(event) => {
                  setTotpCode(event.target.value)
                  if (totpError && isValidTotpCode(event.target.value)) {
                    setTotpError(null)
                  }
                }}
                placeholder={copy.stepUpModal.totpPlaceholder}
                className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 font-mono text-sm tracking-widest text-ink placeholder:text-ink-subtle"
              />
              {totpError ? (
                <p id={totpErrorId} role="alert" className="mt-1 text-xs text-danger">
                  {resolveErrorText(totpError)}
                </p>
              ) : null}
            </div>
          )}

          <div>
            <label htmlFor={reviewReasonId} className="block text-xs font-medium text-ink-muted">
              {copy.stepUpModal.reasonLabel}
            </label>
            <textarea
              ref={reviewReasonRef}
              id={reviewReasonId}
              name="reviewReason"
              rows={3}
              required
              aria-invalid={reviewReasonError ? 'true' : 'false'}
              aria-describedby={reviewReasonError ? reviewReasonErrorId : undefined}
              value={reviewReason}
              onChange={(event) => {
                setReviewReason(event.target.value)
                if (reviewReasonError && isValidReviewReason(event.target.value)) {
                  setReviewReasonError(null)
                }
              }}
              placeholder={copy.stepUpModal.reasonPlaceholder}
              className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
            />
            {reviewReasonError ? (
              <p id={reviewReasonErrorId} role="alert" className="mt-1 text-xs text-danger">
                {resolveErrorText(reviewReasonError)}
              </p>
            ) : null}
          </div>

          {approveBannerError ? (
            <p role="alert" className="rounded-[var(--radius-control)] bg-danger-soft px-3 py-2 text-xs text-danger">
              {approveBannerError}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line pt-4">
            <button
              type="button"
              data-safe-cancel=""
              // biome-ignore lint/a11y/noAutofocus: MWG dialog guideline places initial focus on safe cancel inside high-risk confirmation modals
              autoFocus
              onClick={() => setApproveTargetId(null)}
              className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {copy.stepUpModal.cancelButton}
            </button>
            <button
              type="submit"
              disabled={approving}
              data-review-gate-action="confirm-approve"
              className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong disabled:opacity-50"
            >
              {persistedOnly ? copy.queue.approveButton : copy.stepUpModal.confirmButton}
            </button>
          </div>
        </form>
      </ReviewGateDialog>

      <ReviewGateDialog
        open={revokeTargetId !== null}
        onClose={() => setRevokeTargetId(null)}
        modalId="revoke-confirm"
        title={copy.revokeModal.title}
        subtitle={copy.revokeModal.subtitle}
        closeLabel={copy.revokeModal.closeButton}
      >
        <form onSubmit={handleRevokeSubmit} noValidate className="space-y-4">
          <div>
            <label htmlFor={revokeReasonId} className="block text-xs font-medium text-ink-muted">
              {copy.revokeModal.reasonLabel}
            </label>
            <textarea
              ref={revokeReasonRef}
              id={revokeReasonId}
              name="revokeReason"
              rows={3}
              required
              aria-invalid={revokeReasonError ? 'true' : 'false'}
              aria-describedby={revokeReasonError ? revokeReasonErrorId : undefined}
              value={revokeReason}
              onChange={(event) => {
                setRevokeReason(event.target.value)
                if (revokeReasonError && isValidReviewReason(event.target.value)) {
                  setRevokeReasonError(null)
                }
              }}
              placeholder={copy.revokeModal.reasonPlaceholder}
              className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
            />
            {revokeReasonError ? (
              <p id={revokeReasonErrorId} role="alert" className="mt-1 text-xs text-danger">
                {resolveErrorText(revokeReasonError)}
              </p>
            ) : null}
          </div>

          {revokeBannerError ? (
            <p role="alert" className="rounded-[var(--radius-control)] bg-danger-soft px-3 py-2 text-xs text-danger">
              {revokeBannerError}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line pt-4">
            <button
              type="button"
              data-safe-cancel=""
              // biome-ignore lint/a11y/noAutofocus: MWG dialog guideline places initial focus on safe cancel inside destructive confirmation modals
              autoFocus
              onClick={() => setRevokeTargetId(null)}
              className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {copy.revokeModal.cancelButton}
            </button>
            <button
              type="submit"
              disabled={revoking}
              data-review-gate-action="confirm-revoke"
              className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-danger px-4 text-sm font-medium text-on-brand hover:opacity-95 disabled:opacity-50"
            >
              {copy.revokeModal.confirmButton}
            </button>
          </div>
        </form>
      </ReviewGateDialog>
    </section>
  )
}

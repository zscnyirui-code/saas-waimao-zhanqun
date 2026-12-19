'use client'

import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react'
import { type BadgeTone, PolicyNotice, StatusBadge } from '../workbench/primitives'
import {
  approveJitAccessRequest,
  cancelJitAccessRequest,
  canStaffApproveJitAccess,
  closeLinkedTicketJitAccess,
  createInitialJitAccessSession,
  emergencyStopJitAccess,
  formatJitCountdown,
  formatJitDateTimeLocalInput,
  formatJitKualaLumpurDateTime,
  isValidJitDuration,
  isValidJitReason,
  isValidJitScope,
  isValidJitTotpCode,
  JIT_ACCESS_SCOPES,
  JIT_DURATION_MINUTES,
  type JitAccessErrorCode,
  type JitAccessScope,
  type JitAccessSession,
  type JitAccessState,
  type JitDurationMinutes,
  type JitLiveTenantSummary,
  type JitReviewMode,
  readJitTenantSummary,
  submitJitAccessRequest,
  syncJitAccessLifecycle,
} from './jit-access-model'
import enCopy from './messages.en.json'
import zhCopy from './messages.zh-CN.json'

export interface JitAccessPanelProps {
  readonly locale: string
  readonly tenantId: string
  readonly currentStaffId: string
  readonly currentStaffDisplayName?: string
  readonly defaultTicketId?: string
  readonly initialSession?: JitAccessSession
  readonly expectedTotpCode?: string
  readonly isLiveConnected?: boolean
  readonly liveTenantSummary?: JitLiveTenantSummary
  readonly nowProvider?: () => number
  readonly onSessionChange?: (session: JitAccessSession) => void
}

const STATE_BADGE_TONE: Record<JitAccessState, BadgeTone> = {
  UNREQUESTED: 'neutral',
  PENDING_REVIEW: 'warn',
  SELF: 'danger',
  MFA_FAILED: 'danger',
  WAIT: 'warn',
  ACT: 'ok',
  REV: 'info',
  CANCEL: 'neutral',
  SCOPE: 'danger',
  STALE: 'warn',
  STOP: 'danger',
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
 * - 不添加冗余 role="dialog" 或 aria-modal；
 * - 使用 showModal() / close() 管理模态顶层与触发元素回焦，全部按钮满足 min-h-11（>=44px）触控尺寸。
 */
function JitAccessDialog({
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
      data-jit-modal={modalId}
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

export function JitAccessPanel({
  locale,
  tenantId,
  currentStaffId,
  currentStaffDisplayName,
  defaultTicketId,
  initialSession,
  expectedTotpCode,
  isLiveConnected = false,
  liveTenantSummary,
  nowProvider,
  onSessionChange,
}: JitAccessPanelProps) {
  const isEn = locale === 'en'
  const copy = isEn ? enCopy : zhCopy
  const getNowMs = () => (nowProvider ? nowProvider() : Date.now())

  const [session, setSession] = useState<JitAccessSession>(
    () => initialSession ?? createInitialJitAccessSession({ tenantId, ticketId: defaultTicketId ?? null }),
  )
  const [clockMs, setClockMs] = useState<number>(() => getNowMs())

  // 申请表单状态
  const [selectedScope, setSelectedScope] = useState<JitAccessScope>(() => initialSession?.scope ?? 'inquiries')
  const [selectedDuration, setSelectedDuration] = useState<JitDurationMinutes>(() => initialSession?.durationMinutes ?? 30)
  const [reviewMode, setReviewMode] = useState<JitReviewMode>(() => initialSession?.reviewMode ?? 'SECOND_PERSON')
  const [scheduledAtInput, setScheduledAtInput] = useState<string>(() => formatJitDateTimeLocalInput(getNowMs() + 10 * 60_000))
  const [ticketIdInput, setTicketIdInput] = useState<string>(() => initialSession?.ticketId ?? defaultTicketId ?? '')
  const [requestReason, setRequestReason] = useState<string>('')
  const [scheduledAtError, setScheduledAtError] = useState<JitAccessErrorCode | null>(null)
  const [requestReasonError, setRequestReasonError] = useState<JitAccessErrorCode | null>(null)
  const [requestBannerError, setRequestBannerError] = useState<JitAccessErrorCode | null>(null)

  // 按范围读取与 403 拦截告警状态
  const [readScope, setReadScope] = useState<JitAccessScope>(() => initialSession?.scope ?? 'inquiries')
  const [readGuardAlert, setReadGuardAlert] = useState<{
    readonly status: number
    readonly errorCode: JitAccessErrorCode
  } | null>(null)

  // 二次验证批准 / 事后复查弹层状态
  const [approveModalOpen, setApproveModalOpen] = useState<boolean>(false)
  const [totpCode, setTotpCode] = useState<string>('')
  const [reviewReason, setReviewReason] = useState<string>('')
  const [totpError, setTotpError] = useState<JitAccessErrorCode | null>(null)
  const [reviewReasonError, setReviewReasonError] = useState<JitAccessErrorCode | null>(null)

  // 主动撤销弹层状态
  const [cancelModalOpen, setCancelModalOpen] = useState<boolean>(false)
  const [cancelReason, setCancelReason] = useState<string>('')
  const [cancelReasonError, setCancelReasonError] = useState<JitAccessErrorCode | null>(null)

  // 紧急中止弹层状态
  const [stopModalOpen, setStopModalOpen] = useState<boolean>(false)
  const [stopReason, setStopReason] = useState<string>('')
  const [stopReasonError, setStopReasonError] = useState<JitAccessErrorCode | null>(null)

  const headingId = useId()
  const requestFormHeadingId = useId()
  const scheduledAtId = useId()
  const scheduledAtHintId = useId()
  const scheduledAtErrorId = useId()
  const ticketInputId = useId()
  const requestReasonId = useId()
  const requestReasonErrorId = useId()

  const readScopeSelectId = useId()
  const auditCaptionId = useId()

  const totpInputId = useId()
  const totpHintId = useId()
  const totpErrorId = useId()
  const reviewReasonId = useId()
  const reviewReasonErrorId = useId()

  const cancelReasonId = useId()
  const cancelReasonErrorId = useId()

  const stopReasonId = useId()
  const stopReasonErrorId = useId()

  const scheduledAtRef = useRef<HTMLInputElement>(null)
  const requestReasonRef = useRef<HTMLTextAreaElement>(null)
  const totpInputRef = useRef<HTMLInputElement>(null)
  const reviewReasonRef = useRef<HTMLTextAreaElement>(null)
  const cancelReasonRef = useRef<HTMLTextAreaElement>(null)
  const stopReasonRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    onSessionChange?.(session)
  }, [session, onSessionChange])

  const hasTimedLifecycle = session.state === 'WAIT' || session.state === 'ACT' || session.state === 'REV' || session.state === 'SCOPE'

  // 单人延时到点自动转入 REV，倒计时归零自动收回访问权并刷新至 STALE
  useEffect(() => {
    if (!hasTimedLifecycle) return
    const tick = () => {
      const now = nowProvider ? nowProvider() : Date.now()
      setClockMs(now)
      setSession((prev) => syncJitAccessLifecycle(prev, { nowMs: now }))
    }
    const timer = window.setInterval(tick, 1000)
    return () => window.clearInterval(timer)
  }, [hasTimedLifecycle, nowProvider])

  const formatLocalizedStaff = (displayName: string | null, staffId: string | null): string => {
    const fallback = staffId ?? '—'
    if (!displayName) return fallback
    if (isEn && CJK_CHAR_RE.test(displayName)) return fallback
    return displayName
  }

  const formatLocalizedNote = (text: string): string => {
    if (isEn && CJK_CHAR_RE.test(text)) {
      return copy.statusCard.nonLatinReasonNote.replace('{count}', String(text.length))
    }
    return text
  }

  const resolveErrorText = (code: JitAccessErrorCode): string => copy.errors[code]

  const handleRequestSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setRequestBannerError(null)
    const now = getNowMs()
    setClockMs(now)

    const result = submitJitAccessRequest(session, {
      scope: selectedScope,
      durationMinutes: selectedDuration,
      reviewMode,
      initiatorStaffId: currentStaffId,
      initiatorDisplayName: currentStaffDisplayName ?? null,
      ticketId: ticketIdInput,
      scheduledEffectiveAt: reviewMode === 'DELAYED' ? scheduledAtInput : null,
      reason: requestReason,
      nowMs: now,
    })

    if (!result.ok) {
      if (result.errorCode === 'effective_at_required' || result.errorCode === 'effective_at_must_be_future') {
        setScheduledAtError(result.errorCode)
        scheduledAtRef.current?.focus()
        return
      }
      if (result.errorCode === 'reason_too_short') {
        setScheduledAtError(null)
        setRequestReasonError('reason_too_short')
        requestReasonRef.current?.focus()
        return
      }
      setRequestBannerError(result.errorCode)
      return
    }

    setScheduledAtError(null)
    setRequestReasonError(null)
    setReadGuardAlert(null)
    setSession(result.session)
    if (result.session.scope) {
      setReadScope(result.session.scope)
    }
    setRequestReason('')
  }

  const openApproveModal = () => {
    const check = canStaffApproveJitAccess(session, currentStaffId)
    if (!check.allowed) {
      if (check.errorCode === 'self_review_forbidden') {
        const now = getNowMs()
        const blocked = approveJitAccessRequest(session, {
          reviewerStaffId: currentStaffId,
          totpCode: '',
          reason: '',
          nowMs: now,
        })
        setSession(blocked.session)
      }
      return
    }
    setTotpCode('')
    setReviewReason('')
    setTotpError(null)
    setReviewReasonError(null)
    setApproveModalOpen(true)
  }

  const handleApproveSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const now = getNowMs()
    setClockMs(now)

    const result = approveJitAccessRequest(session, {
      reviewerStaffId: currentStaffId,
      reviewerDisplayName: currentStaffDisplayName ?? null,
      totpCode,
      expectedTotpCode,
      reason: reviewReason,
      nowMs: now,
    })

    setSession(result.session)

    if (!result.ok) {
      if (result.errorCode === 'mfa_totp_failed') {
        setTotpError('mfa_totp_failed')
        totpInputRef.current?.focus()
        return
      }
      if (result.errorCode === 'reason_too_short') {
        setTotpError(null)
        setReviewReasonError('reason_too_short')
        reviewReasonRef.current?.focus()
        return
      }
      setApproveModalOpen(false)
      setReadGuardAlert({ status: result.status, errorCode: result.errorCode })
      return
    }

    setTotpError(null)
    setReviewReasonError(null)
    setReadGuardAlert(null)
    if (result.session.scope) {
      setReadScope(result.session.scope)
    }
    setApproveModalOpen(false)
  }

  const openCancelModal = () => {
    setCancelReason('')
    setCancelReasonError(null)
    setCancelModalOpen(true)
  }

  const handleCancelSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const now = getNowMs()
    setClockMs(now)

    const result = cancelJitAccessRequest(session, {
      cancelledByStaffId: currentStaffId,
      reason: cancelReason,
      nowMs: now,
    })

    if (!result.ok) {
      if (result.errorCode === 'reason_too_short') {
        setCancelReasonError('reason_too_short')
        cancelReasonRef.current?.focus()
        return
      }
      return
    }

    setCancelReasonError(null)
    setReadGuardAlert(null)
    setSession(result.session)
    setCancelModalOpen(false)
  }

  const openStopModal = () => {
    setStopReason('')
    setStopReasonError(null)
    setStopModalOpen(true)
  }

  const handleStopSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const now = getNowMs()
    setClockMs(now)

    const result = emergencyStopJitAccess(session, {
      stoppedByStaffId: currentStaffId,
      reason: stopReason,
      nowMs: now,
    })

    if (!result.ok) {
      if (result.errorCode === 'reason_too_short') {
        setStopReasonError('reason_too_short')
        stopReasonRef.current?.focus()
        return
      }
      return
    }

    setStopReasonError(null)
    setReadGuardAlert(null)
    setSession(result.session)
    setStopModalOpen(false)
  }

  const handleCloseTicket = () => {
    const now = getNowMs()
    setClockMs(now)
    const result = closeLinkedTicketJitAccess(session, { nowMs: now })
    if (result.ok) {
      setReadGuardAlert(null)
      setSession(result.session)
    }
  }

  const handleReadSummary = () => {
    const now = getNowMs()
    setClockMs(now)
    const result = readJitTenantSummary(session, {
      requestedScope: readScope,
      readerStaffId: currentStaffId,
      readerDisplayName: currentStaffDisplayName ?? null,
      nowMs: now,
    })
    setSession(result.session)
    if (!result.ok) {
      setReadGuardAlert({ status: result.status, errorCode: result.errorCode })
    } else {
      setReadGuardAlert(null)
    }
  }

  const approveEligibility = canStaffApproveJitAccess(session, currentStaffId)
  const canApprove = approveEligibility.allowed
  const isSelfReviewBlocked =
    (session.state === 'PENDING_REVIEW' || session.state === 'SELF' || session.state === 'REV') &&
    session.initiatorStaffId !== null &&
    session.initiatorStaffId === currentStaffId
  const canCancel = session.state === 'PENDING_REVIEW' || session.state === 'SELF' || session.state === 'MFA_FAILED' || session.state === 'WAIT'
  const canEmergencyStop = session.state === 'ACT' || session.state === 'REV' || session.state === 'SCOPE'
  const canCloseLinkedTicket =
    Boolean(session.ticketId) &&
    !session.ticketClosed &&
    session.state !== 'UNREQUESTED' &&
    session.state !== 'CANCEL' &&
    session.state !== 'STOP' &&
    session.state !== 'STALE'

  const countdownTarget =
    session.state === 'WAIT'
      ? session.scheduledEffectiveAt
      : session.state === 'ACT' || session.state === 'REV' || session.state === 'SCOPE'
        ? session.expiresAt
        : null
  const countdown = countdownTarget ? formatJitCountdown(countdownTarget, clockMs) : null

  const showWatermarkedSummary = session.lastReadSummary !== null && (session.state === 'ACT' || session.state === 'REV') && !session.ticketClosed

  return (
    <section
      data-jit-access-panel={tenantId}
      data-jit-access-state={session.state}
      aria-labelledby={headingId}
      className="space-y-4 rounded-[var(--radius-card)] border border-line bg-canvas p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 id={headingId} className="text-sm font-semibold text-ink">
            {copy.title}
          </h3>
          <p className="mt-1 text-xs leading-5 text-ink-muted">{copy.subtitle}</p>
        </div>
        <StatusBadge tone={isLiveConnected ? 'ok' : 'pending'}>{isLiveConnected ? copy.liveHint : copy.offlineHint}</StatusBadge>
      </div>

      <div className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-xs font-semibold text-ink">{copy.statusCard.heading}</h4>
          <StatusBadge tone={STATE_BADGE_TONE[session.state]}>{copy.states[session.state]}</StatusBadge>
        </div>

        <p className="text-xs leading-5 text-ink-muted">{copy.stateDescriptions[session.state]}</p>

        {session.state === 'STALE' && session.staleReason ? (
          <p role="status" className="rounded-[var(--radius-control)] border border-warn/25 bg-warn-soft px-3.5 py-2.5 text-xs text-ink">
            {copy.staleReasons[session.staleReason]}
          </p>
        ) : null}

        {session.scope ? (
          <dl className="grid grid-cols-1 gap-2 rounded-[var(--radius-control)] border border-line bg-canvas p-3 text-xs sm:grid-cols-2">
            <div>
              <dt className="text-ink-muted">{copy.statusCard.authorizedScopeLabel}</dt>
              <dd className="mt-0.5 font-medium text-ink">{copy.scopes[session.scope]}</dd>
            </div>
            <div>
              <dt className="text-ink-muted">{copy.statusCard.actionTypeLabel}</dt>
              <dd className="mt-0.5 font-medium text-ink">{session.actionType ? copy.actionTypes[session.actionType] : '—'}</dd>
            </div>
            <div>
              <dt className="text-ink-muted">{copy.statusCard.initiatorLabel}</dt>
              <dd className="mt-0.5 font-medium text-ink">
                {formatLocalizedStaff(session.initiatorDisplayName, session.initiatorStaffId)}
                {session.requestedAt ? ` · ${formatJitKualaLumpurDateTime(session.requestedAt)}` : ''}
              </dd>
            </div>
            <div>
              <dt className="text-ink-muted">{copy.statusCard.ticketLabel}</dt>
              <dd className="mt-0.5 font-medium text-ink">
                {session.ticketId
                  ? session.ticketClosed
                    ? `${session.ticketId} (${copy.statusCard.ticketClosedTag})`
                    : session.ticketId
                  : copy.statusCard.noTicket}
              </dd>
            </div>
            {session.requestReason ? (
              <div className="sm:col-span-2">
                <dt className="text-ink-muted">{copy.form.reasonLabel}</dt>
                <dd className="mt-0.5 text-ink">{formatLocalizedNote(session.requestReason)}</dd>
              </div>
            ) : null}
          </dl>
        ) : null}

        {countdown ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-ok/25 bg-ok-soft px-3.5 py-2.5">
            <span className="text-xs font-medium text-ink">
              {session.state === 'WAIT' ? copy.statusCard.waitCountdownLabel : copy.statusCard.activeCountdownLabel}
            </span>
            <span data-jit-access-countdown="" className="type-metric text-ok">
              {countdown.formatted}
            </span>
          </div>
        ) : null}

        {isSelfReviewBlocked ? (
          <p
            data-jit-self-block=""
            role="status"
            className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft px-3.5 py-2.5 text-xs font-medium text-ink"
          >
            {copy.statusCard.selfReviewBlocked}
          </p>
        ) : null}

        {canApprove || canCancel || canEmergencyStop || canCloseLinkedTicket ? (
          <div className="flex flex-wrap items-center gap-2 pt-1">
            {canApprove ? (
              <button
                type="button"
                data-jit-action="open-approve"
                onClick={openApproveModal}
                className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
              >
                {session.state === 'REV' ? copy.statusCard.postReviewButton : copy.statusCard.approveButton}
              </button>
            ) : null}

            {canCancel ? (
              <button
                type="button"
                data-jit-action="open-cancel"
                onClick={openCancelModal}
                className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
              >
                {copy.statusCard.cancelButton}
              </button>
            ) : null}

            {canEmergencyStop ? (
              <button
                type="button"
                data-jit-action="open-stop"
                onClick={openStopModal}
                className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-danger/40 bg-surface px-4 text-sm font-medium text-danger hover:bg-danger-soft"
              >
                {copy.statusCard.stopButton}
              </button>
            ) : null}

            {canCloseLinkedTicket ? (
              <button
                type="button"
                data-jit-action="close-ticket"
                onClick={handleCloseTicket}
                className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
              >
                {copy.statusCard.closeTicketButton}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>

      <form
        data-jit-request-form=""
        aria-labelledby={requestFormHeadingId}
        onSubmit={handleRequestSubmit}
        noValidate
        className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4"
      >
        <h4 id={requestFormHeadingId} className="text-xs font-semibold text-ink">
          {copy.form.heading}
        </h4>

        <fieldset className="space-y-2">
          <legend className="text-xs font-medium text-ink-muted">{copy.form.scopeLegend}</legend>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {JIT_ACCESS_SCOPES.map((scopeItem) => {
              const checked = selectedScope === scopeItem
              return (
                <label
                  key={scopeItem}
                  className={`ui-interactive flex min-h-11 cursor-pointer items-center gap-2.5 rounded-[var(--radius-control)] border px-3 py-2 text-xs font-medium ${
                    checked ? 'border-brand bg-brand-soft text-ink' : 'border-line bg-canvas text-ink-muted hover:bg-surface-hover'
                  }`}
                >
                  <input
                    type="radio"
                    name="jitScope"
                    value={scopeItem}
                    checked={checked}
                    onChange={() => {
                      setSelectedScope(scopeItem)
                    }}
                  />
                  <span>{copy.scopes[scopeItem]}</span>
                </label>
              )
            })}
          </div>
        </fieldset>

        <fieldset className="space-y-2">
          <legend className="text-xs font-medium text-ink-muted">{copy.form.durationLegend}</legend>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {JIT_DURATION_MINUTES.map((mins) => {
              const checked = selectedDuration === mins
              const labelKey = String(mins) as '15' | '30' | '60'
              return (
                <label
                  key={mins}
                  className={`ui-interactive flex min-h-11 cursor-pointer items-center gap-2.5 rounded-[var(--radius-control)] border px-3 py-2 text-xs font-medium ${
                    checked ? 'border-brand bg-brand-soft text-ink' : 'border-line bg-canvas text-ink-muted hover:bg-surface-hover'
                  }`}
                >
                  <input
                    type="radio"
                    name="jitDuration"
                    value={String(mins)}
                    checked={checked}
                    onChange={() => {
                      if (isValidJitDuration(mins)) {
                        setSelectedDuration(mins)
                      }
                    }}
                  />
                  <span>{copy.durations[labelKey]}</span>
                </label>
              )
            })}
          </div>
        </fieldset>

        <fieldset className="space-y-2">
          <legend className="text-xs font-medium text-ink-muted">{copy.form.modeLegend}</legend>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {(['SECOND_PERSON', 'DELAYED'] as const).map((modeItem) => {
              const checked = reviewMode === modeItem
              return (
                <label
                  key={modeItem}
                  className={`ui-interactive flex min-h-11 cursor-pointer items-center gap-2.5 rounded-[var(--radius-control)] border px-3 py-2 text-xs font-medium ${
                    checked ? 'border-brand bg-brand-soft text-ink' : 'border-line bg-canvas text-ink-muted hover:bg-surface-hover'
                  }`}
                >
                  <input
                    type="radio"
                    name="jitReviewMode"
                    value={modeItem}
                    checked={checked}
                    onChange={() => {
                      setReviewMode(modeItem)
                      setScheduledAtError(null)
                    }}
                  />
                  <span>{copy.modes[modeItem]}</span>
                </label>
              )
            })}
          </div>
        </fieldset>

        {reviewMode === 'DELAYED' ? (
          <div>
            <label htmlFor={scheduledAtId} className="block text-xs font-medium text-ink-muted">
              {copy.form.scheduledAtLabel}
            </label>
            <p id={scheduledAtHintId} className="mt-0.5 text-xs text-ink-muted">
              {copy.form.scheduledAtHint}
            </p>
            <input
              ref={scheduledAtRef}
              id={scheduledAtId}
              name="scheduledEffectiveAt"
              type="datetime-local"
              required
              aria-invalid={scheduledAtError ? 'true' : 'false'}
              aria-describedby={scheduledAtError ? `${scheduledAtHintId} ${scheduledAtErrorId}` : scheduledAtHintId}
              value={scheduledAtInput}
              onChange={(event) => {
                setScheduledAtInput(event.target.value)
                if (scheduledAtError) setScheduledAtError(null)
              }}
              className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
            />
            {scheduledAtError ? (
              <p id={scheduledAtErrorId} role="alert" className="mt-1 text-xs text-danger">
                {resolveErrorText(scheduledAtError)}
              </p>
            ) : null}
          </div>
        ) : null}

        <div>
          <label htmlFor={ticketInputId} className="block text-xs font-medium text-ink-muted">
            {copy.form.ticketIdLabel}
          </label>
          <input
            id={ticketInputId}
            name="ticketId"
            type="text"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            value={ticketIdInput}
            onChange={(event) => setTicketIdInput(event.target.value)}
            placeholder={copy.form.ticketIdPlaceholder}
            className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
          />
        </div>

        <div>
          <label htmlFor={requestReasonId} className="block text-xs font-medium text-ink-muted">
            {copy.form.reasonLabel}
          </label>
          <textarea
            ref={requestReasonRef}
            id={requestReasonId}
            name="reason"
            rows={3}
            required
            aria-invalid={requestReasonError ? 'true' : 'false'}
            aria-describedby={requestReasonError ? requestReasonErrorId : undefined}
            value={requestReason}
            onChange={(event) => {
              setRequestReason(event.target.value)
              if (requestReasonError && isValidJitReason(event.target.value)) {
                setRequestReasonError(null)
              }
            }}
            placeholder={copy.form.reasonPlaceholder}
            className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
          />
          {requestReasonError ? (
            <p id={requestReasonErrorId} role="alert" className="mt-1 text-xs text-danger">
              {resolveErrorText(requestReasonError)}
            </p>
          ) : null}
        </div>

        {requestBannerError ? (
          <p role="alert" className="rounded-[var(--radius-control)] bg-danger-soft px-3 py-2 text-xs text-danger">
            {resolveErrorText(requestBannerError)}
          </p>
        ) : null}

        <div className="flex flex-wrap items-center justify-end">
          <button
            type="submit"
            data-jit-action="submit-request"
            className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
          >
            {copy.form.submitButton}
          </button>
        </div>
      </form>

      <div className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-4">
        <h4 className="text-xs font-semibold text-ink">{copy.reader.heading}</h4>

        <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <div className="min-w-0 flex-1">
            <label htmlFor={readScopeSelectId} className="block text-xs font-medium text-ink-muted">
              {copy.reader.scopeSelectLabel}
            </label>
            <select
              id={readScopeSelectId}
              name="readScope"
              data-jit-read-scope-select=""
              value={readScope}
              onChange={(event) => {
                const candidate = event.target.value
                if (isValidJitScope(candidate)) {
                  setReadScope(candidate)
                }
              }}
              className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
            >
              {JIT_ACCESS_SCOPES.map((scopeItem) => (
                <option key={scopeItem} value={scopeItem}>
                  {copy.scopes[scopeItem]}
                </option>
              ))}
            </select>
          </div>

          <button
            type="button"
            data-jit-action="read-summary"
            onClick={handleReadSummary}
            className="ui-interactive ui-press-outline inline-flex min-h-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
          >
            {copy.reader.readButton}
          </button>
        </div>

        {readGuardAlert ? (
          <div
            data-jit-guard-alert=""
            data-jit-error-code={readGuardAlert.errorCode}
            data-jit-http-status={String(readGuardAlert.status)}
            role="alert"
            className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3.5 py-2.5 text-xs font-medium text-danger"
          >
            {resolveErrorText(readGuardAlert.errorCode)}
          </div>
        ) : null}

        {showWatermarkedSummary && session.lastReadSummary ? (
          <article
            data-jit-readonly-summary={session.lastReadSummary.scope}
            className="space-y-3 rounded-[var(--radius-card)] border border-ok/30 bg-ok-soft p-4"
          >
            <div
              data-jit-watermark=""
              className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-ok/25 bg-surface px-3.5 py-2.5 text-xs"
            >
              <span className="font-mono font-semibold text-ink">{copy.reader.watermarkLead.replace('{badge}', session.lastReadSummary.watermarkBadge)}</span>
              <span className="text-ink-muted">
                <span data-watermark-field="staff">
                  {`${copy.reader.watermarkStaffLabel}: ${formatLocalizedStaff(session.lastReadSummary.readerDisplayName, session.lastReadSummary.readerStaffId)}`}
                </span>
                {' · '}
                <span data-watermark-field="scope">{`${copy.reader.watermarkScopeLabel}: ${copy.scopes[session.lastReadSummary.scope]}`}</span>
                {' · '}
                <span data-watermark-field="time">{`${copy.reader.watermarkTimeLabel}: ${session.lastReadSummary.readAtKl}`}</span>
              </span>
            </div>

            <PolicyNotice tone="warn">{copy.reader.exportDisabledNotice}</PolicyNotice>

            <div className="space-y-2 rounded-[var(--radius-control)] border border-line bg-surface p-3.5">
              <h5 className="text-xs font-semibold text-ink">{copy.reader.summaryHeading}</h5>
              <dl className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-2">
                <div>
                  <dt className="text-ink-muted">{copy.reader.tenantLabel}</dt>
                  <dd className="mt-0.5 font-medium text-ink">{tenantId}</dd>
                </div>
                <div>
                  <dt className="text-ink-muted">{copy.reader.legalNameLabel}</dt>
                  <dd className="mt-0.5 font-medium text-ink">{liveTenantSummary ? liveTenantSummary.legalName : copy.reader.pendingDataValue}</dd>
                </div>
                <div>
                  <dt className="text-ink-muted">{copy.reader.domainLabel}</dt>
                  <dd className="mt-0.5 font-medium text-ink">{liveTenantSummary ? (liveTenantSummary.primaryDomain ?? liveTenantSummary.slug) : '—'}</dd>
                </div>
                <div>
                  <dt className="text-ink-muted">{copy.reader.trustStatusLabel}</dt>
                  <dd className="mt-0.5 font-medium text-ink">
                    {liveTenantSummary ? `${liveTenantSummary.trustLevel} · ${liveTenantSummary.siteStatus}` : '—'}
                  </dd>
                </div>
                <div className="sm:col-span-2">
                  <dt className="text-ink-muted">{copy.reader.scopeContentLabel}</dt>
                  <dd className="mt-0.5 text-ink">{liveTenantSummary ? copy.reader.liveScopeReady : copy.reader.pendingDataValue}</dd>
                </div>
              </dl>
            </div>
          </article>
        ) : null}
      </div>

      <section
        data-jit-audit-log=""
        aria-labelledby={auditCaptionId}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: mwg responsive-table requires keyboard-scrollable container wrapper
        tabIndex={0}
        className="w-full max-w-full overflow-x-auto rounded-[var(--radius-card)] border border-line bg-surface"
      >
        <table className="w-full min-w-[540px] border-collapse text-left text-xs">
          <caption id={auditCaptionId} className="border-b border-line bg-surface px-4 py-3 text-left text-xs font-medium text-ink-muted">
            {copy.auditTable.caption}
          </caption>
          <thead className="bg-surface-muted/70 text-xs font-medium text-ink-muted">
            <tr>
              <th scope="col" className="border-b border-line px-4 py-2.5 font-medium whitespace-nowrap">
                {copy.auditTable.cols.time}
              </th>
              <th scope="col" className="border-b border-line px-4 py-2.5 font-medium whitespace-nowrap">
                {copy.auditTable.cols.auditBadge}
              </th>
              <th scope="col" className="border-b border-line px-4 py-2.5 font-medium whitespace-nowrap">
                {copy.auditTable.cols.reader}
              </th>
              <th scope="col" className="border-b border-line px-4 py-2.5 font-medium whitespace-nowrap">
                {copy.auditTable.cols.scope}
              </th>
              <th scope="col" className="border-b border-line px-4 py-2.5 font-medium whitespace-nowrap">
                {copy.auditTable.cols.actionType}
              </th>
            </tr>
          </thead>
          <tbody>
            {session.auditLog.length > 0 ? (
              session.auditLog.map((entry) => (
                <tr key={entry.auditId} data-jit-audit-row={entry.auditId} className="border-b border-line last:border-b-0">
                  <td className="px-4 py-2.5 text-ink whitespace-nowrap">{entry.readAtKl}</td>
                  <td className="px-4 py-2.5 font-mono font-medium text-ink whitespace-nowrap">{entry.watermarkBadge}</td>
                  <td className="px-4 py-2.5 text-ink">{formatLocalizedStaff(entry.readerDisplayName, entry.readerStaffId)}</td>
                  <td className="px-4 py-2.5 text-ink">{copy.scopes[entry.scope]}</td>
                  <td className="px-4 py-2.5 text-ink">{copy.actionTypes[entry.actionType]}</td>
                </tr>
              ))
            ) : (
              <tr>
                <td colSpan={5} className="px-4 py-6 text-center text-xs text-ink-muted">
                  {copy.auditTable.empty}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </section>

      <JitAccessDialog
        open={approveModalOpen}
        onClose={() => setApproveModalOpen(false)}
        modalId="totp-approve"
        title={copy.approveModal.title}
        subtitle={copy.approveModal.subtitle}
        closeLabel={copy.approveModal.closeButton}
      >
        <form onSubmit={handleApproveSubmit} noValidate className="space-y-4">
          <div>
            <label htmlFor={totpInputId} className="block text-xs font-medium text-ink-muted">
              {copy.approveModal.totpLabel}
            </label>
            <p id={totpHintId} className="mt-0.5 text-xs text-ink-muted">
              {copy.approveModal.totpHint}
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
                if (totpError && isValidJitTotpCode(event.target.value)) {
                  setTotpError(null)
                }
              }}
              placeholder={copy.approveModal.totpPlaceholder}
              className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 font-mono text-sm tracking-widest text-ink placeholder:font-sans placeholder:tracking-normal placeholder:text-ink-subtle"
            />
            {totpError ? (
              <p id={totpErrorId} role="alert" className="mt-1 text-xs text-danger">
                {resolveErrorText(totpError)}
              </p>
            ) : null}
          </div>

          <div>
            <label htmlFor={reviewReasonId} className="block text-xs font-medium text-ink-muted">
              {copy.approveModal.reasonLabel}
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
                if (reviewReasonError && isValidJitReason(event.target.value)) {
                  setReviewReasonError(null)
                }
              }}
              placeholder={copy.approveModal.reasonPlaceholder}
              className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
            />
            {reviewReasonError ? (
              <p id={reviewReasonErrorId} role="alert" className="mt-1 text-xs text-danger">
                {resolveErrorText(reviewReasonError)}
              </p>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line pt-4">
            <button
              type="button"
              data-safe-cancel=""
              // biome-ignore lint/a11y/noAutofocus: mwg dialog rule requires autofocus on safe cancel action inside confirmation modals
              autoFocus
              onClick={() => setApproveModalOpen(false)}
              className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {copy.approveModal.cancelButton}
            </button>
            <button
              type="submit"
              className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
            >
              {copy.approveModal.confirmButton}
            </button>
          </div>
        </form>
      </JitAccessDialog>

      <JitAccessDialog
        open={cancelModalOpen}
        onClose={() => setCancelModalOpen(false)}
        modalId="cancel-confirm"
        title={copy.cancelModal.title}
        subtitle={copy.cancelModal.subtitle}
        closeLabel={copy.cancelModal.closeButton}
      >
        <form onSubmit={handleCancelSubmit} noValidate className="space-y-4">
          <div>
            <label htmlFor={cancelReasonId} className="block text-xs font-medium text-ink-muted">
              {copy.cancelModal.reasonLabel}
            </label>
            <textarea
              ref={cancelReasonRef}
              id={cancelReasonId}
              name="cancelReason"
              rows={3}
              required
              aria-invalid={cancelReasonError ? 'true' : 'false'}
              aria-describedby={cancelReasonError ? cancelReasonErrorId : undefined}
              value={cancelReason}
              onChange={(event) => {
                setCancelReason(event.target.value)
                if (cancelReasonError && isValidJitReason(event.target.value)) {
                  setCancelReasonError(null)
                }
              }}
              placeholder={copy.cancelModal.reasonPlaceholder}
              className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
            />
            {cancelReasonError ? (
              <p id={cancelReasonErrorId} role="alert" className="mt-1 text-xs text-danger">
                {resolveErrorText(cancelReasonError)}
              </p>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line pt-4">
            <button
              type="button"
              data-safe-cancel=""
              // biome-ignore lint/a11y/noAutofocus: mwg dialog rule requires autofocus on safe cancel action inside confirmation modals
              autoFocus
              onClick={() => setCancelModalOpen(false)}
              className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {copy.cancelModal.cancelButton}
            </button>
            <button
              type="submit"
              className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-danger px-4 text-sm font-medium text-on-brand hover:opacity-95"
            >
              {copy.cancelModal.confirmButton}
            </button>
          </div>
        </form>
      </JitAccessDialog>

      <JitAccessDialog
        open={stopModalOpen}
        onClose={() => setStopModalOpen(false)}
        modalId="emergency-stop"
        title={copy.stopModal.title}
        subtitle={copy.stopModal.subtitle}
        closeLabel={copy.stopModal.closeButton}
      >
        <form onSubmit={handleStopSubmit} noValidate className="space-y-4">
          <div>
            <label htmlFor={stopReasonId} className="block text-xs font-medium text-ink-muted">
              {copy.stopModal.reasonLabel}
            </label>
            <textarea
              ref={stopReasonRef}
              id={stopReasonId}
              name="stopReason"
              rows={3}
              required
              aria-invalid={stopReasonError ? 'true' : 'false'}
              aria-describedby={stopReasonError ? stopReasonErrorId : undefined}
              value={stopReason}
              onChange={(event) => {
                setStopReason(event.target.value)
                if (stopReasonError && isValidJitReason(event.target.value)) {
                  setStopReasonError(null)
                }
              }}
              placeholder={copy.stopModal.reasonPlaceholder}
              className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
            />
            {stopReasonError ? (
              <p id={stopReasonErrorId} role="alert" className="mt-1 text-xs text-danger">
                {resolveErrorText(stopReasonError)}
              </p>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line pt-4">
            <button
              type="button"
              data-safe-cancel=""
              // biome-ignore lint/a11y/noAutofocus: mwg dialog rule requires autofocus on safe cancel action inside destructive confirmation modals
              autoFocus
              onClick={() => setStopModalOpen(false)}
              className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {copy.stopModal.cancelButton}
            </button>
            <button
              type="submit"
              className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-danger px-4 text-sm font-medium text-on-brand hover:opacity-95"
            >
              {copy.stopModal.confirmButton}
            </button>
          </div>
        </form>
      </JitAccessDialog>
    </section>
  )
}

'use client'

// UI-DK-15 / ADM-AUTOMATION-APPROVALS-UI：基于原生 <dialog> + showModal() 的批准/驳回二次确认模态框。
// 遵循 MWG dialog / accessibility / forms 指南：不添加冗余模态 ARIA 属性，在驳回时强制校验 >= 4 个非空白字符原因，
// 在高风险批准时强制显式勾选影响范围确认，关闭时精准归还触发焦点。
import { type FormEvent, useEffect, useId, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { ApprovalQuoteFacts } from './approval-quote-facts'
import { type ApprovalQueueItem, MIN_REJECTION_REASON_LENGTH, validateApprovalDecision } from './automation-approvals-model'
import type zhCN from './messages.zh-CN.json'

type ApprovalsCopy = typeof zhCN

export type DecisionDialogMode = 'APPROVE' | 'REJECT'

export interface ApprovalDecisionDialogProps {
  readonly copy: ApprovalsCopy
  readonly open: boolean
  readonly mode: DecisionDialogMode | null
  readonly target: ApprovalQueueItem | null
  readonly submitting: boolean
  readonly submitError: string | null
  readonly onCancel: () => void
  readonly onConfirm: (payload: { readonly decision: DecisionDialogMode; readonly reason: string; readonly scopeAcknowledged: boolean }) => void
}

export function ApprovalDecisionDialog({ copy, open, mode, target, submitting, submitError, onCancel, onConfirm }: ApprovalDecisionDialogProps) {
  const [reason, setReason] = useState('')
  const [scopeAcknowledged, setScopeAcknowledged] = useState(false)
  const [validationError, setValidationError] = useState<'REASON_TOO_SHORT' | 'HIGH_RISK_ACK_REQUIRED' | null>(null)

  const titleId = useId()
  const descId = useId()
  const reasonInputId = useId()
  const reasonHintId = useId()
  const reasonErrorId = useId()
  const ackCheckboxId = useId()
  const ackHintId = useId()
  const ackErrorId = useId()

  const dialogRef = useRef<HTMLDialogElement>(null)
  const reasonTextareaRef = useRef<HTMLTextAreaElement>(null)
  const ackCheckboxRef = useRef<HTMLInputElement>(null)
  const cancelBtnRef = useRef<HTMLButtonElement>(null)
  const invokerRef = useRef<HTMLElement | null>(null)
  const wasOpenRef = useRef(false)

  const isHighRiskApprove = mode === 'APPROVE' && target?.riskTier === 'HIGH'

  useEffect(() => {
    if (open) {
      setReason('')
      setScopeAcknowledged(false)
      setValidationError(null)
    }
  }, [open])

  useEffect(() => {
    const dlg = dialogRef.current
    if (!dlg) return

    if (open && !wasOpenRef.current) {
      invokerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
      wasOpenRef.current = true
      if (!dlg.open) {
        if (typeof dlg.showModal === 'function') {
          try {
            dlg.showModal()
          } catch {
            dlg.setAttribute('open', '')
          }
        } else {
          dlg.setAttribute('open', '')
        }
      }
      if (mode === 'REJECT') {
        reasonTextareaRef.current?.focus()
      } else if (target?.riskTier === 'HIGH') {
        ackCheckboxRef.current?.focus()
      } else {
        cancelBtnRef.current?.focus()
      }
      return
    }

    if (!open && wasOpenRef.current) {
      wasOpenRef.current = false
      if (dlg.open) {
        if (typeof dlg.close === 'function') {
          try {
            dlg.close()
          } catch {
            dlg.removeAttribute('open')
          }
        } else {
          dlg.removeAttribute('open')
        }
      } else {
        dlg.removeAttribute('open')
      }
      const invoker = invokerRef.current
      invokerRef.current = null
      if (invoker?.isConnected) {
        invoker.focus()
      }
    }
  }, [open, mode, target?.riskTier])

  function handleFormSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!target || !mode || submitting) return

    const check = validateApprovalDecision({
      decision: mode,
      riskTier: target.riskTier,
      reason,
      scopeAcknowledged,
    })

    if (!check.ok) {
      setValidationError(check.errorCode)
      if (check.errorCode === 'REASON_TOO_SHORT') {
        reasonTextareaRef.current?.focus()
      } else {
        ackCheckboxRef.current?.focus()
      }
      return
    }

    setValidationError(null)
    onConfirm({
      decision: mode,
      reason: reason.trim(),
      scopeAcknowledged: isHighRiskApprove ? scopeAcknowledged : false,
    })
  }

  const isReject = mode === 'REJECT'

  return (
    <dialog
      ref={dialogRef}
      data-approval-dialog=""
      data-dialog-mode={mode ?? 'closed'}
      aria-labelledby={titleId}
      aria-describedby={descId}
      onCancel={(event) => {
        event.preventDefault()
        if (!submitting) {
          onCancel()
        }
      }}
      className="fixed inset-x-0 bottom-0 top-auto m-0 mx-auto w-full max-w-lg rounded-t-[var(--radius-card)] border border-line bg-surface p-5 text-ink shadow-[var(--shadow-floating)] backdrop:bg-scrim sm:inset-0 sm:m-auto sm:rounded-[var(--radius-card)]"
    >
      {target && mode ? (
        <form onSubmit={handleFormSubmit} noValidate className="space-y-4">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-[var(--radius-control)] border border-line bg-canvas px-2 py-0.5 font-mono text-xs text-ink-muted">
                {target.refCode}
              </span>
              <span
                className={`type-caption inline-flex rounded-[var(--radius-pill)] px-2.5 py-0.5 font-semibold ${
                  target.riskTier === 'HIGH' ? 'bg-danger-soft text-danger' : target.riskTier === 'MEDIUM' ? 'bg-warn-soft text-warn' : 'bg-info-soft text-info'
                }`}
              >
                {copy.filters.riskOptions[target.riskTier]}
              </span>
            </div>
            <h3 id={titleId} className="type-h2 text-ink">
              {isReject ? copy.dialog.rejectTitle : copy.dialog.approveTitle}
            </h3>
            <p id={descId} className="type-caption text-ink-muted">
              {isReject ? copy.dialog.rejectDesc : copy.dialog.approveDesc}
            </p>
          </div>

          <div className="space-y-2.5 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5 text-sm">
            <p className="font-semibold text-ink [overflow-wrap:anywhere]">{target.title}</p>
            {target.quote ? (
              <ApprovalQuoteFacts copy={copy} quote={target.quote} brief />
            ) : (
              <div className="space-y-1">
                <p className="type-caption font-medium text-ink-muted">{copy.queue.fields.proposedAction}</p>
                <p className="type-body text-ink [overflow-wrap:anywhere]">{target.proposedAction}</p>
              </div>
            )}
            <div className="space-y-1 border-t border-line pt-2">
              <p className="type-caption font-medium text-ink-muted">{copy.queue.fields.impactScope}</p>
              <p className="type-body text-ink [overflow-wrap:anywhere]">{target.impactScope}</p>
            </div>
          </div>

          {isHighRiskApprove ? (
            <div className="space-y-2.5 rounded-[var(--radius-control)] border border-warn/40 bg-warn-soft p-3.5">
              <div id={ackHintId} className="space-y-1">
                <p className="type-body-strong text-warn">{copy.dialog.highRiskWarningTitle}</p>
                <p className="type-caption text-ink">{copy.dialog.highRiskWarningBody}</p>
              </div>
              <div className="flex min-h-11 items-center gap-3 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-1.5">
                <input
                  ref={ackCheckboxRef}
                  id={ackCheckboxId}
                  name="scopeAcknowledged"
                  type="checkbox"
                  data-approval-input="ack-high-risk"
                  checked={scopeAcknowledged}
                  disabled={submitting}
                  aria-invalid={validationError === 'HIGH_RISK_ACK_REQUIRED' ? 'true' : undefined}
                  aria-describedby={validationError === 'HIGH_RISK_ACK_REQUIRED' ? `${ackHintId} ${ackErrorId}` : ackHintId}
                  onChange={(event) => {
                    const checked = event.target.checked
                    setScopeAcknowledged(checked)
                    if (checked && validationError === 'HIGH_RISK_ACK_REQUIRED') {
                      setValidationError(null)
                    }
                  }}
                  className="size-4 shrink-0 accent-brand"
                />
                <label htmlFor={ackCheckboxId} className="flex min-h-11 flex-1 cursor-pointer items-center text-sm text-ink">
                  {copy.dialog.highRiskAckLabel}
                </label>
              </div>
              {validationError === 'HIGH_RISK_ACK_REQUIRED' ? (
                <p id={ackErrorId} role="alert" data-approval-validation-error="high-risk-ack" className="type-caption font-medium text-danger">
                  {copy.dialog.highRiskAckError}
                </p>
              ) : null}
            </div>
          ) : null}

          {isReject ? (
            <div className="space-y-1.5">
              <label htmlFor={reasonInputId} className="block type-body-strong text-ink">
                {copy.dialog.reasonLabel}
              </label>
              <p id={reasonHintId} className="type-caption text-ink-muted">
                {copy.dialog.reasonHint}
              </p>
              <textarea
                ref={reasonTextareaRef}
                id={reasonInputId}
                name="rejectionReason"
                rows={3}
                required
                minLength={MIN_REJECTION_REASON_LENGTH}
                disabled={submitting}
                data-approval-input="reject-reason"
                value={reason}
                placeholder={copy.dialog.reasonPlaceholder}
                aria-invalid={validationError === 'REASON_TOO_SHORT' ? 'true' : undefined}
                aria-describedby={validationError === 'REASON_TOO_SHORT' ? `${reasonHintId} ${reasonErrorId}` : reasonHintId}
                onChange={(event) => {
                  const next = event.target.value
                  setReason(next)
                  if (validationError === 'REASON_TOO_SHORT' && next.trim().length >= MIN_REJECTION_REASON_LENGTH) {
                    setValidationError(null)
                  }
                }}
                className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-canvas p-3 text-sm text-ink"
              />
              {validationError === 'REASON_TOO_SHORT' ? (
                <p id={reasonErrorId} role="alert" data-approval-validation-error="reason-length" className="type-caption font-medium text-danger">
                  {copy.dialog.reasonTooShortError}
                </p>
              ) : null}
            </div>
          ) : null}

          {submitError ? (
            <p
              role="alert"
              data-approval-submit-error=""
              className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3.5 py-2.5 text-xs text-danger"
            >
              {submitError}
            </p>
          ) : null}

          <div className="flex flex-wrap justify-end gap-2 border-t border-line pt-3">
            <Button
              ref={cancelBtnRef}
              type="button"
              variant="outline"
              data-approval-dialog-action="cancel"
              disabled={submitting}
              className="ui-press-outline min-h-11"
              onClick={onCancel}
            >
              {copy.dialog.cancelBtn}
            </Button>
            <Button type="submit" variant={isReject ? 'danger' : 'default'} data-approval-dialog-action="confirm" disabled={submitting} className="min-h-11">
              {submitting ? copy.dialog.submittingBtn : isReject ? copy.dialog.confirmRejectBtn : copy.dialog.confirmApproveBtn}
            </Button>
          </div>
        </form>
      ) : null}
    </dialog>
  )
}

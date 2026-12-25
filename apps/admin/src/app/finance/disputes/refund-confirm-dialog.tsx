'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { useId } from 'react'
import { Button } from '@/components/ui/button'
import { DataRow } from '@/components/ui/data-row'
import { Dialog } from '@/components/ui/dialog'
import { type FinanceDisputesMessages, formatMinorAmount, type NormalizedRefundablePayment, type RefundValidationErrorCode } from './dispute-bankslip-model'

export interface RefundConfirmDialogTarget {
  readonly payment: NormalizedRefundablePayment
  readonly requestedMinor: bigint
  readonly remainingAfterRefundMinor: bigint
  readonly cleanReason: string
}

export type RefundStepUpReason = keyof FinanceDisputesMessages['refunds']['dialog']['codeErrors']

export interface RefundConfirmDialogProps {
  readonly locale: EnabledAdminLocale
  readonly copy: FinanceDisputesMessages
  readonly target: RefundConfirmDialogTarget | null
  readonly authConfirmed: boolean
  readonly authError: RefundValidationErrorCode | null
  readonly submitError: string | null
  readonly submitting: boolean
  readonly stepUp: { readonly reason: RefundStepUpReason; readonly code: string } | null
  readonly onChangeStepUpCode: (code: string) => void
  readonly onChangeAuthConfirmed: (checked: boolean) => void
  readonly onCancel: () => void
  readonly onConfirmRefund: () => void
}

/**
 * 原路退款授权二次确认模态弹窗（复用共用原生 `<dialog>` + `showModal()` 原语）：
 * - 遵循 MWG dialog / light-dismiss-a-dialog / accessible-error-announcement / form-factor-adaptation；
 * - 不附加冗余 role="dialog" 或 aria-modal；必须显式勾选原路退款授权复选框方可提交请求。
 */
export function RefundConfirmDialog({
  locale,
  copy,
  target,
  authConfirmed,
  authError,
  submitError,
  submitting,
  stepUp,
  onChangeStepUpCode,
  onChangeAuthConfirmed,
  onCancel,
  onConfirmRefund,
}: RefundConfirmDialogProps) {
  const baseId = useId()
  const authCheckboxId = `${baseId}-confirm-refund-auth`
  const authDescId = `${baseId}-confirm-refund-desc`
  const authErrorId = `${baseId}-confirm-refund-error`

  const authErrorMsg = authError ? copy.refunds.form.errors[authError] : null

  return (
    <Dialog
      id="finance-refund-confirm-dialog"
      open={target !== null}
      onOpenChange={(open) => {
        if (!open && !submitting) {
          onCancel()
        }
      }}
      title={copy.refunds.dialog.title}
      description={copy.refunds.dialog.description}
      closeLabel={copy.refunds.dialog.closeLabel}
      preventDismiss={submitting}
      footer={
        <>
          <Button type="button" variant="outline" data-action="cancel-refund-dialog" disabled={submitting} onClick={onCancel} className="min-h-11">
            {copy.refunds.dialog.cancelBtn}
          </Button>
          <Button type="button" data-action="confirm-refund" disabled={submitting} onClick={onConfirmRefund} className="min-h-11">
            {submitting ? copy.refunds.dialog.submittingBtn : copy.refunds.dialog.confirmBtn}
          </Button>
        </>
      }
    >
      {target ? (
        <div className="min-w-0 space-y-4">
          <div className="grid grid-cols-1 gap-2 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5 sm:grid-cols-2">
            <DataRow label={copy.refunds.dialog.orderLabel} value={`${target.payment.shortRef} · ${target.payment.orderTitle}`} className="sm:col-span-2" />
            <DataRow
              label={copy.refunds.dialog.maxRefundableLabel}
              value={formatMinorAmount(target.payment.refundableBalanceMinor, target.payment.currency, locale)}
            />
            <DataRow label={copy.refunds.dialog.requestedRefundLabel} value={formatMinorAmount(target.requestedMinor, target.payment.currency, locale)} />
            <DataRow
              label={copy.refunds.dialog.remainingAfterLabel}
              value={formatMinorAmount(target.remainingAfterRefundMinor, target.payment.currency, locale)}
              className="sm:col-span-2"
            />
            <DataRow label={copy.refunds.dialog.reasonLabel} value={target.cleanReason} className="sm:col-span-2" />
          </div>

          {submitError ? (
            <div role="alert" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3 text-xs text-danger">
              {submitError}
            </div>
          ) : null}

          {stepUp ? (
            <div className="flex min-w-0 flex-col gap-1.5">
              <label htmlFor={`${baseId}-code`} className="text-sm font-medium text-ink">
                {copy.refunds.dialog.codeLabel}
              </label>
              <input
                id={`${baseId}-code`}
                name="stepUpCode"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={stepUp.code}
                disabled={submitting}
                aria-describedby={`${baseId}-code-help`}
                onChange={(e) => onChangeStepUpCode(e.target.value)}
                className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2 text-base text-ink tabular-nums focus-visible:border-brand"
              />
              <p id={`${baseId}-code-help`} role="alert" className="text-xs text-danger [overflow-wrap:anywhere]">
                {copy.refunds.dialog.codeErrors[stepUp.reason]}
              </p>
              {stepUp.reason === 'not_enrolled' ? (
                <Link href="/settings/two-factor" className="inline-flex min-h-11 items-center text-sm text-brand underline">
                  {copy.refunds.dialog.enrolLink}
                </Link>
              ) : null}
            </div>
          ) : null}

          <div className="flex min-w-0 flex-col gap-1.5 rounded-[var(--radius-control)] border border-line bg-surface-muted p-3.5">
            <label htmlFor={authCheckboxId} className="flex min-h-11 cursor-pointer items-start gap-3 py-1">
              <input
                id={authCheckboxId}
                name="confirmRefundAuth"
                type="checkbox"
                checked={authConfirmed}
                disabled={submitting}
                aria-invalid={authErrorMsg ? 'true' : 'false'}
                aria-describedby={authErrorMsg ? `${authDescId} ${authErrorId}` : authDescId}
                onChange={(e) => onChangeAuthConfirmed(e.target.checked)}
                className="mt-0.5 size-5 shrink-0 cursor-pointer rounded-[var(--radius-control)] border border-line-strong accent-[var(--color-brand)] disabled:cursor-not-allowed"
              />
              <span className="min-w-0 flex-1 space-y-1">
                <span className="block text-sm font-medium text-ink [overflow-wrap:anywhere]">{copy.refunds.dialog.authCheckboxLabel}</span>
                <span id={authDescId} className="block text-xs text-ink-muted [overflow-wrap:anywhere]">
                  {copy.refunds.dialog.authCheckboxDesc}
                </span>
              </span>
            </label>
            {authErrorMsg ? (
              <p id={authErrorId} role="alert" className="text-xs text-danger">
                {authErrorMsg}
              </p>
            ) : null}
          </div>
        </div>
      ) : null}
    </Dialog>
  )
}

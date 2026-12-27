'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import { useId } from 'react'
import { Button } from '@/components/ui/button'
import { DataRow } from '@/components/ui/data-row'
import { Dialog } from '@/components/ui/dialog'
import type zhMessages from './messages.zh-CN.json'
import { type CostCapApprovalErrorCode, formatMinorCents, formatMinorCentsToPlainYuan, type NormalizedCostCapJob } from './wallet-cost-cap-model'

export interface CostCapConfirmDialogProps {
  readonly locale: EnabledAdminLocale
  readonly copy: typeof zhMessages
  readonly currency?: string
  readonly targetJob: NormalizedCostCapJob | null
  readonly externalBillingConnected: boolean
  readonly adjustedCapYuan: string
  readonly riskAccepted: boolean
  readonly fieldErrors: Partial<Record<'riskAccepted' | 'adjustedCapYuan', CostCapApprovalErrorCode>>
  readonly submitError: string | null
  readonly submitting: boolean
  readonly onChangeAdjustedCapYuan: (nextValue: string) => void
  readonly onChangeRiskAccepted: (checked: boolean) => void
  readonly onCancel: () => void
  readonly onRejectAbort: () => void
  readonly onConfirmApprove: () => void
}

/**
 * 1.5x 成本上限超额二次确认模态弹窗（复用共用原生 `<dialog>` + `showModal()` 原语）：
 * - 遵循 MWG dialog / checkbox / accessible-error-announcement / form-factor-adaptation：
 *   不叠加冗余 `role="dialog"` 或 `aria-modal`，仅在实际校验失败时为控件标记 `aria-invalid="true"` 并关联错误说明；
 * - 要求显式勾选风险确认且新预算上限 >= 预估总成本方可放行，或拒绝新上限立即中止并释放冻结额。
 */
export function CostCapConfirmDialog({
  locale,
  copy,
  currency = 'CNY',
  targetJob,
  externalBillingConnected,
  adjustedCapYuan,
  riskAccepted,
  fieldErrors,
  submitError,
  submitting,
  onChangeAdjustedCapYuan,
  onChangeRiskAccepted,
  onCancel,
  onRejectAbort,
  onConfirmApprove,
}: CostCapConfirmDialogProps) {
  const baseId = useId()
  const capInputId = `${baseId}-adjusted-cap`
  const capHintId = `${baseId}-adjusted-cap-hint`
  const capErrorId = `${baseId}-adjusted-cap-error`
  const riskCheckboxId = `${baseId}-confirm-overrun-risk`
  const riskDescId = `${baseId}-confirm-overrun-desc`
  const riskErrorId = `${baseId}-confirm-overrun-error`

  const capErrorMsg = fieldErrors.adjustedCapYuan ? copy.dialog.errors[fieldErrors.adjustedCapYuan] : null
  const riskErrorMsg = fieldErrors.riskAccepted ? copy.dialog.errors[fieldErrors.riskAccepted] : null

  const doubleOriginalCents = targetJob ? targetJob.originalBudgetCents * 2n : 0n
  const recommendedDoubleCents = targetJob && doubleOriginalCents >= targetJob.estimatedCostCents ? doubleOriginalCents : (targetJob?.estimatedCostCents ?? 0n)

  return (
    <Dialog
      id="wallet-cost-cap-confirm-dialog"
      open={targetJob !== null}
      onOpenChange={(open) => {
        if (!open && !submitting) {
          onCancel()
        }
      }}
      title={copy.dialog.title}
      description={copy.dialog.description}
      closeLabel={copy.dialog.closeLabel}
      preventDismiss={submitting}
      footer={
        <>
          <Button type="button" variant="outline" data-action="cancel-cap-dialog" disabled={submitting} onClick={onCancel} className="min-h-11">
            {copy.dialog.cancelBtn}
          </Button>
          <Button type="button" variant="danger" data-action="reject-abort-cap" disabled={submitting} onClick={onRejectAbort} className="min-h-11">
            {copy.dialog.rejectAbortBtn}
          </Button>
          <Button type="button" data-action="confirm-approve-cap" disabled={submitting} onClick={onConfirmApprove} className="min-h-11">
            {submitting ? copy.dialog.submittingBtn : copy.dialog.confirmApproveBtn}
          </Button>
        </>
      }
    >
      {targetJob ? (
        <div className="min-w-0 space-y-4">
          <div className="grid grid-cols-1 gap-2 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5 sm:grid-cols-2">
            <DataRow label={copy.dialog.jobLabel} value={`${targetJob.shortRef} · ${targetJob.title}`} className="sm:col-span-2" />
            <DataRow label={copy.dialog.originalBudgetLabel} value={formatMinorCents(targetJob.originalBudgetCents, locale, currency)} />
            <DataRow label={copy.dialog.cap150Label} value={formatMinorCents(targetJob.cap150Cents, locale, currency)} />
            <DataRow
              label={copy.dialog.estimatedCostLabel}
              value={`${formatMinorCents(targetJob.estimatedCostCents, locale, currency)} (${targetJob.multiplierLabel})`}
            />
            <DataRow label={copy.dialog.overCapDeltaLabel} value={formatMinorCents(targetJob.overCap150Cents, locale, currency)} />
            <DataRow label={copy.dialog.currentFrozenLabel} value={formatMinorCents(targetJob.frozenHoldCents, locale, currency)} className="sm:col-span-2" />
          </div>

          {!externalBillingConnected ? (
            <div data-dialog-honesty-notice="" className="space-y-1 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-3">
              <p className="type-body-strong text-warn">{copy.dialog.honestyNoticeTitle}</p>
              <p className="type-caption text-ink [overflow-wrap:anywhere]">{copy.dialog.honestyNoticeBody}</p>
            </div>
          ) : null}

          {submitError ? (
            <div
              data-cap-submit-error=""
              role="alert"
              className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3 type-caption text-danger"
            >
              {submitError}
            </div>
          ) : null}

          <div className="flex min-w-0 flex-col gap-1.5">
            <label htmlFor={capInputId} className="type-body-strong text-ink">
              {copy.dialog.adjustedCapLabel}
            </label>
            <p id={capHintId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
              {copy.dialog.adjustedCapHint}
            </p>
            <input
              id={capInputId}
              name="adjustedCapYuan"
              type="text"
              inputMode="decimal"
              value={adjustedCapYuan}
              disabled={submitting}
              aria-invalid={capErrorMsg ? 'true' : 'false'}
              aria-describedby={capErrorMsg ? `${capHintId} ${capErrorId}` : capHintId}
              onChange={(e) => onChangeAdjustedCapYuan(e.target.value)}
              className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2 text-sm text-ink tabular-nums placeholder:text-ink-subtle hover:border-line-strong focus-visible:border-brand aria-[invalid=true]:border-danger"
            />
            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={submitting}
                onClick={() => onChangeAdjustedCapYuan(formatMinorCentsToPlainYuan(targetJob.estimatedCostCents))}
                className="min-h-11"
              >
                {copy.dialog.presetMatchEstimate} ({formatMinorCents(targetJob.estimatedCostCents, locale, currency)})
              </Button>
              {recommendedDoubleCents > targetJob.estimatedCostCents ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={submitting}
                  onClick={() => onChangeAdjustedCapYuan(formatMinorCentsToPlainYuan(recommendedDoubleCents))}
                  className="min-h-11"
                >
                  {copy.dialog.presetDoubleOriginal} ({formatMinorCents(recommendedDoubleCents, locale, currency)})
                </Button>
              ) : null}
            </div>
            {capErrorMsg ? (
              <p id={capErrorId} role="alert" className="type-caption text-danger">
                {capErrorMsg}
              </p>
            ) : null}
          </div>

          <div className="flex min-w-0 flex-col gap-1.5 rounded-[var(--radius-control)] border border-line bg-surface-muted p-3.5">
            <label htmlFor={riskCheckboxId} className="flex min-h-11 cursor-pointer items-start gap-3 py-1">
              <input
                id={riskCheckboxId}
                name="confirmOverrunRisk"
                type="checkbox"
                checked={riskAccepted}
                disabled={submitting}
                aria-invalid={riskErrorMsg ? 'true' : 'false'}
                aria-describedby={riskErrorMsg ? `${riskDescId} ${riskErrorId}` : riskDescId}
                onChange={(e) => onChangeRiskAccepted(e.target.checked)}
                className="mt-0.5 size-5 shrink-0 cursor-pointer rounded-[var(--radius-control)] border border-line-strong accent-[var(--color-brand)] disabled:cursor-not-allowed"
              />
              <span className="min-w-0 flex-1 space-y-1">
                <span className="type-body-strong block text-ink [overflow-wrap:anywhere]">{copy.dialog.riskCheckboxLabel}</span>
                <span id={riskDescId} className="type-caption block text-ink-muted [overflow-wrap:anywhere]">
                  {copy.dialog.riskCheckboxDesc}
                </span>
              </span>
            </label>
            {riskErrorMsg ? (
              <p id={riskErrorId} role="alert" className="type-caption text-danger">
                {riskErrorMsg}
              </p>
            ) : null}
          </div>
        </div>
      ) : null}
    </Dialog>
  )
}

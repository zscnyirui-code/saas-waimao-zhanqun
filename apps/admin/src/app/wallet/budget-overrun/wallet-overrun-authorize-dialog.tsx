'use client'

import { Button } from '@/components/ui/button'
import { DataRow } from '@/components/ui/data-row'
import { Dialog } from '@/components/ui/dialog'
import type zhMessages from './messages.zh-CN.json'
import { formatHoldMinorAmount, type OverrunHoldItem } from './wallet-budget-overrun-model'

export interface WalletOverrunAuthorizeDialogProps {
  readonly copy: typeof zhMessages
  readonly targetHold: OverrunHoldItem | null
  readonly submitting: boolean
  readonly submitError: string | null
  readonly onCancel: () => void
  readonly onConfirmApprove: () => void
}

/**
 * 超过原预估 1.5 倍停顿任务二次确认授权弹窗：
 * 基于原生 `<dialog>` + `showModal()` + `aria-labelledby`（不叠加冗余 `role="dialog"` 或 `aria-modal`），
 * 取消时发出 0 请求，确认后批准续跑同一任务并保持原任务编号不变。
 */
export function WalletOverrunAuthorizeDialog({ copy, targetHold, submitting, submitError, onCancel, onConfirmApprove }: WalletOverrunAuthorizeDialogProps) {
  return (
    <Dialog
      id="wallet-overrun-authorize-dialog"
      open={targetHold !== null}
      onOpenChange={(open) => {
        if (!open && !submitting) {
          onCancel()
        }
      }}
      title={copy.holds.dialog.title}
      description={copy.holds.dialog.description}
      closeLabel={copy.holds.dialog.closeLabel}
      preventDismiss={submitting}
      className="w-full max-w-lg"
      footer={
        <>
          <Button type="button" variant="outline" data-action="cancel-overrun-authorize" disabled={submitting} onClick={onCancel} className="min-h-11">
            {copy.holds.dialog.cancelBtn}
          </Button>
          <Button
            type="button"
            data-action="confirm-overrun-authorize"
            disabled={submitting}
            aria-busy={submitting ? 'true' : undefined}
            onClick={onConfirmApprove}
            className="min-h-11"
          >
            {submitting ? copy.holds.dialog.submittingBtn : copy.holds.dialog.confirmBtn}
          </Button>
        </>
      }
    >
      {targetHold ? (
        <div className="min-w-0 space-y-4">
          <div className="grid grid-cols-1 gap-2.5 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5 sm:grid-cols-2">
            <DataRow label={copy.holds.fields.taskName} value={<span data-dialog-field="task-name">{targetHold.taskName}</span>} className="sm:col-span-2" />
            <DataRow
              label={copy.holds.fields.taskRef}
              value={
                <span data-dialog-field="task-ref" className="font-mono">
                  {targetHold.taskRef}
                </span>
              }
            />
            <DataRow label={copy.holds.fields.originalEstimate} value={formatHoldMinorAmount(targetHold.originalEstimateCents, targetHold.currency)} />
            <DataRow label={copy.holds.fields.cap150} value={formatHoldMinorAmount(targetHold.cap150Cents, targetHold.currency)} />
            <DataRow
              label={copy.holds.fields.actualSpent}
              value={
                targetHold.actualSpentCents === null
                  ? copy.holds.unsettledSpendLabel
                  : `${formatHoldMinorAmount(targetHold.actualSpentCents, targetHold.currency)} (${targetHold.multiplierLabel})`
              }
            />
            <DataRow
              label={copy.holds.fields.requestedNewCap}
              value={<span className="font-semibold text-brand">{formatHoldMinorAmount(targetHold.requestedNewCapCents, targetHold.currency)}</span>}
              className="sm:col-span-2"
            />
          </div>

          <div className="rounded-[var(--radius-control)] border border-info/30 bg-info-soft p-3 type-caption text-ink [overflow-wrap:anywhere]">
            {copy.holds.dialog.sameTaskPromise}
          </div>

          {submitError ? (
            <div role="alert" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3 type-caption text-danger">
              {submitError}
            </div>
          ) : null}
        </div>
      ) : null}
    </Dialog>
  )
}

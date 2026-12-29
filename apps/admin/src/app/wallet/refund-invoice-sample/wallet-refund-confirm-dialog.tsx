'use client'

import { useEffect, useRef } from 'react'
import { Button } from '@/components/ui/button'
import { DataRow } from '@/components/ui/data-row'
import { Dialog } from '@/components/ui/dialog'
import type { NormalizedRefundQuote, RefundInvoiceMessages } from './wallet-refund-invoice-model'

export interface WalletRefundConfirmDialogProps {
  readonly open: boolean
  readonly copy: RefundInvoiceMessages
  readonly quote: NormalizedRefundQuote | null
  readonly refundNote: string
  readonly submitting: boolean
  readonly submitError: string | null
  readonly onCancel: () => void
  readonly onConfirm: () => void
}

/**
 * 未用余额原路退款原生 `<dialog>` 二次确认模态框：
 * - 复用共用 `Dialog`（原生 `<dialog>` + `showModal()` + `aria-labelledby`，不叠加冗余 `role="dialog"` 或 `aria-modal`）；
 * - 严格直出服务端返回的权威金额字符串，不执行任何前端扣算；提交中锁定控件防止重复发起。
 */
export function WalletRefundConfirmDialog({ open, copy, quote, refundNote, submitting, submitError, onCancel, onConfirm }: WalletRefundConfirmDialogProps) {
  // money moves on confirm, so focus starts on the safe action (mwg: dialog)
  const cancelRef = useRef<HTMLButtonElement>(null)
  const shown = open && quote !== null
  useEffect(() => {
    if (shown) cancelRef.current?.focus()
  }, [shown])

  return (
    <Dialog
      id="wallet-refund-confirm-dialog"
      open={shown}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !submitting) {
          onCancel()
        }
      }}
      title={copy.dialog.title}
      description={copy.dialog.description}
      closeLabel={copy.dialog.closeLabel}
      preventDismiss={submitting}
      footer={
        <>
          <Button
            ref={cancelRef}
            type="button"
            variant="outline"
            data-action="cancel-refund-dialog"
            disabled={submitting}
            onClick={onCancel}
            className="min-h-11"
          >
            {copy.dialog.cancelBtn}
          </Button>
          <Button type="button" data-action="confirm-submit-refund" disabled={submitting} onClick={onConfirm} className="min-h-11">
            {submitting ? copy.dialog.submittingBtn : copy.dialog.confirmBtn}
          </Button>
        </>
      }
    >
      {quote ? (
        <div className="min-w-0 space-y-4">
          <div className="grid grid-cols-1 gap-2.5 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5 sm:grid-cols-2">
            <DataRow label={copy.refund.refundableTopupLabel} value={<span data-dialog-refund-field="refundable-topup">{quote.refundableTopupDisplay}</span>} />
            <DataRow label={copy.refund.channelFeeLabel} value={<span data-dialog-refund-field="channel-fee">{quote.channelFeeDeductionDisplay}</span>} />
            <DataRow
              label={copy.refund.nonRefundableGrantLabel}
              value={<span data-dialog-refund-field="non-refundable-grant">{quote.nonRefundableGrantDisplay}</span>}
            />
            <DataRow
              label={copy.refund.estimatedNetLabel}
              value={
                <span data-dialog-refund-field="estimated-net" className="font-semibold text-ink">
                  {quote.estimatedNetRefundDisplay}
                </span>
              }
            />
            <DataRow
              label={copy.refund.originalChannelLabel}
              value={<span data-dialog-refund-field="return-route">{quote.originalChannelDisplay || copy.refund.originalChannelFallback}</span>}
              className="sm:col-span-2"
            />
            {refundNote.trim().length > 0 ? <DataRow label={copy.refund.refundNoteLabel} value={refundNote.trim()} className="sm:col-span-2" /> : null}
          </div>

          <p className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-3 type-caption text-ink [overflow-wrap:anywhere]">
            {copy.dialog.notice}
          </p>

          {submitError ? (
            <div
              data-refund-submit-error=""
              role="alert"
              className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3 type-caption text-danger"
            >
              {submitError}
            </div>
          ) : null}
        </div>
      ) : null}
    </Dialog>
  )
}

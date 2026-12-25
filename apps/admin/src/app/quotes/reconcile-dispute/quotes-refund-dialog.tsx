'use client'

import Link from 'next/link'
import { useId } from 'react'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { DataRow } from '@/components/ui/data-row'
import { cn } from '@/lib/utils'
import {
  canAuthorizeFinanceWrite,
  formatMinorAmount,
  type NormalizedRefundOrderItem,
  type ReconcileActorRole,
  type ReconcileDisputeCopy,
  type RefundMode,
  type RefundValidationErrorCode,
} from './reconcile-dispute-model'
import { ReconcileDisputeOverlay } from './reconcile-dispute-overlay'

const AMOUNT_ERROR_CODES = new Set<RefundValidationErrorCode | 'SUBMIT_FAILED'>([
  'AMOUNT_EMPTY',
  'AMOUNT_INVALID_FORMAT',
  'AMOUNT_NON_POSITIVE',
  'AMOUNT_OUT_OF_RANGE',
  'AMOUNT_EXCEEDS_BALANCE',
  'REFUNDABLE_EXHAUSTED',
])

export interface QuotesRefundDialogProps {
  readonly onlineGatewayConnected: boolean
  readonly actorRole: ReconcileActorRole
  readonly orders: readonly NormalizedRefundOrderItem[]
  readonly hasMoreOrders?: boolean
  readonly selectedOrderShortRef: string
  readonly onSelectOrderShortRef: (paymentShortRef: string) => void
  readonly refundMode: RefundMode
  readonly onRefundModeChange: (mode: RefundMode) => void
  readonly partialAmountInput: string
  readonly onPartialAmountChange: (value: string) => void
  readonly reasonInput: string
  readonly onReasonChange: (value: string) => void
  readonly inlineStepUpCode: string
  readonly onInlineStepUpCodeChange: (value: string) => void
  readonly refundErrorCode: RefundValidationErrorCode | 'SUBMIT_FAILED' | null
  readonly submitting: boolean
  readonly onInitiateRefund: () => void
  readonly stepUpOpen: boolean
  readonly onStepUpOpenChange: (open: boolean) => void
  readonly pendingStepUpAmountMinor: bigint | null
  readonly stepUpCodeInput: string
  readonly onStepUpCodeInputChange: (value: string) => void
  readonly stepUpErrorKind: 'INVALID_CODE' | 'REJECTED' | 'NOT_ENROLLED' | null
  readonly onConfirmStepUpRefund: () => void
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly copy: ReconcileDisputeCopy
}

export function QuotesRefundDialog({
  onlineGatewayConnected,
  actorRole,
  orders,
  hasMoreOrders,
  selectedOrderShortRef,
  onSelectOrderShortRef,
  refundMode,
  onRefundModeChange,
  partialAmountInput,
  onPartialAmountChange,
  reasonInput,
  onReasonChange,
  inlineStepUpCode,
  onInlineStepUpCodeChange,
  refundErrorCode,
  submitting,
  onInitiateRefund,
  stepUpOpen,
  onStepUpOpenChange,
  pendingStepUpAmountMinor,
  stepUpCodeInput,
  onStepUpCodeInputChange,
  stepUpErrorKind,
  onConfirmStepUpRefund,
  viewportMode = 'auto',
  copy,
}: QuotesRefundDialogProps) {
  const baseId = useId()
  const orderSelectId = `${baseId}-refund-order`
  const partialInputId = `${baseId}-partial-amount`
  const amountErrId = `${baseId}-refund-amount-err`
  const reasonInputId = `${baseId}-refund-reason`
  const inlineCodeId = `${baseId}-inline-stepup`
  const generalErrId = `${baseId}-refund-general-err`
  const dialogCodeId = `${baseId}-dialog-stepup`
  const dialogErrId = `${baseId}-dialog-stepup-err`

  const refundCopy = copy.refundSection
  const canWrite = canAuthorizeFinanceWrite(actorRole)
  const activeOrder = orders.find((item) => item.paymentShortRef === selectedOrderShortRef) ?? orders[0] ?? null
  const isAmountError = Boolean(refundErrorCode && AMOUNT_ERROR_CODES.has(refundErrorCode))

  if (!onlineGatewayConnected) {
    return (
      <div data-slot="refund-gateway-disconnected" role="status" className="space-y-3 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 flex-1 space-y-1.5">
            <p className="inline-flex items-center gap-1.5 type-body-strong text-warn">
              <Icon name="alertTriangle" size={16} />
              <span>{refundCopy.gatewayDisconnectedTitle}</span>
            </p>
            <p className="type-body text-ink [overflow-wrap:anywhere]">{refundCopy.gatewayDisconnectedText}</p>
          </div>
          <Button asChild variant="outline" className="min-h-11 shrink-0">
            <Link href="/settings/payments" className="min-h-11">
              {refundCopy.configureGatewayBtn}
            </Link>
          </Button>
        </div>
      </div>
    )
  }

  if (!canWrite) {
    return (
      <div data-slot="refund-role-readonly" role="status" className="rounded-[var(--radius-control)] border border-line bg-canvas p-4 type-body text-ink-muted">
        {refundCopy.roleReadonlyNotice}
      </div>
    )
  }

  if (orders.length === 0 || !activeOrder) {
    return (
      <div role="status" className="rounded-[var(--radius-control)] border border-line bg-canvas p-5 type-body text-ink-muted">
        {refundCopy.emptyOrders}
      </div>
    )
  }

  return (
    <div className="min-w-0 space-y-5">
      {/* 订单选择与实时剩余可退余额（option value 使用脱敏短编号，杜绝 DOM 暴露原始 UUID） */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
        <div className="space-y-2">
          <label htmlFor={orderSelectId} className="block type-body-strong text-ink">
            {refundCopy.orderSelectLabel}
          </label>
          <select
            id={orderSelectId}
            data-field="refund-order-select"
            disabled={submitting}
            value={activeOrder.paymentShortRef}
            onChange={(event) => onSelectOrderShortRef(event.target.value)}
            className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2 type-body text-ink"
          >
            {orders.map((order) => (
              <option key={order.paymentShortRef} value={order.paymentShortRef}>
                {order.quoteNumber} · {order.paymentShortRef} ({formatMinorAmount(order.refundableBalanceMinor, order.currency)})
              </option>
            ))}
          </select>
          {hasMoreOrders ? <p className="type-caption text-ink-muted">{refundCopy.hasMoreNotice}</p> : null}
        </div>

        <div className="grid grid-cols-1 gap-2.5 rounded-[var(--radius-control)] border border-line bg-canvas p-4 sm:grid-cols-2">
          <DataRow label={refundCopy.paidAmountLabel} value={formatMinorAmount(activeOrder.paidAmountMinor, activeOrder.currency)} />
          <DataRow label={refundCopy.refundedAmountLabel} value={formatMinorAmount(activeOrder.refundedAmountMinor, activeOrder.currency)} />
          <DataRow label={refundCopy.pendingRefundLabel} value={formatMinorAmount(activeOrder.pendingRefundMinor, activeOrder.currency)} />
          <div data-slot="refundable-balance">
            <DataRow label={refundCopy.refundableBalanceLabel} value={formatMinorAmount(activeOrder.refundableBalanceMinor, activeOrder.currency)} />
          </div>
          <DataRow label={refundCopy.channelLabel} value={activeOrder.channelDisplay} />
        </div>
      </div>

      {/* 全额退款 / 部分退款切换 */}
      <fieldset className="space-y-2 border-0 p-0">
        <legend className="type-body-strong text-ink">{refundCopy.modeLegend}</legend>
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            data-refund-mode="FULL"
            disabled={submitting}
            aria-pressed={refundMode === 'FULL'}
            onClick={() => onRefundModeChange('FULL')}
            className={cn(
              'ui-interactive inline-flex min-h-11 items-center gap-2 rounded-[var(--radius-control)] border px-4 py-2 type-body-strong',
              refundMode === 'FULL' ? 'border-brand bg-brand text-on-brand' : 'border-line bg-canvas text-ink hover:bg-surface-hover',
            )}
          >
            {refundCopy.modeFull}
          </button>
          <button
            type="button"
            data-refund-mode="PARTIAL"
            disabled={submitting}
            aria-pressed={refundMode === 'PARTIAL'}
            onClick={() => onRefundModeChange('PARTIAL')}
            className={cn(
              'ui-interactive inline-flex min-h-11 items-center gap-2 rounded-[var(--radius-control)] border px-4 py-2 type-body-strong',
              refundMode === 'PARTIAL' ? 'border-brand bg-brand text-on-brand' : 'border-line bg-canvas text-ink hover:bg-surface-hover',
            )}
          >
            {refundCopy.modePartial}
          </button>
        </div>
      </fieldset>

      {refundMode === 'FULL' ? (
        <p className="rounded-[var(--radius-control)] border border-info/30 bg-info-soft px-4 py-3 type-caption text-info">
          {refundCopy.fullAmountLockedHint} ({formatMinorAmount(activeOrder.refundableBalanceMinor, activeOrder.currency)})
        </p>
      ) : (
        <div className="space-y-2">
          <label htmlFor={partialInputId} className="block type-body-strong text-ink">
            {refundCopy.partialAmountLabel} ({activeOrder.currency})
          </label>
          <input
            id={partialInputId}
            data-field="partial-refund-amount"
            type="text"
            inputMode="decimal"
            autoComplete="off"
            disabled={submitting}
            value={partialAmountInput}
            placeholder={refundCopy.partialAmountPlaceholder}
            aria-invalid={isAmountError ? 'true' : undefined}
            aria-describedby={isAmountError ? amountErrId : undefined}
            onChange={(event) => onPartialAmountChange(event.target.value)}
            className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2 type-body font-mono text-ink placeholder:text-ink-subtle"
          />
          {isAmountError && refundErrorCode ? (
            <p id={amountErrId} data-slot="refund-amount-error" role="alert" className="type-caption font-medium text-danger [overflow-wrap:anywhere]">
              {refundCopy.errors[refundErrorCode]}
            </p>
          ) : null}
        </div>
      )}

      {/* 退款原因与可选预填动态验证码 */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <div className="space-y-2">
          <label htmlFor={reasonInputId} className="block type-body-strong text-ink">
            {refundCopy.reasonLabel}
          </label>
          <input
            id={reasonInputId}
            data-field="refund-reason"
            type="text"
            disabled={submitting}
            value={reasonInput}
            placeholder={refundCopy.reasonPlaceholder}
            aria-invalid={refundErrorCode === 'REASON_REQUIRED' ? 'true' : undefined}
            aria-describedby={!isAmountError && refundErrorCode ? generalErrId : undefined}
            onChange={(event) => onReasonChange(event.target.value)}
            className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2 type-body text-ink placeholder:text-ink-subtle"
          />
        </div>

        <div className="space-y-2">
          <label htmlFor={inlineCodeId} className="block type-body-strong text-ink">
            {refundCopy.inlineStepUpLabel}
          </label>
          <input
            id={inlineCodeId}
            data-field="inline-step-up-code"
            type="text"
            inputMode="numeric"
            maxLength={6}
            autoComplete="one-time-code"
            disabled={submitting}
            value={inlineStepUpCode}
            placeholder={refundCopy.inlineStepUpPlaceholder}
            onChange={(event) => onInlineStepUpCodeChange(event.target.value)}
            className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2 type-body font-mono text-ink placeholder:text-ink-subtle"
          />
        </div>
      </div>

      {!isAmountError && refundErrorCode ? (
        <p id={generalErrId} data-slot="refund-submit-error" role="alert" className="type-caption font-medium text-danger [overflow-wrap:anywhere]">
          {refundCopy.errors[refundErrorCode]}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center justify-end gap-3">
        <Button
          type="button"
          variant="default"
          data-action="initiate-refund"
          disabled={submitting || activeOrder.refundableBalanceMinor <= 0n}
          aria-busy={submitting ? 'true' : undefined}
          onClick={onInitiateRefund}
          className="ui-press-primary min-h-11"
        >
          {submitting ? refundCopy.submittingBtn : refundCopy.submitBtn}
        </Button>
      </div>

      {/* 硬性规则 3：服务端返回 step_up_required 时自动唤起原生 <dialog> 二次验证续提 */}
      <ReconcileDisputeOverlay
        id={`${baseId}-step-up-dialog`}
        open={stepUpOpen}
        onOpenChange={onStepUpOpenChange}
        title={refundCopy.stepUpDialog.title}
        description={refundCopy.stepUpDialog.description}
        closeLabel={refundCopy.stepUpDialog.closeLabel}
        preventDismiss={submitting}
        variant="modal"
        viewportMode={viewportMode}
        dataAttributes={{ 'data-step-up-dialog': '' }}
        footer={
          <>
            <Button type="button" variant="outline" disabled={submitting} onClick={() => onStepUpOpenChange(false)} className="min-h-11">
              {refundCopy.stepUpDialog.cancelBtn}
            </Button>
            <Button
              type="button"
              variant="default"
              data-action="confirm-step-up-refund"
              disabled={submitting}
              aria-busy={submitting ? 'true' : undefined}
              onClick={onConfirmStepUpRefund}
              className="ui-press-primary min-h-11"
            >
              {submitting ? refundCopy.stepUpDialog.confirmingBtn : refundCopy.stepUpDialog.confirmBtn}
            </Button>
          </>
        }
      >
        <div className="min-w-0 space-y-4">
          <div className="grid grid-cols-1 gap-2 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5 sm:grid-cols-2">
            <DataRow label={refundCopy.stepUpDialog.summaryOrderLabel} value={`${activeOrder.quoteNumber} · ${activeOrder.paymentShortRef}`} />
            <DataRow
              label={refundCopy.stepUpDialog.summaryAmountLabel}
              value={formatMinorAmount(pendingStepUpAmountMinor ?? activeOrder.refundableBalanceMinor, activeOrder.currency)}
            />
          </div>

          <div className="space-y-2">
            <label htmlFor={dialogCodeId} className="block type-body-strong text-ink">
              {refundCopy.stepUpDialog.codeLabel}
            </label>
            <input
              id={dialogCodeId}
              data-field="step-up-code-input"
              type="text"
              inputMode="numeric"
              maxLength={6}
              autoComplete="one-time-code"
              disabled={submitting}
              value={stepUpCodeInput}
              placeholder={refundCopy.stepUpDialog.codePlaceholder}
              aria-invalid={stepUpErrorKind ? 'true' : undefined}
              aria-describedby={stepUpErrorKind ? dialogErrId : undefined}
              onChange={(event) => onStepUpCodeInputChange(event.target.value)}
              className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2 type-body font-mono tracking-widest text-ink placeholder:text-ink-subtle"
            />
            {stepUpErrorKind ? (
              <p id={dialogErrId} data-slot="step-up-error" role="alert" className="type-caption font-medium text-danger [overflow-wrap:anywhere]">
                {stepUpErrorKind === 'INVALID_CODE'
                  ? refundCopy.stepUpDialog.codeInvalidError
                  : stepUpErrorKind === 'NOT_ENROLLED'
                    ? refundCopy.stepUpDialog.codeNotEnrolledError
                    : refundCopy.stepUpDialog.codeRejectedError}
              </p>
            ) : null}
          </div>
        </div>
      </ReconcileDisputeOverlay>
    </div>
  )
}

'use client'

import { useId } from 'react'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { DataRow } from '@/components/ui/data-row'
import { cn } from '@/lib/utils'
import {
  canAuthorizeFinanceWrite,
  formatMinorAmount,
  type NormalizedBankSlipItem,
  type ReconcileActorRole,
  type ReconcileDisputeCopy,
  type SlipReconcileErrorCode,
} from './reconcile-dispute-model'
import { ReconcileDisputeOverlay } from './reconcile-dispute-overlay'

export interface QuotesReconcileDrawerProps {
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly item: NormalizedBankSlipItem | null
  readonly actorRole: ReconcileActorRole
  readonly noteValue: string
  readonly onNoteChange: (nextNote: string) => void
  readonly errorCode: SlipReconcileErrorCode | 'SUBMIT_FAILED' | null
  readonly submitting: boolean
  readonly onSubmit: () => void
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly copy: ReconcileDisputeCopy
}

export function QuotesReconcileDrawer({
  open,
  onOpenChange,
  item,
  actorRole,
  noteValue,
  onNoteChange,
  errorCode,
  submitting,
  onSubmit,
  viewportMode = 'auto',
  copy,
}: QuotesReconcileDrawerProps) {
  const baseId = useId()
  const noteInputId = `${baseId}-reconcile-note`
  const noteErrorId = `${baseId}-reconcile-error`
  const canWrite = canAuthorizeFinanceWrite(actorRole)
  const drawerCopy = copy.reconcileDrawer

  const isReconciled = item?.status === 'RECONCILED'
  const canSubmitNow = Boolean(canWrite && item && !isReconciled && item.fullyMatched && !submitting)

  return (
    <ReconcileDisputeOverlay
      id={`${baseId}-reconcile-drawer`}
      open={open}
      onOpenChange={onOpenChange}
      title={drawerCopy.title}
      description={drawerCopy.description}
      closeLabel={drawerCopy.closeLabel}
      preventDismiss={submitting}
      variant="drawer"
      viewportMode={viewportMode}
      dataAttributes={{ 'data-reconcile-drawer': '' }}
      footer={
        <>
          <Button type="button" variant="outline" disabled={submitting} onClick={() => onOpenChange(false)} className="min-h-11">
            {drawerCopy.cancelBtn}
          </Button>
          {canWrite ? (
            <Button
              type="button"
              variant="default"
              data-action="submit-reconcile"
              disabled={!canSubmitNow}
              aria-busy={submitting ? 'true' : undefined}
              onClick={onSubmit}
              className="ui-press-primary min-h-11"
            >
              {submitting ? drawerCopy.submittingBtn : drawerCopy.submitBtn}
            </Button>
          ) : null}
        </>
      }
    >
      {item ? (
        <div className="min-w-0 space-y-4">
          {/* 凭证基础摘要 */}
          <div className="grid grid-cols-1 gap-2.5 rounded-[var(--radius-control)] border border-line bg-canvas p-4 sm:grid-cols-2">
            <DataRow label={drawerCopy.slipRefLabel} value={item.shortRef} />
            <DataRow label={drawerCopy.paymentRefLabel} value={item.paymentShortRef} />
            <DataRow label={drawerCopy.quoteNoLabel} value={item.quoteNumber} />
            <DataRow label={drawerCopy.payerLabel} value={item.payerMasked} />
            <DataRow label={drawerCopy.voucherFileLabel} value={item.slipFileName} />
            <DataRow label={drawerCopy.voucherSerialLabel} value={item.slipSerial} />
          </div>

          {/* 最小货币单位 BigInt 收款金额核对 */}
          <div
            data-amount-match={item.amountMatched ? 'matched' : 'mismatch'}
            className={cn(
              'space-y-2 rounded-[var(--radius-control)] border p-4',
              item.amountMatched ? 'border-ok/30 bg-ok-soft' : 'border-danger/30 bg-danger-soft',
            )}
          >
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <DataRow label={drawerCopy.expectedAmountLabel} value={formatMinorAmount(item.expectedAmountMinor, item.currency)} />
              <DataRow label={drawerCopy.slipAmountLabel} value={formatMinorAmount(item.slipAmountMinor, item.currency)} />
            </div>
            <p className={cn('inline-flex items-center gap-1.5 type-caption font-medium', item.amountMatched ? 'text-ok' : 'text-danger')}>
              <Icon name={item.amountMatched ? 'check' : 'alertTriangle'} size={14} />
              <span>{item.amountMatched ? drawerCopy.amountMatchedBadge : drawerCopy.amountMismatchBadge}</span>
            </p>
          </div>

          {/* 付款附言匹配核对 */}
          <div
            data-memo-match={item.memoMatched ? 'matched' : 'mismatch'}
            className={cn('space-y-2 rounded-[var(--radius-control)] border p-4', item.memoMatched ? 'border-ok/30 bg-ok-soft' : 'border-warn/30 bg-warn-soft')}
          >
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <DataRow label={drawerCopy.expectedMemoLabel} value={item.expectedMemo} />
              <DataRow label={drawerCopy.slipMemoLabel} value={item.slipMemo} />
            </div>
            <p className={cn('inline-flex items-center gap-1.5 type-caption font-medium', item.memoMatched ? 'text-ok' : 'text-warn')}>
              <Icon name={item.memoMatched ? 'check' : 'alertTriangle'} size={14} />
              <span>{item.memoMatched ? drawerCopy.memoMatchedBadge : drawerCopy.memoMismatchBadge}</span>
            </p>
          </div>

          {/* 硬性规则 1：非财务角色严禁渲染写表单与提交按钮，仅呈现只读状态与角色权限说明 */}
          {!canWrite ? (
            <div
              data-slot="reconcile-role-readonly-notice"
              role="status"
              className="space-y-1.5 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-4"
            >
              <p className="type-body-strong text-warn">{drawerCopy.readonlyRoleTitle}</p>
              <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{drawerCopy.readonlyRoleBody}</p>
            </div>
          ) : isReconciled ? (
            <div role="status" className="rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft p-4 type-body text-ok">
              {drawerCopy.alreadyReconciledNotice}
            </div>
          ) : (
            <div className="space-y-2">
              <label htmlFor={noteInputId} className="block type-body-strong text-ink">
                {drawerCopy.noteLabel}
              </label>
              <textarea
                id={noteInputId}
                data-field="reconcile-note"
                rows={3}
                disabled={!item.fullyMatched || submitting}
                value={noteValue}
                placeholder={drawerCopy.notePlaceholder}
                aria-invalid={errorCode ? 'true' : undefined}
                aria-describedby={errorCode ? noteErrorId : undefined}
                onChange={(event) => onNoteChange(event.target.value)}
                className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2.5 type-body text-ink placeholder:text-ink-subtle disabled:bg-surface-muted disabled:text-ink-muted"
              />
              {errorCode ? (
                <p id={noteErrorId} data-slot="reconcile-error" role="alert" className="type-caption font-medium text-danger [overflow-wrap:anywhere]">
                  {drawerCopy.errors[errorCode]}
                </p>
              ) : null}
            </div>
          )}
        </div>
      ) : null}
    </ReconcileDisputeOverlay>
  )
}

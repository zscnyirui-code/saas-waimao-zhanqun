'use client'

import type { WalletCurrency } from '@platform/core'
import Link from 'next/link'
import { type ChangeEvent, type FormEvent, useId, useRef } from 'react'
import { ReaderTime } from '@/components/local-time'
import { Button } from '@/components/ui/button'
import { DataRow } from '@/components/ui/data-row'
import { Input } from '@/components/ui/input'
import { BankBlockedNotice } from '@/components/wallet-currency-choice'
import { minimumTopupText } from '@/lib/min-topup'
import { cn } from '@/lib/utils'
import type { FirstFundCopy } from './estimate-balance-card'
import {
  type BankTransferFieldErrors,
  type FirstFundTransferPhase,
  formatMinorBigInt,
  formatMinorToPlainMajorInput,
  getMinimumTopupMinorBigInt,
  pruneTopupChannels,
  type SafeBeneficiaryAccountView,
  type SafeTransferRecordView,
  type TransferSlipFileCandidate,
} from './first-fund-model'

export interface BankTransferCardProps {
  readonly copy: FirstFundCopy
  readonly locale: 'zh-CN' | 'en'
  readonly activeCurrency: WalletCurrency
  readonly isCurrencyLocked: boolean
  /** why no transfer may open the wallet in this currency */
  readonly bankBlocked?: string | null
  /** no currency is chosen yet, so nothing may be submitted in one */
  readonly currencyUndecided?: boolean
  readonly onlineGatewayConnected: boolean
  readonly beneficiaryAccount: SafeBeneficiaryAccountView | null
  readonly availableBalanceMinor: bigint
  readonly recommendedTopupMinor: bigint | null
  readonly transferPhase: FirstFundTransferPhase
  readonly amountInput: string
  readonly payerNameInput: string
  readonly remittanceRefInput: string
  readonly selectedFile: TransferSlipFileCandidate | null
  readonly lockAckChecked: boolean
  readonly fieldErrors: BankTransferFieldErrors
  readonly serverSubmitError: 'conflict' | 'failed' | 'file' | 'virus' | null
  readonly slipKeptFirst: boolean
  readonly submitting: boolean
  readonly refreshingStatus: boolean
  readonly activeTransferRecord: SafeTransferRecordView | null
  readonly onAmountChange: (value: string) => void
  readonly onPayerNameChange: (value: string) => void
  readonly onRemittanceRefChange: (value: string) => void
  readonly onSlipFileChange: (file: TransferSlipFileCandidate | null, bytes: File | null) => void
  readonly onLockAckChange: (checked: boolean) => void
  readonly onSubmitTransfer: () => void
  readonly onRefreshStatus: () => void
}

export function BankTransferCard({
  copy,
  locale,
  activeCurrency,
  isCurrencyLocked,
  currencyUndecided = false,
  bankBlocked = null,
  onlineGatewayConnected,
  beneficiaryAccount,
  availableBalanceMinor,
  recommendedTopupMinor,
  transferPhase,
  amountInput,
  payerNameInput,
  remittanceRefInput,
  selectedFile,
  lockAckChecked,
  fieldErrors,
  serverSubmitError,
  slipKeptFirst,
  submitting,
  refreshingStatus,
  activeTransferRecord,
  onAmountChange,
  onPayerNameChange,
  onRemittanceRefChange,
  onSlipFileChange,
  onLockAckChange,
  onSubmitTransfer,
  onRefreshStatus,
}: BankTransferCardProps) {
  const baseId = useId()
  const formTitleId = `${baseId}-transfer-form-title`
  const slipInputId = `${baseId}-slip-file`
  const slipHintId = `${baseId}-slip-hint`
  const slipErrorId = `${baseId}-slip-error`
  const lockAckId = `${baseId}-lock-ack`
  const lockAckErrorId = `${baseId}-lock-ack-error`
  const alertSummaryRef = useRef<HTMLDivElement>(null)

  const channels = pruneTopupChannels({ onlineGatewayConnected })
  const minTopupMinor = getMinimumTopupMinorBigInt(activeCurrency)
  const minTopupDisplay = formatMinorBigInt(minTopupMinor, activeCurrency, locale)

  const amountHint = currencyUndecided
    ? locale === 'en'
      ? 'Choose the wallet currency first.'
      : '请先选择结算币种。'
    : copy.transferCard.amountHintTemplate.replace('{currency}', activeCurrency).replace('{minAmount}', minTopupDisplay)

  const amountErrorText = (() => {
    switch (fieldErrors.amount) {
      case 'EMPTY':
        return copy.transferCard.errors.amountEmpty
      case 'NON_POSITIVE':
        return copy.transferCard.errors.amountNonPositive
      case 'BELOW_MINIMUM':
        return minimumTopupText(activeCurrency, locale)
      case 'OUT_OF_RANGE':
        return copy.transferCard.errors.amountOutOfRange
      case 'INVALID_FORMAT':
        return copy.transferCard.errors.amountInvalid
      default:
        return undefined
    }
  })()

  const payerErrorText = fieldErrors.payerName === 'EMPTY_PAYER' ? copy.transferCard.errors.payerEmpty : undefined

  const refErrorText = (() => {
    if (fieldErrors.remittanceRef === 'EMPTY_REF') return copy.transferCard.errors.refEmpty
    if (fieldErrors.remittanceRef === 'INVALID_REF') return copy.transferCard.errors.refInvalid
    return undefined
  })()

  const slipErrorText = (() => {
    switch (fieldErrors.slipFile) {
      case 'MISSING_FILE':
        return copy.transferCard.errors.fileMissing
      case 'EMPTY_FILE':
        return copy.transferCard.errors.fileEmpty
      case 'FILE_TOO_LARGE':
        return copy.transferCard.errors.fileTooLarge
      case 'UNSUPPORTED_FILE_TYPE':
        return copy.transferCard.errors.fileUnsupported
      default:
        return undefined
    }
  })()

  const lockAckErrorText = fieldErrors.lockAck === 'ACK_REQUIRED' ? copy.transferCard.errors.lockAckRequired : undefined

  const handleFileSelect = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0]
    if (!file) {
      onSlipFileChange(null, null)
      return
    }
    onSlipFileChange(
      {
        name: file.name,
        size: file.size,
        type: file.type,
      },
      file,
    )
  }

  const handleFormSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    onSubmitTransfer()
    queueMicrotask(() => {
      alertSummaryRef.current?.focus()
    })
  }

  return (
    <section
      data-first-fund-card="bank-transfer"
      data-transfer-state={transferPhase}
      className="min-w-0 space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <p className="type-caption font-medium text-brand">{copy.transferCard.badge}</p>
          <h2 className="type-h2 text-ink">{copy.transferCard.title}</h2>
          <p className="type-body text-ink-muted">{copy.transferCard.description}</p>
        </div>
        <Button asChild variant="outline" className="ui-press-outline min-h-11">
          <Link href="/wallet/transfer">{copy.nav.openWalletTransfer}</Link>
        </Button>
      </div>

      {/* B-007 诚实通道裁剪：收款网关未接通时仅开放对公转账 + 人工核对，绝不渲染在线卡付或扫码按钮 */}
      {channels.isPrunedByGateway ? (
        <div data-b007-channel-notice="bank-transfer-only" className="space-y-1 rounded-[var(--radius-control)] border border-info/30 bg-info-soft p-4">
          <p className="type-body-strong text-info">{copy.transferCard.channelPrunedTitle}</p>
          <p className="type-caption text-ink-muted">{copy.transferCard.channelPrunedBody}</p>
        </div>
      ) : (
        <Button asChild className="min-h-11">
          <Link href="/wallet/topup">{copy.nav.openOnlineTopup}</Link>
        </Button>
      )}

      {/* 平台对公收款专户信息（未分配时诚实说明，零虚构真实银行卡号） */}
      <div className="min-w-0 space-y-2.5 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
        <h3 className="type-h3 text-ink">{copy.transferCard.beneficiaryTitle}</h3>
        {beneficiaryAccount ? (
          <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
            <DataRow label={copy.transferCard.beneficiaryAccountName} value={beneficiaryAccount.accountName} />
            <DataRow label={copy.transferCard.beneficiaryBankName} value={beneficiaryAccount.bankName} />
            <DataRow label={copy.transferCard.beneficiaryAccountNumber} value={<span className="font-mono">{beneficiaryAccount.accountNumberMasked}</span>} />
            {beneficiaryAccount.swiftBic ? (
              <DataRow label={copy.transferCard.beneficiarySwift} value={<span className="font-mono">{beneficiaryAccount.swiftBic}</span>} />
            ) : null}
            {beneficiaryAccount.memoCode ? (
              <DataRow
                label={copy.transferCard.beneficiaryMemoCode}
                value={<span className="font-mono [overflow-wrap:anywhere]">{beneficiaryAccount.memoCode}</span>}
              />
            ) : (
              <p data-memo-code-after-lock="" className="type-caption text-ink [overflow-wrap:anywhere] sm:col-span-2">
                {copy.transferCard.memoCodeMissing}
              </p>
            )}
          </div>
        ) : (
          <p className="type-caption text-ink-muted">{copy.transferCard.beneficiaryPendingNotice}</p>
        )}
      </div>

      {/* 首次入账权威回执（仅在收到服务端权威 credited 入账确认后渲染） */}
      {transferPhase === 'credited' && activeTransferRecord ? (
        <div data-first-fund-receipt="credited" role="status" className="space-y-3 rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft p-4">
          <div className="space-y-1">
            <p className="type-caption font-medium text-ok">{copy.transferCard.creditedReceipt.badge}</p>
            <h3 className="type-h3 text-ink">{copy.transferCard.creditedReceipt.title}</h3>
            <p className="type-caption text-ink-muted">{copy.transferCard.creditedReceipt.body}</p>
          </div>
          <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
            <DataRow
              label={copy.transferCard.creditedReceipt.receiptRefLabel}
              value={<span className="font-mono">{activeTransferRecord.displayReceiptRef}</span>}
            />
            <DataRow
              label={copy.transferCard.creditedReceipt.creditedAmountLabel}
              value={<span className="font-mono">{formatMinorBigInt(activeTransferRecord.amountMinor, activeTransferRecord.currency, locale)}</span>}
            />
            <DataRow
              label={copy.transferCard.creditedReceipt.updatedBalanceLabel}
              value={
                <span className="font-mono">
                  {isCurrencyLocked
                    ? formatMinorBigInt(availableBalanceMinor, activeCurrency, locale)
                    : formatMinorToPlainMajorInput(availableBalanceMinor, activeCurrency)}
                </span>
              }
            />
            <DataRow label={copy.transferCard.creditedReceipt.lockedCurrencyLabel} value={<span className="font-mono">{activeTransferRecord.currency}</span>} />
            <DataRow
              label={copy.transferCard.creditedReceipt.remittanceRefLabel}
              value={<span className="font-mono">{activeTransferRecord.remittanceRef}</span>}
            />
            {activeTransferRecord.creditedAtDisplay ? (
              <DataRow
                label={copy.transferCard.creditedReceipt.creditedAtLabel}
                value={
                  <span className="font-mono">
                    <ReaderTime value={activeTransferRecord.creditedAtDisplay} />
                  </span>
                }
              />
            ) : null}
          </div>
        </div>
      ) : null}

      {/* 待人工财务核对面板（Access/waitfund · pending_review，可用余额严格保持原值不增加） */}
      {transferPhase === 'pending_review' && activeTransferRecord ? (
        <div
          data-transfer-receipt="pending-review"
          role="status"
          className="space-y-3.5 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-4"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 space-y-1">
              <p className="type-caption font-medium text-warn">{copy.transferCard.pendingReviewPanel.badge}</p>
              <h3 className="type-h3 text-ink">{copy.transferCard.pendingReviewPanel.title}</h3>
              <p className="type-caption text-ink-muted">{copy.transferCard.pendingReviewPanel.body}</p>
              {slipKeptFirst ? (
                <p data-slip-kept-first="" className="type-caption font-medium text-warn [overflow-wrap:anywhere]">
                  {copy.transferCard.slipKeptFirst}
                </p>
              ) : null}
            </div>
            <Button
              type="button"
              variant="outline"
              data-transfer-action="refresh-status"
              disabled={refreshingStatus}
              aria-busy={refreshingStatus ? 'true' : undefined}
              onClick={onRefreshStatus}
              className="ui-press-outline min-h-11 shrink-0"
            >
              {refreshingStatus ? copy.transferCard.pendingReviewPanel.refreshingButton : copy.transferCard.pendingReviewPanel.refreshStatusButton}
            </Button>
          </div>
          <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
            <DataRow
              label={copy.transferCard.pendingReviewPanel.receiptRefLabel}
              value={<span className="font-mono">{activeTransferRecord.displayReceiptRef}</span>}
            />
            <DataRow
              label={copy.transferCard.pendingReviewPanel.submittedAmountLabel}
              value={<span className="font-mono">{formatMinorBigInt(activeTransferRecord.amountMinor, activeTransferRecord.currency, locale)}</span>}
            />
            <DataRow
              label={copy.transferCard.pendingReviewPanel.remittanceRefLabel}
              value={<span className="font-mono">{activeTransferRecord.remittanceRef}</span>}
            />
            <DataRow
              label={copy.transferCard.pendingReviewPanel.submittedAtLabel}
              value={
                <span className="font-mono">
                  <ReaderTime value={activeTransferRecord.submittedAtDisplay} />
                </span>
              }
            />
          </div>
        </div>
      ) : null}

      {/* 对公水单填报表单（MWG forms：显式 <form method="post" aria-labelledby>、label 置顶、错误摘要聚焦） */}
      <form method="post" action="/api/wallet/transfers" aria-labelledby={formTitleId} noValidate onSubmit={handleFormSubmit} className="min-w-0 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-4">
          <h3 id={formTitleId} className="type-h3 text-ink">
            {copy.transferCard.formTitle}
          </h3>
          <div className="flex flex-wrap items-center gap-2">
            {recommendedTopupMinor !== null && !currencyUndecided ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-transfer-action="fill-recommended"
                onClick={() => onAmountChange(formatMinorToPlainMajorInput(recommendedTopupMinor, activeCurrency))}
                className="ui-press-outline min-h-11"
              >
                {copy.transferCard.fillRecommendedButton} ({formatMinorBigInt(recommendedTopupMinor, activeCurrency, locale)})
              </Button>
            ) : null}
          </div>
        </div>

        {transferPhase === 'evidence_insufficient' ? (
          <div
            ref={alertSummaryRef}
            tabIndex={-1}
            role="alert"
            data-transfer-alert="evidence-insufficient"
            className="space-y-1 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-4"
          >
            <p className="type-body-strong text-danger">{copy.transferCard.evidenceInsufficientTitle}</p>
            <p className="type-caption text-ink-muted">{copy.transferCard.evidenceInsufficientBody}</p>
          </div>
        ) : null}

        {serverSubmitError ? (
          <div role="alert" data-transfer-alert={serverSubmitError} className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3.5">
            <p className="type-caption font-medium text-danger">
              {serverSubmitError === 'conflict'
                ? copy.transferCard.errors.conflictError
                : serverSubmitError === 'virus'
                  ? copy.transferCard.errors.fileVirus
                  : serverSubmitError === 'file'
                    ? copy.transferCard.errors.fileRefused
                    : copy.transferCard.errors.submitFailed}
            </p>
          </div>
        ) : null}

        <div className="grid min-w-0 grid-cols-1 gap-4 md:grid-cols-2">
          <Input
            name="transferAmount"
            type="text"
            inputMode="decimal"
            enterKeyHint="next"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            required
            data-transfer-input="amount"
            label={currencyUndecided ? copy.transferCard.amountLabel : `${copy.transferCard.amountLabel} (${activeCurrency})`}
            hint={amountHint}
            error={amountErrorText}
            placeholder={copy.transferCard.amountPlaceholder}
            value={amountInput}
            onChange={(e) => onAmountChange(e.currentTarget.value)}
            className="min-h-11 font-mono"
          />

          <Input
            name="payerAccountName"
            type="text"
            enterKeyHint="next"
            autoComplete="organization"
            required
            data-transfer-input="payer-name"
            label={copy.transferCard.payerNameLabel}
            hint={copy.transferCard.payerNameHint}
            error={payerErrorText}
            placeholder={copy.transferCard.payerNamePlaceholder}
            value={payerNameInput}
            onChange={(e) => onPayerNameChange(e.currentTarget.value)}
            className="min-h-11"
          />
        </div>

        <div className="grid min-w-0 grid-cols-1 gap-4 md:grid-cols-2">
          <Input
            name="remittanceRef"
            type="text"
            enterKeyHint="next"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            required
            data-transfer-input="remittance-ref"
            label={copy.transferCard.remittanceRefLabel}
            hint={copy.transferCard.remittanceRefHint}
            error={refErrorText}
            placeholder={copy.transferCard.remittanceRefPlaceholder}
            value={remittanceRefInput}
            onChange={(e) => onRemittanceRefChange(e.currentTarget.value)}
            className="min-h-11 font-mono"
          />

          <div className="flex min-w-0 flex-col gap-1.5">
            <label htmlFor={slipInputId} className="type-body-strong text-ink">
              {copy.transferCard.slipFileLabel}
            </label>
            <input
              id={slipInputId}
              name="slipFile"
              type="file"
              accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
              data-transfer-input="slip-file"
              aria-invalid={slipErrorText ? 'true' : undefined}
              aria-describedby={slipErrorText ? slipErrorId : slipHintId}
              onChange={handleFileSelect}
              className={cn(
                'ui-interactive min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border bg-surface px-3 py-2 text-sm text-ink file:mr-3 file:rounded file:border-0 file:bg-surface-muted file:px-2.5 file:py-1 file:text-xs file:font-medium file:text-ink hover:border-line-strong',
                slipErrorText ? 'border-danger' : 'border-line',
              )}
            />
            {selectedFile && !slipErrorText ? (
              <p data-slip-selected="true" className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                {copy.transferCard.slipSelectedNotice}: {selectedFile.name}
              </p>
            ) : null}
            {slipErrorText ? (
              <p id={slipErrorId} role="alert" className="type-caption text-danger">
                {slipErrorText}
              </p>
            ) : (
              <p id={slipHintId} className="type-caption text-ink-muted">
                {copy.transferCard.slipFileHint}
              </p>
            )}
          </div>
        </div>

        {!isCurrencyLocked && !currencyUndecided ? (
          <div className="space-y-1.5 rounded-[var(--radius-control)] border border-line bg-canvas p-3">
            <div className="flex min-w-0 items-start gap-2.5">
              <input
                id={lockAckId}
                name="currencyLockAck"
                type="checkbox"
                data-currency-lock-ack=""
                checked={lockAckChecked}
                aria-invalid={lockAckErrorText ? 'true' : undefined}
                aria-describedby={lockAckErrorText ? lockAckErrorId : undefined}
                onChange={(e) => onLockAckChange(e.currentTarget.checked)}
                className="mt-1 size-4 shrink-0 accent-brand"
              />
              <label htmlFor={lockAckId} className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center text-sm text-ink">
                {copy.transferCard.lockAckLabelTemplate.replace('{currency}', activeCurrency)}
              </label>
            </div>
            {lockAckErrorText ? (
              <p id={lockAckErrorId} role="alert" className="type-caption text-danger">
                {lockAckErrorText}
              </p>
            ) : null}
          </div>
        ) : null}

        <BankBlockedNotice text={bankBlocked} />

        <div className="flex flex-wrap items-center justify-end gap-3 pt-1">
          <Button
            type="submit"
            variant="default"
            data-transfer-action="submit"
            disabled={submitting || currencyUndecided || bankBlocked !== null}
            aria-busy={submitting ? 'true' : undefined}
            className="ui-press-primary min-h-11"
          >
            {submitting ? copy.transferCard.submittingButton : copy.transferCard.submitButton}
          </Button>
        </div>
      </form>
    </section>
  )
}

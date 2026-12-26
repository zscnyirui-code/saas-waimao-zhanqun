'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { DataRow } from '@/components/ui/data-row'
import { cn } from '@/lib/utils'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import {
  applyRefundToPaymentItem,
  COOLDOWN_WINDOW_MS,
  type CreateRequestValidationErrorCode,
  deriveChannelAndSandboxStatus,
  evaluatePayoutAccountCooldown,
  formatCooldownRemainingText,
  formatExactMinorAmount,
  formatMinorToPlainMajor,
  type NormalizedOfflineBankSlipItem,
  type NormalizedPaymentRefundPayoutSnapshot,
  type NormalizedPayoutAccountItem,
  type NormalizedRefundablePaymentItem,
  normalizePaymentRefundPayoutSnapshot,
  PAYMENT_REFUND_REASON_CODES,
  type PaymentRefundPayoutSnapshotInput,
  type PaymentRefundReasonCode,
  type ReconcileValidationErrorCode,
  type RefundValidationErrorCode,
  type SandboxCheckItemKey,
  SUPPORTED_SETTLEMENT_CURRENCIES,
  toMinorBigInt,
  toShortEntityRef,
  type UpdateAccountValidationErrorCode,
  validateBankSlipReconcileInput,
  validateCreatePaymentOrPayoutInput,
  validateOx01TotpCode,
  validatePaymentRefundInput,
  validateUpdatePayoutAccountInput,
} from './refund-payout-model'
import { RefundPayoutOverlay } from './refund-payout-overlay'

export interface PaymentRefundPayoutWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly autoFetch?: boolean
  readonly nowIso?: string
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly initialSnapshot?: PaymentRefundPayoutSnapshotInput
  readonly verifyTotpCode?: (totpCode: string) => boolean | Promise<boolean>
}

type WorkbenchLoadState = 'loading' | 'ready' | 'error' | 'forbidden'

type PendingStepUpIntent =
  | {
      readonly kind: 'REFUND'
      readonly payment: NormalizedRefundablePaymentItem
      readonly refundMinor: bigint
      readonly remainingRefundableMinor: bigint
      readonly reasonCode: PaymentRefundReasonCode
      readonly cleanNote: string
      /** One key per attempt: submitting it again cannot record a second refund */
      readonly idempotencyKey: string
    }
  | {
      readonly kind: 'ACCOUNT_UPDATE'
      readonly account: NormalizedPayoutAccountItem
      readonly cleanBankName: string
      readonly cleanHolder: string
      readonly currency: string
      readonly accountLast4: string
    }

interface RefundSubmittedReceipt {
  readonly receiptRef: string
  readonly paymentShortRef: string
  readonly amountDisplay: string
  readonly remainingDisplay: string
}

interface ReconcileSubmittedReceipt {
  readonly receiptRef: string
  readonly slipShortRef: string
  readonly serialDisplay: string
  readonly amountDisplay: string
  /** Set when the slip did not cover the request, which therefore stays pending */
  readonly stillDueDisplay: string | null
}

interface PayoutRequestSubmittedReceipt {
  readonly receiptRef: string
  readonly accountDisplay: string
  readonly amountDisplay: string
}

type StepUpState = 'RM43' | 'RM44' | 'CONFLICT' | 'INVALID' | 'FAILED'

function newAttemptKey(): string {
  return `refund-${Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('')}`
}

const SANDBOX_CHECK_ORDER: readonly SandboxCheckItemKey[] = ['WEBHOOK_SIGNATURE', 'TEST_CAPTURE', 'TEST_REFUND_CALLBACK']

export function PaymentRefundPayoutWorkbench({
  locale,
  autoFetch,
  nowIso,
  viewportMode = 'auto',
  initialSnapshot,
  verifyTotpCode,
}: PaymentRefundPayoutWorkbenchProps) {
  const copy = locale === 'en' ? enMessages : zhMessages
  const shouldAutoFetch = autoFetch ?? initialSnapshot === undefined
  const baseId = useId()

  const parsedNowMs = nowIso ? Date.parse(nowIso) : Number.NaN
  const effectiveNowMs = Number.isFinite(parsedNowMs) ? parsedNowMs : Date.now()
  const effectiveNowIso = Number.isFinite(parsedNowMs) && nowIso ? nowIso : new Date(effectiveNowMs).toISOString()

  const [loadState, setLoadState] = useState<WorkbenchLoadState>(() => (shouldAutoFetch && !initialSnapshot ? 'loading' : 'ready'))
  const [snapshot, setSnapshot] = useState<NormalizedPaymentRefundPayoutSnapshot>(() => normalizePaymentRefundPayoutSnapshot(initialSnapshot))

  const prevInitialSnapshotRef = useRef<PaymentRefundPayoutSnapshotInput | undefined>(initialSnapshot)
  if (prevInitialSnapshotRef.current !== initialSnapshot && initialSnapshot !== undefined) {
    prevInitialSnapshotRef.current = initialSnapshot
    setSnapshot(normalizePaymentRefundPayoutSnapshot(initialSnapshot))
    if (loadState !== 'ready') {
      setLoadState('ready')
    }
  }

  // 沙箱检查弹窗状态（OT03 + RM45/RM46/RM47）
  const [sandboxDialogOpen, setSandboxDialogOpen] = useState(false)
  const [liveCutoverNotice, setLiveCutoverNotice] = useState<string | null>(null)

  // OT06 退款弹窗状态
  const [refundTarget, setRefundTarget] = useState<NormalizedRefundablePaymentItem | null>(null)
  const [refundAmountMajor, setRefundAmountMajor] = useState('')
  const [refundReasonCode, setRefundReasonCode] = useState<PaymentRefundReasonCode>('BUYER_ORDER_CANCELLED')
  const [refundNote, setRefundNote] = useState('')
  const [refundErrors, setRefundErrors] = useState<Partial<Record<'payment' | 'channel' | 'amount' | 'reason', RefundValidationErrorCode>>>({})
  const [refundReceipt, setRefundReceipt] = useState<RefundSubmittedReceipt | null>(null)

  // OX01 二次验证 + RM43 / RM44 门禁弹窗状态
  const [stepUpIntent, setStepUpIntent] = useState<PendingStepUpIntent | null>(null)
  const [stepUpState, setStepUpState] = useState<StepUpState>('RM43')
  const [totpCode, setTotpCode] = useState('')
  const [stepUpSubmitting, setStepUpSubmitting] = useState(false)

  // OX02 线下银行水单人工核销确认弹窗状态
  const [reconcileTarget, setReconcileTarget] = useState<NormalizedOfflineBankSlipItem | null>(null)
  const [reconcileStep, setReconcileStep] = useState<1 | 2>(1)
  const [bankSerialNumber, setBankSerialNumber] = useState('')
  const [receivedCurrency, setReceivedCurrency] = useState('USD')
  const [receivedAmountMajor, setReceivedAmountMajor] = useState('')
  const [voucherVerified, setVoucherVerified] = useState(false)
  const [finalReconcileConfirm, setFinalReconcileConfirm] = useState(false)
  const [duplicateWarned, setDuplicateWarned] = useState(false)
  const [duplicateConfirmed, setDuplicateConfirmed] = useState(false)
  const [reconcileErrors, setReconcileErrors] = useState<
    Partial<Record<'slip' | 'voucher' | 'bankSerial' | 'currency' | 'amount' | 'finalConfirm', ReconcileValidationErrorCode>>
  >({})
  const [reconcileSubmitting, setReconcileSubmitting] = useState(false)
  const [reconcileReceipt, setReconcileReceipt] = useState<ReconcileSubmittedReceipt | null>(null)

  // OX03 修改收款银行账户弹窗状态
  const [updateAccountTarget, setUpdateAccountTarget] = useState<NormalizedPayoutAccountItem | null>(null)
  const [editBankName, setEditBankName] = useState('')
  const [editAccountHolder, setEditAccountHolder] = useState('')
  const [editCurrency, setEditCurrency] = useState('USD')
  const [editAccountLast4, setEditAccountLast4] = useState('')
  const [acknowledgeCooldown, setAcknowledgeCooldown] = useState(false)
  const [updateAccountErrors, setUpdateAccountErrors] = useState<
    Partial<Record<'bankName' | 'accountHolder' | 'accountLast4' | 'ack', UpdateAccountValidationErrorCode>>
  >({})

  // OT05 发起收款/提现请求弹窗状态
  const [createRequestOpen, setCreateRequestOpen] = useState(false)
  const [selectedAccountRef, setSelectedAccountRef] = useState('')
  const [quoteRefInput, setQuoteRefInput] = useState('')
  const [requestAmountMajor, setRequestAmountMajor] = useState('')
  const [createRequestErrors, setCreateRequestErrors] = useState<
    Partial<Record<'account' | 'quoteRef' | 'amount' | 'submit', CreateRequestValidationErrorCode>>
  >({})
  const [createRequestSubmitting, setCreateRequestSubmitting] = useState(false)
  const [payoutRequestReceipt, setPayoutRequestReceipt] = useState<PayoutRequestSubmittedReceipt | null>(null)

  // quiet: refresh the stored records after a change without replacing the page the person is reading
  const loadOverview = useCallback(async (quiet = false) => {
    if (!quiet) setLoadState('loading')
    try {
      const res = await fetch('/api/payments/refund-payout/overview', {
        method: 'GET',
        headers: { Accept: 'application/json' },
      })
      if (quiet && !res.ok) return
      if (res.status === 403) {
        setLoadState('forbidden')
        return
      }
      if (res.status === 404 || res.status === 501 || res.status === 503) {
        setSnapshot(
          normalizePaymentRefundPayoutSnapshot({
            b007Connected: false,
            pspMode: 'B007_UNCONNECTED',
          }),
        )
        setLoadState('ready')
        return
      }
      if (!res.ok) {
        setLoadState('error')
        return
      }
      const data = (await res.json()) as PaymentRefundPayoutSnapshotInput
      setSnapshot(normalizePaymentRefundPayoutSnapshot(data))
      setLoadState('ready')
    } catch {
      if (!quiet) setLoadState('error')
    }
  }, [])

  useEffect(() => {
    if (shouldAutoFetch && initialSnapshot === undefined) {
      void loadOverview()
    }
  }, [shouldAutoFetch, initialSnapshot, loadOverview])

  const openRefundDialog = (payment: NormalizedRefundablePaymentItem) => {
    setRefundTarget(payment)
    setRefundAmountMajor('')
    setRefundReasonCode('BUYER_ORDER_CANCELLED')
    setRefundNote('')
    setRefundErrors({})
  }

  const handleProceedRefundStepUp = () => {
    const check = validatePaymentRefundInput({
      channelMode: snapshot.channelStatus.channelMode,
      payment: refundTarget,
      amountMajor: refundAmountMajor,
      reasonCode: refundReasonCode,
      note: refundNote,
    })
    if (!check.ok || !refundTarget) {
      if (!check.ok) setRefundErrors(check.errors)
      return
    }
    setRefundErrors({})
    const target = refundTarget
    setRefundTarget(null)
    setTotpCode('')
    setStepUpState('RM43')
    setStepUpIntent({
      kind: 'REFUND',
      payment: target,
      refundMinor: check.refundMinor,
      remainingRefundableMinor: check.remainingRefundableMinor,
      reasonCode: check.reasonCode,
      cleanNote: check.cleanNote,
      idempotencyKey: newAttemptKey(),
    })
  }

  const openReconcileDialog = (slip: NormalizedOfflineBankSlipItem) => {
    setReconcileTarget(slip)
    setReconcileStep(1)
    setBankSerialNumber(slip.uploadedSlipSerial)
    setReceivedCurrency(slip.expectedCurrency)
    setReceivedAmountMajor(formatMinorToPlainMajor(slip.expectedAmountMinor, slip.expectedCurrency))
    setVoucherVerified(false)
    setFinalReconcileConfirm(false)
    setDuplicateWarned(false)
    setDuplicateConfirmed(false)
    setReconcileErrors({})
  }

  const handleReconcileNextStep = () => {
    const check = validateBankSlipReconcileInput({
      slip: reconcileTarget,
      bankSerialInput: bankSerialNumber,
      receivedCurrencyInput: receivedCurrency,
      receivedAmountMajor,
      voucherChecked: voucherVerified,
      requireFinalConfirm: false,
    })
    if (!check.ok) {
      setReconcileErrors(check.errors)
      return
    }
    setReconcileErrors({})
    setFinalReconcileConfirm(false)
    setDuplicateWarned(false)
    setDuplicateConfirmed(false)
    setReconcileStep(2)
  }

  const handleConfirmReconcileSubmit = async () => {
    if (!reconcileTarget || reconcileSubmitting) return
    const check = validateBankSlipReconcileInput({
      slip: reconcileTarget,
      bankSerialInput: bankSerialNumber,
      receivedCurrencyInput: receivedCurrency,
      receivedAmountMajor,
      voucherChecked: voucherVerified,
      finalDoubleConfirmed: finalReconcileConfirm,
      requireFinalConfirm: true,
    })
    if (!check.ok) {
      setReconcileErrors(check.errors)
      return
    }

    setReconcileSubmitting(true)
    setReconcileErrors({})
    try {
      const res = await fetch(`/api/payments/bank-slips/${encodeURIComponent(reconcileTarget.rawId)}/reconcile`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bankSerialNumber: check.normalizedSerial,
          receivedCurrency: check.currency,
          receivedMinor: check.receivedMinor.toString(),
          voucherVerified: true,
          ...(duplicateConfirmed ? { confirmDuplicate: true } : {}),
        }),
      })
      if (!res.ok) {
        const refusal = (await res.json().catch(() => null)) as { reason?: string } | null
        const serialRecorded = refusal?.reason === 'serial_recorded'
        if (refusal?.reason === 'possible_duplicate') setDuplicateWarned(true)
        setReconcileErrors({
          slip: serialRecorded
            ? 'SERIAL_RECORDED'
            : refusal?.reason === 'possible_duplicate'
              ? 'POSSIBLE_DUPLICATE'
              : refusal?.reason === 'over_due'
                ? 'OVER_DUE'
                : res.status === 409
                  ? 'SLIP_ALREADY_RECONCILED'
                  : res.status === 400
                    ? 'DETAILS_REJECTED'
                    : 'SUBMIT_FAILED',
        })
        if (res.status === 409 && !refusal?.reason && shouldAutoFetch) void loadOverview(true)
        return
      }
      const payload = (await res.json().catch(() => ({}))) as {
        reconciliation?: { id?: string }
        paymentRequest?: { status?: string; remainingMinor?: string }
      }
      const stillDue = payload.paymentRequest?.status === 'PENDING' ? toMinorBigInt(payload.paymentRequest.remainingMinor) : 0n
      const receiptRef = toShortEntityRef(payload.reconciliation?.id ?? `${reconcileTarget.rawId}-rcp`, 'RCP')
      const targetRef = reconcileTarget.shortRef

      setSnapshot((prev) => ({
        ...prev,
        bankSlips: prev.bankSlips.map((s) => (s.shortRef === targetRef ? { ...s, status: 'RECONCILED' } : s)),
      }))
      setReconcileReceipt({
        receiptRef,
        slipShortRef: targetRef,
        serialDisplay: check.normalizedSerial,
        amountDisplay: formatExactMinorAmount(check.receivedMinor, check.currency),
        stillDueDisplay: stillDue > 0n ? formatExactMinorAmount(stillDue, check.currency) : null,
      })
      setReconcileTarget(null)
      if (shouldAutoFetch) void loadOverview(true)
    } catch {
      setReconcileErrors({ slip: 'SUBMIT_FAILED' })
    } finally {
      setReconcileSubmitting(false)
    }
  }

  const openUpdateAccountDialog = (account: NormalizedPayoutAccountItem) => {
    setUpdateAccountTarget(account)
    setEditBankName(account.bankName)
    setEditAccountHolder(account.accountHolder)
    setEditCurrency(account.currency)
    setEditAccountLast4(account.accountLast4)
    setAcknowledgeCooldown(false)
    setUpdateAccountErrors({})
  }

  const handleProceedAccountStepUp = () => {
    if (!updateAccountTarget) return
    const check = validateUpdatePayoutAccountInput({
      bankName: editBankName,
      accountHolder: editAccountHolder,
      currency: editCurrency,
      accountLast4: editAccountLast4,
      acknowledgeCooldown,
    })
    if (!check.ok) {
      setUpdateAccountErrors(check.errors)
      return
    }
    setUpdateAccountErrors({})
    const target = updateAccountTarget
    setUpdateAccountTarget(null)
    setTotpCode('')
    setStepUpState('RM43')
    setStepUpIntent({
      kind: 'ACCOUNT_UPDATE',
      account: target,
      cleanBankName: check.cleanBankName,
      cleanHolder: check.cleanHolder,
      currency: check.currency,
      accountLast4: check.accountLast4,
    })
  }

  const handleVerifyStepUpAndSubmit = async () => {
    if (!stepUpIntent || stepUpSubmitting) return

    // 第 1 道门禁：6 位数字格式与本地身份验证器状态校验（未通过绝不发任何网络请求，立即呈现 RM44 拒绝态）
    const formatResult = validateOx01TotpCode(totpCode)
    if (!formatResult.ok || !snapshot.stepUpEnrolled) {
      setStepUpState('RM44')
      return
    }

    // 第 2 道门禁：可选同步/异步 TOTP 预核验钩子（校验失败同样呈现 RM44 拒绝态且确保 0 请求发出）
    if (verifyTotpCode) {
      try {
        const verified = await verifyTotpCode(formatResult.code)
        if (!verified) {
          setStepUpState('RM44')
          return
        }
      } catch {
        setStepUpState('RM44')
        return
      }
    }

    setStepUpSubmitting(true)
    try {
      if (stepUpIntent.kind === 'REFUND') {
        const res = await fetch('/api/payments/refunds', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Step-Up-Code': formatResult.code,
          },
          body: JSON.stringify({
            paymentId: stepUpIntent.payment.rawId,
            refundMinor: stepUpIntent.refundMinor.toString(),
            currency: stepUpIntent.payment.currency,
            reasonCode: stepUpIntent.reasonCode,
            note: stepUpIntent.cleanNote || undefined,
            idempotencyKey: stepUpIntent.idempotencyKey,
          }),
        })

        if (res.status === 401 || res.status === 403) {
          setStepUpState('RM44')
          return
        }

        const body = (await res.json().catch(() => ({}))) as {
          b007Connected?: boolean
          refund?: { id?: string }
          code?: string
        }

        if (res.status === 409 || res.status === 400 || (res.status === 404 && body.code === 'not_found')) {
          setStepUpState(res.status === 400 ? 'INVALID' : 'CONFLICT')
          if (shouldAutoFetch) void loadOverview(true)
          return
        }

        if (res.status === 404 || res.status === 501 || res.status === 503 || body.b007Connected === false) {
          setSnapshot((prev) => ({
            ...prev,
            channelStatus: deriveChannelAndSandboxStatus({
              b007Connected: false,
              pspMode: 'B007_UNCONNECTED',
            }),
          }))
          setStepUpIntent(null)
          return
        }

        if (!res.ok) {
          setStepUpState('FAILED')
          return
        }

        const updatedPayment = applyRefundToPaymentItem(stepUpIntent.payment, stepUpIntent.refundMinor)
        const receiptRef = toShortEntityRef(body.refund?.id ?? `${stepUpIntent.payment.rawId}-rfd`, 'RFD')

        setSnapshot((prev) => ({
          ...prev,
          payments: prev.payments.map((p) => (p.shortRef === updatedPayment.shortRef ? updatedPayment : p)),
        }))
        setRefundReceipt({
          receiptRef,
          paymentShortRef: updatedPayment.shortRef,
          amountDisplay: formatExactMinorAmount(stepUpIntent.refundMinor, updatedPayment.currency),
          remainingDisplay: formatExactMinorAmount(updatedPayment.refundableMinor, updatedPayment.currency),
        })
        setStepUpIntent(null)
        if (shouldAutoFetch) void loadOverview(true)
        return
      }

      // ACCOUNT_UPDATE 分支：提交修改收款账户并在成功后立即触发 24 小时冷静期锁定
      const res = await fetch('/api/payments/payout-account', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-Step-Up-Code': formatResult.code,
        },
        body: JSON.stringify({
          accountId: stepUpIntent.account.rawId,
          bankName: stepUpIntent.cleanBankName,
          accountHolder: stepUpIntent.cleanHolder,
          currency: stepUpIntent.currency,
          accountLast4: stepUpIntent.accountLast4,
        }),
      })

      if (res.status === 401 || res.status === 403 || !res.ok) {
        setStepUpState('RM44')
        return
      }

      const unlockIso = new Date(effectiveNowMs + COOLDOWN_WINDOW_MS).toISOString()
      const targetShortRef = stepUpIntent.account.shortRef
      setSnapshot((prev) => ({
        ...prev,
        payoutAccounts: prev.payoutAccounts.map((acc) =>
          acc.shortRef === targetShortRef
            ? {
                ...acc,
                bankName: stepUpIntent.cleanBankName,
                accountHolder: stepUpIntent.cleanHolder,
                currency: stepUpIntent.currency,
                accountLast4: stepUpIntent.accountLast4,
                updatedAtIso: effectiveNowIso,
                cooldownUntilIso: unlockIso,
              }
            : acc,
        ),
      }))
      setStepUpIntent(null)
    } catch {
      setStepUpState(stepUpIntent.kind === 'REFUND' ? 'FAILED' : 'RM44')
    } finally {
      setStepUpSubmitting(false)
    }
  }

  const openCreatePayoutRequestDialog = (preselectedRef?: string) => {
    const defaultRef = preselectedRef ?? snapshot.payoutAccounts[0]?.shortRef ?? ''
    setSelectedAccountRef(defaultRef)
    setQuoteRefInput('')
    setRequestAmountMajor('')
    setCreateRequestErrors({})
    setCreateRequestOpen(true)
  }

  const selectedPayoutAccount = snapshot.payoutAccounts.find((a) => a.shortRef === selectedAccountRef) ?? null
  const selectedAccountCooldown = selectedPayoutAccount ? evaluatePayoutAccountCooldown(selectedPayoutAccount, effectiveNowMs) : null

  const handleSubmitPayoutRequest = async () => {
    if (createRequestSubmitting) return
    const check = validateCreatePaymentOrPayoutInput({
      account: selectedPayoutAccount,
      quoteRef: quoteRefInput,
      amountMajor: requestAmountMajor,
      currency: selectedPayoutAccount?.currency,
      nowMs: effectiveNowMs,
    })
    if (!check.ok || !selectedPayoutAccount) {
      if (!check.ok) setCreateRequestErrors(check.errors)
      return
    }

    setCreateRequestSubmitting(true)
    setCreateRequestErrors({})
    try {
      const res = await fetch('/api/payments/payout-requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          payoutAccountId: selectedPayoutAccount.rawId,
          quoteRef: check.cleanQuoteRef,
          amountMinor: check.amountMinor.toString(),
          currency: selectedPayoutAccount.currency,
        }),
      })
      if (!res.ok) {
        setCreateRequestErrors({ submit: 'SUBMIT_FAILED' })
        return
      }
      const body = (await res.json().catch(() => ({}))) as { payoutRequest?: { id?: string } }
      const receiptRef = toShortEntityRef(body.payoutRequest?.id ?? `${selectedPayoutAccount.rawId}-req`, 'RCP')
      setPayoutRequestReceipt({
        receiptRef,
        accountDisplay: `${selectedPayoutAccount.bankName} (**** ${selectedPayoutAccount.accountLast4})`,
        amountDisplay: formatExactMinorAmount(check.amountMinor, selectedPayoutAccount.currency),
      })
      setCreateRequestOpen(false)
    } catch {
      setCreateRequestErrors({ submit: 'SUBMIT_FAILED' })
    } finally {
      setCreateRequestSubmitting(false)
    }
  }

  if (loadState === 'loading') {
    return (
      <section
        data-workbench-state="loading"
        aria-busy="true"
        className="rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]"
      >
        <p className="type-body-strong text-ink">{copy.states.loadingTitle}</p>
        <p className="mt-1 type-caption text-ink-muted">{copy.states.loadingDescription}</p>
      </section>
    )
  }

  if (loadState === 'forbidden') {
    return (
      <section
        data-workbench-state="forbidden"
        role="alert"
        className="space-y-3 rounded-[var(--radius-card)] border border-warn/30 bg-surface p-6 shadow-[var(--shadow-card)]"
      >
        <span className="inline-flex rounded-[var(--radius-pill)] bg-warn-soft px-3 py-1 type-caption font-medium text-warn">{copy.states.forbiddenBadge}</span>
        <h2 className="type-h2 text-ink">{copy.states.forbiddenTitle}</h2>
        <p className="type-body text-ink-muted">{copy.states.forbiddenDescription}</p>
      </section>
    )
  }

  if (loadState === 'error') {
    return (
      <section
        data-workbench-state="error"
        role="alert"
        className="space-y-4 rounded-[var(--radius-card)] border border-danger/30 bg-surface p-6 shadow-[var(--shadow-card)]"
      >
        <div className="space-y-1.5">
          <span className="inline-flex rounded-[var(--radius-pill)] bg-danger-soft px-3 py-1 type-caption font-medium text-danger">
            {copy.states.errorBadge}
          </span>
          <h2 className="type-h2 text-ink">{copy.states.errorTitle}</h2>
          <p className="type-body text-ink-muted">{copy.states.errorDescription}</p>
        </div>
        <div>
          <Button type="button" data-action="retry-load" onClick={() => void loadOverview()} className="min-h-11">
            {copy.states.retryLoad}
          </Button>
        </div>
      </section>
    )
  }

  const { channelStatus } = snapshot
  const channelCopy = copy.channelBanner.modes[channelStatus.channelMode]
  const bannerToneClass =
    channelStatus.channelMode === 'PSP_LIVE'
      ? 'border-ok/30 bg-ok-soft text-ok'
      : channelStatus.channelMode === 'PSP_SANDBOX'
        ? 'border-warn/30 bg-warn-soft text-warn'
        : channelStatus.channelMode === 'OFFLINE_MANUAL'
          ? 'border-info/30 bg-info-soft text-info'
          : 'border-danger/30 bg-danger-soft text-danger'

  const refundAmountInputId = `${baseId}-refund-amount`
  const refundAmountHintId = `${baseId}-refund-amount-hint`
  const refundAmountErrId = `${baseId}-refund-amount-err`
  const refundReasonSelectId = `${baseId}-refund-reason`
  const refundNoteId = `${baseId}-refund-note`

  const stepUpCodeInputId = `${baseId}-stepup-totp`
  const stepUpCodeHintId = `${baseId}-stepup-totp-hint`

  const reconcileSerialId = `${baseId}-reconcile-serial`
  const reconcileCurrencyId = `${baseId}-reconcile-currency`
  const reconcileAmountId = `${baseId}-reconcile-amount`
  const reconcileVoucherCheckId = `${baseId}-reconcile-voucher`
  const reconcileFinalCheckId = `${baseId}-reconcile-final`

  const updateBankNameId = `${baseId}-update-bank-name`
  const updateHolderId = `${baseId}-update-holder`
  const updateCurrencyId = `${baseId}-update-currency`
  const updateLast4Id = `${baseId}-update-last4`
  const updateAckId = `${baseId}-update-ack`

  const createAccountSelectId = `${baseId}-create-account`
  const createQuoteRefId = `${baseId}-create-quote-ref`
  const createAmountId = `${baseId}-create-amount`

  const shortSlipText = (slip: NormalizedOfflineBankSlipItem) =>
    copy.bankSlips.shortSlipTemplate
      .replace('{due}', formatExactMinorAmount(slip.amountDueMinor, slip.expectedCurrency))
      .replace('{slip}', formatExactMinorAmount(slip.expectedAmountMinor, slip.expectedCurrency))
      .replace('{shortfall}', formatExactMinorAmount(slip.amountDueMinor - slip.expectedAmountMinor, slip.expectedCurrency))

  const stepUpSummaryText =
    stepUpIntent?.kind === 'REFUND'
      ? `${copy.stepUpGate.actions.REFUND} · ${stepUpIntent.payment.shortRef} · ${formatExactMinorAmount(stepUpIntent.refundMinor, stepUpIntent.payment.currency)}`
      : stepUpIntent?.kind === 'ACCOUNT_UPDATE'
        ? `${copy.stepUpGate.actions.ACCOUNT_UPDATE} · ${stepUpIntent.cleanBankName} (**** ${stepUpIntent.accountLast4})`
        : ''

  return (
    <div className="min-w-0 space-y-6">
      {/* 顶部诚实通道状态横幅（PSP_LIVE / PSP_SANDBOX / OFFLINE_MANUAL / B007_UNCONNECTED） */}
      <section
        data-section="channel-honest-banner"
        data-channel-mode={channelStatus.channelMode}
        className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 flex-1 basis-64 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className={cn('inline-flex rounded-[var(--radius-pill)] border px-3 py-1 type-caption font-medium', bannerToneClass)}>
                {channelCopy.badge}
              </span>
              <span className="type-caption text-ink-muted">
                {copy.channelBanner.providerLabel}: {channelStatus.providerDisplay}
              </span>
            </div>
            <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">{channelCopy.title}</h2>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{channelCopy.description}</p>
            {liveCutoverNotice ? <p className="type-caption font-medium text-ok">{liveCutoverNotice}</p> : null}
          </div>

          {channelStatus.channelMode === 'PSP_SANDBOX' ? (
            <Button
              type="button"
              variant="outline"
              data-action="open-sandbox-check-dialog"
              onClick={() => setSandboxDialogOpen(true)}
              className="min-h-11 shrink-0"
            >
              {copy.channelBanner.inspectSandboxBtn}
            </Button>
          ) : null}
        </div>
      </section>

      {/* 分区 1：已入账收款流水与原路退款（OT06 + BigInt 校验 + OX01/RM43/RM44） */}
      <section
        data-section="refundable-payments"
        className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="space-y-1">
          <h2 className="type-h2 text-ink">{copy.payments.sectionTitle}</h2>
          <p className="type-body text-ink-muted">{copy.payments.sectionSubtitle}</p>
        </div>

        {refundReceipt ? (
          <div
            data-section="refund-receipt"
            role="status"
            className="grid grid-cols-1 gap-2 rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft p-4 sm:grid-cols-3"
          >
            <p className="type-body-strong text-ok sm:col-span-3">{copy.payments.receiptTitle}</p>
            <DataRow label={copy.payments.receiptRefLabel} value={refundReceipt.receiptRef} />
            <DataRow label={copy.payments.receiptAmountLabel} value={refundReceipt.amountDisplay} />
            <DataRow label={copy.payments.receiptRemainingLabel} value={refundReceipt.remainingDisplay} />
          </div>
        ) : null}

        {snapshot.payments.length === 0 ? (
          <p className="rounded-[var(--radius-control)] border border-line bg-canvas p-4 type-body text-ink-muted">{copy.payments.emptyHonest}</p>
        ) : (
          <div className="grid grid-cols-1 gap-3">
            {snapshot.payments.map((item) => {
              const canOnlineRefund =
                channelStatus.canOnlinePspRefund &&
                item.settlementMethod === 'PSP' &&
                item.refundableMinor > 0n &&
                (item.status === 'SUCCEEDED' || item.status === 'PARTIALLY_REFUNDED')

              const disabledReasonLabel =
                channelStatus.channelMode === 'B007_UNCONNECTED'
                  ? copy.payments.refundDisabledUnconnected
                  : channelStatus.channelMode === 'OFFLINE_MANUAL' || item.settlementMethod === 'BANK_TRANSFER'
                    ? copy.payments.refundDisabledOffline
                    : copy.payments.refundDisabledExhausted

              return (
                <article
                  key={item.shortRef}
                  data-payment-card={item.shortRef}
                  className="flex min-w-0 flex-col justify-between gap-4 rounded-[var(--radius-control)] border border-line bg-canvas p-4 lg:flex-row lg:items-center"
                >
                  <div className="min-w-0 flex-1 space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono type-body-strong text-ink">{item.shortRef}</span>
                      <span className="rounded-[var(--radius-pill)] border border-line bg-surface px-2.5 py-0.5 type-caption text-ink-muted">
                        {item.quoteNumber}
                      </span>
                      <span className="rounded-[var(--radius-pill)] bg-brand-soft px-2.5 py-0.5 type-caption font-medium text-brand">
                        {item.pendingRefundMinor > 0n ? copy.payments.statuses.REFUND_RECORDED : copy.payments.statuses[item.status]}
                      </span>
                    </div>
                    <p className="type-body text-ink [overflow-wrap:anywhere]">{item.buyerName}</p>
                    <div className="grid grid-cols-1 gap-2 pt-1 sm:grid-cols-3">
                      <DataRow label={copy.payments.columns.paidAmount} value={formatExactMinorAmount(item.paidMinor, item.currency)} />
                      <DataRow label={copy.payments.columns.refundedAmount} value={formatExactMinorAmount(item.refundedMinor, item.currency)} />
                      <DataRow label={copy.payments.columns.refundableCap} value={formatExactMinorAmount(item.refundableMinor, item.currency)} />
                    </div>
                    {item.pendingRefundMinor > 0n ? (
                      <p data-pending-refund="" className="type-caption font-medium text-warn">
                        {copy.payments.pendingRefundTemplate.replace('{amount}', formatExactMinorAmount(item.pendingRefundMinor, item.currency))}
                      </p>
                    ) : null}
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    {item.settlementMethod === 'BANK_TRANSFER' && item.refundableMinor > 0n ? (
                      <Button asChild variant="outline" className="min-h-11">
                        <Link href={`/quotes/payments/${item.rawId}`} data-action="record-bank-return">
                          {copy.payments.recordBankReturn}
                        </Link>
                      </Button>
                    ) : null}
                    <Button
                      type="button"
                      variant={canOnlineRefund ? 'default' : 'outline'}
                      data-action="open-refund-dialog"
                      data-payment-ref={item.shortRef}
                      disabled={!canOnlineRefund}
                      onClick={() => openRefundDialog(item)}
                      className="min-h-11"
                    >
                      {canOnlineRefund ? copy.payments.refundBtn : disabledReasonLabel}
                    </Button>
                  </div>
                </article>
              )
            })}
          </div>
        )}
      </section>

      {/* 分区 2：线下银行水单人工对账队列（OX02 防误触二步确认） */}
      <section
        data-section="offline-bank-slips"
        className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="space-y-1">
          <h2 className="type-h2 text-ink">{copy.bankSlips.sectionTitle}</h2>
          <p className="type-body text-ink-muted">{copy.bankSlips.sectionSubtitle}</p>
        </div>

        {reconcileReceipt ? (
          <div
            data-section="reconcile-receipt"
            role="status"
            className="grid grid-cols-1 gap-2 rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft p-4 sm:grid-cols-3"
          >
            <p className="type-body-strong text-ok sm:col-span-3">{copy.bankSlips.receiptTitle}</p>
            <DataRow label={copy.bankSlips.receiptRefLabel} value={reconcileReceipt.receiptRef} />
            <DataRow label={copy.bankSlips.receiptSerialLabel} value={reconcileReceipt.serialDisplay} />
            <DataRow label={copy.bankSlips.receiptAmountLabel} value={reconcileReceipt.amountDisplay} />
            {reconcileReceipt.stillDueDisplay ? (
              <p data-still-due="" className="type-caption font-medium text-warn sm:col-span-3">
                {copy.bankSlips.stillDueTemplate.replace('{amount}', reconcileReceipt.stillDueDisplay)}
              </p>
            ) : null}
          </div>
        ) : null}

        {snapshot.bankSlips.length === 0 ? (
          <p className="rounded-[var(--radius-control)] border border-line bg-canvas p-4 type-body text-ink-muted">{copy.bankSlips.emptyHonest}</p>
        ) : (
          <div className="grid grid-cols-1 gap-3">
            {snapshot.bankSlips.map((slip) => {
              const isReconciled = slip.status === 'RECONCILED'
              return (
                <article
                  key={slip.shortRef}
                  data-slip-card={slip.shortRef}
                  className="flex min-w-0 flex-col justify-between gap-4 rounded-[var(--radius-control)] border border-line bg-canvas p-4 lg:flex-row lg:items-center"
                >
                  <div className="min-w-0 flex-1 space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono type-body-strong text-ink">{slip.shortRef}</span>
                      <span className="rounded-[var(--radius-pill)] border border-line bg-surface px-2.5 py-0.5 type-caption text-ink-muted">
                        {slip.quoteNumber}
                      </span>
                      <span
                        className={cn(
                          'rounded-[var(--radius-pill)] px-2.5 py-0.5 type-caption font-medium',
                          isReconciled ? 'bg-ok-soft text-ok' : 'bg-warn-soft text-warn',
                        )}
                      >
                        {isReconciled ? copy.bankSlips.statusReconciled : copy.bankSlips.statusPending}
                      </span>
                    </div>
                    <p className="type-body text-ink [overflow-wrap:anywhere]">
                      {slip.payerName} · {slip.payerBankName}
                    </p>
                    <div className="grid grid-cols-1 gap-2 pt-1 sm:grid-cols-3">
                      <DataRow label={copy.bankSlips.expectedAmountLabel} value={formatExactMinorAmount(slip.expectedAmountMinor, slip.expectedCurrency)} />
                      <DataRow label={copy.bankSlips.voucherLabel} value={slip.voucherFileName} />
                      <DataRow label={copy.bankSlips.uploadedSerialLabel} value={slip.uploadedSlipSerial || '-'} />
                    </div>
                    {isReconciled && slip.amountDueMinor > 0n ? (
                      <p data-still-due="" className="type-caption font-medium text-warn">
                        {copy.bankSlips.stillDueTemplate.replace('{amount}', formatExactMinorAmount(slip.amountDueMinor, slip.expectedCurrency))}
                      </p>
                    ) : null}
                    {!isReconciled && slip.amountDueMinor > slip.expectedAmountMinor ? (
                      <p data-short-slip="" className="type-caption font-medium text-warn">
                        {shortSlipText(slip)}
                      </p>
                    ) : null}
                  </div>

                  <div className="flex shrink-0 items-center">
                    <Button
                      type="button"
                      variant={isReconciled ? 'outline' : 'default'}
                      data-action="open-reconcile-dialog"
                      data-slip-ref={slip.shortRef}
                      disabled={isReconciled}
                      onClick={() => openReconcileDialog(slip)}
                      className="min-h-11"
                    >
                      {isReconciled ? copy.bankSlips.reconciledDoneBtn : copy.bankSlips.reconcileBtn}
                    </Button>
                  </div>
                </article>
              )
            })}
          </div>
        )}
      </section>

      {/* 分区 3：收款与提现银行账户及 24 小时防诈冷静期锁定（OX03 + OT05） */}
      <section data-section="payout-accounts" className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 basis-64 space-y-1">
            <h2 className="type-h2 text-ink">{snapshot.accountChangeOffered ? copy.payoutAccounts.sectionTitle : copy.payoutAccounts.readOnlyTitle}</h2>
            <p className="type-body text-ink-muted">
              {snapshot.accountChangeOffered ? copy.payoutAccounts.sectionSubtitle : copy.payoutAccounts.readOnlySubtitle}
            </p>
            {snapshot.accountChangeOffered ? null : (
              <Link href="/settings/payments#payout-account" className="type-body inline-flex min-h-11 items-center text-ink underline">
                {copy.payoutAccounts.manageLink}
              </Link>
            )}
          </div>
          {snapshot.payoutRequestOffered ? (
            <Button type="button" data-action="open-create-payout-request-dialog" onClick={() => openCreatePayoutRequestDialog()} className="min-h-11 shrink-0">
              {copy.nav.createPayoutRequest}
            </Button>
          ) : (
            <Button asChild variant="outline" className="min-h-11 shrink-0">
              <Link href="/payments">{copy.nav.requestBuyerPayment}</Link>
            </Button>
          )}
        </div>
        {snapshot.payoutRequestOffered ? null : <p className="type-caption text-ink-muted">{copy.payoutAccounts.payoutNotOffered}</p>}
        {snapshot.payoutAccounts.length === 0 ? (
          <p className="rounded-[var(--radius-control)] border border-line bg-canvas p-4 type-body text-ink-muted">{copy.payoutAccounts.empty}</p>
        ) : null}

        {payoutRequestReceipt ? (
          <div
            data-section="payout-request-receipt"
            role="status"
            className="grid grid-cols-1 gap-2 rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft p-4 sm:grid-cols-3"
          >
            <p className="type-body-strong text-ok sm:col-span-3">{copy.payoutAccounts.receiptTitle}</p>
            <DataRow label={copy.payoutAccounts.receiptRefLabel} value={payoutRequestReceipt.receiptRef} />
            <DataRow label={copy.payoutAccounts.receiptAccountLabel} value={payoutRequestReceipt.accountDisplay} />
            <DataRow label={copy.payoutAccounts.receiptAmountLabel} value={payoutRequestReceipt.amountDisplay} />
          </div>
        ) : null}

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {snapshot.payoutAccounts.map((acc) => {
            const cooldown = evaluatePayoutAccountCooldown(acc, effectiveNowMs)
            return (
              <article
                key={acc.shortRef}
                data-payout-account-card=""
                data-account-ref={acc.shortRef}
                data-cooldown-locked={cooldown.isLocked ? 'true' : 'false'}
                className="flex min-w-0 flex-col justify-between gap-4 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
              >
                <div className="min-w-0 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono type-caption text-ink-muted">{acc.shortRef}</span>
                    <span
                      className={cn(
                        'inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] px-2.5 py-0.5 type-caption font-medium',
                        cooldown.isLocked ? 'bg-warn-soft text-warn' : 'bg-ok-soft text-ok',
                      )}
                    >
                      <Icon name={cooldown.isLocked ? 'clock' : 'check'} size={13} />
                      {cooldown.isLocked ? copy.payoutAccounts.lockedBadge : copy.payoutAccounts.unlockedBadge}
                    </span>
                  </div>

                  <h3 className="type-h3 text-ink [overflow-wrap:anywhere]">{acc.bankName}</h3>
                  <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{acc.label}</p>

                  <div className="grid grid-cols-2 gap-2 pt-1">
                    <DataRow label={copy.payoutAccounts.accountHolderLabel} value={acc.accountHolder} className="col-span-2" />
                    <DataRow label={copy.payoutAccounts.accountTailLabel} value={`${acc.currency} **** ${acc.accountLast4}`} />
                  </div>

                  {cooldown.isLocked ? (
                    <p
                      data-cooldown-remaining=""
                      aria-live="polite"
                      className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft px-3 py-2 type-caption font-medium text-warn"
                    >
                      {formatCooldownRemainingText(copy.payoutAccounts.cooldownRemainingTemplate, cooldown)}
                    </p>
                  ) : null}
                </div>

                {snapshot.accountChangeOffered ? (
                  <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
                    <Button
                      type="button"
                      variant="outline"
                      data-action="open-update-account-dialog"
                      data-account-ref={acc.shortRef}
                      onClick={() => openUpdateAccountDialog(acc)}
                      className="min-h-11"
                    >
                      {copy.payoutAccounts.updateAccountBtn}
                    </Button>
                  </div>
                ) : null}
              </article>
            )
          })}
        </div>
      </section>

      {/* 弹窗 A：OT03 + RM45/RM46/RM47 支付沙箱检查与切正式门禁 */}
      <RefundPayoutOverlay
        id="psp-sandbox-check-dialog"
        open={sandboxDialogOpen}
        onOpenChange={setSandboxDialogOpen}
        title={copy.sandboxDialog.title}
        description={copy.sandboxDialog.description}
        closeLabel={copy.sandboxDialog.closeLabel}
        viewportMode={viewportMode}
        dataAttributes={{ 'data-sandbox-state': channelStatus.sandboxState }}
        footer={
          <>
            <Button type="button" variant="outline" onClick={() => setSandboxDialogOpen(false)} className="min-h-11">
              {copy.sandboxDialog.cancelBtn}
            </Button>
            <Button
              type="button"
              data-action="switch-to-live"
              disabled={!channelStatus.canActivateLiveMode}
              onClick={() => {
                if (!channelStatus.canActivateLiveMode) return
                setSnapshot((prev) => ({
                  ...prev,
                  channelStatus: deriveChannelAndSandboxStatus({
                    b007Connected: true,
                    pspMode: 'PSP_LIVE',
                    livemode: true,
                    pspProviderName: prev.channelStatus.providerDisplay,
                    sandboxChecks: {
                      attempted: true,
                      webhookSignatureVerified: true,
                      testCaptureSucceeded: true,
                      testRefundCallbackReceived: true,
                      liveCredentialsReady: true,
                    },
                  }),
                }))
                setLiveCutoverNotice(copy.sandboxDialog.switchedLiveNotice)
                setSandboxDialogOpen(false)
              }}
              className="min-h-11"
            >
              {copy.sandboxDialog.switchToLiveBtn}
            </Button>
          </>
        }
      >
        <div className="min-w-0 space-y-4">
          <div
            className={cn(
              'space-y-1 rounded-[var(--radius-control)] border p-3.5',
              channelStatus.sandboxState === 'RM47_SANDBOX_VERIFIED' ? 'border-ok/30 bg-ok-soft text-ok' : 'border-warn/30 bg-warn-soft text-warn',
            )}
          >
            <p className="type-body-strong">{copy.sandboxDialog.states[channelStatus.sandboxState].badge}</p>
            <p className="type-caption">{copy.sandboxDialog.states[channelStatus.sandboxState].summary}</p>
          </div>

          <ul className="space-y-2">
            {SANDBOX_CHECK_ORDER.map((checkKey) => {
              const passed = channelStatus.checkMap[checkKey]
              return (
                <li
                  key={checkKey}
                  data-sandbox-check-item={checkKey}
                  className="flex min-w-0 items-center justify-between gap-3 rounded-[var(--radius-control)] border border-line bg-canvas px-3.5 py-2.5"
                >
                  <span className="min-w-0 flex-1 type-body text-ink [overflow-wrap:anywhere]">{copy.sandboxDialog.checks[checkKey]}</span>
                  <span
                    className={cn(
                      'shrink-0 rounded-[var(--radius-pill)] px-2.5 py-0.5 type-caption font-medium',
                      passed ? 'bg-ok-soft text-ok' : 'bg-danger-soft text-danger',
                    )}
                  >
                    {passed ? copy.sandboxDialog.checkPassed : copy.sandboxDialog.checkMissing}
                  </span>
                </li>
              )
            })}
          </ul>

          <p className={cn('type-caption font-medium', channelStatus.liveCredentialsReady ? 'text-ok' : 'text-warn')}>
            {channelStatus.liveCredentialsReady ? copy.sandboxDialog.liveCredentialsReady : copy.sandboxDialog.liveCredentialsPending}
          </p>
        </div>
      </RefundPayoutOverlay>

      {/* 弹窗 B：OT06 BigInt 退款金额校验弹窗 */}
      <RefundPayoutOverlay
        id="payment-refund-dialog"
        open={refundTarget !== null}
        onOpenChange={(open) => {
          if (!open) setRefundTarget(null)
        }}
        title={copy.refundDialog.title}
        description={copy.refundDialog.description}
        closeLabel={copy.refundDialog.closeLabel}
        viewportMode={viewportMode}
        footer={
          <>
            <Button type="button" variant="outline" onClick={() => setRefundTarget(null)} className="min-h-11">
              {copy.refundDialog.cancelBtn}
            </Button>
            <Button type="button" data-action="proceed-refund-stepup" onClick={handleProceedRefundStepUp} className="min-h-11">
              {copy.refundDialog.proceedStepUpBtn}
            </Button>
          </>
        }
      >
        {refundTarget ? (
          <div className="min-w-0 space-y-4">
            <div className="grid grid-cols-1 gap-2 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5 sm:grid-cols-2">
              <DataRow label={copy.refundDialog.paymentRefLabel} value={`${refundTarget.shortRef} · ${refundTarget.quoteNumber}`} />
              <DataRow label={copy.refundDialog.refundableCapLabel} value={formatExactMinorAmount(refundTarget.refundableMinor, refundTarget.currency)} />
            </div>

            {refundErrors.channel ? (
              <p role="alert" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3 type-caption text-danger">
                {copy.refundDialog.errors[refundErrors.channel]}
              </p>
            ) : null}

            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label htmlFor={refundAmountInputId} className="type-body-strong text-ink">
                  {copy.refundDialog.amountLabel} ({refundTarget.currency})
                </label>
                <Button
                  type="button"
                  variant="outline"
                  data-action="fill-max-refundable"
                  onClick={() => {
                    setRefundAmountMajor(formatMinorToPlainMajor(refundTarget.refundableMinor, refundTarget.currency))
                    setRefundErrors((prev) => ({ ...prev, amount: undefined }))
                  }}
                  className="min-h-11"
                >
                  {copy.refundDialog.fillMaxBtn}
                </Button>
              </div>
              <input
                id={refundAmountInputId}
                name="refundAmountMajor"
                type="text"
                inputMode="decimal"
                value={refundAmountMajor}
                aria-invalid={refundErrors.amount ? 'true' : 'false'}
                aria-describedby={refundErrors.amount ? `${refundAmountHintId} ${refundAmountErrId}` : refundAmountHintId}
                onChange={(e) => {
                  setRefundAmountMajor(e.target.value)
                  if (refundErrors.amount) setRefundErrors((prev) => ({ ...prev, amount: undefined }))
                }}
                className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 font-mono type-body text-ink"
              />
              <p id={refundAmountHintId} className="type-caption text-ink-muted">
                {copy.refundDialog.amountHint}
              </p>
              {refundErrors.amount ? (
                <p id={refundAmountErrId} role="alert" className="type-caption font-medium text-danger">
                  {copy.refundDialog.errors[refundErrors.amount]}
                </p>
              ) : null}
            </div>

            <div className="space-y-1.5">
              <label htmlFor={refundReasonSelectId} className="block type-body-strong text-ink">
                {copy.refundDialog.reasonLabel}
              </label>
              <select
                id={refundReasonSelectId}
                name="refundReasonCode"
                value={refundReasonCode}
                aria-invalid={refundErrors.reason ? 'true' : 'false'}
                onChange={(e) => setRefundReasonCode(e.target.value as PaymentRefundReasonCode)}
                className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 type-body text-ink"
              >
                {PAYMENT_REFUND_REASON_CODES.map((code) => (
                  <option key={code} value={code}>
                    {copy.refundDialog.reasons[code]}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor={refundNoteId} className="block type-body-strong text-ink">
                {copy.refundDialog.noteLabel}
              </label>
              <textarea
                id={refundNoteId}
                name="refundNote"
                rows={2}
                value={refundNote}
                placeholder={copy.refundDialog.notePlaceholder}
                onChange={(e) => setRefundNote(e.target.value)}
                className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas p-3 type-body text-ink"
              />
            </div>
          </div>
        ) : null}
      </RefundPayoutOverlay>

      {/* 弹窗 C：OX01 6 位 TOTP 二次验证门禁 + RM43 待验证态 / RM44 验证失败拒绝态 */}
      <RefundPayoutOverlay
        id="payment-stepup-dialog"
        open={stepUpIntent !== null}
        onOpenChange={(open) => {
          if (!open && !stepUpSubmitting) setStepUpIntent(null)
        }}
        title={copy.stepUpGate.title}
        description={copy.stepUpGate.description}
        closeLabel={copy.stepUpGate.closeLabel}
        preventDismiss={stepUpSubmitting}
        viewportMode={viewportMode}
        dataAttributes={{ 'data-stepup-state': stepUpState }}
        footer={
          <>
            <Button
              type="button"
              variant="outline"
              data-action="cancel-stepup"
              disabled={stepUpSubmitting}
              onClick={() => setStepUpIntent(null)}
              className="min-h-11"
            >
              {copy.stepUpGate.cancelBtn}
            </Button>
            <Button
              type="button"
              data-action="verify-stepup-submit"
              disabled={stepUpSubmitting}
              onClick={() => void handleVerifyStepUpAndSubmit()}
              className="min-h-11"
            >
              {stepUpSubmitting ? copy.stepUpGate.submittingBtn : copy.stepUpGate.verifySubmitBtn}
            </Button>
          </>
        }
      >
        {stepUpIntent ? (
          <div className="min-w-0 space-y-4">
            {stepUpState === 'CONFLICT' || stepUpState === 'INVALID' || stepUpState === 'FAILED' ? (
              <div
                data-refund-rejected={stepUpState}
                role="alert"
                className="space-y-1.5 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3.5 text-danger"
              >
                <p className="type-body-strong">{copy.stepUpGate.rejected[stepUpState].title}</p>
                <p className="type-caption">{copy.stepUpGate.rejected[stepUpState].description}</p>
              </div>
            ) : stepUpState === 'RM44' ? (
              <div
                data-rm-frame="RM44"
                role="alert"
                className="space-y-1.5 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3.5 text-danger"
              >
                <p className="type-caption font-semibold">{snapshot.stepUpEnrolled ? copy.stepUpGate.rm44Badge : copy.stepUpGate.rm43Badge}</p>
                <p className="type-body-strong">{snapshot.stepUpEnrolled ? copy.stepUpGate.rm44Title : copy.stepUpGate.notEnrolledTitle}</p>
                <p className="type-caption">{snapshot.stepUpEnrolled ? copy.stepUpGate.rm44Description : copy.stepUpGate.notEnrolledDescription}</p>
                {snapshot.stepUpEnrolled ? null : (
                  <Link href="/settings/two-factor" className="inline-flex min-h-11 items-center type-caption font-semibold underline">
                    {copy.stepUpGate.setUpTwoFactor}
                  </Link>
                )}
              </div>
            ) : (
              <div data-rm-frame="RM43" className="space-y-1 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-3.5 text-warn">
                <p className="type-caption font-semibold">{copy.stepUpGate.rm43Badge}</p>
                <p className="type-caption">{copy.stepUpGate.rm43Prompt}</p>
              </div>
            )}

            <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
              <DataRow label={copy.stepUpGate.actionSummaryLabel} value={stepUpSummaryText} />
            </div>

            <div className="space-y-1.5">
              <label htmlFor={stepUpCodeInputId} className="block type-body-strong text-ink">
                {copy.stepUpGate.codeLabel}
              </label>
              <input
                id={stepUpCodeInputId}
                name="totpCode"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                placeholder={copy.stepUpGate.codePlaceholder}
                value={totpCode}
                aria-invalid={stepUpState === 'RM44' ? 'true' : 'false'}
                aria-describedby={stepUpCodeHintId}
                onChange={(e) => setTotpCode(e.target.value)}
                className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 font-mono type-body tracking-widest text-ink"
              />
              <p id={stepUpCodeHintId} className="type-caption text-ink-muted">
                {copy.stepUpGate.codeHint}
              </p>
            </div>
          </div>
        ) : null}
      </RefundPayoutOverlay>

      {/* 弹窗 D：OX02 线下银行水单人工核销确认弹窗（二步防误触确认） */}
      <RefundPayoutOverlay
        id="bank-slip-reconcile-dialog"
        open={reconcileTarget !== null}
        onOpenChange={(open) => {
          if (!open && !reconcileSubmitting) setReconcileTarget(null)
        }}
        title={copy.reconcileDialog.title}
        description={copy.reconcileDialog.description}
        closeLabel={copy.reconcileDialog.closeLabel}
        preventDismiss={reconcileSubmitting}
        viewportMode={viewportMode}
        dataAttributes={{ 'data-reconcile-step': String(reconcileStep) }}
        footer={
          reconcileStep === 1 ? (
            <>
              <Button type="button" variant="outline" onClick={() => setReconcileTarget(null)} className="min-h-11">
                {copy.reconcileDialog.cancelBtn}
              </Button>
              <Button type="button" data-action="reconcile-next-step" onClick={handleReconcileNextStep} className="min-h-11">
                {copy.reconcileDialog.nextStepBtn}
              </Button>
            </>
          ) : (
            <>
              <Button
                type="button"
                variant="outline"
                data-action="reconcile-back-step"
                disabled={reconcileSubmitting}
                onClick={() => {
                  setReconcileErrors({})
                  setReconcileStep(1)
                }}
                className="min-h-11"
              >
                {copy.reconcileDialog.backStepBtn}
              </Button>
              <Button
                type="button"
                variant="outline"
                data-action="cancel-reconcile-dialog"
                disabled={reconcileSubmitting}
                onClick={() => setReconcileTarget(null)}
                className="min-h-11"
              >
                {copy.reconcileDialog.cancelBtn}
              </Button>
              <Button
                type="button"
                data-action="confirm-reconcile-submit"
                disabled={reconcileSubmitting}
                onClick={() => void handleConfirmReconcileSubmit()}
                className="min-h-11"
              >
                {reconcileSubmitting ? copy.reconcileDialog.submittingBtn : copy.reconcileDialog.confirmSubmitBtn}
              </Button>
            </>
          )
        }
      >
        {reconcileTarget ? (
          <div className="min-w-0 space-y-4">
            <span className="inline-flex rounded-[var(--radius-pill)] bg-brand-soft px-3 py-1 type-caption font-medium text-brand">
              {reconcileStep === 1 ? copy.reconcileDialog.step1Badge : copy.reconcileDialog.step2Badge}
            </span>

            <div className="grid grid-cols-1 gap-2 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5 sm:grid-cols-2">
              <DataRow
                label={copy.reconcileDialog.expectedSummaryLabel}
                value={`${reconcileTarget.quoteNumber} · ${formatExactMinorAmount(reconcileTarget.expectedAmountMinor, reconcileTarget.expectedCurrency)}`}
              />
              <DataRow label={copy.reconcileDialog.voucherFileLabel} value={reconcileTarget.voucherFileName} />
            </div>
            {reconcileTarget.amountDueMinor > reconcileTarget.expectedAmountMinor ? (
              <p data-short-slip="" className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-3 type-caption font-medium text-warn">
                {shortSlipText(reconcileTarget)}
              </p>
            ) : null}

            {reconcileStep === 1 ? (
              <div className="space-y-3.5">
                <div className="space-y-1.5">
                  <label htmlFor={reconcileSerialId} className="block type-body-strong text-ink">
                    {copy.reconcileDialog.serialLabel}
                  </label>
                  <input
                    id={reconcileSerialId}
                    name="bankSerialNumber"
                    type="text"
                    value={bankSerialNumber}
                    aria-invalid={reconcileErrors.bankSerial ? 'true' : 'false'}
                    onChange={(e) => setBankSerialNumber(e.target.value)}
                    className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 font-mono type-body text-ink"
                  />
                  <p className="type-caption text-ink-muted">{copy.reconcileDialog.serialHint}</p>
                  {reconcileErrors.bankSerial ? (
                    <p role="alert" className="type-caption font-medium text-danger">
                      {copy.reconcileDialog.errors[reconcileErrors.bankSerial]}
                    </p>
                  ) : null}
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <label htmlFor={reconcileCurrencyId} className="block type-body-strong text-ink">
                      {copy.reconcileDialog.currencyLabel}
                    </label>
                    <select
                      id={reconcileCurrencyId}
                      name="receivedCurrency"
                      value={receivedCurrency}
                      aria-invalid={reconcileErrors.currency ? 'true' : 'false'}
                      onChange={(e) => setReceivedCurrency(e.target.value)}
                      className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 type-body text-ink"
                    >
                      {SUPPORTED_SETTLEMENT_CURRENCIES.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                    {reconcileErrors.currency ? (
                      <p role="alert" className="type-caption font-medium text-danger">
                        {copy.reconcileDialog.errors[reconcileErrors.currency]}
                      </p>
                    ) : null}
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor={reconcileAmountId} className="block type-body-strong text-ink">
                      {copy.reconcileDialog.amountLabel}
                    </label>
                    <input
                      id={reconcileAmountId}
                      name="receivedAmountMajor"
                      type="text"
                      inputMode="decimal"
                      value={receivedAmountMajor}
                      aria-invalid={reconcileErrors.amount ? 'true' : 'false'}
                      onChange={(e) => setReceivedAmountMajor(e.target.value)}
                      className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 font-mono type-body text-ink"
                    />
                    {reconcileErrors.amount ? (
                      <p role="alert" className="type-caption font-medium text-danger">
                        {copy.reconcileDialog.errors[reconcileErrors.amount]}
                      </p>
                    ) : null}
                  </div>
                </div>

                <div className="rounded-[var(--radius-control)] border border-line bg-surface-muted p-3.5">
                  <label htmlFor={reconcileVoucherCheckId} className="flex min-h-11 cursor-pointer items-start gap-3 py-1">
                    <input
                      id={reconcileVoucherCheckId}
                      name="voucherVerified"
                      type="checkbox"
                      checked={voucherVerified}
                      aria-invalid={reconcileErrors.voucher ? 'true' : 'false'}
                      onChange={(e) => setVoucherVerified(e.target.checked)}
                      className="mt-0.5 size-5 shrink-0 cursor-pointer rounded-[var(--radius-control)] border border-line-strong"
                    />
                    <span className="min-w-0 flex-1 type-body text-ink [overflow-wrap:anywhere]">{copy.reconcileDialog.voucherCheckboxLabel}</span>
                  </label>
                  {reconcileErrors.voucher ? (
                    <p role="alert" className="mt-1 type-caption font-medium text-danger">
                      {copy.reconcileDialog.errors[reconcileErrors.voucher]}
                    </p>
                  ) : null}
                </div>
              </div>
            ) : (
              <div className="space-y-3.5">
                <div className="space-y-1.5 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-3.5 text-warn">
                  <p className="type-body-strong">{copy.reconcileDialog.finalWarningTitle}</p>
                  <p className="type-caption">
                    {reconcileTarget.amountDueMinor > reconcileTarget.expectedAmountMinor
                      ? copy.reconcileDialog.finalWarningPartialBody
                      : copy.reconcileDialog.finalWarningBody}
                  </p>
                </div>

                <div className="grid grid-cols-1 gap-2 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5 sm:grid-cols-2">
                  <DataRow label={copy.reconcileDialog.serialLabel} value={bankSerialNumber.trim().toUpperCase()} />
                  <DataRow label={copy.reconcileDialog.amountLabel} value={`${receivedCurrency} ${receivedAmountMajor}`} />
                </div>

                <div className="rounded-[var(--radius-control)] border border-line bg-surface-muted p-3.5">
                  <label htmlFor={reconcileFinalCheckId} className="flex min-h-11 cursor-pointer items-start gap-3 py-1">
                    <input
                      id={reconcileFinalCheckId}
                      name="finalReconcileConfirm"
                      type="checkbox"
                      checked={finalReconcileConfirm}
                      aria-invalid={reconcileErrors.finalConfirm ? 'true' : 'false'}
                      onChange={(e) => setFinalReconcileConfirm(e.target.checked)}
                      className="mt-0.5 size-5 shrink-0 cursor-pointer rounded-[var(--radius-control)] border border-line-strong"
                    />
                    <span className="min-w-0 flex-1 type-body text-ink [overflow-wrap:anywhere]">{copy.reconcileDialog.finalCheckboxLabel}</span>
                  </label>
                  {reconcileErrors.finalConfirm ? (
                    <p role="alert" className="mt-1 type-caption font-medium text-danger">
                      {copy.reconcileDialog.errors[reconcileErrors.finalConfirm]}
                    </p>
                  ) : null}
                </div>

                {reconcileErrors.slip ? (
                  <p role="alert" className="type-caption font-medium text-danger">
                    {copy.reconcileDialog.errors[reconcileErrors.slip]}
                  </p>
                ) : null}

                {duplicateWarned ? (
                  <label className="flex min-h-11 cursor-pointer items-start gap-3 rounded-[var(--radius-control)] border border-line bg-surface-muted p-3.5">
                    <input
                      type="checkbox"
                      data-slip-duplicate-confirm=""
                      checked={duplicateConfirmed}
                      onChange={(e) => setDuplicateConfirmed(e.target.checked)}
                      className="mt-0.5 size-5 shrink-0 cursor-pointer"
                    />
                    <span className="min-w-0 flex-1 type-body text-ink [overflow-wrap:anywhere]">{copy.reconcileDialog.duplicateConfirm}</span>
                  </label>
                ) : null}
              </div>
            )}
          </div>
        ) : null}
      </RefundPayoutOverlay>

      {/* 弹窗 E：OX03 修改收款银行账户（24h 冷静期告警 + 跳转 OX01 二次验证） */}
      <RefundPayoutOverlay
        id="payout-account-update-dialog"
        open={updateAccountTarget !== null}
        onOpenChange={(open) => {
          if (!open) setUpdateAccountTarget(null)
        }}
        title={copy.updateAccountDialog.title}
        description={copy.updateAccountDialog.description}
        closeLabel={copy.updateAccountDialog.closeLabel}
        viewportMode={viewportMode}
        footer={
          <>
            <Button type="button" variant="outline" onClick={() => setUpdateAccountTarget(null)} className="min-h-11">
              {copy.updateAccountDialog.cancelBtn}
            </Button>
            <Button type="button" data-action="proceed-account-stepup" onClick={handleProceedAccountStepUp} className="min-h-11">
              {copy.updateAccountDialog.proceedStepUpBtn}
            </Button>
          </>
        }
      >
        {updateAccountTarget ? (
          <div className="min-w-0 space-y-4">
            <div className="space-y-1 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-3.5 text-warn">
              <p className="type-body-strong">{copy.updateAccountDialog.cooldownAlertTitle}</p>
              <p className="type-caption">{copy.updateAccountDialog.cooldownAlertBody}</p>
            </div>

            <div className="space-y-1.5">
              <label htmlFor={updateBankNameId} className="block type-body-strong text-ink">
                {copy.updateAccountDialog.bankNameLabel}
              </label>
              <input
                id={updateBankNameId}
                name="bankName"
                type="text"
                value={editBankName}
                aria-invalid={updateAccountErrors.bankName ? 'true' : 'false'}
                onChange={(e) => setEditBankName(e.target.value)}
                className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 type-body text-ink"
              />
              {updateAccountErrors.bankName ? (
                <p role="alert" className="type-caption font-medium text-danger">
                  {copy.updateAccountDialog.errors[updateAccountErrors.bankName]}
                </p>
              ) : null}
            </div>

            <div className="space-y-1.5">
              <label htmlFor={updateHolderId} className="block type-body-strong text-ink">
                {copy.updateAccountDialog.accountHolderLabel}
              </label>
              <input
                id={updateHolderId}
                name="accountHolder"
                type="text"
                value={editAccountHolder}
                aria-invalid={updateAccountErrors.accountHolder ? 'true' : 'false'}
                onChange={(e) => setEditAccountHolder(e.target.value)}
                className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 type-body text-ink"
              />
              {updateAccountErrors.accountHolder ? (
                <p role="alert" className="type-caption font-medium text-danger">
                  {copy.updateAccountDialog.errors[updateAccountErrors.accountHolder]}
                </p>
              ) : null}
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label htmlFor={updateCurrencyId} className="block type-body-strong text-ink">
                  {copy.updateAccountDialog.currencyLabel}
                </label>
                <select
                  id={updateCurrencyId}
                  name="currency"
                  value={editCurrency}
                  onChange={(e) => setEditCurrency(e.target.value)}
                  className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 type-body text-ink"
                >
                  {SUPPORTED_SETTLEMENT_CURRENCIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1.5">
                <label htmlFor={updateLast4Id} className="block type-body-strong text-ink">
                  {copy.updateAccountDialog.accountLast4Label}
                </label>
                <input
                  id={updateLast4Id}
                  name="accountLast4"
                  type="text"
                  inputMode="numeric"
                  maxLength={4}
                  value={editAccountLast4}
                  aria-invalid={updateAccountErrors.accountLast4 ? 'true' : 'false'}
                  onChange={(e) => setEditAccountLast4(e.target.value)}
                  className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 font-mono type-body text-ink"
                />
                {updateAccountErrors.accountLast4 ? (
                  <p role="alert" className="type-caption font-medium text-danger">
                    {copy.updateAccountDialog.errors[updateAccountErrors.accountLast4]}
                  </p>
                ) : null}
              </div>
            </div>

            <div className="rounded-[var(--radius-control)] border border-line bg-surface-muted p-3.5">
              <label htmlFor={updateAckId} className="flex min-h-11 cursor-pointer items-start gap-3 py-1">
                <input
                  id={updateAckId}
                  name="acknowledgeCooldown"
                  type="checkbox"
                  checked={acknowledgeCooldown}
                  aria-invalid={updateAccountErrors.ack ? 'true' : 'false'}
                  onChange={(e) => setAcknowledgeCooldown(e.target.checked)}
                  className="mt-0.5 size-5 shrink-0 cursor-pointer rounded-[var(--radius-control)] border border-line-strong"
                />
                <span className="min-w-0 flex-1 type-body text-ink [overflow-wrap:anywhere]">{copy.updateAccountDialog.ackCheckboxLabel}</span>
              </label>
              {updateAccountErrors.ack ? (
                <p role="alert" className="mt-1 type-caption font-medium text-danger">
                  {copy.updateAccountDialog.errors[updateAccountErrors.ack]}
                </p>
              ) : null}
            </div>
          </div>
        ) : null}
      </RefundPayoutOverlay>

      {/* 弹窗 F：OT05 发起收款/提现结算请求（24 小时冷静期强拦截门禁） */}
      <RefundPayoutOverlay
        id="create-payment-payout-dialog"
        open={createRequestOpen}
        onOpenChange={(open) => {
          if (!open && !createRequestSubmitting) setCreateRequestOpen(false)
        }}
        title={copy.createRequestDialog.title}
        description={copy.createRequestDialog.description}
        closeLabel={copy.createRequestDialog.closeLabel}
        preventDismiss={createRequestSubmitting}
        viewportMode={viewportMode}
        footer={
          <>
            <Button type="button" variant="outline" disabled={createRequestSubmitting} onClick={() => setCreateRequestOpen(false)} className="min-h-11">
              {copy.createRequestDialog.cancelBtn}
            </Button>
            <Button
              type="button"
              data-action="submit-payout-request"
              disabled={createRequestSubmitting}
              onClick={() => void handleSubmitPayoutRequest()}
              className="min-h-11"
            >
              {createRequestSubmitting ? copy.createRequestDialog.submittingBtn : copy.createRequestDialog.submitBtn}
            </Button>
          </>
        }
      >
        <div className="min-w-0 space-y-4">
          <div className="space-y-1.5">
            <label htmlFor={createAccountSelectId} className="block type-body-strong text-ink">
              {copy.createRequestDialog.accountLabel}
            </label>
            <select
              id={createAccountSelectId}
              name="payoutAccountRef"
              value={selectedAccountRef}
              aria-invalid={selectedAccountCooldown?.isLocked || createRequestErrors.account ? 'true' : 'false'}
              onChange={(e) => {
                setSelectedAccountRef(e.target.value)
                setCreateRequestErrors((prev) => ({ ...prev, account: undefined }))
              }}
              className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 type-body text-ink"
            >
              {snapshot.payoutAccounts.map((acc) => {
                const cd = evaluatePayoutAccountCooldown(acc, effectiveNowMs)
                return (
                  <option key={acc.shortRef} value={acc.shortRef}>
                    {acc.bankName} ({acc.currency} **** {acc.accountLast4}) -{' '}
                    {cd.isLocked ? copy.payoutAccounts.lockedBadge : copy.payoutAccounts.unlockedBadge}
                  </option>
                )
              })}
            </select>
          </div>

          {selectedAccountCooldown?.isLocked ? (
            <div
              data-cooldown-guard="locked"
              role="alert"
              className="space-y-1.5 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3.5 text-danger"
            >
              <p className="type-body-strong">{copy.createRequestDialog.cooldownBlockedTitle}</p>
              <p className="type-caption">{copy.createRequestDialog.cooldownBlockedBody}</p>
              <p className="type-caption font-semibold">
                {formatCooldownRemainingText(copy.payoutAccounts.cooldownRemainingTemplate, selectedAccountCooldown)}
              </p>
            </div>
          ) : null}

          {createRequestErrors.account && !selectedAccountCooldown?.isLocked ? (
            <p role="alert" className="type-caption font-medium text-danger">
              {copy.createRequestDialog.errors[createRequestErrors.account]}
            </p>
          ) : null}

          <div className="space-y-1.5">
            <label htmlFor={createQuoteRefId} className="block type-body-strong text-ink">
              {copy.createRequestDialog.quoteRefLabel}
            </label>
            <input
              id={createQuoteRefId}
              name="quoteRef"
              type="text"
              placeholder={copy.createRequestDialog.quoteRefPlaceholder}
              value={quoteRefInput}
              aria-invalid={createRequestErrors.quoteRef ? 'true' : 'false'}
              onChange={(e) => setQuoteRefInput(e.target.value)}
              className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 type-body text-ink"
            />
            {createRequestErrors.quoteRef ? (
              <p role="alert" className="type-caption font-medium text-danger">
                {copy.createRequestDialog.errors[createRequestErrors.quoteRef]}
              </p>
            ) : null}
          </div>

          <div className="space-y-1.5">
            <label htmlFor={createAmountId} className="block type-body-strong text-ink">
              {copy.createRequestDialog.amountLabel} ({selectedPayoutAccount?.currency ?? 'USD'})
            </label>
            <input
              id={createAmountId}
              name="requestAmountMajor"
              type="text"
              inputMode="decimal"
              value={requestAmountMajor}
              aria-invalid={createRequestErrors.amount ? 'true' : 'false'}
              onChange={(e) => setRequestAmountMajor(e.target.value)}
              className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 font-mono type-body text-ink"
            />
            {createRequestErrors.amount ? (
              <p role="alert" className="type-caption font-medium text-danger">
                {copy.createRequestDialog.errors[createRequestErrors.amount]}
              </p>
            ) : null}
          </div>

          {createRequestErrors.submit ? (
            <p role="alert" className="type-caption font-medium text-danger">
              {copy.createRequestDialog.errors[createRequestErrors.submit]}
            </p>
          ) : null}
        </div>
      </RefundPayoutOverlay>
    </div>
  )
}

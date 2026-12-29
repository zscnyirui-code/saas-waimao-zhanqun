'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { type FormEvent, useCallback, useEffect, useId, useRef, useState } from 'react'
import { Icon } from '@/components/icons'
import { ReaderTime } from '@/components/local-time'
import { Button } from '@/components/ui/button'
import { DataRow } from '@/components/ui/data-row'
import { OneTimeCodeInput } from '@/components/ui/one-time-code-input'
import { SkeletonCard, SkeletonLine, SkeletonTable } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import {
  clampBigIntUpper,
  countLedgerTransactionsByFilter,
  deriveRefundTimelineSteps,
  filterLedgerTransactions,
  formatExactMinorAmount,
  formatMinorToPlainMajor,
  formatUtcTimestamp,
  LEDGER_MATCH_FILTERS,
  type LedgerMatchFilter,
  type LedgerTransactionInput,
  type NormalizedLedgerTransaction,
  type NormalizedReconciliationSnapshot,
  type NormalizedRefundRecord,
  normalizeReconciliationSnapshot,
  normalizeRefundRecord,
  type PendingSlipVoucherInput,
  REFUND_REASON_CODES,
  type ReconciliationSnapshotInput,
  type RefundReasonCode,
  type RefundRecordInput,
  type RefundValidationErrorCode,
  redactRawUuids,
  type SlipMatchValidationErrorCode,
  toShortReconRef,
  validateOx01TotpCode,
  validateRefundDraft,
  validateSlipMatchDraft,
} from './reconciliation-model'
import { ReconciliationOverlay } from './reconciliation-overlay'

export interface ReconciliationWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly autoFetch?: boolean
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly initialSnapshot?: ReconciliationSnapshotInput
  readonly verifyTotpCode?: (totpCode: string) => boolean | Promise<boolean>
}

type WorkbenchLoadState = 'loading' | 'ready' | 'error' | 'unconnected' | 'forbidden'

interface CompletedSlipMatchReceipt {
  readonly receiptShortRef: string
  readonly txnShortRef: string
  readonly voucherSerial: string
  readonly voucherFileName: string
  readonly matchedAmountDisplay: string
  readonly matchedAtDisplay: string
}

interface PendingValidatedRefundIntent {
  readonly transaction: NormalizedLedgerTransaction
  readonly paymentRequestId: string
  readonly paymentShortRef: string
  readonly refundMinor: bigint
  readonly remainingMinor: bigint
  readonly reason: RefundReasonCode
  readonly cleanNote: string
}

function pickDefaultRefundTxnId(transactions: readonly NormalizedLedgerTransaction[]): string | null {
  const onlineRefundable = transactions.find((tx) => tx.channelSource === 'PSP_ONLINE' && tx.paymentRequestId !== null && tx.refundableMinor > 0n)
  if (onlineRefundable) return onlineRefundable.rawId

  const onlineAny = transactions.find((tx) => tx.channelSource === 'PSP_ONLINE' && tx.paymentRequestId !== null)
  if (onlineAny) return onlineAny.rawId

  const withPaymentReq =
    transactions.find((tx) => tx.paymentRequestId !== null && !tx.awaitingPayment) ?? transactions.find((tx) => tx.paymentRequestId !== null)
  if (withPaymentReq) return withPaymentReq.rawId

  return transactions[0]?.rawId ?? null
}

function mergeRefundRecords(existing: readonly NormalizedRefundRecord[], incoming: readonly NormalizedRefundRecord[]): readonly NormalizedRefundRecord[] {
  const byId = new Map<string, NormalizedRefundRecord>()
  for (const item of incoming) {
    byId.set(item.rawId, item)
  }
  for (const item of existing) {
    if (!byId.has(item.rawId)) {
      byId.set(item.rawId, item)
    }
  }
  return Array.from(byId.values())
}

export function ReconciliationWorkbench({ locale, autoFetch, viewportMode = 'auto', initialSnapshot, verifyTotpCode }: ReconciliationWorkbenchProps) {
  const copy = locale === 'en' ? enMessages : zhMessages
  const shouldAutoFetch = autoFetch ?? initialSnapshot === undefined
  const baseId = useId()

  const [loadState, setLoadState] = useState<WorkbenchLoadState>(() => (shouldAutoFetch && !initialSnapshot ? 'loading' : 'ready'))
  const [snapshot, setSnapshot] = useState<NormalizedReconciliationSnapshot>(() => normalizeReconciliationSnapshot(initialSnapshot))
  const [activeFilter, setActiveFilter] = useState<LedgerMatchFilter>('ALL')

  // RD13 / RD15 水单核销交互状态
  const [matchDialogOpen, setMatchDialogOpen] = useState(false)
  const [matchTargetRawId, setMatchTargetRawId] = useState<string | null>(null)
  const [selectedCandidateSlipId, setSelectedCandidateSlipId] = useState('')
  const [voucherFileNameInput, setVoucherFileNameInput] = useState('')
  const [voucherSerialInput, setVoucherSerialInput] = useState('')
  const [matchNoteInput, setMatchNoteInput] = useState('')
  const [matchErrorCode, setMatchErrorCode] = useState<
    SlipMatchValidationErrorCode | 'SUBMIT_FAILED' | 'PARTIAL_SLIP' | 'SERIAL_RECORDED' | 'OVER_DUE' | 'POSSIBLE_DUPLICATE' | null
  >(null)
  const [duplicateWarned, setDuplicateWarned] = useState(false)
  const [duplicateConfirmed, setDuplicateConfirmed] = useState(false)
  const [matchSubmitting, setMatchSubmitting] = useState(false)
  const [matchReceipt, setMatchReceipt] = useState<CompletedSlipMatchReceipt | null>(null)

  // RD27 / RD28 / RD43 / RD44 退款与二次验证交互状态
  const [selectedRefundTxnRawId, setSelectedRefundTxnRawId] = useState<string | null>(() =>
    pickDefaultRefundTxnId(normalizeReconciliationSnapshot(initialSnapshot).transactions),
  )
  const [refundAmountInput, setRefundAmountInput] = useState('')
  const [amountTouched, setAmountTouched] = useState(false)
  const [refundReasonInput, setRefundReasonInput] = useState<RefundReasonCode>('ORDER_CANCELLED')
  const [refundNoteInput, setRefundNoteInput] = useState('')
  const [refundSubmitError, setRefundSubmitError] = useState(false)
  const [timelineLoading, setTimelineLoading] = useState(false)

  const [ox01DialogOpen, setOx01DialogOpen] = useState(false)
  const [pendingRefundIntent, setPendingRefundIntent] = useState<PendingValidatedRefundIntent | null>(null)
  const [totpCodeInput, setTotpCodeInput] = useState('')
  const [ox01Failed, setOx01Failed] = useState(false)
  const [refundSubmitting, setRefundSubmitting] = useState(false)

  const refundInputRef = useRef<HTMLInputElement>(null)
  // The dialog body scrolls: bring a refusal into view, it is rendered above the fields the user was in.
  const revealMatchError = useCallback((node: HTMLDivElement | null) => node?.scrollIntoView({ block: 'nearest' }), [])
  const loadedTimelinePaymentIdsRef = useRef<Set<string>>(new Set())

  const prevInitialSnapshotRef = useRef<ReconciliationSnapshotInput | undefined>(initialSnapshot)
  if (prevInitialSnapshotRef.current !== initialSnapshot && initialSnapshot !== undefined) {
    prevInitialSnapshotRef.current = initialSnapshot
    const normalized = normalizeReconciliationSnapshot(initialSnapshot)
    setSnapshot(normalized)
    setActiveFilter('ALL')
    setSelectedRefundTxnRawId(pickDefaultRefundTxnId(normalized.transactions))
    setRefundAmountInput('')
    setAmountTouched(false)
    setRefundReasonInput('ORDER_CANCELLED')
    setRefundNoteInput('')
    setRefundSubmitError(false)
    setMatchReceipt(null)
    setMatchDialogOpen(false)
    setOx01DialogOpen(false)
    setPendingRefundIntent(null)
    loadedTimelinePaymentIdsRef.current.clear()
    if (loadState !== 'ready') {
      setLoadState('ready')
    }
  }

  const loadRefundTimelineForPayment = useCallback(async (paymentRequestId: string) => {
    if (!paymentRequestId || loadedTimelinePaymentIdsRef.current.has(paymentRequestId)) {
      return
    }
    loadedTimelinePaymentIdsRef.current.add(paymentRequestId)
    setTimelineLoading(true)
    try {
      const res = await fetch(`/api/payment-requests/${encodeURIComponent(paymentRequestId)}/refunds`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
      })
      if (!res.ok) {
        return
      }
      const body = (await res.json()) as {
        refunds?: readonly RefundRecordInput[]
        items?: readonly RefundRecordInput[]
      }
      const rawList = body.refunds ?? body.items ?? []
      if (rawList.length > 0) {
        const normalizedIncoming = rawList.map((item) => normalizeRefundRecord(item))
        setSnapshot((prev) => ({
          ...prev,
          refunds: mergeRefundRecords(prev.refunds, normalizedIncoming),
        }))
      }
    } catch {
      // 保持已有退款记录展示，不因附加时间线刷新中断主表操作
    } finally {
      setTimelineLoading(false)
    }
  }, [])

  const loadLedgerTransactions = useCallback(async () => {
    setLoadState('loading')
    try {
      const res = await fetch('/api/merchant/ledger/transactions', {
        method: 'GET',
        headers: { Accept: 'application/json' },
      })
      if (res.status === 403) {
        setLoadState('forbidden')
        return
      }
      if (res.status === 404 || res.status === 501 || res.status === 503) {
        setLoadState('unconnected')
        return
      }
      if (!res.ok) {
        setLoadState('error')
        return
      }
      const body = (await res.json()) as {
        pspConnected?: boolean
        pspProviderName?: string | null
        actorRole?: ReconciliationSnapshotInput['actorRole']
        canInitiateRefund?: boolean
        transactions?: readonly LedgerTransactionInput[]
        items?: readonly LedgerTransactionInput[]
        pendingSlips?: readonly PendingSlipVoucherInput[]
        refunds?: readonly RefundRecordInput[]
        bankReturns?: ReconciliationSnapshotInput['bankReturns']
      }
      const normalized = normalizeReconciliationSnapshot({
        pspConnected: body.pspConnected ?? true,
        pspProviderName: body.pspProviderName,
        actorRole: body.actorRole ?? 'FINANCE',
        canInitiateRefund: body.canInitiateRefund,
        transactions: body.transactions ?? body.items ?? [],
        pendingSlips: body.pendingSlips ?? [],
        refunds: body.refunds ?? [],
        bankReturns: body.bankReturns ?? [],
      })
      const defaultTxnId = pickDefaultRefundTxnId(normalized.transactions)
      const defaultTxn = normalized.transactions.find((t) => t.rawId === defaultTxnId) ?? null
      setSnapshot(normalized)
      setSelectedRefundTxnRawId(defaultTxnId)
      setLoadState('ready')
      if (defaultTxn?.paymentRequestId) {
        void loadRefundTimelineForPayment(defaultTxn.paymentRequestId)
      }
    } catch {
      setLoadState('error')
    }
  }, [loadRefundTimelineForPayment])

  useEffect(() => {
    if (shouldAutoFetch && initialSnapshot === undefined) {
      void loadLedgerTransactions()
    }
  }, [shouldAutoFetch, initialSnapshot, loadLedgerTransactions])

  // D40 状态 1：加载骨架屏
  if (loadState === 'loading') {
    return (
      <section
        data-recon-state="loading"
        aria-busy="true"
        aria-label={copy.states.loadingTitle}
        className="min-w-0 space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <progress aria-label={copy.states.loadingTitle} className="sr-only" />
        <p role="status" className="sr-only">
          {copy.states.loadingTitle}
        </p>
        <div className="space-y-2">
          <SkeletonLine className="h-6 w-56 max-w-full motion-reduce:animate-none" />
          <SkeletonLine className="h-4 w-80 max-w-full motion-reduce:animate-none" />
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <SkeletonCard lines={2} label={copy.states.loadingTitle} className="min-w-0 motion-reduce:animate-none" />
          <SkeletonCard lines={2} label={copy.states.loadingTitle} className="min-w-0 motion-reduce:animate-none" />
          <SkeletonCard lines={2} label={copy.states.loadingTitle} className="min-w-0 motion-reduce:animate-none" />
        </div>
        <SkeletonTable rows={4} columns={5} label={copy.states.loadingDescription} className="min-w-0 motion-reduce:animate-none" />
      </section>
    )
  }

  // D40 状态 2：403 无权限诚实态
  if (loadState === 'forbidden') {
    return (
      <section
        data-recon-state="forbidden"
        role="alert"
        className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-warn/30 bg-surface p-6 shadow-[var(--shadow-card)]"
      >
        <span className="inline-flex rounded-[var(--radius-pill)] bg-warn-soft px-3 py-1 type-caption font-semibold text-warn">
          {copy.states.forbiddenBadge}
        </span>
        <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">{copy.states.forbiddenTitle}</h2>
        <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.states.forbiddenDescription}</p>
      </section>
    )
  }

  // D40 状态 3：404 / 501 后端接口未接入诚实态（绝不伪装成空表）
  if (loadState === 'unconnected') {
    return (
      <section
        data-recon-state="unconnected"
        data-backend-status="unconnected"
        role="status"
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-warn/30 bg-surface p-6 shadow-[var(--shadow-card)]"
      >
        <div className="space-y-2">
          <span className="inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] bg-warn-soft px-3 py-1 type-caption font-semibold text-warn">
            <Icon name="clock" size={14} />
            {copy.states.unconnectedBadge}
          </span>
          <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">{copy.states.unconnectedTitle}</h2>
          <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.states.unconnectedDescription}</p>
        </div>
        <div className="flex flex-wrap items-center gap-3 pt-1">
          <Button type="button" variant="outline" data-action="retry-load" onClick={() => void loadLedgerTransactions()} className="min-h-11">
            {copy.states.retryLoad}
          </Button>
          <Button asChild variant="outline" className="min-h-11">
            <Link href="/settings/payments" className="min-h-11">
              {copy.pspBanner.configurePspBtn}
            </Link>
          </Button>
        </div>
      </section>
    )
  }

  // D40 状态 4：500 / 网络异常可重试态
  if (loadState === 'error') {
    return (
      <section
        data-recon-state="error"
        role="alert"
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-danger/30 bg-surface p-6 shadow-[var(--shadow-card)]"
      >
        <div className="space-y-1.5">
          <span className="inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] bg-danger-soft px-3 py-1 type-caption font-semibold text-danger">
            <Icon name="alertTriangle" size={14} />
            {copy.states.errorBadge}
          </span>
          <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">{copy.states.errorTitle}</h2>
          <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.states.errorDescription}</p>
        </div>
        <div>
          <Button type="button" data-action="retry-load" onClick={() => void loadLedgerTransactions()} className="ui-press-primary min-h-11">
            {copy.states.retryLoad}
          </Button>
        </div>
      </section>
    )
  }

  const filterCounts = countLedgerTransactionsByFilter(snapshot.transactions)
  const filteredTransactions = filterLedgerTransactions(snapshot.transactions, activeFilter)

  const matchTargetTxn = snapshot.transactions.find((tx) => tx.rawId === matchTargetRawId) ?? null
  const selectedRefundTxn =
    snapshot.transactions.find((tx) => tx.rawId === selectedRefundTxnRawId) ??
    snapshot.transactions.find((tx) => tx.rawId === pickDefaultRefundTxnId(snapshot.transactions)) ??
    null

  const refundValidation = validateRefundDraft({
    pspConnected: snapshot.pspConnected,
    actorRole: snapshot.actorRole,
    canInitiateRefund: snapshot.authorizedForRefund,
    transaction: selectedRefundTxn,
    amountMajor: refundAmountInput,
    reason: refundReasonInput,
    note: refundNoteInput,
  })

  const isAmountErrorCode = (code: RefundValidationErrorCode): boolean =>
    code === 'AMOUNT_EMPTY' ||
    code === 'AMOUNT_INVALID_FORMAT' ||
    code === 'AMOUNT_NON_POSITIVE' ||
    code === 'AMOUNT_OUT_OF_RANGE' ||
    code === 'AMOUNT_EXCEEDS_REFUNDABLE'

  const activeAmountErrorCode: RefundValidationErrorCode | null =
    !refundValidation.ok &&
    isAmountErrorCode(refundValidation.code) &&
    (refundAmountInput.trim().length > 0 || (amountTouched && refundValidation.code === 'AMOUNT_EMPTY'))
      ? refundValidation.code
      : null

  const formattedMaxCap = selectedRefundTxn ? formatExactMinorAmount(selectedRefundTxn.refundableMinor, selectedRefundTxn.currency) : 'USD 0.00'
  const activeAmountErrorMessage = activeAmountErrorCode ? copy.refundPanel.errors[activeAmountErrorCode].replace('{maxAmount}', formattedMaxCap) : null

  const activePaymentRefunds = selectedRefundTxn?.paymentRequestId
    ? snapshot.refunds.filter((rfd) => rfd.paymentRequestId === selectedRefundTxn.paymentRequestId)
    : snapshot.refunds

  const b007BannerId = `${baseId}-b007-banner`
  const roleGateId = `${baseId}-role-gate`
  const ledgerHeadingId = `${baseId}-ledger-heading`
  const refundHeadingId = `${baseId}-refund-heading`
  const refundFormHeadingId = `${baseId}-refund-form-heading`
  const refundAmountId = `${baseId}-refund-amount`
  const refundAmountHintId = `${baseId}-refund-amount-hint`
  const refundAmountErrorId = `${baseId}-refund-amount-error`
  const refundReasonId = `${baseId}-refund-reason`
  const refundNoteId = `${baseId}-refund-note`

  const matchCandidateSelectId = `${baseId}-match-candidate`
  const matchVoucherFileId = `${baseId}-match-voucher-file`
  const matchVoucherFileHintId = `${baseId}-match-voucher-file-hint`
  const matchVoucherSerialId = `${baseId}-match-voucher-serial`
  const matchVoucherSerialHintId = `${baseId}-match-voucher-serial-hint`
  const matchNoteId = `${baseId}-match-note`
  const matchErrorAlertId = `${baseId}-match-error`

  const ox01InputId = `${baseId}-ox01-totp`
  const ox01HintId = `${baseId}-ox01-hint`
  const ox01ErrorId = `${baseId}-ox01-error`

  const handleOpenMatchDialog = (tx: NormalizedLedgerTransaction) => {
    if (tx.matchStatus !== 'UNMATCHED' || !tx.manualMatchAllowed) return
    setMatchTargetRawId(tx.rawId)
    setDuplicateWarned(false)
    setDuplicateConfirmed(false)
    setSelectedCandidateSlipId('')
    setVoucherFileNameInput('')
    setVoucherSerialInput('')
    setMatchNoteInput('')
    setMatchErrorCode(null)
    setMatchDialogOpen(true)
  }

  const handleCandidateSlipChange = (slipRawId: string) => {
    setDuplicateWarned(false)
    setDuplicateConfirmed(false)
    setSelectedCandidateSlipId(slipRawId)
    setMatchErrorCode(null)
    if (!slipRawId) return
    const slip = snapshot.pendingSlips.find((item) => item.rawId === slipRawId)
    if (slip) {
      setVoucherSerialInput(slip.voucherSerial)
      setVoucherFileNameInput(slip.voucherFileName)
    }
  }

  const handleSubmitSlipMatch = async (event?: FormEvent<HTMLFormElement>) => {
    event?.preventDefault()
    if (matchSubmitting) return

    const check = validateSlipMatchDraft({
      transaction: matchTargetTxn,
      voucherSerial: voucherSerialInput,
      voucherFileName: voucherFileNameInput,
    })
    if (!check.ok || !matchTargetTxn) {
      setMatchErrorCode(check.ok ? 'TRANSACTION_REQUIRED' : check.code)
      return
    }

    setMatchErrorCode(null)
    setMatchSubmitting(true)
    try {
      const res = await fetch('/api/merchant/ledger/matches', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          transactionId: matchTargetTxn.rawId,
          paymentRequestId: matchTargetTxn.paymentRequestId,
          slipId: selectedCandidateSlipId || null,
          voucherSerial: check.cleanSerial,
          voucherFileName: check.cleanFileName,
          note: redactRawUuids(matchNoteInput.trim().slice(0, 240), 'REF'),
          ...(duplicateConfirmed ? { confirmDuplicate: true } : {}),
        }),
      })
      if (!res.ok) {
        const refusal = (await res.json().catch(() => null)) as { reason?: string } | null
        if (refusal?.reason === 'possible_duplicate') setDuplicateWarned(true)
        const codes = {
          slip_partial: 'PARTIAL_SLIP',
          serial_recorded: 'SERIAL_RECORDED',
          over_due: 'OVER_DUE',
          possible_duplicate: 'POSSIBLE_DUPLICATE',
        } as const
        setMatchErrorCode(codes[refusal?.reason as keyof typeof codes] ?? 'SUBMIT_FAILED')
        return
      }
      const body = (await res.json()) as {
        matchId?: string
        id?: string
        matchedAtIso?: string
      }
      const rawMatchId = String(body.matchId ?? body.id ?? `${matchTargetTxn.rawId}:${check.cleanSerial}`)
      const receiptShortRef = toShortReconRef(rawMatchId, 'MCH')
      const matchedAtDisplay = formatUtcTimestamp(body.matchedAtIso ?? new Date().toISOString())

      setSnapshot((prev) => ({
        ...prev,
        transactions: prev.transactions.map((tx) =>
          tx.rawId === matchTargetTxn.rawId
            ? {
                ...tx,
                matchStatus: 'MATCHED',
                manualMatchAllowed: false,
                matchedReceiptShortRef: receiptShortRef,
                matchedVoucherSerial: check.cleanSerial,
              }
            : tx,
        ),
        pendingSlips: selectedCandidateSlipId ? prev.pendingSlips.filter((s) => s.rawId !== selectedCandidateSlipId) : prev.pendingSlips,
      }))

      setMatchReceipt({
        receiptShortRef,
        txnShortRef: matchTargetTxn.shortRef,
        voucherSerial: check.cleanSerial,
        voucherFileName: check.cleanFileName,
        matchedAmountDisplay: formatExactMinorAmount(matchTargetTxn.amountMinor, matchTargetTxn.currency),
        matchedAtDisplay,
      })
      setMatchDialogOpen(false)
    } catch {
      setMatchErrorCode('SUBMIT_FAILED')
    } finally {
      setMatchSubmitting(false)
    }
  }

  const handleSelectRefundTarget = (tx: NormalizedLedgerTransaction) => {
    setSelectedRefundTxnRawId(tx.rawId)
    setRefundAmountInput('')
    setAmountTouched(false)
    setRefundSubmitError(false)
    if (tx.paymentRequestId) {
      void loadRefundTimelineForPayment(tx.paymentRequestId)
    }
    refundInputRef.current?.focus()
  }

  const handleOpenRefundStepUp = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setAmountTouched(true)
    setRefundSubmitError(false)

    if (!refundValidation.ok || !selectedRefundTxn?.paymentRequestId || !selectedRefundTxn.paymentShortRef) {
      return
    }

    setPendingRefundIntent({
      transaction: selectedRefundTxn,
      paymentRequestId: selectedRefundTxn.paymentRequestId,
      paymentShortRef: selectedRefundTxn.paymentShortRef,
      refundMinor: refundValidation.refundMinor,
      remainingMinor: refundValidation.remainingMinor,
      reason: refundValidation.reason,
      cleanNote: refundValidation.cleanNote,
    })
    setTotpCodeInput('')
    setOx01Failed(false)
    setOx01DialogOpen(true)
  }

  const handleConfirmOx01Refund = async () => {
    if (refundSubmitting || !pendingRefundIntent) return

    const totpCheck = validateOx01TotpCode(totpCodeInput)
    if (!totpCheck.ok) {
      setOx01Failed(true)
      return
    }

    if (verifyTotpCode) {
      const passed = await verifyTotpCode(totpCheck.code)
      if (!passed) {
        setOx01Failed(true)
        return
      }
    }

    setRefundSubmitting(true)
    setOx01Failed(false)
    setRefundSubmitError(false)
    try {
      const res = await fetch(`/api/payment-requests/${encodeURIComponent(pendingRefundIntent.paymentRequestId)}/refunds`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-Step-Up-Code': totpCheck.code,
        },
        body: JSON.stringify({
          transactionId: pendingRefundIntent.transaction.rawId,
          amountMinor: pendingRefundIntent.refundMinor.toString(),
          currency: pendingRefundIntent.transaction.currency,
          reason: pendingRefundIntent.reason,
          note: pendingRefundIntent.cleanNote,
        }),
      })

      if (res.status === 401 || res.status === 403) {
        setOx01Failed(true)
        return
      }
      if (!res.ok) {
        setRefundSubmitError(true)
        setOx01DialogOpen(false)
        return
      }

      const body = (await res.json()) as { refund?: Partial<RefundRecordInput> } & Partial<RefundRecordInput>
      const rawRefund = body.refund ?? body
      const nowIso = new Date().toISOString()
      const createdRecord = normalizeRefundRecord({
        id: String(rawRefund.id ?? `${pendingRefundIntent.paymentRequestId}:${nowIso}`),
        paymentRequestId: pendingRefundIntent.paymentRequestId,
        currency: String(rawRefund.currency ?? pendingRefundIntent.transaction.currency),
        amountMinor: rawRefund.amountMinor ?? pendingRefundIntent.refundMinor,
        reason: rawRefund.reason ?? pendingRefundIntent.reason,
        status: rawRefund.status ?? 'PSP_PROCESSING',
        providerRef: rawRefund.providerRef ?? null,
        submittedAtIso: rawRefund.submittedAtIso ?? nowIso,
        processingAtIso: rawRefund.processingAtIso ?? nowIso,
        completedAtIso: rawRefund.completedAtIso ?? null,
        failureReason: rawRefund.failureReason ?? null,
      })

      setSnapshot((prev) => ({
        ...prev,
        transactions: prev.transactions.map((tx) => {
          if (tx.rawId !== pendingRefundIntent.transaction.rawId) return tx
          const nextRefunded = tx.refundedMinor + pendingRefundIntent.refundMinor
          const clampedRefunded = clampBigIntUpper(nextRefunded, tx.amountMinor)
          return {
            ...tx,
            refundedMinor: clampedRefunded,
            refundableMinor: tx.amountMinor > clampedRefunded ? tx.amountMinor - clampedRefunded : 0n,
          }
        }),
        refunds: mergeRefundRecords(prev.refunds, [createdRecord]),
      }))

      setRefundAmountInput('')
      setAmountTouched(false)
      setRefundNoteInput('')
      setOx01DialogOpen(false)
      setPendingRefundIntent(null)
    } catch {
      setRefundSubmitError(true)
      setOx01DialogOpen(false)
    } finally {
      setRefundSubmitting(false)
    }
  }

  const renderMatchStatusBadge = (status: NormalizedLedgerTransaction['matchStatus']) => {
    const toneClass =
      status === 'MATCHED'
        ? 'bg-ok-soft text-ok border-ok/30'
        : status === 'AUTO_LOCKED'
          ? 'bg-info-soft text-info border-info/30'
          : 'bg-warn-soft text-warn border-warn/30'
    return (
      <span className={cn('inline-flex items-center gap-1 rounded-[var(--radius-pill)] border px-2.5 py-0.5 type-caption font-semibold', toneClass)}>
        {copy.ledger.statuses[status]}
      </span>
    )
  }

  const resolveRowRefundButtonState = (tx: NormalizedLedgerTransaction) => {
    if (!snapshot.pspConnected) {
      return {
        disabled: true,
        label: copy.ledger.actions.pspUnconnectedBtn,
        describedBy: b007BannerId,
      }
    }
    if (!snapshot.authorizedForRefund) {
      return {
        disabled: true,
        label: copy.ledger.actions.roleRestrictedBtn,
        describedBy: roleGateId,
      }
    }
    if (tx.channelSource !== 'PSP_ONLINE' || !tx.paymentRequestId) {
      return {
        disabled: true,
        label: copy.ledger.actions.offlineNoOnlineRefundBtn,
        describedBy: undefined,
      }
    }
    if (tx.awaitingPayment) {
      return { disabled: true, label: copy.ledger.awaitingPayment, describedBy: undefined }
    }
    if (tx.refundableMinor <= 0n) {
      return {
        disabled: true,
        label: copy.ledger.actions.refundableExhaustedBtn,
        describedBy: undefined,
      }
    }
    const isSelected = selectedRefundTxn?.rawId === tx.rawId
    return {
      disabled: false,
      label: isSelected ? copy.ledger.actions.selectedRefundBtn : copy.ledger.actions.selectRefundBtn,
      describedBy: undefined,
    }
  }

  // A received bank transfer is returned from the merchant's own bank; the payment page records it.
  const renderBankReturnLink = (tx: NormalizedLedgerTransaction, className?: string) =>
    snapshot.authorizedForRefund && tx.channelSource === 'OFFLINE_WIRE' && tx.paymentRequestId && !tx.awaitingPayment && tx.refundableMinor > 0n ? (
      <Button asChild variant="outline" className={cn('min-h-11', className)}>
        <Link href={`/quotes/payments/${tx.paymentRequestId}`} data-action="record-bank-return">
          {copy.bankReturns.recordLink}
        </Link>
      </Button>
    ) : null

  const showDesktopTable = viewportMode !== 'mobile'
  const showMobileCards = viewportMode !== 'desktop'

  return (
    <div data-recon-state="ready" className="min-w-0 space-y-6">
      {/* 顶部诚实连接状态与财务角色权限横幅（B-007 & RBAC） */}
      <section
        id={b007BannerId}
        data-section="psp-connection-banner"
        data-b007-state={snapshot.pspConnected ? 'connected' : 'unconnected'}
        className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] border px-3 py-1 type-caption font-semibold',
                  snapshot.pspConnected ? 'border-ok/30 bg-ok-soft text-ok' : 'border-warn/30 bg-warn-soft text-warn',
                )}
              >
                <Icon name={snapshot.pspConnected ? 'check' : 'alertTriangle'} size={14} />
                {snapshot.pspConnected ? copy.pspBanner.connectedBadge : copy.pspBanner.unconnectedBadge}
              </span>
              <span className="rounded-[var(--radius-pill)] border border-line bg-canvas px-3 py-1 type-caption text-ink-muted">
                {copy.pspBanner.providerLabel}: {snapshot.pspConnected ? snapshot.pspProviderDisplay : copy.pspBanner.providerOfflineOnly}
              </span>
              <span className="rounded-[var(--radius-pill)] border border-line bg-canvas px-3 py-1 type-caption text-ink-muted">
                {copy.pspBanner.roleBadgeLabel}: {copy.pspBanner.roles[snapshot.actorRole]}
              </span>
            </div>
            <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">
              {snapshot.pspConnected ? copy.pspBanner.connectedTitle : copy.pspBanner.unconnectedTitle}
            </h2>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">
              {snapshot.pspConnected ? copy.pspBanner.connectedDescription : copy.pspBanner.unconnectedDescription}
            </p>
          </div>

          {!snapshot.pspConnected ? (
            <Button asChild variant="outline" className="min-h-11 shrink-0">
              <Link href="/settings/payments" className="min-h-11">
                {copy.pspBanner.configurePspBtn}
              </Link>
            </Button>
          ) : null}
        </div>

        {!snapshot.authorizedForRefund ? (
          <div
            id={roleGateId}
            data-role-gate="blocked"
            role="status"
            className="space-y-1 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-3.5 text-warn"
          >
            <p className="type-body-strong [overflow-wrap:anywhere]">{copy.pspBanner.roleBlockedTitle}</p>
            <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.pspBanner.roleBlockedDescription}</p>
          </div>
        ) : null}
      </section>

      {/* RD15 水单核销完成脱敏回执 */}
      {matchReceipt ? (
        <section
          data-rd-frame="RD15"
          data-slot="match-receipt"
          role="status"
          className="space-y-3 rounded-[var(--radius-card)] border border-ok/30 bg-ok-soft p-5 shadow-[var(--shadow-card)]"
        >
          <div className="space-y-1">
            <span className="inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] bg-surface px-3 py-1 type-caption font-semibold text-ok">
              <Icon name="check" size={14} />
              {copy.matchReceipt.badge}
            </span>
            <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">{copy.matchReceipt.title}</h2>
          </div>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            <DataRow label={copy.matchReceipt.receiptRefLabel} value={matchReceipt.receiptShortRef} />
            <DataRow label={copy.matchReceipt.txnRefLabel} value={matchReceipt.txnShortRef} />
            <DataRow label={copy.matchReceipt.voucherSerialLabel} value={matchReceipt.voucherSerial} />
            <DataRow label={copy.matchReceipt.voucherFileLabel} value={matchReceipt.voucherFileName} />
            <DataRow label={copy.matchReceipt.matchedAmountLabel} value={matchReceipt.matchedAmountDisplay} />
            <DataRow label={copy.matchReceipt.matchedAtLabel} value={<ReaderTime value={matchReceipt.matchedAtDisplay} />} />
          </div>
        </section>
      ) : null}

      {/* 分区 1：入账对账流水表（D40 + 四档筛选 + RD13 / RD14） */}
      <section
        aria-labelledby={ledgerHeadingId}
        data-section="ledger-transactions"
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 flex-1 space-y-1">
            <h2 id={ledgerHeadingId} className="type-h2 text-ink [overflow-wrap:anywhere]">
              {copy.ledger.sectionTitle}
            </h2>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.ledger.sectionSubtitle}</p>
          </div>

          <fieldset className="flex flex-wrap items-center gap-2 border-0 p-0">
            <legend className="sr-only">{copy.ledger.searchLabel}</legend>
            {LEDGER_MATCH_FILTERS.map((filterKey) => {
              const isSelected = activeFilter === filterKey
              return (
                <button
                  key={filterKey}
                  type="button"
                  data-filter={filterKey}
                  aria-pressed={isSelected}
                  onClick={() => setActiveFilter(filterKey)}
                  className={cn(
                    'ui-interactive inline-flex min-h-11 items-center gap-2 rounded-[var(--radius-control)] border px-3.5 py-2 type-caption font-medium',
                    isSelected ? 'border-brand bg-brand text-on-brand' : 'border-line bg-canvas text-ink-muted hover:bg-surface-hover hover:text-ink',
                  )}
                >
                  <span>{copy.ledger.filters[filterKey]}</span>
                  <span
                    data-filter-count={filterKey}
                    className={cn(
                      'inline-flex min-w-5 items-center justify-center rounded-[var(--radius-pill)] px-1.5 py-0.5 font-mono text-xs',
                      isSelected ? 'bg-surface text-brand' : 'bg-surface text-ink',
                    )}
                  >
                    {filterCounts[filterKey]}
                  </span>
                </button>
              )
            })}
          </fieldset>
        </div>

        {snapshot.transactions.length === 0 ? (
          <div data-slot="ledger-empty-state" role="status" className="space-y-1.5 rounded-[var(--radius-control)] border border-line bg-canvas p-6">
            <p className="type-body-strong text-ink">{copy.ledger.emptyTitle}</p>
            <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.ledger.emptyDescription}</p>
          </div>
        ) : filteredTransactions.length === 0 ? (
          <div data-slot="ledger-filter-empty" role="status" className="space-y-1.5 rounded-[var(--radius-control)] border border-line bg-canvas p-6">
            <p className="type-body-strong text-ink">{copy.ledger.filterEmptyTitle}</p>
            <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.ledger.filterEmptyDescription}</p>
          </div>
        ) : (
          <>
            {/* 1440px 桌面表格形态 */}
            {showDesktopTable ? (
              <div
                data-layout-mode="desktop-table"
                className={cn(
                  'min-w-0 overflow-x-auto rounded-[var(--radius-control)] border border-line',
                  viewportMode === 'auto' ? 'hidden md:block' : 'block',
                )}
              >
                <table className="w-full min-w-0 border-collapse text-left text-sm">
                  <thead className="border-b border-line bg-canvas text-xs font-medium text-ink-muted">
                    <tr>
                      <th scope="col" className="px-4 py-3">
                        {copy.ledger.columns.dateAndRef}
                      </th>
                      <th scope="col" className="px-4 py-3">
                        {copy.ledger.columns.amount}
                      </th>
                      <th scope="col" className="px-4 py-3">
                        {copy.ledger.columns.payer}
                      </th>
                      <th scope="col" className="px-4 py-3">
                        {copy.ledger.columns.channel}
                      </th>
                      <th scope="col" className="px-4 py-3">
                        {copy.ledger.columns.matchStatus}
                      </th>
                      <th scope="col" className="px-4 py-3">
                        {copy.ledger.columns.actions}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line bg-surface">
                    {filteredTransactions.map((tx) => {
                      const desktopLockReasonId = `${baseId}-rd14-desktop-${tx.shortRef}`
                      const refundBtnState = resolveRowRefundButtonState(tx)
                      const isLocked = tx.matchStatus === 'AUTO_LOCKED' || !tx.manualMatchAllowed
                      const isMatched = tx.matchStatus === 'MATCHED'

                      return (
                        <tr key={tx.shortRef} data-txn-row={tx.shortRef} data-match-status={tx.matchStatus} className="align-top">
                          <td className="px-4 py-3.5">
                            <div className="min-w-0 space-y-1">
                              <p className="font-mono type-body-strong text-ink">{tx.shortRef}</p>
                              <p className="type-caption text-ink-muted">
                                <time dateTime={tx.occurredAtIso}>
                                  <ReaderTime value={tx.occurredAtDisplay} />
                                </time>
                              </p>
                              <p className="type-caption text-ink-subtle">
                                {copy.ledger.quoteRefPrefix}: {tx.quoteNumber}
                              </p>
                            </div>
                          </td>
                          <td className="px-4 py-3.5">
                            <div className="min-w-0 space-y-1">
                              <p className="font-mono type-body-strong text-ink">{formatExactMinorAmount(tx.amountMinor, tx.currency)}</p>
                              <p className="type-caption text-ink-muted">
                                {tx.awaitingPayment
                                  ? copy.ledger.awaitingPayment
                                  : `${copy.ledger.refundableLabel}: ${formatExactMinorAmount(tx.refundableMinor, tx.currency)}`}
                              </p>
                            </div>
                          </td>
                          <td className="px-4 py-3.5">
                            <p className="max-w-xs type-body text-ink [overflow-wrap:anywhere]">{tx.payerMaskedSummary}</p>
                          </td>
                          <td className="px-4 py-3.5">
                            <div className="min-w-0 space-y-1">
                              <p className="type-body text-ink">{copy.ledger.channels[tx.channelSource]}</p>
                              {tx.providerDisplay ? <p className="type-caption text-ink-muted">{tx.providerDisplay}</p> : null}
                            </div>
                          </td>
                          <td className="px-4 py-3.5">
                            <div className="min-w-0 max-w-xs space-y-1.5">
                              {renderMatchStatusBadge(tx.matchStatus)}
                              {tx.matchStatus === 'AUTO_LOCKED' && tx.lockReasonCode ? (
                                <p
                                  id={desktopLockReasonId}
                                  data-rd-frame="RD14"
                                  data-lock-reason={tx.lockReasonCode}
                                  className="type-caption text-ink-muted [overflow-wrap:anywhere]"
                                >
                                  {copy.ledger.lockReasons[tx.lockReasonCode]}
                                </p>
                              ) : null}
                              {tx.matchStatus === 'MATCHED' && tx.matchedReceiptShortRef ? (
                                <p className="font-mono type-caption text-ok [overflow-wrap:anywhere]">
                                  {copy.ledger.matchedReceiptPrefix}: {tx.matchedReceiptShortRef}
                                  {tx.matchedVoucherSerial ? ` · ${copy.ledger.matchedSerialPrefix}: ${tx.matchedVoucherSerial}` : ''}
                                </p>
                              ) : null}
                            </div>
                          </td>
                          <td className="px-4 py-3.5">
                            <div className="flex flex-wrap items-center gap-2">
                              <Button
                                type="button"
                                variant={isMatched || isLocked ? 'outline' : 'default'}
                                data-action="open-match-dialog"
                                data-txn-ref={tx.shortRef}
                                disabled={isMatched || isLocked}
                                aria-describedby={tx.matchStatus === 'AUTO_LOCKED' && tx.lockReasonCode ? desktopLockReasonId : undefined}
                                onClick={() => handleOpenMatchDialog(tx)}
                                className="min-h-11"
                              >
                                {isMatched
                                  ? copy.ledger.actions.matchedDoneBtn
                                  : isLocked
                                    ? copy.ledger.actions.autoLockedBtn
                                    : copy.ledger.actions.matchSlipBtn}
                              </Button>

                              <Button
                                type="button"
                                variant="outline"
                                data-action="select-refund-target"
                                data-txn-ref={tx.shortRef}
                                disabled={refundBtnState.disabled}
                                aria-describedby={refundBtnState.describedBy}
                                onClick={() => handleSelectRefundTarget(tx)}
                                className="min-h-11"
                              >
                                {refundBtnState.label}
                              </Button>
                              {renderBankReturnLink(tx)}
                            </div>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            ) : null}

            {/* 390px 移动卡片形态 */}
            {showMobileCards ? (
              <div data-layout-mode="mobile-cards" className={cn('min-w-0 grid-cols-1 gap-3', viewportMode === 'auto' ? 'grid md:hidden' : 'grid')}>
                {filteredTransactions.map((tx) => {
                  const mobileLockReasonId = `${baseId}-rd14-mobile-${tx.shortRef}`
                  const refundBtnState = resolveRowRefundButtonState(tx)
                  const isLocked = tx.matchStatus === 'AUTO_LOCKED' || !tx.manualMatchAllowed
                  const isMatched = tx.matchStatus === 'MATCHED'

                  return (
                    <article
                      key={tx.shortRef}
                      data-txn-card={tx.shortRef}
                      data-match-status={tx.matchStatus}
                      className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-mono type-body-strong text-ink">{tx.shortRef}</span>
                        {renderMatchStatusBadge(tx.matchStatus)}
                      </div>

                      <div className="grid grid-cols-1 gap-2">
                        <DataRow label={copy.ledger.columns.dateAndRef} value={<ReaderTime value={`${tx.occurredAtDisplay} · ${tx.quoteNumber}`} />} />
                        <DataRow
                          label={copy.ledger.columns.amount}
                          value={`${formatExactMinorAmount(tx.amountMinor, tx.currency)}${tx.awaitingPayment ? ` · ${copy.ledger.awaitingPayment}` : ''}`}
                        />
                        <DataRow label={copy.ledger.columns.payer} value={tx.payerMaskedSummary} />
                        <DataRow
                          label={copy.ledger.columns.channel}
                          value={
                            tx.providerDisplay ? `${copy.ledger.channels[tx.channelSource]} · ${tx.providerDisplay}` : copy.ledger.channels[tx.channelSource]
                          }
                        />
                      </div>

                      {tx.matchStatus === 'AUTO_LOCKED' && tx.lockReasonCode ? (
                        <p
                          id={mobileLockReasonId}
                          data-rd-frame="RD14"
                          data-lock-reason={tx.lockReasonCode}
                          className="rounded-[var(--radius-control)] border border-line bg-surface p-2.5 type-caption text-ink-muted [overflow-wrap:anywhere]"
                        >
                          {copy.ledger.lockReasons[tx.lockReasonCode]}
                        </p>
                      ) : null}

                      {tx.matchStatus === 'MATCHED' && tx.matchedReceiptShortRef ? (
                        <p className="font-mono type-caption text-ok [overflow-wrap:anywhere]">
                          {copy.ledger.matchedReceiptPrefix}: {tx.matchedReceiptShortRef}
                        </p>
                      ) : null}

                      <div className="flex flex-col gap-2 pt-1">
                        <Button
                          type="button"
                          variant={isMatched || isLocked ? 'outline' : 'default'}
                          data-action="open-match-dialog"
                          data-txn-ref={tx.shortRef}
                          disabled={isMatched || isLocked}
                          aria-describedby={tx.matchStatus === 'AUTO_LOCKED' && tx.lockReasonCode ? mobileLockReasonId : undefined}
                          onClick={() => handleOpenMatchDialog(tx)}
                          className="min-h-11 w-full"
                        >
                          {isMatched ? copy.ledger.actions.matchedDoneBtn : isLocked ? copy.ledger.actions.autoLockedBtn : copy.ledger.actions.matchSlipBtn}
                        </Button>

                        <Button
                          type="button"
                          variant="outline"
                          data-action="select-refund-target"
                          data-txn-ref={tx.shortRef}
                          disabled={refundBtnState.disabled}
                          aria-describedby={refundBtnState.describedBy}
                          onClick={() => handleSelectRefundTarget(tx)}
                          className="min-h-11 w-full"
                        >
                          {refundBtnState.label}
                        </Button>
                        {renderBankReturnLink(tx, 'w-full')}
                      </div>
                    </article>
                  )
                })}
              </div>
            ) : null}
          </>
        )}
      </section>

      <section
        aria-labelledby={`${baseId}-bank-returns`}
        data-section="bank-returns"
        className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="space-y-1">
          <h2 id={`${baseId}-bank-returns`} className="type-h2 text-ink [overflow-wrap:anywhere]">
            {copy.bankReturns.title}
          </h2>
          <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.bankReturns.notice}</p>
        </div>
        {snapshot.bankReturns.length === 0 ? (
          <p className="rounded-[var(--radius-control)] border border-line bg-canvas p-4 type-body text-ink-muted">{copy.bankReturns.empty}</p>
        ) : (
          <ul className="space-y-3">
            {snapshot.bankReturns.map((entry) => (
              <li key={entry.id} data-bank-return="" className="min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
                <p className="type-body-strong text-ink">
                  {formatExactMinorAmount(BigInt(entry.amountMinor), entry.currency)} · {entry.returnedOn}
                </p>
                <p className="mt-1 type-caption text-ink-muted [overflow-wrap:anywhere]">
                  {copy.bankReturns.referenceLabel}: <span className="font-mono">{entry.bankReference}</span>
                </p>
                <p className="mt-1 type-body text-ink [overflow-wrap:anywhere]">{entry.reason}</p>
                <Link href={`/quotes/payments/${entry.paymentRequestId}`} className="inline-flex min-h-11 items-center type-caption text-brand underline">
                  {copy.bankReturns.openPayment}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* 分区 2：RD27 原路退款上限校验 & RD28 机构退款回执时间线 */}
      <div className="grid min-w-0 grid-cols-1 gap-6 lg:grid-cols-2">
        <section
          aria-labelledby={refundHeadingId}
          data-section="refund-workbench"
          data-rd-frame="RD27"
          className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
        >
          <div className="space-y-1">
            <h2 id={refundHeadingId} className="type-h2 text-ink [overflow-wrap:anywhere]">
              {copy.refundPanel.sectionTitle}
            </h2>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.refundPanel.sectionSubtitle}</p>
          </div>

          {refundSubmitError ? (
            <div role="alert" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3.5 type-caption text-danger">
              {copy.refundPanel.errors.SUBMIT_FAILED}
            </div>
          ) : null}

          {selectedRefundTxn ? (
            <div className="grid grid-cols-1 gap-2.5 rounded-[var(--radius-control)] border border-line bg-canvas p-4 sm:grid-cols-2">
              <DataRow label={copy.refundPanel.targetTxnLabel} value={`${selectedRefundTxn.shortRef} · ${selectedRefundTxn.quoteNumber}`} />
              <DataRow label={copy.refundPanel.paymentRefLabel} value={selectedRefundTxn.paymentShortRef ?? '-'} />
              <DataRow label={copy.refundPanel.grossPaidLabel} value={formatExactMinorAmount(selectedRefundTxn.amountMinor, selectedRefundTxn.currency)} />
              <DataRow
                label={copy.refundPanel.alreadyRefundedLabel}
                value={formatExactMinorAmount(selectedRefundTxn.refundedMinor, selectedRefundTxn.currency)}
              />
              <div data-slot="refundable-balance" className="sm:col-span-2">
                <DataRow
                  label={copy.refundPanel.refundableBalanceLabel}
                  value={formatExactMinorAmount(selectedRefundTxn.refundableMinor, selectedRefundTxn.currency)}
                />
              </div>
            </div>
          ) : (
            <p className="rounded-[var(--radius-control)] border border-line bg-canvas p-4 type-body text-ink-muted">{copy.refundPanel.noEligibleTarget}</p>
          )}

          <form action="#" method="POST" aria-labelledby={refundFormHeadingId} onSubmit={handleOpenRefundStepUp} className="min-w-0 space-y-4">
            <h3 id={refundFormHeadingId} className="sr-only">
              {copy.refundPanel.sectionTitle}
            </h3>

            <div className="min-w-0 space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label htmlFor={refundAmountId} className="block type-body-strong text-ink">
                  {copy.refundPanel.amountFieldLabel}
                </label>
                {selectedRefundTxn && selectedRefundTxn.refundableMinor > 0n && snapshot.pspConnected && snapshot.authorizedForRefund ? (
                  <button
                    type="button"
                    data-action="fill-max-refundable"
                    onClick={() => {
                      setRefundAmountInput(formatMinorToPlainMajor(selectedRefundTxn.refundableMinor, selectedRefundTxn.currency))
                      setAmountTouched(true)
                    }}
                    className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-canvas px-3 type-caption font-medium text-brand hover:bg-surface-hover"
                  >
                    {copy.refundPanel.fillMaxBtn}
                  </button>
                ) : null}
              </div>

              <input
                ref={refundInputRef}
                id={refundAmountId}
                name="refundAmount"
                type="text"
                inputMode="decimal"
                autoComplete="off"
                spellCheck={false}
                data-input="refund-amount"
                placeholder={copy.refundPanel.amountFieldPlaceholder}
                value={refundAmountInput}
                disabled={!snapshot.pspConnected || !snapshot.authorizedForRefund || !selectedRefundTxn}
                aria-invalid={activeAmountErrorCode ? 'true' : 'false'}
                aria-describedby={activeAmountErrorCode ? `${refundAmountHintId} ${refundAmountErrorId}` : refundAmountHintId}
                onChange={(e) => {
                  setRefundAmountInput(e.target.value)
                  if (refundSubmitError) setRefundSubmitError(false)
                }}
                onBlur={() => setAmountTouched(true)}
                className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 font-mono type-body text-ink disabled:opacity-55"
              />

              <p id={refundAmountHintId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                {copy.refundPanel.amountFieldHint}
              </p>

              {activeAmountErrorCode && activeAmountErrorMessage ? (
                <p
                  id={refundAmountErrorId}
                  role="alert"
                  data-error-for="refundAmount"
                  data-error-code={activeAmountErrorCode}
                  className="type-caption font-medium text-danger [overflow-wrap:anywhere]"
                >
                  {activeAmountErrorMessage}
                </p>
              ) : null}
            </div>

            <div className="min-w-0 space-y-1.5">
              <label htmlFor={refundReasonId} className="block type-body-strong text-ink">
                {copy.refundPanel.reasonFieldLabel}
              </label>
              <select
                id={refundReasonId}
                name="refundReason"
                data-input="refund-reason"
                value={refundReasonInput}
                disabled={!snapshot.pspConnected || !snapshot.authorizedForRefund}
                onChange={(e) => setRefundReasonInput(e.target.value as RefundReasonCode)}
                className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 type-body text-ink disabled:opacity-55"
              >
                {REFUND_REASON_CODES.map((code) => (
                  <option key={code} value={code}>
                    {copy.refundPanel.reasons[code]}
                  </option>
                ))}
              </select>
            </div>

            <div className="min-w-0 space-y-1.5">
              <label htmlFor={refundNoteId} className="block type-body-strong text-ink">
                {copy.refundPanel.noteFieldLabel}
              </label>
              <textarea
                id={refundNoteId}
                name="refundNote"
                rows={2}
                data-input="refund-note"
                placeholder={copy.refundPanel.noteFieldPlaceholder}
                value={refundNoteInput}
                disabled={!snapshot.pspConnected || !snapshot.authorizedForRefund}
                onChange={(e) => setRefundNoteInput(e.target.value)}
                className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas p-3 type-body text-ink disabled:opacity-55"
              />
            </div>

            <div className="flex flex-wrap items-center justify-end border-t border-line pt-4">
              <Button
                type="submit"
                data-action="request-refund-stepup"
                disabled={!refundValidation.ok}
                aria-describedby={!snapshot.pspConnected ? b007BannerId : !snapshot.authorizedForRefund ? roleGateId : undefined}
                className="ui-press-primary min-h-11 w-full sm:w-auto"
              >
                {!snapshot.pspConnected
                  ? copy.refundPanel.pspUnconnectedBtn
                  : !snapshot.authorizedForRefund
                    ? copy.refundPanel.roleRestrictedBtn
                    : copy.refundPanel.submitBtn}
              </Button>
            </div>
          </form>
        </section>

        {/* RD28 支付机构退款回执时间线 */}
        <section
          data-rd-frame="RD28"
          data-slot="refund-timeline"
          className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
        >
          <div className="space-y-1">
            <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">{copy.timeline.sectionTitle}</h2>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.timeline.sectionSubtitle}</p>
          </div>

          {timelineLoading ? (
            <p role="status" className="type-caption text-ink-muted">
              {copy.timeline.loadingHint}
            </p>
          ) : null}

          {activePaymentRefunds.length === 0 ? (
            <p className="rounded-[var(--radius-control)] border border-line bg-canvas p-5 type-body text-ink-muted">{copy.timeline.emptyText}</p>
          ) : (
            <div className="space-y-4">
              {activePaymentRefunds.map((rfd) => {
                const steps = deriveRefundTimelineSteps(rfd)
                const badgeClass =
                  rfd.status === 'SUCCEEDED'
                    ? 'border-ok/30 bg-ok-soft text-ok'
                    : rfd.status === 'FAILED'
                      ? 'border-danger/30 bg-danger-soft text-danger'
                      : 'border-info/30 bg-info-soft text-info'

                return (
                  <article
                    key={rfd.shortRef}
                    data-refund-card={rfd.shortRef}
                    data-refund-status={rfd.status}
                    className="min-w-0 space-y-3.5 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono type-body-strong text-ink">{rfd.shortRef}</span>
                      <span
                        className={cn(
                          'inline-flex items-center gap-1 rounded-[var(--radius-pill)] border px-2.5 py-0.5 type-caption font-semibold',
                          badgeClass,
                        )}
                      >
                        {copy.timeline.statuses[rfd.status]}
                      </span>
                    </div>

                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <DataRow label={copy.timeline.amountLabel} value={formatExactMinorAmount(rfd.amountMinor, rfd.currency)} />
                      <DataRow label={copy.timeline.reasonLabel} value={copy.refundPanel.reasons[rfd.reason]} />
                      <div className="sm:col-span-2">
                        <DataRow label={copy.timeline.providerRefLabel} value={rfd.providerShortRef ?? copy.timeline.providerRefPending} />
                      </div>
                    </div>

                    <ol data-slot="refund-timeline-steps" className="space-y-2.5 border-t border-line pt-3">
                      {steps.map((step) => {
                        const stepCopy =
                          step.stepKey === 'SUBMITTED'
                            ? copy.timeline.steps.SUBMITTED
                            : step.stepKey === 'PSP_PROCESSING'
                              ? copy.timeline.steps.PSP_PROCESSING
                              : step.outcomeKind === 'SUCCEEDED'
                                ? copy.timeline.steps.OUTCOME_SUCCEEDED
                                : step.outcomeKind === 'FAILED'
                                  ? copy.timeline.steps.OUTCOME_FAILED
                                  : copy.timeline.steps.OUTCOME_PENDING

                        const dotTone =
                          step.state === 'done'
                            ? 'bg-ok-soft text-ok border-ok/30'
                            : step.state === 'current'
                              ? 'bg-info-soft text-info border-info/30'
                              : step.state === 'failed'
                                ? 'bg-danger-soft text-danger border-danger/30'
                                : 'bg-surface text-ink-subtle border-line'

                        return (
                          <li
                            key={step.stepKey}
                            data-timeline-step={step.stepKey}
                            data-step-state={step.state}
                            aria-current={step.state === 'current' ? 'step' : undefined}
                            className="flex items-start justify-between gap-3 rounded-[var(--radius-control)] border border-line bg-surface p-3"
                          >
                            <div className="min-w-0 flex-1 space-y-0.5">
                              <p className="type-body-strong text-ink [overflow-wrap:anywhere]">{stepCopy.title}</p>
                              <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{stepCopy.description}</p>
                              {step.timestampDisplay ? (
                                <p className="font-mono type-caption text-ink-subtle">
                                  <ReaderTime value={step.timestampDisplay} />
                                </p>
                              ) : null}
                            </div>
                            <span className={cn('inline-flex shrink-0 rounded-[var(--radius-pill)] border px-2.5 py-0.5 type-caption font-medium', dotTone)}>
                              {copy.timeline.stepStates[step.state]}
                            </span>
                          </li>
                        )
                      })}
                    </ol>

                    {rfd.status === 'FAILED' && rfd.failureReason ? (
                      <div role="alert" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3 type-caption text-danger">
                        {copy.timeline.failureReasonLabel}: {rfd.failureReason}
                      </div>
                    ) : null}
                  </article>
                )
              })}
            </div>
          )}
        </section>
      </div>

      {/* RD13 原生 <dialog>：关联水单凭证并确认核销 */}
      <ReconciliationOverlay
        id="recon-slip-match-dialog"
        open={matchDialogOpen}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !matchSubmitting) {
            setMatchDialogOpen(false)
          }
        }}
        title={copy.matchDialog.title}
        description={copy.matchDialog.description}
        closeLabel={copy.matchDialog.closeLabel}
        preventDismiss={matchSubmitting}
        viewportMode={viewportMode}
        dataAttributes={{ 'data-rd-frame': 'RD13' }}
        footer={
          <>
            <Button type="button" variant="outline" disabled={matchSubmitting} onClick={() => setMatchDialogOpen(false)} className="min-h-11">
              {copy.matchDialog.cancelBtn}
            </Button>
            <Button
              type="button"
              data-action="submit-slip-match"
              disabled={matchSubmitting}
              onClick={() => void handleSubmitSlipMatch()}
              className="ui-press-primary min-h-11"
            >
              {matchSubmitting ? copy.matchDialog.submittingBtn : copy.matchDialog.submitBtn}
            </Button>
          </>
        }
      >
        <div className="min-w-0 space-y-4">
          {matchErrorCode ? (
            <div
              id={matchErrorAlertId}
              ref={revealMatchError}
              role="alert"
              data-match-error={matchErrorCode}
              className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3.5 type-caption font-medium text-danger"
            >
              {copy.matchDialog.errors[matchErrorCode]}
            </div>
          ) : null}

          {duplicateWarned ? (
            <label className="flex min-h-11 cursor-pointer items-start gap-2.5 rounded-[var(--radius-control)] border border-line bg-canvas p-3 type-caption text-ink">
              <input
                type="checkbox"
                data-match-duplicate-confirm=""
                checked={duplicateConfirmed}
                onChange={(e) => setDuplicateConfirmed(e.target.checked)}
                className="mt-0.5 size-4 shrink-0"
              />
              <span>{copy.matchDialog.duplicateConfirm}</span>
            </label>
          ) : null}

          {matchTargetTxn ? (
            <div className="space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
              <DataRow label={copy.matchDialog.txnRefLabel} value={`${matchTargetTxn.shortRef} · ${matchTargetTxn.quoteNumber}`} />
              <DataRow label={copy.matchDialog.amountLabel} value={formatExactMinorAmount(matchTargetTxn.amountMinor, matchTargetTxn.currency)} />
              <DataRow label={copy.matchDialog.payerLabel} value={matchTargetTxn.payerMaskedSummary} />
            </div>
          ) : null}

          {matchTargetTxn && !selectedCandidateSlipId ? (
            <p data-slot="typed-match-notice" className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-3.5 type-caption text-ink">
              {copy.matchDialog.typedConfirmsFull.replace('{amount}', formatExactMinorAmount(matchTargetTxn.amountMinor, matchTargetTxn.currency))}
            </p>
          ) : null}

          {snapshot.pendingSlips.length > 0 ? (
            <div className="min-w-0 space-y-1.5">
              <label htmlFor={matchCandidateSelectId} className="block type-body-strong text-ink">
                {copy.matchDialog.candidateSelectLabel}
              </label>
              <select
                id={matchCandidateSelectId}
                name="candidateSlipId"
                data-input="candidate-slip"
                value={selectedCandidateSlipId}
                onChange={(e) => handleCandidateSlipChange(e.target.value)}
                className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 type-body text-ink"
              >
                <option value="">{copy.matchDialog.candidatePlaceholder}</option>
                {snapshot.pendingSlips.map((slip) => (
                  <option key={slip.rawId} value={slip.rawId}>
                    {slip.voucherSerial} · {slip.voucherFileName} ({formatExactMinorAmount(slip.amountMinor, slip.currency)})
                  </option>
                ))}
              </select>
            </div>
          ) : null}

          <div className="min-w-0 space-y-1.5">
            <label htmlFor={matchVoucherFileId} className="block type-body-strong text-ink">
              {copy.matchDialog.voucherFileLabel}
            </label>
            <input
              id={matchVoucherFileId}
              name="voucherFileName"
              type="text"
              autoComplete="off"
              spellCheck={false}
              data-input="voucher-file-name"
              placeholder={copy.matchDialog.voucherFilePlaceholder}
              value={voucherFileNameInput}
              aria-invalid={matchErrorCode === 'VOUCHER_FILE_REQUIRED' ? 'true' : 'false'}
              aria-describedby={matchErrorCode === 'VOUCHER_FILE_REQUIRED' ? `${matchVoucherFileHintId} ${matchErrorAlertId}` : matchVoucherFileHintId}
              onChange={(e) => {
                setVoucherFileNameInput(e.target.value)
                if (matchErrorCode) setMatchErrorCode(null)
              }}
              className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 type-body text-ink"
            />
            <p id={matchVoucherFileHintId} className="type-caption text-ink-muted">
              {copy.matchDialog.voucherFileHint}
            </p>
          </div>

          <div className="min-w-0 space-y-1.5">
            <label htmlFor={matchVoucherSerialId} className="block type-body-strong text-ink">
              {copy.matchDialog.voucherSerialLabel}
            </label>
            <input
              id={matchVoucherSerialId}
              name="voucherSerial"
              type="text"
              autoComplete="off"
              spellCheck={false}
              data-input="voucher-serial"
              placeholder={copy.matchDialog.voucherSerialPlaceholder}
              value={voucherSerialInput}
              aria-invalid={matchErrorCode === 'VOUCHER_SERIAL_INVALID' ? 'true' : 'false'}
              aria-describedby={matchErrorCode === 'VOUCHER_SERIAL_INVALID' ? `${matchVoucherSerialHintId} ${matchErrorAlertId}` : matchVoucherSerialHintId}
              onChange={(e) => {
                setDuplicateWarned(false)
                setDuplicateConfirmed(false)
                setVoucherSerialInput(e.target.value)
                if (matchErrorCode) setMatchErrorCode(null)
              }}
              className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 font-mono type-body text-ink"
            />
            <p id={matchVoucherSerialHintId} className="type-caption text-ink-muted">
              {copy.matchDialog.voucherSerialHint}
            </p>
          </div>

          <div className="min-w-0 space-y-1.5">
            <label htmlFor={matchNoteId} className="block type-body-strong text-ink">
              {copy.matchDialog.noteLabel}
            </label>
            <textarea
              id={matchNoteId}
              name="matchNote"
              rows={2}
              data-input="match-note"
              placeholder={copy.matchDialog.notePlaceholder}
              value={matchNoteInput}
              onChange={(e) => setMatchNoteInput(e.target.value)}
              className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas p-3 type-body text-ink"
            />
          </div>
        </div>
      </ReconciliationOverlay>

      {/* RD43 / RD44 OX01 原生 <dialog>：6 位数字动态验证码本人二次核验 */}
      <ReconciliationOverlay
        id="recon-refund-ox01-dialog"
        open={ox01DialogOpen}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !refundSubmitting) {
            setOx01DialogOpen(false)
          }
        }}
        title={copy.stepUpDialog.title}
        description={copy.stepUpDialog.description}
        closeLabel={copy.stepUpDialog.closeLabel}
        preventDismiss={refundSubmitting}
        viewportMode={viewportMode}
        dataAttributes={{ 'data-stepup-protocol': 'OX01' }}
        footer={
          <>
            <Button type="button" variant="outline" disabled={refundSubmitting} onClick={() => setOx01DialogOpen(false)} className="min-h-11">
              {copy.stepUpDialog.cancelBtn}
            </Button>
            <Button
              type="button"
              data-action="confirm-ox01-refund"
              disabled={refundSubmitting}
              onClick={() => void handleConfirmOx01Refund()}
              className="ui-press-primary min-h-11"
            >
              {refundSubmitting ? copy.stepUpDialog.submittingBtn : copy.stepUpDialog.confirmBtn}
            </Button>
          </>
        }
      >
        <div className="min-w-0 space-y-4">
          {ox01Failed ? (
            <div
              id={ox01ErrorId}
              role="alert"
              data-rd-frame="RD44"
              data-ox01-state="failed"
              className="space-y-1.5 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3.5 text-danger"
            >
              <p className="type-caption font-semibold">{copy.stepUpDialog.failedBadge}</p>
              <p className="type-body-strong [overflow-wrap:anywhere]">{copy.stepUpDialog.failedTitle}</p>
              <p className="type-caption [overflow-wrap:anywhere]">{copy.stepUpDialog.failedBody}</p>
            </div>
          ) : (
            <div
              data-rd-frame="RD43"
              data-ox01-state="prompt"
              className="space-y-1 rounded-[var(--radius-control)] border border-info/30 bg-info-soft p-3.5 text-info"
            >
              <p className="type-caption font-semibold">{copy.stepUpDialog.promptBadge}</p>
              <p className="type-caption [overflow-wrap:anywhere]">{copy.stepUpDialog.promptBody}</p>
            </div>
          )}

          {pendingRefundIntent ? (
            <div className="space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
              <DataRow
                label={copy.stepUpDialog.summaryPaymentLabel}
                value={`${pendingRefundIntent.paymentShortRef} · ${pendingRefundIntent.transaction.quoteNumber}`}
              />
              <DataRow
                label={copy.stepUpDialog.summaryRefundAmountLabel}
                value={formatExactMinorAmount(pendingRefundIntent.refundMinor, pendingRefundIntent.transaction.currency)}
              />
              <DataRow
                label={copy.stepUpDialog.summaryRemainingLabel}
                value={formatExactMinorAmount(pendingRefundIntent.remainingMinor, pendingRefundIntent.transaction.currency)}
              />
              <DataRow label={copy.stepUpDialog.summaryReasonLabel} value={copy.refundPanel.reasons[pendingRefundIntent.reason]} />
            </div>
          ) : null}

          <div className="min-w-0 space-y-1.5">
            <label htmlFor={ox01InputId} className="block type-body-strong text-ink">
              {copy.stepUpDialog.totpFieldLabel}
            </label>
            <OneTimeCodeInput
              id={ox01InputId}
              name="totpCode"
              autoComplete="one-time-code"
              data-input="ox01-totp"
              placeholder={copy.stepUpDialog.totpFieldPlaceholder}
              value={totpCodeInput}
              aria-invalid={ox01Failed ? 'true' : 'false'}
              aria-describedby={ox01Failed ? `${ox01HintId} ${ox01ErrorId}` : ox01HintId}
              onChange={(next) => {
                setTotpCodeInput(next)
                if (ox01Failed) setOx01Failed(false)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  void handleConfirmOx01Refund()
                }
              }}
            />
            <p id={ox01HintId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
              {copy.stepUpDialog.totpFieldHint}
            </p>
          </div>
        </div>
      </ReconciliationOverlay>
    </div>
  )
}

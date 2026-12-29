'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { ReaderTime } from '@/components/local-time'
import { Button } from '@/components/ui/button'
import { DataRow } from '@/components/ui/data-row'
import { shownPaymentLabel } from '@/lib/payment-label'
import {
  applyBankSlipWriteOff,
  applyDisputeEvidenceSubmission,
  applyRefundSubmissionAwaitingReceipt,
  type BankSlipBlockReason,
  type BankSlipMatchInput,
  type BankSlipWriteOffReceipt,
  buildWorkspaceRef,
  type DisputeCaseInput,
  type DisputeChecklistEntry,
  type DisputeEvidenceErrorCode,
  type DisputeEvidenceReceipt,
  type DisputeRulingStatus,
  evaluateRefundAmountDraft,
  formatMinorAmount,
  formatMinorToPlainMajor,
  formatUtcTimestamp,
  isExplicitlyForbiddenRole,
  type NormalizedBankSlipMatch,
  type NormalizedDisputeCase,
  type NormalizedRefundablePayment,
  normalizeBankSlipMatch,
  normalizeBankSlipsPayload,
  normalizeDisputeCase,
  normalizeDisputeQueuePayload,
  normalizeRefundablePayment,
  type RefundAwaitingReceiptRecord,
  type RefundablePaymentInput,
  type RefundValidationErrorCode,
  toShortFinanceRef,
  validateBankSlipWriteOff,
  validateDisputeEvidenceInput,
  validateRefundDialogSubmission,
  validateRefundPreDialogInput,
} from './dispute-bankslip-model'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { RefundConfirmDialog, type RefundConfirmDialogTarget, type RefundStepUpReason } from './refund-confirm-dialog'

type PanelFetchPhase = 'idle' | 'loading' | 'ready' | 'backend_pending' | 'error'

export interface DisputeBankslipWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly workspaceRef?: string
  readonly actorRole?: string
  readonly referenceNowIso?: string
  readonly pspDisputeConnected?: boolean
  readonly autoFetch?: boolean
  readonly initialDisputes?: readonly DisputeCaseInput[]
  readonly initialBankSlips?: readonly BankSlipMatchInput[]
  readonly initialRefundablePayments?: readonly RefundablePaymentInput[]
}

const RULING_BADGE_CLASS: Readonly<Record<DisputeRulingStatus, string>> = {
  open: 'border-warn/30 bg-warn-soft text-warn',
  under_review: 'border-info/30 bg-info-soft text-info',
  won: 'border-ok/30 bg-ok-soft text-ok',
  lost: 'border-danger/30 bg-danger-soft text-danger',
}

const BLOCK_REASON_BADGE_CLASS: Readonly<Record<BankSlipBlockReason, string>> = {
  NONE: 'border-ok/30 bg-ok-soft text-ok',
  AMOUNT_MISMATCH: 'border-danger/30 bg-danger-soft text-danger',
  CURRENCY_MISMATCH: 'border-danger/30 bg-danger-soft text-danger',
  ALREADY_RECONCILED: 'border-line bg-surface-muted text-ink-muted',
  CHANNEL_ESCROW: 'border-info/30 bg-info-soft text-info',
  LEDGER_PENDING: 'border-warn/30 bg-warn-soft text-warn',
}

interface DisputeDraftFields {
  readonly deliveryProofRef: string
  readonly evidenceSummary: string
}

interface RefundDraftFields {
  readonly rawMajor: string
  readonly reason: string
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val)
}

export function DisputeBankslipWorkbench({
  locale,
  workspaceRef,
  actorRole,
  referenceNowIso,
  pspDisputeConnected = false,
  autoFetch = true,
  initialDisputes = [],
  initialBankSlips = [],
  initialRefundablePayments = [],
}: DisputeBankslipWorkbenchProps) {
  const copy = locale === 'en' ? enMessages : zhMessages
  const runtimeFetch = typeof fetch === 'function' ? fetch : undefined

  const safeWorkspaceRef = useMemo(
    () => (workspaceRef && /^WSP-[A-Z0-9]{6}$/.test(workspaceRef) ? workspaceRef : buildWorkspaceRef(workspaceRef)),
    [workspaceRef],
  )

  const roleForbidden = isExplicitlyForbiddenRole(actorRole)

  const [httpForbidden, setHttpForbidden] = useState(false)
  const [disputePhase, setDisputePhase] = useState<PanelFetchPhase>(() => (autoFetch && !roleForbidden ? 'loading' : 'ready'))
  const [bankSlipPhase, setBankSlipPhase] = useState<PanelFetchPhase>(() => (autoFetch && !roleForbidden ? 'loading' : 'ready'))
  const [refundPhase, setRefundPhase] = useState<PanelFetchPhase>(() => (autoFetch && !roleForbidden ? 'loading' : 'ready'))
  const [refundsHaveMore, setRefundsHaveMore] = useState(false)
  // Set once the server asks for an authenticator code; the first submit goes without one.
  const [stepUp, setStepUp] = useState<{ readonly reason: RefundStepUpReason; readonly code: string } | null>(null)
  const [disputesHasMore, setDisputesHasMore] = useState(false)

  const [disputes, setDisputes] = useState<readonly NormalizedDisputeCase[]>(() =>
    initialDisputes.map((d) => normalizeDisputeCase(d, { referenceNowIso, pspDisputeConnected })),
  )
  const [bankSlips, setBankSlips] = useState<readonly NormalizedBankSlipMatch[]>(() => initialBankSlips.map((s) => normalizeBankSlipMatch(s)))
  const [refundablePayments, setRefundablePayments] = useState<readonly NormalizedRefundablePayment[]>(() =>
    initialRefundablePayments.map((p) => normalizeRefundablePayment(p)),
  )

  // 拒付补传表单状态
  const [disputeDrafts, setDisputeDrafts] = useState<Readonly<Record<string, DisputeDraftFields>>>({})
  const [disputeFieldErrors, setDisputeFieldErrors] = useState<
    Readonly<Record<string, Partial<Record<'deliveryProofRef' | 'evidenceSummary', DisputeEvidenceErrorCode>>>>
  >({})
  const [disputeSubmitErrors, setDisputeSubmitErrors] = useState<Readonly<Record<string, string>>>({})
  const [disputePendingMap, setDisputePendingMap] = useState<Readonly<Record<string, boolean>>>({})
  const [submittingDisputeRef, setSubmittingDisputeRef] = useState<string | null>(null)
  const [latestDisputeReceipt, setLatestDisputeReceipt] = useState<DisputeEvidenceReceipt | null>(null)

  // 水单手工核销状态
  const [slipNotes, setSlipNotes] = useState<Readonly<Record<string, string>>>({})
  const [slipNoteErrors, setSlipNoteErrors] = useState<Readonly<Record<string, boolean>>>({})
  const [writingOffSlipRef, setWritingOffSlipRef] = useState<string | null>(null)
  const [bankSlipWriteBackendPending, setBankSlipWriteBackendPending] = useState(false)
  const [bankSlipWriteError, setBankSlipWriteError] = useState<string | null>(null)
  const [latestBankSlipReceipt, setLatestBankSlipReceipt] = useState<BankSlipWriteOffReceipt | null>(null)

  // 退款授权检查与二次确认 <dialog> 状态
  const [refundDrafts, setRefundDrafts] = useState<Readonly<Record<string, RefundDraftFields>>>({})
  const [refundFieldErrors, setRefundFieldErrors] = useState<Readonly<Record<string, Partial<Record<'amount' | 'reason', RefundValidationErrorCode>>>>>({})
  const [dialogTarget, setDialogTarget] = useState<RefundConfirmDialogTarget | null>(null)
  const [dialogAuthConfirmed, setDialogAuthConfirmed] = useState(false)
  const [dialogAuthError, setDialogAuthError] = useState<RefundValidationErrorCode | null>(null)
  const [dialogSubmitError, setDialogSubmitError] = useState<string | null>(null)
  const [submittingRefund, setSubmittingRefund] = useState(false)
  const [refundBackendPending, setRefundBackendPending] = useState(false)
  const [latestRefundReceipt, setLatestRefundReceipt] = useState<RefundAwaitingReceiptRecord | null>(null)

  const reqSeqRef = useRef(0)

  const baseId = useId()
  const forbiddenHeadingId = `${baseId}-forbidden-heading`
  const disputesHeadingId = `${baseId}-disputes-heading`
  const bankSlipsHeadingId = `${baseId}-bankslips-heading`
  const bankSlipsCaptionId = `${baseId}-bankslips-caption`
  const refundsHeadingId = `${baseId}-refunds-heading`

  const loadFinanceQueues = useCallback(async () => {
    if (!runtimeFetch || roleForbidden) return
    reqSeqRef.current += 1
    const seq = reqSeqRef.current
    setDisputePhase('loading')
    setBankSlipPhase('loading')
    setRefundPhase('loading')

    const [disputeOutcome, slipOutcome, refundOutcome] = await Promise.allSettled([
      runtimeFetch('/api/merchant/disputes/evidence-queue', { method: 'GET', cache: 'no-store' }),
      runtimeFetch('/api/finance/bank-slips', { method: 'GET', cache: 'no-store' }),
      runtimeFetch('/api/finance/refunds', { method: 'GET', cache: 'no-store' }),
    ])

    if (seq !== reqSeqRef.current) return

    let encounteredForbidden = false

    if (disputeOutcome.status === 'fulfilled') {
      const res = disputeOutcome.value
      if (res.status === 401 || res.status === 403) {
        encounteredForbidden = true
      } else if (res.status === 404 || res.status === 501) {
        setDisputePhase('backend_pending')
      } else if (!res.ok) {
        setDisputePhase('error')
      } else {
        try {
          const parsed = normalizeDisputeQueuePayload(await res.json(), { referenceNowIso, pspDisputeConnected })
          if (seq !== reqSeqRef.current) return
          if (parsed.ok) {
            setDisputes(parsed.items)
            setDisputesHasMore(parsed.hasMore)
            setDisputePhase('ready')
          } else {
            setDisputePhase('error')
          }
        } catch {
          setDisputePhase('error')
        }
      }
    } else {
      setDisputePhase('error')
    }

    if (slipOutcome.status === 'fulfilled') {
      const res = slipOutcome.value
      if (res.status === 401 || res.status === 403) {
        encounteredForbidden = true
      } else if (res.status === 404 || res.status === 501) {
        setBankSlipPhase('backend_pending')
      } else if (!res.ok) {
        setBankSlipPhase('error')
      } else {
        try {
          const parsed = normalizeBankSlipsPayload(await res.json())
          if (seq !== reqSeqRef.current) return
          if (parsed.ok) {
            setBankSlips(parsed.items)
            setBankSlipPhase('ready')
          } else {
            setBankSlipPhase('error')
          }
        } catch {
          setBankSlipPhase('error')
        }
      }
    } else {
      setBankSlipPhase('error')
    }

    if (refundOutcome.status === 'fulfilled') {
      const res = refundOutcome.value
      if (res.status === 401 || res.status === 403) {
        encounteredForbidden = true
      } else if (!res.ok) {
        setRefundPhase('error')
      } else {
        try {
          const body: unknown = await res.json()
          if (seq !== reqSeqRef.current) return
          if (isPlainRecord(body) && Array.isArray(body.items)) {
            setRefundablePayments((body.items as RefundablePaymentInput[]).map((p) => normalizeRefundablePayment(p)))
            setRefundsHaveMore(body.hasMore === true)
            setRefundPhase('ready')
          } else {
            setRefundPhase('error')
          }
        } catch {
          setRefundPhase('error')
        }
      }
    } else {
      setRefundPhase('error')
    }

    if (encounteredForbidden) {
      setDisputes([])
      setBankSlips([])
      setRefundablePayments([])
      setDialogTarget(null)
      setHttpForbidden(true)
    }
  }, [pspDisputeConnected, referenceNowIso, roleForbidden, runtimeFetch])

  useEffect(() => {
    if (!autoFetch || roleForbidden) return
    void loadFinanceQueues()
  }, [autoFetch, loadFinanceQueues, roleForbidden])

  const isForbidden = roleForbidden || httpForbidden

  // -------------------------------------------------------------------------
  // 403 财务/所有者无权态：彻底隐藏全部举证、水单核销与退款写入控件
  // -------------------------------------------------------------------------
  if (isForbidden) {
    return (
      <section
        data-state="finance-forbidden"
        aria-labelledby={forbiddenHeadingId}
        className="space-y-4 rounded-[var(--radius-card)] border border-danger/30 bg-surface p-6 shadow-[var(--shadow-card)]"
      >
        <div className="space-y-2">
          <span className="inline-flex items-center rounded-[var(--radius-pill)] border border-danger/30 bg-danger-soft px-2.5 py-0.5 text-xs font-medium text-danger">
            {copy.forbidden.badge}
          </span>
          <h2 id={forbiddenHeadingId} className="type-h2 text-ink">
            {copy.forbidden.title}
          </h2>
          <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.forbidden.description}</p>
        </div>
        <div className="flex flex-wrap items-center gap-3 border-t border-line pt-4">
          <Button asChild variant="outline" className="min-h-11">
            <Link href="/quotes" className="min-h-11">
              {copy.forbidden.backToQuotesBtn}
            </Link>
          </Button>
        </div>
      </section>
    )
  }

  const handleDisputeDraftChange = (shortRef: string, patch: Partial<DisputeDraftFields>) => {
    setDisputeDrafts((prev) => {
      const current = prev[shortRef] ?? { deliveryProofRef: '', evidenceSummary: '' }
      return { ...prev, [shortRef]: { ...current, ...patch } }
    })
    setDisputeFieldErrors((prev) => {
      const curErr = prev[shortRef]
      if (!curErr) return prev
      const nextErr = { ...curErr }
      if (patch.deliveryProofRef !== undefined) delete nextErr.deliveryProofRef
      if (patch.evidenceSummary !== undefined) delete nextErr.evidenceSummary
      return { ...prev, [shortRef]: nextErr }
    })
  }

  const handleSubmitDisputeEvidence = async (caseItem: NormalizedDisputeCase) => {
    if (caseItem.isDeadlinePassed || !caseItem.canSubmitEvidence) {
      return
    }
    const draft = disputeDrafts[caseItem.shortRef] ?? { deliveryProofRef: '', evidenceSummary: '' }
    const checked = validateDisputeEvidenceInput(caseItem, draft)
    if (!checked.ok) {
      if (checked.fieldErrors) {
        setDisputeFieldErrors((prev) => ({ ...prev, [caseItem.shortRef]: checked.fieldErrors ?? {} }))
      } else {
        setDisputeFieldErrors((prev) => ({
          ...prev,
          [caseItem.shortRef]: {
            deliveryProofRef: draft.deliveryProofRef.trim().length < 3 ? 'PROOF_REQUIRED' : undefined,
            evidenceSummary: draft.evidenceSummary.trim().length < 8 ? 'SUMMARY_TOO_SHORT' : undefined,
          },
        }))
      }
      return
    }

    if (!runtimeFetch) return
    setSubmittingDisputeRef(caseItem.shortRef)
    setDisputePendingMap((prev) => ({ ...prev, [caseItem.shortRef]: false }))
    setDisputeSubmitErrors((prev) => {
      const next = { ...prev }
      delete next[caseItem.shortRef]
      return next
    })

    try {
      const res = await runtimeFetch('/api/merchant/disputes/evidence-queue', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify({
          caseRef: caseItem.shortRef,
          deliveryProofRef: checked.deliveryProofRef,
          evidenceSummary: checked.evidenceSummary,
        }),
      })

      if (res.status === 401 || res.status === 403) {
        setHttpForbidden(true)
        return
      }
      if (res.status === 404 || res.status === 501) {
        setDisputePendingMap((prev) => ({ ...prev, [caseItem.shortRef]: true }))
        return
      }
      if (!res.ok) {
        setDisputeSubmitErrors((prev) => ({ ...prev, [caseItem.shortRef]: copy.disputes.form.errors.SUBMIT_FAILED }))
        return
      }

      let body: unknown = {}
      try {
        body = await res.json()
      } catch {
        body = {}
      }
      const rawReceiptRef = isPlainRecord(body) && typeof body.receiptRef === 'string' ? body.receiptRef : undefined
      const rawSubmittedAt = isPlainRecord(body) && typeof body.submittedAt === 'string' ? body.submittedAt : new Date().toISOString()

      const applied = applyDisputeEvidenceSubmission(caseItem, {
        deliveryProofRef: checked.deliveryProofRef,
        evidenceSummary: checked.evidenceSummary,
        submittedAt: rawSubmittedAt,
        receiptRef: rawReceiptRef,
      })

      if (applied.ok) {
        setDisputes((prev) => prev.map((item) => (item.shortRef === caseItem.shortRef ? applied.caseItem : item)))
        setLatestDisputeReceipt(applied.receipt)
      }
    } catch {
      setDisputeSubmitErrors((prev) => ({ ...prev, [caseItem.shortRef]: copy.disputes.form.errors.SUBMIT_FAILED }))
    } finally {
      setSubmittingDisputeRef(null)
    }
  }

  const handleWriteOffBankSlip = async (slip: NormalizedBankSlipMatch) => {
    if (!slip.canManualWriteOff || slip.blockReason !== 'NONE') {
      return
    }
    const note = slipNotes[slip.shortRef] ?? ''
    const checked = validateBankSlipWriteOff(slip, note)
    if (!checked.ok) {
      setSlipNoteErrors((prev) => ({ ...prev, [slip.shortRef]: true }))
      return
    }
    if (!runtimeFetch) return

    setWritingOffSlipRef(slip.shortRef)
    setBankSlipWriteBackendPending(false)
    setBankSlipWriteError(null)

    try {
      const res = await runtimeFetch('/api/finance/bank-slips', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify({
          slipRef: slip.shortRef,
          amountMinor: String(slip.slipAmountMinor),
          currency: slip.slipCurrency,
          note: checked.cleanNote,
        }),
      })

      if (res.status === 401 || res.status === 403) {
        setHttpForbidden(true)
        return
      }
      if (res.status === 404 || res.status === 501) {
        setBankSlipWriteBackendPending(true)
        return
      }
      if (!res.ok) {
        const refusal = (await res.json().catch(() => null)) as { reason?: string } | null
        setBankSlipWriteError(
          refusal?.reason === 'over_due'
            ? copy.bankSlips.overDue
            : refusal?.reason === 'request_refunded'
              ? copy.bankSlips.refunded
              : copy.bankSlips.submitFailed,
        )
        return
      }

      let body: unknown = {}
      try {
        body = await res.json()
      } catch {
        body = {}
      }
      const rawReceiptRef = isPlainRecord(body) && typeof body.receiptRef === 'string' ? body.receiptRef : undefined
      const rawReconciledAt = isPlainRecord(body) && typeof body.reconciledAt === 'string' ? body.reconciledAt : new Date().toISOString()

      const applied = applyBankSlipWriteOff(slip, {
        note: checked.cleanNote,
        reconciledAt: rawReconciledAt,
        receiptRef: rawReceiptRef,
      })
      if (applied.ok) {
        setBankSlips((prev) => prev.map((row) => (row.shortRef === slip.shortRef ? applied.item : row)))
        setLatestBankSlipReceipt(applied.receipt)
      }
    } catch {
      setBankSlipWriteError(copy.bankSlips.submitFailed)
    } finally {
      setWritingOffSlipRef(null)
    }
  }

  const handleRefundDraftChange = (shortRef: string, patch: Partial<RefundDraftFields>) => {
    setRefundDrafts((prev) => {
      const cur = prev[shortRef] ?? { rawMajor: '', reason: '' }
      return { ...prev, [shortRef]: { ...cur, ...patch } }
    })
    setRefundFieldErrors((prev) => {
      const curErr = prev[shortRef]
      if (!curErr) return prev
      const nextErr = { ...curErr }
      if (patch.rawMajor !== undefined) delete nextErr.amount
      if (patch.reason !== undefined) delete nextErr.reason
      return { ...prev, [shortRef]: nextErr }
    })
  }

  const handleOpenRefundDialog = (payment: NormalizedRefundablePayment) => {
    if (payment.status !== 'refundable') return
    const draft = refundDrafts[payment.shortRef] ?? { rawMajor: '', reason: '' }
    const checked = validateRefundPreDialogInput({
      payment,
      rawMajor: draft.rawMajor,
      reason: draft.reason,
    })
    if (!checked.ok) {
      setRefundFieldErrors((prev) => ({ ...prev, [payment.shortRef]: checked.errors }))
      return
    }
    setRefundBackendPending(false)
    setDialogAuthConfirmed(false)
    setDialogAuthError(null)
    setDialogSubmitError(null)
    setStepUp(null)
    setDialogTarget({
      payment,
      requestedMinor: checked.refundMinor,
      remainingAfterRefundMinor: checked.remainingAfterRefundMinor,
      cleanReason: checked.cleanReason,
    })
  }

  const handleConfirmRefundInDialog = async () => {
    if (!dialogTarget) return
    const draft = refundDrafts[dialogTarget.payment.shortRef] ?? {
      rawMajor: formatMinorToPlainMajor(dialogTarget.requestedMinor, dialogTarget.payment.currency),
      reason: dialogTarget.cleanReason,
    }
    const checked = validateRefundDialogSubmission({
      payment: dialogTarget.payment,
      rawMajor: draft.rawMajor,
      reason: draft.reason,
      authConfirmed: dialogAuthConfirmed,
    })
    if (!checked.ok) {
      setDialogAuthError(checked.errors.authConfirmed ?? null)
      return
    }
    if (!runtimeFetch) return

    setSubmittingRefund(true)
    setDialogAuthError(null)
    setDialogSubmitError(null)

    try {
      const res = await runtimeFetch('/api/finance/refunds', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(stepUp?.code ? { 'X-Step-Up-Code': stepUp.code.trim() } : {}) },
        cache: 'no-store',
        body: JSON.stringify({
          paymentRef: dialogTarget.payment.shortRef,
          amountMinor: String(checked.refundMinor),
          currency: dialogTarget.payment.currency,
          reason: checked.cleanReason,
        }),
      })

      if (res.status === 401 || res.status === 403) {
        setDialogTarget(null)
        setHttpForbidden(true)
        return
      }
      if (res.status === 404 || res.status === 501) {
        setDialogTarget(null)
        setRefundBackendPending(true)
        return
      }
      if (res.status === 428 || res.status === 429) {
        const asked: unknown = await res.json().catch(() => null)
        const reason = isPlainRecord(asked) && typeof asked.reason === 'string' ? asked.reason : 'code_required'
        setStepUp({ reason: reason in copy.refunds.dialog.codeErrors ? (reason as RefundStepUpReason) : 'code_required', code: '' })
        return
      }
      if (!res.ok) {
        setDialogSubmitError(copy.refunds.dialog.submitFailed)
        return
      }

      let body: unknown = {}
      try {
        body = await res.json()
      } catch {
        body = {}
      }
      const rawRefundRef = isPlainRecord(body) && typeof body.refundRef === 'string' ? toShortFinanceRef(body.refundRef, 'RFD') : undefined
      const rawRequestedAt = isPlainRecord(body) && typeof body.requestedAt === 'string' ? body.requestedAt : new Date().toISOString()

      const applied = applyRefundSubmissionAwaitingReceipt(dialogTarget.payment, {
        refundMinor: checked.refundMinor,
        reason: checked.cleanReason,
        requestedAt: rawRequestedAt,
        refundRef: rawRefundRef,
      })
      if (applied.ok) {
        setRefundablePayments((prev) => prev.map((item) => (item.shortRef === dialogTarget.payment.shortRef ? applied.payment : item)))
        setLatestRefundReceipt(applied.receipt)
        setDialogTarget(null)
      }
    } catch {
      setDialogSubmitError(copy.refunds.dialog.submitFailed)
    } finally {
      setSubmittingRefund(false)
    }
  }

  const isAnyLoading = disputePhase === 'loading' || bankSlipPhase === 'loading' || refundPhase === 'loading'

  return (
    <div data-workbench="finance-dispute-bankslip" className="min-w-0 space-y-6">
      {/* 顶栏工作区与手动刷新 */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="inline-flex items-center rounded-[var(--radius-pill)] border border-line bg-surface-muted px-2.5 py-1 font-mono text-xs text-ink-muted">
            {copy.headerBar.workspaceRefLabel}: {safeWorkspaceRef}
          </span>
          <span className="inline-flex items-center rounded-[var(--radius-pill)] border border-brand/25 bg-brand-soft px-2.5 py-1 text-xs font-medium text-brand">
            {copy.headerBar.roleBadgeLabel}
          </span>
        </div>
        <Button type="button" variant="outline" disabled={isAnyLoading} onClick={() => void loadFinanceQueues()} className="min-h-11">
          {isAnyLoading ? copy.headerBar.refreshingBtn : copy.headerBar.refreshAllBtn}
        </Button>
      </div>

      {/* 1. 拒付举证与裁决进度面板 */}
      <section
        aria-labelledby={disputesHeadingId}
        className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:p-5"
      >
        <div className="space-y-1">
          <h2 id={disputesHeadingId} className="type-h2 text-ink">
            {copy.disputes.heading}
          </h2>
          <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.disputes.description}</p>
        </div>

        {!pspDisputeConnected ? (
          <div data-notice="ruling-manual-only" className="space-y-1 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-3.5">
            <p className="text-sm font-medium text-warn">{copy.disputes.manualRulingNoticeTitle}</p>
            <p className="text-xs leading-5 text-ink [overflow-wrap:anywhere]">{copy.disputes.manualRulingNoticeBody}</p>
          </div>
        ) : null}

        {latestDisputeReceipt ? (
          <div data-section="dispute-evidence-receipt" role="status" className="space-y-3 rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft p-4">
            <div className="space-y-1">
              <span className="inline-flex items-center rounded-[var(--radius-pill)] border border-ok/30 bg-surface px-2.5 py-0.5 text-xs font-medium text-ok">
                {copy.disputes.receipt.badge}
              </span>
              <p className="text-sm font-semibold text-ink">{copy.disputes.receipt.title}</p>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <DataRow label={copy.disputes.receipt.receiptRefLabel} value={latestDisputeReceipt.receiptRef} />
              <DataRow label={copy.disputes.receipt.caseRefLabel} value={latestDisputeReceipt.caseShortRef} />
              <DataRow label={copy.disputes.receipt.proofRefLabel} value={latestDisputeReceipt.deliveryProofRef} />
              <DataRow
                label={copy.disputes.receipt.submittedAtLabel}
                value={<ReaderTime value={formatUtcTimestamp(latestDisputeReceipt.submittedAt, locale, latestDisputeReceipt.submittedAt)} />}
              />
            </div>
            {latestDisputeReceipt.manualRulingOnly ? (
              <p className="text-xs text-ink-muted [overflow-wrap:anywhere]">{copy.disputes.receipt.manualHonestyNote}</p>
            ) : null}
          </div>
        ) : null}

        {disputePhase === 'loading' ? (
          <p role="status" className="text-sm text-ink-muted">
            {copy.disputes.loading}
          </p>
        ) : disputePhase === 'backend_pending' ? (
          <div data-state="disputes-backend-pending" className="space-y-1 rounded-[var(--radius-control)] border border-line bg-surface-muted p-4">
            <p className="text-sm font-medium text-ink">{copy.disputes.backendPendingTitle}</p>
            <p className="text-xs text-ink-muted">{copy.disputes.backendPendingBody}</p>
          </div>
        ) : disputePhase === 'error' ? (
          <p role="alert" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3.5 text-sm text-danger">
            {copy.disputes.loadError}
          </p>
        ) : disputes.length === 0 ? (
          <p role="status" className="rounded-[var(--radius-control)] border border-line bg-canvas p-4 text-sm text-ink-muted">
            {copy.disputes.empty}
          </p>
        ) : (
          <div className="space-y-4">
            {disputesHasMore ? (
              <p role="status" className="text-xs text-ink-muted">
                {copy.disputes.hasMoreNotice}
              </p>
            ) : null}

            {disputes.map((caseItem) => {
              const draft = disputeDrafts[caseItem.shortRef] ?? {
                deliveryProofRef: caseItem.deliveryProofRef,
                evidenceSummary: caseItem.evidenceSummary,
              }
              const fieldErrs = disputeFieldErrors[caseItem.shortRef] ?? {}
              const proofErrMsg = fieldErrs.deliveryProofRef ? copy.disputes.form.errors[fieldErrs.deliveryProofRef] : null
              const summaryErrMsg = fieldErrs.evidenceSummary ? copy.disputes.form.errors[fieldErrs.evidenceSummary] : null
              const submitErrMsg = disputeSubmitErrors[caseItem.shortRef] ?? null
              const isBackendPending = Boolean(disputePendingMap[caseItem.shortRef])
              const isSubmitting = submittingDisputeRef === caseItem.shortRef

              const proofInputId = `${baseId}-proof-${caseItem.shortRef}`
              const proofHintId = `${proofInputId}-hint`
              const proofErrId = `${proofInputId}-error`
              const summaryInputId = `${baseId}-summary-${caseItem.shortRef}`
              const summaryHintId = `${summaryInputId}-hint`
              const summaryErrId = `${summaryInputId}-error`

              return (
                <article
                  key={caseItem.shortRef}
                  data-dispute-card=""
                  data-dispute-ref={caseItem.shortRef}
                  data-dispute-phase={caseItem.phase}
                  data-ruling-status={caseItem.rulingStatus}
                  className="space-y-4 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`inline-flex items-center rounded-[var(--radius-pill)] border px-2.5 py-0.5 text-xs font-medium ${RULING_BADGE_CLASS[caseItem.rulingStatus]}`}
                        >
                          {copy.disputes.rulingStatuses[caseItem.rulingStatus]}
                        </span>
                        <span className="font-mono text-xs text-ink-muted">
                          {copy.disputes.caseRefLabel}: {caseItem.shortRef}
                        </span>
                      </div>
                      <h3 className="text-base font-semibold text-ink [overflow-wrap:anywhere]">{caseItem.orderLabel}</h3>
                      <p className="text-xs text-ink-muted [overflow-wrap:anywhere]">{copy.disputes.rulingDescriptions[caseItem.rulingStatus]}</p>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <DataRow
                      label={copy.disputes.amountLabel}
                      value={caseItem.amountMinor !== null ? formatMinorAmount(caseItem.amountMinor, caseItem.currency, locale) : '—'}
                    />
                    <DataRow
                      label={copy.disputes.deadlineLabel}
                      value={
                        caseItem.evidenceDueAt ? (
                          <time dateTime={caseItem.evidenceDueAt}>
                            <ReaderTime value={formatUtcTimestamp(caseItem.evidenceDueAt, locale, copy.disputes.noDeadline)} />
                          </time>
                        ) : (
                          copy.disputes.noDeadline
                        )
                      }
                    />
                  </div>

                  {/* 证据清单 */}
                  <div className="space-y-2 rounded-[var(--radius-control)] border border-line bg-surface p-3.5">
                    <p className="text-xs font-semibold text-ink-muted">{copy.disputes.checklistHeading}</p>
                    <DisputeChecklistList entries={caseItem.checklist} copy={copy} />
                  </div>

                  {/* 已过机构截止时间强拦截 */}
                  {caseItem.phase === 'deadline_passed' ? (
                    <div className="space-y-3">
                      <div
                        data-deadline-passed-alert=""
                        role="status"
                        className="space-y-1 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3.5"
                      >
                        <p className="text-sm font-semibold text-danger">{copy.disputes.deadlinePassedAlertTitle}</p>
                        <p className="text-xs leading-5 text-ink [overflow-wrap:anywhere]">{copy.disputes.deadlinePassedAlertBody}</p>
                      </div>
                      <Button type="button" variant="outline" data-action="submit-dispute-evidence" disabled className="min-h-11">
                        {copy.disputes.form.lockedDeadlineBtn}
                      </Button>
                    </div>
                  ) : null}

                  {/* 可补传态：签收证明与举证摘要提交表单 */}
                  {caseItem.phase === 'actionable' ? (
                    <form
                      noValidate
                      onSubmit={(e) => {
                        e.preventDefault()
                        void handleSubmitDisputeEvidence(caseItem)
                      }}
                      className="space-y-3 rounded-[var(--radius-control)] border border-line bg-surface p-4"
                    >
                      <div className="flex min-w-0 flex-col gap-1.5">
                        <label htmlFor={proofInputId} className="text-sm font-medium text-ink">
                          {copy.disputes.form.proofLabel}
                        </label>
                        <p id={proofHintId} className="text-xs text-ink-muted">
                          {copy.disputes.form.proofHint}
                        </p>
                        <input
                          id={proofInputId}
                          name="deliveryProofRef"
                          type="text"
                          maxLength={200}
                          value={draft.deliveryProofRef}
                          disabled={isSubmitting}
                          placeholder={copy.disputes.form.proofPlaceholder}
                          autoCorrect="off"
                          autoCapitalize="none"
                          spellCheck={false}
                          aria-invalid={proofErrMsg ? 'true' : 'false'}
                          aria-describedby={proofErrMsg ? `${proofHintId} ${proofErrId}` : proofHintId}
                          onChange={(e) => handleDisputeDraftChange(caseItem.shortRef, { deliveryProofRef: e.target.value })}
                          className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2 text-sm text-ink placeholder:text-ink-subtle hover:border-line-strong focus-visible:border-brand aria-[invalid=true]:border-danger"
                        />
                        {proofErrMsg ? (
                          <p id={proofErrId} role="alert" className="text-xs text-danger">
                            {proofErrMsg}
                          </p>
                        ) : null}
                      </div>

                      <div className="flex min-w-0 flex-col gap-1.5">
                        <label htmlFor={summaryInputId} className="text-sm font-medium text-ink">
                          {copy.disputes.form.summaryLabel}
                        </label>
                        <p id={summaryHintId} className="text-xs text-ink-muted">
                          {copy.disputes.form.summaryHint}
                        </p>
                        <textarea
                          id={summaryInputId}
                          name="evidenceSummary"
                          rows={3}
                          maxLength={500}
                          value={draft.evidenceSummary}
                          disabled={isSubmitting}
                          placeholder={copy.disputes.form.summaryPlaceholder}
                          aria-invalid={summaryErrMsg ? 'true' : 'false'}
                          aria-describedby={summaryErrMsg ? `${summaryHintId} ${summaryErrId}` : summaryHintId}
                          onChange={(e) => handleDisputeDraftChange(caseItem.shortRef, { evidenceSummary: e.target.value })}
                          className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2 text-sm text-ink placeholder:text-ink-subtle hover:border-line-strong focus-visible:border-brand aria-[invalid=true]:border-danger"
                        />
                        {summaryErrMsg ? (
                          <p id={summaryErrId} role="alert" className="text-xs text-danger">
                            {summaryErrMsg}
                          </p>
                        ) : null}
                      </div>

                      {isBackendPending ? (
                        <div
                          data-dispute-backend-pending=""
                          role="status"
                          className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-3 text-xs text-warn"
                        >
                          {copy.disputes.form.submitBackendPending}
                        </div>
                      ) : null}

                      {submitErrMsg ? (
                        <p role="alert" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3 text-xs text-danger">
                          {submitErrMsg}
                        </p>
                      ) : null}

                      <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                        <Button type="submit" data-action="submit-dispute-evidence" disabled={isSubmitting} className="min-h-11">
                          {isSubmitting ? copy.disputes.form.submittingBtn : copy.disputes.form.submitBtn}
                        </Button>
                      </div>
                    </form>
                  ) : null}
                </article>
              )
            })}
          </div>
        )}
      </section>

      {/* 2. 银行水单与入账流水匹配面板 */}
      <section
        aria-labelledby={bankSlipsHeadingId}
        className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:p-5"
      >
        <div className="space-y-1">
          <h2 id={bankSlipsHeadingId} className="type-h2 text-ink">
            {copy.bankSlips.heading}
          </h2>
          <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.bankSlips.description}</p>
        </div>

        {latestBankSlipReceipt ? (
          <div data-section="bankslip-writeoff-receipt" role="status" className="space-y-3 rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft p-4">
            <div className="space-y-1">
              <span className="inline-flex items-center rounded-[var(--radius-pill)] border border-ok/30 bg-surface px-2.5 py-0.5 text-xs font-medium text-ok">
                {copy.bankSlips.receipt.badge}
              </span>
              <p className="text-sm font-semibold text-ink">{copy.bankSlips.receipt.title}</p>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <DataRow label={copy.bankSlips.receipt.receiptRefLabel} value={latestBankSlipReceipt.receiptRef} />
              <DataRow label={copy.bankSlips.receipt.slipRefLabel} value={latestBankSlipReceipt.slipShortRef} />
              <DataRow
                label={copy.bankSlips.receipt.reconciledAmountLabel}
                value={formatMinorAmount(latestBankSlipReceipt.reconciledAmountMinor, latestBankSlipReceipt.currency, locale)}
              />
              <DataRow
                label={copy.bankSlips.receipt.reconciledAtLabel}
                value={<ReaderTime value={formatUtcTimestamp(latestBankSlipReceipt.reconciledAt, locale, latestBankSlipReceipt.reconciledAt)} />}
              />
              <DataRow label={copy.bankSlips.receipt.noteLabel} value={latestBankSlipReceipt.note} className="sm:col-span-2" />
            </div>
          </div>
        ) : null}

        {bankSlipWriteBackendPending ? (
          <div
            data-bankslip-backend-pending=""
            role="status"
            className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-3.5 text-xs text-warn"
          >
            {copy.bankSlips.submitBackendPending}
          </div>
        ) : null}

        {bankSlipWriteError ? (
          <p role="alert" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3.5 text-xs text-danger">
            {bankSlipWriteError}
          </p>
        ) : null}

        {bankSlipPhase === 'loading' ? (
          <p role="status" className="text-sm text-ink-muted">
            {copy.bankSlips.loading}
          </p>
        ) : bankSlipPhase === 'backend_pending' ? (
          <div data-state="bankslips-backend-pending" className="space-y-1 rounded-[var(--radius-control)] border border-line bg-surface-muted p-4">
            <p className="text-sm font-medium text-ink">{copy.bankSlips.backendPendingTitle}</p>
            <p className="text-xs text-ink-muted">{copy.bankSlips.backendPendingBody}</p>
          </div>
        ) : bankSlipPhase === 'error' ? (
          <p role="alert" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3.5 text-sm text-danger">
            {copy.bankSlips.loadError}
          </p>
        ) : bankSlips.length === 0 ? (
          <p role="status" className="rounded-[var(--radius-control)] border border-line bg-canvas p-4 text-sm text-ink-muted">
            {copy.bankSlips.empty}
          </p>
        ) : (
          <div className="w-full min-w-0 overflow-x-auto rounded-[var(--radius-control)] border border-line bg-canvas">
            <table data-slot="bank-slips-table" className="block w-full min-w-0 border-collapse text-left md:table">
              <caption id={bankSlipsCaptionId} className="sr-only">
                {copy.bankSlips.table.caption}
              </caption>
              <thead className="hidden border-b border-line bg-surface-muted md:table-header-group">
                <tr>
                  <th scope="col" className="px-4 py-3 text-xs font-semibold text-ink-muted">
                    {copy.bankSlips.table.colSlipOrder}
                  </th>
                  <th scope="col" className="px-4 py-3 text-xs font-semibold text-ink-muted">
                    {copy.bankSlips.table.colPayerRef}
                  </th>
                  <th scope="col" className="px-4 py-3 text-xs font-semibold text-ink-muted">
                    {copy.bankSlips.table.colAmounts}
                  </th>
                  <th scope="col" className="px-4 py-3 text-xs font-semibold text-ink-muted">
                    {copy.bankSlips.table.colStatusReason}
                  </th>
                  <th scope="col" className="px-4 py-3 text-xs font-semibold text-ink-muted">
                    {copy.bankSlips.table.colAction}
                  </th>
                </tr>
              </thead>
              <tbody className="block divide-y divide-line md:table-row-group">
                {bankSlips.map((slip) => {
                  const noteVal = slipNotes[slip.shortRef] ?? ''
                  const hasNoteErr = Boolean(slipNoteErrors[slip.shortRef])
                  const noteInputId = `${baseId}-slip-note-${slip.shortRef}`
                  const noteErrId = `${noteInputId}-error`
                  const isWritingOff = writingOffSlipRef === slip.shortRef

                  return (
                    <tr
                      key={slip.shortRef}
                      data-slot="bank-slip-row"
                      data-slip-ref={slip.shortRef}
                      data-block-reason={slip.blockReason}
                      className="block space-y-2.5 p-4 hover:bg-surface-hover md:table-row md:space-y-0 md:p-0"
                    >
                      <th scope="row" className="block min-w-0 align-top font-normal md:table-cell md:px-4 md:py-3.5">
                        <span className="mb-0.5 block text-xs font-medium text-ink-muted md:hidden">{copy.bankSlips.table.colSlipOrder}</span>
                        <div className="space-y-1">
                          <span className="block font-mono text-sm font-medium text-ink">{slip.shortRef}</span>
                          <span className="block font-mono text-xs text-ink-muted">{slip.orderShortRef}</span>
                        </div>
                      </th>

                      <td className="block min-w-0 align-top md:table-cell md:px-4 md:py-3.5">
                        <span className="mb-0.5 block text-xs font-medium text-ink-muted md:hidden">{copy.bankSlips.table.colPayerRef}</span>
                        <div className="space-y-1">
                          <span className="block text-sm font-medium text-ink [overflow-wrap:anywhere]">{slip.payerName}</span>
                          <span className="block font-mono text-xs text-ink-muted [overflow-wrap:anywhere]">{slip.bankReference}</span>
                        </div>
                      </td>

                      <td className="block min-w-0 align-top md:table-cell md:px-4 md:py-3.5">
                        <span className="mb-0.5 block text-xs font-medium text-ink-muted md:hidden">{copy.bankSlips.table.colAmounts}</span>
                        <div className="space-y-1 text-xs tabular-nums">
                          <p className="text-ink">
                            {copy.bankSlips.table.slipAmountPrefix}:{' '}
                            <span className="font-semibold">{formatMinorAmount(slip.slipAmountMinor, slip.slipCurrency, locale)}</span>
                          </p>
                          <p className="text-ink">
                            {copy.bankSlips.table.ledgerAmountPrefix}:{' '}
                            <span className="font-semibold">
                              {slip.ledgerAmountMinor !== null && slip.ledgerCurrency
                                ? formatMinorAmount(slip.ledgerAmountMinor, slip.ledgerCurrency, locale)
                                : copy.bankSlips.table.ledgerPendingText}
                            </span>
                          </p>
                          {slip.signedDeltaMinor !== null ? (
                            <p className={slip.signedDeltaMinor === 0n ? 'text-ok' : 'font-medium text-danger'}>
                              {slip.signedDeltaMinor === 0n
                                ? copy.bankSlips.table.exactMatchText
                                : `${copy.bankSlips.table.deltaPrefix}: ${formatMinorAmount(slip.signedDeltaMinor, slip.slipCurrency, locale)}`}
                            </p>
                          ) : null}
                        </div>
                      </td>

                      <td className="block min-w-0 align-top md:table-cell md:px-4 md:py-3.5">
                        <span className="mb-0.5 block text-xs font-medium text-ink-muted md:hidden">{copy.bankSlips.table.colStatusReason}</span>
                        <span
                          data-slot="block-reason-badge"
                          className={`inline-flex items-center rounded-[var(--radius-control)] border px-2.5 py-1 text-xs font-medium [overflow-wrap:anywhere] ${BLOCK_REASON_BADGE_CLASS[slip.blockReason]}`}
                        >
                          {copy.bankSlips.blockReasons[slip.blockReason]}
                        </span>
                      </td>

                      <td className="block min-w-0 align-top md:table-cell md:px-4 md:py-3.5">
                        <span className="mb-0.5 block text-xs font-medium text-ink-muted md:hidden">{copy.bankSlips.table.colAction}</span>
                        {slip.canManualWriteOff ? (
                          <div className="min-w-0 space-y-2">
                            <div className="flex min-w-0 flex-col gap-1">
                              <label htmlFor={noteInputId} className="text-xs font-medium text-ink">
                                {copy.bankSlips.table.noteLabel}
                              </label>
                              <input
                                id={noteInputId}
                                name="writeOffNote"
                                type="text"
                                maxLength={1000}
                                value={noteVal}
                                disabled={isWritingOff}
                                placeholder={copy.bankSlips.table.notePlaceholder}
                                aria-invalid={hasNoteErr ? 'true' : 'false'}
                                aria-describedby={hasNoteErr ? noteErrId : undefined}
                                onChange={(e) => {
                                  const val = e.target.value
                                  setSlipNotes((prev) => ({ ...prev, [slip.shortRef]: val }))
                                  if (hasNoteErr) {
                                    setSlipNoteErrors((prev) => ({ ...prev, [slip.shortRef]: false }))
                                  }
                                }}
                                className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-xs text-ink placeholder:text-ink-subtle hover:border-line-strong focus-visible:border-brand aria-[invalid=true]:border-danger"
                              />
                              {hasNoteErr ? (
                                <p id={noteErrId} role="alert" className="text-xs text-danger">
                                  {copy.bankSlips.table.noteError}
                                </p>
                              ) : null}
                            </div>
                            <Button
                              type="button"
                              size="sm"
                              data-action="writeoff-bankslip"
                              disabled={isWritingOff}
                              onClick={() => void handleWriteOffBankSlip(slip)}
                              className="min-h-11"
                            >
                              {isWritingOff ? copy.bankSlips.table.writingOffBtn : copy.bankSlips.table.writeOffBtn}
                            </Button>
                          </div>
                        ) : (
                          <div className="space-y-1.5">
                            {slip.writeOffNote ? <p className="text-xs text-ink-muted [overflow-wrap:anywhere]">{slip.writeOffNote}</p> : null}
                            <Button type="button" variant="outline" size="sm" data-action="writeoff-bankslip" disabled className="min-h-11">
                              {copy.bankSlips.table.writeOffBlockedBtn}
                            </Button>
                          </div>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* 3. 退款金额与原路授权检查面板 */}
      <section
        aria-labelledby={refundsHeadingId}
        className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:p-5"
      >
        <div className="space-y-1">
          <h2 id={refundsHeadingId} className="type-h2 text-ink">
            {copy.refunds.heading}
          </h2>
          <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.refunds.description}</p>
        </div>

        {refundBackendPending ? (
          <div
            data-refund-backend-pending=""
            role="status"
            className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-3.5 text-xs text-warn"
          >
            {copy.refunds.backendPendingNotice}
          </div>
        ) : null}

        {latestRefundReceipt ? (
          <div
            data-section="refund-awaiting-receipt"
            role="status"
            className="space-y-3 rounded-[var(--radius-control)] border border-info/30 bg-info-soft p-4"
          >
            <div className="space-y-1">
              <span className="inline-flex items-center rounded-[var(--radius-pill)] border border-info/30 bg-surface px-2.5 py-0.5 text-xs font-medium text-info">
                {copy.refunds.awaitingReceipt.badge}
              </span>
              <p className="text-sm font-semibold text-ink">{copy.refunds.awaitingReceipt.title}</p>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <DataRow label={copy.refunds.awaitingReceipt.refundRefLabel} value={latestRefundReceipt.refundRef} />
              <DataRow label={copy.refunds.awaitingReceipt.paymentRefLabel} value={latestRefundReceipt.paymentShortRef} />
              <DataRow
                label={copy.refunds.awaitingReceipt.refundAmountLabel}
                value={formatMinorAmount(latestRefundReceipt.refundMinor, latestRefundReceipt.currency, locale)}
              />
              <DataRow
                label={copy.refunds.awaitingReceipt.requestedAtLabel}
                value={<ReaderTime value={formatUtcTimestamp(latestRefundReceipt.requestedAt, locale, latestRefundReceipt.requestedAt)} />}
              />
            </div>
            <p className="text-xs leading-5 text-ink [overflow-wrap:anywhere]">{copy.refunds.awaitingReceipt.honestyDisclaimer}</p>
          </div>
        ) : null}

        {refundPhase === 'loading' ? (
          <p role="status" className="text-sm text-ink-muted">
            {copy.refunds.loading}
          </p>
        ) : refundPhase === 'error' ? (
          <p role="alert" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3.5 text-sm text-danger">
            {copy.refunds.loadError}
          </p>
        ) : refundablePayments.length === 0 ? (
          <p role="status" className="rounded-[var(--radius-control)] border border-line bg-canvas p-4 text-sm text-ink-muted">
            {copy.refunds.empty}
          </p>
        ) : (
          <div className="space-y-4">
            {refundsHaveMore ? (
              <p role="status" className="text-xs text-ink-muted">
                {copy.refunds.hasMoreNotice}
              </p>
            ) : null}
            {refundablePayments.map((payment) => {
              const draft = refundDrafts[payment.shortRef] ?? { rawMajor: '', reason: '' }
              const draftEval = evaluateRefundAmountDraft(draft.rawMajor, payment)
              const isOverLimit = draftEval.state === 'over_limit'
              const storedErrors = refundFieldErrors[payment.shortRef] ?? {}
              const activeAmountErr: RefundValidationErrorCode | null = isOverLimit ? 'EXCEEDS_REFUNDABLE_BALANCE' : (storedErrors.amount ?? null)
              const activeReasonErr: RefundValidationErrorCode | null = storedErrors.reason ?? null

              const amountInputId = `${baseId}-refund-amount-${payment.shortRef}`
              const amountHintId = `${amountInputId}-hint`
              const overlimitAlertId = `${amountInputId}-overlimit`
              const amountErrId = `${amountInputId}-error`
              const reasonInputId = `${baseId}-refund-reason-${payment.shortRef}`
              const reasonHintId = `${reasonInputId}-hint`
              const reasonErrId = `${reasonInputId}-error`

              return (
                <article
                  key={payment.shortRef}
                  data-refund-card=""
                  data-payment-ref={payment.shortRef}
                  data-refund-status={payment.status}
                  className="space-y-4 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`inline-flex items-center rounded-[var(--radius-pill)] border px-2.5 py-0.5 text-xs font-medium ${
                            payment.status === 'awaiting_issuer_receipt' ? 'border-info/30 bg-info-soft text-info' : 'border-ok/30 bg-ok-soft text-ok'
                          }`}
                        >
                          {copy.refunds.statusBadges[payment.status]}
                        </span>
                        <span className="font-mono text-xs text-ink-muted">{payment.shortRef}</span>
                      </div>
                      <h3 className="text-base font-semibold text-ink [overflow-wrap:anywhere]">{shownPaymentLabel(payment.orderTitle, locale)}</h3>
                      {payment.buyerLabel ? <p className="text-xs text-ink-muted [overflow-wrap:anywhere]">{payment.buyerLabel}</p> : null}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
                    <DataRow label={copy.refunds.capturedLabel} value={formatMinorAmount(payment.capturedMinor, payment.currency, locale)} />
                    <DataRow label={copy.refunds.alreadyRefundedLabel} value={formatMinorAmount(payment.alreadyRefundedMinor, payment.currency, locale)} />
                    <DataRow label={copy.refunds.pendingRefundLabel} value={formatMinorAmount(payment.pendingRefundMinor, payment.currency, locale)} />
                    <DataRow label={copy.refunds.refundableBalanceLabel} value={formatMinorAmount(payment.refundableBalanceMinor, payment.currency, locale)} />
                  </div>

                  {payment.status === 'awaiting_issuer_receipt' ? (
                    <div className="rounded-[var(--radius-control)] border border-info/30 bg-info-soft p-3.5 text-xs text-info">
                      {copy.refunds.form.awaitingLockedNotice}
                    </div>
                  ) : (
                    <div className="space-y-3 rounded-[var(--radius-control)] border border-line bg-surface p-4">
                      <div className="flex min-w-0 flex-col gap-1.5">
                        <label htmlFor={amountInputId} className="text-sm font-medium text-ink">
                          {copy.refunds.form.amountLabel} ({payment.currency})
                        </label>
                        <p id={amountHintId} className="text-xs text-ink-muted">
                          {copy.refunds.form.amountHint}
                        </p>
                        <div className="flex flex-wrap items-center gap-2">
                          <input
                            id={amountInputId}
                            name="refundAmountMajor"
                            type="text"
                            inputMode="decimal"
                            value={draft.rawMajor}
                            aria-invalid={activeAmountErr ? 'true' : 'false'}
                            aria-describedby={
                              isOverLimit ? `${amountHintId} ${overlimitAlertId}` : activeAmountErr ? `${amountHintId} ${amountErrId}` : amountHintId
                            }
                            onChange={(e) => handleRefundDraftChange(payment.shortRef, { rawMajor: e.target.value })}
                            className="ui-interactive min-h-11 min-w-0 flex-1 rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2 text-sm text-ink tabular-nums placeholder:text-ink-subtle hover:border-line-strong focus-visible:border-brand aria-[invalid=true]:border-danger"
                          />
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() =>
                              handleRefundDraftChange(payment.shortRef, {
                                rawMajor: formatMinorToPlainMajor(payment.refundableBalanceMinor, payment.currency),
                              })
                            }
                            className="min-h-11"
                          >
                            {copy.refunds.form.fillMaxBtn}
                          </Button>
                        </div>

                        {isOverLimit ? (
                          <p
                            id={overlimitAlertId}
                            data-refund-overlimit-alert=""
                            role="alert"
                            className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-2.5 text-xs font-medium text-danger"
                          >
                            {copy.refunds.form.overlimitAlertPrefix}
                            {formatMinorAmount(draftEval.excessMinor, payment.currency, locale)}
                            {copy.refunds.form.overlimitAlertSuffix}
                          </p>
                        ) : activeAmountErr ? (
                          <p id={amountErrId} role="alert" className="text-xs text-danger">
                            {copy.refunds.form.errors[activeAmountErr]}
                          </p>
                        ) : null}
                      </div>

                      <div className="flex min-w-0 flex-col gap-1.5">
                        <label htmlFor={reasonInputId} className="text-sm font-medium text-ink">
                          {copy.refunds.form.reasonLabel}
                        </label>
                        <p id={reasonHintId} className="text-xs text-ink-muted">
                          {copy.refunds.form.reasonHint}
                        </p>
                        <input
                          id={reasonInputId}
                          name="refundReason"
                          type="text"
                          maxLength={500}
                          value={draft.reason}
                          placeholder={copy.refunds.form.reasonPlaceholder}
                          aria-invalid={activeReasonErr ? 'true' : 'false'}
                          aria-describedby={activeReasonErr ? `${reasonHintId} ${reasonErrId}` : reasonHintId}
                          onChange={(e) => handleRefundDraftChange(payment.shortRef, { reason: e.target.value })}
                          className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2 text-sm text-ink placeholder:text-ink-subtle hover:border-line-strong focus-visible:border-brand aria-[invalid=true]:border-danger"
                        />
                        {activeReasonErr ? (
                          <p id={reasonErrId} role="alert" className="text-xs text-danger">
                            {copy.refunds.form.errors[activeReasonErr]}
                          </p>
                        ) : null}
                      </div>

                      <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                        <Button type="button" data-action="open-refund-dialog" onClick={() => handleOpenRefundDialog(payment)} className="min-h-11">
                          {copy.refunds.form.openDialogBtn}
                        </Button>
                      </div>
                    </div>
                  )}
                </article>
              )
            })}
          </div>
        )}
      </section>

      <RefundConfirmDialog
        locale={locale}
        copy={copy}
        target={dialogTarget}
        authConfirmed={dialogAuthConfirmed}
        authError={dialogAuthError}
        submitError={dialogSubmitError}
        stepUp={stepUp}
        onChangeStepUpCode={(code) => setStepUp((prev) => (prev ? { ...prev, code } : prev))}
        submitting={submittingRefund}
        onChangeAuthConfirmed={(checked) => {
          setDialogAuthConfirmed(checked)
          if (checked) setDialogAuthError(null)
        }}
        onCancel={() => {
          if (!submittingRefund) {
            setDialogTarget(null)
            setDialogAuthError(null)
            setDialogSubmitError(null)
          }
        }}
        onConfirmRefund={() => void handleConfirmRefundInDialog()}
      />
    </div>
  )
}

function DisputeChecklistList({ entries, copy }: { readonly entries: readonly DisputeChecklistEntry[]; readonly copy: typeof zhMessages }) {
  if (entries.length === 0) {
    return <p className="text-xs text-ink-muted">{copy.disputes.noChecklist}</p>
  }
  const occurrences = new Map<string, number>()
  return (
    <ul className="divide-y divide-line text-xs">
      {entries.map((entry) => {
        const count = (occurrences.get(entry.item) ?? 0) + 1
        occurrences.set(entry.item, count)
        return (
          <li key={`${entry.item}-${count}`} className="flex items-center justify-between gap-3 py-1.5">
            <span className="min-w-0 text-ink [overflow-wrap:anywhere]">{copy.disputes.checklistItems[entry.item]}</span>
            <span className={`shrink-0 font-medium ${entry.status === 'READY' ? 'text-ok' : 'text-warn'}`}>
              <span aria-hidden="true" className={`mr-1.5 inline-block size-1.5 rounded-full ${entry.status === 'READY' ? 'bg-ok' : 'bg-warn'}`} />
              {copy.disputes.checklistStates[entry.status]}
            </span>
          </li>
        )
      })}
    </ul>
  )
}

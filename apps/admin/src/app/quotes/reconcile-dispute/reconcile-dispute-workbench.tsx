'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { Icon } from '@/components/icons'
import { ReaderTime } from '@/components/local-time'
import { Button } from '@/components/ui/button'
import { DataRow } from '@/components/ui/data-row'
import { SkeletonCard, SkeletonLine, SkeletonTable } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { QuotesReconcileDrawer } from './quotes-reconcile-drawer'
import { QuotesRefundDialog } from './quotes-refund-dialog'
import {
  buildRefundPdfHref,
  computeDisputeCountdown,
  type DisputeChecklistItemState,
  type DisputeEvidenceKind,
  type DisputeEvidenceReceiptRecord,
  evaluateSlipReconcileGate,
  formatMinorAmount,
  formatUtcDateTime,
  isStepUpRequiredResponse,
  type NormalizedBankSlipItem,
  type NormalizedReconcileDisputeSnapshot,
  type NormalizedRefundOrderItem,
  normalizeRefundConfirmationNo,
  normalizeWorkbenchSnapshot,
  type ReconcileDisputeSnapshotInput,
  type ReconcileReceiptRecord,
  type RefundMode,
  type RefundReceiptRecord,
  type RefundValidationErrorCode,
  redactRawUuids,
  type SlipReconcileErrorCode,
  toShortEntityRef,
  validateRefundSubmission,
  validateStepUpCode,
} from './reconcile-dispute-model'

export interface ReconcileDisputeWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly autoFetch?: boolean
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly initialSnapshot?: ReconcileDisputeSnapshotInput
}

type WorkbenchLoadState = 'loading' | 'ready' | 'error' | 'unconnected'

interface DisputeDraftState {
  readonly checklist: readonly DisputeChecklistItemState[]
  readonly statement: string
  readonly validationError: 'EXPIRED' | 'NO_READY_EVIDENCE' | null
  readonly submitFailed: boolean
  readonly submitting: boolean
}

interface PendingStepUpRefundDraft {
  readonly order: NormalizedRefundOrderItem
  readonly mode: RefundMode
  readonly refundMinor: bigint
  readonly cleanReason: string
}

function buildInitialDisputeDrafts(snapshot: NormalizedReconcileDisputeSnapshot): Record<string, DisputeDraftState> {
  const out: Record<string, DisputeDraftState> = {}
  for (const item of snapshot.disputes) {
    out[item.shortRef] = {
      checklist: item.checklist,
      statement: '',
      validationError: null,
      submitFailed: false,
      submitting: false,
    }
  }
  return out
}

export function ReconcileDisputeWorkbench({ locale, autoFetch, viewportMode = 'auto', initialSnapshot }: ReconcileDisputeWorkbenchProps) {
  const copy = locale === 'en' ? enMessages : zhMessages
  const shouldAutoFetch = autoFetch ?? initialSnapshot === undefined
  const baseId = useId()

  const [loadState, setLoadState] = useState<WorkbenchLoadState>(() => (shouldAutoFetch && !initialSnapshot ? 'loading' : 'ready'))
  const [snapshot, setSnapshot] = useState<NormalizedReconcileDisputeSnapshot>(() => normalizeWorkbenchSnapshot(initialSnapshot))

  // 三类持久化业务回执：核销回执、原路退款回执、争议举证回执
  const [reconcileReceipt, setReconcileReceipt] = useState<ReconcileReceiptRecord | null>(null)
  const [refundReceipt, setRefundReceipt] = useState<RefundReceiptRecord | null>(null)
  const [disputeReceipt, setDisputeReceipt] = useState<DisputeEvidenceReceiptRecord | null>(null)

  // 水单核销抽屉状态
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [activeSlipShortRef, setActiveSlipShortRef] = useState<string | null>(null)
  const [reconcileNotesByRef, setReconcileNotesByRef] = useState<Record<string, string>>({})
  const [reconcileError, setReconcileError] = useState<SlipReconcileErrorCode | 'SUBMIT_FAILED' | null>(null)
  const [reconcileSubmitting, setReconcileSubmitting] = useState(false)
  const reconcileInFlightRef = useRef(false)

  // 原路退款与二次验证状态
  const [selectedOrderShortRef, setSelectedOrderShortRef] = useState<string>(() => snapshot.refundableOrders[0]?.paymentShortRef ?? '')
  const [refundMode, setRefundMode] = useState<RefundMode>('FULL')
  const [partialAmountInput, setPartialAmountInput] = useState('')
  const [refundReasonInput, setRefundReasonInput] = useState('')
  const [inlineStepUpCode, setInlineStepUpCode] = useState('')
  const [refundErrorCode, setRefundErrorCode] = useState<RefundValidationErrorCode | 'SUBMIT_FAILED' | null>(null)
  const [refundSubmitting, setRefundSubmitting] = useState(false)
  const refundInFlightRef = useRef(false)

  const [stepUpOpen, setStepUpOpen] = useState(false)
  const [pendingStepUpDraft, setPendingStepUpDraft] = useState<PendingStepUpRefundDraft | null>(null)
  const [stepUpCodeInput, setStepUpCodeInput] = useState('')
  const [stepUpErrorKind, setStepUpErrorKind] = useState<'INVALID_CODE' | 'REJECTED' | 'NOT_ENROLLED' | null>(null)

  // 争议举证草稿状态
  const [disputeDrafts, setDisputeDrafts] = useState<Record<string, DisputeDraftState>>(() => buildInitialDisputeDrafts(snapshot))
  const disputeInFlightRefs = useRef<Set<string>>(new Set())

  const prevInitialSnapshotRef = useRef<ReconcileDisputeSnapshotInput | undefined>(initialSnapshot)
  if (prevInitialSnapshotRef.current !== initialSnapshot && initialSnapshot !== undefined) {
    prevInitialSnapshotRef.current = initialSnapshot
    const nextNormalized = normalizeWorkbenchSnapshot(initialSnapshot)
    setSnapshot(nextNormalized)
    setSelectedOrderShortRef(nextNormalized.refundableOrders[0]?.paymentShortRef ?? '')
    setDisputeDrafts(buildInitialDisputeDrafts(nextNormalized))
    setDrawerOpen(false)
    setStepUpOpen(false)
    setPendingStepUpDraft(null)
    setReconcileError(null)
    setRefundErrorCode(null)
    if (loadState !== 'ready') {
      setLoadState('ready')
    }
  }

  const fetchSnapshot = useCallback(async () => {
    setLoadState('loading')
    try {
      const response = await fetch('/api/merchant/quotes/reconcile-dispute', {
        method: 'GET',
        headers: { Accept: 'application/json' },
        cache: 'no-store',
      })
      if (response.status === 404 || response.status === 501) {
        setLoadState('unconnected')
        return
      }
      if (!response.ok) {
        setLoadState('error')
        return
      }
      const payload = (await response.json()) as ReconcileDisputeSnapshotInput
      const normalized = normalizeWorkbenchSnapshot(payload)
      setSnapshot(normalized)
      setSelectedOrderShortRef(normalized.refundableOrders[0]?.paymentShortRef ?? '')
      setDisputeDrafts(buildInitialDisputeDrafts(normalized))
      setLoadState('ready')
    } catch {
      setLoadState('error')
    }
  }, [])

  useEffect(() => {
    if (shouldAutoFetch && initialSnapshot === undefined) {
      void fetchSnapshot()
    }
  }, [fetchSnapshot, initialSnapshot, shouldAutoFetch])

  const activeDrawerSlip: NormalizedBankSlipItem | null = snapshot.bankSlips.find((item) => item.shortRef === activeSlipShortRef) ?? null

  const handleOpenSlipDrawer = (slip: NormalizedBankSlipItem) => {
    setActiveSlipShortRef(slip.shortRef)
    setReconcileError(null)
    setDrawerOpen(true)
  }

  const handleSubmitReconcile = async () => {
    if (reconcileInFlightRef.current || !activeDrawerSlip) {
      return
    }
    const currentNote = reconcileNotesByRef[activeDrawerSlip.shortRef] ?? ''
    const gate = evaluateSlipReconcileGate({
      actorRole: snapshot.actorRole,
      item: activeDrawerSlip,
      note: currentNote,
    })
    if (!gate.ok) {
      setReconcileError(gate.code)
      return
    }

    reconcileInFlightRef.current = true
    setReconcileSubmitting(true)
    setReconcileError(null)
    try {
      const response = await fetch(`/api/payment-requests/${encodeURIComponent(activeDrawerSlip.paymentRequestId)}/reconcile`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          slipId: activeDrawerSlip.rawId,
          verifiedAmountMinor: activeDrawerSlip.slipAmountMinor.toString(),
          currency: activeDrawerSlip.currency,
          paymentMemo: activeDrawerSlip.normalizedSlipMemo,
          note: gate.cleanNote,
        }),
      })
      if (!response.ok) {
        setReconcileError('SUBMIT_FAILED')
        return
      }
      const payload = (await response.json().catch(() => ({}))) as {
        readonly receiptNo?: string
        readonly reconciledAtIso?: string
      }
      const safeReceiptNo = toShortEntityRef(payload.receiptNo ?? `${activeDrawerSlip.shortRef}-rcn`, 'RCN')
      const timestampDisplay = formatUtcDateTime(payload.reconciledAtIso ?? snapshot.referenceNowIso)

      setSnapshot((prev) => ({
        ...prev,
        bankSlips: prev.bankSlips.map((slip) =>
          slip.shortRef === activeDrawerSlip.shortRef
            ? {
                ...slip,
                status: 'RECONCILED',
                reconciledReceiptNo: safeReceiptNo,
                reconciledNote: gate.cleanNote,
              }
            : slip,
        ),
      }))
      setReconcileReceipt({
        receiptNo: safeReceiptNo,
        paymentShortRef: activeDrawerSlip.paymentShortRef,
        quoteNumber: activeDrawerSlip.quoteNumber,
        slipSerial: activeDrawerSlip.slipSerial,
        amountDisplay: formatMinorAmount(activeDrawerSlip.slipAmountMinor, activeDrawerSlip.currency),
        matchedMemo: activeDrawerSlip.expectedMemo,
        note: gate.cleanNote,
        reconciledAtDisplay: timestampDisplay,
      })
      setDrawerOpen(false)
    } catch {
      setReconcileError('SUBMIT_FAILED')
    } finally {
      reconcileInFlightRef.current = false
      setReconcileSubmitting(false)
    }
  }

  const executeRefundRequest = async (draft: PendingStepUpRefundDraft, stepUpCode: string | null, fromStepUpDialog: boolean) => {
    if (refundInFlightRef.current) {
      return
    }
    refundInFlightRef.current = true
    setRefundSubmitting(true)
    if (fromStepUpDialog) {
      setStepUpErrorKind(null)
    } else {
      setRefundErrorCode(null)
    }

    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      }
      const cleanCode = stepUpCode && validateStepUpCode(stepUpCode) ? stepUpCode.trim() : null
      if (cleanCode) {
        headers['X-Step-Up-Code'] = cleanCode
      }

      const response = await fetch(`/api/payment-requests/${encodeURIComponent(draft.order.paymentRequestId)}/refund`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          mode: draft.mode,
          amountMinor: draft.refundMinor.toString(),
          currency: draft.order.currency,
          reason: draft.cleanReason,
          ...(cleanCode ? { stepUpCode: cleanCode } : {}),
        }),
      })

      const payload = (await response.json().catch(() => ({}))) as {
        readonly code?: string
        readonly error?: unknown
        readonly stepUpRequired?: boolean
        readonly confirmationNo?: string
        readonly refundId?: string
        readonly processedAtIso?: string
      }

      if (isStepUpRequiredResponse(response.status, payload)) {
        setPendingStepUpDraft(draft)
        setStepUpCodeInput('')
        setStepUpErrorKind(fromStepUpDialog ? ((payload as { reason?: string }).reason === 'not_enrolled' ? 'NOT_ENROLLED' : 'REJECTED') : null)
        setStepUpOpen(true)
        return
      }

      if (!response.ok) {
        if (fromStepUpDialog) {
          setStepUpErrorKind('REJECTED')
        } else {
          setRefundErrorCode('SUBMIT_FAILED')
        }
        return
      }

      const nextPendingMinor = draft.order.pendingRefundMinor + draft.refundMinor
      const committedMinor = draft.order.refundedAmountMinor + nextPendingMinor
      const nextRemainingMinor = draft.order.paidAmountMinor > committedMinor ? draft.order.paidAmountMinor - committedMinor : 0n
      const safeConfirmationNo = normalizeRefundConfirmationNo(
        payload.confirmationNo ?? payload.refundId,
        `${draft.order.paymentShortRef}-${committedMinor.toString()}`,
      )
      const processedAtDisplay = formatUtcDateTime(payload.processedAtIso ?? snapshot.referenceNowIso)

      setSnapshot((prev) => ({
        ...prev,
        refundableOrders: prev.refundableOrders.map((order) =>
          order.paymentShortRef === draft.order.paymentShortRef
            ? {
                ...order,
                pendingRefundMinor: nextPendingMinor,
                refundableBalanceMinor: nextRemainingMinor,
              }
            : order,
        ),
      }))
      setRefundReceipt({
        confirmationNo: safeConfirmationNo,
        paymentShortRef: draft.order.paymentShortRef,
        mode: draft.mode,
        refundedAmountDisplay: formatMinorAmount(draft.refundMinor, draft.order.currency),
        remainingBalanceDisplay: formatMinorAmount(nextRemainingMinor, draft.order.currency),
        reason: draft.cleanReason,
        processedAtDisplay,
        pdfHref: buildRefundPdfHref(safeConfirmationNo),
      })
      setStepUpOpen(false)
      setPendingStepUpDraft(null)
      setStepUpCodeInput('')
      setStepUpErrorKind(null)
      setInlineStepUpCode('')
      setPartialAmountInput('')
    } catch {
      if (fromStepUpDialog) {
        setStepUpErrorKind('REJECTED')
      } else {
        setRefundErrorCode('SUBMIT_FAILED')
      }
    } finally {
      refundInFlightRef.current = false
      setRefundSubmitting(false)
    }
  }

  const handleInitiateRefund = () => {
    if (refundInFlightRef.current) {
      return
    }
    const activeOrder = snapshot.refundableOrders.find((item) => item.paymentShortRef === selectedOrderShortRef) ?? snapshot.refundableOrders[0] ?? null
    const validation = validateRefundSubmission({
      onlineGatewayConnected: snapshot.onlineGatewayConnected,
      actorRole: snapshot.actorRole,
      order: activeOrder,
      mode: refundMode,
      partialAmountInput,
      reason: refundReasonInput,
    })

    if (!validation.ok || !activeOrder) {
      setRefundErrorCode(validation.ok ? 'ORDER_REQUIRED' : validation.code)
      return
    }

    const draft: PendingStepUpRefundDraft = {
      order: activeOrder,
      mode: refundMode,
      refundMinor: validation.refundMinor,
      cleanReason: validation.cleanReason,
    }
    void executeRefundRequest(draft, inlineStepUpCode, false)
  }

  const handleConfirmStepUpRefund = () => {
    if (refundInFlightRef.current || !pendingStepUpDraft) {
      return
    }
    if (!validateStepUpCode(stepUpCodeInput)) {
      setStepUpErrorKind('INVALID_CODE')
      return
    }
    void executeRefundRequest(pendingStepUpDraft, stepUpCodeInput.trim(), true)
  }

  const handleToggleEvidenceItem = (caseShortRef: string, kind: DisputeEvidenceKind) => {
    setDisputeDrafts((prev) => {
      const current = prev[caseShortRef]
      if (!current) return prev
      return {
        ...prev,
        [caseShortRef]: {
          ...current,
          validationError: null,
          submitFailed: false,
          checklist: current.checklist.map((entry) => (entry.kind === kind ? { ...entry, ready: !entry.ready } : entry)),
        },
      }
    })
  }

  const handleEvidenceRefChange = (caseShortRef: string, kind: DisputeEvidenceKind, noteValue: string) => {
    setDisputeDrafts((prev) => {
      const current = prev[caseShortRef]
      if (!current) return prev
      return {
        ...prev,
        [caseShortRef]: {
          ...current,
          checklist: current.checklist.map((entry) => (entry.kind === kind ? { ...entry, referenceNote: noteValue } : entry)),
        },
      }
    })
  }

  const handleDisputeStatementChange = (caseShortRef: string, statement: string) => {
    setDisputeDrafts((prev) => {
      const current = prev[caseShortRef]
      if (!current) return prev
      return {
        ...prev,
        [caseShortRef]: {
          ...current,
          submitFailed: false,
          statement,
        },
      }
    })
  }

  const handleSubmitDisputeEvidence = async (caseShortRef: string) => {
    if (disputeInFlightRefs.current.has(caseShortRef)) {
      return
    }
    const disputeItem = snapshot.disputes.find((item) => item.shortRef === caseShortRef)
    const draft = disputeDrafts[caseShortRef]
    if (!disputeItem || !draft) {
      return
    }

    const countdown = computeDisputeCountdown(disputeItem.evidenceDueAtIso, snapshot.referenceNowIso)
    if (countdown.isExpired) {
      setDisputeDrafts((prev) => ({
        ...prev,
        [caseShortRef]: { ...draft, validationError: 'EXPIRED' },
      }))
      return
    }

    const readyItems = draft.checklist.filter((entry) => entry.ready)
    if (readyItems.length === 0) {
      setDisputeDrafts((prev) => ({
        ...prev,
        [caseShortRef]: { ...draft, validationError: 'NO_READY_EVIDENCE' },
      }))
      return
    }

    disputeInFlightRefs.current.add(caseShortRef)
    setDisputeDrafts((prev) => ({
      ...prev,
      [caseShortRef]: { ...draft, validationError: null, submitFailed: false, submitting: true },
    }))

    const cleanStatement = redactRawUuids(draft.statement.trim(), 'REF')

    try {
      const response = await fetch(`/api/merchant/disputes/${encodeURIComponent(disputeItem.rawId)}/evidence`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          checklist: draft.checklist.map((entry) => ({
            kind: entry.kind,
            ready: entry.ready,
            referenceNote: redactRawUuids(entry.referenceNote.trim(), 'DOC'),
          })),
          statement: cleanStatement,
        }),
      })

      if (!response.ok) {
        setDisputeDrafts((prev) => {
          const latest = prev[caseShortRef] ?? draft
          return {
            ...prev,
            [caseShortRef]: { ...latest, submitFailed: true, submitting: false },
          }
        })
        return
      }

      const payload = (await response.json().catch(() => ({}))) as {
        readonly evidenceReceiptNo?: string
        readonly receiptNo?: string
        readonly submittedAtIso?: string
      }
      const safeEvidenceNo = toShortEntityRef(payload.evidenceReceiptNo ?? payload.receiptNo ?? `${disputeItem.shortRef}-evd`, 'EVD')
      const submittedAtDisplay = formatUtcDateTime(payload.submittedAtIso ?? snapshot.referenceNowIso)

      setSnapshot((prev) => ({
        ...prev,
        disputes: prev.disputes.map((item) => (item.shortRef === caseShortRef ? { ...item, submittedReceiptNo: safeEvidenceNo } : item)),
      }))
      setDisputeReceipt({
        receiptNo: safeEvidenceNo,
        caseShortRef: disputeItem.shortRef,
        quoteNumber: disputeItem.quoteNumber,
        readyKinds: readyItems.map((entry) => entry.kind),
        statement: cleanStatement || '—',
        submittedAtDisplay,
      })
      setDisputeDrafts((prev) => {
        const latest = prev[caseShortRef] ?? draft
        return {
          ...prev,
          [caseShortRef]: { ...latest, submitFailed: false, submitting: false },
        }
      })
    } catch {
      setDisputeDrafts((prev) => {
        const latest = prev[caseShortRef] ?? draft
        return {
          ...prev,
          [caseShortRef]: { ...latest, submitFailed: true, submitting: false },
        }
      })
    } finally {
      disputeInFlightRefs.current.delete(caseShortRef)
    }
  }

  if (loadState === 'loading') {
    return (
      <section aria-busy="true" aria-label={copy.states.loadingTitle} className="min-w-0 space-y-6">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <SkeletonCard lines={3} label={copy.states.loadingTitle} className="min-w-0 motion-reduce:animate-none" />
          <SkeletonCard lines={3} label={copy.states.loadingTitle} className="min-w-0 motion-reduce:animate-none" />
          <SkeletonCard lines={3} label={copy.states.loadingTitle} className="min-w-0 motion-reduce:animate-none" />
        </div>
        <SkeletonLine className="h-10 w-64 max-w-full motion-reduce:animate-none" />
        <SkeletonTable rows={3} columns={5} label={copy.states.loadingDescription} className="min-w-0 motion-reduce:animate-none" />
      </section>
    )
  }

  if (loadState === 'unconnected') {
    return (
      <section role="status" className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]">
        <h2 className="type-h2 text-ink">{copy.states.unconnectedTitle}</h2>
        <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.states.unconnectedDescription}</p>
        <Button type="button" variant="outline" onClick={() => void fetchSnapshot()} className="min-h-11">
          {copy.states.retryLoad}
        </Button>
      </section>
    )
  }

  if (loadState === 'error') {
    return (
      <section role="alert" className="space-y-4 rounded-[var(--radius-card)] border border-danger/30 bg-surface p-6 shadow-[var(--shadow-card)]">
        <h2 className="type-h2 text-ink">{copy.states.errorTitle}</h2>
        <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.states.errorDescription}</p>
        <Button type="button" variant="default" onClick={() => void fetchSnapshot()} className="ui-press-primary min-h-11">
          {copy.states.retryLoad}
        </Button>
      </section>
    )
  }

  const showDesktopTable = viewportMode !== 'mobile'
  const showMobileCards = viewportMode !== 'desktop'
  const hasAnyReceipt = Boolean(reconcileReceipt || refundReceipt || disputeReceipt)

  const reconcileHeadingId = `${baseId}-reconcile-heading`
  const refundHeadingId = `${baseId}-refund-heading`
  const disputeHeadingId = `${baseId}-dispute-heading`

  return (
    <div data-workbench-state="ready" className="min-w-0 space-y-6">
      {/* 顶部成员角色状态栏与财务门禁提示 */}
      <section className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] border border-line bg-canvas px-3 py-1 type-caption font-medium text-ink">
            {copy.statusBar.roleLabel}: {copy.statusBar.roles[snapshot.actorRole]}
          </span>
          <span
            className={cn(
              'inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] border px-3 py-1 type-caption font-semibold',
              snapshot.onlineGatewayConnected ? 'border-ok/30 bg-ok-soft text-ok' : 'border-warn/30 bg-warn-soft text-warn',
            )}
          >
            <Icon name={snapshot.onlineGatewayConnected ? 'check' : 'alertTriangle'} size={14} />
            <span>
              {copy.statusBar.gatewayLabel}: {snapshot.onlineGatewayConnected ? copy.statusBar.gatewayConnected : copy.statusBar.gatewayOfflineOnly}
            </span>
          </span>
        </div>

        {!snapshot.canWriteFinance ? (
          <div data-slot="finance-role-notice" role="status" className="space-y-1 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-4">
            <p className="type-body-strong text-warn">{copy.statusBar.financeRoleNoticeTitle}</p>
            <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.statusBar.financeRoleNoticeBody}</p>
          </div>
        ) : null}
      </section>

      {/* 三回执留存中心（核销回执 / 原路退款回执 / 争议举证回执） */}
      {hasAnyReceipt ? (
        <section data-section="receipt-center" className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
          <div className="space-y-1">
            <h2 className="type-h2 text-ink">{copy.receipts.centerTitle}</h2>
            <p className="type-caption text-ink-muted">{copy.receipts.centerSubtitle}</p>
          </div>

          <div className="grid grid-cols-1 gap-4">
            {reconcileReceipt ? (
              <article data-receipt-kind="reconcile" role="status" className="space-y-3 rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft p-4">
                <div className="space-y-1">
                  <span className="inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] bg-surface px-3 py-1 type-caption font-semibold text-ok">
                    <Icon name="check" size={14} />
                    <span>{copy.receipts.reconcile.badge}</span>
                  </span>
                  <h3 className="type-h3 text-ink">{copy.receipts.reconcile.title}</h3>
                </div>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
                  <DataRow label={copy.receipts.reconcile.receiptNoLabel} value={reconcileReceipt.receiptNo} />
                  <DataRow label={copy.receipts.reconcile.paymentRefLabel} value={reconcileReceipt.paymentShortRef} />
                  <DataRow label={copy.receipts.reconcile.quoteNoLabel} value={reconcileReceipt.quoteNumber} />
                  <DataRow label={copy.receipts.reconcile.slipSerialLabel} value={reconcileReceipt.slipSerial} />
                  <DataRow label={copy.receipts.reconcile.amountLabel} value={reconcileReceipt.amountDisplay} />
                  <DataRow label={copy.receipts.reconcile.memoLabel} value={reconcileReceipt.matchedMemo} />
                  <DataRow label={copy.receipts.reconcile.noteLabel} value={reconcileReceipt.note} />
                  <DataRow label={copy.receipts.reconcile.timestampLabel} value={<ReaderTime value={reconcileReceipt.reconciledAtDisplay} />} />
                </div>
              </article>
            ) : null}

            {refundReceipt ? (
              <article data-receipt-kind="refund" role="status" className="space-y-3 rounded-[var(--radius-control)] border border-info/30 bg-info-soft p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1">
                    <span className="inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] bg-surface px-3 py-1 type-caption font-semibold text-info">
                      <Icon name="check" size={14} />
                      <span>{copy.receipts.refund.badge}</span>
                    </span>
                    <h3 className="type-h3 text-ink">{copy.receipts.refund.title}</h3>
                  </div>

                  <a
                    href={refundReceipt.pdfHref}
                    download={`${refundReceipt.confirmationNo}.pdf`}
                    data-slot="refund-pdf-link"
                    className="ui-interactive inline-flex min-h-11 items-center gap-2 rounded-[var(--radius-control)] border border-line bg-surface px-4 py-2 type-body-strong text-ink hover:bg-surface-hover"
                  >
                    <span>{copy.receipts.refund.downloadPdfLabel}</span>
                    <span className="font-mono type-caption text-brand">{refundReceipt.confirmationNo}</span>
                  </a>
                </div>

                <p data-slot="original-route-notice" className="rounded-[var(--radius-control)] bg-surface px-3.5 py-2.5 type-caption text-ink">
                  {copy.receipts.refund.originalRouteNotice}
                </p>

                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
                  <DataRow label={copy.receipts.refund.confirmationNoLabel} value={refundReceipt.confirmationNo} />
                  <DataRow label={copy.receipts.refund.paymentRefLabel} value={refundReceipt.paymentShortRef} />
                  <DataRow
                    label={copy.receipts.refund.modeLabel}
                    value={refundReceipt.mode === 'FULL' ? copy.receipts.refund.modeFull : copy.receipts.refund.modePartial}
                  />
                  <DataRow label={copy.receipts.refund.refundAmountLabel} value={refundReceipt.refundedAmountDisplay} />
                  <DataRow label={copy.receipts.refund.remainingBalanceLabel} value={refundReceipt.remainingBalanceDisplay} />
                  <DataRow label={copy.receipts.refund.reasonLabel} value={refundReceipt.reason} />
                  <DataRow label={copy.receipts.refund.timestampLabel} value={<ReaderTime value={refundReceipt.processedAtDisplay} />} />
                </div>
              </article>
            ) : null}

            {disputeReceipt ? (
              <article data-receipt-kind="dispute" role="status" className="space-y-3 rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft p-4">
                <div className="space-y-1">
                  <span className="inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] bg-surface px-3 py-1 type-caption font-semibold text-ok">
                    <Icon name="check" size={14} />
                    <span>{copy.receipts.dispute.badge}</span>
                  </span>
                  <h3 className="type-h3 text-ink">{copy.receipts.dispute.title}</h3>
                </div>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                  <DataRow label={copy.receipts.dispute.receiptNoLabel} value={disputeReceipt.receiptNo} />
                  <DataRow label={copy.receipts.dispute.caseRefLabel} value={disputeReceipt.caseShortRef} />
                  <DataRow label={copy.receipts.dispute.quoteNoLabel} value={disputeReceipt.quoteNumber} />
                  <DataRow
                    label={copy.receipts.dispute.readyItemsLabel}
                    value={disputeReceipt.readyKinds.map((k) => copy.disputeSection.evidenceKinds[k]).join(' / ')}
                  />
                  <DataRow label={copy.receipts.dispute.statementLabel} value={disputeReceipt.statement} />
                  <DataRow label={copy.receipts.dispute.timestampLabel} value={<ReaderTime value={disputeReceipt.submittedAtDisplay} />} />
                </div>
                <p className="type-caption text-ink-muted">{copy.receipts.dispute.followupHint}</p>
              </article>
            ) : null}
          </div>
        </section>
      ) : null}

      {/* 分区 1：线下银行水单核销（1440 桌面语义 <table> + 390 移动卡片） */}
      <section
        aria-labelledby={reconcileHeadingId}
        data-section="bank-slip-reconcile"
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="space-y-1">
          <h2 id={reconcileHeadingId} className="type-h2 text-ink [overflow-wrap:anywhere]">
            {copy.reconcileSection.title}
          </h2>
          <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.reconcileSection.subtitle}</p>
        </div>

        {snapshot.bankSlips.length === 0 ? (
          <div role="status" className="space-y-1 rounded-[var(--radius-control)] border border-line bg-canvas p-5">
            <p className="type-body-strong text-ink">{copy.reconcileSection.emptyTitle}</p>
            <p className="type-caption text-ink-muted">{copy.reconcileSection.emptyDescription}</p>
          </div>
        ) : (
          <>
            {showDesktopTable ? (
              <div
                data-layout-mode="desktop-table"
                className={cn(
                  'min-w-0 overflow-x-auto rounded-[var(--radius-control)] border border-line',
                  viewportMode === 'auto' ? 'hidden md:block' : 'block',
                )}
              >
                <table className="w-full min-w-0 border-collapse text-left text-sm">
                  <caption className="sr-only">{copy.reconcileSection.tableCaption}</caption>
                  <thead className="border-b border-line bg-canvas text-xs font-medium text-ink-muted">
                    <tr>
                      <th scope="col" className="px-4 py-3">
                        {copy.reconcileSection.columns.slipAndQuote}
                      </th>
                      <th scope="col" className="px-4 py-3">
                        {copy.reconcileSection.columns.payer}
                      </th>
                      <th scope="col" className="px-4 py-3">
                        {copy.reconcileSection.columns.amountCheck}
                      </th>
                      <th scope="col" className="px-4 py-3">
                        {copy.reconcileSection.columns.memoCheck}
                      </th>
                      <th scope="col" className="px-4 py-3">
                        {copy.reconcileSection.columns.status}
                      </th>
                      <th scope="col" className="px-4 py-3">
                        {copy.reconcileSection.columns.actions}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line bg-surface">
                    {snapshot.bankSlips.map((slip) => {
                      const actionLabel = !snapshot.canWriteFinance
                        ? copy.reconcileSection.actions.viewReadonly
                        : slip.status === 'RECONCILED'
                          ? copy.reconcileSection.actions.viewReconciled
                          : copy.reconcileSection.actions.openReconcile

                      return (
                        <tr key={slip.shortRef} data-slip-row={slip.shortRef} className="align-top">
                          <td className="px-4 py-3.5">
                            <div className="min-w-0 space-y-1">
                              <p className="font-mono type-body-strong text-ink">{slip.shortRef}</p>
                              <p className="type-caption text-ink-muted">
                                {slip.quoteNumber} · {slip.paymentShortRef}
                              </p>
                              <p className="type-caption text-ink-subtle">{slip.slipSerial}</p>
                            </div>
                          </td>
                          <td className="px-4 py-3.5">
                            <p className="max-w-xs type-body text-ink [overflow-wrap:anywhere]">{slip.payerMasked}</p>
                          </td>
                          <td className="px-4 py-3.5">
                            <div className="min-w-0 space-y-1">
                              <p className="font-mono type-body-strong text-ink">
                                {copy.reconcileSection.actualPrefix}: {formatMinorAmount(slip.slipAmountMinor, slip.currency)}
                              </p>
                              <p className="font-mono type-caption text-ink-muted">
                                {copy.reconcileSection.expectedPrefix}: {formatMinorAmount(slip.expectedAmountMinor, slip.currency)}
                              </p>
                              <span
                                className={cn(
                                  'inline-flex rounded-[var(--radius-pill)] border px-2 py-0.5 type-caption font-semibold',
                                  slip.amountMatched ? 'border-ok/30 bg-ok-soft text-ok' : 'border-danger/30 bg-danger-soft text-danger',
                                )}
                              >
                                {slip.amountMatched ? copy.reconcileSection.matchOk : copy.reconcileSection.matchDiff}
                              </span>
                            </div>
                          </td>
                          <td className="px-4 py-3.5">
                            <div className="min-w-0 space-y-1">
                              <p className="font-mono type-body text-ink [overflow-wrap:anywhere]">
                                {copy.reconcileSection.actualMemoPrefix}: {slip.slipMemo}
                              </p>
                              <p className="font-mono type-caption text-ink-muted [overflow-wrap:anywhere]">
                                {copy.reconcileSection.expectedMemoPrefix}: {slip.expectedMemo}
                              </p>
                              <span
                                className={cn(
                                  'inline-flex rounded-[var(--radius-pill)] border px-2 py-0.5 type-caption font-semibold',
                                  slip.memoMatched ? 'border-ok/30 bg-ok-soft text-ok' : 'border-warn/30 bg-warn-soft text-warn',
                                )}
                              >
                                {slip.memoMatched ? copy.reconcileSection.matchOk : copy.reconcileSection.matchDiff}
                              </span>
                            </div>
                          </td>
                          <td className="px-4 py-3.5">
                            <span
                              className={cn(
                                'inline-flex rounded-[var(--radius-pill)] border px-2.5 py-0.5 type-caption font-semibold',
                                slip.status === 'RECONCILED' ? 'border-ok/30 bg-ok-soft text-ok' : 'border-warn/30 bg-warn-soft text-warn',
                              )}
                            >
                              {copy.reconcileSection.statuses[slip.status]}
                            </span>
                          </td>
                          <td className="px-4 py-3.5">
                            <Button
                              type="button"
                              variant={!snapshot.canWriteFinance || slip.status === 'RECONCILED' ? 'outline' : 'default'}
                              data-action="open-reconcile-drawer"
                              data-slip-ref={slip.shortRef}
                              onClick={() => handleOpenSlipDrawer(slip)}
                              className="min-h-11"
                            >
                              {actionLabel}
                            </Button>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            ) : null}

            {showMobileCards ? (
              <div data-layout-mode="mobile-cards" className={cn('min-w-0 grid-cols-1 gap-3', viewportMode === 'auto' ? 'grid md:hidden' : 'grid')}>
                {snapshot.bankSlips.map((slip) => {
                  const actionLabel = !snapshot.canWriteFinance
                    ? copy.reconcileSection.actions.viewReadonly
                    : slip.status === 'RECONCILED'
                      ? copy.reconcileSection.actions.viewReconciled
                      : copy.reconcileSection.actions.openReconcile

                  return (
                    <article
                      key={slip.shortRef}
                      data-slip-card={slip.shortRef}
                      className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-mono type-body-strong text-ink">{slip.shortRef}</span>
                        <span
                          className={cn(
                            'inline-flex rounded-[var(--radius-pill)] border px-2.5 py-0.5 type-caption font-semibold',
                            slip.status === 'RECONCILED' ? 'border-ok/30 bg-ok-soft text-ok' : 'border-warn/30 bg-warn-soft text-warn',
                          )}
                        >
                          {copy.reconcileSection.statuses[slip.status]}
                        </span>
                      </div>
                      <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                        {slip.quoteNumber} · {slip.payerMasked}
                      </p>
                      <div className="grid grid-cols-1 gap-1.5 type-caption">
                        <p className="font-mono text-ink">
                          {copy.reconcileSection.actualPrefix}: {formatMinorAmount(slip.slipAmountMinor, slip.currency)} ({copy.reconcileSection.expectedPrefix}
                          : {formatMinorAmount(slip.expectedAmountMinor, slip.currency)})
                        </p>
                        <p className="font-mono text-ink-muted [overflow-wrap:anywhere]">
                          {copy.reconcileSection.actualMemoPrefix}: {slip.slipMemo} / {slip.expectedMemo}
                        </p>
                      </div>
                      <Button
                        type="button"
                        variant={!snapshot.canWriteFinance || slip.status === 'RECONCILED' ? 'outline' : 'default'}
                        data-action="open-reconcile-drawer"
                        data-slip-ref={slip.shortRef}
                        onClick={() => handleOpenSlipDrawer(slip)}
                        className="min-h-11 w-full"
                      >
                        {actionLabel}
                      </Button>
                    </article>
                  )
                })}
              </div>
            ) : null}
          </>
        )}
      </section>

      {/* 分区 2：全额/部分原路退款与原生 <dialog> 二次验证 */}
      <section
        aria-labelledby={refundHeadingId}
        data-section="refund-workbench"
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="space-y-1">
          <h2 id={refundHeadingId} className="type-h2 text-ink [overflow-wrap:anywhere]">
            {copy.refundSection.title}
          </h2>
          <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.refundSection.subtitle}</p>
        </div>

        <QuotesRefundDialog
          onlineGatewayConnected={snapshot.onlineGatewayConnected}
          actorRole={snapshot.actorRole}
          orders={snapshot.refundableOrders}
          hasMoreOrders={snapshot.refundableOrdersHasMore}
          selectedOrderShortRef={selectedOrderShortRef}
          onSelectOrderShortRef={(ref) => {
            setSelectedOrderShortRef(ref)
            setRefundErrorCode(null)
          }}
          refundMode={refundMode}
          onRefundModeChange={(mode) => {
            setRefundMode(mode)
            setRefundErrorCode(null)
          }}
          partialAmountInput={partialAmountInput}
          onPartialAmountChange={(val) => {
            setPartialAmountInput(val)
            setRefundErrorCode(null)
          }}
          reasonInput={refundReasonInput}
          onReasonChange={(val) => {
            setRefundReasonInput(val)
            if (refundErrorCode === 'REASON_REQUIRED') setRefundErrorCode(null)
          }}
          inlineStepUpCode={inlineStepUpCode}
          onInlineStepUpCodeChange={setInlineStepUpCode}
          refundErrorCode={refundErrorCode}
          submitting={refundSubmitting}
          onInitiateRefund={handleInitiateRefund}
          stepUpOpen={stepUpOpen}
          onStepUpOpenChange={(open) => {
            if (!refundSubmitting) {
              setStepUpOpen(open)
            }
          }}
          pendingStepUpAmountMinor={pendingStepUpDraft?.refundMinor ?? null}
          stepUpCodeInput={stepUpCodeInput}
          onStepUpCodeInputChange={(val) => {
            setStepUpCodeInput(val)
            if (stepUpErrorKind) setStepUpErrorKind(null)
          }}
          stepUpErrorKind={stepUpErrorKind}
          onConfirmStepUpRefund={handleConfirmStepUpRefund}
          viewportMode={viewportMode}
          copy={copy}
        />
      </section>

      {/* 分区 3：商户侧争议举证清单与截止倒计时 */}
      <section
        aria-labelledby={disputeHeadingId}
        data-section="dispute-evidence-workbench"
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="space-y-1">
          <h2 id={disputeHeadingId} className="type-h2 text-ink [overflow-wrap:anywhere]">
            {copy.disputeSection.title}
          </h2>
          <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.disputeSection.subtitle}</p>
        </div>

        {snapshot.disputes.length === 0 ? (
          <div role="status" className="space-y-1 rounded-[var(--radius-control)] border border-line bg-canvas p-5">
            <p className="type-body-strong text-ink">{copy.disputeSection.emptyTitle}</p>
            <p className="type-caption text-ink-muted">{copy.disputeSection.emptyDescription}</p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4">
            {snapshot.disputes.map((dispute) => {
              const countdown = computeDisputeCountdown(dispute.evidenceDueAtIso, snapshot.referenceNowIso)
              const draft = disputeDrafts[dispute.shortRef] ?? {
                checklist: dispute.checklist,
                statement: '',
                validationError: null,
                submitFailed: false,
                submitting: false,
              }
              const statementId = `${baseId}-statement-${dispute.shortRef}`

              return (
                <article
                  key={dispute.shortRef}
                  data-dispute-case={dispute.shortRef}
                  className="min-w-0 space-y-4 rounded-[var(--radius-control)] border border-line bg-canvas p-4 md:p-5"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono type-body-strong text-ink">
                          {copy.disputeSection.caseRefLabel}: {dispute.shortRef}
                        </span>
                        <span className="rounded-[var(--radius-pill)] border border-line bg-surface px-2.5 py-0.5 type-caption text-ink-muted">
                          {copy.disputeSection.quoteNoLabel}: {dispute.quoteNumber}
                        </span>
                        <span className="font-mono type-caption text-ink">
                          {copy.disputeSection.disputedAmountLabel}: {formatMinorAmount(dispute.disputedAmountMinor, dispute.currency)}
                        </span>
                      </div>
                      <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                        {dispute.buyerDisplay}
                        {dispute.reasonSummary ? ` · ${dispute.reasonSummary}` : ''}
                      </p>
                    </div>

                    <div className="space-y-1 text-left sm:text-right">
                      <span
                        data-slot="dispute-countdown"
                        data-expired={countdown.isExpired ? 'true' : 'false'}
                        className={cn(
                          'inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] border px-3 py-1 type-caption font-semibold',
                          countdown.isExpired
                            ? 'border-danger/30 bg-danger-soft text-danger'
                            : countdown.isUrgent
                              ? 'border-warn/30 bg-warn-soft text-warn'
                              : 'border-info/30 bg-info-soft text-info',
                        )}
                      >
                        <Icon name="clock" size={14} />
                        {countdown.isExpired ? (
                          <span>{copy.disputeSection.countdownExpiredBadge}</span>
                        ) : (
                          <span>
                            {copy.disputeSection.countdownActivePrefix}: {countdown.days} {copy.disputeSection.countdownUnits.days}{' '}
                            {String(countdown.hours).padStart(2, '0')} {copy.disputeSection.countdownUnits.hours} {String(countdown.minutes).padStart(2, '0')}{' '}
                            {copy.disputeSection.countdownUnits.minutes}
                          </span>
                        )}
                      </span>
                      <p className="type-caption text-ink-subtle">
                        {copy.disputeSection.deadlineLabel}:{' '}
                        <time dateTime={dispute.evidenceDueAtIso}>
                          <ReaderTime value={dispute.evidenceDueAtDisplay} />
                        </time>
                      </p>
                    </div>
                  </div>

                  {countdown.isExpired ? (
                    <div
                      data-slot="dispute-expired-notice"
                      role="status"
                      className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3.5 py-2.5 type-caption font-medium text-danger"
                    >
                      {copy.disputeSection.expiredBlockNotice}
                    </div>
                  ) : null}

                  <fieldset className="min-w-0 space-y-2.5 border-0 p-0">
                    <legend className="type-body-strong text-ink">{copy.disputeSection.checklistLegend}</legend>
                    <div className="grid grid-cols-1 gap-2.5">
                      {draft.checklist.map((entry) => {
                        const refInputId = `${baseId}-evref-${dispute.shortRef}-${entry.kind}`
                        return (
                          <div
                            key={entry.kind}
                            className="grid grid-cols-1 items-center gap-2.5 rounded-[var(--radius-control)] border border-line bg-surface p-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]"
                          >
                            <button
                              type="button"
                              data-action="toggle-evidence-item"
                              data-evidence-kind={entry.kind}
                              disabled={countdown.isExpired || draft.submitting}
                              aria-pressed={entry.ready}
                              onClick={() => handleToggleEvidenceItem(dispute.shortRef, entry.kind)}
                              className={cn(
                                'ui-interactive inline-flex min-h-11 w-full items-center justify-between gap-3 rounded-[var(--radius-control)] border px-3.5 py-2 text-left type-body-strong',
                                entry.ready ? 'border-ok/30 bg-ok-soft text-ok' : 'border-line bg-canvas text-ink hover:bg-surface-hover',
                              )}
                            >
                              <span className="min-w-0 [overflow-wrap:anywhere]">{copy.disputeSection.evidenceKinds[entry.kind]}</span>
                              <span className="inline-flex shrink-0 items-center gap-1 type-caption font-semibold">
                                {entry.ready ? <Icon name="check" size={14} /> : null}
                                {entry.ready ? copy.disputeSection.stateReady : copy.disputeSection.stateMissing}
                              </span>
                            </button>

                            <div>
                              <label htmlFor={refInputId} className="sr-only">
                                {copy.disputeSection.evidenceKinds[entry.kind]}
                              </label>
                              <input
                                id={refInputId}
                                type="text"
                                data-field="evidence-ref"
                                data-evidence-kind={entry.kind}
                                disabled={countdown.isExpired || draft.submitting}
                                value={entry.referenceNote}
                                maxLength={200}
                                placeholder={copy.disputeSection.evidenceRefPlaceholder}
                                onChange={(event) => handleEvidenceRefChange(dispute.shortRef, entry.kind, event.target.value)}
                                className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 type-body text-ink placeholder:text-ink-subtle disabled:bg-surface-muted"
                              />
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  </fieldset>

                  <div className="space-y-2">
                    <label htmlFor={statementId} className="block type-body-strong text-ink">
                      {copy.disputeSection.statementLabel}
                    </label>
                    <textarea
                      id={statementId}
                      data-field="dispute-statement"
                      maxLength={500}
                      rows={2}
                      disabled={countdown.isExpired || draft.submitting}
                      value={draft.statement}
                      placeholder={copy.disputeSection.statementPlaceholder}
                      onChange={(event) => handleDisputeStatementChange(dispute.shortRef, event.target.value)}
                      className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2.5 type-body text-ink placeholder:text-ink-subtle disabled:bg-surface-muted"
                    />
                  </div>

                  {draft.validationError ? (
                    <p data-slot="dispute-validation-error" role="alert" className="type-caption font-medium text-danger">
                      {copy.disputeSection.errors[draft.validationError]}
                    </p>
                  ) : null}

                  {draft.submitFailed ? (
                    <p data-slot="dispute-submit-error" role="alert" className="type-caption font-medium text-danger">
                      {copy.disputeSection.errors.SUBMIT_FAILED}
                    </p>
                  ) : null}

                  <div className="flex flex-wrap items-center justify-end gap-3">
                    {/* Read-only roles cannot submit, and submitted evidence is frozen: the server refuses both. */}
                    <Button
                      type="button"
                      variant={countdown.isExpired ? 'outline' : 'default'}
                      data-action="submit-dispute-evidence"
                      disabled={countdown.isExpired || draft.submitting || !snapshot.canWriteFinance || Boolean(dispute.submittedReceiptNo)}
                      aria-busy={draft.submitting ? 'true' : undefined}
                      onClick={() => void handleSubmitDisputeEvidence(dispute.shortRef)}
                      className="ui-press-primary min-h-11"
                    >
                      {draft.submitting
                        ? copy.disputeSection.submittingBtn
                        : dispute.submittedReceiptNo
                          ? copy.disputeSection.submittedBtn
                          : copy.disputeSection.submitBtn}
                    </Button>
                  </div>
                </article>
              )
            })}
          </div>
        )}
      </section>

      <QuotesReconcileDrawer
        open={drawerOpen}
        onOpenChange={(open) => {
          if (!reconcileSubmitting) {
            setDrawerOpen(open)
          }
        }}
        item={activeDrawerSlip}
        actorRole={snapshot.actorRole}
        noteValue={activeDrawerSlip ? (reconcileNotesByRef[activeDrawerSlip.shortRef] ?? '') : ''}
        onNoteChange={(nextNote) => {
          if (!activeDrawerSlip) return
          setReconcileNotesByRef((prev) => ({
            ...prev,
            [activeDrawerSlip.shortRef]: nextNote,
          }))
          if (reconcileError === 'NOTE_REQUIRED' || reconcileError === 'SUBMIT_FAILED') {
            setReconcileError(null)
          }
        }}
        errorCode={reconcileError}
        submitting={reconcileSubmitting}
        onSubmit={() => void handleSubmitReconcile()}
        viewportMode={viewportMode}
        copy={copy}
      />
    </div>
  )
}

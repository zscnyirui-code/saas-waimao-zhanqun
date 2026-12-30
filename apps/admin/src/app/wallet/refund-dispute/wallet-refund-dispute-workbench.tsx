'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { ReaderTime } from '@/components/local-time'
import { Button } from '@/components/ui/button'
import { DataRow } from '@/components/ui/data-row'
import { StepUpDialog } from '@/components/ui/step-up-dialog'
import { validateStepUpTotpCode } from '@/components/ui/toast-store'
import { walletTaskName } from '../task-name'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { RefundDisputeOverlay } from './refund-dispute-overlay'
import {
  applyApprovedRefundToBalance,
  applyOverageDecisionToState,
  computeEffectiveRouteRefundCap,
  createUnconnectedWalletSnapshot,
  DISPUTE_REASON_CATEGORIES,
  type DisputeReasonCategory,
  type DisputeSubmittedReceipt,
  type DisputeValidationErrorCode,
  formatMinorAmount,
  formatMinorToPlainMajor,
  type NormalizedOverageHoldItem,
  type NormalizedUsageChargeItem,
  type NormalizedWalletRefundDisputeSnapshot,
  normalizeWalletRefundDisputeSnapshot,
  type OverageDecisionAction,
  type OverageDecisionReceipt,
  type OverageHoldStatus,
  type OverageValidationErrorCode,
  parseRefundDisputeApiResponse,
  REFUND_REASON_CODES,
  type RefundReasonCode,
  type RefundSubmittedReceipt,
  type RefundValidationErrorCode,
  redactRawUuids,
  toShortEntityRef,
  type UsageChargeStatus,
  validateDisputeRequestInput,
  validateOverageAuthInput,
  validateRefundRequestInput,
  type WalletRefundDisputeSnapshotInput,
} from './wallet-refund-dispute-model'

export interface WalletRefundDisputeWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly autoFetch?: boolean
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly initialSnapshot?: WalletRefundDisputeSnapshotInput
  /** False for a role that reads the wallet but does not decide about it (admin) */
  readonly canDecide?: boolean
}

interface ValidatedRefundDraft {
  readonly amountMinor: bigint
  readonly currency: NormalizedUsageChargeItem['currency']
  readonly sourceRouteRef: string
  readonly sourceRouteLabel: string
  readonly reasonCode: RefundReasonCode
  readonly cleanNote: string
}

function chargeStatusBadgeClass(status: UsageChargeStatus): string {
  switch (status) {
    case 'SETTLED':
      return 'border-ok/30 bg-ok-soft text-ok'
    case 'PENDING_HOLD':
      return 'border-warn/30 bg-warn-soft text-warn'
    case 'DISPUTED':
      return 'border-info/30 bg-info-soft text-info'
    case 'DECLINED':
    case 'REFUNDED':
      return 'border-line bg-surface-muted text-ink-muted'
  }
}

/** The dialog scrolls on a phone: an error below the fold would look like nothing happened */
const reveal = (node: HTMLElement | null) => node?.scrollIntoView?.({ block: 'nearest' })

function overageStatusBadgeClass(status: OverageHoldStatus): string {
  switch (status) {
    case 'PENDING_AUTH':
      return 'border-warn/30 bg-warn-soft text-warn'
    case 'AUTHORIZED':
      return 'border-ok/30 bg-ok-soft text-ok'
    case 'REJECTED_ABORTED':
      return 'border-line bg-surface-muted text-ink-muted'
  }
}

export function WalletRefundDisputeWorkbench(props: WalletRefundDisputeWorkbenchProps) {
  const { locale, autoFetch, viewportMode = 'auto', initialSnapshot, canDecide = true } = props
  const copy = locale === 'en' ? enMessages : zhMessages
  const baseId = useId()
  const shouldAutoFetch = autoFetch ?? initialSnapshot === undefined

  const [appliedInitialSnapshot, setAppliedInitialSnapshot] = useState<WalletRefundDisputeSnapshotInput | undefined>(initialSnapshot)
  const [phase, setPhase] = useState<'loading' | 'ready' | 'error' | 'forbidden'>(() => (shouldAutoFetch ? 'loading' : 'ready'))
  const [snapshot, setSnapshot] = useState<NormalizedWalletRefundDisputeSnapshot>(() =>
    initialSnapshot ? normalizeWalletRefundDisputeSnapshot(initialSnapshot) : createUnconnectedWalletSnapshot(),
  )

  const fetchSeqRef = useRef(0)
  const abortRef = useRef<AbortController | null>(null)

  // 原路退回弹层与 OX01 二次验证状态
  const [refundOverlayOpen, setRefundOverlayOpen] = useState(false)
  const [selectedRouteRef, setSelectedRouteRef] = useState('')
  const [refundAmountMajor, setRefundAmountMajor] = useState('')
  const [refundReasonCode, setRefundReasonCode] = useState<RefundReasonCode>('UNUSED_PROJECT_BALANCE')
  const [refundNote, setRefundNote] = useState('')
  const [refundFieldErrors, setRefundFieldErrors] = useState<Partial<Record<'psp' | 'route' | 'amount' | 'reason', RefundValidationErrorCode>>>({})
  const [pendingRefundDraft, setPendingRefundDraft] = useState<ValidatedRefundDraft | null>(null)
  const [stepUpOpen, setStepUpOpen] = useState(false)
  const [submittingRefund, setSubmittingRefund] = useState(false)
  const [refundSubmitError, setRefundSubmitError] = useState<string | null>(null)
  const [latestRefundReceipt, setLatestRefundReceipt] = useState<RefundSubmittedReceipt | null>(null)

  // 单笔消耗账单争议（OX13）弹层状态
  const [disputeTargetRef, setDisputeTargetRef] = useState<string | null>(null)
  const [disputeCategory, setDisputeCategory] = useState<DisputeReasonCategory>('DUPLICATE_CHARGE')
  const [disputeDetail, setDisputeDetail] = useState('')
  const [disputeFieldErrors, setDisputeFieldErrors] = useState<Partial<Record<'charge' | 'category' | 'detail', DisputeValidationErrorCode>>>({})
  const [disputeSubmitError, setDisputeSubmitError] = useState<string | null>(null)
  const [submittingDispute, setSubmittingDispute] = useState(false)
  const [latestDisputeReceipt, setLatestDisputeReceipt] = useState<DisputeSubmittedReceipt | null>(null)

  // 任务超额预算授权弹层状态
  const [overageTargetRef, setOverageTargetRef] = useState<string | null>(null)
  const [authorizedCapMajor, setAuthorizedCapMajor] = useState('')
  const [overageRiskAccepted, setOverageRiskAccepted] = useState(false)
  const [overageFieldErrors, setOverageFieldErrors] = useState<Partial<Record<'riskAccepted' | 'authorizedCapMajor', OverageValidationErrorCode>>>({})
  const [overageSubmitError, setOverageSubmitError] = useState<string | null>(null)
  const [submittingOverage, setSubmittingOverage] = useState(false)
  const [latestOverageReceipt, setLatestOverageReceipt] = useState<OverageDecisionReceipt | null>(null)

  if (appliedInitialSnapshot !== initialSnapshot && !shouldAutoFetch) {
    setAppliedInitialSnapshot(initialSnapshot)
    setSnapshot(initialSnapshot ? normalizeWalletRefundDisputeSnapshot(initialSnapshot) : createUnconnectedWalletSnapshot())
    setPhase('ready')
    setRefundOverlayOpen(false)
    setStepUpOpen(false)
    setPendingRefundDraft(null)
    setDisputeTargetRef(null)
    setOverageTargetRef(null)
  }

  const loadSnapshot = useCallback(async () => {
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    const seq = ++fetchSeqRef.current
    setPhase('loading')

    try {
      const res = await fetch('/api/wallet/refund-dispute', {
        method: 'GET',
        mode: 'same-origin',
        cache: 'no-store',
        signal: controller.signal,
      })
      if (controller.signal.aborted || seq !== fetchSeqRef.current) return

      if (res.status === 403) {
        setPhase('forbidden')
        return
      }

      // B-007 支付机构未接入诚实守卫：404 / 501 / 503 统一进入诚实未接入态，隐藏自动原路退回按钮
      if (res.status === 404 || res.status === 501 || res.status === 503) {
        setSnapshot(createUnconnectedWalletSnapshot())
        setPhase('ready')
        return
      }

      if (!res.ok) {
        setPhase('error')
        return
      }

      const parsed = parseRefundDisputeApiResponse(await res.json().catch(() => null))
      if (controller.signal.aborted || seq !== fetchSeqRef.current) return
      if (!parsed) {
        setPhase('error')
        return
      }

      setSnapshot(parsed)
      setPhase('ready')
    } catch {
      if (!controller.signal.aborted && seq === fetchSeqRef.current) {
        setPhase('error')
      }
    }
  }, [])

  useEffect(() => {
    const fetchOnMount = props.autoFetch ?? props.initialSnapshot === undefined
    if (fetchOnMount) {
      void loadSnapshot()
    }
    return () => {
      abortRef.current?.abort()
    }
  }, [props, loadSnapshot])

  const activeCurrency = snapshot.balance?.currency ?? 'CNY'
  const selectedRoute = useMemo(
    () => snapshot.sourceRoutes.find((r) => r.shortRef === selectedRouteRef) ?? snapshot.sourceRoutes[0] ?? null,
    [snapshot.sourceRoutes, selectedRouteRef],
  )
  const effectiveRefundCapMinor = useMemo(
    () => computeEffectiveRouteRefundCap(snapshot.balance?.refundableMinor ?? 0n, selectedRoute),
    [snapshot.balance, selectedRoute],
  )

  const activeDisputeCharge = useMemo(
    () => (disputeTargetRef ? (snapshot.usageCharges.find((c) => c.shortRef === disputeTargetRef) ?? null) : null),
    [disputeTargetRef, snapshot.usageCharges],
  )

  const activeOverageHold = useMemo(
    () => (overageTargetRef ? (snapshot.overageHolds.find((h) => h.shortRef === overageTargetRef) ?? null) : null),
    [overageTargetRef, snapshot.overageHolds],
  )

  const handleOpenRefundOverlay = () => {
    if (!snapshot.pspConnected || submittingRefund) return
    const defaultRoute = snapshot.sourceRoutes[0] ?? null
    setSelectedRouteRef(defaultRoute?.shortRef ?? '')
    const cap = computeEffectiveRouteRefundCap(snapshot.balance?.refundableMinor ?? 0n, defaultRoute)
    setRefundAmountMajor(cap > 0n ? formatMinorToPlainMajor(cap, activeCurrency) : '')
    setRefundReasonCode('UNUSED_PROJECT_BALANCE')
    setRefundNote('')
    setRefundFieldErrors({})
    setRefundSubmitError(null)
    setRefundOverlayOpen(true)
  }

  const handleProceedToStepUp = () => {
    if (submittingRefund) return
    const validation = validateRefundRequestInput({
      pspConnected: snapshot.pspConnected,
      amountMajor: refundAmountMajor,
      currency: activeCurrency,
      refundableMinor: snapshot.balance?.refundableMinor ?? 0n,
      selectedRoute,
      reasonCode: refundReasonCode,
      note: refundNote,
    })

    if (!validation.ok) {
      setRefundFieldErrors(validation.errors)
      return
    }

    setRefundFieldErrors({})
    setPendingRefundDraft({
      amountMinor: validation.amountMinor,
      currency: activeCurrency,
      sourceRouteRef: validation.sourceRouteRef,
      sourceRouteLabel: selectedRoute ? `${selectedRoute.channelLabel} (${selectedRoute.maskedAccount})` : validation.sourceRouteRef,
      reasonCode: validation.reasonCode,
      cleanNote: validation.cleanNote,
    })
    setRefundOverlayOpen(false)
    setStepUpOpen(true)
  }

  // OX01 二次验证通过回调：未通过 6 位 TOTP 校验或支付机构未连接时绝不发出 POST /api/wallet/refunds 请求！
  const handleVerifiedRefund = async (totpCode: string) => {
    const trimmedCode = totpCode.trim()
    if (!validateStepUpTotpCode(trimmedCode) || !pendingRefundDraft || !snapshot.pspConnected || submittingRefund) {
      return
    }

    const draft = pendingRefundDraft
    setStepUpOpen(false)
    setSubmittingRefund(true)
    setRefundSubmitError(null)

    try {
      const res = await fetch('/api/wallet/refunds', {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        headers: {
          'Content-Type': 'application/json',
          'X-Step-Up-Code': trimmedCode,
        },
        body: JSON.stringify({
          amountMinor: String(draft.amountMinor),
          amountMajor: formatMinorToPlainMajor(draft.amountMinor, draft.currency),
          currency: draft.currency,
          sourceRouteRef: draft.sourceRouteRef,
          reasonCode: draft.reasonCode,
          note: draft.cleanNote,
          totpCode: trimmedCode,
        }),
      })

      const rawJson = (await res.json().catch(() => null)) as Record<string, unknown> | null

      // B-007 未连接诚实守卫：返回 404 / 501 / 503 或 pspConnected: false 时隐藏原路退回按钮并诚实说明，绝不伪造退款成功！
      if (res.status === 404 || res.status === 501 || res.status === 503 || rawJson?.pspConnected === false) {
        setSnapshot((prev) => ({ ...prev, pspConnected: false }))
        setPendingRefundDraft(null)
        return
      }

      if (!res.ok) {
        setRefundSubmitError(copy.refundSection.submitErrorBanner)
        return
      }

      const rawId = typeof rawJson?.refundId === 'string' ? rawJson.refundId : `${draft.sourceRouteRef}:${String(draft.amountMinor)}`
      const rawTs = typeof rawJson?.submittedAt === 'string' ? rawJson.submittedAt : '2026-12-16T10:00:00Z'

      setSnapshot((prev) => ({
        ...prev,
        balance: prev.balance ? applyApprovedRefundToBalance(prev.balance, draft.amountMinor) : null,
      }))
      setLatestRefundReceipt({
        refundRef: toShortEntityRef(rawId, 'RFD'),
        sourceRouteLabel: draft.sourceRouteLabel,
        amountMinor: draft.amountMinor,
        currency: draft.currency,
        submittedAt: redactRawUuids(rawTs, 'TIM'),
      })
      setPendingRefundDraft(null)
    } catch {
      setRefundSubmitError(copy.refundSection.submitErrorBanner)
    } finally {
      setSubmittingRefund(false)
    }
  }

  const handleOpenDisputeOverlay = (charge: NormalizedUsageChargeItem) => {
    if (!charge.canDispute || charge.status !== 'SETTLED' || submittingDispute) return
    setDisputeTargetRef(charge.shortRef)
    setDisputeCategory('DUPLICATE_CHARGE')
    setDisputeDetail('')
    setDisputeFieldErrors({})
    setDisputeSubmitError(null)
  }

  const handleSubmitDispute = async () => {
    if (!activeDisputeCharge || submittingDispute) return

    const validation = validateDisputeRequestInput({
      targetCharge: activeDisputeCharge,
      category: disputeCategory,
      detail: disputeDetail,
    })

    if (!validation.ok) {
      setDisputeFieldErrors(validation.errors)
      return
    }

    setDisputeFieldErrors({})
    setDisputeSubmitError(null)
    setSubmittingDispute(true)

    try {
      const res = await fetch('/api/wallet/disputes', {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chargeRef: validation.chargeShortRef,
          amountMinor: String(activeDisputeCharge.amountMinor),
          currency: activeDisputeCharge.currency,
          category: validation.category,
          detail: validation.cleanDetail,
        }),
      })

      if (res.status === 404 || res.status === 501 || res.status === 503) {
        setDisputeSubmitError(copy.disputeOverlay.unconnectedManualError)
        return
      }

      if (!res.ok) {
        setDisputeSubmitError(copy.disputeOverlay.submitFailedError)
        return
      }

      const rawJson = (await res.json().catch(() => null)) as Record<string, unknown> | null
      const rawId = typeof rawJson?.disputeId === 'string' ? rawJson.disputeId : `${validation.chargeShortRef}:${validation.category}`
      const rawTs = typeof rawJson?.submittedAt === 'string' ? rawJson.submittedAt : '2026-12-16T10:15:00Z'

      setSnapshot((prev) => ({
        ...prev,
        usageCharges: prev.usageCharges.map((item) =>
          item.shortRef === validation.chargeShortRef ? { ...item, status: 'DISPUTED', canDispute: false } : item,
        ),
      }))
      setLatestDisputeReceipt({
        disputeRef: toShortEntityRef(rawId, 'DSP'),
        chargeShortRef: validation.chargeShortRef,
        category: validation.category,
        submittedAt: redactRawUuids(rawTs, 'TIM'),
      })
      setDisputeTargetRef(null)
    } catch {
      setDisputeSubmitError(copy.disputeOverlay.submitFailedError)
    } finally {
      setSubmittingDispute(false)
    }
  }

  const handleOpenOverageOverlay = (hold: NormalizedOverageHoldItem) => {
    if (hold.status !== 'PENDING_AUTH' || submittingOverage) return
    setOverageTargetRef(hold.shortRef)
    setAuthorizedCapMajor(formatMinorToPlainMajor(hold.requestedTotalMinor, hold.currency))
    setOverageRiskAccepted(false)
    setOverageFieldErrors({})
    setOverageSubmitError(null)
  }

  const executeOverageDecision = async (action: OverageDecisionAction, validatedCapMinor?: bigint) => {
    if (!activeOverageHold || submittingOverage) return
    const targetHold = activeOverageHold
    setSubmittingOverage(true)
    setOverageSubmitError(null)

    try {
      const res = await fetch(`/api/wallet/holds/${encodeURIComponent(targetHold.shortRef)}/decision`, {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          holdRef: targetHold.shortRef,
          action,
          authorizedCapMinor: String(validatedCapMinor ?? targetHold.approvedBudgetMinor),
          currency: targetHold.currency,
        }),
      })

      const answer = (await res.json().catch(() => null)) as Record<string, unknown> | null
      // A receipt only for a decision the server recorded; anything else leaves the item open
      if (!res.ok || typeof answer?.receiptRef !== 'string' || typeof answer.actedAt !== 'string') {
        const running = res.status === 409 && answer?.code === 'hold_running'
        const failed = running ? copy.overageOverlay.holdRunningError : copy.overageOverlay.submitFailedError
        setOverageSubmitError(res.status === 403 ? copy.overageSection.ownerOrFinance : failed)
        return
      }

      const applied = applyOverageDecisionToState({
        hold: targetHold,
        balance: snapshot.balance,
        action,
        authorizedCapMinor: validatedCapMinor,
        actedAt: answer.actedAt,
        receiptRef: answer.receiptRef,
        pspConnected: snapshot.pspConnected,
      })

      setSnapshot((prev) => ({
        ...prev,
        balance: applied.balance,
        overageHolds: prev.overageHolds.map((h) => (h.shortRef === targetHold.shortRef ? applied.hold : h)),
      }))
      setLatestOverageReceipt(applied.receipt)
      setOverageTargetRef(null)
    } catch {
      setOverageSubmitError(copy.overageOverlay.submitFailedError)
    } finally {
      setSubmittingOverage(false)
    }
  }

  const handleConfirmOverage = () => {
    if (!activeOverageHold || submittingOverage) return
    const validation = validateOverageAuthInput({
      riskAccepted: overageRiskAccepted,
      authorizedCapMajor,
      requestedTotalMinor: activeOverageHold.requestedTotalMinor,
      currency: activeOverageHold.currency,
    })
    if (!validation.ok) {
      setOverageFieldErrors(validation.errors)
      return
    }
    setOverageFieldErrors({})
    void executeOverageDecision('AUTHORIZE_OVERAGE', validation.authorizedCapMinor)
  }

  const handleRejectOverage = () => {
    if (!activeOverageHold || submittingOverage) return
    setOverageFieldErrors({})
    void executeOverageDecision('REJECT_RELEASE_HOLD')
  }

  if (phase === 'loading') {
    return (
      <div data-workbench-state="loading" aria-busy="true" className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-5">
        <p className="type-body text-ink-muted">{copy.states.loadingTitle}</p>
        <div className="h-16 rounded-[var(--radius-control)] bg-surface-muted" />
      </div>
    )
  }

  if (phase === 'forbidden') {
    return (
      <section data-workbench-state="forbidden" role="alert" className="min-w-0 space-y-2 rounded-[var(--radius-card)] border border-warn/30 bg-warn-soft p-5">
        <h2 className="type-h2 text-ink">{copy.states.forbiddenTitle}</h2>
        <p className="type-body text-ink [overflow-wrap:anywhere]">{copy.states.forbiddenBody}</p>
      </section>
    )
  }

  if (phase === 'error') {
    return (
      <div
        data-slot="wallet-load-error"
        role="alert"
        className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border border-danger/30 bg-danger-soft p-5"
      >
        <div className="min-w-0 flex-1 space-y-1">
          <h2 className="type-h3 text-danger">{copy.states.loadErrorTitle}</h2>
          <p className="type-caption text-ink [overflow-wrap:anywhere]">{copy.states.loadErrorBody}</p>
        </div>
        <Button type="button" variant="outline" data-action="retry-load" onClick={() => void loadSnapshot()} className="min-h-11">
          {copy.states.retryBtn}
        </Button>
      </div>
    )
  }

  const routeSelectId = `${baseId}-refund-route`
  const routeErrorId = `${baseId}-refund-route-err`
  const amountInputId = `${baseId}-refund-amount`
  const amountHintId = `${baseId}-refund-amount-hint`
  const amountErrorId = `${baseId}-refund-amount-err`
  const reasonSelectId = `${baseId}-refund-reason`
  const noteInputId = `${baseId}-refund-note`

  const disputeCategoryId = `${baseId}-dispute-category`
  const disputeDetailId = `${baseId}-dispute-detail`
  const disputeDetailHintId = `${baseId}-dispute-detail-hint`
  const disputeDetailErrId = `${baseId}-dispute-detail-err`

  const overageCapInputId = `${baseId}-overage-cap`
  const overageCapHintId = `${baseId}-overage-cap-hint`
  const overageCapErrId = `${baseId}-overage-cap-err`
  const overageRiskCheckboxId = `${baseId}-overage-risk`
  const overageRiskDescId = `${baseId}-overage-risk-desc`
  const overageRiskErrId = `${baseId}-overage-risk-err`

  const refundAmountErrMsg = refundFieldErrors.amount ? copy.refundOverlay.errors[refundFieldErrors.amount] : null
  const refundRouteErrMsg = refundFieldErrors.route ? copy.refundOverlay.errors[refundFieldErrors.route] : null
  const disputeDetailErrMsg = disputeFieldErrors.detail ? copy.disputeOverlay.errors[disputeFieldErrors.detail] : null
  const overageCapErrMsg = overageFieldErrors.authorizedCapMajor ? copy.overageOverlay.errors[overageFieldErrors.authorizedCapMajor] : null
  const overageRiskErrMsg = overageFieldErrors.riskAccepted ? copy.overageOverlay.errors[overageFieldErrors.riskAccepted] : null

  return (
    <div className="min-w-0 space-y-6">
      {/* B-007 支付机构未接入诚实守卫横幅 + 免费建站与询盘不受影响提示 */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {!snapshot.pspConnected ? (
          <div
            data-notice="psp-unconnected"
            className="flex min-w-0 flex-col justify-between gap-3 rounded-[var(--radius-card)] border border-warn/30 bg-warn-soft p-4"
          >
            <div className="min-w-0 space-y-1">
              <h2 className="type-h3 text-ink [overflow-wrap:anywhere]">{copy.notices.pspUnconnectedTitle}</h2>
              <p className="type-caption text-ink [overflow-wrap:anywhere]">{copy.notices.pspUnconnectedBody}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button asChild variant="outline" size="sm" className="min-h-11">
                <Link href="/wallet/refund-invoice-sample" className="min-h-11">
                  {copy.notices.pspUnconnectedRefundCta}
                </Link>
              </Button>
              <Button asChild variant="outline" size="sm" className="min-h-11">
                <Link href="/wallet/billing" className="min-h-11">
                  {copy.notices.pspUnconnectedBillingCta}
                </Link>
              </Button>
              <Button asChild variant="outline" size="sm" className="min-h-11">
                <Link href="/settings" className="min-h-11">
                  {copy.notices.pspUnconnectedTicketCta}
                </Link>
              </Button>
              {shouldAutoFetch ? (
                <Button type="button" variant="outline" size="sm" onClick={() => void loadSnapshot()} className="min-h-11">
                  {copy.notices.refreshStatusCta}
                </Button>
              ) : null}
            </div>
          </div>
        ) : null}

        <div
          data-notice="free-core-unaffected"
          className="flex min-w-0 flex-col justify-between gap-2 rounded-[var(--radius-card)] border border-line bg-surface-muted p-4"
        >
          <h2 className="type-h3 text-ink">{copy.notices.freeCoreTitle}</h2>
          <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.notices.freeCoreBody}</p>
        </div>
      </div>

      {/* 权威操作回执区（原路退回 / 账单争议 / 超额授权） */}
      {latestRefundReceipt ? (
        <section data-section="refund-receipt" role="status" className="min-w-0 space-y-2 rounded-[var(--radius-card)] border border-ok/30 bg-ok-soft p-4">
          <h2 className="type-body-strong text-ok">{copy.receipts.refundTitle}</h2>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
            <DataRow label={copy.receipts.refundRefLabel} value={latestRefundReceipt.refundRef} />
            <DataRow label={copy.receipts.refundRouteLabel} value={latestRefundReceipt.sourceRouteLabel} />
            <DataRow label={copy.receipts.refundAmountLabel} value={formatMinorAmount(latestRefundReceipt.amountMinor, locale, latestRefundReceipt.currency)} />
            <DataRow label={copy.receipts.refundTimeLabel} value={<ReaderTime value={latestRefundReceipt.submittedAt} />} />
          </div>
        </section>
      ) : null}

      {latestDisputeReceipt ? (
        <section data-section="dispute-receipt" role="status" className="min-w-0 space-y-2 rounded-[var(--radius-card)] border border-ok/30 bg-ok-soft p-4">
          <h2 className="type-body-strong text-ok">{copy.receipts.disputeTitle}</h2>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
            <DataRow label={copy.receipts.disputeRefLabel} value={latestDisputeReceipt.disputeRef} />
            <DataRow label={copy.receipts.disputeChargeRefLabel} value={latestDisputeReceipt.chargeShortRef} />
            <DataRow label={copy.receipts.disputeCategoryLabel} value={copy.disputeOverlay.categoryOptions[latestDisputeReceipt.category]} />
            <DataRow label={copy.receipts.disputeTimeLabel} value={<ReaderTime value={latestDisputeReceipt.submittedAt} />} />
          </div>
        </section>
      ) : null}

      {latestOverageReceipt ? (
        <section data-section="overage-receipt" role="status" className="min-w-0 space-y-2 rounded-[var(--radius-card)] border border-ok/30 bg-ok-soft p-4">
          <h2 className="type-body-strong text-ok">{copy.receipts.overageTitle}</h2>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-5">
            <DataRow label={copy.receipts.overageRefLabel} value={latestOverageReceipt.receiptRef} />
            <DataRow label={copy.receipts.overageHoldRefLabel} value={latestOverageReceipt.holdShortRef} />
            <DataRow label={copy.receipts.overageDecisionLabel} value={copy.receipts.overageDecisionValues[latestOverageReceipt.action]} />
            <DataRow
              label={copy.receipts.overageFrozenAfterLabel}
              value={formatMinorAmount(latestOverageReceipt.frozenHoldMinor, locale, latestOverageReceipt.currency)}
            />
            <DataRow label={copy.receipts.overageTimeLabel} value={<ReaderTime value={latestOverageReceipt.actedAt} />} />
          </div>
        </section>
      ) : null}

      {/* 顶部四维精确余额核算指标（待到账与冻结额严禁计入可退余额） */}
      <section aria-label={copy.pageTitle} className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="min-w-0 space-y-1 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
          <p className="type-caption text-ink-muted">{copy.metrics.settledBalanceLabel}</p>
          <p data-wallet-metric="settled-balance" className="type-metric tabular-nums text-ink [overflow-wrap:anywhere]">
            {snapshot.balance ? formatMinorAmount(snapshot.balance.settledBalanceMinor, locale, activeCurrency) : copy.metrics.unconnectedValue}
          </p>
          <p className="type-caption text-ink-subtle">{snapshot.balance ? copy.metrics.settledBalanceHint : copy.metrics.unconnectedHint}</p>
        </div>

        <div className="min-w-0 space-y-1 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
          <p className="type-caption text-ink-muted">{copy.metrics.pendingArrivalLabel}</p>
          <p data-wallet-metric="pending-arrival" className="type-metric tabular-nums text-ink [overflow-wrap:anywhere]">
            {snapshot.balance ? formatMinorAmount(snapshot.balance.pendingArrivalMinor, locale, activeCurrency) : copy.metrics.unconnectedValue}
          </p>
          <p className="type-caption text-warn">{snapshot.balance ? copy.metrics.pendingArrivalHint : copy.metrics.unconnectedHint}</p>
        </div>

        <div className="min-w-0 space-y-1 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
          <p className="type-caption text-ink-muted">{copy.metrics.frozenHoldLabel}</p>
          <p data-wallet-metric="frozen-hold" className="type-metric tabular-nums text-ink [overflow-wrap:anywhere]">
            {snapshot.balance ? formatMinorAmount(snapshot.balance.frozenHoldMinor, locale, activeCurrency) : copy.metrics.unconnectedValue}
          </p>
          <p className="type-caption text-ink-subtle">{snapshot.balance ? copy.metrics.frozenHoldHint : copy.metrics.unconnectedHint}</p>
        </div>

        <div className="min-w-0 space-y-1 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
          <p className="type-caption text-ink-muted">{copy.metrics.refundableCapLabel}</p>
          <p data-wallet-metric="refundable-cap" className="type-metric tabular-nums text-ink [overflow-wrap:anywhere]">
            {snapshot.balance ? formatMinorAmount(snapshot.balance.refundableMinor, locale, activeCurrency) : copy.metrics.unconnectedValue}
          </p>
          <p className="type-caption text-ink-subtle">{snapshot.balance ? copy.metrics.refundableCapHint : copy.metrics.unconnectedHint}</p>
        </div>
      </section>

      {/* 分区 1：原路退回未用余额（强制 OX01 6 位 TOTP 二次验证；B-007 未接时严格隐藏自动退回按钮） */}
      <section
        data-section="unused-balance-refund"
        aria-labelledby={`${baseId}-refund-heading`}
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            <h2 id={`${baseId}-refund-heading`} className="type-h2 text-ink">
              {copy.refundSection.title}
            </h2>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.refundSection.subtitle}</p>
          </div>

          {snapshot.pspConnected ? (
            <Button
              type="button"
              data-action="open-refund-overlay"
              disabled={!snapshot.balance || snapshot.balance.refundableMinor <= 0n || submittingRefund}
              onClick={handleOpenRefundOverlay}
              className="min-h-11"
            >
              {copy.refundSection.openRefundBtn}
            </Button>
          ) : (
            <span
              data-psp-refund-guard="hidden"
              className="inline-flex rounded-full border border-warn/30 bg-warn-soft px-3 py-1.5 type-caption font-medium text-warn [overflow-wrap:anywhere]"
            >
              {copy.refundSection.pspUnconnectedInline}
            </span>
          )}
        </div>

        {refundSubmitError ? (
          <div
            data-refund-submit-error=""
            role="alert"
            className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3 type-caption text-danger"
          >
            {refundSubmitError}
          </div>
        ) : null}

        {snapshot.pspConnected && snapshot.balance && snapshot.balance.refundableMinor <= 0n ? (
          <p className="type-caption text-ink-muted">{copy.refundSection.noRefundableHint}</p>
        ) : null}

        <div className="space-y-2">
          <h3 className="type-body-strong text-ink">{copy.refundSection.routesHeading}</h3>
          {snapshot.sourceRoutes.length === 0 ? (
            <p className="rounded-[var(--radius-control)] border border-line bg-canvas p-3.5 type-caption text-ink-muted">{copy.refundSection.routesEmpty}</p>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {snapshot.sourceRoutes.map((route) => (
                <div
                  key={route.shortRef}
                  data-source-route={route.shortRef}
                  className="min-w-0 space-y-1 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="type-body-strong text-ink [overflow-wrap:anywhere]">{route.channelLabel}</span>
                    <span className="font-mono type-caption text-ink-muted">{route.maskedAccount}</span>
                  </div>
                  <p className="type-caption text-ink-subtle">
                    {route.shortRef}
                    {route.maxRouteRefundableMinor !== null
                      ? ` · ${copy.refundSection.routeCapPrefix}${formatMinorAmount(route.maxRouteRefundableMinor, locale, activeCurrency)}`
                      : ''}
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* 分区 2：单笔消耗账单争议（OX13 — 仅 SETTLED 已结算流水可发起争议） */}
      <section
        data-section="single-charge-disputes"
        aria-labelledby={`${baseId}-dispute-heading`}
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="min-w-0 space-y-1">
          <h2 id={`${baseId}-dispute-heading`} className="type-h2 text-ink">
            {copy.disputeSection.title}
          </h2>
          <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.disputeSection.subtitle}</p>
        </div>

        {snapshot.usageCharges.length === 0 ? (
          <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-4 type-body text-ink-muted">{copy.disputeSection.emptyCharges}</div>
        ) : (
          <>
            {/* 桌面端 1440px 语义化数据表 */}
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-line text-xs text-ink-muted">
                    <th scope="col" className="py-2.5 pr-3 font-medium">
                      {copy.disputeSection.colRef}
                    </th>
                    <th scope="col" className="px-3 py-2.5 font-medium">
                      {copy.disputeSection.colTitle}
                    </th>
                    <th scope="col" className="px-3 py-2.5 font-medium">
                      {copy.disputeSection.colSettledAt}
                    </th>
                    <th scope="col" className="px-3 py-2.5 font-medium">
                      {copy.disputeSection.colAmount}
                    </th>
                    <th scope="col" className="px-3 py-2.5 font-medium">
                      {copy.disputeSection.colStatus}
                    </th>
                    <th scope="col" className="py-2.5 pl-3 text-right font-medium">
                      {copy.disputeSection.colAction}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {snapshot.usageCharges.map((charge) => (
                    <tr key={charge.shortRef} data-charge-row={charge.shortRef} data-charge-status={charge.status}>
                      <td className="py-3 pr-3 font-mono text-xs text-ink-muted">{charge.shortRef}</td>
                      <td className="px-3 py-3">
                        <p className="font-medium text-ink [overflow-wrap:anywhere]">{walletTaskName(charge.title, locale)}</p>
                        {charge.moduleLabel ? <p className="text-xs text-ink-subtle">{charge.moduleLabel}</p> : null}
                        {charge.staffReply ? (
                          <p data-staff-reply="" className="mt-1 max-w-sm text-xs text-ink-muted [overflow-wrap:anywhere]">
                            {copy.disputeSection.staffReplyLabel}: {charge.staffReply}
                          </p>
                        ) : null}
                      </td>
                      <td className="px-3 py-3 text-xs text-ink-muted">
                        <ReaderTime value={charge.settledAt} />
                      </td>
                      <td className="px-3 py-3 tabular-nums font-medium text-ink">{formatMinorAmount(charge.amountMinor, locale, charge.currency)}</td>
                      <td className="px-3 py-3">
                        <span className={`inline-flex rounded-full border px-2.5 py-0.5 text-xs font-medium ${chargeStatusBadgeClass(charge.status)}`}>
                          {copy.disputeSection.statusLabels[charge.status]}
                        </span>
                      </td>
                      <td className="py-3 pl-3 text-right">
                        {charge.canDispute ? (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            data-action="open-dispute-overlay"
                            onClick={() => handleOpenDisputeOverlay(charge)}
                            className="min-h-11"
                          >
                            {copy.disputeSection.openDisputeBtn}
                          </Button>
                        ) : (
                          <span className="text-xs text-ink-subtle">{copy.disputeSection.nonDisputableHint}</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* 移动端 390px 零横向溢出卡片流 */}
            <div className="space-y-3 md:hidden">
              {snapshot.usageCharges.map((charge) => (
                <article
                  key={charge.shortRef}
                  data-charge-card={charge.shortRef}
                  data-charge-status={charge.status}
                  className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <p className="font-mono text-xs text-ink-muted">{charge.shortRef}</p>
                      <h3 className="type-body-strong text-ink [overflow-wrap:anywhere]">{walletTaskName(charge.title, locale)}</h3>
                      {charge.moduleLabel ? <p className="type-caption text-ink-subtle">{charge.moduleLabel}</p> : null}
                      {charge.staffReply ? (
                        <p data-staff-reply="" className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                          {copy.disputeSection.staffReplyLabel}: {charge.staffReply}
                        </p>
                      ) : null}
                    </div>
                    <span className={`inline-flex shrink-0 rounded-full border px-2.5 py-0.5 text-xs font-medium ${chargeStatusBadgeClass(charge.status)}`}>
                      {copy.disputeSection.statusLabels[charge.status]}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                    <DataRow label={copy.disputeSection.colSettledAt} value={<ReaderTime value={charge.settledAt} />} />
                    <DataRow label={copy.disputeSection.colAmount} value={formatMinorAmount(charge.amountMinor, locale, charge.currency)} />
                  </div>

                  {charge.canDispute ? (
                    <Button
                      type="button"
                      variant="outline"
                      data-action="open-dispute-overlay"
                      onClick={() => handleOpenDisputeOverlay(charge)}
                      className="min-h-11 w-full"
                    >
                      {copy.disputeSection.openDisputeBtn}
                    </Button>
                  ) : (
                    <p className="type-caption text-ink-subtle">{copy.disputeSection.nonDisputableHint}</p>
                  )}
                </article>
              ))}
            </div>
          </>
        )}
      </section>

      {/* 分区 3：任务超额预算授权确认 / 拒绝 */}
      <section
        data-section="task-overage-authorizations"
        aria-labelledby={`${baseId}-overage-heading`}
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="min-w-0 space-y-1">
          <h2 id={`${baseId}-overage-heading`} className="type-h2 text-ink">
            {copy.overageSection.title}
          </h2>
          <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.overageSection.subtitle}</p>
          {canDecide ? null : <p className="type-body font-medium text-ink [overflow-wrap:anywhere]">{copy.overageSection.ownerOrFinance}</p>}
        </div>

        {snapshot.overageHolds.length === 0 ? (
          <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-4 type-body text-ink-muted">{copy.overageSection.emptyHolds}</div>
        ) : (
          <div className="space-y-4">
            {snapshot.overageHolds.map((hold) => (
              <article
                key={hold.shortRef}
                data-overage-card=""
                data-overage-ref={hold.shortRef}
                data-overage-status={hold.status}
                className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-canvas p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono type-caption text-ink-muted">
                        {copy.overageSection.holdRefPrefix}
                        {hold.shortRef}
                      </span>
                      {hold.scopeLabel ? (
                        <span className="rounded-full bg-surface-muted px-2.5 py-0.5 type-caption text-ink-muted">
                          {walletTaskName(hold.scopeLabel, locale)}
                        </span>
                      ) : null}
                    </div>
                    <h3 className="type-h3 text-ink [overflow-wrap:anywhere]">{walletTaskName(hold.taskTitle, locale)}</h3>
                    <p className="type-caption text-ink-subtle">
                      {copy.overageSection.updatedAtPrefix}
                      <ReaderTime value={hold.updatedAt} />
                    </p>
                  </div>

                  <span className={`inline-flex shrink-0 rounded-full border px-3 py-1 type-caption font-medium ${overageStatusBadgeClass(hold.status)}`}>
                    {copy.overageSection.statusLabels[hold.status]}
                  </span>
                </div>

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
                  <DataRow label={copy.overageSection.approvedBudgetLabel} value={formatMinorAmount(hold.approvedBudgetMinor, locale, hold.currency)} />
                  <DataRow label={copy.overageSection.requestedTotalLabel} value={formatMinorAmount(hold.requestedTotalMinor, locale, hold.currency)} />
                  <DataRow label={copy.overageSection.overageDeltaLabel} value={formatMinorAmount(hold.overageDeltaMinor, locale, hold.currency)} />
                  <DataRow
                    label={copy.overageSection.frozenHoldLabel}
                    value={<span data-overage-field="frozen-hold">{formatMinorAmount(hold.frozenHoldMinor, locale, hold.currency)}</span>}
                  />
                </div>

                {hold.status === 'PENDING_AUTH' ? (
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    <Button
                      type="button"
                      data-action="open-overage-overlay"
                      disabled={!canDecide}
                      onClick={() => handleOpenOverageOverlay(hold)}
                      className="min-h-11"
                    >
                      {copy.overageSection.reviewOverageBtn}
                    </Button>
                  </div>
                ) : null}
              </article>
            ))}
          </div>
        )}
      </section>

      {/* 双形态弹层 1：原路退回未用余额申请表单（提交前切换至 OX01 StepUpDialog 二次验证） */}
      <RefundDisputeOverlay
        id="wallet-refund-overlay"
        open={refundOverlayOpen}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !submittingRefund) {
            setRefundOverlayOpen(false)
          }
        }}
        title={copy.refundOverlay.title}
        description={copy.refundOverlay.description}
        closeLabel={copy.refundOverlay.closeLabel}
        preventDismiss={submittingRefund}
        viewportMode={viewportMode}
        footer={
          <>
            <Button
              type="button"
              variant="outline"
              data-action="cancel-refund-overlay"
              disabled={submittingRefund}
              onClick={() => setRefundOverlayOpen(false)}
              className="min-h-11"
            >
              {copy.refundOverlay.cancelBtn}
            </Button>
            <Button type="button" data-action="proceed-refund-stepup" disabled={submittingRefund} onClick={handleProceedToStepUp} className="min-h-11">
              {submittingRefund ? copy.refundOverlay.submittingBtn : copy.refundOverlay.proceedStepUpBtn}
            </Button>
          </>
        }
      >
        <div className="min-w-0 space-y-4">
          {snapshot.balance ? (
            <div className="grid grid-cols-1 gap-2 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5 sm:grid-cols-2">
              <DataRow label={copy.refundOverlay.settledRowLabel} value={formatMinorAmount(snapshot.balance.settledBalanceMinor, locale, activeCurrency)} />
              <DataRow
                label={copy.refundOverlay.pendingExcludedRowLabel}
                value={formatMinorAmount(snapshot.balance.pendingArrivalMinor, locale, activeCurrency)}
              />
              <DataRow label={copy.refundOverlay.frozenExcludedRowLabel} value={formatMinorAmount(snapshot.balance.frozenHoldMinor, locale, activeCurrency)} />
              <DataRow label={copy.refundOverlay.refundableCapRowLabel} value={formatMinorAmount(effectiveRefundCapMinor, locale, activeCurrency)} />
            </div>
          ) : null}

          <div className="flex min-w-0 flex-col gap-1.5">
            <label htmlFor={routeSelectId} className="type-body-strong text-ink">
              {copy.refundOverlay.routeLabel}
            </label>
            <select
              id={routeSelectId}
              name="sourceRouteRef"
              value={selectedRoute?.shortRef ?? ''}
              aria-invalid={refundRouteErrMsg ? 'true' : 'false'}
              aria-describedby={refundRouteErrMsg ? routeErrorId : undefined}
              onChange={(e) => {
                setSelectedRouteRef(e.target.value)
                if (refundFieldErrors.route) setRefundFieldErrors((prev) => ({ ...prev, route: undefined }))
              }}
              className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink hover:border-line-strong focus-visible:border-brand aria-[invalid=true]:border-danger"
            >
              {snapshot.sourceRoutes.map((route) => (
                <option key={route.shortRef} value={route.shortRef}>
                  {route.channelLabel} ({route.maskedAccount})
                </option>
              ))}
            </select>
            {refundRouteErrMsg ? (
              <p id={routeErrorId} role="alert" className="type-caption text-danger">
                {refundRouteErrMsg}
              </p>
            ) : null}
          </div>

          <div className="flex min-w-0 flex-col gap-1.5">
            <label htmlFor={amountInputId} className="type-body-strong text-ink">
              {copy.refundOverlay.amountLabel}
            </label>
            <p id={amountHintId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
              {copy.refundOverlay.amountHint}
            </p>
            <input
              id={amountInputId}
              name="refundAmountMajor"
              type="text"
              inputMode="decimal"
              value={refundAmountMajor}
              aria-invalid={refundAmountErrMsg ? 'true' : 'false'}
              aria-describedby={refundAmountErrMsg ? `${amountHintId} ${amountErrorId}` : amountHintId}
              onChange={(e) => {
                setRefundAmountMajor(e.target.value)
                if (refundFieldErrors.amount) setRefundFieldErrors((prev) => ({ ...prev, amount: undefined }))
              }}
              className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2 text-sm tabular-nums text-ink hover:border-line-strong focus-visible:border-brand aria-[invalid=true]:border-danger"
            />
            <div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-action="fill-max-refundable"
                onClick={() => {
                  setRefundAmountMajor(formatMinorToPlainMajor(effectiveRefundCapMinor, activeCurrency))
                  if (refundFieldErrors.amount) setRefundFieldErrors((prev) => ({ ...prev, amount: undefined }))
                }}
                className="min-h-11"
              >
                {copy.refundOverlay.fillMaxBtn} ({formatMinorAmount(effectiveRefundCapMinor, locale, activeCurrency)})
              </Button>
            </div>
            {refundAmountErrMsg ? (
              <p id={amountErrorId} role="alert" className="type-caption text-danger">
                {refundAmountErrMsg}
              </p>
            ) : null}
          </div>

          <div className="flex min-w-0 flex-col gap-1.5">
            <label htmlFor={reasonSelectId} className="type-body-strong text-ink">
              {copy.refundOverlay.reasonLabel}
            </label>
            <select
              id={reasonSelectId}
              name="refundReasonCode"
              value={refundReasonCode}
              onChange={(e) => setRefundReasonCode(e.target.value as RefundReasonCode)}
              className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink hover:border-line-strong focus-visible:border-brand"
            >
              {REFUND_REASON_CODES.map((code) => (
                <option key={code} value={code}>
                  {copy.refundOverlay.reasonOptions[code]}
                </option>
              ))}
            </select>
          </div>

          <div className="flex min-w-0 flex-col gap-1.5">
            <label htmlFor={noteInputId} className="type-body-strong text-ink">
              {copy.refundOverlay.noteLabel}
            </label>
            <textarea
              id={noteInputId}
              name="refundNote"
              rows={2}
              value={refundNote}
              placeholder={copy.refundOverlay.notePlaceholder}
              onChange={(e) => setRefundNote(e.target.value)}
              className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface p-3 text-sm text-ink placeholder:text-ink-subtle hover:border-line-strong focus-visible:border-brand"
            />
          </div>
        </div>
      </RefundDisputeOverlay>

      {/* OX01 高敏操作二次验证（6 位 TOTP）：仅在开启时挂载，未验证通过绝不发 POST /api/wallet/refunds */}
      {stepUpOpen ? (
        <StepUpDialog
          open={stepUpOpen}
          locale={locale}
          actionTitle={copy.refundSection.stepUpActionTitle}
          riskSummary={
            pendingRefundDraft
              ? `${copy.refundSection.stepUpRiskPrefix}${formatMinorAmount(pendingRefundDraft.amountMinor, locale, pendingRefundDraft.currency)} (${pendingRefundDraft.sourceRouteLabel})`
              : copy.refundSection.stepUpRiskPrefix
          }
          onClose={() => setStepUpOpen(false)}
          onVerified={(totpCode) => void handleVerifiedRefund(totpCode)}
        />
      ) : null}

      {/* 双形态弹层 2：单笔消耗账单争议（OX13 — POST /api/wallet/disputes） */}
      <RefundDisputeOverlay
        id="wallet-dispute-overlay"
        open={activeDisputeCharge !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !submittingDispute) {
            setDisputeTargetRef(null)
          }
        }}
        title={copy.disputeOverlay.title}
        description={copy.disputeOverlay.description}
        closeLabel={copy.disputeOverlay.closeLabel}
        preventDismiss={submittingDispute}
        viewportMode={viewportMode}
        footer={
          <>
            <Button
              type="button"
              variant="outline"
              data-action="cancel-dispute"
              disabled={submittingDispute}
              onClick={() => setDisputeTargetRef(null)}
              className="min-h-11"
            >
              {copy.disputeOverlay.cancelBtn}
            </Button>
            <Button type="button" data-action="submit-dispute" disabled={submittingDispute} onClick={() => void handleSubmitDispute()} className="min-h-11">
              {submittingDispute ? copy.disputeOverlay.submittingBtn : copy.disputeOverlay.submitBtn}
            </Button>
          </>
        }
      >
        {activeDisputeCharge ? (
          <div className="min-w-0 space-y-4">
            <div className="grid grid-cols-1 gap-2 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5 sm:grid-cols-2">
              <DataRow label={copy.disputeOverlay.chargeRefLabel} value={activeDisputeCharge.shortRef} />
              <DataRow
                label={copy.disputeOverlay.chargeAmountLabel}
                value={formatMinorAmount(activeDisputeCharge.amountMinor, locale, activeDisputeCharge.currency)}
              />
              <DataRow label={copy.disputeOverlay.chargeTitleLabel} value={activeDisputeCharge.title} className="sm:col-span-2" />
              <DataRow
                label={copy.disputeOverlay.chargeSettledAtLabel}
                value={<ReaderTime value={activeDisputeCharge.settledAt} />}
                className="sm:col-span-2"
              />
            </div>

            {disputeSubmitError ? (
              <div
                data-dispute-submit-error=""
                role="alert"
                className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3 type-caption text-danger"
              >
                {disputeSubmitError}
              </div>
            ) : null}

            <div className="flex min-w-0 flex-col gap-1.5">
              <label htmlFor={disputeCategoryId} className="type-body-strong text-ink">
                {copy.disputeOverlay.categoryLabel}
              </label>
              <select
                id={disputeCategoryId}
                name="disputeCategory"
                value={disputeCategory}
                disabled={submittingDispute}
                onChange={(e) => setDisputeCategory(e.target.value as DisputeReasonCategory)}
                className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink hover:border-line-strong focus-visible:border-brand"
              >
                {DISPUTE_REASON_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {copy.disputeOverlay.categoryOptions[cat]}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex min-w-0 flex-col gap-1.5">
              <label htmlFor={disputeDetailId} className="type-body-strong text-ink">
                {copy.disputeOverlay.detailLabel}
              </label>
              <p id={disputeDetailHintId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                {copy.disputeOverlay.detailHint}
              </p>
              <textarea
                id={disputeDetailId}
                name="disputeDetail"
                rows={4}
                value={disputeDetail}
                disabled={submittingDispute}
                placeholder={copy.disputeOverlay.detailPlaceholder}
                aria-invalid={disputeDetailErrMsg ? 'true' : 'false'}
                aria-describedby={disputeDetailErrMsg ? `${disputeDetailHintId} ${disputeDetailErrId}` : disputeDetailHintId}
                onChange={(e) => {
                  setDisputeDetail(e.target.value)
                  if (disputeFieldErrors.detail) setDisputeFieldErrors((prev) => ({ ...prev, detail: undefined }))
                }}
                className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface p-3 text-sm text-ink placeholder:text-ink-subtle hover:border-line-strong focus-visible:border-brand aria-[invalid=true]:border-danger"
              />
              {disputeDetailErrMsg ? (
                <p id={disputeDetailErrId} role="alert" className="type-caption text-danger">
                  {disputeDetailErrMsg}
                </p>
              ) : null}
            </div>
          </div>
        ) : null}
      </RefundDisputeOverlay>

      {/* 双形态弹层 3：任务超额预算授权确认 / 拒绝 */}
      <RefundDisputeOverlay
        id="wallet-overage-overlay"
        open={activeOverageHold !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !submittingOverage) {
            setOverageTargetRef(null)
          }
        }}
        title={copy.overageOverlay.title}
        description={copy.overageOverlay.description}
        closeLabel={copy.overageOverlay.closeLabel}
        preventDismiss={submittingOverage}
        viewportMode={viewportMode}
        footer={
          <>
            <Button
              type="button"
              variant="outline"
              data-action="cancel-overage"
              disabled={submittingOverage}
              onClick={() => setOverageTargetRef(null)}
              className="min-h-11"
            >
              {copy.overageOverlay.cancelBtn}
            </Button>
            <Button type="button" variant="danger" data-action="reject-overage" disabled={submittingOverage} onClick={handleRejectOverage} className="min-h-11">
              {copy.overageOverlay.rejectReleaseBtn}
            </Button>
            <Button type="button" data-action="confirm-overage" disabled={submittingOverage} onClick={handleConfirmOverage} className="min-h-11">
              {submittingOverage ? copy.overageOverlay.submittingBtn : copy.overageOverlay.confirmAuthorizeBtn}
            </Button>
          </>
        }
      >
        {activeOverageHold ? (
          <div className="min-w-0 space-y-4">
            <div className="grid grid-cols-1 gap-2 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5 sm:grid-cols-2">
              <DataRow
                label={copy.overageOverlay.taskLabel}
                value={`${activeOverageHold.shortRef} · ${walletTaskName(activeOverageHold.taskTitle, locale)}`}
                className="sm:col-span-2"
              />
              <DataRow
                label={copy.overageOverlay.approvedBudgetLabel}
                value={formatMinorAmount(activeOverageHold.approvedBudgetMinor, locale, activeOverageHold.currency)}
              />
              <DataRow
                label={copy.overageOverlay.requestedTotalLabel}
                value={formatMinorAmount(activeOverageHold.requestedTotalMinor, locale, activeOverageHold.currency)}
              />
              <DataRow
                label={copy.overageOverlay.overageDeltaLabel}
                value={formatMinorAmount(activeOverageHold.overageDeltaMinor, locale, activeOverageHold.currency)}
              />
              <DataRow
                label={copy.overageOverlay.currentFrozenLabel}
                value={formatMinorAmount(activeOverageHold.frozenHoldMinor, locale, activeOverageHold.currency)}
              />
            </div>

            {!snapshot.pspConnected ? (
              <div className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-3 type-caption text-warn">
                {copy.overageOverlay.honestyNotice}
              </div>
            ) : null}

            {overageSubmitError ? (
              <div
                data-overage-submit-error=""
                ref={reveal}
                role="alert"
                className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3 type-caption text-danger"
              >
                {overageSubmitError}
              </div>
            ) : null}

            <div className="flex min-w-0 flex-col gap-1.5">
              <label htmlFor={overageCapInputId} className="type-body-strong text-ink">
                {copy.overageOverlay.authorizedCapLabel}
              </label>
              <p id={overageCapHintId} className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                {copy.overageOverlay.authorizedCapHint}
              </p>
              <input
                id={overageCapInputId}
                name="authorizedCapMajor"
                type="text"
                inputMode="decimal"
                value={authorizedCapMajor}
                disabled={submittingOverage}
                aria-invalid={overageCapErrMsg ? 'true' : 'false'}
                aria-describedby={overageCapErrMsg ? `${overageCapHintId} ${overageCapErrId}` : overageCapHintId}
                onChange={(e) => {
                  setAuthorizedCapMajor(e.target.value)
                  if (overageFieldErrors.authorizedCapMajor) {
                    setOverageFieldErrors((prev) => ({ ...prev, authorizedCapMajor: undefined }))
                  }
                }}
                className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2 text-sm tabular-nums text-ink hover:border-line-strong focus-visible:border-brand aria-[invalid=true]:border-danger"
              />
              <div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={submittingOverage}
                  onClick={() => setAuthorizedCapMajor(formatMinorToPlainMajor(activeOverageHold.requestedTotalMinor, activeOverageHold.currency))}
                  className="min-h-11"
                >
                  {copy.overageOverlay.matchRequestedBtn} ({formatMinorAmount(activeOverageHold.requestedTotalMinor, locale, activeOverageHold.currency)})
                </Button>
              </div>
              {overageCapErrMsg ? (
                <p id={overageCapErrId} role="alert" className="type-caption text-danger">
                  {overageCapErrMsg}
                </p>
              ) : null}
            </div>

            <div className="flex min-w-0 flex-col gap-1.5 rounded-[var(--radius-control)] border border-line bg-surface-muted p-3.5">
              <label htmlFor={overageRiskCheckboxId} className="flex min-h-11 cursor-pointer items-start gap-3 py-1">
                <input
                  id={overageRiskCheckboxId}
                  name="confirmOverageRisk"
                  type="checkbox"
                  checked={overageRiskAccepted}
                  disabled={submittingOverage}
                  aria-invalid={overageRiskErrMsg ? 'true' : 'false'}
                  aria-describedby={overageRiskErrMsg ? `${overageRiskDescId} ${overageRiskErrId}` : overageRiskDescId}
                  onChange={(e) => {
                    setOverageRiskAccepted(e.target.checked)
                    if (overageFieldErrors.riskAccepted) {
                      setOverageFieldErrors((prev) => ({ ...prev, riskAccepted: undefined }))
                    }
                  }}
                  className="mt-0.5 size-5 shrink-0 cursor-pointer rounded-[var(--radius-control)] border border-line-strong accent-[var(--color-brand)] disabled:cursor-not-allowed"
                />
                <span className="min-w-0 flex-1 space-y-1">
                  <span className="type-body-strong block text-ink [overflow-wrap:anywhere]">{copy.overageOverlay.riskCheckboxLabel}</span>
                  <span id={overageRiskDescId} className="type-caption block text-ink-muted [overflow-wrap:anywhere]">
                    {copy.overageOverlay.riskCheckboxDesc}
                  </span>
                </span>
              </label>
              {overageRiskErrMsg ? (
                <p id={overageRiskErrId} role="alert" className="type-caption text-danger">
                  {overageRiskErrMsg}
                </p>
              ) : null}
            </div>
          </div>
        ) : null}
      </RefundDisputeOverlay>
    </div>
  )
}

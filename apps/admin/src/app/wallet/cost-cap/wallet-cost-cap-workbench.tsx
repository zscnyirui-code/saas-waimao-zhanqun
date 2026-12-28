'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { type FormEvent, useId, useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import { DataRow } from '@/components/ui/data-row'
import { formatHoldMinorAmount } from '../budget-overrun/wallet-budget-overrun-model'
import { formatExactMicros } from '../exact-amount'
import { walletTaskName } from '../task-name'
import { CostCapConfirmDialog } from './cost-cap-confirm-dialog'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import {
  applyCostCapDecision,
  type CostCapActionReceipt,
  type CostCapApprovalErrorCode,
  type CostCapDecisionAction,
  type CostCapJobInput,
  type CostCapJobStatus,
  formatMinorCents,
  formatMinorCentsToPlainYuan,
  type NormalizedCostCapJob,
  normalizeCostCapJob,
  parseYuanToMinorCentsBigInt,
  redactRawUuids,
  toMinorCentsBigInt,
  validateCapApprovalInput,
} from './wallet-cost-cap-model'

export interface CostCapDecisionCallbackPayload {
  readonly jobShortRef: string
  readonly action: CostCapDecisionAction
  readonly approvedCapCents: bigint
  readonly estimatedCostCents: bigint
}

export interface CostCapDecisionCallbackResult {
  readonly receiptRef: string
  readonly actedAt: string
  readonly frozenHoldCents?: bigint | number
}

export interface CostCapInitialPolicy {
  readonly singleTaskConfirmThresholdMinor: number | null
  readonly dailyInquiryCapMinor: number
  readonly dailySiteChatCapMinor: number
}

export interface WalletCostCapWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly billingConnected?: boolean
  readonly pspConnected?: boolean
  readonly policyConnected?: boolean
  readonly canManagePolicy?: boolean
  readonly initialPolicy?: CostCapInitialPolicy
  readonly initialBalanceCents?: bigint | number | null
  /** The exact balance behind initialBalanceCents, shown when given */
  readonly balanceMicros?: string | null
  /** The wallet's currency; initialBalanceCents is in its minor unit */
  readonly currency?: string | null
  readonly jobs?: readonly CostCapJobInput[]
  readonly onDecideCostCap?: (
    payload: CostCapDecisionCallbackPayload,
  ) => CostCapDecisionCallbackResult | undefined | Promise<CostCapDecisionCallbackResult | undefined>
}

function maxBigInt(left: bigint, right: bigint): bigint {
  if (left > right) {
    return left
  }
  return right
}

function formatPolicyMinorToInput(minor: number | null | undefined, currency: string): string {
  if (minor === null || minor === undefined || minor <= 0) return ''
  if (currency.toUpperCase() === 'VND') return String(Math.trunc(minor))
  return formatMinorCentsToPlainYuan(BigInt(Math.trunc(minor)))
}

function parsePolicyInputToMinor(raw: string, currency: string): { readonly ok: true; readonly minor: number } | { readonly ok: false } {
  const trimmed = raw.trim()
  if (trimmed === '' || trimmed === '0' || trimmed === '0.0' || trimmed === '0.00') {
    return { ok: true, minor: 0 }
  }
  if (currency.toUpperCase() === 'VND') {
    if (!/^\d{1,9}$/.test(trimmed)) return { ok: false }
    return { ok: true, minor: Number(trimmed) }
  }
  const parsed = parseYuanToMinorCentsBigInt(trimmed)
  if (!parsed.ok || parsed.cents > 1_000_000_000n) return { ok: false }
  return { ok: true, minor: Number(parsed.cents) }
}

// The single-task threshold is stored in micros, and one AI text costs well under a cent: up to six decimals
function formatThresholdInput(minor: number | null | undefined, currency: string): string {
  if (minor === null || minor === undefined || minor <= 0) return ''
  if (currency.toUpperCase() === 'VND') return String(minor)
  const [whole, fraction = ''] = (Math.round(minor * 10_000) / 1_000_000).toFixed(6).split('.')
  return `${whole}.${fraction.replace(/0+$/, '').padEnd(2, '0')}`
}

function parseThresholdInput(raw: string, currency: string): { readonly ok: true; readonly minor: number } | { readonly ok: false } {
  const trimmed = raw.trim()
  if (currency.toUpperCase() === 'VND' || !/^\d{1,8}\.\d{3,6}$/.test(trimmed)) return parsePolicyInputToMinor(raw, currency)
  const [whole = '0', fraction = ''] = trimmed.split('.')
  const minor = Number(BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, '0'))) / 10_000
  return minor <= 1_000_000_000 ? { ok: true, minor } : { ok: false }
}

function statusBadgeTone(status: CostCapJobStatus): string {
  switch (status) {
    case 'BREACHED_PENDING_CONFIRM':
      return 'border-danger/30 bg-danger-soft text-danger'
    case 'PAUSED':
      return 'border-warn/30 bg-warn-soft text-warn'
    case 'ABORTED_RELEASED':
      return 'border-line bg-surface-muted text-ink-muted'
    case 'RESUMED_AT_NEW_CAP':
      return 'border-info/30 bg-info-soft text-info'
    case 'RUNNING_WITHIN_CAP':
      return 'border-ok/30 bg-ok-soft text-ok'
  }
}

export function WalletCostCapWorkbench(props: WalletCostCapWorkbenchProps) {
  const {
    locale,
    billingConnected,
    pspConnected,
    policyConnected = false,
    canManagePolicy = true,
    initialPolicy,
    initialBalanceCents = null,
    balanceMicros,
    currency,
    jobs,
    onDecideCostCap,
  } = props
  // 文案里写的是人民币；钱包是其他币种时换成钱包币种
  const unit = currency || 'CNY'
  const base = locale === 'en' ? enMessages : zhMessages
  const copy: typeof base = unit === 'CNY' ? base : JSON.parse(JSON.stringify(base).replace(/人民币元|人民币|CNY/g, unit))
  const baseId = useId()
  const externalBillingConnected = Boolean((billingConnected && pspConnected) || policyConnected)

  const [appliedProps, setAppliedProps] = useState<WalletCostCapWorkbenchProps>(props)
  const [jobList, setJobList] = useState<NormalizedCostCapJob[]>(() => (jobs ?? []).map((item) => normalizeCostCapJob(item, { externalBillingConnected })))
  const [hasEvaluatedPreflight, setHasEvaluatedPreflight] = useState(false)

  // PostgreSQL 成本上限持久化配置表单状态
  const [singleTaskThresholdInput, setSingleTaskThresholdInput] = useState(() => formatThresholdInput(initialPolicy?.singleTaskConfirmThresholdMinor, unit))
  const [dailyInquiryCapInput, setDailyInquiryCapInput] = useState(() => formatPolicyMinorToInput(initialPolicy?.dailyInquiryCapMinor, unit))
  const [dailySiteChatCapInput, setDailySiteChatCapInput] = useState(() => formatPolicyMinorToInput(initialPolicy?.dailySiteChatCapMinor, unit))
  const [policyFieldErrors, setPolicyFieldErrors] = useState<Partial<Record<'singleTask' | 'dailyInquiry' | 'dailySiteChat', boolean>>>({})
  const [policySaving, setPolicySaving] = useState(false)
  const [policySaveStatus, setPolicySaveStatus] = useState<'idle' | 'saved' | 'error'>('idle')

  // 预检评估表单状态
  const [preflightTitle, setPreflightTitle] = useState('')
  const [preflightBudgetYuan, setPreflightBudgetYuan] = useState('')
  const [preflightEstimateYuan, setPreflightEstimateYuan] = useState('')
  const [preflightErrors, setPreflightErrors] = useState<
    Partial<Record<'title' | 'budget' | 'estimate', 'TITLE_TOO_SHORT' | 'BUDGET_INVALID' | 'ESTIMATE_INVALID'>>
  >({})

  // 二次确认原生 <dialog> 状态
  const [dialogJobRef, setDialogJobRef] = useState<string | null>(null)
  const [adjustedCapYuan, setAdjustedCapYuan] = useState('')
  const [riskAccepted, setRiskAccepted] = useState(false)
  const [dialogFieldErrors, setDialogFieldErrors] = useState<Partial<Record<'riskAccepted' | 'adjustedCapYuan', CostCapApprovalErrorCode>>>({})
  const [dialogSubmitError, setDialogSubmitError] = useState<string | null>(null)
  const [submittingDecision, setSubmittingDecision] = useState(false)

  // 队列级状态操作错误与最新诚实回执
  const [queueActionError, setQueueActionError] = useState<string | null>(null)
  const [latestReceipt, setLatestReceipt] = useState<CostCapActionReceipt | null>(null)

  if (appliedProps !== props) {
    setAppliedProps(props)
    setJobList((jobs ?? []).map((item) => normalizeCostCapJob(item, { externalBillingConnected })))
    setHasEvaluatedPreflight(false)
    setDialogJobRef(null)
    setDialogFieldErrors({})
    setDialogSubmitError(null)
    setQueueActionError(null)
    setLatestReceipt(null)
  }

  const isQueueConnected = Boolean(billingConnected || policyConnected || jobs !== undefined || hasEvaluatedPreflight)
  const safeBalanceCents = initialBalanceCents !== null && initialBalanceCents !== undefined ? toMinorCentsBigInt(initialBalanceCents) : null

  const metrics = useMemo(() => {
    const totalFrozenCents = jobList.reduce((acc, item) => acc + item.frozenHoldCents, 0n)
    const trippedCount = jobList.filter((item) => item.status === 'BREACHED_PENDING_CONFIRM').length
    const highestEffectiveCapCents = jobList.reduce((maxCap, item) => maxBigInt(maxCap, item.effectiveCapCents), 0n)
    return {
      totalFrozenCents,
      trippedCount,
      highestEffectiveCapCents,
    }
  }, [jobList])

  const activeDialogJob = useMemo(() => (dialogJobRef ? (jobList.find((item) => item.shortRef === dialogJobRef) ?? null) : null), [dialogJobRef, jobList])

  const handleSavePolicy = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (policySaving || !canManagePolicy) return

    const parsedSingle = parseThresholdInput(singleTaskThresholdInput, unit)
    const parsedInquiry = parsePolicyInputToMinor(dailyInquiryCapInput, unit)
    const parsedChat = parsePolicyInputToMinor(dailySiteChatCapInput, unit)

    const nextErrors: Partial<Record<'singleTask' | 'dailyInquiry' | 'dailySiteChat', boolean>> = {}
    if (!parsedSingle.ok) nextErrors.singleTask = true
    if (!parsedInquiry.ok) nextErrors.dailyInquiry = true
    if (!parsedChat.ok) nextErrors.dailySiteChat = true

    if (Object.keys(nextErrors).length > 0 || !parsedSingle.ok || !parsedInquiry.ok || !parsedChat.ok) {
      setPolicyFieldErrors(nextErrors)
      setPolicySaveStatus('idle')
      return
    }

    setPolicyFieldErrors({})
    setPolicySaving(true)
    setPolicySaveStatus('idle')

    try {
      const res = await globalThis.fetch('/api/wallet/cost-cap', {
        method: 'PUT',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({
          singleTaskConfirmThresholdMinor: parsedSingle.minor > 0 ? parsedSingle.minor : null,
          dailyInquiryCapMinor: parsedInquiry.minor,
          dailySiteChatCapMinor: parsedChat.minor,
        }),
      })
      if (!res.ok) {
        setPolicySaveStatus('error')
        return
      }
      const data = (await res.json()) as {
        singleTaskConfirmThresholdMinor?: number | null
        dailyInquiryCapMinor?: number
        dailySiteChatCapMinor?: number
      }
      setSingleTaskThresholdInput(formatThresholdInput(data.singleTaskConfirmThresholdMinor ?? null, unit))
      setDailyInquiryCapInput(formatPolicyMinorToInput(data.dailyInquiryCapMinor ?? 0, unit))
      setDailySiteChatCapInput(formatPolicyMinorToInput(data.dailySiteChatCapMinor ?? 0, unit))
      setPolicySaveStatus('saved')
    } catch {
      setPolicySaveStatus('error')
    } finally {
      setPolicySaving(false)
    }
  }

  const openConfirmDialogForJob = (job: NormalizedCostCapJob) => {
    setDialogJobRef(job.shortRef)
    const initialCapCents = maxBigInt(job.effectiveCapCents, job.estimatedCostCents)
    setAdjustedCapYuan(formatMinorCentsToPlainYuan(initialCapCents))
    setRiskAccepted(false)
    setDialogFieldErrors({})
    setDialogSubmitError(null)
    setQueueActionError(null)
  }

  const closeConfirmDialog = () => {
    setDialogJobRef(null)
    setDialogFieldErrors({})
    setDialogSubmitError(null)
  }

  const executeDecision = async (targetJob: NormalizedCostCapJob, action: CostCapDecisionAction, approvedCapCents?: bigint, fromDialog: boolean = false) => {
    if (submittingDecision) return

    // 在调用远端前先用纯领域状态机校验恢复守卫（防止超 1.5x 未确认任务经暂停后绕过二次确认）
    if (action === 'RESUME_WITHIN_CAP') {
      const precheck = applyCostCapDecision(targetJob, {
        action: 'RESUME_WITHIN_CAP',
        actedAt: '2026-12-16T08:30:00Z',
        externalBillingConnected,
      })
      if (!precheck.ok && precheck.reason === 'REQUIRES_SECONDARY_CONFIRM') {
        openConfirmDialogForJob(targetJob)
        return
      }
    }

    setSubmittingDecision(true)
    if (fromDialog) {
      setDialogSubmitError(null)
    } else {
      setQueueActionError(null)
    }

    try {
      let receiptRef: string | undefined
      let actedAt = '2026-12-16T08:30:00Z'

      if (onDecideCostCap) {
        const callbackRes = await onDecideCostCap({
          jobShortRef: targetJob.shortRef,
          action,
          approvedCapCents: approvedCapCents ?? targetJob.effectiveCapCents,
          estimatedCostCents: targetJob.estimatedCostCents,
        })
        const rawRef = callbackRes?.receiptRef?.trim() ?? ''
        const rawTs = callbackRes?.actedAt?.trim() ?? ''
        if (!rawRef || !rawTs) {
          if (fromDialog) {
            setDialogSubmitError(copy.dialog.errors.SUBMIT_FAILED)
          } else {
            setQueueActionError(copy.queue.actionFailedError)
          }
          return
        }
        receiptRef = rawRef
        actedAt = rawTs
      } else if (policyConnected && typeof globalThis.fetch === 'function') {
        const res = await globalThis.fetch(`/api/wallet/holds/${encodeURIComponent(targetJob.shortRef)}/decision`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({
            action,
            approvedCapCents: String(approvedCapCents ?? targetJob.effectiveCapCents),
            estimatedCostCents: String(targetJob.estimatedCostCents),
          }),
        })
        if (!res.ok) {
          if (fromDialog) {
            setDialogSubmitError(copy.dialog.errors.SUBMIT_FAILED)
          } else {
            setQueueActionError(copy.queue.actionFailedError)
          }
          return
        }
        const body = (await res.json()) as { receiptRef?: string; actedAt?: string }
        if (body.receiptRef?.trim()) receiptRef = body.receiptRef.trim()
        if (body.actedAt?.trim()) actedAt = body.actedAt.trim()
      }

      const applied = applyCostCapDecision(targetJob, {
        action,
        approvedCapCents,
        actedAt,
        receiptRef,
        externalBillingConnected,
      })

      if (!applied.ok) {
        if (applied.reason === 'REQUIRES_SECONDARY_CONFIRM') {
          openConfirmDialogForJob(targetJob)
        } else if (fromDialog) {
          setDialogFieldErrors({ adjustedCapYuan: 'CAP_BELOW_ESTIMATE' })
        }
        return
      }

      setJobList((prev) => prev.map((item) => (item.shortRef === targetJob.shortRef ? applied.job : item)))
      setLatestReceipt(applied.receipt)
      if (fromDialog) {
        closeConfirmDialog()
      }
    } catch {
      if (fromDialog) {
        setDialogSubmitError(copy.dialog.errors.SUBMIT_FAILED)
      } else {
        setQueueActionError(copy.queue.actionFailedError)
      }
    } finally {
      setSubmittingDecision(false)
    }
  }

  const handleConfirmApproveInDialog = async () => {
    if (!activeDialogJob || submittingDecision) return

    const validation = validateCapApprovalInput({
      riskAccepted,
      adjustedCapYuan,
      estimatedCostCents: activeDialogJob.estimatedCostCents,
    })

    if (!validation.ok) {
      setDialogFieldErrors(validation.errors)
      return
    }

    setDialogFieldErrors({})
    await executeDecision(activeDialogJob, 'APPROVE_NEW_CAP', validation.approvedCapCents, true)
  }

  const handleRejectAbortInDialog = async () => {
    if (!activeDialogJob || submittingDecision) return
    setDialogFieldErrors({})
    await executeDecision(activeDialogJob, 'ABORT_RELEASE_HOLD', undefined, true)
  }

  const handlePreflightEvaluate = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const nextErrors: Partial<Record<'title' | 'budget' | 'estimate', 'TITLE_TOO_SHORT' | 'BUDGET_INVALID' | 'ESTIMATE_INVALID'>> = {}

    const cleanTitle = redactRawUuids(preflightTitle.trim(), 'REF')
    if (cleanTitle.length < 2) {
      nextErrors.title = 'TITLE_TOO_SHORT'
    }

    const parsedBudget = parseYuanToMinorCentsBigInt(preflightBudgetYuan)
    if (!parsedBudget.ok) {
      nextErrors.budget = 'BUDGET_INVALID'
    }

    const parsedEstimate = parseYuanToMinorCentsBigInt(preflightEstimateYuan)
    if (!parsedEstimate.ok) {
      nextErrors.estimate = 'ESTIMATE_INVALID'
    }

    if (Object.keys(nextErrors).length > 0 || !parsedBudget.ok || !parsedEstimate.ok) {
      setPreflightErrors(nextErrors)
      return
    }

    setPreflightErrors({})
    setHasEvaluatedPreflight(true)

    let jobId = `${cleanTitle}:${String(parsedBudget.cents)}:${String(parsedEstimate.cents)}:${String(jobList.length + 1)}`
    let updatedAt = '2026-12-16 08:30 UTC'
    let frozenCents = externalBillingConnected ? parsedBudget.cents : 0n

    if (policyConnected && canManagePolicy && typeof globalThis.fetch === 'function') {
      try {
        const res = await globalThis.fetch('/api/wallet/cost-cap', {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({
            title: cleanTitle,
            originalBudgetCents: String(parsedBudget.cents),
            estimatedCostCents: String(parsedEstimate.cents),
            idempotencyKey: `preflight-${String(parsedBudget.cents)}-${String(parsedEstimate.cents)}-${String(jobList.length + 1)}`,
          }),
        })
        if (res.ok) {
          const persisted = (await res.json()) as { holdRef?: string; frozenHoldCents?: string; createdAt?: string }
          if (persisted.holdRef) jobId = persisted.holdRef
          if (persisted.createdAt) updatedAt = persisted.createdAt
          if (persisted.frozenHoldCents && /^\d+$/.test(persisted.frozenHoldCents)) frozenCents = BigInt(persisted.frozenHoldCents)
        }
      } catch {
        // Fallback to local evaluation card if network fails
      }
    }

    const createdJob = normalizeCostCapJob(
      {
        id: jobId,
        title: cleanTitle,
        scopeLabel: copy.preflight.defaultScopeLabel,
        originalBudgetCents: parsedBudget.cents,
        estimatedCostCents: parsedEstimate.cents,
        frozenHoldCents: frozenCents,
        updatedAt,
      },
      { externalBillingConnected },
    )

    setJobList((prev) => [createdJob, ...prev.filter((item) => item.shortRef !== createdJob.shortRef)])

    if (createdJob.requiresSecondaryConfirm) {
      openConfirmDialogForJob(createdJob)
    }
  }

  const preflightTitleId = `${baseId}-preflight-title`
  const preflightTitleErrId = `${baseId}-preflight-title-err`
  const preflightBudgetId = `${baseId}-preflight-budget`
  const preflightBudgetErrId = `${baseId}-preflight-budget-err`
  const preflightEstimateId = `${baseId}-preflight-estimate`
  const preflightEstimateErrId = `${baseId}-preflight-estimate-err`
  const preflightAmountHintId = `${baseId}-preflight-amount-hint`

  return (
    <div className="min-w-0 space-y-6">
      {/* 外部模型实时计费与在线支付网关未接通诚实降级提示 + 免费建站与询盘不受影响承诺 */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div
          data-notice="external-billing-unconnected"
          className="flex min-w-0 flex-col justify-between gap-3 rounded-[var(--radius-card)] border border-warn/30 bg-warn-soft p-4"
        >
          <div className="min-w-0 space-y-1">
            <h2 className="type-h3 text-ink">{copy.notices.externalBillingTitle}</h2>
            <p className="type-caption text-ink [overflow-wrap:anywhere]">{copy.notices.externalBillingBody}</p>
          </div>
          <div>
            <Button asChild variant="outline" size="sm" className="min-h-11">
              <Link href="/wallet/transfer" className="min-h-11">
                {copy.notices.externalBillingCta}
              </Link>
            </Button>
          </div>
        </div>

        <div
          data-notice="free-core-unaffected"
          className="flex min-w-0 flex-col justify-between gap-2 rounded-[var(--radius-card)] border border-line bg-surface-muted p-4"
        >
          <h2 className="type-h3 text-ink">{copy.notices.freeCoreTitle}</h2>
          <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.notices.freeCoreBody}</p>
        </div>
      </div>

      {/* 最新诚实回执（含操作时间戳、生效上限、状态、冻结额回读及外部计费未接通无扣款声明） */}
      {latestReceipt ? (
        <section
          data-section="cost-cap-receipt"
          role="status"
          aria-labelledby={`${baseId}-receipt-heading`}
          className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-ok/30 bg-ok-soft p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0 space-y-0.5">
              <h2 id={`${baseId}-receipt-heading`} className="type-body-strong text-ok">
                {copy.receipt.title}
              </h2>
              <p className="type-caption text-ink [overflow-wrap:anywhere]">
                {copy.receipt.actionLabels[latestReceipt.action]} · {latestReceipt.jobTitle}
              </p>
            </div>
            <span
              data-receipt-honesty-badge={latestReceipt.settlementHonestyMode}
              className="inline-flex rounded-full border border-warn/30 bg-surface px-3 py-1 type-caption font-medium text-warn [overflow-wrap:anywhere]"
            >
              {latestReceipt.externalBillingConnected ? copy.receipt.honestyConnectedBadge : copy.receipt.honestyUnconnectedBadge}
            </span>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
            <DataRow label={copy.receipt.receiptRefLabel} value={latestReceipt.receiptRef} />
            <DataRow label={copy.receipt.jobRefLabel} value={latestReceipt.jobShortRef} />
            <DataRow label={copy.receipt.statusLabel} value={copy.queue.statusLabels[latestReceipt.resultingStatus]} />
            <DataRow label={copy.receipt.effectiveCapLabel} value={formatMinorCents(latestReceipt.effectiveCapCents, locale, unit)} />
            <DataRow label={copy.receipt.frozenHoldLabel} value={formatMinorCents(latestReceipt.frozenHoldCents, locale, unit)} />
            <DataRow label={copy.receipt.actedAtLabel} value={latestReceipt.actedAt} />
          </div>
        </section>
      ) : null}

      {/* 顶部四个守卫汇总指标 */}
      <section aria-label={copy.pageTitle} className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="min-w-0 space-y-1 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
          <p className="type-caption text-ink-muted">{copy.metrics.balanceLabel}</p>
          <p data-cap-metric="balance" className="type-metric text-ink [overflow-wrap:anywhere]">
            {balanceMicros && currency
              ? formatExactMicros(balanceMicros, locale, currency)
              : safeBalanceCents !== null
                ? formatHoldMinorAmount(safeBalanceCents, currency)
                : copy.metrics.unconnectedValue}
          </p>
          <p className="type-caption text-ink-subtle">{safeBalanceCents !== null ? copy.metrics.balanceConnectedHint : copy.metrics.unconnectedHint}</p>
        </div>

        <div className="min-w-0 space-y-1 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
          <p className="type-caption text-ink-muted">{copy.metrics.frozenHoldLabel}</p>
          <p data-cap-metric="frozen-hold" className="type-metric text-ink [overflow-wrap:anywhere]">
            {isQueueConnected ? formatMinorCents(metrics.totalFrozenCents, locale, unit) : copy.metrics.unconnectedValue}
          </p>
          <p className="type-caption text-ink-subtle">{isQueueConnected ? copy.metrics.frozenHoldHint : copy.metrics.unconnectedHint}</p>
        </div>

        <div className="min-w-0 space-y-1 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
          <p className="type-caption text-ink-muted">{copy.metrics.trippedCountLabel}</p>
          <p data-cap-metric="tripped-count" className="type-metric text-ink [overflow-wrap:anywhere]">
            {isQueueConnected ? String(metrics.trippedCount) : copy.metrics.unconnectedValue}
          </p>
          <p className="type-caption text-ink-subtle">{isQueueConnected ? copy.metrics.trippedCountHint : copy.metrics.unconnectedHint}</p>
        </div>

        <div className="min-w-0 space-y-1 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
          <p className="type-caption text-ink-muted">{copy.metrics.activeCapCeilingLabel}</p>
          <p data-cap-metric="active-cap-ceiling" className="type-metric text-ink [overflow-wrap:anywhere]">
            {isQueueConnected ? formatMinorCents(metrics.highestEffectiveCapCents, locale, unit) : copy.metrics.unconnectedValue}
          </p>
          <p className="type-caption text-ink-subtle">{isQueueConnected ? copy.metrics.activeCapCeilingHint : copy.metrics.unconnectedHint}</p>
        </div>
      </section>

      {policyConnected ? (
        <section
          data-section="cost-cap-policy"
          aria-labelledby={`${baseId}-policy-heading`}
          className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
        >
          <div className="min-w-0 space-y-1">
            <h2 id={`${baseId}-policy-heading`} className="type-h2 text-ink">
              {copy.policy.sectionTitle}
            </h2>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.policy.sectionSubtitle}</p>
          </div>

          <form data-form="cost-cap-policy" aria-labelledby={`${baseId}-policy-heading`} noValidate onSubmit={handleSavePolicy} className="space-y-4">
            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              <div className="flex min-w-0 flex-col gap-1.5">
                <label htmlFor={`${baseId}-single-threshold`} className="type-body-strong text-ink">
                  {copy.policy.singleTaskThresholdLabel}
                </label>
                <input
                  id={`${baseId}-single-threshold`}
                  name="singleTaskThresholdYuan"
                  type="text"
                  inputMode="decimal"
                  disabled={!canManagePolicy || policySaving}
                  value={singleTaskThresholdInput}
                  placeholder={copy.policy.singleTaskThresholdPlaceholder}
                  aria-invalid={policyFieldErrors.singleTask ? 'true' : 'false'}
                  aria-describedby={policyFieldErrors.singleTask ? `${baseId}-single-threshold-err` : undefined}
                  onChange={(e) => {
                    setSingleTaskThresholdInput(e.target.value)
                    if (policyFieldErrors.singleTask) setPolicyFieldErrors((prev) => ({ ...prev, singleTask: undefined }))
                    if (policySaveStatus !== 'idle') setPolicySaveStatus('idle')
                  }}
                  className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2 text-sm text-ink tabular-nums placeholder:text-ink-subtle hover:border-line-strong focus-visible:border-brand aria-[invalid=true]:border-danger disabled:opacity-55"
                />
                {policyFieldErrors.singleTask ? (
                  <p id={`${baseId}-single-threshold-err`} role="alert" className="type-caption text-danger">
                    {copy.policy.invalidAmountError}
                  </p>
                ) : null}
              </div>

              <div className="flex min-w-0 flex-col gap-1.5">
                <label htmlFor={`${baseId}-daily-inquiry-cap`} className="type-body-strong text-ink">
                  {copy.policy.dailyInquiryCapLabel}
                </label>
                <input
                  id={`${baseId}-daily-inquiry-cap`}
                  name="dailyInquiryCapYuan"
                  type="text"
                  inputMode="decimal"
                  disabled={!canManagePolicy || policySaving}
                  value={dailyInquiryCapInput}
                  placeholder={copy.policy.dailyInquiryCapPlaceholder}
                  aria-invalid={policyFieldErrors.dailyInquiry ? 'true' : 'false'}
                  aria-describedby={policyFieldErrors.dailyInquiry ? `${baseId}-daily-inquiry-err` : undefined}
                  onChange={(e) => {
                    setDailyInquiryCapInput(e.target.value)
                    if (policyFieldErrors.dailyInquiry) setPolicyFieldErrors((prev) => ({ ...prev, dailyInquiry: undefined }))
                    if (policySaveStatus !== 'idle') setPolicySaveStatus('idle')
                  }}
                  className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2 text-sm text-ink tabular-nums placeholder:text-ink-subtle hover:border-line-strong focus-visible:border-brand aria-[invalid=true]:border-danger disabled:opacity-55"
                />
                {policyFieldErrors.dailyInquiry ? (
                  <p id={`${baseId}-daily-inquiry-err`} role="alert" className="type-caption text-danger">
                    {copy.policy.invalidAmountError}
                  </p>
                ) : null}
              </div>

              <div className="flex min-w-0 flex-col gap-1.5">
                <label htmlFor={`${baseId}-daily-chat-cap`} className="type-body-strong text-ink">
                  {copy.policy.dailySiteChatCapLabel}
                </label>
                <input
                  id={`${baseId}-daily-chat-cap`}
                  name="dailySiteChatCapYuan"
                  type="text"
                  inputMode="decimal"
                  disabled={!canManagePolicy || policySaving}
                  value={dailySiteChatCapInput}
                  placeholder={copy.policy.dailySiteChatCapPlaceholder}
                  aria-invalid={policyFieldErrors.dailySiteChat ? 'true' : 'false'}
                  aria-describedby={policyFieldErrors.dailySiteChat ? `${baseId}-daily-chat-err` : undefined}
                  onChange={(e) => {
                    setDailySiteChatCapInput(e.target.value)
                    if (policyFieldErrors.dailySiteChat) setPolicyFieldErrors((prev) => ({ ...prev, dailySiteChat: undefined }))
                    if (policySaveStatus !== 'idle') setPolicySaveStatus('idle')
                  }}
                  className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2 text-sm text-ink tabular-nums placeholder:text-ink-subtle hover:border-line-strong focus-visible:border-brand aria-[invalid=true]:border-danger disabled:opacity-55"
                />
                {policyFieldErrors.dailySiteChat ? (
                  <p id={`${baseId}-daily-chat-err`} role="alert" className="type-caption text-danger">
                    {copy.policy.invalidAmountError}
                  </p>
                ) : null}
              </div>
            </div>

            {policySaveStatus === 'saved' ? (
              <p data-policy-save-status="saved" role="status" className="type-caption text-ok">
                {copy.policy.savedStatus}
              </p>
            ) : policySaveStatus === 'error' ? (
              <p data-policy-save-status="error" role="alert" className="type-caption text-danger">
                {copy.policy.saveError}
              </p>
            ) : null}

            <div className="flex flex-wrap items-center justify-end gap-2">
              {canManagePolicy ? (
                <Button type="submit" data-action="save-cost-cap-policy" disabled={policySaving} className="min-h-11">
                  {policySaving ? copy.policy.savingBtn : copy.policy.saveBtn}
                </Button>
              ) : (
                <p className="type-caption text-ink-muted">{copy.policy.readOnlyHint}</p>
              )}
            </div>
          </form>
        </section>
      ) : null}

      {/* 任务执行前 1.5x 成本上限预检评估器 */}
      <section
        data-section="cost-cap-preflight-evaluator"
        aria-labelledby={`${baseId}-preflight-heading`}
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="min-w-0 space-y-1">
          <h2 id={`${baseId}-preflight-heading`} className="type-h2 text-ink">
            {copy.preflight.sectionTitle}
          </h2>
          <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.preflight.sectionSubtitle}</p>
        </div>

        <form data-form="preflight-evaluator" noValidate onSubmit={handlePreflightEvaluate} className="space-y-4">
          <p id={preflightAmountHintId} className="type-caption text-ink-muted">
            {copy.preflight.amountHint}
          </p>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <div className="flex min-w-0 flex-col gap-1.5">
              <label htmlFor={preflightTitleId} className="type-body-strong text-ink">
                {copy.preflight.taskTitleLabel}
              </label>
              <input
                id={preflightTitleId}
                name="taskTitle"
                type="text"
                value={preflightTitle}
                placeholder={copy.preflight.taskTitlePlaceholder}
                aria-invalid={preflightErrors.title ? 'true' : 'false'}
                aria-describedby={preflightErrors.title ? preflightTitleErrId : undefined}
                onChange={(e) => {
                  setPreflightTitle(e.target.value)
                  if (preflightErrors.title) setPreflightErrors((prev) => ({ ...prev, title: undefined }))
                }}
                className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2 text-sm text-ink placeholder:text-ink-subtle hover:border-line-strong focus-visible:border-brand aria-[invalid=true]:border-danger"
              />
              {preflightErrors.title ? (
                <p id={preflightTitleErrId} role="alert" className="type-caption text-danger">
                  {copy.preflight.errors[preflightErrors.title]}
                </p>
              ) : null}
            </div>

            <div className="flex min-w-0 flex-col gap-1.5">
              <label htmlFor={preflightBudgetId} className="type-body-strong text-ink">
                {copy.preflight.originalBudgetLabel}
              </label>
              <input
                id={preflightBudgetId}
                name="originalBudgetYuan"
                type="text"
                inputMode="decimal"
                value={preflightBudgetYuan}
                placeholder={copy.preflight.originalBudgetPlaceholder}
                aria-invalid={preflightErrors.budget ? 'true' : 'false'}
                aria-describedby={preflightErrors.budget ? `${preflightAmountHintId} ${preflightBudgetErrId}` : preflightAmountHintId}
                onChange={(e) => {
                  setPreflightBudgetYuan(e.target.value)
                  if (preflightErrors.budget) setPreflightErrors((prev) => ({ ...prev, budget: undefined }))
                }}
                className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2 text-sm text-ink tabular-nums placeholder:text-ink-subtle hover:border-line-strong focus-visible:border-brand aria-[invalid=true]:border-danger"
              />
              {preflightErrors.budget ? (
                <p id={preflightBudgetErrId} role="alert" className="type-caption text-danger">
                  {copy.preflight.errors[preflightErrors.budget]}
                </p>
              ) : null}
            </div>

            <div className="flex min-w-0 flex-col gap-1.5">
              <label htmlFor={preflightEstimateId} className="type-body-strong text-ink">
                {copy.preflight.estimatedCostLabel}
              </label>
              <input
                id={preflightEstimateId}
                name="estimatedCostYuan"
                type="text"
                inputMode="decimal"
                value={preflightEstimateYuan}
                placeholder={copy.preflight.estimatedCostPlaceholder}
                aria-invalid={preflightErrors.estimate ? 'true' : 'false'}
                aria-describedby={preflightErrors.estimate ? `${preflightAmountHintId} ${preflightEstimateErrId}` : preflightAmountHintId}
                onChange={(e) => {
                  setPreflightEstimateYuan(e.target.value)
                  if (preflightErrors.estimate) setPreflightErrors((prev) => ({ ...prev, estimate: undefined }))
                }}
                className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2 text-sm text-ink tabular-nums placeholder:text-ink-subtle hover:border-line-strong focus-visible:border-brand aria-[invalid=true]:border-danger"
              />
              {preflightErrors.estimate ? (
                <p id={preflightEstimateErrId} role="alert" className="type-caption text-danger">
                  {copy.preflight.errors[preflightErrors.estimate]}
                </p>
              ) : null}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button type="submit" data-action="evaluate-preflight" className="min-h-11">
              {copy.preflight.evaluateBtn}
            </Button>
          </div>
        </form>
      </section>

      {/* 按量长任务成本上限守卫队列 */}
      <section
        data-section="cost-cap-job-list"
        aria-labelledby={`${baseId}-queue-heading`}
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="min-w-0 space-y-1">
          <h2 id={`${baseId}-queue-heading`} className="type-h2 text-ink">
            {copy.queue.sectionTitle}
          </h2>
          <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.queue.sectionSubtitle}</p>
        </div>

        {queueActionError ? (
          <div
            data-queue-action-error=""
            role="alert"
            className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3 type-caption text-danger"
          >
            {queueActionError}
          </div>
        ) : null}

        {!isQueueConnected && jobList.length === 0 ? (
          <div
            data-empty-state="jobs-unconnected"
            className="rounded-[var(--radius-control)] border border-line bg-canvas p-5 type-body text-ink-muted [overflow-wrap:anywhere]"
          >
            {copy.queue.unconnectedEmpty}
          </div>
        ) : jobList.length === 0 ? (
          <div data-empty-state="jobs-empty" className="rounded-[var(--radius-control)] border border-line bg-canvas p-5 type-body text-ink-muted">
            {copy.queue.emptyQueue}
          </div>
        ) : (
          <div className="space-y-4">
            {jobList.map((job) => (
              <article
                key={job.shortRef}
                data-job-card=""
                data-job-ref={job.shortRef}
                data-job-status={job.status}
                className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-canvas p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="type-caption font-mono text-ink-muted">
                        {copy.queue.jobRefPrefix}
                        {job.shortRef}
                      </span>
                      {job.scopeLabel ? (
                        <span className="rounded-full bg-surface-muted px-2.5 py-0.5 type-caption text-ink-muted">
                          {walletTaskName(job.scopeLabel, locale)}
                        </span>
                      ) : null}
                    </div>
                    <h3 className="type-h3 text-ink [overflow-wrap:anywhere]">{walletTaskName(job.title, locale)}</h3>
                    <p className="type-caption text-ink-subtle">
                      {copy.queue.updatedAtPrefix}
                      {job.updatedAt}
                    </p>
                  </div>

                  <span
                    data-status-badge={job.status}
                    className={`inline-flex shrink-0 items-center rounded-full border px-3 py-1 type-caption font-medium ${statusBadgeTone(job.status)}`}
                  >
                    {copy.queue.statusLabels[job.status]}
                  </span>
                </div>

                {job.status === 'BREACHED_PENDING_CONFIRM' ? (
                  <div
                    data-circuit-breaker-alert=""
                    role="alert"
                    className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3 type-caption text-danger [overflow-wrap:anywhere]"
                  >
                    {copy.queue.circuitBreakerAlert}
                  </div>
                ) : null}

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  <DataRow
                    label={copy.queue.originalBudgetLabel}
                    value={<span data-job-field="original-budget">{formatMinorCents(job.originalBudgetCents, locale, unit)}</span>}
                  />
                  <DataRow label={copy.queue.cap150Label} value={<span data-job-field="cap-150">{formatMinorCents(job.cap150Cents, locale, unit)}</span>} />
                  <DataRow
                    label={copy.queue.estimatedCostLabel}
                    value={<span data-job-field="estimated-cost">{formatMinorCents(job.estimatedCostCents, locale, unit)}</span>}
                  />
                  <DataRow
                    label={copy.queue.effectiveCapLabel}
                    value={<span data-job-field="effective-cap">{formatMinorCents(job.effectiveCapCents, locale, unit)}</span>}
                  />
                  <DataRow
                    label={copy.queue.frozenHoldLabel}
                    value={<span data-job-field="frozen-hold">{formatMinorCents(job.frozenHoldCents, locale, unit)}</span>}
                  />
                  <DataRow label={copy.queue.multiplierLabel} value={<span data-job-field="multiplier">{job.multiplierLabel}</span>} />
                </div>

                <div className="flex flex-wrap items-center justify-end gap-2">
                  {job.status === 'BREACHED_PENDING_CONFIRM' ? (
                    <>
                      <Button
                        type="button"
                        variant="outline"
                        data-action="pause-job"
                        disabled={submittingDecision}
                        onClick={() => void executeDecision(job, 'PAUSE_IMMEDIATE')}
                        className="min-h-11"
                      >
                        {copy.queue.actions.pauseImmediate}
                      </Button>
                      <Button
                        type="button"
                        data-action="open-cap-dialog"
                        disabled={submittingDecision}
                        onClick={() => openConfirmDialogForJob(job)}
                        className="min-h-11"
                      >
                        {copy.queue.actions.openConfirmDialog}
                      </Button>
                    </>
                  ) : null}

                  {job.status === 'RUNNING_WITHIN_CAP' || job.status === 'RESUMED_AT_NEW_CAP' ? (
                    <>
                      <Button
                        type="button"
                        variant="outline"
                        data-action="open-cap-dialog"
                        disabled={submittingDecision}
                        onClick={() => openConfirmDialogForJob(job)}
                        className="min-h-11"
                      >
                        {copy.queue.actions.adjustCapDialog}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        data-action="pause-job"
                        disabled={submittingDecision}
                        onClick={() => void executeDecision(job, 'PAUSE_IMMEDIATE')}
                        className="min-h-11"
                      >
                        {copy.queue.actions.pauseImmediate}
                      </Button>
                    </>
                  ) : null}

                  {job.status === 'PAUSED' ? (
                    <>
                      <Button
                        type="button"
                        variant="danger"
                        data-action="abort-job"
                        disabled={submittingDecision}
                        onClick={() => void executeDecision(job, 'ABORT_RELEASE_HOLD')}
                        className="min-h-11"
                      >
                        {copy.queue.actions.abortReleaseHold}
                      </Button>
                      <Button
                        type="button"
                        data-action="resume-job"
                        disabled={submittingDecision}
                        onClick={() => void executeDecision(job, 'RESUME_WITHIN_CAP')}
                        className="min-h-11"
                      >
                        {copy.queue.actions.resumeTask}
                      </Button>
                    </>
                  ) : null}
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      {/* 原生 <dialog> 1.5x 成本上限二次确认弹窗 */}
      <CostCapConfirmDialog
        locale={locale}
        copy={copy}
        currency={unit}
        targetJob={activeDialogJob}
        externalBillingConnected={externalBillingConnected}
        adjustedCapYuan={adjustedCapYuan}
        riskAccepted={riskAccepted}
        fieldErrors={dialogFieldErrors}
        submitError={dialogSubmitError}
        submitting={submittingDecision}
        onChangeAdjustedCapYuan={(nextValue) => {
          setAdjustedCapYuan(nextValue)
          if (dialogFieldErrors.adjustedCapYuan) {
            setDialogFieldErrors((prev) => ({ ...prev, adjustedCapYuan: undefined }))
          }
        }}
        onChangeRiskAccepted={(checked) => {
          setRiskAccepted(checked)
          if (dialogFieldErrors.riskAccepted) {
            setDialogFieldErrors((prev) => ({ ...prev, riskAccepted: undefined }))
          }
        }}
        onCancel={closeConfirmDialog}
        onRejectAbort={() => void handleRejectAbortInDialog()}
        onConfirmApprove={() => void handleConfirmApproveInDialog()}
      />
    </div>
  )
}

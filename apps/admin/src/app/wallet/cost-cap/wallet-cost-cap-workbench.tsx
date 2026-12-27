'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { type FormEvent, useId, useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import { DataRow } from '@/components/ui/data-row'
import { formatHoldMinorAmount } from '../budget-overrun/wallet-budget-overrun-model'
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

export interface WalletCostCapWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly billingConnected?: boolean
  readonly pspConnected?: boolean
  readonly initialBalanceCents?: bigint | number | null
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
  const { locale, billingConnected, pspConnected, initialBalanceCents = null, currency, jobs, onDecideCostCap } = props
  // 文案里写的是人民币；钱包是其他币种时换成钱包币种
  const unit = currency || 'CNY'
  const base = locale === 'en' ? enMessages : zhMessages
  const copy: typeof base = unit === 'CNY' ? base : JSON.parse(JSON.stringify(base).replace(/人民币元|人民币|CNY/g, unit))
  const baseId = useId()
  const externalBillingConnected = Boolean(billingConnected && pspConnected)

  const [appliedProps, setAppliedProps] = useState<WalletCostCapWorkbenchProps>(props)
  const [jobList, setJobList] = useState<NormalizedCostCapJob[]>(() => (jobs ?? []).map((item) => normalizeCostCapJob(item, { externalBillingConnected })))
  const [hasEvaluatedPreflight, setHasEvaluatedPreflight] = useState(false)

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

  const isQueueConnected = Boolean(billingConnected || jobs !== undefined || hasEvaluatedPreflight)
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

  const handlePreflightEvaluate = (event: FormEvent<HTMLFormElement>) => {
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

    const syntheticSeed = `${cleanTitle}:${String(parsedBudget.cents)}:${String(parsedEstimate.cents)}:${String(jobList.length + 1)}`
    const createdJob = normalizeCostCapJob(
      {
        id: syntheticSeed,
        title: cleanTitle,
        scopeLabel: copy.preflight.defaultScopeLabel,
        originalBudgetCents: parsedBudget.cents,
        estimatedCostCents: parsedEstimate.cents,
        frozenHoldCents: externalBillingConnected ? parsedBudget.cents : 0n,
        updatedAt: '2026-12-16 08:30 UTC',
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
            {safeBalanceCents !== null ? formatHoldMinorAmount(safeBalanceCents, currency) : copy.metrics.unconnectedValue}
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
                        <span className="rounded-full bg-surface-muted px-2.5 py-0.5 type-caption text-ink-muted">{job.scopeLabel}</span>
                      ) : null}
                    </div>
                    <h3 className="type-h3 text-ink [overflow-wrap:anywhere]">{job.title}</h3>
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

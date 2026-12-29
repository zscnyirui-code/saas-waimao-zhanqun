'use client'

import Link from 'next/link'
import { useId } from 'react'
import { ReaderTime } from '@/components/local-time'
import { Button } from '@/components/ui/button'
import { SkeletonCard } from '@/components/ui/skeleton'
import { ApprovalQuoteFacts } from './approval-quote-facts'
import {
  APPROVAL_CATEGORIES,
  APPROVAL_RISK_TIERS,
  type ApprovalCategory,
  type ApprovalQueueItem,
  type ApprovalRiskTier,
  type CategoryFilterValue,
  computeExpiryCountdown,
  type ExpiryCountdownResult,
  type RiskFilterValue,
  type WorkflowRunSummaryItem,
} from './automation-approvals-model'
import type zhCN from './messages.zh-CN.json'

type ApprovalsCopy = typeof zhCN

export type QueueViewState = 'loading' | 'error' | 'empty' | 'filtered-empty' | 'ready'

export interface ApprovalDecisionReceipt {
  readonly key: string
  readonly refCode: string
  readonly title: string
  readonly decision: 'APPROVED' | 'REJECTED'
  readonly reason: string | null
  readonly persisted: boolean
  readonly decidedAtUtc: string
}

const RISK_BADGE_CLASS: Readonly<Record<ApprovalRiskTier, string>> = {
  HIGH: 'bg-danger-soft text-danger',
  MEDIUM: 'bg-warn-soft text-warn',
  LOW: 'bg-info-soft text-info',
}

const EXPIRY_BADGE_CLASS: Readonly<Record<ExpiryCountdownResult['state'], string>> = {
  EXPIRED: 'bg-danger-soft text-danger',
  URGENT: 'bg-warn-soft text-warn',
  NORMAL: 'bg-surface-muted text-ink-muted',
  UNSCHEDULED: 'bg-surface-muted text-ink-muted',
}

const RUN_STATUS_BADGE_CLASS: Readonly<Record<WorkflowRunSummaryItem['status'], string>> = {
  AWAITING_APPROVAL: 'bg-warn-soft text-warn',
  RUNNING: 'bg-info-soft text-info',
  PAUSED: 'bg-surface-muted text-ink-muted',
  COMPLETED: 'bg-ok-soft text-ok',
}

function formatExpiryLabel(countdown: ExpiryCountdownResult, copy: ApprovalsCopy): string {
  if (countdown.state === 'EXPIRED') return copy.queue.expiry.expired
  if (countdown.state === 'UNSCHEDULED') return copy.queue.expiry.unscheduled
  const parts: string[] = []
  if (countdown.hoursPart > 0) {
    parts.push(`${countdown.hoursPart} ${copy.queue.expiry.hoursShort}`)
  }
  parts.push(`${countdown.minutesPart} ${copy.queue.expiry.minutesShort}`)
  const duration = parts.join(' ')
  return countdown.state === 'URGENT' ? `${copy.queue.expiry.urgentPrefix} ${duration}` : `${copy.queue.expiry.normalPrefix} ${duration}`
}

export interface ApprovalQueueSectionProps {
  readonly copy: ApprovalsCopy
  readonly queueState: QueueViewState
  readonly visibleApprovals: readonly ApprovalQueueItem[]
  readonly totalPendingCount: number
  readonly riskFilter: RiskFilterValue
  readonly categoryFilter: CategoryFilterValue
  readonly referenceNowMs: number
  readonly runs: readonly WorkflowRunSummaryItem[]
  readonly receipts: readonly ApprovalDecisionReceipt[]
  readonly onRiskFilterChange: (next: RiskFilterValue) => void
  readonly onCategoryFilterChange: (next: CategoryFilterValue) => void
  readonly onResetFilters: () => void
  readonly onRetryLoad: () => void
  readonly onOpenApprove: (item: ApprovalQueueItem) => void
  readonly onOpenReject: (item: ApprovalQueueItem) => void
}

export function ApprovalQueueSection({
  copy,
  queueState,
  visibleApprovals,
  totalPendingCount,
  riskFilter,
  categoryFilter,
  referenceNowMs,
  runs,
  receipts,
  onRiskFilterChange,
  onCategoryFilterChange,
  onResetFilters,
  onRetryLoad,
  onOpenApprove,
  onOpenReject,
}: ApprovalQueueSectionProps) {
  const queueHeadingId = useId()
  const runsHeadingId = useId()
  const receiptsHeadingId = useId()

  const hasActiveFilter = riskFilter !== 'ALL' || categoryFilter !== 'ALL'
  const riskOptions: readonly RiskFilterValue[] = ['ALL', ...APPROVAL_RISK_TIERS]
  const categoryOptions: readonly CategoryFilterValue[] = ['ALL', ...APPROVAL_CATEGORIES]

  return (
    <div className="space-y-6">
      <div
        data-approvals-killswitch-callout=""
        className="flex flex-wrap items-center justify-between gap-4 rounded-[var(--radius-card)] border border-warn/30 bg-warn-soft p-4"
      >
        <div className="min-w-0 flex-1 space-y-1">
          <span className="type-caption inline-flex rounded-[var(--radius-pill)] bg-surface px-2.5 py-0.5 font-semibold text-warn">
            {copy.killswitchCallout.badge}
          </span>
          <p className="type-body-strong text-ink">{copy.killswitchCallout.title}</p>
          <p className="type-caption text-ink-muted">{copy.killswitchCallout.description}</p>
        </div>
        <Button asChild variant="outline" className="min-h-11 shrink-0 bg-surface">
          <Link href="/automation" data-approvals-action="goto-killswitch" className="min-h-11">
            {copy.killswitchCallout.cta}
          </Link>
        </Button>
      </div>

      <section
        aria-labelledby={queueHeadingId}
        data-approvals-section="pending-queue"
        data-queue-state={queueState}
        className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 id={queueHeadingId} className="type-h2 text-ink">
                {copy.queue.heading}
              </h2>
              <span className="type-caption inline-flex rounded-[var(--radius-pill)] bg-brand-soft px-2.5 py-0.5 font-semibold tabular-nums text-brand">
                {totalPendingCount} {copy.queue.pendingCountSuffix}
              </span>
            </div>
            <p className="type-caption text-ink-muted">{copy.queue.subtitle}</p>
          </div>
        </div>

        <search aria-label={copy.filters.searchLabel} className="space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
          <div className="space-y-1.5">
            <p className="type-caption font-medium text-ink-muted">{copy.filters.riskLegend}</p>
            <div className="flex flex-wrap items-center gap-2">
              {riskOptions.map((opt) => {
                const active = riskFilter === opt
                return (
                  <Button
                    key={opt}
                    type="button"
                    size="sm"
                    variant={active ? 'default' : 'outline'}
                    data-filter-risk={opt}
                    aria-pressed={active}
                    className="min-h-11"
                    onClick={() => onRiskFilterChange(opt)}
                  >
                    {copy.filters.riskOptions[opt]}
                  </Button>
                )
              })}
            </div>
          </div>

          <div className="flex flex-wrap items-end justify-between gap-3 border-t border-line pt-3">
            <div className="space-y-1.5">
              <p className="type-caption font-medium text-ink-muted">{copy.filters.categoryLegend}</p>
              <div className="flex flex-wrap items-center gap-2">
                {categoryOptions.map((cat) => {
                  const active = categoryFilter === cat
                  return (
                    <Button
                      key={cat}
                      type="button"
                      size="sm"
                      variant={active ? 'default' : 'outline'}
                      data-filter-category={cat}
                      aria-pressed={active}
                      className="min-h-11"
                      onClick={() => onCategoryFilterChange(cat)}
                    >
                      {copy.filters.categoryOptions[cat]}
                    </Button>
                  )
                })}
              </div>
            </div>

            {hasActiveFilter ? (
              <Button type="button" variant="outline" size="sm" data-approvals-action="reset-filters" className="min-h-11" onClick={onResetFilters}>
                {copy.filters.resetBtn}
              </Button>
            ) : null}
          </div>
        </search>

        {queueState === 'loading' ? (
          <div aria-busy="true" className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <SkeletonCard lines={4} label={copy.queue.loadingLabel} className="min-w-0 motion-reduce:animate-none" />
            <SkeletonCard lines={4} label={copy.queue.loadingLabel} className="min-w-0 motion-reduce:animate-none" />
          </div>
        ) : queueState === 'error' ? (
          <div role="alert" className="space-y-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-4">
            <div className="space-y-1">
              <p className="type-body-strong text-danger">{copy.queue.errorTitle}</p>
              <p className="type-body text-ink">{copy.queue.errorDesc}</p>
            </div>
            <Button type="button" variant="outline" data-approvals-action="retry-load" className="min-h-11 bg-surface" onClick={onRetryLoad}>
              {copy.queue.retryBtn}
            </Button>
          </div>
        ) : queueState === 'empty' ? (
          <div data-queue-empty="all" className="space-y-1.5 rounded-[var(--radius-control)] border border-line bg-canvas p-6 text-center">
            <p className="type-h3 text-ink">{copy.queue.emptyTitle}</p>
            <p className="type-body text-ink-muted">{copy.queue.emptyDesc}</p>
          </div>
        ) : queueState === 'filtered-empty' ? (
          <div data-queue-empty="filtered" className="space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-6 text-center">
            <div className="space-y-1">
              <p className="type-h3 text-ink">{copy.queue.filteredEmptyTitle}</p>
              <p className="type-body text-ink-muted">{copy.queue.filteredEmptyDesc}</p>
            </div>
            {!hasActiveFilter ? (
              <div className="flex justify-center">
                <Button type="button" variant="outline" data-approvals-action="reset-filters" className="min-h-11" onClick={onResetFilters}>
                  {copy.filters.resetBtn}
                </Button>
              </div>
            ) : null}
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4">
            {visibleApprovals.map((item) => {
              const countdown = computeExpiryCountdown(item.expiresAtIso, referenceNowMs)
              const categoryLabel = copy.filters.categoryOptions[item.category as ApprovalCategory]
              const riskLabel = copy.filters.riskOptions[item.riskTier]
              return (
                <article
                  key={item.refCode}
                  data-approval-card={item.refCode}
                  data-risk-tier={item.riskTier}
                  data-category={item.category}
                  className="space-y-4 rounded-[var(--radius-card)] border border-line bg-canvas p-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded-[var(--radius-control)] border border-line bg-surface px-2 py-0.5 font-mono text-xs text-ink-muted">
                        {item.refCode}
                      </span>
                      <span className={`type-caption inline-flex rounded-[var(--radius-pill)] px-2.5 py-0.5 font-semibold ${RISK_BADGE_CLASS[item.riskTier]}`}>
                        {riskLabel}
                      </span>
                      <span className="type-caption inline-flex rounded-[var(--radius-pill)] bg-brand-soft px-2.5 py-0.5 font-medium text-brand">
                        {categoryLabel}
                      </span>
                    </div>

                    <span
                      data-expiry-state={countdown.state}
                      className={`type-caption inline-flex rounded-[var(--radius-pill)] px-2.5 py-0.5 font-medium tabular-nums ${EXPIRY_BADGE_CLASS[countdown.state]}`}
                    >
                      {formatExpiryLabel(countdown, copy)}
                    </span>
                  </div>

                  <div className="space-y-3">
                    <h3 className="type-h3 text-ink [overflow-wrap:anywhere]">{item.title}</h3>

                    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                      {item.quote ? (
                        <ApprovalQuoteFacts copy={copy} quote={item.quote} />
                      ) : (
                        <div data-approval-preview="" className="rounded-[var(--radius-control)] border border-line bg-surface p-3">
                          <p className="type-caption font-medium text-ink-muted">{copy.queue.fields.proposedAction}</p>
                          <p className="mt-1 type-body text-ink [overflow-wrap:anywhere]">{item.proposedAction}</p>
                        </div>
                      )}

                      <div data-approval-impact="" className="rounded-[var(--radius-control)] border border-line bg-surface p-3">
                        <p className="type-caption font-medium text-ink-muted">{copy.queue.fields.impactScope}</p>
                        <p className="mt-1 type-body text-ink [overflow-wrap:anywhere]">{item.impactScope}</p>
                        {item.affectedTargetSummary ? (
                          <p className="mt-1 type-caption text-ink-muted [overflow-wrap:anywhere]">
                            {copy.queue.fields.affectedTarget}: {item.affectedTargetSummary}
                          </p>
                        ) : null}
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-3">
                    <div className="flex flex-wrap items-center gap-3 text-xs text-ink-muted">
                      {item.requestedByLabel ? (
                        <span>
                          {item.quote ? copy.queue.quote.submittedBy : copy.queue.fields.requestedBy}: {item.requestedByLabel}
                        </span>
                      ) : null}
                      {item.createdAtUtc ? (
                        <span className="font-mono">
                          {copy.queue.fields.createdAt}: <ReaderTime value={item.createdAtUtc} />
                        </span>
                      ) : null}
                    </div>

                    {item.canDecide === false ? null : (
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          data-approval-action="open-reject"
                          data-target-ref={item.refCode}
                          className="ui-press-outline min-h-11"
                          onClick={() => onOpenReject(item)}
                        >
                          {copy.queue.actions.reject}
                        </Button>
                        <Button
                          type="button"
                          variant="default"
                          data-approval-action="open-approve"
                          data-target-ref={item.refCode}
                          className="ui-press-primary min-h-11"
                          onClick={() => onOpenApprove(item)}
                        >
                          {copy.queue.actions.approve}
                        </Button>
                      </div>
                    )}
                  </div>
                </article>
              )
            })}
          </div>
        )}
      </section>

      <section
        aria-labelledby={runsHeadingId}
        data-approvals-section="workflow-runs"
        className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="space-y-1">
          <h2 id={runsHeadingId} className="type-h2 text-ink">
            {copy.workflows.heading}
          </h2>
          <p className="type-caption text-ink-muted">{copy.workflows.subtitle}</p>
        </div>

        {runs.length === 0 ? (
          <p className="rounded-[var(--radius-control)] border border-line bg-canvas p-4 type-body text-ink-muted">{copy.workflows.empty}</p>
        ) : (
          <div className="overflow-x-auto rounded-[var(--radius-control)] border border-line">
            <table className="w-full min-w-full border-collapse text-left text-sm">
              <caption className="sr-only">{copy.workflows.heading}</caption>
              <thead className="border-b border-line bg-canvas text-xs text-ink-muted">
                <tr>
                  <th scope="col" className="px-3 py-2.5 font-medium">
                    {copy.workflows.columns.ref}
                  </th>
                  <th scope="col" className="px-3 py-2.5 font-medium">
                    {copy.workflows.columns.title}
                  </th>
                  <th scope="col" className="px-3 py-2.5 font-medium">
                    {copy.workflows.columns.step}
                  </th>
                  <th scope="col" className="px-3 py-2.5 font-medium">
                    {copy.workflows.columns.status}
                  </th>
                  <th scope="col" className="px-3 py-2.5 font-medium">
                    {copy.workflows.columns.updatedAt}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line bg-surface">
                {runs.map((run) => (
                  <tr key={run.refCode} data-workflow-run={run.refCode}>
                    <td className="px-3 py-2.5 font-mono text-xs text-ink-muted">{run.refCode}</td>
                    <td className="px-3 py-2.5 font-medium text-ink [overflow-wrap:anywhere]">{run.title}</td>
                    <td className="px-3 py-2.5 text-xs text-ink-muted [overflow-wrap:anywhere]">{run.currentStep || '—'}</td>
                    <td className="px-3 py-2.5">
                      <span className={`type-caption inline-flex rounded-[var(--radius-pill)] px-2.5 py-0.5 font-medium ${RUN_STATUS_BADGE_CLASS[run.status]}`}>
                        {copy.workflows.statuses[run.status]}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 font-mono text-xs text-ink-muted">
                      <ReaderTime value={run.updatedAtUtc ?? '—'} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {receipts.length > 0 ? (
        <section
          aria-labelledby={receiptsHeadingId}
          data-approvals-section="decision-receipts"
          className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
        >
          <h2 id={receiptsHeadingId} className="type-h2 text-ink">
            {copy.receipts.heading}
          </h2>
          <ul className="space-y-2.5">
            {receipts.map((receipt) => (
              <li
                key={receipt.key}
                data-receipt-ref={receipt.refCode}
                data-receipt-decision={receipt.decision}
                className="flex flex-wrap items-start justify-between gap-2 rounded-[var(--radius-control)] border border-line bg-canvas p-3 text-sm"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs text-ink-muted">{receipt.refCode}</span>
                    <span
                      className={`type-caption inline-flex rounded-[var(--radius-pill)] px-2.5 py-0.5 font-semibold ${
                        receipt.decision === 'APPROVED' ? 'bg-ok-soft text-ok' : 'bg-danger-soft text-danger'
                      }`}
                    >
                      {receipt.decision === 'APPROVED' ? copy.receipts.decisionApproved : copy.receipts.decisionRejected}
                    </span>
                    <span className="font-medium text-ink [overflow-wrap:anywhere]">{receipt.title}</span>
                  </div>
                  {receipt.reason ? (
                    <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                      {copy.receipts.reasonPrefix}
                      {receipt.reason}
                    </p>
                  ) : null}
                </div>
                <div className="flex flex-wrap items-center gap-2 text-xs text-ink-muted">
                  <span>{receipt.persisted ? copy.receipts.persistedNote : copy.receipts.standbyNote}</span>
                  <span className="font-mono">
                    <ReaderTime value={receipt.decidedAtUtc} />
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  )
}

'use client'

import Link from 'next/link'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import type zhMessages from './messages.zh-CN.json'
import { formatCentsViaCny, TASK_ESTIMATE_STATES, type TaskEstimateState, type TaskPreEstimateView } from './wallet-budget-overrun-model'

export interface WalletTaskEstimateCardProps {
  readonly copy: typeof zhMessages
  readonly estimate: TaskPreEstimateView
  readonly launched: boolean
  readonly onSelectState?: (nextState: TaskEstimateState) => void
  readonly onSwitchToEconomy?: () => void
  readonly onLaunchTask?: () => void
}

function resolveStateBadgeClasses(state: TaskEstimateState): string {
  switch (state) {
    case 'calculating':
      return 'border-info/30 bg-info-soft text-info'
    case 'ready_to_freeze':
    case 'low_cost_direct_pass':
    case 'hold_locked_ready':
      return 'border-ok/30 bg-ok-soft text-ok'
    case 'near_category_budget_warning':
    case 'recommend_economy_model':
      return 'border-warn/30 bg-warn-soft text-warn'
    case 'exceeds_budget_blocked':
    case 'insufficient_balance_topup':
      return 'border-danger/30 bg-danger-soft text-danger'
  }
}

export function WalletTaskEstimateCard({ copy, estimate, launched, onSelectState, onSwitchToEconomy, onLaunchTask }: WalletTaskEstimateCardProps) {
  const stateCopy = copy.estimate.states[estimate.state]
  const launchLabel = !estimate.canLaunch
    ? copy.estimate.actions.launchBlocked
    : estimate.state === 'low_cost_direct_pass'
      ? copy.estimate.actions.launchDirect
      : estimate.state === 'hold_locked_ready'
        ? copy.estimate.actions.launchFromHold
        : copy.estimate.actions.launchReady

  return (
    <section
      data-section="task-estimate-card"
      data-estimate-state={estimate.state}
      data-active-model={estimate.activeModel}
      aria-busy={estimate.state === 'calculating' ? 'true' : undefined}
      className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] sm:p-6"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">{copy.estimate.title}</h2>
          <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.estimate.description}</p>
        </div>
        <span
          className={cn('inline-flex items-center rounded-[var(--radius-pill)] border px-3 py-1 text-xs font-medium', resolveStateBadgeClasses(estimate.state))}
        >
          {stateCopy.badge}
        </span>
      </div>

      {onSelectState ? (
        <div className="min-w-0 space-y-2">
          <p className="type-caption font-medium text-ink-muted">{copy.estimate.switcherLabel}</p>
          <div className="flex flex-wrap gap-2">
            {TASK_ESTIMATE_STATES.map((st) => {
              const active = estimate.state === st
              return (
                <Button
                  key={st}
                  type="button"
                  size="sm"
                  variant={active ? 'default' : 'outline'}
                  data-estimate-state-tab={st}
                  aria-pressed={active}
                  onClick={() => onSelectState(st)}
                  className="min-h-11"
                >
                  {copy.estimate.states[st].tab}
                </Button>
              )
            })}
          </div>
        </div>
      ) : null}

      <div className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0 space-y-0.5">
            <p className="type-body-strong text-ink [overflow-wrap:anywhere]">{estimate.taskTitle}</p>
            <p className="font-mono text-xs text-ink-muted">{estimate.taskRef}</p>
          </div>
          <span className="inline-flex items-center rounded-[var(--radius-control)] border border-line bg-surface px-2.5 py-1 text-xs text-ink">
            {copy.estimate.modelTier.label}: {estimate.activeModel === 'economy' ? copy.estimate.modelTier.economy : copy.estimate.modelTier.standard}
          </span>
        </div>

        <p className={cn('type-caption text-ink [overflow-wrap:anywhere]', estimate.state === 'calculating' ? 'motion-reduce:animate-none' : undefined)}>
          {stateCopy.detail}
        </p>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-surface p-3">
            <p className="type-caption text-ink-muted">{copy.estimate.metrics.estimated}</p>
            <p data-estimate-metric="estimated" className="mt-1 text-base font-semibold text-ink tabular-nums">
              {formatCentsViaCny(estimate.estimatedCents)}
            </p>
          </div>
          <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-surface p-3">
            <p className="type-caption text-ink-muted">{copy.estimate.metrics.freezeHold}</p>
            <p data-estimate-metric="freeze-hold" className="mt-1 text-base font-semibold text-ink tabular-nums">
              {formatCentsViaCny(estimate.freezeHoldCents)}
            </p>
          </div>
          <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-surface p-3">
            <p className="type-caption text-ink-muted">{copy.estimate.metrics.availableBalance}</p>
            <p data-estimate-metric="available-balance" className="mt-1 text-base font-semibold text-ink tabular-nums">
              {formatCentsViaCny(estimate.availableBalanceCents)}
            </p>
          </div>
          <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-surface p-3">
            <p className="type-caption text-ink-muted">{copy.estimate.metrics.categoryRemaining}</p>
            <p data-estimate-metric="category-remaining" className="mt-1 text-base font-semibold text-ink tabular-nums">
              {formatCentsViaCny(estimate.categoryRemainingCents)}
            </p>
          </div>
        </div>

        {estimate.state === 'insufficient_balance_topup' ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3">
            <div className="min-w-0 space-y-0.5">
              <p className="type-caption text-danger">{copy.estimate.metrics.shortfall}</p>
              <p data-estimate-metric="shortfall" className="text-sm font-semibold text-danger tabular-nums">
                {formatCentsViaCny(estimate.shortfallCents)}
              </p>
            </div>
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/wallet/topup" className="min-h-11">
                {copy.estimate.actions.topupLink}
              </Link>
            </Button>
          </div>
        ) : null}

        {estimate.state === 'recommend_economy_model' ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-3">
            <div className="flex flex-wrap items-center gap-4">
              <div>
                <p className="type-caption text-ink-muted">{copy.estimate.metrics.economyEstimated}</p>
                <p data-estimate-metric="economy-estimated" className="text-sm font-semibold text-ink tabular-nums">
                  {formatCentsViaCny(estimate.economyEstimatedCents)}
                </p>
              </div>
              <div>
                <p className="type-caption text-ink-muted">{copy.estimate.metrics.economySavings}</p>
                <p data-estimate-metric="economy-savings" className="text-sm font-semibold text-ok tabular-nums">
                  {formatCentsViaCny(estimate.savedWithEconomyCents)}
                </p>
              </div>
            </div>
            {estimate.canSwitchEconomy ? (
              <Button type="button" variant="outline" data-action="switch-economy-model" onClick={onSwitchToEconomy} className="min-h-11">
                {copy.estimate.actions.switchEconomyBtn}
              </Button>
            ) : (
              <span className="inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft px-3 text-xs font-medium text-ok">
                {copy.estimate.actions.switchedBadge}
              </span>
            )}
          </div>
        ) : null}

        {estimate.state === 'hold_locked_ready' && estimate.holdRef ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft p-3 text-xs text-ok">
            <span>{copy.estimate.metrics.lockedHoldRef}</span>
            <span className="font-mono font-semibold">{estimate.holdRef}</span>
          </div>
        ) : null}

        <div className="flex flex-wrap items-center justify-end gap-3 pt-1">
          <Button type="button" data-action="launch-estimated-task" disabled={!estimate.canLaunch} onClick={onLaunchTask} className="min-h-11">
            {launchLabel}
          </Button>
        </div>

        {launched && estimate.canLaunch ? (
          <p role="status" className="rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft p-3 type-caption text-ok">
            {copy.estimate.actions.launchedNotice}
          </p>
        ) : null}
      </div>
    </section>
  )
}

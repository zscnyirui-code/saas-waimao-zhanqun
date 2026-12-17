'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { buildTaskRouteCardViewModel, type RoutingCardState, type RoutingTaskKey, type SavedRouteReceipt } from './task-routing-matrix-model'

export type UnconfirmedSaveErrorKind = 'GATEWAY_UNAVAILABLE' | 'NETWORK_ERROR' | 'UNCONFIRMED_PAYLOAD'

export interface TaskRouteCardProps {
  readonly locale: EnabledAdminLocale
  readonly task: RoutingTaskKey
  readonly state: RoutingCardState
  readonly currentEndpointKey?: string
  readonly candidateEndpointKey?: string
  readonly taskMonthlyBudgetCapCents?: number
  readonly domesticConsentActive?: boolean
  readonly restrictedVendorEligible?: boolean
  readonly savedReceipt?: SavedRouteReceipt | null
  readonly saving?: boolean
  readonly unconfirmedSaveError?: UnconfirmedSaveErrorKind | null
  readonly onEnterEdit?: (task: RoutingTaskKey) => void
  readonly onSelectCandidate?: (task: RoutingTaskKey, endpointKey: string) => void
  readonly onCancelEdit?: (task: RoutingTaskKey) => void
  readonly onSave?: (task: RoutingTaskKey, candidateEndpointKey: string) => void | Promise<void>
}

function stateBadgeClassName(state: RoutingCardState): string {
  switch (state) {
    case 'R':
      return 'border-line bg-surface-muted text-ink-muted'
    case 'EDIT':
      return 'border-info/30 bg-info-soft text-info'
    case 'OK':
      return 'border-ok/30 bg-ok-soft text-ok'
    case 'BUDGET':
      return 'border-warn/30 bg-warn-soft text-warn'
    case 'BLOCK':
      return 'border-danger/30 bg-danger-soft text-danger'
  }
}

export function TaskRouteCard({
  locale,
  task,
  state,
  currentEndpointKey,
  candidateEndpointKey,
  taskMonthlyBudgetCapCents,
  domesticConsentActive = false,
  restrictedVendorEligible = false,
  savedReceipt,
  saving = false,
  unconfirmedSaveError = null,
  onEnterEdit,
  onSelectCandidate,
  onCancelEdit,
  onSave,
}: TaskRouteCardProps) {
  const copy = locale === 'en' ? enMessages : zhMessages
  const view = buildTaskRouteCardViewModel({
    task,
    state,
    currentEndpointKey,
    candidateEndpointKey,
    taskMonthlyBudgetCapCents,
    domesticConsentActive,
    restrictedVendorEligible,
    savedReceipt,
  })

  const taskCopy = copy.tasks[view.task]
  const tierLabel = copy.tiers[view.currentTierKey]
  const residencyLabel = copy.residency[view.currentResidency]
  const billingUnitLabel = copy.billingUnits[view.billingUnitKey]
  const headingId = `task-route-card-heading-${view.task}`
  const selectId = `candidate-model-select-${view.task}`

  const renderCandidateSelectField = () => (
    <div className="min-w-0 space-y-1.5">
      <label htmlFor={selectId} className="block text-xs font-semibold text-ink">
        {copy.cardLabels.candidateSelectLabel}
      </label>
      <select
        id={selectId}
        name="candidateEndpointKey"
        data-testid={`candidate-model-select-${view.task}`}
        value={view.candidateEndpointKey}
        disabled={saving}
        onChange={(event) => onSelectCandidate?.(view.task, event.target.value)}
        className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
      >
        {view.candidateOptions.map((opt) => (
          <option key={opt.key} value={opt.key}>
            {`${opt.modelLabel} · ${opt.formattedUnitPrice} (${copy.residency[opt.residency]})`}
          </option>
        ))}
      </select>
    </div>
  )

  return (
    <article
      data-testid={`task-route-card-${view.task}`}
      data-task-key={view.task}
      data-card-state={view.state}
      className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1.5 [overflow-wrap:anywhere]">
          <h3 id={headingId} className="type-h2 text-ink">
            {taskCopy.name}
          </h3>
          <p className="type-body text-ink-muted">{taskCopy.desc}</p>
          <div className="flex flex-wrap gap-1.5 pt-0.5">
            {view.dataLevel === 'PUBLIC' ? (
              <span className="inline-flex items-center rounded-full bg-surface-muted px-2.5 py-0.5 text-xs font-medium text-ink-muted">
                {copy.dataHandling.publicCopy}
              </span>
            ) : view.requiresPiiRedaction ? (
              <span className="inline-flex items-center rounded-full bg-info-soft px-2.5 py-0.5 text-xs font-medium text-info">
                {copy.dataHandling.redactedPersonal}
              </span>
            ) : (
              <span className="inline-flex items-center rounded-full bg-surface-muted px-2.5 py-0.5 text-xs font-medium text-ink-muted">
                {copy.dataHandling.internalScoped}
              </span>
            )}
            {view.minEvalScore !== null ? (
              <span className="inline-flex items-center rounded-full bg-brand-soft px-2.5 py-0.5 text-xs font-medium text-brand">
                {copy.dataHandling.minEval90}
              </span>
            ) : null}
          </div>
        </div>

        <span
          data-state-badge={view.state}
          className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold ${stateBadgeClassName(view.state)}`}
        >
          {view.state === 'OK' ? <Icon name="check" size={14} /> : null}
          {view.state === 'BUDGET' || view.state === 'BLOCK' ? <Icon name="alertTriangle" size={14} /> : null}
          {view.state === 'EDIT' ? <Icon name="clock" size={14} /> : null}
          {copy.stateBadges[view.state]}
        </span>
      </header>

      <dl className="grid grid-cols-1 gap-3 rounded-[var(--radius-control)] border border-line bg-surface-muted p-3.5 sm:grid-cols-2 lg:grid-cols-4">
        <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
          <dt className="type-caption text-ink-muted">{copy.cardLabels.currentModel}</dt>
          <dd className="space-y-1">
            <p data-current-model={view.currentEndpointKey} className="font-mono text-xs font-semibold text-ink">
              {view.currentModelLabel}
            </p>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="inline-flex items-center rounded-[var(--radius-control)] bg-surface px-2 py-0.5 text-xs font-medium text-ink-muted">
                {tierLabel}
              </span>
              <span
                data-residency={view.currentResidency}
                className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium ${
                  view.currentResidency === 'DOMESTIC' ? 'border-brand bg-brand-soft text-brand' : 'border-ok/30 bg-ok-soft text-ok'
                }`}
              >
                {residencyLabel}
              </span>
            </div>
          </dd>
        </div>

        <div className="min-w-0 space-y-1">
          <dt className="type-caption text-ink-muted">{copy.cardLabels.currentUnitPrice}</dt>
          <dd data-current-unit-price={view.formattedCurrentUnitPrice} className="space-y-0.5">
            <p className="font-mono text-xs font-semibold text-ink">{view.formattedCurrentUnitPrice}</p>
            <p className="type-caption text-ink-subtle">{billingUnitLabel}</p>
          </dd>
        </div>

        <div className="min-w-0 space-y-1">
          <dt className="type-caption text-ink-muted">{copy.cardLabels.baselineMonthlyEst}</dt>
          <dd className="space-y-0.5">
            <p className="font-mono text-xs font-semibold text-ink">{view.formattedCurrentMonthlyCost}</p>
            <p className="type-caption text-ink-subtle">{`${copy.cardLabels.taskBudgetCap}: ${view.formattedBudgetCap}`}</p>
          </dd>
        </div>

        <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
          <dt className="type-caption text-ink-muted">{copy.cardLabels.fallbackLabel}</dt>
          <dd className="text-xs text-ink">
            {view.fallbackModelLabel ? (
              <span className="font-mono">{`${copy.cardLabels.fallbackAutoPrefix}${view.fallbackModelLabel}`}</span>
            ) : (
              <span className="text-warn">{copy.cardLabels.fallbackManualHandoff}</span>
            )}
          </dd>
        </div>
      </dl>

      {view.state === 'R' ? (
        <footer className="flex flex-wrap items-center justify-end gap-2.5">
          <Button
            type="button"
            variant="outline"
            data-route-card-action="enter-edit"
            onClick={() => onEnterEdit?.(view.task)}
            className="ui-press-outline min-h-11"
          >
            {copy.cardLabels.enterEditBtn}
          </Button>
        </footer>
      ) : null}

      {view.state === 'EDIT' ? (
        <form
          data-testid={`task-route-form-${view.task}`}
          aria-labelledby={headingId}
          action={`/api/model-routing/tasks/${view.task}`}
          method="post"
          onSubmit={(event) => {
            event.preventDefault()
            void onSave?.(view.task, view.candidateEndpointKey)
          }}
          className="space-y-4"
        >
          {renderCandidateSelectField()}

          <div
            data-testid="cost-delta-panel"
            className="grid grid-cols-1 gap-3 rounded-[var(--radius-control)] border border-info/30 bg-info-soft p-3.5 sm:grid-cols-2"
          >
            <div className="min-w-0 space-y-0.5">
              <p className="type-caption text-ink-muted">{copy.cardLabels.unitPriceDelta}</p>
              <p className="font-mono text-xs font-semibold text-ink">
                <span data-unit-price-delta={view.formattedUnitPriceDelta}>{view.formattedUnitPriceDelta}</span>
                <span className="ml-2 font-normal text-ink-muted">{`(${copy.cardLabels.candidateUnitPrice}: ${view.formattedCandidateUnitPrice})`}</span>
              </p>
            </div>
            <div className="min-w-0 space-y-0.5">
              <p className="type-caption text-ink-muted">{copy.cardLabels.monthlyCostDelta}</p>
              <p className="font-mono text-xs font-semibold text-ink">
                <span data-monthly-cost-delta={view.formattedMonthlyCostDelta}>{view.formattedMonthlyCostDelta}</span>
                <span className="ml-2 font-normal text-ink-muted">{`(${copy.cardLabels.candidateMonthlyEst}: ${view.formattedEstimatedMonthlyCost})`}</span>
              </p>
            </div>
          </div>

          {unconfirmedSaveError ? (
            <div
              role="alert"
              data-testid="unconfirmed-save-alert"
              data-error-kind={unconfirmedSaveError}
              className="flex items-start gap-3 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-3.5"
            >
              <span aria-hidden="true" className="mt-0.5 shrink-0 text-warn">
                <Icon name="alertTriangle" size={18} />
              </span>
              <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
                <p className="type-body-strong text-warn">{copy.unconfirmedAlert.title}</p>
                <p className="type-body text-ink">{copy.unconfirmedAlert[unconfirmedSaveError]}</p>
              </div>
            </div>
          ) : null}

          <footer className="flex flex-wrap items-center justify-end gap-2.5">
            <Button
              type="button"
              variant="outline"
              data-route-card-action="cancel"
              disabled={saving}
              onClick={() => onCancelEdit?.(view.task)}
              className="ui-press-outline min-h-11"
            >
              {copy.cardLabels.cancelEditBtn}
            </Button>
            <Button type="submit" data-route-card-action="save" disabled={saving} className="min-h-11">
              {saving ? copy.cardLabels.savingRouteBtn : copy.cardLabels.saveRouteBtn}
            </Button>
          </footer>
        </form>
      ) : null}

      {view.state === 'OK' && view.savedReceipt ? (
        <div className="space-y-4">
          <div role="status" data-testid="saved-receipt-panel" className="space-y-3 rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft p-4">
            <div className="flex items-center gap-2">
              <span aria-hidden="true" className="shrink-0 text-ok">
                <Icon name="check" size={18} />
              </span>
              <p className="type-body-strong text-ok">{copy.receipt.title}</p>
            </div>

            <div className="space-y-1.5">
              <p className="type-caption text-ink-muted">{copy.receipt.comparisonLabel}</p>
              <div
                data-testid="saved-model-diff"
                className="flex flex-wrap items-center gap-2 rounded-[var(--radius-control)] border border-ok/30 bg-surface px-3 py-2 text-xs"
              >
                <span className="text-ink-muted">{`${copy.receipt.previousLabel}:`}</span>
                <span data-previous-model={view.savedReceipt.previousEndpointKey} className="font-mono font-medium text-ink-muted">
                  {view.savedReceipt.previousModelLabel}
                </span>
                <span aria-hidden="true" className="text-ok">
                  <Icon name="arrowRight" size={14} />
                </span>
                <span className="text-ink-muted">{`${copy.receipt.confirmedLabel}:`}</span>
                <span data-confirmed-model={view.savedReceipt.confirmedEndpointKey} className="font-mono font-semibold text-ink">
                  {view.savedReceipt.confirmedModelLabel}
                </span>
              </div>
            </div>

            <dl className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <dt className="text-ink-muted">{`${copy.receipt.receiptRefLabel}:`}</dt>
                <dd data-receipt-ref={view.savedReceipt.receiptRef} className="font-mono font-semibold text-ink">
                  {view.savedReceipt.receiptRef}
                </dd>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <dt className="text-ink-muted">{`${copy.receipt.confirmedAtLabel}:`}</dt>
                <dd className="font-mono text-ink">
                  <time data-confirmed-at={view.savedReceipt.confirmedAt}>{view.savedReceipt.confirmedAt}</time>
                </dd>
              </div>
            </dl>
          </div>

          <footer className="flex flex-wrap items-center justify-end gap-2.5">
            <Button
              type="button"
              variant="outline"
              data-route-card-action="enter-edit"
              onClick={() => onEnterEdit?.(view.task)}
              className="ui-press-outline min-h-11"
            >
              {copy.cardLabels.reEditBtn}
            </Button>
          </footer>
        </div>
      ) : null}

      {view.state === 'BUDGET' ? (
        <div className="space-y-4">
          {renderCandidateSelectField()}

          <div data-testid="budget-exceeded-panel" className="space-y-3 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-4">
            <div className="flex items-start gap-2.5">
              <span aria-hidden="true" className="mt-0.5 shrink-0 text-warn">
                <Icon name="alertTriangle" size={18} />
              </span>
              <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
                <p className="type-body-strong text-warn">{copy.budgetExceeded.title}</p>
                <p className="type-body text-ink">{copy.budgetExceeded.description}</p>
              </div>
            </div>

            <dl className="grid grid-cols-1 gap-2 rounded-[var(--radius-control)] border border-warn/30 bg-surface p-3 text-xs sm:grid-cols-3">
              <div className="space-y-0.5">
                <dt className="text-ink-muted">{copy.budgetExceeded.estimatedMonthlyLabel}</dt>
                <dd data-estimated-monthly={view.formattedEstimatedMonthlyCost} className="font-mono font-semibold text-ink">
                  {view.formattedEstimatedMonthlyCost}
                </dd>
              </div>
              <div className="space-y-0.5">
                <dt className="text-ink-muted">{copy.budgetExceeded.budgetCapLabel}</dt>
                <dd data-budget-cap={view.formattedBudgetCap} className="font-mono font-semibold text-ink">
                  {view.formattedBudgetCap}
                </dd>
              </div>
              <div className="space-y-0.5">
                <dt className="text-ink-muted">{copy.budgetExceeded.shortfallLabel}</dt>
                <dd data-budget-shortfall={view.formattedBudgetShortfall} className="font-mono font-semibold text-warn">
                  {view.formattedBudgetShortfall}
                </dd>
              </div>
            </dl>

            <footer className="flex flex-wrap items-center justify-end gap-2.5">
              <Button
                type="button"
                variant="outline"
                data-route-card-action="cancel"
                onClick={() => onCancelEdit?.(view.task)}
                className="ui-press-outline min-h-11"
              >
                {copy.cardLabels.cancelEditBtn}
              </Button>
              <Button asChild className="min-h-11">
                <Link href="/wallet" data-action-link="true" data-testid="budget-wallet-link">
                  {copy.budgetExceeded.walletCta}
                </Link>
              </Button>
            </footer>
          </div>
        </div>
      ) : null}

      {view.state === 'BLOCK' && view.blockReason ? (
        <div className="space-y-4">
          {renderCandidateSelectField()}

          <div
            data-testid="block-reason-panel"
            data-block-reason={view.blockReason}
            className="space-y-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-4"
          >
            <div className="flex items-start gap-2.5">
              <span aria-hidden="true" className="mt-0.5 shrink-0 text-danger">
                <Icon name="alertTriangle" size={18} />
              </span>
              <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
                <p className="type-body-strong text-danger">{copy.blocked.title}</p>
                <p className="type-body text-ink">{copy.blocked.reasons[view.blockReason]}</p>
                <p className="type-caption text-ink-muted">{copy.blocked.noSaveNotice}</p>
              </div>
            </div>

            <footer className="flex flex-wrap items-center justify-end gap-2.5">
              <Button
                type="button"
                variant="outline"
                data-route-card-action="cancel"
                onClick={() => onCancelEdit?.(view.task)}
                className="ui-press-outline min-h-11"
              >
                {copy.cardLabels.revertCompliantBtn}
              </Button>
              <Button asChild variant="outline" className="ui-press-outline min-h-11">
                <Link href={view.blockReason === 'CONSENT_REQUIRED' ? '/settings/ai/consent' : '/settings/model'} data-action-link="true">
                  {view.blockReason === 'CONSENT_REQUIRED' ? copy.blocked.reviewConsentCta : copy.blocked.reviewEligibilityCta}
                </Link>
              </Button>
            </footer>
          </div>
        </div>
      ) : null}
    </article>
  )
}

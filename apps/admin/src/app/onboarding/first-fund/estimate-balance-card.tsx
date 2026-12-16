'use client'

import type { WalletCurrency } from '@platform/core'
import { Button } from '@/components/ui/button'
import { type FirstBuildCostEstimate, type FirstFundPanelPhase, formatMinorBigInt, formatMinorRangeBigInt, formatTokenCountBigInt } from './first-fund-model'
import type zhCN from './messages.zh-CN.json'

export type FirstFundCopy = typeof zhCN

export interface EstimateBalanceCardProps {
  readonly copy: FirstFundCopy
  readonly locale: 'zh-CN' | 'en'
  readonly estimatePhase: FirstFundPanelPhase
  readonly walletPhase: FirstFundPanelPhase
  readonly estimate: FirstBuildCostEstimate | null
  readonly activeCurrency: WalletCurrency
  readonly availableBalanceMinor: bigint
  readonly pendingReviewMinor: bigint
  readonly onRetryEstimate: () => void
  readonly onRetryWallet: () => void
}

export function EstimateBalanceCard({
  copy,
  locale,
  estimatePhase,
  walletPhase,
  estimate,
  activeCurrency,
  availableBalanceMinor,
  pendingReviewMinor,
  onRetryEstimate,
  onRetryWallet,
}: EstimateBalanceCardProps) {
  const scopeText = estimate
    ? copy.estimateCard.scopeSummaryTemplate.replace('{locales}', String(estimate.effectiveLocaleCount)).replace('{facts}', String(estimate.totalFactCount))
    : null

  const isBalanceSufficient = estimate ? availableBalanceMinor >= estimate.highMinor : false

  return (
    <section
      data-first-fund-card="estimate-balance"
      data-estimate-state={estimatePhase}
      data-wallet-balance-state={walletPhase}
      className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <p className="type-caption font-medium text-brand">{copy.estimateCard.badge}</p>
          <h2 className="type-h2 text-ink">{copy.estimateCard.title}</h2>
          <p className="type-body text-ink-muted">{copy.estimateCard.description}</p>
        </div>
        {scopeText ? (
          <span className="inline-flex min-h-8 items-center rounded-[var(--radius-pill)] border border-line bg-surface-muted px-3 py-1 text-xs font-medium text-ink-muted">
            {scopeText}
          </span>
        ) : null}
      </div>

      <div className="grid min-w-0 grid-cols-1 gap-4 md:grid-cols-2">
        {/* 左栏：BigInt 首轮建站预估消耗区间（w5 / L10） */}
        <div className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
          {estimatePhase === 'loading' ? (
            <div aria-busy="true" className="space-y-2">
              <p className="type-caption text-ink-muted">{copy.estimateCard.loadingText}</p>
              <div className="h-8 w-48 max-w-full rounded bg-surface-muted motion-safe:animate-pulse motion-reduce:animate-none" />
              <div className="h-4 w-full rounded bg-surface-muted motion-safe:animate-pulse motion-reduce:animate-none" />
            </div>
          ) : estimatePhase === 'error' || !estimate ? (
            <div role="alert" className="space-y-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3.5">
              <div className="space-y-1">
                <p className="type-body-strong text-danger">{copy.estimateCard.errorTitle}</p>
                <p className="type-caption text-ink-muted">{copy.estimateCard.errorBody}</p>
              </div>
              <Button type="button" variant="outline" data-estimate-action="retry" onClick={onRetryEstimate} className="ui-press-outline min-h-11">
                {copy.estimateCard.retryButton}
              </Button>
            </div>
          ) : (
            <>
              <div className="space-y-1">
                <p className="type-caption font-medium text-ink-muted">{copy.estimateCard.rangeLabel}</p>
                <p
                  data-estimate-range-minor=""
                  data-low-minor={estimate.lowMinor.toString()}
                  data-high-minor={estimate.highMinor.toString()}
                  className="type-h1 font-mono text-ink [overflow-wrap:anywhere]"
                >
                  {formatMinorRangeBigInt(estimate.lowMinor, estimate.highMinor, activeCurrency, locale)}
                </p>
                <p className="type-caption text-ink-muted">{copy.estimateCard.rangeFootnote}</p>
              </div>

              <dl className="grid grid-cols-1 gap-2 border-t border-line pt-3 sm:grid-cols-2">
                <div className="min-w-0">
                  <dt className="type-caption text-ink-subtle">{copy.estimateCard.tokenSpanLabel}</dt>
                  <dd className="type-body-strong font-mono text-ink [overflow-wrap:anywhere]">
                    {formatTokenCountBigInt(estimate.lowTokens)} - {formatTokenCountBigInt(estimate.highTokens)} {copy.estimateCard.tokenUnit}
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="type-caption text-ink-subtle">{copy.estimateCard.recommendedTopupLabel}</dt>
                  <dd
                    data-recommended-topup-minor={estimate.recommendedTopupMinor.toString()}
                    className="type-body-strong font-mono text-brand [overflow-wrap:anywhere]"
                  >
                    {formatMinorBigInt(estimate.recommendedTopupMinor, activeCurrency, locale)}
                  </dd>
                </div>
              </dl>
            </>
          )}
        </div>

        {/* 右栏：当前权威可用余额与独立待核对金额（核销前零虚增可用余额） */}
        <div className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
          {walletPhase === 'error' ? (
            <div role="alert" className="space-y-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3.5">
              <p className="type-body-strong text-danger">{copy.routeState.errorTitle}</p>
              <Button type="button" variant="outline" data-wallet-action="retry" onClick={onRetryWallet} className="ui-press-outline min-h-11">
                {copy.routeState.reload}
              </Button>
            </div>
          ) : (
            <>
              <div className="space-y-1">
                <p className="type-caption font-medium text-ink-muted">{copy.estimateCard.availableBalanceLabel}</p>
                <p
                  data-available-balance-minor=""
                  data-minor={availableBalanceMinor.toString()}
                  className="type-h1 font-mono text-ink [overflow-wrap:anywhere]"
                >
                  {formatMinorBigInt(availableBalanceMinor, activeCurrency, locale)}
                </p>
                <p className="type-caption text-ink-muted">{copy.estimateCard.availableBalanceFootnote}</p>
              </div>

              {pendingReviewMinor > 0n ? (
                <div
                  data-pending-review-box=""
                  className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft px-3 py-2.5"
                >
                  <div className="min-w-0 space-y-0.5">
                    <p className="type-caption font-medium text-warn">{copy.estimateCard.pendingReviewLabel}</p>
                    <p
                      data-pending-review-amount=""
                      data-minor={pendingReviewMinor.toString()}
                      className="type-body-strong font-mono text-ink [overflow-wrap:anywhere]"
                    >
                      {formatMinorBigInt(pendingReviewMinor, activeCurrency, locale)}
                    </p>
                  </div>
                  <span className="inline-flex items-center rounded-[var(--radius-pill)] border border-warn/30 bg-surface px-2.5 py-1 text-xs font-medium text-warn">
                    {copy.estimateCard.pendingReviewBadge}
                  </span>
                </div>
              ) : null}

              {estimate && estimatePhase === 'ready' ? (
                <p className={isBalanceSufficient ? 'type-caption text-ok' : 'type-caption text-ink-muted'}>
                  {isBalanceSufficient ? copy.estimateCard.sufficientNotice : copy.estimateCard.shortfallNotice}
                </p>
              ) : null}
            </>
          )}
        </div>
      </div>
    </section>
  )
}

'use client'

import Link from 'next/link'
import { Button } from '@/components/ui/button'
import type enMessages from './messages.en.json'
import type { PanelPhase, StandardRateEstimateSummary } from './plan-estimate-model'

type Messages = typeof enMessages

export interface SitePlanEstimatorCardProps {
  readonly copy: Messages
  readonly phase: PanelPhase
  readonly estimate: StandardRateEstimateSummary
  /** version of the published price list behind the amounts; null when none is published */
  readonly priceVersion: number | null
  readonly onRetry: () => void
}

export function SitePlanEstimatorCard({ copy, phase, estimate, priceVersion, onRetry }: SitePlanEstimatorCardProps) {
  const e = copy.estimator

  return (
    <section
      data-plan-estimate-card="estimator"
      data-estimator-state={phase}
      className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex rounded-full bg-brand-soft px-2.5 py-0.5 text-xs font-medium text-brand">{e.badge}</span>
            <span
              data-b005-badge="standard-schedule-rates"
              className="inline-flex rounded-full border border-info/30 bg-info-soft px-2.5 py-0.5 text-xs font-semibold text-info"
            >
              {e.standardRateBadge}
            </span>
          </div>
          <h2 className="type-h2 text-ink">{e.title}</h2>
          <p className="text-sm text-ink-muted">{e.description}</p>
        </div>
      </div>

      {phase === 'loading' ? (
        <div role="status" className="rounded-[var(--radius-control)] bg-canvas p-4 text-sm text-ink-muted">
          {e.loading}
        </div>
      ) : null}

      {phase === 'error' ? (
        <div className="space-y-3">
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-4"
          >
            <div className="min-w-0 flex-1 space-y-1">
              <p className="text-sm font-semibold text-danger">{e.errorTitle}</p>
              <p className="text-xs leading-relaxed text-ink">{e.errorDescription}</p>
            </div>
            <Button type="button" variant="outline" data-estimator-action="retry" className="min-h-11" onClick={onRetry}>
              {e.retry}
            </Button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
            <p className="text-xs text-ink-muted">{e.walletNotice}</p>
            <div className="flex flex-wrap items-center gap-2">
              <Button asChild variant="outline" className="min-h-11">
                <Link href="/wallet">{e.openWallet}</Link>
              </Button>
              <Button asChild variant="outline" className="min-h-11">
                <Link href="/wallet/transfer">{e.openWalletTransfer}</Link>
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      {phase === 'ready' ? (
        <>
          <div role="note" className="rounded-[var(--radius-control)] bg-info-soft px-4 py-3 text-xs leading-relaxed text-info">
            {e.honestNotice}
          </div>

          <p data-estimator-price-source="" className="text-xs text-ink-muted">
            {priceVersion === null ? e.noPriceNote : `${e.priceVersionLabel} v${priceVersion}`}
          </p>

          {/* 汇总指标 */}
          <dl className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-4">
              <dt className="text-xs font-medium text-ink-muted">{e.totalTokensLabel}</dt>
              <dd className="mt-1 text-lg font-semibold tabular-nums text-ink">
                {estimate.totalMinTokens.toLocaleString('en-US')} - {estimate.totalMaxTokens.toLocaleString('en-US')}
              </dd>
            </div>
            <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-4">
              <dt className="text-xs font-medium text-ink-muted">{e.totalCostLabel}</dt>
              <dd className="mt-1 text-lg font-semibold tabular-nums text-brand">
                {priceVersion === null ? e.noPrice : `${estimate.minUsdFormatted} - ${estimate.maxUsdFormatted}`}
              </dd>
            </div>
            <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-4">
              <dt className="text-xs font-medium text-ink-muted">{e.localeScaleLabel}</dt>
              <dd className="mt-1 text-lg font-semibold tabular-nums text-ink">
                {estimate.effectiveLocaleCount} {e.localeScaleUnit}
              </dd>
            </div>
          </dl>

          {/* 六大规划站点页面清单 */}
          <div className="space-y-2.5">
            <h3 className="text-sm font-medium text-ink">{e.pagesHeading}</h3>
            <ul className="divide-y divide-line rounded-[var(--radius-control)] border border-line bg-canvas">
              {estimate.pages.map((page) => {
                const pageCopy = e.pages[page.key]
                return (
                  <li key={page.key} data-planned-page={page.key} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium text-ink">{pageCopy.title}</span>
                        <span className="rounded-full bg-surface-muted px-2 py-0.5 text-xs text-ink-muted">{e.confirmedFactsOnlyTag}</span>
                      </div>
                      <p className="text-xs text-ink-muted">{pageCopy.scope}</p>
                    </div>
                    <span className="shrink-0 text-xs font-semibold tabular-nums text-ink">
                      {page.minTokens.toLocaleString('en-US')} - {page.maxTokens.toLocaleString('en-US')} {e.pageTokenUnit}
                    </span>
                  </li>
                )
              })}
            </ul>
          </div>

          {/* 钱包余额核对与转账充值深链 */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
            <p className="min-w-0 flex-1 text-xs leading-relaxed text-ink-muted">{e.walletNotice}</p>
            <div className="flex flex-wrap items-center gap-2">
              <Button asChild variant="outline" className="min-h-11">
                <Link href="/wallet">{e.openWallet}</Link>
              </Button>
              <Button asChild variant="outline" className="min-h-11">
                <Link href="/wallet/transfer">{e.openWalletTransfer}</Link>
              </Button>
            </div>
          </div>
        </>
      ) : null}
    </section>
  )
}

'use client'

import Link from 'next/link'
import { useId } from 'react'
import { ReaderTime } from '@/components/local-time'
import { Button } from '@/components/ui/button'
import { AUTONOMY_LEVELS, type AutonomyLevel, type AutonomySummary, type StandingGrantSummaryItem } from './automation-approvals-model'
import type zhCN from './messages.zh-CN.json'

type ApprovalsCopy = typeof zhCN

const GRANT_STATUS_BADGE_CLASS: Readonly<Record<StandingGrantSummaryItem['status'], string>> = {
  ACTIVE: 'bg-ok-soft text-ok',
  EXPIRING_SOON: 'bg-warn-soft text-warn',
  PAUSED: 'bg-surface-muted text-ink-muted',
}

export interface AutonomyGrantsSummarySectionProps {
  readonly copy: ApprovalsCopy
  readonly autonomy: AutonomySummary
  readonly grants: readonly StandingGrantSummaryItem[]
}

export function AutonomyGrantsSummarySection({ copy, autonomy, grants }: AutonomyGrantsSummarySectionProps) {
  const autonomyHeadingId = useId()
  const grantsHeadingId = useId()

  return (
    <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
      <section
        aria-labelledby={autonomyHeadingId}
        data-approvals-section="autonomy-summary"
        className="flex min-w-0 flex-col justify-between gap-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0 flex-1 space-y-1">
              <h2 id={autonomyHeadingId} className="type-h2 text-ink">
                {copy.autonomy.heading}
              </h2>
              <p className="type-caption text-ink-muted">{copy.autonomy.subtitle}</p>
            </div>
            {autonomy.currentLevel ? (
              <span
                data-current-autonomy={autonomy.currentLevel}
                className="type-caption inline-flex shrink-0 items-center rounded-[var(--radius-pill)] bg-brand-soft px-3 py-1 font-semibold text-brand"
              >
                {copy.autonomy.currentBadgeLabel}: {autonomy.currentLevel}
              </span>
            ) : null}
          </div>

          <details data-autonomy-levels="">
            <summary className="ui-interactive min-h-11 cursor-pointer content-center text-sm font-medium text-brand">{copy.autonomy.levelsSummary}</summary>
            <div className="mt-2 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {AUTONOMY_LEVELS.map((level: AutonomyLevel) => {
                const isCurrent = level === autonomy.currentLevel
                const levelCopy = copy.autonomy.levels[level]
                return (
                  <div
                    key={level}
                    data-autonomy-tier={level}
                    data-tier-active={isCurrent ? 'true' : 'false'}
                    className={`rounded-[var(--radius-control)] border p-3 ${isCurrent ? 'border-brand bg-brand-soft' : 'border-line bg-canvas'}`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <span className="type-body-strong text-ink">{levelCopy.name}</span>
                      {isCurrent ? (
                        <span className="type-caption rounded-[var(--radius-pill)] bg-surface px-2 py-0.5 font-medium text-brand">
                          {copy.autonomy.activeTag}
                        </span>
                      ) : null}
                    </div>
                    <p className="mt-1 type-caption text-ink-muted">{levelCopy.desc}</p>
                  </div>
                )
              })}
            </div>
          </details>
        </div>

        <div data-autonomy-recommendation="" className="space-y-2.5 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="type-body-strong text-ink">{copy.autonomy.recommendation.title}</span>
            {autonomy.recommendationAvailable ? (
              <span className="type-caption rounded-[var(--radius-pill)] bg-info-soft px-2.5 py-0.5 font-medium text-info">
                {autonomy.recommendedLevel
                  ? `${copy.autonomy.recommendation.recommendedPrefix} ${autonomy.recommendedLevel}`
                  : copy.autonomy.recommendation.maintainCurrent}
              </span>
            ) : null}
          </div>
          <dl className="grid grid-cols-3 gap-2 pt-1">
            {(
              [
                [copy.autonomy.recommendation.metricPasses, autonomy.metrics.consecutivePassCount],
                [copy.autonomy.recommendation.metricZeroBlockDays, autonomy.metrics.zeroBlockDays],
                [copy.autonomy.recommendation.metricAvgReviewMinutes, autonomy.metrics.avgReviewMinutes],
              ] as const
            ).map(([label, value]) =>
              value === null ? null : (
                <div key={label} className="min-w-0 rounded-[var(--radius-control)] bg-surface p-2.5">
                  <dt className="type-caption text-ink-muted">{label}</dt>
                  <dd className="mt-0.5 text-base font-semibold tabular-nums text-ink">{value}</dd>
                </div>
              ),
            )}
          </dl>
        </div>
      </section>

      <section
        aria-labelledby={grantsHeadingId}
        data-approvals-section="standing-grants"
        className="flex min-w-0 flex-col justify-between gap-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0 flex-1 space-y-1">
              <h2 id={grantsHeadingId} className="type-h2 text-ink">
                {copy.standingGrants.heading}
              </h2>
              <p className="type-caption text-ink-muted">{copy.standingGrants.subtitle}</p>
            </div>
            {autonomy.firstReplyUndoWindowMinutes > 0 ? (
              <span
                data-first-reply-undo-minutes={String(autonomy.firstReplyUndoWindowMinutes)}
                className="type-caption inline-flex items-center rounded-[var(--radius-pill)] bg-ok-soft px-3 py-1 font-medium text-ok"
              >
                {copy.standingGrants.undoWindowLabel}: {autonomy.firstReplyUndoWindowMinutes} {copy.standingGrants.undoWindowUnit}
              </span>
            ) : null}
          </div>

          {grants.length === 0 ? (
            <p className="rounded-[var(--radius-control)] border border-line bg-canvas p-4 type-body text-ink-muted">{copy.standingGrants.empty}</p>
          ) : (
            <div className="overflow-x-auto rounded-[var(--radius-control)] border border-line">
              <table className="w-full min-w-[36rem] border-collapse text-left text-sm">
                <caption className="sr-only">{copy.standingGrants.heading}</caption>
                <thead className="border-b border-line bg-canvas text-xs text-ink-muted">
                  <tr>
                    <th scope="col" className="px-3 py-2.5 font-medium">
                      {copy.standingGrants.columns.ref}
                    </th>
                    <th scope="col" className="px-3 py-2.5 font-medium">
                      {copy.standingGrants.columns.scope}
                    </th>
                    <th scope="col" className="px-3 py-2.5 font-medium">
                      {copy.standingGrants.columns.cap}
                    </th>
                    <th scope="col" className="px-3 py-2.5 font-medium">
                      {copy.standingGrants.columns.validUntil}
                    </th>
                    <th scope="col" className="px-3 py-2.5 font-medium">
                      {copy.standingGrants.columns.signer}
                    </th>
                    <th scope="col" className="px-3 py-2.5 font-medium">
                      {copy.standingGrants.columns.status}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line bg-surface">
                  {grants.map((grant) => (
                    <tr key={grant.refCode} data-grant-ref={grant.refCode}>
                      <td className="px-3 py-2.5 font-mono text-xs text-ink-muted">{grant.refCode}</td>
                      <td className="px-3 py-2.5 font-medium text-ink [overflow-wrap:anywhere]">{grant.scopeTitle}</td>
                      <td className="px-3 py-2.5 text-xs text-ink-muted [overflow-wrap:anywhere]">{grant.capSummary}</td>
                      <td className="px-3 py-2.5 font-mono text-xs text-ink-muted">
                        <ReaderTime value={grant.validUntilUtc ?? '—'} />
                      </td>
                      <td className="px-3 py-2.5 text-xs text-ink-muted [overflow-wrap:anywhere]">{grant.signerLabel || '—'}</td>
                      <td className="px-3 py-2.5">
                        <span
                          className={`type-caption inline-flex rounded-[var(--radius-pill)] px-2.5 py-0.5 font-medium ${GRANT_STATUS_BADGE_CLASS[grant.status]}`}
                        >
                          {copy.standingGrants.statuses[grant.status]}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line pt-3">
          <Button asChild variant="outline" className="min-h-11">
            <Link href="/marketing/grants" className="min-h-11">
              {copy.standingGrants.manageGrantsCta}
            </Link>
          </Button>
        </div>
      </section>
    </div>
  )
}

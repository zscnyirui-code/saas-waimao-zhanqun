'use client'

import Link from 'next/link'
import { useId } from 'react'
import { Button } from '@/components/ui/button'
import {
  COMPANY_NUMERIC_FACT_KEYS,
  type CompanyHttpErrorKind,
  type CompanyNumericFactsMap,
  type CompanyWorkbenchLocale,
  type ConfirmedCertificationBadge,
  formatCompanyNumericFact,
  type SafePendingSyncPageView,
} from './company-story-tradeterms-model'
import type { CompanyMessages } from './story-baseline-section'

export type NumericFactsLoadState =
  | { readonly status: 'loading' }
  | {
      readonly status: 'ready'
      readonly facts: CompanyNumericFactsMap
      readonly certifications: readonly ConfirmedCertificationBadge[]
    }
  | { readonly status: 'degraded'; readonly errorKind: CompanyHttpErrorKind }

export type PendingSyncLoadState =
  | { readonly status: 'loading' }
  | {
      readonly status: 'ready'
      readonly pages: readonly SafePendingSyncPageView[]
      readonly nextCursor: string | null
      readonly loadingMore: boolean
    }
  | { readonly status: 'degraded'; readonly errorKind: CompanyHttpErrorKind }

export interface NumericFactsSyncSectionProps {
  readonly locale: CompanyWorkbenchLocale
  readonly copy: CompanyMessages
  readonly numericFactsState: NumericFactsLoadState
  readonly pendingSyncState: PendingSyncLoadState
  readonly onRetryNumericFacts: () => void
  readonly onRetryPendingSync: () => void
  readonly onRefreshPendingSync: () => void
  readonly onLoadMorePendingSync: () => void
}

export function NumericFactsSyncSection({
  locale,
  copy,
  numericFactsState,
  pendingSyncState,
  onRetryNumericFacts,
  onRetryPendingSync,
  onRefreshPendingSync,
  onLoadMorePendingSync,
}: NumericFactsSyncSectionProps) {
  const baseId = useId()
  const factsHeadingId = `${baseId}-numeric-facts-heading`
  const syncHeadingId = `${baseId}-pending-sync-heading`

  return (
    <div className="min-w-0 space-y-6">
      {/* 1. 已确认企业数字事实与认证资质卡片 */}
      <section
        data-section="numeric-facts"
        aria-labelledby={factsHeadingId}
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="space-y-1">
          <h2 id={factsHeadingId} className="type-h2 text-ink">
            {copy.numericFacts.heading}
          </h2>
          <p className="type-body text-ink-muted">{copy.numericFacts.description}</p>
        </div>

        {numericFactsState.status === 'loading' ? (
          <p role="status" className="rounded-[var(--radius-control)] border border-line bg-surface-muted px-4 py-3 text-sm text-ink-muted">
            {copy.common.loading}
          </p>
        ) : null}

        {numericFactsState.status === 'degraded' ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-danger/35 bg-danger-soft px-4 py-3 text-sm">
            <p role="alert" className="min-w-0 flex-1 text-danger">
              {numericFactsState.errorKind === 'unauthenticated'
                ? copy.common.loginRequired
                : numericFactsState.errorKind === 'forbidden'
                  ? copy.common.forbidden
                  : copy.numericFacts.degradedError}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              {numericFactsState.errorKind === 'unauthenticated' ? (
                <Link
                  href="/login"
                  className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
                >
                  {copy.common.goToLogin}
                </Link>
              ) : null}
              <Button type="button" variant="outline" data-retry-source="numericFacts" className="min-h-11" onClick={onRetryNumericFacts}>
                {copy.common.retry}
              </Button>
            </div>
          </div>
        ) : null}

        {numericFactsState.status === 'ready' ? (
          <div className="space-y-4">
            <dl className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {COMPANY_NUMERIC_FACT_KEYS.map((key) => {
                const entry = numericFactsState.facts[key]
                return (
                  <div key={key} className="min-w-0 rounded-[var(--radius-control)] border border-line bg-surface-muted/60 px-3.5 py-3">
                    <dt className="flex items-center justify-between gap-2 text-xs text-ink-muted">
                      <span className="font-medium">{copy.numericFacts.labels[key]}</span>
                      <span className={entry ? 'font-semibold text-ok' : 'text-ink-subtle'}>
                        {entry ? copy.numericFacts.confirmedBadge : copy.numericFacts.unconfirmedBadge}
                      </span>
                    </dt>
                    {entry ? (
                      <dd data-confirmed-fact={key} className="mt-1.5 text-base font-semibold tabular-nums text-ink">
                        {formatCompanyNumericFact(key, entry, locale)}
                      </dd>
                    ) : (
                      <dd data-unconfirmed-fact={key} className="mt-1.5 text-base font-semibold tabular-nums text-ink-subtle">
                        —
                      </dd>
                    )}
                  </div>
                )
              })}
            </dl>

            <div data-company-certifications="" className="space-y-2 rounded-[var(--radius-control)] border border-line bg-surface-muted/50 p-3.5">
              <h3 className="type-h3 text-ink">{copy.numericFacts.certificationsHeading}</h3>
              {numericFactsState.certifications.length > 0 ? (
                <ul className="flex flex-wrap gap-2">
                  {numericFactsState.certifications.map((cert) => (
                    <li
                      key={cert.label}
                      className="inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] border border-ok/30 bg-ok-soft px-3 py-1 text-xs font-medium text-ink"
                    >
                      <span className="font-semibold text-ok">{cert.label}</span>
                      {cert.validUntil ? (
                        <span className="text-ink-muted">
                          ({copy.numericFacts.certificationsValidUntilPrefix}
                          {cert.validUntil})
                        </span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-xs text-ink-muted">{copy.numericFacts.certificationsEmpty}</p>
              )}
            </div>

            <div>
              <Link
                href="/facts"
                className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
              >
                {copy.numericFacts.manageFactsCta}
              </Link>
            </div>
          </div>
        ) : null}
      </section>

      {/* 2. 待同步买家站草稿页面只读清单（零 UUID 泄露 + 游标翻页） */}
      <section
        data-section="pending-sync-pages"
        aria-labelledby={syncHeadingId}
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            <h2 id={syncHeadingId} className="type-h2 text-ink">
              {copy.pendingSync.heading}
            </h2>
            <p className="type-body text-ink-muted">{copy.pendingSync.description}</p>
          </div>
          {pendingSyncState.status === 'ready' ? (
            <Button
              type="button"
              variant="outline"
              data-action="pending-sync-refresh"
              disabled={pendingSyncState.loadingMore}
              className="min-h-11"
              onClick={onRefreshPendingSync}
            >
              {copy.pendingSync.refreshAction}
            </Button>
          ) : null}
        </div>

        {pendingSyncState.status === 'loading' ? (
          <p role="status" className="rounded-[var(--radius-control)] border border-line bg-surface-muted px-4 py-3 text-sm text-ink-muted">
            {copy.common.loading}
          </p>
        ) : null}

        {pendingSyncState.status === 'degraded' ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-danger/35 bg-danger-soft px-4 py-3 text-sm">
            <p role="alert" className="min-w-0 flex-1 text-danger">
              {pendingSyncState.errorKind === 'unauthenticated'
                ? copy.common.loginRequired
                : pendingSyncState.errorKind === 'forbidden'
                  ? copy.common.forbidden
                  : copy.pendingSync.degradedError}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              {pendingSyncState.errorKind === 'unauthenticated' ? (
                <Link
                  href="/login"
                  className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
                >
                  {copy.common.goToLogin}
                </Link>
              ) : null}
              <Button type="button" variant="outline" data-retry-source="pendingSyncPages" className="min-h-11" onClick={onRetryPendingSync}>
                {copy.common.retry}
              </Button>
            </div>
          </div>
        ) : null}

        {pendingSyncState.status === 'ready' ? (
          <div className="space-y-3">
            {pendingSyncState.pages.length > 0 ? (
              <ul className="divide-y divide-line rounded-[var(--radius-control)] border border-line bg-surface">
                {pendingSyncState.pages.map((page) => (
                  <li
                    key={`${page.route}:${page.draftVersion}`}
                    data-pending-sync-route={page.route}
                    className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-3 text-sm"
                  >
                    <span className="min-w-0 flex-1 font-mono text-ink [overflow-wrap:anywhere]">{page.route}</span>
                    <span className="inline-flex shrink-0 items-center rounded-[var(--radius-pill)] border border-warn/35 bg-warn-soft px-2.5 py-1 text-xs font-medium tabular-nums text-warn">
                      {copy.pendingSync.draftVersionPrefix}
                      {page.draftVersion}
                    </span>
                  </li>
                ))}
              </ul>
            ) : pendingSyncState.nextCursor !== null ? (
              <p role="status" className="rounded-[var(--radius-control)] border border-line bg-surface-muted px-4 py-3 text-sm text-ink-muted">
                {copy.pendingSync.scanningWindowNotice}
              </p>
            ) : (
              <p
                data-pending-sync-empty=""
                role="status"
                className="rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft px-4 py-3 text-sm font-medium text-ok"
              >
                {copy.pendingSync.emptyTitle}
              </p>
            )}

            {pendingSyncState.nextCursor !== null ? (
              <div>
                <Button
                  type="button"
                  variant="outline"
                  data-action="pending-sync-more"
                  disabled={pendingSyncState.loadingMore}
                  className="min-h-11"
                  onClick={onLoadMorePendingSync}
                >
                  {pendingSyncState.loadingMore ? copy.pendingSync.checkingMoreAction : copy.pendingSync.checkMoreAction}
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}
      </section>
    </div>
  )
}

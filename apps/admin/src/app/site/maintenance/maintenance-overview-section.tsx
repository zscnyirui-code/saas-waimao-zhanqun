'use client'

import Link from 'next/link'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import type {
  BoundDomainSslStatus,
  BoundDomainStatus,
  MaintenanceFaultKind,
  SiteDomainsOverviewView,
  SiteReleasesOverviewView,
} from './maintenance-console-model'
import type zhCN from './messages.zh-CN.json'

export type MaintenanceCopy = typeof zhCN
export type OverviewCardPhase = 'loading' | 'ready' | 'error'

export interface MaintenanceOverviewSectionProps {
  readonly copy: MaintenanceCopy
  readonly releasesPhase: OverviewCardPhase
  readonly releasesData: SiteReleasesOverviewView | null
  readonly releasesFault: MaintenanceFaultKind | null
  readonly domainsPhase: OverviewCardPhase
  readonly domainsData: SiteDomainsOverviewView | null
  readonly domainsFault: MaintenanceFaultKind | null
  readonly onRefreshAll: () => void
  readonly onRetryReleases: () => void
  readonly onRetryDomains: () => void
}

function qaBadgeClass(qaStatus: string | null): string {
  if (qaStatus === 'PASSED') return 'bg-ok-soft text-ok'
  if (qaStatus === 'FAILED') return 'bg-danger-soft text-danger'
  if (qaStatus === 'PENDING' || qaStatus === 'WARNINGS') return 'bg-warn-soft text-warn'
  return 'bg-surface-muted text-ink-muted'
}

function qaBadgeLabel(qaStatus: string | null, copy: MaintenanceCopy): string {
  if (qaStatus === 'PASSED') return copy.overview.releasesCard.qaPassed
  if (qaStatus === 'FAILED') return copy.overview.releasesCard.qaFailed
  if (qaStatus === 'PENDING') return copy.overview.releasesCard.qaPending
  return copy.overview.releasesCard.qaUnknown
}

function domainStatusClass(status: BoundDomainStatus): string {
  if (status === 'ACTIVE') return 'bg-ok-soft text-ok'
  if (status === 'FAILED') return 'bg-danger-soft text-danger'
  return 'bg-warn-soft text-warn'
}

function sslStatusClass(sslStatus: BoundDomainSslStatus): string {
  if (sslStatus === 'ACTIVE') return 'bg-ok-soft text-ok'
  if (sslStatus === 'FAILED' || sslStatus === 'EXPIRED') return 'bg-danger-soft text-danger'
  if (sslStatus === 'ISSUING' || sslStatus === 'PENDING') return 'bg-info-soft text-info'
  return 'bg-surface-muted text-ink-muted'
}

export function MaintenanceOverviewSection({
  copy,
  releasesPhase,
  releasesData,
  releasesFault,
  domainsPhase,
  domainsData,
  domainsFault,
  onRefreshAll,
  onRetryReleases,
  onRetryDomains,
}: MaintenanceOverviewSectionProps) {
  const firstPartyActive = releasesData?.analyticsStat.firstPartyStatus === 'ACTIVE'

  return (
    <section
      data-maintenance-section="overview"
      aria-labelledby="maintenance-overview-heading"
      className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <h2 id="maintenance-overview-heading" className="type-h2 text-ink">
            {copy.overview.heading}
          </h2>
          <p className="type-body text-ink-muted">{copy.overview.description}</p>
        </div>
        <Button type="button" variant="outline" data-maintenance-action="refresh-overview" onClick={onRefreshAll} className="ui-press-outline min-h-11">
          {copy.overview.refreshAll}
        </Button>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        {/* 卡片 1：线上版本与发布健康度 */}
        <article
          data-maintenance-card="releases"
          data-card-state={releasesPhase}
          className="flex min-w-0 flex-col justify-between gap-4 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
        >
          <div className="space-y-3">
            <h3 className="text-base font-semibold text-ink">{copy.overview.releasesCard.title}</h3>

            {releasesPhase === 'loading' ? (
              <p role="status" className="text-sm text-ink-muted">
                {copy.overview.releasesCard.loading}
              </p>
            ) : releasesPhase === 'error' ? (
              <div role="alert" className="space-y-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3">
                <div className="flex items-start gap-2">
                  <Icon name="alertTriangle" size={16} className="mt-0.5 shrink-0 text-danger" />
                  <p className="text-sm text-danger">{copy.faults[releasesFault ?? 'unavailable']}</p>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  data-maintenance-action="retry-releases"
                  onClick={onRetryReleases}
                  className="ui-press-outline min-h-11"
                >
                  {copy.overview.releasesCard.retryAction}
                </Button>
              </div>
            ) : releasesData ? (
              <div className="space-y-3 text-sm">
                <div className="rounded-[var(--radius-control)] border border-line bg-surface p-3">
                  <p className="text-xs font-medium text-ink-muted">{copy.overview.releasesCard.liveLabel}</p>
                  {releasesData.liveRelease ? (
                    <div className="mt-1.5 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-lg font-semibold tabular-nums text-ink">{`v${releasesData.liveRelease.version}`}</span>
                        <span
                          className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${qaBadgeClass(releasesData.liveRelease.qaStatus)}`}
                        >
                          {qaBadgeLabel(releasesData.liveRelease.qaStatus, copy)}
                        </span>
                      </div>
                      {releasesData.liveRelease.publishedAtUtc ? (
                        <p className="text-xs tabular-nums text-ink-muted">
                          {copy.overview.releasesCard.publishedAtLabel}: {releasesData.liveRelease.publishedAtUtc}
                        </p>
                      ) : null}
                      {releasesData.liveRelease.rollbackOfVersion !== null ? (
                        <p className="text-xs font-medium text-info">
                          {`${copy.overview.releasesCard.rollbackOriginPrefix}${releasesData.liveRelease.rollbackOfVersion}`}
                        </p>
                      ) : null}
                    </div>
                  ) : (
                    <p className="mt-1 font-medium text-ink-muted">
                      {releasesData.hasSite ? copy.overview.releasesCard.noLiveRelease : copy.overview.releasesCard.noSiteProvisioned}
                    </p>
                  )}
                </div>

                <dl className="grid grid-cols-2 gap-2 text-xs">
                  <div className="rounded-[var(--radius-control)] border border-line bg-surface p-2.5">
                    <dt className="text-ink-muted">{copy.overview.releasesCard.pendingDraftLabel}</dt>
                    <dd className="mt-1 text-sm font-semibold tabular-nums text-ink">{releasesData.pendingDraftReleaseCount}</dd>
                  </div>
                  <div className="rounded-[var(--radius-control)] border border-line bg-surface p-2.5">
                    <dt className="text-ink-muted">{copy.overview.releasesCard.blockedOrFailedLabel}</dt>
                    <dd className={`mt-1 text-sm font-semibold tabular-nums ${releasesData.failedOrBlockedCount > 0 ? 'text-danger' : 'text-ink'}`}>
                      {releasesData.failedOrBlockedCount}
                    </dd>
                  </div>
                  <div className="rounded-[var(--radius-control)] border border-line bg-surface p-2.5">
                    <dt className="text-ink-muted">{copy.overview.releasesCard.totalReleasesLabel}</dt>
                    <dd className="mt-1 text-sm font-semibold tabular-nums text-ink">{releasesData.totalReleases}</dd>
                  </div>
                  <div className="rounded-[var(--radius-control)] border border-line bg-surface p-2.5">
                    <dt className="text-ink-muted">{copy.overview.releasesCard.configuredLocalesLabel}</dt>
                    <dd className="mt-1 text-sm font-semibold text-ink [overflow-wrap:anywhere]">
                      {releasesData.configuredLocales.length > 0 ? releasesData.configuredLocales.join(', ') : '-'}
                    </dd>
                  </div>
                </dl>
              </div>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/site/releases" className="min-h-11">
                {copy.links.openReleases}
              </Link>
            </Button>
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/editor" className="min-h-11">
                {copy.links.openEditor}
              </Link>
            </Button>
          </div>
        </article>

        {/* 卡片 2：绑定域名校验与 TLS 证书状态 */}
        <article
          data-maintenance-card="domains"
          data-card-state={domainsPhase}
          className="flex min-w-0 flex-col justify-between gap-4 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
        >
          <div className="space-y-3">
            <h3 className="text-base font-semibold text-ink">{copy.overview.domainsCard.title}</h3>

            {domainsPhase === 'loading' ? (
              <p role="status" className="text-sm text-ink-muted">
                {copy.overview.domainsCard.loading}
              </p>
            ) : domainsPhase === 'error' ? (
              <div role="alert" className="space-y-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3">
                <div className="flex items-start gap-2">
                  <Icon name="alertTriangle" size={16} className="mt-0.5 shrink-0 text-danger" />
                  <p className="text-sm text-danger">{copy.faults[domainsFault ?? 'unavailable']}</p>
                </div>
                <Button type="button" variant="outline" data-maintenance-action="retry-domains" onClick={onRetryDomains} className="ui-press-outline min-h-11">
                  {copy.overview.domainsCard.retryAction}
                </Button>
              </div>
            ) : domainsData ? (
              <div className="space-y-3 text-sm">
                <div className="rounded-[var(--radius-control)] border border-line bg-surface p-3">
                  <p className="text-xs font-medium text-ink-muted">{copy.overview.domainsCard.primaryDomainLabel}</p>
                  {domainsData.primaryDomain ? (
                    <div className="mt-1.5 space-y-1.5">
                      <p className="font-mono text-sm font-semibold text-ink [overflow-wrap:anywhere]">
                        <bdi translate="no">{domainsData.primaryDomain.hostname}</bdi>
                      </p>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${domainStatusClass(domainsData.primaryDomain.status)}`}
                        >
                          {copy.overview.domainsCard.domainStatus[domainsData.primaryDomain.status]}
                        </span>
                        <span
                          className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${sslStatusClass(domainsData.primaryDomain.sslStatus)}`}
                        >
                          {copy.overview.domainsCard.sslStatus[domainsData.primaryDomain.sslStatus ?? 'NONE']}
                        </span>
                      </div>
                      {domainsData.primaryDomain.cnameTarget ? (
                        <p className="text-xs text-ink-muted [overflow-wrap:anywhere]">
                          {copy.overview.domainsCard.cnameTargetLabel}:{' '}
                          <span className="font-mono text-ink">
                            <bdi translate="no">{domainsData.primaryDomain.cnameTarget}</bdi>
                          </span>
                        </p>
                      ) : null}
                    </div>
                  ) : (
                    <p className="mt-1 font-medium text-ink-muted">{copy.overview.domainsCard.noBoundDomains}</p>
                  )}
                </div>

                <dl className="grid grid-cols-2 gap-2 text-xs">
                  <div className="rounded-[var(--radius-control)] border border-line bg-surface p-2.5">
                    <dt className="text-ink-muted">{copy.overview.domainsCard.boundCountLabel}</dt>
                    <dd className="mt-1 text-sm font-semibold tabular-nums text-ink">{domainsData.boundCount}</dd>
                  </div>
                  <div className="rounded-[var(--radius-control)] border border-line bg-surface p-2.5">
                    <dt className="text-ink-muted">{copy.overview.domainsCard.activeCountLabel}</dt>
                    <dd className="mt-1 text-sm font-semibold tabular-nums text-ink">{domainsData.activeCount}</dd>
                  </div>
                  <div className="rounded-[var(--radius-control)] border border-line bg-surface p-2.5">
                    <dt className="text-ink-muted">{copy.overview.domainsCard.tlsActiveCountLabel}</dt>
                    <dd className="mt-1 text-sm font-semibold tabular-nums text-ink">{domainsData.tlsActiveCount}</dd>
                  </div>
                  <div className="rounded-[var(--radius-control)] border border-line bg-surface p-2.5">
                    <dt className="text-ink-muted">{copy.overview.domainsCard.recentChecksLabel}</dt>
                    <dd className="mt-1 text-sm font-semibold tabular-nums text-ink">{domainsData.recentCheckCount}</dd>
                  </div>
                </dl>
              </div>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/site/domains" className="min-h-11">
                {copy.links.openDomains}
              </Link>
            </Button>
          </div>
        </article>

        {/* 卡片 3：只读站点统计与同意横幅联动状态（stat） */}
        <article
          data-maintenance-card="analytics-stat"
          className="flex min-w-0 flex-col justify-between gap-4 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
        >
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-base font-semibold text-ink">{copy.overview.analyticsCard.title}</h3>
              <span className="inline-flex items-center rounded-full bg-surface-muted px-2.5 py-0.5 text-xs font-medium text-ink-muted">
                {copy.overview.analyticsCard.readonlyBadge}
              </span>
            </div>
            <p className="text-xs leading-relaxed text-ink-muted">{copy.overview.analyticsCard.description}</p>

            <dl className="space-y-2 text-xs">
              <div className="rounded-[var(--radius-control)] border border-line bg-surface p-3">
                <dt className="font-medium text-ink-muted">{copy.overview.analyticsCard.firstPartyLabel}</dt>
                <dd className="mt-1">
                  <span
                    className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${firstPartyActive ? 'bg-ok-soft text-ok' : 'bg-surface-muted text-ink-muted'}`}
                  >
                    {firstPartyActive ? copy.overview.analyticsCard.firstPartyActive : copy.overview.analyticsCard.firstPartyAwaiting}
                  </span>
                </dd>
              </div>
              <div className="rounded-[var(--radius-control)] border border-line bg-surface p-3">
                <dt className="font-medium text-ink-muted">{copy.overview.analyticsCard.thirdPartyLabel}</dt>
                <dd className="mt-1 text-ink">{copy.overview.analyticsCard.thirdPartyNotConfigured}</dd>
              </div>
              <div className="rounded-[var(--radius-control)] border border-line bg-surface p-3">
                <dt className="font-medium text-ink-muted">{copy.overview.analyticsCard.consentBannerLabel}</dt>
                <dd className="mt-1 text-ink">{copy.overview.analyticsCard.consentBannerStandby}</dd>
              </div>
            </dl>
          </div>

          <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/analytics" className="min-h-11">
                {copy.links.openAnalytics}
              </Link>
            </Button>
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/seo" className="min-h-11">
                {copy.links.openSeo}
              </Link>
            </Button>
          </div>
        </article>
      </div>
    </section>
  )
}

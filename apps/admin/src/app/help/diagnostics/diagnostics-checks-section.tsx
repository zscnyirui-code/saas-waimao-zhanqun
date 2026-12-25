'use client'

import Link from 'next/link'
import { type FormEvent, type RefObject, useId } from 'react'
import { Icon, type IconName } from '@/components/icons'
import { Button } from '@/components/ui/button'
import type zhCN from './messages.zh-CN.json'
import type {
  DiagnosticCheckId,
  DiagnosticStatus,
  DomainsCheckEvaluation,
  ExternalProbesCheckEvaluation,
  HealthCheckEvaluation,
  ReleasesCheckEvaluation,
} from './self-diagnostics-model'

export type SelfDiagnosticsCopy = typeof zhCN

export type LiveCheckCardState<TEval> = { readonly phase: 'loading'; readonly eval: TEval } | { readonly phase: 'ready'; readonly eval: TEval }

export interface DiagnosticsChecksSectionProps {
  readonly copy: SelfDiagnosticsCopy
  readonly hostnameInput: string
  readonly hostnameInvalid: boolean
  readonly hostnameInputRef: RefObject<HTMLInputElement | null>
  readonly checkedAtUtc: string | null
  readonly isAnyRunning: boolean
  readonly healthState: LiveCheckCardState<HealthCheckEvaluation>
  readonly domainsState: LiveCheckCardState<DomainsCheckEvaluation>
  readonly releasesState: LiveCheckCardState<ReleasesCheckEvaluation>
  readonly externalEval: ExternalProbesCheckEvaluation
  readonly onHostnameInputChange: (next: string) => void
  readonly onRunAllChecks: () => void
  readonly onRetrySingleCheck: (checkId: Exclude<DiagnosticCheckId, 'EXTERNAL_PROBES'>) => void
}

function resolveStatusVisual(status: DiagnosticStatus | 'LOADING'): {
  readonly badgeClass: string
  readonly icon: IconName
} {
  switch (status) {
    case 'PASS':
      return { badgeClass: 'bg-ok-soft text-ok', icon: 'check' }
    case 'WARN':
      return { badgeClass: 'bg-warn-soft text-warn', icon: 'alertTriangle' }
    case 'FAIL':
      return { badgeClass: 'bg-danger-soft text-danger', icon: 'x' }
    case 'LOADING':
      return { badgeClass: 'bg-info-soft text-info', icon: 'clock' }
    case 'UNAVAILABLE':
      return { badgeClass: 'bg-surface-muted text-ink-muted', icon: 'clock' }
  }
}

function resolveStatusLabel(status: DiagnosticStatus | 'LOADING', copy: SelfDiagnosticsCopy): string {
  switch (status) {
    case 'PASS':
      return copy.statuses.okState
    case 'WARN':
      return copy.statuses.warnState
    case 'FAIL':
      return copy.statuses.failState
    case 'LOADING':
      return copy.statuses.loadingState
    case 'UNAVAILABLE':
      return copy.statuses.unavailableState
  }
}

function StatusBadge({ status, label }: { readonly status: DiagnosticStatus | 'LOADING'; readonly label: string }) {
  const visual = resolveStatusVisual(status)
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${visual.badgeClass}`}>
      <Icon name={visual.icon} size={14} />
      <span>{label}</span>
    </span>
  )
}

export function DiagnosticsChecksSection({
  copy,
  hostnameInput,
  hostnameInvalid,
  hostnameInputRef,
  checkedAtUtc,
  isAnyRunning,
  healthState,
  domainsState,
  releasesState,
  externalEval,
  onHostnameInputChange,
  onRunAllChecks,
  onRetrySingleCheck,
}: DiagnosticsChecksSectionProps) {
  const baseId = useId()
  const hostnameId = `${baseId}-target-hostname`
  const hostnameHintId = `${baseId}-target-hostname-hint`
  const hostnameErrorId = `${baseId}-target-hostname-error`

  const allStatuses: readonly DiagnosticStatus[] = [healthState.eval.status, domainsState.eval.status, releasesState.eval.status, externalEval.status]
  const passCount = allStatuses.filter((s) => s === 'PASS').length
  const warnCount = allStatuses.filter((s) => s === 'WARN').length
  const failCount = allStatuses.filter((s) => s === 'FAIL').length
  const unavailableCount = allStatuses.filter((s) => s === 'UNAVAILABLE').length

  const handleFilterSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    onRunAllChecks()
  }

  const healthBadgeStatus: DiagnosticStatus | 'LOADING' = healthState.phase === 'loading' ? 'LOADING' : healthState.eval.status
  const domainsBadgeStatus: DiagnosticStatus | 'LOADING' = domainsState.phase === 'loading' ? 'LOADING' : domainsState.eval.status
  const releasesBadgeStatus: DiagnosticStatus | 'LOADING' = releasesState.phase === 'loading' ? 'LOADING' : releasesState.eval.status

  const dbMetricText =
    healthState.eval.dbState === 'ok'
      ? copy.checks.API_HEALTH.metrics.dbOk
      : healthState.eval.dbState === 'down'
        ? copy.checks.API_HEALTH.metrics.dbDown
        : healthState.eval.dbState === 'degraded'
          ? copy.checks.API_HEALTH.metrics.dbDegraded
          : copy.checks.API_HEALTH.metrics.dbUnknown

  const healthSteps =
    healthState.eval.status === 'FAIL' || healthState.eval.status === 'UNAVAILABLE'
      ? copy.checks.API_HEALTH.steps.fail
      : healthState.eval.status === 'WARN'
        ? copy.checks.API_HEALTH.steps.warn
        : []

  const domainSteps =
    domainsState.eval.status === 'FAIL'
      ? copy.checks.DOMAIN_TLS.steps.fail
      : domainsState.eval.status === 'WARN'
        ? copy.checks.DOMAIN_TLS.steps.warn
        : domainsState.eval.status === 'UNAVAILABLE'
          ? copy.checks.DOMAIN_TLS.steps.unavailable
          : []

  const releaseSteps =
    releasesState.eval.status === 'FAIL'
      ? copy.checks.SITE_RELEASE.steps.fail
      : releasesState.eval.status === 'WARN'
        ? copy.checks.SITE_RELEASE.steps.warn
        : releasesState.eval.status === 'UNAVAILABLE'
          ? copy.checks.SITE_RELEASE.steps.unavailable
          : []

  return (
    <section
      data-diagnostics-section="runner"
      aria-labelledby={`${baseId}-runner-heading`}
      className="space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 grow basis-64 space-y-1">
          <h2 id={`${baseId}-runner-heading`} className="type-h2 text-ink">
            {copy.runner.heading}
          </h2>
          <p className="type-body text-ink-muted">{copy.runner.description}</p>
        </div>
        <p className="text-xs tabular-nums text-ink-muted">{checkedAtUtc ? `${copy.runner.checkedAtLabel}: ${checkedAtUtc}` : copy.runner.notCheckedYet}</p>
      </div>

      <form
        aria-labelledby={`${baseId}-runner-heading`}
        onSubmit={handleFilterSubmit}
        className="rounded-[var(--radius-control)] border border-line bg-canvas p-4"
      >
        <div className="flex flex-col gap-3 md:flex-row md:items-end">
          <div className="min-w-0 flex-1 space-y-1.5">
            <label htmlFor={hostnameId} className="block text-sm font-medium text-ink">
              {copy.runner.hostnameLabel}
            </label>
            <p id={hostnameHintId} className="text-xs text-ink-muted">
              {copy.runner.hostnameHint}
            </p>
            <input
              ref={hostnameInputRef}
              id={hostnameId}
              name="hostname"
              type="text"
              data-diagnostics-input="hostname"
              value={hostnameInput}
              onChange={(event) => onHostnameInputChange(event.target.value)}
              placeholder={copy.runner.hostnamePlaceholder}
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              aria-invalid={hostnameInvalid ? 'true' : undefined}
              aria-describedby={hostnameInvalid ? `${hostnameHintId} ${hostnameErrorId}` : hostnameHintId}
              className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
            />
          </div>
          <Button
            type="submit"
            data-diagnostics-action="run-all"
            disabled={isAnyRunning}
            aria-busy={isAnyRunning}
            className="ui-press-primary min-h-11 shrink-0"
          >
            {isAnyRunning ? copy.runner.runningAction : checkedAtUtc ? copy.runner.rerunAction : copy.runner.runAction}
          </Button>
        </div>
        {hostnameInvalid ? (
          <p id={hostnameErrorId} role="alert" className="mt-2 flex items-center gap-1.5 text-sm font-medium text-danger">
            <Icon name="alertTriangle" size={16} className="shrink-0" />
            <span>{copy.runner.hostnameInvalid}</span>
          </p>
        ) : null}
      </form>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-3">
          <p className="text-xs font-medium text-ink-muted">{copy.summaryBar.passCount}</p>
          <p className="mt-1 text-xl font-semibold tabular-nums text-ok">{passCount}</p>
        </div>
        <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-3">
          <p className="text-xs font-medium text-ink-muted">{copy.summaryBar.warnCount}</p>
          <p className="mt-1 text-xl font-semibold tabular-nums text-warn">{warnCount}</p>
        </div>
        <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-3">
          <p className="text-xs font-medium text-ink-muted">{copy.summaryBar.failCount}</p>
          <p className="mt-1 text-xl font-semibold tabular-nums text-danger">{failCount}</p>
        </div>
        <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-3">
          <p className="text-xs font-medium text-ink-muted">{copy.summaryBar.unavailableCount}</p>
          <p className="mt-1 text-xl font-semibold tabular-nums text-ink-muted">{unavailableCount}</p>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* 1. API & Database Health */}
        <article
          data-diagnostics-check="API_HEALTH"
          data-check-status={healthBadgeStatus}
          className="flex min-w-0 flex-col justify-between gap-4 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
        >
          <div className="space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <h3 className="text-base font-semibold text-ink">{copy.checks.API_HEALTH.title}</h3>
              <StatusBadge status={healthBadgeStatus} label={resolveStatusLabel(healthBadgeStatus, copy)} />
            </div>

            <p className="text-sm text-ink-muted">{copy.checks.API_HEALTH.reasons[healthState.eval.reasonCode]}</p>

            <dl className="grid grid-cols-2 gap-2 rounded-[var(--radius-control)] border border-line bg-surface p-3 text-xs">
              <div>
                <dt className="text-ink-muted">{copy.checks.API_HEALTH.metrics.dbLabel}</dt>
                <dd className="mt-0.5 font-medium text-ink">{dbMetricText}</dd>
              </div>
              <div>
                <dt className="text-ink-muted">{copy.checks.API_HEALTH.metrics.profileLabel}</dt>
                <dd className="mt-0.5 font-mono font-medium text-ink">{healthState.eval.profile ?? '—'}</dd>
              </div>
            </dl>

            {healthSteps.length > 0 ? (
              <ol className="list-inside list-decimal space-y-1 text-xs text-ink-muted">
                {healthSteps.map((step) => (
                  <li key={step}>{step}</li>
                ))}
              </ol>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" className="min-h-11">
              <Link href={healthState.eval.fixHref} data-diagnostics-fix-link="API_HEALTH" className="min-h-11">
                {copy.checks.API_HEALTH.fixCta}
              </Link>
            </Button>
            {healthState.eval.status === 'FAIL' || healthState.eval.status === 'UNAVAILABLE' ? (
              <Button
                type="button"
                variant="outline"
                data-diagnostics-retry="API_HEALTH"
                disabled={healthState.phase === 'loading'}
                onClick={() => onRetrySingleCheck('API_HEALTH')}
                className="ui-press-outline min-h-11"
              >
                {copy.runner.retryItemAction}
              </Button>
            ) : null}
          </div>
        </article>

        {/* 2. Custom Domain DNS & TLS */}
        <article
          data-diagnostics-check="DOMAIN_TLS"
          data-check-status={domainsBadgeStatus}
          className="flex min-w-0 flex-col justify-between gap-4 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
        >
          <div className="space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <h3 className="text-base font-semibold text-ink">{copy.checks.DOMAIN_TLS.title}</h3>
              <StatusBadge status={domainsBadgeStatus} label={resolveStatusLabel(domainsBadgeStatus, copy)} />
            </div>

            <p className="text-sm text-ink-muted">{copy.checks.DOMAIN_TLS.reasons[domainsState.eval.reasonCode]}</p>

            <dl className="grid grid-cols-2 gap-2 rounded-[var(--radius-control)] border border-line bg-surface p-3 text-xs">
              <div>
                <dt className="text-ink-muted">{copy.checks.DOMAIN_TLS.metrics.boundCountLabel}</dt>
                <dd className="mt-0.5 font-semibold tabular-nums text-ink">{domainsState.eval.boundCount}</dd>
              </div>
              <div>
                <dt className="text-ink-muted">{copy.checks.DOMAIN_TLS.metrics.activeTlsCountLabel}</dt>
                <dd className="mt-0.5 font-semibold tabular-nums text-ink">{domainsState.eval.activeTlsCount}</dd>
              </div>
              <div className="col-span-2 min-w-0">
                <dt className="text-ink-muted">{copy.checks.DOMAIN_TLS.metrics.primaryDomainLabel}</dt>
                <dd className="mt-0.5 font-mono font-medium text-ink [overflow-wrap:anywhere]">
                  {domainsState.eval.primaryHostname ?? copy.checks.DOMAIN_TLS.metrics.noPrimaryDomain}
                </dd>
              </div>
              {domainsState.eval.failureReason ? (
                <div className="col-span-2 min-w-0">
                  <dt className="text-danger">{copy.checks.DOMAIN_TLS.metrics.failureReasonLabel}</dt>
                  <dd className="mt-0.5 font-medium text-danger">{copy.checks.DOMAIN_TLS.failureReasons[domainsState.eval.failureReason]}</dd>
                </div>
              ) : null}
            </dl>

            {domainsState.eval.externalDnsProbeNotice ? (
              <p className="rounded-[var(--radius-control)] border border-line bg-surface-muted p-2.5 text-xs text-ink-muted">
                {copy.checks.DOMAIN_TLS.externalNotice}
              </p>
            ) : null}

            {domainSteps.length > 0 ? (
              <ol className="list-inside list-decimal space-y-1 text-xs text-ink-muted">
                {domainSteps.map((step) => (
                  <li key={step}>{step}</li>
                ))}
              </ol>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" className="min-h-11">
              <Link href={domainsState.eval.fixHref} data-diagnostics-fix-link="DOMAIN_TLS" className="min-h-11">
                {copy.checks.DOMAIN_TLS.fixCta}
              </Link>
            </Button>
            {domainsState.eval.status === 'FAIL' || domainsState.eval.status === 'UNAVAILABLE' ? (
              <Button
                type="button"
                variant="outline"
                data-diagnostics-retry="DOMAIN_TLS"
                disabled={domainsState.phase === 'loading'}
                onClick={() => onRetrySingleCheck('DOMAIN_TLS')}
                className="ui-press-outline min-h-11"
              >
                {copy.runner.retryItemAction}
              </Button>
            ) : null}
          </div>
        </article>

        {/* 3. Site Release & Preflight QA */}
        <article
          data-diagnostics-check="SITE_RELEASE"
          data-check-status={releasesBadgeStatus}
          className="flex min-w-0 flex-col justify-between gap-4 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
        >
          <div className="space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <h3 className="text-base font-semibold text-ink">{copy.checks.SITE_RELEASE.title}</h3>
              <StatusBadge status={releasesBadgeStatus} label={resolveStatusLabel(releasesBadgeStatus, copy)} />
            </div>

            <p className="text-sm text-ink-muted">{copy.checks.SITE_RELEASE.reasons[releasesState.eval.reasonCode]}</p>

            <dl className="grid grid-cols-2 gap-2 rounded-[var(--radius-control)] border border-line bg-surface p-3 text-xs">
              <div>
                <dt className="text-ink-muted">{copy.checks.SITE_RELEASE.metrics.liveVersionLabel}</dt>
                <dd className="mt-0.5 font-semibold tabular-nums text-ink">
                  {releasesState.eval.liveVersion !== null ? `v${releasesState.eval.liveVersion}` : copy.checks.SITE_RELEASE.metrics.noLiveVersion}
                </dd>
              </div>
              <div>
                <dt className="text-ink-muted">{copy.checks.SITE_RELEASE.metrics.pendingDraftsLabel}</dt>
                <dd className="mt-0.5 font-semibold tabular-nums text-ink">{releasesState.eval.pendingDraftCount}</dd>
              </div>
              <div>
                <dt className="text-ink-muted">{copy.checks.SITE_RELEASE.metrics.blockingCountLabel}</dt>
                <dd className="mt-0.5 font-semibold tabular-nums text-ink">{releasesState.eval.blockingCount}</dd>
              </div>
              <div>
                <dt className="text-ink-muted">{copy.checks.SITE_RELEASE.metrics.warningCountLabel}</dt>
                <dd className="mt-0.5 font-semibold tabular-nums text-ink">{releasesState.eval.warningCount}</dd>
              </div>
            </dl>

            {releaseSteps.length > 0 ? (
              <ol className="list-inside list-decimal space-y-1 text-xs text-ink-muted">
                {releaseSteps.map((step) => (
                  <li key={step}>{step}</li>
                ))}
              </ol>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" className="min-h-11">
              <Link href={releasesState.eval.fixHref} data-diagnostics-fix-link="SITE_RELEASE" className="min-h-11">
                {copy.checks.SITE_RELEASE.fixCta}
              </Link>
            </Button>
            {releasesState.eval.status === 'FAIL' || releasesState.eval.status === 'UNAVAILABLE' ? (
              <Button
                type="button"
                variant="outline"
                data-diagnostics-retry="SITE_RELEASE"
                disabled={releasesState.phase === 'loading'}
                onClick={() => onRetrySingleCheck('SITE_RELEASE')}
                className="ui-press-outline min-h-11"
              >
                {copy.runner.retryItemAction}
              </Button>
            ) : null}
          </div>
        </article>

        {/* 4. External PSP & Social Channel Probes */}
        <article
          data-diagnostics-check="EXTERNAL_PROBES"
          data-check-status={externalEval.status}
          className="flex min-w-0 flex-col justify-between gap-4 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
        >
          <div className="space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <h3 className="text-base font-semibold text-ink">{copy.checks.EXTERNAL_PROBES.title}</h3>
              <StatusBadge status={externalEval.status} label={resolveStatusLabel(externalEval.status, copy)} />
            </div>

            <p className="text-sm text-ink-muted">{copy.checks.EXTERNAL_PROBES.reasons.external_psp_dns_unconnected}</p>

            <p className="rounded-[var(--radius-control)] border border-line bg-surface-muted p-2.5 text-xs text-ink-muted">
              {copy.checks.EXTERNAL_PROBES.externalNotice}
            </p>

            <ol className="list-inside list-decimal space-y-1 text-xs text-ink-muted">
              {copy.checks.EXTERNAL_PROBES.steps.unavailable.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ol>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" className="min-h-11">
              <Link href={externalEval.fixHref} data-diagnostics-fix-link="EXTERNAL_PROBES" className="min-h-11">
                {copy.checks.EXTERNAL_PROBES.fixCta}
              </Link>
            </Button>
          </div>
        </article>
      </div>
    </section>
  )
}

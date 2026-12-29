'use client'

import { Icon } from '@/components/icons'
import { ReaderTime } from '@/components/local-time'
import { Button } from '@/components/ui/button'
import type zhMessages from './messages.zh-CN.json'
import { MODEL_TASK_KEYS, type NormalizedDomesticConsent } from './model-routing-overview-model'

export type ModelRoutingMessages = typeof zhMessages

export interface DomesticConsentGateCardProps {
  readonly consent: NormalizedDomesticConsent
  readonly copy: ModelRoutingMessages
  readonly liveGatewayConnected: boolean
}

function stateBadgeTone(state: NormalizedDomesticConsent['state']): string {
  switch (state) {
    case 'SIGNED_CURRENT':
      return 'bg-ok-soft text-ok border-ok/30'
    case 'OUTDATED_VERSION':
      return 'bg-warn-soft text-warn border-warn/30'
    case 'REVOKED':
      return 'bg-danger-soft text-danger border-danger/30'
    default:
      return 'bg-surface-muted text-ink-muted border-line'
  }
}

export function DomesticConsentGateCard({ consent, copy, liveGatewayConnected }: DomesticConsentGateCardProps) {
  const cg = copy.consentGate
  const stateCopy = cg.states[consent.state]
  const signDisabled = !consent.legalTemplateReady || !liveGatewayConnected || !consent.isOwner || consent.state === 'SIGNED_CURRENT'
  const affectedTaskNames = MODEL_TASK_KEYS.map((key) => copy.taskMatrix.tasks[key].name).join(' · ')

  return (
    <section
      id="domestic-consent-gate"
      data-testid="domestic-consent-gate"
      data-consent-state={consent.state}
      aria-labelledby="domestic-consent-gate-heading"
      className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
          <div className="flex flex-wrap items-center gap-2">
            <h2 id="domestic-consent-gate-heading" className="type-h2 text-ink">
              {cg.sectionTitle}
            </h2>
            <span className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${stateBadgeTone(consent.state)}`}>
              {stateCopy.badge}
            </span>
          </div>
          <p className="type-body text-ink-muted">{cg.sectionSubtitle}</p>
        </div>

        <Button
          type="button"
          variant="outline"
          data-consent-action="sign"
          disabled={signDisabled}
          aria-disabled={signDisabled ? 'true' : 'false'}
          className="min-h-11"
        >
          {!consent.legalTemplateReady ? cg.signCtaDisabled : cg.signCtaReadonly}
        </Button>
      </div>

      <div className="rounded-[var(--radius-control)] border border-line bg-surface-muted p-4 [overflow-wrap:anywhere]">
        <p className="type-body-strong text-ink">{stateCopy.summary}</p>
        {consent.state === 'OUTDATED_VERSION' && consent.signedVersion ? (
          <p className="mt-1.5 type-body text-warn">
            {cg.upgradePromptPrefix}
            <span className="font-mono font-semibold">{consent.signedVersion}</span>
            {cg.upgradePromptMiddle}
            <span className="font-mono font-semibold">{consent.requiredVersion}</span>
            {cg.upgradePromptSuffix}
          </p>
        ) : null}
      </div>

      <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-surface p-3 [overflow-wrap:anywhere]">
          <dt className="type-caption text-ink-subtle">{cg.versionLabel}</dt>
          <dd className="mt-1 font-mono text-sm font-semibold text-ink">{consent.requiredVersion}</dd>
        </div>

        <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-surface p-3 [overflow-wrap:anywhere]">
          <dt className="type-caption text-ink-subtle">{cg.scopeLabel}</dt>
          <dd className="mt-1 type-body text-ink">{cg.scopeValue}</dd>
        </div>

        {consent.signedVersion ? (
          <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-surface p-3 [overflow-wrap:anywhere]">
            <dt className="type-caption text-ink-subtle">{cg.signedVersionLabel}</dt>
            <dd className="mt-1 font-mono text-sm text-ink">{consent.signedVersion}</dd>
          </div>
        ) : null}

        {consent.signerDisplay ? (
          <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-surface p-3 [overflow-wrap:anywhere]">
            <dt className="type-caption text-ink-subtle">{cg.signerLabel}</dt>
            <dd className="mt-1 type-body text-ink">{consent.signerDisplay}</dd>
          </div>
        ) : null}

        {consent.signedAtDisplay ? (
          <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-surface p-3 [overflow-wrap:anywhere]">
            <dt className="type-caption text-ink-subtle">{cg.signedAtLabel}</dt>
            <dd className="mt-1 font-mono text-sm text-ink">
              <ReaderTime value={consent.signedAtDisplay} />
            </dd>
          </div>
        ) : null}

        {consent.revokedByDisplay ? (
          <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-surface p-3 [overflow-wrap:anywhere]">
            <dt className="type-caption text-ink-subtle">{cg.revokedByLabel}</dt>
            <dd className="mt-1 type-body text-ink">{consent.revokedByDisplay}</dd>
          </div>
        ) : null}

        {consent.state === 'SIGNED_CURRENT' && consent.coveredProviders.length > 0 ? (
          <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-surface p-3 [overflow-wrap:anywhere]">
            <dt className="type-caption text-ink-subtle">{cg.coveredProvidersLabel}</dt>
            <dd className="mt-1 font-mono text-sm text-ink">{consent.coveredProviders.join(', ')}</dd>
          </div>
        ) : null}

        {consent.state === 'REVOKED' ? (
          <div className="min-w-0 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3 sm:col-span-2 [overflow-wrap:anywhere]">
            <dt className="type-caption font-medium text-danger">
              {cg.affectedTasksLabel}
              <ReaderTime value={consent.revokedAtDisplay ? ` (${cg.revokedAtLabel}: ${consent.revokedAtDisplay})` : ''} />
            </dt>
            <dd data-testid="consent-affected-tasks" className="mt-1 type-body text-ink">
              {affectedTaskNames}
            </dd>
          </div>
        ) : null}
      </dl>

      {!consent.legalTemplateReady ? (
        <div
          role="note"
          data-testid="consent-legal-pending-notice"
          className="flex items-start gap-3 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-3.5"
        >
          <span aria-hidden="true" className="mt-0.5 shrink-0 text-warn">
            <Icon name="clock" size={18} />
          </span>
          <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
            <p className="type-body-strong text-warn">{cg.legalPendingTitle}</p>
            <p className="type-body text-ink">{cg.legalPendingDesc}</p>
          </div>
        </div>
      ) : null}

      <p className="type-caption text-ink-subtle [overflow-wrap:anywhere]">{cg.ownerOnlyHint}</p>
    </section>
  )
}

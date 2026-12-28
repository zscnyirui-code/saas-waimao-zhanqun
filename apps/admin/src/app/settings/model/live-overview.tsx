// /settings/model with a database: what each task uses now and the workspace's real consent record.
import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { Button } from '@/components/ui/button'
import type { ModelRoutingView } from '@/server/model-routing-pg'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { type DomesticConsentViewInput, normalizeDomesticConsent } from './model-routing-overview-model'

export function LiveModelOverview({
  locale,
  view,
  consent: input,
}: {
  readonly locale: EnabledAdminLocale
  readonly view: ModelRoutingView & { readonly platformConfigured: boolean }
  readonly consent: DomesticConsentViewInput
}) {
  const copy = locale === 'en' ? enMessages : zhMessages
  const { live, consentGate, taskMatrix } = copy
  const consent = normalizeDomesticConsent(input)
  const facts = [
    [consentGate.signedVersionLabel, consent.signedVersion],
    [consentGate.signerLabel, consent.signerDisplay],
    [consentGate.signedAtLabel, consent.signedAtDisplay],
    [consentGate.revokedByLabel, consent.revokedByDisplay],
    [consentGate.revokedAtLabel, consent.revokedAtDisplay],
  ].filter((fact): fact is [string, string] => Boolean(fact[1]))
  const card = 'min-w-0 space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-4 [overflow-wrap:anywhere]'

  return (
    <div className="min-w-0 space-y-6">
      {view.platformConfigured ? null : (
        <p role="note" className="type-body rounded-[var(--radius-card)] border border-warn/30 bg-warn-soft p-4 text-ink">
          {live.noKey}
        </p>
      )}
      <section aria-labelledby="overview-consent" data-consent-state={consent.state} className={card}>
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="overview-consent" className="type-h2 text-ink">
            {consentGate.sectionTitle}
          </h2>
          <span className="rounded-full border border-line bg-surface-muted px-2.5 py-0.5 text-xs font-medium text-ink">
            {consentGate.states[consent.state].badge}
          </span>
        </div>
        <p className="type-body text-ink-muted">{consentGate.sectionSubtitle}</p>
        {facts.length > 0 ? (
          <dl className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {facts.map(([label, value]) => (
              <div key={label} className="min-w-0">
                <dt className="type-caption text-ink-muted">{label}</dt>
                <dd className="type-body text-ink">{value}</dd>
              </div>
            ))}
          </dl>
        ) : null}
        <Button asChild variant="outline" className="ui-press-outline min-h-11">
          <Link href="/settings/model/consent" data-action-link="true">
            {live.openConsent}
          </Link>
        </Button>
      </section>
      <section aria-labelledby="overview-tasks" className={card}>
        <h2 id="overview-tasks" className="type-h2 text-ink">
          {live.tasksTitle}
        </h2>
        <ul className="divide-y divide-line">
          {view.tasks.map((route) => (
            <li key={route.task} data-task-key={route.task} className="space-y-1 py-3">
              <p className="type-body-strong text-ink">{taskMatrix.tasks[route.task].name}</p>
              <p data-current className="type-body text-ink">
                {route.primary ? `${live.sources[route.source === 'choice' ? 'choice' : 'standard']}: ${route.primary.label}` : live.sources.none}
                {route.fallback ? `; ${live.backup}: ${route.fallback.label}` : ''}
              </p>
              {route.primary && !route.options.some((o) => o.key === route.primary?.key) ? (
                <p className="type-caption text-danger">{live.notCallable}</p>
              ) : null}
              <p className="type-caption text-ink-muted">
                {route.task === 'assistant'
                  ? live.usedByEditor
                  : route.task === 'reply'
                    ? live.usedByReply
                    : route.task === 'site'
                      ? live.usedByProducts
                      : live.notYetUsed}
              </p>
            </li>
          ))}
        </ul>
        <Button asChild className="min-h-11">
          <Link href="/settings/model/routing" data-action-link="true">
            {live.openRouting}
          </Link>
        </Button>
      </section>
    </div>
  )
}

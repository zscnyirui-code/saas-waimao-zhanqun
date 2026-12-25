import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { getLocale, getTranslations } from 'next-intl/server'
import { LanguageSwitcher } from '@/components/language-switcher'
import { getWwwCopy, WwwShell } from '@/components/www-shell'
import { getStatusIncidentById, getStatusIncidentsSectionCopy, STATIC_STATUS_INCIDENT_IDS } from '@/lib/status-incidents'

import { resolveWwwAdminUrl } from '@/server/admin-url'

const ADMIN_URL = resolveWwwAdminUrl()

export const dynamicParams = false

export function generateStaticParams(): Array<{ id: string }> {
  return STATIC_STATUS_INCIDENT_IDS.map((id) => ({ id }))
}

function formatUtcTimestamp(iso: string): string {
  return `${iso.slice(0, 16).replace('T', ' ')} UTC`
}

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const [locale, { id }] = await Promise.all([getLocale(), params])
  const statusCopy = getWwwCopy(locale).pages.status
  const incident = getStatusIncidentById(id, locale)
  if (!incident) notFound()
  return {
    title: `${incident.title} · ${statusCopy.title}`,
    description: incident.summary,
  }
}

export default async function StatusIncidentDetailRoute({ params }: { params: Promise<{ id: string }> }) {
  const [locale, t, { id }] = await Promise.all([getLocale(), getTranslations(), params])
  const incident = getStatusIncidentById(id, locale)
  if (!incident) notFound()

  const sectionCopy = getStatusIncidentsSectionCopy(locale)

  return (
    <WwwShell locale={locale} activePath="/status" adminUrl={ADMIN_URL} skipToContentLabel={t('common.skipToContent')} languageSwitcher={<LanguageSwitcher />}>
      <section className="border-b border-line bg-surface px-4 py-10 md:px-8 md:py-14">
        <div className="mx-auto max-w-4xl space-y-4">
          <div>
            <a
              href="/status"
              className="ui-interactive inline-flex min-h-11 items-center gap-1.5 rounded-[var(--radius-control)] border border-line-strong bg-canvas px-3.5 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              <span aria-hidden="true">←</span>
              <span>{sectionCopy.backToStatus}</span>
            </a>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <p className="text-xs font-medium text-brand-strong">{sectionCopy.detailEyebrow}</p>
            <span className="inline-flex rounded-[var(--radius-pill)] bg-info-soft px-3 py-0.5 text-xs font-medium text-info">{incident.categoryLabel}</span>
            <span className="inline-flex rounded-[var(--radius-pill)] bg-warn-soft px-3 py-0.5 text-xs font-medium text-warn">{incident.statusLabel}</span>
          </div>

          <h1 className="max-w-3xl text-balance text-2xl font-bold leading-[1.3] text-ink md:text-4xl">{incident.title}</h1>
          <p className="max-w-3xl text-pretty text-sm leading-6 text-ink-muted md:text-base">{incident.summary}</p>
          <p className="text-xs text-ink-muted">
            {sectionCopy.publishedPrefix}:{' '}
            <time dateTime={incident.publishedAtIso} className="tabular-nums font-medium text-ink">
              {formatUtcTimestamp(incident.publishedAtIso)}
            </time>
          </p>
        </div>
      </section>

      <section className="px-4 py-10 md:px-8 md:py-12">
        <div className="mx-auto max-w-4xl space-y-6">
          <p className="rounded-[var(--radius-control)] border border-line bg-info-soft px-4 py-3 text-xs leading-5 text-info [overflow-wrap:anywhere]">
            {incident.scopeNotice}
          </p>

          <section
            aria-labelledby="incident-components-heading"
            className="rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]"
          >
            <h2 id="incident-components-heading" className="text-base font-bold text-ink">
              {sectionCopy.affectedHeading}
            </h2>
            <ul className="mt-3 flex flex-wrap gap-2">
              {incident.affectedComponents.map((comp) => (
                <li key={comp} className="inline-flex rounded-[var(--radius-pill)] border border-line bg-canvas px-3 py-1 text-xs font-medium text-ink">
                  {comp}
                </li>
              ))}
            </ul>
          </section>

          <section
            aria-labelledby="incident-timeline-heading"
            className="rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]"
          >
            <h2 id="incident-timeline-heading" className="text-lg font-bold text-ink">
              {sectionCopy.timelineHeading}
            </h2>
            <ol data-incident-timeline="" className="mt-5 space-y-4">
              {incident.timeline.map((step) => (
                <li key={`${step.phase}-${step.atIso}`} data-phase={step.phase} className="rounded-[var(--radius-control)] border border-line bg-canvas p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span
                      className={`inline-flex rounded-[var(--radius-pill)] px-2.5 py-0.5 text-xs font-medium ${
                        step.phase === 'resolved' ? 'bg-ok-soft text-ok' : step.phase === 'mitigating' ? 'bg-warn-soft text-warn' : 'bg-info-soft text-info'
                      }`}
                    >
                      {step.phaseLabel}
                    </span>
                    <time dateTime={step.atIso} className="text-xs tabular-nums text-ink-muted">
                      {formatUtcTimestamp(step.atIso)}
                    </time>
                  </div>
                  <h3 className="mt-2 text-sm font-semibold text-ink [overflow-wrap:anywhere]">{step.title}</h3>
                  <p className="mt-1.5 max-w-[65ch] text-pretty text-sm leading-6 text-ink-muted [overflow-wrap:anywhere]">{step.detail}</p>
                </li>
              ))}
            </ol>
          </section>

          <section
            aria-labelledby="incident-followup-heading"
            className="rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]"
          >
            <h2 id="incident-followup-heading" className="text-base font-bold text-ink">
              {sectionCopy.followUpHeading}
            </h2>
            <p className="mt-2 max-w-[65ch] text-pretty text-sm leading-6 text-ink-muted [overflow-wrap:anywhere]">{incident.followUpNote}</p>
          </section>

          <div className="flex flex-wrap gap-3">
            <a
              href="/status"
              className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {sectionCopy.backToStatus}
            </a>
          </div>
        </div>
      </section>
    </WwwShell>
  )
}

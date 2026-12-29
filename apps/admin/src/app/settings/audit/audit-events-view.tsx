'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import { useId } from 'react'
import { ReaderTime } from '@/components/local-time'
import { type AuditEventRecord, type AuditLogMessages, type AuditSpecificCategory, formatAuditUtcTimestamp } from './audit-log-model'

export interface AuditEventsViewProps {
  readonly locale: EnabledAdminLocale
  readonly copy: AuditLogMessages
  readonly events: readonly AuditEventRecord[]
}

const CATEGORY_BADGE_CLASS: Readonly<Record<AuditSpecificCategory, string>> = {
  AUTH: 'border-info/25 bg-info-soft text-info',
  MEMBER: 'border-brand/25 bg-brand-soft text-brand',
  SITE_RELEASE: 'border-ok/25 bg-ok-soft text-ok',
  CATALOG_QUOTE: 'border-line bg-surface-muted text-ink',
  SETTINGS_SECURITY: 'border-warn/25 bg-warn-soft text-warn',
  EXPORT: 'border-danger/30 bg-danger-soft text-danger',
}

export function AuditEventsView({ locale, copy, events }: AuditEventsViewProps) {
  const captionId = useId()
  const t = copy.table

  const resolveRoleLabel = (rawRole: string): string | null => {
    if (!rawRole) return null
    const map: Readonly<Record<string, string>> = copy.roles
    return map[rawRole] ?? rawRole
  }

  return (
    <section
      aria-labelledby={captionId}
      data-slot="audit-events-region"
      className="w-full min-w-0 overflow-x-auto rounded-[var(--radius-control)] border border-line bg-canvas"
    >
      <table data-slot="audit-events-table" className="block w-full min-w-0 border-collapse text-left md:table">
        <caption id={captionId} className="sr-only">
          {t.caption}
        </caption>
        <thead className="hidden border-b border-line bg-surface-muted md:table-header-group">
          <tr>
            <th scope="col" className="px-4 py-3 text-xs font-semibold text-ink-muted">
              {t.colActor}
            </th>
            <th scope="col" className="px-4 py-3 text-xs font-semibold text-ink-muted">
              {t.colAction}
            </th>
            <th scope="col" className="px-4 py-3 text-xs font-semibold text-ink-muted">
              {t.colTarget}
            </th>
            <th scope="col" className="px-4 py-3 text-xs font-semibold text-ink-muted">
              {t.colTimeUtc}
            </th>
            <th scope="col" className="px-4 py-3 text-xs font-semibold text-ink-muted">
              {t.colSourceIp}
            </th>
          </tr>
        </thead>
        <tbody className="block divide-y divide-line md:table-row-group">
          {events.map((event) => {
            const roleLabel = resolveRoleLabel(event.actorRole)
            const actorText = event.actorName || t.unknownActor
            const targetPrimary = event.targetLabel || event.targetType || t.unknownTarget
            const utcText = formatAuditUtcTimestamp(event.occurredAt, locale, t.unknownTime)

            return (
              <tr
                key={event.code}
                data-slot="audit-event-row"
                data-event-code={event.code}
                className="block space-y-2.5 p-4 hover:bg-surface-hover md:table-row md:space-y-0 md:p-0"
              >
                <th scope="row" data-col="actor" className="block min-w-0 align-top font-normal md:table-cell md:px-4 md:py-3.5">
                  <span className="mb-0.5 block text-xs font-medium text-ink-muted md:hidden">{t.colActor}</span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-medium text-sm text-ink [overflow-wrap:anywhere]">{actorText}</span>
                    {roleLabel ? (
                      <span className="inline-flex items-center rounded-[var(--radius-pill)] border border-line bg-surface px-2 py-0.5 text-xs text-ink-muted">
                        {roleLabel}
                      </span>
                    ) : null}
                  </div>
                </th>

                <td data-col="action" className="block min-w-0 align-top md:table-cell md:px-4 md:py-3.5">
                  <span className="mb-0.5 block text-xs font-medium text-ink-muted md:hidden">{t.colAction}</span>
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={`inline-flex items-center rounded-[var(--radius-pill)] border px-2 py-0.5 text-xs font-medium ${CATEGORY_BADGE_CLASS[event.category]}`}
                      >
                        {copy.categories[event.category]}
                      </span>
                      <span className="rounded bg-surface-muted px-1.5 py-0.5 font-mono text-xs text-ink-muted">{event.actionKey}</span>
                    </div>
                    {event.actionSummary ? <p className="text-xs leading-5 text-ink-muted [overflow-wrap:anywhere]">{event.actionSummary}</p> : null}
                  </div>
                </td>

                <td data-col="target" className="block min-w-0 align-top md:table-cell md:px-4 md:py-3.5">
                  <span className="mb-0.5 block text-xs font-medium text-ink-muted md:hidden">{t.colTarget}</span>
                  <div className="space-y-1">
                    <p className="text-sm text-ink [overflow-wrap:anywhere]">{targetPrimary}</p>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        data-slot="target-ref-code"
                        className="inline-flex items-center rounded bg-surface-muted px-2 py-0.5 font-mono text-xs text-ink-muted"
                      >
                        {event.targetCode}
                      </span>
                      {event.targetType && event.targetLabel ? <span className="text-xs text-ink-subtle">{event.targetType}</span> : null}
                    </div>
                  </div>
                </td>

                <td data-col="time" className="block min-w-0 align-top md:table-cell md:px-4 md:py-3.5">
                  <span className="mb-0.5 block text-xs font-medium text-ink-muted md:hidden">{t.colTimeUtc}</span>
                  <div className="space-y-0.5">
                    {event.occurredAt ? (
                      <time dateTime={event.occurredAt} className="block font-mono text-xs text-ink">
                        <ReaderTime value={utcText} />
                      </time>
                    ) : (
                      <span className="block text-xs text-ink-muted">
                        <ReaderTime value={utcText} />
                      </span>
                    )}
                    <span className="block font-mono text-xs text-ink-subtle">
                      {t.eventRefPrefix}: {event.code}
                    </span>
                  </div>
                </td>

                <td data-col="ip" className="block min-w-0 align-top md:table-cell md:px-4 md:py-3.5">
                  <span className="mb-0.5 block text-xs font-medium text-ink-muted md:hidden">{t.colSourceIp}</span>
                  <span className="font-mono text-xs text-ink-muted [overflow-wrap:anywhere]">{event.ipDisplay}</span>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </section>
  )
}

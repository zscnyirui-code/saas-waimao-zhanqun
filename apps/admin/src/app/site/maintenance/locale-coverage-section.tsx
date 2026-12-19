'use client'

import Link from 'next/link'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import type { MaintenanceFaultKind, PageCompletenessState, PageLocaleCoverageItemView } from './maintenance-console-model'
import type { MaintenanceCopy } from './maintenance-overview-section'

export type SubPanelPhase = 'idle' | 'loading' | 'ready' | 'error'

export interface LocaleCoverageSectionProps {
  readonly copy: MaintenanceCopy
  readonly phase: SubPanelPhase
  readonly items: readonly PageLocaleCoverageItemView[]
  readonly fault: MaintenanceFaultKind | null
  readonly onRetry: () => void
}

function completenessBadgeClass(state: PageCompletenessState): string {
  switch (state) {
    case 'READY':
      return 'bg-ok-soft text-ok'
    case 'STALE':
      return 'bg-warn-soft text-warn'
    case 'MANUAL_LOCKED':
      return 'bg-info-soft text-info'
    case 'DRAFT_UNTRACKED':
      return 'bg-brand-soft text-brand'
    case 'MISSING_DRAFT':
      return 'bg-danger-soft text-danger'
    case 'DISABLED':
      return 'bg-surface-muted text-ink-muted'
  }
}

export function LocaleCoverageSection({ copy, phase, items, fault, onRetry }: LocaleCoverageSectionProps) {
  return (
    <section
      data-maintenance-section="locale-coverage"
      data-panel-state={phase}
      aria-labelledby="locale-coverage-heading"
      className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <h3 id="locale-coverage-heading" className="type-h2 text-ink">
            {copy.localeCoverage.heading}
          </h3>
          <p className="type-body text-ink-muted">{copy.localeCoverage.description}</p>
        </div>
        <Button asChild variant="outline" className="min-h-11">
          <Link href="/editor" className="min-h-11">
            {copy.links.openEditor}
          </Link>
        </Button>
      </div>

      {phase === 'idle' ? (
        <p className="rounded-[var(--radius-control)] border border-line bg-canvas p-4 text-sm text-ink-muted">{copy.localeCoverage.idlePrompt}</p>
      ) : phase === 'loading' ? (
        <p role="status" className="rounded-[var(--radius-control)] border border-line bg-canvas p-4 text-sm text-ink-muted">
          {copy.localeCoverage.loading}
        </p>
      ) : phase === 'error' ? (
        <div role="alert" className="space-y-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-4">
          <div className="flex items-start gap-2">
            <Icon name="alertTriangle" size={16} className="mt-0.5 shrink-0 text-danger" />
            <p className="text-sm text-danger">{copy.faults[fault ?? 'unavailable']}</p>
          </div>
          <Button type="button" variant="outline" data-maintenance-action="retry-locale-coverage" onClick={onRetry} className="ui-press-outline min-h-11">
            {copy.localeCoverage.retryAction}
          </Button>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-[var(--radius-control)] border border-line">
          <table className="w-full min-w-[36rem] border-collapse text-left text-sm">
            <caption className="sr-only">{copy.localeCoverage.tableCaption}</caption>
            <thead className="border-b border-line bg-canvas text-xs font-semibold text-ink-muted">
              <tr>
                <th scope="col" className="px-4 py-3">
                  {copy.localeCoverage.colLocale}
                </th>
                <th scope="col" className="px-4 py-3">
                  {copy.localeCoverage.colSiteEnabled}
                </th>
                <th scope="col" className="px-4 py-3">
                  {copy.localeCoverage.colDraftSaved}
                </th>
                <th scope="col" className="px-4 py-3">
                  {copy.localeCoverage.colCompleteness}
                </th>
                <th scope="col" className="px-4 py-3">
                  {copy.localeCoverage.colSourceLocale}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line bg-surface">
              {items.map((item) => (
                <tr key={item.locale} data-locale-row={item.locale} data-completeness-state={item.completenessState}>
                  <th scope="row" className="px-4 py-3 font-semibold text-ink">
                    {copy.localeCoverage.localeNames[item.locale]}
                  </th>
                  <td className="px-4 py-3">
                    <span
                      className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${item.enabled ? 'bg-ok-soft text-ok' : 'bg-surface-muted text-ink-muted'}`}
                    >
                      {item.enabled ? copy.localeCoverage.enabledYes : copy.localeCoverage.enabledNo}
                    </span>
                  </td>
                  <td className="px-4 py-3">
                    <span
                      className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${item.hasDraft ? 'bg-info-soft text-info' : 'bg-surface-muted text-ink-muted'}`}
                    >
                      {item.hasDraft ? copy.localeCoverage.draftPresent : copy.localeCoverage.draftMissing}
                    </span>
                  </td>
                  <td className="px-4 py-3">
                    <span
                      className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${completenessBadgeClass(item.completenessState)}`}
                    >
                      {copy.localeCoverage.completeness[item.completenessState]}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-ink-muted">
                    {item.sourceLocale ? copy.localeCoverage.localeNames[item.sourceLocale] : copy.localeCoverage.noSourceLocale}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}

'use client'

import { type FormEvent, useId } from 'react'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import type { SubPanelPhase } from './locale-coverage-section'
import type { MaintenanceFaultKind, PageVersionCompareView, SavedVersionItemView, VersionLocaleChange } from './maintenance-console-model'
import type { MaintenanceCopy } from './maintenance-overview-section'

export interface SavedVersionsCompareSectionProps {
  readonly copy: MaintenanceCopy
  readonly phase: SubPanelPhase
  readonly currentDraftVersion: number | null
  readonly versions: readonly SavedVersionItemView[]
  readonly nextBefore: number | null
  readonly loadingOlder: boolean
  readonly olderFault: MaintenanceFaultKind | null
  readonly fault: MaintenanceFaultKind | null
  readonly selectedFrom: number | null
  readonly selectedTo: number | null
  readonly comparePhase: SubPanelPhase
  readonly compareData: PageVersionCompareView | null
  readonly compareFault: MaintenanceFaultKind | null
  readonly onSelectFrom: (version: number) => void
  readonly onSelectTo: (version: number) => void
  readonly onRefreshVersions: () => void
  readonly onRetryVersions: () => void
  readonly onLoadOlder: () => void
  readonly onCompareSubmit: () => void
  readonly onRetryCompare: () => void
}

function diffBadgeClass(change: VersionLocaleChange): string {
  switch (change) {
    case 'ADDED':
      return 'bg-ok-soft text-ok'
    case 'REMOVED':
      return 'bg-danger-soft text-danger'
    case 'CHANGED':
      return 'bg-warn-soft text-warn'
    case 'UNCHANGED':
      return 'bg-info-soft text-info'
    case 'ABSENT_BOTH':
    case 'UNAVAILABLE':
      return 'bg-surface-muted text-ink-muted'
  }
}

function resolveBaselineCellText(change: VersionLocaleChange, copy: MaintenanceCopy): string {
  switch (change) {
    case 'ADDED':
    case 'ABSENT_BOTH':
      return copy.savedVersions.compare.baselineAbsent
    case 'UNAVAILABLE':
      return copy.savedVersions.compare.baselineUnavailable
    case 'REMOVED':
    case 'CHANGED':
    case 'UNCHANGED':
      return copy.savedVersions.compare.baselinePresent
  }
}

function resolveTargetCellText(change: VersionLocaleChange, copy: MaintenanceCopy): string {
  switch (change) {
    case 'ADDED':
      return copy.savedVersions.compare.targetAdded
    case 'REMOVED':
      return copy.savedVersions.compare.targetRemoved
    case 'CHANGED':
      return copy.savedVersions.compare.targetModified
    case 'UNCHANGED':
      return copy.savedVersions.compare.targetPresent
    case 'ABSENT_BOTH':
      return copy.savedVersions.compare.targetAbsent
    case 'UNAVAILABLE':
      return copy.savedVersions.compare.targetUnavailable
  }
}

export function SavedVersionsCompareSection({
  copy,
  phase,
  currentDraftVersion,
  versions,
  nextBefore,
  loadingOlder,
  olderFault,
  fault,
  selectedFrom,
  selectedTo,
  comparePhase,
  compareData,
  compareFault,
  onSelectFrom,
  onSelectTo,
  onRefreshVersions,
  onRetryVersions,
  onLoadOlder,
  onCompareSubmit,
  onRetryCompare,
}: SavedVersionsCompareSectionProps) {
  const fromSelectId = useId()
  const toSelectId = useId()

  function handleCompareFormSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    onCompareSubmit()
  }

  return (
    <section
      data-maintenance-section="saved-versions"
      data-panel-state={phase}
      aria-labelledby="saved-versions-heading"
      className="space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <h3 id="saved-versions-heading" className="type-h2 text-ink">
            {copy.savedVersions.heading}
          </h3>
          <p className="type-body text-ink-muted">{copy.savedVersions.description}</p>
        </div>
        {phase === 'ready' ? (
          <Button
            type="button"
            variant="outline"
            data-maintenance-action="refresh-saved-versions"
            onClick={onRefreshVersions}
            className="ui-press-outline min-h-11"
          >
            {copy.savedVersions.refreshAction}
          </Button>
        ) : null}
      </div>

      {phase === 'idle' ? (
        <p className="rounded-[var(--radius-control)] border border-line bg-canvas p-4 text-sm text-ink-muted">{copy.savedVersions.idlePrompt}</p>
      ) : phase === 'loading' ? (
        <p role="status" className="rounded-[var(--radius-control)] border border-line bg-canvas p-4 text-sm text-ink-muted">
          {copy.savedVersions.loading}
        </p>
      ) : phase === 'error' ? (
        <div role="alert" className="space-y-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-4">
          <div className="flex items-start gap-2">
            <Icon name="alertTriangle" size={16} className="mt-0.5 shrink-0 text-danger" />
            <p className="text-sm text-danger">{copy.faults[fault ?? 'unavailable']}</p>
          </div>
          <Button
            type="button"
            variant="outline"
            data-maintenance-action="retry-saved-versions"
            onClick={onRetryVersions}
            className="ui-press-outline min-h-11"
          >
            {copy.savedVersions.retryAction}
          </Button>
        </div>
      ) : (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-3 rounded-[var(--radius-control)] border border-line bg-canvas px-4 py-3 text-sm">
            <span className="text-ink-muted">{copy.savedVersions.draftVersionLabel}:</span>
            <span data-draft-version className="inline-flex items-center rounded-full bg-brand-soft px-3 py-0.5 font-semibold tabular-nums text-brand">
              {currentDraftVersion ?? 0}
            </span>
          </div>

          {versions.length === 0 ? (
            <p role="status" className="rounded-[var(--radius-control)] border border-line bg-canvas p-4 text-sm text-ink-muted">
              {copy.savedVersions.emptyVersions}
            </p>
          ) : (
            <div className="space-y-3">
              <ol className="divide-y divide-line rounded-[var(--radius-control)] border border-line bg-canvas">
                {versions.map((entry) => (
                  <li
                    key={entry.version}
                    data-saved-version={String(entry.version)}
                    className="grid grid-cols-1 gap-2 px-4 py-3 text-sm sm:grid-cols-3 sm:items-center"
                  >
                    <span className="font-semibold tabular-nums text-ink">{`${copy.savedVersions.versionPrefix}${entry.version}`}</span>
                    <span className="text-ink-muted">
                      <span className="sr-only">{`${copy.savedVersions.authorLabel}: `}</span>
                      {copy.savedVersions.authors[entry.authorType]}
                    </span>
                    <time dateTime={entry.createdAtIso} className="tabular-nums text-ink-muted sm:text-right">
                      <span className="sr-only">{`${copy.savedVersions.savedAtLabel}: `}</span>
                      {entry.createdAtUtc}
                    </time>
                  </li>
                ))}
              </ol>

              {olderFault ? (
                <p role="alert" className="text-xs text-danger">
                  {copy.faults[olderFault]}
                </p>
              ) : null}

              {nextBefore !== null ? (
                <div>
                  <Button
                    type="button"
                    variant="outline"
                    data-maintenance-action="load-older-versions"
                    disabled={loadingOlder}
                    onClick={onLoadOlder}
                    className="ui-press-outline min-h-11"
                  >
                    {loadingOlder ? copy.savedVersions.loadingOlder : copy.savedVersions.loadOlderAction}
                  </Button>
                </div>
              ) : null}
            </div>
          )}

          {/* 并排版本差异对比子面板 */}
          <div
            data-maintenance-subsection="version-compare"
            data-compare-state={comparePhase}
            className="space-y-4 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
          >
            <div className="space-y-1">
              <h4 className="text-base font-semibold text-ink">{copy.savedVersions.compare.heading}</h4>
              <p className="text-xs text-ink-muted">{copy.savedVersions.compare.description}</p>
            </div>

            {versions.length === 0 ? (
              <p className="text-sm text-ink-muted">{copy.savedVersions.compare.needMoreVersions}</p>
            ) : (
              <form
                aria-label={copy.savedVersions.compare.heading}
                onSubmit={handleCompareFormSubmit}
                className="grid grid-cols-1 gap-3 sm:grid-cols-3 sm:items-end"
              >
                <div className="flex flex-col gap-1.5">
                  <label htmlFor={fromSelectId} className="text-xs font-medium text-ink">
                    {copy.savedVersions.compare.fromLabel}
                  </label>
                  <select
                    id={fromSelectId}
                    name="from"
                    data-maintenance-input="compare-from"
                    value={selectedFrom !== null ? String(selectedFrom) : ''}
                    onChange={(e) => onSelectFrom(Number(e.target.value))}
                    className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink"
                  >
                    {versions.map((entry) => (
                      <option key={entry.version} value={String(entry.version)}>
                        {`v${entry.version}`}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="flex flex-col gap-1.5">
                  <label htmlFor={toSelectId} className="text-xs font-medium text-ink">
                    {copy.savedVersions.compare.toLabel}
                  </label>
                  <select
                    id={toSelectId}
                    name="to"
                    data-maintenance-input="compare-to"
                    value={selectedTo !== null ? String(selectedTo) : ''}
                    onChange={(e) => onSelectTo(Number(e.target.value))}
                    className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink"
                  >
                    {versions.map((entry) => (
                      <option key={entry.version} value={String(entry.version)}>
                        {`v${entry.version}`}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <Button
                    type="submit"
                    data-maintenance-action="compare-versions"
                    disabled={comparePhase === 'loading' || selectedFrom === null || selectedTo === null}
                    className="ui-press-primary min-h-11 w-full sm:w-auto"
                  >
                    {comparePhase === 'loading' ? copy.savedVersions.compare.comparing : copy.savedVersions.compare.compareAction}
                  </Button>
                </div>
              </form>
            )}

            {comparePhase === 'error' ? (
              <div role="alert" className="space-y-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3">
                <div className="flex items-start gap-2">
                  <Icon name="alertTriangle" size={16} className="mt-0.5 shrink-0 text-danger" />
                  <p className="text-sm text-danger">{copy.faults[compareFault ?? 'unavailable']}</p>
                </div>
                <Button type="button" variant="outline" data-maintenance-action="retry-compare" onClick={onRetryCompare} className="ui-press-outline min-h-11">
                  {copy.savedVersions.compare.retryAction}
                </Button>
              </div>
            ) : comparePhase === 'ready' && compareData ? (
              <div className="overflow-x-auto rounded-[var(--radius-control)] border border-line bg-surface">
                <table className="w-full min-w-[34rem] border-collapse text-left text-sm">
                  <caption className="sr-only">{copy.savedVersions.compare.tableCaption}</caption>
                  <thead className="border-b border-line bg-canvas text-xs font-semibold text-ink-muted">
                    <tr>
                      <th scope="col" className="px-4 py-3">
                        {copy.savedVersions.compare.colLocale}
                      </th>
                      <th scope="col" className="px-4 py-3 tabular-nums">
                        {`${copy.savedVersions.compare.colBaselineState} (v${compareData.fromVersion})`}
                      </th>
                      <th scope="col" className="px-4 py-3 tabular-nums">
                        {`${copy.savedVersions.compare.colTargetState} (v${compareData.toVersion})`}
                      </th>
                      <th scope="col" className="px-4 py-3">
                        {copy.savedVersions.compare.colChangeBadge}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {compareData.locales.map((row) => (
                      <tr key={row.locale} data-diff-locale={row.locale} data-diff-change={row.change}>
                        <th scope="row" className="px-4 py-3 font-semibold text-ink">
                          {copy.localeCoverage.localeNames[row.locale]}
                        </th>
                        <td className="px-4 py-3 text-ink-muted">{resolveBaselineCellText(row.change, copy)}</td>
                        <td className="px-4 py-3 text-ink">{resolveTargetCellText(row.change, copy)}</td>
                        <td className="px-4 py-3">
                          <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${diffBadgeClass(row.change)}`}>
                            {copy.savedVersions.compare.changes[row.change]}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </div>
        </div>
      )}
    </section>
  )
}

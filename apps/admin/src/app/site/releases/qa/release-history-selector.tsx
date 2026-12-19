'use client'

import { Button } from '@/components/ui/button'
import { SkeletonCard } from '@/components/ui/skeleton'
import en from './messages.en.json'
import zhCN from './messages.zh-CN.json'
import {
  formatUtcTimestamp,
  normalizeQaStatusKey,
  normalizeReleaseStatusKey,
  type SiteReleaseQaRow,
  type SiteReleasesQaSnapshot,
} from './release-qa-rollback-model'

export type ReleasesLoadState = 'loading' | 'ready' | 'error_forbidden' | 'error_unavailable'

export interface ReleaseHistorySelectorProps {
  readonly locale: 'zh-CN' | 'en'
  readonly loadState: ReleasesLoadState
  readonly refreshing: boolean
  readonly snapshot: SiteReleasesQaSnapshot | null
  readonly selectedSlotIndex: number
  readonly currentLiveId: string | null
  readonly onSelectSlot: (slotIndex: number) => void
  readonly onRefresh: () => void
}

function statusPillClasses(statusKey: ReturnType<typeof normalizeReleaseStatusKey>): string {
  switch (statusKey) {
    case 'LIVE':
      return 'bg-ok-soft text-ok border border-ok/30'
    case 'FAILED':
    case 'SMOKE_FAILED':
      return 'bg-danger-soft text-danger border border-danger/30'
    case 'BUILDING':
    case 'READY':
      return 'bg-info-soft text-info border border-info/30'
    default:
      return 'bg-surface-muted text-ink-muted border border-line'
  }
}

function qaStatusClasses(qaKey: ReturnType<typeof normalizeQaStatusKey>): string {
  switch (qaKey) {
    case 'PASSED':
      return 'bg-ok-soft text-ok'
    case 'FAILED':
      return 'bg-danger-soft text-danger'
    case 'RUNNING':
      return 'bg-info-soft text-info'
    default:
      return 'bg-surface-muted text-ink-muted'
  }
}

export function ReleaseHistorySelector({
  locale,
  loadState,
  refreshing,
  snapshot,
  selectedSlotIndex,
  currentLiveId,
  onSelectSlot,
  onRefresh,
}: ReleaseHistorySelectorProps) {
  const copy = locale === 'en' ? en : zhCN
  const hCopy = copy.history
  const releases = snapshot?.releases ?? []
  const totalCount = releases.length

  return (
    <section
      data-section="release-history"
      aria-labelledby="release-history-heading"
      className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <h2 id="release-history-heading" className="type-h2 text-ink">
            {hCopy.heading}
          </h2>
          <p className="type-caption text-ink-muted">{hCopy.subtitle}</p>
        </div>
        <Button
          type="button"
          variant="outline"
          data-action="refresh-releases"
          disabled={loadState === 'loading' || refreshing}
          aria-busy={refreshing ? 'true' : undefined}
          onClick={onRefresh}
          className="min-h-11 shrink-0"
        >
          {refreshing ? copy.overview.refreshingSnapshots : copy.overview.refreshSnapshots}
        </Button>
      </div>

      {loadState === 'loading' && releases.length === 0 ? (
        <div data-releases-state="loading" aria-busy="true" className="space-y-3">
          <SkeletonCard lines={3} label={copy.routeState.loadingLabel} className="min-w-0 motion-reduce:animate-none" />
          <SkeletonCard lines={3} label={copy.routeState.loadingLabel} className="min-w-0 motion-reduce:animate-none" />
          <SkeletonCard lines={3} label={copy.routeState.loadingLabel} className="min-w-0 motion-reduce:animate-none" />
        </div>
      ) : null}

      {loadState === 'error_forbidden' || loadState === 'error_unavailable' ? (
        <div
          role="alert"
          data-releases-state="error"
          className="space-y-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-4 text-sm text-danger"
        >
          <p className="[overflow-wrap:anywhere]">{loadState === 'error_forbidden' ? hCopy.errorForbidden : hCopy.errorUnavailable}</p>
          <Button type="button" variant="outline" data-action="retry-releases" onClick={onRefresh} className="min-h-11">
            {hCopy.retryBtn}
          </Button>
        </div>
      ) : null}

      {loadState === 'ready' && releases.length === 0 ? (
        <div data-releases-state="empty" className="space-y-1.5 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
          <p className="type-body-strong text-ink">{hCopy.emptyTitle}</p>
          <p className="type-caption text-ink-muted">{hCopy.emptyBody}</p>
        </div>
      ) : null}

      {releases.length > 0 ? (
        <ul className="space-y-2.5">
          {releases.map((row: SiteReleaseQaRow, index: number) => {
            const isSelected = index === selectedSlotIndex
            const isLive = (currentLiveId !== null && row.id === currentLiveId) || (currentLiveId === null && row.status === 'LIVE')
            const statusKey = normalizeReleaseStatusKey(row.status)
            const qaKey = normalizeQaStatusKey(row.qaStatus)
            const sequenceOrder = totalCount - index
            const timestampText = formatUtcTimestamp(row.publishedAt ?? row.createdAt)
            const timestampPrefix = row.publishedAt ? hCopy.publishedAtLabel : hCopy.createdAtLabel

            return (
              <li key={`release-slot-${row.version}-${sequenceOrder}`} className="min-w-0">
                <button
                  type="button"
                  data-release-slot={`slot-${index}`}
                  data-release-version={String(row.version)}
                  aria-pressed={isSelected ? 'true' : 'false'}
                  onClick={() => onSelectSlot(index)}
                  className={`ui-interactive flex min-h-11 w-full flex-col items-stretch gap-2 rounded-[var(--radius-control)] border p-3.5 text-left ${
                    isSelected ? 'border-brand bg-brand-soft shadow-[var(--shadow-card)]' : 'border-line bg-canvas hover:bg-surface-hover'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-sm font-semibold text-ink">v{row.version}</span>
                      <span className="inline-flex rounded-[var(--radius-pill)] bg-surface-muted px-2 py-0.5 font-mono text-xs text-ink-muted">
                        {hCopy.sequencePrefix}
                        {sequenceOrder}
                      </span>
                      {isLive ? (
                        <span data-live-badge="true" className="inline-flex rounded-[var(--radius-pill)] bg-ok px-2.5 py-0.5 text-xs font-medium text-on-brand">
                          {hCopy.liveBadge}
                        </span>
                      ) : null}
                      {row.rollbackOfVersion !== null ? (
                        <span className="inline-flex rounded-[var(--radius-pill)] bg-info-soft px-2 py-0.5 text-xs font-medium text-info">
                          {hCopy.rollbackFromPrefix}
                          {row.rollbackOfVersion}
                        </span>
                      ) : null}
                    </div>

                    <span
                      data-release-status={statusKey}
                      className={`inline-flex rounded-[var(--radius-pill)] px-2.5 py-0.5 text-xs font-medium ${statusPillClasses(statusKey)}`}
                    >
                      {hCopy.releaseStatuses[statusKey]}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-muted">
                    <span className="font-mono">
                      {timestampPrefix}: {timestampText}
                    </span>
                    <div className="flex flex-wrap items-center gap-2 tabular-nums">
                      <span className={`inline-flex rounded-[var(--radius-pill)] px-2 py-0.5 font-medium ${qaStatusClasses(qaKey)}`}>
                        {hCopy.qaStatuses[qaKey]}
                      </span>
                      <span>
                        {hCopy.blockersShort}: <strong className="text-ink">{row.blockingCount}</strong>
                      </span>
                      <span>
                        {hCopy.warningsShort}: <strong className="text-ink">{row.warningCount}</strong>
                      </span>
                    </div>
                  </div>
                </button>
              </li>
            )
          })}
        </ul>
      ) : null}
    </section>
  )
}

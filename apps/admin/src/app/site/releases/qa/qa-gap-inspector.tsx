'use client'

import Link from 'next/link'
import { Button } from '@/components/ui/button'
import { SkeletonCard, SkeletonLine } from '@/components/ui/skeleton'
import en from './messages.en.json'
import zhCN from './messages.zh-CN.json'
import {
  buildFourDimensionQaMatrix,
  filterEnrichedFindings,
  type NormalizedQaReportBody,
  QA_DIMENSIONS,
  type QaDimensionFilter,
  type QaDimensionKey,
  type QaDimensionState,
  type QaSeverityFilter,
  type SiteReleaseQaRow,
} from './release-qa-rollback-model'

export type QaReportFetchState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly errorKind: 'forbidden' | 'not_found' | 'generic' }
  | { readonly kind: 'loaded'; readonly report: NormalizedQaReportBody | null }

export interface QaGapInspectorProps {
  readonly locale: 'zh-CN' | 'en'
  readonly selectedRelease: SiteReleaseQaRow | null
  readonly reportState: QaReportFetchState
  readonly severityFilter: QaSeverityFilter
  readonly dimensionFilter: QaDimensionFilter
  readonly onSeverityFilterChange: (next: QaSeverityFilter) => void
  readonly onDimensionFilterChange: (next: QaDimensionFilter) => void
  readonly onRetryReport: () => void
  /** The areas the release check really runs; the others are shown as not checked. */
  readonly checkedDimensions?: readonly QaDimensionKey[]
}

function dimensionStateMessageKey(state: QaDimensionState): 'passState' | 'warningState' | 'blockerState' | 'pendingState' | 'notCheckedState' {
  switch (state) {
    case 'NOT_CHECKED':
      return 'notCheckedState'
    case 'PASS':
      return 'passState'
    case 'WARNING':
      return 'warningState'
    case 'BLOCKER':
      return 'blockerState'
    default:
      return 'pendingState'
  }
}

function dimensionBadgeTone(state: QaDimensionState): string {
  switch (state) {
    case 'PASS':
      return 'bg-ok-soft text-ok border border-ok/30'
    case 'BLOCKER':
      return 'bg-danger-soft text-danger border border-danger/30'
    case 'WARNING':
      return 'bg-warn-soft text-warn border border-warn/30'
    default:
      return 'bg-surface-muted text-ink-muted border border-line'
  }
}

function dimensionCardBorder(state: QaDimensionState, active: boolean): string {
  if (active) return 'border-brand bg-brand-soft'
  switch (state) {
    case 'BLOCKER':
      return 'border-danger/30 bg-danger-soft/40'
    case 'WARNING':
      return 'border-warn/30 bg-warn-soft/40'
    case 'PASS':
      return 'border-ok/25 bg-canvas'
    default:
      return 'border-line bg-canvas'
  }
}

export function QaGapInspector({
  locale,
  selectedRelease,
  reportState,
  severityFilter,
  dimensionFilter,
  onSeverityFilterChange,
  onDimensionFilterChange,
  onRetryReport,
  checkedDimensions = QA_DIMENSIONS,
}: QaGapInspectorProps) {
  const copy = locale === 'en' ? en : zhCN
  const iCopy = copy.inspector
  const hCopy = copy.history

  const matrix = reportState.kind === 'loaded' ? buildFourDimensionQaMatrix(reportState.report, checkedDimensions) : null
  const partial = QA_DIMENSIONS.some((dimension) => !checkedDimensions.includes(dimension))
  const filteredFindings = matrix ? filterEnrichedFindings(matrix.allFindings, severityFilter, dimensionFilter) : []

  return (
    <section
      data-section="qa-gap-inspector"
      aria-labelledby="qa-gap-inspector-heading"
      className="min-w-0 space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 id="qa-gap-inspector-heading" className="type-h2 text-ink">
              {iCopy.heading}
            </h2>
            {selectedRelease ? (
              <span className="inline-flex rounded-[var(--radius-pill)] bg-brand-soft px-2.5 py-0.5 font-mono text-xs font-semibold text-brand">
                {iCopy.selectedVersionPrefix}
                {selectedRelease.version}
              </span>
            ) : null}
          </div>
          <p className="type-caption text-ink-muted">{iCopy.subtitle}</p>
        </div>

        {selectedRelease ? (
          <Button
            type="button"
            variant="outline"
            data-action="refresh-qa-report"
            disabled={reportState.kind === 'loading'}
            onClick={onRetryReport}
            className="min-h-11 shrink-0"
          >
            {iCopy.refreshReport}
          </Button>
        ) : null}
      </div>

      {!selectedRelease ? (
        <div className="space-y-1 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
          <p className="type-body-strong text-ink">{iCopy.noSelectionTitle}</p>
          <p className="type-caption text-ink-muted">{iCopy.noSelectionBody}</p>
        </div>
      ) : null}

      {selectedRelease && reportState.kind === 'loading' ? (
        <div data-qa-inspector-state="loading" aria-busy="true" className="space-y-3">
          <progress aria-label={iCopy.loadingLabel} className="sr-only" />
          <SkeletonLine className="h-7 w-52 max-w-full motion-reduce:animate-none" />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <SkeletonCard lines={2} label={iCopy.loadingLabel} className="min-w-0 motion-reduce:animate-none" />
            <SkeletonCard lines={2} label={iCopy.loadingLabel} className="min-w-0 motion-reduce:animate-none" />
          </div>
          <SkeletonCard lines={4} label={iCopy.loadingLabel} className="min-w-0 motion-reduce:animate-none" />
        </div>
      ) : null}

      {selectedRelease && reportState.kind === 'error' ? (
        <div
          role="alert"
          data-qa-inspector-state="error"
          className="space-y-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-4 text-sm text-danger"
        >
          <p className="[overflow-wrap:anywhere]">
            {reportState.errorKind === 'forbidden' ? iCopy.errorForbidden : reportState.errorKind === 'not_found' ? iCopy.errorNotFound : iCopy.errorGeneric}
          </p>
          <Button type="button" variant="outline" data-action="retry-qa-report" onClick={onRetryReport} className="min-h-11">
            {iCopy.retryReport}
          </Button>
        </div>
      ) : null}

      {selectedRelease && reportState.kind === 'loaded' && matrix ? (
        <div data-qa-inspector-state="loaded" className="min-w-0 space-y-5">
          {/* 顶部报告状态与汇总计数 */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
            <div className="flex flex-wrap items-center gap-2">
              <span
                data-qa-status={matrix.status}
                className={`inline-flex rounded-[var(--radius-pill)] px-2.5 py-0.5 text-xs font-semibold ${
                  matrix.status === 'PASSED'
                    ? 'bg-ok-soft text-ok'
                    : matrix.status === 'FAILED'
                      ? 'bg-danger-soft text-danger'
                      : matrix.status === 'RUNNING'
                        ? 'bg-info-soft text-info'
                        : 'bg-surface-muted text-ink-muted'
                }`}
              >
                {hCopy.qaStatuses[matrix.status]}
              </span>
              {matrix.source ? (
                <span className="inline-flex rounded-[var(--radius-pill)] bg-surface-muted px-2.5 py-0.5 type-caption text-ink-muted">
                  {matrix.source === 'BOUND' ? iCopy.sourceBound : iCopy.sourceLatest}
                </span>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-4 text-xs tabular-nums text-ink-muted">
              <span>
                {iCopy.blockerCountLabel}: <strong className="font-semibold text-danger">{matrix.blockingCount}</strong>
              </span>
              <span>
                {iCopy.warningCountLabel}: <strong className="font-semibold text-warn">{matrix.warningCount}</strong>
              </span>
            </div>
          </div>

          {/* 4 维度质检卡片矩阵（facts / seo / compliance / performance） */}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {QA_DIMENSIONS.map((dim: QaDimensionKey) => {
              const summary = matrix.dimensions[dim]
              const dimCopy = iCopy.dimensions[dim]
              const isDimFiltered = dimensionFilter === dim

              return (
                <article
                  key={dim}
                  data-qa-dimension={dim}
                  data-dimension-state={summary.state}
                  className={`flex min-w-0 flex-col justify-between gap-3 rounded-[var(--radius-control)] border p-4 ${dimensionCardBorder(summary.state, isDimFiltered)}`}
                >
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-sm font-semibold text-ink">{dimCopy.title}</h3>
                      <span className={`inline-flex rounded-[var(--radius-pill)] px-2.5 py-0.5 text-xs font-medium ${dimensionBadgeTone(summary.state)}`}>
                        {iCopy.dimensionStates[dimensionStateMessageKey(summary.state)]}
                      </span>
                    </div>
                    <p className="text-xs leading-relaxed text-ink-muted">{summary.state === 'NOT_CHECKED' ? iCopy.notCheckedDesc : dimCopy.desc}</p>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-2.5 text-xs tabular-nums text-ink-muted">
                    <div className="flex items-center gap-3">
                      <span>
                        {iCopy.blockerCountLabel}: <strong className="text-ink">{summary.blockerCount}</strong>
                      </span>
                      <span>
                        {iCopy.warningCountLabel}: <strong className="text-ink">{summary.warningCount}</strong>
                      </span>
                    </div>
                    <button
                      type="button"
                      data-filter-dimension={dim}
                      aria-pressed={isDimFiltered ? 'true' : 'false'}
                      onClick={() => onDimensionFilterChange(isDimFiltered ? 'ALL' : dim)}
                      className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink hover:bg-surface-hover"
                    >
                      {dimCopy.title}
                    </button>
                  </div>
                </article>
              )
            })}
          </div>

          {/* 严重度与维度筛选栏（语义化 fieldset + legend） */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-line bg-canvas p-3">
            <fieldset className="flex flex-wrap items-center gap-2 border-0 p-0">
              <legend className="sr-only">{iCopy.severityGroupLabel}</legend>
              {(
                [
                  ['ALL', iCopy.severityAll],
                  ['BLOCKER', iCopy.severityBlocker],
                  ['WARNING', iCopy.severityWarning],
                ] as const
              ).map(([sev, label]) => {
                const active = severityFilter === sev
                return (
                  <button
                    key={sev}
                    type="button"
                    data-filter-severity={sev}
                    aria-pressed={active ? 'true' : 'false'}
                    onClick={() => onSeverityFilterChange(sev)}
                    className={`ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border px-3 py-1.5 text-xs font-medium ${
                      active ? 'border-brand bg-brand text-on-brand' : 'border-line bg-surface text-ink hover:bg-surface-hover'
                    }`}
                  >
                    {label}
                  </button>
                )
              })}
            </fieldset>

            {dimensionFilter !== 'ALL' ? (
              <button
                type="button"
                data-filter-dimension="ALL"
                onClick={() => onDimensionFilterChange('ALL')}
                className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink hover:bg-surface-hover"
              >
                {iCopy.dimensionAll}
              </button>
            ) : null}
          </div>

          {/* 报告空态 / 全通过态 / 筛选结果 */}
          {matrix.status === 'UNRECORDED' ? (
            <div data-qa-unrecorded="" className="space-y-1 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
              <p className="type-body-strong text-ink">{iCopy.unrecordedTitle}</p>
              <p className="type-caption text-ink-muted">{iCopy.unrecordedBody}</p>
            </div>
          ) : matrix.allFindings.length === 0 ? (
            <div data-qa-passed-clean="" className="space-y-1 rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft p-4">
              <p className="type-body-strong text-ok">{partial ? iCopy.partialCleanTitle : iCopy.passedCleanTitle}</p>
              <p className="type-caption text-ink">{partial ? iCopy.partialCleanBody : iCopy.passedCleanBody}</p>
            </div>
          ) : filteredFindings.length === 0 ? (
            <div data-qa-filtered-empty="" className="space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
              <div className="space-y-1">
                <p className="type-body-strong text-ink">{iCopy.filteredEmptyTitle}</p>
                <p className="type-caption text-ink-muted">{iCopy.filteredEmptyBody}</p>
              </div>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  onSeverityFilterChange('ALL')
                  onDimensionFilterChange('ALL')
                }}
                className="min-h-11"
              >
                {iCopy.resetFilters}
              </Button>
            </div>
          ) : (
            <ul className="space-y-3">
              {filteredFindings.map((item) => {
                const isBlocker = item.severity === 'BLOCKER'
                return (
                  <li
                    key={item.slotKey}
                    data-qa-finding=""
                    data-finding-severity={item.severity}
                    data-finding-dimension={item.dimension}
                    className={`min-w-0 space-y-2.5 rounded-[var(--radius-control)] border p-4 ${
                      isBlocker ? 'border-danger/30 bg-danger-soft/50' : 'border-warn/30 bg-warn-soft/50'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`inline-flex rounded-[var(--radius-pill)] border bg-surface px-2.5 py-0.5 text-xs font-semibold ${
                            isBlocker ? 'border-danger/30 text-danger' : 'border-warn/30 text-warn'
                          }`}
                        >
                          {isBlocker ? iCopy.severityBlocker : iCopy.severityWarning}
                        </span>
                        <span className="inline-flex rounded-[var(--radius-pill)] bg-surface-muted px-2.5 py-0.5 text-xs font-medium text-ink-muted">
                          {iCopy.dimensions[item.dimension].title}
                        </span>
                        <code data-finding-code="" className="font-mono text-xs font-semibold text-ink [overflow-wrap:anywhere]">
                          {item.code}
                        </code>
                      </div>

                      <Button asChild variant="outline" className="min-h-11">
                        <Link href={item.remediationHref} data-finding-remediation="" className="min-h-11">
                          {iCopy.remediation[item.remediationKey]}
                        </Link>
                      </Button>
                    </div>

                    <p data-finding-location="" className="font-mono type-caption text-ink-muted [overflow-wrap:anywhere]">
                      <span>{item.locale ?? iCopy.localeAll}</span>
                      <span> · </span>
                      <span>{item.scrubbedPointer ?? iCopy.pointerSiteWide}</span>
                    </p>

                    <p data-finding-message="" className="type-body text-ink [overflow-wrap:anywhere]">
                      {item.scrubbedMessage}
                    </p>
                  </li>
                )
              })}
            </ul>
          )}

          {matrix.hasMore ? <p className="type-caption text-ink-muted">{iCopy.truncatedNotice}</p> : null}
        </div>
      ) : null}
    </section>
  )
}

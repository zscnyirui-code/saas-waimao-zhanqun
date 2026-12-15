'use client'

import Link from 'next/link'
import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import {
  buildChronologicalMetricTimeline,
  formatEntityShortRef,
  type MetricDeltaValue,
  normalizeUuidInput,
  type PostMetricSnapshot,
  parsePostMetricHistoryResponse,
  type ShotListWorkbenchLocale,
  type TimelineSortOrder,
} from './shot-list-metrics-model'

export interface PostMetricHistorySectionProps {
  locale: ShotListWorkbenchLocale
  initialPostId?: string | null
  oauthChannelsConfigured?: boolean
}

type LoadState = 'idle' | 'loading' | 'ready' | 'error'

type MetricCopy = (typeof zhMessages)['metrics']

function resolveMetricError(status: number | null, copy: MetricCopy): string {
  if (status === 401) return copy.errors.unauthenticated
  if (status === 403) return copy.errors.forbidden
  if (status === 404) return copy.errors.notFound
  return copy.errors.unavailable
}

function deltaBadgeClasses(direction: MetricDeltaValue['direction']): string {
  if (direction === 'up') return 'bg-ok-soft text-ok border-ok/30'
  if (direction === 'down') return 'bg-warn-soft text-warn border-warn/30'
  if (direction === 'flat') return 'bg-surface-muted text-ink-muted border-line'
  return 'bg-surface-muted/60 text-ink-subtle border-line'
}

export function PostMetricHistorySection({ locale, initialPostId = null, oauthChannelsConfigured = false }: PostMetricHistorySectionProps) {
  const copy = (locale === 'en' ? enMessages : zhMessages).metrics
  const normalizedInitialPost = normalizeUuidInput(initialPostId)

  const [postDraft, setPostDraft] = useState('')
  const [postInputInvalid, setPostInputInvalid] = useState(false)
  const [activePostId, setActivePostId] = useState<string | null>(normalizedInitialPost)
  const [sortOrder, setSortOrder] = useState<TimelineSortOrder>('asc')

  const [loadState, setLoadState] = useState<LoadState>(normalizedInitialPost ? 'loading' : 'idle')
  const [loadError, setLoadError] = useState<string | null>(null)
  const [snapshots, setSnapshots] = useState<PostMetricSnapshot[]>([])

  const postInputRef = useRef<HTMLInputElement | null>(null)
  const requestSeqRef = useRef(0)

  const fetchMetrics = useCallback(
    async (targetPostId: string) => {
      const seq = ++requestSeqRef.current
      setLoadState('loading')
      setLoadError(null)

      try {
        const res = await fetch(`/api/merchant/social-posts/${encodeURIComponent(targetPostId)}/metric-history`, {
          method: 'GET',
          cache: 'no-store',
        })
        if (seq !== requestSeqRef.current) return
        if (!res.ok) {
          setSnapshots([])
          setLoadError(resolveMetricError(res.status, copy))
          setLoadState('error')
          return
        }
        const parsed = parsePostMetricHistoryResponse(await res.json())
        if (seq !== requestSeqRef.current) return
        setSnapshots(parsed)
        setLoadState('ready')
      } catch {
        if (seq !== requestSeqRef.current) return
        setSnapshots([])
        setLoadError(copy.errors.unavailable)
        setLoadState('error')
      }
    },
    [copy],
  )

  useEffect(() => {
    if (normalizedInitialPost) {
      void fetchMetrics(normalizedInitialPost)
    }
  }, [normalizedInitialPost, fetchMetrics])

  const handlePostSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const validPostId = normalizeUuidInput(postDraft)
    if (!validPostId) {
      setPostInputInvalid(true)
      postInputRef.current?.focus()
      return
    }
    setPostInputInvalid(false)
    setPostDraft('')
    setActivePostId(validPostId)
    await fetchMetrics(validPostId)
  }

  const timelineRows = useMemo(() => buildChronologicalMetricTimeline(snapshots, sortOrder), [snapshots, sortOrder])
  const chronologicalAsc = useMemo(() => buildChronologicalMetricTimeline(snapshots, 'asc'), [snapshots])
  const latestRow = chronologicalAsc.at(-1) ?? null

  return (
    <section
      data-section="post-metric-history"
      aria-labelledby="post-metric-section-heading"
      className="space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)] md:p-6"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <h2 id="post-metric-section-heading" className="type-h2 text-ink">
            {copy.sectionTitle}
          </h2>
          <p className="type-body text-ink-muted">{copy.sectionDescription}</p>
        </div>
        {activePostId ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex min-h-8 items-center gap-1.5 rounded-[var(--radius-pill)] border border-line bg-surface-muted px-3 py-1 text-xs font-medium text-ink">
              <span className="text-ink-muted">{copy.activePostLabel}:</span>
              <span data-active-post-ref className="font-mono font-semibold text-brand">
                {formatEntityShortRef(activePostId, 'POST')}
              </span>
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-metric-refresh
              onClick={() => void fetchMetrics(activePostId)}
              disabled={loadState === 'loading'}
              className="ui-press-outline min-h-11"
            >
              {copy.refresh}
            </Button>
          </div>
        ) : null}
      </div>

      {/* 第三方社媒 OAuth（LinkedIn / Facebook / YouTube）未配置时的诚实 role="note" 降级说明 */}
      {!oauthChannelsConfigured ? (
        <aside
          role="note"
          data-social-oauth-degradation="unconfigured"
          className="flex flex-col justify-between gap-3 rounded-[var(--radius-card)] border border-warn/30 bg-warn-soft p-4 sm:flex-row sm:items-center"
        >
          <div className="min-w-0 flex-1 space-y-1">
            <p className="text-sm font-semibold text-warn">{copy.oauthNoticeTitle}</p>
            <p className="text-sm text-ink">{copy.oauthNoticeBody}</p>
          </div>
          <Link
            href="/marketing/accounts"
            className="ui-interactive inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 py-2 text-xs font-medium text-ink hover:bg-surface-hover sm:text-sm"
          >
            <span>{copy.oauthAccountsLink}</span>
            <Icon name="arrowRight" size={14} />
          </Link>
        </aside>
      ) : null}

      <form data-metric-post-form onSubmit={(e) => void handlePostSubmit(e)} noValidate className="space-y-2">
        <label htmlFor="metric-post-id-input" className="block text-sm font-medium text-ink">
          {copy.postInputLabel}
        </label>
        <p id="metric-post-id-hint" className="type-caption text-ink-muted">
          {copy.postInputHint}
        </p>
        <div className="flex flex-col gap-2.5 sm:flex-row">
          <input
            ref={postInputRef}
            id="metric-post-id-input"
            name="postId"
            type="text"
            autoComplete="off"
            spellCheck={false}
            data-metric-post-input
            value={postDraft}
            onChange={(e) => {
              setPostDraft(e.target.value)
              if (postInputInvalid) setPostInputInvalid(false)
            }}
            placeholder={copy.postInputPlaceholder}
            aria-invalid={postInputInvalid ? 'true' : 'false'}
            aria-describedby={postInputInvalid ? 'metric-post-id-hint metric-post-id-error' : 'metric-post-id-hint'}
            className="min-h-11 min-w-0 flex-1 rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2 text-sm text-ink placeholder:text-ink-subtle aria-[invalid=true]:border-danger"
          />
          <Button type="submit" variant="default" data-metric-post-submit className="ui-press-primary min-h-11 shrink-0">
            {copy.postSubmit}
          </Button>
        </div>
        {postInputInvalid ? (
          <p id="metric-post-id-error" role="alert" data-metric-post-input-error className="text-sm font-medium text-danger">
            {copy.postInputError}
          </p>
        ) : null}
      </form>

      {loadState === 'idle' ? (
        <div data-metric-state="idle" className="rounded-[var(--radius-card)] border border-dashed border-line-strong bg-surface-muted/60 p-6 text-center">
          <p className="text-sm font-semibold text-ink">{copy.idleTitle}</p>
          <p className="mt-1 text-sm text-ink-muted">{copy.idleDescription}</p>
        </div>
      ) : loadState === 'loading' ? (
        <div data-metric-state="loading" aria-busy="true" className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface-muted/50 p-5">
          <progress aria-label={copy.loadingLabel} className="sr-only" />
          <p role="status" className="text-sm text-ink-muted">
            {copy.loadingLabel}
          </p>
        </div>
      ) : loadState === 'error' ? (
        <div
          role="alert"
          data-metric-state="error"
          className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border border-danger/30 bg-danger-soft p-4"
        >
          <div className="flex min-w-0 flex-1 items-start gap-2.5">
            <Icon name="alertTriangle" size={18} className="mt-0.5 shrink-0 text-danger" />
            <p className="text-sm font-medium text-danger">{loadError}</p>
          </div>
          {activePostId ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-metric-retry
              onClick={() => void fetchMetrics(activePostId)}
              className="ui-press-outline min-h-11"
            >
              {copy.retry}
            </Button>
          ) : null}
        </div>
      ) : timelineRows.length === 0 ? (
        <div data-metric-state="empty" className="rounded-[var(--radius-card)] border border-line bg-surface-muted/50 p-6 text-center">
          <p className="text-sm font-semibold text-ink">{copy.emptyTitle}</p>
          <p className="mt-1 text-sm text-ink-muted">{copy.emptyDescription}</p>
        </div>
      ) : (
        <div data-metric-state="ready" className="space-y-5">
          {/* 最新快照分项卡片（三项累计值各自独立展示，绝不跨维度相加或将 null 伪造为 0） */}
          {latestRow ? (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-ink">
                  {copy.summaryTitle} ·{' '}
                  <span className="font-normal text-ink-muted">
                    {copy.latestAsOf} <time dateTime={latestRow.asOfDate}>{latestRow.asOfDate}</time>
                  </span>
                </h3>
                <fieldset className="m-0 flex flex-wrap items-center gap-2 border-0 p-0">
                  <legend className="sr-only">{copy.sortGroupLabel}</legend>
                  <button
                    type="button"
                    data-metric-order="asc"
                    aria-pressed={sortOrder === 'asc' ? 'true' : 'false'}
                    onClick={() => setSortOrder('asc')}
                    className={`ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border px-3 py-1.5 text-xs font-medium ${
                      sortOrder === 'asc'
                        ? 'border-brand bg-brand-soft text-brand'
                        : 'border-line bg-surface text-ink-muted hover:bg-surface-hover hover:text-ink'
                    }`}
                  >
                    {copy.sortAsc}
                  </button>
                  <button
                    type="button"
                    data-metric-order="desc"
                    aria-pressed={sortOrder === 'desc' ? 'true' : 'false'}
                    onClick={() => setSortOrder('desc')}
                    className={`ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border px-3 py-1.5 text-xs font-medium ${
                      sortOrder === 'desc'
                        ? 'border-brand bg-brand-soft text-brand'
                        : 'border-line bg-surface text-ink-muted hover:bg-surface-hover hover:text-ink'
                    }`}
                  >
                    {copy.sortDesc}
                  </button>
                </fieldset>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                {(
                  [
                    ['reach', latestRow.reach],
                    ['clicks', latestRow.clicks],
                    ['engagements', latestRow.engagements],
                  ] as const
                ).map(([metricKey, metric]) => (
                  <div key={metricKey} data-metric-summary={metricKey} className="rounded-[var(--radius-card)] border border-line bg-surface-muted/40 p-4">
                    <p className="text-xs font-medium text-ink-muted">{copy.columns[metricKey]}</p>
                    <p className="mt-1 font-mono text-lg font-semibold text-ink">{metric.raw ?? copy.noValue}</p>
                    <p className="mt-1.5 flex items-center gap-1.5 text-xs text-ink-muted">
                      <span>{copy.deltaVsPrevious}:</span>
                      <span
                        className={`inline-flex rounded-[var(--radius-pill)] border px-2 py-0.5 font-mono font-medium ${deltaBadgeClasses(metric.direction)}`}
                      >
                        {metric.delta ?? copy.noValue}
                      </span>
                    </p>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          <div className="overflow-x-auto rounded-[var(--radius-card)] border border-line">
            <table data-metric-timeline-table className="w-full min-w-[34rem] border-collapse text-left text-sm">
              <caption className="sr-only">{copy.tableCaption}</caption>
              <thead className="border-b border-line bg-surface-muted text-xs font-semibold text-ink-muted">
                <tr>
                  <th scope="col" className="px-4 py-3">
                    {copy.columns.asOfDate}
                  </th>
                  <th scope="col" className="px-4 py-3">
                    {copy.columns.reach}
                  </th>
                  <th scope="col" className="px-4 py-3">
                    {copy.columns.clicks}
                  </th>
                  <th scope="col" className="px-4 py-3">
                    {copy.columns.engagements}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line bg-surface">
                {timelineRows.map((row) => (
                  <tr key={row.asOfDate} data-metric-row data-as-of-date={row.asOfDate} className="hover:bg-surface-hover">
                    <th scope="row" className="px-4 py-3 font-medium text-ink">
                      <div className="flex flex-wrap items-center gap-2">
                        <time dateTime={row.asOfDate} className="font-mono">
                          {row.asOfDate}
                        </time>
                        {row.gapDaysFromPrevious !== null && row.gapDaysFromPrevious > 1 ? (
                          <span
                            data-metric-gap-days={String(row.gapDaysFromPrevious)}
                            className="inline-flex items-center rounded-[var(--radius-pill)] border border-line bg-surface-muted px-2 py-0.5 text-xs font-normal text-ink-muted"
                          >
                            {copy.gapDaysBadge.replace('{days}', String(row.gapDaysFromPrevious))}
                          </span>
                        ) : null}
                      </div>
                    </th>

                    {(
                      [
                        ['reach', row.reach],
                        ['clicks', row.clicks],
                        ['engagements', row.engagements],
                      ] as const
                    ).map(([metricKey, metric]) => (
                      <td key={metricKey} data-metric-cell={metricKey} className="px-4 py-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono font-medium text-ink">{metric.raw ?? copy.noValue}</span>
                          <span
                            data-metric-delta={metricKey}
                            data-delta-direction={metric.direction}
                            title={copy.deltaDirections[metric.direction]}
                            className={`inline-flex items-center rounded-[var(--radius-pill)] border px-2 py-0.5 font-mono text-xs ${deltaBadgeClasses(metric.direction)}`}
                          >
                            {metric.delta ?? copy.noValue}
                          </span>
                        </div>
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  )
}

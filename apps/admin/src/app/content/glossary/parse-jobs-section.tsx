'use client'

import Link from 'next/link'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import type { GlossaryWorkbenchMessages } from './dnt-glossary-section'
import {
  applyParseJobRetrySuccess,
  buildParseJobRetryEndpoint,
  classifyGlossaryHttpError,
  classifyParseDiagnosticCode,
  evaluateParseJobRetryEligibility,
  type GlossaryHttpErrorKind,
  MAX_PARSE_JOB_ATTEMPTS,
  mapParseJobDisplayStatus,
  type ParseJobDisplayStatus,
  type ParseJobRecord,
  parseParseJobRetryResponse,
  parseRetryAfterSeconds,
} from './glossary-parsejobs-model'

type ParseFilterKey = 'all' | ParseJobDisplayStatus

export interface ParseJobsSectionProps {
  readonly canWrite?: boolean
  readonly copy: GlossaryWorkbenchMessages
  readonly initialJobs?: readonly ParseJobRecord[]
  readonly parserConfigured?: boolean
}

export function ParseJobsSection({ canWrite = true, copy, initialJobs = [], parserConfigured = false }: ParseJobsSectionProps) {
  const uid = useId()
  const headingId = `${uid}-parse-heading`

  const [jobs, setJobs] = useState<readonly ParseJobRecord[]>(initialJobs)
  const [activeFilter, setActiveFilter] = useState<ParseFilterKey>('all')
  const [inFlightJobIds, setInFlightJobIds] = useState<ReadonlySet<string>>(() => new Set())
  const [rateLimitSeconds, setRateLimitSeconds] = useState<number | null>(null)
  const [retryError, setRetryError] = useState<{
    readonly kind: GlossaryHttpErrorKind
    readonly cooldownSeconds?: number
  } | null>(null)
  const [retryReceipt, setRetryReceipt] = useState<string | null>(null)

  const mountedRef = useRef<boolean>(true)
  const rateLimitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    setJobs(initialJobs)
  }, [initialJobs])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (rateLimitTimerRef.current !== null) {
        clearTimeout(rateLimitTimerRef.current)
      }
    }
  }, [])

  const counts = useMemo(() => {
    const summary: Record<ParseFilterKey, number> = {
      all: jobs.length,
      queued: 0,
      processing: 0,
      failed: 0,
      completed: 0,
    }
    for (const job of jobs) {
      const display = mapParseJobDisplayStatus(job.status)
      summary[display] += 1
    }
    return summary
  }, [jobs])

  const indexedFilteredJobs = useMemo(() => {
    return jobs
      .map((job, originalIndex) => ({ job, originalIndex, displayStatus: mapParseJobDisplayStatus(job.status) }))
      .filter(({ displayStatus }) => activeFilter === 'all' || displayStatus === activeFilter)
  }, [jobs, activeFilter])

  const startRateLimitCooldown = (seconds: number) => {
    if (rateLimitTimerRef.current !== null) {
      clearTimeout(rateLimitTimerRef.current)
    }
    setRateLimitSeconds(seconds)
    rateLimitTimerRef.current = setTimeout(() => {
      rateLimitTimerRef.current = null
      if (mountedRef.current) {
        setRateLimitSeconds(null)
      }
    }, seconds * 1000)
  }

  const handleRetryJob = async (job: ParseJobRecord) => {
    const isInFlight = inFlightJobIds.has(job.jobId)
    const isRateLimited = rateLimitSeconds !== null
    const eligibility = evaluateParseJobRetryEligibility(job, isInFlight, isRateLimited)
    if (!eligibility.canRetry) return

    const endpoint = buildParseJobRetryEndpoint(job.jobId)
    if (!endpoint) {
      setRetryError({ kind: 'not_found' })
      return
    }

    setRetryError(null)
    setRetryReceipt(null)
    setInFlightJobIds((prev) => {
      const next = new Set(prev)
      next.add(job.jobId)
      return next
    })

    try {
      // B1-12 route contract: POST /api/parse-jobs/[jobId]/retry strictly forbids any query string or non-empty body.
      const res = await fetch(endpoint, {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
      })
      if (!mountedRef.current) return

      if (res.status === 429) {
        const cooldown = parseRetryAfterSeconds(res.headers.get('Retry-After')) ?? 30
        startRateLimitCooldown(cooldown)
        setRetryError({ kind: 'rate_limited', cooldownSeconds: cooldown })
        return
      }

      if (!res.ok) {
        setRetryError({ kind: classifyGlossaryHttpError(res.status) })
        return
      }

      const raw: unknown = await res.json().catch(() => null)
      if (!mountedRef.current) return
      const parsedJob = parseParseJobRetryResponse(raw)
      if (!parsedJob) {
        setRetryError({ kind: 'external_unavailable' })
        return
      }

      setJobs((prev) => applyParseJobRetrySuccess(prev, job.jobId, parsedJob))
      setRetryReceipt(
        `${copy.parseJobs.retryQueuedSuccessPrefix}${job.fileName} — ${copy.parseJobs.retryQueuedAttemptPrefix}${parsedJob.attempt}${copy.parseJobs.retryQueuedAttemptSuffix}`,
      )
    } catch {
      if (mountedRef.current) {
        setRetryError({ kind: 'external_unavailable' })
      }
    } finally {
      if (mountedRef.current) {
        setInFlightJobIds((prev) => {
          const next = new Set(prev)
          next.delete(job.jobId)
          return next
        })
      }
    }
  }

  const renderStatusBadge = (job: ParseJobRecord, displayStatus: ParseJobDisplayStatus) => {
    if (displayStatus === 'completed') {
      return (
        <span className="inline-flex shrink-0 items-center rounded-[var(--radius-pill)] border border-ok/30 bg-ok-soft px-2.5 py-0.5 text-xs font-medium text-ok">
          {copy.parseJobs.statusBadges.completed}
        </span>
      )
    }
    if (displayStatus === 'processing') {
      return (
        <span className="inline-flex shrink-0 items-center rounded-[var(--radius-pill)] border border-brand/30 bg-brand-soft px-2.5 py-0.5 text-xs font-medium text-brand">
          {copy.parseJobs.statusBadges.processing}
        </span>
      )
    }
    if (displayStatus === 'queued') {
      return (
        <span className="inline-flex shrink-0 items-center rounded-[var(--radius-pill)] border border-info/30 bg-info-soft px-2.5 py-0.5 text-xs font-medium text-info">
          {copy.parseJobs.statusBadges.queued}
        </span>
      )
    }
    const label = job.status === 'PARTIAL' ? copy.parseJobs.statusBadges.partial : copy.parseJobs.statusBadges.failed
    return (
      <span className="inline-flex shrink-0 items-center rounded-[var(--radius-pill)] border border-danger/35 bg-danger-soft px-2.5 py-0.5 text-xs font-medium text-danger">
        {label}
      </span>
    )
  }

  const renderRetryErrorText = (err: { readonly kind: GlossaryHttpErrorKind; readonly cooldownSeconds?: number }): string => {
    if (err.kind === 'rate_limited') {
      if (err.cooldownSeconds) {
        return `${copy.parseJobs.errors.rate_limited} (${copy.parseJobs.retryRateLimitedPrefix}${err.cooldownSeconds}${copy.parseJobs.retryRateLimitedSuffix})`
      }
      return copy.parseJobs.errors.rate_limited
    }
    if (err.kind === 'unauthenticated') return copy.parseJobs.errors.unauthenticated
    if (err.kind === 'forbidden') return copy.parseJobs.errors.forbidden
    if (err.kind === 'not_found') return copy.parseJobs.errors.not_found
    if (err.kind === 'conflict') return copy.parseJobs.errors.conflict
    return copy.parseJobs.errors.external_unavailable
  }

  return (
    <section
      data-section="parse-jobs"
      aria-labelledby={headingId}
      className="min-w-0 space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="space-y-1">
        <h2 id={headingId} className="type-h2 text-ink">
          {copy.parseJobs.heading}
        </h2>
        <p className="type-body text-ink-muted">{copy.parseJobs.description}</p>
      </div>

      {/* 外部 OCR/LLM 解析器未配置时的诚实降级横幅（role="note"，绝不伪造成功数或弹红色报错框） */}
      {!parserConfigured ? (
        <div
          role="note"
          data-parser-degraded="unconfigured"
          className="space-y-1 rounded-[var(--radius-control)] border border-line-strong bg-surface-muted p-4"
        >
          <p className="text-sm font-semibold text-ink">{copy.parseJobs.unconfiguredTitle}</p>
          <p className="text-sm text-ink-muted">{copy.parseJobs.unconfiguredBody}</p>
        </div>
      ) : null}

      {/* 状态筛选器 */}
      <fieldset className="flex flex-wrap items-center gap-2">
        <legend className="sr-only">{copy.parseJobs.filterGroupLabel}</legend>
        {(['all', 'queued', 'processing', 'failed', 'completed'] as const).map((filterKey) => {
          const active = activeFilter === filterKey
          return (
            <button
              key={filterKey}
              type="button"
              data-parse-filter={filterKey}
              aria-pressed={active}
              onClick={() => setActiveFilter(filterKey)}
              className={
                active
                  ? 'ui-interactive inline-flex min-h-11 items-center gap-1.5 rounded-[var(--radius-pill)] border border-brand bg-brand-soft px-3.5 text-xs font-semibold text-brand'
                  : 'ui-interactive inline-flex min-h-11 items-center gap-1.5 rounded-[var(--radius-pill)] border border-line-strong bg-surface px-3.5 text-xs font-medium text-ink-muted hover:bg-surface-hover'
              }
            >
              <span>{copy.parseJobs.filters[filterKey]}</span>
              <span className="tabular-nums">({counts[filterKey]})</span>
            </button>
          )
        })}
      </fieldset>

      {retryReceipt ? (
        <p role="status" className="rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft px-4 py-2.5 text-sm text-ok">
          {retryReceipt}
        </p>
      ) : null}

      {retryError ? (
        <div role="alert" className="space-y-2 rounded-[var(--radius-control)] border border-danger/35 bg-danger-soft p-3.5 text-sm text-danger">
          <p>{renderRetryErrorText(retryError)}</p>
          {retryError.kind === 'unauthenticated' ? (
            <a
              href="/login"
              className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
            >
              {copy.glossary.errors.signInCta}
            </a>
          ) : null}
        </div>
      ) : null}

      {/* 任务卡片列表或诚实空态 */}
      {jobs.length === 0 ? (
        <div data-parse-empty="true" className="space-y-3 rounded-[var(--radius-control)] border border-line bg-surface-muted p-5">
          <p className="text-sm font-semibold text-ink">{copy.parseJobs.emptyTitle}</p>
          <p className="text-sm text-ink-muted">{copy.parseJobs.emptyBody}</p>
          <div>
            <Link
              href="/onboarding"
              className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {copy.parseJobs.openOnboardingCta}
            </Link>
          </div>
        </div>
      ) : indexedFilteredJobs.length === 0 ? (
        <p className="rounded-[var(--radius-control)] border border-line bg-surface-muted px-4 py-4 text-sm text-ink-muted">{copy.parseJobs.filteredEmpty}</p>
      ) : (
        <div className="space-y-3">
          {indexedFilteredJobs.map(({ job, originalIndex, displayStatus }) => {
            const isFailedOrPartial = job.status === 'FAILED' || job.status === 'PARTIAL'
            const isInFlight = inFlightJobIds.has(job.jobId)
            const isRateLimited = rateLimitSeconds !== null
            const eligibility = evaluateParseJobRetryEligibility(job, isInFlight, isRateLimited)
            const diagnosticCategory = classifyParseDiagnosticCode(job.errorCode, job.scanStatus)

            return (
              <article
                key={job.jobId}
                data-parse-row={originalIndex}
                data-parse-display-status={displayStatus}
                className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-line bg-surface p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="type-h3 min-w-0 text-ink [overflow-wrap:anywhere]">
                        <bdi dir="auto">{job.fileName}</bdi>
                      </h3>
                      {renderStatusBadge(job, displayStatus)}
                      {job.scanStatus !== 'CLEAN' ? (
                        <span className="inline-flex shrink-0 items-center rounded-[var(--radius-pill)] border border-warn/35 bg-warn-soft px-2.5 py-0.5 text-xs font-medium text-warn">
                          {copy.parseJobs.scanBadges[job.scanStatus]}
                        </span>
                      ) : null}
                    </div>

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink-muted">
                      <span className="tabular-nums">
                        {copy.parseJobs.attemptPrefix}
                        {job.attempt} / {MAX_PARSE_JOB_ATTEMPTS}
                      </span>
                      <span className="tabular-nums">
                        {job.pagesTotal !== null
                          ? `${copy.parseJobs.pagesProgressLabel}${job.pagesDone} / ${job.pagesTotal}`
                          : copy.parseJobs.pagesPendingLabel}
                      </span>
                      <span className="tabular-nums">
                        {copy.parseJobs.factsProposedLabel}
                        {job.factsProposed}
                      </span>
                    </div>
                  </div>

                  {canWrite && isFailedOrPartial ? (
                    <Button
                      type="button"
                      variant="outline"
                      data-parse-action="retry"
                      data-parse-index={originalIndex}
                      data-parse-retry-blocked={eligibility.blockReason !== 'none' ? eligibility.blockReason : undefined}
                      disabled={!eligibility.canRetry}
                      aria-busy={isInFlight || undefined}
                      className="min-h-11 shrink-0"
                      onClick={() => void handleRetryJob(job)}
                    >
                      {isInFlight ? copy.parseJobs.retryingBtn : copy.parseJobs.retryBtn}
                    </Button>
                  ) : null}
                </div>

                {job.pagesTotal !== null && job.pagesTotal > 0 ? (
                  <progress
                    value={job.pagesDone}
                    max={job.pagesTotal}
                    aria-label={`${job.fileName} ${copy.parseJobs.pagesProgressLabel}`}
                    className="h-2 w-full overflow-hidden rounded-[var(--radius-pill)]"
                  />
                ) : null}

                {isFailedOrPartial || job.scanStatus !== 'CLEAN' ? (
                  <div
                    data-parse-diagnostic={diagnosticCategory}
                    className="space-y-1 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft px-3.5 py-2.5 text-xs text-ink"
                  >
                    <p>
                      <span className="font-semibold text-warn">{copy.parseJobs.diagnosticsHeading}</span>
                      <span>{copy.parseJobs.diagnostics[diagnosticCategory]}</span>
                    </p>
                    {eligibility.blockReason === 'attempt_cap_reached' ? <p className="font-medium text-danger">{copy.parseJobs.retryCapBlocked}</p> : null}
                    {eligibility.blockReason === 'scan_not_clean' ? <p className="font-medium text-danger">{copy.parseJobs.retryScanBlocked}</p> : null}
                    {eligibility.blockReason === 'rate_limited' && rateLimitSeconds !== null ? (
                      <p className="font-medium text-warn">
                        {copy.parseJobs.retryRateLimitedPrefix}
                        {rateLimitSeconds}
                        {copy.parseJobs.retryRateLimitedSuffix}
                      </p>
                    ) : null}
                  </div>
                ) : null}
              </article>
            )
          })}
        </div>
      )}
    </section>
  )
}

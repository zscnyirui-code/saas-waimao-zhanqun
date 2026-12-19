'use client'

import Link from 'next/link'
import { useId } from 'react'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import { type FactSwipeDeckViewModel, type FactSwipePanelPhase, FREE_LAYOUT_PARSE_QUOTA_PAGES } from './fact-swipe-model'
import type enMessages from './messages.en.json'

type Messages = typeof enMessages

export interface LayoutParsePreviewCardProps {
  readonly copy: Messages
  readonly phase: FactSwipePanelPhase
  readonly deckModel: FactSwipeDeckViewModel | null
  readonly onRetryLoad: () => void
}

export function LayoutParsePreviewCard({ copy, phase, deckModel, onRetryLoad }: LayoutParsePreviewCardProps) {
  const headingId = useId()
  const p = copy.parsePreview

  const freeQuotaPages = deckModel?.layoutParse.freeQuotaPages ?? FREE_LAYOUT_PARSE_QUOTA_PAGES
  const parsedPagesUsed = phase === 'ready' ? (deckModel?.layoutParse.parsedPagesUsed ?? null) : null
  const freePagesDisplay = parsedPagesUsed !== null ? `${parsedPagesUsed} / ${freeQuotaPages}` : `— / ${freeQuotaPages}`

  const extractedDisplay = phase === 'ready' && deckModel ? String(deckModel.summary.totalExtractedCount) : '—'
  const pendingDisplay = phase === 'ready' && deckModel ? String(deckModel.summary.pendingCount) : '—'
  const evidenceDisplay = phase === 'ready' && deckModel ? String(deckModel.summary.evidenceBlockedCount) : '—'
  const missingPhotoDisplay = phase === 'ready' && deckModel ? String(deckModel.summary.missingPhotoCount) : '—'

  const quotaProgressPct = parsedPagesUsed !== null ? Math.min(100, Math.round((parsedPagesUsed / Math.max(1, freeQuotaPages)) * 100)) : 0

  const telemetryNote =
    deckModel?.layoutParse.status === 'connected'
      ? p.pageTelemetryConnected
      : deckModel?.layoutParse.status === 'empty'
        ? p.pageTelemetryEmpty
        : p.pageTelemetryUnconnected

  return (
    <section
      data-fact-review-card="layout-parse-preview"
      data-parse-preview-state={phase}
      aria-labelledby={headingId}
      className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <span className="inline-flex rounded-[var(--radius-pill)] bg-info-soft px-2.5 py-0.5 text-xs font-medium text-info">{p.badge}</span>
          <h2 id={headingId} className="type-h2 text-ink">
            {p.title}
          </h2>
          <p className="text-sm text-ink-muted">{p.description}</p>
        </div>
        <Button asChild variant="outline" className="min-h-11">
          <Link href="/facts">{copy.nav.openFactLedger}</Link>
        </Button>
      </div>

      {phase === 'loading' ? (
        <div role="status" className="rounded-[var(--radius-control)] border border-line bg-canvas px-4 py-3 text-xs text-ink-muted">
          {p.loadingStatus}
        </div>
      ) : null}

      {phase === 'error' ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-4"
        >
          <div className="min-w-0 flex-1 space-y-1">
            <p className="text-sm font-semibold text-danger">{p.errorTitle}</p>
            <p className="text-xs leading-relaxed text-ink">{p.errorDescription}</p>
          </div>
          <Button type="button" variant="outline" data-parse-preview-action="retry" className="min-h-11" onClick={onRetryLoad}>
            {p.retryBtn}
          </Button>
        </div>
      ) : null}

      <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <div data-parse-metric="free-pages" className="rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
          <dt className="text-xs font-medium text-ink-muted">{p.metrics.freePages}</dt>
          <dd className="mt-1 text-lg font-semibold tabular-nums text-ink">
            {freePagesDisplay} <span className="text-xs font-normal text-ink-muted">{p.metricsUnit.pages}</span>
          </dd>
        </div>

        <div data-parse-metric="extracted-facts" className="rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
          <dt className="text-xs font-medium text-ink-muted">{p.metrics.extractedFacts}</dt>
          <dd className="mt-1 text-lg font-semibold tabular-nums text-ink">{extractedDisplay}</dd>
        </div>

        <div data-parse-metric="pending-confirmation" className="rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
          <dt className="text-xs font-medium text-ink-muted">{p.metrics.pendingConfirmation}</dt>
          <dd className="mt-1 text-lg font-semibold tabular-nums text-brand">{pendingDisplay}</dd>
        </div>

        <div data-parse-metric="evidence-required" className="rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
          <dt className="text-xs font-medium text-ink-muted">{p.metrics.evidenceRequired}</dt>
          <dd className="mt-1 text-lg font-semibold tabular-nums text-warn">{evidenceDisplay}</dd>
        </div>

        <div data-parse-metric="missing-photo" className="rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
          <dt className="text-xs font-medium text-ink-muted">{p.metrics.missingPhoto}</dt>
          <dd className="mt-1 text-lg font-semibold tabular-nums text-warn">{missingPhotoDisplay}</dd>
        </div>
      </dl>

      {phase === 'ready' ? (
        <div className="space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
          {parsedPagesUsed !== null ? (
            <Progress
              state={parsedPagesUsed >= freeQuotaPages ? 'complete' : 'active'}
              value={quotaProgressPct}
              max={100}
              label={p.freeQuotaProgressLabel}
              valueText={`${parsedPagesUsed} / ${freeQuotaPages}`}
              hint={telemetryNote}
            />
          ) : (
            <p className="text-xs leading-relaxed text-ink-muted">{telemetryNote}</p>
          )}
        </div>
      ) : null}
    </section>
  )
}

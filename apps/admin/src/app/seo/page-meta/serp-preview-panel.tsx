'use client'

import { useState } from 'react'
import { SegmentedControl, SegmentedControlItem } from '@/components/ui/segmented-control'
import type { PageMetaMessages, SerpPreviewSnapshot } from './page-meta-model'

export interface SerpPreviewPanelProps {
  readonly copy: PageMetaMessages['serp']
  readonly siteDomain: string
  readonly snapshot: SerpPreviewSnapshot
}

export function SerpPreviewPanel({ copy, siteDomain, snapshot }: SerpPreviewPanelProps) {
  const [viewport, setViewport] = useState<'desktop' | 'mobile'>('desktop')

  return (
    <div className="min-w-0 space-y-4">
      <section
        data-seo-preview="serp"
        aria-labelledby="seo-serp-preview-heading"
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="seo-serp-preview-heading" className="type-h3 text-ink">
            {copy.heading}
          </h2>
          <SegmentedControl aria-label={copy.viewportLabel} value={viewport} onValueChange={(next) => setViewport(next === 'mobile' ? 'mobile' : 'desktop')}>
            <SegmentedControlItem value="desktop" className="min-h-11">
              {copy.desktop}
            </SegmentedControlItem>
            <SegmentedControlItem value="mobile" className="min-h-11">
              {copy.mobile}
            </SegmentedControlItem>
          </SegmentedControl>
        </div>

        {snapshot.noindex ? (
          <div
            data-serp-noindex-badge="true"
            role="status"
            className="rounded-[var(--radius-control)] border border-warn bg-warn-soft px-3 py-2 text-xs font-medium text-warn [overflow-wrap:anywhere]"
          >
            {copy.noindexNotice}
          </div>
        ) : null}

        {snapshot.usingDefaultDescription ? (
          <div className="rounded-[var(--radius-control)] bg-info-soft px-3 py-1.5 text-xs font-medium text-info [overflow-wrap:anywhere]">
            {copy.fallbackDescBadge}
          </div>
        ) : null}

        <div
          className={`min-w-0 space-y-1.5 rounded-[var(--radius-control)] border border-line bg-canvas p-4 ${
            viewport === 'mobile' ? 'max-w-[20rem]' : 'w-full'
          }`}
        >
          <p className="text-xs text-ink-muted [overflow-wrap:anywhere]">{snapshot.breadcrumbUrl}</p>
          <p data-serp-title="" className="text-base font-medium text-brand [overflow-wrap:anywhere]">
            {snapshot.displayTitle || copy.emptyTitlePlaceholder}
          </p>
          <p data-serp-description="" className="text-xs leading-relaxed text-ink-muted [overflow-wrap:anywhere]">
            {snapshot.displayDescription || copy.emptyDescPlaceholder}
          </p>
          <p data-serp-canonical="" className="pt-1 font-mono text-xs text-ink-subtle [overflow-wrap:anywhere]">
            {copy.canonicalPreviewLabel}
            {snapshot.canonicalUrl}
          </p>
        </div>

        {snapshot.isTitleTruncated ? (
          <p
            data-serp-warning="title-truncated"
            role="status"
            className="rounded-[var(--radius-control)] bg-warn-soft px-3 py-2 text-xs text-warn [overflow-wrap:anywhere]"
          >
            {copy.titleTruncatedAlert.replace('{count}', String(Math.max(snapshot.composedTitleLength, snapshot.rawPageTitleLength)))}
          </p>
        ) : null}

        {snapshot.isDescriptionTruncated ? (
          <p
            data-serp-warning="description-truncated"
            role="status"
            className="rounded-[var(--radius-control)] bg-warn-soft px-3 py-2 text-xs text-warn [overflow-wrap:anywhere]"
          >
            {copy.descTruncatedAlert.replace('{count}', String(Math.max(snapshot.effectiveDescriptionLength, snapshot.rawPageDescriptionLength)))}
          </p>
        ) : null}

        <p className="text-xs text-ink-subtle [overflow-wrap:anywhere]">{copy.complianceFoot}</p>
      </section>

      <section
        aria-labelledby="seo-share-preview-heading"
        className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <h2 id="seo-share-preview-heading" className="type-h3 text-ink">
          {copy.shareHeading}
        </h2>
        <div className="overflow-clip rounded-[var(--radius-control)] border border-line bg-canvas">
          <div className="flex min-h-20 items-center justify-center bg-surface-muted px-4 py-3 text-xs text-ink-muted">{copy.shareImageSlot}</div>
          <div className="space-y-1 p-3">
            <p className="text-xs font-medium uppercase tracking-wide text-ink-subtle [overflow-wrap:anywhere]">{siteDomain}</p>
            <p className="text-sm font-medium text-ink [overflow-wrap:anywhere]">{snapshot.displayTitle || copy.emptyTitlePlaceholder}</p>
            <p className="text-xs text-ink-muted [overflow-wrap:anywhere]">{copy.shareChannels}</p>
          </div>
        </div>
      </section>
    </div>
  )
}

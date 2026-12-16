'use client'

import Link from 'next/link'
import { Button } from '@/components/ui/button'
import { type DraftGenerationPhase, type GenerateErrorKind, STYLE_PREVIEW_PAGE_KEYS, type StylePreviewPageKey } from './style-preview-model'
import type { StylePreviewMessages } from './style-scheme-selector'

export interface DraftGenerationPanelProps {
  readonly copy: StylePreviewMessages
  readonly generationPhase: DraftGenerationPhase
  readonly generateErrorKind: GenerateErrorKind | null
  readonly draftShortRef: string | null
  readonly generatedPages: readonly StylePreviewPageKey[]
  readonly existingDraftPageCount: number | null
  readonly onGenerateDraft: () => void
}

export function DraftGenerationPanel({
  copy,
  generationPhase,
  generateErrorKind,
  draftShortRef,
  generatedPages,
  existingDraftPageCount,
  onGenerateDraft,
}: DraftGenerationPanelProps) {
  const isGenerating = generationPhase === 'generating'
  const hasGeneratedOnce = generationPhase === 'ai_ready' || generationPhase === 'template_fallback'
  const pagesToShow = generatedPages.length > 0 ? generatedPages : STYLE_PREVIEW_PAGE_KEYS

  return (
    <section
      aria-labelledby="draft-generation-heading"
      data-style-card="draft-generation"
      data-generation-state={generationPhase}
      className="min-w-0 space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1.5">
          <span className="inline-flex rounded-full bg-brand-soft px-2.5 py-0.5 text-xs font-medium text-brand">{copy.generation.badge}</span>
          <h2 id="draft-generation-heading" className="type-h2 text-ink">
            {copy.generation.heading}
          </h2>
          <p className="type-body text-ink-muted">{copy.generation.description}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {existingDraftPageCount !== null ? (
            <span className="rounded-full border border-line bg-canvas px-3 py-1.5 text-xs font-medium text-ink-muted">
              {copy.generation.existingDraftHint}: {existingDraftPageCount}
            </span>
          ) : null}
          <Button type="button" data-style-action="generate-draft" disabled={isGenerating} onClick={onGenerateDraft} className="ui-press-primary min-h-11">
            {isGenerating ? copy.generation.generatingAction : hasGeneratedOnce ? copy.generation.regenerateAction : copy.generation.generateAction}
          </Button>
        </div>
      </div>

      {isGenerating ? (
        <div className="flex items-center gap-3 rounded-[var(--radius-control)] border border-line bg-canvas px-4 py-3 text-xs text-ink-muted">
          <progress aria-label={copy.generation.statusGenerating} className="h-2 w-32 accent-brand" />
          <span>{copy.generation.statusGenerating}</span>
        </div>
      ) : null}

      {generationPhase === 'error' && generateErrorKind ? (
        <div
          role="alert"
          data-generate-error={generateErrorKind}
          className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-4 text-sm text-danger"
        >
          {copy.generation.errors[generateErrorKind]}
        </div>
      ) : null}

      {generationPhase === 'ai_ready' ? (
        <div role="status" data-generation-receipt="ai_ready" className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span data-ai-rewrite-status="ai_rewritten" className="inline-flex rounded-full bg-surface px-2.5 py-0.5 text-xs font-semibold text-ok">
              {copy.generation.aiReady.badge}
            </span>
            {draftShortRef ? (
              <span className="font-mono text-xs text-ink-muted">
                {copy.generation.aiReady.draftRefLabel}:{' '}
                <strong data-draft-short-ref="" className="text-ink">
                  {draftShortRef}
                </strong>
              </span>
            ) : null}
          </div>
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-ink">{copy.generation.aiReady.title}</h3>
            <p className="text-xs leading-relaxed text-ink-muted">{copy.generation.aiReady.description}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <Button asChild variant="default" className="ui-press-primary min-h-11">
              <Link href="/onboarding/preflight">{copy.nav.continueToPreflight}</Link>
            </Button>
            <Button asChild variant="outline" className="ui-press-outline min-h-11 bg-surface">
              <Link href="/editor">{copy.nav.openSiteEditor}</Link>
            </Button>
          </div>
        </div>
      ) : null}

      {generationPhase === 'template_fallback' ? (
        <div
          role="status"
          data-generation-receipt="template_fallback"
          className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-info/30 bg-info-soft p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span data-ai-rewrite-status="not_rewritten" className="inline-flex rounded-full bg-surface px-2.5 py-0.5 text-xs font-semibold text-info">
              {copy.generation.templateFallback.badge}
            </span>
            {draftShortRef ? (
              <span className="font-mono text-xs text-ink-muted">
                {copy.generation.templateFallback.draftRefLabel}:{' '}
                <strong data-draft-short-ref="" className="text-ink">
                  {draftShortRef}
                </strong>
              </span>
            ) : null}
          </div>
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-ink">{copy.generation.templateFallback.title}</h3>
            <p className="text-xs leading-relaxed text-ink-muted">{copy.generation.templateFallback.description}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <Button asChild variant="default" className="ui-press-primary min-h-11">
              <Link href="/onboarding/preflight">{copy.nav.continueToPreflight}</Link>
            </Button>
            <Button asChild variant="outline" className="ui-press-outline min-h-11 bg-surface">
              <Link href="/editor">{copy.nav.openSiteEditor}</Link>
            </Button>
          </div>
        </div>
      ) : null}

      <div className="min-w-0 space-y-2.5">
        <h3 className="text-sm font-medium text-ink">{copy.generation.pagesHeading}</h3>
        <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {pagesToShow.map((pageKey) => {
            const pageCopy = copy.generation.pages[pageKey]
            const statusTag =
              generationPhase === 'ai_ready'
                ? copy.generation.aiReady.pageReadyTag
                : generationPhase === 'template_fallback'
                  ? copy.generation.templateFallback.pageSkeletonTag
                  : copy.generation.statusIdle
            const statusClasses =
              generationPhase === 'ai_ready'
                ? 'bg-ok-soft text-ok'
                : generationPhase === 'template_fallback'
                  ? 'bg-info-soft text-info'
                  : 'bg-surface-muted text-ink-muted'

            return (
              <article
                key={pageKey}
                data-generated-page={pageKey}
                className="flex min-w-0 flex-col justify-between gap-2 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h4 className="text-xs font-semibold text-ink">{pageCopy.title}</h4>
                    <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${statusClasses}`}>{statusTag}</span>
                  </div>
                  <p className="text-xs leading-relaxed text-ink-muted">{pageCopy.desc}</p>
                </div>
              </article>
            )
          })}
        </div>
      </div>
    </section>
  )
}

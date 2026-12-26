'use client'

import Link from 'next/link'
import type { RefObject } from 'react'
import { Button } from '@/components/ui/button'
import type { ConfirmedFactPreviewItem, ContextLoadPhase, PreviewViewportKey, StyleSchemeProfile, WatermarkEvaluationResult } from './style-preview-model'
import type { StylePreviewMessages } from './style-scheme-selector'

export interface OwnPreviewContent {
  readonly companyName: string
  readonly products: readonly { readonly name: string; readonly model: string | null }[]
}

export interface StyleStageCanvasProps {
  readonly ownContent?: OwnPreviewContent | null
  readonly copy: StylePreviewMessages
  readonly activeProfile: StyleSchemeProfile
  readonly viewport: PreviewViewportKey
  readonly watermarkState: WatermarkEvaluationResult
  readonly confirmedFacts: readonly ConfirmedFactPreviewItem[]
  readonly stageMode?: 'inline' | 'zoom'
}

export function StyleStageCanvas({ copy, activeProfile, viewport, watermarkState, confirmedFacts, ownContent, stageMode = 'inline' }: StyleStageCanvasProps) {
  const isMobile = viewport === 'mobile'
  const scheme = activeProfile.scheme
  const pc = copy.stage.previewContent
  const ownName = ownContent?.companyName
  const cards = ownContent?.products.length
    ? ownContent.products.map((p, i) => ({ key: `own-${i}`, title: p.name, spec: p.model ?? '' }))
    : [
        { key: '01', title: pc.cards.oneTitle, spec: pc.cards.oneSpec },
        { key: '02', title: pc.cards.twoTitle, spec: pc.cards.twoSpec },
        { key: '03', title: pc.cards.threeTitle, spec: pc.cards.threeSpec },
      ]

  const containerClasses = isMobile
    ? 'relative mx-auto w-full min-w-0 max-w-[390px] overflow-x-clip rounded-[var(--radius-card)] border border-line-strong bg-canvas shadow-[var(--shadow-card)]'
    : 'relative w-full min-w-0 overflow-x-clip rounded-[var(--radius-card)] border border-line bg-canvas shadow-[var(--shadow-card)]'

  return (
    <div
      data-style-stage-canvas={stageMode === 'inline' ? '' : undefined}
      data-zoom-stage-canvas={stageMode === 'zoom' ? '' : undefined}
      className={containerClasses}
    >
      {watermarkState.showCanvasWatermarkOverlay ? (
        <div
          data-style-watermark-overlay={stageMode === 'inline' ? '' : undefined}
          className="pointer-events-none relative border-b border-warn/30 bg-warn-soft px-3.5 py-2 text-xs font-semibold tracking-wide text-warn"
        >
          <span data-watermark-stamp="">{copy.stage.watermarkStamp}</span>
          <span aria-hidden="true" className="ml-3 hidden font-mono text-xs opacity-75 sm:inline">
            {copy.stage.watermarkStamp}
          </span>
        </div>
      ) : null}

      <div className="min-w-0 space-y-4 p-4 sm:p-5">
        {/* Header 顶栏骨架：split (A) / centered (B) / classic (C) */}
        <div
          data-stage-header={activeProfile.layout.header}
          className={`flex min-w-0 flex-wrap items-center gap-2 rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2.5 text-xs ${
            activeProfile.layout.header === 'centered' && !isMobile ? 'justify-center' : 'justify-between'
          }`}
        >
          <span className="truncate font-semibold text-ink">{ownName ?? pc.navBrand}</span>
          <div className="flex flex-wrap items-center gap-2 text-ink-muted">
            <span>{pc.navProducts}</span>
            {!isMobile ? <span>{pc.navCapabilities}</span> : null}
            <span>{pc.navCertifications}</span>
            <span className="rounded bg-brand-soft px-2 py-0.5 font-medium text-brand">{pc.navContact}</span>
          </div>
        </div>

        {/* Hero 首屏结构：boxed (A) / split (B) / full-bleed (C) */}
        {scheme === 'A' ? (
          <div
            data-stage-hero="boxed"
            className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-line-strong bg-sidebar p-4 text-sidebar-ink sm:p-5"
          >
            <p className="text-xs font-medium uppercase tracking-wide text-sidebar-ink">{pc.heroEyebrowA}</p>
            <h3 className="type-h3 text-on-brand">{ownName ?? pc.heroTitleA}</h3>
            <p className="text-xs leading-relaxed text-sidebar-ink">{pc.heroDescA}</p>
            <div className="flex flex-wrap items-center gap-2 pt-1 text-xs">
              <span className="rounded-[var(--radius-control)] bg-brand px-3 py-1.5 font-medium text-on-brand">{pc.primaryCta}</span>
              <span className="rounded-[var(--radius-control)] border border-line bg-surface px-3 py-1.5 font-medium text-ink">{pc.secondaryCta}</span>
            </div>
          </div>
        ) : scheme === 'B' ? (
          <div
            data-stage-hero="split"
            className={`grid min-w-0 gap-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 sm:p-5 ${
              isMobile ? 'grid-cols-1' : 'grid-cols-1 md:grid-cols-2'
            }`}
          >
            <div className="min-w-0 space-y-2.5">
              <p className="text-xs font-medium text-brand">{pc.heroEyebrowB}</p>
              <h3 className="type-h3 text-ink">{ownName ?? pc.heroTitleB}</h3>
              <p className="text-xs leading-relaxed text-ink-muted">{pc.heroDescB}</p>
              <div className="flex flex-wrap items-center gap-2 pt-1 text-xs">
                <span className="rounded-[var(--radius-control)] bg-brand px-3 py-1.5 font-medium text-on-brand">{pc.primaryCta}</span>
              </div>
            </div>
            <div className="flex min-w-0 flex-col justify-between gap-2 rounded-[var(--radius-control)] border border-dashed border-line-strong bg-canvas p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-ink">{pc.visualFrameTitle}</span>
                {watermarkState.usesSamplePlaceholders ? (
                  <span data-stage-sample-badge="" className="rounded-full bg-warn-soft px-2 py-0.5 text-xs font-medium text-warn">
                    {copy.stage.sampleBadge}
                  </span>
                ) : null}
              </div>
              <p className="text-xs leading-relaxed text-ink-muted">{pc.visualFrameHint}</p>
            </div>
          </div>
        ) : (
          <div data-stage-hero="full-bleed" className="min-w-0 space-y-2.5 rounded-[var(--radius-card)] border border-line bg-brand-soft p-4 sm:p-5">
            <p className="text-xs font-semibold text-brand">{pc.heroEyebrowC}</p>
            <h3 className="type-h3 text-ink">{ownName ?? pc.heroTitleC}</h3>
            <p className="text-xs leading-relaxed text-ink-muted">{pc.heroDescC}</p>
            <div className="flex flex-wrap items-center gap-2 pt-1 text-xs">
              <span className="rounded-[var(--radius-control)] bg-brand px-3 py-1.5 font-medium text-on-brand">{pc.primaryCta}</span>
              <span className="rounded-[var(--radius-control)] border border-line bg-surface px-3 py-1.5 font-medium text-ink">{pc.secondaryCta}</span>
            </div>
          </div>
        )}

        {/* 已确认商户事实真实落位区 */}
        <div
          data-stage-confirmed-facts={stageMode === 'inline' ? '' : undefined}
          className="min-w-0 space-y-2 rounded-[var(--radius-control)] border border-line bg-surface p-3.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-semibold text-ink">{copy.stage.confirmedFactsSectionTitle}</p>
            {watermarkState.usesSamplePlaceholders ? (
              <span data-stage-sample-badge="" className="rounded-full bg-warn-soft px-2 py-0.5 text-xs font-medium text-warn">
                {copy.stage.sampleBadge}
              </span>
            ) : null}
          </div>

          {confirmedFacts.length > 0 ? (
            <dl className={`grid min-w-0 gap-2 ${isMobile ? 'grid-cols-1' : 'grid-cols-1 sm:grid-cols-2'}`}>
              {confirmedFacts.map((fact) => (
                <div key={fact.shortRef} className="min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 [overflow-wrap:anywhere]">
                  <dt className="text-xs text-ink-muted">
                    {fact.subjectLabel} · {fact.attributeLabel}
                  </dt>
                  <dd className="mt-0.5 text-xs font-semibold text-ink">{fact.valueDisplay}</dd>
                </div>
              ))}
            </dl>
          ) : (
            <p className="text-xs leading-relaxed text-ink-muted">{copy.stage.confirmedFactsEmpty}</p>
          )}
        </div>

        {/* 产品与规格卡片结构：overlay (A) / side-by-side (B) / image-top (C) */}
        <div data-stage-cards={activeProfile.layout.productCard} className="min-w-0 space-y-2">
          <p className="text-xs font-semibold text-ink">{pc.cardsSectionTitle}</p>
          <div
            className={`grid min-w-0 gap-3 ${
              isMobile ? 'grid-cols-1' : activeProfile.layout.productCard === 'side-by-side' ? 'grid-cols-1 md:grid-cols-2' : 'grid-cols-1 sm:grid-cols-3'
            }`}
          >
            {cards.map((card) => (
              <div
                key={card.key}
                className={`min-w-0 rounded-[var(--radius-control)] border border-line p-3 ${
                  activeProfile.layout.productCard === 'overlay'
                    ? 'bg-surface-muted'
                    : activeProfile.layout.productCard === 'side-by-side'
                      ? 'flex flex-col gap-2 bg-surface sm:flex-row sm:items-center'
                      : 'space-y-1.5 bg-surface'
                }`}
              >
                <div className="min-w-0 space-y-1">
                  <p className="text-xs font-semibold text-ink">{card.title}</p>
                  <p className="text-xs leading-relaxed text-ink-muted">{card.spec}</p>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Footer 底栏骨架：centered (A) / compact (B) / columns (C) */}
        <div
          data-stage-footer={activeProfile.layout.footer}
          className={`min-w-0 rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2.5 text-xs text-ink-muted ${
            activeProfile.layout.footer === 'centered' ? 'text-center' : 'text-left'
          }`}
        >
          {pc.footerSummary}
        </div>
      </div>
    </div>
  )
}

export interface StyleLayoutStageProps {
  readonly copy: StylePreviewMessages
  readonly contextPhase: ContextLoadPhase
  readonly activeProfile: StyleSchemeProfile
  readonly industryCode: string | null
  readonly targetMarkets: readonly string[]
  readonly siteLocales: readonly string[]
  readonly viewport: PreviewViewportKey
  readonly watermarkState: WatermarkEvaluationResult
  readonly confirmedCount: number | null
  readonly confirmedFacts: readonly ConfirmedFactPreviewItem[]
  readonly ownContent?: OwnPreviewContent | null
  readonly zoomTriggerRef: RefObject<HTMLButtonElement | null>
  readonly onOpenZoom: () => void
}

export function StyleLayoutStage({
  copy,
  contextPhase,
  activeProfile,
  industryCode,
  targetMarkets,
  siteLocales,
  viewport,
  watermarkState,
  confirmedCount,
  confirmedFacts,
  ownContent,
  zoomTriggerRef,
  onOpenZoom,
}: StyleLayoutStageProps) {
  const industryMap = copy.industries as Readonly<Record<string, string>>
  const resolvedIndustryKey = industryCode ?? activeProfile.industry
  const industryDisplay = industryMap[resolvedIndustryKey] ?? copy.stage.industryFallback
  const marketsDisplay = targetMarkets.length > 0 || siteLocales.length > 0 ? [...targetMarkets, ...siteLocales].join(' / ') : copy.stage.marketsFallback

  return (
    <section
      aria-labelledby="style-stage-heading"
      data-style-card="layout-stage"
      data-active-scheme={activeProfile.scheme}
      data-active-builtin-theme={activeProfile.builtinThemeId}
      data-active-viewport={viewport}
      data-watermark-active={watermarkState.showCanvasWatermarkOverlay ? 'true' : 'false'}
      data-commercial-status={watermarkState.isCommercialUnlocked ? 'unlocked' : 'preview_only'}
      className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <h2 id="style-stage-heading" className="type-h2 text-ink">
            {copy.stage.heading}
          </h2>
          <p className="type-body text-ink-muted">{copy.stage.description}</p>
        </div>

        <Button
          ref={zoomTriggerRef}
          type="button"
          variant="outline"
          data-style-action="open-zoom"
          onClick={onOpenZoom}
          className="ui-press-outline min-h-11 shrink-0"
        >
          {copy.stage.openZoomAction}
        </Button>
      </div>

      {/* 未付费/生成前水印预览诚实状态横幅（不伪造已上线或已解锁商业导出） */}
      {watermarkState.mandatoryPrepublishNotice ? (
        <div data-watermark-honesty-banner="" className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-4">
          <div className="min-w-0 space-y-1">
            <span className="inline-flex rounded-full bg-surface px-2.5 py-0.5 text-xs font-semibold text-warn">{copy.stage.honestyBanner.badge}</span>
            <h3 className="text-sm font-semibold text-ink">{copy.stage.honestyBanner.title}</h3>
            <p className="text-xs leading-relaxed text-ink-muted">{copy.stage.honestyBanner.description}</p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <Button asChild variant="outline" className="ui-press-outline min-h-11 bg-surface">
              <Link href={`/onboarding/plan-estimate?theme=${activeProfile.themeSlug}`} data-watermark-link="plan-estimate">
                {copy.stage.honestyBanner.planEstimateAction}
              </Link>
            </Button>
            <Button type="button" variant="outline" disabled data-style-action="commercial-export" className="min-h-11">
              {copy.stage.honestyBanner.exportLockedAction}
            </Button>
          </div>
        </div>
      ) : (
        <div className="rounded-[var(--radius-control)] bg-ok-soft px-3.5 py-2 text-xs font-medium text-ok">{copy.stage.honestyBanner.unlockedBadge}</div>
      )}

      {/* 画布摘要指标栏 */}
      <dl className="grid min-w-0 grid-cols-1 gap-3 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5 sm:grid-cols-2 lg:grid-cols-4">
        <div className="min-w-0">
          <dt className="text-xs text-ink-muted">{copy.stage.industryLabel}</dt>
          <dd className="mt-0.5 truncate text-sm font-semibold text-ink">{industryDisplay}</dd>
        </div>
        <div className="min-w-0">
          <dt className="text-xs text-ink-muted">{copy.stage.viewportLabel}</dt>
          <dd className="mt-0.5 truncate text-sm font-semibold text-ink">
            {viewport === 'mobile' ? copy.stage.viewportMobileValue : copy.stage.viewportDesktopValue}
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-xs text-ink-muted">{copy.stage.confirmedFactsLabel}</dt>
          <dd data-stage-confirmed-count="" className="mt-0.5 font-mono text-sm font-semibold text-ink">
            {contextPhase === 'ready' && confirmedCount !== null ? String(confirmedCount) : '—'}
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-xs text-ink-muted">{copy.stage.marketsLabel}</dt>
          <dd className="mt-0.5 truncate text-sm font-semibold text-ink">{marketsDisplay}</dd>
        </div>
      </dl>

      <StyleStageCanvas
        copy={copy}
        activeProfile={activeProfile}
        viewport={viewport}
        watermarkState={watermarkState}
        confirmedFacts={confirmedFacts}
        ownContent={ownContent}
        stageMode="inline"
      />
    </section>
  )
}

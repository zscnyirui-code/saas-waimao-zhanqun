'use client'

// Figma 7mr9fvY1SlHWP3QUu2ndvK [312:169828]：
// CT/D.vsource、CT/D.pack、CT/D.packdone、CT/D.expired、CT/D.private、CT/D.hist 及其手机态 CT/M.*。
// 全部由真实产品状态数据驱动，零虚构数据、零原型演示文案、全量走 Tokens v2，桌面 1440 与手机 390 无溢出。
import { Button } from '@/components/ui/button'
import { DataRow } from '@/components/ui/data-row'
import { getProductContentStateCopy, type ProductContentStateKind } from './products-content-messages'

export type ProductContentStateData =
  | {
      kind: 'variant_source_required'
      seriesSku: string
      candidateVariantLabel: string
      unverifiedFields: string
      publicStatusOverride?: string
    }
  | {
      kind: 'packaging_fields'
      sku: string
      dimensionsMm: string | null
      weightsKg: string | null
      cartonLoad: string | null
      hsAndOrigin: string | null
    }
  | {
      kind: 'packaging_saved'
      sku: string
      cartonRecordSummary: string
      publicResultSummary: string
      nextStepHint: string
    }
  | {
      kind: 'price_expired'
      sku: string
      expiredAtIso?: string
      buyerVisibleLabel?: string
      hiddenFieldsSummary?: string
      quoteHistoryPolicy?: string
    }
  | {
      kind: 'price_private'
      sku: string
      publicStatusOverride?: string
      internalStatusOverride?: string
      republishRuleOverride?: string
    }
  | {
      kind: 'version_compare'
      sku: string
      currentVersion: string
      currentSummary: string
      previousVersion: string
      previousSummary: string
      preservedNote?: string
      publicRiskNote?: string
    }

export interface ProductsContentStatePanelProps {
  locale: string
  data: ProductContentStateData
  onKeepCandidate?: () => void
  onViewBatchThreshold?: () => void
  onSaveDraft?: () => void
  onBackToSpecs?: () => void
  onBackToProduct?: () => void
  onAttachSource?: () => void
  onAddPriceEvidence?: () => void
  onBackToPricing?: () => void
  onCompareVersions?: () => void
  onPreviewRestore?: () => void
  onPreviewSpecSheet?: () => void
}

function getBadgeInfo(kind: ProductContentStateKind, badges: ReturnType<typeof getProductContentStateCopy>['badges']): { label: string; toneClass: string } {
  switch (kind) {
    case 'variant_source_required':
      return { label: badges.pendingReview, toneClass: 'border-warn/30 bg-warn-soft text-warn' }
    case 'packaging_fields':
      return { label: badges.draft, toneClass: 'border-line bg-surface-muted text-ink-muted' }
    case 'packaging_saved':
      return { label: badges.saved, toneClass: 'border-success/30 bg-success-soft text-success' }
    case 'price_expired':
      return { label: badges.expired, toneClass: 'border-warn/30 bg-warn-soft text-warn' }
    case 'price_private':
      return { label: badges.private, toneClass: 'border-line bg-surface-muted text-ink-muted' }
    case 'version_compare':
      return { label: badges.compare, toneClass: 'border-brand/30 bg-brand-soft text-brand' }
  }
}

export function ProductsContentStatePanel({
  locale,
  data,
  onKeepCandidate,
  onViewBatchThreshold,
  onSaveDraft,
  onBackToSpecs,
  onBackToProduct,
  onAttachSource,
  onAddPriceEvidence,
  onBackToPricing,
  onCompareVersions,
  onPreviewRestore,
  onPreviewSpecSheet,
}: ProductsContentStatePanelProps) {
  const copy = getProductContentStateCopy(locale)
  const badge = getBadgeInfo(data.kind, copy.badges)
  const boundaryText =
    data.kind === 'variant_source_required' || data.kind === 'packaging_fields' || data.kind === 'packaging_saved'
      ? copy.boundaries.specsAndPackaging
      : copy.boundaries.pricingAndHistory

  const stateMeta = copy.states[data.kind]
  const skuCode = data.kind === 'variant_source_required' ? data.seriesSku : data.sku
  const liveRole = data.kind === 'packaging_saved' ? 'status' : undefined

  return (
    <section
      data-product-content-state={data.kind}
      aria-label={stateMeta.title}
      className="min-w-0 grid grid-cols-1 gap-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] sm:p-5 lg:grid-cols-[minmax(0,1fr)_280px]"
    >
      <div className="min-w-0 space-y-4">
        <header className="flex flex-wrap items-start justify-between gap-2 border-b border-line pb-3">
          <div className="min-w-0 flex-1 space-y-1">
            <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">
              {copy.sectionLabel} · {skuCode}
            </p>
            <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">{stateMeta.title}</h2>
            <p role={liveRole} className="type-body text-ink-muted [overflow-wrap:anywhere]">
              {stateMeta.description}
            </p>
          </div>
          <span className={`inline-flex shrink-0 items-center rounded-[var(--radius-pill)] border px-2.5 py-1 type-caption font-medium ${badge.toneClass}`}>
            {badge.label}
          </span>
        </header>

        <div className="min-w-0 space-y-2.5 [overflow-wrap:anywhere]">
          {data.kind === 'variant_source_required' ? (
            <>
              <DataRow label={copy.states.variant_source_required.fields.seriesSku} value={data.seriesSku} />
              <DataRow label={copy.states.variant_source_required.fields.candidateVariant} value={data.candidateVariantLabel} />
              <DataRow label={copy.states.variant_source_required.fields.unverifiedFields} value={data.unverifiedFields} />
              <DataRow
                label={copy.states.variant_source_required.fields.publicStatus}
                value={data.publicStatusOverride ?? copy.states.variant_source_required.publicStatusValue}
              />
            </>
          ) : null}

          {data.kind === 'packaging_fields' ? (
            <>
              <DataRow label={copy.states.packaging_fields.fields.dimensions} value={data.dimensionsMm ?? copy.states.packaging_fields.defaults.dimensions} />
              <DataRow label={copy.states.packaging_fields.fields.weights} value={data.weightsKg ?? copy.states.packaging_fields.defaults.weights} />
              <DataRow label={copy.states.packaging_fields.fields.cartonLoad} value={data.cartonLoad ?? copy.states.packaging_fields.defaults.cartonLoad} />
              <DataRow label={copy.states.packaging_fields.fields.hsAndOrigin} value={data.hsAndOrigin ?? copy.states.packaging_fields.defaults.hsAndOrigin} />
            </>
          ) : null}

          {data.kind === 'packaging_saved' ? (
            <>
              <DataRow label={copy.states.packaging_saved.fields.sku} value={data.sku} />
              <DataRow label={copy.states.packaging_saved.fields.cartonRecord} value={data.cartonRecordSummary} />
              <DataRow label={copy.states.packaging_saved.fields.publicResult} value={data.publicResultSummary} />
              <DataRow label={copy.states.packaging_saved.fields.nextStep} value={data.nextStepHint} />
            </>
          ) : null}

          {data.kind === 'price_expired' ? (
            <>
              <DataRow label={copy.states.price_expired.fields.sku} value={data.sku} />
              {data.expiredAtIso ? (
                <DataRow
                  label={copy.states.price_expired.fields.expiredAt}
                  value={
                    <time dateTime={data.expiredAtIso} className="tabular-nums">
                      {data.expiredAtIso.slice(0, 10)}
                    </time>
                  }
                />
              ) : null}
              <DataRow label={copy.states.price_expired.fields.buyerVisible} value={data.buyerVisibleLabel ?? copy.states.price_expired.buyerVisibleValue} />
              <DataRow label={copy.states.price_expired.fields.hiddenFields} value={data.hiddenFieldsSummary ?? copy.states.price_expired.hiddenFieldsValue} />
              <DataRow label={copy.states.price_expired.fields.quoteHistory} value={data.quoteHistoryPolicy ?? copy.states.price_expired.quoteHistoryValue} />
            </>
          ) : null}

          {data.kind === 'price_private' ? (
            <>
              <DataRow label={copy.states.price_private.fields.scope} value={data.sku} />
              <DataRow label={copy.states.price_private.fields.publicStatus} value={data.publicStatusOverride ?? copy.states.price_private.publicStatusValue} />
              <DataRow
                label={copy.states.price_private.fields.internalStatus}
                value={data.internalStatusOverride ?? copy.states.price_private.internalStatusValue}
              />
              <DataRow
                label={copy.states.price_private.fields.republishRule}
                value={data.republishRuleOverride ?? copy.states.price_private.republishRuleValue}
              />
            </>
          ) : null}

          {data.kind === 'version_compare' ? (
            <>
              <DataRow label={`${copy.states.version_compare.fields.currentVersion} (${data.currentVersion})`} value={data.currentSummary} />
              <DataRow label={`${copy.states.version_compare.fields.previousVersion} (${data.previousVersion})`} value={data.previousSummary} />
              <DataRow label={copy.states.version_compare.fields.preserved} value={data.preservedNote ?? copy.states.version_compare.preservedValue} />
              <DataRow label={copy.states.version_compare.fields.publicRisk} value={data.publicRiskNote ?? copy.states.version_compare.publicRiskValue} />
            </>
          ) : null}
        </div>

        <div className="min-w-0 space-y-2 border-t border-line pt-3">
          <p className="type-caption font-medium text-ink-muted">{copy.actionsHeading}</p>
          <div className="flex flex-wrap items-center gap-2">
            {data.kind === 'variant_source_required' ? (
              <>
                <Button type="button" variant="default" className="min-h-11 max-w-full whitespace-normal" disabled={!onKeepCandidate} onClick={onKeepCandidate}>
                  {copy.states.variant_source_required.primaryAction}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11 max-w-full whitespace-normal"
                  disabled={!onViewBatchThreshold}
                  onClick={onViewBatchThreshold}
                >
                  {copy.states.variant_source_required.secondaryAction}
                </Button>
              </>
            ) : null}

            {data.kind === 'packaging_fields' ? (
              <>
                <Button type="button" variant="default" className="min-h-11 max-w-full whitespace-normal" disabled={!onSaveDraft} onClick={onSaveDraft}>
                  {copy.states.packaging_fields.primaryAction}
                </Button>
                <Button type="button" variant="outline" className="min-h-11 max-w-full whitespace-normal" disabled={!onBackToSpecs} onClick={onBackToSpecs}>
                  {copy.states.packaging_fields.secondaryAction}
                </Button>
              </>
            ) : null}

            {data.kind === 'packaging_saved' ? (
              <>
                <Button type="button" variant="default" className="min-h-11 max-w-full whitespace-normal" disabled={!onBackToProduct} onClick={onBackToProduct}>
                  {copy.states.packaging_saved.primaryAction}
                </Button>
                <Button type="button" variant="outline" className="min-h-11 max-w-full whitespace-normal" disabled={!onAttachSource} onClick={onAttachSource}>
                  {copy.states.packaging_saved.secondaryAction}
                </Button>
              </>
            ) : null}

            {data.kind === 'price_expired' ? (
              <>
                <Button
                  type="button"
                  variant="default"
                  className="min-h-11 max-w-full whitespace-normal"
                  disabled={!onAddPriceEvidence}
                  onClick={onAddPriceEvidence}
                >
                  {copy.states.price_expired.primaryAction}
                </Button>
                <Button type="button" variant="outline" className="min-h-11 max-w-full whitespace-normal" disabled={!onBackToPricing} onClick={onBackToPricing}>
                  {copy.states.price_expired.secondaryAction}
                </Button>
              </>
            ) : null}

            {data.kind === 'price_private' ? (
              <>
                <Button type="button" variant="default" className="min-h-11 max-w-full whitespace-normal" disabled={!onBackToPricing} onClick={onBackToPricing}>
                  {copy.states.price_private.primaryAction}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11 max-w-full whitespace-normal"
                  disabled={!onCompareVersions}
                  onClick={onCompareVersions}
                >
                  {copy.states.price_private.secondaryAction}
                </Button>
              </>
            ) : null}

            {data.kind === 'version_compare' ? (
              <>
                <Button
                  type="button"
                  variant="default"
                  className="min-h-11 max-w-full whitespace-normal"
                  disabled={!onPreviewRestore}
                  onClick={onPreviewRestore}
                >
                  {copy.states.version_compare.primaryAction}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11 max-w-full whitespace-normal"
                  disabled={!onPreviewSpecSheet}
                  onClick={onPreviewSpecSheet}
                >
                  {copy.states.version_compare.secondaryAction}
                </Button>
                <Button type="button" variant="outline" className="min-h-11 max-w-full whitespace-normal" disabled={!onBackToProduct} onClick={onBackToProduct}>
                  {copy.states.version_compare.tertiaryAction}
                </Button>
              </>
            ) : null}
          </div>
        </div>
      </div>

      <aside className="min-w-0 space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
        <h3 className="type-body-strong text-ink">{copy.contextHeading}</h3>
        <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{boundaryText}</p>
      </aside>
    </section>
  )
}

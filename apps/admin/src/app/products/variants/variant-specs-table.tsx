'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import { useId } from 'react'
import { Button } from '@/components/ui/button'
import type zhCN from './messages.zh-CN.json'
import {
  containsRawUuid,
  evaluateVariantPublishGate,
  redactRawUuid,
  VARIANT_SPEC_SOURCE_KINDS,
  type VariantSpecEntry,
  type VariantSpecSourceKind,
  type VariantViewStage,
  type VariantWorkbenchItem,
} from './variant-price-validity-model'

const CJK_TEST_RE = /[\u4e00-\u9fff]/

export interface VariantSpecsTableProps {
  readonly locale: EnabledAdminLocale
  readonly copy: typeof zhCN
  readonly viewStage: VariantViewStage
  readonly variants: readonly VariantWorkbenchItem[]
  readonly activeVariantRef: string
  readonly onSelectVariant: (variantRef: string) => void
  readonly onUpdateSpecSource: (attributeKey: string, nextSourceKind: VariantSpecSourceKind) => void
  readonly onUpdateSpecSourceRef: (attributeKey: string, nextSourceRef: string) => void
  readonly onTogglePublicListing: () => void
  /** 后台真实型号：系统不保存规格来源和型号级上架，只读展示 */
  readonly storedOnly?: boolean
}

function getSourceBadgeClass(kind: VariantSpecSourceKind): string {
  switch (kind) {
    case 'TEST_REPORT':
      return 'border-success/30 bg-success-soft text-success'
    case 'FACTORY_MEASURED':
      return 'border-brand/30 bg-brand-soft text-brand'
    case 'CONFIRMED_FACT':
      return 'border-brand/30 bg-brand-soft text-brand'
    case 'MISSING':
      return 'border-warn/30 bg-warn-soft text-warn'
  }
}

function resolveSpecLabel(spec: VariantSpecEntry, locale: EnabledAdminLocale): string {
  if (locale === 'en') {
    return CJK_TEST_RE.test(spec.labelEn) ? spec.attributeKey : spec.labelEn
  }
  return spec.labelZh
}

function resolveSpecValue(spec: VariantSpecEntry, locale: EnabledAdminLocale): string {
  if (locale === 'en') {
    return CJK_TEST_RE.test(spec.valueEn) ? '—' : spec.valueEn
  }
  return spec.valueZh
}

function resolveVariantTitle(variant: VariantWorkbenchItem, locale: EnabledAdminLocale): string {
  if (locale === 'en') {
    return CJK_TEST_RE.test(variant.titleEn) ? variant.modelNo : variant.titleEn
  }
  return variant.titleZh
}

export function VariantSpecsTable({
  locale,
  copy,
  viewStage,
  variants,
  activeVariantRef,
  onSelectVariant,
  onUpdateSpecSource,
  onUpdateSpecSourceRef,
  onTogglePublicListing,
  storedOnly = false,
}: VariantSpecsTableProps) {
  const baseId = useId()
  const captionId = `${baseId}-table-caption`
  const activeVariant = variants.find((v) => v.variantRef === activeVariantRef) ?? variants[0]

  if (!activeVariant) {
    return (
      <section className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
        <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">{copy.specs.panelTitle}</h2>
        <p role="status" className="mt-3 type-body text-ink-muted [overflow-wrap:anywhere]">
          {copy.liveSync.emptyVariants}
        </p>
      </section>
    )
  }

  const gate = evaluateVariantPublishGate(activeVariant)
  const missingLabels = activeVariant.specs
    .filter((s) => gate.missingSourceKeys.includes(s.attributeKey) || gate.missingRequiredPackKeys.includes(s.attributeKey))
    .map((s) => resolveSpecLabel(s, locale))

  const gateBadgeClass = gate.status === 'READY_FOR_PUBLIC' ? 'border-success/30 bg-success-soft text-success' : 'border-warn/30 bg-warn-soft text-warn'
  const gateBadgeText =
    gate.status === 'READY_FOR_PUBLIC'
      ? copy.specs.gateReadyBadge
      : gate.status === 'BLOCKED_NO_SPECS'
        ? copy.specs.gateNoSpecsBadge
        : copy.specs.gateBlockedBadge

  return (
    <section
      data-active-view-stage={viewStage}
      aria-labelledby={`${baseId}-specs-heading`}
      className="min-w-0 space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] sm:p-5"
    >
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-line pb-4">
        <div className="min-w-0 flex-1 space-y-1">
          <h2 id={`${baseId}-specs-heading`} className="type-h2 text-ink [overflow-wrap:anywhere]">
            {copy.specs.panelTitle}
          </h2>
          <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{viewStage === 'CATALOG' ? copy.stage.catalogNote : copy.stage.draftNote}</p>
        </div>
        {storedOnly ? null : (
          <span
            data-variant-gate-status={gate.status}
            className={`inline-flex shrink-0 items-center rounded-[var(--radius-pill)] border px-3 py-1 type-caption font-medium ${gateBadgeClass}`}
          >
            {gateBadgeText}
          </span>
        )}
      </header>

      {/* 型号（SKU）切换条 */}
      <div className="min-w-0 space-y-2">
        <p className="type-caption font-medium text-ink-muted">{copy.specs.variantGroupLabel}</p>
        <div className="flex flex-wrap gap-2">
          {variants.map((v) => {
            const selected = v.variantRef === activeVariant.variantRef
            const itemGate = evaluateVariantPublishGate(v)
            return (
              <button
                key={v.variantRef}
                type="button"
                data-variant-select={v.variantRef}
                aria-pressed={selected}
                onClick={() => onSelectVariant(v.variantRef)}
                className={`inline-flex min-h-11 max-w-full items-center gap-2 rounded-[var(--radius-control)] border px-3.5 py-2 text-left text-sm font-medium transition-colors [overflow-wrap:anywhere] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand ${
                  selected ? 'border-brand bg-brand-soft text-ink' : 'border-line bg-canvas text-ink-muted hover:text-ink'
                }`}
              >
                <span className="font-mono tabular-nums">{v.sku}</span>
                <span className="text-xs text-ink-muted">· {resolveVariantTitle(v, locale)}</span>
                {storedOnly ? null : (
                  <span
                    className={`inline-flex items-center rounded-[var(--radius-pill)] border px-2 py-0.5 text-xs ${
                      itemGate.canPublishPublicly ? 'border-success/30 bg-success-soft text-success' : 'border-warn/30 bg-warn-soft text-warn'
                    }`}
                  >
                    {itemGate.verifiedCount}/{itemGate.totalCount}
                  </span>
                )}
              </button>
            )
          })}
        </div>
      </div>

      {/* 当前型号元数据概览 */}
      <dl className="grid grid-cols-1 gap-3 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5 text-sm sm:grid-cols-3">
        <div className="min-w-0">
          <dt className="type-caption text-ink-muted">{copy.specs.skuLabel}</dt>
          <dd className="mt-0.5 font-mono font-medium text-ink [overflow-wrap:anywhere]">{activeVariant.sku}</dd>
        </div>
        <div className="min-w-0">
          <dt className="type-caption text-ink-muted">{copy.specs.modelNoLabel}</dt>
          <dd className="mt-0.5 font-medium text-ink [overflow-wrap:anywhere]">{activeVariant.modelNo}</dd>
        </div>
        {storedOnly ? null : (
          <div className="min-w-0">
            <dt className="type-caption text-ink-muted">{copy.specs.verifiedProgress}</dt>
            <dd className="mt-0.5 font-medium tabular-nums text-ink">
              {gate.verifiedCount} / {gate.totalCount} ({activeVariant.variantRef})
            </dd>
          </div>
        )}
      </dl>

      {/* 无来源标记阻断公开上架告警与明确双语引导 */}
      {!gate.canPublishPublicly ? (
        <div
          role="alert"
          data-publish-gate-blocked="true"
          className="min-w-0 space-y-2 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-4 text-sm text-ink"
        >
          <p className="font-semibold text-ink [overflow-wrap:anywhere]">{storedOnly ? copy.specs.storedNotice : copy.specs.blockedAlertTitle}</p>
          {storedOnly ? null : gate.status === 'BLOCKED_NO_SPECS' ? (
            <p className="text-ink-muted [overflow-wrap:anywhere]">{copy.specs.noSpecsGuidance}</p>
          ) : (
            <>
              <p className="text-ink-muted [overflow-wrap:anywhere]">{copy.specs.blockedAlertGuidance}</p>
              <ul className="list-disc space-y-1 pl-5 font-medium text-ink [overflow-wrap:anywhere]">
                {missingLabels.map((lbl) => (
                  <li key={lbl}>{lbl}</li>
                ))}
              </ul>
            </>
          )}
        </div>
      ) : null}

      {/* 桌面端语义化表格（MWG responsive-table：section 命名区域 + caption + scope=col/row） */}
      {activeVariant.specs.length > 0 ? (
        <>
          <section
            aria-labelledby={captionId}
            className="hidden min-w-0 max-w-full overflow-x-auto rounded-[var(--radius-control)] border border-line bg-surface md:block"
          >
            <table className="w-full border-collapse text-left text-sm">
              <caption id={captionId} className="sr-only">
                {copy.specs.tableCaption} ({activeVariant.sku})
              </caption>
              <thead className="border-b border-line bg-surface-muted text-xs font-medium text-ink-muted">
                <tr>
                  <th scope="col" className="px-3.5 py-3">
                    {copy.specs.columns.attribute}
                  </th>
                  <th scope="col" className="px-3.5 py-3">
                    {copy.specs.columns.value}
                  </th>
                  {storedOnly ? null : (
                    <th scope="col" className="px-3.5 py-3">
                      {copy.specs.columns.sourceKind}
                    </th>
                  )}
                  {storedOnly ? null : (
                    <th scope="col" className="px-3.5 py-3">
                      {copy.specs.columns.sourceRef}
                    </th>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {activeVariant.specs.map((spec) => {
                  const selectId = `${baseId}-desk-src-${spec.attributeKey}`
                  const refInputId = `${baseId}-desk-ref-${spec.attributeKey}`
                  const specLabel = resolveSpecLabel(spec, locale)
                  const safeRefValue = spec.sourceRef === null ? '' : containsRawUuid(spec.sourceRef) ? redactRawUuid(spec.sourceRef, 'SRC') : spec.sourceRef
                  return (
                    <tr key={spec.attributeKey} className="align-top">
                      <th scope="row" className="px-3.5 py-3 font-medium text-ink">
                        <div className="space-y-1 [overflow-wrap:anywhere]">
                          <span>{specLabel}</span>
                          {storedOnly ? null : (
                            <div>
                              <span
                                className={`inline-flex items-center rounded-[var(--radius-pill)] border px-2 py-0.5 text-xs ${
                                  spec.requiredByPack ? 'border-brand/30 bg-brand-soft text-brand' : 'border-line bg-surface-muted text-ink-muted'
                                }`}
                              >
                                {spec.requiredByPack ? copy.specs.requiredBadge : copy.specs.optionalBadge}
                              </span>
                            </div>
                          )}
                        </div>
                      </th>
                      <td className="px-3.5 py-3 font-medium tabular-nums text-ink [overflow-wrap:anywhere]">{resolveSpecValue(spec, locale)}</td>
                      {storedOnly ? null : (
                        <>
                          <td className="px-3.5 py-3">
                            <div className="space-y-1.5">
                              <label htmlFor={selectId} className="sr-only">
                                {copy.specs.columns.sourceKind} · {specLabel}
                              </label>
                              <select
                                id={selectId}
                                name={`sourceKind_${spec.attributeKey}`}
                                data-spec-source-select={spec.attributeKey}
                                aria-invalid="false"
                                value={spec.sourceKind}
                                onChange={(e) => onUpdateSpecSource(spec.attributeKey, e.target.value as VariantSpecSourceKind)}
                                className="min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
                              >
                                {VARIANT_SPEC_SOURCE_KINDS.map((kind) => (
                                  <option key={kind} value={kind}>
                                    {copy.specs.sourceLabels[kind]}
                                  </option>
                                ))}
                              </select>
                              <span
                                data-source-badge={spec.sourceKind}
                                className={`inline-flex items-center rounded-[var(--radius-pill)] border px-2.5 py-0.5 text-xs font-medium ${getSourceBadgeClass(spec.sourceKind)}`}
                              >
                                {copy.specs.sourceLabels[spec.sourceKind]}
                              </span>
                            </div>
                          </td>
                          <td className="px-3.5 py-3">
                            <label htmlFor={refInputId} className="sr-only">
                              {copy.specs.columns.sourceRef} · {specLabel}
                            </label>
                            <input
                              id={refInputId}
                              type="text"
                              name={`sourceRef_${spec.attributeKey}`}
                              value={safeRefValue}
                              placeholder={copy.specs.sourceRefPlaceholder}
                              autoCorrect="off"
                              autoCapitalize="none"
                              spellCheck={false}
                              aria-invalid="false"
                              onChange={(e) => onUpdateSpecSourceRef(spec.attributeKey, e.target.value)}
                              className="min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 font-mono text-sm text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
                            />
                          </td>
                        </>
                      )}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </section>

          {/* 390px 移动端堆叠卡片视图（零横向溢出、全部触控控件 >= 44px） */}
          <div data-mobile-spec-cards="" className="min-w-0 space-y-3 md:hidden">
            {activeVariant.specs.map((spec) => {
              const mobSelectId = `${baseId}-mob-src-${spec.attributeKey}`
              const mobRefId = `${baseId}-mob-ref-${spec.attributeKey}`
              const specLabel = resolveSpecLabel(spec, locale)
              const safeRefValue = spec.sourceRef === null ? '' : containsRawUuid(spec.sourceRef) ? redactRawUuid(spec.sourceRef, 'SRC') : spec.sourceRef
              return (
                <article key={spec.attributeKey} className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <h3 className="type-body-strong min-w-0 flex-1 text-ink [overflow-wrap:anywhere]">{specLabel}</h3>
                    {storedOnly ? null : (
                      <span
                        className={`inline-flex shrink-0 items-center rounded-[var(--radius-pill)] border px-2.5 py-0.5 text-xs font-medium ${getSourceBadgeClass(spec.sourceKind)}`}
                      >
                        {copy.specs.sourceLabels[spec.sourceKind]}
                      </span>
                    )}
                  </div>

                  <dl className="min-w-0 space-y-1 text-sm">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <dt className="text-ink-muted">{copy.specs.columns.value}</dt>
                      <dd className="font-medium tabular-nums text-ink [overflow-wrap:anywhere]">{resolveSpecValue(spec, locale)}</dd>
                    </div>
                  </dl>

                  {storedOnly ? null : (
                    <div className="min-w-0 space-y-2">
                      <div className="min-w-0 space-y-1">
                        <label htmlFor={mobSelectId} className="block text-xs font-medium text-ink-muted">
                          {copy.specs.columns.sourceKind}
                        </label>
                        <select
                          id={mobSelectId}
                          name={`mob_sourceKind_${spec.attributeKey}`}
                          aria-invalid="false"
                          value={spec.sourceKind}
                          onChange={(e) => onUpdateSpecSource(spec.attributeKey, e.target.value as VariantSpecSourceKind)}
                          className="min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
                        >
                          {VARIANT_SPEC_SOURCE_KINDS.map((kind) => (
                            <option key={kind} value={kind}>
                              {copy.specs.sourceLabels[kind]}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="min-w-0 space-y-1">
                        <label htmlFor={mobRefId} className="block text-xs font-medium text-ink-muted">
                          {copy.specs.columns.sourceRef}
                        </label>
                        <input
                          id={mobRefId}
                          type="text"
                          name={`mob_sourceRef_${spec.attributeKey}`}
                          value={safeRefValue}
                          placeholder={copy.specs.sourceRefPlaceholder}
                          autoCorrect="off"
                          autoCapitalize="none"
                          spellCheck={false}
                          aria-invalid="false"
                          onChange={(e) => onUpdateSpecSourceRef(spec.attributeKey, e.target.value)}
                          className="min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 font-mono text-sm text-ink"
                        />
                      </div>
                    </div>
                  )}
                </article>
              )
            })}
          </div>
        </>
      ) : null}

      {/* 公开上架动作栏（无来源标记时严格阻断按钮） */}
      {storedOnly ? null : (
        <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
          <p className="type-caption font-medium text-ink-muted [overflow-wrap:anywhere]">
            {activeVariant.publicListed && gate.canPublishPublicly ? copy.specs.publicListedActive : copy.specs.publicListedHeld}
          </p>
          <Button
            type="button"
            variant={activeVariant.publicListed && gate.canPublishPublicly ? 'outline' : 'default'}
            data-action="publish-variant"
            disabled={!gate.canPublishPublicly}
            onClick={onTogglePublicListing}
            className="min-h-11 max-w-full whitespace-normal"
          >
            {activeVariant.publicListed && gate.canPublishPublicly ? copy.specs.unpublishAction : copy.specs.publishAction}
          </Button>
        </footer>
      )}
    </section>
  )
}

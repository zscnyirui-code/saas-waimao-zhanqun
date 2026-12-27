'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { unconfirmedSpecsText } from '@/lib/product-listing-refusal'
import { cn } from '@/lib/utils'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import {
  buildInitialContentStateSkus,
  buildProductContentWorkspaceContext,
  type ChangedDiffKind,
  type ContentValidityState,
  computeVersionDiffs,
  evaluatePackagingSpecs,
  evaluatePublicSwitchGate,
  evaluateSpecSourceGate,
  evaluateValidityStatus,
  extendValidUntilIso,
  isSensitiveClaimCategory,
  type ProductContentSkuRecord,
  type ProductContentWorkspaceContext,
  type ProductHistory,
  type PublicSwitchBlockReason,
  restoreDraftFromPublished,
  type SpecSourceStatus,
  sanitizeFreeTextUuids,
  sanitizeSkuRecordForDisplay,
} from './product-content-model'
import { ProductContentRestoreDialog } from './product-content-restore-dialog'
import { ProductVersionHistory } from './product-version-history'

export interface ProductContentWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly initialContext?: ProductContentWorkspaceContext
  readonly referenceDateIso?: string
  readonly initialSkus?: readonly ProductContentSkuRecord[]
  readonly initialReadOnly?: boolean
  /** 数据来自本租户的产品：只提交能落库的字段，任何失败都按失败显示 */
  readonly live?: boolean
  /** 实时页每个产品的较早版本（按 apiTargetId） */
  readonly histories?: Readonly<Record<string, ProductHistory>>
  readonly enableLiveFetch?: boolean
}

type SaveFeedbackState = 'idle' | 'saving' | 'saved' | 'error'

function getSourceStatusBadgeClass(status: SpecSourceStatus): string {
  switch (status) {
    case 'VERIFIED_FACT':
      return 'border-ok/30 bg-ok-soft text-ok'
    case 'MANUAL_PENDING_EVIDENCE':
      return 'border-warn/30 bg-warn-soft text-warn'
    case 'MISSING':
      return 'border-danger/30 bg-danger-soft text-danger'
  }
}

function getValidityBadgeClass(state: ContentValidityState): string {
  switch (state) {
    case 'NORMAL':
      return 'border-ok/30 bg-ok-soft text-ok'
    case 'EXPIRING_SOON':
      return 'border-warn/30 bg-warn-soft text-warn'
    case 'EXPIRED':
      return 'border-danger/30 bg-danger-soft text-danger'
  }
}

function getDiffBadgeClass(kind: ChangedDiffKind): string {
  switch (kind) {
    case 'ADDED':
      return 'border-ok/30 bg-ok-soft text-ok'
    case 'MODIFIED':
      return 'border-brand/30 bg-brand-soft text-brand'
    case 'REMOVED':
      return 'border-danger/30 bg-danger-soft text-danger'
  }
}

const NEVER_PUBLISHED = '—'

export function ProductContentWorkbench({
  locale,
  initialContext,
  referenceDateIso = '2026-12-17',
  initialSkus,
  initialReadOnly = false,
  enableLiveFetch = false,
  live = false,
  histories,
}: ProductContentWorkbenchProps) {
  const reactId = useId()
  const draftNoteInputId = `draft-note-${reactId}`
  const copy = locale === 'en' ? enMessages : zhMessages
  // 实时页的这个开关写的是 price_display：只决定买家站显不显示价格，商品是否公开由上架状态决定
  const visibility = live ? { ...copy.visibility, ...copy.liveVisibility } : copy.visibility

  const workspaceContext = useMemo(
    () =>
      initialContext
        ? buildProductContentWorkspaceContext({
            rawTenantId: initialContext.workspaceRef,
            rawUserId: initialContext.operatorRef,
            readOnly: initialContext.readOnly || initialReadOnly,
          })
        : buildProductContentWorkspaceContext({ readOnly: initialReadOnly }),
    [initialContext, initialReadOnly],
  )

  const [skus, setSkus] = useState<readonly ProductContentSkuRecord[]>(() => {
    const source = initialSkus && initialSkus.length > 0 ? initialSkus : buildInitialContentStateSkus(referenceDateIso)
    return source.map((record) => sanitizeSkuRecordForDisplay(record))
  })
  // 型号可能重复，按产品本身的标识选中与写回
  const [selectedId, setSelectedId] = useState<string>(() => skus[0]?.apiTargetId ?? '')
  const [isReadOnly, setIsReadOnly] = useState<boolean>(() => Boolean(initialReadOnly || initialContext?.readOnly))
  const [saveState, setSaveState] = useState<SaveFeedbackState>('idle')
  const [saveRefusal, setSaveRefusal] = useState<string | null>(null)
  const [visibilityBlockedReasons, setVisibilityBlockedReasons] = useState<readonly PublicSwitchBlockReason[]>([])
  const [restoreDialogOpen, setRestoreDialogOpen] = useState<boolean>(false)

  const inFlightSaveRef = useRef<boolean>(false)

  useEffect(() => {
    setIsReadOnly(Boolean(initialReadOnly || initialContext?.readOnly))
  }, [initialReadOnly, initialContext?.readOnly])

  useEffect(() => {
    if (!enableLiveFetch) return
    let cancelled = false

    const checkLivePermission = async () => {
      try {
        const res = await fetch('/api/merchant/products', { method: 'GET', cache: 'no-store' })
        if (!cancelled && res.status === 403) {
          setIsReadOnly(true)
        }
      } catch {
        // 本地无远端连接时保持内置商品状态数据检视
      }
    }

    void checkLivePermission()
    return () => {
      cancelled = true
    }
  }, [enableLiveFetch])

  const activeSku = useMemo(() => {
    return skus.find((item) => item.apiTargetId === selectedId) ?? skus[0] ?? null
  }, [skus, selectedId])

  const updateActiveSku = useCallback(
    (updater: (current: ProductContentSkuRecord) => ProductContentSkuRecord) => {
      if (isReadOnly || !activeSku) return
      setSkus((prev) =>
        prev.map((item) => {
          if (item.apiTargetId !== activeSku.apiTargetId) return item
          return sanitizeSkuRecordForDisplay(updater(item))
        }),
      )
    },
    [activeSku, isReadOnly],
  )

  const handleSelectSku = (id: string) => {
    setSelectedId(id)
    setVisibilityBlockedReasons([])
    if (saveState === 'saved') {
      setSaveState('idle')
    }
  }

  const handleExtendValidity = () => {
    if (isReadOnly || inFlightSaveRef.current || !activeSku) return
    const nextDate = extendValidUntilIso(activeSku.validUntil, referenceDateIso, 30)
    updateActiveSku((curr) => ({
      ...curr,
      validUntil: nextDate,
      lifecycleState: 'ACTIVE',
    }))
    setVisibilityBlockedReasons([])
  }

  const handleUnpublishToDraft = () => {
    if (isReadOnly || inFlightSaveRef.current || !activeSku) return
    updateActiveSku((curr) => ({
      ...curr,
      lifecycleState: 'DRAFT_OFFLINE',
      visibilityScope: 'INTERNAL_QUOTE_ONLY',
    }))
    setVisibilityBlockedReasons([])
  }

  const handleToggleVisibility = () => {
    if (isReadOnly || inFlightSaveRef.current || !activeSku) return
    if (activeSku.visibilityScope === 'PUBLIC_STOREFRONT') {
      updateActiveSku((curr) => ({
        ...curr,
        visibilityScope: 'INTERNAL_QUOTE_ONLY',
      }))
      setVisibilityBlockedReasons([])
      return
    }

    const gate = evaluatePublicSwitchGate({
      specs: activeSku.specs,
      // 没有任何带有效期的事实时不算过期
      validUntil: live ? (activeSku.validUntil ?? '9999-12-31') : activeSku.validUntil,
      referenceDateIso,
      // 实时页的草稿商品本来就不公开，价格显示方式可以先设好
      lifecycleState: live ? undefined : activeSku.lifecycleState,
    })

    if (!gate.allowed) {
      setVisibilityBlockedReasons(gate.reasons)
      return
    }

    setVisibilityBlockedReasons([])
    updateActiveSku((curr) => ({
      ...curr,
      visibilityScope: 'PUBLIC_STOREFRONT',
    }))
  }

  const handleConfirmRestore = () => {
    if (isReadOnly || inFlightSaveRef.current || !activeSku) return
    updateActiveSku((curr) => {
      const restored = restoreDraftFromPublished(curr)
      if (!live) return restored
      // 实时页保存的是名称、型号与上架状态：把线上版本的这些值写回记录本身
      const field = (key: string) => curr.publishedVersion.fields.find((f) => f.fieldKey === key)?.valueZh ?? ''
      return { ...restored, nameZh: field('nameZh') || curr.nameZh, modelNo: field('modelNo'), lifecycleState: 'ACTIVE' }
    })
    setVisibilityBlockedReasons([])
  }

  const handleDraftNoteChange = (nextNote: string) => {
    if (isReadOnly || !activeSku) return
    const cleanNote = sanitizeFreeTextUuids(nextNote, 'NTE')
    updateActiveSku((curr) => ({
      ...curr,
      draftNote: cleanNote,
    }))
  }

  const handleSaveDraft = async () => {
    if (inFlightSaveRef.current || isReadOnly || !activeSku) return
    inFlightSaveRef.current = true
    setSaveState('saving')
    setSaveRefusal(null)

    try {
      const res = await fetch(`/api/merchant/products/${encodeURIComponent(activeSku.apiTargetId)}/basic`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(
          live
            ? {
                nameZh: activeSku.nameZh,
                modelNo: activeSku.modelNo || null,
                // 上架状态只在页面上改过时才提交，避免把停产品改回草稿
                ...(activeSku.lifecycleState !== activeSku.publishedBaseline.lifecycleState
                  ? { status: activeSku.lifecycleState === 'DRAFT_OFFLINE' ? 'DRAFT' : 'ACTIVE' }
                  : {}),
                priceDisplay: activeSku.visibilityScope === 'PUBLIC_STOREFRONT' ? 'AUTO' : 'INQUIRY',
                draftNote: activeSku.draftNote,
              }
            : {
                nameZh: activeSku.nameZh,
                sku: activeSku.sku,
                modelNo: activeSku.modelNo,
                status: activeSku.lifecycleState === 'DRAFT_OFFLINE' ? 'DRAFT' : 'ACTIVE',
                priceDisplay: activeSku.visibilityScope === 'PUBLIC_STOREFRONT' ? 'TIERED' : 'INQUIRY',
                draftNote: activeSku.draftNote,
                validUntil: activeSku.validUntil,
              },
        ),
      })

      if (res.status === 403) {
        setIsReadOnly(true)
        setSaveState('idle')
        return
      }

      if (res.status >= 500) {
        setSaveState('error')
        return
      }

      if (res.ok || (!live && (res.status === 404 || res.status === 501))) {
        setSaveState('saved')
        return
      }

      setSaveRefusal(await unconfirmedSpecsText(res, locale))
      setSaveState('error')
    } catch {
      setSaveState('error')
    } finally {
      inFlightSaveRef.current = false
    }
  }

  if (!activeSku) {
    return null
  }

  const specGate = evaluateSpecSourceGate(activeSku.specs)
  const packagingEval = evaluatePackagingSpecs(activeSku.packaging)
  const validityEval = evaluateValidityStatus(activeSku.validUntil, referenceDateIso)
  const versionDiffs = computeVersionDiffs(activeSku.draftVersion, activeSku.publishedVersion)
  const isSaving = saveState === 'saving'
  const activeProductTitle = locale === 'en' ? activeSku.nameEn : activeSku.nameZh
  const activeCategoryTitle = locale === 'en' ? activeSku.categoryEn : activeSku.categoryZh

  const packagingItems = [
    {
      key: 'outerCartonDimensionsMm' as const,
      label: copy.packaging.fields.outerCartonDimensionsMm,
      value: packagingEval.formattedDimensionsMm,
    },
    {
      key: 'grossWeightKg' as const,
      label: copy.packaging.fields.grossWeightKg,
      value: packagingEval.formattedGrossWeightKg,
    },
    {
      key: 'netWeightKg' as const,
      label: copy.packaging.fields.netWeightKg,
      value: packagingEval.formattedNetWeightKg,
    },
    {
      key: 'unitsPerCarton' as const,
      label: copy.packaging.fields.unitsPerCarton,
      value: packagingEval.formattedUnitsPerCarton ? `${packagingEval.formattedUnitsPerCarton} ${copy.packaging.units.pcsPerCarton}` : null,
    },
    {
      key: 'container20gpUnits' as const,
      label: copy.packaging.fields.container20gpUnits,
      value: packagingEval.formattedContainer20gp ? `${packagingEval.formattedContainer20gp} ${copy.packaging.units.unitsPerContainer}` : null,
    },
    {
      key: 'container40hqUnits' as const,
      label: copy.packaging.fields.container40hqUnits,
      value: packagingEval.formattedContainer40hq ? `${packagingEval.formattedContainer40hq} ${copy.packaging.units.unitsPerContainer}` : null,
    },
  ]

  return (
    <div data-content-states-workbench="" data-readonly-mode={isReadOnly ? 'true' : 'false'} data-save-state={saveState} className="min-w-0 space-y-6">
      {isReadOnly ? (
        <div
          role="alert"
          data-alert-kind="readonly-forbidden"
          className="min-w-0 rounded-[var(--radius-card)] border border-warn/30 bg-warn-soft p-4 text-ink shadow-[var(--shadow-card)]"
        >
          <p className="type-body-strong text-warn [overflow-wrap:anywhere]">{copy.saveControls.readOnlyAlertTitle}</p>
          <p className="mt-1 type-body text-ink-muted [overflow-wrap:anywhere]">{copy.saveControls.readOnlyAlertBody}</p>
        </div>
      ) : null}

      <section
        aria-label={copy.skuSelector.heading}
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] sm:p-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3 text-xs text-ink-muted">
          <span className="font-medium text-ink">{copy.skuSelector.heading}</span>
          <div className="flex flex-wrap items-center gap-3 font-mono">
            <span>
              {copy.workspaceMeta.workspaceLabel}: {workspaceContext.workspaceRef}
            </span>
            <span>
              {copy.workspaceMeta.operatorLabel}: {workspaceContext.operatorRef}
            </span>
            <span className="tabular-nums">
              {copy.workspaceMeta.referenceDateLabel}: {referenceDateIso}
            </span>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-2.5 md:grid-cols-3">
          {skus.map((item) => {
            const selected = item.apiTargetId === activeSku.apiTargetId
            const itemName = locale === 'en' ? item.nameEn : item.nameZh
            const itemCat = locale === 'en' ? item.categoryEn : item.categoryZh
            const itemValidity = evaluateValidityStatus(item.validUntil, referenceDateIso)

            return (
              <button
                key={item.skuRef}
                type="button"
                data-sku-selector={item.sku}
                aria-pressed={selected}
                onClick={() => handleSelectSku(item.apiTargetId)}
                className={cn(
                  'ui-interactive flex min-h-11 min-w-0 flex-col items-start justify-between gap-1.5 rounded-[var(--radius-control)] border p-3.5 text-left',
                  selected ? 'border-brand bg-brand-soft text-ink' : 'border-line bg-canvas text-ink hover:bg-surface-hover',
                )}
              >
                <div className="flex w-full min-w-0 flex-wrap items-center justify-between gap-2">
                  <span className="font-mono text-xs font-semibold text-brand">{item.sku}</span>
                  {live && !item.validUntil ? null : (
                    <span
                      className={cn(
                        'inline-flex items-center rounded-[var(--radius-pill)] border px-2 py-0.5 text-xs font-medium',
                        getValidityBadgeClass(itemValidity.state),
                      )}
                    >
                      {copy.validity.states[itemValidity.state]}
                    </span>
                  )}
                </div>
                <span className="type-body-strong text-ink [overflow-wrap:anywhere]">{itemName}</span>
                <span className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                  {copy.skuSelector.modelPrefix}: {item.modelNo} · {copy.skuSelector.categoryPrefix}: {itemCat}
                </span>
              </button>
            )
          })}
        </div>
      </section>

      {/* 维度一：参数来源核验 */}
      <section
        data-panel="spec-source"
        aria-labelledby={`spec-source-heading-${reactId}`}
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] sm:p-5"
      >
        <header className="flex flex-wrap items-start justify-between gap-3 border-b border-line pb-3">
          <div className="min-w-0 flex-1 space-y-1">
            <h2 id={`spec-source-heading-${reactId}`} className="type-h2 text-ink [overflow-wrap:anywhere]">
              {copy.specSource.title}
            </h2>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.specSource.description}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs tabular-nums">
            <span className="rounded-[var(--radius-pill)] border border-ok/30 bg-ok-soft px-2.5 py-1 font-medium text-ok">
              {copy.specSource.summaryVerified}: {specGate.verifiedCount}
            </span>
            <span className="rounded-[var(--radius-pill)] border border-warn/30 bg-warn-soft px-2.5 py-1 font-medium text-warn">
              {copy.specSource.summaryPending}: {specGate.pendingCount}
            </span>
            <span className="rounded-[var(--radius-pill)] border border-danger/30 bg-danger-soft px-2.5 py-1 font-medium text-danger">
              {copy.specSource.summaryMissing}: {specGate.missingCount}
            </span>
          </div>
        </header>

        <div
          data-publish-gate={specGate.canPublishSpecs ? 'ready' : 'blocked'}
          className={cn(
            'min-w-0 rounded-[var(--radius-control)] border p-3.5',
            specGate.canPublishSpecs ? 'border-ok/30 bg-ok-soft text-ok' : 'border-danger/30 bg-danger-soft text-danger',
          )}
        >
          <p className="type-body-strong [overflow-wrap:anywhere]">
            {specGate.canPublishSpecs ? copy.specSource.gateReadyBadge : copy.specSource.gateBlockedBadge}
          </p>
          {!specGate.canPublishSpecs ? <p className="mt-1 type-caption text-ink [overflow-wrap:anywhere]">{copy.specSource.gateBlockedDetail}</p> : null}
        </div>

        <div className="min-w-0 overflow-x-auto">
          <table className="w-full min-w-0 border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-line text-xs text-ink-muted">
                <th scope="col" className="py-2.5 pr-3 font-medium">
                  {copy.specSource.columns.parameter}
                </th>
                <th scope="col" className="px-3 py-2.5 font-medium">
                  {copy.specSource.columns.value}
                </th>
                <th scope="col" className="px-3 py-2.5 font-medium">
                  {copy.specSource.columns.category}
                </th>
                <th scope="col" className="px-3 py-2.5 font-medium">
                  {copy.specSource.columns.sourceStatus}
                </th>
                <th scope="col" className="py-2.5 pl-3 font-medium">
                  {copy.specSource.columns.reference}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {activeSku.specs.map((spec) => {
                const isBlocking = isSensitiveClaimCategory(spec.category) && spec.sourceStatus !== 'VERIFIED_FACT'
                const specLabel = locale === 'en' ? spec.labelEn : spec.labelZh
                const specValue = locale === 'en' ? spec.valueEn : spec.valueZh

                return (
                  <tr
                    key={spec.key}
                    data-spec-key={spec.key}
                    data-claim-category={spec.category}
                    data-sensitive-blocking={isBlocking ? 'true' : 'false'}
                    className={cn(isBlocking ? 'bg-danger-soft' : 'bg-surface')}
                  >
                    <td className="py-3 pr-3 font-medium text-ink [overflow-wrap:anywhere]">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span>{specLabel}</span>
                        {isBlocking ? (
                          <span className="inline-flex items-center rounded-[var(--radius-pill)] border border-danger/30 bg-surface px-2 py-0.5 text-xs font-semibold text-danger">
                            {copy.specSource.blockingTag}
                          </span>
                        ) : null}
                      </div>
                    </td>
                    <td className="px-3 py-3 text-ink [overflow-wrap:anywhere]">{specValue}</td>
                    <td className="px-3 py-3 text-ink-muted [overflow-wrap:anywhere]">{copy.specSource.categories[spec.category]}</td>
                    <td className="px-3 py-3">
                      <span
                        data-source-status={spec.sourceStatus}
                        className={cn(
                          'inline-flex items-center rounded-[var(--radius-pill)] border px-2.5 py-0.5 text-xs font-medium',
                          getSourceStatusBadgeClass(spec.sourceStatus),
                        )}
                      >
                        {copy.specSource.statuses[spec.sourceStatus]}
                      </span>
                    </td>
                    <td className="py-3 pl-3 font-mono text-xs text-ink-muted [overflow-wrap:anywhere]">
                      {spec.sourceReference ?? copy.specSource.noReference}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </section>

      <div className="grid min-w-0 grid-cols-1 gap-6 lg:grid-cols-2">
        {/* 维度二：包装与物流规格 */}
        <section
          data-panel="packaging-specs"
          aria-labelledby={`packaging-heading-${reactId}`}
          className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] sm:p-5"
        >
          <header className="flex flex-wrap items-start justify-between gap-2 border-b border-line pb-3">
            <div className="min-w-0 flex-1 space-y-1">
              <h2 id={`packaging-heading-${reactId}`} className="type-h2 text-ink [overflow-wrap:anywhere]">
                {copy.packaging.title}
              </h2>
              <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.packaging.description}</p>
            </div>
            <span
              className={cn(
                'inline-flex shrink-0 items-center rounded-[var(--radius-pill)] border px-2.5 py-1 text-xs font-medium',
                packagingEval.missingFieldKeys.length === 0 ? 'border-ok/30 bg-ok-soft text-ok' : 'border-warn/30 bg-warn-soft text-warn',
              )}
            >
              {packagingEval.missingFieldKeys.length === 0 ? copy.packaging.completeBadge : copy.packaging.incompleteBadge}
            </span>
          </header>

          <dl className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
            {packagingItems.map((field) => {
              const isMissing = field.value === null
              return (
                <div
                  key={field.key}
                  data-packaging-field={field.key}
                  data-packaging-missing={isMissing ? 'true' : 'false'}
                  className={cn('min-w-0 rounded-[var(--radius-control)] border p-3', isMissing ? 'border-warn/30 bg-warn-soft' : 'border-line bg-canvas')}
                >
                  <dt className="type-caption text-ink-muted [overflow-wrap:anywhere]">{field.label}</dt>
                  <dd className={cn('mt-1 text-sm font-semibold tabular-nums [overflow-wrap:anywhere]', isMissing ? 'text-warn' : 'text-ink')}>
                    {field.value ?? copy.packaging.missingValue}
                  </dd>
                </div>
              )
            })}
          </dl>
        </section>

        {/* 维度三 & 维度四：有效期提醒 + 不公开内部隔离 */}
        <div className="min-w-0 space-y-6">
          {live && !activeSku.validUntil ? null : (
            <section
              data-panel="validity-reminder"
              data-validity-state={validityEval.state}
              data-lifecycle-state={activeSku.lifecycleState}
              aria-labelledby={`validity-heading-${reactId}`}
              className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] sm:p-5"
            >
              <header className="flex flex-wrap items-start justify-between gap-2 border-b border-line pb-3">
                <div className="min-w-0 flex-1 space-y-1">
                  <h2 id={`validity-heading-${reactId}`} className="type-h2 text-ink [overflow-wrap:anywhere]">
                    {copy.validity.title}
                  </h2>
                  <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.validity.description}</p>
                </div>
                <span
                  className={cn(
                    'inline-flex shrink-0 items-center rounded-[var(--radius-pill)] border px-2.5 py-1 text-xs font-medium',
                    getValidityBadgeClass(validityEval.state),
                  )}
                >
                  {copy.validity.states[validityEval.state]}
                </span>
              </header>

              <dl className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas p-3">
                  <dt className="type-caption text-ink-muted">{copy.validity.validUntilLabel}</dt>
                  <dd className="mt-1 font-mono text-sm font-semibold tabular-nums text-ink">
                    {activeSku.validUntil ? <time dateTime={activeSku.validUntil}>{activeSku.validUntil}</time> : copy.validity.unsetDate}
                  </dd>
                  {validityEval.daysRemaining !== null ? (
                    <p className="mt-1 type-caption tabular-nums text-ink-muted">
                      {validityEval.daysRemaining >= 0
                        ? `${copy.validity.daysRemainingPrefix}: ${validityEval.daysRemaining} ${copy.validity.daysUnit}`
                        : `${copy.validity.expiredDaysPrefix}: ${Math.abs(validityEval.daysRemaining)} ${copy.validity.daysUnit}`}
                    </p>
                  ) : null}
                </div>

                <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas p-3">
                  <dt className="type-caption text-ink-muted">{copy.validity.lifecycleLabel}</dt>
                  <dd className="mt-1 text-sm font-semibold text-ink">{copy.validity.lifecycleStates[activeSku.lifecycleState]}</dd>
                  <p className="mt-1 type-caption text-ink-muted [overflow-wrap:anywhere]">
                    {activeProductTitle} ({activeCategoryTitle})
                  </p>
                </div>
              </dl>

              {validityEval.isExpired && !live ? (
                <div className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3.5">
                  <p className="type-caption text-ink [overflow-wrap:anywhere]">{copy.validity.expiredNotice}</p>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      variant="default"
                      data-action="extend-validity"
                      disabled={isReadOnly || isSaving}
                      onClick={handleExtendValidity}
                      className="ui-press-primary min-h-11"
                    >
                      {copy.validity.extendAction}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      data-action="unpublish-to-draft"
                      disabled={isReadOnly || isSaving}
                      onClick={handleUnpublishToDraft}
                      className="min-h-11"
                    >
                      {copy.validity.unpublishDraftAction}
                    </Button>
                  </div>
                </div>
              ) : null}
            </section>
          )}

          {/* 维度四：不公开 / 内部可见隔离 */}
          <section
            data-panel="visibility-isolation"
            aria-labelledby={`visibility-heading-${reactId}`}
            className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] sm:p-5"
          >
            <header className="flex flex-wrap items-start justify-between gap-2 border-b border-line pb-3">
              <div className="min-w-0 flex-1 space-y-1">
                <h2 id={`visibility-heading-${reactId}`} className="type-h2 text-ink [overflow-wrap:anywhere]">
                  {visibility.title}
                </h2>
                <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{visibility.description}</p>
              </div>
              <span
                data-visibility-badge={activeSku.visibilityScope}
                className={cn(
                  'inline-flex items-center rounded-[var(--radius-pill)] border px-2.5 py-1 text-xs font-semibold [overflow-wrap:anywhere]',
                  activeSku.visibilityScope === 'PUBLIC_STOREFRONT' ? 'border-ok/30 bg-ok-soft text-ok' : 'border-line-strong bg-surface-muted text-ink',
                )}
              >
                {activeSku.visibilityScope === 'PUBLIC_STOREFRONT' ? visibility.publicBadge : visibility.internalBadge}
              </span>
            </header>

            <div className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
              <div className="min-w-0 flex-1 space-y-0.5">
                <p className="type-body-strong text-ink [overflow-wrap:anywhere]">{visibility.switchLabel}</p>
                <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                  {activeSku.visibilityScope === 'PUBLIC_STOREFRONT' ? visibility.switchHintPublic : visibility.switchHintInternal}
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={activeSku.visibilityScope === 'PUBLIC_STOREFRONT'}
                aria-label={visibility.switchLabel}
                data-action="toggle-visibility"
                disabled={isReadOnly || isSaving}
                onClick={handleToggleVisibility}
                className={cn(
                  'ui-interactive inline-flex min-h-11 min-w-11 max-w-full items-center gap-2 rounded-[var(--radius-control)] border px-3.5 text-sm font-medium disabled:pointer-events-none disabled:opacity-45',
                  activeSku.visibilityScope === 'PUBLIC_STOREFRONT'
                    ? 'border-ok bg-ok text-on-brand'
                    : 'border-line-strong bg-surface text-ink hover:bg-surface-hover',
                )}
              >
                <span>{activeSku.visibilityScope === 'PUBLIC_STOREFRONT' ? visibility.publicBadge : visibility.internalBadge}</span>
              </button>
            </div>

            {visibilityBlockedReasons.length > 0 ? (
              <div
                role="alert"
                data-gate-alert="visibility-blocked"
                className="min-w-0 space-y-1.5 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3.5 text-ink"
              >
                <p className="type-body-strong text-danger [overflow-wrap:anywhere]">{visibility.blockedTitle}</p>
                <ul className="list-inside list-disc space-y-1 text-xs text-ink [overflow-wrap:anywhere]">
                  {visibilityBlockedReasons.map((reason) => (
                    <li key={reason}>{visibility.blockedReasons[reason]}</li>
                  ))}
                </ul>
              </div>
            ) : null}
          </section>
        </div>
      </div>

      {/* 维度五：草稿 vs 线上版本对比（Version Diff） */}
      <section
        data-panel="version-diff"
        aria-labelledby={`version-diff-heading-${reactId}`}
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] sm:p-5"
      >
        <header className="flex flex-wrap items-start justify-between gap-3 border-b border-line pb-3">
          <div className="min-w-0 flex-1 space-y-1">
            <h2 id={`version-diff-heading-${reactId}`} className="type-h2 text-ink [overflow-wrap:anywhere]">
              {copy.versionDiff.title}
            </h2>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.versionDiff.description}</p>
            <div className="flex flex-wrap items-center gap-3 pt-1 font-mono text-xs text-ink-muted">
              <span>
                {copy.versionDiff.publishedVersionLabel}: {activeSku.publishedVersion.versionTag} ({copy.versionDiff.updatedAtLabel}{' '}
                {activeSku.publishedVersion.updatedAtIso})
              </span>
              <span>
                {copy.versionDiff.draftVersionLabel}: {activeSku.draftVersion.versionTag} ({copy.versionDiff.updatedAtLabel}{' '}
                {activeSku.draftVersion.updatedAtIso})
              </span>
            </div>
          </div>

          <Button
            type="button"
            variant="outline"
            data-action="open-restore-dialog"
            disabled={isReadOnly || isSaving || versionDiffs.length === 0}
            onClick={() => setRestoreDialogOpen(true)}
            className="min-h-11"
          >
            {copy.versionDiff.restoreButton}
          </Button>
        </header>

        {activeSku.publishedVersion.versionTag === NEVER_PUBLISHED ? (
          <p className="rounded-[var(--radius-control)] border border-line bg-canvas p-4 text-sm text-ink-muted">{copy.versionDiff.neverPublished}</p>
        ) : versionDiffs.length === 0 ? (
          <div
            data-version-diff-empty="true"
            className="rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft p-4 text-sm font-medium text-ok [overflow-wrap:anywhere]"
          >
            {copy.versionDiff.emptyDiff}
          </div>
        ) : (
          <div className="min-w-0 space-y-3">
            {versionDiffs.map((diff) => {
              const fieldLabel = locale === 'en' ? diff.labelEn : diff.labelZh
              const publishedVal = locale === 'en' ? diff.publishedValueEn : diff.publishedValueZh
              const draftVal = locale === 'en' ? diff.draftValueEn : diff.draftValueZh

              return (
                <article
                  key={diff.fieldKey}
                  data-diff-field={diff.fieldKey}
                  data-diff-kind={diff.diffKind}
                  className="min-w-0 space-y-2.5 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="type-body-strong text-ink [overflow-wrap:anywhere]">{fieldLabel}</h3>
                    <span
                      className={cn(
                        'inline-flex items-center rounded-[var(--radius-pill)] border px-2.5 py-0.5 text-xs font-semibold',
                        getDiffBadgeClass(diff.diffKind),
                      )}
                    >
                      {copy.versionDiff.diffKinds[diff.diffKind]}
                    </span>
                  </div>

                  <div className="grid min-w-0 grid-cols-1 gap-3 md:grid-cols-2">
                    <div data-diff-side="published" className="min-w-0 rounded-[var(--radius-control)] border border-line bg-surface p-3">
                      <p className="type-caption font-medium text-ink-muted">
                        {copy.versionDiff.publishedVersionLabel} ({activeSku.publishedVersion.versionTag})
                      </p>
                      <p className={cn('mt-1 text-sm [overflow-wrap:anywhere]', publishedVal ? 'text-ink' : 'italic text-ink-subtle')}>
                        {publishedVal ?? copy.versionDiff.emptyFieldPlaceholder}
                      </p>
                    </div>

                    <div
                      data-diff-side="draft"
                      className={cn(
                        'min-w-0 rounded-[var(--radius-control)] border p-3',
                        diff.diffKind === 'ADDED'
                          ? 'border-ok/30 bg-ok-soft'
                          : diff.diffKind === 'REMOVED'
                            ? 'border-danger/30 bg-danger-soft'
                            : 'border-brand/30 bg-brand-soft',
                      )}
                    >
                      <p className="type-caption font-medium text-ink-muted">
                        {copy.versionDiff.draftVersionLabel} ({activeSku.draftVersion.versionTag})
                      </p>
                      <p className={cn('mt-1 text-sm font-medium [overflow-wrap:anywhere]', draftVal ? 'text-ink' : 'italic text-ink-muted line-through')}>
                        {draftVal ?? copy.versionDiff.emptyFieldPlaceholder}
                      </p>
                    </div>
                  </div>
                </article>
              )
            })}
          </div>
        )}
      </section>

      {/* 受控保存、500 保稿重试与防连点 */}
      <section
        data-panel="save-controls"
        aria-labelledby={`save-controls-heading-${reactId}`}
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] sm:p-5"
      >
        <h2 id={`save-controls-heading-${reactId}`} className="type-h2 text-ink [overflow-wrap:anywhere]">
          {copy.saveControls.title}
        </h2>

        <div className="min-w-0 space-y-1.5">
          <label htmlFor={draftNoteInputId} className="block text-sm font-medium text-ink">
            {copy.saveControls.draftNoteLabel}
          </label>
          <input
            id={draftNoteInputId}
            name="draftNote"
            type="text"
            autoComplete="off"
            data-field="draft-note"
            value={activeSku.draftNote}
            disabled={isReadOnly || isSaving}
            placeholder={copy.saveControls.draftNotePlaceholder}
            onChange={(event) => handleDraftNoteChange(event.target.value)}
            className="min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 py-2 text-sm text-ink placeholder:text-ink-subtle disabled:cursor-not-allowed disabled:bg-surface-muted disabled:opacity-60"
          />
        </div>

        {saveState === 'error' ? (
          <div
            role="alert"
            data-alert-kind="save-error"
            className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-4 text-ink"
          >
            <div className="min-w-0 space-y-1">
              <p className="type-body-strong text-danger [overflow-wrap:anywhere]">{copy.saveControls.errorAlertTitle}</p>
              <p className="type-caption text-ink [overflow-wrap:anywhere]">{saveRefusal ?? copy.saveControls.errorAlertBody}</p>
            </div>
            <Button
              type="button"
              variant="outline"
              data-action="retry-save"
              disabled={isReadOnly || isSaving}
              onClick={() => void handleSaveDraft()}
              className="min-h-11"
            >
              {copy.saveControls.retryAction}
            </Button>
          </div>
        ) : null}

        {saveState === 'saved' ? (
          <p role="status" className="rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft px-3.5 py-2.5 text-sm font-medium text-ok">
            {copy.saveControls.savedStatus}
          </p>
        ) : null}

        <div className="flex flex-wrap items-center justify-end gap-3 border-t border-line pt-3">
          <Button
            type="button"
            variant="default"
            data-action="save-content-state"
            disabled={isReadOnly || isSaving}
            aria-busy={isSaving ? 'true' : undefined}
            onClick={() => void handleSaveDraft()}
            className="ui-press-primary min-h-11"
          >
            {isSaving ? copy.saveControls.savingAction : copy.saveControls.saveAction}
          </Button>
        </div>
      </section>

      {histories?.[activeSku.apiTargetId] ? (
        <ProductVersionHistory
          key={activeSku.apiTargetId}
          locale={locale}
          productId={activeSku.apiTargetId}
          history={histories[activeSku.apiTargetId] as ProductHistory}
          readOnly={isReadOnly}
          copy={copy.history}
        />
      ) : null}

      <ProductContentRestoreDialog
        open={restoreDialogOpen}
        onOpenChange={setRestoreDialogOpen}
        onConfirmRestore={handleConfirmRestore}
        sku={activeSku.sku}
        productTitle={activeProductTitle}
        draftVersionTag={activeSku.draftVersion.versionTag}
        publishedVersionTag={activeSku.publishedVersion.versionTag}
        copy={copy.versionDiff.dialog}
      />
    </div>
  )
}

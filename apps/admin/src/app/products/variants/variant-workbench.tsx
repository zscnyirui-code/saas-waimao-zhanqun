'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import { type KeyboardEvent, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { VariantManageForm } from './variant-manage-form'
import {
  buildIndustrySampleBundles,
  buildVariantWorkspaceContext,
  evaluateVariantPublishGate,
  INDUSTRY_SAMPLE_KEYS,
  type IndustryPackSampleBundle,
  type IndustrySampleKey,
  type NormalizedLiveProductSummary,
  normalizeLiveProductsPayload,
  normalizeLiveVariantsPayload,
  redactRawUuid,
  toUtcIsoDate,
  type VariantPriceConfig,
  type VariantSpecSourceKind,
  type VariantViewStage,
  type VariantWorkbenchItem,
  type VariantWorkspaceContext,
} from './variant-price-validity-model'
import { type PriceSaveFeedbackState, VariantPriceValidityPanel } from './variant-price-validity-panel'
import { VariantSpecsTable } from './variant-specs-table'

const CJK_TEST_RE = /[\u4e00-\u9fff]/

export interface VariantWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly initialContext?: VariantWorkspaceContext
  readonly nowMs?: number
  readonly liveOnly?: boolean
}

/** 服务器上还没有价格时的空表单：不预填任何金额。 */
function emptyPriceConfig(priceDisplay: string): VariantPriceConfig {
  return {
    configuredMode: priceDisplay === 'INQUIRY' ? 'INQUIRY_ONLY' : 'TIERED_PUBLIC',
    currency: 'USD',
    tiers: [],
    rangeMinMinor: null,
    rangeMaxMinor: null,
    validUntil: null,
    internalCostMinor: null,
    internalFloorMinor: null,
  }
}

interface StoredPrice {
  readonly config: VariantPriceConfig
  readonly canEdit: boolean
}

function toStoredPrice(payload: unknown, priceDisplay: string): StoredPrice {
  const body = payload as { pricing?: (Omit<VariantPriceConfig, 'configuredMode'> & { mode: VariantPriceConfig['configuredMode'] }) | null; canEdit?: boolean }
  const empty = emptyPriceConfig(priceDisplay)
  if (!body.pricing) return { config: empty, canEdit: body.canEdit !== false }
  const { mode, currency, tiers, rangeMinMinor, rangeMaxMinor, validUntil } = body.pricing
  return { config: { ...empty, configuredMode: mode, currency, tiers, rangeMinMinor, rangeMaxMinor, validUntil }, canEdit: body.canEdit !== false }
}

type LiveSyncState = 'loading' | 'ready' | 'empty' | 'degraded' | 'auth' | 'forbidden' | 'unavailable'

export function VariantWorkbench({ locale, initialContext, nowMs, liveOnly = false }: VariantWorkbenchProps) {
  const baseId = useId()
  const copy = locale === 'en' ? enMessages : zhMessages
  const todayIsoDate = useMemo(() => toUtcIsoDate(nowMs ?? Date.now()), [nowMs])
  const context = useMemo(() => initialContext ?? buildVariantWorkspaceContext(), [initialContext])

  const [sampleBundles, setSampleBundles] = useState<Record<IndustrySampleKey, IndustryPackSampleBundle>>(() => {
    const initial = buildIndustrySampleBundles(todayIsoDate)
    return {
      lighting: initial.lighting,
      appliance: initial.appliance,
      industrial_hardware: initial.industrial_hardware,
      home_outdoor: initial.home_outdoor,
    }
  })

  const [dataSource, setDataSource] = useState<'sample' | 'live'>(liveOnly ? 'live' : 'sample')
  const [activePackKey, setActivePackKey] = useState<IndustrySampleKey>('lighting')
  const [viewStage, setViewStage] = useState<VariantViewStage>('CATALOG')
  const [selectedVariantByContext, setSelectedVariantByContext] = useState<Record<string, string>>({})
  const [priceSaveFeedback, setPriceSaveFeedback] = useState<PriceSaveFeedbackState>('idle')

  // 真实后台商品与型号连接状态（原始 UUID 仅存闭包状态用于请求 URL，绝不写入任何 DOM 属性或文本）
  const [liveSyncState, setLiveSyncState] = useState<LiveSyncState>('loading')
  const [liveProducts, setLiveProducts] = useState<readonly NormalizedLiveProductSummary[]>([])
  const [activeLiveProductRef, setActiveLiveProductRef] = useState<string | null>(null)
  const [liveVariantsByProductRef, setLiveVariantsByProductRef] = useState<Record<string, readonly VariantWorkbenchItem[]>>({})
  const [liveNextCursorByProductRef, setLiveNextCursorByProductRef] = useState<Record<string, string | null>>({})
  const [liveLoadingMore, setLiveLoadingMore] = useState<boolean>(false)
  const [livePriceByProductRef, setLivePriceByProductRef] = useState<Record<string, StoredPrice>>({})
  // 每次从服务器重读价格就换一个版本号，让价格表单按读到的值重置
  const [priceRevision, setPriceRevision] = useState(0)

  const tabRefs = useRef<Record<IndustrySampleKey, HTMLButtonElement | null>>({
    lighting: null,
    appliance: null,
    industrial_hardware: null,
    home_outdoor: null,
  })

  const fetchVariantsForProduct = useCallback(async (product: NormalizedLiveProductSummary, afterCursor: string | null) => {
    const query = afterCursor ? `?after=${encodeURIComponent(afterCursor)}` : ''
    const response = await fetch(`/api/merchant/products/${encodeURIComponent(product.apiProductId)}/variants${query}`, {
      method: 'GET',
      cache: 'no-store',
    })
    if (response.status === 401) return { kind: 'auth' as const }
    if (response.status === 403) return { kind: 'forbidden' as const }
    if (response.status === 404 || response.status === 501) return { kind: 'degraded' as const }
    if (!response.ok) return { kind: 'unavailable' as const }

    const parsed = normalizeLiveVariantsPayload(await response.json())
    if (!parsed.ok) return { kind: 'unavailable' as const }
    return { kind: 'ok' as const, variants: parsed.variants, nextCursor: parsed.nextCursor }
  }, [])

  const fetchPriceForProduct = useCallback(async (product: NormalizedLiveProductSummary) => {
    const response = await fetch(`/api/merchant/products/${encodeURIComponent(product.apiProductId)}/pricing`, { method: 'GET', cache: 'no-store' })
    if (response.status === 401) return { kind: 'auth' as const }
    if (response.status === 403) return { kind: 'forbidden' as const }
    // 读取接口未接通：按“未设置价格”的空表单处理，不套用样例价格
    if (response.status === 404 || response.status === 501) return { kind: 'ok' as const, price: toStoredPrice({}, product.priceDisplay) }
    if (!response.ok) return { kind: 'unavailable' as const }
    return { kind: 'ok' as const, price: toStoredPrice(await response.json(), product.priceDisplay) }
  }, [])

  const syncLiveCatalog = useCallback(async () => {
    setLiveSyncState('loading')
    try {
      const res = await fetch('/api/merchant/products', {
        method: 'GET',
        cache: 'no-store',
      })
      if (res.status === 401) {
        setLiveSyncState('auth')
        return
      }
      if (res.status === 403) {
        setLiveSyncState('forbidden')
        return
      }
      if (res.status === 404 || res.status === 501) {
        setLiveSyncState('degraded')
        return
      }
      if (!res.ok) {
        setLiveSyncState('unavailable')
        return
      }

      const normalized = normalizeLiveProductsPayload(await res.json())
      if (!normalized.ok) {
        setLiveSyncState('unavailable')
        return
      }

      if (normalized.products.length === 0) {
        setLiveProducts([])
        setLiveSyncState('empty')
        return
      }

      const firstProduct = normalized.products[0]
      if (!firstProduct) {
        setLiveSyncState('empty')
        return
      }

      const variantRes = await fetchVariantsForProduct(firstProduct, null)
      if (variantRes.kind !== 'ok') {
        setLiveSyncState(variantRes.kind)
        return
      }

      const priceRes = await fetchPriceForProduct(firstProduct)
      if (priceRes.kind !== 'ok') {
        setLiveSyncState(priceRes.kind)
        return
      }

      setLiveProducts(normalized.products)
      setActiveLiveProductRef(firstProduct.productRef)
      setLiveVariantsByProductRef((prev) => ({
        ...prev,
        [firstProduct.productRef]: variantRes.variants,
      }))
      setLiveNextCursorByProductRef((prev) => ({
        ...prev,
        [firstProduct.productRef]: variantRes.nextCursor,
      }))
      setLivePriceByProductRef({ [firstProduct.productRef]: priceRes.price })
      setPriceRevision((value) => value + 1)
      setDataSource('live')
      setPriceSaveFeedback('idle')
      setLiveSyncState('ready')
    } catch {
      setLiveSyncState('unavailable')
    }
  }, [fetchVariantsForProduct, fetchPriceForProduct])

  useEffect(() => {
    void syncLiveCatalog()
  }, [syncLiveCatalog])

  const activeLiveProduct = useMemo(
    () => liveProducts.find((p) => p.productRef === activeLiveProductRef) ?? liveProducts[0] ?? null,
    [liveProducts, activeLiveProductRef],
  )

  // 型号与价格都读到了才切换当前商品，读取期间与失败时不会把别的价格摆在它名下
  async function handleSelectLiveProduct(nextProductRef: string) {
    const target = liveProducts.find((p) => p.productRef === nextProductRef)
    if (!target) return
    setPriceSaveFeedback('idle')
    setLiveSyncState('loading')
    try {
      const cached = liveVariantsByProductRef[target.productRef]
      const res = cached ? null : await fetchVariantsForProduct(target, null)
      if (res && res.kind !== 'ok') {
        setLiveSyncState(res.kind)
        return
      }
      const priceRes = await fetchPriceForProduct(target)
      if (priceRes.kind !== 'ok') {
        setLiveSyncState(priceRes.kind)
        return
      }
      if (res) {
        setLiveVariantsByProductRef((prev) => ({ ...prev, [target.productRef]: res.variants }))
        setLiveNextCursorByProductRef((prev) => ({ ...prev, [target.productRef]: res.nextCursor }))
      }
      setLivePriceByProductRef((prev) => ({ ...prev, [target.productRef]: priceRes.price }))
      setPriceRevision((value) => value + 1)
      setActiveLiveProductRef(target.productRef)
      setDataSource('live')
      setLiveSyncState('ready')
    } catch {
      setLiveSyncState('unavailable')
    }
  }

  async function handleLoadMoreLiveVariants() {
    if (!activeLiveProduct) return
    const cursor = liveNextCursorByProductRef[activeLiveProduct.productRef]
    if (!cursor || liveLoadingMore) return
    setLiveLoadingMore(true)
    try {
      const res = await fetchVariantsForProduct(activeLiveProduct, cursor)
      if (res.kind === 'ok') {
        setLiveVariantsByProductRef((prev) => {
          const existing = prev[activeLiveProduct.productRef] ?? []
          const seenRefs = new Set(existing.map((item) => item.variantRef))
          const appended = res.variants.filter((item) => !seenRefs.has(item.variantRef))
          return {
            ...prev,
            [activeLiveProduct.productRef]: [...existing, ...appended],
          }
        })
        setLiveNextCursorByProductRef((prev) => ({
          ...prev,
          [activeLiveProduct.productRef]: res.nextCursor,
        }))
      } else {
        setLiveSyncState(res.kind)
      }
    } catch {
      setLiveSyncState('unavailable')
    } finally {
      setLiveLoadingMore(false)
    }
  }

  function selectIndustryPack(nextKey: IndustrySampleKey, moveFocus = false) {
    setActivePackKey(nextKey)
    setDataSource('sample')
    setPriceSaveFeedback('idle')
    if (moveFocus) {
      tabRefs.current[nextKey]?.focus()
    }
  }

  function handleTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, currentIndex: number) {
    const count = INDUSTRY_SAMPLE_KEYS.length
    let nextIndex: number | null = null
    if (event.key === 'ArrowRight') {
      nextIndex = (currentIndex + 1) % count
    } else if (event.key === 'ArrowLeft') {
      nextIndex = (currentIndex - 1 + count) % count
    } else if (event.key === 'Home') {
      nextIndex = 0
    } else if (event.key === 'End') {
      nextIndex = count - 1
    }

    if (nextIndex !== null) {
      event.preventDefault()
      const nextKey = INDUSTRY_SAMPLE_KEYS[nextIndex]
      if (nextKey) {
        selectIndustryPack(nextKey, true)
      }
    }
  }

  const activeSampleBundle = sampleBundles[activePackKey]
  const isUsingLive = dataSource === 'live' && activeLiveProduct !== null
  const activeContextKey = isUsingLive ? `live:${activeLiveProduct.productRef}` : `sample:${activePackKey}`
  const activeStoredPrice = isUsingLive ? livePriceByProductRef[activeLiveProduct.productRef] : undefined

  const activeVariants: readonly VariantWorkbenchItem[] = isUsingLive
    ? (liveVariantsByProductRef[activeLiveProduct.productRef] ?? [])
    : activeSampleBundle.variants

  const activeVariantRef = selectedVariantByContext[activeContextKey] ?? activeVariants[0]?.variantRef ?? ''
  const activeVariant = activeVariants.find((v) => v.variantRef === activeVariantRef) ?? activeVariants[0]

  const activePriceConfig: VariantPriceConfig = isUsingLive
    ? (activeStoredPrice?.config ?? emptyPriceConfig(activeLiveProduct.priceDisplay))
    : activeSampleBundle.priceConfig

  function mutateActiveVariants(updater: (items: readonly VariantWorkbenchItem[]) => readonly VariantWorkbenchItem[]) {
    if (isUsingLive && activeLiveProduct) {
      const ref = activeLiveProduct.productRef
      setLiveVariantsByProductRef((prev) => ({
        ...prev,
        [ref]: updater(prev[ref] ?? []),
      }))
      return
    }
    setSampleBundles((prev) => ({
      ...prev,
      [activePackKey]: {
        ...prev[activePackKey],
        variants: updater(prev[activePackKey].variants),
      },
    }))
  }

  function handleUpdateSpecSource(attributeKey: string, nextSourceKind: VariantSpecSourceKind) {
    if (!activeVariant) return
    mutateActiveVariants((items) =>
      items.map((variant) => {
        if (variant.variantRef !== activeVariant.variantRef) return variant
        const nextSpecs = variant.specs.map((spec) => {
          if (spec.attributeKey !== attributeKey) return spec
          const defaultRef =
            nextSourceKind === 'MISSING'
              ? null
              : spec.sourceRef && spec.sourceRef.trim().length > 0
                ? spec.sourceRef
                : `SRC-${attributeKey.slice(0, 4).toUpperCase()}-01`
          return {
            ...spec,
            sourceKind: nextSourceKind,
            sourceRef: defaultRef,
          }
        })
        const nextGate = evaluateVariantPublishGate({ specs: nextSpecs })
        return {
          ...variant,
          specs: nextSpecs,
          // 一旦出现未绑定来源参数，立即自动撤回公开上架状态
          publicListed: nextGate.canPublishPublicly ? variant.publicListed : false,
        }
      }),
    )
  }

  function handleUpdateSpecSourceRef(attributeKey: string, nextSourceRef: string) {
    if (!activeVariant) return
    const sanitized = nextSourceRef.trim().length === 0 ? null : redactRawUuid(nextSourceRef, 'SRC')
    mutateActiveVariants((items) =>
      items.map((variant) => {
        if (variant.variantRef !== activeVariant.variantRef) return variant
        return {
          ...variant,
          specs: variant.specs.map((spec) => (spec.attributeKey === attributeKey ? { ...spec, sourceRef: sanitized } : spec)),
        }
      }),
    )
  }

  function handleTogglePublicListing() {
    if (!activeVariant) return
    mutateActiveVariants((items) =>
      items.map((variant) => {
        if (variant.variantRef !== activeVariant.variantRef) return variant
        const gate = evaluateVariantPublishGate(variant)
        if (!gate.canPublishPublicly) {
          return { ...variant, publicListed: false }
        }
        return { ...variant, publicListed: !variant.publicListed }
      }),
    )
  }

  async function handleSavePriceConfig(nextConfig: VariantPriceConfig) {
    if (!isUsingLive || !activeLiveProduct) {
      setSampleBundles((prev) => ({
        ...prev,
        [activePackKey]: {
          ...prev[activePackKey],
          priceConfig: nextConfig,
        },
      }))
      setPriceSaveFeedback('saved_sample')
      return
    }

    const productRef = activeLiveProduct.productRef
    setPriceSaveFeedback('saving')
    try {
      const response = await fetch(`/api/merchant/products/${encodeURIComponent(activeLiveProduct.apiProductId)}/pricing`, {
        method: 'PATCH',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: nextConfig.configuredMode,
          currency: nextConfig.currency,
          tiers: nextConfig.tiers,
          rangeMinMinor: nextConfig.rangeMinMinor,
          rangeMaxMinor: nextConfig.rangeMaxMinor,
          validUntil: nextConfig.validUntil,
        }),
      })

      if (response.status === 404 || response.status === 501) {
        // 诚实降级：接口未接通时保留用户输入，明确提示未写入数据库
        setPriceSaveFeedback('degraded')
        return
      }

      if (!response.ok) {
        setPriceSaveFeedback(response.status === 403 ? 'forbidden' : response.status === 400 ? 'invalid' : 'error')
        return
      }

      const saved = toStoredPrice(await response.json(), activeLiveProduct.priceDisplay)
      setLivePriceByProductRef((prev) => ({ ...prev, [productRef]: saved }))
      setPriceSaveFeedback('saved_live')
    } catch {
      setPriceSaveFeedback('error')
    }
  }

  const displayProductTitle = useMemo(() => {
    if (isUsingLive && activeLiveProduct) {
      if (locale === 'en' && CJK_TEST_RE.test(activeLiveProduct.nameZh)) {
        return `${activeLiveProduct.sku} (${activeLiveProduct.slug})`
      }
      return `${activeLiveProduct.nameZh} · ${activeLiveProduct.sku}`
    }
    return locale === 'en' ? activeSampleBundle.productNameEn : activeSampleBundle.productNameZh
  }, [isUsingLive, activeLiveProduct, locale, activeSampleBundle])

  const displayCategoryLabel = useMemo(() => {
    if (isUsingLive && activeLiveProduct) {
      return activeLiveProduct.productRef
    }
    return locale === 'en' ? activeSampleBundle.categoryNameEn : activeSampleBundle.categoryNameZh
  }, [isUsingLive, activeLiveProduct, locale, activeSampleBundle])

  const activeLiveNextCursor = isUsingLive && activeLiveProduct ? (liveNextCursorByProductRef[activeLiveProduct.productRef] ?? null) : null
  const activeTabDomId = `${baseId}-tab-${activePackKey}`

  return (
    <div data-variant-workbench="" className="min-w-0 space-y-6">
      {/* 工作区脱敏上下文摘要（零 36 位 UUID） */}
      <dl className="grid grid-cols-1 gap-3 rounded-[var(--radius-card)] border border-line bg-surface p-4 text-xs shadow-[var(--shadow-card)] sm:grid-cols-3">
        <div className="min-w-0">
          <dt className="text-ink-muted">{copy.workspaceMeta.workspaceLabel}</dt>
          <dd className="mt-0.5 font-mono font-medium text-ink [overflow-wrap:anywhere]">{context.workspaceRef}</dd>
        </div>
        <div className="min-w-0">
          <dt className="text-ink-muted">{copy.workspaceMeta.accountLabel}</dt>
          <dd className="mt-0.5 font-mono font-medium text-ink [overflow-wrap:anywhere]">{context.accountRef}</dd>
        </div>
        <div className="min-w-0">
          <dt className="text-ink-muted">{copy.workspaceMeta.referenceDateLabel}</dt>
          <dd className="mt-0.5 font-mono font-medium tabular-nums text-ink">
            <time dateTime={todayIsoDate}>{todayIsoDate}</time>
          </dd>
        </div>
      </dl>

      {/* 后台真实商品与型号 API 同步及降级提示卡片 */}
      <section
        aria-labelledby={`${baseId}-live-sync-heading`}
        className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] sm:p-5"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            <h2 id={`${baseId}-live-sync-heading`} className="type-body-strong text-ink [overflow-wrap:anywhere]">
              {copy.liveSync.heading}
            </h2>
            <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.liveSync.description}</p>
          </div>
          <Button
            type="button"
            variant="outline"
            disabled={liveSyncState === 'loading'}
            onClick={() => void syncLiveCatalog()}
            className="min-h-11 max-w-full whitespace-normal"
          >
            {liveSyncState === 'loading' ? copy.liveSync.syncing : copy.liveSync.syncButton}
          </Button>
        </div>

        {liveSyncState === 'degraded' ? (
          <div
            role="status"
            data-api-degraded="variants-read-unconnected"
            className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-3.5 text-xs text-ink [overflow-wrap:anywhere]"
          >
            {copy.liveSync.degradedRead}
          </div>
        ) : null}

        {liveSyncState === 'empty' ? (
          <p role="status" className="rounded-[var(--radius-control)] border border-line bg-canvas p-3 text-xs text-ink-muted [overflow-wrap:anywhere]">
            {copy.liveSync.emptyCatalog}
          </p>
        ) : null}

        {liveSyncState === 'auth' || liveSyncState === 'forbidden' || liveSyncState === 'unavailable' ? (
          <div
            role="alert"
            data-live-sync-error={liveSyncState}
            className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3.5 text-xs text-danger"
          >
            <p className="min-w-0 flex-1 font-medium [overflow-wrap:anywhere]">
              {liveSyncState === 'auth'
                ? copy.liveSync.errorAuth
                : liveSyncState === 'forbidden'
                  ? copy.liveSync.errorForbidden
                  : copy.liveSync.errorUnavailable}
            </p>
            {liveSyncState === 'auth' ? (
              <a
                href="/login"
                className="inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2 font-medium text-ink"
              >
                {copy.liveSync.signInAction}
              </a>
            ) : liveSyncState === 'unavailable' ? (
              <Button
                type="button"
                variant="outline"
                data-action="retry-live-sync"
                onClick={() => void syncLiveCatalog()}
                className="min-h-11 whitespace-normal"
              >
                {copy.liveSync.retryAction}
              </Button>
            ) : null}
          </div>
        ) : null}

        {liveProducts.length > 0 ? (
          <div className="flex flex-wrap items-end justify-between gap-3 border-t border-line pt-3">
            <div className="min-w-0 flex-1 space-y-1">
              <label htmlFor={`${baseId}-live-product-select`} className="block text-xs font-medium text-ink-muted">
                {copy.liveSync.selectLiveProductLabel}
              </label>
              <select
                id={`${baseId}-live-product-select`}
                name="liveProductRef"
                aria-invalid="false"
                value={activeLiveProduct?.productRef ?? ''}
                onChange={(e) => void handleSelectLiveProduct(e.target.value)}
                className="min-h-11 w-full min-w-0 max-w-md rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink"
              >
                {liveProducts.map((prod) => {
                  const labelText =
                    locale === 'en' && CJK_TEST_RE.test(prod.nameZh) ? `${prod.sku} (${prod.productRef})` : `${prod.nameZh} · ${prod.sku} (${prod.productRef})`
                  return (
                    <option key={prod.productRef} value={prod.productRef}>
                      {labelText}
                    </option>
                  )
                })}
              </select>
            </div>

            {activeLiveNextCursor !== null ? (
              <Button
                type="button"
                variant="outline"
                data-action="load-more-variants"
                disabled={liveLoadingMore}
                onClick={() => void handleLoadMoreLiveVariants()}
                className="min-h-11 whitespace-normal"
              >
                {liveLoadingMore ? copy.liveSync.loadingMore : copy.liveSync.loadMore}
              </Button>
            ) : null}
          </div>
        ) : null}
      </section>

      {isUsingLive ? (
        <VariantManageForm
          key={activeContextKey}
          locale={locale}
          apiProductId={activeLiveProduct.apiProductId}
          onChanged={async () => {
            const fresh = await fetchVariantsForProduct(activeLiveProduct, null)
            if (fresh.kind !== 'ok') return
            setLiveVariantsByProductRef((prev) => ({ ...prev, [activeLiveProduct.productRef]: fresh.variants }))
            setLiveNextCursorByProductRef((prev) => ({ ...prev, [activeLiveProduct.productRef]: fresh.nextCursor }))
          }}
        />
      ) : null}

      {liveOnly ? (
        isUsingLive ? (
          <>
            <section
              aria-label={displayProductTitle}
              className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] sm:p-5"
            >
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
                <div className="min-w-0 flex-1 basis-60 space-y-0.5">
                  <p className="type-body-strong text-ink [overflow-wrap:anywhere]">{displayProductTitle}</p>
                  <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{displayCategoryLabel}</p>
                </div>

                <fieldset className="flex flex-wrap gap-2">
                  <legend className="sr-only">{copy.stage.groupLabel}</legend>
                  <button
                    type="button"
                    data-stage-toggle="CATALOG"
                    aria-pressed={viewStage === 'CATALOG'}
                    onClick={() => setViewStage('CATALOG')}
                    className={`inline-flex min-h-11 items-center rounded-[var(--radius-control)] border px-3.5 py-2 text-xs font-medium transition-colors ${
                      viewStage === 'CATALOG' ? 'border-brand bg-brand-soft text-ink' : 'border-line bg-surface text-ink-muted hover:text-ink'
                    }`}
                  >
                    {copy.stage.catalog}
                  </button>
                  <button
                    type="button"
                    data-stage-toggle="DRAFT"
                    aria-pressed={viewStage === 'DRAFT'}
                    onClick={() => setViewStage('DRAFT')}
                    className={`inline-flex min-h-11 items-center rounded-[var(--radius-control)] border px-3.5 py-2 text-xs font-medium transition-colors ${
                      viewStage === 'DRAFT' ? 'border-brand bg-brand-soft text-ink' : 'border-line bg-surface text-ink-muted hover:text-ink'
                    }`}
                  >
                    {copy.stage.draft}
                  </button>
                </fieldset>
              </div>
            </section>

            <div className="min-w-0 grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
              <VariantSpecsTable
                locale={locale}
                copy={copy}
                viewStage={viewStage}
                variants={activeVariants}
                activeVariantRef={activeVariantRef}
                onSelectVariant={(variantRef) =>
                  setSelectedVariantByContext((prev) => ({
                    ...prev,
                    [activeContextKey]: variantRef,
                  }))
                }
                onUpdateSpecSource={handleUpdateSpecSource}
                onUpdateSpecSourceRef={handleUpdateSpecSourceRef}
                onTogglePublicListing={handleTogglePublicListing}
                storedOnly
              />

              <VariantPriceValidityPanel
                contextKey={`${activeContextKey}:${priceRevision}`}
                canEdit={activeStoredPrice?.canEdit ?? true}
                showProjection={false}
                copy={copy}
                todayIsoDate={todayIsoDate}
                activeVariant={activeVariant}
                priceConfig={activePriceConfig}
                saveFeedback={priceSaveFeedback}
                onSavePriceConfig={handleSavePriceConfig}
              />
            </div>
          </>
        ) : liveSyncState === 'empty' ? (
          <section
            data-variants-live-empty="true"
            className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]"
          >
            <div className="space-y-1.5">
              <h2 className="type-h3 font-semibold text-ink">{locale === 'en' ? 'No products in your workspace yet' : '当前工作台还没有任何产品'}</h2>
              <p className="type-body text-ink-muted">
                {locale === 'en'
                  ? 'Create your first product SKU before configuring model variants, specification provenance, and public price validity.'
                  : '请先创建首个产品 SKU，随后即可在此配置型号变体、参数事实出处与公开价格有效期。'}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <a
                href="/products/new-sku"
                data-action="create-first-product-sku"
                className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
              >
                {locale === 'en' ? 'Create Product SKU' : '新建产品 SKU'}
              </a>
              <a
                href="/products"
                className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
              >
                {copy.backToProducts}
              </a>
            </div>
          </section>
        ) : null
      ) : (
        <>
          {/* 四套跨品类行业包示例单行 Tab 切换栏（MWG tabs：单行横向滚动、下划线形状指示、无 aria-controls、支持方向键/Home/End） */}
          <section
            aria-labelledby={`${baseId}-packs-heading`}
            className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] sm:p-5"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 flex-1 basis-60 space-y-1">
                <h2 id={`${baseId}-packs-heading`} className="type-body-strong text-ink [overflow-wrap:anywhere]">
                  {copy.packs.sectionTitle}
                </h2>
                <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.packs.sectionHint}</p>
              </div>
              <span className="inline-flex items-center rounded-[var(--radius-pill)] border border-line bg-surface-muted px-3 py-1 text-xs font-medium text-ink-muted">
                {isUsingLive ? copy.liveSync.activeSourceLive : copy.liveSync.activeSourceSample}
              </span>
            </div>

            <div role="tablist" aria-label={copy.packs.tablistLabel} className="flex min-w-0 flex-nowrap gap-2 overflow-x-auto border-b border-line pb-1">
              {INDUSTRY_SAMPLE_KEYS.map((packKey, idx) => {
                const selected = !isUsingLive && activePackKey === packKey
                const tabId = `${baseId}-tab-${packKey}`
                return (
                  <button
                    key={packKey}
                    ref={(el) => {
                      tabRefs.current[packKey] = el
                    }}
                    id={tabId}
                    type="button"
                    role="tab"
                    data-pack-key={packKey}
                    aria-selected={selected}
                    tabIndex={selected || (isUsingLive && idx === 0) ? 0 : -1}
                    onClick={() => selectIndustryPack(packKey)}
                    onKeyDown={(e) => handleTabKeyDown(e, idx)}
                    className={`inline-flex min-h-11 flex-none items-center gap-2 border-b-2 px-3.5 py-2 text-sm font-medium whitespace-nowrap transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand ${
                      selected ? 'border-brand text-brand' : 'border-transparent text-ink-muted hover:text-ink'
                    }`}
                  >
                    <span>{copy.packs.items[packKey].tabLabel}</span>
                  </button>
                )
              })}
            </div>

            {/* 目录资料（CATALOG）与草稿核对（DRAFT）双视图阶段切换栏 */}
            <div role="tabpanel" aria-labelledby={activeTabDomId} className="min-w-0">
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
                <div className="min-w-0 flex-1 basis-60 space-y-0.5">
                  <p className="type-body-strong text-ink [overflow-wrap:anywhere]">{displayProductTitle}</p>
                  <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                    {!isUsingLive ? `${copy.packs.items[activePackKey].industryLabel} · ` : ''}
                    {displayCategoryLabel}
                  </p>
                </div>

                <fieldset className="flex flex-wrap gap-2">
                  <legend className="sr-only">{copy.stage.groupLabel}</legend>
                  <button
                    type="button"
                    data-stage-toggle="CATALOG"
                    aria-pressed={viewStage === 'CATALOG'}
                    onClick={() => setViewStage('CATALOG')}
                    className={`inline-flex min-h-11 items-center rounded-[var(--radius-control)] border px-3.5 py-2 text-xs font-medium transition-colors ${
                      viewStage === 'CATALOG' ? 'border-brand bg-brand-soft text-ink' : 'border-line bg-surface text-ink-muted hover:text-ink'
                    }`}
                  >
                    {copy.stage.catalog}
                  </button>
                  <button
                    type="button"
                    data-stage-toggle="DRAFT"
                    aria-pressed={viewStage === 'DRAFT'}
                    onClick={() => setViewStage('DRAFT')}
                    className={`inline-flex min-h-11 items-center rounded-[var(--radius-control)] border px-3.5 py-2 text-xs font-medium transition-colors ${
                      viewStage === 'DRAFT' ? 'border-brand bg-brand-soft text-ink' : 'border-line bg-surface text-ink-muted hover:text-ink'
                    }`}
                  >
                    {copy.stage.draft}
                  </button>
                </fieldset>
              </div>
            </div>
          </section>

          {/* 主工作区：左列型号规格与来源门禁 + 右列公开价格有效期与买家编译产物投影 */}
          <div className="min-w-0 grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
            <VariantSpecsTable
              locale={locale}
              copy={copy}
              viewStage={viewStage}
              variants={activeVariants}
              activeVariantRef={activeVariantRef}
              onSelectVariant={(variantRef) =>
                setSelectedVariantByContext((prev) => ({
                  ...prev,
                  [activeContextKey]: variantRef,
                }))
              }
              onUpdateSpecSource={handleUpdateSpecSource}
              onUpdateSpecSourceRef={handleUpdateSpecSourceRef}
              onTogglePublicListing={handleTogglePublicListing}
              storedOnly={isUsingLive}
            />

            <VariantPriceValidityPanel
              contextKey={isUsingLive ? `${activeContextKey}:${priceRevision}` : activeContextKey}
              canEdit={activeStoredPrice?.canEdit ?? true}
              showProjection={!isUsingLive}
              copy={copy}
              todayIsoDate={todayIsoDate}
              activeVariant={activeVariant}
              priceConfig={activePriceConfig}
              saveFeedback={priceSaveFeedback}
              onSavePriceConfig={handleSavePriceConfig}
            />
          </div>
        </>
      )}
    </div>
  )
}

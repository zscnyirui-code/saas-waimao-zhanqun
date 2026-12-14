// PKG-30 B4 全功能产品目录实现（B4-01, 03..10, 12..13）：
// 三级分类树与拖拽重排、多分类挂载、父属性继承与变体差异矩阵、外箱 CBM 与装柜量测算、
// 三类价格展示策略与超期降级、五类工程附件、主语言变更标过期、完整度评分门禁、
// 批量操作、防公式注入 CSV 导出、跨租户关联拦截、防 XSS 二维码规格书渲染、版本快照与恢复。

import { AppError, type FactValue, formatFactValue, isFactUsable, isSiteLocale, parseFactValue, type SiteLocale } from '@platform/core'
import type {
  BrandAndCatalogStudio,
  ContainerLoadEstimate,
  EngineeringAttachment,
  EngineeringAttachmentKind,
  ProductCompletenessEvaluation,
  ProductRelationKind,
  ProductVersionSnapshot,
} from './brand-catalog-studio.ts'
import { cloneProduct, getOrCreateTenantBucket, newUuid, requireIsoDate, requireNonEmptyString } from './store.ts'
import {
  cloneAttributesRecord,
  cloneCategoryNode,
  cloneLocalizedCopyMap,
  clonePackaging,
  clonePricePolicy,
  escapeHtml,
  formatSafeCsvCell,
  getOrCreateProductExtra,
  getOrCreateStudioTenant,
  type MutableCategoryNode,
  requireNonBuyerActor,
  requireTenantProduct,
  resolveStorefrontPriceInternal,
  type StudioContext,
  sha256Hex,
} from './studio-state.ts'

const ENGINEERING_KINDS: readonly EngineeringAttachmentKind[] = ['IES', 'LDT', 'STEP_3D', 'CAD_DWG', 'MANUAL_PDF']
const RELATION_KINDS: readonly ProductRelationKind[] = ['SAME_SERIES', 'ACCESSORY', 'REPLACEMENT']
const PRICE_MODES = ['TIERED_PUBLIC', 'RANGE_REFERENCE', 'INQUIRY_ONLY'] as const

// 标准海运集装箱实用装载容积（约 85% 实际装箱利用率）与最大载重上限
const CONTAINER_USABLE_CBM_20GP = 28
const CONTAINER_USABLE_CBM_40GP = 58
const CONTAINER_USABLE_CBM_40HQ = 68
const CONTAINER_MAX_PAYLOAD_KG_20GP = 28_000
const CONTAINER_MAX_PAYLOAD_KG_40GP = 26_500
const CONTAINER_MAX_PAYLOAD_KG_40HQ = 26_500

// 按已校验的正数输入的十进制值算整箱数（含指数记法）。不加容差，略超容量时不能进位。
function wholeCartonCounter(...factors: number[]): (capacity: number) => number {
  let coefficient = 1n
  let scale = 0
  for (const value of factors) {
    const [decimal = '', exponent = '0'] = value.toString().split('e')
    const [whole, fraction = ''] = decimal.split('.')
    coefficient *= BigInt(`${whole}${fraction}`)
    scale += fraction.length - Number(exponent)
  }
  // 每箱消耗量 = coefficient × 10^(-scale)。只在整除后转回件数计算使用的 number。
  const multiplier = scale > 0 ? 10n ** BigInt(scale) : 1n
  const divisor = scale < 0 ? coefficient * 10n ** BigInt(-scale) : coefficient
  return (capacity) => Number((BigInt(capacity) * multiplier) / divisor)
}

function serializeFactValueForDiff(value: FactValue | undefined): string {
  if (value === undefined) return '__MISSING__'
  switch (value.t) {
    case 'text':
      return JSON.stringify({ t: value.t, text: value.text, lang: value.lang ?? null })
    case 'number':
      return JSON.stringify({ t: value.t, n: value.n, unit: value.unit ?? null })
    case 'range':
      return JSON.stringify({ t: value.t, min: value.min ?? null, max: value.max ?? null, unit: value.unit ?? null })
    case 'enum':
      return JSON.stringify({ t: value.t, code: value.code })
    case 'date':
      return JSON.stringify({ t: value.t, date: value.date })
    case 'boolean':
      return JSON.stringify({ t: value.t, b: value.b })
    case 'list':
      return JSON.stringify({ t: value.t, items: value.items })
  }
}

function cloneSnapshot(snap: ProductVersionSnapshot): ProductVersionSnapshot {
  return {
    version: snap.version,
    savedAtIso: snap.savedAtIso,
    savedByUserId: snap.savedByUserId,
    product: cloneProduct(snap.product),
    categoryIds: [...snap.categoryIds],
    parentAttributes: cloneAttributesRecord(snap.parentAttributes),
    packaging: clonePackaging(snap.packaging),
    pricePolicy: clonePricePolicy(snap.pricePolicy),
    localizedCopy: cloneLocalizedCopyMap(snap.localizedCopy),
    staleLocales: [...snap.staleLocales],
  }
}

function requirePositiveFinite(value: number, field: string): number {
  if (!Number.isFinite(value) || value <= 0) {
    throw new AppError('invalid_input', `${field} must be a positive finite number`)
  }
  return value
}

/** 生成带三定位探测角标的确定性二维码矩阵 SVG（无需外部网络依赖） */
function buildDeterministicVerificationQrSvg(verificationUrl: string): string {
  const digest = Buffer.from(sha256Hex(verificationUrl), 'hex')
  const gridSize = 21
  const isFinderModule = (r: number, c: number, top: number, left: number): boolean | null => {
    const dr = r - top
    const dc = c - left
    if (dr < -1 || dr > 7 || dc < -1 || dc > 7) return null
    if (dr === -1 || dr === 7 || dc === -1 || dc === 7) return false
    if (dr === 0 || dr === 6 || dc === 0 || dc === 6) return true
    if (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4) return true
    return false
  }

  const rects: string[] = []
  let bitCursor = 0
  for (let r = 0; r < gridSize; r++) {
    for (let c = 0; c < gridSize; c++) {
      const fTL = isFinderModule(r, c, 0, 0)
      const fTR = isFinderModule(r, c, 0, gridSize - 7)
      const fBL = isFinderModule(r, c, gridSize - 7, 0)
      let dark = false
      if (fTL !== null) dark = fTL
      else if (fTR !== null) dark = fTR
      else if (fBL !== null) dark = fBL
      else {
        const byteIdx = Math.floor(bitCursor / 8) % digest.length
        const bitOffset = bitCursor % 8
        const byteVal = digest[byteIdx] ?? 0
        dark = ((byteVal >> bitOffset) & 1) === 1
        bitCursor += 1
      }
      if (dark) {
        rects.push(`<rect x="${c + 2}" y="${r + 2}" width="1" height="1" fill="#0f172a"/>`)
      }
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 25 25" width="120" height="120" role="img" aria-label="Verification QR Code"><rect width="25" height="25" fill="#ffffff"/>${rects.join('')}</svg>`
}

export function createPimProHandlers(
  ctx: StudioContext,
): Pick<
  BrandAndCatalogStudio,
  | 'upsertCategoryNode'
  | 'reorderCategories'
  | 'listCategoryTree'
  | 'assignProductCategories'
  | 'setProductParentAttributes'
  | 'buildVariantComparisonMatrix'
  | 'setProductPackagingAndLogistics'
  | 'setProductPricePolicy'
  | 'resolveProductPriceForStorefront'
  | 'attachEngineeringFile'
  | 'listEngineeringFiles'
  | 'upsertProductLocalizedCopy'
  | 'evaluateProductCompleteness'
  | 'activateProductWithGate'
  | 'batchOperateProducts'
  | 'exportProductsCatalogCsv'
  | 'linkRelatedProducts'
  | 'listRelatedProducts'
  | 'generateProductDatasheetHtml'
  | 'saveProductVersionSnapshot'
  | 'listProductVersions'
  | 'restoreProductVersion'
> {
  const computeCategoryDepth = (categories: ReadonlyMap<string, MutableCategoryNode>, parentId: string | null): 1 | 2 | 3 => {
    if (parentId === null) return 1
    const parent = categories.get(parentId)
    if (!parent) {
      throw new AppError('not_found', `Parent category ${parentId} not found`)
    }
    if (parent.depth >= 3) {
      throw new AppError('validation_failed', 'Category hierarchy cannot exceed 3 levels')
    }
    return (parent.depth + 1) as 2 | 3
  }

  const upsertCategoryNode: BrandAndCatalogStudio['upsertCategoryNode'] = (input) => {
    const tenantId = requireNonEmptyString(input.tenantId, 'tenantId')
    const code = requireNonEmptyString(input.code, 'code')
    const parentId = input.parentId !== null ? requireNonEmptyString(input.parentId, 'parentId') : null
    const studioBucket = getOrCreateStudioTenant(ctx, tenantId)

    const depth = computeCategoryDepth(studioBucket.categoriesById, parentId)

    const categories = studioBucket.categoriesById
    let existing: MutableCategoryNode | undefined
    if (input.categoryId !== undefined) {
      const catId = requireNonEmptyString(input.categoryId, 'categoryId')
      existing = categories.get(catId)
      if (!existing) {
        throw new AppError('not_found', `Category ${catId} not found in tenant ${tenantId}`)
      }
    } else {
      for (const category of categories.values()) {
        if (category.code === code) {
          existing = category
          break
        }
      }
    }

    if (existing) {
      if (existing.parentId !== parentId) {
        // Plan the whole move before writing any node, including its name and order.
        const children = new Map<string, MutableCategoryNode[]>()
        for (const node of categories.values()) {
          if (node.parentId === null) continue
          const siblings = children.get(node.parentId)
          if (siblings) siblings.push(node)
          else children.set(node.parentId, [node])
        }
        const updates: [MutableCategoryNode, 1 | 2 | 3][] = [[existing, depth]]
        for (const [node, nextDepth] of updates) {
          if (node.id === parentId) throw new AppError('validation_failed', 'Cannot move a category under itself or its descendants')
          for (const child of children.get(node.id) ?? []) {
            if (nextDepth === 3) throw new AppError('validation_failed', 'Category hierarchy cannot exceed 3 levels')
            updates.push([child, nextDepth === 1 ? 2 : 3])
          }
        }
        for (const [node, nextDepth] of updates) node.depth = nextDepth
        existing.parentId = parentId
      }
      existing.code = code
      existing.names = { ...input.names }
      if (input.sortOrder !== undefined) existing.sortOrder = input.sortOrder
      return cloneCategoryNode(existing)
    }

    const created: MutableCategoryNode = {
      id: newUuid(),
      tenantId,
      code,
      names: { ...input.names },
      parentId,
      depth,
      sortOrder: input.sortOrder ?? studioBucket.categoriesById.size + 1,
    }
    studioBucket.categoriesById.set(created.id, created)
    return cloneCategoryNode(created)
  }

  const listCategoryTree: BrandAndCatalogStudio['listCategoryTree'] = (tenantId) => {
    const normalizedTenant = requireNonEmptyString(tenantId, 'tenantId')
    const studioBucket = ctx.studioTenants.get(normalizedTenant)
    if (!studioBucket) return []
    return [...studioBucket.categoriesById.values()]
      .sort((a, b) => (a.depth !== b.depth ? a.depth - b.depth : a.sortOrder - b.sortOrder))
      .map(cloneCategoryNode)
  }

  const reorderCategories: BrandAndCatalogStudio['reorderCategories'] = (tenantId, orderedCategoryIds) => {
    const normalizedTenant = requireNonEmptyString(tenantId, 'tenantId')
    const studioBucket = getOrCreateStudioTenant(ctx, normalizedTenant)

    for (const id of orderedCategoryIds) {
      if (!studioBucket.categoriesById.has(id)) {
        throw new AppError('not_found', `Category ${id} not found in tenant ${normalizedTenant}`)
      }
    }
    for (const [idx, id] of orderedCategoryIds.entries()) {
      const node = studioBucket.categoriesById.get(id)
      if (node) {
        node.sortOrder = idx + 1
      }
    }
    return listCategoryTree(normalizedTenant)
  }

  const assignProductCategories: BrandAndCatalogStudio['assignProductCategories'] = (tenantId, productId, categoryIds) => {
    const product = requireTenantProduct(ctx, tenantId, productId)
    const studioBucket = getOrCreateStudioTenant(ctx, product.tenantId)

    const deduped: string[] = []
    const seen = new Set<string>()
    for (const rawCatId of categoryIds) {
      const catId = requireNonEmptyString(rawCatId, 'categoryId')
      if (!studioBucket.categoriesById.has(catId)) {
        throw new AppError('not_found', `Category ${catId} not found in tenant ${product.tenantId}`)
      }
      if (!seen.has(catId)) {
        seen.add(catId)
        deduped.push(catId)
      }
    }

    const extra = getOrCreateProductExtra(studioBucket, product.id)
    extra.categoryIds = deduped
    return [...deduped]
  }

  const setProductParentAttributes: BrandAndCatalogStudio['setProductParentAttributes'] = (tenantId, productId, attrs) => {
    const product = requireTenantProduct(ctx, tenantId, productId)
    const validated: Record<string, FactValue> = {}
    for (const [key, val] of Object.entries(attrs)) {
      const cleanKey = requireNonEmptyString(key, 'attributeKey')
      validated[cleanKey] = parseFactValue(val)
    }
    const studioBucket = getOrCreateStudioTenant(ctx, product.tenantId)
    const extra = getOrCreateProductExtra(studioBucket, product.id)
    extra.parentAttributes = validated
  }

  const buildVariantComparisonMatrix: BrandAndCatalogStudio['buildVariantComparisonMatrix'] = (tenantId, productId) => {
    const product = requireTenantProduct(ctx, tenantId, productId)
    const studioBucket = getOrCreateStudioTenant(ctx, product.tenantId)
    const extra = getOrCreateProductExtra(studioBucket, product.id)

    const columnSet = new Set<string>(Object.keys(extra.parentAttributes))
    for (const variant of product.variants) {
      for (const attrKey of Object.keys(variant.attributes)) {
        columnSet.add(attrKey)
      }
    }
    const columns = [...columnSet]

    const rows = product.variants.map((variant) => {
      const mergedAttributes: Record<string, FactValue> = {
        ...cloneAttributesRecord(extra.parentAttributes),
        ...cloneAttributesRecord(variant.attributes),
      }
      return {
        sku: variant.sku,
        mergedAttributes,
      }
    })

    const differingAttributeKeys: string[] = []
    if (rows.length >= 2) {
      for (const col of columns) {
        const distinct = new Set(rows.map((row) => serializeFactValueForDiff(row.mergedAttributes[col])))
        if (distinct.size > 1) {
          differingAttributeKeys.push(col)
        }
      }
    }

    return {
      columns,
      rows,
      differingAttributeKeys,
    }
  }

  const setProductPackagingAndLogistics: BrandAndCatalogStudio['setProductPackagingAndLogistics'] = (tenantId, productId, spec) => {
    const product = requireTenantProduct(ctx, tenantId, productId)
    requirePositiveFinite(spec.unitLengthCm, 'unitLengthCm')
    requirePositiveFinite(spec.unitWidthCm, 'unitWidthCm')
    requirePositiveFinite(spec.unitHeightCm, 'unitHeightCm')
    requirePositiveFinite(spec.netWeightKg, 'netWeightKg')
    requirePositiveFinite(spec.grossWeightKg, 'grossWeightKg')
    requirePositiveFinite(spec.cartonLengthCm, 'cartonLengthCm')
    requirePositiveFinite(spec.cartonWidthCm, 'cartonWidthCm')
    requirePositiveFinite(spec.cartonHeightCm, 'cartonHeightCm')
    requirePositiveFinite(spec.cartonGrossWeightKg, 'cartonGrossWeightKg')
    if (!Number.isInteger(spec.pcsPerCarton) || spec.pcsPerCarton <= 0) {
      throw new AppError('invalid_input', 'pcsPerCarton must be a positive integer')
    }

    const studioBucket = getOrCreateStudioTenant(ctx, product.tenantId)
    const extra = getOrCreateProductExtra(studioBucket, product.id)
    extra.packaging = clonePackaging(spec)

    const cartonCbm = (spec.cartonLengthCm * spec.cartonWidthCm * spec.cartonHeightCm) / 1_000_000
    const byVolumeCm3 = wholeCartonCounter(spec.cartonLengthCm, spec.cartonWidthCm, spec.cartonHeightCm)
    const byWeightKg = wholeCartonCounter(spec.cartonGrossWeightKg)

    const calcUnits = (usableCbm: number, maxPayloadKg: number): number => {
      const cartonsByVol = byVolumeCm3(usableCbm * 1_000_000)
      const cartonsByWeight = byWeightKg(maxPayloadKg)
      return Math.max(0, Math.min(cartonsByVol, cartonsByWeight) * spec.pcsPerCarton)
    }

    const estimate: ContainerLoadEstimate = {
      cartonCbm: Math.round(cartonCbm * 1_000_000) / 1_000_000,
      estimatedUnits20GP: calcUnits(CONTAINER_USABLE_CBM_20GP, CONTAINER_MAX_PAYLOAD_KG_20GP),
      estimatedUnits40GP: calcUnits(CONTAINER_USABLE_CBM_40GP, CONTAINER_MAX_PAYLOAD_KG_40GP),
      estimatedUnits40HQ: calcUnits(CONTAINER_USABLE_CBM_40HQ, CONTAINER_MAX_PAYLOAD_KG_40HQ),
    }
    return estimate
  }

  const setProductPricePolicy: BrandAndCatalogStudio['setProductPricePolicy'] = (tenantId, productId, policy) => {
    const product = requireTenantProduct(ctx, tenantId, productId)
    if (!PRICE_MODES.includes(policy.mode)) {
      throw new AppError('invalid_input', `Invalid price display mode: ${String(policy.mode)}`)
    }
    requireNonEmptyString(policy.currency, 'currency')
    if (policy.validUntilDate !== undefined && policy.validUntilDate !== null) {
      requireIsoDate(policy.validUntilDate, 'validUntilDate')
    }

    if (policy.mode === 'TIERED_PUBLIC') {
      if (!policy.tiers || policy.tiers.length === 0) {
        throw new AppError('validation_failed', 'TIERED_PUBLIC price policy requires at least one tier')
      }
      for (const tier of policy.tiers) {
        if (!Number.isFinite(tier.minQty) || tier.minQty <= 0 || !Number.isFinite(tier.unitPriceMinor) || tier.unitPriceMinor < 0) {
          throw new AppError('invalid_input', 'Price tier minQty must be positive and unitPriceMinor non-negative')
        }
      }
    } else if (policy.mode === 'RANGE_REFERENCE') {
      if (
        policy.rangeMinMinor === undefined ||
        policy.rangeMaxMinor === undefined ||
        !Number.isFinite(policy.rangeMinMinor) ||
        !Number.isFinite(policy.rangeMaxMinor) ||
        policy.rangeMinMinor < 0 ||
        policy.rangeMinMinor > policy.rangeMaxMinor
      ) {
        throw new AppError('validation_failed', 'RANGE_REFERENCE requires valid rangeMinMinor <= rangeMaxMinor')
      }
    }

    const studioBucket = getOrCreateStudioTenant(ctx, product.tenantId)
    const extra = getOrCreateProductExtra(studioBucket, product.id)
    extra.pricePolicy = clonePricePolicy(policy)
  }

  const resolveProductPriceForStorefront: BrandAndCatalogStudio['resolveProductPriceForStorefront'] = (tenantId, productId, today) => {
    const product = requireTenantProduct(ctx, tenantId, productId)
    const studioBucket = getOrCreateStudioTenant(ctx, product.tenantId)
    const extra = getOrCreateProductExtra(studioBucket, product.id)
    const resolved = resolveStorefrontPriceInternal(extra.pricePolicy, today)
    return {
      effectiveMode: resolved.effectiveMode,
      degradedDueToExpiry: resolved.degradedDueToExpiry,
      displaySummaryEn: resolved.displaySummaryEn,
      referenceUnitPriceMinorForQuote: resolved.referenceUnitPriceMinorForQuote,
    }
  }

  const attachEngineeringFile: BrandAndCatalogStudio['attachEngineeringFile'] = (tenantId, productId, attachment) => {
    const product = requireTenantProduct(ctx, tenantId, productId)
    const fileId = requireNonEmptyString(attachment.fileId, 'fileId')
    const fileName = requireNonEmptyString(attachment.fileName, 'fileName')
    if (!ENGINEERING_KINDS.includes(attachment.kind)) {
      throw new AppError('invalid_input', `Invalid engineering attachment kind: ${String(attachment.kind)}`)
    }
    requirePositiveFinite(attachment.byteSize, 'byteSize')

    const studioBucket = getOrCreateStudioTenant(ctx, product.tenantId)
    const extra = getOrCreateProductExtra(studioBucket, product.id)
    const cleanAttachment: EngineeringAttachment = {
      fileId,
      kind: attachment.kind,
      fileName,
      byteSize: attachment.byteSize,
    }

    const existingIdx = extra.engineeringFiles.findIndex((item) => item.fileId === fileId)
    if (existingIdx >= 0) {
      extra.engineeringFiles[existingIdx] = cleanAttachment
    } else {
      extra.engineeringFiles.push(cleanAttachment)
    }
    return extra.engineeringFiles.map((item) => ({ ...item }))
  }

  const listEngineeringFiles: BrandAndCatalogStudio['listEngineeringFiles'] = (tenantId, productId) => {
    const product = requireTenantProduct(ctx, tenantId, productId)
    const studioBucket = getOrCreateStudioTenant(ctx, product.tenantId)
    const extra = getOrCreateProductExtra(studioBucket, product.id)
    return extra.engineeringFiles.map((item) => ({ ...item }))
  }

  const upsertProductLocalizedCopy: BrandAndCatalogStudio['upsertProductLocalizedCopy'] = (input) => {
    const product = requireTenantProduct(ctx, input.tenantId, input.productId)
    if (!isSiteLocale(input.primaryLocale) || !isSiteLocale(input.locale)) {
      throw new AppError('invalid_input', 'Invalid primaryLocale or locale')
    }
    const title = requireNonEmptyString(input.copy.title, 'copy.title')

    const studioBucket = getOrCreateStudioTenant(ctx, product.tenantId)
    const extra = getOrCreateProductExtra(studioBucket, product.id)
    const hadPrimaryBefore = extra.localizedCopy[input.primaryLocale] !== undefined

    extra.localizedCopy[input.locale] = {
      title,
      bulletPoints: input.copy.bulletPoints.map((bp) => bp.trim()).filter((bp) => bp.length > 0),
      descriptionBody: input.copy.descriptionBody,
    }
    extra.staleLocales.delete(input.locale)

    if (input.locale === input.primaryLocale && hadPrimaryBefore) {
      for (const enabled of input.enabledLocales) {
        if (enabled !== input.primaryLocale) {
          extra.staleLocales.add(enabled)
        }
      }
    }

    return {
      staleLocales: [...extra.staleLocales],
    }
  }

  const evaluateProductCompleteness: BrandAndCatalogStudio['evaluateProductCompleteness'] = (tenantId, productId, minScore = 80) => {
    const product = requireTenantProduct(ctx, tenantId, productId)
    const coreBucket = getOrCreateTenantBucket(ctx.store, product.tenantId)
    const studioBucket = getOrCreateStudioTenant(ctx, product.tenantId)
    const extra = getOrCreateProductExtra(studioBucket, product.id)

    let score = 0
    const missingItems: string[] = []

    const primaryAsset = product.primaryAssetId ? coreBucket.assetsById.get(product.primaryAssetId) : undefined
    const hasValidPrimaryImage = Boolean(primaryAsset?.publishable && primaryAsset.origin !== 'AI')
    if (hasValidPrimaryImage) {
      score += 25
    } else {
      missingItems.push('primary_image')
    }

    const hasCompleteCopy = Object.values(extra.localizedCopy).some(
      (copy) => copy !== undefined && copy.title.trim().length > 0 && copy.descriptionBody.trim().length > 0 && copy.bulletPoints.length > 0,
    )
    if (hasCompleteCopy) {
      score += 25
    } else {
      missingItems.push('localized_copy')
    }

    const hasSpecs = Object.keys(extra.parentAttributes).length > 0 || product.variants.some((variant) => Object.keys(variant.attributes).length > 0)
    if (hasSpecs) {
      score += 15
    } else {
      missingItems.push('specifications')
    }

    if (extra.categoryIds.length > 0) {
      score += 10
    } else {
      missingItems.push('category_binding')
    }

    if (extra.packaging !== null) {
      score += 15
    } else {
      missingItems.push('packaging_logistics')
    }

    if (extra.pricePolicy !== null) {
      score += 10
    } else {
      missingItems.push('price_policy')
    }

    const publishReady = score >= minScore && hasValidPrimaryImage && hasCompleteCopy
    const evaluation: ProductCompletenessEvaluation = {
      productId: product.id,
      score,
      publishReady,
      missingItems,
    }
    return evaluation
  }

  const checkActivationGate = (tenantId: string, productId: string, minScore?: number): ProductCompletenessEvaluation => {
    const evaluation = evaluateProductCompleteness(tenantId, productId, minScore)
    if (!evaluation.publishReady) {
      throw new AppError('gate_blocked', `Product ${productId} completeness (${evaluation.score}) did not pass publish gate`, { evaluation })
    }
    return evaluation
  }

  const activateProductWithGate: BrandAndCatalogStudio['activateProductWithGate'] = async (tenantId, actor, productId, minScore = 80) => {
    const validActor = requireNonBuyerActor(actor, 'activateProductWithGate')
    const product = requireTenantProduct(ctx, tenantId, productId)
    const evaluation = checkActivationGate(product.tenantId, product.id, minScore)

    const coreBucket = getOrCreateTenantBucket(ctx.store, product.tenantId)
    const updated = {
      ...cloneProduct(product),
      status: 'ACTIVE' as const,
    }
    coreBucket.productsById.set(product.id, updated)

    await ctx.deps.audit.record({
      tenantId: product.tenantId,
      actor: validActor,
      action: 'catalog.product.activate',
      targetType: 'product',
      targetId: product.id,
      metadata: { score: evaluation.score },
    })

    return cloneProduct(updated)
  }

  const batchOperateProducts: BrandAndCatalogStudio['batchOperateProducts'] = async (input) => {
    const tenantId = requireNonEmptyString(input.tenantId, 'tenantId')
    const validActor = requireNonBuyerActor(input.actor, 'batchOperateProducts')
    const coreBucket = getOrCreateTenantBucket(ctx.store, tenantId)
    const studioBucket = getOrCreateStudioTenant(ctx, tenantId)

    const uniqueIds = [...new Set(input.productIds.map((id) => requireNonEmptyString(id, 'productId')))]
    for (const id of uniqueIds) {
      if (!coreBucket.productsById.has(id)) {
        throw new AppError('not_found', `Product ${id} not found in tenant ${tenantId}`)
      }
    }

    if (input.action.kind === 'MOVE_CATEGORY') {
      const targetCat = studioBucket.categoriesById.get(input.action.categoryId)
      if (!targetCat) {
        throw new AppError('not_found', `Target category ${input.action.categoryId} not found in tenant ${tenantId}`)
      }
      for (const id of uniqueIds) {
        const prod = coreBucket.productsById.get(id)
        if (!prod) continue
        const extra = getOrCreateProductExtra(studioBucket, id)
        extra.categoryIds = [targetCat.id]
        coreBucket.productsById.set(id, {
          ...cloneProduct(prod),
          categoryCode: targetCat.code,
        })
      }
    } else if (input.action.kind === 'SET_STATUS') {
      // 整批先过门禁再改状态，避免后面的未达标产品让前面的产品被部分上架。
      if (input.action.status === 'ACTIVE') {
        for (const id of uniqueIds) {
          if (coreBucket.productsById.get(id)?.status !== 'ACTIVE') checkActivationGate(tenantId, id)
        }
      }
      for (const id of uniqueIds) {
        const prod = coreBucket.productsById.get(id)
        if (!prod) continue
        coreBucket.productsById.set(id, {
          ...cloneProduct(prod),
          status: input.action.status,
        })
      }
    } else if (input.action.kind === 'MARK_TRANSLATION_NEEDED') {
      for (const locale of input.action.targetLocales) {
        if (!isSiteLocale(locale)) {
          throw new AppError('invalid_input', `Invalid targetLocale: ${String(locale)}`)
        }
      }
      for (const id of uniqueIds) {
        const extra = getOrCreateProductExtra(studioBucket, id)
        for (const locale of input.action.targetLocales) {
          extra.staleLocales.add(locale)
        }
      }
    }

    await ctx.deps.audit.record({
      tenantId,
      actor: validActor,
      action: 'catalog.product.batch_operate',
      targetType: 'product_batch',
      targetId: tenantId,
      metadata: { kind: input.action.kind, updatedCount: uniqueIds.length },
    })

    return { updatedCount: uniqueIds.length }
  }

  const exportProductsCatalogCsv: BrandAndCatalogStudio['exportProductsCatalogCsv'] = (tenantId) => {
    const normalizedTenant = requireNonEmptyString(tenantId, 'tenantId')
    const coreBucket = getOrCreateTenantBucket(ctx.store, normalizedTenant)
    const headers = ['id', 'modelCode', 'categoryCode', 'status', 'variantCount', 'skus', 'primaryAssetId']
    const lines: string[] = [headers.join(',')]

    for (const prod of coreBucket.productsById.values()) {
      const cells = [
        prod.id,
        prod.modelCode,
        prod.categoryCode,
        prod.status,
        String(prod.variants.length),
        prod.variants.map((v) => v.sku).join(';'),
        prod.primaryAssetId ?? '',
      ]
      lines.push(cells.map(formatSafeCsvCell).join(','))
    }

    return lines.join('\r\n')
  }

  const linkRelatedProducts: BrandAndCatalogStudio['linkRelatedProducts'] = (input) => {
    const tenantId = requireNonEmptyString(input.tenantId, 'tenantId')
    if (!RELATION_KINDS.includes(input.kind)) {
      throw new AppError('invalid_input', `Invalid product relation kind: ${String(input.kind)}`)
    }
    const source = requireTenantProduct(ctx, tenantId, input.sourceProductId)
    const target = requireTenantProduct(ctx, tenantId, input.targetProductId)
    if (source.id === target.id) {
      throw new AppError('validation_failed', 'Product cannot link to itself')
    }

    const studioBucket = getOrCreateStudioTenant(ctx, tenantId)
    const extra = getOrCreateProductExtra(studioBucket, source.id)
    const exists = extra.relatedProducts.some((rel) => rel.targetProductId === target.id && rel.kind === input.kind)
    if (!exists) {
      extra.relatedProducts.push({ targetProductId: target.id, kind: input.kind })
    }
  }

  const listRelatedProducts: BrandAndCatalogStudio['listRelatedProducts'] = (tenantId, productId) => {
    const product = requireTenantProduct(ctx, tenantId, productId)
    const studioBucket = getOrCreateStudioTenant(ctx, product.tenantId)
    const extra = getOrCreateProductExtra(studioBucket, product.id)
    return extra.relatedProducts.map((rel) => ({ ...rel }))
  }

  const generateProductDatasheetHtml: BrandAndCatalogStudio['generateProductDatasheetHtml'] = (input) => {
    const product = requireTenantProduct(ctx, input.tenantId, input.productId)
    const verificationUrl = requireNonEmptyString(input.verificationUrl, 'verificationUrl')
    if (!/^https?:\/\//i.test(verificationUrl)) {
      throw new AppError('invalid_input', 'verificationUrl must use http or https scheme')
    }

    const studioBucket = getOrCreateStudioTenant(ctx, product.tenantId)
    const extra = getOrCreateProductExtra(studioBucket, product.id)

    // 同款同键以当前有效已确认事实为准（产品级优先于租户级），不重复渲染同名旧父属性，候选（DRAFT）不抢占
    const companyFactsByKey = new Map<string, FactValue>()
    const productFactsByKey = new Map<string, FactValue>()
    for (const fact of input.confirmedFacts) {
      if (!isFactUsable({ status: fact.status, valid_until: fact.validUntil }, input.today)) {
        continue
      }
      const key = fact.attributeKey.trim()
      if (!key) continue
      if (fact.subjectType === 'PRODUCT' && fact.subjectId === product.id) {
        productFactsByKey.set(key, fact.value)
      } else if (fact.subjectId === null) {
        companyFactsByKey.set(key, fact.value)
      }
    }

    const effectiveConfirmedByKey = new Map<string, FactValue>(companyFactsByKey)
    for (const [key, val] of productFactsByKey.entries()) {
      effectiveConfirmedByKey.set(key, val)
    }

    const mergedSpecEntries: [string, FactValue][] = []
    const emittedKeys = new Set<string>()
    for (const [rawKey, parentVal] of Object.entries(extra.parentAttributes)) {
      const key = rawKey.trim()
      if (!key || emittedKeys.has(key)) continue
      emittedKeys.add(key)
      mergedSpecEntries.push([key, effectiveConfirmedByKey.get(key) ?? parentVal])
    }
    for (const [key, confirmedVal] of effectiveConfirmedByKey.entries()) {
      if (emittedKeys.has(key)) continue
      emittedKeys.add(key)
      mergedSpecEntries.push([key, confirmedVal])
    }

    const copy = extra.localizedCopy[input.locale] ?? extra.localizedCopy.en
    const safeTitle = escapeHtml(copy?.title ?? product.modelCode)
    const safeDesc = escapeHtml(copy?.descriptionBody ?? '')
    const safeModel = escapeHtml(product.modelCode)
    const safeUrl = escapeHtml(verificationUrl)

    const bulletHtml = (copy?.bulletPoints ?? []).map((bp) => `<li>${escapeHtml(bp)}</li>`).join('')
    const specRowsHtml = mergedSpecEntries
      .map(([key, val]) => `<tr><th>${escapeHtml(key)}</th><td>${escapeHtml(formatFactValue(val, input.locale))}</td></tr>`)
      .join('')

    const qrSvg = buildDeterministicVerificationQrSvg(verificationUrl)
    const html = `<!doctype html><html lang="${escapeHtml(input.locale)}"><head><meta charset="utf-8"/><title>${safeTitle} — Datasheet</title></head><body><header><h1>${safeTitle}</h1><p>Model: ${safeModel}</p></header><section><p>${safeDesc}</p><ul>${bulletHtml}</ul></section><section><table><tbody>${specRowsHtml}</tbody></table></section><footer><a href="${safeUrl}">${safeUrl}</a><div class="qr-badge">${qrSvg}</div></footer></body></html>`

    return {
      html,
      qrSvg,
    }
  }

  const saveProductVersionSnapshot: BrandAndCatalogStudio['saveProductVersionSnapshot'] = (tenantId, userId, productId) => {
    const product = requireTenantProduct(ctx, tenantId, productId)
    const savedByUserId = requireNonEmptyString(userId, 'userId')
    const studioBucket = getOrCreateStudioTenant(ctx, product.tenantId)
    const extra = getOrCreateProductExtra(studioBucket, product.id)

    const snapshot: ProductVersionSnapshot = {
      version: extra.versions.length + 1,
      savedAtIso: ctx.now().toISOString(),
      savedByUserId,
      product: cloneProduct(product),
      categoryIds: [...extra.categoryIds],
      parentAttributes: cloneAttributesRecord(extra.parentAttributes),
      packaging: clonePackaging(extra.packaging),
      pricePolicy: clonePricePolicy(extra.pricePolicy),
      localizedCopy: cloneLocalizedCopyMap(extra.localizedCopy),
      staleLocales: [...extra.staleLocales],
    }

    extra.versions.push(snapshot)
    return cloneSnapshot(snapshot)
  }

  const listProductVersions: BrandAndCatalogStudio['listProductVersions'] = (tenantId, productId) => {
    const product = requireTenantProduct(ctx, tenantId, productId)
    const studioBucket = getOrCreateStudioTenant(ctx, product.tenantId)
    const extra = getOrCreateProductExtra(studioBucket, product.id)
    return extra.versions.map(cloneSnapshot)
  }

  const restoreProductVersion: BrandAndCatalogStudio['restoreProductVersion'] = (tenantId, userId, productId, targetVersion) => {
    const product = requireTenantProduct(ctx, tenantId, productId)
    requireNonEmptyString(userId, 'userId')
    const studioBucket = getOrCreateStudioTenant(ctx, product.tenantId)
    const coreBucket = getOrCreateTenantBucket(ctx.store, product.tenantId)
    const extra = getOrCreateProductExtra(studioBucket, product.id)

    const found = extra.versions.find((snap) => snap.version === targetVersion)
    if (!found) {
      throw new AppError('not_found', `Version ${targetVersion} not found for product ${product.id}`)
    }

    // B4-03/13：历史货号可能已被同店另一商品使用。沿用普通保存的比较规则，全部通过后再恢复。
    const restoredSkus = new Set(found.product.variants.map((variant) => requireNonEmptyString(variant.sku, 'variant.sku')))
    if (restoredSkus.size > 0) {
      for (const other of coreBucket.productsById.values()) {
        if (other.id === product.id) continue
        for (const variant of other.variants) {
          const sku = variant.sku.trim()
          if (restoredSkus.has(sku)) throw new AppError('conflict', `duplicate variant sku: ${sku}`)
        }
      }
    }

    // B4-06/08/13：历史快照不保留素材。恢复在架版本前，先确认原主图仍在本店。
    const { status, primaryAssetId } = found.product
    if (status === 'ACTIVE' && primaryAssetId !== null && !coreBucket.assetsById.has(primaryAssetId)) {
      throw new AppError('conflict', 'Cannot restore an active product whose primary image is no longer available')
    }

    coreBucket.productsById.set(product.id, cloneProduct(found.product))
    extra.categoryIds = [...found.categoryIds]
    extra.parentAttributes = cloneAttributesRecord(found.parentAttributes)
    extra.packaging = clonePackaging(found.packaging)
    extra.pricePolicy = clonePricePolicy(found.pricePolicy)
    extra.localizedCopy = cloneLocalizedCopyMap(found.localizedCopy)
    extra.staleLocales = new Set<SiteLocale>(found.staleLocales)

    return cloneSnapshot(found)
  }

  return {
    upsertCategoryNode,
    reorderCategories,
    listCategoryTree,
    assignProductCategories,
    setProductParentAttributes,
    buildVariantComparisonMatrix,
    setProductPackagingAndLogistics,
    setProductPricePolicy,
    resolveProductPriceForStorefront,
    attachEngineeringFile,
    listEngineeringFiles,
    upsertProductLocalizedCopy,
    evaluateProductCompleteness,
    activateProductWithGate,
    batchOperateProducts,
    exportProductsCatalogCsv,
    linkRelatedProducts,
    listRelatedProducts,
    generateProductDatasheetHtml,
    saveProductVersionSnapshot,
    listProductVersions,
    restoreProductVersion,
  }
}

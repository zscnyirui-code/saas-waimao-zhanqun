// B4 产品信息管理（PIM 多 SKU 变体创建与更新）与 B5 素材库（内容哈希去重、清晰度与水印合规拦截）

import { AppError, DEFAULT_DATA_LEVEL, isDataLevel, parseFactValue } from '@platform/core'
import { type CatalogFactsStore, cloneAsset, cloneProduct, cloneVariants, getOrCreateTenantBucket, newUuid, requireNonEmptyString } from './store.ts'
import type { CatalogFactsService, MediaAssetRecord, ProductCatalogItem } from './types.ts'

const ASSET_ORIGINS = ['MERCHANT', 'LICENSED_STOCK', 'AI'] as const

// B5 最低可发布分辨率门槛：边长 >= 300px 且总像素 >= 160,000（拦截 150x150 等低清缩略图）
const MIN_PUBLISHABLE_SIDE_PX = 300
const MIN_PUBLISHABLE_PIXELS = 160_000
const REFERENCE_HD_PIXELS = 1200 * 900

export function createPimAndAssetsHandlers(store: CatalogFactsStore): Pick<CatalogFactsService, 'upsertProduct' | 'registerAsset'> {
  /** B4 创建或更新产品及多 SKU 变体 */
  const upsertProduct: CatalogFactsService['upsertProduct'] = (input) => {
    const tenantId = requireNonEmptyString(input.tenantId, 'tenantId')
    const modelCode = requireNonEmptyString(input.modelCode, 'modelCode')
    const categoryCode = requireNonEmptyString(input.categoryCode, 'categoryCode')

    if (!Array.isArray(input.variants)) {
      throw new AppError('invalid_input', 'variants must be an array')
    }

    const seenSkus = new Set<string>()
    const seenOptions = new Set<string>()
    for (const variant of input.variants) {
      const sku = requireNonEmptyString(variant.sku, 'variant.sku')
      if (seenSkus.has(sku)) {
        throw new AppError('conflict', `duplicate variant sku: ${sku}`)
      }
      seenSkus.add(sku)
      if (variant.attributes === null || typeof variant.attributes !== 'object' || Array.isArray(variant.attributes)) {
        throw new AppError('invalid_input', 'variant.attributes must be an object')
      }
      // 0330：同一商品内的非空组合唯一。属性按键排序，值由事实解析器按类型重建，保留列表顺序。
      const keys = Object.keys(variant.attributes).sort()
      if (keys.length > 0) {
        const options = JSON.stringify(keys.map((key) => [key, parseFactValue(variant.attributes[key])]))
        if (seenOptions.has(options)) throw new AppError('conflict', 'duplicate variant option combination')
        seenOptions.add(options)
      }
    }

    const bucket = getOrCreateTenantBucket(store, tenantId)

    let primaryAssetId: string | null = null
    if (input.primaryAssetId !== undefined && input.primaryAssetId !== null) {
      primaryAssetId = requireNonEmptyString(input.primaryAssetId, 'primaryAssetId')
      const registeredAsset = bucket.assetsById.get(primaryAssetId)
      if (registeredAsset) {
        // B4-06 / 0330：已登记的主图必须是商户实拍上传，图库授权不代表实拍。
        if (registeredAsset.origin !== 'MERCHANT') {
          throw new AppError('validation_failed', 'Only merchant-uploaded photos can be set as the primary product image')
        }
      } else {
        // 跨租户隔离：若该编号属于其他租户的素材则拒绝引用
        for (const [otherTenantId, otherBucket] of store.tenants.entries()) {
          if (otherTenantId !== tenantId && otherBucket.assetsById.has(primaryAssetId)) {
            throw new AppError('not_found', `primaryAssetId ${primaryAssetId} not found in tenant ${tenantId}`)
          }
        }
      }
    }

    const productId = input.productId === undefined ? null : requireNonEmptyString(input.productId, 'productId')
    const existing = productId === null ? undefined : bucket.productsById.get(productId)
    if (productId !== null && !existing) {
      throw new AppError('not_found', `product ${productId} not found in tenant ${tenantId}`)
    }

    // B4-03 / 0330：变体 SKU 在租户内唯一。沿用请求内的去空格比较，保留原始展示值。
    if (seenSkus.size > 0) {
      for (const product of bucket.productsById.values()) {
        if (product.id === productId) continue
        for (const variant of product.variants) {
          const sku = variant.sku.trim()
          if (seenSkus.has(sku)) throw new AppError('conflict', `duplicate variant sku: ${sku}`)
        }
      }
    }

    if (existing) {
      const updated: ProductCatalogItem = {
        id: existing.id,
        tenantId,
        modelCode,
        categoryCode,
        status: existing.status,
        variants: cloneVariants(input.variants),
        // B4-06：编辑时省略主图表示保留，显式 null 才清除。
        primaryAssetId: input.primaryAssetId === undefined ? existing.primaryAssetId : primaryAssetId,
      }
      bucket.productsById.set(existing.id, updated)
      return cloneProduct(updated)
    }

    const created: ProductCatalogItem = {
      id: newUuid(),
      tenantId,
      modelCode,
      categoryCode,
      status: 'DRAFT',
      variants: cloneVariants(input.variants),
      primaryAssetId,
    }
    bucket.productsById.set(created.id, created)
    return cloneProduct(created)
  }

  /** B5 登记素材：按租户+sha256 去重，计算质量分并拦截带第三方水印或低分辨率素材 */
  const registerAsset: CatalogFactsService['registerAsset'] = (input) => {
    const tenantId = requireNonEmptyString(input.tenantId, 'tenantId')
    const sha256 = requireNonEmptyString(input.sha256, 'sha256')
    if (!Number.isFinite(input.width) || input.width <= 0 || !Number.isFinite(input.height) || input.height <= 0) {
      throw new AppError('invalid_input', 'asset width and height must be positive finite numbers')
    }
    if (!ASSET_ORIGINS.includes(input.origin)) {
      throw new AppError('invalid_input', `invalid asset origin: ${String(input.origin)}`)
    }
    const dataLevel = input.dataLevel ?? DEFAULT_DATA_LEVEL
    if (!isDataLevel(dataLevel)) {
      throw new AppError('invalid_input', `invalid dataLevel: ${String(input.dataLevel)}`)
    }

    const bucket = getOrCreateTenantBucket(store, tenantId)
    const existingId = bucket.assetIdBySha256.get(sha256)
    if (existingId) {
      const existing = bucket.assetsById.get(existingId)
      if (existing) {
        return cloneAsset(existing)
      }
    }

    const pixels = input.width * input.height
    const resolutionOk = input.width >= MIN_PUBLISHABLE_SIDE_PX && input.height >= MIN_PUBLISHABLE_SIDE_PX && pixels >= MIN_PUBLISHABLE_PIXELS
    const publishable = !input.hasThirdPartyWatermark && resolutionOk

    const rawScore = Math.min(1, pixels / REFERENCE_HD_PIXELS) * (input.hasThirdPartyWatermark ? 0.2 : 1)
    const qualityScore = Math.round(rawScore * 1000) / 1000

    const record: MediaAssetRecord = {
      id: newUuid(),
      tenantId,
      sha256,
      width: input.width,
      height: input.height,
      origin: input.origin,
      hasThirdPartyWatermark: Boolean(input.hasThirdPartyWatermark),
      dataLevel,
      qualityScore,
      publishable,
    }
    bucket.assetsById.set(record.id, record)
    bucket.assetIdBySha256.set(sha256, record.id)
    return cloneAsset(record)
  }

  return {
    upsertProduct,
    registerAsset,
  }
}

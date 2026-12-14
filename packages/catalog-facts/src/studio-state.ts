// PKG-30 内部多租户工作台状态与跨模块共享辅助函数（严格按 tenantId 隔离）

import crypto from 'node:crypto'
import { type Actor, AppError, currencyExponent, type FactValue, isCurrencyCode, money, type SiteLocale, toMajorString } from '@platform/core'
import type {
  BrandAndCatalogStudioDeps,
  BrandVoiceConfig,
  CategoryNode,
  CompanyContactsConfig,
  CompanyProfileRecord,
  EngineeringAttachment,
  FactoryGalleryGroup,
  LocalizedProductCopy,
  PackagingAndLogisticsSpec,
  ProductPricePolicy,
  ProductRelationKind,
  ProductVersionSnapshot,
  ResolvedStorefrontPriceView,
  TradeTermsProfile,
} from './brand-catalog-studio.ts'
import {
  type CatalogFactsStore,
  cloneFactValue,
  createCatalogFactsStore,
  getOrCreateTenantBucket,
  lookupCatalogServiceStore,
  requireIsoDate,
  requireNonEmptyString,
  validateActorShape,
} from './store.ts'
import type { MediaAssetRecord, ProductCatalogItem } from './types.ts'

export const FACTORY_GALLERY_GROUPS: readonly FactoryGalleryGroup[] = [
  'EXTERIOR',
  'WORKSHOP',
  'PRODUCTION_LINE',
  'TESTING_LAB',
  'WAREHOUSE',
  'EXHIBITION',
  'TEAM',
]

export interface MutableCategoryNode {
  readonly id: string
  readonly tenantId: string
  code: string
  names: Readonly<Partial<Record<SiteLocale, string>>>
  parentId: string | null
  depth: 1 | 2 | 3
  sortOrder: number
}

export interface MutableProductExtra {
  categoryIds: string[]
  parentAttributes: Record<string, FactValue>
  packaging: PackagingAndLogisticsSpec | null
  pricePolicy: ProductPricePolicy | null
  engineeringFiles: EngineeringAttachment[]
  localizedCopy: Partial<Record<SiteLocale, LocalizedProductCopy>>
  staleLocales: Set<SiteLocale>
  relatedProducts: { readonly targetProductId: string; readonly kind: ProductRelationKind }[]
  versions: ProductVersionSnapshot[]
}

export interface MutableAssetExtra {
  readonly altTexts: Partial<Record<SiteLocale, { readonly altText: string; readonly confirmed: boolean }>>
  readonly pageBindings: Map<string, 'DRAFT' | 'PUBLISHED'>
}

export interface StudioTenantBucket {
  companyProfile: CompanyProfileRecord | null
  tradeTerms: TradeTermsProfile | null
  contacts: CompanyContactsConfig | null
  brandVoice: BrandVoiceConfig | null
  readonly factoryGallery: Record<FactoryGalleryGroup, string[]>
  readonly categoriesById: Map<string, MutableCategoryNode>
  readonly productExtrasById: Map<string, MutableProductExtra>
  readonly assetExtrasById: Map<string, MutableAssetExtra>
}

export interface StudioContext {
  readonly deps: BrandAndCatalogStudioDeps
  readonly store: CatalogFactsStore
  readonly now: () => Date
  readonly studioTenants: Map<string, StudioTenantBucket>
}

export function createStudioContext(deps: BrandAndCatalogStudioDeps): StudioContext {
  const existingStore = lookupCatalogServiceStore(deps.catalogFacts)
  const store = existingStore ?? createCatalogFactsStore(deps.audit)
  const now = deps.now ?? (() => new Date())
  return {
    deps,
    store,
    now,
    studioTenants: new Map<string, StudioTenantBucket>(),
  }
}

export function getOrCreateStudioTenant(ctx: StudioContext, tenantId: string): StudioTenantBucket {
  const normalized = requireNonEmptyString(tenantId, 'tenantId')
  let bucket = ctx.studioTenants.get(normalized)
  if (!bucket) {
    bucket = {
      companyProfile: null,
      tradeTerms: null,
      contacts: null,
      brandVoice: null,
      factoryGallery: {
        EXTERIOR: [],
        WORKSHOP: [],
        PRODUCTION_LINE: [],
        TESTING_LAB: [],
        WAREHOUSE: [],
        EXHIBITION: [],
        TEAM: [],
      },
      categoriesById: new Map(),
      productExtrasById: new Map(),
      assetExtrasById: new Map(),
    }
    ctx.studioTenants.set(normalized, bucket)
  }
  return bucket
}

export function getOrCreateProductExtra(studioBucket: StudioTenantBucket, productId: string): MutableProductExtra {
  let extra = studioBucket.productExtrasById.get(productId)
  if (!extra) {
    extra = {
      categoryIds: [],
      parentAttributes: {},
      packaging: null,
      pricePolicy: null,
      engineeringFiles: [],
      localizedCopy: {},
      staleLocales: new Set<SiteLocale>(),
      relatedProducts: [],
      versions: [],
    }
    studioBucket.productExtrasById.set(productId, extra)
  }
  return extra
}

export function getOrCreateAssetExtra(studioBucket: StudioTenantBucket, assetId: string): MutableAssetExtra {
  let extra = studioBucket.assetExtrasById.get(assetId)
  if (!extra) {
    extra = {
      altTexts: {},
      pageBindings: new Map(),
    }
    studioBucket.assetExtrasById.set(assetId, extra)
  }
  return extra
}

export function requireNonBuyerActor(actor: unknown, action: string): Actor {
  const valid = validateActorShape(actor)
  if (valid.type === 'BUYER') {
    throw new AppError('forbidden', `${action} cannot be performed by BUYER`)
  }
  return valid
}

export function requireTenantProduct(ctx: StudioContext, tenantId: string, productId: string): ProductCatalogItem {
  const normalizedTenant = requireNonEmptyString(tenantId, 'tenantId')
  const normalizedProduct = requireNonEmptyString(productId, 'productId')
  const coreBucket = getOrCreateTenantBucket(ctx.store, normalizedTenant)
  const product = coreBucket.productsById.get(normalizedProduct)
  if (!product) {
    throw new AppError('not_found', `Product ${normalizedProduct} not found in tenant ${normalizedTenant}`)
  }
  return product
}

export function requireTenantAsset(ctx: StudioContext, tenantId: string, assetId: string): MediaAssetRecord {
  const normalizedTenant = requireNonEmptyString(tenantId, 'tenantId')
  const normalizedAsset = requireNonEmptyString(assetId, 'assetId')
  const coreBucket = getOrCreateTenantBucket(ctx.store, normalizedTenant)
  const asset = coreBucket.assetsById.get(normalizedAsset)
  if (!asset) {
    throw new AppError('not_found', `Asset ${normalizedAsset} not found in tenant ${normalizedTenant}`)
  }
  return asset
}

export function sha256Hex(payload: string): string {
  return crypto.createHash('sha256').update(payload).digest('hex')
}

export function escapeHtml(raw: string): string {
  return raw.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

export function cloneAttributesRecord(attrs: Readonly<Record<string, FactValue>>): Record<string, FactValue> {
  const out: Record<string, FactValue> = {}
  for (const [k, v] of Object.entries(attrs)) {
    out[k] = cloneFactValue(v)
  }
  return out
}

export function clonePackaging(spec: PackagingAndLogisticsSpec | null): PackagingAndLogisticsSpec | null {
  if (!spec) return null
  return {
    unitLengthCm: spec.unitLengthCm,
    unitWidthCm: spec.unitWidthCm,
    unitHeightCm: spec.unitHeightCm,
    netWeightKg: spec.netWeightKg,
    grossWeightKg: spec.grossWeightKg,
    pcsPerCarton: spec.pcsPerCarton,
    cartonLengthCm: spec.cartonLengthCm,
    cartonWidthCm: spec.cartonWidthCm,
    cartonHeightCm: spec.cartonHeightCm,
    cartonGrossWeightKg: spec.cartonGrossWeightKg,
    ...(spec.hsCode !== undefined ? { hsCode: spec.hsCode } : {}),
  }
}

export function clonePricePolicy(policy: ProductPricePolicy | null): ProductPricePolicy | null {
  if (!policy) return null
  return {
    mode: policy.mode,
    currency: policy.currency,
    ...(policy.validUntilDate !== undefined ? { validUntilDate: policy.validUntilDate } : {}),
    ...(policy.tiers !== undefined ? { tiers: policy.tiers.map((t) => ({ minQty: t.minQty, unitPriceMinor: t.unitPriceMinor })) } : {}),
    ...(policy.rangeMinMinor !== undefined ? { rangeMinMinor: policy.rangeMinMinor } : {}),
    ...(policy.rangeMaxMinor !== undefined ? { rangeMaxMinor: policy.rangeMaxMinor } : {}),
  }
}

export function cloneLocalizedCopyMap(map: Readonly<Partial<Record<SiteLocale, LocalizedProductCopy>>>): Partial<Record<SiteLocale, LocalizedProductCopy>> {
  const out: Partial<Record<SiteLocale, LocalizedProductCopy>> = {}
  for (const [loc, copy] of Object.entries(map) as [SiteLocale, LocalizedProductCopy | undefined][]) {
    if (copy) {
      out[loc] = {
        title: copy.title,
        bulletPoints: [...copy.bulletPoints],
        descriptionBody: copy.descriptionBody,
      }
    }
  }
  return out
}

export function cloneCategoryNode(node: MutableCategoryNode): CategoryNode {
  return {
    id: node.id,
    tenantId: node.tenantId,
    code: node.code,
    names: { ...node.names },
    parentId: node.parentId,
    depth: node.depth,
    sortOrder: node.sortOrder,
  }
}

function formatMinorForCurrency(amountMinor: number, rawCurrency: string): string {
  const normalizedCurrency = rawCurrency.trim().toUpperCase()
  if (isCurrencyCode(normalizedCurrency) && Number.isSafeInteger(amountMinor)) {
    return toMajorString(money(amountMinor, normalizedCurrency))
  }
  const exp = isCurrencyCode(normalizedCurrency) ? currencyExponent(normalizedCurrency) : 2
  return (amountMinor / 10 ** exp).toFixed(exp)
}

export function resolveStorefrontPriceInternal(
  policy: ProductPricePolicy | null,
  todayRaw: string,
  requestedQty?: number,
): ResolvedStorefrontPriceView & { readonly matchedTierUnitPriceMinor: number | null } {
  const today = requireIsoDate(todayRaw, 'today')
  if (!policy || policy.mode === 'INQUIRY_ONLY') {
    return {
      effectiveMode: 'INQUIRY_ONLY',
      degradedDueToExpiry: false,
      displaySummaryEn: 'Contact us for quotation',
      referenceUnitPriceMinorForQuote: null,
      matchedTierUnitPriceMinor: null,
    }
  }

  if (policy.validUntilDate !== undefined && policy.validUntilDate !== null && today >= policy.validUntilDate) {
    return {
      effectiveMode: 'INQUIRY_ONLY',
      degradedDueToExpiry: true,
      displaySummaryEn: 'Contact us for updated quotation',
      referenceUnitPriceMinorForQuote: null,
      matchedTierUnitPriceMinor: null,
    }
  }

  if (policy.mode === 'TIERED_PUBLIC') {
    const sortedTiers = [...(policy.tiers ?? [])].sort((a, b) => a.minQty - b.minQty)
    if (sortedTiers.length === 0) {
      return {
        effectiveMode: 'INQUIRY_ONLY',
        degradedDueToExpiry: false,
        displaySummaryEn: 'Contact us for quotation',
        referenceUnitPriceMinorForQuote: null,
        matchedTierUnitPriceMinor: null,
      }
    }
    const firstTier = sortedTiers[0] as { readonly minQty: number; readonly unitPriceMinor: number }
    let matchedUnit: number | null = requestedQty === undefined ? firstTier.unitPriceMinor : null
    if (requestedQty !== undefined) {
      for (const tier of sortedTiers) {
        if (requestedQty >= tier.minQty) {
          matchedUnit = tier.unitPriceMinor
        }
      }
    }
    const lowestUnit = Math.min(...sortedTiers.map((t) => t.unitPriceMinor))
    return {
      effectiveMode: 'TIERED_PUBLIC',
      degradedDueToExpiry: false,
      displaySummaryEn: `From ${policy.currency} ${formatMinorForCurrency(lowestUnit, policy.currency)} (MOQ ${firstTier.minQty})`,
      referenceUnitPriceMinorForQuote: matchedUnit,
      matchedTierUnitPriceMinor: matchedUnit,
    }
  }

  const minMinor = policy.rangeMinMinor ?? 0
  const maxMinor = policy.rangeMaxMinor ?? minMinor
  const midpoint = Math.round((minMinor + maxMinor) / 2)
  return {
    effectiveMode: 'RANGE_REFERENCE',
    degradedDueToExpiry: false,
    displaySummaryEn: `${policy.currency} ${formatMinorForCurrency(minMinor, policy.currency)} - ${formatMinorForCurrency(maxMinor, policy.currency)} (Reference)`,
    referenceUnitPriceMinorForQuote: midpoint,
    matchedTierUnitPriceMinor: null,
  }
}

/** CSV 防公式注入（CWE-1236）+ RFC-4180 单元格转义 */
export function formatSafeCsvCell(raw: string | null | undefined): string {
  const s = raw ?? ''
  const trimmedStart = s.trimStart()
  const neutralized = /^[=+\-@\t\r]/.test(trimmedStart) ? `'${s}` : s
  if (neutralized.includes('"') || neutralized.includes(',') || neutralized.includes('\n') || neutralized.includes('\r')) {
    return `"${neutralized.replace(/"/g, '""')}"`
  }
  return neutralized
}

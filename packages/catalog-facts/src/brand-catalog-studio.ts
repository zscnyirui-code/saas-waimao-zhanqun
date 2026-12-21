// PKG-30：B3 企业与品牌档案全集 + B4 全功能产品目录/装柜/价格策略/完整度/规格书/版本栈 + B5 多尺寸派生/场景主体不变性/线上引用删保护契约与实现入口。

import type { Actor, AuditSink, FactRecord, FactValue, SiteLocale } from '@platform/core'
import { createBrandProfileHandlers } from './brand-profile-impl.ts'
import { createMediaStudioHandlers } from './media-studio-impl.ts'
import { createPimProHandlers } from './pim-pro-impl.ts'
import { createStudioContext } from './studio-state.ts'
import type { CatalogFactsService, MediaAssetRecord, ProductCatalogItem } from './types.ts'

// ---------------- B3 企业与品牌档案（B3-01..08） ----------------

export type BrandVoicePreset = 'PROFESSIONAL' | 'FRIENDLY' | 'TECHNICAL'
export type SelfHostedFontKey = 'system' | 'inter' | 'noto-sans' | 'noto-serif' | 'source-sans' | 'ibm-plex-sans' | 'manrope'
export type FactoryGalleryGroup = 'EXTERIOR' | 'WORKSHOP' | 'PRODUCTION_LINE' | 'TESTING_LAB' | 'WAREHOUSE' | 'EXHIBITION' | 'TEAM'
export type IncotermStandard = 'EXW' | 'FOB' | 'CIF' | 'DAP' | 'DDP'

export interface CompanyProfileInput {
  readonly tenantId: string
  readonly actor: Actor
  readonly legalNames: Readonly<Partial<Record<SiteLocale, string>>>
  readonly shortNames: Readonly<Partial<Record<SiteLocale, string>>>
  readonly foundedYear: number
  readonly companyType: 'MANUFACTURER' | 'TRADING_COMPANY' | 'COMBINED'
  readonly registeredAddress: string
  readonly factoryAddress?: string
  readonly employeeCount: number
  readonly factoryAreaSqm: number
  readonly productionLineCount: number
  readonly annualCapacityUnits: number
  readonly mainMarkets: readonly string[]
}

export interface CompanyProfileRecord {
  readonly tenantId: string
  readonly legalNames: Readonly<Partial<Record<SiteLocale, string>>>
  readonly shortNames: Readonly<Partial<Record<SiteLocale, string>>>
  readonly foundedYear: number
  readonly companyType: 'MANUFACTURER' | 'TRADING_COMPANY' | 'COMBINED'
  readonly registeredAddress: string
  readonly factoryAddress: string | null
  readonly employeeCount: number
  readonly factoryAreaSqm: number
  readonly productionLineCount: number
  readonly annualCapacityUnits: number
  readonly mainMarkets: readonly string[]
  readonly syncedNumericFactIds: Readonly<Record<'founded_year' | 'employee_count' | 'factory_area_sqm' | 'production_lines' | 'annual_capacity', string>>
  readonly updatedAtIso: string
}

export interface TradeTermsProfile {
  readonly tenantId: string
  readonly defaultIncoterm: IncotermStandard
  readonly defaultLoadingPort: string
  readonly paymentTermsSummary: string
  readonly standardLeadTimeDays: number
  readonly moqPolicy: string
  readonly samplePolicy: string
  readonly warrantyAndAfterSales: string
}

export interface ContactChannelVisibilityItem {
  readonly value: string
  readonly publicOnSite: boolean
}

export interface CompanyContactsConfig {
  readonly email?: ContactChannelVisibilityItem
  readonly phone?: ContactChannelVisibilityItem
  readonly whatsapp?: ContactChannelVisibilityItem
  readonly wechat?: ContactChannelVisibilityItem
  readonly address?: ContactChannelVisibilityItem
}

export interface BrandLogoVariants {
  readonly tenantId: string
  readonly sourceAssetId: string
  readonly clarityOk: boolean
  readonly lightBgSvg: string
  readonly darkBgSvg: string
  readonly faviconSvg32: string
}

export interface ExtractedBrandPalette {
  readonly primaryHex: string
  readonly accentHex: string
  readonly onPrimaryTextHex: '#ffffff' | '#0f172a'
  readonly contrastRatioOnPrimary: number
  readonly fontFamily: SelfHostedFontKey
}

export interface BrandVoiceConfig {
  readonly tenantId: string
  readonly preset: BrandVoicePreset
  readonly requiredTerms: readonly string[]
  readonly forbiddenTerms: readonly string[]
}

export interface CompanyStoryDrafts {
  readonly shortBio: string
  readonly mediumStory: string
  readonly fullAboutNarrative: string
  readonly usedFactIds: readonly string[]
}

// ---------------- B4 全功能产品目录（B4-01, 03..10, 12..13） ----------------

export interface CategoryNode {
  readonly id: string
  readonly tenantId: string
  readonly code: string
  readonly names: Readonly<Partial<Record<SiteLocale, string>>>
  readonly parentId: string | null
  readonly depth: 1 | 2 | 3
  readonly sortOrder: number
}

export interface PackagingAndLogisticsSpec {
  readonly unitLengthCm: number
  readonly unitWidthCm: number
  readonly unitHeightCm: number
  readonly netWeightKg: number
  readonly grossWeightKg: number
  readonly pcsPerCarton: number
  readonly cartonLengthCm: number
  readonly cartonWidthCm: number
  readonly cartonHeightCm: number
  readonly cartonGrossWeightKg: number
  readonly hsCode?: string
}

export interface ContainerLoadEstimate {
  readonly cartonCbm: number
  readonly estimatedUnits20GP: number
  readonly estimatedUnits40GP: number
  readonly estimatedUnits40HQ: number
}

export type PriceDisplayMode = 'TIERED_PUBLIC' | 'RANGE_REFERENCE' | 'INQUIRY_ONLY'

export interface ProductPricePolicy {
  readonly mode: PriceDisplayMode
  readonly currency: string
  readonly validUntilDate?: string | null
  readonly tiers?: readonly { readonly minQty: number; readonly unitPriceMinor: number }[]
  readonly rangeMinMinor?: number
  readonly rangeMaxMinor?: number
}

export interface ResolvedStorefrontPriceView {
  readonly effectiveMode: PriceDisplayMode
  readonly degradedDueToExpiry: boolean
  readonly displaySummaryEn: string
  readonly referenceUnitPriceMinorForQuote: number | null
}

export interface QuotePrefillWithCurrencyLine {
  readonly productId: string
  readonly modelCode: string
  readonly quantity: number
  readonly unitPriceMinor: number | null
  readonly currency: string | null
  readonly currencyExponent: number | null
  readonly sourcePolicyMode: PriceDisplayMode | null
  readonly sourcePolicyVersion: string | null
  readonly requiresManualPriceEntry: boolean
}

export interface QuotePrefillWithCurrencyResult {
  readonly incoterm: IncotermStandard
  readonly loadingPort: string
  readonly paymentTermsSummary: string
  readonly requiresHumanApproval: true
  readonly lines: readonly QuotePrefillWithCurrencyLine[]
}

export type EngineeringAttachmentKind = 'IES' | 'LDT' | 'STEP_3D' | 'CAD_DWG' | 'MANUAL_PDF'

export interface EngineeringAttachment {
  readonly fileId: string
  readonly kind: EngineeringAttachmentKind
  readonly fileName: string
  readonly byteSize: number
}

export interface LocalizedProductCopy {
  readonly title: string
  readonly bulletPoints: readonly string[]
  readonly descriptionBody: string
}

export type ProductRelationKind = 'SAME_SERIES' | 'ACCESSORY' | 'REPLACEMENT'

export interface ProductCompletenessEvaluation {
  readonly productId: string
  readonly score: number
  readonly publishReady: boolean
  readonly missingItems: readonly string[]
}

export interface ProductVersionSnapshot {
  readonly version: number
  readonly savedAtIso: string
  readonly savedByUserId: string
  readonly product: ProductCatalogItem
  readonly categoryIds: readonly string[]
  readonly parentAttributes: Readonly<Record<string, FactValue>>
  readonly packaging: PackagingAndLogisticsSpec | null
  readonly pricePolicy: ProductPricePolicy | null
  readonly localizedCopy: Readonly<Partial<Record<SiteLocale, LocalizedProductCopy>>>
  readonly staleLocales: readonly SiteLocale[]
}

// ---------------- B5 媒体处理与使用追踪（B5-02..05, 08..09） ----------------

export interface ResponsiveImageDerivative {
  readonly format: 'webp' | 'avif'
  readonly targetWidth: 400 | 800 | 1600
  readonly targetHeight: number
  readonly cropBox: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
  readonly publicPath: string
}

export interface SceneCompositeValidationInput {
  readonly tenantId: string
  readonly sourceCutoutAssetId: string
  readonly foregroundCutoutMaskSha256: string
  readonly compositedForegroundMaskSha256: string
  readonly backgroundPrompt: string
}

export interface SceneCompositeAssetResult {
  readonly compositeAsset: MediaAssetRecord
  readonly c2paSyntheticTag: true
  readonly euAiActDisclosureRequired: true
  readonly subjectPixelsUnchanged: true
}

export interface VideoTranscodeManifest {
  readonly assetId: string
  readonly hlsPlaylistPath: string
  readonly mp4Fallback720pPath: string
  readonly posterWebpPath: string
  readonly subtitleTracksVtt: Readonly<Record<string, string>>
}

export interface BrandAndCatalogStudioDeps {
  readonly catalogFacts: CatalogFactsService
  readonly audit: AuditSink
  readonly now?: () => Date
}

export interface BrandAndCatalogStudio {
  // B3 企业与品牌档案
  upsertCompanyProfile(
    input: CompanyProfileInput,
    opts?: { readonly autoConfirmFacts?: boolean },
  ): Promise<{ readonly profile: CompanyProfileRecord; readonly pendingSyncPageIds: readonly string[] }>
  getCompanyProfile(tenantId: string): CompanyProfileRecord | null
  setTradeTermsProfile(actor: Actor, profile: TradeTermsProfile): Promise<TradeTermsProfile>
  getTradeTermsProfile(tenantId: string): TradeTermsProfile | null
  prefillQuoteFromCatalogAndTradeTerms(input: {
    readonly tenantId: string
    readonly today: string
    readonly items: readonly { readonly productId: string; readonly quantity: number }[]
  }): {
    readonly incoterm: IncotermStandard
    readonly loadingPort: string
    readonly paymentTermsSummary: string
    readonly lines: readonly {
      readonly productId: string
      readonly modelCode: string
      readonly quantity: number
      readonly unitPriceMinor: number | null
      readonly requiresManualPriceEntry: boolean
    }[]
  }
  prefillQuoteWithSourceCurrency(input: {
    readonly tenantId: string
    readonly today: string
    readonly items: readonly { readonly productId: string; readonly quantity: number }[]
  }): QuotePrefillWithCurrencyResult
  setCompanyContacts(tenantId: string, actor: Actor, contacts: CompanyContactsConfig): Promise<void>
  getStorefrontPublicContacts(tenantId: string): Readonly<Record<string, string>>
  generateBrandLogoVariants(input: {
    readonly tenantId: string
    readonly logoAssetId: string
    readonly brandMonogram: string
    readonly primaryHex: string
  }): BrandLogoVariants
  extractBrandPaletteAndFont(input: { readonly sampleRgbHexes: readonly string[]; readonly fontFamily: SelfHostedFontKey }): ExtractedBrandPalette
  setBrandVoice(actor: Actor, config: BrandVoiceConfig): Promise<BrandVoiceConfig>
  validateCopyAgainstBrandVoice(
    tenantId: string,
    text: string,
  ): {
    readonly compliant: boolean
    readonly missingRequiredTerms: readonly string[]
    readonly hitForbiddenTerms: readonly string[]
  }
  draftCompanyStoryFromConfirmedFacts(input: {
    readonly tenantId: string
    readonly locale: SiteLocale
    readonly facts: readonly FactRecord[]
  }): CompanyStoryDrafts
  assignFactoryGalleryAsset(input: { readonly tenantId: string; readonly group: FactoryGalleryGroup; readonly assetId: string }): readonly string[]
  getFactoryGalleryByGroup(tenantId: string): Readonly<Record<FactoryGalleryGroup, readonly string[]>>

  // B4 全功能产品目录
  upsertCategoryNode(input: {
    readonly tenantId: string
    readonly categoryId?: string
    readonly code: string
    readonly names: Readonly<Partial<Record<SiteLocale, string>>>
    readonly parentId: string | null
    readonly sortOrder?: number
  }): CategoryNode
  reorderCategories(tenantId: string, orderedCategoryIds: readonly string[]): readonly CategoryNode[]
  listCategoryTree(tenantId: string): readonly CategoryNode[]
  assignProductCategories(tenantId: string, productId: string, categoryIds: readonly string[]): readonly string[]
  setProductParentAttributes(tenantId: string, productId: string, attrs: Readonly<Record<string, FactValue>>): void
  buildVariantComparisonMatrix(
    tenantId: string,
    productId: string,
  ): {
    readonly columns: readonly string[]
    readonly rows: readonly { readonly sku: string; readonly mergedAttributes: Readonly<Record<string, FactValue>> }[]
    readonly differingAttributeKeys: readonly string[]
  }
  setProductPackagingAndLogistics(tenantId: string, productId: string, spec: PackagingAndLogisticsSpec): ContainerLoadEstimate
  setProductPricePolicy(tenantId: string, productId: string, policy: ProductPricePolicy): void
  resolveProductPriceForStorefront(tenantId: string, productId: string, today: string): ResolvedStorefrontPriceView
  attachEngineeringFile(tenantId: string, productId: string, attachment: EngineeringAttachment): readonly EngineeringAttachment[]
  listEngineeringFiles(tenantId: string, productId: string): readonly EngineeringAttachment[]
  upsertProductLocalizedCopy(input: {
    readonly tenantId: string
    readonly productId: string
    readonly primaryLocale: SiteLocale
    readonly enabledLocales: readonly SiteLocale[]
    readonly locale: SiteLocale
    readonly copy: LocalizedProductCopy
  }): { readonly staleLocales: readonly SiteLocale[] }
  evaluateProductCompleteness(tenantId: string, productId: string, minScore?: number): ProductCompletenessEvaluation
  activateProductWithGate(tenantId: string, actor: Actor, productId: string, minScore?: number): Promise<ProductCatalogItem>
  batchOperateProducts(input: {
    readonly tenantId: string
    readonly actor: Actor
    readonly productIds: readonly string[]
    readonly action:
      | { readonly kind: 'MOVE_CATEGORY'; readonly categoryId: string }
      | { readonly kind: 'SET_STATUS'; readonly status: 'ACTIVE' | 'ARCHIVED' }
      | { readonly kind: 'MARK_TRANSLATION_NEEDED'; readonly targetLocales: readonly SiteLocale[] }
  }): Promise<{ readonly updatedCount: number }>
  exportProductsCatalogCsv(tenantId: string): string
  linkRelatedProducts(input: {
    readonly tenantId: string
    readonly sourceProductId: string
    readonly targetProductId: string
    readonly kind: ProductRelationKind
  }): void
  listRelatedProducts(tenantId: string, productId: string): readonly { readonly targetProductId: string; readonly kind: ProductRelationKind }[]
  generateProductDatasheetHtml(input: {
    readonly tenantId: string
    readonly productId: string
    readonly locale: 'en' | 'zh-CN'
    readonly today: string
    readonly confirmedFacts: readonly FactRecord[]
    readonly verificationUrl: string
  }): { readonly html: string; readonly qrSvg: string }
  saveProductVersionSnapshot(tenantId: string, userId: string, productId: string): ProductVersionSnapshot
  listProductVersions(tenantId: string, productId: string): readonly ProductVersionSnapshot[]
  restoreProductVersion(tenantId: string, userId: string, productId: string, targetVersion: number): ProductVersionSnapshot

  // B5 媒体处理与引用保护
  buildResponsiveImageDerivatives(input: {
    readonly tenantId: string
    readonly assetId: string
    readonly focalPoint?: { readonly fx: number; readonly fy: number }
  }): readonly ResponsiveImageDerivative[]
  generateMultilingualAltDrafts(input: {
    readonly tenantId: string
    readonly assetId: string
    readonly locales: readonly SiteLocale[]
    readonly confirmedFacts: readonly FactRecord[]
  }): Readonly<Partial<Record<SiteLocale, { readonly altText: string; readonly confirmed: boolean }>>>
  confirmAssetAltText(tenantId: string, assetId: string, locale: SiteLocale, finalAltText: string): void
  createWhiteBgCutoutSpec(input: { readonly tenantId: string; readonly sourceAssetId: string; readonly brightnessDeltaPct?: number }): {
    readonly cutoutAsset: MediaAssetRecord
    readonly backgroundHex: '#ffffff'
    readonly brightnessDeltaPct: number
  }
  composeAiProductScene(input: SceneCompositeValidationInput): SceneCompositeAssetResult
  buildVideoTranscodeAndSubtitles(input: {
    readonly tenantId: string
    readonly assetId: string
    readonly durationSec: number
    readonly transcriptSegments: readonly { readonly startSec: number; readonly endSec: number; readonly texts: Readonly<Record<string, string>> }[]
  }): VideoTranscodeManifest
  bindAssetToPage(input: { readonly tenantId: string; readonly assetId: string; readonly pageId: string; readonly pageStatus: 'DRAFT' | 'PUBLISHED' }): void
  unbindAssetFromPage(input: { readonly tenantId: string; readonly assetId: string; readonly pageId: string }): void
  deleteAssetSafely(tenantId: string, actor: Actor, assetId: string): Promise<{ readonly deleted: true }>
}

export function createBrandAndCatalogStudio(deps: BrandAndCatalogStudioDeps): BrandAndCatalogStudio {
  const ctx = createStudioContext(deps)
  return {
    ...createBrandProfileHandlers(ctx),
    ...createPimProHandlers(ctx),
    ...createMediaStudioHandlers(ctx),
  }
}

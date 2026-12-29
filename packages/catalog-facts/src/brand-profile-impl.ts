// PKG-30 B3 企业与品牌档案实现（B3-01..08）：
// 企业五项数值同步 B2 事实与受影响页面追踪、贸易条款与报价预填、公开联系方式过滤、
// 品牌标志三变体生成、WCAG 4.5 对比度调色板与自托管字体门禁、品牌语气校验、已确认事实故事生成、工厂实拍相册禁 AI 图。

import { AppError, currencyExponent, type FactValue, formatFactValue, isCurrencyCode, isFactUsable } from '@platform/core'
import { brandLogoResolution } from '@platform/core/brand-logo-resolution'
import type {
  BrandAndCatalogStudio,
  BrandLogoVariants,
  BrandVoiceConfig,
  BrandVoicePreset,
  CompanyContactsConfig,
  CompanyProfileRecord,
  ExtractedBrandPalette,
  FactoryGalleryGroup,
  IncotermStandard,
  ProductPricePolicy,
  QuotePrefillWithCurrencyLine,
  SelfHostedFontKey,
  TradeTermsProfile,
} from './brand-catalog-studio.ts'
import { getOrCreateTenantBucket, requireHumanUserActor, requireIsoDate, requireNonEmptyString } from './store.ts'
import {
  escapeHtml,
  FACTORY_GALLERY_GROUPS,
  getOrCreateProductExtra,
  getOrCreateStudioTenant,
  requireNonBuyerActor,
  requireTenantAsset,
  requireTenantProduct,
  resolveStorefrontPriceInternal,
  type StudioContext,
  sha256Hex,
} from './studio-state.ts'
import type { FactEvidenceBinding } from './types.ts'

const CONTACT_CHANNELS = ['email', 'phone', 'whatsapp', 'wechat', 'address'] as const
const COMPANY_TYPES = ['MANUFACTURER', 'TRADING_COMPANY', 'COMBINED'] as const
const INCOTERMS: readonly IncotermStandard[] = ['EXW', 'FOB', 'CIF', 'DAP', 'DDP']
const VOICE_PRESETS: readonly BrandVoicePreset[] = ['PROFESSIONAL', 'FRIENDLY', 'TECHNICAL']
const SELF_HOSTED_FONTS: readonly SelfHostedFontKey[] = ['system', 'inter', 'noto-sans', 'noto-serif', 'source-sans', 'ibm-plex-sans', 'manrope']

type NumericProfileFactKey = 'founded_year' | 'employee_count' | 'factory_area_sqm' | 'production_lines' | 'annual_capacity'

function cloneCompanyProfile(record: CompanyProfileRecord): CompanyProfileRecord {
  return {
    tenantId: record.tenantId,
    legalNames: { ...record.legalNames },
    shortNames: { ...record.shortNames },
    foundedYear: record.foundedYear,
    companyType: record.companyType,
    registeredAddress: record.registeredAddress,
    factoryAddress: record.factoryAddress,
    employeeCount: record.employeeCount,
    factoryAreaSqm: record.factoryAreaSqm,
    productionLineCount: record.productionLineCount,
    annualCapacityUnits: record.annualCapacityUnits,
    mainMarkets: [...record.mainMarkets],
    syncedNumericFactIds: { ...record.syncedNumericFactIds },
    updatedAtIso: record.updatedAtIso,
  }
}

function cloneTradeTerms(profile: TradeTermsProfile): TradeTermsProfile {
  return { ...profile }
}

function cloneBrandVoice(config: BrandVoiceConfig): BrandVoiceConfig {
  return {
    tenantId: config.tenantId,
    preset: config.preset,
    requiredTerms: [...config.requiredTerms],
    forbiddenTerms: [...config.forbiddenTerms],
  }
}

function parseRgbHex(raw: string): { readonly hex: string; readonly r: number; readonly g: number; readonly b: number } {
  const trimmed = raw.trim()
  const shortMatch = /^#([0-9a-f]{3})$/i.exec(trimmed)
  let sixHex: string
  if (shortMatch?.[1]) {
    const [c0 = '0', c1 = '0', c2 = '0'] = shortMatch[1].split('')
    sixHex = `${c0}${c0}${c1}${c1}${c2}${c2}`.toLowerCase()
  } else {
    const fullMatch = /^#([0-9a-f]{6})$/i.exec(trimmed)
    if (!fullMatch?.[1]) {
      throw new AppError('invalid_input', `Invalid RGB hex color: ${raw}`)
    }
    sixHex = fullMatch[1].toLowerCase()
  }
  const r = Number.parseInt(sixHex.slice(0, 2), 16)
  const g = Number.parseInt(sixHex.slice(2, 4), 16)
  const b = Number.parseInt(sixHex.slice(4, 6), 16)
  return { hex: `#${sixHex}`, r, g, b }
}

function rgbToHex(r: number, g: number, b: number): string {
  const clampByte = (v: number): string =>
    Math.max(0, Math.min(255, Math.round(v)))
      .toString(16)
      .padStart(2, '0')
  return `#${clampByte(r)}${clampByte(g)}${clampByte(b)}`
}

/** WCAG 2.1 相对亮度计算 */
function relativeLuminance(r: number, g: number, b: number): number {
  const toLinear = (channel: number): number => {
    const s = channel / 255
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b)
}

function contrastRatio(lumA: number, lumB: number): number {
  const lighter = Math.max(lumA, lumB)
  const darker = Math.min(lumA, lumB)
  return (lighter + 0.05) / (darker + 0.05)
}

const WHITE_LUMINANCE = relativeLuminance(255, 255, 255)
const SLATE_900_LUMINANCE = relativeLuminance(15, 23, 42)

function resolveReadablePrimaryPair(rawHex: string): {
  readonly primaryHex: string
  readonly onPrimaryTextHex: '#ffffff' | '#0f172a'
  readonly contrastRatioOnPrimary: number
} {
  let { hex, r, g, b } = parseRgbHex(rawHex)
  let lum = relativeLuminance(r, g, b)
  let whiteContrast = contrastRatio(lum, WHITE_LUMINANCE)
  let darkContrast = contrastRatio(lum, SLATE_900_LUMINANCE)

  // 若输入色恰处于灰阶中段盲区（两套文字对比度均不足 4.5），微调主色亮度以满足 WCAG AA 4.5 门槛
  let guardSteps = 0
  while (Math.max(whiteContrast, darkContrast) < 4.5 && guardSteps < 32) {
    r = Math.max(0, Math.floor(r * 0.92))
    g = Math.max(0, Math.floor(g * 0.92))
    b = Math.max(0, Math.floor(b * 0.92))
    hex = rgbToHex(r, g, b)
    lum = relativeLuminance(r, g, b)
    whiteContrast = contrastRatio(lum, WHITE_LUMINANCE)
    darkContrast = contrastRatio(lum, SLATE_900_LUMINANCE)
    guardSteps += 1
  }

  const onPrimaryTextHex: '#ffffff' | '#0f172a' = whiteContrast >= darkContrast ? '#ffffff' : '#0f172a'
  const bestRatio = Math.max(whiteContrast, darkContrast)
  return {
    primaryHex: hex,
    onPrimaryTextHex,
    contrastRatioOnPrimary: Math.round(bestRatio * 100) / 100,
  }
}

function requireNonNegativeFinite(value: number, field: string): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new AppError('invalid_input', `${field} must be a non-negative finite number`)
  }
  return value
}

function requireNonNegativeInteger(value: number, field: string): number {
  if (!Number.isInteger(value) || value < 0) {
    throw new AppError('invalid_input', `${field} must be a non-negative integer`)
  }
  return value
}

const STORY_FACT_LABELS_EN: Readonly<Record<string, string>> = {
  founded_year: 'Established in',
  factory_area_sqm: 'Factory area:',
  employee_count: 'Workforce of',
  production_lines: 'Production lines:',
  annual_capacity: 'Annual capacity:',
}

const STORY_FACT_LABELS_ZH_CN: Readonly<Record<string, string>> = {
  founded_year: '创立年份：',
  factory_area_sqm: '厂房面积：',
  employee_count: '员工规模：',
  production_lines: '产线数量：',
  annual_capacity: '年产能：',
}

const STORY_FACT_LABELS_ZH_TW: Readonly<Record<string, string>> = {
  founded_year: '創立年份：',
  factory_area_sqm: '廠房面積：',
  employee_count: '員工規模：',
  production_lines: '產線數量：',
  annual_capacity: '年產能：',
}

export function createBrandProfileHandlers(
  ctx: StudioContext,
): Pick<
  BrandAndCatalogStudio,
  | 'upsertCompanyProfile'
  | 'getCompanyProfile'
  | 'setTradeTermsProfile'
  | 'getTradeTermsProfile'
  | 'prefillQuoteFromCatalogAndTradeTerms'
  | 'prefillQuoteWithSourceCurrency'
  | 'setCompanyContacts'
  | 'getStorefrontPublicContacts'
  | 'generateBrandLogoVariants'
  | 'extractBrandPaletteAndFont'
  | 'setBrandVoice'
  | 'validateCopyAgainstBrandVoice'
  | 'draftCompanyStoryFromConfirmedFacts'
  | 'assignFactoryGalleryAsset'
  | 'getFactoryGalleryByGroup'
> {
  const upsertCompanyProfile: BrandAndCatalogStudio['upsertCompanyProfile'] = async (input, opts) => {
    const tenantId = requireNonEmptyString(input.tenantId, 'tenantId')
    const shouldAutoConfirm = opts?.autoConfirmFacts === true
    const actor = shouldAutoConfirm
      ? requireHumanUserActor(input.actor, 'upsertCompanyProfile').actor
      : requireNonBuyerActor(input.actor, 'upsertCompanyProfile')
    if (!COMPANY_TYPES.includes(input.companyType)) {
      throw new AppError('invalid_input', `Invalid companyType: ${String(input.companyType)}`)
    }
    const registeredAddress = requireNonEmptyString(input.registeredAddress, 'registeredAddress')
    const factoryAddress = input.factoryAddress !== undefined && input.factoryAddress.trim().length > 0 ? input.factoryAddress.trim() : null

    const foundedYear = requireNonNegativeInteger(input.foundedYear, 'foundedYear')
    const employeeCount = requireNonNegativeFinite(input.employeeCount, 'employeeCount')
    const factoryAreaSqm = requireNonNegativeFinite(input.factoryAreaSqm, 'factoryAreaSqm')
    const productionLineCount = requireNonNegativeInteger(input.productionLineCount, 'productionLineCount')
    const annualCapacityUnits = requireNonNegativeFinite(input.annualCapacityUnits, 'annualCapacityUnits')

    const studioBucket = getOrCreateStudioTenant(ctx, tenantId)
    const coreBucket = getOrCreateTenantBucket(ctx.store, tenantId)
    const previous = studioBucket.companyProfile
    const nowIso = ctx.now().toISOString()

    const numericSpecs: readonly { readonly key: NumericProfileFactKey; readonly num: number; readonly value: FactValue }[] = [
      { key: 'founded_year', num: foundedYear, value: { t: 'number', n: foundedYear } },
      { key: 'employee_count', num: employeeCount, value: { t: 'number', n: employeeCount } },
      { key: 'factory_area_sqm', num: factoryAreaSqm, value: { t: 'number', n: factoryAreaSqm, unit: 'sqm' } },
      { key: 'production_lines', num: productionLineCount, value: { t: 'number', n: productionLineCount } },
      { key: 'annual_capacity', num: annualCapacityUnits, value: { t: 'number', n: annualCapacityUnits, unit: 'units' } },
    ]

    const previousNums: Readonly<Record<NumericProfileFactKey, number>> | null = previous
      ? {
          founded_year: previous.foundedYear,
          employee_count: previous.employeeCount,
          factory_area_sqm: previous.factoryAreaSqm,
          production_lines: previous.productionLineCount,
          annual_capacity: previous.annualCapacityUnits,
        }
      : null

    const nextFactIds: Record<NumericProfileFactKey, string> = {
      founded_year: previous?.syncedNumericFactIds.founded_year ?? '',
      employee_count: previous?.syncedNumericFactIds.employee_count ?? '',
      factory_area_sqm: previous?.syncedNumericFactIds.factory_area_sqm ?? '',
      production_lines: previous?.syncedNumericFactIds.production_lines ?? '',
      annual_capacity: previous?.syncedNumericFactIds.annual_capacity ?? '',
    }

    const pendingPageSet = new Set<string>()
    const confirmProfileFact = async (factId: string, evidence?: FactEvidenceBinding): Promise<void> => {
      const result = await ctx.deps.catalogFacts.confirmFact({ tenantId, actor, factId, confirmedAtIso: nowIso, ...(evidence ? { evidence } : {}) })
      for (const consumer of result.affectedConsumers) {
        if (consumer.type === 'PAGE_VERSION') pendingPageSet.add(consumer.id)
      }
    }

    for (const spec of numericSpecs) {
      const oldFactId = previous?.syncedNumericFactIds[spec.key]
      const oldFact = oldFactId ? coreBucket.factsById.get(oldFactId) : undefined
      if (previousNums !== null && previousNums[spec.key] === spec.num && oldFact) {
        if (shouldAutoConfirm && oldFact.status === 'DRAFT') await confirmProfileFact(oldFact.id)
        nextFactIds[spec.key] = oldFact.id
        continue
      }

      const profileEvidence = {
        evidenceFileId: `company-profile:${tenantId}:${spec.key}`,
        certNumberMatched: true,
        holderMatched: true,
        modelMatched: true,
        expiryMatched: true,
      }

      const candidate = await ctx.deps.catalogFacts.createCandidateFact({
        tenantId,
        actor,
        subjectType: 'COMPANY',
        subjectId: null,
        attributeKey: spec.key,
        value: spec.value,
        sourceKind: 'MERCHANT_INPUT',
        evidence: profileEvidence,
      })

      // A saved candidate does not supersede the page's current fact. The ledger reports affected pages on confirmation.
      if (shouldAutoConfirm) await confirmProfileFact(candidate.id, profileEvidence)

      nextFactIds[spec.key] = candidate.id
    }

    const record: CompanyProfileRecord = {
      tenantId,
      legalNames: { ...input.legalNames },
      shortNames: { ...input.shortNames },
      foundedYear,
      companyType: input.companyType,
      registeredAddress,
      factoryAddress,
      employeeCount,
      factoryAreaSqm,
      productionLineCount,
      annualCapacityUnits,
      mainMarkets: [...input.mainMarkets],
      syncedNumericFactIds: nextFactIds,
      updatedAtIso: nowIso,
    }

    studioBucket.companyProfile = record

    await ctx.deps.audit.record({
      tenantId,
      actor,
      action: 'brand.company_profile.upsert',
      targetType: 'company_profile',
      targetId: tenantId,
      metadata: {
        pendingSyncPageCount: pendingPageSet.size,
      },
    })

    return {
      profile: cloneCompanyProfile(record),
      pendingSyncPageIds: [...pendingPageSet],
    }
  }

  const getCompanyProfile: BrandAndCatalogStudio['getCompanyProfile'] = (tenantId) => {
    const normalizedTenant = requireNonEmptyString(tenantId, 'tenantId')
    const studioBucket = ctx.studioTenants.get(normalizedTenant)
    return studioBucket?.companyProfile ? cloneCompanyProfile(studioBucket.companyProfile) : null
  }

  const setTradeTermsProfile: BrandAndCatalogStudio['setTradeTermsProfile'] = async (actor, profile) => {
    const validActor = requireNonBuyerActor(actor, 'setTradeTermsProfile')
    const tenantId = requireNonEmptyString(profile.tenantId, 'tenantId')
    if (!INCOTERMS.includes(profile.defaultIncoterm)) {
      throw new AppError('invalid_input', `Unsupported incoterm: ${String(profile.defaultIncoterm)}`)
    }
    const defaultLoadingPort = requireNonEmptyString(profile.defaultLoadingPort, 'defaultLoadingPort')
    const paymentTermsSummary = requireNonEmptyString(profile.paymentTermsSummary, 'paymentTermsSummary')
    if (!Number.isFinite(profile.standardLeadTimeDays) || profile.standardLeadTimeDays <= 0) {
      throw new AppError('invalid_input', 'standardLeadTimeDays must be a positive number')
    }

    const saved: TradeTermsProfile = {
      tenantId,
      defaultIncoterm: profile.defaultIncoterm,
      defaultLoadingPort,
      paymentTermsSummary,
      standardLeadTimeDays: profile.standardLeadTimeDays,
      moqPolicy: profile.moqPolicy.trim(),
      samplePolicy: profile.samplePolicy.trim(),
      warrantyAndAfterSales: profile.warrantyAndAfterSales.trim(),
    }

    const studioBucket = getOrCreateStudioTenant(ctx, tenantId)
    studioBucket.tradeTerms = saved

    await ctx.deps.audit.record({
      tenantId,
      actor: validActor,
      action: 'brand.trade_terms.set',
      targetType: 'trade_terms',
      targetId: tenantId,
    })

    return cloneTradeTerms(saved)
  }

  const getTradeTermsProfile: BrandAndCatalogStudio['getTradeTermsProfile'] = (tenantId) => {
    const normalizedTenant = requireNonEmptyString(tenantId, 'tenantId')
    const studioBucket = ctx.studioTenants.get(normalizedTenant)
    return studioBucket?.tradeTerms ? cloneTradeTerms(studioBucket.tradeTerms) : null
  }

  const prefillQuoteFromCatalogAndTradeTerms: BrandAndCatalogStudio['prefillQuoteFromCatalogAndTradeTerms'] = (input) => {
    const tenantId = requireNonEmptyString(input.tenantId, 'tenantId')
    const today = requireIsoDate(input.today, 'today')
    const studioBucket = getOrCreateStudioTenant(ctx, tenantId)
    const terms = studioBucket.tradeTerms
    if (!terms) {
      throw new AppError('precondition_failed', `Trade terms profile not configured for tenant ${tenantId}`)
    }

    const lines = input.items.map((item) => {
      if (!Number.isFinite(item.quantity) || item.quantity <= 0) {
        throw new AppError('invalid_input', 'Quote line quantity must be positive')
      }
      const product = requireTenantProduct(ctx, tenantId, item.productId)
      const extra = getOrCreateProductExtra(studioBucket, product.id)
      const resolved = resolveStorefrontPriceInternal(extra.pricePolicy, today, item.quantity)

      if (resolved.effectiveMode === 'INQUIRY_ONLY' || resolved.degradedDueToExpiry || resolved.referenceUnitPriceMinorForQuote === null) {
        return {
          productId: product.id,
          modelCode: product.modelCode,
          quantity: item.quantity,
          unitPriceMinor: null,
          requiresManualPriceEntry: true,
        }
      }

      return {
        productId: product.id,
        modelCode: product.modelCode,
        quantity: item.quantity,
        unitPriceMinor: resolved.referenceUnitPriceMinorForQuote,
        requiresManualPriceEntry: false,
      }
    })

    return {
      incoterm: terms.defaultIncoterm,
      loadingPort: terms.defaultLoadingPort,
      paymentTermsSummary: terms.paymentTermsSummary,
      lines,
    }
  }

  const computePricePolicyVersion = (policy: ProductPricePolicy): string => {
    const normalizedCurrency = policy.currency.trim().toUpperCase()
    const sortedTiers =
      policy.tiers !== undefined
        ? [...policy.tiers]
            .sort((a, b) => a.minQty - b.minQty || a.unitPriceMinor - b.unitPriceMinor)
            .map((t) => ({ minQty: t.minQty, unitPriceMinor: t.unitPriceMinor }))
        : null
    const canonical = JSON.stringify({
      mode: policy.mode,
      currency: normalizedCurrency,
      validUntilDate: policy.validUntilDate ?? null,
      tiers: sortedTiers,
      rangeMinMinor: policy.rangeMinMinor ?? null,
      rangeMaxMinor: policy.rangeMaxMinor ?? null,
    })
    return `pp_${sha256Hex(canonical).slice(0, 16)}`
  }

  const prefillQuoteWithSourceCurrency: BrandAndCatalogStudio['prefillQuoteWithSourceCurrency'] = (input) => {
    const tenantId = requireNonEmptyString(input.tenantId, 'tenantId')
    const today = requireIsoDate(input.today, 'today')
    const studioBucket = getOrCreateStudioTenant(ctx, tenantId)
    const terms = studioBucket.tradeTerms
    if (!terms) {
      throw new AppError('precondition_failed', `Trade terms profile not configured for tenant ${tenantId}`)
    }

    const lines: QuotePrefillWithCurrencyLine[] = input.items.map((item) => {
      if (!Number.isFinite(item.quantity) || item.quantity <= 0) {
        throw new AppError('invalid_input', 'Quote line quantity must be positive')
      }
      const product = requireTenantProduct(ctx, tenantId, item.productId)
      const extra = getOrCreateProductExtra(studioBucket, product.id)
      const policy = extra.pricePolicy
      const resolved = resolveStorefrontPriceInternal(policy, today, item.quantity)

      if (!policy || resolved.effectiveMode === 'INQUIRY_ONLY' || resolved.degradedDueToExpiry || resolved.referenceUnitPriceMinorForQuote === null) {
        return Object.freeze({
          productId: product.id,
          modelCode: product.modelCode,
          quantity: item.quantity,
          unitPriceMinor: null,
          currency: null,
          currencyExponent: null,
          sourcePolicyMode: policy ? resolved.effectiveMode : null,
          sourcePolicyVersion: null,
          requiresManualPriceEntry: true,
        })
      }

      const normalizedCurrency = policy.currency.trim().toUpperCase()
      const exponent = isCurrencyCode(normalizedCurrency) ? currencyExponent(normalizedCurrency) : null

      return Object.freeze({
        productId: product.id,
        modelCode: product.modelCode,
        quantity: item.quantity,
        unitPriceMinor: resolved.referenceUnitPriceMinorForQuote,
        currency: normalizedCurrency,
        currencyExponent: exponent,
        sourcePolicyMode: resolved.effectiveMode,
        sourcePolicyVersion: computePricePolicyVersion(policy),
        requiresManualPriceEntry: false,
      })
    })

    return Object.freeze({
      incoterm: terms.defaultIncoterm,
      loadingPort: terms.defaultLoadingPort,
      paymentTermsSummary: terms.paymentTermsSummary,
      requiresHumanApproval: true as const,
      lines: Object.freeze(lines),
    })
  }

  const setCompanyContacts: BrandAndCatalogStudio['setCompanyContacts'] = async (tenantId, actor, contacts) => {
    const normalizedTenant = requireNonEmptyString(tenantId, 'tenantId')
    const validActor = requireNonBuyerActor(actor, 'setCompanyContacts')
    if (!contacts || typeof contacts !== 'object' || Array.isArray(contacts)) {
      throw new AppError('invalid_input', 'contacts must be a contact profile')
    }
    // Validate the entire replacement before making any of its contact values visible.
    const cloned: { -readonly [Channel in keyof CompanyContactsConfig]: CompanyContactsConfig[Channel] } = {}
    for (const channel of CONTACT_CHANNELS) {
      const entry = contacts[channel]
      if (entry === undefined) continue
      if (!entry || typeof entry.publicOnSite !== 'boolean') {
        throw new AppError('invalid_input', `contacts.${channel}.publicOnSite must be a boolean`)
      }
      cloned[channel] = { value: requireNonEmptyString(entry.value, `contacts.${channel}.value`), publicOnSite: entry.publicOnSite }
    }
    getOrCreateStudioTenant(ctx, normalizedTenant).contacts = cloned

    await ctx.deps.audit.record({
      tenantId: normalizedTenant,
      actor: validActor,
      action: 'brand.contacts.set',
      targetType: 'company_contacts',
      targetId: normalizedTenant,
    })
  }

  const getStorefrontPublicContacts: BrandAndCatalogStudio['getStorefrontPublicContacts'] = (tenantId) => {
    const normalizedTenant = requireNonEmptyString(tenantId, 'tenantId')
    const contacts = ctx.studioTenants.get(normalizedTenant)?.contacts
    if (!contacts) return {}

    const publicOut: Record<string, string> = {}
    for (const channel of CONTACT_CHANNELS) {
      const entry = contacts[channel]
      if (entry && entry.publicOnSite === true && entry.value.trim().length > 0) {
        publicOut[channel] = entry.value.trim()
      }
    }
    return publicOut
  }

  const generateBrandLogoVariants: BrandAndCatalogStudio['generateBrandLogoVariants'] = (input) => {
    const tenantId = requireNonEmptyString(input.tenantId, 'tenantId')
    const monogram = requireNonEmptyString(input.brandMonogram, 'brandMonogram')
    const asset = requireTenantAsset(ctx, tenantId, input.logoAssetId)
    const { primaryHex, onPrimaryTextHex } = resolveReadablePrimaryPair(input.primaryHex)

    const clarityOk = asset.publishable && brandLogoResolution(asset.width, asset.height) === 'MEETS_MINIMUM'
    const safeMonogram = escapeHtml(monogram)
    const safeShortMonogram = escapeHtml(monogram.slice(0, 3).toUpperCase())
    const safeAssetId = escapeHtml(asset.id)

    // Contrast is symmetric: use the brand color on white only when white is readable on it.
    const lightMonogramHex = onPrimaryTextHex === '#ffffff' ? primaryHex : onPrimaryTextHex
    const lightBgSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${asset.width} ${asset.height}" width="${asset.width}" height="${asset.height}" role="img" data-variant="light-bg" data-asset-id="${safeAssetId}"><rect width="100%" height="100%" fill="#ffffff"/><text x="50%" y="50%" dominant-baseline="middle" text-anchor="middle" fill="${lightMonogramHex}" font-family="sans-serif" font-weight="700">${safeMonogram}</text></svg>`
    const darkBgSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${asset.width} ${asset.height}" width="${asset.width}" height="${asset.height}" role="img" data-variant="dark-bg" data-asset-id="${safeAssetId}"><rect width="100%" height="100%" fill="#0f172a"/><text x="50%" y="50%" dominant-baseline="middle" text-anchor="middle" fill="#ffffff" font-family="sans-serif" font-weight="700">${safeMonogram}</text></svg>`
    const faviconSvg32 = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="32" height="32" role="img" data-variant="favicon-32"><rect width="32" height="32" rx="6" fill="${primaryHex}"/><text x="16" y="17" dominant-baseline="middle" text-anchor="middle" fill="${onPrimaryTextHex}" font-family="sans-serif" font-size="12" font-weight="700">${safeShortMonogram}</text></svg>`

    const variants: BrandLogoVariants = {
      tenantId,
      sourceAssetId: asset.id,
      clarityOk,
      lightBgSvg,
      darkBgSvg,
      faviconSvg32,
    }
    return variants
  }

  const extractBrandPaletteAndFont: BrandAndCatalogStudio['extractBrandPaletteAndFont'] = (input) => {
    if (!SELF_HOSTED_FONTS.includes(input.fontFamily)) {
      throw new AppError('validation_failed', `Font "${String(input.fontFamily)}" is blocked: only self-hosted open-source fonts are permitted`)
    }
    if (!Array.isArray(input.sampleRgbHexes) || input.sampleRgbHexes.length === 0) {
      throw new AppError('invalid_input', 'sampleRgbHexes must contain at least one RGB hex color')
    }
    const counts = new Map<string, number>()
    for (const sample of input.sampleRgbHexes) {
      const { hex } = parseRgbHex(sample)
      counts.set(hex, (counts.get(hex) ?? 0) + 1)
    }

    // Map 保留首次出现顺序；同频时不替换前面的颜色。
    let primaryHex = ''
    let primaryCount = 0
    let accentHex = ''
    let accentCount = 0
    for (const [hex, count] of counts) {
      if (count > primaryCount) {
        accentHex = primaryHex
        accentCount = primaryCount
        primaryHex = hex
        primaryCount = count
      } else if (count > accentCount) {
        accentHex = hex
        accentCount = count
      }
    }
    const primaryPair = resolveReadablePrimaryPair(primaryHex)

    const palette: ExtractedBrandPalette = {
      primaryHex: primaryPair.primaryHex,
      accentHex: accentHex || primaryHex,
      onPrimaryTextHex: primaryPair.onPrimaryTextHex,
      contrastRatioOnPrimary: primaryPair.contrastRatioOnPrimary,
      fontFamily: input.fontFamily,
    }
    return palette
  }

  const setBrandVoice: BrandAndCatalogStudio['setBrandVoice'] = async (actor, config) => {
    const validActor = requireNonBuyerActor(actor, 'setBrandVoice')
    const tenantId = requireNonEmptyString(config.tenantId, 'tenantId')
    if (!VOICE_PRESETS.includes(config.preset)) {
      throw new AppError('invalid_input', `Invalid brand voice preset: ${String(config.preset)}`)
    }

    const dedupTrimmed = (items: readonly string[]): string[] => {
      const seen = new Set<string>()
      const out: string[] = []
      for (const raw of items) {
        const t = raw.trim()
        if (t.length > 0 && !seen.has(t.toLowerCase())) {
          seen.add(t.toLowerCase())
          out.push(t)
        }
      }
      return out
    }

    const saved: BrandVoiceConfig = {
      tenantId,
      preset: config.preset,
      requiredTerms: dedupTrimmed(config.requiredTerms),
      forbiddenTerms: dedupTrimmed(config.forbiddenTerms),
    }

    const studioBucket = getOrCreateStudioTenant(ctx, tenantId)
    studioBucket.brandVoice = saved

    await ctx.deps.audit.record({
      tenantId,
      actor: validActor,
      action: 'brand.voice.set',
      targetType: 'brand_voice',
      targetId: tenantId,
    })

    return cloneBrandVoice(saved)
  }

  const validateCopyAgainstBrandVoice: BrandAndCatalogStudio['validateCopyAgainstBrandVoice'] = (tenantId, text) => {
    const normalizedTenant = requireNonEmptyString(tenantId, 'tenantId')
    const voice = ctx.studioTenants.get(normalizedTenant)?.brandVoice
    if (!voice) {
      return {
        compliant: true,
        missingRequiredTerms: [],
        hitForbiddenTerms: [],
      }
    }

    const lowerText = text.toLowerCase()
    const missingRequiredTerms = voice.requiredTerms.filter((term) => !lowerText.includes(term.toLowerCase()))
    const hitForbiddenTerms = voice.forbiddenTerms.filter((term) => lowerText.includes(term.toLowerCase()))

    return {
      compliant: missingRequiredTerms.length === 0 && hitForbiddenTerms.length === 0,
      missingRequiredTerms,
      hitForbiddenTerms,
    }
  }

  const draftCompanyStoryFromConfirmedFacts: BrandAndCatalogStudio['draftCompanyStoryFromConfirmedFacts'] = (input) => {
    requireNonEmptyString(input.tenantId, 'tenantId')
    const todayIso = ctx.now().toISOString().slice(0, 10)

    const usableFacts = input.facts.filter((fact) => isFactUsable({ status: fact.status, valid_until: fact.validUntil }, todayIso))
    if (usableFacts.length === 0) {
      throw new AppError('fact_unconfirmed', 'Cannot draft company story without at least one confirmed and non-expired fact')
    }

    const isZh = input.locale.startsWith('zh')
    const zhLabels = input.locale === 'zh-TW' ? STORY_FACT_LABELS_ZH_TW : STORY_FACT_LABELS_ZH_CN

    const formattedSnippets = usableFacts.map((fact) => {
      const valStr = formatFactValue(fact.value, input.locale)
      if (isZh) {
        const label = zhLabels[fact.attributeKey] ?? `${fact.attributeKey.replace(/^x_/, '')}：`
        return `${label}${valStr}`
      }
      const label = STORY_FACT_LABELS_EN[fact.attributeKey] ?? `${fact.attributeKey.replace(/^x_/, '').replace(/_/g, ' ')}:`
      return `${label} ${valStr}`
    })

    // B3-07: length changes the number of facts, not the claims made about the company.
    // With little evidence the three drafts may match; never fill the gap with unconfirmed profile text.
    const render = (snippets: readonly string[]): string => `${snippets.join(isZh ? '；' : '; ')}${isZh ? '。' : '.'}`
    return {
      shortBio: render(formattedSnippets.slice(0, 2)),
      mediumStory: render(formattedSnippets.slice(0, 4)),
      fullAboutNarrative: render(formattedSnippets),
      usedFactIds: usableFacts.map((fact) => fact.id),
    }
  }

  const assignFactoryGalleryAsset: BrandAndCatalogStudio['assignFactoryGalleryAsset'] = (input) => {
    const tenantId = requireNonEmptyString(input.tenantId, 'tenantId')
    if (!FACTORY_GALLERY_GROUPS.includes(input.group)) {
      throw new AppError('invalid_input', `Invalid factory gallery group: ${String(input.group)}`)
    }
    const asset = requireTenantAsset(ctx, tenantId, input.assetId)
    if (asset.origin !== 'MERCHANT') {
      throw new AppError('gate_blocked', 'Only merchant-uploaded photos may be assigned to an authentic factory gallery')
    }
    if (!asset.publishable) {
      throw new AppError('validation_failed', 'Unpublishable asset cannot be assigned to factory gallery')
    }

    const studioBucket = getOrCreateStudioTenant(ctx, tenantId)
    // An asset has one gallery group; moving it must not leave a copy in the old album.
    for (const group of FACTORY_GALLERY_GROUPS) {
      if (group === input.group) continue
      const photos = studioBucket.factoryGallery[group]
      const index = photos.indexOf(asset.id)
      if (index !== -1) photos.splice(index, 1)
    }
    const groupList = studioBucket.factoryGallery[input.group]
    if (!groupList.includes(asset.id)) {
      groupList.push(asset.id)
    }
    return [...groupList]
  }

  const getFactoryGalleryByGroup: BrandAndCatalogStudio['getFactoryGalleryByGroup'] = (tenantId) => {
    const normalizedTenant = requireNonEmptyString(tenantId, 'tenantId')
    const studioBucket = getOrCreateStudioTenant(ctx, normalizedTenant)
    const out = {} as Record<FactoryGalleryGroup, readonly string[]>
    for (const group of FACTORY_GALLERY_GROUPS) {
      out[group] = [...studioBucket.factoryGallery[group]]
    }
    return out
  }

  return {
    upsertCompanyProfile,
    getCompanyProfile,
    setTradeTermsProfile,
    getTradeTermsProfile,
    prefillQuoteFromCatalogAndTradeTerms,
    prefillQuoteWithSourceCurrency,
    setCompanyContacts,
    getStorefrontPublicContacts,
    generateBrandLogoVariants,
    extractBrandPaletteAndFont,
    setBrandVoice,
    validateCopyAgainstBrandVoice,
    draftCompanyStoryFromConfirmedFacts,
    assignFactoryGalleryAsset,
    getFactoryGalleryByGroup,
  }
}

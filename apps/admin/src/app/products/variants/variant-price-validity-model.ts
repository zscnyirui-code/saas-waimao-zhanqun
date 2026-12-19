// 型号规格来源核验与公开价格有效期纯领域模型（RSC 安全：无 'use client'、零硬编码色值、零浮点金额误差）。

export const PRICE_EXPIRING_REMINDER_DAYS = 7

export const VARIANT_SPEC_SOURCE_KINDS = ['TEST_REPORT', 'FACTORY_MEASURED', 'CONFIRMED_FACT', 'MISSING'] as const
export type VariantSpecSourceKind = (typeof VARIANT_SPEC_SOURCE_KINDS)[number]

export const INDUSTRY_SAMPLE_KEYS = ['lighting', 'appliance', 'industrial_hardware', 'home_outdoor'] as const
export type IndustrySampleKey = (typeof INDUSTRY_SAMPLE_KEYS)[number]

export type VariantViewStage = 'CATALOG' | 'DRAFT'

export const PRICE_CONFIG_MODES = ['TIERED_PUBLIC', 'RANGE_REFERENCE', 'INQUIRY_ONLY'] as const
export type PriceConfigMode = (typeof PRICE_CONFIG_MODES)[number]

export const SUPPORTED_CURRENCIES = ['USD', 'EUR', 'GBP', 'CNY'] as const
export type SupportedCurrency = (typeof SUPPORTED_CURRENCIES)[number]

export type PriceValidityState = 'VALID' | 'EXPIRING_SOON' | 'EXPIRED_AUTO_RFQ' | 'UNSET_VALIDITY' | 'MANUAL_RFQ'

export interface VariantWorkspaceContext {
  readonly workspaceRef: string
  readonly accountRef: string
}

export interface VariantSpecEntry {
  readonly attributeKey: string
  readonly labelZh: string
  readonly labelEn: string
  readonly valueZh: string
  readonly valueEn: string
  readonly requiredByPack: boolean
  readonly sourceKind: VariantSpecSourceKind
  readonly sourceRef: string | null
}

export interface VariantWorkbenchItem {
  readonly variantRef: string
  readonly sku: string
  readonly modelNo: string
  readonly titleZh: string
  readonly titleEn: string
  readonly sortOrder: number
  readonly specs: readonly VariantSpecEntry[]
  readonly publicListed: boolean
}

export interface PriceTierEntry {
  readonly minQty: number
  readonly unitPriceMinor: number
}

export interface VariantPriceConfig {
  readonly configuredMode: PriceConfigMode
  readonly currency: SupportedCurrency
  readonly tiers: readonly PriceTierEntry[]
  readonly rangeMinMinor: number | null
  readonly rangeMaxMinor: number | null
  readonly validUntil: string | null
  readonly internalCostMinor: number | null
  readonly internalFloorMinor: number | null
}

export interface IndustryPackSampleBundle {
  readonly key: IndustrySampleKey
  readonly packCode: string
  readonly modelCode: string
  readonly productRef: string
  readonly productNameZh: string
  readonly productNameEn: string
  readonly categoryNameZh: string
  readonly categoryNameEn: string
  readonly variants: readonly VariantWorkbenchItem[]
  readonly priceConfig: VariantPriceConfig
}

export interface VariantPublishGateEvaluation {
  readonly canPublishPublicly: boolean
  readonly status: 'READY_FOR_PUBLIC' | 'BLOCKED_MISSING_SOURCE' | 'BLOCKED_NO_SPECS'
  readonly verifiedCount: number
  readonly totalCount: number
  readonly missingSourceKeys: readonly string[]
  readonly missingRequiredPackKeys: readonly string[]
}

export interface PriceValidityEvaluation {
  readonly validityState: PriceValidityState
  readonly effectivePublicMode: 'PUBLIC_PRICE' | 'RFQ'
  readonly degradedDueToExpiry: boolean
  readonly daysRemaining: number | null
  readonly publicPriceText: string | null
}

export interface BuyerStorefrontProjection {
  readonly variantRef: string
  readonly sku: string
  readonly variantPublicVisible: boolean
  readonly buyerPriceMode: 'PUBLIC_PRICE' | 'RFQ' | 'HIDDEN'
  readonly emittedPriceText: string | null
  readonly emittedJsonLdOffer: boolean
}

export interface NormalizedLiveProductSummary {
  readonly apiProductId: string
  readonly productRef: string
  readonly sku: string
  readonly modelNo: string
  readonly nameZh: string
  readonly slug: string
  readonly status: string
  readonly priceDisplay: string
}

const RAW_UUID_TEST_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const RAW_UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const ISO_DATE_STRICT_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const MAJOR_DECIMAL_RE = /^(\d+)(?:\.(\d{1,2}))?$/
const MS_PER_UTC_DAY = 86_400_000

export function containsRawUuid(value: string): boolean {
  return RAW_UUID_TEST_RE.test(value)
}

function hashShortToken(raw: string): string {
  let acc = 2166136261
  for (let i = 0; i < raw.length; i += 1) {
    acc ^= raw.charCodeAt(i)
    acc = Math.imul(acc, 16777619)
  }
  return (acc >>> 0).toString(36).toUpperCase().padStart(6, '0').slice(0, 6)
}

export function redactRawUuid(value: string, fallbackPrefix = 'VAR'): string {
  const safePrefix = fallbackPrefix.replace(/[^A-Za-z0-9]/g, '').toUpperCase() || 'REF'
  const trimmed = value.trim()
  if (!trimmed) return `${safePrefix}-UNSET`
  if (RAW_UUID_TEST_RE.test(trimmed)) {
    const replaced = trimmed.replace(RAW_UUID_GLOBAL_RE, (matched) => `${safePrefix}-${hashShortToken(matched)}`)
    return replaced
  }
  return trimmed.startsWith(`${safePrefix}-`) ? trimmed : `${safePrefix}-${hashShortToken(trimmed)}`
}

export function buildVariantWorkspaceContext(input?: { rawTenantId?: string; rawUserId?: string }): VariantWorkspaceContext {
  return {
    workspaceRef: redactRawUuid(input?.rawTenantId ?? 'workspace-default', 'WSP'),
    accountRef: redactRawUuid(input?.rawUserId ?? 'operator-default', 'ACT'),
  }
}

export function toUtcIsoDate(nowMs: number): string {
  const safeMs = Number.isFinite(nowMs) ? nowMs : Date.UTC(2026, 11, 16)
  return new Date(safeMs).toISOString().slice(0, 10)
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
}

function daysInGregorianMonth(year: number, month: number): number {
  if (month === 2) return isLeapYear(year) ? 29 : 28
  if (month === 4 || month === 6 || month === 9 || month === 11) return 30
  return 31
}

export function validateIsoCalendarDate(
  raw: string,
): { ok: true; isoDate: string } | { ok: false; errorCode: 'EMPTY' | 'INVALID_FORMAT' | 'INVALID_CALENDAR_DATE' } {
  if (raw.length === 0 || raw.trim().length === 0) {
    return { ok: false, errorCode: 'EMPTY' }
  }
  const match = ISO_DATE_STRICT_RE.exec(raw)
  if (!match) {
    return { ok: false, errorCode: 'INVALID_FORMAT' }
  }
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (year < 1970 || year > 9999 || month < 1 || month > 12 || day < 1 || day > daysInGregorianMonth(year, month)) {
    return { ok: false, errorCode: 'INVALID_CALENDAR_DATE' }
  }
  return { ok: true, isoDate: raw }
}

function parseIsoDateToUtcMidnightMs(isoDate: string): number {
  const checked = validateIsoCalendarDate(isoDate)
  if (!checked.ok) return 0
  const year = Number(isoDate.slice(0, 4))
  const month = Number(isoDate.slice(5, 7))
  const day = Number(isoDate.slice(8, 10))
  return Date.UTC(year, month - 1, day)
}

export function addUtcCalendarDays(baseIsoDate: string, offsetDays: number): string {
  const baseMs = parseIsoDateToUtcMidnightMs(baseIsoDate)
  const targetMs = baseMs + Math.trunc(offsetDays) * MS_PER_UTC_DAY
  return new Date(targetMs).toISOString().slice(0, 10)
}

export function utcCalendarDaysDiff(fromIsoDate: string, toIsoDate: string): number {
  const fromMs = parseIsoDateToUtcMidnightMs(fromIsoDate)
  const toMs = parseIsoDateToUtcMidnightMs(toIsoDate)
  return Math.round((toMs - fromMs) / MS_PER_UTC_DAY)
}

export function parseMajorPriceToMinor(raw: string): { ok: true; minor: number } | { ok: false; errorCode: 'EMPTY' | 'INVALID_FORMAT' | 'NON_POSITIVE_ZERO' } {
  const trimmed = raw.trim()
  if (!trimmed) {
    return { ok: false, errorCode: 'EMPTY' }
  }
  const match = MAJOR_DECIMAL_RE.exec(trimmed)
  if (!match) {
    return { ok: false, errorCode: 'INVALID_FORMAT' }
  }
  const wholePart = Number(match[1])
  const fracRaw = (match[2] ?? '').padEnd(2, '0')
  const fracPart = Number(fracRaw)
  if (!Number.isSafeInteger(wholePart) || !Number.isSafeInteger(fracPart) || wholePart > 999_999_999) {
    return { ok: false, errorCode: 'INVALID_FORMAT' }
  }
  const minor = wholePart * 100 + fracPart
  if (minor <= 0) {
    return { ok: false, errorCode: 'NON_POSITIVE_ZERO' }
  }
  return { ok: true, minor }
}

export function formatMinorToInputDecimal(minor: number | null): string {
  if (minor === null || !Number.isSafeInteger(minor) || minor <= 0) return ''
  const whole = Math.trunc(minor / 100)
  const cents = String(minor % 100).padStart(2, '0')
  return `${whole}.${cents}`
}

export function formatMinorAmount(minor: number, currency: SupportedCurrency): string {
  const safeMinor = Number.isSafeInteger(minor) && minor > 0 ? minor : 0
  if (safeMinor <= 0) {
    return `${currency} —`
  }
  const whole = Math.trunc(safeMinor / 100)
  const cents = String(safeMinor % 100).padStart(2, '0')
  const formattedWhole = String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return `${currency} ${formattedWhole}.${cents}`
}

function isEmptySpecValue(val: string): boolean {
  const trimmed = val.trim()
  return trimmed.length === 0 || trimmed === '—' || trimmed === '-'
}

export function evaluateVariantPublishGate(variant: Pick<VariantWorkbenchItem, 'specs'>): VariantPublishGateEvaluation {
  const totalCount = variant.specs.length
  if (totalCount === 0) {
    return {
      canPublishPublicly: false,
      status: 'BLOCKED_NO_SPECS',
      verifiedCount: 0,
      totalCount: 0,
      missingSourceKeys: [],
      missingRequiredPackKeys: [],
    }
  }

  const missingSourceKeys: string[] = []
  const missingRequiredPackKeys: string[] = []
  let verifiedCount = 0

  for (const spec of variant.specs) {
    if (spec.requiredByPack && (isEmptySpecValue(spec.valueZh) || isEmptySpecValue(spec.valueEn))) {
      missingRequiredPackKeys.push(spec.attributeKey)
    }
    if (spec.sourceKind === 'MISSING') {
      missingSourceKeys.push(spec.attributeKey)
    } else {
      verifiedCount += 1
    }
  }

  const canPublishPublicly = missingSourceKeys.length === 0 && missingRequiredPackKeys.length === 0
  return {
    canPublishPublicly,
    status: canPublishPublicly ? 'READY_FOR_PUBLIC' : 'BLOCKED_MISSING_SOURCE',
    verifiedCount,
    totalCount,
    missingSourceKeys,
    missingRequiredPackKeys,
  }
}

function formatConfiguredPublicPrice(config: VariantPriceConfig): string | null {
  if (config.configuredMode === 'TIERED_PUBLIC') {
    const validTiers = config.tiers.filter(
      (t) => Number.isSafeInteger(t.minQty) && t.minQty > 0 && Number.isSafeInteger(t.unitPriceMinor) && t.unitPriceMinor > 0,
    )
    if (validTiers.length === 0) return null
    const sorted = [...validTiers].sort((a, b) => a.minQty - b.minQty)
    const first = sorted[0]
    if (!first) return null
    if (sorted.length === 1) {
      return `${formatMinorAmount(first.unitPriceMinor, config.currency)} (MOQ ${first.minQty})`
    }
    const lowestMinor = Math.min(...sorted.map((t) => t.unitPriceMinor))
    const highestMinor = Math.max(...sorted.map((t) => t.unitPriceMinor))
    if (lowestMinor === highestMinor) {
      return `${formatMinorAmount(lowestMinor, config.currency)} (MOQ ${first.minQty}+)`
    }
    return `${formatMinorAmount(lowestMinor, config.currency)} – ${formatMinorAmount(highestMinor, config.currency)} (MOQ ${first.minQty}+)`
  }

  if (config.configuredMode === 'RANGE_REFERENCE') {
    if (
      config.rangeMinMinor === null ||
      config.rangeMaxMinor === null ||
      !Number.isSafeInteger(config.rangeMinMinor) ||
      !Number.isSafeInteger(config.rangeMaxMinor) ||
      config.rangeMinMinor <= 0 ||
      config.rangeMaxMinor < config.rangeMinMinor
    ) {
      return null
    }
    if (config.rangeMinMinor === config.rangeMaxMinor) {
      return formatMinorAmount(config.rangeMinMinor, config.currency)
    }
    return `${formatMinorAmount(config.rangeMinMinor, config.currency)} – ${formatMinorAmount(config.rangeMaxMinor, config.currency)}`
  }

  return null
}

export function evaluatePriceValidity(
  config: VariantPriceConfig,
  todayIsoDate: string,
  reminderWindowDays = PRICE_EXPIRING_REMINDER_DAYS,
): PriceValidityEvaluation {
  if (config.configuredMode === 'INQUIRY_ONLY') {
    return {
      validityState: 'MANUAL_RFQ',
      effectivePublicMode: 'RFQ',
      degradedDueToExpiry: false,
      daysRemaining: null,
      publicPriceText: null,
    }
  }

  if (config.validUntil === null) {
    return {
      validityState: 'UNSET_VALIDITY',
      effectivePublicMode: 'RFQ',
      degradedDueToExpiry: false,
      daysRemaining: null,
      publicPriceText: null,
    }
  }

  const validDateCheck = validateIsoCalendarDate(config.validUntil)
  const todayCheck = validateIsoCalendarDate(todayIsoDate)
  if (!validDateCheck.ok || !todayCheck.ok) {
    return {
      validityState: 'UNSET_VALIDITY',
      effectivePublicMode: 'RFQ',
      degradedDueToExpiry: false,
      daysRemaining: null,
      publicPriceText: null,
    }
  }

  const daysRemaining = utcCalendarDaysDiff(todayCheck.isoDate, validDateCheck.isoDate)

  // 到期当日及过去日期自动降级为询盘模式（RFQ），绝不输出旧公开价或 0.00
  if (daysRemaining <= 0) {
    return {
      validityState: 'EXPIRED_AUTO_RFQ',
      effectivePublicMode: 'RFQ',
      degradedDueToExpiry: true,
      daysRemaining,
      publicPriceText: null,
    }
  }

  const formattedPrice = formatConfiguredPublicPrice(config)
  if (formattedPrice === null) {
    return {
      validityState: 'UNSET_VALIDITY',
      effectivePublicMode: 'RFQ',
      degradedDueToExpiry: false,
      daysRemaining: null,
      publicPriceText: null,
    }
  }

  const safeWindow = Math.max(1, Math.trunc(reminderWindowDays))
  if (daysRemaining <= safeWindow) {
    return {
      validityState: 'EXPIRING_SOON',
      effectivePublicMode: 'PUBLIC_PRICE',
      degradedDueToExpiry: false,
      daysRemaining,
      publicPriceText: formattedPrice,
    }
  }

  return {
    validityState: 'VALID',
    effectivePublicMode: 'PUBLIC_PRICE',
    degradedDueToExpiry: false,
    daysRemaining,
    publicPriceText: formattedPrice,
  }
}

export function buildBuyerStorefrontProjection(
  variant: VariantWorkbenchItem,
  config: VariantPriceConfig,
  todayIsoDate: string,
  reminderWindowDays = PRICE_EXPIRING_REMINDER_DAYS,
): BuyerStorefrontProjection {
  const gate = evaluateVariantPublishGate(variant)
  if (!gate.canPublishPublicly || !variant.publicListed) {
    return {
      variantRef: variant.variantRef,
      sku: variant.sku,
      variantPublicVisible: false,
      buyerPriceMode: 'HIDDEN',
      emittedPriceText: null,
      emittedJsonLdOffer: false,
    }
  }

  const priceEval = evaluatePriceValidity(config, todayIsoDate, reminderWindowDays)
  if (priceEval.effectivePublicMode === 'RFQ' || priceEval.publicPriceText === null) {
    return {
      variantRef: variant.variantRef,
      sku: variant.sku,
      variantPublicVisible: true,
      buyerPriceMode: 'RFQ',
      emittedPriceText: null,
      emittedJsonLdOffer: false,
    }
  }

  return {
    variantRef: variant.variantRef,
    sku: variant.sku,
    variantPublicVisible: true,
    buyerPriceMode: 'PUBLIC_PRICE',
    emittedPriceText: priceEval.publicPriceText,
    emittedJsonLdOffer: true,
  }
}

export function buildIndustrySampleBundles(todayIsoDate: string): Readonly<Record<IndustrySampleKey, IndustryPackSampleBundle>> {
  const safeToday = validateIsoCalendarDate(todayIsoDate).ok ? todayIsoDate : '2026-12-16'

  return {
    lighting: {
      key: 'lighting',
      packCode: 'lighting',
      modelCode: 'T3',
      productRef: 'PRD-LGT301',
      productNameZh: '智能调光护眼台灯 T3',
      productNameEn: 'Smart Dimming Desk Lamp T3',
      categoryNameZh: '室内办公与阅读照明',
      categoryNameEn: 'Indoor Task & Reading Lighting',
      variants: [
        {
          variantRef: 'VAR-T3EU01',
          sku: 'T3-STD-EU-2700K',
          modelNo: 'T3-EU',
          titleZh: '标准欧规暖白款',
          titleEn: 'Standard EU Plug Warm White',
          sortOrder: 1,
          publicListed: true,
          specs: [
            {
              attributeKey: 'power_w',
              labelZh: '额定输入功率',
              labelEn: 'Rated Input Power',
              valueZh: '12 W',
              valueEn: '12 W',
              requiredByPack: true,
              sourceKind: 'TEST_REPORT',
              sourceRef: 'LM79-2026-0418',
            },
            {
              attributeKey: 'luminous_efficacy',
              labelZh: '整灯光效',
              labelEn: 'Luminous Efficacy',
              valueZh: '110 lm/W',
              valueEn: '110 lm/W',
              requiredByPack: true,
              sourceKind: 'TEST_REPORT',
              sourceRef: 'IES-TR-8821',
            },
            {
              attributeKey: 'cct_kelvin',
              labelZh: '相关色温范围',
              labelEn: 'Correlated Color Temperature',
              valueZh: '2700 K – 5000 K',
              valueEn: '2700 K – 5000 K',
              requiredByPack: true,
              sourceKind: 'FACTORY_MEASURED',
              sourceRef: 'QC-SPH-2026-09',
            },
            {
              attributeKey: 'cri_ra',
              labelZh: '显色指数',
              labelEn: 'Color Rendering Index',
              valueZh: 'Ra >= 95',
              valueEn: 'Ra >= 95',
              requiredByPack: true,
              sourceKind: 'CONFIRMED_FACT',
              sourceRef: 'FACT-LED-0092',
            },
          ],
        },
        {
          variantRef: 'VAR-T3US02',
          sku: 'T3-PRO-US-4000K',
          modelNo: 'T3-PRO',
          titleZh: '高显指美规候选款',
          titleEn: 'High-CRI US Plug Candidate',
          sortOrder: 2,
          publicListed: false,
          specs: [
            {
              attributeKey: 'power_w',
              labelZh: '额定输入功率',
              labelEn: 'Rated Input Power',
              valueZh: '15 W',
              valueEn: '15 W',
              requiredByPack: true,
              sourceKind: 'FACTORY_MEASURED',
              sourceRef: 'QC-PWR-2026-14',
            },
            {
              attributeKey: 'luminous_efficacy',
              labelZh: '整灯光效',
              labelEn: 'Luminous Efficacy',
              valueZh: '115 lm/W',
              valueEn: '115 lm/W',
              requiredByPack: true,
              sourceKind: 'MISSING',
              sourceRef: null,
            },
            {
              attributeKey: 'cct_kelvin',
              labelZh: '相关色温范围',
              labelEn: 'Correlated Color Temperature',
              valueZh: '4000 K',
              valueEn: '4000 K',
              requiredByPack: true,
              sourceKind: 'CONFIRMED_FACT',
              sourceRef: 'FACT-LED-0105',
            },
            {
              attributeKey: 'cri_ra',
              labelZh: '显色指数',
              labelEn: 'Color Rendering Index',
              valueZh: 'Ra >= 97',
              valueEn: 'Ra >= 97',
              requiredByPack: true,
              sourceKind: 'MISSING',
              sourceRef: null,
            },
          ],
        },
      ],
      priceConfig: {
        configuredMode: 'TIERED_PUBLIC',
        currency: 'USD',
        tiers: [
          { minQty: 100, unitPriceMinor: 1850 },
          { minQty: 500, unitPriceMinor: 1620 },
        ],
        rangeMinMinor: null,
        rangeMaxMinor: null,
        validUntil: addUtcCalendarDays(safeToday, 5),
        internalCostMinor: 1120,
        internalFloorMinor: 1450,
      },
    },
    appliance: {
      key: 'appliance',
      packCode: 'appliance',
      modelCode: 'AF2',
      productRef: 'PRD-APAF02',
      productNameZh: '迷你无油空气炸锅 AF2（2L）',
      productNameEn: 'Compact Oil-Free Air Fryer AF2 (2L)',
      categoryNameZh: '厨房加热小家电',
      categoryNameEn: 'Kitchen Heating Small Appliances',
      variants: [
        {
          variantRef: 'VAR-AF2EU1',
          sku: 'AF2-220V-EU-BLK',
          modelNo: 'AF2-EU',
          titleZh: '欧规 220V 陶瓷内胆款',
          titleEn: 'EU 220V Ceramic Basket Edition',
          sortOrder: 1,
          publicListed: true,
          specs: [
            {
              attributeKey: 'capacity_liters',
              labelZh: '炸篮额定容量',
              labelEn: 'Rated Basket Capacity',
              valueZh: '2.0 L',
              valueEn: '2.0 L',
              requiredByPack: true,
              sourceKind: 'FACTORY_MEASURED',
              sourceRef: 'QC-VOL-2026-31',
            },
            {
              attributeKey: 'rated_voltage',
              labelZh: '额定电压与频率',
              labelEn: 'Rated Voltage & Frequency',
              valueZh: '220–240 V ~ 50/60 Hz',
              valueEn: '220–240 V ~ 50/60 Hz',
              requiredByPack: true,
              sourceKind: 'TEST_REPORT',
              sourceRef: 'LVD-CE-2026-512',
            },
            {
              attributeKey: 'heating_power_w',
              labelZh: '额定加热功率',
              labelEn: 'Rated Heating Power',
              valueZh: '1200 W',
              valueEn: '1200 W',
              requiredByPack: true,
              sourceKind: 'TEST_REPORT',
              sourceRef: 'LVD-CE-2026-512',
            },
            {
              attributeKey: 'food_contact_grade',
              labelZh: '食品接触涂层标准',
              labelEn: 'Food-Contact Coating Standard',
              valueZh: 'LFGB 无氟陶瓷涂层',
              valueEn: 'LFGB PTFE-Free Ceramic Coating',
              requiredByPack: true,
              sourceKind: 'CONFIRMED_FACT',
              sourceRef: 'FACT-APP-0311',
            },
          ],
        },
        {
          variantRef: 'VAR-AF2US2',
          sku: 'AF2-120V-US-WHT',
          modelNo: 'AF2-US',
          titleZh: '美规 120V 候选款',
          titleEn: 'US 120V Candidate Edition',
          sortOrder: 2,
          publicListed: false,
          specs: [
            {
              attributeKey: 'capacity_liters',
              labelZh: '炸篮额定容量',
              labelEn: 'Rated Basket Capacity',
              valueZh: '2.0 L',
              valueEn: '2.0 L',
              requiredByPack: true,
              sourceKind: 'FACTORY_MEASURED',
              sourceRef: 'QC-VOL-2026-31',
            },
            {
              attributeKey: 'rated_voltage',
              labelZh: '额定电压与频率',
              labelEn: 'Rated Voltage & Frequency',
              valueZh: '120 V ~ 60 Hz',
              valueEn: '120 V ~ 60 Hz',
              requiredByPack: true,
              sourceKind: 'MISSING',
              sourceRef: null,
            },
            {
              attributeKey: 'heating_power_w',
              labelZh: '额定加热功率',
              labelEn: 'Rated Heating Power',
              valueZh: '1150 W',
              valueEn: '1150 W',
              requiredByPack: true,
              sourceKind: 'FACTORY_MEASURED',
              sourceRef: 'QC-PWR-2026-49',
            },
            {
              attributeKey: 'food_contact_grade',
              labelZh: '食品接触涂层标准',
              labelEn: 'Food-Contact Coating Standard',
              valueZh: 'FDA 21 CFR 候选涂层',
              valueEn: 'FDA 21 CFR Candidate Coating',
              requiredByPack: true,
              sourceKind: 'MISSING',
              sourceRef: null,
            },
          ],
        },
      ],
      priceConfig: {
        configuredMode: 'TIERED_PUBLIC',
        currency: 'USD',
        tiers: [{ minQty: 200, unitPriceMinor: 2480 }],
        rangeMinMinor: null,
        rangeMaxMinor: null,
        validUntil: addUtcCalendarDays(safeToday, -4),
        internalCostMinor: 1640,
        internalFloorMinor: 2050,
      },
    },
    industrial_hardware: {
      key: 'industrial_hardware',
      packCode: 'machinery',
      modelCode: 'PL66',
      productRef: 'PRD-HWPL66',
      productNameZh: '重型不锈钢吊装紧固支架组 PL66',
      productNameEn: 'Heavy-Duty Stainless Suspension Bracket Kit PL66',
      categoryNameZh: '工业五金与结构紧固件',
      categoryNameEn: 'Industrial Hardware & Structural Fasteners',
      variants: [
        {
          variantRef: 'VAR-PL66A1',
          sku: 'PL66-316L-M8-KIT',
          modelNo: 'PL66-316L',
          titleZh: '316L 船用防腐 M8 套组',
          titleEn: 'AISI 316L Marine Grade M8 Kit',
          sortOrder: 1,
          publicListed: true,
          specs: [
            {
              attributeKey: 'material_grade',
              labelZh: '不锈钢牌号',
              labelEn: 'Stainless Alloy Grade',
              valueZh: 'AISI 316L',
              valueEn: 'AISI 316L',
              requiredByPack: true,
              sourceKind: 'TEST_REPORT',
              sourceRef: 'PMI-316L-2026-77',
            },
            {
              attributeKey: 'tensile_strength_mpa',
              labelZh: '最小抗拉强度',
              labelEn: 'Minimum Tensile Strength',
              valueZh: '580 MPa',
              valueEn: '580 MPa',
              requiredByPack: true,
              sourceKind: 'TEST_REPORT',
              sourceRef: 'MAT-TEN-2026-19',
            },
            {
              attributeKey: 'salt_spray_hours',
              labelZh: '中性盐雾耐受时长',
              labelEn: 'Neutral Salt Spray Endurance',
              valueZh: '720 h',
              valueEn: '720 h',
              requiredByPack: true,
              sourceKind: 'TEST_REPORT',
              sourceRef: 'NSS-ISO9227-804',
            },
            {
              attributeKey: 'load_rating_kg',
              labelZh: '单点安全工作载荷',
              labelEn: 'Safe Working Load Rating',
              valueZh: '45 kg',
              valueEn: '45 kg',
              requiredByPack: true,
              sourceKind: 'FACTORY_MEASURED',
              sourceRef: 'QC-LOAD-2026-62',
            },
          ],
        },
        {
          variantRef: 'VAR-PL66B2',
          sku: 'PL66-304-M6-CAND',
          modelNo: 'PL66-304',
          titleZh: '304 常规室内 M6 候选组',
          titleEn: 'AISI 304 Indoor M6 Candidate Kit',
          sortOrder: 2,
          publicListed: false,
          specs: [
            {
              attributeKey: 'material_grade',
              labelZh: '不锈钢牌号',
              labelEn: 'Stainless Alloy Grade',
              valueZh: 'AISI 304',
              valueEn: 'AISI 304',
              requiredByPack: true,
              sourceKind: 'CONFIRMED_FACT',
              sourceRef: 'FACT-HW-0204',
            },
            {
              attributeKey: 'tensile_strength_mpa',
              labelZh: '最小抗拉强度',
              labelEn: 'Minimum Tensile Strength',
              valueZh: '520 MPa',
              valueEn: '520 MPa',
              requiredByPack: true,
              sourceKind: 'FACTORY_MEASURED',
              sourceRef: 'QC-TEN-2026-11',
            },
            {
              attributeKey: 'salt_spray_hours',
              labelZh: '中性盐雾耐受时长',
              labelEn: 'Neutral Salt Spray Endurance',
              valueZh: '240 h',
              valueEn: '240 h',
              requiredByPack: true,
              sourceKind: 'MISSING',
              sourceRef: null,
            },
            {
              attributeKey: 'load_rating_kg',
              labelZh: '单点安全工作载荷',
              labelEn: 'Safe Working Load Rating',
              valueZh: '30 kg',
              valueEn: '30 kg',
              requiredByPack: true,
              sourceKind: 'CONFIRMED_FACT',
              sourceRef: 'FACT-HW-0209',
            },
          ],
        },
      ],
      priceConfig: {
        configuredMode: 'RANGE_REFERENCE',
        currency: 'USD',
        tiers: [],
        rangeMinMinor: 640,
        rangeMaxMinor: 890,
        validUntil: addUtcCalendarDays(safeToday, 45),
        internalCostMinor: 380,
        internalFloorMinor: 520,
      },
    },
    home_outdoor: {
      key: 'home_outdoor',
      packCode: 'furniture',
      modelCode: 'W8',
      productRef: 'PRD-ODW801',
      productNameZh: '户外压铸铝庭院防护壁灯 W8',
      productNameEn: 'Outdoor Architectural Wall Sconce W8',
      categoryNameZh: '家居庭院与户外设施',
      categoryNameEn: 'Home Patio & Outdoor Fixtures',
      variants: [
        {
          variantRef: 'VAR-W8A30K',
          sku: 'W8-IP65-3000K-ANT',
          modelNo: 'W8-30K',
          titleZh: '砂纹炭灰 3000K 防护款',
          titleEn: 'Textured Anthracite 3000K IP65',
          sortOrder: 1,
          publicListed: true,
          specs: [
            {
              attributeKey: 'ip_rating',
              labelZh: '外壳防尘防水等级',
              labelEn: 'Ingress Protection Rating',
              valueZh: 'IP65',
              valueEn: 'IP65',
              requiredByPack: true,
              sourceKind: 'TEST_REPORT',
              sourceRef: 'IEC60529-2026-308',
            },
            {
              attributeKey: 'housing_material',
              labelZh: '壳体与表面耐候基材',
              labelEn: 'Weatherproof Housing Material',
              valueZh: 'ADC12 压铸铝户外粉涂',
              valueEn: 'ADC12 Die-Cast Aluminum Powder-Coated',
              requiredByPack: true,
              sourceKind: 'CONFIRMED_FACT',
              sourceRef: 'FACT-OUT-0412',
            },
            {
              attributeKey: 'operating_temp_c',
              labelZh: '工作环境温度区间',
              labelEn: 'Operating Ambient Temperature',
              valueZh: '-20 °C ~ +45 °C',
              valueEn: '-20 °C ~ +45 °C',
              requiredByPack: true,
              sourceKind: 'FACTORY_MEASURED',
              sourceRef: 'QC-ENV-2026-73',
            },
            {
              attributeKey: 'ik_rating',
              labelZh: '抗机械冲击等级',
              labelEn: 'Mechanical Impact Rating',
              valueZh: 'IK08',
              valueEn: 'IK08',
              requiredByPack: true,
              sourceKind: 'TEST_REPORT',
              sourceRef: 'IEC62262-2026-95',
            },
          ],
        },
        {
          variantRef: 'VAR-W8B40K',
          sku: 'W8-IP65-4000K-BLK',
          modelNo: 'W8-40K',
          titleZh: '哑光黑 4000K 候选款',
          titleEn: 'Matte Black 4000K Candidate',
          sortOrder: 2,
          publicListed: false,
          specs: [
            {
              attributeKey: 'ip_rating',
              labelZh: '外壳防尘防水等级',
              labelEn: 'Ingress Protection Rating',
              valueZh: 'IP65',
              valueEn: 'IP65',
              requiredByPack: true,
              sourceKind: 'MISSING',
              sourceRef: null,
            },
            {
              attributeKey: 'housing_material',
              labelZh: '壳体与表面耐候基材',
              labelEn: 'Weatherproof Housing Material',
              valueZh: 'ADC12 压铸铝户外粉涂',
              valueEn: 'ADC12 Die-Cast Aluminum Powder-Coated',
              requiredByPack: true,
              sourceKind: 'CONFIRMED_FACT',
              sourceRef: 'FACT-OUT-0412',
            },
            {
              attributeKey: 'operating_temp_c',
              labelZh: '工作环境温度区间',
              labelEn: 'Operating Ambient Temperature',
              valueZh: '-20 °C ~ +45 °C',
              valueEn: '-20 °C ~ +45 °C',
              requiredByPack: true,
              sourceKind: 'FACTORY_MEASURED',
              sourceRef: 'QC-ENV-2026-73',
            },
            {
              attributeKey: 'ik_rating',
              labelZh: '抗机械冲击等级',
              labelEn: 'Mechanical Impact Rating',
              valueZh: 'IK08',
              valueEn: 'IK08',
              requiredByPack: true,
              sourceKind: 'MISSING',
              sourceRef: null,
            },
          ],
        },
      ],
      priceConfig: {
        configuredMode: 'INQUIRY_ONLY',
        currency: 'USD',
        tiers: [],
        rangeMinMinor: null,
        rangeMaxMinor: null,
        validUntil: null,
        internalCostMinor: 1280,
        internalFloorMinor: 1650,
      },
    },
  }
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val)
}

function humanizeAttributeKeyEn(key: string): string {
  return key
    .split('_')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ')
}

export function normalizeLiveProductsPayload(payload: unknown): { ok: true; products: readonly NormalizedLiveProductSummary[] } | { ok: false } {
  if (!isPlainRecord(payload) || !Array.isArray(payload.items)) {
    return { ok: false }
  }
  const products: NormalizedLiveProductSummary[] = []
  for (const rawItem of payload.items) {
    if (!isPlainRecord(rawItem) || typeof rawItem.id !== 'string' || typeof rawItem.slug !== 'string') {
      return { ok: false }
    }
    const rawId = rawItem.id.trim()
    if (!rawId) return { ok: false }
    const sku = typeof rawItem.sku === 'string' && rawItem.sku.trim() ? redactRawUuid(rawItem.sku.trim(), 'SKU') : rawItem.slug
    const modelNo = typeof rawItem.modelNo === 'string' && rawItem.modelNo.trim() ? redactRawUuid(rawItem.modelNo.trim(), 'MDL') : sku
    const nameZh = typeof rawItem.nameZh === 'string' && rawItem.nameZh.trim() ? rawItem.nameZh.trim() : sku
    products.push({
      apiProductId: rawId,
      productRef: redactRawUuid(rawId, 'PRD'),
      sku: containsRawUuid(sku) ? redactRawUuid(sku, 'SKU') : sku,
      modelNo: containsRawUuid(modelNo) ? redactRawUuid(modelNo, 'MDL') : modelNo,
      nameZh: containsRawUuid(nameZh) ? redactRawUuid(nameZh, 'PRD') : nameZh,
      slug: rawItem.slug,
      status: typeof rawItem.status === 'string' ? rawItem.status : 'DRAFT',
      priceDisplay: typeof rawItem.priceDisplay === 'string' ? rawItem.priceDisplay : 'INQUIRY',
    })
  }
  return { ok: true, products }
}

export function normalizeLiveVariantsPayload(
  payload: unknown,
): { ok: true; variants: readonly VariantWorkbenchItem[]; nextCursor: string | null } | { ok: false } {
  if (!isPlainRecord(payload) || !Array.isArray(payload.items)) {
    return { ok: false }
  }
  const nextCursor = payload.nextCursor === null || payload.nextCursor === undefined ? null : typeof payload.nextCursor === 'string' ? payload.nextCursor : null
  if (payload.nextCursor !== null && payload.nextCursor !== undefined && typeof payload.nextCursor !== 'string') {
    return { ok: false }
  }

  const variants: VariantWorkbenchItem[] = []
  for (const raw of payload.items) {
    if (!isPlainRecord(raw) || typeof raw.id !== 'string' || typeof raw.modelNo !== 'string') {
      return { ok: false }
    }
    const variantRef = redactRawUuid(raw.id, 'VAR')
    const safeModelNo = containsRawUuid(raw.modelNo) ? redactRawUuid(raw.modelNo, 'MDL') : raw.modelNo
    const rawSku = typeof raw.sku === 'string' && raw.sku.trim() ? raw.sku.trim() : safeModelNo
    const safeSku = containsRawUuid(rawSku) ? redactRawUuid(rawSku, 'SKU') : rawSku
    const sortOrder = typeof raw.sortOrder === 'number' && Number.isFinite(raw.sortOrder) ? raw.sortOrder : 0

    const specs: VariantSpecEntry[] = []
    if (isPlainRecord(raw.optionValues)) {
      for (const [attrKey, rawVal] of Object.entries(raw.optionValues)) {
        const displayVal = typeof rawVal === 'string' || typeof rawVal === 'number' || typeof rawVal === 'boolean' ? String(rawVal) : JSON.stringify(rawVal)
        const safeVal = containsRawUuid(displayVal) ? redactRawUuid(displayVal, 'VAL') : displayVal
        specs.push({
          attributeKey: attrKey,
          labelZh: attrKey,
          labelEn: humanizeAttributeKeyEn(attrKey),
          valueZh: safeVal,
          valueEn: safeVal,
          requiredByPack: true,
          // 后台原始型号 optionValues 组合尚未绑定可核验事实原件，一律诚实初始化为 MISSING（待补充），阻断直接公开上架
          sourceKind: 'MISSING',
          sourceRef: null,
        })
      }
    }

    variants.push({
      variantRef,
      sku: safeSku,
      modelNo: safeModelNo,
      titleZh: safeModelNo,
      titleEn: safeModelNo,
      sortOrder,
      specs,
      publicListed: false,
    })
  }

  return { ok: true, variants, nextCursor }
}

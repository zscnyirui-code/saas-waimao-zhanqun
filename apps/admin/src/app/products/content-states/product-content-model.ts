// 商品内容五维状态检视与事实边界纯领域模型（服务端与客户端通用纯函数模块）。

export const VALIDITY_EXPIRING_SOON_DAYS = 14

export const SPEC_SOURCE_STATUSES = ['VERIFIED_FACT', 'MANUAL_PENDING_EVIDENCE', 'MISSING'] as const
export type SpecSourceStatus = (typeof SPEC_SOURCE_STATUSES)[number]

export const SENSITIVE_CLAIM_CATEGORIES = ['CERTIFICATION', 'ORIGIN', 'WARRANTY_YEARS'] as const
export type SensitiveClaimCategory = (typeof SENSITIVE_CLAIM_CATEGORIES)[number]
export type SpecClaimCategory = 'GENERAL' | SensitiveClaimCategory

export type ContentValidityState = 'NORMAL' | 'EXPIRING_SOON' | 'EXPIRED'
export type ProductVisibilityScope = 'INTERNAL_QUOTE_ONLY' | 'PUBLIC_STOREFRONT'
export type ProductLifecycleDraftState = 'ACTIVE' | 'DRAFT_OFFLINE'
export type ChangedDiffKind = 'ADDED' | 'MODIFIED' | 'REMOVED'
export type PublicSwitchBlockReason = 'UNVERIFIED_SENSITIVE_CLAIMS' | 'VALIDITY_EXPIRED' | 'OFFLINE_DRAFT'

export interface OuterCartonDimensionsMm {
  readonly lengthMm: number
  readonly widthMm: number
  readonly heightMm: number
}

export interface ProductSpecItem {
  readonly key: string
  readonly labelZh: string
  readonly labelEn: string
  readonly valueZh: string
  readonly valueEn: string
  readonly category: SpecClaimCategory
  readonly sourceStatus: SpecSourceStatus
  readonly sourceReference: string | null
}

export interface ProductPackagingSpecs {
  readonly outerCartonDimensionsMm: OuterCartonDimensionsMm | null
  readonly grossWeightKg: number | null
  readonly netWeightKg: number | null
  readonly unitsPerCarton: number | null
  readonly container20gpUnits: number | null
  readonly container40hqUnits: number | null
}

export interface ProductHistoryChange {
  readonly field: 'nameZh' | 'modelNo' | 'title' | 'description' | 'sellingPoints' | 'applications'
  readonly locale: string | null
  readonly value: string
}

export interface ProductHistory {
  readonly latest: number
  readonly earlier: readonly {
    readonly revision: number
    readonly savedAtIso: string
    readonly restoredFrom: number | null
    readonly changes: readonly ProductHistoryChange[]
  }[]
}

export interface ProductVersionFieldRecord {
  readonly fieldKey: string
  readonly labelZh: string
  readonly labelEn: string
  readonly valueZh: string | null
  readonly valueEn: string | null
}

export interface ProductVersionSnapshot {
  readonly versionTag: string
  readonly updatedAtIso: string
  readonly fields: readonly ProductVersionFieldRecord[]
}

export interface ProductPublishedBaseline {
  readonly specs: readonly ProductSpecItem[]
  readonly packaging: ProductPackagingSpecs
  readonly validUntil: string | null
  readonly visibilityScope: ProductVisibilityScope
  readonly lifecycleState: ProductLifecycleDraftState
  readonly draftNote: string
}

export interface ProductContentSkuRecord {
  readonly skuRef: string
  readonly apiTargetId: string
  readonly sku: string
  readonly modelNo: string
  readonly nameZh: string
  readonly nameEn: string
  readonly categoryZh: string
  readonly categoryEn: string
  readonly specs: readonly ProductSpecItem[]
  readonly packaging: ProductPackagingSpecs
  readonly validUntil: string | null
  readonly visibilityScope: ProductVisibilityScope
  readonly lifecycleState: ProductLifecycleDraftState
  readonly draftNote: string
  readonly draftVersion: ProductVersionSnapshot
  readonly publishedVersion: ProductVersionSnapshot
  readonly publishedBaseline: ProductPublishedBaseline
}

export interface ProductContentWorkspaceContext {
  readonly workspaceRef: string
  readonly operatorRef: string
  readonly readOnly: boolean
}

export interface SpecSourceGateResult {
  readonly verifiedCount: number
  readonly pendingCount: number
  readonly missingCount: number
  readonly blockingSensitiveClaims: readonly ProductSpecItem[]
  readonly canPublishSpecs: boolean
}

export interface PackagingSpecsSummary {
  readonly hasCompleteDimensions: boolean
  readonly formattedDimensionsMm: string | null
  readonly formattedGrossWeightKg: string | null
  readonly formattedNetWeightKg: string | null
  readonly formattedUnitsPerCarton: string | null
  readonly formattedContainer20gp: string | null
  readonly formattedContainer40hq: string | null
  readonly missingFieldKeys: readonly (
    | 'outerCartonDimensionsMm'
    | 'grossWeightKg'
    | 'netWeightKg'
    | 'unitsPerCarton'
    | 'container20gpUnits'
    | 'container40hqUnits'
  )[]
}

export interface ValidityEvaluation {
  readonly state: ContentValidityState
  readonly daysRemaining: number | null
  readonly isExpired: boolean
  readonly isExpiringSoon: boolean
}

export interface PublicSwitchGateResult {
  readonly allowed: boolean
  readonly reasons: readonly PublicSwitchBlockReason[]
  readonly blockingClaimKeys: readonly string[]
  readonly validityState: ContentValidityState
}

export interface VersionFieldDiffItem {
  readonly fieldKey: string
  readonly labelZh: string
  readonly labelEn: string
  readonly diffKind: ChangedDiffKind
  readonly publishedValueZh: string | null
  readonly publishedValueEn: string | null
  readonly draftValueZh: string | null
  readonly draftValueEn: string | null
}

const RAW_UUID_TEST_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const RAW_UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const ISO_DATE_STRICT_RE = /^(\d{4})-(\d{2})-(\d{2})$/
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

export function redactRawUuid(value: string, prefix = 'REF'): string {
  const safePrefix = prefix.replace(/[^A-Za-z0-9]/g, '').toUpperCase() || 'REF'
  const trimmed = value.trim()
  if (!trimmed) return `${safePrefix}-UNSET`
  if (RAW_UUID_TEST_RE.test(trimmed)) {
    return trimmed.replace(RAW_UUID_GLOBAL_RE, (matched) => `${safePrefix}-${hashShortToken(matched)}`)
  }
  return trimmed.startsWith(`${safePrefix}-`) ? trimmed : `${safePrefix}-${hashShortToken(trimmed)}`
}

export function sanitizeFreeTextUuids(value: string | null | undefined, prefix = 'REF'): string {
  if (!value) return ''
  if (!RAW_UUID_TEST_RE.test(value)) return value
  const safePrefix = prefix.replace(/[^A-Za-z0-9]/g, '').toUpperCase() || 'REF'
  return value.replace(RAW_UUID_GLOBAL_RE, (matched) => `${safePrefix}-${hashShortToken(matched)}`)
}

export function sanitizeSkuRecordForDisplay(record: ProductContentSkuRecord): ProductContentSkuRecord {
  const sanitizeVersion = (version: ProductVersionSnapshot): ProductVersionSnapshot => ({
    ...version,
    versionTag: sanitizeFreeTextUuids(version.versionTag, 'VER'),
    fields: version.fields.map((f) => ({
      ...f,
      valueZh: f.valueZh ? sanitizeFreeTextUuids(f.valueZh, 'FCT') : null,
      valueEn: f.valueEn ? sanitizeFreeTextUuids(f.valueEn, 'FCT') : null,
    })),
  })

  const sanitizeSpecs = (specs: readonly ProductSpecItem[]): readonly ProductSpecItem[] =>
    specs.map((spec) => ({
      ...spec,
      valueZh: sanitizeFreeTextUuids(spec.valueZh, 'VAL'),
      valueEn: sanitizeFreeTextUuids(spec.valueEn, 'VAL'),
      sourceReference: spec.sourceReference ? sanitizeFreeTextUuids(spec.sourceReference, 'FCT') : null,
    }))

  return {
    ...record,
    skuRef: redactRawUuid(record.skuRef, 'SKU'),
    sku: sanitizeFreeTextUuids(record.sku, 'SKU'),
    modelNo: sanitizeFreeTextUuids(record.modelNo, 'MDL'),
    nameZh: sanitizeFreeTextUuids(record.nameZh, 'PRD'),
    nameEn: sanitizeFreeTextUuids(record.nameEn, 'PRD'),
    draftNote: sanitizeFreeTextUuids(record.draftNote, 'NTE'),
    specs: sanitizeSpecs(record.specs),
    packaging: normalizePackagingSpecs(record.packaging),
    draftVersion: sanitizeVersion(record.draftVersion),
    publishedVersion: sanitizeVersion(record.publishedVersion),
    publishedBaseline: {
      ...record.publishedBaseline,
      draftNote: sanitizeFreeTextUuids(record.publishedBaseline.draftNote, 'NTE'),
      specs: sanitizeSpecs(record.publishedBaseline.specs),
      packaging: normalizePackagingSpecs(record.publishedBaseline.packaging),
    },
  }
}

export function buildProductContentWorkspaceContext(input?: {
  readonly rawTenantId?: string
  readonly rawUserId?: string
  readonly readOnly?: boolean
}): ProductContentWorkspaceContext {
  return {
    workspaceRef: redactRawUuid(input?.rawTenantId ?? 'workspace-merchant', 'WSP'),
    operatorRef: redactRawUuid(input?.rawUserId ?? 'operator-merchant', 'OPR'),
    readOnly: Boolean(input?.readOnly),
  }
}

export function isSensitiveClaimCategory(category: SpecClaimCategory): category is SensitiveClaimCategory {
  return category === 'CERTIFICATION' || category === 'ORIGIN' || category === 'WARRANTY_YEARS'
}

export function evaluateSpecSourceGate(specs: readonly ProductSpecItem[]): SpecSourceGateResult {
  let verifiedCount = 0
  let pendingCount = 0
  let missingCount = 0
  const blockingSensitiveClaims: ProductSpecItem[] = []

  for (const item of specs) {
    if (item.sourceStatus === 'VERIFIED_FACT') {
      verifiedCount += 1
    } else if (item.sourceStatus === 'MANUAL_PENDING_EVIDENCE') {
      pendingCount += 1
    } else {
      missingCount += 1
    }

    if (isSensitiveClaimCategory(item.category) && item.sourceStatus !== 'VERIFIED_FACT') {
      blockingSensitiveClaims.push(item)
    }
  }

  return {
    verifiedCount,
    pendingCount,
    missingCount,
    blockingSensitiveClaims,
    canPublishSpecs: specs.length > 0 && blockingSensitiveClaims.length === 0,
  }
}

function normalizePositiveNumber(value: number | null | undefined): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return null
  }
  return value
}

function normalizePositiveInteger(value: number | null | undefined): number | null {
  const clean = normalizePositiveNumber(value)
  if (clean === null) return null
  const rounded = Math.trunc(clean)
  return rounded > 0 ? rounded : null
}

export function normalizePackagingSpecs(input?: Partial<ProductPackagingSpecs> | null): ProductPackagingSpecs {
  if (!input) {
    return {
      outerCartonDimensionsMm: null,
      grossWeightKg: null,
      netWeightKg: null,
      unitsPerCarton: null,
      container20gpUnits: null,
      container40hqUnits: null,
    }
  }

  const rawDims = input.outerCartonDimensionsMm
  const lengthMm = normalizePositiveInteger(rawDims?.lengthMm)
  const widthMm = normalizePositiveInteger(rawDims?.widthMm)
  const heightMm = normalizePositiveInteger(rawDims?.heightMm)
  const outerCartonDimensionsMm = lengthMm !== null && widthMm !== null && heightMm !== null ? { lengthMm, widthMm, heightMm } : null

  return {
    outerCartonDimensionsMm,
    grossWeightKg: normalizePositiveNumber(input.grossWeightKg),
    netWeightKg: normalizePositiveNumber(input.netWeightKg),
    unitsPerCarton: normalizePositiveInteger(input.unitsPerCarton),
    container20gpUnits: normalizePositiveInteger(input.container20gpUnits),
    container40hqUnits: normalizePositiveInteger(input.container40hqUnits),
  }
}

function formatWeightKg(value: number | null): string | null {
  if (value === null || !Number.isFinite(value) || value <= 0) return null
  const fixed = Number.isInteger(value) ? String(value) : value.toFixed(1)
  return `${fixed} kg`
}

export function evaluatePackagingSpecs(rawPack: ProductPackagingSpecs): PackagingSpecsSummary {
  const pack = normalizePackagingSpecs(rawPack)
  const missingFieldKeys: ('outerCartonDimensionsMm' | 'grossWeightKg' | 'netWeightKg' | 'unitsPerCarton' | 'container20gpUnits' | 'container40hqUnits')[] = []

  let formattedDimensionsMm: string | null = null
  if (pack.outerCartonDimensionsMm) {
    const { lengthMm, widthMm, heightMm } = pack.outerCartonDimensionsMm
    formattedDimensionsMm = `${lengthMm} × ${widthMm} × ${heightMm} mm`
  } else {
    missingFieldKeys.push('outerCartonDimensionsMm')
  }

  const formattedGrossWeightKg = formatWeightKg(pack.grossWeightKg)
  if (!formattedGrossWeightKg) missingFieldKeys.push('grossWeightKg')

  const formattedNetWeightKg = formatWeightKg(pack.netWeightKg)
  if (!formattedNetWeightKg) missingFieldKeys.push('netWeightKg')

  const formattedUnitsPerCarton = pack.unitsPerCarton !== null ? String(pack.unitsPerCarton) : null
  if (!formattedUnitsPerCarton) missingFieldKeys.push('unitsPerCarton')

  const formattedContainer20gp = pack.container20gpUnits !== null ? String(pack.container20gpUnits) : null
  if (!formattedContainer20gp) missingFieldKeys.push('container20gpUnits')

  const formattedContainer40hq = pack.container40hqUnits !== null ? String(pack.container40hqUnits) : null
  if (!formattedContainer40hq) missingFieldKeys.push('container40hqUnits')

  return {
    hasCompleteDimensions: formattedDimensionsMm !== null,
    formattedDimensionsMm,
    formattedGrossWeightKg,
    formattedNetWeightKg,
    formattedUnitsPerCarton,
    formattedContainer20gp,
    formattedContainer40hq,
    missingFieldKeys,
  }
}

function parseStrictIsoUtcMs(isoDate: string | null | undefined): number | null {
  if (!isoDate) return null
  const match = ISO_DATE_STRICT_RE.exec(isoDate.trim())
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  const utcMs = Date.UTC(year, month - 1, day)
  const verify = new Date(utcMs)
  if (verify.getUTCFullYear() !== year || verify.getUTCMonth() !== month - 1 || verify.getUTCDate() !== day) {
    return null
  }
  return utcMs
}

export function addUtcDaysIso(baseIsoDate: string, deltaDays: number): string {
  const baseMs = parseStrictIsoUtcMs(baseIsoDate) ?? Date.UTC(2026, 11, 17)
  const targetMs = baseMs + Math.trunc(deltaDays) * MS_PER_UTC_DAY
  return new Date(targetMs).toISOString().slice(0, 10)
}

export function evaluateValidityStatus(validUntilIso: string | null, referenceDateIso: string): ValidityEvaluation {
  const refMs = parseStrictIsoUtcMs(referenceDateIso) ?? Date.UTC(2026, 11, 17)
  const validMs = parseStrictIsoUtcMs(validUntilIso)
  if (validMs === null) {
    return {
      state: 'EXPIRED',
      daysRemaining: null,
      isExpired: true,
      isExpiringSoon: false,
    }
  }

  const daysRemaining = Math.floor((validMs - refMs) / MS_PER_UTC_DAY)
  if (daysRemaining < 0) {
    return {
      state: 'EXPIRED',
      daysRemaining,
      isExpired: true,
      isExpiringSoon: false,
    }
  }
  if (daysRemaining <= VALIDITY_EXPIRING_SOON_DAYS) {
    return {
      state: 'EXPIRING_SOON',
      daysRemaining,
      isExpired: false,
      isExpiringSoon: true,
    }
  }
  return {
    state: 'NORMAL',
    daysRemaining,
    isExpired: false,
    isExpiringSoon: false,
  }
}

export function extendValidUntilIso(currentValidUntilIso: string | null, referenceDateIso: string, addDays = 30): string {
  const safeDays = Math.max(1, Math.trunc(addDays))
  const refMs = parseStrictIsoUtcMs(referenceDateIso) ?? Date.UTC(2026, 11, 17)
  const currentMs = parseStrictIsoUtcMs(currentValidUntilIso)
  const anchorMs = currentMs !== null && currentMs > refMs ? currentMs : refMs
  return new Date(anchorMs + safeDays * MS_PER_UTC_DAY).toISOString().slice(0, 10)
}

export function evaluatePublicSwitchGate(input: {
  readonly specs: readonly ProductSpecItem[]
  readonly validUntil: string | null
  readonly referenceDateIso: string
  readonly lifecycleState?: ProductLifecycleDraftState
}): PublicSwitchGateResult {
  const specGate = evaluateSpecSourceGate(input.specs)
  const validity = evaluateValidityStatus(input.validUntil, input.referenceDateIso)
  const reasons: PublicSwitchBlockReason[] = []

  if (specGate.blockingSensitiveClaims.length > 0) {
    reasons.push('UNVERIFIED_SENSITIVE_CLAIMS')
  }
  if (validity.isExpired) {
    reasons.push('VALIDITY_EXPIRED')
  }
  if (input.lifecycleState === 'DRAFT_OFFLINE') {
    reasons.push('OFFLINE_DRAFT')
  }

  return {
    allowed: reasons.length === 0,
    reasons,
    blockingClaimKeys: specGate.blockingSensitiveClaims.map((item) => item.key),
    validityState: validity.state,
  }
}

function normalizeOptionalText(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

export function computeVersionDiffs(draft: ProductVersionSnapshot, published: ProductVersionSnapshot): readonly VersionFieldDiffItem[] {
  const publishedMap = new Map<string, ProductVersionFieldRecord>()
  for (const field of published.fields) {
    publishedMap.set(field.fieldKey, field)
  }

  const draftMap = new Map<string, ProductVersionFieldRecord>()
  for (const field of draft.fields) {
    draftMap.set(field.fieldKey, field)
  }

  const orderedKeys: string[] = []
  const seen = new Set<string>()
  for (const field of published.fields) {
    if (!seen.has(field.fieldKey)) {
      seen.add(field.fieldKey)
      orderedKeys.push(field.fieldKey)
    }
  }
  for (const field of draft.fields) {
    if (!seen.has(field.fieldKey)) {
      seen.add(field.fieldKey)
      orderedKeys.push(field.fieldKey)
    }
  }

  const diffs: VersionFieldDiffItem[] = []
  for (const key of orderedKeys) {
    const pubField = publishedMap.get(key)
    const drfField = draftMap.get(key)
    const pubZh = normalizeOptionalText(pubField?.valueZh)
    const pubEn = normalizeOptionalText(pubField?.valueEn)
    const drfZh = normalizeOptionalText(drfField?.valueZh)
    const drfEn = normalizeOptionalText(drfField?.valueEn)

    const hasPublished = pubZh !== null || pubEn !== null
    const hasDraft = drfZh !== null || drfEn !== null
    if (!hasPublished && !hasDraft) continue

    const labelZh = drfField?.labelZh ?? pubField?.labelZh ?? key
    const labelEn = drfField?.labelEn ?? pubField?.labelEn ?? key

    if (!hasPublished && hasDraft) {
      diffs.push({
        fieldKey: key,
        labelZh,
        labelEn,
        diffKind: 'ADDED',
        publishedValueZh: null,
        publishedValueEn: null,
        draftValueZh: drfZh,
        draftValueEn: drfEn,
      })
    } else if (hasPublished && !hasDraft) {
      diffs.push({
        fieldKey: key,
        labelZh,
        labelEn,
        diffKind: 'REMOVED',
        publishedValueZh: pubZh,
        publishedValueEn: pubEn,
        draftValueZh: null,
        draftValueEn: null,
      })
    } else if (pubZh !== drfZh || pubEn !== drfEn) {
      diffs.push({
        fieldKey: key,
        labelZh,
        labelEn,
        diffKind: 'MODIFIED',
        publishedValueZh: pubZh,
        publishedValueEn: pubEn,
        draftValueZh: drfZh,
        draftValueEn: drfEn,
      })
    }
  }

  return diffs
}

export function restoreDraftFromPublished(record: ProductContentSkuRecord): ProductContentSkuRecord {
  return {
    ...record,
    specs: record.publishedBaseline.specs.map((item) => ({ ...item })),
    packaging: normalizePackagingSpecs(record.publishedBaseline.packaging),
    validUntil: record.publishedBaseline.validUntil,
    visibilityScope: record.publishedBaseline.visibilityScope,
    lifecycleState: record.publishedBaseline.lifecycleState,
    draftNote: record.publishedBaseline.draftNote,
    draftVersion: {
      versionTag: record.publishedVersion.versionTag,
      updatedAtIso: record.publishedVersion.updatedAtIso,
      fields: record.publishedVersion.fields.map((field) => ({ ...field })),
    },
  }
}

export function buildInitialContentStateSkus(referenceDateIso = '2026-12-17'): readonly ProductContentSkuRecord[] {
  const expiringDate = addUtcDaysIso(referenceDateIso, 8)
  const expiredDate = addUtcDaysIso(referenceDateIso, -5)
  const healthyDate = addUtcDaysIso(referenceDateIso, 45)
  const baselineHealthyDate = addUtcDaysIso(referenceDateIso, 30)

  const ledPublishedSpecs: readonly ProductSpecItem[] = [
    {
      key: 'luminous_flux',
      labelZh: '额定光通量',
      labelEn: 'Rated Luminous Flux',
      valueZh: '28,000 lm (±5%)',
      valueEn: '28,000 lm (±5%)',
      category: 'GENERAL',
      sourceStatus: 'VERIFIED_FACT',
      sourceReference: 'FACT-IES-LM79-2026',
    },
    {
      key: 'origin_country',
      labelZh: '原产地声明',
      labelEn: 'Country of Origin',
      valueZh: '中国广东中山',
      valueEn: 'Zhongshan, Guangdong, China',
      category: 'ORIGIN',
      sourceStatus: 'VERIFIED_FACT',
      sourceReference: 'FACT-COO-GD-118',
    },
    {
      key: 'ul_certification',
      labelZh: '北美安规认证',
      labelEn: 'North America Safety Certification',
      valueZh: 'UL 1598 湿区认证',
      valueEn: 'UL 1598 Wet Location Listed',
      category: 'CERTIFICATION',
      sourceStatus: 'VERIFIED_FACT',
      sourceReference: 'FACT-UL-E492810',
    },
  ]

  const ledDraftSpecs: readonly ProductSpecItem[] = [
    ...ledPublishedSpecs,
    {
      key: 'dlc_premium_cert',
      labelZh: '高能效列名认证',
      labelEn: 'High-Efficacy Rebate Listing',
      valueZh: 'DLC 5.1 Premium 候选申报',
      valueEn: 'DLC 5.1 Premium Candidate',
      category: 'CERTIFICATION',
      sourceStatus: 'MANUAL_PENDING_EVIDENCE',
      sourceReference: null,
    },
    {
      key: 'warranty_years',
      labelZh: '整灯质保年限',
      labelEn: 'Luminaire Warranty Period',
      valueZh: '7 年工业延长质保',
      valueEn: '7-Year Industrial Extended Warranty',
      category: 'WARRANTY_YEARS',
      sourceStatus: 'MISSING',
      sourceReference: null,
    },
  ]

  const ledPublishedPackaging: ProductPackagingSpecs = {
    outerCartonDimensionsMm: { lengthMm: 580, widthMm: 420, heightMm: 360 },
    grossWeightKg: 14.8,
    netWeightKg: 13.2,
    unitsPerCarton: null,
    container20gpUnits: 310,
    container40hqUnits: null,
  }

  const pumpSpecs: readonly ProductSpecItem[] = [
    {
      key: 'rated_flow_head',
      labelZh: '额定流量与扬程',
      labelEn: 'Rated Flow & Head',
      valueZh: '45 m³/h @ 38 m',
      valueEn: '45 m³/h @ 38 m',
      category: 'GENERAL',
      sourceStatus: 'VERIFIED_FACT',
      sourceReference: 'FACT-HYD-ISO9906',
    },
    {
      key: 'ce_machinery_cert',
      labelZh: '欧盟机械指令认证',
      labelEn: 'EU Machinery Directive Certification',
      valueZh: 'CE 2006/42/EC 合规报告',
      valueEn: 'CE 2006/42/EC Conformity File',
      category: 'CERTIFICATION',
      sourceStatus: 'VERIFIED_FACT',
      sourceReference: 'FACT-CE-NB2026',
    },
    {
      key: 'origin_ningbo',
      labelZh: '原产地声明',
      labelEn: 'Country of Origin',
      valueZh: '中国浙江宁波',
      valueEn: 'Ningbo, Zhejiang, China',
      category: 'ORIGIN',
      sourceStatus: 'VERIFIED_FACT',
      sourceReference: 'FACT-COO-NB-402',
    },
    {
      key: 'pump_warranty',
      labelZh: '泵体质保年限',
      labelEn: 'Pump Body Warranty Period',
      valueZh: '2 年标准质保',
      valueEn: '2-Year Standard Warranty',
      category: 'WARRANTY_YEARS',
      sourceStatus: 'VERIFIED_FACT',
      sourceReference: 'FACT-WAR-PMP-02',
    },
  ]

  const pumpPackaging: ProductPackagingSpecs = {
    outerCartonDimensionsMm: null,
    grossWeightKg: null,
    netWeightKg: 26.5,
    unitsPerCarton: 1,
    container20gpUnits: 140,
    container40hqUnits: null,
  }

  const valveSpecs: readonly ProductSpecItem[] = [
    {
      key: 'pressure_class',
      labelZh: '公称通径与压力等级',
      labelEn: 'Nominal Bore & Pressure Class',
      valueZh: 'DN80 · PN40 铸钢阀体',
      valueEn: 'DN80 · PN40 Cast-Steel Body',
      category: 'GENERAL',
      sourceStatus: 'VERIFIED_FACT',
      sourceReference: 'FACT-VLV-EN1092',
    },
    {
      key: 'ped_certification',
      labelZh: '承压设备指令认证',
      labelEn: 'Pressure Equipment Certification',
      valueZh: 'PED 2014/68/EU Module H',
      valueEn: 'PED 2014/68/EU Module H',
      category: 'CERTIFICATION',
      sourceStatus: 'VERIFIED_FACT',
      sourceReference: 'FACT-PED-0045',
    },
    {
      key: 'valve_origin',
      labelZh: '原产地声明',
      labelEn: 'Country of Origin',
      valueZh: '中国江苏苏州',
      valueEn: 'Suzhou, Jiangsu, China',
      category: 'ORIGIN',
      sourceStatus: 'VERIFIED_FACT',
      sourceReference: 'FACT-COO-SZ-819',
    },
    {
      key: 'valve_warranty',
      labelZh: '整阀质保年限',
      labelEn: 'Valve Assembly Warranty Period',
      valueZh: '3 年工业质保',
      valueEn: '3-Year Industrial Warranty',
      category: 'WARRANTY_YEARS',
      sourceStatus: 'VERIFIED_FACT',
      sourceReference: 'FACT-WAR-VLV-03',
    },
  ]

  const valvePackaging: ProductPackagingSpecs = {
    outerCartonDimensionsMm: { lengthMm: 460, widthMm: 340, heightMm: 310 },
    grossWeightKg: 19.4,
    netWeightKg: 17.6,
    unitsPerCarton: 2,
    container20gpUnits: 520,
    container40hqUnits: 1180,
  }

  return [
    {
      skuRef: 'SKU-HB200A',
      apiTargetId: '00000000-0000-4000-8000-000000000101',
      sku: 'SKU-LED-HB200',
      modelNo: 'HB-200W-PRO',
      nameZh: '200W 工业防尘高天棚照明灯具',
      nameEn: '200W Industrial Dust-Tight High-Bay Luminaire',
      categoryZh: '工业商业照明',
      categoryEn: 'Industrial Commercial Lighting',
      specs: ledDraftSpecs,
      packaging: ledPublishedPackaging,
      validUntil: expiringDate,
      visibilityScope: 'INTERNAL_QUOTE_ONLY',
      lifecycleState: 'ACTIVE',
      draftNote: '待补齐延长质保与高能效列名报告原件',
      publishedVersion: {
        versionTag: 'v3.1',
        updatedAtIso: '2026-11-28',
        fields: [
          {
            fieldKey: 'luminous_efficacy',
            labelZh: '整灯光效',
            labelEn: 'System Luminous Efficacy',
            valueZh: '140 lm/W',
            valueEn: '140 lm/W',
          },
          {
            fieldKey: 'legacy_bracket_kit',
            labelZh: '旧版卤素吊装转接架',
            labelEn: 'Legacy Halogen Bracket Adapter',
            valueZh: '随箱标配铸铁转接环',
            valueEn: 'Bundled cast-iron adapter ring',
          },
          {
            fieldKey: 'warranty_policy',
            labelZh: '公开质保条款',
            labelEn: 'Published Warranty Policy',
            valueZh: '5 年标准工业质保（已核实）',
            valueEn: '5-Year Standard Industrial Warranty (Verified)',
          },
        ],
      },
      draftVersion: {
        versionTag: 'v3.2-draft',
        updatedAtIso: referenceDateIso,
        fields: [
          {
            fieldKey: 'luminous_efficacy',
            labelZh: '整灯光效',
            labelEn: 'System Luminous Efficacy',
            valueZh: '155 lm/W',
            valueEn: '155 lm/W',
          },
          {
            fieldKey: 'legacy_bracket_kit',
            labelZh: '旧版卤素吊装转接架',
            labelEn: 'Legacy Halogen Bracket Adapter',
            valueZh: null,
            valueEn: null,
          },
          {
            fieldKey: 'warranty_policy',
            labelZh: '公开质保条款',
            labelEn: 'Published Warranty Policy',
            valueZh: '5 年标准工业质保（已核实）',
            valueEn: '5-Year Standard Industrial Warranty (Verified)',
          },
          {
            fieldKey: 'salt_spray_grade',
            labelZh: '沿海盐雾防护等级',
            labelEn: 'Coastal Salt-Spray Rating',
            valueZh: 'ISO 9227 中性盐雾 1000 小时',
            valueEn: 'ISO 9227 Neutral Salt Spray 1,000 Hours',
          },
        ],
      },
      publishedBaseline: {
        specs: ledPublishedSpecs,
        packaging: ledPublishedPackaging,
        validUntil: baselineHealthyDate,
        visibilityScope: 'INTERNAL_QUOTE_ONLY',
        lifecycleState: 'ACTIVE',
        draftNote: '',
      },
    },
    {
      skuRef: 'SKU-PMP316',
      apiTargetId: '00000000-0000-4000-8000-000000000102',
      sku: 'SKU-PUMP-SS316',
      modelNo: 'CP-316L-45',
      nameZh: '不锈钢耐腐蚀卧式离心泵',
      nameEn: 'SS316L Corrosion-Resistant Horizontal Centrifugal Pump',
      categoryZh: '流体输送设备',
      categoryEn: 'Fluid Transfer Equipment',
      specs: pumpSpecs,
      packaging: pumpPackaging,
      validUntil: expiredDate,
      visibilityScope: 'INTERNAL_QUOTE_ONLY',
      lifecycleState: 'ACTIVE',
      draftNote: '原季度海运与不锈钢材价格有效期已届满，待确认新一期胶合板木箱尺寸',
      publishedVersion: {
        versionTag: 'v2.0',
        updatedAtIso: '2026-10-15',
        fields: [
          {
            fieldKey: 'seal_material',
            labelZh: '机械密封材质',
            labelEn: 'Mechanical Seal Material',
            valueZh: '碳化硅对石墨耐酸密封',
            valueEn: 'SiC vs Carbon Acid-Resistant Seal',
          },
          {
            fieldKey: 'wooden_crate_spec',
            labelZh: '出口免熏蒸木箱编号',
            labelEn: 'ISPM-15 Export Crate Spec',
            valueZh: '旧版标准胶合板托盘箱',
            valueEn: 'Legacy standard plywood pallet crate',
          },
        ],
      },
      draftVersion: {
        versionTag: 'v2.1-draft',
        updatedAtIso: referenceDateIso,
        fields: [
          {
            fieldKey: 'seal_material',
            labelZh: '机械密封材质',
            labelEn: 'Mechanical Seal Material',
            valueZh: '双端面氟橡胶碳化硅密封',
            valueEn: 'Double-Face FKM Silicon Carbide Seal',
          },
          {
            fieldKey: 'wooden_crate_spec',
            labelZh: '出口免熏蒸木箱编号',
            labelEn: 'ISPM-15 Export Crate Spec',
            valueZh: null,
            valueEn: null,
          },
          {
            fieldKey: 'motor_efficiency',
            labelZh: '配套电机能效等级',
            labelEn: 'Coupled Motor Efficiency Class',
            valueZh: 'IE4 超高效三相异步电机',
            valueEn: 'IE4 Super-Premium Three-Phase Motor',
          },
        ],
      },
      publishedBaseline: {
        specs: pumpSpecs,
        packaging: pumpPackaging,
        validUntil: baselineHealthyDate,
        visibilityScope: 'INTERNAL_QUOTE_ONLY',
        lifecycleState: 'ACTIVE',
        draftNote: '',
      },
    },
    {
      skuRef: 'SKU-VLV080',
      apiTargetId: '00000000-0000-4000-8000-000000000103',
      sku: 'SKU-VALVE-DN80',
      modelNo: 'PCV-DN80-PN40',
      nameZh: '气动薄膜铸钢流量调节阀',
      nameEn: 'Pneumatic Diaphragm Cast-Steel Flow Control Valve',
      categoryZh: '工业阀门管件',
      categoryEn: 'Industrial Valves & Fittings',
      specs: valveSpecs,
      packaging: valvePackaging,
      validUntil: healthyDate,
      visibilityScope: 'INTERNAL_QUOTE_ONLY',
      lifecycleState: 'ACTIVE',
      draftNote: '全部认证、原产地及箱规均已核对入库，可按需开启外站展示',
      publishedVersion: {
        versionTag: 'v1.4',
        updatedAtIso: '2026-12-01',
        fields: [
          {
            fieldKey: 'actuator_air_supply',
            labelZh: '气源压力范围',
            labelEn: 'Pneumatic Supply Pressure',
            valueZh: '0.4 – 0.6 MPa',
            valueEn: '0.4 – 0.6 MPa',
          },
          {
            fieldKey: 'manual_handwheel_note',
            labelZh: '顶装手轮选配说明',
            labelEn: 'Top-Mounted Handwheel Option',
            valueZh: '机械限位顶装手轮',
            valueEn: 'Mechanical travel-stop top handwheel',
          },
        ],
      },
      draftVersion: {
        versionTag: 'v1.5-draft',
        updatedAtIso: referenceDateIso,
        fields: [
          {
            fieldKey: 'actuator_air_supply',
            labelZh: '气源压力范围',
            labelEn: 'Pneumatic Supply Pressure',
            valueZh: '0.4 – 0.7 MPa（含过滤减压阀）',
            valueEn: '0.4 – 0.7 MPa (with filter regulator)',
          },
          {
            fieldKey: 'manual_handwheel_note',
            labelZh: '顶装手轮选配说明',
            labelEn: 'Top-Mounted Handwheel Option',
            valueZh: null,
            valueEn: null,
          },
          {
            fieldKey: 'positioner_protocol',
            labelZh: '智能定位器通信协议',
            labelEn: 'Smart Positioner Protocol',
            valueZh: '4-20mA + HART 7 数字反馈',
            valueEn: '4-20mA + HART 7 Digital Feedback',
          },
        ],
      },
      publishedBaseline: {
        specs: valveSpecs,
        packaging: valvePackaging,
        validUntil: healthyDate,
        visibilityScope: 'INTERNAL_QUOTE_ONLY',
        lifecycleState: 'ACTIVE',
        draftNote: '',
      },
    },
  ]
}

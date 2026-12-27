// 纯 RSC 兼容领域模型与行业包完整度评分引擎（服务端与客户端共享纯函数，零硬编码色值）。
// 覆盖：
// 1. 36 位 UUID 全量确定性脱敏（WSP / ACT / PRD / AST / CAT / VAR / BAT）；
// 2. 按行业包（lighting / appliance / machinery / electronics / general）动态计算四维整数完整度评分（0..100）与上架阻断清单；
// 3. 批量导入解析（TSV / JSON 行）与逐行预检隔离（QUALIFIED / BELOW_THRESHOLD / FIELD_ANOMALY），确保发布载荷零混入；
// 4. 三语文案（en / zh-CN / zh-TW）快照转换与产品文件关联列表脱敏归一化。

import { parseCsvText } from '@/app/customers/import/preview/import-preview-model'

export type NewSkuRefPrefix = 'WSP' | 'ACT' | 'PRD' | 'AST' | 'CAT' | 'VAR' | 'BAT'
export type TrilingualLocale = 'en' | 'zh-CN' | 'zh-TW'

export const TRILINGUAL_LOCALES: readonly TrilingualLocale[] = ['en', 'zh-CN', 'zh-TW'] as const

export type SourceProofKind = 'NONE' | 'TEST_REPORT' | 'SPEC_SHEET' | 'FACTORY_LEDGER'
export type CompletenessDimensionKey = 'required_specs' | 'source_proof' | 'primary_media' | 'packaging_logistics'

export interface NewSkuWorkspaceContext {
  readonly workspaceRef: string
  readonly accountRef: string
}

const UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const SLUG_VALID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const POSITIVE_INT_RE = /^[1-9][0-9]*$/
const POSITIVE_DECIMAL_RE = /^(?:[1-9][0-9]*(?:\.[0-9]+)?|0\.[0-9]*[1-9][0-9]*)$/
const CARTON_DIM_RE = /^\s*(?:[1-9][0-9]*(?:\.[0-9]+)?)\s*[xX×*]\s*(?:[1-9][0-9]*(?:\.[0-9]+)?)\s*[xX×*]\s*(?:[1-9][0-9]*(?:\.[0-9]+)?)\s*$/

const BASE36_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'

function computeShortDigest(seed: string): string {
  let h1 = 0x811c9dc5
  let h2 = 0x01000193
  for (let i = 0; i < seed.length; i++) {
    const code = seed.charCodeAt(i)
    h1 ^= code
    h1 = Math.imul(h1, 0x01000193)
    h2 ^= code + i * 31
    h2 = Math.imul(h2, 0x85ebca6b)
  }
  let combined = (BigInt(h1 >>> 0) << 32n) | BigInt(h2 >>> 0)
  let out = ''
  for (let i = 0; i < 6; i++) {
    const idx = Number(combined % 36n)
    out += BASE36_ALPHABET[idx] ?? '0'
    combined /= 36n
  }
  return out
}

export function redactUuidRef(raw: string | null | undefined, prefix: NewSkuRefPrefix = 'PRD'): string {
  const normalized = (raw ?? '').trim().toLowerCase()
  if (!normalized) return `${prefix}-000000`
  return `${prefix}-${computeShortDigest(`${prefix}:${normalized}`)}`
}

export function sanitizeDisplayText(text: string | null | undefined): string {
  if (!text) return ''
  return text.replace(UUID_GLOBAL_RE, (matched) => `REF-${computeShortDigest(matched.toLowerCase())}`)
}

export function buildNewSkuWorkspaceContext(input: { rawTenantId: string; rawUserId: string }): NewSkuWorkspaceContext {
  return {
    workspaceRef: redactUuidRef(input.rawTenantId, 'WSP'),
    accountRef: redactUuidRef(input.rawUserId, 'ACT'),
  }
}

export interface IndustrySpecFieldRule {
  readonly key: string
  readonly unit?: string
  readonly highRisk?: boolean
  readonly labelZh: string
  readonly labelEn: string
  readonly placeholderZh: string
  readonly placeholderEn: string
}

export interface IndustryPackCompletenessRule {
  readonly packCode: string
  readonly threshold: number
  readonly labelZh: string
  readonly labelEn: string
  readonly requiredSpecs: readonly IndustrySpecFieldRule[]
}

const BUILTIN_PACK_RULES: readonly IndustryPackCompletenessRule[] = [
  {
    packCode: 'lighting',
    threshold: 80,
    labelZh: '商业与户外灯饰照明',
    labelEn: 'Commercial & Outdoor Lighting',
    requiredSpecs: [
      {
        key: 'wattage',
        unit: 'W',
        labelZh: '额定功率 (W)',
        labelEn: 'Rated Wattage (W)',
        placeholderZh: '例如：200',
        placeholderEn: 'e.g. 200',
      },
      {
        key: 'luminous_flux',
        unit: 'lm',
        labelZh: '整灯光通量 (lm)',
        labelEn: 'Luminous Flux (lm)',
        placeholderZh: '例如：30000',
        placeholderEn: 'e.g. 30000',
      },
      {
        key: 'color_temperature_cct',
        unit: 'K',
        labelZh: '色温范围 (CCT)',
        labelEn: 'Color Temperature (CCT)',
        placeholderZh: '例如：4000K / 5000K',
        placeholderEn: 'e.g. 4000K / 5000K',
      },
      {
        key: 'cri_ra',
        labelZh: '显色指数 (CRI)',
        labelEn: 'Color Rendering Index (CRI)',
        placeholderZh: '例如：ra80',
        placeholderEn: 'e.g. ra80',
      },
    ],
  },
  {
    packCode: 'appliance',
    threshold: 85,
    labelZh: '小家电与个人护理电器',
    labelEn: 'Small Home & Personal Care Appliances',
    requiredSpecs: [
      {
        key: 'rated_voltage_frequency',
        unit: 'V/Hz',
        highRisk: true,
        labelZh: '额定电压与频率',
        labelEn: 'Rated Voltage & Frequency',
        placeholderZh: '例如：220-240V 50/60Hz',
        placeholderEn: 'e.g. 220-240V 50/60Hz',
      },
      {
        key: 'rated_power',
        unit: 'W',
        labelZh: '额定输入功率 (W)',
        labelEn: 'Rated Power (W)',
        placeholderZh: '例如：1200',
        placeholderEn: 'e.g. 1200',
      },
      {
        key: 'plug_type',
        labelZh: '插头制式规格',
        labelEn: 'Plug Type Specification',
        placeholderZh: '例如：EU / UK / US',
        placeholderEn: 'e.g. EU / UK / US',
      },
      {
        key: 'safety_protections',
        highRisk: true,
        labelZh: '安全保护机制',
        labelEn: 'Safety Protections',
        placeholderZh: '例如：过热断电与倾倒保护',
        placeholderEn: 'e.g. Overheat & Tip-over Cut-off',
      },
    ],
  },
  {
    packCode: 'machinery',
    threshold: 80,
    labelZh: '工业机械与自动化设备',
    labelEn: 'Industrial Machinery & Equipment',
    requiredSpecs: [
      {
        key: 'rated_power_kw',
        unit: 'kW',
        labelZh: '主轴/整机功率 (kW)',
        labelEn: 'Main Drive Power (kW)',
        placeholderZh: '例如：15',
        placeholderEn: 'e.g. 15',
      },
      {
        key: 'operating_weight_kg',
        unit: 'kg',
        labelZh: '整机工作重量 (kg)',
        labelEn: 'Operating Weight (kg)',
        placeholderZh: '例如：1450',
        placeholderEn: 'e.g. 1450',
      },
      {
        key: 'processing_capacity',
        labelZh: '标准额定产能',
        labelEn: 'Rated Processing Capacity',
        placeholderZh: '例如：1200 pcs/h',
        placeholderEn: 'e.g. 1200 pcs/h',
      },
      {
        key: 'power_supply',
        highRisk: true,
        labelZh: '工业供电相数与电压',
        labelEn: 'Industrial Power Supply',
        placeholderZh: '例如：380V 3-Phase 50Hz',
        placeholderEn: 'e.g. 380V 3-Phase 50Hz',
      },
    ],
  },
  {
    packCode: 'electronics',
    threshold: 85,
    labelZh: '商用电子与智能硬件',
    labelEn: 'Commercial Electronics & Smart Hardware',
    requiredSpecs: [
      {
        key: 'input_voltage',
        unit: 'V',
        highRisk: true,
        labelZh: '供电输入规格',
        labelEn: 'Input Voltage Rating',
        placeholderZh: '例如：DC 12V / PoE',
        placeholderEn: 'e.g. DC 12V / PoE',
      },
      {
        key: 'wireless_protocol',
        highRisk: true,
        labelZh: '通信与射频协议',
        labelEn: 'Communication Protocol',
        placeholderZh: '例如：RS485 / Modbus TCP',
        placeholderEn: 'e.g. RS485 / Modbus TCP',
      },
      {
        key: 'operating_temp_c',
        unit: 'C',
        labelZh: '工作温湿度范围',
        labelEn: 'Operating Temperature Range',
        placeholderZh: '例如：-20C ~ +60C',
        placeholderEn: 'e.g. -20C to +60C',
      },
      {
        key: 'protection_grade',
        labelZh: '外壳防护等级',
        labelEn: 'Ingress Protection Grade',
        placeholderZh: '例如：IP65',
        placeholderEn: 'e.g. IP65',
      },
    ],
  },
]

const GENERAL_FALLBACK_SPECS: readonly IndustrySpecFieldRule[] = [
  {
    key: 'primary_material',
    labelZh: '主体材质规格',
    labelEn: 'Primary Material',
    placeholderZh: '例如：压铸铝合金 ADC12',
    placeholderEn: 'e.g. Die-cast Aluminum ADC12',
  },
  {
    key: 'product_dimensions',
    unit: 'mm',
    labelZh: '单品外形尺寸 (mm)',
    labelEn: 'Product Dimensions (mm)',
    placeholderZh: '例如：340x340x165',
    placeholderEn: 'e.g. 340x340x165',
  },
  {
    key: 'net_weight_kg',
    unit: 'kg',
    labelZh: '单品净重 (kg)',
    labelEn: 'Net Weight (kg)',
    placeholderZh: '例如：3.8',
    placeholderEn: 'e.g. 3.8',
  },
  {
    key: 'warranty_months',
    unit: 'months',
    labelZh: '标准质保期 (月)',
    labelEn: 'Warranty Period (Months)',
    placeholderZh: '例如：36',
    placeholderEn: 'e.g. 36',
  },
]

export function resolveIndustryPackRule(packCode: string | null | undefined): IndustryPackCompletenessRule {
  const code = (packCode ?? '').trim().toLowerCase() || 'lighting'
  const found = BUILTIN_PACK_RULES.find((rule) => rule.packCode === code)
  if (found) return found
  return {
    packCode: code,
    threshold: 80,
    labelZh: `外贸通用行业包 (${code})`,
    labelEn: `General Export Industry Pack (${code})`,
    requiredSpecs: GENERAL_FALLBACK_SPECS,
  }
}

export function mergeAvailableIndustryPacks(
  remotePacks?: ReadonlyArray<{ code: string; names?: { 'zh-CN'?: string; en?: string } }> | null,
): IndustryPackCompletenessRule[] {
  const map = new Map<string, IndustryPackCompletenessRule>()
  for (const builtin of BUILTIN_PACK_RULES) {
    map.set(builtin.packCode, builtin)
  }
  if (remotePacks) {
    for (const remote of remotePacks) {
      const code = (remote.code ?? '').trim().toLowerCase()
      if (!code) continue
      const existing = map.get(code) ?? resolveIndustryPackRule(code)
      map.set(code, {
        ...existing,
        labelZh: remote.names?.['zh-CN']?.trim() || existing.labelZh,
        labelEn: remote.names?.en?.trim() || existing.labelEn,
      })
    }
  }
  return Array.from(map.values())
}

export interface NewSkuDraftInput {
  readonly packCode: string
  readonly nameZh: string
  readonly sku: string
  readonly modelNo: string
  readonly slug: string
  readonly moq: string
  readonly originCountry: string
  readonly specs: Readonly<Record<string, string>>
  readonly sourceProofKind: SourceProofKind
  readonly sourceEvidenceRef: string
  readonly sourceConfirmed: boolean
  readonly hasPrimaryImage: boolean
  readonly primaryMediaAlt: string
  readonly datasheetAttached: boolean
  readonly cartonDimensionsMm: string
  readonly grossWeightKg: string
  readonly unitsPerCarton: string
}

export function createEmptyNewSkuDraft(packCode = 'lighting'): NewSkuDraftInput {
  const rule = resolveIndustryPackRule(packCode)
  const specs: Record<string, string> = {}
  for (const spec of rule.requiredSpecs) {
    specs[spec.key] = ''
  }
  return {
    packCode: rule.packCode,
    nameZh: '',
    sku: '',
    modelNo: '',
    slug: '',
    moq: '',
    originCountry: '',
    specs,
    sourceProofKind: 'NONE',
    sourceEvidenceRef: '',
    sourceConfirmed: false,
    hasPrimaryImage: false,
    primaryMediaAlt: '',
    datasheetAttached: false,
    cartonDimensionsMm: '',
    grossWeightKg: '',
    unitsPerCarton: '',
  }
}

export interface CompletenessMissingItem {
  readonly id: string
  readonly dimension: CompletenessDimensionKey
  readonly fieldKey: string
  readonly reasonCode:
    | 'missing_name'
    | 'missing_sku'
    | 'invalid_slug'
    | 'invalid_moq'
    | 'missing_origin'
    | 'missing_industry_spec'
    | 'missing_source_kind'
    | 'missing_source_ref'
    | 'unconfirmed_source'
    | 'missing_primary_image'
    | 'missing_media_alt'
    | 'missing_datasheet'
    | 'invalid_carton_dimensions'
    | 'invalid_gross_weight'
    | 'invalid_units_per_carton'
  readonly pointsImpact: number
  readonly hardBlocker: boolean
}

export interface DimensionScoreSummary {
  readonly earned: number
  readonly max: number
  readonly complete: boolean
}

export interface NewSkuCompletenessReport {
  readonly packCode: string
  readonly threshold: number
  readonly score: number
  readonly dimensions: {
    readonly requiredSpecs: DimensionScoreSummary
    readonly sourceProof: DimensionScoreSummary
    readonly primaryMedia: DimensionScoreSummary
    readonly packagingLogistics: DimensionScoreSummary
  }
  readonly missingItems: readonly CompletenessMissingItem[]
  readonly canSaveDraft: boolean
  readonly canPublishActive: boolean
}

export function isValidSlug(slug: string): boolean {
  const trimmed = slug.trim()
  return trimmed.length > 0 && trimmed.length <= 120 && SLUG_VALID_RE.test(trimmed)
}

export function isValidPositiveInt(val: string): boolean {
  return POSITIVE_INT_RE.test(val.trim())
}

export function isValidPositiveDecimal(val: string): boolean {
  return POSITIVE_DECIMAL_RE.test(val.trim())
}

export function isValidCartonDimensions(val: string): boolean {
  return CARTON_DIM_RE.test(val.trim())
}

export function evaluateNewSkuCompleteness(draft: NewSkuDraftInput): NewSkuCompletenessReport {
  const rule = resolveIndustryPackRule(draft.packCode)
  const missingItems: CompletenessMissingItem[] = []

  // 维度 1：必填主数据与行业技术规格（满分 35 分：基础身份 15 分 + 4 项行业必填规格各 5 分）
  let requiredSpecsEarned = 0
  const hasName = draft.nameZh.trim().length > 0
  if (hasName) {
    requiredSpecsEarned += 3
  } else {
    missingItems.push({
      id: 'req-name',
      dimension: 'required_specs',
      fieldKey: 'nameZh',
      reasonCode: 'missing_name',
      pointsImpact: 3,
      hardBlocker: true,
    })
  }

  const hasSku = draft.sku.trim().length > 0
  if (hasSku) {
    requiredSpecsEarned += 3
  } else {
    missingItems.push({
      id: 'req-sku',
      dimension: 'required_specs',
      fieldKey: 'sku',
      reasonCode: 'missing_sku',
      pointsImpact: 3,
      hardBlocker: true,
    })
  }

  const slugOk = isValidSlug(draft.slug)
  if (slugOk) {
    requiredSpecsEarned += 3
  } else {
    missingItems.push({
      id: 'req-slug',
      dimension: 'required_specs',
      fieldKey: 'slug',
      reasonCode: 'invalid_slug',
      pointsImpact: 3,
      hardBlocker: true,
    })
  }

  const moqOk = isValidPositiveInt(draft.moq)
  if (moqOk) {
    requiredSpecsEarned += 3
  } else {
    missingItems.push({
      id: 'req-moq',
      dimension: 'required_specs',
      fieldKey: 'moq',
      reasonCode: 'invalid_moq',
      pointsImpact: 3,
      hardBlocker: false,
    })
  }

  const originOk = draft.originCountry.trim().length > 0
  if (originOk) {
    requiredSpecsEarned += 3
  } else {
    missingItems.push({
      id: 'req-origin',
      dimension: 'required_specs',
      fieldKey: 'originCountry',
      reasonCode: 'missing_origin',
      pointsImpact: 3,
      hardBlocker: false,
    })
  }

  const specPointsEach = rule.requiredSpecs.length > 0 ? Math.floor(20 / rule.requiredSpecs.length) : 0
  let missingSpecCount = 0
  for (const specRule of rule.requiredSpecs) {
    const val = (draft.specs[specRule.key] ?? '').trim()
    if (val.length > 0) {
      requiredSpecsEarned += specPointsEach
    } else {
      missingSpecCount += 1
      missingItems.push({
        id: `req-spec-${specRule.key}`,
        dimension: 'required_specs',
        fieldKey: `spec:${specRule.key}`,
        reasonCode: 'missing_industry_spec',
        pointsImpact: specPointsEach,
        hardBlocker: Boolean(specRule.highRisk),
      })
    }
  }

  // 维度 2：事实来源证明与商户确认（满分 25 分：类型 9 分 + 凭证编号 8 分 + 人工确认 8 分）
  let sourceProofEarned = 0
  if (draft.sourceProofKind !== 'NONE') {
    sourceProofEarned += 9
  } else {
    missingItems.push({
      id: 'src-kind',
      dimension: 'source_proof',
      fieldKey: 'sourceProofKind',
      reasonCode: 'missing_source_kind',
      pointsImpact: 9,
      hardBlocker: true,
    })
  }

  if (draft.sourceEvidenceRef.trim().length > 0) {
    sourceProofEarned += 8
  } else {
    missingItems.push({
      id: 'src-ref',
      dimension: 'source_proof',
      fieldKey: 'sourceEvidenceRef',
      reasonCode: 'missing_source_ref',
      pointsImpact: 8,
      hardBlocker: false,
    })
  }

  if (draft.sourceConfirmed) {
    sourceProofEarned += 8
  } else {
    missingItems.push({
      id: 'src-confirmed',
      dimension: 'source_proof',
      fieldKey: 'sourceConfirmed',
      reasonCode: 'unconfirmed_source',
      pointsImpact: 8,
      hardBlocker: true,
    })
  }

  // 维度 3：主图与工程媒体（满分 20 分：已确认主图 12 分 + 主图 Alt 5 分 + 工程附件 3 分）
  let primaryMediaEarned = 0
  if (draft.hasPrimaryImage) {
    primaryMediaEarned += 12
  } else {
    missingItems.push({
      id: 'media-primary',
      dimension: 'primary_media',
      fieldKey: 'hasPrimaryImage',
      reasonCode: 'missing_primary_image',
      pointsImpact: 12,
      hardBlocker: true,
    })
  }

  if (draft.primaryMediaAlt.trim().length > 0) {
    primaryMediaEarned += 5
  } else {
    missingItems.push({
      id: 'media-alt',
      dimension: 'primary_media',
      fieldKey: 'primaryMediaAlt',
      reasonCode: 'missing_media_alt',
      pointsImpact: 5,
      hardBlocker: false,
    })
  }

  if (draft.datasheetAttached) {
    primaryMediaEarned += 3
  } else {
    missingItems.push({
      id: 'media-datasheet',
      dimension: 'primary_media',
      fieldKey: 'datasheetAttached',
      reasonCode: 'missing_datasheet',
      pointsImpact: 3,
      hardBlocker: false,
    })
  }

  // 维度 4：包装与物流信息（满分 20 分：外箱尺寸 7 分 + 毛重 7 分 + 装箱数 6 分）
  let packagingEarned = 0
  if (isValidCartonDimensions(draft.cartonDimensionsMm)) {
    packagingEarned += 7
  } else {
    missingItems.push({
      id: 'pkg-dim',
      dimension: 'packaging_logistics',
      fieldKey: 'cartonDimensionsMm',
      reasonCode: 'invalid_carton_dimensions',
      pointsImpact: 7,
      hardBlocker: false,
    })
  }

  if (isValidPositiveDecimal(draft.grossWeightKg)) {
    packagingEarned += 7
  } else {
    missingItems.push({
      id: 'pkg-weight',
      dimension: 'packaging_logistics',
      fieldKey: 'grossWeightKg',
      reasonCode: 'invalid_gross_weight',
      pointsImpact: 7,
      hardBlocker: false,
    })
  }

  if (isValidPositiveInt(draft.unitsPerCarton)) {
    packagingEarned += 6
  } else {
    missingItems.push({
      id: 'pkg-units',
      dimension: 'packaging_logistics',
      fieldKey: 'unitsPerCarton',
      reasonCode: 'invalid_units_per_carton',
      pointsImpact: 6,
      hardBlocker: false,
    })
  }

  const score = requiredSpecsEarned + sourceProofEarned + primaryMediaEarned + packagingEarned
  const hasHardBlocker = missingItems.some((item) => item.hardBlocker)
  const canSaveDraft = hasName && slugOk
  const canPublishActive = score >= rule.threshold && !hasHardBlocker && missingSpecCount === 0

  return {
    packCode: rule.packCode,
    threshold: rule.threshold,
    score,
    dimensions: {
      requiredSpecs: { earned: requiredSpecsEarned, max: 35, complete: requiredSpecsEarned === 35 },
      sourceProof: { earned: sourceProofEarned, max: 25, complete: sourceProofEarned === 25 },
      primaryMedia: { earned: primaryMediaEarned, max: 20, complete: primaryMediaEarned >= 17 },
      packagingLogistics: { earned: packagingEarned, max: 20, complete: packagingEarned === 20 },
    },
    missingItems,
    canSaveDraft,
    canPublishActive,
  }
}

export interface BatchSkuCandidateRow extends NewSkuDraftInput {
  readonly rowId: string
  readonly copyTitleEn: string
  readonly copyTitleZhCn: string
  readonly copyTitleZhTw: string
}

export type BatchAnomalyCode =
  | 'missing_sku'
  | 'duplicate_sku'
  | 'sku_exists'
  | 'slug_exists'
  | 'missing_name'
  | 'invalid_slug'
  | 'duplicate_slug'
  | 'invalid_moq'
  | 'invalid_carton_dimensions'
  | 'invalid_gross_weight'
  | 'invalid_units_per_carton'
  | 'missing_copy_title'

export type BatchRowVerdict = 'QUALIFIED' | 'BELOW_THRESHOLD' | 'FIELD_ANOMALY'

export interface BatchPreflightRowResult {
  readonly rowId: string
  readonly rowIndex: number
  readonly candidate: BatchSkuCandidateRow
  readonly verdict: BatchRowVerdict
  readonly anomalies: readonly BatchAnomalyCode[]
  readonly completeness: NewSkuCompletenessReport
  readonly copyLocalesReady: readonly TrilingualLocale[]
}

export interface BatchPublishItemPayload {
  readonly sku: string
  readonly modelNo: string | null
  readonly nameZh: string
  readonly slug: string
  readonly packCode: string
  readonly status: 'ACTIVE'
  readonly score: number
  readonly copyPreview: {
    readonly en: string
    readonly 'zh-CN': string | null
    readonly 'zh-TW': string | null
  }
  /** 该行填写的参数、起订量、原产地与包装：随批量上架写成待确认事实 */
  readonly facts: ReturnType<typeof buildDraftFactInputs>
  /** the reference typed for the row, kept on each of its facts */
  readonly evidenceRef?: string
}

export interface BatchPreflightSummary {
  readonly totalCount: number
  readonly qualifiedCount: number
  readonly heldCount: number
  readonly anomalyCount: number
  readonly belowThresholdCount: number
  readonly rows: readonly BatchPreflightRowResult[]
  readonly qualifiedRows: readonly BatchPreflightRowResult[]
  readonly heldRows: readonly BatchPreflightRowResult[]
  readonly publishPayload: {
    readonly items: readonly BatchPublishItemPayload[]
  }
}

function parseBoolToken(token: string | undefined): boolean {
  const normalized = (token ?? '').trim().toLowerCase()
  return normalized === 'true' || normalized === '1' || normalized === 'yes' || normalized === 'y'
}

function normalizeSourceProofToken(token: string | undefined): SourceProofKind {
  const upper = (token ?? '').trim().toUpperCase()
  if (upper === 'TEST_REPORT' || upper === 'SPEC_SHEET' || upper === 'FACTORY_LEDGER') {
    return upper
  }
  return 'NONE'
}

export function buildStandardBatchTemplateRows(packCode = 'lighting'): BatchSkuCandidateRow[] {
  const rule = resolveIndustryPackRule(packCode)
  const sampleSpecValues =
    rule.packCode === 'appliance'
      ? ['220-240V 50/60Hz', '1350', 'EU / UK / US', 'Overheat & Dry-boil Protection']
      : rule.packCode === 'machinery'
        ? ['18.5', '1620', '1500 pcs/h', '380V 3-Phase 50Hz']
        : rule.packCode === 'electronics'
          ? ['DC 12-24V', 'Modbus TCP / RS485', '-20C ~ +65C', 'IP66']
          : ['200', '30000', '4000K / 5000K', 'ra80']

  const fullSpecs: Record<string, string> = {}
  const emptySpecs: Record<string, string> = {}
  rule.requiredSpecs.forEach((spec, idx) => {
    fullSpecs[spec.key] = sampleSpecValues[idx] ?? 'Standard'
    emptySpecs[spec.key] = ''
  })

  return [
    {
      rowId: 'tpl-row-1',
      packCode: rule.packCode,
      sku: 'HB-200W-PRO',
      modelNo: 'UFO-200-PRO',
      nameZh: '200W High Efficiency Warehouse Luminaire',
      slug: 'warehouse-high-bay-200w-pro',
      moq: '50',
      originCountry: 'CN',
      specs: fullSpecs,
      sourceProofKind: 'TEST_REPORT',
      sourceEvidenceRef: 'TUV-CERT-2026-200',
      sourceConfirmed: true,
      hasPrimaryImage: true,
      primaryMediaAlt: '200W die-cast aluminum high bay luminaire front view',
      datasheetAttached: true,
      cartonDimensionsMm: '400x400x200',
      grossWeightKg: '4.6',
      unitsPerCarton: '1',
      copyTitleEn: '200W Industrial High Bay LED Luminaire',
      copyTitleZhCn: '200W Industrial High Bay LED Luminaire (CN)',
      copyTitleZhTw: '200W Industrial High Bay LED Luminaire (TW)',
    },
    {
      rowId: 'tpl-row-2',
      packCode: rule.packCode,
      sku: 'HB-100W-DRAFT',
      modelNo: 'UFO-100',
      nameZh: '100W Pending Spec Luminaire',
      slug: 'pending-high-bay-100w',
      moq: '100',
      originCountry: 'CN',
      specs: emptySpecs,
      sourceProofKind: 'NONE',
      sourceEvidenceRef: '',
      sourceConfirmed: false,
      hasPrimaryImage: false,
      primaryMediaAlt: '',
      datasheetAttached: false,
      cartonDimensionsMm: '',
      grossWeightKg: '',
      unitsPerCarton: '',
      copyTitleEn: '100W High Bay Draft',
      copyTitleZhCn: '',
      copyTitleZhTw: '',
    },
    {
      rowId: 'tpl-row-3',
      packCode: rule.packCode,
      sku: 'HB-ERR-01',
      modelNo: 'ERR-01',
      nameZh: 'Malformed Export Row',
      slug: 'INVALID SLUG FORMAT!!',
      moq: '-20',
      originCountry: 'CN',
      specs: fullSpecs,
      sourceProofKind: 'TEST_REPORT',
      sourceEvidenceRef: 'TUV-ERR-01',
      sourceConfirmed: true,
      hasPrimaryImage: true,
      primaryMediaAlt: 'Malformed entry check',
      datasheetAttached: false,
      cartonDimensionsMm: 'invalid-box',
      grossWeightKg: '-3.5',
      unitsPerCarton: '0',
      copyTitleEn: 'Malformed Row Title',
      copyTitleZhCn: '',
      copyTitleZhTw: '',
    },
  ]
}

export function formatBatchRowsAsTsv(rows: ReadonlyArray<BatchSkuCandidateRow>): string {
  return rows
    .map((row) => {
      const rule = resolveIndustryPackRule(row.packCode)
      const specPipe = rule.requiredSpecs.map((s) => row.specs[s.key] ?? '').join('|')
      return [
        row.sku,
        row.nameZh,
        row.slug,
        row.packCode,
        row.moq,
        row.originCountry,
        specPipe,
        row.sourceProofKind,
        row.sourceEvidenceRef,
        String(row.sourceConfirmed),
        String(row.hasPrimaryImage),
        row.primaryMediaAlt,
        row.cartonDimensionsMm,
        row.grossWeightKg,
        row.unitsPerCarton,
        row.copyTitleEn,
      ].join('\t')
    })
    .join('\n')
}

/** One comma separated line, read by the contact import's CSV parser; text it rejects is split as typed. */
function splitCsvLine(line: string): readonly string[] {
  const parsed = parseCsvText(`${line}\n${line}`)
  return (parsed.ok ? parsed.rows[0] : undefined) ?? line.split(',')
}

export function parseBatchImportText(rawText: string, defaultPackCode = 'lighting'): BatchSkuCandidateRow[] {
  const lines = rawText
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)

  const rows: BatchSkuCandidateRow[] = []
  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx] ?? ''
    if (line.startsWith('{')) {
      try {
        const parsed = JSON.parse(line) as Partial<BatchSkuCandidateRow>
        const packCode = (parsed.packCode ?? defaultPackCode).trim() || defaultPackCode
        const base = createEmptyNewSkuDraft(packCode)
        rows.push({
          ...base,
          ...parsed,
          packCode,
          rowId: parsed.rowId ?? `import-row-${idx + 1}`,
          specs: { ...base.specs, ...(parsed.specs ?? {}) },
          copyTitleEn: typeof parsed.copyTitleEn === 'string' ? parsed.copyTitleEn : '',
          copyTitleZhCn: typeof parsed.copyTitleZhCn === 'string' ? parsed.copyTitleZhCn : '',
          copyTitleZhTw: typeof parsed.copyTitleZhTw === 'string' ? parsed.copyTitleZhTw : '',
        })
        continue
      } catch {
        // 非合法 JSON 行则按分隔符表格行继续解析
      }
    }

    const cols = line.includes('\t') ? line.split('\t') : splitCsvLine(line)
    // the column names from a spreadsheet are not a product
    if (idx === 0 && /^sku$/i.test((cols[0] ?? '').trim()) && /^(name|名称|产品名称)$/i.test((cols[1] ?? '').trim())) continue
    const packCode = (cols[3] ?? '').trim().toLowerCase() || defaultPackCode
    const rule = resolveIndustryPackRule(packCode)
    const specTokens = (cols[6] ?? '').split('|')
    const specs: Record<string, string> = {}
    rule.requiredSpecs.forEach((spec, specIdx) => {
      specs[spec.key] = (specTokens[specIdx] ?? '').trim()
    })

    rows.push({
      rowId: `import-row-${idx + 1}`,
      sku: (cols[0] ?? '').trim(),
      nameZh: (cols[1] ?? '').trim(),
      modelNo: (cols[0] ?? '').trim(),
      slug: (cols[2] ?? '').trim(),
      packCode: rule.packCode,
      moq: (cols[4] ?? '').trim(),
      originCountry: (cols[5] ?? '').trim(),
      specs,
      sourceProofKind: normalizeSourceProofToken(cols[7]),
      sourceEvidenceRef: (cols[8] ?? '').trim(),
      sourceConfirmed: parseBoolToken(cols[9]),
      hasPrimaryImage: parseBoolToken(cols[10]),
      primaryMediaAlt: (cols[11] ?? '').trim(),
      datasheetAttached: true,
      cartonDimensionsMm: (cols[12] ?? '').trim(),
      grossWeightKg: (cols[13] ?? '').trim(),
      unitsPerCarton: (cols[14] ?? '').trim(),
      copyTitleEn: (cols[15] ?? '').trim(),
      copyTitleZhCn: (cols[16] ?? '').trim(),
      copyTitleZhTw: (cols[17] ?? '').trim(),
    })
  }

  return rows
}

/** SKUs and route slugs the workspace already holds */
export interface ExistingProductKeys {
  readonly skus: ReadonlySet<string>
  readonly slugs: ReadonlySet<string>
}

export function evaluateBatchSkuPreflight(
  rows: ReadonlyArray<BatchSkuCandidateRow>,
  defaultPackCode = 'lighting',
  existing?: ExistingProductKeys,
): BatchPreflightSummary {
  const skuCounts = new Map<string, number>()
  const slugCounts = new Map<string, number>()

  for (const row of rows) {
    const skuKey = row.sku.trim().toUpperCase()
    if (skuKey) skuCounts.set(skuKey, (skuCounts.get(skuKey) ?? 0) + 1)
    const slugKey = row.slug.trim().toLowerCase()
    if (slugKey) slugCounts.set(slugKey, (slugCounts.get(slugKey) ?? 0) + 1)
  }

  const evaluatedRows: BatchPreflightRowResult[] = rows.map((row, index) => {
    const normalizedRow: BatchSkuCandidateRow = {
      ...row,
      packCode: row.packCode.trim() || defaultPackCode,
    }
    const anomalies: BatchAnomalyCode[] = []

    const skuTrimmed = normalizedRow.sku.trim()
    if (!skuTrimmed) {
      anomalies.push('missing_sku')
    } else if ((skuCounts.get(skuTrimmed.toUpperCase()) ?? 0) > 1) {
      anomalies.push('duplicate_sku')
    }
    if (skuTrimmed && existing?.skus.has(skuTrimmed)) anomalies.push('sku_exists')

    if (!normalizedRow.nameZh.trim()) {
      anomalies.push('missing_name')
    }

    const slugTrimmed = normalizedRow.slug.trim()
    if (!isValidSlug(slugTrimmed)) {
      anomalies.push('invalid_slug')
    } else if ((slugCounts.get(slugTrimmed.toLowerCase()) ?? 0) > 1) {
      anomalies.push('duplicate_slug')
    }
    if (existing?.slugs.has(slugTrimmed)) anomalies.push('slug_exists')

    if (normalizedRow.moq.trim().length > 0 && !isValidPositiveInt(normalizedRow.moq)) {
      anomalies.push('invalid_moq')
    }

    if (normalizedRow.cartonDimensionsMm.trim().length > 0 && !isValidCartonDimensions(normalizedRow.cartonDimensionsMm)) {
      anomalies.push('invalid_carton_dimensions')
    }

    if (normalizedRow.grossWeightKg.trim().length > 0 && !isValidPositiveDecimal(normalizedRow.grossWeightKg)) {
      anomalies.push('invalid_gross_weight')
    }

    if (normalizedRow.unitsPerCarton.trim().length > 0 && !isValidPositiveInt(normalizedRow.unitsPerCarton)) {
      anomalies.push('invalid_units_per_carton')
    }

    const completeness = evaluateNewSkuCompleteness(normalizedRow)

    const copyLocalesReady: TrilingualLocale[] = []
    if (normalizedRow.copyTitleEn.trim().length > 0) copyLocalesReady.push('en')
    if (normalizedRow.copyTitleZhCn.trim().length > 0) copyLocalesReady.push('zh-CN')
    if (normalizedRow.copyTitleZhTw.trim().length > 0) copyLocalesReady.push('zh-TW')

    let verdict: BatchRowVerdict
    if (anomalies.length > 0) {
      verdict = 'FIELD_ANOMALY'
    } else if (!completeness.canPublishActive || normalizedRow.copyTitleEn.trim().length === 0) {
      verdict = 'BELOW_THRESHOLD'
    } else {
      verdict = 'QUALIFIED'
    }

    return {
      rowId: normalizedRow.rowId,
      rowIndex: index + 1,
      candidate: normalizedRow,
      verdict,
      anomalies,
      completeness,
      copyLocalesReady,
    }
  })

  const qualifiedRows = evaluatedRows.filter((row) => row.verdict === 'QUALIFIED')
  const heldRows = evaluatedRows.filter((row) => row.verdict !== 'QUALIFIED')
  const anomalyCount = evaluatedRows.filter((row) => row.verdict === 'FIELD_ANOMALY').length
  const belowThresholdCount = evaluatedRows.filter((row) => row.verdict === 'BELOW_THRESHOLD').length

  const publishItems: BatchPublishItemPayload[] = qualifiedRows.map(({ candidate, completeness }) => ({
    sku: candidate.sku.trim(),
    modelNo: candidate.modelNo.trim() || null,
    nameZh: candidate.nameZh.trim(),
    slug: candidate.slug.trim(),
    packCode: completeness.packCode,
    status: 'ACTIVE',
    score: completeness.score,
    copyPreview: {
      en: candidate.copyTitleEn.trim(),
      'zh-CN': candidate.copyTitleZhCn.trim() || null,
      'zh-TW': candidate.copyTitleZhTw.trim() || null,
    },
    facts: buildDraftFactInputs(candidate),
    ...(candidate.sourceEvidenceRef.trim() ? { evidenceRef: candidate.sourceEvidenceRef.trim() } : {}),
  }))

  return {
    totalCount: evaluatedRows.length,
    qualifiedCount: qualifiedRows.length,
    heldCount: heldRows.length,
    anomalyCount,
    belowThresholdCount,
    rows: evaluatedRows,
    qualifiedRows,
    heldRows,
    publishPayload: {
      items: publishItems,
    },
  }
}

export interface ProductLocaleCopyDraft {
  readonly locale: TrilingualLocale
  readonly title: string
  readonly description: string
  readonly sellingPointsText: string
  readonly applicationsText: string
}

export interface ProductLocaleCopyApiSnapshot {
  readonly locale: TrilingualLocale
  readonly title: string
  readonly description: string | null
  readonly sellingPoints: string[]
  readonly applications: string[]
}

function splitNonEmptyLines(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
}

export function toCopyApiSnapshot(draft: ProductLocaleCopyDraft): ProductLocaleCopyApiSnapshot {
  const descTrimmed = draft.description.trim()
  return {
    locale: draft.locale,
    title: draft.title.trim(),
    description: descTrimmed.length > 0 ? descTrimmed : null,
    sellingPoints: splitNonEmptyLines(draft.sellingPointsText),
    applications: splitNonEmptyLines(draft.applicationsText),
  }
}

export function fromCopyApiSnapshot(locale: TrilingualLocale, snap: ProductLocaleCopyApiSnapshot | null | undefined): ProductLocaleCopyDraft {
  if (!snap) {
    return {
      locale,
      title: '',
      description: '',
      sellingPointsText: '',
      applicationsText: '',
    }
  }
  return {
    locale,
    title: snap.title ?? '',
    description: snap.description ?? '',
    sellingPointsText: Array.isArray(snap.sellingPoints) ? snap.sellingPoints.join('\n') : '',
    applicationsText: Array.isArray(snap.applications) ? snap.applications.join('\n') : '',
  }
}

export interface NormalizedProductAssetLink {
  readonly assetRef: string
  readonly variantRef: string | null
  readonly role: string
  readonly sortOrder: number
  readonly confirmed: boolean
}

export function normalizeProductAssetLinks(payload: unknown): {
  readonly items: readonly NormalizedProductAssetLink[]
  readonly hasConfirmedMainAsset: boolean
} {
  if (!payload || typeof payload !== 'object') {
    return { items: [], hasConfirmedMainAsset: false }
  }
  const rawItems = (payload as { items?: unknown }).items
  if (!Array.isArray(rawItems)) {
    return { items: [], hasConfirmedMainAsset: false }
  }

  const items: NormalizedProductAssetLink[] = []
  for (const raw of rawItems) {
    if (!raw || typeof raw !== 'object') continue
    const rec = raw as Record<string, unknown>
    const rawAssetId = typeof rec.assetId === 'string' ? rec.assetId : ''
    if (!rawAssetId) continue
    const rawVariantId = typeof rec.variantId === 'string' && rec.variantId.length > 0 ? rec.variantId : null
    const role = typeof rec.role === 'string' && rec.role.trim().length > 0 ? rec.role.trim().toUpperCase() : 'GALLERY'
    const sortOrder = typeof rec.sortOrder === 'number' && Number.isFinite(rec.sortOrder) ? rec.sortOrder : items.length + 1
    const confirmed = rec.confirmed === true

    items.push({
      assetRef: redactUuidRef(rawAssetId, 'AST'),
      variantRef: rawVariantId ? redactUuidRef(rawVariantId, 'VAR') : null,
      role,
      sortOrder,
      confirmed,
    })
  }

  items.sort((a, b) => a.sortOrder - b.sortOrder)
  const hasConfirmedMainAsset = items.some((item) => item.role === 'MAIN' && item.confirmed)
  return { items, hasConfirmedMainAsset }
}

/** 表单里填了值的参数，按事实账本的写法整理；带单位的纯数字记为数值，其余记为文字 */
export function buildDraftFactInputs(draft: NewSkuDraftInput): readonly {
  readonly attributeKey: string
  readonly value: { t: 'number'; n: number; unit?: string } | { t: 'text'; text: string }
}[] {
  const units = new Map(resolveIndustryPackRule(draft.packCode).requiredSpecs.map((spec) => [spec.key, spec.unit]))
  const entries: readonly (readonly [string, string, string | undefined])[] = [
    ...Object.entries(draft.specs).map(([key, raw]) => [key, raw, units.get(key)] as const),
    ['moq', draft.moq, 'pcs'],
    ['country_of_origin', draft.originCountry, undefined],
    ['carton_dimensions_mm', draft.cartonDimensionsMm, undefined],
    ['gross_weight_kg', draft.grossWeightKg, 'kg'],
    ['units_per_carton', draft.unitsPerCarton, 'pcs'],
  ]
  return entries.flatMap(([attributeKey, raw, unit]) => {
    const text = raw.trim()
    if (!text) return []
    const value = unit && POSITIVE_DECIMAL_RE.test(text) ? { t: 'number' as const, n: Number(text), unit } : { t: 'text' as const, text }
    return [{ attributeKey, value }]
  })
}

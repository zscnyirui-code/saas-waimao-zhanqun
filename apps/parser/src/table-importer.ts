// B1-09：产品表列映射建议、行业标准单位自动换算与多规格同型号分组归并。

import { randomUUID } from 'node:crypto'
import { AppError, type FactValue } from '@platform/core'
import { type AttributeDef, resolveAttributesForCategory } from '@platform/industry-packs'
import { readProductCsv } from './product-csv.ts'
import type { ColumnMappingSuggestion, ExtractedCandidateFact, ProductColumnMappingInput, ProductSheetImportResult, ProductTableImportInput } from './types.ts'

const KNOWN_UNITS: readonly string[] = [
  'lm/W',
  'LEDs/m',
  'kW',
  'W',
  'mW',
  'lm',
  'mm',
  'cm',
  'm',
  'inch',
  'kg',
  'g',
  'mg',
  'lb',
  'pcs',
  'sets',
  'cartons',
  'days',
  'weeks',
  'months',
  'years',
  'hours',
  'K',
  'deg',
  'VAC',
  'VDC',
  'V',
  'kV',
  'Wh',
  'mAh',
  'Ah',
  '°C',
]

const CANONICAL_UNIT_MAP = new Map<string, string>(KNOWN_UNITS.map((u) => [u.toLowerCase(), u]))

const HEADER_ALIASES: Record<string, readonly string[]> = {
  model_number: ['model', 'model number', 'model no', 'model no.', 'sku', 'item no', 'item no.', 'part number', '型号', '产品型号'],
  wattage: ['wattage', 'power', 'rated power', 'rated wattage', '功率', '额定功率'],
  luminous_flux: ['luminous flux', 'flux', 'lumen', 'lumens', '光通量'],
  luminous_efficacy: ['luminous efficacy', 'efficacy', '光效'],
  color_temperature_cct: ['color temperature', 'cct', '色温'],
  cri_ra: ['cri', 'ra', 'color rendering index', '显色指数'],
  beam_angle: ['beam angle', '光束角'],
  input_voltage: ['input voltage', 'voltage', '输入电压', '电压'],
  power_factor: ['power factor', 'pf', '功率因数'],
  ip_rating: ['ip rating', 'ip', 'ingress protection', '防护等级'],
  lifespan_hours: ['lifespan', 'rated lifespan', 'life', '寿命', '额定寿命'],
  moq: ['moq', 'minimum order quantity', 'min order', '最小起订量', '起订量'],
  weight: ['weight', 'net weight', '净重', '重量'],
  dimensions: ['dimensions', 'dimension', 'size', '外形尺寸', '尺寸'],
  material: ['material', 'primary material', '材质', '主体材质'],
  warranty_months: ['warranty', 'warranty period', '质保', '质保期'],
  origin_country: ['origin', 'country of origin', '原产地', '产地'],
  lead_time_days: ['lead time', 'delivery time', '交期', '标准交期'],
  cut_length_mm: ['cut length', 'minimum cut length', '可裁剪长度', '裁剪长度'],
  certifications: ['certifications', 'certification', 'certs', '认证'],
  suction_power_pa: ['suction', 'suction power', 'max suction', 'vacuum suction', '吸力', '最大吸力', '真空吸力'],
}

function canonicalizeUnit(rawUnit: string, attr?: AttributeDef): string {
  const trimmed = rawUnit.trim()
  if (attr?.allowedUnits) {
    const allowedMatch = attr.allowedUnits.find((u) => u.toLowerCase() === trimmed.toLowerCase())
    if (allowedMatch) return allowedMatch
  }
  if (attr?.unit && attr.unit.toLowerCase() === trimmed.toLowerCase()) {
    return attr.unit
  }
  return CANONICAL_UNIT_MAP.get(trimmed.toLowerCase()) ?? trimmed
}

// 容量只在家电包的这两个细分属性上有 L/mL 换算约定，不把单位扩展到其他字段。
function isApplianceVolume(attr: AttributeDef | null | undefined): attr is AttributeDef {
  return (
    attr?.familyCode === 'appliance' &&
    attr.valueType === 'number' &&
    attr.allowedUnits?.includes('L') === true &&
    attr.allowedUnits.includes('mL') &&
    ((attr.key === 'capacity' && attr.unit === 'L') || (attr.key === 'dust_bin_capacity_ml' && attr.unit === 'mL'))
  )
}

// 清洁电器吸力只在家电包 cleaning_appliance 的 suction_power_pa 上识别 Pa / kPa / AW。
function isCleaningApplianceSuction(attr: AttributeDef | null | undefined): attr is AttributeDef {
  return (
    attr?.familyCode === 'appliance' &&
    attr.subcategoryCode === 'cleaning_appliance' &&
    attr.key === 'suction_power_pa' &&
    attr.valueType === 'number' &&
    attr.unit === 'Pa' &&
    attr.allowedUnits?.includes('Pa') === true &&
    attr.allowedUnits.includes('kPa') &&
    attr.allowedUnits.includes('AW')
  )
}

function parseHeaderAndUnit(
  headerName: string,
  resolveAttribute: (baseName: string) => AttributeDef | null | undefined,
): { readonly baseName: string; readonly detectedUnit: string | null } {
  const match = /^(.*?)\s*[（([]\s*([^()[\]（）]+?)\s*[)）\]]\s*$/.exec(headerName.trim())
  if (match?.[1] && match[2]) {
    const candidateUnit = match[2].trim()
    const baseName = match[1].trim()
    const detectedUnit = CANONICAL_UNIT_MAP.get(candidateUnit.toLowerCase())
    if (detectedUnit) return { baseName, detectedUnit }
    if (/^m?l$/i.test(candidateUnit)) {
      const attr = resolveAttribute(baseName)
      if (isApplianceVolume(attr)) return { baseName, detectedUnit: canonicalizeUnit(candidateUnit, attr) }
    }
    if (/^(?:k?pa|aw)$/i.test(candidateUnit)) {
      const attr = resolveAttribute(baseName)
      if (isCleaningApplianceSuction(attr)) return { baseName, detectedUnit: canonicalizeUnit(candidateUnit, attr) }
    }
  }
  return { baseName: headerName.trim(), detectedUnit: null }
}

function normalizeMatchText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[_-]+/g, ' ')
    .replace(/[()（）[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function findMatchingAttribute(baseName: string, attrs: readonly AttributeDef[]): { readonly attr: AttributeDef | null; readonly confidence: number } {
  const norm = normalizeMatchText(baseName)
  if (!norm) return { attr: null, confidence: 0 }

  for (const attr of attrs) {
    const keyNorm = normalizeMatchText(attr.key)
    const enNorm = normalizeMatchText(attr.labels.en)
    const zhNorm = normalizeMatchText(attr.labels['zh-CN'])
    if (norm === keyNorm || norm === enNorm || norm === zhNorm) {
      return { attr, confidence: 0.98 }
    }
  }

  for (const attr of attrs) {
    const aliases = HEADER_ALIASES[attr.key]
    if (aliases?.some((alias) => normalizeMatchText(alias) === norm)) {
      return { attr, confidence: 0.93 }
    }
  }

  for (const attr of attrs) {
    const enNorm = normalizeMatchText(attr.labels.en)
    const zhNorm = normalizeMatchText(attr.labels['zh-CN'])
    if ((norm.length >= 2 && enNorm.includes(norm)) || (norm.length >= 2 && zhNorm.includes(norm))) {
      return { attr, confidence: 0.8 }
    }
  }

  return { attr: null, confidence: 0 }
}

function roundClean(value: number): number {
  return Number(value.toPrecision(12))
}

const UNIT_CONVERSION_FACTORS: ReadonlyMap<string, number> = new Map([
  // 功率 -> W
  ['kW->W', 1000],
  ['W->kW', 0.001],
  ['mW->W', 0.001],
  // 长度 -> mm / m
  ['cm->mm', 10],
  ['m->mm', 1000],
  ['inch->mm', 25.4],
  ['mm->cm', 0.1],
  ['mm->m', 0.001],
  ['cm->m', 0.01],
  // 重量 -> kg
  ['g->kg', 0.001],
  ['kg->g', 1000],
  ['mg->kg', 0.000001],
  ['lb->kg', 0.45359237],
  // 时间
  ['weeks->days', 7],
  ['days->weeks', 1 / 7],
  ['years->months', 12],
  ['months->years', 1 / 12],
  // 电池容量
  ['mAh->Ah', 0.001],
  ['Ah->mAh', 1000],
])

function convertUnitValue(value: number, fromUnit: string | null, attr?: AttributeDef): { readonly n: number; readonly unit?: string } {
  const toUnit = attr?.unit ?? fromUnit
  if (!toUnit) return { n: roundClean(value) }
  if (!fromUnit || fromUnit.toLowerCase() === toUnit.toLowerCase()) {
    return { n: roundClean(value), unit: toUnit }
  }
  if (isApplianceVolume(attr)) {
    if (fromUnit === 'mL' && toUnit === 'L') return { n: roundClean(value / 1000), unit: toUnit }
    if (fromUnit === 'L' && toUnit === 'mL') return { n: roundClean(value * 1000), unit: toUnit }
  }
  if (isCleaningApplianceSuction(attr)) {
    if (fromUnit === 'kPa' && toUnit === 'Pa') return { n: roundClean(value * 1000), unit: 'Pa' }
    if (fromUnit === 'AW') return { n: roundClean(value), unit: 'AW' }
  }
  const factor = UNIT_CONVERSION_FACTORS.get(`${fromUnit}->${toUnit}`)
  if (factor !== undefined) {
    return { n: roundClean(value * factor), unit: toUnit }
  }
  return { n: roundClean(value), unit: fromUnit }
}

function parseNumericCell(raw: string, headerUnit: string | null, attr?: AttributeDef): FactValue {
  const trimmed = raw.trim()
  const match = /^(-?\d+(?:\.\d+)?)\s*([a-zA-Z°/%]+(?:\s*\/\s*[a-zA-Z]+)?)?$/.exec(trimmed)
  if (!match?.[1]) {
    return { t: 'text', text: trimmed }
  }
  const rawNumber = Number.parseFloat(match[1])
  if (!Number.isFinite(rawNumber)) {
    return { t: 'text', text: trimmed }
  }
  const cellUnit = match[2] ? canonicalizeUnit(match[2], attr) : null
  const sourceUnit = cellUnit ?? headerUnit ?? attr?.unit ?? null
  const converted = convertUnitValue(rawNumber, sourceUnit, attr)
  return {
    t: 'number',
    n: converted.n,
    ...(converted.unit ? { unit: converted.unit } : {}),
  }
}

// B1-09：只接受带明确单位的完整交期区间。单元格优先；字典目标单位不是来源单位。
function parseLeadTimeRange(text: string, headerUnit: string | null): FactValue {
  const fallback = { t: 'text', text } as const
  const match = /^(\d+)\s*-\s*(\d+)(?:\s*(days|weeks))?$/i.exec(text)
  if (!match) return fallback

  const unit = match[3]?.toLowerCase() ?? headerUnit
  const factor = unit === 'days' ? 1 : unit === 'weeks' ? UNIT_CONVERSION_FACTORS.get('weeks->days') : undefined
  if (factor === undefined) return fallback
  const min = Number(match[1]) * factor
  const max = Number(match[2]) * factor
  if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) || min > max) return fallback
  return { t: 'range', min, max, unit: 'days' }
}

function parseCellToFactValue(raw: string, headerUnit: string | null, attr?: AttributeDef): FactValue {
  const trimmed = raw.trim()
  if (attr?.key === 'lead_time_days' && attr.valueType === 'range' && attr.unit === 'days') {
    return parseLeadTimeRange(trimmed, headerUnit)
  }
  if (!attr || attr.valueType === 'number') {
    return parseNumericCell(trimmed, headerUnit, attr)
  }
  if (attr.valueType === 'boolean') {
    const lower = trimmed.toLowerCase()
    const affirmative = lower === 'true' || lower === 'yes' || lower === '1' || lower === '是'
    if (attr.layer !== 'GLOBAL' || attr.key !== 'oem_odm_supported') return { t: 'boolean', b: affirmative }
    if (affirmative || trimmed === '支持') return { t: 'boolean', b: true }
    if (lower === 'false' || lower === 'no' || lower === '0' || lower === '否' || lower === '不支持') return { t: 'boolean', b: false }
    // 商户选列不代表已确认定制能力。未决答复保留原文供复核。
    return { t: 'text', text: trimmed }
  }
  if (attr.valueType === 'enum') {
    const lower = trimmed.toLowerCase()
    // 安装方式的中英文标签不一定等于规范码，按商户已映射的当前品类字典解析。
    if (attr.familyCode === 'lighting' && attr.subcategoryCode === 'commercial_lighting' && attr.key === 'mounting_method') {
      const option = attr.enumOptions?.find((item) => item.code === lower || item.labels['zh-CN'] === trimmed || item.labels.en.toLowerCase() === lower)
      if (option) return { t: 'enum', code: option.code }
    }
    return { t: 'enum', code: lower.replace(/[^a-z0-9_-]+/g, '_') }
  }
  if (attr.valueType === 'list') {
    const items = trimmed
      .split(/[,，;；]+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0)
    return items.length > 0 ? { t: 'list', items } : { t: 'text', text: trimmed }
  }
  return { t: 'text', text: trimmed }
}

/** B1-09 按行业包属性字典推荐“表头 → 属性”映射与目标标准单位 */
export function suggestTableColumnMappings(input: ProductColumnMappingInput): readonly ColumnMappingSuggestion[] {
  const attrs = resolveAttributesForCategory(input.registry, input.packCode, input.subcategoryCode)
  const headers = input.csvText === undefined ? input.headers : readProductCsv(input.csvText).headers
  return headers.map((headerName) => {
    const { baseName, detectedUnit } = parseHeaderAndUnit(headerName, (name) => findMatchingAttribute(name, attrs).attr)
    const { attr, confidence } = findMatchingAttribute(baseName, attrs)
    const normalizedDetectedUnit = detectedUnit ? canonicalizeUnit(detectedUnit, attr ?? undefined) : null
    return {
      headerName,
      suggestedAttributeKey: attr?.key ?? null,
      detectedUnit: normalizedDetectedUnit,
      targetStandardUnit: attr?.unit ?? null,
      confidence,
    }
  })
}

function* numberedRows(input: ProductTableImportInput) {
  if (input.csvText !== undefined) {
    const csv = readProductCsv(input.csvText)
    if (![input.modelColumn, ...Object.keys(input.confirmedMapping)].every((column) => csv.headers.includes(column))) {
      throw new AppError('invalid_input', 'A selected column is missing from the product CSV')
    }
    yield* csv.rows()
    return
  }
  for (const [index, row] of input.rows.entries()) yield { line: index + 1, row }
}

/** B1-09 导入商户产品表：统一单位换算、按型号归并多规格行并附加行级出处 */
export function importProductTableRows(input: ProductTableImportInput): ProductSheetImportResult {
  const attrs = resolveAttributesForCategory(input.registry, input.packCode, input.subcategoryCode)
  const attrByKey = new Map<string, AttributeDef>(attrs.map((a) => [a.key, a]))
  const hasFileId = input.fileId.trim().length > 0

  interface MutableModelGroup {
    variantCount: number
    facts: ExtractedCandidateFact[]
  }
  const groups = new Map<string, MutableModelGroup>()
  let discardedWithoutProvenance = 0

  for (const { line, row } of numberedRows(input)) {
    if (!row) continue
    const modelCode = (row[input.modelColumn] ?? '').trim()
    if (!modelCode) continue

    let group = groups.get(modelCode)
    if (!group) {
      group = { variantCount: 0, facts: [] }
      groups.set(modelCode, group)
    }
    group.variantCount += 1

    for (const [columnName, attributeKey] of Object.entries(input.confirmedMapping)) {
      if (columnName === input.modelColumn) continue
      const rawCell = row[columnName]
      if (rawCell === undefined || rawCell.trim().length === 0) continue

      if (!hasFileId) {
        discardedWithoutProvenance += 1
        continue
      }

      const attr = attrByKey.get(attributeKey)
      const { detectedUnit } = parseHeaderAndUnit(columnName, () => attr)
      const headerUnit = detectedUnit ? canonicalizeUnit(detectedUnit, attr) : null
      const value = parseCellToFactValue(rawCell, headerUnit, attr)

      group.facts.push({
        id: randomUUID(),
        tenantId: input.tenantId,
        subjectType: 'PRODUCT',
        subjectRef: modelCode,
        attributeKey,
        value,
        confidence: 0.95,
        provenance: {
          sourceKind: 'UPLOADED_FILE',
          sourceFileId: input.fileId,
          rowOrRegion: `row:${line}:${columnName}`,
        },
      })
    }
  }

  const modelGroups = Array.from(groups.entries()).map(([modelCode, group]) => ({
    modelCode,
    variantCount: group.variantCount,
    facts: group.facts,
  }))

  return {
    modelGroups,
    discardedWithoutProvenance,
  }
}

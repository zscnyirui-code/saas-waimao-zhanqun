// B1-08, B1-13, B1-15：候选事实出处强校验门禁、五类外部来源统一导入管线与删件孤儿事实联动。

import { randomUUID } from 'node:crypto'
import { FACT_SUBJECT_TYPES, type FactSubjectType, type FactValue, parseFactValue } from '@platform/core'
import type { CandidateFactProvenance, ExtractedCandidateFact, ImportSourceKind } from './types.ts'

const VALID_IMPORT_SOURCE_KINDS: ReadonlySet<ImportSourceKind> = new Set([
  'UPLOADED_FILE',
  'LEGACY_WEBSITE',
  'SPREADSHEET_EXPORT',
  'ALIBABA_STORE',
  'AMAZON_STORE',
  'SOCIAL_PROFILE',
])

const COMPANY_ATTRIBUTE_KEYS: ReadonlySet<string> = new Set(['company_size', 'main_markets', 'established_year', 'factory_area', 'employees'])

function hasValidProvenance(provenance: CandidateFactProvenance | undefined): provenance is CandidateFactProvenance {
  if (!provenance || !VALID_IMPORT_SOURCE_KINDS.has(provenance.sourceKind)) {
    return false
  }
  const hasSourceRef =
    (typeof provenance.sourceFileId === 'string' && provenance.sourceFileId.trim().length > 0) ||
    (typeof provenance.sourceUrl === 'string' && provenance.sourceUrl.trim().length > 0)
  if (!hasSourceRef) return false

  const hasLocation =
    (typeof provenance.pageNumber === 'number' && Number.isInteger(provenance.pageNumber) && provenance.pageNumber >= 1) ||
    (typeof provenance.rowOrRegion === 'string' && provenance.rowOrRegion.trim().length > 0)
  return hasLocation
}

/** B1-08 强制过滤候选事实：缺少出处来源或页码/行区域定位的候选一律丢弃 */
export function filterValidCandidateFacts(candidates: readonly Partial<ExtractedCandidateFact>[]): {
  readonly accepted: readonly ExtractedCandidateFact[]
  readonly discardedCount: number
} {
  const accepted: ExtractedCandidateFact[] = []
  let discardedCount = 0

  for (const item of candidates) {
    if (
      typeof item.id !== 'string' ||
      !item.id.trim() ||
      typeof item.tenantId !== 'string' ||
      !item.tenantId.trim() ||
      !item.subjectType ||
      !FACT_SUBJECT_TYPES.includes(item.subjectType) ||
      typeof item.subjectRef !== 'string' ||
      !item.subjectRef.trim() ||
      typeof item.attributeKey !== 'string' ||
      !item.attributeKey.trim() ||
      item.value === undefined ||
      typeof item.confidence !== 'number' ||
      !Number.isFinite(item.confidence) ||
      item.confidence < 0 ||
      item.confidence > 1 ||
      !hasValidProvenance(item.provenance)
    ) {
      discardedCount += 1
      continue
    }

    try {
      const validatedValue = parseFactValue(item.value)
      accepted.push({
        id: item.id,
        tenantId: item.tenantId,
        subjectType: item.subjectType,
        subjectRef: item.subjectRef,
        attributeKey: item.attributeKey,
        value: validatedValue,
        confidence: item.confidence,
        provenance: item.provenance,
      })
    } catch {
      discardedCount += 1
    }
  }

  return { accepted, discardedCount }
}

const EXTERNAL_KEY_TO_ATTRIBUTE: Record<string, string> = {
  model: 'model_number',
  'model number': 'model_number',
  sku: 'model_number',
  wattage: 'wattage',
  power: 'wattage',
  'ip rating': 'ip_rating',
  moq: 'moq',
  'input voltage': 'input_voltage',
  voltage: 'input_voltage',
  'color temperature': 'color_temperature_cct',
  warranty: 'warranty_months',
  'company size': 'company_size',
  'main markets': 'main_markets',
}

function normalizeAttributeKey(rawKey: string): string {
  const lower = rawKey.trim().toLowerCase().replace(/\s+/g, ' ')
  return EXTERNAL_KEY_TO_ATTRIBUTE[lower] ?? lower.replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')
}

function parseExternalValue(attributeKey: string, rawVal: string): FactValue {
  const trimmed = rawVal.trim()
  // B6-01：型号是文本标识，数字前缀与字母后缀都属于型号本身。
  if (attributeKey === 'model_number') return { t: 'text', text: trimmed }
  if (attributeKey === 'ip_rating') {
    return { t: 'enum', code: trimmed.toLowerCase().replace(/[^a-z0-9_-]+/g, '') }
  }
  const numUnitMatch = /^(-?\d+(?:\.\d+)?)\s*([a-zA-Z°/%]+)?$/.exec(trimmed)
  if (numUnitMatch?.[1]) {
    const n = Number.parseFloat(numUnitMatch[1])
    if (Number.isFinite(n)) {
      const unit = numUnitMatch[2]?.trim()
      return unit ? { t: 'number', n, unit } : { t: 'number', n }
    }
  }
  if (attributeKey === 'main_markets' || (trimmed.includes(',') && !trimmed.includes(':'))) {
    const items = trimmed
      .split(/[,，]+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0)
    if (items.length > 1) {
      return { t: 'list', items }
    }
  }
  return { t: 'text', text: trimmed }
}

function extractLinesFromHtmlOrText(rawHtmlOrText: string): readonly string[] {
  const withBreaks = rawHtmlOrText
    .replace(/<\/(?:h[1-6]|p|div|li|tr|section|article|td|th)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')

  return withBreaks
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line.length > 0)
}

const AMBIGUOUS_MODEL_PLACEHOLDER_RE = /^(?:-|—|n\/?a|tbd|none|unknown|all(?:\s+models)?|multiple|various)$/i
const SHARED_SECTION_HEADING_RE =
  /^(?:all\s+models|shared\b.*|common\b.*|general\s+(?:specifications?|parameters?|features?|info(?:rmation)?)|通用(?:参数|规格|特性|说明)|公共(?:参数|规格)|全系列.*)$/i

function isAmbiguousModelValue(rawVal: string): boolean {
  const trimmed = rawVal.trim()
  if (!trimmed) return true
  if (AMBIGUOUS_MODEL_PLACEHOLDER_RE.test(trimmed)) return true
  if (/[,;，、；|&]/.test(trimmed)) return true
  if (/\s+\/\s+/.test(trimmed)) return true
  if (/[0-9][A-Za-z0-9_-]*\/[A-Za-z0-9_-]*[0-9]/.test(trimmed)) return true
  return false
}

/** B1-15 五类外部来源共用导入管线：抽取候选事实并记录 URL/文件名与行位置出处 */
export function importExternalSourceToFacts(input: {
  tenantId: string
  sourceKind: Exclude<ImportSourceKind, 'UPLOADED_FILE'>
  sourceUrlOrName: string
  rawHtmlOrText: string
}): readonly ExtractedCandidateFact[] {
  const lines = extractLinesFromHtmlOrText(input.rawHtmlOrText)
  const unambiguousModels = new Set<string>()
  let hasAmbiguousOrBlankModelLine = false
  let firstHeadingToken: string | null = null

  for (const line of lines) {
    const emptyKv = /^([^:：]{1,80})[:：]\s*$/.exec(line)
    if (emptyKv?.[1]) {
      if (normalizeAttributeKey(emptyKv[1]) === 'model_number') {
        hasAmbiguousOrBlankModelLine = true
      }
      continue
    }
    const kv = /^([^:：]{1,80})[:：]\s*(.+)$/.exec(line)
    if (kv?.[1] && kv[2]) {
      const key = normalizeAttributeKey(kv[1])
      if (key === 'model_number') {
        const val = kv[2].trim()
        if (isAmbiguousModelValue(val)) {
          hasAmbiguousOrBlankModelLine = true
        } else {
          unambiguousModels.add(val)
        }
      }
    } else if (firstHeadingToken === null && !SHARED_SECTION_HEADING_RE.test(line)) {
      const token = line.split(/\s+/)[0]
      if (token && /^[A-Z0-9-]{3,}$/.test(token)) {
        firstHeadingToken = token
      }
    }
  }

  const useSectionedModelScope = unambiguousModels.size >= 2 || (unambiguousModels.size === 1 && hasAmbiguousOrBlankModelLine)
  const singleDocumentSubjectRef =
    unambiguousModels.size === 1
      ? ([...unambiguousModels][0] ?? input.sourceUrlOrName)
      : hasAmbiguousOrBlankModelLine
        ? input.sourceUrlOrName
        : (firstHeadingToken ?? input.sourceUrlOrName)

  let currentSectionModel: string | null = null
  const rawCandidates: Partial<ExtractedCandidateFact>[] = []
  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx] ?? ''
    const emptyKv = /^([^:：]{1,80})[:：]\s*$/.exec(line)
    if (emptyKv?.[1]) {
      if (useSectionedModelScope && normalizeAttributeKey(emptyKv[1]) === 'model_number') {
        currentSectionModel = null
      }
      continue
    }

    const kv = /^([^:：]{1,80})[:：]\s*(.+)$/.exec(line)
    if (!kv?.[1] || !kv[2]) {
      if (useSectionedModelScope && SHARED_SECTION_HEADING_RE.test(line)) {
        currentSectionModel = null
      }
      continue
    }

    const attributeKey = normalizeAttributeKey(kv[1])
    if (!attributeKey) continue

    if (useSectionedModelScope && attributeKey === 'model_number') {
      const modelText = kv[2].trim()
      currentSectionModel = isAmbiguousModelValue(modelText) ? null : modelText
    }

    const value = parseExternalValue(attributeKey, kv[2])
    const subjectType: FactSubjectType = input.sourceKind === 'SOCIAL_PROFILE' || COMPANY_ATTRIBUTE_KEYS.has(attributeKey) ? 'COMPANY' : 'PRODUCT'
    const productSubjectRef = useSectionedModelScope ? (currentSectionModel ?? input.sourceUrlOrName) : singleDocumentSubjectRef
    const subjectRef = subjectType === 'COMPANY' ? input.sourceUrlOrName : productSubjectRef

    rawCandidates.push({
      id: randomUUID(),
      tenantId: input.tenantId,
      subjectType,
      subjectRef,
      attributeKey,
      value,
      confidence: 0.88,
      provenance: {
        sourceKind: input.sourceKind,
        sourceUrl: input.sourceUrlOrName,
        rowOrRegion: `line:${idx + 1}`,
      },
    })
  }

  return filterValidCandidateFacts(rawCandidates).accepted
}

/** B1-13 删除源文件时标记唯一出处的孤儿事实并去重列出受影响页面 */
export function analyzeSourceFileDeletion(input: {
  tenantId: string
  fileId: string
  factSources: ReadonlyMap<string, readonly string[]>
  factPageUsages: ReadonlyMap<string, readonly string[]>
}): {
  readonly orphanedFactIds: readonly string[]
  readonly affectedPageIds: readonly string[]
} {
  const orphanedFactIds: string[] = []
  const affectedPageSet = new Set<string>()

  for (const [factId, sources] of input.factSources.entries()) {
    if (!sources.includes(input.fileId)) continue
    const remaining = sources.filter((srcId) => srcId !== input.fileId)
    if (remaining.length === 0) {
      orphanedFactIds.push(factId)
      const pages = input.factPageUsages.get(factId) ?? []
      for (const pageId of pages) {
        affectedPageSet.add(pageId)
      }
    }
  }

  return {
    orphanedFactIds,
    affectedPageIds: Array.from(affectedPageSet),
  }
}

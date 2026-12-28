// RSC-safe 纯领域模型（服务端与客户端共享、无客户端指令、零硬编码色值）：
// 承载 /onboarding/fact-review 的 API 载荷校验、36 位内部 UUID 脱敏、
// 免费版面解析额度汇总（未接入页数遥测时诚实返回 null 绝不伪造）、
// 候选事实字段值与单位拆分、证据不足（Access/evidence）与缺实拍图（Access/missing）守卫判定及滑动阈值分类。
import { z } from 'zod'
import { factNeedsEvidence } from '@/lib/fact-evidence-rule'

export const FREE_LAYOUT_PARSE_QUOTA_PAGES = 20
export const SWIPE_CONFIRM_THRESHOLD_PX = 72

export type FactSwipePanelPhase = 'loading' | 'ready' | 'error'
export type FactEvidenceStatus = 'verified' | 'insufficient' | 'unattached_standard'
export type FactPhotoStatus = 'present' | 'missing' | 'not_applicable'
export type FactRiskTier = 'HIGH' | 'MEDIUM' | 'LOW'
export type SafeSubjectCategory = 'COMPANY' | 'PRODUCT' | 'BRAND' | 'FACTORY' | 'OTHER'
export type SwipeDecision = 'confirm' | 'skip' | 'none'

const UUID_EXACT_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const HIGH_RISK_CLAIM_KEY_RE = /(?:^|_)(?:cert|certificate|ce|ul|fcc|rohs|iso|fda|patent|origin|country_of_origin|test_report)(?:_|$)/i
const VALUE_WITH_UNIT_RE = /^([+-]?\d[\d,.\s~-]*(?:\s*-\s*\d[\d,.]*)?)\s+([A-Za-z%/\u4e00-\u9fff][A-Za-z0-9%/\u4e00-\u9fff._-]{0,23})$/

export function isValidFactUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_EXACT_RE.test(value)
}

export function redactUuidText(input: string | null | undefined): string {
  if (!input) return ''
  return input.replace(UUID_GLOBAL_RE, 'REF-REDACTED').trim()
}

export function formatFallbackAttributeLabel(attributeKey: string): string {
  const safe = redactUuidText(attributeKey)
  if (!safe) return 'Attribute'
  return safe
    .split('_')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ')
}

export function splitValueAndUnit(rawValueDisplay: string, explicitUnit?: string | null): { readonly valueText: string; readonly unitText: string | null } {
  const safeValue = redactUuidText(rawValueDisplay)
  const safeUnit = redactUuidText(explicitUnit ?? '')

  if (!safeValue) {
    return { valueText: '—', unitText: safeUnit || null }
  }

  if (safeUnit) {
    const suffix = ` ${safeUnit}`
    const stripped = safeValue.endsWith(suffix) ? safeValue.slice(0, -suffix.length).trim() : safeValue
    return {
      valueText: stripped || safeValue,
      unitText: safeUnit,
    }
  }

  const matched = VALUE_WITH_UNIT_RE.exec(safeValue)
  if (matched?.[1] && matched[2]) {
    return {
      valueText: matched[1].trim(),
      unitText: matched[2].trim(),
    }
  }

  return {
    valueText: safeValue,
    unitText: null,
  }
}

export function normalizeRiskTier(rawRiskLevel: string): FactRiskTier {
  const upper = rawRiskLevel.trim().toUpperCase()
  if (upper === 'HIGH') return 'HIGH'
  if (upper === 'LOW') return 'LOW'
  return 'MEDIUM'
}

export function normalizeSubjectCategory(rawSubjectType: string): SafeSubjectCategory {
  const upper = rawSubjectType.trim().toUpperCase()
  if (upper === 'COMPANY' || upper === 'PRODUCT' || upper === 'BRAND' || upper === 'FACTORY') {
    return upper
  }
  return 'OTHER'
}

export function isHighRiskOrCertClaim(riskLevel: string, attributeKey: string): boolean {
  if (normalizeRiskTier(riskLevel) === 'HIGH') return true
  return HIGH_RISK_CLAIM_KEY_RE.test(attributeKey.trim())
}

const rawFactItemSchema = z.object({
  id: z.string().refine(isValidFactUuid),
  subjectType: z.string().min(1),
  subjectId: z.string().nullable(),
  subjectLabel: z.string().nullable(),
  attributeKey: z.string().min(1),
  valueDisplay: z.string(),
  riskLevel: z.string().min(1),
  status: z.string().min(1),
  effectiveStatus: z.enum(['pending', 'confirmed', 'expired', 'rejected', 'superseded']),
  effectiveExpired: z.boolean(),
  validUntil: z.string().nullable(),
  updatedAtIso: z.string(),
  unit: z.string().nullable().optional(),
  confidence: z.number().min(0).max(100).nullable().optional(),
  evidenceStatus: z.enum(['verified', 'attached', 'insufficient', 'missing']).nullable().optional(),
  evidenceSnippet: z.string().nullable().optional(),
  evidenceSourceFile: z.string().nullable().optional(),
  evidencePage: z.number().int().positive().nullable().optional(),
  evidenceRegion: z.string().nullable().optional(),
  photoStatus: z.enum(['present', 'missing', 'not_applicable']).nullable().optional(),
  mainAssetId: z.string().nullable().optional(),
  editableText: z.string().nullable().optional(),
  evidence: z
    .array(z.object({ kind: z.string(), fileName: z.string().nullable(), reference: z.string().nullable(), checkStatus: z.string(), counts: z.boolean() }))
    .optional(),
})

const rawLayoutParseSchema = z
  .object({
    freeQuotaPages: z.number().int().positive().optional(),
    parsedPagesUsed: z.number().int().nonnegative().nullable().optional(),
    documentsCount: z.number().int().nonnegative().nullable().optional(),
    status: z.enum(['connected', 'unconnected', 'empty']).optional(),
  })
  .nullable()
  .optional()

const merchantFactsSwipeSnapshotSchema = z.object({
  utcToday: z.string().min(1),
  counts: z.object({
    pending: z.number().int().nonnegative(),
    confirmed: z.number().int().nonnegative(),
    expired: z.number().int().nonnegative(),
    rejected: z.number().int().nonnegative(),
  }),
  items: z.array(rawFactItemSchema),
  layoutParse: rawLayoutParseSchema,
})

const confirmFactReceiptSchema = z.object({
  fact: rawFactItemSchema,
})

export type RawMerchantFactSwipeItem = z.infer<typeof rawFactItemSchema>
export type RawMerchantFactsSwipeSnapshot = z.infer<typeof merchantFactsSwipeSnapshotSchema>

export function parseMerchantFactsSwipeResponse(raw: unknown): RawMerchantFactsSwipeSnapshot | null {
  const parsed = merchantFactsSwipeSnapshotSchema.safeParse(raw)
  return parsed.success ? parsed.data : null
}

export function parseConfirmFactSwipeResponse(raw: unknown): RawMerchantFactSwipeItem | null {
  const parsed = confirmFactReceiptSchema.safeParse(raw)
  if (!parsed.success) return null
  const { fact } = parsed.data
  if (fact.status !== 'CONFIRMED' && fact.effectiveStatus !== 'confirmed') return null
  return fact
}

export interface FactSwipeCardViewModel {
  readonly factId: string
  readonly displayRef: string
  readonly subjectCategory: SafeSubjectCategory
  readonly subjectLabel: string | null
  readonly attributeKey: string
  readonly fallbackAttributeLabel: string
  readonly valueText: string
  /** null: this draft cannot be edited */
  readonly editableText: string | null
  readonly unitText: string | null
  readonly riskTier: FactRiskTier
  readonly confidencePercent: number | null
  readonly validUntil: string | null
  readonly evidenceStatus: FactEvidenceStatus
  readonly evidenceSnippet: string | null
  readonly evidenceSourceFile: string | null
  readonly evidencePage: number | null
  readonly evidenceRegion: string | null
  readonly isConfirmBlockedByEvidence: boolean
  readonly photoStatus: FactPhotoStatus
}

export interface LayoutParseQuotaSummaryView {
  readonly status: 'connected' | 'unconnected' | 'empty'
  readonly freeQuotaPages: number
  readonly parsedPagesUsed: number | null
  readonly remainingFreePages: number | null
  readonly documentsCount: number | null
}

export interface FactSwipeSummaryCountsView {
  readonly totalExtractedCount: number
  readonly pendingCount: number
  readonly confirmedCount: number
  readonly evidenceBlockedCount: number
  readonly missingPhotoCount: number
}

export interface FactSwipeDeckViewModel {
  readonly layoutParse: LayoutParseQuotaSummaryView
  readonly summary: FactSwipeSummaryCountsView
  readonly pendingCards: readonly FactSwipeCardViewModel[]
}

function normalizeConfidencePercent(raw: number | null | undefined): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return null
  const pct = raw <= 1 ? Math.round(raw * 100) : Math.round(raw)
  return Math.max(0, Math.min(100, pct))
}

function resolveEvidenceStatus(item: RawMerchantFactSwipeItem): FactEvidenceStatus {
  if (item.evidenceStatus === 'insufficient' || item.evidenceStatus === 'missing') {
    return 'insufficient'
  }
  if (item.evidenceStatus === 'verified' || item.evidenceStatus === 'attached') {
    return 'verified'
  }
  // a claim that needs evidence is not covered by the file its value was read from
  if (factNeedsEvidence(item)) return item.evidence?.some((e) => e.counts) ? 'verified' : 'insufficient'
  const hasEvidenceAttachment = Boolean(redactUuidText(item.evidenceSnippet) || redactUuidText(item.evidenceSourceFile))
  if (hasEvidenceAttachment) {
    return 'verified'
  }
  if (isHighRiskOrCertClaim(item.riskLevel, item.attributeKey)) {
    return 'insufficient'
  }
  return 'unattached_standard'
}

function resolvePhotoStatus(item: RawMerchantFactSwipeItem, subjectCategory: SafeSubjectCategory): FactPhotoStatus {
  if (item.photoStatus === 'missing' || item.photoStatus === 'present' || item.photoStatus === 'not_applicable') {
    return item.photoStatus
  }
  if ((subjectCategory === 'PRODUCT' || subjectCategory === 'FACTORY') && item.mainAssetId === null) {
    return 'missing'
  }
  return 'not_applicable'
}

function isPendingCandidate(item: Pick<RawMerchantFactSwipeItem, 'status' | 'effectiveStatus'>): boolean {
  return item.status === 'DRAFT' || item.effectiveStatus === 'pending'
}

export function buildFactSwipeDeckViewModel(snapshot: RawMerchantFactsSwipeSnapshot): FactSwipeDeckViewModel {
  const pendingCards: FactSwipeCardViewModel[] = []
  let confirmedCount = 0
  let evidenceBlockedCount = 0
  let missingPhotoCount = 0

  snapshot.items.forEach((item, idx) => {
    if (item.effectiveStatus === 'confirmed' || (item.status === 'CONFIRMED' && !item.effectiveExpired)) {
      confirmedCount += 1
    }
    if (!isPendingCandidate(item)) return

    const displayRef = `FACT-${String(idx + 1).padStart(2, '0')}`
    const subjectCategory = normalizeSubjectCategory(item.subjectType)
    const riskTier = normalizeRiskTier(item.riskLevel)
    const { valueText, unitText } = splitValueAndUnit(item.valueDisplay, item.unit)
    const evidenceStatus = resolveEvidenceStatus(item)
    const isConfirmBlockedByEvidence = evidenceStatus === 'insufficient'
    const photoStatus = resolvePhotoStatus(item, subjectCategory)

    if (isConfirmBlockedByEvidence) evidenceBlockedCount += 1
    if (photoStatus === 'missing') missingPhotoCount += 1

    const safeSubjectLabel = redactUuidText(item.subjectLabel) || null
    const safeAttrKey = redactUuidText(item.attributeKey) || 'attribute'
    const safeSnippet = redactUuidText(item.evidenceSnippet) || null
    const safeSourceFile = redactUuidText(item.evidenceSourceFile) || null
    const safeRegion = redactUuidText(item.evidenceRegion) || null

    pendingCards.push({
      factId: item.id,
      displayRef,
      subjectCategory,
      subjectLabel: safeSubjectLabel,
      attributeKey: safeAttrKey,
      fallbackAttributeLabel: formatFallbackAttributeLabel(safeAttrKey),
      valueText,
      editableText: item.editableText === undefined ? valueText : item.editableText,
      unitText,
      riskTier,
      confidencePercent: normalizeConfidencePercent(item.confidence),
      validUntil: item.validUntil ? redactUuidText(item.validUntil) : null,
      evidenceStatus,
      evidenceSnippet: safeSnippet,
      evidenceSourceFile: safeSourceFile,
      evidencePage: typeof item.evidencePage === 'number' ? item.evidencePage : null,
      evidenceRegion: safeRegion,
      isConfirmBlockedByEvidence,
      photoStatus,
    })
  })

  const freeQuotaPages = Math.max(1, snapshot.layoutParse?.freeQuotaPages ?? FREE_LAYOUT_PARSE_QUOTA_PAGES)
  const rawParsedPages = snapshot.layoutParse?.parsedPagesUsed
  const hasPageTelemetry = typeof rawParsedPages === 'number' && Number.isFinite(rawParsedPages)
  const parsedPagesUsed = hasPageTelemetry ? Math.max(0, Math.trunc(rawParsedPages)) : null
  const remainingFreePages = parsedPagesUsed !== null ? Math.max(0, freeQuotaPages - parsedPagesUsed) : null
  const documentsCount = typeof snapshot.layoutParse?.documentsCount === 'number' ? Math.max(0, snapshot.layoutParse.documentsCount) : null

  let layoutStatus: LayoutParseQuotaSummaryView['status'] = 'unconnected'
  if (snapshot.layoutParse?.status) {
    layoutStatus = snapshot.layoutParse.status
  } else if (hasPageTelemetry) {
    layoutStatus = parsedPagesUsed === 0 && snapshot.items.length === 0 ? 'empty' : 'connected'
  } else if (snapshot.items.length === 0) {
    layoutStatus = 'empty'
  }

  return {
    layoutParse: {
      status: layoutStatus,
      freeQuotaPages,
      parsedPagesUsed,
      remainingFreePages,
      documentsCount,
    },
    summary: {
      totalExtractedCount: snapshot.items.length,
      pendingCount: pendingCards.length,
      confirmedCount,
      evidenceBlockedCount,
      missingPhotoCount,
    },
    pendingCards,
  }
}

export function applyConfirmedFactToSnapshot(snapshot: RawMerchantFactsSwipeSnapshot, confirmedFact: RawMerchantFactSwipeItem): RawMerchantFactsSwipeSnapshot {
  const nextItems = snapshot.items.map((item) => (item.id === confirmedFact.id ? confirmedFact : item))
  const counts = { pending: 0, confirmed: 0, expired: 0, rejected: 0 }
  for (const item of nextItems) {
    if (item.effectiveStatus === 'pending') counts.pending += 1
    else if (item.effectiveStatus === 'confirmed') counts.confirmed += 1
    else if (item.effectiveStatus === 'expired') counts.expired += 1
    else if (item.effectiveStatus === 'rejected') counts.rejected += 1
  }
  return {
    ...snapshot,
    counts,
    items: nextItems,
  }
}

export function evaluateHorizontalSwipe(input: {
  readonly startX: number
  readonly startY: number
  readonly endX: number
  readonly endY: number
  readonly thresholdPx?: number
}): SwipeDecision {
  const threshold = input.thresholdPx ?? SWIPE_CONFIRM_THRESHOLD_PX
  const deltaX = input.endX - input.startX
  const deltaY = input.endY - input.startY

  if (Math.abs(deltaX) < threshold) return 'none'
  if (Math.abs(deltaX) <= Math.abs(deltaY) * 1.2) return 'none'
  return deltaX >= threshold ? 'confirm' : 'skip'
}

// 事实来源对照与冲突裁决纯函数模型（RSC-safe · 零客户端状态依赖）：
// 1. 按 (subjectType, subjectId, attributeKey) 聚合候选抽取（Source A）与既有基线（Source B）；
// 2. 原产地（country_of_origin / origin_*）、法规认证（cert_* / ul / ce / rohs / fcc / iso 等）与出口合规项强制纳入高风险单证门禁；
// 3. 判定单值唯一属性与多值分域并存（keep-both）资格；
// 4. 彻底清洗所有 36 字符 UUID，确保渲染层零原始 UUID 泄露；
// 5. 严格校验 POST /api/merchant/facts/[factId]/confirm 后的 GET 回读状态一致性。

export interface AdjudicableFactRow {
  id: string
  subjectType: string
  subjectId: string | null
  subjectLabel: string | null
  attributeKey: string
  valueDisplay: string
  riskLevel: string
  status: string
  effectiveStatus: 'pending' | 'confirmed' | 'expired' | 'rejected' | 'superseded'
  effectiveExpired: boolean
  validUntil: string | null
  updatedAtIso: string
  hasVerifiedEvidence?: boolean
  evidenceCount?: number
  evidenceDocumentRef?: string | null
  /** Set by the server ledger read; absent in a local preview. */
  origin?: string
  deferred?: boolean
  sourceFileName?: string | null
  sourcePage?: number | null
  sourceExcerpt?: string | null
}

export interface AdjudicableFactsSnapshot {
  utcToday: string
  counts: {
    pending: number
    confirmed: number
    expired: number
    rejected: number
  }
  items: AdjudicableFactRow[]
}

export type AdjudicationOutcome = 'adopt-a' | 'adopt-b' | 'keep-both' | 'reject' | 'defer'

export type ConfirmableOutcome = 'adopt-a' | 'adopt-b' | 'keep-both'

export type HighRiskCategory = 'origin' | 'certification' | 'compliance' | 'general-high' | 'standard'

export type NormalizedRiskTier = 'HIGH' | 'MEDIUM' | 'LOW'

export interface AdjudicationConflictGroup {
  groupKey: string
  subjectType: string
  subjectLabel: string
  attributeKey: string
  riskLevel: NormalizedRiskTier
  highRiskCategory: HighRiskCategory
  requiresEvidence: boolean
  canKeepBoth: boolean
  hasValueConflict: boolean
  earliestValidUntil: string | null
  latestUpdatedAtIso: string
  sourceA: AdjudicableFactRow | null
  sourceB: AdjudicableFactRow | null
}

const UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const UUID_TEST_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

const ORIGIN_ATTR_RE = /(?:^|[_.-])(?:country_of_origin|origin_country|place_of_origin|origin|coo|made_in|manufacturing_country)(?:$|[_.-])/i
const CERT_ATTR_RE = /(?:^|[_.-])(?:cert|certificate|certification|ul|ce|rohs|fcc|iso|tuv|reach|fda|cb|iecee|etl|csa)(?:$|[_.-])/i
const COMPLIANCE_ATTR_RE = /(?:^|[_.-])(?:export_control|export_compliance|ear|itar|sanction|customs_hs|compliance|dual_use)(?:$|[_.-])/i

const SINGLE_VALUED_ATTRIBUTES = new Set([
  'country_of_origin',
  'origin_country',
  'place_of_origin',
  'primary_origin',
  'manufacturing_country',
  'founded_year',
  'established_year',
  'registered_capital',
  'legal_entity_name',
  'legal_name',
  'tax_id',
  'duns_number',
  'registration_number',
  'headquarters_country',
  'employee_count',
  'factory_area_sqm',
  'moq_default',
  'lead_time_days',
])

export function formatFactReferenceCode(rawId: string): string {
  const cleanHex = rawId.replace(/[^A-Za-z0-9]/g, '').toUpperCase()
  const suffix = cleanHex.slice(-6) || '000000'
  return `FCT-${suffix}`
}

export function scrubUuidText(input: string | null | undefined, fallback = '—'): string {
  if (input == null) return fallback
  const scrubbed = input
    .replace(UUID_GLOBAL_RE, (matched) => {
      const compact = matched.replace(/-/g, '').toUpperCase()
      return `REF-${compact.slice(-6)}`
    })
    .trim()
  return scrubbed.length > 0 ? scrubbed : fallback
}

export function classifyHighRiskCategory(fact: Pick<AdjudicableFactRow, 'attributeKey' | 'riskLevel'>): HighRiskCategory {
  const key = fact.attributeKey.trim().toLowerCase()
  if (ORIGIN_ATTR_RE.test(key)) return 'origin'
  if (CERT_ATTR_RE.test(key)) return 'certification'
  if (COMPLIANCE_ATTR_RE.test(key)) return 'compliance'
  const upperRisk = fact.riskLevel.trim().toUpperCase()
  if (upperRisk === 'HIGH' || upperRisk === 'CRITICAL') return 'general-high'
  return 'standard'
}

export function isHighRiskOriginOrCertFact(fact: Pick<AdjudicableFactRow, 'attributeKey' | 'riskLevel'>): boolean {
  return classifyHighRiskCategory(fact) !== 'standard'
}

export function normalizeRiskTier(fact: Pick<AdjudicableFactRow, 'attributeKey' | 'riskLevel'>): NormalizedRiskTier {
  if (isHighRiskOriginOrCertFact(fact)) return 'HIGH'
  const upper = fact.riskLevel.trim().toUpperCase()
  if (upper === 'HIGH' || upper === 'CRITICAL') return 'HIGH'
  if (upper === 'MEDIUM') return 'MEDIUM'
  return 'LOW'
}

function riskTierRank(tier: NormalizedRiskTier): number {
  if (tier === 'HIGH') return 0
  if (tier === 'MEDIUM') return 1
  return 2
}

export function validateEvidenceReference(evidenceRef: string | null | undefined): boolean {
  if (!evidenceRef) return false
  const trimmed = evidenceRef.trim()
  if (trimmed.length < 4 || trimmed.length > 120) return false
  if (UUID_TEST_RE.test(trimmed)) return false
  return /[A-Za-z0-9]/.test(trimmed)
}

export function isConfirmationBlockedByEvidence(fact: AdjudicableFactRow, providedEvidenceRef?: string | null): boolean {
  if (!isHighRiskOriginOrCertFact(fact)) return false
  if (validateEvidenceReference(providedEvidenceRef)) return false
  if (providedEvidenceRef === undefined && fact.hasVerifiedEvidence === true && validateEvidenceReference(fact.evidenceDocumentRef)) {
    return false
  }
  return true
}

export function canKeepBothScopedEntries(attributeKey: string, sourceA: AdjudicableFactRow | null, sourceB: AdjudicableFactRow | null): boolean {
  if (!sourceA || !sourceB) return false
  // The stored ledger holds one confirmed value per subject and attribute.
  if (sourceA.origin) return false
  const normalizedKey = attributeKey.trim().toLowerCase()
  if (SINGLE_VALUED_ATTRIBUTES.has(normalizedKey)) return false
  if (ORIGIN_ATTR_RE.test(normalizedKey)) return false
  return true
}

function isPendingDraft(row: AdjudicableFactRow): boolean {
  return row.status.trim().toUpperCase() === 'DRAFT' || row.effectiveStatus === 'pending'
}

function isBaselineCandidate(row: AdjudicableFactRow): boolean {
  const upper = row.status.trim().toUpperCase()
  return upper === 'CONFIRMED' || upper === 'EXPIRED' || row.effectiveStatus === 'confirmed' || row.effectiveStatus === 'expired'
}

function buildSafeGroupKey(subjectType: string, subjectId: string | null, attributeKey: string): string {
  const safeSubject = subjectType
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
  const safeScope = subjectId ? formatFactReferenceCode(subjectId).toLowerCase() : 'global'
  const safeAttr = attributeKey
    .trim()
    .toLowerCase()
    .replace(UUID_GLOBAL_RE, 'attr')
    .replace(/[^a-z0-9_]+/g, '-')
  return `grp-${safeSubject}-${safeScope}-${safeAttr}`
}

export function buildAdjudicationConflictGroups(items: readonly AdjudicableFactRow[]): AdjudicationConflictGroup[] {
  const buckets = new Map<string, AdjudicableFactRow[]>()
  for (const row of items) {
    const bucketKey = `${row.subjectType.trim().toUpperCase()}::${(row.subjectId ?? 'GLOBAL').trim().toLowerCase()}::${row.attributeKey.trim().toLowerCase()}`
    const existing = buckets.get(bucketKey)
    if (existing) existing.push(row)
    else buckets.set(bucketKey, [row])
  }

  const groups: AdjudicationConflictGroup[] = []

  for (const groupRows of buckets.values()) {
    const sortedByRecent = [...groupRows].sort((a, b) => b.updatedAtIso.localeCompare(a.updatedAtIso))
    const drafts = sortedByRecent.filter(isPendingDraft)
    const baselines = sortedByRecent.filter((r) => !isPendingDraft(r) && isBaselineCandidate(r))

    let sourceA: AdjudicableFactRow | null = null
    let sourceB: AdjudicableFactRow | null = null

    if (drafts.length > 0) {
      sourceA = drafts[0] ?? null
      sourceB = baselines[0] ?? drafts[1] ?? null
    } else if (baselines.length >= 2) {
      const first = baselines[0]
      const distinctSecond = baselines.find((b) => b.id !== first?.id && b.valueDisplay.trim() !== first?.valueDisplay.trim())
      if (first && distinctSecond) {
        sourceA = first
        sourceB = distinctSecond
      }
    }

    if (!sourceA) continue

    const primary = sourceA
    const catA = classifyHighRiskCategory(primary)
    const catB = sourceB ? classifyHighRiskCategory(sourceB) : 'standard'
    const highRiskCategory: HighRiskCategory = catA !== 'standard' ? catA : catB

    const tierA = normalizeRiskTier(primary)
    const tierB = sourceB ? normalizeRiskTier(sourceB) : 'LOW'
    const riskLevel: NormalizedRiskTier = riskTierRank(tierA) <= riskTierRank(tierB) ? tierA : tierB

    const requiresEvidence = highRiskCategory !== 'standard'
    const canKeepBoth = canKeepBothScopedEntries(primary.attributeKey, sourceA, sourceB)
    const hasValueConflict = Boolean(sourceA && sourceB && sourceA.valueDisplay.trim() !== sourceB.valueDisplay.trim())

    const rawLabel = primary.subjectLabel ?? sourceB?.subjectLabel ?? primary.subjectType
    const subjectLabel = scrubUuidText(rawLabel, primary.subjectType)

    const validCandidates = [sourceA.validUntil, sourceB?.validUntil ?? null].filter((v): v is string => Boolean(v))
    validCandidates.sort((a, b) => a.localeCompare(b))
    const earliestValidUntil = validCandidates[0] ?? null
    const latestUpdatedAtIso = sourceB && sourceB.updatedAtIso.localeCompare(sourceA.updatedAtIso) > 0 ? sourceB.updatedAtIso : sourceA.updatedAtIso

    groups.push({
      groupKey: buildSafeGroupKey(primary.subjectType, primary.subjectId, primary.attributeKey),
      subjectType: primary.subjectType.trim().toUpperCase(),
      subjectLabel,
      attributeKey: scrubUuidText(primary.attributeKey, 'attribute'),
      riskLevel,
      highRiskCategory,
      requiresEvidence,
      canKeepBoth,
      hasValueConflict,
      earliestValidUntil,
      latestUpdatedAtIso,
      sourceA,
      sourceB,
    })
  }

  groups.sort((a, b) => {
    const rDiff = riskTierRank(a.riskLevel) - riskTierRank(b.riskLevel)
    if (rDiff !== 0) return rDiff
    const cDiff = (a.hasValueConflict ? 0 : 1) - (b.hasValueConflict ? 0 : 1)
    if (cDiff !== 0) return cDiff
    if (a.earliestValidUntil && b.earliestValidUntil && a.earliestValidUntil !== b.earliestValidUntil) {
      return a.earliestValidUntil.localeCompare(b.earliestValidUntil)
    }
    if (a.earliestValidUntil && !b.earliestValidUntil) return -1
    if (!a.earliestValidUntil && b.earliestValidUntil) return 1
    return b.latestUpdatedAtIso.localeCompare(a.latestUpdatedAtIso)
  })

  return groups
}

export function verifyConfirmReadback(
  snapshot: AdjudicableFactsSnapshot | null | undefined,
  confirmedFactId: string,
): { consistent: boolean; statusFound: string | null } {
  if (!snapshot || !Array.isArray(snapshot.items)) {
    return { consistent: false, statusFound: null }
  }
  const matched = snapshot.items.find((item) => item.id === confirmedFactId)
  if (!matched) {
    return { consistent: false, statusFound: null }
  }
  const upperStatus = matched.status.trim().toUpperCase()
  const consistent = upperStatus === 'CONFIRMED' || matched.effectiveStatus === 'confirmed'
  return { consistent, statusFound: upperStatus }
}

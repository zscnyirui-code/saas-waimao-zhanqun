import { localTime } from '../../../lib/local-time'
import type zhMessages from './messages.zh-CN.json'

export type InquiryRulesMessages = typeof zhMessages

export const QUARANTINE_INQUIRIES_ENDPOINT = '/api/merchant/inquiries?box=quarantine'
export const INQUIRY_RULES_ENDPOINT = '/api/merchant/inquiry-rules'
export const SUPPRESSIONS_ENDPOINT = '/api/merchant/suppressions'

export const REGION_ROUTE_CODES = ['ALL', 'EU', 'NA', 'MEA', 'SEA', 'LATAM', 'DE', 'US', 'GB', 'JP'] as const
export type RegionRouteCode = (typeof REGION_ROUTE_CODES)[number]

export const CATEGORY_ROUTE_CODES = ['ALL', 'SOLAR_STORAGE', 'INDUSTRIAL_LIGHTING', 'CNC_MACHINERY', 'PACKAGING', 'ELECTRONICS'] as const
export type CategoryRouteCode = (typeof CATEGORY_ROUTE_CODES)[number]

export type QuarantineHitReasonCode = 'HIGH_RISK_SCORE' | 'DISPOSABLE_DOMAIN' | 'HONEYPOT_TRIGGERED' | 'LINK_FLOOD' | 'SUSPICIOUS_CONTENT' | 'MARKED_BY_MEMBER'

export type QuarantineRiskTier = 'HIGH' | 'MEDIUM' | 'LOW' | 'UNKNOWN'
export type AssignmentMode = 'RULES' | 'ROUND_ROBIN' | 'MANUAL'
export type SuppressionReasonCode = 'HARD_BOUNCE' | 'SPAM_COMPLAINT' | 'BUYER_UNSUBSCRIBE' | 'GDPR_ERASURE_TOMBSTONE' | 'MANUAL'
export type ResourceSectionState = 'loading' | 'ready' | 'empty' | 'error' | 'not_connected' | 'forbidden'

export interface NormalizedQuarantineInquiry {
  readonly rawId: string
  readonly safeKey: string
  readonly shortRef: string
  readonly sourceRegion: string
  readonly buyerMaskedSummary: string
  readonly senderDomain: string | null
  readonly hitReasonCode: QuarantineHitReasonCode
  readonly hitReasonDetail: string
  readonly riskScore: number | null
  readonly riskTier: QuarantineRiskTier
  readonly receivedAtIso: string
  readonly receivedAtDisplay: string
}

export interface AssignableMemberItem {
  readonly rawId: string
  readonly safeKey: string
  readonly shortRef: string
  readonly displayName: string
  readonly roleLabel: string
}

export interface NormalizedAssignmentRule {
  readonly rawId: string
  readonly safeKey: string
  readonly shortRef: string
  readonly priority: number
  readonly regionCode: string
  readonly categoryCode: string
  readonly assigneeRawId: string
  readonly assigneeSafeKey: string
  readonly assigneeName: string
  readonly enabled: boolean
}

export interface ParsedInquiryRulesSnapshot {
  readonly assignmentMode: AssignmentMode
  readonly canWrite: boolean
  readonly role: string
  readonly members: readonly AssignableMemberItem[]
  readonly fallbackAssigneeSafeKey: string
  readonly fallbackAssigneeRawId: string | null
  readonly rules: readonly NormalizedAssignmentRule[]
}

export interface NormalizedSuppressionRecord {
  readonly rawId: string
  readonly rawSha256: string
  readonly safeKey: string
  readonly shortRef: string
  readonly maskedIdentifier: string
  readonly fingerprintDisplay: string
  readonly reason: SuppressionReasonCode
  readonly createdAtIso: string
  readonly createdAtDisplay: string
  /** false when the server says a member cannot delete this entry. */
  readonly removable?: boolean
}

const RAW_UUID_SINGLE_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const RAW_UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const PLAINTEXT_EMAIL_GLOBAL_RE = /\b([A-Za-z0-9._%+-]+)@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g
const SHA256_HEX_RE = /^[0-9a-f]{64}$/i

export function buildQuarantineReleaseEndpoint(inquiryId: string): string {
  return `/api/merchant/inquiries/${encodeURIComponent(inquiryId)}/release`
}

export function buildQuarantineSpamEndpoint(inquiryId: string): string {
  return `/api/merchant/inquiries/${encodeURIComponent(inquiryId)}/spam`
}

function fnv1aHex(input: string, seed = 0x811c9dc5): string {
  let hash = seed >>> 0
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

function deterministicHex64(input: string): string {
  const normalized = input.trim().toLowerCase()
  const seeds = [0x811c9dc5, 0x9e3779b9, 0x85ebca6b, 0xc2b2ae35, 0x27d4eb2f, 0x165667b1, 0xd3a2646c, 0xfd7046c5]
  return seeds.map((seed, idx) => fnv1aHex(`${idx}:${normalized}`, seed)).join('')
}

export function containsRawUuid(value: string): boolean {
  return RAW_UUID_SINGLE_RE.test(value)
}

export function toShortEntityRef(rawId: string, prefix: 'QRN' | 'RUL' | 'MBR' | 'SUP' | 'RCP' | 'SCP' | 'REF' = 'REF'): string {
  const clean = rawId.trim() || 'empty'
  const digest = fnv1aHex(`${prefix}:${clean}`).slice(0, 6).toUpperCase()
  return `${prefix}-${digest}`
}

export function redactRawUuids(value: string, prefix = 'REF'): string {
  if (!value) return ''
  const tag = prefix.trim().toUpperCase() || 'REF'
  return value.replace(RAW_UUID_GLOBAL_RE, (matched) => `${tag}-${fnv1aHex(matched.toLowerCase()).slice(0, 6).toUpperCase()}`)
}

export function toDomSafeKey(rawId: string, prefix = 'item'): string {
  const cleanPrefix = prefix.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'item'
  const h1 = fnv1aHex(`${cleanPrefix}:a:${rawId}`)
  const h2 = fnv1aHex(`${cleanPrefix}:b:${rawId}`).slice(0, 4)
  return `${cleanPrefix}-${h1}${h2}`
}

export function buildScopeHashKey(tenantId: string, userId: string, locale: string): string {
  const h1 = fnv1aHex(`tenant:${tenantId}`)
  const h2 = fnv1aHex(`user:${userId}`)
  const safeLocale = locale === 'en' ? 'en' : 'zh-CN'
  return `inq-rules-${h1}-${h2}-${safeLocale}`
}

export function maskEmailForDisplay(email: string): string {
  const trimmed = email.trim()
  const atIndex = trimmed.indexOf('@')
  if (atIndex <= 0 || atIndex === trimmed.length - 1) {
    return redactRawUuids(trimmed, 'PII')
  }
  const localPart = trimmed.slice(0, atIndex)
  const domainPart = trimmed.slice(atIndex + 1).toLowerCase()
  if (localPart.includes('*')) {
    return `${localPart}@${domainPart}`
  }
  const keepCount = localPart.length <= 2 ? 1 : 2
  return `${localPart.slice(0, keepCount)}***@${domainPart}`
}

export function redactPlaintextEmails(text: string): string {
  if (!text) return ''
  return text.replace(PLAINTEXT_EMAIL_GLOBAL_RE, (_full, localPart: string, domainPart: string) => maskEmailForDisplay(`${localPart}@${domainPart}`))
}

function extractDomainFromEmailOrHint(raw: string | null | undefined): string | null {
  if (!raw) return null
  const trimmed = raw.trim().toLowerCase()
  const atIndex = trimmed.lastIndexOf('@')
  if (atIndex < 0 || atIndex === trimmed.length - 1) return null
  const domain = trimmed.slice(atIndex + 1).replace(/[^a-z0-9.-]/g, '')
  return domain.includes('.') ? domain : null
}

function formatUtcTimestamp(rawIso: unknown): { readonly iso: string; readonly display: string } {
  if (typeof rawIso === 'string' && rawIso.trim().length > 0) {
    const parsed = new Date(rawIso.trim())
    if (!Number.isNaN(parsed.getTime())) {
      const iso = parsed.toISOString()
      return {
        iso,
        display: localTime(iso, 'UTC'),
      }
    }
  }
  return {
    iso: '1970-01-01T00:00:00.000Z',
    display: '—',
  }
}

export function classifyHttpFailureStatus(status: number): 'not_connected' | 'forbidden' | 'error' {
  if (status === 404 || status === 501) return 'not_connected'
  if (status === 401 || status === 403) return 'forbidden'
  return 'error'
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

function pickString(record: Record<string, unknown>, keys: readonly string[]): string {
  for (const key of keys) {
    const val = record[key]
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim()
    }
  }
  return ''
}

function isKnownQuarantineHitReason(raw: string): raw is QuarantineHitReasonCode {
  const upper = raw.trim().toUpperCase()
  return (
    upper === 'HIGH_RISK_SCORE' ||
    upper === 'DISPOSABLE_DOMAIN' ||
    upper === 'HONEYPOT_TRIGGERED' ||
    upper === 'LINK_FLOOD' ||
    upper === 'SUSPICIOUS_CONTENT' ||
    upper === 'MARKED_BY_MEMBER'
  )
}

function normalizeHitReasonCode(raw: string): QuarantineHitReasonCode {
  const upper = raw.trim().toUpperCase()
  if (isKnownQuarantineHitReason(upper)) {
    return upper
  }
  return 'HIGH_RISK_SCORE'
}

function parseOptionalRiskScore(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return Math.max(0, Math.min(100, Math.round(raw)))
  }
  if (typeof raw === 'string' && raw.trim().length > 0) {
    const parsed = Number(raw.trim())
    if (Number.isFinite(parsed)) {
      return Math.max(0, Math.min(100, Math.round(parsed)))
    }
  }
  return null
}

function resolveRiskTier(score: number | null): QuarantineRiskTier {
  if (score === null) return 'UNKNOWN'
  if (score >= 80) return 'HIGH'
  if (score >= 50) return 'MEDIUM'
  return 'LOW'
}

const NORMAL_INBOX_STATUSES = new Set(['NEW', 'IN_PROGRESS', 'TRIAGED', 'REPLIED', 'FOLLOW_UP', 'QUOTED', 'WON', 'LOST'])

function isExplicitNonQuarantineItem(rec: Record<string, unknown>): boolean {
  const itemBox = pickString(rec, ['box', 'sourceBox']).toLowerCase()
  if (itemBox && itemBox !== 'quarantine') return true
  if (rec.quarantined === false || rec.isQuarantined === false) return true
  const itemStatus = pickString(rec, ['status']).toUpperCase()
  if (NORMAL_INBOX_STATUSES.has(itemStatus) && itemBox !== 'quarantine' && rec.quarantined !== true && rec.isQuarantined !== true) {
    return true
  }
  return false
}

function hasItemQuarantineProvenance(rec: Record<string, unknown>): boolean {
  if (isExplicitNonQuarantineItem(rec)) return false
  const itemBox = pickString(rec, ['box', 'sourceBox']).toLowerCase()
  if (itemBox === 'quarantine') return true
  if (rec.quarantined === true || rec.isQuarantined === true) return true
  const itemStatus = pickString(rec, ['status']).toUpperCase()
  if (itemStatus === 'QUARANTINED') return true
  const rawReason = pickString(rec, ['hitReasonCode', 'reasonCode', 'quarantineReason']).toUpperCase()
  return isKnownQuarantineHitReason(rawReason)
}

export function normalizeQuarantineInquiry(input: unknown): NormalizedQuarantineInquiry | null {
  const rec = asRecord(input)
  if (!rec) return null
  const rawId = pickString(rec, ['id', 'inquiryId'])
  if (!rawId) return null

  const rawRegion = pickString(rec, ['sourceRegion', 'buyerCountry', 'region', 'country']).toUpperCase()
  const sourceRegion = rawRegion ? redactRawUuids(rawRegion, 'REG') : 'GLOBAL'

  const buyerName = redactPlaintextEmails(redactRawUuids(pickString(rec, ['buyerName', 'contactName']), 'BYR'))
  const buyerCompany = redactPlaintextEmails(redactRawUuids(pickString(rec, ['buyerCompany', 'company']), 'CMP'))
  const rawEmail = pickString(rec, ['buyerEmail', 'email', 'maskedEmail'])
  const maskedEmail = rawEmail ? maskEmailForDisplay(rawEmail) : ''
  const rawSummary = redactPlaintextEmails(redactRawUuids(pickString(rec, ['buyerMaskedSummary', 'summary', 'messagePreview']), 'MSG'))

  const summarySegments = [buyerName, buyerCompany, maskedEmail, rawSummary].filter((seg) => seg.length > 0)
  const buyerMaskedSummary = summarySegments.length > 0 ? summarySegments.join(' · ') : toShortEntityRef(rawId, 'QRN')

  const riskScore = parseOptionalRiskScore(rec.riskScore !== undefined && rec.riskScore !== null ? rec.riskScore : rec.spamScore)
  const hitReasonCode = normalizeHitReasonCode(pickString(rec, ['hitReasonCode', 'reasonCode', 'quarantineReason']))
  const rawReasonDetail = pickString(rec, ['hitReasonDetail', 'reasonDetail', 'hitReason'])
  const hitReasonDetail = redactPlaintextEmails(redactRawUuids(rawReasonDetail, 'TRC'))
  const ts = formatUtcTimestamp(rec.receivedAtIso ?? rec.createdAtIso ?? rec.createdAt)

  return {
    rawId,
    safeKey: toDomSafeKey(rawId, 'qrn'),
    shortRef: toShortEntityRef(rawId, 'QRN'),
    sourceRegion,
    buyerMaskedSummary,
    senderDomain: extractDomainFromEmailOrHint(rawEmail) ?? extractDomainFromEmailOrHint(maskedEmail),
    hitReasonCode,
    hitReasonDetail,
    riskScore,
    riskTier: resolveRiskTier(riskScore),
    receivedAtIso: ts.iso,
    receivedAtDisplay: ts.display,
  }
}

export function parseQuarantineListPayload(
  payload: unknown,
): { readonly ok: true; readonly items: readonly NormalizedQuarantineInquiry[] } | { readonly ok: false; readonly reason?: 'unverified_source' } {
  const rec = asRecord(payload)
  const dataRec = rec ? asRecord(rec.data) : null

  if (rec) {
    const outerBox = pickString(rec, ['box', 'sourceBox', 'scope']).toLowerCase()
    const innerBox = dataRec ? pickString(dataRec, ['box', 'sourceBox', 'scope']).toLowerCase() : ''
    const boxTag = outerBox || innerBox
    if ((boxTag && boxTag !== 'quarantine') || rec.quarantineConfirmed === false || rec.isQuarantine === false || dataRec?.quarantineConfirmed === false) {
      return { ok: false, reason: 'unverified_source' }
    }
  }

  const envelopeConfirmed = Boolean(
    rec &&
      (pickString(rec, ['box', 'sourceBox', 'scope']).toLowerCase() === 'quarantine' ||
        (dataRec && pickString(dataRec, ['box', 'sourceBox', 'scope']).toLowerCase() === 'quarantine') ||
        rec.quarantineConfirmed === true ||
        rec.isQuarantine === true ||
        dataRec?.quarantineConfirmed === true ||
        dataRec?.isQuarantine === true ||
        Array.isArray(rec.quarantineItems) ||
        Array.isArray(dataRec?.quarantineItems)),
  )

  const unwrap = (() => {
    if (Array.isArray(payload)) return payload
    if (!rec) return null
    if (Array.isArray(rec.quarantineItems)) return rec.quarantineItems
    if (Array.isArray(rec.items)) return rec.items
    if (Array.isArray(rec.inquiries)) return rec.inquiries
    if (dataRec) {
      if (Array.isArray(dataRec.quarantineItems)) return dataRec.quarantineItems
      if (Array.isArray(dataRec.items)) return dataRec.items
      if (Array.isArray(dataRec.inquiries)) return dataRec.inquiries
    }
    return null
  })()

  if (!unwrap) return { ok: false }
  if (unwrap.length === 0) return { ok: true, items: [] }

  const items: NormalizedQuarantineInquiry[] = []
  for (const entry of unwrap) {
    const itemRec = asRecord(entry)
    if (!itemRec) continue
    if (isExplicitNonQuarantineItem(itemRec)) {
      return { ok: false, reason: 'unverified_source' }
    }
    if (!envelopeConfirmed && !hasItemQuarantineProvenance(itemRec)) {
      return { ok: false, reason: 'unverified_source' }
    }
    const normalized = normalizeQuarantineInquiry(itemRec)
    if (normalized) items.push(normalized)
  }

  return { ok: true, items }
}

function normalizeAssignmentMode(raw: unknown): AssignmentMode {
  if (raw === 'ROUND_ROBIN' || raw === 'MANUAL' || raw === 'RULES') return raw
  return 'RULES'
}

function normalizeMemberOption(input: unknown): AssignableMemberItem | null {
  const rec = asRecord(input)
  if (!rec) return null
  const rawId = pickString(rec, ['id', 'memberId', 'membershipId', 'userId'])
  if (!rawId) return null
  const rawName = pickString(rec, ['displayName', 'name', 'fullName'])
  const displayName = rawName ? redactPlaintextEmails(redactRawUuids(rawName, 'MBR')) : toShortEntityRef(rawId, 'MBR')
  const rawRole = pickString(rec, ['roleLabel', 'title', 'role'])
  const roleLabel = rawRole ? redactPlaintextEmails(redactRawUuids(rawRole, 'ROL')) : ''

  return {
    rawId,
    safeKey: toDomSafeKey(rawId, 'mbr'),
    shortRef: toShortEntityRef(rawId, 'MBR'),
    displayName,
    roleLabel,
  }
}

function recomputeRulePriorities(rules: readonly NormalizedAssignmentRule[]): readonly NormalizedAssignmentRule[] {
  return rules.map((rule, index) => ({
    ...rule,
    priority: index + 1,
  }))
}

export function parseInquiryRulesPayload(payload: unknown): { readonly ok: true; readonly snapshot: ParsedInquiryRulesSnapshot } | { readonly ok: false } {
  const outer = asRecord(payload)
  if (!outer) return { ok: false }
  const root = asRecord(outer.data) ?? outer

  const rawRules = Array.isArray(root.rules) ? root.rules : null
  if (!rawRules) return { ok: false }

  const rawMembers = Array.isArray(root.members) ? root.members : []
  const membersMap = new Map<string, AssignableMemberItem>()
  for (const m of rawMembers) {
    const normalized = normalizeMemberOption(m)
    if (normalized && !membersMap.has(normalized.rawId)) {
      membersMap.set(normalized.rawId, normalized)
    }
  }

  const parsedEntries: Array<{ readonly orderHint: number; readonly rule: NormalizedAssignmentRule }> = []
  rawRules.forEach((rawRule, idx) => {
    const rec = asRecord(rawRule)
    if (!rec) return
    const rawId = pickString(rec, ['id', 'ruleId']) || `rule-slot-${idx + 1}`
    const assigneeRawId = pickString(rec, ['assigneeId', 'membershipId', 'memberId', 'userId'])
    if (!assigneeRawId) return

    let member = membersMap.get(assigneeRawId)
    if (!member) {
      const fallbackName = pickString(rec, ['assigneeName', 'memberName']) || toShortEntityRef(assigneeRawId, 'MBR')
      member = {
        rawId: assigneeRawId,
        safeKey: toDomSafeKey(assigneeRawId, 'mbr'),
        shortRef: toShortEntityRef(assigneeRawId, 'MBR'),
        displayName: redactPlaintextEmails(redactRawUuids(fallbackName, 'MBR')),
        roleLabel: '',
      }
      membersMap.set(assigneeRawId, member)
    }

    const regionCode = (pickString(rec, ['regionCode', 'matchCountry', 'region']) || 'ALL').toUpperCase()
    const categoryCode = (pickString(rec, ['categoryCode', 'matchCategoryId', 'category']) || 'ALL').toUpperCase()
    const rawPriority = Number(rec.priority ?? rec.position ?? idx + 1)
    const orderHint = Number.isFinite(rawPriority) ? rawPriority : idx + 1

    parsedEntries.push({
      orderHint,
      rule: {
        rawId,
        safeKey: toDomSafeKey(rawId, 'rul'),
        shortRef: toShortEntityRef(rawId, 'RUL'),
        priority: idx + 1,
        regionCode: redactRawUuids(regionCode, 'REG'),
        categoryCode: redactRawUuids(categoryCode, 'CAT'),
        assigneeRawId: member.rawId,
        assigneeSafeKey: member.safeKey,
        assigneeName: member.displayName,
        enabled: rec.enabled !== false,
      },
    })
  })

  parsedEntries.sort((a, b) => a.orderHint - b.orderHint)
  const orderedRules = recomputeRulePriorities(parsedEntries.map((entry) => entry.rule))
  const members = Array.from(membersMap.values())

  const rawFallbackId = pickString(root, ['fallbackAssigneeId', 'defaultAssigneeId'])
  const fallbackMember = rawFallbackId ? membersMap.get(rawFallbackId) : undefined

  const role = pickString(root, ['role', 'memberRole']).toLowerCase() || 'admin'
  const canWrite = !(root.canWrite === false || role === 'viewer')

  return {
    ok: true,
    snapshot: {
      assignmentMode: normalizeAssignmentMode(root.assignmentMode),
      canWrite,
      role,
      members,
      fallbackAssigneeSafeKey: fallbackMember ? fallbackMember.safeKey : '',
      fallbackAssigneeRawId: fallbackMember ? fallbackMember.rawId : rawFallbackId || null,
      rules: orderedRules,
    },
  }
}

export function reorderRulesByIndex(rules: readonly NormalizedAssignmentRule[], fromIndex: number, toIndex: number): readonly NormalizedAssignmentRule[] {
  if (rules.length <= 1 || fromIndex < 0 || toIndex < 0 || fromIndex >= rules.length || toIndex >= rules.length || fromIndex === toIndex) {
    return recomputeRulePriorities(rules)
  }
  const copy = [...rules]
  const [moved] = copy.splice(fromIndex, 1)
  if (!moved) return recomputeRulePriorities(rules)
  copy.splice(toIndex, 0, moved)
  return recomputeRulePriorities(copy)
}

export function moveRulePriority(rules: readonly NormalizedAssignmentRule[], safeKey: string, direction: 'UP' | 'DOWN'): readonly NormalizedAssignmentRule[] {
  const index = rules.findIndex((rule) => rule.safeKey === safeKey)
  if (index < 0) return recomputeRulePriorities(rules)
  const targetIndex = direction === 'UP' ? index - 1 : index + 1
  if (targetIndex < 0 || targetIndex >= rules.length) {
    return recomputeRulePriorities(rules)
  }
  return reorderRulesByIndex(rules, index, targetIndex)
}

export function createDraftAssignmentRule(params: {
  readonly seed: string
  readonly regionCode: string
  readonly categoryCode: string
  readonly member: AssignableMemberItem
  readonly priority: number
}): NormalizedAssignmentRule {
  const rawId = `draft-rule-${fnv1aHex(params.seed)}`
  return {
    rawId,
    safeKey: toDomSafeKey(rawId, 'rul'),
    shortRef: toShortEntityRef(rawId, 'RUL'),
    priority: params.priority,
    regionCode: params.regionCode,
    categoryCode: params.categoryCode,
    assigneeRawId: params.member.rawId,
    assigneeSafeKey: params.member.safeKey,
    assigneeName: params.member.displayName,
    enabled: true,
  }
}

export function validateAssignmentRuleDraft(
  draft: {
    readonly regionCode: string
    readonly categoryCode: string
    readonly assigneeSafeKey: string
    readonly editingSafeKey?: string | null
  },
  existingRules: readonly NormalizedAssignmentRule[],
  members: readonly AssignableMemberItem[],
):
  | {
      readonly ok: true
      readonly regionCode: string
      readonly categoryCode: string
      readonly member: AssignableMemberItem
    }
  | {
      readonly ok: false
      readonly errorCode: 'ASSIGNEE_REQUIRED' | 'INVALID_MEMBER' | 'DUPLICATE_ROUTE_CONDITION'
      readonly field: 'assignee' | 'condition'
    } {
  const cleanAssigneeKey = draft.assigneeSafeKey.trim()
  if (!cleanAssigneeKey) {
    return { ok: false, errorCode: 'ASSIGNEE_REQUIRED', field: 'assignee' }
  }
  const member = members.find((m) => m.safeKey === cleanAssigneeKey)
  if (!member) {
    return { ok: false, errorCode: 'INVALID_MEMBER', field: 'assignee' }
  }

  const normalizedRegion = (draft.regionCode.trim() || 'ALL').toUpperCase()
  const normalizedCategory = (draft.categoryCode.trim() || 'ALL').toUpperCase()

  const duplicate = existingRules.some(
    (rule) =>
      rule.safeKey !== (draft.editingSafeKey ?? null) &&
      rule.regionCode.toUpperCase() === normalizedRegion &&
      rule.categoryCode.toUpperCase() === normalizedCategory,
  )
  if (duplicate) {
    return { ok: false, errorCode: 'DUPLICATE_ROUTE_CONDITION', field: 'condition' }
  }

  return {
    ok: true,
    regionCode: normalizedRegion,
    categoryCode: normalizedCategory,
    member,
  }
}

export function serializeInquiryRulesPutBody(params: {
  readonly assignmentMode: AssignmentMode
  readonly rules: readonly NormalizedAssignmentRule[]
  readonly fallbackAssigneeSafeKey: string
  readonly members: readonly AssignableMemberItem[]
}) {
  const memberBySafeKey = new Map(params.members.map((m) => [m.safeKey, m.rawId]))
  const fallbackAssigneeId = params.fallbackAssigneeSafeKey ? (memberBySafeKey.get(params.fallbackAssigneeSafeKey) ?? null) : null

  return {
    assignmentMode: params.assignmentMode,
    fallbackAssigneeId,
    rules: params.rules.map((rule, index) => {
      const position = index + 1
      return {
        id: rule.rawId,
        priority: position,
        position,
        regionCode: rule.regionCode,
        matchCountry: rule.regionCode === 'ALL' ? null : rule.regionCode,
        categoryCode: rule.categoryCode,
        matchCategoryId: rule.categoryCode === 'ALL' ? null : rule.categoryCode,
        assigneeId: memberBySafeKey.get(rule.assigneeSafeKey) ?? rule.assigneeRawId,
        enabled: rule.enabled,
      }
    }),
  }
}

function normalizeSuppressionReason(raw: string): SuppressionReasonCode {
  const upper = raw.trim().toUpperCase()
  if (upper === 'HARD_BOUNCE' || upper === 'SPAM_COMPLAINT' || upper === 'BUYER_UNSUBSCRIBE' || upper === 'GDPR_ERASURE_TOMBSTONE' || upper === 'MANUAL') {
    return upper
  }
  return 'HARD_BOUNCE'
}

export function normalizeSuppressionRecord(input: unknown): NormalizedSuppressionRecord | null {
  const rec = asRecord(input)
  if (!rec) return null

  const candidateHash = pickString(rec, ['recipientEmailSha256', 'emailSha256', 'sha256', 'fingerprint'])
  const rawEmailOrHint = pickString(rec, ['maskedHint', 'maskedEmail', 'email'])
  const rawCandidateId = pickString(rec, ['id', 'suppressionId'])

  const rawSha256 = SHA256_HEX_RE.test(candidateHash) ? candidateHash.toLowerCase() : deterministicHex64(rawEmailOrHint || rawCandidateId || 'suppression')

  // R-057 零明文防线：若原始 id 意外携带 @ 明文邮箱，则退化为不可逆哈希作为标识，绝不在内存中保留明文邮箱属性
  const rawId = rawCandidateId && !rawCandidateId.includes('@') ? rawCandidateId : rawSha256
  const maskedIdentifier = rawEmailOrHint ? redactRawUuids(redactPlaintextEmails(maskEmailForDisplay(rawEmailOrHint)), 'SUP') : ''
  const fingerprintDisplay = `sha256:${rawSha256.slice(0, 8)}…${rawSha256.slice(-6)}`
  const reason = normalizeSuppressionReason(pickString(rec, ['reason', 'suppressionReason']))
  const ts = formatUtcTimestamp(rec.createdAtIso ?? rec.createdAt ?? rec.recordedAt)

  return {
    ...(rec.removable === false ? { removable: false } : {}),
    rawId,
    rawSha256,
    safeKey: toDomSafeKey(`${rawId}:${rawSha256}`, 'sup'),
    shortRef: toShortEntityRef(rawId, 'SUP'),
    maskedIdentifier,
    fingerprintDisplay,
    reason,
    createdAtIso: ts.iso,
    createdAtDisplay: ts.display,
  }
}

export function parseSuppressionsPayload(
  payload: unknown,
): { readonly ok: true; readonly items: readonly NormalizedSuppressionRecord[] } | { readonly ok: false } {
  const unwrap = (() => {
    if (Array.isArray(payload)) return payload
    const rec = asRecord(payload)
    if (!rec) return null
    if (Array.isArray(rec.items)) return rec.items
    if (Array.isArray(rec.suppressions)) return rec.suppressions
    const dataRec = asRecord(rec.data)
    if (dataRec) {
      if (Array.isArray(dataRec.items)) return dataRec.items
      if (Array.isArray(dataRec.suppressions)) return dataRec.suppressions
    }
    return null
  })()

  if (!unwrap) return { ok: false }
  const items: NormalizedSuppressionRecord[] = []
  for (const entry of unwrap) {
    const normalized = normalizeSuppressionRecord(entry)
    if (normalized) items.push(normalized)
  }
  return { ok: true, items }
}

export function filterSuppressionRecords(items: readonly NormalizedSuppressionRecord[], keyword: string): readonly NormalizedSuppressionRecord[] {
  const q = keyword.trim().toLowerCase()
  if (!q) return items
  return items.filter(
    (item) =>
      item.shortRef.toLowerCase().includes(q) ||
      item.maskedIdentifier.toLowerCase().includes(q) ||
      item.fingerprintDisplay.toLowerCase().includes(q) ||
      item.rawSha256.toLowerCase().includes(q) ||
      item.reason.toLowerCase().includes(q),
  )
}

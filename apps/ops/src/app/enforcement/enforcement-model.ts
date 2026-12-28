// 平台运营台举报分拣与四级合规处置纯领域模型（纯净 RSC 边界，严禁添加 use client）：
// - 入站举报边界脱敏：全量剥离举报人姓名、邮箱、电话、URL 查询令牌与 36 位原始内部 UUID；
// - 举报分拣绑定目标租户（已绑定租户防篡改）与四级渐进合规处置（WARNING / PAGE_TAKEDOWN / SITE_FREEZE / SERVICE_TERMINATION）；
// - policy_code 必选、发给商户的处置说明 >=10 个有效字符硬校验、内部审计原因 4–2000 字强校验；
// - 高危处置（SITE_FREEZE / SERVICE_TERMINATION）强制进入双人复核 / 延时生效闸门（PENDING_DUAL_REVIEW / DELAYED），含发起人自审拦截与 6 位 TOTP 门禁；
// - 举报结案强制同时关联同租户有效已生效 enforcementAction 与原举报队列条目，并在回执中明确告知单次申诉权利与吉隆坡（UTC+8）时间。

import { isRefUuid, toMerchantRef } from '@/app/merchant-ref'
import type zhMessages from './messages.zh-CN.json'

export type EnforcementMessages = typeof zhMessages

export const ENFORCEMENT_SNAPSHOT_ENDPOINT = '/api/ops/enforcement'
export const ENFORCEMENT_TRIAGE_ENDPOINT = '/api/ops/enforcement/triage'
export const ENFORCEMENT_ACTIONS_ENDPOINT = '/api/ops/enforcement/actions'
export const ENFORCEMENT_REVIEWS_ENDPOINT = '/api/ops/enforcement/reviews'
export const ENFORCEMENT_CLOSURES_ENDPOINT = '/api/ops/enforcement/closures'

export const ENFORCEMENT_ACTION_KINDS = ['WARNING', 'PAGE_TAKEDOWN', 'SITE_FREEZE', 'SERVICE_TERMINATION'] as const
export type EnforcementActionKind = (typeof ENFORCEMENT_ACTION_KINDS)[number]

export const ENFORCEMENT_POLICY_CODES = [
  'COUNTERFEIT',
  'PROHIBITED_GOODS',
  'EXPORT_CONTROLLED',
  'FRAUD',
  'COPYRIGHT',
  'TRADEMARK',
  'IMPERSONATION',
  'OTHER',
] as const
export type EnforcementPolicyCode = (typeof ENFORCEMENT_POLICY_CODES)[number]

export const REPORT_SOURCES = ['SITE_FOOTER', 'EMAIL', 'PRE_PUBLISH_SCAN', 'STAFF'] as const
export type ReportSource = (typeof REPORT_SOURCES)[number]

export type OpsViewModeState = 'loading' | 'empty' | 'error' | 'not_connected' | 'forbidden'
export type ReviewGateMode = 'SECOND_PERSON' | 'DELAYED'
export type TenantSiteStatus = 'ONLINE' | 'FROZEN' | 'TERMINATED'
export type ReportQueueStatus = 'NEW' | 'TRIAGED' | 'ACTIONED' | 'CLOSED'
export type PendingReviewStatus = 'PENDING_DUAL_REVIEW' | 'DELAYED'
export type ShortRefPrefix = 'TNT' | 'QUE' | 'RPT' | 'ENF' | 'REV' | 'AUD' | 'CLS' | 'STF'

export type EnforcementValidationErrorCode =
  | 'FORBIDDEN_READONLY_ROLE'
  | 'QUEUE_ITEM_REQUIRED'
  | 'TENANT_REQUIRED'
  | 'REPORT_TENANT_IMMUTABLE'
  | 'ACTION_KIND_INVALID'
  | 'POLICY_CODE_REQUIRED'
  | 'TARGET_PAGE_REQUIRED'
  | 'MERCHANT_NOTICE_TOO_SHORT'
  | 'MERCHANT_NOTICE_TOO_LONG'
  | 'REASON_TOO_SHORT'
  | 'REASON_TOO_LONG'
  | 'RAW_UUID_FORBIDDEN'
  | 'EFFECTIVE_TIME_REQUIRED'
  | 'EFFECTIVE_TIME_MUST_BE_FUTURE'
  | 'SELF_REVIEW_FORBIDDEN'
  | 'INVALID_TOTP_FORMAT'
  | 'TOTP_MISMATCH'
  | 'REVIEW_NOT_FOUND'
  | 'ENFORCEMENT_ACTION_REQUIRED'
  | 'ENFORCEMENT_NOT_ACTIVE'
  | 'CLOSURE_TENANT_MISMATCH'
  | 'REPORT_ALREADY_CLOSED'
  | 'WRITE_REQUEST_FAILED'

export const MIN_MERCHANT_NOTICE_LENGTH = 10
export const MAX_MERCHANT_NOTICE_LENGTH = 5000
export const MIN_OPERATION_REASON_LENGTH = 4
export const MAX_OPERATION_REASON_LENGTH = 2000
export const KUALA_LUMPUR_OFFSET_MS = 8 * 60 * 60 * 1000

// 排除元音字母 A/E/I/O/U，确保生成的 6 位短码既符合 /^[A-Z0-9]{6}$/ 又绝不偶然拼出任何内部画板或模块代号
const SAFE_SHORT_ALPHABET = '23456789CDFGHJKLMNPQRSTVWXYZ'
const RAW_UUID_SINGLE_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i
const RAW_UUID_GLOBAL_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi
const EMAIL_REDACT_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi
const PHONE_REDACT_RE = /(?:\+\d{1,3}[\s.-]?)?(?:\(?\d{2,4}\)?[\s.-]){1,3}\d{3,6}/g
const POSITIVE_INTEGER_RE = /^\d+$/
const SIX_DIGIT_TOTP_RE = /^\d{6}$/

export interface EnforcementTenantItem {
  readonly safeKey: string
  readonly shortRef: string
  readonly tenantName: string
  readonly primaryDomain: string
  readonly siteStatus: TenantSiteStatus
}

export interface ReportQueueItem {
  readonly safeKey: string
  readonly shortRef: string
  readonly reportShortRef: string
  readonly source: ReportSource
  readonly category: EnforcementPolicyCode
  readonly boundTenantSafeKey: string | null
  readonly boundTenantShortRef: string | null
  readonly boundTenantName: string | null
  readonly targetHostPath: string
  readonly targetPagePath: string
  readonly categorySummary: string
  readonly status: ReportQueueStatus
  readonly linkedEnforcementSafeKey: string | null
  readonly linkedEnforcementShortRef: string | null
  readonly receivedAtUtc8: string
}

export interface EnforcementActionRecord {
  readonly safeKey: string
  readonly shortRef: string
  readonly auditRef: string
  readonly tenantSafeKey: string
  readonly tenantShortRef: string
  readonly tenantName: string
  readonly linkedQueueSafeKey: string | null
  readonly linkedQueueShortRef: string | null
  readonly kind: EnforcementActionKind
  readonly policyCode: EnforcementPolicyCode
  readonly targetPagePath: string | null
  readonly merchantNotice: string
  readonly internalReason: string
  readonly status: 'ACTIVE' | 'LIFTED'
  readonly singleAppealEligible: true
  readonly initiatorStaffKey: string
  readonly initiatorLabel: string
  readonly reviewerLabel: string | null
  readonly effectiveAtUtc8: string
}

export interface PendingEnforcementReviewItem {
  readonly reviewId: string
  readonly safeKey: string
  readonly auditRef: string
  readonly proposedEnforcementSafeKey: string
  readonly proposedEnforcementShortRef: string
  readonly tenantSafeKey: string
  readonly tenantShortRef: string
  readonly tenantName: string
  readonly linkedQueueSafeKey: string | null
  readonly linkedQueueShortRef: string | null
  readonly kind: 'SITE_FREEZE' | 'SERVICE_TERMINATION'
  readonly policyCode: EnforcementPolicyCode
  readonly targetPagePath: string | null
  readonly merchantNotice: string
  readonly internalReason: string
  readonly reviewMode: ReviewGateMode
  readonly status: PendingReviewStatus
  readonly scheduledEffectiveAtMs: number | null
  readonly scheduledEffectiveAtUtc8: string | null
  readonly initiatorStaffKey: string
  readonly initiatorLabel: string
  readonly requestedAtUtc8: string
}

export interface EnforcementExecutionReceipt {
  readonly receiptRef: string
  readonly enforcementShortRef: string
  readonly auditRef: string
  readonly tenantShortRef: string
  readonly tenantName: string
  readonly linkedQueueShortRef: string | null
  readonly kind: EnforcementActionKind
  readonly policyCode: EnforcementPolicyCode
  readonly status: 'ACTIVE' | PendingReviewStatus
  readonly singleAppealEligible: true
  readonly reviewerLabel: string | null
  readonly timestampUtc8: string
}

export interface ReportClosureReceipt {
  readonly closureRef: string
  readonly auditRef: string
  readonly queueShortRef: string
  readonly reportShortRef: string
  readonly enforcementShortRef: string
  readonly tenantShortRef: string
  readonly tenantName: string
  readonly kind: EnforcementActionKind
  readonly policyCode: EnforcementPolicyCode
  readonly resolutionNote: string
  readonly singleAppealEligible: true
  readonly closedByLabel: string
  readonly closedAtUtc8: string
}

export interface EnforcementSnapshot {
  readonly canWrite: boolean
  readonly tenants: readonly EnforcementTenantItem[]
  readonly queueItems: readonly ReportQueueItem[]
  readonly activeActions: readonly EnforcementActionRecord[]
  readonly pendingReviews: readonly PendingEnforcementReviewItem[]
}

export interface EnforcementFilterParams {
  readonly category: string
  readonly keyword: string
}

let refSequence = 0

function pad2(num: number): string {
  return String(num).padStart(2, '0')
}

function nextDailyRef(prefix: 'AUD' | 'CLS' | 'REV', nowMs: number): string {
  refSequence = (refSequence + 1) % 10_000
  const shifted = new Date(nowMs + KUALA_LUMPUR_OFFSET_MS)
  const ymd = `${shifted.getUTCFullYear()}${pad2(shifted.getUTCMonth() + 1)}${pad2(shifted.getUTCDate())}`
  return `${prefix}-${ymd}-${String(refSequence).padStart(4, '0')}`
}

function hashToSafeCode(input: string, length = 6): string {
  let h1 = 0x811c9dc5
  let h2 = 0x01000193
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i)
    h1 ^= code
    h1 = Math.imul(h1, 0x01000193)
    h2 ^= code + i * 17
    h2 = Math.imul(h2, 0x85ebca6b)
  }
  const base = SAFE_SHORT_ALPHABET.length
  let out = ''
  let v1 = h1 >>> 0
  let v2 = h2 >>> 0
  for (let i = 0; i < length; i += 1) {
    const mixed = i % 2 === 0 ? v1 : v2
    out += SAFE_SHORT_ALPHABET[mixed % base]
    if (i % 2 === 0) {
      v1 = Math.floor(v1 / base) ^ (v2 & 0xff)
    } else {
      v2 = Math.floor(v2 / base) ^ (v1 & 0xff)
    }
  }
  return out
}

export function containsRawUuid(value: string): boolean {
  return RAW_UUID_SINGLE_RE.test(value)
}

export function toShortEntityRef(rawId: string, prefix: ShortRefPrefix = 'ENF'): string {
  const normalized = rawId.trim()
  if (prefix === 'TNT' && isRefUuid(normalized)) return toMerchantRef(normalized, 'TNT')
  if (!normalized) return `${prefix}-222222`
  return `${prefix}-${hashToSafeCode(normalized, 6)}`
}

export function toDomSafeKey(rawId: string, prefix = 'enf'): string {
  const normalized = rawId.trim()
  if (!normalized) return `${prefix}-222222`
  return `${prefix}-${hashToSafeCode(normalized, 8).toLowerCase()}`
}

export function toStaffIdentityKey(rawStaffId: string): string {
  const normalized = rawStaffId.trim()
  if (!normalized) return 'stf-unknown'
  return `stf-${hashToSafeCode(normalized, 12).toLowerCase()}`
}

export function scrubRawUuids(value: string, prefix: ShortRefPrefix = 'ENF'): string {
  return value.replace(RAW_UUID_GLOBAL_RE, (matched) => toShortEntityRef(matched, prefix))
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function redactReporterSensitiveText(value: string, explicitSecrets: readonly string[] = []): string {
  let cleaned = scrubRawUuids(value, 'RPT')
  for (const secret of explicitSecrets) {
    const trimmed = secret.trim()
    if (trimmed.length >= 2) {
      cleaned = cleaned.replace(new RegExp(escapeRegExp(trimmed), 'gi'), '[REDACTED]')
    }
  }
  cleaned = cleaned.replace(EMAIL_REDACT_RE, '[REDACTED]')
  cleaned = cleaned.replace(PHONE_REDACT_RE, '[REDACTED]')
  return cleaned.replace(/\s+/g, ' ').trim()
}

export function sanitizeTargetUrlToHostPath(rawUrl: string): { hostPath: string; pagePath: string } {
  const trimmed = rawUrl.trim()
  if (!trimmed) return { hostPath: '—', pagePath: '/' }
  try {
    const parsed = new URL(trimmed)
    const safeHost = scrubRawUuids(parsed.host, 'TNT')
    const safePath = scrubRawUuids(parsed.pathname || '/', 'RPT')
    return {
      hostPath: `${safeHost}${safePath}`,
      pagePath: safePath.startsWith('/') ? safePath : `/${safePath}`,
    }
  } catch {
    const withoutQuery = trimmed.split('?')[0]?.split('#')[0] ?? '/'
    const withoutAuth = withoutQuery.replace(/^https?:\/\/[^/]*@/i, '')
    const scrubbed = scrubRawUuids(withoutAuth.replace(/^https?:\/\//i, ''), 'RPT')
    const slashIdx = scrubbed.indexOf('/')
    const pagePath = slashIdx >= 0 ? scrubbed.slice(slashIdx) : '/'
    return {
      hostPath: scrubbed || '—',
      pagePath: pagePath || '/',
    }
  }
}

export function formatMalaysiaDateTime(isoOrMs: string | number): string {
  const ms = typeof isoOrMs === 'number' ? isoOrMs : Date.parse(isoOrMs)
  if (!Number.isFinite(ms)) return '—'
  const shifted = new Date(ms + KUALA_LUMPUR_OFFSET_MS)
  const datePart = `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())}`
  const timePart = `${pad2(shifted.getUTCHours())}:${pad2(shifted.getUTCMinutes())}:${pad2(shifted.getUTCSeconds())}`
  return `${datePart} ${timePart} UTC+8`
}

const READONLY_ROLES = new Set<string>(['OPS_READONLY', 'REVIEWER', 'OPS_SUPPORT', 'SUPPORT', 'VIEWER'])

export function canRoleMutateEnforcement(role: string): boolean {
  const normalized = role.trim().toUpperCase()
  if (!normalized) return false
  return !READONLY_ROLES.has(normalized)
}

export function isValidEnforcementKind(value: string): value is EnforcementActionKind {
  return (ENFORCEMENT_ACTION_KINDS as readonly string[]).includes(value)
}

export function isValidPolicyCode(value: string): value is EnforcementPolicyCode {
  return (ENFORCEMENT_POLICY_CODES as readonly string[]).includes(value)
}

export function isHighRiskEnforcementKind(kind: EnforcementActionKind): kind is 'SITE_FREEZE' | 'SERVICE_TERMINATION' {
  return kind === 'SITE_FREEZE' || kind === 'SERVICE_TERMINATION'
}

export function classifyHttpFailureStatus(status: number): 'not_connected' | 'forbidden' | 'error' {
  if (status === 404 || status === 501) return 'not_connected'
  if (status === 403) return 'forbidden'
  return 'error'
}

export function parseExplicitEnforcementViewState(raw?: string | string[]): OpsViewModeState | null {
  const val = Array.isArray(raw) ? raw[0] : raw
  if (val === 'loading' || val === 'empty' || val === 'error' || val === 'not_connected' || val === 'forbidden') {
    return val
  }
  return null
}

export function buildSnapshotUrlWithFilters(filters: EnforcementFilterParams): string {
  const params = new URLSearchParams()
  const cat = filters.category.trim()
  const kw = filters.keyword.trim()
  if (cat && cat !== 'ALL') params.set('category', cat)
  if (kw) params.set('keyword', kw)
  const qs = params.toString()
  return qs ? `${ENFORCEMENT_SNAPSHOT_ENDPOINT}?${qs}` : ENFORCEMENT_SNAPSHOT_ENDPOINT
}

export function isEnforcementSnapshotEmpty(snapshot: EnforcementSnapshot): boolean {
  return snapshot.tenants.length === 0 && snapshot.queueItems.length === 0 && snapshot.activeActions.length === 0 && snapshot.pendingReviews.length === 0
}

function isRecord(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val)
}

function parseSiteStatus(raw: unknown): TenantSiteStatus {
  if (raw === 'FROZEN' || raw === 'TERMINATED') return raw
  return 'ONLINE'
}

function parseReportSource(raw: unknown): ReportSource {
  if (typeof raw === 'string' && (REPORT_SOURCES as readonly string[]).includes(raw)) {
    return raw as ReportSource
  }
  return 'SITE_FOOTER'
}

function parseQueueStatus(raw: unknown, hasBoundTenant: boolean): ReportQueueStatus {
  if (raw === 'CLOSED' || raw === 'ACTIONED' || raw === 'TRIAGED' || raw === 'NEW') {
    if (raw === 'NEW' && hasBoundTenant) return 'TRIAGED'
    return raw
  }
  return hasBoundTenant ? 'TRIAGED' : 'NEW'
}

export function parseEnforcementSnapshotPayload(
  payload: unknown,
  options?: { readonly currentRole?: string },
): { readonly ok: true; readonly snapshot: EnforcementSnapshot } | { readonly ok: false } {
  if (!isRecord(payload)) return { ok: false }
  const rawTenants = payload.tenants
  const rawQueue = payload.queueItems
  const rawActions = payload.activeActions
  const rawPending = payload.pendingReviews

  if (!Array.isArray(rawTenants) || !Array.isArray(rawQueue) || !Array.isArray(rawActions)) {
    return { ok: false }
  }

  const tenantByRawId = new Map<string, EnforcementTenantItem>()
  const tenants: EnforcementTenantItem[] = []

  for (const item of rawTenants) {
    if (!isRecord(item) || typeof item.tenantId !== 'string' || typeof item.tenantName !== 'string') {
      return { ok: false }
    }
    const rawId = item.tenantId.trim()
    const tenant: EnforcementTenantItem = {
      safeKey: toDomSafeKey(rawId, 'tnt'),
      shortRef: toShortEntityRef(rawId, 'TNT'),
      tenantName: scrubRawUuids(item.tenantName.trim(), 'TNT'),
      primaryDomain: typeof item.primaryDomain === 'string' ? scrubRawUuids(item.primaryDomain.trim(), 'TNT') : '—',
      siteStatus: parseSiteStatus(item.siteStatus),
    }
    tenantByRawId.set(rawId, tenant)
    tenants.push(tenant)
  }

  const queueByRawId = new Map<string, { safeKey: string; shortRef: string }>()
  const queueItems: ReportQueueItem[] = []

  for (const item of rawQueue) {
    if (!isRecord(item) || typeof item.queueItemId !== 'string') {
      return { ok: false }
    }
    const rawQueueId = item.queueItemId.trim()
    const rawReportId = typeof item.reportId === 'string' && item.reportId.trim() ? item.reportId.trim() : rawQueueId
    const safeKey = toDomSafeKey(rawQueueId, 'que')
    const shortRef = toShortEntityRef(rawQueueId, 'QUE')
    queueByRawId.set(rawQueueId, { safeKey, shortRef })

    const rawTenantId = typeof item.tenantId === 'string' && item.tenantId.trim() ? item.tenantId.trim() : null
    const matchedTenant = rawTenantId ? (tenantByRawId.get(rawTenantId) ?? null) : null
    const boundTenantSafeKey = matchedTenant ? matchedTenant.safeKey : rawTenantId ? toDomSafeKey(rawTenantId, 'tnt') : null
    const boundTenantShortRef = matchedTenant ? matchedTenant.shortRef : rawTenantId ? toShortEntityRef(rawTenantId, 'TNT') : null
    const boundTenantName = matchedTenant ? matchedTenant.tenantName : null

    const explicitSecrets: string[] = []
    if (typeof item.reporterName === 'string' && item.reporterName.trim()) explicitSecrets.push(item.reporterName.trim())
    if (typeof item.reporterEmail === 'string' && item.reporterEmail.trim()) explicitSecrets.push(item.reporterEmail.trim())

    const { hostPath, pagePath } = sanitizeTargetUrlToHostPath(typeof item.targetUrl === 'string' ? item.targetUrl : '')
    const rawDesc = typeof item.description === 'string' ? item.description : ''
    const category = typeof item.category === 'string' && isValidPolicyCode(item.category) ? item.category : 'OTHER'

    const rawLinkedActionId = typeof item.linkedEnforcementId === 'string' && item.linkedEnforcementId.trim() ? item.linkedEnforcementId.trim() : null

    queueItems.push({
      safeKey,
      shortRef,
      reportShortRef: toShortEntityRef(rawReportId, 'RPT'),
      source: parseReportSource(item.source),
      category,
      boundTenantSafeKey,
      boundTenantShortRef,
      boundTenantName,
      targetHostPath: hostPath,
      targetPagePath: pagePath,
      categorySummary: redactReporterSensitiveText(rawDesc, explicitSecrets),
      status: parseQueueStatus(item.status, boundTenantSafeKey !== null),
      linkedEnforcementSafeKey: rawLinkedActionId ? toDomSafeKey(rawLinkedActionId, 'enf') : null,
      linkedEnforcementShortRef: rawLinkedActionId ? toShortEntityRef(rawLinkedActionId, 'ENF') : null,
      receivedAtUtc8: typeof item.receivedAt === 'string' ? formatMalaysiaDateTime(item.receivedAt) : '—',
    })
  }

  const activeActions: EnforcementActionRecord[] = []
  for (const item of rawActions) {
    if (!isRecord(item) || typeof item.actionId !== 'string' || typeof item.tenantId !== 'string') {
      return { ok: false }
    }
    const rawActionId = item.actionId.trim()
    const rawTenantId = item.tenantId.trim()
    const matchedTenant = tenantByRawId.get(rawTenantId)
    const kind = typeof item.kind === 'string' && isValidEnforcementKind(item.kind) ? item.kind : 'WARNING'
    const policyCode = typeof item.policyCode === 'string' && isValidPolicyCode(item.policyCode) ? item.policyCode : 'OTHER'
    const rawLinkedQueue = typeof item.linkedQueueItemId === 'string' && item.linkedQueueItemId.trim() ? item.linkedQueueItemId.trim() : null
    const linkedQueueMeta = rawLinkedQueue ? queueByRawId.get(rawLinkedQueue) : undefined
    const initiatorRaw = typeof item.initiatorStaffId === 'string' ? item.initiatorStaffId : 'staff-default'
    const reviewerRaw = typeof item.reviewerStaffId === 'string' && item.reviewerStaffId.trim() ? item.reviewerStaffId.trim() : null

    activeActions.push({
      safeKey: toDomSafeKey(rawActionId, 'enf'),
      shortRef: toShortEntityRef(rawActionId, 'ENF'),
      auditRef: typeof item.auditRef === 'string' && !containsRawUuid(item.auditRef) ? item.auditRef : toShortEntityRef(rawActionId, 'AUD'),
      tenantSafeKey: matchedTenant ? matchedTenant.safeKey : toDomSafeKey(rawTenantId, 'tnt'),
      tenantShortRef: matchedTenant ? matchedTenant.shortRef : toShortEntityRef(rawTenantId, 'TNT'),
      tenantName: matchedTenant?.tenantName ?? (typeof item.tenantName === 'string' ? scrubRawUuids(item.tenantName.trim(), 'TNT') : '—'),
      linkedQueueSafeKey: linkedQueueMeta ? linkedQueueMeta.safeKey : rawLinkedQueue ? toDomSafeKey(rawLinkedQueue, 'que') : null,
      linkedQueueShortRef: linkedQueueMeta ? linkedQueueMeta.shortRef : rawLinkedQueue ? toShortEntityRef(rawLinkedQueue, 'QUE') : null,
      kind,
      policyCode,
      targetPagePath: typeof item.targetPagePath === 'string' ? scrubRawUuids(item.targetPagePath.trim(), 'RPT') : null,
      merchantNotice: typeof item.merchantNotice === 'string' ? redactReporterSensitiveText(item.merchantNotice) : '',
      internalReason: typeof item.internalReason === 'string' ? redactReporterSensitiveText(item.internalReason) : '',
      status: item.status === 'LIFTED' ? 'LIFTED' : 'ACTIVE',
      singleAppealEligible: true,
      initiatorStaffKey: toStaffIdentityKey(initiatorRaw),
      initiatorLabel: toShortEntityRef(initiatorRaw, 'STF'),
      reviewerLabel: reviewerRaw ? toShortEntityRef(reviewerRaw, 'STF') : null,
      effectiveAtUtc8: typeof item.effectiveAt === 'string' ? formatMalaysiaDateTime(item.effectiveAt) : '—',
    })
  }

  const pendingReviews: PendingEnforcementReviewItem[] = []
  if (Array.isArray(rawPending)) {
    for (const item of rawPending) {
      if (!isRecord(item) || typeof item.reviewId !== 'string' || typeof item.tenantId !== 'string') continue
      const kind = item.kind === 'SERVICE_TERMINATION' ? 'SERVICE_TERMINATION' : 'SITE_FREEZE'
      const policyCode = typeof item.policyCode === 'string' && isValidPolicyCode(item.policyCode) ? item.policyCode : 'OTHER'
      const rawTenantId = item.tenantId.trim()
      const matchedTenant = tenantByRawId.get(rawTenantId)
      const initiatorRaw = typeof item.initiatorStaffId === 'string' ? item.initiatorStaffId : 'staff-default'
      const reviewMode: ReviewGateMode = item.reviewMode === 'DELAYED' ? 'DELAYED' : 'SECOND_PERSON'
      const status: PendingReviewStatus = reviewMode === 'DELAYED' ? 'DELAYED' : 'PENDING_DUAL_REVIEW'
      const scheduledMs = typeof item.scheduledEffectiveAtMs === 'number' ? item.scheduledEffectiveAtMs : null

      pendingReviews.push({
        reviewId: scrubRawUuids(item.reviewId.trim(), 'REV'),
        safeKey: toDomSafeKey(item.reviewId, 'rev'),
        auditRef: typeof item.auditRef === 'string' && !containsRawUuid(item.auditRef) ? item.auditRef : toShortEntityRef(item.reviewId, 'AUD'),
        proposedEnforcementSafeKey: toDomSafeKey(`proposed-${item.reviewId}`, 'enf'),
        proposedEnforcementShortRef: toShortEntityRef(`proposed-${item.reviewId}`, 'ENF'),
        tenantSafeKey: matchedTenant ? matchedTenant.safeKey : toDomSafeKey(rawTenantId, 'tnt'),
        tenantShortRef: matchedTenant ? matchedTenant.shortRef : toShortEntityRef(rawTenantId, 'TNT'),
        tenantName: matchedTenant?.tenantName ?? '—',
        linkedQueueSafeKey: null,
        linkedQueueShortRef: null,
        kind,
        policyCode,
        targetPagePath: null,
        merchantNotice: typeof item.merchantNotice === 'string' ? redactReporterSensitiveText(item.merchantNotice) : '',
        internalReason: typeof item.internalReason === 'string' ? redactReporterSensitiveText(item.internalReason) : '',
        reviewMode,
        status,
        scheduledEffectiveAtMs: scheduledMs,
        scheduledEffectiveAtUtc8: scheduledMs ? formatMalaysiaDateTime(scheduledMs) : null,
        initiatorStaffKey: toStaffIdentityKey(initiatorRaw),
        initiatorLabel: toShortEntityRef(initiatorRaw, 'STF'),
        requestedAtUtc8: typeof item.requestedAt === 'string' ? formatMalaysiaDateTime(item.requestedAt) : '—',
      })
    }
  }

  const roleAllowsWrite = options?.currentRole ? canRoleMutateEnforcement(options.currentRole) : true
  const payloadAllowsWrite = typeof payload.canWrite === 'boolean' ? payload.canWrite : true

  return {
    ok: true,
    snapshot: {
      canWrite: roleAllowsWrite && payloadAllowsWrite,
      tenants,
      queueItems,
      activeActions,
      pendingReviews,
    },
  }
}

export function createDefaultEnforcementSnapshot(options?: { readonly currentRole?: string }): EnforcementSnapshot {
  const defaultPayload = {
    canWrite: true,
    tenants: [
      {
        tenantId: '11000000-0000-4000-8000-000000000101',
        tenantName: 'Selangor Precision Optoelectronics Sdn Bhd',
        primaryDomain: 'selangor-opto.example.com',
        siteStatus: 'ONLINE',
      },
      {
        tenantId: '11000000-0000-4000-8000-000000000102',
        tenantName: 'Penang Heavy Machinery Export Co',
        primaryDomain: 'penang-machinery.example.com',
        siteStatus: 'ONLINE',
      },
    ],
    queueItems: [
      {
        queueItemId: '22000000-0000-4000-8000-000000000201',
        reportId: '33000000-0000-4000-8000-000000000301',
        source: 'EMAIL',
        category: 'TRADEMARK',
        tenantId: null,
        targetUrl: 'https://selangor-opto.example.com/products/fiber-sensor-module',
        description: 'Inbound rights-holder complaint regarding unauthorized emblem placement on product datasheet header',
        status: 'NEW',
        linkedEnforcementId: null,
        receivedAt: '2026-12-16T02:40:00.000Z',
      },
      {
        queueItemId: '22000000-0000-4000-8000-000000000202',
        reportId: '33000000-0000-4000-8000-000000000302',
        source: 'SITE_FOOTER',
        category: 'COUNTERFEIT',
        tenantId: '11000000-0000-4000-8000-000000000101',
        targetUrl: 'https://selangor-opto.example.com/catalog/industrial-relays',
        description: 'Storefront footer report flagging unverified safety certification badge on industrial relay series',
        status: 'TRIAGED',
        linkedEnforcementId: null,
        receivedAt: '2026-12-16T04:15:00.000Z',
      },
    ],
    activeActions: [
      {
        actionId: '44000000-0000-4000-8000-000000000401',
        auditRef: 'AUD-20261215-0108',
        tenantId: '11000000-0000-4000-8000-000000000102',
        tenantName: 'Penang Heavy Machinery Export Co',
        linkedQueueItemId: null,
        kind: 'WARNING',
        policyCode: 'COPYRIGHT',
        targetPagePath: '/news/trade-expo-gallery',
        merchantNotice: 'Please replace unattributed exhibition photograph within 72 hours to maintain compliance.',
        internalReason: 'Verified stock photo license mismatch during routine catalog audit',
        status: 'ACTIVE',
        initiatorStaffId: '55000000-0000-4000-8000-000000000501',
        reviewerStaffId: null,
        effectiveAt: '2026-12-15T07:20:00.000Z',
      },
    ],
    pendingReviews: [],
  }
  const parsed = parseEnforcementSnapshotPayload(defaultPayload, options)
  if (!parsed.ok) {
    return { canWrite: false, tenants: [], queueItems: [], activeActions: [], pendingReviews: [] }
  }
  return parsed.snapshot
}

export function filterQueueItems(items: readonly ReportQueueItem[], filters: EnforcementFilterParams): readonly ReportQueueItem[] {
  const cat = filters.category.trim()
  const kw = filters.keyword.trim().toLowerCase()
  return items.filter((item) => {
    if (cat && cat !== 'ALL' && item.category !== cat) return false
    if (!kw) return true
    return (
      item.shortRef.toLowerCase().includes(kw) ||
      item.reportShortRef.toLowerCase().includes(kw) ||
      (item.boundTenantName?.toLowerCase().includes(kw) ?? false) ||
      (item.boundTenantShortRef?.toLowerCase().includes(kw) ?? false) ||
      item.targetHostPath.toLowerCase().includes(kw) ||
      item.categorySummary.toLowerCase().includes(kw)
    )
  })
}

export function filterActiveActions(items: readonly EnforcementActionRecord[], filters: EnforcementFilterParams): readonly EnforcementActionRecord[] {
  const cat = filters.category.trim()
  const kw = filters.keyword.trim().toLowerCase()
  return items.filter((item) => {
    if (cat && cat !== 'ALL' && item.policyCode !== cat) return false
    if (!kw) return true
    return (
      item.shortRef.toLowerCase().includes(kw) ||
      item.auditRef.toLowerCase().includes(kw) ||
      item.tenantName.toLowerCase().includes(kw) ||
      item.tenantShortRef.toLowerCase().includes(kw) ||
      (item.targetPagePath?.toLowerCase().includes(kw) ?? false)
    )
  })
}

export function triageReportQueueItemToTenant(input: {
  readonly snapshot: EnforcementSnapshot
  readonly actorRole: string
  readonly queueItemSafeKey: string
  readonly tenantSafeKey: string
  readonly nowMs?: number
}):
  | {
      readonly ok: true
      readonly nextSnapshot: EnforcementSnapshot
      readonly updatedItem: ReportQueueItem
      readonly auditRef: string
    }
  | {
      readonly ok: false
      readonly errorCode: EnforcementValidationErrorCode
      readonly field: 'queueItem' | 'tenant' | 'role'
    } {
  if (!canRoleMutateEnforcement(input.actorRole) || !input.snapshot.canWrite) {
    return { ok: false, errorCode: 'FORBIDDEN_READONLY_ROLE', field: 'role' }
  }
  const queueKey = input.queueItemSafeKey.trim()
  if (!queueKey) {
    return { ok: false, errorCode: 'QUEUE_ITEM_REQUIRED', field: 'queueItem' }
  }
  const queueItem = input.snapshot.queueItems.find((q) => q.safeKey === queueKey)
  if (!queueItem) {
    return { ok: false, errorCode: 'QUEUE_ITEM_REQUIRED', field: 'queueItem' }
  }
  if (queueItem.status === 'CLOSED') {
    return { ok: false, errorCode: 'REPORT_ALREADY_CLOSED', field: 'queueItem' }
  }
  const tenantKey = input.tenantSafeKey.trim()
  if (!tenantKey) {
    return { ok: false, errorCode: 'TENANT_REQUIRED', field: 'tenant' }
  }
  const tenant = input.snapshot.tenants.find((t) => t.safeKey === tenantKey)
  if (!tenant) {
    return { ok: false, errorCode: 'TENANT_REQUIRED', field: 'tenant' }
  }
  if (queueItem.boundTenantSafeKey !== null && queueItem.boundTenantSafeKey !== tenant.safeKey) {
    return { ok: false, errorCode: 'REPORT_TENANT_IMMUTABLE', field: 'tenant' }
  }

  const nowMs = input.nowMs ?? Date.now()
  const updatedItem: ReportQueueItem = {
    ...queueItem,
    boundTenantSafeKey: tenant.safeKey,
    boundTenantShortRef: tenant.shortRef,
    boundTenantName: tenant.tenantName,
    status: queueItem.status === 'NEW' ? 'TRIAGED' : queueItem.status,
  }

  const nextSnapshot: EnforcementSnapshot = {
    ...input.snapshot,
    queueItems: input.snapshot.queueItems.map((q) => (q.safeKey === queueItem.safeKey ? updatedItem : q)),
  }

  return {
    ok: true,
    nextSnapshot,
    updatedItem,
    auditRef: nextDailyRef('AUD', nowMs),
  }
}

export type EnforcementSubmitField = 'role' | 'tenant' | 'kind' | 'policyCode' | 'targetPagePath' | 'merchantNotice' | 'internalReason' | 'scheduledEffectiveAt'

export function validateAndSubmitEnforcementAction(input: {
  readonly snapshot: EnforcementSnapshot
  readonly actorStaffId: string
  readonly actorRole: string
  readonly tenantSafeKey: string
  readonly linkedQueueSafeKey?: string
  readonly kind: string
  readonly policyCode: string
  readonly targetPagePath?: string
  readonly merchantNotice: string
  readonly internalReason: string
  readonly reviewMode?: ReviewGateMode
  readonly delayMinutes?: number | string
  readonly scheduledEffectiveAtMs?: number
  readonly nowMs?: number
}):
  | {
      readonly ok: true
      readonly requiresReviewGate: boolean
      readonly lifecycleStatus: 'ACTIVE' | PendingReviewStatus
      readonly nextSnapshot: EnforcementSnapshot
      readonly activeRecord: EnforcementActionRecord | null
      readonly pendingReview: PendingEnforcementReviewItem | null
      readonly receipt: EnforcementExecutionReceipt
    }
  | {
      readonly ok: false
      readonly errorCode: EnforcementValidationErrorCode
      readonly field: EnforcementSubmitField
    } {
  if (!canRoleMutateEnforcement(input.actorRole) || !input.snapshot.canWrite) {
    return { ok: false, errorCode: 'FORBIDDEN_READONLY_ROLE', field: 'role' }
  }

  const tenantKey = input.tenantSafeKey.trim()
  const tenant = input.snapshot.tenants.find((t) => t.safeKey === tenantKey)
  if (!tenant) {
    return { ok: false, errorCode: 'TENANT_REQUIRED', field: 'tenant' }
  }

  if (!isValidEnforcementKind(input.kind)) {
    return { ok: false, errorCode: 'ACTION_KIND_INVALID', field: 'kind' }
  }
  const kind = input.kind

  const policyTrimmed = input.policyCode.trim()
  if (!isValidPolicyCode(policyTrimmed)) {
    return { ok: false, errorCode: 'POLICY_CODE_REQUIRED', field: 'policyCode' }
  }
  const policyCode = policyTrimmed

  const targetPageTrimmed = input.targetPagePath?.trim() ?? ''
  if (kind === 'PAGE_TAKEDOWN' && !targetPageTrimmed) {
    return { ok: false, errorCode: 'TARGET_PAGE_REQUIRED', field: 'targetPagePath' }
  }
  if (targetPageTrimmed && containsRawUuid(targetPageTrimmed)) {
    return { ok: false, errorCode: 'RAW_UUID_FORBIDDEN', field: 'targetPagePath' }
  }

  if (containsRawUuid(input.merchantNotice)) {
    return { ok: false, errorCode: 'RAW_UUID_FORBIDDEN', field: 'merchantNotice' }
  }
  const noticeTrimmed = input.merchantNotice.trim()
  if (noticeTrimmed.length < MIN_MERCHANT_NOTICE_LENGTH) {
    return { ok: false, errorCode: 'MERCHANT_NOTICE_TOO_SHORT', field: 'merchantNotice' }
  }
  if (noticeTrimmed.length > MAX_MERCHANT_NOTICE_LENGTH) {
    return { ok: false, errorCode: 'MERCHANT_NOTICE_TOO_LONG', field: 'merchantNotice' }
  }

  if (containsRawUuid(input.internalReason)) {
    return { ok: false, errorCode: 'RAW_UUID_FORBIDDEN', field: 'internalReason' }
  }
  const reasonTrimmed = input.internalReason.trim()
  if (reasonTrimmed.length < MIN_OPERATION_REASON_LENGTH) {
    return { ok: false, errorCode: 'REASON_TOO_SHORT', field: 'internalReason' }
  }
  if (reasonTrimmed.length > MAX_OPERATION_REASON_LENGTH) {
    return { ok: false, errorCode: 'REASON_TOO_LONG', field: 'internalReason' }
  }

  const nowMs = input.nowMs ?? Date.now()
  const linkedQueueKey = input.linkedQueueSafeKey?.trim() || ''
  const matchedQueue = linkedQueueKey ? (input.snapshot.queueItems.find((q) => q.safeKey === linkedQueueKey) ?? null) : null
  if (matchedQueue && matchedQueue.boundTenantSafeKey !== null && matchedQueue.boundTenantSafeKey !== tenant.safeKey) {
    return { ok: false, errorCode: 'REPORT_TENANT_IMMUTABLE', field: 'tenant' }
  }

  const sanitizedNotice = redactReporterSensitiveText(noticeTrimmed)
  const sanitizedReason = redactReporterSensitiveText(reasonTrimmed)
  const auditRef = nextDailyRef('AUD', nowMs)
  const seed = `${auditRef}-${tenant.safeKey}-${kind}-${nowMs}`
  const initiatorStaffKey = toStaffIdentityKey(input.actorStaffId)
  const initiatorLabel = toShortEntityRef(input.actorStaffId, 'STF')
  const timestampUtc8 = formatMalaysiaDateTime(nowMs)

  // 高危处置（SITE_FREEZE / SERVICE_TERMINATION）：强制进入双人复核或延时生效闸门，绝不直接变为 ACTIVE
  if (isHighRiskEnforcementKind(kind)) {
    const reviewMode: ReviewGateMode = input.reviewMode === 'DELAYED' ? 'DELAYED' : 'SECOND_PERSON'
    let scheduledEffectiveAtMs: number | null = null

    if (reviewMode === 'DELAYED') {
      if (typeof input.scheduledEffectiveAtMs === 'number') {
        if (!Number.isFinite(input.scheduledEffectiveAtMs) || input.scheduledEffectiveAtMs <= nowMs) {
          return { ok: false, errorCode: 'EFFECTIVE_TIME_MUST_BE_FUTURE', field: 'scheduledEffectiveAt' }
        }
        scheduledEffectiveAtMs = input.scheduledEffectiveAtMs
      } else if (input.delayMinutes !== undefined) {
        const rawDelay = String(input.delayMinutes).trim()
        if (!rawDelay) {
          return { ok: false, errorCode: 'EFFECTIVE_TIME_REQUIRED', field: 'scheduledEffectiveAt' }
        }
        if (!POSITIVE_INTEGER_RE.test(rawDelay) || Number(rawDelay) <= 0) {
          return { ok: false, errorCode: 'EFFECTIVE_TIME_MUST_BE_FUTURE', field: 'scheduledEffectiveAt' }
        }
        scheduledEffectiveAtMs = nowMs + Number(rawDelay) * 60_000
      } else {
        return { ok: false, errorCode: 'EFFECTIVE_TIME_REQUIRED', field: 'scheduledEffectiveAt' }
      }
    }

    const reviewId = nextDailyRef('REV', nowMs)
    const status: PendingReviewStatus = reviewMode === 'DELAYED' ? 'DELAYED' : 'PENDING_DUAL_REVIEW'
    const proposedEnforcementSafeKey = toDomSafeKey(`proposed-${seed}`, 'enf')
    const proposedEnforcementShortRef = toShortEntityRef(`proposed-${seed}`, 'ENF')

    const pendingReview: PendingEnforcementReviewItem = {
      reviewId,
      safeKey: toDomSafeKey(reviewId, 'rev'),
      auditRef,
      proposedEnforcementSafeKey,
      proposedEnforcementShortRef,
      tenantSafeKey: tenant.safeKey,
      tenantShortRef: tenant.shortRef,
      tenantName: tenant.tenantName,
      linkedQueueSafeKey: matchedQueue?.safeKey ?? null,
      linkedQueueShortRef: matchedQueue?.shortRef ?? null,
      kind,
      policyCode,
      targetPagePath: targetPageTrimmed || null,
      merchantNotice: sanitizedNotice,
      internalReason: sanitizedReason,
      reviewMode,
      status,
      scheduledEffectiveAtMs,
      scheduledEffectiveAtUtc8: scheduledEffectiveAtMs ? formatMalaysiaDateTime(scheduledEffectiveAtMs) : null,
      initiatorStaffKey,
      initiatorLabel,
      requestedAtUtc8: timestampUtc8,
    }

    const nextQueueItems = matchedQueue
      ? input.snapshot.queueItems.map((q) =>
          q.safeKey === matchedQueue.safeKey && q.boundTenantSafeKey === null
            ? {
                ...q,
                boundTenantSafeKey: tenant.safeKey,
                boundTenantShortRef: tenant.shortRef,
                boundTenantName: tenant.tenantName,
                status: q.status === 'NEW' ? ('TRIAGED' as const) : q.status,
              }
            : q,
        )
      : input.snapshot.queueItems

    const receipt: EnforcementExecutionReceipt = {
      receiptRef: reviewId,
      enforcementShortRef: proposedEnforcementShortRef,
      auditRef,
      tenantShortRef: tenant.shortRef,
      tenantName: tenant.tenantName,
      linkedQueueShortRef: matchedQueue?.shortRef ?? null,
      kind,
      policyCode,
      status,
      singleAppealEligible: true,
      reviewerLabel: null,
      timestampUtc8,
    }

    return {
      ok: true,
      requiresReviewGate: true,
      lifecycleStatus: status,
      nextSnapshot: {
        ...input.snapshot,
        queueItems: nextQueueItems,
        pendingReviews: [...input.snapshot.pendingReviews, pendingReview],
      },
      activeRecord: null,
      pendingReview,
      receipt,
    }
  }

  // 常规处置（WARNING / PAGE_TAKEDOWN）：提交即刻生效并产出可申诉一次回执
  const actionSafeKey = toDomSafeKey(seed, 'enf')
  const actionShortRef = toShortEntityRef(seed, 'ENF')
  const activeRecord: EnforcementActionRecord = {
    safeKey: actionSafeKey,
    shortRef: actionShortRef,
    auditRef,
    tenantSafeKey: tenant.safeKey,
    tenantShortRef: tenant.shortRef,
    tenantName: tenant.tenantName,
    linkedQueueSafeKey: matchedQueue?.safeKey ?? null,
    linkedQueueShortRef: matchedQueue?.shortRef ?? null,
    kind,
    policyCode,
    targetPagePath: kind === 'PAGE_TAKEDOWN' ? targetPageTrimmed : targetPageTrimmed || null,
    merchantNotice: sanitizedNotice,
    internalReason: sanitizedReason,
    status: 'ACTIVE',
    singleAppealEligible: true,
    initiatorStaffKey,
    initiatorLabel,
    reviewerLabel: null,
    effectiveAtUtc8: timestampUtc8,
  }

  const nextQueueItems = matchedQueue
    ? input.snapshot.queueItems.map((q) =>
        q.safeKey === matchedQueue.safeKey
          ? {
              ...q,
              boundTenantSafeKey: tenant.safeKey,
              boundTenantShortRef: tenant.shortRef,
              boundTenantName: tenant.tenantName,
              status: q.status === 'CLOSED' ? ('CLOSED' as const) : ('ACTIONED' as const),
              linkedEnforcementSafeKey: actionSafeKey,
              linkedEnforcementShortRef: actionShortRef,
            }
          : q,
      )
    : input.snapshot.queueItems

  const receipt: EnforcementExecutionReceipt = {
    receiptRef: actionShortRef,
    enforcementShortRef: actionShortRef,
    auditRef,
    tenantShortRef: tenant.shortRef,
    tenantName: tenant.tenantName,
    linkedQueueShortRef: matchedQueue?.shortRef ?? null,
    kind,
    policyCode,
    status: 'ACTIVE',
    singleAppealEligible: true,
    reviewerLabel: null,
    timestampUtc8,
  }

  return {
    ok: true,
    requiresReviewGate: false,
    lifecycleStatus: 'ACTIVE',
    nextSnapshot: {
      ...input.snapshot,
      queueItems: nextQueueItems,
      activeActions: [activeRecord, ...input.snapshot.activeActions],
    },
    activeRecord,
    pendingReview: null,
    receipt,
  }
}

export function approveHighRiskEnforcementReview(input: {
  readonly snapshot: EnforcementSnapshot
  readonly reviewId: string
  readonly reviewerStaffId: string
  readonly reviewerRole: string
  readonly totpCode: string
  readonly expectedTotpCode?: string
  readonly reviewReason: string
  readonly nowMs?: number
}):
  | {
      readonly ok: true
      readonly nextSnapshot: EnforcementSnapshot
      readonly activeRecord: EnforcementActionRecord
      readonly receipt: EnforcementExecutionReceipt
    }
  | {
      readonly ok: false
      readonly errorCode: EnforcementValidationErrorCode
      readonly code?: 'self_review_forbidden'
      readonly field: 'totp' | 'reviewReason' | 'role'
    } {
  if (!canRoleMutateEnforcement(input.reviewerRole) || !input.snapshot.canWrite) {
    return { ok: false, errorCode: 'FORBIDDEN_READONLY_ROLE', field: 'role' }
  }

  const targetReview = input.snapshot.pendingReviews.find((r) => r.reviewId === input.reviewId)
  if (!targetReview) {
    return { ok: false, errorCode: 'REVIEW_NOT_FOUND', field: 'role' }
  }

  const reviewerKey = toStaffIdentityKey(input.reviewerStaffId)
  if (reviewerKey === targetReview.initiatorStaffKey) {
    return {
      ok: false,
      errorCode: 'SELF_REVIEW_FORBIDDEN',
      code: 'self_review_forbidden',
      field: 'role',
    }
  }

  const normalizedTotp = input.totpCode.trim()
  if (!SIX_DIGIT_TOTP_RE.test(normalizedTotp)) {
    return { ok: false, errorCode: 'INVALID_TOTP_FORMAT', field: 'totp' }
  }
  if (input.expectedTotpCode && normalizedTotp !== input.expectedTotpCode.trim()) {
    return { ok: false, errorCode: 'TOTP_MISMATCH', field: 'totp' }
  }

  if (containsRawUuid(input.reviewReason)) {
    return { ok: false, errorCode: 'RAW_UUID_FORBIDDEN', field: 'reviewReason' }
  }
  const trimmedReason = input.reviewReason.trim()
  if (trimmedReason.length < MIN_OPERATION_REASON_LENGTH) {
    return { ok: false, errorCode: 'REASON_TOO_SHORT', field: 'reviewReason' }
  }
  if (trimmedReason.length > MAX_OPERATION_REASON_LENGTH) {
    return { ok: false, errorCode: 'REASON_TOO_LONG', field: 'reviewReason' }
  }

  const nowMs = input.nowMs ?? Date.now()
  const effectiveAtUtc8 = formatMalaysiaDateTime(nowMs)
  const reviewerLabel = toShortEntityRef(input.reviewerStaffId, 'STF')
  const auditRef = nextDailyRef('AUD', nowMs)

  const activeRecord: EnforcementActionRecord = {
    safeKey: targetReview.proposedEnforcementSafeKey,
    shortRef: targetReview.proposedEnforcementShortRef,
    auditRef,
    tenantSafeKey: targetReview.tenantSafeKey,
    tenantShortRef: targetReview.tenantShortRef,
    tenantName: targetReview.tenantName,
    linkedQueueSafeKey: targetReview.linkedQueueSafeKey,
    linkedQueueShortRef: targetReview.linkedQueueShortRef,
    kind: targetReview.kind,
    policyCode: targetReview.policyCode,
    targetPagePath: targetReview.targetPagePath,
    merchantNotice: targetReview.merchantNotice,
    internalReason: targetReview.internalReason,
    status: 'ACTIVE',
    singleAppealEligible: true,
    initiatorStaffKey: targetReview.initiatorStaffKey,
    initiatorLabel: targetReview.initiatorLabel,
    reviewerLabel,
    effectiveAtUtc8,
  }

  const nextSiteStatus: TenantSiteStatus = targetReview.kind === 'SERVICE_TERMINATION' ? 'TERMINATED' : 'FROZEN'
  const nextTenants = input.snapshot.tenants.map((t) =>
    t.safeKey === targetReview.tenantSafeKey
      ? {
          ...t,
          siteStatus: t.siteStatus === 'TERMINATED' ? ('TERMINATED' as const) : nextSiteStatus,
        }
      : t,
  )

  const nextQueueItems = targetReview.linkedQueueSafeKey
    ? input.snapshot.queueItems.map((q) =>
        q.safeKey === targetReview.linkedQueueSafeKey
          ? {
              ...q,
              status: q.status === 'CLOSED' ? ('CLOSED' as const) : ('ACTIONED' as const),
              linkedEnforcementSafeKey: activeRecord.safeKey,
              linkedEnforcementShortRef: activeRecord.shortRef,
            }
          : q,
      )
    : input.snapshot.queueItems

  const receipt: EnforcementExecutionReceipt = {
    receiptRef: activeRecord.shortRef,
    enforcementShortRef: activeRecord.shortRef,
    auditRef,
    tenantShortRef: activeRecord.tenantShortRef,
    tenantName: activeRecord.tenantName,
    linkedQueueShortRef: activeRecord.linkedQueueShortRef,
    kind: activeRecord.kind,
    policyCode: activeRecord.policyCode,
    status: 'ACTIVE',
    singleAppealEligible: true,
    reviewerLabel,
    timestampUtc8: effectiveAtUtc8,
  }

  return {
    ok: true,
    nextSnapshot: {
      ...input.snapshot,
      tenants: nextTenants,
      queueItems: nextQueueItems,
      activeActions: [activeRecord, ...input.snapshot.activeActions],
      pendingReviews: input.snapshot.pendingReviews.filter((r) => r.reviewId !== targetReview.reviewId),
    },
    activeRecord,
    receipt,
  }
}

export function revokeHighRiskEnforcementReview(input: {
  readonly snapshot: EnforcementSnapshot
  readonly reviewId: string
  readonly actorRole: string
  readonly revokeReason: string
}):
  | { readonly ok: true; readonly nextSnapshot: EnforcementSnapshot }
  | { readonly ok: false; readonly errorCode: EnforcementValidationErrorCode; readonly field: 'revokeReason' | 'role' } {
  if (!canRoleMutateEnforcement(input.actorRole) || !input.snapshot.canWrite) {
    return { ok: false, errorCode: 'FORBIDDEN_READONLY_ROLE', field: 'role' }
  }
  const target = input.snapshot.pendingReviews.find((r) => r.reviewId === input.reviewId)
  if (!target) {
    return { ok: false, errorCode: 'REVIEW_NOT_FOUND', field: 'role' }
  }
  if (containsRawUuid(input.revokeReason)) {
    return { ok: false, errorCode: 'RAW_UUID_FORBIDDEN', field: 'revokeReason' }
  }
  const trimmed = input.revokeReason.trim()
  if (trimmed.length < MIN_OPERATION_REASON_LENGTH) {
    return { ok: false, errorCode: 'REASON_TOO_SHORT', field: 'revokeReason' }
  }
  if (trimmed.length > MAX_OPERATION_REASON_LENGTH) {
    return { ok: false, errorCode: 'REASON_TOO_LONG', field: 'revokeReason' }
  }

  return {
    ok: true,
    nextSnapshot: {
      ...input.snapshot,
      pendingReviews: input.snapshot.pendingReviews.filter((r) => r.reviewId !== target.reviewId),
    },
  }
}

export function validateAndCloseAbuseReportCase(input: {
  readonly snapshot: EnforcementSnapshot
  readonly actorStaffId: string
  readonly actorRole: string
  readonly queueItemSafeKey: string
  readonly enforcementActionSafeKey: string
  readonly resolutionNote: string
  readonly nowMs?: number
}):
  | {
      readonly ok: true
      readonly nextSnapshot: EnforcementSnapshot
      readonly closedQueueItem: ReportQueueItem
      readonly closureReceipt: ReportClosureReceipt
    }
  | {
      readonly ok: false
      readonly errorCode: EnforcementValidationErrorCode
      readonly field: 'queueItem' | 'enforcementAction' | 'resolutionNote' | 'role'
    } {
  if (!canRoleMutateEnforcement(input.actorRole) || !input.snapshot.canWrite) {
    return { ok: false, errorCode: 'FORBIDDEN_READONLY_ROLE', field: 'role' }
  }

  const queueKey = input.queueItemSafeKey.trim()
  if (!queueKey) {
    return { ok: false, errorCode: 'QUEUE_ITEM_REQUIRED', field: 'queueItem' }
  }
  const queueItem = input.snapshot.queueItems.find((q) => q.safeKey === queueKey)
  if (!queueItem) {
    return { ok: false, errorCode: 'QUEUE_ITEM_REQUIRED', field: 'queueItem' }
  }
  if (queueItem.status === 'CLOSED') {
    return { ok: false, errorCode: 'REPORT_ALREADY_CLOSED', field: 'queueItem' }
  }
  if (!queueItem.boundTenantSafeKey) {
    return { ok: false, errorCode: 'TENANT_REQUIRED', field: 'queueItem' }
  }

  const actionKey = input.enforcementActionSafeKey.trim()
  if (!actionKey) {
    return { ok: false, errorCode: 'ENFORCEMENT_ACTION_REQUIRED', field: 'enforcementAction' }
  }

  // 若引用的是尚在 ReviewGate 等待复核/延时生效的高危处置，必须严词拒绝结案
  const isStillPending = input.snapshot.pendingReviews.some(
    (p) => p.proposedEnforcementSafeKey === actionKey || p.safeKey === actionKey || p.reviewId === actionKey,
  )
  if (isStillPending) {
    return { ok: false, errorCode: 'ENFORCEMENT_NOT_ACTIVE', field: 'enforcementAction' }
  }

  const actionRecord = input.snapshot.activeActions.find((a) => a.safeKey === actionKey)
  if (!actionRecord) {
    return { ok: false, errorCode: 'ENFORCEMENT_ACTION_REQUIRED', field: 'enforcementAction' }
  }
  if (actionRecord.status !== 'ACTIVE') {
    return { ok: false, errorCode: 'ENFORCEMENT_NOT_ACTIVE', field: 'enforcementAction' }
  }
  if (actionRecord.tenantSafeKey !== queueItem.boundTenantSafeKey) {
    return { ok: false, errorCode: 'CLOSURE_TENANT_MISMATCH', field: 'enforcementAction' }
  }

  if (containsRawUuid(input.resolutionNote)) {
    return { ok: false, errorCode: 'RAW_UUID_FORBIDDEN', field: 'resolutionNote' }
  }
  const noteTrimmed = input.resolutionNote.trim()
  if (noteTrimmed.length < MIN_OPERATION_REASON_LENGTH) {
    return { ok: false, errorCode: 'REASON_TOO_SHORT', field: 'resolutionNote' }
  }
  if (noteTrimmed.length > MAX_OPERATION_REASON_LENGTH) {
    return { ok: false, errorCode: 'REASON_TOO_LONG', field: 'resolutionNote' }
  }

  const nowMs = input.nowMs ?? Date.now()
  const closedAtUtc8 = formatMalaysiaDateTime(nowMs)
  const closureRef = nextDailyRef('CLS', nowMs)
  const auditRef = nextDailyRef('AUD', nowMs)
  const sanitizedNote = redactReporterSensitiveText(noteTrimmed)

  const closedQueueItem: ReportQueueItem = {
    ...queueItem,
    status: 'CLOSED',
    linkedEnforcementSafeKey: actionRecord.safeKey,
    linkedEnforcementShortRef: actionRecord.shortRef,
  }

  const closureReceipt: ReportClosureReceipt = {
    closureRef,
    auditRef,
    queueShortRef: queueItem.shortRef,
    reportShortRef: queueItem.reportShortRef,
    enforcementShortRef: actionRecord.shortRef,
    tenantShortRef: actionRecord.tenantShortRef,
    tenantName: actionRecord.tenantName,
    kind: actionRecord.kind,
    policyCode: actionRecord.policyCode,
    resolutionNote: sanitizedNote,
    singleAppealEligible: true,
    closedByLabel: toShortEntityRef(input.actorStaffId, 'STF'),
    closedAtUtc8,
  }

  return {
    ok: true,
    nextSnapshot: {
      ...input.snapshot,
      queueItems: input.snapshot.queueItems.map((q) => (q.safeKey === queueItem.safeKey ? closedQueueItem : q)),
    },
    closedQueueItem,
    closureReceipt,
  }
}

// 平台运营台自动化紧急暂停、恢复前资格核对、已撤排期防复活与延时恢复生命周期纯同构领域模型（纯净 RSC 边界，严禁添加 use client）：
// 1. 边界脱敏与时区统一：全量清洗 36 位原始内部 UUID 为无元音安全短码（PAU-/RES-/TNT-/AUD-/STF-），所有时间统一格式化为吉隆坡时区（Asia/Kuala_Lumpur UTC+8）；
// 2. 三层作用范围紧急暂停（PLATFORM 全平台 / INDUSTRY 指定行业 / TENANT 指定租户）：强制校验原因 >= 10 个有效字符、非空幂等键与明确目标标识，
//    仅冻结商户未撤单的剩余有效排期余量（remainingActiveSlots），产出标注「恢复前必须通过授权范围复核」的正式审计回执；
// 3. 恢复前授权资格核对与不合格租户硬剔除：冻结（SITE_FROZEN）、授权撤销（AUTH_REVOKED）、违规处置中（ENFORCEMENT_ACTIVE）租户一律判定为 INELIGIBLE，
//    并在模型层强制从恢复提交集合与请求载荷中剔除，确保 POST /api/ops/automation/resume 载荷绝对不包含任何不合格租户；
// 4. 已撤单排期防复活硬守卫：严格钳制 remainingActiveSlots <= max(0, originalReceiptSlots - cancelledByMerchantSlots - historicalConsumedSlots)，
//    商户已主动撤单排期（cancelledByMerchantSlots）与历史旧回执排期绝不计入恢复数、绝不复活；
// 5. 延时生效（DELAYED）三阶段状态机闭环：强制 effectiveAt > now，覆盖 delayed_pending（可填原因调用 cancel 变为 cancelled 且到期绝不执行）
//    -> executed_pending_post_review（到期仅解除合格租户排期余量，转入待事后复查）-> post_reviewed（独立非发起人完成事后复查，发起人自审硬拦截）。

import { isRefUuid, toMerchantRef } from '@/app/merchant-ref'
import type zhMessages from './messages.zh-CN.json'

export type AutomationControlMessages = typeof zhMessages

export const AUTOMATION_SNAPSHOT_ENDPOINT = '/api/ops/automation'
export const AUTOMATION_PAUSE_ENDPOINT = '/api/ops/automation/pause'
export const AUTOMATION_RESUME_ENDPOINT = '/api/ops/automation/resume'

export function buildAutomationResumeExecuteEndpoint(actionRef: string): string {
  return `/api/ops/automation/resume/${encodeURIComponent(actionRef.trim())}/execute`
}

export function buildAutomationResumeCancelEndpoint(actionRef: string): string {
  return `/api/ops/automation/resume/${encodeURIComponent(actionRef.trim())}/cancel`
}

export function buildAutomationResumePostReviewEndpoint(actionRef: string): string {
  return `/api/ops/automation/resume/${encodeURIComponent(actionRef.trim())}/post-review`
}

export const AUTOMATION_SCOPES = ['PLATFORM', 'INDUSTRY', 'TENANT'] as const
export type AutomationScope = (typeof AUTOMATION_SCOPES)[number]

/** The trades of sign-up, small appliances under the console's older code 'appliances', and hardware from before them */
export const AUTOMATION_INDUSTRY_CODES = [
  'lighting',
  'appliances',
  'machinery',
  'furniture',
  'textiles',
  'electronics',
  'beauty_personal_care',
  'building_materials',
  'auto_parts',
  'packaging',
  'hardware',
] as const
export type AutomationIndustryCode = (typeof AUTOMATION_INDUSTRY_CODES)[number]

export const TENANT_RESUME_BLOCK_CODES = ['SITE_FROZEN', 'AUTH_REVOKED', 'ENFORCEMENT_ACTIVE'] as const
export type TenantResumeBlockCode = (typeof TENANT_RESUME_BLOCK_CODES)[number]

export const DELAYED_RESUME_STATUSES = ['delayed_pending', 'cancelled', 'executed_pending_post_review', 'post_reviewed'] as const
export type DelayedResumeLifecycleStatus = (typeof DELAYED_RESUME_STATUSES)[number]

export type OpsViewModeState = 'loading' | 'empty' | 'error' | 'not_connected' | 'forbidden'
export type ShortRefPrefix = 'TNT' | 'PAU' | 'RES' | 'AUD' | 'STF'

export type AutomationValidationErrorCode =
  | 'FORBIDDEN_READONLY_ROLE'
  | 'INVALID_SCOPE'
  | 'TARGET_REQUIRED'
  | 'PAUSE_REASON_TOO_SHORT'
  | 'RESUME_REASON_TOO_SHORT'
  | 'CANCEL_REASON_TOO_SHORT'
  | 'POST_REVIEW_NOTE_TOO_SHORT'
  | 'REASON_TOO_LONG'
  | 'IDEMPOTENCY_KEY_REQUIRED'
  | 'RAW_UUID_FORBIDDEN'
  | 'NO_ELIGIBLE_TENANTS'
  | 'EFFECTIVE_AT_REQUIRED'
  | 'EFFECTIVE_AT_MUST_BE_FUTURE'
  | 'RESUME_ACTION_NOT_FOUND'
  | 'RESUME_NOT_CANCELLABLE'
  | 'RESUME_ALREADY_CANCELLED'
  | 'RESUME_NOT_PENDING'
  | 'EFFECTIVE_TIME_NOT_REACHED'
  | 'POST_REVIEW_NOT_APPLICABLE'
  | 'SELF_REVIEW_FORBIDDEN'
  | 'PLATFORM_PAUSE_FIRST'
  | 'RESUME_ALL_HELD'
  | 'WRITE_REQUEST_FAILED'

export const MIN_PAUSE_REASON_LENGTH = 10
export const MIN_STAFF_REASON_LENGTH = 4
export const MAX_REASON_LENGTH = 2000
export const KUALA_LUMPUR_OFFSET_MS = 8 * 60 * 60 * 1000

// 排除 0/1/3 与元音 A/E/I/O/U 及 F，确保生成的 6 位大写短码既符合 /^[A-Z0-9]{6}$/ 又绝不可能偶然拼出任何内部规格代号
const SAFE_SHORT_ALPHABET = '2456789CDGHJKLMNPQRSTVWXYZ'
const RAW_UUID_SINGLE_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i
const RAW_UUID_GLOBAL_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi
const EXPLICIT_TZ_RE = /(?:[Zz]|[+-]\d{2}:?\d{2})$/
const KL_LOCAL_DATETIME_RE = /^(\d{4})-(\d{2})-(\d{2})[T\s](\d{2}):(\d{2})(?::(\d{2}))?(?:\s*UTC\+8)?$/i

export interface AutomationTenantRecord {
  readonly safeKey: string
  readonly shortRef: string
  readonly tenantName: string
  readonly primaryDomain: string
  /** null: no trade chosen yet, or one this console does not know */
  readonly industryCode: AutomationIndustryCode | null
  readonly automationPaused: boolean
  readonly eligibility: 'ELIGIBLE' | 'INELIGIBLE'
  readonly blockReasonCode: TenantResumeBlockCode | null
  readonly originalReceiptSlots: number
  readonly cancelledByMerchantSlots: number
  readonly historicalConsumedSlots: number
  readonly remainingActiveSlots: number
}

export interface AutomationPauseReceipt {
  readonly actionRef: string
  readonly auditRef: string
  readonly idempotencyKey: string
  readonly scope: AutomationScope
  readonly targetIdentifier: string
  readonly targetLabel: string
  readonly affectedTenantCount: number
  readonly pausedRemainingSlots: number
  readonly excludedCancelledSlots: number
  readonly mandatoryPreResumeReview: true
  readonly initiatorStaffKey: string
  readonly initiatorLabel: string
  readonly pausedAtUtc8: string
}

export interface TenantSlotAllocation {
  readonly tenantSafeKey: string
  readonly tenantRef: string
  readonly tenantName: string
  readonly remainingActiveSlots: number
}

export interface DelayedResumeActionRecord {
  readonly actionRef: string
  readonly auditRef: string
  readonly idempotencyKey: string
  readonly reviewMode: 'DELAYED'
  readonly scope: AutomationScope
  readonly targetIdentifier: string
  readonly eligibleTenantSafeKeys: readonly string[]
  readonly eligibleTenantRefs: readonly string[]
  readonly excludedBlockedTenantRefs: readonly string[]
  /** Tenants this executed resume named that another pause still holds. */
  readonly stillPausedTenantRefs?: readonly string[]
  readonly tenantSlotAllocations: readonly TenantSlotAllocation[]
  readonly totalRemainingActiveSlots: number
  readonly resumedActiveSlots: number
  readonly resurrectedCancelledSlots: 0
  readonly reason: string
  readonly status: DelayedResumeLifecycleStatus
  readonly effectiveAtMs: number
  readonly effectiveAtIso: string
  readonly effectiveAtUtc8: string
  readonly initiatorStaffKey: string
  readonly initiatorLabel: string
  readonly createdAtUtc8: string
  readonly cancelReason: string | null
  readonly cancelledByLabel: string | null
  readonly cancelledAtUtc8: string | null
  readonly executedAtUtc8: string | null
  readonly postReviewNote: string | null
  readonly postReviewerLabel: string | null
  readonly postReviewedAtUtc8: string | null
  readonly postReviewAuditRef: string | null
}

export interface AutomationControlSnapshot {
  readonly canWrite: boolean
  readonly tenants: readonly AutomationTenantRecord[]
  readonly pauseReceipts: readonly AutomationPauseReceipt[]
  readonly delayedResumes: readonly DelayedResumeActionRecord[]
}

export interface AutomationFilterParams {
  readonly industry: string
  readonly keyword: string
}

let refSequence = 0

function pad2(num: number): string {
  return String(num).padStart(2, '0')
}

function nextDailyAuditRef(nowMs: number): string {
  refSequence = (refSequence + 1) % 10_000
  const shifted = new Date(nowMs + KUALA_LUMPUR_OFFSET_MS)
  const ymd = `${shifted.getUTCFullYear()}${pad2(shifted.getUTCMonth() + 1)}${pad2(shifted.getUTCDate())}`
  return `AUD-${ymd}-${String(refSequence).padStart(4, '0')}`
}

function hashToSafeCode(input: string, length = 6): string {
  let h1 = 0x811c9dc5
  let h2 = 0x01000193
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i)
    h1 ^= code
    h1 = Math.imul(h1, 0x01000193)
    h2 ^= code + i * 19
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

export function toShortEntityRef(rawId: string, prefix: ShortRefPrefix = 'PAU'): string {
  const normalized = rawId.trim()
  if (prefix === 'TNT' && isRefUuid(normalized)) return toMerchantRef(normalized, 'TNT')
  if (!normalized) return `${prefix}-222222`
  return `${prefix}-${hashToSafeCode(normalized, 6)}`
}

export function toDomSafeKey(rawId: string, prefix = 'tnt'): string {
  const normalized = rawId.trim()
  if (!normalized) return `${prefix}-222222`
  return `${prefix}-${hashToSafeCode(normalized, 8).toLowerCase()}`
}

export function toStaffIdentityKey(rawStaffId: string): string {
  const normalized = rawStaffId.trim()
  if (!normalized) return 'stf-unknown'
  return `stf-${hashToSafeCode(normalized, 12).toLowerCase()}`
}

export function scrubRawUuids(value: string, prefix: ShortRefPrefix = 'TNT'): string {
  return value.replace(RAW_UUID_GLOBAL_RE, (matched) => toShortEntityRef(matched, prefix))
}

export function formatMalaysiaDateTime(isoOrMs: string | number): string {
  const ms = typeof isoOrMs === 'number' ? isoOrMs : Date.parse(isoOrMs)
  if (!Number.isFinite(ms)) return '—'
  const shifted = new Date(ms + KUALA_LUMPUR_OFFSET_MS)
  const datePart = `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())}`
  const timePart = `${pad2(shifted.getUTCHours())}:${pad2(shifted.getUTCMinutes())}:${pad2(shifted.getUTCSeconds())}`
  return `${datePart} ${timePart} UTC+8`
}

export function formatMalaysiaInputValue(ms: number): string {
  if (!Number.isFinite(ms)) return ''
  const shifted = new Date(ms + KUALA_LUMPUR_OFFSET_MS)
  const datePart = `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())}`
  const timePart = `${pad2(shifted.getUTCHours())}:${pad2(shifted.getUTCMinutes())}:${pad2(shifted.getUTCSeconds())}`
  return `${datePart} ${timePart}`
}

export function parseEffectiveAtInputToMs(raw: string | number): number | null {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? raw : null
  }
  const trimmed = raw.trim()
  if (!trimmed) return null

  const localMatch = KL_LOCAL_DATETIME_RE.exec(trimmed)
  if (localMatch) {
    const year = Number(localMatch[1])
    const month = Number(localMatch[2])
    const day = Number(localMatch[3])
    const hour = Number(localMatch[4])
    const minute = Number(localMatch[5])
    const second = localMatch[6] ? Number(localMatch[6]) : 0
    if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
      return null
    }
    const utcFromKlWall = Date.UTC(year, month - 1, day, hour, minute, second) - KUALA_LUMPUR_OFFSET_MS
    return Number.isFinite(utcFromKlWall) ? utcFromKlWall : null
  }

  if (EXPLICIT_TZ_RE.test(trimmed)) {
    const parsed = Date.parse(trimmed)
    return Number.isFinite(parsed) ? parsed : null
  }

  const fallback = Date.parse(trimmed)
  return Number.isFinite(fallback) ? fallback : null
}

const READONLY_ROLES = new Set<string>(['OPS_READONLY', 'REVIEWER', 'OPS_SUPPORT', 'SUPPORT', 'VIEWER'])

export function canRoleMutateAutomation(role: string): boolean {
  const normalized = role.trim().toUpperCase()
  if (!normalized) return false
  return !READONLY_ROLES.has(normalized)
}

export function isValidAutomationScope(value: string): value is AutomationScope {
  return (AUTOMATION_SCOPES as readonly string[]).includes(value)
}

export function isValidIndustryCode(value: string): value is AutomationIndustryCode {
  return (AUTOMATION_INDUSTRY_CODES as readonly string[]).includes(value)
}

export function classifyHttpFailureStatus(status: number): 'not_connected' | 'forbidden' | 'error' {
  if (status === 404 || status === 501) return 'not_connected'
  if (status === 403) return 'forbidden'
  return 'error'
}

export function parseExplicitAutomationViewState(raw?: string | string[]): OpsViewModeState | null {
  const val = Array.isArray(raw) ? raw[0] : raw
  if (val === 'loading' || val === 'empty' || val === 'error' || val === 'not_connected' || val === 'forbidden') {
    return val
  }
  return null
}

export function buildSnapshotUrlWithFilters(filters: AutomationFilterParams): string {
  const params = new URLSearchParams()
  const ind = filters.industry.trim()
  const kw = filters.keyword.trim()
  if (ind && ind !== 'ALL') params.set('industry', ind)
  if (kw) params.set('keyword', kw)
  const qs = params.toString()
  return qs ? `${AUTOMATION_SNAPSHOT_ENDPOINT}?${qs}` : AUTOMATION_SNAPSHOT_ENDPOINT
}

export function isAutomationSnapshotEmpty(snapshot: AutomationControlSnapshot): boolean {
  return snapshot.tenants.length === 0 && snapshot.pauseReceipts.length === 0 && snapshot.delayedResumes.length === 0
}

export function createDefaultAutomationSnapshot(options?: { readonly currentRole?: string }): AutomationControlSnapshot {
  const roleCanWrite = options?.currentRole ? canRoleMutateAutomation(options.currentRole) : true
  return {
    canWrite: roleCanWrite,
    tenants: [],
    pauseReceipts: [],
    delayedResumes: [],
  }
}

export function generateAutomationIdempotencyKey(kind: 'pause' | 'resume', nowMs: number, seed = ''): string {
  const suffix = hashToSafeCode(`${kind}:${nowMs}:${seed}:${refSequence + 1}`, 8).toLowerCase()
  return `idem-${kind}-${suffix}`
}

function isRecord(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val)
}

function toNonNegativeInt(val: unknown, fallback = 0): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback
  return Math.max(0, Math.floor(val))
}

function resolveTenantEligibility(item: Record<string, unknown>): {
  readonly eligibility: 'ELIGIBLE' | 'INELIGIBLE'
  readonly blockReasonCode: TenantResumeBlockCode | null
} {
  if (item.siteStatus === 'FROZEN' || item.siteStatus === 'TERMINATED' || item.blockReasonCode === 'SITE_FROZEN') {
    return { eligibility: 'INELIGIBLE', blockReasonCode: 'SITE_FROZEN' }
  }
  if (item.authRevoked === true || item.blockReasonCode === 'AUTH_REVOKED') {
    return { eligibility: 'INELIGIBLE', blockReasonCode: 'AUTH_REVOKED' }
  }
  if (item.enforcementActive === true || item.blockReasonCode === 'ENFORCEMENT_ACTIVE') {
    return { eligibility: 'INELIGIBLE', blockReasonCode: 'ENFORCEMENT_ACTIVE' }
  }
  if (item.eligible === false) {
    return { eligibility: 'INELIGIBLE', blockReasonCode: 'ENFORCEMENT_ACTIVE' }
  }
  return { eligibility: 'ELIGIBLE', blockReasonCode: null }
}

export function parseAutomationControlSnapshotPayload(
  payload: unknown,
  options?: { readonly currentRole?: string },
): { readonly ok: true; readonly snapshot: AutomationControlSnapshot } | { readonly ok: false } {
  if (!isRecord(payload) || !Array.isArray(payload.tenants)) {
    return { ok: false }
  }

  const tenantByRawId = new Map<string, AutomationTenantRecord>()
  const tenants: AutomationTenantRecord[] = []

  for (const item of payload.tenants) {
    if (!isRecord(item) || typeof item.tenantId !== 'string' || typeof item.tenantName !== 'string') {
      return { ok: false }
    }
    const rawId = item.tenantId.trim()
    const industryCode = typeof item.industryCode === 'string' && isValidIndustryCode(item.industryCode) ? item.industryCode : null
    const { eligibility, blockReasonCode } = resolveTenantEligibility(item)

    const cancelledByMerchantSlots = toNonNegativeInt(item.cancelledByMerchantSlots, 0)
    const historicalConsumedSlots = toNonNegativeInt(item.historicalConsumedSlots, 0)
    const rawRemainingSlots = toNonNegativeInt(item.remainingActiveSlots, 0)
    const hasExplicitOriginal = typeof item.originalReceiptSlots === 'number' && Number.isFinite(item.originalReceiptSlots)
    const originalReceiptSlots = hasExplicitOriginal
      ? Math.max(cancelledByMerchantSlots + historicalConsumedSlots, toNonNegativeInt(item.originalReceiptSlots, 0))
      : rawRemainingSlots + cancelledByMerchantSlots + historicalConsumedSlots

    // 已撤单排期防复活硬守卫：剩余有效排期余量绝不超过 (原回执数 - 商户已撤单数 - 历史已耗数)
    const maxUncancelledBalance = Math.max(0, originalReceiptSlots - cancelledByMerchantSlots - historicalConsumedSlots)
    const remainingActiveSlots = Math.min(rawRemainingSlots, maxUncancelledBalance)

    const tenant: AutomationTenantRecord = {
      safeKey: toDomSafeKey(rawId, 'tnt'),
      shortRef: toShortEntityRef(rawId, 'TNT'),
      tenantName: scrubRawUuids(item.tenantName.trim(), 'TNT'),
      primaryDomain: typeof item.primaryDomain === 'string' && item.primaryDomain.trim() ? scrubRawUuids(item.primaryDomain.trim(), 'TNT') : '—',
      industryCode,
      automationPaused: Boolean(item.automationPaused),
      eligibility,
      blockReasonCode,
      originalReceiptSlots,
      cancelledByMerchantSlots,
      historicalConsumedSlots,
      remainingActiveSlots,
    }
    tenantByRawId.set(rawId, tenant)
    tenants.push(tenant)
  }

  const pauseReceipts: AutomationPauseReceipt[] = []
  if (Array.isArray(payload.pauseReceipts)) {
    for (const item of payload.pauseReceipts) {
      if (!isRecord(item) || typeof item.actionId !== 'string') continue
      const rawActionId = item.actionId.trim()
      const scope: AutomationScope = typeof item.scope === 'string' && isValidAutomationScope(item.scope) ? item.scope : 'PLATFORM'
      const rawTarget = typeof item.targetIdentifier === 'string' && item.targetIdentifier.trim() ? item.targetIdentifier.trim() : 'PLATFORM_ALL'
      const safeTarget = scrubRawUuids(rawTarget, 'TNT')
      const initiatorRaw = typeof item.initiatorStaffId === 'string' ? item.initiatorStaffId : 'staff-default'

      pauseReceipts.push({
        actionRef: toShortEntityRef(rawActionId, 'PAU'),
        auditRef: typeof item.auditRef === 'string' && !containsRawUuid(item.auditRef) ? item.auditRef : toShortEntityRef(rawActionId, 'AUD'),
        idempotencyKey:
          typeof item.idempotencyKey === 'string' && item.idempotencyKey.trim()
            ? scrubRawUuids(item.idempotencyKey.trim(), 'PAU')
            : `idem-pause-${hashToSafeCode(rawActionId, 6).toLowerCase()}`,
        scope,
        targetIdentifier: safeTarget,
        targetLabel: safeTarget,
        affectedTenantCount: toNonNegativeInt(item.affectedTenantCount, tenants.length),
        pausedRemainingSlots: toNonNegativeInt(item.pausedRemainingSlots, 0),
        excludedCancelledSlots: toNonNegativeInt(item.excludedCancelledSlots, 0),
        mandatoryPreResumeReview: true,
        initiatorStaffKey: toStaffIdentityKey(initiatorRaw),
        initiatorLabel: toShortEntityRef(initiatorRaw, 'STF'),
        pausedAtUtc8: typeof item.pausedAt === 'string' ? formatMalaysiaDateTime(item.pausedAt) : '—',
      })
    }
  }

  const delayedResumes: DelayedResumeActionRecord[] = []
  if (Array.isArray(payload.delayedResumes)) {
    for (const item of payload.delayedResumes) {
      if (!isRecord(item) || typeof item.actionId !== 'string') continue
      const rawActionId = item.actionId.trim()
      const scope: AutomationScope = typeof item.scope === 'string' && isValidAutomationScope(item.scope) ? item.scope : 'PLATFORM'
      const status: DelayedResumeLifecycleStatus =
        typeof item.status === 'string' && (DELAYED_RESUME_STATUSES as readonly string[]).includes(item.status)
          ? (item.status as DelayedResumeLifecycleStatus)
          : 'delayed_pending'
      const effectiveAtMs =
        typeof item.effectiveAt === 'string'
          ? (parseEffectiveAtInputToMs(item.effectiveAt) ?? 0)
          : typeof item.effectiveAtMs === 'number'
            ? item.effectiveAtMs
            : 0
      const initiatorRaw = typeof item.initiatorStaffId === 'string' ? item.initiatorStaffId : 'staff-default'

      const eligibleAllocs: TenantSlotAllocation[] = []
      if (Array.isArray(item.eligibleTenantIds)) {
        for (const rawTid of item.eligibleTenantIds) {
          if (typeof rawTid !== 'string') continue
          const matched = tenantByRawId.get(rawTid.trim())
          if (matched && matched.eligibility === 'ELIGIBLE') {
            eligibleAllocs.push({
              tenantSafeKey: matched.safeKey,
              tenantRef: matched.shortRef,
              tenantName: matched.tenantName,
              remainingActiveSlots: matched.remainingActiveSlots,
            })
          }
        }
      }
      const totalSlots = eligibleAllocs.reduce((sum, a) => sum + a.remainingActiveSlots, 0)

      delayedResumes.push({
        actionRef: toShortEntityRef(rawActionId, 'RES'),
        auditRef: typeof item.auditRef === 'string' && !containsRawUuid(item.auditRef) ? item.auditRef : toShortEntityRef(rawActionId, 'AUD'),
        idempotencyKey:
          typeof item.idempotencyKey === 'string' && item.idempotencyKey.trim()
            ? scrubRawUuids(item.idempotencyKey.trim(), 'RES')
            : `idem-resume-${hashToSafeCode(rawActionId, 6).toLowerCase()}`,
        reviewMode: 'DELAYED',
        scope,
        targetIdentifier:
          typeof item.targetIdentifier === 'string' && item.targetIdentifier.trim() ? scrubRawUuids(item.targetIdentifier.trim(), 'TNT') : 'PLATFORM_ALL',
        eligibleTenantSafeKeys: eligibleAllocs.map((a) => a.tenantSafeKey),
        eligibleTenantRefs: eligibleAllocs.map((a) => a.tenantRef),
        excludedBlockedTenantRefs: [],
        stillPausedTenantRefs: Array.isArray(item.stillPausedTenantIds)
          ? item.stillPausedTenantIds.flatMap((id) => (typeof id === 'string' ? (tenantByRawId.get(id)?.shortRef ?? []) : []))
          : [],
        tenantSlotAllocations: eligibleAllocs,
        totalRemainingActiveSlots: totalSlots,
        resumedActiveSlots: status === 'executed_pending_post_review' || status === 'post_reviewed' ? totalSlots : 0,
        resurrectedCancelledSlots: 0,
        reason: typeof item.reason === 'string' ? scrubRawUuids(item.reason.trim(), 'RES') : '',
        status,
        effectiveAtMs,
        effectiveAtIso: effectiveAtMs > 0 ? new Date(effectiveAtMs).toISOString() : '',
        effectiveAtUtc8: effectiveAtMs > 0 ? formatMalaysiaDateTime(effectiveAtMs) : '—',
        initiatorStaffKey: toStaffIdentityKey(initiatorRaw),
        initiatorLabel: toShortEntityRef(initiatorRaw, 'STF'),
        createdAtUtc8: typeof item.createdAt === 'string' ? formatMalaysiaDateTime(item.createdAt) : '—',
        cancelReason: typeof item.cancelReason === 'string' ? scrubRawUuids(item.cancelReason.trim(), 'RES') : null,
        cancelledByLabel: typeof item.cancelledByStaffId === 'string' ? toShortEntityRef(item.cancelledByStaffId, 'STF') : null,
        cancelledAtUtc8: typeof item.cancelledAt === 'string' ? formatMalaysiaDateTime(item.cancelledAt) : null,
        executedAtUtc8: typeof item.executedAt === 'string' ? formatMalaysiaDateTime(item.executedAt) : null,
        postReviewNote: typeof item.postReviewNote === 'string' ? scrubRawUuids(item.postReviewNote.trim(), 'RES') : null,
        postReviewerLabel: typeof item.postReviewerStaffId === 'string' ? toShortEntityRef(item.postReviewerStaffId, 'STF') : null,
        postReviewedAtUtc8: typeof item.postReviewedAt === 'string' ? formatMalaysiaDateTime(item.postReviewedAt) : null,
        postReviewAuditRef: typeof item.postReviewAuditRef === 'string' ? scrubRawUuids(item.postReviewAuditRef, 'AUD') : null,
      })
    }
  }

  const roleAllowsWrite = options?.currentRole ? canRoleMutateAutomation(options.currentRole) : true
  const canWrite = payload.canWrite !== false && roleAllowsWrite

  return {
    ok: true,
    snapshot: {
      canWrite,
      tenants,
      pauseReceipts,
      delayedResumes,
    },
  }
}

export function filterTenantsForDisplay(tenants: readonly AutomationTenantRecord[], filters: AutomationFilterParams): readonly AutomationTenantRecord[] {
  const ind = filters.industry.trim()
  const kw = filters.keyword.trim().toLowerCase()
  return tenants.filter((t) => {
    if (ind && ind !== 'ALL' && t.industryCode !== ind) return false
    if (kw) {
      const hay = `${t.tenantName} ${t.shortRef} ${t.primaryDomain}`.toLowerCase()
      if (!hay.includes(kw)) return false
    }
    return true
  })
}

export function partitionTenantsForScope(
  snapshot: AutomationControlSnapshot,
  scope: AutomationScope,
  targetKey = '',
): {
  readonly targetValid: boolean
  readonly targetIdentifier: string
  readonly targetLabel: string
  readonly matchedTenants: readonly AutomationTenantRecord[]
  readonly eligibleTenants: readonly AutomationTenantRecord[]
  readonly blockedTenants: readonly AutomationTenantRecord[]
} {
  const trimmedTarget = targetKey.trim()
  if (scope === 'PLATFORM') {
    return {
      targetValid: true,
      targetIdentifier: 'PLATFORM_ALL',
      targetLabel: 'PLATFORM_ALL',
      matchedTenants: snapshot.tenants,
      eligibleTenants: snapshot.tenants.filter((t) => t.eligibility === 'ELIGIBLE'),
      blockedTenants: snapshot.tenants.filter((t) => t.eligibility === 'INELIGIBLE'),
    }
  }

  if (scope === 'INDUSTRY') {
    if (!trimmedTarget || !isValidIndustryCode(trimmedTarget)) {
      return {
        targetValid: false,
        targetIdentifier: '',
        targetLabel: '',
        matchedTenants: [],
        eligibleTenants: [],
        blockedTenants: [],
      }
    }
    const matched = snapshot.tenants.filter((t) => t.industryCode === trimmedTarget)
    return {
      targetValid: true,
      targetIdentifier: trimmedTarget,
      targetLabel: trimmedTarget,
      matchedTenants: matched,
      eligibleTenants: matched.filter((t) => t.eligibility === 'ELIGIBLE'),
      blockedTenants: matched.filter((t) => t.eligibility === 'INELIGIBLE'),
    }
  }

  const matchedTenant = snapshot.tenants.find((t) => t.safeKey === trimmedTarget || t.shortRef === trimmedTarget)
  if (!trimmedTarget || !matchedTenant) {
    return {
      targetValid: false,
      targetIdentifier: '',
      targetLabel: '',
      matchedTenants: [],
      eligibleTenants: [],
      blockedTenants: [],
    }
  }
  const single = [matchedTenant]
  return {
    targetValid: true,
    targetIdentifier: matchedTenant.shortRef,
    targetLabel: `${matchedTenant.shortRef} · ${matchedTenant.tenantName}`,
    matchedTenants: single,
    eligibleTenants: single.filter((t) => t.eligibility === 'ELIGIBLE'),
    blockedTenants: single.filter((t) => t.eligibility === 'INELIGIBLE'),
  }
}

export type PauseSubmitField = 'role' | 'scope' | 'target' | 'reason' | 'idempotencyKey'

export interface ExecutePauseInput {
  readonly snapshot: AutomationControlSnapshot
  readonly actorStaffId: string
  readonly actorRole: string
  readonly scope: string
  readonly targetKey?: string
  readonly reason: string
  readonly idempotencyKey: string
  readonly nowMs: number
}

export type ExecutePauseResult =
  | {
      readonly ok: true
      readonly idempotentReplay: boolean
      readonly nextSnapshot: AutomationControlSnapshot
      readonly receipt: AutomationPauseReceipt
      readonly requestPayload: {
        readonly scope: AutomationScope
        readonly targetIdentifier: string
        readonly reason: string
        readonly idempotencyKey: string
        readonly pausedRemainingSlots: number
      }
    }
  | {
      readonly ok: false
      readonly errorCode: AutomationValidationErrorCode
      readonly field: PauseSubmitField
    }

export function validateAndExecuteAutomationPause(input: ExecutePauseInput): ExecutePauseResult {
  if (!canRoleMutateAutomation(input.actorRole) || !input.snapshot.canWrite) {
    return { ok: false, errorCode: 'FORBIDDEN_READONLY_ROLE', field: 'role' }
  }
  if (!isValidAutomationScope(input.scope)) {
    return { ok: false, errorCode: 'INVALID_SCOPE', field: 'scope' }
  }

  const rawTarget = (input.targetKey ?? '').trim()
  if (rawTarget && containsRawUuid(rawTarget)) {
    return { ok: false, errorCode: 'RAW_UUID_FORBIDDEN', field: 'target' }
  }

  const partition = partitionTenantsForScope(input.snapshot, input.scope, rawTarget)
  if (!partition.targetValid) {
    return { ok: false, errorCode: 'TARGET_REQUIRED', field: 'target' }
  }

  const trimmedReason = input.reason.trim()
  if (trimmedReason.length < MIN_PAUSE_REASON_LENGTH) {
    return { ok: false, errorCode: 'PAUSE_REASON_TOO_SHORT', field: 'reason' }
  }
  if (trimmedReason.length > MAX_REASON_LENGTH) {
    return { ok: false, errorCode: 'REASON_TOO_LONG', field: 'reason' }
  }
  if (containsRawUuid(trimmedReason)) {
    return { ok: false, errorCode: 'RAW_UUID_FORBIDDEN', field: 'reason' }
  }

  const trimmedKey = input.idempotencyKey.trim()
  if (!trimmedKey) {
    return { ok: false, errorCode: 'IDEMPOTENCY_KEY_REQUIRED', field: 'idempotencyKey' }
  }
  if (containsRawUuid(trimmedKey)) {
    return { ok: false, errorCode: 'RAW_UUID_FORBIDDEN', field: 'idempotencyKey' }
  }

  const existingReceipt = input.snapshot.pauseReceipts.find((r) => r.idempotencyKey === trimmedKey)
  if (existingReceipt) {
    return {
      ok: true,
      idempotentReplay: true,
      nextSnapshot: input.snapshot,
      receipt: existingReceipt,
      requestPayload: {
        scope: existingReceipt.scope,
        targetIdentifier: existingReceipt.targetIdentifier,
        reason: trimmedReason,
        idempotencyKey: existingReceipt.idempotencyKey,
        pausedRemainingSlots: existingReceipt.pausedRemainingSlots,
      },
    }
  }

  const pausedRemainingSlots = partition.matchedTenants.reduce((sum, t) => sum + t.remainingActiveSlots, 0)
  const excludedCancelledSlots = partition.matchedTenants.reduce((sum, t) => sum + t.cancelledByMerchantSlots, 0)
  const matchedKeys = new Set(partition.matchedTenants.map((t) => t.safeKey))

  const auditRef = nextDailyAuditRef(input.nowMs)
  const actionRef = toShortEntityRef(`${trimmedKey}:${auditRef}`, 'PAU')

  const receipt: AutomationPauseReceipt = {
    actionRef,
    auditRef,
    idempotencyKey: trimmedKey,
    scope: input.scope,
    targetIdentifier: partition.targetIdentifier,
    targetLabel: partition.targetLabel,
    affectedTenantCount: partition.matchedTenants.length,
    pausedRemainingSlots,
    excludedCancelledSlots,
    mandatoryPreResumeReview: true,
    initiatorStaffKey: toStaffIdentityKey(input.actorStaffId),
    initiatorLabel: toShortEntityRef(input.actorStaffId, 'STF'),
    pausedAtUtc8: formatMalaysiaDateTime(input.nowMs),
  }

  const nextTenants = input.snapshot.tenants.map((t) => (matchedKeys.has(t.safeKey) ? { ...t, automationPaused: true } : t))

  return {
    ok: true,
    idempotentReplay: false,
    nextSnapshot: {
      ...input.snapshot,
      tenants: nextTenants,
      pauseReceipts: [receipt, ...input.snapshot.pauseReceipts],
    },
    receipt,
    requestPayload: {
      scope: input.scope,
      targetIdentifier: partition.targetIdentifier,
      reason: trimmedReason,
      idempotencyKey: trimmedKey,
      pausedRemainingSlots,
    },
  }
}

export type ResumeSubmitField = 'role' | 'scope' | 'target' | 'tenants' | 'effectiveAt' | 'reason' | 'idempotencyKey'

export interface ScheduleDelayedResumeInput {
  readonly snapshot: AutomationControlSnapshot
  readonly actorStaffId: string
  readonly actorRole: string
  readonly scope: string
  readonly targetKey?: string
  readonly selectedTenantSafeKeys?: readonly string[]
  readonly effectiveAtInput: string | number
  readonly reason: string
  readonly idempotencyKey: string
  readonly nowMs: number
}

export type ScheduleDelayedResumeResult =
  | {
      readonly ok: true
      readonly nextSnapshot: AutomationControlSnapshot
      readonly record: DelayedResumeActionRecord
      readonly excludedBlockedTenantRefs: readonly string[]
      readonly requestPayload: {
        readonly reviewMode: 'DELAYED'
        readonly scope: AutomationScope
        readonly targetIdentifier: string
        readonly effectiveAt: string
        readonly reason: string
        readonly idempotencyKey: string
        readonly eligibleTenantRefs: readonly string[]
        readonly tenantSlotAllocations: readonly {
          readonly tenantRef: string
          readonly remainingActiveSlots: number
        }[]
        readonly totalRemainingActiveSlots: number
      }
    }
  | {
      readonly ok: false
      readonly errorCode: AutomationValidationErrorCode
      readonly field: ResumeSubmitField
    }

export function validateAndScheduleDelayedResume(input: ScheduleDelayedResumeInput): ScheduleDelayedResumeResult {
  if (!canRoleMutateAutomation(input.actorRole) || !input.snapshot.canWrite) {
    return { ok: false, errorCode: 'FORBIDDEN_READONLY_ROLE', field: 'role' }
  }
  if (!isValidAutomationScope(input.scope)) {
    return { ok: false, errorCode: 'INVALID_SCOPE', field: 'scope' }
  }

  const rawTarget = (input.targetKey ?? '').trim()
  if (rawTarget && containsRawUuid(rawTarget)) {
    return { ok: false, errorCode: 'RAW_UUID_FORBIDDEN', field: 'target' }
  }

  const partition = partitionTenantsForScope(input.snapshot, input.scope, rawTarget)
  if (!partition.targetValid) {
    return { ok: false, errorCode: 'TARGET_REQUIRED', field: 'target' }
  }

  const selectionSet = input.selectedTenantSafeKeys ? new Set(input.selectedTenantSafeKeys) : null
  const candidateTenants = selectionSet
    ? partition.matchedTenants.filter((t) => selectionSet.has(t.safeKey) || selectionSet.has(t.shortRef))
    : partition.matchedTenants

  // 硬拦截并强制剔除所有不合格租户（处于冻结、授权已撤销、违规处置中），绝不允许进入请求载荷
  const excludedBlockedTenantRefs = partition.blockedTenants.map((t) => t.shortRef)
  const eligibleSelectedTenants = candidateTenants.filter((t) => t.eligibility === 'ELIGIBLE')

  if (eligibleSelectedTenants.length === 0) {
    return { ok: false, errorCode: 'NO_ELIGIBLE_TENANTS', field: 'tenants' }
  }

  const effectiveAtMs = parseEffectiveAtInputToMs(input.effectiveAtInput)
  if (effectiveAtMs === null) {
    return { ok: false, errorCode: 'EFFECTIVE_AT_REQUIRED', field: 'effectiveAt' }
  }
  if (effectiveAtMs <= input.nowMs) {
    return { ok: false, errorCode: 'EFFECTIVE_AT_MUST_BE_FUTURE', field: 'effectiveAt' }
  }

  const trimmedReason = input.reason.trim()
  if (trimmedReason.length < MIN_STAFF_REASON_LENGTH) {
    return { ok: false, errorCode: 'RESUME_REASON_TOO_SHORT', field: 'reason' }
  }
  if (trimmedReason.length > MAX_REASON_LENGTH) {
    return { ok: false, errorCode: 'REASON_TOO_LONG', field: 'reason' }
  }
  if (containsRawUuid(trimmedReason)) {
    return { ok: false, errorCode: 'RAW_UUID_FORBIDDEN', field: 'reason' }
  }

  const trimmedKey = input.idempotencyKey.trim()
  if (!trimmedKey) {
    return { ok: false, errorCode: 'IDEMPOTENCY_KEY_REQUIRED', field: 'idempotencyKey' }
  }
  if (containsRawUuid(trimmedKey)) {
    return { ok: false, errorCode: 'RAW_UUID_FORBIDDEN', field: 'idempotencyKey' }
  }

  const allocations: TenantSlotAllocation[] = eligibleSelectedTenants.map((t) => ({
    tenantSafeKey: t.safeKey,
    tenantRef: t.shortRef,
    tenantName: t.tenantName,
    remainingActiveSlots: t.remainingActiveSlots,
  }))
  const totalRemainingActiveSlots = allocations.reduce((sum, a) => sum + a.remainingActiveSlots, 0)
  const effectiveAtIso = new Date(effectiveAtMs).toISOString()
  const auditRef = nextDailyAuditRef(input.nowMs)
  const actionRef = toShortEntityRef(`${trimmedKey}:${auditRef}`, 'RES')

  const record: DelayedResumeActionRecord = {
    actionRef,
    auditRef,
    idempotencyKey: trimmedKey,
    reviewMode: 'DELAYED',
    scope: input.scope,
    targetIdentifier: partition.targetIdentifier,
    eligibleTenantSafeKeys: allocations.map((a) => a.tenantSafeKey),
    eligibleTenantRefs: allocations.map((a) => a.tenantRef),
    excludedBlockedTenantRefs,
    tenantSlotAllocations: allocations,
    totalRemainingActiveSlots,
    resumedActiveSlots: 0,
    resurrectedCancelledSlots: 0,
    reason: trimmedReason,
    status: 'delayed_pending',
    effectiveAtMs,
    effectiveAtIso,
    effectiveAtUtc8: formatMalaysiaDateTime(effectiveAtMs),
    initiatorStaffKey: toStaffIdentityKey(input.actorStaffId),
    initiatorLabel: toShortEntityRef(input.actorStaffId, 'STF'),
    createdAtUtc8: formatMalaysiaDateTime(input.nowMs),
    cancelReason: null,
    cancelledByLabel: null,
    cancelledAtUtc8: null,
    executedAtUtc8: null,
    postReviewNote: null,
    postReviewerLabel: null,
    postReviewedAtUtc8: null,
    postReviewAuditRef: null,
  }

  return {
    ok: true,
    nextSnapshot: {
      ...input.snapshot,
      delayedResumes: [...input.snapshot.delayedResumes, record],
    },
    record,
    excludedBlockedTenantRefs,
    requestPayload: {
      reviewMode: 'DELAYED',
      scope: input.scope,
      targetIdentifier: partition.targetIdentifier,
      effectiveAt: effectiveAtIso,
      reason: trimmedReason,
      idempotencyKey: trimmedKey,
      eligibleTenantRefs: allocations.map((a) => a.tenantRef),
      tenantSlotAllocations: allocations.map((a) => ({
        tenantRef: a.tenantRef,
        remainingActiveSlots: a.remainingActiveSlots,
      })),
      totalRemainingActiveSlots,
    },
  }
}

export interface CancelDelayedResumeInput {
  readonly snapshot: AutomationControlSnapshot
  readonly actionRef: string
  readonly actorStaffId: string
  readonly actorRole: string
  readonly cancelReason: string
  readonly nowMs: number
}

export type CancelDelayedResumeResult =
  | {
      readonly ok: true
      readonly nextSnapshot: AutomationControlSnapshot
      readonly record: DelayedResumeActionRecord
      readonly requestPayload: {
        readonly actionRef: string
        readonly cancelReason: string
        readonly auditRef: string
      }
    }
  | {
      readonly ok: false
      readonly errorCode: AutomationValidationErrorCode
      readonly field: 'role' | 'action' | 'cancelReason'
    }

export function cancelDelayedResumeSchedule(input: CancelDelayedResumeInput): CancelDelayedResumeResult {
  if (!canRoleMutateAutomation(input.actorRole) || !input.snapshot.canWrite) {
    return { ok: false, errorCode: 'FORBIDDEN_READONLY_ROLE', field: 'role' }
  }
  const target = input.snapshot.delayedResumes.find((r) => r.actionRef === input.actionRef.trim())
  if (!target) {
    return { ok: false, errorCode: 'RESUME_ACTION_NOT_FOUND', field: 'action' }
  }
  if (target.status !== 'delayed_pending') {
    return { ok: false, errorCode: 'RESUME_NOT_CANCELLABLE', field: 'action' }
  }

  const trimmedReason = input.cancelReason.trim()
  if (trimmedReason.length < MIN_STAFF_REASON_LENGTH) {
    return { ok: false, errorCode: 'CANCEL_REASON_TOO_SHORT', field: 'cancelReason' }
  }
  if (trimmedReason.length > MAX_REASON_LENGTH) {
    return { ok: false, errorCode: 'REASON_TOO_LONG', field: 'cancelReason' }
  }
  if (containsRawUuid(trimmedReason)) {
    return { ok: false, errorCode: 'RAW_UUID_FORBIDDEN', field: 'cancelReason' }
  }

  const cancelAuditRef = nextDailyAuditRef(input.nowMs)
  const updatedRecord: DelayedResumeActionRecord = {
    ...target,
    status: 'cancelled',
    resumedActiveSlots: 0,
    cancelReason: trimmedReason,
    cancelledByLabel: toShortEntityRef(input.actorStaffId, 'STF'),
    cancelledAtUtc8: formatMalaysiaDateTime(input.nowMs),
  }

  return {
    ok: true,
    nextSnapshot: {
      ...input.snapshot,
      delayedResumes: input.snapshot.delayedResumes.map((r) => (r.actionRef === target.actionRef ? updatedRecord : r)),
    },
    record: updatedRecord,
    requestPayload: {
      actionRef: target.actionRef,
      cancelReason: trimmedReason,
      auditRef: cancelAuditRef,
    },
  }
}

export interface MatureDelayedResumeInput {
  readonly snapshot: AutomationControlSnapshot
  readonly actionRef: string
  readonly nowMs: number
}

export type MatureDelayedResumeResult =
  | {
      readonly ok: true
      readonly nextSnapshot: AutomationControlSnapshot
      readonly record: DelayedResumeActionRecord
    }
  | {
      readonly ok: false
      readonly errorCode: 'RESUME_ACTION_NOT_FOUND' | 'RESUME_ALREADY_CANCELLED' | 'RESUME_NOT_PENDING' | 'EFFECTIVE_TIME_NOT_REACHED'
    }

export function matureDelayedResumeById(input: MatureDelayedResumeInput): MatureDelayedResumeResult {
  const target = input.snapshot.delayedResumes.find((r) => r.actionRef === input.actionRef.trim())
  if (!target) {
    return { ok: false, errorCode: 'RESUME_ACTION_NOT_FOUND' }
  }
  if (target.status === 'cancelled') {
    return { ok: false, errorCode: 'RESUME_ALREADY_CANCELLED' }
  }
  if (target.status !== 'delayed_pending') {
    return { ok: false, errorCode: 'RESUME_NOT_PENDING' }
  }
  if (input.nowMs < target.effectiveAtMs) {
    return { ok: false, errorCode: 'EFFECTIVE_TIME_NOT_REACHED' }
  }

  const allowedKeys = new Set(target.eligibleTenantSafeKeys)
  let actualResumedSlots = 0
  const nextTenants = input.snapshot.tenants.map((t) => {
    // 二次防线：仅当租户在合格列表且在到期时刻依然为 ELIGIBLE 时才解除暂停，已撤单排期永远保持不复活
    if (allowedKeys.has(t.safeKey) && t.eligibility === 'ELIGIBLE') {
      actualResumedSlots += t.remainingActiveSlots
      return {
        ...t,
        automationPaused: false,
      }
    }
    return t
  })

  const updatedRecord: DelayedResumeActionRecord = {
    ...target,
    status: 'executed_pending_post_review',
    resumedActiveSlots: actualResumedSlots,
    resurrectedCancelledSlots: 0,
    executedAtUtc8: formatMalaysiaDateTime(input.nowMs),
  }

  return {
    ok: true,
    nextSnapshot: {
      ...input.snapshot,
      tenants: nextTenants,
      delayedResumes: input.snapshot.delayedResumes.map((r) => (r.actionRef === target.actionRef ? updatedRecord : r)),
    },
    record: updatedRecord,
  }
}

export interface CompletePostReviewInput {
  readonly snapshot: AutomationControlSnapshot
  readonly actionRef: string
  readonly reviewerStaffId: string
  readonly reviewerRole: string
  readonly reviewNote: string
  readonly nowMs: number
}

export type CompletePostReviewResult =
  | {
      readonly ok: true
      readonly nextSnapshot: AutomationControlSnapshot
      readonly record: DelayedResumeActionRecord
      readonly requestPayload: {
        readonly actionRef: string
        readonly reviewNote: string
        readonly auditRef: string
      }
    }
  | {
      readonly ok: false
      readonly errorCode: AutomationValidationErrorCode
      readonly code?: 'self_review_forbidden'
      readonly field: 'role' | 'action' | 'reviewNote'
    }

export function completeDelayedResumePostReview(input: CompletePostReviewInput): CompletePostReviewResult {
  if (!canRoleMutateAutomation(input.reviewerRole) || !input.snapshot.canWrite) {
    return { ok: false, errorCode: 'FORBIDDEN_READONLY_ROLE', field: 'role' }
  }
  const target = input.snapshot.delayedResumes.find((r) => r.actionRef === input.actionRef.trim())
  if (!target) {
    return { ok: false, errorCode: 'RESUME_ACTION_NOT_FOUND', field: 'action' }
  }
  if (target.status !== 'executed_pending_post_review') {
    return { ok: false, errorCode: 'POST_REVIEW_NOT_APPLICABLE', field: 'action' }
  }

  const reviewerKey = toStaffIdentityKey(input.reviewerStaffId)
  if (reviewerKey === target.initiatorStaffKey) {
    return {
      ok: false,
      errorCode: 'SELF_REVIEW_FORBIDDEN',
      code: 'self_review_forbidden',
      field: 'role',
    }
  }

  const trimmedNote = input.reviewNote.trim()
  if (trimmedNote.length < MIN_STAFF_REASON_LENGTH) {
    return { ok: false, errorCode: 'POST_REVIEW_NOTE_TOO_SHORT', field: 'reviewNote' }
  }
  if (trimmedNote.length > MAX_REASON_LENGTH) {
    return { ok: false, errorCode: 'REASON_TOO_LONG', field: 'reviewNote' }
  }
  if (containsRawUuid(trimmedNote)) {
    return { ok: false, errorCode: 'RAW_UUID_FORBIDDEN', field: 'reviewNote' }
  }

  const postReviewAuditRef = nextDailyAuditRef(input.nowMs)
  const updatedRecord: DelayedResumeActionRecord = {
    ...target,
    status: 'post_reviewed',
    postReviewNote: trimmedNote,
    postReviewerLabel: toShortEntityRef(input.reviewerStaffId, 'STF'),
    postReviewedAtUtc8: formatMalaysiaDateTime(input.nowMs),
    postReviewAuditRef,
  }

  return {
    ok: true,
    nextSnapshot: {
      ...input.snapshot,
      delayedResumes: input.snapshot.delayedResumes.map((r) => (r.actionRef === target.actionRef ? updatedRecord : r)),
    },
    record: updatedRecord,
    requestPayload: {
      actionRef: target.actionRef,
      reviewNote: trimmedNote,
      auditRef: postReviewAuditRef,
    },
  }
}

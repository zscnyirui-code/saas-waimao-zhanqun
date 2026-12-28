// 平台运营台租户停用跨五子系统删除编排、法律保全互斥拦截与数据保留策略纯同构领域模型（纯净 RSC 边界）：
// - 法律保全硬拦截：legalHoldActive === true 时一切跨系统删除与重试请求一律返回 legal_hold_blocked；
// - 外部边缘凭据未配置诚实降级：cdnConfigured === false 时 cdn_cache 绝不伪造 succeeded，强制钳制为 pending_external；
// - 部分失败与待外部执行红线：任一子系统处于 failed 或 pending_external 时整体状态严禁为 completed，仅允许针对 failed 子项单独重试；
// - 36 位原始内部长标识符确定性脱敏为短码，自由文本剥离电子邮箱、电话号码与 URL 查询串签名参数。

import { isRefUuid, toMerchantRef } from '@/app/merchant-ref'
import type zhMessages from './messages.zh-CN.json'

export type TenantOffboardMessages = typeof zhMessages

export const TENANT_OFFBOARD_SNAPSHOT_ENDPOINT = '/api/ops/tenant-offboard'

export const OFFBOARD_SUBSYSTEM_KEYS = ['database', 'object_storage', 'cdn_cache', 'social_grants', 'mail_queue'] as const
export type OffboardSubsystemKey = (typeof OFFBOARD_SUBSYSTEM_KEYS)[number]

export const OFFBOARD_SUBSYSTEM_STATUSES = ['pending', 'running', 'succeeded', 'failed', 'pending_external'] as const
export type OffboardSubsystemStatus = (typeof OFFBOARD_SUBSYSTEM_STATUSES)[number]

export const OFFBOARD_OVERALL_STATUSES = ['ready_to_purge', 'legal_hold_blocked', 'in_progress', 'partial_failed', 'pending_external', 'completed'] as const
export type OffboardOverallStatus = (typeof OFFBOARD_OVERALL_STATUSES)[number]

export type OpsOffboardViewState = 'loading' | 'empty' | 'forbidden' | 'not_connected' | 'error'
export type ShortOffboardPrefix = 'TNT' | 'OFB' | 'AUD' | 'STF' | 'EXP' | 'POL'
export type OffboardAuditFormMode = 'INITIAL_PURGE' | 'RETRY_FAILED_ONLY'
export type OffboardAuditField = 'ticketRef' | 'reason' | 'otpCode'

export type OffboardValidationErrorCode =
  | 'LEGAL_HOLD_BLOCKED'
  | 'FORBIDDEN_READONLY'
  | 'ALREADY_COMPLETED'
  | 'NO_FAILED_SUBSYSTEMS'
  | 'TICKET_REQUIRED'
  | 'TICKET_RAW_UUID'
  | 'REASON_TOO_SHORT'
  | 'REASON_TOO_LONG'
  | 'REASON_RAW_UUID'
  | 'OTP_INVALID'

export const MIN_AUDIT_TICKET_LENGTH = 4
export const MIN_AUDIT_REASON_LENGTH = 8
export const MAX_AUDIT_REASON_LENGTH = 2000
export const KUALA_LUMPUR_OFFSET_MS = 8 * 60 * 60 * 1000

const RAW_UUID_SINGLE_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i
const RAW_UUID_GLOBAL_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi
const EMAIL_GLOBAL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g
const INTL_PHONE_GLOBAL_RE = /\+\d{1,4}(?:[\s.-]?\d{1,8}){1,5}/g
const CONTINUOUS_PHONE_GLOBAL_RE = /\b\d{10,15}\b/g
const URL_QUERY_SECRET_RE = /\?[^\s)'"<>\]]+/g
const OTP_SIX_DIGITS_RE = /^\d{6}$/

export interface TenantOffboardFilterParams {
  readonly q: string
  readonly status: string
}

export interface OffboardSubsystemState {
  readonly key: OffboardSubsystemKey
  readonly status: OffboardSubsystemStatus
  readonly updatedAtUtc8: string | null
  readonly failureDetail: string | null
}

export interface OffboardCompletionReceipt {
  readonly receiptRef: string
  readonly completedAtUtc8: string
  readonly ticketRef: string
  readonly operatorShortRef: string
  readonly activeDataPurged: true
  readonly coldBackupRollingNoticeKey: 'rollingColdBackupNotice'
}

export interface TenantOffboardWorkflowItem {
  readonly safeKey: string
  readonly workflowShortRef: string
  readonly tenantShortRef: string
  readonly lookupId: string
  readonly merchantName: string
  readonly primaryDomain: string
  readonly deactivatedAtUtc8: string
  readonly coolingOffCompleted: boolean
  readonly legalHoldActive: boolean
  readonly legalHoldCaseRef: string | null
  readonly legalHoldReason: string | null
  readonly cdnConfigured: boolean
  readonly subsystems: readonly OffboardSubsystemState[]
  readonly overallStatus: OffboardOverallStatus
  readonly completionReceipt: OffboardCompletionReceipt | null
}

export interface RetentionPolicyRecord {
  readonly safeKey: string
  readonly policyCode: string
  readonly dataCategory: string
  readonly activePurgeSla: string
  readonly coldBackupRetentionDays: number
  readonly rollingPurgeRule: string
  readonly statutoryBasis: string
}

export interface UpcomingExpirationTask {
  readonly safeKey: string
  readonly taskShortRef: string
  readonly tenantShortRef: string
  readonly merchantName: string
  readonly dataScope: string
  readonly scheduledPurgeAtUtc8: string
  readonly remainingDays: number
  readonly legalHoldBlocked: boolean
}

export interface HistoricalDeletionAuditRecord {
  readonly safeKey: string
  readonly auditReceiptRef: string
  readonly tenantShortRef: string
  readonly merchantName: string
  readonly ticketRef: string
  readonly operatorShortRef: string
  readonly clearedSubsystemsCount: number
  readonly totalSubsystemsCount: number
  readonly outcomeStatus: 'completed' | 'partial_failed' | 'pending_external' | 'legal_hold_blocked'
  readonly executedAtUtc8: string
}

export interface TenantOffboardSnapshot {
  readonly canWrite: boolean
  readonly workflows: readonly TenantOffboardWorkflowItem[]
  readonly retentionPolicies: readonly RetentionPolicyRecord[]
  readonly upcomingExpirations: readonly UpcomingExpirationTask[]
  readonly deletionAuditLogs: readonly HistoricalDeletionAuditRecord[]
}

let receiptCounter = 0

function pad2(num: number): string {
  return String(num).padStart(2, '0')
}

function isPlainObject(val: unknown): val is Readonly<Record<string, unknown>> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val)
}

function fnv1aHash36(input: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(36).toUpperCase().padStart(6, '0').slice(-6)
}

function nextAuditReceiptRef(nowMs: number): string {
  receiptCounter = (receiptCounter + 1) % 10_000
  const shifted = new Date(nowMs + KUALA_LUMPUR_OFFSET_MS)
  const ymd = `${shifted.getUTCFullYear()}${pad2(shifted.getUTCMonth() + 1)}${pad2(shifted.getUTCDate())}`
  return `AUD-${ymd}-${String(receiptCounter).padStart(4, '0')}`
}

export function containsRawUuid(value: string): boolean {
  return RAW_UUID_SINGLE_RE.test(value)
}

export function toShortEntityRef(rawId: string, prefix: ShortOffboardPrefix = 'TNT'): string {
  const normalized = rawId.trim()
  if (prefix === 'TNT' && isRefUuid(normalized)) return toMerchantRef(normalized, 'TNT')
  if (!normalized) return `${prefix}-000000`
  if (/^(?:TNT|OFB|AUD|STF|EXP|POL)-[A-Z0-9-]{4,24}$/.test(normalized) && !containsRawUuid(normalized)) {
    return normalized
  }
  return `${prefix}-${fnv1aHash36(normalized)}`
}

export function toDomSafeKey(rawId: string, prefix = 'ofb'): string {
  return `${prefix}-${fnv1aHash36(rawId.trim()).toLowerCase()}`
}

export function scrubRawUuids(value: string, prefix: ShortOffboardPrefix = 'TNT'): string {
  return value.replace(RAW_UUID_GLOBAL_RE, (matched) => toShortEntityRef(matched, prefix))
}

export function scrubSensitiveText(value: string): string {
  if (!value) return ''
  return scrubRawUuids(value, 'TNT')
    .replace(URL_QUERY_SECRET_RE, '')
    .replace(EMAIL_GLOBAL_RE, '[redacted]')
    .replace(INTL_PHONE_GLOBAL_RE, '[redacted]')
    .replace(CONTINUOUS_PHONE_GLOBAL_RE, '[redacted]')
    .trim()
}

export function formatMalaysiaDateTime(input: number | string): string {
  const ms = typeof input === 'number' ? input : Date.parse(input)
  if (!Number.isFinite(ms)) return '—'
  const shifted = new Date(ms + KUALA_LUMPUR_OFFSET_MS)
  const yyyy = shifted.getUTCFullYear()
  const mm = pad2(shifted.getUTCMonth() + 1)
  const dd = pad2(shifted.getUTCDate())
  const hh = pad2(shifted.getUTCHours())
  const mi = pad2(shifted.getUTCMinutes())
  const ss = pad2(shifted.getUTCSeconds())
  return `${yyyy}-${mm}-${dd} ${hh}:${mi}:${ss} UTC+8`
}

export function parseExplicitOffboardViewState(raw?: string | string[]): OpsOffboardViewState | null {
  const candidate = (Array.isArray(raw) ? raw[0] : raw)?.trim()
  if (candidate === 'loading' || candidate === 'empty' || candidate === 'forbidden' || candidate === 'not_connected' || candidate === 'error') {
    return candidate
  }
  return null
}

export function isReadonlyOpsRole(role: string): boolean {
  const normalized = role.trim().toUpperCase()
  if (!normalized) return true
  return normalized === 'REVIEWER' || normalized === 'OPS_READONLY' || normalized === 'READONLY' || normalized === 'AUDITOR'
}

function isOffboardSubsystemKey(val: unknown): val is OffboardSubsystemKey {
  return typeof val === 'string' && (OFFBOARD_SUBSYSTEM_KEYS as readonly string[]).includes(val)
}

function parseSubsystemStatus(val: unknown): OffboardSubsystemStatus {
  if (typeof val === 'string' && (OFFBOARD_SUBSYSTEM_STATUSES as readonly string[]).includes(val)) {
    return val as OffboardSubsystemStatus
  }
  return 'pending'
}

/**
 * 归一化五子系统清理状态列表：
 * - 固定按 database / object_storage / cdn_cache / social_grants / mail_queue 五项顺序输出；
 * - 硬性规则 2：当 cdnConfigured === false 时，cdn_cache 绝不允许被标记为 succeeded，一律诚实钳制为 pending_external。
 */
export function normalizeSubsystemsForWorkflow(input: {
  readonly rawSubsystems?: unknown
  readonly cdnConfigured: boolean
  readonly purgeAttempted?: boolean
}): readonly OffboardSubsystemState[] {
  const byKey = new Map<OffboardSubsystemKey, OffboardSubsystemState>()
  if (Array.isArray(input.rawSubsystems)) {
    for (const entry of input.rawSubsystems) {
      if (!isPlainObject(entry) || !isOffboardSubsystemKey(entry.key)) continue
      let status = parseSubsystemStatus(entry.status)
      if (entry.key === 'cdn_cache' && !input.cdnConfigured && status === 'succeeded') {
        status = 'pending_external'
      }
      const rawUpdated = typeof entry.updatedAt === 'string' && entry.updatedAt.trim() ? formatMalaysiaDateTime(entry.updatedAt) : null
      const rawFailure =
        status === 'failed' && typeof entry.failureDetail === 'string' && entry.failureDetail.trim() ? scrubSensitiveText(entry.failureDetail) : null
      byKey.set(entry.key, {
        key: entry.key,
        status,
        updatedAtUtc8: rawUpdated === '—' ? null : rawUpdated,
        failureDetail: rawFailure,
      })
    }
  }

  return OFFBOARD_SUBSYSTEM_KEYS.map((key) => {
    const existing = byKey.get(key)
    if (existing) {
      if (key === 'cdn_cache' && !input.cdnConfigured && (existing.status === 'succeeded' || input.purgeAttempted)) {
        return {
          ...existing,
          status: 'pending_external',
          failureDetail: null,
        }
      }
      return existing
    }
    if (key === 'cdn_cache' && !input.cdnConfigured && input.purgeAttempted) {
      return {
        key,
        status: 'pending_external',
        updatedAtUtc8: null,
        failureDetail: null,
      }
    }
    return {
      key,
      status: 'pending',
      updatedAtUtc8: null,
      failureDetail: null,
    }
  })
}

/**
 * 推导清理单整体状态：
 * - 硬性规则 1：legalHoldActive === true -> 始终为 legal_hold_blocked；
 * - 硬性规则 2 & 3：任一子系统为 failed 或 pending_external（含 cdnConfigured === false 情况）时，整体状态严禁为 completed。
 */
export function deriveOverallOffboardStatus(input: {
  readonly legalHoldActive: boolean
  readonly cdnConfigured: boolean
  readonly subsystems: readonly OffboardSubsystemState[]
}): OffboardOverallStatus {
  if (input.legalHoldActive) {
    return 'legal_hold_blocked'
  }

  const normalized = input.subsystems.map((sub) =>
    sub.key === 'cdn_cache' && !input.cdnConfigured && sub.status === 'succeeded' ? { ...sub, status: 'pending_external' as const } : sub,
  )

  if (normalized.some((sub) => sub.status === 'failed')) {
    return 'partial_failed'
  }
  if (normalized.some((sub) => sub.status === 'running')) {
    return 'in_progress'
  }
  if (normalized.some((sub) => sub.status === 'pending_external')) {
    return 'pending_external'
  }
  if (normalized.length === OFFBOARD_SUBSYSTEM_KEYS.length && normalized.every((sub) => sub.status === 'succeeded') && input.cdnConfigured) {
    return 'completed'
  }
  if (normalized.some((sub) => sub.status === 'succeeded')) {
    return 'in_progress'
  }
  return 'ready_to_purge'
}

export function evaluateLegalHoldGuard(workflow: Pick<TenantOffboardWorkflowItem, 'legalHoldActive' | 'legalHoldCaseRef' | 'legalHoldReason'>):
  | { readonly allowed: true }
  | {
      readonly allowed: false
      readonly code: 'legal_hold_blocked'
      readonly legalHoldCaseRef: string | null
      readonly legalHoldReason: string | null
    } {
  if (workflow.legalHoldActive) {
    return {
      allowed: false,
      code: 'legal_hold_blocked',
      legalHoldCaseRef: workflow.legalHoldCaseRef,
      legalHoldReason: workflow.legalHoldReason,
    }
  }
  return { allowed: true }
}

export function getRetryableFailedSubsystems(workflow: Pick<TenantOffboardWorkflowItem, 'legalHoldActive' | 'subsystems'>): readonly OffboardSubsystemKey[] {
  if (workflow.legalHoldActive) return []
  const failedSet = new Set(workflow.subsystems.filter((sub) => sub.status === 'failed').map((sub) => sub.key))
  return OFFBOARD_SUBSYSTEM_KEYS.filter((key) => failedSet.has(key))
}

export function buildOffboardSnapshotUrl(filters?: Partial<TenantOffboardFilterParams>): string {
  const params = new URLSearchParams()
  const q = filters?.q?.trim() ?? ''
  const status = filters?.status?.trim() ?? 'ALL'
  if (q) params.set('q', q)
  if (status && status !== 'ALL') params.set('status', status)
  const qs = params.toString()
  return qs ? `${TENANT_OFFBOARD_SNAPSHOT_ENDPOINT}?${qs}` : TENANT_OFFBOARD_SNAPSHOT_ENDPOINT
}

export function buildOffboardPurgeUrl(lookupId: string): string {
  return `${TENANT_OFFBOARD_SNAPSHOT_ENDPOINT}/${encodeURIComponent(lookupId.trim())}/purge`
}

export function buildOffboardRetryUrl(lookupId: string): string {
  return `${TENANT_OFFBOARD_SNAPSHOT_ENDPOINT}/${encodeURIComponent(lookupId.trim())}/retry-failed`
}

export function classifyOffboardHttpFailure(status: number): { readonly state: OpsOffboardViewState; readonly httpStatus: number } {
  if (status === 401 || status === 403) {
    return { state: 'forbidden', httpStatus: status }
  }
  if (status === 404 || status === 501) {
    return { state: 'not_connected', httpStatus: status }
  }
  return { state: 'error', httpStatus: status }
}

export function validateOffboardExecutionRequest(input: {
  readonly workflow: TenantOffboardWorkflowItem
  readonly mode: OffboardAuditFormMode
  readonly canWrite: boolean
  readonly actorRole: string
  readonly ticketRef: string
  readonly reason: string
  readonly otpCode: string
  readonly idempotencyKey: string
}):
  | {
      readonly ok: true
      readonly code: 'ready'
      readonly endpoint: string
      readonly payload: {
        readonly mode: OffboardAuditFormMode
        readonly targetSubsystems: readonly OffboardSubsystemKey[]
        readonly ticketRef: string
        readonly reason: string
        readonly otpCode: string
        readonly idempotencyKey: string
      }
    }
  | {
      readonly ok: false
      readonly code: 'legal_hold_blocked' | 'forbidden_readonly' | 'validation_failed'
      readonly errorCode: OffboardValidationErrorCode
      readonly field?: OffboardAuditField
    } {
  const holdGuard = evaluateLegalHoldGuard(input.workflow)
  if (!holdGuard.allowed) {
    return {
      ok: false,
      code: 'legal_hold_blocked',
      errorCode: 'LEGAL_HOLD_BLOCKED',
    }
  }

  if (!input.canWrite || isReadonlyOpsRole(input.actorRole)) {
    return {
      ok: false,
      code: 'forbidden_readonly',
      errorCode: 'FORBIDDEN_READONLY',
    }
  }

  if (input.workflow.overallStatus === 'completed') {
    return {
      ok: false,
      code: 'validation_failed',
      errorCode: 'ALREADY_COMPLETED',
    }
  }

  const targetSubsystems: readonly OffboardSubsystemKey[] =
    input.mode === 'RETRY_FAILED_ONLY' ? getRetryableFailedSubsystems(input.workflow) : [...OFFBOARD_SUBSYSTEM_KEYS]

  if (targetSubsystems.length === 0) {
    return {
      ok: false,
      code: 'validation_failed',
      errorCode: 'NO_FAILED_SUBSYSTEMS',
    }
  }

  const trimmedTicket = input.ticketRef.trim()
  if (trimmedTicket.length < MIN_AUDIT_TICKET_LENGTH) {
    return {
      ok: false,
      code: 'validation_failed',
      errorCode: 'TICKET_REQUIRED',
      field: 'ticketRef',
    }
  }
  if (containsRawUuid(trimmedTicket)) {
    return {
      ok: false,
      code: 'validation_failed',
      errorCode: 'TICKET_RAW_UUID',
      field: 'ticketRef',
    }
  }

  const trimmedReason = input.reason.trim()
  if (trimmedReason.length < MIN_AUDIT_REASON_LENGTH) {
    return {
      ok: false,
      code: 'validation_failed',
      errorCode: 'REASON_TOO_SHORT',
      field: 'reason',
    }
  }
  if (trimmedReason.length > MAX_AUDIT_REASON_LENGTH) {
    return {
      ok: false,
      code: 'validation_failed',
      errorCode: 'REASON_TOO_LONG',
      field: 'reason',
    }
  }
  if (containsRawUuid(trimmedReason)) {
    return {
      ok: false,
      code: 'validation_failed',
      errorCode: 'REASON_RAW_UUID',
      field: 'reason',
    }
  }

  const trimmedOtp = input.otpCode.trim()
  if (!OTP_SIX_DIGITS_RE.test(trimmedOtp)) {
    return {
      ok: false,
      code: 'validation_failed',
      errorCode: 'OTP_INVALID',
      field: 'otpCode',
    }
  }

  const endpoint = input.mode === 'RETRY_FAILED_ONLY' ? buildOffboardRetryUrl(input.workflow.lookupId) : buildOffboardPurgeUrl(input.workflow.lookupId)

  return {
    ok: true,
    code: 'ready',
    endpoint,
    payload: {
      mode: input.mode,
      targetSubsystems,
      ticketRef: scrubSensitiveText(trimmedTicket),
      reason: scrubSensitiveText(trimmedReason),
      otpCode: trimmedOtp,
      idempotencyKey: scrubRawUuids(input.idempotencyKey.trim(), 'OFB'),
    },
  }
}

export function applyOffboardExecutionResponse(input: {
  readonly workflow: TenantOffboardWorkflowItem
  readonly rawResponse: unknown
  readonly mode: OffboardAuditFormMode
  readonly ticketRef: string
  readonly actorStaffId: string
  readonly nowMs: number
}): TenantOffboardWorkflowItem {
  if (input.workflow.legalHoldActive) {
    return {
      ...input.workflow,
      overallStatus: 'legal_hold_blocked',
      completionReceipt: null,
    }
  }

  const incomingMap = new Map<OffboardSubsystemKey, OffboardSubsystemState>()
  const respObj = isPlainObject(input.rawResponse) ? input.rawResponse : {}
  if (Array.isArray(respObj.subsystems)) {
    for (const item of respObj.subsystems) {
      if (!isPlainObject(item) || !isOffboardSubsystemKey(item.key)) continue
      let status = parseSubsystemStatus(item.status)
      if (item.key === 'cdn_cache' && !input.workflow.cdnConfigured && status === 'succeeded') {
        status = 'pending_external'
      }
      const formattedTs =
        typeof item.updatedAt === 'string' && item.updatedAt.trim() ? formatMalaysiaDateTime(item.updatedAt) : formatMalaysiaDateTime(input.nowMs)
      const failureDetail =
        status === 'failed' && typeof item.failureDetail === 'string' && item.failureDetail.trim() ? scrubSensitiveText(item.failureDetail) : null
      incomingMap.set(item.key, {
        key: item.key,
        status,
        updatedAtUtc8: formattedTs === '—' ? formatMalaysiaDateTime(input.nowMs) : formattedTs,
        failureDetail,
      })
    }
  }

  const nextSubsystems: readonly OffboardSubsystemState[] = OFFBOARD_SUBSYSTEM_KEYS.map((key) => {
    const prev = input.workflow.subsystems.find((sub) => sub.key === key) ?? {
      key,
      status: 'pending' as const,
      updatedAtUtc8: null,
      failureDetail: null,
    }

    if (input.mode === 'RETRY_FAILED_ONLY' && prev.status !== 'failed') {
      if (key === 'cdn_cache' && !input.workflow.cdnConfigured && prev.status === 'succeeded') {
        return { ...prev, status: 'pending_external', failureDetail: null }
      }
      return prev
    }

    const incoming = incomingMap.get(key)
    if (incoming) {
      if (key === 'cdn_cache' && !input.workflow.cdnConfigured && incoming.status !== 'failed') {
        return {
          ...incoming,
          status: 'pending_external',
          failureDetail: null,
        }
      }
      return incoming
    }

    if (key === 'cdn_cache' && !input.workflow.cdnConfigured && input.mode === 'INITIAL_PURGE') {
      return {
        key,
        status: 'pending_external',
        updatedAtUtc8: formatMalaysiaDateTime(input.nowMs),
        failureDetail: null,
      }
    }

    return prev
  })

  const nextOverall = deriveOverallOffboardStatus({
    legalHoldActive: input.workflow.legalHoldActive,
    cdnConfigured: input.workflow.cdnConfigured,
    subsystems: nextSubsystems,
  })

  let completionReceipt: OffboardCompletionReceipt | null = null
  if (nextOverall === 'completed') {
    const rawReceiptRef = typeof respObj.receiptRef === 'string' && respObj.receiptRef.trim() ? respObj.receiptRef.trim() : ''
    completionReceipt = {
      receiptRef: rawReceiptRef ? toShortEntityRef(rawReceiptRef, 'AUD') : nextAuditReceiptRef(input.nowMs),
      completedAtUtc8: formatMalaysiaDateTime(input.nowMs),
      ticketRef: scrubSensitiveText(input.ticketRef.trim()),
      operatorShortRef: toShortEntityRef(input.actorStaffId, 'STF'),
      activeDataPurged: true,
      coldBackupRollingNoticeKey: 'rollingColdBackupNotice',
    }
  }

  return {
    ...input.workflow,
    subsystems: nextSubsystems,
    overallStatus: nextOverall,
    completionReceipt,
  }
}

export function parseTenantOffboardSnapshotPayload(raw: unknown): { readonly ok: true; readonly snapshot: TenantOffboardSnapshot } | { readonly ok: false } {
  if (!isPlainObject(raw) || !Array.isArray(raw.workflows)) {
    return { ok: false }
  }

  const canWrite = raw.canWrite !== false

  const workflows: TenantOffboardWorkflowItem[] = []
  for (const entry of raw.workflows) {
    if (!isPlainObject(entry)) continue
    const rawWorkflowId = typeof entry.workflowId === 'string' ? entry.workflowId.trim() : ''
    const rawTenantId = typeof entry.tenantId === 'string' ? entry.tenantId.trim() : ''
    if (!rawWorkflowId && !rawTenantId) continue

    const seedId = rawWorkflowId || rawTenantId
    const workflowShortRef = toShortEntityRef(seedId, 'OFB')
    const tenantShortRef = toShortEntityRef(rawTenantId || seedId, 'TNT')
    const safeKey = toDomSafeKey(seedId, 'ofb')
    const merchantName = typeof entry.merchantName === 'string' && entry.merchantName.trim() ? scrubSensitiveText(entry.merchantName) : tenantShortRef
    const primaryDomain = typeof entry.primaryDomain === 'string' && entry.primaryDomain.trim() ? scrubSensitiveText(entry.primaryDomain) : '—'
    const deactivatedAtUtc8 = typeof entry.deactivatedAt === 'string' && entry.deactivatedAt.trim() ? formatMalaysiaDateTime(entry.deactivatedAt) : '—'
    const coolingOffCompleted = entry.coolingOffCompleted !== false
    const legalHoldActive = entry.legalHoldActive === true
    const legalHoldCaseRef =
      legalHoldActive && typeof entry.legalHoldCaseRef === 'string' && entry.legalHoldCaseRef.trim() ? scrubSensitiveText(entry.legalHoldCaseRef) : null
    const legalHoldReason =
      legalHoldActive && typeof entry.legalHoldReason === 'string' && entry.legalHoldReason.trim() ? scrubSensitiveText(entry.legalHoldReason) : null
    const cdnConfigured = entry.cdnConfigured !== false

    const subsystems = normalizeSubsystemsForWorkflow({
      rawSubsystems: entry.subsystems,
      cdnConfigured,
    })

    const overallStatus = deriveOverallOffboardStatus({
      legalHoldActive,
      cdnConfigured,
      subsystems,
    })

    let completionReceipt: OffboardCompletionReceipt | null = null
    if (overallStatus === 'completed' && isPlainObject(entry.completionReceipt)) {
      const rc = entry.completionReceipt
      const rawRef = typeof rc.receiptRef === 'string' && rc.receiptRef.trim() ? rc.receiptRef.trim() : seedId
      completionReceipt = {
        receiptRef: toShortEntityRef(rawRef, 'AUD'),
        completedAtUtc8: typeof rc.completedAt === 'string' && rc.completedAt.trim() ? formatMalaysiaDateTime(rc.completedAt) : deactivatedAtUtc8,
        ticketRef: typeof rc.ticketRef === 'string' && rc.ticketRef.trim() ? scrubSensitiveText(rc.ticketRef) : 'OPS-VERIFIED',
        operatorShortRef: typeof rc.operatorStaffId === 'string' && rc.operatorStaffId.trim() ? toShortEntityRef(rc.operatorStaffId, 'STF') : 'STF-SYSTEM',
        activeDataPurged: true,
        coldBackupRollingNoticeKey: 'rollingColdBackupNotice',
      }
    }

    workflows.push({
      safeKey,
      workflowShortRef,
      tenantShortRef,
      lookupId: workflowShortRef,
      merchantName,
      primaryDomain,
      deactivatedAtUtc8,
      coolingOffCompleted,
      legalHoldActive,
      legalHoldCaseRef,
      legalHoldReason,
      cdnConfigured,
      subsystems,
      overallStatus,
      completionReceipt,
    })
  }

  const retentionPolicies: RetentionPolicyRecord[] = []
  if (Array.isArray(raw.retentionPolicies)) {
    for (const item of raw.retentionPolicies) {
      if (!isPlainObject(item)) continue
      const rawCode = typeof item.policyCode === 'string' && item.policyCode.trim() ? item.policyCode.trim() : ''
      if (!rawCode) continue
      const policyCode = containsRawUuid(rawCode) ? toShortEntityRef(rawCode, 'POL') : scrubSensitiveText(rawCode)
      const dataCategory = typeof item.dataCategory === 'string' && item.dataCategory.trim() ? scrubSensitiveText(item.dataCategory) : 'general'
      const activePurgeSla = typeof item.activePurgeSla === 'string' && item.activePurgeSla.trim() ? scrubSensitiveText(item.activePurgeSla) : '—'
      const coldBackupRetentionDays =
        typeof item.coldBackupRetentionDays === 'number' && Number.isFinite(item.coldBackupRetentionDays) && item.coldBackupRetentionDays >= 0
          ? Math.trunc(item.coldBackupRetentionDays)
          : 90
      const rollingPurgeRule = typeof item.rollingPurgeRule === 'string' && item.rollingPurgeRule.trim() ? scrubSensitiveText(item.rollingPurgeRule) : '—'
      const statutoryBasis = typeof item.statutoryBasis === 'string' && item.statutoryBasis.trim() ? scrubSensitiveText(item.statutoryBasis) : '—'

      retentionPolicies.push({
        safeKey: toDomSafeKey(policyCode, 'pol'),
        policyCode,
        dataCategory,
        activePurgeSla,
        coldBackupRetentionDays,
        rollingPurgeRule,
        statutoryBasis,
      })
    }
  }

  const upcomingExpirations: UpcomingExpirationTask[] = []
  if (Array.isArray(raw.upcomingExpirations)) {
    for (const item of raw.upcomingExpirations) {
      if (!isPlainObject(item)) continue
      const rawTaskId = typeof item.taskId === 'string' ? item.taskId.trim() : ''
      const rawTenantId = typeof item.tenantId === 'string' ? item.tenantId.trim() : ''
      if (!rawTaskId && !rawTenantId) continue
      const seed = rawTaskId || rawTenantId
      const taskShortRef = toShortEntityRef(seed, 'EXP')
      const tenantShortRef = toShortEntityRef(rawTenantId || seed, 'TNT')
      const merchantName = typeof item.merchantName === 'string' && item.merchantName.trim() ? scrubSensitiveText(item.merchantName) : tenantShortRef
      const dataScope = typeof item.dataScope === 'string' && item.dataScope.trim() ? scrubSensitiveText(item.dataScope) : '—'
      const scheduledPurgeAtUtc8 =
        typeof item.scheduledPurgeAt === 'string' && item.scheduledPurgeAt.trim() ? formatMalaysiaDateTime(item.scheduledPurgeAt) : '—'
      const remainingDays = typeof item.remainingDays === 'number' && Number.isFinite(item.remainingDays) ? Math.max(0, Math.trunc(item.remainingDays)) : 0

      upcomingExpirations.push({
        safeKey: toDomSafeKey(seed, 'exp'),
        taskShortRef,
        tenantShortRef,
        merchantName,
        dataScope,
        scheduledPurgeAtUtc8,
        remainingDays,
        legalHoldBlocked: item.legalHoldBlocked === true,
      })
    }
  }

  const deletionAuditLogs: HistoricalDeletionAuditRecord[] = []
  if (Array.isArray(raw.deletionAuditLogs)) {
    for (const item of raw.deletionAuditLogs) {
      if (!isPlainObject(item)) continue
      const rawAuditId = typeof item.auditId === 'string' ? item.auditId.trim() : ''
      const rawTenantId = typeof item.tenantId === 'string' ? item.tenantId.trim() : ''
      if (!rawAuditId && !rawTenantId) continue
      const seed = rawAuditId || rawTenantId
      const auditReceiptRef = toShortEntityRef(seed, 'AUD')
      const tenantShortRef = toShortEntityRef(rawTenantId || seed, 'TNT')
      const merchantName = typeof item.merchantName === 'string' && item.merchantName.trim() ? scrubSensitiveText(item.merchantName) : tenantShortRef
      const ticketRef = typeof item.ticketRef === 'string' && item.ticketRef.trim() ? scrubSensitiveText(item.ticketRef) : 'OPS-RECORD'
      const operatorShortRef =
        typeof item.operatorStaffId === 'string' && item.operatorStaffId.trim() ? toShortEntityRef(item.operatorStaffId, 'STF') : 'STF-000000'
      const totalSubsystemsCount =
        typeof item.totalSubsystemsCount === 'number' && Number.isFinite(item.totalSubsystemsCount) && item.totalSubsystemsCount > 0
          ? Math.trunc(item.totalSubsystemsCount)
          : OFFBOARD_SUBSYSTEM_KEYS.length
      const clearedSubsystemsCount =
        typeof item.clearedSubsystemsCount === 'number' && Number.isFinite(item.clearedSubsystemsCount)
          ? Math.min(totalSubsystemsCount, Math.max(0, Math.trunc(item.clearedSubsystemsCount)))
          : 0
      const rawOutcome = item.outcomeStatus
      const outcomeStatus: HistoricalDeletionAuditRecord['outcomeStatus'] =
        rawOutcome === 'completed' || rawOutcome === 'partial_failed' || rawOutcome === 'pending_external' || rawOutcome === 'legal_hold_blocked'
          ? rawOutcome
          : 'partial_failed'
      const executedAtUtc8 = typeof item.executedAt === 'string' && item.executedAt.trim() ? formatMalaysiaDateTime(item.executedAt) : '—'

      deletionAuditLogs.push({
        safeKey: toDomSafeKey(seed, 'aud'),
        auditReceiptRef,
        tenantShortRef,
        merchantName,
        ticketRef,
        operatorShortRef,
        clearedSubsystemsCount,
        totalSubsystemsCount,
        outcomeStatus,
        executedAtUtc8,
      })
    }
  }

  return {
    ok: true,
    snapshot: {
      canWrite,
      workflows,
      retentionPolicies,
      upcomingExpirations,
      deletionAuditLogs,
    },
  }
}

export function filterOffboardWorkflows(
  workflows: readonly TenantOffboardWorkflowItem[],
  filters: TenantOffboardFilterParams,
): readonly TenantOffboardWorkflowItem[] {
  const qLower = filters.q.trim().toLowerCase()
  const targetStatus = filters.status.trim()

  return workflows.filter((item) => {
    if (targetStatus && targetStatus !== 'ALL' && item.overallStatus !== targetStatus) {
      return false
    }
    if (!qLower) return true
    return (
      item.merchantName.toLowerCase().includes(qLower) ||
      item.primaryDomain.toLowerCase().includes(qLower) ||
      item.tenantShortRef.toLowerCase().includes(qLower) ||
      item.workflowShortRef.toLowerCase().includes(qLower)
    )
  })
}

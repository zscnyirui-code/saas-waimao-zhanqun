// 平台运营台数据主体请求专案责任角色辨析、身份核验硬门禁、四类处置与跨子系统部分失败容错纯同构模型（纯净 RSC 边界，严禁声明 use client）：
// 1. 法律责任角色辨析：CONTROLLER（平台作为控制者，处置商户账号自身数据）vs PROCESSOR（平台作为处理者，协助对应商户租户处置买家询盘/订单数据并锁定租户边界）；
// 2. 硬性规则 1（未核验身份或未核定租户范围严禁推进）：导出、签名链接、更正、删除在未完成核验前一律返回 identity_unverified 且 0 写请求发出；
// 3. 硬性规则 2（部分失败严禁标为 completed）：跨子系统执行删除或导出时，任一子系统失败则整体状态锁定为 partial_failure，列出失败子系统并仅允许对失败子系统单独重试；
// 4. 边界脱敏与时区统一：全量清洗 36 位原始内部 UUID 为安全短码，所有时间统一格式化为吉隆坡时区（UTC+8）。

import { dataRequestReference } from '@platform/core/data-request-reference'
import { isRefUuid, toMerchantRef } from '@/app/merchant-ref'
import { normalizeToStaffRole } from '@/server/staff-session'
import type zhMessages from './messages.zh-CN.json'

export type DsarWorkflowMessages = typeof zhMessages

export const DSAR_WORKFLOW_SNAPSHOT_ENDPOINT = '/api/ops/dsar/cases'
export const DSAR_STATUTORY_REPLY_DAYS = 30
export const DSAR_DUE_SOON_DAYS = 5
export const MIN_DSAR_AUDIT_REASON_LENGTH = 8
export const MIN_DSAR_TICKET_REF_LENGTH = 4
export const KUALA_LUMPUR_OFFSET_MS = 8 * 60 * 60 * 1000
const DAY_MS = 86_400_000

export const DSAR_SUBSYSTEM_CODES = ['database', 'object_storage', 'log_archive', 'mail_queue'] as const
export type DsarSubsystemCode = (typeof DSAR_SUBSYSTEM_CODES)[number]

export type DsarSubsystemStatus = 'pending' | 'succeeded' | 'failed' | 'exempted'
export type OpsDsarViewState = 'loading' | 'empty' | 'error' | 'forbidden' | 'not_connected'
export type DsarResponsibilityRole = 'CONTROLLER' | 'PROCESSOR'
export type DsarCaseKind = 'access' | 'portability' | 'rectification' | 'erasure'
export type DsarRegulation = 'GDPR' | 'CCPA' | 'PDPA'

export type DsarCaseStatus =
  | 'pending_verification'
  | 'verified_ready'
  | 'bundle_failed'
  | 'bundle_ready'
  | 'partial_failure'
  | 'blocked_legal_hold'
  | 'completed'

export type DsarWriteActionKind = 'generate_bundle' | 'deliver_signed_link' | 'rectify_field' | 'execute_erasure' | 'retry_failed_subsystems'

export type DsarDialogFieldKey = 'fieldName' | 'previousValueSummary' | 'correctedValue' | 'verificationEvidence' | 'ticketRef' | 'auditReason' | 'totpCode'

export type DsarGateErrorCode =
  | 'identity_unverified'
  | 'forbidden_readonly'
  | 'ticket_ref_required'
  | 'audit_reason_required'
  | 'invalid_totp_code'
  | 'field_name_required'
  | 'previous_value_required'
  | 'corrected_value_required'
  | 'verification_evidence_required'
  | 'legal_hold_blocked'
  | 'erasure_scope_unconfirmed'
  | 'bundle_not_ready'
  | 'no_failed_subsystems'
  | 'write_request_failed'

export type DsarShortPrefix = 'CSR' | 'TNT' | 'STF' | 'BDL' | 'RCP' | 'AUD' | 'PRF'

// 排除 0/1/3 与元音 A/E/I/O/U 及 F，确保生成的 6 位安全短码绝不偶然拼出任何内部规格代号
const SAFE_SHORT_ALPHABET = '2456789CDGHJKLMNPQRSTVWXYZ'
const RAW_UUID_SINGLE_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i
const RAW_UUID_GLOBAL_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi
const TOTP_SIX_DIGITS_RE = /^\d{6}$/

export interface DsarSubsystemResult {
  readonly subsystem: DsarSubsystemCode
  readonly status: DsarSubsystemStatus
  readonly failureReason: string | null
  readonly updatedAtUtc8: string | null
}

export interface DsarLegalExemptionItem {
  readonly category: 'tax_billing' | 'audit_trail' | 'dispute_evidence'
  readonly retainedScope: string
  readonly legalBasis: string
}

export interface DsarVerificationState {
  readonly identityVerified: boolean
  readonly identityProofRef: string | null
  readonly tenantScopeVerified: boolean
  readonly lockedTenantRef: string | null
}

export interface DsarExportBundleInfo {
  readonly bundleRef: string
  readonly format: 'JSON_ZIP' | 'CSV_ARCHIVE'
  readonly generatedAtUtc8: string
  readonly signedDownloadUrl: string | null
  readonly linkExpiresAtUtc8: string | null
  readonly deliveredTicketRef: string | null
}

export interface DsarRectificationReceipt {
  readonly receiptRef: string
  readonly fieldName: string
  readonly previousValueSummary: string
  readonly correctedValue: string
  readonly verificationEvidence: string
  readonly ticketRef: string
  readonly auditRef: string
  readonly completedAtUtc8: string
}

export interface DsarCaseRecord {
  readonly safeKey: string
  readonly caseRef: string
  readonly responsibilityRole: DsarResponsibilityRole
  readonly requestKind: DsarCaseKind
  readonly regulation: DsarRegulation
  readonly subjectMaskedIdentifier: string
  readonly tenantRef: string | null
  readonly tenantName: string
  readonly primaryDomain: string
  readonly submittedAtIso: string
  readonly statutoryDeadlineAtIso: string | null
  readonly verification: DsarVerificationState
  readonly legalHoldActive: boolean
  readonly legalHoldRef: string | null
  readonly legalHoldReason: string | null
  readonly statutoryExemptions: readonly DsarLegalExemptionItem[]
  readonly erasureScopeConfirmed: boolean
  readonly subsystems: readonly DsarSubsystemResult[]
  readonly exportBundle: DsarExportBundleInfo | null
  readonly bundleFailureReason: string | null
  readonly rectificationReceipt: DsarRectificationReceipt | null
  readonly completionReceiptRef: string | null
  readonly completionAuditRef: string | null
  readonly completedAtUtc8: string | null
  readonly status: DsarCaseStatus
}

export interface DsarWorkflowSnapshot {
  readonly canWrite: boolean
  readonly cases: readonly DsarCaseRecord[]
}

export interface DsarFilterParams {
  readonly role: 'ALL' | DsarResponsibilityRole
  readonly kind: 'ALL' | DsarCaseKind
  readonly keyword: string
}

export interface DsarAuditGateInput {
  readonly ticketRef: string
  readonly auditReason: string
  readonly totpCode: string
}

export interface DsarRectificationInput extends DsarAuditGateInput {
  readonly fieldName: string
  readonly previousValueSummary: string
  readonly correctedValue: string
  readonly verificationEvidence: string
}

export interface DsarStatutoryCountdown {
  readonly deadlineMs: number
  readonly deadlineUtc8: string
  readonly remainingDays: number
  readonly overdueDays: number
  readonly urgency: 'completed' | 'overdue' | 'due_soon' | 'normal'
}

export interface DsarVerificationGateEvaluation {
  readonly allowed: boolean
  readonly errorCode: 'identity_unverified' | null
  readonly missingIdentity: boolean
  readonly missingTenantScope: boolean
}

let receiptCounter = 0

function pad2(num: number): string {
  return String(num).padStart(2, '0')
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

function nextTimestampedRef(prefix: 'AUD' | 'RCP' | 'BDL', nowMs: number): string {
  receiptCounter = (receiptCounter + 1) % 10_000
  const shifted = new Date(nowMs + KUALA_LUMPUR_OFFSET_MS)
  const ymd = `${shifted.getUTCFullYear()}${pad2(shifted.getUTCMonth() + 1)}${pad2(shifted.getUTCDate())}`
  return `${prefix}-${ymd}-${String(receiptCounter).padStart(4, '0')}`
}

export function containsDsarRawUuid(value: string): boolean {
  return RAW_UUID_SINGLE_RE.test(value)
}

export function toDsarShortRef(rawId: string, prefix: DsarShortPrefix = 'CSR'): string {
  const trimmed = rawId.trim()
  if (!trimmed) return `${prefix}-222222`
  if (!containsDsarRawUuid(trimmed) && /^[A-Z]{2,5}-[A-Z0-9-]{4,24}$/.test(trimmed)) {
    return trimmed
  }
  // a request is called by the number its requester sees, not by a staff number of its own
  if (prefix === 'CSR' && trimmed.length === 36 && containsDsarRawUuid(trimmed)) return dataRequestReference(trimmed)
  if (prefix === 'TNT' && isRefUuid(trimmed)) return toMerchantRef(trimmed, 'TNT')
  return `${prefix}-${hashToSafeCode(trimmed, 6)}`
}

export function toDsarDomKey(rawId: string, prefix = 'csr'): string {
  const trimmed = rawId.trim()
  if (!trimmed) return `${prefix}-222222`
  return `${prefix}-${hashToSafeCode(trimmed, 8).toLowerCase()}`
}

export function scrubDsarRawUuids(value: string, prefix: DsarShortPrefix = 'CSR'): string {
  return value.replace(RAW_UUID_GLOBAL_RE, (matched) => `${prefix}-${hashToSafeCode(matched, 6)}`)
}

export function formatDsarUtc8DateTime(isoOrMs: string | number | null | undefined): string {
  if (isoOrMs === null || isoOrMs === undefined || isoOrMs === '') return '—'
  const ms = typeof isoOrMs === 'number' ? isoOrMs : Date.parse(isoOrMs)
  if (!Number.isFinite(ms)) return '—'
  const shifted = new Date(ms + KUALA_LUMPUR_OFFSET_MS)
  const datePart = `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())}`
  const timePart = `${pad2(shifted.getUTCHours())}:${pad2(shifted.getUTCMinutes())}`
  return `${datePart} ${timePart} UTC+8`
}

export function buildDsarCasesSnapshotUrl(filters?: Partial<DsarFilterParams>): string {
  const params = new URLSearchParams()
  const role = filters?.role?.trim()
  const kind = filters?.kind?.trim()
  const keyword = filters?.keyword?.trim()
  if (role && role !== 'ALL') params.set('role', role)
  if (kind && kind !== 'ALL') params.set('kind', kind)
  if (keyword) params.set('q', keyword)
  const qs = params.toString()
  return qs ? `${DSAR_WORKFLOW_SNAPSHOT_ENDPOINT}?${qs}` : DSAR_WORKFLOW_SNAPSHOT_ENDPOINT
}

export function buildDsarExportBundleEndpoint(caseRef: string): string {
  return `${DSAR_WORKFLOW_SNAPSHOT_ENDPOINT}/${encodeURIComponent(caseRef.trim())}/export-bundle`
}

export function buildDsarSignedLinkEndpoint(caseRef: string): string {
  return `${DSAR_WORKFLOW_SNAPSHOT_ENDPOINT}/${encodeURIComponent(caseRef.trim())}/signed-link`
}

export function buildDsarRectifyEndpoint(caseRef: string): string {
  return `${DSAR_WORKFLOW_SNAPSHOT_ENDPOINT}/${encodeURIComponent(caseRef.trim())}/rectify`
}

export function buildDsarErasureEndpoint(caseRef: string): string {
  return `${DSAR_WORKFLOW_SNAPSHOT_ENDPOINT}/${encodeURIComponent(caseRef.trim())}/erasure`
}

export function parseExplicitDsarViewState(raw: string | string[] | undefined): OpsDsarViewState | null {
  const candidate = Array.isArray(raw) ? raw[0] : raw
  if (!candidate) return null
  const normalized = candidate.trim().toLowerCase()
  if (normalized === 'loading' || normalized === 'empty' || normalized === 'error' || normalized === 'forbidden' || normalized === 'not_connected') {
    return normalized
  }
  return null
}

export function classifyDsarHttpFailure(status: number): OpsDsarViewState {
  if (status === 401 || status === 403) return 'forbidden'
  if (status === 404 || status === 501 || status === 503) return 'not_connected'
  return 'error'
}

export function canRoleMutateDsarCases(role: string): boolean {
  const canonical = normalizeToStaffRole(role)
  return canonical === 'PLATFORM_ADMIN' || canonical === 'OPERATIONS'
}

export function computeDsarStatutoryCountdown(
  record: Pick<DsarCaseRecord, 'submittedAtIso' | 'statutoryDeadlineAtIso' | 'status'>,
  nowMs: number,
): DsarStatutoryCountdown {
  const submittedMs = Date.parse(record.submittedAtIso)
  const fallbackSubmittedMs = Number.isFinite(submittedMs) ? submittedMs : nowMs
  const explicitDeadlineMs = record.statutoryDeadlineAtIso ? Date.parse(record.statutoryDeadlineAtIso) : Number.NaN
  const deadlineMs = Number.isFinite(explicitDeadlineMs) ? explicitDeadlineMs : fallbackSubmittedMs + DSAR_STATUTORY_REPLY_DAYS * DAY_MS
  const deadlineUtc8 = formatDsarUtc8DateTime(deadlineMs)

  if (record.status === 'completed') {
    const rem = Math.max(0, Math.ceil((deadlineMs - nowMs) / DAY_MS))
    return {
      deadlineMs,
      deadlineUtc8,
      remainingDays: rem,
      overdueDays: 0,
      urgency: 'completed',
    }
  }

  const diffMs = deadlineMs - nowMs
  if (diffMs < 0) {
    const overdueDays = Math.max(1, Math.ceil(Math.abs(diffMs) / DAY_MS))
    return {
      deadlineMs,
      deadlineUtc8,
      remainingDays: 0,
      overdueDays,
      urgency: 'overdue',
    }
  }

  const remainingDays = Math.max(0, Math.ceil(diffMs / DAY_MS))
  return {
    deadlineMs,
    deadlineUtc8,
    remainingDays,
    overdueDays: 0,
    urgency: remainingDays <= DSAR_DUE_SOON_DAYS ? 'due_soon' : 'normal',
  }
}

/** 硬性验收规则 1：评估请求人身份与目标租户范围是否均已核实锁定；任一缺失均返回 identity_unverified */
export function evaluateDsarVerificationGate(
  record: Pick<DsarCaseRecord, 'responsibilityRole' | 'tenantRef' | 'verification'>,
): DsarVerificationGateEvaluation {
  const missingIdentity =
    !record.verification.identityVerified || !record.verification.identityProofRef || record.verification.identityProofRef.trim().length === 0

  const missingTenantScope =
    record.responsibilityRole === 'PROCESSOR'
      ? !record.verification.tenantScopeVerified || !record.tenantRef || record.verification.lockedTenantRef !== record.tenantRef
      : !record.verification.tenantScopeVerified

  if (missingIdentity || missingTenantScope) {
    return {
      allowed: false,
      errorCode: 'identity_unverified',
      missingIdentity,
      missingTenantScope,
    }
  }

  return {
    allowed: true,
    errorCode: null,
    missingIdentity: false,
    missingTenantScope: false,
  }
}

export function updateDsarCaseVerification(
  record: DsarCaseRecord,
  patch: {
    readonly identityVerified?: boolean
    readonly identityProofRef?: string | null
    readonly tenantScopeVerified?: boolean
  },
): DsarCaseRecord {
  if (record.status === 'completed') return record

  const nextIdentityVerified = patch.identityVerified ?? record.verification.identityVerified
  const rawProof = patch.identityProofRef !== undefined ? patch.identityProofRef : record.verification.identityProofRef
  const sanitizedProof = rawProof && rawProof.trim().length > 0 ? scrubDsarRawUuids(rawProof.trim(), 'PRF') : null
  const nextTenantVerified = patch.tenantScopeVerified ?? record.verification.tenantScopeVerified
  const nextLockedTenantRef = nextTenantVerified ? (record.tenantRef ?? 'TNT-DIRECT') : null

  const nextVerification: DsarVerificationState = {
    identityVerified: nextIdentityVerified,
    identityProofRef: sanitizedProof,
    tenantScopeVerified: nextTenantVerified,
    lockedTenantRef: nextLockedTenantRef,
  }

  const gate = evaluateDsarVerificationGate({
    responsibilityRole: record.responsibilityRole,
    tenantRef: record.tenantRef,
    verification: nextVerification,
  })

  let nextStatus = record.status
  if (record.requestKind === 'erasure' && record.legalHoldActive) {
    nextStatus = 'blocked_legal_hold'
  } else if (gate.allowed && record.status === 'pending_verification') {
    nextStatus = 'verified_ready'
  } else if (!gate.allowed && record.status === 'verified_ready') {
    nextStatus = 'pending_verification'
  }

  return {
    ...record,
    verification: nextVerification,
    status: nextStatus,
  }
}

export function toggleDsarErasureScopeConfirmed(record: DsarCaseRecord, confirmed: boolean): DsarCaseRecord {
  if (record.status === 'completed' || record.legalHoldActive) return record
  return {
    ...record,
    erasureScopeConfirmed: confirmed,
  }
}

export function validateDsarAuditGate(
  input: DsarAuditGateInput,
):
  | { readonly ok: true; readonly sanitized: DsarAuditGateInput }
  | { readonly ok: false; readonly field: 'ticketRef' | 'auditReason' | 'totpCode'; readonly errorCode: DsarGateErrorCode } {
  const ticketRef = input.ticketRef.trim()
  if (ticketRef.length < MIN_DSAR_TICKET_REF_LENGTH) {
    return { ok: false, field: 'ticketRef', errorCode: 'ticket_ref_required' }
  }

  const auditReason = input.auditReason.trim()
  if (auditReason.length < MIN_DSAR_AUDIT_REASON_LENGTH) {
    return { ok: false, field: 'auditReason', errorCode: 'audit_reason_required' }
  }

  const totpCode = input.totpCode.trim()
  if (!TOTP_SIX_DIGITS_RE.test(totpCode)) {
    return { ok: false, field: 'totpCode', errorCode: 'invalid_totp_code' }
  }

  return {
    ok: true,
    sanitized: {
      ticketRef: scrubDsarRawUuids(ticketRef, 'AUD'),
      auditReason: scrubDsarRawUuids(auditReason, 'AUD'),
      totpCode,
    },
  }
}

export function getFailedSubsystemCodes(record: Pick<DsarCaseRecord, 'subsystems'>): DsarSubsystemCode[] {
  return record.subsystems.filter((item) => item.status === 'failed').map((item) => item.subsystem)
}

export function getTargetSubsystemsForExecution(record: Pick<DsarCaseRecord, 'subsystems'>, retryOnly: boolean): DsarSubsystemCode[] {
  if (retryOnly) {
    return getFailedSubsystemCodes(record)
  }
  const base =
    record.subsystems.length > 0
      ? record.subsystems.filter((item) => item.status !== 'succeeded' && item.status !== 'exempted').map((item) => item.subsystem)
      : [...DSAR_SUBSYSTEM_CODES]
  return base.length > 0 ? base : [...DSAR_SUBSYSTEM_CODES]
}

export function preflightDsarWriteAction(
  record: DsarCaseRecord,
  action: DsarWriteActionKind,
  input: DsarAuditGateInput | DsarRectificationInput,
  canWrite: boolean,
):
  | {
      readonly ok: true
      readonly audit: DsarAuditGateInput
      readonly targetSubsystems: readonly DsarSubsystemCode[]
      readonly rectification?: {
        readonly fieldName: string
        readonly previousValueSummary: string
        readonly correctedValue: string
        readonly verificationEvidence: string
      }
    }
  | {
      readonly ok: false
      readonly errorCode: DsarGateErrorCode
      readonly field?: DsarDialogFieldKey
    } {
  if (!canWrite) {
    return { ok: false, errorCode: 'forbidden_readonly' }
  }

  // 硬性验收规则 1：未核验身份或未核定租户范围一律优先返回 identity_unverified（0 写请求）
  const verificationGate = evaluateDsarVerificationGate(record)
  if (!verificationGate.allowed) {
    return { ok: false, errorCode: 'identity_unverified' }
  }

  if (action === 'execute_erasure' || (action === 'retry_failed_subsystems' && record.requestKind === 'erasure')) {
    if (record.legalHoldActive) {
      return { ok: false, errorCode: 'legal_hold_blocked' }
    }
    if (!record.erasureScopeConfirmed) {
      return { ok: false, errorCode: 'erasure_scope_unconfirmed' }
    }
  }

  if (action === 'deliver_signed_link') {
    if (record.status !== 'bundle_ready' || !record.exportBundle) {
      return { ok: false, errorCode: 'bundle_not_ready' }
    }
  }

  if (action === 'retry_failed_subsystems') {
    const failedTargets = getFailedSubsystemCodes(record)
    if (failedTargets.length === 0) {
      return { ok: false, errorCode: 'no_failed_subsystems' }
    }
  }

  let sanitizedRectification:
    | {
        readonly fieldName: string
        readonly previousValueSummary: string
        readonly correctedValue: string
        readonly verificationEvidence: string
      }
    | undefined

  if (action === 'rectify_field') {
    const rectInput = input as Partial<DsarRectificationInput>
    const fieldName = (rectInput.fieldName ?? '').trim()
    if (!fieldName) {
      return { ok: false, errorCode: 'field_name_required', field: 'fieldName' }
    }
    const previousValueSummary = (rectInput.previousValueSummary ?? '').trim()
    if (!previousValueSummary) {
      return { ok: false, errorCode: 'previous_value_required', field: 'previousValueSummary' }
    }
    const correctedValue = (rectInput.correctedValue ?? '').trim()
    if (!correctedValue) {
      return { ok: false, errorCode: 'corrected_value_required', field: 'correctedValue' }
    }
    const verificationEvidence = (rectInput.verificationEvidence ?? '').trim()
    if (!verificationEvidence) {
      return { ok: false, errorCode: 'verification_evidence_required', field: 'verificationEvidence' }
    }
    sanitizedRectification = {
      fieldName: scrubDsarRawUuids(fieldName, 'RCP'),
      previousValueSummary: scrubDsarRawUuids(previousValueSummary, 'RCP'),
      correctedValue: scrubDsarRawUuids(correctedValue, 'RCP'),
      verificationEvidence: scrubDsarRawUuids(verificationEvidence, 'PRF'),
    }
  }

  const auditValidation = validateDsarAuditGate(input)
  if (!auditValidation.ok) {
    return { ok: false, errorCode: auditValidation.errorCode, field: auditValidation.field }
  }

  const targetSubsystems =
    action === 'retry_failed_subsystems'
      ? getTargetSubsystemsForExecution(record, true)
      : action === 'execute_erasure' || action === 'generate_bundle'
        ? getTargetSubsystemsForExecution(record, false)
        : []

  return {
    ok: true,
    audit: auditValidation.sanitized,
    targetSubsystems,
    rectification: sanitizedRectification,
  }
}

function mergeSubsystemsList(
  existing: readonly DsarSubsystemResult[],
  incoming: readonly { readonly subsystem: DsarSubsystemCode; readonly status: DsarSubsystemStatus; readonly failureReason?: string | null }[],
  nowMs: number,
): DsarSubsystemResult[] {
  const baseList: DsarSubsystemResult[] =
    existing.length > 0
      ? [...existing]
      : DSAR_SUBSYSTEM_CODES.map((code) => ({
          subsystem: code,
          status: 'pending',
          failureReason: null,
          updatedAtUtc8: null,
        }))

  const incomingByCode = new Map(incoming.map((item) => [item.subsystem, item]))
  const updatedUtc8 = formatDsarUtc8DateTime(nowMs)

  return baseList.map((prev) => {
    const patch = incomingByCode.get(prev.subsystem)
    if (!patch) return prev
    return {
      subsystem: prev.subsystem,
      status: patch.status,
      failureReason: patch.status === 'failed' ? scrubDsarRawUuids((patch.failureReason ?? 'Subsystem execution error').trim(), 'AUD') : null,
      updatedAtUtc8: updatedUtc8,
    }
  })
}

/**
 * 查阅 / 可携带导出结果归并（遵循硬性验收规则 2）：
 * - 若任一子系统返回 failed，整体状态必须锁定为 partial_failure，严禁标为 completed 或 bundle_ready；
 * - 若副本打包失败，状态置为 bundle_failed 供重试；
 * - 全部成功才进入 bundle_ready 等待限时签名链接发放。
 */
export function reconcileDsarExportOutcome(
  record: DsarCaseRecord,
  outcome: {
    readonly bundleSucceeded: boolean
    readonly bundleRef?: string
    readonly format?: 'JSON_ZIP' | 'CSV_ARCHIVE'
    readonly bundleFailureReason?: string | null
    readonly subsystems?: readonly {
      readonly subsystem: DsarSubsystemCode
      readonly status: DsarSubsystemStatus
      readonly failureReason?: string | null
    }[]
    readonly nowMs: number
  },
): DsarCaseRecord {
  const mergedSubsystems = outcome.subsystems ? mergeSubsystemsList(record.subsystems, outcome.subsystems, outcome.nowMs) : record.subsystems
  const anySubsystemFailed = mergedSubsystems.some((item) => item.status === 'failed')

  if (anySubsystemFailed) {
    return {
      ...record,
      subsystems: mergedSubsystems,
      exportBundle: null,
      bundleFailureReason: outcome.bundleFailureReason ? scrubDsarRawUuids(outcome.bundleFailureReason, 'BDL') : null,
      completionReceiptRef: null,
      completionAuditRef: null,
      completedAtUtc8: null,
      status: 'partial_failure',
    }
  }

  if (!outcome.bundleSucceeded) {
    const cleanReason = scrubDsarRawUuids((outcome.bundleFailureReason ?? 'Bundle archive packaging failed').trim(), 'BDL')
    return {
      ...record,
      subsystems: mergedSubsystems,
      exportBundle: null,
      bundleFailureReason: cleanReason,
      completionReceiptRef: null,
      completionAuditRef: null,
      completedAtUtc8: null,
      status: 'bundle_failed',
    }
  }

  const allMarked =
    mergedSubsystems.length > 0
      ? mergedSubsystems.map((item) => ({
          ...item,
          status: item.status === 'exempted' ? ('exempted' as const) : ('succeeded' as const),
          failureReason: null,
          updatedAtUtc8: formatDsarUtc8DateTime(outcome.nowMs),
        }))
      : mergedSubsystems

  const cleanBundleRef = outcome.bundleRef ? toDsarShortRef(outcome.bundleRef, 'BDL') : nextTimestampedRef('BDL', outcome.nowMs)

  return {
    ...record,
    subsystems: allMarked,
    bundleFailureReason: null,
    exportBundle: {
      bundleRef: cleanBundleRef,
      format: outcome.format ?? 'JSON_ZIP',
      generatedAtUtc8: formatDsarUtc8DateTime(outcome.nowMs),
      signedDownloadUrl: null,
      linkExpiresAtUtc8: null,
      deliveredTicketRef: null,
    },
    completionReceiptRef: null,
    completionAuditRef: null,
    completedAtUtc8: null,
    status: 'bundle_ready',
  }
}

export function finalizeDsarSignedLinkDelivery(
  record: DsarCaseRecord,
  params: {
    readonly ticketRef: string
    readonly signedDownloadUrl?: string
    readonly expiresInHours?: number
    readonly nowMs: number
  },
): DsarCaseRecord {
  if (record.status !== 'bundle_ready' || !record.exportBundle || !evaluateDsarVerificationGate(record).allowed) {
    return record
  }
  const expiresHours = params.expiresInHours && params.expiresInHours > 0 ? params.expiresInHours : 24
  const expiresAtUtc8 = formatDsarUtc8DateTime(params.nowMs + expiresHours * 3_600_000)
  const completedAtUtc8 = formatDsarUtc8DateTime(params.nowMs)
  const signedUrl = scrubDsarRawUuids(
    params.signedDownloadUrl?.trim() || `https://downloads.platform.invalid/dsar/${record.exportBundle.bundleRef}?ttl=${expiresHours}h`,
    'BDL',
  )

  return {
    ...record,
    exportBundle: {
      ...record.exportBundle,
      signedDownloadUrl: signedUrl,
      linkExpiresAtUtc8: expiresAtUtc8,
      deliveredTicketRef: scrubDsarRawUuids(params.ticketRef.trim(), 'AUD'),
    },
    completionReceiptRef: nextTimestampedRef('RCP', params.nowMs),
    completionAuditRef: nextTimestampedRef('AUD', params.nowMs),
    completedAtUtc8,
    status: 'completed',
  }
}

export function finalizeDsarRectification(
  record: DsarCaseRecord,
  params: {
    readonly fieldName: string
    readonly previousValueSummary: string
    readonly correctedValue: string
    readonly verificationEvidence: string
    readonly ticketRef: string
    readonly nowMs: number
  },
): DsarCaseRecord {
  if (!evaluateDsarVerificationGate(record).allowed) return record

  const completedAtUtc8 = formatDsarUtc8DateTime(params.nowMs)
  const receiptRef = nextTimestampedRef('RCP', params.nowMs)
  const auditRef = nextTimestampedRef('AUD', params.nowMs)

  return {
    ...record,
    rectificationReceipt: {
      receiptRef,
      fieldName: scrubDsarRawUuids(params.fieldName.trim(), 'RCP'),
      previousValueSummary: scrubDsarRawUuids(params.previousValueSummary.trim(), 'RCP'),
      correctedValue: scrubDsarRawUuids(params.correctedValue.trim(), 'RCP'),
      verificationEvidence: scrubDsarRawUuids(params.verificationEvidence.trim(), 'PRF'),
      ticketRef: scrubDsarRawUuids(params.ticketRef.trim(), 'AUD'),
      auditRef,
      completedAtUtc8,
    },
    completionReceiptRef: receiptRef,
    completionAuditRef: auditRef,
    completedAtUtc8,
    status: 'completed',
  }
}

/**
 * 跨子系统删除结果归并（遵循硬性验收规则 2）：
 * - 处于法律保全（legalHoldActive: true）时强制保持 blocked_legal_hold；
 * - 只要任一子系统为 failed 或 pending，整体专案状态绝对不得标为 completed（锁定为 partial_failure，completionReceiptRef = null）；
 * - 仅当全部子系统均达成 succeeded 或 exempted 时，才推进至 completed 并生成最终完成回执。
 */
export function reconcileDsarErasureSubsystems(
  record: DsarCaseRecord,
  incomingResults: readonly {
    readonly subsystem: DsarSubsystemCode
    readonly status: DsarSubsystemStatus
    readonly failureReason?: string | null
  }[],
  nowMs: number,
): DsarCaseRecord {
  if (record.legalHoldActive) {
    return {
      ...record,
      completionReceiptRef: null,
      completionAuditRef: null,
      completedAtUtc8: null,
      status: 'blocked_legal_hold',
    }
  }

  const merged = mergeSubsystemsList(record.subsystems, incomingResults, nowMs)
  const hasFailure = merged.some((item) => item.status === 'failed')
  const hasPending = merged.some((item) => item.status === 'pending')

  if (hasFailure || hasPending) {
    return {
      ...record,
      subsystems: merged,
      completionReceiptRef: null,
      completionAuditRef: null,
      completedAtUtc8: null,
      status: 'partial_failure',
    }
  }

  return {
    ...record,
    subsystems: merged,
    completionReceiptRef: nextTimestampedRef('RCP', nowMs),
    completionAuditRef: nextTimestampedRef('AUD', nowMs),
    completedAtUtc8: formatDsarUtc8DateTime(nowMs),
    status: 'completed',
  }
}

function defaultSubsystems(status: DsarSubsystemStatus = 'pending'): DsarSubsystemResult[] {
  return DSAR_SUBSYSTEM_CODES.map((subsystem) => ({
    subsystem,
    status,
    failureReason: null,
    updatedAtUtc8: null,
  }))
}

export function createDefaultDsarWorkflowSnapshot(options?: { readonly currentRole?: string; readonly nowMs?: number }): DsarWorkflowSnapshot {
  const nowMs = options?.nowMs ?? Date.parse('2026-12-17T08:00:00.000Z')
  const canWrite = options?.currentRole ? canRoleMutateDsarCases(options.currentRole) : true
  const controllerTenantRef = toDsarShortRef('tenant-controller-penang-01', 'TNT')
  const processorTenantARef = toDsarShortRef('tenant-processor-selangor-02', 'TNT')
  const processorTenantBRef = toDsarShortRef('tenant-processor-johor-03', 'TNT')

  const cases: DsarCaseRecord[] = [
    {
      safeKey: toDsarDomKey('case-default-portability-01'),
      caseRef: toDsarShortRef('case-default-portability-01', 'CSR'),
      responsibilityRole: 'CONTROLLER',
      requestKind: 'portability',
      regulation: 'GDPR',
      subjectMaskedIdentifier: 'owner.l***@penang-luminaire.example.com',
      tenantRef: controllerTenantRef,
      tenantName: 'Penang Architectural Luminaire Sdn Bhd',
      primaryDomain: 'penang-luminaire.example.com',
      submittedAtIso: new Date(nowMs - 12 * DAY_MS).toISOString(),
      statutoryDeadlineAtIso: null,
      verification: {
        identityVerified: false,
        identityProofRef: null,
        tenantScopeVerified: false,
        lockedTenantRef: null,
      },
      legalHoldActive: false,
      legalHoldRef: null,
      legalHoldReason: null,
      statutoryExemptions: [],
      erasureScopeConfirmed: false,
      subsystems: defaultSubsystems('pending'),
      exportBundle: null,
      bundleFailureReason: null,
      rectificationReceipt: null,
      completionReceiptRef: null,
      completionAuditRef: null,
      completedAtUtc8: null,
      status: 'pending_verification',
    },
    {
      safeKey: toDsarDomKey('case-default-access-02'),
      caseRef: toDsarShortRef('case-default-access-02', 'CSR'),
      responsibilityRole: 'PROCESSOR',
      requestKind: 'access',
      regulation: 'GDPR',
      subjectMaskedIdentifier: 'buyer.m***@bavaria-import.example.de',
      tenantRef: processorTenantARef,
      tenantName: 'Selangor Precision CNC Machinery Export',
      primaryDomain: 'selangor-cnc.example.com',
      submittedAtIso: new Date(nowMs - 27 * DAY_MS).toISOString(),
      statutoryDeadlineAtIso: null,
      verification: {
        identityVerified: true,
        identityProofRef: 'PRF-BUYER-2026-7712',
        tenantScopeVerified: true,
        lockedTenantRef: processorTenantARef,
      },
      legalHoldActive: false,
      legalHoldRef: null,
      legalHoldReason: null,
      statutoryExemptions: [],
      erasureScopeConfirmed: false,
      subsystems: defaultSubsystems('pending'),
      exportBundle: null,
      bundleFailureReason: null,
      rectificationReceipt: null,
      completionReceiptRef: null,
      completionAuditRef: null,
      completedAtUtc8: null,
      status: 'verified_ready',
    },
    {
      safeKey: toDsarDomKey('case-default-rectify-03'),
      caseRef: toDsarShortRef('case-default-rectify-03', 'CSR'),
      responsibilityRole: 'CONTROLLER',
      requestKind: 'rectification',
      regulation: 'PDPA',
      subjectMaskedIdentifier: 'finance***@melaka-hardware.example.my',
      tenantRef: controllerTenantRef,
      tenantName: 'Melaka Marine Hardware Co',
      primaryDomain: 'melaka-hardware.example.my',
      submittedAtIso: new Date(nowMs - 8 * DAY_MS).toISOString(),
      statutoryDeadlineAtIso: null,
      verification: {
        identityVerified: true,
        identityProofRef: 'SSM-CERT-2026-8812',
        tenantScopeVerified: true,
        lockedTenantRef: controllerTenantRef,
      },
      legalHoldActive: false,
      legalHoldRef: null,
      legalHoldReason: null,
      statutoryExemptions: [],
      erasureScopeConfirmed: false,
      subsystems: [],
      exportBundle: null,
      bundleFailureReason: null,
      rectificationReceipt: null,
      completionReceiptRef: null,
      completionAuditRef: null,
      completedAtUtc8: null,
      status: 'verified_ready',
    },
    {
      safeKey: toDsarDomKey('case-default-erasure-04'),
      caseRef: toDsarShortRef('case-default-erasure-04', 'CSR'),
      responsibilityRole: 'PROCESSOR',
      requestKind: 'erasure',
      regulation: 'GDPR',
      subjectMaskedIdentifier: 'procurement***@nordic-tools.example.se',
      tenantRef: processorTenantBRef,
      tenantName: 'Johor Heavy Valves & Fittings Sdn Bhd',
      primaryDomain: 'johor-valves.example.com',
      submittedAtIso: new Date(nowMs - 34 * DAY_MS).toISOString(),
      statutoryDeadlineAtIso: null,
      verification: {
        identityVerified: true,
        identityProofRef: 'PRF-ERASURE-2026-4409',
        tenantScopeVerified: true,
        lockedTenantRef: processorTenantBRef,
      },
      legalHoldActive: false,
      legalHoldRef: null,
      legalHoldReason: null,
      statutoryExemptions: [
        {
          category: 'tax_billing',
          retainedScope: 'Cross-border commercial tax invoices & statutory ledger (7Y)',
          legalBasis: 'GDPR Art. 17(3)(b) / Statutory Tax Retention Duty',
        },
      ],
      erasureScopeConfirmed: false,
      subsystems: defaultSubsystems('pending'),
      exportBundle: null,
      bundleFailureReason: null,
      rectificationReceipt: null,
      completionReceiptRef: null,
      completionAuditRef: null,
      completedAtUtc8: null,
      status: 'verified_ready',
    },
    {
      safeKey: toDsarDomKey('case-default-hold-05'),
      caseRef: toDsarShortRef('case-default-hold-05', 'CSR'),
      responsibilityRole: 'PROCESSOR',
      requestKind: 'erasure',
      regulation: 'CCPA',
      subjectMaskedIdentifier: 'claims***@pacific-retail.example.us',
      tenantRef: processorTenantBRef,
      tenantName: 'Johor Heavy Valves & Fittings Sdn Bhd',
      primaryDomain: 'johor-valves.example.com',
      submittedAtIso: new Date(nowMs - 16 * DAY_MS).toISOString(),
      statutoryDeadlineAtIso: null,
      verification: {
        identityVerified: true,
        identityProofRef: 'PRF-CCPA-2026-9910',
        tenantScopeVerified: true,
        lockedTenantRef: processorTenantBRef,
      },
      legalHoldActive: true,
      legalHoldRef: 'LH-2026-0912',
      legalHoldReason: 'Active maritime cargo dispute preservation order LH-2026-0912',
      statutoryExemptions: [
        {
          category: 'dispute_evidence',
          retainedScope: 'Disputed quotation threads and shipping inspection attachments',
          legalBasis: 'Judicial evidence preservation supersedes erasure request',
        },
      ],
      erasureScopeConfirmed: false,
      subsystems: defaultSubsystems('exempted'),
      exportBundle: null,
      bundleFailureReason: null,
      rectificationReceipt: null,
      completionReceiptRef: null,
      completionAuditRef: null,
      completedAtUtc8: null,
      status: 'blocked_legal_hold',
    },
  ]

  return { canWrite, cases }
}

function isObjectRecord(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val)
}

function parseResponsibilityRole(raw: unknown): DsarResponsibilityRole {
  return raw === 'PROCESSOR' ? 'PROCESSOR' : 'CONTROLLER'
}

function parseCaseKind(raw: unknown): DsarCaseKind {
  if (raw === 'access' || raw === 'portability' || raw === 'rectification' || raw === 'erasure') {
    return raw
  }
  return 'access'
}

function parseRegulation(raw: unknown): DsarRegulation {
  if (raw === 'CCPA' || raw === 'PDPA') return raw
  return 'GDPR'
}

function parseSubsystemStatus(raw: unknown): DsarSubsystemStatus {
  if (raw === 'succeeded' || raw === 'failed' || raw === 'exempted') return raw
  return 'pending'
}

function parseCaseStatus(raw: unknown, legalHoldActive: boolean): DsarCaseStatus {
  if (legalHoldActive) return 'blocked_legal_hold'
  if (
    raw === 'pending_verification' ||
    raw === 'verified_ready' ||
    raw === 'bundle_failed' ||
    raw === 'bundle_ready' ||
    raw === 'partial_failure' ||
    raw === 'blocked_legal_hold' ||
    raw === 'completed'
  ) {
    return raw
  }
  return 'pending_verification'
}

export function parseDsarWorkflowSnapshotPayload(
  payload: unknown,
  options?: { readonly currentRole?: string },
): { readonly ok: true; readonly snapshot: DsarWorkflowSnapshot } | { readonly ok: false } {
  if (!isObjectRecord(payload) || !Array.isArray(payload.cases)) {
    return { ok: false }
  }

  const roleAllowsWrite = options?.currentRole ? canRoleMutateDsarCases(options.currentRole) : true
  const payloadCanWrite = typeof payload.canWrite === 'boolean' ? payload.canWrite : true
  const canWrite = roleAllowsWrite && payloadCanWrite

  const parsedCases: DsarCaseRecord[] = []
  for (const item of payload.cases) {
    if (!isObjectRecord(item)) return { ok: false }
    const rawCaseId = typeof item.caseId === 'string' ? item.caseId : typeof item.caseRef === 'string' ? item.caseRef : ''
    if (!rawCaseId.trim()) return { ok: false }

    const caseRef = toDsarShortRef(rawCaseId, 'CSR')
    const safeKey = toDsarDomKey(rawCaseId, 'csr')
    const responsibilityRole = parseResponsibilityRole(item.responsibilityRole)
    const requestKind = parseCaseKind(item.requestKind)
    const regulation = parseRegulation(item.regulation)

    const rawTenantId = typeof item.tenantId === 'string' ? item.tenantId : typeof item.tenantRef === 'string' ? item.tenantRef : ''
    const tenantRef = rawTenantId.trim() ? toDsarShortRef(rawTenantId, 'TNT') : null

    const verObj = isObjectRecord(item.verification) ? item.verification : {}
    const rawLockedTenant =
      typeof verObj.lockedTenantId === 'string' ? verObj.lockedTenantId : typeof verObj.lockedTenantRef === 'string' ? verObj.lockedTenantRef : ''
    const lockedTenantRef = rawLockedTenant.trim() ? toDsarShortRef(rawLockedTenant, 'TNT') : null
    const rawProof = typeof verObj.identityProofRef === 'string' ? verObj.identityProofRef.trim() : ''

    const legalHoldActive = item.legalHoldActive === true
    const rawSubsystems = Array.isArray(item.subsystems) ? item.subsystems : []
    const parsedSubsystems: DsarSubsystemResult[] = []
    for (const sub of rawSubsystems) {
      if (!isObjectRecord(sub)) continue
      const code = sub.subsystem
      if (code === 'database' || code === 'object_storage' || code === 'log_archive' || code === 'mail_queue') {
        parsedSubsystems.push({
          subsystem: code,
          status: parseSubsystemStatus(sub.status),
          failureReason: typeof sub.failureReason === 'string' && sub.failureReason.trim() ? scrubDsarRawUuids(sub.failureReason.trim(), 'AUD') : null,
          updatedAtUtc8: typeof sub.updatedAt === 'string' && sub.updatedAt ? formatDsarUtc8DateTime(sub.updatedAt) : null,
        })
      }
    }

    const rawExemptions = Array.isArray(item.statutoryExemptions) ? item.statutoryExemptions : []
    const statutoryExemptions: DsarLegalExemptionItem[] = []
    for (const ex of rawExemptions) {
      if (!isObjectRecord(ex)) continue
      const cat = ex.category
      if (cat === 'tax_billing' || cat === 'audit_trail' || cat === 'dispute_evidence') {
        statutoryExemptions.push({
          category: cat,
          retainedScope: scrubDsarRawUuids(String(ex.retainedScope ?? ''), 'AUD'),
          legalBasis: scrubDsarRawUuids(String(ex.legalBasis ?? ''), 'AUD'),
        })
      }
    }

    // 硬性验收规则 2 校验：即便后端误传 status='completed'，只要子系统含 failed，前端解析层同样拒绝标为 completed
    let parsedStatus = parseCaseStatus(item.status, legalHoldActive)
    if (parsedStatus === 'completed' && parsedSubsystems.some((s) => s.status === 'failed')) {
      parsedStatus = 'partial_failure'
    }

    parsedCases.push({
      safeKey,
      caseRef,
      responsibilityRole,
      requestKind,
      regulation,
      subjectMaskedIdentifier: scrubDsarRawUuids(String(item.subjectMaskedIdentifier ?? 'subject***@example.com'), 'CSR'),
      tenantRef,
      tenantName: scrubDsarRawUuids(String(item.tenantName ?? 'Platform Workspace'), 'TNT'),
      primaryDomain: scrubDsarRawUuids(String(item.primaryDomain ?? 'workspace.example.com'), 'TNT'),
      submittedAtIso: typeof item.submittedAt === 'string' ? item.submittedAt : new Date().toISOString(),
      statutoryDeadlineAtIso: typeof item.statutoryDeadlineAt === 'string' ? item.statutoryDeadlineAt : null,
      verification: {
        identityVerified: verObj.identityVerified === true,
        identityProofRef: rawProof ? scrubDsarRawUuids(rawProof, 'PRF') : null,
        tenantScopeVerified: verObj.tenantScopeVerified === true,
        lockedTenantRef,
      },
      legalHoldActive,
      legalHoldRef: typeof item.legalHoldRef === 'string' && item.legalHoldRef.trim() ? scrubDsarRawUuids(item.legalHoldRef.trim(), 'AUD') : null,
      legalHoldReason: typeof item.legalHoldReason === 'string' && item.legalHoldReason.trim() ? scrubDsarRawUuids(item.legalHoldReason.trim(), 'AUD') : null,
      statutoryExemptions,
      erasureScopeConfirmed: item.erasureScopeConfirmed === true,
      subsystems: parsedSubsystems,
      exportBundle: null,
      bundleFailureReason:
        typeof item.bundleFailureReason === 'string' && item.bundleFailureReason.trim() ? scrubDsarRawUuids(item.bundleFailureReason.trim(), 'BDL') : null,
      rectificationReceipt: null,
      completionReceiptRef:
        parsedStatus === 'completed' && typeof item.completionReceiptRef === 'string' ? toDsarShortRef(item.completionReceiptRef, 'RCP') : null,
      completionAuditRef: parsedStatus === 'completed' && typeof item.completionAuditRef === 'string' ? toDsarShortRef(item.completionAuditRef, 'AUD') : null,
      completedAtUtc8: parsedStatus === 'completed' && typeof item.completedAt === 'string' ? formatDsarUtc8DateTime(item.completedAt) : null,
      status: parsedStatus,
    })
  }

  return {
    ok: true,
    snapshot: {
      canWrite,
      cases: parsedCases,
    },
  }
}

export function isDsarWorkflowSnapshotEmpty(snapshot: DsarWorkflowSnapshot): boolean {
  return snapshot.cases.length === 0
}

export function filterDsarCases(cases: readonly DsarCaseRecord[], filters: DsarFilterParams): readonly DsarCaseRecord[] {
  const needle = filters.keyword.trim().toLowerCase()
  return cases.filter((item) => {
    if (filters.role !== 'ALL' && item.responsibilityRole !== filters.role) return false
    if (filters.kind !== 'ALL' && item.requestKind !== filters.kind) return false
    if (needle) {
      const hay = `${item.caseRef} ${item.tenantName} ${item.primaryDomain} ${item.subjectMaskedIdentifier}`.toLowerCase()
      if (!hay.includes(needle)) return false
    }
    return true
  })
}

// 平台运营台服务端唯一写操作门禁、幂等防重、高危自动分级与不可篡改审计检索导出入口（纯净服务端模块，严禁声明 use client）：
// - submitStaffAction：统一校验必填原因（4..2000 字，不足报 reason_required，超长报 reason_too_long）、幂等键防重、
//   高危动作服务端强制标记 riskLevel='HIGH'（无视客户端低风险覆盖）、隐私最小化剥离业务正文，并联动写入不可篡改审计记录；
// - queryStaffAuditLogs：支持按操作人、租户、动作类型、起止时间（马来西亚时区）、请求编号筛选与游标分页；
// - exportStaffAuditCsv：先校验原因并写入一次 DATA_EXPORT 审计操作，再产出防公式注入（= / + / - / @ 前缀转义）的脱敏 CSV；
// - 同时支持依赖注入仓储适配器与 @platform/db-repositories PostgreSQL 真库无缝回退（不修改 packages/db-repositories）。

import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { isAppError } from '@platform/core'
import {
  classifyStaffActionRiskLevel,
  containsRawUuid,
  createEmptyAuditFilterState,
  escapeCsvCellSafe,
  formatMalaysiaAuditDateTime,
  isReadonlyStaffConsoleRole,
  KUALA_LUMPUR_OFFSET_MS,
  parseFilterBoundaryMs,
  type SanitizedStaffAuditItem,
  type StaffActionRiskLevel,
  type StaffAuditCursorPage,
  type StaffAuditFilterState,
  sanitizeAuditRequestId,
  sanitizeStaffParamsSummary,
  scrubAuditFreeText,
  toDomSafeAuditKey,
  toShortEntityRef,
  validateStaffActionReason,
} from '@/app/staff-audit/staff-audit-model'
import { getOpsDb, hasConfiguredOpsDatabase } from '@/server/db'
import {
  isValidOpsUuid,
  listOpsAuditLogsFromDb,
  type OpsAuditLogRecord,
  verifyOpsPlatformStaffInDb,
} from '../../../../packages/db-repositories/src/ops-platform-wiring.ts'

type OpsDbInstance = Awaited<ReturnType<typeof getOpsDb>>

export type StaffActionErrorCode =
  | 'reason_required'
  | 'reason_too_long'
  | 'invalid_idempotency_key'
  | 'invalid_input'
  | 'unauthenticated'
  | 'forbidden'
  | 'conflict'

const ERROR_STATUS_MAP: Readonly<Record<StaffActionErrorCode, number>> = Object.freeze({
  reason_required: 400,
  reason_too_long: 400,
  invalid_idempotency_key: 400,
  invalid_input: 400,
  unauthenticated: 401,
  forbidden: 403,
  conflict: 409,
})

export class StaffActionError extends Error {
  readonly code: StaffActionErrorCode
  readonly status: number

  constructor(code: StaffActionErrorCode, message?: string) {
    super(message ?? code)
    this.name = 'StaffActionError'
    this.code = code
    this.status = ERROR_STATUS_MAP[code]
  }
}

export function isStaffActionError(err: unknown): err is StaffActionError {
  return err instanceof StaffActionError
}

export interface SubmitStaffActionInput {
  readonly staffId: string
  readonly actionType: string
  readonly tenantId?: string | null
  readonly targetType?: string | null
  readonly targetId?: string | null
  readonly params?: Readonly<Record<string, unknown>> | null
  readonly reason: string
  readonly idempotencyKey: string
  readonly requestId?: string | null
  /** 即使客户端传入低风险标记，服务端也会按高危动作清单强制覆盖为 HIGH */
  readonly riskLevel?: string | null
}

export interface StaffActionSubmittedRecord {
  readonly id: string
  readonly actionShortRef: string
  readonly staffIdMasked: string
  readonly tenantIdMasked: string | null
  readonly actionType: string
  readonly targetType: string
  readonly targetIdMasked: string
  readonly riskLevel: StaffActionRiskLevel
  readonly status: 'PENDING_REVIEW' | 'EFFECTIVE'
  readonly reason: string
  readonly idempotencyKey: string
  readonly requestId: string
  readonly paramsSummary: Readonly<Record<string, string | number | boolean>>
  readonly createdAtIso: string
  readonly createdAtMalaysia: string
}

export interface SubmitStaffActionResult {
  readonly staffAction: StaffActionSubmittedRecord
  readonly auditEntry: SanitizedStaffAuditItem
  readonly deduplicated: boolean
}

export interface QueryStaffAuditLogsInput {
  readonly staffId: string
  readonly operatorQuery?: string
  readonly tenantId?: string
  readonly actionType?: string
  readonly startTime?: string
  readonly endTime?: string
  readonly requestId?: string
  readonly cursor?: string | null
  readonly limit?: number
}

export interface QueryStaffAuditLogsResult extends StaffAuditCursorPage {
  readonly appliedFilters: StaffAuditFilterState
}

export interface ExportStaffAuditCsvInput {
  readonly staffId: string
  readonly filters?: Partial<StaffAuditFilterState>
  readonly reason: string
  readonly idempotencyKey: string
  readonly requestId?: string | null
}

export interface ExportStaffAuditCsvResult {
  readonly csv: string
  readonly filename: string
  readonly rowCount: number
  readonly exportAction: StaffActionSubmittedRecord
  readonly exportAuditEntry: SanitizedStaffAuditItem
  readonly deduplicated: boolean
}

export interface InternalStoredAuditEntry {
  readonly internalAuditId: string
  readonly internalStaffId: string
  readonly internalTenantId: string | null
  readonly staffAction: StaffActionSubmittedRecord
  readonly auditEntry: SanitizedStaffAuditItem
  readonly occurredAtMs: number
}

export interface StaffActionAuditRepositoryAdapter {
  readonly now?: () => number
  findByIdempotencyKey(staffId: string, idempotencyKey: string): Promise<InternalStoredAuditEntry | null>
  saveActionAndAudit(record: InternalStoredAuditEntry): Promise<void>
  listAllEntries(): Promise<readonly InternalStoredAuditEntry[]>
}

export interface StaffActionAuditDeps {
  readonly adapter?: StaffActionAuditRepositoryAdapter
  readonly db?: OpsDbInstance
  readonly staffRole?: string
  readonly now?: () => number
}

const IDEMPOTENCY_KEY_INPUT_RE = /^[A-Za-z0-9_.:-]{8,128}$/
const PG_TARGET_TYPE_RE = /^[a-z][a-z0-9_]*$/

const PG_ALLOWED_STAFF_ACTION_TYPES: ReadonlySet<string> = new Set([
  'TENANT_FREEZE',
  'TENANT_UNFREEZE',
  'SITE_TAKEDOWN',
  'SITE_RESTORE',
  'AUTOMATION_PAUSE',
  'AUTOMATION_RESUME',
  'FREE_LIMIT_ADJUST',
  'CREDIT_GRANT',
  'LEDGER_REVERSAL',
  'REFUND_REQUEST_DECISION',
  'MANUAL_TOPUP',
  'ENFORCEMENT_WARNING',
  'PAGE_TAKEDOWN',
  'PAGE_RESTORE',
  'SITE_FREEZE',
  'SERVICE_TERMINATION',
  'APPEAL_DECISION',
  'KYB_DECISION',
  'FEATURE_FLAG_CHANGE',
  'MODEL_ENDPOINT_TOGGLE',
  'MODEL_ROUTING_CHANGE',
  'MODEL_BUDGET_CHANGE',
  'AI_ELIGIBILITY_DECISION',
  'INDUSTRY_PACK_RELEASE',
  'ANNOUNCEMENT_PUBLISH',
  'TENANT_DATA_ACCESS',
  'KYB_DOCUMENT_VIEW',
  'AUTHORITY_DISCLOSURE',
  'DATA_EXPORT',
  'DATA_ERASURE',
  'COMPLIANCE_CONFIG_CHANGE',
])

const PG_ACTION_TYPE_ALIAS_MAP: Readonly<Record<string, string>> = Object.freeze({
  EMERGENCY_OFFLINE: 'SITE_TAKEDOWN',
  TENANT_DELETE: 'SERVICE_TERMINATION',
  AUTOMATION_GLOBAL_PAUSE: 'AUTOMATION_PAUSE',
  WALLET_MANUAL_ADJUST: 'MANUAL_TOPUP',
})

const PG_AUDIT_ACTION_CANONICAL_MAP: Readonly<Record<string, string>> = Object.freeze({
  TENANT_FROZEN: 'TENANT_FREEZE',
  TENANT_SITE_FROZEN: 'SITE_FREEZE',
  ENFORCEMENT_SITE_FROZEN: 'SITE_FREEZE',
  TENANT_UNFROZEN: 'TENANT_UNFREEZE',
  TENANT_EMERGENCY_OFFLINE: 'EMERGENCY_OFFLINE',
  SITE_TAKEDOWN: 'EMERGENCY_OFFLINE',
  TENANT_EMERGENCY_RESTORE: 'SITE_RESTORE',
  TENANT_OFFBOARD_PURGE: 'TENANT_DELETE',
  SERVICE_TERMINATION: 'TENANT_DELETE',
  AUTOMATION_PAUSE: 'AUTOMATION_GLOBAL_PAUSE',
  WALLET_ADJUSTMENT_REVIEW: 'WALLET_MANUAL_ADJUST',
  WALLET_BANK_TOPUP_REVIEW: 'WALLET_MANUAL_ADJUST',
  MANUAL_TOPUP: 'WALLET_MANUAL_ADJUST',
  LEDGER_REVERSAL: 'WALLET_MANUAL_ADJUST',
  STAFF_ACCOUNT_ROLE_UPDATED: 'STAFF_ROLE_CHANGE',
  SUPPORT_TICKET_REPLY: 'TICKET_NOTE',
})

const ALIASED_STAFF_AUDIT_TARGETS: ReadonlySet<string> = new Set(Object.values(PG_AUDIT_ACTION_CANONICAL_MAP))

const PG_TENANT_REQUIRED_ACTION_TYPES: ReadonlySet<string> = new Set([
  'TENANT_FREEZE',
  'TENANT_UNFREEZE',
  'SITE_TAKEDOWN',
  'SITE_RESTORE',
  'FREE_LIMIT_ADJUST',
  'CREDIT_GRANT',
  'LEDGER_REVERSAL',
  'REFUND_REQUEST_DECISION',
  'MANUAL_TOPUP',
  'ENFORCEMENT_WARNING',
  'PAGE_TAKEDOWN',
  'PAGE_RESTORE',
  'SITE_FREEZE',
  'SERVICE_TERMINATION',
  'APPEAL_DECISION',
  'KYB_DECISION',
  'AI_ELIGIBILITY_DECISION',
  'TENANT_DATA_ACCESS',
  'KYB_DOCUMENT_VIEW',
  'DATA_EXPORT',
  'DATA_ERASURE',
])

const fallbackInMemoryAdapter = createInMemoryStaffActionAuditAdapter()

export function resolveQaAllowedTenantUuid(rawTenantParam: string | null | undefined, qaTenantIds: readonly string[]): string | null {
  const trimmed = (rawTenantParam ?? '').trim()
  if (!trimmed) return null
  const lower = trimmed.toLowerCase()
  const upper = trimmed.toUpperCase()
  const matched = qaTenantIds.find((allowedId) => {
    const cleanAllowed = allowedId.trim().toLowerCase()
    return cleanAllowed === lower || toShortEntityRef(cleanAllowed, 'TNT').toUpperCase() === upper
  })
  return matched ? matched.trim().toLowerCase() : null
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function generateSafeRequestId(nowMs: number): string {
  const shifted = new Date(nowMs + KUALA_LUMPUR_OFFSET_MS)
  const ymd = `${shifted.getUTCFullYear()}${pad2(shifted.getUTCMonth() + 1)}${pad2(shifted.getUTCDate())}`
  const hex = randomBytes(6).toString('hex')
  return `req_${ymd}_${hex}`
}

function assertValidStaffId(raw: unknown): string {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    throw new StaffActionError('unauthenticated', 'Authenticated staffId is required')
  }
  return raw.trim().toLowerCase()
}

function assertValidActionType(raw: unknown): string {
  if (typeof raw !== 'string' || !/^[A-Za-z][A-Za-z0-9_.-]{1,63}$/.test(raw.trim())) {
    throw new StaffActionError('invalid_input', 'Valid actionType is required')
  }
  return raw.trim().toUpperCase().replace(/[.-]/g, '_')
}

function assertValidIdempotencyKey(raw: unknown): string {
  if (typeof raw !== 'string' || !IDEMPOTENCY_KEY_INPUT_RE.test(raw.trim())) {
    throw new StaffActionError('invalid_idempotency_key', 'idempotencyKey must be 8..128 characters matching [A-Za-z0-9_.:-]')
  }
  return raw.trim()
}

function toPgIdempotencyKey(key: string): string {
  if (key.length >= 16) return key
  const suffix = createHash('sha256').update(key).digest('hex').slice(0, 20)
  return `idem_${key}_${suffix}`.slice(0, 64)
}

function normalizeTargetType(raw: string | null | undefined, hasTenant: boolean): string {
  const cleaned = (raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, '_')
    .replace(/^[^a-z]+/, '')
    .slice(0, 63)
  if (cleaned && PG_TARGET_TYPE_RE.test(cleaned)) return cleaned
  return hasTenant ? 'tenant' : 'platform'
}

function toPgAccessReason(validatedReason: string): string {
  if (validatedReason.length <= 500) return validatedReason
  return `${validatedReason.slice(0, 497)}...`
}

function mapRepoError(err: unknown): never {
  if (err instanceof StaffActionError) throw err
  if (isAppError(err)) {
    if (err.code === 'unauthenticated') throw new StaffActionError('unauthenticated', err.message)
    if (err.code === 'forbidden') throw new StaffActionError('forbidden', err.message)
    if (err.code === 'conflict') throw new StaffActionError('conflict', err.message)
    if (err.code === 'invalid_input') throw new StaffActionError('invalid_input', err.message)
  }
  const pgCode = (err as { code?: unknown } | null)?.code
  if (pgCode === '42501') throw new StaffActionError('forbidden', 'Database permission denied')
  if (pgCode === '23505') throw new StaffActionError('conflict', 'Duplicate staff action constraint')
  throw err
}

function encodeCursor(occurredAtIso: string, safeKey: string): string {
  return Buffer.from(JSON.stringify({ t: occurredAtIso, k: safeKey }), 'utf8').toString('base64url')
}

function decodeCursor(cursor: string | null | undefined): { readonly t: string; readonly k: string } | null {
  if (!cursor?.trim()) return null
  try {
    const raw = Buffer.from(cursor.trim(), 'base64url').toString('utf8')
    const parsed = JSON.parse(raw) as { t?: unknown; k?: unknown }
    if (typeof parsed.t === 'string' && typeof parsed.k === 'string') {
      return { t: parsed.t, k: parsed.k }
    }
    return null
  } catch {
    return null
  }
}

export function createInMemoryStaffActionAuditAdapter(options?: { readonly now?: () => number }): StaffActionAuditRepositoryAdapter {
  const byIdem = new Map<string, InternalStoredAuditEntry>()
  const entries: InternalStoredAuditEntry[] = []

  return {
    now: options?.now,
    async findByIdempotencyKey(staffId: string, idempotencyKey: string): Promise<InternalStoredAuditEntry | null> {
      const existing = byIdem.get(idempotencyKey)
      if (!existing) return null
      if (existing.internalStaffId !== staffId.toLowerCase()) {
        throw new StaffActionError('conflict', 'idempotencyKey is already bound to another staff session')
      }
      return existing
    },
    async saveActionAndAudit(record: InternalStoredAuditEntry): Promise<void> {
      byIdem.set(record.staffAction.idempotencyKey, record)
      entries.push(record)
    },
    async listAllEntries(): Promise<readonly InternalStoredAuditEntry[]> {
      return [...entries]
    },
  }
}

function resolveEffectiveBackend(
  deps: StaffActionAuditDeps | undefined,
): { readonly kind: 'adapter'; readonly adapter: StaffActionAuditRepositoryAdapter } | { readonly kind: 'pg'; readonly dbPromise: Promise<OpsDbInstance> } {
  if (deps?.adapter) {
    return { kind: 'adapter', adapter: deps.adapter }
  }
  if (deps?.db) {
    return { kind: 'pg', dbPromise: Promise.resolve(deps.db) }
  }
  if (hasConfiguredOpsDatabase()) {
    return { kind: 'pg', dbPromise: getOpsDb() }
  }
  return { kind: 'adapter', adapter: fallbackInMemoryAdapter }
}

function resolveCurrentNowMs(deps: StaffActionAuditDeps | undefined, backend: ReturnType<typeof resolveEffectiveBackend>): number {
  if (deps?.now) return deps.now()
  if (backend.kind === 'adapter' && backend.adapter.now) {
    return backend.adapter.now()
  }
  return Date.now()
}

function matchesAuditFilters(
  entry: {
    readonly item: SanitizedStaffAuditItem
    readonly internalStaffId?: string | null
    readonly internalTenantId?: string | null
    readonly occurredAtMs: number
  },
  filters: StaffAuditFilterState,
  startMs: number | null,
  endMs: number | null,
): boolean {
  if (filters.operatorQuery) {
    const q = filters.operatorQuery.toLowerCase()
    const rawStaffShort = entry.internalStaffId ? toShortEntityRef(entry.internalStaffId, 'STF').toLowerCase() : ''
    const matchedOperator =
      entry.item.operatorShortRef.toLowerCase().includes(q) ||
      rawStaffShort.includes(q) ||
      (entry.internalStaffId ? entry.internalStaffId.toLowerCase() === q : false)
    if (!matchedOperator) return false
  }

  if (filters.tenantId) {
    const tq = filters.tenantId.toLowerCase()
    const rawTenantShort = entry.internalTenantId ? toShortEntityRef(entry.internalTenantId, 'TNT').toLowerCase() : ''
    const matchedTenant =
      (entry.item.tenantShortRef ? entry.item.tenantShortRef.toLowerCase().includes(tq) : false) ||
      rawTenantShort.includes(tq) ||
      (entry.internalTenantId ? entry.internalTenantId.toLowerCase() === tq : false)
    if (!matchedTenant) return false
  }

  if (filters.actionType && filters.actionType.toUpperCase() !== 'ALL') {
    if (entry.item.actionType.toUpperCase() !== filters.actionType.toUpperCase()) {
      return false
    }
  }

  if (filters.requestId) {
    const rq = filters.requestId.toLowerCase()
    if (entry.item.requestId.toLowerCase() !== rq && !entry.item.requestId.toLowerCase().includes(rq)) {
      return false
    }
  }

  if (startMs !== null && entry.occurredAtMs < startMs) {
    return false
  }
  if (endMs !== null && entry.occurredAtMs > endMs) {
    return false
  }

  return true
}

function paginateSortedItems(sorted: readonly SanitizedStaffAuditItem[], cursor: string | null | undefined, limit: number): StaffAuditCursorPage {
  const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 100)
  const decoded = decodeCursor(cursor)

  let startIndex = 0
  if (decoded) {
    const foundIdx = sorted.findIndex((item) => item.occurredAtIso === decoded.t && item.safeKey === decoded.k)
    if (foundIdx >= 0) {
      startIndex = foundIdx + 1
    } else {
      const afterIdx = sorted.findIndex(
        (item) => item.occurredAtIso < decoded.t || (item.occurredAtIso === decoded.t && item.safeKey.localeCompare(decoded.k) > 0),
      )
      startIndex = afterIdx >= 0 ? afterIdx : sorted.length
    }
  }

  const slice = sorted.slice(startIndex, startIndex + safeLimit)
  const hasMore = startIndex + safeLimit < sorted.length
  const lastItem = slice[slice.length - 1]
  const nextCursor = hasMore && lastItem ? encodeCursor(lastItem.occurredAtIso, lastItem.safeKey) : null

  return {
    items: slice,
    nextCursor,
    hasMore,
  }
}

async function submitStaffActionInPg(
  db: OpsDbInstance,
  deps: StaffActionAuditDeps | undefined,
  validated: {
    readonly staffId: string
    readonly actionType: string
    readonly tenantId: string | null
    readonly targetType: string
    readonly targetRef: string
    readonly paramsSummary: Readonly<Record<string, string | number | boolean>>
    readonly reason: string
    readonly idempotencyKey: string
    readonly requestId: string
    readonly riskLevel: StaffActionRiskLevel
  },
): Promise<SubmitStaffActionResult> {
  const pgSafeReason = toPgAccessReason(validated.reason)
  const validTenantUuid = validated.tenantId && isValidOpsUuid(validated.tenantId) ? validated.tenantId.toLowerCase() : null
  const validTargetUuid = isValidOpsUuid(validated.targetRef) ? validated.targetRef.toLowerCase() : validTenantUuid

  try {
    const verified = await verifyOpsPlatformStaffInDb(db, {
      staffId: validated.staffId,
      reason: pgSafeReason,
    })

    if (isReadonlyStaffConsoleRole(deps?.staffRole) || isReadonlyStaffConsoleRole(verified.opsRole) || isReadonlyStaffConsoleRole(verified.staffRole)) {
      throw new StaffActionError('forbidden', 'Read-only staff role is not allowed to submit write operations')
    }

    return await db.asPlatform({ staffId: verified.staffId, reason: pgSafeReason, tenantId: validTenantUuid }, async (tx) => {
      const existingAuditRes = await tx.query<{
        id: string
        tenant_id: string | null
        staff_id: string | null
        actor_id: string | null
        action: string
        target_type: string
        target_id: string | null
        access_reason: string | null
        request_id: string | null
        metadata: Record<string, unknown> | string | null
        created_at: Date | string
      }>(
        `SELECT id, tenant_id, staff_id, actor_id, action, target_type, target_id, access_reason, request_id, metadata, created_at
         FROM audit_log
         WHERE metadata ->> 'idempotencyKey' = $1
         ORDER BY created_at ASC, id ASC
         LIMIT 1`,
        [validated.idempotencyKey],
      )

      const existingRow = existingAuditRes.rows[0]
      if (existingRow) {
        const ownerStaff = (existingRow.staff_id ?? existingRow.actor_id ?? '').toLowerCase()
        if (ownerStaff && ownerStaff !== verified.staffId) {
          throw new StaffActionError('conflict', 'idempotencyKey already used by a different staff account')
        }
        const metaObj =
          typeof existingRow.metadata === 'string'
            ? (JSON.parse(existingRow.metadata) as Record<string, unknown>)
            : ((existingRow.metadata ?? {}) as Record<string, unknown>)
        const persistedActionId = typeof metaObj.staffActionId === 'string' ? metaObj.staffActionId : existingRow.id.toLowerCase()
        const persistedActionType = typeof metaObj.actionType === 'string' ? metaObj.actionType : existingRow.action
        const persistedRisk =
          metaObj.riskLevel === 'HIGH' || metaObj.riskLevel === 'MEDIUM' || metaObj.riskLevel === 'NORMAL'
            ? metaObj.riskLevel
            : classifyStaffActionRiskLevel(persistedActionType)
        const persistedReason =
          typeof metaObj.fullReason === 'string' && metaObj.fullReason.length >= 4
            ? scrubAuditFreeText(metaObj.fullReason)
            : scrubAuditFreeText(existingRow.access_reason ?? validated.reason)
        const createdIso = existingRow.created_at instanceof Date ? existingRow.created_at.toISOString() : new Date(existingRow.created_at).toISOString()
        const createdMy = formatMalaysiaAuditDateTime(createdIso)
        const reqDisplay = sanitizeAuditRequestId(existingRow.request_id, existingRow.id)
        const tenantShort = existingRow.tenant_id ? toShortEntityRef(existingRow.tenant_id, 'TNT') : null
        const targetRaw = typeof metaObj.targetRef === 'string' ? metaObj.targetRef : (existingRow.target_id ?? existingRow.tenant_id ?? 'platform')
        const targetShort = toShortEntityRef(targetRaw, existingRow.tenant_id && targetRaw === existingRow.tenant_id ? 'TNT' : 'OBJ')
        const staffMasked = toShortEntityRef(verified.staffId, 'STF')

        const staffAction: StaffActionSubmittedRecord = {
          id: persistedActionId,
          actionShortRef: toShortEntityRef(persistedActionId, 'ACT'),
          staffIdMasked: staffMasked,
          tenantIdMasked: tenantShort,
          actionType: persistedActionType,
          targetType: existingRow.target_type,
          targetIdMasked: targetShort,
          riskLevel: persistedRisk,
          status: persistedRisk === 'HIGH' ? 'PENDING_REVIEW' : 'EFFECTIVE',
          reason: persistedReason,
          idempotencyKey: validated.idempotencyKey,
          requestId: reqDisplay,
          paramsSummary: sanitizeStaffParamsSummary(
            metaObj.paramsSummary && typeof metaObj.paramsSummary === 'object' ? (metaObj.paramsSummary as Record<string, unknown>) : undefined,
          ),
          createdAtIso: createdIso,
          createdAtMalaysia: createdMy,
        }

        const auditEntry: SanitizedStaffAuditItem = {
          safeKey: toDomSafeAuditKey(existingRow.id),
          auditShortRef: toShortEntityRef(existingRow.id, 'AUD'),
          occurredAtIso: createdIso,
          occurredAtMalaysia: createdMy,
          operatorShortRef: staffMasked,
          tenantShortRef: tenantShort,
          targetType: existingRow.target_type,
          targetShortRef: targetShort,
          actionType: persistedActionType,
          riskLevel: persistedRisk,
          reason: persistedReason,
          requestId: reqDisplay,
        }

        return { staffAction, auditEntry, deduplicated: true }
      }

      const mappedPgActionType = PG_ACTION_TYPE_ALIAS_MAP[validated.actionType] ?? validated.actionType
      const canInsertPgStaffAction =
        PG_ALLOWED_STAFF_ACTION_TYPES.has(mappedPgActionType) && (!PG_TENANT_REQUIRED_ACTION_TYPES.has(mappedPgActionType) || validTenantUuid !== null)

      let staffActionId: string = randomUUID()
      let actionStatus: 'PENDING_REVIEW' | 'EFFECTIVE' = validated.riskLevel === 'HIGH' ? 'PENDING_REVIEW' : 'EFFECTIVE'

      if (canInsertPgStaffAction) {
        const pgRiskLevel = validated.riskLevel === 'HIGH' ? 'HIGH' : 'NORMAL'
        const pgReviewMode = pgRiskLevel === 'HIGH' ? 'SECOND_PERSON' : 'NONE'
        const pgIdemKey = toPgIdempotencyKey(validated.idempotencyKey)
        const pgTargetRef = validated.targetRef.slice(0, 200) || (validTenantUuid ?? 'platform_scope')

        const insertedAction = await tx.query<{ id: string; status: 'PENDING_REVIEW' | 'EFFECTIVE' }>(
          `INSERT INTO staff_action (
             staff_id, tenant_id, action_type, target_type, target_ref,
             params, reason, risk_level, review_mode, idempotency_key
           ) VALUES (
             $1::uuid, $2::uuid, $3, $4, $5,
             $6::jsonb, $7, $8, $9, $10
           )
           RETURNING id, status`,
          [
            verified.staffId,
            validTenantUuid,
            mappedPgActionType,
            validated.targetType,
            pgTargetRef,
            JSON.stringify(validated.paramsSummary),
            pgSafeReason,
            pgRiskLevel,
            pgReviewMode,
            pgIdemKey,
          ],
        )
        const row = insertedAction.rows[0]
        if (row) {
          staffActionId = row.id.toLowerCase()
          actionStatus = row.status
        }
      }

      const metadataPayload: Record<string, unknown> = {
        staffActionId,
        idempotencyKey: validated.idempotencyKey,
        actionType: validated.actionType,
        riskLevel: validated.riskLevel,
        targetType: validated.targetType,
        targetRef: containsRawUuid(validated.targetRef) ? toShortEntityRef(validated.targetRef, 'OBJ') : validated.targetRef.slice(0, 80),
        paramsSummary: validated.paramsSummary,
      }

      const insertedAudit = await tx.query<{ id: string; created_at: Date | string }>(
        `INSERT INTO audit_log (
           tenant_id, actor_type, actor_id, action, target_type, target_id, access_reason, request_id, metadata
         ) VALUES (
           $1::uuid, 'STAFF', $2::uuid, $3, $4, $5::uuid, $6, $7, $8::jsonb
         )
         RETURNING id, created_at`,
        [
          validTenantUuid,
          verified.staffId,
          validated.actionType,
          validated.targetType,
          validTargetUuid,
          pgSafeReason,
          validated.requestId,
          JSON.stringify(metadataPayload),
        ],
      )

      const auditRow = insertedAudit.rows[0]
      const auditId = auditRow ? auditRow.id.toLowerCase() : randomUUID()
      const createdIso = auditRow
        ? auditRow.created_at instanceof Date
          ? auditRow.created_at.toISOString()
          : new Date(auditRow.created_at).toISOString()
        : new Date().toISOString()
      const createdMy = formatMalaysiaAuditDateTime(createdIso)
      const staffMasked = toShortEntityRef(verified.staffId, 'STF')
      const tenantMasked = validTenantUuid ? toShortEntityRef(validTenantUuid, 'TNT') : null
      const targetMasked =
        validTenantUuid && validated.targetRef.toLowerCase() === validTenantUuid
          ? toShortEntityRef(validTenantUuid, 'TNT')
          : toShortEntityRef(validated.targetRef, 'OBJ')
      const scrubbedReason = scrubAuditFreeText(validated.reason)

      const staffAction: StaffActionSubmittedRecord = {
        id: staffActionId,
        actionShortRef: toShortEntityRef(staffActionId, 'ACT'),
        staffIdMasked: staffMasked,
        tenantIdMasked: tenantMasked,
        actionType: validated.actionType,
        targetType: validated.targetType,
        targetIdMasked: targetMasked,
        riskLevel: validated.riskLevel,
        status: actionStatus,
        reason: scrubbedReason,
        idempotencyKey: validated.idempotencyKey,
        requestId: validated.requestId,
        paramsSummary: validated.paramsSummary,
        createdAtIso: createdIso,
        createdAtMalaysia: createdMy,
      }

      const auditEntry: SanitizedStaffAuditItem = {
        safeKey: toDomSafeAuditKey(auditId),
        auditShortRef: toShortEntityRef(auditId, 'AUD'),
        occurredAtIso: createdIso,
        occurredAtMalaysia: createdMy,
        operatorShortRef: staffMasked,
        tenantShortRef: tenantMasked,
        targetType: validated.targetType,
        targetShortRef: targetMasked,
        actionType: validated.actionType,
        riskLevel: validated.riskLevel,
        reason: scrubbedReason,
        requestId: validated.requestId,
      }

      return { staffAction, auditEntry, deduplicated: false }
    })
  } catch (err) {
    mapRepoError(err)
  }
}

/**
 * 服务端唯一运营写操作提交门禁函数：
 * 1. 强制核验 reason 去除首尾空白后为 4..2000 字符（否则抛 reason_required / reason_too_long，零落库）；
 * 2. 强制拦截只读角色（403 forbidden）；
 * 3. 高危动作自动升级 riskLevel='HIGH'，不信任客户端传入的低风险覆盖；
 * 4. 按 (staffId, idempotencyKey) 严格幂等去重；
 * 5. 自动生成关联 requestId 与隐私最小化审计记录（零业务正文、36 位 UUID 脱敏）。
 */
export async function submitStaffAction(deps: StaffActionAuditDeps | undefined, input: SubmitStaffActionInput): Promise<SubmitStaffActionResult> {
  const reasonCheck = validateStaffActionReason(input.reason)
  if (!reasonCheck.ok) {
    throw new StaffActionError(reasonCheck.code)
  }

  if (isReadonlyStaffConsoleRole(deps?.staffRole)) {
    throw new StaffActionError('forbidden', 'Current staff role is read-only and cannot submit write actions')
  }

  const staffId = assertValidStaffId(input.staffId)
  const actionType = assertValidActionType(input.actionType)
  const idempotencyKey = assertValidIdempotencyKey(input.idempotencyKey)

  // 服务端权威高危分级：彻底忽略 input.riskLevel 的任何低风险降级企图
  const authoritativeRiskLevel = classifyStaffActionRiskLevel(actionType)
  const cleanTenantId = input.tenantId?.trim() ? input.tenantId.trim() : null
  const cleanTargetType = normalizeTargetType(input.targetType, Boolean(cleanTenantId))
  const cleanTargetRef = input.targetId?.trim() || cleanTenantId || 'platform_scope'
  const paramsSummary = sanitizeStaffParamsSummary(input.params)

  const backend = resolveEffectiveBackend(deps)
  if (backend.kind === 'pg') {
    const pgNowMs = deps?.now ? deps.now() : Date.now()
    const pgRequestId = input.requestId?.trim() ? sanitizeAuditRequestId(input.requestId, idempotencyKey) : generateSafeRequestId(pgNowMs)
    const db = await backend.dbPromise
    return submitStaffActionInPg(db, deps, {
      staffId,
      actionType,
      tenantId: cleanTenantId,
      targetType: cleanTargetType,
      targetRef: cleanTargetRef,
      paramsSummary,
      reason: reasonCheck.reason,
      idempotencyKey,
      requestId: pgRequestId,
      riskLevel: authoritativeRiskLevel,
    })
  }

  const existing = await backend.adapter.findByIdempotencyKey(staffId, idempotencyKey)
  if (existing) {
    return {
      staffAction: existing.staffAction,
      auditEntry: existing.auditEntry,
      deduplicated: true,
    }
  }

  const nowMs = resolveCurrentNowMs(deps, backend)
  const safeRequestId = input.requestId?.trim() ? sanitizeAuditRequestId(input.requestId, idempotencyKey) : generateSafeRequestId(nowMs)

  const actionId = randomUUID()
  const auditId = randomUUID()
  const createdIso = new Date(nowMs).toISOString()
  const createdMy = formatMalaysiaAuditDateTime(nowMs)
  const staffMasked = toShortEntityRef(staffId, 'STF')
  const tenantMasked = cleanTenantId ? toShortEntityRef(cleanTenantId, 'TNT') : null
  const targetMasked =
    cleanTenantId && cleanTargetRef.toLowerCase() === cleanTenantId.toLowerCase()
      ? toShortEntityRef(cleanTenantId, 'TNT')
      : toShortEntityRef(cleanTargetRef, 'OBJ')
  const scrubbedReason = scrubAuditFreeText(reasonCheck.reason)

  const staffAction: StaffActionSubmittedRecord = {
    id: actionId,
    actionShortRef: toShortEntityRef(actionId, 'ACT'),
    staffIdMasked: staffMasked,
    tenantIdMasked: tenantMasked,
    actionType,
    targetType: cleanTargetType,
    targetIdMasked: targetMasked,
    riskLevel: authoritativeRiskLevel,
    status: authoritativeRiskLevel === 'HIGH' ? 'PENDING_REVIEW' : 'EFFECTIVE',
    reason: scrubbedReason,
    idempotencyKey,
    requestId: safeRequestId,
    paramsSummary,
    createdAtIso: createdIso,
    createdAtMalaysia: createdMy,
  }

  const auditEntry: SanitizedStaffAuditItem = {
    safeKey: toDomSafeAuditKey(auditId),
    auditShortRef: toShortEntityRef(auditId, 'AUD'),
    occurredAtIso: createdIso,
    occurredAtMalaysia: createdMy,
    operatorShortRef: staffMasked,
    tenantShortRef: tenantMasked,
    targetType: cleanTargetType,
    targetShortRef: targetMasked,
    actionType,
    riskLevel: authoritativeRiskLevel,
    reason: scrubbedReason,
    requestId: safeRequestId,
  }

  await backend.adapter.saveActionAndAudit({
    internalAuditId: auditId,
    internalStaffId: staffId,
    internalTenantId: cleanTenantId,
    staffAction,
    auditEntry,
    occurredAtMs: nowMs,
  })

  return {
    staffAction,
    auditEntry,
    deduplicated: false,
  }
}

function mapPgAuditRecordToSanitized(row: OpsAuditLogRecord): {
  readonly item: SanitizedStaffAuditItem
  readonly internalStaffId: string | null
  readonly internalTenantId: string | null
  readonly occurredAtMs: number
  readonly pairedStaffActionId: string | null
  readonly isTriggerShadowRow: boolean
} {
  const meta = row.metadata ?? {}
  const pairedStaffActionId = typeof meta.staffActionId === 'string' ? meta.staffActionId.toLowerCase() : null
  const isTriggerShadowRow = (row.action === 'staff_action.request' || row.action === 'staff_action.execute') && row.targetType === 'staff_action'

  const rawCandidate = typeof meta.actionType === 'string' ? meta.actionType : typeof meta.action_type === 'string' ? meta.action_type : row.action
  const normalizedCandidate = rawCandidate.trim().toUpperCase().replace(/[.-]/g, '_')
  const rawActionType = PG_AUDIT_ACTION_CANONICAL_MAP[normalizedCandidate] ?? normalizedCandidate
  const riskLevel: StaffActionRiskLevel =
    meta.riskLevel === 'HIGH' || meta.riskLevel === 'MEDIUM' || meta.riskLevel === 'NORMAL'
      ? meta.riskLevel
      : meta.risk_level === 'HIGH'
        ? 'HIGH'
        : classifyStaffActionRiskLevel(rawActionType)

  const staffRaw = row.staffId ?? row.actorId
  const operatorShortRef = toShortEntityRef(staffRaw, 'STF')
  const tenantShortRef = row.tenantId ? toShortEntityRef(row.tenantId, 'TNT') : null
  const targetRaw =
    typeof meta.targetRef === 'string'
      ? meta.targetRef
      : typeof meta.target_ref === 'string'
        ? meta.target_ref
        : (row.targetId ?? row.tenantId ?? row.targetType)
  const targetShortRef = row.tenantId && targetRaw === row.tenantId ? toShortEntityRef(row.tenantId, 'TNT') : toShortEntityRef(targetRaw, 'OBJ')
  const occurredAtMs = Date.parse(row.createdAt)

  const item: SanitizedStaffAuditItem = {
    safeKey: toDomSafeAuditKey(row.id),
    auditShortRef: toShortEntityRef(row.id, 'AUD'),
    occurredAtIso: row.createdAt,
    occurredAtMalaysia: formatMalaysiaAuditDateTime(row.createdAt),
    operatorShortRef,
    ...(row.staffName ? { operatorName: row.staffName } : {}),
    tenantShortRef,
    targetType: scrubAuditFreeText(row.targetType) || 'platform',
    targetShortRef,
    actionType: rawActionType,
    riskLevel,
    reason: scrubAuditFreeText(row.accessReason ?? '—'),
    ...(row.limitChange ? { limitChange: { ...row.limitChange, reason: scrubAuditFreeText(row.limitChange.reason) } } : {}),
    requestId: sanitizeAuditRequestId(row.requestId, row.id),
  }

  return {
    item,
    internalStaffId: staffRaw,
    internalTenantId: row.tenantId,
    occurredAtMs: Number.isFinite(occurredAtMs) ? occurredAtMs : 0,
    pairedStaffActionId,
    isTriggerShadowRow,
  }
}

/** 只读游标分页审计检索：支持按操作人、租户、动作类型、起止时间、请求编号多维过滤，可对接 listOpsAuditLogsFromDb 或注入适配器 */
export async function queryStaffAuditLogs(deps: StaffActionAuditDeps | undefined, input: QueryStaffAuditLogsInput): Promise<QueryStaffAuditLogsResult> {
  const viewerStaffId = assertValidStaffId(input.staffId)
  const filters = createEmptyAuditFilterState({
    operatorQuery: input.operatorQuery,
    tenantId: input.tenantId,
    actionType: input.actionType,
    startTime: input.startTime,
    endTime: input.endTime,
    requestId: input.requestId,
  })
  const startMs = parseFilterBoundaryMs(filters.startTime, 'start')
  const endMs = parseFilterBoundaryMs(filters.endTime, 'end')
  const limit = input.limit ?? 20

  const backend = resolveEffectiveBackend(deps)
  if (backend.kind === 'pg') {
    try {
      const db = await backend.dbPromise
      const decoded = decodeCursor(input.cursor)
      const through = decoded && Number.isFinite(Date.parse(decoded.t)) ? new Date(decoded.t).toISOString() : undefined
      const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 100)
      const upperActionFilter = filters.actionType.trim().toUpperCase()
      const sqlActionPushdown =
        !upperActionFilter || upperActionFilter === 'ALL' || ALIASED_STAFF_AUDIT_TARGETS.has(upperActionFilter) ? undefined : upperActionFilter
      const matched: SanitizedStaffAuditItem[] = []
      let after: { at: string; id: string } | undefined
      // Fetch bounded database keyset batches until the *filtered* page is full.
      // Short references, canonicalized governance actions, and scrubbed request IDs require the shared JS sanitizer;
      // never cap the total search to the first batch of raw rows.
      for (;;) {
        const rawRows = await listOpsAuditLogsFromDb(db, {
          staffId: viewerStaffId,
          tenantId: filters.tenantId && isValidOpsUuid(filters.tenantId) ? filters.tenantId : undefined,
          actorId: filters.operatorQuery && isValidOpsUuid(filters.operatorQuery) ? filters.operatorQuery : undefined,
          limit: 200,
          staffPage: {
            actionType: sqlActionPushdown,
            startAt: startMs === null ? undefined : new Date(startMs).toISOString(),
            endAt: endMs === null ? undefined : new Date(endMs).toISOString(),
            through,
            after,
          },
        })
        for (const row of rawRows) {
          const entry = mapPgAuditRecordToSanitized(row)
          if (matchesAuditFilters(entry, filters, startMs, endMs)) matched.push(entry.item)
        }
        matched.sort((a, b) => b.occurredAtIso.localeCompare(a.occurredAtIso) || a.safeKey.localeCompare(b.safeKey))
        const page = paginateSortedItems(matched, input.cursor, safeLimit)
        const lastRaw = rawRows[rawRows.length - 1]
        const lastItem = page.items[page.items.length - 1]
        // Process the entire timestamp bucket before returning; equal-time rows
        // are publicly ordered by safeKey, not the internal UUID.
        if (rawRows.length < 200 || !lastRaw || (page.hasMore && lastItem && lastRaw.createdAt < lastItem.occurredAtIso)) {
          return { ...page, appliedFilters: filters }
        }
        after = { at: lastRaw.createdAt, id: lastRaw.id }
      }
    } catch (err) {
      mapRepoError(err)
    }
  }

  const all = await backend.adapter.listAllEntries()
  const matched = all
    .filter((entry) =>
      matchesAuditFilters(
        {
          item: entry.auditEntry,
          internalStaffId: entry.internalStaffId,
          internalTenantId: entry.internalTenantId,
          occurredAtMs: entry.occurredAtMs,
        },
        filters,
        startMs,
        endMs,
      ),
    )
    .sort((a, b) => {
      if (b.occurredAtMs !== a.occurredAtMs) return b.occurredAtMs - a.occurredAtMs
      return a.auditEntry.safeKey.localeCompare(b.auditEntry.safeKey)
    })

  const page = paginateSortedItems(
    matched.map((e) => e.auditEntry),
    input.cursor,
    limit,
  )

  return {
    ...page,
    appliedFilters: filters,
  }
}

const CSV_HEADER = 'occurred_at_malaysia,operator_ref,tenant_ref,target_ref,action_type,risk_level,reason,request_id'

/**
 * 带不可篡改审计留痕的脱敏 CSV 导出：
 * - 未填合法原因（<4 字）立即拒绝报 reason_required 且不产出 CSV、零落库；
 * - 合法原因先记一次 actionType='DATA_EXPORT' 写操作（支持幂等防连点与 TNT-XXXXXX 短码租户归属），再遍历全部游标页生成防公式注入的完整脱敏 CSV。
 */
export async function exportStaffAuditCsv(deps: StaffActionAuditDeps | undefined, input: ExportStaffAuditCsvInput): Promise<ExportStaffAuditCsvResult> {
  const reasonCheck = validateStaffActionReason(input.reason)
  if (!reasonCheck.ok) {
    throw new StaffActionError(reasonCheck.code)
  }

  if (isReadonlyStaffConsoleRole(deps?.staffRole)) {
    throw new StaffActionError('forbidden', 'Current staff role is read-only and cannot export audit archives')
  }

  const normalizedFilters = createEmptyAuditFilterState(input.filters)
  let singleTenantUuid: string | null =
    normalizedFilters.tenantId && isValidOpsUuid(normalizedFilters.tenantId) ? normalizedFilters.tenantId.toLowerCase() : null

  const backend = resolveEffectiveBackend(deps)
  if (!singleTenantUuid && normalizedFilters.tenantId && backend.kind === 'pg') {
    try {
      const db = await backend.dbPromise
      const pgSafeReason = toPgAccessReason(reasonCheck.reason)
      const verified = await verifyOpsPlatformStaffInDb(db, {
        staffId: assertValidStaffId(input.staffId),
        reason: pgSafeReason,
      })
      if (isReadonlyStaffConsoleRole(verified.opsRole) || isReadonlyStaffConsoleRole(verified.staffRole)) {
        throw new StaffActionError('forbidden', 'Current staff role is read-only and cannot export audit archives')
      }
      const rawNeedle = String(normalizedFilters.tenantId).trim()
      const lowerNeedle = rawNeedle.toLowerCase()
      const upperNeedle = rawNeedle.toUpperCase()
      singleTenantUuid = await db.asPlatform({ staffId: verified.staffId, reason: pgSafeReason }, async (tx) => {
        const res = await tx.query<{ id: string; slug: string }>(`SELECT id::text AS id, slug FROM tenant ORDER BY created_at ASC, id ASC`)
        const matches = res.rows.filter(
          (row) => row.slug.toLowerCase() === lowerNeedle || toShortEntityRef(row.id.toLowerCase(), 'TNT').toUpperCase() === upperNeedle,
        )
        return matches.length === 1 && matches[0] ? matches[0].id.toLowerCase() : null
      })
    } catch (err) {
      mapRepoError(err)
    }
  }

  // Binds the idempotency key to this reason and these filters. Digits become letters so the audit scrubber never reads them as a phone number.
  const requestDigest = createHash('sha256')
    .update(JSON.stringify([reasonCheck.reason, normalizedFilters]))
    .digest('hex')
    .slice(0, 32)
    .replace(/\d/g, (digit) => 'ghijklmnop'.charAt(Number(digit)))

  const submitResult = await submitStaffAction(deps, {
    staffId: input.staffId,
    actionType: 'DATA_EXPORT',
    tenantId: singleTenantUuid,
    targetType: 'audit_log',
    targetId: 'staff_audit_csv',
    params: {
      filterActionType: normalizedFilters.actionType,
      hasOperatorFilter: Boolean(normalizedFilters.operatorQuery),
      hasTenantFilter: Boolean(normalizedFilters.tenantId),
      hasTimeWindow: Boolean(normalizedFilters.startTime || normalizedFilters.endTime),
      requestDigest,
    },
    reason: reasonCheck.reason,
    idempotencyKey: input.idempotencyKey,
    requestId: input.requestId,
  })

  if (submitResult.staffAction.paramsSummary.requestDigest !== requestDigest) {
    throw new StaffActionError('conflict', 'idempotencyKey was already used with another reason or other filters')
  }

  const exportedRows: SanitizedStaffAuditItem[] = []
  const seenKeys = new Set<string>()
  let cursor: string | null = null
  for (;;) {
    const page = await queryStaffAuditLogs(deps, {
      staffId: input.staffId,
      ...normalizedFilters,
      cursor,
      limit: 100,
    })
    for (const item of page.items) {
      if (!seenKeys.has(item.safeKey)) {
        seenKeys.add(item.safeKey)
        exportedRows.push(item)
      }
    }
    if (!page.hasMore || !page.nextCursor) {
      break
    }
    cursor = page.nextCursor
  }

  const lines = [CSV_HEADER]
  for (const row of exportedRows) {
    lines.push(
      [
        escapeCsvCellSafe(row.occurredAtMalaysia),
        escapeCsvCellSafe(row.operatorShortRef),
        escapeCsvCellSafe(row.tenantShortRef ?? 'GLOBAL'),
        escapeCsvCellSafe(`${row.targetType}:${row.targetShortRef}`),
        escapeCsvCellSafe(row.actionType),
        escapeCsvCellSafe(row.riskLevel),
        escapeCsvCellSafe(row.reason),
        escapeCsvCellSafe(row.requestId),
      ].join(','),
    )
  }

  const createdMs = Date.parse(submitResult.auditEntry.occurredAtIso)
  const nowMs = Number.isFinite(createdMs) ? createdMs : Date.now()
  const shifted = new Date(nowMs + KUALA_LUMPUR_OFFSET_MS)
  const ymd = `${shifted.getUTCFullYear()}${pad2(shifted.getUTCMonth() + 1)}${pad2(shifted.getUTCDate())}`

  return {
    csv: `${lines.join('\n')}\n`,
    filename: `ops-staff-audit-${ymd}.csv`,
    rowCount: exportedRows.length,
    exportAction: submitResult.staffAction,
    exportAuditEntry: submitResult.auditEntry,
    deduplicated: submitResult.deduplicated,
  }
}

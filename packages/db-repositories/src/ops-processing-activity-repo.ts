// OPS-MIG-PROCESSING-ACTIVITY（Wave 4 Track-4 P1 · DISPATCH-2026-12-15 §2-M2）：
// O30 数据地图（processing_activity 只追加表）版本列表、追加写入（联动 staff_action + audit_log）及 O46.MAP 只读联表视图 PostgreSQL 仓储。
// 严格遵循 DB_ENTRY=ops（app_platform）、角色最小权限、子处理方存在性预检与生效时间单调不倒退守卫。

import { AppError, DATA_LEVELS, type DataLevel, type StaffRole } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { assertOpsDbEntry, assertOpsUuid, verifyOpsPlatformStaffInDb } from './ops-platform-wiring.ts'

export const PROCESSING_ACTIVITY_WRITE_ROLES: readonly StaffRole[] = ['PLATFORM_ADMIN', 'OPERATIONS'] as const
export const PROCESSING_ACTIVITY_READ_ROLES: readonly StaffRole[] = ['PLATFORM_ADMIN', 'OPERATIONS', 'REVIEWER', 'SUPPORT', 'FINANCE_OPS'] as const

export const PROCESSING_LEGAL_BASES = ['CONTRACT', 'LEGITIMATE_INTEREST', 'CONSENT', 'LEGAL_OBLIGATION'] as const
export type OpsProcessingLegalBasis = (typeof PROCESSING_LEGAL_BASES)[number]

const ACTIVITY_CODE_RE = /^[a-z][a-z0-9_-]{1,62}$/
const COUNTRY_CODE_RE = /^[A-Z]{2}$/
const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9_.:-]{16,128}$/

export interface OpsProcessingActivityRecord {
  readonly id: string
  readonly code: string
  readonly version: number
  readonly name: string
  readonly purpose: string
  readonly legalBasis: OpsProcessingLegalBasis
  readonly dataCategories: readonly DataLevel[]
  readonly dataSubjects: readonly string[]
  readonly retentionPolicyId: string | null
  readonly subprocessorCodes: readonly string[]
  readonly locations: readonly string[]
  readonly effectiveFromIso: string
  readonly effectiveUntilIso: string | null
  readonly createdBy: string
  readonly createdAtIso: string
}

export interface OpsO46DataMapViewItem {
  readonly code: string
  readonly version: number
  readonly name: string
  readonly purpose: string
  readonly legalBasis: OpsProcessingLegalBasis
  readonly dataCategories: readonly DataLevel[]
  readonly dataSubjects: readonly string[]
  readonly subprocessorCodes: readonly string[]
  readonly locations: readonly string[]
  readonly retentionDataCategory: string | null
  readonly retentionPeriodText: string | null
  readonly retentionAnchor: string | null
  readonly effectiveFromIso: string
  readonly effectiveUntilIso: string | null
  readonly createdAtIso: string
}

export type AppendProcessingActivityResult =
  | {
      readonly ok: true
      readonly activity: OpsProcessingActivityRecord
      readonly staffActionId: string
    }
  | {
      readonly ok: false
      readonly code: 'effective_from_before_previous'
      readonly previousVersion: number
      readonly previousEffectiveFromIso: string
    }
  | {
      readonly ok: false
      readonly code: 'unknown_subprocessor_codes'
      readonly unknownCodes: readonly string[]
    }

interface SqlProcessingActivityRow {
  id: string
  code: string
  version: number | string
  name: string
  purpose: string
  legal_basis: OpsProcessingLegalBasis
  data_categories: string[]
  data_subjects: string[]
  retention_policy_id: string | null
  subprocessor_codes: string[]
  locations: string[]
  effective_from: Date | string
  effective_until: Date | string | null
  created_by: string
  created_at: Date | string
}

interface SqlO46DataMapRow extends SqlProcessingActivityRow {
  retention_data_category: string | null
  retention_text: string | null
  retention_anchor: string | null
}

const PROCESSING_ACTIVITY_COLUMNS = `
  id,
  code,
  version,
  name,
  purpose,
  legal_basis,
  data_categories,
  data_subjects,
  retention_policy_id,
  subprocessor_codes,
  locations,
  effective_from,
  effective_until,
  created_by,
  created_at
`

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString()
}

function toOptionalIso(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null
  return toIso(value)
}

function mapActivityRow(row: SqlProcessingActivityRow): OpsProcessingActivityRecord {
  return {
    id: row.id.toLowerCase(),
    code: row.code,
    version: Number(row.version),
    name: row.name,
    purpose: row.purpose,
    legalBasis: row.legal_basis,
    dataCategories: [...(row.data_categories ?? [])] as DataLevel[],
    dataSubjects: [...(row.data_subjects ?? [])],
    retentionPolicyId: row.retention_policy_id ? row.retention_policy_id.toLowerCase() : null,
    subprocessorCodes: [...(row.subprocessor_codes ?? [])],
    locations: [...(row.locations ?? [])],
    effectiveFromIso: toIso(row.effective_from),
    effectiveUntilIso: toOptionalIso(row.effective_until),
    createdBy: row.created_by.toLowerCase(),
    createdAtIso: toIso(row.created_at),
  }
}

function assertActivityCode(raw: unknown, fieldName = 'code'): string {
  if (typeof raw !== 'string' || !ACTIVITY_CODE_RE.test(raw.trim())) {
    throw new AppError('invalid_input', `${fieldName} must match ^[a-z][a-z0-9_-]{1,62}$`)
  }
  return raw.trim()
}

function assertBoundedText(raw: unknown, fieldName: string, minLen: number, maxLen: number): string {
  if (typeof raw !== 'string') {
    throw new AppError('invalid_input', `${fieldName} is required`)
  }
  const trimmed = raw.trim()
  if (trimmed.length < minLen || trimmed.length > maxLen) {
    throw new AppError('invalid_input', `${fieldName} must be between ${minLen} and ${maxLen} characters`)
  }
  return trimmed
}

function assertLegalBasis(raw: unknown): OpsProcessingLegalBasis {
  if (typeof raw !== 'string' || !(PROCESSING_LEGAL_BASES as readonly string[]).includes(raw)) {
    throw new AppError('invalid_input', 'legalBasis must be CONTRACT, LEGITIMATE_INTEREST, CONSENT, or LEGAL_OBLIGATION')
  }
  return raw as OpsProcessingLegalBasis
}

function assertDataCategories(raw: unknown): DataLevel[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > DATA_LEVELS.length) {
    throw new AppError('invalid_input', 'dataCategories must be a non-empty subset of DATA_LEVELS')
  }
  const unique = new Set<DataLevel>()
  for (const item of raw) {
    if (typeof item !== 'string' || !(DATA_LEVELS as readonly string[]).includes(item)) {
      throw new AppError('invalid_input', `Invalid dataCategory: ${String(item)}`)
    }
    unique.add(item as DataLevel)
  }
  return [...unique]
}

function assertDataSubjects(raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 50) {
    throw new AppError('invalid_input', 'dataSubjects must contain 1-50 non-empty items')
  }
  const unique = new Set<string>()
  for (const item of raw) {
    if (typeof item !== 'string' || item.trim().length < 1 || item.trim().length > 100) {
      throw new AppError('invalid_input', 'Each dataSubject must be 1-100 non-empty characters')
    }
    unique.add(item.trim())
  }
  return [...unique]
}

function assertSubprocessorCodes(raw: unknown): string[] {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw) || raw.length > 50) {
    throw new AppError('invalid_input', 'subprocessorCodes must be an array of at most 50 codes')
  }
  const unique = new Set<string>()
  for (const item of raw) {
    unique.add(assertActivityCode(item, 'subprocessorCode'))
  }
  return [...unique]
}

function assertLocationCountries(raw: unknown): string[] {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw) || raw.length > 50) {
    throw new AppError('invalid_input', 'locations must be an array of at most 50 ISO-3166-1 alpha-2 country codes')
  }
  const unique = new Set<string>()
  for (const item of raw) {
    if (typeof item !== 'string' || !COUNTRY_CODE_RE.test(item.trim().toUpperCase())) {
      throw new AppError('invalid_input', `Invalid ISO country code in locations: ${String(item)}`)
    }
    unique.add(item.trim().toUpperCase())
  }
  return [...unique]
}

function assertIsoTimestamp(raw: unknown, fieldName: string): { readonly iso: string; readonly ms: number } {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    throw new AppError('invalid_input', `${fieldName} must be an ISO-8601 timestamp string`)
  }
  const ms = Date.parse(raw)
  if (!Number.isFinite(ms)) {
    throw new AppError('invalid_input', `${fieldName} is not a valid timestamp`)
  }
  return { iso: new Date(ms).toISOString(), ms }
}

function assertIdempotencyKey(raw: unknown): string {
  if (typeof raw !== 'string' || !IDEMPOTENCY_KEY_RE.test(raw.trim())) {
    throw new AppError('invalid_input', 'idempotencyKey must be 16-128 characters matching [A-Za-z0-9_.:-]')
  }
  return raw.trim()
}

async function appendProcessingActivityAudit(
  tx: Tx,
  params: {
    readonly staffId: string
    readonly activityId: string
    readonly reason: string
    readonly metadata: Record<string, unknown>
  },
): Promise<void> {
  await tx.query(
    `INSERT INTO audit_log (
       tenant_id, actor_type, actor_id, action, target_type, target_id, access_reason, metadata
     ) VALUES (
       NULL, 'STAFF', $1::uuid, 'compliance.processing_activity.appended', 'processing_activity', $2::uuid, $3, $4::jsonb
     )`,
    [params.staffId, params.activityId, params.reason, JSON.stringify(params.metadata)],
  )
}

/**
 * 查询平台数据处理活动记录列表（支持按 code 过滤及 onlyLatestVersion 仅取每项 code 的最新版本）。
 */
export async function listProcessingActivitiesInDb(
  db: Db,
  input: {
    readonly staffId: string
    readonly code?: string | null
    readonly onlyLatestVersion?: boolean
    readonly reason?: string
  },
): Promise<readonly OpsProcessingActivityRecord[]> {
  assertOpsDbEntry(db)
  const filterCode = input.code !== undefined && input.code !== null ? assertActivityCode(input.code, 'code') : null
  const onlyLatest = Boolean(input.onlyLatestVersion)
  const reason = input.reason?.trim() && input.reason.trim().length >= 4 ? input.reason.trim() : '查看 O30 合规数据处理活动登记列表'

  const verified = await verifyOpsPlatformStaffInDb(db, {
    staffId: input.staffId,
    reason,
    allowedRoles: PROCESSING_ACTIVITY_READ_ROLES,
  })

  return db.asPlatform({ staffId: verified.staffId, reason }, async (tx) => {
    if (onlyLatest) {
      const res = filterCode
        ? await tx.query<SqlProcessingActivityRow>(
            `SELECT DISTINCT ON (code) ${PROCESSING_ACTIVITY_COLUMNS}
               FROM processing_activity
              WHERE code = $1
              ORDER BY code ASC, version DESC`,
            [filterCode],
          )
        : await tx.query<SqlProcessingActivityRow>(
            `SELECT DISTINCT ON (code) ${PROCESSING_ACTIVITY_COLUMNS}
               FROM processing_activity
              ORDER BY code ASC, version DESC`,
          )
      return res.rows.map(mapActivityRow)
    }

    const res = filterCode
      ? await tx.query<SqlProcessingActivityRow>(
          `SELECT ${PROCESSING_ACTIVITY_COLUMNS}
             FROM processing_activity
            WHERE code = $1
            ORDER BY version ASC`,
          [filterCode],
        )
      : await tx.query<SqlProcessingActivityRow>(
          `SELECT ${PROCESSING_ACTIVITY_COLUMNS}
             FROM processing_activity
            ORDER BY code ASC, version ASC`,
        )
    return res.rows.map(mapActivityRow)
  })
}

export const listProcessingActivities = listProcessingActivitiesInDb

/**
 * 为指定 code 追加一版新的处理活动记录（只增不改）：
 * - 校验引用的 subprocessorCodes 均已在 subprocessor 登记，否则返回 `unknown_subprocessor_codes`；
 * - 校验新版本 effectiveFrom 不早于上一版 effective_from，否则返回 `effective_from_before_previous`；
 * - 同事务追加 processing_activity（version = prev + 1，首版为 1），并写入 COMPLIANCE_CONFIG_CHANGE staff_action 与 audit_log。
 */
export async function appendProcessingActivityVersionInDb(
  db: Db,
  input: {
    readonly staffId: string
    readonly code: string
    readonly name: string
    readonly purpose: string
    readonly legalBasis: OpsProcessingLegalBasis
    readonly dataCategories: readonly DataLevel[]
    readonly dataSubjects: readonly string[]
    readonly retentionPolicyId?: string | null
    readonly subprocessorCodes?: readonly string[]
    readonly locations?: readonly string[]
    readonly effectiveFromIso: string
    readonly effectiveUntilIso?: string | null
    readonly reason: string
    readonly idempotencyKey: string
  },
): Promise<AppendProcessingActivityResult> {
  assertOpsDbEntry(db)
  const code = assertActivityCode(input.code, 'code')
  const name = assertBoundedText(input.name, 'name', 1, 200)
  const purpose = assertBoundedText(input.purpose, 'purpose', 1, 1000)
  const legalBasis = assertLegalBasis(input.legalBasis)
  const dataCategories = assertDataCategories(input.dataCategories)
  const dataSubjects = assertDataSubjects(input.dataSubjects)
  const retentionPolicyId =
    input.retentionPolicyId !== undefined && input.retentionPolicyId !== null ? assertOpsUuid(input.retentionPolicyId, 'retentionPolicyId') : null
  const subprocessorCodes = assertSubprocessorCodes(input.subprocessorCodes)
  const locations = assertLocationCountries(input.locations)
  const effectiveFrom = assertIsoTimestamp(input.effectiveFromIso, 'effectiveFromIso')
  const effectiveUntil =
    input.effectiveUntilIso !== undefined && input.effectiveUntilIso !== null ? assertIsoTimestamp(input.effectiveUntilIso, 'effectiveUntilIso') : null
  if (effectiveUntil !== null && effectiveUntil.ms <= effectiveFrom.ms) {
    throw new AppError('invalid_input', 'effectiveUntilIso must be strictly after effectiveFromIso')
  }
  const reason = assertBoundedText(input.reason, 'reason', 4, 2000)
  const idempotencyKey = assertIdempotencyKey(input.idempotencyKey)

  const verified = await verifyOpsPlatformStaffInDb(db, {
    staffId: input.staffId,
    reason,
    allowedRoles: PROCESSING_ACTIVITY_WRITE_ROLES,
  })

  return db.asPlatform({ staffId: verified.staffId, reason }, async (tx) => {
    if (subprocessorCodes.length > 0) {
      const knownRes = await tx.query<{ code: string }>(`SELECT DISTINCT code FROM subprocessor WHERE code = ANY($1::text[])`, [subprocessorCodes])
      const knownSet = new Set(knownRes.rows.map((r) => r.code))
      const unknownCodes = subprocessorCodes.filter((c) => !knownSet.has(c))
      if (unknownCodes.length > 0) {
        return {
          ok: false,
          code: 'unknown_subprocessor_codes',
          unknownCodes,
        }
      }
    }

    await tx.query(`SELECT pg_advisory_xact_lock(hashtext('processing_activity:' || $1))`, [code])
    const prevRes = await tx.query<{ version: number | string; effective_from: Date | string }>(
      `SELECT version, effective_from
         FROM processing_activity
        WHERE code = $1
        ORDER BY version DESC
        LIMIT 1`,
      [code],
    )
    const prevRow = prevRes.rows[0]
    let nextVersion = 1
    if (prevRow) {
      const prevVersion = Number(prevRow.version)
      const prevEffectiveIso = toIso(prevRow.effective_from)
      const prevEffectiveMs = Date.parse(prevEffectiveIso)
      if (effectiveFrom.ms < prevEffectiveMs) {
        return {
          ok: false,
          code: 'effective_from_before_previous',
          previousVersion: prevVersion,
          previousEffectiveFromIso: prevEffectiveIso,
        }
      }
      nextVersion = prevVersion + 1
    }

    const insertedRes = await tx.query<SqlProcessingActivityRow>(
      `INSERT INTO processing_activity (
         code, version, name, purpose, legal_basis,
         data_categories, data_subjects, retention_policy_id,
         subprocessor_codes, locations, effective_from, effective_until, created_by
       ) VALUES (
         $1, $2, $3, $4, $5,
         $6::text[], $7::text[], $8::uuid,
         $9::text[], $10::text[], $11::timestamptz, $12::timestamptz, $13::uuid
       )
       RETURNING ${PROCESSING_ACTIVITY_COLUMNS}`,
      [
        code,
        nextVersion,
        name,
        purpose,
        legalBasis,
        dataCategories,
        dataSubjects,
        retentionPolicyId,
        subprocessorCodes,
        locations,
        effectiveFrom.iso,
        effectiveUntil?.iso ?? null,
        verified.staffId,
      ],
    )
    const insertedRow = insertedRes.rows[0]
    if (!insertedRow) {
      throw new AppError('internal', 'Failed to insert processing_activity version')
    }
    const activity = mapActivityRow(insertedRow)

    const actionRes = await tx.query<{ id: string }>(
      `INSERT INTO staff_action (
         staff_id, tenant_id, action_type, target_type, target_ref,
         params, reason, risk_level, review_mode, status, idempotency_key
       ) VALUES (
         $1::uuid, NULL, 'COMPLIANCE_CONFIG_CHANGE', 'processing_activity', $2,
         $3::jsonb, $4, 'NORMAL', 'NONE', 'EFFECTIVE', $5
       )
       RETURNING id`,
      [
        verified.staffId,
        `${activity.code}@v${activity.version}`,
        JSON.stringify({
          code: activity.code,
          version: activity.version,
          legalBasis: activity.legalBasis,
          dataCategories: activity.dataCategories,
          subprocessorCodes: activity.subprocessorCodes,
          locations: activity.locations,
          effectiveFromIso: activity.effectiveFromIso,
        }),
        reason,
        idempotencyKey,
      ],
    )
    const staffActionId = actionRes.rows[0]?.id?.toLowerCase()
    if (!staffActionId) {
      throw new AppError('internal', 'Failed to record COMPLIANCE_CONFIG_CHANGE staff_action')
    }

    await appendProcessingActivityAudit(tx, {
      staffId: verified.staffId,
      activityId: activity.id,
      reason,
      metadata: {
        staffActionId,
        idempotencyKey,
        code: activity.code,
        version: activity.version,
        legalBasis: activity.legalBasis,
        subprocessorCodes: activity.subprocessorCodes,
        locations: activity.locations,
        effectiveFromIso: activity.effectiveFromIso,
      },
    })

    return {
      ok: true,
      activity,
      staffActionId,
    }
  })
}

export const appendProcessingActivityVersion = appendProcessingActivityVersionInDb

/**
 * O46.MAP 数据地图只读投影：取每项处理活动 code 的最新版本并左连接 retention_policy 保留期配置，
 * 支持按国家代码（locationCountry）过滤，不暴露创建人内部 UUID。
 */
export async function listO46DataMapViewInDb(
  db: Db,
  input: {
    readonly staffId: string
    readonly locationCountry?: string | null
    readonly reason?: string
  },
): Promise<readonly OpsO46DataMapViewItem[]> {
  assertOpsDbEntry(db)
  const filterCountry =
    input.locationCountry !== undefined && input.locationCountry !== null && input.locationCountry.trim() !== ''
      ? input.locationCountry.trim().toUpperCase()
      : null
  if (filterCountry !== null && !COUNTRY_CODE_RE.test(filterCountry)) {
    throw new AppError('invalid_input', 'locationCountry must be a 2-letter uppercase ISO country code')
  }
  const reason = input.reason?.trim() && input.reason.trim().length >= 4 ? input.reason.trim() : '查看 O46.MAP 合规数据地图最新有效视图'

  const verified = await verifyOpsPlatformStaffInDb(db, {
    staffId: input.staffId,
    reason,
    allowedRoles: PROCESSING_ACTIVITY_READ_ROLES,
  })

  return db.asPlatform({ staffId: verified.staffId, reason }, async (tx) => {
    const baseSql = `
      WITH latest AS (
        SELECT DISTINCT ON (p.code)
               p.id, p.code, p.version, p.name, p.purpose, p.legal_basis,
               p.data_categories, p.data_subjects, p.retention_policy_id,
               p.subprocessor_codes, p.locations, p.effective_from, p.effective_until,
               p.created_by, p.created_at
          FROM processing_activity p
         ORDER BY p.code ASC, p.version DESC
      )
      SELECT l.*,
             rp.data_category AS retention_data_category,
             rp.retention::text AS retention_text,
             rp.anchor AS retention_anchor
        FROM latest l
        LEFT JOIN retention_policy rp ON rp.id = l.retention_policy_id
    `
    const res = filterCountry
      ? await tx.query<SqlO46DataMapRow>(`${baseSql} WHERE $1 = ANY(l.locations) ORDER BY l.code ASC`, [filterCountry])
      : await tx.query<SqlO46DataMapRow>(`${baseSql} ORDER BY l.code ASC`)

    return res.rows.map((row) => ({
      code: row.code,
      version: Number(row.version),
      name: row.name,
      purpose: row.purpose,
      legalBasis: row.legal_basis,
      dataCategories: [...(row.data_categories ?? [])] as DataLevel[],
      dataSubjects: [...(row.data_subjects ?? [])],
      subprocessorCodes: [...(row.subprocessor_codes ?? [])],
      locations: [...(row.locations ?? [])],
      retentionDataCategory: row.retention_data_category,
      retentionPeriodText: row.retention_text,
      retentionAnchor: row.retention_anchor,
      effectiveFromIso: toIso(row.effective_from),
      effectiveUntilIso: toOptionalIso(row.effective_until),
      createdAtIso: toIso(row.created_at),
    }))
  })
}

export interface OpsSubprocessorRecord {
  readonly code: string
  readonly version: number
  readonly name: string
  readonly purpose: string
  readonly dataLevels: readonly string[]
  readonly locations: readonly string[]
  readonly effectiveFromIso: string
  readonly effectiveUntilIso: string | null
}

/** 子处理方清单：每个 code 取最新版本（含已公告、尚未生效的版本），只读。 */
export async function listLatestSubprocessorsInDb(db: Db, input: { readonly staffId: string }): Promise<readonly OpsSubprocessorRecord[]> {
  assertOpsDbEntry(db)
  const reason = '查看子处理方登记清单'
  const verified = await verifyOpsPlatformStaffInDb(db, { staffId: input.staffId, reason, allowedRoles: PROCESSING_ACTIVITY_READ_ROLES })

  return db.asPlatform({ staffId: verified.staffId, reason }, async (tx) => {
    const res = await tx.query<{
      code: string
      version: number | string
      name: string
      purpose: string
      data_levels: string[]
      locations: string[]
      effective_from: Date | string
      effective_until: Date | string | null
    }>(
      `SELECT DISTINCT ON (code) code, version, name, purpose, data_levels, locations, effective_from, effective_until
         FROM subprocessor
        ORDER BY code ASC, version DESC`,
    )
    return res.rows.map((row) => ({
      code: row.code,
      version: Number(row.version),
      name: row.name,
      purpose: row.purpose,
      dataLevels: [...row.data_levels],
      locations: [...row.locations],
      effectiveFromIso: new Date(row.effective_from).toISOString(),
      effectiveUntilIso: row.effective_until === null ? null : new Date(row.effective_until).toISOString(),
    }))
  })
}

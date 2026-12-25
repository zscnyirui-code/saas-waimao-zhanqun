// Dedicated server adapter for GET/POST /api/ops/compliance-registry.
// Kept separate from ops-kyb-processing-api.ts so KYB and compliance-registry changes remain file-disjoint.

import type { DataLevel, StaffRole } from '@platform/core'
import { toShortEntityRef } from '@/app/compliance-registry/compliance-registry-model'
import type { Db } from '../../../../packages/db/src/index.ts'
import { assertOpsDbEntry, verifyOpsPlatformStaffInDb } from '../../../../packages/db-repositories/src/ops-platform-wiring.ts'
import {
  type AppendProcessingActivityResult,
  appendProcessingActivityVersionInDb,
  listO46DataMapViewInDb,
  listProcessingActivitiesInDb,
  type OpsO46DataMapViewItem,
  type OpsProcessingActivityRecord,
  type OpsProcessingLegalBasis,
  PROCESSING_ACTIVITY_READ_ROLES,
  PROCESSING_ACTIVITY_WRITE_ROLES,
} from '../../../../packages/db-repositories/src/ops-processing-activity-repo.ts'

const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9_.:-]{16,128}$/
const ACTIVITY_CODE_RE = /^[a-z][a-z0-9_-]{1,62}$/

export interface OpsPersistedSubprocessorItem {
  readonly code: string
  readonly version: number
  readonly name: string
  readonly purpose: string
  readonly dataLevels: readonly string[]
  readonly locations: readonly string[]
  readonly announcedAtIso: string
  readonly effectiveFromIso: string
  readonly effectiveUntilIso: string | null
}

export interface OpsPersistedRetentionPolicyItem {
  readonly id: string
  readonly dataCategory: string
  readonly country: string | null
  readonly retentionPeriodText: string | null
  readonly anchor: string
}

export interface OpsPersistedPolicyVersionItem {
  readonly docType: string
  readonly version: string
  readonly effectiveAtIso: string
  readonly requiresReacceptance: boolean
  readonly summary: string | null
}

export interface OpsPersistedComplianceAuditItem {
  readonly actionRef: string
  readonly targetRef: string
  readonly actorRef: string
  readonly reason: string
  readonly createdAtIso: string
}

export type AppendOpsComplianceActivityApiResult =
  | AppendProcessingActivityResult
  | {
      readonly ok: false
      readonly code: 'idempotency_key_conflict'
    }

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString()
}

function toOptionalIso(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null
  return toIso(value)
}

export function canReadOpsComplianceRegistry(role: StaffRole): boolean {
  return (PROCESSING_ACTIVITY_READ_ROLES as readonly string[]).includes(role)
}

export function canWriteOpsComplianceRegistry(role: StaffRole): boolean {
  return (PROCESSING_ACTIVITY_WRITE_ROLES as readonly string[]).includes(role)
}

export async function readOpsComplianceRegistrySnapshotFromDb(
  db: Db,
  input: {
    readonly staffId: string
    readonly code?: string | null
    readonly onlyLatestVersion?: boolean
    readonly locationCountry?: string | null
  },
): Promise<{
  readonly activities: readonly OpsProcessingActivityRecord[]
  readonly dataMap: readonly OpsO46DataMapViewItem[]
  readonly subprocessors: readonly OpsPersistedSubprocessorItem[]
  readonly retentionPolicies: readonly OpsPersistedRetentionPolicyItem[]
  readonly policyVersions: readonly OpsPersistedPolicyVersionItem[]
  readonly auditHistory: readonly OpsPersistedComplianceAuditItem[]
}> {
  assertOpsDbEntry(db)
  const normalizedCode = input.code && input.code.trim().length > 0 ? input.code.trim() : null
  const normalizedCountry = input.locationCountry && input.locationCountry.trim().length > 0 ? input.locationCountry.trim().toUpperCase() : null
  const reason = '运营台接口读取合规登记册与持久化关联表'

  const [activities, dataMap, extra] = await Promise.all([
    listProcessingActivitiesInDb(db, {
      staffId: input.staffId,
      code: normalizedCode,
      onlyLatestVersion: input.onlyLatestVersion ?? false,
      reason: '运营台接口读取 O30 数据处理活动登记版本列表',
    }),
    listO46DataMapViewInDb(db, {
      staffId: input.staffId,
      locationCountry: normalizedCountry,
      reason: '运营台接口读取 O46.MAP 合规数据地图最新有效视图',
    }),
    db.asPlatform({ staffId: input.staffId, reason }, async (tx) => {
      const [subRes, retRes, polRes, audRes] = await Promise.all([
        tx.query<{
          code: string
          version: number | string
          name: string
          purpose: string
          data_levels: string[]
          locations: string[]
          announced_at: Date | string
          effective_from: Date | string
          effective_until: Date | string | null
        }>(
          `SELECT code, version, name, purpose, data_levels, locations, announced_at, effective_from, effective_until
             FROM subprocessor
            WHERE ($1::text IS NULL OR $1 = ANY(locations))
            ORDER BY code ASC, version DESC
            LIMIT 100`,
          [normalizedCountry],
        ),
        tx.query<{
          id: string
          data_category: string
          country: string | null
          retention_text: string | null
          anchor: string
        }>(
          `SELECT id::text, data_category, btrim(country) AS country, retention::text AS retention_text, anchor
             FROM retention_policy
            ORDER BY data_category ASC, country ASC NULLS FIRST`,
        ),
        tx.query<{
          doc_type: string
          version: string
          effective_at: Date | string
          requires_reacceptance: boolean
          summary: string | null
        }>(
          `SELECT doc_type, version, effective_at, requires_reacceptance, summary
             FROM legal_document_version
            ORDER BY effective_at DESC, doc_type ASC, version DESC
            LIMIT 100`,
        ),
        tx.query<{
          id: string
          staff_id: string
          target_ref: string
          reason: string
          requested_at: Date | string
        }>(
          `SELECT id::text, staff_id::text, target_ref, reason, requested_at
             FROM staff_action
            WHERE action_type = 'COMPLIANCE_CONFIG_CHANGE'
            ORDER BY requested_at DESC
            LIMIT 50`,
        ),
      ])

      return {
        subprocessors: subRes.rows.map((r) => ({
          code: r.code,
          version: Number(r.version),
          name: r.name,
          purpose: r.purpose,
          dataLevels: [...(r.data_levels ?? [])],
          locations: [...(r.locations ?? [])],
          announcedAtIso: toIso(r.announced_at),
          effectiveFromIso: toIso(r.effective_from),
          effectiveUntilIso: toOptionalIso(r.effective_until),
        })),
        retentionPolicies: retRes.rows.map((r) => ({
          id: r.id.toLowerCase(),
          dataCategory: r.data_category,
          country: r.country && r.country.length > 0 ? r.country : null,
          retentionPeriodText: r.retention_text,
          anchor: r.anchor,
        })),
        policyVersions: polRes.rows.map((r) => ({
          docType: r.doc_type,
          version: r.version,
          effectiveAtIso: toIso(r.effective_at),
          requiresReacceptance: Boolean(r.requires_reacceptance),
          summary: r.summary,
        })),
        auditHistory: audRes.rows.map((r) => ({
          actionRef: toShortEntityRef(r.id, 'AUD'),
          targetRef: r.target_ref,
          actorRef: toShortEntityRef(r.staff_id, 'STF'),
          reason: r.reason,
          createdAtIso: toIso(r.requested_at),
        })),
      }
    }),
  ])

  return {
    activities,
    dataMap,
    ...extra,
  }
}

export async function appendOpsComplianceActivityFromApi(
  db: Db,
  input: {
    readonly staffId: string
    readonly body: Readonly<Record<string, unknown>>
  },
): Promise<AppendOpsComplianceActivityApiResult> {
  assertOpsDbEntry(db)
  const b = input.body
  const rawKey = typeof b.idempotencyKey === 'string' ? b.idempotencyKey.trim() : ''
  const rawCode = typeof b.code === 'string' ? b.code.trim() : ''

  if (IDEMPOTENCY_KEY_RE.test(rawKey) && ACTIVITY_CODE_RE.test(rawCode)) {
    const verified = await verifyOpsPlatformStaffInDb(db, {
      staffId: input.staffId,
      reason: '运营台校验数据处理活动幂等重放记录',
      allowedRoles: PROCESSING_ACTIVITY_WRITE_ROLES,
    })
    const replay = await db.asPlatform({ staffId: verified.staffId, reason: '运营台读取数据处理活动幂等写入记录' }, async (tx) => {
      const existingAction = await tx.query<{
        id: string
        staff_id: string
        action_type: string
        target_type: string
        params: { code?: string; version?: number }
      }>(`SELECT id::text, staff_id::text, action_type, target_type, params FROM staff_action WHERE idempotency_key = $1 LIMIT 1`, [rawKey])
      const hit = existingAction.rows[0]
      if (!hit) return null
      if (
        hit.staff_id.toLowerCase() !== verified.staffId ||
        hit.action_type !== 'COMPLIANCE_CONFIG_CHANGE' ||
        hit.target_type !== 'processing_activity' ||
        hit.params?.code !== rawCode ||
        typeof hit.params?.version !== 'number'
      ) {
        return { conflict: true as const }
      }
      const actRes = await tx.query<{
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
      }>(
        `SELECT id, code, version, name, purpose, legal_basis, data_categories, data_subjects,
                retention_policy_id, subprocessor_codes, locations, effective_from, effective_until, created_by, created_at
           FROM processing_activity
          WHERE code = $1 AND version = $2
          LIMIT 1`,
        [rawCode, hit.params.version],
      )
      const row = actRes.rows[0]
      if (!row) return { conflict: true as const }
      const activity: OpsProcessingActivityRecord = {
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
      return {
        conflict: false as const,
        activity,
        staffActionId: hit.id.toLowerCase(),
      }
    })

    if (replay) {
      if (replay.conflict) {
        return { ok: false, code: 'idempotency_key_conflict' }
      }
      return {
        ok: true,
        activity: replay.activity,
        staffActionId: replay.staffActionId,
      }
    }
  }

  const effectiveFromIso = typeof b.effectiveFromIso === 'string' ? b.effectiveFromIso : typeof b.effectiveFrom === 'string' ? b.effectiveFrom : ''
  const effectiveUntilIso =
    typeof b.effectiveUntilIso === 'string'
      ? b.effectiveUntilIso
      : typeof b.effectiveUntil === 'string'
        ? b.effectiveUntil
        : b.effectiveUntilIso === null || b.effectiveUntil === null
          ? null
          : undefined

  return appendProcessingActivityVersionInDb(db, {
    staffId: input.staffId,
    code: b.code as string,
    name: b.name as string,
    purpose: b.purpose as string,
    legalBasis: b.legalBasis as OpsProcessingLegalBasis,
    dataCategories: b.dataCategories as readonly DataLevel[],
    dataSubjects: b.dataSubjects as readonly string[],
    retentionPolicyId: typeof b.retentionPolicyId === 'string' && b.retentionPolicyId.trim() !== '' ? b.retentionPolicyId : null,
    subprocessorCodes: (b.subprocessorCodes as readonly string[] | undefined) ?? [],
    locations: (b.locations as readonly string[] | undefined) ?? [],
    effectiveFromIso,
    effectiveUntilIso,
    reason: b.reason as string,
    idempotencyKey: b.idempotencyKey as string,
  })
}

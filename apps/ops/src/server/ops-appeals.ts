// Ops /appeals: live PostgreSQL merchant enforcement appeal queue & independent-reviewer adjudication (I2-06 / 0925_i2_enforcement.sql).
import { createHash, randomBytes } from 'node:crypto'
import type { StaffRole } from '@platform/core'
import { requireOpsApiStaff } from '@/server/ops-api-http'
import { isValidOpsUuid } from '../../../../packages/db-repositories/src/ops-platform-wiring.ts'

export const OPS_APPEAL_WRITE_ROLES: readonly StaffRole[] = ['PLATFORM_ADMIN', 'OPERATIONS']

const RAW_UUID_GLOBAL_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi
const APPEAL_SHORT_REF_RE = /^ENF-[0-9A-F]{8}$/i
const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9_.:-]{16,128}$/

export type OpsAppealOutcome = 'UPHELD' | 'OVERTURNED'

export interface OpsAppealRow {
  readonly id: string
  readonly appealRef: string
  readonly tenantRef: string
  readonly tenant: string
  readonly tenantSlug: string
  readonly kind: string
  readonly policyCode: string
  readonly status: string
  readonly merchantNotice: string
  readonly appealText: string
  readonly submittedAtIso: string
  readonly outcome: OpsAppealOutcome | null
  readonly decidedAtIso: string | null
  readonly decisionNote: string | null
  readonly requiresDifferentReviewer: boolean
}

export interface OpsAppealsSnapshot {
  readonly appeals: readonly OpsAppealRow[] | null
  readonly canAdjudicate: boolean
}

export function toOpsAppealShortCode(rawId: string, prefix: 'ENF' | 'TNT' | 'ACT' | 'REF' = 'ENF'): string {
  const digest = createHash('sha256').update(`${prefix}:${rawId.trim().toLowerCase()}`, 'utf8').digest('hex').slice(0, 8).toUpperCase()
  return `${prefix}-${digest}`
}

export function scrubOpsAppealUuids(text: string | null | undefined, prefix: 'ENF' | 'TNT' | 'REF' = 'REF'): string {
  if (!text) return ''
  return text.replace(RAW_UUID_GLOBAL_RE, (matched) => toOpsAppealShortCode(matched, prefix))
}

export function canStaffAdjudicateAppeals(staffRole: StaffRole, qaTenantIds?: readonly string[]): boolean {
  if (qaTenantIds !== undefined) return false
  return OPS_APPEAL_WRITE_ROLES.includes(staffRole)
}

interface DbAppealRecord {
  id: string
  tenant_id: string
  tenant: string
  tenant_slug: string
  kind: string
  policy_code: string
  status: string
  merchant_notice: string
  appeal_text: string | null
  decided_by: string
  appeal_submitted_at: Date | string
  appeal_outcome: OpsAppealOutcome | null
  appeal_decided_at: Date | string | null
  appeal_decision_note: string | null
}

function mapAppealRow(row: DbAppealRecord, currentStaffId: string): OpsAppealRow {
  const appealRef = toOpsAppealShortCode(row.id, 'ENF')
  return {
    id: appealRef,
    appealRef,
    tenantRef: toOpsAppealShortCode(row.tenant_id, 'TNT'),
    tenant: scrubOpsAppealUuids(row.tenant, 'TNT'),
    tenantSlug: scrubOpsAppealUuids(row.tenant_slug, 'TNT'),
    kind: row.kind,
    policyCode: row.policy_code,
    status: row.status,
    merchantNotice: scrubOpsAppealUuids(row.merchant_notice, 'REF'),
    appealText: scrubOpsAppealUuids(row.appeal_text ?? '', 'REF'),
    submittedAtIso: new Date(row.appeal_submitted_at).toISOString(),
    outcome: row.appeal_outcome,
    decidedAtIso: row.appeal_decided_at ? new Date(row.appeal_decided_at).toISOString() : null,
    decisionNote: row.appeal_decision_note ? scrubOpsAppealUuids(row.appeal_decision_note, 'REF') : null,
    requiresDifferentReviewer: row.decided_by.toLowerCase() === currentStaffId.toLowerCase(),
  }
}

export async function loadOpsAppealsSnapshot(): Promise<OpsAppealsSnapshot> {
  try {
    const auth = await requireOpsApiStaff('Ops read enforcement appeals')
    if (auth instanceof Response) {
      return { appeals: null, canAdjudicate: false }
    }
    const canAdjudicate = canStaffAdjudicateAppeals(auth.staff.staffRole, auth.qaTenantIds)

    if (Array.isArray(auth.qaTenantIds)) {
      const scopedTenantIds = auth.qaTenantIds.filter((id) => isValidOpsUuid(id))
      if (scopedTenantIds.length === 0) {
        return { appeals: [], canAdjudicate: false }
      }
      const rows = await auth.db.asPlatform({ staffId: auth.staff.staffId, reason: 'Ops QA-scoped appeals read' }, async (tx) => {
        const res = await tx.query<DbAppealRecord>(
          `SELECT e.id::text AS id,
                  e.tenant_id::text AS tenant_id,
                  t.legal_name AS tenant,
                  t.slug AS tenant_slug,
                  e.kind,
                  e.policy_code,
                  e.status,
                  e.merchant_notice,
                  e.appeal_text,
                  e.decided_by::text AS decided_by,
                  e.appeal_submitted_at,
                  e.appeal_outcome,
                  e.appeal_decided_at,
                  e.appeal_decision_note
             FROM enforcement_action e
             JOIN tenant t ON t.id = e.tenant_id
            WHERE e.appeal_submitted_at IS NOT NULL
              AND e.tenant_id = ANY($1::uuid[])
            ORDER BY e.appeal_submitted_at DESC
            LIMIT 100`,
          [scopedTenantIds],
        )
        return res.rows.map((r) => mapAppealRow(r, auth.staff.staffId))
      })
      return { appeals: rows, canAdjudicate: false }
    }

    const rows = await auth.db.asPlatform({ staffId: auth.staff.staffId, reason: 'Ops read enforcement appeals' }, async (tx) => {
      const res = await tx.query<DbAppealRecord>(
        `SELECT e.id::text AS id,
                e.tenant_id::text AS tenant_id,
                t.legal_name AS tenant,
                t.slug AS tenant_slug,
                e.kind,
                e.policy_code,
                e.status,
                e.merchant_notice,
                e.appeal_text,
                e.decided_by::text AS decided_by,
                e.appeal_submitted_at,
                e.appeal_outcome,
                e.appeal_decided_at,
                e.appeal_decision_note
           FROM enforcement_action e
           JOIN tenant t ON t.id = e.tenant_id
          WHERE e.appeal_submitted_at IS NOT NULL
          ORDER BY e.appeal_submitted_at DESC
          LIMIT 100`,
      )
      return res.rows.map((r) => mapAppealRow(r, auth.staff.staffId))
    })
    return { appeals: rows, canAdjudicate }
  } catch {
    return { appeals: null, canAdjudicate: false }
  }
}

/** Returns null on read failure so the page honestly displays an error alert; empty array when zero appeals exist. */
export async function loadOpsAppeals(): Promise<readonly OpsAppealRow[] | null> {
  const snapshot = await loadOpsAppealsSnapshot()
  return snapshot.appeals
}

export type AdjudicateOpsAppealResult =
  | {
      readonly ok: true
      readonly appeal: OpsAppealRow
      readonly actionRef: string
    }
  | {
      readonly ok: false
      readonly status: 400 | 403 | 404 | 409
      readonly code: 'invalid_input' | 'forbidden' | 'not_found' | 'conflict'
      readonly detail?: string
    }

export async function adjudicateOpsAppealInDb(input: {
  readonly db: Awaited<ReturnType<typeof import('@/server/db').getOpsDb>>
  readonly staffId: string
  readonly staffRole: StaffRole
  readonly qaTenantIds?: readonly string[]
  readonly targetRef: string
  readonly outcome: OpsAppealOutcome
  readonly decisionNote: string
  readonly idempotencyKey?: string
}): Promise<AdjudicateOpsAppealResult> {
  if (!canStaffAdjudicateAppeals(input.staffRole, input.qaTenantIds)) {
    return { ok: false, status: 403, code: 'forbidden', detail: 'insufficient_role' }
  }

  const trimmedTarget: string = input.targetRef.trim()
  const upperShort = trimmedTarget.toUpperCase()
  const isUuidTarget = isValidOpsUuid(trimmedTarget as unknown)
  const isShortTarget = APPEAL_SHORT_REF_RE.test(trimmedTarget)
  if (!isUuidTarget && !isShortTarget) {
    return { ok: false, status: 400, code: 'invalid_input', detail: 'invalid_appeal_ref' }
  }

  if (input.outcome !== 'UPHELD' && input.outcome !== 'OVERTURNED') {
    return { ok: false, status: 400, code: 'invalid_input', detail: 'invalid_outcome' }
  }

  const trimmedNote = input.decisionNote.trim()
  if (trimmedNote.length < 4 || trimmedNote.length > 2000) {
    return { ok: false, status: 400, code: 'invalid_input', detail: 'decision_note_length' }
  }

  const rawIdem = input.idempotencyKey?.trim() ?? ''
  const idempotencyKey = IDEMPOTENCY_KEY_RE.test(rawIdem)
    ? rawIdem
    : `appeal-${createHash('sha256').update(`${trimmedTarget}:${input.outcome}`).digest('hex').slice(0, 12)}-${randomBytes(6).toString('hex')}`

  return await input.db.asPlatform({ staffId: input.staffId, reason: trimmedNote }, async (tx) => {
    let targetRow: DbAppealRecord | undefined
    if (isUuidTarget) {
      const res = await tx.query<DbAppealRecord>(
        `SELECT e.id::text AS id,
                e.tenant_id::text AS tenant_id,
                t.legal_name AS tenant,
                t.slug AS tenant_slug,
                e.kind,
                e.policy_code,
                e.status,
                e.merchant_notice,
                e.appeal_text,
                e.decided_by::text AS decided_by,
                e.appeal_submitted_at,
                e.appeal_outcome,
                e.appeal_decided_at,
                e.appeal_decision_note
           FROM enforcement_action e
           JOIN tenant t ON t.id = e.tenant_id
          WHERE e.id = $1::uuid
            AND e.appeal_submitted_at IS NOT NULL
          FOR UPDATE OF e`,
        [trimmedTarget],
      )
      targetRow = res.rows[0]
    } else {
      const candidates = await tx.query<DbAppealRecord>(
        `SELECT e.id::text AS id,
                e.tenant_id::text AS tenant_id,
                t.legal_name AS tenant,
                t.slug AS tenant_slug,
                e.kind,
                e.policy_code,
                e.status,
                e.merchant_notice,
                e.appeal_text,
                e.decided_by::text AS decided_by,
                e.appeal_submitted_at,
                e.appeal_outcome,
                e.appeal_decided_at,
                e.appeal_decision_note
           FROM enforcement_action e
           JOIN tenant t ON t.id = e.tenant_id
          WHERE e.appeal_submitted_at IS NOT NULL
          ORDER BY e.appeal_submitted_at DESC
          LIMIT 200
          FOR UPDATE OF e`,
      )
      targetRow = candidates.rows.find((r) => toOpsAppealShortCode(r.id, 'ENF') === upperShort)
    }

    if (!targetRow) {
      return { ok: false, status: 404, code: 'not_found' }
    }
    if (targetRow.appeal_outcome !== null || targetRow.status !== 'ACTIVE') {
      return { ok: false, status: 409, code: 'conflict', detail: 'appeal_already_decided' }
    }
    if (targetRow.decided_by.toLowerCase() === input.staffId.toLowerCase()) {
      return { ok: false, status: 403, code: 'forbidden', detail: 'independent_reviewer_required' }
    }

    const updatedRes = await tx.query<{
      status: string
      appeal_outcome: OpsAppealOutcome
      appeal_decided_at: Date | string
      appeal_decision_note: string
    }>(
      `UPDATE enforcement_action
          SET appeal_reviewed_by = $1::uuid,
              appeal_outcome = $2,
              appeal_decision_note = $3
        WHERE id = $4::uuid
      RETURNING status, appeal_outcome, appeal_decided_at, appeal_decision_note`,
      [input.staffId, input.outcome, trimmedNote, targetRow.id],
    )
    const updated = updatedRes.rows[0]
    if (!updated) {
      return { ok: false, status: 409, code: 'conflict' }
    }

    const appealRef = toOpsAppealShortCode(targetRow.id, 'ENF')
    const saRes = await tx.query<{ id: string }>(
      `INSERT INTO staff_action (
         staff_id, tenant_id, action_type, target_type, target_ref, params, reason, risk_level, review_mode, idempotency_key
       ) VALUES (
         $1::uuid, $2::uuid, 'APPEAL_DECISION', 'enforcement_action', $3, $4::jsonb, $5, 'NORMAL', 'NONE', $6
       )
       RETURNING id::text AS id`,
      [input.staffId, targetRow.tenant_id, appealRef, JSON.stringify({ appealRef, outcome: input.outcome }), trimmedNote, idempotencyKey],
    )
    const actionId = saRes.rows[0]?.id ?? appealRef

    const mapped = mapAppealRow(
      {
        ...targetRow,
        status: updated.status,
        appeal_outcome: updated.appeal_outcome,
        appeal_decided_at: updated.appeal_decided_at,
        appeal_decision_note: updated.appeal_decision_note,
      },
      input.staffId,
    )

    return {
      ok: true,
      appeal: mapped,
      actionRef: toOpsAppealShortCode(actionId, 'ACT'),
    }
  })
}

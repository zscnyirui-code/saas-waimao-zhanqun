// Pause and delayed resume of automation (H6-04, I1-03, I1-08). Writes the same switch rows that
// app_automation_paused_by() reads; every command is also a staff_action, whose triggers write the audit log.
import { AppError } from '@platform/core'
import { AUTOMATION_INDUSTRY_CODES, type AutomationIndustryCode, toShortEntityRef } from '@/app/automation-control/automation-control-model'
import { findByRef, type OpsWriteContext, textField } from '@/server/ops-write'
import type { Tx } from '../../../../packages/db/src/client.ts'

/** Console industry code to the industry pack codes tenants really carry. */
const INDUSTRY_PACKS: Readonly<Record<AutomationIndustryCode, readonly string[]>> = {
  lighting: ['lighting'],
  appliances: ['appliances', 'appliance', 'small_appliance'],
  machinery: ['machinery'],
  hardware: ['hardware'],
}

export function industryCodeOf(pack: string | null): AutomationIndustryCode | null {
  return AUTOMATION_INDUSTRY_CODES.find((code) => INDUSTRY_PACKS[code].includes(pack ?? '')) ?? null
}

const tenantRef = (id: string) => toShortEntityRef(id, 'TNT')

async function tenantRows(tx: Tx) {
  return (await tx.query<{ id: string; site_status: string; industry_pack: string | null }>(`SELECT id::text, site_status, industry_pack FROM tenant`)).rows
}

function idempotencyKey(body: Readonly<Record<string, unknown>>): string {
  const key = textField(body, 'idempotencyKey', 16, 128)
  if (!/^[A-Za-z0-9_.:-]+$/.test(key)) throw new AppError('invalid_input', 'Invalid idempotencyKey')
  return key
}

/** True when this staff member already sent this command; the key cannot be reused for another one. */
async function isReplay(tx: Tx, key: string, staffId: string, actionType: string, reason: string): Promise<boolean> {
  const { rows } = await tx.query<{ same: boolean }>(
    `SELECT (staff_id = $2::uuid AND action_type = $3 AND reason = $4) AS same FROM staff_action WHERE idempotency_key = $1`,
    [key, staffId, actionType, reason],
  )
  if (rows[0] && !rows[0].same) throw new AppError('conflict', 'idempotencyKey already used')
  return rows.length > 0
}

export async function pauseAutomation({ staff, db, body }: OpsWriteContext) {
  const reason = textField(body, 'reason', 10, 2000)
  const key = idempotencyKey(body)
  const scope = body.scope
  const target = typeof body.targetIdentifier === 'string' ? body.targetIdentifier : ''
  if (scope !== 'PLATFORM' && scope !== 'INDUSTRY' && scope !== 'TENANT') throw new AppError('invalid_input', 'Unknown scope')
  const packs = scope === 'INDUSTRY' ? INDUSTRY_PACKS[target as AutomationIndustryCode] : undefined
  if (scope === 'INDUSTRY' && !packs) throw new AppError('invalid_input', 'Unknown industry')

  return db.asPlatform({ staffId: staff.staffId, reason: 'ops automation pause' }, async (tx) => {
    const tenantId = scope === 'TENANT' ? findByRef(await tenantRows(tx), target, tenantRef).id : null
    if (!(await isReplay(tx, key, staff.staffId, 'AUTOMATION_PAUSE', reason))) {
      await tx.query(
        `INSERT INTO staff_action (staff_id, tenant_id, action_type, reason, params, idempotency_key)
         VALUES ($1::uuid, $2::uuid, 'AUTOMATION_PAUSE', $3, $4::jsonb, $5)`,
        [staff.staffId, tenantId, reason, JSON.stringify({ scope, targetIdentifier: scope === 'PLATFORM' ? 'PLATFORM_ALL' : target }), key],
      )
      if (scope === 'TENANT') {
        await tx.query(
          `INSERT INTO automation_switch (tenant_id, scope, paused_by_type, paused_by, reason)
           VALUES ($1::uuid, 'ALL', 'PLATFORM', $2::uuid, $3) ON CONFLICT DO NOTHING`,
          [tenantId, staff.staffId, reason],
        )
      } else {
        for (const [scopeType, scopeKey] of scope === 'PLATFORM' ? [['ALL', '*']] : (packs ?? []).map((pack) => ['INDUSTRY', pack])) {
          await tx.query(
            `INSERT INTO platform_automation_switch (scope_type, scope_key, reason, paused_by) VALUES ($1, $2, $3, $4::uuid) ON CONFLICT DO NOTHING`,
            [scopeType, scopeKey, reason, staff.staffId],
          )
        }
      }
    }
    const { rows } = await tx.query<{ id: string }>(`SELECT id::text FROM staff_action WHERE idempotency_key = $1`, [key])
    const id = rows[0]?.id ?? ''
    return { actionRef: toShortEntityRef(id, 'PAU'), auditRef: toShortEntityRef(id, 'AUD') }
  })
}

export async function scheduleResume({ staff, db, body }: OpsWriteContext) {
  const reason = textField(body, 'reason', 4, 2000)
  const key = idempotencyKey(body)
  const scope = body.scope
  if (scope !== 'PLATFORM' && scope !== 'INDUSTRY' && scope !== 'TENANT') throw new AppError('invalid_input', 'Unknown scope')
  if (body.reviewMode !== 'DELAYED') throw new AppError('invalid_input', 'Only delayed resume is supported')
  const target = textField(body, 'targetIdentifier', 1, 64)
  const refs = Array.isArray(body.eligibleTenantRefs) ? body.eligibleTenantRefs : []
  if (refs.length === 0) throw new AppError('invalid_input', 'No tenants to resume')
  const effectiveAtMs = typeof body.effectiveAt === 'string' ? Date.parse(body.effectiveAt) : Number.NaN
  if (!Number.isFinite(effectiveAtMs)) throw new AppError('invalid_input', 'Invalid effectiveAt')

  return db.asPlatform({ staffId: staff.staffId, reason: 'ops automation resume request' }, async (tx) => {
    if (await isReplay(tx, key, staff.staffId, 'AUTOMATION_RESUME', reason)) return {}
    if (effectiveAtMs <= Date.now()) throw new AppError('invalid_input', 'effectiveAt must be in the future')
    const tenants = await tenantRows(tx)
    const chosen = refs.map((ref) => findByRef(tenants, ref, tenantRef))
    if (chosen.some((tenant) => tenant.site_status === 'FROZEN')) throw new AppError('conflict', 'A frozen tenant cannot be resumed')
    const params = JSON.stringify({ scope, targetIdentifier: target, tenantRefs: refs })
    if (params.length > 7900) throw new AppError('invalid_input', 'Too many tenants for one resume')
    await tx.query(
      `INSERT INTO staff_action (staff_id, action_type, reason, params, review_mode, effective_at, idempotency_key)
       VALUES ($1::uuid, 'AUTOMATION_RESUME', $2, $3::jsonb, 'DELAYED', $4::timestamptz, $5)`,
      [staff.staffId, reason, params, new Date(effectiveAtMs).toISOString(), key],
    )
    return {}
  })
}

async function lockResume(tx: Tx, ref: string) {
  const ids = (await tx.query<{ id: string }>(`SELECT id::text FROM staff_action WHERE action_type = 'AUTOMATION_RESUME' AND review_mode = 'DELAYED'`)).rows
  const { id } = findByRef(ids, ref, (value) => toShortEntityRef(value, 'RES'))
  const { rows } = await tx.query<{
    id: string
    staff_id: string
    status: string
    reviewed_by: string | null
    due: boolean
    tenant_refs: string[] | null
  }>(
    `SELECT id::text, staff_id::text, status, reviewed_by::text, clock_timestamp() >= effective_at AS due, params -> 'tenantRefs' AS tenant_refs
       FROM staff_action WHERE id = $1::uuid FOR UPDATE`,
    [id],
  )
  const row = rows[0]
  if (!row) throw new AppError('not_found', 'Resume not found')
  return row
}

/**
 * Lift platform pauses for the chosen tenants only. A platform-wide or industry switch is closed and everyone
 * else it covered gets a tenant-level platform pause. Pauses pressed after the request, frozen tenants,
 * feature switches and the merchants' own pauses stay as they are.
 */
export async function executeResume({ staff, db }: OpsWriteContext, ref: string) {
  return db.asPlatform({ staffId: staff.staffId, reason: 'ops automation resume execution' }, async (tx) => {
    const action = await lockResume(tx, ref)
    if (action.status !== 'PENDING_REVIEW' || !action.due) throw new AppError('conflict', 'Resume is not due or no longer pending')
    const tenants = await tenantRows(tx)
    const refs = new Set(action.tenant_refs ?? [])
    const chosen = tenants.filter((t) => refs.has(tenantRef(t.id)) && t.site_status !== 'FROZEN')
    const chosenIds = chosen.map((t) => t.id)
    const chosenPacks = chosen.flatMap((t) => (t.industry_pack ? [t.industry_pack] : []))
    await tx.query(`UPDATE staff_action SET status = 'EFFECTIVE' WHERE id = $1::uuid`, [action.id])
    if (chosen.length === 0) return {}

    const older = `paused_at <= (SELECT requested_at FROM staff_action WHERE id = $1::uuid)`
    const switches = await tx.query<{ id: string; scope_type: string; scope_key: string; reason: string }>(
      `SELECT id::text, scope_type, scope_key, reason FROM platform_automation_switch
        WHERE resumed_at IS NULL AND ${older} AND (scope_type = 'ALL' OR (scope_type = 'INDUSTRY' AND scope_key = ANY($2::text[])))
        FOR UPDATE`,
      [action.id, chosenPacks],
    )
    for (const s of switches.rows) {
      await tx.query(
        `INSERT INTO automation_switch (tenant_id, scope, paused_by_type, paused_by, reason)
         SELECT id, 'ALL', 'PLATFORM', $1::uuid, $2 FROM tenant
          WHERE NOT (id = ANY($3::uuid[])) AND ($4 = 'ALL' OR industry_pack = $5)
         ON CONFLICT DO NOTHING`,
        [staff.staffId, s.reason, chosenIds, s.scope_type, s.scope_key],
      )
      await tx.query(`UPDATE platform_automation_switch SET resumed_at = now(), resumed_by = $2::uuid WHERE id = $1::uuid`, [s.id, staff.staffId])
    }
    await tx.query(
      `UPDATE automation_switch SET resumed_at = now(), resumed_by = $2::uuid
        WHERE resumed_at IS NULL AND ${older} AND paused_by_type = 'PLATFORM' AND scope = 'ALL' AND tenant_id = ANY($3::uuid[])`,
      [action.id, staff.staffId, chosenIds],
    )
    return {}
  })
}

export async function cancelResume({ staff, db, body }: OpsWriteContext, ref: string) {
  const cancelReason = textField(body, 'cancelReason', 4, 2000)
  return db.asPlatform({ staffId: staff.staffId, reason: 'ops automation resume cancel' }, async (tx) => {
    const action = await lockResume(tx, ref)
    if (action.status !== 'PENDING_REVIEW') throw new AppError('conflict', 'Only a pending resume can be cancelled')
    await tx.query(`UPDATE staff_action SET status = 'REVOKED', revoked_by = $2::uuid, revoke_reason = $3 WHERE id = $1::uuid`, [
      action.id,
      staff.staffId,
      cancelReason,
    ])
    return {}
  })
}

export async function postReviewResume({ staff, db, body }: OpsWriteContext, ref: string) {
  const note = textField(body, 'reviewNote', 4, 2000)
  return db.asPlatform({ staffId: staff.staffId, reason: 'ops automation resume post-review' }, async (tx) => {
    const action = await lockResume(tx, ref)
    if (action.status !== 'EFFECTIVE' || action.reviewed_by) throw new AppError('conflict', 'Nothing to post-review')
    if (action.staff_id === staff.staffId) throw new AppError('forbidden', 'The initiator cannot review their own action')
    await tx.query(`UPDATE staff_action SET reviewed_by = $2::uuid, review_note = $3 WHERE id = $1::uuid`, [action.id, staff.staffId, note])
    return {}
  })
}

// Pause and delayed resume of automation (H6-04, I1-03, I1-08). Writes the same switch rows that
// app_automation_paused_by() reads; every command is also a staff_action, whose triggers write the audit log.
import { AppError } from '@platform/core'
import { AUTOMATION_INDUSTRY_CODES, type AutomationIndustryCode, toShortEntityRef } from '@/app/automation-control/automation-control-model'
import { findByRef, type OpsWriteContext, PLATFORM_PAUSE_FIRST, RESUME_ALL_HELD, textField } from '@/server/ops-write'
import type { Tx } from '../../../../packages/db/src/client.ts'

/** Console industry code to the industry pack codes tenants really carry. */
const INDUSTRY_PACKS: Readonly<Record<AutomationIndustryCode, readonly string[]>> = {
  lighting: ['lighting'],
  appliances: ['appliances', 'appliance', 'small_appliance'],
  machinery: ['machinery'],
  furniture: ['furniture'],
  textiles: ['textiles'],
  electronics: ['electronics'],
  beauty_personal_care: ['beauty_personal_care'],
  building_materials: ['building_materials'],
  auto_parts: ['auto_parts'],
  packaging: ['packaging'],
  hardware: ['hardware'],
}

export function industryCodeOf(pack: string | null): AutomationIndustryCode | null {
  return AUTOMATION_INDUSTRY_CODES.find((code) => INDUSTRY_PACKS[code].includes(pack ?? '')) ?? null
}

const tenantRef = (id: string) => toShortEntityRef(id, 'TNT')

export const AUTH_REVOKED_SQL = `(
  (
    EXISTS (SELECT 1 FROM autopilot_grant g WHERE g.tenant_id = t.id AND g.status = 'REVOKED')
    AND NOT EXISTS (SELECT 1 FROM autopilot_grant g WHERE g.tenant_id = t.id AND g.status = 'ACTIVE' AND g.valid_until > now())
  )
  OR (
    EXISTS (SELECT 1 FROM social_account sa WHERE sa.tenant_id = t.id AND sa.status = 'REVOKED')
    AND NOT EXISTS (SELECT 1 FROM social_account sa WHERE sa.tenant_id = t.id AND sa.status = 'ACTIVE')
  )
)`

export const ENFORCEMENT_ACTIVE_SQL = `EXISTS (
  SELECT 1 FROM enforcement_action e WHERE e.tenant_id = t.id AND e.status = 'ACTIVE'
)`

interface AutomationTenantRow {
  readonly id: string
  readonly site_status: string
  readonly industry_pack: string | null
  readonly enforcement_active: boolean
  readonly auth_revoked: boolean
}

export function isIneligibleForAutomationResume(tenant: {
  readonly site_status: string
  readonly enforcement_active: boolean
  readonly auth_revoked: boolean
}): boolean {
  return tenant.site_status === 'FROZEN' || tenant.enforcement_active || tenant.auth_revoked
}

async function tenantRows(tx: Tx): Promise<readonly AutomationTenantRow[]> {
  return (
    await tx.query<AutomationTenantRow>(
      `SELECT t.id::text AS id,
              t.site_status,
              t.industry_pack,
              ${ENFORCEMENT_ACTIVE_SQL} AS enforcement_active,
              ${AUTH_REVOKED_SQL} AS auth_revoked
         FROM tenant t`,
    )
  ).rows
}

function idempotencyKey(body: Readonly<Record<string, unknown>>): string {
  const key = textField(body, 'idempotencyKey', 16, 128)
  if (!/^[A-Za-z0-9_.:-]+$/.test(key)) throw new AppError('invalid_input', 'Invalid idempotencyKey')
  return key
}

/** True when this staff member already sent exactly this command; the key cannot be reused for another one. */
async function isReplay(tx: Tx, key: string, staffId: string, actionType: string, reason: string, params: string): Promise<boolean> {
  const { rows } = await tx.query<{ same: boolean }>(
    `SELECT (staff_id = $2::uuid AND action_type = $3 AND reason = $4 AND params = $5::jsonb) AS same
       FROM staff_action WHERE idempotency_key = $1`,
    [key, staffId, actionType, reason, params],
  )
  if (rows[0] && !rows[0].same) throw new AppError('conflict', 'idempotencyKey already used')
  return rows.length > 0
}

/** Pause, resume request and resume execution take turns, so none of them works from a stale picture. */
async function serialise(tx: Tx): Promise<void> {
  await tx.query(`SELECT pg_advisory_xact_lock(hashtext('ops-automation'))`)
}

/** A new pause withdraws every pending resume that names a tenant it covers (`null`: the whole platform). */
async function cancelResumesLifting(tx: Tx, covered: readonly string[] | null, staffId: string, reason: string): Promise<void> {
  const refs = covered?.map(tenantRef) ?? null
  await tx.query(
    `UPDATE staff_action SET status = 'REVOKED', revoked_by = $1::uuid, revoke_reason = $2
      WHERE action_type = 'AUTOMATION_RESUME' AND status = 'PENDING_REVIEW'
        AND ($3::text[] IS NULL OR params -> 'tenantRefs' ?| $3::text[])`,
    [staffId, `Cancelled by a newer pause: ${reason}`.slice(0, 2000), refs],
  )
}

/** Platform-wide or industry pauses still on, which a narrower resume cannot make an exception to. */
async function broaderPauseOn(tx: Tx, scope: string, packs: readonly string[]): Promise<boolean> {
  if (scope === 'PLATFORM') return false
  const { rows } = await tx.query(
    `SELECT 1 FROM platform_automation_switch
      WHERE resumed_at IS NULL AND (scope_type = 'ALL' OR ($1 = 'TENANT' AND scope_type = 'INDUSTRY' AND scope_key = ANY($2::text[])))`,
    [scope, packs],
  )
  return rows.length > 0
}

/**
 * True when the resume would switch off a platform-wide or industry pause while leaving out an eligible tenant it holds.
 * The tables cannot say "paused except these", and a tenant created later must not slip through, so such a
 * resume has to name every eligible tenant the switch holds (frozen, enforced, or revoked-grant ones cannot be named and get their own pause).
 */
async function leavesSomeoneHeld(tx: Tx, scope: string, chosen: readonly { id: string; industry_pack: string | null }[]): Promise<boolean> {
  if (scope === 'TENANT') return false
  const { rows } = await tx.query(
    `SELECT 1 FROM platform_automation_switch s
       JOIN tenant t ON s.scope_type = 'ALL' OR t.industry_pack = s.scope_key
      WHERE s.resumed_at IS NULL
        AND t.site_status <> 'FROZEN'
        AND NOT (${ENFORCEMENT_ACTIVE_SQL})
        AND NOT ${AUTH_REVOKED_SQL}
        AND NOT (t.id = ANY($1::uuid[]))
        AND (($2 = 'PLATFORM' AND s.scope_type = 'ALL') OR (s.scope_type = 'INDUSTRY' AND s.scope_key = ANY($3::text[])))
      LIMIT 1`,
    [chosen.map((t) => t.id), scope, chosen.flatMap((t) => t.industry_pack ?? [])],
  )
  return rows.length > 0
}

export async function pauseAutomation({ staff, db, body }: OpsWriteContext) {
  const reason = textField(body, 'reason', 10, 2000)
  const key = idempotencyKey(body)
  const scope = body.scope
  const target = typeof body.targetIdentifier === 'string' ? body.targetIdentifier : ''
  if (scope !== 'PLATFORM' && scope !== 'INDUSTRY' && scope !== 'TENANT') throw new AppError('invalid_input', 'Unknown scope')
  // own keys only: "constructor" is not a trade
  const packs = scope === 'INDUSTRY' && Object.hasOwn(INDUSTRY_PACKS, target) ? INDUSTRY_PACKS[target as AutomationIndustryCode] : undefined
  if (scope === 'INDUSTRY' && !packs) throw new AppError('invalid_input', 'Unknown industry')

  return db.asPlatform({ staffId: staff.staffId, reason: 'ops automation pause' }, async (tx) => {
    await serialise(tx)
    const tenants = await tenantRows(tx)
    const tenantId = scope === 'TENANT' ? findByRef(tenants, target, tenantRef).id : null
    const params = JSON.stringify({ scope, targetIdentifier: scope === 'PLATFORM' ? 'PLATFORM_ALL' : target })
    if (!(await isReplay(tx, key, staff.staffId, 'AUTOMATION_PAUSE', reason, params))) {
      const covered = tenantId ? [tenantId] : packs ? tenants.filter((t) => packs.includes(t.industry_pack ?? '')).map((t) => t.id) : null
      await cancelResumesLifting(tx, covered, staff.staffId, reason)
      await tx.query(
        `INSERT INTO staff_action (staff_id, tenant_id, action_type, reason, params, idempotency_key)
         VALUES ($1::uuid, $2::uuid, 'AUTOMATION_PAUSE', $3, $4::jsonb, $5)`,
        [staff.staffId, tenantId, reason, params, key],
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
    await serialise(tx)
    const params = JSON.stringify({ scope, targetIdentifier: target, tenantRefs: refs })
    if (await isReplay(tx, key, staff.staffId, 'AUTOMATION_RESUME', reason, params)) return {}
    if (effectiveAtMs <= Date.now()) throw new AppError('invalid_input', 'effectiveAt must be in the future')
    const tenants = await tenantRows(tx)
    const chosen = refs.map((ref) => findByRef(tenants, ref, tenantRef))
    if (chosen.some(isIneligibleForAutomationResume)) throw new AppError('conflict', 'An ineligible tenant cannot be resumed')
    // Only a resume aimed at one tenant may lift that tenant's own pause, so it must name exactly that tenant
    if (scope === 'TENANT' && (refs.length !== 1 || refs[0] !== target)) throw new AppError('invalid_input', 'Tenant resume names one tenant')
    if (
      await broaderPauseOn(
        tx,
        scope,
        chosen.flatMap((t) => t.industry_pack ?? []),
      )
    )
      throw new AppError('conflict', PLATFORM_PAUSE_FIRST)
    if (await leavesSomeoneHeld(tx, scope, chosen)) throw new AppError('conflict', RESUME_ALL_HELD)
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
    scope: string
    tenant_refs: string[] | null
  }>(
    `SELECT id::text, staff_id::text, status, reviewed_by::text, clock_timestamp() >= effective_at AS due, params ->> 'scope' AS scope, params -> 'tenantRefs' AS tenant_refs
       FROM staff_action WHERE id = $1::uuid FOR UPDATE`,
    [id],
  )
  const row = rows[0]
  if (!row) throw new AppError('not_found', 'Resume not found')
  return row
}

/**
 * Lift the pauses the request was about. A platform resume closes the platform-wide and industry switches and an
 * industry resume its industry switches; everyone they covered and who was not chosen gets a tenant-level pause.
 * A pause staff put on one tenant is lifted only by a resume of that tenant. Pauses pressed after the request,
 * frozen/enforced/revoked-grant tenants, feature switches and the merchants' own pauses stay as they are.
 */
export async function executeResume({ staff, db }: OpsWriteContext, ref: string) {
  return db.asPlatform({ staffId: staff.staffId, reason: 'ops automation resume execution' }, async (tx) => {
    await serialise(tx)
    const action = await lockResume(tx, ref)
    if (action.status !== 'PENDING_REVIEW' || !action.due) throw new AppError('conflict', 'Resume is not due or no longer pending')
    const tenants = await tenantRows(tx)
    const refs = new Set(action.tenant_refs ?? [])
    const chosen = tenants.filter((t) => refs.has(tenantRef(t.id)) && !isIneligibleForAutomationResume(t))
    const chosenIds = chosen.map((t) => t.id)
    const chosenPacks = chosen.flatMap((t) => (t.industry_pack ? [t.industry_pack] : []))
    if (await broaderPauseOn(tx, action.scope, chosenPacks)) throw new AppError('conflict', PLATFORM_PAUSE_FIRST)
    if (await leavesSomeoneHeld(tx, action.scope, chosen)) throw new AppError('conflict', RESUME_ALL_HELD)
    await tx.query(`UPDATE staff_action SET status = 'EFFECTIVE' WHERE id = $1::uuid`, [action.id])
    if (chosen.length === 0) return {}

    const older = `paused_at <= (SELECT requested_at FROM staff_action WHERE id = $1::uuid)`
    const switches = await tx.query<{ id: string; scope_type: string; scope_key: string; reason: string }>(
      `SELECT id::text, scope_type, scope_key, reason FROM platform_automation_switch
        WHERE resumed_at IS NULL AND ${older} AND $3 <> 'TENANT'
          AND (($3 = 'PLATFORM' AND scope_type = 'ALL') OR (scope_type = 'INDUSTRY' AND scope_key = ANY($2::text[])))
        FOR UPDATE`,
      [action.id, chosenPacks, action.scope],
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
        WHERE resumed_at IS NULL AND ${older} AND paused_by_type = 'PLATFORM' AND scope = 'ALL' AND tenant_id = ANY($3::uuid[])
          AND ($4 = 'TENANT' OR NOT EXISTS (
                SELECT 1 FROM staff_action p WHERE p.action_type = 'AUTOMATION_PAUSE' AND p.tenant_id = automation_switch.tenant_id
                   AND p.requested_at >= automation_switch.paused_at))`,
      [action.id, staff.staffId, chosenIds, action.scope],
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

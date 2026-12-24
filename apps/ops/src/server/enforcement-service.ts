// Report triage, enforcement actions, second-person review and closure (I2-03, I1-08). A site freeze is a pending
// staff_action until another staff member approves it with their own one-time code; only then the enforcement
// record exists and the site is frozen. Page takedown and service termination are refused: nothing in the product
// would carry them out.
import { createHash } from 'node:crypto'
import { AppError } from '@platform/core'
import { isValidEnforcementKind, isValidPolicyCode, toShortEntityRef } from '@/app/enforcement/enforcement-model'
import { findByRef, type OpsWriteContext, textField } from '@/server/ops-write'
import type { Tx } from '../../../../packages/db/src/client.ts'
import { resolveOpsAbuseReportInDb } from '../../../../packages/db-repositories/src/ops-platform-wiring.ts'
import { verifyOpsStaffTotpInDb } from '../../../../packages/db-repositories/src/ops-staff-auth-factor-repo.ts'

const tenantRef = (id: string) => toShortEntityRef(id, 'TNT')

async function tenantByRef(tx: Tx, ref: unknown) {
  const { rows } = await tx.query<{ id: string; status: string }>(`SELECT id::text, status FROM tenant`)
  return findByRef(rows, ref, tenantRef)
}

async function reportByRef(tx: Tx, ref: unknown) {
  const { rows } = await tx.query<{ id: string; tenant_id: string | null; status: string }>(`SELECT id::text, tenant_id::text, status FROM abuse_report`)
  return findByRef(rows, ref, (id) => toShortEntityRef(id, 'QUE'))
}

export async function triageReport({ staff, db, body }: OpsWriteContext) {
  const { report, tenantId } = await db.asPlatform({ staffId: staff.staffId, reason: 'ops report triage' }, async (tx) => ({
    report: await reportByRef(tx, body.queueShortRef),
    tenantId: (await tenantByRef(tx, body.tenantShortRef)).id,
  }))
  if (report.tenant_id && report.tenant_id !== tenantId) throw new AppError('conflict', 'Report is bound to another tenant')
  if (report.status === 'IN_REVIEW' && report.tenant_id === tenantId) return {}
  await resolveOpsAbuseReportInDb(db, {
    staffId: staff.staffId,
    reportId: report.id,
    nextStatus: 'IN_REVIEW',
    assignTenantId: tenantId,
    reason: 'Report triaged to tenant in the operations console',
  })
  return {}
}

interface EnforcementParams {
  readonly enforcement: true
  readonly kind: string
  readonly policyCode: string
  readonly merchantNotice: string
  readonly abuseReportId: string | null
}

async function insertEnforcement(tx: Tx, staffActionId: string, tenantId: string, decidedBy: string, params: EnforcementParams) {
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO enforcement_action (tenant_id, kind, policy_code, abuse_report_id, staff_action_id, merchant_notice, decided_by)
     VALUES ($1::uuid, $2, $3, $4::uuid, $5::uuid, $6, $7::uuid) RETURNING id::text`,
    [tenantId, params.kind, params.policyCode, params.abuseReportId, staffActionId, params.merchantNotice, decidedBy],
  )
  return rows[0]?.id ?? ''
}

export async function submitEnforcement({ staff, db, body }: OpsWriteContext) {
  const kind = typeof body.kind === 'string' ? body.kind : ''
  const policyCode = typeof body.policyCode === 'string' ? body.policyCode : ''
  if (!isValidEnforcementKind(kind)) throw new AppError('invalid_input', 'Unknown action kind')
  if (!isValidPolicyCode(policyCode)) throw new AppError('invalid_input', 'A policy code is required')
  const merchantNotice = textField(body, 'merchantNotice', 10, 5000)
  const reason = textField(body, 'internalReason', 4, 2000)
  if (kind === 'PAGE_TAKEDOWN') {
    textField(body, 'targetPagePath', 1, 500)
    throw new AppError('precondition_failed', 'Page takedown is not available yet')
  }
  if (kind === 'SERVICE_TERMINATION') throw new AppError('precondition_failed', 'Service termination is not available yet')
  if (kind === 'SITE_FREEZE' && body.reviewMode === 'DELAYED') throw new AppError('precondition_failed', 'Delayed freeze is not available yet')
  // The same submission (client refs included) is one command
  const key = `enf-${createHash('sha256')
    .update(
      JSON.stringify([
        staff.staffId,
        body.enforcementShortRef,
        body.auditRef,
        body.tenantShortRef,
        body.linkedQueueShortRef,
        kind,
        policyCode,
        merchantNotice,
        reason,
      ]),
    )
    .digest('hex')
    .slice(0, 40)}`

  return db.asPlatform({ staffId: staff.staffId, reason: 'ops enforcement action' }, async (tx) => {
    const seen = await tx.query<{ id: string }>(`SELECT id::text FROM staff_action WHERE idempotency_key = $1`, [key])
    let id = seen.rows[0]?.id
    if (!id) {
      const tenant = await tenantByRef(tx, body.tenantShortRef)
      if (tenant.status === 'CLOSED') throw new AppError('conflict', 'Closed tenant cannot be modified')
      const report = body.linkedQueueShortRef ? await reportByRef(tx, body.linkedQueueShortRef) : null
      if (report?.tenant_id && report.tenant_id !== tenant.id) throw new AppError('conflict', 'Report belongs to another tenant')
      if (report && (report.status === 'ACTIONED' || report.status === 'DISMISSED')) throw new AppError('conflict', 'Report is already closed')
      if (report && !report.tenant_id) await tx.query(`UPDATE abuse_report SET tenant_id = $2::uuid WHERE id = $1::uuid`, [report.id, tenant.id])
      const params: EnforcementParams = { enforcement: true, kind, policyCode, merchantNotice, abuseReportId: report?.id ?? null }
      const inserted = await tx.query<{ id: string }>(
        `INSERT INTO staff_action (staff_id, tenant_id, action_type, target_type, target_ref, reason, params, risk_level, review_mode, idempotency_key)
         VALUES ($1::uuid, $2::uuid, $3, 'tenant', $2::text, $4, $5::jsonb, $6, $7, $8) RETURNING id::text`,
        [
          staff.staffId,
          tenant.id,
          kind === 'WARNING' ? 'ENFORCEMENT_WARNING' : kind,
          reason,
          JSON.stringify(params),
          kind === 'WARNING' ? 'NORMAL' : 'HIGH',
          kind === 'WARNING' ? 'NONE' : 'SECOND_PERSON',
          key,
        ],
      )
      id = inserted.rows[0]?.id ?? ''
      if (kind === 'WARNING') await insertEnforcement(tx, id, tenant.id, staff.staffId, params)
    }
    const action = await tx.query<{ id: string }>(`SELECT id::text FROM enforcement_action WHERE staff_action_id = $1::uuid`, [id])
    const actionId = action.rows[0]?.id
    return {
      enforcementShortRef: actionId ? toShortEntityRef(actionId, 'ENF') : null,
      auditRef: toShortEntityRef(actionId ?? id, 'AUD'),
      reviewId: actionId ? null : toShortEntityRef(id, 'REV'),
    }
  })
}

async function lockPendingReview(tx: Tx, reviewId: unknown) {
  const ids = await tx.query<{ id: string }>(
    `SELECT id::text FROM staff_action WHERE status = 'PENDING_REVIEW' AND review_mode = 'SECOND_PERSON' AND params ->> 'enforcement' = 'true'`,
  )
  const { id } = findByRef(ids.rows, reviewId, (value) => toShortEntityRef(value, 'REV'))
  const { rows } = await tx.query<{ id: string; staff_id: string; tenant_id: string; status: string; params: EnforcementParams }>(
    `SELECT id::text, staff_id::text, tenant_id::text, status, params FROM staff_action WHERE id = $1::uuid FOR UPDATE`,
    [id],
  )
  const row = rows[0]
  if (row?.status !== 'PENDING_REVIEW') throw new AppError('conflict', 'Request is no longer pending')
  return row
}

export async function approveEnforcement({ staff, db, body }: OpsWriteContext) {
  const code = typeof body.totpCode === 'string' ? body.totpCode.trim() : ''
  if (!/^\d{6}$/.test(code)) throw new AppError('invalid_input', 'A 6 digit code is required')
  const note = textField(body, 'reviewReason', 4, 2000)
  const platform = { staffId: staff.staffId, reason: 'ops enforcement review' }
  const pending = await db.asPlatform(platform, (tx) => lockPendingReview(tx, body.reviewId))
  if (pending.staff_id === staff.staffId) throw new AppError('forbidden', 'The submitter cannot approve their own action')
  const totp = await verifyOpsStaffTotpInDb(db, { staffId: staff.staffId, code })
  if (!totp.verified) throw new AppError('forbidden', 'One-time code rejected')

  return db.asPlatform({ ...platform, tenantId: pending.tenant_id, staffActionId: pending.id }, async (tx) => {
    const action = await lockPendingReview(tx, body.reviewId)
    const tenant = await tx.query<{ status: string }>(`SELECT status FROM tenant WHERE id = $1::uuid FOR UPDATE`, [action.tenant_id])
    if (tenant.rows[0]?.status === 'CLOSED') throw new AppError('conflict', 'Closed tenant cannot be modified')
    await tx.query(`UPDATE staff_action SET status = 'EFFECTIVE', reviewed_by = $2::uuid, review_note = $3 WHERE id = $1::uuid`, [
      action.id,
      staff.staffId,
      note,
    ])
    await tx.query(`SELECT set_config('app.staff_action_id', $1, true)`, [action.id])
    await tx.query(`UPDATE tenant SET site_status = 'FROZEN' WHERE id = $1::uuid`, [action.tenant_id])
    const actionId = await insertEnforcement(tx, action.id, action.tenant_id, action.staff_id, action.params)
    return { enforcementShortRef: toShortEntityRef(actionId, 'ENF'), auditRef: toShortEntityRef(actionId, 'AUD') }
  })
}

export async function revokeEnforcement({ staff, db, body }: OpsWriteContext) {
  const revokeReason = textField(body, 'revokeReason', 4, 2000)
  return db.asPlatform({ staffId: staff.staffId, reason: 'ops enforcement revoke' }, async (tx) => {
    const action = await lockPendingReview(tx, body.reviewId)
    await tx.query(`UPDATE staff_action SET status = 'REVOKED', revoked_by = $2::uuid, revoke_reason = $3 WHERE id = $1::uuid`, [
      action.id,
      staff.staffId,
      revokeReason,
    ])
    return {}
  })
}

export async function closeReport({ staff, db, body }: OpsWriteContext) {
  const note = textField(body, 'resolutionNote', 4, 2000)
  const reportId = await db.asPlatform({ staffId: staff.staffId, reason: 'ops report closure' }, async (tx) => {
    const report = await reportByRef(tx, body.queueShortRef)
    const tenant = await tenantByRef(tx, body.tenantShortRef)
    const actions = await tx.query<{ id: string; tenant_id: string; status: string }>(`SELECT id::text, tenant_id::text, status FROM enforcement_action`)
    const action = findByRef(actions.rows, body.enforcementShortRef, (id) => toShortEntityRef(id, 'ENF'))
    if (report.tenant_id !== tenant.id || action.tenant_id !== tenant.id) throw new AppError('conflict', 'Report and action belong to different tenants')
    if (action.status !== 'ACTIVE') throw new AppError('conflict', 'The enforcement action is not active')
    if (report.status === 'ACTIONED' || report.status === 'DISMISSED') throw new AppError('conflict', 'Report is already closed')
    return report.id
  })
  await resolveOpsAbuseReportInDb(db, { staffId: staff.staffId, reportId, nextStatus: 'ACTIONED', resolutionNote: note, reason: note })
  return { closureRef: toShortEntityRef(reportId, 'CLS'), auditRef: toShortEntityRef(reportId, 'AUD') }
}

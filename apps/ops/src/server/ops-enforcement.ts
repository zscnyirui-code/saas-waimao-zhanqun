// /enforcement 专页：真实举报、处置记录与待复核操作。警告即时生效；冻结站点要另一位员工复核后生效；生效中的处置可解除。

import { AppError, type StaffRole } from '@platform/core'
import type { getOpsDb } from '@/server/db'
import { type OpsPausedSender, readPausedSendersInTx } from '@/server/ops-mail-sending'
import { notifyMerchantMembers } from '@/server/ops-notify'
import { isValidOpsUuid, verifyOpsPlatformStaffInDb } from '../../../../packages/db-repositories/src/ops-platform-wiring.ts'

type OpsDb = Awaited<ReturnType<typeof getOpsDb>>
type OpsTx = Parameters<Parameters<OpsDb['asPlatform']>[1]>[0]

export const ENFORCEMENT_WRITE_ROLES: readonly StaffRole[] = ['PLATFORM_ADMIN', 'OPERATIONS']
export const ENFORCEMENT_REVIEW_ROLES: readonly StaffRole[] = ['PLATFORM_ADMIN', 'OPERATIONS', 'REVIEWER']

const POLICY_CODES = ['COUNTERFEIT', 'PROHIBITED_GOODS', 'EXPORT_CONTROLLED', 'FRAUD', 'COPYRIGHT', 'TRADEMARK', 'IMPERSONATION', 'OTHER']

export interface OpsEnforcementView {
  readonly pausedSenders: readonly OpsPausedSender[]
  readonly tenants: readonly { readonly id: string; readonly name: string; readonly siteStatus: string }[]
  readonly reports: readonly {
    readonly id: string
    readonly tenantId: string | null
    readonly category: string
    readonly targetUrl: string
    readonly description: string
    readonly status: string
    readonly receivedAt: string
  }[]
  readonly pending: readonly {
    readonly staffActionId: string
    readonly tenantName: string
    readonly policyCode: string
    readonly merchantNotice: string
    readonly reason: string
    readonly requestedBy: string
    readonly requestedByName: string
    readonly requestedAt: string
  }[]
  readonly actions: readonly {
    readonly id: string
    readonly tenantName: string
    readonly kind: string
    readonly policyCode: string
    readonly merchantNotice: string
    readonly status: string
    readonly decidedByName: string
    readonly decidedAt: string
    readonly liftReason: string | null
    readonly reportId: string | null
  }[]
}

const TENANT_NAME = `coalesce(nullif(t.display_name_zh, ''), t.legal_name)`
const iso = (value: unknown) => new Date(value as string | Date).toISOString()

export async function readOpsEnforcementFromDb(
  db: OpsDb,
  input: { readonly staffId: string; readonly email: string },
): Promise<{ readonly staffRole: StaffRole; readonly view: OpsEnforcementView }> {
  const reason = '运营台读取内容举报与站点处置台账'
  const staff = await verifyOpsPlatformStaffInDb(db, { ...input, reason })
  const view = await db.asPlatform({ staffId: staff.staffId, reason }, async (tx) => {
    const tenants = await tx.query<Record<string, unknown>>(
      `SELECT t.id, ${TENANT_NAME} AS name, t.site_status FROM tenant t WHERE t.status <> 'CLOSED' ORDER BY name LIMIT 200`,
    )
    const reports = await tx.query<Record<string, unknown>>(
      `SELECT id, tenant_id, category, target_url, description, status, received_at
         FROM abuse_report WHERE status IN ('NEW', 'IN_REVIEW') ORDER BY received_at LIMIT 100`,
    )
    const pending = await tx.query<Record<string, unknown>>(
      `SELECT s.id, ${TENANT_NAME} AS tenant_name, s.params, s.reason, s.staff_id, u.display_name, s.requested_at
         FROM staff_action s JOIN tenant t ON t.id = s.tenant_id JOIN user_account u ON u.id = s.staff_id
        WHERE s.action_type = 'SITE_FREEZE' AND s.status = 'PENDING_REVIEW' AND s.params ? 'merchantNotice'
        ORDER BY s.requested_at`,
    )
    const actions = await tx.query<Record<string, unknown>>(
      `SELECT e.id, ${TENANT_NAME} AS tenant_name, e.kind, e.policy_code, e.merchant_notice, e.status, u.display_name,
              e.decided_at, e.lift_reason, e.abuse_report_id
         FROM enforcement_action e JOIN tenant t ON t.id = e.tenant_id JOIN user_account u ON u.id = e.decided_by
        ORDER BY e.decided_at DESC LIMIT 100`,
    )
    return {
      pausedSenders: await readPausedSendersInTx(tx),
      tenants: tenants.rows.map((r) => ({ id: String(r.id), name: String(r.name), siteStatus: String(r.site_status) })),
      reports: reports.rows.map((r) => ({
        id: String(r.id),
        tenantId: (r.tenant_id as string | null) ?? null,
        category: String(r.category),
        targetUrl: String(r.target_url),
        description: String(r.description),
        status: String(r.status),
        receivedAt: iso(r.received_at),
      })),
      pending: pending.rows.map((r) => {
        const params = r.params as { policyCode: string; merchantNotice: string }
        return {
          staffActionId: String(r.id),
          tenantName: String(r.tenant_name),
          policyCode: params.policyCode,
          merchantNotice: params.merchantNotice,
          reason: String(r.reason),
          requestedBy: String(r.staff_id),
          requestedByName: String(r.display_name),
          requestedAt: iso(r.requested_at),
        }
      }),
      actions: actions.rows.map((r) => ({
        id: String(r.id),
        tenantName: String(r.tenant_name),
        kind: String(r.kind),
        policyCode: String(r.policy_code),
        merchantNotice: String(r.merchant_notice),
        status: String(r.status),
        decidedByName: String(r.display_name),
        decidedAt: iso(r.decided_at),
        liftReason: (r.lift_reason as string | null) ?? null,
        reportId: (r.abuse_report_id as string | null) ?? null,
      })),
    }
  })
  return { staffRole: staff.staffRole, view }
}

function text(value: unknown, min: number, max: number): string {
  const trimmed = typeof value === 'string' ? value.trim() : ''
  if (trimmed.length < min || trimmed.length > max) throw new AppError('invalid_input', 'Invalid text field')
  return trimmed
}

function uuid(value: unknown): string {
  if (typeof value !== 'string' || !isValidOpsUuid(value)) throw new AppError('invalid_input', 'Invalid id')
  return value.toLowerCase()
}

// 商户所有者与管理员收到站内消息，才能看到处置并申诉
function notifyIssued(tx: OpsTx, tenantId: string, actionId: string) {
  return notifyMerchantMembers(tx, {
    tenantIds: [tenantId],
    roles: ['OWNER', 'ADMIN'],
    eventType: 'enforcement.issued',
    payload: { enforcementId: actionId },
    dedupeKey: `enforcement.issued:${actionId}`,
  })
}

async function audit(tx: OpsTx, tenantId: string, staffId: string, action: string, targetId: string, reason: string) {
  await tx.query(
    `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, access_reason)
     VALUES ($1::uuid, 'STAFF', $2::uuid, $3, 'enforcement', $4::uuid, $5)`,
    [tenantId, staffId, action, targetId, reason],
  )
}

async function lockPendingFreeze(tx: OpsTx, staffActionId: string) {
  const found = await tx.query<{ tenant_id: string; staff_id: string; status: string; params: Record<string, string | null> }>(
    `SELECT tenant_id, staff_id, status, params FROM staff_action WHERE id = $1::uuid AND action_type = 'SITE_FREEZE' FOR UPDATE`,
    [staffActionId],
  )
  const pending = found.rows[0]
  if (!pending?.params.merchantNotice) throw new AppError('not_found', 'Pending freeze not found')
  if (pending.status !== 'PENDING_REVIEW') throw new AppError('conflict', 'Already decided')
  return pending
}

/** Second-person approval of a freeze requested on the enforcement page; the tenant page approves through this too. */
export async function approveFreezeInTx(tx: OpsTx, approval: { staffActionId: string; staffId: string; reason: string }): Promise<void> {
  const { staffActionId, staffId: actor, reason } = approval
  const pending = await lockPendingFreeze(tx, staffActionId)
  if (pending.staff_id === actor) throw new AppError('forbidden', 'A second staff member must approve')
  await tx.query(`UPDATE staff_action SET status = 'EFFECTIVE', reviewed_by = $2::uuid, review_note = $3 WHERE id = $1::uuid`, [staffActionId, actor, reason])
  await tx.query(`SELECT set_config('app.staff_action_id', $1, true)`, [staffActionId])
  await tx.query(`UPDATE tenant SET site_status = 'FROZEN' WHERE id = $1::uuid`, [pending.tenant_id])
  const action = await tx.query<{ id: string }>(
    `INSERT INTO enforcement_action (tenant_id, kind, policy_code, abuse_report_id, staff_action_id, merchant_notice, decided_by)
     VALUES ($1::uuid, 'SITE_FREEZE', $2, $3::uuid, $4::uuid, $5, $6::uuid) RETURNING id`,
    [pending.tenant_id, pending.params.policyCode, pending.params.reportId, staffActionId, pending.params.merchantNotice, pending.staff_id],
  )
  await audit(tx, pending.tenant_id, actor, 'enforcement.site_frozen', action.rows[0]?.id as string, reason)
  await notifyIssued(tx, pending.tenant_id, action.rows[0]?.id as string)
}

export async function mutateOpsEnforcementInDb(db: OpsDb, staffId: string, body: Readonly<Record<string, unknown>>): Promise<void> {
  const reason = text(body.reason, 4, 2000)
  const operation = body.operation
  if (operation !== 'warn' && operation !== 'request_freeze' && operation !== 'approve' && operation !== 'reject' && operation !== 'lift') {
    throw new AppError('invalid_input', 'Unsupported enforcement operation')
  }
  const staff = await verifyOpsPlatformStaffInDb(db, {
    staffId,
    reason,
    allowedRoles: operation === 'approve' || operation === 'reject' ? ENFORCEMENT_REVIEW_ROLES : ENFORCEMENT_WRITE_ROLES,
  })
  const actor = staff.staffId

  if (operation === 'warn' || operation === 'request_freeze') {
    const tenantId = uuid(body.tenantId)
    const reportId = body.reportId ? uuid(body.reportId) : null
    const policyCode = String(body.policyCode)
    if (!POLICY_CODES.includes(policyCode)) throw new AppError('invalid_input', 'Invalid policy code')
    const merchantNotice = text(body.merchantNotice, 10, 5000)
    const key = text(body.idempotencyKey, 16, 128)
    await db.asPlatform({ staffId: actor, reason, tenantId }, async (tx) => {
      const tenant = await tx.query<{ site_status: string; status: string }>('SELECT site_status, status FROM tenant WHERE id = $1::uuid FOR UPDATE', [
        tenantId,
      ])
      const current = tenant.rows[0]
      if (!current) throw new AppError('not_found', 'Tenant not found')
      if (current.status === 'CLOSED') throw new AppError('conflict', 'Tenant is closed')
      if (reportId) {
        const report = await tx.query('SELECT 1 FROM abuse_report WHERE id = $1::uuid AND tenant_id = $2::uuid', [reportId, tenantId])
        if (report.rows.length === 0) throw new AppError('conflict', 'Report is not bound to this merchant')
      }
      const freeze = operation === 'request_freeze'
      if (freeze && current.site_status === 'FROZEN') throw new AppError('conflict', 'Site is already frozen')
      const inserted = await tx.query<{ id: string }>(
        `INSERT INTO staff_action (staff_id, tenant_id, action_type, target_type, target_ref, params, reason, risk_level, review_mode, idempotency_key)
         VALUES ($1::uuid, $2::uuid, $3, 'tenant', $2::text, $4::jsonb, $5, $6, $7, $8)
         ON CONFLICT (idempotency_key) DO NOTHING
         RETURNING id`,
        [
          actor,
          tenantId,
          freeze ? 'SITE_FREEZE' : 'ENFORCEMENT_WARNING',
          JSON.stringify({ policyCode, merchantNotice, reportId }),
          reason,
          freeze ? 'HIGH' : 'NORMAL',
          freeze ? 'SECOND_PERSON' : 'NONE',
          key,
        ],
      )
      const staffActionId = inserted.rows[0]?.id
      // 同一幂等键重复提交：第一次已经落库
      if (!staffActionId) return
      if (freeze) return audit(tx, tenantId, actor, 'enforcement.freeze_requested', staffActionId, reason)
      const action = await tx.query<{ id: string }>(
        `INSERT INTO enforcement_action (tenant_id, kind, policy_code, abuse_report_id, staff_action_id, merchant_notice, decided_by)
         VALUES ($1::uuid, 'WARNING', $2, $3::uuid, $4::uuid, $5, $6::uuid) RETURNING id`,
        [tenantId, policyCode, reportId, staffActionId, merchantNotice, actor],
      )
      await audit(tx, tenantId, actor, 'enforcement.warning_issued', action.rows[0]?.id as string, reason)
      await notifyIssued(tx, tenantId, action.rows[0]?.id as string)
    })
    return
  }

  if (operation === 'approve' || operation === 'reject') {
    const staffActionId = uuid(body.staffActionId)
    await db.asPlatform({ staffId: actor, reason, staffActionId }, async (tx) => {
      if (operation === 'approve') return approveFreezeInTx(tx, { staffActionId, staffId: actor, reason })
      const pending = await lockPendingFreeze(tx, staffActionId)
      await tx.query(`UPDATE staff_action SET status = 'REVOKED', revoked_by = $2::uuid, revoke_reason = $3 WHERE id = $1::uuid`, [
        staffActionId,
        actor,
        reason,
      ])
      await audit(tx, pending.tenant_id, actor, 'enforcement.freeze_rejected', staffActionId, reason)
    })
    return
  }

  const actionId = uuid(body.actionId)
  const key = text(body.idempotencyKey, 16, 128)
  await db.asPlatform({ staffId: actor, reason }, async (tx) => {
    const found = await tx.query<{ tenant_id: string; kind: string; status: string }>(
      'SELECT tenant_id, kind, status FROM enforcement_action WHERE id = $1::uuid FOR UPDATE',
      [actionId],
    )
    const action = found.rows[0]
    if (!action) throw new AppError('not_found', 'Enforcement action not found')
    if (action.status !== 'ACTIVE') throw new AppError('conflict', 'Already lifted')
    await tx.query(`UPDATE enforcement_action SET status = 'LIFTED', lift_reason = $2 WHERE id = $1::uuid`, [actionId, reason])
    // 最后一条冻结处置解除时恢复站点
    const stillFrozen = await tx.query(`SELECT 1 FROM enforcement_action WHERE tenant_id = $1::uuid AND kind = 'SITE_FREEZE' AND status = 'ACTIVE'`, [
      action.tenant_id,
    ])
    if (action.kind === 'SITE_FREEZE' && stillFrozen.rows.length === 0) {
      await tx.query(
        `INSERT INTO staff_action (staff_id, tenant_id, action_type, target_type, target_ref, reason, risk_level, review_mode, idempotency_key)
         VALUES ($1::uuid, $2::uuid, 'TENANT_UNFREEZE', 'tenant', $2::text, $3, 'NORMAL', 'NONE', $4)`,
        [actor, action.tenant_id, reason, key],
      )
      await tx.query(
        `UPDATE tenant SET site_status = i2_demanded_site_status(id)
          WHERE id = $1::uuid AND site_status = 'FROZEN'`,
        [action.tenant_id],
      )
    }
    await audit(tx, action.tenant_id, actor, 'enforcement.lifted', actionId, reason)
  })
}

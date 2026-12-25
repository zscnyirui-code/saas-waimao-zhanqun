// 运营台 /appeals：商户对处置的申诉记录（enforcement_action），另一位员工裁决一次；结论通知商户并写审计日志。
import { AppError } from '@platform/core'
import type { getOpsDb } from '@/server/db'
import { requireOpsApiStaff } from '@/server/ops-api-http'
import { ENFORCEMENT_REVIEW_ROLES } from '@/server/ops-enforcement'
import { notifyMerchantMembers } from '@/server/ops-notify'
import { isValidOpsUuid, verifyOpsPlatformStaffInDb } from '../../../../packages/db-repositories/src/ops-platform-wiring.ts'

export interface OpsAppealRow {
  readonly id: string
  readonly tenant: string
  readonly submittedAtIso: string
  readonly outcome: 'UPHELD' | 'OVERTURNED' | null
  readonly kind: string
  readonly merchantNotice: string
  readonly appealText: string
  readonly decisionNote: string | null
  /** 这位员工现在能否裁决：有复核角色、不是原处置人、还没有结论 */
  readonly canDecide: boolean
}

/** 读不到返回 null，页面如实显示读取失败 */
export async function loadOpsAppeals(): Promise<readonly OpsAppealRow[] | null> {
  try {
    const auth = await requireOpsApiStaff('运营台读取申诉记录')
    if (auth instanceof Response) return null
    return await auth.db.asPlatform({ staffId: auth.staff.staffId, reason: '运营台读取申诉记录' }, async (tx) => {
      const res = await tx.query<{
        id: string
        tenant: string
        appeal_submitted_at: Date
        appeal_outcome: 'UPHELD' | 'OVERTURNED' | null
        kind: string
        merchant_notice: string
        appeal_text: string
        appeal_decision_note: string | null
        status: string
        decided_by: string
      }>(
        `SELECT e.id::text AS id, t.legal_name AS tenant, e.appeal_submitted_at, e.appeal_outcome, e.kind, e.merchant_notice,
                e.appeal_text, e.appeal_decision_note, e.status, e.decided_by::text AS decided_by
           FROM enforcement_action e JOIN tenant t ON t.id = e.tenant_id
          WHERE e.appeal_submitted_at IS NOT NULL
          ORDER BY e.appeal_submitted_at DESC LIMIT 100`,
      )
      const reviewer = ENFORCEMENT_REVIEW_ROLES.includes(auth.staff.staffRole)
      return res.rows.map((r) => ({
        id: r.id,
        tenant: r.tenant,
        submittedAtIso: new Date(r.appeal_submitted_at).toISOString(),
        outcome: r.appeal_outcome,
        kind: r.kind,
        merchantNotice: r.merchant_notice,
        appealText: r.appeal_text,
        decisionNote: r.appeal_decision_note,
        canDecide: reviewer && r.appeal_outcome === null && r.status === 'ACTIVE' && r.decided_by !== auth.staff.staffId.toLowerCase(),
      }))
    })
  } catch {
    return null
  }
}

type OpsDb = Awaited<ReturnType<typeof getOpsDb>>

export async function decideOpsAppeal(db: OpsDb, staffId: string, body: Readonly<Record<string, unknown>>): Promise<void> {
  const actionId = typeof body.actionId === 'string' ? body.actionId.toLowerCase() : ''
  const outcome = body.outcome
  const note = typeof body.note === 'string' ? body.note.trim() : ''
  if (!isValidOpsUuid(actionId) || (outcome !== 'UPHELD' && outcome !== 'OVERTURNED') || note.length < 4 || note.length > 2000) {
    throw new AppError('invalid_input', 'Invalid appeal decision')
  }
  const staff = await verifyOpsPlatformStaffInDb(db, { staffId, reason: note, allowedRoles: ENFORCEMENT_REVIEW_ROLES })

  await db.asPlatform({ staffId: staff.staffId, reason: note }, async (tx) => {
    const found = await tx.query<{ tenant_id: string; kind: string; status: string; decided_by: string; open: boolean }>(
      `SELECT tenant_id, kind, status, decided_by::text AS decided_by, (appeal_submitted_at IS NOT NULL AND appeal_outcome IS NULL) AS open
         FROM enforcement_action WHERE id = $1::uuid FOR UPDATE`,
      [actionId],
    )
    const action = found.rows[0]
    if (!action) throw new AppError('not_found', 'Appeal not found')
    if (!action.open || action.status !== 'ACTIVE') throw new AppError('conflict', 'Appeal already closed')
    if (action.decided_by === staff.staffId.toLowerCase()) throw new AppError('forbidden', 'Another staff member must review')
    await tx.query(
      `INSERT INTO staff_action (staff_id, tenant_id, action_type, target_type, target_ref, params, reason, risk_level, review_mode, idempotency_key)
       VALUES ($1::uuid, $2::uuid, 'APPEAL_DECISION', 'enforcement', $3, $4::jsonb, $5, 'NORMAL', 'NONE', $6)`,
      [staff.staffId, action.tenant_id, actionId, JSON.stringify({ outcome }), note, `appeal-decision:${actionId}`],
    )
    await tx.query(`UPDATE enforcement_action SET appeal_outcome = $2, appeal_reviewed_by = $3::uuid, appeal_decision_note = $4 WHERE id = $1::uuid`, [
      actionId,
      outcome,
      staff.staffId,
      note,
    ])
    // 撤销的是最后一条冻结处置时恢复站点
    if (outcome === 'OVERTURNED' && action.kind === 'SITE_FREEZE') {
      await tx.query(
        `UPDATE tenant SET site_status = CASE trust_level WHEN 'T0' THEN 'SUBDOMAIN_ONLY' ELSE 'NORMAL' END
          WHERE id = $1::uuid AND site_status = 'FROZEN'
            AND NOT EXISTS (SELECT 1 FROM enforcement_action WHERE tenant_id = $1::uuid AND kind = 'SITE_FREEZE' AND status = 'ACTIVE')`,
        [action.tenant_id],
      )
    }
    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, access_reason)
       VALUES ($1::uuid, 'STAFF', $2::uuid, $3, 'enforcement', $4::uuid, $5)`,
      [action.tenant_id, staff.staffId, outcome === 'UPHELD' ? 'enforcement.appeal_upheld' : 'enforcement.appeal_overturned', actionId, note],
    )
    await notifyMerchantMembers(tx, {
      tenantIds: [action.tenant_id],
      roles: ['OWNER', 'ADMIN'],
      eventType: 'appeal.decided',
      payload: { enforcementId: actionId, outcome },
      dedupeKey: `appeal.decided:${actionId}`,
    })
  })
}

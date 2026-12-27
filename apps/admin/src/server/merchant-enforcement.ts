// I2-06 商户侧：查看本工作区的处置记录，所有者或管理员对生效中的处置申诉一次（复核在运营台 /appeals）。
import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import type { AdminSession } from './session'

export interface MerchantEnforcementView {
  readonly canAppeal: boolean
  readonly actions: readonly {
    readonly id: string
    readonly kind: string
    readonly merchantNotice: string
    readonly status: string
    readonly decidedAt: string
    readonly appealText: string | null
    readonly outcome: 'UPHELD' | 'OVERTURNED' | null
    readonly decisionNote: string | null
  }[]
}

const APPEAL_ROLES = ['OWNER', 'ADMIN']

export function loadMerchantEnforcement(db: Db, session: AdminSession): Promise<MerchantEnforcementView> {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const member = await tx.query<{ role: string }>('SELECT role FROM membership WHERE tenant_id = $1::uuid AND user_id = $2::uuid', [
      session.tenantId,
      session.userId,
    ])
    const { rows } = await tx.query<{
      id: string
      kind: string
      merchant_notice: string
      status: string
      decided_at: Date
      appeal_text: string | null
      appeal_outcome: 'UPHELD' | 'OVERTURNED' | null
      appeal_decision_note: string | null
    }>(
      `SELECT id::text AS id, kind, merchant_notice, status, decided_at, appeal_text, appeal_outcome, appeal_decision_note
         FROM enforcement_action WHERE tenant_id = $1::uuid ORDER BY decided_at DESC LIMIT 100`,
      [session.tenantId],
    )
    const canAppeal = APPEAL_ROLES.includes(member.rows[0]?.role ?? '')
    return {
      canAppeal,
      // Only the owner and admins are told about platform actions
      actions: (canAppeal ? rows : []).map((r) => ({
        id: r.id,
        kind: r.kind,
        merchantNotice: r.merchant_notice,
        status: r.status,
        decidedAt: new Date(r.decided_at).toISOString(),
        appealText: r.appeal_text,
        outcome: r.appeal_outcome,
        decisionNote: r.appeal_decision_note,
      })),
    }
  })
}

export function submitEnforcementAppeal(db: Db, session: AdminSession, appeal: { actionId: string; text: string }) {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const member = await tx.query<{ role: string }>('SELECT role FROM membership WHERE tenant_id = $1::uuid AND user_id = $2::uuid', [
      session.tenantId,
      session.userId,
    ])
    if (!APPEAL_ROLES.includes(member.rows[0]?.role ?? '')) throw new AppError('forbidden', '只有所有者和管理员能申诉')
    const updated = await tx.query(
      `UPDATE enforcement_action SET appeal_text = $3, appeal_submitted_by = $4::uuid
        WHERE tenant_id = $1::uuid AND id = $2::uuid AND status = 'ACTIVE' AND appeal_submitted_at IS NULL
        RETURNING id`,
      [session.tenantId, appeal.actionId, appeal.text, session.userId],
    )
    if (updated.rows.length === 0) throw new AppError('conflict', '这条处置现在不能申诉')
    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
       VALUES ($1::uuid, 'USER', $2::uuid, 'enforcement.appeal', 'enforcement', $3::uuid, '{}'::jsonb)`,
      [session.tenantId, session.userId, appeal.actionId],
    )
    return { ok: true }
  })
}

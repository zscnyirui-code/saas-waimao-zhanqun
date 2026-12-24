// A4-12：所有者对“未通过”申诉一次。案件回到审核中（次数与状态规则由 0130 的触发器把关）；
// 理由与证据说明记成一张企业验证工单，平台同事在工单队列里看得到。
import { randomUUID } from 'node:crypto'
import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import type { AdminSession } from './session'

export function submitKybAppeal(db: Db, session: AdminSession, appeal: { appealReason: string; evidenceSummary: string }) {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const allowed = await tx.query<{ ok: boolean }>(`SELECT app_member_can($1, 'kyb.manage') AS ok`, [session.tenantId])
    if (!allowed.rows[0]?.ok) throw new AppError('forbidden', '只有所有者能申诉')

    const found = await tx.query<{ id: string; status: string; appeal_used: boolean }>(
      'SELECT id, status, appeal_used FROM kyb_case WHERE tenant_id = $1 FOR UPDATE',
      [session.tenantId],
    )
    const kybCase = found.rows[0]
    if (kybCase?.status !== 'REJECTED' || kybCase.appeal_used) throw new AppError('conflict', '现在不能申诉')

    const appealId = randomUUID()
    await tx.query(
      `INSERT INTO ticket (id, tenant_id, category, priority, subject, source, opened_by, context)
       VALUES ($1, $2, 'KYB', 'HIGH', 'KYB appeal', 'ADMIN', $3, $4::jsonb)`,
      [appealId, session.tenantId, session.userId, JSON.stringify({ kybCaseId: kybCase.id })],
    )
    await tx.query(
      `INSERT INTO ticket_message (tenant_id, ticket_id, author_type, author_id, body)
       VALUES ($1, $2, 'USER', $3, $4)`,
      [session.tenantId, appealId, session.userId, `${appeal.appealReason}\n\n${appeal.evidenceSummary}`],
    )
    await tx.query(`UPDATE kyb_case SET status = 'IN_REVIEW' WHERE tenant_id = $1 AND id = $2`, [session.tenantId, kybCase.id])
    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
       VALUES ($1, 'USER', $2, 'kyb.appeal', 'kyb_case', $3, '{}'::jsonb)`,
      [session.tenantId, session.userId, kybCase.id],
    )
    return { appealId }
  })
}

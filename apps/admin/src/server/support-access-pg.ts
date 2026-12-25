// A2-08 支持访问的商户一侧（support_access_grant，0110）：只有所有者能看、同意、拒绝、提前结束。
// 申请由运营台发起；到期按 expires_at 判断，不靠定时任务。
import type { Db, Tx } from '@platform/db'
import type { AdminSession } from './session'

interface GrantRow {
  readonly id: string
  readonly status: 'REQUESTED' | 'APPROVED' | 'DENIED' | 'REVOKED' | 'EXPIRED'
  readonly reason: string
  readonly ticket_id: string | null
  readonly ticket_subject: string | null
  readonly staff_name: string | null
  readonly minutes: number | null
  readonly requested_at: Date | string
  readonly decided_at: Date | string | null
  readonly expires_at: Date | string | null
  readonly ended_at: Date | string | null
}

const iso = (value: Date | string | null): string | null => (value === null ? null : new Date(value).toISOString())

async function isOwner(tx: Tx, session: AdminSession): Promise<boolean> {
  const res = await tx.query(`SELECT 1 FROM membership WHERE tenant_id = app_tenant_id() AND user_id = $1::uuid AND role = 'OWNER' AND status = 'ACTIVE'`, [
    session.userId,
  ])
  return res.rows.length > 0
}

async function grants(tx: Tx): Promise<GrantRow[]> {
  const res = await tx.query<GrantRow>(
    `SELECT g.id::text AS id, CASE WHEN g.status = 'APPROVED' AND g.expires_at <= now() THEN 'EXPIRED' ELSE g.status END AS status,
            g.reason, g.ticket_id::text AS ticket_id, t.subject AS ticket_subject,
            a.metadata->>'staffName' AS staff_name, (a.metadata->>'minutes')::int AS minutes,
            g.requested_at, g.decided_at, g.expires_at, g.ended_at
       FROM support_access_grant g
       LEFT JOIN ticket t ON t.tenant_id = g.tenant_id AND t.id = g.ticket_id
       LEFT JOIN audit_log a ON a.tenant_id = g.tenant_id AND a.target_id = g.id AND a.action = 'support.access.request'
      WHERE g.tenant_id = app_tenant_id()
      ORDER BY g.requested_at DESC
      LIMIT 20`,
  )
  return res.rows
}

function view(row: GrantRow) {
  return {
    id: row.id,
    status: row.status,
    accessMode: 'READ_ONLY' as const,
    reason: row.reason,
    ticketId: row.ticket_id,
    ticketSubject: row.ticket_subject,
    staffName: row.staff_name ?? 'Platform Support',
    requestedMinutes: row.minutes ?? 120,
    requestedAt: iso(row.requested_at),
    approvedAt: iso(row.decided_at),
    expiresAt: iso(row.expires_at),
    endedAt: iso(row.ended_at ?? (row.status === 'EXPIRED' ? row.expires_at : null)),
  }
}

/** null：当前成员不是所有者 */
export async function loadSupportAccessFromDb(db: Db, session: AdminSession) {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    if (!(await isOwner(tx, session))) return null
    const rows = (await grants(tx)).map(view)
    const request = [...rows].reverse().find((row) => row.status === 'REQUESTED') ?? null
    const ended = rows.find((row) => row.status === 'REVOKED' || row.status === 'EXPIRED')
    const grant = rows.find((row) => row.status === 'APPROVED') ?? (request ? null : (ended ?? null))
    return { grant, request, history: rows }
  })
}

async function audit(tx: Tx, session: AdminSession, action: string, grantId: string): Promise<void> {
  await tx.query(
    `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id)
     VALUES (app_tenant_id(), 'USER', $1::uuid, $2, 'support_access_grant', $3::uuid)`,
    [session.userId, action, grantId],
  )
}

export async function approveSupportAccessInDb(db: Db, session: AdminSession, grantId: string, minutes: number) {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    if (!(await isOwner(tx, session))) return 'forbidden' as const
    const updated = await tx.query(
      `UPDATE support_access_grant
          SET status = 'APPROVED', consent_via = 'ADMIN_CONSOLE', decided_by = $2::uuid, expires_at = now() + make_interval(mins => $3::int)
        WHERE tenant_id = app_tenant_id() AND id = $1::uuid AND status = 'REQUESTED'
        RETURNING id`,
      [grantId, session.userId, minutes],
    )
    if (updated.rows.length === 0) return 'not_found' as const
    await audit(tx, session, 'support.access.approve', grantId)
    const row = (await grants(tx)).find((item) => item.id === grantId)
    return row ? view(row) : ('not_found' as const)
  })
}

/** 待决定的申请记为拒绝；已同意的提前结束 */
export async function endSupportAccessInDb(db: Db, session: AdminSession, grantId: string) {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    if (!(await isOwner(tx, session))) return 'forbidden' as const
    const refused = await tx.query(
      `UPDATE support_access_grant SET status = 'DENIED', decided_by = $2::uuid
        WHERE tenant_id = app_tenant_id() AND id = $1::uuid AND status = 'REQUESTED'
        RETURNING id`,
      [grantId, session.userId],
    )
    if (refused.rows.length > 0) {
      await audit(tx, session, 'support.access.deny', grantId)
      return 'done' as const
    }
    const revoked = await tx.query(
      `UPDATE support_access_grant SET status = 'REVOKED', ended_by = $2::uuid
        WHERE tenant_id = app_tenant_id() AND id = $1::uuid AND status = 'APPROVED' AND expires_at > now()
        RETURNING id`,
      [grantId, session.userId],
    )
    if (revoked.rows.length === 0) return 'not_found' as const
    await audit(tx, session, 'support.access.revoke', grantId)
    return 'done' as const
  })
}

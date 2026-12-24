// A2-08 支持访问的平台一侧：从工单发起申请（support_access_grant，0110）。同意、拒绝、结束只在商户后台做。
// 申请的时长记在审计元数据里：表在商户同意前没有到期时间。

import { AppError, type StaffRole } from '@platform/core'
import type { getOpsDb } from '@/server/db'
import { isValidOpsUuid, verifyOpsPlatformStaffInDb } from '../../../../packages/db-repositories/src/ops-platform-wiring.ts'

type Tx = Parameters<Parameters<Awaited<ReturnType<typeof getOpsDb>>['asPlatform']>[1]>[0]

export const SUPPORT_ACCESS_MINUTES: readonly number[] = [30, 60, 120]
const SUPPORT_ACCESS_ROLES: readonly StaffRole[] = ['PLATFORM_ADMIN', 'OPERATIONS', 'SUPPORT']

export interface OpsSupportAccess {
  readonly id: string
  readonly status: 'REQUESTED' | 'APPROVED' | 'DENIED' | 'REVOKED' | 'EXPIRED'
  readonly staffName: string
  readonly reason: string
  readonly minutes: number
  readonly requestedAt: string
  readonly expiresAt: string | null
  readonly endedAt: string | null
}

const iso = (value: unknown): string | null => (value ? new Date(value as string | Date).toISOString() : null)

export async function listSupportAccess(tx: Tx, ticketId: string): Promise<OpsSupportAccess[]> {
  const found = await tx.query<Record<string, unknown>>(
    `SELECT g.id, CASE WHEN g.status = 'APPROVED' AND g.expires_at <= now() THEN 'EXPIRED' ELSE g.status END AS status,
            a.metadata->>'staffName' AS staff_name, (a.metadata->>'minutes')::int AS minutes, g.reason, g.requested_at, g.expires_at, g.ended_at
       FROM support_access_grant g
       LEFT JOIN audit_log a ON a.tenant_id = g.tenant_id AND a.target_id = g.id AND a.action = 'support.access.request'
      WHERE g.ticket_id = $1::uuid
      ORDER BY g.requested_at DESC`,
    [ticketId],
  )
  return found.rows.map((row) => ({
    id: String(row.id),
    status: row.status as OpsSupportAccess['status'],
    staffName: String(row.staff_name ?? ''),
    reason: String(row.reason),
    minutes: Number(row.minutes ?? 120),
    requestedAt: iso(row.requested_at) as string,
    expiresAt: iso(row.expires_at),
    endedAt: iso(row.ended_at),
  }))
}

export async function requestSupportAccessInDb(
  db: Awaited<ReturnType<typeof getOpsDb>>,
  input: { readonly staffId: string; readonly ticketId: string; readonly reason: string; readonly minutes: number },
): Promise<void> {
  if (!isValidOpsUuid(input.ticketId)) throw new AppError('not_found', 'Ticket not found')
  const accessReason = '运营台从支持工单申请查看商户工作区'
  const staff = await verifyOpsPlatformStaffInDb(db, { staffId: input.staffId, reason: accessReason, allowedRoles: SUPPORT_ACCESS_ROLES })
  await db.asPlatform({ staffId: staff.staffId, reason: accessReason }, async (tx) => {
    const found = await tx.query<{ tenant_id: string; status: string }>('SELECT tenant_id, status FROM ticket WHERE id = $1::uuid FOR UPDATE', [input.ticketId])
    const ticket = found.rows[0]
    if (!ticket) throw new AppError('not_found', 'Ticket not found')
    if (ticket.status === 'CLOSED') throw new AppError('conflict', 'Ticket is closed')
    const open = await tx.query(
      `SELECT 1 FROM support_access_grant
        WHERE tenant_id = $1::uuid AND staff_user_id = $2::uuid AND (status = 'REQUESTED' OR (status = 'APPROVED' AND expires_at > now()))`,
      [ticket.tenant_id, staff.staffId],
    )
    if (open.rows.length > 0) throw new AppError('conflict', 'An access request is already open')
    const created = await tx.query<{ id: string }>(
      `INSERT INTO support_access_grant (tenant_id, staff_user_id, reason, ticket_id) VALUES ($1::uuid, $2::uuid, $3, $4::uuid) RETURNING id`,
      [ticket.tenant_id, staff.staffId, input.reason, input.ticketId],
    )
    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, access_reason, metadata)
       SELECT $1::uuid, 'STAFF', $2::uuid, 'support.access.request', 'support_access_grant', $3::uuid, $4,
              jsonb_build_object('minutes', $5::int, 'staffName', u.display_name)
         FROM user_account u WHERE u.id = $2::uuid`,
      [ticket.tenant_id, staff.staffId, created.rows[0]?.id, accessReason, input.minutes],
    )
  })
}

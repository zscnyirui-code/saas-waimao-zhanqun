// A2-04 所有权转让（ownership_transfer 表，0110）：所有者发起并过两步验证，接手人本人确认后进入 24 小时冷静期。
// 冷静期满后，任一成员读取本页时在同一事务里完成换角色（没有后台定时任务）。
import type { Db, Tx } from '@platform/db'
import type { AdminSession } from './session'

export type OwnershipFailure = { readonly ok: false; readonly status: number; readonly code: string }

interface Caller {
  readonly member_id: string
  readonly role: string
}

interface TransferRow {
  readonly id: string
  readonly status: string
  readonly from_user_id: string
  readonly to_user_id: string
  readonly created_at: Date | string
  readonly to_confirmed_at: Date | string | null
  readonly cooling_off_started_at: Date | string | null
  readonly cooling_off_until: Date | string | null
  readonly due: boolean
  readonly to_name: string | null
  readonly to_email: string | null
  readonly from_name: string | null
  readonly from_email: string | null
}

const iso = (value: Date | string | null): string | null => (value === null ? null : new Date(value).toISOString())

async function callerOf(tx: Tx, session: AdminSession): Promise<Caller | null> {
  const res = await tx.query<Caller>(
    `SELECT id::text AS member_id, role FROM membership WHERE tenant_id = app_tenant_id() AND user_id = $1::uuid AND status = 'ACTIVE'`,
    [session.userId],
  )
  return res.rows[0] ?? null
}

async function openTransfer(tx: Tx): Promise<TransferRow | null> {
  const res = await tx.query<TransferRow>(
    `SELECT o.id::text AS id, o.status, o.from_user_id::text AS from_user_id, o.to_user_id::text AS to_user_id,
            o.created_at, o.to_confirmed_at, o.cooling_off_started_at, o.cooling_off_until,
            coalesce(o.cooling_off_until <= now(), false) AS due,
            t.display_name AS to_name, t.email AS to_email, f.display_name AS from_name, f.email AS from_email
       FROM ownership_transfer o
       LEFT JOIN user_account t ON t.id = o.to_user_id
       LEFT JOIN user_account f ON f.id = o.from_user_id
      WHERE o.tenant_id = app_tenant_id() AND o.kind = 'TRANSFER' AND o.status IN ('PENDING', 'COOLING_OFF')
      FOR UPDATE OF o`,
  )
  return res.rows[0] ?? null
}

async function audit(tx: Tx, session: AdminSession, action: string, transferId: string): Promise<void> {
  await tx.query(
    `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id)
     VALUES (app_tenant_id(), 'USER', $1::uuid, $2, 'ownership_transfer', $3::uuid)`,
    [session.userId, action, transferId],
  )
}

async function completeIfDue(tx: Tx, session: AdminSession, row: TransferRow): Promise<boolean> {
  if (row.status !== 'COOLING_OFF' || !row.due) return false
  const both = await tx.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM membership
      WHERE tenant_id = app_tenant_id() AND status = 'ACTIVE'
        AND ((user_id = $1::uuid AND role = 'OWNER') OR user_id = $2::uuid)`,
    [row.from_user_id, row.to_user_id],
  )
  if (both.rows[0]?.n !== 2) {
    // 一方已离开或所有者已换人：这件转让作废
    await tx.query(`UPDATE ownership_transfer SET status = 'CANCELLED' WHERE id = $1::uuid`, [row.id])
    await audit(tx, session, 'ownership.transfer_cancelled', row.id)
    return true
  }
  // 一个租户只能有一个 OWNER（membership_one_owner）：先降后升
  const setRole = (userId: string, role: string) =>
    tx.query(`UPDATE membership SET role = $2, version = COALESCE(version, 1) + 1 WHERE tenant_id = app_tenant_id() AND user_id = $1::uuid`, [userId, role])
  await setRole(row.from_user_id, 'ADMIN')
  await setRole(row.to_user_id, 'OWNER')
  await tx.query(`UPDATE ownership_transfer SET status = 'COMPLETED' WHERE id = $1::uuid`, [row.id])
  await audit(tx, session, 'ownership.transfer_completed', row.id)
  return true
}

function view(row: TransferRow) {
  return {
    id: row.id,
    status: row.status,
    toUserId: row.to_user_id,
    recipientName: row.to_name || row.to_email,
    recipientEmail: row.to_email,
    ownerName: row.from_name || row.from_email,
    toConfirmed: row.to_confirmed_at !== null,
    createdAt: iso(row.created_at),
    coolingOffStartedAt: iso(row.cooling_off_started_at),
    coolingOffUntil: iso(row.cooling_off_until),
  }
}

export async function loadOwnershipTransferFromDb(db: Db, session: AdminSession) {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    let row = await openTransfer(tx)
    if (row && (await completeIfDue(tx, session, row))) row = null
    const caller = await callerOf(tx, session)
    if (!caller) return null
    return {
      actorRole: caller.role,
      transfer: row && row.from_user_id === session.userId ? view(row) : null,
      incoming: row && row.to_user_id === session.userId ? view(row) : null,
    }
  })
}

export async function startOwnershipTransferInDb(db: Db, session: AdminSession, recipientMemberId: string) {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const caller = await callerOf(tx, session)
    if (caller?.role !== 'OWNER') return { ok: false, status: 403, code: 'forbidden' } satisfies OwnershipFailure
    if (await openTransfer(tx)) return { ok: false, status: 409, code: 'transfer_open' } satisfies OwnershipFailure
    const target = await tx.query<{ user_id: string }>(
      `SELECT user_id::text AS user_id FROM membership
        WHERE tenant_id = app_tenant_id() AND id = $1::uuid AND status = 'ACTIVE' AND user_id <> $2::uuid`,
      [recipientMemberId, session.userId],
    )
    if (!target.rows[0]) return { ok: false, status: 404, code: 'not_found' } satisfies OwnershipFailure
    const made = await tx.query<{ id: string }>(
      `INSERT INTO ownership_transfer (tenant_id, kind, from_user_id, to_user_id)
       VALUES (app_tenant_id(), 'TRANSFER', $1::uuid, $2::uuid) RETURNING id::text AS id`,
      [session.userId, target.rows[0].user_id],
    )
    await audit(tx, session, 'ownership.transfer_requested', made.rows[0]?.id ?? '')
    const row = await openTransfer(tx)
    return { ok: true as const, transfer: row ? view(row) : null }
  })
}

/** 接手人本人确认，进入 24 小时冷静期 */
export async function acceptOwnershipTransferInDb(db: Db, session: AdminSession, transferId: string): Promise<boolean> {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const row = await openTransfer(tx)
    if (row?.id !== transferId || row.to_user_id !== session.userId || row.status !== 'PENDING' || !(await callerOf(tx, session))) return false
    await tx.query(`UPDATE ownership_transfer SET to_confirmed_at = now(), status = 'COOLING_OFF' WHERE id = $1::uuid`, [transferId])
    await audit(tx, session, 'ownership.transfer_accepted', transferId)
    return true
  })
}

/** 发起人撤销，或接手人拒绝 */
export async function cancelOwnershipTransferInDb(db: Db, session: AdminSession, transferId: string): Promise<boolean> {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const row = await openTransfer(tx)
    if (row?.id !== transferId || !(await callerOf(tx, session))) return false
    if (row.from_user_id !== session.userId && row.to_user_id !== session.userId) return false
    await tx.query(`UPDATE ownership_transfer SET status = 'CANCELLED', cancelled_by = $2::uuid WHERE id = $1::uuid`, [transferId, session.userId])
    await audit(tx, session, 'ownership.transfer_cancelled', transferId)
    return true
  })
}

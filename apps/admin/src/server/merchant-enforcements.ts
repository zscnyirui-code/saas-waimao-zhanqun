// The merchant side of platform enforcement (I2-06): owners and admins read the active actions against their workspace and appeal each once.
// Only the merchant-facing columns are read: staff identity and internal reasons never leave the database.
import { AppError } from '@platform/core'
import type { getDb } from '@/server/db'
import type { AdminSession } from '@/server/session'

type Db = Awaited<ReturnType<typeof getDb>>
type Tx = Parameters<Parameters<Db['asTenant']>[1]>[0]

export interface MerchantEnforcement {
  readonly id: string
  readonly kind: string
  readonly notice: string
  readonly decidedAt: string
  readonly appeal: { readonly text: string; readonly submittedAt: string } | null
}

async function mayHandleEnforcements(tx: Tx, session: AdminSession): Promise<boolean> {
  const member = await tx.query<{ role: string }>("SELECT role FROM membership WHERE tenant_id = $1::uuid AND user_id = $2::uuid AND status = 'ACTIVE'", [
    session.tenantId,
    session.userId,
  ])
  const role = member.rows[0]?.role
  return role === 'OWNER' || role === 'ADMIN'
}

const iso = (value: string | Date) => new Date(value).toISOString()

/** Active enforcement actions of the session's workspace, or null when the member's role may not see them. */
export async function readMerchantEnforcements(db: Db, session: AdminSession): Promise<MerchantEnforcement[] | null> {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    if (!(await mayHandleEnforcements(tx, session))) return null
    const res = await tx.query<{
      id: string
      kind: string
      merchant_notice: string
      decided_at: string | Date
      appeal_text: string | null
      appeal_submitted_at: string | Date | null
    }>(
      `SELECT id, kind, merchant_notice, decided_at, appeal_text, appeal_submitted_at
         FROM enforcement_action WHERE status = 'ACTIVE' ORDER BY decided_at DESC`,
    )
    return res.rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      notice: r.merchant_notice,
      decidedAt: iso(r.decided_at),
      appeal: r.appeal_text && r.appeal_submitted_at ? { text: r.appeal_text, submittedAt: iso(r.appeal_submitted_at) } : null,
    }))
  })
}

export async function submitEnforcementAppeal(db: Db, session: AdminSession, id: string, appealText: unknown): Promise<void> {
  await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    if (!(await mayHandleEnforcements(tx, session))) throw new AppError('forbidden', 'Only an owner or admin may appeal')
    const text = typeof appealText === 'string' ? appealText.trim() : ''
    // The column counts characters, not UTF-16 units
    const length = [...text].length
    if (length < 10 || length > 5000) throw new AppError('invalid_input', 'Appeal text must be 10 to 5000 characters')
    // The conditions keep a second appeal or a lifted case away from the trigger, whose errors would read as an outage
    const updated = await tx.query(
      `UPDATE enforcement_action SET appeal_text = $2, appeal_submitted_by = $3::uuid
        WHERE id = $1::uuid AND status = 'ACTIVE' AND appeal_submitted_at IS NULL RETURNING id`,
      [id, text, session.userId],
    )
    if (updated.rows.length > 0) return
    const found = await tx.query('SELECT 1 FROM enforcement_action WHERE id = $1::uuid', [id])
    if (found.rows.length === 0) throw new AppError('not_found', 'Enforcement action not found')
    throw new AppError('conflict', 'Already appealed or no longer active')
  })
}

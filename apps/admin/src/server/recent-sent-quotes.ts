// #24: quotes actually sent in the last 7 days, for roles that may see quotes.
import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import type { AdminSession } from './session'

export async function countRecentSentQuotes(db: Db, session: AdminSession): Promise<number> {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const perm = await tx.query<{ allowed: boolean }>(`SELECT app_member_can(app_tenant_id(), 'quote.create', 'read') AS allowed`)
    if (perm.rows[0]?.allowed !== true) throw new AppError('forbidden', 'no access to quotes')
    const res = await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM quote WHERE tenant_id = app_tenant_id() AND sent_at >= now() - interval '7 days'`)
    return res.rows[0]?.n ?? 0
  })
}

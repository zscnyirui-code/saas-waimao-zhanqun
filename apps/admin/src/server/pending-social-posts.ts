// Posts that passed the gates and wait for a person, for roles that may see the content plan.
import { AppError, can, type Role } from '@platform/core'
import type { getDb } from './db'
import type { AdminSession } from './session'

type Db = Awaited<ReturnType<typeof getDb>>

export async function countPendingSocialPosts(db: Db, session: AdminSession): Promise<number> {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const member = await tx.query<{ role: Role }>("SELECT role FROM membership WHERE tenant_id = $1::uuid AND user_id = $2::uuid AND status = 'ACTIVE'", [
      session.tenantId,
      session.userId,
    ])
    const role = member.rows[0]?.role
    if (!role || !can({ role }, 'content_plan.manage', 'read')) throw new AppError('forbidden', 'no access to the content plan')
    const res = await tx.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM social_post
        WHERE tenant_id = app_tenant_id() AND status = 'GATE_PASSED' AND confirmed_at IS NULL
          AND (confirmation_required OR f_post_requires_confirmation(tenant_id, id))`,
    )
    return res.rows[0]?.n ?? 0
  })
}

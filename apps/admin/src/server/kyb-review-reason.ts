// A4-12: the reason the reviewer gave with "more information needed" or "rejected". Kept apart from the progress
// endpoint (kyb-case-status.ts), which reads no review text. RLS shows the case to the owner only; others get null.
import type { Db } from '@platform/db'
import type { AdminSession } from './session'

export function readKybReviewReason(db: Db, session: AdminSession): Promise<string | null> {
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const { rows } = await tx.query<{ decision_reason: string | null }>(
      `SELECT decision_reason FROM kyb_case WHERE tenant_id = $1::uuid AND status IN ('NEEDS_INFO', 'REJECTED')`,
      [session.tenantId],
    )
    return rows[0]?.decision_reason ?? null
  })
}

// The publishing preference the workspace has stored (content_hub_policy), for the wizard's first render.
import type { Db } from '@platform/db'
import type { StoredContentPolicy } from '@/app/onboarding/onboarding-content-policy'
import type { AdminSession } from '@/server/session'

export async function readContentPolicy(db: Db, session: AdminSession): Promise<StoredContentPolicy | null> {
  const res = await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, (tx) =>
    tx.query<{ publish_mode: StoredContentPolicy['publishMode']; monthly_cap: number; standing_grant_active: boolean }>(
      'SELECT publish_mode, monthly_cap, standing_grant_active FROM content_hub_policy WHERE tenant_id = $1::uuid',
      [session.tenantId],
    ),
  )
  const row = res.rows[0]
  return row ? { publishMode: row.publish_mode, monthlyCap: Number(row.monthly_cap), standingGrantActive: row.standing_grant_active } : null
}

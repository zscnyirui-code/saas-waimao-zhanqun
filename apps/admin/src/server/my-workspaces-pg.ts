import type { Db } from '@platform/db'
import type { AdminSession } from './session'

export interface MyWorkspace {
  readonly tenantId: string
  readonly name: string
  readonly slug: string
  readonly role: string
  readonly siteStatus: 'live' | 'draft' | 'frozen'
}

/** Every workspace the signed-in person is an active member of; each one is read inside its own tenant scope. */
export async function loadMyWorkspaces(db: Db, session: AdminSession): Promise<MyWorkspace[]> {
  const memberships = await db.asAuth({ userId: session.userId }, async (tx) => {
    const res = await tx.query<{ tenant_id: string; role: string }>(
      "SELECT tenant_id::text AS tenant_id, role FROM membership WHERE user_id = app_user_id() AND status = 'ACTIVE' ORDER BY created_at, id",
    )
    return res.rows
  })
  const workspaces: MyWorkspace[] = []
  for (const { tenant_id: tenantId, role } of memberships) {
    const row = await db.asTenant({ tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const res = await tx.query<{ name: string; slug: string; status: string; live: boolean }>(
        `SELECT coalesce(t.display_name_zh, t.legal_name) AS name, t.slug, t.status,
                EXISTS (SELECT 1 FROM site s WHERE s.tenant_id = t.id AND s.current_release_id IS NOT NULL) AS live
           FROM tenant t WHERE t.id = app_tenant_id() AND t.status <> 'CLOSED'`,
      )
      return res.rows[0]
    })
    if (row) {
      workspaces.push({ tenantId, name: row.name, slug: row.slug, role, siteStatus: row.status === 'SUSPENDED' ? 'frozen' : row.live ? 'live' : 'draft' })
    }
  }
  return workspaces
}

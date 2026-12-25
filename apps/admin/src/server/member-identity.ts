// Who is signed in and for which workspace, as shown on the mobile /more identity card.
import type { Db } from '@platform/db'
import type { AdminSession } from './session'

export interface MemberIdentity {
  readonly name: string
  readonly role: string
  readonly workspace: string
}

export async function loadMemberIdentity(db: Db, session: AdminSession, locale: string): Promise<MemberIdentity | null> {
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const { rows } = await tx.query<{ name: string; role: string; legal_name: string | null; display_name_zh: string | null }>(
      `SELECT coalesce(nullif(u.display_name, ''), u.email) AS name, m.role, t.legal_name, t.display_name_zh
         FROM membership m JOIN user_account u ON u.id = m.user_id JOIN tenant t ON t.id = m.tenant_id
        WHERE m.tenant_id = $1::uuid AND m.user_id = $2::uuid AND m.status = 'ACTIVE'`,
      [session.tenantId, session.userId],
    )
    const row = rows[0]
    if (!row) return null
    const workspace = locale === 'en' ? row.legal_name || row.display_name_zh : row.display_name_zh || row.legal_name
    return { name: row.name, role: row.role, workspace: workspace ?? '' }
  })
}

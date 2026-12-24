// /marketing/accounts: the social accounts stored for the workspace. No publishing provider is wired up, so there is no connect action.
import { AppError, can, type Role } from '@platform/core'
import type { getDb } from './db'
import type { AdminSession } from './session'

type Db = Awaited<ReturnType<typeof getDb>>

export interface SocialAccountItem {
  readonly id: string
  readonly platform: string
  readonly displayName: string | null
  readonly status: 'PENDING' | 'ACTIVE' | 'EXPIRING' | 'RESTRICTED' | 'REVOKED' | 'DISCONNECTED'
}

export async function listSocialAccounts(db: Db, session: AdminSession): Promise<readonly SocialAccountItem[]> {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const member = await tx.query<{ role: Role }>("SELECT role FROM membership WHERE tenant_id = $1::uuid AND user_id = $2::uuid AND status = 'ACTIVE'", [
      session.tenantId,
      session.userId,
    ])
    const role = member.rows[0]?.role
    if (!role || !can({ role }, 'social.connect', 'write')) throw new AppError('forbidden', 'no access to social accounts')
    const res = await tx.query<SocialAccountItem>(
      `SELECT id::text AS id, platform, display_name AS "displayName", status FROM social_account
        WHERE tenant_id = app_tenant_id() ORDER BY platform, connected_at`,
    )
    return res.rows
  })
}

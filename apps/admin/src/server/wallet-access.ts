// Whether to show this member any wallet entry at all. Roles: wallet-roles.ts.
import { hasConfiguredDatabaseUrl, isValidUuid } from './api-http'
import { getDb } from './db'
import type { AdminSession } from './session'
import { WALLET_READ_ROLES, WALLET_WRITE_ROLES } from './wallet-roles'

/** True when this member's role has no wallet at all. The local demo workspace has no database row and keeps its sample pages. */
export async function isWalletHidden(session: AdminSession): Promise<boolean> {
  if (!hasConfiguredDatabaseUrl() || !isValidUuid(session.tenantId) || !isValidUuid(session.userId)) return false
  const role = await memberRole(session)
  return role !== undefined && !WALLET_READ_ROLES.has(role)
}

/** False when the role may look at the wallet but not decide about its money. The server refuses the decision either way. */
export async function canDecideWallet(session: AdminSession): Promise<boolean> {
  if (!hasConfiguredDatabaseUrl() || !isValidUuid(session.tenantId) || !isValidUuid(session.userId)) return true
  const role = await memberRole(session)
  return role === undefined || WALLET_WRITE_ROLES.has(role)
}

async function memberRole(session: AdminSession): Promise<string | undefined> {
  const db = await getDb()
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const res = await tx.query<{ role: string }>(`SELECT role FROM membership WHERE tenant_id = $1::uuid AND user_id = $2::uuid AND status = 'ACTIVE'`, [
      session.tenantId,
      session.userId,
    ])
    return res.rows[0]?.role
  })
}

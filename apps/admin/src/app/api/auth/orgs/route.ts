import { toOrgShortCode } from '@/app/settings/switch-org/org-switch-model'
import { hasConfiguredDatabaseUrl, jsonFailure, jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { loadMyWorkspaces } from '@/server/my-workspaces-pg'

export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)
    const db = await getDb()
    const workspaces = await loadMyWorkspaces(db, session)
    const account = await db.asAuth({ userId: session.userId }, async (tx) => {
      const res = await tx.query<{ email: string; display_name: string | null }>('SELECT email, display_name FROM user_account WHERE id = app_user_id()')
      return res.rows[0]
    })
    return jsonOk({
      userId: session.userId,
      accountName: account?.display_name ?? account?.email,
      accountEmail: account?.email,
      organizations: workspaces.map(({ tenantId, ...workspace }) => ({
        ...workspace,
        orgCode: toOrgShortCode(tenantId),
        isCurrent: tenantId === session.tenantId,
      })),
    })
  } catch (error) {
    return mapRouteError(error)
  }
}

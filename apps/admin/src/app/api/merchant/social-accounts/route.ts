// GET /api/merchant/social-accounts: the workspace's stored social accounts.
import { jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { listSocialAccounts } from '@/server/social-accounts-pg'

export const dynamic = 'force-dynamic'

export async function GET(_request?: Request): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    return jsonOk({ accounts: await listSocialAccounts(await getDb(), session) })
  } catch (error) {
    return mapRouteError(error)
  }
}

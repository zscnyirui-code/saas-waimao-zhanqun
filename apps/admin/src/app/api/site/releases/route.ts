import { listSiteReleasesForRollbackFromDb } from '@platform/db-repositories/site-domain-rollback'
import { jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'

export const dynamic = 'force-dynamic'

export async function GET(_request: Request): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session

    const snapshot = await listSiteReleasesForRollbackFromDb(await getDb(), {
      tenantId: session.tenantId,
      userId: session.userId,
    })
    return jsonOk(snapshot)
  } catch (error) {
    return mapRouteError(error)
  }
}

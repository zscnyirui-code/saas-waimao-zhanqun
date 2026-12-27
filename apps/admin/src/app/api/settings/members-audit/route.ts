import { jsonFailure, jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { loadMembersAuditSnapshot } from '@/server/members-audit-pg'

export const dynamic = 'force-dynamic'

export async function GET(_request?: Request): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    const snapshot = await loadMembersAuditSnapshot(await getDb(), session)
    if (!snapshot) return jsonFailure('forbidden')
    // The page renders a 403 body read-only.
    return jsonOk(snapshot.body, snapshot.canManage ? 200 : 403)
  } catch (error) {
    return mapRouteError(error)
  }
}

import { hasConfiguredDatabaseUrl, jsonFailure, jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { queryMemberOpenWorkFromDb } from '@/server/team-members-pg'

export const dynamic = 'force-dynamic'

export async function GET(_request: Request, context: { readonly params: Promise<{ readonly memberId: string }> }): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)

    const { memberId } = await context.params
    const db = await getDb()
    const snapshot = await queryMemberOpenWorkFromDb(db, session, memberId)
    return jsonOk(snapshot)
  } catch (error) {
    return mapRouteError(error)
  }
}

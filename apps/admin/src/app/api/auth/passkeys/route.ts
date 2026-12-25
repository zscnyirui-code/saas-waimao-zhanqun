import { hasConfiguredDatabaseUrl, jsonFailure, jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { listPasskeys, relyingParty } from '@/server/passkeys-pg'

export const dynamic = 'force-dynamic'

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)
    return jsonOk(await listPasskeys(await getDb(), session, relyingParty(request)))
  } catch (error) {
    return mapRouteError(error)
  }
}

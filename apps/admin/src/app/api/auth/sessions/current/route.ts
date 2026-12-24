import { readMerchantSessionInDb, revokeMerchantSessionInDb } from '@platform/db-repositories/merchant-auth-pg'
import { cookies } from 'next/headers'
import { hasConfiguredDatabaseUrl, jsonFailure, mapRouteError, NO_STORE_HEADERS, requireApiSession } from '@/server/api-http'
import { SESSION_COOKIE } from '@/server/auth'
import { getDb } from '@/server/db'
import { verifySameOriginMutationRequest } from '@/server/team-members-pg'

export const dynamic = 'force-dynamic'

export async function DELETE(request: Request): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    if (!verifySameOriginMutationRequest(request)) return jsonFailure('forbidden')
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)

    const store = await cookies()
    const token = store.get(SESSION_COOKIE)?.value ?? ''
    if (token) {
      const db = await getDb()
      const current = await readMerchantSessionInDb(db, { token, touchIdle: false })
      if (current?.sessionId) {
        await revokeMerchantSessionInDb(db, { userId: session.userId, sessionId: current.sessionId, reason: 'LOGOUT' })
      }
    }
    store.delete(SESSION_COOKIE)
    return Response.json({ revoked: true }, { status: 200, headers: NO_STORE_HEADERS })
  } catch (error) {
    return mapRouteError(error)
  }
}

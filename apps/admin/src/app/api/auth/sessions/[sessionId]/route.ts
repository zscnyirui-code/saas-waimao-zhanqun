import { readMerchantSessionInDb } from '@platform/db-repositories/merchant-auth-pg'
import { cookies } from 'next/headers'
import { signOutAccountSessionInDb } from '@/server/account-sessions-pg'
import { hasConfiguredDatabaseUrl, isValidUuid, jsonFailure, jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { SESSION_COOKIE } from '@/server/auth'
import { getDb } from '@/server/db'
import { verifySameOriginMutationRequest } from '@/server/team-members-pg'

export const dynamic = 'force-dynamic'

export async function DELETE(request: Request, context: { readonly params: Promise<{ readonly sessionId: string }> }): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    if (!verifySameOriginMutationRequest(request)) return jsonFailure('forbidden')
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)

    const { sessionId } = await context.params
    if (!isValidUuid(sessionId)) return jsonFailure('not_found')

    const db = await getDb()
    const token = (await cookies()).get(SESSION_COOKIE)?.value ?? ''
    const current = await readMerchantSessionInDb(db, { token, touchIdle: false })
    if (current?.sessionId && current.sessionId.toLowerCase() === sessionId.toLowerCase()) {
      return jsonFailure('conflict')
    }

    if (!(await signOutAccountSessionInDb(db, session, sessionId))) {
      return jsonFailure('not_found')
    }
    return jsonOk({ revoked: true })
  } catch (error) {
    return mapRouteError(error)
  }
}

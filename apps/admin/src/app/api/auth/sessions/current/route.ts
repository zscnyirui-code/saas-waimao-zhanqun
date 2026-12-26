import { cookies } from 'next/headers'
import { jsonFailure, jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { endSession, SESSION_COOKIE } from '@/server/auth'
import { verifySameOriginMutationRequest } from '@/server/team-members-pg'

export const dynamic = 'force-dynamic'

/** Signs out the device that is asking: the session ends on the server, then the cookie goes. */
export async function DELETE(request: Request): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    if (!verifySameOriginMutationRequest(request)) return jsonFailure('forbidden')
    const store = await cookies()
    await endSession(store.get(SESSION_COOKIE)?.value)
    store.delete(SESSION_COOKIE)
    return jsonOk({ revoked: true })
  } catch (error) {
    return mapRouteError(error)
  }
}

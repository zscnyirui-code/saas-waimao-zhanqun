import { cookies } from 'next/headers'
import { loadAccountSessionsFromDb, signOutAccountSessionInDb } from '@/server/account-sessions-pg'
import { hasConfiguredDatabaseUrl, jsonFailure, jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { SESSION_COOKIE } from '@/server/auth'
import { getDb } from '@/server/db'
import { verifySameOriginMutationRequest } from '@/server/team-members-pg'

export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)

    const token = (await cookies()).get(SESSION_COOKIE)?.value ?? ''
    const loaded = await loadAccountSessionsFromDb(await getDb(), session, token)
    const sessions = loaded.sessions.map((item) => ({
      id: item.id,
      isCurrent: item.isCurrent,
      deviceLabel: item.deviceLabel ?? '',
      userAgent: item.userAgent,
      region: item.country ?? '',
      loginMethod: item.loginMethod,
      lastActiveAt: item.lastActiveAt,
    }))
    return jsonOk({ sessions })
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function DELETE(request: Request): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    if (!verifySameOriginMutationRequest(request)) return jsonFailure('forbidden')
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)

    const scope = new URL(request.url).searchParams.get('scope')?.trim().toLowerCase()
    if (scope !== 'others') return jsonFailure('invalid_input')

    const db = await getDb()
    const token = (await cookies()).get(SESSION_COOKIE)?.value ?? ''
    const loaded = await loadAccountSessionsFromDb(db, session, token)

    let revokedCount = 0
    for (const item of loaded.sessions) {
      if (item.isCurrent) continue
      if (await signOutAccountSessionInDb(db, session, item.id)) {
        revokedCount += 1
      }
    }

    return jsonOk({ revoked: true, revokedCount })
  } catch (error) {
    return mapRouteError(error)
  }
}

import { cookies } from 'next/headers'
import { loadAccountSessionsFromDb, signOutAccountSessionInDb } from '@/server/account-sessions-pg'
import { hasConfiguredDatabaseUrl, jsonFailure, jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { SESSION_COOKIE } from '@/server/auth'
import { getDb } from '@/server/db'
import { verifySameOriginMutationRequest } from '@/server/team-members-pg'

export const dynamic = 'force-dynamic'

const token = async (): Promise<string> => (await cookies()).get(SESSION_COOKIE)?.value ?? ''

export async function GET(): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)
    const { sessions } = await loadAccountSessionsFromDb(await getDb(), session, await token())
    return jsonOk({ sessions: sessions.map((s) => ({ ...s, region: s.country ?? s.ip ?? '' })) })
  } catch (error) {
    return mapRouteError(error)
  }
}

/** `?scope=others`: signs out every device of this person except the one asking. */
export async function DELETE(request: Request): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    if (!verifySameOriginMutationRequest(request)) return jsonFailure('forbidden')
    if (new URL(request.url).searchParams.get('scope') !== 'others') return jsonFailure('invalid_input')
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)
    const db = await getDb()
    const { sessions } = await loadAccountSessionsFromDb(db, session, await token())
    for (const other of sessions.filter((s) => !s.isCurrent)) await signOutAccountSessionInDb(db, session, other.id)
    return jsonOk({ revoked: true })
  } catch (error) {
    return mapRouteError(error)
  }
}

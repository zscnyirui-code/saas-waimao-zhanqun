import { cookies } from 'next/headers'
import { loadAccountSessionsFromDb } from '@/server/account-sessions-pg'
import { hasConfiguredDatabaseUrl, jsonFailure, jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { SESSION_COOKIE } from '@/server/auth'
import { getDb } from '@/server/db'

export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)
    return jsonOk(await loadAccountSessionsFromDb(await getDb(), session, (await cookies()).get(SESSION_COOKIE)?.value ?? ''))
  } catch (error) {
    return mapRouteError(error)
  }
}

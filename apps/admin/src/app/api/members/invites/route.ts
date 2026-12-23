import { NextResponse } from 'next/server'
import { hasConfiguredDatabaseUrl, mapRouteError, NO_STORE_HEADERS } from '@/server/api-http'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'
import { loadMembersDirectoryApiPayloadFromDb } from '@/server/team-members-pg'

export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return NextResponse.json({ code: 'unauthenticated' }, { status: 401, headers: NO_STORE_HEADERS })
    if (!hasConfiguredDatabaseUrl()) return NextResponse.json({ code: 'unconnected' }, { status: 503, headers: NO_STORE_HEADERS })

    const db = await getDb()
    const payload = await loadMembersDirectoryApiPayloadFromDb(db, session)
    if (!payload) {
      return NextResponse.json({ code: 'forbidden' }, { status: 403, headers: NO_STORE_HEADERS })
    }

    return NextResponse.json({ invites: payload.invites }, { headers: NO_STORE_HEADERS })
  } catch (error) {
    return mapRouteError(error)
  }
}

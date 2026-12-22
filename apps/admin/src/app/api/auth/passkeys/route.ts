import { NextResponse } from 'next/server'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'

export async function GET(request: Request): Promise<Response> {
  const session = await currentSession()
  if (!session) return NextResponse.json({ code: 'unauthenticated' }, { status: 401 })
  if (!Boolean(process.env.DATABASE_URL?.trim())) return NextResponse.json({ code: 'unconnected' }, { status: 503 })
  const url = new URL(request.url)
  return NextResponse.json({
    rpId: url.hostname,
    passkeyUserId: `USR-${session.userId.slice(0, 8).toUpperCase()}`,
    passkeys: [],
  })
}

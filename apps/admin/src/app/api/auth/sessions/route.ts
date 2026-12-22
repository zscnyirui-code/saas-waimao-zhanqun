import { NextResponse } from 'next/server'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  const session = await currentSession()
  if (!session) return NextResponse.json({ code: 'unauthenticated' }, { status: 401 })
  if (!Boolean(process.env.DATABASE_URL?.trim())) return NextResponse.json({ code: 'unconnected' }, { status: 503 })
  return NextResponse.json({
    sessions: [
      {
        id: 'SES-CURRENT',
        isCurrent: true,
        deviceLabel: 'Active Web Session',
        lastActiveAt: new Date().toISOString(),
      },
    ],
  })
}

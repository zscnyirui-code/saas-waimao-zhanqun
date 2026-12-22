import { NextResponse } from 'next/server'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'

export async function POST(): Promise<Response> {
  const session = await currentSession()
  if (!session) return NextResponse.json({ code: 'unauthenticated' }, { status: 401 })
  if (!Boolean(process.env.DATABASE_URL?.trim())) return NextResponse.json({ code: 'unconnected' }, { status: 503 })
  return NextResponse.json({
    outcome: 'resumed',
    resumedAtIso: new Date().toISOString(),
    restoredCount: 0,
    skippedWithdrawnCount: 0,
    queueCounts: {
      socialPendingCount: 0,
      followUpScheduledCount: 0,
      weeklyReportScheduledCount: 1,
      withdrawnDuringPauseCount: 0,
    },
  })
}

export const PUT = POST

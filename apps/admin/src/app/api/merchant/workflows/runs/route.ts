import { NextResponse } from 'next/server'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  const session = await currentSession()
  if (!session) return NextResponse.json({ code: 'unauthenticated' }, { status: 401 })
  if (!Boolean(process.env.DATABASE_URL?.trim())) return NextResponse.json({ code: 'unconnected' }, { status: 503 })
  return NextResponse.json({
    approvals: [],
    runs: [],
    autonomy: {
      currentLevel: 'L1',
      recommendedLevel: 'L2',
      firstReplyUndoWindowMinutes: 15,
      metrics: { consecutivePassCount: 0, zeroBlockDays: 0, avgReviewMinutes: 0 },
    },
  })
}

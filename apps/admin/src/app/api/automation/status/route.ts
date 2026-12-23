import { NextResponse } from 'next/server'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  const session = await currentSession()
  if (!session) return NextResponse.json({ code: 'unauthenticated' }, { status: 401 })
  if (!Boolean(process.env.DATABASE_URL?.trim())) return NextResponse.json({ code: 'unconnected' }, { status: 503 })

  const db = await getDb()
  const counts = await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }, async (tx) => {
    let socialPendingCount = 0
    let followUpScheduledCount = 0
    await tx.query('SAVEPOINT sp_ks_1')
    try {
      const r = await tx.query<{ c: number }>(
        "SELECT count(*)::int AS c FROM social_post WHERE tenant_id = $1 AND status IN ('SCHEDULED', 'PENDING_APPROVAL')",
        [session.tenantId],
      )
      socialPendingCount = Number(r.rows[0]?.c ?? 0)
      await tx.query('RELEASE SAVEPOINT sp_ks_1')
    } catch {
      await tx.query('ROLLBACK TO SAVEPOINT sp_ks_1')
    }
    await tx.query('SAVEPOINT sp_ks_2')
    try {
      const r2 = await tx.query<{ c: number }>(
        "SELECT count(*)::int AS c FROM deal WHERE tenant_id = $1 AND next_followup_at IS NOT NULL AND status = 'OPEN'",
        [session.tenantId],
      )
      followUpScheduledCount = Number(r2.rows[0]?.c ?? 0)
      await tx.query('RELEASE SAVEPOINT sp_ks_2')
    } catch {
      await tx.query('ROLLBACK TO SAVEPOINT sp_ks_2')
    }
    return {
      socialPendingCount,
      followUpScheduledCount,
      weeklyReportScheduledCount: 1,
      withdrawnDuringPauseCount: 0,
    }
  })

  return NextResponse.json({
    status: 'ready',
    actorRole: 'owner',
    paused: false,
    activeScope: null,
    queueCounts: counts,
    activeReceipt: null,
  })
}

import { NextResponse } from 'next/server'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  const session = await currentSession()
  if (!session) return NextResponse.json({ code: 'unauthenticated' }, { status: 401 })
  if (!Boolean(process.env.DATABASE_URL?.trim())) return NextResponse.json({ code: 'unconnected' }, { status: 503 })

  const db = await getDb()
  const payload = await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }, async (tx) => {
    const res = await tx.query<{
      member_id: string
      user_id: string
      role: string
      status: string
      email: string
      display_name: string | null
    }>(
      `SELECT tm.id AS member_id, tm.user_id, tm.role, tm.status, ua.email, ua.display_name
       FROM tenant_member tm
       JOIN user_account ua ON ua.id = tm.user_id
       WHERE tm.tenant_id = $1
       ORDER BY tm.created_at ASC`,
      [session.tenantId],
    )
    const members = res.rows.map((r, idx) => ({
      code: `MBR-${String(idx + 1).padStart(4, '0')}`,
      id: r.member_id,
      name: r.display_name ?? r.email.split('@')[0] ?? 'Member',
      email: r.email,
      role: r.role.toUpperCase(),
      status: r.status.toUpperCase(),
      isCurrentUser: r.user_id === session.userId,
    }))
    const self = members.find((m) => m.isCurrentUser)
    return {
      actorRole: self?.role ?? 'OWNER',
      seatLimit: 5,
      activeSeats: members.filter((m) => m.status === 'ACTIVE').length,
      members,
      invites: [],
    }
  })

  return NextResponse.json(payload)
}

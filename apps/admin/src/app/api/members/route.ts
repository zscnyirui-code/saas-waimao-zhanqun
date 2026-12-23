import { NextResponse } from 'next/server'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  const session = await currentSession()
  if (!session) return NextResponse.json({ code: 'unauthenticated' }, { status: 401 })
  if (!process.env.DATABASE_URL?.trim()) return NextResponse.json({ code: 'unconnected' }, { status: 503 })

  const db = await getDb()
  const payload = await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const res = await tx.query<{
      member_id: string
      user_id: string
      role: string
      status: string
      email: string | null
      display_name: string
    }>(
      `SELECT m.id::text AS member_id, m.user_id::text AS user_id, m.role, m.status, ua.email, ua.display_name
       FROM membership m
       JOIN user_account ua ON ua.id = m.user_id
       WHERE m.tenant_id = $1::uuid
       ORDER BY m.created_at ASC`,
      [session.tenantId],
    )
    const callerRow = res.rows.find((r) => r.user_id === session.userId && r.status.toUpperCase() === 'ACTIVE')
    if (!callerRow) {
      return null
    }
    const members = res.rows.map((r, idx) => {
      const emailStr = r.email ?? ''
      return {
        code: `MBR-${String(idx + 1).padStart(4, '0')}`,
        id: r.member_id,
        name: r.display_name || emailStr.split('@')[0] || 'Member',
        email: emailStr,
        role: r.role.toUpperCase(),
        status: r.status.toUpperCase(),
        isCurrentUser: r.user_id === session.userId,
      }
    })
    return {
      actorRole: callerRow.role.toUpperCase(),
      seatLimit: 5,
      activeSeats: members.filter((m) => m.status === 'ACTIVE').length,
      members,
      invites: [],
    }
  })

  if (!payload) {
    return NextResponse.json({ code: 'forbidden' }, { status: 403, headers: { 'Cache-Control': 'private, no-store' } })
  }

  return NextResponse.json(payload, { headers: { 'Cache-Control': 'private, no-store' } })
}

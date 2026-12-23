import { NextResponse } from 'next/server'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'

const PAGE_EDIT_ROLES = new Set(['OWNER', 'ADMIN', 'EDITOR'])

function normalizePagesActorRole(dbRole: string): 'owner' | 'admin' | 'member' | 'viewer' {
  const upper = dbRole.toUpperCase()
  if (upper === 'OWNER') return 'owner'
  if (upper === 'ADMIN') return 'admin'
  if (upper === 'VIEWER') return 'viewer'
  return 'member'
}

export async function GET(): Promise<Response> {
  const session = await currentSession()
  if (!session) return NextResponse.json({ code: 'unauthenticated' }, { status: 401 })
  if (!process.env.DATABASE_URL?.trim()) return NextResponse.json({ code: 'unconnected' }, { status: 503 })

  const db = await getDb()
  const payload = await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const memberRes = await tx.query<{ role: string }>(
      `SELECT role FROM membership
        WHERE tenant_id = $1::uuid AND user_id = $2::uuid AND status = 'ACTIVE'
        LIMIT 1`,
      [session.tenantId, session.userId],
    )
    const callerRoleRaw = memberRes.rows[0]?.role
    if (!callerRoleRaw) {
      return null
    }
    const actorRole = normalizePagesActorRole(callerRoleRaw)
    const canEditPages = PAGE_EDIT_ROLES.has(callerRoleRaw.toUpperCase())

    const siteRes = await tx.query<{ id: string; default_locale: string }>(
      'SELECT id::text AS id, default_locale FROM site WHERE tenant_id = $1::uuid ORDER BY created_at ASC LIMIT 1',
      [session.tenantId],
    )
    const site = siteRes.rows[0]
    if (!site) {
      return { actorRole, canEditPages, pages: [] }
    }
    const pagesRes = await tx.query<{
      id: string
      route: string
      page_type: string
      status: string
      updated_at: Date | string
    }>(
      'SELECT id::text AS id, route, page_type, status, updated_at FROM page WHERE tenant_id = $1::uuid AND site_id = $2::uuid ORDER BY updated_at DESC LIMIT 50',
      [session.tenantId, site.id],
    )
    return {
      actorRole,
      canEditPages,
      pages: pagesRes.rows.map((p) => ({
        id: p.id,
        pageId: `PG-${p.id.slice(0, 8).toUpperCase()}`,
        slug: p.route,
        route: p.route,
        pageType: p.page_type,
        locale: site.default_locale,
        status: p.status,
        updatedAtIso: p.updated_at instanceof Date ? p.updated_at.toISOString() : String(p.updated_at),
      })),
    }
  })

  if (!payload) {
    return NextResponse.json({ code: 'forbidden' }, { status: 403, headers: { 'Cache-Control': 'private, no-store' } })
  }

  return NextResponse.json(payload, { headers: { 'Cache-Control': 'private, no-store' } })
}

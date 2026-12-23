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
    const siteRes = await tx.query<{ id: string; default_locale: string }>(
      'SELECT id, default_locale FROM site WHERE tenant_id = $1::uuid ORDER BY created_at ASC LIMIT 1',
      [session.tenantId],
    )
    const site = siteRes.rows[0]
    if (!site) {
      return { actorRole: 'owner', canEditPages: true, pages: [] }
    }
    const pagesRes = await tx.query<{
      id: string
      route: string
      page_type: string
      status: string
      updated_at: Date | string
    }>('SELECT id, route, page_type, status, updated_at FROM page WHERE tenant_id = $1::uuid AND site_id = $2::uuid ORDER BY updated_at DESC LIMIT 50', [
      session.tenantId,
      site.id,
    ])
    return {
      actorRole: 'owner',
      canEditPages: true,
      pages: pagesRes.rows.map((p) => ({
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

  return NextResponse.json(payload)
}

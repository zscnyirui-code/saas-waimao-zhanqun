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
    const siteRes = await tx.query<{ id: string; theme_id: string | null }>(
      'SELECT id, theme_id FROM site WHERE tenant_id = $1 ORDER BY created_at ASC LIMIT 1',
      [session.tenantId],
    )
    const site = siteRes.rows[0]
    if (!site) {
      return { actorRole: 'owner', canEditPages: true, pages: [] }
    }
    const pagesRes = await tx.query<{
      id: string
      slug: string
      locale: string
      status: string
      updated_at: Date | string
    }>('SELECT id, slug, locale, status, updated_at FROM site_page WHERE tenant_id = $1 AND site_id = $2 ORDER BY updated_at DESC LIMIT 50', [
      session.tenantId,
      site.id,
    ])
    return {
      actorRole: 'owner',
      canEditPages: true,
      themeId: site.theme_id ?? 'classic-b2b',
      pages: pagesRes.rows.map((p) => ({
        pageId: `PG-${p.id.slice(0, 8).toUpperCase()}`,
        slug: p.slug,
        locale: p.locale,
        status: p.status,
        updatedAtIso: p.updated_at instanceof Date ? p.updated_at.toISOString() : String(p.updated_at),
      })),
    }
  })

  return NextResponse.json(payload)
}

import { normalizeStoredPage } from '@platform/sitespec'
import { NextResponse } from 'next/server'
import { readLivePageRootMeta } from '@/app/api/seo/_lib/live-page-meta'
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
    const memberRes = await tx.query<{ role: string; can_edit: boolean }>(
      `SELECT m.role,app_member_can(m.tenant_id,'page.edit','write') AS can_edit FROM membership m JOIN tenant t ON t.id=m.tenant_id
        WHERE m.tenant_id=$1::uuid AND m.user_id=$2::uuid AND m.status='ACTIVE' AND t.status IN ('ONBOARDING','ACTIVE')
          AND app_member_can(m.tenant_id,'page.edit','read') LIMIT 1`,
      [session.tenantId, session.userId],
    )
    const callerRoleRaw = memberRes.rows[0]?.role
    if (!callerRoleRaw) {
      return null
    }
    const actorRole = normalizePagesActorRole(callerRoleRaw)
    const canEditPages = PAGE_EDIT_ROLES.has(callerRoleRaw.toUpperCase()) && memberRes.rows[0]?.can_edit === true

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
      draft_version: number
      page: { root?: unknown } | null
      image_key: string | null
    }>(
      `SELECT p.id::text AS id,p.route,p.page_type,p.status,p.updated_at,p.draft_version,
              p.draft_data #> ARRAY['locales',$3] AS page, a.storage_key AS image_key
         FROM page p LEFT JOIN asset a ON a.tenant_id=p.tenant_id AND a.kind='IMAGE'
           AND a.id::text=(p.draft_data #>> ARRAY['locales',$3,'root','props','ogImage','assetId'])
        WHERE p.tenant_id=$1::uuid AND p.site_id=$2::uuid ORDER BY p.updated_at DESC,p.id LIMIT 50`,
      [session.tenantId, site.id, site.default_locale],
    )
    return {
      actorRole,
      canEditPages,
      siteId: site.id,
      pages: pagesRes.rows.map((p) => {
        const meta = readLivePageRootMeta(normalizeStoredPage(p.page)?.root, p.image_key)
        return {
          id: p.id,
          pageId: `PG-${p.id.slice(0, 8).toUpperCase()}`,
          slug: p.route,
          route: p.route,
          pageType: p.page_type,
          locale: site.default_locale,
          status: p.status,
          draftVersion: p.draft_version,
          ...(meta ? { title: meta.title, meta } : {}),
          updatedAtIso: p.updated_at instanceof Date ? p.updated_at.toISOString() : String(p.updated_at),
        }
      }),
    }
  })

  if (!payload) {
    return NextResponse.json({ code: 'forbidden' }, { status: 403, headers: { 'Cache-Control': 'private, no-store' } })
  }

  return NextResponse.json(payload, { headers: { 'Cache-Control': 'private, no-store' } })
}

import { normalizeStoredPage } from '@platform/sitespec'
import { NextResponse } from 'next/server'
import { readLivePageRootMeta } from '@/app/api/seo/_lib/live-page-meta'
import { getDb } from '@/server/db'
import { readLiveSite } from '@/server/live-site-pages'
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

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function extractLocaleKeys(rawLocalesObj: unknown): string[] {
  if (!isPlainObject(rawLocalesObj)) return []
  const keys: string[] = []
  for (const [k, v] of Object.entries(rawLocalesObj)) {
    const trimmed = k.trim()
    if (trimmed && isPlainObject(v)) {
      keys.push(trimmed)
    }
  }
  return keys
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

    const siteRes = await tx.query<{
      id: string
      default_locale: string
      locales: string[] | null
      current_release_id: string | null
      theme_id: string | null
      primary_host: string | null
    }>(
      `SELECT id::text AS id,
              default_locale,
              locales,
              current_release_id::text AS current_release_id,
              settings -> 'theme' ->> 'id' AS theme_id,
              (SELECT d.hostname FROM site_domain d WHERE d.tenant_id = site.tenant_id AND d.status = 'ACTIVE' AND d.is_primary LIMIT 1) AS primary_host
         FROM site WHERE tenant_id = $1::uuid ORDER BY created_at ASC LIMIT 1`,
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
      draft_locales: Record<string, unknown> | null
      image_key: string | null
    }>(
      `SELECT p.id::text AS id,p.route,p.page_type,p.status,p.updated_at,p.draft_version,
              p.draft_data #> ARRAY['locales',$3] AS page,
              p.draft_data -> 'locales' AS draft_locales,
              a.storage_key AS image_key
         FROM page p LEFT JOIN asset a ON a.tenant_id=p.tenant_id AND a.kind='IMAGE'
           AND a.id::text=(p.draft_data #>> ARRAY['locales',$3,'root','props','ogImage','assetId'])
        WHERE p.tenant_id=$1::uuid AND p.site_id=$2::uuid ORDER BY p.updated_at DESC,p.id LIMIT 50`,
      [session.tenantId, site.id, site.default_locale],
    )
    const live = await readLiveSite(tx, session.tenantId)

    const liveLocalesByPageId = new Map<string, Set<string>>()
    const liveLocalesByRoute = new Map<string, Set<string>>()
    const addLiveLocaleForPage = (pageId: string | null | undefined, route: string | null | undefined, localeCode: string) => {
      const cleanLocale = localeCode.trim()
      if (!cleanLocale) return
      if (pageId) {
        let s = liveLocalesByPageId.get(pageId)
        if (!s) {
          s = new Set()
          liveLocalesByPageId.set(pageId, s)
        }
        s.add(cleanLocale)
      }
      if (route) {
        let rs = liveLocalesByRoute.get(route)
        if (!rs) {
          rs = new Set()
          liveLocalesByRoute.set(route, rs)
        }
        rs.add(cleanLocale)
      }
    }

    if (live && site.current_release_id) {
      const relPagesRes = await tx.query<{ page_id: string; route: string; release_locales: unknown }>(
        `SELECT rp.page_id::text AS page_id, rp.route, pv.data -> 'locales' AS release_locales
           FROM release_page rp
           JOIN page_version pv ON pv.tenant_id = rp.tenant_id AND pv.page_id = rp.page_id AND pv.id = rp.page_version_id
          WHERE rp.tenant_id = $1::uuid
            AND rp.release_id = $2::uuid`,
        [session.tenantId, site.current_release_id],
      )
      for (const rp of relPagesRes.rows) {
        for (const loc of extractLocaleKeys(rp.release_locales)) {
          addLiveLocaleForPage(rp.page_id, rp.route, loc)
        }
      }

      const specRes = await tx.query<{ spec_pages: unknown; spec_locales: unknown }>(
        `SELECT v.spec -> 'pages' AS spec_pages, v.spec -> 'locales' AS spec_locales
           FROM site_release r
           JOIN site_spec_version v ON v.tenant_id = r.tenant_id AND v.id = r.spec_version_id
          WHERE r.tenant_id = $1::uuid
            AND r.site_id = $2::uuid
            AND r.id = $3::uuid
            AND r.status = 'LIVE'
          LIMIT 1`,
        [session.tenantId, site.id, site.current_release_id],
      )
      const rawSpecPages = specRes.rows[0]?.spec_pages
      if (Array.isArray(rawSpecPages)) {
        for (const sp of rawSpecPages) {
          if (!isPlainObject(sp)) continue
          const spId = typeof sp.id === 'string' ? sp.id : null
          const spRoute = typeof sp.route === 'string' ? sp.route : null
          const spLocaleKeys = extractLocaleKeys(sp.locales)
          if (spLocaleKeys.length > 0) {
            for (const loc of spLocaleKeys) {
              addLiveLocaleForPage(spId, spRoute, loc)
            }
          } else if (typeof sp.locale === 'string' && sp.locale.trim()) {
            addLiveLocaleForPage(spId, spRoute, sp.locale)
          } else if (spId || spRoute) {
            addLiveLocaleForPage(spId, spRoute, site.default_locale)
          }
        }
      }
    }

    const livePathSet = new Set((live?.pages ?? []).map((lp) => lp.path))
    const siteConfiguredLocales = Array.from(
      new Set([site.default_locale, ...(Array.isArray(site.locales) ? site.locales : [])].map((l) => l.trim()).filter(Boolean)),
    )

    const statusOf = (p: { id: string; updated_at: Date | string }) => {
      if (!live?.pages.some((l) => l.pageId === p.id)) return 'DRAFT'
      return new Date(p.updated_at) > live.publishedAt ? 'HAS_UNPUBLISHED_CHANGES' : 'PUBLISHED'
    }
    const statuses = new Map(pagesRes.rows.map((p) => [p.id, statusOf(p)]))

    const computePageLocaleCoverage = (p: {
      id: string
      route: string
      updated_at: Date | string
      draft_locales: Record<string, unknown> | null
    }): Array<{ readonly locale: string; readonly status: 'UP_TO_DATE' | 'STALE' | 'DRAFT' }> => {
      const draftKeys = extractLocaleKeys(p.draft_locales)
      const draftKeySet = new Set(draftKeys)
      const liveSet = new Set<string>([...(liveLocalesByPageId.get(p.id) ?? []), ...(liveLocalesByRoute.get(p.route) ?? [])])
      if (live) {
        if (live.pages.some((lp) => lp.pageId === p.id || lp.path === p.route)) {
          liveSet.add(site.default_locale)
        }
        for (const loc of siteConfiguredLocales) {
          if (loc === site.default_locale) continue
          const localizedPath = p.route === '/' ? `/${loc}` : `/${loc}${p.route}`
          if (livePathSet.has(localizedPath)) {
            liveSet.add(loc)
          }
        }
      }

      const orderedLocales = Array.from(new Set([...siteConfiguredLocales, ...draftKeys, ...liveSet]))
      const hasNewerDraft = Boolean(live && new Date(p.updated_at) > live.publishedAt)

      return orderedLocales.map((loc) => {
        if (live && liveSet.has(loc)) {
          return {
            locale: loc,
            status: hasNewerDraft && draftKeySet.has(loc) ? 'STALE' : 'UP_TO_DATE',
          }
        }
        return {
          locale: loc,
          status: 'DRAFT',
        }
      })
    }

    return {
      actorRole,
      canEditPages,
      siteId: site.id,
      site: {
        id: site.id,
        themeId: site.theme_id,
        liveVersion: live?.version ?? 'unpublished',
        pendingDraftCount: [...statuses.values()].filter((v) => v !== 'PUBLISHED').length,
        primaryDomainStatus: site.primary_host ? 'active' : 'unbound',
        primaryDomainHost: site.primary_host,
        latestQaStatus: live?.qaStatus ?? 'none',
      },
      livePages: live?.pages.map(({ url, path }) => ({ url, path })) ?? [],
      pages: pagesRes.rows.map((p) => {
        const meta = readLivePageRootMeta(normalizeStoredPage(p.page)?.root, p.image_key)
        return {
          id: p.id,
          pageId: `PG-${p.id.slice(0, 8).toUpperCase()}`,
          slug: p.route,
          route: p.route,
          pageType: p.page_type,
          locale: site.default_locale,
          locales: computePageLocaleCoverage(p),
          status: statuses.get(p.id),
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

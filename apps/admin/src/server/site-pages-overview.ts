import type { Db } from '@platform/db'
import { normalizeStoredDocument, normalizeStoredPage } from '@platform/sitespec'
import { isValidUuid } from '@/server/api-http'
import type { AdminSession } from '@/server/session'

const RAW_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi

export type SitePagePublishState = 'published' | 'modified' | 'draft'

export interface SitePageOverviewItem {
  readonly id: string
  readonly title: string
  readonly route: string
  readonly pageType: string
  readonly publishState: SitePagePublishState
  readonly locales: readonly string[]
}

export interface SitePagesOverviewData {
  readonly hasSite: boolean
  readonly sitePublished: boolean
  readonly pages: readonly SitePageOverviewItem[]
}

interface SiteRow {
  readonly id: string
  readonly default_locale: string
  readonly locales: string[] | null
  readonly status: string
  readonly current_release_id: string | null
}

interface PageRow {
  readonly id: string
  readonly route: string
  readonly page_type: string
  readonly status: string
  readonly draft_version: number
  readonly draft_data: unknown
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function stripAnyUuid(text: string, fallback: string): string {
  const cleaned = text.replace(RAW_UUID_RE, '').replace(/\s+/g, ' ').trim()
  return cleaned.length > 0 ? cleaned : fallback
}

function extractPageTitleAndLocales(
  draftData: unknown,
  preferredLocales: readonly string[],
  fallbackRoute: string,
): { readonly title: string; readonly locales: readonly string[] } {
  const normalizedDoc = normalizeStoredDocument(draftData)
  const localesMap = isRecord(normalizedDoc) && isRecord(normalizedDoc.locales) ? normalizedDoc.locales : {}
  const availableLocales = Object.keys(localesMap).filter((code) => isRecord(localesMap[code]))

  const candidateOrder = [...new Set([...preferredLocales, ...availableLocales])]
  for (const code of candidateOrder) {
    const rawLocaleDoc = localesMap[code]
    if (!isRecord(rawLocaleDoc)) continue
    const page = normalizeStoredPage(rawLocaleDoc)
    const rootObj = isRecord(page) && isRecord(page.root) ? page.root : null
    const propsObj = rootObj && isRecord(rootObj.props) ? rootObj.props : null
    const rawTitle = typeof propsObj?.title === 'string' ? propsObj.title.trim() : ''
    if (rawTitle.length > 0) {
      return {
        title: stripAnyUuid(rawTitle, stripAnyUuid(fallbackRoute, '/')),
        locales: availableLocales,
      }
    }
  }

  return {
    title: stripAnyUuid(fallbackRoute, '/'),
    locales: availableLocales,
  }
}

function resolvePublishState(row: PageRow, sitePublished: boolean): SitePagePublishState {
  if (row.status === 'PUBLISHED') {
    return 'published'
  }
  if (sitePublished) {
    return 'modified'
  }
  return 'draft'
}

export async function loadSitePagesOverview(db: Db, session: AdminSession, uiLocale: 'en' | 'zh-CN'): Promise<SitePagesOverviewData> {
  if (!isValidUuid(session.tenantId) || !isValidUuid(session.userId)) {
    return { hasSite: false, sitePublished: false, pages: [] }
  }

  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const { rows: siteRows } = await tx.query<SiteRow>(
      `SELECT id::text AS id, default_locale, locales, status, current_release_id::text AS current_release_id
       FROM site
       WHERE tenant_id = $1::uuid
       ORDER BY created_at ASC
       LIMIT 1`,
      [session.tenantId],
    )
    const site = siteRows[0]
    if (!site) {
      return { hasSite: false, sitePublished: false, pages: [] }
    }

    const sitePublished = Boolean(site.current_release_id)
    const { rows: pageRows } = await tx.query<PageRow>(
      `SELECT id::text AS id, route, page_type, status, draft_version, draft_data
       FROM page
       WHERE tenant_id = $1::uuid AND site_id = $2::uuid
       ORDER BY CASE WHEN route = '/' THEN 0 ELSE 1 END, route ASC`,
      [session.tenantId, site.id],
    )

    const preferredLocales = [uiLocale, site.default_locale || 'en', 'en', 'zh-CN']
    const pages: SitePageOverviewItem[] = pageRows.map((row) => {
      const safeRoute = stripAnyUuid(row.route, '/')
      const { title, locales } = extractPageTitleAndLocales(row.draft_data, preferredLocales, safeRoute)
      return {
        id: row.id,
        title,
        route: safeRoute,
        pageType: row.page_type,
        publishState: resolvePublishState(row, sitePublished),
        locales,
      }
    })

    return {
      hasSite: true,
      sitePublished,
      pages,
    }
  })
}

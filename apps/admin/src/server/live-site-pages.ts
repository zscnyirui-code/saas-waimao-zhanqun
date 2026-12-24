// /site/pages/live (#120): what buyers can open right now, read from the release that is live, not from drafts.
import type { Tx } from '@platform/db'
import { readTenantStorefrontInfo } from './marketing-evidence'
import { resolveEffectiveStorefrontPublishTarget } from './merchant-site-compile'

export interface LiveSitePage {
  readonly url: string
  readonly path: string
  /** set for pages that have a draft in the editor */
  readonly pageId: string | null
}

export interface LiveSite {
  readonly version: number
  readonly publishedAt: Date
  readonly qaStatus: string | null
  readonly pages: readonly LiveSitePage[]
}

interface SpecPage {
  readonly id?: string
  readonly route?: string
  readonly type?: string
}

async function sitemapUrls(tenantId: string, releaseId: string): Promise<string[]> {
  const target = resolveEffectiveStorefrontPublishTarget()
  // where the publish target writes a release's files; site_release.storage_prefix does not name that folder
  const path = `releases/${tenantId}/${releaseId}/sitemap.xml`
  const read = target?.storage?.getObject ? await target.storage.getObject({ tenantId, path }) : await target?.siteEngine.readObject?.({ tenantId, path })
  if (!read) return []
  return [...new TextDecoder().decode(read.body).matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => String(m[1]).replaceAll('&amp;', '&'))
}

export async function readLiveSite(tx: Tx, tenantId: string): Promise<LiveSite | null> {
  const live = (
    await tx.query<{
      version: number
      published_at: Date
      release_id: string
      qa_status: string | null
      spec_pages: SpecPage[]
    }>(
      `SELECT v.version::int AS version, r.published_at, r.id::text AS release_id, q.status AS qa_status,
              v.spec -> 'pages' AS spec_pages
         FROM site s
         JOIN site_release r ON r.tenant_id = s.tenant_id AND r.site_id = s.id AND r.id = s.current_release_id AND r.status = 'LIVE'
         JOIN site_spec_version v ON v.tenant_id = r.tenant_id AND v.id = r.spec_version_id
         LEFT JOIN qa_report q ON q.tenant_id = r.tenant_id AND q.id = r.qa_report_id
        WHERE s.tenant_id = $1::uuid ORDER BY s.created_at LIMIT 1`,
      [tenantId],
    )
  ).rows[0]
  if (!live) return null

  const { siteBaseUrl } = await readTenantStorefrontInfo(tx, tenantId)
  const pages = new Map<string, string | null>()
  for (const page of live.spec_pages) {
    if (page.type !== 'NOT_FOUND' && page.route && !page.route.includes(':slug')) pages.set(page.route, page.id ?? null)
  }
  // other languages, legal and product pages are generated at publish time: the published sitemap lists them
  for (const url of await sitemapUrls(tenantId, live.release_id)) {
    const route = new URL(url).pathname.replace(/(.)\/+$/, '$1')
    if (!pages.has(route)) pages.set(route, null)
  }

  return {
    version: live.version,
    publishedAt: live.published_at,
    qaStatus: live.qa_status,
    pages: [...pages].sort(([a], [b]) => a.localeCompare(b)).map(([path, pageId]) => ({ path, pageId, url: `${siteBaseUrl}${path}` })),
  }
}

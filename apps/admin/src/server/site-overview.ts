// /site 总览读取的真实站点状态：公开地址、是否已上线、最近一次发布、发布后改过的页面数
import type { Db } from '@platform/db'
import { PAGE_TEMPLATE_VERSION } from '@platform/renderer'
import { resolveEffectiveStorefrontPublishTarget } from '@/server/merchant-site-compile'
import type { AdminSession } from '@/server/session'
import { liveNoindexSinceVerification } from '@/server/site-noindex'

export interface SiteOverview {
  readonly hostname: string | null
  readonly customHostname: string | null
  readonly live: { readonly version: number; readonly publishedAt: Date } | null
  readonly pageCount: number
  readonly changedSincePublish: number
  /** The live pages were published with older page templates and need publishing again */
  readonly outdatedTemplates: boolean
  /** Verified since the live version was published: it still tells search engines not to list it */
  readonly noindexSinceVerification: boolean
  /** The platform has the public site frozen or offline */
  readonly offline: boolean
}

export async function loadSiteOverview(db: Db, session: AdminSession): Promise<SiteOverview | null> {
  const row = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const res = await tx.query<{
      slug: string
      custom_hostname: string | null
      version: number | null
      published_at: Date | null
      page_count: number
      changed_count: number
      offline: boolean
      page_templates: string | null
    }>(
      `SELECT t.slug,
              (t.status = 'SUSPENDED' OR t.site_status IN ('FROZEN', 'OFFLINE')) AS offline,
              (SELECT d.hostname FROM site_domain d WHERE d.tenant_id = s.tenant_id AND d.status = 'ACTIVE'
                ORDER BY d.is_primary DESC, d.created_at LIMIT 1) AS custom_hostname,
              v.version,
              v.spec ->> 'pageTemplates' AS page_templates,
              r.published_at,
              (SELECT count(*)::int FROM page p WHERE p.tenant_id = s.tenant_id AND p.site_id = s.id) AS page_count,
              (SELECT count(*)::int FROM page p WHERE p.tenant_id = s.tenant_id AND p.site_id = s.id AND p.updated_at > r.published_at) AS changed_count
         FROM site s
         JOIN tenant t ON t.id = s.tenant_id
         LEFT JOIN site_release r ON r.tenant_id = s.tenant_id AND r.id = s.current_release_id AND r.status = 'LIVE'
         LEFT JOIN site_spec_version v ON v.tenant_id = r.tenant_id AND v.id = r.spec_version_id
        WHERE s.tenant_id = app_tenant_id()`,
    )
    return res.rows[0] ? { ...res.rows[0], noindex_stale: await liveNoindexSinceVerification(tx) } : undefined
  })
  if (!row) return null

  // Same host name the publish step routes to (compileAndCutoverStorefrontRelease)
  const target = resolveEffectiveStorefrontPublishTarget()
  const label = target?.siteEngine.validatePlatformSubdomain(row.slug).allowed ? row.slug : `merchant-${session.tenantId.slice(0, 8)}`

  return {
    hostname: target ? target.siteEngine.allocatePlatformSubdomain(session.tenantId, label) : null,
    customHostname: row.custom_hostname,
    live: row.published_at ? { version: row.version ?? 1, publishedAt: row.published_at } : null,
    pageCount: row.page_count,
    changedSincePublish: row.changed_count,
    offline: row.offline,
    noindexSinceVerification: row.noindex_stale && !row.offline,
    outdatedTemplates: Boolean(row.published_at) && Number(row.page_templates ?? 0) < PAGE_TEMPLATE_VERSION,
  }
}

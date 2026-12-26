import type { Db, Tx } from '@platform/db'
import type { AdminSession } from './session'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface HomeRecentInquiryItem {
  readonly id: string
  readonly buyerName: string
  readonly buyerCompany: string | null
  readonly buyerCountry: string | null
  readonly subject: string
  readonly channel: string
  readonly createdAtIso: string
}

export interface AdminHomeLiveSnapshot {
  readonly connected: true
  readonly isZeroDataTenant: boolean
  readonly stats: {
    readonly inquiries7d: number
    readonly conversionPct: string
    readonly quotesSentCount: number
    readonly uniqueVisitors7d: number
  }
  readonly todos: {
    readonly unrepliedInquiries: number
    readonly factsToConfirm: number
    readonly postsToConfirm: number
    readonly qaFailures: number
    readonly expiring: number
  }
  readonly automation: {
    readonly activeGrantsCount: number
    readonly socialAccountsCount: number
    readonly scheduledPostsCount: number
  }
  readonly site: {
    readonly hasSite: boolean
    readonly siteStatus: string
    readonly defaultLocale: string
    readonly primaryHostname: string | null
    readonly liveReleaseCount: number
    readonly productCount: number
  }
  readonly recentInquiries: readonly HomeRecentInquiryItem[]
  /** C2-06: material the site leaves out until the merchant supplies it */
  readonly materialGaps: readonly MaterialGap[]
}

export type MaterialGap = 'productPhotos' | 'factoryPhotos' | 'certificates'

let spSeq = 0
async function safeQuery<T>(tx: Tx, sql: string, params: unknown[], fallback: T, mapRows: (rows: Record<string, unknown>[]) => T): Promise<T> {
  const sp = `sp_home_${++spSeq}`
  await tx.query(`SAVEPOINT ${sp}`)
  try {
    const res = await tx.query<Record<string, unknown>>(sql, params)
    await tx.query(`RELEASE SAVEPOINT ${sp}`)
    return mapRows(res.rows)
  } catch {
    await tx.query(`ROLLBACK TO SAVEPOINT ${sp}`)
    return fallback
  }
}

export function canQueryAdminTenantBusinessData(session: AdminSession | null | undefined, roles: readonly string[]): session is AdminSession {
  if (!session) return false
  if (!UUID_RE.test(session.tenantId) || !UUID_RE.test(session.userId)) return false
  return roles.includes('app_user')
}

export async function loadAdminHomeLiveSnapshot(db: Db, session: AdminSession): Promise<AdminHomeLiveSnapshot | null> {
  try {
    return await db.asTenant({ tenantId: session.tenantId, userId: session.userId }, async (tx) => {
      const memberOk = await safeQuery(
        tx,
        "SELECT 1 FROM membership WHERE tenant_id = $1 AND user_id = $2 AND status = 'ACTIVE' LIMIT 1",
        [session.tenantId, session.userId],
        false,
        (rows) => rows.length > 0,
      )
      if (!memberOk) return null

      const inquiryCounts = await safeQuery(
        tx,
        `SELECT
           count(*) FILTER (WHERE created_at >= now() - interval '7 days')::int AS inq_7d,
           count(*)::int AS inq_all,
           count(*) FILTER (WHERE NOT EXISTS (
             SELECT 1 FROM inquiry_event e WHERE e.tenant_id = inquiry.tenant_id AND e.inquiry_id = inquiry.id AND e.type IN ('REPLIED', 'ARCHIVED')
           ))::int AS unreplied
         FROM inquiry
         WHERE tenant_id = $1`,
        [session.tenantId],
        { inq7d: 0, inqAll: 0, unreplied: 0 },
        (rows) => ({
          inq7d: Number(rows[0]?.inq_7d ?? 0),
          inqAll: Number(rows[0]?.inq_all ?? 0),
          unreplied: Number(rows[0]?.unreplied ?? 0),
        }),
      )

      const factsDraft = await safeQuery(tx, "SELECT count(*)::int AS c FROM fact WHERE tenant_id = $1 AND status = 'DRAFT'", [session.tenantId], 0, (rows) =>
        Number(rows[0]?.c ?? 0),
      )

      const factsExpiring = await safeQuery(
        tx,
        "SELECT count(*)::int AS c FROM fact WHERE tenant_id = $1 AND status = 'CONFIRMED' AND valid_until IS NOT NULL AND valid_until <= current_date + 30",
        [session.tenantId],
        0,
        (rows) => Number(rows[0]?.c ?? 0),
      )

      const postsPending = await safeQuery(
        tx,
        "SELECT count(*)::int AS c FROM social_post WHERE tenant_id = $1 AND publish_at >= now() - interval '7 days'",
        [session.tenantId],
        0,
        (rows) => Number(rows[0]?.c ?? 0),
      )

      const quotesSent = await safeQuery(tx, 'SELECT count(*)::int AS c FROM quote WHERE tenant_id = $1', [session.tenantId], 0, (rows) =>
        Number(rows[0]?.c ?? 0),
      )

      const visitors7d = await safeQuery(
        tx,
        "SELECT count(*)::int AS c FROM analytics_event WHERE tenant_id = $1 AND occurred_at >= now() - interval '7 days'",
        [session.tenantId],
        0,
        (rows) => Number(rows[0]?.c ?? 0),
      )

      const qaFailures = await safeQuery(
        tx,
        "SELECT count(*)::int AS c FROM site_release WHERE tenant_id = $1 AND status = 'FAILED'",
        [session.tenantId],
        0,
        (rows) => Number(rows[0]?.c ?? 0),
      )

      const automation = await safeQuery(
        tx,
        `SELECT
           (SELECT count(*)::int FROM autopilot_grant g WHERE g.tenant_id = $1 AND g.revoked_at IS NULL) AS grants,
           (SELECT count(*)::int FROM social_account a WHERE a.tenant_id = $1 AND a.status = 'ACTIVE') AS accounts`,
        [session.tenantId],
        { grants: 0, accounts: 0 },
        (rows) => ({
          grants: Number(rows[0]?.grants ?? 0),
          accounts: Number(rows[0]?.accounts ?? 0),
        }),
      )

      const siteInfo = await safeQuery(
        tx,
        `SELECT
           s.status,
           s.default_locale,
           (SELECT d.hostname FROM site_domain d WHERE d.tenant_id = $1 ORDER BY d.is_primary DESC, d.created_at ASC LIMIT 1) AS hostname,
           (SELECT count(*)::int FROM site_release r WHERE r.tenant_id = $1 AND r.status = 'LIVE') AS live_releases,
           (SELECT count(*)::int FROM product p WHERE p.tenant_id = $1) AS product_count
         FROM site s
         WHERE s.tenant_id = $1
         LIMIT 1`,
        [session.tenantId],
        {
          hasSite: false,
          siteStatus: 'DRAFT',
          defaultLocale: 'en',
          primaryHostname: null as string | null,
          liveReleaseCount: 0,
          productCount: 0,
        },
        (rows) =>
          rows[0]
            ? {
                hasSite: true,
                siteStatus: String(rows[0].status ?? 'DRAFT'),
                defaultLocale: String(rows[0].default_locale ?? 'en'),
                primaryHostname: typeof rows[0].hostname === 'string' ? rows[0].hostname : null,
                liveReleaseCount: Number(rows[0].live_releases ?? 0),
                productCount: Number(rows[0].product_count ?? 0),
              }
            : {
                hasSite: false,
                siteStatus: 'DRAFT',
                defaultLocale: 'en',
                primaryHostname: null,
                liveReleaseCount: 0,
                productCount: 0,
              },
      )

      // a failed count claims no gap
      const materialGaps = await safeQuery<readonly MaterialGap[]>(
        tx,
        `SELECT
           EXISTS (SELECT 1 FROM product p WHERE p.tenant_id = $1 AND p.status = 'ACTIVE'
                     AND NOT EXISTS (SELECT 1 FROM product_asset pa WHERE pa.tenant_id = p.tenant_id AND pa.product_id = p.id)) AS "productPhotos",
           NOT EXISTS (SELECT 1 FROM asset a JOIN source_file sf ON sf.tenant_id = a.tenant_id AND sf.id = a.source_file_id
                        WHERE a.tenant_id = $1 AND a.origin = 'UPLOADED' AND sf.category = 'FACTORY_PHOTO') AS "factoryPhotos",
           NOT EXISTS (SELECT 1 FROM certificate c WHERE c.tenant_id = $1) AS "certificates"`,
        [session.tenantId],
        [],
        (rows) => (['productPhotos', 'factoryPhotos', 'certificates'] as const).filter((gap) => rows[0]?.[gap] === true),
      )

      const recentInquiries = await safeQuery<readonly HomeRecentInquiryItem[]>(
        tx,
        `SELECT id, buyer_name, buyer_company, buyer_country, subject, message, channel, created_at
         FROM inquiry
         WHERE tenant_id = $1
         ORDER BY created_at DESC
         LIMIT 5`,
        [session.tenantId],
        [],
        (rows) =>
          rows.map((r) => ({
            id: String(r.id),
            buyerName: typeof r.buyer_name === 'string' && r.buyer_name.trim() ? r.buyer_name.trim() : 'Overseas Buyer',
            buyerCompany: typeof r.buyer_company === 'string' && r.buyer_company.trim() ? r.buyer_company.trim() : null,
            buyerCountry: typeof r.buyer_country === 'string' && r.buyer_country.trim() ? r.buyer_country.trim() : null,
            subject: typeof r.subject === 'string' && r.subject.trim() ? r.subject.trim() : String(r.message ?? '').slice(0, 72) || 'RFQ Inquiry',
            channel: String(r.channel ?? 'WEB_FORM'),
            createdAtIso: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at ?? ''),
          })),
      )

      const convPct =
        visitors7d > 0
          ? `${Math.min(100, (inquiryCounts.inq7d / visitors7d) * 100).toFixed(1)}%`
          : inquiryCounts.inqAll > 0 && quotesSent > 0
            ? `${Math.min(100, (quotesSent / inquiryCounts.inqAll) * 100).toFixed(1)}%`
            : '0.0%'

      return {
        connected: true,
        isZeroDataTenant: siteInfo.productCount === 0 && inquiryCounts.inqAll === 0 && factsDraft === 0,
        stats: {
          inquiries7d: inquiryCounts.inq7d,
          conversionPct: convPct,
          quotesSentCount: quotesSent,
          uniqueVisitors7d: visitors7d,
        },
        todos: {
          unrepliedInquiries: inquiryCounts.unreplied,
          factsToConfirm: factsDraft,
          postsToConfirm: postsPending,
          qaFailures,
          expiring: factsExpiring,
        },
        automation: {
          activeGrantsCount: automation.grants,
          socialAccountsCount: automation.accounts,
          scheduledPostsCount: postsPending,
        },
        site: siteInfo,
        recentInquiries,
        materialGaps,
      }
    })
  } catch {
    return null
  }
}

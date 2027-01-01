import { parseIndustry } from '@platform/core/industries'
import type { Db, Tx } from '@platform/db'
import { inquiryRate } from '@/app/analytics/inquiry-rate'
import { readOverviewFigures } from './analytics-measurements'
import { newBuyerMessageSql, visibleInquirySql } from './own-inquiry-sql'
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
  readonly sampleFits: boolean
  readonly isZeroDataTenant: boolean
  readonly stats: {
    readonly inquiries7d: number
    readonly conversionPct: string
    readonly quotesSentCount: number
    readonly uniqueVisitors7d: number
  }
  /** Inquiries, not spam, where the buyer wrote after the last reply; counted apart from unanswered */
  readonly newBuyerMessages: number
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
    /** Pages were generated or edited, published or not. */
    readonly hasDraft: boolean
    readonly productCount: number
  }
  readonly recentInquiries: readonly HomeRecentInquiryItem[]
}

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
    // The same figures and rule as Analytics, so both pages show one rate for the same seven days
    const week = await readOverviewFigures(session, db).then(
      (figures) => figures['7d'],
      () => null,
    )
    return await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }, async (tx) => {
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
           count(*) FILTER (WHERE first_replied_at IS NULL AND NOT is_test AND status IN ('NEW', 'IN_PROGRESS')
             AND ${visibleInquirySql('inquiry')})::int AS unreplied,
           count(*) FILTER (WHERE app_member_can($1, 'inquiry.view', 'read') AND NOT is_test AND status <> 'SPAM' AND ${newBuyerMessageSql('inquiry')}
             AND ${visibleInquirySql('inquiry')})::int AS new_messages
         FROM inquiry
         WHERE tenant_id = $1`,
        [session.tenantId],
        { inq7d: 0, inqAll: 0, unreplied: 0, newMessages: 0 },
        (rows) => ({
          inq7d: Number(rows[0]?.inq_7d ?? 0),
          inqAll: Number(rows[0]?.inq_all ?? 0),
          unreplied: Number(rows[0]?.unreplied ?? 0),
          newMessages: Number(rows[0]?.new_messages ?? 0),
        }),
      )

      // The sample product and inquiry are a downlight: offered to lighting shops only
      const sampleFits = await safeQuery(
        tx,
        'SELECT industry_pack AS pack FROM tenant WHERE id = $1',
        [session.tenantId],
        false,
        (rows) => parseIndustry(rows[0]?.pack) === 'lighting',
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
           -- generating writes pages only; the untouched starter home page a signup gets is not a draft yet
           (EXISTS (SELECT 1 FROM page pg WHERE pg.tenant_id = $1 AND (pg.page_type <> 'HOME' OR pg.draft_version > 1))
             OR EXISTS (SELECT 1 FROM site_spec_version v WHERE v.tenant_id = $1)) AS has_draft,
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
          hasDraft: false,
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
                hasDraft: rows[0].has_draft === true,
                productCount: Number(rows[0].product_count ?? 0),
              }
            : {
                hasSite: false,
                siteStatus: 'DRAFT',
                defaultLocale: 'en',
                primaryHostname: null,
                liveReleaseCount: 0,
                hasDraft: false,
                productCount: 0,
              },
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

      const convPct = week ? inquiryRate(week) : '—'

      return {
        connected: true,
        sampleFits,
        isZeroDataTenant: siteInfo.productCount === 0 && inquiryCounts.inqAll === 0 && factsDraft === 0,
        stats: {
          inquiries7d: inquiryCounts.inq7d,
          conversionPct: convPct,
          quotesSentCount: quotesSent,
          uniqueVisitors7d: visitors7d,
        },
        newBuyerMessages: inquiryCounts.newMessages,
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
      }
    })
  } catch {
    return null
  }
}

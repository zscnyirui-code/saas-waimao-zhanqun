// G1: 从已落库的记录现算经营数字。浏览量取 analytics_event 的 PAGE_VIEW（不用 cookie 或访客标识），含今天。

import type { Db } from '@platform/db'
import { getDb } from '@/server/db'
import { visibleInquirySql } from '@/server/own-inquiry-sql'
import type { AdminSession } from '@/server/session'

export type OverviewRange = '7d' | '30d' | '90d'

export interface OverviewFigures {
  readonly visits: number
  /** null：该成员没有查看权 */
  readonly inquiries: number | null
  readonly quotes: number | null
  readonly deals: number | null
  readonly wonDeals: number | null
}

export async function readOverviewFigures(session: AdminSession, given?: Db): Promise<Record<OverviewRange, OverviewFigures>> {
  const db = given ?? (await getDb())
  const { rows } = await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, (tx) =>
    tx.query<Omit<OverviewFigures, 'visits'> & { days: number; visits: string | number }>(
      `SELECT p.days,
              (SELECT COALESCE(SUM(GREATEST(COALESCE(dr.pv, 0), COALESCE(er.pv, 0))), 0)::bigint
                 FROM (SELECT d.day, d.value::bigint AS pv
                         FROM analytics_daily d
                        WHERE d.tenant_id = $1::uuid
                          AND d.metric = 'PAGEVIEWS'
                          AND d.dimension = 'TOTAL'
                          AND d.day >= p.start_day
                          AND d.day <= p.today_utc) dr
                 FULL OUTER JOIN (
                       SELECT (e.occurred_at AT TIME ZONE 'UTC')::date AS day, count(*)::bigint AS pv
                         FROM analytics_event e
                        WHERE e.tenant_id = $1::uuid
                          AND e.event_type = 'PAGE_VIEW'
                          AND e.occurred_at >= (p.start_day::timestamp AT TIME ZONE 'UTC')
                        GROUP BY 1) er ON dr.day = er.day) AS visits,
              CASE WHEN app_member_can($1::uuid, 'inquiry.view', 'read') THEN
              (SELECT count(*)::int FROM inquiry i
                WHERE i.tenant_id = $1::uuid AND i.received_at >= p.since AND NOT i.is_test AND i.status <> 'SPAM'
                  AND ${visibleInquirySql('i')}) END AS inquiries,
              CASE WHEN app_member_can($1::uuid, 'quote.create', 'read') THEN
              (SELECT count(*)::int FROM quote q WHERE q.tenant_id = $1::uuid AND q.created_at >= p.since) END AS quotes,
              CASE WHEN app_member_can($1::uuid, 'inquiry.view', 'read') THEN
              (SELECT count(*)::int FROM deal d WHERE d.tenant_id = $1::uuid AND d.created_at >= p.since) END AS deals,
              CASE WHEN app_member_can($1::uuid, 'inquiry.view', 'read') THEN
              (SELECT count(*)::int FROM deal d WHERE d.tenant_id = $1::uuid AND d.stage = 'WON' AND d.closed_at >= p.since) END AS "wonDeals"
         FROM (SELECT days,
                      now() - make_interval(days => days) AS since,
                      app_utc_date(statement_timestamp()) AS today_utc,
                      app_utc_date(statement_timestamp()) - days AS start_day
                 FROM unnest(ARRAY[7, 30, 90]) AS days) p`,
      [session.tenantId],
    ),
  )
  const of = (days: number): OverviewFigures => {
    const row = rows.find((r) => r.days === days)
    if (!row) throw new Error('missing period')
    return {
      visits: typeof row.visits === 'number' ? row.visits : Number.parseInt(String(row.visits), 10) || 0,
      inquiries: row.inquiries,
      quotes: row.quotes,
      deals: row.deals,
      wonDeals: row.wonDeals,
    }
  }
  return { '7d': of(7), '30d': of(30), '90d': of(90) }
}

// 最近 30 个 UTC 日（含今天）每天记录到的浏览量（合并 analytics_daily PAGEVIEWS/TOTAL 与实时 analytics_event PAGE_VIEW）；没有记录的日期不补零。非店主返回 null，由接口给出无权限。
export async function readDailyPageviews(session: AdminSession): Promise<{ day: string; pageviews: string }[] | null> {
  const db = await getDb()
  const { rows } = await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, (tx) =>
    tx.query<{ day: string | null; pageviews: string | null }>(
      `WITH bounds AS (
         SELECT app_utc_date(statement_timestamp()) AS today_utc,
                app_utc_date(statement_timestamp()) - 29 AS start_utc
       ),
       daily_rows AS (
         SELECT d.day, d.value::bigint AS pv
           FROM analytics_daily d
           CROSS JOIN bounds b
          WHERE d.tenant_id = $1::uuid
            AND d.metric = 'PAGEVIEWS'
            AND d.dimension = 'TOTAL'
            AND d.day >= b.start_utc
            AND d.day <= b.today_utc
       ),
       event_rows AS (
         SELECT (e.occurred_at AT TIME ZONE 'UTC')::date AS day, count(*)::bigint AS pv
           FROM analytics_event e
           CROSS JOIN bounds b
          WHERE e.tenant_id = $1::uuid
            AND e.event_type = 'PAGE_VIEW'
            AND e.occurred_at >= (b.start_utc::timestamp AT TIME ZONE 'UTC')
            AND e.occurred_at < ((b.today_utc + 1)::timestamp AT TIME ZONE 'UTC')
          GROUP BY 1
       ),
       merged AS (
         SELECT to_char(COALESCE(dr.day, er.day), 'YYYY-MM-DD') AS day,
                GREATEST(COALESCE(dr.pv, 0), COALESCE(er.pv, 0))::text AS pageviews
           FROM daily_rows dr
           FULL OUTER JOIN event_rows er ON dr.day = er.day
       )
       SELECT c.day, c.pageviews
         FROM (SELECT WHERE app_member_role($1::uuid, $2::uuid) = 'OWNER') owner
         LEFT JOIN merged c ON true
        ORDER BY c.day DESC`,
      [session.tenantId, session.userId],
    ),
  )
  if (!rows.length) return null
  return rows.filter((row): row is { day: string; pageviews: string } => row.day !== null && row.pageviews !== null)
}

export const RESPONSE_BUCKETS = ['h1', 'h4', 'h24', 'd3', 'later', 'none'] as const
export type ResponseBucket = (typeof RESPONSE_BUCKETS)[number]
export type ResponseTimeRow = { readonly bucket: ResponseBucket; readonly inquiries: number; readonly won: number }

// G2-04: 近 90 天收到的询盘按首次回复用时分档，并给出每档里成交（有 WON 商机）的数量。无询盘查看权返回 null。
export async function readResponseTimes(session: AdminSession): Promise<ResponseTimeRow[] | null> {
  const db = await getDb()
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const can = await tx.query<{ ok: boolean }>(`SELECT app_member_can($1::uuid, 'inquiry.view', 'read') AS ok`, [session.tenantId])
    if (can.rows[0]?.ok !== true) return null
    const { rows } = await tx.query<ResponseTimeRow>(
      `SELECT CASE WHEN i.first_replied_at IS NULL THEN 'none'
                   WHEN i.first_replied_at - i.received_at <= interval '1 hour' THEN 'h1'
                   WHEN i.first_replied_at - i.received_at <= interval '4 hours' THEN 'h4'
                   WHEN i.first_replied_at - i.received_at <= interval '24 hours' THEN 'h24'
                   WHEN i.first_replied_at - i.received_at <= interval '72 hours' THEN 'd3'
                   ELSE 'later' END AS bucket,
              count(*)::int AS inquiries,
              count(*) FILTER (WHERE EXISTS (SELECT 1 FROM deal d
                                              WHERE d.tenant_id = i.tenant_id AND d.inquiry_id = i.id AND d.stage = 'WON'))::int AS won
         FROM inquiry i
        WHERE i.tenant_id = $1::uuid AND i.received_at >= now() - interval '90 days' AND NOT i.is_test AND i.status <> 'SPAM'
          AND ${visibleInquirySql('i')}
        GROUP BY 1`,
      [session.tenantId],
    )
    return RESPONSE_BUCKETS.map((bucket) => rows.find((r) => r.bucket === bucket) ?? { bucket, inquiries: 0, won: 0 })
  })
}

export const BREAKDOWNS = ['channel', 'country', 'landing'] as const
export type Breakdown = (typeof BREAKDOWNS)[number]
export type BreakdownRow = { readonly key: string | null; readonly inquiries: number; readonly won: number }

// G2-02: 近 90 天询盘按渠道、国家、落地页拆分；key 为 null 表示该条没有记录这一项。不推测缺失值。
const BREAKDOWN_SQL: Record<Breakdown, string> = {
  channel: 'i.channel',
  country: 'i.buyer_country',
  landing: `CASE WHEN i.landing_url IS NULL THEN NULL
                 ELSE coalesce(nullif(regexp_replace(i.landing_url, '^[a-z]+://[^/?#]*|[?#].*$', '', 'gi'), ''), '/') END`,
}

export async function readInquiryBreakdowns(session: AdminSession): Promise<Record<Breakdown, BreakdownRow[]> | null> {
  const db = await getDb()
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const can = await tx.query<{ ok: boolean }>(`SELECT app_member_can($1::uuid, 'inquiry.view', 'read') AS ok`, [session.tenantId])
    if (can.rows[0]?.ok !== true) return null
    const out: Record<Breakdown, BreakdownRow[]> = { channel: [], country: [], landing: [] }
    for (const by of BREAKDOWNS) {
      const { rows } = await tx.query<BreakdownRow>(
        `SELECT ${BREAKDOWN_SQL[by]} AS key,
                count(*)::int AS inquiries,
                count(*) FILTER (WHERE EXISTS (SELECT 1 FROM deal d
                                                WHERE d.tenant_id = i.tenant_id AND d.inquiry_id = i.id AND d.stage = 'WON'))::int AS won
           FROM inquiry i
          WHERE i.tenant_id = $1::uuid AND i.received_at >= now() - interval '90 days' AND NOT i.is_test AND i.status <> 'SPAM'
          GROUP BY 1
          ORDER BY 2 DESC, 1 NULLS LAST
          LIMIT 20`,
        [session.tenantId],
      )
      out[by] = rows
    }
    return out
  })
}

export const BUYER_ACTIONS = [
  'PRODUCT_VIEW',
  'FILE_DOWNLOAD',
  'FORM_START',
  'FORM_SUBMIT',
  'WHATSAPP_CLICK',
  'EMAIL_CLICK',
  'PHONE_CLICK',
  'LOCALE_SWITCH',
] as const
export type BuyerAction = (typeof BUYER_ACTIONS)[number]
export type BuyerActions = {
  readonly totals: Readonly<Record<BuyerAction, number>>
  readonly files: readonly { readonly fileId: string; readonly name: string | null; readonly downloads: number }[]
}

// G1-01: 近 90 天同意统计的访客做过的动作次数，下载另按文件列出。与浏览量一样只给店主，其余返回 null。
export async function readBuyerActions(session: AdminSession): Promise<BuyerActions | null> {
  const db = await getDb()
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const owner = await tx.query<{ ok: boolean }>(`SELECT app_member_role($1::uuid, $2::uuid) = 'OWNER' AS ok`, [session.tenantId, session.userId])
    if (owner.rows[0]?.ok !== true) return null
    const counts = await tx.query<{ event_type: BuyerAction; n: number }>(
      `SELECT event_type, count(*)::int AS n FROM analytics_event
        WHERE tenant_id = $1::uuid AND event_type <> 'PAGE_VIEW' AND occurred_at >= now() - interval '90 days'
        GROUP BY 1`,
      [session.tenantId],
    )
    const files = await tx.query<{ fileId: string; name: string | null; downloads: number }>(
      `SELECT e.asset_id AS "fileId", COALESCE(a_file.file_name, f.file_name) AS name, e.n AS downloads
         FROM (SELECT asset_id, count(*)::int AS n FROM analytics_event
                WHERE tenant_id = $1::uuid AND event_type = 'FILE_DOWNLOAD' AND occurred_at >= now() - interval '90 days'
                GROUP BY 1) e
         LEFT JOIN asset a ON a.tenant_id = $1::uuid AND a.id = e.asset_id
         LEFT JOIN source_file a_file ON a_file.tenant_id = $1::uuid AND a_file.id = a.source_file_id
         LEFT JOIN source_file f ON f.tenant_id = $1::uuid AND f.id = e.asset_id
        ORDER BY e.n DESC, 1
        LIMIT 20`,
      [session.tenantId],
    )
    const totals = Object.fromEntries(BUYER_ACTIONS.map((type) => [type, counts.rows.find((r) => r.event_type === type)?.n ?? 0]))
    return { totals: totals as Record<BuyerAction, number>, files: files.rows }
  })
}

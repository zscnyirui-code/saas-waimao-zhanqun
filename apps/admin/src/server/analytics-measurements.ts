// G1: 从已落库的记录现算经营数字。浏览量取 analytics_event 的 PAGE_VIEW（不用 cookie 或访客标识），含今天。

import { getDb } from '@/server/db'
import type { AdminSession } from '@/server/session'

export type OverviewRange = '7d' | '30d' | '90d'

export interface OverviewFigures {
  readonly visits: number
  readonly inquiries: number
  readonly quotes: number
  readonly deals: number
  readonly wonDeals: number
}

export async function readOverviewFigures(session: AdminSession): Promise<Record<OverviewRange, OverviewFigures>> {
  const db = await getDb()
  const { rows } = await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, (tx) =>
    tx.query<OverviewFigures & { days: number }>(
      `SELECT p.days,
              (SELECT count(*)::int FROM analytics_event e
                WHERE e.tenant_id = $1::uuid AND e.event_type = 'PAGE_VIEW' AND e.occurred_at >= p.since) AS visits,
              (SELECT count(*)::int FROM inquiry i
                WHERE i.tenant_id = $1::uuid AND i.created_at >= p.since AND NOT i.is_test AND i.status <> 'SPAM') AS inquiries,
              (SELECT count(*)::int FROM quote q WHERE q.tenant_id = $1::uuid AND q.created_at >= p.since) AS quotes,
              (SELECT count(*)::int FROM deal d WHERE d.tenant_id = $1::uuid AND d.created_at >= p.since) AS deals,
              (SELECT count(*)::int FROM deal d WHERE d.tenant_id = $1::uuid AND d.stage = 'WON' AND d.closed_at >= p.since) AS "wonDeals"
         FROM (SELECT days, now() - make_interval(days => days) AS since FROM unnest(ARRAY[7, 30, 90]) AS days) p`,
      [session.tenantId],
    ),
  )
  const of = (days: number): OverviewFigures => {
    const row = rows.find((r) => r.days === days)
    if (!row) throw new Error('missing period')
    return row
  }
  return { '7d': of(7), '30d': of(30), '90d': of(90) }
}

// 最近 30 个 UTC 日（含今天）每天记录到的浏览量；没有记录的日期不补零。非店主返回 null，由接口给出无权限。
export async function readDailyPageviews(session: AdminSession): Promise<{ day: string; pageviews: string }[] | null> {
  const db = await getDb()
  const { rows } = await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, (tx) =>
    tx.query<{ day: string | null; pageviews: string | null }>(
      `SELECT c.day, c.pageviews
         FROM (SELECT WHERE app_member_role($1::uuid, $2::uuid) = 'OWNER') owner
         LEFT JOIN (SELECT to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, count(*)::text AS pageviews
                      FROM analytics_event
                     WHERE tenant_id = $1::uuid AND event_type = 'PAGE_VIEW'
                       AND occurred_at >= ((app_utc_date(statement_timestamp()) - 29)::timestamp AT TIME ZONE 'UTC')
                     GROUP BY 1) c ON true
        ORDER BY c.day DESC`,
      [session.tenantId, session.userId],
    ),
  )
  if (!rows.length) return null
  return rows.filter((row): row is { day: string; pageviews: string } => row.day !== null)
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

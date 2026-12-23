import { getDb } from './db'
import type { AdminSession } from './session'

export interface TradeShowEventItem {
  readonly id: string
  readonly showName: string
  readonly cityCountry: string
  readonly boothNo: string
  readonly checkinSlug: string
  readonly boothCostMinor: number
  readonly currency: string
  readonly leadsCount: number
}

export interface TradeShowLeadItem {
  readonly id: string
  readonly buyerName: string
  readonly buyerCompany: string
  readonly buyerEmail: string
  readonly buyerCountry: string
  readonly sourceMethod: string
  readonly followupSent: boolean
}

export interface OutreachSequenceItem {
  readonly id: string
  readonly sequenceName: string
  readonly audienceSource: string
  readonly stepsCount: number
  readonly dailySendCap: number
  readonly enrolledCount: number
  readonly repliedCount: number
  readonly status: string
}

export interface SearchQueryMetricItem {
  readonly id: string
  readonly searchEngine: string
  readonly queryText: string
  readonly pagePath: string
  readonly impressions: number
  readonly clicks: number
  readonly avgPositionTenths: number
  readonly optimizationHint: string | null
}

export interface OpenApiWorkspaceData {
  readonly keys: readonly {
    readonly id: string
    readonly keyLabel: string
    readonly keyPrefix: string
    readonly scopes: readonly string[]
    readonly active: boolean
  }[]
  readonly webhooks: readonly {
    readonly id: string
    readonly targetUrl: string
    readonly subscribedEvents: readonly string[]
    readonly active: boolean
  }[]
}

export async function loadD6TradeShowsWorkspace(session: AdminSession): Promise<{
  readonly shows: readonly TradeShowEventItem[]
  readonly leads: readonly TradeShowLeadItem[]
}> {
  try {
    const db = await getDb()
    return await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }, async (tx) => {
      const shows = await tx.query<Record<string, unknown>>(
        `SELECT id, show_name, city_country, booth_no, checkin_slug, booth_cost_minor, currency,
                (SELECT count(*)::int FROM trade_show_lead l WHERE l.tenant_id = trade_show_event.tenant_id AND l.show_id = trade_show_event.id) AS leads_cnt
         FROM trade_show_event
         WHERE tenant_id = $1
         ORDER BY created_at DESC
         LIMIT 25`,
        [session.tenantId],
      )
      const leads = await tx.query<Record<string, unknown>>(
        `SELECT id, buyer_name, buyer_company, buyer_email, buyer_country, source_method, followup_sent
         FROM trade_show_lead
         WHERE tenant_id = $1
         ORDER BY created_at DESC
         LIMIT 40`,
        [session.tenantId],
      )
      return {
        shows: shows.rows.map((r) => ({
          id: String(r.id),
          showName: String(r.show_name),
          cityCountry: String(r.city_country),
          boothNo: String(r.booth_no),
          checkinSlug: String(r.checkin_slug),
          boothCostMinor: Number(r.booth_cost_minor ?? 0),
          currency: String(r.currency ?? 'USD'),
          leadsCount: Number(r.leads_cnt ?? 0),
        })),
        leads: leads.rows.map((r) => ({
          id: String(r.id),
          buyerName: String(r.buyer_name),
          buyerCompany: String(r.buyer_company),
          buyerEmail: String(r.buyer_email),
          buyerCountry: String(r.buyer_country),
          sourceMethod: String(r.source_method),
          followupSent: Boolean(r.followup_sent),
        })),
      }
    })
  } catch {
    return { shows: [], leads: [] }
  }
}

export async function loadF7OutreachWorkspace(session: AdminSession): Promise<readonly OutreachSequenceItem[]> {
  try {
    const db = await getDb()
    return await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }, async (tx) => {
      const res = await tx.query<Record<string, unknown>>(
        `SELECT id, sequence_name, audience_source, steps_count, daily_send_cap, enrolled_count, replied_count, status
         FROM outreach_sequence
         WHERE tenant_id = $1
         ORDER BY created_at DESC
         LIMIT 30`,
        [session.tenantId],
      )
      return res.rows.map((r) => ({
        id: String(r.id),
        sequenceName: String(r.sequence_name),
        audienceSource: String(r.audience_source),
        stepsCount: Number(r.steps_count ?? 3),
        dailySendCap: Number(r.daily_send_cap ?? 40),
        enrolledCount: Number(r.enrolled_count ?? 0),
        repliedCount: Number(r.replied_count ?? 0),
        status: String(r.status),
      }))
    })
  } catch {
    return []
  }
}

export async function loadG5SearchWorkspace(session: AdminSession): Promise<readonly SearchQueryMetricItem[]> {
  try {
    const db = await getDb()
    return await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }, async (tx) => {
      const res = await tx.query<Record<string, unknown>>(
        `SELECT id, search_engine, query_text, page_path, impressions, clicks, avg_position_tenths, optimization_hint
         FROM search_query_metric
         WHERE tenant_id = $1
         ORDER BY impressions DESC, created_at DESC
         LIMIT 50`,
        [session.tenantId],
      )
      return res.rows.map((r) => ({
        id: String(r.id),
        searchEngine: String(r.search_engine),
        queryText: String(r.query_text),
        pagePath: String(r.page_path),
        impressions: Number(r.impressions ?? 0),
        clicks: Number(r.clicks ?? 0),
        avgPositionTenths: Number(r.avg_position_tenths ?? 100),
        optimizationHint: typeof r.optimization_hint === 'string' ? r.optimization_hint : null,
      }))
    })
  } catch {
    return []
  }
}

export async function loadG6OpenApiWorkspace(session: AdminSession): Promise<OpenApiWorkspaceData> {
  try {
    const db = await getDb()
    return await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }, async (tx) => {
      const keys = await tx.query<Record<string, unknown>>(
        `SELECT id, key_label, key_prefix, scopes, revoked_at
         FROM tenant_open_api_key
         WHERE tenant_id = $1
         ORDER BY created_at DESC
         LIMIT 20`,
        [session.tenantId],
      )
      const hooks = await tx.query<Record<string, unknown>>(
        `SELECT id, target_url, subscribed_events, active
         FROM tenant_webhook_endpoint
         WHERE tenant_id = $1
         ORDER BY created_at DESC
         LIMIT 20`,
        [session.tenantId],
      )
      return {
        keys: keys.rows.map((r) => ({
          id: String(r.id),
          keyLabel: String(r.key_label),
          keyPrefix: String(r.key_prefix),
          scopes: Array.isArray(r.scopes) ? r.scopes.map(String) : ['inquiries:read'],
          active: r.revoked_at === null || r.revoked_at === undefined,
        })),
        webhooks: hooks.rows.map((r) => ({
          id: String(r.id),
          targetUrl: String(r.target_url),
          subscribedEvents: Array.isArray(r.subscribed_events) ? r.subscribed_events.map(String) : ['inquiry.created'],
          active: Boolean(r.active),
        })),
      }
    })
  } catch {
    return { keys: [], webhooks: [] }
  }
}

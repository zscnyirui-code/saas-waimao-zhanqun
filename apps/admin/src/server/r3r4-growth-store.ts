import type { Tx } from '@platform/db'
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
  readonly countryVerified: boolean
  readonly outreachConsent: boolean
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
  readonly eligibleContactsCount: number
  readonly queuedDispatchCount: number
  readonly repliedCount: number
  readonly firstMessageDraft: string | null
  readonly firstMessageApprovedAt: string | null
  readonly status: string
}

export interface SearchQueryMetricItem {
  readonly id: string
  readonly searchEngine: string
  readonly queryText: string
  readonly pagePath: string
  readonly boundPageId: string | null
  readonly telemetryProvenance: string
  readonly impressions: number
  readonly clicks: number
  readonly avgPositionTenths: number | null
  readonly optimizationHint: string | null
}

export interface OpenApiWorkspaceData {
  readonly outboundDispatchEnabled: false
  readonly keys: readonly {
    readonly id: string
    readonly keyLabel: string
    readonly keyPrefix: string
    readonly scopes: readonly string[]
    readonly active: boolean
    readonly revokedAt: string | null
    readonly lastUsedAt: string | null
  }[]
  readonly webhooks: readonly {
    readonly id: string
    readonly targetUrl: string
    readonly subscribedEvents: readonly string[]
    readonly active: boolean
    readonly deliveryVerified: boolean
    readonly lastDryRunAt: string | null
    readonly lastDryRunSignature: string | null
  }[]
}

const AUDIENCE_MEMBER_SQL: Readonly<Record<string, string>> = {
  TRADE_SHOW_OPTIN: 'true',
  GATED_WHITEPAPER_LEADS: `EXISTS (SELECT 1 FROM content_gated_lead_capture c WHERE c.tenant_id = $1::uuid AND c.buyer_email_norm = o.email)`,
  EXISTING_BUYERS: `EXISTS (SELECT 1 FROM inquiry i JOIN quote q ON q.tenant_id = i.tenant_id AND q.inquiry_id = i.id
                             WHERE i.tenant_id = $1::uuid AND lower(btrim(i.buyer_email)) = o.email AND q.status IN ('SENT', 'VIEWED', 'ACCEPTED'))`,
}

/**
 * F7: people in the audience who recorded an outreach opt-in with a confirmed country and are not on the do-not-send list.
 * The trade-show capture is the only place an opt-in is recorded today; a download or a quote is not consent.
 */
export async function countEligibleAudienceContacts(tx: Pick<Tx, 'query'>, tenantId: string, audienceSource: string): Promise<number> {
  const inAudience = AUDIENCE_MEMBER_SQL[audienceSource]
  if (!inAudience) return 0
  const res = await tx.query<{ n: number }>(
    `SELECT count(*)::int AS n
       FROM (SELECT DISTINCT lower(btrim(buyer_email)) AS email
               FROM trade_show_lead
              WHERE tenant_id = $1::uuid AND outreach_consent AND country_verified AND buyer_country IS NOT NULL) o
      WHERE ${inAudience}
        AND NOT EXISTS (SELECT 1 FROM suppression_list s WHERE s.tenant_id = $1::uuid AND s.email = o.email)`,
    [tenantId],
  )
  return Number(res.rows[0]?.n ?? 0)
}

export async function loadD6TradeShowsWorkspace(session: AdminSession): Promise<{
  readonly shows: readonly TradeShowEventItem[]
  readonly leads: readonly TradeShowLeadItem[]
}> {
  try {
    const db = await getDb()
    return await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const shows = await tx.query<Record<string, unknown>>(
        `SELECT id, show_name, city_country, booth_no, checkin_slug, booth_cost_minor, currency,
                (SELECT count(*)::int FROM trade_show_lead l WHERE l.tenant_id = trade_show_event.tenant_id AND l.show_id = trade_show_event.id) AS leads_cnt
         FROM trade_show_event
         WHERE tenant_id = $1::uuid
         ORDER BY created_at DESC
         LIMIT 25`,
        [session.tenantId],
      )
      const leads = await tx.query<Record<string, unknown>>(
        `SELECT id, buyer_name, buyer_company, buyer_email, buyer_country, country_verified, outreach_consent, source_method, followup_sent
         FROM trade_show_lead
         WHERE tenant_id = $1::uuid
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
        leads: leads.rows.map((r) => {
          const verified = Boolean(r.country_verified)
          const rawCountry = typeof r.buyer_country === 'string' ? r.buyer_country.trim() : ''
          return {
            id: String(r.id),
            buyerName: String(r.buyer_name),
            buyerCompany: String(r.buyer_company),
            buyerEmail: String(r.buyer_email),
            buyerCountry: verified && /^[A-Z]{2}$/.test(rawCountry) ? rawCountry : 'Unknown',
            countryVerified: verified,
            outreachConsent: Boolean(r.outreach_consent),
            sourceMethod: String(r.source_method),
            followupSent: Boolean(r.followup_sent),
          }
        }),
      }
    })
  } catch {
    return { shows: [], leads: [] }
  }
}

export async function loadF7OutreachWorkspace(session: AdminSession): Promise<readonly OutreachSequenceItem[]> {
  try {
    const db = await getDb()
    return await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const res = await tx.query<Record<string, unknown>>(
        `SELECT id, sequence_name, audience_source, steps_count, daily_send_cap, enrolled_count,
                eligible_contacts_count, queued_dispatch_count, replied_count,
                first_message_draft, first_message_approved_at, status
         FROM outreach_sequence
         WHERE tenant_id = $1::uuid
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
        eligibleContactsCount: Number(r.eligible_contacts_count ?? 0),
        queuedDispatchCount: Number(r.queued_dispatch_count ?? 0),
        repliedCount: Number(r.replied_count ?? 0),
        firstMessageDraft: typeof r.first_message_draft === 'string' ? r.first_message_draft : null,
        firstMessageApprovedAt:
          r.first_message_approved_at instanceof Date
            ? r.first_message_approved_at.toISOString()
            : typeof r.first_message_approved_at === 'string'
              ? r.first_message_approved_at
              : null,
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
    return await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const res = await tx.query<Record<string, unknown>>(
        `SELECT id, search_engine, query_text, page_path, bound_page_id, telemetry_provenance,
                impressions, clicks, avg_position_tenths, optimization_hint
         FROM search_query_metric
         WHERE tenant_id = $1::uuid
         ORDER BY impressions DESC, created_at DESC
         LIMIT 50`,
        [session.tenantId],
      )
      return res.rows.map((r) => ({
        id: String(r.id),
        searchEngine: String(r.search_engine),
        queryText: String(r.query_text),
        pagePath: String(r.page_path),
        boundPageId: typeof r.bound_page_id === 'string' ? r.bound_page_id : null,
        telemetryProvenance: String(r.telemetry_provenance ?? 'LEGACY_UNSOURCED'),
        impressions: Number(r.impressions ?? 0),
        clicks: Number(r.clicks ?? 0),
        avgPositionTenths: r.avg_position_tenths === null || r.avg_position_tenths === undefined ? null : Number(r.avg_position_tenths),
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
    return await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const keys = await tx.query<Record<string, unknown>>(
        `SELECT id, key_label, key_prefix, scopes, revoked_at, last_used_at
         FROM tenant_open_api_key
         WHERE tenant_id = $1::uuid
         ORDER BY created_at DESC
         LIMIT 20`,
        [session.tenantId],
      )
      const hooks = await tx.query<Record<string, unknown>>(
        `SELECT id, target_url, subscribed_events, active, delivery_verified, last_dry_run_at, last_dry_run_signature
         FROM tenant_webhook_endpoint
         WHERE tenant_id = $1::uuid
         ORDER BY created_at DESC
         LIMIT 20`,
        [session.tenantId],
      )
      return {
        outboundDispatchEnabled: false,
        keys: keys.rows.map((r) => ({
          id: String(r.id),
          keyLabel: String(r.key_label),
          keyPrefix: String(r.key_prefix),
          scopes: Array.isArray(r.scopes) ? r.scopes.map(String) : ['inquiries:read'],
          active: r.revoked_at === null || r.revoked_at === undefined,
          revokedAt: r.revoked_at instanceof Date ? r.revoked_at.toISOString() : typeof r.revoked_at === 'string' ? r.revoked_at : null,
          lastUsedAt: r.last_used_at instanceof Date ? r.last_used_at.toISOString() : typeof r.last_used_at === 'string' ? r.last_used_at : null,
        })),
        webhooks: hooks.rows.map((r) => ({
          id: String(r.id),
          targetUrl: String(r.target_url),
          subscribedEvents: Array.isArray(r.subscribed_events) ? r.subscribed_events.map(String) : ['inquiry.created'],
          active: Boolean(r.active),
          deliveryVerified: Boolean(r.delivery_verified),
          lastDryRunAt: r.last_dry_run_at instanceof Date ? r.last_dry_run_at.toISOString() : typeof r.last_dry_run_at === 'string' ? r.last_dry_run_at : null,
          lastDryRunSignature: typeof r.last_dry_run_signature === 'string' ? r.last_dry_run_signature : null,
        })),
      }
    })
  } catch {
    return { outboundDispatchEnabled: false, keys: [], webhooks: [] }
  }
}

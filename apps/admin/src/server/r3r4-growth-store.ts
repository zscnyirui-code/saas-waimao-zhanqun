import { createHash } from 'node:crypto'
import type { Db, Tx } from '@platform/db'
import { getDb } from './db'
import type { AdminSession } from './session'

export const ALLOWED_EXPORT_DATASETS = ['facts', 'products', 'inquiries', 'customers', 'ledger', 'quotes', 'trade-show-leads'] as const
export type ExportDataset = (typeof ALLOWED_EXPORT_DATASETS)[number]

export const DATASET_ALLOWED_ROLES: Record<ExportDataset, readonly string[]> = {
  facts: ['OWNER', 'ADMIN', 'EDITOR'],
  products: ['OWNER', 'ADMIN', 'EDITOR'],
  inquiries: ['OWNER', 'ADMIN', 'SALES'],
  customers: ['OWNER', 'ADMIN'],
  ledger: ['OWNER', 'ADMIN', 'FINANCE'],
  quotes: ['OWNER', 'ADMIN', 'FINANCE'],
  'trade-show-leads': ['OWNER', 'ADMIN'],
}

export const DATASET_REQUIRED_SCOPE: Record<ExportDataset, string> = {
  facts: 'facts:read',
  products: 'products:read',
  inquiries: 'inquiries:read',
  customers: 'customers:read',
  ledger: 'ledger:read',
  quotes: 'quotes:read',
  'trade-show-leads': 'trade_show_leads:read',
}

export const ALLOWED_KEY_SCOPES = [
  'facts:read',
  'products:read',
  'inquiries:read',
  'customers:read',
  'ledger:read',
  'quotes:read',
  'trade_show_leads:read',
] as const

export const ALLOWED_WEBHOOK_EVENTS = ['inquiry.created', 'payment.received', 'site.published', 'quote.sent'] as const
export type WebhookEventType = (typeof ALLOWED_WEBHOOK_EVENTS)[number]

export const DEFAULT_WEBHOOK_EVENTS: readonly WebhookEventType[] = ['inquiry.created', 'payment.received', 'site.published']

export const ALLOWED_INDEXING_STATUSES = [
  'INDEXED',
  'CRAWLED_NOT_INDEXED',
  'DISCOVERED_NOT_INDEXED',
  'BLOCKED_NOINDEX',
  'CANONICAL_MISMATCH',
  'NOT_FOUND_404',
] as const
export type IndexingStatus = (typeof ALLOWED_INDEXING_STATUSES)[number]

// Merchant bulk exports read one complete tenant-scoped statement snapshot.
// Stable unique tie-breakers keep equal timestamps deterministic; no silent row cap.
export const MEMBER_DATASET_SQL: Record<ExportDataset, string> = {
  facts: `SELECT f.id::text AS id,
                 f.subject_type,
                 COALESCE(f.subject_id::text, '') AS subject_id,
                 f.attribute_key,
                 f.value::text AS value_json,
                 f.status,
                 f.risk_level,
                 f.origin,
                 COALESCE(f.valid_until::text, '') AS valid_until,
                 f.created_at
            FROM fact f
           WHERE f.tenant_id = $1::uuid
           ORDER BY f.created_at DESC, f.id DESC`,
  products: 'SELECT sku, model_no, name_zh, slug, status FROM product WHERE tenant_id = $1::uuid ORDER BY created_at DESC, id DESC',
  inquiries:
    'SELECT id::text AS id, channel, buyer_name, buyer_company, buyer_country, subject, created_at FROM inquiry WHERE tenant_id = $1::uuid ORDER BY created_at DESC, id DESC',
  customers: `SELECT c.id::text AS id,
                     COALESCE(c.name, '') AS name,
                     COALESCE(c.email, '') AS email,
                     COALESCE(c.phone, '') AS phone,
                     COALESCE(co.name, '') AS company_name,
                     COALESCE(btrim(c.country), btrim(co.country), '') AS country,
                     c.source,
                     COALESCE(c.data_source, '') AS data_source,
                     array_to_string(c.tags, ';') AS tags,
                     c.created_at
                FROM contact c
                LEFT JOIN company co ON co.tenant_id = c.tenant_id AND co.id = c.company_id
               WHERE c.tenant_id = $1::uuid
               ORDER BY c.created_at DESC, c.id DESC`,
  ledger: `SELECT entry_id, ledger_source, kind, currency, amount_micros, balance_after_micros,
                  gross_minor, net_minor, settlement_status, reference, created_at
             FROM (
               SELECT wl.id::text AS entry_id,
                      'WALLET_LEDGER'::text AS ledger_source,
                      wl.kind,
                      wl.currency,
                      wl.amount_micros::text AS amount_micros,
                      wl.balance_after_micros::text AS balance_after_micros,
                      ''::text AS gross_minor,
                      ''::text AS net_minor,
                      'POSTED'::text AS settlement_status,
                      COALESCE(wl.reason, wl.idempotency_key, '') AS reference,
                      wl.created_at
                 FROM wallet_ledger wl
                WHERE wl.tenant_id = $1::uuid
               UNION ALL
               SELECT le.id::text AS entry_id,
                      'PAYMENT_LEDGER'::text AS ledger_source,
                      le.entry_type AS kind,
                      le.currency,
                      ''::text AS amount_micros,
                      ''::text AS balance_after_micros,
                      le.gross_minor::text AS gross_minor,
                      COALESCE(le.net_minor::text, '') AS net_minor,
                      le.settlement_status,
                      le.provider || ':' || le.provider_txn_id AS reference,
                      le.occurred_at AS created_at
                 FROM ledger_entry le
                WHERE le.tenant_id = $1::uuid
             ) combined
            ORDER BY created_at DESC, entry_id DESC, ledger_source DESC`,
  quotes:
    'SELECT number, kind, status, currency, total_minor::text AS total_minor, incoterm, created_at FROM quote WHERE tenant_id = $1::uuid ORDER BY created_at DESC, id DESC',
  'trade-show-leads':
    'SELECT buyer_name, buyer_company, buyer_email, buyer_country, country_verified, source_method, created_at FROM trade_show_lead WHERE tenant_id = $1::uuid ORDER BY created_at DESC, id DESC',
}

export function csvCell(raw: string): string {
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw
  return `"${safe.replace(/"/g, '""')}"`
}

const isoCountry = (raw: unknown): string => (typeof raw === 'string' && /^[A-Z]{2}$/.test(raw.trim()) ? raw.trim() : 'Unknown')
const isoTime = (raw: unknown): string => new Date(raw as string | Date).toISOString()

export function buildDatasetCsv(dataset: ExportDataset, rows: readonly Record<string, unknown>[]): string {
  const csv = (header: string, cells: (r: Record<string, unknown>) => readonly unknown[]): string =>
    [
      header,
      ...rows.map((r) =>
        cells(r)
          .map((v) => csvCell(String(v ?? '')))
          .join(','),
      ),
    ].join('\n')

  if (dataset === 'facts') {
    return csv('fact_id,subject_type,subject_id,attribute_key,value_json,status,risk_level,origin,valid_until,created_at', (r) => [
      r.id,
      r.subject_type,
      r.subject_id,
      r.attribute_key,
      r.value_json,
      r.status,
      r.risk_level,
      r.origin,
      r.valid_until,
      isoTime(r.created_at),
    ])
  }
  if (dataset === 'products') {
    return csv('sku,model_no,name_zh,slug,status', (r) => [r.sku, r.model_no, r.name_zh, r.slug, r.status])
  }
  if (dataset === 'customers') {
    return csv('contact_id,name,email,phone,company_name,country,source,data_source,tags,created_at', (r) => [
      r.id,
      r.name,
      r.email,
      r.phone,
      r.company_name,
      isoCountry(r.country),
      r.source,
      r.data_source,
      r.tags,
      isoTime(r.created_at),
    ])
  }
  if (dataset === 'ledger') {
    return csv('entry_id,ledger_source,kind,currency,amount_micros,balance_after_micros,gross_minor,net_minor,settlement_status,reference,created_at', (r) => [
      r.entry_id,
      r.ledger_source,
      r.kind,
      r.currency,
      r.amount_micros,
      r.balance_after_micros,
      r.gross_minor,
      r.net_minor,
      r.settlement_status,
      r.reference,
      isoTime(r.created_at),
    ])
  }
  if (dataset === 'quotes') {
    return csv('quote_number,kind,status,currency,total_minor,incoterm,created_at', (r) => [
      r.number,
      r.kind,
      r.status,
      r.currency,
      r.total_minor,
      r.incoterm,
      isoTime(r.created_at),
    ])
  }
  if (dataset === 'trade-show-leads') {
    return csv('buyer_name,buyer_company,buyer_email,buyer_country,source_method,created_at', (r) => [
      r.buyer_name,
      r.buyer_company,
      r.buyer_email,
      r.country_verified ? isoCountry(r.buyer_country) : 'Unknown',
      r.source_method,
      isoTime(r.created_at),
    ])
  }
  return csv('inquiry_id,channel,buyer_name,buyer_company,buyer_country,subject,created_at', (r) => [
    r.id,
    r.channel,
    r.buyer_name,
    r.buyer_company,
    isoCountry(r.buyer_country),
    r.subject,
    isoTime(r.created_at),
  ])
}

export function normalizeDatasetJsonItems(dataset: ExportDataset, rows: readonly Record<string, unknown>[]): Record<string, unknown>[] {
  return rows.map((r) => {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(r)) {
      out[k] = v instanceof Date ? v.toISOString() : v
    }
    if (dataset === 'trade-show-leads') {
      out.buyer_country = r.country_verified ? isoCountry(r.buyer_country) : 'Unknown'
    } else if (dataset === 'inquiries') {
      out.buyer_country = isoCountry(r.buyer_country)
    } else if (dataset === 'customers') {
      out.country = isoCountry(r.country)
    }
    return out
  })
}

/**
 * G6-02 Nginx-safe API key extractor:
 * Live reverse proxy (`proxy_set_header Authorization "";`) clears `Authorization`.
 * Supports `X-API-Key`, `x-open-api-key`, and `Authorization: Bearer <key>`.
 * Rejects (`kind: 'invalid'`) if multiple non-empty headers disagree or an explicit blank X-API-Key header is sent.
 */
export function extractOpenApiKeyFromHeaders(
  headers: Headers,
): { readonly kind: 'none' } | { readonly kind: 'invalid' } | { readonly kind: 'key'; readonly rawKey: string } {
  const xApiKey = headers.get('x-api-key')?.trim() ?? ''
  const xOpenApiKey = headers.get('x-open-api-key')?.trim() ?? ''
  const authHeader = headers.get('authorization')?.trim() ?? ''

  if (xApiKey !== '' && xOpenApiKey !== '' && xApiKey !== xOpenApiKey) {
    return { kind: 'invalid' }
  }
  const headerKey = xApiKey || xOpenApiKey

  let bearerKey = ''
  if (authHeader !== '') {
    const bearerMatch = /^Bearer\s+(\S+)$/i.exec(authHeader)
    if (!bearerMatch) {
      return headerKey !== '' ? { kind: 'invalid' } : { kind: 'none' }
    }
    bearerKey = bearerMatch[1] ?? ''
  }

  if (headerKey !== '' && bearerKey !== '' && headerKey !== bearerKey) {
    return { kind: 'invalid' }
  }

  const resolved = headerKey || bearerKey
  if (resolved === '') {
    if (headers.has('x-api-key') || headers.has('x-open-api-key')) {
      return { kind: 'invalid' }
    }
    return { kind: 'none' }
  }

  return { kind: 'key', rawKey: resolved }
}

export async function exportDatasetWithOpenApiKey(
  db: Db,
  rawKey: string,
  dataset: ExportDataset,
): Promise<
  | { readonly ok: false; readonly status: 401; readonly body: { readonly code: 'invalid_or_revoked_api_key' } }
  | { readonly ok: false; readonly status: 403; readonly body: { readonly code: 'insufficient_api_key_scope'; readonly requiredScope: string } }
  | { readonly ok: true; readonly rows: readonly Record<string, unknown>[] }
> {
  const keyHash = createHash('sha256').update(rawKey, 'utf8').digest('hex')
  const keyLookup = await db.asAuth({}, async (tx) =>
    tx.query<{ key_id: string; tenant_id: string; scopes: string[] }>(
      'SELECT key_id::text AS key_id, tenant_id::text AS tenant_id, scopes FROM g6_authenticate_open_api_key($1)',
      [keyHash],
    ),
  )
  const keyRow = keyLookup.rows[0]
  if (!keyRow) {
    return { ok: false, status: 401, body: { code: 'invalid_or_revoked_api_key' } }
  }
  const scopes = Array.isArray(keyRow.scopes) ? keyRow.scopes : []
  const requiredScope = DATASET_REQUIRED_SCOPE[dataset]
  if (!scopes.includes(requiredScope)) {
    return { ok: false, status: 403, body: { code: 'insufficient_api_key_scope', requiredScope } }
  }

  const exported = await db.asAuth({}, async (tx) =>
    tx.query<{ row: Record<string, unknown> }>('SELECT r AS row FROM g6_export_open_api_dataset($1, $2) AS r', [keyHash, dataset]),
  )
  return { ok: true, rows: exported.rows.map((r) => r.row) }
}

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

export interface G5LiveReleasePageItem {
  readonly id: string
  readonly route: string
  readonly locale: string
  readonly localizedPath: string
  readonly pageType: string
}

export interface SearchQueryMetricItem {
  readonly id: string
  readonly searchEngine: string
  readonly queryText: string
  readonly pagePath: string
  readonly boundPageId: string | null
  readonly boundPageRoute: string | null
  readonly boundPageLocale: string | null
  readonly boundPageType: string | null
  readonly indexingStatus: string
  readonly telemetryProvenance: string
  readonly impressions: number
  readonly clicks: number
  readonly avgPositionTenths: number | null
  readonly optimizationHint: string | null
}

export interface WebhookDeliveryItem {
  readonly id: string
  readonly webhookId: string
  readonly targetUrl: string
  readonly eventType: string
  readonly signatureHeader: string
  readonly deliveryStatus: string
  readonly payloadSummary: string
  readonly createdAt: string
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
  readonly deliveries: readonly WebhookDeliveryItem[]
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

export async function queryTenantLiveReleasePages(tx: Pick<Tx, 'query'>, tenantId: string): Promise<readonly G5LiveReleasePageItem[]> {
  const pagesRes = await tx.query<{ id: string; route: string; locale: string; page_type: string }>(
    `SELECT p.id::text AS id, live.entry ->> 'route' AS route, live.entry ->> 'locale' AS locale, p.page_type
       FROM site s
       JOIN site_release r ON r.tenant_id = s.tenant_id AND r.id = s.current_release_id AND r.status = 'LIVE'
       JOIN site_spec_version v ON v.tenant_id = r.tenant_id AND v.id = r.spec_version_id
      CROSS JOIN LATERAL jsonb_array_elements(v.spec -> 'pages') AS live(entry)
       JOIN page p ON p.tenant_id = s.tenant_id AND p.id::text = live.entry ->> 'id'
      WHERE s.tenant_id = $1::uuid
      ORDER BY live.entry ->> 'route' ASC, live.entry ->> 'locale' ASC`,
    [tenantId],
  )
  return pagesRes.rows.map((r) => {
    const route = String(r.route ?? '/')
    const locale = String(r.locale ?? 'en')
    const localizedPath = `/${locale}${route === '/' ? '' : route}`
    return {
      id: String(r.id),
      route,
      locale,
      localizedPath,
      pageType: String(r.page_type ?? 'CUSTOM'),
    }
  })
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

export async function loadG5LiveReleasePages(session: AdminSession): Promise<readonly G5LiveReleasePageItem[]> {
  try {
    const db = await getDb()
    return await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) =>
      queryTenantLiveReleasePages(tx, session.tenantId),
    )
  } catch {
    return []
  }
}

export async function loadG5SearchWorkspace(session: AdminSession): Promise<readonly SearchQueryMetricItem[]> {
  try {
    const db = await getDb()
    return await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const [livePages, res] = await Promise.all([
        queryTenantLiveReleasePages(tx, session.tenantId),
        tx.query<Record<string, unknown>>(
          `SELECT m.id, m.search_engine, m.query_text, m.page_path, m.bound_page_id,
                  m.indexing_status, m.telemetry_provenance,
                  m.impressions, m.clicks, m.avg_position_tenths, m.optimization_hint,
                  p.route AS page_route, p.page_type
             FROM search_query_metric m
             LEFT JOIN page p ON p.tenant_id = m.tenant_id AND p.id = m.bound_page_id
            WHERE m.tenant_id = $1::uuid
            ORDER BY m.impressions DESC, m.created_at DESC
            LIMIT 50`,
          [session.tenantId],
        ),
      ])
      const liveById = new Map<string, G5LiveReleasePageItem>()
      for (const lp of livePages) {
        if (!liveById.has(lp.id)) liveById.set(lp.id, lp)
      }
      return res.rows.map((r) => {
        const boundPageId = typeof r.bound_page_id === 'string' ? r.bound_page_id : null
        const liveMatch = boundPageId ? liveById.get(boundPageId) : undefined
        return {
          id: String(r.id),
          searchEngine: String(r.search_engine),
          queryText: String(r.query_text),
          pagePath: String(r.page_path),
          boundPageId,
          boundPageRoute: liveMatch?.route ?? (typeof r.page_route === 'string' ? r.page_route : null),
          boundPageLocale: liveMatch?.locale ?? null,
          boundPageType: liveMatch?.pageType ?? (typeof r.page_type === 'string' ? r.page_type : null),
          indexingStatus: String(r.indexing_status ?? 'INDEXED'),
          telemetryProvenance: String(r.telemetry_provenance ?? 'LEGACY_UNSOURCED'),
          impressions: Number(r.impressions ?? 0),
          clicks: Number(r.clicks ?? 0),
          avgPositionTenths: r.avg_position_tenths === null || r.avg_position_tenths === undefined ? null : Number(r.avg_position_tenths),
          optimizationHint: typeof r.optimization_hint === 'string' ? r.optimization_hint : null,
        }
      })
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
      const deliveries = await tx.query<Record<string, unknown>>(
        `SELECT d.id, d.webhook_id, w.target_url, d.event_type, d.signature_header, d.delivery_status, d.payload, d.created_at
           FROM tenant_webhook_delivery d
           JOIN tenant_webhook_endpoint w ON w.tenant_id = d.tenant_id AND w.id = d.webhook_id
          WHERE d.tenant_id = $1::uuid
          ORDER BY d.created_at DESC
          LIMIT 25`,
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
        deliveries: deliveries.rows.map((r) => {
          const payloadObj = r.payload && typeof r.payload === 'object' ? (r.payload as Record<string, unknown>) : {}
          const summary =
            typeof payloadObj.summary === 'string' && payloadObj.summary.trim().length > 0
              ? payloadObj.summary.trim()
              : payloadObj.dryRun === true
                ? 'Local HMAC dry-run envelope'
                : 'Signed outbox event envelope'
          return {
            id: String(r.id),
            webhookId: String(r.webhook_id),
            targetUrl: String(r.target_url),
            eventType: String(r.event_type),
            signatureHeader: String(r.signature_header),
            deliveryStatus: String(r.delivery_status),
            payloadSummary: summary,
            createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at ?? ''),
          }
        }),
      }
    })
  } catch {
    return { outboundDispatchEnabled: false, keys: [], webhooks: [], deliveries: [] }
  }
}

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
                 f.created_at,
                 COALESCE(p.slug, '') AS product_slug
            FROM fact f
            LEFT JOIN product_variant v ON v.tenant_id = f.tenant_id AND v.id = f.subject_id AND f.subject_type = 'VARIANT'
            LEFT JOIN product p ON p.tenant_id = f.tenant_id
                 AND p.id = CASE f.subject_type WHEN 'PRODUCT' THEN f.subject_id ELSE v.product_id END
           WHERE f.tenant_id = $1::uuid
           ORDER BY f.created_at DESC, f.id DESC`,
  products: 'SELECT sku, model_no, name_zh, slug, status FROM product WHERE tenant_id = $1::uuid ORDER BY created_at DESC, id DESC',
  // A website inquiry is numbered by the reference its buyer was shown.
  // Platform self-test inquiries never reach the merchant (D1-07); SALES limited to their own inbox export only that (A2-06).
  inquiries: `SELECT coalesce(i.receipt_ref, i.id::text) AS id, i.channel, i.buyer_name, i.buyer_company, i.buyer_country, i.subject, i.created_at,
                     i.buyer_email, i.buyer_phone, i.status, i.message
                FROM inquiry i
               WHERE i.tenant_id = $1::uuid
                 AND i.is_test = false
                 AND NOT EXISTS (SELECT 1 FROM membership m JOIN tenant t ON t.id = m.tenant_id
                                  WHERE m.tenant_id = i.tenant_id AND m.user_id = app_user_id() AND m.role = 'SALES'
                                    AND t.sales_sees_own_inquiries_only AND i.assignee_id IS DISTINCT FROM m.user_id)
               ORDER BY i.created_at DESC, i.id DESC`,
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
  // Formula guard. A negative amount such as a ledger debit is a number, not a formula, and stays one.
  const safe = /^[=+\-@\t\r]/.test(raw) && !/^-\d+(\.\d+)?$/.test(raw) ? `'${raw}` : raw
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
    return csv('fact_id,subject_type,subject_id,attribute_key,value_json,status,risk_level,origin,valid_until,created_at,product_slug', (r) => [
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
      r.product_slug,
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
  return csv('inquiry_id,channel,buyer_name,buyer_company,buyer_country,subject,created_at,buyer_email,buyer_phone,status,message', (r) => [
    r.id,
    r.channel,
    r.buyer_name,
    r.buyer_company,
    isoCountry(r.buyer_country),
    r.subject,
    isoTime(r.created_at),
    r.buyer_email,
    r.buyer_phone,
    r.status,
    r.message,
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

export const G5_LOW_CTR_MIN_IMPRESSIONS = 10
export const G5_LOW_CTR_THRESHOLD_PERCENT = 4

export interface G5CatalogProductRouteItem {
  readonly id: string
  readonly slug: string
  readonly route: string
  readonly nameZh: string
}

export interface G5SiteRouteCatalog {
  readonly hasLiveRelease: boolean
  readonly defaultLocale: string
  readonly enabledLocales: readonly string[]
  readonly siteBaseUrl: string | null
  readonly livePages: readonly G5LiveReleasePageItem[]
  readonly catalogProducts: readonly G5CatalogProductRouteItem[]
  readonly organicPageviewsCount: number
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
  readonly httpStatusCode: number | null
  readonly responseExcerpt: string | null
  readonly deliveredAt: string | null
  readonly payloadSummary: string
  /** The delivery id of an earlier sending that this one repeats (null: a first sending) */
  readonly resendOf: string | null
  readonly createdAt: string
  /** Sends so far, and when the next automatic one is due (null: none) */
  readonly attempts: number
  readonly nextAttemptAt: string | null
}

export interface OpenApiWorkspaceData {
  /** Keys and webhooks are changed by owners and admins only; the route refuses everyone else */
  readonly canManage: boolean
  readonly outboundDispatchEnabled: boolean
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
    readonly lastStatusCode: number | null
    readonly lastDryRunAt: string | null
    readonly lastDryRunSignature: string | null
    readonly latestDeliveryStatus: string | null
    readonly latestDeliveryHttpStatus: number | null
  }[]
  readonly deliveries: readonly WebhookDeliveryItem[]
}

/**
 * Normalizes both canonical enum codes AND real Google Search Console / Bing Webmaster
 * human-readable indexing/coverage strings (English & Chinese) into IndexingStatus.
 */
export function normalizeG5IndexingStatusInput(rawInput: string | null | undefined): IndexingStatus | null {
  const trimmed = (rawInput ?? '').trim()
  if (!trimmed) return 'INDEXED'

  const upper = trimmed.toUpperCase()
  if ((ALLOWED_INDEXING_STATUSES as readonly string[]).includes(upper)) {
    return upper as IndexingStatus
  }

  const lower = trimmed.toLowerCase()
  if (lower === 'indexed' || lower === 'submitted and indexed' || lower === 'valid' || lower.includes('已编入索引') || lower.includes('已收录')) {
    return 'INDEXED'
  }
  if ((lower.includes('crawled') && lower.includes('not indexed')) || lower.includes('已抓取')) {
    return 'CRAWLED_NOT_INDEXED'
  }
  if ((lower.includes('discovered') && lower.includes('not indexed')) || lower.includes('已发现')) {
    return 'DISCOVERED_NOT_INDEXED'
  }
  if (lower.includes('noindex') || lower.includes('blocked by robots')) {
    return 'BLOCKED_NOINDEX'
  }
  if (lower.includes('canonical') || lower.includes('duplicate') || lower.includes('规范') || lower.includes('重复网页')) {
    return 'CANONICAL_MISMATCH'
  }
  if (lower.includes('404') || lower.includes('not found') || lower.includes('未找到')) {
    return 'NOT_FOUND_404'
  }

  return null
}

/**
 * Normalizes a full URL (`https://acme.residential-agent.com/products/led-panel?x=1#spec`) or relative path
 * into a clean pathname (`/products/led-panel`) without query string, hash, or trailing slash.
 */
export function normalizeG5PagePathInput(rawUrlOrPath: string | null | undefined): string | null {
  const trimmed = (rawUrlOrPath ?? '').trim()
  if (!trimmed || trimmed.length > 1024) return null

  let pathname = trimmed
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed)
      pathname = parsed.pathname || '/'
    } catch {
      return null
    }
  } else {
    if (!pathname.startsWith('/') || pathname.startsWith('//')) return null
    pathname = (pathname.split('#', 1)[0] ?? '/').split('?', 1)[0] ?? '/'
  }

  if (!pathname.startsWith('/') || pathname.startsWith('//') || /\s/.test(pathname)) {
    return null
  }
  const normalized = pathname.length > 1 && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname
  return normalized.length <= 500 ? normalized : null
}

export function matchG5TargetRoute(
  catalog: Pick<G5SiteRouteCatalog, 'hasLiveRelease' | 'defaultLocale' | 'enabledLocales' | 'livePages' | 'catalogProducts'>,
  normalizedPath: string,
  indexingStatus: IndexingStatus,
): {
  readonly boundPageId: string | null
  readonly route: string
  readonly locale: string
  readonly pageType: string
} | null {
  // 1. Authored page in the current LIVE release
  const authored = catalog.livePages.find((p) => normalizedPath === p.route || normalizedPath === p.localizedPath)
  if (authored) {
    return {
      boundPageId: authored.id,
      route: authored.route,
      locale: authored.locale,
      pageType: authored.pageType,
    }
  }

  // Strip optional enabled locale prefix (/en/products/foo -> locale='en', baseRoute='/products/foo')
  let detectedLocale = catalog.defaultLocale || 'en'
  let baseRoute = normalizedPath
  for (const loc of catalog.enabledLocales) {
    if (normalizedPath === `/${loc}`) {
      detectedLocale = loc
      baseRoute = '/'
      break
    }
    if (normalizedPath.startsWith(`/${loc}/`)) {
      detectedLocale = loc
      baseRoute = normalizedPath.slice(loc.length + 1)
      break
    }
  }

  // 2. Live catalog & compliance system pages on a published site
  if (catalog.hasLiveRelease) {
    if (baseRoute === '/products') {
      return {
        boundPageId: null,
        route: '/products',
        locale: detectedLocale,
        pageType: 'PRODUCT_LIST',
      }
    }
    if (baseRoute.startsWith('/products/')) {
      const slug = baseRoute.slice('/products/'.length)
      const matchedProd = catalog.catalogProducts.find((p) => p.slug === slug)
      if (matchedProd) {
        return {
          boundPageId: null,
          route: matchedProd.route,
          locale: detectedLocale,
          pageType: 'PRODUCT_DETAIL',
        }
      }
    }
    if (baseRoute === '/contact' || baseRoute === '/privacy' || baseRoute === '/terms') {
      return {
        boundPageId: null,
        route: baseRoute,
        locale: detectedLocale,
        pageType: baseRoute === '/contact' ? 'CONTACT' : 'LEGAL',
      }
    }
  }

  // 3. NOT_FOUND_404 URLs reported by GSC/Bing (dead/legacy paths needing a 301 redirect in /seo/redirects)
  if (indexingStatus === 'NOT_FOUND_404') {
    return {
      boundPageId: null,
      route: normalizedPath,
      locale: detectedLocale,
      pageType: 'NOT_FOUND_404',
    }
  }

  return null
}

export function formatLocalizedIndexingStatus(status: string, isEn: boolean): string {
  if (isEn) {
    switch (status) {
      case 'INDEXED':
        return 'INDEXED'
      case 'CRAWLED_NOT_INDEXED':
        return 'CRAWLED_NOT_INDEXED (Crawled — Not Indexed)'
      case 'DISCOVERED_NOT_INDEXED':
        return 'DISCOVERED_NOT_INDEXED (Discovered — Not Indexed)'
      case 'BLOCKED_NOINDEX':
        return 'BLOCKED_NOINDEX (Excluded by noindex)'
      case 'CANONICAL_MISMATCH':
        return 'CANONICAL_MISMATCH (Canonical Conflict)'
      case 'NOT_FOUND_404':
        return 'NOT_FOUND_404 (404 Not Found)'
      default:
        return status
    }
  }
  switch (status) {
    case 'INDEXED':
      return '已正常收录（INDEXED）'
    case 'CRAWLED_NOT_INDEXED':
      return '已抓取但未收录（CRAWLED_NOT_INDEXED）'
    case 'DISCOVERED_NOT_INDEXED':
      return '已发现但未收录（DISCOVERED_NOT_INDEXED）'
    case 'BLOCKED_NOINDEX':
      return '被 noindex 标签排除（BLOCKED_NOINDEX）'
    case 'CANONICAL_MISMATCH':
      return '规范链接冲突（CANONICAL_MISMATCH）'
    case 'NOT_FOUND_404':
      return '页面未找到 404（NOT_FOUND_404）'
    default:
      return status
  }
}

export function formatLocalizedG5Advice(
  item: {
    readonly pagePath: string
    readonly boundPageRoute: string | null
    readonly boundPageType: string | null
    readonly indexingStatus: string
    readonly impressions: number
    readonly clicks: number
    readonly avgPositionTenths: number | null
  },
  isEn: boolean,
): string {
  const route = item.boundPageRoute ?? item.pagePath
  const pageType = item.boundPageType ?? 'PAGE'
  const ctr = item.impressions > 0 ? (item.clicks / item.impressions) * 100 : 0
  const rankLabel = item.avgPositionTenths === null ? (isEn ? 'Unknown' : '未知') : `#${(item.avgPositionTenths / 10).toFixed(1)}`
  const isLowCtr = item.impressions >= G5_LOW_CTR_MIN_IMPRESSIONS && ctr < G5_LOW_CTR_THRESHOLD_PERCENT

  if (isEn) {
    const prefix = `Live page ${route} (${pageType}) · Status ${item.indexingStatus} · CTR ${ctr.toFixed(1)}% · Rank ${rankLabel}`
    const advice: string[] = []
    if (item.indexingStatus === 'BLOCKED_NOINDEX') {
      advice.push('Indexing anomaly (BLOCKED_NOINDEX): check page noindex/robots meta settings in /seo and republish if this page should be indexed.')
    } else if (item.indexingStatus === 'NOT_FOUND_404') {
      advice.push('Indexing anomaly (NOT_FOUND_404): configure a 301 redirect in /seo/redirects or restore the target route and republish.')
    } else if (item.indexingStatus === 'CANONICAL_MISMATCH') {
      advice.push(
        `Indexing anomaly (CANONICAL_MISMATCH): align canonical URL path in /seo with live route ${route} so search engines index the authoritative page.`,
      )
    } else if (item.indexingStatus === 'CRAWLED_NOT_INDEXED' || item.indexingStatus === 'DISCOVERED_NOT_INDEXED') {
      advice.push(
        `Indexing anomaly (${item.indexingStatus}): enrich ${route} in /editor or /products with confirmed product specifications and factory facts from the fact ledger.`,
      )
    }
    if (isLowCtr) {
      advice.push(
        'Low CTR (<4.0%): refine page meta title and summary strictly with confirmed tenant facts (MOQ, lead time, verified specs; no unverified certifications).',
      )
    }
    if (advice.length === 0) {
      advice.push('maintain factual meta summary aligned with published specifications.')
    }
    return `${prefix}: ${advice.join(' ')}`
  }

  const zhPrefix = `页面 ${route}（${pageType}）· 点击率 ${ctr.toFixed(1)}% · 平均排名 ${rankLabel}`
  const zhAdvice: string[] = []
  if (item.indexingStatus === 'BLOCKED_NOINDEX') {
    zhAdvice.push('收录异常（被 noindex 排除）：请前往 /seo 检查页面 robots / noindex 元标签设置，解除拦截后重新发布站点。')
  } else if (item.indexingStatus === 'NOT_FOUND_404') {
    zhAdvice.push(`收录异常（404 未找到）：请前往 /seo/redirects 为失效路径 ${route} 配置 301 永久重定向至对应有效产品或栏目页。`)
  } else if (item.indexingStatus === 'CANONICAL_MISMATCH') {
    zhAdvice.push(`收录异常（规范链接不一致）：请前往 /seo 将 canonical 规范路径对齐为线上路由 ${route}，避免权重分散。`)
  } else if (item.indexingStatus === 'CRAWLED_NOT_INDEXED' || item.indexingStatus === 'DISCOVERED_NOT_INDEXED') {
    zhAdvice.push(
      `收录异常（${item.indexingStatus === 'CRAWLED_NOT_INDEXED' ? '已抓取未收录' : '已发现未收录'}）：请在编辑器或产品库补充已确认的产品规格参数、工厂产能事实与站内内链。`,
    )
  }
  if (isLowCtr) {
    zhAdvice.push('点击率偏低（展示 ≥10 且 CTR <4.0%）：建议用事实账本中已确认的起订量（MOQ）、交期与核心规格优化页面标题和摘要（严禁写入未核验认证）。')
  }
  if (zhAdvice.length === 0) {
    zhAdvice.push('收录与点击率表现正常：请继续保持页面标题及摘要与已发布的确认事实一致。')
  }
  return `${zhPrefix}：${zhAdvice.join(' ')}`
}

const AUDIENCE_MEMBER_SQL: Readonly<Record<string, string>> = {
  TRADE_SHOW_OPTIN: 'true',
  GATED_WHITEPAPER_LEADS: `EXISTS (SELECT 1 FROM content_gated_lead_capture c WHERE c.tenant_id = $1::uuid AND c.buyer_email_norm = o.email)`,
  EXISTING_BUYERS: `EXISTS (SELECT 1 FROM inquiry i JOIN quote q ON q.tenant_id = i.tenant_id AND q.inquiry_id = i.id
                             WHERE i.tenant_id = $1::uuid AND lower(btrim(i.buyer_email)) = o.email AND q.status IN ('SENT', 'VIEWED', 'ACCEPTED'))`,
}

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

export async function queryTenantG5RouteCatalog(tx: Pick<Tx, 'query'>, tenantId: string): Promise<G5SiteRouteCatalog> {
  const [siteMetaRes, livePages, prodsRes, organicRes] = await Promise.all([
    tx.query<{
      tenant_slug: string
      default_locale: string | null
      locales: string[] | null
      has_live_release: boolean
      active_domain: string | null
    }>(
      `SELECT t.slug AS tenant_slug,
              s.default_locale,
              s.locales,
              EXISTS (
                SELECT 1 FROM site_release r
                 WHERE r.tenant_id = t.id AND s.id IS NOT NULL AND r.id = s.current_release_id AND r.status = 'LIVE'
              ) AS has_live_release,
              (SELECT d.hostname FROM site_domain d WHERE d.tenant_id = t.id AND d.status = 'ACTIVE' ORDER BY d.is_primary DESC, d.created_at ASC LIMIT 1) AS active_domain
         FROM tenant t
         LEFT JOIN site s ON s.tenant_id = t.id
        WHERE t.id = $1::uuid
        LIMIT 1`,
      [tenantId],
    ),
    queryTenantLiveReleasePages(tx, tenantId),
    tx.query<{ id: string; slug: string; name_zh: string }>(
      `SELECT id::text AS id, slug, name_zh
         FROM product
        WHERE tenant_id = $1::uuid AND status = 'ACTIVE'
        ORDER BY sort_order ASC, created_at DESC
        LIMIT 200`,
      [tenantId],
    ),
    tx.query<{ n: number }>(
      `SELECT count(*)::int AS n
         FROM analytics_event
        WHERE tenant_id = $1::uuid
          AND event_type = 'PAGE_VIEW'
          AND channel = 'ORGANIC_SEARCH'`,
      [tenantId],
    ),
  ])

  const meta = siteMetaRes.rows[0]
  const rootDomain = (process.env.PLATFORM_SITE_ROOT_DOMAIN ?? '').trim() || 'residential-agent.com'
  const host = meta?.active_domain?.trim() || (meta?.tenant_slug ? `${meta.tenant_slug}.${rootDomain}` : null)

  return {
    hasLiveRelease: Boolean(meta?.has_live_release),
    defaultLocale: meta?.default_locale?.trim() || 'en',
    enabledLocales: Array.isArray(meta?.locales) && meta.locales.length > 0 ? meta.locales.map(String) : ['en'],
    siteBaseUrl: host ? `https://${host}` : null,
    livePages,
    catalogProducts: prodsRes.rows.map((p) => ({
      id: String(p.id),
      slug: String(p.slug),
      route: `/products/${String(p.slug)}`,
      nameZh: String(p.name_zh),
    })),
    organicPageviewsCount: Number(organicRes.rows[0]?.n ?? 0),
  }
}

export async function loadG5SiteRouteCatalog(session: AdminSession): Promise<G5SiteRouteCatalog> {
  try {
    const db = await getDb()
    return await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) =>
      queryTenantG5RouteCatalog(tx, session.tenantId),
    )
  } catch {
    return {
      hasLiveRelease: false,
      defaultLocale: 'en',
      enabledLocales: ['en'],
      siteBaseUrl: null,
      livePages: [],
      catalogProducts: [],
      organicPageviewsCount: 0,
    }
  }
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

function inferUnboundPageType(pagePath: string, indexingStatus: string): string | null {
  if (indexingStatus === 'NOT_FOUND_404') return 'NOT_FOUND_404'
  if (pagePath === '/products' || /^\/[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*\/products$/.test(pagePath)) return 'PRODUCT_LIST'
  if (pagePath.startsWith('/products/') || /^\/[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*\/products\//.test(pagePath)) return 'PRODUCT_DETAIL'
  if (pagePath === '/contact' || pagePath.endsWith('/contact')) return 'CONTACT'
  if (pagePath === '/privacy' || pagePath.endsWith('/privacy') || pagePath === '/terms' || pagePath.endsWith('/terms')) return 'LEGAL'
  return null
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
            ORDER BY (m.indexing_status <> 'INDEXED') DESC, m.impressions DESC, m.created_at DESC
            LIMIT 200`,
          [session.tenantId],
        ),
      ])
      const liveById = new Map<string, G5LiveReleasePageItem>()
      for (const lp of livePages) {
        if (!liveById.has(lp.id)) liveById.set(lp.id, lp)
      }
      return res.rows.map((r) => {
        const boundPageId = typeof r.bound_page_id === 'string' ? r.bound_page_id : null
        const pagePath = String(r.page_path)
        const indexingStatus = String(r.indexing_status ?? 'INDEXED')
        const liveMatch = boundPageId
          ? (livePages.find((lp) => lp.id === boundPageId && (pagePath === lp.localizedPath || pagePath === lp.route)) ?? liveById.get(boundPageId))
          : undefined
        return {
          id: String(r.id),
          searchEngine: String(r.search_engine),
          queryText: String(r.query_text),
          pagePath,
          boundPageId,
          boundPageRoute: liveMatch?.route ?? (typeof r.page_route === 'string' ? r.page_route : pagePath),
          boundPageLocale: liveMatch?.locale ?? null,
          boundPageType: liveMatch?.pageType ?? (typeof r.page_type === 'string' ? r.page_type : inferUnboundPageType(pagePath, indexingStatus)),
          indexingStatus,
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

/** Counts over every recorded row; the list above only shows the first 200. */
export async function loadG5SearchTotals(session: AdminSession): Promise<{ readonly queries: number; readonly anomalies: number; readonly lowCtr: number }> {
  const db = await getDb()
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const res = await tx.query<{ queries: number; anomalies: number; low_ctr: number }>(
      `SELECT count(*)::int AS queries,
              (count(*) FILTER (WHERE indexing_status <> 'INDEXED'))::int AS anomalies,
              (count(*) FILTER (WHERE impressions >= $2 AND clicks * 100 < impressions * $3))::int AS low_ctr
         FROM search_query_metric WHERE tenant_id = $1::uuid`,
      [session.tenantId, G5_LOW_CTR_MIN_IMPRESSIONS, G5_LOW_CTR_THRESHOLD_PERCENT],
    )
    const r = res.rows[0]
    return { queries: r?.queries ?? 0, anomalies: r?.anomalies ?? 0, lowCtr: r?.low_ctr ?? 0 }
  })
}

export async function loadG6OpenApiWorkspace(session: AdminSession): Promise<OpenApiWorkspaceData> {
  const outboundEnabled = Boolean(process.env.APP_PROFILE?.trim() || process.env.WEBHOOK_OUTBOUND_ENABLED === 'true')
  try {
    const db = await getDb()
    return await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const member = await tx.query<{ role: string }>(
        `SELECT role FROM membership WHERE tenant_id = $1::uuid AND user_id = $2::uuid AND status = 'ACTIVE' LIMIT 1`,
        [session.tenantId, session.userId],
      )
      const keys = await tx.query<Record<string, unknown>>(
        `SELECT id, key_label, key_prefix, scopes, revoked_at, last_used_at
         FROM tenant_open_api_key
         WHERE tenant_id = $1::uuid
           -- every active key stays listed so it can be revoked; only the revoked history is capped
           AND (revoked_at IS NULL OR id IN (SELECT id FROM tenant_open_api_key
                 WHERE tenant_id = $1::uuid AND revoked_at IS NOT NULL ORDER BY created_at DESC LIMIT 20))
         ORDER BY created_at DESC`,
        [session.tenantId],
      )
      const hooks = await tx.query<Record<string, unknown>>(
        `SELECT w.id, w.target_url, w.subscribed_events, w.active, w.delivery_verified, w.last_status_code, w.last_dry_run_at, w.last_dry_run_signature,
                l.delivery_status AS latest_delivery_status, l.http_status_code AS latest_delivery_http_status
           FROM tenant_webhook_endpoint w
           LEFT JOIN LATERAL (
             SELECT d.delivery_status, d.http_status_code FROM tenant_webhook_delivery d
              WHERE d.tenant_id = w.tenant_id AND d.webhook_id = w.id
              ORDER BY d.created_at DESC LIMIT 1
           ) l ON true
          WHERE w.tenant_id = $1::uuid
          ORDER BY w.created_at DESC
          LIMIT 20`,
        [session.tenantId],
      )
      const deliveries = await tx.query<Record<string, unknown>>(
        `SELECT d.id, d.webhook_id, w.target_url, d.event_type, d.signature_header, d.delivery_status,
                d.http_status_code, d.response_excerpt, d.delivered_at, d.payload, d.created_at, d.attempts, d.next_attempt_at
           FROM tenant_webhook_delivery d
           JOIN tenant_webhook_endpoint w ON w.tenant_id = d.tenant_id AND w.id = d.webhook_id
          WHERE d.tenant_id = $1::uuid
          ORDER BY d.created_at DESC
          LIMIT 25`,
        [session.tenantId],
      )
      return {
        canManage: member.rows[0]?.role === 'OWNER' || member.rows[0]?.role === 'ADMIN',
        outboundDispatchEnabled: outboundEnabled,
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
          lastStatusCode: r.last_status_code === null || r.last_status_code === undefined ? null : Number(r.last_status_code),
          lastDryRunAt: r.last_dry_run_at instanceof Date ? r.last_dry_run_at.toISOString() : typeof r.last_dry_run_at === 'string' ? r.last_dry_run_at : null,
          lastDryRunSignature: typeof r.last_dry_run_signature === 'string' ? r.last_dry_run_signature : null,
          latestDeliveryStatus: typeof r.latest_delivery_status === 'string' ? r.latest_delivery_status : null,
          latestDeliveryHttpStatus:
            r.latest_delivery_http_status === null || r.latest_delivery_http_status === undefined ? null : Number(r.latest_delivery_http_status),
        })),
        deliveries: deliveries.rows.map((r) => {
          const payloadObj = r.payload && typeof r.payload === 'object' ? (r.payload as Record<string, unknown>) : {}
          const dataObj = payloadObj.data && typeof payloadObj.data === 'object' ? (payloadObj.data as Record<string, unknown>) : payloadObj
          const summary =
            typeof dataObj.summary === 'string' && dataObj.summary.trim().length > 0
              ? dataObj.summary.trim()
              : typeof payloadObj.summary === 'string' && payloadObj.summary.trim().length > 0
                ? payloadObj.summary.trim()
                : payloadObj.dryRun === true
                  ? 'Local HMAC dry-run envelope'
                  : typeof dataObj.source === 'string'
                    ? `Live ${String(r.event_type)} (${dataObj.source})`
                    : `Signed ${String(r.event_type)} delivery`
          return {
            id: String(r.id),
            webhookId: String(r.webhook_id),
            targetUrl: String(r.target_url),
            eventType: String(r.event_type),
            signatureHeader: String(r.signature_header),
            deliveryStatus: String(r.delivery_status),
            httpStatusCode: r.http_status_code === null || r.http_status_code === undefined ? null : Number(r.http_status_code),
            responseExcerpt: typeof r.response_excerpt === 'string' ? r.response_excerpt : null,
            deliveredAt: r.delivered_at instanceof Date ? r.delivered_at.toISOString() : typeof r.delivered_at === 'string' ? r.delivered_at : null,
            payloadSummary: summary,
            // sent again by hand: it carries the delivery id of the earlier one, which the receiver sees
            resendOf: typeof payloadObj.deliveryId === 'string' && payloadObj.deliveryId !== String(r.id) ? payloadObj.deliveryId : null,
            createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at ?? ''),
            attempts: Number(r.attempts),
            nextAttemptAt: r.next_attempt_at instanceof Date ? r.next_attempt_at.toISOString() : null,
          }
        }),
      }
    })
  } catch {
    return { canManage: false, outboundDispatchEnabled: outboundEnabled, keys: [], webhooks: [], deliveries: [] }
  }
}

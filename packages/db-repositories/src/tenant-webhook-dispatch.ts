import { createHmac, randomUUID } from 'node:crypto'
import { lookup as nodeDnsLookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import type { Db, Tx } from '@platform/db'
import { openWebhookSecret } from './webhook-secret.ts'

export const TENANT_WEBHOOK_EVENTS = ['inquiry.created', 'payment.received', 'site.published', 'quote.sent'] as const
export type TenantWebhookEventType = (typeof TENANT_WEBHOOK_EVENTS)[number]

export type WebhookDnsLookupFn = (hostname: string) => Promise<readonly { readonly address: string; readonly family: number }[]>

/** Pauses before the second and later sends; after the last one the delivery stays failed */
export const WEBHOOK_RETRY_DELAYS_SECONDS = [60, 300, 1800, 7200, 43_200] as const
export const WEBHOOK_MAX_ATTEMPTS = WEBHOOK_RETRY_DELAYS_SECONDS.length + 1

interface HookRow {
  readonly webhook_id: string
  readonly target_url: string
  readonly signing_secret_ref: string
}

export interface DispatchedWebhookOutcome {
  readonly deliveryId: string
  readonly webhookId: string
  readonly targetUrl: string
  readonly eventType: TenantWebhookEventType
  readonly deliveryStatus: 'DELIVERED' | 'FAILED'
  readonly httpStatusCode: number | null
  readonly signatureHeader: string
  readonly responseExcerpt: string | null
}

function isBlockedIpv4Parts(parts: readonly number[]): boolean {
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true
  const a = parts[0] ?? 0
  const b = parts[1] ?? 0
  const c = parts[2] ?? 0
  if (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && c === 0) ||
    (a === 192 && b === 0 && c === 2) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224
  ) {
    return true
  }
  return false
}

export function isBlockedWebhookIpAddress(rawIp: string): boolean {
  const cleaned =
    rawIp
      .trim()
      .toLowerCase()
      .replace(/^\[|\]$/g, '')
      .split('%', 1)[0] ?? ''
  if (!cleaned) return true

  const ipVer = isIP(cleaned)
  if (ipVer === 4) {
    return isBlockedIpv4Parts(cleaned.split('.').map((p) => Number(p)))
  }
  if (ipVer !== 6) return true

  if (cleaned === '::' || cleaned === '::1') return true
  if (
    cleaned.startsWith('fc') ||
    cleaned.startsWith('fd') ||
    cleaned.startsWith('fe8') ||
    cleaned.startsWith('fe9') ||
    cleaned.startsWith('fea') ||
    cleaned.startsWith('feb') ||
    cleaned.startsWith('ff')
  ) {
    return true
  }

  // IPv4-mapped IPv6 addresses: ::ffff:127.0.0.1 or ::ffff:7f00:0001
  const dottedMapped = /^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/i.exec(cleaned)
  if (dottedMapped?.[1]) {
    return isBlockedIpv4Parts(dottedMapped[1].split('.').map((p) => Number(p)))
  }
  const hexMapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(cleaned)
  if (hexMapped?.[1] && hexMapped[2]) {
    const hi = Number.parseInt(hexMapped[1], 16)
    const lo = Number.parseInt(hexMapped[2], 16)
    return isBlockedIpv4Parts([(hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff])
  }

  return false
}

export function isSyntacticallySafePublicHttpsWebhookUrl(rawUrl: string): boolean {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    return false
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return false
  const host = parsed.hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    return false
  }
  if (isIP(host) !== 0) {
    return !isBlockedWebhookIpAddress(host)
  }
  return host.includes('.')
}

function isRfc2606ReservedTestDomain(host: string): boolean {
  return (
    host.endsWith('.example') ||
    host === 'example.com' ||
    host.endsWith('.example.com') ||
    host === 'example.org' ||
    host.endsWith('.example.org') ||
    host === 'example.net' ||
    host.endsWith('.example.net') ||
    host.endsWith('.test')
  )
}

export async function verifyWebhookTargetUrlAndDns(
  rawUrl: string,
  options?: {
    readonly lookupImpl?: WebhookDnsLookupFn
    readonly allowRfc2606WhenFetchMocked?: boolean
  },
): Promise<{ readonly ok: true; readonly url: URL } | { readonly ok: false; readonly reason: string }> {
  if (!isSyntacticallySafePublicHttpsWebhookUrl(rawUrl)) {
    return { ok: false, reason: 'ssrf_blocked_invalid_or_private_url' }
  }
  const parsed = new URL(rawUrl)
  const host = parsed.hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')

  if (isIP(host) !== 0) {
    return isBlockedWebhookIpAddress(host) ? { ok: false, reason: `ssrf_blocked_literal_ip:${host}` } : { ok: true, url: parsed }
  }

  // a stand-in receiver under a reserved test domain: nothing leaves this machine, so no DNS request either
  if (options?.allowRfc2606WhenFetchMocked && isRfc2606ReservedTestDomain(host)) return { ok: true, url: parsed }

  const lookupFn: WebhookDnsLookupFn = options?.lookupImpl ?? ((h: string) => nodeDnsLookup(h, { all: true, verbatim: true }))

  try {
    const records = await lookupFn(host)
    if (!records || records.length === 0) {
      return { ok: false, reason: 'dns_lookup_empty' }
    }
    for (const rec of records) {
      if (isBlockedWebhookIpAddress(rec.address)) {
        return { ok: false, reason: `ssrf_blocked_resolved_ip:${rec.address}` }
      }
    }
    return { ok: true, url: parsed }
  } catch (err) {
    const code = typeof err === 'object' && err !== null && 'code' in err ? String((err as { code?: unknown }).code ?? '') : ''
    return { ok: false, reason: `dns_lookup_failed${code ? `:${code}` : ''}` }
  }
}

export function computeTenantWebhookHmac(signingSecret: string, timestampSec: number, rawBody: string): string {
  return createHmac('sha256', signingSecret).update(`${timestampSec}.${rawBody}`, 'utf8').digest('hex')
}

async function runScopedTx<T>(
  db: Db,
  actorMode: 'public' | 'member',
  tenantId: string,
  userId: string | undefined,
  readOnly: boolean,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  if (actorMode === 'public') {
    return db.asPublic({ tenantId }, fn)
  }
  if (!userId) {
    throw new Error('member webhook dispatch requires userId')
  }
  return db.asTenant({ tenantId, userId, actor: 'MEMBER', ...(readOnly ? { readOnly: true } : {}) }, fn)
}

async function sendWebhook(
  hook: HookRow,
  input: {
    readonly tenantId: string
    readonly eventType: TenantWebhookEventType
    readonly data: unknown
    readonly deliveryId: string
    readonly fetchImpl?: typeof fetch
    readonly lookupImpl?: WebhookDnsLookupFn
    readonly timeoutMs?: number
  },
) {
  const { deliveryId } = input
  const fetchFn = input.fetchImpl ?? globalThis.fetch
  const isMockedFetch = input.fetchImpl !== undefined || (typeof fetchFn === 'function' && 'mock' in (fetchFn as unknown as Record<string, unknown>))
  const timestampSec = Math.floor(Date.now() / 1000)
  const envelopeObj = {
    data: input.data,
    event: input.eventType,
    tenantId: input.tenantId,
    timestamp: timestampSec,
    webhookId: hook.webhook_id,
    deliveryId,
  }
  const rawBody = JSON.stringify(envelopeObj)
  // Decrypted only here, for this send. Without it nothing is sent and the delivery is recorded as failed
  const secret = openWebhookSecret(hook.signing_secret_ref, input.tenantId)
  const signatureHeader = secret === null ? '' : `sha256=${computeTenantWebhookHmac(secret, timestampSec, rawBody)}`

  let deliveryStatus: 'DELIVERED' | 'FAILED' = 'FAILED'
  let httpStatusCode: number | null = null
  let responseExcerpt: string | null = null

  // one limit for the whole send: the DNS lookup counts as much as the request
  const signal = AbortSignal.timeout(input.timeoutMs ?? 5000)
  const verified =
    secret === null
      ? ({ ok: false, reason: 'signing_secret_unavailable' } as const)
      : await Promise.race([
          verifyWebhookTargetUrlAndDns(hook.target_url, {
            lookupImpl: input.lookupImpl,
            allowRfc2606WhenFetchMocked: isMockedFetch && !input.lookupImpl,
          }),
          new Promise<{ readonly ok: false; readonly reason: string }>((resolve) =>
            signal.addEventListener('abort', () => resolve({ ok: false, reason: 'dns_timeout' }), { once: true }),
          ),
        ])

  if (!verified.ok) {
    deliveryStatus = 'FAILED'
    responseExcerpt = verified.reason
  } else {
    try {
      const res = await fetchFn(verified.url.toString(), {
        method: 'POST',
        redirect: 'error',
        signal,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'User-Agent': 'TradePlatform-Webhook/1.0',
          'X-Webhook-Event': input.eventType,
          'X-Webhook-Delivery-Id': deliveryId,
          'X-Webhook-Timestamp': String(timestampSec),
          'X-Webhook-Signature': signatureHeader,
        },
        body: rawBody,
      })
      httpStatusCode = res.status
      // PostgreSQL text cannot hold a NUL byte: storing one would fail the whole result
      const text = (await res.text().catch(() => '')).replaceAll('\u0000', '').trim()
      if (res.status >= 200 && res.status < 300) {
        deliveryStatus = 'DELIVERED'
        responseExcerpt = text ? text.slice(0, 240) : `HTTP ${res.status}`
      } else {
        deliveryStatus = 'FAILED'
        responseExcerpt = text ? text.slice(0, 240) : `HTTP ${res.status}`
      }
    } catch (err) {
      deliveryStatus = 'FAILED'
      responseExcerpt = (err instanceof Error ? err.message : 'webhook_network_error').slice(0, 240)
    }
  }
  return { rawBody, signatureHeader, deliveryStatus, httpStatusCode, responseExcerpt }
}

export async function dispatchTenantWebhooksForEvent(params: {
  readonly db: Db
  readonly actorMode: 'public' | 'member'
  readonly tenantId: string
  readonly userId?: string
  readonly webhookId?: string
  readonly redeliveryOf?: string
  readonly eventType: TenantWebhookEventType
  readonly payload: Readonly<Record<string, unknown>>
  readonly fetchImpl?: typeof fetch
  readonly lookupImpl?: WebhookDnsLookupFn
}): Promise<readonly DispatchedWebhookOutcome[]> {
  const hooks = await runScopedTx(params.db, params.actorMode, params.tenantId, params.userId, true, async (tx) => {
    const res = await tx.query<HookRow & Record<string, unknown>>(
      'SELECT webhook_id::text AS webhook_id, target_url, signing_secret_ref FROM g6_list_active_webhooks_for_event($1::uuid, $2)',
      [params.tenantId, params.eventType],
    )
    return res.rows
  })

  const filtered = params.webhookId ? hooks.filter((h) => h.webhook_id === params.webhookId) : hooks
  if (filtered.length === 0) return []

  const outcomes: DispatchedWebhookOutcome[] = []

  for (const hook of filtered) {
    const rowId = randomUUID()
    // a send again keeps the id the receiver already knows; its record is a row of its own
    const deliveryId = params.redeliveryOf ?? rowId
    const { rawBody, signatureHeader, deliveryStatus, httpStatusCode, responseExcerpt } = await sendWebhook(hook, {
      ...params,
      data: params.payload,
      deliveryId,
    })

    await runScopedTx(params.db, params.actorMode, params.tenantId, params.userId, false, async (tx) => {
      await tx.query('SELECT g6_record_webhook_delivery_result($1::uuid, $2::uuid, $3::uuid, $4, $5::jsonb, $6, $7, $8, $9)', [
        rowId,
        params.tenantId,
        hook.webhook_id,
        params.eventType,
        rawBody,
        signatureHeader,
        deliveryStatus,
        httpStatusCode,
        responseExcerpt,
      ])
    })

    outcomes.push({
      deliveryId,
      webhookId: hook.webhook_id,
      targetUrl: hook.target_url,
      eventType: params.eventType,
      deliveryStatus,
      httpStatusCode,
      signatureHeader,
      responseExcerpt,
    })
  }

  return outcomes
}

/**
 * Sends the failed deliveries whose time has come, for every workspace; run by the minute job under the worker's database
 * entry. Each send repeats the address checks and uses the endpoint as it is now, with the delivery id of the first one.
 */
export async function retryDueWebhookDeliveries(
  db: Db,
  options: {
    readonly fetchImpl?: typeof fetch
    readonly lookupImpl?: WebhookDnsLookupFn
    readonly limit?: number
    /** one workspace's share of a run, so that its slow or failing endpoint does not take the others' turn */
    readonly perTenant?: number
    /** no further delivery is taken once the run has lasted this long; the rest stay due */
    readonly budgetMs?: number
  } = {},
): Promise<{ readonly delivered: number; readonly failed: number }> {
  const system = { workflowKey: 'g6.webhook.retry', runId: randomUUID() }
  const total = { delivered: 0, failed: 0 }
  const taken = new Map<string, number>()
  const started = Date.now()
  for (let i = 0; i < (options.limit ?? 50) && Date.now() - started < (options.budgetMs ?? 20_000); i += 1) {
    const full = [...taken].filter(([, n]) => n >= (options.perTenant ?? 2)).map(([tenantId]) => tenantId)
    const due = await db.asSystem(system, async (tx) => {
      // taken for ten minutes, so that an overlapping run leaves it alone and a crashed one does not lose it
      const { rows } = await tx.query<{
        id: string
        tenant_id: string
        webhook_id: string
        event_type: TenantWebhookEventType
        payload: { data?: unknown; deliveryId?: string }
        attempts: number
      }>(
        `UPDATE tenant_webhook_delivery SET next_attempt_at = now() + interval '10 minutes'
          WHERE id = (SELECT id FROM tenant_webhook_delivery WHERE delivery_status = 'FAILED' AND next_attempt_at <= now()
                         AND NOT tenant_id = ANY ($1::uuid[])
                       ORDER BY next_attempt_at LIMIT 1 FOR UPDATE SKIP LOCKED)
          RETURNING id::text, tenant_id::text, webhook_id::text, event_type, payload, attempts`,
        [full],
      )
      const row = rows[0]
      if (!row) return null
      const hook = (
        await tx.query<HookRow & Record<string, unknown>>(
          `SELECT id::text AS webhook_id, target_url, signing_secret_ref FROM tenant_webhook_endpoint
            WHERE tenant_id = $1::uuid AND id = $2::uuid AND active AND $3 = ANY (subscribed_events)`,
          [row.tenant_id, row.webhook_id, row.event_type],
        )
      ).rows[0]
      // switched off or unsubscribed since: nothing more is sent
      if (!hook)
        await tx.query('UPDATE tenant_webhook_delivery SET next_attempt_at = NULL WHERE tenant_id = $1::uuid AND id = $2::uuid', [row.tenant_id, row.id])
      return { row, hook }
    })
    if (!due) break
    const { row, hook } = due
    taken.set(row.tenant_id, (taken.get(row.tenant_id) ?? 0) + 1)
    if (!hook) continue

    const attempts = row.attempts + 1
    const pause = attempts < WEBHOOK_MAX_ATTEMPTS ? (WEBHOOK_RETRY_DELAYS_SECONDS[attempts - 1] ?? null) : null
    // one row's error is its own: the attempt still counts and the run goes on
    try {
      const sent = await sendWebhook(hook, {
        tenantId: row.tenant_id,
        eventType: row.event_type,
        data: row.payload.data,
        deliveryId: row.payload.deliveryId ?? row.id,
        fetchImpl: options.fetchImpl,
        lookupImpl: options.lookupImpl,
      })
      await db.asSystem(system, async (tx) => {
        // next_attempt_at is cleared when the merchant sends it again by hand meanwhile; that is not undone
        await tx.query(
          `UPDATE tenant_webhook_delivery
              SET delivery_status = $3, http_status_code = $4, response_excerpt = left($5, 500), signature_header = $6, attempts = $7,
                  delivered_at = CASE WHEN $3 = 'DELIVERED' THEN now() END, next_attempt_at = now() + make_interval(secs => $8::int)
            WHERE tenant_id = $1::uuid AND id = $2::uuid AND next_attempt_at IS NOT NULL`,
          [
            row.tenant_id,
            row.id,
            sent.deliveryStatus,
            sent.httpStatusCode,
            sent.responseExcerpt,
            sent.signatureHeader,
            attempts,
            sent.deliveryStatus === 'FAILED' ? pause : null,
          ],
        )
        await tx.query(
          `UPDATE tenant_webhook_endpoint SET last_status_code = coalesce($3, last_status_code), delivery_verified = delivery_verified OR $4
            WHERE tenant_id = $1::uuid AND id = $2::uuid`,
          [row.tenant_id, row.webhook_id, sent.httpStatusCode, sent.deliveryStatus === 'DELIVERED'],
        )
      })
      total[sent.deliveryStatus === 'DELIVERED' ? 'delivered' : 'failed'] += 1
    } catch (error) {
      console.error(`webhook retry ${row.id} failed`, error instanceof Error ? error.message : error)
      await db.asSystem(system, (tx) =>
        tx.query(
          `UPDATE tenant_webhook_delivery SET attempts = $3, next_attempt_at = now() + make_interval(secs => $4::int)
            WHERE tenant_id = $1::uuid AND id = $2::uuid AND next_attempt_at IS NOT NULL`,
          [row.tenant_id, row.id, attempts, pause],
        ),
      )
      total.failed += 1
    }
  }
  return total
}

export function extractUtmFromSearchParams(searchParams?: URLSearchParams | Readonly<Record<string, string | undefined>> | null): Record<string, string> {
  if (!searchParams) return {}
  const readKey = (k: string): string | undefined => {
    if (searchParams instanceof URLSearchParams) {
      return searchParams.get(k) ?? undefined
    }
    return (searchParams as Readonly<Record<string, string | undefined>>)[k]
  }

  const out: Record<string, string> = {}
  const pairs: readonly [string, readonly string[]][] = [
    ['source', ['utm_source', 'utmSource', 'source']],
    ['medium', ['utm_medium', 'utmMedium', 'medium']],
    ['campaign', ['utm_campaign', 'utmCampaign', 'campaign']],
    ['term', ['utm_term', 'utmTerm', 'term']],
    ['content', ['utm_content', 'utmContent', 'content']],
  ]
  for (const [canonical, aliases] of pairs) {
    for (const alias of aliases) {
      const val = readKey(alias)?.trim()
      if (val) {
        out[canonical] = val.slice(0, 200)
        break
      }
    }
  }
  return out
}

export async function recordPublicStorefrontPageviewInDb(
  edgeDb: Db,
  params: {
    readonly tenantId: string
    readonly siteId?: string | null
    readonly pagePath: string
    readonly referrer?: string | null
    readonly searchParams?: URLSearchParams | Readonly<Record<string, string | undefined>> | null
    /** G1-02 当日访客种子（已是哈希）；不给时数据库按页面与来源域名计。 */
    readonly visitorSeed?: string | null
    /** G1-03 CDN 按来源地址给出的两位国家代码；XX、T1 等不是国家的不记。 */
    readonly visitorCountry?: string | null
  },
): Promise<boolean> {
  const utm = extractUtmFromSearchParams(params.searchParams)
  const country = params.visitorCountry?.trim().toUpperCase() ?? ''
  return edgeDb.asPublic({ tenantId: params.tenantId }, async (tx) => {
    if (/^[A-Z]{2}$/.test(country) && country !== 'XX') await tx.query("SELECT set_config('app.visitor_country', $1, true)", [country])
    if (params.visitorSeed) await tx.query("SELECT set_config('app.visitor_seed', $1, true)", [params.visitorSeed])
    const res = await tx.query<{ ok: boolean }>('SELECT edge_record_public_pageview($1::uuid, $2, $3, $4::jsonb) AS ok', [
      params.siteId ?? null,
      params.pagePath,
      params.referrer ?? null,
      JSON.stringify(utm),
    ])
    return Boolean(res.rows[0]?.ok)
  })
}

/** G1-01 浏览以外的站点事件。买家端按列写入（0800 的列授权与 public_track 策略），访客哈希的算法与页面浏览相同。 */
export async function recordPublicStorefrontEventInDb(
  edgeDb: Db,
  params: {
    readonly tenantId: string
    readonly eventType: 'FILE_DOWNLOAD' | 'FORM_START' | 'FORM_SUBMIT' | 'WHATSAPP_CLICK' | 'EMAIL_CLICK' | 'PHONE_CLICK' | 'LOCALE_SWITCH'
    readonly pagePath: string
    readonly visitorSeed: string
    readonly locale?: string | null
    readonly assetId?: string | null
  },
): Promise<void> {
  await edgeDb.asPublic({ tenantId: params.tenantId }, async (tx) => {
    await tx.query(
      `INSERT INTO analytics_event (tenant_id, event_type, visitor_hash, page_path, locale, asset_id)
       VALUES ($1::uuid, $2,
               encode(sha256(convert_to(to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD') || ':' || $1::text || ':' || $3::text, 'UTF8')), 'hex'),
               $4, CASE WHEN $5::text = ANY (app_site_locales()) THEN $5::text END, $6::uuid)`,
      [params.tenantId, params.eventType, params.visitorSeed, params.pagePath, params.locale ?? null, params.assetId ?? null],
    )
  })
}

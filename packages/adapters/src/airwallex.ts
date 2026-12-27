// Airwallex Payment Acceptance adapter (E2-11: create, query, refund, webhook). Shapes follow the official documentation:
//   token    POST /api/v1/authentication/login        https://www.airwallex.com/docs/api/authentication/api_access_token
//   create   POST /api/v1/pa/payment_intents/create   https://www.airwallex.com/docs/api/payments/payment_intents/create
//   query    GET  /api/v1/pa/payment_intents/{id}     https://www.airwallex.com/docs/api/payments/payment_intents/retrieve
//   refund   POST /api/v1/pa/refunds/create           https://www.airwallex.com/docs/api/payments/refunds/create
//   webhook  x-timestamp + x-signature                https://www.airwallex.com/docs/developer-tools/webhooks/listen-for-webhook-events
// Hosts: https://www.airwallex.com/docs/api/authentication/api_access/login (production and sandbox, formerly "demo").
// Refund events (refund.received, .accepted, .settled, .failed): https://www.airwallex.com/docs/payments/payment-operations/manage-payments/refunds
// Dispute events (payment_dispute.*): https://www.airwallex.com/docs/api/payments/payment_disputes
// JPY, KRW and VND have no decimals: https://www.airwallex.com/docs/payments/reference/supported-currencies
// Amounts travel in MAJOR units: "The amount to charge specified in major units as defined by ISO 4217. For example, $9.99 is
// represented as 9.99." https://www.airwallex.com/docs/payments/get-started/using-payments-intent-api
// So a currency without decimals (JPY, KRW, VND: https://www.airwallex.com/docs/payments/reference/supported-currencies) travels
// as the whole number (their JPY example: https://www.airwallex.com/docs/payments/payment-methods/apac/7-eleven-japan/desktopmobile-website-browser).
// Inside the platform amounts stay integers in minor units.
// Card data never passes through here: the buyer types it on Airwallex's hosted page.
import { createHmac, timingSafeEqual } from 'node:crypto'
import { currencyExponent } from '@platform/core'

export const AIRWALLEX_HOSTS = { prod: 'https://api.airwallex.com', sandbox: 'https://api.sandbox.airwallex.com' } as const
export type AirwallexEnv = keyof typeof AIRWALLEX_HOSTS

export interface AirwallexAuth {
  readonly clientId: string
  readonly apiKey: string
  readonly env: AirwallexEnv
}

export interface AirwallexIntent {
  readonly id: string
  readonly status: string
  readonly currency: string
  readonly amountMinor: bigint
  /** Present only when the provider reports money captured */
  readonly capturedMinor: bigint | null
  readonly clientSecret: string | null
  /** Our own order reference, as the provider holds it */
  readonly merchantOrderId: string | null
  readonly lastAttemptStatus: string | null
}

export class AirwallexError extends Error {
  // Plain fields, not parameter properties: the timer script runs this file with Node's type stripping
  readonly step: string
  readonly status: number
  constructor(step: string, status: number) {
    super(`Airwallex ${step} failed (${status})`)
    this.step = step
    this.status = status
  }
}

const exponent = (currency: string) => currencyExponent(currency)

export function toMajorAmount(minor: bigint, currency: string): number {
  return Number(minor) / 10 ** exponent(currency)
}

/** Refuses an amount with more decimals than the currency has instead of rounding it */
export function toMinorAmount(major: unknown, currency: string): bigint {
  const scaled = typeof major === 'number' ? major * 10 ** exponent(currency) : Number.NaN
  if (!Number.isFinite(scaled) || scaled < 0 || Math.abs(scaled - Math.round(scaled)) > 1e-4) throw new AirwallexError('amount', 0)
  return BigInt(Math.round(scaled))
}

function readIntent(body: Record<string, unknown>, step: string): AirwallexIntent {
  const { id, status, currency } = body
  if (typeof id !== 'string' || typeof status !== 'string' || typeof currency !== 'string') throw new AirwallexError(step, 0)
  const attempt = body.latest_payment_attempt as { status?: unknown } | undefined
  return {
    id,
    status,
    currency,
    amountMinor: toMinorAmount(body.amount, currency),
    capturedMinor: typeof body.captured_amount === 'number' && body.captured_amount > 0 ? toMinorAmount(body.captured_amount, currency) : null,
    clientSecret: typeof body.client_secret === 'string' ? body.client_secret : null,
    merchantOrderId: typeof body.merchant_order_id === 'string' ? body.merchant_order_id : null,
    lastAttemptStatus: typeof attempt?.status === 'string' ? attempt.status : null,
  }
}

export interface AirwallexClient {
  readonly env: AirwallexEnv
  createIntent(input: { requestId: string; merchantOrderId: string; amountMinor: bigint; currency: string; returnUrl: string }): Promise<AirwallexIntent>
  retrieveIntent(intentId: string): Promise<AirwallexIntent>
  /** After this the buyer can no longer pay the intent */
  cancelIntent(intentId: string): Promise<AirwallexIntent>
  refund(input: { requestId: string; intentId: string; amountMinor: bigint; currency: string; reason?: string }): Promise<{ id: string; status: string }>
}

// One token per credential pair, reused until shortly before the expiry the provider states (30 minutes)
const tokens = new Map<string, { token: string; until: number }>()

export function createAirwallexClient(credentials: AirwallexAuth, fetchImpl: typeof fetch = (...args) => fetch(...args)): AirwallexClient {
  const host = AIRWALLEX_HOSTS[credentials.env]
  const cacheKey = `${host}|${credentials.clientId}|${createHmac('sha256', credentials.apiKey).update('token').digest('hex')}`

  async function call(step: string, path: string, init: { method: string; headers: Record<string, string>; body?: string }) {
    const res = await fetchImpl(`${host}${path}`, { ...init, signal: AbortSignal.timeout(10_000) })
    if (!res.ok) throw new AirwallexError(step, res.status)
    return (await res.json()) as Record<string, unknown>
  }

  async function authorized(step: string, path: string, body?: unknown) {
    let cached = tokens.get(cacheKey)
    if (!cached || cached.until <= Date.now()) {
      const login = await call('login', '/api/v1/authentication/login', {
        method: 'POST',
        headers: { 'x-client-id': credentials.clientId, 'x-api-key': credentials.apiKey },
      })
      const expires = Date.parse(String(login.expires_at))
      if (typeof login.token !== 'string' || Number.isNaN(expires)) throw new AirwallexError('login', 0)
      cached = { token: login.token, until: expires - 60_000 }
      tokens.set(cacheKey, cached)
    }
    return call(step, path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: `Bearer ${cached.token}`, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  }

  return {
    env: credentials.env,
    async createIntent({ requestId, merchantOrderId, amountMinor, currency, returnUrl }) {
      const body = await authorized('create', '/api/v1/pa/payment_intents/create', {
        request_id: requestId,
        merchant_order_id: merchantOrderId,
        amount: toMajorAmount(amountMinor, currency),
        currency,
        return_url: returnUrl,
      })
      return readIntent(body, 'create')
    },
    async retrieveIntent(intentId) {
      return readIntent(await authorized('retrieve', `/api/v1/pa/payment_intents/${encodeURIComponent(intentId)}`), 'retrieve')
    },
    async cancelIntent(intentId) {
      const body = await authorized('cancel', `/api/v1/pa/payment_intents/${encodeURIComponent(intentId)}/cancel`, {
        request_id: `expire-${intentId}`,
        cancellation_reason: 'unpaid',
      })
      return readIntent(body, 'cancel')
    },
    async refund({ requestId, intentId, amountMinor, currency, reason }) {
      const body = await authorized('refund', '/api/v1/pa/refunds/create', {
        request_id: requestId,
        payment_intent_id: intentId,
        amount: toMajorAmount(amountMinor, currency),
        ...(reason ? { reason: reason.slice(0, 128) } : {}),
      })
      if (typeof body.id !== 'string') throw new AirwallexError('refund', 0)
      return { id: body.id, status: String(body.status ?? '') }
    },
  }
}

export interface AirwallexEvent {
  readonly id: string
  readonly name: string
  readonly objectId: string | null
  /** Refund and dispute events: the payment they belong to, and their amount in major units */
  readonly paymentIntentId?: string
  readonly amount?: number
  readonly currency?: string
}

/**
 * Checks x-signature (HMAC-SHA256 of x-timestamp followed by the raw body, keyed with the webhook's secret) and refuses
 * timestamps (milliseconds) further than the tolerance from now. Returns null for anything that does not check out.
 */
export function verifyAirwallexWebhook(input: {
  rawBody: string
  timestamp: string | null
  signature: string | null
  secret: string
  now?: number
  toleranceMs?: number
}): AirwallexEvent | null {
  const { rawBody, timestamp, signature, secret, now = Date.now(), toleranceMs = 5 * 60_000 } = input
  if (!secret || !timestamp || !/^\d{10,16}$/.test(timestamp) || !signature || !/^[0-9a-f]{64}$/i.test(signature)) return null
  if (Math.abs(now - Number(timestamp)) > toleranceMs) return null
  const expected = createHmac('sha256', secret).update(timestamp).update(rawBody).digest()
  if (!timingSafeEqual(expected, Buffer.from(signature, 'hex'))) return null
  try {
    const event = JSON.parse(rawBody) as { id?: unknown; name?: unknown; data?: { object?: Record<string, unknown> } }
    if (typeof event.id !== 'string' || typeof event.name !== 'string') return null
    const object = event.data?.object ?? {}
    const { amount, currency } = object
    return {
      id: event.id,
      name: event.name,
      objectId: typeof object.id === 'string' ? object.id : null,
      ...(typeof object.payment_intent_id === 'string' ? { paymentIntentId: object.payment_intent_id } : {}),
      ...(typeof amount === 'number' ? { amount } : {}),
      ...(typeof currency === 'string' ? { currency } : {}),
    }
  } catch {
    return null
  }
}

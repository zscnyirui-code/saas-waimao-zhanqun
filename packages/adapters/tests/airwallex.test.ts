// Stub tests of the Airwallex adapter: a local fetch that answers in the documented shapes. No network, no real collection.
import { createHmac } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { createAirwallexClient, toMajorAmount, toMinorAmount, verifyAirwallexWebhook } from '../src/airwallex.ts'

const intent = (amount: number, currency: string) => ({
  id: 'int_stub',
  status: 'REQUIRES_PAYMENT_METHOD',
  amount,
  currency,
  captured_amount: 0,
  client_secret: 'stub-client-value',
})

describe('airwallex adapter (stub tests)', () => {
  it('keeps integer minor units, including currencies without decimals', () => {
    expect([toMajorAmount(1234n, 'USD'), toMajorAmount(260000n, 'VND')]).toEqual([12.34, 260000])
    expect([toMinorAmount(12.34, 'USD'), toMinorAmount(0.1 + 0.2, 'USD'), toMinorAmount(260000, 'VND')]).toEqual([1234n, 30n, 260000n])
    expect(() => toMinorAmount(12.345, 'USD')).toThrow()
    expect(() => toMinorAmount(1.5, 'VND')).toThrow()
    expect(() => toMinorAmount('12', 'USD')).toThrow()
  })

  it('logs in once, then creates, reads and refunds on the chosen host with the documented bodies', async () => {
    const calls: { url: string; headers: Record<string, string>; body?: Record<string, unknown> }[] = []
    const stub = (async (url: string, init: { headers: Record<string, string>; body?: string }) => {
      calls.push({ url, headers: init.headers, ...(init.body ? { body: JSON.parse(init.body) } : {}) })
      if (url.endsWith('/login')) return Response.json({ token: 'stub-bearer', expires_at: new Date(Date.now() + 1_800_000).toISOString() }, { status: 201 })
      if (url.includes('/refunds/')) return Response.json({ id: 'rfd_stub', status: 'RECEIVED' }, { status: 201 })
      return Response.json(intent(12.34, 'USD'), { status: 201 })
    }) as typeof fetch
    const value = 'v'.repeat(12)
    const client = createAirwallexClient({ clientId: 'stub-client', apiKey: value, env: 'sandbox' }, stub)
    const created = await client.createIntent({ requestId: 'r1', merchantOrderId: 'o1', amountMinor: 1234n, currency: 'USD', returnUrl: 'https://a.test/r' })
    await client.retrieveIntent(created.id)
    await client.refund({ requestId: 'r2', intentId: created.id, amountMinor: 100n, currency: 'USD' })

    expect(created).toMatchObject({ amountMinor: 1234n, capturedMinor: null, clientSecret: 'stub-client-value' })
    expect(calls.map((c) => c.url.replace('https://api.sandbox.airwallex.com', ''))).toEqual([
      '/api/v1/authentication/login',
      '/api/v1/pa/payment_intents/create',
      '/api/v1/pa/payment_intents/int_stub',
      '/api/v1/pa/refunds/create',
    ])
    expect(calls[0]?.headers).toMatchObject({ 'x-client-id': 'stub-client', 'x-api-key': value })
    expect(calls[1]?.headers.authorization).toBe('Bearer stub-bearer')
    expect(calls[1]?.body).toEqual({ request_id: 'r1', merchant_order_id: 'o1', amount: 12.34, currency: 'USD', return_url: 'https://a.test/r' })
    expect(calls[3]?.body).toEqual({ request_id: 'r2', payment_intent_id: 'int_stub', amount: 1 })
  })

  // Field names and amount units of the documented objects: a refund or a dispute carries `amount` (major units),
  // `currency` and `payment_intent_id`. https://www.airwallex.com/docs/api/payments/payment_disputes/retrieve
  it('reads a refund or dispute event by its documented fields only', () => {
    const value = 'w'.repeat(20)
    const now = 1_800_000_000_000
    const object = { id: 'dst_1', payment_intent_id: 'int_stub', amount: 1000, currency: 'JPY', dispute_amount: 1, dispute_currency: 'USD' }
    const rawBody = JSON.stringify({ id: 'evt_2', name: 'payment_dispute.requires_response', data: { object } })
    const signature = createHmac('sha256', value).update(`${now}${rawBody}`).digest('hex')
    const event = verifyAirwallexWebhook({ rawBody, timestamp: String(now), signature, secret: value, now })
    expect(event).toMatchObject({ paymentIntentId: 'int_stub', amount: 1000, currency: 'JPY' })
    expect(['JPY', 'KRW', 'VND'].map((c) => toMinorAmount(1000, c))).toEqual([1000n, 1000n, 1000n])
  })

  it('accepts only a fresh, correctly signed raw body', () => {
    const value = 'w'.repeat(20)
    const rawBody = JSON.stringify({ id: 'evt_1', name: 'payment_intent.succeeded', data: { object: { id: 'int_stub' } } })
    const now = 1_800_000_000_000
    const sign = (timestamp: number, body: string) => createHmac('sha256', value).update(`${timestamp}${body}`).digest('hex')
    const check = (over: Partial<Parameters<typeof verifyAirwallexWebhook>[0]>) =>
      verifyAirwallexWebhook({ rawBody, timestamp: String(now), signature: sign(now, rawBody), secret: value, now, ...over })

    expect(check({})).toEqual({ id: 'evt_1', name: 'payment_intent.succeeded', objectId: 'int_stub' })
    expect(check({ rawBody: `${rawBody} ` })).toBeNull()
    expect(check({ signature: sign(now, 'other') })).toBeNull()
    expect(check({ signature: null })).toBeNull()
    expect(check({ secret: '' })).toBeNull()
    expect(check({ now: now + 6 * 60_000 })).toBeNull()
  })
})

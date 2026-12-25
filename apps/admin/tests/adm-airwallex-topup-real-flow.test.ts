// A5-06 online top-up through Airwallex, stub tests: real sign-in, handlers, migrations and ledger; the provider is a
// local stub with the documented shapes. This is not real collection.
import { createHmac } from 'node:crypto'
import { createAirwallexClient } from '@platform/adapters/airwallex'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const browser = vi.hoisted(() => ({ jar: new Map<string, string>(), getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: browser.getDb }))
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`)
  },
}))
vi.mock('next/headers', () => ({
  headers: async () => new Headers(),
  cookies: async () => ({
    get: (key: string) => (browser.jar.has(key) ? { value: browser.jar.get(key) } : undefined),
    set: (key: string, value: string) => browser.jar.set(key, value),
    delete: (key: string) => browser.jar.delete(key),
  }),
}))

import { GET as summary } from '@/app/api/wallet/summary/route'
import { POST as startTopup } from '@/app/api/wallet/topups/route'
import { POST as webhook } from '@/app/api/webhooks/airwallex/route'
import { requestCode, verifyCode } from '@/app/login/actions'
import { reconcileAllPendingTopups } from '@/server/airwallex-settle'
import { configureAdminAuthBackend } from '@/server/auth'

const ORIGIN = 'https://admin.neutral-host.test'
const HOOK_VALUE = 'h'.repeat(24)

describe('online top-up through the provider (stub)', () => {
  let tdb: TestDb
  const jars: Record<string, Map<string, string>> = {}
  /** What the stubbed provider holds */
  const intents = new Map<string, { status: string; amount: number; currency: string; captured_amount?: number; merchant_order_id?: string }>()
  const creates: Record<string, unknown>[] = []

  const signIn = async (email: string) => {
    browser.jar = new Map()
    const form = new FormData()
    form.set('email', email)
    const sent = await requestCode({ step: 'email' }, form)
    form.set('code', sent.devCode ?? '')
    await expect(verifyCode(sent, form)).rejects.toThrow('redirect:/')
    return browser.jar
  }
  const stored = <T extends Record<string, unknown>>(sql: string) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql)).rows
    })
  const start = async (who: string, amountMinor: string, currency = 'USD') => {
    browser.jar = jars[who] ?? new Map()
    const res = await startTopup(
      new Request(`${ORIGIN}/api/wallet/topups`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ method: 'online_qr', currency, amountMinor }),
      }),
    )
    return { status: res.status, body: (await res.json()) as { redirectUrl?: string; pspConnected?: boolean } }
  }
  const deliver = async (eventId: string, name: string, intentId: string, secret = HOOK_VALUE) => {
    browser.jar = new Map() // the provider has no session
    const rawBody = JSON.stringify({ id: eventId, name, data: { object: { id: intentId } } })
    const timestamp = String(Date.now())
    const res = await webhook(
      new Request(`${ORIGIN}/api/webhooks/airwallex`, {
        method: 'POST',
        headers: { 'x-timestamp': timestamp, 'x-signature': createHmac('sha256', secret).update(`${timestamp}${rawBody}`).digest('hex') },
        body: rawBody,
      }),
    )
    return { status: res.status, ...((await res.json()) as { outcome?: string }) }
  }
  const balance = async () => (await stored<{ n: string }>('SELECT coalesce(sum(amount_micros), 0)::text AS n FROM wallet_ledger'))[0]?.n
  const configure = (on: boolean) => {
    const value = on ? 'k'.repeat(16) : ''
    vi.stubEnv('AIRWALLEX_CLIENT_ID', value)
    vi.stubEnv('AIRWALLEX_API_KEY', value)
    vi.stubEnv('AIRWALLEX_WEBHOOK_SECRET', on ? HOOK_VALUE : '')
    vi.stubEnv('AIRWALLEX_ENV', on ? 'sandbox' : '')
  }

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    vi.stubEnv('SESSION_SECRET', 'test-only-session-material-0123456789')
    vi.stubGlobal('fetch', async (url: string, init: { body?: string }) => {
      if (url.endsWith('/login')) return Response.json({ token: 'stub-bearer', expires_at: new Date(Date.now() + 1_800_000).toISOString() })
      if (url.endsWith('/create')) {
        const body = JSON.parse(init.body ?? '{}') as { amount: number; currency: string; merchant_order_id: string }
        creates.push(body)
        const id = `int_stub_${creates.length}`
        intents.set(id, { status: 'REQUIRES_PAYMENT_METHOD', amount: body.amount, currency: body.currency, merchant_order_id: body.merchant_order_id })
        return Response.json({ id, ...intents.get(id) })
      }
      const id = url.split('/').pop() as string
      return Response.json({ id, ...intents.get(id) })
    })
    tdb = await createTestDb()
    const db = createEntryDb(tdb.appDriver, 'admin')
    browser.getDb.mockResolvedValue(db)
    configureAdminAuthBackend({ db })
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      for (const slug of ['acme', 'other']) {
        await tx.query(
          `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE')`,
          [slug],
        )
      }
      for (const [slug, email, role] of [
        ['acme', 'owner@acme.test', 'OWNER'],
        ['acme', 'finance@acme.test', 'FINANCE'],
        ['acme', 'sales@acme.test', 'SALES'],
        ['other', 'owner@other.test', 'OWNER'],
      ] as const) {
        await tx.query('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [email])
        await tx.query(
          "INSERT INTO membership (tenant_id, user_id, role, status) SELECT t.id, u.id, $3, 'ACTIVE' FROM tenant t, user_account u WHERE t.slug = $1 AND u.email = $2",
          [slug, email, role],
        )
      }
    })
    for (const email of ['owner@acme.test', 'finance@acme.test', 'sales@acme.test', 'owner@other.test']) jars[email] = await signIn(email)
  }, 180_000)

  afterAll(async () => {
    configureAdminAuthBackend(null)
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('stays unavailable without all the settings', async () => {
    configure(false)
    const res = await start('owner@acme.test', '5000')
    expect([res.status, res.body.pspConnected]).toEqual([503, false])
    expect((await deliver('evt_0', 'payment_intent.succeeded', 'int_stub_1')).status).toBe(503)
    expect(creates).toEqual([])
    expect(await stored('SELECT id FROM topup')).toEqual([])
  })

  it('lets owner and finance start a payment, not sales, and credits nothing yet', async () => {
    configure(true)
    expect((await start('sales@acme.test', '5000')).status).toBe(403)
    expect((await start('owner@acme.test', '999')).status).toBe(400)
    const first = await start('owner@acme.test', '5000')
    expect(first.status).toBe(201)
    const again = await start('finance@acme.test', '5000')
    expect(again.body.redirectUrl).toBe(first.body.redirectUrl)
    expect(creates).toHaveLength(1)
    const [row] = await stored<{ id: string; status: string; provider_payment_id: string }>('SELECT id, status, provider_payment_id FROM topup')
    expect(row).toMatchObject({ status: 'PENDING', provider_payment_id: 'int_stub_1' })
    expect(creates[0]).toMatchObject({ request_id: row?.id, merchant_order_id: row?.id, amount: 50, currency: 'USD' })
    expect(await balance()).toBe('0')
    browser.jar = jars['owner@acme.test'] as Map<string, string>
    expect(await (await summary(new Request(`${ORIGIN}/api/wallet/summary`))).json()).toMatchObject({ pspConnected: true })
  })

  it('refuses a wrong signature and an amount or currency that differs from the order', async () => {
    const intent = intents.get('int_stub_1') as { status: string; amount: number; currency: string }
    intent.status = 'SUCCEEDED'
    expect((await deliver('evt_bad', 'payment_intent.succeeded', 'int_stub_1', 'x'.repeat(24))).status).toBe(400)
    intent.amount = 1
    expect(await deliver('evt_amount', 'payment_intent.succeeded', 'int_stub_1')).toEqual({ status: 200, outcome: 'mismatch' })
    Object.assign(intent, { amount: 50, currency: 'SGD' })
    expect(await deliver('evt_currency', 'payment_intent.succeeded', 'int_stub_1')).toEqual({ status: 200, outcome: 'mismatch' })
    Object.assign(intent, { currency: 'USD', captured_amount: 10 })
    expect(await deliver('evt_captured', 'payment_intent.succeeded', 'int_stub_1')).toEqual({ status: 200, outcome: 'mismatch' })
    delete (intent as { captured_amount?: number }).captured_amount
    expect(await balance()).toBe('0')
  })

  it('credits once, however often the notification arrives and before anyone returns', async () => {
    expect(await deliver('evt_1', 'payment_intent.succeeded', 'int_stub_1')).toEqual({ status: 200, outcome: 'credited' })
    expect(await deliver('evt_1', 'payment_intent.succeeded', 'int_stub_1')).toEqual({ status: 200, outcome: 'duplicate' })
    expect(await deliver('evt_2', 'payment_intent.succeeded', 'int_stub_1')).toEqual({ status: 200, outcome: 'ignored' })
    expect(await balance()).toBe('50000000')
    expect(await stored('SELECT status FROM topup')).toEqual([{ status: 'CREDITED' }])
    const events = await stored<{ event_id: string; outcome: string }>('SELECT event_id, outcome FROM payment_webhook_event ORDER BY event_id')
    expect(events.map((e) => `${e.event_id}:${e.outcome}`)).toContain('evt_1:CREDITED')
  })

  it('shows a cancelled payment as cancelled and never credits it', async () => {
    await start('owner@acme.test', '7000')
    const intent = intents.get('int_stub_2') as { status: string }
    intent.status = 'CANCELLED'
    expect(await deliver('evt_c', 'payment_intent.cancelled', 'int_stub_2')).toEqual({ status: 200, outcome: 'cancelled' })
    intent.status = 'SUCCEEDED'
    expect(await deliver('evt_late', 'payment_intent.succeeded', 'int_stub_2')).toEqual({ status: 200, outcome: 'ignored' })
    expect(await balance()).toBe('50000000')
  })

  it('credits a payment whose webhook never came when the wallet is opened or the timer runs, only if it matches', async () => {
    const openWallet = async () => {
      browser.jar = jars['owner@acme.test'] as Map<string, string>
      expect((await summary(new Request(`${ORIGIN}/api/wallet/summary`))).status).toBe(200)
    }
    await start('owner@acme.test', '8000')
    const intent = intents.get('int_stub_3') as { status: string; amount: number; merchant_order_id?: string }
    const reference = intent.merchant_order_id
    Object.assign(intent, { status: 'SUCCEEDED', merchant_order_id: 'someone-else' })
    await openWallet()
    Object.assign(intent, { merchant_order_id: reference, amount: 8 })
    await openWallet()
    expect(await balance()).toBe('50000000')

    // Unpaid for more than a day: shown as unpaid, still open for late money
    intent.amount = 80
    intent.status = 'REQUIRES_PAYMENT_METHOD'
    await stored("UPDATE topup SET created_at = now() - interval '2 days' WHERE provider_payment_id = 'int_stub_3' RETURNING id").catch(() => null)
    intent.status = 'SUCCEEDED'
    const db = createEntryDb(tdb.appDriver, 'admin')
    const client = createAirwallexClient({ clientId: 'k'.repeat(16), apiKey: 'k'.repeat(16), env: 'sandbox' })
    expect(await reconcileAllPendingTopups(db, client)).toEqual({ checked: 1, failed: 0 })
    expect(await reconcileAllPendingTopups(db, client)).toEqual({ checked: 0, failed: 0 })
    await openWallet()
    expect(await deliver('evt_after_read', 'payment_intent.succeeded', 'int_stub_3')).toEqual({ status: 200, outcome: 'ignored' })
    expect(await balance()).toBe('130000000')
  })

  it('keeps the crediting functions and the event list out of reach of a member session and of sandbox orders', async () => {
    const db = createEntryDb(tdb.appDriver, 'admin')
    const [me] = await stored<{ tenant: string; user: string }>(
      `SELECT m.tenant_id::text AS tenant, m.user_id::text AS "user" FROM membership m JOIN user_account u ON u.id = m.user_id WHERE u.email = 'owner@other.test'`,
    )
    const member = { tenantId: me?.tenant as string, userId: me?.user as string, actor: 'MEMBER' as const }
    await expect(db.asTenant(member, (tx) => tx.query("SELECT a5_credit_airwallex_topup('int_stub_2', 7000, 'USD', 'x')"))).rejects.toThrow(/permission denied/)
    await expect(db.asTenant(member, (tx) => tx.query('SELECT event_id FROM payment_webhook_event'))).rejects.toThrow(/permission denied/)
    await expect(db.asTenant(member, (tx) => tx.query('SELECT * FROM a5_pending_airwallex_topups()'))).rejects.toThrow(/permission denied/)
    expect((await db.asTenant(member, (tx) => tx.query('SELECT id FROM topup'))).rows).toEqual([])
    await stored("INSERT INTO wallet (tenant_id, currency) SELECT id, 'USD' FROM tenant WHERE slug = 'other'")
    await stored(
      "INSERT INTO topup (tenant_id, currency, method, amount_minor, provider, provider_payment_id) SELECT id, 'USD', 'ONLINE', 100, 'sandbox', 'sbx_x' FROM tenant WHERE slug = 'other'",
    )
    const res = await db.asAuth({}, (tx) => tx.query<{ o: string }>("SELECT a5_credit_airwallex_topup('sbx_x', 100, 'USD', 'evt_s') AS o"))
    expect(res.rows[0]?.o).toBe('unknown')
    expect(await balance()).toBe('130000000')
  })
})

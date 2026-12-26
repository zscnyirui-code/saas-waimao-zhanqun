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

import { GET as firstFund } from '@/app/api/wallet/first-fund/route'
import { GET as summary } from '@/app/api/wallet/summary/route'
import { GET as listTopups, POST as startTopup } from '@/app/api/wallet/topups/route'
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
  const cancels: string[] = []
  /** The stub marks a paid intent the way the provider does: status and captured amount together */
  const pay = (id: string) => {
    const intent = intents.get(id) as { status: string; amount: number; captured_amount?: number }
    Object.assign(intent, { status: 'SUCCEEDED', captured_amount: intent.amount })
  }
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
  const deliver = async (eventId: string, name: string, object: string | Record<string, unknown>, secret = HOOK_VALUE, sentAt = Date.now()) => {
    browser.jar = new Map() // the provider has no session
    const rawBody = JSON.stringify({ id: eventId, name, data: { object: typeof object === 'string' ? { id: object } : object } })
    const timestamp = String(sentAt)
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
  const configure = (on: boolean, env: 'prod' | 'sandbox' = 'prod') => {
    const value = on ? 'k'.repeat(16) : ''
    vi.stubEnv('AIRWALLEX_CLIENT_ID', value)
    vi.stubEnv('AIRWALLEX_API_KEY', value)
    vi.stubEnv('AIRWALLEX_WEBHOOK_SECRET', on ? HOOK_VALUE : '')
    vi.stubEnv('AIRWALLEX_ENV', on ? env : '')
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
      if (url.endsWith('/cancel')) {
        const id = url.split('/').at(-2) as string
        cancels.push(id)
        Object.assign(intents.get(id) as object, { status: 'CANCELLED' })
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
      for (const slug of ['acme', 'other', 'qa-synthetic-a']) {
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
        ['qa-synthetic-a', 'owner@qa.test', 'OWNER'],
      ] as const) {
        await tx.query('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [email])
        await tx.query(
          "INSERT INTO membership (tenant_id, user_id, role, status) SELECT t.id, u.id, $3, 'ACTIVE' FROM tenant t, user_account u WHERE t.slug = $1 AND u.email = $2",
          [slug, email, role],
        )
      }
    })
    for (const email of ['owner@acme.test', 'finance@acme.test', 'sales@acme.test', 'owner@other.test', 'owner@qa.test']) jars[email] = await signIn(email)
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

  it('refuses a wrong signature and an amount, currency or order reference that differs from the order', async () => {
    const intent = intents.get('int_stub_1') as { status: string; amount: number; currency: string; captured_amount?: number; merchant_order_id?: string }
    const reference = intent.merchant_order_id as string
    // Read-back not there yet: 503, so the provider sends it again, and nothing is recorded
    expect((await deliver('evt_1', 'payment_intent.succeeded', 'int_stub_1')).status).toBe(503)
    intent.status = 'SUCCEEDED'
    // Succeeded without a captured amount is not proof of money
    expect((await deliver('evt_1', 'payment_intent.succeeded', 'int_stub_1')).status).toBe(503)
    expect(await stored('SELECT event_id FROM payment_webhook_event')).toEqual([])
    intent.captured_amount = 50
    expect((await deliver('evt_bad', 'payment_intent.succeeded', 'int_stub_1', 'x'.repeat(24))).status).toBe(400)
    intent.captured_amount = 10
    expect(await deliver('evt_captured', 'payment_intent.succeeded', 'int_stub_1')).toEqual({ status: 200, outcome: 'mismatch' })
    Object.assign(intent, { captured_amount: 50, currency: 'SGD' })
    expect(await deliver('evt_currency', 'payment_intent.succeeded', 'int_stub_1')).toEqual({ status: 200, outcome: 'mismatch' })
    Object.assign(intent, { currency: 'USD', merchant_order_id: 'someone-else' })
    expect(await deliver('evt_reference', 'payment_intent.succeeded', 'int_stub_1')).toEqual({ status: 200, outcome: 'mismatch' })
    intent.merchant_order_id = reference
    expect(await balance()).toBe('0')
  })

  it('credits once, however often the notification arrives, and accepts a retry that keeps its first timestamp', async () => {
    const sentAt = Date.now() - 2 * 24 * 3600_000
    expect((await deliver('evt_old', 'payment_intent.succeeded', 'int_stub_1', HOOK_VALUE, Date.now() - 5 * 24 * 3600_000)).status).toBe(400)
    const both = await Promise.all([1, 2].map(() => deliver('evt_1', 'payment_intent.succeeded', 'int_stub_1', HOOK_VALUE, sentAt)))
    expect(both.map((r) => `${r.status}:${r.outcome}`).sort()).toEqual(['200:credited', '200:duplicate'])
    expect(await deliver('evt_1', 'payment_intent.succeeded', 'int_stub_1', HOOK_VALUE, sentAt)).toEqual({ status: 200, outcome: 'duplicate' })
    expect(await deliver('evt_2', 'payment_intent.succeeded', 'int_stub_1')).toEqual({ status: 200, outcome: 'ignored' })
    expect(await balance()).toBe('50000000')
    expect(await stored('SELECT id FROM wallet_ledger')).toHaveLength(1)
    expect(await stored('SELECT status FROM topup')).toEqual([{ status: 'CREDITED' }])
  })

  it('records refunds and disputes once for Ops and moves no money', async () => {
    const refund = { id: 'rfd_1', payment_intent_id: 'int_stub_1', amount: 12.5, currency: 'USD' }
    expect(await deliver('evt_r', 'refund.succeeded', refund)).toEqual({ status: 200, outcome: 'refund' })
    expect(await deliver('evt_r', 'refund.succeeded', refund)).toEqual({ status: 200, outcome: 'duplicate' })
    expect(await deliver('evt_d', 'payment_dispute.requires_response', { id: 'dsp_1', payment_intent_id: 'int_stub_1' })).toEqual({
      status: 200,
      outcome: 'dispute',
    })
    expect(await deliver('evt_x', 'refund.succeeded', { id: 'rfd_2', payment_intent_id: 'int_nobody' })).toEqual({ status: 200, outcome: 'unknown' })
    expect(
      await stored('SELECT outcome, amount_minor::text AS amount, object_id FROM payment_webhook_event WHERE object_id IS NOT NULL ORDER BY event_id'),
    ).toEqual([
      { outcome: 'DISPUTE', amount: null, object_id: 'dsp_1' },
      { outcome: 'REFUND', amount: '1250', object_id: 'rfd_1' },
    ])
    expect(await balance()).toBe('50000000')
  })

  it('shows a cancelled payment as cancelled and flags money that arrives for it anyway', async () => {
    await start('owner@acme.test', '7000')
    const intent = intents.get('int_stub_2') as { status: string }
    intent.status = 'CANCELLED'
    expect(await deliver('evt_c', 'payment_intent.cancelled', 'int_stub_2')).toEqual({ status: 200, outcome: 'cancelled' })
    pay('int_stub_2')
    expect(await deliver('evt_late', 'payment_intent.succeeded', 'int_stub_2')).toEqual({ status: 200, outcome: 'late_payment' })
    expect(await balance()).toBe('50000000')
  })

  it('re-reads unpaid orders by itself: credits a paid one, expires an old unpaid one at the provider', async () => {
    await start('owner@acme.test', '8000')
    await start('owner@acme.test', '9000')
    const db = createEntryDb(tdb.appDriver, 'admin')
    const client = createAirwallexClient({ clientId: 'k'.repeat(16), apiKey: 'k'.repeat(16), env: 'prod' })
    pay('int_stub_3')
    expect(await reconcileAllPendingTopups(db, client)).toEqual({ checked: 2, failed: 0 })
    expect(await balance()).toBe('130000000')
    expect(cancels).toEqual([])
    await stored("UPDATE topup SET created_at = now() - interval '2 days' WHERE provider_payment_id = 'int_stub_4' RETURNING id")
    expect(await reconcileAllPendingTopups(db, client)).toEqual({ checked: 1, failed: 0 })
    expect(cancels).toEqual(['int_stub_4'])
    expect(await stored("SELECT status FROM topup WHERE provider_payment_id = 'int_stub_4'")).toEqual([{ status: 'EXPIRED' }])
    expect(await reconcileAllPendingTopups(db, client)).toEqual({ checked: 0, failed: 0 })
    expect(await balance()).toBe('130000000')
  })

  it('keeps the crediting functions and the event list out of reach of a member session and of other workspaces', async () => {
    const db = createEntryDb(tdb.appDriver, 'admin')
    const [me] = await stored<{ tenant: string; user: string }>(
      `SELECT m.tenant_id::text AS tenant, m.user_id::text AS "user" FROM membership m JOIN user_account u ON u.id = m.user_id WHERE u.email = 'owner@other.test'`,
    )
    const member = { tenantId: me?.tenant as string, userId: me?.user as string, actor: 'MEMBER' as const }
    for (const sql of [
      "SELECT a5_credit_airwallex_topup('airwallex', 'int_stub_2', 'x', 7000, 'USD', 'x')",
      "SELECT a5_close_airwallex_topup('airwallex', 'int_stub_2', 'EXPIRED', 'x')",
      "SELECT a5_record_airwallex_reversal('airwallex', 'int_stub_2', 'REFUND', 'x', 'x', 1, 'USD', 'x')",
      "SELECT * FROM a5_pending_airwallex_topups('airwallex')",
      'SELECT event_id FROM payment_webhook_event',
    ]) {
      await expect(db.asTenant(member, (tx) => tx.query(sql))).rejects.toThrow(/permission denied/)
    }
    expect((await db.asTenant(member, (tx) => tx.query('SELECT id FROM topup'))).rows).toEqual([])
    // Another workspace's order page and list show nothing of this one
    browser.jar = jars['owner@other.test'] as Map<string, string>
    expect(await (await listTopups(new Request(`${ORIGIN}/api/wallet/topups`))).json()).toEqual({ items: [] })
    // Onboarding says whether online payment is connected, as the wallet pages do
    const connected = async () => ((await (await firstFund()).json()) as { onlineGatewayConnected: boolean }).onlineGatewayConnected
    expect(await connected()).toBe(true)
    configure(false)
    expect(await connected()).toBe(false)
    configure(true)
  })

  it('with sandbox keys: only the test workspace, labelled, not spendable and not the first top-up', async () => {
    configure(true, 'sandbox')
    const refused = await start('owner@acme.test', '5000')
    expect([refused.status, refused.body.pspConnected]).toEqual([503, false])
    browser.jar = jars['owner@acme.test'] as Map<string, string>
    expect(await (await summary(new Request(`${ORIGIN}/api/wallet/summary`))).json()).not.toHaveProperty('pspConnected')

    expect((await start('owner@qa.test', '6000')).status).toBe(201)
    pay('int_stub_5')
    expect(await deliver('evt_s', 'payment_intent.succeeded', 'int_stub_5')).toEqual({ status: 200, outcome: 'credited' })
    expect(await stored("SELECT provider, status, note FROM topup WHERE provider_payment_id = 'int_stub_5'")).toEqual([
      { provider: 'airwallex_sandbox', status: 'CREDITED', note: 'SANDBOX Airwallex test payment, no real money collected' },
    ])
    browser.jar = jars['owner@qa.test'] as Map<string, string>
    expect(await (await summary(new Request(`${ORIGIN}/api/wallet/summary`))).json()).toMatchObject({
      pspConnected: true,
      providerSandbox: true,
      sandboxMicros: '60000000',
    })
    expect(await (await listTopups(new Request(`${ORIGIN}/api/wallet/topups`))).json()).toMatchObject({ items: [{ sandbox: true }] })

    // Even an order of another workspace planted under the sandbox provider is never credited
    const db = createEntryDb(tdb.appDriver, 'admin')
    await stored("INSERT INTO wallet (tenant_id, currency) SELECT id, 'USD' FROM tenant WHERE slug = 'other'")
    await stored(
      `INSERT INTO topup (tenant_id, currency, method, amount_minor, provider, provider_payment_id)
       SELECT id, 'USD', 'ONLINE', 100, 'airwallex_sandbox', 'int_planted' FROM tenant WHERE slug = 'other' RETURNING id`,
    )
    const planted = await db.asAuth({}, (tx) =>
      tx.query<{ o: string }>(
        "SELECT a5_credit_airwallex_topup('airwallex_sandbox', provider_payment_id, 'x', 100, 'USD', 'evt_p') AS o FROM (VALUES ('int_planted')) v(provider_payment_id)",
      ),
    )
    expect(planted.rows[0]?.o).toBe('unknown')

    // R-063: a sandbox payment does not open business verification, a real one does
    const asStaff = (sql: string) =>
      tdb.admin.transaction(async (tx) => {
        await tx.query('SET LOCAL ROLE app_platform')
        await tx.query("SELECT set_config('app.staff_id', gen_random_uuid()::text, true), set_config('app.access_reason', 'test data', true)")
        await tx.query(sql)
      })
    const submit = async (slug: string, email: string) => {
      const [who] = await stored<{ tenant: string; user: string }>(
        `SELECT m.tenant_id::text AS tenant, m.user_id::text AS "user" FROM membership m JOIN user_account u ON u.id = m.user_id
           JOIN tenant t ON t.id = m.tenant_id WHERE t.slug = '${slug}' AND u.email = '${email}'`,
      )
      // A complete application, so that the only thing left to refuse is the missing first top-up
      const [kyb] = await stored<{ id: string }>(
        `INSERT INTO kyb_case (tenant_id, registration_country, registration_no, legal_name, legal_representative, registered_address)
         VALUES ('${who?.tenant}', 'MY', '2024${slug.length}', '${slug}', 'Stub Person', 'Stub Road') RETURNING id::text AS id`,
      )
      await asStaff(
        `INSERT INTO beneficial_owner (tenant_id, case_id, full_name, is_ubo, ownership_pct, nationality, residence_country)
         VALUES ('${who?.tenant}', '${kyb?.id}', 'Stub Person', true, 100, 'MY', 'MY')`,
      )
      await asStaff(
        `INSERT INTO kyb_document (tenant_id, case_id, doc_type, storage_key, mime_type, size_bytes, sha256)
         VALUES ('${who?.tenant}', '${kyb?.id}', 'REGISTRATION_CERT', 'kyb/${slug}.pdf', 'application/pdf', 10, repeat('c', 64))`,
      )
      return db.asTenant({ tenantId: who?.tenant as string, userId: who?.user as string, actor: 'MEMBER' }, (tx) =>
        tx.query("UPDATE kyb_case SET status = 'IN_REVIEW'"),
      )
    }
    await expect(submit('qa-synthetic-a', 'owner@qa.test')).rejects.toThrow(/R-063/)
    expect(await submit('acme', 'owner@acme.test').then(() => 'submitted', String)).toBe('submitted')
  })
})

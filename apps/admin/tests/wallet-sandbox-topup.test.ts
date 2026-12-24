import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const state = vi.hoisted(() => ({ db: null as unknown, session: null as unknown }))
vi.mock('@/server/db', () => ({ getDb: async () => state.db }))
vi.mock('@/server/session', () => ({ currentSession: async () => state.session, requireSession: async () => state.session }))

import { POST as requestRefund } from '@/app/api/wallet/refunds/route'
import { POST as chargeSandbox } from '@/app/api/wallet/sandbox-charges/route'
import { POST as confirmPayment } from '@/app/api/wallet/sandbox-payments/[paymentId]/confirm/route'
import { GET as getSummary } from '@/app/api/wallet/summary/route'
import { GET as getTopup } from '@/app/api/wallet/topups/[topupId]/route'
import { POST as createTopup, GET as listTopups } from '@/app/api/wallet/topups/route'

const ORIGIN = 'https://admin.example.com'
const STAFF = '00000000-0000-4000-8000-000000000000'
const id = (n: number) => `${String(n).repeat(8)}-0000-4000-8000-000000000000`
const A = { tenantId: id(1), userId: id(3) }
const B = { tenantId: id(2), userId: id(4) }
/** On no list */
const C = { tenantId: id(8), userId: id(9) }
const VIEWER = { tenantId: A.tenantId, userId: id(5) }

let tdb: TestDb
const post = (path: string, body: unknown) =>
  new Request(`${ORIGIN}${path}`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) })
const create = (amountMinor = '50000', currency = 'USD') => createTopup(post('/api/wallet/topups', { method: 'online_qr', currency, amountMinor }))
const confirm = (url: string) => confirmPayment(post(url, {}), { params: Promise.resolve({ paymentId: url.split('/').at(-2) ?? '' }) })
const available = async () =>
  ((await (await getSummary(new Request(`${ORIGIN}/api/wallet/summary`))).json()) as { availableMicros: string | null }).availableMicros
/** An ordinary paid charge made as the merchant's own database role */
const spend = (key: string, list: string, item: string) =>
  (state.db as TestDb['db']).asTenant({ ...A, actor: 'MEMBER' }, (tx) =>
    tx.query(
      `INSERT INTO usage_charge (tenant_id, currency, idempotency_key, charge_kind, task_key, budget_scope, price_list_id, price_item_id,
                                 quantity, cost_micros, markup_bps, price_micros, amount_micros)
       VALUES ($1, 'USD', $4, 'THIRD_PARTY', 'social.publish', 'SOCIAL', $2, $3, 1, 4000, 3000, 5200, 5200)`,
      [A.tenantId, list, item, key],
    ),
  )
const ledgerRows = () =>
  tdb.db.asPlatform({ staffId: STAFF, reason: 'read the ledger in a test' }, async (tx) => {
    const r = await tx.query<{ tenant_id: string; kind: string }>('SELECT tenant_id::text, kind FROM wallet_ledger ORDER BY created_at')
    return r.rows
  })

describe('sandbox wallet topup', () => {
  beforeAll(async () => {
    tdb = await createTestDb()
    state.db = createEntryDb(tdb.appDriver, 'admin')
    await tdb.db.asPlatform({ staffId: STAFF, reason: 'two workspaces for a test' }, async (tx) => {
      for (const [n, u] of [A.userId, B.userId, VIEWER.userId, C.userId].entries())
        await tx.query('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [u, `u${n}@example.com`])
      for (const [t, slug] of [
        [A, 'pay-a'],
        [B, 'pay-b'],
        [C, 'shop-c'],
      ] as const) {
        await tx.query(
          `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           SELECT $1, $2, $2, $2, 'SG', pack_code, version, 'ACTIVE' FROM pack_version LIMIT 1`,
          [t.tenantId, slug],
        )
        await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [t.tenantId, t.userId])
      }
      await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'VIEWER', 'ACTIVE')", [VIEWER.tenantId, VIEWER.userId])
    })
  })
  afterAll(async () => {
    delete process.env.PAYMENT_SANDBOX_ENABLED
    delete process.env.PAYMENT_SANDBOX_WORKSPACES
    await tdb.close()
  })
  beforeEach(() => {
    process.env.PAYMENT_SANDBOX_ENABLED = '1'
    process.env.PAYMENT_SANDBOX_WORKSPACES = 'pay-a,pay-b'
    state.session = A
  })

  it('stays unavailable when the sandbox is off', async () => {
    delete process.env.PAYMENT_SANDBOX_ENABLED
    const res = await create()
    expect(res.status).toBe(503)
    expect(await res.json()).toEqual({ code: 'service_unavailable', pspConnected: false })
    expect((await confirm(`/api/wallet/sandbox-payments/sbx_${'0'.repeat(32)}/confirm`)).status).toBe(503)
    expect(await (await getSummary(new Request(`${ORIGIN}/api/wallet/summary`))).json()).not.toHaveProperty('paymentSandbox')
  })

  it('creates a pending payment, credits it once however often it is confirmed, and keeps it from ordinary charges', async () => {
    const res = await create()
    expect(res.status).toBe(201)
    const order = (await res.json()) as { topupId: string; status: string; sandbox: boolean; confirmUrl: string }
    expect(order).toMatchObject({ sandbox: true, status: 'scanning' })
    expect(await available()).toBe('0')
    // Clicking again gives the same unpaid order
    expect(((await (await create()).json()) as typeof order).confirmUrl).toBe(order.confirmUrl)

    const both = await Promise.all([confirm(order.confirmUrl), confirm(order.confirmUrl)])
    expect(both.map((r) => r.status)).toEqual([200, 200])
    const bodies = (await Promise.all(both.map((r) => r.json()))) as { status: string; alreadyConfirmed: boolean; availableBalanceMinor: string }[]
    expect(bodies.map((b) => b.alreadyConfirmed).sort()).toEqual([false, true])
    expect(bodies.every((b) => b.status === 'succeeded' && b.availableBalanceMinor === '50000')).toBe(true)
    expect((await confirm(order.confirmUrl)).status).toBe(200)
    expect(await available()).toBe('500000000')
    expect(await ledgerRows()).toEqual([{ tenant_id: A.tenantId, kind: 'TOPUP' }])

    const list = (await (await listTopups(new Request(`${ORIGIN}/api/wallet/topups`))).json()) as { items: unknown[] }
    expect(list.items).toEqual([expect.objectContaining({ id: order.topupId, status: 'CREDITED', sandbox: true, note: expect.stringContaining('SANDBOX') })])

    // An ordinary paid charge may not use sandbox credit
    await tdb.db.asPlatform({ staffId: STAFF, reason: 'publish a price for a test' }, async (tx) => {
      await tx.query('INSERT INTO price_list (id, version, effective_from) VALUES ($1, 9001, now())', [id(6)])
      await tx.query(
        `INSERT INTO price_item (id, price_list_id, markup_bps, kind, code, unit, fee_type, unit_cost_micros, unit_price_micros)
         VALUES ($1, $2, 3000, 'THIRD_PARTY', 'aggregator_post', 'COUNT', 'AGGREGATOR_POST', 4000, 5200)`,
        [id(7), id(6)],
      )
      await tx.query("UPDATE price_list SET status = 'PUBLISHED', effective_from = now(), published_by = $2 WHERE id = $1", [id(6), STAFF])
    })
    await expect(spend('spend-1', id(6), id(7))).rejects.toThrow(/sandbox credit/)
    expect(await available()).toBe('500000000')
  })

  it('keeps payments inside their own workspace and out of read-only roles', async () => {
    const order = (await (await create('70000')).json()) as { topupId: string; confirmUrl: string }

    state.session = B
    expect((await confirm(order.confirmUrl)).status).toBe(404)
    expect((await getTopup(new Request(`${ORIGIN}/api/wallet/topups/x`), { params: Promise.resolve({ topupId: order.topupId }) })).status).toBe(404)
    expect(((await (await listTopups(new Request(`${ORIGIN}/api/wallet/topups`))).json()) as { items: unknown[] }).items).toEqual([])

    state.session = VIEWER
    expect((await create()).status).toBe(403)
    expect((await confirm(order.confirmUrl)).status).toBe(403)

    state.session = A
    expect(await available()).toBe('500000000')
  })

  it('does not confirm a topup that is not a sandbox one', async () => {
    const db = state.db as TestDb['db']
    await db.asTenant({ ...A, actor: 'MEMBER' }, (tx) =>
      tx.query(
        "INSERT INTO topup (tenant_id, currency, method, amount_minor, provider, provider_payment_id) VALUES ($1, 'USD', 'ONLINE', 100, 'airwallex', $2)",
        [A.tenantId, `sbx_${'a'.repeat(32)}`],
      ),
    )
    expect((await confirm(`/api/wallet/sandbox-payments/sbx_${'a'.repeat(32)}/confirm`)).status).toBe(404)
    expect(await available()).toBe('500000000')
  })

  it('never makes sandbox credit refundable, also next to real money', async () => {
    const refundable = async () =>
      ((await (await getSummary(new Request(`${ORIGIN}/api/wallet/summary`))).json()) as { refundableMicros: string }).refundableMicros
    const refund = async (requestedMicros?: string) => (await requestRefund(post('/api/wallet/refunds', requestedMicros ? { requestedMicros } : {}))).status

    // Only sandbox credit so far
    expect(await refundable()).toBe('0')
    expect(await refund()).toBe(422)

    // USD 1.00 of real money arrives and an ordinary charge spends USD 0.0052 of it
    await tdb.db.asPlatform({ staffId: STAFF, reason: 'credit a real payment in a test' }, (tx) =>
      tx.query("UPDATE topup SET status = 'CREDITED' WHERE tenant_id = $1 AND provider = 'airwallex'", [A.tenantId]),
    )
    await spend('spend-2', id(6), id(7))
    expect(await available()).toBe('500994800')
    expect(await refundable()).toBe('994800')
    expect(await refund('994801')).toBe(422)
    expect(await refund('994800')).toBe(201)
  })

  it('makes a test charge from sandbox credit only, once per request, and only for the own workspace', async () => {
    const charge = async (n: number) => {
      const res = await chargeSandbox(post('/api/wallet/sandbox-charges', { requestId: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}` }))
      return { status: res.status, body: (await res.json()) as Record<string, unknown> }
    }
    const summary = async () => (await (await getSummary(new Request(`${ORIGIN}/api/wallet/summary`))).json()) as Record<string, string>
    const before = await summary()

    delete process.env.PAYMENT_SANDBOX_ENABLED
    expect((await charge(1)).status).toBe(503)
    process.env.PAYMENT_SANDBOX_ENABLED = '1'

    const twice = await Promise.all([charge(1), charge(1)])
    expect(twice.map((r) => r.status).sort()).toEqual([200, 201])
    const after = await summary()
    expect(BigInt(before.availableMicros ?? '') - BigInt(after.availableMicros ?? '')).toBe(1_300_000n)
    expect(BigInt(after.monthlySpendMicros ?? '') - BigInt(before.monthlySpendMicros ?? '')).toBe(1_300_000n)
    // Real money next to it stays refundable in full
    expect(after.refundableMicros).toBe(before.refundableMicros)

    state.session = VIEWER
    expect((await charge(2)).status).toBe(403)

    // B has no sandbox credit: refused, even with real money, and A's wallet does not move
    state.session = B
    expect((await charge(3)).status).toBe(422)
    const db = state.db as TestDb['db']
    await db.asTenant({ ...B, actor: 'MEMBER' }, async (tx) => {
      await tx.query("INSERT INTO wallet (tenant_id, currency, created_by) VALUES ($1, 'USD', $2)", [B.tenantId, B.userId])
      await tx.query(
        "INSERT INTO topup (tenant_id, currency, method, amount_minor, provider, provider_payment_id) VALUES ($1, 'USD', 'ONLINE', 500, 'airwallex', 'real-b')",
        [B.tenantId],
      )
    })
    await tdb.db.asPlatform({ staffId: STAFF, reason: 'credit a real payment in a test' }, (tx) =>
      tx.query("UPDATE topup SET status = 'CREDITED' WHERE tenant_id = $1", [B.tenantId]),
    )
    expect((await charge(4)).status).toBe(422)
    expect(await available()).toBe('5000000')

    state.session = A
    expect(await available()).toBe(after.availableMicros)
  })

  it('refuses every workspace that is not on the list, and everyone when there is no list', async () => {
    state.session = A
    const order = (await (await create('90000')).json()) as { confirmUrl: string }
    const chargeOnce = () => chargeSandbox(post('/api/wallet/sandbox-charges', { requestId: '00000000-0000-4000-8000-000000000099' }))
    const refused = async () => {
      expect((await create()).status).toBe(503)
      expect((await confirm(order.confirmUrl)).status).toBe(503)
      expect((await chargeOnce()).status).toBe(503)
      expect(await (await getSummary(new Request(`${ORIGIN}/api/wallet/summary`))).json()).not.toHaveProperty('paymentSandbox')
    }

    state.session = C
    await refused()
    expect(await available()).toBeNull()

    state.session = A
    process.env.PAYMENT_SANDBOX_WORKSPACES = ''
    await refused()
  })

  it('keeps the test price private: never published, never in effect, no use for ordinary charges', async () => {
    const list = '5a4d0000-0000-4000-8000-000000000001'
    await expect(spend('spend-3', list, '5a4d0000-0000-4000-8000-000000000002')).rejects.toThrow()
    const seen = await (state.db as TestDb['db']).asTenant({ ...A, actor: 'MEMBER' }, (tx) => tx.query('SELECT 1 FROM price_list WHERE id = $1', [list]))
    expect(seen.rows).toEqual([])
    await expect(
      tdb.db.asPlatform({ staffId: STAFF, reason: 'try to publish the test price' }, (tx) =>
        tx.query("UPDATE price_list SET status = 'PUBLISHED', effective_from = now(), published_by = $2 WHERE id = $1", [list, STAFF]),
      ),
    ).rejects.toThrow(/price_list_sandbox_private/)
  })
})

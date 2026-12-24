import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const state = vi.hoisted(() => ({ db: null as unknown, session: null as unknown }))
vi.mock('@/server/db', () => ({ getDb: async () => state.db }))
vi.mock('@/server/session', () => ({ currentSession: async () => state.session, requireSession: async () => state.session }))

import { POST as chargeSandbox } from '@/app/api/wallet/sandbox-charges/route'
import { POST as confirmPayment } from '@/app/api/wallet/sandbox-payments/[paymentId]/confirm/route'
import { POST as createTopup } from '@/app/api/wallet/topups/route'
import { readBillingLedger } from '@/app/wallet/billing/billing-ledger-read'
import { formatBillingCents } from '@/app/wallet/billing/wallet-billing-model'

const ORIGIN = 'https://admin.example.com'
const STAFF = '00000000-0000-4000-8000-000000000000'
const id = (n: number) => `${String(n).repeat(8)}-0000-4000-8000-000000000000`
const A = { tenantId: id(1), userId: id(3) }
const B = { tenantId: id(2), userId: id(4) }
const post = (path: string, body: unknown) =>
  new Request(`${ORIGIN}${path}`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) })

let tdb: TestDb
describe('track4 #129 the billing page reads the wallet ledger', () => {
  beforeAll(async () => {
    tdb = await createTestDb()
    state.db = createEntryDb(tdb.appDriver, 'admin')
    await tdb.db.asPlatform({ staffId: STAFF, reason: 'two workspaces for a test' }, async (tx) => {
      for (const [n, u] of [A.userId, B.userId].entries())
        await tx.query('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [u, `u${n}@example.com`])
      for (const [t, slug] of [
        [A, 'pay-a'],
        [B, 'pay-b'],
      ] as const) {
        await tx.query(
          `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           SELECT $1, $2, $2, $2, 'SG', pack_code, version, 'ACTIVE' FROM pack_version LIMIT 1`,
          [t.tenantId, slug],
        )
        await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [t.tenantId, t.userId])
      }
    })
    process.env.PAYMENT_SANDBOX_ENABLED = '1'
    process.env.PAYMENT_SANDBOX_WORKSPACES = 'pay-a'
    state.session = A
    const order = (await (await createTopup(post('/api/wallet/topups', { method: 'online_qr', currency: 'USD', amountMinor: '50000' }))).json()) as {
      confirmUrl: string
    }
    await confirmPayment(post(order.confirmUrl, {}), { params: Promise.resolve({ paymentId: order.confirmUrl.split('/').at(-2) ?? '' }) })
    await chargeSandbox(post('/api/wallet/sandbox-charges', { requestId: '00000000-0000-4000-8000-000000000001' }))
  })
  afterAll(async () => {
    delete process.env.PAYMENT_SANDBOX_ENABLED
    delete process.env.PAYMENT_SANDBOX_WORKSPACES
    await tdb.close()
  })

  it('shows the stored balance and charges, labels sandbox money, and keeps workspaces apart', async () => {
    const a = await readBillingLedger(A as never)
    expect(a.currency).toBe('USD')
    expect(a.usageItems).toHaveLength(1)
    expect(a.usageItems[0]?.modelOrChannel).toBe('SANDBOX test charge (no real money)')
    const charged = a.usageItems[0]?.amountCents ?? 0
    expect(charged).toBeGreaterThan(0)
    expect(a.balanceCents).toBe(50000 - charged)
    expect(a.sandboxCents).toBe(a.balanceCents)
    expect(formatBillingCents(a.balanceCents ?? 0, 'en', 'USD')).toMatch(/^USD /)

    const b = await readBillingLedger(B as never)
    expect(b).toMatchObject({ balanceCents: null, usageItems: [], adjustments: [] })
  })
})

// E3-10 order tracking: accepted quote -> in production -> shipped with a tracking number -> completed, with the unpaid
// balance reminder before shipping. Real migrations, the `admin` database entry and the route handlers.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const state = vi.hoisted(() => ({ session: null as unknown, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: state.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => state.session }))

import { POST as advance } from '@/app/api/merchant/orders/[orderId]/route'
import { POST as create, GET as list } from '@/app/api/merchant/orders/route'
import { approveAndSendMerchantQuote, createMerchantQuoteDraft } from '@/server/merchant-quotes-payments'

const ORIGIN = 'https://admin.neutral-host.test'

describe('E3-10 order tracking', () => {
  let tdb: TestDb
  const who = (slug: string) => ({ tenantId: '', userId: '', tenantSlug: slug })
  const owner = who('order-one')
  const editor = who('order-one')
  const other = who('order-two')
  let quoteId = ''
  let buyerToken = ''
  let db: ReturnType<typeof createEntryDb>
  let orderId = ''

  const asPlatform = <T>(sql: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql, params)).rows
    })
  const post = (handler: () => Promise<Response>) => handler()
  const request = (body: unknown) =>
    new Request(`${ORIGIN}/api/merchant/orders`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  const start = (as: typeof owner) => {
    state.session = as
    return post(() => create(request({ quoteId })))
  }
  const step = (as: typeof owner, body: unknown) => {
    state.session = as
    return advance(request(body), { params: Promise.resolve({ orderId }) })
  }
  const rows = async (as: typeof owner) => {
    state.session = as
    return ((await (await list()).json()) as { orders: Record<string, unknown>[] }).orders
  }

  beforeAll(async () => {
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    state.getDb.mockResolvedValue(db)
    for (const [member, role] of [
      [owner, 'OWNER'],
      [editor, 'EDITOR'],
      [other, 'OWNER'],
    ] as const) {
      const [t] = await asPlatform<{ id: string }>(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, 'Example Co', '示例', 'VN', 'lighting', '1.0', 'ACTIVE') ON CONFLICT (slug) DO UPDATE SET slug = EXCLUDED.slug RETURNING id`,
        [member.tenantSlug],
      )
      const [u] = await asPlatform<{ id: string }>(`INSERT INTO user_account (email, display_name, email_verified_at) VALUES ($1, $1, now()) RETURNING id`, [
        `${role}@${member.tenantSlug}.test`,
      ])
      member.tenantId = t?.id ?? ''
      member.userId = u?.id ?? ''
      await asPlatform(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')`, [member.tenantId, member.userId, role])
    }
    quoteId = (await createMerchantQuoteDraft(db, owner, { currency: 'EUR', lines: [{ description: 'Brass valve', quantity: '500', unitPriceMinor: '420' }] }))
      .id
    buyerToken = (await approveAndSendMerchantQuote(db, owner, quoteId)).buyerViewToken
  }, 180_000)
  afterAll(async () => {
    await tdb?.close()
  })

  it('takes only an accepted quote', async () => {
    expect((await start(owner)).status).toBe(409)
    // the buyer accepts through the quote link
    await createEntryDb(tdb.appDriver, 'edge').asPublic({ tenantId: owner.tenantId }, async (tx) => {
      await tx.query(`SELECT set_config('app.buyer_token', $1, true)`, [buyerToken])
      await tx.query(`UPDATE quote SET status = 'ACCEPTED' WHERE id = $1::uuid`, [quoteId])
    })
    expect(await rows(owner)).toMatchObject([{ status: 'ACCEPTED', orderId: null, outstandingMinor: '210000', currency: 'EUR' }])
    expect((await start(editor)).status).toBe(403)
    expect((await start(other)).status).toBe(404)
  })

  it('goes into production and reminds the owner of the unpaid balance', async () => {
    const res = await start(owner)
    expect(res.status).toBe(200)
    orderId = ((await res.json()) as { id: string }).id
    expect(await asPlatform(`SELECT status FROM order_lite WHERE quote_id = $1`, [quoteId])).toEqual([{ status: 'IN_PRODUCTION' }])
    // the balance reminder of this step, and the notice the buyer's acceptance wrote before it
    expect(await asPlatform(`SELECT user_id, event_type FROM notification WHERE tenant_id = $1 ORDER BY event_type`, [owner.tenantId])).toEqual([
      { user_id: owner.userId, event_type: 'payment.balance_due' },
      { user_id: owner.userId, event_type: 'quote.accepted' },
    ])
  })

  it('ships only with a tracking number and an explicit confirmation, then completes', async () => {
    expect((await step(owner, { action: 'ship' })).status).toBe(400)
    expect((await step(owner, { action: 'ship', trackingNumber: 'DHL 123456' })).status).toBe(409)
    expect((await step(other, { action: 'ship', trackingNumber: 'DHL 123456', acknowledgeUnpaid: true })).status).toBe(404)
    expect((await step(editor, { action: 'ship', trackingNumber: 'DHL 123456', acknowledgeUnpaid: true })).status).toBe(403)
    expect((await step(owner, { action: 'complete' })).status).toBe(409)
    expect((await step(owner, { action: 'ship', carrier: 'DHL', trackingNumber: 'DHL 123456', acknowledgeUnpaid: true })).status).toBe(200)
    expect((await step(owner, { action: 'complete' })).status).toBe(200)
    expect(await rows(owner)).toMatchObject([{ status: 'COMPLETED', carrier: 'DHL', trackingNumber: 'DHL 123456' }])
    expect(await rows(other)).toEqual([])
  })
})

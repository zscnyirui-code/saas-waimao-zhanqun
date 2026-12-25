// A workspace with 300 records of each kind: every page is reachable, the totals cover all of them, and the oldest
// record is found by the server search. Real migrations, the `admin` database entry and the real route handlers.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ getDb: vi.fn(), session: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('@/server/api-http', async (original) => ({
  ...(await original<typeof import('@/server/api-http')>()),
  requireApiSession: () => mocks.session(),
}))

import { GET as contactsRoute } from '@/app/api/crm/contacts/route'
import { GET as inquiriesRoute } from '@/app/api/merchant/inquiries/route'
import { listMerchantProductsSnapshot } from '@/server/merchant-catalog-ledger'
import { listMerchantQuotesAndPayments } from '@/server/merchant-quotes-payments'
import { listOrders } from '@/server/order-tracking'

const TENANT = 'c1000000-0000-4000-8000-000000000001'
const OTHER = 'c1000000-0000-4000-8000-000000000002'
const USER = 'c1000000-0000-4000-8000-000000000011'
const OTHER_USER = 'c1000000-0000-4000-8000-000000000012'
const SALES = 'c1000000-0000-4000-8000-000000000013'
const EDITOR = 'c1000000-0000-4000-8000-000000000014'
type Session = Parameters<typeof listOrders>[1]
const me = { tenantId: TENANT, userId: USER } as Session
const them = { tenantId: OTHER, userId: OTHER_USER } as Session

describe('lists of a workspace with a lot of data', () => {
  let tdb: TestDb
  const db = () => createEntryDb(tdb.appDriver, 'admin')

  async function get(route: (request: Request) => Promise<Response>, session: Session, query: string) {
    mocks.session.mockResolvedValue(session)
    const response = await route(new Request(`http://admin.test/api?${query}`))
    expect(response.status).toBe(200)
    // biome-ignore lint/suspicious/noExplicitAny: route payloads are read field by field below
    return (await response.json()) as any
  }

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    mocks.getDb.mockResolvedValue(db())
    // Bulk rows are written as they would look after their own flows; the per-row guards are off while seeding
    const guarded = ['inquiry', 'quote', 'order_lite']
    for (const table of guarded) await tdb.execWithNotices(`ALTER TABLE ${table} DISABLE TRIGGER USER`)
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      for (const [tenant, slug] of [
        [TENANT, 'busy'],
        [OTHER, 'quiet'],
      ] as const) {
        await tx.query(
          `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $2, $2, $2, 'CN', 'lighting', '1.0', 'ACTIVE')`,
          [tenant, slug],
        )
      }
      for (const [tenant, user, role] of [
        [TENANT, USER, 'OWNER'],
        [TENANT, SALES, 'SALES'],
        [TENANT, EDITOR, 'EDITOR'],
        [OTHER, OTHER_USER, 'OWNER'],
      ] as const) {
        await tx.query('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [user, `${user}@example.test`])
        await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenant, user, role])
      }
      await tx.query('UPDATE tenant SET sales_sees_own_inquiries_only = true WHERE id = $1', [TENANT])
      await tx.query(
        `INSERT INTO inquiry (tenant_id, channel, buyer_name, message, received_at)
         SELECT $1, 'MANUAL', 'Buyer ' || i, 'Please quote', now() - (4000 - i) * interval '1 hour' FROM generate_series(1, 300) i`,
        [TENANT],
      )
      await tx.query(
        `INSERT INTO contact (tenant_id, name, source, created_at)
         SELECT $1, 'Customer ' || i, 'MANUAL', now() - (2000 - i) * interval '1 hour' FROM generate_series(1, 300) i`,
        [TENANT],
      )
      await tx.query(
        `INSERT INTO product (tenant_id, name_zh, slug, sku)
         SELECT $1, 'Lamp ' || i, 'lamp-' || i, 'SKU-' || i FROM generate_series(1, 300) i`,
        [TENANT],
      )
      await tx.query(
        `INSERT INTO quote (tenant_id, kind, status, number_year, number_seq, currency, total_minor, approved_by, sent_at, valid_until, accepted_at,
                            created_by, updated_at)
         SELECT $1, 'QUOTE', 'ACCEPTED', 2026, i, 'USD', i, $2, now(), now() + interval '30 days', now(), $2, now() - (2000 - i) * interval '1 hour'
           FROM generate_series(1, 300) i`,
        [TENANT, USER],
      )
      await tx.query(
        `INSERT INTO order_lite (tenant_id, quote_id, status, created_by, updated_at)
         SELECT tenant_id, id, 'IN_PRODUCTION', created_by, updated_at FROM quote WHERE tenant_id = $1`,
        [TENANT],
      )
      await tx.query("UPDATE inquiry SET status = 'WON' WHERE buyer_name IN ('Buyer 1', 'Buyer 2')")
    })
    for (const table of guarded) await tdb.execWithNotices(`ALTER TABLE ${table} ENABLE TRIGGER USER`)
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('pages through every inquiry, counts all of them, filters and searches the old ones', async () => {
    const first = await get(inquiriesRoute, me, '')
    expect(first.items).toHaveLength(200)
    expect(first).toMatchObject({ total: 300, matched: 300, statusCounts: { NEW: 298, WON: 2 } })
    const second = await get(inquiriesRoute, me, 'page=2')
    expect(second.items).toHaveLength(100)
    expect(second.items.at(-1).buyerName).toBe('Buyer 1')
    expect(new Set([...first.items, ...second.items].map((item) => item.id)).size).toBe(300)
    const won = await get(inquiriesRoute, me, 'status=won')
    expect(won.items.map((item: { buyerName: string }) => item.buyerName)).toEqual(['Buyer 2', 'Buyer 1'])
    expect(won).toMatchObject({ total: 300, matched: 2 })
    expect((await get(inquiriesRoute, me, 'q=buyer+300')).total).toBe(1)
    // A wildcard typed by the user is taken literally
    expect((await get(inquiriesRoute, me, 'q=%25')).total).toBe(0)
  }, 60_000)

  it('pages through every quote and order and finds the oldest by number', async () => {
    const first = await listMerchantQuotesAndPayments(db(), me)
    const second = await listMerchantQuotesAndPayments(db(), me, undefined, 2)
    expect([first.quotes.length, second.quotes.length, first.quoteTotal, second.quoteTotal]).toEqual([200, 100, 300, 300])
    expect(second.quotes.at(-1)?.number).toBe('QT-2026-0001')
    expect((await listMerchantQuotesAndPayments(db(), me, 'QT-2026-0001')).quotes.map((q) => q.number)).toEqual(['QT-2026-0001'])
    const orders = await listOrders(db(), me)
    const older = await listOrders(db(), me, undefined, 2)
    expect([orders.orders.length, older.orders.length, orders.total]).toEqual([200, 100, 300])
    expect(older.orders.at(-1)?.quoteNumber).toBe('QT-2026-0001')
    expect((await listOrders(db(), me, 'QT-2026-0001')).orders.map((o) => o.quoteNumber)).toEqual(['QT-2026-0001'])
  }, 60_000)

  it('reaches the oldest customer by page and by search in the contact directory', async () => {
    const last = await get(contactsRoute, me, 'page=3&pageSize=100')
    expect(last.total).toBe(300)
    expect(last.items.at(-1).contactName).toBe('Customer 1')
    const found = await get(contactsRoute, me, 'company=Customer+1&pageSize=100')
    expect(found.total).toBe(111)
  }, 60_000)

  it('lists every product', async () => {
    expect((await listMerchantProductsSnapshot(db(), me)).products).toHaveLength(300)
  }, 60_000)

  it('shows another workspace none of them, paged, searched or not', async () => {
    for (const query of ['', 'page=2', 'q=Buyer+1']) expect(await get(inquiriesRoute, them, query)).toMatchObject({ items: [], total: 0 })
    for (const search of [undefined, 'QT-2026-0001']) {
      expect((await listMerchantQuotesAndPayments(db(), them, search)).quoteTotal).toBe(0)
      expect((await listOrders(db(), them, search)).orders).toEqual([])
    }
    expect((await get(contactsRoute, them, 'company=Customer')).total).toBe(0)
    expect((await listMerchantProductsSnapshot(db(), them)).products).toEqual([])
  }, 60_000)

  it('keeps role limits when searching and paging', async () => {
    const sales = { tenantId: TENANT, userId: SALES } as Session
    expect(await get(inquiriesRoute, sales, 'q=Buyer')).toMatchObject({ items: [], total: 0 })
    await expect(listMerchantQuotesAndPayments(db(), { tenantId: TENANT, userId: EDITOR } as Session, 'QT', 2)).rejects.toMatchObject({
      code: 'forbidden',
    })
  }, 60_000)
})

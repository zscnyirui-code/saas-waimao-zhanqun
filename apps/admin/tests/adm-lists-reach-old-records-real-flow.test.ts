// A workspace with more records than a list holds: the list says how many there really are and the oldest record is
// reached by the server search. Real migrations and the `admin` database entry.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const browser = vi.hoisted(() => ({ getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: browser.getDb }))

import { loadCustomerRows } from '@/app/customers/customer-rows'
import { listMerchantInboxInquiries } from '@/server/merchant-inquiries-workbench'
import { listMerchantQuotesAndPayments } from '@/server/merchant-quotes-payments'
import { listOrders } from '@/server/order-tracking'

const TENANT = 'c1000000-0000-4000-8000-000000000001'
const OTHER = 'c1000000-0000-4000-8000-000000000002'
const USER = 'c1000000-0000-4000-8000-000000000011'
const OTHER_USER = 'c1000000-0000-4000-8000-000000000012'
const me = { tenantId: TENANT, userId: USER } as Parameters<typeof listOrders>[1]
const them = { tenantId: OTHER, userId: OTHER_USER } as Parameters<typeof listOrders>[1]

describe('lists of a workspace with a lot of data', () => {
  let tdb: TestDb
  const db = () => createEntryDb(tdb.appDriver, 'admin')

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    browser.getDb.mockResolvedValue(db())
    // Bulk rows are written as they would look after their own flows; the per-row guards are off while seeding
    const guarded = ['inquiry', 'quote', 'order_lite']
    for (const table of guarded) await tdb.execWithNotices(`ALTER TABLE ${table} DISABLE TRIGGER USER`)
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      for (const [tenant, user, slug] of [
        [TENANT, USER, 'busy'],
        [OTHER, OTHER_USER, 'quiet'],
      ] as const) {
        await tx.query(
          `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $2, $2, $2, 'CN', 'lighting', '1.0', 'ACTIVE')`,
          [tenant, slug],
        )
        await tx.query('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [user, `owner@${slug}.test`])
        await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [tenant, user])
      }
      await tx.query(
        `INSERT INTO inquiry (tenant_id, channel, buyer_name, message, received_at)
         SELECT $1, 'MANUAL', 'Buyer ' || i, 'Please quote', now() - (4000 - i) * interval '1 hour' FROM generate_series(1, 505) i`,
        [TENANT],
      )
      await tx.query(
        `INSERT INTO contact (tenant_id, name, source, updated_at)
         SELECT $1, 'Customer ' || i, 'MANUAL', now() - (2000 - i) * interval '1 hour' FROM generate_series(1, 1005) i`,
        [TENANT],
      )
      await tx.query(
        `INSERT INTO quote (tenant_id, kind, status, number_year, number_seq, currency, total_minor, approved_by, sent_at, valid_until, accepted_at,
                            created_by, updated_at)
         SELECT $1, 'QUOTE', 'ACCEPTED', 2026, i, 'USD', i, $2, now(), now() + interval '30 days', now(), $2, now() - (2000 - i) * interval '1 hour'
           FROM generate_series(1, 1005) i`,
        [TENANT, USER],
      )
      await tx.query(
        `INSERT INTO order_lite (tenant_id, quote_id, status, created_by, updated_at)
         SELECT tenant_id, id, 'IN_PRODUCTION', created_by, updated_at FROM quote WHERE tenant_id = $1`,
        [TENANT],
      )
    })
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query("UPDATE inquiry SET status = 'WON' WHERE buyer_name IN ('Buyer 1', 'Buyer 2')")
    })
    for (const table of guarded) await tdb.execWithNotices(`ALTER TABLE ${table} ENABLE TRIGGER USER`)
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('holds the newest inquiries, counts all of them, and finds the oldest by search', async () => {
    const page = await listMerchantInboxInquiries(db(), me)
    expect(page.items).toHaveLength(500)
    expect(page.total).toBe(505)
    expect(page.statusCounts).toMatchObject({ NEW: 503, WON: 2 })
    expect(page.items.some((item) => item.status === 'WON')).toBe(false)
    const won = await listMerchantInboxInquiries(db(), me, undefined, 'won')
    expect(won.items.map((item) => item.buyerName)).toEqual(['Buyer 2', 'Buyer 1'])
    expect(won.total).toBe(505)
    const found = await listMerchantInboxInquiries(db(), me, 'buyer 1')
    expect(found.items.some((item) => item.buyerName === 'Buyer 1')).toBe(true)
    expect((await listMerchantInboxInquiries(db(), me, 'Buyer 505')).total).toBe(1)
    // A wildcard typed by the user is taken literally
    expect((await listMerchantInboxInquiries(db(), me, '%')).total).toBe(0)
  }, 60_000)

  it('holds the newest quotes and orders, counts all of them, and finds the oldest by number', async () => {
    const quotes = await listMerchantQuotesAndPayments(db(), me)
    expect(quotes.quotes).toHaveLength(1000)
    expect(quotes.quoteTotal).toBe(1005)
    const oldest = await listMerchantQuotesAndPayments(db(), me, 'QT-2026-0001')
    expect(oldest.quotes.map((q) => q.number)).toEqual(['QT-2026-0001'])
    expect(oldest.quoteTotal).toBe(1)
    const orders = await listOrders(db(), me)
    expect(orders.orders).toHaveLength(1000)
    expect(orders.total).toBe(1005)
    expect((await listOrders(db(), me, 'QT-2026-0001')).orders.map((o) => o.quoteNumber)).toEqual(['QT-2026-0001'])
  }, 60_000)

  it('counts customer stages over all customers when the table holds only the most recent', async () => {
    const customers = await loadCustomerRows(me)
    expect(customers?.rows).toHaveLength(1000)
    expect(customers?.truncated).toBe(true)
    expect(customers?.total).toBe(1005)
    expect(customers?.stageTotals).toMatchObject({ all: 1005, newLead: 1005, won: 0 })
  }, 60_000)

  it('shows another workspace none of them, searched or not', async () => {
    for (const search of [undefined, 'Buyer 1', 'QT-2026-0001']) {
      expect((await listMerchantInboxInquiries(db(), them, search)).total).toBe(0)
      expect((await listMerchantQuotesAndPayments(db(), them, search)).quoteTotal).toBe(0)
      expect((await listOrders(db(), them, search)).orders).toEqual([])
    }
    expect((await loadCustomerRows(them))?.rows).toEqual([])
  })
})

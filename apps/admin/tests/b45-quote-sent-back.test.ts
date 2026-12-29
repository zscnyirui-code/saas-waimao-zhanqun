// Batch 45 walk: a quote sent back was heard of by mail only. The list marks it and its author is told on the home page.
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const who = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: who.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => who.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { POST as submit } from '@/app/api/merchant/quotes/[quoteId]/submit-approval/route'
import { POST as createQuote } from '@/app/api/merchant/quotes/route'
import { listMerchantQuotesAndPayments } from '@/server/merchant-quotes-payments'
import { decideQuoteApproval, listQuotesSentBack, listQuotesToApprove } from '@/server/quote-approval'

const ORIGIN = 'https://admin.neutral-host.test'
let testDb: TestDb
let owner: { tenantId: string; userId: string }
let sales: { tenantId: string; userId: string }

const post = (path: string, body: unknown) =>
  new Request(`${ORIGIN}${path}`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) })

beforeAll(async () => {
  testDb = await createTestDb()
  who.getDb.mockResolvedValue(createEntryDb(testDb.appDriver, 'admin'))
  owner = await testDb.db.asAuth({}, async (tx) => {
    const res = await tx.query<{ out_tenant_id: string; out_user_id: string }>(
      "SELECT * FROM a1_self_service_provision_workspace('owner@back.example', 'back-a', 'back-a', 'lighting', 'en', NULL)",
    )
    return { tenantId: String(res.rows[0]?.out_tenant_id), userId: String(res.rows[0]?.out_user_id) }
  })
  sales = { tenantId: owner.tenantId, userId: '45000000-0000-4000-8000-0000000000a1' }
  await testDb.db.asPlatform({ staffId: '45000000-0000-4000-8000-0000000000a2', reason: 'test member' }, async (tx) => {
    await tx.query("INSERT INTO user_account (id, email, display_name) VALUES ($1, 'sales@back.example', 'sales')", [sales.userId])
    await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'SALES', 'ACTIVE')", [owner.tenantId, sales.userId])
  })
}, 120_000)

afterAll(async () => {
  await testDb.close()
})

it('marks a sent-back draft in the list and tells its author, until it is submitted again', async () => {
  const db = await who.getDb()
  who.session = sales
  const created = await createQuote(
    post('/api/merchant/quotes', { currency: 'USD', locale: 'en', lines: [{ description: 'Lamp', quantity: '1', unitPriceMinor: '1500' }] }),
  )
  const quoteId = ((await created.json()) as { quote: { id: string } }).quote.id
  const ask = () => submit(post(`/api/merchant/quotes/${quoteId}/submit-approval`, {}), { params: Promise.resolve({ quoteId }) })
  const listed = async (session: typeof owner) => (await listMerchantQuotesAndPayments(db, session as never)).quotes.find((q) => q.id === quoteId)
  expect((await ask()).status).toBe(200)
  expect((await listed(sales))?.sentBack).toBeUndefined()

  const waiting = (await listQuotesToApprove(db, owner as never)).items[0]
  await decideQuoteApproval(db, owner as never, String(waiting?.approvalId), 'REJECT', 'Price is too low')
  expect((await listed(sales))?.sentBack).toBe(true)
  expect((await listed(owner))?.sentBack).toBe(true)
  expect(await listQuotesSentBack(db, sales as never)).toEqual([{ quoteId, currency: 'USD', totalMinor: '1500', reason: 'Price is too low' }])
  // only its author is told
  expect(await listQuotesSentBack(db, owner as never)).toEqual([])

  who.session = sales
  expect((await ask()).status).toBe(200)
  expect((await listed(sales))?.sentBack).toBeUndefined()
  expect(await listQuotesSentBack(db, sales as never)).toEqual([])
})

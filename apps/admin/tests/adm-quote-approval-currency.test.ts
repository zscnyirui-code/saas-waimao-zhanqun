// The amount an approver reads must use the currency's own decimals (core money helper).
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const who = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: who.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => who.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { POST as submit } from '@/app/api/merchant/quotes/[quoteId]/submit-approval/route'
import { POST as createQuote } from '@/app/api/merchant/quotes/route'
import { GET as queue } from '@/app/api/merchant/workflows/runs/route'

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
      "SELECT * FROM a1_self_service_provision_workspace('owner@currency.example', 'currency-a', 'currency-a', 'lighting', 'en', NULL)",
    )
    return { tenantId: String(res.rows[0]?.out_tenant_id), userId: String(res.rows[0]?.out_user_id) }
  })
  sales = { tenantId: owner.tenantId, userId: '5a1e5000-0000-4000-8000-000000000001' }
  await testDb.db.asPlatform({ staffId: '5a1e5000-0000-4000-8000-000000000002', reason: 'test member' }, async (tx) => {
    await tx.query("INSERT INTO user_account (id, email, display_name) VALUES ($1, 'sales@currency.example', 'sales')", [sales.userId])
    await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'SALES', 'ACTIVE')", [owner.tenantId, sales.userId])
  })
}, 120_000)

afterAll(async () => {
  await testDb.close()
})

it.each([
  ['VND', '1500000', 'VND 1,500,000'],
  ['KWD', '1500', 'KWD 1.500'],
  ['USD', '1500', 'USD 15.00'],
])('%s: the approval summary and the queue use the currency decimals', async (currency, unitPriceMinor, shown) => {
  who.session = sales
  const created = await createQuote(post('/api/merchant/quotes', { currency, locale: 'en', lines: [{ description: 'Lamp', quantity: '1', unitPriceMinor }] }))
  const quoteId = ((await created.json()) as { quote: { id: string } }).quote.id
  const res = await submit(post(`/api/merchant/quotes/${quoteId}/submit-approval`, {}), { params: Promise.resolve({ quoteId }) })
  expect(res.status).toBe(200)
  const rows = await testDb.db.asTenant(
    { ...owner, actor: 'MEMBER', readOnly: true },
    async (tx) => (await tx.query<{ summary_zh: string }>('SELECT summary_zh FROM approval_request WHERE subject_id = $1::uuid', [quoteId])).rows,
  )
  expect(rows[0]?.summary_zh).toBe(`报价审批：${shown}`)
  who.session = owner
  expect(JSON.stringify(await (await queue()).json())).toContain(`Quote approval: ${shown}`)
})

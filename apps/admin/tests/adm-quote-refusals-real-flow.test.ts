// Quote API refusals: a missing currency is named; another workspace's product reads exactly like a product that does not exist.
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const who = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: who.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => who.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { PATCH as edit } from '@/app/api/merchant/quotes/[quoteId]/route'
import { POST as createQuote } from '@/app/api/merchant/quotes/route'

const ORIGIN = 'https://admin.neutral-host.test'
type Member = { tenantId: string; userId: string }
let testDb: TestDb
let owner: Member
let other: Member
let foreignProduct: string

const provision = (email: string, slug: string) =>
  testDb.db.asAuth({}, async (tx) => {
    const res = await tx.query<{ out_tenant_id: string; out_user_id: string }>('SELECT * FROM a1_self_service_provision_workspace($1, $2, $3, $4, $5, NULL)', [
      email,
      slug,
      slug,
      'lighting',
      'en',
    ])
    const row = res.rows[0] as { out_tenant_id: string; out_user_id: string }
    return { tenantId: row.out_tenant_id, userId: row.out_user_id }
  })

const request = (path: string, body: unknown, method = 'POST') => {
  who.session = owner
  return new Request(`${ORIGIN}${path}`, { method, headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) })
}
const line = (productId?: string) => ({ description: 'Lamp', quantity: '1', unit: 'pcs', unitPriceMinor: '100', ...(productId ? { productId } : {}) })
const create = async (body: unknown) => {
  const res = await createQuote(request('/api/merchant/quotes', body))
  return { status: res.status, body: (await res.json()) as Record<string, unknown> & { quote?: { id: string } } }
}
const count = (table: 'quote' | 'quote_line') =>
  testDb.db.asTenant(
    { ...owner, actor: 'MEMBER', readOnly: true },
    async (tx) => (await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`)).rows[0]?.n,
  )

beforeAll(async () => {
  testDb = await createTestDb()
  who.getDb.mockResolvedValue(createEntryDb(testDb.appDriver, 'admin'))
  owner = await provision('owner@refusal.example', 'refusal-a')
  other = await provision('owner-b@refusal.example', 'refusal-b')
  foreignProduct = await testDb.db.asTenant({ ...other, actor: 'MEMBER' }, async (tx) => {
    const res = await tx.query<{ id: string }>(
      `INSERT INTO product (tenant_id, name_zh, slug) VALUES (app_tenant_id(), 'Secret lamp', 'secret-lamp') RETURNING id`,
    )
    return res.rows[0]?.id ?? ''
  })
}, 120_000)

afterAll(async () => {
  await testDb.close()
})

describe('quote refusals', () => {
  it('names the currency when a manual quote has none', async () => {
    const res = await create({ lines: [line()] })
    expect(res.status).toBe(400)
    expect(res.body).toMatchObject({ code: 'invalid_input', field: 'currency' })
    expect(await count('quote')).toBe(0)
  })

  it("refuses another workspace's product like a missing one and writes nothing", async () => {
    const foreign = await create({ currency: 'USD', lines: [line(foreignProduct)] })
    const missing = await create({ currency: 'USD', lines: [line(randomUUID())] })
    expect(foreign.status).toBe(422)
    expect(foreign).toEqual(missing)
    expect(JSON.stringify(foreign.body)).not.toContain('Secret')
    expect(await count('quote')).toBe(0)

    const own = await create({ currency: 'USD', lines: [line()] })
    const quoteId = own.body.quote?.id ?? ''
    const res = await edit(request(`/api/merchant/quotes/${quoteId}`, { lines: [line(foreignProduct)] }, 'PATCH'), {
      params: Promise.resolve({ quoteId }),
    })
    expect(res.status).toBe(422)
    expect(await count('quote_line')).toBe(1)
  })
})

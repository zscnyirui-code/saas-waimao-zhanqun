// The archive / delete dialog states how many quotes and open inquiries still refer to a product.
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))

import { GET as listProducts } from '@/app/api/merchant/products/route'

let tdb: TestDb
const sql = <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(text, params)).rows
  })

async function workspace(slug: string) {
  const [tenant] = await sql<{ id: string }>(
    `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ($1, $1, $1, 'US', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
    [slug],
  )
  const [user] = await sql<{ id: string }>('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [`owner@${slug}.test`])
  await sql(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')`, [tenant?.id, user?.id])
  return { tenantId: tenant?.id ?? '', userId: user?.id ?? '' }
}

beforeAll(async () => {
  vi.stubEnv('DATABASE_URL', 'postgres://configured')
  tdb = await createTestDb()
  ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
}, 120_000)

afterAll(async () => {
  vi.unstubAllEnvs()
  await tdb?.close()
})

it('counts linked quotes and open inquiries for this workspace only', async () => {
  const a = await workspace('impact-a')
  const b = await workspace('impact-b')
  const [product] = await sql<{ id: string }>(`INSERT INTO product (tenant_id, name_zh, slug) VALUES ($1, 'Lamp', 'lamp') RETURNING id`, [a.tenantId])
  const inquiry = (status: string) =>
    sql(`INSERT INTO inquiry (tenant_id, channel, message, status, product_ids) VALUES ($1, 'WEB_FORM', 'm', $2, ARRAY[$3]::uuid[])`, [
      a.tenantId,
      status,
      product?.id,
    ])
  await inquiry('NEW')
  await inquiry('LOST')
  await createEntryDb(tdb.appDriver, 'admin').asTenant({ ...a, actor: 'MEMBER' }, async (tx) => {
    const quote = await tx.query<{ id: string }>(
      `INSERT INTO quote (tenant_id, kind, locale, currency, created_by) VALUES (app_tenant_id(), 'QUOTE', 'en', 'USD', app_user_id()) RETURNING id`,
    )
    await tx.query(`INSERT INTO quote_line (tenant_id, quote_id, product_id, description, quantity) VALUES (app_tenant_id(), $1, $2, 'Lamp', 1)`, [
      quote.rows[0]?.id,
      product?.id,
    ])
  })

  const read = async (who: typeof a) => {
    ctx.session = who
    const res = await listProducts(new Request('https://admin.neutral-host.test/api/merchant/products'))
    return ((await res.json()) as { items: { id: string; linkedQuoteCount: number; activeInquiryCount: number }[] }).items
  }
  expect(await read(a)).toMatchObject([{ id: product?.id, linkedQuoteCount: 1, activeInquiryCount: 1 }])
  expect(await read(b)).toEqual([])
})

// Page item #79 /products/variants: a merchant creates, edits and deletes variants.
// Real route handlers, migrations and `admin` database entry; only the session is controlled.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session }))

import { PATCH as editVariant, DELETE as removeVariant } from '@/app/api/merchant/products/[productId]/variants/[variantId]/route'
import { POST as addVariant, GET as listVariants } from '@/app/api/merchant/products/[productId]/variants/route'

const ORIGIN = 'https://admin.neutral-host.test'
const tenantA = '11111111-1111-4111-8111-111111111111'
const tenantB = '22222222-2222-4222-8222-222222222222'
const product = 'cccccccc-1111-4111-8111-111111111111'
const owner = { tenantId: tenantA, userId: 'aaaaaaaa-1111-4111-8111-111111111111' }
const sales = { tenantId: tenantA, userId: 'aaaaaaaa-2222-4222-8222-222222222222' }
const viewer = { tenantId: tenantA, userId: 'aaaaaaaa-3333-4333-8333-333333333333' }
const outsider = { tenantId: tenantB, userId: 'bbbbbbbb-1111-4111-8111-111111111111' }
const variant = { modelNo: 'DL-EU', sku: 'DL-EU-1', optionValues: { plug_type: 'EU' } }

describe('#79 product variants', () => {
  let tdb: TestDb
  const params = { params: Promise.resolve({ productId: product }) }
  const request = (method: string, body: unknown) =>
    new Request(`${ORIGIN}/api/merchant/products/${product}/variants`, {
      method,
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  const add = (body: unknown) => addVariant(request('POST', body), params)
  const list = async () => (await (await listVariants(new Request(`${ORIGIN}/x`), params)).json()).items
  const one = (variantId: string) => ({ params: Promise.resolve({ productId: product, variantId }) })
  const edit = (id: string, body: unknown) => editVariant(request('PATCH', body), one(id))
  const remove = (id: string) => removeVariant(request('DELETE', {}), one(id))

  beforeAll(async () => {
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await tdb.admin.execInTransaction(`SET LOCAL ROLE app_platform;
      INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES
        ('${tenantA}','variant-a','A','A','CN','lighting','1.0','ACTIVE'),
        ('${tenantB}','variant-b','B','B','CN','lighting','1.0','ACTIVE');
      INSERT INTO user_account(id,email,display_name) VALUES
        ('${owner.userId}','owner@a.example.test','o'), ('${sales.userId}','sales@a.example.test','s'),
        ('${viewer.userId}','viewer@a.example.test','v'), ('${outsider.userId}','owner@b.example.test','b');
      INSERT INTO membership(tenant_id,user_id,role) VALUES
        ('${tenantA}','${owner.userId}','OWNER'), ('${tenantA}','${sales.userId}','SALES'),
        ('${tenantA}','${viewer.userId}','VIEWER'), ('${tenantB}','${outsider.userId}','OWNER');
      INSERT INTO product(id,tenant_id,name_zh,slug,status) VALUES ('${product}','${tenantA}','台灯','desk-lamp','DRAFT');`)
  }, 120_000)

  afterAll(async () => {
    await tdb?.close()
  })

  it('creates, edits and deletes; SALES, VIEWER and another tenant cannot', async () => {
    ctx.session = owner
    const created = await add(variant)
    expect(created.status).toBe(201)
    const { id } = await created.json()
    expect((await add({ ...variant, sku: null, optionValues: {} })).status).toBe(409)
    expect((await edit(id, { modelNo: 'DL-UK', sku: null, optionValues: { plug_type: 'UK' } })).status).toBe(200)
    expect(await list()).toMatchObject([{ modelNo: 'DL-UK', sku: null, optionValues: { plug_type: 'UK' } }])

    for (const [session, status] of [
      [sales, 403],
      [viewer, 403],
      [outsider, 404],
    ] as const) {
      ctx.session = session
      expect((await add({ modelNo: 'X', sku: null, optionValues: {} })).status).toBe(status)
      expect((await edit(id, variant)).status).toBe(status)
      expect((await remove(id)).status).toBe(status)
    }

    ctx.session = owner
    expect((await remove(id)).status).toBe(200)
    expect(await list()).toHaveLength(0)
  })
})

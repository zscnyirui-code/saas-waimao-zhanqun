// B4-07：已上架商品的文案在一个事务里直接保存，上架状态从不经过草稿。全迁移 PGlite。
import { randomUUID } from 'node:crypto'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { PUT } from '../src/app/api/merchant/products/[productId]/copy/[locale]/route'

const { session, getDb } = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession: session }))
vi.mock('@/server/db', () => ({ getDb }))

const tenantA = randomUUID()
const tenantB = randomUUID()
const owner = randomUUID()
const sales = randomUUID()
const outsider = randomUUID()
const product = randomUUID()
const origin = 'https://merchant.example.test'
let fixture: TestDb
let db: Db

async function platform<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  return fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(sql, params)).rows as T[]
  })
}

beforeAll(async () => {
  fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  db = createEntryDb(fixture.appDriver, 'admin')
  getDb.mockResolvedValue(db)
  for (const user of [owner, sales, outsider])
    await platform("INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,'Sample')", [user, `${user}@example.test`])
  for (const [id, member] of [
    [tenantA, owner],
    [tenantB, outsider],
  ]) {
    await platform(
      "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,$2,'Fixture','样例','VN','lighting','1.0','ACTIVE')",
      [id, `listed-${id?.slice(0, 12)}`],
    )
    await platform("INSERT INTO membership(tenant_id,user_id,role) VALUES ($1,$2,'OWNER')", [id, member])
  }
  await platform("INSERT INTO membership(tenant_id,user_id,role) VALUES ($1,$2,'SALES')", [tenantA, sales])
  await platform("INSERT INTO product(tenant_id,id,name_zh,slug,status) VALUES ($1,$2,'灯','listed-lamp','ACTIVE')", [tenantA, product])
}, 120000)
afterAll(async () => {
  await fixture?.close()
})

async function put(userId: string, tenantId: string, body: unknown) {
  session.mockResolvedValue({ userId, tenantId })
  const request = new Request(`${origin}/api/merchant/products/${product}/copy/zh-CN`, {
    method: 'PUT',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return PUT(request, { params: Promise.resolve({ productId: product, locale: 'zh-CN' }) })
}
const state = async () => ({
  product: await platform('SELECT status, xmin::text AS version FROM product WHERE id=$1', [product]),
  copy: await platform('SELECT locale, title FROM product_copy WHERE product_id=$1', [product]),
  revisions: await platform("SELECT snapshot->'product'->>'status' AS status FROM product_revision WHERE product_id=$1", [product]),
})
const next = { locale: 'zh-CN', title: '上架灯具', description: null, sellingPoints: [], applications: [] }

it('SALES 与另一租户写不进，库里不变', async () => {
  const before = await state()
  expect((await put(sales, tenantA, { expected: null, next, keepListed: true })).status).toBe(403)
  expect((await put(outsider, tenantB, { expected: null, next, keepListed: true })).status).toBe(404)
  expect(await state()).toStrictEqual(before)
})

it('keepListed 保存已上架商品的中文文案：商品行未被改写，版本快照记为在售', async () => {
  const before = await state()
  const response = await put(owner, tenantA, { expected: null, next, keepListed: true })
  expect(response.status).toBe(200)
  const after = await state()
  expect(after.product).toStrictEqual(before.product)
  expect(after.copy).toStrictEqual([{ locale: 'zh-CN', title: '上架灯具' }])
  expect(after.revisions).toStrictEqual([{ status: 'ACTIVE' }])
})

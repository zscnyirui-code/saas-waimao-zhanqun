// B4-13 /products/content-states: an earlier version is restored through the real route as a new version.
import { randomUUID } from 'node:crypto'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { POST } from '@/app/api/merchant/products/[productId]/revisions/route'
import { loadContentSkus } from '@/app/products/content-states/load-skus'
import { createMerchantProduct, updateMerchantProductBasic } from '@/server/merchant-catalog-ledger'
import type { AdminSession } from '@/server/session'
import { createEntryDb } from '../../../packages/db/src/connect.ts'

let session: AdminSession | null = null
let db: ReturnType<typeof createEntryDb>
let fixture: TestDb

vi.mock('@/server/session', () => ({ currentSession: async () => session }))
vi.mock('@/server/db', () => ({ getDb: async () => db }))

const owner = { tenantId: randomUUID(), userId: randomUUID() } as AdminSession
const sales = { tenantId: owner.tenantId, userId: randomUUID() } as AdminSession
const stranger = { tenantId: randomUUID(), userId: randomUUID() } as AdminSession

async function platform<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  return fixture.appDriver.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(sql, params)).rows
  })
}

beforeAll(async () => {
  fixture = await createTestDb()
  db = createEntryDb(fixture.appDriver, 'admin')
  for (const [s, role] of [
    [owner, 'OWNER'],
    [sales, 'SALES'],
    [stranger, 'OWNER'],
  ] as const) {
    await platform(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES ($1, $2, $2, $2, 'MY', 'lighting', '1.0', 'ACTIVE') ON CONFLICT (id) DO NOTHING`,
      [s.tenantId, `t-${s.tenantId.slice(0, 8)}`],
    )
    await platform(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)`, [s.userId, `${s.userId}@example.test`])
    await platform(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')`, [s.tenantId, s.userId, role])
  }
}, 120_000)

afterAll(async () => {
  await fixture.close()
})

const post = (productId: string, body: unknown, origin = 'http://localhost') =>
  POST(
    new Request(`http://localhost/api/merchant/products/${productId}/revisions`, {
      method: 'POST',
      headers: { origin, host: 'localhost', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ productId }) },
  )

it('restores an earlier version as a new one and refuses the wrong role, tenant, origin and baseline', async () => {
  const made = await createMerchantProduct(db, owner, { nameZh: '旧名称', slug: 'lamp', modelNo: 'M-1' })
  // 上架本身另有测试；这里直接设为在售，恢复旧版本不能把它改回草稿
  await platform("UPDATE product SET status = 'ACTIVE' WHERE id = $1", [made.id])
  await updateMerchantProductBasic(db, owner, made.id, { nameZh: '改错的名称', modelNo: 'M-2' })
  const before = await platform<{ revision: number; snapshot: unknown }>(
    'SELECT revision, snapshot FROM product_revision WHERE product_id = $1 ORDER BY revision',
    [made.id],
  )

  const page = await loadContentSkus(db, owner)
  expect(page.histories[made.id]?.latest).toBe(2)
  expect(page.histories[made.id]?.earlier).toMatchObject([{ revision: 1, changes: [{ field: 'nameZh', value: '旧名称' }] }])

  const input = { revision: 1, expectedRevision: 2 }
  session = null
  expect((await post(made.id, input)).status).toBe(401)
  session = sales
  expect((await post(made.id, input)).status).toBe(403)
  session = stranger
  expect((await post(made.id, input)).status).toBe(404)
  session = owner
  expect((await post(made.id, input, 'http://evil.test')).status).toBe(403)
  expect((await post(made.id, { revision: 2, expectedRevision: 2 })).status).toBe(400)
  expect((await post(made.id, { revision: 1, expectedRevision: 3 })).status).toBe(409)

  const ok = await post(made.id, input)
  expect(ok.status).toBe(200)
  expect(await ok.json()).toEqual({ changed: true, revision: 3 })
  expect((await post(made.id, input)).status).toBe(409)

  // 第一版没记型号，型号保持现值；上架状态不动
  expect(await platform('SELECT name_zh, model_no, status FROM product WHERE id = $1', [made.id])).toEqual([
    { name_zh: '旧名称', model_no: 'M-2', status: 'ACTIVE' },
  ])
  const after = await platform<{ revision: number; snapshot: unknown; restored_from_revision: number | null }>(
    'SELECT revision, snapshot, restored_from_revision FROM product_revision WHERE product_id = $1 ORDER BY revision',
    [made.id],
  )
  expect(after.slice(0, 2).map(({ revision, snapshot }) => ({ revision, snapshot }))).toEqual(before)
  expect(after[2]).toMatchObject({ revision: 3, restored_from_revision: 1 })
  expect(await platform(`SELECT actor_id, metadata FROM audit_log WHERE action = 'product.restore' AND target_id = $1`, [made.id])).toEqual([
    { actor_id: owner.userId, metadata: { fromRevision: 1, revision: 3 } },
  ])
  const reread = await loadContentSkus(db, owner)
  expect(reread.skus[0]?.nameZh).toBe('旧名称')
  expect(reread.histories[made.id]?.latest).toBe(3)
  expect((await loadContentSkus(db, stranger)).histories).toEqual({})
})

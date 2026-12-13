// A2-05 / B4-10：同一账号切换当前租户后，商品关联读写以该租户的当前成员权限为准。
// 只替代会话来源与连接工厂。合成内置会话不含角色，读写经真实处理器和 admin 数据库入口；不验收登录或切换界面。
import { randomUUID } from 'node:crypto'
import { createBuiltinAuthAdapter } from '@platform/adapters/auth-storage-edge'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { PUT } from '../src/app/api/merchant/products/[productId]/relations/[relatedProductId]/[kind]/route'
import { GET } from '../src/app/api/merchant/products/[productId]/relations/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const userId = randomUUID()
const a = { tenantId: randomUUID(), source: randomUUID(), target: randomUUID() }
const b = { tenantId: randomUUID(), source: randomUUID(), target: randomUUID() }
const existing = randomUUID()
const stamp = '2026-01-03T04:05:06.789Z'
const origin = 'https://merchant.example.test'
const auth = createBuiltinAuthAdapter('local')
let fixture: TestDb

beforeAll(async () => {
  fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  getDb.mockResolvedValue(createEntryDb(fixture.appDriver, 'admin'))
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,'product-switch@example.test','Shared member')", [userId])
    for (const [scope, name, role] of [
      [a, 'tenant-a', 'EDITOR'],
      [b, 'tenant-b', 'VIEWER'],
    ] as const) {
      await tx.query(
        `INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
        VALUES($1,$2,$2,$2,'VN','lighting','1.0','ACTIVE')`,
        [scope.tenantId, name],
      )
      await tx.query("INSERT INTO membership(tenant_id,user_id,role,status) VALUES($1,$2,$3,'ACTIVE')", [scope.tenantId, userId, role])
      await tx.query(
        `INSERT INTO product(id,tenant_id,name_zh,slug) VALUES
        ($1,$3,'示例产品','source'), ($2,$3,'示例配件','target')`,
        [scope.source, scope.target, scope.tenantId],
      )
    }
    await tx.query(
      `INSERT INTO product_relation(id,tenant_id,product_id,related_product_id,kind,sort_order,created_at)
      VALUES($1,$2,$3,$4,'ACCESSORY',7,$5)`,
      [existing, b.tenantId, b.source, b.target, stamp],
    )
  })
}, 120000)
afterAll(async () => {
  await fixture?.close()
})

const url = (productId: string) => origin + '/api/merchant/products/' + productId + '/relations'
function read(productId: string) {
  return GET(new Request(url(productId)), { params: Promise.resolve({ productId }) })
}
function write(scope: typeof a, kind = 'ACCESSORY') {
  const { source: productId, target: relatedProductId } = scope
  return PUT(new Request(url(productId) + '/' + relatedProductId + '/' + kind, { method: 'PUT', headers: { origin } }), {
    params: Promise.resolve({ productId, relatedProductId, kind }),
  })
}
async function response(pending: Promise<Response>, status: number) {
  const result = await pending
  expect(result.status).toBe(status)
  expect(result.headers.get('cache-control')).toMatch(/private.*no-store/i)
  return result.json()
}
async function denied(scope: typeof a) {
  // 重放原写入和新增同向另一种关联，都必须先过写权限。
  for (const kind of ['ACCESSORY', 'ALTERNATIVE']) {
    expect(await response(write(scope, kind), 403)).toStrictEqual({ error: 'forbidden' })
  }
}
function snapshot() {
  return fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (
      await tx.query(
        `SELECT id,tenant_id,product_id,related_product_id,kind,sort_order,created_at,xmin::text AS row_version
      FROM product_relation WHERE tenant_id IN ($1,$2) ORDER BY id`,
        [a.tenantId, b.tenantId],
      )
    ).rows
  })
}
it('A 编辑可写，切到 B 只读，回 A 降级后旧会话的幂等重放及新写均被拒绝，两租户原记录不动', async () => {
  const sessionA = await auth.createSession({ tenantId: a.tenantId, userId, ttlSec: 3600 })
  const sessionB = await auth.createSession({ tenantId: b.tenantId, userId, ttlSec: 3600 })
  let selected = sessionA
  currentSession.mockImplementation(() => auth.verifySession(selected.tokenHash))
  expect(await response(read(a.source), 200)).toStrictEqual({ items: [], nextCursor: null })
  const { item } = await response(write(a), 200)
  expect(item).toStrictEqual({ id: expect.any(String), relatedProductId: a.target, kind: 'ACCESSORY', sortOrder: 0, createdAt: expect.any(String) })
  const listingA = { items: [item], nextCursor: null }
  expect(await response(read(a.source), 200)).toStrictEqual(listingA)
  const saved = await snapshot()
  expect(saved).toHaveLength(2)
  expect(saved).toContainEqual(expect.objectContaining({ id: item.id, tenant_id: a.tenantId, product_id: a.source, related_product_id: a.target }))
  expect(await response(read(b.source), 404)).toStrictEqual({ error: 'not_found' })
  expect(await response(write(b), 404)).toStrictEqual({ error: 'not_found' })

  selected = sessionB
  const listingB = { items: [{ id: existing, relatedProductId: b.target, kind: 'ACCESSORY', sortOrder: 7, createdAt: stamp }], nextCursor: null }
  expect(await response(read(b.source), 200)).toStrictEqual(listingB)
  expect(await response(read(a.source), 404)).toStrictEqual({ error: 'not_found' })
  await denied(b)
  expect(await snapshot()).toStrictEqual(saved)

  selected = sessionA
  expect(await response(write(a), 200)).toStrictEqual({ item })
  expect(await snapshot()).toStrictEqual(saved)
  // 不重新签发会话；只改变 A 的数据库成员角色，确保下一次请求据此重新判权。
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const changed = await tx.query("UPDATE membership SET role='VIEWER' WHERE tenant_id=$1 AND user_id=$2 AND role='EDITOR' RETURNING role", [
      a.tenantId,
      userId,
    ])
    expect(changed.rows).toStrictEqual([{ role: 'VIEWER' }])
  })
  await denied(a)
  expect(await response(read(a.source), 200)).toStrictEqual(listingA)
  selected = sessionB
  expect(await response(read(b.source), 200)).toStrictEqual(listingB)
  expect(await snapshot()).toStrictEqual(saved)
}, 30000)

// B4-02：使用临时全迁移库、内置合成会话和实际商户关联入口，从 relatedProductId 读取该租户商品。
// 状态仅取商户主数据，不判断上架资格、买家可见性，不读取图片或生成文案。
import { randomUUID } from 'node:crypto'
import { createBuiltinAuthAdapter } from '@platform/adapters/auth-storage-edge'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import * as repository from '@platform/db-repositories/merchant-product-detail'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { GET as relations } from '../src/app/api/merchant/products/[productId]/relations/route'
import { currentSession } from '../src/server/session'

const { cookie, getDb } = vi.hoisted(() => ({ cookie: vi.fn(), getDb: vi.fn() }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: cookie }) }))
vi.mock('@/server/db', () => ({ getDb }))
const auth = createBuiltinAuthAdapter('local')
vi.mock('@/server/auth', () => ({
  SESSION_COOKIE: 'admin_session',
  readSession: (value?: string) => (value ? auth.verifySession(value) : null),
}))

const active = randomUUID(),
  onboarding = randomUUID(),
  paused = randomUUID(),
  closed = randomUUID()
const owner = randomUUID(),
  admin = randomUUID(),
  editor = randomUUID(),
  sales = randomUUID(),
  viewer = randomUUID(),
  finance = randomUUID(),
  suspended = randomUUID()
const network = vi.fn(() => {
  throw Error('Unexpected external call')
})
let fixture: TestDb
let db: Db

const lamp = { id: randomUUID(), categoryId: randomUUID(), sku: '0007-LT', modelNo: '01-A', nameZh: '样例台灯', slug: 'desk-lamp', status: 'ACTIVE' as const }
const draft = { id: randomUUID(), categoryId: null, sku: null, modelNo: null, nameZh: '样例灯罩', slug: 'sample-shade', status: 'DRAFT' }
const old = { ...draft, id: randomUUID(), sku: 'OLD-04', nameZh: '停产灯罩', slug: 'old-shade', status: 'DISCONTINUED' }
const other = { ...lamp, id: randomUUID(), categoryId: randomUUID(), modelNo: '01-B', nameZh: '乙方台灯', status: 'DRAFT' }
const pausedProduct = { ...draft, id: randomUUID() },
  closedProduct = { ...draft, id: randomUUID() }
const relation = { id: randomUUID(), relatedProductId: lamp.id, kind: 'ACCESSORY', sortOrder: 11, createdAt: '2026-04-02T08:06:03.210Z' }
beforeAll(async () => {
  fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  db = createEntryDb(fixture.appDriver, 'admin')
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const user of [owner, admin, editor, sales, viewer, finance, suspended]) {
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,'Sample member')", [user, user + '@example.test'])
    }
    for (const [id, status] of [
      [active, 'ACTIVE'],
      [onboarding, 'ONBOARDING'],
      [paused, 'SUSPENDED'],
      [closed, 'CLOSED'],
    ] as const) {
      await tx.query(
        "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,$2,'Fixture','样例','VN','lighting','1.0',$3)",
        [id, 'detail-' + id.slice(0, 12), status],
      )
      await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES ($1,$2,'OWNER')", [id, owner])
    }
    for (const [user, role] of [
      [admin, 'ADMIN'],
      [editor, 'EDITOR'],
      [sales, 'SALES'],
      [viewer, 'VIEWER'],
      [finance, 'FINANCE'],
      [suspended, 'EDITOR'],
    ] as const) {
      await tx.query("INSERT INTO membership(tenant_id,user_id,role,status,suspended_at) VALUES ($1,$2,$3,$4,CASE WHEN $4='SUSPENDED' THEN now() END)", [
        active,
        user,
        role,
        user === suspended ? 'SUSPENDED' : 'ACTIVE',
      ])
    }

    for (const [tenant, row] of [
      [active, lamp],
      [onboarding, other],
    ] as const)
      await tx.query("INSERT INTO product_category(id,tenant_id,name_zh,slug) VALUES ($1,$2,'分类','sample')", [row.categoryId, tenant])
    for (const [tenant, row] of [
      [active, lamp],
      [active, draft],
      [active, old],
      [onboarding, other],
      [paused, pausedProduct],
      [closed, closedProduct],
    ] as const) {
      await tx.query(
        `INSERT INTO product(id,tenant_id,category_id,sku,model_no,name_zh,slug,status,sort_order)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,13)`,
        [row.id, tenant, row.categoryId, row.sku, row.modelNo, row.nameZh, row.slug, row.status],
      )
    }
    await tx.query(
      `INSERT INTO product_relation(id,tenant_id,product_id,related_product_id,kind,sort_order,created_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [relation.id, active, draft.id, lamp.id, relation.kind, relation.sortOrder, relation.createdAt],
    )
  })
  expect(await repository.readMerchantProductDetail(db, { tenantId: active, userId: viewer }, lamp.id)).toStrictEqual(lamp)
}, 120000)
beforeEach(() => {
  cookie.mockReset()
  getDb.mockReset().mockResolvedValue(db)
  network.mockClear()
  vi.stubGlobal('fetch', network)
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  expect(network).not.toHaveBeenCalled()
})
afterAll(async () => {
  await fixture?.close()
})

async function login(tenantId: string, userId: string = owner) {
  const local = await auth.createSession({ tenantId, userId, ttlSec: 3600 })
  cookie.mockImplementation((name: string) => (name === 'admin_session' ? { value: local.tokenHash } : undefined))
  expect(await currentSession()).toStrictEqual({ tenantId, userId })
}

const endpoint = 'https://merchant.example.test/api/merchant/products/'
async function read(productId: string, query = '') {
  const route = '../src/app/api/merchant/products/[productId]/route'
  const handler = await import(route)
  expect(handler.GET).toBeTypeOf('function')
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) expect(handler[method]).toBeUndefined()
  const url = endpoint + encodeURIComponent(productId) + query
  return handler.GET(new Request(url), { params: Promise.resolve({ productId }) }) as Promise<Response>
}
async function snapshot() {
  return fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (
      await tx.query(`SELECT
      ARRAY(SELECT concat(id,':',xmin::text) FROM product_relation ORDER BY id) AS links,
      ARRAY(SELECT concat(id,':',xmin::text) FROM product ORDER BY id) AS products,
      ARRAY(SELECT concat(id,':',xmin::text) FROM product_category ORDER BY id) AS categories,
      ARRAY(SELECT concat(id,':',xmin::text) FROM audit_log ORDER BY id) AS audits,
      (SELECT count(*)::int FROM workflow_run) AS jobs`)
    ).rows
  })
}

async function check(pending: Promise<Response>, status: number, want: unknown) {
  const res = await pending
  expect(res.status).toBe(status)
  expect(res.headers.get('cache-control')).toMatch(/\bprivate\b/i)
  expect(res.headers.get('cache-control')).toMatch(/\bno-store\b/i)
  const body = await res.json()
  expect(body).toStrictEqual(want)
  return body
}

it('同一 VIEWER 会话由商品关联解析 relatedProductId，只读目标商品且不修改商品、分类、关联或审计', async () => {
  await login(active, viewer)
  const before = await snapshot()
  const page = await check(relations(new Request(endpoint + draft.id + '/relations'), { params: Promise.resolve({ productId: draft.id }) }), 200, {
    items: [relation],
    nextCursor: null,
  })
  const detail = vi.spyOn(repository, 'readMerchantProductDetail')
  const scope = vi.spyOn(db, 'asTenant')
  const target = page.items[0].relatedProductId
  await check(read(target), 200, lamp)
  expect(detail).toHaveBeenCalledWith(db, { tenantId: active, userId: viewer }, target)
  expect(scope).toHaveBeenCalledTimes(1)
  expect(scope.mock.calls[0]?.[0]).toMatchObject({ tenantId: active, userId: viewer, actor: 'MEMBER', readOnly: true })
  await check(read(relation.id), 404, { error: 'not_found' })
  expect(await snapshot()).toStrictEqual(before)
})
it.each([
  ['OWNER', owner],
  ['ADMIN', admin],
  ['EDITOR', editor],
  ['SALES', sales],
] as const)('%s：只返回七字段，保留空值和三种商品内部状态', async (_, user) => {
  await login(active, user)
  const before = await snapshot()
  await check(read(lamp.id.toUpperCase()), 200, lamp)
  await check(read(draft.id), 200, draft)
  await check(read(old.id), 200, old)
  expect(await snapshot()).toStrictEqual(before)
})
it('同一账号切换租户后只见当前企业；同 SKU 和 slug 也不能回退匹配，异租与不存在同为 404', async () => {
  await login(active)
  await check(read(lamp.id), 200, lamp)
  await check(read(other.id), 404, { error: 'not_found' })
  await check(read(randomUUID()), 404, { error: 'not_found' })
  await login(onboarding)
  await check(read(other.id), 200, other)
  await check(read(lamp.id), 404, { error: 'not_found' })
  await check(read(randomUUID()), 404, { error: 'not_found' })
  await login(active)
  await check(read(other.id), 404, { error: 'not_found' })
})
it.each([
  ['FINANCE', active, finance, lamp],
  ['停用成员', active, suspended, draft],
  ['非成员', onboarding, viewer, other],
  ['暂停企业', paused, owner, pausedProduct],
  ['关闭企业', closed, owner, closedProduct],
] as const)('%s：先核权，有无该商品均为同一拒绝', async (_, tenant, user, row) => {
  await login(tenant, user)
  await check(read(row.id), 403, { error: 'forbidden' })
  await check(read(randomUUID()), 403, { error: 'forbidden' })
})
it('未登录优先且不连库', async () => {
  await check(read(lamp.id), 401, { error: 'unauthenticated' })
  await check(read('bad', '?locale=en'), 401, { error: 'unauthenticated' })
  expect(getDb).not.toHaveBeenCalled()
})
it('路径只接受完整带连字符 UUID，不收 SKU、slug、查询或身份参数，非法不连库', async () => {
  await login(active)
  for (const id of [lamp.sku, lamp.slug, lamp.id.replaceAll('-', ''), lamp.id + ' ']) await check(read(id), 400, { error: 'invalid_input' })
  for (const q of ['?tenantId=' + onboarding, '?productId=' + other.id, '?locale=en', '?status=ACTIVE', '?after=', '?expand=assets']) {
    await check(read(lamp.id, q), 400, { error: 'invalid_input' })
  }
  expect(getDb).not.toHaveBeenCalled()
})
it('即使仓储后来扩展内部数据，HTTP 仍只返回现有七项', async () => {
  await login(active)
  const expanded = { ...lamp, tenantId: active, sortOrder: 13, privateNote: 'fixture-only' }
  vi.spyOn(repository, 'readMerchantProductDetail').mockImplementationOnce(async () => expanded)
  await check(read(lamp.id), 200, lamp)
})
it('连接或查询异常只报安全错误，不泄漏内部信息或误作不存在', async () => {
  await login(active)
  getDb.mockRejectedValueOnce(new Error('fixture-private'))
  await check(read(lamp.id), 503, { error: 'external_unavailable' })
  vi.spyOn(repository, 'readMerchantProductDetail').mockRejectedValueOnce(new Error('fixture-only'))
  await check(read(lamp.id), 503, { error: 'external_unavailable' })
})

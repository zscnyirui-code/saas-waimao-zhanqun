// B4-06：商户登录后按商品分页读取已有素材关联。confirmed 仅为关联确认，并非公开许可。
// 使用合成会话、全迁移隔离库和受限 admin 入口。仅登记测试元数据，不读取或上传真实对象。
import { randomUUID } from 'node:crypto'
import { createBuiltinAuthAdapter } from '@platform/adapters/auth-storage-edge'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import * as repository from '@platform/db-repositories/merchant-product-asset-links'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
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

const product = randomUUID(),
  secondary = randomUUID(),
  emptyProduct = randomUUID(),
  other = randomUUID(),
  variant = randomUUID()
const asset = (n: number) => 'b406ad00-0000-4000-8000-' + String(n).padStart(12, '0')
const blank = { items: [], nextCursor: null }
const roles: Record<number, string> = { 52: 'MAIN', 2: 'VIDEO', 3: 'DATASHEET', 4: 'MANUAL', 5: 'PHOTOMETRIC', 6: 'CERTIFICATE' }
const ordered = [52, ...Array.from({ length: 50 }, (_, i) => i + 2), 1].map((n) => ({
  assetId: asset(n),
  variantId: n === 7 ? variant : null,
  role: roles[n] ?? 'GALLERY',
  sortOrder: n === 52 ? -2147483648 : n === 1 ? 2147483647 : 12,
  confirmed: n === 52 || n === 51,
}))
const secondaryRows = [
  { assetId: asset(53), variantId: null, role: 'GALLERY', sortOrder: 4, confirmed: false },
  { assetId: asset(50), variantId: null, role: 'MAIN', sortOrder: 100, confirmed: false },
  { assetId: asset(54), variantId: null, role: 'GALLERY', sortOrder: 101, confirmed: false },
]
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
        [id, 'copy-' + id.slice(0, 12), status],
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

    for (const [tenant, id, slug] of [
      [active, product, 'one'],
      [active, secondary, 'two'],
      [active, emptyProduct, 'three'],
      [onboarding, other, 'one'],
    ] as const) {
      await tx.query("INSERT INTO product(tenant_id,id,name_zh,slug) VALUES ($1,$2,'合成商品',$3)", [tenant, id, slug])
    }
    await tx.query("INSERT INTO product_variant(id,tenant_id,product_id,model_no) VALUES ($1,$2,$3,'Sample-variant')", [variant, active, product])
    await tx.query(
      `INSERT INTO asset(id,tenant_id,kind,origin,storage_key,mime_type,size_bytes,sha256,rights_note)
      SELECT ('b406ad00-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,CASE WHEN n=56 THEN $2::uuid ELSE $1::uuid END,
        CASE WHEN n=2 THEN 'VIDEO' WHEN n BETWEEN 3 AND 5 THEN 'DOCUMENT' ELSE 'IMAGE' END,
        'UPLOADED','fixture-private-path/'||n,CASE WHEN n=2 THEN 'video/mp4' WHEN n BETWEEN 3 AND 5 THEN 'application/pdf' ELSE 'image/jpeg' END,
        n,lpad(to_hex(n),64,'0'),'not exposed'
      FROM generate_series(56,1,-1) n`,
      [active, onboarding],
    )
    for (const [id, rows] of [
      [product, ordered],
      [secondary, secondaryRows],
    ] as const) {
      // 反向插入；多条关联并列时必须由稳定游标决定分页。
      for (const row of [...rows].reverse())
        await tx.query(
          `INSERT INTO product_asset
        (tenant_id,product_id,asset_id,variant_id,role,sort_order,confirmed_by,confirmed_at,match_method,match_confidence)
        VALUES ($1,$2,$3,$4,$5,$6,$7,CASE WHEN $7::uuid IS NOT NULL THEN now() END,'FILENAME',0.87)`,
          [active, id, row.assetId, row.variantId, row.role, row.sortOrder, row.confirmed ? editor : null],
        )
    }
    await tx.query("INSERT INTO product_asset(tenant_id,product_id,asset_id,role,sort_order) VALUES ($1,$2,$3,'MAIN',7)", [onboarding, other, asset(56)])
  })
  expect(await repository.listMerchantProductAssetLinks(db, { tenantId: active, userId: viewer }, product)).toStrictEqual({
    items: ordered.slice(0, 50),
    nextCursor: asset(50),
  })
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

async function read(productId: string, query = '') {
  const route = '../src/app/api/merchant/products/[productId]/assets/route'
  const handler = await import(route)
  expect(handler.GET).toBeTypeOf('function')
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) expect(handler[method]).toBeUndefined()
  const url = 'https://merchant.example.test/api/merchant/products/' + encodeURIComponent(productId) + '/assets' + query
  return handler.GET(new Request(url), { params: Promise.resolve({ productId }) }) as Promise<Response>
}
async function snapshot() {
  return fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (
      await tx.query(`SELECT
      ARRAY(SELECT concat(product_id,':',asset_id,':',xmin::text) FROM product_asset ORDER BY product_id,asset_id) AS links,
      ARRAY(SELECT concat(id,':',xmin::text) FROM product ORDER BY id) AS products,
      ARRAY(SELECT concat(id,':',xmin::text) FROM asset ORDER BY id) AS assets,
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
it('按 sortOrder、assetId 跨 50 条同序分页；只返回五字段，原始角色、变体、确认及整数精度不变', async () => {
  await login(active, viewer)
  const before = await snapshot()
  const list = vi.spyOn(repository, 'listMerchantProductAssetLinks')
  const scope = vi.spyOn(db, 'asTenant')
  const page = await check(read(product), 200, { items: ordered.slice(0, 50), nextCursor: asset(50) })
  await check(read(product, '?after=' + page.nextCursor), 200, { items: ordered.slice(50), nextCursor: null })
  // 刚好余 50 条不能凭条数捏造下一页；最小 UUID 在本例排序最后。
  await check(read(product, '?after=' + asset(2)), 200, { items: ordered.slice(2), nextCursor: null })
  await check(read(product, '?after=' + asset(1)), 200, blank)
  expect(list).toHaveBeenCalledTimes(4)
  expect(scope).toHaveBeenCalledTimes(4)
  for (const [ctx] of scope.mock.calls) expect(ctx).toMatchObject({ tenantId: active, userId: viewer, actor: 'MEMBER', readOnly: true })
  expect(await snapshot()).toStrictEqual(before)
})
it.each([
  ['OWNER', owner],
  ['ADMIN', admin],
  ['EDITOR', editor],
  ['SALES', sales],
] as const)('%s 读共享素材时只锚定当前商品的排序值', async (_, user) => {
  await login(active, user)
  await check(read(secondary), 200, { items: secondaryRows, nextCursor: null })
  await check(read(secondary.toUpperCase(), '?after=' + asset(50).toUpperCase()), 200, { items: secondaryRows.slice(2), nextCursor: null })
  await check(read(product, '?after=' + asset(50)), 200, { items: ordered.slice(50), nextCursor: null })
})
it('同账号切换租户：空商品不等于不存在，异租和不存在同为 404 且优先于锚点错误', async () => {
  await login(active)
  await check(read(emptyProduct), 200, blank)
  for (const id of [other, randomUUID()]) {
    await check(read(id), 404, { error: 'not_found' })
    await check(read(id, '?after=' + asset(50)), 404, { error: 'not_found' })
  }
  await login(onboarding)
  await check(read(other), 200, { items: [{ assetId: asset(56), variantId: null, role: 'MAIN', sortOrder: 7, confirmed: false }], nextCursor: null })
  await check(read(product), 404, { error: 'not_found' })
  await login(active)
  await check(read(other), 404, { error: 'not_found' })
})
it('锚点必须是该商品已有的关联，异商品、未挂载、异租和不存在的素材均同一错误', async () => {
  await login(active, editor)
  for (const n of [53, 55, 56, 99]) await check(read(product, '?after=' + asset(n)), 400, { error: 'invalid_input' })
  await check(read(emptyProduct, '?after=' + asset(50)), 400, { error: 'invalid_input' })
})
it.each([
  ['FINANCE', active, finance],
  ['停用成员', active, suspended],
  ['未加入该企业', onboarding, viewer],
  ['暂停企业', paused, owner],
  ['关闭企业', closed, owner],
] as const)('%s：先核权，不能以空页、商品不存在或错误锚点替代 403', async (_, tenant, user) => {
  await login(tenant, user)
  await check(read(product), 403, { error: 'forbidden' })
  await check(read(randomUUID(), '?after=' + asset(99)), 403, { error: 'forbidden' })
})
it('未登录优先，不连库', async () => {
  await check(read(product), 401, { error: 'unauthenticated' })
  await check(read('invalid', '?limit=1'), 401, { error: 'unauthenticated' })
  expect(getDb).not.toHaveBeenCalled()
})
it('路径和游标只接受带连字符的完整 UUID；禁止重复、模糊搜索、身份参数及指定页长', async () => {
  await login(active, admin)
  const after = 'after=' + asset(50)
  for (const id of ['bad-id', product.replaceAll('-', ''), product + ' ']) await check(read(id), 400, { error: 'invalid_input' })
  for (const q of [
    'after=',
    'after=bad-id',
    'after=' + asset(50).replaceAll('-', ''),
    after + '&' + after,
    after + '&limit=50',
    'search=example',
    'tenantId=' + active,
    'role=OWNER',
    'admin=true',
    'userId=' + editor,
  ]) {
    await check(read(product, '?' + q), 400, { error: 'invalid_input' })
  }
  expect(getDb).not.toHaveBeenCalled()
})
it('连接异常只报通用错误，不回显私有对象信息', async () => {
  await login(active)
  getDb.mockRejectedValueOnce(new Error('fixture-private-path'))
  await check(read(product), 503, { error: 'external_unavailable' })
})

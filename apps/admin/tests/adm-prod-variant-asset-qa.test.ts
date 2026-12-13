// B4-03 / B4-06：两个已落地的 GET 分别翻页。预期来自固定的业务样例，不对两份响应做本地拼接。
// 真实会话解析、受限 admin 入口、完整迁移。仅合成素材元数据；确认仅指关联，不是公开授权。
import { createBuiltinAuthAdapter } from '@platform/adapters/auth-storage-edge'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { GET as assets } from '../src/app/api/merchant/products/[productId]/assets/route'
import { GET as variants } from '../src/app/api/merchant/products/[productId]/variants/route'
import { currentSession } from '../src/server/session'

const { cookie, getDb } = vi.hoisted(() => ({ cookie: vi.fn(), getDb: vi.fn() }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: cookie }) }))
vi.mock('@/server/db', () => ({ getDb }))
const auth = createBuiltinAuthAdapter('local')
vi.mock('@/server/auth', () => ({
  SESSION_COOKIE: 'admin_session',
  readSession: (value?: string) => (value ? auth.verifySession(value) : null),
}))
const network = vi.fn(() => {
  throw Error('Unexpected network call')
})
let fixture: TestDb
let db: Db
const key = (group: number, n: number) => 'b403060' + group + '-0000-4000-8000-' + String(n).padStart(12, '0')
const variant = (n: number) => key(3, n),
  asset = (n: number) => key(4, n)
const tenantA = key(1, 1),
  tenantB = key(1, 2),
  userId = key(1, 3)
const one = key(2, 1),
  two = key(2, 2),
  other = key(2, 3)
beforeAll(async () => {
  fixture = await createTestDb({ files: loadMigrations(), cache: false })
  db = createEntryDb(fixture.appDriver, 'admin')
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES
      ($1,'variant-asset-a','One','甲','VN','lighting','1.0','ACTIVE'),
      ($2,'variant-asset-b','Two','乙','VN','lighting','1.0','ONBOARDING')`,
      [tenantA, tenantB],
    )
    await tx.query("INSERT INTO user_account(id,email,display_name) VALUES($1,'sample-b40306@example.test','Member')", [userId])
    await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES($1,$3,'EDITOR'),($2,$3,'VIEWER')", [tenantA, tenantB, userId])
    await tx.query(
      `INSERT INTO product(tenant_id,id,name_zh,slug) VALUES
      ($1,$3,'原品','first'),($1,$4,'同型号','second'),($2,$5,'乙的产品','first')`,
      [tenantA, tenantB, one, two, other],
    )
    // 第一个商品的规格 2..51 同序逆插；首项 52，末项 1。第二个商品同型号但不同 SKU。
    await tx.query(
      `INSERT INTO product_variant(id,tenant_id,product_id,model_no,sku,option_values,sort_order)
      SELECT ('b4030603-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,$1,$2,
        'V-'||n,'S-'||n,jsonb_build_object('power_w',n),0 FROM generate_series(51,2,-1) n`,
      [tenantA, one],
    )
    await tx.query(
      `INSERT INTO product_variant(id,tenant_id,product_id,model_no,sku,option_values,sort_order) VALUES
      ($6,$1,$3,'Twin','A-11','{"color":"red"}',8),
      ($7,$1,$3,'Leading',NULL,'{}',-7),
      ($8,$1,$4,'Twin','A-22','{"color":"blue"}',3),
      ($9,$2,$5,'Twin','A-11','{"color":"green"}',6)`,
      [tenantA, tenantB, one, two, other, variant(1), variant(52), variant(61), variant(71)],
    )
    await tx.query(
      `INSERT INTO asset(id,tenant_id,kind,origin,storage_key,mime_type,size_bytes,sha256,rights_note)
      SELECT ('b4030604-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,CASE WHEN n=71 THEN $2::uuid ELSE $1::uuid END,
        'IMAGE','UPLOADED','synthetic-metadata/'||n,'image/jpeg',n,lpad(to_hex(n),64,'0'),'fixture only'
      FROM (SELECT generate_series(53,1,-1) AS n UNION ALL SELECT 71) sample`,
      [tenantA, tenantB],
    )
    // 素材 2..49 是商品级图集。53 指向末页规格，50 指向首页规格；52 在商品一下不指向任何规格。
    await tx.query(
      `INSERT INTO product_asset(tenant_id,product_id,asset_id,role,sort_order)
      SELECT $1,$2,('b4030604-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'GALLERY',0
      FROM generate_series(49,2,-1) n`,
      [tenantA, one],
    )
    for (const [product, media, variantNo, role, position, verified] of [
      [one, 1, 2, 'MAIN', 9, true],
      [one, 51, 50, 'GALLERY', 0, false],
      [one, 50, 52, 'GALLERY', 0, false],
      [one, 52, null, 'MAIN', -1, true],
      [one, 53, 1, 'MAIN', -2, true],
      [two, 53, 61, 'GALLERY', 4, false],
      [two, 52, 61, 'MAIN', 2, true],
      [two, 2, null, 'GALLERY', 0, false],
      [other, 71, 71, 'GALLERY', 1, false],
    ] as const)
      await tx.query(
        `INSERT INTO product_asset(tenant_id,product_id,asset_id,variant_id,role,sort_order,confirmed_by,confirmed_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,CASE WHEN $7::uuid IS NOT NULL THEN now() END)`,
        [
          product === other ? tenantB : tenantA,
          product,
          asset(media),
          variantNo === null ? null : variant(variantNo),
          role,
          position,
          verified ? userId : null,
        ],
      )
  })
}, 120000)
async function login(tenantId: string) {
  const local = await auth.createSession({ tenantId, userId, ttlSec: 3600 })
  cookie.mockImplementation((name: string) => (name === 'admin_session' ? { value: local.tokenHash } : undefined))
  expect(await currentSession()).toStrictEqual({ tenantId, userId })
}
beforeEach(async () => {
  network.mockClear()
  vi.stubGlobal('fetch', network)
  cookie.mockReset()
  getDb.mockReset().mockResolvedValue(db)
  await login(tenantA)
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  expect(network).not.toHaveBeenCalled()
})
afterAll(async () => {
  await fixture?.close()
})

async function read(resource: 'variants' | 'assets', productId: string, after: string | null = null, status = 200) {
  const url = new URL('https://merchant.example.test/api/merchant/products/' + productId + '/' + resource)
  if (after !== null) url.searchParams.set('after', after)
  const handler = resource === 'variants' ? variants : assets
  const response = await handler(new Request(url), { params: Promise.resolve({ productId }) })
  expect(response.status).toBe(status)
  expect(response.headers.get('cache-control')).toMatch(/\bprivate\b/i)
  expect(response.headers.get('cache-control')).toMatch(/\bno-store\b/i)
  return response.json()
}
// 两个期望序列完全独立，特别是同序跨页时的末项，不能拿另一路的游标或数组下标对齐。
const firstVariants = {
  items: [
    { id: variant(52), modelNo: 'Leading', sku: null, optionValues: {}, sortOrder: -7 },
    ...Array.from({ length: 49 }, (_, i) => ({
      id: variant(i + 2),
      modelNo: 'V-' + (i + 2),
      sku: 'S-' + (i + 2),
      optionValues: { power_w: i + 2 },
      sortOrder: 0,
    })),
  ],
  nextCursor: variant(50),
}
const tailVariants = {
  items: [
    { id: variant(51), modelNo: 'V-51', sku: 'S-51', optionValues: { power_w: 51 }, sortOrder: 0 },
    { id: variant(1), modelNo: 'Twin', sku: 'A-11', optionValues: { color: 'red' }, sortOrder: 8 },
  ],
  nextCursor: null,
}
const firstAssets = {
  items: [
    { assetId: asset(53), variantId: variant(1), role: 'MAIN', sortOrder: -2, confirmed: true },
    { assetId: asset(52), variantId: null, role: 'MAIN', sortOrder: -1, confirmed: true },
    ...Array.from({ length: 48 }, (_, i) => ({ assetId: asset(i + 2), variantId: null, role: 'GALLERY', sortOrder: 0, confirmed: false })),
  ],
  nextCursor: asset(49),
}
it('交错翻页：首批主图属于末页 Twin，后批图集属于首项 Leading，商品级主图不归入任何规格', async () => {
  const scope = vi.spyOn(db, 'asTenant')
  const a = await read('assets', one)
  expect(a).toStrictEqual(firstAssets)
  const v = await read('variants', one)
  expect(v).toStrictEqual(firstVariants)
  expect(await read('variants', one, v.nextCursor)).toStrictEqual(tailVariants)
  expect(await read('assets', one, a.nextCursor)).toStrictEqual({
    items: [
      { assetId: asset(50), variantId: variant(52), role: 'GALLERY', sortOrder: 0, confirmed: false },
      { assetId: asset(51), variantId: variant(50), role: 'GALLERY', sortOrder: 0, confirmed: false },
      { assetId: asset(1), variantId: variant(2), role: 'MAIN', sortOrder: 9, confirmed: true },
    ],
    nextCursor: null,
  })
  expect(scope).toHaveBeenCalledTimes(4)
  for (const [ctx] of scope.mock.calls) expect(ctx).toMatchObject({ tenantId: tenantA, userId, actor: 'MEMBER', readOnly: true })
})
it('同租户商品复用同图与同型号，规格 ID、SKU、角色和确认状态仍由各商品独立决定', async () => {
  const start = await read('variants', one)
  expect(start).toStrictEqual(firstVariants)
  expect(await read('variants', one, start.nextCursor)).toStrictEqual(tailVariants)
  expect(await read('assets', one)).toStrictEqual(firstAssets)
  expect(await read('variants', two)).toStrictEqual({
    items: [{ id: variant(61), modelNo: 'Twin', sku: 'A-22', optionValues: { color: 'blue' }, sortOrder: 3 }],
    nextCursor: null,
  })
  expect(await read('assets', two)).toStrictEqual({
    items: [
      { assetId: asset(2), variantId: null, role: 'GALLERY', sortOrder: 0, confirmed: false },
      { assetId: asset(52), variantId: variant(61), role: 'MAIN', sortOrder: 2, confirmed: true },
      { assetId: asset(53), variantId: variant(61), role: 'GALLERY', sortOrder: 4, confirmed: false },
    ],
    nextCursor: null,
  })
  expect(await read('assets', one)).toStrictEqual(firstAssets)
})
it('各接口只接收本商品对应资源的游标，不能用另一资源的真实游标续读', async () => {
  const v = await read('variants', one)
  const a = await read('assets', one)
  expect(v).toStrictEqual(firstVariants)
  expect(a).toStrictEqual(firstAssets)
  const invalid = { error: 'invalid_input' }
  expect(await read('assets', one, v.nextCursor, 400)).toStrictEqual(invalid)
  expect(await read('variants', one, a.nextCursor, 400)).toStrictEqual(invalid)
  expect(await read('assets', two, a.nextCursor, 400)).toStrictEqual(invalid)
  expect(await read('variants', two, v.nextCursor, 400)).toStrictEqual(invalid)
})
it('同一合成成员切到另一租户，重复型号与 SKU 不把任何旧规格或图带到新商品', async () => {
  const absent = { error: 'not_found' }
  for (const kind of ['variants', 'assets'] as const) expect(await read(kind, other, null, 404)).toStrictEqual(absent)
  await login(tenantB)
  for (const kind of ['variants', 'assets'] as const) expect(await read(kind, one, null, 404)).toStrictEqual(absent)
  expect(await read('variants', other)).toStrictEqual({
    items: [{ id: variant(71), modelNo: 'Twin', sku: 'A-11', optionValues: { color: 'green' }, sortOrder: 6 }],
    nextCursor: null,
  })
  expect(await read('assets', other)).toStrictEqual({
    items: [{ assetId: asset(71), variantId: variant(71), role: 'GALLERY', sortOrder: 1, confirmed: false }],
    nextCursor: null,
  })
})

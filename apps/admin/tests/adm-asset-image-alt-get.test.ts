// B5-03：在全迁移临时库里用同一登录会话从已存商品关联取素材 ID，再读图片的指定语言替代文本。
// 本地合成元数据，不读图片对象，不生成、不改写文案，也不把关联、文字或缺项当作发布许可。
import { randomUUID } from 'node:crypto'
import { createBuiltinAuthAdapter } from '@platform/adapters/auth-storage-edge'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import * as repository from '@platform/db-repositories/merchant-image-alt'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { GET as links } from '../src/app/api/merchant/products/[productId]/assets/route'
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
  image = randomUUID(),
  partial = randomUUID(),
  empty = randomUUID(),
  video = randomUUID(),
  documentId = randomUUID()
const second = randomUUID(),
  suspendedImage = randomUUID(),
  closedImage = randomUUID()
const captions = { en: '  Woven shade — warm white  ', 'zh-CN': '带编织灯罩的台灯', 'zh-TW': '編織燈罩檯燈' }
const associations = [
  { assetId: image, role: 'GALLERY', sortOrder: 1, variantId: null, confirmed: false },
  { assetId: video, role: 'VIDEO', sortOrder: 2, variantId: null, confirmed: false },
  { assetId: documentId, role: 'DATASHEET', sortOrder: 3, variantId: null, confirmed: false },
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
        [id, 'alt-' + id.slice(0, 12), status],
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

    for (const [index, [tenant, id, kind, mime, alt]] of (
      [
        [active, image, 'IMAGE', 'image/png', { ...captions, vi: 'Đèn bàn' }],
        [active, partial, 'IMAGE', 'image/png', { en: 'English only' }],
        [active, empty, 'IMAGE', 'image/png', {}],
        [active, video, 'VIDEO', 'video/mp4', { en: 'Clip' }],
        [active, documentId, 'DOCUMENT', 'application/pdf', { en: 'Manual' }],
        [onboarding, second, 'IMAGE', 'image/png', { en: 'Other fixture' }],
        [paused, suspendedImage, 'IMAGE', 'image/png', { en: 'Paused' }],
        [closed, closedImage, 'IMAGE', 'image/png', { en: 'Closed' }],
      ] as const
    ).entries()) {
      await tx.query(
        `INSERT INTO asset(tenant_id,id,kind,origin,storage_key,mime_type,size_bytes,sha256,alt_text,rights_note)
      VALUES ($1,$2,$3,'UPLOADED',$4,$5,128,repeat($6,64),$7::jsonb,'fixture-only')`,
        [tenant, id, kind, 'fixture-private/' + index, mime, String(index + 1), JSON.stringify(alt)],
      )
    }
    await tx.query("INSERT INTO product(tenant_id,id,name_zh,slug) VALUES ($1,$2,'合成产品','sample')", [active, product])
    for (const row of associations)
      await tx.query('INSERT INTO product_asset(tenant_id,product_id,asset_id,role,sort_order) VALUES ($1,$2,$3,$4,$5)', [
        active,
        product,
        row.assetId,
        row.role,
        row.sortOrder,
      ])
  })
  expect(await repository.getMerchantImageAltText(db, { tenantId: active, userId: viewer }, image, 'en')).toBe(captions.en)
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

async function read(assetId: string, locale = 'en', query = '') {
  const route = '../src/app/api/merchant/assets/[assetId]/alt/[locale]/route'
  const handler = await import(route)
  expect(handler.GET).toBeTypeOf('function')
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) expect(handler[method]).toBeUndefined()
  const url = 'https://merchant.example.test/api/merchant/assets/' + encodeURIComponent(assetId) + '/alt/' + encodeURIComponent(locale) + query
  return handler.GET(new Request(url), { params: Promise.resolve({ assetId, locale }) }) as Promise<Response>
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

it('同一 VIEWER 先读取实际商品关联，再按三种开放语言取图片原文；视频与文档不返回描述', async () => {
  await login(active, viewer)
  const before = await snapshot()
  const page = await check(
    links(new Request('https://merchant.example.test/api/merchant/products/' + product + '/assets'), { params: Promise.resolve({ productId: product }) }),
    200,
    { items: associations, nextCursor: null },
  )
  const lookup = vi.spyOn(repository, 'getMerchantImageAltText')
  const scope = vi.spyOn(db, 'asTenant')
  const [photo, clip, sheet] = page.items
  for (const [locale, alt] of Object.entries(captions)) {
    await check(read(photo.assetId, locale), 200, { alt })
    expect(lookup).toHaveBeenCalledWith(db, { tenantId: active, userId: viewer }, photo.assetId, locale)
  }
  for (const item of [clip, sheet]) await check(read(item.assetId), 404, { error: 'not_found' })
  expect(scope).toHaveBeenCalledTimes(5)
  for (const [ctx] of scope.mock.calls) expect(ctx).toMatchObject({ tenantId: active, userId: viewer, actor: 'MEMBER', readOnly: true })
  expect(await snapshot()).toStrictEqual(before)
})
it.each([
  ['OWNER', owner],
  ['ADMIN', admin],
  ['EDITOR', editor],
  ['SALES', sales],
] as const)('%s：未关联图片按本租户读取，空映射和缺失语言为 null，不补写回退值', async (_, user) => {
  await login(active, user)
  const before = await snapshot()
  await check(read(partial.toUpperCase()), 200, { alt: 'English only' })
  for (const locale of ['zh-CN', 'zh-TW']) await check(read(partial, locale), 200, { alt: null })
  await check(read(empty), 200, { alt: null })
  expect(await snapshot()).toStrictEqual(before)
})
it('同一 OWNER 切换 ACTIVE / ONBOARDING 仅见当前企业；跨企业、非图片和缺失同为 404', async () => {
  await login(active)
  for (const id of [randomUUID(), second, video, documentId]) await check(read(id), 404, { error: 'not_found' })
  await login(onboarding)
  await check(read(second), 200, { alt: 'Other fixture' })
  await check(read(image), 404, { error: 'not_found' })
  await login(active)
  await check(read(second), 404, { error: 'not_found' })
  await check(read(image), 200, { alt: captions.en })
})
it.each([
  ['FINANCE', active, finance, image],
  ['停用成员', active, suspended, image],
  ['非成员', onboarding, viewer, second],
  ['暂停企业', paused, owner, suspendedImage],
  ['关闭企业', closed, owner, closedImage],
] as const)('%s：先核权，不以 null 或 404 暗示是否有图', async (_, tenant, user, id) => {
  await login(tenant, user)
  await check(read(id), 403, { error: 'forbidden' })
  await check(read(randomUUID()), 403, { error: 'forbidden' })
})
it('未登录优先且不连库', async () => {
  await check(read(image), 401, { error: 'unauthenticated' })
  await check(read('bad', 'de', '?locale=en'), 401, { error: 'unauthenticated' })
  expect(getDb).not.toHaveBeenCalled()
})
it('路径只收完整 UUID、精确开放语言，不接受查询参数；非法时不连库', async () => {
  await login(active)
  for (const locale of ['vi', 'de', 'zh', 'zh-cn', 'zh_TW', 'en-US', ' en ']) await check(read(image, locale), 400, { error: 'invalid_input' })
  for (const id of ['bad', image.replaceAll('-', ''), image + ' ']) await check(read(id), 400, { error: 'invalid_input' })
  for (const query of ['?tenantId=' + onboarding, '?assetId=' + second, '?locale=en', '?url=1', '?after=']) {
    await check(read(image, 'zh-CN', query), 400, { error: 'invalid_input' })
  }
  expect(getDb).not.toHaveBeenCalled()
})
it('连接或查询失败不暴露内部信息，不把未知伪装为无文案', async () => {
  await login(active)
  getDb.mockRejectedValueOnce(new Error('fixture-private'))
  await check(read(image), 503, { error: 'external_unavailable' })
  vi.spyOn(repository, 'getMerchantImageAltText').mockRejectedValueOnce(new Error('fixture-only'))
  await check(read(image), 503, { error: 'external_unavailable' })
})

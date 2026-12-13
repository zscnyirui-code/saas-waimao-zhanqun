// B4-07：草稿文案保存只走同源 PUT，预期值来自 #464 GET；#491 在受限 admin 连接中执行。
// 全迁移 PGlite、内置合成会话和合成文本；仅隔离 Cookie、会话存储和连接工厂，不接外部系统。
import { randomUUID } from 'node:crypto'
import { createBuiltinAuthAdapter } from '@platform/adapters/auth-storage-edge'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import * as writer from '@platform/db-repositories/merchant-product-copy-write'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { GET } from '../src/app/api/merchant/products/[productId]/copy/[locale]/route'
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
  suspended = randomUUID(),
  downgraded = randomUUID()
const network = vi.fn(() => {
  throw Error('Unexpected external call')
})
let fixture: TestDb
let db: Db

const product = randomUUID(),
  other = randomUUID(),
  existing = randomUUID(),
  listed = randomUUID(),
  retired = randomUUID(),
  wide = randomUUID()
const origin = 'https://merchant.example.test'
const original = { locale: 'en', title: 'Sample', description: null, sellingPoints: ['A', 'B'], applications: [] }
const draft = { locale: 'zh-CN', title: '  样品 💡  ', description: null, sellingPoints: ['柔和', '均匀', '柔和'], applications: ['展厅', ' 展厅 ', ''] }
const edited = { ...draft, description: '', sellingPoints: ['均匀', '柔和', '柔和'], applications: [' 展厅 ', '展厅', ''] }
const first = { expected: null, next: draft }
const json = 'application/json; charset=utf-8'
beforeAll(async () => {
  fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  db = createEntryDb(fixture.appDriver, 'admin')
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const user of [owner, admin, editor, sales, viewer, finance, suspended, downgraded]) {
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
      [downgraded, 'EDITOR'],
    ] as const) {
      await tx.query("INSERT INTO membership(tenant_id,user_id,role,status,suspended_at) VALUES ($1,$2,$3,$4,CASE WHEN $4='SUSPENDED' THEN now() END)", [
        active,
        user,
        role,
        user === suspended ? 'SUSPENDED' : 'ACTIVE',
      ])
    }

    for (const [tenant, id, status] of [
      [active, product, 'DRAFT'],
      [active, existing, 'DRAFT'],
      [active, wide, 'DRAFT'],
      [active, listed, 'ACTIVE'],
      [active, retired, 'DISCONTINUED'],
      [onboarding, other, 'DRAFT'],
    ] as const) {
      await tx.query("INSERT INTO product(tenant_id,id,name_zh,slug,status) VALUES ($1,$2,'合成商品',$3,$4)", [tenant, id, 'copy-' + id.slice(0, 12), status])
    }
    for (const id of [product, existing, listed, retired]) {
      await tx.query(
        "INSERT INTO product_copy(tenant_id,product_id,locale,title,selling_points,applications,author_type) VALUES ($1,$2,'en','Sample',ARRAY['A','B'],'{}','SYSTEM')",
        [active, id],
      )
    }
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

function path(productId: string, locale: string) {
  return origin + '/api/merchant/products/' + encodeURIComponent(productId) + '/copy/' + encodeURIComponent(locale)
}
async function check(pending: Promise<Response>, status: number, expected: unknown) {
  const response = await pending
  expect(response.status).toBe(status)
  expect(response.headers.get('cache-control')).toMatch(/\bprivate\b/i)
  expect(response.headers.get('cache-control')).toMatch(/\bno-store\b/i)
  const body = await response.json()
  expect(body).toStrictEqual(expected)
  return body
}
async function read(productId: string, locale: string, copy: unknown) {
  const result = await check(GET(new Request(path(productId, locale)), { params: Promise.resolve({ productId, locale }) }), 200, { copy })
  return result.copy
}
type Target = { productId?: string; locale?: string; query?: string; site?: string | null; mime?: string | null }
async function send(raw: BodyInit | null, { productId = product, locale = draft.locale, query = '', site = origin, mime = json }: Target = {}) {
  const route = '../src/app/api/merchant/products/[productId]/copy/[locale]/route'
  const { PUT } = await import(route)
  expect(PUT, '缺少草稿商品文案 PUT').toBeTypeOf('function')
  const headers = new Headers()
  if (site !== null) headers.set('origin', site)
  if (mime !== null) headers.set('content-type', mime)
  const request = new Request(path(productId, locale) + query, { method: 'PUT', headers, body: raw })
  return PUT(request, { params: Promise.resolve({ productId, locale }) }) as Promise<Response>
}
const put = (body: unknown, target?: Target) => send(JSON.stringify(body), target)
const invalid = { error: 'invalid_input' }
const forbidden = { error: 'forbidden' }
const conflict = { error: 'conflict' }

async function snapshot() {
  return fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const copies = (
      await tx.query<{ id: string; product_id: string; locale: string }>(
        'SELECT id,tenant_id,product_id,locale,author_type,edited_by,xmin::text AS version FROM product_copy ORDER BY id',
      )
    ).rows
    const audits = (
      await tx.query<{ target_id: string }>('SELECT tenant_id,actor_type,actor_id,action,target_type,target_id,metadata FROM audit_log ORDER BY id')
    ).rows
    const side = (
      await tx.query(`SELECT ARRAY(SELECT concat(id,':',xmin::text) FROM product ORDER BY id) AS products,
       (SELECT count(*)::int FROM workflow_run) AS jobs,(SELECT count(*)::int FROM site_release) AS releases`)
    ).rows
    return { copies, audits, side }
  })
}

it('GET 空基线→EDITOR 首建→ADMIN 重放、按已读内容更新→旧基线冲突；仅目标文案和两条最小审计改变', async () => {
  await login(active, editor)
  const before = await snapshot()
  const save = vi.spyOn(writer, 'saveMerchantDraftProductCopy')
  const expected = await read(product, draft.locale, null)
  await check(put({ expected, next: draft }), 200, { changed: true })
  expect(save).toHaveBeenCalledWith(db, { tenantId: active, userId: editor }, product, null, draft)
  const stored = await read(product, draft.locale, draft)
  await read(product, original.locale, original)
  await read(product, 'zh-TW', null)
  const created = await snapshot()
  const row = created.copies.find((c) => c.product_id === product && c.locale === draft.locale)
  expect(row).toMatchObject({ tenant_id: active, author_type: 'USER', edited_by: editor })
  const audit = (actor: string) => ({
    tenant_id: active,
    actor_type: 'USER',
    actor_id: actor,
    action: 'product_copy.save',
    target_type: 'PRODUCT_COPY',
    target_id: row?.id,
    metadata: { locale: draft.locale },
  })
  expect(created.audits.filter((a) => a.target_id === row?.id)).toStrictEqual([audit(editor)])
  await login(active, admin)
  await check(put(first), 200, { changed: false })
  await check(put({ expected: null, next: edited }), 409, conflict)
  await check(put({ expected: { ...stored, applications: [...stored.applications].reverse() }, next: edited }), 409, conflict)
  expect(await snapshot()).toStrictEqual(created)
  await check(put({ expected: stored, next: edited }), 200, { changed: true })
  await read(product, edited.locale, edited)
  const updated = await snapshot()
  expect(updated.copies.find((c) => c.id === row?.id)).toMatchObject({ author_type: 'USER', edited_by: admin })
  expect(updated.copies.filter((c) => c.id !== row?.id)).toStrictEqual(before.copies)
  const entries = updated.audits.filter((a) => a.target_id === row?.id)
  expect(entries).toHaveLength(2)
  expect(entries).toContainEqual(audit(editor))
  expect(entries).toContainEqual(audit(admin))
  expect(updated.audits).toHaveLength(before.audits.length + 2)
  expect(updated.side).toStrictEqual(before.side)
  await check(put({ expected: stored, next: edited }), 200, { changed: false })
  await check(put({ expected: stored, next: { ...edited, title: 'Stale' } }), 409, conflict)
  expect(await snapshot()).toStrictEqual(updated)
})
it('同一 OWNER 切到 ONBOARDING 后只能保存该租户的精确语言，异租与不存在相同 404', async () => {
  const next = { ...draft, locale: 'zh-TW', title: '燈具' }
  const body = { expected: null, next }
  await login(active)
  const before = await snapshot()
  for (const productId of [other, randomUUID()]) await check(put(body, { productId, locale: next.locale }), 404, { error: 'not_found' })
  expect(await snapshot()).toStrictEqual(before)
  await login(onboarding)
  await check(put(body, { productId: other, locale: next.locale }), 200, { changed: true })
  await read(other, next.locale, next)
  await read(other, 'zh-CN', null)
  await login(active)
  await check(put(body, { productId: other, locale: next.locale }), 404, { error: 'not_found' })
  await read(product, next.locale, null)
})
it.each([
  ['VIEWER', active, viewer],
  ['SALES', active, sales],
  ['FINANCE', active, finance],
  ['停用成员', active, suspended],
  ['无该租户成员关系', onboarding, editor],
  ['暂停租户', paused, owner],
  ['关闭租户', closed, owner],
] as const)('%s：无权时即使重放相同内容也不返回成功，不泄露商品是否存在', async (_, tenant, user) => {
  const before = await snapshot()
  await login(tenant, user)
  for (const productId of [existing, randomUUID()]) await check(put({ expected: original, next: original }, { productId, locale: 'en' }), 403, forbidden)
  expect(await snapshot()).toStrictEqual(before)
})
it('已上架和已停售均为 invalid_state，草稿内容不符才是 conflict', async () => {
  await login(active, editor)
  const before = await snapshot()
  for (const productId of [listed, retired]) {
    await check(put({ expected: original, next: original }, { productId, locale: 'en' }), 409, { error: 'invalid_state' })
  }
  await check(put({ expected: null, next: { ...original, title: 'Another' } }, { productId: existing, locale: 'en' }), 409, conflict)
  expect(await snapshot()).toStrictEqual(before)
})
it('未登录优先；来源必须与请求同源，不接受查询覆盖、非法路径、别名或非 JSON', async () => {
  await check(put(first, { site: null }), 401, { error: 'unauthenticated' })
  await login(active)
  for (const site of [null, 'https://other.example.test']) await check(put(first, { site }), 403, forbidden)
  for (const target of [{ query: '?locale=zh-CN' }, { productId: 'not-an-id' }, { locale: 'zh-cn' }, { locale: 'vi' }])
    await check(put(first, target), 400, invalid)
  for (const mime of [null, 'text/plain']) await check(put(first, { mime }), 415, invalid)
  expect(getDb).not.toHaveBeenCalled()
})
it('两层均拒多余字段，路径语言必须匹配每份五字段快照；不猜测缺失的基线或列表', async () => {
  await login(active)
  const before = await snapshot()
  for (const body of [
    { next: draft },
    { expected: null, copy: draft },
    { expected: null, next: null },
    { ...first, tenantId: active },
    { expected: { ...draft, authorType: 'USER' }, next: edited },
    { expected: null, next: { ...draft, editedBy: owner } },
    { expected: original, next: draft },
    { expected: null, next: original },
    { expected: original, next: original },
    { expected: { ...draft, description: undefined }, next: edited },
    ...[
      { applications: undefined },
      { sellingPoints: [null] },
      { applications: ['ok', 1] },
      { title: '  ' },
      { description: 'bad\u0000text' },
      { title: 'bad\udc00' },
    ].map((fields) => ({ expected: null, next: { ...draft, ...fields } })),
  ])
    await check(put(body), 400, invalid)
  for (const raw of [null, '{', 'null']) await check(send(raw), 400, invalid)
  expect(await snapshot()).toStrictEqual(before)
})
it('以实际 UTF-8 字节为准：坏编码与多 1 字节均不保存，恰好 65536 字节可回读', async () => {
  await login(active, editor)
  const target = { productId: wide, locale: 'en' }
  const payload = (description: string) => JSON.stringify({ expected: null, next: { ...original, description } })
  const utf8 = new TextEncoder()
  const remaining = 65536 - utf8.encode(payload('')).length
  const exact = '灯'.repeat(Math.floor(remaining / 3)) + 'a'.repeat(remaining % 3)
  expect(utf8.encode(payload(exact))).toHaveLength(65536)
  expect(payload(exact + 'a').length).toBeLessThan(65536)
  const before = await snapshot()
  const malformed = utf8.encode(payload('~'))
  malformed[malformed.indexOf(126)] = 0xff
  await check(send(malformed, target), 400, invalid)
  await check(send(payload(exact + 'a'), target), 413, invalid)
  expect(await snapshot()).toStrictEqual(before)
  await check(send(payload(exact), target), 200, { changed: true })
  await read(wide, 'en', { ...original, description: exact })
})
it('数据库不可用时仅返回通用错误，不在响应中回显原因或草稿', async () => {
  await login(active)
  getDb.mockRejectedValueOnce(new Error('Private synthetic context'))
  await check(put(first), 503, { error: 'external_unavailable' })
})
it('先读取草稿、再由夹具降为 VIEWER；原会话仍可读但不可重放或保存', async () => {
  await login(active, downgraded)
  const target = { productId: existing, locale: 'en' }
  const expected = await read(existing, 'en', original)
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query("UPDATE membership SET role='VIEWER' WHERE tenant_id=$1 AND user_id=$2", [active, downgraded])
  })
  const before = await snapshot()
  for (const next of [original, { ...original, title: 'Changed' }]) await check(put({ expected, next }, target), 403, forbidden)
  await read(existing, 'en', original)
  expect(await snapshot()).toStrictEqual(before)
})

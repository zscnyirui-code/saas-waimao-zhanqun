// B4-07：商户读取指定产品的单种已存文案，不做语言协商、翻译或发布。沿用商户单项查询的可空包装。
// 隔离 Cookie、会话存储和连接工厂；内置合成会话经真实 currentSession、仓储和 admin 数据库入口。
import { randomUUID } from 'node:crypto'
import { createBuiltinAuthAdapter } from '@platform/adapters/auth-storage-edge'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import * as repository from '@platform/db-repositories/merchant-product-copy'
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
  englishOnly = randomUUID(),
  blank = randomUUID(),
  other = randomUUID(),
  malformed = randomUUID()
const english = { locale: 'en', title: 'Light fitting', description: null, sellingPoints: ['Warm', 'Even', 'Warm'], applications: ['Studio', 'Office'] }
const simplified = { locale: 'zh-CN', title: '灯具', description: '适合室内。', sellingPoints: ['柔和', '均匀'], applications: [] }
const traditional = { locale: 'zh-TW', title: '燈具', description: '室內照明。', sellingPoints: [], applications: ['展間', '客廳'] }
const alternate = { locale: 'en', title: 'Second tenant copy', description: 'Separate', sellingPoints: [], applications: [] }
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
      [active, product, 'fixture'],
      [active, englishOnly, 'only-en'],
      [active, blank, 'blank'],
      [active, malformed, 'legacy'],
      [onboarding, other, 'fixture'],
    ] as const) {
      await tx.query("INSERT INTO product(tenant_id,id,name_zh,slug) VALUES ($1,$2,'内部名称不可兜底',$3)", [tenant, id, slug])
    }
    await tx.query(
      `INSERT INTO product_copy(tenant_id,product_id,locale,title,description,selling_points,applications,author_type,edited_by) VALUES
      ($1,$2,'en','Light fitting',NULL,ARRAY['Warm','Even','Warm'],ARRAY['Studio','Office'],'USER',$3),
      ($1,$2,'zh-TW','燈具','室內照明。','{}',ARRAY['展間','客廳'],'SYSTEM',NULL),
      ($1,$2,'zh-CN','灯具','适合室内。',ARRAY['柔和','均匀'],'{}','SYSTEM',NULL),
      ($1,$2,'vi','Stored but unavailable',NULL,'{}','{}','SYSTEM',NULL),
      ($1,$4,'en','English only',NULL,'{}','{}','SYSTEM',NULL),
      ($5,$6,'en','Second tenant copy','Separate','{}','{}','SYSTEM',NULL)`,
      [active, product, editor, englishOnly, onboarding, other],
    )
    // 0330 的 text[] 可含 NULL 元素或是多维数组；只在隔离库构造，验证异常不会以正常文案返回。
    await tx.query(
      `INSERT INTO product_copy(tenant_id,product_id,locale,title,selling_points,applications,author_type) VALUES
      ($1,$2,'en','Private row',ARRAY['One',NULL],'{}','SYSTEM'),
      ($1,$2,'zh-CN','内部数据','{}',ARRAY[['场景']], 'SYSTEM')`,
      [active, malformed],
    )
  })
  // 先确认驱动和真实仓储可辨认精确文案及两类不合约的存量数组。
  const actor = { tenantId: active, userId: editor }
  expect(await repository.readMerchantProductCopy(db, actor, product, 'en')).toStrictEqual(english)
  for (const locale of ['en', 'zh-CN'])
    await expect(repository.readMerchantProductCopy(db, actor, malformed, locale)).rejects.toMatchObject({ code: 'internal' })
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

async function read(productId: string, locale: string, query = '') {
  const path = '../src/app/api/merchant/products/[productId]/copy/[locale]/route'
  const { GET } = await import(path)
  expect(GET, '缺少商品指定语言文案 GET 入口').toBeTypeOf('function')
  const url = 'https://merchant.example.test/api/merchant/products/' + encodeURIComponent(productId) + '/copy/' + encodeURIComponent(locale) + query
  const request = new Request(url, { headers: { 'accept-language': 'en-US,en;q=0.9,zh-CN;q=0.8' } })
  return GET(request, { params: Promise.resolve({ productId, locale }) }) as Promise<Response>
}
async function check(pending: Promise<Response>, status: number, expected: unknown) {
  const response = await pending
  expect(response.status).toBe(status)
  expect(response.headers.get('cache-control')).toMatch(/\bprivate\b/i)
  expect(response.headers.get('cache-control')).toMatch(/\bno-store\b/i)
  expect(await response.json()).toStrictEqual(expected)
}

async function snapshot() {
  return fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (
      await tx.query(`SELECT
      ARRAY(SELECT concat(id,':',xmin::text) FROM product ORDER BY id) AS products,
      ARRAY(SELECT concat(id,':',xmin::text) FROM product_copy ORDER BY id) AS copies,
      ARRAY(SELECT concat(id,':',xmin::text) FROM audit_log ORDER BY id) AS audits,
      (SELECT count(*)::int FROM workflow_run) AS jobs, (SELECT count(*)::int FROM site_release) AS releases`)
    ).rows
  })
}

it('逐语言返回且仅返回五字段，保留空描述、数组顺序与重复项；浏览器语言不参与选择', async () => {
  await login(active, editor)
  const before = await snapshot()
  const copyRead = vi.spyOn(repository, 'readMerchantProductCopy')
  const scope = vi.spyOn(db, 'asTenant')
  for (const copy of [traditional, english, simplified]) {
    await check(read(product, copy.locale), 200, { copy })
    expect(copyRead).toHaveBeenCalledWith(db, { tenantId: active, userId: editor }, product, copy.locale)
  }
  expect(scope).toHaveBeenCalled()
  for (const [ctx] of scope.mock.calls) expect(ctx).toMatchObject({ tenantId: active, userId: editor, actor: 'MEMBER', readOnly: true })
  expect(await snapshot()).toStrictEqual(before)
})
it.each([
  ['ADMIN', admin],
  ['SALES', sales],
  ['VIEWER', viewer],
] as const)('%s：有商品无指定文案返回 null，不回退、不生成、不补写', async (_, user) => {
  await login(active, user)
  const before = await snapshot()
  await check(read(product, 'en'), 200, { copy: english })
  await check(read(englishOnly, 'zh-TW'), 200, { copy: null })
  await check(read(englishOnly, 'zh-CN'), 200, { copy: null })
  await check(read(blank, 'en'), 200, { copy: null })
  expect(await snapshot()).toStrictEqual(before)
})
it('同账号切换租户后的结果按当前会话隔离；跨租户与不存在均相同 404', async () => {
  for (const [tenant, own, foreign, copy] of [
    [active, product, other, english],
    [onboarding, other, product, alternate],
    [active, product, other, english],
  ] as const) {
    await login(tenant)
    await check(read(own, 'en'), 200, { copy })
    await check(read(foreign, 'en'), 404, { error: 'not_found' })
    await check(read(randomUUID(), 'en'), 404, { error: 'not_found' })
  }
})
it.each([
  ['未获授权财务', active, finance],
  ['停用成员', active, suspended],
  ['非本租户成员', onboarding, viewer],
  ['暂停租户', paused, owner],
  ['关闭租户', closed, owner],
] as const)('%s：无权先于商品是否存在，不泄露文案', async (_, tenant, user) => {
  await login(tenant, user)
  await check(read(tenant === onboarding ? other : product, 'en'), 403, { error: 'forbidden' })
  await check(read(randomUUID(), 'zh-TW'), 403, { error: 'forbidden' })
})
it('未登录不连库', async () => {
  await check(read(product, 'en'), 401, { error: 'unauthenticated' })
  expect(getDb).not.toHaveBeenCalled()
})
it('仅接受精确的开放语言、标准 UUID 及无参数路径', async () => {
  await login(active)
  for (const locale of ['en-US', 'vi', 'zh', 'zh-cn', 'zh-tw', 'zh-CN ']) {
    await check(read(product, locale), 400, { error: 'invalid_input' })
  }
  for (const id of [product.replaceAll('-', ''), 'invalid', product + ' ']) {
    await check(read(id, 'en'), 400, { error: 'invalid_input' })
  }
  for (const query of ['?tenantId=' + onboarding, '?locale=zh-CN', '?unused=']) {
    await check(read(product, 'en', query), 400, { error: 'invalid_input' })
  }
  expect(getDb).not.toHaveBeenCalled()
})
it('异常数组、存储或身份服务故障不展示内部说明，不能假报缺文案', async () => {
  await login(active)
  const before = await snapshot()
  for (const locale of ['en', 'zh-CN']) await check(read(malformed, locale), 503, { error: 'external_unavailable' })
  cookie.mockImplementationOnce(() => {
    throw Error('internal session details')
  })
  await check(read(product, 'en'), 503, { error: 'external_unavailable' })
  getDb.mockRejectedValueOnce(Error('private connection details'))
  await check(read(product, 'en'), 503, { error: 'external_unavailable' })
  expect(await snapshot()).toStrictEqual(before)
})

// B5-09：商户素材逻辑字节数 GET，非物理存储、配额或费用。只在完整迁移隔离库造元数据，不分配文件。
// 隔离 Cookie、会话存储和连接工厂；内置合成会话经真实 currentSession、仓储和 admin 数据库入口。
import { randomUUID } from 'node:crypto'
import { createBuiltinAuthAdapter } from '@platform/adapters/auth-storage-edge'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import * as repository from '@platform/db-repositories/merchant-asset-storage-usage'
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

const endpoint = 'https://merchant.example.test/api/merchant/assets/storage-usage'
const active = randomUUID(),
  onboarding = randomUUID(),
  empty = randomUUID(),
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
const normal = { assetBytes: '202', renditionBytes: '31', totalBytes: '233' }
const large = { assetBytes: '9223372036854775811', renditionBytes: '9223372036854775813', totalBytes: '18446744073709551624' }
const zero = { assetBytes: '0', renditionBytes: '0', totalBytes: '0' }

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
      [empty, 'ACTIVE'],
      [paused, 'SUSPENDED'],
      [closed, 'CLOSED'],
    ] as const) {
      await tx.query(
        "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,$2,'Fixture','样例','VN','lighting','1.0',$3)",
        [id, 'usage-' + id.slice(0, 12), status],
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
    // 同摘要原图分别计数，多份派生不能重复计原图。第二租户两列分别超出 signed bigint。
    for (const [tenant, bytes, digest, variants] of [
      [
        active,
        '101',
        'a',
        [
          ['WEBP', '11'],
          ['AVIF', '13'],
        ],
      ],
      [active, '101', 'a', [['WEBP', '7']]],
      [onboarding, '9223372036854775807', 'b', [['WEBP', '9223372036854775807']]],
      [onboarding, '4', 'c', [['AVIF', '6']]],
    ] as const) {
      const id = randomUUID()
      await tx.query(
        "INSERT INTO asset(id,tenant_id,kind,origin,storage_key,mime_type,size_bytes,sha256) VALUES($1,$2,'IMAGE','UPLOADED',$3,'image/png',$4::bigint,repeat($5,64))",
        [id, tenant, 'fixture/' + id, bytes, digest],
      )
      for (const [format, size] of variants) {
        await tx.query(
          "INSERT INTO asset_rendition(tenant_id,asset_id,purpose,format,width,height,storage_key,mime_type,size_bytes) VALUES ($1,$2,'RESPONSIVE',$3,480,320,$4,$5,$6::bigint)",
          [tenant, id, format, 'fixture/' + id + '/' + format, 'image/' + format.toLowerCase(), size],
        )
      }
    }
  })
  // 先确认既有仓储能从夹具得到大数，避免把造数/驱动错误误报为路由缺失。
  expect(await repository.getMerchantAssetStorageUsage(db, { tenantId: onboarding, userId: owner })).toStrictEqual(large)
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
async function read(query = '') {
  const path = '../src/app/api/merchant/assets/storage-usage/route'
  const { GET } = await import(path)
  expect(GET, '缺少素材逻辑用量 GET 入口').toBeTypeOf('function')
  return GET(new Request(endpoint + query)) as Promise<Response>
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
      ARRAY(SELECT concat(id,':',xmin::text) FROM asset ORDER BY id) AS originals,
      ARRAY(SELECT concat(id,':',xmin::text) FROM asset_rendition ORDER BY id) AS variants,
      ARRAY(SELECT concat(id,':',xmin::text) FROM audit_log ORDER BY id) AS audits,
      (SELECT count(*)::int FROM usage_charge) AS charges,(SELECT count(*)::int FROM wallet_ledger) AS ledger`)
    ).rows
  })
}

it('同账号切换已授权租户；超 bigint、空租户和重复读取始终按当前会话保留三项精确字符串', async () => {
  const before = await snapshot()
  const usage = vi.spyOn(repository, 'getMerchantAssetStorageUsage')
  const scope = vi.spyOn(db, 'asTenant')
  for (const [id, expected] of [
    [active, normal],
    [onboarding, large],
    [empty, zero],
    [active, normal],
  ] as const) {
    await login(id)
    scope.mockClear()
    usage.mockClear()
    await check(read(), 200, expected)
    expect(usage).toHaveBeenCalledWith(db, { tenantId: id, userId: owner })
    expect(scope).toHaveBeenCalled()
    for (const [ctx] of scope.mock.calls) expect(ctx).toMatchObject({ tenantId: id, userId: owner, actor: 'MEMBER', readOnly: true })
  }
  expect(await snapshot()).toStrictEqual(before)
})
it.each([
  ['ADMIN', admin],
  ['EDITOR', editor],
  ['SALES', sales],
  ['VIEWER', viewer],
] as const)('%s：按既有 product.manage 读权限访问，不要求写权限', async (_, user) => {
  await login(active, user)
  await check(read(), 200, normal)
})
it.each([
  ['财务', active, finance],
  ['成员已停用', active, suspended],
  ['其他租户成员', empty, viewer],
  ['暂停的租户', paused, owner],
  ['已关闭租户', closed, owner],
] as const)('%s：不能回落为零或读到其他租户用量', async (_, id, user) => {
  await login(id, user)
  await check(read(), 403, { error: 'forbidden' })
})
it('未登录不查询数据库', async () => {
  await check(read(), 401, { error: 'unauthenticated' })
  expect(getDb).not.toHaveBeenCalled()
})
it('拒绝全部查询参数，不允许指定租户、账号或对象', async () => {
  await login(active)
  for (const query of ['?tenantId=' + onboarding, '?userId=' + editor, '?assetId=' + randomUUID(), '?unused=']) {
    await check(read(query), 400, { error: 'invalid_input' })
  }
  expect(getDb).not.toHaveBeenCalled()
})
it('会话和数据库故障只返回安全错误，不泄露对象或假报零字节', async () => {
  await login(active)
  cookie.mockImplementationOnce(() => {
    throw Error('internal session details')
  })
  await check(read(), 503, { error: 'external_unavailable' })
  getDb.mockRejectedValueOnce(Error('private storage metadata'))
  await check(read(), 503, { error: 'external_unavailable' })
})

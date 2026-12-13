// D4-02：商机基线经真实 GET 送达，直接供 #317 条件纠正；不是报价、收款或外部请求。
// 隔离 Cookie、会话存储和连接工厂；完整迁移，仅使用合成数据。读取与更正均经 admin 受限连接。
import { randomUUID } from 'node:crypto'
import { createBuiltinAuthAdapter } from '@platform/adapters/auth-storage-edge'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import * as repository from '@platform/db-repositories/own-deal-edit-baselines'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { PUT as correctForecast } from '../src/app/api/crm/deals/[dealId]/forecast/route'
import { currentSession } from '../src/server/session'

const { cookie, getDb } = vi.hoisted(() => ({ cookie: vi.fn(), getDb: vi.fn() }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: cookie }) }))
vi.mock('@/server/db', () => ({ getDb }))
const auth = createBuiltinAuthAdapter('local')
vi.mock('@/server/auth', () => ({
  SESSION_COOKIE: 'admin_session',
  readSession: (value?: string) => (value ? auth.verifySession(value) : null),
}))

const origin = 'https://merchant.example.test'
const network = vi.fn(() => {
  throw Error('Unexpected external call')
})
const id = (n: number) => 'd4000000-0000-4000-8000-' + String(n).padStart(12, '0')
const active = id(1),
  onboarding = id(2),
  paused = id(3),
  closed = id(4)
const owner = id(11),
  sales = id(12),
  admin = id(13),
  editor = id(14),
  finance = id(15),
  viewer = id(16),
  suspended = id(17),
  bulk = id(18),
  from = id(19),
  to = id(20),
  corrector = id(21)
const empty = { items: [], nextCursor: null }
const blank = (n: number) => ({ id: id(n), expectedNextFollowUpOn: null, expected: null })
const zero = { amountMinor: '0', currency: 'JPY' }
const prior = { amountMinor: '9223372036854775807', currency: 'EUR' }
const leapDay = '2032-02-29'
const mine = [
  { ...blank(201), expectedNextFollowUpOn: leapDay, expected: { amountMinor: '9007199254740993', currency: 'USD' } },
  { ...blank(205), expected: zero },
  { ...blank(208), expectedNextFollowUpOn: '2033-01-01' },
  blank(210),
]
let db: Db
let fixture: TestDb
beforeAll(async () => {
  fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  db = createEntryDb(fixture.appDriver, 'admin')
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const [tenant, status] of [
      [active, 'ACTIVE'],
      [onboarding, 'ONBOARDING'],
      [paused, 'SUSPENDED'],
      [closed, 'CLOSED'],
    ] as const) {
      await tx.query(
        "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,$2,'Example','样例','VN','lighting','1.0',$3)",
        [tenant, 'edit-' + status.toLowerCase(), status],
      )
    }
    for (const [n, role] of [
      [11, 'OWNER'],
      [12, 'SALES'],
      [13, 'ADMIN'],
      [14, 'EDITOR'],
      [15, 'FINANCE'],
      [16, 'VIEWER'],
      [17, 'SALES'],
      [18, 'SALES'],
      [19, 'SALES'],
      [20, 'SALES'],
      [21, 'SALES'],
    ] as const) {
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES($1,$2,'Fixture')", [id(n), 'member-' + n + '@example.test'])
      await tx.query("INSERT INTO membership(id,tenant_id,user_id,role,status,suspended_at) VALUES ($1,$2,$3,$4,$5,CASE WHEN $5='SUSPENDED' THEN now() END)", [
        id(100 + n),
        active,
        id(n),
        role,
        id(n) === suspended ? 'SUSPENDED' : 'ACTIVE',
      ])
    }
    for (const [n, tenant] of [
      [151, onboarding],
      [152, paused],
      [153, closed],
    ] as const) {
      await tx.query("INSERT INTO membership(id,tenant_id,user_id,role) VALUES ($1,$2,$3,'OWNER')", [id(n), tenant, owner])
    }
    await tx.query("INSERT INTO membership(id,tenant_id,user_id,role) VALUES($1,$2,$3,'ADMIN')", [id(154), onboarding, sales])
    await tx.query("INSERT INTO contact(id,tenant_id,name,email) VALUES ($1,$2,'Private','contact@example.test')", [id(31), active])
    for (const [n, member, stage, day, amount, currency] of [
      [210, 112, 'NEW', null, null, null],
      [209, 116, 'IN_PROGRESS', null, null, null],
      [208, 112, 'QUOTED', '2033-01-01', null, null],
      [207, 112, 'LOST', null, '50', 'USD'],
      [206, null, 'NEW', null, null, null],
      [205, 112, 'IN_PROGRESS', null, '0', 'JPY'],
      [204, 112, 'WON', null, null, null],
      [203, 111, 'NEW', null, null, null],
      [202, 154, 'QUOTED', null, null, null],
      [201, 112, 'NEGOTIATING', leapDay, '9007199254740993', 'USD'],
      [220, 119, 'IN_PROGRESS', null, null, null],
      [221, 121, 'NEGOTIATING', leapDay, prior.amountMinor, prior.currency],
    ] as const) {
      await tx.query(
        `INSERT INTO deal(id,tenant_id,title,owner_membership_id,stage,next_follow_up_on,amount_minor,currency,contact_id)
        VALUES ($1,$2,'Internal only',$3,$4,$5,$6,$7,$8)`,
        [id(n), n === 202 ? onboarding : active, member === null ? null : id(member), stage, day, amount, currency, n === 201 ? id(31) : null],
      )
    }
    await tx.query(
      `INSERT INTO deal(id,tenant_id,title,owner_membership_id)
      SELECT ('d4000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,$1,'Bulk',$2 FROM generate_series(351,301,-1) n`,
      [active, id(118)],
    )
  })
  expect(await repository.listOwnDealEditBaselinesInDb(db, active, sales)).toStrictEqual({ items: mine, nextCursor: null })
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
  const path = '../src/app/api/crm/deals/edit-baselines/route'
  const route = await import(path)
  expect(route.GET).toBeTypeOf('function')
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) expect(route[method]).toBeUndefined()
  return route.GET(new Request(origin + '/api/crm/deals/edit-baselines' + query)) as Promise<Response>
}
async function check(pending: Promise<Response>, status: number, expected: unknown) {
  const response = await pending
  expect(response.status).toBe(status)
  expect(response.headers.get('cache-control')).toMatch(/\bprivate\b/i)
  expect(response.headers.get('cache-control')).toMatch(/\bno-store\b/i)
  const value = await response.json()
  expect(value).toStrictEqual(expected)
  return value
}
async function snapshot() {
  return fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (
      await tx.query(`SELECT
      ARRAY(SELECT concat(id,':',xmin::text) FROM deal ORDER BY id) AS deals,
      ARRAY(SELECT concat(id,':',xmin::text) FROM audit_log ORDER BY id) AS audits,
      (SELECT count(*)::int FROM task) AS tasks,(SELECT count(*)::int FROM activity) AS activities,
      (SELECT count(*)::int FROM event_outbox) AS events`)
    ).rows
  })
}

it('GET 只返回本人的开放行；保留日期、零与精确金额、空值，不带联系人或标题，读取不产生写操作', async () => {
  const before = await snapshot()
  const list = vi.spyOn(repository, 'listOwnDealEditBaselinesInDb')
  const scope = vi.spyOn(db, 'asTenant')
  await login(active, sales)
  const page = await check(read('?limit=2'), 200, { items: mine.slice(0, 2), nextCursor: id(205) })
  const last = await check(read('?after=' + page.nextCursor + '&limit=2'), 200, { items: mine.slice(2), nextCursor: null })
  await check(read('?after=' + last.items[1].id), 200, empty)
  expect(list).toHaveBeenCalledTimes(3)
  expect(scope).toHaveBeenCalledTimes(3)
  for (const [ctx] of scope.mock.calls) expect(ctx).toMatchObject({ actor: 'MEMBER', tenantId: active, userId: sales, readOnly: true })
  expect(await snapshot()).toStrictEqual(before)
})
it('按会话隔离：OWNER 只能看自己的行，ADMIN 空页；同一账号切到 ONBOARDING 后仅有其当前成员行', async () => {
  for (const [tenant, user, items] of [
    [active, owner, [blank(203)]],
    [active, admin, []],
    [active, sales, mine],
    [onboarding, sales, [blank(202)]],
    [onboarding, owner, []],
    [active, sales, mine],
  ] as const) {
    await login(tenant, user)
    await check(read(), 200, { items, nextCursor: null })
  }
})
it('默认 50 条；只按实际返回的游标续读，最后一条不重复；合法 UUID 大小写不影响顺序', async () => {
  await login(active, bulk)
  const items = Array.from({ length: 50 }, (_, i) => blank(301 + i))
  const page = await check(read(), 200, { items, nextCursor: id(350) })
  await check(read('?limit=50'), 200, page)
  await check(read('?after=' + page.nextCursor), 200, { items: [blank(351)], nextCursor: null })
  await check(read('?limit=1&after=' + page.nextCursor.toUpperCase()), 200, { items: [blank(351)], nextCursor: null })
})
it.each([
  ['EDITOR', active, editor],
  ['FINANCE', active, finance],
  ['VIEWER 持有未关闭行', active, viewer],
  ['停用成员', active, suspended],
  ['不属于该租户', onboarding, admin],
  ['暂停租户', paused, owner],
  ['关闭租户', closed, owner],
] as const)('%s：无权是 403 不是空页，即使用了超出最后一行的合法游标', async (_, tenant, user) => {
  await login(tenant, user)
  for (const q of ['', '?after=' + id(999) + '&limit=1']) await check(read(q), 403, { code: 'forbidden' })
})
it('先验证会话，再校验参数；无会话不触库', async () => {
  await check(read(), 401, { code: 'unauthenticated' })
  await check(read('?limit=0'), 401, { code: 'unauthenticated' })
  expect(getDb).not.toHaveBeenCalled()
})
it('只允许单个标准 UUID after 和单个十进制 1–50 limit；参数不能覆盖身份或指定他人商机', async () => {
  await login(active, sales)
  const cursor = randomUUID()
  for (const query of [
    'limit=',
    'limit=0',
    'limit=01',
    'limit=51',
    'limit=1.5',
    'limit=1e1',
    'limit=%2B1',
    'limit=2%20',
    'limit=2&limit=2',
    'after=',
    'after=invalid',
    'after=' + cursor + '%0A',
    'after=' + cursor + '&after=' + cursor,
    'tenantId=' + onboarding,
    'userId=' + owner,
    'ownerMembershipId=' + id(111),
    'search=sample',
    'after=' + cursor + '&limit=50&stage=NEW',
  ])
    await check(read('?' + query), 400, { code: 'invalid_input' })
  expect(getDb).not.toHaveBeenCalled()
})
it('连接不可用时仅返回通用错误，不把错误映射到正常空页', async () => {
  await login(active, sales)
  getDb.mockRejectedValueOnce(new Error('Private driver context'))
  await check(read(), 503, { code: 'external_unavailable' })
})
it('改派后同一个已登录会话重新 GET 即失去该项，受让方独立可见', async () => {
  const page = { items: [blank(220)], nextCursor: null }
  await login(active, from)
  await check(read(), 200, page)
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query('UPDATE deal SET owner_membership_id=$1 WHERE id=$2 AND tenant_id=$3', [id(120), id(220), active])
  })
  await check(read(), 200, empty)
  await login(active, to)
  await check(read(), 200, page)
})
it('GET → 原预测更正 PUT → GET：精确替换存量 bigint；旧期望值再改为另一值报 409，日期和新值不变', async () => {
  await login(active, corrector)
  const original = { id: id(221), expectedNextFollowUpOn: leapDay, expected: prior }
  const first = await check(read(), 200, { items: [original], nextCursor: null })
  const { id: dealId, expected } = first.items[0]
  const correct = (forecast: typeof prior | null) =>
    correctForecast(
      new Request(origin + '/api/crm/deals/' + dealId + '/forecast', {
        method: 'PUT',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify({ expected, forecast }),
      }),
      { params: Promise.resolve({ dealId }) },
    )
  const forecast = { amountMinor: '9007199254740991', currency: 'USD' }
  await check(correct(forecast), 200, { forecast })
  const after = await snapshot()
  const expectedPage = { items: [{ ...original, expected: forecast }], nextCursor: null }
  await check(read(), 200, expectedPage)
  await check(correct(null), 409, { code: 'conflict' })
  await check(read(), 200, expectedPage)
  expect(await snapshot()).toStrictEqual(after)
})

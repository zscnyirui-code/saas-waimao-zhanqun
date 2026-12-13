// D4-02：实测商户本人的到期跟进 GET → #308 条件改期 → 不同截止日重读。
// 仅隔离本地会话、Cookie 和连接工厂。完整迁移、受限 MEMBER 连接、合成日期，无外部调用。
import { createBuiltinAuthAdapter } from '@platform/adapters/auth-storage-edge'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import * as repository from '@platform/db-repositories/own-deal-followup-due'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { PUT as reschedule } from '../src/app/api/crm/deals/[dealId]/follow-up/route'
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
const id = (n: number) => 'd4014000-0000-4000-8000-' + String(n).padStart(12, '0')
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
  to = id(20)
const first = '0001-01-01',
  prior = '2032-02-28',
  leap = '2032-02-29',
  later = '2032-03-01',
  last = '9999-12-31'
const due = (n: number, expectedNextFollowUpOn: string) => ({ id: id(n), expectedNextFollowUpOn })
const mine = [due(209, prior), due(201, leap), due(205, leap)]
const by = (day: string) => '?throughOn=' + day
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
        [tenant, 'due-' + status.toLowerCase(), status],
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
    for (const [n, member, stage, day] of [
      [210, 112, 'NEW', null],
      [209, 112, 'IN_PROGRESS', prior],
      [208, 112, 'QUOTED', later],
      [207, 112, 'LOST', prior],
      [206, null, 'NEW', prior],
      [205, 112, 'QUOTED', leap],
      [204, 112, 'WON', prior],
      [203, 111, 'NEW', first],
      [202, 154, 'IN_PROGRESS', leap],
      [201, 112, 'NEGOTIATING', leap],
      [211, 111, 'NEW', last],
      [212, 116, 'NEW', prior],
      [220, 119, 'IN_PROGRESS', leap],
    ] as const) {
      await tx.query("INSERT INTO deal(id,tenant_id,title,owner_membership_id,stage,next_follow_up_on) VALUES ($1,$2,'Internal fixture',$3,$4,$5)", [
        id(n),
        n === 202 ? onboarding : active,
        member === null ? null : id(member),
        stage,
        day,
      ])
    }
    await tx.query(
      `INSERT INTO deal(id,tenant_id,title,owner_membership_id,next_follow_up_on)
      SELECT ('d4014000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,$1,'By date then UUID',$2,
      CASE WHEN n>=350 THEN $3::date ELSE $4::date END FROM generate_series(352,301,-1) n`,
      [active, id(118), prior, leap],
    )
  })
  // #431 真实仓储先独立跑通，以区分路由缺失和夹具或权限错误。
  expect(await repository.listOwnDueDealFollowUpsInDb(db, active, sales, leap)).toStrictEqual(mine)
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
  const path = '../src/app/api/crm/deals/due-followups/route'
  const route = await import(path)
  expect(route.GET).toBeTypeOf('function')
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) expect(route[method]).toBeUndefined()
  return route.GET(new Request(origin + '/api/crm/deals/due-followups' + query)) as Promise<Response>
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

it('真实会话的只读 GET 只含本人未关闭且有日期的行；按截止日包含当天，不改业务记录', async () => {
  await login(active, sales)
  const before = await snapshot()
  const scope = vi.spyOn(db, 'asTenant')
  const list = vi.spyOn(repository, 'listOwnDueDealFollowUpsInDb')
  for (const [day, items] of [
    [first, []],
    [prior, mine.slice(0, 1)],
    [leap, mine],
    [later, [...mine, due(208, later)]],
  ] as const) {
    await check(read(by(day)), 200, { items })
    expect(list).toHaveBeenLastCalledWith(db, active, sales, day)
  }
  expect(list).toHaveBeenCalledTimes(4)
  expect(scope).toHaveBeenCalledTimes(4)
  for (const [ctx] of scope.mock.calls) expect(ctx).toMatchObject({ actor: 'MEMBER', tenantId: active, userId: sales, readOnly: true })
  expect(await snapshot()).toStrictEqual(before)
})
it('OWNER 也不扩大到团队，日期两端不截断；同一账号切入 ONBOARDING 后只查当前成员行', async () => {
  for (const [tenant, user, day, items] of [
    [active, owner, first, [due(203, first)]],
    [active, owner, last, [due(203, first), due(211, last)]],
    [active, admin, last, []],
    [active, sales, leap, mine],
    [onboarding, sales, leap, [due(202, leap)]],
    [onboarding, owner, last, []],
    [active, sales, leap, mine],
  ] as const) {
    await login(tenant, user)
    await check(read(by(day)), 200, { items })
  }
})
it('52 条只取最早的 50 条，高 UUID 的三条逾期记录先于当天的前 47 条；不返回游标', async () => {
  await login(active, bulk)
  const earlier = [350, 351, 352].map((n) => due(n, prior))
  await check(read(by(prior)), 200, { items: earlier })
  await check(read(by(leap)), 200, { items: [...earlier, ...Array.from({ length: 47 }, (_, i) => due(301 + i, leap))] })
})
it.each([
  ['EDITOR', active, editor],
  ['FINANCE', active, finance],
  ['VIEWER 已获派商机', active, viewer],
  ['暂停成员', active, suspended],
  ['未加入租户', onboarding, admin],
  ['暂停租户', paused, owner],
  ['关闭租户', closed, owner],
] as const)('%s 缺少有效写权限，不能伪装成授权空结果', async (_, tenant, user) => {
  await login(tenant, user)
  for (const day of [first, leap]) await check(read(by(day)), 403, { code: 'forbidden' })
})
it('先验证会话，缺席时不触库、不根据参数泄露结果', async () => {
  await check(read(), 401, { code: 'unauthenticated' })
  await check(read(by(leap)), 401, { code: 'unauthenticated' })
  expect(getDb).not.toHaveBeenCalled()
})
it('必须单独提供 throughOn，拒绝无效日期、年份零、时间戳、重复值和额外参数，不触库', async () => {
  await login(active, sales)
  for (const query of [
    '',
    '?date=' + leap,
    ...['', '0000-01-01', '2031-02-29', '2100-02-29', '2032-04-31', '2032-2-9', '2032-02-00', '10000-01-01', leap + 'T00:00:00Z', leap + '%20'].map(by),
    ...[
      'throughOn=' + leap,
      'throughOn=' + later,
      'after=' + id(201),
      'limit=50',
      'tenantId=' + onboarding,
      'userId=' + owner,
      'ownerMembershipId=' + id(111),
      'stage=NEW',
      'q=fixture',
    ].map((extra) => by(leap) + '&' + extra),
  ])
    await check(read(query), 400, { code: 'invalid_input' })
  expect(getDb).not.toHaveBeenCalled()
})
it('无法读取时返回安全的 503，而非空列表或内部错误', async () => {
  await login(active, sales)
  getDb.mockRejectedValueOnce(new Error('Private fixture detail'))
  await check(read(by(leap)), 503, { code: 'external_unavailable' })
})
it('真实 GET 返回的日历日直接供原跟进 PUT：改到次日移出原列表，过期写无效；改派双方重读结果随即切换', async () => {
  await login(active, from)
  const original = await check(read(by(leap)), 200, { items: [due(220, leap)] })
  const { id: dealId, expectedNextFollowUpOn } = original.items[0]
  const move = (nextFollowUpOn: string) =>
    reschedule(
      new Request(origin + '/api/crm/deals/' + dealId + '/follow-up', {
        method: 'PUT',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify({ expectedNextFollowUpOn, nextFollowUpOn }),
      }),
      { params: Promise.resolve({ dealId }) },
    )
  await check(move(later), 200, { nextFollowUpOn: later, changed: true })
  const changed = await snapshot()
  await check(read(by(leap)), 200, { items: [] })
  await check(read(by(later)), 200, { items: [due(220, later)] })
  await check(move(prior), 409, { code: 'conflict' })
  await check(read(by(later)), 200, { items: [due(220, later)] })
  expect(await snapshot()).toStrictEqual(changed)
  // 夹具只模拟改派；日期只通过 #308 写入，以下仍用同一会话读。
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query('UPDATE deal SET owner_membership_id=$1 WHERE tenant_id=$2 AND id=$3', [id(120), active, dealId])
  })
  await check(read(by(later)), 200, { items: [] })
  await login(active, to)
  await check(read(by(leap)), 200, { items: [] })
  await check(read(by(later)), 200, { items: [due(220, later)] })
})

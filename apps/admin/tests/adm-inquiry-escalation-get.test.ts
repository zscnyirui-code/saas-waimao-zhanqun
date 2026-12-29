// A6-05 / R-071：原 POST 保存的租户时限应在独立 GET 可读，既不调度也不发送或计费。
// 合成 Cookie 和内置会话适配器，实际 currentSession、路由、仓储与 admin 数据库入口；全量迁移隔离库。
import { randomUUID } from 'node:crypto'
import { createBuiltinAuthAdapter } from '@platform/adapters/auth-storage-edge'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import * as repository from '@platform/db-repositories/notification-inquiry-escalation'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { POST } from '../src/app/api/notifications/inquiry-escalation/route'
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
const endpoint = origin + '/api/notifications/inquiry-escalation'
const viewer = randomUUID(),
  owner = randomUUID(),
  suspended = randomUUID()
const active = randomUUID(),
  onboarding = randomUUID(),
  firstOnly = randomUUID(),
  secondOnly = randomUUID(),
  unset = randomUUID(),
  absent = randomUUID(),
  paused = randomUUID(),
  closed = randomUUID()
const network = vi.fn(() => {
  throw Error('Unexpected external call')
})
let fixture: TestDb
let db: Db
beforeAll(async () => {
  fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  db = createEntryDb(fixture.appDriver, 'admin')
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const user of [viewer, owner, suspended]) {
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,'Sample member')", [user, user + '@example.test'])
    }
    for (const id of [active, onboarding, firstOnly, secondOnly, unset, absent, paused, closed]) {
      const status = id === onboarding ? 'ONBOARDING' : id === paused ? 'SUSPENDED' : id === closed ? 'CLOSED' : 'ACTIVE'
      await tx.query(
        "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,$2,'Fixture','样例','VN','lighting','1.0',$3)",
        [id, 'timers-' + id.slice(0, 12), status],
      )
      await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES ($1,$2,'VIEWER')", [id, viewer])
    }
    await tx.query(
      "INSERT INTO membership(tenant_id,user_id,role,status,suspended_at) VALUES ($1,$2,'OWNER','ACTIVE',NULL),($1,$3,'EDITOR','SUSPENDED',now())",
      [active, owner, suspended],
    )
    for (const [id, remind, escalate] of [
      [onboarding, 1, 10080],
      [firstOnly, 13, null],
      [secondOnly, null, 97],
      [unset, null, null],
    ] as const) {
      await tx.query(
        "INSERT INTO notification_pref(tenant_id,user_id,event_type,digest,inquiry_remind_minutes,inquiry_escalate_minutes) VALUES ($1,NULL,'*',true,$2,$3)",
        [id, remind, escalate],
      )
    }
    await tx.query(
      "INSERT INTO notification_pref(tenant_id,user_id,event_type,channels) VALUES ($1,NULL,'inquiry.received',ARRAY['EMAIL']),($1,$2,'*',ARRAY['WEB_PUSH']),($3,$2,'*',ARRAY['EMAIL'])",
      [active, viewer, absent],
    )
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

async function login(tenantId: string, userId: string = viewer) {
  const local = await auth.createSession({ tenantId, userId, ttlSec: 3600 })
  cookie.mockImplementation((name: string) => (name === 'admin_session' ? { value: local.tokenHash } : undefined))
  expect(await currentSession()).toStrictEqual({ tenantId, userId })
}
async function read(query = '') {
  const path = '../src/app/api/notifications/inquiry-escalation/route'
  const { GET } = await import(path)
  expect(GET, '缺少询盘升级时限 GET 入口').toBeTypeOf('function')
  return GET(new Request(endpoint + query)) as Promise<Response>
}
const pair = (remindMinutes: number, escalateMinutes: number) => ({ remindMinutes, escalateMinutes })
function write(value: ReturnType<typeof pair>) {
  return POST(new Request(endpoint, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(value) }))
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
    const prefs = await tx.query('SELECT id,xmin::text AS revision FROM notification_pref ORDER BY id')
    const audits = await tx.query('SELECT id,tenant_id,actor_id,action,xmin::text AS revision FROM audit_log ORDER BY id')
    const effects = await tx.query(
      'SELECT (SELECT count(*)::int FROM notification) AS notices,(SELECT count(*)::int FROM notification_delivery) AS deliveries,(SELECT count(*)::int FROM usage_charge) AS charges,(SELECT count(*)::int FROM wallet_ledger) AS ledger,(SELECT count(*)::int FROM workflow_run) AS runs',
    )
    return { prefs: prefs.rows, audits: audits.rows, effects: effects.rows }
  })
}

it('原 POST 保存后当前租户可读；同账号切到另一租户读其自身值；VIEWER 可读不可写', async () => {
  // Owner-approved 2026-12-28 (A5): escalation earlier than the reminder is
  // rejected; equal minutes at the inclusive bound are accepted.
  const timers = pair(1440, 1440)
  await login(active, owner)
  await check(write(pair(1440, 1)), 400, {
    code: 'invalid_input',
    reason: 'escalate_before_remind',
    message: '升级时间不能早于提醒时间：请把未处理升级分钟数设为大于或等于未读提醒分钟数。',
  })
  await check(write(pair(45, 10)), 400, {
    code: 'invalid_input',
    reason: 'escalate_before_remind',
    message: '升级时间不能早于提醒时间：请把未处理升级分钟数设为大于或等于未读提醒分钟数。',
  })
  await check(write(timers), 200, { changed: true })
  const saved = await snapshot()
  expect(saved.audits).toContainEqual(expect.objectContaining({ tenant_id: active, actor_id: owner, action: 'notification.inquiry_escalation.update' }))
  expect(saved.effects).toEqual([{ notices: 0, deliveries: 0, charges: 0, ledger: 0, runs: 0 }])
  await check(read(), 200, timers)
  await login(active)
  await check(read(), 200, timers)
  await check(write(pair(22, 33)), 403, { code: 'forbidden' })
  await login(onboarding)
  await check(read(), 200, pair(1, 10080))
  await login(active)
  await check(read(), 200, timers)
  expect(await snapshot()).toStrictEqual(saved)
})

it.each([
  ['缺升级时限', firstOnly, 13, 30],
  ['缺提醒时限', secondOnly, 5, 97],
  ['只有其他租户级配置', unset, 5, 30],
  ['只有个人设置', absent, 5, 30],
] as const)('%s：已授权才逐列回落；两次读取均不补写配置', async (_, id, r, e) => {
  await login(id)
  const before = await snapshot()
  const readTimers = vi.spyOn(repository, 'readTenantInquiryEscalation')
  const scope = vi.spyOn(db, 'asTenant')
  await check(read(), 200, pair(r, e))
  await check(read(), 200, pair(r, e))
  expect(readTimers).toHaveBeenCalledWith(db, { tenantId: id, userId: viewer })
  expect(scope).toHaveBeenCalled()
  for (const [ctx] of scope.mock.calls) expect(ctx).toMatchObject({ tenantId: id, userId: viewer, actor: 'MEMBER', readOnly: true })
  expect(await snapshot()).toStrictEqual(before)
})

it('无会话不连接数据库，不能拿到系统默认值', async () => {
  await check(read(), 401, { code: 'unauthenticated' })
  expect(getDb).not.toHaveBeenCalled()
})
it('GET 不接受任何查询参数，不能从 URL 选择作用域', async () => {
  await login(active)
  for (const query of ['?tenantId=' + onboarding, '?userId=' + owner, '?eventType=inquiry.received', '?unused=']) {
    await check(read(query), 400, { code: 'invalid_input' })
  }
  expect(getDb).not.toHaveBeenCalled()
})
it.each([
  ['停用成员', active, suspended],
  ['非该租户成员', absent, owner],
  ['暂停的租户', paused, viewer],
  ['已关闭的租户', closed, viewer],
] as const)('%s：403，不返回默认值或配置', async (_, id, user) => {
  await login(id, user)
  const before = await snapshot()
  await check(read(), 403, { code: 'forbidden' })
  expect(await snapshot()).toStrictEqual(before)
})
it('会话存储或数据库故障只返回安全错误，不回显细节或计时器', async () => {
  await login(active)
  cookie.mockImplementationOnce(() => {
    throw Error('internal session details')
  })
  await check(read(), 503, { code: 'external_unavailable' })
  getDb.mockRejectedValueOnce(Error('internal database details'))
  await check(read(), 503, { code: 'external_unavailable' })
})

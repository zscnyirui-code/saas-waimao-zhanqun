// B3-07：在全迁移临时库上对照原确认入口 HEAD 和编辑基线 GET。
// 只初始化合成夹具，既不提交确认也不生成、翻译、保存故事。两次请求之间没有写入。
// HEAD 仅用来独立验证同一版本，GET 必须直接读出同一快照内的两项，不能拼两次查询。
import { randomUUID } from 'node:crypto'
import { createBuiltinAuthAdapter } from '@platform/adapters/auth-storage-edge'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { getMerchantCompanyStory } from '@platform/db-repositories/company-story'
import * as repository from '@platform/db-repositories/company-story-edit-baseline'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { HEAD } from '../src/app/api/company/story/confirm/route'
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

const missing = randomUUID(),
  twin = randomUUID()
const story = { vi: 'Xưởng mẫu.', 'zh-TW': '  原文甲  ', en: '  Sample studio.\n\tSecond paragraph.  ', 'zh-CN': '样例甲' }
const origin = 'https://merchant.example.test'
const api = origin + '/api/company/story/'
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
      [missing, 'ACTIVE'],
      [twin, 'ACTIVE'],
    ] as const) {
      await tx.query(
        "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,$2,'Fixture','样例','VN','lighting','1.0',$3)",
        [id, 'story-' + id.slice(0, 12), status],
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

    for (const id of [active, onboarding, paused, closed, twin])
      await tx.query("INSERT INTO company_profile(tenant_id,story,intro_zh) VALUES ($1,$2::jsonb,'fixture-internal')", [
        id,
        JSON.stringify(id === onboarding ? {} : story),
      ])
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

function privateResponse(res: Response, status: number) {
  expect(res.status).toBe(status)
  expect(res.headers.get('cache-control')).toMatch(/\bprivate\b/i)
  expect(res.headers.get('cache-control')).toMatch(/\bno-store\b/i)
}
async function revision() {
  const res = await HEAD(new Request(api + 'confirm', { method: 'HEAD', headers: { origin } }))
  privateResponse(res, 200)
  const value = res.headers.get('Story-Revision')
  if (!value) throw Error('Missing reference revision')
  expect(await res.text()).toBe('')
  return value
}
async function read(headers: Record<string, string> = {}, query = '') {
  const route = '../src/app/api/company/story/edit-baseline/route'
  const handler = await import(route)
  expect(handler.GET).toBeTypeOf('function')
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) expect(handler[method]).toBeUndefined()
  return handler.GET(new Request(api + 'edit-baseline' + query, { headers })) as Promise<Response>
}
async function check(pending: Promise<Response>, status: number, expected: unknown) {
  const res = await pending
  privateResponse(res, status)
  if (status !== 200) expect(res.headers.get('Story-Revision')).toBeNull()
  expect(await res.json()).toStrictEqual(expected)
}
async function snapshot() {
  return fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (
      await tx.query(`SELECT
      ARRAY(SELECT concat(tenant_id,':',story_revision,':',xmin::text) FROM company_profile ORDER BY tenant_id) AS profiles,
      ARRAY(SELECT concat(id,':',xmin::text) FROM audit_log ORDER BY id) AS audits,
      (SELECT count(*)::int FROM workflow_run) AS jobs`)
    ).rows
  })
}

it.each([
  ['OWNER', owner],
  ['ADMIN', admin],
  ['EDITOR', editor],
] as const)('%s：原 HEAD 返回的编辑版本与新 GET 一致；单次只读、完整多语原文和段落不变', async (_, userId) => {
  await login(active, userId)
  const before = await snapshot()
  const expected = { expectedStory: story, expectedRevision: await revision() }
  const member = { tenantId: active, userId }
  expect(await repository.readCompanyStoryEditBaseline(db, member)).toStrictEqual(expected)
  const lookup = vi.spyOn(repository, 'readCompanyStoryEditBaseline')
  const scope = vi.spyOn(db, 'asTenant')
  await check(read(), 200, expected)
  expect(lookup).toHaveBeenCalledTimes(1)
  expect(lookup).toHaveBeenCalledWith(db, member)
  expect(scope).toHaveBeenCalledTimes(1)
  expect(scope.mock.calls[0]?.[0]).toMatchObject({ ...member, actor: 'MEMBER', readOnly: true })
  expect(await snapshot()).toStrictEqual(before)
})
it('同一 OWNER 切换企业：相同故事版本独立；请求头不能替代会话或指定单一语言', async () => {
  const before = await snapshot()
  await login(active)
  const first = await revision()
  await check(read({ origin, 'x-tenant-id': onboarding, 'x-user-id': finance, 'accept-language': 'en' }), 200, {
    expectedStory: story,
    expectedRevision: first,
  })
  await login(twin)
  const second = await revision()
  expect(second).not.toBe(first)
  await check(read({ origin }), 200, { expectedStory: story, expectedRevision: second })
  await login(active)
  await check(read(), 200, { expectedStory: story, expectedRevision: first })
  expect(await snapshot()).toStrictEqual(before)
})
it('ONBOARDING 已有档案的空故事是有效基线；没有档案才返回 404', async () => {
  await login(onboarding)
  const before = await snapshot()
  const expectedRevision = await revision()
  await check(read({ origin }), 200, { expectedStory: {}, expectedRevision })
  await login(missing)
  await check(read(), 404, { code: 'not_found' })
  expect(await snapshot()).toStrictEqual(before)
})
it('VIEWER 可用既有普通阅读，但没有编辑基线，身份请求头也不能赋权', async () => {
  await login(active, viewer)
  expect(await getMerchantCompanyStory(db, { tenantId: active, userId: viewer })).toStrictEqual({ story, confirmedAtIso: null })
  await check(read({ 'x-user-id': owner, 'x-role': 'OWNER' }), 403, { code: 'forbidden' })
})
it.each([
  ['SALES', active, sales],
  ['FINANCE', active, finance],
  ['停用成员', active, suspended],
  ['非成员', onboarding, editor],
  ['无档案企业的非成员', missing, viewer],
  ['暂停企业', paused, owner],
  ['关闭企业', closed, owner],
] as const)('%s：不能读出原文、编辑版本或档案是否存在', async (_, tenant, user) => {
  await login(tenant, user)
  await check(read(), 403, { code: 'forbidden' })
})
it('无会话先拒绝，不采纳替代身份，不连接数据库', async () => {
  await check(read({ 'x-user-id': owner, 'x-tenant-id': active }), 401, { code: 'unauthenticated' })
  await check(read({ origin: 'null' }, '?locale=en'), 401, { code: 'unauthenticated' })
  expect(getDb).not.toHaveBeenCalled()
})
it('与原 HEAD 一致，明确异源或查询参数在连库之前拒绝', async () => {
  await login(active)
  for (const value of ['https://other.example.test', 'null']) await check(read({ origin: value }), 403, { code: 'forbidden' })
  for (const query of ['?tenantId=' + twin, '?userId=' + admin, '?locale=en', '?revision=', '?story=sample']) {
    await check(read({ origin }, query), 400, { code: 'invalid_input' })
  }
  expect(getDb).not.toHaveBeenCalled()
})
it('即使仓储后来扩展字段，仍只返回基线，不暴露确认元数据、租户标识或其他档案内容', async () => {
  await login(active)
  const expected = { expectedStory: story, expectedRevision: await revision() }
  const expanded = { ...expected, tenantId: active, confirmedBy: editor, confirmedAtIso: '2026-01-01T00:00:00.000Z', introZh: 'fixture-internal' }
  vi.spyOn(repository, 'readCompanyStoryEditBaseline').mockResolvedValueOnce(expanded)
  await check(read(), 200, expected)
})
it('连接或查询异常只报通用错误，不将未知当作空故事或无档案', async () => {
  await login(active)
  getDb.mockRejectedValueOnce(new Error('fixture-internal'))
  await check(read(), 503, { code: 'external_unavailable' })
  vi.spyOn(repository, 'readCompanyStoryEditBaseline').mockRejectedValueOnce(new Error(story.en))
  await check(read(), 503, { code: 'external_unavailable' })
})

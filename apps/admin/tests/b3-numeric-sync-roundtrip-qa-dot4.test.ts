// B3-01 / B2-03：同一商户的数字事实经确认替换后，读接口和草稿预检应看到同一次变更。
// 仅隔离 Next 请求上下文与连接工厂。使用内置测试登录及全迁移 PGlite；publishAction 仅做本地预检。
import { randomUUID } from 'node:crypto'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { createPgDatabaseRepositories } from '@platform/db-repositories'
import { MESSAGES } from '@platform/i18n'
import type { PageData } from '@platform/sitespec'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { GET as numbers } from '../src/app/api/company/numeric-facts/route'
import { GET as pending } from '../src/app/api/company/pending-sync-pages/route'
import { publishAction, saveDraftAction } from '../src/app/editor/actions'
import { completeEmailLogin, endSession, SESSION_COOKIE, startEmailLogin } from '../src/server/auth'
import { createHomeDraft, loadHomeDraft } from '../src/server/pages'
import { type AdminSession, currentSession } from '../src/server/session'

const { jar, getDb } = vi.hoisted(() => ({ jar: new Map<string, string>(), getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined) }),
  headers: async () => new Headers(),
}))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

let fixture: TestDb
let db: Db
const outgoing = vi.fn<typeof fetch>().mockRejectedValue(new Error('No external requests in this test'))
beforeAll(async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  db = createEntryDb(fixture.appDriver, 'admin')
  getDb.mockResolvedValue(db)
  vi.stubGlobal('fetch', outgoing)
}, 120000)
afterAll(async () => {
  await endSession(jar.get(SESSION_COOKIE))
  jar.clear()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  await fixture?.close()
})

const readQueue = () => pending(new Request('https://merchant.example.test/api/company/pending-sync-pages'))
const empty = { pages: [], nextCursor: null }
async function checkReads(employees: number, queue: unknown) {
  const profile = await numbers()
  const worklist = await readQueue()
  for (const response of [profile, worklist]) {
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toMatch(/private.*no-store/i)
  }
  expect(await profile.json()).toStrictEqual({ numericFacts: { employee_count: { t: 'number', n: employees } } })
  expect(await worklist.json()).toStrictEqual(queue)
}

async function merchant(session: AdminSession, employees: number) {
  const { tenantId, userId } = session
  const siteId = randomUUID()
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
       VALUES ($1,$2,'Fixture','示例','VN','lighting','1.0','ACTIVE')`,
      [tenantId, 'numeric-' + siteId.slice(0, 8)],
    )
    await tx.query("INSERT INTO user_account(id,email,display_name) VALUES($1,$2,'Owner')", [userId, userId + '@example.test'])
    await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES($1,$2,'OWNER')", [tenantId, userId])
    await tx.query("INSERT INTO site(id,tenant_id,default_locale,locales) VALUES($1,$2,'en',ARRAY['en'])", [siteId, tenantId])
  })
  const repo = createPgDatabaseRepositories(db)
  const draft = (n: number) =>
    repo.createDraftFactInDb({
      ...session,
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'employee_count',
      origin: 'OWNER_INPUT',
      value: { t: 'number', n },
    })
  const confirm = (factId: string) => repo.confirmFactInDb({ tenantId, actor: { type: 'USER', id: userId }, factId })
  const { id } = await draft(employees)
  await confirm(id)
  const page: PageData = {
    root: { props: { title: 'Fixture' } },
    content: [
      {
        type: 'FactoryStats',
        props: { id: 'stats', title: 'Numbers', items: ['Staff', 'Employees'].map((label) => ({ label, value: { $fact: id } })) },
      },
    ],
  }
  const { pageId } = await createHomeDraft(db, session, siteId, 'en', page)
  const load = () => loadHomeDraft(db, session, 'en')
  const history = () =>
    db.asTenant(
      { ...session, actor: 'MEMBER', readOnly: true },
      async (tx) =>
        (
          await tx.query(
            `SELECT p.draft_version, v.version, v.id AS version_id, u.fact_id, u.json_pointer
       FROM page p JOIN page_version v ON v.tenant_id=p.tenant_id AND v.page_id=p.id
       LEFT JOIN fact_usage u ON u.tenant_id=v.tenant_id AND u.page_version_id=v.id
       WHERE p.id=$1 ORDER BY v.version, u.json_pointer`,
            [pageId],
          )
        ).rows,
    )
  return { siteId, pageId, id, page, load, history, draft, confirm, reader: repo.factReaderForTenant(tenantId, userId) }
}

it('匿名请求不读取档案或引用清单', async () => {
  jar.clear()
  getDb.mockClear()
  expect((await numbers()).status).toBe(401)
  expect((await readQueue()).status).toBe(401)
  expect(getDb).not.toHaveBeenCalled()
})

it('替代确认只改变当前数字和待同步判定，旧草稿不能再保存或通过发布预检，历史和另一租户不变', async () => {
  const challenge = await startEmailLogin('b3-owner@example.test')
  const signed = await completeEmailLogin(challenge.challengeId, challenge.devCode ?? '')
  if (!signed) throw new Error('No synthetic session')
  jar.set(SESSION_COOKIE, signed.token)
  const session = await currentSession()
  if (!session) throw new Error('No authenticated merchant')
  const a = await merchant(session, 30)
  const b = await merchant({ tenantId: randomUUID(), userId: randomUUID() }, 91)
  const beforeA = await a.history()
  const beforeB = await b.history()
  expect(beforeA).toHaveLength(2)
  expect(beforeA).toMatchObject([
    { draft_version: 1, version: 1, fact_id: a.id },
    { draft_version: 1, version: 1, fact_id: a.id },
  ])
  const replacement = await a.draft(44)
  expect(replacement.status).toBe('DRAFT')
  await checkReads(30, empty)
  expect(await a.load()).toMatchObject({ status: 'ok', draftVersion: 1, factValues: { [a.id]: '30' } })
  expect(await publishAction(a.page, 'en')).toEqual({ ok: true })
  // 另一租户的同名属性不能被本会话读取或确认，其页面也不是本会话可保存的首页。
  expect((await a.reader.getMany([b.id])).has(b.id)).toBe(false)
  await expect(a.confirm(b.id)).rejects.toMatchObject({ code: 'not_found' })
  expect(await saveDraftAction(b.pageId, 'en', 1, b.page)).toMatchObject({ ok: false })
  const { confirmed, supersededFactId } = await a.confirm(replacement.id)
  expect(supersededFactId).toBe(a.id)
  expect(confirmed).toMatchObject({ status: 'CONFIRMED', confirmedBy: session.userId })
  expect(confirmed.confirmedAtIso).toBeTruthy()
  const queue = { pages: [{ pageId: a.pageId, siteId: a.siteId, route: '/', draftVersion: 1 }], nextCursor: null }
  await checkReads(44, queue)
  const stale = await a.load()
  if (stale.status !== 'ok') throw new Error('Original page must remain available')
  expect(stale.factValues).toStrictEqual({})
  expect(stale.factBindings.map((binding) => binding.factId)).toEqual([a.id])
  const refused = { ok: false, issues: [MESSAGES.en.editor.factNotConfirmed.replace('{id}', a.id)] }
  expect(await saveDraftAction(a.pageId, 'en', 1, a.page)).toEqual(refused)
  expect(await publishAction(a.page, 'en')).toEqual(refused)
  await checkReads(44, queue)
  expect(await a.load()).toStrictEqual(stale)
  expect(await a.history()).toStrictEqual(beforeA)
  expect(await b.history()).toStrictEqual(beforeB)
  expect(await b.load()).toMatchObject({ status: 'ok', draftVersion: 1, factValues: { [b.id]: '91' } })
  expect(outgoing).not.toHaveBeenCalled()
}, 30000)

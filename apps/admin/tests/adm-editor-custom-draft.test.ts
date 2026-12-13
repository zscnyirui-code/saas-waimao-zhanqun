// C3-06 / C3-10：同一商户同时有首页和自定义页，显式保存只作用于选中的既存语种。
// 全量迁移、本地合成会话、受限 admin 入口；仅建立隔离夹具时用测试库管理连接。
import { randomUUID } from 'node:crypto'
import { createBuiltinAuthAdapter } from '@platform/adapters/auth-storage-edge'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { MESSAGES } from '@platform/i18n'
import type { PageData } from '@platform/sitespec'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { saveDraftAction } from '../src/app/editor/actions'
import { applyInlineTextEdit } from '../src/editor/inline-edit'
import { acquireEditLock, createSitePage, getEditLockStatus, listSitePages } from '../src/server/editor-lifecycle'
import { createHomeDraft, loadHomeDraft, type PageSession } from '../src/server/pages'

const { session, getDb } = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ requireSession: session }))
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))
const network = vi.fn<typeof fetch>()
let fixture: TestDb
let db: Db
beforeAll(async () => {
  fixture = await createTestDb({ files: loadMigrations(), cache: false, engine: process.env.TEST_DB === 'bridge' ? 'bridge' : 'pglite' })
  db = createEntryDb(fixture.appDriver, 'admin')
  getDb.mockResolvedValue(db)
}, 120000)
beforeEach(() => {
  session.mockReset()
  vi.stubGlobal('fetch', network.mockReset().mockRejectedValue(new Error('Unexpected request')))
})
afterEach(() => {
  vi.unstubAllGlobals()
  expect(network).not.toHaveBeenCalled()
})
afterAll(async () => {
  await fixture?.close()
})

function documentFor(title: string, formId: string, factId?: string): PageData {
  const form = {
    type: 'InquiryForm',
    props: { id: formId, title, extraFields: ['phone'], submitLabel: 'Ask', consentText: 'Use my details to reply.', successMessage: 'Thanks.' },
  }
  const stats = { type: 'FactoryStats', props: { id: 'custom-stats', title: 'Sample', items: [{ label: 'Model', value: { $fact: factId } }] } }
  return { root: { props: { title: 'Example' } }, content: factId ? [stats, form] : [form] }
}
const home = documentFor('Home only', 'home-form')
const customForm = 'custom-form'
const edited = (doc: PageData) => applyInlineTextEdit(doc, customForm, 'title', 'Updated question')
const readonly = (actor: PageSession) => ({ ...actor, actor: 'MEMBER' as const, readOnly: true })
async function signIn(actor: PageSession) {
  const auth = createBuiltinAuthAdapter('local')
  const created = await auth.createSession({ ...actor, ttlSec: 3600 })
  session.mockImplementation(() => auth.verifySession(created.tokenHash))
}
type Writer = 'OWNER' | 'ADMIN' | 'EDITOR'
async function seed(role: Writer = 'EDITOR', lang: 'en' | 'zh-CN' = 'en', pageType: 'CUSTOM' | 'ABOUT' = 'CUSTOM') {
  const tenantId = randomUUID(),
    siteId = randomUUID(),
    factId = randomUUID(),
    otherFact = randomUUID()
  const owner = { tenantId, userId: randomUUID() }
  const actor = role === 'OWNER' ? owner : { tenantId, userId: randomUUID() }
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,$2,'Fixture','示例','VN','lighting','1.0','ACTIVE')",
      [tenantId, 'custom-' + tenantId.slice(0, 12)],
    )
    for (const [person, memberRole] of new Map([
      [owner, 'OWNER'],
      [actor, role],
    ])) {
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,'Sample writer')", [person.userId, person.userId + '@example.test'])
      await tx.query("INSERT INTO membership(tenant_id,user_id,role,status) VALUES ($1,$2,$3,'ACTIVE')", [tenantId, person.userId, memberRole])
    }
    await tx.query("INSERT INTO site(id,tenant_id,default_locale,locales) VALUES ($1,$2,'en',ARRAY['en','zh-CN'])", [siteId, tenantId])
  })
  await db.asTenant({ ...owner, actor: 'MEMBER' }, async (tx) => {
    for (const [index, id] of [factId, otherFact].entries()) {
      await tx.query(
        `INSERT INTO fact(id,tenant_id,subject_type,attribute_key,value,origin,status,confirmed_by,confirmed_at)
    VALUES ($1,$2,'COMPANY',$3,$4::jsonb,'OWNER_INPUT','CONFIRMED',$5,now())`,
        [id, tenantId, 'fixture_text_' + index, JSON.stringify({ t: 'text', text: 'Sample ' + index }), owner.userId],
      )
    }
  })
  const { pageId: homeId } = await createHomeDraft(db, owner, siteId, 'en', home)
  const original = documentFor('Question', customForm, factId)
  const { pageId } = await createSitePage(db, owner, { route: '/about', pageType, locale: lang, title: 'About', templatePage: original })
  await signIn(actor)
  return { actor, owner, siteId, homeId, pageId, original, factId, otherFact }
}
type Fixture = Awaited<ReturnType<typeof seed>>
async function lock(f: Fixture, writer = f.actor) {
  const claim = await acquireEditLock(db, writer, f.pageId, 120)
  expect(claim).toMatchObject({ acquired: true, holderUserId: writer.userId })
  expect(await getEditLockStatus(db, f.actor, f.pageId)).toMatchObject({ locked: true, heldByMe: f.actor.userId === writer.userId })
}
async function snapshot(f: Fixture) {
  return db.asTenant(readonly(f.actor), async (tx) => {
    const pages = await tx.query(
      `SELECT id,page_type,route,status,draft_version,draft_data,updated_at::text FROM page
      WHERE tenant_id=$1 ORDER BY id`,
      [f.actor.tenantId],
    )
    const versions = await tx.query(
      `SELECT id,page_id,version,data,author_type,author_id FROM page_version
      WHERE tenant_id=$1 ORDER BY page_id,version`,
      [f.actor.tenantId],
    )
    return { pages: pages.rows, versions: versions.rows }
  })
}
async function rejectUnchanged(f: Fixture, data: PageData, lang = 'en') {
  const before = await snapshot(f)
  const response = await saveDraftAction(f.pageId, lang, 1, data)
  expect(response).toMatchObject({ ok: false, issues: expect.any(Array) })
  expect(await snapshot(f)).toStrictEqual(before)
}

it('正常产品权限矩阵区分页面读写；合成编辑成员具备明确写权', async () => {
  const f = await seed()
  const allowed = await db.asTenant(readonly(f.actor), async (tx) => {
    const res = await tx.query("SELECT app_permission_marks('page.edit') AS marks, app_member_can($1::uuid,'page.edit','write') AS can_write", [
      f.actor.tenantId,
    ])
    return res.rows
  })
  expect(allowed).toStrictEqual([{ marks: { OWNER: 'W', ADMIN: 'W', EDITOR: 'W', VIEWER: 'R', SALES: '-', FINANCE: '-' }, can_write: true }])
})
it.each([
  ['EDITOR', 'en'],
  ['ADMIN', 'zh-CN'],
  ['OWNER', 'en'],
] as const)('%s 在已选 CUSTOM 页持有编辑锁，按现有 %s 草稿保存并按版本回读，不影响首页', async (role, lang) => {
  const f = await seed(role, lang)
  await lock(f)
  expect(await listSitePages(db, f.actor)).toEqual(
    expect.arrayContaining([expect.objectContaining({ pageId: f.pageId, pageType: 'CUSTOM', route: '/about', draftVersion: 1, locales: [lang] })]),
  )
  const before = await snapshot(f)
  const next = edited(f.original)
  expect(await saveDraftAction(f.pageId, lang, 1, next)).toEqual({ ok: true, draftVersion: 2 })
  const after = await snapshot(f)
  expect(after.pages).toHaveLength(2)
  expect(after.versions).toHaveLength(3)
  expect(after.pages.filter((r) => r.id === f.homeId)).toStrictEqual(before.pages.filter((r) => r.id === f.homeId))
  expect(after.versions.filter((r) => r.page_id === f.homeId)).toStrictEqual(before.versions.filter((r) => r.page_id === f.homeId))
  expect(await loadHomeDraft(db, f.actor, 'en')).toMatchObject({ status: 'ok', pageId: f.homeId, draftVersion: 1, page: home })
  const document = { schemaVersion: 1, locales: { [lang]: next } }
  expect(after.pages.find((r) => r.id === f.pageId)).toMatchObject({ page_type: 'CUSTOM', status: 'DRAFT', draft_version: 2, draft_data: document })
  const history = after.versions.filter((r) => r.page_id === f.pageId)
  expect(history[0]).toStrictEqual(before.versions.find((r) => r.page_id === f.pageId))
  expect(history[1]).toMatchObject({ version: 2, author_type: 'USER', author_id: f.actor.userId, data: document })
  expect(history[1]?.data).toStrictEqual(document)
  expect(await saveDraftAction(f.pageId, lang, 1, f.original)).toEqual({ ok: false, conflict: true, currentVersion: 2 })
  expect(await snapshot(f)).toStrictEqual(after)
})
it('旧基线明确返回该页当前版本，目标与首页均不变', async () => {
  const f = await seed()
  await lock(f)
  const before = await snapshot(f)
  expect(await saveDraftAction(f.pageId, 'en', 0, edited(f.original))).toEqual({ ok: false, conflict: true, currentVersion: 1 })
  expect(await snapshot(f)).toStrictEqual(before)
})
it('同租户另一位编辑持有未过期锁，普通保存返回原只读提示，草稿与版本不变', async () => {
  const f = await seed()
  await lock(f, f.owner)
  const before = await snapshot(f)
  expect(await saveDraftAction(f.pageId, 'en', 1, edited(f.original))).toEqual({ ok: false, issues: [MESSAGES.en.editor.pageLocked] })
  expect(await snapshot(f)).toStrictEqual(before)
})
it('仍有可见询盘表单也不能替换目标页已有的必需区块', async () => {
  const f = await seed()
  await lock(f)
  await rejectUnchanged(f, documentFor('Changed', 'another-form', f.factId))
})
it('另一个事实也已确认，仍不能更换目标页原始绑定', async () => {
  const f = await seed()
  await lock(f)
  await rejectUnchanged(f, documentFor('Changed', customForm, f.otherFact))
})
it('原绑定值到期后，改普通标题也不写入新版本', async () => {
  const f = await seed()
  await lock(f)
  await db.asTenant({ ...f.owner, actor: 'MEMBER' }, async (tx) => {
    await tx.query("UPDATE fact SET valid_until=(now() AT TIME ZONE 'UTC')::date WHERE tenant_id=$1 AND id=$2", [f.owner.tenantId, f.factId])
  })
  await rejectUnchanged(f, edited(f.original))
})
it('已启用却尚无本页内容的语种不能借保存新建', async () => {
  const f = await seed()
  await lock(f)
  await rejectUnchanged(f, edited(f.original), 'zh-CN')
})
it('已有内容但站点不再启用的语种不能保存', async () => {
  const f = await seed('EDITOR', 'zh-CN')
  await lock(f)
  await db.asTenant({ ...f.owner, actor: 'MEMBER' }, async (tx) => {
    await tx.query("UPDATE site SET locales=ARRAY['en'] WHERE tenant_id=$1 AND id=$2", [f.owner.tenantId, f.siteId])
  })
  await rejectUnchanged(f, edited(f.original), 'zh-CN')
})
it('不扩大到 ABOUT 等非 CUSTOM 页', async () => {
  const f = await seed('EDITOR', 'en', 'ABOUT')
  await lock(f)
  await rejectUnchanged(f, edited(f.original))
})
it('原首页保存仍按首页自己的必需表单校验，不接收自定义页表单替代', async () => {
  const f = await seed()
  await lock({ ...f, pageId: f.homeId })
  await rejectUnchanged({ ...f, pageId: f.homeId }, f.original)
  expect(await saveDraftAction(f.homeId, 'en', 1, applyInlineTextEdit(home, 'home-form', 'title', 'New home'))).toEqual({ ok: true, draftVersion: 2 })
  expect((await snapshot(f)).pages.find((r) => r.id === f.pageId)).toMatchObject({ draft_version: 1, draft_data: { locales: { en: f.original } } })
})

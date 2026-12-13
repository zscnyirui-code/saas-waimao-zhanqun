// C3-06：这里是保存已有草稿，不是将待发布或已发布页转入新草稿的流程。
// 所有状态都是隔离迁移库中的初始夹具，不调用发布、回退或任何外部服务。
import { randomUUID } from 'node:crypto'
import { createBuiltinAuthAdapter } from '@platform/adapters/auth-storage-edge'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import type { PageData } from '@platform/sitespec'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { saveDraftAction } from '../src/app/editor/actions'
import { acquireEditLock } from '../src/server/editor-lifecycle'
import { createHomeDraft, type PageSession } from '../src/server/pages'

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

function form(title: string): PageData {
  return {
    root: { props: { title: 'Sample' } },
    content: [
      {
        type: 'InquiryForm',
        props: { id: 'sample-form', title, extraFields: ['phone'], submitLabel: 'Ask', consentText: 'Please reply.', successMessage: 'Thanks.' },
      },
    ],
  }
}
const documentFor = (title: string) => ({ schemaVersion: 1, locales: { en: form(title) } })
type State = 'DRAFT' | 'READY' | 'PUBLISHED'
async function seed(role: 'EDITOR' | 'OWNER', status: State) {
  const tenantId = randomUUID(),
    siteId = randomUUID(),
    pageId = randomUUID()
  const owner = { tenantId, userId: randomUUID() }
  const actor = role === 'OWNER' ? owner : { tenantId, userId: randomUUID() }
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,$2,'Sample','示例','VN','lighting','1.0','ACTIVE')",
      [tenantId, 'phase-' + tenantId.slice(0, 12)],
    )
    for (const [person, memberRole] of new Map([
      [owner, 'OWNER'],
      [actor, role],
    ])) {
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,'Sample')", [person.userId, person.userId + '@example.test'])
      await tx.query("INSERT INTO membership(tenant_id,user_id,role,status) VALUES ($1,$2,$3,'ACTIVE')", [tenantId, person.userId, memberRole])
    }
    await tx.query("INSERT INTO site(id,tenant_id,default_locale,locales) VALUES ($1,$2,'en',ARRAY['en'])", [siteId, tenantId])
    const initial = JSON.stringify(documentFor('Original'))
    await tx.query(
      "INSERT INTO page(id,tenant_id,site_id,route,page_type,status,draft_version,draft_data) VALUES ($1,$2,$3,'/about','CUSTOM',$4,1,$5::jsonb)",
      [pageId, tenantId, siteId, status, initial],
    )
    await tx.query("INSERT INTO page_version(tenant_id,page_id,version,data,author_type,author_id) VALUES ($1,$2,1,$3::jsonb,'USER',$4)", [
      tenantId,
      pageId,
      initial,
      owner.userId,
    ])
  })
  await createHomeDraft(db, owner, siteId, 'en', form('Home'))
  const auth = createBuiltinAuthAdapter('local')
  const created = await auth.createSession({ ...actor, ttlSec: 3600 })
  session.mockImplementation(() => auth.verifySession(created.tokenHash))
  expect(await acquireEditLock(db, actor, pageId, 120)).toMatchObject({ acquired: true, holderUserId: actor.userId })
  return { actor, pageId }
}
async function snapshot(actor: PageSession) {
  return db.asTenant({ ...actor, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const pages = await tx.query('SELECT id, page_type, status, draft_version, draft_data, updated_at::text FROM page WHERE tenant_id=$1 ORDER BY id', [
      actor.tenantId,
    ])
    const versions = await tx.query(
      'SELECT id, page_id, version, data, author_type, author_id, locked_block_ids, created_at::text FROM page_version WHERE tenant_id=$1 ORDER BY page_id, version',
      [actor.tenantId],
    )
    return { pages: pages.rows, versions: versions.rows }
  })
}
for (const role of ['EDITOR', 'OWNER'] as const) {
  it.each(['DRAFT', 'READY', 'PUBLISHED'] as const)(role + ' 持锁、版本和语种均匹配；仅 DRAFT 可直接保存（%s）', async (status) => {
    const { actor, pageId } = await seed(role, status)
    const before = await snapshot(actor)
    expect(before.pages.find((row) => row.id === pageId)).toMatchObject({ page_type: 'CUSTOM', status, draft_version: 1, draft_data: documentFor('Original') })
    expect(before.versions.filter((row) => row.page_id === pageId)).toHaveLength(1)
    const result = await saveDraftAction(pageId, 'en', 1, form('Edited'))
    const after = await snapshot(actor)
    if (status !== 'DRAFT') {
      expect.soft(result).toMatchObject({ ok: false, issues: expect.any(Array) })
      expect(after).toStrictEqual(before)
      return
    }
    expect(result).toEqual({ ok: true, draftVersion: 2 })
    expect(after.pages.find((row) => row.id === pageId)).toMatchObject({ status: 'DRAFT', draft_version: 2, draft_data: documentFor('Edited') })
    const history = after.versions.filter((row) => row.page_id === pageId)
    expect(history).toHaveLength(2)
    expect(history[1]).toMatchObject({ version: 2, author_id: actor.userId, data: documentFor('Edited') })
  })
}

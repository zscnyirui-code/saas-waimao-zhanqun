// C3-06/07/08: voluntary handoff of the same home page, not competing writers.
// Only the session boundary and DB provider are substituted. Real editor actions
// and the history GET use the admin entry against a freshly migrated local PGlite.
import { randomUUID } from 'node:crypto'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { coreRegistry, type PageData } from '@platform/sitespec'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { GET } from '../src/app/api/merchant/pages/[pageId]/saved-versions/route'
import { saveDraftAction } from '../src/app/editor/actions'
import { acquireLockAction, lockStatusAction, releaseLockAction, versionDiffAction, versionHistoryAction } from '../src/app/editor/lifecycle-actions'
import { applyInlineTextEdit } from '../src/editor/inline-edit'
import { createHomeDraft, loadHomeDraft, type PageSession } from '../src/server/pages'

const { session, getDb } = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ requireSession: session, currentSession: session }))
vi.mock('@/server/db', () => ({ getDb }))

let fixture: TestDb
let db: Db
beforeAll(async () => {
  fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  db = createEntryDb(fixture.appDriver, 'admin')
  getDb.mockResolvedValue(db)
}, 120_000)
afterAll(async () => {
  await fixture?.close()
})
afterEach(() => {
  vi.unstubAllGlobals()
})

const originalHeadline = 'Lighting for homes'
const ownerHeadline = 'Lighting for reading rooms'
const originalPrompt = 'Contact us'
const editorPrompt = 'Ask about a reading lamp'

async function storefront() {
  const tenantId = randomUUID()
  const siteId = randomUUID()
  const owner = { tenantId, userId: randomUUID() }
  const editor = { tenantId, userId: randomUUID() }
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
       VALUES ($1,$2,'Lamp Fixture','灯具样例','VN','lighting','1.0','ACTIVE')`,
      [tenantId, 'handoff-' + tenantId.slice(0, 8)],
    )
    await tx.query(`INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,'Lamp Owner'),($3,$4,'Lamp Editor')`, [
      owner.userId,
      owner.userId + '@example.test',
      editor.userId,
      editor.userId + '@example.test',
    ])
    await tx.query(`INSERT INTO membership(tenant_id,user_id,role,status) VALUES ($1,$2,'OWNER','ACTIVE'),($1,$3,'EDITOR','ACTIVE')`, [
      tenantId,
      owner.userId,
      editor.userId,
    ])
    await tx.query(`INSERT INTO site(id,tenant_id,default_locale,locales) VALUES ($1,$2,'en',ARRAY['en'])`, [siteId, tenantId])
  })
  const hero = coreRegistry.get('Hero')
  const form = coreRegistry.get('InquiryForm')
  if (!hero || !form) throw Error('Expected editor blocks')
  const page: PageData = {
    root: { props: { title: 'Lamp studio' } },
    content: [
      { type: 'Hero', props: { ...structuredClone(hero.defaults), id: 'banner', headline: originalHeadline } },
      { type: 'InquiryForm', props: { ...structuredClone(form.defaults), id: 'contact', title: originalPrompt } },
    ],
  }
  const { pageId } = await createHomeDraft(db, owner, siteId, 'en', page)
  return { owner, editor, pageId }
}

it('hands the saved headline to a second editor and preserves both edits in the home draft and version history', async () => {
  const external = vi.fn(() => {
    throw Error('No external requests in this fixture')
  })
  vi.stubGlobal('fetch', external)
  const { owner, editor, pageId } = await storefront()
  async function read(member: PageSession, version: number, headline: string, prompt: string) {
    const result = await loadHomeDraft(db, member, 'en')
    if (result.status !== 'ok' || !result.page) throw Error('Home draft unavailable')
    expect(result).toMatchObject({ pageId, draftVersion: version })
    expect(result.page.content).toMatchObject([
      { type: 'Hero', props: { id: 'banner', headline } },
      { type: 'InquiryForm', props: { id: 'contact', title: prompt } },
    ])
    return { ...result, page: result.page }
  }
  async function takeTurn(member: PageSession) {
    session.mockResolvedValue(member)
    expect(await lockStatusAction(pageId)).toEqual({ ok: true, status: { locked: false } })
    expect(await acquireLockAction(pageId)).toMatchObject({ ok: true, acquired: true, holderUserId: member.userId })
    expect(await lockStatusAction(pageId)).toMatchObject({ ok: true, status: { locked: true, heldByMe: true, holderUserId: member.userId } })
  }

  await takeTurn(owner)
  const one = await read(owner, 1, originalHeadline, originalPrompt)
  const ownerEdit = applyInlineTextEdit(one.page, 'banner', 'headline', ownerHeadline)
  expect(await saveDraftAction(pageId, 'en', one.draftVersion, ownerEdit)).toEqual({ ok: true, draftVersion: 2 })
  expect(await releaseLockAction(pageId)).toEqual({ ok: true, released: true })

  await takeTurn(editor)
  const two = await read(editor, 2, ownerHeadline, originalPrompt)
  const editorEdit = applyInlineTextEdit(two.page, 'contact', 'title', editorPrompt)
  expect(await saveDraftAction(pageId, 'en', two.draftVersion, editorEdit)).toEqual({ ok: true, draftVersion: 3 })
  expect(await releaseLockAction(pageId)).toEqual({ ok: true, released: true })

  session.mockResolvedValue(owner)
  expect(await lockStatusAction(pageId)).toEqual({ ok: true, status: { locked: false } })
  const three = await read(owner, 3, ownerHeadline, editorPrompt)
  async function persisted() {
    return db.asTenant({ ...owner, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const history = await tx.query(
        `SELECT id, version, author_id, data->'locales'->'en' AS page
           FROM page_version WHERE tenant_id=$1 AND page_id=$2 ORDER BY version`,
        [owner.tenantId, pageId],
      )
      const releases = await tx.query('SELECT id FROM site_release WHERE tenant_id=$1', [owner.tenantId])
      expect(releases.rows).toEqual([])
      return history.rows
    })
  }
  const before = await persisted()
  expect(before).toMatchObject([
    { version: 1, author_id: owner.userId, page: one.page },
    { version: 2, author_id: owner.userId, page: two.page },
    { version: 3, author_id: editor.userId, page: three.page },
  ])
  async function compare(fromVersion: number, toVersion: number, block: string, field: string) {
    const result = await versionDiffAction(pageId, fromVersion, toVersion, 'en', 'en')
    expect(result).toMatchObject({
      ok: true,
      diff: {
        fromVersion,
        toVersion,
        locale: 'en',
        addedBlocks: [],
        removedBlocks: [],
        rootChanged: false,
        changedBlocks: [block],
        summaryLines: [expect.stringContaining('(' + block + ') fields: ' + field)],
      },
    })
  }
  await compare(1, 2, 'banner', 'headline')
  await compare(2, 3, 'contact', 'title')
  const history = await versionHistoryAction(pageId)
  if (!history.ok) throw Error('History unavailable')
  expect(history.currentDraftVersion).toBe(3)
  expect(history.versions.map((row) => row.version)).toEqual([3, 2, 1])
  const request = new Request('https://admin.example.test/api/merchant/pages/' + pageId + '/saved-versions')
  const response = await GET(request, { params: Promise.resolve({ pageId }) })
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({ currentDraftVersion: 3, versions: history.versions, nextBefore: null })
  expect(await persisted()).toEqual(before)
  expect(await loadHomeDraft(db, owner, 'en')).toEqual(three)
  expect(external).not.toHaveBeenCalled()
}, 30_000)

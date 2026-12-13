// D1-12 / C3-09 / C3-12：已配置的英文询价表单只编辑标题，保存后盘点和预览必须对应同一份重读的草稿。
// 使用内置合成会话和隔离库，替换会话来源、数据库工厂与界面语言。只检查预览字符串，不执行脚本、不提交表单。
import { randomUUID } from 'node:crypto'
import { createBuiltinAuthAdapter } from '@platform/adapters/auth-storage-edge'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import type { PageData } from '@platform/sitespec'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { GET } from '../src/app/api/merchant/sites/[siteId]/inquiry-form-fields/route'
import { previewAction, saveDraftAction } from '../src/app/editor/actions'
import { applyInlineTextEdit } from '../src/editor/inline-edit'
import { createHomeDraft, loadHomeDraft, type PageSession } from '../src/server/pages'

const { session, getDb } = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession: session, requireSession: session }))
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

let fixture: TestDb
let db: Db
beforeAll(async () => {
  fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  db = createEntryDb(fixture.appDriver, 'admin')
  getDb.mockResolvedValue(db)
}, 120000)
afterAll(async () => {
  await fixture?.close()
})
afterEach(() => {
  vi.unstubAllGlobals()
})

async function merchant() {
  const tenantId = randomUUID(),
    userId = randomUUID(),
    siteId = randomUUID()
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,$2,'Fixture','样例','VN','lighting','1.0','ACTIVE')",
      [tenantId, 'form-' + tenantId.slice(0, 12)],
    )
    await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,'Sample editor')", [userId, userId + '@example.test'])
    await tx.query("INSERT INTO membership(tenant_id,user_id,role,status) VALUES ($1,$2,'EDITOR','ACTIVE')", [tenantId, userId])
    await tx.query("INSERT INTO site(id,tenant_id,default_locale,locales) VALUES ($1,$2,'en',ARRAY['en'])", [siteId, tenantId])
  })
  const actor = { tenantId, userId }
  const auth = createBuiltinAuthAdapter('local')
  const local = await auth.createSession({ ...actor, ttlSec: 3600 })
  session.mockImplementation(() => auth.verifySession(local.tokenHash))
  return { actor, siteId }
}

const blockId = 'saved-inquiry'
const initial = 'Initial heading'
const changed = 'Updated inquiry heading'
const stale = 'Outdated conflicting heading'
const consent = 'Allow use of these details to answer my request.'
const acknowledgement = 'Your sample inquiry was received.'
function page(title: string, extraFields: readonly string[], nested: boolean): PageData {
  const form = {
    type: 'InquiryForm',
    props: { id: blockId, title, extraFields: [...extraFields], submitLabel: 'Request a quote', consentText: consent, successMessage: acknowledgement },
  }
  const section = { type: 'Section', props: { id: 'contact-area', background: 'default', width: 'container', padding: 'normal', children: [form] } }
  return { root: { props: { title: 'Test catalogue' } }, content: [nested ? section : form] }
}
async function read(actor: PageSession, siteId: string, pageId: string, version: number) {
  const saved = await loadHomeDraft(db, actor, 'en')
  expect(saved).toMatchObject({ status: 'ok', siteId, pageId, draftVersion: version })
  if (saved.status !== 'ok' || !saved.page) throw Error('Missing English draft')
  return saved.page
}
async function inventory(siteId: string, pageId: string, draftVersion: number, extraFields: readonly string[]) {
  const path = 'https://admin.example.test/api/merchant/sites/' + siteId + '/inquiry-form-fields?locale=en'
  const response = await GET(new Request(path), { params: Promise.resolve({ siteId }) })
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toMatch(/private.*no-store/i)
  expect(await response.json()).toStrictEqual({
    pages: [{ pageId, draftVersion, scanState: 'CHECKED', forms: [{ blockId, extraFields }] }],
    nextCursor: null,
  })
}

async function preview(saved: PageData, extras: readonly string[]) {
  const result = await previewAction(saved, 'en')
  if (!result.ok) throw Error(result.message)
  // 限定到本次保存的区块与表单，不计入编译器附带的其他站点内容或内联脚本。
  const region = result.html.match(/<section\b[^>]*\bdata-block-id="saved-inquiry"[^>]*>[\s\S]*?<\/section>/)?.[0]
  if (!region) throw Error('Missing inquiry block')
  expect(region).toContain(changed)
  expect(region).not.toContain(initial)
  expect(region).not.toContain(stale)
  const form = region.match(/<form\b[^>]*>[\s\S]*?<\/form>/)?.[0]
  if (!form) throw Error('Missing inquiry form')
  expect(form).toContain('data-success-message="' + acknowledgement + '"')
  expect(form).toContain(consent)
  const fields = Array.from(form.matchAll(/<(input|textarea)\b[^>]*>/g), ([tag, kind]) => ({
    name: tag.match(/\sname="([^"]+)"/)?.[1],
    type: kind === 'textarea' ? kind : tag.match(/\stype="([^"]+)"/)?.[1],
    required: /\srequired(?:[\s=>])/.test(tag),
  }))
  expect(fields).toStrictEqual([
    { name: 'name', type: 'text', required: true },
    { name: 'email', type: 'email', required: true },
    ...extras.map((name) => ({ name, type: name === 'phone' ? 'tel' : 'text', required: false })),
    { name: 'message', type: 'textarea', required: true },
    { name: 'consent', type: 'checkbox', required: true },
  ])
}

it.each([
  { label: '非默认可选字段', extras: ['phone', 'quantity'], nested: false },
  { label: '区段内逆序可选字段', extras: ['quantity', 'phone'], nested: true },
  { label: '不选额外字段', extras: [], nested: false },
])('$label：仅改标题；冲突不覆盖，盘点和预览保留选项与顺序', async ({ extras, nested }) => {
  const network = vi.fn(() => {
    throw Error('Unexpected request')
  })
  vi.stubGlobal('fetch', network)
  const { actor, siteId } = await merchant()
  const { pageId } = await createHomeDraft(db, actor, siteId, 'en', page(initial, extras, nested))
  const original = await read(actor, siteId, pageId, 1)
  expect(original).toStrictEqual(page(initial, extras, nested))
  await inventory(siteId, pageId, 1, extras)
  const edit = (title: string) => applyInlineTextEdit(original, blockId, 'title', title)
  expect(await saveDraftAction(pageId, 'en', 1, edit(changed))).toEqual({ ok: true, draftVersion: 2 })
  expect(await saveDraftAction(pageId, 'en', 1, edit(stale))).toEqual({ ok: false, conflict: true, currentVersion: 2 })

  const saved = await read(actor, siteId, pageId, 2)
  expect(saved).toStrictEqual(page(changed, extras, nested))
  await inventory(siteId, pageId, 2, extras)
  await preview(saved, extras)
  expect(network).not.toHaveBeenCalled()
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const versions = await tx.query("SELECT version,data->'locales'->'en' AS page FROM page_version WHERE page_id=$1 ORDER BY version", [pageId])
    expect(versions.rows).toStrictEqual([
      { version: 1, page: original },
      { version: 2, page: saved },
    ])
    const effects = await tx.query(
      'SELECT (SELECT count(*)::int FROM inquiry) AS inquiries,(SELECT count(*)::int FROM site_release) AS releases,(SELECT count(*)::int FROM workflow_run) AS runs',
    )
    expect(effects.rows).toEqual([{ inquiries: 0, releases: 0, runs: 0 }])
  })
})

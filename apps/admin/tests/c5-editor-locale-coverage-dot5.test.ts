// C5-09 / C3-06: a manually locked translation can itself be the source of another translation.
// Exercise the editor action and a separate viewer's GET. No translator, release or quality report.
import { randomUUID } from 'node:crypto'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { coreRegistry, type PageData } from '@platform/sitespec'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { GET } from '../src/app/api/merchant/pages/[pageId]/locale-coverage/route'
import { saveDraftAction } from '../src/app/editor/actions'
import { createHomeDraft, saveDraft } from '../src/server/pages'

const { getDb, session } = vi.hoisted(() => ({ getDb: vi.fn(), session: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('@/server/session', () => ({ requireSession: session, currentSession: session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

let t: TestDb
beforeAll(async () => {
  t = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  getDb.mockResolvedValue(t.db)
}, 120_000)
afterAll(async () => {
  await t?.close()
})
afterEach(() => {
  vi.unstubAllGlobals()
})

function page(headline: string): PageData {
  const hero = coreRegistry.get('Hero')
  const form = coreRegistry.get('InquiryForm')
  if (!hero || !form) throw new Error('Missing editor fixture blocks')
  return {
    root: { props: { title: 'Sample catalogue' } },
    content: [
      { type: 'Hero', props: { ...structuredClone(hero.defaults), id: 'hero', headline } },
      { type: 'InquiryForm', props: { ...structuredClone(form.defaults), id: 'form' } },
    ],
  }
}

type Source = 'en' | 'zh-CN'
async function seed(source: Source) {
  const tenantId = randomUUID(),
    siteId = randomUUID()
  const editor = { tenantId, userId: randomUUID() }
  const viewer = { tenantId, userId: randomUUID() }
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
      VALUES ($1,$2,'Fixture','样例','VN','lighting','1.0','ACTIVE')`,
      [tenantId, 'c5-' + tenantId.slice(0, 12)],
    )
    await tx.query(`INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,'Editor'),($3,$4,'Viewer')`, [
      editor.userId,
      editor.userId + '@example.test',
      viewer.userId,
      viewer.userId + '@example.test',
    ])
    await tx.query(`INSERT INTO membership(tenant_id,user_id,role,status) VALUES ($1,$2,'EDITOR','ACTIVE'),($1,$3,'VIEWER','ACTIVE')`, [
      tenantId,
      editor.userId,
      viewer.userId,
    ])
    await tx.query(`INSERT INTO site(id,tenant_id,default_locale,locales) VALUES ($1,$2,'en',ARRAY['en','zh-CN','zh-TW'])`, [siteId, tenantId])
  })
  const { pageId } = await createHomeDraft(t.db, editor, siteId, 'en', page('Sample 500'))
  const add = (locale: 'zh-CN' | 'zh-TW', baseVersion: number, headline: string) =>
    saveDraft(t.db, editor, { pageId, locale, baseVersion, data: page(headline), requiredBlockIds: ['form'] })
  expect(await add('zh-CN', 1, '简体人工版 500')).toEqual({ ok: true, draftVersion: 2 })
  expect(await add('zh-TW', 2, '繁體在地版 500')).toEqual({ ok: true, draftVersion: 3 })
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO translation_status(tenant_id,page_id,locale,source_locale,status,source_version_id)
      SELECT tenant_id,page_id,'zh-CN','en','MANUAL_LOCKED',id FROM page_version WHERE page_id=$1 AND version=1`,
      [pageId],
    )
    await tx.query(
      `INSERT INTO translation_status(tenant_id,page_id,locale,source_locale,status,source_version_id)
      SELECT tenant_id,page_id,'zh-TW',$2,'UP_TO_DATE',id FROM page_version WHERE page_id=$1 AND version=$3`,
      [pageId, source, source === 'en' ? 1 : 2],
    )
  })
  return { pageId, editor, viewer, source }
}

type Site = Awaited<ReturnType<typeof seed>>
async function coverage({ pageId, viewer, source }: Site, status: 'UP_TO_DATE' | 'STALE') {
  session.mockResolvedValue(viewer)
  const url = 'https://admin.example.test/api/merchant/pages/' + pageId + '/locale-coverage'
  const response = await GET(new Request(url), { params: Promise.resolve({ pageId }) })
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toMatch(/\bprivate\b/i)
  expect(response.headers.get('cache-control')).toMatch(/\bno-store\b/i)
  expect(await response.json()).toEqual({
    locales: [
      { locale: 'en', enabled: true, hasDraft: true, sourceLocale: null, status: null },
      { locale: 'zh-CN', enabled: true, hasDraft: true, sourceLocale: 'en', status: 'MANUAL_LOCKED' },
      { locale: 'zh-TW', enabled: true, hasDraft: true, sourceLocale: source, status },
    ],
  })
}

function snapshot({ pageId, editor }: Site) {
  return t.db.asTenant({ ...editor, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const draft = (await tx.query('SELECT draft_version,draft_data FROM page WHERE id=$1', [pageId])).rows[0]
    const history = (await tx.query('SELECT id,version,data FROM page_version WHERE page_id=$1 ORDER BY version', [pageId])).rows
    const states = (await tx.query(`SELECT locale,status,source_version_id FROM translation_status WHERE page_id=$1 ORDER BY locale`, [pageId])).rows
    const effects = (
      await tx.query(
        `SELECT (SELECT count(*)::int FROM workflow_run WHERE tenant_id=$1) AS jobs,
      (SELECT count(*)::int FROM site_release WHERE tenant_id=$1) AS releases`,
        [editor.tenantId],
      )
    ).rows
    expect(effects).toEqual([{ jobs: 0, releases: 0 }])
    return { draft, history, states }
  })
}

it.each(['zh-CN', 'en'] as const)('ages only the direct zh-TW translation of %s across an editor conflict and retry', async (source) => {
  const network = vi.fn(() => {
    throw new Error('No external fetch in this fixture')
  })
  vi.stubGlobal('fetch', network)
  const a = await seed(source)
  const b = await seed(source)
  const save = (locale: Source, base: number, headline: string) => {
    session.mockResolvedValue(a.editor)
    return saveDraftAction(a.pageId, locale, base, page(headline))
  }
  const before = await snapshot(a)
  const other = await snapshot(b)
  expect(before.history).toHaveLength(3)
  expect(before.states).toEqual([
    { locale: 'zh-CN', status: 'MANUAL_LOCKED', source_version_id: before.history[0]?.id },
    { locale: 'zh-TW', status: 'UP_TO_DATE', source_version_id: before.history[source === 'en' ? 0 : 1]?.id },
  ])
  await coverage(a, 'UP_TO_DATE')
  expect(await save('en', 3, 'Sample 200')).toEqual({ ok: true, draftVersion: 4 })
  const afterEnglish = source === 'en' ? 'STALE' : 'UP_TO_DATE'
  await coverage(a, afterEnglish)
  const v4 = await snapshot(a)
  const locales = { en: page('Sample 200'), 'zh-CN': page('简体人工版 500'), 'zh-TW': page('繁體在地版 500') }
  expect(v4.draft).toMatchObject({ draft_version: 4, draft_data: { locales } })
  expect(v4.history.slice(0, 3)).toEqual(before.history)
  expect(v4.history[3]?.data).toEqual(v4.draft?.draft_data)

  // A second language editor was still looking at v3. Reject this save, then retry on the new base.
  expect(await save('zh-CN', 3, '简体人工版 200')).toEqual({ ok: false, conflict: true, currentVersion: 4 })
  await coverage(a, afterEnglish)
  expect(await snapshot(a)).toEqual(v4)
  expect(await save('zh-CN', 4, '简体人工版 200')).toEqual({ ok: true, draftVersion: 5 })
  await coverage(a, 'STALE')
  const v5 = await snapshot(a)
  expect(v5.draft).toMatchObject({ draft_version: 5, draft_data: { locales: { ...locales, 'zh-CN': page('简体人工版 200') } } })
  expect(v5.history).toHaveLength(5)
  expect(v5.history.slice(0, 4)).toEqual(v4.history)
  expect(v5.history[4]?.data).toEqual(v5.draft?.draft_data)
  expect(v5.states).toEqual([before.states[0], { ...before.states[1], status: 'STALE' }])
  await coverage(b, 'UP_TO_DATE')
  expect(await snapshot(b)).toEqual(other)
  expect(network.mock.calls.length).toBe(0)
})

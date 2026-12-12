// FU-C3-PUCK-B-LOCALE: exercise the merchant server actions, not the UI locale picker.
import { randomUUID } from 'node:crypto'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { coreRegistry, type PageData } from '@platform/sitespec'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createHomeAction, saveDraftAction } from '../src/app/editor/actions'
import { createHomeDraft } from '../src/server/pages'

const { requireSession, getDb } = vi.hoisted(() => ({ requireSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ requireSession }))
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'zh-CN' }))

let t: TestDb
beforeAll(async () => {
  t = await createTestDb()
  getDb.mockResolvedValue(t.db)
}, 120_000)
afterAll(async () => {
  await t?.close()
})

const draft = (title: string): PageData =>
  ({
    root: { props: { title } },
    content: [{ type: 'InquiryForm', props: { ...coreRegistry.get('InquiryForm')?.defaults, id: 'contact' } }],
  }) as PageData

async function setup(locales: string[]) {
  const tenantId = randomUUID()
  const userId = randomUUID()
  const siteId = randomUUID()
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version) VALUES($1,$2,'Studio','Studio','VN','lighting','1.0')",
      [tenantId, 'lang-' + tenantId.slice(0, 12)],
    )
    await tx.query("INSERT INTO user_account(id,email,display_name) VALUES($1,$2,'Owner')", [userId, userId + '@example.test'])
    await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES($1,$2,'OWNER')", [tenantId, userId])
    await tx.query("INSERT INTO site(id,tenant_id,default_locale,locales) VALUES($1,$2,'en',$3::text[])", [siteId, tenantId, locales])
  })
  const session = { tenantId, userId }
  requireSession.mockResolvedValue(session)
  const snapshot = () =>
    t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const pages = await tx.query<{ draft_version: number; locales: Record<string, PageData> }>(
        "SELECT draft_version, draft_data->'locales' AS locales FROM page WHERE site_id=$1 AND tenant_id=$2",
        [siteId, tenantId],
      )
      const versions = await tx.query<{ version: number; locales: Record<string, PageData> }>(
        "SELECT version, data->'locales' AS locales FROM page_version WHERE tenant_id=$1 ORDER BY version",
        [tenantId],
      )
      return { pages: pages.rows, versions: versions.rows }
    })
  return { siteId, session, snapshot }
}

describe('FU-C3-PUCK-B-LOCALE merchant actions keep the requested site language', () => {
  it('does not create a Simplified Chinese page for a Traditional Chinese request on an English + Simplified Chinese site', async () => {
    const f = await setup(['en', 'zh-CN'])
    const result = await createHomeAction(f.siteId, 'zh-TW')
    expect(result.ok).toBe(false)
    expect(await f.snapshot()).toEqual({ pages: [], versions: [] })
  })

  it('does not substitute another language when the site enables zh-TW but the sample template has no matching variant', async () => {
    const f = await setup(['en', 'zh-CN', 'zh-TW'])
    const result = await createHomeAction(f.siteId, 'zh-TW')
    expect(result.ok).toBe(false)
    expect(await f.snapshot()).toEqual({ pages: [], versions: [] })
  })

  it('does not store a disabled language in the active admin language', async () => {
    const f = await setup(['en', 'zh-CN'])
    const { pageId } = await createHomeDraft(t.db, f.session, f.siteId, 'en', draft('Home'))
    const before = await f.snapshot()
    const result = await saveDraftAction(pageId, 'zh-TW', 1, draft('聯絡我們'))
    expect(result.ok).toBe(false)
    expect(await f.snapshot()).toEqual(before)
  })

  it('saves an enabled Traditional Chinese draft under zh-TW without touching the existing English page', async () => {
    const f = await setup(['en', 'zh-CN', 'zh-TW'])
    const { pageId } = await createHomeDraft(t.db, f.session, f.siteId, 'en', draft('Home'))
    const before = await f.snapshot()
    expect(await saveDraftAction(pageId, 'zh-TW', 1, draft('聯絡我們'))).toEqual({ ok: true, draftVersion: 2 })
    const saved = await f.snapshot()
    expect(saved.pages).toHaveLength(1)
    expect(saved.versions).toHaveLength(2)
    expect(saved.versions[0]).toEqual(before.versions[0])
    const doc = saved.pages[0]?.locales
    expect(Object.keys(doc ?? {}).sort()).toEqual(['en', 'zh-TW'])
    expect(doc?.en).toEqual(before.pages[0]?.locales.en)
    expect(doc?.['zh-TW']?.root.props.title).toBe('聯絡我們')
    expect(saved.versions[1]?.locales).toEqual(doc)
  })

  for (const locale of ['en', 'zh-CN'] as const) {
    it('retains ordinary sample creation in ' + locale, async () => {
      const f = await setup(['en', 'zh-CN'])
      expect(await createHomeAction(f.siteId, locale)).toEqual({ ok: true })
      const first = await f.snapshot()
      expect(first.pages).toHaveLength(1)
      expect(first.versions).toHaveLength(1)
      expect(Object.keys(first.pages[0]?.locales ?? {})).toEqual([locale])
      expect(first.pages[0]?.locales).toEqual(first.versions[0]?.locales)
    })
  }
})

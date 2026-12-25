// C5-05：存下的译文记为最新；原文改了标为过期并在“网站语言”页看得到；重新保存后回到最新。真实迁移、真实保存入口。
import { createTestDb, type TestDb } from '@platform/db/testing'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { demoHomePage } from '../src/app/editor/demo-page'
import LanguagesPage from '../src/app/site/languages/page'
import { createHomeDraft, loadHomeDraft, saveDraft } from '../src/server/pages'
import { loadSiteTranslation, savePageTranslation, setSecondLocale } from '../src/server/site-translation'

const mocks = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session, requireSession: mocks.session }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))

let tdb: TestDb
const owner = { tenantId: '', userId: '' }
const outsider = { tenantId: '', userId: '' }
let siteId = ''

async function sql<T extends Record<string, unknown>>(text: string, params: readonly unknown[] = []): Promise<T[]> {
  return tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(text, [...params])).rows
  })
}
const id = async (text: string, params: readonly unknown[] = []): Promise<string> => String((await sql<{ id: string }>(text, params))[0]?.id)

async function seed(slug: string, who: typeof owner) {
  who.tenantId = await id(
    `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ($1, 'Lumen Export Co Ltd', '流明出口', 'CN', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
    [slug],
  )
  who.userId = await id('INSERT INTO user_account (email, display_name) VALUES ($1, $2) RETURNING id', [`${slug}@example.test`, 'Owner'])
  await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [who.tenantId, who.userId])
  return id("INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'en', ARRAY['en']) RETURNING id", [who.tenantId])
}

beforeAll(async () => {
  tdb = await createTestDb()
  siteId = await seed('lumen-tr', owner)
  await seed('other-tr', outsider)
  const db = createEntryDb(tdb.appDriver, 'admin')
  mocks.getDb.mockResolvedValue(db)
  mocks.session.mockResolvedValue(owner)
  await createHomeDraft(db, owner, siteId, 'en', demoHomePage('en'))
}, 120_000)

afterAll(async () => {
  await tdb?.close()
})

describe('C5-05 translation status', () => {
  it('records a saved translation, marks it stale when the source changes, and clears it on the next save', async () => {
    const db = await mocks.getDb()
    await setSecondLocale(db, owner, 'zh-TW')
    const home = (await loadSiteTranslation(db, owner))?.pages[0]
    const save = () =>
      savePageTranslation(db, owner, {
        pageKey: home?.key ?? '',
        values: Object.fromEntries((home?.strings ?? []).map((s) => [s.key, '譯文'])),
      })
    const status = () => sql('SELECT locale, source_locale, status FROM translation_status WHERE tenant_id = $1', [owner.tenantId])
    expect(await save()).toEqual({ ok: true })
    expect(await status()).toEqual([{ locale: 'zh-TW', source_locale: 'en', status: 'UP_TO_DATE' }])

    const source = await loadHomeDraft(db, owner, 'en')
    if (source.status !== 'ok' || !source.page) throw new Error('no home')
    const changed = structuredClone(source.page)
    changed.root.props.title = 'A new title'
    const saved = await saveDraft(db, owner, { pageId: source.pageId, locale: 'en', baseVersion: source.draftVersion, data: changed, requiredBlockIds: [] })
    expect(saved).toEqual(expect.objectContaining({ ok: true }))
    expect((await loadSiteTranslation(db, owner))?.pages[0]).toMatchObject({ stale: true })
    expect(renderToStaticMarkup(await LanguagesPage({}))).toContain('Out of date')
    expect(await loadSiteTranslation(db, outsider)).toMatchObject({ pages: [] })

    expect(await save()).toEqual({ ok: true })
    expect(await status()).toEqual([{ locale: 'zh-TW', source_locale: 'en', status: 'UP_TO_DATE' }])
    expect((await loadSiteTranslation(db, owner))?.pages[0]).toMatchObject({ stale: false })
  })
})

// C5-05 / C3-15 on an Arabic site: the "Site languages" page offers Arabic, so an Arabic translation must also be
// shown as out of date once its original changes. Real migrations, real save entries.
import { createTestDb, type TestDb } from '@platform/db/testing'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { updateLivePageMeta } from '../src/app/api/seo/_lib/live-page-meta'
import { demoHomePage } from '../src/app/editor/demo-page'
import LanguagesPage from '../src/app/site/languages/page'
import { createHomeDraft, loadHomeDraft, saveDraft } from '../src/server/pages'
import { loadSiteTranslation, savePageTranslation, setSecondLocale } from '../src/server/site-translation'

const mocks = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session, requireSession: mocks.session }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }), headers: async () => new Headers() }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))

const AR = 'نص عربي'
let tdb: TestDb
let db: ReturnType<typeof createEntryDb>

async function sql<T extends Record<string, unknown>>(text: string, params: readonly unknown[] = []): Promise<T[]> {
  return tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(text, [...params])).rows
  })
}
const id = async (text: string, params: readonly unknown[] = []): Promise<string> => String((await sql<{ id: string }>(text, params))[0]?.id)

/** A workspace whose English home page has a saved Arabic translation. */
async function arabicSite(slug: string) {
  const tenantId = await id(
    `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ($1, 'Lumen Export Co Ltd', '流明出口', 'CN', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
    [slug],
  )
  const userId = await id('INSERT INTO user_account (email, display_name) VALUES ($1, $2) RETURNING id', [`${slug}@example.test`, 'Owner'])
  await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [tenantId, userId])
  const siteId = await id("INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'en', ARRAY['en']) RETURNING id", [tenantId])
  const session = { tenantId, userId }
  await createHomeDraft(db, session, siteId, 'en', demoHomePage('en'))
  await setSecondLocale(db, session, 'ar')
  await translate(session)
  return session
}
type Session = Awaited<ReturnType<typeof arabicSite>>

async function translate(session: Session) {
  const home = (await loadSiteTranslation(db, session))?.pages[0]
  const values = Object.fromEntries((home?.strings ?? []).map((s) => [s.key, AR]))
  expect(await savePageTranslation(db, session, { pageKey: home?.key ?? '', values })).toEqual({ ok: true })
}
const homeOf = async (session: Session) => (await loadSiteTranslation(db, session))?.pages[0]
async function englishDraft(session: Session) {
  const draft = await loadHomeDraft(db, session, 'en')
  if (draft.status !== 'ok' || !draft.page) throw new Error('no English home page')
  return { ...draft, page: draft.page }
}
async function saveEnglishTitle(session: Session, title: string) {
  const draft = await englishDraft(session)
  const page = structuredClone(draft.page)
  page.root.props.title = title
  const saved = await saveDraft(db, session, { pageId: draft.pageId, locale: 'en', baseVersion: draft.draftVersion, data: page, requiredBlockIds: [] })
  expect(saved).toMatchObject({ ok: true })
}
async function languagesScreen(session: Session): Promise<string> {
  mocks.session.mockResolvedValue(session)
  return renderToStaticMarkup(await LanguagesPage({}))
}

beforeAll(async () => {
  tdb = await createTestDb()
  db = createEntryDb(tdb.appDriver, 'admin')
  mocks.getDb.mockResolvedValue(db)
}, 120_000)
afterAll(async () => {
  await tdb?.close()
})

describe('C5-05 out-of-date Arabic translations', () => {
  it('is up to date after saving, out of date after the English page changes, and up to date again after checking it', async () => {
    const session = await arabicSite('ar-stale')
    const other = await arabicSite('ar-other')
    expect(await homeOf(session)).toMatchObject({ hasTarget: true, stale: false })
    expect(await languagesScreen(session)).not.toContain('Out of date')

    await saveEnglishTitle(session, 'New range for 2027')
    expect(await homeOf(session)).toMatchObject({ hasTarget: true, stale: true })
    expect(await languagesScreen(session)).toContain('Out of date: the original text changed.')
    // the translated words stay as the merchant typed them
    expect((await homeOf(session))?.strings.every((s) => s.target === AR)).toBe(true)

    // another workspace is untouched
    expect(await homeOf(other)).toMatchObject({ hasTarget: true, stale: false })
    expect(await languagesScreen(other)).not.toContain('Out of date')

    await translate(session)
    expect(await homeOf(session)).toMatchObject({ stale: false })
    expect(await sql('SELECT locale, source_locale, status FROM translation_status WHERE tenant_id = $1', [session.tenantId])).toEqual([
      { locale: 'ar', source_locale: 'en', status: 'UP_TO_DATE' },
    ])
  }, 60_000)

  it('is out of date after the page title is changed on the search settings page', async () => {
    const session = await arabicSite('ar-seo')
    const draft = await englishDraft(session)
    await updateLivePageMeta(db, session, draft.pageId, {
      expectedVersion: draft.draftVersion,
      title: 'Lamps for hotels',
      description: 'Changed on the search settings page',
      ogImageRef: '',
      noindex: false,
    })
    expect(await homeOf(session)).toMatchObject({ hasTarget: true, stale: true })
  }, 60_000)

  it('stays up to date when the English page is saved without a change', async () => {
    const session = await arabicSite('ar-same')
    const draft = await englishDraft(session)
    const same = { pageId: draft.pageId, locale: 'en' as const, baseVersion: draft.draftVersion, data: draft.page, requiredBlockIds: [] }
    expect(await saveDraft(db, session, same)).toMatchObject({ ok: true })
    expect(await homeOf(session)).toMatchObject({ stale: false })
  }, 60_000)
})

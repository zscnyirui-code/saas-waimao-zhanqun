// Preview and saving, on the server: a page that was saved a moment ago is the one the preview shows, "Save draft" of a
// previewed page leaves a version that stays, and a clearing that fails takes nothing with it. Real actions, real migrations
// (PGlite with row level security), the real compiler.
import { randomUUID } from 'node:crypto'
import type { PageData } from '@platform/sitespec'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const env = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { previewAction, saveDraftAction } from '@/app/editor/actions'
import { previewLinkAction } from '@/app/editor/preview-actions'
import { resetDefaultStorefrontPublishBundle } from '@/server/merchant-site-compile'
import { generateOnboardingDraft } from '@/server/onboarding-generate'

let tdb: TestDb
let db: ReturnType<typeof createEntryDb>

beforeAll(async () => {
  tdb = await createTestDb()
  db = createEntryDb(tdb.appDriver, 'admin')
  env.getDb.mockResolvedValue(db)
  resetDefaultStorefrontPublishBundle()
}, 120_000)
afterAll(async () => {
  resetDefaultStorefrontPublishBundle()
  await tdb?.close()
})
afterEach(() => vi.restoreAllMocks())

const platform = async <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(sql, params)).rows
  })

async function openShop(slug: string) {
  const session = { tenantId: randomUUID(), userId: randomUUID() }
  await platform(
    `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ($1, $2, 'Kept Lighting', 'Kept Lighting', 'MY', 'lighting', '1.0', 'ACTIVE')`,
    [session.tenantId, slug],
  )
  await platform("INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, 'Owner')", [session.userId, `owner@${slug}.test`])
  await platform("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [session.tenantId, session.userId])
  await platform('INSERT INTO company_profile (tenant_id) VALUES ($1)', [session.tenantId])
  env.session = session
  await generateOnboardingDraft(db, session, { scheme: 'A', theme: 'technical', builtinThemeId: 'lighting-industrial', locale: 'en' })
  const load = async (route: string) => {
    const [row] = await platform<{ id: string; v: number; doc: PageData }>(
      "SELECT id, draft_version AS v, draft_data -> 'locales' -> 'en' AS doc FROM page WHERE tenant_id = $1 AND route = $2",
      [session.tenantId, route],
    )
    if (!row) throw new Error(`no page at ${route}`)
    return { ...row }
  }
  return { session, load }
}
type Page = Awaited<ReturnType<Awaited<ReturnType<typeof openShop>>['load']>>

/** The page with a sentence of its own in front of everything else */
const saying = (page: Page, words: string): PageData => {
  const doc = structuredClone(page.doc)
  doc.content = [
    { type: 'RichText', props: { id: 'said-first', _v: 1, width: 'normal', content: { blocks: [{ type: 'p', children: [{ text: words }] }] } } },
    ...doc.content.filter((block) => block.props.id !== 'said-first'),
  ] as PageData['content']
  return doc
}
async function save(page: Page, doc: PageData, forPreview?: true) {
  const saved = await (forPreview ? saveDraftAction(page.id, 'en', page.v, doc, true) : saveDraftAction(page.id, 'en', page.v, doc))
  if (!saved.ok) throw new Error(JSON.stringify(saved))
  page.v = saved.draftVersion
  return saved.draftVersion
}
const stored = async (page: Page) =>
  (await platform<{ version: number; p: boolean }>('SELECT version, for_preview AS p FROM page_version WHERE page_id = $1 ORDER BY version', [page.id])).map(
    (row) => `${row.version}${row.p ? 'p' : ''}`,
  )
const wordsOf = async (page: Page, version: number) =>
  JSON.stringify((await platform<{ data: unknown }>('SELECT data FROM page_version WHERE page_id = $1 AND version = $2', [page.id, version]))[0]?.data ?? null)
/** whether a page has these words; a failure does not print the page */
const shows = (html: string, words: string) => html.includes(words)
const draftOf = async (page: Page) => (await platform<{ v: number }>('SELECT draft_version AS v FROM page WHERE id = $1', [page.id]))[0]?.v

it('shows another page as it was saved last, however short ago the preview was opened', async () => {
  const shop = await openShop('fresh-other-page')
  const home = await shop.load('/')
  const contact = await shop.load('/contact')
  const opened = await save(home, saying(home, 'Home as it was previewed'), true)
  await save(contact, saying(contact, 'Contact page before the change'))
  const follow = async (address: string) => {
    const page = await previewLinkAction({ pageId: home.id, version: opened, locale: 'en', overrides: {}, address })
    if (!page.ok) throw new Error(page.reason)
    return page.html
  }
  expect(shows(await follow('/contact'), 'Contact page before the change'), 'Contact page before the change').toBe(true)

  await save(contact, saying(contact, 'Contact page after the change'))
  const after = await follow('/contact')
  expect(shows(after, 'Contact page after the change'), 'Contact page after the change').toBe(true)
  expect(shows(after, 'Contact page before the change')).toBe(false)

  // a second change right behind the first one, stored by its own Preview button
  await save(contact, saying(contact, 'Contact page changed once more'), true)
  expect(shows(await follow('/contact'), 'Contact page changed once more'), 'Contact page changed once more').toBe(true)

  // the previewed page itself stays the version that the preview names
  await save(home, saying(home, 'Home after the preview'))
  const homeAgain = await follow('/')
  expect(shows(homeAgain, 'Home as it was previewed'), 'Home as it was previewed').toBe(true)
  expect(shows(homeAgain, 'Home after the preview')).toBe(false)
}, 90_000)

it('"Save draft" of the previewed page leaves an ordinary version that clearing never takes', async () => {
  const shop = await openShop('save-after-preview')
  const home = await shop.load('/')
  const start = await stored(home)
  const doc = saying(home, 'The words the merchant saved')
  const previewed = await save(home, doc, true)
  expect(await stored(home)).toEqual([...start, `${previewed}p`])

  const kept = await save(home, doc)
  expect(kept).toBe(previewed + 1)
  expect(await wordsOf(home, kept)).toContain('The words the merchant saved')
  expect(await stored(home)).toEqual([...start, `${previewed}p`, String(kept)])
  expect(await draftOf(home)).toBe(kept)

  for (let n = 1; n <= 7; n++) await save(home, saying(home, `Preview ${n}`), true)
  await tdb.admin.transaction(async (tx) => {
    await tx.query('ALTER TABLE page_version DISABLE TRIGGER page_version_immutable')
    await tx.query('ALTER TABLE page_version NO FORCE ROW LEVEL SECURITY')
    await tx.query("UPDATE page_version SET created_at = created_at - interval '30 days' WHERE page_id = $1", [home.id])
    await tx.query('ALTER TABLE page_version FORCE ROW LEVEL SECURITY')
    await tx.query('ALTER TABLE page_version ENABLE TRIGGER page_version_immutable')
  })
  await db.asTenant({ ...shop.session, actor: 'MEMBER' }, (tx) => tx.query('SELECT c3_clear_preview_versions()'))
  const left = await stored(home)
  expect(left).toEqual([...start, String(kept), `${home.v}p`])
  expect(await wordsOf(home, kept)).toContain('The words the merchant saved')
}, 90_000)

it('a change after that save is a version of its own, and an old base is still a conflict', async () => {
  const shop = await openShop('save-then-change')
  const home = await shop.load('/')
  const doc = saying(home, 'First words')
  await save(home, doc, true)
  const kept = await save(home, doc)
  const next = await save(home, saying(home, 'Second words'))
  expect(next).toBe(kept + 1)
  expect(await wordsOf(home, next)).toContain('Second words')
  // someone who still has the earlier version open gets no silent "saved"
  expect(await saveDraftAction(home.id, 'en', kept, doc)).toEqual({ ok: false, conflict: true, currentVersion: next })
  // back to the first words is a change as well
  const back = await save(home, doc)
  expect(back).toBe(next + 1)
  expect(await wordsOf(home, back)).toContain('First words')
}, 60_000)

it('keeps the save when clearing old previews fails, reports the failure, and clears them with a later save', async () => {
  const shop = await openShop('clearing-fails')
  const home = await shop.load('/')
  const start = await stored(home)
  const previews: number[] = []
  for (let n = 1; n <= 5; n++) previews.push(await save(home, saying(home, `Preview ${n}`), true))
  const [rule] = await platform<{ def: string }>("SELECT pg_get_functiondef('c3_clear_preview_versions'::regproc) AS def")
  const replaceRule = (sql: string) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('GRANT CREATE ON SCHEMA public TO app_platform')
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(sql)
      await tx.query('RESET ROLE')
      await tx.query('REVOKE CREATE ON SCHEMA public FROM app_platform')
    })
  await replaceRule(`CREATE OR REPLACE FUNCTION c3_clear_preview_versions() RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
    AS $$ BEGIN RAISE EXCEPTION 'clearing is broken today' USING ERRCODE = '23503'; END $$`)
  const said: string[] = []
  const hear = (...words: unknown[]) => void said.push(words.map((w) => (w instanceof Error ? w.message : String(w))).join(' '))
  vi.spyOn(console, 'error').mockImplementation(hear)
  vi.spyOn(console, 'warn').mockImplementation(hear)
  let saved: Awaited<ReturnType<typeof saveDraftAction>>
  let savedForPreview: Awaited<ReturnType<typeof saveDraftAction>>
  try {
    saved = await saveDraftAction(home.id, 'en', home.v, saying(home, 'Words that must not be lost'))
    savedForPreview = await saveDraftAction(home.id, 'en', home.v + 1, saying(home, 'Previewed words that must not be lost'), true)
  } finally {
    await replaceRule(rule?.def as string)
  }
  expect(saved).toEqual({ ok: true, draftVersion: home.v + 1 })
  expect(savedForPreview).toEqual({ ok: true, draftVersion: home.v + 2 })
  expect(await wordsOf(home, home.v + 1)).toContain('Words that must not be lost')
  expect(await wordsOf(home, home.v + 2)).toContain('Previewed words that must not be lost')
  expect(await draftOf(home)).toBe(home.v + 2)
  // not in silence: whoever runs the server can see it
  expect(said.join('\n')).toContain('clearing is broken today')

  const ordinary = home.v + 1
  const sixth = home.v + 2
  home.v = sixth
  const last = await save(home, saying(home, 'Seventh preview'), true)
  expect(await stored(home)).toEqual([...start, ...previews.slice(2).map((v) => `${v}p`), String(ordinary), `${sixth}p`, `${last}p`])
}, 90_000)

it('a preview of the draft that is stored already draws it and stores nothing', async () => {
  const shop = await openShop('preview-stores-once')
  const home = await shop.load('/')
  const kept = await save(home, saying(home, 'Stored and shown'))
  const before = await stored(home)
  const seen = await previewAction(saying(home, 'On the canvas only'), 'en', {}, home.id, kept)
  if (!seen.ok) throw new Error(seen.message)
  expect(shows(seen.html, 'Stored and shown'), 'Stored and shown').toBe(true)
  expect(await stored(home)).toEqual(before)
}, 60_000)

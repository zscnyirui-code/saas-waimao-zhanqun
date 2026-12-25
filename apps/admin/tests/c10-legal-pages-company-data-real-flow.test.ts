// C10-01 / B3: the default legal pages follow the stored company data. Real migrations, `admin` entry, real draft
// generation, real brand form and translation saves, real publish to disk; every check reads the published files.
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import type { PageData } from '@platform/sitespec'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { demoHomePage } from '@/app/editor/demo-page'
import { executeEditorAtomicPublish } from '@/app/editor/static-root-publish'
import { saveBrandProfile } from '@/server/company-profile-settings'
import { replaceSitePageDraftInTx } from '@/server/editor-lifecycle'
import { buildDefaultCompliancePage, resetDefaultStorefrontPublishBundle } from '@/server/merchant-site-compile'
import { generateOnboardingDraft, starterHomePage } from '@/server/onboarding-generate'
import { createHomeDraft, loadHomeDraft } from '@/server/pages'
import type { AdminSession } from '@/server/session'
import { loadSiteTranslation, savePageTranslation, setSecondLocale } from '@/server/site-translation'
import { createEntryDb } from '../../../packages/db/src/connect.ts'

const mocks = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session, requireSession: mocks.session }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }), headers: async () => new Headers() }))

/** GENERATED: setup stored the legal pages. HOME_ONLY: only a home page is stored, publishing fills in the rest. */
type Start = 'GENERATED' | 'HOME_ONLY'
type Workspace = { readonly session: AdminSession; readonly siteId: string; readonly name: string }

const LEGAL_PAGES = ['privacy/index.html', 'terms/index.html']
const PLACEHOLDER = /operator of this website|本网站运营方|本網站營運方/i
const LONG_NAME = 'Northern Harbour International Commercial and Industrial Lighting Equipment Manufacturing and Export Trading Company Lim'

let tdb: TestDb
let db: Db
let root: string

const asPlatform = <T>(sql: string, params: unknown[] = []) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(sql, params)).rows
  })

async function workspace(slug: string, name: string, start: Start): Promise<Workspace> {
  await asPlatform(
    `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES ($1, $2, $2, 'MY', 'lighting', '1.0', 'ACTIVE')`,
    [slug, name],
  )
  await asPlatform('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [`${slug}@x.test`])
  const [session] = await asPlatform<AdminSession>(
    `INSERT INTO membership (tenant_id, user_id, role, status) SELECT t.id, u.id, 'OWNER', 'ACTIVE' FROM tenant t, user_account u
      WHERE t.slug = $1 AND u.email = $2 RETURNING tenant_id AS "tenantId", user_id AS "userId"`,
    [slug, `${slug}@x.test`],
  )
  if (!session) throw new Error('no session')
  const [site] = await asPlatform<{ id: string }>(`INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'en', ARRAY['en']) RETURNING id`, [
    session.tenantId,
  ])
  const w = { session, siteId: String(site?.id), name }
  if (start === 'HOME_ONLY') await createHomeDraft(db, session, w.siteId, 'en', demoHomePage('en'))
  return w
}

const generate = (w: Workspace) =>
  generateOnboardingDraft(db, w.session, { scheme: 'A', theme: 'technical', builtinThemeId: 'lighting-industrial', locale: 'en' })

/** The company profile form as the merchant saves it. */
const saveEmail = (w: Workspace, contactEmail: string, shown: 'public' | 'private') =>
  saveBrandProfile(db, w.session, {
    locale: 'en',
    profile: {
      legalName: w.name,
      displayName: '',
      companyStory: '',
      contactPhone: '',
      contactEmail,
      factoryAddress: '',
      primaryColor: '#0f4c81',
      onPrimaryColor: '#ffffff',
      fonts: { heading: 'inter', body: 'inter' },
    },
    visibility: { contactEmail: shown },
    expectedStoryRevision: null,
  })

/** Presses publish in the editor and returns every text file buyers can now load. */
async function publish(w: Workspace): Promise<Map<string, string>> {
  mocks.session.mockResolvedValue(w.session)
  const home = await loadHomeDraft(db, w.session, 'en')
  if (home.status !== 'ok' || !home.page) throw new Error('no home page')
  const result = await executeEditorAtomicPublish(home.page, 'en', {
    hasExplicitTarget: true,
    target: { siteId: w.siteId, pageId: home.pageId, expectedDraftVersion: home.draftVersion },
  })
  expect(result).toMatchObject({ ok: true })
  const [live] = await asPlatform<{ id: string }>('SELECT current_release_id AS id FROM site WHERE id = $1', [w.siteId])
  const dir = path.join(root, 'objects', 'releases', w.session.tenantId, String(live?.id))
  const files = new Map<string, string>()
  for (const name of await readdir(dir, { recursive: true })) {
    if (/\.(html|js|json|xml|txt|css)$/.test(name) && !name.endsWith('.__meta__.json')) files.set(name, await readFile(path.join(dir, name), 'utf8'))
  }
  for (const page of ['index.html', 'contact/index.html', 'privacy-center/index.html', ...LEGAL_PAGES]) expect([...files.keys()]).toContain(page)
  return files
}

const pagesWith = (files: Map<string, string>, text: string) => [...files].filter(([, body]) => body.toLowerCase().includes(text)).map(([name]) => name)

/** Visible text between the page's header and footer, where a cut site title does not count. */
function mainText(files: Map<string, string>, file: string): string {
  const main = /<main\b[^>]*>([\s\S]*?)<\/main>/.exec(files.get(file) ?? '')?.[1]
  expect(main, `${file} has a main part`).toBeTruthy()
  return String(main)
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/g, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
}

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'c10-legal-'))
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('STOREFRONT_STATIC_ROOT', root)
  resetDefaultStorefrontPublishBundle()
  tdb = await createTestDb()
  db = createEntryDb(tdb.appDriver, 'admin')
  mocks.getDb.mockResolvedValue(db)
}, 120_000)

afterAll(async () => {
  vi.unstubAllEnvs()
  resetDefaultStorefrontPublishBundle()
  await tdb?.close()
  await rm(root, { recursive: true, force: true })
})

describe('company email on the published site', () => {
  it.each<Start>(['GENERATED', 'HOME_ONLY'])(
    'leaves every page when hidden and returns when public again (%s)',
    async (start) => {
      const tag = start === 'GENERATED' ? 'gen' : 'home'
      const email = `sales@${tag}-seller.example.test`
      const otherEmail = `sales@${tag}-other.example.test`
      const w = await workspace(`mail-${tag}`, `Mail ${tag} Lighting Ltd`, start)
      const other = await workspace(`mail-${tag}-other`, `Other ${tag} Lighting Ltd`, start)
      await saveEmail(w, email, 'public')
      await saveEmail(other, otherEmail, 'public')
      if (start === 'GENERATED') {
        await generate(w)
        await generate(other)
      }

      const first = await publish(w)
      expect(pagesWith(first, email)).toEqual(expect.arrayContaining(LEGAL_PAGES))
      expect(pagesWith(first, otherEmail)).toEqual([])

      await saveEmail(w, email, 'private')
      expect(pagesWith(await publish(w), email)).toEqual([])
      // the second workspace did not hide its address
      const theirs = await publish(other)
      expect(pagesWith(theirs, otherEmail)).toEqual(expect.arrayContaining(LEGAL_PAGES))
      expect(pagesWith(theirs, email)).toEqual([])

      await saveEmail(w, email, 'public')
      expect(pagesWith(await publish(w), email)).toEqual(expect.arrayContaining(LEGAL_PAGES))
    },
    120_000,
  )

  it("keeps a merchant's own legal text when publishing again, also after the email was hidden", async () => {
    const email = 'sales@own-text.example.test'
    const own = 'Our counsel wrote this paragraph for buyers of our street lights.'
    const w = await workspace('own-text', 'Own Text Lighting Ltd', 'GENERATED')
    await saveEmail(w, email, 'public')
    await generate(w)
    const stored = await asPlatform<{ id: string; page: PageData }>(
      `SELECT id, draft_data -> 'locales' -> 'en' AS page FROM page WHERE tenant_id = $1 AND page_type IN ('PRIVACY', 'TERMS')`,
      [w.session.tenantId],
    )
    expect(stored).toHaveLength(2)
    for (const { id, page } of stored) {
      const body = {
        type: 'RichText',
        props: { id: 'own-legal-text', _v: 1, width: 'normal', content: { blocks: [{ type: 'p', children: [{ text: own }] }] } },
      }
      await db.asTenant({ ...w.session, actor: 'MEMBER' }, (tx) =>
        replaceSitePageDraftInTx(tx, w.session, { pageId: id, locale: 'en', page: { root: page.root, content: [body] } as PageData }),
      )
    }

    for (const shown of ['public', 'private', 'public'] as const) {
      await saveEmail(w, email, shown)
      const files = await publish(w)
      for (const file of LEGAL_PAGES) {
        expect(mainText(files, file), `${file}, email ${shown}`).toContain(own)
        expect(mainText(files, file), `${file}, email ${shown}`).not.toMatch(/standard template|operated by/i)
      }
    }
  }, 120_000)
})

describe('translating the privacy page of a site that never stored one', () => {
  it('offers and keeps the registered company name, for each workspace its own', async () => {
    const a = await workspace('tr-a', 'Lumen Export Company Ltd', 'HOME_ONLY')
    const b = await workspace('tr-b', 'Solar Harbour Trading Ltd', 'HOME_ONLY')
    const email = 'sales@tr-a.example.test'
    await saveEmail(a, email, 'public')

    for (const w of [a, b]) {
      await setSecondLocale(db, w.session, 'ar')
      const pages = (await loadSiteTranslation(db, w.session))?.pages ?? []
      const privacy = pages.find((p) => p.type === 'PRIVACY')
      expect(privacy?.key, 'not stored yet').toBe('PRIVACY')
      const result = await savePageTranslation(db, w.session, {
        pageKey: 'PRIVACY',
        values: Object.fromEntries((privacy?.strings ?? []).map((s) => [s.key, 'نص عربي للموقع'.slice(0, s.maxLength)])),
      })
      expect(result).toEqual({ ok: true })
      const text = mainText(await publish(w), 'privacy/index.html')
      expect.soft(text).toContain(`operated by ${w.name}`)
      expect.soft(text).not.toContain(w === a ? b.name : a.name)
      expect.soft(text).not.toMatch(PLACEHOLDER)
      const offered = pages.flatMap((p) => p.strings.map((s) => s.source))
      expect.soft(offered.filter((s) => PLACEHOLDER.test(s))).toEqual([])
      expect.soft(offered.some((s) => s.includes(`operated by ${w.name}`))).toBe(true)
    }

    // the page stored by that save must not hold on to an address that is hidden later
    await saveEmail(a, email, 'private')
    expect.soft(pagesWith(await publish(a), email)).toEqual([])
  }, 120_000)

  it('fills in no placeholder when the second language has built-in legal pages', async () => {
    const w = await workspace('tr-zh', 'Built In Lighting Ltd', 'HOME_ONLY')
    await setSecondLocale(db, w.session, 'zh-CN')
    const strings = (await loadSiteTranslation(db, w.session))?.pages.filter((p) => p.type === 'PRIVACY' || p.type === 'TERMS').flatMap((p) => p.strings) ?? []
    expect(strings.length).toBeGreaterThan(10)
    expect(strings.flatMap((s) => [s.source, s.target]).filter((s) => PLACEHOLDER.test(s))).toEqual([])
    expect(strings.some((s) => s.target.includes(w.name))).toBe(true)
  }, 60_000)
})

describe('unusual registered names', () => {
  it.each<Start>(['GENERATED', 'HOME_ONLY'])(
    'shows a name of 120 characters uncut on the legal pages (%s)',
    async (start) => {
      expect(LONG_NAME).toHaveLength(120)
      const w = await workspace(`long-${start === 'GENERATED' ? 'gen' : 'home'}`, LONG_NAME, start)
      if (start === 'GENERATED') await generate(w)
      const files = await publish(w)
      const pages = [...LEGAL_PAGES, 'privacy-center/index.html']
      expect(pages.filter((file) => !mainText(files, file).includes(LONG_NAME))).toEqual([])
    },
    120_000,
  )

  it.each<Start>(['GENERATED', 'HOME_ONLY'])(
    'generates and publishes for a name with angle brackets (%s)',
    async (start) => {
      const w = await workspace(`angle-${start === 'GENERATED' ? 'gen' : 'home'}`, 'Bright <Lighting> Export Ltd', start)
      if (start === 'GENERATED') await generate(w)
      const files = await publish(w)
      for (const file of LEGAL_PAGES) expect(mainText(files, file)).toMatch(/operated by Bright .*Lighting.* Export Ltd/)
      expect(pagesWith(files, '<lighting>')).toEqual([])
    },
    120_000,
  )
})

type Shown = 'public' | 'private'

/** The company profile form with the names a merchant typed there. */
const saveNames = (w: Workspace, names: { legalName?: string; displayName?: string }, shown: Shown = 'public') =>
  saveBrandProfile(db, w.session, {
    locale: 'en',
    profile: {
      legalName: names.legalName ?? '',
      displayName: names.displayName ?? '',
      companyStory: '',
      contactPhone: '',
      contactEmail: '',
      factoryAddress: '',
      primaryColor: '#0f4c81',
      onPrimaryColor: '#ffffff',
      fonts: { heading: 'inter', body: 'inter' },
    },
    visibility: { companyName: shown },
    expectedStoryRevision: null,
  })

/** Sign-up without a workspace name: the database makes the label, then the starter home page is stored with it. */
async function signUp(mailbox: string): Promise<Workspace> {
  const [made] = await asPlatform<{ tenantId: string; userId: string; name: string }>(
    `SELECT out_tenant_id AS "tenantId", out_user_id AS "userId", out_workspace_name AS name
       FROM a1_self_service_provision_workspace($1, '', NULL, 'lighting', 'en', NULL)`,
    [`${mailbox}@x.test`],
  )
  if (!made) throw new Error('no workspace')
  expect(made.name).toBe(`${mailbox} Workspace`)
  const session = { tenantId: made.tenantId, userId: made.userId } as AdminSession
  const [site] = await asPlatform<{ id: string }>('SELECT id FROM site WHERE tenant_id = $1', [made.tenantId])
  const w = { session, siteId: String(site?.id), name: made.name }
  await createHomeDraft(db, session, w.siteId, 'en', withHeadline(starterHomePage(made.name), made.name))
  return w
}

/** Pages stored before this rule carry the label as their heading, whatever new pages start with. */
function withHeadline(page: PageData, headline: string): PageData {
  const next = structuredClone(page)
  const hero = next.content.find((b) => b.type === 'Hero')
  if (!hero) throw new Error('no heading block')
  ;(hero.props as { headline?: string }).headline = headline
  return next
}

const setLocales = (w: Workspace, locales: string[]) => asPlatform('UPDATE site SET locales = $2 WHERE id = $1', [w.siteId, locales])

function footerText(files: Map<string, string>, file: string): string {
  const footer = /<footer\b[^>]*>([\s\S]*?)<\/footer>/.exec(files.get(file) ?? '')?.[1]
  expect(footer, `${file} has a footer`).toBeTruthy()
  return String(footer)
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
}

/** Legal pages, site footer and the data request page all name this company, and none of the other names. */
function expectEntity(files: Map<string, string>, name: string, others: readonly string[]) {
  for (const file of LEGAL_PAGES) expect.soft(mainText(files, file), file).toContain(`operated by ${name}`)
  expect.soft(files.get('privacy-center/index.html'), 'data request page').toContain(name)
  for (const file of ['index.html', ...LEGAL_PAGES, 'privacy-center/index.html']) {
    expect.soft(footerText(files, file), `footer of ${file}`).toContain(name)
    for (const other of others) {
      expect.soft(footerText(files, file), `footer of ${file}`).not.toContain(other)
      if (file !== 'index.html') expect.soft(mainText(files, file), file).not.toContain(other)
    }
  }
}

describe('which company name the published site states', () => {
  it.each<Start>(['GENERATED', 'HOME_ONLY'])(
    'takes the legal name of the company profile form before the workspace name, per workspace (%s)',
    async (start) => {
      const tag = start === 'GENERATED' ? 'gen' : 'home'
      const a = await workspace(`form-${tag}-a`, `Account Alpha ${tag} Ltd`, start)
      const b = await workspace(`form-${tag}-b`, `Account Beta ${tag} Ltd`, start)
      const c = await workspace(`form-${tag}-c`, `Account Gamma ${tag} Ltd`, start)
      await saveNames(a, { legalName: `Registered Alpha ${tag} GmbH` })
      await saveNames(b, { legalName: `Registered Beta ${tag} GmbH` })
      if (start === 'GENERATED') for (const w of [a, b, c]) await generate(w)
      expectEntity(await publish(a), `Registered Alpha ${tag} GmbH`, [a.name, 'Beta', 'Gamma'])
      expectEntity(await publish(b), `Registered Beta ${tag} GmbH`, [b.name, 'Alpha', 'Gamma'])
      // saved only at the workspace: still the name to state
      expectEntity(await publish(c), c.name, ['Alpha', 'Beta'])
    },
    180_000,
  )

  it('uses the new name for a draft generated before the form was filled in', async () => {
    const w = await workspace('later', 'Early Account Ltd', 'GENERATED')
    await generate(w)
    expectEntity(await publish(w), 'Early Account Ltd', [])
    await saveNames(w, { legalName: 'Later Registered GmbH' })
    expectEntity(await publish(w), 'Later Registered GmbH', ['Early Account Ltd'])
  }, 120_000)

  it('offers the form name for translation and follows it after the source page was stored', async () => {
    const w = await workspace('tr-form', 'Translated Account Ltd', 'HOME_ONLY')
    await setSecondLocale(db, w.session, 'ar')
    const savePrivacy = async () => {
      const page = (await loadSiteTranslation(db, w.session))?.pages.find((p) => p.type === 'PRIVACY')
      const strings = page?.strings ?? []
      const values = Object.fromEntries(strings.map((s) => [s.key, 'نص عربي للموقع'.slice(0, s.maxLength)]))
      expect(await savePageTranslation(db, w.session, { pageKey: String(page?.key), values })).toEqual({ ok: true })
      return strings.map((s) => s.source).join(' ')
    }
    expect(await savePrivacy()).toContain('operated by Translated Account Ltd')
    await saveNames(w, { legalName: 'Translated Registered GmbH' })
    expectEntity(await publish(w), 'Translated Registered GmbH', ['Translated Account Ltd'])

    const terms = (await loadSiteTranslation(db, w.session))?.pages.find((p) => p.type === 'TERMS')?.strings.map((s) => s.source) ?? []
    expect.soft(terms.join(' ')).toContain('operated by Translated Registered GmbH')
    expect.soft(terms.join(' ')).not.toContain('Translated Account Ltd')
  }, 120_000)

  it('never rewrites sentences the merchant edited, whatever name they carry', async () => {
    const w = await workspace('edited', 'Edited Account Ltd', 'GENERATED')
    await generate(w)
    const edited = [
      'This website is operated by Edited Account Ltd, a family business since 1998.',
      'This website is operated by Hand Typed Holding AG.',
      'Edited Account Ltd answers every request within two days.',
    ]
    const stored = await asPlatform<{ id: string; page: PageData }>(
      `SELECT id, draft_data -> 'locales' -> 'en' AS page FROM page WHERE tenant_id = $1 AND page_type IN ('PRIVACY', 'TERMS')`,
      [w.session.tenantId],
    )
    expect(stored).toHaveLength(2)
    for (const { id, page } of stored) {
      const next = structuredClone(page)
      const { blocks } = (next.content[0]?.props as unknown as { content: { blocks: unknown[] } }).content
      blocks.push(...edited.map((text) => ({ type: 'p', children: [{ text }] })))
      await db.asTenant({ ...w.session, actor: 'MEMBER' }, (tx) => replaceSitePageDraftInTx(tx, w.session, { pageId: id, locale: 'en', page: next }))
    }
    await saveNames(w, { legalName: 'Edited Registered GmbH' })
    const files = await publish(w)
    for (const file of LEGAL_PAGES) for (const text of edited) expect(mainText(files, file), file).toContain(text)
  }, 120_000)
})

describe('the label made at sign-up is not a company name', () => {
  it.each([
    ['starter page only', 'dana.one', false],
    ['after generating a site', 'dana.two', true],
  ] as const)(
    'is on no published file (%s)',
    async (_title, mailbox, generated) => {
      const w = await signUp(mailbox)
      if (generated) await generate(w)
      const label = w.name.toLowerCase()

      const bare = await publish(w)
      expect.soft(pagesWith(bare, label)).toEqual([])
      for (const file of LEGAL_PAGES) expect.soft(mainText(bare, file), file).toMatch(PLACEHOLDER)

      await saveNames(w, { displayName: `Brightline ${mailbox}` })
      const branded = await publish(w)
      expect.soft(pagesWith(branded, label)).toEqual([])
      expectEntity(branded, `Brightline ${mailbox}`, [])

      await saveNames(w, { displayName: `Brightline ${mailbox}` }, 'private')
      const hidden = await publish(w)
      expect.soft(pagesWith(hidden, label)).toEqual([])
      expect.soft(pagesWith(hidden, `brightline ${mailbox}`)).toEqual([])
      for (const file of LEGAL_PAGES) expect.soft(mainText(hidden, file), file).toMatch(PLACEHOLDER)

      await saveNames(w, { legalName: `Registered ${mailbox} GmbH` })
      const named = await publish(w)
      expect.soft(pagesWith(named, label)).toEqual([])
      expectEntity(named, `Registered ${mailbox} GmbH`, [])
    },
    180_000,
  )

  it('leaves drafts and site settings that were stored with it at the next publish', async () => {
    const w = await signUp('dana.five')
    await generate(w)
    const stored = await asPlatform<{ id: string; type: 'ABOUT' | 'PRIVACY' | 'TERMS'; page: PageData }>(
      `SELECT id, page_type AS type, draft_data -> 'locales' -> 'en' AS page FROM page WHERE tenant_id = $1 AND page_type IN ('ABOUT', 'PRIVACY', 'TERMS')`,
      [w.session.tenantId],
    )
    expect(stored).toHaveLength(3)
    for (const { id, type, page } of stored) {
      const old = type === 'ABOUT' ? withHeadline(page, w.name) : buildDefaultCompliancePage(type, 'en', { name: w.name })
      await db.asTenant({ ...w.session, actor: 'MEMBER' }, (tx) => replaceSitePageDraftInTx(tx, w.session, { pageId: id, locale: 'en', page: old }))
    }
    await asPlatform(`UPDATE site SET settings = jsonb_set(jsonb_set(settings, '{seo}', $2::jsonb), '{footer,copyright}', $3::jsonb) WHERE id = $1`, [
      w.siteId,
      JSON.stringify({ titleTemplate: { en: `%s · ${w.name}` }, defaultDescription: { en: w.name } }),
      JSON.stringify({ en: w.name }),
    ])
    const bare = await publish(w)
    expect.soft(pagesWith(bare, w.name.toLowerCase())).toEqual([])
    for (const file of LEGAL_PAGES) expect.soft(mainText(bare, file), file).toMatch(PLACEHOLDER)
    await saveNames(w, { legalName: 'Registered Five GmbH' })
    const named = await publish(w)
    expect.soft(pagesWith(named, w.name.toLowerCase())).toEqual([])
    expectEntity(named, 'Registered Five GmbH', [])
  }, 120_000)

  it('is not offered for translation, and stays away after that page was stored', async () => {
    const w = await signUp('dana.three')
    await setSecondLocale(db, w.session, 'ar')
    const legal = ((await loadSiteTranslation(db, w.session))?.pages ?? []).filter((p) => p.type === 'PRIVACY' || p.type === 'TERMS')
    expect(legal).toHaveLength(2)
    expect.soft(legal.flatMap((p) => p.strings).filter((s) => s.source.includes(w.name))).toEqual([])
    for (const page of legal) {
      const values = Object.fromEntries(page.strings.map((s) => [s.key, 'نص عربي للموقع'.slice(0, s.maxLength)]))
      expect(await savePageTranslation(db, w.session, { pageKey: page.key, values })).toEqual({ ok: true })
    }
    expect.soft(pagesWith(await publish(w), w.name.toLowerCase())).toEqual([])
  }, 120_000)

  it('does not swallow a real company name with the word Workspace in it', async () => {
    const stored = await workspace('real-ws', 'Harbour Workspace Furniture Ltd', 'GENERATED')
    await generate(stored)
    expectEntity(await publish(stored), 'Harbour Workspace Furniture Ltd', [])
    const typed = await signUp('dana.four')
    await saveNames(typed, { legalName: 'Cove Workspace' })
    expectEntity(await publish(typed), 'Cove Workspace', [typed.name])
  }, 120_000)
})

describe('Chinese company name hidden after the pages were generated', () => {
  it('is on no legal page of the next publish, while another workspace keeps its own', async () => {
    const zhName = '海港照明有限公司'
    const zhBrand = '海港之光'
    const otherZh = '远山灯具有限公司'
    const make = async (slug: string, name: string, zh: string) => {
      const w = await workspace(slug, name, 'GENERATED')
      await asPlatform('UPDATE tenant SET display_name_zh = $2 WHERE id = $1', [w.session.tenantId, zh])
      await setLocales(w, ['en', 'zh-CN', 'zh-TW'])
      await generate(w)
      return w
    }
    const w = await make('zh-hidden', 'Zh Harbour Export Ltd', zhName)
    const other = await make('zh-shown', 'Zh Mountain Export Ltd', otherZh)
    await saveNames(w, { legalName: w.name, displayName: zhBrand }, 'private')

    const files = await publish(w)
    const legal = ['', 'zh-CN/', 'zh-TW/'].flatMap((p) => ['privacy', 'terms', 'privacy-center'].map((page) => `${p}${page}/index.html`))
    for (const file of legal.filter((f) => !f.includes('privacy-center'))) {
      expect.soft(files.has(file), `${file} is published`).toBe(true)
      expect.soft(mainText(files, file), `${file} still names the registered company`).toContain(w.name)
    }
    for (const name of [zhName, zhBrand, otherZh])
      expect
        .soft(
          pagesWith(files, name).filter((f) => legal.includes(f)),
          name,
        )
        .toEqual([])

    const theirs = await publish(other)
    expect.soft(mainText(theirs, 'zh-CN/privacy/index.html')).toMatch(/远山灯具有限公司|Zh Mountain Export Ltd/)
    expect.soft([...pagesWith(theirs, zhName), ...pagesWith(theirs, zhBrand)]).toEqual([])
  }, 180_000)
})

describe('what the default privacy text says', () => {
  const WORDS = {
    en: {
      statistics: /statistic/i,
      attached: /attach|upload|\bfiles?\b/i,
      cameFrom: /came from|referr|previous (web)?site/i,
      viewed: /products?\b[^.]{0,40}\bview|\bview[^.]{0,40}\bproducts?\b/i,
      play: /\bplay/i,
      check: /\b(bot|robot|automated|spam|human)/i,
      whenOn: /\b(if|when|where)\b/i,
    },
    'zh-CN': {
      statistics: /统计/,
      attached: /附件|上传|文件/,
      cameFrom: /来源|从哪/,
      viewed: /(浏览|查看|看)(?!器)[^。]{0,12}产品|产品[^。]{0,8}(浏览(?!器)|查看|看过)/,
      play: /播放/,
      check: /机器人|人机|自动程序/,
      whenOn: /如果|如|若|启用|开启/,
    },
    'zh-TW': {
      statistics: /統計/,
      attached: /附件|上傳|檔案/,
      cameFrom: /來源|從哪/,
      viewed: /(瀏覽|查看|檢視|看)(?!器)[^。]{0,12}產品|產品[^。]{0,8}(瀏覽(?!器)|查看|檢視|看過)/,
      play: /播放/,
      check: /機器人|人機|自動程式/,
      whenOn: /如果|如|若|啟用|開啟/,
    },
  } as const
  const LAW = /GDPR|CCPA|CPRA|PIPL|PDPA|ePrivacy|complian|compl(y|ies)|required by law|accordance with|符合|遵守|遵循|依法|合规|合規|保护法|保護法|法规|法規/i
  type Lang = keyof typeof WORDS
  let pages: Record<Lang, { sections: { heading: string; text: string; paragraphs: string[] }[]; all: string }>

  beforeAll(async () => {
    const w = await workspace('wording', 'Wording Lighting Ltd', 'GENERATED')
    await setLocales(w, ['en', 'zh-CN', 'zh-TW'])
    await generate(w)
    const files = await publish(w)
    const read = (prefix: string) => {
      const main = /<main\b[^>]*>([\s\S]*?)<\/main>/.exec(files.get(`${prefix}privacy/index.html`) ?? '')?.[1] ?? ''
      const plain = (html: string) =>
        html
          .replace(/<[^>]*>/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
      const sections = main.split(/<h2\b[^>]*>/).map((part) => {
        const [heading = '', body = ''] = part.includes('</h2>') ? part.split('</h2>') : ['', part]
        return { heading: plain(heading), text: plain(body), paragraphs: [...body.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/g)].map((m) => plain(m[1] ?? '')) }
      })
      return { sections, all: ['privacy', 'terms'].map((p) => mainText(files, `${prefix}${p}/index.html`)).join(' ') }
    }
    pages = { en: read(''), 'zh-CN': read('zh-CN/'), 'zh-TW': read('zh-TW/') }
  }, 180_000)

  it.each<Lang>(['en', 'zh-CN', 'zh-TW'])('describes what an inquiry really stores (%s)', (lang) => {
    const words = WORDS[lang]
    // Visit statistics do keep the referring host (analytics_event.referrer_host); every other section must not claim it.
    const rest = pages[lang].sections.filter((s) => !words.statistics.test(s.heading))
    expect(rest.length).toBeGreaterThan(4)
    const text = rest.map((s) => s.text).join(' ')
    expect.soft(text).not.toMatch(words.attached)
    expect.soft(text).not.toMatch(words.cameFrom)
    expect.soft(text).toMatch(words.viewed)
  })

  it.each<Lang>(['en', 'zh-CN', 'zh-TW'])('names the video players and the form check, and claims no compliance (%s)', (lang) => {
    const words = WORDS[lang]
    const paragraphs = pages[lang].sections.flatMap((s) => s.paragraphs)
    const video = paragraphs.find((p) => p.includes('YouTube') && p.includes('Vimeo')) ?? ''
    expect.soft(video, 'video').toMatch(words.play)
    expect.soft(video, 'video').toMatch(/cookie/i)
    const check = paragraphs.find((p) => p.includes('Cloudflare')) ?? ''
    expect.soft(check, 'form check').toMatch(words.check)
    expect.soft(check, 'form check').toMatch(words.whenOn)
    expect.soft(pages[lang].all).not.toMatch(LAW)
  })
})

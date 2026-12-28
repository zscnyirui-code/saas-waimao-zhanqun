// C10-01 / B3: the default legal pages follow the stored company data. Real migrations, `admin` entry, real draft
// generation, real brand form and translation saves, real publish to disk; every check reads the published files.
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import type { PageData } from '@platform/sitespec'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { POST as brandForm } from '@/app/api/brands/route'
import { GET as readProfileForm, PUT as saveProfileForm } from '@/app/api/company/profile/route'
import { updateSiteSeoSettings } from '@/app/api/seo/_lib/service'
import { demoHomePage } from '@/app/editor/demo-page'
import { executeEditorAtomicPublish } from '@/app/editor/static-root-publish'
import { saveBrandProfile } from '@/server/company-profile-settings'
import { replaceSitePageDraftInTx } from '@/server/editor-lifecycle'
import { buildDefaultCompliancePage, resetDefaultStorefrontPublishBundle } from '@/server/merchant-site-compile'
import { generateOnboardingDraft, starterHomePage } from '@/server/onboarding-generate'
import { createHomeDraft, loadHomeDraft } from '@/server/pages'
import type { AdminSession } from '@/server/session'
import { rollbackSiteRelease } from '@/server/site-releases'
import { loadSiteTranslation, savePageTranslation, setSecondLocale } from '@/server/site-translation'
import { setWebChatEnabled } from '@/server/web-chat-pg'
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
/** Neutral wording when no public name may be shown, e.g. "the company that operates this website". */
const NEUTRAL = {
  en: /\bthe (operator of|(company|business) (that|which) (operates|runs)) this (web)?site\b/i,
  'zh-CN': /(运营|经营)本网站的(公司|企业)|本网站的?(运营|经营)(方|者|公司|企业)/,
  'zh-TW': /(營運|經營)本網站的(公司|企業)|本網站的?(營運|經營)(方|者|公司|企業)/,
} as const
const PLACEHOLDER = new RegExp(
  Object.values(NEUTRAL)
    .map((r) => r.source)
    .join('|'),
  'i',
)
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
  return liveFiles(w)
}

const releaseDir = (w: Workspace) => path.join(root, 'objects', 'releases', w.session.tenantId)

async function liveFiles(w: Workspace): Promise<Map<string, string>> {
  const [live] = await asPlatform<{ id: string }>('SELECT current_release_id AS id FROM site WHERE id = $1', [w.siteId])
  return filesOf(path.join(releaseDir(w), String(live?.id)))
}

async function filesOf(dir: string): Promise<Map<string, string>> {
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
  it('stores the page without a company name and publishes it with the registered one, for each workspace its own', async () => {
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
      expect.soft(offered.filter((s) => s.includes(w.name))).toEqual([])
      expect.soft(await storedLegalText(w)).not.toContain(w.name)
    }

    // the page stored by that save must not hold on to an address that is hidden later
    await saveEmail(a, email, 'private')
    expect.soft(pagesWith(await publish(a), email)).toEqual([])
  }, 120_000)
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

/** The legal pages as stored, all languages. */
const storedLegalText = async (w: Workspace) =>
  (
    await asPlatform<{ text: string }>(`SELECT draft_data::text AS text FROM page WHERE tenant_id = $1 AND page_type IN ('PRIVACY', 'TERMS')`, [
      w.session.tenantId,
    ])
  )
    .map((row) => row.text)
    .join('\n')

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

  it('follows the form name after the source page was stored by a translation', async () => {
    const w = await workspace('tr-form', 'Translated Account Ltd', 'HOME_ONLY')
    await setSecondLocale(db, w.session, 'ar')
    const savePrivacy = async () => {
      const page = (await loadSiteTranslation(db, w.session))?.pages.find((p) => p.type === 'PRIVACY')
      const strings = page?.strings ?? []
      const values = Object.fromEntries(strings.map((s) => [s.key, 'نص عربي للموقع'.slice(0, s.maxLength)]))
      expect(await savePageTranslation(db, w.session, { pageKey: String(page?.key), values })).toEqual({ ok: true })
      return strings.map((s) => s.source).join(' ')
    }
    expect(await savePrivacy()).not.toContain('Translated Account Ltd')
    await saveNames(w, { legalName: 'Translated Registered GmbH' })
    expectEntity(await publish(w), 'Translated Registered GmbH', ['Translated Account Ltd'])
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
      // The switch hides every name, the registered one too: neutral wording instead
      expect.soft(mainText(files, file), `${file} uses neutral wording`).toMatch(PLACEHOLDER)
    }
    for (const name of [w.name.toLowerCase(), zhName, zhBrand, otherZh])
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

type Lang = keyof typeof NEUTRAL
const LANGS = Object.keys(NEUTRAL) as Lang[]
const legalPages = (lang: Lang) => LEGAL_PAGES.map((page) => (lang === 'en' ? page : `${lang}/${page}`))

/** The paragraphs of a published page, as a buyer reads them. */
function paragraphs(files: Map<string, string>, file: string): string[] {
  const main = /<main\b[^>]*>([\s\S]*?)<\/main>/.exec(files.get(file) ?? '')?.[1] ?? ''
  const found = [...main.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/g)].map((m) =>
    String(m[1])
      .replace(/<[^>]*>/g, '')
      .replace(/\s+/g, ' ')
      .trim(),
  )
  expect(found.length, `${file} has paragraphs`).toBeGreaterThan(3)
  return found
}

/** What a sentence looks like when the name was cut out or replaced without care. */
const BROKEN: Record<Lang, RegExp> = {
  en: /\b(by|reach)\s*[.,;]|\bby It\b|\breach (through|at)\b|advice\. is\b|(^|[.!?] )[a-z]|undefined|null|[{}]|official storefront/,
  'zh-CN': /由\s*运营[，。]|(^|[。，])\s*应自行|联系\s*。|undefined|null|[{}]|the (company|operator)|storefront|营運|營/i,
  'zh-TW': /由\s*營運[，。]|(^|[。，])\s*應自行|聯絡\s*。|undefined|null|[{}]|the (company|operator)|storefront|运营|运營/i,
}

function expectNeutralLegalText(files: Map<string, string>, lang: Lang) {
  for (const file of legalPages(lang)) {
    const text = paragraphs(files, file)
    // template notice, "who we are", contact line
    expect.soft(text.filter((p) => NEUTRAL[lang].test(p)).length, `${file}: sentences with neutral wording`).toBeGreaterThanOrEqual(3)
    expect
      .soft(
        text.filter((p) => BROKEN[lang].test(p)),
        `${file}: broken sentences`,
      )
      .toEqual([])
  }
}

/** /settings/profile-brand: the form reads the profile, the merchant saves it, with the name it shows or a typed one. */
async function saveProfilePage(w: Workspace, typed?: string): Promise<string> {
  mocks.session.mockResolvedValue(w.session)
  vi.stubEnv('DATABASE_URL', 'postgres://in-process.test/unused')
  try {
    const read = await readProfileForm()
    expect(read.status).toBe(200)
    const { profile } = (await read.json()) as { profile: { companyName: string } }
    const origin = 'https://admin.neutral-host.test'
    const saved = await saveProfileForm(
      new Request(`${origin}/api/company/profile`, {
        method: 'PUT',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify({
          companyName: typed ?? profile.companyName,
          registeredAddress: '1 Factory Lane',
          employeeCount: 12,
          foundedYear: 2001,
        }),
      }),
    )
    expect(saved.status).toBe(200)
    return profile.companyName
  } finally {
    vi.stubEnv('DATABASE_URL', undefined)
  }
}

describe('the sign-up label saved through the settings form', () => {
  it.each([
    ['starter page only', 'jane.secret', false],
    ['after generating a site', 'june.secret', true],
  ] as const)(
    'is on no published file, legal pages included (%s)',
    async (_title, mailbox, generated) => {
      const w = await signUp(mailbox)
      await setLocales(w, LANGS)
      if (generated) await generate(w)
      expect(await saveProfilePage(w), 'the form fills in the label').toBe(w.name)
      const label = w.name.toLowerCase()

      const files = await publish(w)
      expect.soft(pagesWith(files, label)).toEqual([])
      for (const lang of LANGS) expectNeutralLegalText(files, lang)

      // The same label saved as the public display name on /content/brand
      await saveNames(w, { legalName: w.name, displayName: w.name })
      expect.soft(pagesWith(await publish(w), label), 'as display name').toEqual([])

      // A name the merchant really typed there is stated
      await saveProfilePage(w, `Typed ${mailbox} GmbH`)
      await saveNames(w, { legalName: `Typed ${mailbox} GmbH` })
      const named = await publish(w)
      expect.soft(pagesWith(named, label)).toEqual([])
      expectEntity(named, `Typed ${mailbox} GmbH`, [])
    },
    180_000,
  )
})

describe('company name set to private on the brand page', () => {
  const setLegalNames = (w: Workspace, names: Record<string, string>) =>
    asPlatform('UPDATE company_profile SET legal_names = $2::jsonb WHERE tenant_id = $1', [w.session.tenantId, JSON.stringify(names)])

  it.each<Start>(['GENERATED', 'HOME_ONLY'])(
    'is on no published file in any language, and returns when public again (%s)',
    async (start) => {
      const tag = start === 'GENERATED' ? 'gen' : 'home'
      const make = async (who: string, zhWorkspace: string, zhLegal: string) => {
        const w = await workspace(`priv-${tag}-${who.toLowerCase()}`, `${who} ${tag} Account Ltd`, start)
        await asPlatform('UPDATE tenant SET display_name_zh = $2 WHERE id = $1', [w.session.tenantId, zhWorkspace])
        await setLocales(w, LANGS)
        if (start === 'GENERATED') await generate(w)
        const names = { en: `${who} ${tag} Registered GmbH`, 'zh-CN': zhLegal }
        const save = async (shown: Shown) => {
          await saveNames(w, { legalName: names.en, displayName: `${who} ${tag} Brand` }, shown)
          await setLegalNames(w, names)
        }
        await save('public')
        return { w, save, names, all: [w.name, names.en, `${who} ${tag} Brand`, zhWorkspace, zhLegal] }
      }
      const a = await make('Umbra', '暮影工贸', '暮影照明有限公司')
      const b = await make('Clara', '晴川工贸', '晴川照明有限公司')

      const before = await publish(a.w)
      for (const file of legalPages('en')) expect.soft(mainText(before, file), file).toContain(a.names.en)

      await a.save('private')
      const hidden = await publish(a.w)
      for (const name of [...a.all, ...b.all]) expect.soft(pagesWith(hidden, name.toLowerCase()), name).toEqual([])
      for (const lang of LANGS) {
        expectNeutralLegalText(hidden, lang)
        const center = hidden.get(lang === 'en' ? 'privacy-center/index.html' : `${lang}/privacy-center/index.html`) ?? ''
        expect.soft(/<dd>([^<]*)<\/dd>/.exec(center)?.[1]?.trim(), `${lang}: data controller is not empty`).toBeTruthy()
      }

      // The switch belongs to one workspace: the other one still states its names
      const theirs = await publish(b.w)
      for (const file of legalPages('en')) expect.soft(mainText(theirs, file), file).toContain(b.names.en)
      for (const file of [...legalPages('zh-CN'), ...legalPages('zh-TW')]) expect.soft(mainText(theirs, file), file).toContain(b.names['zh-CN'])
      for (const name of a.all) expect.soft(pagesWith(theirs, name.toLowerCase()), name).toEqual([])

      await a.save('public')
      const again = await publish(a.w)
      for (const file of legalPages('en')) expect.soft(mainText(again, file), file).toContain(a.names.en)
      for (const file of [...legalPages('zh-CN'), ...legalPages('zh-TW')]) expect.soft(mainText(again, file), file).toContain(a.names['zh-CN'])
    },
    240_000,
  )

  it('also leaves drafts that were generated while the short name was the only name', async () => {
    const w = await signUp('dana.six')
    await saveNames(w, { displayName: 'Duskline Brand' })
    await generate(w)
    expectEntity(await publish(w), 'Duskline Brand', [])
    await saveNames(w, { displayName: 'Duskline Brand' }, 'private')
    const hidden = await publish(w)
    expect.soft(pagesWith(hidden, 'duskline brand')).toEqual([])
    expectNeutralLegalText(hidden, 'en')
    await saveNames(w, { legalName: 'Duskline Registered GmbH', displayName: 'Duskline Brand' })
    for (const file of LEGAL_PAGES) expect.soft(mainText(await publish(w), file), file).toContain('operated by Duskline Registered GmbH')
  }, 180_000)
})

describe('a template sentence in which the merchant put the short name', () => {
  it('keeps the short name at every publish, while the other sentences follow the legal name', async () => {
    const make = async (who: string, brand: string) => {
      const w = await workspace(`own-short-${who.toLowerCase()}`, `${who} Account Ltd`, 'GENERATED')
      await setLocales(w, LANGS)
      await saveNames(w, { legalName: `${who} Registered GmbH`, displayName: brand })
      await generate(w)
      return w
    }
    const w = await make('Quill', 'Quillmark')
    const other = await make('Reed', 'Reedmark')
    const sentence: Record<Lang, (name: string) => string> = {
      en: (name) => `This website is operated by ${name}.`,
      'zh-CN': (name) => `本网站由${name}运营。`,
      'zh-TW': (name) => `本網站由${name}營運。`,
    }
    const stored = await asPlatform<{ id: string; locales: Record<Lang, PageData> }>(
      `SELECT id, draft_data -> 'locales' AS locales FROM page WHERE tenant_id = $1 AND page_type = 'PRIVACY'`,
      [w.session.tenantId],
    )
    expect(stored).toHaveLength(1)
    for (const { id, locales } of stored)
      for (const lang of LANGS) {
        const page = structuredClone(locales[lang])
        const { blocks } = (page.content[0]?.props as unknown as { content: { blocks: { children: { text: string }[] }[] } }).content
        // template notice, heading "Who we are", then the sentence that names the company
        const line = blocks[2]?.children[0]
        if (!line) throw new Error(`no "who we are" sentence in ${lang}`)
        line.text = sentence[lang]('Quillmark')
        await db.asTenant({ ...w.session, actor: 'MEMBER' }, (tx) => replaceSitePageDraftInTx(tx, w.session, { pageId: id, locale: lang, page }))
      }

    for (const round of ['first', 'second'])
      for (const files of [await publish(w)])
        for (const lang of LANGS) {
          const file = legalPages(lang)[0] ?? ''
          const text = paragraphs(files, file)
          expect.soft(text, `${file}, ${round} publish`).toContain(sentence[lang]('Quillmark'))
          expect.soft(text, `${file}, ${round} publish`).not.toContain(sentence[lang]('Quill Registered GmbH'))
          expect.soft(text.filter((p) => p.includes('Quill Registered GmbH')).length, `${file}: untouched sentences`).toBe(2)
        }

    const theirs = await publish(other)
    for (const lang of LANGS) expect.soft(paragraphs(theirs, legalPages(lang)[0] ?? '')).toContain(sentence[lang]('Reed Registered GmbH'))
    expect.soft(pagesWith(theirs, 'quill')).toEqual([])
  }, 180_000)
})

describe('the cookie that keeps the choice made in the privacy center', () => {
  const CHOICE = { en: /\bchoice\b|\bpreference/i, 'zh-CN': /选择|偏好/, 'zh-TW': /選擇|偏好/ } as const
  const DAYS = { en: /\b180 days\b/i, 'zh-CN': /180\s*天/, 'zh-TW': /180\s*天/ } as const

  it('is described with its name, purpose and duration in each language', async () => {
    const w = await workspace('consent-cookie', 'Consent Lighting Ltd', 'GENERATED')
    await setLocales(w, LANGS)
    await generate(w)
    const files = await publish(w)
    // What the published script really does, so the text cannot drift away from it
    const script = [...files].filter(([name]) => name.endsWith('.js')).find(([, body]) => body.includes('sp_buyer_consent='))?.[1] ?? ''
    expect(Number(/Max-Age=(\d+)/.exec(script)?.[1]) / 86_400).toBe(180)

    for (const lang of LANGS) {
      const file = legalPages(lang)[0] ?? ''
      const line = paragraphs(files, file).find((p) => p.includes('sp_buyer_consent')) ?? ''
      expect.soft(line, `${file}: names the cookie`).toContain('sp_buyer_consent')
      expect.soft(line, `${file}: what it keeps`).toMatch(CHOICE[lang])
      expect.soft(line, `${file}: for how long`).toMatch(DAYS[lang])
    }
  }, 120_000)
})

/** Saves a brand on the brands page; the returned function publishes its site. */
async function saveBrand(w: Workspace, siteSlug: string): Promise<() => Promise<void>> {
  const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpEqQAAAABJRU5ErkJggg=='
  const origin = 'https://admin.neutral-host.test'
  const act = async (fields: Record<string, string | Blob>) => {
    mocks.session.mockResolvedValue(w.session)
    const body = new FormData()
    for (const [k, v] of Object.entries(fields)) body.set(k, v)
    const res = await brandForm(new Request(`${origin}/api/brands`, { method: 'POST', headers: { origin }, body }))
    return new URL(res.headers.get('location') ?? origin).search
  }
  const logoFile = new File([new Uint8Array(Buffer.from(PNG, 'base64'))], 'logo.png', { type: 'image/png' })
  expect(await act({ action: 'save', brandName: 'Northlight', siteSlug, tone: 'TECHNICAL', logoFile })).toBe('?done=saved')
  const [brand] = await asPlatform<{ id: string }>('SELECT id FROM tenant_brand_profile WHERE tenant_id = $1', [w.session.tenantId])
  return async () => expect(await act({ action: 'publish', brandId: String(brand?.id) })).toBe('?done=published')
}

/** Files written by this action for the brand site, not for the main one. */
async function brandFiles(w: Workspace, action: () => Promise<unknown>): Promise<Map<string, string>> {
  const before = new Set(await readdir(releaseDir(w)))
  await action()
  const [live] = await asPlatform<{ id: string }>('SELECT current_release_id AS id FROM site WHERE id = $1', [w.siteId])
  const made = (await readdir(releaseDir(w))).filter((id) => !before.has(id) && id !== live?.id)
  expect(made, 'one brand release').toHaveLength(1)
  const files = await filesOf(path.join(releaseDir(w), String(made[0])))
  expect(files.get('index.html')).toContain('Northlight')
  return files
}

describe('a company renamed after its legal pages were stored', () => {
  const CHANGES = [
    ['renamed and set to private', 'private'],
    ['renamed and still public', 'public'],
    ['name cleared', 'cleared'],
  ] as const
  type Change = (typeof CHANGES)[number][1]
  const names = (tag: string) => ({ old: `Oldname ${tag} Registered GmbH`, next: `Newname ${tag} Registered GmbH` })

  async function apply(w: Workspace, tag: string, change: Change) {
    if (change === 'cleared') await saveNames(w, {})
    else await saveNames(w, { legalName: names(tag).next }, change)
  }

  /** Nothing says the old name; template sentences say what is current now. */
  function expectCurrent(files: Map<string, string>, w: Workspace, tag: string, change: Change, langs: readonly Lang[], when: string) {
    expect.soft(pagesWith(files, `oldname ${tag}`.toLowerCase()), `old name, ${when}`).toEqual([])
    if (change === 'private') {
      for (const name of [`newname ${tag}`, w.name]) expect.soft(pagesWith(files, name.toLowerCase()), `${name}, ${when}`).toEqual([])
      for (const lang of langs) expectNeutralLegalText(files, lang)
      return
    }
    const current = change === 'cleared' ? w.name : names(tag).next
    for (const file of langs.flatMap(legalPages))
      expect.soft(paragraphs(files, file).filter((p) => p.includes(current)).length, `${file} names ${current}, ${when}`).toBe(3)
  }

  it.each(CHANGES)(
    'has the old name on no published file, also after going back to the earlier release (%s)',
    async (_title, change) => {
      const tag = `gen ${change}`
      const w = await workspace(`ren-gen-${change}`, `Account ${tag} Ltd`, 'GENERATED')
      await setLocales(w, LANGS)
      await saveNames(w, { legalName: names(tag).old })
      await generate(w)
      expect.soft(await storedLegalText(w)).not.toContain('Oldname')
      const before = await publish(w)
      for (const file of LANGS.flatMap(legalPages)) expect.soft(mainText(before, file), file).toContain(names(tag).old)
      const [first] = await asPlatform<{ id: string }>('SELECT current_release_id AS id FROM site WHERE id = $1', [w.siteId])

      await apply(w, tag, change)
      expectCurrent(await publish(w), w, tag, change, LANGS, 'next publish')

      expect(await rollbackSiteRelease(db, w.session, String(first?.id))).toMatchObject({ ok: true })
      expectCurrent(await liveFiles(w), w, tag, change, LANGS, 'after the rollback')
      expectCurrent(await publish(w), w, tag, change, LANGS, 'publish after the rollback')
    },
    240_000,
  )

  it.each(CHANGES)(
    'has it on no published file when the languages page stored both versions (%s)',
    async (_title, change) => {
      const tag = `tr ${change}`
      const w = await workspace(`ren-tr-${change}`, `Account ${tag} Ltd`, 'HOME_ONLY')
      const other = await workspace(`ren-tr-${change}-other`, `Other ${tag} Ltd`, 'HOME_ONLY')
      await saveNames(w, { legalName: names(tag).old })
      await saveNames(other, { legalName: `Neighbour ${tag} GmbH` })
      for (const each of [w, other]) {
        await setSecondLocale(db, each.session, 'zh-CN')
        for (const page of (await loadSiteTranslation(db, each.session))?.pages ?? []) {
          // the form as it is filled in for the built-in languages, saved without a change; other pages need a text
          const values = Object.fromEntries(page.strings.map((s) => [s.key, s.target || '网站文字'.slice(0, s.maxLength)]))
          expect(await savePageTranslation(db, each.session, { pageKey: page.key, values })).toEqual({ ok: true })
        }
      }
      expect.soft(await storedLegalText(w)).not.toContain('Oldname')
      const langs = ['en', 'zh-CN'] as const
      const before = await publish(w)
      for (const file of langs.flatMap(legalPages)) expect.soft(mainText(before, file), file).toContain(names(tag).old)

      await apply(w, tag, change)
      expectCurrent(await publish(w), w, tag, change, langs, 'next publish')
      const theirs = await publish(other)
      for (const file of langs.flatMap(legalPages)) expect.soft(mainText(theirs, file), file).toContain(`Neighbour ${tag} GmbH`)
    },
    240_000,
  )

  it('keeps a sentence in which the merchant typed the legal name, whatever happens to the name later', async () => {
    const typed: Record<Lang, string> = {
      en: 'This website is operated by Oldname typed Registered GmbH.',
      'zh-CN': '本网站由Oldname typed Registered GmbH运营。',
      'zh-TW': '本網站由Oldname typed Registered GmbH營運。',
    }
    const w = await workspace('ren-typed', 'Account typed Ltd', 'GENERATED')
    await setLocales(w, LANGS)
    await saveNames(w, { legalName: names('typed').old })
    await generate(w)
    const [stored] = await asPlatform<{ id: string; locales: Record<Lang, PageData> }>(
      `SELECT id, draft_data -> 'locales' AS locales FROM page WHERE tenant_id = $1 AND page_type = 'PRIVACY'`,
      [w.session.tenantId],
    )
    if (!stored) throw new Error('no privacy page')
    for (const lang of LANGS) {
      const page = structuredClone(stored.locales[lang])
      const { blocks } = (page.content[0]?.props as unknown as { content: { blocks: unknown[] } }).content
      blocks.push({ type: 'p', children: [{ text: typed[lang] }] })
      await db.asTenant({ ...w.session, actor: 'MEMBER' }, (tx) => replaceSitePageDraftInTx(tx, w.session, { pageId: stored.id, locale: lang, page }))
    }
    const steps: [string, () => Promise<unknown>, string | null][] = [
      ['set to private', () => saveNames(w, { legalName: names('typed').old }, 'private'), null],
      ['renamed', () => saveNames(w, { legalName: names('typed').next }), names('typed').next],
      ['cleared', () => saveNames(w, {}), w.name],
    ]
    for (const [step, change, current] of steps) {
      await change()
      const files = await publish(w)
      for (const lang of LANGS) {
        const [privacy = '', terms = ''] = legalPages(lang)
        const text = paragraphs(files, privacy)
        expect.soft(text, `${privacy}, ${step}`).toContain(typed[lang])
        expect.soft(text.filter((p) => p.includes('Oldname')).length, `${privacy}, ${step}: only that sentence`).toBe(1)
        expect.soft(text.filter((p) => (current ? p.includes(current) : NEUTRAL[lang].test(p))).length, `${privacy}, ${step}: template sentences`).toBe(3)
        expect.soft(mainText(files, terms), `${terms}, ${step}`).not.toContain('Oldname')
      }
    }
  }, 240_000)

  it('leaves the brand sites too', async () => {
    const w = await workspace('ren-brand', 'Account brand Ltd', 'GENERATED')
    await saveNames(w, { legalName: names('brand').old })
    await generate(w)
    await publish(w)
    const first = await brandFiles(w, await saveBrand(w, 'ren-northlight'))
    for (const file of LEGAL_PAGES) expect.soft(mainText(first, file), file).toContain(names('brand').old)

    // publishing the main site also renews the brand site
    for (const change of ['public', 'private', 'cleared'] as const) {
      await apply(w, 'brand', change)
      expectCurrent(await brandFiles(w, () => publish(w)), w, 'brand', change, ['en'], `brand site, ${change}`)
    }
  }, 240_000)
})

/** Publishes one page from the editor; the other pages stay live as they were. */
async function publishPage(w: Workspace, type: 'HOME' | 'ABOUT', locale: 'en' | 'zh-CN'): Promise<Map<string, string>> {
  mocks.session.mockResolvedValue(w.session)
  const [page] = await asPlatform<{ id: string; version: number; doc: PageData }>(
    `SELECT id, draft_version AS version, draft_data -> 'locales' -> $3 AS doc FROM page WHERE tenant_id = $1 AND page_type = $2`,
    [w.session.tenantId, type, locale],
  )
  if (!page) throw new Error(`no ${type} page`)
  const target = { siteId: w.siteId, pageId: page.id, expectedDraftVersion: Number(page.version) }
  expect(await executeEditorAtomicPublish(page.doc, locale, { hasExplicitTarget: true, target })).toMatchObject({ ok: true })
  return liveFiles(w)
}

const heading = (files: Map<string, string>, file: string) => /<h1\b[^>]*>([\s\S]*?)<\/h1>/.exec(files.get(file) ?? '')?.[1] ?? ''

describe('a short name changed after setup wrote it into the pages', () => {
  const HOMES = ['index.html', 'zh-CN/index.html']

  /** The first name is nowhere; the second one is shown only while names are public. */
  function expectRenamed(files: Map<string, string>, shown: Shown, when: string) {
    expect.soft(pagesWith(files, 'firstmark'), `first name, ${when}`).toEqual([])
    if (shown === 'private') expect.soft(pagesWith(files, 'secondmark'), `second name, ${when}`).toEqual([])
    else expect.soft(pagesWith(files, 'secondmark'), `second name, ${when}`).toContain('index.html')
  }

  async function setUp(slug: string, locales: string[]) {
    const w = await workspace(slug, `Account ${slug} Ltd`, 'GENERATED')
    await setLocales(w, locales)
    await saveNames(w, { displayName: 'Firstmark' })
    await generate(w)
    expect(heading(await publish(w), 'index.html')).toContain('Firstmark')
    return w
  }

  it.each<Shown>(['public', 'private'])(
    'is replaced on the home pages that stay live while another page is published (%s)',
    async (shown) => {
      const w = await setUp(`short-pages-${shown}`, ['en', 'zh-CN'])
      const before = await publishPage(w, 'HOME', 'zh-CN')
      for (const file of HOMES) expect(heading(before, file), file).toContain('Firstmark')

      await saveNames(w, { displayName: 'Secondmark' }, shown)
      const company = await publishPage(w, 'ABOUT', 'en')
      expectRenamed(company, shown, 'company page published')
      if (shown === 'public') for (const file of HOMES) expect.soft(heading(company, file), file).toContain('Secondmark')
      expectRenamed(await publishPage(w, 'HOME', 'en'), shown, 'English home published')
    },
    240_000,
  )

  it.each([
    ['public', false],
    ['private', false],
    ['private', true],
  ] as const)(
    'is not on a brand site published later (%s, main site rolled back: %s)',
    async (shown, rolledBack) => {
      const slug = `short-brand-${shown}${rolledBack ? '-back' : ''}`
      const w = await setUp(slug, ['en'])
      const [first] = await asPlatform<{ id: string }>('SELECT current_release_id AS id FROM site WHERE id = $1', [w.siteId])
      await saveNames(w, { displayName: 'Secondmark' }, shown)
      if (rolledBack) {
        await publish(w)
        expect(await rollbackSiteRelease(db, w.session, String(first?.id))).toMatchObject({ ok: true })
        expectRenamed(await liveFiles(w), shown, 'main site after the rollback')
      }
      const publishBrand = await saveBrand(w, `${slug}-north`)
      const files = await brandFiles(w, publishBrand)
      for (const name of ['firstmark', ...(shown === 'private' ? ['secondmark'] : [])]) expect.soft(pagesWith(files, name), name).toEqual([])
      if (rolledBack) expectRenamed(await publishPage(w, 'ABOUT', 'en'), shown, 'company page published after the rollback')
    },
    240_000,
  )
})

describe('SEO wording typed by the merchant', () => {
  it('stays as typed when it equals the account name, which setup never wrote on this site', async () => {
    const name = 'Typedwell Industrial Group Ltd'
    // setup did write that name for another workspace
    const other = await workspace('seo-other', name, 'GENERATED')
    await generate(other)
    await publish(other)
    const w = await workspace('seo-typed', name, 'GENERATED')
    await saveNames(w, { displayName: 'Typedwell' })
    await generate(w)
    await updateSiteSeoSettings(db, w.session, w.siteId, { locale: 'en', titleTemplate: `%s · ${name}`, defaultDescription: name })
    const html = (await publish(w)).get('index.html') ?? ''
    expect.soft(/<title>([^<]*)<\/title>/.exec(html)?.[1]).toMatch(new RegExp(` · ${name}$`))
    expect.soft(/<meta name="description" content="([^"]*)"/.exec(html)?.[1]).toBe(name)
  }, 120_000)
})

describe('what the browser keeps for the chat, and what is counted after consent', () => {
  const COUNTED: Record<string, Record<Lang, RegExp>> = {
    FORM_START: { en: /start[^.]*form/i, 'zh-CN': /开始填写[^。]*表单/, 'zh-TW': /開始填寫[^。]*表單/ },
    FORM_SUBMIT: { en: /(send|submit)[^.]*form/i, 'zh-CN': /提交[^。]*表单/, 'zh-TW': /(提交|送出)[^。]*表單/ },
    EMAIL_CLICK: { en: /click[^.]*e-?mail/i, 'zh-CN': /点击[^。]*(邮箱|邮件)/, 'zh-TW': /點擊[^。]*(電子郵件|信箱)/ },
    PHONE_CLICK: { en: /click[^.]*phone/i, 'zh-CN': /点击[^。]*电话/, 'zh-TW': /點擊[^。]*電話/ },
    FILE_DOWNLOAD: { en: /download/i, 'zh-CN': /下载/, 'zh-TW': /下載/ },
    LOCALE_SWITCH: { en: /(switch|change)[^.]*language/i, 'zh-CN': /切换语言/, 'zh-TW': /切換語言/ },
  }
  const ONLY_WITH_CONSENT = {
    en: /\b(if|when|once|after) you (allow|accept|agree|consent)/i,
    'zh-CN': /当您[^。]*允许|同意后|允许后/,
    'zh-TW': /當您[^。]*允許|同意後|允許後/,
  }
  const CHAT_ON = { en: /^if this (web)?site offers[^.]*chat/i, 'zh-CN': /^如果本网站提供在线咨询/, 'zh-TW': /^如果本網站提供線上諮詢/ }
  const UNTIL_CLEARED = { en: /until you clear your browser data/i, 'zh-CN': /直到您清除浏览器数据/, 'zh-TW': /直到您清除瀏覽器資料/ }

  it('is in the default privacy text of each language, and matches the published scripts', async () => {
    const w = await workspace('chat-words', 'Chat Words Lighting Ltd', 'GENERATED')
    await setLocales(w, LANGS)
    await generate(w)
    await setWebChatEnabled(db, w.session, true)
    const files = await publish(w)

    // The chat on the published site keeps its number in localStorage, which has no expiry
    const script = [...files.values()].find((body) => body.includes('localStorage.setItem(storageKey')) ?? ''
    const key = /storageKey = "([^"]+)"/.exec(script)?.[1] ?? 'no key in the published script'
    // Loaded by a computed path: the storefront service has its own type settings
    const events = (await import(/* @vite-ignore */ path.resolve(__dirname, '../../storefront-worker/src/site-events.ts'))) as {
      SITE_EVENTS_SCRIPT: string
      analyticsOptedIn(cookie: string | null): boolean
    }
    expect(events.analyticsOptedIn(null), 'nothing without a choice').toBe(false)
    const sent = [...events.SITE_EVENTS_SCRIPT.matchAll(/send\('([A-Z_]+)'\)/g)].map((m) => String(m[1]))
    // clicks on a messaging app are in the paragraph on visit statistics
    expect(Object.keys(COUNTED)).toEqual(expect.arrayContaining(sent.filter((type) => type !== 'WHATSAPP_CLICK')))

    for (const lang of LANGS) {
      const text = paragraphs(files, legalPages(lang)[0] ?? '')
      const chat = text.find((p) => p.includes(key)) ?? ''
      expect.soft(chat, `${lang}: only where the chat is offered`).toMatch(CHAT_ON[lang])
      expect.soft(chat, `${lang}: how long`).toMatch(UNTIL_CLEARED[lang])
      const consented = text.find((p) => COUNTED.FILE_DOWNLOAD?.[lang].test(p)) ?? ''
      expect.soft(consented, `${lang}: only after consent`).toMatch(ONLY_WITH_CONSENT[lang])
      for (const [type, words] of Object.entries(COUNTED)) expect.soft(consented, `${lang}: ${type}`).toMatch(words[lang])
    }
  }, 120_000)
})

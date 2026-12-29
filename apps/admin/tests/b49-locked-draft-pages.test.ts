// Batch 49: saving the company names goes through while a colleague edits one of the pages (that page is left and named,
// and a later save catches it up), and it never replaces a heading that was not the name in use before.

import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))

import { PATCH, PUT } from '@/app/api/company/profile/route'
import { BrandProfileWorkbench } from '@/app/content/brand/brand-profile-workbench'
import { resolveBrandReviewFromPatch } from '@/app/content/brand/brand-visibility-model'
import { lockedPagesText } from '@/lib/locked-pages'
import { generateOnboardingDraft } from '@/server/onboarding-generate'

const ORIGIN = 'https://admin.neutral-host.test'
const CN = '宁波永鑫照明科技有限公司'
const LEGAL = 'Ningbo Cobalt Lighting Co., Ltd.'
const BRAND = 'Cobalt Lighting'
type Who = { tenantId: string; userId: string }
type Answer = { updatedDraftTexts?: number; lockedPages?: { route: string; holder: string; saveAgainHelps: boolean }[] }

let tdb: TestDb
let db: ReturnType<typeof createEntryDb>
const sql = <T = Record<string, string>>(text: string, params: unknown[] = []) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T & Record<string, unknown>>(text, params)).rows
  })

beforeAll(async () => {
  vi.stubEnv('DATABASE_URL', 'postgres://configured')
  tdb = await createTestDb()
  db = createEntryDb(tdb.appDriver, 'admin')
  ctx.getDb.mockResolvedValue(db)
}, 180_000)
afterAll(async () => {
  vi.unstubAllEnvs()
  await tdb?.close()
})

const member = async (tenantId: string, email: string, name: string, role: string) => {
  const [u] = await sql('INSERT INTO user_account (email, display_name) VALUES ($1, $2) RETURNING id::text AS id', [email, name])
  await sql(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')`, [tenantId, u?.id, role])
  return { tenantId, userId: String(u?.id) }
}
/** a workspace with a generated English draft, its owner and a colleague */
const workspace = async (slug: string, legalName: string, names: { legal?: object; short?: object } = {}) => {
  const [t] = await sql(
    `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ($1, $2, $2, 'CN', 'lighting', '1.0', 'ACTIVE') RETURNING id::text AS id`,
    [slug, legalName],
  )
  const owner = await member(String(t?.id), `owner@${slug}.test`, 'Owner', 'OWNER')
  const colleague = await member(owner.tenantId, `li@${slug}.test`, 'Li Wei', 'ADMIN')
  await sql('INSERT INTO company_profile (tenant_id, legal_names, short_names) VALUES ($1, $2::jsonb, $3::jsonb)', [
    owner.tenantId,
    JSON.stringify(names.legal ?? {}),
    JSON.stringify(names.short ?? {}),
  ])
  await sql(`INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'en', ARRAY['en'])`, [owner.tenantId])
  await generateOnboardingDraft(db, owner, { scheme: 'A', theme: 'technical', builtinThemeId: 'lighting-studio', locale: 'en' })
  return { owner, colleague }
}
const headline = async (who: Who, route: string) =>
  (
    await sql<{ h: string }>(
      `SELECT b->'props'->>'headline' AS h FROM page p, jsonb_array_elements(p.draft_data->'locales'->'en'->'content') b
        WHERE p.tenant_id = $1 AND p.route = $2 AND b->>'type' = 'Hero'`,
      [who.tenantId, route],
    )
  )[0]?.h
const typeHeading = (who: Who, route: string, text: string) =>
  sql(
    `UPDATE page SET draft_data = jsonb_set(draft_data, '{locales,en,content,0,props,headline}', to_jsonb($3::text)), draft_version = draft_version + 1
      WHERE tenant_id = $1 AND route = $2`,
    [who.tenantId, route, text],
  )
const lock = (who: Who, route: string) =>
  sql(
    `INSERT INTO edit_lock (tenant_id, page_id, holder_user_id, acquired_at, expires_at)
     SELECT tenant_id, id, $3, now(), now() + interval '10 minutes' FROM page WHERE tenant_id = $1 AND route = $2`,
    [who.tenantId, route, who.userId],
  )

const send = async (who: Who, method: 'PUT' | 'PATCH', body: unknown) => {
  ctx.session = who
  const res = await (method === 'PUT' ? PUT : PATCH)(
    new Request(`${ORIGIN}/api/company/profile`, { method, headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  )
  expect(res.status).toBe(200)
  return (await res.json()) as Answer
}
const profilePage = (who: Who, names: { companyName: string; companyNameEn?: string }, address = '1 Port Road') =>
  send(who, 'PUT', { ...names, registeredAddress: address })
const brandPage = (who: Who, legalName: string, displayName: string, factoryAddress = '') =>
  send(who, 'PATCH', {
    locale: 'en',
    profile: {
      legalName,
      displayName,
      companyStory: '',
      contactPhone: '',
      contactEmail: '',
      factoryAddress,
      primaryColor: '#1d4ed8',
      onPrimaryColor: '#ffffff',
      fonts: { heading: 'system', body: 'system' },
    },
    visibility: {},
    expectedStoryRevision: null,
  })

describe.each([
  ['the company profile', (who: Who) => profilePage(who, { companyName: CN, companyNameEn: LEGAL })],
  ['the brand page', (who: Who) => brandPage(who, LEGAL, '')],
])('%s while a colleague edits the home page', (page, save) => {
  it('saves, leaves that page, names it, and catches it up on the next save', async () => {
    const { owner, colleague } = await workspace(`locked-${page.length}`, CN)
    await lock(colleague, '/')
    const answer = await save(owner)
    expect(answer.lockedPages).toEqual([{ route: '/', holder: 'Li Wei', saveAgainHelps: true }])
    expect(await headline(owner, '/')).toBe(CN)
    expect(await headline(owner, '/company')).toBe(LEGAL)
    const [profile] = await sql<{ n: Record<string, string> }>('SELECT legal_names AS n FROM company_profile WHERE tenant_id = $1', [owner.tenantId])
    expect(Object.values(profile?.n ?? {})).toContain(LEGAL)
    await sql('DELETE FROM edit_lock WHERE tenant_id = $1', [owner.tenantId])
    expect((await save(owner)).lockedPages).toBeUndefined()
    expect(await headline(owner, '/')).toBe(LEGAL)
  }, 120_000)
})

describe('a save that changes no name', () => {
  it.each([
    ['the company profile', (who: Who, address: string) => profilePage(who, { companyName: LEGAL }, address)],
    ['the brand page', (who: Who, address: string) => brandPage(who, LEGAL, BRAND, address)],
  ])(
    'keeps a heading typed by hand (%s)',
    async (page, save) => {
      const { owner } = await workspace(`typed-${page.length}`, CN, { legal: { 'zh-CN': LEGAL, en: LEGAL }, short: { en: BRAND } })
      await typeHeading(owner, '/', LEGAL)
      expect(await headline(owner, '/company')).toBe(BRAND)
      await save(owner, '9 New Road')
      expect(await headline(owner, '/')).toBe(LEGAL)
      expect(await headline(owner, '/company')).toBe(BRAND)
    },
    120_000,
  )

  it('keeps it when another name is changed', async () => {
    const { owner } = await workspace('typed-rename', CN, { legal: { 'zh-CN': LEGAL, en: LEGAL }, short: { en: BRAND } })
    await typeHeading(owner, '/', LEGAL)
    await brandPage(owner, LEGAL, 'Cobalt Lamps')
    expect([await headline(owner, '/'), await headline(owner, '/company')]).toEqual([LEGAL, 'Cobalt Lamps'])
  }, 120_000)
})

describe('a rename while a page is locked', () => {
  it('does not promise that saving again will help', async () => {
    const { owner, colleague } = await workspace('locked-rename', CN, { short: { en: BRAND } })
    await lock(colleague, '/')
    expect((await brandPage(owner, CN, 'Cobalt Lamps')).lockedPages).toEqual([{ route: '/', holder: 'Li Wei', saveAgainHelps: false }])
  }, 120_000)
})

describe('the sentence about a page left alone', () => {
  const home = [{ route: '/', holder: 'Li Wei', saveAgainHelps: true }]

  it('names the page and the colleague in both languages', () => {
    expect(lockedPagesText(home, 'en')).toBe(
      'The home page is being edited by Li Wei, so its heading still shows the old name; change it there or save here again later.',
    )
    expect(lockedPagesText(home, 'zh-CN')).toBe('Li Wei 正在编辑首页，所以该页标题仍是旧名称；请在该页修改，或稍后在这里再保存一次。')
    expect(lockedPagesText([{ route: '/company', holder: 'Li Wei', saveAgainHelps: false }], 'en')).toBe(
      'The page /company is being edited by Li Wei, so its heading still shows the old name; change it there.',
    )
  })

  it('is shown after a save on the brand page', () => {
    const html = renderToStaticMarkup(
      h(BrandProfileWorkbench, { locale: 'en', initialReviewState: resolveBrandReviewFromPatch(200, { status: 'brand_saved', lockedPages: home }) }),
    )
    expect(html).toContain('The home page is being edited by Li Wei')
  })
})

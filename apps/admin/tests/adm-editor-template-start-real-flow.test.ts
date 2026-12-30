// Choosing an industry template for a shop, on the real database: a new shop gets its whole site, a shop with pages keeps
// everything its owner made, and the numbers shown before the choice are what the choice does.
import { randomUUID } from 'node:crypto'
import type { PageData } from '@platform/sitespec'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { FULL_BUILTIN_SITE_TEMPLATES } from '../../renderer/src/builtin-site-templates.ts'
import { FULL_BLOCK_REGISTRY } from '../../renderer/src/extended-blocks.ts'
import { withoutUnfilledExamples } from '../../renderer/src/unfilled-examples.ts'
import { previewSiteTemplates, saveSiteTemplate } from '../src/server/site-template-switch.ts'

type Shop = { tenantId: string; userId: string; siteId: string }
type Section = PageData['content'][number]
type StoredPage = { id: string; route: string; draft_version: number; doc: { locales: Record<string, PageData> } }

let tdb: TestDb
let db: ReturnType<typeof createEntryDb>
let shops = 0

const sql = <T>(text: string, params: unknown[] = []) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(text, params)).rows
  })

async function member(tenantId: string, name: string, role: string): Promise<string> {
  const id = randomUUID()
  await sql('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $3)', [id, `${id}@shop.test`, name])
  await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenantId, id, role])
  return id
}
async function openShop(settings: object | null = null, locales = ['en']): Promise<Shop> {
  shops += 1
  const tenantId = randomUUID()
  await sql(
    `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ($1, $2::text, $2::text, $2::text, 'MY', 'lighting', '1.0', 'ACTIVE')`,
    [tenantId, `template-shop-${shops}`],
  )
  const userId = await member(tenantId, 'Owner', 'OWNER')
  const [site] = await sql<{ id: string }>('INSERT INTO site (tenant_id, default_locale, locales, settings) VALUES ($1, $2, $3, $4::jsonb) RETURNING id', [
    tenantId,
    locales[0],
    locales,
    settings ? JSON.stringify({ schemaVersion: 1, defaultLocale: locales[0], locales, ...settings }) : null,
  ])
  return { tenantId, userId, siteId: site?.id as string }
}
const section = (type: string, id: string, props: Record<string, unknown>): Section =>
  ({ type, props: { ...structuredClone(FULL_BLOCK_REGISTRY.get(type)?.defaults ?? {}), ...props, id, _v: 1 } }) as unknown as Section
const MINE: Record<string, Section[]> = {
  '/': [
    section('Hero', 'my-hero', { headline: 'Lamps from Penang', _variant: 'boxed' }),
    section('Section', 'my-section', { children: [section('Heading', 'my-text', { text: 'Since 1998' })] }),
    section('Heading', 'my-heading', { text: 'Why buyers stay' }),
    section('InquiryForm', 'my-form', { title: 'Write to Mei' }),
  ],
  '/factory': [section('PageHeader', 'my-header', { title: 'Our workshop' }), section('Heading', 'my-hidden', { text: 'Not ready', hidden: true })],
  '/about-mei': [section('Heading', 'my-other', { text: 'Mei' })],
}
const TYPES: Record<string, string> = { '/': 'HOME', '/factory': 'FACTORY', '/about-mei': 'CUSTOM' }
async function addMyPages(shop: Shop, locales = ['en']) {
  for (const [route, content] of Object.entries(MINE)) {
    const doc = { schemaVersion: 1, locales: Object.fromEntries(locales.map((l) => [l, { root: { props: { title: `Mine ${route}` } }, content }])) }
    await sql("INSERT INTO page (tenant_id, site_id, route, page_type, status, draft_data, draft_version) VALUES ($1, $2, $3, $4, 'DRAFT', $5::jsonb, 1)", [
      shop.tenantId,
      shop.siteId,
      route,
      TYPES[route],
      JSON.stringify(doc),
    ])
  }
}
const pagesOf = (shop: Shop) =>
  sql<StoredPage>('SELECT id, route, draft_version, draft_data AS doc FROM page WHERE tenant_id = $1 ORDER BY route', [shop.tenantId])
const contentOf = (pages: StoredPage[], route: string, locale = 'en') => pages.find((p) => p.route === route)?.doc.locales[locale]?.content ?? []
const flat = (content: readonly Section[]): Section[] =>
  content.flatMap((b) => [b, ...flat(Object.values(b.props).flatMap((v) => (Array.isArray(v) && v[0]?.type && v[0]?.props ? (v as Section[]) : [])))])
/** A section without its look, which a template may change */
const words = (b: Section | undefined) => {
  const { _variant, ...rest } = (b?.props ?? {}) as Record<string, unknown>
  return rest
}
const themeOf = (templateId: string) => FULL_BUILTIN_SITE_TEMPLATES.find((t) => t.id === templateId)?.themeId as string
const preview = (shop: Shop, locale = 'en') => previewSiteTemplates(db, shop, shop.siteId, locale)
const choose = async (shop: Shop, templateId: string, extra: object = {}) =>
  saveSiteTemplate(db, shop, shop.siteId, {
    themeId: themeOf(templateId),
    mode: 'switch_template',
    inquiryAccentPreset: 'indigo',
    applyScope: 'draft_only',
    rearrangeBlocks: true,
    publish: false,
    baseUpdatedAt: (await preview(shop)).updatedAt,
    ...extra,
  })

beforeAll(async () => {
  tdb = await createTestDb()
  db = createEntryDb(tdb.appDriver, 'admin')
}, 120_000)
afterAll(async () => {
  await tdb?.close()
})

describe('a new shop', () => {
  it('gets the whole site from one choice, opening with its trade and no claim', async () => {
    const shop = await openShop(null, ['en', 'zh-CN'])
    const before = await preview(shop)
    expect(before).toMatchObject({ fresh: true, canEdit: true, editing: [] })
    expect(before.choices.map((c) => c.templateId)).toEqual(['T01', 'T02', 'T03', 'T04', 'T05', 'T06', 'T07', 'T08', 'T09', 'T10'])
    const choice = before.choices.find((c) => c.templateId === 'T05')
    expect(choice).toMatchObject({ addedPages: 8, kept: 0, replaced: 0 })

    await choose(shop, 'T05')
    const pages = await pagesOf(shop)
    expect(pages.map((p) => p.route)).toEqual(['/', '/certifications', '/contact', '/factory', '/oem', '/products', '/products/flagship', '/resources'])
    // the picture shown before is the page that was made
    expect(contentOf(pages, '/')).toEqual(choice?.home.content)
    expect(contentOf(pages, '/').find((b) => b.type === 'Hero')?.props).toMatchObject({
      headline: 'Textiles for your collection',
      primaryAction: { link: { kind: 'inquiry' } },
    })
    expect(contentOf(pages, '/', 'zh-CN').find((b) => b.type === 'Hero')?.props).toMatchObject({ headline: '为您的系列选纺织品' })
  })

  it('can publish what it got as it is: the opening, the invitation to ask and the form, in both languages', async () => {
    const shop = await openShop(null, ['en', 'zh-CN'])
    for (const { home, templateId } of (await preview(shop)).choices) {
      const live = withoutUnfilledExamples(home, 'en').content
      expect(live.length, templateId).toBeGreaterThanOrEqual(5)
      expect(live.find((b) => b.type === 'Hero')?.props, templateId).toEqual(home.content.find((b) => b.type === 'Hero')?.props)
    }
    for (const { home } of (await preview(shop, 'zh-CN')).choices) {
      const live = JSON.stringify(withoutUnfilledExamples(home, 'zh-CN').content.map((b) => ({ ...b.props, id: '', _variant: '' })))
      expect(live).not.toMatch(/"[A-Z][a-z]+ [a-z]/)
    }
  })

  it('starts every language from the samples: Traditional Chinese pages from the Chinese ones', async () => {
    const shop = await openShop(null, ['en', 'zh-TW'])
    await choose(shop, 'T01')
    const pages = await pagesOf(shop)
    const live = (locale: 'en' | 'zh-TW') =>
      JSON.stringify(withoutUnfilledExamples({ root: { props: { title: '' } }, content: contentOf(pages, '/', locale) }, locale))
    expect(live('en')).toContain('Tell us what the product is for.')
    expect(live('zh-TW')).toContain('告诉我们')
    expect(live('zh-TW')).not.toContain('Tell us')
  })

  it('has a headline of its own for each of the ten trades', async () => {
    const { choices } = await preview(await openShop())
    const headlines = choices.map((c) => String((c.home.content.find((b) => b.type === 'Hero')?.props as Record<string, unknown>).headline))
    expect(new Set(headlines).size).toBe(10)
    expect(headlines).not.toContain('Home')
  })
})

describe('a shop that already has pages', () => {
  it('replaces the examples a template left there before this change, which claimed things nobody confirmed', async () => {
    const shop = await openShop()
    const old = [
      section('Announcement', 'tpl-lighting-home-1', { tone: 'notice', _variant: 'bar' }),
      section('Hero', 'tpl-lighting-home-2', { headline: 'Home', _variant: 'full-bleed' }),
      section('FeatureStrip', 'tpl-lighting-home-7', { _variant: 'cards' }),
      // the same example with an id the editor gave: the owner put it there
      section('FeatureStrip', 'FeatureStrip-1', {}),
    ]
    const doc = { schemaVersion: 1, locales: { en: { root: { props: { title: 'Home' } }, content: old } } }
    await sql(
      "INSERT INTO page (tenant_id, site_id, route, page_type, status, draft_data, draft_version) VALUES ($1, $2, '/', 'HOME', 'DRAFT', $3::jsonb, 1)",
      [shop.tenantId, shop.siteId, JSON.stringify(doc)],
    )
    const said = (await preview(shop)).choices.find((c) => c.templateId === 'T01')
    expect(said).toMatchObject({ kept: 1, replaced: 3 })
    await choose(shop, 'T01')
    const home = contentOf(await pagesOf(shop), '/')
    expect(JSON.stringify(home)).not.toContain('Free samples')
    expect(home.filter((b) => b.type === 'FeatureStrip').map((b) => b.props.id)).toEqual(['FeatureStrip-1'])
  })

  it('keeps every section its owner made, word for word, through all ten templates one after another', async () => {
    const shop = await openShop()
    await addMyPages(shop)
    for (const { id } of FULL_BUILTIN_SITE_TEMPLATES) {
      await choose(shop, id)
      const pages = await pagesOf(shop)
      for (const [route, mine] of Object.entries(MINE)) {
        const now = new Map(flat(contentOf(pages, route)).map((b) => [b.props.id, b]))
        for (const own of flat(mine)) expect(words(now.get(own.props.id)), `${id} ${route} ${own.props.id}`).toEqual(words(own))
      }
      expect(pages.find((p) => p.route === '/')?.doc.locales.en?.root.props.title).toBe('Mine /')
      // a page the templates know nothing about is not touched at all
      expect(pages.find((p) => p.route === '/about-mei')?.draft_version).toBe(1)
    }
    const [versions] = await sql<{ n: number }>(
      'SELECT count(*)::int AS n FROM page_version v JOIN page p ON p.id = v.page_id WHERE p.tenant_id = $1 AND p.route = $2',
      [shop.tenantId, '/'],
    )
    expect(versions?.n).toBe(10)
  })

  it('does not pile up the examples of the templates tried before', async () => {
    const [once, often] = [await openShop(), await openShop()]
    await addMyPages(once)
    await addMyPages(often)
    await choose(once, 'T06')
    for (const id of ['T01', 'T09', 'T04', 'T06']) await choose(often, id)
    const shape = async (shop: Shop) =>
      (await pagesOf(shop)).map((p) => [
        p.route,
        contentOf([p], p.route)
          .map((b) => b.type)
          .sort(),
      ])
    expect(await shape(often)).toEqual(await shape(once))
  })

  it('keeps an example as soon as the owner changed, styled or hid it', async () => {
    const shop = await openShop()
    await choose(shop, 'T01')
    const home = (await pagesOf(shop)).find((p) => p.route === '/') as StoredPage
    const content = contentOf([home], '/')
    const [announcement, features, trade] = ['Announcement', 'FeatureStrip', 'GlobalTrade'].map((type) => content.find((b) => b.type === type) as Section)
    Object.assign(announcement?.props ?? {}, { text: 'Closed on Friday' })
    Object.assign(features?.props ?? {}, { _style: { fontSize: 20 } })
    Object.assign(trade?.props ?? {}, { hidden: true })
    await sql('UPDATE page SET draft_data = $1::jsonb, draft_version = draft_version + 1 WHERE id = $2', [JSON.stringify(home.doc), home.id])
    await choose(shop, 'T08')
    const now = new Map(contentOf(await pagesOf(shop), '/').map((b) => [b.props.id, b]))
    for (const own of [announcement, features, trade]) expect(words(now.get(own?.props.id as string))).toEqual(words(own))
  })

  it('says beforehand exactly what a template does, and writes nothing to say it', async () => {
    const shop = await openShop()
    await addMyPages(shop)
    await choose(shop, 'T02')
    const before = await pagesOf(shop)
    const said = (await preview(shop)).choices.find((c) => c.templateId === 'T07')
    expect(await pagesOf(shop)).toEqual(before)
    await choose(shop, 'T07')
    const after = await pagesOf(shop)

    const mine = new Set(Object.values(MINE).flatMap((s) => s.map((b) => b.props.id)))
    const looks = (pages: StoredPage[]) =>
      new Map(pages.flatMap((p) => contentOf([p], p.route)).map((b) => [b.props.id, (b.props as Record<string, unknown>)._variant]))
    const total = (pages: StoredPage[]) => pages.filter((p) => p.route !== '/about-mei').reduce((n, p) => n + contentOf([p], p.route).length, 0)
    const [was, is] = [looks(before), looks(after)]
    // six sections on the pages templates work on; the page of the owner's own is outside
    expect(said?.kept).toBe(6)
    expect(said?.restyled).toBe([...mine].filter((id) => was.get(id) !== is.get(id)).length)
    expect(said?.replaced).toBe(total(before) - 6)
    expect(said?.addedSections).toBe(total(after) - 6)
    expect(said?.addedPages).toBe(0)
    expect(contentOf(after, '/')).toEqual(said?.home.content)
  })

  it('waits while a colleague is editing one of the pages, and never for the owner themselves', async () => {
    const shop = await openShop()
    await addMyPages(shop)
    const mei = await member(shop.tenantId, 'Mei', 'ADMIN')
    const before = await pagesOf(shop)
    const lock = (user: string, until: string) =>
      sql(
        `INSERT INTO edit_lock (tenant_id, page_id, holder_user_id, acquired_at, expires_at) VALUES ($1, $2, $3, now() - interval '5 minutes', now() + $4::interval)
         ON CONFLICT (page_id) DO UPDATE SET holder_user_id = EXCLUDED.holder_user_id, expires_at = EXCLUDED.expires_at`,
        [shop.tenantId, before[0]?.id, user, until],
      )
    await lock(mei, '2 minutes')
    expect((await preview(shop)).editing).toEqual([{ name: 'Mei', route: '/' }])
    await expect(choose(shop, 'T03')).rejects.toMatchObject({ code: 'conflict' })
    expect(await pagesOf(shop)).toEqual(before)
    // a change of colors alone touches no page
    await expect(choose(shop, 'T03', { rearrangeBlocks: false })).resolves.toMatchObject({ ok: true })
    await lock(mei, '-1 minute')
    expect((await preview(shop)).editing).toEqual([])
    await lock(shop.userId, '2 minutes')
    await expect(choose(shop, 'T03')).resolves.toMatchObject({ ok: true })
  })

  it('is shown to its own members only', async () => {
    const [shop, other] = [await openShop(), await openShop()]
    await expect(previewSiteTemplates(db, other, shop.siteId, 'en')).rejects.toMatchObject({ code: 'not_found' })
  })
})

describe('colors and fonts the owner chose', () => {
  const GREEN = { color: { primary: '#145339' } }
  const themed = (overrides: object) => openShop({ theme: { id: 'lighting-studio', overrides } })
  const stored = async (shop: Shop) =>
    (await sql<{ theme: { id: string; overrides?: object } }>("SELECT settings -> 'theme' AS theme FROM site WHERE id = $1", [shop.siteId]))[0]?.theme

  it('stay on a template where they are readable, and are answered back', async () => {
    const shop = await themed(GREEN)
    expect(await choose(shop, 'T04')).toMatchObject({ themeId: 'furniture-warm', overrides: GREEN })
    expect(await stored(shop)).toEqual({ id: 'furniture-warm', overrides: GREEN })
  })

  it('give way on a template where they are not, which the answer says', async () => {
    const shop = await themed({ color: { text: '#111111' } })
    expect(await choose(shop, 'T03')).toMatchObject({ themeId: 'machinery-midnight', overrides: {} })
  })

  it('are replaced or put back when asked for by name, never with an unreadable set', async () => {
    const shop = await themed(GREEN)
    const look = { rearrangeBlocks: false }
    expect(await choose(shop, 'T07', { ...look, overrides: {} })).toMatchObject({ overrides: {} })
    expect(await stored(shop)).toEqual({ id: 'packaging-forest' })
    expect(await choose(shop, 'T01', { ...look, overrides: GREEN })).toMatchObject({ overrides: GREEN })
    await expect(choose(shop, 'T01', { ...look, overrides: { color: { text: '#ffffff' } } })).rejects.toMatchObject({ code: 'validation_failed' })
    expect(await stored(shop)).toEqual({ id: 'lighting-studio', overrides: GREEN })
    expect(await pagesOf(shop)).toEqual([])
  })
})

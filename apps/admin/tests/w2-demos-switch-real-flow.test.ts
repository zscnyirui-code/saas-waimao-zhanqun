// Choosing a demo for a shop, on the real database: its pages and its theme come in one save, what the owner made stays, and
// the theme of a demo works wherever the shop's theme is read, up to the page buyers see.
import { randomUUID } from 'node:crypto'
import type { PageData, Theme } from '@platform/sitespec'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { FULL_BUILTIN_SITE_TEMPLATES } from '../../renderer/src/builtin-site-templates.ts'
import { FULL_BLOCK_REGISTRY } from '../../renderer/src/extended-blocks.ts'
import { exampleMarks } from '../../renderer/src/unfilled-examples.ts'
import { type BuiltinDemo, buildPage, DEMO_IDS, DEMO_ROUTES, flat, loadDemos } from '../../renderer/tests/w2-demos-rules.ts'

const env = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => (key: string) => key }))
vi.mock('@/app/actions', () => ({ setLocale: vi.fn() }))
vi.mock('@/app/login/actions', () => ({ signOut: vi.fn() }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: unknown }) => children }))

import { POST as changePack } from '@/app/api/onboarding/industry-pack/route'
import { themeChoiceName } from '@/app/onboarding/theme-look'
import { normalizePagesWorkspacePayload } from '@/app/site/pages/live/site-pages-live-model'
import { defaultBaseTheme } from '@/editor/block-preview'
import { toPuckData } from '@/editor/puck-data'
import { runPublishRelease } from '@/server/editor-publish'
import { parseReleaseVisualSnapshot, type StorefrontPublishTarget } from '@/server/merchant-site-compile'
import { generateOnboardingDraft } from '@/server/onboarding-generate'
import { loadSiteStyle, siteLook } from '@/server/site-style'
import { loadTemplateSnapshot, previewSiteTemplates, saveSiteTemplate } from '@/server/site-template-switch'
import { loadSiteTheme, resolveValidatedBaseThemeId, saveThemeOverrides } from '@/server/site-theme'

type Shop = { tenantId: string; userId: string; siteId: string }
type Section = PageData['content'][number]
type StoredPage = { id: string; route: string; draft_version: number; doc: { locales: Record<string, PageData> } }
type DemoChoice = {
  demoId: string
  industry: string
  themeId: string
  home: PageData
  kept: number
  restyled: number
  replaced: number
  addedSections: number
  addedPages: number
}

const HEADLINES: Record<string, string> = {
  lighting: 'Lighting for your projects',
  small_appliance: 'Home appliances for your market',
  machinery: 'Machines for your production line',
  building_materials: 'Building materials for your next project',
  auto_parts: 'Auto parts for your customers',
  electronics: 'Electronics for your product line',
  packaging: 'Packaging for your products',
  furniture: 'Furniture for your spaces',
  beauty_personal_care: 'Beauty products for your brand',
  textiles: 'Textiles for your collection',
}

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
async function openShop(settings: object | null = null, locales = ['en'], pack = 'lighting'): Promise<Shop> {
  shops += 1
  const tenantId = randomUUID()
  await sql(
    `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ($1, $2::text, $2::text, $2::text, 'MY', $3, '1.0', 'ACTIVE')`,
    [tenantId, `demo-shop-${shops}`, pack],
  )
  const userId = await member(tenantId, 'Owner', 'OWNER')
  await sql('INSERT INTO company_profile (tenant_id) VALUES ($1)', [tenantId])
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
    section('Hero', 'my-hero', { headline: 'Lamps from Penang' }),
    section('Section', 'my-section', { children: [section('Heading', 'my-text', { text: 'Since 1998' })] }),
    section('Heading', 'my-heading', { text: 'Why buyers stay' }),
    section('InquiryForm', 'my-form', { title: 'Write to Mei' }),
  ],
  '/factory': [section('Heading', 'my-hidden', { text: 'Not ready', hidden: true })],
  '/about-mei': [section('Heading', 'my-other', { text: 'Mei' })],
}
const TYPES: Record<string, string> = { '/': 'HOME', '/factory': 'FACTORY', '/about-mei': 'CUSTOM' }
async function addMyPages(shop: Shop) {
  for (const [route, content] of Object.entries(MINE)) {
    const doc = { schemaVersion: 1, locales: { en: { root: { props: { title: `Mine ${route}` } }, content } } }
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
const contentOf = (pages: readonly StoredPage[], route: string, locale = 'en') => pages.find((p) => p.route === route)?.doc.locales[locale]?.content ?? []
const storedThemeOf = async (shop: Shop) =>
  (await sql<{ theme: { id: string; overrides?: object } | null }>("SELECT settings -> 'theme' AS theme FROM site WHERE id = $1", [shop.siteId]))[0]?.theme
/** A section without its look, which a design may change */
const words = (b: Section | undefined) => {
  const { _variant, look, ...rest } = (b?.props ?? {}) as Record<string, unknown>
  return rest
}
/** What a section is apart from its words and its id: kind, look, room in the grid, motion, and what is inside it */
type Shape = { type: string; look: unknown; place: unknown; motion: unknown; inside: Shape[] }
const shapeOf = (block: Section): Shape => {
  const props = block.props as Record<string, unknown>
  const inside = (FULL_BLOCK_REGISTRY.get(block.type)?.slots ?? []).flatMap((slot) => (Array.isArray(props[slot]) ? (props[slot] as Section[]) : []))
  return { type: block.type, look: props._variant ?? props.look, place: props._place, motion: props._motion, inside: inside.map(shapeOf) }
}

const preview = async (shop: Shop, locale = 'en') =>
  (await previewSiteTemplates(db, shop, shop.siteId, locale)) as Awaited<ReturnType<typeof previewSiteTemplates>> & { demos: readonly DemoChoice[] }
const choose = async (shop: Shop, themeId: string, extra: object = {}) =>
  saveSiteTemplate(db, shop, shop.siteId, {
    themeId,
    mode: 'switch_template',
    inquiryAccentPreset: 'indigo',
    applyScope: 'draft_only',
    rearrangeBlocks: true,
    publish: false,
    baseUpdatedAt: (await loadTemplateSnapshot(db, shop)).updatedAt,
    ...extra,
  })
const demoOf = async (id: string) => {
  const { demos, themes } = await loadDemos()
  return { demo: demos.find((d) => d.id === id) as BuiltinDemo, theme: themes.find((t) => t.id === id) as Theme }
}

beforeAll(async () => {
  process.env.DATABASE_URL ??= 'postgresql://local-pglite/test'
  tdb = await createTestDb()
  db = createEntryDb(tdb.appDriver, 'admin')
  env.getDb.mockResolvedValue(db)
}, 120_000)
afterAll(async () => {
  await tdb?.close()
})

describe('a new shop', () => {
  it.each(DEMO_IDS)('gets the pages and the theme of %s in one save, as its picture showed', async (id) => {
    const shop = await openShop()
    const { demo } = await demoOf(id)
    const said = (await preview(shop)).demos.find((d) => d.demoId === id)
    expect(said).toMatchObject({ themeId: id, industry: demo.industry, addedPages: 8, kept: 0, replaced: 0, restyled: 0 })
    expect(await pagesOf(shop)).toEqual([])

    await expect(choose(shop, id)).resolves.toMatchObject({ ok: true, themeId: id })
    expect(await storedThemeOf(shop)).toEqual({ id })
    const pages = await pagesOf(shop)
    expect(pages.map((p) => p.route).sort()).toEqual(Object.values(DEMO_ROUTES).sort())
    expect(contentOf(pages, '/')).toEqual(said?.home.content)
    for (const { kind } of demo.pages) {
      // the design's own sections in its own order and looks, not the industry template's
      expect(contentOf(pages, DEMO_ROUTES[kind]).map(shapeOf), kind).toEqual(buildPage(demo, kind, 'en').content.map(shapeOf))
    }
    const opening = contentOf(pages, '/').find((b) => b.type === 'Hero')?.props as Record<string, unknown> | undefined
    if (opening) expect(opening.headline).toBe(HEADLINES[demo.industry])
  })

  it('is offered the ten templates as before and the twenty demos beside them', async () => {
    const all = await preview(await openShop())
    expect(all.choices.map((c) => c.templateId)).toEqual(FULL_BUILTIN_SITE_TEMPLATES.map((t) => t.id))
    expect(all.demos.map((d) => d.demoId)).toEqual(DEMO_IDS)
  })

  it('gets every language of the shop, each in its own words', async () => {
    const shop = await openShop(null, ['en', 'zh-CN', 'zh-TW'])
    await choose(shop, 'demo3')
    const pages = await pagesOf(shop)
    for (const page of pages) {
      const [en, cn, tw] = ['en', 'zh-CN', 'zh-TW'].map((l) => contentOf(pages, page.route, l))
      expect(cn?.map(shapeOf), page.route).toEqual(en?.map(shapeOf))
      expect(tw?.map(shapeOf), page.route).toEqual(en?.map(shapeOf))
    }
    expect(JSON.stringify(contentOf(pages, '/contact', 'zh-CN'))).toMatch(/询盘/)
    expect(JSON.stringify(contentOf(pages, '/contact', 'zh-TW'))).toMatch(/詢價|詢盤/)
  })

  it('still gets the industry template when it chooses one, not the demo of the same trade', async () => {
    const shop = await openShop()
    const template = FULL_BUILTIN_SITE_TEMPLATES.find((t) => t.industry === 'textiles')
    const said = (await preview(shop)).choices.find((c) => c.templateId === template?.id)
    await choose(shop, template?.themeId as string)
    expect(contentOf(await pagesOf(shop), '/')).toEqual(said?.home.content)
  })
})

describe('a shop that already has pages', () => {
  it('keeps every section its owner made, word for word, through all twenty demos one after another', async () => {
    const shop = await openShop()
    await addMyPages(shop)
    for (const id of DEMO_IDS) {
      await choose(shop, id)
      const pages = await pagesOf(shop)
      for (const [route, mine] of Object.entries(MINE)) {
        const now = new Map(flat(contentOf(pages, route)).map((b) => [b.props.id, b]))
        for (const own of flat(mine)) expect(words(now.get(own.props.id)), `${id} ${route} ${own.props.id}`).toEqual(words(own))
      }
      expect(pages.find((p) => p.route === '/')?.doc.locales.en?.root.props.title).toBe('Mine /')
      expect(pages.find((p) => p.route === '/about-mei')?.draft_version).toBe(1)
    }
    // one step in the saved versions for each choice: that is the way back
    const [versions] = await sql<{ n: number }>(
      "SELECT count(*)::int AS n FROM page_version v JOIN page p ON p.id = v.page_id WHERE p.tenant_id = $1 AND p.route = '/'",
      [shop.tenantId],
    )
    expect(versions?.n).toBe(20)
  }, 60_000)

  it('does not pile up the examples of the designs tried before, whether demo or template', async () => {
    const [once, often] = [await openShop(), await openShop()]
    await addMyPages(once)
    await addMyPages(often)
    await choose(once, 'demo6')
    for (const id of ['demo1', FULL_BUILTIN_SITE_TEMPLATES[3]?.themeId as string, 'demo13', 'demo6']) await choose(often, id)
    const shape = async (shop: Shop) =>
      (await pagesOf(shop)).map((p) => [
        p.route,
        contentOf([p], p.route)
          .map((b) => b.type)
          .sort(),
      ])
    expect(await shape(often)).toEqual(await shape(once))
  })

  it('says beforehand exactly what a demo does, and writes nothing to say it', async () => {
    const shop = await openShop()
    await addMyPages(shop)
    await choose(shop, 'demo2')
    const before = await pagesOf(shop)
    const said = (await preview(shop)).demos.find((d) => d.demoId === 'demo9')
    expect(await pagesOf(shop)).toEqual(before)
    await choose(shop, 'demo9')
    const after = await pagesOf(shop)
    const total = (pages: StoredPage[]) => pages.filter((p) => p.route !== '/about-mei').reduce((n, p) => n + contentOf([p], p.route).length, 0)
    // five sections on the pages a design works on; the page of the owner's own is outside
    expect(said).toMatchObject({ kept: 5, addedPages: 0, replaced: total(before) - 5, addedSections: total(after) - 5 })
    expect(contentOf(after, '/')).toEqual(said?.home.content)
  })

  it('is left alone when the save is out of date, a colleague is editing, or the member may only read', async () => {
    const shop = await openShop()
    await addMyPages(shop)
    const before = await pagesOf(shop)
    await expect(choose(shop, 'demo4', { baseUpdatedAt: '2020-01-01T00:00:00.000000Z' })).rejects.toMatchObject({ code: 'conflict' })

    const mei = await member(shop.tenantId, 'Mei', 'ADMIN')
    await sql("INSERT INTO edit_lock (tenant_id, page_id, holder_user_id, acquired_at, expires_at) VALUES ($1, $2, $3, now(), now() + interval '2 minutes')", [
      shop.tenantId,
      before.find((p) => p.route === '/')?.id,
      mei,
    ])
    await expect(choose(shop, 'demo4')).rejects.toMatchObject({ code: 'conflict' })
    await sql('DELETE FROM edit_lock WHERE tenant_id = $1', [shop.tenantId])

    const reader = { ...shop, userId: await member(shop.tenantId, 'Reader', 'VIEWER') }
    await expect(choose(reader, 'demo4')).rejects.toMatchObject({ code: 'forbidden' })
    // nothing was half done
    expect(await pagesOf(shop)).toEqual(before)
    expect(await storedThemeOf(shop)).toBeNull()
  })

  it('of another owner is neither shown nor changed', async () => {
    const [shop, other] = [await openShop(), await openShop()]
    await addMyPages(shop)
    const before = await pagesOf(shop)
    await expect(previewSiteTemplates(db, other, shop.siteId, 'en')).rejects.toMatchObject({ code: 'not_found' })
    const { updatedAt } = await loadTemplateSnapshot(db, shop)
    await expect(
      saveSiteTemplate(db, other, shop.siteId, {
        themeId: 'demo1',
        mode: 'switch_template',
        inquiryAccentPreset: 'indigo',
        applyScope: 'draft_only',
        rearrangeBlocks: true,
        publish: false,
        baseUpdatedAt: updatedAt,
      }),
    ).rejects.toMatchObject({ code: 'not_found' })
    expect(await pagesOf(shop)).toEqual(before)
    expect(await storedThemeOf(shop)).toBeNull()
  })

  it('refuses a demo that does not exist', async () => {
    const shop = await openShop()
    for (const id of ['demo21', 'demo0', 'demo']) await expect(choose(shop, id)).rejects.toMatchObject({ code: 'invalid_input' })
    expect(await pagesOf(shop)).toEqual([])
  })
})

describe('the theme of a demo, wherever the theme of a shop is read', () => {
  const themed = (id: string, pack?: string) => openShop({ theme: { id } }, ['en'], pack)

  it('is the theme of the editor, of the theme page and of the template centre', async () => {
    const { theme } = await demoOf('demo5')
    const shop = await themed('demo5')
    expect(defaultBaseTheme('demo5')).toEqual(theme)
    expect(resolveValidatedBaseThemeId({ theme: { id: 'demo5' } })).toBe('demo5')
    expect(await loadSiteTheme(db, shop as never, shop.siteId, 'en')).toMatchObject({ ok: true, themeId: 'demo5' })
    expect(await loadTemplateSnapshot(db, shop)).toMatchObject({ themeId: 'demo5' })
    expect((await preview(shop)).themeId).toBe('demo5')
  })

  it('takes colors of the owner’s own, and refuses unreadable ones', async () => {
    const { theme } = await demoOf('demo5')
    const shop = await themed('demo5')
    const save = async (overrides: object) =>
      saveThemeOverrides(db, shop as never, { siteId: shop.siteId, overrides, baseUpdatedAt: (await loadTemplateSnapshot(db, shop)).updatedAt, uiLocale: 'en' })
    expect(await save({ color: { text: theme.tokens.color.background } })).toMatchObject({ ok: false })
    expect(await storedThemeOf(shop)).toEqual({ id: 'demo5' })
    const own = { color: { primary: theme.tokens.color.accent, onPrimary: theme.tokens.color.onAccent } }
    expect(await save(own)).toMatchObject({ ok: true })
    expect(await storedThemeOf(shop)).toEqual({ id: 'demo5', overrides: own })
  })

  it('is what the brand page shows', async () => {
    const { theme } = await demoOf('demo8')
    const shop = await themed('demo8')
    expect(await loadSiteStyle(db, shop)).toMatchObject({ themeName: theme.name, primary: theme.tokens.color.primary, headingFont: theme.tokens.font.heading })
    const look = await db.asTenant({ ...shop, actor: 'MEMBER', readOnly: true }, (tx) => siteLook(tx, shop.tenantId))
    expect(look).toMatchObject({ primaryColor: theme.tokens.color.primary, backgroundColor: theme.tokens.color.background })
  })

  it('has its name on the page list and in the set-up', async () => {
    const { theme } = await demoOf('demo12')
    const site = { id: randomUUID(), settings: { theme: { id: 'demo12' } }, theme: { id: 'demo12' } }
    const listed = JSON.stringify(normalizePagesWorkspacePayload({ site, pages: [] }, 'en'))
    expect(listed).toContain(theme.name.en)
    expect(themeChoiceName('A', 'demo12', 'zh-CN')).toContain(theme.name['zh-CN'])
  })

  it('stays in a release that is rolled back to', () => {
    expect(parseReleaseVisualSnapshot({ theme: { id: 'demo17' } }).theme).toEqual({ id: 'demo17' })
  })

  it('stays through the set-up steps and goes when the shop changes its trade', async () => {
    const shop = await themed('demo1')
    env.session = shop
    await generateOnboardingDraft(db, shop, { scheme: 'A', theme: 'technical', builtinThemeId: 'demo1', locale: 'en' })
    expect(await storedThemeOf(shop)).toMatchObject({ id: 'demo1' })

    const { demos } = await loadDemos()
    const lighting = demos.find((d) => d.industry === 'lighting') as BuiltinDemo
    const other = await themed(lighting.id)
    env.session = other
    const origin = 'https://admin.zhanqun.test'
    const res = await changePack(
      new Request(`${origin}/api/onboarding/industry-pack`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin },
        body: JSON.stringify({ industryCode: 'small_appliance' }),
      }),
    )
    expect(res.status).toBe(200)
    expect(await storedThemeOf(other)).toEqual({ id: 'appliance-minimal' })
  })
})

describe('publishing a demo as it is', () => {
  it.each(DEMO_IDS)(
    '%s: every section is on the buyer page, in the theme of the demo',
    async (id) => {
      const { theme } = await demoOf(id)
      const shop = await openShop()
      env.session = shop
      await choose(shop, id)
      const pages = await pagesOf(shop)
      const files = new Map<string, string>()
      const target = {
        siteEngine: {
          validatePlatformSubdomain: (label: string) => ({ allowed: true, normalizedLabel: label }),
          allocatePlatformSubdomain: (_tenantId: string, label: string) => `${label}.sites.neutral-host.test`,
          publishStaticRelease: async (input: { releaseId: string; files: Record<string, { content: unknown }> }) => {
            for (const [path, file] of Object.entries(input.files)) files.set(path, String(file.content))
            return { storagePrefix: `releases/${input.releaseId}` }
          },
        },
      } as unknown as StorefrontPublishTarget
      const home = pages.find((p) => p.route === '/') as StoredPage
      const result = await runPublishRelease(toPuckData(home.doc.locales.en as PageData), 'en', {
        target: { siteId: shop.siteId, pageId: home.id, expectedDraftVersion: home.draft_version },
        storefrontTarget: target,
      })
      expect(result).toMatchObject({ ok: true })

      const missing: string[] = []
      for (const page of pages) {
        const doc = page.doc.locales.en as PageData
        const html = files.get(page.route === '/' ? 'index.html' : `${page.route.slice(1)}/index.html`) ?? ''
        const main = /<main[^>]*>([\s\S]*)<\/main>/.exec(html)?.[1] ?? ''
        const left = new Set(exampleMarks(doc, 'en').flatMap((mark) => (mark.left ? [mark.id] : [])))
        for (const block of doc.content) if (left.has(block.props.id) || !main.includes(block.props.id)) missing.push(`${page.route} ${block.type}`)
      }
      expect(missing).toEqual([])
      const css = [...files].flatMap(([name, content]) => (name.endsWith('.css') ? [content.toLowerCase()] : [])).join('')
      expect(css).toContain(theme.tokens.color.primary.toLowerCase())
      expect(css).toContain(theme.tokens.color.background.toLowerCase())
    },
    60_000,
  )
})

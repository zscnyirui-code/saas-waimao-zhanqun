// @vitest-environment happy-dom
// A shop that takes a demo gets its photos along with its design, never its words: where the library draws a stand-in for goods,
// stories and the works, a starter photo from the gallery's list for the demo's trade stands, whatever industry the shop is registered under: sign-up
// registers nearly every shop as lighting. The library, the ten templates and whatever the owner made stay as they are. Real
// database, real save, real publish.
import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { MESSAGES } from '@platform/i18n'
import { type BlockRenderContext, renderBlock } from '@platform/renderer/block-html'
import { exampleDrawing } from '@platform/renderer/example-content'
import { STARTER_CC0_MEDIA } from '@platform/renderer/starter-cc0-media'
import type { PageData, Theme } from '@platform/sitespec'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { FULL_BUILTIN_SITE_TEMPLATES } from '../../renderer/src/builtin-site-templates.ts'
import { FULL_BLOCK_REGISTRY } from '../../renderer/src/extended-blocks.ts'
import { type BuiltinDemo, buildPage, DEMO_IDS, DEMO_ROUTES, flat, loadDemos } from '../../renderer/tests/w2-demos-rules.ts'

const env = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn(), templates: vi.fn(), demos: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => (key: string) => key }))
vi.mock('@/app/editor/actions', () => ({ createHomeAction: vi.fn(), loadThemeAction: vi.fn(), saveThemeAction: vi.fn(), themeEditAction: vi.fn() }))
vi.mock('@/app/editor/template-start-action', () => ({ templateChoicesAction: env.templates, demoChoicesAction: env.demos }))

import { TemplateStart } from '@/app/editor/template-start'
import { toPuckData } from '@/editor/puck-data'
import { sampleProps } from '@/editor/section-catalog'
import { runPublishRelease } from '@/server/editor-publish'
import type { StorefrontPublishTarget } from '@/server/merchant-site-compile'
import { loadTemplateSnapshot, previewSiteTemplates, saveSiteTemplate } from '@/server/site-template-switch'

type Section = PageData['content'][number]
type Shop = { tenantId: string; userId: string; siteId: string }
type StoredPage = { id: string; route: string; draft_version: number; doc: { locales: Record<string, PageData> } }
type Language = 'en' | 'zh-CN' | 'zh-TW'

let tdb: TestDb
let db: ReturnType<typeof createEntryDb>
let shops = 0

// ---------------------------------------------------------------- a shop

const sql = <T>(text: string, params: unknown[] = []) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(text, params)).rows
  })
/** A shop still in its set-up may have no industry yet */
async function openShop(industry: string | null, mine: Record<string, Section[]> = {}, locales: Language[] = ['en']): Promise<Shop> {
  shops += 1
  const [tenantId, userId] = [randomUUID(), randomUUID()]
  await sql(
    `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ($1, $2::text, $2::text, $2::text, 'MY', $3, $4, $5)`,
    [tenantId, `photo-shop-${shops}`, industry, industry && '1.0', industry ? 'ACTIVE' : 'ONBOARDING'],
  )
  await sql('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $3)', [userId, `${userId}@shop.test`, 'Owner'])
  await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [tenantId, userId])
  await sql('INSERT INTO company_profile (tenant_id) VALUES ($1)', [tenantId])
  const [site] = await sql<{ id: string }>('INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, $2, $3) RETURNING id', [
    tenantId,
    locales[0],
    locales,
  ])
  for (const [route, content] of Object.entries(mine)) {
    const doc = { schemaVersion: 1, locales: { en: { root: { props: { title: `Mine ${route}` } }, content } } }
    const type = { '/': 'HOME', '/factory': 'FACTORY' }[route] ?? 'CUSTOM'
    await sql("INSERT INTO page (tenant_id, site_id, route, page_type, status, draft_data, draft_version) VALUES ($1, $2, $3, $4, 'DRAFT', $5::jsonb, 1)", [
      tenantId,
      site?.id,
      route,
      type,
      JSON.stringify(doc),
    ])
  }
  return { tenantId, userId, siteId: site?.id as string }
}
const choose = async (shop: Shop, themeId: string) =>
  saveSiteTemplate(db, shop, shop.siteId, {
    themeId,
    mode: 'switch_template',
    inquiryAccentPreset: 'indigo',
    applyScope: 'draft_only',
    rearrangeBlocks: true,
    publish: false,
    baseUpdatedAt: (await loadTemplateSnapshot(db, shop)).updatedAt,
  })
const pagesOf = (shop: Shop) =>
  sql<StoredPage>('SELECT id, route, draft_version, draft_data AS doc FROM page WHERE tenant_id = $1 ORDER BY route', [shop.tenantId])
const contentOf = (pages: readonly StoredPage[], route: string, locale: Language = 'en') =>
  pages.find((p) => p.route === route)?.doc.locales[locale]?.content ?? []
const demoOf = async (id: string) => (await loadDemos()).demos.find((d) => d.id === id) as BuiltinDemo
const themeOf = async (id: string) => (await loadDemos()).themes.find((t) => t.id === id) as Theme

// ---------------------------------------------------------------- what is drawn

const DRAWINGS = new Map(
  ['landscape', 'jar', 'lamp', 'box', 'person', 'logo', 'evening', 'harbor', 'hall'].flatMap((name, n) => {
    const id = `00000000-0000-4000-8000-0000000e000${n + 1}`
    return [exampleDrawing(id)?.src as string, `/api/merchant/assets/${id.replaceAll('-', '')}/content`].map((src) => [src, name] as const)
  }),
)
const GOODS_AND_STORIES = [
  'ProductGrid',
  'RelatedProducts',
  'ProductGallery',
  'Catalog',
  'Purchase',
  'CategoryGrid',
  'CaseStudies',
  'ArticleList',
  'AboutStory',
]
const SECTIONS_WITH_PHOTOS = [...GOODS_AND_STORIES, 'FactoryGallery']
/** What the canvas asks the editor's server for: the id of a picture without its dashes */
const canvasAddress = (assetId: string) => `/api/merchant/assets/${assetId.replaceAll('-', '')}/content`
/** A toy locomotive and a telephone of 1876: nothing their trades sell today */
const MUSEUM_PIECES = ['cc0-machinery-logistics', 'cc0-electronics-application']
/** The starter photo behind an address, on the canvas or in a release */
const photoOf = (src: string) => STARTER_CC0_MEDIA.find((item) => src.includes(`/${item.slug}.`) || src === canvasAddress(item.assetId))

/** One section as the site draws it for a shop that has no products, certificates or facts yet */
function draw(section: Section, theme: Theme, locale: Language) {
  const ctx = {
    settings: { defaultLocale: locale, contact: {}, header: { inquiryButton: { enabled: true, label: {} }, nav: [] } },
    locale,
    pagesById: new Map(),
    assets: new Map(),
    publicProductsById: new Map(),
    productSpecRows: () => [],
    certificateNames: () => [],
    siteInquiryHref: () => '#',
    attachmentCopy: {},
    basketAddLabel: '',
    theme,
    canonicalUrl: '',
    hasPageInquiryForm: false,
    keepInquiryAnchor: true,
    inquiryAnchorAssigned: false,
    lcpAssigned: false,
  } as unknown as BlockRenderContext
  const box = document.createElement('div')
  box.innerHTML = renderBlock(section as never, ctx)
  for (const el of box.querySelectorAll('script, style')) el.remove()
  return {
    pictures: [...box.querySelectorAll('img')].map((img) => ({ src: img.getAttribute('src') ?? '', alt: img.getAttribute('alt') ?? '' })),
    text: box.textContent?.replace(/\s+/g, ' ').trim() ?? '',
  }
}
/** Photos and drawings in the order they stand in, by name */
const picturesIn = (root: ParentNode) =>
  [...root.querySelectorAll('img')].map((img) => {
    const src = img.getAttribute('src') ?? ''
    return photoOf(src)?.slug ?? DRAWINGS.get(src) ?? src
  })

/** Every word of the public example shops that names goods */
const EXAMPLE_NAMES =
  /Pendant lamp|LED bulb|floodlight|Coffee tool set|Countertop oven|Pump unit|Furnace plant|Meeting table|Dining set|Cane chair|Patterned fabric|Embroidered garment|Signal lamp|Steering wheel|Fleet service|Circuit board|Rack cabling|Relief tile|Facade panel|Amber bottle|Printed box|Serum vial|Bath salts|吊灯|泵组|会议桌|信号灯|方向盘|电路板|浮雕瓷砖|棕色精油瓶|精华小瓶/i
/** The stored words: everything but what describes a photo */
const wordsStored = (content: readonly Section[]) => JSON.stringify(content, (key, value) => (key === 'alt' ? undefined : value))

const section = (type: string, id: string, props: Record<string, unknown>): Section =>
  ({ type, props: { ...structuredClone(FULL_BLOCK_REGISTRY.get(type)?.defaults ?? {}), ...props, id, _v: 1 } }) as unknown as Section

const GOODS = { ProductGrid: '.block-productgrid', RelatedProducts: '.block-relatedproducts', Catalog: '.block-catalog', CategoryGrid: '.block-categorygrid' }
/** The photos of each section of goods on the public site of a demo, by page, section type and place among those */
async function publicGoods(demo: BuiltinDemo): Promise<Map<string, string[]>> {
  const { demoSiteFile } = await import('../../www/src/server/demo-site.ts')
  const goods = new Map<string, string[]>()
  for (const { kind } of demo.pages) {
    const box = document.createElement('div')
    box.innerHTML = String(demoSiteFile(demo.id, DEMO_ROUTES[kind].split('/').filter(Boolean))?.body)
    for (const [type, selector] of Object.entries(GOODS))
      for (const [n, element] of [...box.querySelectorAll(selector)].entries()) goods.set(`${kind} ${type} ${n}`, picturesIn(element))
  }
  return goods
}
/** The gallery's goods photos for a demo: what the public sites of its trade show for goods, photos that fit any trade included */
async function galleryList(demo: BuiltinDemo): Promise<string[]> {
  const trade = (await loadDemos()).demos.filter((d) => d.industry === demo.industry)
  const list = [...new Set((await Promise.all(trade.map(publicGoods))).flatMap((goods) => [...goods.values()].flat()))]
  expect(list.length, demo.industry).toBeGreaterThanOrEqual(3)
  for (const slug of list) expect(slug).toMatch(/^cc0-/)
  for (const slug of MUSEUM_PIECES) expect(list).not.toContain(slug)
  return list
}

async function publish(shop: Shop): Promise<Map<string, Element>> {
  env.session = shop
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
  const home = (await pagesOf(shop)).find((p) => p.route === '/') as StoredPage
  const result = await runPublishRelease(toPuckData(home.doc.locales.en as PageData), 'en', {
    target: { siteId: shop.siteId, pageId: home.id, expectedDraftVersion: home.draft_version },
    storefrontTarget: target,
  })
  expect(result).toMatchObject({ ok: true })
  return new Map(
    [...files].flatMap(([name, html]) => {
      const main = name.endsWith('.html') ? /<main[^>]*>([\s\S]*)<\/main>/.exec(html)?.[1] : undefined
      if (main === undefined) return []
      const box = document.createElement('div')
      box.innerHTML = main
      return [[name, box] as const]
    }),
  )
}

beforeAll(async () => {
  process.env.DATABASE_URL ??= 'postgresql://local-pglite/test'
  tdb = await createTestDb()
  db = createEntryDb(tdb.appDriver, 'admin')
  env.getDb.mockResolvedValue(db)
  // an industry added later
  for (const [code, zh, en] of [['electronics', '电子产品', 'Electronics']]) {
    await sql('INSERT INTO industry_pack (code, names) VALUES ($1, $2::jsonb) ON CONFLICT (code) DO NOTHING', [code, JSON.stringify({ 'zh-CN': zh, en })])
    await sql(
      `INSERT INTO pack_version (pack_id, version, status, changelog, published_at)
       SELECT id, '1.0', 'PUBLISHED', '{"zh-CN":"初始版本","en":"Initial release"}', now() FROM industry_pack WHERE code = $1
       ON CONFLICT (pack_id, version) DO NOTHING`,
      [code],
    )
  }
}, 120_000)
afterAll(async () => {
  await tdb?.close()
})

// ----------------------------------------------------------------

describe('taking a demo', () => {
  /** Compares what was saved with the demo built from the library alone: the same words, and photos where it has drawings */
  async function check(shop: Shop, demo: BuiltinDemo, list: readonly string[], locales: readonly Language[] = ['en']) {
    const [pages, theme] = [await pagesOf(shop), await themeOf(demo.id)]
    const wrong: string[] = []
    let photos = 0
    for (const locale of locales) {
      for (const { kind } of demo.pages) {
        const saved = flat(contentOf(pages, DEMO_ROUTES[kind], locale))
        const plain = flat(buildPage(demo, kind, locale).content)
        expect(
          saved.map((b) => b.type),
          `${demo.id} ${kind}`,
        ).toEqual(plain.map((b) => b.type))
        saved.forEach((block, n) => {
          const where = `${demo.id} ${locale} ${kind} ${block.type}`
          // what a container holds is looked at by itself
          if ((FULL_BLOCK_REGISTRY.get(block.type)?.slots ?? []).length > 0) return
          const { headline, title } = block.props as Record<string, unknown>
          // the headline of the trade and the name of the page are the design's, as with a template; the rest is the library's
          const opening = block.type === 'Hero' ? { headline } : block.type === 'PageHeader' ? { title } : {}
          const built = { ...plain[n], props: { ...plain[n]?.props, ...opening } } as Section
          const [now, library] = [draw(block, theme, locale), draw(built, theme, locale)]
          if (now.text !== library.text) wrong.push(`${where}: says "${now.text}" for "${library.text}"`)
          if (now.pictures.length !== library.pictures.length) wrong.push(`${where}: ${now.pictures.length} pictures for ${library.pictures.length}`)
          const fresh: string[] = []
          now.pictures.forEach(({ src, alt }, i) => {
            const was = DRAWINGS.get(library.pictures[i]?.src ?? '')
            if (!was || was === 'person' || was === 'logo') {
              if (was && src !== library.pictures[i]?.src) wrong.push(`${where}: a photo for a ${was}`)
              return
            }
            if (!SECTIONS_WITH_PHOTOS.includes(block.type)) return
            const photo = photoOf(src)
            if (!photo) return void wrong.push(`${where}: still draws the ${DRAWINGS.get(src) ?? src.slice(0, 40)}`)
            photos += 1
            fresh.push(photo.slug)
            if (!list.includes(photo.slug)) wrong.push(`${where}: ${photo.slug} is not in the gallery's list for ${demo.industry}`)
            if (!existsSync(join(__dirname, '../public', photo.publicPath))) wrong.push(`${where}: ${photo.file} is not there`)
            // a photo is described by what it shows, in the page's language
            if (alt === library.pictures[i]?.alt || /\p{Script=Han}/u.test(alt) !== (locale !== 'en')) wrong.push(`${where}: calls the photo "${alt}"`)
          })
          if (fresh.length > 1 && new Set(fresh).size === 1) wrong.push(`${where}: the same photo ${fresh.length} times`)
        })
      }
      // the headline names the trade, which may be the word for its goods; no card or line below it may
      const belowHeadline = (page: StoredPage) =>
        flat(page.doc.locales[locale]?.content ?? []).map((b) => (b.type === 'Hero' ? ({ ...b, props: { ...b.props, headline: '' } } as Section) : b))
      const everything = pages.map((page) => wordsStored(belowHeadline(page).filter((b) => !FULL_BLOCK_REGISTRY.get(b.type)?.slots?.length))).join()
      if (EXAMPLE_NAMES.test(everything)) wrong.push(`${demo.id} ${locale}: stores ${EXAMPLE_NAMES.exec(everything)}`)
    }
    expect(wrong).toEqual([])
    return photos
  }

  const withoutIds = (pages: readonly StoredPage[]) =>
    pages.map(({ route, doc }) => JSON.stringify([route, doc], (key, value) => (key === 'id' ? undefined : value)))

  describe.each(DEMO_IDS)('%s', (id) => {
    it.each(['lighting', 'small_appliance', 'machinery', null])('brings the photos of its own trade to a shop registered as %s', async (industry) => {
      const demo = await demoOf(id)
      const shop = await openShop(industry)
      await choose(shop, id)
      const list = await galleryList(demo)
      expect(await check(shop, demo, list)).toBeGreaterThan(0)

      // the goods are the ones the public site shows, in its order; cards it leaves out come after them, from the same list
      const [pages, theme, shownPublicly] = [await pagesOf(shop), await themeOf(id), await publicGoods(demo)]
      const wrong: string[] = []
      for (const { kind } of demo.pages) {
        const content = flat(contentOf(pages, DEMO_ROUTES[kind]))
        for (const type of Object.keys(GOODS))
          for (const [n, block] of content.filter((b) => b.type === type).entries()) {
            const here = draw(block, theme, 'en').pictures.map(({ src }) => photoOf(src)?.slug ?? src.slice(0, 40))
            const there = shownPublicly.get(`${kind} ${type} ${n}`)
            if (!there) wrong.push(`${kind} ${type}: not on the public site`)
            for (const slug of here) if (!list.includes(slug)) wrong.push(`${kind} ${type}: ${slug}`)
            if (there && here.slice(0, there.length).join() !== there.join()) wrong.push(`${kind} ${type}: ${here} for ${there}`)
          }
      }
      expect(wrong).toEqual([])
    })

    it('is the same for every shop, in the panel and once saved', async () => {
      const saved: string[][] = []
      for (const industry of ['lighting', 'small_appliance', 'machinery', 'furniture', null]) {
        const shop = await openShop(industry)
        const said = (await previewSiteTemplates(db, shop, shop.siteId, 'en', 'demos')).demos.find((d) => d.demoId === id)
        await choose(shop, id)
        const pages = await pagesOf(shop)
        expect(contentOf(pages, '/'), String(industry)).toEqual(said?.home.content)
        saved.push(withoutIds(pages))
      }
      for (const other of saved) expect(other).toEqual(saved[0])
    })
  })

  it.each(['machinery', 'electronics', 'lighting'])(
    'a shop of %s never gets a museum piece for its goods, stories or works, whichever demo it takes',
    async (industry) => {
      const wrong: string[] = []
      let photos = 0
      for (const demo of (await loadDemos()).demos) {
        const shop = await openShop(industry)
        await choose(shop, demo.id)
        const theme = await themeOf(demo.id)
        for (const page of await pagesOf(shop)) {
          for (const block of flat(contentOf([page], page.route)).filter((b) => SECTIONS_WITH_PHOTOS.includes(b.type))) {
            const shown = draw(block, theme, 'en').pictures.flatMap(({ src }) => photoOf(src)?.slug ?? [])
            photos += shown.length
            for (const slug of shown) if (MUSEUM_PIECES.includes(slug)) wrong.push(`${demo.id} ${page.route} ${block.type}: ${slug}`)
          }
        }
      }
      expect(photos).toBeGreaterThan(5)
      expect(wrong).toEqual([])
    },
    60_000,
  )

  it('in Chinese the words stay the library’s and the photos are described in Chinese', async () => {
    const demo = await demoOf('demo8')
    const locales: Language[] = ['en', 'zh-CN', 'zh-TW']
    const shop = await openShop('lighting', {}, locales)
    await choose(shop, 'demo8')
    expect(await check(shop, demo, await galleryList(demo), locales)).toBeGreaterThan(0)
  })
})

describe('buyers and the panel see what was saved', () => {
  it.each(['demo1', 'demo8'])(
    '%s: photos on the published pages, in no section of goods, stories or the works a drawing',
    async (id) => {
      const shop = await openShop('lighting')
      await choose(shop, id)
      const files = await publish(shop)
      const list = await galleryList(await demoOf(id))
      const wrong: string[] = []
      let photos = 0
      for (const page of await pagesOf(shop)) {
        const html = files.get(page.route === '/' ? 'index.html' : `${page.route.slice(1)}/index.html`) as Element
        for (const el of html.querySelectorAll('h1')) el.remove()
        expect(html.textContent, page.route).not.toMatch(EXAMPLE_NAMES)
        for (const block of flat(contentOf([page], page.route)).filter((b) => SECTIONS_WITH_PHOTOS.includes(b.type))) {
          const drawn = html.querySelector(`#${CSS.escape(String(block.props.id))}, [id$="${block.props.id}"]`)
          if (!drawn) {
            wrong.push(`${page.route} ${block.type} is not on the page`)
            continue
          }
          const pictures = picturesIn(drawn)
          for (const name of pictures.filter((n) => n.startsWith('cc0-'))) {
            photos += 1
            if (!list.includes(name)) wrong.push(`${page.route} ${block.type}: ${name}`)
          }
          for (const name of pictures) if ([...DRAWINGS.values()].includes(name)) wrong.push(`${page.route} ${block.type}: ${name}`)
        }
      }
      expect(wrong).toEqual([])
      expect(photos).toBeGreaterThan(5)
    },
    60_000,
  )

  it('the picture in the panel shows the photos the save writes and buyers get', async () => {
    const shop = await openShop('lighting')
    const said = await previewSiteTemplates(db, shop, shop.siteId, 'en')
    const demo8 = said.demos.filter((d) => d.demoId === 'demo8')
    env.templates.mockResolvedValue({ ok: true, ...said, demos: [] })
    env.demos.mockResolvedValue({ ok: true, ...said, choices: [], demos: demo8 })
    vi.stubGlobal('IntersectionObserver', undefined)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const host = document.body.appendChild(document.createElement('div'))
    const root = createRoot(host)
    const settle = () => act(async () => new Promise((done) => setTimeout(done, 50)))
    const place = { uiLocale: 'en' as const, contentLocale: 'en' as const, canEdit: true, siteId: shop.siteId, pageId: null, requiredBlockIds: [] }
    try {
      await act(async () =>
        root.render(h(NextIntlClientProvider, { locale: 'en', messages: MESSAGES.en }, h(TemplateStart, { ...place, onApplied: () => {} }))),
      )
      await settle()
      await act(async () => host.querySelector<HTMLElement>('[data-demos-show]')?.click())
      await settle()
      const small = host.querySelector('[data-demo-id="demo8"] [data-look-thumbnail]')?.shadowRoot as ShadowRoot
      const inCard = picturesIn(small)
      await act(async () => host.querySelector<HTMLElement>('[data-demo-id="demo8"]')?.click())
      await settle()
      const inPanel = picturesIn(host.querySelector('[data-demo-picked="demo8"] [data-look-thumbnail]')?.shadowRoot as ShadowRoot)

      await choose(shop, 'demo8')
      expect(contentOf(await pagesOf(shop), '/')).toEqual(demo8[0]?.home.content)
      const live = picturesIn((await publish(shop)).get('index.html') as Element)
      expect(live.filter((name) => name.startsWith('cc0-')).length).toBeGreaterThan(5)
      expect(inPanel).toEqual(live)
      expect(inCard).toEqual(live)
    } finally {
      await act(async () => root.unmount())
      host.remove()
      vi.unstubAllGlobals()
    }
  }, 60_000)
})

describe('from one design to the next', () => {
  const LIGHTING = FULL_BUILTIN_SITE_TEMPLATES.find((t) => t.industry === 'lighting')?.themeId as string
  const STEPS = ['demo1', 'demo8', LIGHTING, 'demo1']
  const everyPage = async (shop: Shop) =>
    Object.fromEntries(
      (await pagesOf(shop)).map((page) => [page.route, page.doc.locales.en?.content.map(({ type, props }) => ({ type, props: { ...props, id: '' } }))]),
    )
  const anonymous = (value: unknown) => JSON.parse(JSON.stringify(value, (key, item) => (key === 'id' ? undefined : item)))
  const edit = async (shop: Shop, route: string, change: (content: Section[]) => void) => {
    const page = (await pagesOf(shop)).find((p) => p.route === route) as StoredPage
    change(page.doc.locales.en?.content as Section[])
    await sql('UPDATE page SET draft_data = $1::jsonb, draft_version = draft_version + 1 WHERE id = $2', [JSON.stringify(page.doc), page.id])
  }

  it('demo1, demo8, a lighting template, demo1: every step leaves exactly what a new shop would get', async () => {
    const shop = await openShop('lighting')
    for (const themeId of STEPS) {
      await choose(shop, themeId)
      const fresh = await openShop('lighting')
      await choose(fresh, themeId)
      expect(anonymous(await everyPage(shop)), themeId).toEqual(anonymous(await everyPage(fresh)))
    }
  })

  it('an edited section comes along through every step, once, with its photos, and nothing piles up around it', async () => {
    const shop = await openShop('lighting')
    await choose(shop, 'demo1')
    // new words over the example cards, which keep the photos they came with
    const own = new Map<string, Section>()
    await edit(shop, '/', (content) => {
      for (const type of ['ProductGrid', 'FactoryGallery']) {
        const block = content.find((b) => b.type === type) as Section
        ;(block.props as Record<string, unknown>).title = `${type} of Penang`
        own.set(type, structuredClone(block))
      }
    })
    const words = (block: Section | undefined) => {
      const { _variant, look, ...rest } = (block?.props ?? {}) as Record<string, unknown>
      return rest
    }
    for (const themeId of STEPS.slice(1)) {
      await choose(shop, themeId)
      const now = contentOf(await pagesOf(shop), '/')
      const fresh = await openShop('lighting')
      await choose(fresh, themeId)
      const plain = contentOf(await pagesOf(fresh), '/')
      for (const [type, block] of own) {
        const found = now.filter((b) => b.props.id === block.props.id)
        expect(found, `${themeId} ${type}`).toHaveLength(1)
        expect(words(found[0]), `${themeId} ${type}`).toEqual(words(block))
      }
      // the owner's two, and the design's sections they do not stand in for
      const count = (blocks: readonly Section[], type: string) => blocks.filter((b) => b.type === type).length
      for (const type of new Set([...now, ...plain].map((b) => b.type))) {
        expect(count(now, type), `${themeId} ${type}`).toBe(Math.max(count(plain, type), own.has(type) ? 1 : 0))
      }
    }
  })

  it('still knows its own samples when the shop has changed its industry in between', async () => {
    const [shop, fresh] = [await openShop('lighting'), await openShop('furniture')]
    await choose(shop, 'demo8')
    await sql("UPDATE tenant SET industry_pack = 'furniture' WHERE id = $1", [shop.tenantId])
    const said = (await previewSiteTemplates(db, shop, shop.siteId, 'en')).demos.find((d) => d.demoId === 'demo1')
    expect(said).toMatchObject({ kept: 0, addedPages: 0 })
    await choose(shop, 'demo1')
    await choose(fresh, 'demo1')
    expect(anonymous(await everyPage(shop))).toEqual(anonymous(await everyPage(fresh)))
  })

  it('a photo the owner chose makes the section theirs', async () => {
    const shop = await openShop('lighting')
    await choose(shop, 'demo1')
    const [mine, alt] = [randomUUID(), 'Our hall in Penang']
    await edit(shop, '/', (content) => {
      const items = (content.find((b) => b.type === 'FactoryGallery')?.props as Record<string, unknown>).items as { image: unknown }[]
      ;(items[0] as { image: unknown }).image = { assetId: mine, alt }
    })
    for (const themeId of ['demo8', LIGHTING, 'demo1']) {
      await choose(shop, themeId)
      expect(JSON.stringify(contentOf(await pagesOf(shop), '/')).split(mine), themeId).toHaveLength(2)
    }
  })
})

describe('the headline of a demo', () => {
  const LOCALES: Language[] = ['en', 'zh-CN', 'zh-TW']
  const PROMISE =
    /\p{Nd}|\bwe(?: will|['’]ll| make| build| produce| guarantee)\b|\b(?:made|built|printed|cut|tailored) (?:to|from) your\b|guarantee|warrant|certified|\b(?:ISO|CE|RoHS|UL|FDA)\b|我们|我們|保证|保證|承诺|承諾|质保|保固|认证|認證/iu
  /** The first words of a home page: the headline of its first Hero, or the title of the page header it opens with */
  const opening = (content: readonly Section[]) => {
    const block = flat(content).find((b) => b.type === 'Hero' || b.type === 'PageHeader') as Section
    const field = block?.type === 'Hero' ? 'headline' : 'title'
    return { block, field, text: String((block?.props as Record<string, unknown>)?.[field] ?? '') }
  }
  /** What www says for the same demo, read from the page it serves */
  async function publicHeadline(id: string, locale: Language): Promise<string> {
    const { demoSiteFile } = await import('../../www/src/server/demo-site.ts')
    const file = demoSiteFile(id, locale === 'en' ? [] : [locale])
    const box = document.createElement('div')
    box.innerHTML = /<main[^>]*>([\s\S]*)<\/main>/.exec(String(file?.body))?.[1] ?? ''
    return box.querySelector('h1')?.textContent?.trim() ?? ''
  }

  it('is its own in every language, promises nothing, and is the one www shows for it', async () => {
    const said: Record<string, string[]> = { en: [], 'zh-CN': [], 'zh-TW': [] }
    for (const id of DEMO_IDS) {
      const shop = await openShop('lighting', {}, LOCALES)
      await choose(shop, id)
      const pages = await pagesOf(shop)
      for (const locale of LOCALES) {
        const { text } = opening(contentOf(pages, '/', locale))
        expect(text, `${id} ${locale}`).toMatch(locale === 'en' ? /^[^\p{Script=Han}]+$/u : /\p{Script=Han}/u)
        expect(text, `${id} ${locale}`).not.toMatch(PROMISE)
        expect(text, `${id} ${locale}`).toBe(await publicHeadline(id, locale))
        said[locale]?.push(text)
      }
    }
    for (const locale of LOCALES)
      expect(
        said[locale]?.filter((text, n, all) => all.indexOf(text) !== n),
        `${locale}: said by two demos`,
      ).toEqual([])
  }, 120_000)

  it('gives way to the next one while untouched, also between the two demos of a trade', async () => {
    const shop = await openShop('lighting')
    let before = ''
    for (const id of ['demo1', 'demo11', 'demo8', 'demo18', 'demo1']) {
      await choose(shop, id)
      const fresh = await openShop('lighting')
      await choose(fresh, id)
      const [now, wanted] = [contentOf(await pagesOf(shop), '/'), opening(contentOf(await pagesOf(fresh), '/')).text]
      expect(opening(now).text, id).toBe(wanted)
      expect(wanted, id).not.toBe(before)
      if (before) expect(wordsStored(now), id).not.toContain(before)
      before = wanted
    }
  })

  it('stays when the owner has edited it, once, through every switch', async () => {
    const shop = await openShop('lighting')
    // demo8 opens with a Hero of its own, not one inside a grid
    await choose(shop, 'demo8')
    const page = (await pagesOf(shop)).find((p) => p.route === '/') as StoredPage
    const { block, field } = opening(page.doc.locales.en?.content as Section[])
    ;(block.props as Record<string, unknown>)[field] = 'Lamps from Penang'
    await sql('UPDATE page SET draft_data = $1::jsonb, draft_version = draft_version + 1 WHERE id = $2', [JSON.stringify(page.doc), page.id])
    for (const id of ['demo18', 'demo1', 'demo2', 'demo8']) {
      await choose(shop, id)
      const kept = flat(contentOf(await pagesOf(shop), '/')).filter((b) => (b.props as Record<string, unknown>)[field] === 'Lamps from Penang')
      expect(
        kept.map((b) => b.props.id),
        id,
      ).toEqual([block.props.id])
    }
  })
})

describe('what the owner has is never replaced', () => {
  const photo = (n: number) => ({ assetId: `11111111-1111-4111-8111-11111111111${n}`, alt: `Our photo ${n}` })
  const drawn = { assetId: '00000000-0000-4000-8000-0000000e0002', alt: 'Example picture' }

  it('sections of their own keep words and pictures, even an example picture they left in', async () => {
    const mine = {
      '/': [
        section('ProductGallery', 'my-gallery', { title: 'Lamps from Penang', images: [photo(1), photo(2)] }),
        section('CaseStudies', 'my-stories', { title: 'Done so far', items: [{ title: 'Harbour hotel', summary: 'All lamps', image: photo(3), results: [] }] }),
        section('ArticleList', 'my-articles', { title: 'News', items: [{ title: 'We moved', summary: 'To Penang', image: drawn }] }),
      ],
      '/factory': [
        section('FactoryGallery', 'my-factory', {
          title: 'Our hall',
          items: [
            { image: photo(4), caption: 'The old line' },
            { image: drawn, caption: 'Soon' },
          ],
        }),
      ],
    }
    const shop = await openShop('lighting', mine)
    const own = (block: Section | undefined) => {
      const { _variant, look, ...rest } = (block?.props ?? {}) as Record<string, unknown>
      return rest
    }
    for (const id of ['demo1', 'demo8', 'demo17']) {
      await choose(shop, id)
      const pages = await pagesOf(shop)
      for (const [route, blocks] of Object.entries(mine))
        for (const block of blocks) {
          const found = contentOf(pages, route).filter((b) => b.props.id === block.props.id)
          expect(found, `${id} ${block.props.id}`).toHaveLength(1)
          expect(own(found[0]), `${id} ${block.props.id}`).toEqual(own(block))
        }
    }
  })

  it('a product on sale takes the place of the example cards, photos included', async () => {
    const shop = await openShop('lighting')
    await choose(shop, 'demo1')
    await sql("INSERT INTO product (tenant_id, sku, model_no, name_zh, slug, status) VALUES ($1, 'PG-7', 'PG-7', '灯', 'pg-7', 'ACTIVE')", [shop.tenantId])
    const grid = contentOf(await pagesOf(shop), '/').find((b) => b.type === 'ProductGrid') as Section
    const drawnGrid = (await publish(shop)).get('index.html')?.querySelector(`[id$="${grid.props.id}"]`) as Element
    expect(drawnGrid.querySelectorAll('[data-product-id]')).toHaveLength(1)
    expect(drawnGrid.textContent).not.toContain('Your product')
    expect(picturesIn(drawnGrid).filter((name) => name.startsWith('cc0-'))).toEqual([])
  }, 60_000)
})

describe('the library and the ten templates stay as they were', () => {
  const sorted = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(sorted)
      : value && typeof value === 'object'
        ? Object.fromEntries(
            Object.keys(value)
              .sort()
              .map((key) => [key, sorted((value as Record<string, unknown>)[key])]),
          )
        : value
  const sha = (value: unknown) =>
    createHash('sha256')
      .update(JSON.stringify(sorted(value)))
      .digest('hex')
  const LOCALES: Language[] = ['en', 'zh-CN', 'zh-TW']
  /** The eight pages of each template in three languages, for a furniture shop, recorded on claude/w2-base (b2ac8a9eb) */
  const TEMPLATES: Record<string, string> = {
    T01: 'bb9f461db8b420f96004a371406b21715471d30ce05a6be883aeebd15919a238',
    T02: 'f75130f3f87dbd3a26594847b0ad1d04c4504e8e4066e8cbcea600ca01c1179d',
    T03: '8024536c375899225471038cb78349e3104919b2e31cb09be7415ffa49382a27',
    T04: 'ac04dfda03dda18039e6fb2b5210e92b94e29efa79c4db6ac402ab727312e384',
    T05: '4814d4fc6191e794cfbd53578926a0010cae5fe164aac9048c1c0118b7e74fdf',
    T06: 'cc678db4210cec0fe571b5ced3c9eff93563f64a3d8b98320fb24f606f012737',
    T07: 'ca80731bb6bb99393143f31cdf2bf73ce2636bfef028b40cc071436e8c037641',
    T08: '8d96839eb3596b4c7b4baef6a97824ad4a3f32b44db92939a4d2f9491c2140b7',
    T09: 'e9700ca14dee8be63cf201e0b5913da970cdf5129aa59c6af4f47a251afa242f',
    T10: '9106b3cf1c3740d9a6f2a122e9cd156efc1aab48fd1e2befdfd178f6691f8233',
  }
  const SAMPLES = '064fb6dc5e7944b3997f3ee7b35234c0382f1be46af5c2abe71f984d03e677bb'

  it.each(FULL_BUILTIN_SITE_TEMPLATES.map((t) => [t.id, t.themeId] as const))('template %s writes the same pages as before', async (id, themeId) => {
    const shop = await openShop('furniture', {}, LOCALES)
    await choose(shop, themeId)
    const pages = await sql('SELECT route, page_type, draft_data AS doc FROM page WHERE tenant_id = $1 ORDER BY route', [shop.tenantId])
    expect(pages).toHaveLength(8)
    expect(sha(pages)).toBe(TEMPLATES[id])
  })

  it('a template after a demo shows no starter photo', async () => {
    const shop = await openShop('lighting')
    await choose(shop, 'demo8')
    await choose(shop, 'lighting-studio')
    const shown = [...(await publish(shop)).values()].flatMap(picturesIn)
    expect(shown.length).toBeGreaterThan(5)
    expect(shown.filter((name) => name.startsWith('cc0-'))).toEqual([])
  }, 60_000)

  it('a section put on a page from the library starts with the same words and drawings', async () => {
    const pictures = [1, 2].map((n) => ({ assetId: `00000000-0000-4000-8000-00000000000${n}`, alt: `p${n}` }))
    const defs = FULL_BLOCK_REGISTRY.list()
    expect(defs).toHaveLength(67)
    expect(sha(Object.fromEntries(defs.flatMap((def) => LOCALES.map((l) => [`${def.type} ${l}`, [sampleProps(def, l), sampleProps(def, l, pictures)]]))))).toBe(
      SAMPLES,
    )
    const theme = await themeOf('demo1')
    for (const type of ['ProductGrid', 'RelatedProducts', 'CategoryGrid', 'CaseStudies', 'ArticleList', 'FactoryGallery']) {
      const def = FULL_BLOCK_REGISTRY.get(type) as NonNullable<ReturnType<typeof FULL_BLOCK_REGISTRY.get>>
      const { pictures: shown } = draw({ type, props: { ...sampleProps(def, 'en'), id: 'sample' } } as unknown as Section, theme, 'en')
      expect(shown.length, type).toBeGreaterThan(0)
      expect(
        shown.map(({ src }) => DRAWINGS.has(src)),
        type,
      ).not.toContain(false)
    }
  })
})

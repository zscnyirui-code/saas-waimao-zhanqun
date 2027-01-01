// A shop's website is built for the trade that is stored. Lighting and small-appliance shops publish exactly what they did
// before there were ten trades: the digests below were taken from the code of that time.
import { createHash } from 'node:crypto'
import { getBuiltinThemeById, getThemesForIndustry } from '@platform/renderer/builtin-themes'
import type { PageData } from '@platform/sitespec'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { renderOemOdmEngineeringPage } from '../../renderer/src/buyer-pages-templates.ts'
import { compileStaticSiteRelease } from '../../renderer/src/compiler.ts'
import { FULL_BLOCK_REGISTRY } from '../../renderer/src/extended-blocks.ts'
import { onPlatform, type Shop, TEN } from './w2-industry-kit'

const env = vi.hoisted(() => ({ getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))

import { assembleMerchantSiteSpecFromDb, buildMerchantBuyerPagesInput } from '@/server/merchant-site-compile'
import { storedTheme } from '@/server/site-template-switch'

/** What the published files of these two shops were at the head of the demos lane (6f4b61dcc), which has no choice of trade yet */
const DIGESTS: Readonly<Record<string, string>> = {
  lighting: '787da0ee188f808d5c201cd8220aeee553509150a4daabdd05ebcfcdc608b64c',
  small_appliance: '738ec1ff2df5db12ae83067ce393647b521e5cffd2e6bd96dc86864882f42fa8',
}
const LIGHTING_WORDS = /\b(light(ing|s)?|lamps?|luminaires?|lumens?|optic(s|al)?|beam|dimming|DALI|CCT|IES)\b|灯|照明|光学|调光|色温/i
const APPLIANCE_WORDS = /\bappliances?\b|\bplug\b|小家电|插头/i

const id = (shop: number, n: number) => `1d000000-0000-4000-8000-${String(shop * 100 + n).padStart(12, '0')}`
const home: PageData = {
  root: { props: { title: 'Home' } },
  content: [
    { type: 'Hero', props: { id: 'hero', _v: 1, headline: 'Made in Muar', media: { kind: 'none' }, align: 'start' } },
    { type: 'ProductGrid', props: { id: 'goods', _v: 1, title: 'Products', source: { kind: 'all' }, limit: 12, columns: 3, showInquiryButton: true } },
    {
      type: 'InquiryForm',
      props: {
        id: 'form',
        _v: 1,
        title: 'Write to us',
        extraFields: ['company'],
        submitLabel: 'Send',
        consentText: 'We only use this to reply.',
        successMessage: 'Thank you.',
      },
    },
  ],
} as PageData

describe('the website of a shop follows its stored trade', () => {
  let tdb: TestDb
  let shops = 0
  const { sql, openShop, ensurePacks } = onPlatform(() => tdb)
  beforeAll(async () => {
    process.env.DATABASE_URL ??= 'postgresql://local-pglite/test'
    tdb = await createTestDb()
    env.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await ensurePacks()
  }, 120_000)
  afterAll(async () => {
    await tdb?.close()
  })

  /** A shop with one product and one page; same ids and same words for the same number */
  async function open(pack: string | null, n?: number): Promise<Shop> {
    shops += 1
    const at = n ?? 50 + shops
    const shop = await openShop(`trade-shop-${at}`, pack, { ids: [id(at, 1), id(at, 2), id(at, 3)], name: 'Muar Works', locales: ['en', 'zh-CN'] })
    await sql("INSERT INTO product (id, tenant_id, name_zh, model_no, slug, status) VALUES ($1, $2, 'Model One', 'M-1', 'model-one', 'ACTIVE')", [
      id(at, 4),
      shop.tenantId,
    ])
    await sql(
      "INSERT INTO page (id, tenant_id, site_id, route, page_type, status, draft_data, draft_version) VALUES ($1, $2, $3, '/', 'HOME', 'DRAFT', $4::jsonb, 1)",
      [id(at, 5), shop.tenantId, shop.siteId, JSON.stringify({ schemaVersion: 1, locales: { en: home, 'zh-CN': home } })],
    )
    return shop
  }
  const assemble = async (shop: Shop) =>
    assembleMerchantSiteSpecFromDb({ db: await env.getDb(), session: shop as never, siteId: shop.siteId, activeLocale: 'en' })
  async function files(shop: Shop): Promise<Record<string, string>> {
    const built = await assemble(shop)
    const made = compileStaticSiteRelease(
      {
        tenantId: shop.tenantId,
        releaseId: id(99, 9),
        baseUrl: 'https://muar.sites.neutral-host.test',
        trustLevel: built.trustLevel,
        servingState: built.servingState,
        today: '2026-12-01',
        site: built.siteSpec,
        theme: built.theme,
        confirmedFacts: new Map(),
        assets: built.assets,
        omitMissingImages: true,
        buyerPages: built.buyerPages,
      },
      FULL_BLOCK_REGISTRY,
    )
    return Object.fromEntries(Object.entries(made.files).map(([path, file]) => [path, String(file.content)]))
  }
  /** What a buyer reads, without markup, styles and scripts */
  const words = (html: string) =>
    html
      .replace(/<(style|script)[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')

  it.each(TEN)('%s: with no saved style the site has a theme of that trade', async (trade) => {
    const shop = await open(trade)
    expect(getBuiltinThemeById((await assemble(shop)).theme.id)?.industry).toBe(trade)
    expect(getBuiltinThemeById(storedTheme(null, trade).themeId)?.industry).toBe(trade)
  })

  it('a saved style wins over the trade (guard)', async () => {
    const shop = await open('furniture')
    await sql(
      `UPDATE site SET settings = '{"schemaVersion":1,"defaultLocale":"en","locales":["en","zh-CN"],"theme":{"id":"lighting-studio"}}' WHERE tenant_id = $1`,
      [shop.tenantId],
    )
    expect((await assemble(shop)).theme.id).toBe('lighting-studio')
    expect(storedTheme({ theme: { id: 'lighting-studio' } }, 'furniture').themeId).toBe('lighting-studio')
  })

  it.each([
    ['a pack that is no trade', 'appliance'],
    ['no pack', null],
  ])('%s falls back to the first lighting theme (guard)', async (_what, pack) => {
    const fallback = getThemesForIndustry('lighting')[0]?.id
    expect((await assemble(await open(pack))).theme.id).toBe(fallback)
    for (const code of [pack, 'chemicals', 'constructor', '__proto__', '']) expect(storedTheme(null, code as string).themeId, String(code)).toBe(fallback)
  })

  it.each(['furniture', 'textiles', 'auto_parts'])('%s: nothing the platform writes on the site speaks of lamps or appliances (guard)', async (trade) => {
    const made = await files(await open(trade))
    const pages = Object.entries(made).filter(([path]) => path.endsWith('.html'))
    expect(pages.length).toBeGreaterThan(3)
    for (const [path, html] of pages) {
      expect(LIGHTING_WORDS.exec(words(html))?.[0], path).toBeUndefined()
      expect(APPLIANCE_WORDS.exec(words(html))?.[0], path).toBeUndefined()
    }
  })

  const customOrders = (industryPack: string, locale: 'en' | 'zh-CN') => {
    const shop = { brandName: 'Muar Works', legalEntityName: 'Muar Works' }
    const { oemOdm } = buildMerchantBuyerPagesInput({ ...shop, contactEmail: '', defaultLocale: locale, utcToday: '2026-12-01', industryPack, products: [] })
    if (!oemOdm) throw new Error('no page for custom orders')
    return words(renderOemOdmEngineeringPage({ ...oemOdm, ...shop, locale, themePreset: 'warm-architectural' }).html)
  }
  it.each(TEN.filter((t) => t !== 'lighting' && t !== 'small_appliance').flatMap((trade) => [[trade, 'en'] as const, [trade, 'zh-CN'] as const]))(
    '%s: the form for custom orders asks nothing about lamps or appliances (%s)',
    (trade, locale) => {
      const text = customOrders(trade, locale)
      expect(LIGHTING_WORDS.exec(text)?.[0]).toBeUndefined()
      expect(APPLIANCE_WORDS.exec(text)?.[0]).toBeUndefined()
    },
  )
  it('the form for custom orders still asks the two first trades their own questions (guard)', () => {
    expect(customOrders('lighting', 'en')).toMatch(LIGHTING_WORDS)
    expect(customOrders('small_appliance', 'en')).toMatch(APPLIANCE_WORDS)
    expect(customOrders('small_appliance', 'en')).not.toMatch(LIGHTING_WORDS)
  })

  it.each([
    ['lighting', 1],
    ['small_appliance', 2],
  ] as const)('%s: publishes byte for byte what it did before (guard)', async (trade, n) => {
    const made = await files(await open(trade, n))
    const digest = createHash('sha256')
    for (const path of Object.keys(made).sort()) digest.update(`${path}\n${made[path]}\n`)
    expect(digest.digest('hex')).toBe(DIGESTS[trade])
  })
})

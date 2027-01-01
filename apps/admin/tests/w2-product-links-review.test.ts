// Wave 2, lane "links", after the review, on the shop's own records: a card of a catalogue list that links to a product is
// no product of its own, on the page that goes live and on the canvas. Real migrations, real drafts, the real publish of the
// editor; only the signed-in member, the database handle and the place where files go are supplied by the test.
import { randomUUID } from 'node:crypto'
import { createExtendedPgRepositories } from '@platform/db-repositories'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import type { Link, PageData } from '@platform/sitespec'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const env = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => (key: string) => key }))

import { toPuckData } from '@/editor/puck-data'
import { readCanvasSite } from '@/server/canvas-site'
import { runPublishRelease } from '@/server/editor-publish'
import type { StorefrontPublishTarget } from '@/server/merchant-site-compile'
import { generateOnboardingDraft } from '@/server/onboarding-generate'
import { saveDraft } from '@/server/pages'

const LANGUAGES = ['en', 'zh-CN'] as const
type Locale = (typeof LANGUAGES)[number]
type Shop = { tenantId: string; userId: string; role: 'OWNER' }
type Files = ReadonlyMap<string, string>

let tdb: TestDb
let db: ReturnType<typeof createEntryDb>
beforeAll(async () => {
  tdb = await createTestDb()
  db = createEntryDb(tdb.appDriver, 'admin')
  env.getDb.mockResolvedValue(db)
}, 120_000)
afterAll(async () => {
  await tdb?.close()
})

const asPlatform = <T>(sql: string, params: unknown[] = []) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(sql, params)).rows
  })
async function openShop(): Promise<Shop> {
  const shop: Shop = { tenantId: randomUUID(), userId: randomUUID(), role: 'OWNER' }
  const slug = `cards-${shop.tenantId.slice(0, 8)}`
  await asPlatform(
    `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ($1, $2, 'Cards Lighting', 'Cards', 'MY', 'lighting', '1.0', 'ACTIVE')`,
    [shop.tenantId, slug],
  )
  await asPlatform("INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, 'o')", [shop.userId, `owner@${slug}.test`])
  await asPlatform("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [shop.tenantId, shop.userId])
  await asPlatform('INSERT INTO company_profile (tenant_id) VALUES ($1)', [shop.tenantId])
  await asPlatform("INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'en', $2::text[])", [shop.tenantId, [...LANGUAGES]])
  return shop
}
const addProduct = async (shop: Shop, slug: string, status: 'ACTIVE' | 'DISCONTINUED' = 'ACTIVE') => {
  const input = { tenantId: shop.tenantId, userId: shop.userId, sku: slug, modelNo: slug, nameZh: slug, slug, status }
  return (await createExtendedPgRepositories(db).upsertProductInDb(input)).id
}

/** Puts the sections first on the home page, saves the draft and publishes it, one language after the other */
async function publishHome(shop: Shop, added: readonly object[]): Promise<Files> {
  env.session = shop
  await generateOnboardingDraft(db, shop, { scheme: 'A', theme: 'technical', builtinThemeId: 'lighting-industrial', locale: 'en' })
  let files = new Map<string, string>()
  const storefrontTarget = {
    siteEngine: {
      validatePlatformSubdomain: (label: string) => ({ allowed: true, normalizedLabel: label }),
      allocatePlatformSubdomain: (_tenantId: string, label: string) => `${label}.sites.neutral-host.test`,
      publishStaticRelease: async (input: { tenantId: string; releaseId: string; files: Record<string, { content: unknown }> }) => {
        files = new Map(Object.entries(input.files).map(([path, file]) => [path, String(file.content)]))
        return { storagePrefix: `releases/${input.tenantId}/${input.releaseId}` }
      },
    },
  } as unknown as StorefrontPublishTarget
  const readHome = async () => {
    const [home] = await asPlatform<{ id: string; site_id: string; draft_version: number; page: PageData }>(
      "SELECT id, site_id, draft_version, draft_data -> 'locales' -> 'en' AS page FROM page WHERE tenant_id = $1 AND page_type = 'HOME'",
      [shop.tenantId],
    )
    if (!home) throw new Error('no home page')
    return home
  }
  const { page } = await readHome()
  const data = toPuckData({ ...page, content: [...added, ...page.content] } as unknown as PageData)
  for (const locale of LANGUAGES) {
    const home = await readHome()
    const saved = await saveDraft(db, shop, { pageId: home.id, locale, baseVersion: home.draft_version, data, requiredBlockIds: [] })
    expect(saved, locale).toEqual({ ok: true, draftVersion: expect.any(Number) })
    const { draftVersion } = saved as { draftVersion: number }
    const result = await runPublishRelease(data, locale, {
      target: { siteId: home.site_id, pageId: home.id, expectedDraftVersion: draftVersion },
      storefrontTarget,
    })
    expect(result, locale).toMatchObject({ ok: true, status: 'LIVE' })
  }
  return files
}

const block = (type: string, id: string, props: Record<string, unknown>) => ({
  type,
  props: { ...FULL_BLOCK_REGISTRY.get(type)?.defaults, ...props, id, _v: 1 },
})
const gridTitle = (limit: number) => `All lamps, up to ${limit}`
const grid = (limit: number) => block('ProductGrid', `grid-${limit}`, { title: gridTitle(limit), source: { kind: 'all' }, limit })
const homeOf = (files: Files, locale: Locale) => {
  const html = files.get(locale === 'en' ? 'index.html' : `${locale}/index.html`)
  if (!html) throw new Error(`no home page in ${locale}`)
  return html
}
/** The names of the products in the grid with this limit, in order */
const inGrid = (html: string, limit: number) => {
  const section = [...html.matchAll(/<section\b[^>]*\bblock-productgrid\b[\s\S]*?<\/section>/g)]
    .map(([found]) => found)
    .find((s) => s.includes(gridTitle(limit)))
  if (!section) throw new Error(`no grid of ${limit} on the page`)
  return [...section.matchAll(/data-product-id="([^"]+)"/g)].map((found) => found[1])
}

it('cards that link to products and categories add none to the grid that goes live, nor to the products of the canvas', async () => {
  const [shop, other] = [await openShop(), await openShop()]
  const onSale = [await addProduct(shop, 'street-lamp-60w'), await addProduct(shop, 'panel-40w')]
  const archived = await addProduct(shop, 'old-lamp', 'DISCONTINUED')
  const foreign = await addProduct(other, 'foreign-lamp')
  const category = randomUUID()
  await asPlatform("INSERT INTO product_category (id, tenant_id, name_zh, slug) VALUES ($1, $2, 'Lamps', 'lamps')", [category, shop.tenantId])
  const cards: readonly (readonly [string, Link])[] = [
    ['Pick of the month', { kind: 'product', productId: onSale[0] as string }],
    ['Pick in upper case', { kind: 'product', productId: (onSale[1] as string).toUpperCase() }],
    ['Last of its kind', { kind: 'product', productId: archived }],
    ['Not ours', { kind: 'product', productId: foreign }],
    ['The whole range', { kind: 'category', categoryId: category }],
  ]
  const items = cards.map(([name, link]) => ({ id: randomUUID(), name, link }))
  const files = await publishHome(shop, [block('Catalog', 'picks', { title: 'Picks', items }), grid(12), grid(3), grid(2)])

  for (const locale of LANGUAGES) {
    const html = homeOf(files, locale)
    for (const [name] of cards) expect(html, locale).toContain(name)
    const { records } = await readCanvasSite(shop as never, locale)
    expect(records, `the canvas reads the site, ${locale}`).not.toBeNull()
    const drawn = records?.products.map(({ id }) => id) ?? []
    expect.soft([...drawn].sort(), `canvas, ${locale}`).toEqual([...onSale].sort())
    for (const limit of [12, 3, 2]) expect.soft([...inGrid(html, limit)].sort(), `live, limit ${limit}, ${locale}`).toEqual([...onSale].sort())
  }
}, 120_000)

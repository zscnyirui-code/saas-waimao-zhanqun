// Wave 2, lane "links", on the shop's own records: a link to a product or a category, placed once, opens a page of the
// release whatever happens to the product later. Real migrations, real drafts of the site and the real compile of the
// admin; the canvas is given what the editor reads. Every internal address has to name a file of the release.
import { randomUUID } from 'node:crypto'
import { createExtendedPgRepositories } from '@platform/db-repositories'
import { compileStaticSiteRelease } from '@platform/renderer/compiler'
import { buildDemoSiteSpec } from '@platform/renderer/demo-site'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import type { Link } from '@platform/sitespec'
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const env = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn(), site: { now: null as unknown } }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))
// The canvas reads the site after it is on screen. Here it is drawn once, as text, so the site is there from the start.
vi.mock('react', async (original) => {
  const real = await original<typeof import('react')>()
  const useState = (first: unknown) => real.useState(first === null && env.site.now ? env.site.now : first)
  return { ...real, useState, default: { ...real, useState } }
})

import { defaultBaseTheme } from '@/editor/block-preview'
import { CanvasSiteProvider, StorefrontBlock } from '@/editor/storefront-block'
import { readCanvasSite } from '@/server/canvas-site'
import { assembleMerchantSiteSpecFromDb } from '@/server/merchant-site-compile'

const LANGUAGES = ['en', 'zh-CN'] as const
type Shop = { tenantId: string; userId: string; role: 'OWNER'; siteId: string }
type Files = Record<string, { readonly content: string }>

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

const asOwner = <T>(shop: Shop, sql: string, params: unknown[] = []) =>
  db.asTenant({ tenantId: shop.tenantId, userId: shop.userId, actor: 'MEMBER' }, async (tx) => (await tx.query<T>(sql, params)).rows)

/** A shop in two languages whose home page, menu and footer hold the links */
async function openShop(): Promise<Shop> {
  const shop: Shop = { tenantId: randomUUID(), userId: randomUUID(), siteId: randomUUID(), role: 'OWNER' }
  const slug = `links-${shop.tenantId.slice(0, 8)}`
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $2, 'Links Lighting', 'Links', 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [shop.tenantId, slug],
    )
    await tx.query("INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, 'o')", [shop.userId, `owner@${slug}.test`])
    await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [shop.tenantId, shop.userId])
    await tx.query('INSERT INTO company_profile (tenant_id) VALUES ($1)', [shop.tenantId])
    await tx.query("INSERT INTO site (id, tenant_id, default_locale, locales, settings) VALUES ($1, $2, 'en', $3::text[], NULL)", [
      shop.siteId,
      shop.tenantId,
      [...LANGUAGES],
    ])
    await tx.query("INSERT INTO page (tenant_id, site_id, page_type, route, draft_data) VALUES ($1, $2, 'HOME', '/', $3::jsonb)", [
      shop.tenantId,
      shop.siteId,
      JSON.stringify({ schemaVersion: 1, locales: {} }),
    ])
  })
  return shop
}
const addProduct = async (shop: Shop, slug: string, status: 'ACTIVE' | 'DRAFT' | 'DISCONTINUED' = 'ACTIVE') => {
  const input = { tenantId: shop.tenantId, userId: shop.userId, sku: slug, modelNo: slug, nameZh: slug, slug, status }
  return (await createExtendedPgRepositories(db).upsertProductInDb(input)).id
}
const addPage = async (shop: Shop, id: string, route: string) => {
  const content = [
    { type: 'RichText', props: { id: 'text', _v: 1, width: 'normal', content: { blocks: [{ type: 'p', children: [{ text: 'Our own page.' }] }] } } },
  ]
  const locales = Object.fromEntries(LANGUAGES.map((locale) => [locale, { root: { props: { title: 'Own page' } }, content }]))
  await asOwner(shop, "INSERT INTO page (id, tenant_id, site_id, page_type, route, draft_data) VALUES ($1, $2, $3, 'CUSTOM', $4, $5::jsonb)", [
    id,
    shop.tenantId,
    shop.siteId,
    route,
    JSON.stringify({ schemaVersion: 1, locales }),
  ])
}

const NAME = (index: number) => `Link ${index}`
const banner = (link: Link, index: number) => ({
  type: 'CtaBanner',
  props: { ...FULL_BLOCK_REGISTRY.get('CtaBanner')?.defaults, id: `link-${index}`, _v: 1, headline: 'Lamps', action: { label: NAME(index), link } },
})
/** Stores the links in the drafts once. Nothing of the site is written again afterwards. */
async function place(shop: Shop, links: readonly Link[]): Promise<void> {
  const locales = Object.fromEntries(LANGUAGES.map((locale) => [locale, { root: { props: { title: 'Home' } }, content: links.map(banner) }]))
  const words = (text: string) => ({ en: text, 'zh-CN': text })
  const { header, footer, ...rest } = buildDemoSiteSpec().settings
  const entries = links.map((link, index) => ({ label: words(`Menu ${index}`), link }))
  const settings = {
    ...rest,
    menusSaved: true,
    header: { ...header, nav: entries },
    footer: { ...footer, columns: [{ title: words('Range'), links: entries }] },
  }
  await asOwner(shop, 'UPDATE site SET settings = $2::jsonb WHERE id = $1', [shop.siteId, JSON.stringify(settings)])
  await asOwner(shop, "UPDATE page SET draft_data = $2::jsonb, draft_version = draft_version + 1 WHERE site_id = $1 AND page_type = 'HOME'", [
    shop.siteId,
    JSON.stringify({ schemaVersion: 1, locales }),
  ])
}

async function publish(shop: Shop): Promise<Files> {
  const assembled = await assembleMerchantSiteSpecFromDb({ db, session: shop, siteId: shop.siteId, activeLocale: 'en' })
  const input = {
    tenantId: shop.tenantId,
    releaseId: randomUUID(),
    baseUrl: `https://${assembled.tenantSlug}.example.test`,
    trustLevel: assembled.trustLevel,
    servingState: assembled.servingState,
    today: '2026-12-15',
    site: assembled.siteSpec,
    theme: assembled.theme,
    confirmedFacts: new Map(),
    assets: assembled.assets,
    buyerPages: assembled.buyerPages,
  }
  const { files } = compileStaticSiteRelease(input, FULL_BLOCK_REGISTRY)
  expect(deadLinks(files)).toEqual([])
  return files
}
const fileOf = (route: string) => `${route.replace(/^\/+|\/+$/g, '')}/index.html`.replace(/^\//, '')
const hrefs = (html: string) => [...html.matchAll(/<a\b[^>]*?\bhref="([^"]*)"/g)].map((found) => found[1] ?? '')
/** "file -> address" for every internal address without a file. The language switch of the error page is not looked at: that page has no address */
const deadLinks = (files: Files) =>
  Object.entries(files).flatMap(([path, file]) =>
    path.endsWith('.html')
      ? [...new Set(hrefs(path.endsWith('404.html') ? file.content.replace(/<div class="lang-switcher"[\s\S]*?<\/div>/, '') : file.content))]
          .filter((href) => href.startsWith('/') && !href.startsWith('/_api/'))
          .filter((href) => {
            const route = href.split(/[?#]/)[0] ?? ''
            return !files[fileOf(route)] && !files[route.slice(1)]
          })
          .map((href) => `${path} -> ${href}`)
      : [],
  )
const named = (html: string, name: string) =>
  [...html.matchAll(/<a\b[^>]*?\bhref="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g)]
    .filter((found) => found[2]?.replace(/<[^>]+>/g, '').trim() === name)
    .map((found) => found[1])
const prefixOf = (locale: string) => (locale === 'en' ? '' : `/${locale}`)

/** The links of the home page, the menu and the footer of a release all lead to these routes, in both languages */
function expectRoutes(files: Files, routes: readonly string[]): void {
  for (const locale of LANGUAGES) {
    const html = files[fileOf(`${prefixOf(locale)}/`)]?.content ?? ''
    for (const [index, route] of routes.entries()) {
      const address = prefixOf(locale) + route
      expect(named(html, NAME(index)), `section, link ${index}, ${locale}`).toEqual([address])
      const around = named(html, `Menu ${index}`)
      expect(around.length, `menu and footer, link ${index}, ${locale}`).toBeGreaterThanOrEqual(2)
      expect(new Set(around), `menu and footer, link ${index}, ${locale}`).toEqual(new Set([address]))
    }
  }
}

/** The addresses the editor draws for the same links */
async function canvasAddresses(shop: Shop, links: readonly Link[], locale: (typeof LANGUAGES)[number]) {
  const site = await readCanvasSite(shop as never, locale)
  const def = FULL_BLOCK_REGISTRY.get('CtaBanner')
  if (!site.records || !def) throw new Error('no site on the canvas')
  env.site.now = site
  try {
    const block = (link: Link, index: number): ReactNode =>
      createElement(StorefrontBlock, {
        def,
        props: banner(link, index).props,
        theme: defaultBaseTheme(),
        factValues: {},
        locale: 'en',
        topLevel: true,
        fallback: 'FAILED',
      } as never)
    return links.map((link, index) => {
      const html = renderToStaticMarkup(createElement(CanvasSiteProvider, { locale, load: async () => site } as never, block(link, index)))
      return named(html, NAME(index))
    })
  } finally {
    env.site.now = null
  }
}
async function expectCanvas(shop: Shop, links: readonly Link[], routes: readonly string[]) {
  for (const locale of LANGUAGES) {
    expect(await canvasAddresses(shop, links, locale), `canvas, ${locale}`).toEqual(routes.map((route) => [prefixOf(locale) + route]))
  }
}
const product = (productId: string): Link => ({ kind: 'product', productId })
const category = (categoryId: string): Link => ({ kind: 'category', categoryId })

describe('a link placed once', () => {
  it('opens the readable address, and the new one after the product is renamed', async () => {
    const shop = await openShop()
    const lamp = await addProduct(shop, 'street-lamp-60w')
    const links = [product(lamp)]
    await place(shop, links)
    expectRoutes(await publish(shop), ['/products/street-lamp-60w'])
    await expectCanvas(shop, links, ['/products/street-lamp-60w'])

    await asOwner(shop, "UPDATE product SET slug = 'harbour-lamp' WHERE id = $1", [lamp])
    const files = await publish(shop)
    expectRoutes(files, ['/products/harbour-lamp'])
    expect(files['products/street-lamp-60w/index.html']).toBeUndefined()
    await expectCanvas(shop, links, ['/products/harbour-lamp'])
  }, 60_000)

  it('opens the product list once the product is off sale, discontinued or deleted, and the product again when it is back', async () => {
    const shop = await openShop()
    const lamp = await addProduct(shop, 'street-lamp-60w')
    await addProduct(shop, 'panel-40w')
    const links = [product(lamp)]
    await place(shop, links)
    for (const status of ['DRAFT', 'DISCONTINUED']) {
      await asOwner(shop, 'UPDATE product SET status = $2 WHERE id = $1', [lamp, status])
      expectRoutes(await publish(shop), ['/products'])
      await expectCanvas(shop, links, ['/products'])
    }
    await asOwner(shop, "UPDATE product SET status = 'ACTIVE' WHERE id = $1", [lamp])
    expectRoutes(await publish(shop), ['/products/street-lamp-60w'])
    expect(await asOwner(shop, 'DELETE FROM product WHERE id = $1 RETURNING id', [lamp])).toHaveLength(1)
    expectRoutes(await publish(shop), ['/products'])
    await expectCanvas(shop, links, ['/products'])
  }, 90_000)

  it('to a category opens the product list, whether the category is there or not', async () => {
    const shop = await openShop()
    await addProduct(shop, 'panel-40w')
    const id = randomUUID()
    await asOwner(shop, "INSERT INTO product_category (id, tenant_id, name_zh, slug) VALUES ($1, $2, 'Lamps', 'lamps')", [id, shop.tenantId])
    const links = [category(id), category(randomUUID())]
    await place(shop, links)
    expectRoutes(await publish(shop), ['/products', '/products'])
    await expectCanvas(shop, links, ['/products', '/products'])
  }, 60_000)

  it('opens the product list of a shop that has nothing on sale, which is published empty', async () => {
    const shop = await openShop()
    const links = [product(await addProduct(shop, 'street-lamp-60w', 'DRAFT')), category(randomUUID())]
    await place(shop, links)
    expectRoutes(await publish(shop), ['/products', '/products'])
    await expectCanvas(shop, links, ['/products', '/products'])
  }, 60_000)
})

describe('which page is the page of the product', () => {
  it('the readable name is taken by a page of the shop', async () => {
    const shop = await openShop()
    const lamp = await addProduct(shop, 'street-lamp-60w')
    await addPage(shop, randomUUID(), '/products/street-lamp-60w')
    const links = [product(lamp)]
    await place(shop, links)
    const route = `/products/street-lamp-60w-${lamp.slice(0, 6)}`
    expectRoutes(await publish(shop), [route])
    await expectCanvas(shop, links, [route])
  }, 60_000)

  it('the id of the product is taken by another page of the shop, which the link does not open', async () => {
    const shop = await openShop()
    const lamp = await addProduct(shop, 'street-lamp-60w')
    await addPage(shop, lamp, '/our-story')
    const links = [product(lamp)]
    await place(shop, links)
    expectRoutes(await publish(shop), ['/products/street-lamp-60w'])
    await expectCanvas(shop, links, ['/products/street-lamp-60w'])
  }, 60_000)

  it('the product of another shop is none of this one', async () => {
    const [shop, other] = [await openShop(), await openShop()]
    const foreign = await addProduct(other, 'foreign-lamp')
    await addProduct(shop, 'panel-40w')
    const links = [product(foreign)]
    await place(shop, links)
    const files = await publish(shop)
    expectRoutes(files, ['/products'])
    expect(JSON.stringify(files)).not.toContain('foreign-lamp')
    await expectCanvas(shop, links, ['/products'])
    await place(other, links)
    expectRoutes(await publish(other), ['/products/foreign-lamp'])
  }, 60_000)
})

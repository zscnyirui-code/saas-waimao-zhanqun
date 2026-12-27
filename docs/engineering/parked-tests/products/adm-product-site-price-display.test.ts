// @vitest-environment happy-dom
// B4-05: prices are public by default, and a merchant can also switch the whole site to "ask for price".
// Page control -> route -> database -> what the next publish puts on the buyer site. Only the session is controlled.
import { existsSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { createPgDatabaseRepositories } from '@platform/db-repositories'
import { createStaticSiteRenderer } from '@platform/renderer'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session }))

import { GET as readPricing, PATCH as savePricing } from '@/app/api/merchant/products/[productId]/pricing/route'
import { GET as listVariants } from '@/app/api/merchant/products/[productId]/variants/route'
import { GET as listProducts } from '@/app/api/merchant/products/route'
import { VariantWorkbench } from '@/app/products/variants/variant-workbench'
import { assembleMerchantSiteSpecFromDb, loadConfirmedFactsForSiteSpec } from '@/server/merchant-site-compile'

const ORIGIN = 'https://admin.neutral-host.test'
const SETTINGS = '/api/merchant/products/settings'
const SETTINGS_FILE = path.resolve(__dirname, '../src/app/api/merchant/products/settings/route.ts')
type Handler = (request: Request) => Promise<Response>

/** Loaded by path, so the missing route fails each case with a plain message instead of breaking the file. */
async function settingsRoute(method: 'GET' | 'PATCH'): Promise<Handler> {
  expect(existsSync(SETTINGS_FILE), `a merchant has no way to switch prices off for the whole site: ${method} ${SETTINGS} does not exist`).toBe(true)
  const found = ((await import(/* @vite-ignore */ SETTINGS_FILE)) as Partial<Record<string, Handler>>)[method]
  if (!found) throw new Error(`${SETTINGS} does not handle ${method}`)
  return found
}

function request(url: string, method: string, body?: BodyInit | null, origin = ORIGIN): Request {
  const made = new Request(ORIGIN + url, { method, ...(body ? { body } : {}) })
  // happy-dom drops the Origin a browser would add by itself
  Object.defineProperty(made, 'headers', { value: new Headers({ 'content-type': 'application/json', origin }) })
  return made
}

interface Shop {
  tenantId: string
  siteId: string
  productId: string
  users: Record<string, string>
}

describe('B4-05 price display for the whole site', () => {
  let tdb: TestDb
  let db: ReturnType<typeof createEntryDb>
  let host: HTMLDivElement
  let root: Root
  const shops: Record<string, Shop> = {}

  const sql = async <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, params)).rows
    })
  const shop = (slug: string) => shops[slug] as Shop
  const as = (slug: string, role: string) => {
    ctx.session = { tenantId: shop(slug).tenantId, userId: String(shop(slug).users[role]) }
  }
  const read = async () => (await settingsRoute('GET'))(request(SETTINGS, 'GET'))
  const save = async (body: unknown, origin?: string) => (await settingsRoute('PATCH'))(request(SETTINGS, 'PATCH', JSON.stringify(body), origin))
  const stored = async (slug: string) =>
    (await sql<{ price_display: string }>('SELECT price_display FROM product_setting WHERE tenant_id = $1', [shop(slug).tenantId])).map((r) => r.price_display)
  /** Does any file of the site a visitor would get after the next publish show the price? */
  const priceIsPublic = async (slug: string) => {
    const { tenantId, siteId, users } = shop(slug)
    const session = { tenantId, userId: String(users.OWNER) }
    const site = await assembleMerchantSiteSpecFromDb({ db, session, siteId, activeLocale: 'en' })
    const confirmedFacts = await loadConfirmedFactsForSiteSpec({ repos: createPgDatabaseRepositories(db), session, siteSpec: site.siteSpec })
    const { files } = createStaticSiteRenderer().compileStaticSiteRelease({
      tenantId,
      releaseId: randomUUID(),
      baseUrl: 'https://shop.sites.neutral-host.test',
      trustLevel: site.trustLevel,
      servingState: site.servingState,
      today: new Date().toISOString().slice(0, 10),
      site: site.siteSpec,
      theme: site.theme,
      confirmedFacts,
      assets: site.assets,
      buyerPages: site.buyerPages,
    })
    return Object.values(files).some((file) => /735[.,]?19/.test(String(file.content)))
  }
  const settle = async (check: () => void) => {
    await vi.waitFor(async () => {
      await act(async () => {})
      check()
    })
  }
  const control = () => host.querySelector<HTMLInputElement>('input[type="checkbox"][data-action="hide-all-prices"]')
  const open = async () => {
    await act(async () => root.render(h(VariantWorkbench, { locale: 'en' })))
    await settle(() => expect(host.querySelector('[data-variant-manage]')).not.toBeNull())
  }

  beforeAll(async () => {
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    ctx.getDb.mockResolvedValue(db)
    const id = async (text: string, params: unknown[]) => String((await sql<{ id: string }>(`${text} RETURNING id`, params))[0]?.id)
    for (const slug of ['acme', 'other']) {
      const tenantId = await id(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [slug],
      )
      const users: Record<string, string> = {}
      for (const role of ['OWNER', 'EDITOR', 'SALES', 'FINANCE']) {
        users[role] = await id('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [`${role.toLowerCase()}@${slug}.test`])
        await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenantId, users[role], role])
      }
      const siteId = await id("INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'en', ARRAY['en'])", [tenantId])
      const productId = await id("INSERT INTO product (tenant_id, name_zh, slug, sku, status) VALUES ($1, 'Downlight', 'downlight', 'DL-1', 'ACTIVE')", [tenantId])
      shops[slug] = { tenantId, siteId, productId, users }
      as(slug, 'OWNER')
      const priced = await savePricing(
        request(
          `/api/merchant/products/${productId}/pricing`,
          'PATCH',
          JSON.stringify({
            mode: 'TIERED_PUBLIC',
            currency: 'USD',
            tiers: [{ minQty: 100, unitPriceMinor: 73_519 }],
            rangeMinMinor: null,
            rangeMaxMinor: null,
            validUntil: '2099-06-30',
          }),
        ),
        { params: Promise.resolve({ productId }) },
      )
      expect(priced.status).toBe(200)
    }
  }, 120_000)

  beforeEach(async () => {
    await sql('DELETE FROM product_setting')
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? 'GET'
      const made = request(url, method, init.body)
      if (url === '/api/merchant/products') return listProducts(made)
      if (url === SETTINGS) return (await settingsRoute(method as 'GET' | 'PATCH'))(made)
      const [, productId = '', leaf] = /^\/api\/merchant\/products\/([^/]+)\/(pricing|variants)$/.exec(url) ?? []
      const params = { params: Promise.resolve({ productId }) }
      if (leaf === 'pricing') return readPricing(made, params)
      if (leaf === 'variants') return listVariants(made, params)
      throw new Error(`unexpected request ${method} ${url}`)
    })
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })
  afterAll(() => tdb?.close())

  it('takes every price off the next publish of this shop only, and puts them back', async () => {
    as('acme', 'OWNER')
    expect(await priceIsPublic('acme')).toBe(true)
    const before = await read()
    expect(before.status).toBe(200)
    expect(await before.json()).toMatchObject({ priceDisplay: 'AUTO', canEdit: true })

    const saved = await save({ priceDisplay: 'INQUIRY' })
    expect(saved.status).toBe(200)
    expect(await saved.json()).toMatchObject({ priceDisplay: 'INQUIRY' })
    expect(await (await read()).json()).toMatchObject({ priceDisplay: 'INQUIRY' })
    expect(await priceIsPublic('acme')).toBe(false)

    expect(await stored('other')).toEqual([])
    expect(await priceIsPublic('other')).toBe(true)
    as('other', 'OWNER')
    expect(await (await read()).json()).toMatchObject({ priceDisplay: 'AUTO' })

    as('acme', 'EDITOR')
    expect((await save({ priceDisplay: 'AUTO' })).status).toBe(200)
    expect(await priceIsPublic('acme')).toBe(true)
  })

  it('keeps one setting when the same save is sent again, and keeps the minimum-order choice', async () => {
    await sql('INSERT INTO product_setting (tenant_id, show_moq) VALUES ($1, false)', [shop('acme').tenantId])
    as('acme', 'OWNER')
    for (let i = 0; i < 3; i++) expect((await save({ priceDisplay: 'INQUIRY' })).status).toBe(200)
    expect(await sql('SELECT price_display, show_moq FROM product_setting WHERE tenant_id = $1', [shop('acme').tenantId])).toEqual([
      { price_display: 'INQUIRY', show_moq: false },
    ])
  })

  it('refuses members who may not change products, foreign origins, signed-out visitors and unknown values', async () => {
    as('acme', 'SALES')
    expect(await (await read()).json()).toMatchObject({ priceDisplay: 'AUTO', canEdit: false })
    expect((await save({ priceDisplay: 'INQUIRY' })).status).toBe(403)
    as('acme', 'FINANCE')
    expect((await read()).status).toBe(403)
    expect((await save({ priceDisplay: 'INQUIRY' })).status).toBe(403)
    as('acme', 'OWNER')
    expect((await save({ priceDisplay: 'INQUIRY' }, 'https://evil.example.test')).status).toBe(403)
    expect((await save({ priceDisplay: 'HIDDEN' })).status).toBe(400)
    expect((await save({ priceDisplay: 'INQUIRY', tenantId: shop('other').tenantId })).status).toBe(400)
    ctx.session = null
    expect((await read()).status).toBe(401)
    expect((await save({ priceDisplay: 'INQUIRY' })).status).toBe(401)
    expect(await sql('SELECT 1 FROM product_setting')).toEqual([])
  })

  it('has a switch on the price page that saves, and that a reader cannot use', async () => {
    as('acme', 'OWNER')
    await open()
    await settle(() => expect(control(), 'the price page has no switch for the whole site').not.toBeNull())
    expect(control()?.checked).toBe(false)
    expect(control()?.labels?.[0]?.textContent?.trim()).toBeTruthy()
    await act(async () => control()?.click())
    await vi.waitFor(async () => {
      await act(async () => {})
      expect(await stored('acme')).toEqual(['INQUIRY'])
    })
    await settle(() => expect(control()?.checked).toBe(true))

    // the choice is still there after a reload, and a reader sees it without being able to change it
    await act(async () => root.unmount())
    root = createRoot(host)
    as('acme', 'SALES')
    await act(async () => root.render(h(VariantWorkbench, { locale: 'zh-CN' })))
    await settle(() => expect(control()?.checked).toBe(true))
    expect(control()?.disabled).toBe(true)
  })
})

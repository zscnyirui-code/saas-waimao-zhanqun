// @vitest-environment happy-dom
// B4-01 / B4-05: a merchant adds, renames and moves product categories and chooses how prices are shown.
// The real /products page is rendered from a migrated database and its requests reach the real route files; only the session,
// the app shell, the router and the unrelated industry pack preview are supplied. The public site comes from the real compiler.
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import path from 'node:path'
import type { Db } from '@platform/db'
import { createPgDatabaseRepositories } from '@platform/db-repositories'
import { createStaticSiteRenderer } from '@platform/renderer'
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

type Session = { tenantId: string; userId: string }
type Role = 'OWNER' | 'ADMIN' | 'EDITOR' | 'SALES' | 'VIEWER'
type MenuNode = { readonly name: string; readonly children?: readonly MenuNode[] }
type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>

const ctx = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn(), locale: 'en' }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => ctx.locale, getTranslations: async () => (key: string) => key }))
vi.mock('next/navigation', async (original) => ({
  ...(await original<typeof import('next/navigation')>()),
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
}))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))
vi.mock('@/app/products/pack-preview', () => ({ PackPreview: () => null }))

import { PATCH as patchPricing } from '@/app/api/merchant/products/[productId]/pricing/route'
import ProductsPage from '@/app/products/page'
import { assembleMerchantSiteSpecFromDb, loadConfirmedFactsForSiteSpec } from '@/server/merchant-site-compile'

const ORIGIN = 'https://admin.neutral-host.test'
const CATEGORIES = '/api/merchant/products/categories'
const SETTINGS = '/api/merchant/products/settings'
/** 735.19 appears nowhere else, so any hit in the compiled site is the price. */
const PRICE_RE = /735[.,]?19/

let tdb: TestDb
let db: Db
let owner: Session
let host: HTMLElement
let root: Root

const sql = <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(text, params)).rows
  })
const insert = async (text: string, params: unknown[]) => (await sql<{ id: string }>(`${text} RETURNING id`, params))[0]?.id ?? ''

async function member(role: Role, tenantId?: string): Promise<Session> {
  const name = `ws-${randomUUID().slice(0, 8)}`
  const tenant =
    tenantId ??
    (await insert(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [name],
    ))
  const userId = await insert('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [`${name}@example.test`])
  await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenant, userId, role])
  return { tenantId: tenant, userId }
}
const category = (nameZh: string, parentId: string | null = null, tenantId = owner.tenantId) =>
  insert('INSERT INTO product_category (tenant_id, parent_id, name_zh, slug) VALUES ($1, $2, $3, $4)', [
    tenantId,
    parentId,
    nameZh,
    `c-${randomUUID().slice(0, 8)}`,
  ])
/** The stored tree of a workspace as "Parent > Child" lines. */
const storedTree = async (tenantId = owner.tenantId) =>
  (
    await sql<{ line: string }>(
      `WITH RECURSIVE t(id, line) AS (
         SELECT id, name_zh FROM product_category WHERE tenant_id = $1 AND parent_id IS NULL
         UNION ALL SELECT c.id, t.line || ' > ' || c.name_zh FROM product_category c JOIN t ON c.parent_id = t.id)
       SELECT line FROM t`,
      [tenantId],
    )
  )
    .map((row) => row.line)
    .sort()
const storedSetting = (tenantId = owner.tenantId) =>
  sql<{ price_display: string; show_moq: boolean }>('SELECT price_display, show_moq FROM product_setting WHERE tenant_id = $1', [tenantId])

// A browser sets Origin itself; the DOM emulation refuses to, so it is supplied where the route reads it.
function serverRequest(pathname: string, method: string, body?: string): Request {
  const request = new Request(ORIGIN + pathname, {
    method,
    headers: new Headers({ 'content-type': 'application/json' }),
    ...(body === undefined ? {} : { body }),
  })
  const read = request.headers.get.bind(request.headers)
  Object.defineProperty(request.headers, 'get', { value: (name: string) => (name.toLowerCase() === 'origin' ? ORIGIN : read(name)) })
  return request
}
let pending = 0
/** Finds the route file the way the server does; a path without one answers 404 without a JSON code. */
async function browserFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  pending += 1
  try {
    const { pathname } = new URL(input instanceof Request ? input.url : String(input), ORIGIN)
    const method = (init?.method ?? 'GET').toUpperCase()
    const file = path.resolve(process.cwd(), `src/app${pathname}/route.ts`)
    if (!existsSync(file)) return new Response('No such page', { status: 404 })
    const handler = ((await import(/* @vite-ignore */ file)) as Record<string, Handler | undefined>)[method]
    if (!handler) return new Response(null, { status: 405 })
    return await handler(serverRequest(pathname, method, typeof init?.body === 'string' ? init.body : undefined), { params: Promise.resolve({}) })
  } finally {
    pending -= 1
  }
}
async function call(who: Session, method: string, url: string, body?: unknown) {
  ctx.session = who
  const res = await browserFetch(url, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  const text = await res.text()
  return { status: res.status, body: (text.startsWith('{') ? JSON.parse(text) : text) as unknown }
}

async function settle() {
  await vi.waitFor(async () => {
    await act(async () => {})
    expect(pending).toBe(0)
  })
}
/** Opening the page anew: nothing of the previous view survives. */
async function open(who: Session = owner) {
  ctx.session = who
  const element = await ProductsPage()
  await act(async () => root.render(h('div', { key: randomUUID() }, element)))
  await settle()
}
const text = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim()
function panel(name: 'categories' | 'price-display'): HTMLElement {
  const el = host.querySelector<HTMLElement>(`[data-product-panel="${name}"]`)
  if (!el) throw new Error(`/products has no ${name} panel`)
  return el
}
function field<T extends HTMLInputElement | HTMLSelectElement>(scope: HTMLElement, label: string): T {
  const tag = [...scope.querySelectorAll('label')].find((el) => text(el.querySelector('[data-label]') ?? el).startsWith(label))
  const el = tag?.htmlFor ? host.querySelector(`[id="${tag.htmlFor}"]`) : tag?.querySelector('input, select')
  if (!el) throw new Error(`No field labelled "${label}"`)
  return el as T
}
async function fill(scope: HTMLElement, label: string, value: string) {
  const el = field(scope, label)
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')?.set?.call(el, value)
    el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
  })
}
async function press(scope: HTMLElement, label: string) {
  const button = [...scope.querySelectorAll('button')].find((el) => text(el) === label)
  if (!button) throw new Error(`No button "${label}"`)
  await act(async () => button.click())
  await settle()
}
const said = (scope: HTMLElement, role: 'status' | 'alert') => text(scope.querySelector(`[role="${role}"]`))
function row(id: string): HTMLElement {
  const el = panel('categories').querySelector<HTMLElement>(`[data-category-id="${id}"]`)
  if (!el) throw new Error(`Category ${id} is not listed`)
  return el
}
const shown = () =>
  [...panel('categories').querySelectorAll<HTMLElement>('[data-category-id]')].map((el) => [
    Number(el.dataset.categoryDepth),
    text(el.querySelector('[data-category-name]')),
  ])
const chosenPrice = () => ({
  shown: field<HTMLInputElement>(panel('price-display'), 'Show prices').checked,
  onRequest: field<HTMLInputElement>(panel('price-display'), 'Price on request').checked,
})

/** A site with one public product in `categoryId`, priced at 735.19. */
async function shop(categoryId: string): Promise<string> {
  const siteId = await insert("INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'en', ARRAY['en'])", [owner.tenantId])
  const productId = await insert(
    "INSERT INTO product (tenant_id, category_id, name_zh, slug, sku, status) VALUES ($1, $2, 'Downlight', 'downlight', 'DL-1', 'ACTIVE')",
    [owner.tenantId, categoryId],
  )
  await db.asTenant({ ...owner, actor: 'MEMBER' }, (tx) =>
    tx.query(
      `INSERT INTO fact (tenant_id, subject_type, subject_id, attribute_key, value, origin, status, confirmed_by, confirmed_at)
       VALUES (app_tenant_id(), 'PRODUCT', $1, 'wattage', '{"t":"number","n":483.7,"unit":"W"}'::jsonb, 'OWNER_INPUT', 'CONFIRMED', app_user_id(), now())`,
      [productId],
    ),
  )
  ctx.session = owner
  const price = {
    mode: 'TIERED_PUBLIC',
    currency: 'USD',
    tiers: [{ minQty: 100, unitPriceMinor: 73_519 }],
    rangeMinMinor: null,
    rangeMaxMinor: null,
    validUntil: '2099-06-30',
  }
  const res = await patchPricing(serverRequest(`/api/merchant/products/${productId}/pricing`, 'PATCH', JSON.stringify(price)), {
    params: Promise.resolve({ productId }),
  })
  expect(res.status).toBe(200)
  return siteId
}
/**
 * What publishing produces: the category tree handed to the site compiler as "Parent > Child" lines, and whether any visitor file
 * carries the price. The tree is read before rendering: today the generated /products page has no category menu of its own.
 */
async function published(siteId: string) {
  const site = await assembleMerchantSiteSpecFromDb({ db, session: owner, siteId, activeLocale: 'en' })
  const confirmedFacts = await loadConfirmedFactsForSiteSpec({ repos: createPgDatabaseRepositories(db), session: owner, siteSpec: site.siteSpec })
  const { files } = createStaticSiteRenderer().compileStaticSiteRelease({
    tenantId: owner.tenantId,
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
  const texts = Object.entries(files).map(([name, file]) => [name, String(file.content)] as const)
  const lines = (nodes: readonly MenuNode[], above = ''): string[] =>
    nodes.flatMap((node) => [above + node.name, ...lines(node.children ?? [], `${above}${node.name} > `)])
  return {
    menu: lines(site.buyerPages?.catalog?.categories ?? []).sort(),
    priced: texts.filter(([, content]) => PRICE_RE.test(content)).length > 0,
    otherFacts: texts.some(([, content]) => content.includes('483.7')),
  }
}

describe('product categories and price display', () => {
  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://in-process.test/admin')
    vi.stubEnv('APP_PROFILE', 'local')
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    ctx.getDb.mockResolvedValue(db)
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  beforeEach(async () => {
    owner = await member('OWNER')
    ctx.locale = 'en'
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', browserFetch)
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    document.body.replaceChildren()
    vi.unstubAllGlobals()
  })

  it('on the page: two categories are added, one is moved below the other and renamed, and a reload shows it', async () => {
    await open()
    for (const name of ['Indoor', '筒灯']) {
      await fill(panel('categories'), 'New category name', name)
      await press(panel('categories'), 'Add category')
      expect(said(panel('categories'), 'status')).toBe('Category added.')
    }
    expect(await storedTree()).toEqual(['Indoor', '筒灯'].sort())

    await open()
    const ids = new Map(
      (await sql<{ id: string; name_zh: string }>('SELECT id, name_zh FROM product_category WHERE tenant_id = $1', [owner.tenantId])).map((r) => [
        r.name_zh,
        r.id,
      ]),
    )
    const [indoor, downlights] = [ids.get('Indoor') ?? '', ids.get('筒灯') ?? '']
    await press(row(downlights), 'Edit')
    await fill(row(downlights), 'Category name', 'Downlights')
    await fill(row(downlights), 'Parent category', indoor)
    await press(row(downlights), 'Save')
    expect(said(panel('categories'), 'status')).toBe('Category saved.')
    expect(await storedTree()).toEqual(['Indoor', 'Indoor > Downlights'])

    await open()
    expect(shown()).toEqual([
      [1, 'Indoor'],
      [2, 'Downlights'],
    ])
  })

  it('on the page: a name already used under the same parent is refused in words and nothing is stored', async () => {
    await category('Indoor')
    await open()
    await fill(panel('categories'), 'New category name', 'Indoor')
    await press(panel('categories'), 'Add category')
    expect(said(panel('categories'), 'alert')).toBe('A category with this name already exists here.')
    expect(await storedTree()).toEqual(['Indoor'])
  })

  it('on the page: prices are set to on request, stored, and still chosen after a reload', async () => {
    await open()
    expect(chosenPrice()).toEqual({ shown: true, onRequest: false })
    await act(async () => field<HTMLInputElement>(panel('price-display'), 'Price on request').click())
    await press(panel('price-display'), 'Save price display')
    expect(said(panel('price-display'), 'status')).toBe('Price display saved.')
    expect(await storedSetting()).toEqual([{ price_display: 'INQUIRY', show_moq: true }])
    await open()
    expect(chosenPrice()).toEqual({ shown: false, onRequest: true })
  })

  it('on the page: a viewer sees the categories and the price choice but gets no controls to change them', async () => {
    await category('Indoor')
    await open(await member('VIEWER', owner.tenantId))
    expect(shown()).toEqual([[1, 'Indoor']])
    expect(text(panel('price-display'))).toContain('Show prices')
    expect([panel('categories'), panel('price-display')].flatMap((el) => [...el.querySelectorAll('button:not([disabled])')].map(text))).toEqual([])
  })

  it.each(['OWNER', 'ADMIN', 'EDITOR'] as const)('%s may add, rename and move a category and set the price display', async (role) => {
    // A workspace has exactly one OWNER (membership_one_owner), so that case uses the existing one.
    const who = role === 'OWNER' ? owner : await member(role, owner.tenantId)
    const parent = await category('Indoor')
    const added = await call(who, 'POST', CATEGORIES, { nameZh: ' Downlights ', parentId: null })
    expect(added).toMatchObject({ status: 201, body: { category: { nameZh: 'Downlights', parentId: null } } })
    const { id } = (added.body as { category: { id: string } }).category
    const moved = await call(who, 'PATCH', CATEGORIES, { id, nameZh: 'Spotlights', parentId: parent })
    expect(moved).toMatchObject({ status: 200, body: { category: { id, nameZh: 'Spotlights', parentId: parent } } })
    expect(await storedTree()).toEqual(['Indoor', 'Indoor > Spotlights'])
    expect(await call(who, 'PUT', SETTINGS, { priceDisplay: 'INQUIRY' })).toMatchObject({ status: 200, body: { priceDisplay: 'INQUIRY' } })
    expect(await call(who, 'GET', SETTINGS)).toMatchObject({ status: 200, body: { priceDisplay: 'INQUIRY' } })
  })

  it.each(['VIEWER', 'SALES'] as const)('%s is refused every change', async (role) => {
    const who = await member(role, owner.tenantId)
    const id = await category('Indoor')
    const refused = { status: 403, body: { code: 'forbidden' } }
    expect(await call(who, 'POST', CATEGORIES, { nameZh: 'Mine', parentId: null })).toMatchObject(refused)
    expect(await call(who, 'PATCH', CATEGORIES, { id, nameZh: 'Mine' })).toMatchObject(refused)
    expect(await call(who, 'PUT', SETTINGS, { priceDisplay: 'INQUIRY' })).toMatchObject(refused)
    expect(await storedTree()).toEqual(['Indoor'])
    expect(await storedSetting()).toEqual([])
  })

  it('another workspace cannot rename a category, use it as a parent or be affected by a setting', async () => {
    const id = await category('Indoor')
    const outsider = await member('OWNER')
    const own = await category('Theirs', null, outsider.tenantId)
    const missing = { status: 404, body: { code: 'not_found' } }
    expect(await call(outsider, 'PATCH', CATEGORIES, { id, nameZh: 'Taken' })).toMatchObject(missing)
    expect(await call(outsider, 'PATCH', CATEGORIES, { id: own, parentId: id })).toMatchObject(missing)
    expect(await call(outsider, 'POST', CATEGORIES, { nameZh: 'Below', parentId: id })).toMatchObject(missing)
    expect((await call(outsider, 'PUT', SETTINGS, { priceDisplay: 'INQUIRY' })).status).toBe(200)
    expect([await storedTree(), await storedTree(outsider.tenantId)]).toEqual([['Indoor'], ['Theirs']])
    expect(await storedSetting()).toEqual([])
  })

  it('loops, a fourth level and a second equal name under one parent are refused; the same name elsewhere is fine', async () => {
    const top = await category('Indoor')
    const mid = await category('Ceiling', top)
    const low = await category('Round', mid)
    const refused = (reason: string) => ({ status: 409, body: { code: 'conflict', reason } })
    expect(await call(owner, 'PATCH', CATEGORIES, { id: top, parentId: low })).toMatchObject(refused('loop'))
    expect(await call(owner, 'PATCH', CATEGORIES, { id: top, parentId: top })).toMatchObject(refused('loop'))
    expect(await call(owner, 'POST', CATEGORIES, { nameZh: 'Tiny', parentId: low })).toMatchObject(refused('too_deep'))
    // The same request sent twice stores one category.
    expect((await call(owner, 'POST', CATEGORIES, { nameZh: 'Round', parentId: top })).status).toBe(201)
    expect(await call(owner, 'POST', CATEGORIES, { nameZh: 'Round', parentId: top })).toMatchObject(refused('duplicate_name'))
    expect(await call(owner, 'PATCH', CATEGORIES, { id: low, parentId: top })).toMatchObject(refused('duplicate_name'))
    expect(await storedTree()).toEqual(['Indoor', 'Indoor > Ceiling', 'Indoor > Ceiling > Round', 'Indoor > Round'])
  })

  it('the price display takes only the two published values, keeps one row and leaves the MOQ setting alone', async () => {
    await sql("INSERT INTO product_setting (tenant_id, price_display, show_moq) VALUES ($1, 'AUTO', false)", [owner.tenantId])
    expect(await call(owner, 'PUT', SETTINGS, { priceDisplay: 'HIDDEN' })).toMatchObject({ status: 400, body: { code: 'invalid_input' } })
    for (const priceDisplay of ['INQUIRY', 'INQUIRY', 'AUTO']) {
      expect((await call(owner, 'PUT', SETTINGS, { priceDisplay })).status).toBe(200)
      expect(await storedSetting()).toEqual([{ price_display: priceDisplay, show_moq: false }])
    }
  })

  it('publishing: the category tree handed to the site follows a move and a rename', async () => {
    const indoor = await category('Indoor')
    const downlights = await category('Downlights')
    const siteId = await shop(downlights)
    expect((await published(siteId)).menu).toEqual(['Downlights', 'Indoor'])
    expect((await call(owner, 'PATCH', CATEGORIES, { id: downlights, nameZh: 'Spotlights', parentId: indoor })).status).toBe(200)
    expect((await published(siteId)).menu).toEqual(['Indoor', 'Indoor > Spotlights'])
  })

  it('publishing: prices on request take the price out of the page source, showing them brings it back', async () => {
    const siteId = await shop(await category('Indoor'))
    expect(await published(siteId)).toMatchObject({ priced: true, otherFacts: true })
    expect((await call(owner, 'PUT', SETTINGS, { priceDisplay: 'INQUIRY' })).status).toBe(200)
    expect(await published(siteId)).toMatchObject({ priced: false, otherFacts: true })
    expect((await call(owner, 'PUT', SETTINGS, { priceDisplay: 'AUTO' })).status).toBe(200)
    expect(await published(siteId)).toMatchObject({ priced: true, otherFacts: true })
  })
})

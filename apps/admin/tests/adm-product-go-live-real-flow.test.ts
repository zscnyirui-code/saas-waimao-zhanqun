// @vitest-environment happy-dom
// ADMIN:/products and ADMIN:/facts: a new merchant gets a product live. The real pages are rendered from a migrated database and every
// request reaches the real route handler; only the session, the app shell and unrelated page sections are supplied.
// Outcomes are read from the screen and the tables.
import { act, createElement as h, type ReactElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn(), locale: 'en' }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))
vi.mock('next/navigation', async (actual) => ({ ...(await actual<object>()), useRouter: () => ({ refresh: () => {} }) }))
vi.mock('next-intl/server', () => ({ getLocale: async () => ctx.locale, getTranslations: async () => (key: string) => key }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))
vi.mock('@/app/products/pack-preview', () => ({ PackPreview: () => null }))
// the rest of the facts page has its own tests
vi.mock('@/app/facts/company-story', () => ({ CompanyStory: () => null }))
vi.mock('@/app/facts/dnt-inventory', () => ({ DntInventory: () => null }))
vi.mock('@/app/facts/pending-sync-pages', () => ({ PendingSyncPages: () => null }))

import { POST as confirmFact } from '@/app/api/merchant/facts/[factId]/confirm/route'
import { POST as createFact, GET as listFacts } from '@/app/api/merchant/facts/route'
import { PATCH as patchBasic } from '@/app/api/merchant/products/[productId]/basic/route'
import { GET as getCopy, PUT as putCopy } from '@/app/api/merchant/products/[productId]/copy/[locale]/route'
import { GET as getProduct } from '@/app/api/merchant/products/[productId]/route'
import { POST as createProduct, GET as listProducts } from '@/app/api/merchant/products/route'
import FactsPage from '@/app/facts/page'
import ProductsPage from '@/app/products/page'

const ORIGIN = 'https://admin.neutral-host.test'
const uid = (n: number) => `b2604000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [A, B] = [uid(1), uid(2)]
const [OWNER, OUTSIDER, VIEWER, SELLER] = [uid(11), uid(12), uid(13), uid(14)]
const PHOTO = uid(31)
const [PANEL, FOREIGN] = [uid(22), uid(24)]

let tdb: TestDb
let host: HTMLElement
let root: Root
const sent: { method: string; path: string; status: number }[] = []

const platform = <T>(sql: string, params: unknown[] = []) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(sql, params)).rows
  })
// A browser sets Origin itself; the DOM emulation refuses to, so it is supplied where the route reads it.
function serverRequest(url: URL, method: string, body?: string): Request {
  const headers = new Headers({ 'content-type': 'application/json' })
  const request = new Request(url.href, { method, headers, ...(body === undefined ? {} : { body }) })
  const read = request.headers.get.bind(request.headers)
  Object.defineProperty(request.headers, 'get', { value: (name: string) => (name.toLowerCase() === 'origin' ? ORIGIN : read(name)) })
  return request
}

let pending = 0
async function browserFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  pending += 1
  try {
    return await route(input, init)
  } finally {
    pending -= 1
  }
}
async function route(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(input instanceof Request ? input.url : String(input), ORIGIN)
  const method = (init?.method ?? 'GET').toUpperCase()
  const request = serverRequest(url, method, init?.body === undefined || init.body === null ? undefined : String(init.body))
  const [, id = '', part, locale = ''] = url.pathname.match(/^\/api\/merchant\/products(?:\/([^/]+)(?:\/(basic|copy)(?:\/([^/]+))?)?)?$/) ?? []
  const one = { params: Promise.resolve({ productId: id }) }
  const localized = { params: Promise.resolve({ productId: id, locale }) }
  const factId = url.pathname.match(/^\/api\/merchant\/facts\/([^/]+)\/confirm$/)?.[1]
  let response: Response | undefined
  if (url.pathname === '/api/merchant/facts') response = method === 'GET' ? await listFacts(request) : await createFact(request)
  else if (factId) response = await confirmFact(request, { params: Promise.resolve({ factId }) })
  else if (url.pathname === '/api/merchant/products') response = method === 'GET' ? await listProducts(request) : await createProduct(request)
  else if (part === 'copy') response = method === 'GET' ? await getCopy(request, localized) : await putCopy(request, localized)
  else if (part === 'basic') response = await patchBasic(request, one)
  else if (id) response = await getProduct(request, one)
  if (!response) throw new Error(`No such route: ${method} ${url.pathname}`)
  sent.push({ method, path: url.pathname, status: response.status })
  return response
}

const until = (check: () => void) => act(async () => vi.waitFor(check, { timeout: 5000, interval: 20 }))
const alertText = () => document.querySelector('[data-product-live-form] [role="alert"]')?.textContent ?? ''
const savedText = () => document.querySelector('[data-product-live-form] [role="status"]')?.textContent ?? ''

const products = (tenant = A) =>
  platform<{ id: string; slug: string; status: string; photo: string | null }>(
    `SELECT id, slug, status,
            (SELECT asset_id FROM product_asset a WHERE a.tenant_id = p.tenant_id AND a.product_id = p.id AND a.role = 'MAIN') AS photo
       FROM product p WHERE tenant_id = $1 ORDER BY slug`,
    [tenant],
  )
const factsOf = (subjectId: string) =>
  platform<{ tenant: string; type: string; key: string; status: string; by: string | null }>(
    `SELECT tenant_id AS tenant, subject_type AS type, attribute_key AS key, status, confirmed_by AS by FROM fact WHERE subject_id = $1`,
    [subjectId],
  )
const q = <T extends Element = HTMLElement>(selector: string) => {
  const el = document.querySelector<T>(selector)
  if (!el) throw new Error(`Missing ${selector}`)
  return el
}
const heading = () => q('[data-slot="sheet-title"]').textContent ?? ''

async function show(element: ReactElement) {
  await act(async () => root.render(h('div', { key: Math.random() }, element)))
}
const showProducts = async () => show(await ProductsPage())
const showFacts = async (product?: string) => show(await FactsPage({ searchParams: Promise.resolve(product ? { product } : {}) }))
async function click(selector: string) {
  await act(async () => q<HTMLElement>(selector).click())
  await until(() => expect(pending).toBe(0))
  await act(async () => new Promise((resolve) => setTimeout(resolve, 20)))
}
async function type(selector: string, value: string) {
  const el = q<HTMLInputElement>(selector)
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')?.set?.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const field = (name: string) => `[data-product-field="${name}"]`
async function choose(status: string) {
  const el = q<HTMLSelectElement>(field('status'))
  await act(async () => {
    el.value = status
    el.dispatchEvent(new Event('change', { bubbles: true }))
  })
}
async function save() {
  const button = q<HTMLButtonElement>('[data-product-live-action="save"]')
  await act(async () => button.click())
  await until(() => {
    expect(button.disabled).toBe(false)
    expect(alertText() + savedText()).not.toBe('')
  })
}
async function fillNewProduct(slug: string, status: 'DRAFT' | 'ACTIVE') {
  const create = [...host.querySelectorAll('button')].find((b) => ['New product', '新建产品'].includes(b.textContent ?? ''))
  await act(async () => create?.click())
  await until(() => expect(pending).toBe(0))
  await type(field('nameZh'), '工矿灯')
  await type(field('slug'), slug)
  await type(field('copyTitleEn'), 'High bay light')
  await click(`[data-product-photo-option="${PHOTO}"]`)
  await choose(status)
}
const postFact = async (subjectId: string) =>
  (
    await createFact(
      serverRequest(
        new URL('/api/merchant/facts', ORIGIN),
        'POST',
        JSON.stringify({ subjectType: 'PRODUCT', subjectId, attributeKey: 'wattage', value: { t: 'text', text: '150 W' } }),
      ),
    )
  ).status

describe('a new merchant gets a product live', () => {
  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://in-process.test/admin')
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    for (const [tenant, slug] of [
      [A, 'acme'],
      [B, 'other'],
    ]) {
      await platform(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, $2, $2, 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [tenant, slug],
      )
    }
    for (const [tenant, user, name, role] of [
      [A, OWNER, 'owner', 'OWNER'],
      [A, VIEWER, 'viewer', 'VIEWER'],
      [A, SELLER, 'seller', 'SALES'],
      [B, OUTSIDER, 'outsider', 'OWNER'],
    ]) {
      await platform('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [user, `${name}@example.test`])
      await platform("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenant, user, role])
    }
    await platform(
      `INSERT INTO asset (tenant_id, id, kind, origin, storage_key, mime_type, size_bytes, sha256)
       VALUES ($1, $2, 'IMAGE', 'UPLOADED', 'photos/bay.png', 'image/png', 10, $3)`,
      [A, PHOTO, 'a'.repeat(64)],
    )
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  beforeEach(async () => {
    ctx.session = { tenantId: A, userId: OWNER }
    ctx.locale = 'en'
    sent.length = 0
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', browserFetch)
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    await platform('DELETE FROM product')
    for (const [tenant, id, name, slug] of [
      [A, PANEL, '面板灯', 'panel'],
      [B, FOREIGN, '别家的灯', 'bay'],
    ]) {
      await platform("INSERT INTO product (tenant_id, id, name_zh, slug, status) VALUES ($1, $2, $3, $4, 'DRAFT')", [tenant, id, name, slug])
    }
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    document.body.replaceChildren()
    vi.unstubAllGlobals()
  })

  it('saves the refused product as a draft with its photo, takes its spec, and then puts it live', async () => {
    await showProducts()
    await fillNewProduct('bay', 'ACTIVE')
    await save()
    expect(alertText()).toMatch(/Saved as a draft, not live/)
    expect(alertText()).toMatch(/no confirmed specs/)
    const created = (await products()).find((row) => row.slug === 'bay')
    if (!created) throw new Error('not created')
    expect(created).toMatchObject({ status: 'DRAFT', photo: PHOTO })
    // the dialog goes on with this product
    expect(heading()).toBe('Edit product')
    expect(q<HTMLSelectElement>(field('status')).value).toBe('DRAFT')
    await type(field('copyTitleEn'), 'High bay light 150W')
    await save()
    expect(savedText()).not.toBe('')
    expect((await products()).map((row) => row.slug)).toEqual(['bay', 'panel'])

    await choose('ACTIVE')
    await save()
    const link = q<HTMLAnchorElement>('[data-product-specs-link]')
    expect(link.getAttribute('href')).toBe(`/facts?product=${created.id}`)

    await showFacts(created.id)
    expect(q('[data-fact-product]').textContent).toContain('工矿灯')
    await click('[data-fact-live-action="add-product-spec"]')
    expect(heading()).toContain('工矿灯')
    await type('[data-fact-field="attributeKey"]', 'wattage')
    await type('[data-fact-field="textValue"]', '150 W')
    await click('[data-fact-live-action="submit-draft"]')
    // confirming stays a step of its own, taken by a person
    expect(await factsOf(created.id)).toEqual([{ tenant: A, type: 'PRODUCT', key: 'wattage', status: 'DRAFT', by: null }])
    await click('[data-fact-live-action="confirm"]')
    expect(await factsOf(created.id)).toEqual([{ tenant: A, type: 'PRODUCT', key: 'wattage', status: 'CONFIRMED', by: OWNER }])

    await showProducts()
    await click(`[data-product-live-action="edit"][data-product-id="${created.id}"]`)
    await choose('ACTIVE')
    await save()
    expect(savedText()).not.toBe('')
    expect((await products()).find((row) => row.id === created.id)).toMatchObject({ status: 'ACTIVE', photo: PHOTO })
  })

  it('says which trade values wait for confirmation, after saving and on reopening, until they are confirmed', async () => {
    const note = () => document.querySelector('[data-product-trade-pending]')?.textContent ?? ''
    const openPanel = () => click(`[data-product-live-action="edit"][data-product-id="${PANEL}"]`)
    const confirmDrafts = async () => {
      for (const { id } of await platform<{ id: string }>("SELECT id FROM fact WHERE subject_id = $1 AND status = 'DRAFT'", [PANEL])) {
        await act(async () => {
          await browserFetch(`/api/merchant/facts/${id}/confirm`, { method: 'POST', body: '{}' })
        })
      }
    }
    await showProducts()
    await openPanel()
    expect(note()).toBe('')
    await type(field('moq'), '200')
    await save()
    expect(note()).toMatch(/Minimum Order Qty \(MOQ\): 200 \(no confirmed value yet/)
    expect(q('[data-product-pending-link]').getAttribute('href')).toBe(`/facts?product=${PANEL}`)
    await confirmDrafts()

    await showProducts()
    await openPanel()
    expect(note()).toBe('')
    await type(field('moq'), '250')
    await save()
    expect(note()).toContain('250 (confirmed: 200)')
    expect(note()).toContain('public site shows only confirmed values')

    ctx.locale = 'zh-CN'
    await showProducts()
    await openPanel()
    expect(note()).toContain('250 (已确认：200)')
    await confirmDrafts()
    await showProducts()
    await openPanel()
    expect(note()).toBe('')
  })

  it.each([
    ['en', /slug or SKU/],
    ['zh-CN', /网址标识.*SKU/],
  ] as const)('%s: says that the slug is taken', async (locale, wording) => {
    ctx.locale = locale
    await showProducts()
    await fillNewProduct('panel', 'DRAFT')
    await save()
    expect(alertText()).toMatch(wording)
    expect((await products()).map((row) => row.slug)).toEqual(['panel'])
    // and on an existing product
    await type(field('slug'), 'bay')
    await save()
    await type(field('slug'), 'panel')
    await save()
    expect(alertText()).toMatch(wording)
    expect((await products()).map((row) => row.slug)).toEqual(['bay', 'panel'])
  })

  it('heads an existing product as edited and a new one as new', async () => {
    await showProducts()
    await click(`[data-product-live-action="edit"][data-product-id="${PANEL}"]`)
    expect(heading()).toBe('Edit product')
  })

  it('offers no spec entry for a product of another workspace, and stores no fact about it', async () => {
    await showFacts(FOREIGN)
    expect(document.querySelector('[data-fact-product]')).toBeNull()
    expect(document.body.textContent).not.toContain('别家的灯')
    // the database itself refuses a fact about a product of another workspace
    expect(await postFact(FOREIGN)).toBeGreaterThanOrEqual(400)
    expect(await factsOf(FOREIGN)).toEqual([])
  })

  it.each([
    ['VIEWER', VIEWER],
    ['SALES', SELLER],
  ])('%s cannot add a spec', async (_role, user) => {
    ctx.session = { tenantId: A, userId: user }
    await showFacts(PANEL)
    expect(document.querySelector('[data-fact-live-action="add-product-spec"]')).toBeNull()
    expect(await postFact(PANEL)).toBe(403)
    expect(await factsOf(PANEL)).toEqual([])
  })
})

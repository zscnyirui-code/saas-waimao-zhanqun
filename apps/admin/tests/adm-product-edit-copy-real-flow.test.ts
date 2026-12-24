// @vitest-environment happy-dom
// #78 /products and #74 /products/catalog: a merchant edits a stored product and its English copy.
// The real pages are rendered from a migrated database and every request the drawer makes reaches the real route handler;
// only the session, the app shell and the unrelated industry pack preview are supplied. Outcomes are read from the screen and the tables.
import { act, createElement as h, type ReactElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn(), locale: 'en' }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => ctx.locale, getTranslations: async () => (key: string) => key }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))
vi.mock('@/app/products/pack-preview', () => ({ PackPreview: () => null }))

import { PATCH as patchBasic } from '@/app/api/merchant/products/[productId]/basic/route'
import { GET as getCopy, PUT as putCopy } from '@/app/api/merchant/products/[productId]/copy/[locale]/route'
import { GET as getProduct } from '@/app/api/merchant/products/[productId]/route'
import { POST as createProduct, GET as listProducts } from '@/app/api/merchant/products/route'
import CatalogPage from '@/app/products/catalog/page'
import ProductsPage from '@/app/products/page'

const ORIGIN = 'https://admin.neutral-host.test'
const uid = (n: number) => `a7480000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [A, B] = [uid(1), uid(2)]
const [OWNER, OUTSIDER] = [uid(11), uid(12)]
const [LAMP, PANEL, OLD, FOREIGN] = [uid(21), uid(22), uid(23), uid(24)]
const LISTS = { sellingPoints: ['Dimmable', 'IP65'], applications: ['Warehouse'] }

type Copy = { title: string; description: string | null; sellingPoints: string[]; applications: string[] }

let tdb: TestDb
let host: HTMLElement
let root: Root
const sent: { method: string; path: string; status: number }[] = []
const writes = () => sent.filter((r) => r.method !== 'GET')

const platform = <T>(sql: string, params: unknown[] = []) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(sql, params)).rows
  })
const statusOf = async (id: string) => (await platform<{ status: string }>('SELECT status FROM product WHERE id = $1', [id]))[0]?.status
const copyOf = async (id: string) =>
  (
    await platform<Copy>(
      `SELECT title, description, selling_points AS "sellingPoints", applications FROM product_copy WHERE product_id = $1 AND locale = 'en'`,
      [id],
    )
  )[0] ?? null
const seedCopy = (tenant: string, id: string, user: string, title: string, description: string) =>
  platform(
    `INSERT INTO product_copy (tenant_id, product_id, locale, title, description, selling_points, applications, author_type, edited_by)
     VALUES ($1, $2, 'en', $3, $4, $5, $6, 'USER', $7)`,
    [tenant, id, title, description, LISTS.sellingPoints, LISTS.applications, user],
  )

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
  let response: Response | undefined
  if (url.pathname === '/api/merchant/products') response = method === 'GET' ? await listProducts(request) : await createProduct(request)
  else if (part === 'copy') response = method === 'GET' ? await getCopy(request, localized) : await putCopy(request, localized)
  else if (part === 'basic') response = await patchBasic(request, one)
  else if (id) response = await getProduct(request, one)
  if (!response) throw new Error(`No such route: ${method} ${url.pathname}`)
  sent.push({ method, path: url.pathname, status: response.status })
  return response
}

const field = <T extends HTMLElement = HTMLInputElement>(name: string) => {
  const el = document.querySelector<T>(`[data-product-field="${name}"]`)
  if (!el) throw new Error(`Missing field ${name}`)
  return el
}
const until = (check: () => void) => act(async () => vi.waitFor(check, { timeout: 5000, interval: 20 }))
const alertText = () => document.querySelector('[data-product-live-form] [role="alert"]')?.textContent ?? ''
const savedText = () => document.querySelector('[data-product-live-form] [role="status"]')?.textContent ?? ''

async function show(page: '/products' | '/products/catalog' = '/products/catalog') {
  const element: ReactElement = page === '/products' ? await ProductsPage() : await CatalogPage({})
  await act(async () => root.render(h('div', { key: Math.random() }, element)))
}
async function openEdit(id: string) {
  const edit = host.querySelector<HTMLButtonElement>(`[data-product-live-action="edit"][data-product-id="${id}"]`)
  if (!edit) throw new Error(`Product ${id} is not listed`)
  await act(async () => edit.click())
  // A merchant starts typing once the drawer has finished loading.
  await until(() => expect(pending).toBe(0))
  await act(async () => new Promise((resolve) => setTimeout(resolve, 20)))
}
async function type(name: string, value: string) {
  const el = field<HTMLInputElement | HTMLTextAreaElement>(name)
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')?.set?.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
async function choose(status: string) {
  const el = field<HTMLSelectElement>('status')
  await act(async () => {
    el.value = status
    el.dispatchEvent(new Event('change', { bubbles: true }))
  })
}
/** Presses Save and waits for the outcome the merchant is shown. */
async function save(outcome: 'saved' | 'refused') {
  const button = document.querySelector<HTMLButtonElement>('[data-product-live-action="save"]')
  if (!button) throw new Error('Missing save button')
  await act(async () => button.click())
  await until(() => {
    expect(button.disabled).toBe(false)
    expect(alertText() + savedText()).not.toBe('')
  })
  expect({ refused: alertText() !== '', saved: savedText() !== '' }).toEqual({ refused: outcome === 'refused', saved: outcome === 'saved' })
}

describe('#78 #74 edit a product and its English copy', () => {
  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://in-process.test/admin')
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    for (const [tenant, slug, user] of [
      [A, 'acme', OWNER],
      [B, 'other', OUTSIDER],
    ] as const) {
      await platform(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, $2, $2, 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [tenant, slug],
      )
      await platform('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [user, `${slug}@example.test`])
      await platform("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [tenant, user])
    }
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
    // LAMP is live without copy, PANEL is live with copy, OLD is discontinued with copy; FOREIGN belongs to the other workspace.
    for (const [tenant, id, name, slug, status] of [
      [A, LAMP, '工矿灯', 'lamp', 'ACTIVE'],
      [A, PANEL, '面板灯', 'panel', 'ACTIVE'],
      [A, OLD, '旧款灯', 'old-lamp', 'DISCONTINUED'],
      [B, FOREIGN, '别家的灯', 'panel', 'ACTIVE'],
    ]) {
      await platform('INSERT INTO product (tenant_id, id, name_zh, slug, status) VALUES ($1, $2, $3, $4, $5)', [tenant, id, name, slug, status])
    }
    await seedCopy(A, PANEL, OWNER, 'Panel light', 'Slim panel')
    await seedCopy(A, OLD, OWNER, 'Old lamp', 'Retired model')
    await seedCopy(B, FOREIGN, OUTSIDER, 'Foreign lamp', 'Not yours')
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    document.body.replaceChildren()
    vi.unstubAllGlobals()
  })

  it.each(['/products', '/products/catalog'] as const)('%s: a saved title is there on the next edit and can be changed again', async (page) => {
    await show(page)
    await openEdit(LAMP)
    await type('copyTitleEn', 'High bay light')
    await type('copyDescEn', 'For warehouses')
    await save('saved')
    // A second save without leaving the drawer.
    await type('copyTitleEn', 'High bay light 150W')
    await save('saved')

    await show(page)
    await openEdit(LAMP)
    await until(() => expect(field('copyTitleEn').value).toBe('High bay light 150W'))
    expect(field('copyDescEn').value).toBe('For warehouses')
    await type('copyTitleEn', 'High bay light 200W')
    await save('saved')
    expect(await copyOf(LAMP)).toMatchObject({ title: 'High bay light 200W', description: 'For warehouses' })
    expect(await statusOf(LAMP)).toBe('ACTIVE')
  })

  it('loads the copy of the product being edited and changes nothing else in it', async () => {
    await show()
    await openEdit(PANEL)
    await until(() => expect(field('copyTitleEn').value).toBe('Panel light'))
    expect(field('copyDescEn').value).toBe('Slim panel')
    await type('copyDescEn', 'Slim panel, 40 W')
    await save('saved')
    expect(await copyOf(PANEL)).toEqual({ title: 'Panel light', description: 'Slim panel, 40 W', ...LISTS })
    expect(await statusOf(PANEL)).toBe('ACTIVE')
    expect(await copyOf(FOREIGN)).toEqual({ title: 'Foreign lamp', description: 'Not yours', ...LISTS })
  })

  it('keeps the product live, and the newer text, when a colleague changed the copy meanwhile', async () => {
    await show()
    await openEdit(PANEL)
    await until(() => expect(field('copyTitleEn').value).toBe('Panel light'))
    await platform("UPDATE product_copy SET title = 'Panel by colleague' WHERE product_id = $1", [PANEL])
    await type('copyTitleEn', 'Panel by me')
    await save('refused')
    expect(await statusOf(PANEL)).toBe('ACTIVE')
    expect((await copyOf(PANEL))?.title).toBe('Panel by colleague')
  })

  it('keeps the product live when its new slug is already taken', async () => {
    await show()
    await openEdit(LAMP)
    await type('copyTitleEn', 'High bay light')
    await type('slug', 'panel')
    await save('refused')
    expect(await platform('SELECT slug, status FROM product WHERE id = $1', [LAMP])).toEqual([{ slug: 'lamp', status: 'ACTIVE' }])
  })

  it.each([
    ['en', /title/i],
    ['zh-CN', /标题/],
  ] as const)('%s: asks for the missing title before sending anything', async (locale, wording) => {
    ctx.locale = locale
    await show()
    await openEdit(LAMP)
    await type('copyDescEn', 'For warehouses')
    await save('refused')
    expect(alertText()).toMatch(wording)
    expect(writes()).toEqual([])
    expect(field('copyDescEn').value).toBe('For warehouses')

    // The same request once the title is there goes through.
    await type('copyTitleEn', 'High bay light')
    await save('saved')
    expect(await copyOf(LAMP)).toMatchObject({ title: 'High bay light', description: 'For warehouses' })
  })

  it('puts a discontinued product back on sale together with a new title', async () => {
    await show()
    await openEdit(OLD)
    await until(() => expect(field('copyTitleEn').value).toBe('Old lamp'))
    await choose('ACTIVE')
    await type('copyTitleEn', 'Old lamp, reissued')
    await save('saved')
    expect(await statusOf(OLD)).toBe('ACTIVE')
    expect(await copyOf(OLD)).toEqual({ title: 'Old lamp, reissued', description: 'Retired model', ...LISTS })
    expect(host.querySelector(`#product-${OLD.replaceAll('-', '')}`)?.textContent).toContain('ACTIVE')
  })

  it.each([
    ['en', (n: number) => new RegExp(`^All ${n}$`), (n: number) => new RegExp(`^Current view: ${n} products?$`)],
    ['zh-CN', (n: number) => new RegExp(`^全部 ${n}$`), (n: number) => new RegExp(`^当前视图：${n} 条产品记录$`)],
  ] as const)('%s: counts the products of this workspace and of the current view', async (locale, all, view) => {
    ctx.locale = locale
    const db = createEntryDb(tdb.appDriver, 'admin')
    await db.asTenant({ tenantId: A, userId: OWNER, actor: 'MEMBER' }, (tx) =>
      tx.query(
        `INSERT INTO fact (tenant_id, subject_type, subject_id, attribute_key, value, status, origin, confirmed_by, confirmed_at)
         VALUES ($1, 'PRODUCT', $2, 'finish', '{"t":"text","text":"Matte white"}'::jsonb, 'CONFIRMED', 'OWNER_INPUT', $3, now())`,
        [A, PANEL, OWNER],
      ),
    )
    await show()
    const tabs = () => [...host.querySelectorAll<HTMLButtonElement>('[role="toolbar"] [data-slot="segmented-control-item"]')]
    const rows = () => host.querySelectorAll('tbody tr[id^="product-"]').length
    const summary = () => [...host.querySelectorAll('[role="toolbar"] span')].map((s) => s.textContent ?? '')
    const number = (el?: Element) => Number(el?.textContent?.match(/(\d+)$/)?.[1])
    expect(rows()).toBe(3)
    expect(tabs()[0]?.textContent).toMatch(all(3))
    expect(summary().some((s) => view(3).test(s))).toBe(true)

    // LAMP and OLD have no confirmed facts; PANEL has a fact and copy.
    expect(number(tabs()[1])).toBe(2)
    expect(number(tabs()[2])).toBe(0)
    await act(async () => tabs()[1]?.click())
    expect(rows()).toBe(2)
    expect(summary().some((s) => view(2).test(s))).toBe(true)
    expect(tabs()[0]?.textContent).toMatch(all(3))
  })
})

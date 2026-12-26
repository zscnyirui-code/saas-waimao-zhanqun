// @vitest-environment happy-dom
// B5-02: the product drawer orders, adds and removes the photos of the product page. Real page, routes and migrated database.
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

import { GET as listAssets } from '@/app/api/merchant/assets/route'
import { GET as listLinks } from '@/app/api/merchant/products/[productId]/assets/route'
import { PATCH as patchBasic } from '@/app/api/merchant/products/[productId]/basic/route'
import { GET as getCopy, PUT as putCopy } from '@/app/api/merchant/products/[productId]/copy/[locale]/route'
import { GET as listProducts } from '@/app/api/merchant/products/route'
import CatalogPage from '@/app/products/catalog/page'
import ProductsPage from '@/app/products/page'

const ORIGIN = 'https://admin.neutral-host.test'
const uid = (n: number) => `a7480000-0000-4000-9000-${String(n).padStart(12, '0')}`
const [A, B] = [uid(1), uid(2)]
const [OWNER, SELLER, OUTSIDER] = [uid(11), uid(12), uid(13)]
const [LAMP, PANEL, FOREIGN] = [uid(21), uid(22), uid(23)]
const [FRONT, SIDE, RENDER, SHEET, FOREIGN_PHOTO] = [uid(31), uid(32), uid(33), uid(34), uid(35)]

let tdb: TestDb
let host: HTMLElement
let root: Root

const platform = <T>(sql: string, params: unknown[] = []) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(sql, params)).rows
  })
const photosOf = (id: string) =>
  platform<{ tenant: string; asset: string; role: string; by: string | null }>(
    'SELECT tenant_id AS tenant, asset_id AS asset, role, confirmed_by AS by FROM product_asset WHERE product_id = $1 ORDER BY asset_id',
    [id],
  )
const stored = (asset: string) => [{ tenant: A, asset, role: 'MAIN', by: OWNER }]
const seedPhoto = (tenant: string, product: string, asset: string, user: string) =>
  platform(`INSERT INTO product_asset (tenant_id, product_id, asset_id, role, confirmed_by, confirmed_at) VALUES ($1, $2, $3, 'MAIN', $4, now())`, [
    tenant,
    product,
    asset,
    user,
  ])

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
    const url = new URL(input instanceof Request ? input.url : String(input), ORIGIN)
    const method = (init?.method ?? 'GET').toUpperCase()
    const request = serverRequest(url, method, init?.body === undefined || init.body === null ? undefined : String(init.body))
    const [, id = '', part, locale = ''] = url.pathname.match(/^\/api\/merchant\/products\/([^/]+)\/(basic|copy)(?:\/([^/]+))?$/) ?? []
    if (part === 'basic' && method === 'PATCH') return await patchBasic(request, { params: Promise.resolve({ productId: id }) })
    const localized = { params: Promise.resolve({ productId: id, locale }) }
    if (part === 'copy') return method === 'GET' ? await getCopy(request, localized) : await putCopy(request, localized)
    if (method === 'GET' && url.pathname === '/api/merchant/products') return await listProducts(request)
    if (method === 'GET' && url.pathname === '/api/merchant/assets') return await listAssets()
    const linked = url.pathname.match(/^\/api\/merchant\/products\/([^/]+)\/assets$/)?.[1]
    if (linked && method === 'GET') return await listLinks(request, { params: Promise.resolve({ productId: linked }) })
    throw new Error(`No such route: ${method} ${url.pathname}`)
  } finally {
    pending -= 1
  }
}
const patchPhoto = (product: string, mainAssetId: string | null) =>
  patchBasic(serverRequest(new URL(`/api/merchant/products/${product}/basic`, ORIGIN), 'PATCH', JSON.stringify({ mainAssetId })), {
    params: Promise.resolve({ productId: product }),
  })

const until = (check: () => void) => act(async () => vi.waitFor(check, { timeout: 3000, interval: 20 }))
const settle = async () => {
  await until(() => expect(pending).toBe(0))
  await act(async () => new Promise((resolve) => setTimeout(resolve, 20)))
}
const form = () => {
  const el = document.querySelector<HTMLElement>('[data-product-live-form]')
  if (!el) throw new Error('The product drawer is not open')
  return el
}
/** Asset ids of the pictures shown inside an element; the address is accepted with or without dashes in the id. */
const picturesIn = (el: Element | null) =>
  [...(el?.querySelectorAll('img') ?? [])].map((img) => {
    const hex = (img.getAttribute('src') ?? '').replaceAll('-', '').match(/\/api\/merchant\/assets\/([0-9a-f]{32})\/content$/)?.[1]
    return hex?.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5') ?? `unexpected address ${img.getAttribute('src')}`
  })
const listed = (id: string) => {
  const row = host.querySelector(`#product-${id.replaceAll('-', '')}`)
  if (!row) throw new Error(`Product ${id} is not listed`)
  return picturesIn(row)
}
const current = () => picturesIn(form().querySelector('[data-product-photo="current"]'))
const offered = () => [...form().querySelectorAll('[data-product-photo-option]')].map((el) => el.getAttribute('data-product-photo-option'))

async function show(page: '/products' | '/products/catalog' = '/products/catalog') {
  const element: ReactElement = page === '/products' ? await ProductsPage() : await CatalogPage({})
  await act(async () => root.render(h('div', { key: Math.random() }, element)))
}
async function openEdit(id: string) {
  const edit = host.querySelector<HTMLButtonElement>(`[data-product-live-action="edit"][data-product-id="${id}"]`)
  if (!edit) throw new Error(`Product ${id} is not listed`)
  await act(async () => edit.click())
  await settle()
}
async function press(selector: string, what: string) {
  const el = form().querySelector<HTMLElement>(selector)
  if (!el) throw new Error(`The drawer has no control to ${what}`)
  await act(async () => el.click())
  await settle()
}
/** The stored photos may be shown at once or behind a "choose photo" button. */
async function openChoices() {
  if (offered().length === 0) await press('[data-product-live-action="choose-photo"]', 'choose a photo')
}
async function pick(asset: string) {
  await openChoices()
  await press(`[data-product-photo-option="${asset}"]`, `pick photo ${asset}`)
}
async function rename(value: string) {
  const el = form().querySelector<HTMLInputElement>('[data-product-field="nameZh"]')
  if (!el) throw new Error('Missing name field')
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')?.set?.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
async function save() {
  const button = document.querySelector<HTMLButtonElement>('[data-product-live-action="save"]')
  if (!button) throw new Error('Missing save button')
  await act(async () => button.click())
  await until(() => {
    expect(button.disabled).toBe(false)
    expect(form().querySelector('[role="alert"], [role="status"]')).not.toBeNull()
  })
  expect(form().querySelector('[role="alert"]')?.textContent ?? 'saved').toBe('saved')
}

describe('photo order in the product drawer', () => {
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
      [A, SELLER, 'seller', 'SALES'],
      [B, OUTSIDER, 'outsider', 'OWNER'],
    ]) {
      await platform('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [user, `${name}@example.test`])
      await platform("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenant, user, role])
    }
    // FRONT and SIDE are real photos of workspace A; RENDER is AI-made, SHEET is a PDF, FOREIGN_PHOTO belongs to workspace B.
    for (const [index, [tenant, id, kind, origin, name, mime]] of [
      [A, FRONT, 'IMAGE', 'UPLOADED', 'front.png', 'image/png'],
      [A, SIDE, 'IMAGE', 'UPLOADED', 'side.png', 'image/png'],
      [A, RENDER, 'IMAGE', 'AI_GENERATED', 'render.png', 'image/png'],
      [A, SHEET, 'DOCUMENT', 'UPLOADED', 'sheet.pdf', 'application/pdf'],
      [B, FOREIGN_PHOTO, 'IMAGE', 'UPLOADED', 'theirs.png', 'image/png'],
    ].entries()) {
      await platform(
        `INSERT INTO asset (tenant_id, id, kind, origin, storage_key, mime_type, size_bytes, sha256, ai_model)
         VALUES ($1, $2, $3, $4, $5, $6, 100, repeat($7, 64), $8)`,
        [tenant, id, kind, origin, `assets/${tenant}/${name}`, mime, String(index), origin === 'AI_GENERATED' ? 'not stated' : null],
      )
    }
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  beforeEach(async () => {
    ctx.session = { tenantId: A, userId: OWNER }
    ctx.locale = 'en'
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', browserFetch)
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    await platform('DELETE FROM product')
    for (const [tenant, id, name, slug] of [
      [A, LAMP, '工矿灯', 'lamp'],
      [A, PANEL, '面板灯', 'panel'],
      [B, FOREIGN, '别家的灯', 'lamp'],
    ]) {
      await platform("INSERT INTO product (tenant_id, id, name_zh, slug, status) VALUES ($1, $2, $3, $4, 'ACTIVE')", [tenant, id, name, slug])
    }
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    document.body.replaceChildren()
    vi.unstubAllGlobals()
  })

  const order = async () =>
    (await platform<{ asset_id: string }>('SELECT asset_id FROM product_asset WHERE product_id = $1 ORDER BY sort_order', [LAMP])).map((r) => r.asset_id)
  const panel = () => {
    const el = form().querySelector<HTMLElement>('[data-photo-order]')
    if (!el) throw new Error('The drawer has no photo order panel')
    return el
  }
  const shown = () => [...panel().querySelectorAll('[data-photo]')].map((li) => li.getAttribute('data-photo'))
  const ready = () => until(() => expect(panel()).toBeTruthy())
  const click = async (selector: string) => {
    const el = panel().querySelector<HTMLButtonElement>(selector)
    if (!el) throw new Error(`Missing ${selector}`)
    el.focus()
    await act(async () => el.click())
    await settle()
    return el
  }

  it.each(['en', 'zh-CN'])('%s: adds, reorders and removes, keeps focus, and says an unscanned photo waits for the virus check', async (locale) => {
    ctx.locale = locale
    await seedPhoto(A, LAMP, FRONT, OWNER)
    await show()
    await openEdit(LAMP)
    await ready()
    expect(shown()).toEqual([FRONT])
    await click(`[data-photo-add="${SIDE}"]`)
    expect(await order()).toEqual([FRONT, SIDE])
    const down = await click(`[data-photo="${FRONT}"] [data-photo-down]`)
    expect(await order()).toEqual([SIDE, FRONT])
    expect(shown()).toEqual([SIDE, FRONT])
    expect(document.activeElement).toBe(down)
    expect(current()).toEqual([SIDE])
    expect(panel().textContent).toContain(locale === 'en' ? 'after the virus check' : '病毒扫描通过后')
    // 抽屉里的“保存”不能把刚排好的顺序改回去
    await save()
    expect(await order()).toEqual([SIDE, FRONT])
    await click(`[data-photo="${SIDE}"] [data-photo-remove]`)
    expect(await order()).toEqual([FRONT])
  })

  it('shows the order without controls to a member who cannot edit products', async () => {
    await seedPhoto(A, LAMP, FRONT, OWNER)
    ctx.session = { tenantId: A, userId: SELLER }
    await show()
    await openEdit(LAMP)
    await ready()
    expect(shown()).toEqual([FRONT])
    expect(panel().querySelectorAll('button')).toHaveLength(0)
  })
})

// @vitest-environment happy-dom
// #74 /products/catalog and #78 /products: a merchant picks, replaces and removes the main photo of a product.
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

import { GET as listAssets } from '@/app/api/merchant/assets/route'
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

describe('#74 #78 the main photo of a product', () => {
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

  it('the request that saves a photo stores it once, also when it is sent twice', async () => {
    for (let i = 0; i < 2; i += 1) {
      const res = await patchPhoto(LAMP, FRONT)
      expect({ status: res.status, body: await res.json() }).toMatchObject({ status: 200, body: { product: { id: LAMP, mainAssetId: FRONT } } })
    }
    expect(await photosOf(LAMP)).toEqual(stored(FRONT))
  })

  it.each(['/products', '/products/catalog'] as const)('%s: a picked photo is stored and shown in the list and the drawer after a reload', async (page) => {
    await show(page)
    expect(listed(LAMP)).toEqual([])
    await openEdit(LAMP)
    expect(current()).toEqual([])
    await pick(FRONT)
    await save()
    expect(await photosOf(LAMP)).toEqual(stored(FRONT))
    expect(listed(LAMP)).toEqual([FRONT])

    await show(page)
    expect(listed(LAMP)).toEqual([FRONT])
    expect(listed(PANEL)).toEqual([])
    await openEdit(LAMP)
    expect(current()).toEqual([FRONT])
  })

  it('replaces the photo with another one', async () => {
    await seedPhoto(A, LAMP, FRONT, OWNER)
    await show()
    await openEdit(LAMP)
    expect(current()).toEqual([FRONT])
    await pick(SIDE)
    await save()
    expect(await photosOf(LAMP)).toEqual(stored(SIDE))
    await show()
    expect(listed(LAMP)).toEqual([SIDE])
    await openEdit(LAMP)
    expect(current()).toEqual([SIDE])
  })

  it('removes the photo from the product and keeps it in the library', async () => {
    await seedPhoto(A, LAMP, FRONT, OWNER)
    await seedPhoto(A, PANEL, FRONT, OWNER)
    await show()
    await openEdit(LAMP)
    await press('[data-product-live-action="remove-photo"]', 'remove the photo')
    await save()
    expect(await photosOf(LAMP)).toEqual([])
    expect(await photosOf(PANEL)).toEqual(stored(FRONT))
    await show()
    expect(listed(LAMP)).toEqual([])
    expect(listed(PANEL)).toEqual([FRONT])
    await openEdit(LAMP)
    expect(current()).toEqual([])
    await openChoices()
    expect(offered()).toContain(FRONT)
  })

  it('keeps the photo when only the name is changed', async () => {
    await seedPhoto(A, LAMP, FRONT, OWNER)
    await show()
    await openEdit(LAMP)
    await rename('工矿灯二代')
    await save()
    expect(await platform('SELECT name_zh FROM product WHERE id = $1', [LAMP])).toEqual([{ name_zh: '工矿灯二代' }])
    expect(await photosOf(LAMP)).toEqual(stored(FRONT))
    expect(listed(LAMP)).toEqual([FRONT])
  })

  it('offers only the real photos of this workspace', async () => {
    await show()
    await openEdit(LAMP)
    await openChoices()
    expect(offered().sort()).toEqual([FRONT, SIDE])
  })

  it("refuses another workspace's photo and product, and keeps the photo there was", async () => {
    await seedPhoto(A, LAMP, FRONT, OWNER)
    await seedPhoto(B, FOREIGN, FOREIGN_PHOTO, OUTSIDER)
    const photo = await patchPhoto(LAMP, FOREIGN_PHOTO)
    expect({ status: photo.status, body: await photo.json() }).toMatchObject({ status: 400, body: { error: 'invalid_input' } })
    const product = await patchPhoto(FOREIGN, FRONT)
    expect({ status: product.status, body: await product.json() }).toMatchObject({ status: 404, body: { error: 'not_found' } })
    expect(await photosOf(LAMP)).toEqual(stored(FRONT))
    expect(await photosOf(FOREIGN)).toEqual([{ tenant: B, asset: FOREIGN_PHOTO, role: 'MAIN', by: OUTSIDER }])
  })

  it('a sales member cannot remove the photo', async () => {
    await seedPhoto(A, LAMP, FRONT, OWNER)
    ctx.session = { tenantId: A, userId: SELLER }
    const res = await patchPhoto(LAMP, null)
    expect({ status: res.status, body: await res.json() }).toMatchObject({ status: 403, body: { error: 'forbidden' } })
    expect(await photosOf(LAMP)).toEqual(stored(FRONT))
  })
})

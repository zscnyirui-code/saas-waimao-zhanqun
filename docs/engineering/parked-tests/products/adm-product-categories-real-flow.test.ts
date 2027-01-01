// @vitest-environment happy-dom
// B4-01: a merchant builds and changes the product category tree (three levels at most) and files products under it.
// Page panel -> routes -> database -> category tree of the next publish. Only the session is controlled.
import { existsSync } from 'node:fs'
import path from 'node:path'
import { MESSAGES } from '@platform/i18n'
import { createTranslator } from 'next-intl'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {}, push() {}, replace() {} }) }))
vi.mock('next-intl/server', () => ({
  getLocale: async () => 'en',
  getTranslations: async (namespace: never) => createTranslator({ locale: 'en', messages: MESSAGES.en, namespace }),
}))

import { PATCH as patchBasic } from '@/app/api/merchant/products/[productId]/basic/route'
import { GET as listProducts } from '@/app/api/merchant/products/route'
import ProductsPage from '@/app/products/page'
import { assembleMerchantSiteSpecFromDb } from '@/server/merchant-site-compile'

const ORIGIN = 'https://admin.neutral-host.test'
const CATEGORIES = '/api/merchant/products/categories'
const DIR = path.resolve(__dirname, '../src/app/api/merchant/products/categories')
type Method = 'GET' | 'POST' | 'PATCH'
type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>
interface Category {
  id: string
  parentId: string | null
  depth: number
  nameZh: string
  slug: string
}

/** Loaded by path, so a missing route fails each case with a plain message instead of breaking the file. */
async function route(file: string, method: Method): Promise<Handler> {
  const target = path.join(DIR, file)
  expect(existsSync(target), `a merchant cannot manage categories: ${method} ${CATEGORIES} (${file}) does not exist`).toBe(true)
  const found = ((await import(/* @vite-ignore */ target)) as Partial<Record<Method, Handler>>)[method]
  if (!found) throw new Error(`${file} does not handle ${method}`)
  return found
}

function request(url: string, method: string, body?: BodyInit | null): Request {
  const made = new Request(ORIGIN + url, { method, ...(body ? { body } : {}) })
  // happy-dom drops the Origin a browser would add by itself
  Object.defineProperty(made, 'headers', { value: new Headers({ 'content-type': 'application/json', origin: ORIGIN }) })
  return made
}

async function dispatch(url: string, method: string, body?: BodyInit | null): Promise<Response> {
  const made = request(url, method, body)
  if (url === CATEGORIES) return (await route('route.ts', method as Method))(made, { params: Promise.resolve({}) })
  const categoryId = /\/categories\/([^/]+)$/.exec(url)?.[1]
  if (categoryId) return (await route('[categoryId]/route.ts', method as Method))(made, { params: Promise.resolve({ categoryId }) })
  const productId = /\/products\/([^/]+)\/basic$/.exec(url)?.[1]
  if (productId && method === 'PATCH') return patchBasic(made, { params: Promise.resolve({ productId }) })
  if (url === '/api/merchant/products') return listProducts(made)
  return Response.json({ error: 'not_found' }, { status: 404 })
}

describe('B4-01 product categories', () => {
  let tdb: TestDb
  let db: ReturnType<typeof createEntryDb>
  let host: HTMLDivElement
  let root: Root
  const shops: Record<string, { tenantId: string; siteId: string; productId: string; users: Record<string, string> }> = {}

  const sql = async <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, params)).rows
    })
  const shop = (slug: string) => shops[slug] as (typeof shops)[string]
  const as = (slug: string, role: string) => {
    ctx.session = { tenantId: shop(slug).tenantId, userId: String(shop(slug).users[role]) }
  }
  const add = (body: unknown) => dispatch(CATEGORIES, 'POST', JSON.stringify(body))
  const change = (id: string, body: unknown) => dispatch(`${CATEGORIES}/${id}`, 'PATCH', JSON.stringify(body))
  const added = async (nameZh: string, parentId: string | null = null) => {
    const res = await add({ nameZh, parentId })
    expect(res.status).toBe(201)
    return ((await res.json()) as { id: string }).id
  }
  const tree = async () => {
    const res = await dispatch(CATEGORIES, 'GET')
    expect(res.status).toBe(200)
    return (await res.json()) as { categories: Category[]; canEdit: boolean }
  }
  const outline = async () => (await tree()).categories.map((c) => [c.nameZh, c.parentId, c.depth])
  const refusal = async (res: Response) => [res.status, ((await res.json()) as { code: string }).code]

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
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
      for (const role of ['OWNER', 'SALES', 'FINANCE']) {
        users[role] = await id('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [`${role.toLowerCase()}@${slug}.test`])
        await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenantId, users[role], role])
      }
      const siteId = await id("INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'en', ARRAY['en'])", [tenantId])
      const productId = await id("INSERT INTO product (tenant_id, name_zh, slug, sku, status) VALUES ($1, 'Downlight', 'downlight', 'DL-1', 'ACTIVE')", [tenantId])
      shops[slug] = { tenantId, siteId, productId, users }
    }
  }, 120_000)

  beforeEach(async () => {
    await sql('UPDATE product SET category_id = NULL')
    await sql('UPDATE product_category SET parent_id = NULL')
    await sql('DELETE FROM product_category')
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => dispatch(String(url), init.method ?? 'GET', init.body))
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })
  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('builds a three-level tree, renames and moves a branch, and refuses a fourth level or a loop', async () => {
    as('acme', 'OWNER')
    expect(await tree()).toEqual({ categories: [], canEdit: true })
    const indoor = await added('室内照明')
    const downlight = await added('筒灯', indoor)
    const antiGlare = await added('防眩筒灯', downlight)
    expect(await outline()).toEqual([
      ['室内照明', null, 1],
      ['筒灯', indoor, 2],
      ['防眩筒灯', downlight, 3],
    ])
    expect(new Set((await tree()).categories.map((c) => c.slug)).size).toBe(3)

    expect(await refusal(await add({ nameZh: '第四级', parentId: antiGlare }))).toEqual([400, 'invalid_input'])
    expect(await refusal(await change(indoor, { parentId: antiGlare }))).toEqual([400, 'invalid_input'])
    expect(await refusal(await add({ nameZh: '   ', parentId: null }))).toEqual([400, 'invalid_input'])

    expect((await change(downlight, { nameZh: '嵌入式筒灯' })).status).toBe(200)
    expect((await change(downlight, { parentId: null })).status).toBe(200)
    expect((await outline()).sort()).toEqual(
      [
        ['室内照明', null, 1],
        ['嵌入式筒灯', null, 1],
        ['防眩筒灯', downlight, 2],
      ].sort(),
    )
  })

  it('adds a category once when the same request is sent again', async () => {
    as('acme', 'OWNER')
    await added('室内照明')
    for (let i = 0; i < 2; i++) expect(await refusal(await add({ nameZh: '室内照明', parentId: null }))).toEqual([409, 'conflict'])
    expect(await outline()).toEqual([['室内照明', null, 1]])
  })

  it('shows the new category, with the product filed under it, in the next publish', async () => {
    as('acme', 'OWNER')
    const indoor = await added('Indoor lighting')
    const { productId, siteId } = shop('acme')
    expect((await dispatch(`/api/merchant/products/${productId}/basic`, 'PATCH', JSON.stringify({ categoryId: indoor }))).status).toBe(200)
    const site = await assembleMerchantSiteSpecFromDb({ db, session: ctx.session as never, siteId, activeLocale: 'en' })
    expect(site.buyerPages.catalog?.categories).toMatchObject([{ id: indoor, name: 'Indoor lighting', count: 1 }])
  })

  it('keeps workspaces apart and refuses members who may not change products', async () => {
    as('acme', 'OWNER')
    const indoor = await added('室内照明')

    as('other', 'OWNER')
    expect((await tree()).categories).toEqual([])
    expect(await refusal(await add({ nameZh: '筒灯', parentId: indoor }))).toEqual([404, 'not_found'])
    expect(await refusal(await change(indoor, { nameZh: '改名' }))).toEqual([404, 'not_found'])
    await added('室内照明')

    as('acme', 'SALES')
    expect(await tree()).toMatchObject({ canEdit: false, categories: [{ id: indoor }] })
    expect(await refusal(await add({ nameZh: '筒灯', parentId: null }))).toEqual([403, 'forbidden'])
    expect(await refusal(await change(indoor, { nameZh: '改名' }))).toEqual([403, 'forbidden'])
    as('acme', 'FINANCE')
    expect((await dispatch(CATEGORIES, 'GET')).status).toBe(403)
    ctx.session = null
    expect((await dispatch(CATEGORIES, 'GET')).status).toBe(401)

    expect(await sql('SELECT name_zh FROM product_category WHERE tenant_id = $1', [shop('acme').tenantId])).toEqual([{ name_zh: '室内照明' }])
  })

  it('has a panel on the products page to add a category and file a product under it', async () => {
    as('acme', 'OWNER')
    const page = await ProductsPage()
    await act(async () => root.render(page))
    const find = <T extends Element>(selector: string): T => {
      const element = host.querySelector<T>(`[data-product-categories] ${selector}`)
      if (!element) throw new Error(`the products page has no category control ${selector}`)
      return element
    }
    const until = (check: () => void | Promise<void>) =>
      vi.waitFor(async () => {
        await act(async () => {})
        await check()
      })
    const choose = async (selector: string, value: string) =>
      act(async () => {
        const select = find<HTMLSelectElement>(selector)
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set?.call(select, value)
        select.dispatchEvent(new Event('change', { bubbles: true }))
      })

    await until(() => void find('input[name="categoryName"]'))
    await act(async () => {
      const input = find<HTMLInputElement>('input[name="categoryName"]')
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, 'Indoor lighting')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => find<HTMLButtonElement>('[data-action="add-category"]').click())
    await until(async () => expect(await outline()).toEqual([['Indoor lighting', null, 1]]))

    const id = String((await tree()).categories[0]?.id)
    await until(() => void find(`select[name="assignCategory"] option[value="${id}"]`))
    await choose('select[name="assignProduct"]', shop('acme').productId)
    await choose('select[name="assignCategory"]', id)
    await act(async () => find<HTMLButtonElement>('[data-action="assign-category"]').click())
    await until(async () =>
      expect(await sql('SELECT category_id FROM product WHERE id = $1', [shop('acme').productId])).toEqual([{ category_id: id }]),
    )
    expect(await sql('SELECT 1 FROM product WHERE tenant_id = $1 AND category_id IS NOT NULL', [shop('other').tenantId])).toEqual([])
  })
})

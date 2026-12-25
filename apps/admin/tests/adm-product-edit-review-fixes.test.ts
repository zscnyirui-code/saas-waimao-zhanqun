// @vitest-environment happy-dom
// Saving a product when something goes wrong half way: a closed drawer, a lost response, a colleague's edit, an outage.
// The real catalog page runs against the real route handlers and a migrated database; only the session, the app shell and
// the industry pack preview are supplied, and `network` decides what happens to a request on its way.
// Each case accepts every truthful outcome: what the merchant is told has to match the stored rows.
import { act, createElement as h, type ReactNode } from 'react'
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

const ORIGIN = 'https://admin.neutral-host.test'
const uid = (n: number) => `a7490000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [TENANT, OWNER, PANEL] = [uid(1), uid(11), uid(21)]

type Row = { nameZh: string; slug: string; status: string; title: string | null }
type Send = () => Promise<Response>

let tdb: TestDb
let host: HTMLElement
let root: Root
let network: (method: string, send: Send) => Promise<Response>
let pending = 0

const platform = <T>(sql: string, params: unknown[] = []) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(sql, params)).rows
  })
/** Every stored product with its English title, by slug. */
const stored = () =>
  platform<Row>(
    `SELECT p.name_zh AS "nameZh", p.slug, p.status, c.title
     FROM product p LEFT JOIN product_copy c ON c.product_id = p.id AND c.locale = 'en' ORDER BY p.slug`,
  )
const panel = async () => {
  const [row] = await stored()
  if (!row) throw new Error('The product is gone')
  return row
}

// A browser sets Origin itself; the DOM emulation refuses to, so it is supplied where the route reads it.
function serverRequest(url: URL, method: string, body?: string): Request {
  const headers = new Headers({ 'content-type': 'application/json' })
  const request = new Request(url.href, { method, headers, ...(body === undefined ? {} : { body }) })
  const read = request.headers.get.bind(request.headers)
  Object.defineProperty(request.headers, 'get', { value: (name: string) => (name.toLowerCase() === 'origin' ? ORIGIN : read(name)) })
  return request
}

async function browserFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  pending += 1
  try {
    return await network((init?.method ?? 'GET').toUpperCase(), () => route(input, init))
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

const settled = async () => {
  await until(() => expect(pending).toBe(0))
  await act(async () => new Promise((resolve) => setTimeout(resolve, 20)))
}
const saveButton = () => {
  const button = document.querySelector<HTMLButtonElement>('[data-product-live-action="save"]')
  if (!button) throw new Error('Missing save button')
  return button
}
const drawer = () => document.querySelector<HTMLElement>('[role="dialog"]')
const newProduct = () => {
  const button = [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'New product')
  if (!button) throw new Error('Missing New product button')
  return button
}

async function openEdit() {
  await act(async () => root.render(h('div', null, await CatalogPage({}))))
  const edit = host.querySelector<HTMLButtonElement>(`[data-product-live-action="edit"][data-product-id="${PANEL}"]`)
  if (!edit) throw new Error('The product is not listed')
  await act(async () => edit.click())
  await until(() => expect(field('copyTitleEn').value).toBe('Panel light'))
  await settled()
}
async function pressEscape() {
  await act(async () => {
    drawer()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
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
/** Presses Save and waits until the merchant is told how it went. */
async function save() {
  await act(async () => saveButton().click())
  await until(() => {
    expect(saveButton().disabled).toBe(false)
    expect(alertText() + savedText()).not.toBe('')
  })
  await settled()
}

describe('a product save that is interrupted', () => {
  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://in-process.test/admin')
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await platform(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, 'acme', 'acme', 'acme', 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [TENANT],
    )
    await platform("INSERT INTO user_account (id, email, display_name) VALUES ($1, 'owner@example.test', 'owner')", [OWNER])
    await platform("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [TENANT, OWNER])
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  beforeEach(async () => {
    ctx.session = { tenantId: TENANT, userId: OWNER }
    ctx.locale = 'en'
    network = (_method, send) => send()
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', browserFetch)
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    await platform('DELETE FROM product')
    await platform("INSERT INTO product (tenant_id, id, name_zh, slug, status) VALUES ($1, $2, '面板灯', 'panel', 'ACTIVE')", [TENANT, PANEL])
    await platform(
      `INSERT INTO product_copy (tenant_id, product_id, locale, title, selling_points, applications, author_type, edited_by)
       VALUES ($1, $2, 'en', 'Panel light', '{}', '{}', 'USER', $3)`,
      [TENANT, PANEL, OWNER],
    )
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    document.body.replaceChildren()
    vi.unstubAllGlobals()
  })

  it('does not write a new product over the one whose save was still running', async () => {
    let release = () => {}
    let held = false
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    network = async (method, send) => {
      if (method === 'PUT') {
        held = true
        await gate
      }
      return send()
    }
    await openEdit()
    await type('copyTitleEn', 'Panel light II')
    await act(async () => saveButton().click())
    await until(() => expect(held).toBe(true))

    // Either the drawer or the New product button may wait for the save; if neither does, the merchant is already in the new form.
    await pressEscape()
    const early = !drawer() && !newProduct().disabled
    if (early) await act(async () => newProduct().click())
    release()
    await settled()
    if (!early) {
      await pressEscape()
      await until(() => {
        expect(drawer()).toBeNull()
        expect(newProduct().disabled).toBe(false)
      })
      await act(async () => newProduct().click())
    }
    await until(() => expect(saveButton().disabled).toBe(false))
    await type('nameZh', '新灯')
    await type('slug', 'new-lamp')
    await save()

    expect(await stored()).toEqual([
      { nameZh: '新灯', slug: 'new-lamp', status: 'DRAFT', title: null },
      { nameZh: '面板灯', slug: 'panel', status: 'ACTIVE', title: 'Panel light II' },
    ])
  })

  it.each([
    ['the connection comes back', false],
    ['the connection stays down', true],
  ])('never leaves the product a draft when a response is lost and %s', async (_name, staysDown) => {
    await openEdit()
    await type('copyTitleEn', 'Panel light II')
    await choose('DISCONTINUED')
    let lost = false
    network = async (method, send) => {
      if (lost && staysDown) throw new TypeError('Failed to fetch')
      const response = await send()
      if (method !== 'PATCH' || lost) return response
      // The server has committed this one; only its answer is lost.
      expect(response.status).toBe(200)
      lost = true
      throw new TypeError('Failed to fetch')
    }
    await save()

    expect(lost).toBe(true)
    const { status } = await panel()
    // The save never passes through DRAFT, and success is claimed only for what was stored.
    expect(status).not.toBe('DRAFT')
    if (savedText()) expect(status).toBe('DISCONTINUED')
    else expect(alertText()).not.toBe('')
  })

  it.each([
    [
      'en',
      /\b(other|rest|remaining)\b|\bstatus (was|is|has been) (saved|changed|updated)/i,
      /\bstatus\b[^.;]*\b(not|still|unchanged|kept|restored|remains)\b|\b(not|nor)\b[^.;]*\bstatus\b/i,
    ],
    ['zh-CN', /(其他|其余)[^。；]*已(经)?(保存|更新)|状态已(经)?(保存|更新|修改)/, /状态[^。；]*(未|没有|仍|保持|恢复)|(未|没有)[^。；]*状态/],
  ] as const)('%s: does not claim the new status was saved when a colleague changed the copy', async (locale, claim, denial) => {
    ctx.locale = locale
    await openEdit()
    await platform("UPDATE product_copy SET title = 'Panel by colleague' WHERE product_id = $1", [PANEL])
    await type('copyTitleEn', 'Panel by me')
    await choose('DISCONTINUED')
    await save()

    const row = await panel()
    expect(row.title).toBe('Panel by colleague')
    expect(savedText()).toBe('')
    expect(alertText()).not.toBe('')
    if (row.status !== 'DISCONTINUED') {
      expect(row.status).toBe('ACTIVE')
      if (claim.test(alertText())) expect(alertText()).toMatch(denial)
    }
  })

  it.each([
    ['en', /\b(part|partly|partially|some|other|rest|slug|details)\b/i, /\b(saved|stored|updated)\b/i],
    ['zh-CN', /部分|其他|其余|slug|网址|资料/, /已(经)?(保存|写入|更新)/],
  ] as const)('%s: says that part of the changes was saved when only the copy could not be', async (locale, part, saved) => {
    ctx.locale = locale
    await openEdit()
    await type('slug', 'panel-x')
    await type('copyTitleEn', 'Panel light II')
    network = async (method, send) => (method === 'PUT' ? Response.json({ error: 'external_unavailable' }, { status: 503 }) : send())
    await save()

    const row = await panel()
    expect(row).toMatchObject({ status: 'ACTIVE', title: 'Panel light' })
    expect(savedText()).toBe('')
    expect(alertText()).not.toBe('')
    // Undoing the slug as well would make "nothing was saved" true.
    if (row.slug === 'panel-x') {
      expect(alertText()).toMatch(part)
      expect(alertText()).toMatch(saved)
    }
  })
})

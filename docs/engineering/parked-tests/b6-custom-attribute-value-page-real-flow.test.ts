// @vitest-environment node
// B6-07: a merchant-made attribute must be usable. /products/custom-attributes lists the company's own definitions and
// records a value for one of its products as a draft fact. Real page and real fact route over PGlite.
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { builtinEnvironments } from 'vitest/runtime'
import { POST as createAttribute } from '@/app/api/catalog/custom-attributes/route'
import { POST as createFact } from '@/app/api/merchant/facts/route'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { session, getDb } = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession: session, requireSession: session }))
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('@/server/demo-workspace-guard', () => ({ isUnprovisionedLocalDemoSession: async () => false }))
vi.mock('next-intl/server', () => ({
  getRequestConfig: (fn: unknown) => fn,
  getLocale: async () => 'en',
  getTranslations: async (namespace?: keyof (typeof MESSAGES)['en']) => createTranslator({ locale: 'en', messages: MESSAGES.en, namespace }),
}))

const origin = 'https://merchant.example.test'
const path = '/products/custom-attributes'
let t: TestDb
beforeAll(async () => {
  t = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  getDb.mockResolvedValue(createEntryDb(t.appDriver, 'admin'))
}, 120_000)
afterAll(async () => t?.close())
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

type Page = ReactElement<{ children: ReactNode }>
async function pageBody(): Promise<ReactNode> {
  const file = fileURLToPath(new URL('../src/app/products/custom-attributes/page.tsx', import.meta.url))
  if (!existsSync(file)) throw new Error('B6-07: no page lists the custom attributes a merchant created, and none records their value for a product')
  const { default: page } = (await import(/* @vite-ignore */ file)) as { default: () => Promise<Page> }
  return h(NextIntlClientProvider, { locale: 'en', messages: MESSAGES.en, timeZone: 'UTC' }, (await page()).props.children)
}

async function workspace(label: string) {
  const tenantId = randomUUID()
  const productId = randomUUID()
  const users = { EDITOR: randomUUID(), VIEWER: randomUUID() }
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES($1,$2,'Fixture','示例','VN','lighting','1.0','ACTIVE')",
      [tenantId, tenantId],
    )
    for (const [role, id] of Object.entries(users)) {
      await tx.query('INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,$3)', [id, `${id}@example.test`, role])
      await tx.query("INSERT INTO membership(tenant_id,user_id,role,status) VALUES ($1,$2,$3,'ACTIVE')", [tenantId, id, role])
    }
    await tx.query("INSERT INTO product(id,tenant_id,model_no,name_zh,slug) VALUES ($1,$2,$3,'吊灯',$4)", [productId, tenantId, `MODEL-${label}`, 'pendant'])
  })
  const signIn = (role: keyof typeof users) => session.mockResolvedValue({ tenantId, userId: users[role] })
  signIn('EDITOR')
  const response = await createAttribute(
    new Request(`${origin}/api/catalog/custom-attributes`, {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ key: 'x_pendant_drop', names: { en: `Pendant drop ${label}` }, valueType: 'number', unit: 'cm' }),
    }),
  )
  expect(response.status).toBe(201)
  const facts = () =>
    t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query('SELECT subject_type,subject_id,attribute_key,value,risk_level,status FROM fact WHERE tenant_id=$1', [tenantId])).rows
    })
  return { tenantId, productId, signIn, facts }
}

it('an editor finds the attribute, records 80 cm for a product once, and gets a draft fact in the attribute unit', async () => {
  const setup = builtinEnvironments['happy-dom'].setupVM
  if (!setup) throw new Error('Expected a DOM fixture')
  const other = await workspace('BETA')
  const own = await workspace('ALPHA')
  const env = await setup({ happyDOM: { url: origin + path } })
  try {
    const dom = env.getVmContext() as unknown as Window & typeof globalThis
    for (const [key, value] of Object.entries({ window: dom, document: dom.document, self: dom, location: dom.location, IS_REACT_ACT_ENVIRONMENT: true })) {
      vi.stubGlobal(key, value)
    }
    let sent = 0
    let done = 0
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input, init) => {
        const url = new URL(String(input), origin)
        if (url.pathname !== '/api/merchant/facts' || init?.method !== 'POST') throw new Error(`Unexpected request ${init?.method} ${url.pathname}`)
        sent += 1
        try {
          const response = await createFact(
            new Request(url, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: String(init.body) }),
          )
          expect(response.status).toBe(201)
          return response
        } finally {
          done += 1
        }
      }),
    )
    const { createRoot } = await import('react-dom/client')
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    const body = await pageBody()
    await act(async () => root.render(body))

    const row = host.querySelector<HTMLElement>('[data-custom-attribute="x_pendant_drop"]')
    if (!row) throw new Error('The attribute the merchant created is not listed')
    expect(host.querySelectorAll('[data-custom-attribute]')).toHaveLength(1)
    expect(row.textContent).toContain('Pendant drop ALPHA')
    expect(row.textContent).toContain('cm')
    expect(host.textContent).not.toContain('BETA')
    const form = row.querySelector('form')
    const product = form?.querySelector<HTMLSelectElement>('select[name="productId"]')
    const value = form?.querySelector<HTMLInputElement>('input[name="value"]')
    if (!form || !product || !value) throw new Error('The attribute has no form to record a value for a product')
    expect(Array.from(product.options, (option) => option.value).filter(Boolean)).toEqual([own.productId])

    async function fill(text: string) {
      await act(async () => {
        if (!product || !value) return
        product.value = own.productId
        product.dispatchEvent(new dom.Event('change', { bubbles: true }))
        Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, 'value')?.set?.call(value, text)
        value.dispatchEvent(new dom.Event('input', { bubbles: true }))
      })
    }
    const submit = () => form.dispatchEvent(new dom.Event('submit', { bubbles: true, cancelable: true }))

    await fill('about eighty')
    await act(async () => void submit())
    expect(sent, 'a number attribute does not take words').toBe(0)
    expect(row.querySelector('[role="alert"]')?.textContent).toBeTruthy()

    await fill('80')
    // An impatient double click stays one record.
    await act(async () => {
      submit()
      submit()
    })
    await act(async () => vi.waitFor(() => expect(done).toBeGreaterThan(0), { timeout: 5000, interval: 20 }))
    await act(async () => vi.waitFor(() => expect(row.querySelector('[role="status"]')?.textContent).toBeTruthy(), { timeout: 5000, interval: 20 }))
    expect(sent).toBe(1)
    expect(await own.facts()).toEqual([
      {
        subject_type: 'PRODUCT',
        subject_id: own.productId,
        attribute_key: 'x_pendant_drop',
        value: { t: 'number', n: 80, unit: 'cm' },
        risk_level: 'MEDIUM',
        status: 'DRAFT',
      },
    ])
    expect(await other.facts()).toEqual([])
    await act(async () => root.unmount())
  } finally {
    await env.teardown()
  }
}, 60_000)

it('a viewer reads the definitions but is offered no form', async () => {
  const own = await workspace('GAMMA')
  own.signIn('VIEWER')
  const html = renderToStaticMarkup(await pageBody())
  expect(html).toContain('Pendant drop GAMMA')
  expect(html).not.toContain('<form')
})

it('the products page links to the list', async () => {
  const own = await workspace('DELTA')
  own.signIn('EDITOR')
  const { default: ProductsPage } = await import('@/app/products/page')
  const page = (await ProductsPage()) as Page
  const html = renderToStaticMarkup(h(NextIntlClientProvider, { locale: 'en', messages: MESSAGES.en, timeZone: 'UTC' }, page.props.children))
  expect(html).toContain('href="/products/custom-attributes/new')
  expect(html).toMatch(/href="\/products\/custom-attributes(?:\?[^"]*)?"/)
})

// @vitest-environment happy-dom
// Batch 30, products: faults from a browser walk. Real routes and pages against the fully migrated database.
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))

import { POST as createFact } from '@/app/api/merchant/facts/route'
import { PATCH as patchBasic } from '@/app/api/merchant/products/[productId]/basic/route'
import { POST as batchPublish } from '@/app/api/merchant/products/batch-publish/route'
import { POST as createProduct, GET as listProducts } from '@/app/api/merchant/products/route'
import { GET as getOpenApi } from '@/app/api/open/v1/[resource]/route'
import { GET as getGrowth, POST as postGrowth } from '@/app/api/r3r4/growth/route'
import { BatchPreflightPanel } from '@/app/products/new-sku/batch-preflight-panel'
import messages from '@/app/products/new-sku/messages.en.json'
import { parseBatchImportText } from '@/app/products/new-sku/new-sku-model'
import { NewSkuWorkbench } from '@/app/products/new-sku/new-sku-workbench'
import { FactsDesktopWorkbench } from '@/components/desktop/catalog-facts'
import { ProductsCatalogWorkbench } from '@/components/desktop/catalog-products'
import { FactReviewQueue } from '@/components/desktop/fact-review-queue'
import { exportDataset } from '@/server/data-export'
import { listMerchantFactsSnapshot, listMerchantProductsSnapshot } from '@/server/merchant-catalog-ledger'

const ORIGIN = 'https://admin.neutral-host.test'
const uid = (n: number) => `b3000000-0000-4000-9000-${String(n).padStart(12, '0')}`
const [TENANT, OWNER, OLD, CATEGORY] = [uid(1), uid(2), uid(3), uid(4)]

let tdb: TestDb
let host: HTMLElement
let root: Root

const platform = <T>(sql: string, params: unknown[] = []) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(sql, params)).rows
  })
const db = () => createEntryDb(tdb.appDriver, 'admin')

function request(path: string, method: string, body?: string): Request {
  const req = new Request(`${ORIGIN}${path}`, { method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body }) })
  const read = req.headers.get.bind(req.headers)
  Object.defineProperty(req.headers, 'get', { value: (name: string) => (name.toLowerCase() === 'origin' ? ORIGIN : read(name)) })
  return req
}

let pending = 0
let listFails = false
async function browserFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  pending += 1
  try {
    const path = new URL(String(input), ORIGIN).pathname
    const method = (init?.method ?? 'GET').toUpperCase()
    const body = init?.body ? String(init.body) : undefined
    if (path === '/api/merchant/products' && method === 'GET') {
      return listFails ? new Response('{}', { status: 500 }) : await listProducts(request(path, method))
    }
    if (path === '/api/merchant/products' && method === 'POST') return await createProduct(request(path, method, body))
    if (path === '/api/merchant/products/batch-publish') return await batchPublish(request(path, method, body))
    const basic = path.match(/^\/api\/merchant\/products\/([^/]+)\/basic$/)?.[1]
    if (basic) return await patchBasic(request(path, method, body), { params: Promise.resolve({ productId: basic }) })
    if (path === '/api/merchant/facts' && method === 'POST') return await createFact(request(path, method, body))
    return new Response('{}', { status: 404 })
  } finally {
    pending -= 1
  }
}

const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30))
    await vi.waitFor(() => expect(pending).toBe(0), { timeout: 5000, interval: 20 })
    await new Promise((resolve) => setTimeout(resolve, 30))
  })
const render = async (node: ReactNode) => {
  await act(async () => root.render(node))
  await settle()
}
const press = async (selector: string) => {
  const el = document.querySelector<HTMLElement>(selector)
  if (!el) throw new Error(`Missing ${selector}`)
  await act(async () => el.click())
  await settle()
}
const type = async (selector: string, value: string) => {
  const el = document.querySelector<HTMLInputElement>(selector)
  if (!el) throw new Error(`Missing ${selector}`)
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')?.set?.call(el, value)
    el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
  })
}

const line = (sku: string, name: string) =>
  [
    sku,
    name,
    sku.toLowerCase(),
    'lighting',
    '100',
    'CN',
    '80|90|4000|IP65',
    'test_report',
    'TR-7',
    'true',
    'true',
    'front',
    '600x400x300',
    '12.5',
    '4',
    `${sku} title`,
  ].join('\t')
const pasted = [line('PL-01', 'Panel one'), line('PL-02', 'Panel two'), line('PL-07', 'Panel seven')].join('\n')
const skus = () => platform<{ sku: string }>('SELECT sku FROM product WHERE tenant_id = $1 ORDER BY sku', [TENANT]).then((r) => r.map((x) => x.sku))
const verdict = (sku: string) => document.querySelector(`tr[data-batch-row-sku="${sku}"]`)

beforeAll(async () => {
  vi.stubEnv('DATABASE_URL', 'postgres://in-process.test/admin')
  tdb = await createTestDb()
  ctx.getDb.mockResolvedValue(db())
  await platform(
    `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ($1, 'acme', 'Acme', 'Acme', 'MY', 'lighting', '1.0', 'ACTIVE')`,
    [TENANT],
  )
  await platform('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [OWNER, 'owner@example.test'])
  await platform("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [TENANT, OWNER])
}, 120_000)
afterAll(async () => {
  vi.unstubAllEnvs()
  await tdb?.close()
})
beforeEach(async () => {
  ctx.session = { tenantId: TENANT, userId: OWNER }
  listFails = false
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', browserFetch)
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await platform('DELETE FROM fact WHERE tenant_id = $1', [TENANT])
  await platform('DELETE FROM product WHERE tenant_id = $1', [TENANT])
  await platform('DELETE FROM product_category WHERE tenant_id = $1', [TENANT])
  await platform("INSERT INTO product (tenant_id, id, sku, model_no, name_zh, slug) VALUES ($1, $2, 'PL-07', 'PL-07', 'Old panel', 'old-panel')", [TENANT, OLD])
  await platform("INSERT INTO product_category (tenant_id, id, name_zh, slug) VALUES ($1, $2, 'Panels', 'panels')", [TENANT, CATEGORY])
})
afterEach(async () => {
  await act(async () => root.unmount())
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

const panel = () => h(BatchPreflightPanel, { locale: 'en', copy: messages as never, activePackCode: 'lighting' })

it('the preflight names a row whose SKU exists and saves the others with their evidence reference', async () => {
  await render(panel())
  await type('#batch-import-textarea', pasted)
  await press('[data-action="parse-batch-import"]')
  expect(verdict('PL-07')?.getAttribute('data-batch-verdict')).toBe('FIELD_ANOMALY')
  expect(verdict('PL-07')?.textContent).toContain('SKU already exists')
  expect(verdict('PL-01')?.getAttribute('data-batch-verdict')).toBe('QUALIFIED')
  await press('[data-action="submit-qualified-batch"]')
  expect(document.querySelector('[data-batch-publish-receipt]')).not.toBeNull()
  expect(await skus()).toEqual(['PL-01', 'PL-02', 'PL-07'])
  const quotes = await platform<{ q: string | null }>('SELECT DISTINCT source_quote AS q FROM fact WHERE tenant_id = $1', [TENANT])
  expect(quotes).toEqual([{ q: 'TR-7' }])
})

it('a refusal on saving names the rows that exist and lets the rest be saved', async () => {
  listFails = true
  await render(panel())
  await type('#batch-import-textarea', pasted)
  await press('[data-action="parse-batch-import"]')
  await press('[data-action="submit-qualified-batch"]')
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('PL-07')
  expect(await skus()).toEqual(['PL-07'])
  expect(verdict('PL-07')?.getAttribute('data-batch-verdict')).toBe('FIELD_ANOMALY')
  await press('[data-action="submit-qualified-batch"]')
  expect(await skus()).toEqual(['PL-01', 'PL-02', 'PL-07'])
})

it('comma text keeps a quoted comma in one column and a header row is not a product', () => {
  const rows = parseBatchImportText('SKU,Name,Slug\nPL-01,"Panel, round",pl-01\nPL-02,6" panel,pl-02')
  expect(rows.map((r) => [r.sku, r.nameZh, r.slug])).toEqual([
    ['PL-01', 'Panel, round', 'pl-01'],
    ['PL-02', '6" panel', 'pl-02'],
  ])
})

it('a .csv file is read into the same preflight', async () => {
  await render(panel())
  const input = document.querySelector<HTMLInputElement>('input[type="file"]')
  if (!input) throw new Error('No file choice')
  Object.defineProperty(input, 'files', { value: [new File(['SKU,Name,Slug\nPL-09,"A, B",pl-09'], 'p.csv', { type: 'text/csv' })] })
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await settle()
  expect(verdict('PL-09')?.textContent).toContain('A, B')
  expect(document.querySelector('[data-batch-total]')?.textContent).toBe('1')
})

it('the facts lists say which product each fact belongs to and show the typed reference', async () => {
  await platform(
    `INSERT INTO fact (tenant_id, subject_type, subject_id, attribute_key, value, origin, status, source_quote)
     VALUES ($1, 'PRODUCT', $2, 'luminous_flux', '{"t":"number","n":5000,"unit":"lm"}'::jsonb, 'OWNER_INPUT', 'DRAFT', 'TR-7')`,
    [TENANT, OLD],
  )
  const snapshot = await listMerchantFactsSnapshot(db(), ctx.session, undefined, 'en')
  await render(h(FactsDesktopWorkbench, { locale: 'en', incotermsTitle: 'Incoterms', liveEnabled: true, initialSnapshot: snapshot, canWrite: true }))
  const row = document.querySelector('[data-fact-live-action="confirm"]')?.closest('tr')
  expect(row?.textContent).toContain('PL-07 · Old panel')
  expect(row?.textContent).toContain('TR-7')
  await act(async () => root.unmount())
  root = createRoot(host)
  await render(h(FactReviewQueue, { locale: 'en', liveEnabled: true, busy: false, snapshot, canWrite: true }))
  expect(host.textContent).toContain('PL-07 · Old panel')
})

const categoryOfSku = (sku: string) =>
  platform<{ category_id: string | null }>('SELECT category_id FROM product WHERE tenant_id = $1 AND sku = $2', [TENANT, sku]).then((r) => r[0]?.category_id)

it('the product drawer chooses a category for a new and for an existing product', async () => {
  const initialSnapshot = await listMerchantProductsSnapshot(db(), ctx.session)
  await render(h(ProductsCatalogWorkbench, { locale: 'en', liveEnabled: true, initialSnapshot, canWrite: true }))
  await act(async () => {
    window.dispatchEvent(new CustomEvent('product-categories', { detail: [{ id: CATEGORY, nameZh: 'Panels', slug: 'panels' }] }))
  })
  await press(`[data-product-live-action="edit"][data-product-id="${OLD}"]`)
  await type('[data-product-field="category"]', CATEGORY)
  await press('[data-product-live-action="save"]')
  expect(await categoryOfSku('PL-07')).toBe(CATEGORY)
  await type('[data-product-field="category"]', '')
  await press('[data-product-live-action="save"]')
  expect(await categoryOfSku('PL-07')).toBeNull()
})

it('the new product form and the batch form save the chosen category', async () => {
  await render(h(NewSkuWorkbench, { locale: 'en', initialContext: { workspaceRef: 'W', accountRef: 'A' } as never }))
  await type('[name="nameZh"]', 'New one')
  await type('[name="slug"]', 'new-one')
  await type('[name="sku"]', 'NEW-1')
  await type('[name="categoryId"]', CATEGORY)
  await press('[data-action="save-draft-sku"]')
  expect(await categoryOfSku('NEW-1')).toBe(CATEGORY)

  await act(async () => root.unmount())
  root = createRoot(host)
  await render(panel())
  await type('#batch-import-textarea', line('PL-11', 'Panel eleven'))
  await press('[data-action="parse-batch-import"]')
  await type('[name="batchCategoryId"]', CATEGORY)
  await press('[data-action="submit-qualified-batch"]')
  expect(await categoryOfSku('PL-11')).toBe(CATEGORY)
})

it('the Products export and the open API give the English name next to the existing columns', async () => {
  await platform(
    "INSERT INTO product_copy (tenant_id, product_id, locale, title, author_type, edited_by) VALUES ($1, $2, 'en', 'Old panel, round', 'USER', $3)",
    [TENANT, OLD, OWNER],
  )
  const downloaded = await exportDataset(db(), ctx.session, { scope: 'PRODUCTS_CATALOG', format: 'CSV', piiRedacted: true })
  const [header, first] = downloaded.content.split('\n')
  expect(header).toBe('sku,nameZh,slug,status,createdAt,nameEn')
  expect(first).toContain('"Old panel, round"')

  const form = new FormData()
  for (const [k, v] of Object.entries({ action: 'create_api_key', keyLabel: 'ERP', returnTo: '/settings/data-api' })) form.set(k, v)
  form.append('scopes', 'products:read')
  const issued = await postGrowth(new Request(`${ORIGIN}/api/r3r4/growth`, { method: 'POST', headers: { accept: 'text/html', origin: ORIGIN }, body: form }))
  const cookie = (issued.headers.get('set-cookie') ?? '').split(';')[0] ?? ''
  // The DOM emulation drops a Cookie header, so it is supplied where the route reads it.
  const receiptRequest = new Request(issued.headers.get('location') ?? '')
  const read = receiptRequest.headers.get.bind(receiptRequest.headers)
  Object.defineProperty(receiptRequest.headers, 'get', { value: (name: string) => (name.toLowerCase() === 'cookie' ? cookie : read(name)) })
  const receipt = await getGrowth(receiptRequest)
  const apiKey = /tp_live_[0-9a-f]{36}/.exec(await receipt.text())?.[0] ?? ''
  const res = await getOpenApi(new Request(`${ORIGIN}/api/open/v1/products`, { headers: { 'X-API-Key': apiKey } }), {
    params: Promise.resolve({ resource: 'products' }),
  })
  expect(((await res.json()) as { items: unknown[] }).items).toEqual([expect.objectContaining({ name_zh: 'Old panel', name_en: 'Old panel, round' })])
})

it('the single new-SKU form keeps its evidence reference on the facts it saves', async () => {
  await render(h(NewSkuWorkbench, { locale: 'en', initialContext: { workspaceRef: 'W', accountRef: 'A' } as never }))
  await type('[name="nameZh"]', 'Single one')
  await type('[name="slug"]', 'single-one')
  await type('[name="sku"]', 'ONE-1')
  await type('[name="moq"]', '50')
  await type('[name="sourceEvidenceRef"]', 'TR-9')
  await press('[data-action="save-draft-sku"]')
  const facts = await platform<{ q: string | null; status: string }>(
    "SELECT f.source_quote AS q, f.status FROM fact f JOIN product p ON p.id = f.subject_id WHERE f.tenant_id = $1 AND p.sku = 'ONE-1' AND f.attribute_key = 'moq'",
    [TENANT],
  )
  expect(facts).toEqual([{ q: 'TR-9', status: 'DRAFT' }])
})

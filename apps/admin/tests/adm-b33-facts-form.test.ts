// @vitest-environment happy-dom
// Batch 33: a fact's attribute is picked by name; a name of the merchant's own becomes a defined field.
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AssetsDesktopLive } from '@/app/assets/assets-desktop-live'
import { CATALOG_COPY } from '@/components/desktop/catalog-data'
import { FactsDesktopWorkbench } from '@/components/desktop/catalog-facts'
import { ProductsCatalogWorkbench } from '@/components/desktop/catalog-products'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh() {}, push() {} }),
  usePathname: () => '/facts',
  useSearchParams: () => new URLSearchParams(),
}))

const network = vi.fn<typeof fetch>()
let host: HTMLDivElement
let root: Root

beforeEach(() => {
  network.mockReset().mockImplementation(async () => Response.json({ error: 'x' }, { status: 500 }))
  vi.stubGlobal('fetch', network)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

const names = { cert_ce: 'CE', country_of_origin: 'Country of origin', wattage: 'Power', cert_iso_9001: 'ISO 9001' }
const flush = () => act(async () => new Promise((done) => setTimeout(done, 30)))
async function add(attribute: string) {
  const el = document.querySelector<HTMLElement>('[data-fact-live-action="open-create"]')
  await act(async () => el?.click())
  await flush()
  for (const [field, value] of [
    ['attributeKey', attribute],
    ['textValue', 'Certificate 123'],
  ]) {
    const input = document.querySelector<HTMLInputElement>(`[data-fact-field="${field}"]`)
    if (!input) throw new Error(`no ${field}`)
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  await act(async () => document.querySelector<HTMLButtonElement>('[data-fact-live-action="submit-draft"]')?.click())
  await flush()
}
const posted = () => network.mock.calls.map(([url, init]) => ({ url: String(url), body: JSON.parse(String(init?.body ?? 'null')) }))
const render = () => act(async () => root.render(h(FactsDesktopWorkbench, { locale: 'en', incotermsTitle: 'x', liveEnabled: true, specNames: names })))

it('lists certificates and origin first and sends the key of the chosen name', async () => {
  await render()
  await add('CE')
  const input = document.querySelector<HTMLInputElement>('[data-fact-field="attributeKey"]')
  const list = document.getElementById(input?.getAttribute('list') ?? '')
  expect([...(list?.querySelectorAll('option') ?? [])].map((o) => o.value)).toEqual(['CE', 'ISO 9001', 'Country of origin', 'Power'])
  expect(posted().map((c) => c.url)).toEqual(['/api/merchant/facts'])
  expect(posted()[0]?.body.attributeKey).toBe('cert_ce')
})

it('defines a field of the merchant own with the typed name before adding the fact', async () => {
  network.mockImplementation(async (url) => (String(url).includes('custom') ? Response.json({ id: 'a' }, { status: 201 }) : Response.json({}, { status: 500 })))
  await render()
  await add('Salt spray certificate')
  expect(posted()[0]).toMatchObject({
    url: '/api/catalog/custom-attributes',
    body: { key: 'x_salt_spray_certificate', names: { en: 'Salt spray certificate' } },
  })
  expect(posted()[1]?.body.attributeKey).toBe('x_salt_spray_certificate')
})

it('says after a photo upload that the photo still needs approval, with the way there', async () => {
  network.mockImplementation(async (input, init) => {
    if (String(input).includes('storage-usage')) return Response.json({ assetBytes: '0', renditionBytes: '0', totalBytes: '0' })
    if (init?.method === 'POST') return Response.json({ uploadUrl: '/api/merchant/assets/uploads?x=1', uploadHeaders: {} }, { status: 201 })
    return Response.json({ duplicate: false }, { status: 201 })
  })
  await act(async () => root.render(h(AssetsDesktopLive, { locale: 'en', usageTitle: 'x', liveStorage: true, stored: [] })))
  await flush()
  const picker = host.querySelector<HTMLInputElement>('input[type="file"]')
  const files = [new File(['x'], 'lamp.png', { type: 'image/png' })]
  Object.defineProperty(picker, 'files', { configurable: true, value: Object.assign(files, { item: (i: number) => files[i] ?? null }) })
  await act(async () => {
    picker?.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await flush()
  const note = host.querySelector('[data-approval-next]')
  expect(note?.textContent).toContain('only after you approve it')
  expect(note?.querySelector('a')?.getAttribute('href')).toBe('/assets/direct-upload')
})

async function saveNewProduct(nameZh: string) {
  await act(async () => root.render(h(ProductsCatalogWorkbench, { locale: 'en', liveEnabled: true } as never)))
  const open = [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === CATALOG_COPY.en.products.createProduct)
  await act(async () => open?.click())
  await flush()
  const input = document.querySelector<HTMLInputElement>('[data-product-field="nameZh"]')
  if (!input) throw new Error('no name field')
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, nameZh)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => document.querySelector<HTMLButtonElement>('[data-product-live-action="save"]')?.click())
  await flush()
}

it('makes an empty URL slug from the name', async () => {
  await saveNewProduct('Panel Light 40W')
  expect(posted().find((c) => c.url === '/api/merchant/products')?.body.slug).toBe('panel-light-40w')
})

it('marks the slug field when nothing can be made from the name', async () => {
  await saveNewProduct('面板灯')
  expect(document.querySelector('[data-product-field="slug"]')?.getAttribute('aria-invalid')).toBe('true')
  expect(document.body.textContent).toContain('Enter a URL slug')
  expect(posted().filter((c) => c.url === '/api/merchant/products')).toEqual([])
})

// @vitest-environment happy-dom
// The canvas shows what publishing fills into a section: the live products in the list at /products and the confirmed
// company figures on the company page. They are drawn only: the page the merchant saves stays as it was.
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { type Data, Puck } from '@puckeditor/core'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { buildPuckConfig } from '@/editor/puck-config'
import { type CanvasSite, CanvasSiteProvider } from '@/editor/storefront-block'

vi.mock('@/app/login/actions', () => ({ signOut: vi.fn() }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const records = {
  settings: { contact: {}, header: {} },
  pages: [
    { id: 'p1', route: '/products', type: 'CUSTOM' },
    { id: 'p2', route: '/factory', type: 'FACTORY' },
  ],
  products: [],
  productSpecRows: {},
  certificateNames: [],
  companyFigures: [{ label: 'Founded Year', value: '2009' }],
  shopListing: {
    totalCount: 5,
    items: [
      { name: 'Panel One', _id: 'panel-one' },
      { name: 'Flood Two', _id: 'flood-two' },
    ],
  },
  inquiryHref: null,
}
const list = (id: string, more: object = {}) => ({
  type: 'Catalog',
  props: { id, _v: 1, title: id, examples: true, items: [], filterGroups: [], reviews: [], suggestions: [], ...more },
})
const numbers = (id: string, more: object = {}) => ({ type: 'FactoryStats', props: { id, _v: 1, title: id, items: [], examples: true, ...more } })

let host: HTMLElement
let root: Root
beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

async function open(route: string, content: object[], more: object = {}) {
  const saved = vi.fn()
  const config = buildPuckConfig(FULL_BLOCK_REGISTRY, { locale: 'en', contentLocale: 'en', sampleContent: true })
  const site = { attachmentCopy: {}, basketAddLabel: '', records: { ...records, ...more } } as unknown as CanvasSite
  const data = { root: { props: { title: 'Page' } }, content } as unknown as Data
  await act(async () =>
    root.render(
      h(
        CanvasSiteProvider,
        { locale: 'en', route, load: async () => site } as never,
        h(Puck, { config, data, onChange: saved, iframe: { enabled: false } } as never, h(Puck.Preview)),
      ),
    ),
  )
  for (let i = 0; i < 6; i++) await act(async () => void (await new Promise((done) => setTimeout(done, 50))))
  return { saved, text: (id: string) => host.querySelector(`[data-puck-component="${id}"]`)?.textContent ?? '' }
}

it('shows the live products in the first list on show at /products, and examples in the others', async () => {
  const { text, saved } = await open('/products', [list('put-away', { hidden: true }), list('first'), list('second')])
  expect(text('first')).toContain('5 products')
  expect(text('first')).toMatch(/Panel One.*Flood Two/s)
  expect(text('first')).not.toContain('Your product')
  for (const id of ['put-away', 'second']) {
    expect(text(id)).not.toContain('Panel One')
    expect(text(id)).toContain('Your product')
  }
  expect(JSON.stringify(saved.mock.calls)).not.toContain('Panel One')
})

it('keeps the examples while nothing is on sale, on other pages, and what the merchant filled in', async () => {
  expect((await open('/products', [list('first')], { shopListing: undefined })).text('first')).toContain('Your product')
  await act(async () => root.unmount())
  root = createRoot(host)
  expect((await open('/factory', [list('first')])).text('first')).toContain('Your product')
  await act(async () => root.unmount())
  root = createRoot(host)
  const own = (await open('/products', [list('first', { items: [{ name: 'My own card' }] })])).text('first')
  expect(own).toContain('My own card')
  expect(own).not.toContain('Panel One')
})

it('shows the confirmed company figures on the company page only, in place of examples', async () => {
  const { text, saved } = await open('/factory', [
    numbers('numbers'),
    numbers('own', { items: [{ label: 'Lines', value: { $fact: '11111111-1111-4111-8111-111111111111' } }] }),
  ])
  expect(text('numbers')).toMatch(/Founded Year.*2009/s)
  expect(text('numbers')).not.toContain('Your number')
  expect(text('own')).not.toContain('2009')
  expect(JSON.stringify(saved.mock.calls)).not.toContain('2009')
  await act(async () => root.unmount())
  root = createRoot(host)
  expect((await open('/products', [numbers('numbers')])).text('numbers')).toContain('Your number')
  await act(async () => root.unmount())
  root = createRoot(host)
  expect((await open('/factory', [numbers('numbers')], { companyFigures: [] })).text('numbers')).toContain('Your number')
})

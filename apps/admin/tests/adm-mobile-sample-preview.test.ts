// @vitest-environment happy-dom
// #807 M09 · 只渲染本地计算表单与合成数值。无订单、支付、发送或外部请求。
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import en from '@/app/mobile/quotes/messages/en.json'
import zhCN from '@/app/mobile/quotes/messages/zh-CN.json'
import { MobileQuotesView } from '@/app/mobile/quotes/mobile-quotes-view'

const network = vi.fn<typeof fetch>()
let host: HTMLDivElement
let root: Root
beforeEach(() => {
  const view = window as unknown as { happyDOM: { setViewport(size: { width: number; height: number }): void } }
  view.happyDOM.setViewport({ width: 390, height: 844 })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', network.mockReset().mockRejectedValue(new Error('Unexpected request')))
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  expect(network).not.toHaveBeenCalled()
})

function get<T extends HTMLElement>(selector: string) {
  const el = host.querySelector<T>(selector)
  if (!el) throw Error('Missing ' + selector)
  return el
}

type Field = 'sample-item' | 'sample-fee' | 'courier-fee'
const input = (field: Field) => get<HTMLInputElement>('[data-quotes-field=' + field + ']')
const form = () => get<HTMLFormElement>('[data-quotes-form=sample]')
const summary = () => form().querySelector('[data-quotes-status=sample-draft]')
const total = () => get('[data-quotes-total]').textContent
async function type(field: Field, value: string) {
  const node = input(field)
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  if (!setter) throw Error('Missing native input setter')
  await act(async () => {
    setter.call(node, value)
    node.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(node.value).toBe(value)
}

async function choose(code: 'USD' | 'MYR' | 'EUR') {
  const item = Array.from(form().querySelectorAll<HTMLButtonElement>('button')).find((b) => b.textContent === code)
  if (!item) throw Error('Missing currency ' + code)
  await act(async () => item.click())
  expect(item.getAttribute('data-state')).toBe('on')
}

async function preview() {
  const event = new Event('submit', { bubbles: true, cancelable: true })
  await act(async () => {
    form().dispatchEvent(event)
  })
  expect(event.defaultPrevented).toBe(true)
}

for (const locale of ['zh-CN', 'en'] as const) {
  const copy = locale === 'en' ? en : zhCN
  async function mount() {
    await act(async () => root.render(h(MobileQuotesView, { locale })))
    expect(summary()).toBeNull()
    expect(get<HTMLButtonElement>('[data-quotes-action=approve]').disabled).toBe(true)
    expect(form().querySelector('button[type=submit]')?.textContent).toBe(copy.generateAction)
  }
  function expectPreview(item: string, amount: string) {
    expect(summary()?.getAttribute('role')).toBe('status')
    expect(summary()?.textContent).toContain(copy.draftStatus)
    expect(summary()?.textContent).toContain(item)
    expect(summary()?.textContent).toContain(amount)
    expect(form().querySelector('a')).toBeNull()
  }
  async function seed() {
    await mount()
    await type('sample-item', '  Fixture A  ')
    await type('sample-fee', '1.25')
    await type('courier-fee', '0.50')
    expect(total()).toContain('USD 1.75')
    expect(summary()).toBeNull()
    await preview()
    expectPreview('Fixture A', 'USD 1.75')
  }

  it.each([
    ['sample-item', 'Fixture B', 'Fixture B', 'USD 1.75'],
    ['sample-fee', '2.25', 'Fixture A', 'USD 2.75'],
    ['courier-fee', '0.75', 'Fixture A', 'USD 2.00'],
  ] as const)(locale + ' · changing %s retires the preview, not the live calculation', async (field, value, description, amount) => {
    await seed()
    await type(field, value)
    expect(total()).toContain(amount)
    expect(summary()).toBeNull()
    expect(form().textContent).not.toContain(copy.draftStatus)
    await preview()
    expectPreview(description, amount)
  })

  it(locale + ' · another currency retires rather than relabels the local draft', async () => {
    await seed()
    await choose('EUR')
    expect(total()).toContain('EUR 1.75')
    expect(summary()).toBeNull()
    await preview()
    expectPreview('Fixture A', 'EUR 1.75')
    await choose('MYR')
    expect(total()).toContain('MYR 1.75')
    expect(summary()).toBeNull()
  })

  it(locale + ' · reverting fields and currency never reissues a preview', async () => {
    await seed()
    await type('sample-item', 'Temporary')
    await type('sample-item', '  Fixture A  ')
    expect(summary()).toBeNull()
    await preview()
    await choose('MYR')
    await choose('USD')
    expect(summary()).toBeNull()
    await preview()
    expectPreview('Fixture A', 'USD 1.75')
  })

  it(locale + ' · invalid edits withdraw immediately, validation stays explicit', async () => {
    await seed()
    await type('sample-item', '  ')
    await type('sample-fee', '-1')
    expect(total()).toContain('—')
    expect(form().querySelector('[role=alert]')).toBeNull()
    expect(summary()).toBeNull()
    await preview()
    expect(form().textContent).toContain(copy.itemError)
    expect(form().textContent).toContain(copy.feeError)
    expect(summary()).toBeNull()
    await type('sample-item', 'Fixture C')
    await type('sample-fee', '0')
    expect(summary()).toBeNull()
    await preview()
    expectPreview('Fixture C', 'USD 0.50')
  })

  it(locale + ' · selecting the same currency or only focusing a field leaves the preview intact', async () => {
    await seed()
    await choose('USD')
    input('sample-fee').focus()
    expectPreview('Fixture A', 'USD 1.75')
  })
  it(locale + ' · zero fees remain valid, empty description and negative courier fee do not', async () => {
    await mount()
    await preview()
    expect(form().textContent).toContain(copy.itemError)
    expect(summary()).toBeNull()
    await type('sample-item', 'Fixture Z')
    await type('courier-fee', '-1')
    await preview()
    expect(form().textContent).toContain(copy.feeError)
    expect(summary()).toBeNull()
    await type('courier-fee', '0')
    expect(form().querySelector('[role=alert]')).toBeNull()
    expect(summary()).toBeNull()
    await preview()
    expectPreview('Fixture Z', 'USD 0.00')
  })
}

// @vitest-environment happy-dom
// D24：真实目录、详情与 Radix Sheet。仅操作本地控件，不打开文件选择器、调用保存或连接服务。
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CATALOG_COPY } from '@/components/desktop/catalog-data'
import { ProductsCatalogWorkbench } from '@/components/desktop/catalog-products'

type Locale = 'zh-CN' | 'en'
let host: HTMLDivElement
let root: Root
const network = vi.fn<typeof fetch>()
beforeEach(() => {
  const view = window as unknown as { happyDOM: { setViewport(size: { width: number; height: number }): void } }
  view.happyDOM.setViewport({ width: 1440, height: 900 })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', network.mockReset().mockRejectedValue(new Error('Unexpected network request')))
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

const dialog = '[data-slot="sheet-content"][role="dialog"]'
function sheet() {
  const element = document.querySelector<HTMLElement>(dialog)
  if (!element) throw Error('Expected an open product sheet')
  return element
}
function button(scope: Element, label: string | RegExp) {
  const buttons = Array.from(scope.querySelectorAll('button')).filter((el) => {
    const text = el.textContent?.trim() ?? ''
    return typeof label === 'string' ? text === label : label.test(text)
  })
  const [one] = buttons
  if (!one || buttons.length !== 1) throw Error('Expected one button: ' + label)
  return one
}
async function open(locale: Locale, source: 'header' | 'table') {
  const copy = CATALOG_COPY[locale].products
  await act(async () => root.render(h(ProductsCatalogWorkbench, { locale })))
  expect(document.querySelector(dialog)).toBeNull()
  const entry = host.querySelector(source)
  if (!entry) throw Error('Missing catalog entry: ' + source)
  const trigger = button(entry, copy.createProduct)
  expect(trigger.disabled).toBe(false)
  await act(async () => trigger.click())
  const panel = sheet()
  expect(panel.querySelector('[data-slot=sheet-title]')?.textContent).toBe(copy.detail.title)
  expect(panel.querySelector('a[href="/products"]')).toBeTruthy()
  const save = button(panel, locale === 'en' ? /save (?:a )?draft|draft sav(?:ing|e)/i : /保存草稿|草稿保存/)
  return { panel, save }
}
// happy-dom 的非受信按键不保证派发原生默认点击；仅在按钮真正可聚焦且按键未被拦截时补浏览器的默认动作。
async function press(save: HTMLButtonElement, key: 'Enter' | ' ') {
  await act(async () => {
    save.focus()
    if (document.activeElement !== save) return
    const event = (name: string) => new KeyboardEvent(name, { key, bubbles: true, cancelable: true })
    const down = save.dispatchEvent(event('keydown'))
    if (down && key === 'Enter') save.click()
    const up = save.dispatchEvent(event('keyup'))
    if (down && up && key === ' ') save.click()
  })
}

for (const locale of ['zh-CN', 'en'] as const) {
  const en = locale === 'en'
  const { products, common } = CATALOG_COPY[locale]
  it(locale + ' · 未接持久化时保存草稿和分享、同步都原生禁用', async () => {
    const { panel, save } = await open(locale, 'header')
    expect(button(panel, products.detail.shareSpec).disabled).toBe(true)
    expect(button(panel, products.detail.syncSite).disabled).toBe(true)
    expect(save.type).toBe('button')
    expect(save.disabled).toBe(true)
  })
  it(locale + ' · 打开详情即能看到本语言的未接入说明，不将此处操作描述成已保存', async () => {
    const { panel } = await open(locale, 'table')
    const copy = panel.cloneNode(true) as HTMLElement
    for (const hidden of copy.querySelectorAll('[hidden],[aria-hidden=true],.sr-only,.hidden')) hidden.remove()
    const walker = document.createTreeWalker(copy, NodeFilter.SHOW_TEXT)
    const parts: string[] = []
    for (let textNode = walker.nextNode(); textNode; textNode = walker.nextNode()) parts.push(textNode.textContent ?? '')
    const text = parts.join(' ')
    const unavailable = en
      ? /(?:not|isn['’]t) (?:yet )?(?:available|connected|supported|enabled|saved)|unavailable|disabled|cannot (?:be )?save|can['’]t (?:be )?save|will not (?:be )?save|won['’]t (?:be )?save|does not save|doesn['’]t save|no draft (?:is |will be |was )?saved|nothing (?:is |will be |was )?saved/i
      : /未接入|未连接|未开放|未启用|尚不支持|不支持|不可用|无法保存|不会保存|不能保存|未保存|不保存/
    expect(text).toMatch(en ? /\bdrafts?\b/i : /草稿/)
    expect(text).not.toMatch(/已保存草稿|草稿已保存|保存成功|saved successfully|draft has been saved/i)
    expect(text).toMatch(unavailable)
  })
  it.each(['click', 'Enter', 'Space'] as const)(locale + ' · %s 不能以关闭详情冒充保存或重置分区', async (method) => {
    const { panel, save } = await open(locale, method === 'Enter' ? 'table' : 'header')
    const tabs = panel.querySelectorAll<HTMLButtonElement>('[data-slot="segmented-control-item"]')
    expect(tabs).toHaveLength(7)
    const tab = tabs[2]
    if (!tab) throw Error('Missing pricing section')
    await act(async () => tab.click())
    expect(tab.getAttribute('data-state')).toBe('on')
    if (method === 'click') await act(async () => save.click())
    else await press(save, method === 'Enter' ? 'Enter' : ' ')
    expect(document.querySelector(dialog) === panel).toBe(true)
    expect(tab.getAttribute('data-state')).toBe('on')
    expect(panel.querySelector('[role=alert],[role=status]')?.textContent ?? '').not.toMatch(/已保存|保存成功|draft saved|saved successfully/i)
  })
  it.each(['X', 'Escape'] as const)(locale + ' · %s 仍可关闭，独立的批量导入入口仍按原状态打开', async (method) => {
    const { panel } = await open(locale, method === 'X' ? 'table' : 'header')
    const close = button(panel, common.close)
    expect(close.disabled).toBe(false)
    if (method === 'X') await act(async () => close.click())
    else
      await act(async () => {
        close.focus()
        close.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      })
    expect(document.querySelector(dialog)).toBeNull()
    await act(async () => button(host, products.batchImport).click())
    const importer = sheet()
    expect(importer.querySelector('[data-slot=sheet-title]')?.textContent).toBe(products.importSheet.title)
    expect(importer.querySelector('[data-slot=upload-dropzone]')?.getAttribute('data-state')).toBe('default')
    expect(importer.textContent).toContain(products.importSheet.dropHint)
    expect(importer.querySelector('input[type=file]')).toBeTruthy()
  })
}

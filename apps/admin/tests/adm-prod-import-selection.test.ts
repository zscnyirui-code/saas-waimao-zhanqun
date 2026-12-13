// @vitest-environment happy-dom
// D09：真实产品目录、Radix Sheet 与 UploadDropzone。计数夹具没有任何文件实体、
// 名称、路径或内容；这里没有导入服务，不接触真实文件选择器或网络。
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
function button(scope: Element, label: string) {
  const el = Array.from(scope.querySelectorAll('button')).find((b) => b.textContent?.trim() === label)
  if (!el || el.disabled) throw Error('Missing button ' + label)
  return el
}
const selector = '[data-slot="sheet-content"][role="dialog"]'
async function open(locale: Locale) {
  const copy = CATALOG_COPY[locale]
  const trigger = button(host, copy.products.batchImport)
  await act(async () => trigger.click())
  const sheet = document.querySelector<HTMLElement>(selector)
  const zone = sheet?.querySelector<HTMLLabelElement>('label[data-slot="upload-dropzone"]')
  const input = zone?.querySelector<HTMLInputElement>('input[type=file]')
  if (!sheet || !zone || !input) throw Error('Missing product import drawer')
  expect(sheet.textContent).toContain(copy.products.importSheet.title)
  expect(zone.control).toBe(input)
  expect(input.multiple).toBe(true)
  expect(input.disabled).toBe(false)
  expect(
    input.accept
      .split(',')
      .map((x) => x.trim())
      .sort(),
  ).toEqual(['.csv', '.xlsx'])
  return { sheet, zone, input }
}
type Drawer = Awaited<ReturnType<typeof open>>
function noSelection(drawer: Drawer, locale: Locale) {
  expect(drawer.zone.getAttribute('data-state')).toBe('default')
  expect(drawer.zone.textContent).toContain(CATALOG_COPY[locale].products.importSheet.dropHint)
  expect(drawer.zone.querySelector('[role=status],[role=progressbar]')).toBeNull()
  expect(drawer.input.files?.length ?? 0).toBe(0)
}
async function start(locale: Locale) {
  await act(async () => root.render(h(ProductsCatalogWorkbench, { locale })))
  expect(document.querySelector(selector)).toBeNull()
  const drawer = await open(locale)
  noSelection(drawer, locale)
  return drawer
}
async function choose({ input }: Drawer, length: number) {
  Object.defineProperty(input, 'files', { value: Object.freeze({ length }), configurable: true })
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
}
async function drop({ zone }: Drawer, length: number) {
  const event = new Event('drop', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'dataTransfer', { value: { files: Object.freeze({ length }) } })
  await act(async () => {
    zone.dispatchEvent(event)
  })
  expect(event.defaultPrevented).toBe(true)
}
function feedback({ zone }: Drawer, count: number) {
  const message = zone.querySelector('[role=status]')?.textContent ?? ''
  expect(message.match(/\d+/g)).toEqual([String(count)])
  expect(zone.querySelector('[role=progressbar]')).toBeNull()
  return message
}
for (const locale of ['zh-CN', 'en'] as const) {
  it(locale + ' 选择后只说明本地选择数量，不声称已经提交、排队或将自动处理', async () => {
    const drawer = await start(locale)
    await choose(drawer, 3)
    const text = feedback(drawer, 3)
    expect(text).toMatch(locale === 'en' ? /\b(selected|chosen)\b/i : /已选|选择了|选取了/)
    expect(text).not.toMatch(
      /已入队|排队中|待检文件|将.{0,20}解析|已(?:上传|导入|处理|提交)|(?:上传|导入|处理)成功|\b(?:queued|staged|processing|inspection|successfully)\b/i,
    )
  })
  it(locale + ' 同一抽屉内取消不清上次选择，拖放替换而非累计，空拖放不改计数', async () => {
    const drawer = await start(locale)
    await choose(drawer, 2)
    const before = feedback(drawer, 2)
    await act(async () => {
      drawer.input.dispatchEvent(new Event('cancel', { bubbles: true }))
    })
    expect(feedback(drawer, 2)).toBe(before)
    await choose(drawer, 0)
    expect(feedback(drawer, 2)).toBe(before)
    await drop(drawer, 4)
    const after = feedback(drawer, 4)
    await drop(drawer, 0)
    expect(feedback(drawer, 4)).toBe(after)
    await choose(drawer, 1)
    feedback(drawer, 1)
  })
  for (const source of ['picker', 'drop'] as const) {
    it.each(['Escape', 'close'] as const)(locale + ' ' + source + ' 后以 %s 关闭并重开，不复用上次选择或反馈', async (method) => {
      const drawer = await start(locale)
      await (source === 'picker' ? choose : drop)(drawer, 5)
      const old = feedback(drawer, 5)
      if (method === 'Escape') {
        drawer.input.focus()
        await act(async () => {
          drawer.input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
        })
      } else {
        await act(async () => button(drawer.sheet, CATALOG_COPY[locale].common.close).click())
      }
      expect(document.querySelector(selector)).toBeNull()
      const reopened = await open(locale)
      expect(reopened.zone.textContent).not.toContain(old)
      noSelection(reopened, locale)
      await choose(reopened, 2)
      feedback(reopened, 2)
    })
  }
}

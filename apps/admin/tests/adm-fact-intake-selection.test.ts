// @vitest-environment happy-dom
// D10：真实资料与事实工作台、Radix Sheet 与 UploadDropzone。计数夹具没有任何文件实体、
// 名称、路径或内容；只接收合成长度，不接触真实文件选择器或网络。
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CATALOG_COPY } from '@/components/desktop/catalog-data'
import { FactsDesktopWorkbench } from '@/components/desktop/catalog-facts'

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

type Entry = 'header' | 'intake'
async function open(locale: Locale, entry: Entry) {
  const f = CATALOG_COPY[locale].facts
  const trigger =
    entry === 'header' ? button(host, f.uploadAction) : Array.from(host.querySelectorAll('section button')).find((el) => el.textContent?.includes(f.dropTitle))
  if (!(trigger instanceof HTMLButtonElement)) throw Error('Missing intake opener')
  expect(trigger.disabled).toBe(false)
  expect(trigger.type).toBe('button')
  expect(trigger.tabIndex).toBe(0)
  trigger.focus()
  await act(async () => trigger.click())
  const sheet = document.querySelector<HTMLElement>(selector)
  const zone = sheet?.querySelector<HTMLLabelElement>('label[data-slot=upload-dropzone]')
  const input = zone?.querySelector<HTMLInputElement>('input[type=file]')
  if (!sheet || !zone || !input) throw Error('Missing facts intake controls')
  expect(sheet.textContent).toContain(f.uploadSheet.title)
  expect(zone.control).toBe(input)
  expect(input.multiple).toBe(true)
  expect(input.disabled).toBe(false)
  expect(input.tabIndex).toBe(0)
  expect(input.getAttribute('aria-label')).toBeTruthy()
  expect(
    input.accept
      .split(',')
      .map((x) => x.trim())
      .sort(),
  ).toEqual(['.docx', '.jpeg', '.jpg', '.pdf', '.png', '.xlsx'])
  return { sheet, zone, input }
}
type Drawer = Awaited<ReturnType<typeof open>>
function noSelection({ zone, input }: Drawer, locale: Locale) {
  expect(zone.getAttribute('data-state')).toBe('default')
  expect(zone.textContent).toContain(CATALOG_COPY[locale].facts.uploadSheet.dropHint)
  expect(zone.querySelector('[role=status],[role=progressbar]')).toBeNull()
  expect(input.files?.length ?? 0).toBe(0)
}
async function start(locale: Locale, entry: Entry = 'header') {
  await act(async () => root.render(h(FactsDesktopWorkbench, { locale, incotermsTitle: locale === 'en' ? 'Trade terms' : '常用贸易术语' })))
  expect(document.querySelector(selector)).toBeNull()
  expect(host.querySelector('form,input,select,textarea')).toBeNull()
  const drawer = await open(locale, entry)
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
  const en = locale === 'en'
  it(locale + ' · 进件抽屉说明仅统计本地选择，不承诺上传、解析、排队或自动登记出处', async () => {
    const { sheet } = await start(locale)
    const text = sheet.textContent ?? ''
    expect.soft(text).toMatch(en ? /\blocal(?:ly)?\b|on (?:this|your) device/i : /本地|本机|当前设备/)
    expect
      .soft(text)
      .toMatch(
        en
          ? /does not upload|doesn.t upload|not uploaded|not be uploaded|are never uploaded|no (?:files? (?:are |will be )?)?upload|won.t upload|will not (?:be )?upload|nothing is uploaded|without uploading|never upload/i
          : /不(?:会)?上传|未上传|不会.{1,6}上传|不(?:会)?将.{0,12}上传|不会被上传/,
      )
    expect(text).not.toMatch(
      /系统仅提取|自动记录页码或原件出处，绝不|将按出处逐条解析|submit catalogs|to extract candidate facts|records page provenance automatically/i,
    )
  })
  it(locale + ' · 提示给出当次选择数量，不声称已交付进件或等待解析', async () => {
    const drawer = await start(locale, 'intake')
    const before = host.textContent
    await choose(drawer, 3)
    const text = feedback(drawer, 3)
    expect.soft(text).toMatch(en ? /\b(selected|chosen|picked)\b/i : /已选|选择了|选取了/)
    expect(text).not.toMatch(
      /已加入待提交|已入队|排队中|确认后将|已(?:上传|提交|解析)|files staged|queued for|once submitted|processing started|uploaded successfully/i,
    )
    expect(host.textContent).toBe(before)
  })
  it(locale + ' · 首次取消、空选择和空拖放都没有创建记录或提示', async () => {
    const drawer = await start(locale, 'intake')
    await act(async () => {
      drawer.input.dispatchEvent(new Event('cancel', { bubbles: true }))
    })
    await choose(drawer, 0)
    await drop(drawer, 0)
    noSelection(drawer, locale)
  })
  it(locale + ' · 当前抽屉内取消保留有效计数，重选、拖放按本次替换而非累计', async () => {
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
  for (const entry of ['header', 'intake'] as const) {
    it.each(['Escape', 'X'] as const)(locale + ' · ' + entry + ' 选择后以 %s 真正关闭，再从另一入口打开即清空并可重选', async (method) => {
      const drawer = await start(locale, entry)
      await (entry === 'header' ? choose : drop)(drawer, 5)
      const previous = feedback(drawer, 5)
      if (method === 'Escape') {
        drawer.input.focus()
        expect(document.activeElement === drawer.input).toBe(true)
        await act(async () => {
          drawer.input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
        })
      } else {
        await act(async () => button(drawer.sheet, CATALOG_COPY[locale].common.close).click())
      }
      expect(document.querySelector(selector)).toBeNull()
      expect(host.querySelector('input[type=file]')).toBeNull()
      const reopened = await open(locale, entry === 'header' ? 'intake' : 'header')
      expect.soft(reopened.zone.textContent).not.toContain(previous)
      noSelection(reopened, locale)
      await choose(reopened, 2)
      feedback(reopened, 2)
    })
  }
}

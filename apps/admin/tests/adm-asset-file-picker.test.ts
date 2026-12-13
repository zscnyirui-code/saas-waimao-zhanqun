// @vitest-environment happy-dom
// D11：真实工作台、原生 input 和共享 UploadDropzone。只模拟打开与计数事件，
// 不创建 File，不提供文件名、路径或字节，也不启动系统文件对话框或上传。
import { act, createElement as h, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AssetsDesktopWorkbench } from '@/components/desktop/catalog-assets'
import { CATALOG_COPY } from '@/components/desktop/catalog-data'

let host: HTMLDivElement
let root: Root
const opens = vi.fn<(input: HTMLInputElement) => void>()
const network = vi.fn<typeof fetch>()
function fileClick(event: MouseEvent) {
  if (event.target instanceof HTMLInputElement && event.target.type === 'file') {
    event.preventDefault()
    opens(event.target)
  }
}
beforeEach(() => {
  const viewport = window as unknown as { happyDOM: { setViewport(size: { width: number; height: number }): void } }
  viewport.happyDOM.setViewport({ width: 1440, height: 900 })
  opens.mockReset()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', network.mockReset().mockRejectedValue(new Error('Unexpected network request')))
  document.addEventListener('click', fileClick, true)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  document.removeEventListener('click', fileClick, true)
  host.remove()
  vi.unstubAllGlobals()
  expect(network).not.toHaveBeenCalled()
})

function picker() {
  const fields = host.querySelectorAll<HTMLInputElement>('input[type=file]')
  expect(fields).toHaveLength(1)
  const input = fields[0]
  if (!input) throw Error('Missing file picker')
  expect(input.disabled).toBe(false)
  expect(input.tabIndex).toBeGreaterThanOrEqual(0)
  expect(input.multiple).toBe(true)
  expect(
    input.accept
      .split(',')
      .map((value) => value.trim())
      .sort(),
  ).toEqual(['.pdf', 'image/*', 'video/*'])
  return input
}
async function mount(locale: 'en' | 'zh-CN') {
  const copy = CATALOG_COPY[locale].assets
  const children = h(AssetsDesktopWorkbench, { locale, usageTitle: locale === 'en' ? 'Storage usage' : '存储用量' })
  await act(async () => root.render(h(StrictMode, null, children)))
  const button = Array.from(host.querySelectorAll('header button')).find((b) => b.textContent?.trim() === copy.uploadAsset)
  if (!(button instanceof HTMLButtonElement)) throw Error('Missing desktop upload button')
  expect(button.type).toBe('button')
  expect(button.disabled).toBe(false)
  expect(button.tabIndex).toBeGreaterThanOrEqual(0)
  const input = picker()
  const label = input.closest('label')
  if (!label) throw Error('Missing dropzone')
  expect(label.control).toBe(input)
  expect(input.getAttribute('aria-label')).toBe(copy.dropTitle)
  expect(label.textContent).toContain(copy.dropHint)
  expect(opens).not.toHaveBeenCalled()
  // 允许浏览器显式 showPicker() 或原生 click，两者都必须落在既有的这个控件。
  Object.defineProperty(input, 'showPicker', { configurable: true, value: () => opens(input) })
  return { button, input, label, copy }
}
async function activate(button: HTMLButtonElement, key: 'mouse' | 'Enter' | ' ') {
  if (key === 'mouse') {
    await act(async () => button.click())
    return
  }
  button.focus()
  expect(document.activeElement).toBe(button)
  expect(opens).not.toHaveBeenCalled()
  // happy-dom 对非可信键事件不合成默认点击。只在按键未被拦截时模拟原生按钮激活。
  const send = (type: string) => button.dispatchEvent(new KeyboardEvent(type, { key, bubbles: true, cancelable: true }))
  await act(async () => {
    const down = send('keydown')
    if (down && key === 'Enter') button.click()
    const up = send('keyup')
    if (down && up && key === ' ') button.click()
  })
}
async function selectCount(input: HTMLInputElement, length: number) {
  Object.defineProperty(input, 'files', { value: Object.freeze({ length }), configurable: true })
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
}
async function cancel(input: HTMLInputElement) {
  await act(async () => {
    input.dispatchEvent(new Event('cancel', { bubbles: true }))
  })
}
async function drop(label: HTMLLabelElement, length: number) {
  const event = new Event('drop', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'dataTransfer', { value: { files: Object.freeze({ length }) } })
  await act(async () => {
    label.dispatchEvent(event)
  })
  expect(event.defaultPrevented).toBe(true)
}
for (const locale of ['zh-CN', 'en'] as const) {
  it.each(['mouse', 'Enter', ' '] as const)(locale + ' 顶栏 %j 只打开同一个文件选择器一次，取消后保持原提示', async (key) => {
    const { button, input, label } = await mount(locale)
    const original = label.textContent
    await activate(button, key)
    expect.soft(opens).toHaveBeenCalledTimes(1)
    if (opens.mock.calls.length) expect(opens.mock.calls[0]?.[0]).toBe(input)
    await cancel(input)
    expect(picker()).toBe(input)
    expect(label.getAttribute('data-state')).toBe('default')
    expect(label.textContent).toBe(original)
    expect(label.querySelector('[role=status],[role=progressbar]')).toBeNull()
  })
  it(locale + ' 已有选择再从顶栏打开并取消，不清掉计数或把选择说成已上传', async () => {
    const { button, input, label, copy } = await mount(locale)
    await selectCount(input, 3)
    const previous = copy.selectedHint + ' (3)'
    expect(label.querySelector('[role=status]')?.textContent).toBe(previous)
    expect(opens).not.toHaveBeenCalled()
    await activate(button, 'mouse')
    await cancel(input)
    await selectCount(input, 0)
    expect.soft(opens).toHaveBeenCalledTimes(1)
    expect(label.querySelector('[role=status]')?.textContent).toBe(previous)
    expect(label.querySelector('[role=progressbar]')).toBeNull()
    expect(picker()).toBe(input)
  })
  it(locale + ' 原投放区仍能直接激活、选取多项，后一次选择只替换计数', async () => {
    const { input, label, copy } = await mount(locale)
    await act(async () => label.click())
    expect(opens).toHaveBeenCalledTimes(1)
    expect(opens.mock.calls[0]?.[0]).toBe(input)
    await selectCount(input, 2)
    expect(label.querySelector('[role=status]')?.textContent).toBe(copy.selectedHint + ' (2)')
    await selectCount(input, 1)
    expect(label.querySelector('[role=status]')?.textContent).toBe(copy.selectedHint + ' (1)')
    expect(picker()).toBe(input)
    expect(opens).toHaveBeenCalledTimes(1)
  })
  it(locale + ' 拖放仍更新计数，空拖放保持反馈，不额外激活文件选择', async () => {
    const { input, label, copy } = await mount(locale)
    const event = new Event('dragover', { bubbles: true, cancelable: true })
    await act(async () => {
      label.dispatchEvent(event)
    })
    expect(event.defaultPrevented).toBe(true)
    await drop(label, 4)
    expect(label.querySelector('[role=status]')?.textContent).toBe(copy.selectedHint + ' (4)')
    await drop(label, 0)
    expect(label.querySelector('[role=status]')?.textContent).toBe(copy.selectedHint + ' (4)')
    expect(picker()).toBe(input)
    expect(opens).not.toHaveBeenCalled()
  })
}

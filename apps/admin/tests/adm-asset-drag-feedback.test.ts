// @vitest-environment happy-dom
// D11 + Upload 2287:316：挂载实际桌面工作台。合成事件只提供数量及类型标记；
// 不实例化 File，不访问名称、路径或内容，不触发浏览器文件对话框与网络。
import { act, createElement as h, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AssetsDesktopWorkbench } from '@/components/desktop/catalog-assets'
import { CATALOG_COPY } from '@/components/desktop/catalog-data'

let host: HTMLDivElement
let root: Root
const opens = vi.fn()
const network = vi.fn<typeof fetch>()
beforeEach(() => {
  opens.mockReset()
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
  expect(opens).not.toHaveBeenCalled()
  expect(localStorage.length).toBe(0)
  expect(sessionStorage.length).toBe(0)
})
async function drag(target: Element, kind: 'dragenter' | 'dragover' | 'dragleave' | 'drop', relatedTarget: Element | null = null, length = 0) {
  const event = new Event(kind, { bubbles: true, cancelable: true })
  Object.defineProperties(event, {
    relatedTarget: { value: relatedTarget },
    dataTransfer: { value: { types: ['Files'], files: Object.freeze({ length }) } },
  })
  await act(async () => {
    target.dispatchEvent(event)
  })
  if (kind === 'dragover' || kind === 'drop') expect(event.defaultPrevented).toBe(true)
}
async function select(input: HTMLInputElement, length: number) {
  Object.defineProperty(input, 'files', { configurable: true, value: Object.freeze({ length }) })
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
}
for (const locale of ['zh-CN', 'en'] as const) {
  const copy = CATALOG_COPY[locale].assets
  async function mount() {
    const child = h(AssetsDesktopWorkbench, { locale, usageTitle: locale === 'en' ? 'Storage usage' : '存储用量' })
    await act(async () => root.render(h(StrictMode, null, child)))
    const zone = host.querySelector<HTMLLabelElement>('label[data-slot=upload-dropzone]')
    const field = zone?.querySelector<HTMLInputElement>('input[type=file]')
    const button = Array.from(host.querySelectorAll<HTMLButtonElement>('header button')).find((b) => b.textContent === copy.uploadAsset)
    if (!zone || !field || !button) throw Error('Missing D11 selection controls')
    field.addEventListener('click', (event) => {
      event.preventDefault()
      opens()
    })
    Object.defineProperty(field, 'showPicker', { configurable: true, value: opens })
    button.focus()
    const inspect = (expected: 'default' | 'dragover' | 'done', count = 0) => {
      expect(zone.dataset.state).toBe(expected)
      expect(host.querySelectorAll('input[type=file]')).toHaveLength(1)
      expect(zone.control).toBe(field)
      expect(host.querySelector('input[type=file]')).toBe(field)
      expect(field.multiple).toBe(true)
      expect(field.disabled).toBe(false)
      expect(
        field.accept
          .split(',')
          .map((value) => value.trim())
          .sort(),
      ).toEqual(['.pdf', 'image/*', 'video/*'])
      expect(zone.querySelector('[role=progressbar],[role=alert]')).toBeNull()
      expect(document.activeElement).toBe(button)
      if (expected === 'done') expect(zone.querySelector('[role=status]')?.textContent).toBe(copy.selectedHint + ' (' + count + ')')
      if (expected === 'default') expect(zone.textContent).toContain(copy.dropHint)
    }
    inspect('default')
    return { zone, field, button, inspect }
  }
  for (const count of [0, 3]) {
    it(locale + '：已有 ' + count + ' 个选择时，拖过与重复经过显示拖拽态，离开恢复原样', async () => {
      const { zone, field, button, inspect } = await mount()
      if (count) await select(field, count)
      const state = count ? 'done' : 'default'
      inspect(state, count)
      const previous = zone.textContent
      await drag(zone, 'dragenter')
      await drag(zone, 'dragover')
      inspect('dragover')
      await drag(zone, 'dragover')
      inspect('dragover')
      await drag(zone, 'dragleave', button)
      inspect(state, count)
      expect(zone.textContent).toBe(previous)
    })
    it(locale + '：已有 ' + count + ' 个选择时，空投放恢复提示；真实数量变更仅替换计数', async () => {
      const { zone, field, inspect } = await mount()
      if (count) await select(field, count)
      await drag(zone, 'dragover')
      inspect('dragover')
      await drag(zone, 'drop')
      inspect(count ? 'done' : 'default', count)
      await drag(zone, 'dragover')
      inspect('dragover')
      await drag(zone, 'drop', null, 2)
      inspect('done', 2)
      await act(async () => {
        field.dispatchEvent(new Event('cancel', { bubbles: true }))
      })
      inspect('done', 2)
    })
  }
  it(locale + '：同一投放区子元素之间移动不误退出，真正离开才恢复已选状态', async () => {
    const { zone, field, inspect } = await mount()
    await select(field, 4)
    const [title, hint] = zone.querySelectorAll('span')
    if (!title || !hint) throw Error('Missing dropzone title or hint')
    await drag(title, 'dragenter')
    await drag(title, 'dragover')
    await drag(hint, 'dragenter', title)
    await drag(title, 'dragleave', hint)
    inspect('dragover')
    await drag(hint, 'dragover')
    await drag(hint, 'dragleave')
    inspect('done', 4)
  })
  it(locale + '：不经过拖拽悬停也仍可取消、重新选择或直接投放，仅替换本地计数', async () => {
    const { zone, field, inspect } = await mount()
    await select(field, 3)
    await act(async () => {
      field.dispatchEvent(new Event('cancel', { bubbles: true }))
    })
    inspect('done', 3)
    await select(field, 1)
    inspect('done', 1)
    await drag(zone, 'drop', null, 2)
    inspect('done', 2)
    await drag(zone, 'drop')
    inspect('done', 2)
  })
}

// @vitest-environment happy-dom
// D09 / D24: 页头与空表同名按钮打开同一详情抽屉，另有独立批量导入。只验证模态焦点，不选文件或保存。
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CATALOG_COPY } from '@/components/desktop/catalog-data'
import { ProductsCatalogWorkbench } from '@/components/desktop/catalog-products'

const network = vi.fn()
const dialog = '[role=dialog][data-slot=sheet-content]'
let host: HTMLDivElement
let root: Root
beforeEach(() => {
  const viewport = window as unknown as { happyDOM: { setViewport(size: { width: number; height: number }): void } }
  viewport.happyDOM.setViewport({ width: 1440, height: 900 })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', network.mockReset())
  vi.spyOn(XMLHttpRequest.prototype, 'send').mockImplementation(network)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  expect(network).not.toHaveBeenCalled()
})
type Entry = 'toolbar' | 'empty' | 'import'
type Exit = 'Escape' | 'X' | 'overlay'

// Radix 将遮罩侦听和 FocusScope 卸载归焦各延后一个任务。
async function deferred() {
  await act(async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
  })
}
for (const locale of ['zh-CN', 'en'] as const) {
  const { products: p, common } = CATALOG_COPY[locale]
  async function render(initialState: 'empty' | 'loading' = 'empty') {
    await act(async () => root.render(h(ProductsCatalogWorkbench, { locale, initialState })))
    expect(host.querySelector('input[type=file]')).toBeNull()
  }
  async function open(entry: Entry) {
    expect(document.querySelector(dialog)).toBeNull()
    const opener =
      entry === 'empty'
        ? Array.from(host.querySelectorAll<HTMLButtonElement>('tbody button')).find((b) => b.textContent === p.createProduct)
        : Array.from(host.querySelectorAll<HTMLButtonElement>('header button')).find(
            (b) => b.textContent === (entry === 'import' ? p.batchImport : p.createProduct),
          )
    if (!opener || opener.disabled) throw Error('Missing enabled opener ' + entry)
    opener.focus()
    expect(document.activeElement === opener).toBe(true)
    await act(async () => opener.click())
    const panels = document.querySelectorAll<HTMLElement>(dialog)
    expect(panels).toHaveLength(1)
    const panel = panels[0]
    if (!panel) throw Error('Missing panel')
    expect(panel.querySelector('[data-slot=sheet-title]')?.textContent).toBe(entry === 'import' ? p.importSheet.title : p.detail.title)
    expect(panel.contains(document.activeElement)).toBe(true)
    const close = async (method: Exit, nextFocus?: HTMLElement) => {
      if (method === 'Escape') {
        const active = document.activeElement
        if (!active || !panel.contains(active)) throw Error('Expected focus inside panel')
        act(() => {
          active.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
        })
      } else if (method === 'X') {
        const x = Array.from(panel.querySelectorAll('button')).find((b) => b.textContent?.trim() === common.close)
        if (!x) throw Error('Missing close button')
        act(() => x.focus())
        act(() => x.click())
      } else {
        await deferred()
        const overlay = document.querySelector<HTMLElement>('[data-slot=sheet-overlay]')
        if (!overlay) throw Error('Missing backdrop')
        act(() => {
          for (const type of ['pointerdown', 'pointerup'])
            overlay.dispatchEvent(new PointerEvent(type, { pointerType: 'mouse', button: 0, bubbles: true, cancelable: true }))
          overlay.click()
        })
      }
      expect(document.querySelector(dialog)).toBeNull()
      if (nextFocus) {
        nextFocus.focus()
        expect(document.activeElement === nextFocus).toBe(true)
      }
      await deferred()
    }
    return { opener, panel, close }
  }

  for (const entry of ['toolbar', 'empty', 'import'] as const) {
    it.each(['Escape', 'X', 'overlay'] as const)(locale + ' · ' + entry + ' · %s 关闭后回到本次实际入口', async (method) => {
      await render()
      const { opener, close } = await open(entry)
      await close(method)
      expect(document.activeElement === opener).toBe(true)
    })
  }
  it(locale + ' · 切换两个新建入口再打开导入，不能找同名的第一个或上次按钮', async () => {
    await render()
    for (const entry of ['empty', 'toolbar', 'import', 'empty'] as const) {
      const { opener, close } = await open(entry)
      await close('X')
      expect.soft(document.activeElement === opener).toBe(true)
    }
  })

  it(locale + ' · 空表消失时不转交给页头的同名按钮', async () => {
    await render()
    const { opener, close } = await open('empty')
    const focus = vi.spyOn(opener, 'focus')
    await render('loading')
    expect(opener.isConnected).toBe(false)
    expect(document.querySelector(dialog)).not.toBeNull()
    await close('Escape')
    expect(focus).not.toHaveBeenCalled()
    expect(host.contains(document.activeElement)).toBe(false)
  })

  for (const entry of ['empty', 'import'] as const) {
    it.each(['disabled', 'hidden', 'inert'] as const)(locale + ' · ' + entry + ' · 原按钮 %s 后不聚焦它或猜测其他入口', async (condition) => {
      await render()
      const { opener, close } = await open(entry)
      if (condition === 'disabled') opener.disabled = true
      else if (condition === 'hidden') opener.hidden = true
      else opener.parentElement?.setAttribute('inert', '')
      const focus = vi.spyOn(opener, 'focus')
      await close('Escape')
      expect(focus).not.toHaveBeenCalled()
      expect(host.contains(document.activeElement)).toBe(false)
    })
    it(locale + ' · ' + entry + ' · 打开期间焦点仍在模态内部，关闭后不抢走新的有效焦点', async () => {
      await render()
      const { opener, panel, close } = await open(entry)
      await act(async () => opener.focus())
      expect(panel.contains(document.activeElement)).toBe(true)
      const link = host.querySelector<HTMLAnchorElement>('a[href="/products"]')
      if (!link) throw Error('Expected catalog breadcrumb')
      await close('X', link)
      expect(document.activeElement === link).toBe(true)
    })
    it(locale + ' · ' + entry + ' · 整个工作台卸载后不回调已离开的入口', async () => {
      await render()
      const { opener } = await open(entry)
      const focus = vi.spyOn(opener, 'focus')
      act(() => root.render(null))
      expect(opener.isConnected).toBe(false)
      await deferred()
      expect(focus).not.toHaveBeenCalled()
      expect(document.querySelector(dialog)).toBeNull()
    })
  }
}

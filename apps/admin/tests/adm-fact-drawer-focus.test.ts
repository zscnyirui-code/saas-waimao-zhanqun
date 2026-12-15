// @vitest-environment happy-dom
// D10/D36: 真实受控 Sheet，两个进件入口共用一张面板。仅验证焦点，不触发文件选择或业务操作。
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CATALOG_COPY } from '@/components/desktop/catalog-data'
import { FactsDesktopWorkbench } from '@/components/desktop/catalog-facts'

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
type Entry = 'toolbar' | 'card' | 'audit'
type Exit = 'Escape' | 'X' | 'overlay'

// Radix 将遮罩侦听和 FocusScope 卸载归焦各延后一个任务。
async function deferred() {
  await act(async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
  })
}
for (const locale of ['zh-CN', 'en'] as const) {
  const { facts: f, common } = CATALOG_COPY[locale]
  async function render() {
    await act(async () => root.render(h(FactsDesktopWorkbench, { locale, incotermsTitle: locale === 'en' ? 'Trade terms' : '常用贸易术语' })))
    expect(host.querySelector('input[type=file]')).toBeNull()
  }
  async function open(entry: Entry) {
    expect(document.querySelector(dialog)).toBeNull()
    const opener =
      entry === 'card'
        ? Array.from(host.querySelectorAll<HTMLButtonElement>('section button')).find((b) => b.textContent?.includes(f.dropTitle))
        : Array.from(host.querySelectorAll<HTMLButtonElement>('header button')).find(
            (b) => b.textContent === (entry === 'audit' ? f.batchAuditAction : f.uploadAction),
          )
    if (!opener || opener.disabled) throw Error('Missing enabled opener ' + entry)
    opener.focus()
    expect(document.activeElement === opener).toBe(true)
    await act(async () => opener.click())
    const panels = document.querySelectorAll<HTMLElement>(dialog)
    expect(panels).toHaveLength(1)
    const panel = panels[0]
    if (!panel) throw Error('Missing panel')
    expect(panel.querySelector('[data-slot=sheet-title]')?.textContent).toBe(entry === 'audit' ? f.auditSheet.title : f.uploadSheet.title)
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
        x.focus()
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

  for (const entry of ['toolbar', 'card', 'audit'] as const) {
    it.each(['Escape', 'X', 'overlay'] as const)(locale + ' · ' + entry + ' · %s 关闭后回到本次实际入口', async (method) => {
      await render()
      const { opener, close } = await open(entry)
      await close(method)
      expect(document.activeElement === opener).toBe(true)
    })
  }
  it(locale + ' · 切换两个进件入口再打开复核，不能找同一抽屉的第一个或上次按钮', async () => {
    await render()
    for (const entry of ['card', 'toolbar', 'audit', 'card'] as const) {
      const { opener, close } = await open(entry)
      await close('X')
      expect.soft(document.activeElement === opener).toBe(true)
    }
  })

  for (const entry of ['card', 'audit'] as const) {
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
      const link = host.querySelector<HTMLAnchorElement>('a[href="/facts/incoterms"]')
      if (!link) throw Error('Expected trade terms navigation')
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

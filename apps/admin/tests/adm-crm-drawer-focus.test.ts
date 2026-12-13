// @vitest-environment happy-dom
// D03 / D25 : 真实受控 Sheet 和门户。空态与仅用来区分两个打开按钮的内存样本；不创建、读取或导出客户。
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SalesCustomersDesktop } from '@/components/desktop/sales-customers'
import { getSalesDesktopCopy } from '@/components/desktop/sales-messages'
import type { DesktopCustomerRow } from '@/components/desktop/sales-view-state'

const rows: DesktopCustomerRow[] = ['One', 'Two'].map((id) => ({
  id,
  company: 'Fixture ' + id,
  contact: '—',
  email: '',
  country: '—',
  domain: '',
  inquiriesCount: 0,
  revenueAmount: 0,
  revenueDisplay: '',
  lastInteraction: '—',
  stage: 'active',
  tag: '—',
  source: '—',
  owner: '—',
}))
const network = vi.fn()
const dialog = '[role="dialog"][data-slot="sheet-content"]'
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

type Entry = 'add' | 'toolbar' | 'first' | 'second'
type Close = 'Escape' | 'X' | 'footer'

describe.each(['zh-CN', 'en'])('ADM-CRM-DRAWER-FOCUS · %s', (locale) => {
  const copy = getSalesDesktopCopy(locale)
  const t = copy.customers
  async function render(items: readonly DesktopCustomerRow[] = rows) {
    await act(async () =>
      root.render(
        h(SalesCustomersDesktop, {
          locale,
          initialState: 'empty',
          importHref: '/customers/import',
          importLabel: 'Import',
          followUpsHref: '/customers/follow-ups',
          followUpsLabel: 'Follow up',
          items,
        }),
      ),
    )
    expect(host.querySelectorAll('a[href="/customers/import"]')).toHaveLength(1)
    expect(host.querySelectorAll('a[href="/customers/follow-ups"]')).toHaveLength(1)
  }

  async function open(entry: Entry) {
    expect(document.querySelector(dialog)).toBeNull()
    const tableButtons = Array.from(host.querySelectorAll<HTMLButtonElement>('tbody button')).filter((b) => b.textContent === copy.common.view)
    const opener =
      entry === 'first' || entry === 'second'
        ? tableButtons[entry === 'first' ? 0 : 1]
        : Array.from(host.querySelectorAll('button')).find((b) => b.textContent === (entry === 'add' ? t.actions.addCustomer : t.actions.inspectDetail))
    if (!opener) throw Error('Missing opener ' + entry)
    opener.focus()
    expect(document.activeElement === opener).toBe(true)
    await act(async () => opener.click())
    const sheets = document.querySelectorAll<HTMLElement>(dialog)
    expect(sheets).toHaveLength(1)
    const sheet = sheets[0]
    if (!sheet) throw Error('Missing drawer')
    expect(sheet.contains(document.activeElement)).toBe(true)
    const title = entry === 'add' ? t.addSheet.title : entry === 'second' ? 'Fixture Two' : tableButtons.length ? 'Fixture One' : t.detail.crumbFallback
    expect(sheet.querySelector('[data-slot=sheet-title]')?.textContent).toBe(title)

    const close = async (method: Close, newFocus?: HTMLElement) => {
      if (method === 'Escape') {
        const active = document.activeElement
        if (!active || !sheet.contains(active)) throw Error('Expected focus inside drawer')
        act(() => {
          active.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
        })
      } else {
        const closeButton = Array.from(sheet.querySelectorAll('button')).find(
          (b) => b.textContent?.trim() === copy.common.close && Boolean(b.querySelector('svg')) === (method === 'X'),
        )
        if (!closeButton) throw Error('Missing close control ' + method)
        closeButton.focus()
        act(() => closeButton.click())
      }
      expect(document.querySelector(dialog)).toBeNull()
      // Radix FocusScope 的卸载归焦事件在下一任务；这时用户可能已经移到其他入口。
      if (newFocus) {
        newFocus.focus()
        expect(document.activeElement === newFocus).toBe(true)
      }
      await act(async () => {
        await new Promise<void>((resolve) => setTimeout(resolve, 0))
      })
    }
    return { opener, sheet, close }
  }

  for (const entry of ['add', 'toolbar', 'first', 'second'] as const) {
    const methods: Close[] = entry === 'add' ? ['Escape', 'X', 'footer'] : ['Escape', 'X']
    it.each(methods)(entry + ' 由 %s 关闭，归焦本次打开的按钮', async (method) => {
      await render(entry === 'add' || entry === 'toolbar' ? [] : rows)
      const { opener, close } = await open(entry)
      await close(method)
      expect(document.activeElement === opener).toBe(true)
    })
  }

  it('同一详情抽屉在两行与工具栏间反复打开，只记当前发起者', async () => {
    await render()
    for (const entry of ['second', 'toolbar', 'first'] as const) {
      const { opener, close } = await open(entry)
      await close('X')
      expect.soft(document.activeElement === opener).toBe(true)
    }
  })

  it('原行随列表刷新卸载后，不能错误聚焦其他行或工具栏', async () => {
    await render()
    const { opener, close } = await open('second')
    await render(rows.slice(0, 1))
    expect(opener.isConnected).toBe(false)
    await close('Escape')
    expect(host.contains(document.activeElement)).toBe(false)
  })

  for (const entry of ['add', 'second'] as const) {
    it.each(['disabled', 'hidden'])(entry + ' 关闭时不把焦点交给 %s 的按钮', async (condition) => {
      await render()
      const { opener, close } = await open(entry)
      if (condition === 'disabled') opener.disabled = true
      else opener.hidden = true
      await close('Escape')
      expect(document.activeElement === opener).toBe(false)
    })
    it(entry + ' 面板打开时焦点不得逸出', async () => {
      await render()
      const { opener, sheet, close } = await open(entry)
      await act(async () => opener.focus())
      expect(sheet.contains(document.activeElement)).toBe(true)
      await close('Escape')
    })
    it(entry + ' 关闭后已有新的可见焦点时不抢回', async () => {
      await render()
      const { close } = await open(entry)
      const next = host.querySelector<HTMLAnchorElement>('a[href="/customers/follow-ups"]')
      if (!next) throw Error('Missing follow-up link')
      await close('X', next)
      expect(document.activeElement === next).toBe(true)
    })
  }
})

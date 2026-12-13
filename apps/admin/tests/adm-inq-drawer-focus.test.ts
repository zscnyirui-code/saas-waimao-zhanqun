// @vitest-environment happy-dom
// D02 / D33 : 真实桌面空态和两份 Radix Sheet，不提供任何询盘，不读取或发送数据。
// 观察 Portal 的初始聚焦和卸载后真实 DOM 焦点；不直接调用组件内的回调。
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SalesInquiriesDesktop } from '@/components/desktop/sales-inquiries'
import { getSalesDesktopCopy } from '@/components/desktop/sales-messages'

const network = vi.fn<typeof fetch>()
let host: HTMLDivElement
let root: Root
beforeEach(() => {
  const viewport = window as unknown as { happyDOM: { setViewport(size: { width: number; height: number }): void } }
  viewport.happyDOM.setViewport({ width: 1440, height: 900 })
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

type Locale = 'zh-CN' | 'en'
type Opener = 'exportCsv' | 'manualEntry' | 'connectSources' | 'openStudio'
type Close = 'Escape' | 'X' | 'return'
const selector = '[role="dialog"][data-slot="sheet-content"]'
async function mount(locale: Locale) {
  await act(async () =>
    root.render(h(SalesInquiriesDesktop, { locale, initialState: 'empty', escalationHref: '/inquiries/escalation', escalationLabel: 'Escalation' })),
  )
  expect(host.querySelector('form,input,select,textarea,button[aria-expanded]')).toBeNull()
  expect(document.querySelector(selector)).toBeNull()
}
async function open(locale: Locale, action: Opener) {
  const copy = getSalesDesktopCopy(locale)
  const t = copy.inquiries
  const titles = {
    exportCsv: t.infoSheet.exportTitle,
    manualEntry: t.infoSheet.manualTitle,
    connectSources: t.infoSheet.sourcesTitle,
    openStudio: t.studio.title,
  }
  const opener = Array.from(host.querySelectorAll('button')).find((b) => b.textContent === t.actions[action])
  if (!opener) throw Error('Missing opener ' + action)
  expect(opener.disabled).toBe(false)
  opener.focus()
  expect(document.activeElement === opener).toBe(true)
  await act(async () => opener.click())
  const sheets = document.querySelectorAll<HTMLElement>(selector)
  expect(sheets).toHaveLength(1)
  const sheet = sheets[0]
  if (!sheet) throw Error('Missing dialog')
  expect(sheet.querySelector('[data-slot=sheet-title]')?.textContent).toBe(titles[action])
  expect(sheet.contains(document.activeElement)).toBe(true)
  const buttons = Array.from(sheet.querySelectorAll('button')).filter((b) => b.textContent?.trim() === copy.common.close)
  expect(buttons).toHaveLength(action === 'openStudio' ? 1 : 2)
  const close = async (method: Close) => {
    if (method === 'Escape') {
      const focused = document.activeElement
      if (!focused || !sheet.contains(focused)) throw Error('Expected focus inside the drawer')
      await act(async () => {
        focused.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      })
    } else {
      const button = buttons.find((b) => Boolean(b.querySelector('svg')) === (method === 'X'))
      if (!button) throw Error('Missing close control ' + method)
      button.focus()
      await act(async () => button.click())
    }
    // Radix FocusScope 在卸载后的下一个任务内派发自动归焦事件。
    await act(async () => {
      await new Promise<void>((done) => setTimeout(done, 0))
    })
    expect(document.querySelector(selector)).toBeNull()
  }
  return { opener, sheet, close }
}

for (const locale of ['zh-CN', 'en'] as const) {
  for (const action of ['exportCsv', 'manualEntry', 'connectSources', 'openStudio'] as const) {
    const methods: Close[] = action === 'openStudio' ? ['Escape', 'X'] : ['Escape', 'X', 'return']
    it.each(methods)(locale + ' ' + action + ' 由 %s 关闭，焦点回到本次打开的原按钮', async (method) => {
      await mount(locale)
      const { opener, close } = await open(locale, action)
      await close(method)
      expect(document.activeElement === opener).toBe(true)
    })
  }
  it(locale + ' 同一说明面板连续切换多个入口，不记错上次按钮', async () => {
    await mount(locale)
    for (const action of ['manualEntry', 'exportCsv', 'connectSources'] as const) {
      const { opener, close } = await open(locale, action)
      await close('X')
      expect.soft(document.activeElement === opener).toBe(true)
    }
  })
}
for (const action of ['exportCsv', 'openStudio'] as const) {
  it.each(['disabled', 'hidden', 'removed'] as const)(action + ' 归焦时跳过已不可用的触发按钮 %s', async (reason) => {
    await mount('en')
    const { opener, close } = await open('en', action)
    if (reason === 'disabled') opener.disabled = true
    else if (reason === 'hidden') opener.hidden = true
    else opener.remove()
    await close('Escape')
    expect(document.activeElement === opener).toBe(false)
  })
  it(action + ' 打开时阻止焦点逃逸到主页面', async () => {
    await mount('zh-CN')
    const { sheet, opener, close } = await open('zh-CN', action)
    await act(async () => opener.focus())
    expect(sheet.contains(document.activeElement)).toBe(true)
    await close('Escape')
  })
}

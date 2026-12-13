// @vitest-environment happy-dom
// I7-01/I7-02 · 用官网原顶栏和原生 dialog API 验证开合。真实 :modal、页面 inert 和 Tab 回焦另由浏览器核实。
// Tailwind lg = 64rem（默认字号 16px 下 1024px）；不是按某一款设备名称判断。
import { act, createElement as h, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getWwwCopy, WwwHeader } from '@/components/www-shell'

const screen = (window as unknown as { happyDOM: { setViewport(size: { width: number; height: number }): void } }).happyDOM
const network = vi.fn()
let host: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  network.mockReset()
  vi.stubGlobal('fetch', network)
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

async function resize(width: number) {
  await act(async () => {
    screen.setViewport({ width, height: 840 })
  })
  expect(matchMedia('(min-width: 64rem)').matches).toBe(width >= 1024)
}
function get<T extends HTMLElement>(scope: HTMLElement, selector: string) {
  const item = scope.querySelector<T>(selector)
  if (!item) throw new Error('Missing ' + selector)
  return item
}

async function mount(locale: string, width = 390) {
  await resize(width)
  await act(async () => {
    root.render(
      h(
        StrictMode,
        null,
        h(WwwHeader, {
          locale,
          activePath: '/pricing',
          adminUrl: 'https://admin.example.invalid',
          languageSwitcher: h('button', { type: 'button', id: 'locale' }, 'Language'),
        }),
      ),
    )
  })
  const trigger = get<HTMLButtonElement>(host, 'button[aria-controls="www-mobile-drawer"]')
  const dialog = get<HTMLDialogElement>(host, 'dialog#www-mobile-drawer')
  const copy = getWwwCopy(locale)
  expect(trigger.getAttribute('aria-label')).toBe(copy.nav.menuOpen)
  expect(dialog.getAttribute('aria-label')).toBe(copy.nav.drawerLabel)
  expect(dialog.open).toBe(false)
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
  let opened = 0
  const closed = vi.fn()
  dialog.addEventListener('close', closed)
  const nativeShow = vi.spyOn(dialog, 'showModal')
  const open = async () => {
    trigger.focus()
    await act(async () => trigger.click())
    opened++
    expect(nativeShow).toHaveBeenCalledTimes(opened)
    expect(dialog.open).toBe(true)
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    const active = get<HTMLAnchorElement>(dialog, 'a[aria-current=page]')
    expect(active.getAttribute('href')).toBe('/pricing')
    active.focus()
  }
  const checkClosed = () => {
    expect(dialog.open).toBe(false)
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
  }
  return { trigger, dialog, closed, open, checkClosed }
}

describe.each(['zh-CN', 'en'])('WWW-DRAWER-BREAKPOINT · %s', (locale) => {
  it('1023→1024 需要真正退出原生模态，不是只藏掉抽屉或更改展开文案', async () => {
    const { open, checkClosed, closed } = await mount(locale, 1023)
    await open()
    await resize(1024)
    checkClosed()
    expect(closed).toHaveBeenCalledTimes(1)
    const link = get<HTMLAnchorElement>(host, 'header nav a[href="/pricing"]')
    link.focus()
    await resize(1440)
    expect(document.activeElement).toBe(link)
    expect(closed).toHaveBeenCalledTimes(1)
  })

  it('手机打开后调宽，再回到窄屏保持关闭；能再次手动打开并再次跨界关闭', async () => {
    const { open, checkClosed, closed } = await mount(locale)
    await open()
    await resize(1440)
    await resize(390)
    checkClosed()
    await open()
    await resize(1024)
    checkClosed()
    expect(closed).toHaveBeenCalledTimes(2)
  })

  it('从桌面初载后转手机，打开菜单再回到桌面也要同步收起', async () => {
    const { open, checkClosed, closed } = await mount(locale, 1440)
    await resize(320)
    checkClosed()
    await open()
    await resize(1366)
    expect(closed).toHaveBeenCalledTimes(1)
    checkClosed()
  })

  it('未打开时跨越断点不抢走原来桌面与手机均可见的语言按钮焦点', async () => {
    const { closed, checkClosed } = await mount(locale)
    const language = get<HTMLButtonElement>(host, '#locale')
    language.focus()
    for (const width of [1024, 1440, 390]) {
      await resize(width)
      expect(document.activeElement).toBe(language)
      checkClosed()
    }
    expect(closed).not.toHaveBeenCalled()
  })

  it('窄屏内改变宽度时不误关或打断聚焦，原关闭按钮仍可用', async () => {
    const { open, checkClosed, closed, dialog, trigger } = await mount(locale)
    await open()
    const active = document.activeElement
    for (const width of [768, 1023, 320]) {
      await resize(width)
      expect(dialog.open).toBe(true)
      expect(trigger.getAttribute('aria-expanded')).toBe('true')
      expect(document.activeElement).toBe(active)
    }
    expect(closed).not.toHaveBeenCalled()
    await act(async () => get<HTMLButtonElement>(dialog, 'button').click())
    checkClosed()
    expect(closed).toHaveBeenCalledTimes(1)
  })

  it('原背景点击与原生 close 事件仍各自同步展开状态', async () => {
    const { open, checkClosed, closed, dialog } = await mount(locale)
    await open()
    await act(async () => dialog.click())
    checkClosed()
    await open()
    await act(async () => dialog.close())
    checkClosed()
    expect(closed).toHaveBeenCalledTimes(2)
  })
})

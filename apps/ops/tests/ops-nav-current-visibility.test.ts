// @vitest-environment happy-dom
// OPS-NAV-CURRENT-VISIBILITY · 真实 OpsShell 与普通链接。happy-dom 无布局，仅补入
// 两种字宽、4px 项间距和 8px 外边距的几何；滚动来自组件而非测试代替浏览器移动。
import { act, createElement as h, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import en from '@/components/messages/en.json'
import zh from '@/components/messages/zh-CN.json'
import { OPS_NAV } from '@/components/ops-nav'
import { OpsShell } from '@/components/ops-shell'

type Locale = 'en' | 'zh-CN'
let root: Root
let host: HTMLDivElement
let focusAnchor: HTMLButtonElement
const network = vi.fn<typeof fetch>()
const resize = new Set<() => void>()
const frame = () => new Promise<void>((done) => requestAnimationFrame(() => done()))
function viewport(width: number) {
  const view = window as unknown as { happyDOM: { setViewport(size: { width: number; height: number }): void } }
  view.happyDOM.setViewport({ width, height: 800 })
}
function widthOfStrip() {
  return window.innerWidth >= 768 ? 232 : window.innerWidth - 16
}
function stride() {
  return host.querySelector('nav')?.getAttribute('aria-label') === en.navLabel ? 130 : 100
}
function strip() {
  const list = host.querySelector('nav ul')
  if (!(list instanceof HTMLUListElement)) throw new Error('Missing operations navigation')
  return list
}
function geometry(element: Element) {
  const row = element.closest('nav ul')
  if (!row) return new DOMRect()
  const width = widthOfStrip()
  const desktop = window.innerWidth >= 768
  if (element === row) return new DOMRect(8, 80 - window.scrollY, width, desktop ? 504 : 40)
  const li = element.closest('li')
  if (!li) return new DOMRect()
  const n = Array.from(row.children).indexOf(li)
  if (desktop) return new DOMRect(8, 80 + n * 42 - window.scrollY, width, 40)
  return new DOMRect(8 + n * stride() - row.scrollLeft, 80 - window.scrollY, stride() - 4, 40)
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', network.mockReset().mockRejectedValue(new Error('Offline fixture')))
  viewport(320)
  host = document.createElement('div')
  focusAnchor = document.createElement('button')
  document.body.append(focusAnchor, host)
  focusAnchor.focus()
  window.scrollTo(0, 420)
  root = createRoot(host)
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    return geometry(this)
  })
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return geometry(this).width
  })
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return geometry(this).width
  })
  vi.spyOn(HTMLElement.prototype, 'offsetLeft', 'get').mockImplementation(function (this: HTMLElement) {
    const row = this.closest('nav ul')
    return row && row !== this ? geometry(this).left + row.scrollLeft : geometry(this).left
  })
  vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockImplementation(function (this: Element) {
    return this.matches('nav ul') && window.innerWidth < 768 ? this.children.length * stride() - 4 : geometry(this).width
  })
  vi.stubGlobal(
    'ResizeObserver',
    class {
      private targets = new Set<Element>()
      constructor(private callback: ResizeObserverCallback) {}
      notify = () =>
        this.callback(
          Array.from(this.targets, (target) => ({
            target,
            contentRect: geometry(target),
            borderBoxSize: [],
            contentBoxSize: [],
            devicePixelContentBoxSize: [],
          })),
          this,
        )
      observe(target: Element) {
        this.targets.add(target)
        resize.add(this.notify)
      }
      unobserve(target: Element) {
        this.targets.delete(target)
        if (!this.targets.size) resize.delete(this.notify)
      }
      disconnect() {
        this.targets.clear()
        resize.delete(this.notify)
      }
    },
  )
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  focusAnchor.remove()
  resize.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  window.scrollTo(0, 0)
  expect(network).not.toHaveBeenCalled()
})
async function show(locale: Locale, current: string) {
  const copy = locale === 'en' ? en : zh
  await act(async () =>
    root.render(h(StrictMode, null, h(OpsShell, { current, locale, title: 'Fixture', skipToContentLabel: 'Skip', languageSwitcher: null }))),
  )
  await act(frame)
  const links = [...strip().querySelectorAll('a')]
  expect(links).toHaveLength(12)
  expect(links.map((a) => [a.getAttribute('href'), a.textContent, a.tabIndex])).toEqual(OPS_NAV.map(({ href, slug }) => [href, copy.sections[slug].nav, 0]))
  expect(links.filter((a) => a.getAttribute('aria-current') === 'page').map((a) => a.getAttribute('href'))).toEqual([current])
}
function check(left: number) {
  expect(document.activeElement).toBe(focusAnchor)
  expect([window.scrollX, window.scrollY, strip().scrollTop]).toEqual([0, 420, 0])
  expect(strip().scrollLeft).toBe(left)
}
async function narrow() {
  await act(async () => {
    viewport(320)
    window.dispatchEvent(new Event('resize'))
    for (const notify of [...resize]) notify()
    await frame()
  })
}
for (const lang of ['zh-CN', 'en'] as const) {
  it(lang + '：窄屏首开末项，只滚动横栏至右缘', async () => {
    await show(lang, '/staff')
    check(strip().scrollWidth - strip().clientWidth)
  })
  it(lang + '：切入仅右侧部分可见项，按裁切量移动，不居中', async () => {
    await show(lang, '/')
    strip().scrollLeft = 3 * stride() - widthOfStrip() + 12
    await show(lang, '/kyb')
    check(4 * stride() - 4 - widthOfStrip())
  })
  it(lang + '：从手动横滚位置切到左边被裁切的项，向左最小调整', async () => {
    await show(lang, '/staff')
    strip().scrollLeft = 5 * stride() + 17
    await show(lang, '/metering')
    check(5 * stride())
  })
  it(lang + '：切入已完整可见的项保留原滚动和焦点', async () => {
    await show(lang, '/tenants')
    strip().scrollLeft = stride() - 10
    await show(lang, '/trust-safety')
    check(stride() - 10)
  })
  it(lang + '：允许用户横向浏览别的入口，同一输入重渲染不拉回', async () => {
    await show(lang, '/')
    strip().scrollLeft = 480
    strip().dispatchEvent(new Event('scroll'))
    await show(lang, '/')
    check(480)
  })
  it(lang + '：原桌面侧栏不滚动，收窄后定位当前项', async () => {
    viewport(1440)
    await show(lang, '/knowledge')
    check(0)
    await narrow()
    check(9 * stride() - 4 - widthOfStrip())
  })
  it(lang + '：同一路由切换语言，按新标签宽度修正可见范围', async () => {
    await show(lang, '/knowledge')
    strip().scrollLeft = 9 * stride() - 4 - widthOfStrip()
    await show(lang === 'en' ? 'zh-CN' : 'en', '/knowledge')
    check(lang === 'en' ? 8 * stride() : 9 * stride() - 4 - widthOfStrip())
  })
}

// @vitest-environment happy-dom
// SEO S01–S04：实际工作台横向 tablist，仅离线本地 UI。Tab 停靠与未拦截按键分别断言，
// 不在合成 DOM 中伪造浏览器的焦点遍历、页面滚动或系统快捷键。
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import en from '@/app/seo/messages/en.json'
import zhCN from '@/app/seo/messages/zh-CN.json'
import { type SeoTabKey, SeoWorkbench } from '@/app/seo/seo-workbench'

const order: SeoTabKey[] = ['overview', 'pages', 'redirects', 'health']
const network = vi.fn<typeof fetch>()
let host: HTMLDivElement
let root: Root
beforeEach(() => {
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
function get<T extends HTMLElement = HTMLElement>(selector: string) {
  const el = host.querySelector<T>(selector)
  if (!el) throw Error('Missing ' + selector)
  return el
}
const tabs = () => Array.from(host.querySelectorAll<HTMLButtonElement>('[role=tablist] button[role=tab]'))
const tab = (name: SeoTabKey) => get<HTMLButtonElement>('#seo-tab-' + name)
function active(name: SeoTabKey) {
  expect(tabs().map((t) => t.getAttribute('aria-selected'))).toEqual(order.map((k) => String(k === name)))
  const panels = host.querySelectorAll('[role=tabpanel]:not([hidden])')
  expect(panels).toHaveLength(1)
  const panel = panels[0]
  expect(panel?.getAttribute('data-seo-panel')).toBe(name)
  expect(panel?.getAttribute('aria-labelledby')).toBe(tab(name).id)
  if (tab(name).hasAttribute('aria-controls')) expect(tab(name).getAttribute('aria-controls')).toBe(panel?.id)
}
function onlyStop(name: SeoTabKey) {
  active(name)
  expect(tabs().map((t) => t.tabIndex)).toEqual(order.map((k) => (k === name ? 0 : -1)))
}
async function press(key: string, shiftKey = false) {
  const focused = document.activeElement
  if (!focused || !host.contains(focused)) throw Error('Focus must start inside this workbench')
  const event = new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true })
  await act(async () => {
    focused.dispatchEvent(event)
  })
  return event.defaultPrevented
}
async function step(key: string, next: SeoTabKey) {
  const prevented = await press(key)
  expect(document.activeElement === tab(next)).toBe(true)
  expect(prevented).toBe(true)
  onlyStop(next)
}
async function click(button: HTMLButtonElement) {
  expect(button.disabled).toBe(false)
  await act(async () => button.click())
}
async function edit(field: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  if (!setter) throw Error('Missing native setter')
  await act(async () => {
    setter.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
for (const locale of ['zh-CN', 'en'] as const) {
  const copy = locale === 'en' ? en : zhCN
  async function mount(initialTab?: SeoTabKey) {
    const view = window as unknown as { happyDOM: { setViewport(size: { width: number; height: number }): void } }
    view.happyDOM.setViewport({ width: locale === 'en' ? 1440 : 390, height: 880 })
    await act(async () => root.render(h(SeoWorkbench, { locale, initialTab })))
    expect(get('[role=tablist]').getAttribute('aria-label')).toBe(copy.tabsLabel)
    expect(tabs().map((t) => t.textContent)).toEqual(order.map((k) => copy.tabs[k]))
    expect(tabs().every((t) => !t.disabled)).toBe(true)
    active(initialTab ?? 'overview')
  }
  it.each(order)(locale + ' · 直接进入 %s，Tab 顺序只包含当前标签', async (name) => {
    await mount(name)
    onlyStop(name)
  })
  it(locale + ' · 向右逐项切换，末项循环到首项，焦点、内容与停靠一致', async () => {
    await mount()
    tab('overview').focus()
    for (const next of ['pages', 'redirects', 'health', 'overview'] as const) await step('ArrowRight', next)
  })
  it(locale + ' · 向左从首项循环到末项并依次返回', async () => {
    await mount()
    tab('overview').focus()
    for (const next of ['health', 'redirects', 'pages', 'overview'] as const) await step('ArrowLeft', next)
  })
  it.each([
    ['Home', 'overview'],
    ['End', 'health'],
  ] as const)(locale + ' · 页签内的 %s 直达对应边界', async (key, next) => {
    await mount('pages')
    tab('pages').focus()
    await step(key, next)
  })
  it(locale + ' · 上下滚动、Tab 与 Shift+Tab 的浏览器默认动作不被拦截', async () => {
    await mount('pages')
    tab('pages').focus()
    for (const key of ['ArrowUp', 'ArrowDown', 'Tab']) {
      expect(await press(key)).toBe(false)
      active('pages')
    }
    expect(await press('Tab', true)).toBe(false)
    active('pages')
  })
  it(locale + ' · 鼠标可直接点击每个非当前标签，实际面板一致', async () => {
    await mount()
    for (const name of ['redirects', 'pages', 'health', 'overview'] as const) {
      await click(tab(name))
      active(name)
    }
  })
  it(locale + ' · 移动摘要入口和点击切换后同步停靠点', async () => {
    await mount()
    const action = Array.from(host.querySelectorAll<HTMLButtonElement>('[data-seo-mobile-summary] button')).find(
      (b) => b.textContent === copy.mobileSummary.openHealth,
    )
    if (!action) throw Error('Missing mobile shortcut')
    await click(action)
    onlyStop('health')
    await click(tab('pages'))
    onlyStop('pages')
  })
  it(locale + ' · 表单内的编辑键不被横排页签接管', async () => {
    await mount('pages')
    for (const selector of ['[data-seo-field=title]', '#seo-page-desc', '[data-seo-field=slug]']) {
      const field = get(selector)
      field.focus()
      for (const key of ['ArrowRight', 'ArrowLeft', 'Home', 'End']) {
        expect(await press(key)).toBe(false)
        expect(document.activeElement === field).toBe(true)
        active('pages')
      }
    }
  })
  it(locale + ' · 键盘离开并返回 S02，不丢失 #840 的独立语种草稿', async () => {
    await mount('pages')
    const title = () => get<HTMLInputElement>('[data-seo-field=title]')
    const description = () => get<HTMLTextAreaElement>('#seo-page-desc')
    async function choose(label: string) {
      const btn = Array.from(host.querySelectorAll<HTMLButtonElement>('[data-seo-form=page-meta] button[aria-pressed]')).find((b) => b.textContent === label)
      if (!btn) throw Error('Missing edit locale ' + label)
      await click(btn)
    }
    await edit(title(), 'Local sample')
    await edit(description(), 'English text')
    await choose('简体中文')
    await edit(title(), '本地示例')
    await edit(description(), '中文内容')
    tab('pages').focus()
    await step('ArrowRight', 'redirects')
    await step('ArrowLeft', 'pages')
    expect([title().value, description().value]).toEqual(['本地示例', '中文内容'])
    await choose('English')
    expect([title().value, description().value]).toEqual(['Local sample', 'English text'])
  })
}

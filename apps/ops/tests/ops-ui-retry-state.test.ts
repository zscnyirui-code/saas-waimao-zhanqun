// @vitest-environment happy-dom
// I1-01 / I1-02：真实总览与动态分栏，状态来自这两个服务端页面的 URL 参数。
// 只模拟公开的客户端路由边界；refresh 并不是成功或“没有记录”的回执。
import { act, createElement as h, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import SectionPage from '@/app/[section]/page'
import Home from '@/app/page'
import en from '@/components/messages/en.json'
import zh from '@/components/messages/zh-CN.json'
import type { OpsViewState } from '@/components/ops-view-state'

const { refresh, otherNavigation } = vi.hoisted(() => ({ refresh: vi.fn(), otherNavigation: vi.fn() }))
const router = { refresh, push: otherNavigation, replace: otherNavigation, back: otherNavigation, forward: otherNavigation, prefetch: otherNavigation }
vi.mock('next/navigation', () => ({
  useRouter: () => router,
  notFound: () => {
    throw new Error('Unexpected missing route')
  },
}))
vi.mock('@/components/language-switcher', () => ({ LanguageSwitcher: () => null }))
let locale: 'en' | 'zh-CN' = 'zh-CN'
vi.mock('next-intl/server', () => ({ getLocale: async () => locale, getTranslations: async () => () => (locale === 'en' ? 'Skip to content' : '跳到正文') }))
const network = vi.fn<typeof fetch>()
let host: HTMLDivElement
let root: Root
beforeEach(() => {
  locale = 'zh-CN'
  refresh.mockReset()
  otherNavigation.mockReset()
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
  expect(otherNavigation).not.toHaveBeenCalled()
})

// 显式改变 URL 只代表测试中新到的页面输入；重试本身必须保持整个当前地址不变。
type Section = 'overview' | 'knowledge'
function setAddress(section: Section, state: OpsViewState) {
  const path = section === 'overview' ? '/' : '/knowledge'
  window.history.replaceState(null, '', path + '?state=' + state + '&keep=a%2Bb&state=empty#main')
  return window.location.href
}
async function renderCurrent(section: Section) {
  const state = new URL(window.location.href).searchParams.getAll('state')
  const searchParams = Promise.resolve({ state })
  const page = section === 'overview' ? await Home({ searchParams }) : await SectionPage({ params: Promise.resolve({ section }), searchParams })
  await act(async () => root.render(h(StrictMode, null, page)))
  const main = host.querySelector('main')
  if (!main) throw new Error('Missing main')
  expect(host.querySelector('nav [aria-current="page"]')?.getAttribute('href')).toBe(window.location.pathname)
  expect(main.querySelector('h1')?.textContent).toBe((locale === 'en' ? en : zh).sections[section].title)
  return main
}
function retryButton(main: HTMLElement) {
  const button = main.querySelector('button[data-ops-action="retry"]')
  if (!(button instanceof HTMLButtonElement)) throw new Error('Missing native retry button')
  expect(button.type).toBe('button')
  expect(button.tabIndex).toBeGreaterThanOrEqual(0)
  expect(button.disabled).toBe(false)
  expect(button.textContent).toBe(locale === 'en' ? 'Reload' : '重新加载')
  return button
}
function checkError(main: HTMLElement, section: Section) {
  const copy = locale === 'en' ? en : zh
  expect(main.querySelector('[role="alert"]')?.textContent).toBe(copy.sections[section].errorMessage)
  expect(main.querySelector('[data-ops-state="empty"]')).toBeNull()
  expect(main.textContent).not.toContain(copy.sections[section].emptyTitle)
  const back = main.querySelector('a')
  if (section === 'overview') expect(back).toBeNull()
  else {
    expect(back?.getAttribute('href')).toBe('/')
    expect(back?.textContent).toBe(copy.viewOverview)
  }
  return retryButton(main)
}
// happy-dom 不合成可信键盘默认操作；仅在原生按钮未阻止按键时补发对应的一次 click。
async function activate(button: HTMLButtonElement, key: 'Enter' | ' ') {
  button.focus()
  expect(document.activeElement).toBe(button)
  const dispatch = (type: string) => button.dispatchEvent(new KeyboardEvent(type, { key, bubbles: true, cancelable: true }))
  await act(async () => {
    const accepted = dispatch('keydown')
    if (accepted && key === 'Enter') button.click()
    const released = dispatch('keyup')
    if (accepted && released && key === ' ') button.click()
  })
}

for (const language of ['zh-CN', 'en'] as const) {
  for (const section of ['overview', 'knowledge'] as const) {
    const name = language + ' / ' + section
    it.each(['Enter', ' '] as const)(name + ' 键盘 %j 明确重试一次；相同错误保留提示和焦点，允许再次操作', async (key) => {
      locale = language
      const address = setAddress(section, 'error')
      const main = await renderCurrent(section)
      const button = checkError(main, section)
      expect(refresh).not.toHaveBeenCalled()
      await activate(button, key)
      expect.soft(refresh).toHaveBeenCalledTimes(1)
      expect(window.location.href).toBe(address)
      expect(document.activeElement).toBe(checkError(main, section))
      const same = await renderCurrent(section)
      const next = checkError(same, section)
      expect(document.activeElement).toBe(next)
      expect(refresh).toHaveBeenCalledTimes(1)
      await act(async () => next.click())
      expect(refresh).toHaveBeenCalledTimes(2)
      expect(window.location.href).toBe(address)
      checkError(same, section)
    })
    it(name + ' 真实 loading 和 empty 仅由页面输入决定，不自动请求', async () => {
      locale = language
      const copy = language === 'en' ? en : zh
      setAddress(section, 'error')
      checkError(await renderCurrent(section), section)
      setAddress(section, 'loading')
      const loading = await renderCurrent(section)
      expect(loading.querySelector('[aria-busy="true"] progress')?.getAttribute('aria-label')).toBe(copy.loadingLabel)
      expect(loading.querySelector('[role="alert"],button,[data-ops-state="empty"]')).toBeNull()
      setAddress(section, 'empty')
      const empty = await renderCurrent(section)
      expect(empty.querySelector('h2')?.textContent).toBe(copy.sections[section].emptyTitle)
      expect(empty.textContent).toContain(copy.sections[section].emptyBody)
      expect(empty.querySelector('[role="alert"],button,progress')).toBeNull()
      expect(empty.querySelector('a')?.getAttribute('href')).toBe(section === 'overview' ? undefined : '/')
      setAddress(section, 'error')
      checkError(await renderCurrent(section), section)
      expect(refresh).not.toHaveBeenCalled()
    })
  }
}

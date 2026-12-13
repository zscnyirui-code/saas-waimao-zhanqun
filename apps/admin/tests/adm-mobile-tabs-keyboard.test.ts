// @vitest-environment happy-dom
// ADM-MOBILE-TABS-KEYBOARD · M02 / M10 / M11 / M12. Exercise the existing horizontal
// category buttons. Check native tab stops, not simulated browser scrolling or the M13 range group.
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import en from '@/components/mobile/messages/en.json'
import zhCN from '@/components/mobile/messages/zh-CN.json'
import { type MobileCollectionKind, MobileCollectionView, type MobileViewState } from '@/components/mobile/mobile-list-shell'

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', vi.fn())
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

function tabs() {
  return [...host.querySelectorAll<HTMLButtonElement>('[role="tablist"] button[role="tab"]')]
}
function tab(index: number) {
  const button = tabs()[index]
  if (!button) throw new Error('Missing category ' + index)
  return button
}
function selected(index: number) {
  expect(tabs().map((button) => button.getAttribute('aria-selected'))).toEqual([0, 1, 2, 3].map((i) => String(i === index)))
}
function onlyStop(index: number) {
  selected(index)
  expect(tabs().map((button) => button.tabIndex)).toEqual([0, 1, 2, 3].map((i) => (i === index ? 0 : -1)))
}
async function press(key: string) {
  const button = document.activeElement
  if (!(button instanceof HTMLButtonElement) || !tabs().includes(button)) throw new Error('Expected focus inside category strip')
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
  await act(async () => {
    button.dispatchEvent(event)
  })
  return event.defaultPrevented
}

async function mount(kind: MobileCollectionKind, locale: 'en' | 'zh-CN', initialState: MobileViewState) {
  await act(async () => root.render(h(MobileCollectionView, { kind, locale, initialState })))
  const messages = locale === 'en' ? en : zhCN
  const section = messages[kind]
  expect(host.querySelector('[role="tablist"]')?.getAttribute('aria-label')).toBe(section.tabsLabel)
  expect(tabs().map((button) => button.textContent)).toEqual(Object.values(section.tabs))
  expect(tabs().every((button) => !button.disabled)).toBe(true)
  selected(0)
  return () => {
    const content = host.querySelector('[data-view-state]')
    expect(content?.getAttribute('data-view-state')).toBe(initialState)
    const text = { loading: messages.loadingLabel, empty: section.emptyTitle, error: section.errorMessage }
    expect(content?.textContent).toContain(text[initialState])
    expect(fetch).not.toHaveBeenCalled()
  }
}

const views = (['inquiries', 'customers', 'products', 'assets'] as const).flatMap((kind) => (['zh-CN', 'en'] as const).map((locale) => ({ kind, locale })))

describe.each(views)('$kind · $locale · horizontal categories', ({ kind, locale }) => {
  it('keeps exactly the active tab in the tab order, including after a click', async () => {
    const unchanged = await mount(kind, locale, 'empty')
    onlyStop(0)
    await act(async () => tab(2).click())
    onlyStop(2)
    tab(2).focus()
    await press('ArrowRight')
    expect(document.activeElement === tab(3)).toBe(true)
    onlyStop(3)
    unchanged()
  })

  it.each([
    { key: 'ArrowRight', state: 'loading', order: [1, 2, 3, 0] },
    { key: 'ArrowLeft', state: 'error', order: [3, 2, 1, 0] },
  ] as const)('$key moves focus and immediately selects in DOM order, including wrap', async ({ key, state, order }) => {
    const unchanged = await mount(kind, locale, state)
    tab(0).focus()
    for (const index of order) {
      await press(key)
      const focused = document.activeElement
      expect(focused instanceof HTMLButtonElement ? tabs().indexOf(focused) : -1).toBe(index)
      onlyStop(index)
      unchanged()
    }
  })

  it('preserves click selection and leaves vertical scrolling and Tab exit to the browser', async () => {
    const unchanged = await mount(kind, locale, 'empty')
    tab(1).focus()
    await act(async () => tab(1).click())
    selected(1)
    for (const key of ['ArrowUp', 'ArrowDown']) {
      expect(await press(key)).toBe(false)
      expect(document.activeElement === tab(1)).toBe(true)
      selected(1)
    }
    expect(await press('Tab')).toBe(false)
    selected(1)
    unchanged()
  })
})

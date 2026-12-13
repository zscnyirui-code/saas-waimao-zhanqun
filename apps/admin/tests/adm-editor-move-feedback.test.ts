// @vitest-environment happy-dom
// C3-02 / C3-07：真实 EditorClient + SimpleMode，合成既有锁回执。观察键盘操作、
// 实际列表、读屏反馈及动画帧后的焦点；不接收真实草稿，不触发保存或外部请求。
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { coreRegistry, type PageData } from '@platform/sitespec'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { EditorClient } from '@/app/editor/editor-client'

const { actions, lifecycle } = vi.hoisted(() => ({
  actions: { saveDraftAction: vi.fn(), previewAction: vi.fn(), publishAction: vi.fn() },
  lifecycle: { acquireLockAction: vi.fn(), releaseLockAction: vi.fn(), listPagesAction: vi.fn(), versionHistoryAction: vi.fn() },
}))
vi.mock('@/app/editor/actions', () => actions)
vi.mock('@/app/editor/lifecycle-actions', () => lifecycle)
vi.mock('@/app/editor/ai-panel', () => ({ AiPanel: () => null }))
vi.mock('@/app/editor/theme-panel', () => ({ ThemePanel: () => null }))
vi.mock('@/app/editor/locale-coverage', () => ({ LocaleCoverage: () => null }))
vi.mock('@/app/editor/lifecycle-panel', () => ({ LifecyclePanel: () => null }))
vi.mock('@puckeditor/core', () => ({ Puck: () => null }))

const pageId = 'c3020007-0000-4000-8000-000000000001'
const original = ['hero', 'first', 'second', 'form']
function block(type: string, id: string) {
  const definition = coreRegistry.get(type)
  if (!definition) throw Error('Unknown block type ' + type)
  return { type, props: { ...structuredClone(definition.defaults), id } }
}
function fixture(): PageData {
  return {
    root: { props: { title: 'Sample' } },
    content: [block('Hero', 'hero'), block('Spacer', 'first'), block('CtaBanner', 'second'), block('InquiryForm', 'form')],
  }
}
const network = vi.fn<typeof fetch>()
let host: HTMLDivElement
let root: Root
beforeEach(() => {
  const viewport = window as unknown as { happyDOM: { setViewport(size: { width: number; height: number }): void } }
  viewport.happyDOM.setViewport({ width: 390, height: 844 })
  vi.resetAllMocks()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', network.mockRejectedValue(new Error('Unexpected request')))
  lifecycle.releaseLockAction.mockResolvedValue({ ok: true, released: true })
  lifecycle.listPagesAction.mockResolvedValue({
    ok: true,
    pages: [{ pageId, route: '/', pageType: 'HOME', status: 'DRAFT', draftVersion: 5, locales: ['zh-CN', 'en'], updatedAt: '2026-01-01T00:00:00.000Z' }],
  })
  lifecycle.versionHistoryAction.mockResolvedValue({ ok: true, versions: [], currentDraftVersion: 5, nextBefore: null })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  for (const action of [...Object.values(actions), network]) expect(action).not.toHaveBeenCalled()
})
function order() {
  return Array.from(host.querySelectorAll<HTMLButtonElement>('ol button[data-move$=":up"]'), (el) => el.dataset.move?.split(':')[0])
}
function control(id: string) {
  const el = Array.from(host.querySelectorAll<HTMLButtonElement>('button[data-move]')).find((button) => button.dataset.move === id)
  if (!el) throw Error('Missing ' + id)
  return el
}
async function mount(locale: EnabledAdminLocale, own: boolean) {
  lifecycle.acquireLockAction.mockResolvedValue({
    ok: true,
    acquired: own,
    holderUserId: own ? 'fixture-self' : 'fixture-other',
    holderName: own ? 'Writer' : 'Peer',
    expiresAt: '2030-01-01T00:00:00.000Z',
  })
  const children = h(EditorClient, { locale, initialPage: fixture(), persisted: { pageId, draftVersion: 5 }, requiredBlockIds: ['form'] })
  await act(async () => root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC', children })))
  expect(order()).toEqual(original)
  expect(control('hero:up').disabled).toBe(true)
  expect(control('form:down').disabled).toBe(true)
  const label = MESSAGES[locale].editor.blockList
  const section = Array.from(host.querySelectorAll('section')).find((el) => el.getAttribute('aria-label') === label)
  if (!section) throw Error('Missing simple editor')
  return () => Array.from(section.querySelectorAll('[role=status][aria-live=polite]'), (el) => el.textContent)
}
async function activate(button: HTMLButtonElement, key: 'Enter' | ' ') {
  expect(button.tabIndex).toBeGreaterThanOrEqual(0)
  button.focus()
  expect(document.activeElement === button).toBe(true)
  // happy-dom 不为键盘事件补发原生默认点击。
  const send = (type: string) => button.dispatchEvent(new KeyboardEvent(type, { key, bubbles: true, cancelable: true }))
  await act(async () => {
    const down = send('keydown')
    if (down && key === 'Enter') button.click()
    const up = send('keyup')
    if (down && up && key === ' ') button.click()
  })
}
async function frames() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(64)
  })
}
for (const locale of ['zh-CN', 'en'] as const) {
  const t = MESSAGES[locale].editor
  for (const [id, key, announcement] of [
    ['second:up', 'Enter', t.movedUp],
    ['first:down', ' ', t.movedDown],
  ] as const) {
    it(locale + ' ' + id + ' 他人持锁时不播报重排，保留原有只读警告与顺序', async () => {
      const messages = await mount(locale, false)
      const banner = () => host.querySelector('[role=alert][data-edit-lock-readonly]')?.textContent
      expect(banner()).toContain('Peer')
      const source = control(id)
      if (!source.disabled) await activate(source, key)
      await frames()
      expect(order()).toEqual(original)
      expect(banner()).toContain('Peer')
      expect(messages()).not.toContain(t.movedUp)
      expect(messages()).not.toContain(t.movedDown)
      expect(host.querySelector('[data-autosave-status]')?.getAttribute('data-autosave-status')).toBe('idle')
    })
    it(locale + ' ' + id + ' 拒绝移动后，用户已转向另一按钮，后续动画帧不应夺回焦点', async () => {
      await mount(locale, false)
      const source = control(id)
      if (!source.disabled) await activate(source, key)
      const next = Array.from(host.querySelectorAll<HTMLButtonElement>('[role=toolbar] button')).find((el) => !el.disabled)
      if (!next) throw Error('Missing toolbar control')
      next.focus()
      expect(document.activeElement === next).toBe(true)
      await frames()
      expect(order()).toEqual(original)
      expect(document.activeElement === next).toBe(true)
    })
    it(locale + ' ' + id + ' 确实重排后播报正确方向，焦点保留在同一仍可用的按钮', async () => {
      const messages = await mount(locale, true)
      const source = control(id)
      expect(source.disabled).toBe(false)
      await activate(source, key)
      await frames()
      expect(order()).toEqual(['hero', 'second', 'first', 'form'])
      expect(messages()).toContain(announcement)
      expect(control(id).disabled).toBe(false)
      expect(document.activeElement === control(id)).toBe(true)
      expect(host.querySelector('[data-autosave-status]')?.getAttribute('data-autosave-status')).toBe('dirty')
    })
  }
}

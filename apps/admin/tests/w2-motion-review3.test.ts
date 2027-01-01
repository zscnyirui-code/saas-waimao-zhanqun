// @vitest-environment happy-dom
// The second review of the motion of one section, in the editor: the panel says when a motion plays for buyers, a section
// that stores a motion it is no longer offered opens, saves and shows what it does, and a drag that starts in the short wait
// before something plays has no motion under it. Real Puck and real sections; Element.animate is recorded.
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { type Data, Puck } from '@puckeditor/core'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** The answer about the site's motion, held back until a test lets it go */
const site = vi.hoisted(() => ({ wait: null as Promise<void> | null, asked: 0 }))
vi.mock('@/app/editor/motion-actions', () => ({
  loadMotionAction: async () => {
    site.asked += 1
    await site.wait
    return { ok: true, state: { motion: null, canEdit: true } }
  },
  saveMotionAction: async () => ({ ok: true }),
}))

import { createEditorOverrides } from '@/editor/editor-overrides'
import { EditorWindowProvider, type EditorWindowState } from '@/editor/editor-window-context'
import en from '@/editor/motion-panel/en.json'
import zhCN from '@/editor/motion-panel/zh-CN.json'
import { buildPuckConfig } from '@/editor/puck-config'
import { fromPuckData } from '@/editor/puck-data'
import { sampleProps } from '@/editor/section-catalog'
import { SectionToolbar } from '@/editor/section-toolbar'

type Locale = 'en' | 'zh-CN'
type Block = { type: string; props: Record<string, unknown> }
const LOCALES = ['en', 'zh-CN'] as const
const ZONE = 'root:default-zone'
const SITE = '00000000-0000-4000-8000-0000000000aa'
const block = (type: string, id: string, extra: Record<string, unknown> = {}): Block => ({
  type,
  props: { ...sampleProps(FULL_BLOCK_REGISTRY.get(type) as never, 'en'), id, _v: 1, ...extra },
})
const PAGE = () => [block('RichText', 'words'), block('Faq', 'faq')]

let moves: { el: Element; cancelled: boolean }[] = []
let host: HTMLDivElement
let root: Root
let now: Data
const settle = (ms = 60) => act(() => new Promise((done) => setTimeout(done, ms)))

async function open(content: Block[], { locale = 'en', siteId = null }: { locale?: Locale; siteId?: string | null } = {}) {
  const config = buildPuckConfig(FULL_BLOCK_REGISTRY, { locale, contentLocale: 'en', requiredBlockIds: [], sampleContent: true })
  now = { root: { props: { title: 'Home' } }, content } as unknown as Data
  const state = {
    ...{ uiLocale: locale, contentLocale: 'en', canEdit: true, siteId, pageId: null, requiredBlockIds: [], tool: null, openTool: () => {} },
    ...{ insertPlace: 'sensible', openLibraryAt: () => {}, device: 'desktop', saveNow: async () => true, notify: () => {} },
  } as unknown as EditorWindowState
  const puck = h(Puck, {
    ...{ config, data: now, iframe: { enabled: false }, dnd: { enableDragHandle: true } },
    onChange: (data: Data) => {
      now = data
    },
    overrides: { ...createEditorOverrides({ locale, requiredBlockIds: [], registry: FULL_BLOCK_REGISTRY }), actionBar: SectionToolbar },
  } as never)
  await act(async () => root.render(h(EditorWindowProvider, { value: state } as never, puck)))
  await settle(150)
}
/** Without waiting: what is tested here happens inside the wait */
const dispatchNow = (...actions: object[]) =>
  act(async () => {
    const store = (window as unknown as { __PUCK_INTERNAL_DO_NOT_USE: { appStore: { getState: () => { dispatch: (action: unknown) => void } } } })
      .__PUCK_INTERNAL_DO_NOT_USE.appStore
    for (const action of actions) store.getState().dispatch(action)
  })
const dragging = (isDragging: boolean) => dispatchNow({ type: 'setUi', ui: { isDragging } })
const insert = (type: string, id: string, index: number) =>
  dispatchNow({ type: 'insert', componentType: type, destinationIndex: index, destinationZone: ZONE, id, recordHistory: true })
const pressNow = async (element: Element | null | undefined) => {
  if (!element) throw new Error('nothing to press')
  await act(async () => (element as HTMLElement).click())
}
const panel = (): HTMLElement => {
  const found = host.querySelector<HTMLElement>('[data-section-toolbar] [data-section-panel="motion"]')
  if (!found) throw new Error('no panel')
  return found
}
const openMotion = async (index: number) => {
  await dispatchNow({ type: 'setUi', ui: { itemSelector: { index, zone: ZONE } } })
  await settle()
  await pressNow(host.querySelector('[data-section-toolbar] [data-section-tool="motion"]'))
  await settle()
  moves = []
}
const options = () => [...panel().querySelectorAll<HTMLButtonElement>('[data-motion-option]')]
const option = (id: string) => options().find((button) => button.dataset.motionOption === id)
const pressed = () => options().flatMap((button) => (button.getAttribute('aria-pressed') === 'true' ? [button.dataset.motionOption] : []))
const onPage = () => moves.filter(({ el }) => el.closest('[data-editor-canvas]') && !el.closest('[data-section-toolbar]'))
const props = (index: number) => (now.content[index] as unknown as Block).props

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('matchMedia', (media: string) => ({
    ...{ matches: false, media, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} },
  }))
  site.wait = null
  site.asked = 0
  moves = []
  Element.prototype.animate = function (this: Element) {
    const move = { el: this, cancelled: false }
    moves.push(move)
    return {
      cancel() {
        move.cancelled = true
      },
      onfinish: null,
    } as unknown as Animation
  }
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  // Puck starts a 500 ms timer on mount and never clears it
  await settle(600)
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  Reflect.deleteProperty(Element.prototype, 'animate')
})

describe('the panel says when it plays', () => {
  const SAYS: Readonly<Record<Locale, readonly RegExp[]>> = {
    en: [/\bscrolls?\b/i, /\balready\b/i, /\bopens?\b/i, /\bstands? still\b|\bstays? still\b|\bdoes not move\b/i, /\bfirst section\b/i],
    'zh-CN': [/滚动|滑动|滚到|滑到/, /已经|已在/, /打开/, /不动|不会动|静止/, /第一段|第一个/],
  }
  const WORDS = /component|container|variant|preset|viewport|trigger|animate on|\bblock\b|\bslot\b|组件|容器|变体|区块|插槽|预设|视口|触发/i

  it.each(LOCALES)('%s: on scrolling to it; what is on screen already stands still, except in the first section', async (locale) => {
    await open(PAGE(), { locale })
    await openMotion(1)
    // the names of the choices are not the explanation
    const said = [...panel().querySelectorAll('p, span, small, div')]
      .filter((el) => !el.closest('button'))
      .map((el) => [...el.childNodes].map((node) => (node.nodeType === 3 ? node.textContent : '')).join(''))
      .join('\n')
    for (const what of SAYS[locale]) expect(said, String(what)).toMatch(what)
    expect(said).not.toMatch(WORDS)
  })

  it('both languages have the same texts, each in its own words', () => {
    const keys = (value: object): string[] =>
      Object.entries(value).flatMap(([key, item]) => (typeof item === 'object' ? keys(item).map((inner) => `${key}.${inner}`) : [key]))
    expect(keys(zhCN.section)).toEqual(keys(en.section))
    for (const [copy, locale] of [
      [en.section, 'en'],
      [zhCN.section, 'zh-CN'],
    ] as const) {
      const all = Object.values(copy).filter((text) => typeof text === 'string')
      for (const what of SAYS[locale])
        expect(
          all.some((text) => what.test(text)),
          `${locale} ${what}`,
        ).toBe(true)
    }
  })
})

describe('a bar that stores a motion it is no longer offered', () => {
  const bar = (motion: string) => block('Purchase', 'bar', { _variant: 'sticky-bar', _motion: motion })

  it.each(['fade-up', 'reveal-mask'])('%s: it opens, shows "as the website", which is what it does, and saves', async (motion) => {
    await open([block('RichText', 'words'), bar(motion)])
    await openMotion(1)
    expect(options().map((button) => button.dataset.motionOption)).toEqual(['site', 'none', 'page-transition'])
    expect(pressed()).toEqual(['site'])
    const saved = fromPuckData(now, FULL_BLOCK_REGISTRY)
    expect(saved.ok).toBe(true)
    expect(JSON.stringify(saved)).toContain('sticky-bar')
  })

  it('another choice takes its place, and "as the website" stores none', async () => {
    await open([block('RichText', 'words'), bar('fade-up')])
    await openMotion(1)
    await pressNow(option('page-transition'))
    await settle()
    expect(props(1)._motion).toBe('page-transition')
    expect(pressed()).toEqual(['page-transition'])
    await pressNow(option('site'))
    await settle()
    expect(props(1)).not.toHaveProperty('_motion')
    expect(pressed()).toEqual(['site'])
    expect(fromPuckData(now, FULL_BLOCK_REGISTRY).ok).toBe(true)
  })
})

describe('a drag that starts in the wait before something plays', () => {
  it('after a choice: nothing moves under it', async () => {
    await open(PAGE())
    await openMotion(0)
    await pressNow(option('fade-up'))
    expect(onPage(), 'the case that is tested: it has not begun').toEqual([])
    await dragging(true)
    await settle(300)
    expect(onPage()).toEqual([])
  })

  it('after "Play again": nothing moves under it', async () => {
    await open(PAGE())
    await openMotion(0)
    await pressNow(panel().querySelector('[data-motion-again]'))
    expect(onPage()).toEqual([])
    await dragging(true)
    await settle(300)
    expect(onPage()).toEqual([])
  })

  it('after a choice, while the motion of the site is still being fetched', async () => {
    let answer = () => {}
    site.wait = new Promise((done) => {
      answer = done
    })
    await open(PAGE(), { siteId: SITE })
    await openMotion(0)
    await pressNow(option('fade-up'))
    await settle(150)
    expect(onPage()).toEqual([])
    await dragging(true)
    answer()
    await settle(300)
    expect(onPage()).toEqual([])
  })

  it('a section that has just arrived, while the motion of the site is still being fetched', async () => {
    await open(PAGE(), { siteId: SITE })
    let answer = () => {}
    site.wait = new Promise((done) => {
      answer = done
    })
    const before = site.asked
    await insert('Faq', 'new-faq', 1)
    await settle(200)
    expect(site.asked, 'the case that is tested: it waits for the answer').toBeGreaterThan(before)
    expect(onPage()).toEqual([])
    await dragging(true)
    answer()
    await settle(300)
    expect(onPage()).toEqual([])
  })

  it('without a drag all of these play', async () => {
    await open(PAGE(), { siteId: SITE })
    await insert('Faq', 'new-faq', 1)
    await settle(300)
    expect(onPage().length).toBeGreaterThan(0)
    await openMotion(0)
    await pressNow(option('fade-up'))
    await settle(200)
    expect(onPage().length).toBeGreaterThan(0)
    moves = []
    await pressNow(panel().querySelector('[data-motion-again]'))
    await settle(200)
    expect(onPage().length).toBeGreaterThan(0)
  })
})

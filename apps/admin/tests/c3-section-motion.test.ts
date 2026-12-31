// @vitest-environment happy-dom
// The Motion button of the bar on a section: pictures that play while they are pointed at, one press that is stored and
// plays at once on that section only, one step of undo. A section that arrives on the page plays once by itself. Nothing
// plays while someone types or drags, nor on a device that asks for less motion. Real Puck and real sections; happy-dom
// has no layout and no animations, so Element.animate is recorded here. How it looks is measured in a browser.
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import * as motionLayer from '@platform/renderer/motion-layer'
import { DEFAULT_SITE_MOTION, type SiteMotion } from '@platform/sitespec'
import { type Data, Puck } from '@puckeditor/core'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const site = vi.hoisted(() => ({ motion: null as unknown }))
vi.mock('@/app/editor/motion-actions', () => ({
  loadMotionAction: async () => ({ ok: true, state: { motion: site.motion, canEdit: true } }),
  saveMotionAction: async () => ({ ok: true }),
}))

import { createEditorOverrides } from '@/editor/editor-overrides'
import { EditorWindowProvider, type EditorWindowState } from '@/editor/editor-window-context'
import { MotionPanel } from '@/editor/motion-panel'
import { buildPuckConfig } from '@/editor/puck-config'
import { fromPuckData } from '@/editor/puck-data'
import { sampleProps, sectionName } from '@/editor/section-catalog'
import { SectionToolbar } from '@/editor/section-toolbar'

type Props = Record<string, unknown>
type Block = { type: string; props: Props }
type Locale = 'en' | 'zh-CN'
const { offeredMotions } = motionLayer as unknown as { offeredMotions: (type: string, look: string | undefined, props: Props) => readonly string[] }
const block = (type: string, id: string, extra: Props = {}): Block => ({
  type,
  props: { ...sampleProps(FULL_BLOCK_REGISTRY.get(type) as never, 'en'), id, _v: 1, ...extra },
})
const PAGE = () => [block('CustomerLogos', 'logos'), block('RichText', 'words'), block('ProductGrid', 'goods')]
const SITE = '00000000-0000-4000-8000-0000000000aa'
const ZONE = 'root:default-zone'

interface Move {
  el: Element
  duration: unknown
  cancelled: boolean
  onfinish: (() => void) | null
  cancel(): void
}
let moves: Move[] = []
let host: HTMLDivElement
let root: Root
let now: Data
const settle = (ms = 60) => act(() => new Promise((done) => setTimeout(done, ms)))
const lessMotion = (on: boolean) =>
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('prefers-reduced-motion') ? query.includes('reduce') === on : false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  }))

interface Opened {
  locale?: Locale
  canEdit?: boolean
  siteId?: string | null
  panel?: boolean
}
async function open(content: Block[], { locale = 'en', canEdit = true, siteId = null, panel = false }: Opened = {}) {
  const config = buildPuckConfig(FULL_BLOCK_REGISTRY, { locale, contentLocale: 'en', requiredBlockIds: [], sampleContent: true })
  now = { root: { props: { title: 'Home' } }, content } as unknown as Data
  const state = {
    ...{ uiLocale: locale, contentLocale: 'en', canEdit, siteId, pageId: null, requiredBlockIds: [], tool: null, openTool: () => {} },
    ...{ insertPlace: 'sensible', openLibraryAt: () => {}, device: 'desktop', saveNow: async () => true, notify: () => {} },
  } as unknown as EditorWindowState
  const puck = h(Puck, {
    ...{ config, data: now, iframe: { enabled: false }, dnd: { enableDragHandle: true } },
    onChange: (data: Data) => {
      now = data
    },
    overrides: { ...createEditorOverrides({ locale, requiredBlockIds: [], registry: FULL_BLOCK_REGISTRY }), actionBar: SectionToolbar },
  } as never)
  const side = panel ? h(MotionPanel, { key: 'panel', uiLocale: locale, canEdit, siteId }) : null
  await act(async () => root.render(h(EditorWindowProvider, { value: state } as never, puck, side)))
  await settle(150)
}
const store = () =>
  (
    window as unknown as {
      __PUCK_INTERNAL_DO_NOT_USE: { appStore: { getState: () => { dispatch: (a: unknown) => void; history: { back: () => void; hasPast: () => boolean } } } }
    }
  ).__PUCK_INTERNAL_DO_NOT_USE.appStore.getState()
const dispatch = async (...actions: object[]) => {
  await act(async () => {
    for (const action of actions) store().dispatch(action)
  })
  await settle()
}
const select = (index: number) => dispatch({ type: 'setUi', ui: { itemSelector: { index, zone: ZONE } } })
/** What Puck does when a section is dropped on the page, and what a press in the library does */
const insert = (type: string, id: string, index: number) =>
  dispatch(
    { type: 'insert', componentType: type, destinationIndex: index, destinationZone: ZONE, id, recordHistory: true },
    { type: 'setUi', ui: { itemSelector: { index, zone: ZONE } } },
  )
const at = (index: number) => (now.content[index] as unknown as Block).props
const press = async (element: Element | null | undefined) => {
  if (!element) throw new Error('nothing to press')
  await act(async () => (element as HTMLElement).click())
  await settle()
}
const bar = () => host.querySelector<HTMLElement>('[data-section-toolbar]')
const tool = () => bar()?.querySelector<HTMLButtonElement>('[data-section-tool="motion"]') ?? null
const panel = () => bar()?.querySelector<HTMLElement>('[data-section-panel="motion"]') ?? null
const options = () => [...(panel()?.querySelectorAll<HTMLButtonElement>('[data-motion-option]') ?? [])]
const option = (id: string) => options().find((button) => button.dataset.motionOption === id)
const chosen = () =>
  options()
    .filter((button) => button.getAttribute('aria-pressed') === 'true')
    .map((button) => button.dataset.motionOption)
const again = () => panel()?.querySelector<HTMLButtonElement>('[data-motion-again]') ?? null
const section = (id: string) => host.querySelector<HTMLElement>(`[data-editor-canvas] [data-puck-component="${id}"]`) as HTMLElement
/** What was moved on the page being edited since `moves` was emptied; the bar lies over the page and does not count */
const onPage = () => moves.filter(({ el }) => el.closest('[data-editor-canvas]') && !el.closest('[data-section-toolbar]'))
const onSection = (id: string) => onPage().filter(({ el }) => section(id).contains(el))
const openMotion = async (index: number) => {
  await select(index)
  await press(tool())
  moves = []
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  lessMotion(false)
  site.motion = DEFAULT_SITE_MOTION
  moves = []
  Element.prototype.animate = function (this: Element, _frames, timing) {
    const move: Move = {
      ...{ el: this, duration: typeof timing === 'object' ? timing.duration : timing, cancelled: false, onfinish: null },
      cancel() {
        move.cancelled = true
      },
    }
    moves.push(move)
    return move as unknown as Animation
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

describe('the choices', () => {
  it('begin with "as the site", then standing still, then what this section can do, with the one in use marked', async () => {
    await open([...PAGE(), block('Hero', 'hero', { _motion: 'fade-up' })])
    for (const [index, type] of ['CustomerLogos', 'RichText', 'ProductGrid', 'Hero'].entries()) {
      await openMotion(index)
      const { _variant: look, ...props } = at(index) as Props & { _variant?: string }
      const offered = offeredMotions(type, look ?? FULL_BLOCK_REGISTRY.get(type)?.variants?.[0], props)
      expect(options().map((button) => button.dataset.motionOption)).toEqual(['site', 'none', ...offered])
      expect(chosen(), type).toEqual([type === 'Hero' ? 'fade-up' : 'site'])
      expect(tool()?.getAttribute('aria-expanded')).toBe('true')
      await press(tool())
    }
  })

  it('a stored choice that cannot work here is shown as "as the site", which is what it does', async () => {
    await open([block('RichText', 'words', { _motion: 'marquee' })])
    await openMotion(0)
    expect(option('marquee')).toBeUndefined()
    expect(chosen()).toEqual(['site'])
  })

  it.each(['en', 'zh-CN'] as const)('%s: each has a name in plain words', async (locale) => {
    await open(PAGE(), { locale })
    await openMotion(2)
    const names = options().map((button) => (button.getAttribute('aria-label') ?? button.textContent ?? '').trim())
    expect(names.length).toBeGreaterThanOrEqual(6)
    expect(new Set(names).size).toBe(names.length)
    const words = [tool()?.getAttribute('aria-label'), tool()?.textContent, panel()?.textContent, ...names].join(' ')
    expect(words).not.toMatch(/component|container|variant|preset|\bblock\b|\bslot\b|marquee|parallax|stagger|reveal-mask|组件|容器|变体|区块|插槽|预设|视差/i)
    for (const name of names) expect(name).toMatch(locale === 'zh-CN' ? /[\u4e00-\u9fff]/ : /^[^\u4e00-\u9fff]+$/)
    expect(tool()?.getAttribute('aria-label')).toMatch(locale === 'zh-CN' ? /[\u4e00-\u9fff]/ : /motion/i)
  })

  it('a picture plays while it is pointed at or has the focus, and the page stays still', async () => {
    await open(PAGE())
    await openMotion(0)
    for (const id of ['fade-up', 'stagger', 'marquee']) {
      const button = option(id) as HTMLButtonElement
      for (const [start, stop] of [
        [
          () => button.dispatchEvent(new PointerEvent('pointerover', { bubbles: true })),
          () => button.dispatchEvent(new PointerEvent('pointerout', { bubbles: true })),
        ],
        [() => button.focus(), () => button.blur()],
      ] as const) {
        moves = []
        await act(async () => start())
        const inPicture = moves.filter(({ el }) => button.contains(el))
        expect(inPicture.length, id).toBeGreaterThan(0)
        await act(async () => stop())
        expect(
          inPicture.every(({ cancelled }) => cancelled),
          id,
        ).toBe(true)
        expect(onPage()).toEqual([])
      }
    }
  })

  it('says that another section carries the change of pages already, on every section but that one', async () => {
    const page = () => [block('RichText', 'words', { _motion: 'page-transition' }), block('Faq', 'faq')]
    for (const locale of ['en', 'zh-CN'] as const) {
      await open(page(), { locale })
      await openMotion(0)
      expect(chosen()).toEqual(['page-transition'])
      expect(panel()?.querySelector('[data-motion-taken]')).toBeNull()
      await openMotion(1)
      expect(panel()?.querySelector('[data-motion-taken]')?.textContent).toContain(sectionName('RichText', locale))
      await act(async () => root.unmount())
      root = createRoot(host)
    }
  })
})

describe('choosing', () => {
  it('stores the choice, plays it at once on that section only, and "as the site" stores nothing', async () => {
    await open(PAGE())
    await openMotion(0)
    await press(option('marquee'))
    expect(at(0)._motion).toBe('marquee')
    expect([at(1)._motion, at(2)._motion]).toEqual([undefined, undefined])
    expect(chosen()).toEqual(['marquee'])
    expect(onSection('logos').length).toBeGreaterThan(0)
    expect(onPage()).toHaveLength(onSection('logos').length)
    // another one takes its place
    const before = [...moves]
    moves = []
    await press(option('fade-up'))
    expect(at(0)._motion).toBe('fade-up')
    expect(before.filter(({ el }) => section('logos').contains(el)).every(({ cancelled }) => cancelled)).toBe(true)
    expect(onSection('logos').length).toBeGreaterThan(0)
    await press(option('site'))
    expect(at(0)).not.toHaveProperty('_motion')
    expect(chosen()).toEqual(['site'])
    const saved = fromPuckData(now, FULL_BLOCK_REGISTRY)
    expect(saved.ok).toBe(true)
  })

  it('standing still is stored, stops what plays, and offers nothing to play again', async () => {
    await open(PAGE())
    await openMotion(0)
    await press(option('marquee'))
    const running = onSection('logos')
    moves = []
    await press(option('none'))
    expect(at(0)._motion).toBe('none')
    expect(running.length).toBeGreaterThan(0)
    expect(running.every(({ cancelled }) => cancelled)).toBe(true)
    expect(onPage()).toEqual([])
    expect(again()).toBeNull()
  })

  it('is one step of undo, and changes nothing else', async () => {
    await open([block('RichText', 'words', { _style: { space: 'large' } }), block('Faq', 'faq')])
    const before = structuredClone(at(0))
    await openMotion(0)
    await settle(350)
    expect(store().history.hasPast()).toBe(false)
    await press(option('reveal-mask'))
    await settle(350)
    expect(at(0)).toEqual({ ...before, _motion: 'reveal-mask' })
    await act(async () => store().history.back())
    await settle()
    expect(at(0)).toEqual(before)
    expect(store().history.hasPast()).toBe(false)
  })

  it('plays again when asked, in the theme and at the speed of the site', async () => {
    site.motion = { theme: 'premium', enabled: true, speed: 'slow' } satisfies SiteMotion
    await open(PAGE(), { siteId: SITE })
    await openMotion(1)
    await press(option('fade-up'))
    moves = []
    await press(again())
    expect(onSection('words').map(({ duration }) => duration)).toContain(1500)
    expect(at(1)._motion).toBe('fade-up')
    expect(again()?.textContent?.trim()).toBeTruthy()
  })

  it('a site that switched animation off stands still, and the panel says so', async () => {
    site.motion = { ...DEFAULT_SITE_MOTION, enabled: false }
    await open(PAGE(), { siteId: SITE })
    await openMotion(1)
    expect(panel()?.querySelector('[data-motion-off]')?.textContent?.trim()).toBeTruthy()
    await press(option('fade-up'))
    expect(at(1)._motion).toBe('fade-up')
    expect(onPage()).toEqual([])
    expect(again()).toBeNull()
  })

  it('"Play again" for the whole page leaves out a section that stands still', async () => {
    await open([block('RichText', 'words', { _motion: 'none' }), block('Faq', 'faq')], { siteId: SITE, panel: true })
    moves = []
    await press(host.querySelector('[data-motion-panel] [data-motion-play]'))
    expect(onSection('faq').length).toBeGreaterThan(0)
    expect(onSection('words')).toEqual([])
  })
})

describe('a section that arrives', () => {
  it('plays once, by itself, and the page that was there does not', async () => {
    await open(PAGE())
    await settle(300)
    expect(onPage(), 'opening the editor plays nothing').toEqual([])
    await insert('Faq', 'new-faq', 1)
    await settle(300)
    const first = onSection('new-faq').length
    expect(first).toBeGreaterThan(0)
    expect(onPage()).toHaveLength(first)
    // neither time, nor selecting another section and coming back, nor changing its words plays it again
    await select(0)
    await select(1)
    await dispatch({ type: 'replace', destinationIndex: 1, destinationZone: ZONE, data: { type: 'Faq', props: { ...at(1), title: 'Asked often' } } })
    await settle(1_200)
    expect(at(1).title).toBe('Asked often')
    expect(onPage()).toHaveLength(first)
  })

  it('does not play while something is dragged, and plays when it has been dropped', async () => {
    await open(PAGE())
    await dispatch({ type: 'setUi', ui: { isDragging: true } })
    await insert('Faq', 'new-faq', 1)
    await settle(300)
    expect(onPage()).toEqual([])
    await dispatch({ type: 'setUi', ui: { isDragging: false } })
    await settle(300)
    expect(onSection('new-faq').length).toBeGreaterThan(0)
  })

  it('stands still when its site does', async () => {
    site.motion = { ...DEFAULT_SITE_MOTION, enabled: false }
    await open(PAGE(), { siteId: SITE })
    await insert('Faq', 'new-faq', 1)
    await settle(300)
    expect(onPage()).toEqual([])
  })
})

describe('nothing moves under someone’s hands', () => {
  it('typing in a section stops what plays, and the words do not start it again', async () => {
    await open(PAGE())
    await openMotion(1)
    await press(option('fade-up'))
    const running = onSection('words')
    expect(running.length).toBeGreaterThan(0)
    const typing = document.createElement('span')
    typing.setAttribute('contenteditable', 'plaintext-only')
    typing.setAttribute('data-ec-typing', '')
    typing.tabIndex = 0
    section('words').append(typing)
    await act(async () => typing.focus())
    expect(running.every(({ cancelled }) => cancelled)).toBe(true)
    moves = []
    typing.remove()
    await dispatch({ type: 'replace', destinationIndex: 1, destinationZone: ZONE, data: { type: 'RichText', props: { ...at(1), width: 'wide' } } })
    await settle(400)
    expect(onPage()).toEqual([])
  })

  it('dragging stops what plays', async () => {
    await open(PAGE())
    await openMotion(1)
    await press(option('fade-up'))
    const running = onSection('words')
    expect(running.length).toBeGreaterThan(0)
    await dispatch({ type: 'setUi', ui: { isDragging: true } })
    expect(running.every(({ cancelled }) => cancelled)).toBe(true)
  })

  it('a device that asks for less motion sees none: not on the page, not in the pictures, and the panel says so', async () => {
    lessMotion(true)
    await open(PAGE())
    await openMotion(0)
    await act(async () => option('fade-up')?.focus())
    await press(option('fade-up'))
    // the choice itself still works
    expect(at(0)._motion).toBe('fade-up')
    await insert('Faq', 'new-faq', 1)
    await settle(300)
    expect(moves).toEqual([])
    await openMotion(0)
    expect(again()).toBeNull()
    expect(panel()?.querySelector('[data-motion-less]')?.textContent?.trim()).toBeTruthy()
  })

  it('someone who may only look has no such button, and nothing plays', async () => {
    await open(PAGE())
    await select(0)
    expect(tool()).not.toBeNull()
    await act(async () => root.unmount())
    root = createRoot(host)
    moves = []
    await open(PAGE(), { canEdit: false })
    await select(0)
    expect(tool()).toBeNull()
    expect(panel()).toBeNull()
    expect(moves).toEqual([])
  })
})

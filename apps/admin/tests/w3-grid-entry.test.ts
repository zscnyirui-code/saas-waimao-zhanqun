// @vitest-environment happy-dom
// Finding the grid in the library: what it is called, where it is listed, and a search over the cards. Real Puck, real
// sections. happy-dom has no layout, so sizes on screen and a real keyboard are in e2e/editor-tile-grid.spec.ts.
// The words, the pictures and the size a fresh grid starts with are not asked for here: a locked test holds them
// (w2-demos-review2-photos.test.ts, "a section put on a page from the library starts with the same words and drawings").
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { type Config, type Data, Puck } from '@puckeditor/core'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/app/editor/catalog-choices-action', () => ({ loadCatalogChoicesAction: async () => null }))
vi.mock('@/app/editor/saved-combinations-action', () => ({ listCombinationsAction: async () => ({ ok: true, combinations: [] }) }))

import { EditorWindowProvider } from '@/editor/editor-window-context'
import { buildPuckConfig } from '@/editor/puck-config'
import { SECTION_CATEGORIES, SECTION_TYPES, sectionCategory, sectionName } from '@/editor/section-catalog'
import { SectionAddPanel } from '@/editor/section-library'

type Locale = 'en' | 'zh-CN'
type Block = { type: string; props: Record<string, unknown> }

let host: HTMLDivElement
let root: Root
const notify = vi.fn()
const settle = (ms = 80) => act(async () => new Promise((done) => setTimeout(done, ms)))
const store = () =>
  (
    window as unknown as {
      __PUCK_INTERNAL_DO_NOT_USE: { appStore: { getState: () => { dispatch: (action: unknown) => void; state: { data: { content: Block[] } } } } }
    }
  ).__PUCK_INTERNAL_DO_NOT_USE.appStore.getState()
const types = () => store().state.data.content.map((block) => block.type)
const heading = (id: string): Block => ({ type: 'Heading', props: { id, _v: 1, text: `Words of ${id}`, level: 'h2', align: 'start' } })

async function open({ locale = 'en', canEdit = true }: { locale?: Locale; canEdit?: boolean } = {}) {
  const props = { uiLocale: locale, contentLocale: 'en', canEdit, siteId: null, pageId: null, requiredBlockIds: [] } as const
  const value = {
    ...props,
    tool: 'add',
    openTool: () => {},
    insertPlace: 'sensible',
    openLibraryAt: () => {},
    device: 'desktop',
    saveNow: async () => true,
    notify,
  }
  const config: Config = buildPuckConfig(FULL_BLOCK_REGISTRY, { locale, contentLocale: 'en', requiredBlockIds: [], sampleContent: true })
  const data = { root: { props: { title: 'Home' } }, content: [heading('first'), heading('second')] } as unknown as Data
  root = createRoot(host)
  await act(async () =>
    root.render(h(EditorWindowProvider, { value } as never, h(Puck, { config, data, iframe: { enabled: false } } as never, h(SectionAddPanel, props)))),
  )
  await settle()
}
const library = () => {
  const found = host.querySelector<HTMLElement>('[data-section-library]')
  if (!found) throw new Error('no library')
  return found
}
/** The types of the cards on screen, in their order. Puck keeps a second, hidden copy of each, which has no type. */
const cards = () =>
  [...library().querySelectorAll<HTMLElement>('[data-section-card]')].filter((el) => !el.closest('[hidden]')).map((el) => el.dataset.sectionCard ?? '')
const press = async (element: Element | null | undefined) => {
  if (!element) throw new Error('nothing to press')
  await act(async () => (element as HTMLElement).click())
  await settle()
}

const searchBox = (): HTMLInputElement => {
  const boxes = [...library().querySelectorAll<HTMLInputElement>('input')].filter((el) => ['search', 'text'].includes(el.type))
  const [box, more] = boxes
  if (!box || more) throw new Error(`${boxes.length} search boxes in the library instead of one`)
  return box
}
/** The name a screen reader gives a field; a placeholder is none */
const nameOf = (input: HTMLInputElement): string => {
  const by = (input.getAttribute('aria-labelledby') ?? '').split(/\s+/).filter(Boolean)
  const words = by.map((id) => document.getElementById(id)?.textContent ?? '').join(' ')
  const label = input.closest('label') ?? (input.id ? document.querySelector(`label[for="${CSS.escape(input.id)}"]`) : null)
  return (words || input.getAttribute('aria-label') || label?.textContent || '').trim()
}
const search = async (words: string) => {
  const box = searchBox()
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(box, words)
    box.dispatchEvent(new Event('input', { bubbles: true }))
  })
  // room for a search that waits for a pause in typing
  await settle(450)
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  // the popular strip asks for one; without a layout it has nothing to say
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
      takeRecords = () => []
    },
  )
  ;(window as unknown as { happyDOM: { setViewport: (size: object) => void } }).happyDOM.setViewport({ width: 1440, height: 900 })
  notify.mockClear()
  host = document.body.appendChild(document.createElement('div'))
})
afterEach(async () => {
  // Puck starts a 500 ms timer on mount and never clears it
  await settle(600)
  await act(async () => root?.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

describe('1. the grid is called what it is, and stands where it is seen', () => {
  it('is the "Tile grid", first in its category, and the category speaks of a grid', () => {
    expect.soft(sectionName('Grid', 'en')).toBe('Tile grid')
    expect.soft(sectionName('Grid', 'zh-CN')).toBe('拼图网格')
    const here = SECTION_TYPES.filter((type) => sectionCategory(type) === sectionCategory('Grid'))
    expect.soft(here[0]).toBe('Grid')
    const [, en, zh] = SECTION_CATEGORIES.find(([id]) => id === sectionCategory('Grid')) ?? []
    expect.soft(en).toBe('Grid and layout')
    expect.soft(zh).toBe('网格与布局')
    // the neighbours are still there
    expect(here.toSorted()).toEqual(['Columns', 'Divider', 'Grid', 'Section', 'Spacer'])
  })

  it.each([
    ['en', 'Tile grid', 'Grid and layout', 'Add Tile grid'],
    ['zh-CN', '拼图网格', '网格与布局', '加入拼图网格'],
  ] as const)('is on its card under those words (%s)', async (locale, name, category, label) => {
    await open({ locale })
    const chip = library().querySelector(`[data-section-category="${sectionCategory('Grid')}"]`)
    expect.soft(chip?.textContent).toBe(category)
    await press(chip)
    expect.soft(cards()[0]).toBe('Grid')
    const card = library().querySelector('[data-section-card="Grid"] [role="button"]')
    expect.soft(card?.textContent).toContain(name)
    expect(card?.getAttribute('aria-label')).toBe(label)
  })

  it.each([
    ['en', 'Tile grid'],
    ['zh-CN', '拼图网格'],
  ] as const)('is one of the popular sections, and a press there adds one (%s)', async (locale, name) => {
    await open({ locale })
    const quick = host.querySelector('[data-quick-add-carousel] [data-quick-add="Grid"]')
    expect(quick, 'the grid in the popular strip').not.toBeNull()
    expect(quick?.textContent?.trim()).toBe(name)
    await press(quick)
    expect(types().filter((type) => type === 'Grid')).toHaveLength(1)
    expect(types()).toHaveLength(3)
  })
})

describe('2. a search in the library', () => {
  const ASKED = ['grid', 'bento', 'tiles', 'mosaic', '网格', '九宫格', '宫格', '拼图'] as const

  it.each([
    ['en', /search|find/i],
    ['zh-CN', /搜|找/],
  ] as const)('has a box with a name, large enough for a finger (%s)', async (locale, name) => {
    await open({ locale })
    const box = searchBox()
    expect(nameOf(box)).toMatch(name)
    expect(box.tabIndex).toBeGreaterThanOrEqual(0)
    expect(box.disabled || box.readOnly).toBe(false)
    expect(box.className).toMatch(/(?:^|\s)(?:min-)?h-(?:1[1-9]|\[(?:4[4-9]|[5-9]\d)px\])!?(?:\s|$)/)
    expect(box.className).not.toMatch(/outline-none/)
  })

  it.each([
    ['en', 'Questions and ANSWERS', 'Faq'],
    ['en', '  pop-up  ', 'OverlayPanel'],
    ['zh-CN', '弹出', 'OverlayPanel'],
    ['zh-CN', '常见问题', 'Faq'],
  ] as const)('%s: "%s" leaves the card of that name', async (locale, words, type) => {
    await open({ locale })
    await search(words)
    expect(cards()).toContain(type)
    expect(cards().length).toBeLessThanOrEqual(3)
    expect(cards()).not.toContain('Spacer')
  })

  it.each(['en', 'zh-CN'] as const)('finds the grid by every word people have for it (%s)', async (locale) => {
    await open({ locale })
    for (const words of ASKED) {
      await search(words)
      expect.soft(cards(), words).toContain('Grid')
      // a search that leaves everything standing finds nothing
      expect.soft(cards().length, words).toBeLessThan(15)
    }
    await search('BENTO')
    expect(cards()).toContain('Grid')
  })

  it('looks in the whole library, also while one kind is shown', async () => {
    await open()
    await press(library().querySelector('[data-section-category="products"]'))
    expect(cards()).not.toContain('Grid')
    await search('bento')
    expect(cards()).toContain('Grid')
  })

  it.each([
    ['en', /\b(?:no|nothing|none)\b/i],
    ['zh-CN', /没有|找不到|未找到/],
  ] as const)('says in words when nothing is found, and brings every card back once cleared (%s)', async (locale, none) => {
    await open({ locale })
    const all = cards()
    expect(all.toSorted()).toEqual(SECTION_TYPES.toSorted())
    expect(library().textContent).not.toMatch(none)
    await search('zzqxv')
    expect(cards()).toEqual([])
    expect(library().textContent).toMatch(none)
    await search('')
    expect(cards()).toEqual(all)
    expect(library().textContent).not.toMatch(none)
  })

  it('a card that was found is added with a click, like any other', async () => {
    await open()
    await search('mosaic')
    await press(library().querySelector('[data-section-card="Grid"] [role="button"]'))
    expect(types().filter((type) => type === 'Grid')).toHaveLength(1)
  })

  it('the keys that correct the search do not delete the selected section', async () => {
    await open()
    await act(async () => store().dispatch({ type: 'setUi', ui: { itemSelector: { index: 0, zone: 'root:default-zone' } } }))
    await settle()
    const box = searchBox()
    await act(async () => box.focus())
    expect(document.activeElement).toBe(box)
    for (const key of ['Backspace', 'Delete'])
      await act(async () => void box.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, bubbles: true, cancelable: true })))
    await settle()
    expect(types()).toEqual(['Heading', 'Heading'])
  })
})

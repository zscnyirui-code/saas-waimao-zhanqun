// @vitest-environment happy-dom
// Finding the grid in the library: what it is called, where it is listed, and a search over the cards. Real Puck, real
// sections. happy-dom has no layout, so sizes on screen and a real keyboard are in e2e/editor-tile-grid.spec.ts.
// The words, the pictures and the size a fresh grid starts with are not asked for here: a locked test holds them
// (w2-demos-review2-photos.test.ts, "a section put on a page from the library starts with the same words and drawings").
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { type Config, type Data, Puck } from '@puckeditor/core'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/app/editor/catalog-choices-action', () => ({ loadCatalogChoicesAction: async () => null }))
vi.mock('@/app/editor/saved-combinations-action', () => ({ listCombinationsAction: async () => ({ ok: true, combinations: [] }) }))

import { EditorWindowProvider, type InsertPlace } from '@/editor/editor-window-context'
import { buildPuckConfig } from '@/editor/puck-config'
import { SECTION_CATEGORIES, SECTION_TYPES, sectionCategory, sectionName } from '@/editor/section-catalog'
import { SectionAddPanel } from '@/editor/section-library'

type Locale = 'en' | 'zh-CN'
type Block = { type: string; props: Record<string, unknown> }
type Content = readonly Block[]

// The clock of the editor runs fast here: every wait below is as long as it says for every timer of Puck and of the editor,
// in the same order, and about a tenth of it for the run. What is no timer (React, promises) takes the time it takes.
const realInterval = globalThis.setInterval
const stopReal = globalThis.clearInterval
let clock: ReturnType<typeof setInterval>
beforeAll(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
  clock = realInterval(() => vi.advanceTimersByTime(10), 1)
})
afterAll(() => {
  stopReal(clock)
  vi.useRealTimers()
})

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

interface Opened {
  locale?: Locale
  canEdit?: boolean
  blocks?: Content
  place?: InsertPlace
}
async function open({ locale = 'en', canEdit = true, blocks = [heading('first'), heading('second')], place = 'sensible' }: Opened = {}) {
  const props = { uiLocale: locale, contentLocale: 'en', canEdit, siteId: null, pageId: null, requiredBlockIds: [] } as const
  const value = {
    ...props,
    tool: 'add',
    openTool: () => {},
    insertPlace: place,
    openLibraryAt: () => {},
    device: 'desktop',
    saveNow: async () => true,
    notify,
  }
  const config: Config = buildPuckConfig(FULL_BLOCK_REGISTRY, { locale, contentLocale: 'en', requiredBlockIds: [], sampleContent: true })
  const data = { root: { props: { title: 'Home' } }, content: blocks } as unknown as Data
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

describe('2b. the right card for the words people use', () => {
  const PICTURES = ['ProductGallery', 'FactoryGallery', 'Grid'] as const
  const WORDS: Readonly<Record<string, readonly string[]>> = {
    image: ['Image'],
    photo: ['Image'],
    photos: ['Image'],
    gallery: PICTURES,
    collage: ['Grid'],
    mosaic: ['Grid'],
    'several in a row': ['Grid'],
    testimonial: ['Testimonials'],
    testimonials: ['Testimonials'],
    review: ['Testimonials'],
    map: ['StaticMap'],
    price: ['Pricing'],
    格子: ['Grid'],
    多个并排: ['Grid'],
    图片: ['Image'],
    画廊: PICTURES,
    评价: ['Testimonials'],
    地图: ['StaticMap'],
    价格: ['Pricing'],
    // one letter wrong, or two that changed places
    gird: ['Grid'],
    galery: PICTURES,
    // an accent that is not there, and the letters of a Chinese keyboard in full width
    grïd: ['Grid'],
    galléry: PICTURES,
    ｇｒｉｄ: ['Grid'],
    ＦＡＱ: ['Faq'],
  }
  const NONE = /\b(?:no|nothing|none)\b|没有|找不到|未找到/i

  it.each(Object.entries(WORDS))('"%s"', async (words, wanted) => {
    await open({ locale: /[\u4e00-\u9fff]/.test(words) ? 'zh-CN' : 'en' })
    await search(words)
    expect(cards().filter((type) => wanted.includes(type)).length, `one of ${wanted} among ${cards()}`).toBeGreaterThan(0)
    // everything that is left is no answer
    expect(cards().length).toBeLessThan(15)
    expect(cards()).not.toContain('Spacer')
  })

  it.each(['zzqxv', 'qwrtz', 'xkcdq', 'blorf', '囧囧'])('"%s" means nothing and finds nothing', async (words) => {
    await open()
    await search(words)
    expect(cards()).toEqual([])
    expect(library().textContent).toMatch(NONE)
  })

  it('says nothing about "nothing found" while Chinese is being composed, and searches once it is', async () => {
    await open({ locale: 'zh-CN' })
    const box = searchBox()
    /** What a browser sends: the letters stand in the box while they are composed, and no input follows the end */
    const compose = async (words: string, composed: boolean) => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(box, words)
        box.dispatchEvent(new InputEvent('input', { bubbles: true, data: words, inputType: 'insertCompositionText', isComposing: true }))
        if (composed) box.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: words }))
      })
      await settle(450)
    }
    const typeChinese = async (letters: readonly string[], words: string) => {
      await act(async () => {
        box.focus()
        box.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
      })
      for (const typed of letters) {
        await compose(typed, false)
        expect(library().textContent, `while "${typed}" is composed`).not.toMatch(NONE)
        expect(box.value).toBe(typed)
      }
      await compose(words, true)
    }
    await typeChinese(['w', 'wang', "wang'ge"], '网格')
    expect(cards()).toContain('Grid')
    expect(cards().length).toBeLessThan(15)
    await typeChinese(['jiong', "jiong'jiong"], '囧囧')
    expect(cards()).toEqual([])
    expect(library().textContent).toMatch(NONE)
  })
})

describe('6b. where a click in the library puts a section while a tile is selected', () => {
  const grid = (): Block => ({ type: 'Grid', props: { id: 'g', _v: 1, columns: 3, gap: 'md', items: [heading('a'), heading('b'), heading('c')] } })
  const area = (id: string, ...children: Block[]): Block => ({
    type: 'Section',
    props: { ...FULL_BLOCK_REGISTRY.get('Section')?.defaults, id, _v: 1, children },
  })
  const pageIds = () => store().state.data.content.map((block) => String(block.props.id))
  const tiles = (blocks: Content = store().state.data.content): string[] =>
    blocks.flatMap(({ type, props }) =>
      type === 'Grid' && props.id === 'g' ? (props.items as Block[]).map((tile) => String(tile.props.id)) : tiles((props.children ?? []) as Block[]),
    )
  const openOnTile = async (options: Opened = {}) => {
    await open({ blocks: [grid(), heading('first'), heading('second')], ...options })
    await act(async () => store().dispatch({ type: 'setUi', ui: { itemSelector: { index: 1, zone: 'g:items' } } }))
    await settle()
    notify.mockClear()
  }
  const fromLibrary = (type: string) => press(library().querySelector(`[data-section-card="${type}"] [role="button"]`))
  const fromStrip = (type: string) => press(host.querySelector(`[data-quick-add="${type}"]`))
  const GRID_WORD: Record<Locale, RegExp> = { en: /\bgrid\b/i, 'zh-CN': /网格/ }
  const said = () => {
    expect(notify).toHaveBeenCalledTimes(1)
    const [words, tone] = notify.mock.calls[0] as [string, string]
    expect(tone).toBe('success')
    return words
  }

  it.each([
    ...['Grid', 'InquiryForm', 'ContactForm', 'Faq', 'Testimonials'].map((type) => [type, 'the library', fromLibrary] as const),
    ...['Grid', 'Faq'].map((type) => [type, 'the popular strip', fromStrip] as const),
  ])('%s from %s is a section of the page: right after the grid, not in it', async (type, _where, add) => {
    await openOnTile()
    await add(type)
    expect(tiles()).toEqual(['a', 'b', 'c'])
    expect(types()).toEqual(['Grid', type, 'Heading', 'Heading'])
    if (type !== 'Grid') expect(said()).not.toMatch(GRID_WORD.en)
  })

  it('a section of the page goes after the area that holds the grid', async () => {
    await openOnTile({ blocks: [area('one', grid()), heading('first')] })
    await fromLibrary('Faq')
    expect(tiles()).toEqual(['a', 'b', 'c'])
    expect(types()).toEqual(['Section', 'Faq', 'Heading'])
  })

  it.each([
    ...(['en', 'zh-CN'] as const).flatMap((locale) =>
      ['Image', 'RichText', 'Heading', 'ProductGrid'].map((type) => [type, 'the library', locale, fromLibrary] as const),
    ),
    ...(['en', 'zh-CN'] as const).flatMap((locale) => ['RichText', 'ProductGrid'].map((type) => [type, 'the popular strip', locale, fromStrip] as const)),
  ])('%s from %s goes into the grid after the tile, and that is said (%s)', async (type, _where, locale, add) => {
    await openOnTile({ locale })
    await add(type)
    expect(pageIds()).toEqual(['g', 'first', 'second'])
    expect(tiles().toSpliced(2, 1)).toEqual(['a', 'b', 'c'])
    expect(tiles()[2]).toMatch(new RegExp(`^${type}-`))
    const words = said()
    expect(words).toContain(sectionName(type, locale))
    expect(words).toMatch(GRID_WORD[locale])
  })

  it.each([
    [{ afterId: 'first' }, 2],
    ['top', 0],
  ] as const)('a place on the page that was chosen wins: %j', async (place, at) => {
    await openOnTile({ place })
    await fromLibrary('Image')
    expect(tiles()).toEqual(['a', 'b', 'c'])
    expect(types()).toHaveLength(4)
    expect(types()[at]).toBe('Image')
  })

  it.each(['Hero', 'PageHeader', 'Header', 'Announcement', 'Breadcrumb'])('%s opens the page', async (type) => {
    await openOnTile()
    await fromLibrary(type)
    expect(tiles()).toEqual(['a', 'b', 'c'])
    expect(types()).toEqual([type, 'Grid', 'Heading', 'Heading'])
  })

  it.each(['Footer', 'InquiryBar', 'ChatLauncher', 'CookieNotice'])('%s closes the page', async (type) => {
    await openOnTile()
    await fromLibrary(type)
    expect(tiles()).toEqual(['a', 'b', 'c'])
    expect(types()).toEqual(['Grid', 'Heading', 'Heading', type])
  })

  it.each(['Section', 'Columns'])('%s does not go where nothing could be put into it', async (type) => {
    // page > area > area > grid > tile: what stands in a tile here can hold no parts of its own
    await openOnTile({ blocks: [area('one', area('two', grid())), heading('first')] })
    await fromLibrary(type)
    expect(tiles()).toEqual(['a', 'b', 'c'])
    expect(types()).toEqual(['Section', type, 'Heading'])
  })
})

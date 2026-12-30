// @vitest-environment happy-dom
// The section library in the real Puck: real looks, one click or one key to add, the plus button's place, saved sets.
// happy-dom has no layout, so sizes, dragging and how the animation looks are for the browser test.
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { type Config, type Data, Puck } from '@puckeditor/core'
import { act, createElement as h, type ReactNode, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const C = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333'] as const
const shop = vi.hoisted(() => ({ choices: null as unknown, saved: { ok: true, combinations: [] } as unknown }))
vi.mock('@/app/editor/catalog-choices-action', () => ({ loadCatalogChoicesAction: async () => shop.choices }))
vi.mock('@/app/editor/saved-combinations-action', () => ({ listCombinationsAction: async () => shop.saved }))

import { MAX_TOTAL_BLOCKS } from '@/editor/dnd-guards'
import { EditorWindowProvider, type InsertPlace } from '@/editor/editor-window-context'
import { buildPuckConfig } from '@/editor/puck-config'
import { SECTION_TYPES, sampleProps, sectionName } from '@/editor/section-catalog'
import { placeFor, SectionLibrary, SectionPlus } from '@/editor/section-library'
import { SectionThumbnail, thumbnailBlock, thumbnailHtml } from '@/editor/section-thumbnail'

type Block = { type: string; props: Record<string, unknown> & { id: string } }
const block = (type: string, id: string, props: object = {}): Block => ({ type, props: { ...props, id } })
const HERO = block('Hero', 'hero', { headline: 'Lamps', media: { kind: 'none' }, align: 'start' })
const FORM = block('InquiryForm', 'form', { title: 'Ask us', extraFields: [], submitLabel: 'Send', consentText: 'Ok.', successMessage: 'Sent.' })
const TEXT = block('RichText', 'text', { content: { blocks: [{ type: 'p', children: [{ text: 'Hello' }] }] }, width: 'normal' })

let host: HTMLDivElement
let root: Root
const settle = (ms = 60) => act(async () => new Promise((done) => setTimeout(done, ms)))
const notify = vi.fn()
const placed = vi.fn()

const PLACE = { contentLocale: 'en', canEdit: true, siteId: null, pageId: null, requiredBlockIds: ['form'] } as const

interface Opened {
  place?: InsertPlace
  canEdit?: boolean
  locale?: 'en' | 'zh-CN'
  siteId?: string
  more?: ReactNode
}

function Window({ content, opts, config }: { content: Block[]; opts: Opened; config: Config }) {
  const [place, setPlace] = useState<InsertPlace>(opts.place ?? 'sensible')
  const props = { ...PLACE, uiLocale: opts.locale ?? 'en', canEdit: opts.canEdit ?? true, siteId: opts.siteId ?? null } as const
  const openLibraryAt = (next: InsertPlace) => {
    placed(next)
    setPlace(next)
  }
  const value = { ...props, tool: 'add', openTool: vi.fn(), insertPlace: place, openLibraryAt, device: 'desktop', saveNow: async () => true, notify } as const
  const data = { root: { props: { title: 'Home' } }, content } as unknown as Data
  return h(
    EditorWindowProvider,
    { value } as never,
    h(Puck, { config, data, iframe: { enabled: false } }, h('div', null, h(SectionLibrary, props), h('div', { id: 'more' }, opts.more))),
  )
}

async function open(content: Block[], opts: Opened = {}) {
  const config = buildPuckConfig(FULL_BLOCK_REGISTRY, {
    locale: opts.locale ?? 'en',
    contentLocale: 'en',
    requiredBlockIds: ['form'],
    sampleContent: true,
  })
  root = createRoot(host)
  await act(async () => root.render(h(Window, { content, opts, config })))
  await settle()
}
const store = () =>
  (
    window as unknown as {
      __PUCK_INTERNAL_DO_NOT_USE: { appStore: { getState: () => { dispatch: (a: unknown) => void; state: { data: Data }; history: { back: () => void } } } }
    }
  ).__PUCK_INTERNAL_DO_NOT_USE.appStore.getState()
const page = () => store().state.data.content as unknown as Block[]
const types = () => page().map((b) => b.type)
const card = (type: string) => host.querySelector(`[data-section-card="${type}"] [role="button"]`) as HTMLElement
const click = async (element: Element | null) => {
  await act(async () => (element as HTMLElement).click())
  await settle()
}
const inside = (element: ParentNode | null) => element?.querySelector('[data-section-thumbnail] > div')?.shadowRoot?.querySelector('.st-page') as Element

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('IntersectionObserver', undefined)
  ;(window as unknown as { happyDOM: { setViewport: (size: object) => void } }).happyDOM.setViewport({ width: 1440, height: 900 })
  shop.choices = null
  shop.saved = { ok: true, combinations: [] }
  notify.mockClear()
  placed.mockClear()
  host = document.createElement('div')
  document.body.append(host)
})
afterEach(async () => {
  await act(async () => root?.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

describe('the looks', () => {
  const LOOKS = FULL_BLOCK_REGISTRY.list().flatMap((def) => (def.variants ?? [undefined]).map((look) => [def.type, look] as const))
  const shows = (html: string) => {
    const box = document.createElement('div')
    box.innerHTML = html
    for (const dialog of box.querySelectorAll('dialog, [popover]')) dialog.remove()
    return Boolean(box.textContent?.trim()) || box.querySelector('img, input, textarea, hr, svg, .block-spacer') !== null
  }

  it('covers all 67 kinds and their 107 looks', () => {
    expect(new Set(LOOKS.map(([type]) => type)).size).toBe(67)
    expect(LOOKS.filter(([, look]) => look)).toHaveLength(107)
  })

  it.each(LOOKS)('%s %s shows something, before and after it holds the merchant’s words', (type, look) => {
    for (const locale of ['en', 'zh-CN'] as const) {
      const fresh = thumbnailBlock(type, locale, { look })
      const own = thumbnailBlock(type, locale, { look, content: { ...FULL_BLOCK_REGISTRY.get(type)?.defaults } })
      for (const drawn of [fresh, own]) expect(shows(thumbnailHtml([drawn as never], locale)), `${type} ${look} ${locale}`).toBe(true)
    }
  })

  it('draws each look of one section differently, with the section’s own words', () => {
    const looks = FULL_BLOCK_REGISTRY.get('Hero')?.variants ?? []
    const drawn = looks.map((look) => thumbnailHtml([thumbnailBlock('Hero', 'en', { look, content: { headline: 'My lamps', align: 'start' } }) as never], 'en'))
    expect(new Set(drawn).size).toBe(looks.length)
    for (const html of drawn) expect(html).toContain('My lamps')
  })

  it('escapes what the merchant typed', () => {
    const html = thumbnailHtml([thumbnailBlock('Hero', 'en', { content: { headline: '<img src=x onerror=alert(1)>' } }) as never], 'en')
    expect(html).not.toContain('<img src=x')
  })
})

describe('the library', () => {
  it('shows every section by its plain name, drawn with the storefront’s markup and stylesheet', async () => {
    await open([HERO, FORM])
    expect([...host.querySelectorAll('[data-section-card]')].map((el) => el.getAttribute('data-section-card')).sort()).toEqual([...SECTION_TYPES].sort())
    for (const type of SECTION_TYPES) {
      expect(card(type).getAttribute('aria-label')).toContain(`Add ${sectionName(type, 'en')}`)
      expect(inside(card(type)).firstElementChild, type).not.toBeNull()
      // one stop for the keyboard: dnd-kit makes the element around the card a button too
      expect(card(type).parentElement?.closest('[role="button"], [tabindex="0"]'), type).toBeNull()
    }
    expect(inside(card('Hero')).querySelector('.block-hero h1')?.textContent).toBe('Tell us what you are looking for')
    const styles = card('Hero').querySelector('[data-section-thumbnail] > div')?.shadowRoot
    const css = [...(styles?.adoptedStyleSheets ?? [])].flatMap((sheet) => [...sheet.cssRules].map((rule) => rule.cssText)).join('\n')
    expect(css + (styles?.querySelector('style')?.textContent ?? '')).toContain('.btn-primary')
  })

  it('shows one kind at a time when asked', async () => {
    await open([FORM])
    await click(host.querySelector('[data-section-category="products"]'))
    const shown = [...host.querySelectorAll('[data-section-card]')].map((el) => el.getAttribute('data-section-card'))
    expect(shown).toContain('ProductGrid')
    expect(shown).not.toContain('Hero')
  })

  it('adds what was clicked above the inquiry form, says so, selects it, and one step back takes it out', async () => {
    await open([HERO, FORM])
    await click(card('Faq'))
    expect(types()).toEqual(['Hero', 'Faq', 'InquiryForm'])
    const { id, ...props } = page()[1]?.props as Record<string, unknown>
    expect(props).toEqual(sampleProps(FULL_BLOCK_REGISTRY.get('Faq') as never, 'en'))
    expect(id).toMatch(/^Faq-/)
    expect(notify).toHaveBeenCalledWith('Added: Questions and answers', 'success')
    // the next one goes after it, because it is selected
    await click(card('DataTable'))
    expect(types()).toEqual(['Hero', 'Faq', 'DataTable', 'InquiryForm'])
    await settle(300)
    await act(async () => store().history.back())
    await settle()
    expect(types()).not.toContain('DataTable')
  })

  it('works with the keyboard, and with a press that dnd-kit took for the start of a drag', async () => {
    await open([FORM])
    await act(async () => card('Faq').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
    await settle()
    expect(types()).toEqual(['Faq', 'InquiryForm'])
    const press = async (toX: number) => {
      const at = (x: number) => ({ clientX: x, clientY: 10, bubbles: true, cancelable: true })
      await act(async () => {
        card('Tabs').dispatchEvent(new PointerEvent('pointerdown', at(10)))
        const event = new MouseEvent('click', at(toX))
        event.preventDefault()
        card('Tabs').dispatchEvent(event)
      })
      await settle()
    }
    await press(60)
    expect(types()).not.toContain('Tabs')
    await press(11)
    expect(types()).toContain('Tabs')
  })

  it('gives the parts inside a section ids of their own', async () => {
    await open([FORM])
    await click(card('Section'))
    await click(card('Section'))
    const ids = page().flatMap((b) => [b.props.id, ...((b.props.children as Block[] | undefined) ?? []).map((child) => child.props.id)])
    expect(ids).toHaveLength(9)
    expect(new Set(ids.filter(Boolean)).size).toBe(9)
  })

  it('starts categories and picked products from the shop’s own', async () => {
    shop.choices = {
      products: [
        { id: C[0], nameZh: '路灯', nameEn: 'Street light', code: null, live: true },
        { id: C[1], nameZh: '草稿', nameEn: null, code: null, live: false },
      ],
      categories: [
        { id: C[0], path: '户外灯', slug: 'outdoor-lights' },
        { id: C[1], path: '户外灯 / 路灯', slug: 'street-lights' },
        { id: C[2], path: 'Panels', slug: 'p' },
      ],
    }
    await open([FORM])
    await click(card('CategoryGrid'))
    await click(card('RelatedProducts'))
    expect(page().find((b) => b.type === 'CategoryGrid')?.props.items).toEqual([
      { categoryId: C[0], name: 'Outdoor lights' },
      { categoryId: C[2], name: 'Panels' },
    ])
    expect(page().find((b) => b.type === 'CategoryGrid')?.props.title).toBe('Product categories')
    expect(page().find((b) => b.type === 'RelatedProducts')?.props.productIds).toEqual([C[0]])
    // real products are never beside examples
    expect(page().find((b) => b.type === 'RelatedProducts')?.props.examples).toBeUndefined()
  })

  it('starts with examples in a shop that has no products or categories yet', async () => {
    shop.choices = { products: [], categories: [] }
    await open([FORM])
    await click(card('CategoryGrid'))
    await click(card('RelatedProducts'))
    expect((page().find((b) => b.type === 'CategoryGrid')?.props.items as { name: string }[]).map((item) => item.name)).toEqual(Array(3).fill('Category name'))
    expect(page().find((b) => b.type === 'RelatedProducts')?.props).toMatchObject({ productIds: [], examples: true })
  })

  it('adds nothing to a full page, and says why', async () => {
    const children = Array.from({ length: MAX_TOTAL_BLOCKS - 2 }, (_, n) => block('Icon', `i${n}`, { icon: 'box', size: 'sm', align: 'start' }))
    await open([block('Section', 's', { background: 'default', width: 'container', padding: 'normal', children }), FORM])
    await click(card('Section'))
    expect(page()).toHaveLength(2)
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('full'), 'danger')
  }, 60_000)

  it('gives a reader nothing to press', async () => {
    await open([FORM], { canEdit: false })
    expect(host.querySelectorAll('[data-section-library] [role="button"]')).toHaveLength(0)
    expect(host.querySelector('[data-section-library]')?.textContent).toContain('not change it')
  })

  it('speaks Chinese', async () => {
    await open([FORM], { locale: 'zh-CN' })
    expect(card('Hero').getAttribute('aria-label')).toBe('加入轮播大图')
    await click(card('Hero'))
    expect(notify).toHaveBeenCalledWith('已加入：轮播大图', 'success')
  })
})

describe('the plus button', () => {
  it('opens the library for the place after its section, and what is added goes there in order', async () => {
    await open([HERO, TEXT, FORM], { more: h(SectionPlus, { sectionId: 'hero' }) })
    const plus = host.querySelector('[data-section-plus="hero"]') as HTMLButtonElement
    expect(plus.getAttribute('aria-label')).toBe('Add a section here')
    await click(plus)
    expect(placed).toHaveBeenLastCalledWith({ afterId: 'hero' })
    expect(host.querySelector('[data-insert-place]')?.textContent).toBe('It goes right after: Carousel or big picture')
    await click(card('Faq'))
    await click(card('Tabs'))
    expect(types()).toEqual(['Hero', 'Faq', 'Tabs', 'RichText', 'InquiryForm'])
  })
})

describe('where a section goes', () => {
  const content = [block('Announcement', 'a'), HERO, TEXT, FORM, block('InquiryBar', 'bar')]
  it.each([
    ['Announcement', 'sensible', undefined, 1],
    ['PageHeader', 'sensible', undefined, 2],
    ['Header', 'sensible', undefined, 0],
    ['Faq', 'sensible', undefined, 3],
    ['Faq', 'sensible', 'hero', 2],
    ['Faq', 'sensible', 'form', 3],
    ['ContactForm', 'sensible', undefined, 4],
    ['Footer', 'sensible', undefined, 5],
    ['Footer', { afterId: 'a' }, undefined, 1],
    ['Announcement', { afterId: 'form' }, 'hero', 4],
    ['Faq', 'top', 'text', 0],
    ['Faq', { afterId: 'gone' }, undefined, 3],
  ] as const)('%s at %j with %s selected: %i', (type, place, selected, at) => {
    expect(placeFor(content, type, place, selected)).toBe(at)
  })
  it('counts a section inside another as that one', () => {
    expect(placeFor([block('Section', 's', { children: [TEXT] }), FORM], 'Faq', { afterId: 'text' })).toBe(1)
    expect(placeFor([], 'Faq', 'sensible')).toBe(0)
  })
})

describe('saved sets', () => {
  it('are listed with their real look and added whole, as a copy', async () => {
    shop.saved = { ok: true, combinations: [{ id: C[0], name: 'Intro', blocks: [HERO, TEXT] }] }
    await open([FORM], { siteId: C[1] })
    const item = host.querySelector(`[data-saved-combination="${C[0]}"]`)
    expect([...inside(item).children].map((el) => el.className.split(' ')[0])).toEqual(['block-hero', 'block-richtext'])
    await click(item?.querySelector('[role="button"]') ?? null)
    expect(types()).toEqual(['Hero', 'RichText', 'InquiryForm'])
    expect(page().map((b) => b.props.id)).not.toContain('hero')
  })
  it('say so when they could not be read', async () => {
    shop.saved = { ok: false, reason: 'failed' }
    await open([FORM], { siteId: C[1] })
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('could not be read')
  })
})

describe('motion on the pointer', () => {
  const css = (type: string) => {
    const shadow = card(type).querySelector('[data-section-thumbnail] > div')?.shadowRoot as ShadowRoot
    return (
      [...shadow.adoptedStyleSheets].flatMap((sheet) => [...sheet.cssRules].map((rule) => rule.cssText)).join('') +
      (shadow.querySelectorAll('style').length > 1 ? 'st-rise' : '')
    )
  }
  const point = async (type: string, event: string, ms: number) => {
    await act(async () => card(type).dispatchEvent(new PointerEvent(event)))
    await settle(ms)
  }

  it('plays while the pointer stays, turns the slides, and puts everything back', async () => {
    await open([FORM])
    const slides = () => [...inside(card('Hero')).querySelectorAll('.carousel-slide')].map((s) => s.classList.contains('is-active'))
    expect(slides()).toEqual([true, false, false])
    expect(css('Hero')).not.toContain('st-rise')
    await point('Hero', 'pointerenter', 1400)
    expect(css('Hero')).toContain('st-rise')
    expect(slides()).toEqual([false, true, false])
    await point('Hero', 'pointerleave', 20)
    expect(css('Hero')).not.toContain('st-rise')
    expect(slides()).toEqual([true, false, false])
  })

  it('brings the examples of a section with numbers in one by one', async () => {
    await open([FORM])
    expect([...inside(card('FactoryStats')).querySelectorAll('dd')].map((dd) => dd.textContent)).toEqual(['Your number', 'Your number', 'Your number'])
    await point('FactoryStats', 'pointerenter', 300)
    expect(css('FactoryStats')).toMatch(/count-up[^{]*\.stat-card[^{]*\{[^}]*st-rise/)
    await point('FactoryStats', 'pointerleave', 20)
    expect(css('FactoryStats')).not.toContain('st-rise')
  })

  it('counts numbers up to what they are', async () => {
    const content = { items: ['25', '1200', '40'].map((value) => ({ label: 'Lamps', value })) }
    await open([FORM], { more: h('button', { type: 'button' }, h(SectionThumbnail, { type: 'FactoryStats', contentLocale: 'en', content })) })
    const button = host.querySelector('#more button') as HTMLElement
    const numbers = () => [...inside(button).querySelectorAll('dd')].map((dd) => dd.textContent)
    const point = async (event: string, ms: number) => {
      await act(async () => button.dispatchEvent(new PointerEvent(event)))
      await settle(ms)
    }
    expect(numbers()).toEqual(['25', '1200', '40'])
    await point('pointerenter', 300)
    expect(numbers()).not.toEqual(['25', '1200', '40'])
    await point('pointerleave', 20)
    expect(numbers()).toEqual(['25', '1200', '40'])
  })

  it('does not start for a pointer passing by, or for someone who asked for less motion', async () => {
    await open([FORM])
    await point('Hero', 'pointerenter', 10)
    await point('Hero', 'pointerleave', 300)
    expect(css('Hero')).not.toContain('st-rise')
    vi.spyOn(window, 'matchMedia').mockImplementation(
      (query) => ({ matches: query.includes('reduce'), addEventListener: vi.fn(), removeEventListener: vi.fn() }) as never,
    )
    await point('Hero', 'pointerenter', 300)
    expect(css('Hero')).not.toContain('st-rise')
    vi.restoreAllMocks()
  })
})

it('a thumbnail alone draws the look and the content it is given', async () => {
  const content = { headline: 'My own words', media: { kind: 'none' }, align: 'start' }
  await open([FORM], { more: h('button', { type: 'button' }, h(SectionThumbnail, { type: 'Hero', contentLocale: 'en', look: 'boxed', content })) })
  const drawn = inside(host.querySelector('#more'))
  expect(drawn.querySelector('.hero-boxed h1')?.textContent).toBe('My own words')
})

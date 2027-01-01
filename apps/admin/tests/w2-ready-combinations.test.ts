// @vitest-environment happy-dom
// The ready-made combinations in the section library, in the real Puck: one click or key adds the whole group in the page's
// language, one step back takes it out, a page keeps one form and its limit, and pictures are drawn only when needed.
import { BUILTIN_COMBINATIONS, COMBINATION_GROUPS } from '@platform/renderer/builtin-combinations'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { type Config, type Data, Puck } from '@puckeditor/core'
import { act, createElement as h, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const server = vi.hoisted(() => ({ saved: { ok: true, combinations: [] } as unknown }))
vi.mock('@/app/editor/catalog-choices-action', () => ({ loadCatalogChoicesAction: async () => null }))
vi.mock('@/app/editor/saved-combinations-action', () => ({ listCombinationsAction: async () => server.saved }))

import { MAX_TOTAL_BLOCKS, measurePageTree } from '@/editor/dnd-guards'
import { EditorWindowProvider, type InsertPlace } from '@/editor/editor-window-context'
import { buildPuckConfig } from '@/editor/puck-config'
import { fromPuckData } from '@/editor/puck-data'
import { sampleProps } from '@/editor/section-catalog'
import { placeFor, SectionLibrary } from '@/editor/section-library'

type Locale = 'en' | 'zh-CN'
type Block = { type: string; props: Record<string, unknown> & { id: string } }
type Combination = (typeof BUILTIN_COMBINATIONS)[number]
const block = (type: string, id: string, props: object = {}): Block => ({ type, props: { ...props, id } })
const HERO = block('Hero', 'hero', { headline: 'Lamps', media: { kind: 'none' }, align: 'start' })
const TEXT = block('RichText', 'text', { width: 'normal', content: { blocks: [{ type: 'p', children: [{ text: 'Hi' }] }] } })
const FORM = block('InquiryForm', 'form', { title: 'Ask us', extraFields: [], submitLabel: 'Send', consentText: 'Ok.', successMessage: 'Sent.' })
const FORMS = ['InquiryForm', 'ContactForm']
const SITE = '11111111-1111-4111-8111-111111111111'
const ZONE = 'root:default-zone'

let host: HTMLDivElement
let root: Root
const notify = vi.fn()
const settle = (ms = 60) => act(async () => new Promise((done) => setTimeout(done, ms)))

interface Opened {
  canEdit?: boolean
  locale?: Locale
  contentLocale?: Locale
  place?: InsertPlace
  siteId?: string
}
function Window({ content, opts, config }: { content: Block[]; opts: Opened; config: Config }) {
  const [insertPlace, openLibraryAt] = useState<InsertPlace>(opts.place ?? 'sensible')
  const props = {
    uiLocale: opts.locale ?? 'en',
    contentLocale: opts.contentLocale ?? 'en',
    canEdit: opts.canEdit ?? true,
    siteId: opts.siteId ?? null,
    pageId: null,
    requiredBlockIds: content.some(({ props }) => props.id === 'form') ? ['form'] : [],
  } as const
  const value = { ...props, tool: 'add', openTool: vi.fn(), insertPlace, openLibraryAt, device: 'desktop', saveNow: async () => true, notify }
  const data = { root: { props: { title: 'Home' } }, content } as unknown as Data
  return h(EditorWindowProvider, { value } as never, h(Puck, { config, data, iframe: { enabled: false } }, h('div', null, h(SectionLibrary, props))))
}
const chip = () => host.querySelector<HTMLElement>('[data-section-category="ready"]')
const click = async (element: Element | null | undefined) => {
  if (!element) throw new Error('nothing to click')
  await act(async () => (element as HTMLElement).click())
  await settle()
}
/** The library on its part with the ready-made combinations */
async function open(content: Block[], opts: Opened = {}) {
  const config = buildPuckConfig(FULL_BLOCK_REGISTRY, {
    locale: opts.locale ?? 'en',
    contentLocale: opts.contentLocale ?? 'en',
    requiredBlockIds: ['form'],
    sampleContent: true,
  })
  root = createRoot(host)
  await act(async () => root.render(h(Window, { content: structuredClone(content), opts, config })))
  await settle()
  await click(chip())
}
interface Store {
  dispatch: (action: unknown) => void
  state: { data: Data; ui: { itemSelector: unknown } }
  history: { histories: unknown[]; back: () => void }
}
const store = () =>
  (window as unknown as { __PUCK_INTERNAL_DO_NOT_USE: { appStore: { getState: () => Store } } }).__PUCK_INTERNAL_DO_NOT_USE.appStore.getState()
const page = () => store().state.data.content as unknown as Block[]
const types = () => page().map(({ type }) => type)
const item = (id: string) => host.querySelector<HTMLElement>(`[data-ready-combination="${id}"]`)
const card = (id: string) => item(id)?.querySelector<HTMLElement>('[role="button"]')
const press = async (element: HTMLElement | null | undefined, key: string, repeat = false) => {
  if (!element) throw new Error('nothing to press')
  const event = new KeyboardEvent('keydown', { key, repeat, bubbles: true, cancelable: true })
  await act(async () => element.dispatchEvent(event))
  await settle()
  return event
}
const drawn = (id: string) => item(id)?.querySelector('[data-section-thumbnail] > div')?.shadowRoot?.querySelector('.st-page')
const withForm = () => BUILTIN_COMBINATIONS.filter(({ blocks }) => blocks.some(({ type }) => FORMS.includes(type)))
const plain = () => {
  const found = BUILTIN_COMBINATIONS.find(({ blocks }) => blocks.every(({ type }) => !FORMS.includes(type)) && blocks[0]?.type !== 'Announcement')
  if (!found) throw new Error('no combination without a form')
  return found
}
/** Every id on the page, those inside containers too */
const ids = (blocks: readonly unknown[]): string[] =>
  blocks.flatMap((value) => {
    const found = value as Partial<Block> | null
    if (typeof found?.type !== 'string' || !found.props) return []
    return [found.props.id, ...Object.values(found.props).flatMap((inner) => (Array.isArray(inner) ? ids(inner) : []))]
  })
const withoutIds = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(withoutIds)
  if (value === null || typeof value !== 'object') return value
  const { type, props } = value as Partial<Block>
  if (typeof type === 'string' && props) {
    const { id: _id, ...rest } = props
    return { type, props: withoutIds(rest) }
  }
  return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, withoutIds(inner)]))
}
/** What a combination puts on a page: the library's own sample of each section, in the look and with the settings it names */
const expected = ({ blocks }: Combination, locale: Locale) =>
  blocks.map(({ type, variant, props }) => {
    const def = FULL_BLOCK_REGISTRY.get(type)
    if (!def) throw new Error(type)
    return withoutIds({ type, props: { ...sampleProps(def, locale), ...props, ...(variant ? { _variant: variant } : {}) } })
  })
const pageWithRoom = (room: number) => {
  const children = Array.from({ length: MAX_TOTAL_BLOCKS - room - 1 }, (_, n) => block('Icon', `i${n}`, { icon: 'box', size: 'sm', align: 'start' }))
  return [block('Section', 's', { background: 'default', width: 'container', padding: 'normal', children })]
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('IntersectionObserver', undefined)
  ;(window as unknown as { happyDOM: { setViewport: (size: object) => void } }).happyDOM.setViewport({ width: 1440, height: 900 })
  server.saved = { ok: true, combinations: [] }
  notify.mockClear()
  host = document.body.appendChild(document.createElement('div'))
})
afterEach(async () => {
  await act(async () => root?.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

describe('the part "Ready-made"', () => {
  it('lists the 24 combinations under the job they do, each a picture of all its sections', async () => {
    await open([HERO, FORM])
    expect(chip()?.textContent).toBe('Ready-made')
    expect(chip()?.getAttribute('aria-pressed')).toBe('true')
    const inOrder = COMBINATION_GROUPS.flatMap(({ id }) => BUILTIN_COMBINATIONS.filter(({ group }) => group === id).map((combination) => combination.id))
    expect([...host.querySelectorAll('[data-ready-combination]')].map((el) => el.getAttribute('data-ready-combination'))).toEqual(inOrder)
    expect(host.querySelectorAll('[data-section-card]')).toHaveLength(0)
    const headings = [...host.querySelectorAll('[data-section-library] h3')].map((el) => el.textContent)
    expect(headings.filter((text) => COMBINATION_GROUPS.some(({ name }) => name.en === text))).toEqual(COMBINATION_GROUPS.map(({ name }) => name.en))
    for (const { id, name, blocks } of BUILTIN_COMBINATIONS) {
      expect(card(id)?.getAttribute('aria-label'), id).toContain(`Add ${name.en}`)
      expect(item(id)?.textContent, id).toContain(name.en)
      expect(drawn(id)?.children.length, id).toBeGreaterThanOrEqual(blocks.length)
      // one stop for the keyboard, though dnd-kit makes one of what it drags
      expect(item(id)?.querySelectorAll('[role="button"], [tabindex="0"]'), id).toHaveLength(1)
      expect(card(id)?.parentElement?.closest('[role="button"], [tabindex="0"]'), id).toBeNull()
    }
  }, 60_000)

  it('is left again with the other chips', async () => {
    await open([FORM])
    await click(host.querySelector('[data-section-category="products"]'))
    expect(host.querySelectorAll('[data-ready-combination]')).toHaveLength(0)
    expect(chip()?.getAttribute('aria-pressed')).toBe('false')
    expect(host.querySelector('[data-section-card="ProductGrid"]')).not.toBeNull()
  })

  it('stands beside "Saved by you", and does not need it', async () => {
    server.saved = { ok: true, combinations: [{ id: SITE, name: 'Intro', blocks: [HERO, TEXT] }] }
    await open([FORM], { siteId: SITE })
    expect(host.querySelector('[data-section-category="saved"]')).not.toBeNull()
    expect(host.querySelectorAll('[data-saved-combination]')).toHaveLength(0)
    expect(host.querySelectorAll('[data-ready-combination]')).toHaveLength(24)
    await act(async () => root.unmount())
    server.saved = { ok: false, reason: 'failed' }
    await open([FORM], { siteId: SITE })
    expect(host.querySelectorAll('[data-ready-combination]')).toHaveLength(24)
  })

  it('speaks Chinese', async () => {
    await open([TEXT], { locale: 'zh-CN' })
    expect(chip()?.textContent).toBe('现成组合')
    const headings = [...host.querySelectorAll('[data-section-library] h3')].map((el) => el.textContent)
    for (const { name } of COMBINATION_GROUPS) expect(headings).toContain(name['zh-CN'])
    const { id, name } = plain()
    expect(card(id)?.getAttribute('aria-label')).toContain(`加入${name['zh-CN']}`)
    await click(card(id))
    expect(notify).toHaveBeenCalledWith(`已加入：${name['zh-CN']}`, 'success')
  })

  it('draws a picture only when it is about to be seen', async () => {
    const watched = new Map<Element, (entries: { isIntersecting: boolean }[]) => void>()
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(private readonly told: (entries: { isIntersecting: boolean }[]) => void) {}
        observe(element: Element) {
          watched.set(element, this.told)
        }
        unobserve() {}
        disconnect() {}
      },
    )
    await open([FORM])
    const pictures = () => [...host.querySelectorAll('[data-ready-combination] [data-section-thumbnail]')]
    expect(pictures()).toHaveLength(24)
    const painted = () => pictures().filter((el) => el.querySelector('div')?.shadowRoot)
    expect(painted()).toHaveLength(0)
    const { id } = plain()
    const picture = item(id)?.querySelector('[data-section-thumbnail]') as Element
    await act(async () => watched.get(picture)?.([{ isIntersecting: false }]))
    expect(painted()).toHaveLength(0)
    await act(async () => watched.get(picture)?.([{ isIntersecting: true }]))
    await settle()
    expect(painted()).toEqual([picture])
  })
})

describe('adding one', () => {
  it.each(['en', 'zh-CN'] as const)(
    'puts each whole on a page in %s, in order, with the samples of the library',
    async (locale) => {
      const before = JSON.stringify(BUILTIN_COMBINATIONS)
      // the page's language counts, not the editor's
      await open([TEXT], { contentLocale: locale, locale: locale === 'en' ? 'zh-CN' : 'en' })
      const start = structuredClone(store().state.data)
      for (const combination of BUILTIN_COMBINATIONS) {
        await click(card(combination.id))
        const { blocks } = combination
        const at = placeFor([TEXT], blocks[0]?.type ?? '', 'sensible')
        const now = page()
        expect(types(), combination.id).toEqual(at === 0 ? [...blocks.map(({ type }) => type), 'RichText'] : ['RichText', ...blocks.map(({ type }) => type)])
        expect(withoutIds(now.slice(at, at + blocks.length)), combination.id).toEqual(expected(combination, locale))
        const all = ids(now)
        expect(
          all.every((id) => typeof id === 'string' && id !== ''),
          combination.id,
        ).toBe(true)
        expect(new Set(all).size, combination.id).toBe(all.length)
        const stored = fromPuckData(store().state.data, FULL_BLOCK_REGISTRY)
        expect(stored.ok ? [] : stored.issues, combination.id).toEqual([])
        await act(async () => {
          store().dispatch({ type: 'setData', data: start })
          store().dispatch({ type: 'setUi', ui: { itemSelector: null } })
        })
      }
      expect(JSON.stringify(BUILTIN_COMBINATIONS)).toBe(before)
    },
    120_000,
  )

  it('goes above the form, says so, selects the last part, and twice gives two separate copies', async () => {
    await open([HERO, FORM])
    const combination = plain()
    const list = combination.blocks.map(({ type }) => type)
    const at = placeFor([HERO, FORM], list[0] ?? '', 'sensible')
    await click(card(combination.id))
    expect(types()).toEqual(['Hero', 'InquiryForm'].toSpliced(at, 0, ...list))
    expect(types().at(-1)).toBe('InquiryForm')
    expect(store().state.ui.itemSelector).toEqual({ index: at + list.length - 1, zone: ZONE })
    expect(notify).toHaveBeenCalledTimes(1)
    expect(notify).toHaveBeenCalledWith(`Added: ${combination.name.en}`, 'success')
    await click(card(combination.id))
    expect(page()).toHaveLength(2 + list.length * 2)
    expect(new Set(ids(page())).size).toBe(ids(page()).length)
    expect(page().find(({ props }) => props.id === 'form')).toBeDefined()
  })

  it('goes where the plus button was pressed, and the next one after it', async () => {
    await open([HERO, TEXT, FORM], { place: { afterId: 'hero' } })
    const list = plain().blocks.map(({ type }) => type)
    await click(card(plain().id))
    await click(card(plain().id))
    expect(types()).toEqual(['Hero', ...list, ...list, 'RichText', 'InquiryForm'])
  })

  it('is one step back', async () => {
    await open([HERO, FORM])
    await settle(400)
    const before = structuredClone(page())
    const steps = store().history.histories.length
    await click(card(plain().id))
    await settle(400)
    expect(page().length).toBeGreaterThan(before.length)
    expect(store().history.histories).toHaveLength(steps + 1)
    await act(async () => store().history.back())
    await settle()
    expect(page()).toEqual(before)
  })

  it('works with Enter and Space, once for each press', async () => {
    await open([TEXT])
    const { id, blocks } = plain()
    expect(card(id)?.tabIndex).toBe(0)
    expect((await press(card(id), 'Enter')).defaultPrevented).toBe(true)
    expect(page()).toHaveLength(1 + blocks.length)
    await press(card(id), 'Enter', true)
    expect(page()).toHaveLength(1 + blocks.length)
    expect((await press(card(id), ' ')).defaultPrevented).toBe(true)
    expect(page()).toHaveLength(1 + blocks.length * 2)
    await press(card(id), 'a')
    expect(page()).toHaveLength(1 + blocks.length * 2)
  })

  it('takes a press that moved for a drag, not a click', async () => {
    await open([TEXT])
    const target = card(plain().id)
    if (!target) throw new Error('no card')
    await act(async () => {
      target.dispatchEvent(new PointerEvent('pointerdown', { clientX: 10, clientY: 10, bubbles: true }))
      target.dispatchEvent(new MouseEvent('click', { clientX: 60, clientY: 10, bubbles: true, cancelable: true }))
    })
    await settle()
    expect(types()).toEqual(['RichText'])
  })

  it('gives a member who may only read nothing to press', async () => {
    await open([TEXT], { canEdit: false })
    expect(host.querySelectorAll('[data-ready-combination]')).toHaveLength(24)
    expect(host.querySelectorAll('[data-section-library] [role="button"], [data-ready-combination] [tabindex="0"]')).toHaveLength(0)
    expect(host.querySelector('[data-section-library]')?.textContent).toContain('not change it')
    await click(item(plain().id)?.querySelector('p'))
    await press(item(plain().id)?.querySelector('p'), 'Enter')
    expect(types()).toEqual(['RichText'])
    expect(notify).not.toHaveBeenCalled()
  })
})

describe('the 500 parts of a page', () => {
  const size = () => {
    const first = plain()
    return { id: first.id, parts: measurePageTree({ content: expected(first, 'en') }).totalBlocks }
  }
  it('adds none of it when one part would not fit, and says why', async () => {
    const { id, parts } = size()
    await open(pageWithRoom(parts - 1))
    await click(card(id))
    expect(types()).toEqual(['Section'])
    expect(notify).toHaveBeenCalledTimes(1)
    expect(notify).toHaveBeenCalledWith(expect.stringContaining(`at most ${MAX_TOTAL_BLOCKS}`), 'danger')
  }, 60_000)

  it('adds it when it just fits', async () => {
    const { id, parts } = size()
    await open(pageWithRoom(parts))
    await click(card(id))
    expect(measurePageTree(store().state.data).totalBlocks).toBe(MAX_TOTAL_BLOCKS)
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('Added'), 'success')
  }, 60_000)
})

describe('one form for buyers on a page', () => {
  const forms = () => JSON.stringify(page()).match(/"type":"(InquiryForm|ContactForm)"/g) ?? []
  const said = () => notify.mock.calls.map(([text]) => String(text)).join(' ')

  it('comes with a combination when the page has none', async () => {
    expect(withForm().length).toBeGreaterThan(0)
    await open([TEXT])
    await click(card(withForm()[0]?.id ?? ''))
    expect(forms()).toHaveLength(1)
    expect(said()).not.toContain('already')
  })

  it.each([
    ['an inquiry form', FORM],
    ['a contact form', { ...FORM, type: 'ContactForm' }],
    ['a form inside a section', block('Section', 's', { background: 'default', width: 'container', padding: 'normal', children: [FORM] })],
  ])(
    'stays the only one on a page with %s: the rest is added, and the message says so',
    async (_name, has) => {
      for (const combination of withForm()) {
        await open([TEXT, has])
        const before = page().length
        await click(card(combination.id))
        expect(forms(), combination.id).toHaveLength(1)
        expect(JSON.stringify(page()), combination.id).toContain('"id":"form"')
        const rest = combination.blocks.filter(({ type }) => !FORMS.includes(type)).map(({ type }) => type)
        expect(page(), combination.id).toHaveLength(before + rest.length)
        const added = page().filter(({ props }) => !['text', 'form', 's'].includes(props.id))
        expect(
          added.map(({ type }) => type),
          combination.id,
        ).toEqual(rest)
        expect(said(), combination.id).toMatch(/already has an inquiry form/i)
        expect(said(), combination.id).toContain(combination.name.en)
        notify.mockClear()
        await act(async () => root.unmount())
      }
    },
    60_000,
  )

  it('is explained in Chinese too', async () => {
    await open([TEXT, FORM], { locale: 'zh-CN' })
    await click(card(withForm()[0]?.id ?? ''))
    expect(forms()).toHaveLength(1)
    expect(said()).toContain('已经有询盘表单')
  })
})

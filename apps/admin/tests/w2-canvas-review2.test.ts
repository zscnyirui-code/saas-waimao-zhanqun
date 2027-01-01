// @vitest-environment happy-dom
// Wave 2, lane "canvas", second review. 1: the browser never follows a link whose formatted words are being typed over; there the
// typing is in the <strong> or <em>, so the <a> around it is an ordinary link. 2: the sample category is refused however its id is
// written. 3: every card of the library adds its own section. That the library has a card with a picture for every section is
// proven in c3-section-library.test.ts ("shows every section by its plain name ..." and "... shows something ...").
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { Puck } from '@puckeditor/core'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EditorWindowProvider } from '@/editor/editor-window-context'
import { buildPuckConfig } from '@/editor/puck-config'
import { sampleProps } from '@/editor/section-catalog'
import { SectionLibrary } from '@/editor/section-library'
import {
  apply,
  at,
  type Block,
  canvas,
  chooseKind,
  clickAt,
  clickLink,
  close,
  content,
  enterText,
  LANGS,
  linkPanel,
  make,
  open,
  PAUSE,
  type Props,
  pressLinkButton,
  props,
  settle,
  store,
  textNodes,
  typing,
} from './w2-canvas-box.ts'

vi.mock('@/app/editor/catalog-choices-action', () => ({ loadCatalogChoicesAction: async () => null }))
vi.mock('@/app/editor/saved-combinations-action', () => ({ listCombinationsAction: async () => ({ ok: true, combinations: [] }) }))

afterEach(async () => {
  await close()
  document.body.replaceChildren()
})

const OLD = { kind: 'url', href: 'https://old.example/' }

describe('a link whose words are being typed over', () => {
  const LINKS = [
    ['an https link', OLD],
    ['a link to the inquiry form', { kind: 'inquiry' }],
    ['a link that opens a new tab', { ...OLD, newTab: true }],
  ] as const
  const FORMATS = [
    ['bold', { bold: true }, 'STRONG'],
    ['italic', { italic: true }, 'EM'],
    ['bold and italic', { bold: true, italic: true }, ''],
  ] as const
  const FORMATTED = LINKS.flatMap(([kind, link]) => FORMATS.map(([format, marks, tag]) => [kind, format, link, marks, tag] as const))

  const article = (...children: object[]) => make('RichText', 'text', { content: { blocks: [{ type: 'p', children }] } })
  const stored = () => at(props('text'), 'content.blocks.0.children') as Props[]
  const anchor = (n = 0) => canvas('text').querySelectorAll('a')[n] as HTMLAnchorElement
  const wordsNode = (text: string) => textNodes(canvas('text')).find((node) => node.data.includes(text)) as Text

  /** A mouse or key event of the browser; what comes back is whether something stopped it */
  const fire = async (target: Element, type: string, init: MouseEventInit = {}) => {
    const view = target.ownerDocument.defaultView as unknown as typeof globalThis
    const event = new view.MouseEvent(type, { bubbles: true, cancelable: true, ...init })
    // happy-dom would really load the address, also of a link that is being edited, which a browser does not follow
    view.open = () => null
    await act(async () => target.dispatchEvent(event))
    await settle()
    return event.defaultPrevented
  }
  const key = async (target: Element, init: KeyboardEventInit) => {
    const view = target.ownerDocument.defaultView as unknown as typeof globalThis
    const event = new view.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
    await act(async () => target.dispatchEvent(event))
    await settle()
    return event.defaultPrevented
  }
  /** Starts typing over the words and types others */
  const typeOver = async (link: Element, words = 'typed') => {
    await clickLink(link)
    const field = typing() as HTMLElement
    expect(field).not.toBeNull()
    field.textContent = words
    return field
  }

  const GESTURES: readonly (readonly [string, readonly (readonly [string, MouseEventInit])[]])[] = [
    ['a click', [['click', { detail: 1 }]]],
    [
      'a double click',
      [
        ['click', { detail: 1 }],
        ['click', { detail: 2 }],
        ['dblclick', { detail: 2 }],
      ],
    ],
    ['a middle click', [['auxclick', { button: 1 }]]],
    ['a click with Ctrl', [['click', { ctrlKey: true }]]],
    ['a click with Command', [['click', { metaKey: true }]]],
    ['a click with Shift', [['click', { shiftKey: true }]]],
    // what a browser sends for Enter on a link that has the focus
    ['the click that Enter makes', [['click', { detail: 0 }]]],
  ]

  describe.each(FORMATTED)('%s, %s', (_kind, _format, link, marks, tag) => {
    it('is not followed by the mouse, and the typing goes on with what was typed', async () => {
      await open([article({ text: 'before ' }, { text: 'word', ...marks, link })])
      const field = await typeOver(anchor())
      // the case this is about: the words are in an element of their own inside the link
      expect(field.closest('a')).toBe(anchor())
      expect(field).not.toBe(anchor())
      if (tag) expect(field.closest(tag)).not.toBeNull()
      for (const [name, events] of GESTURES) {
        for (const [type, init] of events) {
          const stopped = await fire(field, type, init)
          // a double click by itself leads nowhere; the two clicks before it do
          if (type !== 'dblclick') expect(stopped, `${name}: ${type}`).toBe(true)
        }
        expect(typing(), name).toBe(field)
        expect(field.isConnected, name).toBe(true)
        expect(field.textContent, name).toBe('typed')
      }
      expect(stored()[1]).toEqual({ text: 'word', ...marks, link })
      await key(field, { key: 'Enter' })
      expect(typing()).toBeNull()
      expect(stored()).toEqual([{ text: 'before ' }, { text: 'typed', ...marks, link }])
    })

    it.each([{}, { shiftKey: true }, { ctrlKey: true }])('is not followed by Enter, which keeps what was typed: %j', async (held) => {
      await open([article({ text: 'word', ...marks, link })])
      const field = await typeOver(anchor())
      expect(await key(field, { key: 'Enter', ...held })).toBe(true)
      expect(typing()).toBeNull()
      expect(stored()).toEqual([{ text: 'typed', ...marks, link }])
    })
  })

  it.each(LINKS)('without formatting is typed over as before: %s', async (_kind, link) => {
    await open([article({ text: 'word', link })])
    const field = await typeOver(anchor())
    const stopped = await fire(field, 'click', { detail: 1 })
    // the link itself is what is typed in, and a browser does not follow a link that can be edited
    expect(stopped || anchor().hasAttribute('contenteditable')).toBe(true)
    expect(await fire(field, 'auxclick', { button: 1 })).toBe(true)
    expect(typing()).toBe(field)
    expect(field.textContent).toBe('typed')
    await key(field, { key: 'Enter' })
    expect(stored()).toEqual([{ text: 'typed', link }])
  })

  it.each([
    ['plain', {}],
    ['bold', { bold: true }],
  ])('leaves another link as before, a %s one: not followed, the first words are stored, its own are typed over next', async (_name, marks) => {
    const other = { text: 'other', ...marks, link: { kind: 'url', href: 'https://other.example/' } }
    await open([article({ text: 'word', bold: true, link: OLD }, { text: ' and ' }, other)])
    const first = await typeOver(anchor())
    const words = wordsNode('other')
    const followed = await clickAt(words, 1, words.parentElement as Element)
    expect(followed).toBe(false)
    expect(stored()[0]).toEqual({ text: 'typed', bold: true, link: OLD })
    expect(typing()).not.toBe(first)
    expect(typing()?.textContent).toBe('other')
  })

  it.each([
    ['plain', {}],
    ['bold', { bold: true }],
    ['italic', { italic: true }],
  ])('is not confused with %s words that are no link: a click on those moves the cursor', async (_name, marks) => {
    await open([article({ text: 'words', ...marks }, { text: ' and ' }, { text: 'link', bold: true, link: OLD })])
    const words = wordsNode('words')
    await clickAt(words, 1, words.parentElement as Element)
    const field = typing() as HTMLElement
    expect(field.closest('a')).toBeNull()
    field.textContent = 'typed'
    for (const detail of [1, 2]) expect(await fire(field, 'click', { detail })).toBe(false)
    expect(typing()).toBe(field)
    expect(field.textContent).toBe('typed')
    await key(field, { key: 'Enter' })
    expect(stored()[0]).toEqual({ text: 'typed', ...marks })
  })
})

describe('the sample category', () => {
  const SAMPLE = '00000000-0000-4000-8000-00000000a101'
  const OWN = 'ABCDEF00-0000-4000-8000-00000000A101'
  const TOLD = { en: /choose.*category/i, 'zh-CN': /选.*分类/ }
  const idField = () => linkPanel()?.querySelector('input:not([type="url"]):not([type="checkbox"])')
  const told = () => [...(linkPanel()?.querySelectorAll('[role="alert"]') ?? [])].map((note) => note.textContent).join(' ')

  it.each(LANGS)('is refused in small and in capital letters, and a category of the shop is not, in %s', async (ui) => {
    await open([make('CtaBanner', 'cta', { headline: 'Our lamps', action: { label: 'Ask us', link: OLD } })], { ui })
    await settle(PAUSE)
    const before = structuredClone(props('cta'))
    const steps = store().history.histories.length
    await clickLink(canvas('cta').querySelector('a') as Element)
    await pressLinkButton()
    await chooseKind('category')
    for (const id of [SAMPLE, SAMPLE.toUpperCase()]) {
      await enterText(idField(), id)
      expect(told()).not.toMatch(TOLD[ui])
      await apply()
      expect(linkPanel(), id).not.toBeNull()
      expect(told(), id).toMatch(TOLD[ui])
      await settle(PAUSE)
      expect(props('cta'), id).toEqual(before)
      expect(store().history.histories, id).toHaveLength(steps)
    }
    await enterText(idField(), OWN)
    await apply()
    expect(linkPanel()).toBeNull()
    expect(at(props('cta'), 'action.link')).toEqual({ kind: 'category', categoryId: OWN })
  })
})

describe.each([
  ['page', /choose.*page/i],
  ['product', /choose.*product/i],
] as const)('the sample %s, while the records of the website are not loaded', (kind, told) => {
  const SAMPLE = '00000000-0000-4000-8000-00000000a101'

  it('is refused in small and in capital letters', async () => {
    await open([make('CtaBanner', 'cta', { headline: 'Our lamps', action: { label: 'Ask us', link: OLD } })])
    await settle(PAUSE)
    const before = structuredClone(props('cta'))
    await clickLink(canvas('cta').querySelector('a') as Element)
    await pressLinkButton()
    await chooseKind(kind)
    for (const id of [SAMPLE, SAMPLE.toUpperCase()]) {
      await enterText(linkPanel()?.querySelector('input:not([type="url"]):not([type="checkbox"])'), id)
      await apply()
      expect(linkPanel(), id).not.toBeNull()
      expect([...(linkPanel()?.querySelectorAll('[role="alert"]') ?? [])].map((note) => note.textContent).join(' '), id).toMatch(told)
      await settle(PAUSE)
      expect(props('cta'), id).toEqual(before)
    }
  })
})

describe('the library', () => {
  let root: Root | undefined
  afterEach(async () => {
    await act(async () => root?.unmount())
    root = undefined
  })
  /** Without the ids, which are new for every section and for each one inside it */
  const withoutIds = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(withoutIds)
    if (value === null || typeof value !== 'object') return value
    const { type, props: inner } = value as Partial<Block>
    if (typeof type === 'string' && inner) {
      const { id: _id, ...rest } = inner
      return { type, props: withoutIds(rest) }
    }
    return Object.fromEntries(Object.entries(value).map(([name, one]) => [name, withoutIds(one)]))
  }

  it.each(LANGS)(
    'adds the section whose picture was pressed, with its own sample, for every section there is: %s',
    async (locale) => {
      vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
      vi.stubGlobal('IntersectionObserver', undefined)
      const place = { uiLocale: locale, contentLocale: locale, canEdit: true, siteId: null, pageId: null, requiredBlockIds: [] } as const
      const value = {
        ...place,
        tool: 'add',
        openTool: vi.fn(),
        insertPlace: 'sensible',
        openLibraryAt: vi.fn(),
        device: 'desktop',
        saveNow: async () => true,
        notify: vi.fn(),
      }
      const config = buildPuckConfig(FULL_BLOCK_REGISTRY, { locale, contentLocale: locale, sampleContent: true })
      const data = { root: { props: { title: 'Home' } }, content: [] }
      const host = document.body.appendChild(document.createElement('div'))
      root = createRoot(host)
      const puck = h(Puck, { config, data, iframe: { enabled: false } } as never, h(SectionLibrary, place as never))
      await act(async () => root?.render(h(EditorWindowProvider, { value } as never, puck)))
      await settle()

      const blocks = FULL_BLOCK_REGISTRY.list()
      expect(blocks.length).toBeGreaterThanOrEqual(67)
      for (const block of blocks) {
        await act(async () => store().dispatch({ type: 'setData', data }))
        const pictures = host.querySelectorAll<HTMLElement>(`[data-section-card="${block.type}"] [data-section-thumbnail]`)
        expect(pictures, block.type).toHaveLength(1)
        await act(async () => pictures[0]?.click())
        await settle(10)
        expect(withoutIds(content()), block.type).toEqual(withoutIds([{ type: block.type, props: sampleProps(block, locale) }]))
        expect(content()[0]?.props.id, block.type).toMatch(new RegExp(`^${block.type}-.+`))
      }
    },
    60_000,
  )
})

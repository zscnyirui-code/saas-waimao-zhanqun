// @vitest-environment happy-dom
// Click to edit with the real Puck and its canvas frame: what a click changes is what the page then holds, and Puck's undo
// takes it back. happy-dom has no layout, so a pointer over real pixels is left to the browser test (e2e).
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { Puck } from '@puckeditor/core'
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CanvasClickEdit } from '@/editor/canvas-click-edit'
import { type EditorPlaceProps, EditorWindowProvider } from '@/editor/editor-window-context'
import type { EditorMediaAsset } from '@/editor/factual-photo-guard'
import { buildPuckConfig } from '@/editor/puck-config'
import { fromPuckData } from '@/editor/puck-data'
import { type CanvasSite, CanvasSiteProvider } from '@/editor/storefront-block'

const FACT = '11111111-1111-4111-8111-111111111111'
const P = ['a', 'b', 'c', 'd'].map((c) => `${c.repeat(8)}-1111-4111-8111-111111111111`) as [string, string, string, string]
const PHOTO = [1, 2, 3, 4].map((n) => `00000000-0000-4000-8000-00000000b10${n}`) as [string, string, string, string]

const photos = vi.hoisted(() => ({ editorPhotosAction: vi.fn() }))
vi.mock('@/app/editor/photo-actions', () => photos)
vi.mock('@/app/editor/catalog-choices-action', () => ({ loadCatalogChoicesAction: async () => ({ products: [], categories: [] }) }))

const LIBRARY: EditorMediaAsset[] = [
  { assetId: PHOTO[1], label: 'Robot dream', origin: 'AI_GENERATED', publicReady: false, cannotUse: 'ai' },
  { assetId: PHOTO[2], label: 'Workshop', alt: 'Two lathes', origin: 'UPLOADED', publicReady: true },
  { assetId: PHOTO[3], label: 'Waiting', origin: 'UPLOADED', publicReady: false },
]
const SITE = {
  attachmentCopy: {},
  basketAddLabel: '',
  chatCopy: { dialogTitle: '', welcomeMessage: '', launcherLabel: '' },
  records: {
    settings: { defaultLocale: 'en', contact: {}, header: { inquiryButton: { enabled: true, label: {} } } },
    pages: [],
    products: P.map((id, n) => ({ id, name: `Lamp ${n + 1}`, summary: '', detailHref: `/p/${n}`, image: n === 0 ? { assetId: PHOTO[0], alt: '' } : null })),
    productSpecRows: {},
    certificateNames: [],
    inquiryHref: null,
  },
} as unknown as CanvasSite

type Block = { type: string; props: Record<string, unknown> }
const make = (type: string, id: string, props: object = {}): Block => ({
  type,
  props: { ...structuredClone(FULL_BLOCK_REGISTRY.get(type)?.defaults), ...props, id },
})
const CONTENT = [
  make('Hero', 'hero', {
    headline: 'Old headline',
    media: { kind: 'carousel', images: [PHOTO[0], PHOTO[2]].map((assetId) => ({ assetId, alt: 'As it was' })) },
  }),
  make('Section', 'section', {
    children: [
      make('FeatureStrip', 'strip', {
        items: [
          { icon: 'award', title: 'First' },
          { icon: 'award', title: 'Second' },
        ],
      }),
    ],
  }),
  make('Grid', 'grid', { title: 'Grid title', items: [] }),
  make('ProductGrid', 'all', { source: { kind: 'all' }, limit: 3 }),
  make('RelatedProducts', 'related', { productIds: [P[0], P[1]] }),
  make('FactoryStats', 'stats', { items: [{ label: 'Staff', value: { $fact: FACT } }] }),
]

type Store = { getState: () => { history: { back: () => void }; state: { data: { content: Block[] }; ui: { itemSelector: { index: number } | null } } } }
const store = () => (window as unknown as { __PUCK_INTERNAL_DO_NOT_USE: { appStore: Store } }).__PUCK_INTERNAL_DO_NOT_USE.appStore.getState()
const content = () => store().state.data.content
const props = (id: string) => content().find((block) => block.props.id === id)?.props ?? {}

let host: HTMLDivElement
let root: Root
let frame: Document
const notify = vi.fn()
const settle = (ms = 60) => act(async () => new Promise((done) => setTimeout(done, ms)))
const canvas = (id: string) => frame.querySelector(`[data-puck-component="${id}"]`) as HTMLElement
const click = async (element: Element | null | undefined) => {
  await act(async () => {
    const view = element?.ownerDocument.defaultView as unknown as { MouseEvent: typeof MouseEvent }
    element?.dispatchEvent(new view.MouseEvent('click', { bubbles: true, cancelable: true }))
  })
  await settle()
}
const typing = () => frame.querySelector('[data-ec-typing]') as HTMLElement | null
const typeOver = async (words: string) => {
  const field = typing() as HTMLElement
  await act(async () => {
    field.textContent = words
    const view = frame.defaultView as unknown as { KeyboardEvent: typeof KeyboardEvent }
    field.dispatchEvent(new view.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
  await settle()
}
const dialog = () => document.querySelector('dialog[open]') as HTMLElement | null
const tiles = () => [...document.querySelectorAll<HTMLElement>('dialog[open] [data-tile]')]

async function open(place: Partial<EditorPlaceProps> = {}) {
  const shared: EditorPlaceProps = { uiLocale: 'en', contentLocale: 'en', canEdit: true, siteId: null, pageId: null, requiredBlockIds: [], ...place }
  // biome-ignore lint/correctness/noChildrenProp: createElement keeps the typed props together
  const inside = h(CanvasClickEdit, { ...shared, children: h(Puck.Preview) })
  await act(async () =>
    root.render(
      h(CanvasSiteProvider, {
        locale: 'en',
        load: async () => SITE,
        // biome-ignore lint/correctness/noChildrenProp: createElement keeps the typed props together
        children: h(EditorWindowProvider, {
          value: { ...shared, notify } as never,
          // biome-ignore lint/correctness/noChildrenProp: as above
          children: h(Puck, {
            config: buildPuckConfig(FULL_BLOCK_REGISTRY, { locale: shared.uiLocale, factValues: { [FACT]: '120 people' } }),
            data: { root: { props: { title: 'Home' } }, content: structuredClone(CONTENT) } as never,
            // biome-ignore lint/correctness/noChildrenProp: as above
            children: inside as ReactNode,
          }),
        }),
      }),
    ),
  )
  await settle(300)
  frame = host.querySelector('iframe')?.contentDocument as Document
  expect(canvas('hero')).not.toBeNull()
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  photos.editorPhotosAction.mockReset().mockResolvedValue(LIBRARY)
  notify.mockReset()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  // every change above left a page that can be saved
  const result = fromPuckData({ root: { props: { title: 'Home' } }, content: content() }, FULL_BLOCK_REGISTRY)
  expect(result.ok ? [] : result.issues).toEqual([])
})

it('types over words, also deep in a list inside a section and in the title of a grid, and undo takes them back', async () => {
  await open()
  await click(canvas('hero').querySelector('h1'))
  // a click inside the words moves the cursor and changes nothing else
  await click(typing())
  await typeOver('New headline')
  expect(props('hero').headline).toBe('New headline')
  expect(canvas('hero').querySelector('h1')?.textContent).toBe('New headline')
  // the click also chose the section, so its settings are open beside it
  expect(store().state.ui.itemSelector?.index).toBe(0)
  await settle(400)
  await act(async () => store().history.back())
  await settle()
  expect(props('hero').headline).toBe('Old headline')
  expect(canvas('hero').querySelector('h1')?.textContent).toBe('Old headline')

  await click(canvas('strip').querySelectorAll('h3')[1])
  await typeOver('Changed')
  expect((props('section').children as Block[])[0]?.props.items).toEqual([
    { icon: 'award', title: 'First' },
    { icon: 'award', title: 'Changed' },
  ])
  await click(canvas('grid').querySelector('h2'))
  await typeOver('Own title')
  expect(props('grid').title).toBe('Own title')
  expect(props('grid').items).toEqual([])
})

it('says so when words cannot be empty, and puts them back', async () => {
  await open()
  await click(canvas('hero').querySelector('h1'))
  await typeOver('')
  expect(notify).toHaveBeenCalledWith('This text cannot be empty.', 'danger')
  expect(props('hero').headline).toBe('Old headline')
  expect(canvas('hero').querySelector('h1')?.textContent).toBe('Old headline')
})

it('swaps the picture that was clicked for one from the library, and holds back what may not go there', async () => {
  await open()
  await click(canvas('hero').querySelector('.carousel-next'))
  await click(canvas('hero').querySelector('.carousel-slide.is-active img'))
  expect(dialog()?.textContent).toContain('Choose a picture')
  // the ones that can be used come first
  expect(tiles().map((tile) => tile.dataset.tile)).toEqual([PHOTO[2], PHOTO[3], PHOTO[1]])
  expect(tiles()[0]?.textContent).toContain('In use')
  expect(tiles()[1]?.textContent).toContain('Not approved for the website yet')
  await click(tiles()[2])
  expect(dialog()).not.toBeNull()
  await click(tiles()[1])
  expect(dialog()).toBeNull()
  expect(props('hero').media).toEqual({
    kind: 'carousel',
    images: [
      { assetId: PHOTO[0], alt: 'As it was' },
      { assetId: PHOTO[3], alt: 'As it was' },
    ],
  })
  // the slide that was changed is still the one on screen
  expect(canvas('hero').querySelectorAll('.carousel-slide')[1]?.classList.contains('is-active')).toBe(true)
})

it('offers to try again when the library cannot be read', async () => {
  photos.editorPhotosAction.mockResolvedValueOnce(null)
  await open()
  await click(canvas('hero').querySelector('img'))
  expect(dialog()?.querySelector('[role="alert"]')).not.toBeNull()
  await click(dialog()?.querySelector('[role="alert"] button'))
  expect(tiles()).toHaveLength(3)
})

it('swaps the product that was clicked and leaves the others where they are', async () => {
  await open()
  const cards = (id: string) => [...canvas(id).querySelectorAll('[data-product-id]')]
  expect(cards('all')).toHaveLength(3)
  await click(cards('all')[1]?.querySelector('h3'))
  expect(dialog()?.textContent).toContain('Choose a product')
  await click(tiles()[3])
  expect(props('all').source).toEqual({ kind: 'manual', productIds: [P[0], P[3], P[2]] })
  expect(notify).toHaveBeenCalledWith(expect.stringContaining('now shows the products you choose'), 'info')
  expect(cards('all').map((card) => card.getAttribute('data-product-id'))).toEqual([P[0], P[3], P[2]])

  // one that is already there changes places
  notify.mockReset()
  await click(cards('related')[0])
  await click(tiles()[1])
  expect(props('related').productIds).toEqual([P[1], P[0]])
  expect(notify).not.toHaveBeenCalled()
})

it('finds a product by name', async () => {
  await open()
  await click(canvas('related').querySelector('[data-product-id]'))
  const search = dialog()?.querySelector('input') as HTMLInputElement
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(search, 'lamp 3')
    search.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(tiles().map((tile) => tile.dataset.tile)).toEqual([P[2]])
})

it('leaves a confirmed fact alone and says where it comes from', async () => {
  await open()
  await click(canvas('stats').querySelector('dd'))
  expect(notify).toHaveBeenCalledWith(expect.stringContaining('confirmed facts'), 'info')
  expect(typing()).toBeNull()
  expect(content()).toEqual(CONTENT)
})

it('does nothing on a page that may not be edited', async () => {
  await open({ canEdit: false })
  await click(canvas('hero').querySelector('h1'))
  await click(canvas('hero').querySelector('img'))
  await click(canvas('related').querySelector('[data-product-id]'))
  expect(typing()).toBeNull()
  expect(dialog()).toBeNull()
})

it('speaks plain words in both languages', async () => {
  for (const uiLocale of ['en', 'zh-CN'] as const) {
    await open({ uiLocale })
    await click(canvas('hero').querySelector('img'))
    expect(dialog()?.textContent).toMatch(uiLocale === 'en' ? /Choose a picture/ : /选择图片/)
    expect(dialog()?.textContent).not.toMatch(/component|container|variant|block|组件|容器|变体|UUID/i)
    await act(async () => root.render(null))
  }
  await open()
})

// @vitest-environment happy-dom
// #2297, review round 2: what the words of a picture are after another one is chosen, or the same one again, wherever that
// happens: in the settings (also inside a list or a slide), by typing its number, on the canvas, and on the phone.
// T1: the placeholder words of an example drawing never stay on a photo.
// T2: the same picture chosen again keeps the words it has; only when it has none does it take the library's. A click in the
// list of the settings is the one way to ask for the library's words again: they are taken when there are some.
// T3: a description longer than a section takes is cut, never through the middle of a character, and is still known as such.
import { MESSAGES } from '@platform/i18n'
import { examplePicture, STARTER_CC0_MEDIA } from '@platform/renderer/example-content'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import type { PageData } from '@platform/sitespec'
import { Puck } from '@puckeditor/core'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SimpleMode } from '@/app/editor/simple-mode'
import { CanvasClickEdit } from '@/editor/canvas-click-edit'
import { type EditorPlaceProps, EditorWindowProvider } from '@/editor/editor-window-context'
import type { EditorMediaAsset } from '@/editor/factual-photo-guard'
import { buildPuckConfig } from '@/editor/puck-config'
import { sampleProps } from '@/editor/section-catalog'
import { type CanvasSite, CanvasSiteProvider } from '@/editor/storefront-block'

const photos = vi.hoisted(() => ({ editorPhotosAction: vi.fn() }))
vi.mock('@/app/editor/photo-actions', () => photos)
vi.mock('@/app/editor/catalog-choices-action', () => ({ loadCatalogChoicesAction: async () => ({ products: [], categories: [] }) }))

type Props = Record<string, unknown>
type Picture = { assetId: string; alt: string }
type Surface = 'settings' | 'number' | 'canvas' | 'phone'
type Way = readonly [Surface, string, string, number]

/** The longest description a section takes */
const LIMIT = 200
const photo = (letter: string, alt?: string): EditorMediaAsset => ({
  assetId: `${letter.repeat(8)}-1111-4111-8111-111111111111`,
  label: `IMG_${letter}.jpg`,
  origin: 'UPLOADED',
  isFactualDepiction: true,
  publicReady: true,
  ...(alt === undefined ? {} : { alt }),
})
const UNDESCRIBED = photo('a')
const DESCRIBED = photo('b', 'Two lathes in our hall')
/** Two descriptions of 240, and what is left of them: the second has a character of two halves right at the limit */
const LONG = [
  ['plain letters', photo('c', 'c'.repeat(240)), 'c'.repeat(LIMIT)],
  ['a character of two halves at the limit', photo('d', `${'d'.repeat(LIMIT - 1)}😀${'d'.repeat(39)}`), 'd'.repeat(LIMIT - 1)],
] as const
const LIBRARY = [UNDESCRIBED, DESCRIBED, ...LONG.map(([, one]) => one)]
const TYPED = 'As the merchant wrote it'

/** Every way to choose a picture: where, the section, the picture, and how many pictures stand before it */
const WAYS: readonly Way[] = [
  ['settings', 'Image', 'image', 0],
  ['settings', 'Hero', 'media.images.1', 1],
  ['settings', 'FactoryGallery', 'items.1.image', 1],
  ['number', 'Image', 'image', 0],
  ['number', 'FactoryGallery', 'items.1.image', 1],
  ['canvas', 'Image', 'image', 0],
  ['canvas', 'FactoryGallery', 'items.1.image', 1],
  ['phone', 'Image', 'image', 0],
  ['phone', 'FactoryGallery', 'items.1.image', 1],
]
/** On the canvas the picture that is already there is only closed again, so nothing can be filled in that way */
const TAKES_THE_SAME = WAYS.filter(([surface]) => surface !== 'canvas')

const def = (type: string) => {
  const found = FULL_BLOCK_REGISTRY.get(type)
  if (!found) throw new Error(type)
  return found
}
const at = (value: unknown, path: string): unknown => path.split('.').reduce<unknown>((inner, key) => (inner as Props | undefined)?.[key], value)
const own = (props: Props) => Object.fromEntries(Object.entries(props).filter(([key]) => key !== 'id' && !key.startsWith('_')))

let host: HTMLDivElement
let root: Root
const settle = (ms = 60) => act(async () => new Promise((done) => setTimeout(done, ms)))
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  photos.editorPhotosAction.mockReset().mockResolvedValue(LIBRARY)
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})
const all = (selector: string, within: ParentNode = host) => [...within.querySelectorAll<HTMLElement>(selector)]
const press = async (element: Element | null | undefined) => {
  if (!element) throw new Error('there is nothing to press')
  await act(async () => {
    const view = element.ownerDocument.defaultView as unknown as { MouseEvent: typeof MouseEvent }
    element.dispatchEvent(new view.MouseEvent('click', { bubbles: true, cancelable: true }))
  })
}
const PLACE: EditorPlaceProps = { uiLocale: 'en', contentLocale: 'en', canEdit: true, siteId: null, pageId: null, requiredBlockIds: [] }
const inWindow = (child: ReactElement) => h(EditorWindowProvider, { value: { ...PLACE, notify: vi.fn() } } as never, child)
const SITE = {
  attachmentCopy: {},
  basketAddLabel: '',
  chatCopy: { dialogTitle: '', welcomeMessage: '', launcherLabel: '' },
  records: {
    settings: { defaultLocale: 'en', contact: {}, header: { inquiryButton: { enabled: true, label: {} } } },
    pages: [],
    products: [],
    productSpecRows: {},
    certificateNames: [],
    inquiryHref: null,
  },
} as unknown as CanvasSite
type Store = { getState: () => { state: { data: { content: { props: Props }[] } } } }

/** What the section holds once `assetId` has been chosen for the picture in this way */
const HOW: Record<Surface, (type: string, props: Props, path: string, n: number, assetId: string) => Promise<Props>> = {
  settings: async (type, props, path, n, assetId) => {
    const { field, onChange } = await showSettings(type, props, path)
    await press(all(`[data-asset-option="${assetId}"], [data-cc0-starter-option="${assetId}"]`)[n])
    expect(onChange).toHaveBeenCalledTimes(1)
    return { ...props, [field]: onChange.mock.calls[0]?.[0] }
  },
  number: async (type, props, path, n, assetId) => {
    const { field, onChange } = await showSettings(type, props, path)
    const now = (at(props, path) as Picture).assetId
    const input = all('input[id$="-asset"]')[n] as HTMLInputElement
    expect(input.value).toBe(now)
    await act(async () => {
      // pasted with the space that comes along from a table or a mail
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, `${assetId} `)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(onChange).toHaveBeenCalledTimes(1)
    return { ...props, [field]: onChange.mock.calls[0]?.[0] }
  },
  canvas: async (type, props, _path, n, assetId) => {
    const editor = h(
      Puck,
      {
        config: buildPuckConfig(FULL_BLOCK_REGISTRY, { locale: 'en', contentLocale: 'en' }),
        data: { root: { props: { title: 'Home' } }, content: [{ type, props }] },
      } as never,
      h(CanvasClickEdit, PLACE as never, h(Puck.Preview)),
    )
    await act(async () => root.render(h(CanvasSiteProvider, { locale: 'en', load: async () => SITE } as never, inWindow(editor))))
    await settle(300)
    await press(host.querySelector('iframe')?.contentDocument?.querySelectorAll(`[data-puck-component="${props.id}"] img`)[n])
    await settle()
    await press(document.querySelector(`dialog[open] [data-tile="${assetId}"]`))
    await settle()
    const { appStore } = (window as unknown as { __PUCK_INTERNAL_DO_NOT_USE: { appStore: Store } }).__PUCK_INTERNAL_DO_NOT_USE
    return appStore.getState().state.data.content[0]?.props as Props
  },
  phone: async (type, props, path, _n, assetId) => {
    const page = { root: { props: { title: 'Home' } }, content: [{ type, props }] } as unknown as PageData
    const onChange = vi.fn<(page: PageData) => void>()
    const simple = h(SimpleMode, { page, locale: 'en', contentLocale: 'en', requiredBlockIds: [], onChange, mediaAssets: LIBRARY })
    await act(async () => root.render(h(NextIntlClientProvider, { locale: 'en', messages: MESSAGES.en, timeZone: 'UTC' } as never, simple)))
    await press(host.querySelector(`button[aria-controls="edit-${props.id}"]`))
    if (path !== 'image') await press(host.querySelector(`[data-picture-path="${path}"]`))
    await press(host.querySelector(`[data-asset-option="${assetId}"]`))
    expect(onChange).toHaveBeenCalledTimes(1)
    return (onChange.mock.calls[0]?.[0].content as unknown as { props: Props }[])[0]?.props as Props
  },
}
async function showSettings(type: string, props: Props, path: string) {
  const field = path.split('.')[0] as string
  const onChange = vi.fn<(next: unknown) => void>()
  const config = buildPuckConfig(FULL_BLOCK_REGISTRY, { locale: 'en', contentLocale: 'en', mediaAssets: LIBRARY })
  const made = config.components[type]?.fields?.[field] as unknown as { render: (props: object) => ReactElement }
  await act(async () => root.render(inWindow(made.render({ field: made, name: field, id: `f-${field}`, value: props[field], onChange, readOnly: false }))))
  return { field, onChange }
}

/** Chooses `assetId` where `before` stands: afterwards there is that picture with these words, and nothing else is changed */
const expectWords = async ([surface, type, path, n]: Way, before: Picture, assetId: string, alt: string) => {
  const props: Props = { ...(sampleProps(def(type), 'en') as Props), id: 'section', _v: def(type).version }
  Object.assign(at(props, path) as object, before)
  const after = await HOW[surface](type, props, path, n, assetId)
  expect(at(after, path)).toEqual({ assetId, alt })
  const wanted = structuredClone(props)
  Object.assign(at(wanted, path) as object, { assetId, alt })
  expect(after).toEqual(wanted)
  expect(def(type).props.safeParse(own(after)).error?.issues ?? []).toEqual([])
}

describe('T1: a photo in the place of an example drawing', () => {
  const LANGUAGES = ['en', 'zh-CN', 'zh-TW'] as const
  it.each(WAYS.flatMap((way) => LANGUAGES.map((language) => [...way, language] as const)))(
    '%s, %s %s (%i before it): the placeholder words in %s go',
    async (surface, type, path, n, language) => {
      const drawing = examplePicture('landscape', language)
      expect(drawing.alt).not.toBe('')
      await expectWords([surface, type, path, n], drawing, UNDESCRIBED.assetId, '')
    },
  )

  it.each(WAYS)('%s, %s %s (%i before it): words the merchant typed over the placeholder stay', async (...way) => {
    await expectWords(way, { ...examplePicture('landscape', 'en'), alt: TYPED }, UNDESCRIBED.assetId, TYPED)
  })
})

describe('T2: the same picture chosen again', () => {
  const IN_THE_LIST = WAYS.filter(([surface]) => surface === 'settings')
  it.each(WAYS.filter((way) => !IN_THE_LIST.includes(way)))(
    '%s, %s %s (%i before it): a photo of the library keeps the words that are there',
    async (...way) => {
      await expectWords(way, { assetId: DESCRIBED.assetId, alt: TYPED }, DESCRIBED.assetId, TYPED)
    },
  )

  it.each(IN_THE_LIST)('%s, %s %s (%i before it): a click in the list takes the words of the library', async (...way) => {
    await expectWords(way, { assetId: DESCRIBED.assetId, alt: TYPED }, DESCRIBED.assetId, DESCRIBED.alt as string)
  })

  it.each(IN_THE_LIST)('%s, %s %s (%i before it): a click in the list keeps the words that are there when the library has none', async (...way) => {
    await expectWords(way, { assetId: UNDESCRIBED.assetId, alt: TYPED }, UNDESCRIBED.assetId, TYPED)
  })

  it.each(TAKES_THE_SAME)('%s, %s %s (%i before it): without words it takes those of the library', async (...way) => {
    await expectWords(way, { assetId: DESCRIBED.assetId, alt: '' }, DESCRIBED.assetId, DESCRIBED.alt as string)
  })

  it.each(['settings', 'number'] as const)('%s: a starter photo keeps the words that are there', async (surface) => {
    const { assetId } = STARTER_CC0_MEDIA.at(-1) as { assetId: string }
    await expectWords([surface, 'PageHeader', 'image', 0], { assetId, alt: TYPED }, assetId, TYPED)
  })
})

describe.each(LONG)('T3: a library description of 240, %s', (_what, long, cut) => {
  it('is what it says it is', () => {
    expect(long.alt?.length).toBeGreaterThanOrEqual(240)
    expect(long.alt?.startsWith(cut)).toBe(true)
    // the section takes this much and not one more
    const accepts = (alt: string) =>
      def('Image').props.safeParse({ ...own(sampleProps(def('Image'), 'en') as Props), image: { assetId: long.assetId, alt } }).success
    expect([accepts(cut), accepts('c'.repeat(LIMIT)), accepts('c'.repeat(LIMIT + 1))]).toEqual([true, true, false])
  })

  it.each(WAYS)('%s, %s %s (%i before it): the photo is taken, with as much of it as a section holds', async (...way) => {
    await expectWords(way, { assetId: UNDESCRIBED.assetId, alt: TYPED }, long.assetId, cut)
  })

  it.each(WAYS)('%s, %s %s (%i before it): what was left of it goes with the photo', async (...way) => {
    await expectWords(way, { assetId: long.assetId, alt: cut }, UNDESCRIBED.assetId, '')
  })

  it.each(TAKES_THE_SAME)('%s, %s %s (%i before it): chosen again without words, it is cut the same way', async (...way) => {
    await expectWords(way, { assetId: long.assetId, alt: '' }, long.assetId, cut)
  })
})

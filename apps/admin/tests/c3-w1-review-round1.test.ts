// @vitest-environment happy-dom
// #2297, review round 1, in the editor itself: the real settings fields, the picture window of the canvas and simple mode.
// R1: a new picture brings its own description, a starter photo in the language of the page. When it has none, the words the
// merchant typed stay, and words that were only the old picture's own description do not.
// R2: "Clear" stands only where a section can do without its picture.
// R5: the words of the photo gallery are in both languages, true, and large enough to read and to touch.
// The language of the page is given as the editor gives it: to the Puck config, to the editor window and to simple mode.
import { MESSAGES } from '@platform/i18n'
import { STARTER_CC0_MEDIA, type StarterCc0MediaItem, starterCc0Label } from '@platform/renderer/example-content'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import type { PageData } from '@platform/sitespec'
import { Puck } from '@puckeditor/core'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { SimpleMode } from '@/app/editor/simple-mode'
import { CanvasClickEdit } from '@/editor/canvas-click-edit'
import { type EditorPlaceProps, EditorWindowProvider } from '@/editor/editor-window-context'
import type { EditorMediaAsset } from '@/editor/factual-photo-guard'
import { buildPuckConfig } from '@/editor/puck-config'
import { SECTION_TYPES, sampleProps } from '@/editor/section-catalog'
import { type CanvasSite, CanvasSiteProvider } from '@/editor/storefront-block'

const photos = vi.hoisted(() => ({ editorPhotosAction: vi.fn() }))
vi.mock('@/app/editor/photo-actions', () => photos)
vi.mock('@/app/editor/catalog-choices-action', () => ({ loadCatalogChoicesAction: async () => ({ products: [], categories: [] }) }))

type Props = Record<string, unknown>
type Lang = 'en' | 'zh-CN'
type Block = { type: string; props: Props }
type JsonSchema = { type?: string; properties?: Record<string, JsonSchema>; required?: string[]; items?: JsonSchema; anyOf?: JsonSchema[] }

/** A photo nobody described yet: the library hands it over without `alt` */
const UNDESCRIBED: EditorMediaAsset = {
  assetId: 'aaaaaaaa-1111-4111-8111-111111111111',
  label: 'IMG_0042.jpg',
  origin: 'UPLOADED',
  isFactualDepiction: true,
  publicReady: true,
}
const DESCRIBED: EditorMediaAsset = { ...UNDESCRIBED, assetId: 'bbbbbbbb-1111-4111-8111-111111111111', alt: 'Two lathes in our hall', label: 'IMG_0043.jpg' }
const STARTER = STARTER_CC0_MEDIA.at(-1) as StarterCc0MediaItem
const FIRST = STARTER_CC0_MEDIA[0] as StarterCc0MediaItem
/** What the pictures before the change are said to show */
const OLD = (n: number) => `Old words ${n}`
/** Console language, page language: never the same, so that the wrong one shows */
const LANGS: [Lang, Lang][] = [
  ['en', 'zh-CN'],
  ['zh-CN', 'en'],
]

const def = (type: string) => {
  const found = FULL_BLOCK_REGISTRY.get(type)
  if (!found) throw new Error(type)
  return found
}
const picturePaths = (value: unknown, path: string[] = []): string[] => {
  if (!value || typeof value !== 'object') return []
  if (typeof (value as Props).assetId === 'string') return [path.join('.')]
  return Object.entries(value).flatMap(([key, inner]) => picturePaths(inner, [...path, key]))
}
const at = (value: unknown, path: string): unknown => path.split('.').reduce<unknown>((inner, key) => (inner as Props | undefined)?.[key], value)
const issuesOf = (type: string, props: Props) => {
  // what the page keeps about a section is not part of the section's own schema
  const own = Object.fromEntries(Object.entries(props).filter(([key]) => key !== 'id' && key !== 'hidden' && !key.startsWith('_')))
  return def(type).props.safeParse(own).error?.issues ?? []
}
const isPicture = (schema: JsonSchema | undefined): boolean =>
  Boolean(schema && ((schema.properties?.assetId && schema.properties.alt) || schema.anyOf?.some(isPicture)))

/** The sample of the library with a picture in every place the schema has for one, the empty ones too */
const fullSample = (type: string, locale: Lang = 'en'): Props => {
  const props = sampleProps(def(type), locale) as Props
  const schema = z.toJSONSchema(def(type).props, { unrepresentable: 'any', io: 'input' }) as JsonSchema
  const fill = (holder: Props, properties: Record<string, JsonSchema> | undefined) => {
    for (const [key, one] of Object.entries(properties ?? {})) if (isPicture(one)) holder[key] ??= { assetId: FIRST.assetId, alt: '' }
  }
  fill(props, schema.properties)
  for (const [key, one] of Object.entries(schema.properties ?? {}))
    if (one.items?.properties && !one.items.properties.assetId && Array.isArray(props[key]))
      for (const item of props[key]) fill(item as Props, one.items.properties)
  picturePaths(props).forEach((path, n) => {
    Object.assign(at(props, path) as object, { assetId: STARTER_CC0_MEDIA[n]?.assetId, alt: OLD(n) })
  })
  return props
}

let host: HTMLDivElement
let root: Root
const settle = (ms = 60) => act(async () => new Promise((done) => setTimeout(done, ms)))
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  photos.editorPhotosAction.mockReset().mockResolvedValue([UNDESCRIBED, DESCRIBED])
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})
const place = (uiLocale: Lang, contentLocale: Lang): EditorPlaceProps => ({
  uiLocale,
  contentLocale,
  canEdit: true,
  siteId: null,
  pageId: null,
  requiredBlockIds: [],
})
const inWindow = (ui: Lang, content: Lang, child: ReactElement) =>
  h(EditorWindowProvider, { value: { ...place(ui, content), notify: vi.fn() } } as never, child)
const typeInto = (input: HTMLInputElement, words: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, words)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })

/** One settings field of a section, as Puck draws it, and what the section holds after the last change */
const showField = async (
  type: string,
  field: string,
  { ui = 'en', content = 'en', props = fullSample(type, content) }: { ui?: Lang; content?: Lang; props?: Props } = {},
) => {
  const onChange = vi.fn<(next: unknown) => void>()
  const config = buildPuckConfig(FULL_BLOCK_REGISTRY, { locale: ui, contentLocale: content, mediaAssets: [UNDESCRIBED, DESCRIBED] })
  const made = config.components[type]?.fields?.[field] as unknown as { render?: (props: object) => ReactElement }
  if (typeof made?.render !== 'function') throw new Error(`${type}.${field} has no field of its own`)
  await act(async () =>
    root.render(
      inWindow(ui, content, made.render?.({ field: made, name: field, id: `f-${field}`, value: props[field], onChange, readOnly: false }) as ReactElement),
    ),
  )
  const changed = (): Props => ({ ...props, [field]: onChange.mock.calls.at(-1)?.[0] })
  return { props, onChange, changed }
}
const all = (selector: string, within: ParentNode = host) => [...within.querySelectorAll<HTMLElement>(selector)]
const press = (element: HTMLElement | undefined) => {
  if (!element) throw new Error('there is nothing to press')
  return act(async () => element.click())
}
/** Only the picture at `path` is another one, and the section still passes its schema */
const expectPicture = (type: string, before: Props, after: Props, path: string, picture: { assetId: string; alt: string }) => {
  expect(at(after, path)).toEqual(picture)
  const wanted = structuredClone(before)
  Object.assign(at(wanted, path) as object, picture)
  expect(after).toEqual(wanted)
  expect(issuesOf(type, after)).toEqual([])
}

/** Section, settings field, and the picture that is changed */
const PLACES = [
  ['Image', 'image', 'image'],
  ['PageHeader', 'image', 'image'],
  ['Hero', 'media', 'media.images.1'],
  ['ProductGallery', 'images', 'images.1'],
  ['FactoryGallery', 'items', 'items.1.image'],
  ['CustomerLogos', 'items', 'items.1.logo'],
  ['CategoryGrid', 'items', 'items.1.image'],
] as const
/** The places where a starter photo may be picked by hand */
const FREE = PLACES.filter(([type]) => type === 'PageHeader' || type === 'CategoryGrid')

/** Whose words the old picture carries, and what is left of them once a photo without a description stands there */
const OLD_WORDS = [
  ['words the merchant typed', 'stay'],
  ['its starter description in en', 'go'],
  ['its starter description in zh-CN', 'go'],
  ['its starter description in zh-TW', 'go'],
  ['its description in the library', 'go'],
] as const
type OldWords = (typeof OLD_WORDS)[number][0]
/** `each` over the places given, once for each kind of old words */
const withOldWords = <T extends readonly unknown[]>(places: readonly T[]) => places.flatMap((one) => OLD_WORDS.map((words) => [...words, ...one] as const))
/** Gives the picture at `path` such words; returns the ones that must be there after the change */
const dress = (props: Props, path: string, words: OldWords): string => {
  const picture = at(props, path) as { assetId: string; alt: string }
  if (words === 'words the merchant typed') {
    expect(picture.alt).toMatch(/^Old words/)
    return picture.alt
  }
  if (words === 'its description in the library') Object.assign(picture, { assetId: DESCRIBED.assetId, alt: DESCRIBED.alt })
  else {
    const starter = STARTER_CC0_MEDIA.find((item) => item.assetId === picture.assetId) as StarterCc0MediaItem
    picture.alt = starterCc0Label(starter, words.split(' ').at(-1) as 'en' | 'zh-CN' | 'zh-TW')
  }
  expect(picture.alt).not.toBe('')
  return ''
}

describe('R1, settings: the description is that of the new picture', () => {
  it.each(withOldWords(PLACES))('a photo without a description: %s %s (%s, %s, %s)', async (words, _what, type, field, path) => {
    const start = fullSample(type)
    const alt = dress(start, path, words)
    const { props, onChange, changed } = await showField(type, field, { props: start })
    const n = picturePaths({ [field]: props[field] }).indexOf(path)
    await press(all(`[data-asset-option="${UNDESCRIBED.assetId}"]`)[n])
    expect(onChange).toHaveBeenCalledTimes(1)
    expectPicture(type, props, changed(), path, { assetId: UNDESCRIBED.assetId, alt })
  })

  it.each(LANGS.flatMap(([ui, content]) => FREE.map((one) => [ui, content, ...one] as const)))(
    'console %s, page %s, %s: a starter photo brings its own description, in the language of the page (%s, %s)',
    async (ui, content, type, field, path) => {
      const { props, changed } = await showField(type, field, { ui, content })
      const n = picturePaths({ [field]: props[field] }).indexOf(path)
      await press(all(`[data-cc0-starter-option="${STARTER.assetId}"]`)[n])
      expectPicture(type, props, changed(), path, { assetId: STARTER.assetId, alt: starterCc0Label(STARTER, content) })
    },
  )

  it.each(LANGS)('console %s, page %s: the same where the picture had no description', async (ui, content) => {
    const props = fullSample('PageHeader', content)
    Object.assign(props.image as object, { alt: '' })
    const { changed } = await showField('PageHeader', 'image', { ui, content, props })
    await press(all(`[data-cc0-starter-option="${STARTER.assetId}"]`)[0])
    expectPicture('PageHeader', props, changed(), 'image', { assetId: STARTER.assetId, alt: starterCc0Label(STARTER, content) })
  })

  it.each([
    ['a starter photo', STARTER.assetId, starterCc0Label(STARTER, 'zh-CN')],
    ['a photo of the library', DESCRIBED.assetId, DESCRIBED.alt as string],
  ])('the number of %s typed in: its description', async (_what, assetId, alt) => {
    const { props, changed } = await showField('PageHeader', 'image', { ui: 'en', content: 'zh-CN' })
    await typeInto(host.querySelector('#f-image-asset') as HTMLInputElement, assetId)
    expectPicture('PageHeader', props, changed(), 'image', { assetId, alt })
  })

  it.each(
    withOldWords([
      ['a photo without a description', UNDESCRIBED.assetId],
      ['a photo the list does not have', 'cccccccc-1111-4111-8111-111111111111'],
    ] as const),
  )('%s %s when the number of another picture is typed in (%s)', async (words, _what, _which, assetId) => {
    const start = fullSample('PageHeader')
    const alt = dress(start, 'image', words)
    const { props, changed } = await showField('PageHeader', 'image', { props: start })
    await typeInto(host.querySelector('#f-image-asset') as HTMLInputElement, assetId)
    expectPicture('PageHeader', props, changed(), 'image', { assetId, alt })
  })

  it.each(OLD_WORDS)('%s %s when the example picture is taken', async (words) => {
    const start = fullSample('PageHeader')
    const alt = dress(start, 'image', words)
    const { props, changed } = await showField('PageHeader', 'image', { props: start })
    await press(all('button').find((button) => button.textContent === 'Use example image'))
    const { assetId } = changed().image as { assetId: string }
    expect(assetId).not.toBe((props.image as { assetId: string }).assetId)
    expectPicture('PageHeader', props, changed(), 'image', { assetId, alt })
  })

  it('what the merchant wrote about a picture stays while other words of its entry change', async () => {
    const { props, changed } = await showField('CategoryGrid', 'items')
    // the entries of the sample all have the same name
    const name = (props.items as { name: string }[])[1]?.name
    await typeInto(all('input').filter((input) => (input as HTMLInputElement).value === name)[1] as HTMLInputElement, 'Street lights')
    const wanted = structuredClone(props) as { items: { name: string }[] }
    Object.assign(wanted.items[1] as object, { name: 'Street lights' })
    expect(changed()).toEqual(wanted)
  })
})

describe('R1, a click on a picture of the page', () => {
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
  type Store = { getState: () => { state: { data: { content: Block[] } } } }
  const held = () => {
    const { appStore } = (window as unknown as { __PUCK_INTERNAL_DO_NOT_USE: { appStore: Store } }).__PUCK_INTERNAL_DO_NOT_USE
    return appStore.getState().state.data.content[0]?.props as Props
  }
  const click = async (element: Element | null | undefined) => {
    if (!element) throw new Error('there is nothing to click')
    await act(async () => {
      const view = element.ownerDocument.defaultView as unknown as { MouseEvent: typeof MouseEvent }
      element.dispatchEvent(new view.MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    await settle()
  }
  const open = async (type: string, n: number, ui: Lang, content: Lang, start = fullSample(type, content)) => {
    const props: Props = { ...start, id: 'clicked' }
    await act(async () =>
      root.render(
        h(
          CanvasSiteProvider,
          { locale: content, load: async () => SITE } as never,
          inWindow(
            ui,
            content,
            h(
              Puck,
              {
                config: buildPuckConfig(FULL_BLOCK_REGISTRY, { locale: ui, contentLocale: content }),
                data: { root: { props: { title: 'Home' } }, content: [{ type, props }] },
              } as never,
              h(CanvasClickEdit, place(ui, content) as never, h(Puck.Preview)),
            ),
          ),
        ),
      ),
    )
    await settle(300)
    await click(host.querySelector('iframe')?.contentDocument?.querySelectorAll('[data-puck-component="clicked"] img')[n])
    expect(document.querySelector('dialog[open]'), 'the picture window').not.toBeNull()
    return props
  }
  const tile = (assetId: string) => document.querySelector(`dialog[open] [data-tile="${assetId}"]`)

  it.each(
    withOldWords([
      ['Image', 0, 'image'],
      ['FactoryGallery', 1, 'items.1.image'],
      ['CategoryGrid', 1, 'items.1.image'],
    ] as const),
  )('a photo without a description: %s %s (%s, picture %i, %s)', async (words, _what, type, n, path) => {
    const start = fullSample(type)
    const alt = dress(start, path, words)
    const props = await open(type, n, 'en', 'en', start)
    await click(tile(UNDESCRIBED.assetId))
    expectPicture(type, props, held(), path, { assetId: UNDESCRIBED.assetId, alt })
  })

  it.each(LANGS)('console %s, page %s: a starter photo brings its own description, in the language of the page', async (ui, content) => {
    const props = await open('CategoryGrid', 1, ui, content)
    await click(tile(STARTER.assetId))
    expectPicture('CategoryGrid', props, held(), 'items.1.image', { assetId: STARTER.assetId, alt: starterCc0Label(STARTER, content) })
  })

  it.each(['en', 'zh-CN'] as const)('R5, console %s: a starter photo says where it is from, in that language, readably', async (ui) => {
    await open('CategoryGrid', 1, ui, ui)
    const shown = tile(STARTER.assetId) as HTMLElement
    const note = (shown.textContent ?? '').replace(starterCc0Label(STARTER, ui), '').trim()
    expect(note).not.toBe('')
    if (ui === 'en') expect(note).not.toMatch(/[\u3400-\u9fff]/)
    else expect(note).toMatch(/[\u3400-\u9fff]/)
    expect(tooSmall(shown)).toEqual([])
  })
})

describe('R1, simple mode on the phone', () => {
  it.each(
    withOldWords([
      ['Image', 'image'],
      ['FactoryGallery', 'items.1.image'],
      ['CategoryGrid', 'items.1.image'],
    ] as const),
  )('a photo without a description: %s %s (%s, %s)', async (words, _what, type, path) => {
    const props: Props = { ...fullSample(type), id: 'phone', _v: def(type).version }
    const alt = dress(props, path, words)
    const page = { root: { props: { title: 'Home' } }, content: [{ type, props }] } as unknown as PageData
    const onChange = vi.fn<(page: PageData) => void>()
    await act(async () =>
      root.render(
        h(
          NextIntlClientProvider,
          { locale: 'en', messages: MESSAGES.en, timeZone: 'UTC' } as never,
          h(SimpleMode, { page, locale: 'en', contentLocale: 'en', requiredBlockIds: [], onChange, mediaAssets: [UNDESCRIBED, DESCRIBED] }),
        ),
      ),
    )
    await press(host.querySelector<HTMLElement>('button[aria-controls="edit-phone"]') ?? undefined)
    if (picturePaths(props).length > 1) await press(all(`[data-picture-path="${path}"]`)[0])
    await press(all(`[data-asset-option="${UNDESCRIBED.assetId}"]`)[0])
    expect(onChange).toHaveBeenCalledTimes(1)
    const [after] = onChange.mock.calls[0]?.[0].content as unknown as Block[]
    expectPicture(type, props, after?.props as Props, path, { assetId: UNDESCRIBED.assetId, alt })
  })
})

describe('R2: "Clear" stands where a section can do without the picture, and only there', () => {
  /** The section without this picture, or null when it does not pass its schema that way */
  const without = (type: string, props: Props, path: string): Props | null => {
    const key = path.split('.').at(-1) as string
    const holder = path.includes('.') ? path.slice(0, path.lastIndexOf('.')) : ''
    for (const nothing of [undefined, null]) {
      const next = structuredClone(props)
      const inside = (holder ? at(next, holder) : next) as Props
      if (nothing === undefined) delete inside[key]
      else inside[key] = nothing
      if (issuesOf(type, next).length === 0) return next
    }
    return null
  }
  const CASES = SECTION_TYPES.flatMap((type) => {
    const props = fullSample(type)
    const fields = buildPuckConfig(FULL_BLOCK_REGISTRY, { locale: 'en' }).components[type]?.fields as unknown as Record<string, { editorKind?: string }>
    return [...new Set(picturePaths(props).map((path) => path.split('.')[0] as string))]
      .filter((field) => ['image', 'list', 'media'].includes(fields[field]?.editorKind ?? ''))
      .map((field) => ({ type, field, props }))
  })

  it('looks at sections of both kinds', () => {
    for (const { type, props } of CASES) expect(issuesOf(type, props), type).toEqual([])
    const places = CASES.flatMap(({ type, field, props }) => picturePaths({ [field]: props[field] }).map((path) => without(type, props, path) !== null))
    expect(places).toContain(true)
    expect(places).toContain(false)
    expect(CASES.map(({ type }) => type)).toEqual(expect.arrayContaining(['FactoryGallery', 'CustomerLogos', 'CategoryGrid', 'TeamGrid', 'AboutStory']))
  })

  it.each(CASES)('$type $field', async ({ type, field, props }) => {
    const paths = picturePaths({ [field]: props[field] })
    const optional = paths.filter((path) => without(type, props, path) !== null)
    const { onChange, changed } = await showField(type, field, { props })
    const cleared: string[] = []
    for (const button of all('button').filter((one) => one.textContent === 'Clear')) {
      onChange.mockClear()
      await press(button)
      expect(onChange).toHaveBeenCalledTimes(1)
      expect(issuesOf(type, changed()), `${type} after Clear no. ${cleared.length + 1}`).toEqual([])
      const left = picturePaths({ [field]: changed()[field] })
      const gone = paths.filter((path) => !left.includes(path))
      expect(gone, 'one picture at a time').toHaveLength(1)
      expect(left).toHaveLength(paths.length - 1)
      cleared.push(...gone)
    }
    // an entry of a plain list of pictures is taken away with the entry
    expect(cleared).toEqual(optional.filter((path) => !/\.\d+$/.test(path)))
  })
})

/** Every text in here that is set smaller than 12px, by style or by class */
function tooSmall(within: HTMLElement): string[] {
  return [within, ...all('*', within)]
    .filter((one) => {
      const size = /^([\d.]+)(px|rem)?$/.exec(one.style.fontSize) ?? /text-\[([\d.]+)(px|rem)\]/.exec(one.className?.toString() ?? '')
      return size !== null && Number(size[1]) * (size[2] === 'rem' ? 16 : 1) < 12
    })
    .map((one) => `${one.tagName.toLowerCase()}: ${one.textContent}`)
}

describe('R5: the gallery of starter photos in the settings', () => {
  const gallery = () => host.querySelector('[data-starter-cc0-gallery]') as HTMLElement
  const summary = () => gallery().querySelector('summary') as HTMLElement

  it.each(['en', 'zh-CN'] as const)('console %s: its title is in that language and counts the photos that are there', async (ui) => {
    const list = STARTER_CC0_MEDIA as unknown as StarterCc0MediaItem[]
    const taken = list.splice(-2)
    try {
      await showField('PageHeader', 'image', { ui, content: ui })
      expect(all('[data-cc0-starter-option]')).toHaveLength(list.length)
      const words = summary().textContent ?? ''
      expect(words.trim()).not.toBe('')
      if (ui === 'en') expect(words).not.toMatch(/[\u3400-\u9fff]/)
      else expect(words).toMatch(/[\u3400-\u9fff]/)
      // numbers of their own, not the ones in "B2B" or "CC0"
      for (const [number] of words.matchAll(/(?<![A-Za-z\d-])\d+(?![A-Za-z\d])/g)) expect(Number(number), words).toBe(list.length)
    } finally {
      list.push(...taken)
    }
  })

  it('the row that opens it is at least 44px high', async () => {
    await showField('PageHeader', 'image')
    const row = summary()
    const inline = Math.max(Number.parseFloat(row.style.minHeight) || 0, Number.parseFloat(row.style.height) || 0)
    // 11 steps of 4px
    const byClass = Number(/(?:^|\s)(?:min-)?h-(\d+)(?:\s|$)/.exec(row.className)?.[1] ?? 0) * 4
    expect(Math.max(inline, byClass)).toBeGreaterThanOrEqual(44)
  })

  it.each(['en', 'zh-CN'] as const)('console %s: no text of the picture settings is smaller than 12px', async (ui) => {
    await showField('PageHeader', 'image', { ui, content: ui })
    expect(tooSmall(host)).toEqual([])
  })
})

// @vitest-environment happy-dom
// #2297, point 2: the real-photo rule belongs to the pickers. Whoever picks a photo by hand for a place that shows real goods
// or a real factory gets a merchant's photo only, however deep the place is (lists, sections inside columns). A starter
// photo that is already in the section stays, whatever else is changed around it.
import { STARTER_CC0_MEDIA } from '@platform/renderer/example-content'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { Puck } from '@puckeditor/core'
import { act, createElement as h, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CanvasClickEdit } from '@/editor/canvas-click-edit'
import { type EditorPlaceProps, EditorWindowProvider } from '@/editor/editor-window-context'
import { type EditorMediaAsset, isFactualPhotoSlot } from '@/editor/factual-photo-guard'
import { buildPuckConfig, fieldsForBlock } from '@/editor/puck-config'
import { sampleProps } from '@/editor/section-catalog'
import { type CanvasSite, CanvasSiteProvider } from '@/editor/storefront-block'

const photos = vi.hoisted(() => ({ editorPhotosAction: vi.fn() }))
vi.mock('@/app/editor/photo-actions', () => photos)
vi.mock('@/app/editor/catalog-choices-action', () => ({ loadCatalogChoicesAction: async () => ({ products: [], categories: [] }) }))

type Props = Record<string, unknown>
const REAL: EditorMediaAsset = {
  assetId: 'aaaaaaaa-1111-4111-8111-111111111111',
  alt: 'Two lathes in our hall',
  label: 'IMG_0042.jpg',
  origin: 'UPLOADED',
  isFactualDepiction: true,
  publicReady: true,
}
const LAST = STARTER_CC0_MEDIA.at(-1)
if (!LAST) throw new Error('no starter photo')
/** One that no section below starts with */
const STARTER: EditorMediaAsset = { assetId: LAST.assetId, alt: 'A starter photo', origin: 'STOCK_LICENSED', isFactualDepiction: false, publicReady: true }
const IS_STARTER = new Set(STARTER_CC0_MEDIA.map((item) => item.assetId))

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
const at = (value: unknown, path: string): unknown =>
  path === '' ? value : path.split('.').reduce<unknown>((inner, key) => (inner as Props | undefined)?.[key], value)
/** The sample with another starter photo in each place */
const withStarters = (type: string): Props => {
  const props = sampleProps(def(type), 'en') as Props
  picturePaths(props).forEach((path, n) => {
    Object.assign(at(props, path) as object, { assetId: STARTER_CC0_MEDIA[n]?.assetId, alt: `picture ${n}` })
  })
  return props
}

const FACTUAL = [
  ['Hero', 'media', 3],
  ['Image', 'image', 1],
  ['ProductGallery', 'images', 3],
  ['FactoryGallery', 'items', 3],
  ['CustomerLogos', 'items', 4],
] as const
const FREE = [
  ['PageHeader', 'image', 1],
  ['Video', 'poster', 1],
  ['GlobalTrade', 'image', 1],
  ['CategoryGrid', 'items', 3],
  ['ArticleList', 'items', 3],
] as const

let host: HTMLDivElement
let root: Root
const settle = (ms = 60) => act(async () => new Promise((done) => setTimeout(done, ms)))
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  photos.editorPhotosAction.mockReset().mockResolvedValue([REAL])
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

describe('which places are for real photos', () => {
  it.each([
    ['Hero', 'media'],
    ['Hero', 'media.image'],
    ['Hero', 'media.images'],
    ['Image', 'image'],
    ['ProductGallery', 'images'],
    ['FactoryGallery', 'items.image'],
    ['CustomerLogos', 'items.logo'],
  ])('%s %s is one', (blockType, fieldName) => {
    expect(isFactualPhotoSlot({ blockType, fieldName })).toBe(true)
  })
  it.each([
    ['PageHeader', 'image'],
    ['Video', 'poster'],
    ['GlobalTrade', 'image'],
    ['CategoryGrid', 'items.image'],
    ['ArticleList', 'items.image'],
    ['SocialFeed', 'posts.cover'],
  ])('%s %s is not', (blockType, fieldName) => {
    expect(isFactualPhotoSlot({ blockType, fieldName })).toBe(false)
  })
})

describe('the settings beside the page', () => {
  const show = async (type: string, field: string) => {
    const value = withStarters(type)[field]
    const onChange = vi.fn<(next: unknown) => void>()
    const made = fieldsForBlock(def(type), 'en', {}, [REAL, STARTER])[field] as unknown as { render: (props: object) => ReactElement }
    await act(async () => root.render(made.render({ field: made, name: field, id: `f-${field}`, value, onChange, readOnly: false })))
    return { value, onChange }
  }
  const buttons = (asset: EditorMediaAsset) => [
    ...host.querySelectorAll<HTMLButtonElement>(`[data-asset-option="${asset.assetId}"], [data-cc0-starter-option="${asset.assetId}"]`),
  ]
  const changedOnly = (value: unknown, path: string, asset: EditorMediaAsset) => {
    const wanted = structuredClone({ value })
    Object.assign(at(wanted, path === '' ? 'value' : `value.${path}`) as object, { assetId: asset.assetId, alt: asset.alt })
    return wanted.value
  }

  it.each(FACTUAL)('%s %s: a starter photo cannot be picked for any of its %i places, a photo of the merchant can', async (type, field, places) => {
    const { value, onChange } = await show(type, field)
    const paths = picturePaths(value)
    expect(paths).toHaveLength(places)
    for (const button of buttons(STARTER)) await act(async () => button.click())
    expect(onChange).not.toHaveBeenCalled()
    if (buttons(STARTER).length > 0) expect(host.querySelector('[role="alert"]')?.textContent).toContain('Non-factual or stock imagery cannot be used')

    const real = buttons(REAL)
    expect(real, 'one list of photos for each place').toHaveLength(places)
    for (const [n, path] of paths.entries()) {
      onChange.mockClear()
      await act(async () => real[n]?.click())
      // the starter photos in the other places stay: the rule is about what is picked, not about what is there
      expect(onChange).toHaveBeenCalledExactlyOnceWith(changedOnly(value, path, REAL))
    }
  })

  it.each(FACTUAL)('%s %s: nor can the number of a starter photo be typed in', async (type, field) => {
    const { onChange } = await show(type, field)
    const typed = [...host.querySelectorAll<HTMLInputElement>('input')].filter((input) => IS_STARTER.has(input.value))
    for (const input of typed) {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, STARTER.assetId)
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })
    }
    expect(onChange).not.toHaveBeenCalled()
  })

  it.each(FREE)('%s %s: a starter photo can be picked for each of its %i places', async (type, field, places) => {
    const { value, onChange } = await show(type, field)
    const paths = picturePaths(value)
    expect(paths).toHaveLength(places)
    const starter = [...host.querySelectorAll<HTMLButtonElement>(`[data-cc0-starter-option="${STARTER.assetId}"]`)]
    expect(starter).toHaveLength(places)
    for (const [n, path] of paths.entries()) {
      onChange.mockClear()
      await act(async () => starter[n]?.click())
      expect(onChange).toHaveBeenCalledTimes(1)
      const next = onChange.mock.calls[0]?.[0]
      const now = at(next, path) as { assetId: string }
      expect(now.assetId).toBe(STARTER.assetId)
      for (const other of paths.filter((one) => one !== path)) expect(at(next, other)).toEqual(at(value, other))
    }
  })

  it.each(['FactoryGallery', 'CustomerLogos', 'ProductGallery'] as const)('%s: moving an entry keeps every starter photo that is there', async (type) => {
    const field = type === 'ProductGallery' ? 'images' : 'items'
    const { value, onChange } = await show(type, field)
    const [first, second, ...rest] = value as object[]
    await act(async () => host.querySelector<HTMLButtonElement>('[data-list-action="move-down"]')?.click())
    expect(onChange).toHaveBeenCalledExactlyOnceWith([second, first, ...rest])
  })
})

describe('a click on a picture of the page, two sections deep', () => {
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
  type Block = { type: string; props: Props }
  type Store = { getState: () => { state: { data: { content: Block[] } } } }
  const slot = def('Columns').slots?.[0] as string
  const inner = (id: string) => {
    const content = (window as unknown as { __PUCK_INTERNAL_DO_NOT_USE: { appStore: Store } }).__PUCK_INTERNAL_DO_NOT_USE.appStore.getState().state.data.content
    return (content[0]?.props[slot] as Block[]).find((block) => block.props.id === id)?.props as Props
  }

  const open = async (type: string) => {
    const place: EditorPlaceProps = { uiLocale: 'en', contentLocale: 'en', canEdit: true, siteId: null, pageId: null, requiredBlockIds: [] }
    const columns = {
      type: 'Columns',
      props: { ...structuredClone(def('Columns').defaults), id: 'columns', [slot]: [{ type, props: { ...withStarters(type), id: 'inner' } }] },
    }
    await act(async () =>
      root.render(
        h(
          CanvasSiteProvider,
          { locale: 'en', load: async () => SITE } as never,
          h(
            EditorWindowProvider,
            { value: { ...place, notify: vi.fn() } } as never,
            h(
              Puck,
              { config: buildPuckConfig(FULL_BLOCK_REGISTRY, { locale: 'en' }), data: { root: { props: { title: 'Home' } }, content: [columns] } } as never,
              h(CanvasClickEdit, place as never, h(Puck.Preview)),
            ),
          ),
        ),
      ),
    )
    await settle(300)
    const frame = host.querySelector('iframe')?.contentDocument as Document
    const image = frame.querySelectorAll('[data-puck-component="inner"] img')[1]
    expect(image, 'the inner section shows its second picture').toBeTruthy()
    await click(image as Element)
    expect(document.querySelector('dialog[open]')?.textContent).toContain('Choose a picture')
  }
  const click = async (element: Element) => {
    await act(async () => {
      const view = element.ownerDocument.defaultView as unknown as { MouseEvent: typeof MouseEvent }
      element.dispatchEvent(new view.MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    await settle()
  }
  const usable = () =>
    [...document.querySelectorAll<HTMLElement>('dialog[open] [data-tile]')]
      .filter((tile) => tile.getAttribute('aria-disabled') !== 'true')
      .map((tile) => tile.dataset.tile as string)

  it('FactoryGallery in columns: only photos of the merchant, and the starter photos beside it stay', async () => {
    await open('FactoryGallery')
    expect(usable()).toEqual([REAL.assetId])
    await click(document.querySelector(`dialog[open] [data-tile="${REAL.assetId}"]`) as Element)
    const before = withStarters('FactoryGallery').items as { image: object }[]
    expect(inner('inner').items).toEqual(before.map((item, n) => (n === 1 ? { ...item, image: { assetId: REAL.assetId, alt: REAL.alt } } : item)))
  })

  it('CategoryGrid in columns: starter photos too', async () => {
    await open('CategoryGrid')
    expect(usable()).toEqual(expect.arrayContaining([REAL.assetId, STARTER.assetId]))
    await click(document.querySelector(`dialog[open] [data-tile="${STARTER.assetId}"]`) as Element)
    const items = inner('inner').items as { image: { assetId: string } }[]
    expect(items.map((item) => item.image.assetId)).toEqual([STARTER_CC0_MEDIA[0]?.assetId, STARTER.assetId, STARTER_CC0_MEDIA[2]?.assetId])
  })
})

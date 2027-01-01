// @vitest-environment happy-dom
// #2297, point 3: on the phone, changing a picture changes that one picture and nothing else, in every section that has one.
// What the merchant gets is checked against the section's own schema, because a page that does not pass cannot be saved.
//
// How a picture is named here: the path to it with dots, as the photo guard already writes nested places
// ('image', 'media.images.1', 'items.0.logo'). `applyBlockImageEdit` takes that path as its field name. A plain field name
// ('media', 'items') may still be given: then it changes at most one picture, or refuses.
// In simple mode a section with several pictures lets the merchant say which one with `[data-picture-path="<path>"]`:
// either the box around that picture's own choices, or a button that shows them.
import { AppError } from '@platform/core'
import { MESSAGES } from '@platform/i18n'
import { STARTER_CC0_MEDIA } from '@platform/renderer/example-content'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { type PageData, validatePageData } from '@platform/sitespec'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { SimpleMode } from '@/app/editor/simple-mode'
import type { EditorMediaAsset } from '@/editor/factual-photo-guard'
import { applyBlockImageEdit, factualPhotoFieldOf } from '@/editor/mobile-simple'
import { SECTION_TYPES, sampleProps } from '@/editor/section-catalog'

type Props = Record<string, unknown>
type Block = { type: string; props: Props }
const PHOTO: EditorMediaAsset = {
  assetId: 'aaaaaaaa-1111-4111-8111-111111111111',
  alt: 'Two lathes in our hall',
  label: 'IMG_0042.jpg',
  origin: 'UPLOADED',
  isFactualDepiction: true,
  publicReady: true,
}
const AI: EditorMediaAsset = { ...PHOTO, assetId: 'bbbbbbbb-1111-4111-8111-111111111111', origin: 'AI_GENERATED', isFactualDepiction: false }
const PRODUCTS = ['c', 'd'].map((c) => `${c.repeat(8)}-1111-4111-8111-111111111111`)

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
const at = (props: Props, path: string): unknown => path.split('.').reduce<unknown>((value, key) => (value as Props | undefined)?.[key], props)

/** Whether the section's schema has a place for a picture anywhere in it */
const canHoldPicture = (type: string): boolean => {
  const text = JSON.stringify(z.toJSONSchema(def(type).props, { unrepresentable: 'any', io: 'input' }))
  return text.includes('"assetId"')
}

// as Puck names the sections inside a section
const named = (value: unknown, id: string): unknown => {
  if (Array.isArray(value)) return value.map((inner, n) => named(inner, `${id}-${n}`))
  const inner = value as Block | null
  return inner && typeof inner === 'object' && inner.props && inner.type ? { ...inner, props: { ...inner.props, id } } : value
}

/** The sample as the library adds it, with a different starter photo in every place, so that no two can be mixed up */
const blockOf = (type: string): Block => {
  const props = { ...sampleProps(def(type), 'en'), id: `b-${type.toLowerCase()}`, _v: def(type).version } as Props
  if (type === 'RelatedProducts') props.productIds = PRODUCTS
  for (const [key, value] of Object.entries(props)) if (Array.isArray(value)) props[key] = named(value, `b-${type.toLowerCase()}-${key}`)
  picturePaths(props).forEach((path, n) => {
    Object.assign(at(props, path) as object, { assetId: STARTER_CC0_MEDIA[n]?.assetId, alt: `picture ${n}` })
  })
  return { type, props }
}
const pageOf = (block: Block) =>
  ({
    root: { props: { title: 'Home' } },
    content: [
      { type: 'Heading', props: { ...sampleProps(def('Heading'), 'en'), id: 'before' } },
      block,
      { type: 'Heading', props: { ...sampleProps(def('Heading'), 'en'), id: 'after' } },
    ],
  }) as unknown as PageData
const blockIn = (page: PageData) => (page.content as unknown as Block[])[1] as Block

const ALL = SECTION_TYPES.map(blockOf)
const WITH_PICTURES = ALL.filter((block) => picturePaths(block.props).length > 0)
const EACH_PICTURE = WITH_PICTURES.flatMap((block) => picturePaths(block.props).map((path) => ({ type: block.type, path, block })))

const expectOnePictureChanged = (before: PageData, after: PageData, path: string) => {
  const wanted = structuredClone(before)
  Object.assign(at(blockIn(wanted).props, path) as object, { assetId: PHOTO.assetId, alt: PHOTO.alt })
  // the other pictures, the words, the order and the sections around it are as they were
  expect(after).toEqual(wanted)
  expectValid(after)
}
const expectValid = (page: PageData) => {
  const { type, props } = blockIn(page)
  // what the page keeps about a section (its id, version and look) is not part of the section's own schema
  const own = Object.fromEntries(Object.entries(props).filter(([key]) => key !== 'id' && key !== 'hidden' && !key.startsWith('_')))
  const issues = (candidate: Props) => def(type).props.safeParse(candidate).error?.issues ?? []
  expect(issues(own), `${type} no longer passes its own schema`).toEqual([])
  expect(validatePageData(page, FULL_BLOCK_REGISTRY).issues.filter((issue) => issue.level === 'error')).toEqual([])
}

it('starts from sections that all pass, among them the ones where the phone used to replace the whole list', () => {
  const types = WITH_PICTURES.map((block) => block.type)
  expect(types.length).toBeGreaterThanOrEqual(17)
  expect(types).toEqual(expect.arrayContaining(['Hero', 'Image', 'ProductGallery', 'FactoryGallery', 'CustomerLogos', 'TeamGrid', 'CaseStudies']))
  for (const block of ALL) expectValid(pageOf(block))
})

describe('the function that changes a picture', () => {
  it.each(EACH_PICTURE)('$type $path: only this picture is another one', ({ block, path }) => {
    const page = pageOf(block)
    const untouched = structuredClone(page)
    const after = applyBlockImageEdit(page, block.props.id as string, path, PHOTO, 'en')
    expect(page).toEqual(untouched)
    expectOnePictureChanged(page, after, path)
  })

  it.each(ALL)('$type: the place the phone offers is one picture, or there is none to offer', (block) => {
    const field = factualPhotoFieldOf(block)
    const paths = picturePaths(block.props)
    if (paths.length === 0) {
      expect(field).toBeNull()
      return
    }
    if (field === null) return
    const page = pageOf(block)
    const after = applyBlockImageEdit(page, block.props.id as string, field, PHOTO, 'en')
    const changed = paths.filter((path) => (at(blockIn(after).props, path) as Props | undefined)?.assetId === PHOTO.assetId)
    expect(changed).toHaveLength(1)
    expectOnePictureChanged(page, after, changed[0] as string)
  })

  it.each([
    ['FactoryGallery', 'items'],
    ['CustomerLogos', 'items'],
    ['ProductGallery', 'images'],
    ['TeamGrid', 'members'],
    ['FactoryStats', 'items'],
    ['CertificateWall', 'items'],
    ['RelatedProducts', 'productIds'],
  ])('%s: naming the whole list (%s) never puts a picture in its place', (type, field) => {
    const block = blockOf(type)
    const page = pageOf(block)
    let after: PageData
    try {
      after = applyBlockImageEdit(page, block.props.id as string, field, PHOTO, 'en')
    } catch (error) {
      expect(error).toBeInstanceOf(AppError)
      expect(['validation_failed', 'not_found']).toContain((error as AppError).code)
      return
    }
    const changed = picturePaths(block.props).filter((path) => (at(blockIn(after).props, path) as Props | undefined)?.assetId === PHOTO.assetId)
    expect(changed).toHaveLength(1)
    expectOnePictureChanged(page, after, changed[0] as string)
  })

  it.each([
    ['Hero', 'media.images.1'],
    ['FactoryGallery', 'items.1.image'],
    ['CustomerLogos', 'items.0.logo'],
    ['ProductGallery', 'images.2'],
  ])('%s %s: a generated picture is still refused in a list', (type, path) => {
    const block = blockOf(type)
    let caught: unknown
    try {
      applyBlockImageEdit(pageOf(block), block.props.id as string, path, AI, 'en')
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(AppError)
    expect((caught as AppError).code).toBe('validation_failed')
    expect((caught as AppError).message).toBe('Only allowed in decorative slots, cannot replace real product photos.')
  })

  it('a path to a picture that is not there changes nothing and says so', () => {
    const block = blockOf('FactoryGallery')
    expect(() => applyBlockImageEdit(pageOf(block), block.props.id as string, 'items.99.image', PHOTO, 'en')).toThrow(AppError)
  })
})

describe('simple mode on the phone', () => {
  let host: HTMLDivElement
  let root: Root
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  /** The section's editing part, open, in a page that never takes the change (so every pick starts from the same page) */
  const open = async (block: Block, assets: readonly EditorMediaAsset[] = [PHOTO, AI]) => {
    const onChange = vi.fn<(page: PageData) => void>()
    const page = pageOf(block)
    await act(async () =>
      root.render(
        h(
          NextIntlClientProvider,
          { locale: 'en', messages: MESSAGES.en, timeZone: 'UTC' } as never,
          h(SimpleMode, { page, locale: 'en', requiredBlockIds: [], onChange, mediaAssets: assets }),
        ),
      ),
    )
    await act(async () => host.querySelector<HTMLButtonElement>(`button[aria-controls="edit-${block.props.id}"]`)?.click())
    const panel = host.querySelector(`#edit-${block.props.id}`) as HTMLElement
    expect(panel, 'the editing part did not open').not.toBeNull()
    return { page, onChange, panel }
  }
  const option = (within: ParentNode | null | undefined, asset = PHOTO) => within?.querySelector<HTMLButtonElement>(`[data-asset-option="${asset.assetId}"]`)
  const chooserOf = async (panel: HTMLElement, path: string): Promise<ParentNode | null> => {
    const named = panel.querySelector<HTMLElement>(`[data-picture-path="${path}"]`)
    if (!named) return null
    if (option(named)) return named
    await act(async () => named.click())
    return panel
  }

  it.each(ALL.filter((block) => !canHoldPicture(block.type)))('$type has no place for a picture and offers no change of one', async (block) => {
    const { panel } = await open(block)
    expect(panel.querySelector('[data-mob-guard], [data-asset-option], [data-picture-path]')).toBeNull()
  })

  it.each(WITH_PICTURES)('$type: whatever photo button is there changes one picture and leaves a page that can be saved', async (block) => {
    const { page, onChange, panel } = await open(block)
    const button = option(panel)
    // which sections must have one is in the next test
    if (!button) return
    await act(async () => button.click())
    expect(onChange).toHaveBeenCalledTimes(1)
    const after = onChange.mock.calls[0]?.[0] as PageData
    const changed = picturePaths(block.props).filter((path) => (at(blockIn(after).props, path) as Props | undefined)?.assetId === PHOTO.assetId)
    expect(changed).toHaveLength(1)
    expectOnePictureChanged(page, after, changed[0] as string)
  })

  it.each(['Image', 'Hero', 'ProductGallery', 'FactoryGallery', 'CustomerLogos'])('%s: each of its pictures can be the one that is changed', async (type) => {
    const block = blockOf(type)
    const paths = picturePaths(block.props)
    for (const path of paths) {
      const { page, onChange, panel } = await open(block)
      const chooser = paths.length === 1 ? panel : await chooserOf(panel, path)
      expect(chooser, `no way to say that ${path} is the picture to change`).not.toBeNull()
      const button = option(chooser)
      expect(button, `no photos to choose from for ${path}`).toBeTruthy()
      await act(async () => button?.click())
      expect(onChange, path).toHaveBeenCalledTimes(1)
      expectOnePictureChanged(page, onChange.mock.calls[0]?.[0] as PageData, path)
      // closed again for the next one
      await act(async () => host.querySelector<HTMLButtonElement>(`button[aria-controls="edit-${block.props.id}"]`)?.click())
    }
  })
})
